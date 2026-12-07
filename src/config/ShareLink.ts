import {
  AnyGraphicsPreset,
  GraphicsPreset,
  GraphicsVariant,
  normalizeGraphicsPreset,
  normalizeGraphicsVariant
} from './GraphicsSettings';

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

  const roomRaw = params.get('room')?.trim().toUpperCase().replace(/[\s-]+/g, '');
  if (roomRaw && /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/.test(roomRaw)) {
    out.room = roomRaw;
  }

  const relayRaw = params.get('relay')?.trim();
  if (relayRaw && /^(wss?|https?):\/\//i.test(relayRaw)) {
    out.relay = relayRaw.slice(0, 180);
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
  if (coOp?.room && /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/.test(coOp.room.trim().toUpperCase())) {
    url.searchParams.set('room', coOp.room.trim().toUpperCase());
  } else {
    url.searchParams.delete('room');
  }
  if (coOp?.relay && /^(wss?|https?):\/\//i.test(coOp.relay.trim())) {
    url.searchParams.set('relay', coOp.relay.trim().slice(0, 180));
  } else {
    url.searchParams.delete('relay');
  }
  return url.toString();
}
