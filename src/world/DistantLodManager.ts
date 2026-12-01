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

export class DistantLodManager {
  public group: THREE.Group = new THREE.Group();
  public lodRadiusChunks: number = 16;

  private tiles: Map<string, THREE.Mesh> = new Map();
  private queuedTiles: { tx: number; tz: number }[] = [];
  private queuedKeys: Set<string> = new Set();
  private pendingWorkerKeys: Set<string> = new Set();
  private material: THREE.MeshLambertMaterial;
  private lastScanTX: number = 999999;
  private lastScanTZ: number = 999999;
  private scanTimer: number = 0;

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
    uHorizonColor: { value: new THREE.Color(0x9bc8ff) }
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
    mat.customProgramCacheKey = () => 'horizon_lod_v1';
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

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
          attribute float aIsWater;
          varying vec3 vLodWorldPos;
          varying float vLodWater;
          `
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          vec4 lodWp = modelMatrix * vec4(transformed, 1.0);
          vLodWorldPos = lodWp.xyz;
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
          varying vec3 vLodWorldPos;
          varying float vLodWater;
          `
        )
        .replace(
          '#include <fog_fragment>',
          `
          vec2 deltaXZ = vLodWorldPos.xz - uPlayerPos.xz;
          float radialDist = length(deltaXZ);
          if (radialDist < uLodInnerRadius) {
            discard;
          }

          vec3 lodViewVec = vLodWorldPos - cameraPosition;
          float lodCamDist = length(lodViewVec);
          vec3 lodViewDir = lodViewVec / max(lodCamDist, 0.0001);
          vec3 sunD = normalize(uSunDirection);

          if (vLodWater > 0.5) {
            float fresnel = pow(1.0 - max(abs(lodViewDir.y), 0.0), 3.0);
            vec3 skyRefl = mix(uHorizonColor, uZenithColor, clamp(max(lodViewDir.y, 0.0) * 1.4, 0.0, 1.0));
            float glint = pow(max(dot(reflect(lodViewDir, vec3(0.0, 1.0, 0.0)), sunD), 0.0), 48.0);
            gl_FragColor.rgb = mix(gl_FragColor.rgb, linearToOutputTexel(vec4(skyRefl, 1.0)).rgb, fresnel * 0.55);
            gl_FragColor.rgb += linearToOutputTexel(vec4(uSunColor * glint * 0.35, 1.0)).rgb;
          }

          float skyElev = pow(1.0 - clamp(max(lodViewDir.y, 0.0), 0.0, 1.0), 2.5);
          vec3 aerialCol = mix(uZenithColor, uHorizonColor, skyElev);
          float sunScatter = pow(max(dot(lodViewDir, sunD), 0.0), 5.0) * smoothstep(-0.18, 0.36, sunD.y);
          aerialCol = mix(aerialCol, uSunColor, clamp(sunScatter * 0.48 * (1.0 - uRainIntensity * 0.72), 0.0, 0.58));

          float distFog = smoothstep(uFogRange * 0.24, uLodOuterRadius * 0.98, radialDist);
          float valleyBand = exp(-max(0.0, vLodWorldPos.y - (uSeaLevel + 2.0)) * 0.14);
          float valleyMist = (1.0 - exp(-lodCamDist * 0.012)) * valleyBand * uMistStrength;
          float totalFog = clamp(max(distFog, valleyMist * 0.58), 0.0, 1.0);
          gl_FragColor.rgb = mix(gl_FragColor.rgb, linearToOutputTexel(vec4(aerialCol, 1.0)).rgb, totalFog);
          `
        );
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

  public applyTileBuffers(buf: LodTileBuffers) {
    const key = this.getKey(buf.tx, buf.tz);
    this.pendingWorkerKeys.delete(key);
    this.queuedKeys.delete(key);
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
      return;
    }

    this.group.visible = true;
    this.uniforms.uLodInnerRadius.value = Math.max(16.0, (detailRadiusChunks - 1.5) * 16.0);
    this.uniforms.uLodOuterRadius.value = Math.max(
      this.uniforms.uLodInnerRadius.value + 32.0,
      this.lodRadiusChunks * 16.0
    );

    const centerTX = Math.floor(playerX / LOD_TILE_BLOCKS);
    const centerTZ = Math.floor(playerZ / LOD_TILE_BLOCKS);
    const tileRadius = Math.ceil(this.lodRadiusChunks / LOD_TILE_CHUNKS);
    this.scanTimer -= dt;

    if (centerTX !== this.lastScanTX || centerTZ !== this.lastScanTZ || this.scanTimer <= 0) {
      this.lastScanTX = centerTX;
      this.lastScanTZ = centerTZ;
      this.scanTimer = 0.45;

      const outerTileRadiusSq = tileRadius * tileRadius + 2;

      for (let dtx = -tileRadius; dtx <= tileRadius; dtx++) {
        for (let dtz = -tileRadius; dtz <= tileRadius; dtz++) {
          if (dtx * dtx + dtz * dtz > outerTileRadiusSq) continue;
          const tx = centerTX + dtx;
          const tz = centerTZ + dtz;
          const key = this.getKey(tx, tz);
          if (this.tiles.has(key) || this.queuedKeys.has(key) || this.pendingWorkerKeys.has(key)) {
            continue;
          }
          this.queuedKeys.add(key);
          this.queuedTiles.push({ tx, tz });
        }
      }

      // Unload out-of-range distant tiles cleanly
      const unloadTileRadiusSq = (tileRadius + 2) * (tileRadius + 2);
      for (const [key, mesh] of this.tiles.entries()) {
        const comma = key.indexOf(',');
        const tx = parseInt(key.slice(0, comma), 10);
        const tz = parseInt(key.slice(comma + 1), 10);
        const dtx = tx - centerTX;
        const dtz = tz - centerTZ;
        if (dtx * dtx + dtz * dtz > unloadTileRadiusSq) {
          this.group.remove(mesh);
          mesh.geometry.dispose();
          this.tiles.delete(key);
        }
      }

      this.queuedTiles.sort((a, b) => {
        const da = (a.tx - centerTX) ** 2 + (a.tz - centerTZ) ** 2;
        const db = (b.tx - centerTX) ** 2 + (b.tz - centerTZ) ** 2;
        return da - db;
      });
    }

    // Build / dispatch queued LOD tiles time-sliced
    let budget = dispatchWorker ? 6 : 3;
    while (this.queuedTiles.length > 0 && budget > 0) {
      const next = this.queuedTiles.shift()!;
      const key = this.getKey(next.tx, next.tz);
      this.queuedKeys.delete(key);
      if (this.tiles.has(key) || this.pendingWorkerKeys.has(key)) continue;

      if (dispatchWorker) {
        if (!dispatchWorker(next.tx, next.tz)) {
          this.queuedTiles.unshift(next);
          this.queuedKeys.add(key);
          break;
        }
        this.pendingWorkerKeys.add(key);
        budget--;
      } else {
        const buf = buildLodTileBuffers(next.tx, next.tz, generator);
        this.applyTileBuffers(buf);
        budget--;
      }
    }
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
    this.lastScanTX = 999999;
    this.lastScanTZ = 999999;
  }

  public dispose() {
    this.clear();
    this.material.dispose();
    this.group.parent?.remove(this.group);
  }
}
