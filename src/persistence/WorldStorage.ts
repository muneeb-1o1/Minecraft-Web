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

export function migrateWorldState(raw: SerializedWorldState): SerializedWorldState {
  const brewingData = raw.brewingStands ?? raw.brewing ?? [];
  const defeated = Boolean(raw.endState?.dragonDefeated ?? raw.dragonDefeated);
  return {
    ...raw,
    version: 2,
    dimension: raw.dimension || 'overworld',
    modifiedChunks: {
      overworld: Array.isArray(raw.modifiedChunks?.overworld) ? raw.modifiedChunks.overworld : [],
      nether: Array.isArray(raw.modifiedChunks?.nether) ? raw.modifiedChunks.nether : [],
      end: Array.isArray(raw.modifiedChunks?.end) ? raw.modifiedChunks.end : []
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
 * Supports run lengths up to 65535 per tuple (e.g. an entire 32768-byte chunk in 3 bytes).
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

export class WorldStorage {
  private static memoryWorlds: Map<string, SerializedWorldState> = new Map();
  private static memoryOptions: Record<string, any> | null = null;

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
        req.onerror = () => reject(req.error || new Error('Failed to open IndexedDB'));
      } catch (err) {
        reject(err);
      }
    });
  }

  public static async saveWorld(worldId: string, state: SerializedWorldState): Promise<void> {
    const normalized = migrateWorldState(state);
    if (typeof indexedDB === 'undefined') {
      this.memoryWorlds.set(worldId, JSON.parse(JSON.stringify(normalized)));
      return;
    }

    const db = await this.openDatabase();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        store.put(normalized, worldId);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error('Failed to save world'));
        tx.onabort = () => reject(tx.error || new Error('Save transaction aborted'));
      });
    } finally {
      db.close();
    }
  }

  public static async loadWorld(worldId: string): Promise<SerializedWorldState | null> {
    if (typeof indexedDB === 'undefined') {
      const saved = this.memoryWorlds.get(worldId);
      return saved ? migrateWorldState(JSON.parse(JSON.stringify(saved))) : null;
    }

    const db = await this.openDatabase();
    try {
      const loaded = await new Promise<SerializedWorldState | null>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const req = store.get(worldId);
        req.onsuccess = () => {
          resolve((req.result as SerializedWorldState | undefined) ?? null);
        };
        req.onerror = () => reject(req.error || new Error('Failed to load world'));
      });
      return loaded ? migrateWorldState(loaded) : null;
    } finally {
      db.close();
    }
  }

  public static async packWorldArchive(
    meta: PackedWorldArchive['meta'],
    state: SerializedWorldState
  ): Promise<Uint8Array> {
    const payload: PackedWorldArchive = {
      format: 'mcweb',
      version: 2,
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
    bytes: Uint8Array
  ): Promise<{ meta: PackedWorldArchive['meta']; state: SerializedWorldState }> {
    let rawBytes = bytes;
    if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b && typeof DecompressionStream === 'function') {
      const ds = new DecompressionStream('gzip');
      const writer = ds.writable.getWriter();
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      void writer.write(copy);
      void writer.close();
      const buf = await new Response(ds.readable).arrayBuffer();
      rawBytes = new Uint8Array(buf);
    }

    const text = new TextDecoder().decode(rawBytes);
    const parsed = JSON.parse(text) as PackedWorldArchive;
    if (!parsed || parsed.format !== 'mcweb' || !parsed.meta || !parsed.state) {
      throw new Error('Invalid .mcweb archive');
    }
    return {
      meta: { ...parsed.meta },
      state: migrateWorldState(parsed.state)
    };
  }

  public static async deleteWorld(worldId: string): Promise<void> {
    if (typeof indexedDB === 'undefined') {
      this.memoryWorlds.delete(worldId);
      return;
    }

    const db = await this.openDatabase();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        store.delete(worldId);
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
