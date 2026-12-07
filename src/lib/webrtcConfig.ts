const DEFAULT_STUN_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
  { urls: 'stun:stun3.l.google.com:19302' },
];

export function getRtcConfiguration(): RTCConfiguration {
  const iceServers: RTCIceServer[] = [...DEFAULT_STUN_SERVERS];

  const customStun = import.meta.env.VITE_STUN_URL?.trim();
  if (customStun) {
    iceServers.unshift({ urls: customStun });
  }

  const turnUrl = import.meta.env.VITE_TURN_URL?.trim();
  const turnUsername = import.meta.env.VITE_TURN_USERNAME?.trim();
  const turnCredential = import.meta.env.VITE_TURN_CREDENTIAL?.trim();

  if (turnUrl) {
    const turnUrls = turnUrl
      .split(',')
      .map((u: string) => u.trim())
      .filter(Boolean);

    if (turnUrls.length > 0) {
      const turnServer: RTCIceServer = { urls: turnUrls };
      if (turnUsername) turnServer.username = turnUsername;
      if (turnCredential) turnServer.credential = turnCredential;
      iceServers.push(turnServer);
    }
  }

  return {
    iceServers,
    iceCandidatePoolSize: 8,
  };
}

export function isTurnConfigured(): boolean {
  return Boolean(import.meta.env.VITE_TURN_URL?.trim());
}
