import {
  AnyGraphicsPreset,
  GraphicsPreset,
  GraphicsVariant,
  normalizeGraphicsPreset,
  normalizeGraphicsVariant
} from './GraphicsSettings';
import { normalizeRoomCode } from '../multiplayer/Protocol';

export const MILESTONE_V1_LIVE_URL = 'https://a28f8a04.minecraft-web-2nn.pages.dev/';
export const MILESTONE_V1_RELEASE_URL = 'https://github.com/muneeb-1o1/Minecraft-Web/releases/tag/v1.0.0-horizon-wildlife';

export interface ParsedLaunchParams {
  seed?: number;
  seedRaw?: string;
  name?: string;
  gameMode?: 'survival' | 'creative';
  worldType?: 'default' | 'flat' | 'amplified';
  preset?: GraphicsPreset;
  variant?: GraphicsVariant;
  edition?: 'v1.0';
  bench?: boolean;
  room?: string;
  relay?: string;
}

const VALID_PRESETS = new Set<string>([
  'potato',
  'low',
  'medium',
  'high',
  'ultra',
  'cinematic',
  'fast'
]);

const VALID_VARIANTS = new Set<string>([
  'photoreal',
  'realistic',
  'ultra-realistic',
  'pbr',
  'vibrant',
  'bsl',
  'fantasy',
  'complementary',
  'vanilla-plus',
  'vanilla',
  'classic',
  'filmic',
  'cinema',
  'noir',
  'moody'
]);

export function hashSeedString(raw: string): number {
  let h = 2166136261;
  for (let i = 0; i < raw.length; i++) {
    h ^= raw.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h | 0) % 2147483647;
}

export function sanitizeRelayUrl(raw: string | null | undefined): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed || trimmed.length > 180 || /[\s\u0000-\u001f]/.test(trimmed)) {
    return undefined;
  }
  try {
    const url = new URL(trimmed);
    if (url.username || url.password) {
      return undefined;
    }
    const protocol = url.protocol.toLowerCase();
    if (protocol === 'wss:' || protocol === 'https:') {
      return url.hostname ? trimmed : undefined;
    }
    if (protocol === 'ws:' || protocol === 'http:') {
      const host = url.hostname.toLowerCase();
      if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]') {
        return trimmed;
      }
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function isExternalRelayUrl(relayUrl: string, currentOrigin?: string): boolean {
  const clean = sanitizeRelayUrl(relayUrl);
  if (!clean) return false;
  try {
    const relay = new URL(clean);
    const host = relay.hostname.toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]') {
      return false;
    }
    if (currentOrigin) {
      const current = new URL(currentOrigin);
      if (relay.host.toLowerCase() === current.host.toLowerCase()) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

export function parseLaunchParams(search: string): ParsedLaunchParams {
  const out: ParsedLaunchParams = {};
  if (!search) return out;

  const qs = search.startsWith('?') ? search.slice(1) : search;
  const params = new URLSearchParams(qs);

  const benchRaw = params.get('bench')?.trim().toLowerCase();
  if (benchRaw === '1' || benchRaw === 'true') {
    out.bench = true;
  }

  const seedRaw = params.get('seed')?.trim();
  if (seedRaw) {
    out.seedRaw = seedRaw;
    if (/^-?\d+$/.test(seedRaw)) {
      const n = Number.parseInt(seedRaw, 10);
      if (Number.isFinite(n)) {
        out.seed = Math.trunc(n);
      }
    } else {
      out.seed = hashSeedString(seedRaw);
    }
  }

  const modeRaw = params.get('mode')?.trim().toLowerCase();
  if (modeRaw === 'survival' || modeRaw === 'creative') {
    out.gameMode = modeRaw;
  }

  const typeRaw = params.get('type')?.trim().toLowerCase();
  if (typeRaw === 'default' || typeRaw === 'flat' || typeRaw === 'amplified') {
    out.worldType = typeRaw;
  }

  const presetRaw = params.get('preset')?.trim().toLowerCase();
  if (presetRaw && VALID_PRESETS.has(presetRaw)) {
    out.preset = normalizeGraphicsPreset(presetRaw as AnyGraphicsPreset);
  }

  const variantRaw = (params.get('variant') ?? params.get('style'))?.trim().toLowerCase();
  if (variantRaw && VALID_VARIANTS.has(variantRaw)) {
    out.variant = normalizeGraphicsVariant(variantRaw);
  }

  const editionRaw = (params.get('edition') ?? params.get('version') ?? params.get('v'))?.trim().toLowerCase();
  if (editionRaw === 'v1' || editionRaw === 'v1.0' || editionRaw === '1.0' || editionRaw === '1.0.0') {
    out.edition = 'v1.0';
  }

  const nameRaw = params.get('name')?.trim();
  if (nameRaw) {
    out.name = nameRaw.slice(0, 40);
  }

  const normalizedRoom = normalizeRoomCode(params.get('room'));
  if (normalizedRoom) {
    out.room = normalizedRoom;
  }

  const cleanRelay = sanitizeRelayUrl(params.get('relay'));
  if (cleanRelay) {
    out.relay = cleanRelay;
  }

  return out;
}

export function buildShareUrl(
  baseHref: string,
  meta: {
    seed: number;
    worldType: 'default' | 'flat' | 'amplified';
    gameMode: 'survival' | 'creative';
    name?: string;
  },
  preset?: GraphicsPreset,
  variant?: GraphicsVariant,
  coOp?: {
    room?: string;
    relay?: string;
  }
): string {
  const url = new URL(baseHref);
  url.searchParams.delete('bench');
  url.searchParams.delete('style');
  url.searchParams.set('seed', String(Math.trunc(meta.seed)));
  url.searchParams.set('mode', meta.gameMode);
  url.searchParams.set('type', meta.worldType);
  if (preset) {
    url.searchParams.set('preset', preset);
  } else {
    url.searchParams.delete('preset');
  }
  if (variant) {
    url.searchParams.set('variant', variant);
  } else {
    url.searchParams.delete('variant');
  }
  if (meta.name && meta.name.trim()) {
    url.searchParams.set('name', meta.name.trim().slice(0, 40));
  } else {
    url.searchParams.delete('name');
  }
  const normalizedRoom = normalizeRoomCode(coOp?.room);
  if (normalizedRoom) {
    url.searchParams.set('room', normalizedRoom);
  } else {
    url.searchParams.delete('room');
  }
  const cleanRelay = sanitizeRelayUrl(coOp?.relay);
  if (cleanRelay) {
    url.searchParams.set('relay', cleanRelay);
  } else {
    url.searchParams.delete('relay');
  }
  return url.toString();
}
