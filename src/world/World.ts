import * as THREE from 'three';
import { Block, BLOCK_DEFS, TextureIndex } from './BlockTypes';
import { Chunk, CHUNK_VOLUME, CHUNK_COLUMN_AREA } from './Chunk';
import { TerrainGenerator } from './TerrainGenerator';
import { TextureAtlas } from '../textures/TextureAtlas';
import { FluidSimulator } from './FluidSimulator';
import { NeighborMeshData, ChunkMeshResult } from './ChunkMesher';
import {
  ChunkWorkerRequest,
  ChunkWorkerResponse,
  WorkerDimension
} from './ChunkWorker';
import {
  AnyGraphicsPreset,
  GRAPHICS_PRESET_CONFIGS,
  normalizeGraphicsPreset
} from '../config/GraphicsSettings';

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

export class World {
  public scene: THREE.Scene;
  public generator: TerrainGenerator;
  public atlas: TextureAtlas;
  public fluidSimulator: FluidSimulator;

  public overworldChunks: Map<string, Chunk> = new Map();
  public netherChunks: Map<string, Chunk> = new Map();
  public endChunks: Map<string, Chunk> = new Map();
  public currentDimension: WorkerDimension = 'overworld';
  public chunks: Map<string, Chunk> = this.overworldChunks;
  public renderDistance: number = 6;

  public smoothLighting: boolean = true;
  public waterShimmer: boolean = true;
  public cutoutShadows: boolean = false;

  // Time-sliced chunk meshing & generation queues + Web Worker pool
  private lastScanCX: number = 999999;
  private lastScanCZ: number = 999999;
  private chunkScanTimer: number = 0;
  private meshQueue: Chunk[] = [];
  private queuedKeys: Set<string> = new Set();
  private generationQueue: { cx: number; cz: number }[] = [];
  private queuedGenKeys: Set<string> = new Set();
  private pendingGenKeys: Set<string> = new Set();

  private workers: Worker[] = [];
  private workerRoundRobin: number = 0;
  private nextRequestId: number = 1;
  private pendingGenRequests: Map<number, { dimension: WorkerDimension; cx: number; cz: number }> = new Map();
  private pendingMeshRequests: Map<number, { dimension: WorkerDimension; cx: number; cz: number; meshVersion: number }> = new Map();
  private readyMeshQueue: { chunk: Chunk; mesh: ChunkMeshResult; light: Uint8Array; meshVersion: number }[] = [];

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
    { x: 0, y: 0, z: 0, distSq: Infinity }
  ];

  public terrainMaterial: THREE.MeshStandardMaterial;
  public cutoutMaterial: THREE.MeshStandardMaterial;
  public waterMaterial: THREE.MeshStandardMaterial;

  public waterUniforms: {
    uTime: { value: number };
    uShallowColor: { value: THREE.Color };
    uDeepColor: { value: THREE.Color };
    uFresnelColor: { value: THREE.Color };
    uCausticsIntensity: { value: number };
    uSunDirection: { value: THREE.Vector3 };
    uSunColor: { value: THREE.Color };
    uSkyColor: { value: THREE.Color };
    uHorizonColor: { value: THREE.Color };
    uSeaLevel: { value: number };
    uWaterShimmer: { value: number };
    uUnderwater: { value: number };
  };

  public terrainUniforms: {
    uTime: { value: number };
    uCausticsIntensity: { value: number };
    uSunDirection: { value: THREE.Vector3 };
    uSunColor: { value: THREE.Color };
    uSkyColor: { value: THREE.Color };
    uSunIntensity: { value: number };
    uSeaLevel: { value: number };
    uUnderwater: { value: number };
    uWaterTileRect: { value: THREE.Vector4 };
    uLavaTileRect: { value: THREE.Vector4 };
    uPortalTileRect: { value: THREE.Vector4 };
    uEndPortalTileRect: { value: THREE.Vector4 };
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

    const tileRectVec = (index: number) => {
      const [u0, v0, u1, v1] = TextureAtlas.getUV(index);
      return new THREE.Vector4(u0, v0, u1 - u0, v1 - v0);
    };

    this.waterUniforms = {
      uTime: { value: 0.0 },
      uShallowColor: { value: new THREE.Color(0x28d6e8) }, // crystal turquoise shallows
      uDeepColor: { value: new THREE.Color(0x0b397f) },    // deep sapphire ocean
      uFresnelColor: { value: new THREE.Color(0xd2edff) },  // glancing sky sheen
      uCausticsIntensity: { value: 1.0 },
      uSunDirection: { value: new THREE.Vector3(0.45, 0.85, 0.25).normalize() },
      uSunColor: { value: new THREE.Color(0xfff5dc) },
      uSkyColor: { value: new THREE.Color(0x8cb8ff) },
      uHorizonColor: { value: new THREE.Color(0xb8d7ff) },
      uSeaLevel: { value: TerrainGenerator.SEA_LEVEL },
      uWaterShimmer: { value: 1.0 },
      uUnderwater: { value: 0.0 }
    };

    this.terrainUniforms = {
      uTime: { value: 0.0 },
      uCausticsIntensity: { value: 1.0 },
      uSunDirection: { value: new THREE.Vector3(0.45, 0.85, 0.25).normalize() },
      uSunColor: { value: new THREE.Color(0xfff5dc) },
      uSkyColor: { value: new THREE.Color(0x8cb8ff) },
      uSunIntensity: { value: 1.0 },
      uSeaLevel: { value: TerrainGenerator.SEA_LEVEL },
      uUnderwater: { value: 0.0 },
      uWaterTileRect: { value: tileRectVec(TextureIndex.WATER) },
      uLavaTileRect: { value: tileRectVec(TextureIndex.LAVA) },
      uPortalTileRect: { value: tileRectVec(TextureIndex.PORTAL) },
      uEndPortalTileRect: { value: tileRectVec(TextureIndex.END_PORTAL) }
    };

    // Opaque terrain material with PBR normal/roughness/emissive maps
    this.terrainMaterial = new THREE.MeshStandardMaterial({
      map: this.atlas.texture,
      normalMap: this.atlas.normalTexture,
      normalScale: new THREE.Vector2(0.75, 0.75),
      roughnessMap: this.atlas.roughnessTexture,
      emissiveMap: this.atlas.emissiveTexture,
      emissive: new THREE.Color(0xffffff),
      emissiveIntensity: 1.35,
      vertexColors: true,
      roughness: 0.88,
      metalness: 0.04,
      alphaTest: 0.35,
      side: THREE.FrontSide
    });

    // Alpha-cutout material (DoubleSide for crossed plants, leaves, lanterns, torches)
    this.cutoutMaterial = new THREE.MeshStandardMaterial({
      map: this.atlas.texture,
      normalMap: this.atlas.normalTexture,
      normalScale: new THREE.Vector2(0.55, 0.55),
      roughnessMap: this.atlas.roughnessTexture,
      emissiveMap: this.atlas.emissiveTexture,
      emissive: new THREE.Color(0xffffff),
      emissiveIntensity: 1.45,
      vertexColors: true,
      roughness: 0.86,
      metalness: 0.02,
      alphaTest: 0.4,
      side: THREE.DoubleSide
    });

    // Translucent water, ice, glass, and portals material
    this.waterMaterial = new THREE.MeshStandardMaterial({
      map: this.atlas.texture,
      normalMap: this.atlas.normalTexture,
      normalScale: new THREE.Vector2(0.35, 0.35),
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

    this.initDynamicTorchLights();
    this.initWorkerPool();
  }

  private initDynamicTorchLights() {
    if (this.dynamicTorchLights.length > 0) return;
    for (let i = 0; i < 2; i++) {
      // Keep visible = true permanently and modulate intensity = 0 when idle so Three.js never recompiles shaders
      const light = new THREE.PointLight(0xffaa44, 0.0, 11, 1.6);
      light.visible = true;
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

      const dimMap = this.getChunkMapForDimension(meta.dimension);
      if (dimMap.has(key)) return;

      const chunk = new Chunk(meta.cx, meta.cz, msg.data, msg.biomes, msg.light);
      dimMap.set(key, chunk);
      this.invalidateChunkCache();

      // Re-mesh neighbors in active dimension for seam AO; only cascade full BFS relight when border has light emitters
      if (meta.dimension === this.currentDimension) {
        this.enqueueChunkMesh(chunk);
        const dirs = [[-1, 0], [1, 0], [0, -1], [0, 1]] as const;
        for (let i = 0; i < 4; i++) {
          const dx = dirs[i][0];
          const dz = dirs[i][1];
          const nb = dimMap.get(this.getChunkKey(meta.cx + dx, meta.cz + dz));
          if (nb && nb.mesh) {
            nb.isDirty = true;
            if (this.hasBorderLightEmitter(chunk, nb, dx, dz)) {
              nb.isLightDirty = true;
            }
            this.enqueueChunkMesh(nb);
          }
        }
      }
      return;
    }

    if (msg.type === 'meshed') {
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
          this.enqueueChunkMesh(chunk);
        }
        return;
      }

      // If dimension switched while worker was running, mark dirty cleanly instead of uploading to wrong scene
      if (meta.dimension !== this.currentDimension) {
        chunk.isMeshing = false;
        chunk.isDirty = true;
        return;
      }

      // Deduplicate any older queued mesh for the same chunk and buffer for paced GPU upload (max 2/frame)
      for (let i = this.readyMeshQueue.length - 1; i >= 0; i--) {
        if (this.readyMeshQueue[i].chunk === chunk) {
          this.readyMeshQueue.splice(i, 1);
        }
      }
      this.readyMeshQueue.push({
        chunk,
        mesh: msg.mesh,
        light: msg.light,
        meshVersion: meta.meshVersion
      });
    }
  }

  private getChunkMapForDimension(dim: WorkerDimension): Map<string, Chunk> {
    if (dim === 'nether') return this.netherChunks;
    if (dim === 'end') return this.endChunks;
    return this.overworldChunks;
  }

  private setupWaterMaterialShader() {
    this.waterMaterial.customProgramCacheKey = () => 'voxel_water_v3';
    this.waterMaterial.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = this.waterUniforms.uTime;
      shader.uniforms.uShallowColor = this.waterUniforms.uShallowColor;
      shader.uniforms.uDeepColor = this.waterUniforms.uDeepColor;
      shader.uniforms.uFresnelColor = this.waterUniforms.uFresnelColor;
      shader.uniforms.uCausticsIntensity = this.waterUniforms.uCausticsIntensity;
      shader.uniforms.uSunDirection = this.waterUniforms.uSunDirection;
      shader.uniforms.uSunColor = this.waterUniforms.uSunColor;
      shader.uniforms.uSkyColor = this.waterUniforms.uSkyColor;
      shader.uniforms.uHorizonColor = this.waterUniforms.uHorizonColor;
      shader.uniforms.uSeaLevel = this.waterUniforms.uSeaLevel;
      shader.uniforms.uWaterShimmer = this.waterUniforms.uWaterShimmer;
      shader.uniforms.uUnderwater = this.waterUniforms.uUnderwater;
      shader.uniforms.uWaterTileRect = this.terrainUniforms.uWaterTileRect;
      shader.uniforms.uPortalTileRect = this.terrainUniforms.uPortalTileRect;

      shader.vertexShader = `
        attribute vec2 aLight;
        attribute float aWaterDepth;
        uniform float uTime;
        uniform float uSeaLevel;
        varying vec3 vCustomWorldPosition;
        varying vec3 vCustomWorldNormal;
        varying vec2 vVoxelLight;
        varying float vWaterDepth;
        ${shader.vertexShader}
      `
        .replace(
          '#include <begin_vertex>',
          `
          #include <begin_vertex>
          vVoxelLight = aLight;
          vWaterDepth = aWaterDepth;
          // Subtle GPU vertex water surface ripple on top faces
          if (normal.y > 0.5 && aWaterDepth > 0.001) {
            float wave1 = sin(position.x * 1.45 + uTime * 2.2) * cos(position.z * 1.35 + uTime * 1.8);
            float wave2 = sin((position.x - position.z) * 2.4 - uTime * 2.9);
            transformed.y += (wave1 * 0.028 + wave2 * 0.014);
          }
          `
        )
        .replace(
          '#include <worldpos_vertex>',
          `
          #include <worldpos_vertex>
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
        uniform vec3 uHorizonColor;
        uniform float uSeaLevel;
        uniform float uWaterShimmer;
        uniform float uUnderwater;
        uniform vec4 uWaterTileRect;
        uniform vec4 uPortalTileRect;
        varying vec3 vCustomWorldPosition;
        varying vec3 vCustomWorldNormal;
        varying vec2 vVoxelLight;
        varying float vWaterDepth;
        ${shader.fragmentShader}
      `
        .replace(
          '#include <map_fragment>',
          `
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
          '#include <dithering_fragment>',
          `
          #include <dithering_fragment>
          if (vWaterDepth > 0.001) {
            vec3 V = normalize(cameraPosition - vCustomWorldPosition);
            vec3 N = normalize(vCustomWorldNormal);

            // Beer-Lambert depth tint from crystal turquoise shallows to sapphire ocean depth
            float depthFactor = clamp(vWaterDepth * 1.15 + max(0.0, uSeaLevel - vCustomWorldPosition.y) * 0.08, 0.0, 1.0);
            vec3 depthWaterCol = mix(uShallowColor, uDeepColor, depthFactor);
            float skyFade = mix(0.22, 1.0, vVoxelLight.x);

            if (uWaterShimmer < 0.05 && uUnderwater < 0.5) {
              // Fast lightweight water tint + Fresnel horizon reflection
              float cosTheta = clamp(dot(V, N), 0.0, 1.0);
              float fresnel = pow(1.0 - cosTheta, 3.2);
              vec3 litWater = mix(gl_FragColor.rgb, depthWaterCol * skyFade, 0.62);
              vec3 skyRefl = mix(uHorizonColor, uSkyColor, 0.45);
              litWater = mix(litWater, skyRefl, fresnel * 0.42);
              litWater += vec3(1.0, 0.58, 0.24) * (vVoxelLight.y * 0.35);

              gl_FragColor.rgb = litWater;
              gl_FragColor.a = clamp(0.46 + depthFactor * 0.26 + fresnel * 0.22, 0.45, 0.92);
            } else {
              float waveA = sin(vCustomWorldPosition.x * 2.4 + uTime * 2.5) * cos(vCustomWorldPosition.z * 2.4 + uTime * 2.0);
              float waveB = cos(vCustomWorldPosition.x * 4.1 - vCustomWorldPosition.z * 3.6 + uTime * 3.2);
              vec3 waveNormal = normalize(N + vec3(waveA * 0.11, 0.0, waveB * 0.11));

              // Analytic Sky-Horizon Fresnel reflection + warm sunset sheen along solar azimuth
              float cosTheta = clamp(dot(V, waveNormal), 0.0, 1.0);
              float fresnel = pow(1.0 - cosTheta, 3.5);
              vec3 reflDir = reflect(-V, waveNormal);
              vec3 sunD = normalize(uSunDirection);
              float reflElev = clamp(reflDir.y, 0.0, 1.0);
              vec3 gradSky = mix(uHorizonColor, uSkyColor, pow(reflElev, 0.65));
              float sunAzimuthGlow = pow(max(dot(reflDir, sunD), 0.0), 10.0) * smoothstep(-0.18, 0.35, sunD.y);
              vec3 skyRefl = mix(gradSky, uSunColor, clamp(sunAzimuthGlow * 0.68, 0.0, 0.8));

              // Sharp solar path glitter & specular glint across surface ripples
              vec3 H = normalize(sunD + V);
              float sunSpec = pow(max(dot(waveNormal, H), 0.0), 84.0) * max(0.0, sunD.y) * uWaterShimmer;

              // Animated caustics + delicate shoreline foam
              float c1 = sin(vCustomWorldPosition.x * 2.9 + uTime * 2.3) * cos(vCustomWorldPosition.z * 2.9 + uTime * 1.9);
              float c2 = cos(vCustomWorldPosition.x * 4.4 - vCustomWorldPosition.z * 4.2 - uTime * 2.8);
              float caustics = pow(clamp((c1 + c2) * 0.5 + 0.5, 0.0, 1.0), 3.0) * max(uCausticsIntensity, uUnderwater * 0.85);
              float foam = smoothstep(0.28, 0.05, vWaterDepth) * (0.25 + 0.2 * sin(vCustomWorldPosition.x * 5.0 + vCustomWorldPosition.z * 5.0 + uTime * 3.0));

              // Voxel sky/block illumination modulation
              vec3 litWater = mix(gl_FragColor.rgb, depthWaterCol * skyFade, 0.62);
              litWater = mix(litWater, skyRefl, fresnel * (0.48 + 0.22 * uWaterShimmer) * skyFade);
              litWater += vec3(0.42, 0.85, 0.98) * caustics * 0.18 * skyFade;
              litWater += uSunColor * sunSpec * 0.92;
              litWater = mix(litWater, vec3(0.92, 0.97, 1.0), clamp(foam, 0.0, 0.45) * skyFade);
              litWater += vec3(1.0, 0.58, 0.24) * (vVoxelLight.y * 0.35);

              if (uUnderwater > 0.5) {
                float viewDist = distance(cameraPosition, vCustomWorldPosition);
                float absorb = 1.0 - exp(-viewDist * 0.055);
                litWater = mix(litWater * vec3(0.75, 0.95, 1.05), vec3(0.07, 0.38, 0.52) * skyFade, absorb * 0.72);
                litWater += vec3(0.28, 0.82, 0.95) * caustics * 0.22 * skyFade;
              }

              gl_FragColor.rgb = litWater;
              gl_FragColor.a = clamp(0.46 + depthFactor * 0.26 + fresnel * 0.26 + foam * 0.2, 0.45, 0.94);
            }
          }
          `
        );
    };
    this.waterMaterial.needsUpdate = true;
  }

  private setupTerrainMaterialShader(mat: THREE.MeshStandardMaterial, variant: 'terrain' | 'cutout') {
    mat.customProgramCacheKey = () => `voxel_pbr_${variant}_v3`;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = this.terrainUniforms.uTime;
      shader.uniforms.uCausticsIntensity = this.terrainUniforms.uCausticsIntensity;
      shader.uniforms.uSunDirection = this.terrainUniforms.uSunDirection;
      shader.uniforms.uSunColor = this.terrainUniforms.uSunColor;
      shader.uniforms.uSkyColor = this.terrainUniforms.uSkyColor;
      shader.uniforms.uSunIntensity = this.terrainUniforms.uSunIntensity;
      shader.uniforms.uSeaLevel = this.terrainUniforms.uSeaLevel;
      shader.uniforms.uUnderwater = this.terrainUniforms.uUnderwater;
      shader.uniforms.uLavaTileRect = this.terrainUniforms.uLavaTileRect;

      shader.vertexShader = `
        attribute float aFoliage;
        attribute vec2 aLight;
        attribute vec4 aTileRect;
        uniform float uTime;
        varying vec2 vVoxelLight;
        varying vec4 vTileRect;
        varying vec2 vTiledUv;
        varying vec3 vTerrainWorldPos;
        ${shader.vertexShader}
      `
        .replace(
          '#include <uv_vertex>',
          `
          #include <uv_vertex>
          vVoxelLight = aLight;
          vTileRect = aTileRect;
          vTiledUv = uv;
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
          // Gentle organic wind swaying for leaves, flowers, tall grass, and crops
          if (aFoliage > 0.5) {
            float heightFactor = clamp(fract(position.y), 0.15, 1.0);
            float windPhase = uTime * 2.15 + position.x * 0.65 + position.z * 0.55;
            float sway = (sin(windPhase) * 0.042 + sin(windPhase * 2.3) * 0.012) * heightFactor;
            transformed.x += sway;
            transformed.z += sway * 0.65;
          }
          `
        )
        .replace(
          '#include <worldpos_vertex>',
          `
          #include <worldpos_vertex>
          vTerrainWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
          `
        );

      shader.fragmentShader = `
        uniform float uTime;
        uniform float uCausticsIntensity;
        uniform vec3 uSkyColor;
        uniform float uSunIntensity;
        uniform float uSeaLevel;
        uniform float uUnderwater;
        uniform vec4 uLavaTileRect;
        varying vec2 vVoxelLight;
        varying vec4 vTileRect;
        varying vec2 vTiledUv;
        varying vec3 vTerrainWorldPos;

        vec2 resolveAtlasUv(vec2 baseUv) {
          if (vTileRect.z > 0.001) {
            vec2 local = clamp(fract(vTiledUv), vec2(0.0015), vec2(0.9985));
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
          #ifdef USE_MAP
            vec2 resolvedMapUv = resolveAtlasUv(vMapUv);
            #ifdef texture2DGradEXT
              vec4 sampledDiffuseColor = vTileRect.z > 0.001
                ? texture2DGradEXT( map, resolvedMapUv, dFdx(vMapUv), dFdy(vMapUv) )
                : texture2D( map, resolvedMapUv );
            #else
              vec4 sampledDiffuseColor = texture2D( map, resolvedMapUv );
            #endif
            diffuseColor *= sampledDiffuseColor;
          #endif
          `
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `
          float roughnessFactor = roughness;
          #ifdef USE_ROUGHNESSMAP
            vec2 resolvedRoughUv = resolveAtlasUv(vRoughnessMapUv);
            #ifdef texture2DGradEXT
              vec4 texelRoughness = vTileRect.z > 0.001
                ? texture2DGradEXT( roughnessMap, resolvedRoughUv, dFdx(vRoughnessMapUv), dFdy(vRoughnessMapUv) )
                : texture2D( roughnessMap, resolvedRoughUv );
            #else
              vec4 texelRoughness = texture2D( roughnessMap, resolvedRoughUv );
            #endif
            roughnessFactor *= texelRoughness.g;
          #endif
          `
        )
        .replace(
          '#include <normal_fragment_maps>',
          `
          #ifdef USE_NORMALMAP_OBJECTSPACE
            normal = texture2D( normalMap, resolveAtlasUv(vNormalMapUv) ).xyz * 2.0 - 1.0;
            #ifdef FLIP_SIDED
              normal = - normal;
            #endif
            #ifdef DOUBLE_SIDED
              normal = normal * faceDirection;
            #endif
            normal = normalize( normalMatrix * normal );
          #elif defined( USE_NORMALMAP_TANGENTSPACE )
            vec2 resolvedNormUv = resolveAtlasUv(vNormalMapUv);
            #ifdef texture2DGradEXT
              vec3 mapN = (vTileRect.z > 0.001
                ? texture2DGradEXT( normalMap, resolvedNormUv, dFdx(vNormalMapUv), dFdy(vNormalMapUv) )
                : texture2D( normalMap, resolvedNormUv )).xyz * 2.0 - 1.0;
            #else
              vec3 mapN = texture2D( normalMap, resolvedNormUv ).xyz * 2.0 - 1.0;
            #endif
            mapN.xy *= normalScale;
            normal = normalize( tbn * mapN );
          #elif defined( USE_BUMPMAP )
            normal = perturbNormalArb( - vViewPosition, normal, dHdxy_fwd(), faceDirection );
          #endif
          `
        )
        .replace(
          '#include <emissivemap_fragment>',
          `
          #ifdef USE_EMISSIVEMAP
            vec2 resolvedEmissUv = resolveAtlasUv(vEmissiveMapUv);
            #ifdef texture2DGradEXT
              vec4 emissiveColor = vTileRect.z > 0.001
                ? texture2DGradEXT( emissiveMap, resolvedEmissUv, dFdx(vEmissiveMapUv), dFdy(vEmissiveMapUv) )
                : texture2D( emissiveMap, resolvedEmissUv );
            #else
              vec4 emissiveColor = texture2D( emissiveMap, resolvedEmissUv );
            #endif
            totalEmissiveRadiance *= emissiveColor.rgb;
          #endif
          `
        )
        .replace(
          '#include <lights_fragment_end>',
          `
          #include <lights_fragment_end>
          // Combine Three.js directional sun + shadow map with per-voxel skyLight & warm flickering blockLight
          bool hasVoxelLight = (vVoxelLight.x + vVoxelLight.y) > 0.001;
          float skyAtten = hasVoxelLight ? clamp(vVoxelLight.x, 0.04, 1.0) : 1.0;
          reflectedLight.directDiffuse *= skyAtten;
          reflectedLight.directSpecular *= skyAtten;
          reflectedLight.indirectDiffuse *= mix(0.14, 1.0, skyAtten);

          // Add warm flickering torch / lantern / lava / amethyst block light
          float flicker = 0.94 + 0.06 * sin(uTime * 11.0 + vTerrainWorldPos.x * 2.3 + vTerrainWorldPos.z * 3.1);
          float blkPower = pow(clamp(vVoxelLight.y, 0.0, 1.0), 1.45) * flicker;
          vec3 warmBlockLight = vec3(1.0, 0.58, 0.24) * blkPower * 1.15;
          reflectedLight.indirectDiffuse += diffuseColor.rgb * warmBlockLight;

          // Underwater caustics below SEA_LEVEL or when camera is submerged (works across ALL graphics presets)
          float causticStr = max(uCausticsIntensity, uUnderwater * 0.72);
          if ((uUnderwater > 0.5 || vTerrainWorldPos.y < uSeaLevel - 0.15) && skyAtten > 0.16 && causticStr > 0.01) {
            float subDepth = max(0.0, uSeaLevel - vTerrainWorldPos.y);
            float wDepth = uUnderwater > 0.5
              ? clamp(1.0 - subDepth / 22.0, 0.22, 1.0)
              : clamp(1.0 - subDepth / 18.0, 0.08, 1.0);
            float c1 = sin(vTerrainWorldPos.x * 1.35 + uTime * 1.35) * cos(vTerrainWorldPos.z * 1.35 + uTime * 1.05);
            float c2 = cos(vTerrainWorldPos.x * 2.15 - vTerrainWorldPos.z * 1.95 - uTime * 1.55);
            float caust = pow(clamp((c1 + c2) * 0.5 + 0.5, 0.0, 1.0), 2.8);
            float sunBoost = mix(0.28, 1.0, clamp(uSunIntensity, 0.0, 1.0));
            reflectedLight.indirectDiffuse += diffuseColor.rgb * vec3(0.32, 0.82, 0.98) * caust * wDepth * skyAtten * sunBoost * causticStr * (uUnderwater > 0.5 ? 0.58 : 0.42);
          }
          `
        )
        .replace(
          '#include <dithering_fragment>',
          `
          #include <dithering_fragment>
          if (uUnderwater > 0.5) {
            float camDist = distance(cameraPosition, vTerrainWorldPos);
            // Beer-Lambert wavelength-selective turquoise depth absorption on all graphics presets
            vec3 transmittance = exp(-vec3(0.072, 0.024, 0.016) * camDist);
            vec3 waterScatter = vec3(0.05, 0.34, 0.48) * mix(0.25, 1.0, clamp(uSunIntensity, 0.0, 1.0));
            float scatterMix = 1.0 - exp(-camDist * 0.038);
            gl_FragColor.rgb = mix(gl_FragColor.rgb * transmittance, waterScatter, scatterMix * 0.68);
          }
          `
        );
    };
    mat.needsUpdate = true;
  }

  public setCutoutShadows(enabled: boolean) {
    this.cutoutShadows = enabled;
    const updateMap = (map: Map<string, Chunk>) => {
      for (const chunk of map.values()) {
        if (chunk.cutoutMesh) {
          chunk.cutoutMesh.castShadow = enabled;
        }
      }
    };
    updateMap(this.overworldChunks);
    updateMap(this.netherChunks);
    updateMap(this.endChunks);
  }

  public setGraphicsPreset(preset: AnyGraphicsPreset) {
    const normalized = normalizeGraphicsPreset(preset);
    const cfg = GRAPHICS_PRESET_CONFIGS[normalized];

    if (normalized === 'ultra') {
      this.terrainMaterial.normalMap = this.atlas.normalTexture;
      this.terrainMaterial.roughnessMap = this.atlas.roughnessTexture;
      this.cutoutMaterial.normalMap = this.atlas.normalTexture;
      this.cutoutMaterial.roughnessMap = this.atlas.roughnessTexture;
      this.waterMaterial.roughness = 0.04;
      this.waterMaterial.metalness = 0.24;
      this.waterMaterial.opacity = 0.74;
      this.terrainMaterial.roughness = 0.84;
      this.terrainMaterial.metalness = 0.04;
      this.terrainMaterial.normalScale.set(0.85, 0.85);
      this.cutoutMaterial.normalScale.set(0.65, 0.65);
    } else if (normalized === 'high') {
      this.terrainMaterial.normalMap = this.atlas.normalTexture;
      this.terrainMaterial.roughnessMap = this.atlas.roughnessTexture;
      this.cutoutMaterial.normalMap = this.atlas.normalTexture;
      this.cutoutMaterial.roughnessMap = this.atlas.roughnessTexture;
      this.waterMaterial.roughness = 0.08;
      this.waterMaterial.metalness = 0.18;
      this.waterMaterial.opacity = 0.72;
      this.terrainMaterial.roughness = 0.88;
      this.terrainMaterial.metalness = 0.03;
      this.terrainMaterial.normalScale.set(0.75, 0.75);
      this.cutoutMaterial.normalScale.set(0.55, 0.55);
    } else if (normalized === 'medium') {
      this.terrainMaterial.normalMap = null;
      this.terrainMaterial.roughnessMap = null;
      this.cutoutMaterial.normalMap = null;
      this.cutoutMaterial.roughnessMap = null;
      this.waterMaterial.roughness = 0.14;
      this.waterMaterial.metalness = 0.08;
      this.waterMaterial.opacity = 0.68;
      this.terrainMaterial.roughness = 0.90;
      this.terrainMaterial.metalness = 0.01;
      this.terrainMaterial.normalScale.set(0.0, 0.0);
      this.cutoutMaterial.normalScale.set(0.0, 0.0);
    } else {
      this.terrainMaterial.normalMap = null;
      this.terrainMaterial.roughnessMap = null;
      this.cutoutMaterial.normalMap = null;
      this.cutoutMaterial.roughnessMap = null;
      this.waterMaterial.roughness = 0.24;
      this.waterMaterial.metalness = 0.0;
      this.waterMaterial.opacity = 0.64;
      this.terrainMaterial.roughness = 0.95;
      this.terrainMaterial.metalness = 0.0;
      this.terrainMaterial.normalScale.set(0.0, 0.0);
      this.cutoutMaterial.normalScale.set(0.0, 0.0);
    }

    this.setCutoutShadows(cfg.cutoutShadows);
    this.waterShimmer = cfg.waterShimmer;
    this.waterUniforms.uWaterShimmer.value = cfg.waterShimmer ? 1.0 : 0.0;
    this.waterUniforms.uCausticsIntensity.value = cfg.waterShimmer ? 1.0 : 0.25;
    this.terrainUniforms.uCausticsIntensity.value = cfg.waterShimmer ? 1.0 : 0.25;

    this.waterMaterial.needsUpdate = true;
    this.terrainMaterial.needsUpdate = true;
    this.cutoutMaterial.needsUpdate = true;
  }

  public setSmoothLighting(v: boolean) {
    if (this.smoothLighting === v) return;
    this.smoothLighting = v;
    for (const chunk of this.chunks.values()) {
      chunk.isDirty = true;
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
    this.waterMaterial.needsUpdate = true;
  }

  public updateShaders(
    timeSeconds: number,
    sunDir: THREE.Vector3,
    sunColor: THREE.Color,
    skyColor: THREE.Color,
    sunIntensity: number,
    isUnderwater: boolean = false,
    horizonColor?: THREE.Color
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
    } else {
      this.waterUniforms.uHorizonColor.value.copy(skyColor);
    }
    this.terrainUniforms.uSunIntensity.value = sunIntensity;
    const underwaterVal = isUnderwater ? 1.0 : 0.0;
    this.waterUniforms.uUnderwater.value = underwaterVal;
    this.terrainUniforms.uUnderwater.value = underwaterVal;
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

  public getOrCreateChunk(cx: number, cz: number): Chunk {
    const key = this.getChunkKey(cx, cz);
    let chunk = this.chunks.get(key);
    if (!chunk) {
      const biomes = new Uint8Array(CHUNK_COLUMN_AREA);
      const data = this.generator.generateChunkData(cx, cz, biomes);
      chunk = new Chunk(cx, cz, data, biomes);
      chunk.computeLighting(this.gatherNeighborLightData(cx, cz), this.hasSkyLight());
      this.chunks.set(key, chunk);
      this.lastChunkCX = cx;
      this.lastChunkCZ = cz;
      this.lastChunkDim = this.currentDimension;
      this.lastChunkRef = chunk;

      const neighbors = [
        this.getChunk(cx - 1, cz),
        this.getChunk(cx + 1, cz),
        this.getChunk(cx, cz - 1),
        this.getChunk(cx, cz + 1)
      ];
      for (const neighbor of neighbors) {
        if (neighbor && neighbor.mesh) {
          neighbor.isDirty = true;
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
      pzLight: pz?.light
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

  public setBlock(wx: number, wy: number, wz: number, block: Block): boolean {
    const bx = Math.floor(wx);
    const by = Math.floor(wy);
    const bz = Math.floor(wz);
    if (by < 0 || by >= TerrainGenerator.CHUNK_HEIGHT) return false;
    const cx = bx >> 4;
    const cz = bz >> 4;
    const lx = bx & 15;
    const lz = bz & 15;
    const chunk = this.getOrCreateChunk(cx, cz);
    chunk.setBlock(lx, by, lz, block);
    this.fluidSimulator.onBlockChanged(bx, by, bz, block);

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
      nb.isDirty = true;
      nb.isLightDirty = true;
      this.enqueueChunkMesh(nb);
    }

    // Immediate synchronous rebuild for edited chunk; neighbors use workers when active
    this.rebuildChunkMesh(chunk);
    if (this.workers.length === 0) {
      for (const nb of dirtyNeighbors) {
        this.rebuildChunkMesh(nb);
      }
    }
    return true;
  }

  public generateImmediateSpawnArea(centerCX: number = 0, centerCZ: number = 0) {
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        this.getOrCreateChunk(centerCX + dx, centerCZ + dz);
      }
    }
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const chunk = this.getChunk(centerCX + dx, centerCZ + dz);
        if (chunk) {
          chunk.isLightDirty = true;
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

  private dispatchChunkMeshWorker(chunk: Chunk): boolean {
    if (this.workers.length === 0 || chunk.isMeshing) return false;

    const worker = this.workers[this.workerRoundRobin % this.workers.length];
    this.workerRoundRobin++;
    const requestId = this.nextRequestId++;

    chunk.isMeshing = true;
    this.pendingMeshRequests.set(requestId, {
      dimension: this.currentDimension,
      cx: chunk.chunkX,
      cz: chunk.chunkZ,
      meshVersion: chunk.meshVersion
    });

    // Clone Uint8Arrays so main-thread world arrays stay intact while worker builds meshes zero-copy on its buffers
    const dataCopy = chunk.data.slice();
    const lightCopy = chunk.light.slice();
    const biomesCopy = chunk.biomes.slice();

    const nx = this.getChunk(chunk.chunkX - 1, chunk.chunkZ);
    const px = this.getChunk(chunk.chunkX + 1, chunk.chunkZ);
    const nz = this.getChunk(chunk.chunkX, chunk.chunkZ - 1);
    const pz = this.getChunk(chunk.chunkX, chunk.chunkZ + 1);

    const neighbors: NeighborMeshData = {
      nx: nx?.data.slice(),
      px: px?.data.slice(),
      nz: nz?.data.slice(),
      pz: pz?.data.slice(),
      nxLight: nx?.light.slice(),
      pxLight: px?.light.slice(),
      nzLight: nz?.light.slice(),
      pzLight: pz?.light.slice()
    };

    const transfers: Transferable[] = [dataCopy.buffer, lightCopy.buffer, biomesCopy.buffer];
    if (neighbors.nx) transfers.push(neighbors.nx.buffer);
    if (neighbors.px) transfers.push(neighbors.px.buffer);
    if (neighbors.nz) transfers.push(neighbors.nz.buffer);
    if (neighbors.pz) transfers.push(neighbors.pz.buffer);
    if (neighbors.nxLight) transfers.push(neighbors.nxLight.buffer);
    if (neighbors.pxLight) transfers.push(neighbors.pxLight.buffer);
    if (neighbors.nzLight) transfers.push(neighbors.nzLight.buffer);
    if (neighbors.pzLight) transfers.push(neighbors.pzLight.buffer);

    const req: ChunkWorkerRequest = {
      type: 'mesh',
      requestId,
      cx: chunk.chunkX,
      cz: chunk.chunkZ,
      meshVersion: chunk.meshVersion,
      dimension: this.currentDimension,
      smoothLighting: this.smoothLighting,
      computeLight: chunk.isLightDirty,
      data: dataCopy,
      light: lightCopy,
      biomes: biomesCopy,
      neighbors
    };

    worker.postMessage(req, transfers);
    return true;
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
          if (chunk.mesh) this.scene.remove(chunk.mesh);
          if (chunk.cutoutMesh) this.scene.remove(chunk.cutoutMesh);
          if (chunk.waterMesh) this.scene.remove(chunk.waterMesh);
          chunk.dispose();
          this.chunks.delete(key);
          this.queuedKeys.delete(key);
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
      // Async Web Worker pipeline: dispatch up to 4 generations & 4 meshes per frame with zero main-thread stutter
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
          if (this.dispatchChunkMeshWorker(chunk)) {
            meshDispatched++;
          }
        }
      }

      // Mount at most 2 ready worker meshes per frame (nearest first) to avoid GPU upload hitches
      this.flushReadyMeshes(centerCX, centerCZ, 2);
    } else {
      // Synchronous time-budgeted fallback when Workers are unavailable (e.g. Node tests)
      const frameStart = performance.now();
      const maxGenBudgetMs = 2.0;
      const maxMeshBudgetMs = 2.4;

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

    this.updateDynamicTorchLights(playerX, playerZ, dt);
  }

  private flushReadyMeshes(centerCX: number, centerCZ: number, maxUploads: number = 2) {
    if (this.readyMeshQueue.length === 0) return;

    if (this.readyMeshQueue.length > 1) {
      this.readyMeshQueue.sort((a, b) => {
        const aUnmounted = a.chunk.mesh ? 0 : -10000;
        const bUnmounted = b.chunk.mesh ? 0 : -10000;
        const distA = aUnmounted + (a.chunk.chunkX - centerCX) ** 2 + (a.chunk.chunkZ - centerCZ) ** 2;
        const distB = bUnmounted + (b.chunk.chunkX - centerCX) ** 2 + (b.chunk.chunkZ - centerCZ) ** 2;
        return distA - distB;
      });
    }

    // Mount backlog briskly during initial spawn, otherwise strictly cap uploads per frame
    const effectiveLimit = this.readyMeshQueue.length > 14 ? Math.min(4, this.readyMeshQueue.length) : maxUploads;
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
        this.enqueueChunkMesh(chunk);
        continue;
      }

      if (chunk.mesh) this.scene.remove(chunk.mesh);
      if (chunk.cutoutMesh) this.scene.remove(chunk.cutoutMesh);
      if (chunk.waterMesh) this.scene.remove(chunk.waterMesh);

      const { solid, cutout, water } = chunk.applyMeshedBuffers(
        entry.mesh,
        this.terrainMaterial,
        this.cutoutMaterial,
        this.waterMaterial,
        entry.light,
        this.cutoutShadows
      );

      if (solid) this.scene.add(solid);
      if (cutout) this.scene.add(cutout);
      if (water) this.scene.add(water);
      mounted++;
    }
  }

  private dynamicTorchLights: THREE.PointLight[] = [];
  private torchLightUpdateTimer: number = 0;

  private updateDynamicTorchLights(playerX: number, playerZ: number, dt: number) {
    this.torchLightUpdateTimer -= dt;
    if (this.torchLightUpdateTimer > 0) return;
    this.torchLightUpdateTimer = 0.25;

    this.initDynamicTorchLights();

    const centerCX = Math.floor(playerX) >> 4;
    const centerCZ = Math.floor(playerZ) >> 4;
    const maxRadiusSq = 14 * 14;

    const top0 = this.nearestTorchesScratch[0];
    const top1 = this.nearestTorchesScratch[1];
    top0.distSq = Infinity;
    top1.distSq = Infinity;

    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const chunk = this.getChunk(centerCX + dx, centerCZ + dz);
        if (!chunk || !chunk.torchPositions) continue;
        for (const pos of chunk.torchPositions) {
          const ddx = pos.x - playerX;
          const ddz = pos.z - playerZ;
          const dSq = ddx * ddx + ddz * ddz;
          if (dSq < maxRadiusSq) {
            if (dSq < top0.distSq) {
              top1.x = top0.x; top1.y = top0.y; top1.z = top0.z; top1.distSq = top0.distSq;
              top0.x = pos.x; top0.y = pos.y; top0.z = pos.z; top0.distSq = dSq;
            } else if (dSq < top1.distSq) {
              top1.x = pos.x; top1.y = pos.y; top1.z = pos.z; top1.distSq = dSq;
            }
          }
        }
      }
    }

    for (let i = 0; i < this.dynamicTorchLights.length; i++) {
      const light = this.dynamicTorchLights[i];
      const slot = this.nearestTorchesScratch[i];
      if (slot && slot.distSq < maxRadiusSq) {
        light.position.set(slot.x, slot.y, slot.z);
        light.intensity = 0.9;
      } else {
        // Keep visible = true permanently and zero intensity so WebGL never recompiles shaders
        light.intensity = 0.0;
      }
    }
  }

  public rebuildChunkMesh(chunk: Chunk) {
    if (chunk.mesh) this.scene.remove(chunk.mesh);
    if (chunk.cutoutMesh) this.scene.remove(chunk.cutoutMesh);
    if (chunk.waterMesh) this.scene.remove(chunk.waterMesh);

    const neighborData = this.gatherNeighborLightData(chunk.chunkX, chunk.chunkZ);
    const { solid, cutout, water } = chunk.buildMesh(
      this.terrainMaterial,
      this.waterMaterial,
      neighborData,
      this.cutoutMaterial,
      this.smoothLighting,
      this.hasSkyLight(),
      this.cutoutShadows
    );

    if (solid) this.scene.add(solid);
    if (cutout) this.scene.add(cutout);
    if (water) this.scene.add(water);
  }

  // Voxel Digital Differential Analyzer (DDA) raycasting
  public raycast(origin: THREE.Vector3, direction: THREE.Vector3, maxDistance: number = 6, includeFluids: boolean = false): RaycastHit {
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
        return {
          hit: true,
          block,
          pos: new THREE.Vector3(x, y, z),
          normal: new THREE.Vector3(nx, ny, nz),
          distance: dist
        };
      }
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
      if (chunk.mesh) this.scene.remove(chunk.mesh);
      if (chunk.cutoutMesh) this.scene.remove(chunk.cutoutMesh);
      if (chunk.waterMesh) this.scene.remove(chunk.waterMesh);
    }

    this.meshQueue = [];
    this.readyMeshQueue = [];
    this.queuedKeys.clear();
    this.generationQueue = [];
    this.queuedGenKeys.clear();
    this.fluidSimulator.clear();
    this.invalidateChunkCache();
    this.lastScanCX = 999999;
    this.lastScanCZ = 999999;

    this.currentDimension = dim;
    this.generator.dimension = dim;
    this.chunks = this.getChunkMapForDimension(dim);

    for (const chunk of this.chunks.values()) {
      if (chunk.mesh) this.scene.add(chunk.mesh);
      if (chunk.cutoutMesh) this.scene.add(chunk.cutoutMesh);
      if (chunk.waterMesh) this.scene.add(chunk.waterMesh);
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
    for (const entry of saved) {
      if (!entry || !(entry.data instanceof Uint8Array) || entry.data.length !== CHUNK_VOLUME) continue;
      const map = this.getChunkMapForDimension(entry.dimension);
      const key = this.getChunkKey(entry.cx, entry.cz);
      const biomes = entry.biomes && entry.biomes.length === CHUNK_COLUMN_AREA
        ? new Uint8Array(entry.biomes)
        : this.generator.generateChunkBiomes(entry.cx, entry.cz);
      const chunk = new Chunk(entry.cx, entry.cz, new Uint8Array(entry.data), biomes);
      chunk.isModified = true;
      chunk.isDirty = true;
      chunk.isLightDirty = true;
      map.set(key, chunk);
      if (entry.dimension === this.currentDimension) {
        this.enqueueChunkMesh(chunk);
      }
    }
  }

  public dispose() {
    for (const worker of this.workers) {
      worker.terminate();
    }
    this.workers = [];
    this.pendingGenRequests.clear();
    this.pendingMeshRequests.clear();
    this.pendingGenKeys.clear();
    this.readyMeshQueue = [];
    this.invalidateChunkCache();
    this.fluidSimulator.clear();

    for (const light of this.dynamicTorchLights) {
      this.scene.remove(light);
      light.dispose();
    }
    this.dynamicTorchLights = [];

    const disposeMap = (map: Map<string, Chunk>) => {
      for (const chunk of map.values()) {
        if (chunk.mesh) this.scene.remove(chunk.mesh);
        if (chunk.cutoutMesh) this.scene.remove(chunk.cutoutMesh);
        if (chunk.waterMesh) this.scene.remove(chunk.waterMesh);
        chunk.dispose();
      }
      map.clear();
    };

    disposeMap(this.overworldChunks);
    disposeMap(this.netherChunks);
    disposeMap(this.endChunks);

    this.terrainMaterial.dispose();
    this.cutoutMaterial.dispose();
    this.waterMaterial.dispose();
  }
}
