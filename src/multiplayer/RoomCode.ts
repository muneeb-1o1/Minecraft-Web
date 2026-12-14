export const ROOM_CODE_LENGTH = 6;
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const ROOM_CHAR_SET = new Set(ROOM_CODE_ALPHABET.split(''));

export function generateRoomCode(): string {
  let code = '';
  const bytes = new Uint8Array(ROOM_CODE_LENGTH);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
    code += ROOM_CODE_ALPHABET[bytes[i] % ROOM_CODE_ALPHABET.length];
  }
  return code;
}

export function extractRoomCodeCandidate(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/(?:[?&]|^)room=([^&#\s]+)/i);
  if (match && match[1]) {
    try {
      return decodeURIComponent(match[1]);
    } catch {
      return match[1];
    }
  }
  return trimmed;
}

export function sanitizeRoomCodeInput(raw: string | null | undefined): string {
  if (typeof raw !== 'string') return '';
  return extractRoomCodeCandidate(raw)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, ROOM_CODE_LENGTH);
}

export function hasAmbiguousRoomCodeChars(raw: string | null | undefined): boolean {
  if (typeof raw !== 'string') return false;
  return /[01OI]/i.test(extractRoomCodeCandidate(raw));
}

export function normalizeRoomCode(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = extractRoomCodeCandidate(raw).trim().toUpperCase().replace(/[\s-]+/g, '');
  if (cleaned.length !== ROOM_CODE_LENGTH) return null;
  for (let i = 0; i < cleaned.length; i++) {
    if (!ROOM_CHAR_SET.has(cleaned[i])) return null;
  }
  return cleaned;
}

export function isValidRoomCode(raw: string | null | undefined): boolean {
  return normalizeRoomCode(raw) !== null;
}
