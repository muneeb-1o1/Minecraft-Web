import * as THREE from 'three';
import { Block, BLOCK_DEFS, TextureIndex } from './BlockTypes';
import { Chunk, CHUNK_VOLUME, CHUNK_COLUMN_AREA } from './Chunk';
import { TerrainGenerator } from './TerrainGenerator';
import { TextureAtlas } from '../textures/TextureAtlas';
import type { PbrAtlasInput, PbrAtlasPixelBuffers } from '../textures/PbrAtlasBuilder';
import { FluidSimulator } from './FluidSimulator';
import {
  NeighborMeshData,
  ChunkMeshResult,
  ChunkSectionsMeshResult,
  SECTIONS_PER_CHUNK,
  ALL_SECTIONS_MASK,
  meshChunkSections
} from './ChunkMesher';
import {
  ChunkWorkerRequest,
  ChunkWorkerResponse,
  LocalRelightEdit,
  MeshChunkSectionsRequest,
  RelightYRange,
  WorkerDimension,
  WorkerWorldType,
  resolveWorkerMeshLighting
} from './ChunkWorker';
import { computeChunkLighting, computeLocalRelight, LOCAL_RELIGHT_RADIUS } from './VoxelLighting';
import { DistantLodManager } from './DistantLodManager';
import {
  AnyGraphicsPreset,
  GRAPHICS_PRESET_CONFIGS,
  GRAPHICS_VARIANT_CONFIGS,
  GraphicsVariant,
  normalizeGraphicsPreset,
  normalizeGraphicsVariant
} from '../config/GraphicsSettings';
import type { OpaqueSnapshotInfo } from '../shaders/RTXPipeline';
import { applyEntityMaterialShader, SHARED_ENTITY_UNIFORMS } from './shaders/EntityShader';
import { applyWaterMaterialShader, WaterUniforms } from './shaders/WaterShader';
import {
  applyCutoutDepthShader,
  applyTerrainMaterialShader,
  TerrainUniforms
} from './shaders/TerrainShader';

export interface WorldOptions {
  existingWorkers?: Worker[];
}

export interface PrewarmedChunkPayload {
  dimension: WorkerDimension;
  cx: number;
  cz: number;
  data: Uint8Array;
  biomes: Uint8Array;
  light: Uint8Array;
  rgbLight: Uint16Array;
  sectionsResult?: ChunkSectionsMeshResult;
  includesModifiedChunks: boolean;
}

let globalWorldRequestId = 1;

export interface RaycastHit {
  hit: boolean;
  block: Block;
  pos: THREE.Vector3; // Integer world coordinates of hit block
  normal: THREE.Vector3; // Normal face pointing away from hit block
  distance: number;
}

export interface SerializedModifiedChunk {
  dimension: WorkerDimension;
  cx: number;
  cz: number;
  data: Uint8Array;
  biomes?: Uint8Array;
}

export interface BatchBlockEdit {
  x: number;
  y: number;
  z: number;
  block: Block;
}

export const MAX_SECTION_UPLOADS_PER_FRAME = 10;
export const MAX_UPLOAD_MS_PER_FRAME = 2.5;

export interface UploadBudgetStats {
  sectionUploadsLastFrame: number;
  uploadMsLastFrame: number;
  chunksMountedLastFrame: number;
  readyQueueRemaining: number;
  totalSectionUploads: number;
  totalChunksMounted: number;
  budgetExhaustedCount: number;
}

export interface WorldPerfStats {
  loadedChunks: number;
  activeSections: number;
  visibleSections?: number;
  culledSections?: number;
  lodTiles: number;
  genQueue: number;
  meshQueue: number;
  priorityQueue: number;
  pendingWorkers: number;
  workerCount?: number;
  cancelledRequests?: number;
  sectionUploadsLastFrame?: number;
  uploadMsLastFrame?: number;
}

export function computeChunkWorkerPoolSize(hardwareConcurrency?: number): number {
  const cores =
    typeof hardwareConcurrency === 'number' && Number.isFinite(hardwareConcurrency) && hardwareConcurrency > 0
      ? Math.floor(hardwareConcurrency)
      : 2;
  if (cores <= 1) return 1;
  if (cores === 2) return 2;
  return Math.min(6, cores - 1);
}

export function computeChunkPriorityScore(
  cx: number,
  cz: number,
  centerCX: number,
  centerCZ: number,
  lookDirX: number = 0,
  lookDirZ: number = 0
): number {
  const dx = cx - centerCX;
  const dz = cz - centerCZ;
  const distSq = dx * dx + dz * dz;
  if (distSq <= 2) return distSq;

  const lookLen = Math.hypot(lookDirX, lookDirZ);
  if (!Number.isFinite(lookLen) || lookLen <= 1e-4) {
    return distSq;
  }

  const invLook = 1 / lookLen;
  const dot = (dx * lookDirX * invLook + dz * lookDirZ * invLook) / Math.sqrt(distSq);
  const bias = dot >= 0 ? 1 - 0.45 * dot : 1 + 0.15 * -dot;
  return distSq * bias;
}

export class World {
  public scene: THREE.Scene;
  public generator: TerrainGenerator;
  public atlas: TextureAtlas;
  public fluidSimulator: FluidSimulator;
  public lodManager: DistantLodManager;

  public overworldChunks: Map<string, Chunk> = new Map();
  public netherChunks: Map<string, Chunk> = new Map();
  public endChunks: Map<string, Chunk> = new Map();
  public currentDimension: WorkerDimension = 'overworld';
  public chunks: Map<string, Chunk> = this.overworldChunks;
  public renderDistance: number = 6;
  public rebuildCount: number = 0;

  public onLocalBlockEdit:
    | ((dim: WorkerDimension, x: number, y: number, z: number, block: Block, prevBlock: Block) => void)
    | null = null;
  public onLocalBlocksBatch:
    | ((dim: WorkerDimension, edits: ReadonlyArray<BatchBlockEdit>, fx?: 'fluid' | 'place' | 'explosion' | 'portal') => void)
    | null = null;
  public onDimensionChanged: ((dim: WorkerDimension) => void) | null = null;
  private blockDeltas: Record<WorkerDimension, Map<string, Map<number, Block>>> = {
    overworld: new Map(),
    nether: new Map(),
    end: new Map()
  };

  public smoothLighting: boolean = true;
  public waterShimmer: boolean = true;
  public cutoutShadows: boolean = false;

  // Time-sliced chunk meshing & generation queues + Web Worker pool
  private lastScanCX: number = 999999;
  private lastScanCZ: number = 999999;
  private chunkScanTimer: number = 0;
  private meshQueue: Chunk[] = [];
  private queuedKeys: Set<string> = new Set();
  private priorityMeshQueue: Chunk[] = [];
  private priorityQueuedKeys: Set<string> = new Set();
  private generationQueue: { cx: number; cz: number }[] = [];
  private queuedGenKeys: Set<string> = new Set();
  private pendingGenKeys: Set<string> = new Set();

  private workers: Worker[] = [];
  private workerInFlightCounts: number[] = [];
  private workerRoundRobin: number = 0;
  private cancelledRequestCount: number = 0;
  private pendingGenRequests: Map<number, { dimension: WorkerDimension; cx: number; cz: number; workerIndex: number }> = new Map();
  private pendingMeshRequests: Map<number, { dimension: WorkerDimension; cx: number; cz: number; meshVersion: number; priority: boolean; workerIndex: number }> = new Map();
  private pendingLodRequests: Map<number, { tx: number; tz: number; dimension: WorkerDimension; workerIndex: number }> = new Map();
  private pendingExternalRequests: Map<number, { workerIndex: number; resolve: (res: ChunkWorkerResponse | null) => void }> = new Map();
  private lastLodCenterX: number = 0;
  private lastLodCenterZ: number = 0;
  private lastPlayerX: number = NaN;
  private lastPlayerZ: number = NaN;
  private lookDirX: number = 0;
  private lookDirZ: number = 0;
  private readyMeshQueue: { chunk: Chunk; mesh?: ChunkMeshResult; sectionsResult?: ChunkSectionsMeshResult; light: Uint8Array; rgbLight?: Uint16Array; meshVersion: number; priority: boolean }[] = [];
  public maxSectionUploadsPerFrame: number = MAX_SECTION_UPLOADS_PER_FRAME;
  public maxUploadMsPerFrame: number = MAX_UPLOAD_MS_PER_FRAME;
  private uploadBudgetStats: UploadBudgetStats = {
    sectionUploadsLastFrame: 0,
    uploadMsLastFrame: 0,
    chunksMountedLastFrame: 0,
    readyQueueRemaining: 0,
    totalSectionUploads: 0,
    totalChunksMounted: 0,
    budgetExhaustedCount: 0
  };
  private syncDataScratch = new Uint8Array(CHUNK_VOLUME);
  private syncLightScratch = new Uint8Array(CHUNK_VOLUME);
  private syncRgbScratch = new Uint16Array(CHUNK_VOLUME);
  private pendingLocalRelights: WeakMap<Chunk, LocalRelightEdit & RelightYRange> = new WeakMap();
  private cullingMatrixScratch = new THREE.Matrix4();
  private cullingFrustumScratch = new THREE.Frustum();
  private cullingBoxScratch = new THREE.Box3();
  private lastVisibleSections: number = 0;
  private lastCulledSections: number = 0;

  // 1-entry chunk cache & zero-GC scratch state for hot block/raycast lookups
  private lastChunkCX: number = 999999;
  private lastChunkCZ: number = 999999;
  private lastChunkDim: WorkerDimension = 'overworld';
  private lastChunkRef: Chunk | undefined = undefined;
  private raycastNoHit: RaycastHit = {
    hit: false,
    block: Block.AIR,
    pos: new THREE.Vector3(),
    normal: new THREE.Vector3(),
    distance: 0
  };
  private nearestTorchesScratch: { x: number; y: number; z: number; distSq: number }[] = [
    { x: 0, y: 0, z: 0, distSq: Infinity },
    { x: 0, y: 0, z: 0, distSq: Infinity },
    { x: 0, y: 0, z: 0, distSq: Infinity },
    { x: 0, y: 0, z: 0, distSq: Infinity }
  ];

  public terrainMaterial: THREE.MeshStandardMaterial;
  public cutoutMaterial: THREE.MeshStandardMaterial;
  public cutoutDepthMaterial: THREE.MeshDepthMaterial;
  public waterMaterial: THREE.MeshStandardMaterial;
  public currentGraphicsVariant: GraphicsVariant = 'photoreal';
  private maxAnisotropy: number = 1;
  private activeAnisotropy: number = 4;
  private fallbackBlackTex: THREE.DataTexture;
  private entityGridData: Uint8Array<ArrayBuffer>;
  private entityLightGridTex: THREE.DataTexture;
  private entityGridOrigin: THREE.Vector3 = new THREE.Vector3(0, -999, 0);
  private entityGridTimer: number = 0;

  public waterUniforms: WaterUniforms;
  public terrainUniforms: TerrainUniforms;

  constructor(
    scene: THREE.Scene,
    atlas: TextureAtlas,
    seed: number = 2026,
    worldType: 'default' | 'flat' | 'amplified' = 'default',
    options?: WorldOptions
  ) {
    this.scene = scene;
    this.scene.userData.world = this;
    this.atlas = atlas;
    this.generator = new TerrainGenerator(seed, worldType);
    this.fluidSimulator = new FluidSimulator(this);
    this.lodManager = new DistantLodManager(scene);
    this.fallbackBlackTex = new THREE.DataTexture(
      new Uint8Array([0, 0, 0, 255]),
      1,
      1,
      THREE.RGBAFormat
    );
    this.fallbackBlackTex.needsUpdate = true;

    this.entityGridData = new Uint8Array(128 * 128 * 4);
    for (let i = 3; i < this.entityGridData.length; i += 4) {
      this.entityGridData[i] = 255;
    }
    this.entityLightGridTex = new THREE.DataTexture(
      this.entityGridData,
      128,
      128,
      THREE.RGBAFormat
    );
    this.entityLightGridTex.minFilter = THREE.NearestFilter;
    this.entityLightGridTex.magFilter = THREE.NearestFilter;
    this.entityLightGridTex.needsUpdate = true;

    const tileRectVec = (index: number) => {
      const [u0, v0, u1, v1] = TextureAtlas.getUV(index);
      return new THREE.Vector4(u0, v0, u1 - u0, v1 - v0);
    };

    this.waterUniforms = {
      uTime: { value: 0.0 },
      uShallowColor: { value: new THREE.Color(0x38e2eb) }, // crystal turquoise shallows
      uDeepColor: { value: new THREE.Color(0x0a3b7a) },    // deep sapphire ocean
      uFresnelColor: { value: new THREE.Color(0xd2edff) },  // glancing sky sheen
      uCausticsIntensity: { value: 1.0 },
      uSunDirection: { value: new THREE.Vector3(0.45, 0.85, 0.25).normalize() },
      uSunColor: { value: new THREE.Color(0xfff5dc) },
      uSkyColor: { value: new THREE.Color(0x8cb8ff) },
      uZenithColor: { value: new THREE.Color(0x4688e8) },
      uHorizonColor: { value: new THREE.Color(0xb6dcff) },
      uFogRange: { value: 88.0 },
      uMistStrength: { value: 0.35 },
      uRainIntensity: { value: 0.0 },
      uWetness: { value: 0.0 },
      uDetailLevel: { value: 1.0 },
      uSeaLevel: { value: TerrainGenerator.SEA_LEVEL },
      uWaterShimmer: { value: 1.0 },
      uUnderwater: { value: 0.0 },
      uWaterClarity: { value: 1.0 },
      uRealisticClouds: { value: 1.0 },
      uCloudOffset: { value: new THREE.Vector2(0, 0) },
      uOpaqueColorMap: { value: this.fallbackBlackTex },
      uOpaqueDepthMap: { value: this.fallbackBlackTex },
      uHasOpaqueSnapshot: { value: 0.0 },
      uSsrEnabled: { value: 0.0 },
      uSsrSteps: { value: 0.0 },
      uResolution: { value: new THREE.Vector2(1280, 720) },
      uCameraNear: { value: 0.1 },
      uCameraFar: { value: 360.0 },
      uProjMatrix: { value: new THREE.Matrix4() },
      uInvProjMatrix: { value: new THREE.Matrix4() }
    };

    this.terrainUniforms = {
      uTime: { value: 0.0 },
      uCausticsIntensity: { value: 1.0 },
      uSunDirection: { value: new THREE.Vector3(0.45, 0.85, 0.25).normalize() },
      uSunColor: { value: new THREE.Color(0xfff5dc) },
      uSkyColor: { value: new THREE.Color(0x8cb8ff) },
      uZenithColor: { value: new THREE.Color(0x4688e8) },
      uHorizonColor: { value: new THREE.Color(0xb6dcff) },
      uSunIntensity: { value: 1.0 },
      uFogRange: { value: 88.0 },
      uMistStrength: { value: 0.35 },
      uRainIntensity: { value: 0.0 },
      uWetness: { value: 0.0 },
      uCloudOffset: { value: new THREE.Vector2(0, 0) },
      uWindStrength: { value: 1.0 },
      uDetailLevel: { value: 1.0 },
      uSeaLevel: { value: TerrainGenerator.SEA_LEVEL },
      uUnderwater: { value: 0.0 },
      uParallaxStrength: { value: 0.65 },
      uSkyIblStrength: { value: 0.85 },
      uSssStrength: { value: 1.0 },
      uShadowCoolness: { value: 0.16 },
      uWaterTileRect: { value: tileRectVec(TextureIndex.WATER) },
      uLavaTileRect: { value: tileRectVec(TextureIndex.LAVA) },
      uPortalTileRect: { value: tileRectVec(TextureIndex.PORTAL) },
      uEndPortalTileRect: { value: tileRectVec(TextureIndex.END_PORTAL) },
      uPuddleSsrMap: { value: this.fallbackBlackTex },
      uHasPuddleSsr: { value: 0.0 },
      uPrevViewProjMatrix: { value: new THREE.Matrix4() },
      uSsrEnabled: { value: 0.0 },
      uSsrSteps: { value: 0.0 },
      uFarShadowMap: { value: this.fallbackBlackTex },
      uFarShadowMatrix: { value: new THREE.Matrix4() },
      uCsmEnabled: { value: 0.0 },
      uEntityLightGrid: { value: this.entityLightGridTex },
      uEntityGridOrigin: { value: this.entityGridOrigin }
    };

    // Opaque terrain material with PBR normal/roughness/metalness/emissive maps (Early-Z safe, no alphaTest)
    this.terrainMaterial = new THREE.MeshStandardMaterial({
      map: this.atlas.texture,
      normalMap: this.atlas.normalTexture,
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughnessMap: this.atlas.roughnessTexture,
      metalnessMap: this.atlas.metalnessTexture,
      emissiveMap: this.atlas.emissiveTexture,
      emissive: new THREE.Color(0xffffff),
      emissiveIntensity: 1.35,
      vertexColors: true,
      roughness: 0.88,
      metalness: 1.0,
      side: THREE.FrontSide
    });

    // Alpha-cutout material (DoubleSide for crossed plants, leaves, lanterns, torches)
    this.cutoutMaterial = new THREE.MeshStandardMaterial({
      map: this.atlas.texture,
      normalMap: this.atlas.normalTexture,
      normalScale: new THREE.Vector2(0.62, 0.62),
      roughnessMap: this.atlas.roughnessTexture,
      metalnessMap: this.atlas.metalnessTexture,
      emissiveMap: this.atlas.emissiveTexture,
      emissive: new THREE.Color(0xffffff),
      emissiveIntensity: 1.45,
      vertexColors: true,
      roughness: 0.86,
      metalness: 1.0,
      alphaTest: 0.4,
      side: THREE.DoubleSide
    });

    // Alpha-cutout depth shadow material synchronized with GPU wind sway so foliage casts crisp moving canopy shadows
    this.cutoutDepthMaterial = new THREE.MeshDepthMaterial({
      depthPacking: THREE.RGBADepthPacking,
      map: this.atlas.texture,
      alphaTest: 0.4
    });

    // Translucent water, ice, glass, and portals material
    this.waterMaterial = new THREE.MeshStandardMaterial({
      map: this.atlas.texture,
      normalMap: null,
      emissiveMap: this.atlas.emissiveTexture,
      emissive: new THREE.Color(0xffffff),
      emissiveIntensity: 1.15,
      vertexColors: true,
      transparent: true,
      opacity: 0.72,
      roughness: 0.08,
      metalness: 0.22,
      side: THREE.DoubleSide,
      forceSinglePass: true,
      depthWrite: false
    });

    this.setupWaterMaterialShader();
    this.setupTerrainMaterialShader(this.terrainMaterial, 'terrain');
    this.setupTerrainMaterialShader(this.cutoutMaterial, 'cutout');
    this.setupCutoutDepthShader(this.cutoutDepthMaterial);
    (this.cutoutMaterial as THREE.Material & { customDepthMaterial?: THREE.Material }).customDepthMaterial = this.cutoutDepthMaterial;

    this.initDynamicTorchLights();
    this.initWorkerPool(options?.existingWorkers);
  }

  private maxDynamicTorchLights: number = 4;

  private initDynamicTorchLights() {
    this.setDynamicTorchLightCount(this.maxDynamicTorchLights);
  }

  public setDynamicTorchLightCount(count: number) {
    const targetCount = Math.max(0, Math.min(4, count));
    this.maxDynamicTorchLights = targetCount;

    while (this.dynamicTorchLights.length > targetCount) {
      const removed = this.dynamicTorchLights.pop();
      if (removed) {
        this.scene.remove(removed);
        removed.dispose();
      }
    }

    while (this.dynamicTorchLights.length < targetCount) {
      // Keep visible = true permanently and modulate intensity = 0 when idle so Three.js never recompiles shaders mid-game
      const light = new THREE.PointLight(0xffaa44, 0.0, 12, 1.55);
      light.visible = true;
      light.layers.enable(1);
      this.scene.add(light);
      this.dynamicTorchLights.push(light);
    }
  }

  private invalidateChunkCache() {
    this.lastChunkRef = undefined;
    this.lastChunkCX = 999999;
    this.lastChunkCZ = 999999;
  }

  private allocateRequestId(): number {
    return globalWorldRequestId++;
  }

  private initWorkerPool(existingWorkers?: Worker[]) {
    if (existingWorkers && existingWorkers.length > 0) {
      for (const w of existingWorkers) {
        w.onmessage = (event: MessageEvent<ChunkWorkerResponse>) => this.handleWorkerMessage(event.data);
        w.onerror = () => {
          // Graceful fallback: pending requests clear so sync path can recover if needed
        };
        this.workers.push(w);
        this.workerInFlightCounts.push(0);
      }
      return;
    }
    if (typeof Worker === 'undefined') return;
    try {
      const concurrency = typeof navigator !== 'undefined' && navigator.hardwareConcurrency
        ? navigator.hardwareConcurrency
        : 2;
      const count = computeChunkWorkerPoolSize(concurrency);
      for (let i = 0; i < count; i++) {
        const w = new Worker(new URL('./ChunkWorker.ts', import.meta.url), { type: 'module' });
        w.onmessage = (event: MessageEvent<ChunkWorkerResponse>) => this.handleWorkerMessage(event.data);
        w.onerror = () => {
          // Graceful fallback: pending requests clear so sync path can recover if needed
        };
        this.workers.push(w);
        this.workerInFlightCounts.push(0);
      }
    } catch {
      this.workers = [];
      this.workerInFlightCounts = [];
    }
  }

  public cancelExternalRequests(): void {
    if (this.pendingExternalRequests.size === 0) return;
    const cancelledByWorker = new Map<number, number[]>();
    for (const [requestId, entry] of this.pendingExternalRequests.entries()) {
      this.releaseWorkerSlot(entry.workerIndex);
      let list = cancelledByWorker.get(entry.workerIndex);
      if (!list) {
        list = [];
        cancelledByWorker.set(entry.workerIndex, list);
      }
      list.push(requestId);
      entry.resolve(null);
    }
    this.pendingExternalRequests.clear();
    this.sendCancelRequests(cancelledByWorker);
  }

  public detachWorkerPool(): Worker[] {
    if (this.workers.length === 0) return [];
    const cancelledByWorker = new Map<number, number[]>();
    const pushCancel = (workerIndex: number, requestId: number) => {
      let list = cancelledByWorker.get(workerIndex);
      if (!list) {
        list = [];
        cancelledByWorker.set(workerIndex, list);
      }
      list.push(requestId);
    };

    for (const [reqId, meta] of this.pendingGenRequests.entries()) {
      pushCancel(meta.workerIndex, reqId);
    }
    for (const [reqId, meta] of this.pendingMeshRequests.entries()) {
      pushCancel(meta.workerIndex, reqId);
    }
    for (const [reqId, meta] of this.pendingLodRequests.entries()) {
      pushCancel(meta.workerIndex, reqId);
    }
    for (const [reqId, entry] of this.pendingExternalRequests.entries()) {
      pushCancel(entry.workerIndex, reqId);
      entry.resolve(null);
    }

    this.pendingGenRequests.clear();
    this.pendingMeshRequests.clear();
    this.pendingLodRequests.clear();
    this.pendingExternalRequests.clear();
    this.pendingGenKeys.clear();
    this.sendCancelRequests(cancelledByWorker);

    const detached = this.workers.slice();
    for (const w of detached) {
      w.onmessage = null;
      w.onerror = null;
    }
    this.workers = [];
    this.workerInFlightCounts = [];
    return detached;
  }

  private pickWorkerIndex(): number {
    const count = this.workers.length;
    if (count <= 1) return 0;
    const hasExtOnWorker = (idx: number): boolean => {
      for (const entry of this.pendingExternalRequests.values()) {
        if (entry.workerIndex === idx) return true;
      }
      return false;
    };
    const effectiveLoad = (idx: number): number => {
      const base = this.workerInFlightCounts[idx] ?? 0;
      return this.pendingExternalRequests.size > 0 && hasExtOnWorker(idx) ? base + 4 : base;
    };
    const start = this.workerRoundRobin % count;
    let bestIdx = start;
    let bestLoad = effectiveLoad(start);
    for (let offset = 1; offset < count; offset++) {
      const idx = (start + offset) % count;
      const load = effectiveLoad(idx);
      if (load < bestLoad) {
        bestLoad = load;
        bestIdx = idx;
      }
    }
    this.workerRoundRobin = (bestIdx + 1) % count;
    return bestIdx;
  }

  private releaseWorkerSlot(workerIndex: number): void {
    if (workerIndex >= 0 && workerIndex < this.workerInFlightCounts.length) {
      this.workerInFlightCounts[workerIndex] = Math.max(0, this.workerInFlightCounts[workerIndex] - 1);
    }
  }

  private sendCancelRequests(cancelledByWorker: Map<number, number[]>): void {
    for (const [workerIndex, requestIds] of cancelledByWorker.entries()) {
      if (requestIds.length === 0) continue;
      const worker = this.workers[workerIndex];
      if (worker) {
        worker.postMessage({ type: 'cancel', requestIds } satisfies ChunkWorkerRequest);
      }
    }
  }

  private pruneAndCancelStaleWork(
    centerCX: number,
    centerCZ: number,
    maxDistSq: number,
    cancelAllDimensions: boolean = false
  ): void {
    let cancelledByWorker: Map<number, number[]> | null = null;
    const queueCancel = (workerIndex: number, requestId: number) => {
      this.releaseWorkerSlot(workerIndex);
      this.cancelledRequestCount++;
      if (!cancelledByWorker) cancelledByWorker = new Map();
      let list = cancelledByWorker.get(workerIndex);
      if (!list) {
        list = [];
        cancelledByWorker.set(workerIndex, list);
      }
      list.push(requestId);
    };

    for (const [requestId, meta] of this.pendingGenRequests.entries()) {
      const dx = meta.cx - centerCX;
      const dz = meta.cz - centerCZ;
      const outOfRange =
        cancelAllDimensions ||
        meta.dimension !== this.currentDimension ||
        dx * dx + dz * dz > maxDistSq;
      if (outOfRange) {
        this.pendingGenRequests.delete(requestId);
        this.pendingGenKeys.delete(this.getChunkKey(meta.cx, meta.cz));
        queueCancel(meta.workerIndex, requestId);
      }
    }

    for (const [requestId, meta] of this.pendingMeshRequests.entries()) {
      const dimMap = this.getChunkMapForDimension(meta.dimension);
      const chunk = dimMap.get(this.getChunkKey(meta.cx, meta.cz));
      const dx = meta.cx - centerCX;
      const dz = meta.cz - centerCZ;
      const stale =
        cancelAllDimensions ||
        meta.dimension !== this.currentDimension ||
        !chunk ||
        dx * dx + dz * dz > maxDistSq ||
        chunk.meshVersion !== meta.meshVersion;
      if (stale) {
        this.pendingMeshRequests.delete(requestId);
        if (chunk) {
          chunk.isMeshing = false;
          if (
            !cancelAllDimensions &&
            meta.dimension === this.currentDimension &&
            dx * dx + dz * dz <= maxDistSq &&
            chunk.meshVersion !== meta.meshVersion
          ) {
            chunk.isDirty = true;
            if (meta.priority) {
              this.enqueuePriorityMesh(chunk);
            } else {
              this.enqueueChunkMesh(chunk);
            }
          }
        }
        queueCancel(meta.workerIndex, requestId);
      }
    }

    if (cancelAllDimensions) {
      for (const [requestId, meta] of this.pendingLodRequests.entries()) {
        this.pendingLodRequests.delete(requestId);
        this.lodManager.clearPendingWorker(meta.tx, meta.tz);
        queueCancel(meta.workerIndex, requestId);
      }
    }

    if (cancelledByWorker) {
      this.sendCancelRequests(cancelledByWorker);
    }

    if (this.meshQueue.length > 0) {
      let write = 0;
      for (let i = 0; i < this.meshQueue.length; i++) {
        const chunk = this.meshQueue[i];
        const key = this.getChunkKey(chunk.chunkX, chunk.chunkZ);
        if (!this.chunks.has(key)) {
          this.queuedKeys.delete(key);
        } else {
          this.meshQueue[write++] = chunk;
        }
      }
      this.meshQueue.length = write;
    }

    if (this.priorityMeshQueue.length > 0) {
      let write = 0;
      for (let i = 0; i < this.priorityMeshQueue.length; i++) {
        const chunk = this.priorityMeshQueue[i];
        const key = this.getChunkKey(chunk.chunkX, chunk.chunkZ);
        if (!this.chunks.has(key)) {
          this.priorityQueuedKeys.delete(key);
        } else {
          this.priorityMeshQueue[write++] = chunk;
        }
      }
      this.priorityMeshQueue.length = write;
    }

    if (this.readyMeshQueue.length > 0) {
      let write = 0;
      for (let i = 0; i < this.readyMeshQueue.length; i++) {
        const entry = this.readyMeshQueue[i];
        const key = this.getChunkKey(entry.chunk.chunkX, entry.chunk.chunkZ);
        if (!this.chunks.has(key)) {
          entry.chunk.isMeshing = false;
        } else if (entry.chunk.meshVersion !== entry.meshVersion) {
          entry.chunk.isMeshing = false;
          entry.chunk.isDirty = true;
          if (entry.priority) {
            this.enqueuePriorityMesh(entry.chunk);
          } else {
            this.enqueueChunkMesh(entry.chunk);
          }
        } else {
          this.readyMeshQueue[write++] = entry;
        }
      }
      this.readyMeshQueue.length = write;
    }
  }

  private hasBorderLightEmitter(chunk: Chunk, nb: Chunk, dx: number, dz: number): boolean {
    const W = TerrainGenerator.CHUNK_WIDTH;
    const H = TerrainGenerator.CHUNK_HEIGHT;
    const D = TerrainGenerator.CHUNK_DEPTH;
    const chunkEdgeX = dx === 1 ? 15 : 0;
    const nbEdgeX = dx === 1 ? 0 : 15;
    const chunkEdgeZ = dz === 1 ? 15 : 0;
    const nbEdgeZ = dz === 1 ? 0 : 15;

    if (dx !== 0) {
      for (let y = 0; y < H; y++) {
        for (let z = 0; z < D; z++) {
          if ((chunk.getLightByte(chunkEdgeX, y, z) & 0xf) > 1 || (nb.getLightByte(nbEdgeX, y, z) & 0xf) > 1) {
            return true;
          }
          const cb = chunk.getBlock(chunkEdgeX, y, z);
          const nbb = nb.getBlock(nbEdgeX, y, z);
          if ((cb !== Block.AIR && (BLOCK_DEFS[cb]?.luminance ?? 0) > 0) ||
              (nbb !== Block.AIR && (BLOCK_DEFS[nbb]?.luminance ?? 0) > 0)) {
            return true;
          }
        }
      }
    } else {
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          if ((chunk.getLightByte(x, y, chunkEdgeZ) & 0xf) > 1 || (nb.getLightByte(x, y, nbEdgeZ) & 0xf) > 1) {
            return true;
          }
          const cb = chunk.getBlock(x, y, chunkEdgeZ);
          const nbb = nb.getBlock(x, y, nbEdgeZ);
          if ((cb !== Block.AIR && (BLOCK_DEFS[cb]?.luminance ?? 0) > 0) ||
              (nbb !== Block.AIR && (BLOCK_DEFS[nbb]?.luminance ?? 0) > 0)) {
            return true;
          }
        }
      }
    }
    return false;
  }

  private handleWorkerMessage(msg: ChunkWorkerResponse) {
    if ('requestId' in msg) {
      const ext = this.pendingExternalRequests.get(msg.requestId);
      if (ext) {
        this.pendingExternalRequests.delete(msg.requestId);
        this.releaseWorkerSlot(ext.workerIndex);
        ext.resolve(msg);
        return;
      }
    }

    if (msg.type === 'generated') {
      const meta = this.pendingGenRequests.get(msg.requestId);
      this.pendingGenRequests.delete(msg.requestId);
      if (!meta) return;
      this.releaseWorkerSlot(meta.workerIndex);

      const key = this.getChunkKey(meta.cx, meta.cz);
      this.pendingGenKeys.delete(key);

      if (
        meta.dimension === this.currentDimension &&
        Math.abs(this.lastScanCX) < 100000 &&
        Math.abs(this.lastScanCZ) < 100000
      ) {
        const dx = meta.cx - this.lastScanCX;
        const dz = meta.cz - this.lastScanCZ;
        const maxKeep = this.renderDistance + 1.5;
        if (dx * dx + dz * dz > maxKeep * maxKeep) return;
      }

      const dimMap = this.getChunkMapForDimension(meta.dimension);
      if (dimMap.has(key)) return;

      const chunk = new Chunk(meta.cx, meta.cz, msg.data, msg.biomes, msg.light, msg.rgbLight);
      const deltaApplied = this.applyChunkDeltasToChunk(meta.dimension, chunk);
      dimMap.set(key, chunk);
      this.invalidateChunkCache();

      if (deltaApplied > 0 && meta.dimension === this.currentDimension) {
        chunk.isLightDirty = true;
      }

      // Re-mesh neighbors in active dimension for seam AO; only cascade full BFS relight when border has light emitters
      if (meta.dimension === this.currentDimension) {
        this.enqueueChunkMesh(chunk);
        const dirs = [[-1, 0], [1, 0], [0, -1], [0, 1]] as const;
        for (let i = 0; i < 4; i++) {
          const dx = dirs[i][0];
          const dz = dirs[i][1];
          const nb = dimMap.get(this.getChunkKey(meta.cx + dx, meta.cz + dz));
          if (nb && nb.hasMountedMesh()) {
            nb.markAllSectionsDirty();
            if (this.hasBorderLightEmitter(chunk, nb, dx, dz)) {
              nb.isLightDirty = true;
              this.pendingLocalRelights.delete(nb);
            }
            this.enqueueChunkMesh(nb);
          }
        }
      }
      return;
    }

    if (msg.type === 'meshed' || msg.type === 'meshedSections') {
      const meta = this.pendingMeshRequests.get(msg.requestId);
      this.pendingMeshRequests.delete(msg.requestId);
      if (!meta) return;
      this.releaseWorkerSlot(meta.workerIndex);

      const dimMap = this.getChunkMapForDimension(meta.dimension);
      const chunk = dimMap.get(this.getChunkKey(meta.cx, meta.cz));
      if (!chunk) return;

      // Discard stale worker mesh if a block edit happened while worker was running
      if (chunk.meshVersion !== meta.meshVersion) {
        chunk.isMeshing = false;
        chunk.isDirty = true;
        if (meta.dimension === this.currentDimension) {
          if (meta.priority) {
            this.enqueuePriorityMesh(chunk);
          } else {
            this.enqueueChunkMesh(chunk);
          }
        }
        return;
      }

      // If dimension switched while worker was running, mark dirty cleanly instead of uploading to wrong scene
      if (meta.dimension !== this.currentDimension) {
        chunk.isMeshing = false;
        chunk.isDirty = true;
        return;
      }

      // Deduplicate any older queued mesh for the same chunk and buffer for paced GPU upload
      for (let i = this.readyMeshQueue.length - 1; i >= 0; i--) {
        if (this.readyMeshQueue[i].chunk === chunk) {
          this.readyMeshQueue.splice(i, 1);
        }
      }
      if (msg.type === 'meshedSections') {
        this.readyMeshQueue.push({
          chunk,
          sectionsResult: msg.sectionsResult,
          light: msg.light,
          rgbLight: msg.rgbLight,
          meshVersion: meta.meshVersion,
          priority: meta.priority
        });
      } else {
        this.readyMeshQueue.push({
          chunk,
          mesh: msg.mesh,
          light: msg.light,
          rgbLight: msg.rgbLight,
          meshVersion: meta.meshVersion,
          priority: meta.priority
        });
      }
      return;
    }

    if (msg.type === 'lodTileGenerated') {
      const meta = this.pendingLodRequests.get(msg.requestId);
      this.pendingLodRequests.delete(msg.requestId);
      if (!meta) return;
      this.releaseWorkerSlot(meta.workerIndex);
      if (meta.dimension === this.currentDimension && this.currentDimension === 'overworld') {
        this.lodManager.enqueueReadyTileBuffers(msg.buffers);
      } else {
        this.lodManager.clearPendingWorker(msg.buffers.tx, msg.buffers.tz);
      }
    }
  }

  private getChunkMapForDimension(dim: WorkerDimension): Map<string, Chunk> {
    if (dim === 'nether') return this.netherChunks;
    if (dim === 'end') return this.endChunks;
    return this.overworldChunks;
  }

  private setupWaterMaterialShader() {
    applyWaterMaterialShader(this.waterMaterial, this.waterUniforms, this.terrainUniforms);
  }

  private setupCutoutDepthShader(mat: THREE.MeshDepthMaterial) {
    applyCutoutDepthShader(mat, this.terrainUniforms);
  }

  private setupTerrainMaterialShader(mat: THREE.MeshStandardMaterial, variant: 'terrain' | 'cutout') {
    applyTerrainMaterialShader(mat, variant, this.terrainUniforms);
  }

  public setCutoutShadows(enabled: boolean) {
    this.cutoutShadows = enabled;
    const updateMap = (map: Map<string, Chunk>) => {
      for (const chunk of map.values()) {
        for (let s = 0; s < SECTIONS_PER_CHUNK; s++) {
          const cm = chunk.sectionCutoutMeshes[s];
          if (cm) cm.castShadow = enabled;
        }
      }
    };
    updateMap(this.overworldChunks);
    updateMap(this.netherChunks);
    updateMap(this.endChunks);
  }

  public setAdaptiveSsrSteps(steps: number): void {
    const clamped = Number.isFinite(steps) ? Math.max(0, Math.round(steps)) : 0;
    this.waterUniforms.uSsrSteps.value = clamped;
    this.terrainUniforms.uSsrSteps.value = clamped;
    const enabled = clamped > 0 ? 1.0 : 0.0;
    this.waterUniforms.uSsrEnabled.value = enabled;
    this.terrainUniforms.uSsrEnabled.value = enabled;
  }

  public getUploadPacingStats(): UploadBudgetStats {
    return {
      sectionUploadsLastFrame: this.uploadBudgetStats.sectionUploadsLastFrame,
      uploadMsLastFrame: this.uploadBudgetStats.uploadMsLastFrame,
      chunksMountedLastFrame: this.uploadBudgetStats.chunksMountedLastFrame,
      readyQueueRemaining: this.readyMeshQueue.length,
      totalSectionUploads: this.uploadBudgetStats.totalSectionUploads,
      totalChunksMounted: this.uploadBudgetStats.totalChunksMounted,
      budgetExhaustedCount: this.uploadBudgetStats.budgetExhaustedCount
    };
  }

  public getPerfStats(): WorldPerfStats {
    let activeSections = 0;
    for (const chunk of this.chunks.values()) {
      activeSections += chunk.getActiveSectionCount();
    }
    return {
      loadedChunks: this.chunks.size,
      activeSections,
      visibleSections: this.lastVisibleSections,
      culledSections: this.lastCulledSections,
      lodTiles: this.lodManager.getActiveTileCount(),
      genQueue: this.generationQueue.length,
      meshQueue: this.meshQueue.length,
      priorityQueue: this.priorityMeshQueue.length,
      pendingWorkers:
        this.pendingGenRequests.size +
        this.pendingMeshRequests.size +
        this.pendingLodRequests.size,
      workerCount: this.workers.length,
      cancelledRequests: this.cancelledRequestCount,
      sectionUploadsLastFrame: this.uploadBudgetStats.sectionUploadsLastFrame,
      uploadMsLastFrame: Number(this.uploadBudgetStats.uploadMsLastFrame.toFixed(3))
    };
  }

  public updateSectionVisibility(
    camera: THREE.Camera,
    maxDistanceBlocks?: number,
    shadowGuardRadius: number = 52
  ): { totalSections: number; visibleSections: number; culledSections: number } {
    camera.updateMatrixWorld();
    this.cullingMatrixScratch.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.cullingFrustumScratch.setFromProjectionMatrix(this.cullingMatrixScratch);

    const maxDist = maxDistanceBlocks ?? (this.renderDistance + 1.5) * TerrainGenerator.CHUNK_WIDTH;
    const maxDistSq = maxDist * maxDist;
    const shadowDistSq = shadowGuardRadius * shadowGuardRadius;
    const camX = camera.position.x;
    const camY = camera.position.y;
    const camZ = camera.position.z;

    let totalSections = 0;
    let visibleSections = 0;
    let culledSections = 0;

    for (const chunk of this.chunks.values()) {
      const colCx = chunk.worldX + 8 - camX;
      const colCz = chunk.worldZ + 8 - camZ;
      const colHorizDistSq = colCx * colCx + colCz * colCz;
      const colInRange = colHorizDistSq <= maxDistSq;

      let colInFrustum = false;
      if (colInRange) {
        this.cullingBoxScratch.min.set(chunk.worldX, 0, chunk.worldZ);
        this.cullingBoxScratch.max.set(
          chunk.worldX + TerrainGenerator.CHUNK_WIDTH,
          TerrainGenerator.CHUNK_HEIGHT,
          chunk.worldZ + TerrainGenerator.CHUNK_DEPTH
        );
        colInFrustum = this.cullingFrustumScratch.intersectsBox(this.cullingBoxScratch);
      }

      const colInShadowRange = colHorizDistSq <= shadowDistSq;
      if (!colInFrustum && !colInShadowRange) {
        for (let s = 0; s < SECTIONS_PER_CHUNK; s++) {
          const solid = chunk.sectionSolidMeshes[s];
          const cutout = chunk.sectionCutoutMeshes[s];
          const water = chunk.sectionWaterMeshes[s];
          if (!solid && !cutout && !water) continue;
          if (solid) solid.visible = false;
          if (cutout) cutout.visible = false;
          if (water) water.visible = false;
          totalSections++;
          culledSections++;
        }
        continue;
      }

      for (let s = 0; s < SECTIONS_PER_CHUNK; s++) {
        const solid = chunk.sectionSolidMeshes[s];
        const cutout = chunk.sectionCutoutMeshes[s];
        const water = chunk.sectionWaterMeshes[s];
        if (!solid && !cutout && !water) continue;

        const secMinY = s * Chunk.SECTION_HEIGHT;
        const secCy = secMinY + 8 - camY;
        const secDistSq = colHorizDistSq + secCy * secCy;

        let inFrustum = false;
        if (colInFrustum) {
          this.cullingBoxScratch.min.set(chunk.worldX, secMinY, chunk.worldZ);
          this.cullingBoxScratch.max.set(
            chunk.worldX + TerrainGenerator.CHUNK_WIDTH,
            secMinY + Chunk.SECTION_HEIGHT,
            chunk.worldZ + TerrainGenerator.CHUNK_DEPTH
          );
          inFrustum = this.cullingFrustumScratch.intersectsBox(this.cullingBoxScratch);
        }

        let anyVisible = false;
        if (solid) {
          const showSolid = inFrustum || (solid.castShadow && secDistSq <= shadowDistSq);
          solid.visible = showSolid;
          if (showSolid) anyVisible = true;
        }
        if (cutout) {
          const showCutout = inFrustum || (cutout.castShadow && secDistSq <= shadowDistSq);
          cutout.visible = showCutout;
          if (showCutout) anyVisible = true;
        }
        if (water) {
          water.visible = inFrustum;
          if (inFrustum) anyVisible = true;
        }

        totalSections++;
        if (anyVisible) visibleSections++;
        else culledSections++;
      }
    }

    this.lastVisibleSections = visibleSections;
    this.lastCulledSections = culledSections;
    return { totalSections, visibleSections, culledSections };
  }

  public setGraphicsPreset(preset: AnyGraphicsPreset, opts?: { skipPbrEnsure?: boolean }) {
    const normalized = normalizeGraphicsPreset(preset);
    const cfg = GRAPHICS_PRESET_CONFIGS[normalized];

    const prevTerrainHasNormal = Boolean(this.terrainMaterial.normalMap);
    const prevTerrainHasRoughness = Boolean(this.terrainMaterial.roughnessMap);
    const prevTerrainHasMetalness = Boolean(this.terrainMaterial.metalnessMap);
    const prevCutoutHasNormal = Boolean(this.cutoutMaterial.normalMap);
    const prevCutoutHasRoughness = Boolean(this.cutoutMaterial.roughnessMap);
    const prevCutoutHasMetalness = Boolean(this.cutoutMaterial.metalnessMap);

    if (!opts?.skipPbrEnsure && normalized !== 'potato' && normalized !== 'low') {
      this.atlas.ensurePbrMaps?.();
    }

    if (normalized === 'cinematic' || normalized === 'ultra') {
      const isCin = normalized === 'cinematic';
      this.terrainMaterial.normalMap = this.atlas.normalTexture;
      this.terrainMaterial.roughnessMap = this.atlas.roughnessTexture;
      this.terrainMaterial.metalnessMap = this.atlas.metalnessTexture;
      this.cutoutMaterial.normalMap = this.atlas.normalTexture;
      this.cutoutMaterial.roughnessMap = this.atlas.roughnessTexture;
      this.cutoutMaterial.metalnessMap = this.atlas.metalnessTexture;
      this.waterMaterial.roughness = isCin ? 0.03 : 0.04;
      this.waterMaterial.metalness = isCin ? 0.26 : 0.24;
      this.waterMaterial.opacity = 0.74;
      this.terrainMaterial.roughness = isCin ? 0.84 : 0.86;
      this.terrainMaterial.metalness = 1.0;
      this.cutoutMaterial.metalness = 1.0;
      this.terrainMaterial.normalScale.set(isCin ? 0.95 : 0.88, isCin ? 0.95 : 0.88);
      this.cutoutMaterial.normalScale.set(isCin ? 0.72 : 0.66, isCin ? 0.72 : 0.66);
    } else if (normalized === 'high') {
      this.terrainMaterial.normalMap = this.atlas.normalTexture;
      this.terrainMaterial.roughnessMap = this.atlas.roughnessTexture;
      this.terrainMaterial.metalnessMap = this.atlas.metalnessTexture;
      this.cutoutMaterial.normalMap = this.atlas.normalTexture;
      this.cutoutMaterial.roughnessMap = this.atlas.roughnessTexture;
      this.cutoutMaterial.metalnessMap = this.atlas.metalnessTexture;
      this.waterMaterial.roughness = 0.08;
      this.waterMaterial.metalness = 0.18;
      this.waterMaterial.opacity = 0.72;
      this.terrainMaterial.roughness = 0.88;
      this.terrainMaterial.metalness = 1.0;
      this.cutoutMaterial.metalness = 1.0;
      this.terrainMaterial.normalScale.set(0.78, 0.78);
      this.cutoutMaterial.normalScale.set(0.58, 0.58);
    } else if (normalized === 'medium') {
      this.terrainMaterial.normalMap = this.atlas.normalTexture;
      this.terrainMaterial.roughnessMap = this.atlas.roughnessTexture;
      this.terrainMaterial.metalnessMap = null;
      this.cutoutMaterial.normalMap = this.atlas.normalTexture;
      this.cutoutMaterial.roughnessMap = this.atlas.roughnessTexture;
      this.cutoutMaterial.metalnessMap = null;
      this.waterMaterial.roughness = 0.14;
      this.waterMaterial.metalness = 0.08;
      this.waterMaterial.opacity = 0.68;
      this.terrainMaterial.roughness = 0.88;
      this.terrainMaterial.metalness = 0.04;
      this.cutoutMaterial.metalness = 0.02;
      this.terrainMaterial.normalScale.set(0.48, 0.48);
      this.cutoutMaterial.normalScale.set(0.36, 0.36);
    } else {
      this.terrainMaterial.normalMap = null;
      this.terrainMaterial.roughnessMap = null;
      this.terrainMaterial.metalnessMap = null;
      this.cutoutMaterial.normalMap = null;
      this.cutoutMaterial.roughnessMap = null;
      this.cutoutMaterial.metalnessMap = null;
      this.waterMaterial.roughness = 0.24;
      this.waterMaterial.metalness = 0.0;
      this.waterMaterial.opacity = 0.64;
      this.terrainMaterial.roughness = 0.95;
      this.terrainMaterial.metalness = 0.0;
      this.cutoutMaterial.metalness = 0.0;
      this.terrainMaterial.normalScale.set(0.0, 0.0);
      this.cutoutMaterial.normalScale.set(0.0, 0.0);
    }

    this.activeAnisotropy = cfg.anisotropy;
    this.atlas.setAnisotropy?.(Math.min(this.activeAnisotropy, this.maxAnisotropy));

    this.lodManager.setLodRadiusChunks(cfg.lodRadiusChunks);
    this.setDynamicTorchLightCount(cfg.dynamicLightCount);
    this.setCutoutShadows(cfg.cutoutShadows);
    this.waterShimmer = cfg.waterShimmer;
    const detailLevel =
      normalized === 'potato' || normalized === 'low'
        ? 0.0
        : normalized === 'medium'
          ? 1.0
          : 2.0;
    this.waterUniforms.uDetailLevel.value = detailLevel;
    this.terrainUniforms.uDetailLevel.value = detailLevel;
    this.waterUniforms.uWaterShimmer.value = cfg.waterShimmer ? 1.0 : 0.0;
    this.waterUniforms.uSsrEnabled.value = cfg.ssrEnabled ? 1.0 : 0.0;
    this.waterUniforms.uSsrSteps.value = cfg.ssrSteps;
    this.terrainUniforms.uSsrEnabled.value = cfg.ssrEnabled ? 1.0 : 0.0;
    this.terrainUniforms.uSsrSteps.value = cfg.ssrSteps;
    if (!cfg.pipelineEnabled) {
      this.clearOpaqueSnapshot();
    }
    this.waterUniforms.uCausticsIntensity.value = cfg.waterShimmer ? 1.0 : 0.25;
    this.terrainUniforms.uCausticsIntensity.value = cfg.waterShimmer ? 1.0 : 0.25;

    const vCfg = GRAPHICS_VARIANT_CONFIGS[this.currentGraphicsVariant];
    this.terrainUniforms.uParallaxStrength.value = cfg.parallaxStrength * vCfg.parallaxMult;
    this.terrainUniforms.uSkyIblStrength.value = cfg.skyIblStrength;
    this.terrainUniforms.uSssStrength.value = vCfg.sssMult;
    this.terrainUniforms.uShadowCoolness.value = vCfg.shadowCoolness;
    this.waterUniforms.uWaterClarity.value = vCfg.waterClarity;
    this.waterUniforms.uRealisticClouds.value =
      vCfg.realisticClouds && normalized !== 'potato' && normalized !== 'low' ? 1.0 : 0.0;
    this.waterUniforms.uShallowColor.value.setHex(vCfg.waterShallowHex);
    this.waterUniforms.uDeepColor.value.setHex(vCfg.waterDeepHex);
    this.lodManager.uniforms.uWaterShallowColor.value.setHex(vCfg.waterShallowHex);
    this.lodManager.uniforms.uWaterDeepColor.value.setHex(vCfg.waterDeepHex);

    if (
      prevTerrainHasNormal !== Boolean(this.terrainMaterial.normalMap) ||
      prevTerrainHasRoughness !== Boolean(this.terrainMaterial.roughnessMap) ||
      prevTerrainHasMetalness !== Boolean(this.terrainMaterial.metalnessMap)
    ) {
      this.terrainMaterial.needsUpdate = true;
    }
    if (
      prevCutoutHasNormal !== Boolean(this.cutoutMaterial.normalMap) ||
      prevCutoutHasRoughness !== Boolean(this.cutoutMaterial.roughnessMap) ||
      prevCutoutHasMetalness !== Boolean(this.cutoutMaterial.metalnessMap)
    ) {
      this.cutoutMaterial.needsUpdate = true;
    }
  }

  public updateOpaqueSnapshot(snap: OpaqueSnapshotInfo) {
    this.waterUniforms.uOpaqueColorMap.value = snap.colorTexture;
    this.waterUniforms.uOpaqueDepthMap.value = snap.depthTexture ?? this.fallbackBlackTex;
    this.waterUniforms.uHasOpaqueSnapshot.value = snap.depthTexture ? 1.0 : 0.0;
    this.waterUniforms.uResolution.value.set(
      Math.max(1, snap.width),
      Math.max(1, snap.height)
    );
    this.waterUniforms.uCameraNear.value = snap.camera.near;
    this.waterUniforms.uCameraFar.value = snap.camera.far;
    this.waterUniforms.uProjMatrix.value.copy(snap.camera.projectionMatrix);
    this.waterUniforms.uInvProjMatrix.value.copy(snap.camera.projectionMatrixInverse);

    if (snap.puddleColorTexture) {
      this.terrainUniforms.uPuddleSsrMap.value = snap.puddleColorTexture;
      this.terrainUniforms.uHasPuddleSsr.value = 1.0;
      this.terrainUniforms.uPrevViewProjMatrix.value.copy(snap.prevViewProjMatrix);
    } else {
      this.terrainUniforms.uPuddleSsrMap.value = this.fallbackBlackTex;
      this.terrainUniforms.uHasPuddleSsr.value = 0.0;
    }
  }

  public clearOpaqueSnapshot() {
    this.waterUniforms.uOpaqueColorMap.value = this.fallbackBlackTex;
    this.waterUniforms.uOpaqueDepthMap.value = this.fallbackBlackTex;
    this.waterUniforms.uHasOpaqueSnapshot.value = 0.0;
    this.terrainUniforms.uPuddleSsrMap.value = this.fallbackBlackTex;
    this.terrainUniforms.uHasPuddleSsr.value = 0.0;
  }

  public updateFarCascade(depthTex: THREE.Texture | null, shadowMatrix?: THREE.Matrix4) {
    if (depthTex && shadowMatrix) {
      this.terrainUniforms.uFarShadowMap.value = depthTex;
      this.terrainUniforms.uFarShadowMatrix.value.copy(shadowMatrix);
      this.terrainUniforms.uCsmEnabled.value = 1.0;
    } else {
      this.terrainUniforms.uFarShadowMap.value = this.fallbackBlackTex;
      this.terrainUniforms.uCsmEnabled.value = 0.0;
    }
  }

  public updateEntityLightGrid(
    centerX: number,
    centerY: number,
    centerZ: number,
    dt: number = 0.016,
    force: boolean = false
  ) {
    this.entityGridTimer -= dt;
    const prevMidX = this.entityGridOrigin.x + 16;
    const prevMidY = this.entityGridOrigin.y + 6;
    const prevMidZ = this.entityGridOrigin.z + 16;
    if (
      !force &&
      this.entityGridTimer > 0 &&
      Math.abs(centerX - prevMidX) < 2.0 &&
      Math.abs(centerY - prevMidY) < 2.0 &&
      Math.abs(centerZ - prevMidZ) < 2.0
    ) {
      return;
    }
    this.entityGridTimer = 0.25;

    const ox = Math.floor(centerX) - 16;
    const oy = Math.floor(centerY) - 6;
    const oz = Math.floor(centerZ) - 16;
    this.entityGridOrigin.set(ox, oy, oz);

    const grid = this.entityGridData;
    const H = TerrainGenerator.CHUNK_HEIGHT;
    const defaultSkyByte = this.hasSkyLight() ? 255 : 0;

    let cachedCX = 999999;
    let cachedCZ = 999999;
    let cachedChunk: Chunk | undefined = undefined;

    for (let dz = 0; dz < 32; dz++) {
      const wz = oz + dz;
      const cz = wz >> 4;
      const lz = wz & 15;
      for (let dx = 0; dx < 32; dx++) {
        const wx = ox + dx;
        const cx = wx >> 4;
        const lx = wx & 15;
        if (cx !== cachedCX || cz !== cachedCZ) {
          cachedCX = cx;
          cachedCZ = cz;
          cachedChunk = this.chunks.get(`${cx},${cz}`);
        }

        const chunk = cachedChunk;
        for (let dy = 0; dy < 16; dy++) {
          const wy = oy + dy;
          const tileX = dy & 3;
          const tileY = (dy >> 2) & 3;
          const texIdx = ((tileY * 32 + dz) * 128 + (tileX * 32 + dx)) * 4;

          if (wy >= H) {
            grid[texIdx + 0] = 0;
            grid[texIdx + 1] = 0;
            grid[texIdx + 2] = 0;
            grid[texIdx + 3] = defaultSkyByte;
            continue;
          }
          if (wy < 0 || !chunk) {
            grid[texIdx + 0] = 0;
            grid[texIdx + 1] = 0;
            grid[texIdx + 2] = 0;
            grid[texIdx + 3] = defaultSkyByte;
            continue;
          }

          const lByte = chunk.getLightByte(lx, wy, lz);
          const sky = (lByte >> 4) & 0xf;
          const blk = lByte & 0xf;
          const rgb16 = chunk.getRgbLightWord(lx, wy, lz);
          let r4 = (rgb16 >> 8) & 0xf;
          let g4 = (rgb16 >> 4) & 0xf;
          let b4 = rgb16 & 0xf;
          if ((r4 | g4 | b4) === 0 && blk > 0) {
            r4 = blk;
            g4 = Math.round(blk * 0.58);
            b4 = Math.round(blk * 0.24);
          }

          grid[texIdx + 0] = r4 * 17;
          grid[texIdx + 1] = g4 * 17;
          grid[texIdx + 2] = b4 * 17;
          grid[texIdx + 3] = sky * 17;
        }
      }
    }

    this.entityLightGridTex.needsUpdate = true;
    SHARED_ENTITY_UNIFORMS.uEntityGridOrigin.value.copy(this.terrainUniforms.uEntityGridOrigin.value);
    SHARED_ENTITY_UNIFORMS.uEntityLightGrid.value = this.entityLightGridTex;
  }

  private syncSharedEntityUniforms() {
    SHARED_ENTITY_UNIFORMS.uSunDirection.value.copy(this.terrainUniforms.uSunDirection.value);
    SHARED_ENTITY_UNIFORMS.uSunColor.value.copy(this.terrainUniforms.uSunColor.value);
    SHARED_ENTITY_UNIFORMS.uSkyColor.value.copy(this.terrainUniforms.uSkyColor.value);
    SHARED_ENTITY_UNIFORMS.uZenithColor.value.copy(this.terrainUniforms.uZenithColor.value);
    SHARED_ENTITY_UNIFORMS.uHorizonColor.value.copy(this.terrainUniforms.uHorizonColor.value);
    SHARED_ENTITY_UNIFORMS.uSunIntensity.value = this.terrainUniforms.uSunIntensity.value;
    SHARED_ENTITY_UNIFORMS.uFogRange.value = this.terrainUniforms.uFogRange.value;
    SHARED_ENTITY_UNIFORMS.uMistStrength.value = this.terrainUniforms.uMistStrength.value;
    SHARED_ENTITY_UNIFORMS.uRainIntensity.value = this.terrainUniforms.uRainIntensity.value;
    SHARED_ENTITY_UNIFORMS.uSeaLevel.value = this.terrainUniforms.uSeaLevel.value;
    SHARED_ENTITY_UNIFORMS.uUnderwater.value = this.terrainUniforms.uUnderwater.value;
    SHARED_ENTITY_UNIFORMS.uDetailLevel.value = this.terrainUniforms.uDetailLevel.value;
    SHARED_ENTITY_UNIFORMS.uShadowCoolness.value = this.terrainUniforms.uShadowCoolness.value;
    SHARED_ENTITY_UNIFORMS.uEntityLightGrid.value = this.entityLightGridTex;
    SHARED_ENTITY_UNIFORMS.uEntityGridOrigin.value.copy(this.terrainUniforms.uEntityGridOrigin.value);
  }

  public patchEntityMaterial<T extends THREE.Material>(mat: T): T {
    this.syncSharedEntityUniforms();
    return applyEntityMaterialShader(mat, SHARED_ENTITY_UNIFORMS);
  }

  public getLodMaterial(): THREE.Material | null {
    return (this.lodManager as unknown as { material?: THREE.Material })?.material ?? null;
  }

  public setMaxAnisotropy(maxAniso: number) {
    this.maxAnisotropy = Math.max(1, Math.floor(Number.isFinite(maxAniso) ? maxAniso : 1));
    this.atlas.setAnisotropy?.(Math.min(this.activeAnisotropy, this.maxAnisotropy));
  }

  public setGraphicsVariant(variant: GraphicsVariant | string, activePreset: AnyGraphicsPreset = 'medium') {
    const normalizedVar = normalizeGraphicsVariant(variant);
    this.currentGraphicsVariant = normalizedVar;
    const pCfg = GRAPHICS_PRESET_CONFIGS[normalizeGraphicsPreset(activePreset)];
    const vCfg = GRAPHICS_VARIANT_CONFIGS[normalizedVar];

    this.terrainUniforms.uParallaxStrength.value = pCfg.parallaxStrength * vCfg.parallaxMult;
    this.terrainUniforms.uSssStrength.value = vCfg.sssMult;
    this.terrainUniforms.uShadowCoolness.value = vCfg.shadowCoolness;
    this.waterUniforms.uWaterClarity.value = vCfg.waterClarity;
    this.waterUniforms.uRealisticClouds.value =
      vCfg.realisticClouds && pCfg.id !== 'potato' && pCfg.id !== 'low' ? 1.0 : 0.0;
    this.waterUniforms.uShallowColor.value.setHex(vCfg.waterShallowHex);
    this.waterUniforms.uDeepColor.value.setHex(vCfg.waterDeepHex);
    this.lodManager.uniforms.uWaterShallowColor.value.setHex(vCfg.waterShallowHex);
    this.lodManager.uniforms.uWaterDeepColor.value.setHex(vCfg.waterDeepHex);
    this.syncSharedEntityUniforms();
  }

  public setSmoothLighting(v: boolean) {
    if (this.smoothLighting === v) return;
    this.smoothLighting = v;
    for (const chunk of this.chunks.values()) {
      chunk.markAllSectionsDirty();
      this.enqueueChunkMesh(chunk);
    }
  }

  public setWaterShimmer(v: boolean) {
    this.waterShimmer = v;
    this.waterUniforms.uWaterShimmer.value = v ? 1.0 : 0.0;
    this.waterUniforms.uCausticsIntensity.value = v ? 1.0 : 0.25;
    this.terrainUniforms.uCausticsIntensity.value = v ? 1.0 : 0.25;
    if (v) {
      this.waterMaterial.roughness = 0.08;
      this.waterMaterial.metalness = 0.22;
    } else {
      this.waterMaterial.roughness = 0.65;
      this.waterMaterial.metalness = 0.0;
    }
  }

  public updateShaders(
    timeSeconds: number,
    sunDir: THREE.Vector3,
    sunColor: THREE.Color,
    skyColor: THREE.Color,
    sunIntensity: number,
    isUnderwater: boolean = false,
    horizonColor?: THREE.Color,
    extra?: {
      zenithColor?: THREE.Color;
      fogRange?: number;
      mistStrength?: number;
      rainIntensity?: number;
      wetness?: number;
      cloudOffset?: THREE.Vector2;
      windStrength?: number;
    }
  ) {
    this.waterUniforms.uTime.value = timeSeconds;
    this.terrainUniforms.uTime.value = timeSeconds;
    this.waterUniforms.uSunDirection.value.copy(sunDir).normalize();
    this.terrainUniforms.uSunDirection.value.copy(sunDir).normalize();
    this.waterUniforms.uSunColor.value.copy(sunColor);
    this.terrainUniforms.uSunColor.value.copy(sunColor);
    this.waterUniforms.uSkyColor.value.copy(skyColor);
    this.terrainUniforms.uSkyColor.value.copy(skyColor);
    if (horizonColor) {
      this.waterUniforms.uHorizonColor.value.copy(horizonColor);
      this.terrainUniforms.uHorizonColor.value.copy(horizonColor);
    } else {
      this.waterUniforms.uHorizonColor.value.copy(skyColor);
      this.terrainUniforms.uHorizonColor.value.copy(skyColor);
    }
    this.terrainUniforms.uSunIntensity.value = sunIntensity;
    const underwaterVal = isUnderwater ? 1.0 : 0.0;
    this.waterUniforms.uUnderwater.value = underwaterVal;
    this.terrainUniforms.uUnderwater.value = underwaterVal;

    if (extra) {
      if (extra.zenithColor) {
        this.waterUniforms.uZenithColor.value.copy(extra.zenithColor);
        this.terrainUniforms.uZenithColor.value.copy(extra.zenithColor);
      }
      if (extra.fogRange !== undefined) {
        this.waterUniforms.uFogRange.value = extra.fogRange;
        this.terrainUniforms.uFogRange.value = extra.fogRange;
      }
      if (extra.mistStrength !== undefined) {
        this.waterUniforms.uMistStrength.value = extra.mistStrength;
        this.terrainUniforms.uMistStrength.value = extra.mistStrength;
      }
      if (extra.rainIntensity !== undefined) {
        this.waterUniforms.uRainIntensity.value = extra.rainIntensity;
        this.terrainUniforms.uRainIntensity.value = extra.rainIntensity;
      }
      if (extra.wetness !== undefined) {
        this.waterUniforms.uWetness.value = extra.wetness;
        this.terrainUniforms.uWetness.value = extra.wetness;
      }
      if (extra.cloudOffset) {
        this.waterUniforms.uCloudOffset.value.copy(extra.cloudOffset);
        this.terrainUniforms.uCloudOffset.value.copy(extra.cloudOffset);
      }
      if (extra.windStrength !== undefined) {
        this.terrainUniforms.uWindStrength.value = extra.windStrength;
      }
    }

    this.syncSharedEntityUniforms();

    this.lodManager.updateShaders(
      timeSeconds,
      this.lastLodCenterX,
      64,
      this.lastLodCenterZ,
      this.terrainUniforms.uSunDirection.value,
      sunColor,
      this.terrainUniforms.uZenithColor.value,
      this.terrainUniforms.uHorizonColor.value,
      this.terrainUniforms.uFogRange.value,
      this.terrainUniforms.uMistStrength.value,
      this.terrainUniforms.uRainIntensity.value
    );
  }

  public hasActiveWorkers(): boolean {
    return this.workers.length > 0;
  }

  public getPendingWorkerWorkCount(): number {
    return (
      this.pendingGenRequests.size +
      this.pendingMeshRequests.size +
      this.pendingLodRequests.size +
      this.readyMeshQueue.length
    );
  }

  public countMountedChunksInRadius(centerCX: number, centerCZ: number, radiusChunks: number = 1): number {
    let count = 0;
    for (let dx = -radiusChunks; dx <= radiusChunks; dx++) {
      for (let dz = -radiusChunks; dz <= radiusChunks; dz++) {
        const chunk = this.getChunk(centerCX + dx, centerCZ + dz);
        if (chunk && chunk.hasMountedMesh()) {
          count++;
        }
      }
    }
    return count;
  }

  public async requestExternalChunkGenerate(
    cx: number,
    cz: number,
    seed: number,
    worldType: WorkerWorldType,
    dimension: WorkerDimension
  ): Promise<{ data: Uint8Array; biomes: Uint8Array; light: Uint8Array; rgbLight: Uint16Array } | null> {
    if (this.workers.length === 0) {
      const gen = new TerrainGenerator(seed, worldType);
      gen.dimension = dimension;
      const data = gen.generateChunkData(cx, cz);
      const biomes = gen.generateChunkBiomes(cx, cz);
      const light = new Uint8Array(CHUNK_VOLUME);
      const rgbLight = new Uint16Array(CHUNK_VOLUME);
      const hasSky = dimension === 'overworld' || dimension === 'end';
      computeChunkLighting(data, undefined, light, hasSky, rgbLight);
      return { data, biomes, light, rgbLight };
    }

    const workerIndex = this.pickWorkerIndex();
    const worker = this.workers[workerIndex];
    const requestId = this.allocateRequestId();
    this.workerInFlightCounts[workerIndex]++;

    const res = await new Promise<ChunkWorkerResponse | null>((resolve) => {
      this.pendingExternalRequests.set(requestId, { workerIndex, resolve });
      const req: ChunkWorkerRequest = {
        type: 'generate',
        requestId,
        cx,
        cz,
        seed,
        worldType,
        dimension
      };
      worker.postMessage(req);
    });

    if (!res || res.type !== 'generated') return null;
    return { data: res.data, biomes: res.biomes, light: res.light, rgbLight: res.rgbLight };
  }

  public async requestExternalChunkMesh(
    params: Omit<MeshChunkSectionsRequest, 'type' | 'requestId'>
  ): Promise<{ sectionsResult: ChunkSectionsMeshResult; light: Uint8Array; rgbLight: Uint16Array } | null> {
    if (this.workers.length === 0) {
      const data = params.data.slice();
      const biomes = params.biomes.slice();
      const lightCopy = params.light.slice();
      const rgbCopy = (params.rgbLight ?? new Uint16Array(CHUNK_VOLUME)).slice();
      const { light, rgbLight, changedSectionsMask } = resolveWorkerMeshLighting({
        dimension: params.dimension,
        computeLight: params.computeLight,
        data,
        light: lightCopy,
        rgbLight: rgbCopy,
        neighbors: params.neighbors,
        relightYRange: params.relightYRange,
        localRelight: params.localRelight
      });
      const sectionsResult = meshChunkSections(
        params.cx,
        params.cz,
        data,
        light,
        biomes,
        params.neighbors,
        {
          smoothLighting: params.smoothLighting,
          seaLevel: TerrainGenerator.SEA_LEVEL,
          rgbLight
        },
        params.sectionMask | changedSectionsMask
      );
      return { sectionsResult, light, rgbLight };
    }

    const workerIndex = this.pickWorkerIndex();
    const worker = this.workers[workerIndex];
    const requestId = this.allocateRequestId();
    this.workerInFlightCounts[workerIndex]++;

    const dataCopy = params.data.slice();
    const lightCopy = params.light.slice();
    const rgbCopy = (params.rgbLight ?? new Uint16Array(CHUNK_VOLUME)).slice();
    const biomesCopy = params.biomes.slice();
    const neighborsCopy: NeighborMeshData | undefined = params.neighbors
      ? {
          nxEdge: params.neighbors.nxEdge?.slice(),
          pxEdge: params.neighbors.pxEdge?.slice(),
          nzEdge: params.neighbors.nzEdge?.slice(),
          pzEdge: params.neighbors.pzEdge?.slice(),
          nxEdgeLight: params.neighbors.nxEdgeLight?.slice(),
          pxEdgeLight: params.neighbors.pxEdgeLight?.slice(),
          nzEdgeLight: params.neighbors.nzEdgeLight?.slice(),
          pzEdgeLight: params.neighbors.pzEdgeLight?.slice(),
          nxEdgeRgbLight: params.neighbors.nxEdgeRgbLight?.slice(),
          pxEdgeRgbLight: params.neighbors.pxEdgeRgbLight?.slice(),
          nzEdgeRgbLight: params.neighbors.nzEdgeRgbLight?.slice(),
          pzEdgeRgbLight: params.neighbors.pzEdgeRgbLight?.slice(),
          nxEdgeBiomes: params.neighbors.nxEdgeBiomes?.slice(),
          pxEdgeBiomes: params.neighbors.pxEdgeBiomes?.slice(),
          nzEdgeBiomes: params.neighbors.nzEdgeBiomes?.slice(),
          pzEdgeBiomes: params.neighbors.pzEdgeBiomes?.slice()
        }
      : undefined;

    const transfers: Transferable[] = [dataCopy.buffer, lightCopy.buffer, rgbCopy.buffer, biomesCopy.buffer];
    if (neighborsCopy) {
      for (const edgeArr of Object.values(neighborsCopy)) {
        if (edgeArr && edgeArr.buffer) transfers.push(edgeArr.buffer);
      }
    }

    const res = await new Promise<ChunkWorkerResponse | null>((resolve) => {
      this.pendingExternalRequests.set(requestId, { workerIndex, resolve });
      const req: ChunkWorkerRequest = {
        type: 'meshSections',
        requestId,
        cx: params.cx,
        cz: params.cz,
        meshVersion: params.meshVersion,
        sectionMask: params.sectionMask,
        dimension: params.dimension,
        smoothLighting: params.smoothLighting,
        computeLight: params.computeLight,
        data: dataCopy,
        light: lightCopy,
        rgbLight: rgbCopy,
        biomes: biomesCopy,
        neighbors: neighborsCopy,
        relightYRange: params.relightYRange,
        localRelight: params.localRelight
      };
      worker.postMessage(req, transfers);
    });

    if (!res || res.type !== 'meshedSections') return null;
    return { sectionsResult: res.sectionsResult, light: res.light, rgbLight: res.rgbLight };
  }

  public async requestExternalAtlasPbr(input: PbrAtlasInput): Promise<PbrAtlasPixelBuffers | null> {
    if (this.workers.length === 0) {
      return null;
    }

    const workerIndex = this.pickWorkerIndex();
    const worker = this.workers[workerIndex];
    const requestId = this.allocateRequestId();
    this.workerInFlightCounts[workerIndex]++;

    const heightBuffer = input.heightBuffer.slice();
    const roughnessBuffer = input.roughnessBuffer.slice();
    const metalnessBuffer = input.metalnessBuffer.slice();
    const emissiveBuffer = input.emissiveBuffer.slice();
    const dirtyPbrTiles = input.dirtyPbrTiles ? input.dirtyPbrTiles.slice() : undefined;

    const transfers: Transferable[] = [
      heightBuffer.buffer,
      roughnessBuffer.buffer,
      metalnessBuffer.buffer,
      emissiveBuffer.buffer
    ];
    if (dirtyPbrTiles) {
      transfers.push(dirtyPbrTiles.buffer);
    }

    const res = await new Promise<ChunkWorkerResponse | null>((resolve) => {
      this.pendingExternalRequests.set(requestId, { workerIndex, resolve });
      const req: ChunkWorkerRequest = {
        type: 'buildPbr',
        requestId,
        heightBuffer,
        roughnessBuffer,
        metalnessBuffer,
        emissiveBuffer,
        dirtyPbrTiles,
        atlasSize: input.atlasSize,
        tileSize: input.tileSize
      };
      try {
        worker.postMessage(req, transfers);
      } catch {
        this.pendingExternalRequests.delete(requestId);
        this.releaseWorkerSlot(workerIndex);
        resolve(null);
      }
    });

    if (!res || res.type !== 'pbrBuilt') return null;
    return {
      normalData: res.normalData,
      roughnessData: res.roughnessData,
      emissiveData: res.emissiveData,
      metalnessData: res.metalnessData
    };
  }

  public adoptPrewarmedChunks(entries: PrewarmedChunkPayload[]): number {
    if (!entries || entries.length === 0) return 0;
    let adopted = 0;

    for (const entry of entries) {
      const dimMap = this.getChunkMapForDimension(entry.dimension);
      const key = this.getChunkKey(entry.cx, entry.cz);
      let chunk = dimMap.get(key);
      const sceneTarget = entry.dimension === this.currentDimension ? this.scene : undefined;

      if (chunk) {
        if (entry.includesModifiedChunks && entry.sectionsResult) {
          chunk.applySectionMeshes(
            entry.sectionsResult,
            this.terrainMaterial,
            this.cutoutMaterial,
            this.waterMaterial,
            sceneTarget,
            entry.light,
            this.cutoutShadows,
            entry.rgbLight
          );
          chunk.isLightDirty = false;
          chunk.dirtySectionsMask = 0;
          chunk.isDirty = false;
          this.queuedKeys.delete(key);
          this.priorityQueuedKeys.delete(key);
          adopted++;
        }
        continue;
      }

      chunk = new Chunk(entry.cx, entry.cz, entry.data, entry.biomes, entry.light, entry.rgbLight);
      let deltasApplied = 0;
      if (!entry.includesModifiedChunks) {
        deltasApplied = this.applyChunkDeltasToChunk(entry.dimension, chunk);
      }
      dimMap.set(key, chunk);

      if (deltasApplied === 0 && entry.sectionsResult) {
        chunk.applySectionMeshes(
          entry.sectionsResult,
          this.terrainMaterial,
          this.cutoutMaterial,
          this.waterMaterial,
          sceneTarget,
          entry.light,
          this.cutoutShadows,
          entry.rgbLight
        );
        chunk.isLightDirty = false;
        chunk.dirtySectionsMask = 0;
        chunk.isDirty = false;
      } else {
        chunk.isLightDirty = true;
        chunk.markAllSectionsDirty();
        if (entry.dimension === this.currentDimension) {
          this.enqueueChunkMesh(chunk);
        }
      }
      adopted++;
    }

    if (adopted > 0) {
      this.invalidateChunkCache();
      this.meshQueue = this.meshQueue.filter((c) => c.isDirty);
    }
    return adopted;
  }

  public getChunkKey(cx: number, cz: number): string {
    return `${cx},${cz}`;
  }

  public getChunk(cx: number, cz: number): Chunk | undefined {
    if (
      this.lastChunkRef &&
      this.lastChunkCX === cx &&
      this.lastChunkCZ === cz &&
      this.lastChunkDim === this.currentDimension
    ) {
      return this.lastChunkRef;
    }
    const found = this.chunks.get(`${cx},${cz}`);
    if (found) {
      this.lastChunkCX = cx;
      this.lastChunkCZ = cz;
      this.lastChunkDim = this.currentDimension;
      this.lastChunkRef = found;
    }
    return found;
  }

  private getOrCreateRawChunk(cx: number, cz: number): { chunk: Chunk; created: boolean } {
    const key = this.getChunkKey(cx, cz);
    let chunk = this.chunks.get(key);
    let created = false;
    if (!chunk) {
      const biomes = new Uint8Array(CHUNK_COLUMN_AREA);
      const data = this.generator.generateChunkData(cx, cz, biomes);
      chunk = new Chunk(cx, cz, data, biomes);
      this.applyChunkDeltasToChunk(this.currentDimension, chunk);
      this.chunks.set(key, chunk);
      this.lastChunkCX = cx;
      this.lastChunkCZ = cz;
      this.lastChunkDim = this.currentDimension;
      this.lastChunkRef = chunk;
      created = true;
    }
    return { chunk, created };
  }

  public getOrCreateChunk(cx: number, cz: number): Chunk {
    const { chunk, created } = this.getOrCreateRawChunk(cx, cz);
    if (created) {
      chunk.computeLighting(this.gatherNeighborLightData(cx, cz), this.hasSkyLight());
      const neighbors = [
        this.getChunk(cx - 1, cz),
        this.getChunk(cx + 1, cz),
        this.getChunk(cx, cz - 1),
        this.getChunk(cx, cz + 1)
      ];
      for (const neighbor of neighbors) {
        if (neighbor && neighbor.hasMountedMesh()) {
          neighbor.markAllSectionsDirty();
          neighbor.isLightDirty = true;
          this.pendingLocalRelights.delete(neighbor);
          this.enqueueChunkMesh(neighbor);
        }
      }
    }
    return chunk;
  }

  private hasSkyLight(): boolean {
    return this.currentDimension === 'overworld' || this.currentDimension === 'end';
  }

  private gatherNeighborLightData(cx: number, cz: number): NeighborMeshData {
    const out: NeighborMeshData = {};
    this.getChunk(cx - 1, cz)?.extractNeighborEdgeInto(out, 'nx');
    this.getChunk(cx + 1, cz)?.extractNeighborEdgeInto(out, 'px');
    this.getChunk(cx, cz - 1)?.extractNeighborEdgeInto(out, 'nz');
    this.getChunk(cx, cz + 1)?.extractNeighborEdgeInto(out, 'pz');
    return out;
  }

  public worldToChunkCoords(wx: number, wz: number): { cx: number; cz: number; lx: number; lz: number } {
    const fx = Math.floor(wx);
    const fz = Math.floor(wz);
    const cx = fx >> 4;
    const cz = fz >> 4;
    const lx = fx & 15;
    const lz = fz & 15;
    return { cx, cz, lx, lz };
  }

  public getPredictedBlock(wx: number, wy: number, wz: number): Block {
    if (wy < 0 || wy >= TerrainGenerator.CHUNK_HEIGHT) return Block.AIR;
    if (this.currentDimension !== 'overworld') return Block.AIR;
    if (this.generator.worldType === 'flat') {
      if (wy === 0) return Block.BEDROCK;
      if (wy <= 3) return Block.DIRT;
      if (wy === 4) return Block.GRASS;
      return Block.AIR;
    }
    if (wy === 0) return Block.BEDROCK;
    const surfaceY = this.generator.getHeight(wx, wz);
    if (wy <= surfaceY) return Block.STONE;
    if (surfaceY < TerrainGenerator.SEA_LEVEL && wy <= TerrainGenerator.SEA_LEVEL) {
      return Block.WATER;
    }
    return Block.AIR;
  }

  public getBlock(wx: number, wy: number, wz: number): Block {
    const by = Math.floor(wy);
    if (by < 0 || by >= TerrainGenerator.CHUNK_HEIGHT) return Block.AIR;
    const fx = Math.floor(wx);
    const fz = Math.floor(wz);
    const cx = fx >> 4;
    const cz = fz >> 4;
    const chunk = this.getChunk(cx, cz);
    if (!chunk) return this.getPredictedBlock(fx, by, fz);
    return chunk.getBlock(fx & 15, by, fz & 15);
  }

  public getBlockInDimension(dim: WorkerDimension, wx: number, wy: number, wz: number): Block {
    if (dim === this.currentDimension) return this.getBlock(wx, wy, wz);
    const by = Math.floor(wy);
    if (by < 0 || by >= TerrainGenerator.CHUNK_HEIGHT) return Block.AIR;
    const bx = Math.floor(wx);
    const bz = Math.floor(wz);
    const cx = bx >> 4;
    const cz = bz >> 4;
    const key = this.getChunkKey(cx, cz);
    const chunk = this.getChunkMapForDimension(dim).get(key);
    if (chunk) return chunk.getBlock(bx & 15, by, bz & 15);
    const deltas = this.blockDeltas[dim].get(key);
    const index = (by * TerrainGenerator.CHUNK_DEPTH + (bz & 15)) * TerrainGenerator.CHUNK_WIDTH + (bx & 15);
    return deltas?.get(index) ?? Block.AIR;
  }

  public getLight(wx: number, wy: number, wz: number): { sky: number; block: number } {
    const by = Math.floor(wy);
    if (by >= TerrainGenerator.CHUNK_HEIGHT) return { sky: this.hasSkyLight() ? 15 : 0, block: 0 };
    if (by < 0) return { sky: 0, block: 0 };
    const fx = Math.floor(wx);
    const fz = Math.floor(wz);
    const chunk = this.getChunk(fx >> 4, fz >> 4);
    if (!chunk) return { sky: this.hasSkyLight() ? 15 : 0, block: 0 };
    const lx = fx & 15;
    const lz = fz & 15;
    return {
      sky: chunk.getSkyLight(lx, by, lz),
      block: chunk.getBlockLight(lx, by, lz)
    };
  }

  public getColumnHeight(wx: number, wz: number): number {
    const fx = Math.floor(wx);
    const fz = Math.floor(wz);
    const chunk = this.getChunk(fx >> 4, fz >> 4);
    if (chunk) {
      const lx = fx & 15;
      const lz = fz & 15;
      for (let y = TerrainGenerator.CHUNK_HEIGHT - 1; y >= 0; y--) {
        const b = chunk.getBlock(lx, y, lz);
        if (b !== Block.AIR && BLOCK_DEFS[b]?.solid) {
          return y;
        }
      }
      return 0;
    }
    return this.generator.getHeight(fx, fz);
  }

  public getLoadedOrEstimatedHeight(wx: number, wz: number): number {
    const fx = Math.floor(wx);
    const fz = Math.floor(wz);
    const chunk = this.getChunk(fx >> 4, fz >> 4);
    if (chunk) {
      const lx = fx & 15;
      const lz = fz & 15;
      for (let y = TerrainGenerator.CHUNK_HEIGHT - 1; y >= 1; y--) {
        const block = chunk.getBlock(lx, y, lz);
        if (block !== Block.AIR && block !== Block.WATER && block !== Block.LAVA && BLOCK_DEFS[block]?.solid) {
          return y + 1;
        }
      }
      return TerrainGenerator.SEA_LEVEL + 4;
    }
    if (this.currentDimension !== 'overworld') return TerrainGenerator.SEA_LEVEL + 4;
    return this.generator.getHeight(fx, fz) + 1;
  }

  public enqueueChunkMesh(chunk: Chunk) {
    const key = this.getChunkKey(chunk.chunkX, chunk.chunkZ);
    if (!this.queuedKeys.has(key)) {
      this.queuedKeys.add(key);
      this.meshQueue.push(chunk);
    }
  }

  public enqueuePriorityMesh(chunk: Chunk) {
    const key = this.getChunkKey(chunk.chunkX, chunk.chunkZ);
    if (!this.priorityQueuedKeys.has(key)) {
      this.priorityQueuedKeys.add(key);
      this.priorityMeshQueue.push(chunk);
    }
  }

  public setBlock(
    wx: number,
    wy: number,
    wz: number,
    block: Block,
    opts?: { deferMesh?: boolean; isRemote?: boolean }
  ): boolean {
    const bx = Math.floor(wx);
    const by = Math.floor(wy);
    const bz = Math.floor(wz);
    if (by < 0 || by >= TerrainGenerator.CHUNK_HEIGHT) return false;
    const cx = bx >> 4;
    const cz = bz >> 4;
    const lx = bx & 15;
    const lz = bz & 15;
    const chunk = this.getOrCreateChunk(cx, cz);
    const prevBlock = chunk.getBlock(lx, by, lz);
    const wasLightDirty = chunk.isLightDirty;
    chunk.setBlock(lx, by, lz, block);
    this.recordBlockDelta(this.currentDimension, bx, by, bz, block);
    this.fluidSimulator.onBlockChanged(bx, by, bz, block);
    if (prevBlock !== block && !opts?.isRemote) {
      this.onLocalBlockEdit?.(this.currentDimension, bx, by, bz, block, prevBlock);
    }

    const dirtyNeighbors: Chunk[] = [];
    if (lx === 0) {
      const nb = this.getChunk(cx - 1, cz);
      if (nb) dirtyNeighbors.push(nb);
    }
    if (lx === 15) {
      const nb = this.getChunk(cx + 1, cz);
      if (nb) dirtyNeighbors.push(nb);
    }
    if (lz === 0) {
      const nb = this.getChunk(cx, cz - 1);
      if (nb) dirtyNeighbors.push(nb);
    }
    if (lz === 15) {
      const nb = this.getChunk(cx, cz + 1);
      if (nb) dirtyNeighbors.push(nb);
    }
    for (const nb of dirtyNeighbors) {
      nb.markSectionDirty(by);
      nb.isLightDirty = true;
      this.pendingLocalRelights.delete(nb);
      this.enqueuePriorityMesh(nb);
    }

    if (!wasLightDirty && prevBlock !== block && dirtyNeighbors.length === 0) {
      this.pendingLocalRelights.set(chunk, {
        x: lx,
        y: by,
        z: lz,
        prevBlock,
        newBlock: block,
        minY: Math.max(0, by - LOCAL_RELIGHT_RADIUS),
        maxY: Math.min(TerrainGenerator.CHUNK_HEIGHT - 1, by + LOCAL_RELIGHT_RADIUS)
      });
    } else if (!wasLightDirty && prevBlock === block) {
      chunk.isLightDirty = false;
      this.pendingLocalRelights.delete(chunk);
    } else {
      this.pendingLocalRelights.delete(chunk);
    }

    if (opts?.deferMesh) {
      this.enqueuePriorityMesh(chunk);
      return true;
    }

    // Immediate localized 16x16x16 section rebuild for single clicks; neighbors use priority queue when workers active
    this.rebuildChunkMesh(chunk);
    if (this.workers.length === 0) {
      for (const nb of dirtyNeighbors) {
        this.rebuildChunkMesh(nb);
      }
    }
    return true;
  }

  public setBlocksBatch(
    edits: ReadonlyArray<BatchBlockEdit>,
    opts?: { syncImmediate?: boolean; isRemote?: boolean }
  ): number {
    if (!edits || edits.length === 0) return 0;

    const touchedChunks = new Set<Chunk>();
    const touchedNeighbors = new Set<Chunk>();
    const changedEdits: BatchBlockEdit[] = [];
    let applied = 0;

    for (let i = 0; i < edits.length; i++) {
      const e = edits[i];
      const bx = Math.floor(e.x);
      const by = Math.floor(e.y);
      const bz = Math.floor(e.z);
      if (by < 0 || by >= TerrainGenerator.CHUNK_HEIGHT) continue;

      const cx = bx >> 4;
      const cz = bz >> 4;
      const lx = bx & 15;
      const lz = bz & 15;
      const chunk = this.getOrCreateChunk(cx, cz);
      const prevBlock = chunk.getBlock(lx, by, lz);
      chunk.setBlock(lx, by, lz, e.block);
      this.recordBlockDelta(this.currentDimension, bx, by, bz, e.block);
      this.fluidSimulator.onBlockChanged(bx, by, bz, e.block);
      if (prevBlock !== e.block) {
        changedEdits.push({ x: bx, y: by, z: bz, block: e.block });
      }
      touchedChunks.add(chunk);
      applied++;

      if (lx === 0) {
        const nb = this.getChunk(cx - 1, cz);
        if (nb) {
          nb.markSectionDirty(by);
          nb.isLightDirty = true;
          touchedNeighbors.add(nb);
        }
      }
      if (lx === 15) {
        const nb = this.getChunk(cx + 1, cz);
        if (nb) {
          nb.markSectionDirty(by);
          nb.isLightDirty = true;
          touchedNeighbors.add(nb);
        }
      }
      if (lz === 0) {
        const nb = this.getChunk(cx, cz - 1);
        if (nb) {
          nb.markSectionDirty(by);
          nb.isLightDirty = true;
          touchedNeighbors.add(nb);
        }
      }
      if (lz === 15) {
        const nb = this.getChunk(cx, cz + 1);
        if (nb) {
          nb.markSectionDirty(by);
          nb.isLightDirty = true;
          touchedNeighbors.add(nb);
        }
      }
    }

    if (applied === 0) return 0;

    for (const chunk of touchedChunks) {
      this.pendingLocalRelights.delete(chunk);
    }
    for (const nb of touchedNeighbors) {
      this.pendingLocalRelights.delete(nb);
    }

    if (this.workers.length > 0 && !opts?.syncImmediate) {
      for (const chunk of touchedChunks) {
        this.enqueuePriorityMesh(chunk);
      }
      for (const nb of touchedNeighbors) {
        if (!touchedChunks.has(nb)) {
          this.enqueuePriorityMesh(nb);
        }
      }
    } else {
      // One coalesced rebuild per touched chunk / neighbor instead of once per block edit
      for (const chunk of touchedChunks) {
        this.rebuildChunkMesh(chunk);
      }
      for (const nb of touchedNeighbors) {
        if (!touchedChunks.has(nb)) {
          this.rebuildChunkMesh(nb);
        }
      }
    }

    if (changedEdits.length > 0 && !opts?.isRemote) {
      this.onLocalBlocksBatch?.(this.currentDimension, changedEdits);
    }

    return applied;
  }

  public generateImmediateSpawnArea(
    centerCX: number = 0,
    centerCZ: number = 0,
    opts?: { centerOnly?: boolean }
  ) {
    if (opts?.centerOnly && this.workers.length > 0) {
      const coords: [number, number][] = [
        [centerCX, centerCZ],
        [centerCX - 1, centerCZ],
        [centerCX + 1, centerCZ],
        [centerCX, centerCZ - 1],
        [centerCX, centerCZ + 1]
      ];
      for (const [cx, cz] of coords) {
        const { chunk, created } = this.getOrCreateRawChunk(cx, cz);
        if (created) {
          chunk.isLightDirty = true;
          chunk.markAllSectionsDirty();
        }
      }
      const centerChunk = this.getChunk(centerCX, centerCZ);
      if (
        centerChunk &&
        (!centerChunk.hasMountedMesh() || centerChunk.isLightDirty || centerChunk.dirtySectionsMask !== 0)
      ) {
        this.rebuildChunkMesh(centerChunk);
      }
      for (let i = 1; i < coords.length; i++) {
        const [cx, cz] = coords[i];
        const neighbor = this.getChunk(cx, cz);
        if (neighbor && (!neighbor.hasMountedMesh() || neighbor.isLightDirty || neighbor.dirtySectionsMask !== 0)) {
          this.enqueuePriorityMesh(neighbor);
        }
      }
      return;
    }

    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const { chunk, created } = this.getOrCreateRawChunk(centerCX + dx, centerCZ + dz);
        if (created) {
          chunk.isLightDirty = true;
          chunk.markAllSectionsDirty();
        }
      }
    }
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const chunk = this.getChunk(centerCX + dx, centerCZ + dz);
        if (chunk && (!chunk.hasMountedMesh() || chunk.isLightDirty || chunk.dirtySectionsMask !== 0)) {
          this.rebuildChunkMesh(chunk);
        }
      }
    }
  }

  public update(dt: number) {
    this.waterUniforms.uTime.value += dt;
    this.terrainUniforms.uTime.value += dt;
  }

  private dispatchChunkGenerateWorker(cx: number, cz: number): boolean {
    if (this.workers.length === 0) return false;
    const key = this.getChunkKey(cx, cz);
    if (this.pendingGenKeys.has(key)) return true;

    const workerIndex = this.pickWorkerIndex();
    const worker = this.workers[workerIndex];
    const requestId = this.allocateRequestId();

    this.workerInFlightCounts[workerIndex]++;
    this.pendingGenKeys.add(key);
    this.pendingGenRequests.set(requestId, {
      dimension: this.currentDimension,
      cx,
      cz,
      workerIndex
    });

    const req: ChunkWorkerRequest = {
      type: 'generate',
      requestId,
      cx,
      cz,
      seed: this.generator.seed,
      worldType: this.generator.worldType,
      dimension: this.currentDimension
    };

    worker.postMessage(req);
    return true;
  }

  private dispatchChunkMeshWorker(chunk: Chunk, priority: boolean = false): boolean {
    if (this.workers.length === 0 || chunk.isMeshing) return false;

    const workerIndex = this.pickWorkerIndex();
    const worker = this.workers[workerIndex];
    const requestId = this.allocateRequestId();

    const sectionMask = chunk.dirtySectionsMask || ALL_SECTIONS_MASK;
    const pendingLocal = chunk.isLightDirty ? this.pendingLocalRelights.get(chunk) : undefined;
    this.pendingLocalRelights.delete(chunk);
    chunk.isMeshing = true;
    this.workerInFlightCounts[workerIndex]++;
    this.pendingMeshRequests.set(requestId, {
      dimension: this.currentDimension,
      cx: chunk.chunkX,
      cz: chunk.chunkZ,
      meshVersion: chunk.meshVersion,
      priority,
      workerIndex
    });

    // Copy sparse sections into fresh transferable buffers without materializing full flat buffers on Chunk
    const dataCopy = chunk.copyData();
    const lightCopy = chunk.copyLight();
    const rgbLightCopy = chunk.copyRgbLight();
    const biomesCopy = chunk.biomes.slice();

    const neighbors: NeighborMeshData = {};
    this.getChunk(chunk.chunkX - 1, chunk.chunkZ)?.extractNeighborEdgeInto(neighbors, 'nx');
    this.getChunk(chunk.chunkX + 1, chunk.chunkZ)?.extractNeighborEdgeInto(neighbors, 'px');
    this.getChunk(chunk.chunkX, chunk.chunkZ - 1)?.extractNeighborEdgeInto(neighbors, 'nz');
    this.getChunk(chunk.chunkX, chunk.chunkZ + 1)?.extractNeighborEdgeInto(neighbors, 'pz');

    const transfers: Transferable[] = [dataCopy.buffer, lightCopy.buffer, rgbLightCopy.buffer, biomesCopy.buffer];
    if (neighbors.nxEdge) transfers.push(neighbors.nxEdge.buffer);
    if (neighbors.pxEdge) transfers.push(neighbors.pxEdge.buffer);
    if (neighbors.nzEdge) transfers.push(neighbors.nzEdge.buffer);
    if (neighbors.pzEdge) transfers.push(neighbors.pzEdge.buffer);
    if (neighbors.nxEdgeLight) transfers.push(neighbors.nxEdgeLight.buffer);
    if (neighbors.pxEdgeLight) transfers.push(neighbors.pxEdgeLight.buffer);
    if (neighbors.nzEdgeLight) transfers.push(neighbors.nzEdgeLight.buffer);
    if (neighbors.pzEdgeLight) transfers.push(neighbors.pzEdgeLight.buffer);
    if (neighbors.nxEdgeRgbLight) transfers.push(neighbors.nxEdgeRgbLight.buffer);
    if (neighbors.pxEdgeRgbLight) transfers.push(neighbors.pxEdgeRgbLight.buffer);
    if (neighbors.nzEdgeRgbLight) transfers.push(neighbors.nzEdgeRgbLight.buffer);
    if (neighbors.pzEdgeRgbLight) transfers.push(neighbors.pzEdgeRgbLight.buffer);
    if (neighbors.nxEdgeBiomes) transfers.push(neighbors.nxEdgeBiomes.buffer);
    if (neighbors.pxEdgeBiomes) transfers.push(neighbors.pxEdgeBiomes.buffer);
    if (neighbors.nzEdgeBiomes) transfers.push(neighbors.nzEdgeBiomes.buffer);
    if (neighbors.pzEdgeBiomes) transfers.push(neighbors.pzEdgeBiomes.buffer);

    const req: ChunkWorkerRequest = {
      type: 'meshSections',
      requestId,
      cx: chunk.chunkX,
      cz: chunk.chunkZ,
      meshVersion: chunk.meshVersion,
      sectionMask,
      dimension: this.currentDimension,
      smoothLighting: this.smoothLighting,
      computeLight: chunk.isLightDirty,
      data: dataCopy,
      light: lightCopy,
      rgbLight: rgbLightCopy,
      biomes: biomesCopy,
      neighbors,
      relightYRange: pendingLocal ? { minY: pendingLocal.minY, maxY: pendingLocal.maxY } : undefined,
      localRelight: pendingLocal
    };

    worker.postMessage(req, transfers);
    return true;
  }

  public pruneChunksOutsideRenderDistance(centerX?: number, centerZ?: number) {
    const r = this.renderDistance;
    const centerCX =
      typeof centerX === 'number' && Number.isFinite(centerX)
        ? Math.floor(centerX / TerrainGenerator.CHUNK_WIDTH)
        : this.lastScanCX;
    const centerCZ =
      typeof centerZ === 'number' && Number.isFinite(centerZ)
        ? Math.floor(centerZ / TerrainGenerator.CHUNK_DEPTH)
        : this.lastScanCZ;
    if (!Number.isFinite(centerCX) || !Number.isFinite(centerCZ)) return;

    const unloadDistSq = r * r + 1;
    for (const [key, chunk] of this.chunks.entries()) {
      const dx = chunk.chunkX - centerCX;
      const dz = chunk.chunkZ - centerCZ;
      if (dx * dx + dz * dz > unloadDistSq) {
        chunk.removeAllMeshesFromScene(this.scene);
        chunk.dispose();
        this.chunks.delete(key);
        this.queuedKeys.delete(key);
        this.priorityQueuedKeys.delete(key);
        this.queuedGenKeys.delete(key);
        this.fluidSimulator.pruneChunk(chunk.chunkX, chunk.chunkZ);
      }
    }

    if (this.generationQueue.length > 0) {
      this.generationQueue = this.generationQueue.filter((item) => {
        const dx = item.cx - centerCX;
        const dz = item.cz - centerCZ;
        if (dx * dx + dz * dz > r * r + 1) {
          this.queuedGenKeys.delete(this.getChunkKey(item.cx, item.cz));
          return false;
        }
        return true;
      });
    }

    this.pruneAndCancelStaleWork(centerCX, centerCZ, unloadDistSq);
    this.chunkScanTimer = 0;
  }

  public updateAroundPlayer(
    playerX: number,
    playerZ: number,
    dt: number = 0.016,
    tickFluids: boolean = true,
    lookDirX?: number,
    lookDirZ?: number
  ) {
    this.update(dt);
    if (tickFluids) {
      this.fluidSimulator.update(dt);
    }

    if (
      typeof lookDirX === 'number' &&
      typeof lookDirZ === 'number' &&
      Number.isFinite(lookDirX) &&
      Number.isFinite(lookDirZ)
    ) {
      this.lookDirX = lookDirX;
      this.lookDirZ = lookDirZ;
    } else if (Number.isFinite(this.lastPlayerX) && Number.isFinite(this.lastPlayerZ)) {
      const moveX = playerX - this.lastPlayerX;
      const moveZ = playerZ - this.lastPlayerZ;
      if (moveX * moveX + moveZ * moveZ > 0.04) {
        this.lookDirX = moveX;
        this.lookDirZ = moveZ;
      }
    }
    this.lastPlayerX = playerX;
    this.lastPlayerZ = playerZ;

    const centerCX = Math.floor(playerX / TerrainGenerator.CHUNK_WIDTH);
    const centerCZ = Math.floor(playerZ / TerrainGenerator.CHUNK_DEPTH);
    const r = this.renderDistance;

    this.chunkScanTimer -= dt;

    if (centerCX !== this.lastScanCX || centerCZ !== this.lastScanCZ || this.chunkScanTimer <= 0) {
      this.lastScanCX = centerCX;
      this.lastScanCZ = centerCZ;
      this.chunkScanTimer = 0.20;

      for (let dx = -r; dx <= r; dx++) {
        for (let dz = -r; dz <= r; dz++) {
          if (dx * dx + dz * dz > r * r + 1) continue;
          const cx = centerCX + dx;
          const cz = centerCZ + dz;
          const key = this.getChunkKey(cx, cz);

          if (!this.chunks.has(key)) {
            if (!this.queuedGenKeys.has(key) && !this.pendingGenKeys.has(key)) {
              this.queuedGenKeys.add(key);
              this.generationQueue.push({ cx, cz });
            }
          } else {
            const chunk = this.chunks.get(key)!;
            if (chunk.isDirty && !chunk.isMeshing) {
              this.enqueueChunkMesh(chunk);
            }
          }
        }
      }

      const lookX = this.lookDirX;
      const lookZ = this.lookDirZ;
      if (this.generationQueue.length > 1) {
        this.generationQueue.sort((a, b) =>
          computeChunkPriorityScore(a.cx, a.cz, centerCX, centerCZ, lookX, lookZ) -
          computeChunkPriorityScore(b.cx, b.cz, centerCX, centerCZ, lookX, lookZ)
        );
      }

      const unloadDistSq = (r + 2.5) * (r + 2.5);
      for (const [key, chunk] of this.chunks.entries()) {
        const dx = chunk.chunkX - centerCX;
        const dz = chunk.chunkZ - centerCZ;
        if (dx * dx + dz * dz > unloadDistSq) {
          chunk.removeAllMeshesFromScene(this.scene);
          chunk.dispose();
          this.chunks.delete(key);
          this.queuedKeys.delete(key);
          this.priorityQueuedKeys.delete(key);
          this.queuedGenKeys.delete(key);
          this.fluidSimulator.pruneChunk(chunk.chunkX, chunk.chunkZ);
        }
      }

      this.pruneAndCancelStaleWork(centerCX, centerCZ, unloadDistSq);

      if (this.meshQueue.length > 1) {
        this.meshQueue.sort((a, b) =>
          computeChunkPriorityScore(a.chunkX, a.chunkZ, centerCX, centerCZ, lookX, lookZ) -
          computeChunkPriorityScore(b.chunkX, b.chunkZ, centerCX, centerCZ, lookX, lookZ)
        );
      }
    }

    const useWorkers = this.workers.length > 0;
    if (useWorkers) {
      const workerCount = this.workers.length;
      const maxPriorityDispatch = Math.max(4, workerCount * 2);
      const maxPriorityInFlight = Math.max(6, workerCount * 4);
      const maxGenDispatch = Math.max(4, workerCount * 2);
      const maxGenInFlight = Math.max(4, workerCount * 3);
      const maxMeshDispatch = Math.max(4, workerCount * 2);
      const maxMeshInFlight = Math.max(4, workerCount * 3);

      // 1. Always dispatch player/TNT/fluid priority dirty sections first
      let priorityDispatched = 0;
      while (
        this.priorityMeshQueue.length > 0 &&
        priorityDispatched < maxPriorityDispatch &&
        this.pendingMeshRequests.size < maxPriorityInFlight
      ) {
        const chunk = this.priorityMeshQueue.shift();
        if (!chunk) break;
        const key = this.getChunkKey(chunk.chunkX, chunk.chunkZ);
        this.priorityQueuedKeys.delete(key);
        if (chunk.isDirty && !chunk.isMeshing && this.chunks.has(key)) {
          if (this.dispatchChunkMeshWorker(chunk, true)) {
            priorityDispatched++;
          }
        }
      }

      // 2. Async Web Worker streaming pipeline scaled by worker pool size
      let genDispatched = 0;
      while (
        this.generationQueue.length > 0 &&
        genDispatched < maxGenDispatch &&
        this.pendingGenRequests.size < maxGenInFlight
      ) {
        const next = this.generationQueue.shift();
        if (!next) break;
        const key = this.getChunkKey(next.cx, next.cz);
        this.queuedGenKeys.delete(key);
        const dx = next.cx - centerCX;
        const dz = next.cz - centerCZ;
        if (dx * dx + dz * dz <= (r + 1.5) * (r + 1.5) && !this.chunks.has(key)) {
          if (this.dispatchChunkGenerateWorker(next.cx, next.cz)) {
            genDispatched++;
          }
        }
      }

      let meshDispatched = 0;
      while (
        this.meshQueue.length > 0 &&
        meshDispatched < maxMeshDispatch &&
        this.pendingMeshRequests.size < maxMeshInFlight
      ) {
        const chunk = this.meshQueue.shift();
        if (!chunk) break;
        const key = this.getChunkKey(chunk.chunkX, chunk.chunkZ);
        this.queuedKeys.delete(key);
        if (chunk.isDirty && !chunk.isMeshing && this.chunks.has(key)) {
          if (this.dispatchChunkMeshWorker(chunk, false)) {
            meshDispatched++;
          }
        }
      }

      // Mount ready worker meshes paced by per-frame section count & upload ms budget
      this.flushReadyMeshes(centerCX, centerCZ);
    } else {
      // Synchronous time-budgeted fallback when Workers are unavailable (e.g. Node tests)
      const frameStart = performance.now();
      const maxGenBudgetMs = 2.0;
      const maxMeshBudgetMs = 2.8;

      while (this.priorityMeshQueue.length > 0 && performance.now() - frameStart < maxMeshBudgetMs) {
        const chunk = this.priorityMeshQueue.shift();
        if (!chunk) break;
        const key = this.getChunkKey(chunk.chunkX, chunk.chunkZ);
        this.priorityQueuedKeys.delete(key);
        if (chunk.isDirty && this.chunks.has(key)) {
          this.rebuildChunkMesh(chunk);
        }
      }

      while (this.generationQueue.length > 0 && performance.now() - frameStart < maxGenBudgetMs) {
        const next = this.generationQueue.shift();
        if (!next) break;
        const key = this.getChunkKey(next.cx, next.cz);
        this.queuedGenKeys.delete(key);

        const dx = next.cx - centerCX;
        const dz = next.cz - centerCZ;
        if (dx * dx + dz * dz <= (r + 1.5) * (r + 1.5)) {
          const chunk = this.getOrCreateChunk(next.cx, next.cz);
          if (chunk.isDirty) {
            this.enqueueChunkMesh(chunk);
          }
        }
      }

      while (this.meshQueue.length > 0 && performance.now() - frameStart < maxGenBudgetMs + maxMeshBudgetMs) {
        const chunk = this.meshQueue.shift();
        if (!chunk) break;
        const key = this.getChunkKey(chunk.chunkX, chunk.chunkZ);
        this.queuedKeys.delete(key);

        if (chunk.isDirty && this.chunks.has(key)) {
          this.rebuildChunkMesh(chunk);
        }
      }
    }

    this.lastLodCenterX = playerX;
    this.lastLodCenterZ = playerZ;
    const effectiveLodDetailRadius = this.getContinuousMountedRadiusChunks(centerCX, centerCZ);
    this.lodManager.updateAroundPlayer(
      playerX,
      playerZ,
      effectiveLodDetailRadius,
      this.generator,
      this.currentDimension,
      dt,
      useWorkers ? (tx, tz) => this.dispatchLodTileWorker(tx, tz) : undefined
    );

    this.updateDynamicTorchLights(playerX, playerZ, dt);
  }

  private getContinuousMountedRadiusChunks(centerCX: number, centerCZ: number): number {
    if (this.chunks.size === 0) {
      return Math.min(this.renderDistance, 2.5);
    }
    let mountedRing = 0;
    let anyMounted = false;
    const maxR = Math.ceil(this.renderDistance);
    for (let d = 1; d <= maxR; d++) {
      const rSq = d * d + 1;
      let complete = true;
      for (let dx = -d; dx <= d && complete; dx++) {
        for (let dz = -d; dz <= d; dz++) {
          if (dx * dx + dz * dz > rSq) continue;
          const c = this.chunks.get(this.getChunkKey(centerCX + dx, centerCZ + dz));
          if (!c || !c.hasMountedMesh()) {
            complete = false;
            break;
          }
          anyMounted = true;
        }
      }
      if (!complete) break;
      mountedRing = d;
    }
    if (!anyMounted) {
      return Math.min(this.renderDistance, 2.5);
    }
    return Math.max(1.5, Math.min(this.renderDistance, mountedRing));
  }

  private dispatchLodTileWorker(tx: number, tz: number): boolean {
    if (
      this.workers.length === 0 ||
      this.pendingLodRequests.size >= Math.max(6, this.workers.length * 2) ||
      this.pendingMeshRequests.size >= Math.max(10, this.workers.length * 3)
    ) {
      return false;
    }
    const workerIndex = this.pickWorkerIndex();
    const worker = this.workers[workerIndex];
    const requestId = this.allocateRequestId();
    this.workerInFlightCounts[workerIndex]++;
    this.pendingLodRequests.set(requestId, {
      tx,
      tz,
      dimension: this.currentDimension,
      workerIndex
    });
    const req: ChunkWorkerRequest = {
      type: 'generateLodTile',
      requestId,
      tx,
      tz,
      seed: this.generator.seed,
      worldType: this.generator.worldType
    };
    worker.postMessage(req);
    return true;
  }

  private estimateReadyEntrySectionCost(entry: {
    sectionsResult?: ChunkSectionsMeshResult;
    mesh?: ChunkMeshResult;
  }): number {
    if (entry.sectionsResult) {
      let cost = 0;
      const sections = entry.sectionsResult.sections;
      for (let i = 0; i < sections.length; i++) {
        const s = sections[i];
        if (s.solid || s.cutout || s.water) cost++;
      }
      return cost;
    }
    if (entry.mesh) {
      return (entry.mesh.solid ? 1 : 0) + (entry.mesh.cutout ? 1 : 0) + (entry.mesh.water ? 1 : 0);
    }
    return 0;
  }

  public flushReadyMeshes(
    centerCX: number,
    centerCZ: number,
    optsOrMaxSections?: number | { maxSectionUploads?: number; maxUploadMs?: number; maxChunks?: number },
    maxUploadMsArg?: number
  ): UploadBudgetStats {
    const maxSectionUploads =
      typeof optsOrMaxSections === 'number'
        ? Math.max(0, optsOrMaxSections)
        : Math.max(0, optsOrMaxSections?.maxSectionUploads ?? this.maxSectionUploadsPerFrame);
    const maxUploadMs =
      typeof maxUploadMsArg === 'number'
        ? Math.max(0, maxUploadMsArg)
        : typeof optsOrMaxSections === 'object' && optsOrMaxSections?.maxUploadMs !== undefined
          ? Math.max(0, optsOrMaxSections.maxUploadMs)
          : this.maxUploadMsPerFrame;
    const maxChunks =
      typeof optsOrMaxSections === 'object' && optsOrMaxSections?.maxChunks !== undefined
        ? Math.max(0, optsOrMaxSections.maxChunks)
        : Infinity;

    if (this.readyMeshQueue.length === 0) {
      this.uploadBudgetStats.sectionUploadsLastFrame = 0;
      this.uploadBudgetStats.uploadMsLastFrame = 0;
      this.uploadBudgetStats.chunksMountedLastFrame = 0;
      this.uploadBudgetStats.readyQueueRemaining = 0;
      return this.getUploadPacingStats();
    }

    if (this.readyMeshQueue.length > 1) {
      const lookX = this.lookDirX;
      const lookZ = this.lookDirZ;
      this.readyMeshQueue.sort((a, b) => {
        if (a.priority !== b.priority) return a.priority ? -1 : 1;
        const aUnmounted = a.chunk.hasMountedMesh() ? 0 : -10000;
        const bUnmounted = b.chunk.hasMountedMesh() ? 0 : -10000;
        const distA = aUnmounted + computeChunkPriorityScore(a.chunk.chunkX, a.chunk.chunkZ, centerCX, centerCZ, lookX, lookZ);
        const distB = bUnmounted + computeChunkPriorityScore(b.chunk.chunkX, b.chunk.chunkZ, centerCX, centerCZ, lookX, lookZ);
        return distA - distB;
      });
    }

    const startMs = performance.now();
    let mounted = 0;
    let sectionUploads = 0;
    let budgetExhausted = false;

    while (this.readyMeshQueue.length > 0) {
      const peek = this.readyMeshQueue[0];
      const key = this.getChunkKey(peek.chunk.chunkX, peek.chunk.chunkZ);

      if (!this.chunks.has(key)) {
        this.readyMeshQueue.shift();
        peek.chunk.isMeshing = false;
        continue;
      }

      if (peek.chunk.meshVersion !== peek.meshVersion) {
        this.readyMeshQueue.shift();
        peek.chunk.isMeshing = false;
        peek.chunk.isDirty = true;
        if (peek.priority) {
          this.enqueuePriorityMesh(peek.chunk);
        } else {
          this.enqueueChunkMesh(peek.chunk);
        }
        continue;
      }

      const isUrgent = peek.priority || !peek.chunk.hasMountedMesh();
      const nextCost = this.estimateReadyEntrySectionCost(peek);

      // Always allow at least 1 high-priority edit or unmounted spawn chunk per frame so edits/spawn never starve.
      if (mounted > 0) {
        if (mounted >= maxChunks || sectionUploads >= maxSectionUploads) {
          budgetExhausted = true;
          break;
        }
        if (sectionUploads > 0 && nextCost > 0 && sectionUploads + nextCost > maxSectionUploads) {
          budgetExhausted = true;
          break;
        }
        if (performance.now() - startMs >= maxUploadMs) {
          budgetExhausted = true;
          break;
        }
      } else if (!isUrgent) {
        if (maxChunks <= 0 || maxSectionUploads <= 0 || maxUploadMs <= 0) {
          budgetExhausted = true;
          break;
        }
      }

      const entry = this.readyMeshQueue.shift()!;
      const chunk = entry.chunk;
      chunk.isMeshing = false;

      let uploadedForEntry = 0;
      if (entry.sectionsResult) {
        uploadedForEntry = chunk.applySectionMeshes(
          entry.sectionsResult,
          this.terrainMaterial,
          this.cutoutMaterial,
          this.waterMaterial,
          this.scene,
          entry.light,
          this.cutoutShadows,
          entry.rgbLight
        );
      } else if (entry.mesh) {
        chunk.removeAllMeshesFromScene(this.scene);
        const applied = chunk.applyMeshedBuffers(
          entry.mesh,
          this.terrainMaterial,
          this.cutoutMaterial,
          this.waterMaterial,
          entry.light,
          this.cutoutShadows,
          entry.rgbLight
        );
        chunk.addAllMeshesToScene(this.scene);
        uploadedForEntry =
          (applied.solid ? 1 : 0) +
          (applied.cutout ? 1 : 0) +
          (applied.water ? 1 : 0);
      }

      sectionUploads += uploadedForEntry;
      mounted++;
    }

    const elapsedMs = performance.now() - startMs;
    this.uploadBudgetStats.sectionUploadsLastFrame = sectionUploads;
    this.uploadBudgetStats.uploadMsLastFrame = elapsedMs;
    this.uploadBudgetStats.chunksMountedLastFrame = mounted;
    this.uploadBudgetStats.readyQueueRemaining = this.readyMeshQueue.length;
    this.uploadBudgetStats.totalSectionUploads += sectionUploads;
    this.uploadBudgetStats.totalChunksMounted += mounted;
    if (budgetExhausted && this.readyMeshQueue.length > 0) {
      this.uploadBudgetStats.budgetExhaustedCount++;
    }

    return this.getUploadPacingStats();
  }

  private dynamicTorchLights: THREE.PointLight[] = [];
  private torchLightUpdateTimer: number = 0;
  private heldLightActive: boolean = false;
  private heldLightPos = new THREE.Vector3();
  private heldLightColor: number = 0xffaa44;
  private heldLightIntensity: number = 0;
  private heldLightDistance: number = 14;

  public setHeldLight(
    active: boolean,
    x: number = 0,
    y: number = 0,
    z: number = 0,
    intensity: number = 0,
    colorHex: number = 0xffaa44,
    distance: number = 14
  ) {
    this.heldLightActive = active && intensity > 0.01;
    this.heldLightPos.set(x, y, z);
    this.heldLightIntensity = intensity;
    this.heldLightColor = colorHex;
    this.heldLightDistance = distance;
  }

  public getHeldLightIntensity(): number {
    return this.heldLightActive && this.dynamicTorchLights.length > 0 ? this.heldLightIntensity : 0;
  }

  private updateDynamicTorchLights(playerX: number, playerZ: number, dt: number) {
    this.initDynamicTorchLights();
    if (this.dynamicTorchLights.length === 0) return;

    this.torchLightUpdateTimer -= dt;
    if (this.torchLightUpdateTimer <= 0) {
      this.torchLightUpdateTimer = 0.25;

      const centerCX = Math.floor(playerX) >> 4;
      const centerCZ = Math.floor(playerZ) >> 4;
      const maxRadiusSq = 15 * 15;

      for (let k = 0; k < this.nearestTorchesScratch.length; k++) {
        this.nearestTorchesScratch[k].distSq = Infinity;
      }

      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          const chunk = this.getChunk(centerCX + dx, centerCZ + dz);
          if (!chunk || !chunk.torchPositions) continue;
          for (const pos of chunk.torchPositions) {
            const ddx = pos.x - playerX;
            const ddz = pos.z - playerZ;
            const dSq = ddx * ddx + ddz * ddz;
            if (dSq >= maxRadiusSq) continue;

            // Insert into sorted 4-slot nearestTorchesScratch (zero allocations)
            for (let s = 0; s < this.nearestTorchesScratch.length; s++) {
              if (dSq < this.nearestTorchesScratch[s].distSq) {
                for (let j = this.nearestTorchesScratch.length - 1; j > s; j--) {
                  const dst = this.nearestTorchesScratch[j];
                  const src = this.nearestTorchesScratch[j - 1];
                  dst.x = src.x;
                  dst.y = src.y;
                  dst.z = src.z;
                  dst.distSq = src.distSq;
                }
                const target = this.nearestTorchesScratch[s];
                target.x = pos.x;
                target.y = pos.y;
                target.z = pos.z;
                target.distSq = dSq;
                break;
              }
            }
          }
        }
      }
    }

    const t = this.terrainUniforms.uTime.value;
    const maxRadiusSq = 15 * 15;
    let torchOffset = 0;
    let startSlot = 0;

    if (this.heldLightActive) {
      const heldLight = this.dynamicTorchLights[0];
      heldLight.position.copy(this.heldLightPos);
      heldLight.color.setHex(this.heldLightColor);
      heldLight.distance = this.heldLightDistance;
      const heldFlicker = 0.94 + 0.06 * Math.sin(t * 10.8);
      heldLight.intensity = this.heldLightIntensity * heldFlicker;
      startSlot = 1;
      torchOffset = 0;
    }

    for (let i = startSlot; i < this.dynamicTorchLights.length; i++) {
      const light = this.dynamicTorchLights[i];
      const slot = this.nearestTorchesScratch[torchOffset++];
      if (slot && slot.distSq < maxRadiusSq) {
        light.position.set(slot.x, slot.y, slot.z);
        light.color.setHex(0xffaa44);
        light.distance = 12;
        const flicker = 0.92 + 0.08 * Math.sin(t * 9.5 + i * 2.1 + slot.x * 1.7 + slot.z * 1.3);
        const distFade = 1.0 - Math.min(0.32, Math.sqrt(slot.distSq) / 48.0);
        light.intensity = 0.98 * flicker * distFade;
      } else {
        // Keep visible = true permanently and zero intensity so WebGL never recompiles shaders
        light.intensity = 0.0;
      }
    }
  }

  public rebuildChunkMesh(chunk: Chunk) {
    const neighborData = this.gatherNeighborLightData(chunk.chunkX, chunk.chunkZ);
    const pendingLocal = chunk.isLightDirty ? this.pendingLocalRelights.get(chunk) : undefined;
    this.pendingLocalRelights.delete(chunk);
    let scratchPopulated = false;
    if (chunk.isLightDirty) {
      if (pendingLocal) {
        chunk.copyData(this.syncDataScratch);
        chunk.copyLight(this.syncLightScratch);
        chunk.copyRgbLight(this.syncRgbScratch);
        const relightRes = computeLocalRelight(
          this.syncDataScratch,
          this.syncLightScratch,
          this.syncRgbScratch,
          {
            x: pendingLocal.x,
            y: pendingLocal.y,
            z: pendingLocal.z,
            prevBlock: pendingLocal.prevBlock,
            newBlock: pendingLocal.newBlock,
            minY: pendingLocal.minY,
            maxY: pendingLocal.maxY,
            neighborData,
            hasSkyLight: this.hasSkyLight(),
            outLight: this.syncLightScratch,
            outRgbLight: this.syncRgbScratch
          }
        );
        chunk.loadLight(relightRes.light);
        if (relightRes.rgbLight) {
          chunk.loadRgbLight(relightRes.rgbLight);
        }
        chunk.isLightDirty = false;
        if (relightRes.changedSectionsMask !== 0) {
          chunk.dirtySectionsMask |= relightRes.changedSectionsMask;
          chunk.isDirty = true;
        }
        scratchPopulated = true;
      } else {
        chunk.computeLighting(neighborData, this.hasSkyLight());
      }
    }
    const mask = chunk.dirtySectionsMask || ALL_SECTIONS_MASK;
    if (!scratchPopulated) {
      chunk.copyData(this.syncDataScratch);
      chunk.copyLight(this.syncLightScratch);
      chunk.copyRgbLight(this.syncRgbScratch);
    }
    const secRes = meshChunkSections(
      chunk.chunkX,
      chunk.chunkZ,
      this.syncDataScratch,
      this.syncLightScratch,
      chunk.biomes,
      neighborData,
      { smoothLighting: this.smoothLighting, seaLevel: TerrainGenerator.SEA_LEVEL, rgbLight: this.syncRgbScratch },
      mask
    );
    chunk.applySectionMeshes(
      secRes,
      this.terrainMaterial,
      this.cutoutMaterial,
      this.waterMaterial,
      this.scene,
      undefined,
      this.cutoutShadows
    );
    this.rebuildCount++;
  }

  // Voxel Digital Differential Analyzer (DDA) raycasting
  public raycast(
    origin: THREE.Vector3,
    direction: THREE.Vector3,
    maxDistance: number = 6,
    includeFluids: boolean = false,
    outHit?: RaycastHit
  ): RaycastHit {
    let x = Math.floor(origin.x);
    let y = Math.floor(origin.y);
    let z = Math.floor(origin.z);

    const dx = direction.x;
    const dy = direction.y;
    const dz = direction.z;

    const stepX = dx >= 0 ? 1 : -1;
    const stepY = dy >= 0 ? 1 : -1;
    const stepZ = dz >= 0 ? 1 : -1;

    const deltaX = dx !== 0 ? Math.abs(1 / dx) : Infinity;
    const deltaY = dy !== 0 ? Math.abs(1 / dy) : Infinity;
    const deltaZ = dz !== 0 ? Math.abs(1 / dz) : Infinity;

    let maxX = dx >= 0 ? (Math.floor(origin.x) + 1 - origin.x) * deltaX : (origin.x - Math.floor(origin.x)) * deltaX;
    let maxY = dy >= 0 ? (Math.floor(origin.y) + 1 - origin.y) * deltaY : (origin.y - Math.floor(origin.y)) * deltaY;
    let maxZ = dz >= 0 ? (Math.floor(origin.z) + 1 - origin.z) * deltaZ : (origin.z - Math.floor(origin.z)) * deltaZ;

    let nx = 0;
    let ny = 0;
    let nz = 0;
    let dist = 0;

    while (dist < maxDistance) {
      if (maxX < maxY) {
        if (maxX < maxZ) {
          x += stepX;
          dist = maxX;
          maxX += deltaX;
          nx = -stepX; ny = 0; nz = 0;
        } else {
          z += stepZ;
          dist = maxZ;
          maxZ += deltaZ;
          nx = 0; ny = 0; nz = -stepZ;
        }
      } else {
        if (maxY < maxZ) {
          y += stepY;
          dist = maxY;
          maxY += deltaY;
          nx = 0; ny = -stepY; nz = 0;
        } else {
          z += stepZ;
          dist = maxZ;
          maxZ += deltaZ;
          nx = 0; ny = 0; nz = -stepZ;
        }
      }

      if (dist > maxDistance) break;

      const block = this.getBlock(x, y, z);
      if (block !== Block.AIR && (includeFluids || (block !== Block.WATER && block !== Block.LAVA))) {
        if (outHit) {
          outHit.hit = true;
          outHit.block = block;
          outHit.pos.set(x, y, z);
          outHit.normal.set(nx, ny, nz);
          outHit.distance = dist;
          return outHit;
        }
        return {
          hit: true,
          block,
          pos: new THREE.Vector3(x, y, z),
          normal: new THREE.Vector3(nx, ny, nz),
          distance: dist
        };
      }
    }

    if (outHit) {
      outHit.hit = false;
      outHit.block = Block.AIR;
      outHit.distance = 0;
      return outHit;
    }
    return this.raycastNoHit;
  }

  public getSafeSpawnHeight(worldX: number, worldZ: number): number {
    const fx = Math.floor(worldX);
    const fz = Math.floor(worldZ);
    const cx = fx >> 4;
    const cz = fz >> 4;
    this.getOrCreateChunk(cx, cz);

    for (let y = TerrainGenerator.CHUNK_HEIGHT - 1; y >= 1; y--) {
      const block = this.getBlock(fx, y, fz);
      if (block !== Block.AIR && block !== Block.WATER && block !== Block.LAVA && BLOCK_DEFS[block]?.solid) {
        return y + 1;
      }
    }
    return TerrainGenerator.SEA_LEVEL + 4;
  }

  public getSafeSpawnLocation(targetX: number = 0, targetZ: number = 0): { x: number; y: number; z: number } {
    if (this.currentDimension === 'nether') {
      return { x: 7.5, y: 37, z: 7.5 };
    }
    if (this.currentDimension === 'end') {
      const endY = this.getSafeSpawnHeight(4, 4);
      return { x: 4.5, y: Math.max(48, endY), z: 4.5 };
    }

    const isOpenDrySpot = (x: number, y: number, z: number): boolean => {
      if (y <= TerrainGenerator.SEA_LEVEL + 1) return false;
      const ground = this.getBlock(x, y - 1, z);
      if (ground === Block.WATER || ground === Block.LAVA || ground === Block.AIR || !BLOCK_DEFS[ground]?.solid) {
        return false;
      }
      // Require clear breathing room at eye level so player never spawns cramped inside sugar cane or cliffs
      return (
        this.getBlock(x, y, z) === Block.AIR &&
        this.getBlock(x, y + 1, z) === Block.AIR &&
        this.getBlock(x + 1, y + 1, z) === Block.AIR &&
        this.getBlock(x - 1, y + 1, z) === Block.AIR
      );
    };

    const centerX = Math.floor(targetX);
    const centerZ = Math.floor(targetZ);

    const initialY = this.getSafeSpawnHeight(centerX, centerZ);
    if (isOpenDrySpot(centerX, initialY, centerZ) && initialY >= TerrainGenerator.SEA_LEVEL + 3) {
      return { x: centerX, y: initialY, z: centerZ };
    }

    const findSpot = (
      maxRadius: number,
      loadedOnly: boolean,
      cardinalOnly: boolean
    ): { x: number; y: number; z: number } | null => {
      for (let r = 2; r <= maxRadius; r += 2) {
        if (cardinalOnly) {
          const offsets: readonly [number, number][] = [
            [0, -r],
            [-r, 0],
            [r, 0],
            [0, r]
          ];
          for (let i = 0; i < offsets.length; i++) {
            const testX = centerX + offsets[i][0];
            const testZ = centerZ + offsets[i][1];
            if (loadedOnly && !this.getChunk(testX >> 4, testZ >> 4)) continue;
            const y = this.getSafeSpawnHeight(testX, testZ);
            if (isOpenDrySpot(testX, y, testZ)) {
              return { x: testX, y, z: testZ };
            }
          }
          continue;
        }
        for (let dx = -r; dx <= r; dx += 2) {
          for (let dz = -r; dz <= r; dz += 2) {
            if (Math.abs(dx) !== r && Math.abs(dz) !== r) continue;
            const testX = centerX + dx;
            const testZ = centerZ + dz;
            if (loadedOnly && !this.getChunk(testX >> 4, testZ >> 4)) continue;
            const y = this.getSafeSpawnHeight(testX, testZ);
            if (isOpenDrySpot(testX, y, testZ)) {
              return { x: testX, y, z: testZ };
            }
          }
        }
      }
      return null;
    };

    // Prioritize already-generated cardinal cross chunks, then other loaded chunks within radius 16, before syncing new chunks
    return (
      findSpot(16, true, true) ??
      findSpot(16, true, false) ??
      findSpot(32, false, false) ?? {
        x: centerX,
        y: Math.max(initialY, TerrainGenerator.SEA_LEVEL + 2),
        z: centerZ
      }
    );
  }

  public switchDimension(dim: WorkerDimension) {
    if (this.currentDimension === dim) return;

    for (const chunk of this.chunks.values()) {
      chunk.removeAllMeshesFromScene(this.scene);
    }

    this.pruneAndCancelStaleWork(0, 0, 0, true);
    this.meshQueue = [];
    this.priorityMeshQueue = [];
    this.readyMeshQueue = [];
    this.uploadBudgetStats.sectionUploadsLastFrame = 0;
    this.uploadBudgetStats.uploadMsLastFrame = 0;
    this.uploadBudgetStats.chunksMountedLastFrame = 0;
    this.uploadBudgetStats.readyQueueRemaining = 0;
    this.queuedKeys.clear();
    this.priorityQueuedKeys.clear();
    this.generationQueue = [];
    this.queuedGenKeys.clear();
    this.fluidSimulator.clear();
    this.lodManager.clear();
    this.invalidateChunkCache();
    this.lastScanCX = 999999;
    this.lastScanCZ = 999999;

    this.currentDimension = dim;
    this.generator.dimension = dim;
    this.chunks = this.getChunkMapForDimension(dim);

    for (const chunk of this.chunks.values()) {
      chunk.addAllMeshesToScene(this.scene);
    }

    if (dim === 'nether') {
      this.scene.background = new THREE.Color(0x350808);
      this.scene.fog = new THREE.FogExp2(0x350808, 0.022);
    } else if (dim === 'end') {
      this.scene.background = new THREE.Color(0x0b0614);
      this.scene.fog = new THREE.FogExp2(0x0b0614, 0.014);
    } else {
      this.scene.background = new THREE.Color(0x87ceeb);
      this.scene.fog = new THREE.FogExp2(0x87ceeb, 0.008);
    }
    this.onDimensionChanged?.(dim);
  }

  private recordBlockDelta(dim: WorkerDimension, bx: number, by: number, bz: number, block: Block) {
    if (by < 0 || by >= TerrainGenerator.CHUNK_HEIGHT) return;
    const cx = bx >> 4;
    const cz = bz >> 4;
    const lx = bx & 15;
    const lz = bz & 15;
    const key = this.getChunkKey(cx, cz);
    const dimDeltas = this.blockDeltas[dim];
    let chunkMap = dimDeltas.get(key);
    if (!chunkMap) {
      chunkMap = new Map();
      dimDeltas.set(key, chunkMap);
    }
    const idx = (by * TerrainGenerator.CHUNK_DEPTH + lz) * TerrainGenerator.CHUNK_WIDTH + lx;
    chunkMap.set(idx, block);
  }

  public recordFluidDeltas(edits: ReadonlyArray<BatchBlockEdit>) {
    if (!edits || edits.length === 0) return;
    for (let i = 0; i < edits.length; i++) {
      const e = edits[i];
      this.recordBlockDelta(this.currentDimension, e.x, e.y, e.z, e.block);
    }
    this.onLocalBlocksBatch?.(this.currentDimension, edits, 'fluid');
  }

  public applyChunkDeltasToChunk(dim: WorkerDimension, chunk: Chunk): number {
    const key = this.getChunkKey(chunk.chunkX, chunk.chunkZ);
    const chunkMap = this.blockDeltas[dim].get(key);
    if (!chunkMap || chunkMap.size === 0) return 0;

    let count = 0;
    for (const [idx, block] of chunkMap.entries()) {
      if (idx < 0 || idx >= CHUNK_VOLUME) continue;
      if (chunk.setBlockRawAtIndex(idx, block)) {
        const y = Math.floor(idx / (TerrainGenerator.CHUNK_WIDTH * TerrainGenerator.CHUNK_DEPTH));
        chunk.markSectionDirty(y);
        count++;
      }
    }
    if (count > 0) {
      chunk.isModified = true;
      chunk.isLightDirty = true;
      chunk.meshVersion++;
      this.pendingLocalRelights.delete(chunk);
    }
    return count;
  }

  public setBlockInDimension(
    dim: WorkerDimension,
    wx: number,
    wy: number,
    wz: number,
    block: Block,
    opts?: { deferMesh?: boolean; isRemote?: boolean }
  ): boolean {
    if (dim === this.currentDimension) {
      return this.setBlock(wx, wy, wz, block, opts);
    }
    const bx = Math.floor(wx);
    const by = Math.floor(wy);
    const bz = Math.floor(wz);
    if (by < 0 || by >= TerrainGenerator.CHUNK_HEIGHT) return false;
    this.recordBlockDelta(dim, bx, by, bz, block);
    const cx = bx >> 4;
    const cz = bz >> 4;
    const lx = bx & 15;
    const lz = bz & 15;
    const chunk = this.getChunkMapForDimension(dim).get(this.getChunkKey(cx, cz));
    if (chunk) {
      chunk.setBlock(lx, by, lz, block);
      chunk.isLightDirty = true;
      this.pendingLocalRelights.delete(chunk);
    }
    return true;
  }

  public setBlocksBatchInDimension(
    dim: WorkerDimension,
    edits: ReadonlyArray<BatchBlockEdit>,
    opts?: { syncImmediate?: boolean; isRemote?: boolean }
  ): number {
    if (!edits || edits.length === 0) return 0;
    if (dim === this.currentDimension) {
      return this.setBlocksBatch(edits, opts);
    }
    let applied = 0;
    const map = this.getChunkMapForDimension(dim);
    for (let i = 0; i < edits.length; i++) {
      const e = edits[i];
      const bx = Math.floor(e.x);
      const by = Math.floor(e.y);
      const bz = Math.floor(e.z);
      if (by < 0 || by >= TerrainGenerator.CHUNK_HEIGHT) continue;
      this.recordBlockDelta(dim, bx, by, bz, e.block);
      const cx = bx >> 4;
      const cz = bz >> 4;
      const lx = bx & 15;
      const lz = bz & 15;
      const chunk = map.get(this.getChunkKey(cx, cz));
      if (chunk) {
        chunk.setBlock(lx, by, lz, e.block);
        chunk.isLightDirty = true;
        this.pendingLocalRelights.delete(chunk);
      }
      applied++;
    }
    return applied;
  }

  public exportDeltaPairs(): { dimension: WorkerDimension; cx: number; cz: number; pairsRle: number[] }[] {
    const out: { dimension: WorkerDimension; cx: number; cz: number; pairsRle: number[] }[] = [];
    const dims: WorkerDimension[] = ['overworld', 'nether', 'end'];
    for (const dim of dims) {
      for (const [key, map] of this.blockDeltas[dim].entries()) {
        if (map.size === 0) continue;
        const comma = key.indexOf(',');
        if (comma === -1) continue;
        const cx = Number(key.slice(0, comma));
        const cz = Number(key.slice(comma + 1));
        if (!Number.isFinite(cx) || !Number.isFinite(cz)) continue;
        const sorted = Array.from(map.entries()).sort((a, b) => a[0] - b[0]);
        const pairsRle: number[] = [];
        let prev = 0;
        for (let i = 0; i < sorted.length; i++) {
          const [idx, block] = sorted[i];
          if (idx < 0 || idx >= CHUNK_VOLUME) continue;
          pairsRle.push(idx - prev, block & 0xff);
          prev = idx;
        }
        if (pairsRle.length > 0) {
          out.push({ dimension: dim, cx, cz, pairsRle });
        }
      }
    }
    return out;
  }

  public applyDeltaPairs(
    deltas: ReadonlyArray<{ dimension: WorkerDimension; cx: number; cz: number; pairsRle: ReadonlyArray<number> }>
  ): number {
    if (!deltas || deltas.length === 0) return 0;
    let totalApplied = 0;
    const dirtyActiveChunks = new Set<Chunk>();

    for (let dIdx = 0; dIdx < deltas.length; dIdx++) {
      const entry = deltas[dIdx];
      if (!entry || !entry.pairsRle || entry.pairsRle.length === 0) continue;
      const dim = entry.dimension;
      if (dim !== 'overworld' && dim !== 'nether' && dim !== 'end') continue;
      const key = this.getChunkKey(entry.cx, entry.cz);
      const dimDeltas = this.blockDeltas[dim];
      let chunkMap = dimDeltas.get(key);
      if (!chunkMap) {
        chunkMap = new Map();
        dimDeltas.set(key, chunkMap);
      }

      const loadedChunk = this.getChunkMapForDimension(dim).get(key);
      let cursor = 0;
      for (let i = 0; i + 1 < entry.pairsRle.length; i += 2) {
        const delta = Math.trunc(entry.pairsRle[i]);
        const block = (Math.trunc(entry.pairsRle[i + 1]) & 0xff) as Block;
        if (!Number.isFinite(delta) || delta < 0) continue;
        cursor += delta;
        if (cursor < 0 || cursor >= CHUNK_VOLUME) break;
        chunkMap.set(cursor, block);
        totalApplied++;

        if (loadedChunk) {
          const by = Math.floor(cursor / (TerrainGenerator.CHUNK_WIDTH * TerrainGenerator.CHUNK_DEPTH));
          const rem = cursor - by * (TerrainGenerator.CHUNK_WIDTH * TerrainGenerator.CHUNK_DEPTH);
          const lz = Math.floor(rem / TerrainGenerator.CHUNK_WIDTH);
          const lx = rem - lz * TerrainGenerator.CHUNK_WIDTH;
          loadedChunk.setBlock(lx, by, lz, block);
          dirtyActiveChunks.add(loadedChunk);
        }
      }
    }

    for (const chunk of dirtyActiveChunks) {
      chunk.isLightDirty = true;
      this.pendingLocalRelights.delete(chunk);
      if (this.chunks.get(this.getChunkKey(chunk.chunkX, chunk.chunkZ)) === chunk) {
        if (this.workers.length > 0) {
          this.enqueuePriorityMesh(chunk);
        } else {
          this.rebuildChunkMesh(chunk);
        }
      }
    }

    return totalApplied;
  }

  public getDeltaCount(): number {
    let total = 0;
    for (const dim of ['overworld', 'nether', 'end'] as WorkerDimension[]) {
      for (const map of this.blockDeltas[dim].values()) {
        total += map.size;
      }
    }
    return total;
  }

  public exportModifiedChunks(): SerializedModifiedChunk[] {
    const out: SerializedModifiedChunk[] = [];
    const collect = (dim: WorkerDimension, map: Map<string, Chunk>) => {
      for (const chunk of map.values()) {
        if (chunk.isModified) {
          out.push({
            dimension: dim,
            cx: chunk.chunkX,
            cz: chunk.chunkZ,
            data: chunk.copyData(),
            biomes: new Uint8Array(chunk.biomes)
          });
        }
      }
    };
    collect('overworld', this.overworldChunks);
    collect('nether', this.netherChunks);
    collect('end', this.endChunks);
    return out;
  }

  public importModifiedChunks(saved: SerializedModifiedChunk[]) {
    if (!Array.isArray(saved)) return;
    const prevDim = this.generator.dimension;
    for (const entry of saved) {
      if (!entry || !(entry.data instanceof Uint8Array) || entry.data.length !== CHUNK_VOLUME) continue;
      const map = this.getChunkMapForDimension(entry.dimension);
      const key = this.getChunkKey(entry.cx, entry.cz);
      const biomes = entry.biomes && entry.biomes.length === CHUNK_COLUMN_AREA
        ? new Uint8Array(entry.biomes)
        : this.generator.generateChunkBiomes(entry.cx, entry.cz);
      const chunk = new Chunk(entry.cx, entry.cz, new Uint8Array(entry.data), biomes);
      chunk.isModified = true;
      chunk.markAllSectionsDirty();
      chunk.isLightDirty = true;
      map.set(key, chunk);

      // Capture sparse diff vs procedural terrain so hosted saves sync cleanly to late-joining guests
      this.generator.dimension = entry.dimension;
      const baseData = this.generator.generateChunkData(entry.cx, entry.cz);
      let chunkDeltas = this.blockDeltas[entry.dimension].get(key);
      for (let idx = 0; idx < CHUNK_VOLUME; idx++) {
        if (entry.data[idx] !== baseData[idx]) {
          if (!chunkDeltas) {
            chunkDeltas = new Map();
            this.blockDeltas[entry.dimension].set(key, chunkDeltas);
          }
          chunkDeltas.set(idx, entry.data[idx] as Block);
        }
      }

      if (entry.dimension === this.currentDimension) {
        this.enqueueChunkMesh(chunk);
      }
    }
    this.generator.dimension = prevDim;
  }

  public dispose() {
    this.cancelExternalRequests();
    for (const worker of this.workers) {
      worker.terminate();
    }
    this.workers = [];
    this.workerInFlightCounts = [];
    this.pendingGenRequests.clear();
    this.pendingMeshRequests.clear();
    this.pendingLodRequests.clear();
    this.pendingGenKeys.clear();
    this.priorityMeshQueue = [];
    this.priorityQueuedKeys.clear();
    this.readyMeshQueue = [];
    this.uploadBudgetStats.sectionUploadsLastFrame = 0;
    this.uploadBudgetStats.uploadMsLastFrame = 0;
    this.uploadBudgetStats.chunksMountedLastFrame = 0;
    this.uploadBudgetStats.readyQueueRemaining = 0;
    this.blockDeltas.overworld.clear();
    this.blockDeltas.nether.clear();
    this.blockDeltas.end.clear();
    this.onLocalBlockEdit = null;
    this.onLocalBlocksBatch = null;
    this.invalidateChunkCache();
    this.fluidSimulator.clear();
    this.lodManager.dispose();

    for (const light of this.dynamicTorchLights) {
      this.scene.remove(light);
      light.dispose();
    }
    this.dynamicTorchLights = [];

    const disposeMap = (map: Map<string, Chunk>) => {
      for (const chunk of map.values()) {
        chunk.removeAllMeshesFromScene(this.scene);
        chunk.dispose();
      }
      map.clear();
    };

    disposeMap(this.overworldChunks);
    disposeMap(this.netherChunks);
    disposeMap(this.endChunks);

    this.terrainMaterial.dispose();
    this.cutoutMaterial.dispose();
    this.cutoutDepthMaterial.dispose();
    this.waterMaterial.dispose();
    this.entityLightGridTex.dispose();
    this.fallbackBlackTex.dispose();
    if (SHARED_ENTITY_UNIFORMS.uEntityLightGrid.value === this.entityLightGridTex) {
      SHARED_ENTITY_UNIFORMS.uEntityLightGrid.value = null;
    }
  }
}
