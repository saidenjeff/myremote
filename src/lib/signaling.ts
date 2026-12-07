import {
  off,
  onChildAdded,
  onDisconnect,
  onValue,
  push,
  ref,
  remove,
  set,
  update,
} from 'firebase/database';
import {
  collection,
  doc,
  getDoc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Unsubscribe,
} from 'firebase/firestore';
import {
  OperationType,
  db,
  handleFirestoreError,
  rtdb,
} from './firebase';
import { recordFirestoreWrite } from './writeUnitTracker';
import type {
  AdminSignalState,
  ConnectionStatus,
  CustomerSignalState,
  IceCandidateDoc,
  SignalingChannelDoc,
  SignalingTransport,
} from './types';
import {
  parseRemoteControlMessage,
  type AdminControlMessage,
  type CustomerControlMessage,
} from './remoteControl';
import { LIMITS, generateSafeId, normalizeSdp, sanitizeString } from './validation';
import { getRtcConfiguration } from './webrtcConfig';

type UnsubFn = () => void;

export interface BroadcasterCallbacks {
  onConnectionStateChange: (state: ConnectionStatus) => void;
  onAdminTerminated: () => void;
  onError: (message: string) => void;
  onControlChannelStateChange?: (open: boolean) => void;
  onControlMessage?: (message: AdminControlMessage) => void;
}

export interface ViewerCallbacks {
  onRemoteStream: (stream: MediaStream) => void;
  onConnectionStateChange: (state: ConnectionStatus) => void;
  onCustomerDisconnected: () => void;
  onError: (message: string) => void;
  onControlChannelStateChange?: (open: boolean) => void;
  onControlMessage?: (message: CustomerControlMessage) => void;
}

/**
 * Customer-side WebRTC Broadcaster.
 * Captures an already-approved getDisplayMedia() MediaStream, registers a token-gated
 * signaling channel (RTDB primary, Firestore fallback), and responds whenever an
 * authorized administrator requests to view the live screen.
 */
export class CustomerScreenBroadcaster {
  private readonly sessionId: string;
  private readonly sessionToken: string;
  private readonly transport: SignalingTransport;
  private readonly stream: MediaStream;
  private readonly callbacks: BroadcasterCallbacks;

  private pc: RTCPeerConnection | null = null;
  private controlChannel: RTCDataChannel | null = null;
  private unsubscribers: UnsubFn[] = [];
  private candidateUnsub: UnsubFn | null = null;
  private activeSeq = 0;
  private appliedAnswerSeq = 0;
  private pendingRemoteCandidates: RTCIceCandidateInit[] = [];
  private processedCandidateIds = new Set<string>();
  private isDisposed = false;

  constructor(params: {
    sessionId: string;
    sessionToken: string;
    transport: SignalingTransport;
    stream: MediaStream;
    callbacks: BroadcasterCallbacks;
  }) {
    this.sessionId = params.sessionId;
    this.sessionToken = params.sessionToken;
    this.transport = params.transport === 'rtdb' && rtdb ? 'rtdb' : 'firestore';
    this.stream = params.stream;
    this.callbacks = params.callbacks;
  }

  async start(): Promise<void> {
    // Optimize video track encoding hints for crisp screen text
    for (const track of this.stream.getVideoTracks()) {
      try {
        if ('contentHint' in track) {
          track.contentHint = 'detail';
        }
      } catch {
        // Ignore if browser restricts contentHint
      }
    }

    if (this.transport === 'rtdb' && rtdb) {
      await this.startRtdbSignaling();
    } else {
      await this.startFirestoreSignaling();
    }
  }

  private async startRtdbSignaling(): Promise<void> {
    if (!rtdb) return;
    const basePath = `webrtc_signaling/${this.sessionId}/${this.sessionToken}`;
    const metaRef = ref(rtdb, `${basePath}/meta`);
    const adminControlRef = ref(rtdb, `${basePath}/adminControl`);
    const answerRef = ref(rtdb, `${basePath}/answer`);

    await set(metaRef, {
      customerState: 'ready' as CustomerSignalState,
      updatedAt: Date.now(),
    });

    // Automatically mark disconnected in RTDB if customer tab closes unexpectedly
    try {
      await onDisconnect(metaRef).update({
        customerState: 'disconnected',
        updatedAt: Date.now(),
      });
    } catch {
      // Non-fatal
    }

    const adminControlHandler = onValue(
      adminControlRef,
      (snapshot) => {
        if (this.isDisposed) return;
        const val = snapshot.val() as { adminState?: AdminSignalState; renegotiateSeq?: number } | null;
        if (!val) return;
        if (val.adminState === 'disconnected') {
          this.callbacks.onAdminTerminated();
          return;
        }
        if (val.adminState === 'requesting' && typeof val.renegotiateSeq === 'number' && val.renegotiateSeq > this.activeSeq) {
          void this.initiateOfferForSeq(val.renegotiateSeq);
        }
      },
      (err) => {
        this.callbacks.onError(`Realtime signaling error: ${err.message}`);
      },
    );

    const answerHandler = onValue(answerRef, (snapshot) => {
      if (this.isDisposed) return;
      const val = snapshot.val() as { type?: RTCSdpType; sdp?: string; seq?: number } | null;
      if (!val || !val.sdp || val.seq !== this.activeSeq || this.appliedAnswerSeq === val.seq) return;
      void this.applyRemoteAnswer(val.sdp, val.seq);
    });

    this.unsubscribers.push(() => {
      off(adminControlRef, 'value', adminControlHandler);
      off(answerRef, 'value', answerHandler);
    });
  }

  private async startFirestoreSignaling(): Promise<void> {
    const channelPath = `sessions/${this.sessionId}/channels/${this.sessionToken}`;
    const channelRef = doc(db, 'sessions', this.sessionId, 'channels', this.sessionToken);

    try {
      await setDoc(channelRef, {
        sessionId: this.sessionId,
        channelToken: this.sessionToken,
        offerSdp: '',
        offerType: '',
        answerSdp: '',
        answerType: '',
        customerState: 'ready' as CustomerSignalState,
        adminState: 'idle' as AdminSignalState,
        renegotiateSeq: 0,
        updatedAt: serverTimestamp(),
      });
      recordFirestoreWrite('sessionsAndAdmin', 384);
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, channelPath);
    }

    const unsubChannel: Unsubscribe = onSnapshot(
      channelRef,
      (snap) => {
        if (this.isDisposed || !snap.exists()) return;
        const data = snap.data() as SignalingChannelDoc;

        if (data.adminState === 'disconnected') {
          this.callbacks.onAdminTerminated();
          return;
        }

        if (data.adminState === 'requesting' && data.renegotiateSeq > this.activeSeq) {
          void this.initiateOfferForSeq(data.renegotiateSeq);
          return;
        }

        if (
          data.answerType === 'answer' &&
          data.answerSdp &&
          data.renegotiateSeq === this.activeSeq &&
          this.appliedAnswerSeq !== data.renegotiateSeq
        ) {
          void this.applyRemoteAnswer(data.answerSdp, data.renegotiateSeq);
        }
      },
      (error) => {
        console.error('Customer channel listener error:', error);
        this.callbacks.onError('Lost connection to signaling channel.');
      },
    );

    this.unsubscribers.push(unsubChannel);
  }

  private async initiateOfferForSeq(seq: number): Promise<void> {
    if (this.isDisposed) return;
    this.activeSeq = seq;
    this.appliedAnswerSeq = 0;
    this.pendingRemoteCandidates = [];
    this.processedCandidateIds.clear();

    this.closePeerConnection();
    this.callbacks.onConnectionStateChange('connecting');

    const pc = new RTCPeerConnection(getRtcConfiguration());
    this.pc = pc;

    // Create peer-to-peer RTCDataChannel for remote mouse & keyboard control before createOffer()
    const dc = pc.createDataChannel('myremote-control', { ordered: true });
    this.controlChannel = dc;
    dc.onopen = () => {
      if (this.isDisposed || this.controlChannel !== dc) return;
      this.callbacks.onControlChannelStateChange?.(true);
    };
    dc.onclose = () => {
      if (this.isDisposed || this.controlChannel !== dc) return;
      this.callbacks.onControlChannelStateChange?.(false);
    };
    dc.onmessage = (event) => {
      if (this.isDisposed || this.controlChannel !== dc) return;
      const parsed = parseRemoteControlMessage(event.data);
      if (
        parsed &&
        parsed.type !== 'control_status' &&
        parsed.type !== 'agent_status'
      ) {
        this.callbacks.onControlMessage?.(parsed);
      }
    };

    // Attach all tracks from the customer's shared screen stream
    for (const track of this.stream.getTracks()) {
      pc.addTrack(track, this.stream);
    }

    pc.onicecandidate = (event) => {
      if (this.isDisposed || !event.candidate) return;
      void this.publishLocalIceCandidate(event.candidate, seq);
    };

    pc.onconnectionstatechange = () => {
      if (this.isDisposed || this.pc !== pc) return;
      this.handlePeerState(pc.connectionState);
    };

    pc.oniceconnectionstatechange = () => {
      if (this.isDisposed || this.pc !== pc) return;
      if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
        this.handlePeerState('connected');
      } else if (pc.iceConnectionState === 'failed') {
        this.handlePeerState('failed');
      } else if (pc.iceConnectionState === 'disconnected') {
        this.callbacks.onConnectionStateChange('connecting');
      }
    };

    // Listen for admin ICE candidates for this renegotiation sequence
    this.subscribeAdminIceCandidates(seq);

    try {
      const offer = await pc.createOffer({
        offerToReceiveAudio: false,
        offerToReceiveVideo: false,
      });
      await pc.setLocalDescription(offer);

      if (this.isDisposed || !offer.sdp) return;
      await this.publishOffer(offer.sdp, seq);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to create WebRTC offer.';
      this.callbacks.onError(msg);
      this.callbacks.onConnectionStateChange('failed');
    }
  }

  private handlePeerState(state: RTCPeerConnectionState): void {
    if (state === 'connected') {
      this.callbacks.onConnectionStateChange('connected');
      void this.updateCustomerState('connected');
    } else if (state === 'connecting') {
      this.callbacks.onConnectionStateChange('connecting');
      void this.updateCustomerState('connecting');
    } else if (state === 'failed') {
      this.callbacks.onConnectionStateChange('failed');
      this.callbacks.onError('Peer-to-peer connection failed. A TURN server may be required on restricted corporate networks.');
    } else if (state === 'disconnected' || state === 'closed') {
      this.callbacks.onConnectionStateChange('pending');
      void this.updateCustomerState('ready');
    }
  }

  private async publishOffer(sdp: string, seq: number): Promise<void> {
    const safeSdp = normalizeSdp(sdp);
    if (this.transport === 'rtdb' && rtdb) {
      const basePath = `webrtc_signaling/${this.sessionId}/${this.sessionToken}`;
      await set(ref(rtdb, `${basePath}/offer`), {
        type: 'offer',
        sdp: safeSdp,
        seq,
      });
      await update(ref(rtdb, `${basePath}/meta`), {
        customerState: 'connecting' as CustomerSignalState,
        updatedAt: Date.now(),
      });
      return;
    }

    const channelRef = doc(db, 'sessions', this.sessionId, 'channels', this.sessionToken);
    try {
      await updateDoc(channelRef, {
        offerSdp: safeSdp,
        offerType: 'offer',
        customerState: 'connecting' as CustomerSignalState,
        updatedAt: serverTimestamp(),
      });
      recordFirestoreWrite('sessionsAndAdmin', safeSdp.length + 512);
    } catch (error) {
      handleFirestoreError(
        error,
        OperationType.UPDATE,
        `sessions/${this.sessionId}/channels/${this.sessionToken}`,
      );
    }
  }

  private async updateCustomerState(customerState: CustomerSignalState): Promise<void> {
    if (this.isDisposed) return;
    if (this.transport === 'rtdb' && rtdb) {
      try {
        await update(ref(rtdb, `webrtc_signaling/${this.sessionId}/${this.sessionToken}/meta`), {
          customerState,
          updatedAt: Date.now(),
        });
      } catch {
        // Ignore teardown races
      }
      return;
    }

    try {
      await updateDoc(doc(db, 'sessions', this.sessionId, 'channels', this.sessionToken), {
        customerState,
        updatedAt: serverTimestamp(),
      });
      recordFirestoreWrite('sessionsAndAdmin', 512);
    } catch {
      // Ignore if session already closed
    }
  }

  private async applyRemoteAnswer(sdp: string, seq: number): Promise<void> {
    if (!this.pc || this.isDisposed) return;
    if (this.pc.signalingState !== 'have-local-offer') return;
    this.appliedAnswerSeq = seq;

    try {
      const normalizedAnswer = normalizeSdp(sdp);
      await this.pc.setRemoteDescription(
        new RTCSessionDescription({ type: 'answer', sdp: normalizedAnswer }),
      );
      for (const candidate of this.pendingRemoteCandidates) {
        try {
          await this.pc.addIceCandidate(new RTCIceCandidate(candidate));
        } catch (err) {
          console.warn('Error adding buffered admin ICE candidate:', err);
        }
      }
      this.pendingRemoteCandidates = [];
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to apply admin WebRTC answer.';
      this.callbacks.onError(msg);
    }
  }

  private async publishLocalIceCandidate(candidate: RTCIceCandidate, seq: number): Promise<void> {
    const candidateStr = sanitizeString(candidate.candidate, LIMITS.CANDIDATE_MAX);
    if (!candidateStr) return;
    const sdpMid = sanitizeString(candidate.sdpMid || '', LIMITS.SDP_MID_MAX);
    const sdpMLineIndex = Math.max(0, Math.min(64, candidate.sdpMLineIndex ?? 0));

    if (this.transport === 'rtdb' && rtdb) {
      try {
        await push(
          ref(rtdb, `webrtc_signaling/${this.sessionId}/${this.sessionToken}/customerCandidates`),
          {
            candidate: candidateStr,
            sdpMid,
            sdpMLineIndex,
            seq,
          },
        );
      } catch {
        // Ignore late ICE candidates after teardown
      }
      return;
    }

    const candId = generateSafeId('ice');
    try {
      await setDoc(
        doc(db, 'sessions', this.sessionId, 'channels', this.sessionToken, 'candidates', candId),
        {
          sessionId: this.sessionId,
          channelToken: this.sessionToken,
          sender: 'customer',
          candidate: candidateStr,
          sdpMid,
          sdpMLineIndex,
          renegotiateSeq: seq,
          createdAt: serverTimestamp(),
        },
      );
      recordFirestoreWrite('sessionsAndAdmin', candidateStr.length + 256);
    } catch {
      // Ignore late ICE candidates after teardown
    }
  }

  private subscribeAdminIceCandidates(seq: number): void {
    if (this.candidateUnsub) {
      this.candidateUnsub();
      this.candidateUnsub = null;
    }

    if (this.transport === 'rtdb' && rtdb) {
      const candRef = ref(
        rtdb,
        `webrtc_signaling/${this.sessionId}/${this.sessionToken}/adminCandidates`,
      );
      const handler = onChildAdded(candRef, (snap) => {
        if (this.isDisposed || !snap.key || this.processedCandidateIds.has(snap.key)) return;
        const val = snap.val() as {
          candidate?: string;
          sdpMid?: string;
          sdpMLineIndex?: number;
          seq?: number;
        } | null;
        if (!val || !val.candidate || val.seq !== seq) return;
        this.processedCandidateIds.add(snap.key);
        this.enqueueOrAddRemoteCandidate({
          candidate: val.candidate,
          sdpMid: val.sdpMid || undefined,
          sdpMLineIndex: val.sdpMLineIndex ?? 0,
        });
      });
      this.candidateUnsub = () => off(candRef, 'child_added', handler);
      return;
    }

    const candidatesQuery = query(
      collection(db, 'sessions', this.sessionId, 'channels', this.sessionToken, 'candidates'),
      where('channelToken', '==', this.sessionToken),
      limit(100),
    );

    this.candidateUnsub = onSnapshot(
      candidatesQuery,
      (snapshot) => {
        if (this.isDisposed) return;
        for (const change of snapshot.docChanges()) {
          if (change.type !== 'added' || this.processedCandidateIds.has(change.doc.id)) continue;
          const data = change.doc.data() as IceCandidateDoc;
          if (data.sender !== 'admin' || data.renegotiateSeq !== seq) continue;
          this.processedCandidateIds.add(change.doc.id);
          this.enqueueOrAddRemoteCandidate({
            candidate: data.candidate,
            sdpMid: data.sdpMid || undefined,
            sdpMLineIndex: data.sdpMLineIndex,
          });
        }
      },
      (error) => {
        console.warn('Admin ICE candidate listener error:', error);
      },
    );
  }

  private enqueueOrAddRemoteCandidate(init: RTCIceCandidateInit): void {
    if (!this.pc) return;
    if (this.pc.remoteDescription && this.pc.remoteDescription.type) {
      void this.pc.addIceCandidate(new RTCIceCandidate(init)).catch((err) => {
        console.warn('Error adding admin ICE candidate:', err);
      });
    } else {
      this.pendingRemoteCandidates.push(init);
    }
  }

  sendControlMessage(message: CustomerControlMessage): boolean {
    if (!this.controlChannel || this.controlChannel.readyState !== 'open') {
      return false;
    }
    try {
      this.controlChannel.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }

  private closePeerConnection(): void {
    if (this.candidateUnsub) {
      this.candidateUnsub();
      this.candidateUnsub = null;
    }
    if (this.controlChannel) {
      this.controlChannel.onopen = null;
      this.controlChannel.onclose = null;
      this.controlChannel.onmessage = null;
      try {
        this.controlChannel.close();
      } catch {
        // Ignore close errors
      }
      this.controlChannel = null;
      this.callbacks.onControlChannelStateChange?.(false);
    }
    if (this.pc) {
      this.pc.onicecandidate = null;
      this.pc.onconnectionstatechange = null;
      this.pc.oniceconnectionstatechange = null;
      this.pc.close();
      this.pc = null;
    }
  }

  async stop(): Promise<void> {
    if (this.isDisposed) return;
    this.isDisposed = true;

    this.closePeerConnection();
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers = [];

    if (this.transport === 'rtdb' && rtdb) {
      try {
        await update(ref(rtdb, `webrtc_signaling/${this.sessionId}/${this.sessionToken}/meta`), {
          customerState: 'disconnected' as CustomerSignalState,
          updatedAt: Date.now(),
        });
      } catch {
        // Best effort
      }
    } else {
      try {
        await updateDoc(doc(db, 'sessions', this.sessionId, 'channels', this.sessionToken), {
          customerState: 'disconnected' as CustomerSignalState,
          updatedAt: serverTimestamp(),
        });
        recordFirestoreWrite('sessionsAndAdmin', 512);
      } catch {
        // Session may already be disconnected
      }
    }
  }
}

/**
 * Admin-side WebRTC Live Screen Viewer.
 * Requests a fresh SDP offer from an active customer session, completes the WebRTC
 * handshake over Firebase signaling, and delivers the live remote MediaStream.
 */
export class AdminScreenViewer {
  private readonly sessionId: string;
  private readonly sessionToken: string;
  private readonly transport: SignalingTransport;
  private readonly callbacks: ViewerCallbacks;

  private pc: RTCPeerConnection | null = null;
  private controlChannel: RTCDataChannel | null = null;
  private remoteStream: MediaStream | null = null;
  private unsubscribers: UnsubFn[] = [];
  private targetSeq = 1;
  private handledOfferSeq = 0;
  private previousOfferSdp = '';
  private pendingRemoteCandidates: RTCIceCandidateInit[] = [];
  private processedCandidateIds = new Set<string>();
  private connectionTimer: ReturnType<typeof setTimeout> | null = null;
  private isDisposed = false;

  constructor(params: {
    sessionId: string;
    sessionToken: string;
    transport: SignalingTransport;
    callbacks: ViewerCallbacks;
  }) {
    this.sessionId = params.sessionId;
    this.sessionToken = params.sessionToken;
    this.transport = params.transport === 'rtdb' && rtdb ? 'rtdb' : 'firestore';
    this.callbacks = params.callbacks;
  }

  async connect(): Promise<void> {
    this.callbacks.onConnectionStateChange('connecting');

    this.connectionTimer = setTimeout(() => {
      if (!this.isDisposed && (!this.pc || this.pc.connectionState !== 'connected')) {
        this.callbacks.onConnectionStateChange('failed');
        this.callbacks.onError(
          'Connection timed out waiting for the customer browser. Ask the customer to keep the MyRemote tab open, or configure a TURN server for strict firewalls.',
        );
      }
    }, 25000);

    if (this.transport === 'rtdb' && rtdb) {
      await this.connectRtdb();
    } else {
      await this.connectFirestore();
    }
  }

  private async connectRtdb(): Promise<void> {
    if (!rtdb) return;
    const basePath = `webrtc_signaling/${this.sessionId}/${this.sessionToken}`;
    const metaRef = ref(rtdb, `${basePath}/meta`);
    const adminControlRef = ref(rtdb, `${basePath}/adminControl`);
    const offerRef = ref(rtdb, `${basePath}/offer`);
    const customerCandidatesRef = ref(rtdb, `${basePath}/customerCandidates`);

    // Determine next renegotiation sequence
    this.targetSeq = Math.floor(Date.now() % 900) + 1;

    await set(adminControlRef, {
      adminState: 'requesting' as AdminSignalState,
      renegotiateSeq: this.targetSeq,
      updatedAt: Date.now(),
    });

    const metaHandler = onValue(metaRef, (snap) => {
      if (this.isDisposed) return;
      const val = snap.val() as { customerState?: CustomerSignalState } | null;
      if (val?.customerState === 'disconnected') {
        this.callbacks.onCustomerDisconnected();
      }
    });

    const offerHandler = onValue(offerRef, (snap) => {
      if (this.isDisposed) return;
      const val = snap.val() as { type?: RTCSdpType; sdp?: string; seq?: number } | null;
      if (!val || !val.sdp || val.seq !== this.targetSeq || this.handledOfferSeq === val.seq) return;
      void this.handleIncomingOffer(val.sdp, val.seq);
    });

    const candHandler = onChildAdded(customerCandidatesRef, (snap) => {
      if (this.isDisposed || !snap.key || this.processedCandidateIds.has(snap.key)) return;
      const val = snap.val() as {
        candidate?: string;
        sdpMid?: string;
        sdpMLineIndex?: number;
        seq?: number;
      } | null;
      if (!val || !val.candidate || val.seq !== this.targetSeq) return;
      this.processedCandidateIds.add(snap.key);
      this.enqueueOrAddRemoteCandidate({
        candidate: val.candidate,
        sdpMid: val.sdpMid || undefined,
        sdpMLineIndex: val.sdpMLineIndex ?? 0,
      });
    });

    this.unsubscribers.push(() => {
      off(metaRef, 'value', metaHandler);
      off(offerRef, 'value', offerHandler);
      off(customerCandidatesRef, 'child_added', candHandler);
    });
  }

  private async connectFirestore(): Promise<void> {
    const channelPath = `sessions/${this.sessionId}/channels/${this.sessionToken}`;
    const channelRef = doc(db, 'sessions', this.sessionId, 'channels', this.sessionToken);

    let currentSeq = 0;
    try {
      const snap = await getDoc(channelRef);
      if (!snap.exists()) {
        this.callbacks.onConnectionStateChange('failed');
        this.callbacks.onError('Customer signaling channel is not available.');
        return;
      }
      const existing = snap.data() as SignalingChannelDoc;
      if (existing.customerState === 'disconnected') {
        this.callbacks.onCustomerDisconnected();
        return;
      }
      currentSeq = existing.renegotiateSeq || 0;
      this.previousOfferSdp = existing.offerSdp || '';
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, channelPath);
    }

    this.targetSeq = Math.min(1000, currentSeq + 1);

    try {
      await updateDoc(channelRef, {
        answerSdp: '',
        answerType: '',
        adminState: 'requesting' as AdminSignalState,
        renegotiateSeq: this.targetSeq,
        updatedAt: serverTimestamp(),
      });
      recordFirestoreWrite('sessionsAndAdmin', 512);
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, channelPath);
    }

    const unsubChannel = onSnapshot(
      channelRef,
      (snap) => {
        if (this.isDisposed || !snap.exists()) return;
        const data = snap.data() as SignalingChannelDoc;

        if (data.customerState === 'disconnected') {
          this.callbacks.onCustomerDisconnected();
          return;
        }

        if (
          data.offerType === 'offer' &&
          data.offerSdp &&
          data.offerSdp !== this.previousOfferSdp &&
          data.renegotiateSeq === this.targetSeq &&
          this.handledOfferSeq !== this.targetSeq
        ) {
          void this.handleIncomingOffer(data.offerSdp, this.targetSeq);
        }
      },
      (error) => {
        handleFirestoreError(error, OperationType.GET, channelPath);
      },
    );

    const candidatesPath = `${channelPath}/candidates`;
    const candidatesQuery = query(
      collection(db, 'sessions', this.sessionId, 'channels', this.sessionToken, 'candidates'),
      where('sender', '==', 'customer'),
      limit(100),
    );

    const unsubCandidates = onSnapshot(
      candidatesQuery,
      (snapshot) => {
        if (this.isDisposed) return;
        for (const change of snapshot.docChanges()) {
          if (change.type !== 'added' || this.processedCandidateIds.has(change.doc.id)) continue;
          const data = change.doc.data() as IceCandidateDoc;
          if (data.renegotiateSeq !== this.targetSeq) continue;
          this.processedCandidateIds.add(change.doc.id);
          this.enqueueOrAddRemoteCandidate({
            candidate: data.candidate,
            sdpMid: data.sdpMid || undefined,
            sdpMLineIndex: data.sdpMLineIndex,
          });
        }
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, candidatesPath);
      },
    );

    this.unsubscribers.push(unsubChannel, unsubCandidates);
  }

  private async handleIncomingOffer(sdp: string, seq: number): Promise<void> {
    if (this.isDisposed) return;
    this.handledOfferSeq = seq;

    const pc = new RTCPeerConnection(getRtcConfiguration());
    this.pc = pc;
    this.remoteStream = new MediaStream();

    pc.ondatachannel = (event) => {
      if (this.isDisposed || event.channel.label !== 'myremote-control') return;
      const dc = event.channel;
      this.controlChannel = dc;
      dc.onopen = () => {
        if (this.isDisposed || this.controlChannel !== dc) return;
        this.callbacks.onControlChannelStateChange?.(true);
      };
      dc.onclose = () => {
        if (this.isDisposed || this.controlChannel !== dc) return;
        this.callbacks.onControlChannelStateChange?.(false);
      };
      dc.onmessage = (msgEvent) => {
        if (this.isDisposed || this.controlChannel !== dc) return;
        const parsed = parseRemoteControlMessage(msgEvent.data);
        if (
          parsed &&
          (parsed.type === 'control_status' || parsed.type === 'agent_status')
        ) {
          this.callbacks.onControlMessage?.(parsed);
        }
      };
      if (dc.readyState === 'open') {
        this.callbacks.onControlChannelStateChange?.(true);
      }
    };

    pc.ontrack = (event) => {
      if (this.isDisposed) return;
      if (event.streams && event.streams[0]) {
        this.remoteStream = event.streams[0];
        this.callbacks.onRemoteStream(event.streams[0]);
      } else if (this.remoteStream) {
        this.remoteStream.addTrack(event.track);
        this.callbacks.onRemoteStream(this.remoteStream);
      }
    };

    pc.onicecandidate = (event) => {
      if (this.isDisposed || !event.candidate) return;
      void this.publishAdminIceCandidate(event.candidate, seq);
    };

    pc.onconnectionstatechange = () => {
      if (this.isDisposed || this.pc !== pc) return;
      this.handleConnectionState(pc.connectionState);
    };

    pc.oniceconnectionstatechange = () => {
      if (this.isDisposed || this.pc !== pc) return;
      if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
        this.handleConnectionState('connected');
      } else if (pc.iceConnectionState === 'failed') {
        this.handleConnectionState('failed');
      }
    };

    try {
      const normalizedOffer = normalizeSdp(sdp);
      await pc.setRemoteDescription(
        new RTCSessionDescription({ type: 'offer', sdp: normalizedOffer }),
      );

      for (const candidate of this.pendingRemoteCandidates) {
        try {
          await pc.addIceCandidate(new RTCIceCandidate(candidate));
        } catch (err) {
          console.warn('Error adding buffered customer ICE candidate:', err);
        }
      }
      this.pendingRemoteCandidates = [];

      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);

      if (this.isDisposed || !answer.sdp) return;
      await this.publishAnswer(answer.sdp, seq);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to negotiate WebRTC answer.';
      this.callbacks.onConnectionStateChange('failed');
      this.callbacks.onError(msg);
    }
  }

  private handleConnectionState(state: RTCPeerConnectionState): void {
    if (state === 'connected') {
      if (this.connectionTimer) {
        clearTimeout(this.connectionTimer);
        this.connectionTimer = null;
      }
      this.callbacks.onConnectionStateChange('connected');
      void this.updateAdminSignalState('connected');
    } else if (state === 'connecting') {
      this.callbacks.onConnectionStateChange('connecting');
    } else if (state === 'failed') {
      if (this.connectionTimer) {
        clearTimeout(this.connectionTimer);
        this.connectionTimer = null;
      }
      this.callbacks.onConnectionStateChange('failed');
      this.callbacks.onError(
        'WebRTC ICE negotiation failed. Verify network connectivity or configure a TURN server.',
      );
    } else if (state === 'disconnected' || state === 'closed') {
      this.callbacks.onConnectionStateChange('disconnected');
    }
  }

  private async publishAnswer(sdp: string, seq: number): Promise<void> {
    const safeSdp = normalizeSdp(sdp);
    if (this.transport === 'rtdb' && rtdb) {
      const basePath = `webrtc_signaling/${this.sessionId}/${this.sessionToken}`;
      await set(ref(rtdb, `${basePath}/answer`), {
        type: 'answer',
        sdp: safeSdp,
        seq,
      });
      await update(ref(rtdb, `${basePath}/adminControl`), {
        adminState: 'connecting' as AdminSignalState,
        updatedAt: Date.now(),
      });
      return;
    }

    const channelRef = doc(db, 'sessions', this.sessionId, 'channels', this.sessionToken);
    try {
      await updateDoc(channelRef, {
        answerSdp: safeSdp,
        answerType: 'answer',
        adminState: 'connecting' as AdminSignalState,
        updatedAt: serverTimestamp(),
      });
      recordFirestoreWrite('sessionsAndAdmin', safeSdp.length + 512);
    } catch (error) {
      handleFirestoreError(
        error,
        OperationType.UPDATE,
        `sessions/${this.sessionId}/channels/${this.sessionToken}`,
      );
    }
  }

  private async updateAdminSignalState(adminState: AdminSignalState): Promise<void> {
    if (this.isDisposed) return;
    if (this.transport === 'rtdb' && rtdb) {
      try {
        await update(
          ref(rtdb, `webrtc_signaling/${this.sessionId}/${this.sessionToken}/adminControl`),
          {
            adminState,
            updatedAt: Date.now(),
          },
        );
      } catch {
        // Ignore teardown races
      }
      return;
    }

    try {
      await updateDoc(doc(db, 'sessions', this.sessionId, 'channels', this.sessionToken), {
        adminState,
        updatedAt: serverTimestamp(),
      });
      recordFirestoreWrite('sessionsAndAdmin', 512);
    } catch {
      // Ignore teardown races
    }
  }

  private async publishAdminIceCandidate(candidate: RTCIceCandidate, seq: number): Promise<void> {
    const candidateStr = sanitizeString(candidate.candidate, LIMITS.CANDIDATE_MAX);
    if (!candidateStr) return;
    const sdpMid = sanitizeString(candidate.sdpMid || '', LIMITS.SDP_MID_MAX);
    const sdpMLineIndex = Math.max(0, Math.min(64, candidate.sdpMLineIndex ?? 0));

    if (this.transport === 'rtdb' && rtdb) {
      try {
        await push(
          ref(rtdb, `webrtc_signaling/${this.sessionId}/${this.sessionToken}/adminCandidates`),
          {
            candidate: candidateStr,
            sdpMid,
            sdpMLineIndex,
            seq,
          },
        );
      } catch {
        // Ignore late candidates
      }
      return;
    }

    const candId = generateSafeId('ice');
    try {
      await setDoc(
        doc(db, 'sessions', this.sessionId, 'channels', this.sessionToken, 'candidates', candId),
        {
          sessionId: this.sessionId,
          channelToken: this.sessionToken,
          sender: 'admin',
          candidate: candidateStr,
          sdpMid,
          sdpMLineIndex,
          renegotiateSeq: seq,
          createdAt: serverTimestamp(),
        },
      );
      recordFirestoreWrite('sessionsAndAdmin', candidateStr.length + 256);
    } catch {
      // Ignore late candidates
    }
  }

  private enqueueOrAddRemoteCandidate(init: RTCIceCandidateInit): void {
    if (!this.pc || !this.pc.remoteDescription || !this.pc.remoteDescription.type) {
      this.pendingRemoteCandidates.push(init);
      return;
    }
    void this.pc.addIceCandidate(new RTCIceCandidate(init)).catch((err) => {
      console.warn('Error adding customer ICE candidate:', err);
    });
  }

  sendControlMessage(message: AdminControlMessage): boolean {
    if (!this.controlChannel || this.controlChannel.readyState !== 'open') {
      return false;
    }
    try {
      this.controlChannel.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Closes the local admin WebRTC viewer cleanly.
   * If terminateCustomerSession is true, signals the customer browser to immediately stop sharing.
   */
  async disconnect(terminateCustomerSession = false): Promise<void> {
    if (this.isDisposed) return;
    this.isDisposed = true;

    if (this.connectionTimer) {
      clearTimeout(this.connectionTimer);
      this.connectionTimer = null;
    }

    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers = [];

    if (this.controlChannel) {
      this.controlChannel.onopen = null;
      this.controlChannel.onclose = null;
      this.controlChannel.onmessage = null;
      try {
        this.controlChannel.close();
      } catch {
        // Ignore close errors
      }
      this.controlChannel = null;
      this.callbacks.onControlChannelStateChange?.(false);
    }

    if (this.pc) {
      this.pc.ondatachannel = null;
      this.pc.ontrack = null;
      this.pc.onicecandidate = null;
      this.pc.onconnectionstatechange = null;
      this.pc.oniceconnectionstatechange = null;
      this.pc.close();
      this.pc = null;
    }
    this.remoteStream = null;

    if (terminateCustomerSession) {
      await signalAdminTerminateSession(this.sessionId, this.sessionToken, this.transport);
    } else if (this.transport === 'rtdb' && rtdb) {
      try {
        await update(
          ref(rtdb, `webrtc_signaling/${this.sessionId}/${this.sessionToken}/adminControl`),
          {
            adminState: 'idle' as AdminSignalState,
            updatedAt: Date.now(),
          },
        );
      } catch {
        // Best effort
      }
    } else {
      try {
        await updateDoc(doc(db, 'sessions', this.sessionId, 'channels', this.sessionToken), {
          adminState: 'idle' as AdminSignalState,
          updatedAt: serverTimestamp(),
        });
        recordFirestoreWrite('sessionsAndAdmin', 512);
      } catch {
        // Best effort
      }
    }
  }
}

export async function signalAdminTerminateSession(
  sessionId: string,
  sessionToken: string,
  transport: SignalingTransport,
): Promise<void> {
  if (transport === 'rtdb' && rtdb) {
    try {
      const basePath = `webrtc_signaling/${sessionId}/${sessionToken}`;
      await update(ref(rtdb, `${basePath}/adminControl`), {
        adminState: 'disconnected' as AdminSignalState,
        updatedAt: Date.now(),
      });
      setTimeout(() => {
        if (rtdb) {
          void remove(ref(rtdb, basePath)).catch(() => undefined);
        }
      }, 4000);
    } catch {
      // Best effort
    }
    return;
  }

  try {
    await updateDoc(doc(db, 'sessions', sessionId, 'channels', sessionToken), {
      adminState: 'disconnected' as AdminSignalState,
      updatedAt: serverTimestamp(),
    });
    recordFirestoreWrite('sessionsAndAdmin', 512);
  } catch {
    // Channel may not exist or already closed
  }
}
