// Validation constants synchronized verbatim with firebase-blueprint.json & firestore.rules
export const ID_PATTERN = /^[a-zA-Z0-9_-]+$/;

export const LIMITS = {
  SESSION_ID_MIN: 6,
  SESSION_ID_MAX: 32,
  TOKEN_MIN: 32,
  TOKEN_MAX: 64,
  CUSTOMER_LABEL_MAX: 80,
  BROWSER_INFO_MAX: 120,
  SCREEN_RESOLUTION_MAX: 32,
  EMAIL_MAX: 254,
  DISPLAY_NAME_MAX: 100,
  DETAILS_MAX: 240,
  SDP_MAX: 32000,
  CANDIDATE_MAX: 2048,
  SDP_MID_MAX: 128,
} as const;

const ALPHANUMERIC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const TOKEN_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';

function randomFromAlphabet(length: number, alphabet: string): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let result = '';
  for (let i = 0; i < length; i++) {
    result += alphabet[bytes[i] % alphabet.length];
  }
  return result;
}

export function generateSessionId(): string {
  return `MR-${randomFromAlphabet(10, ALPHANUMERIC)}`;
}

export function generateSessionToken(): string {
  // 48 characters from 64-symbol alphabet (~288 bits of entropy)
  return randomFromAlphabet(48, TOKEN_ALPHABET);
}

export function generateSafeId(prefix: string): string {
  const cleanPrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 12) || 'id';
  return `${cleanPrefix}_${randomFromAlphabet(16, TOKEN_ALPHABET)}`;
}

export function sanitizeString(value: string, maxLength: number, fallback = ''): string {
  const trimmed = value.trim().slice(0, maxLength);
  return trimmed.length > 0 ? trimmed : fallback;
}

/**
 * Normalizes a WebRTC SDP payload to RFC 4566 CRLF (\r\n) line endings.
 * Never strips the mandatory trailing \r\n from the final SDP line.
 */
export function normalizeSdp(sdp: string): string {
  const lines = sdp
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0);
  if (lines.length === 0) return '';
  const normalized = `${lines.join('\r\n')}\r\n`;
  if (normalized.length > LIMITS.SDP_MAX) {
    throw new Error(`SDP payload exceeds maximum allowed size (${LIMITS.SDP_MAX} bytes).`);
  }
  return normalized;
}

export function isValidIdentifier(value: string, min = 1, max = 128): boolean {
  return value.length >= min && value.length <= max && ID_PATTERN.test(value);
}

export function detectBrowserSummary(): { customerLabel: string; browserInfo: string } {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : 'Unknown Browser';

  let browser = 'Browser';
  if (ua.includes('Edg/')) browser = 'Microsoft Edge';
  else if (ua.includes('OPR/') || ua.includes('Opera')) browser = 'Opera';
  else if (ua.includes('Chrome/')) browser = 'Google Chrome';
  else if (ua.includes('Firefox/')) browser = 'Mozilla Firefox';
  else if (ua.includes('Safari/')) browser = 'Safari';

  let os = 'Desktop';
  if (ua.includes('Windows')) os = 'Windows';
  else if (ua.includes('Mac OS X')) os = 'macOS';
  else if (ua.includes('CrOS')) os = 'ChromeOS';
  else if (ua.includes('Linux')) os = 'Linux';
  else if (ua.includes('Android')) os = 'Android';
  else if (ua.includes('iPhone') || ua.includes('iPad')) os = 'iOS';

  const customerLabel = sanitizeString(`${browser} on ${os}`, LIMITS.CUSTOMER_LABEL_MAX, 'Customer Device');
  const browserInfo = sanitizeString(`${browser} (${os})`, LIMITS.BROWSER_INFO_MAX, 'Web Browser');
  return { customerLabel, browserInfo };
}
