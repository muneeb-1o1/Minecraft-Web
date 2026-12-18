import type { WorldSaveMetadata } from '../ui/MainMenu';
import {
  migrateWorldState,
  rleDecode,
  SerializedWorldState
} from '../persistence/WorldStorage';
import { ALL_SECTIONS_MASK } from './WorldConstants';
import { CHUNK_VOLUME, Chunk } from './Chunk';
import type { NeighborMeshData } from './ChunkMesher';
import type { WorkerDimension, WorkerWorldType } from './ChunkWorker';
import { TerrainGenerator } from './TerrainGenerator';
import type { PrewarmedChunkPayload, World } from './World';

export interface MenuPreloadStatus {
  state: 'idle' | 'preloading' | 'ready';
  label?: string;
  worldId?: string;
}

export interface MenuPreloadHost {
  getActiveWorld: () => World;
  isInGame: () => boolean;
  isTitleVistaRevealed: () => boolean;
  isPureTitleWorld: () => boolean;
  getConfiguredRenderDistance: () => number;
  getSmoothLighting: () => boolean;
  loadWorldState: (worldId: string) => Promise<SerializedWorldState | null>;
  onStatusChange?: (status: MenuPreloadStatus) => void;
}

export function isVirtualWorldId(worldId: string): boolean {
  return (
    !worldId ||
    worldId === '__default_preview__' ||
    worldId === '__create_preview__' ||
    worldId === '__bench__' ||
    worldId === '__coop_guest__' ||
    worldId === '__v1_milestone__'
  );
}

function buildTargetKey(meta: WorldSaveMetadata): string {
  const scope = meta.isNewWorld || isVirtualWorldId(meta.id) ? '__preview__' : meta.id;
  return `${scope}:${meta.seed}:${meta.worldType}`;
}

export function computeSpiralCoords(centerCX: number, centerCZ: number, radius: number): [number, number][] {
  const coords: [number, number][] = [];
  for (let dx = -radius; dx <= radius; dx++) {
    for (let dz = -radius; dz <= radius; dz++) {
      coords.push([centerCX + dx, centerCZ + dz]);
    }
  }
  coords.sort((a, b) => {
    const da = (a[0] - centerCX) * (a[0] - centerCX) + (a[1] - centerCZ) * (a[1] - centerCZ);
    const db = (b[0] - centerCX) * (b[0] - centerCX) + (b[1] - centerCZ) * (b[1] - centerCZ);
    return da - db;
  });
  return coords;
}

export class MenuWorldPreloader {
  private readonly host: MenuPreloadHost;
  private currentToken: number = 0;
  private disposed: boolean = false;
  private isRunning: boolean = false;
  private scheduledTimer: ReturnType<typeof setTimeout> | null = null;

  private cacheKey: string | null = null;
  private cachedMeta: WorldSaveMetadata | null = null;
  private cachedSavedState: SerializedWorldState | null | undefined = undefined;
  private cachedSavedWasPresent: boolean = false;
  private cachedDimension: WorkerDimension = 'overworld';
  private cachedChunks: PrewarmedChunkPayload[] = [];

  constructor(host: MenuPreloadHost) {
    this.host = host;
  }

  public getStats() {
    return {
      cacheKey: this.cacheKey,
      isRunning: this.isRunning,
      hasSavedState: this.cachedSavedState !== undefined,
      prewarmedChunkCount: this.cachedChunks.length,
      dimension: this.cachedDimension
    };
  }

  public scheduleCandidate(meta: WorldSaveMetadata, delayMs: number = 90): void {
    if (this.disposed || this.host.isInGame()) return;
    if (meta.id === '__bench__' || meta.id === '__coop_guest__' || meta.id === '__v1_milestone__') {
      return;
    }

    const nextKey = buildTargetKey(meta);
    if (
      nextKey === this.cacheKey &&
      (this.isRunning || this.cachedChunks.length > 0 || this.cachedSavedState !== undefined)
    ) {
      if (this.cachedMeta) {
        this.cachedMeta = {
          ...this.cachedMeta,
          id: meta.id,
          name: meta.name,
          gameMode: meta.gameMode,
          isNewWorld: meta.isNewWorld
        };
      }
      return;
    }

    this.cancel();
    this.cacheKey = nextKey;
    this.cachedMeta = { ...meta };
    const token = this.currentToken;

    this.scheduledTimer = setTimeout(() => {
      this.scheduledTimer = null;
      void this.runForToken(meta, token);
    }, Math.max(0, delayMs));
  }

  public invalidate(worldId?: string): void {
    if (!worldId || this.cachedMeta?.id === worldId) {
      this.cancel();
    }
  }

  public cancel(): void {
    this.currentToken++;
    this.isRunning = false;
    if (this.scheduledTimer !== null) {
      clearTimeout(this.scheduledTimer);
      this.scheduledTimer = null;
    }
    this.cacheKey = null;
    this.cachedMeta = null;
    this.cachedSavedState = undefined;
    this.cachedSavedWasPresent = false;
    this.cachedDimension = 'overworld';
    this.cachedChunks = [];
  }

  public dispose(): void {
    this.disposed = true;
    this.cancel();
  }

  public async consumeSavedState(meta: WorldSaveMetadata): Promise<SerializedWorldState | null> {
    if (meta.id === '__bench__' || meta.id === '__coop_guest__' || isVirtualWorldId(meta.id)) {
      return null;
    }
    if (this.cachedMeta?.id === meta.id && this.cachedSavedState !== undefined) {
      const hit = this.cachedSavedState;
      this.cachedSavedState = undefined;
      return hit;
    }
    return this.host.loadWorldState(meta.id);
  }

  public consumePrewarmedChunks(
    meta: WorldSaveMetadata,
    resolvedSaved: SerializedWorldState | null
  ): { dimension: WorkerDimension; chunks: PrewarmedChunkPayload[] } {
    if (
      !this.cachedMeta ||
      this.cachedChunks.length === 0 ||
      meta.id === '__bench__' ||
      meta.id === '__coop_guest__' ||
      meta.id === '__v1_milestone__'
    ) {
      return { dimension: resolvedSaved?.dimension || 'overworld', chunks: [] };
    }

    const expectedSeed = resolvedSaved?.seed ?? meta.seed;
    const expectedWorldType = resolvedSaved?.worldType ?? meta.worldType;
    const expectedDim: WorkerDimension = resolvedSaved?.dimension || 'overworld';

    const matchesUnmodifiedPreview =
      !resolvedSaved &&
      !this.cachedSavedWasPresent &&
      (Boolean(meta.isNewWorld) ||
        isVirtualWorldId(meta.id) ||
        isVirtualWorldId(this.cachedMeta.id) ||
        this.cachedMeta.id === meta.id);

    const sameWorldIdentity = resolvedSaved
      ? this.cachedMeta.id === meta.id && this.cachedSavedWasPresent
      : matchesUnmodifiedPreview;
    const sameTerrain =
      this.cachedMeta.seed === expectedSeed &&
      this.cachedMeta.worldType === expectedWorldType &&
      this.cachedDimension === expectedDim;

    if (!sameWorldIdentity || !sameTerrain) {
      return { dimension: expectedDim, chunks: [] };
    }

    const out = this.cachedChunks;
    this.cachedChunks = [];
    return { dimension: this.cachedDimension, chunks: out };
  }

  private isTokenActive(token: number): boolean {
    return !this.disposed && token === this.currentToken && !this.host.isInGame();
  }

  private async waitUntilMenuIdle(token: number): Promise<boolean> {
    for (let attempt = 0; attempt < 25; attempt++) {
      if (!this.isTokenActive(token)) return false;
      const world = this.host.getActiveWorld();
      if (this.host.isTitleVistaRevealed() && world.getPendingWorkerWorkCount() === 0) {
        return true;
      }
      await new Promise<void>((r) => setTimeout(r, 75));
    }
    return this.isTokenActive(token);
  }

  private async runForToken(meta: WorldSaveMetadata, token: number): Promise<void> {
    this.isRunning = true;
    try {
      const readyToStart = await this.waitUntilMenuIdle(token);
      if (!readyToStart) return;

      const rawSaved = isVirtualWorldId(meta.id) ? null : await this.host.loadWorldState(meta.id);
      if (!this.isTokenActive(token)) return;

      const saved = rawSaved ? migrateWorldState(rawSaved) : null;
      this.cachedSavedState = saved;
      this.cachedSavedWasPresent = Boolean(saved);

      const seed = saved?.seed ?? meta.seed;
      const worldType: WorkerWorldType = saved?.worldType ?? meta.worldType;
      const dimension: WorkerDimension = saved?.dimension || 'overworld';
      this.cachedDimension = dimension;
      if (this.cachedMeta) {
        this.cachedMeta = { ...this.cachedMeta, seed, worldType };
      }

      const world = this.host.getActiveWorld();

      // If the active live 3D title vista ALREADY renders this exact world & spawn, extend its warm radius smoothly
      if (
        !saved &&
        this.host.isPureTitleWorld() &&
        world.generator.seed === seed &&
        world.generator.worldType === worldType &&
        dimension === 'overworld' &&
        world.getDeltaCount() === 0
      ) {
        const targetDist = Math.max(4, Math.min(5, this.host.getConfiguredRenderDistance()));
        if (world.renderDistance < targetDist) {
          world.renderDistance = targetDist;
        }
        this.host.onStatusChange?.({ state: 'ready', label: 'World Ready', worldId: meta.id });
        return;
      }

      this.host.onStatusChange?.({ state: 'preloading', label: 'Preloading World...', worldId: meta.id });

      const spawnCX = saved ? Math.floor(saved.player.pos[0] / 16) : 0;
      const spawnCZ = saved ? Math.floor(saved.player.pos[2] / 16) : 0;

      // Prepare saved deltas (only the nearby preload window needs synchronous biome+RLE decode now)
      const modifiedLookup = new Map<string, Uint8Array>();
      if (saved?.modifiedChunks?.[dimension]) {
        for (const entry of saved.modifiedChunks[dimension]) {
          if (Math.abs(entry.cx - spawnCX) <= 2 && Math.abs(entry.cz - spawnCZ) <= 2) {
            modifiedLookup.set(
              `${entry.cx},${entry.cz}`,
              rleDecode(new Uint8Array(entry.rle), CHUNK_VOLUME)
            );
          }
        }
      }

      // Generate core 3x3 + immediate cardinal seam ring (5x5 cross) on idle workers
      const coreCoords = computeSpiralCoords(spawnCX, spawnCZ, 1);
      const seamCoords: [number, number][] = [];
      const seen = new Set<string>(coreCoords.map(([cx, cz]) => `${cx},${cz}`));
      for (const [cx, cz] of coreCoords) {
        for (const [dx, dz] of [[-1, 0], [1, 0], [0, -1], [0, 1]] as const) {
          const nKey = `${cx + dx},${cz + dz}`;
          if (!seen.has(nKey)) {
            seen.add(nKey);
            seamCoords.push([cx + dx, cz + dz]);
          }
        }
      }

      const rawCoords = [...coreCoords, ...seamCoords];
      const tempChunks = new Map<string, Chunk>();
      const rawPayloads = new Map<
        string,
        { cx: number; cz: number; data: Uint8Array; biomes: Uint8Array; light: Uint8Array; rgbLight: Uint16Array; isSaved: boolean }
      >();

      let biomeGen: TerrainGenerator | null = null;
      const batchSize = 3;
      for (let i = 0; i < rawCoords.length; i += batchSize) {
        if (!this.isTokenActive(token)) return;
        const slice = rawCoords.slice(i, i + batchSize);
        const results = await Promise.all(
          slice.map(async ([cx, cz]) => {
            const key = `${cx},${cz}`;
            const savedData = modifiedLookup.get(key);
            if (savedData) {
              if (!biomeGen) {
                biomeGen = new TerrainGenerator(seed, worldType);
                biomeGen.dimension = dimension;
              }
              return {
                cx,
                cz,
                data: savedData,
                biomes: biomeGen.generateChunkBiomes(cx, cz),
                light: new Uint8Array(CHUNK_VOLUME),
                rgbLight: new Uint16Array(CHUNK_VOLUME),
                isSaved: true
              };
            }
            const generated = await world.requestExternalChunkGenerate(cx, cz, seed, worldType, dimension);
            if (!generated) return null;
            return {
              cx,
              cz,
              data: generated.data,
              biomes: generated.biomes,
              light: generated.light,
              rgbLight: generated.rgbLight,
              isSaved: false
            };
          })
        );
        if (!this.isTokenActive(token)) return;

        for (const item of results) {
          if (!item) continue;
          const key = `${item.cx},${item.cz}`;
          rawPayloads.set(key, item);
          tempChunks.set(
            key,
            new Chunk(item.cx, item.cz, item.data, item.biomes, item.light, item.rgbLight)
          );
        }
      }

      // Mesh the core 3x3 spawn chunks off-thread using already-warmed ChunkWorkers
      const prewarmed: PrewarmedChunkPayload[] = [];
      const smoothLighting = this.host.getSmoothLighting();

      for (let i = 0; i < coreCoords.length; i += batchSize) {
        if (!this.isTokenActive(token)) return;
        const slice = coreCoords.slice(i, i + batchSize);
        const meshed = await Promise.all(
          slice.map(async ([cx, cz]) => {
            const key = `${cx},${cz}`;
            const payload = rawPayloads.get(key);
            if (!payload) return null;

            const neighbors: NeighborMeshData = {};
            tempChunks.get(`${cx - 1},${cz}`)?.extractNeighborEdgeInto(neighbors, 'nx');
            tempChunks.get(`${cx + 1},${cz}`)?.extractNeighborEdgeInto(neighbors, 'px');
            tempChunks.get(`${cx},${cz - 1}`)?.extractNeighborEdgeInto(neighbors, 'nz');
            tempChunks.get(`${cx},${cz + 1}`)?.extractNeighborEdgeInto(neighbors, 'pz');

            const meshRes = await world.requestExternalChunkMesh({
              cx,
              cz,
              meshVersion: 1,
              sectionMask: ALL_SECTIONS_MASK,
              dimension,
              smoothLighting,
              computeLight: true,
              data: payload.data,
              light: payload.light,
              rgbLight: payload.rgbLight,
              biomes: payload.biomes,
              neighbors
            });
            if (!meshRes) return null;

            return {
              dimension,
              cx,
              cz,
              data: payload.data,
              biomes: payload.biomes,
              light: meshRes.light,
              rgbLight: meshRes.rgbLight,
              sectionsResult: meshRes.sectionsResult,
              includesModifiedChunks: Boolean(saved)
            } satisfies PrewarmedChunkPayload;
          })
        );
        if (!this.isTokenActive(token)) return;

        for (const entry of meshed) {
          if (entry) prewarmed.push(entry);
        }
      }

      tempChunks.clear();
      if (!this.isTokenActive(token)) return;

      this.cachedChunks = prewarmed;
      this.host.onStatusChange?.({ state: 'ready', label: 'World Ready', worldId: meta.id });
    } finally {
      this.isRunning = false;
    }
  }
}
