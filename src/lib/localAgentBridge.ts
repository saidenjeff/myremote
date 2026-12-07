import type { AdminControlMessage } from './remoteControl';

export type LocalAgentConnectionState = 'disconnected' | 'connecting' | 'connected' | 'error';

export const LOCAL_AGENT_PORT = 47821;

export interface LocalAgentCallbacks {
  onStateChange: (state: LocalAgentConnectionState, message?: string) => void;
}

/**
 * Connects the customer's browser tab to the local MyRemote Windows Control Agent
 * running on ws://127.0.0.1:47821 using the one-time pairing token printed by the agent.
 */
export class LocalAgentBridge {
  private ws: WebSocket | null = null;
  private state: LocalAgentConnectionState = 'disconnected';
  private readonly callbacks: LocalAgentCallbacks;

  constructor(callbacks: LocalAgentCallbacks) {
    this.callbacks = callbacks;
  }

  getState(): LocalAgentConnectionState {
    return this.state;
  }

  isConnected(): boolean {
    return this.state === 'connected' && this.ws?.readyState === WebSocket.OPEN;
  }

  connect(pairingToken: string): void {
    const cleanToken = pairingToken.trim();
    if (!cleanToken) {
      this.setState('error', 'Enter the 12-character pairing token shown in the Desktop Agent window.');
      return;
    }

    this.disconnect();
    this.setState('connecting', 'Connecting to local MyRemote Control Agent…');

    let socket: WebSocket;
    try {
      const url = `ws://127.0.0.1:${LOCAL_AGENT_PORT}/?token=${encodeURIComponent(cleanToken)}`;
      socket = new WebSocket(url);
    } catch (err) {
      this.setState(
        'error',
        err instanceof Error ? err.message : 'Unable to open localhost WebSocket connection.',
      );
      return;
    }

    this.ws = socket;

    const timeout = setTimeout(() => {
      if (this.ws === socket && socket.readyState !== WebSocket.OPEN) {
        socket.close();
        this.setState(
          'error',
          'Could not reach the local MyRemote Control Agent on 127.0.0.1:47821. Make sure Start-MyRemote-Agent.bat is running.',
        );
      }
    }, 5000);

    socket.onopen = () => {
      clearTimeout(timeout);
      if (this.ws !== socket) return;
      this.setState('connected', 'Desktop Control Agent connected (OS mouse & keyboard ready).');
    };

    socket.onerror = () => {
      clearTimeout(timeout);
      if (this.ws !== socket) return;
      this.setState(
        'error',
        'Connection failed. Verify the Desktop Control Agent is running and the pairing token matches.',
      );
    };

    socket.onclose = (event) => {
      clearTimeout(timeout);
      if (this.ws !== socket) return;
      this.ws = null;
      if (this.state === 'connected') {
        this.setState(
          'disconnected',
          event.reason || 'Desktop Control Agent disconnected.',
        );
      } else if (this.state !== 'error') {
        this.setState(
          'error',
          'Desktop Control Agent rejected the connection. Check that your pairing token is exact.',
        );
      }
    };
  }

  sendInput(message: AdminControlMessage): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    if (
      message.type === 'mouse_move' ||
      message.type === 'mouse_down' ||
      message.type === 'mouse_up' ||
      message.type === 'mouse_wheel' ||
      message.type === 'key_down' ||
      message.type === 'key_up'
    ) {
      try {
        this.ws.send(JSON.stringify(message));
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }

  disconnect(): void {
    if (this.ws) {
      const s = this.ws;
      this.ws = null;
      s.onopen = null;
      s.onerror = null;
      s.onclose = null;
      try {
        s.close(1000, 'Customer closed bridge');
      } catch {
        // Ignore close errors
      }
    }
    if (this.state !== 'disconnected') {
      this.setState('disconnected');
    }
  }

  private setState(next: LocalAgentConnectionState, message?: string): void {
    this.state = next;
    this.callbacks.onStateChange(next, message);
  }
}
