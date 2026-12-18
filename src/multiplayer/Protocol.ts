import type { Block, ItemEnchantment } from '../world/BlockTypes';
import { CHUNK_HEIGHT, CHUNK_VOLUME } from '../world/WorldConstants';
import type { WorkerDimension, WorkerWorldType } from '../world/ChunkWorker';
import type { WeatherType } from '../gameplay/WeatherSystem';
import { normalizeRoomCode } from './RoomCode';

export {
  ROOM_CODE_LENGTH,
  ROOM_CODE_ALPHABET,
  generateRoomCode,
  extractRoomCodeCandidate,
  sanitizeRoomCodeInput,
  hasAmbiguousRoomCodeChars,
  normalizeRoomCode,
  isValidRoomCode
} from './RoomCode';

export const PACKET_VERSION = 1 as const;
export const PROTOCOL_VERSION = 2;
export const MAX_ROOM_PLAYERS = 8;

export type GameMode = 'survival' | 'creative';
export type ContainerSyncKind = 'chest' | 'furnace' | 'brewing' | 'lever';

export interface PeerSummary {
  peerId: string;
  name: string;
  colorIndex: number;
  isHost: boolean;
  joinedAt: number;
  pingMs: number;
  dimension: WorkerDimension;
  gameMode: GameMode;
  sneaking: boolean;
  health: number;
}

export interface SerializedBlockDeltaChunk {
  dimension: WorkerDimension;
  cx: number;
  cz: number;
  /** Delta-indexed sparse pairs [deltaIdx0, block0, deltaIdx1, block1, ...] sorted ascending by linear chunk index */
  pairsRle: number[];
}

export interface SerializedMobSnapshotEntry {
  id: number;
  type: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  hp: number;
  maxHp: number;
  baby?: boolean;
  angry?: boolean;
}

export interface BatchEditWire {
  x: number;
  y: number;
  z: number;
  block: Block;
}

export interface DroppedItemSnapshot {
  itemUid: string;
  id: number;
  count: number;
  pos: [number, number, number];
  velocity: [number, number, number];
  age: number;
  durability?: number;
  maxDurability?: number;
  enchantments?: ItemEnchantment[];
}

export interface ItemPickupGrant {
  id: number;
  count: number;
  durability?: number;
  maxDurability?: number;
  enchantments?: ItemEnchantment[];
}

export type NetPacket =
  | {
      v: 1;
      t: '_relay_init';
      peerId: string;
      hostId: string;
      peerIds: string[];
      roomCode: string;
    }
  | {
      v: 1;
      t: '_relay_peer_joined';
      peerId: string;
    }
  | {
      v: 1;
      t: '_relay_peer_left';
      peerId: string;
      newHostId: string | null;
    }
  | {
      v: 1;
      t: 'hello';
      peerId: string;
      name: string;
      protocol: number;
      _to?: string;
    }
  | {
      v: 1;
      t: 'welcome';
      peerId: string;
      hostId: string;
      roomCode: string;
      seed: number;
      worldType: WorkerWorldType;
      worldName: string;
      pvp: boolean;
      peers: PeerSummary[];
      seq: number;
      _to?: string;
    }
  | {
      v: 1;
      t: 'world_snapshot';
      hostId: string;
      dimension: WorkerDimension;
      time: number;
      dayCount: number;
      weather: WeatherType;
      spawn: [number, number, number];
      dimensionDeltas: SerializedBlockDeltaChunk[];
      chests: Record<string, any>;
      furnaces: Record<string, any>;
      brewingStands: Record<string, any>;
      levers: [string, boolean][];
      dragonDefeated?: boolean;
      droppedItems?: DroppedItemSnapshot[];
      _to?: string;
    }
  | {
      v: 1;
      t: 'peer_join';
      peer: PeerSummary;
      _to?: string;
    }
  | {
      v: 1;
      t: 'peer_leave';
      peerId: string;
      reason?: string;
      newHostId?: string;
    }
  | {
      v: 1;
      t: 'host_migrate';
      newHostId: string;
      peers: PeerSummary[];
    }
  | {
      v: 1;
      t: 'player_state';
      peerId: string;
      x: number;
      y: number;
      z: number;
      yaw: number;
      pitch: number;
      vx: number;
      vy: number;
      vz: number;
      dim: WorkerDimension;
      sneaking: boolean;
      sprinting: boolean;
      swinging: boolean;
      flying?: boolean;
      swimming?: boolean;
      held: number;
      armor: [number, number, number, number];
      health: number;
      gm: GameMode;
    }
  | {
      v: 1;
      t: 'emote';
      peerId: string;
      emote: 'wave' | 'celebrate' | 'here';
      x: number;
      y: number;
      z: number;
      ts: number;
    }
  | {
      v: 1;
      t: 'block_set';
      peerId: string;
      dim: WorkerDimension;
      x: number;
      y: number;
      z: number;
      block: Block;
      fx?: 'break' | 'place';
      prevBlock?: Block;
    }
  | {
      v: 1;
      t: 'block_batch';
      peerId: string;
      dim: WorkerDimension;
      edits: BatchEditWire[];
      fx?: 'explosion' | 'portal' | 'place' | 'fluid';
    }
  | {
      v: 1;
      t: 'time_weather';
      peerId?: string;
      time: number;
      dayCount: number;
      weather: WeatherType;
      pvp?: boolean;
      sleeper?: string;
    }
  | {
      v: 1;
      t: 'chat';
      peerId: string;
      sender: string;
      text: string;
      kind?: 'chat' | 'system' | 'death';
    }
  | {
      v: 1;
      t: 'container_sync';
      peerId: string;
      kind: ContainerSyncKind;
      key: string;
      data: any;
    }
  | {
      v: 1;
      t: 'mob_snapshot';
      dim: WorkerDimension;
      mobs: SerializedMobSnapshotEntry[];
    }
  | {
      v: 1;
      t: 'mob_hit';
      peerId: string;
      mobId: number;
      damage: number;
      kx: number;
      ky: number;
      kz: number;
      _to?: string;
    }
  | {
      v: 1;
      t: 'item_spawn';
      peerId: string;
      itemUid: string;
      dim?: WorkerDimension;
      status?: 'request' | 'accepted' | 'rejected';
      _to?: string;
      id: number;
      count: number;
      x: number;
      y: number;
      z: number;
      vx?: number;
      vy?: number;
      vz?: number;
      dur?: number;
      maxDur?: number;
      ench?: any[];
    }
  | {
      v: 1;
      t: 'item_pickup';
      peerId: string;
      itemUid: string;
      status?: 'request' | 'accepted';
      pickedUpBy?: string;
      item?: ItemPickupGrant;
    }
  | {
      v: 1;
      t: 'player_damage';
      targetPeerId: string;
      attackerId: string;
      damage: number;
      kx: number;
      ky: number;
      kz: number;
      _to?: string;
    }
  | {
      v: 1;
      t: 'tnt_prime';
      peerId: string;
      dim: WorkerDimension;
      x: number;
      y: number;
      z: number;
    }
  | {
      v: 1;
      t: 'ping';
      peerId: string;
      sentAt: number;
      targetPeerId?: string;
      _to?: string;
    }
  | {
      v: 1;
      t: 'pong';
      peerId: string;
      sentAt: number;
      pingMs?: number;
      _to?: string;
    }
  | {
      v: 1;
      t: 'kick';
      targetPeerId: string;
      reason: string;
      byPeerId?: string;
      _to?: string;
    }
  | {
      v: 1;
      t: 'voice_offer';
      peerId: string;
      sdp: { type: RTCSdpType; sdp: string };
      _to?: string;
    }
  | {
      v: 1;
      t: 'voice_answer';
      peerId: string;
      sdp: { type: RTCSdpType; sdp: string };
      _to?: string;
    }
  | {
      v: 1;
      t: 'voice_ice';
      peerId: string;
      candidate: { candidate: string; sdpMid?: string | null; sdpMLineIndex?: number | null };
      _to?: string;
    }
  | {
      v: 1;
      t: 'voice_state';
      peerId: string;
      micActive: boolean;
      deafened: boolean;
      speaking: boolean;
      _to?: string;
    }
  | {
      v: 1;
      t: 'voice_audio';
      peerId: string;
      sr: number;
      seq: number;
      ulaw: string;
      _to?: string;
    };

export type VoiceNetPacket = Extract<
  NetPacket,
  { t: 'voice_offer' | 'voice_answer' | 'voice_ice' | 'voice_state' | 'voice_audio' }
>;

export function createPeerId(): string {
  const rand = Math.random().toString(36).slice(2, 8);
  const time = Date.now().toString(36).slice(-4);
  return `p_${time}${rand}`;
}

export function sanitizePlayerName(raw: string | null | undefined): string {
  if (typeof raw !== 'string') return 'Player';
  const stripped = raw
    .replace(/§[0-9a-fk-or]/gi, '')
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .trim()
    .slice(0, 16);
  return stripped || 'Player';
}

export function sanitizeChatText(raw: string | null | undefined): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
    .slice(0, 220);
}

export function isValidDimension(dim: unknown): dim is WorkerDimension {
  return dim === 'overworld' || dim === 'nether' || dim === 'end';
}

export function isValidWorldType(wt: unknown): wt is WorkerWorldType {
  return wt === 'default' || wt === 'flat' || wt === 'amplified';
}

export function isValidWeather(w: unknown): w is WeatherType {
  return w === 'clear' || w === 'rain' || w === 'thunder';
}

export function getDimensionBlockKey(dim: WorkerDimension, x: number, y: number, z: number): string {
  return `${dim}:${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
}

export function parseDimensionBlockKey(
  key: string,
  fallbackDim: WorkerDimension = 'overworld'
): { dimension: WorkerDimension; x: number; y: number; z: number } | null {
  if (typeof key !== 'string') return null;
  const colonIdx = key.indexOf(':');
  let dim: WorkerDimension = fallbackDim;
  let coordsPart = key;
  if (colonIdx !== -1) {
    const maybeDim = key.slice(0, colonIdx);
    if (isValidDimension(maybeDim)) {
      dim = maybeDim;
      coordsPart = key.slice(colonIdx + 1);
    }
  }
  const parts = coordsPart.split(',');
  if (parts.length !== 3) return null;
  const x = Number(parts[0]);
  const y = Number(parts[1]);
  const z = Number(parts[2]);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
  return { dimension: dim, x: Math.floor(x), y: Math.floor(y), z: Math.floor(z) };
}

/**
 * Encodes a sparse chunk block-delta map (`linearChunkIndex -> Block`) into compact
 * delta-offset pairs `[deltaIdx0, block0, deltaIdx1, block1, ...]`.
 */
export function encodeSparseDeltas(deltas: Map<number, Block>): number[] {
  if (deltas.size === 0) return [];
  const sorted = Array.from(deltas.entries()).sort((a, b) => a[0] - b[0]);
  const out: number[] = [];
  let prevIdx = 0;
  for (let i = 0; i < sorted.length; i++) {
    const [idx, block] = sorted[i];
    if (idx < 0 || idx >= CHUNK_VOLUME) continue;
    out.push(idx - prevIdx, block & 0xff);
    prevIdx = idx;
  }
  return out;
}

export function decodeSparseDeltas(pairsRle: ReadonlyArray<number>): { idx: number; block: Block }[] {
  const out: { idx: number; block: Block }[] = [];
  if (!Array.isArray(pairsRle)) return out;
  let cursor = 0;
  for (let i = 0; i + 1 < pairsRle.length; i += 2) {
    const delta = Math.trunc(pairsRle[i]);
    const block = Math.trunc(pairsRle[i + 1]);
    if (!Number.isFinite(delta) || delta < 0 || !Number.isFinite(block)) continue;
    cursor += delta;
    if (cursor < 0 || cursor >= CHUNK_VOLUME) break;
    out.push({ idx: cursor, block: (block & 0xff) as Block });
  }
  return out;
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function clampBlockId(v: unknown): Block | null {
  if (!isFiniteNum(v)) return null;
  const b = Math.trunc(v);
  if (b < 0 || b > 255) return null;
  return b as Block;
}

export function parseNetPacket(raw: unknown): NetPacket | null {
  let obj: any = raw;
  if (typeof raw === 'string') {
    if (raw.length > 1024 * 1024) return null;
    try {
      obj = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== 'object') return null;
  if (obj.v !== PACKET_VERSION || typeof obj.t !== 'string') return null;

  switch (obj.t) {
    case '_relay_init': {
      if (typeof obj.peerId !== 'string' || typeof obj.hostId !== 'string' || !Array.isArray(obj.peerIds)) {
        return null;
      }
      return {
        v: 1,
        t: '_relay_init',
        peerId: obj.peerId.slice(0, 48),
        hostId: obj.hostId.slice(0, 48),
        peerIds: obj.peerIds.filter((id: unknown): id is string => typeof id === 'string').slice(0, MAX_ROOM_PLAYERS),
        roomCode: normalizeRoomCode(obj.roomCode) || String(obj.roomCode || '').slice(0, 12)
      };
    }
    case '_relay_peer_joined':
      if (typeof obj.peerId !== 'string') return null;
      return { v: 1, t: '_relay_peer_joined', peerId: obj.peerId.slice(0, 48) };
    case '_relay_peer_left':
      if (typeof obj.peerId !== 'string') return null;
      return {
        v: 1,
        t: '_relay_peer_left',
        peerId: obj.peerId.slice(0, 48),
        newHostId: typeof obj.newHostId === 'string' ? obj.newHostId.slice(0, 48) : null
      };
    case 'hello':
      if (typeof obj.peerId !== 'string' || !isFiniteNum(obj.protocol)) return null;
      return {
        v: 1,
        t: 'hello',
        peerId: obj.peerId.slice(0, 48),
        name: sanitizePlayerName(obj.name),
        protocol: Math.trunc(obj.protocol),
        _to: typeof obj._to === 'string' ? obj._to.slice(0, 48) : undefined
      };
    case 'welcome': {
      const code = normalizeRoomCode(obj.roomCode);
      if (typeof obj.peerId !== 'string' || typeof obj.hostId !== 'string' || !code || !isFiniteNum(obj.seed)) {
        return null;
      }
      return {
        v: 1,
        t: 'welcome',
        peerId: obj.peerId.slice(0, 48),
        hostId: obj.hostId.slice(0, 48),
        roomCode: code,
        seed: Math.trunc(obj.seed),
        worldType: isValidWorldType(obj.worldType) ? obj.worldType : 'default',
        worldName: typeof obj.worldName === 'string' ? obj.worldName.slice(0, 32) : 'Co-op World',
        pvp: Boolean(obj.pvp),
        peers: Array.isArray(obj.peers) ? obj.peers.slice(0, MAX_ROOM_PLAYERS) : [],
        seq: isFiniteNum(obj.seq) ? Math.trunc(obj.seq) : 0,
        _to: typeof obj._to === 'string' ? obj._to.slice(0, 48) : undefined
      };
    }
    case 'world_snapshot': {
      if (typeof obj.hostId !== 'string' || !isFiniteNum(obj.time) || !Array.isArray(obj.spawn) || obj.spawn.length !== 3) {
        return null;
      }
      const [sx, sy, sz] = obj.spawn;
      if (!isFiniteNum(sx) || !isFiniteNum(sy) || !isFiniteNum(sz)) return null;
      const droppedItems: DroppedItemSnapshot[] = [];
      if (Array.isArray(obj.droppedItems)) {
        for (const item of obj.droppedItems.slice(0, 512)) {
          if (
            !item ||
            typeof item.itemUid !== 'string' ||
            !isFiniteNum(item.id) ||
            !isFiniteNum(item.count) ||
            !Array.isArray(item.pos) ||
            item.pos.length !== 3 ||
            !item.pos.every(isFiniteNum)
          ) {
            continue;
          }
          const velocity =
            Array.isArray(item.velocity) && item.velocity.length === 3 && item.velocity.every(isFiniteNum)
              ? ([item.velocity[0], item.velocity[1], item.velocity[2]] as [number, number, number])
              : ([0, 0, 0] as [number, number, number]);
          const enchantments = Array.isArray(item.enchantments)
            ? item.enchantments
                .filter((enchantment: any) =>
                  enchantment &&
                  typeof enchantment.type === 'string' &&
                  isFiniteNum(enchantment.level)
                )
                .slice(0, 8)
                .map((enchantment: any) => ({
                  type: enchantment.type,
                  level: Math.max(1, Math.trunc(enchantment.level))
                }))
            : undefined;
          droppedItems.push({
            itemUid: item.itemUid.slice(0, 80),
            id: Math.trunc(item.id),
            count: Math.max(1, Math.min(4096, Math.trunc(item.count))),
            pos: [item.pos[0], item.pos[1], item.pos[2]],
            velocity,
            age: isFiniteNum(item.age) ? Math.max(0, Math.min(300, item.age)) : 0,
            ...(isFiniteNum(item.durability) ? { durability: item.durability } : {}),
            ...(isFiniteNum(item.maxDurability) ? { maxDurability: item.maxDurability } : {}),
            ...(enchantments && enchantments.length ? { enchantments } : {})
          });
        }
      }
      const deltas: SerializedBlockDeltaChunk[] = [];
      if (Array.isArray(obj.dimensionDeltas)) {
        for (const d of obj.dimensionDeltas) {
          if (
            d &&
            isValidDimension(d.dimension) &&
            isFiniteNum(d.cx) &&
            isFiniteNum(d.cz) &&
            Array.isArray(d.pairsRle)
          ) {
            deltas.push({
              dimension: d.dimension,
              cx: Math.trunc(d.cx),
              cz: Math.trunc(d.cz),
              pairsRle: d.pairsRle
            });
          }
        }
      }
      return {
        v: 1,
        t: 'world_snapshot',
        hostId: obj.hostId.slice(0, 48),
        dimension: isValidDimension(obj.dimension) ? obj.dimension : 'overworld',
        time: obj.time,
        dayCount: isFiniteNum(obj.dayCount) ? Math.max(0, Math.trunc(obj.dayCount)) : 0,
        weather: isValidWeather(obj.weather) ? obj.weather : 'clear',
        spawn: [sx, sy, sz],
        dimensionDeltas: deltas,
        chests: obj.chests && typeof obj.chests === 'object' ? obj.chests : {},
        furnaces: obj.furnaces && typeof obj.furnaces === 'object' ? obj.furnaces : {},
        brewingStands: obj.brewingStands && typeof obj.brewingStands === 'object' ? obj.brewingStands : {},
        levers: Array.isArray(obj.levers) ? obj.levers : [],
        dragonDefeated: Boolean(obj.dragonDefeated),
        droppedItems,
        _to: typeof obj._to === 'string' ? obj._to.slice(0, 48) : undefined
      };
    }
    case 'peer_join':
      if (!obj.peer || typeof obj.peer.peerId !== 'string') return null;
      return {
        v: 1,
        t: 'peer_join',
        peer: {
          peerId: String(obj.peer.peerId).slice(0, 48),
          name: sanitizePlayerName(obj.peer.name),
          colorIndex: isFiniteNum(obj.peer.colorIndex) ? Math.trunc(obj.peer.colorIndex) : 0,
          isHost: Boolean(obj.peer.isHost),
          joinedAt: isFiniteNum(obj.peer.joinedAt) ? obj.peer.joinedAt : Date.now(),
          pingMs: isFiniteNum(obj.peer.pingMs) ? Math.max(0, Math.round(obj.peer.pingMs)) : 0,
          dimension: isValidDimension(obj.peer.dimension) ? obj.peer.dimension : 'overworld',
          gameMode: obj.peer.gameMode === 'creative' ? 'creative' : 'survival',
          sneaking: Boolean(obj.peer.sneaking),
          health: isFiniteNum(obj.peer.health) ? Math.max(0, Math.min(20, obj.peer.health)) : 20
        },
        _to: typeof obj._to === 'string' ? obj._to.slice(0, 48) : undefined
      };
    case 'peer_leave':
      if (typeof obj.peerId !== 'string') return null;
      return {
        v: 1,
        t: 'peer_leave',
        peerId: obj.peerId.slice(0, 48),
        reason: typeof obj.reason === 'string' ? obj.reason.slice(0, 64) : undefined,
        newHostId: typeof obj.newHostId === 'string' ? obj.newHostId.slice(0, 48) : undefined
      };
    case 'host_migrate':
      if (typeof obj.newHostId !== 'string' || !Array.isArray(obj.peers)) return null;
      return {
        v: 1,
        t: 'host_migrate',
        newHostId: obj.newHostId.slice(0, 48),
        peers: obj.peers.slice(0, MAX_ROOM_PLAYERS)
      };
    case 'player_state': {
      if (
        typeof obj.peerId !== 'string' ||
        !isFiniteNum(obj.x) ||
        !isFiniteNum(obj.y) ||
        !isFiniteNum(obj.z) ||
        !isFiniteNum(obj.yaw) ||
        !isFiniteNum(obj.pitch)
      ) {
        return null;
      }
      const armorRaw = Array.isArray(obj.armor) && obj.armor.length === 4 ? obj.armor : [-1, -1, -1, -1];
      return {
        v: 1,
        t: 'player_state',
        peerId: obj.peerId.slice(0, 48),
        x: obj.x,
        y: obj.y,
        z: obj.z,
        yaw: obj.yaw,
        pitch: obj.pitch,
        vx: isFiniteNum(obj.vx) ? obj.vx : 0,
        vy: isFiniteNum(obj.vy) ? obj.vy : 0,
        vz: isFiniteNum(obj.vz) ? obj.vz : 0,
        dim: isValidDimension(obj.dim) ? obj.dim : 'overworld',
        sneaking: Boolean(obj.sneaking),
        sprinting: Boolean(obj.sprinting),
        swinging: Boolean(obj.swinging),
        held: isFiniteNum(obj.held) ? Math.trunc(obj.held) : -1,
        armor: [
          isFiniteNum(armorRaw[0]) ? Math.trunc(armorRaw[0]) : -1,
          isFiniteNum(armorRaw[1]) ? Math.trunc(armorRaw[1]) : -1,
          isFiniteNum(armorRaw[2]) ? Math.trunc(armorRaw[2]) : -1,
          isFiniteNum(armorRaw[3]) ? Math.trunc(armorRaw[3]) : -1
        ],
        health: isFiniteNum(obj.health) ? Math.max(0, Math.min(20, obj.health)) : 20,
        gm: obj.gm === 'creative' ? 'creative' : 'survival',
        ...(obj.flying ? { flying: true } : {}),
        ...(obj.swimming ? { swimming: true } : {})
      };
    }
    case 'emote': {
      if (typeof obj.peerId !== 'string' || !obj.peerId.trim() || !isFiniteNum(obj.x) || !isFiniteNum(obj.y) || !isFiniteNum(obj.z)) {
        return null;
      }
      const emote = obj.emote === 'celebrate' || obj.emote === 'here' ? obj.emote : 'wave';
      return {
        v: 1,
        t: 'emote',
        peerId: obj.peerId.trim().slice(0, 48),
        emote,
        x: obj.x,
        y: obj.y,
        z: obj.z,
        ts: isFiniteNum(obj.ts) ? obj.ts : Date.now()
      };
    }
    case 'block_set': {
      const block = clampBlockId(obj.block);
      if (
        typeof obj.peerId !== 'string' ||
        !isFiniteNum(obj.x) ||
        !isFiniteNum(obj.y) ||
        !isFiniteNum(obj.z) ||
        block === null
      ) {
        return null;
      }
      const by = Math.floor(obj.y);
      if (by < 0 || by >= CHUNK_HEIGHT) return null;
      return {
        v: 1,
        t: 'block_set',
        peerId: obj.peerId.slice(0, 48),
        dim: isValidDimension(obj.dim) ? obj.dim : 'overworld',
        x: Math.floor(obj.x),
        y: by,
        z: Math.floor(obj.z),
        block,
        fx: obj.fx === 'break' || obj.fx === 'place' ? obj.fx : undefined,
        prevBlock: clampBlockId(obj.prevBlock) ?? undefined
      };
    }
    case 'block_batch': {
      if (typeof obj.peerId !== 'string' || !Array.isArray(obj.edits)) return null;
      const edits: BatchEditWire[] = [];
      const limit = Math.min(obj.edits.length, 512);
      for (let i = 0; i < limit; i++) {
        const e = obj.edits[i];
        const block = clampBlockId(e?.block);
        if (!e || !isFiniteNum(e.x) || !isFiniteNum(e.y) || !isFiniteNum(e.z) || block === null) continue;
        const by = Math.floor(e.y);
        if (by < 0 || by >= CHUNK_HEIGHT) continue;
        edits.push({ x: Math.floor(e.x), y: by, z: Math.floor(e.z), block });
      }
      if (edits.length === 0) return null;
      return {
        v: 1,
        t: 'block_batch',
        peerId: obj.peerId.slice(0, 48),
        dim: isValidDimension(obj.dim) ? obj.dim : 'overworld',
        edits,
        fx: obj.fx === 'explosion' || obj.fx === 'portal' || obj.fx === 'place' || obj.fx === 'fluid' ? obj.fx : undefined
      };
    }
    case 'time_weather':
      if (!isFiniteNum(obj.time) || !isFiniteNum(obj.dayCount) || !isValidWeather(obj.weather)) return null;
      return {
        v: 1,
        t: 'time_weather',
        peerId: typeof obj.peerId === 'string' ? obj.peerId.slice(0, 48) : undefined,
        time: ((obj.time % 24000) + 24000) % 24000,
        dayCount: Math.max(0, Math.trunc(obj.dayCount)),
        weather: obj.weather,
        pvp: typeof obj.pvp === 'boolean' ? obj.pvp : undefined,
        sleeper: typeof obj.sleeper === 'string' ? sanitizePlayerName(obj.sleeper) : undefined
      };
    case 'chat': {
      if (typeof obj.peerId !== 'string') return null;
      const text = sanitizeChatText(obj.text);
      if (!text) return null;
      return {
        v: 1,
        t: 'chat',
        peerId: obj.peerId.slice(0, 48),
        sender: sanitizePlayerName(obj.sender),
        text,
        kind: obj.kind === 'system' || obj.kind === 'death' ? obj.kind : 'chat'
      };
    }
    case 'container_sync':
      if (
        typeof obj.peerId !== 'string' ||
        (obj.kind !== 'chest' && obj.kind !== 'furnace' && obj.kind !== 'brewing' && obj.kind !== 'lever') ||
        typeof obj.key !== 'string'
      ) {
        return null;
      }
      return {
        v: 1,
        t: 'container_sync',
        peerId: obj.peerId.slice(0, 48),
        kind: obj.kind,
        key: obj.key.slice(0, 64),
        data: obj.data
      };
    case 'mob_snapshot': {
      if (!isValidDimension(obj.dim) || !Array.isArray(obj.mobs)) return null;
      const mobs: SerializedMobSnapshotEntry[] = [];
      for (const m of obj.mobs.slice(0, 24)) {
        if (
          !m ||
          !isFiniteNum(m.id) ||
          typeof m.type !== 'string' ||
          !isFiniteNum(m.x) ||
          !isFiniteNum(m.y) ||
          !isFiniteNum(m.z) ||
          !isFiniteNum(m.hp)
        ) {
          continue;
        }
        mobs.push({
          id: Math.trunc(m.id),
          type: m.type.slice(0, 32),
          x: m.x,
          y: m.y,
          z: m.z,
          yaw: isFiniteNum(m.yaw) ? m.yaw : 0,
          hp: m.hp,
          maxHp: isFiniteNum(m.maxHp) ? m.maxHp : Math.max(1, m.hp),
          baby: Boolean(m.baby),
          angry: Boolean(m.angry)
        });
      }
      return { v: 1, t: 'mob_snapshot', dim: obj.dim, mobs };
    }
    case 'mob_hit':
      if (typeof obj.peerId !== 'string' || !isFiniteNum(obj.mobId) || !isFiniteNum(obj.damage)) return null;
      return {
        v: 1,
        t: 'mob_hit',
        peerId: obj.peerId.slice(0, 48),
        mobId: Math.trunc(obj.mobId),
        damage: Math.max(0, Math.min(100, obj.damage)),
        kx: isFiniteNum(obj.kx) ? obj.kx : 0,
        ky: isFiniteNum(obj.ky) ? obj.ky : 0,
        kz: isFiniteNum(obj.kz) ? obj.kz : 0,
        _to: typeof obj._to === 'string' ? obj._to.slice(0, 48) : undefined
      };
    case 'item_spawn':
      if (
        typeof obj.peerId !== 'string' ||
        typeof obj.itemUid !== 'string' ||
        !isFiniteNum(obj.id) ||
        !isFiniteNum(obj.count) ||
        !isFiniteNum(obj.x) ||
        !isFiniteNum(obj.y) ||
        !isFiniteNum(obj.z)
      ) {
        return null;
      }
      return {
        v: 1,
        t: 'item_spawn',
        peerId: obj.peerId.slice(0, 48),
        itemUid: obj.itemUid.slice(0, 80),
        dim: isValidDimension(obj.dim) ? obj.dim : 'overworld',
        status: obj.status === 'accepted' || obj.status === 'rejected' ? obj.status : 'request',
        _to: typeof obj._to === 'string' ? obj._to.slice(0, 48) : undefined,
        id: Math.trunc(obj.id),
        count: Math.max(1, Math.min(64, Math.trunc(obj.count))),
        x: obj.x,
        y: obj.y,
        z: obj.z,
        vx: isFiniteNum(obj.vx) ? obj.vx : 0,
        vy: isFiniteNum(obj.vy) ? obj.vy : 0,
        vz: isFiniteNum(obj.vz) ? obj.vz : 0,
        dur: isFiniteNum(obj.dur) ? Math.trunc(obj.dur) : undefined,
        maxDur: isFiniteNum(obj.maxDur) ? Math.trunc(obj.maxDur) : undefined,
        ench: Array.isArray(obj.ench) ? obj.ench : undefined
      };
    case 'item_pickup': {
      if (typeof obj.peerId !== 'string' || typeof obj.itemUid !== 'string') return null;
      const item =
        obj.item &&
        isFiniteNum(obj.item.id) &&
        isFiniteNum(obj.item.count) &&
        obj.item.count > 0
          ? {
              id: Math.trunc(obj.item.id),
              count: Math.max(1, Math.min(4096, Math.trunc(obj.item.count))),
              ...(isFiniteNum(obj.item.durability) ? { durability: obj.item.durability } : {}),
              ...(isFiniteNum(obj.item.maxDurability) ? { maxDurability: obj.item.maxDurability } : {}),
              ...(Array.isArray(obj.item.enchantments)
                ? {
                    enchantments: obj.item.enchantments
                      .filter((enchantment: any) =>
                        enchantment &&
                        typeof enchantment.type === 'string' &&
                        isFiniteNum(enchantment.level)
                      )
                      .slice(0, 8)
                      .map((enchantment: any) => ({
                        type: enchantment.type,
                        level: Math.max(1, Math.trunc(enchantment.level))
                      }))
                  }
                : {})
            }
          : undefined;
      return {
        v: 1,
        t: 'item_pickup',
        peerId: obj.peerId.slice(0, 48),
        itemUid: obj.itemUid.slice(0, 80),
        status: obj.status === 'accepted' ? 'accepted' : 'request',
        pickedUpBy: typeof obj.pickedUpBy === 'string' ? obj.pickedUpBy.slice(0, 48) : undefined,
        item
      };
    }
    case 'player_damage': {
      if (
        typeof obj.targetPeerId !== 'string' ||
        typeof obj.attackerId !== 'string' ||
        !isFiniteNum(obj.damage)
      ) {
        return null;
      }
      const clampKb = (val: unknown) => (isFiniteNum(val) ? Math.max(-12, Math.min(12, val)) : 0);
      return {
        v: 1,
        t: 'player_damage',
        targetPeerId: obj.targetPeerId.slice(0, 48),
        attackerId: obj.attackerId.slice(0, 48),
        damage: Math.max(0, Math.min(40, obj.damage)),
        kx: clampKb(obj.kx),
        ky: clampKb(obj.ky),
        kz: clampKb(obj.kz),
        _to: typeof obj._to === 'string' ? obj._to.slice(0, 48) : undefined
      };
    }
    case 'tnt_prime':
      if (typeof obj.peerId !== 'string' || !isFiniteNum(obj.x) || !isFiniteNum(obj.y) || !isFiniteNum(obj.z)) {
        return null;
      }
      return {
        v: 1,
        t: 'tnt_prime',
        peerId: obj.peerId.slice(0, 48),
        dim: isValidDimension(obj.dim) ? obj.dim : 'overworld',
        x: Math.floor(obj.x),
        y: Math.floor(obj.y),
        z: Math.floor(obj.z)
      };
    case 'ping':
      if (typeof obj.peerId !== 'string' || !isFiniteNum(obj.sentAt)) return null;
      return {
        v: 1,
        t: 'ping',
        peerId: obj.peerId.slice(0, 48),
        sentAt: obj.sentAt,
        targetPeerId: typeof obj.targetPeerId === 'string' ? obj.targetPeerId.slice(0, 48) : undefined,
        _to: typeof obj._to === 'string' ? obj._to.slice(0, 48) : undefined
      };
    case 'pong':
      if (typeof obj.peerId !== 'string' || !isFiniteNum(obj.sentAt)) return null;
      return {
        v: 1,
        t: 'pong',
        peerId: obj.peerId.slice(0, 48),
        sentAt: obj.sentAt,
        pingMs: isFiniteNum(obj.pingMs) ? Math.max(0, Math.round(obj.pingMs)) : undefined,
        _to: typeof obj._to === 'string' ? obj._to.slice(0, 48) : undefined
      };
    case 'kick': {
      if (typeof obj.targetPeerId !== 'string') return null;
      const byRaw = typeof obj.byPeerId === 'string' ? obj.byPeerId.trim().slice(0, 48) : '';
      return {
        v: 1,
        t: 'kick',
        targetPeerId: obj.targetPeerId.slice(0, 48),
        reason: typeof obj.reason === 'string' ? obj.reason.slice(0, 120) : 'Kicked from room',
        byPeerId: byRaw || undefined,
        _to: typeof obj._to === 'string' ? obj._to.slice(0, 48) : undefined
      };
    }
    case 'voice_offer':
    case 'voice_answer': {
      if (
        typeof obj.peerId !== 'string' ||
        !obj.sdp ||
        typeof obj.sdp.sdp !== 'string' ||
        (obj.sdp.type !== 'offer' && obj.sdp.type !== 'answer' && obj.sdp.type !== 'pranswer' && obj.sdp.type !== 'rollback')
      ) {
        return null;
      }
      return {
        v: 1,
        t: obj.t,
        peerId: obj.peerId.slice(0, 48),
        sdp: {
          type: obj.sdp.type,
          sdp: obj.sdp.sdp.slice(0, 16384)
        },
        _to: typeof obj._to === 'string' ? obj._to.slice(0, 48) : undefined
      };
    }
    case 'voice_ice': {
      if (typeof obj.peerId !== 'string' || !obj.candidate || typeof obj.candidate.candidate !== 'string') {
        return null;
      }
      return {
        v: 1,
        t: 'voice_ice',
        peerId: obj.peerId.slice(0, 48),
        candidate: {
          candidate: obj.candidate.candidate.slice(0, 1024),
          sdpMid: typeof obj.candidate.sdpMid === 'string' ? obj.candidate.sdpMid.slice(0, 64) : null,
          sdpMLineIndex: isFiniteNum(obj.candidate.sdpMLineIndex) ? Math.max(0, Math.trunc(obj.candidate.sdpMLineIndex)) : null
        },
        _to: typeof obj._to === 'string' ? obj._to.slice(0, 48) : undefined
      };
    }
    case 'voice_state':
      if (typeof obj.peerId !== 'string') return null;
      return {
        v: 1,
        t: 'voice_state',
        peerId: obj.peerId.slice(0, 48),
        micActive: Boolean(obj.micActive),
        deafened: Boolean(obj.deafened),
        speaking: Boolean(obj.speaking),
        _to: typeof obj._to === 'string' ? obj._to.slice(0, 48) : undefined
      };
    case 'voice_audio':
      if (
        typeof obj.peerId !== 'string' ||
        !isFiniteNum(obj.sr) ||
        !isFiniteNum(obj.seq) ||
        typeof obj.ulaw !== 'string' ||
        obj.ulaw.length === 0 ||
        obj.ulaw.length > 8192
      ) {
        return null;
      }
      return {
        v: 1,
        t: 'voice_audio',
        peerId: obj.peerId.slice(0, 48),
        sr: Math.max(4000, Math.min(48000, Math.round(obj.sr))),
        seq: Math.max(0, Math.trunc(obj.seq)),
        ulaw: obj.ulaw,
        _to: typeof obj._to === 'string' ? obj._to.slice(0, 48) : undefined
      };
    default:
      return null;
  }
}
