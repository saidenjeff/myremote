export type MouseButtonName = 'left' | 'middle' | 'right';

export type AdminControlMessage =
  | { type: 'control_request'; adminEmail: string }
  | { type: 'control_release' }
  | { type: 'mouse_move'; x: number; y: number }
  | { type: 'mouse_down'; button: MouseButtonName; x: number; y: number }
  | { type: 'mouse_up'; button: MouseButtonName; x: number; y: number }
  | { type: 'mouse_wheel'; deltaX: number; deltaY: number }
  | {
      type: 'key_down';
      key: string;
      code: string;
      ctrlKey: boolean;
      altKey: boolean;
      shiftKey: boolean;
      metaKey: boolean;
    }
  | {
      type: 'key_up';
      key: string;
      code: string;
      ctrlKey: boolean;
      altKey: boolean;
      shiftKey: boolean;
      metaKey: boolean;
    };

export type CustomerControlMessage =
  | {
      type: 'control_status';
      granted: boolean;
      agentConnected: boolean;
      reason?: string;
    }
  | {
      type: 'agent_status';
      agentConnected: boolean;
    };

export type RemoteControlMessage = AdminControlMessage | CustomerControlMessage;

export type ControlGrantState = 'idle' | 'requested' | 'granted' | 'denied';

export function mapMouseButton(button: number): MouseButtonName | null {
  if (button === 0) return 'left';
  if (button === 1) return 'middle';
  if (button === 2) return 'right';
  return null;
}

/**
 * Maps client pointer coordinates inside an `object-contain` <video> element
 * to exact normalized [0..1, 0..1] coordinates of the actual remote display frame.
 * Returns null if the cursor is over the black letterbox/pillarbox area.
 */
export function getNormalizedVideoCoords(
  video: HTMLVideoElement,
  clientX: number,
  clientY: number,
): { x: number; y: number } | null {
  const rect = video.getBoundingClientRect();
  if (!rect.width || !rect.height || !video.videoWidth || !video.videoHeight) {
    return null;
  }

  const containerRatio = rect.width / rect.height;
  const videoRatio = video.videoWidth / video.videoHeight;

  let renderWidth = rect.width;
  let renderHeight = rect.height;
  let offsetX = 0;
  let offsetY = 0;

  if (containerRatio > videoRatio) {
    renderHeight = rect.height;
    renderWidth = rect.height * videoRatio;
    offsetX = (rect.width - renderWidth) / 2;
  } else {
    renderWidth = rect.width;
    renderHeight = rect.width / videoRatio;
    offsetY = (rect.height - renderHeight) / 2;
  }

  const relX = (clientX - rect.left - offsetX) / renderWidth;
  const relY = (clientY - rect.top - offsetY) / renderHeight;

  if (relX < 0 || relX > 1 || relY < 0 || relY > 1) {
    return null;
  }

  return {
    x: Math.max(0, Math.min(1, relX)),
    y: Math.max(0, Math.min(1, relY)),
  };
}

export function parseRemoteControlMessage(raw: unknown): RemoteControlMessage | null {
  if (typeof raw !== 'string' || raw.length > 4096) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<RemoteControlMessage>;
    if (!parsed || typeof parsed !== 'object' || typeof parsed.type !== 'string') {
      return null;
    }
    switch (parsed.type) {
      case 'control_request':
      case 'control_release':
      case 'mouse_move':
      case 'mouse_down':
      case 'mouse_up':
      case 'mouse_wheel':
      case 'key_down':
      case 'key_up':
      case 'control_status':
      case 'agent_status':
        return parsed as RemoteControlMessage;
      default:
        return null;
    }
  } catch {
    return null;
  }
}
