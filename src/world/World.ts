import * as THREE from 'three';
import { Block, BLOCK_DEFS, TextureIndex } from './BlockTypes';
import { Chunk, CHUNK_VOLUME, CHUNK_COLUMN_AREA } from './Chunk';
import { TerrainGenerator } from './TerrainGenerator';
import { TextureAtlas } from '../textures/TextureAtlas';
import { FluidSimulator } from './FluidSimulator';
import {
  NeighborMeshData,
  ChunkMeshResult,
  ChunkSectionsMeshResult,
  SECTIONS_PER_CHUNK,
  extractNeighborBoundarySlabs,
  meshChunkSections
} from './ChunkMesher';
import {
  ChunkWorkerRequest,
  ChunkWorkerResponse,
  WorkerDimension
} from './ChunkWorker';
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

export interface WorldPerfStats {
  loadedChunks: number;
  activeSections: number;
  lodTiles: number;
  genQueue: number;
  meshQueue: number;
  priorityQueue: number;
  pendingWorkers: number;
}

const SHARED_ENTITY_UNIFORMS = {
  uSunDirection: { value: new THREE.Vector3(0.4, 0.8, 0.4) },
  uSunColor: { value: new THREE.Color(0xffffff) },
  uSkyColor: { value: new THREE.Color(0x87ceeb) },
  uZenithColor: { value: new THREE.Color(0x4a90d9) },
  uHorizonColor: { value: new THREE.Color(0xc5e3f6) },
  uSunIntensity: { value: 1.0 },
  uFogRange: { value: 96.0 },
  uMistStrength: { value: 0.35 },
  uRainIntensity: { value: 0.0 },
  uSeaLevel: { value: 48.0 },
  uUnderwater: { value: 0.0 },
  uDetailLevel: { value: 1.0 },
  uShadowCoolness: { value: 0.4 },
  uEntityLightGrid: { value: null as THREE.Texture | null },
  uEntityGridOrigin: { value: new THREE.Vector3(0, 48, 0) }
};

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
  private workerRoundRobin: number = 0;
  private nextRequestId: number = 1;
  private pendingGenRequests: Map<number, { dimension: WorkerDimension; cx: number; cz: number }> = new Map();
  private pendingMeshRequests: Map<number, { dimension: WorkerDimension; cx: number; cz: number; meshVersion: number; priority: boolean }> = new Map();
  private pendingLodRequests: Map<number, { tx: number; tz: number; dimension: WorkerDimension }> = new Map();
  private lastLodCenterX: number = 0;
  private lastLodCenterZ: number = 0;
  private readyMeshQueue: { chunk: Chunk; mesh?: ChunkMeshResult; sectionsResult?: ChunkSectionsMeshResult; light: Uint8Array; rgbLight?: Uint16Array; meshVersion: number; priority: boolean }[] = [];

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

  public waterUniforms: {
    uTime: { value: number };
    uShallowColor: { value: THREE.Color };
    uDeepColor: { value: THREE.Color };
    uFresnelColor: { value: THREE.Color };
    uCausticsIntensity: { value: number };
    uSunDirection: { value: THREE.Vector3 };
    uSunColor: { value: THREE.Color };
    uSkyColor: { value: THREE.Color };
    uZenithColor: { value: THREE.Color };
    uHorizonColor: { value: THREE.Color };
    uFogRange: { value: number };
    uMistStrength: { value: number };
    uRainIntensity: { value: number };
    uWetness: { value: number };
    uDetailLevel: { value: number };
    uSeaLevel: { value: number };
    uWaterShimmer: { value: number };
    uUnderwater: { value: number };
    uWaterClarity: { value: number };
    uRealisticClouds: { value: number };
    uCloudOffset: { value: THREE.Vector2 };
    uOpaqueColorMap: { value: THREE.Texture };
    uOpaqueDepthMap: { value: THREE.Texture };
    uHasOpaqueSnapshot: { value: number };
    uSsrEnabled: { value: number };
    uSsrSteps: { value: number };
    uResolution: { value: THREE.Vector2 };
    uCameraNear: { value: number };
    uCameraFar: { value: number };
    uProjMatrix: { value: THREE.Matrix4 };
    uInvProjMatrix: { value: THREE.Matrix4 };
  };

  public terrainUniforms: {
    uTime: { value: number };
    uCausticsIntensity: { value: number };
    uSunDirection: { value: THREE.Vector3 };
    uSunColor: { value: THREE.Color };
    uSkyColor: { value: THREE.Color };
    uZenithColor: { value: THREE.Color };
    uHorizonColor: { value: THREE.Color };
    uSunIntensity: { value: number };
    uFogRange: { value: number };
    uMistStrength: { value: number };
    uRainIntensity: { value: number };
    uWetness: { value: number };
    uCloudOffset: { value: THREE.Vector2 };
    uWindStrength: { value: number };
    uDetailLevel: { value: number };
    uSeaLevel: { value: number };
    uUnderwater: { value: number };
    uParallaxStrength: { value: number };
    uSkyIblStrength: { value: number };
    uSssStrength: { value: number };
    uShadowCoolness: { value: number };
    uWaterTileRect: { value: THREE.Vector4 };
    uLavaTileRect: { value: THREE.Vector4 };
    uPortalTileRect: { value: THREE.Vector4 };
    uEndPortalTileRect: { value: THREE.Vector4 };
    uPuddleSsrMap: { value: THREE.Texture };
    uHasPuddleSsr: { value: number };
    uPrevViewProjMatrix: { value: THREE.Matrix4 };
    uSsrEnabled: { value: number };
    uSsrSteps: { value: number };
    uFarShadowMap: { value: THREE.Texture };
    uFarShadowMatrix: { value: THREE.Matrix4 };
    uCsmEnabled: { value: number };
    uEntityLightGrid: { value: THREE.Texture };
    uEntityGridOrigin: { value: THREE.Vector3 };
  };

  constructor(
    scene: THREE.Scene,
    atlas: TextureAtlas,
    seed: number = 2026,
    worldType: 'default' | 'flat' | 'amplified' = 'default'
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
      depthWrite: false
    });

    this.setupWaterMaterialShader();
    this.setupTerrainMaterialShader(this.terrainMaterial, 'terrain');
    this.setupTerrainMaterialShader(this.cutoutMaterial, 'cutout');
    this.setupCutoutDepthShader(this.cutoutDepthMaterial);
    (this.cutoutMaterial as THREE.Material & { customDepthMaterial?: THREE.Material }).customDepthMaterial = this.cutoutDepthMaterial;

    this.initDynamicTorchLights();
    this.initWorkerPool();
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

  private initWorkerPool() {
    if (typeof Worker === 'undefined') return;
    try {
      const concurrency = typeof navigator !== 'undefined' && navigator.hardwareConcurrency
        ? navigator.hardwareConcurrency
        : 2;
      const count = Math.max(1, Math.min(3, concurrency));
      for (let i = 0; i < count; i++) {
        const w = new Worker(new URL('./ChunkWorker.ts', import.meta.url), { type: 'module' });
        w.onmessage = (event: MessageEvent<ChunkWorkerResponse>) => this.handleWorkerMessage(event.data);
        w.onerror = () => {
          // Graceful fallback: pending requests clear so sync path can recover if needed
        };
        this.workers.push(w);
      }
    } catch {
      this.workers = [];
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
        const rowBase = y * D * W;
        for (let z = 0; z < D; z++) {
          const cIdx = rowBase + z * W + chunkEdgeX;
          const nIdx = rowBase + z * W + nbEdgeX;
          if ((chunk.light[cIdx] & 0xf) > 1 || (nb.light[nIdx] & 0xf) > 1) return true;
          const cb = chunk.data[cIdx];
          const nbb = nb.data[nIdx];
          if ((cb !== Block.AIR && (BLOCK_DEFS[cb]?.luminance ?? 0) > 0) ||
              (nbb !== Block.AIR && (BLOCK_DEFS[nbb]?.luminance ?? 0) > 0)) {
            return true;
          }
        }
      }
    } else {
      for (let y = 0; y < H; y++) {
        const chunkRow = (y * D + chunkEdgeZ) * W;
        const nbRow = (y * D + nbEdgeZ) * W;
        for (let x = 0; x < W; x++) {
          const cIdx = chunkRow + x;
          const nIdx = nbRow + x;
          if ((chunk.light[cIdx] & 0xf) > 1 || (nb.light[nIdx] & 0xf) > 1) return true;
          const cb = chunk.data[cIdx];
          const nbb = nb.data[nIdx];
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
    if (msg.type === 'generated') {
      const meta = this.pendingGenRequests.get(msg.requestId);
      this.pendingGenRequests.delete(msg.requestId);
      if (!meta) return;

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
      if (meta.dimension === this.currentDimension && this.currentDimension === 'overworld') {
        this.lodManager.applyTileBuffers(msg.buffers);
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
    this.waterMaterial.customProgramCacheKey = () => 'voxel_water_v9';
    this.waterMaterial.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = this.waterUniforms.uTime;
      shader.uniforms.uShallowColor = this.waterUniforms.uShallowColor;
      shader.uniforms.uDeepColor = this.waterUniforms.uDeepColor;
      shader.uniforms.uFresnelColor = this.waterUniforms.uFresnelColor;
      shader.uniforms.uCausticsIntensity = this.waterUniforms.uCausticsIntensity;
      shader.uniforms.uSunDirection = this.waterUniforms.uSunDirection;
      shader.uniforms.uSunColor = this.waterUniforms.uSunColor;
      shader.uniforms.uSkyColor = this.waterUniforms.uSkyColor;
      shader.uniforms.uZenithColor = this.waterUniforms.uZenithColor;
      shader.uniforms.uHorizonColor = this.waterUniforms.uHorizonColor;
      shader.uniforms.uFogRange = this.waterUniforms.uFogRange;
      shader.uniforms.uMistStrength = this.waterUniforms.uMistStrength;
      shader.uniforms.uRainIntensity = this.waterUniforms.uRainIntensity;
      shader.uniforms.uWetness = this.waterUniforms.uWetness;
      shader.uniforms.uDetailLevel = this.waterUniforms.uDetailLevel;
      shader.uniforms.uSeaLevel = this.waterUniforms.uSeaLevel;
      shader.uniforms.uWaterShimmer = this.waterUniforms.uWaterShimmer;
      shader.uniforms.uUnderwater = this.waterUniforms.uUnderwater;
      shader.uniforms.uWaterClarity = this.waterUniforms.uWaterClarity;
      shader.uniforms.uRealisticClouds = this.waterUniforms.uRealisticClouds;
      shader.uniforms.uCloudOffset = this.waterUniforms.uCloudOffset;
      shader.uniforms.uWaterTileRect = this.terrainUniforms.uWaterTileRect;
      shader.uniforms.uPortalTileRect = this.terrainUniforms.uPortalTileRect;
      shader.uniforms.uOpaqueColorMap = this.waterUniforms.uOpaqueColorMap;
      shader.uniforms.uOpaqueDepthMap = this.waterUniforms.uOpaqueDepthMap;
      shader.uniforms.uHasOpaqueSnapshot = this.waterUniforms.uHasOpaqueSnapshot;
      shader.uniforms.uSsrEnabled = this.waterUniforms.uSsrEnabled;
      shader.uniforms.uSsrSteps = this.waterUniforms.uSsrSteps;
      shader.uniforms.uResolution = this.waterUniforms.uResolution;
      shader.uniforms.uCameraNear = this.waterUniforms.uCameraNear;
      shader.uniforms.uCameraFar = this.waterUniforms.uCameraFar;
      shader.uniforms.uProjMatrix = this.waterUniforms.uProjMatrix;
      shader.uniforms.uInvProjMatrix = this.waterUniforms.uInvProjMatrix;

      shader.vertexShader = `
        attribute vec2 aLight;
        attribute vec3 aBlockColor;
        attribute float aWaterDepth;
        uniform float uTime;
        uniform float uSeaLevel;
        varying vec3 vCustomWorldPosition;
        varying vec3 vCustomWorldNormal;
        varying vec3 vCustomViewPos;
        varying vec2 vVoxelLight;
        varying vec3 vBlockColor;
        varying float vWaterDepth;
        ${shader.vertexShader}
      `
        .replace(
          '#include <begin_vertex>',
          `
          #include <begin_vertex>
          vVoxelLight = aLight;
          vBlockColor = aBlockColor;
          vWaterDepth = aWaterDepth;
          // Analytic 3-harmonic surface wave displacement on horizontal water tops (tapered near shorelines)
          if (normal.y > 0.5 && aWaterDepth > 0.001) {
            float depthTaper = smoothstep(0.06, 0.28, aWaterDepth);
            float wave1 = sin(position.x * 1.35 + uTime * 2.1) * cos(position.z * 1.25 + uTime * 1.7);
            float wave2 = sin((position.x * 0.85 - position.z * 1.15) * 2.1 - uTime * 2.7);
            float wave3 = sin((position.x * 0.6 + position.z * 0.8) * 3.4 + uTime * 3.3);
            transformed.y += (wave1 * 0.016 + wave2 * 0.008 + wave3 * 0.004) * depthTaper;
          }
          `
        )
        .replace(
          '#include <project_vertex>',
          `
          #include <project_vertex>
          vCustomViewPos = mvPosition.xyz;
          vCustomWorldPosition = (modelMatrix * vec4(transformed, 1.0)).xyz;
          vCustomWorldNormal = normalize(mat3(modelMatrix) * normal);
          `
        );

      shader.fragmentShader = `
        uniform float uTime;
        uniform vec3 uShallowColor;
        uniform vec3 uDeepColor;
        uniform vec3 uFresnelColor;
        uniform float uCausticsIntensity;
        uniform vec3 uSunDirection;
        uniform vec3 uSunColor;
        uniform vec3 uSkyColor;
        uniform vec3 uZenithColor;
        uniform vec3 uHorizonColor;
        uniform float uFogRange;
        uniform float uMistStrength;
        uniform float uRainIntensity;
        uniform float uWetness;
        uniform float uDetailLevel;
        uniform float uSeaLevel;
        uniform float uWaterShimmer;
        uniform float uUnderwater;
        uniform float uWaterClarity;
        uniform float uRealisticClouds;
        uniform vec2 uCloudOffset;
        uniform vec4 uWaterTileRect;
        uniform vec4 uPortalTileRect;
        uniform sampler2D uOpaqueColorMap;
        uniform sampler2D uOpaqueDepthMap;
        uniform float uHasOpaqueSnapshot;
        uniform float uSsrEnabled;
        uniform float uSsrSteps;
        uniform vec2 uResolution;
        uniform float uCameraNear;
        uniform float uCameraFar;
        uniform mat4 uProjMatrix;
        uniform mat4 uInvProjMatrix;
        varying vec3 vCustomWorldPosition;
        varying vec3 vCustomWorldNormal;
        varying vec3 vCustomViewPos;
        varying vec2 vVoxelLight;
        varying vec3 vBlockColor;
        varying float vWaterDepth;

        vec2 waterHash22(vec2 p) {
          vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
          p3 += dot(p3, p3.yzx + 33.33);
          return fract((p3.xx + p3.yz) * p3.zy);
        }

        float waterNoise2(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          float a = waterHash22(i).x;
          float b = waterHash22(i + vec2(1.0, 0.0)).x;
          float c = waterHash22(i + vec2(0.0, 1.0)).x;
          float d = waterHash22(i + vec2(1.0, 1.0)).x;
          return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
        }

        float waterVoronoi(vec2 x, float t) {
          x += vec2(sin(x.y * 1.9 + t * 0.85), cos(x.x * 1.7 - t * 0.75)) * 0.28;
          vec2 n = floor(x);
          vec2 f = fract(x);
          float md1 = 8.0;
          float md2 = 8.0;
          for (int j = -1; j <= 1; j++) {
            for (int i = -1; i <= 1; i++) {
              vec2 g = vec2(float(i), float(j));
              vec2 o = waterHash22(n + g);
              o = 0.5 + 0.42 * sin(t + 6.2831 * o);
              vec2 r = g + o - f;
              float d = dot(r, r);
              if (d < md1) {
                md2 = md1;
                md1 = d;
              } else if (d < md2) {
                md2 = d;
              }
            }
          }
          float edge = sqrt(md2) - sqrt(md1);
          return pow(clamp(1.0 - edge / 0.28, 0.0, 1.0), 2.8) * 0.85;
        }

        float waterRainRipples(vec2 wp, float t, float rainAmt) {
          if (rainAmt < 0.03) return 0.0;
          vec2 p = wp * 1.45;
          vec2 cell = floor(p);
          vec2 f = fract(p);
          float rnd = waterHash22(cell).x;
          float cycle = fract(t * (1.25 + rnd * 0.45) + rnd * 6.28);
          vec2 center = 0.25 + 0.5 * waterHash22(cell + vec2(3.1, 7.7));
          float dist = length(f - center);
          float radius = cycle * 0.50;
          float ring = exp(-pow((dist - radius) * 26.0, 2.0)) * (1.0 - cycle);
          return ring * sin((dist - radius) * 52.0) * rainAmt;
        }

        float linearizeDepthW(float d) {
          float z = d * 2.0 - 1.0;
          return (2.0 * uCameraNear * uCameraFar) / max(0.0001, (uCameraFar + uCameraNear - z * (uCameraFar - uCameraNear)));
        }

        float waterIgn(vec2 p) {
          return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
        }

        vec4 sampleSsr(vec3 viewPos, vec3 viewReflDir, int maxSteps) {
          if (uHasOpaqueSnapshot < 0.5 || uSsrEnabled < 0.5 || maxSteps <= 0) return vec4(0.0);
          float facingFade = clamp(1.0 - smoothstep(0.15, 0.72, viewReflDir.z), 0.0, 1.0);
          if (facingFade <= 0.01) return vec4(0.0);

          float invSteps = 1.0 / float(maxSteps);
          float dither = waterIgn(gl_FragCoord.xy);
          vec3 rayDir = normalize(viewReflDir);
          vec3 prevP = viewPos;
          float viewZ0 = max(0.05, -viewPos.z);

          for (int i = 0; i < 16; i++) {
            if (i >= maxSteps) break;
            float t = clamp((float(i) + 0.40 + dither * 0.18) * invSteps, 0.02, 1.0);
            float rayDist = t * t * 15.0;
            vec3 currP = viewPos + rayDir * rayDist;

            vec4 clip = uProjMatrix * vec4(currP, 1.0);
            if (clip.w <= 0.05) break;
            vec2 uv = (clip.xy / clip.w) * 0.5 + 0.5;
            if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) break;

            float rawDepth = texture2D(uOpaqueDepthMap, uv).r;
            if (rawDepth < 0.9995) {
              float sceneLinearZ = linearizeDepthW(rawDepth);
              float rayLinearZ = -currP.z;
              float stepThickness = clamp(0.24 + rayLinearZ * 0.035, 0.24, 1.35);
              float diff = rayLinearZ - sceneLinearZ;
              if (sceneLinearZ > viewZ0 + 0.05 && diff > 0.02 && diff < stepThickness) {
                vec3 lo = prevP;
                vec3 hi = currP;
                vec2 hitUv = uv;
                for (int b = 0; b < 3; b++) {
                  vec3 mid = 0.5 * (lo + hi);
                  vec4 mClip = uProjMatrix * vec4(mid, 1.0);
                  vec2 mUv = (mClip.xy / max(mClip.w, 0.001)) * 0.5 + 0.5;
                  float mSceneZ = linearizeDepthW(texture2D(uOpaqueDepthMap, clamp(mUv, vec2(0.0), vec2(1.0))).r);
                  if (-mid.z > mSceneZ) {
                    hi = mid;
                    hitUv = mUv;
                  } else {
                    lo = mid;
                  }
                }
                if (hitUv.x < 0.0 || hitUv.x > 1.0 || hitUv.y < 0.0 || hitUv.y > 1.0) break;
                vec2 edge = min(hitUv, 1.0 - hitUv);
                float edgeFade = smoothstep(0.0, 0.10, min(edge.x, edge.y));
                float distFade = 1.0 - smoothstep(0.60, 1.0, t);
                vec3 hitCol = texture2D(uOpaqueColorMap, hitUv).rgb;
                return vec4(hitCol, edgeFade * distFade * facingFade);
              }
            }
            prevP = currP;
          }
          return vec4(0.0);
        }
        ${shader.fragmentShader}
      `
        .replace(
          '#include <map_fragment>',
          `
          bool isPortalSurfaceFrag = false;
          #ifdef USE_MAP
            vec2 sampleUv = vMapUv;
            // Animate Water tile UVs smoothly on GPU without CPU uploads
            bool isWaterTile =
              sampleUv.x >= uWaterTileRect.x - 0.0005 && sampleUv.x <= uWaterTileRect.x + uWaterTileRect.z + 0.0005 &&
              sampleUv.y >= uWaterTileRect.y - 0.0005 && sampleUv.y <= uWaterTileRect.y + uWaterTileRect.w + 0.0005;
            if (isWaterTile && uWaterTileRect.z > 0.001) {
              vec2 local = (sampleUv - uWaterTileRect.xy) / uWaterTileRect.zw;
              local = fract(local + vec2(uTime * 0.14, uTime * 0.09 + sin(local.x * 6.2831 + uTime * 1.6) * 0.05));
              sampleUv = uWaterTileRect.xy + clamp(local, vec2(0.002), vec2(0.998)) * uWaterTileRect.zw;
            } else {
              bool isPortalTile =
                sampleUv.x >= uPortalTileRect.x - 0.0005 && sampleUv.x <= uPortalTileRect.x + uPortalTileRect.z + 0.0005 &&
                sampleUv.y >= uPortalTileRect.y - 0.0005 && sampleUv.y <= uPortalTileRect.y + uPortalTileRect.w + 0.0005;
              if (isPortalTile && uPortalTileRect.z > 0.001) {
                isPortalSurfaceFrag = true;
                vec2 local = (sampleUv - uPortalTileRect.xy) / uPortalTileRect.zw - 0.5;
                float ang = uTime * 0.8 + length(local) * 4.0;
                float c = cos(ang), s = sin(ang);
                vec2 rot = vec2(c * local.x - s * local.y, s * local.x + c * local.y) + 0.5;
                sampleUv = uPortalTileRect.xy + clamp(fract(rot), vec2(0.002), vec2(0.998)) * uPortalTileRect.zw;
              }
            }
            vec4 sampledDiffuseColor = texture2D( map, sampleUv );
            diffuseColor *= sampledDiffuseColor;
          #endif
          `
        )
        .replace(
          '#include <opaque_fragment>',
          `
          #include <opaque_fragment>
          if (vWaterDepth > 0.001) {
            vec3 V = normalize(cameraPosition - vCustomWorldPosition);
            float viewDist = length(cameraPosition - vCustomWorldPosition);
            vec3 N = normalize(vCustomWorldNormal);
            vec3 sunD = normalize(uSunDirection);
            vec3 moonD = normalize(-uSunDirection);
            bool isWaterfallFace = abs(N.y) < 0.5;

            // True per-pixel optical water column depth when opaque depth snapshot is available
            vec2 wScreenUv = clamp(gl_FragCoord.xy / max(uResolution, vec2(1.0)), vec2(0.001), vec2(0.999));
            float waterLinearZ = max(0.05, -vCustomViewPos.z);
            float sceneRawD = uHasOpaqueSnapshot > 0.5 ? texture2D(uOpaqueDepthMap, wScreenUv).r : 1.0;
            bool hasTerrainBehind = (uHasOpaqueSnapshot > 0.5) && (sceneRawD < 0.9995);
            float sceneLinearZ = hasTerrainBehind ? linearizeDepthW(sceneRawD) : (waterLinearZ + 32.0);
            float colDepth = max(0.0, sceneLinearZ - waterLinearZ);

            // Physical Beer-Lambert exponential depth absorption in linear HDR space
            float fallbackDepthMeter = vWaterDepth * 2.2 + max(0.0, uSeaLevel - vCustomWorldPosition.y) * 0.85;
            float depthMeter = (hasTerrainBehind && uUnderwater < 0.5) ? colDepth : fallbackDepthMeter;
            float absorbK = mix(1.45, 0.72, clamp(uWaterClarity - 0.35, 0.0, 1.0));
            float depthFactor = clamp(1.0 - exp(-depthMeter * absorbK), 0.0, 1.0);
            vec3 depthWaterCol = mix(uShallowColor, uDeepColor, depthFactor);
            float cavFade = mix(0.24, 1.0, vVoxelLight.x);
            float dayWaterVis = mix(0.11, 1.0, smoothstep(-0.20, 0.24, normalize(uSunDirection).y));
            float skyFade = cavFade * dayWaterVis;

            if (uWaterShimmer < 0.05 && uUnderwater < 0.5) {
              vec2 fwp = vCustomWorldPosition.xz;
              float fWave = sin(fwp.x * 1.5 + uTime * 1.8) * cos(fwp.y * 1.4 - uTime * 1.5);
              vec3 fNorm = normalize(N + vec3(fWave * 0.035, 0.0, -fWave * 0.035));
              float cosTheta = clamp(dot(V, fNorm), 0.0, 1.0);
              float fresnel = 0.02 + 0.98 * pow(1.0 - cosTheta, 4.4);
              vec3 tintWater = mix(gl_FragColor.rgb * uShallowColor * 1.45, depthWaterCol, 0.62) * skyFade;
              vec3 skyRefl = mix(uHorizonColor, uZenithColor, 0.42);
              vec3 litWater = mix(tintWater, skyRefl, fresnel * 0.56 * cavFade + 0.02);
              vec3 fH = normalize(sunD + V);
              float fGlint = pow(max(dot(fNorm, fH), 0.0), 110.0) * smoothstep(0.02, 0.25, sunD.y) * (1.0 - uRainIntensity * 0.78);
              litWater += uSunColor * fGlint * 0.65;
              float fShore = smoothstep(0.09, 0.02, vWaterDepth);
              litWater = mix(litWater, vec3(0.92, 0.97, 1.0), fShore * 0.28 * skyFade);
              vec3 wBlkColFast = dot(vBlockColor, vec3(1.0)) > 0.01 ? vBlockColor : vec3(1.0, 0.48, 0.16);
              litWater += wBlkColFast * (vVoxelLight.y * 0.40);

              gl_FragColor.rgb = litWater;
              float shoreFadeFast = smoothstep(0.0, 0.18, depthMeter);
              gl_FragColor.a = clamp(shoreFadeFast * (0.26 + depthFactor * 0.54 + fresnel * 0.34), 0.14, 0.90);
            } else {
              // 5 golden-angle multi-directional capillary waves (eliminates orthogonal X/Z stripes)
              vec2 wp = vCustomWorldPosition.xz;
              float distAtten = clamp(1.0 - smoothstep(26.0, 88.0, viewDist), 0.14, 1.0);
              float w1 = sin(dot(wp, vec2(0.89, 0.45)) * 1.45 + uTime * 2.0) * 0.036;
              float w2 = sin(dot(wp, vec2(-0.62, 0.78)) * 2.35 - uTime * 2.5) * 0.028;
              float w3 = sin(dot(wp, vec2(0.35, -0.94)) * 3.85 + uTime * 3.1) * 0.020;
              float w4 = sin(dot(wp, vec2(-0.96, -0.27)) * 6.20 - uTime * 3.7) * 0.013;
              float w5 = sin(dot(wp, vec2(0.74, -0.67)) * 9.50 + uTime * 4.3) * 0.008;

              float gradX =
                cos(dot(wp, vec2(0.89, 0.45)) * 1.45 + uTime * 2.0) * 0.89 * 0.034 +
                cos(dot(wp, vec2(-0.62, 0.78)) * 2.35 - uTime * 2.5) * -0.62 * 0.028 +
                cos(dot(wp, vec2(0.35, -0.94)) * 3.85 + uTime * 3.1) * 0.35 * 0.021 +
                cos(dot(wp, vec2(-0.96, -0.27)) * 6.20 - uTime * 3.7) * -0.96 * 0.014 +
                cos(dot(wp, vec2(0.74, -0.67)) * 9.50 + uTime * 4.3) * 0.74 * 0.009;
              float gradZ =
                cos(dot(wp, vec2(0.89, 0.45)) * 1.45 + uTime * 2.0) * 0.45 * 0.034 +
                cos(dot(wp, vec2(-0.62, 0.78)) * 2.35 - uTime * 2.5) * 0.78 * 0.028 +
                cos(dot(wp, vec2(0.35, -0.94)) * 3.85 + uTime * 3.1) * -0.94 * 0.021 +
                cos(dot(wp, vec2(-0.96, -0.27)) * 6.20 - uTime * 3.7) * -0.27 * 0.014 +
                cos(dot(wp, vec2(0.74, -0.67)) * 9.50 + uTime * 4.3) * -0.67 * 0.009;
              float waveAmpSum = w1 + w2 + w3 + w4 + w5;

              float rainRip = (!isWaterfallFace && uDetailLevel > 0.5)
                ? waterRainRipples(wp, uTime, uRainIntensity)
                : 0.0;
              vec3 wavePerturb = isWaterfallFace
                ? vec3(0.0, gradZ * 0.65, gradX * 0.65)
                : vec3((gradX * 1.35 + rainRip * 0.16) * distAtten, 0.0, (gradZ * 1.35 - rainRip * 0.16) * distAtten);
              vec3 waveNormal = normalize(N + wavePerturb);

              // Physical Schlick Fresnel (F0 = 0.022): see-through downward, crisp mirror at grazing angles
              float cosTheta = clamp(dot(V, waveNormal), 0.0, 1.0);
              float fresnel = 0.022 + 0.978 * pow(1.0 - cosTheta, 4.6);
              vec3 reflDir = reflect(-V, waveNormal);
              float reflElev = clamp(reflDir.y, 0.0, 1.0);
              vec3 gradSky = mix(uHorizonColor, uZenithColor, pow(reflElev, 0.64));

              // Mirror sky cloud deck across ripples (day sunlight & silver moonlight)
              float nightVis = smoothstep(-0.02, -0.24, sunD.y);
              if (uRealisticClouds > 0.1 && reflDir.y > 0.02 && uDetailLevel > 0.5) {
                vec2 rCloudUv = (reflDir.xz / (reflDir.y + 0.10)) * 1.40 + uCloudOffset * 0.0085 + vec2(uTime * 0.006, 0.0);
                float c0 = waterNoise2(rCloudUv) * 0.65 + waterNoise2(rCloudUv * 2.1) * 0.35;
                float cMask = smoothstep(0.45, 0.74, c0) * smoothstep(0.02, 0.16, reflDir.y) * uRealisticClouds;
                vec3 dayCloudRefl = mix(vec3(0.92, 0.96, 1.0), uSunColor * 1.15, 0.38 * smoothstep(-0.1, 0.3, sunD.y));
                vec3 nightCloudRefl = vec3(0.14, 0.22, 0.38);
                vec3 cCol = mix(dayCloudRefl, nightCloudRefl, nightVis);
                gradSky = mix(gradSky, cCol, cMask * 0.32 * (1.0 - uRainIntensity * 0.55));
              }

              // Sun & Moon water glitter paths + Screen-Space Reflection (High/Ultra/Cinematic)
              float sunAzimuthGlow = pow(max(dot(reflDir, sunD), 0.0), 14.0) * smoothstep(-0.16, 0.35, sunD.y);
              vec3 skyRefl = mix(gradSky, uSunColor, clamp(sunAzimuthGlow * 0.80 * (1.0 - uRainIntensity * 0.68), 0.0, 0.90));
              if (uSsrEnabled > 0.5 && uHasOpaqueSnapshot > 0.5 && !isWaterfallFace) {
                vec3 viewReflDir = normalize((viewMatrix * vec4(reflDir, 0.0)).xyz);
                vec4 ssr = sampleSsr(vCustomViewPos, viewReflDir, int(uSsrSteps + 0.5));
                skyRefl = mix(skyRefl, ssr.rgb, clamp(ssr.a * 0.78, 0.0, 0.78));
              }

              vec3 H = normalize(sunD + V);
              float sunSpec = min(pow(max(dot(waveNormal, H), 0.0), 140.0), 0.95) * smoothstep(-0.08, 0.25, sunD.y) * uWaterShimmer * (1.0 - uRainIntensity * 0.78);

              vec3 Hmoon = normalize(moonD + V);
              float moonVis = smoothstep(-0.04, -0.22, sunD.y) * (1.0 - uRainIntensity * 0.80);
              float moonSpec = min(pow(max(dot(waveNormal, Hmoon), 0.0), 95.0), 0.85) * smoothstep(0.02, 0.35, moonD.y) * moonVis * uWaterShimmer;

              // Subsurface turquoise wave-crest scattering toward the sun
              float waveCrest = clamp(waveAmpSum * 11.0, 0.0, 1.0);
              float sssBack = pow(max(dot(-V, sunD), 0.0), 3.0) * waveCrest * smoothstep(0.0, 0.45, sunD.y);
              vec3 sssCol = mix(uShallowColor, vec3(0.24, 0.98, 0.90), 0.55) * sssBack * 0.54 * uWaterClarity;

              // Crisp Solar Refracted Caustics visible through shallow crystal water (sunlit only)
              float caustics = 0.0;
              float sunCausticGate = smoothstep(0.02, 0.22, sunD.y) * (1.0 - uRainIntensity * 0.75);
              float cStr = max(uCausticsIntensity, uUnderwater * 0.85) * sunCausticGate;
              if (cStr > 0.02) {
                vec2 cProj = wp + vCustomWorldPosition.y * (sunD.xz / max(abs(sunD.y), 0.35)) * 0.45;
                float vc1 = waterVoronoi(cProj * 0.72 + vec2(uTime * 0.12, uTime * 0.08), uTime * 1.35);
                if (uDetailLevel > 0.5) {
                  float vc2 = waterVoronoi(cProj * 1.22 - vec2(uTime * 0.16, -uTime * 0.11), uTime * 1.05);
                  caustics = clamp(vc1 * 0.55 + vc2 * 0.45, 0.0, 1.0) * cStr;
                } else {
                  caustics = vc1 * cStr;
                }
              }

              // Delicate organic foam meniscus strictly hugging shallow shoreline block edges
              float foamNoise = waterNoise2(wp * 4.2 + vec2(uTime * 0.42, -uTime * 0.34)) * 0.62 +
                                waterNoise2(wp * 8.8 - vec2(uTime * 0.55, uTime * 0.42)) * 0.38;
              float shoreMask = (hasTerrainBehind && uUnderwater < 0.5)
                ? max(smoothstep(0.36, 0.04, depthMeter), smoothstep(0.105, 0.035, vWaterDepth))
                : smoothstep(0.105, 0.035, vWaterDepth);
              float shoreFoam = !isWaterfallFace
                ? (shoreMask * smoothstep(0.42, 0.78, foamNoise) * 0.58)
                : 0.0;
              float waterfallFoam = isWaterfallFace
                ? (0.12 + 0.24 * pow(clamp(0.5 + 0.5 * sin(vCustomWorldPosition.y * 4.8 + uTime * 9.5 + (wp.x + wp.y) * 3.2), 0.0, 1.0), 1.8))
                : 0.0;
              float totalFoam = clamp(shoreFoam + waterfallFoam, 0.0, 0.68);

              // Background wave-perturbed refraction with calm UV shift and foreground/sky depth guard
              float tileMix = clamp(mix(0.76, 0.96, clamp(uWaterClarity - 0.5, 0.0, 1.0)), 0.72, 0.97);
              bool useRefraction = hasTerrainBehind && uUnderwater < 0.5;
              vec3 litWater;
              if (useRefraction) {
                float refractAmp = clamp(colDepth * 0.45, 0.0, 1.0) * 0.0055 * clamp(1.0 / max(waterLinearZ * 0.16, 0.45), 0.18, 1.0);
                vec2 refrOffset = clamp(vec2(gradX, gradZ) * refractAmp * 8.0, vec2(-0.006), vec2(0.006));
                vec2 refrUv = clamp(wScreenUv + refrOffset, vec2(0.002), vec2(0.998));
                float refrRawD = texture2D(uOpaqueDepthMap, refrUv).r;
                if (refrRawD >= 0.9995 || linearizeDepthW(refrRawD) <= waterLinearZ + 0.05) {
                  refrUv = wScreenUv;
                }
                vec3 sceneBg = min(texture2D(uOpaqueColorMap, refrUv).rgb, vec3(1.15));
                vec3 beerTrans = exp(-vec3(0.42, 0.14, 0.065) * depthMeter * absorbK);
                vec3 refractedBody = sceneBg * beerTrans + depthWaterCol * (1.0 - beerTrans) * skyFade;
                litWater = mix(refractedBody, depthWaterCol * skyFade, clamp(0.18 * (1.0 - clamp(uWaterClarity - 0.5, 0.0, 1.0)), 0.04, 0.32));
              } else {
                litWater = mix(gl_FragColor.rgb, depthWaterCol * skyFade, tileMix);
              }

              litWater += sssCol * skyFade;
              litWater = mix(litWater, skyRefl, clamp(fresnel * (0.68 + 0.22 * uWaterShimmer) * cavFade + 0.02, 0.0, 0.92));
              litWater += vec3(0.42, 0.90, 1.0) * caustics * (useRefraction ? 0.06 : 0.14) * skyFade * (1.0 - depthFactor * 0.45);
              litWater += uSunColor * sunSpec * 1.35 + vec3(0.76, 0.88, 1.0) * moonSpec * 0.68;
              litWater += vec3(0.86, 0.94, 1.0) * max(rainRip, 0.0) * 0.34 * skyFade;
              litWater = mix(litWater, vec3(0.94, 0.98, 1.0), totalFoam * skyFade);
              vec3 wBlkCol = dot(vBlockColor, vec3(1.0)) > 0.01 ? vBlockColor : vec3(1.0, 0.48, 0.16);
              litWater += wBlkCol * (vVoxelLight.y * 0.42);

              if (uUnderwater > 0.5) {
                float absorb = 1.0 - exp(-viewDist * 0.055);
                litWater = mix(litWater * vec3(0.75, 0.95, 1.05), vec3(0.06, 0.34, 0.50) * skyFade, absorb * 0.72);
                litWater += vec3(0.32, 0.84, 0.98) * caustics * 0.24 * skyFade;
                vec2 beamProj = wp - sunD.xz * ((uSeaLevel - vCustomWorldPosition.y) / max(abs(sunD.y), 0.35));
                float shaft = pow(clamp(0.5 + 0.28 * sin(beamProj.x * 0.58 + uTime * 0.42) + 0.22 * cos(beamProj.y * 0.64 - uTime * 0.36), 0.0, 1.0), 2.6);
                float beamAtten = exp(-viewDist * 0.025) * clamp(sunD.y + 0.2, 0.0, 1.0);
                litWater += vec3(0.28, 0.72, 0.90) * shaft * beamAtten * 0.26 * skyFade;
              }

              gl_FragColor.rgb = litWater;
              if (useRefraction) {
                // Smooth anti-aliased edge right where water intersects terrain without double-vision over refracted stones
                float shoreEdgeAlpha = isWaterfallFace ? max(smoothstep(0.0, 0.06, depthMeter), 0.78) : smoothstep(0.0, 0.18, depthMeter);
                gl_FragColor.a = clamp(max(shoreEdgeAlpha, totalFoam + fresnel * 0.25), 0.0, 1.0);
              } else {
                float baseShallowAlpha = mix(0.38, 0.16, clamp(uWaterClarity - 0.5, 0.0, 1.0));
                float computedAlpha = baseShallowAlpha + depthFactor * 0.52 + fresnel * 0.68 + totalFoam * 0.42;
                gl_FragColor.a = clamp(computedAlpha, 0.16, 0.95);
              }
            }

            // Directional aerial perspective + valley mist on above-water water surfaces (linear space)
            #ifdef USE_FOG
              if (uUnderwater < 0.5) {
                vec3 fVec = vCustomWorldPosition - cameraPosition;
                float fDist = length(fVec);
                vec3 fDir = fVec / max(fDist, 0.0001);
                float fSkyEl = pow(1.0 - clamp(max(fDir.y, 0.0), 0.0, 1.0), 2.5);
                vec3 fCol = mix(uZenithColor, uHorizonColor, fSkyEl);
                float fScat = pow(max(dot(fDir, sunD), 0.0), 5.0) * smoothstep(-0.18, 0.36, sunD.y);
                fCol = mix(fCol, uSunColor, clamp(fScat * 0.45 * (1.0 - uRainIntensity * 0.7), 0.0, 0.55));
                float dFog = smoothstep(uFogRange * 0.40, uFogRange * 0.98, fDist);
                float vBand = exp(-max(0.0, vCustomWorldPosition.y - (uSeaLevel + 2.0)) * 0.14);
                float vMist = (1.0 - exp(-fDist * 0.015)) * vBand * uMistStrength;
                float fMix = clamp(max(dFog, vMist * 0.62), 0.0, 1.0);
                gl_FragColor.rgb = mix(gl_FragColor.rgb, fCol, fMix);
              }
            #endif
          } else {
            // Ice & Glass physical Fresnel sky sheen + optional SSR & subtle refraction (Portals keep pure emissive look)
            if (!isPortalSurfaceFrag && uDetailLevel > 0.5 && uUnderwater < 0.5) {
              vec3 gV = normalize(cameraPosition - vCustomWorldPosition);
              vec3 gRawN = normalize(vCustomWorldNormal);
              vec3 gN = dot(gV, gRawN) < 0.0 ? -gRawN : gRawN;
              float gCos = clamp(dot(gV, gN), 0.0, 1.0);
              float gFresnel = 0.04 + 0.96 * pow(1.0 - gCos, 4.2);
              vec3 gReflDir = reflect(-gV, gN);
              vec3 gSkyRefl = mix(uHorizonColor, uZenithColor, pow(clamp(gReflDir.y, 0.0, 1.0), 0.65));

              if (uSsrEnabled > 0.5 && uHasOpaqueSnapshot > 0.5) {
                vec3 gViewRefl = normalize((viewMatrix * vec4(gReflDir, 0.0)).xyz);
                vec4 gSsr = sampleSsr(vCustomViewPos, gViewRefl, min(int(uSsrSteps + 0.5), 8));
                gSkyRefl = mix(gSkyRefl, gSsr.rgb, clamp(gSsr.a * 0.82, 0.0, 0.88));

                vec2 gScreenUv = clamp(gl_FragCoord.xy / max(uResolution, vec2(1.0)), vec2(0.002), vec2(0.998));
                float gJit = waterNoise2(vCustomWorldPosition.xz * 3.5 + vCustomWorldPosition.y * 2.1) - 0.5;
                vec2 gRefrUv = clamp(gScreenUv + vec2(gJit, -gJit) * 0.006, vec2(0.002), vec2(0.998));
                float gRefrD = texture2D(uOpaqueDepthMap, gRefrUv).r;
                if (gRefrD < 0.9995 && linearizeDepthW(gRefrD) > max(0.05, -vCustomViewPos.z) + 0.02) {
                  vec3 gBg = texture2D(uOpaqueColorMap, gRefrUv).rgb;
                  gl_FragColor.rgb = mix(gl_FragColor.rgb, gBg * gl_FragColor.rgb * 1.18 + gl_FragColor.rgb * 0.35, clamp(1.0 - gl_FragColor.a, 0.15, 0.72));
                }
              }

              vec3 gSunD = normalize(uSunDirection);
              vec3 gH = normalize(gSunD + gV);
              float gSpec = pow(max(dot(gN, gH), 0.0), 96.0) * smoothstep(-0.08, 0.25, gSunD.y) * (1.0 - uRainIntensity * 0.72);
              gl_FragColor.rgb = mix(gl_FragColor.rgb, gSkyRefl, gFresnel * 0.65) + uSunColor * gSpec * 0.80;
              gl_FragColor.a = clamp(gl_FragColor.a + gFresnel * 0.26, 0.14, 0.95);
            }

            #ifdef USE_FOG
              if (uUnderwater < 0.5) {
                vec3 wViewVec = vCustomWorldPosition - cameraPosition;
                float wCamDist = length(wViewVec);
                vec3 wViewDir = wViewVec / max(wCamDist, 0.0001);
                float wSkyElev = pow(1.0 - clamp(max(wViewDir.y, 0.0), 0.0, 1.0), 2.5);
                vec3 wDirFog = mix(uZenithColor, uHorizonColor, wSkyElev);
                vec3 wSunD = normalize(uSunDirection);
                float wScatter = pow(max(dot(wViewDir, wSunD), 0.0), 5.0) * smoothstep(-0.18, 0.36, wSunD.y);
                wDirFog = mix(wDirFog, uSunColor, clamp(wScatter * 0.45 * (1.0 - uRainIntensity * 0.7), 0.0, 0.55));
                float wDistFog = smoothstep(uFogRange * 0.40, uFogRange * 0.98, wCamDist);
                float wValley = exp(-max(0.0, vCustomWorldPosition.y - (uSeaLevel + 2.0)) * 0.14);
                float wMist = (1.0 - exp(-wCamDist * 0.015)) * wValley * uMistStrength;
                float wTotalFog = clamp(max(wDistFog, wMist * 0.62), 0.0, 1.0);
                gl_FragColor.rgb = mix(gl_FragColor.rgb, wDirFog, wTotalFog);
              } else {
                #ifdef FOG_EXP2
                  float fogFactor = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );
                #else
                  float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
                #endif
                gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );
              }
            #endif
          }
          `
        )
        .replace('#include <fog_fragment>', '');
    };
    this.waterMaterial.needsUpdate = true;
  }

  private setupCutoutDepthShader(mat: THREE.MeshDepthMaterial) {
    mat.customProgramCacheKey = () => 'voxel_cutout_depth_v1';
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = this.terrainUniforms.uTime;
      shader.uniforms.uWindStrength = this.terrainUniforms.uWindStrength;

      shader.vertexShader = `
        attribute float aFoliage;
        uniform float uTime;
        uniform float uWindStrength;
        ${shader.vertexShader}
      `.replace(
        '#include <begin_vertex>',
        `
        #include <begin_vertex>
        if (aFoliage > 0.5) {
          float heightFactor = clamp(fract(position.y), 0.15, 1.0);
          float windPhase = uTime * (2.0 + uWindStrength * 0.45) + position.x * 0.65 + position.z * 0.55;
          float gustWave = 0.72 + 0.28 * sin(uTime * 1.4 + position.x * 0.09 + position.z * 0.07);
          float sway = (sin(windPhase) * 0.038 + sin(windPhase * 2.3) * 0.011) * heightFactor * uWindStrength * gustWave;
          transformed.x += sway;
          transformed.z += sway * 0.68;
        }
        `
      );
    };
    mat.needsUpdate = true;
  }

  private setupTerrainMaterialShader(mat: THREE.MeshStandardMaterial, variant: 'terrain' | 'cutout') {
    mat.customProgramCacheKey = () => `voxel_pbr_${variant}_v8`;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = this.terrainUniforms.uTime;
      shader.uniforms.uCausticsIntensity = this.terrainUniforms.uCausticsIntensity;
      shader.uniforms.uSunDirection = this.terrainUniforms.uSunDirection;
      shader.uniforms.uSunColor = this.terrainUniforms.uSunColor;
      shader.uniforms.uSkyColor = this.terrainUniforms.uSkyColor;
      shader.uniforms.uZenithColor = this.terrainUniforms.uZenithColor;
      shader.uniforms.uHorizonColor = this.terrainUniforms.uHorizonColor;
      shader.uniforms.uSunIntensity = this.terrainUniforms.uSunIntensity;
      shader.uniforms.uFogRange = this.terrainUniforms.uFogRange;
      shader.uniforms.uMistStrength = this.terrainUniforms.uMistStrength;
      shader.uniforms.uRainIntensity = this.terrainUniforms.uRainIntensity;
      shader.uniforms.uWetness = this.terrainUniforms.uWetness;
      shader.uniforms.uCloudOffset = this.terrainUniforms.uCloudOffset;
      shader.uniforms.uWindStrength = this.terrainUniforms.uWindStrength;
      shader.uniforms.uDetailLevel = this.terrainUniforms.uDetailLevel;
      shader.uniforms.uSeaLevel = this.terrainUniforms.uSeaLevel;
      shader.uniforms.uUnderwater = this.terrainUniforms.uUnderwater;
      shader.uniforms.uParallaxStrength = this.terrainUniforms.uParallaxStrength;
      shader.uniforms.uSkyIblStrength = this.terrainUniforms.uSkyIblStrength;
      shader.uniforms.uSssStrength = this.terrainUniforms.uSssStrength;
      shader.uniforms.uShadowCoolness = this.terrainUniforms.uShadowCoolness;
      shader.uniforms.uLavaTileRect = this.terrainUniforms.uLavaTileRect;
      shader.uniforms.uPuddleSsrMap = this.terrainUniforms.uPuddleSsrMap;
      shader.uniforms.uHasPuddleSsr = this.terrainUniforms.uHasPuddleSsr;
      shader.uniforms.uPrevViewProjMatrix = this.terrainUniforms.uPrevViewProjMatrix;
      shader.uniforms.uSsrEnabled = this.terrainUniforms.uSsrEnabled;
      shader.uniforms.uSsrSteps = this.terrainUniforms.uSsrSteps;
      shader.uniforms.uFarShadowMap = this.terrainUniforms.uFarShadowMap;
      shader.uniforms.uFarShadowMatrix = this.terrainUniforms.uFarShadowMatrix;
      shader.uniforms.uCsmEnabled = this.terrainUniforms.uCsmEnabled;

      shader.vertexShader = `
        attribute float aFoliage;
        attribute vec2 aLight;
        attribute vec3 aBlockColor;
        attribute vec4 aTileRect;
        uniform float uTime;
        uniform float uWindStrength;
        varying vec2 vVoxelLight;
        varying vec3 vBlockColor;
        varying vec4 vTileRect;
        varying vec2 vTiledUv;
        varying vec3 vTerrainWorldPos;
        varying vec3 vTerrainWorldNormal;
        varying float vFoliage;
        ${shader.vertexShader}
      `
        .replace(
          '#include <uv_vertex>',
          `
          #include <uv_vertex>
          vVoxelLight = aLight;
          vBlockColor = aBlockColor;
          vTileRect = aTileRect;
          vTiledUv = uv;
          vFoliage = aFoliage;
          if (aTileRect.z > 0.001) {
            vec2 contAtlasUv = uv * aTileRect.zw;
            #ifdef USE_MAP
              vMapUv = contAtlasUv;
            #endif
            #ifdef USE_NORMALMAP
              vNormalMapUv = contAtlasUv;
            #endif
            #ifdef USE_ROUGHNESSMAP
              vRoughnessMapUv = contAtlasUv;
            #endif
            #ifdef USE_METALNESSMAP
              vMetalnessMapUv = contAtlasUv;
            #endif
            #ifdef USE_EMISSIVEMAP
              vEmissiveMapUv = contAtlasUv;
            #endif
          }
          `
        )
        .replace(
          '#include <begin_vertex>',
          `
          #include <begin_vertex>
          // Dynamic storm wind gusts whipping leaves, flowers, tall grass & crops
          if (aFoliage > 0.5) {
            float heightFactor = clamp(fract(position.y), 0.15, 1.0);
            float windPhase = uTime * (2.0 + uWindStrength * 0.45) + position.x * 0.65 + position.z * 0.55;
            float gustWave = 0.72 + 0.28 * sin(uTime * 1.4 + position.x * 0.09 + position.z * 0.07);
            float sway = (sin(windPhase) * 0.038 + sin(windPhase * 2.3) * 0.011) * heightFactor * uWindStrength * gustWave;
            transformed.x += sway;
            transformed.z += sway * 0.68;
          }
          `
        )
        .replace(
          '#include <project_vertex>',
          `
          #include <project_vertex>
          vTerrainWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
          vTerrainWorldNormal = normalize(mat3(modelMatrix) * normal);
          `
        );

      const patchedLightsBegin = THREE.ShaderChunk.lights_fragment_begin
        .replace(
          'getDirectionalLightInfo( directionalLight, directLight );',
          'getDirectionalLightInfo( directionalLight, directLight ); directLight.color *= skyAtten * cloudShadow;'
        )
        .replace(
          'directLight.color *= ( directLight.visible && receiveShadow ) ? getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] ) : 1.0;',
          `float nearSh = ( directLight.visible && receiveShadow ) ? getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] ) : 1.0;
          if (uCsmEnabled > 0.5 && directLight.visible && receiveShadow) {
            float csmBlend = smoothstep(14.5, 20.5, tCamDist);
            if (csmBlend > 0.01) {
              vec4 farCoord = uFarShadowMatrix * vec4(vTerrainWorldPos + normalize(vTerrainWorldNormal) * 0.08, 1.0);
              vec3 farProj = farCoord.xyz / max(farCoord.w, 0.0001) * 0.5 + 0.5;
              float farSh = 1.0;
              if (farProj.x >= 0.01 && farProj.x <= 0.99 && farProj.y >= 0.01 && farProj.y <= 0.99 && farProj.z <= 1.0) {
                float texStep = 1.0 / 1024.0;
                float bZ = farProj.z - 0.0022;
                float s0 = step(bZ, texture2D(uFarShadowMap, farProj.xy + vec2(-texStep, -texStep)).r);
                float s1 = step(bZ, texture2D(uFarShadowMap, farProj.xy + vec2( texStep, -texStep)).r);
                float s2 = step(bZ, texture2D(uFarShadowMap, farProj.xy + vec2(-texStep,  texStep)).r);
                float s3 = step(bZ, texture2D(uFarShadowMap, farProj.xy + vec2( texStep,  texStep)).r);
                farSh = 0.25 * (s0 + s1 + s2 + s3);
              }
              nearSh = mix(nearSh, farSh, csmBlend);
            }
          }
          directLight.color *= nearSh;`
        );

      shader.fragmentShader = `
        uniform float uTime;
        uniform float uCausticsIntensity;
        uniform vec3 uSunDirection;
        uniform vec3 uSunColor;
        uniform vec3 uSkyColor;
        uniform vec3 uZenithColor;
        uniform vec3 uHorizonColor;
        uniform float uSunIntensity;
        uniform float uFogRange;
        uniform float uMistStrength;
        uniform float uRainIntensity;
        uniform float uWetness;
        uniform vec2 uCloudOffset;
        uniform float uDetailLevel;
        uniform float uSeaLevel;
        uniform float uUnderwater;
        uniform float uParallaxStrength;
        uniform float uSkyIblStrength;
        uniform float uSssStrength;
        uniform float uShadowCoolness;
        uniform vec4 uLavaTileRect;
        uniform sampler2D uPuddleSsrMap;
        uniform float uHasPuddleSsr;
        uniform mat4 uPrevViewProjMatrix;
        uniform float uSsrEnabled;
        uniform sampler2D uFarShadowMap;
        uniform mat4 uFarShadowMatrix;
        uniform float uCsmEnabled;
        varying vec2 vVoxelLight;
        varying vec3 vBlockColor;
        varying vec4 vTileRect;
        varying vec2 vTiledUv;
        varying vec3 vTerrainWorldPos;
        varying vec3 vTerrainWorldNormal;
        varying float vFoliage;

        vec2 terrainHash22(vec2 p) {
          vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
          p3 += dot(p3, p3.yzx + 33.33);
          return fract((p3.xx + p3.yz) * p3.zy);
        }

        float terrainNoise2(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          float a = terrainHash22(i).x;
          float b = terrainHash22(i + vec2(1.0, 0.0)).x;
          float c = terrainHash22(i + vec2(0.0, 1.0)).x;
          float d = terrainHash22(i + vec2(1.0, 1.0)).x;
          return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
        }

        float terrainFbm2(vec2 p) {
          float v = 0.0;
          v += 0.62 * terrainNoise2(p);
          v += 0.38 * terrainNoise2(p * 2.13 + vec2(7.3, -4.1));
          return v;
        }

        float terrainVoronoi(vec2 x, float t) {
          x += vec2(sin(x.y * 1.9 + t * 0.85), cos(x.x * 1.7 - t * 0.75)) * 0.28;
          vec2 n = floor(x);
          vec2 f = fract(x);
          float md1 = 8.0;
          float md2 = 8.0;
          for (int j = -1; j <= 1; j++) {
            for (int i = -1; i <= 1; i++) {
              vec2 g = vec2(float(i), float(j));
              vec2 o = terrainHash22(n + g);
              o = 0.5 + 0.42 * sin(t + 6.2831 * o);
              vec2 r = g + o - f;
              float d = dot(r, r);
              if (d < md1) {
                md2 = md1;
                md1 = d;
              } else if (d < md2) {
                md2 = d;
              }
            }
          }
          float edge = sqrt(md2) - sqrt(md1);
          return pow(clamp(1.0 - edge / 0.28, 0.0, 1.0), 2.8) * 0.85;
        }

        vec2 terrainPuddleRippleGrad(vec2 wp, float t, float rainAmt) {
          if (rainAmt < 0.04) return vec2(0.0);
          vec2 p = wp * 1.65;
          vec2 cell = floor(p);
          vec2 f = fract(p);
          float rnd = terrainHash22(cell).x;
          float cycle = fract(t * (1.35 + rnd * 0.45) + rnd * 6.28);
          vec2 center = 0.25 + 0.5 * terrainHash22(cell + vec2(5.7, 2.3));
          vec2 diff = f - center;
          float dist = length(diff);
          float radius = cycle * 0.48;
          float ring = exp(-pow((dist - radius) * 28.0, 2.0)) * (1.0 - cycle);
          float wave = cos((dist - radius) * 58.0) * ring * rainAmt * 0.24;
          return (diff / max(dist, 0.001)) * wave;
        }

        vec2 clampTileGrad(vec2 g, vec4 rect) {
          vec2 maxG = max(rect.zw * 0.32, vec2(0.0005));
          return clamp(g, -maxG, maxG);
        }

        vec2 resolveAtlasUv(vec2 baseUv) {
          if (vTileRect.z > 0.001) {
            vec2 local = clamp(fract(vTiledUv), vec2(0.002), vec2(0.998));
            return vTileRect.xy + local * vTileRect.zw;
          }
          // Animate Lava tile UVs smoothly on GPU
          if (uLavaTileRect.z > 0.001 &&
              baseUv.x >= uLavaTileRect.x - 0.0005 && baseUv.x <= uLavaTileRect.x + uLavaTileRect.z + 0.0005 &&
              baseUv.y >= uLavaTileRect.y - 0.0005 && baseUv.y <= uLavaTileRect.y + uLavaTileRect.w + 0.0005) {
            vec2 localL = (baseUv - uLavaTileRect.xy) / uLavaTileRect.zw;
            localL = fract(localL + vec2(sin(localL.y * 6.2831 + uTime * 1.1) * 0.08 + uTime * 0.06, uTime * 0.04));
            return uLavaTileRect.xy + clamp(localL, vec2(0.002), vec2(0.998)) * uLavaTileRect.zw;
          }
          return baseUv;
        }
        ${shader.fragmentShader}
      `
        .replace(
          '#include <map_fragment>',
          `
          vec2 pbrParallaxUv = vec2(0.0);
          bool useParallaxUv = false;
          float terrainSurfaceHeight = 0.5;
          float pomSelfShadow = 1.0;
          vec4 activeGradRect = vec4(0.0, 0.0, 1.0 / 16.0, 1.0 / 16.0);
          #ifdef USE_MAP
            vec2 baseResolvedUv = resolveAtlasUv(vMapUv);
            pbrParallaxUv = baseResolvedUv;
            activeGradRect = vTileRect.z > 0.001
              ? vTileRect
              : vec4(floor(vMapUv * 16.0) / 16.0, vec2(1.0 / 16.0));
            vec2 clampedMapDx = clampTileGrad(dFdx(vMapUv), activeGradRect);
            vec2 clampedMapDy = clampTileGrad(dFdy(vMapUv), activeGradRect);

            #ifdef USE_NORMALMAP
              // 4-step grazing-attenuated Parallax Relief Offset + 1-tap height self-shadowing within 0..13m
              if (uParallaxStrength > 0.01 && uDetailLevel > 1.5 && vFoliage < 0.5) {
                float pCamDist = distance(cameraPosition, vTerrainWorldPos);
                float pWeight = (1.0 - smoothstep(5.0, 13.0, pCamDist)) * uParallaxStrength;
                vec3 pNorm = normalize(vTerrainWorldNormal);
                float isAxisCube = max(abs(pNorm.x), max(abs(pNorm.y), abs(pNorm.z)));
                bool isLavaBase =
                  uLavaTileRect.z > 0.001 &&
                  vMapUv.x >= uLavaTileRect.x - 0.0005 && vMapUv.x <= uLavaTileRect.x + uLavaTileRect.z + 0.0005 &&
                  vMapUv.y >= uLavaTileRect.y - 0.0005 && vMapUv.y <= uLavaTileRect.y + uLavaTileRect.w + 0.0005;

                if (pWeight > 0.01 && isAxisCube > 0.96 && !isLavaBase) {
                  vec4 activeRect = activeGradRect;
                  vec2 tileLocal = vTileRect.z > 0.001 ? fract(vTiledUv) : fract(vMapUv * 16.0);

                  vec3 pTan = normalize(vec3(pNorm.z + abs(pNorm.y), 0.0, -pNorm.x));
                  vec3 pBit = normalize(vec3(0.0, abs(pNorm.x) + abs(pNorm.z), -pNorm.y));
                  vec3 pEye = (vTerrainWorldPos - cameraPosition) / max(pCamDist, 0.001);
                  float rawNDotE = abs(dot(pEye, pNorm));
                  float angleFade = smoothstep(0.32, 0.72, rawNDotE);
                  float effWeight = pWeight * angleFade;
                  if (effWeight > 0.01) {
                    float nDotE = max(rawNDotE, 0.45);
                    vec2 maxStep = vec2(dot(pEye, pTan), dot(pEye, pBit)) / nDotE * (0.024 * effWeight);

                    vec2 curLoc = tileLocal;
                    float sampledH = 0.5;
                    int pomSteps = uParallaxStrength > 0.70 ? 5 : 4;
                    for (int pi = 0; pi < 6; pi++) {
                      if (pi >= pomSteps) break;
                      vec2 probeUv = activeRect.xy + clamp(curLoc, vec2(0.002), vec2(0.998)) * activeRect.zw;
                      #if __VERSION__ >= 300
                        sampledH = textureGrad(normalMap, probeUv, clampedMapDx, clampedMapDy).a;
                      #else
                        sampledH = texture2D(normalMap, probeUv).a;
                      #endif
                      curLoc = mix(curLoc, tileLocal + maxStep * (0.58 - sampledH), 0.50);
                    }
                    terrainSurfaceHeight = sampledH;
                    pbrParallaxUv = activeRect.xy + clamp(curLoc, vec2(0.002), vec2(0.998)) * activeRect.zw;
                    useParallaxUv = true;

                    vec3 pSunD = normalize(uSunDirection);
                    if (pSunD.y > 0.08) {
                      vec2 sunTan = vec2(dot(pSunD, pTan), dot(pSunD, pBit));
                      vec2 shLoc = curLoc + sunTan * 0.048;
                      vec2 shUv = activeRect.xy + clamp(shLoc, vec2(0.002), vec2(0.998)) * activeRect.zw;
                      #if __VERSION__ >= 300
                        float nh = textureGrad(normalMap, shUv, clampedMapDx, clampedMapDy).a;
                      #else
                        float nh = texture2D(normalMap, shUv).a;
                      #endif
                      pomSelfShadow = 1.0 - clamp((nh - sampledH) * 1.6, 0.0, 0.16) * effWeight * smoothstep(0.08, 0.30, pSunD.y);
                    }
                  }
                }
              }
            #endif

            vec2 resolvedMapUv = pbrParallaxUv;
            #if __VERSION__ >= 300
              vec4 sampledDiffuseColor = (vTileRect.z > 0.001 || useParallaxUv)
                ? textureGrad( map, resolvedMapUv, clampedMapDx, clampedMapDy )
                : texture2D( map, resolvedMapUv );
            #elif defined(texture2DGradEXT)
              vec4 sampledDiffuseColor = (vTileRect.z > 0.001 || useParallaxUv)
                ? texture2DGradEXT( map, resolvedMapUv, clampedMapDx, clampedMapDy )
                : texture2D( map, resolvedMapUv );
            #else
              vec4 sampledDiffuseColor = texture2D( map, resolvedMapUv );
            #endif
            diffuseColor *= sampledDiffuseColor;
          #endif

          // Micro-relief crevice AO & block edge bevel + physically darkened crevice-hugging rain wetness & puddles
          float terrainPuddle = 0.0;
          bool terrainUpward = vTerrainWorldNormal.y > 0.65;
          float terrainSkyExposure = clamp(vVoxelLight.x, 0.0, 1.0);
          if (uDetailLevel > 0.5 && vFoliage < 0.5) {
            vec3 bFract = fract(vTerrainWorldPos + 0.0005);
            vec3 tanDist = min(bFract, 1.0 - bFract) + abs(vTerrainWorldNormal);
            float edgeDist = min(tanDist.x, min(tanDist.y, tanDist.z));
            diffuseColor.rgb *= mix(0.91, 1.0, smoothstep(0.0, 0.052, edgeDist));

            if (useParallaxUv) {
              diffuseColor.rgb *= mix(0.86, 1.03, smoothstep(0.18, 0.78, terrainSurfaceHeight)) * pomSelfShadow;
            }
          }
          `
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `
          float roughnessFactor = roughness;
          #ifdef USE_ROUGHNESSMAP
            vec2 resolvedRoughUv = useParallaxUv ? pbrParallaxUv : resolveAtlasUv(vRoughnessMapUv);
            vec2 clampedRoughDx = clampTileGrad(dFdx(vRoughnessMapUv), activeGradRect);
            vec2 clampedRoughDy = clampTileGrad(dFdy(vRoughnessMapUv), activeGradRect);
            #if __VERSION__ >= 300
              vec4 texelRoughness = (vTileRect.z > 0.001 || useParallaxUv)
                ? textureGrad( roughnessMap, resolvedRoughUv, clampedRoughDx, clampedRoughDy )
                : texture2D( roughnessMap, resolvedRoughUv );
            #elif defined(texture2DGradEXT)
              vec4 texelRoughness = (vTileRect.z > 0.001 || useParallaxUv)
                ? texture2DGradEXT( roughnessMap, resolvedRoughUv, clampedRoughDx, clampedRoughDy )
                : texture2D( roughnessMap, resolvedRoughUv );
            #else
              vec4 texelRoughness = texture2D( roughnessMap, resolvedRoughUv );
            #endif
            roughnessFactor *= texelRoughness.g;
          #endif
          `
        )
        .replace(
          '#include <metalnessmap_fragment>',
          `
          float metalnessFactor = metalness;
          #ifdef USE_METALNESSMAP
            vec2 resolvedMetalUv = useParallaxUv ? pbrParallaxUv : resolveAtlasUv(vMetalnessMapUv);
            vec2 clampedMetalDx = clampTileGrad(dFdx(vMetalnessMapUv), activeGradRect);
            vec2 clampedMetalDy = clampTileGrad(dFdy(vMetalnessMapUv), activeGradRect);
            #if __VERSION__ >= 300
              vec4 texelMetalness = (vTileRect.z > 0.001 || useParallaxUv)
                ? textureGrad( metalnessMap, resolvedMetalUv, clampedMetalDx, clampedMetalDy )
                : texture2D( metalnessMap, resolvedMetalUv );
            #elif defined(texture2DGradEXT)
              vec4 texelMetalness = (vTileRect.z > 0.001 || useParallaxUv)
                ? texture2DGradEXT( metalnessMap, resolvedMetalUv, clampedMetalDx, clampedMetalDy )
                : texture2D( metalnessMap, resolvedMetalUv );
            #else
              vec4 texelMetalness = texture2D( metalnessMap, resolvedMetalUv );
            #endif
            metalnessFactor *= texelMetalness.b;
          #endif
          `
        )
        .replace(
          '#include <normal_fragment_maps>',
          `
          #ifdef USE_NORMALMAP_OBJECTSPACE
            normal = texture2D( normalMap, useParallaxUv ? pbrParallaxUv : resolveAtlasUv(vNormalMapUv) ).xyz * 2.0 - 1.0;
            #ifdef FLIP_SIDED
              normal = - normal;
            #endif
            #ifdef DOUBLE_SIDED
              normal = normal * faceDirection;
            #endif
            normal = normalize( normalMatrix * normal );
          #elif defined( USE_NORMALMAP_TANGENTSPACE )
            vec2 resolvedNormUv = useParallaxUv ? pbrParallaxUv : resolveAtlasUv(vNormalMapUv);
            vec2 clampedNormDx = clampTileGrad(dFdx(vNormalMapUv), activeGradRect);
            vec2 clampedNormDy = clampTileGrad(dFdy(vNormalMapUv), activeGradRect);
            #if __VERSION__ >= 300
              vec4 mapNSample = (vTileRect.z > 0.001 || useParallaxUv)
                ? textureGrad( normalMap, resolvedNormUv, clampedNormDx, clampedNormDy )
                : texture2D( normalMap, resolvedNormUv );
            #elif defined(texture2DGradEXT)
              vec4 mapNSample = (vTileRect.z > 0.001 || useParallaxUv)
                ? texture2DGradEXT( normalMap, resolvedNormUv, clampedNormDx, clampedNormDy )
                : texture2D( normalMap, resolvedNormUv );
            #else
              vec4 mapNSample = texture2D( normalMap, resolvedNormUv );
            #endif
            terrainSurfaceHeight = mapNSample.a;
            vec3 mapN = mapNSample.xyz * 2.0 - 1.0;
            mapN.xy *= normalScale;
            normal = normalize( tbn * mapN );
          #elif defined( USE_BUMPMAP )
            normal = perturbNormalArb( - vViewPosition, normal, dHdxy_fwd(), faceDirection );
          #endif

          // Crevice-pooling rainwater puddles + wet albedo absorption + mirror ripple normals
          if (uWetness > 0.01 && uDetailLevel > 0.5 && terrainUpward && terrainSkyExposure > 0.65 && vFoliage < 0.5 && vTerrainWorldPos.y >= uSeaLevel - 0.1) {
            float pNoise = terrainFbm2(vTerrainWorldPos.xz * 0.24);
            float creviceMask = clamp((0.66 - terrainSurfaceHeight) * 2.0, 0.0, 1.0);
            terrainPuddle = smoothstep(0.47, 0.74, pNoise + creviceMask * 0.22) * uWetness * smoothstep(0.65, 0.88, terrainSkyExposure);
            float dampDarken = mix(1.0, 0.70, clamp(uWetness * 0.85, 0.0, 1.0));
            diffuseColor.rgb *= mix(dampDarken, dampDarken * 0.80, terrainPuddle);
            if (terrainPuddle > 0.01) {
              roughnessFactor = mix(roughnessFactor, 0.045, terrainPuddle);
              vec3 flatUpView = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
              normal = normalize(mix(normal, flatUpView, terrainPuddle * 0.88));
              if (uRainIntensity > 0.04) {
                vec2 rGrad = terrainPuddleRippleGrad(vTerrainWorldPos.xz, uTime, uRainIntensity) * terrainPuddle;
                vec3 ripView = (viewMatrix * vec4(rGrad.x, 0.0, rGrad.y, 0.0)).xyz;
                normal = normalize(normal + ripView);
              }
            } else {
              roughnessFactor = mix(roughnessFactor, min(roughnessFactor, 0.38), uWetness * 0.58);
            }
          }
          `
        )
        .replace(
          '#include <emissivemap_fragment>',
          `
          #ifdef USE_EMISSIVEMAP
            vec2 resolvedEmissUv = useParallaxUv ? pbrParallaxUv : resolveAtlasUv(vEmissiveMapUv);
            vec2 clampedEmissDx = clampTileGrad(dFdx(vEmissiveMapUv), activeGradRect);
            vec2 clampedEmissDy = clampTileGrad(dFdy(vEmissiveMapUv), activeGradRect);
            #if __VERSION__ >= 300
              vec4 emissiveColor = (vTileRect.z > 0.001 || useParallaxUv)
                ? textureGrad( emissiveMap, resolvedEmissUv, clampedEmissDx, clampedEmissDy )
                : texture2D( emissiveMap, resolvedEmissUv );
            #elif defined(texture2DGradEXT)
              vec4 emissiveColor = (vTileRect.z > 0.001 || useParallaxUv)
                ? texture2DGradEXT( emissiveMap, resolvedEmissUv, clampedEmissDx, clampedEmissDy )
                : texture2D( emissiveMap, resolvedEmissUv );
            #else
              vec4 emissiveColor = texture2D( emissiveMap, resolvedEmissUv );
            #endif
            totalEmissiveRadiance *= emissiveColor.rgb;
            if (uDetailLevel > 0.5) {
              float emissLum = dot(emissiveColor.rgb, vec3(0.299, 0.587, 0.114));
              totalEmissiveRadiance *= mix(1.0, 1.32, smoothstep(0.10, 0.55, emissLum));
            }
          #endif
          `
        )
        .replace(
          '#include <lights_fragment_begin>',
          `
          bool hasVoxelLight = (vVoxelLight.x + vVoxelLight.y) > 0.001;
          float skyAtten = hasVoxelLight ? clamp(vVoxelLight.x, 0.04, 1.0) : 1.0;
          vec3 litSunD = normalize(uSunDirection);
          vec3 tViewVec = vTerrainWorldPos - cameraPosition;
          float tCamDist = length(tViewVec);
          vec3 tViewDir = tViewVec / max(tCamDist, 0.0001);

          // Drifting overhead cloud shadows synchronized with SkyDome / DayNightCycle clouds
          float cloudShadow = 1.0;
          if (skyAtten > 0.42 && uDetailLevel > 0.5 && uUnderwater < 0.5 && litSunD.y > 0.14) {
            vec2 cloudProj = (vTerrainWorldPos.xz - litSunD.xz * ((104.0 - vTerrainWorldPos.y) / max(litSunD.y, 0.25)) + uCloudOffset) * 0.018;
            float cloudRaw = uDetailLevel > 1.5 ? terrainFbm2(cloudProj) : terrainNoise2(cloudProj);
            float cloudCov = smoothstep(0.48, 0.78, cloudRaw);
            cloudShadow = 1.0 - cloudCov * 0.30 * smoothstep(0.14, 0.38, litSunD.y) * (1.0 - uRainIntensity * 0.7);
          }
          ${patchedLightsBegin}
          `
        )
        .replace(
          '#include <lights_fragment_end>',
          `
          #include <lights_fragment_end>
          // PointLight torches/held light stay unattenuated by cave skyAtten; only indirect ambient scales by skyAtten
          reflectedLight.indirectDiffuse *= mix(0.15, 1.0, skyAtten);

          // Cool Rayleigh sky bounce fill on outdoor shaded faces (prevents flat/maroon shadow crush)
          if (skyAtten > 0.14 && uDetailLevel > 0.5) {
            vec3 shadowBounceCol = mix(uSkyColor, uHorizonColor, 0.38);
            reflectedLight.indirectDiffuse += diffuseColor.rgb * shadowBounceCol * uShadowCoolness * skyAtten;
          }

          // Analytical Sky-Dome IBL Environment Reflection (metals, ores, obsidian, ice, glass, & wet puddles)
          if (uDetailLevel > 0.5 && uSkyIblStrength > 0.01) {
            vec3 worldBumpN = normalize((vec4(normal, 0.0) * viewMatrix).xyz);
            vec3 worldR = reflect(tViewDir, worldBumpN);
            float rElev = clamp(worldR.y, 0.0, 1.0);
            vec3 envSky = mix(uHorizonColor, uZenithColor, pow(rElev, 0.58));
            float envSpecPow = mix(10.0, 96.0, 1.0 - clamp(roughnessFactor, 0.0, 1.0));
            float envSun = pow(max(dot(worldR, litSunD), 0.0), envSpecPow) * smoothstep(-0.10, 0.35, litSunD.y) * (1.0 - uRainIntensity * 0.72);
            envSky += uSunColor * envSun * mix(0.32, 1.45, 1.0 - roughnessFactor);

            float fresnelEnv = pow(1.0 - max(dot(-tViewDir, worldBumpN), 0.0), 4.0);
            vec3 envF0 = mix(vec3(0.04), diffuseColor.rgb, clamp(metalnessFactor, 0.0, 1.0));
            vec3 specWeight = mix(envF0, vec3(1.0), fresnelEnv) * (1.0 - roughnessFactor * 0.86);
            reflectedLight.indirectSpecular += envSky * specWeight * skyAtten * uSkyIblStrength * mix(0.35, 1.0, max(metalnessFactor, terrainPuddle));
          }

          // Backlit foliage subsurface scattering (leaves, grass blades, cherry blossoms glow warmly against sun)
          if (vFoliage > 0.5 && uDetailLevel > 0.5 && uSssStrength > 0.01) {
            float backLight = pow(max(dot(tViewDir, litSunD), 0.0), 3.0);
            float wrapSun = clamp(dot(normalize(vTerrainWorldNormal), litSunD) * 0.5 + 0.5, 0.0, 1.0);
            vec3 sssTint = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.16, 1.22, 0.74), 0.52);
            reflectedLight.indirectDiffuse += sssTint * uSunColor * (backLight * 0.52 + wrapSun * 0.13) * uSssStrength * skyAtten * cloudShadow * clamp(uSunIntensity, 0.0, 1.2) * (1.0 - uRainIntensity * 0.65);
          }

          // Crisp mirror sky & reprojected scene reflection inside wet rain puddles
          if (terrainPuddle > 0.02) {
            float pFresnel = pow(1.0 - max(-tViewDir.y, 0.0), 3.2);
            vec3 pSkyRefl = mix(uHorizonColor, uZenithColor, 0.45);
            if (uHasPuddleSsr > 0.5 && uSsrEnabled > 0.5 && tCamDist < 52.0 && uUnderwater < 0.5) {
              vec3 puddleWorldN = normalize((vec4(normal, 0.0) * viewMatrix).xyz);
              vec3 pReflDir = normalize(reflect(tViewDir, puddleWorldN));
              if (pReflDir.y > -0.15) {
                float pJit = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
                vec3 pAcc = vec3(0.0);
                float pW = 0.0;
                for (int k = 0; k < 4; k++) {
                  float rayDist = (float(k) + 0.35 + pJit * 0.6) * 2.2;
                  vec3 sampleWorld = vTerrainWorldPos + pReflDir * rayDist;
                  vec4 prevClip = uPrevViewProjMatrix * vec4(sampleWorld, 1.0);
                  if (prevClip.w > 0.05) {
                    vec2 prevUv = (prevClip.xy / prevClip.w) * 0.5 + 0.5;
                    if (prevUv.x >= 0.01 && prevUv.x <= 0.99 && prevUv.y >= 0.01 && prevUv.y <= 0.99) {
                      vec2 pEdge = min(prevUv, 1.0 - prevUv);
                      float w = smoothstep(0.0, 0.08, min(pEdge.x, pEdge.y)) * (1.0 - float(k) * 0.18);
                      pAcc += texture2D(uPuddleSsrMap, prevUv).rgb * w;
                      pW += w;
                    }
                  }
                }
                if (pW > 0.01) {
                  pSkyRefl = mix(pSkyRefl, pAcc / pW, clamp(pW * 0.78, 0.0, 0.85));
                }
              }
            }
            reflectedLight.indirectSpecular += pSkyRefl * pFresnel * terrainPuddle * 0.88 * skyAtten;
          }

          // Add flickering chromatic RGB voxel blocklight (Sea Lantern cyan, Redstone crimson, Amethyst/Portal violet, Torch amber)
          float flicker = 0.95 + 0.05 * sin(uTime * 11.0 + vTerrainWorldPos.x * 2.3 + vTerrainWorldPos.z * 3.1);
          float blkPower = pow(clamp(vVoxelLight.y, 0.0, 1.0), 1.38) * flicker;
          vec3 blkTint = dot(vBlockColor, vec3(1.0)) > 0.01 ? vBlockColor : vec3(1.0, 0.58, 0.24);
          reflectedLight.indirectDiffuse += diffuseColor.rgb * blkTint * (blkPower * 1.32);

          // 1-Bounce indirect Sun/Sky ground bounce GI on shadowed walls and undersides
          if (skyAtten > 0.12 && uDetailLevel > 0.5 && uUnderwater < 0.5) {
            vec3 giN = normalize(vTerrainWorldNormal);
            float sunUp = clamp(litSunD.y * 1.4, 0.0, 1.0);
            float bounceDir = clamp(1.0 - max(dot(giN, litSunD), 0.0), 0.0, 1.0) * mix(0.65, 1.0, clamp(0.55 - giN.y * 0.45, 0.0, 1.0));
            vec3 groundBounceCol = mix(vec3(0.42, 0.48, 0.34), uSunColor * vec3(0.92, 0.86, 0.72), sunUp);
            reflectedLight.indirectDiffuse += diffuseColor.rgb * groundBounceCol * bounceDir * skyAtten * cloudShadow * 0.22 * clamp(uSunIntensity, 0.15, 1.25);
          }

          // Dual-octave Voronoi cellular underwater caustics below SEA_LEVEL or when camera is submerged (sunlit only)
          float terrainSunGate = smoothstep(0.02, 0.22, litSunD.y) * (1.0 - uRainIntensity * 0.75);
          float causticStr = max(uCausticsIntensity, uUnderwater * 0.75) * terrainSunGate;
          if ((uUnderwater > 0.5 || vTerrainWorldPos.y < uSeaLevel - 0.15) && skyAtten > 0.16 && causticStr > 0.02) {
            float subDepth = max(0.0, uSeaLevel - vTerrainWorldPos.y);
            float wDepth = uUnderwater > 0.5
              ? clamp(1.0 - subDepth / 22.0, 0.22, 1.0)
              : clamp(1.0 - subDepth / 18.0, 0.08, 1.0);
            vec2 tcProj = vTerrainWorldPos.xz + vTerrainWorldPos.y * (litSunD.xz / max(abs(litSunD.y), 0.35)) * 0.45;
            float caust;
            if (uDetailLevel > 0.5) {
              float tv1 = terrainVoronoi(tcProj * 0.58 + vec2(uTime * 0.11, uTime * 0.07), uTime * 1.25);
              float tv2 = terrainVoronoi(tcProj * 1.05 - vec2(uTime * 0.14, -uTime * 0.09), uTime * 0.95);
              caust = clamp(tv1 * 0.55 + tv2 * 0.45, 0.0, 1.0);
            } else {
              float c1 = sin(tcProj.x * 1.35 + uTime * 1.35) * cos(tcProj.y * 1.35 + uTime * 1.05);
              float c2 = cos(tcProj.x * 2.15 - tcProj.y * 1.95 - uTime * 1.55);
              caust = pow(clamp((c1 + c2) * 0.5 + 0.5, 0.0, 1.0), 2.8);
            }
            float sunBoost = mix(0.28, 1.0, clamp(uSunIntensity, 0.0, 1.0));
            reflectedLight.indirectDiffuse += diffuseColor.rgb * vec3(0.32, 0.84, 1.0) * caust * wDepth * skyAtten * sunBoost * causticStr * (uUnderwater > 0.5 ? 0.48 : 0.30);
          }
          `
        )
        .replace(
          '#include <opaque_fragment>',
          `
          #include <opaque_fragment>
          #ifdef USE_FOG
            if (uUnderwater < 0.5) {
              float skyElev = pow(1.0 - clamp(max(tViewDir.y, 0.0), 0.0, 1.0), 2.5);
              vec3 dirFogCol = mix(uZenithColor, uHorizonColor, skyElev);
              float sunScatter = pow(max(dot(tViewDir, litSunD), 0.0), 5.0) * smoothstep(-0.18, 0.36, litSunD.y);
              dirFogCol = mix(dirFogCol, uSunColor, clamp(sunScatter * 0.48 * (1.0 - uRainIntensity * 0.72), 0.0, 0.58));

              float distFog = smoothstep(uFogRange * 0.40, uFogRange * 0.98, tCamDist);
              float valleyBand = exp(-max(0.0, vTerrainWorldPos.y - (uSeaLevel + 2.0)) * 0.14);
              float valleyMist = (1.0 - exp(-tCamDist * 0.015)) * valleyBand * uMistStrength;
              float totalFog = clamp(max(distFog, valleyMist * 0.62), 0.0, 1.0);
              gl_FragColor.rgb = mix(gl_FragColor.rgb, dirFogCol, totalFog);
            }
          #endif
          if (uUnderwater > 0.5) {
            float camDist = distance(cameraPosition, vTerrainWorldPos);
            // Beer-Lambert wavelength-selective turquoise depth absorption on all graphics presets (linear HDR)
            vec3 transmittance = exp(-vec3(0.072, 0.024, 0.016) * camDist);
            vec3 waterScatter = vec3(0.05, 0.34, 0.48) * mix(0.25, 1.0, clamp(uSunIntensity, 0.0, 1.0));
            float scatterMix = 1.0 - exp(-camDist * 0.038);
            gl_FragColor.rgb = mix(gl_FragColor.rgb * transmittance, waterScatter, scatterMix * 0.68);
            // Single-pass volumetric underwater sunbeams along uSunDirection
            if (vTerrainWorldPos.y < uSeaLevel + 1.0 && uDetailLevel > 0.5) {
              vec3 uSunD = normalize(uSunDirection);
              vec2 beamProj = vTerrainWorldPos.xz - uSunD.xz * ((uSeaLevel - vTerrainWorldPos.y) / max(abs(uSunD.y), 0.35));
              float shaft = pow(clamp(0.5 + 0.28 * sin(beamProj.x * 0.58 + uTime * 0.42) + 0.22 * cos(beamProj.y * 0.64 - uTime * 0.36), 0.0, 1.0), 2.6);
              float beamAtten = exp(-camDist * 0.026) * clamp(uSunD.y + 0.25, 0.0, 1.0) * clamp(vVoxelLight.x, 0.1, 1.0);
              gl_FragColor.rgb += vec3(0.24, 0.68, 0.88) * shaft * beamAtten * 0.20;
            }
          }
          `
        )
        .replace('#include <fog_fragment>', '');
    };
    mat.needsUpdate = true;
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

  public getPerfStats(): WorldPerfStats {
    let activeSections = 0;
    for (const chunk of this.chunks.values()) {
      activeSections += chunk.getActiveSectionCount();
    }
    return {
      loadedChunks: this.chunks.size,
      activeSections,
      lodTiles: this.lodManager.getActiveTileCount(),
      genQueue: this.generationQueue.length,
      meshQueue: this.meshQueue.length,
      priorityQueue: this.priorityMeshQueue.length,
      pendingWorkers:
        this.pendingGenRequests.size +
        this.pendingMeshRequests.size +
        this.pendingLodRequests.size
    };
  }

  public setGraphicsPreset(preset: AnyGraphicsPreset) {
    const normalized = normalizeGraphicsPreset(preset);
    const cfg = GRAPHICS_PRESET_CONFIGS[normalized];

    const prevTerrainHasNormal = Boolean(this.terrainMaterial.normalMap);
    const prevTerrainHasRoughness = Boolean(this.terrainMaterial.roughnessMap);
    const prevTerrainHasMetalness = Boolean(this.terrainMaterial.metalnessMap);
    const prevCutoutHasNormal = Boolean(this.cutoutMaterial.normalMap);
    const prevCutoutHasRoughness = Boolean(this.cutoutMaterial.roughnessMap);
    const prevCutoutHasMetalness = Boolean(this.cutoutMaterial.metalnessMap);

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
    const W = TerrainGenerator.CHUNK_WIDTH;
    const D = TerrainGenerator.CHUNK_DEPTH;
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

          const cIdx = (wy * D + lz) * W + lx;
          const lByte = chunk.light[cIdx];
          const sky = (lByte >> 4) & 0xf;
          const blk = lByte & 0xf;
          const rgb16 = chunk.rgbLight[cIdx];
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
    if (!mat || mat.userData.__entityCohesionPatched) return mat;
    mat.userData.__entityCohesionPatched = true;
    const baseCacheKey = mat.customProgramCacheKey?.bind(mat);
    const baseOnBefore = mat.onBeforeCompile?.bind(mat);
    mat.customProgramCacheKey = () =>
      `voxel_entity_v1_${baseCacheKey ? baseCacheKey() : mat.type}`;
    mat.onBeforeCompile = (shader, renderer) => {
      baseOnBefore?.(shader, renderer);
      shader.uniforms.uSunDirection = SHARED_ENTITY_UNIFORMS.uSunDirection;
      shader.uniforms.uSunColor = SHARED_ENTITY_UNIFORMS.uSunColor;
      shader.uniforms.uSkyColor = SHARED_ENTITY_UNIFORMS.uSkyColor;
      shader.uniforms.uZenithColor = SHARED_ENTITY_UNIFORMS.uZenithColor;
      shader.uniforms.uHorizonColor = SHARED_ENTITY_UNIFORMS.uHorizonColor;
      shader.uniforms.uSunIntensity = SHARED_ENTITY_UNIFORMS.uSunIntensity;
      shader.uniforms.uFogRange = SHARED_ENTITY_UNIFORMS.uFogRange;
      shader.uniforms.uMistStrength = SHARED_ENTITY_UNIFORMS.uMistStrength;
      shader.uniforms.uRainIntensity = SHARED_ENTITY_UNIFORMS.uRainIntensity;
      shader.uniforms.uSeaLevel = SHARED_ENTITY_UNIFORMS.uSeaLevel;
      shader.uniforms.uUnderwater = SHARED_ENTITY_UNIFORMS.uUnderwater;
      shader.uniforms.uDetailLevel = SHARED_ENTITY_UNIFORMS.uDetailLevel;
      shader.uniforms.uShadowCoolness = SHARED_ENTITY_UNIFORMS.uShadowCoolness;
      shader.uniforms.uEntityLightGrid = SHARED_ENTITY_UNIFORMS.uEntityLightGrid;
      shader.uniforms.uEntityGridOrigin = SHARED_ENTITY_UNIFORMS.uEntityGridOrigin;

      shader.vertexShader = `
        varying vec3 vEntWorldPos;
        ${shader.vertexShader}
      `.replace(
        '#include <project_vertex>',
        `
        #include <project_vertex>
        vEntWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        `
      );

      shader.fragmentShader = `
        uniform vec3 uSunDirection;
        uniform vec3 uSunColor;
        uniform vec3 uSkyColor;
        uniform vec3 uZenithColor;
        uniform vec3 uHorizonColor;
        uniform float uSunIntensity;
        uniform float uFogRange;
        uniform float uMistStrength;
        uniform float uRainIntensity;
        uniform float uSeaLevel;
        uniform float uUnderwater;
        uniform float uDetailLevel;
        uniform float uShadowCoolness;
        uniform sampler2D uEntityLightGrid;
        uniform vec3 uEntityGridOrigin;
        varying vec3 vEntWorldPos;
        ${shader.fragmentShader}
      `
        .replace(
          '#include <lights_fragment_end>',
          `
          #include <lights_fragment_end>
          vec3 entGp = floor(vEntWorldPos + vec3(0.0, 0.25, 0.0) - uEntityGridOrigin);
          float entSky = 1.0;
          vec3 entBlk = vec3(0.0);
          if (entGp.x >= 0.0 && entGp.x < 32.0 && entGp.y >= 0.0 && entGp.y < 16.0 && entGp.z >= 0.0 && entGp.z < 32.0) {
            float dy = floor(entGp.y + 0.5);
            float tileX = mod(dy, 4.0);
            float tileY = floor(dy * 0.25);
            vec2 gUv = (vec2(tileX * 32.0 + entGp.x + 0.5, tileY * 32.0 + entGp.z + 0.5)) / 128.0;
            vec4 gSample = texture2D(uEntityLightGrid, gUv);
            entSky = mix(0.06, 1.0, gSample.a);
            entBlk = gSample.rgb;
          }
          reflectedLight.directDiffuse *= mix(0.20, 1.0, smoothstep(0.08, 0.45, entSky));
          reflectedLight.directSpecular *= mix(0.20, 1.0, smoothstep(0.08, 0.45, entSky));
          reflectedLight.indirectDiffuse *= mix(0.18, 1.0, entSky);
          if (entSky > 0.14 && uDetailLevel > 0.5) {
            vec3 entBounce = mix(uSkyColor, uHorizonColor, 0.38);
            reflectedLight.indirectDiffuse += diffuseColor.rgb * entBounce * uShadowCoolness * entSky;
          }
          reflectedLight.indirectDiffuse += diffuseColor.rgb * entBlk * 1.25;
          `
        )
        .replace(
          '#include <opaque_fragment>',
          `
          #include <opaque_fragment>
          #ifdef USE_FOG
            vec3 eViewVec = vEntWorldPos - cameraPosition;
            float eDist = length(eViewVec);
            vec3 eViewDir = eViewVec / max(eDist, 0.0001);
            vec3 eSunD = normalize(uSunDirection);
            if (uUnderwater < 0.5) {
              float eSkyEl = pow(1.0 - clamp(max(eViewDir.y, 0.0), 0.0, 1.0), 2.5);
              vec3 eFogCol = mix(uZenithColor, uHorizonColor, eSkyEl);
              float eScat = pow(max(dot(eViewDir, eSunD), 0.0), 5.0) * smoothstep(-0.18, 0.36, eSunD.y);
              eFogCol = mix(eFogCol, uSunColor, clamp(eScat * 0.48 * (1.0 - uRainIntensity * 0.72), 0.0, 0.58));
              float eDistFog = smoothstep(uFogRange * 0.40, uFogRange * 0.98, eDist);
              float eValley = exp(-max(0.0, vEntWorldPos.y - (uSeaLevel + 2.0)) * 0.14);
              float eMist = (1.0 - exp(-eDist * 0.015)) * eValley * uMistStrength;
              float eTotalFog = clamp(max(eDistFog, eMist * 0.62), 0.0, 1.0);
              gl_FragColor.rgb = mix(gl_FragColor.rgb, eFogCol, eTotalFog);
            } else {
              vec3 eTrans = exp(-vec3(0.072, 0.024, 0.016) * eDist);
              vec3 eWatScat = vec3(0.05, 0.34, 0.48) * mix(0.25, 1.0, clamp(uSunIntensity, 0.0, 1.0));
              float eScatMix = 1.0 - exp(-eDist * 0.038);
              gl_FragColor.rgb = mix(gl_FragColor.rgb * eTrans, eWatScat, eScatMix * 0.68);
            }
          #endif
          `
        )
        .replace('#include <fog_fragment>', '');
    };
    mat.needsUpdate = true;
    return mat;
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
    const nx = this.getChunk(cx - 1, cz);
    const px = this.getChunk(cx + 1, cz);
    const nz = this.getChunk(cx, cz - 1);
    const pz = this.getChunk(cx, cz + 1);
    return {
      nx: nx?.data,
      px: px?.data,
      nz: nz?.data,
      pz: pz?.data,
      nxLight: nx?.light,
      pxLight: px?.light,
      nzLight: nz?.light,
      pzLight: pz?.light,
      nxRgbLight: nx?.rgbLight,
      pxRgbLight: px?.rgbLight,
      nzRgbLight: nz?.rgbLight,
      pzRgbLight: pz?.rgbLight,
      nxBiomes: nx?.biomes,
      pxBiomes: px?.biomes,
      nzBiomes: nz?.biomes,
      pzBiomes: pz?.biomes
    };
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
      this.enqueuePriorityMesh(nb);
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

    const worker = this.workers[this.workerRoundRobin % this.workers.length];
    this.workerRoundRobin++;
    const requestId = this.nextRequestId++;

    this.pendingGenKeys.add(key);
    this.pendingGenRequests.set(requestId, {
      dimension: this.currentDimension,
      cx,
      cz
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

    const worker = this.workers[this.workerRoundRobin % this.workers.length];
    this.workerRoundRobin++;
    const requestId = this.nextRequestId++;

    const sectionMask = chunk.dirtySectionsMask || 0xff;
    chunk.isMeshing = true;
    this.pendingMeshRequests.set(requestId, {
      dimension: this.currentDimension,
      cx: chunk.chunkX,
      cz: chunk.chunkZ,
      meshVersion: chunk.meshVersion,
      priority
    });

    // Clone Uint8Arrays & rgbLight so main-thread world arrays stay intact while worker builds meshes zero-copy
    const dataCopy = chunk.data.slice();
    const lightCopy = chunk.light.slice();
    const rgbLightCopy = chunk.rgbLight.slice();
    const biomesCopy = chunk.biomes.slice();

    const nx = this.getChunk(chunk.chunkX - 1, chunk.chunkZ);
    const px = this.getChunk(chunk.chunkX + 1, chunk.chunkZ);
    const nz = this.getChunk(chunk.chunkX, chunk.chunkZ - 1);
    const pz = this.getChunk(chunk.chunkX, chunk.chunkZ + 1);

    const neighbors = extractNeighborBoundarySlabs({
      nx: nx?.data,
      px: px?.data,
      nz: nz?.data,
      pz: pz?.data,
      nxLight: nx?.light,
      pxLight: px?.light,
      nzLight: nz?.light,
      pzLight: pz?.light,
      nxRgbLight: nx?.rgbLight,
      pxRgbLight: px?.rgbLight,
      nzRgbLight: nz?.rgbLight,
      pzRgbLight: pz?.rgbLight,
      nxBiomes: nx?.biomes,
      pxBiomes: px?.biomes,
      nzBiomes: nz?.biomes,
      pzBiomes: pz?.biomes
    });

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
      neighbors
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

    this.chunkScanTimer = 0;
  }

  public updateAroundPlayer(playerX: number, playerZ: number, dt: number = 0.016) {
    this.update(dt);
    this.fluidSimulator.update(dt);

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

      this.generationQueue.sort((a, b) => {
        const distA = (a.cx - centerCX) * (a.cx - centerCX) + (a.cz - centerCZ) * (a.cz - centerCZ);
        const distB = (b.cx - centerCX) * (b.cx - centerCX) + (b.cz - centerCZ) * (b.cz - centerCZ);
        return distA - distB;
      });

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

      this.meshQueue.sort((a, b) => {
        const distA = (a.chunkX - centerCX) * (a.chunkX - centerCX) + (a.chunkZ - centerCZ) * (a.chunkZ - centerCZ);
        const distB = (b.chunkX - centerCX) * (b.chunkX - centerCX) + (b.chunkZ - centerCZ) * (b.chunkZ - centerCZ);
        return distA - distB;
      });
    }

    const useWorkers = this.workers.length > 0;
    if (useWorkers) {
      // 1. Always dispatch player/TNT/fluid priority dirty sections first
      let priorityDispatched = 0;
      while (this.priorityMeshQueue.length > 0 && priorityDispatched < 4 && this.pendingMeshRequests.size < 16) {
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

      // 2. Async Web Worker streaming pipeline: dispatch up to 4 generations & 4 background meshes per frame
      let genDispatched = 0;
      while (this.generationQueue.length > 0 && genDispatched < 4 && this.pendingGenRequests.size < 12) {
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
      while (this.meshQueue.length > 0 && meshDispatched < 4 && this.pendingMeshRequests.size < 12) {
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

      // Mount ready worker meshes (priority & nearest unmounted first)
      this.flushReadyMeshes(centerCX, centerCZ, 2);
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
      this.pendingLodRequests.size >= 8 ||
      this.pendingMeshRequests.size >= 10
    ) {
      return false;
    }
    const worker = this.workers[this.workerRoundRobin % this.workers.length];
    this.workerRoundRobin++;
    const requestId = this.nextRequestId++;
    this.pendingLodRequests.set(requestId, {
      tx,
      tz,
      dimension: this.currentDimension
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

  private flushReadyMeshes(centerCX: number, centerCZ: number, maxUploads: number = 2) {
    if (this.readyMeshQueue.length === 0) return;

    let hasPriority = false;
    if (this.readyMeshQueue.length > 1) {
      this.readyMeshQueue.sort((a, b) => {
        if (a.priority !== b.priority) return a.priority ? -1 : 1;
        const aUnmounted = a.chunk.hasMountedMesh() ? 0 : -10000;
        const bUnmounted = b.chunk.hasMountedMesh() ? 0 : -10000;
        const distA = aUnmounted + (a.chunk.chunkX - centerCX) ** 2 + (a.chunk.chunkZ - centerCZ) ** 2;
        const distB = bUnmounted + (b.chunk.chunkX - centerCX) ** 2 + (b.chunk.chunkZ - centerCZ) ** 2;
        return distA - distB;
      });
    }
    for (let i = 0; i < this.readyMeshQueue.length; i++) {
      if (this.readyMeshQueue[i].priority) {
        hasPriority = true;
        break;
      }
    }

    // Mount backlog briskly during initial spawn or priority blasts, otherwise cap uploads per frame
    const effectiveLimit = (hasPriority || this.readyMeshQueue.length > 14)
      ? Math.min(4, this.readyMeshQueue.length)
      : maxUploads;
    let mounted = 0;

    while (this.readyMeshQueue.length > 0 && mounted < effectiveLimit) {
      const entry = this.readyMeshQueue.shift()!;
      const chunk = entry.chunk;
      chunk.isMeshing = false;

      if (!this.chunks.has(this.getChunkKey(chunk.chunkX, chunk.chunkZ))) {
        continue;
      }

      if (chunk.meshVersion !== entry.meshVersion) {
        chunk.isDirty = true;
        if (entry.priority) {
          this.enqueuePriorityMesh(chunk);
        } else {
          this.enqueueChunkMesh(chunk);
        }
        continue;
      }

      if (entry.sectionsResult) {
        chunk.applySectionMeshes(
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
        chunk.applyMeshedBuffers(
          entry.mesh,
          this.terrainMaterial,
          this.cutoutMaterial,
          this.waterMaterial,
          entry.light,
          this.cutoutShadows,
          entry.rgbLight
        );
        chunk.addAllMeshesToScene(this.scene);
      }
      mounted++;
    }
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
    if (chunk.isLightDirty) {
      chunk.computeLighting(neighborData, this.hasSkyLight());
    }
    const mask = chunk.dirtySectionsMask || 0xff;
    const secRes = meshChunkSections(
      chunk.chunkX,
      chunk.chunkZ,
      chunk.data,
      chunk.light,
      chunk.biomes,
      neighborData,
      { smoothLighting: this.smoothLighting, seaLevel: TerrainGenerator.SEA_LEVEL, rgbLight: chunk.rgbLight },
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

    const initialY = this.getSafeSpawnHeight(targetX, targetZ);
    if (isOpenDrySpot(targetX, initialY, targetZ) && initialY >= TerrainGenerator.SEA_LEVEL + 3) {
      return { x: targetX, y: initialY, z: targetZ };
    }

    for (let r = 2; r <= 32; r += 2) {
      for (let dx = -r; dx <= r; dx += 2) {
        for (let dz = -r; dz <= r; dz += 2) {
          const testX = targetX + dx;
          const testZ = targetZ + dz;
          const y = this.getSafeSpawnHeight(testX, testZ);
          if (isOpenDrySpot(testX, y, testZ)) {
            return { x: testX, y, z: testZ };
          }
        }
      }
    }

    return { x: targetX, y: Math.max(initialY, TerrainGenerator.SEA_LEVEL + 2), z: targetZ };
  }

  public switchDimension(dim: WorkerDimension) {
    if (this.currentDimension === dim) return;

    for (const chunk of this.chunks.values()) {
      chunk.removeAllMeshesFromScene(this.scene);
    }

    this.meshQueue = [];
    this.priorityMeshQueue = [];
    this.readyMeshQueue = [];
    this.queuedKeys.clear();
    this.priorityQueuedKeys.clear();
    this.generationQueue = [];
    this.queuedGenKeys.clear();
    this.pendingLodRequests.clear();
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
      if (chunk.data[idx] !== block) {
        chunk.data[idx] = block;
        const y = Math.floor(idx / (TerrainGenerator.CHUNK_WIDTH * TerrainGenerator.CHUNK_DEPTH));
        chunk.markSectionDirty(y);
        count++;
      }
    }
    if (count > 0) {
      chunk.isModified = true;
      chunk.isLightDirty = true;
      chunk.meshVersion++;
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
            data: new Uint8Array(chunk.data),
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
    for (const worker of this.workers) {
      worker.terminate();
    }
    this.workers = [];
    this.pendingGenRequests.clear();
    this.pendingMeshRequests.clear();
    this.pendingLodRequests.clear();
    this.pendingGenKeys.clear();
    this.priorityMeshQueue = [];
    this.priorityQueuedKeys.clear();
    this.readyMeshQueue = [];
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
