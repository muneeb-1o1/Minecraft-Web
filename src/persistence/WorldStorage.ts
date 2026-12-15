export interface SerializedMob {
  type: string;
  dimension: 'overworld' | 'nether' | 'end';
  pos: [number, number, number];
  health: number;
  isBaby?: boolean;
  isAngry?: boolean;
}

export interface SerializedDroppedItem {
  id: number;
  count: number;
  pos: [number, number, number];
  age: number;
  durability?: number;
  maxDurability?: number;
  enchantments?: any[];
}

export interface SerializedVehicle {
  kind: 'boat' | 'minecart';
  dimension?: 'overworld' | 'nether' | 'end';
  pos: [number, number, number];
  yaw: number;
}

export interface SerializedPotionEffect {
  type: string;
  duration: number;
  maxDuration: number;
}

export interface SerializedModifiedChunk {
  cx: number;
  cz: number;
  rle: number[];
}

export interface SerializedWorldState {
  version: number;
  savedAt: number;
  seed: number;
  worldType: 'default' | 'flat' | 'amplified';
  dimension: 'overworld' | 'nether' | 'end';
  time: number;
  dayCount: number;
  weather: 'clear' | 'rain' | 'thunder';
  player: {
    pos: [number, number, number];
    yaw: number;
    pitch: number;
    health: number;
    hunger: number;
    saturation: number;
    air: number;
    xp: number;
    level: number;
    gameMode: 'survival' | 'creative';
    isFlying: boolean;
    respawnPoint: [number, number, number] | null;
  };
  inventory: {
    slots: any[];
    armorSlots: any[];
    selectedHotbarIndex: number;
  };
  modifiedChunks: {
    overworld: { cx: number; cz: number; rle: number[] }[];
    nether: { cx: number; cz: number; rle: number[] }[];
    end: { cx: number; cz: number; rle: number[] }[];
  };
  chests: any;
  furnaces: any;
  brewing?: any;
  brewingStands?: any;
  dragonDefeated?: boolean;
  endState?: { dragonDefeated: boolean };
  mobs?: SerializedMob[];
  droppedItems?: SerializedDroppedItem[];
  vehicles?: SerializedVehicle[];
  activePotions?: SerializedPotionEffect[];
  redstoneLevers: [string, boolean][];
  advancements: string[];
}

export interface PackedWorldArchive {
  format: 'mcweb';
  version: number;
  meta: {
    id: string;
    name: string;
    seed: number;
    gameMode: 'survival' | 'creative';
    worldType: 'default' | 'flat' | 'amplified';
    lastPlayed: number;
  };
  state: SerializedWorldState;
}

export const CURRENT_SAVE_VERSION = 3;
export const LEGACY_V2_CHUNK_VOLUME = 16 * 128 * 16; // 32768
export const V3_CHUNK_VOLUME = 16 * 256 * 16; // 65536

export function padLegacyChunkRle(
  rle: number[],
  fromVolume: number = LEGACY_V2_CHUNK_VOLUME,
  toVolume: number = V3_CHUNK_VOLUME
): number[] {
  if (!Array.isArray(rle) || rle.length < 3) return [];
  let totalRun = 0;
  for (let i = 0; i + 2 < rle.length; i += 3) {
    totalRun += ((rle[i] & 0xff) << 8) | (rle[i + 1] & 0xff);
  }
  if (totalRun >= toVolume) {
    return rle.slice();
  }
  const padTarget = totalRun < fromVolume ? toVolume : Math.max(toVolume, fromVolume);
  let remainingAir = Math.max(0, padTarget - totalRun);
  const out = rle.slice();
  while (remainingAir > 0) {
    const run = Math.min(65535, remainingAir);
    out.push((run >> 8) & 0xff, run & 0xff, 0);
    remainingAir -= run;
  }
  return out;
}

export function migrateWorldState(raw: SerializedWorldState): SerializedWorldState {
  const rawVersion = typeof raw.version === 'number' && Number.isFinite(raw.version) ? Math.trunc(raw.version) : 1;
  const brewingData = raw.brewingStands ?? raw.brewing ?? [];
  const defeated = Boolean(raw.endState?.dragonDefeated ?? raw.dragonDefeated);
  const migrateChunks = (chunks: unknown): SerializedModifiedChunk[] => {
    if (!Array.isArray(chunks)) return [];
    if (rawVersion >= CURRENT_SAVE_VERSION) {
      return chunks as SerializedModifiedChunk[];
    }
    return (chunks as SerializedModifiedChunk[]).map((entry) => ({
      ...entry,
      rle: padLegacyChunkRle(entry.rle, LEGACY_V2_CHUNK_VOLUME, V3_CHUNK_VOLUME)
    }));
  };
  return {
    ...raw,
    version: CURRENT_SAVE_VERSION,
    dimension: raw.dimension || 'overworld',
    modifiedChunks: {
      overworld: migrateChunks(raw.modifiedChunks?.overworld),
      nether: migrateChunks(raw.modifiedChunks?.nether),
      end: migrateChunks(raw.modifiedChunks?.end)
    },
    chests: raw.chests ?? {},
    furnaces: raw.furnaces ?? [],
    brewing: brewingData,
    brewingStands: brewingData,
    dragonDefeated: defeated,
    endState: { dragonDefeated: defeated },
    mobs: Array.isArray(raw.mobs) ? raw.mobs : [],
    droppedItems: Array.isArray(raw.droppedItems) ? raw.droppedItems : [],
    vehicles: Array.isArray(raw.vehicles) ? raw.vehicles : [],
    activePotions: Array.isArray(raw.activePotions) ? raw.activePotions : [],
    redstoneLevers: Array.isArray(raw.redstoneLevers) ? raw.redstoneLevers : [],
    advancements: Array.isArray(raw.advancements) ? raw.advancements : []
  };
}

/**
 * Pure RLE encoder using [countHigh, countLow, value] 3-byte tuples.
 * Supports run lengths up to 65535 per tuple (e.g. an entire 65536-byte chunk in 6 bytes).
 */
export function rleEncode(data: Uint8Array): Uint8Array {
  if (!data || data.length === 0) {
    return new Uint8Array(0);
  }

  const out: number[] = [];
  let i = 0;
  const len = data.length;

  while (i < len) {
    const value = data[i];
    let run = 1;
    while (i + run < len && data[i + run] === value && run < 65535) {
      run++;
    }
    out.push((run >> 8) & 0xff, run & 0xff, value);
    i += run;
  }

  return new Uint8Array(out);
}

/**
 * Pure RLE decoder for [countHigh, countLow, value] 3-byte tuples.
 */
export function rleDecode(encoded: Uint8Array, expectedLen: number): Uint8Array {
  const targetLen = Math.max(0, Math.floor(expectedLen));
  const out = new Uint8Array(targetLen);
  if (!encoded || encoded.length < 3 || targetLen === 0) {
    return out;
  }

  let offset = 0;
  for (let i = 0; i + 2 < encoded.length && offset < targetLen; i += 3) {
    const run = (encoded[i] << 8) | encoded[i + 1];
    const value = encoded[i + 2];
    if (run <= 0) continue;
    const end = Math.min(targetLen, offset + run);
    out.fill(value, offset, end);
    offset = end;
  }

  return out;
}

const DB_NAME = 'minecraft_horizon_db';
const DB_VERSION = 1;
const STORE_NAME = 'worlds';
const OPTIONS_STORAGE_KEY = 'minecraft_horizon_options';

export const MAX_ARCHIVE_COMPRESSED_BYTES = 50 * 1024 * 1024; // 50 MB
export const MAX_ARCHIVE_DECOMPRESSED_BYTES = 100 * 1024 * 1024; // 100 MB
export const MAX_ARCHIVE_CHUNKS_PER_DIM = 4096;
const MAX_RLE_ENTRY_LENGTH = 262144;

function isPlainObject(v: unknown): v is Record<string, any> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function clampFinite(val: unknown, min: number, max: number, fallback: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, val));
}

function isValidDimensionName(v: unknown): v is 'overworld' | 'nether' | 'end' {
  return v === 'overworld' || v === 'nether' || v === 'end';
}

function isValidWeatherName(v: unknown): v is 'clear' | 'rain' | 'thunder' {
  return v === 'clear' || v === 'rain' || v === 'thunder';
}

export class WorldStorage {
  private static memoryWorlds: Map<string, SerializedWorldState> = new Map();
  private static memoryOptions: Record<string, any> | null = null;

  private static getBackupKey(worldId: string, slot: 1 | 2): string {
    return `${worldId}__bak${slot}`;
  }

  public static isValidStoredWorldState(v: unknown): v is SerializedWorldState {
    if (!isPlainObject(v)) return false;
    if (typeof v.seed !== 'number' || !Number.isFinite(v.seed)) return false;
    if (!isPlainObject(v.player) || !Array.isArray(v.player.pos) || v.player.pos.length !== 3) return false;
    return v.player.pos.every((n: unknown) => typeof n === 'number' && Number.isFinite(n));
  }

  private static validateImportedArchive(
    parsed: unknown
  ): { meta: PackedWorldArchive['meta']; state: SerializedWorldState } {
    if (!isPlainObject(parsed) || parsed.format !== 'mcweb' || !isPlainObject(parsed.meta) || !isPlainObject(parsed.state)) {
      throw new Error('Invalid .mcweb archive');
    }

    const rawMeta = parsed.meta;
    if (
      typeof rawMeta.seed !== 'number' ||
      !Number.isFinite(rawMeta.seed) ||
      (rawMeta.gameMode !== 'survival' && rawMeta.gameMode !== 'creative') ||
      (rawMeta.worldType !== 'default' && rawMeta.worldType !== 'flat' && rawMeta.worldType !== 'amplified')
    ) {
      throw new Error('Invalid .mcweb archive metadata');
    }

    const meta: PackedWorldArchive['meta'] = {
      id: typeof rawMeta.id === 'string' && rawMeta.id.trim() ? rawMeta.id.trim().slice(0, 64) : `world_${Date.now()}`,
      name: typeof rawMeta.name === 'string' && rawMeta.name.trim() ? rawMeta.name.trim().slice(0, 40) : 'Imported World',
      seed: Math.trunc(rawMeta.seed),
      gameMode: rawMeta.gameMode,
      worldType: rawMeta.worldType,
      lastPlayed:
        typeof rawMeta.lastPlayed === 'number' && Number.isFinite(rawMeta.lastPlayed) && rawMeta.lastPlayed > 0
          ? rawMeta.lastPlayed
          : Date.now()
    };

    const rawState = parsed.state;
    if (!this.isValidStoredWorldState(rawState)) {
      throw new Error('Invalid .mcweb world state');
    }

    const [px, py, pz] = rawState.player.pos;
    if (
      Math.abs(px) > 1e7 ||
      Math.abs(pz) > 1e7 ||
      py < -64 ||
      py > 512
    ) {
      throw new Error('Invalid .mcweb player coordinates');
    }

    const validateChunkList = (rawList: unknown): SerializedModifiedChunk[] => {
      if (rawList === undefined) return [];
      if (!Array.isArray(rawList) || rawList.length > MAX_ARCHIVE_CHUNKS_PER_DIM) {
        throw new Error('Invalid or oversized chunk list in .mcweb archive');
      }
      const out: SerializedModifiedChunk[] = [];
      for (const entry of rawList) {
        if (
          !isPlainObject(entry) ||
          typeof entry.cx !== 'number' ||
          !Number.isFinite(entry.cx) ||
          typeof entry.cz !== 'number' ||
          !Number.isFinite(entry.cz) ||
          Math.abs(entry.cx) > 1e6 ||
          Math.abs(entry.cz) > 1e6 ||
          !Array.isArray(entry.rle) ||
          entry.rle.length > MAX_RLE_ENTRY_LENGTH
        ) {
          throw new Error('Corrupt chunk data in .mcweb archive');
        }
        for (let i = 0; i < entry.rle.length; i++) {
          if (typeof entry.rle[i] !== 'number' || !Number.isFinite(entry.rle[i])) {
            throw new Error('Corrupt RLE value in .mcweb archive');
          }
        }
        out.push({
          cx: Math.trunc(entry.cx),
          cz: Math.trunc(entry.cz),
          rle: entry.rle
        });
      }
      return out;
    };

    const rawChunks: Record<string, unknown> = isPlainObject(rawState.modifiedChunks) ? rawState.modifiedChunks : {};
    const sanitizedState: SerializedWorldState = {
      ...rawState,
      version: typeof rawState.version === 'number' && Number.isFinite(rawState.version) ? Math.trunc(rawState.version) : 2,
      savedAt: typeof rawState.savedAt === 'number' && Number.isFinite(rawState.savedAt) ? rawState.savedAt : Date.now(),
      seed: Math.trunc(rawState.seed),
      worldType:
        rawState.worldType === 'default' || rawState.worldType === 'flat' || rawState.worldType === 'amplified'
          ? rawState.worldType
          : meta.worldType,
      dimension: isValidDimensionName(rawState.dimension) ? rawState.dimension : 'overworld',
      time: typeof rawState.time === 'number' && Number.isFinite(rawState.time) ? rawState.time : 4500,
      dayCount: typeof rawState.dayCount === 'number' && Number.isFinite(rawState.dayCount) ? Math.max(0, Math.trunc(rawState.dayCount)) : 0,
      weather: isValidWeatherName(rawState.weather) ? rawState.weather : 'clear',
      player: {
        pos: [px, py, pz],
        yaw: typeof rawState.player.yaw === 'number' && Number.isFinite(rawState.player.yaw) ? rawState.player.yaw : 0,
        pitch: typeof rawState.player.pitch === 'number' && Number.isFinite(rawState.player.pitch) ? rawState.player.pitch : 0,
        health: clampFinite(rawState.player.health, 0, 20, 20),
        hunger: clampFinite(rawState.player.hunger, 0, 20, 20),
        saturation: clampFinite(rawState.player.saturation, 0, 20, 5),
        air: clampFinite(rawState.player.air, 0, 300, 300),
        xp: clampFinite(rawState.player.xp, 0, 1e9, 0),
        level: Math.trunc(clampFinite(rawState.player.level, 0, 10000, 0)),
        gameMode: rawState.player.gameMode === 'creative' ? 'creative' : 'survival',
        isFlying: Boolean(rawState.player.isFlying),
        respawnPoint:
          Array.isArray(rawState.player.respawnPoint) &&
          rawState.player.respawnPoint.length === 3 &&
          rawState.player.respawnPoint.every((n: unknown) => typeof n === 'number' && Number.isFinite(n))
            ? [
                rawState.player.respawnPoint[0],
                rawState.player.respawnPoint[1],
                rawState.player.respawnPoint[2]
              ]
            : null
      },
      inventory: isPlainObject(rawState.inventory)
        ? {
            slots: Array.isArray(rawState.inventory.slots) ? rawState.inventory.slots.slice(0, 64) : [],
            armorSlots: Array.isArray(rawState.inventory.armorSlots) ? rawState.inventory.armorSlots.slice(0, 8) : [],
            selectedHotbarIndex: Math.trunc(clampFinite(rawState.inventory.selectedHotbarIndex, 0, 8, 0))
          }
        : { slots: [], armorSlots: [], selectedHotbarIndex: 0 },
      modifiedChunks: {
        overworld: validateChunkList(rawChunks.overworld),
        nether: validateChunkList(rawChunks.nether),
        end: validateChunkList(rawChunks.end)
      },
      chests: isPlainObject(rawState.chests) ? rawState.chests : {},
      furnaces: Array.isArray(rawState.furnaces) || isPlainObject(rawState.furnaces) ? rawState.furnaces : [],
      mobs: Array.isArray(rawState.mobs) ? rawState.mobs.slice(0, 512) : [],
      droppedItems: Array.isArray(rawState.droppedItems) ? rawState.droppedItems.slice(0, 1024) : [],
      vehicles: Array.isArray(rawState.vehicles) ? rawState.vehicles.slice(0, 256) : [],
      activePotions: Array.isArray(rawState.activePotions) ? rawState.activePotions.slice(0, 64) : [],
      redstoneLevers: Array.isArray(rawState.redstoneLevers) ? rawState.redstoneLevers.slice(0, 4096) : [],
      advancements: Array.isArray(rawState.advancements) ? rawState.advancements.slice(0, 256) : []
    };

    return {
      meta,
      state: migrateWorldState(sanitizedState)
    };
  }

  private static openDatabase(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME);
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onblocked = () => reject(new Error('IndexedDB open blocked'));
        req.onerror = () => reject(req.error || new Error('Failed to open IndexedDB'));
      } catch (err) {
        reject(err);
      }
    });
  }

  public static async saveWorld(worldId: string, state: SerializedWorldState): Promise<void> {
    const normalized = migrateWorldState(state);
    const bak1Key = this.getBackupKey(worldId, 1);
    const bak2Key = this.getBackupKey(worldId, 2);

    if (typeof indexedDB === 'undefined') {
      const existingPrimary = this.memoryWorlds.get(worldId);
      if (this.isValidStoredWorldState(existingPrimary)) {
        const existingBak1 = this.memoryWorlds.get(bak1Key);
        if (this.isValidStoredWorldState(existingBak1)) {
          this.memoryWorlds.set(bak2Key, existingBak1);
        }
        this.memoryWorlds.set(bak1Key, existingPrimary);
      }
      this.memoryWorlds.set(worldId, JSON.parse(JSON.stringify(normalized)));
      return;
    }

    const db = await this.openDatabase();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        const primaryReq = store.get(worldId);
        const bak1Req = store.get(bak1Key);
        let primaryDone = false;
        let bak1Done = false;
        let wrote = false;

        const commitRotation = () => {
          if (wrote || !primaryDone || !bak1Done) return;
          wrote = true;
          const existingPrimary = primaryReq.result;
          const existingBak1 = bak1Req.result;
          if (this.isValidStoredWorldState(existingPrimary)) {
            if (this.isValidStoredWorldState(existingBak1)) {
              store.put(existingBak1, bak2Key);
            }
            store.put(existingPrimary, bak1Key);
          }
          store.put(normalized, worldId);
        };

        primaryReq.onsuccess = () => {
          primaryDone = true;
          commitRotation();
        };
        primaryReq.onerror = () => {
          primaryDone = true;
          commitRotation();
        };
        bak1Req.onsuccess = () => {
          bak1Done = true;
          commitRotation();
        };
        bak1Req.onerror = () => {
          bak1Done = true;
          commitRotation();
        };

        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error('Failed to save world'));
        tx.onabort = () => reject(tx.error || new Error('Save transaction aborted'));
      });
    } finally {
      db.close();
    }
  }

  public static async loadWorld(worldId: string): Promise<SerializedWorldState | null> {
    const candidateKeys = [worldId, this.getBackupKey(worldId, 1), this.getBackupKey(worldId, 2)];

    if (typeof indexedDB === 'undefined') {
      for (const key of candidateKeys) {
        const saved = this.memoryWorlds.get(key);
        if (this.isValidStoredWorldState(saved)) {
          return migrateWorldState(JSON.parse(JSON.stringify(saved)));
        }
      }
      return null;
    }

    const db = await this.openDatabase();
    try {
      const loaded = await new Promise<SerializedWorldState | null>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const reqPrimary = store.get(candidateKeys[0]);
        const reqBak1 = store.get(candidateKeys[1]);
        const reqBak2 = store.get(candidateKeys[2]);
        tx.oncomplete = () => {
          const candidates = [reqPrimary.result, reqBak1.result, reqBak2.result];
          for (const candidate of candidates) {
            if (this.isValidStoredWorldState(candidate)) {
              resolve(candidate);
              return;
            }
          }
          resolve(null);
        };
        tx.onerror = () => reject(tx.error || new Error('Failed to load world'));
        tx.onabort = () => reject(tx.error || new Error('Load transaction aborted'));
      });
      return loaded ? migrateWorldState(loaded) : null;
    } finally {
      db.close();
    }
  }

  public static async restoreBackupWorld(worldId: string, slot: 1 | 2 = 1): Promise<SerializedWorldState | null> {
    const bakKey = this.getBackupKey(worldId, slot);
    let backup: unknown = null;

    if (typeof indexedDB === 'undefined') {
      const saved = this.memoryWorlds.get(bakKey);
      backup = saved ? JSON.parse(JSON.stringify(saved)) : null;
    } else {
      const db = await this.openDatabase();
      try {
        backup = await new Promise<unknown>((resolve, reject) => {
          const tx = db.transaction(STORE_NAME, 'readonly');
          const store = tx.objectStore(STORE_NAME);
          const req = store.get(bakKey);
          req.onsuccess = () => resolve(req.result ?? null);
          req.onerror = () => reject(req.error || new Error('Failed to read backup'));
        });
      } finally {
        db.close();
      }
    }

    if (!this.isValidStoredWorldState(backup)) return null;
    const migrated = migrateWorldState(backup);
    await this.saveWorld(worldId, migrated);
    return migrated;
  }

  public static async requestPersistentStorage(): Promise<boolean> {
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.storage?.persist === 'function') {
        return await navigator.storage.persist();
      }
    } catch {
      // ignore unsupported storage persistence environments
    }
    return false;
  }

  public static async checkStorageQuota(): Promise<{
    usage: number;
    quota: number;
    ratio: number;
    nearFull: boolean;
  } | null> {
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.storage?.estimate === 'function') {
        const est = await navigator.storage.estimate();
        const usage = typeof est.usage === 'number' && Number.isFinite(est.usage) ? est.usage : 0;
        const quota = typeof est.quota === 'number' && Number.isFinite(est.quota) ? est.quota : 0;
        if (quota <= 0) return null;
        const ratio = Math.max(0, Math.min(1, usage / quota));
        return { usage, quota, ratio, nearFull: ratio >= 0.85 };
      }
    } catch {
      // ignore unsupported quota APIs
    }
    return null;
  }

  public static async packWorldArchive(
    meta: PackedWorldArchive['meta'],
    state: SerializedWorldState
  ): Promise<Uint8Array> {
    const payload: PackedWorldArchive = {
      format: 'mcweb',
      version: CURRENT_SAVE_VERSION,
      meta: { ...meta },
      state: migrateWorldState(state)
    };
    const jsonBytes = new TextEncoder().encode(JSON.stringify(payload));
    if (typeof CompressionStream === 'function') {
      const cs = new CompressionStream('gzip');
      const writer = cs.writable.getWriter();
      void writer.write(jsonBytes);
      void writer.close();
      const buf = await new Response(cs.readable).arrayBuffer();
      return new Uint8Array(buf);
    }
    return jsonBytes;
  }

  public static async unpackWorldArchive(
    bytes: Uint8Array,
    opts?: { maxCompressedBytes?: number; maxDecompressedBytes?: number }
  ): Promise<{ meta: PackedWorldArchive['meta']; state: SerializedWorldState }> {
    const maxCompressedBytes = opts?.maxCompressedBytes ?? MAX_ARCHIVE_COMPRESSED_BYTES;
    const maxDecompressedBytes = opts?.maxDecompressedBytes ?? MAX_ARCHIVE_DECOMPRESSED_BYTES;

    if (!bytes || bytes.byteLength === 0) {
      throw new Error('Empty .mcweb archive');
    }
    if (bytes.byteLength > maxCompressedBytes) {
      throw new Error('Archive exceeds maximum compressed size');
    }

    let rawBytes = bytes;
    if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b && typeof DecompressionStream === 'function') {
      const ds = new DecompressionStream('gzip');
      const writer = ds.writable.getWriter();
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const writePromise = writer.write(copy).then(() => writer.close()).catch(() => {});
      const reader = ds.readable.getReader();
      const chunks: Uint8Array[] = [];
      let totalBytes = 0;

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value) continue;
          totalBytes += value.byteLength;
          if (totalBytes > maxDecompressedBytes) {
            await reader.cancel().catch(() => {});
            await writer.abort().catch(() => {});
            throw new Error('Archive exceeds maximum decompressed size');
          }
          chunks.push(value);
        }
      } catch (err) {
        await reader.cancel().catch(() => {});
        await writer.abort().catch(() => {});
        throw err;
      } finally {
        try {
          reader.releaseLock();
        } catch {
          // ignore
        }
        await writePromise;
      }

      const combined = new Uint8Array(totalBytes);
      let offset = 0;
      for (const c of chunks) {
        combined.set(c, offset);
        offset += c.byteLength;
      }
      rawBytes = combined;
    } else if (rawBytes.byteLength > maxDecompressedBytes) {
      throw new Error('Archive exceeds maximum decompressed size');
    }

    const text = new TextDecoder().decode(rawBytes);
    const parsed = JSON.parse(text) as unknown;
    return this.validateImportedArchive(parsed);
  }

  public static async deleteWorld(worldId: string): Promise<void> {
    const bak1Key = this.getBackupKey(worldId, 1);
    const bak2Key = this.getBackupKey(worldId, 2);

    if (typeof indexedDB === 'undefined') {
      this.memoryWorlds.delete(worldId);
      this.memoryWorlds.delete(bak1Key);
      this.memoryWorlds.delete(bak2Key);
      return;
    }

    const db = await this.openDatabase();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        store.delete(worldId);
        store.delete(bak1Key);
        store.delete(bak2Key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error('Failed to delete world'));
        tx.onabort = () => reject(tx.error || new Error('Delete transaction aborted'));
      });
    } finally {
      db.close();
    }
  }

  public static saveOptions(opts: Record<string, any>): void {
    if (typeof localStorage === 'undefined') {
      this.memoryOptions = JSON.parse(JSON.stringify(opts));
      return;
    }

    try {
      const serialized = JSON.stringify(opts);
      localStorage[OPTIONS_STORAGE_KEY] = serialized;
    } catch {
      this.memoryOptions = JSON.parse(JSON.stringify(opts));
    }
  }

  public static loadOptions(): Record<string, any> | null {
    if (typeof localStorage === 'undefined') {
      return this.memoryOptions ? JSON.parse(JSON.stringify(this.memoryOptions)) : null;
    }

    try {
      const raw = localStorage[OPTIONS_STORAGE_KEY];
      if (!raw || typeof raw !== 'string') return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return this.memoryOptions ? JSON.parse(JSON.stringify(this.memoryOptions)) : null;
    }
  }
}
