import type { Timestamp } from 'firebase/firestore';

export type SessionStatus = 'waiting' | 'active' | 'disconnected';
export type ConnectionStatus = 'pending' | 'connecting' | 'connected' | 'failed' | 'disconnected';
export type SignalingTransport = 'rtdb' | 'firestore';
export type CustomerSignalState = 'ready' | 'connecting' | 'connected' | 'disconnected';
export type AdminSignalState = 'idle' | 'requesting' | 'connecting' | 'connected' | 'disconnected';

export type SessionEventType =
  | 'session_started'
  | 'admin_connected'
  | 'admin_disconnected'
  | 'customer_stopped'
  | 'connection_failed';

export interface AdminRecord {
  uid: string;
  email: string;
  role: 'admin';
  createdAt: Timestamp;
}

export interface UserProfile {
  uid: string;
  email: string;
  displayName: string;
  role: 'admin';
  createdAt: Timestamp;
  lastLoginAt: Timestamp;
}

export interface ScreenSession {
  sessionId: string;
  sessionToken: string;
  disconnectProof: string;
  status: SessionStatus;
  connectionStatus: ConnectionStatus;
  signalingTransport: SignalingTransport;
  customerLabel: string;
  browserInfo: string;
  screenResolution: string;
  authorizedAdminUid: string;
  authorizedAdminEmail: string;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
  expiresAt: Timestamp | null;
}

export interface SignalingChannelDoc {
  sessionId: string;
  channelToken: string;
  offerSdp: string;
  offerType: '' | 'offer';
  answerSdp: string;
  answerType: '' | 'answer';
  customerState: CustomerSignalState;
  adminState: AdminSignalState;
  renegotiateSeq: number;
  updatedAt: Timestamp | null;
}

export interface IceCandidateDoc {
  sessionId: string;
  channelToken: string;
  sender: 'customer' | 'admin';
  candidate: string;
  sdpMid: string;
  sdpMLineIndex: number;
  renegotiateSeq: number;
  createdAt: Timestamp | null;
}

export interface SessionLogEntry {
  id: string;
  sessionId: string;
  event: SessionEventType;
  actorRole: 'customer' | 'admin';
  actorId: string;
  details: string;
  sessionTokenProof: string;
  createdAt: Timestamp | null;
}
