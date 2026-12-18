import * as THREE from 'three';
import { TerrainGenerator } from './TerrainGenerator';
import {
  LOD_TILE_CHUNKS,
  LOD_TILE_BLOCKS,
  LOD_GRID_DIVISIONS,
  LodTileBuffers,
  buildLodTileBuffers
} from './LodBuilder';
import type { WorkerDimension } from './ChunkWorker';

export { LOD_TILE_CHUNKS, LOD_TILE_BLOCKS, LOD_GRID_DIVISIONS, buildLodTileBuffers };
export type { LodTileBuffers };

export const MAX_LOD_TILE_APPLIES_PER_FRAME = 1;
export const MAX_LOD_WORKER_DISPATCHES_PER_FRAME = 2;
export const MAX_LOD_TILE_UNLOADS_PER_FRAME = 4;
export const LOD_SCAN_COOLDOWN_SEC = 0.25;

export interface LodPacingStats {
  dispatchesLastFrame: number;
  appliesLastFrame: number;
  unloadsLastFrame: number;
  queuedCount: number;
  readyCount: number;
}

export class DistantLodManager {
  public group: THREE.Group = new THREE.Group();
  public lodRadiusChunks: number = 16;
  public maxLodTileAppliesPerFrame: number = MAX_LOD_TILE_APPLIES_PER_FRAME;
  public maxLodWorkerDispatchesPerFrame: number = MAX_LOD_WORKER_DISPATCHES_PER_FRAME;
  public maxLodTileUnloadsPerFrame: number = MAX_LOD_TILE_UNLOADS_PER_FRAME;

  private tiles: Map<string, THREE.Mesh> = new Map();
  private queuedTiles: { tx: number; tz: number }[] = [];
  private queuedKeys: Set<string> = new Set();
  private pendingWorkerKeys: Set<string> = new Set();
  private readyTiles: LodTileBuffers[] = [];
  private readyKeys: Set<string> = new Set();
  private pendingUnloadKeys: string[] = [];
  private material: THREE.MeshLambertMaterial;
  private lastScanTX: number = 999999;
  private lastScanTZ: number = 999999;
  private scanTimer: number = 0;
  private scanCooldownTimer: number = 0;
  private pacingStats: LodPacingStats = {
    dispatchesLastFrame: 0,
    appliesLastFrame: 0,
    unloadsLastFrame: 0,
    queuedCount: 0,
    readyCount: 0
  };

  public uniforms = {
    uPlayerPos: { value: new THREE.Vector3() },
    uLodInnerRadius: { value: 72.0 },
    uLodOuterRadius: { value: 256.0 },
    uFogRange: { value: 248.0 },
    uMistStrength: { value: 0.35 },
    uRainIntensity: { value: 0.0 },
    uTime: { value: 0.0 },
    uSeaLevel: { value: TerrainGenerator.SEA_LEVEL },
    uSunDirection: { value: new THREE.Vector3(0.4, 0.85, 0.35) },
    uSunColor: { value: new THREE.Color(0xfff5e0) },
    uZenithColor: { value: new THREE.Color(0x3a7be0) },
    uHorizonColor: { value: new THREE.Color(0x9bc8ff) },
    uWaterShallowColor: { value: new THREE.Color(0x38e2eb) },
    uWaterDeepColor: { value: new THREE.Color(0x0a3b7a) }
  };

  constructor(scene?: THREE.Scene) {
    this.material = this.createLodMaterial();
    this.group.name = 'HorizonLodGroup';
    scene?.add(this.group);
  }

  private createLodMaterial(): THREE.MeshLambertMaterial {
    const mat = new THREE.MeshLambertMaterial({
      vertexColors: true,
      side: THREE.FrontSide
    });
    mat.customProgramCacheKey = () => 'horizon_lod_v3';
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uPlayerPos = this.uniforms.uPlayerPos;
      shader.uniforms.uLodInnerRadius = this.uniforms.uLodInnerRadius;
      shader.uniforms.uLodOuterRadius = this.uniforms.uLodOuterRadius;
      shader.uniforms.uFogRange = this.uniforms.uFogRange;
      shader.uniforms.uMistStrength = this.uniforms.uMistStrength;
      shader.uniforms.uRainIntensity = this.uniforms.uRainIntensity;
      shader.uniforms.uTime = this.uniforms.uTime;
      shader.uniforms.uSeaLevel = this.uniforms.uSeaLevel;
      shader.uniforms.uSunDirection = this.uniforms.uSunDirection;
      shader.uniforms.uSunColor = this.uniforms.uSunColor;
      shader.uniforms.uZenithColor = this.uniforms.uZenithColor;
      shader.uniforms.uHorizonColor = this.uniforms.uHorizonColor;
      shader.uniforms.uWaterShallowColor = this.uniforms.uWaterShallowColor;
      shader.uniforms.uWaterDeepColor = this.uniforms.uWaterDeepColor;

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
          attribute float aIsWater;
          varying vec3 vLodWorldPos;
          varying vec3 vLodWorldNormal;
          varying float vLodWater;
          `
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          vec4 lodWp = modelMatrix * vec4(transformed, 1.0);
          vLodWorldPos = lodWp.xyz;
          vLodWorldNormal = normalize(mat3(modelMatrix) * normal);
          vLodWater = aIsWater;
          `
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          uniform vec3 uPlayerPos;
          uniform float uLodInnerRadius;
          uniform float uLodOuterRadius;
          uniform float uFogRange;
          uniform float uMistStrength;
          uniform float uRainIntensity;
          uniform float uTime;
          uniform float uSeaLevel;
          uniform vec3 uSunDirection;
          uniform vec3 uSunColor;
          uniform vec3 uZenithColor;
          uniform vec3 uHorizonColor;
          uniform vec3 uWaterShallowColor;
          uniform vec3 uWaterDeepColor;
          varying vec3 vLodWorldPos;
          varying vec3 vLodWorldNormal;
          varying float vLodWater;

          float lodHash21(vec2 p) {
            p = fract(p * vec2(127.1, 311.7));
            p += dot(p, p + 34.23);
            return fract(p.x * p.y);
          }

          float lodNoise2(vec2 p) {
            vec2 i = floor(p);
            vec2 f = fract(p);
            vec2 u = f * f * (3.0 - 2.0 * f);
            return mix(
              mix(lodHash21(i), lodHash21(i + vec2(1.0, 0.0)), u.x),
              mix(lodHash21(i + vec2(0.0, 1.0)), lodHash21(i + vec2(1.0, 1.0)), u.x),
              u.y
            );
          }
          `
        )
        .replace(
          '#include <opaque_fragment>',
          `
          #include <opaque_fragment>
          vec2 deltaXZ = vLodWorldPos.xz - uPlayerPos.xz;
          float radialDist = length(deltaXZ);
          if (radialDist < uLodInnerRadius) {
            discard;
          }

          vec3 lodViewVec = vLodWorldPos - cameraPosition;
          float lodCamDist = length(lodViewVec);
          vec3 lodViewDir = lodViewVec / max(lodCamDist, 0.0001);
          vec3 sunD = normalize(uSunDirection);
          vec3 wNorm = normalize(vLodWorldNormal);

          if (vLodWater > 0.5) {
            // Distance-faded aperiodic wave ripples + Fresnel sky & sun shimmer (zero aliasing bands)
            vec2 wp = vLodWorldPos.xz;
            float rippleFade = 1.0 - smoothstep(130.0, 290.0, lodCamDist);
            float nA = lodNoise2(wp * 0.14 + vec2(uTime * 0.28, uTime * 0.16)) - 0.5;
            float nB = lodNoise2(wp * 0.31 - vec2(uTime * 0.21, -uTime * 0.19)) - 0.5;
            vec3 waterN = normalize(vec3(
              (nA * 0.055 + nB * 0.030) * rippleFade,
              1.0,
              (nB * 0.055 - nA * 0.030) * rippleFade
            ));
            float cosV = clamp(dot(-lodViewDir, waterN), 0.0, 1.0);
            float fresnel = 0.022 + 0.978 * pow(1.0 - cosV, 4.2);
            vec3 reflDir = reflect(lodViewDir, waterN);
            vec3 skyRefl = mix(uHorizonColor, uZenithColor, clamp(max(reflDir.y, 0.0) * 0.85, 0.0, 1.0));
            float sunGlint = pow(max(dot(reflDir, sunD), 0.0), 72.0) * smoothstep(-0.08, 0.35, sunD.y) * (1.0 - uRainIntensity * 0.72);
            float moonGlint = pow(max(dot(reflDir, -sunD), 0.0), 56.0) * smoothstep(-0.04, -0.22, sunD.y) * smoothstep(0.02, 0.35, -sunD.y) * (1.0 - uRainIntensity * 0.78);
            float lodDayVis = mix(0.11, 1.0, smoothstep(-0.20, 0.24, sunD.y));
            gl_FragColor.rgb = mix(gl_FragColor.rgb, uWaterDeepColor * lodDayVis, 0.38);
            gl_FragColor.rgb = mix(gl_FragColor.rgb, skyRefl, clamp(fresnel * 0.80, 0.0, 0.90));
            gl_FragColor.rgb += uSunColor * sunGlint * 0.68;
            gl_FragColor.rgb += vec3(0.76, 0.88, 1.0) * moonGlint * 0.36;
          } else {
            // Crisp alpine voxel relief: blend screen-space geometric face normal 45% with vertex normal
            vec3 faceCross = cross(dFdx(vLodWorldPos), dFdy(vLodWorldPos));
            vec3 geoNorm = length(faceCross) > 1e-5 ? normalize(faceCross) : wNorm;
            vec3 ridgeNorm = normalize(mix(wNorm, geoNorm, 0.45));

            // Quantized micro-voxel foliage/soil variation + crisp geological rock cliff strata
            vec2 microCell = floor(vLodWorldPos.xz * 0.5);
            float voxelGrain = (lodHash21(microCell) - 0.5) * 0.12;
            float canopySpeckle = floor(lodNoise2(vLodWorldPos.xz * 0.18) * 4.0 - 1.5) * 0.042 * smoothstep(0.50, 0.88, ridgeNorm.y);
            float slopeFactor = smoothstep(0.38, 0.82, 1.0 - max(ridgeNorm.y, 0.0));
            float strataWave = sin(vLodWorldPos.y * 1.15 + lodNoise2(vLodWorldPos.xz * 0.10) * 4.2);
            float strata = sign(strataWave) * pow(max(abs(strataWave), 1e-4), 0.72);
            float rockCrevice = strata * 0.105 * slopeFactor;
            float ridgeSun = clamp(dot(ridgeNorm, normalize(vec3(0.55, 0.72, 0.42))) * 0.14 + 0.90, 0.72, 1.08);
            float ridgeAO = clamp(0.84 + 0.16 * ridgeNorm.y, 0.70, 1.06) * ridgeSun;

            // Fade micro grain smoothly beyond 320m to prevent moire
            float detailFade = 1.0 - smoothstep(140.0, 360.0, lodCamDist);
            gl_FragColor.rgb *= ridgeAO + (voxelGrain + canopySpeckle + rockCrevice) * detailFade;
          }

          float skyElev = pow(1.0 - clamp(max(lodViewDir.y, 0.0), 0.0, 1.0), 2.5);
          vec3 aerialCol = mix(uZenithColor, uHorizonColor, skyElev);
          float sunScatter = pow(max(dot(lodViewDir, sunD), 0.0), 5.0) * smoothstep(-0.18, 0.36, sunD.y);
          aerialCol = mix(aerialCol, uSunColor, clamp(sunScatter * 0.45 * (1.0 - uRainIntensity * 0.72), 0.0, 0.55));

          float distFog = smoothstep(uFogRange * 0.40, uLodOuterRadius * 0.99, radialDist);
          float valleyBand = exp(-max(0.0, vLodWorldPos.y - (uSeaLevel + 2.0)) * 0.14);
          float valleyMist = (1.0 - exp(-lodCamDist * 0.012)) * valleyBand * uMistStrength;
          float totalFog = clamp(max(distFog, valleyMist * 0.58), 0.0, 1.0);
          gl_FragColor.rgb = mix(gl_FragColor.rgb, aerialCol, totalFog);
          `
        )
        .replace('#include <fog_fragment>', '');
    };
    mat.needsUpdate = true;
    return mat;
  }

  private getKey(tx: number, tz: number): string {
    return `${tx},${tz}`;
  }

  public getActiveTileCount(): number {
    return this.group.visible ? this.tiles.size : 0;
  }

  public setLodRadiusChunks(radiusChunks: number) {
    this.lodRadiusChunks = Math.max(0, Math.min(32, Math.round(radiusChunks)));
    if (this.lodRadiusChunks <= 0) {
      this.clear();
    }
  }

  public clearPendingWorker(tx: number, tz: number) {
    this.pendingWorkerKeys.delete(this.getKey(tx, tz));
  }

  public getPacingStats(): LodPacingStats {
    return {
      dispatchesLastFrame: this.pacingStats.dispatchesLastFrame,
      appliesLastFrame: this.pacingStats.appliesLastFrame,
      unloadsLastFrame: this.pacingStats.unloadsLastFrame,
      queuedCount: this.queuedTiles.length,
      readyCount: this.readyTiles.length
    };
  }

  public enqueueReadyTileBuffers(buf: LodTileBuffers) {
    const key = this.getKey(buf.tx, buf.tz);
    this.pendingWorkerKeys.delete(key);
    this.queuedKeys.delete(key);
    if (this.lodRadiusChunks <= 0) return;

    if (this.readyKeys.has(key)) {
      for (let i = 0; i < this.readyTiles.length; i++) {
        if (this.readyTiles[i].tx === buf.tx && this.readyTiles[i].tz === buf.tz) {
          this.readyTiles[i] = buf;
          return;
        }
      }
    }
    this.readyKeys.add(key);
    this.readyTiles.push(buf);
  }

  public applyTileBuffers(buf: LodTileBuffers) {
    const key = this.getKey(buf.tx, buf.tz);
    this.pendingWorkerKeys.delete(key);
    this.queuedKeys.delete(key);
    this.readyKeys.delete(key);
    if (this.lodRadiusChunks <= 0) return;

    const prev = this.tiles.get(key);
    if (prev) {
      this.group.remove(prev);
      prev.geometry.dispose();
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(buf.positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(buf.normals, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(buf.colors, 3));
    geo.setAttribute('aIsWater', new THREE.BufferAttribute(buf.isWater, 1));
    geo.setIndex(new THREE.BufferAttribute(buf.indices, 1));
    geo.computeBoundingSphere();

    const mesh = new THREE.Mesh(geo, this.material);
    mesh.receiveShadow = false;
    mesh.castShadow = false;
    mesh.frustumCulled = true;
    mesh.renderOrder = -4;

    this.tiles.set(key, mesh);
    this.group.add(mesh);
  }

  public updateShaders(
    timeSec: number,
    playerX: number,
    playerY: number,
    playerZ: number,
    sunDir: THREE.Vector3,
    sunColor: THREE.Color,
    zenithColor: THREE.Color,
    horizonColor: THREE.Color,
    fogRange: number,
    mistStrength: number,
    rainIntensity: number
  ) {
    this.uniforms.uTime.value = timeSec;
    this.uniforms.uPlayerPos.value.set(playerX, playerY, playerZ);
    this.uniforms.uSunDirection.value.copy(sunDir);
    this.uniforms.uSunColor.value.copy(sunColor);
    this.uniforms.uZenithColor.value.copy(zenithColor);
    this.uniforms.uHorizonColor.value.copy(horizonColor);
    this.uniforms.uFogRange.value = fogRange;
    this.uniforms.uMistStrength.value = mistStrength;
    this.uniforms.uRainIntensity.value = rainIntensity;
  }

  public updateAroundPlayer(
    playerX: number,
    playerZ: number,
    detailRadiusChunks: number,
    generator: TerrainGenerator,
    dimension: WorkerDimension,
    dt: number = 0.016,
    dispatchWorker?: (tx: number, tz: number) => boolean
  ) {
    if (dimension !== 'overworld' || this.lodRadiusChunks <= detailRadiusChunks + 1) {
      this.group.visible = false;
      this.pacingStats.dispatchesLastFrame = 0;
      this.pacingStats.appliesLastFrame = 0;
      this.pacingStats.unloadsLastFrame = 0;
      this.pacingStats.queuedCount = this.queuedTiles.length;
      this.pacingStats.readyCount = this.readyTiles.length;
      return;
    }

    this.group.visible = true;
    this.uniforms.uLodInnerRadius.value = Math.max(12.0, (detailRadiusChunks - 0.55) * 16.0);
    this.uniforms.uLodOuterRadius.value = Math.max(
      this.uniforms.uLodInnerRadius.value + 32.0,
      this.lodRadiusChunks * 16.0
    );

    const centerTX = Math.floor(playerX / LOD_TILE_BLOCKS);
    const centerTZ = Math.floor(playerZ / LOD_TILE_BLOCKS);
    const tileRadius = Math.ceil(this.lodRadiusChunks / LOD_TILE_CHUNKS);
    const outerTileRadiusSq = tileRadius * tileRadius + 2;
    const unloadTileRadiusSq = (tileRadius + 2) * (tileRadius + 2);

    this.scanTimer -= dt;
    this.scanCooldownTimer -= dt;

    const isFirstScan = this.lastScanTX === 999999 && this.lastScanTZ === 999999;
    const movedTile = centerTX !== this.lastScanTX || centerTZ !== this.lastScanTZ;

    if (isFirstScan || this.scanTimer <= 0 || (movedTile && this.scanCooldownTimer <= 0)) {
      this.lastScanTX = centerTX;
      this.lastScanTZ = centerTZ;
      this.scanTimer = 0.45;
      this.scanCooldownTimer = LOD_SCAN_COOLDOWN_SEC;

      for (let dtx = -tileRadius; dtx <= tileRadius; dtx++) {
        for (let dtz = -tileRadius; dtz <= tileRadius; dtz++) {
          if (dtx * dtx + dtz * dtz > outerTileRadiusSq) continue;
          const tx = centerTX + dtx;
          const tz = centerTZ + dtz;
          const key = this.getKey(tx, tz);
          if (
            this.tiles.has(key) ||
            this.queuedKeys.has(key) ||
            this.pendingWorkerKeys.has(key) ||
            this.readyKeys.has(key)
          ) {
            continue;
          }
          this.queuedKeys.add(key);
          this.queuedTiles.push({ tx, tz });
        }
      }

      // Prune stale queued tiles that moved out of range during rapid travel
      if (this.queuedTiles.length > 0) {
        let write = 0;
        for (let i = 0; i < this.queuedTiles.length; i++) {
          const item = this.queuedTiles[i];
          const dtx = item.tx - centerTX;
          const dtz = item.tz - centerTZ;
          if (dtx * dtx + dtz * dtz <= unloadTileRadiusSq) {
            this.queuedTiles[write++] = item;
          } else {
            this.queuedKeys.delete(this.getKey(item.tx, item.tz));
          }
        }
        this.queuedTiles.length = write;
      }

      // Mark out-of-range tiles for time-sliced unloading
      this.pendingUnloadKeys.length = 0;
      for (const key of this.tiles.keys()) {
        const comma = key.indexOf(',');
        const tx = parseInt(key.slice(0, comma), 10);
        const tz = parseInt(key.slice(comma + 1), 10);
        const dtx = tx - centerTX;
        const dtz = tz - centerTZ;
        if (dtx * dtx + dtz * dtz > unloadTileRadiusSq) {
          this.pendingUnloadKeys.push(key);
        }
      }

      if (this.queuedTiles.length > 1) {
        this.queuedTiles.sort((a, b) => {
          const da = (a.tx - centerTX) ** 2 + (a.tz - centerTZ) ** 2;
          const db = (b.tx - centerTX) ** 2 + (b.tz - centerTZ) ** 2;
          return da - db;
        });
      }
    }

    // 1. Time-sliced out-of-range tile disposal
    let unloads = 0;
    const unloadLimit = Math.max(0, this.maxLodTileUnloadsPerFrame);
    while (this.pendingUnloadKeys.length > 0 && unloads < unloadLimit) {
      const key = this.pendingUnloadKeys.pop()!;
      const mesh = this.tiles.get(key);
      if (!mesh) continue;
      const comma = key.indexOf(',');
      const tx = parseInt(key.slice(0, comma), 10);
      const tz = parseInt(key.slice(comma + 1), 10);
      const dtx = tx - centerTX;
      const dtz = tz - centerTZ;
      if (dtx * dtx + dtz * dtz > unloadTileRadiusSq) {
        this.group.remove(mesh);
        mesh.geometry.dispose();
        this.tiles.delete(key);
        unloads++;
      }
    }

    // 2. Paced buffered worker tile mounts
    let applies = 0;
    const applyLimit = Math.max(0, this.maxLodTileAppliesPerFrame);
    if (this.readyTiles.length > 1) {
      this.readyTiles.sort((a, b) => {
        const da = (a.tx - centerTX) ** 2 + (a.tz - centerTZ) ** 2;
        const db = (b.tx - centerTX) ** 2 + (b.tz - centerTZ) ** 2;
        return da - db;
      });
    }
    while (this.readyTiles.length > 0 && applies < applyLimit) {
      const buf = this.readyTiles.shift()!;
      const key = this.getKey(buf.tx, buf.tz);
      this.readyKeys.delete(key);
      const dtx = buf.tx - centerTX;
      const dtz = buf.tz - centerTZ;
      if (dtx * dtx + dtz * dtz > unloadTileRadiusSq) {
        continue;
      }
      this.applyTileBuffers(buf);
      applies++;
    }

    // 3. Paced worker dispatch or sync LOD tile build & mount
    let dispatches = 0;
    if (dispatchWorker) {
      let dispatchBudget = Math.max(0, this.maxLodWorkerDispatchesPerFrame);
      while (this.queuedTiles.length > 0 && dispatchBudget > 0) {
        const next = this.queuedTiles.shift()!;
        const key = this.getKey(next.tx, next.tz);
        this.queuedKeys.delete(key);
        if (this.tiles.has(key) || this.pendingWorkerKeys.has(key) || this.readyKeys.has(key)) {
          continue;
        }
        if (!dispatchWorker(next.tx, next.tz)) {
          this.queuedTiles.unshift(next);
          this.queuedKeys.add(key);
          break;
        }
        this.pendingWorkerKeys.add(key);
        dispatches++;
        dispatchBudget--;
      }
    } else {
      let syncBudget = Math.max(0, applyLimit - applies);
      while (this.queuedTiles.length > 0 && syncBudget > 0) {
        const next = this.queuedTiles.shift()!;
        const key = this.getKey(next.tx, next.tz);
        this.queuedKeys.delete(key);
        if (this.tiles.has(key) || this.pendingWorkerKeys.has(key) || this.readyKeys.has(key)) {
          continue;
        }
        const buf = buildLodTileBuffers(next.tx, next.tz, generator);
        this.applyTileBuffers(buf);
        applies++;
        syncBudget--;
      }
    }

    this.pacingStats.dispatchesLastFrame = dispatches;
    this.pacingStats.appliesLastFrame = applies;
    this.pacingStats.unloadsLastFrame = unloads;
    this.pacingStats.queuedCount = this.queuedTiles.length;
    this.pacingStats.readyCount = this.readyTiles.length;
  }

  public clear() {
    for (const mesh of this.tiles.values()) {
      this.group.remove(mesh);
      mesh.geometry.dispose();
    }
    this.tiles.clear();
    this.queuedTiles = [];
    this.queuedKeys.clear();
    this.pendingWorkerKeys.clear();
    this.readyTiles = [];
    this.readyKeys.clear();
    this.pendingUnloadKeys = [];
    this.lastScanTX = 999999;
    this.lastScanTZ = 999999;
    this.scanTimer = 0;
    this.scanCooldownTimer = 0;
    this.pacingStats.dispatchesLastFrame = 0;
    this.pacingStats.appliesLastFrame = 0;
    this.pacingStats.unloadsLastFrame = 0;
    this.pacingStats.queuedCount = 0;
    this.pacingStats.readyCount = 0;
  }

  public dispose() {
    this.clear();
    this.material.dispose();
    this.group.parent?.remove(this.group);
  }
}
