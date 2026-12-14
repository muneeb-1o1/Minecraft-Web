import * as THREE from 'three';
import { World } from '../world/World';
import { Block, ItemId } from '../world/BlockTypes';
import { BiomeType } from '../world/TerrainGenerator';

export type ParticleKind =
  | 'smoke'
  | 'ember'
  | 'petal'
  | 'firefly'
  | 'debris'
  | 'dust'
  | 'crit'
  | 'splash'
  | 'pollen'
  | 'bubble'
  | 'mist';

export interface EmitterSource {
  pos: THREE.Vector3;
  type: 'torch' | 'furnace' | 'campfire' | 'lantern';
  timer: number;
}

export interface ParticleView {
  kind: ParticleKind;
  position: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
  maxAge: number;
}

const MAX_PARTICLES = 1800;

const KIND_SMOKE = 0;
const KIND_EMBER = 1;
const KIND_PETAL = 2;
const KIND_FIREFLY = 3;
const KIND_DEBRIS = 4;
const KIND_DUST = 5;
const KIND_CRIT = 6;
const KIND_SPLASH = 7;
const KIND_POLLEN = 8;
const KIND_BUBBLE = 9;
const KIND_MIST = 10;

const KIND_NAMES: readonly ParticleKind[] = [
  'smoke',
  'ember',
  'petal',
  'firefly',
  'debris',
  'dust',
  'crit',
  'splash',
  'pollen',
  'bubble',
  'mist'
];

/**
 * ParticleEmitterSystem:
 * GPU-instanced atmospheric & gameplay particle engine powered by a single THREE.InstancedMesh.
 * Zero per-particle geometry/material/rAF allocations.
 */
export class ParticleEmitterSystem {
  public group: THREE.Group;
  public instancedMesh: THREE.InstancedMesh;
  private scene: THREE.Scene;
  private sharedGeometry: THREE.BoxGeometry;
  private sharedMaterial: THREE.MeshBasicMaterial;

  public emitters: Map<string, EmitterSource> = new Map();

  // Compatibility views (kept synchronized only if inspected via getters or direct legacy tests)
  private activeCount: number = 0;

  // Flat Structure-of-Arrays pool for zero-GC particle simulation
  private kind = new Uint8Array(MAX_PARTICLES);
  private px = new Float32Array(MAX_PARTICLES);
  private py = new Float32Array(MAX_PARTICLES);
  private pz = new Float32Array(MAX_PARTICLES);
  private vx = new Float32Array(MAX_PARTICLES);
  private vy = new Float32Array(MAX_PARTICLES);
  private vz = new Float32Array(MAX_PARTICLES);
  private rx = new Float32Array(MAX_PARTICLES);
  private ry = new Float32Array(MAX_PARTICLES);
  private rz = new Float32Array(MAX_PARTICLES);
  private rvx = new Float32Array(MAX_PARTICLES);
  private rvy = new Float32Array(MAX_PARTICLES);
  private rvz = new Float32Array(MAX_PARTICLES);
  private age = new Float32Array(MAX_PARTICLES);
  private maxAge = new Float32Array(MAX_PARTICLES);
  private baseScale = new Float32Array(MAX_PARTICLES);
  private targetScale = new Float32Array(MAX_PARTICLES);
  private seed = new Float32Array(MAX_PARTICLES);
  private swaySpeed = new Float32Array(MAX_PARTICLES);
  private swayAmount = new Float32Array(MAX_PARTICLES);
  private baseR = new Float32Array(MAX_PARTICLES);
  private baseG = new Float32Array(MAX_PARTICLES);
  private baseB = new Float32Array(MAX_PARTICLES);

  private scanTimer: number = 0;
  private scanSliceIndex: number = 0;
  private biomeCheckTimer: number = 0;
  private cachedBiome: BiomeType = BiomeType.PLAINS;
  private prevActiveCount: number = 0;
  private heldTorchTimer: number = 0;
  private ambientTimer: number = 0;
  private fireflyTimer: number = 0;
  private pollenTimer: number = 0;
  private sandTimer: number = 0;
  private mistTimer: number = 0;
  private waterfallAnchorPos: THREE.Vector3 | null = null;
  private waterfallScanCooldown: number = 0;
  private elapsedSeconds: number = 0;

  public spawnSprintDust(x: number, y: number, z: number, vx: number, vy: number, vz: number) {
    this.allocateParticle(
      KIND_DUST,
      x, y, z,
      vx, vy, vz,
      0.35 + Math.random() * 0.15,
      0.065 * (0.8 + Math.random() * 0.4),
      0.025,
      0xffffff,
      2.0,
      0.04,
      0
    );
  }

  public spawnBurst(
    x: number,
    y: number,
    z: number,
    colorHex: number,
    count: number,
    opts?: {
      speed?: number;
      size?: number;
      maxAge?: number;
      upwardBias?: number;
      spread?: number;
      kind?: 'smoke' | 'ember' | 'debris' | 'dust' | 'crit';
    }
  ) {
    const kName = opts?.kind ?? 'debris';
    const kindCode = kName === 'smoke'
      ? KIND_SMOKE
      : kName === 'ember'
      ? KIND_EMBER
      : kName === 'dust'
      ? KIND_DUST
      : kName === 'crit'
      ? KIND_CRIT
      : KIND_DEBRIS;
    const speed = opts?.speed ?? 4.5;
    const size = opts?.size ?? 0.12;
    const maxAge = opts?.maxAge ?? 0.65;
    const upwardBias = opts?.upwardBias ?? 1.5;
    const spread = opts?.spread ?? 0.45;

    for (let i = 0; i < count; i++) {
      const px = x + (Math.random() - 0.5) * spread;
      const py = y + (Math.random() - 0.5) * spread;
      const pz = z + (Math.random() - 0.5) * spread;
      const vx = (Math.random() - 0.5) * speed * 2.0;
      const vy = upwardBias + Math.random() * speed;
      const vz = (Math.random() - 0.5) * speed * 2.0;
      const s = size * (0.7 + Math.random() * 0.6);
      this.allocateParticle(
        kindCode,
        px, py, pz,
        vx, vy, vz,
        maxAge * (0.75 + Math.random() * 0.5),
        s,
        s * 0.2,
        colorHex,
        2.5,
        0.08,
        6.0
      );
    }
  }

  // Reusable scratch math objects (zero allocations per frame)
  private dummyMatrix: THREE.Matrix4 = new THREE.Matrix4();
  private dummyPos: THREE.Vector3 = new THREE.Vector3();
  private dummyQuat: THREE.Quaternion = new THREE.Quaternion();
  private dummyEuler: THREE.Euler = new THREE.Euler();
  private dummyScale: THREE.Vector3 = new THREE.Vector3();
  private dummyColor: THREE.Color = new THREE.Color();
  private tempRight: THREE.Vector3 = new THREE.Vector3();
  private tempVec: THREE.Vector3 = new THREE.Vector3();

  private static readonly SMOKE_COLORS = [0x888888, 0x9e9e9e, 0xb5b5b5, 0x7a7a7a, 0xc2c2c2];
  private static readonly EMBER_COLORS = [0xffaa11, 0xff7700, 0xffcc33, 0xff5500, 0xffe066];
  private static readonly PETAL_COLORS = [0xf7a8c8, 0xffc6df, 0xf28bb5, 0xffdde9, 0xeb78a8];
  private static readonly FIREFLY_COLORS = [0xd8ff66, 0xffee77, 0xb8ff55, 0xfff394];
  private static readonly CRIT_COLORS = [0xffdd33, 0xffbb00, 0xffffff, 0xff9900];
  private static readonly SPLASH_COLORS = [0x99ccff, 0xcce6ff, 0x73b2ff, 0xffffff];
  private static readonly POLLEN_COLORS = [0xfff49a, 0xf9d86c, 0xffb8d4, 0xc4f5ff, 0xffffff];
  private static readonly SAND_COLORS = [0xe8d094, 0xd9bc78, 0xcf9b5e, 0xf2dfad];
  private static readonly BUBBLE_COLORS = [0xc9f4ff, 0xe8fbff, 0x8ae2ff];
  private static readonly MIST_COLORS = [0xdcf6ff, 0xf0fbff, 0xb8ecff];

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.group = new THREE.Group();
    this.group.name = 'ParticleEmitterGroup';

    this.sharedGeometry = new THREE.BoxGeometry(1, 1, 1);
    this.sharedMaterial = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.92,
      depthWrite: false
    });

    this.instancedMesh = new THREE.InstancedMesh(this.sharedGeometry, this.sharedMaterial, MAX_PARTICLES);
    this.instancedMesh.name = 'InstancedParticles';
    this.instancedMesh.count = 0;
    this.instancedMesh.frustumCulled = false;
    this.instancedMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

    // Initialize instanceColor buffer upfront
    const initColor = new THREE.Color(0xffffff);
    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.instancedMesh.setColorAt(i, initColor);
    }
    if (this.instancedMesh.instanceColor) {
      this.instancedMesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
      this.instancedMesh.instanceColor.needsUpdate = true;
    }

    this.group.add(this.instancedMesh);
    this.scene.add(this.group);
  }

  public get particleCount(): number {
    return this.activeCount;
  }

  private getKey(x: number, y: number, z: number): string {
    return `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
  }

  public registerEmitter(pos: THREE.Vector3, type: 'torch' | 'furnace' | 'campfire' | 'lantern') {
    const key = this.getKey(pos.x, pos.y, pos.z);
    if (this.emitters.has(key)) return;
    this.emitters.set(key, {
      pos: new THREE.Vector3(Math.floor(pos.x) + 0.5, Math.floor(pos.y), Math.floor(pos.z) + 0.5),
      type,
      timer: Math.random() * 0.2
    });
  }

  public unregisterEmitter(pos: THREE.Vector3) {
    const key = this.getKey(pos.x, pos.y, pos.z);
    this.emitters.delete(key);
  }

  private allocateParticle(
    kindCode: number,
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    maxAge: number,
    startScale: number,
    endScale: number,
    colorHex: number,
    swaySpeed: number = 0,
    swayAmount: number = 0,
    rotSpeed: number = 0
  ): number {
    let idx = this.activeCount;
    if (idx >= MAX_PARTICLES) {
      // Recycle oldest-feeling slot smoothly when saturated
      idx = Math.floor(Math.random() * MAX_PARTICLES);
    } else {
      this.activeCount++;
    }

    this.kind[idx] = kindCode;
    this.px[idx] = x;
    this.py[idx] = y;
    this.pz[idx] = z;
    this.vx[idx] = vx;
    this.vy[idx] = vy;
    this.vz[idx] = vz;
    this.rx[idx] = Math.random() * Math.PI * 2;
    this.ry[idx] = Math.random() * Math.PI * 2;
    this.rz[idx] = Math.random() * Math.PI * 2;
    this.rvx[idx] = (Math.random() - 0.5) * rotSpeed;
    this.rvy[idx] = (Math.random() - 0.5) * rotSpeed;
    this.rvz[idx] = (Math.random() - 0.5) * rotSpeed;
    this.age[idx] = 0;
    this.maxAge[idx] = maxAge;
    this.baseScale[idx] = startScale;
    this.targetScale[idx] = endScale;
    this.seed[idx] = Math.random() * Math.PI * 2;
    this.swaySpeed[idx] = swaySpeed;
    this.swayAmount[idx] = swayAmount;

    this.dummyColor.setHex(colorHex);
    this.baseR[idx] = this.dummyColor.r;
    this.baseG[idx] = this.dummyColor.g;
    this.baseB[idx] = this.dummyColor.b;

    return idx;
  }

  private removeParticleAt(idx: number) {
    const last = this.activeCount - 1;
    if (idx !== last) {
      this.kind[idx] = this.kind[last];
      this.px[idx] = this.px[last];
      this.py[idx] = this.py[last];
      this.pz[idx] = this.pz[last];
      this.vx[idx] = this.vx[last];
      this.vy[idx] = this.vy[last];
      this.vz[idx] = this.vz[last];
      this.rx[idx] = this.rx[last];
      this.ry[idx] = this.ry[last];
      this.rz[idx] = this.rz[last];
      this.rvx[idx] = this.rvx[last];
      this.rvy[idx] = this.rvy[last];
      this.rvz[idx] = this.rvz[last];
      this.age[idx] = this.age[last];
      this.maxAge[idx] = this.maxAge[last];
      this.baseScale[idx] = this.baseScale[last];
      this.targetScale[idx] = this.targetScale[last];
      this.seed[idx] = this.seed[last];
      this.swaySpeed[idx] = this.swaySpeed[last];
      this.swayAmount[idx] = this.swayAmount[last];
      this.baseR[idx] = this.baseR[last];
      this.baseG[idx] = this.baseG[last];
      this.baseB[idx] = this.baseB[last];
    }
    this.activeCount--;
  }

  public spawnSmoke(pos: THREE.Vector3, upwardSpeedMultiplier: number = 1.0, scaleMultiplier: number = 1.0): ParticleView {
    const col = ParticleEmitterSystem.SMOKE_COLORS[Math.floor(Math.random() * ParticleEmitterSystem.SMOKE_COLORS.length)];
    const size = 0.06 * scaleMultiplier;
    const x = pos.x + (Math.random() - 0.5) * 0.12;
    const y = pos.y + (Math.random() - 0.5) * 0.06;
    const z = pos.z + (Math.random() - 0.5) * 0.12;
    const vx = (Math.random() - 0.5) * 0.15;
    const vy = (0.75 + Math.random() * 0.55) * upwardSpeedMultiplier;
    const vz = (Math.random() - 0.5) * 0.15;
    const life = 0.95 + Math.random() * 0.55;

    this.allocateParticle(
      KIND_SMOKE,
      x, y, z,
      vx, vy, vz,
      life,
      size,
      size * (2.1 + Math.random() * 0.7),
      col,
      3.5 + Math.random() * 2.0,
      0.18 + Math.random() * 0.14,
      2.0
    );

    return {
      kind: 'smoke',
      position: new THREE.Vector3(x, y, z),
      vel: new THREE.Vector3(vx, vy, vz),
      age: 0,
      maxAge: life
    };
  }

  public spawnEmber(pos: THREE.Vector3, speedMultiplier: number = 1.0): ParticleView {
    const col = ParticleEmitterSystem.EMBER_COLORS[Math.floor(Math.random() * ParticleEmitterSystem.EMBER_COLORS.length)];
    const x = pos.x + (Math.random() - 0.5) * 0.14;
    const y = pos.y + Math.random() * 0.08;
    const z = pos.z + (Math.random() - 0.5) * 0.14;
    const vx = (Math.random() - 0.5) * 0.65;
    const vy = (1.1 + Math.random() * 1.1) * speedMultiplier;
    const vz = (Math.random() - 0.5) * 0.65;
    const life = 0.35 + Math.random() * 0.32;

    this.allocateParticle(
      KIND_EMBER,
      x, y, z,
      vx, vy, vz,
      life,
      0.042,
      0.008,
      col,
      6.0,
      0.08,
      6.0
    );

    return {
      kind: 'ember',
      position: new THREE.Vector3(x, y, z),
      vel: new THREE.Vector3(vx, vy, vz),
      age: 0,
      maxAge: life
    };
  }

  public spawnEmbers(pos: THREE.Vector3, count: number = 6, speedMultiplier: number = 1.0) {
    for (let i = 0; i < count; i++) {
      this.spawnEmber(pos, speedMultiplier);
    }
  }

  public spawnCherryPetal(center: THREE.Vector3) {
    const col = ParticleEmitterSystem.PETAL_COLORS[Math.floor(Math.random() * ParticleEmitterSystem.PETAL_COLORS.length)];
    const x = center.x + (Math.random() - 0.5) * 20.0;
    const y = center.y + 3.0 + Math.random() * 9.0;
    const z = center.z + (Math.random() - 0.5) * 20.0;
    this.allocateParticle(
      KIND_PETAL,
      x, y, z,
      0.35 + (Math.random() - 0.5) * 0.3,
      -(0.55 + Math.random() * 0.45),
      (Math.random() - 0.5) * 0.35,
      3.5 + Math.random() * 2.5,
      0.08,
      0.03,
      col,
      2.2 + Math.random() * 1.5,
      0.65 + Math.random() * 0.45,
      3.5
    );
  }

  public spawnFirefly(center: THREE.Vector3) {
    const col = ParticleEmitterSystem.FIREFLY_COLORS[Math.floor(Math.random() * ParticleEmitterSystem.FIREFLY_COLORS.length)];
    const x = center.x + (Math.random() - 0.5) * 22.0;
    const y = center.y + (Math.random() - 0.2) * 4.5;
    const z = center.z + (Math.random() - 0.5) * 22.0;
    this.allocateParticle(
      KIND_FIREFLY,
      x, y, z,
      (Math.random() - 0.5) * 0.45,
      (Math.random() - 0.5) * 0.25,
      (Math.random() - 0.5) * 0.45,
      2.6 + Math.random() * 2.4,
      0.055,
      0.055,
      col,
      2.5 + Math.random() * 2.0,
      0.35,
      0
    );
  }

  public spawnBlockBreakParticles(pos: THREE.Vector3, colorHex: number | number[], count: number = 18) {
    const palette = Array.isArray(colorHex) ? colorHex : [colorHex];
    for (let i = 0; i < count; i++) {
      const col = palette[Math.floor(Math.random() * palette.length)];
      const size = 0.055 + Math.random() * 0.04;
      this.allocateParticle(
        KIND_DEBRIS,
        pos.x + 0.15 + Math.random() * 0.7,
        pos.y + 0.15 + Math.random() * 0.7,
        pos.z + 0.15 + Math.random() * 0.7,
        (Math.random() - 0.5) * 4.2,
        1.8 + Math.random() * 2.8,
        (Math.random() - 0.5) * 4.2,
        0.55 + Math.random() * 0.35,
        size,
        size * 0.15,
        col,
        0,
        0,
        14.0
      );
    }
  }

  public spawnDust(pos: THREE.Vector3, count: number = 8, colorHex: number = 0xcccccc) {
    for (let i = 0; i < count; i++) {
      const size = 0.05 + Math.random() * 0.035;
      this.allocateParticle(
        KIND_DUST,
        pos.x + (Math.random() - 0.5) * 0.5,
        pos.y + Math.random() * 0.25,
        pos.z + (Math.random() - 0.5) * 0.5,
        (Math.random() - 0.5) * 1.1,
        0.45 + Math.random() * 0.85,
        (Math.random() - 0.5) * 1.1,
        0.45 + Math.random() * 0.3,
        size,
        size * 1.8,
        colorHex,
        3.0,
        0.15,
        2.5
      );
    }
  }

  public spawnCritStars(pos: THREE.Vector3, count: number = 14) {
    for (let i = 0; i < count; i++) {
      const col = ParticleEmitterSystem.CRIT_COLORS[Math.floor(Math.random() * ParticleEmitterSystem.CRIT_COLORS.length)];
      this.allocateParticle(
        KIND_CRIT,
        pos.x + (Math.random() - 0.5) * 0.6,
        pos.y + 0.8 + Math.random() * 0.6,
        pos.z + (Math.random() - 0.5) * 0.6,
        (Math.random() - 0.5) * 4.2,
        2.0 + Math.random() * 3.0,
        (Math.random() - 0.5) * 4.2,
        0.42 + Math.random() * 0.15,
        0.075,
        0.01,
        col,
        0,
        0,
        16.0
      );
    }
  }

  public spawnWaterSplash(pos: THREE.Vector3, count: number = 12) {
    for (let i = 0; i < count; i++) {
      const col = ParticleEmitterSystem.SPLASH_COLORS[Math.floor(Math.random() * ParticleEmitterSystem.SPLASH_COLORS.length)];
      this.allocateParticle(
        KIND_SPLASH,
        pos.x + (Math.random() - 0.5) * 0.55,
        pos.y + 0.05 + Math.random() * 0.2,
        pos.z + (Math.random() - 0.5) * 0.55,
        (Math.random() - 0.5) * 2.5,
        1.6 + Math.random() * 2.3,
        (Math.random() - 0.5) * 2.5,
        0.40 + Math.random() * 0.22,
        0.05,
        0.015,
        col,
        0,
        0,
        10.0
      );
    }
  }

  public spawnTorchParticles(pos: THREE.Vector3) {
    this.tempVec.set(pos.x, pos.y + 0.68, pos.z);
    this.spawnSmoke(this.tempVec, 0.9, 0.85);
    if (Math.random() < 0.65) {
      this.spawnEmber(this.tempVec, 0.9);
    }
  }

  public spawnCampfireParticles(pos: THREE.Vector3) {
    this.tempVec.set(pos.x, pos.y + 0.45, pos.z);
    this.spawnSmoke(this.tempVec, 1.35, 1.4);
    if (Math.random() < 0.45) {
      this.spawnSmoke(this.tempVec, 1.1, 1.1);
    }
    this.spawnEmber(this.tempVec, 1.4);
    if (Math.random() < 0.55) {
      this.spawnEmber(this.tempVec, 1.2);
    }
  }

  public spawnPollen(playerPos: THREE.Vector3) {
    const col = ParticleEmitterSystem.POLLEN_COLORS[Math.floor(Math.random() * ParticleEmitterSystem.POLLEN_COLORS.length)];
    const angle = Math.random() * Math.PI * 2;
    const dist = 2.0 + Math.random() * 11.0;
    const isButterfly = Math.random() < 0.22;
    const size = isButterfly ? 0.055 : (0.025 + Math.random() * 0.015);
    this.allocateParticle(
      KIND_POLLEN,
      playerPos.x + Math.cos(angle) * dist,
      playerPos.y - 0.6 + Math.random() * 2.2,
      playerPos.z + Math.sin(angle) * dist,
      (Math.random() - 0.5) * (isButterfly ? 0.65 : 0.25),
      isButterfly ? (0.12 + Math.random() * 0.2) : (0.04 + Math.random() * 0.08),
      (Math.random() - 0.5) * (isButterfly ? 0.65 : 0.25),
      isButterfly ? (3.2 + Math.random() * 1.8) : (2.6 + Math.random() * 1.6),
      size,
      size * 0.85,
      col,
      isButterfly ? 6.0 : 1.5,
      isButterfly ? 0.72 : 0.35,
      isButterfly ? 3.8 : 2.1
    );
  }

  public spawnSandMote(playerPos: THREE.Vector3) {
    const col = ParticleEmitterSystem.SAND_COLORS[Math.floor(Math.random() * ParticleEmitterSystem.SAND_COLORS.length)];
    const angle = Math.random() * Math.PI * 2;
    const dist = 1.5 + Math.random() * 12.0;
    const size = 0.04 + Math.random() * 0.03;
    this.allocateParticle(
      KIND_POLLEN,
      playerPos.x + Math.cos(angle) * dist,
      playerPos.y + 0.1 + Math.random() * 1.8,
      playerPos.z + Math.sin(angle) * dist,
      1.6 + Math.random() * 1.4,
      (Math.random() - 0.35) * 0.18,
      0.55 + Math.random() * 0.65,
      1.6 + Math.random() * 1.2,
      size,
      size * 0.65,
      col,
      3.5,
      0.22,
      3.0
    );
  }

  public spawnWaterfallMist(pos: THREE.Vector3) {
    const col = ParticleEmitterSystem.MIST_COLORS[Math.floor(Math.random() * ParticleEmitterSystem.MIST_COLORS.length)];
    const size = 0.09 + Math.random() * 0.06;
    this.allocateParticle(
      KIND_MIST,
      pos.x + (Math.random() - 0.5) * 0.9,
      pos.y + Math.random() * 0.5,
      pos.z + (Math.random() - 0.5) * 0.9,
      (Math.random() - 0.5) * 0.55,
      0.45 + Math.random() * 0.55,
      (Math.random() - 0.5) * 0.55,
      1.1 + Math.random() * 0.7,
      size,
      size * 2.2,
      col,
      2.0,
      0.28,
      1.6
    );
  }

  public spawnUnderwaterBubble(x: number, y: number, z: number) {
    const col = ParticleEmitterSystem.BUBBLE_COLORS[Math.floor(Math.random() * ParticleEmitterSystem.BUBBLE_COLORS.length)];
    const size = 0.045 + Math.random() * 0.035;
    this.allocateParticle(
      KIND_BUBBLE,
      x + (Math.random() - 0.5) * 0.55,
      y + (Math.random() - 0.5) * 0.35,
      z + (Math.random() - 0.5) * 0.55,
      (Math.random() - 0.5) * 0.18,
      1.1 + Math.random() * 0.75,
      (Math.random() - 0.5) * 0.18,
      1.1 + Math.random() * 0.7,
      size,
      size * 1.25,
      col,
      1.5,
      0.16,
      4.5
    );
  }

  /**
   * 1-block-step discovery around player (never skips blocks like += 2 did!).
   * Staggers X-slices across consecutive scans when called incrementally, or full bounded scan when called directly.
   */
  public scanAroundPlayer(playerPos: THREE.Vector3, world: World, radius: number = 8, staggered: boolean = false) {
    const px = Math.floor(playerPos.x);
    const py = Math.floor(playerPos.y);
    const pz = Math.floor(playerPos.z);

    // Prune out-of-range emitters
    const maxDistSq = (radius + 3) * (radius + 3);
    for (const [key, em] of this.emitters) {
      if (em.pos.distanceToSquared(playerPos) > maxDistSq) {
        this.emitters.delete(key);
      }
    }

    if (this.waterfallAnchorPos && this.waterfallAnchorPos.distanceToSquared(playerPos) > maxDistSq) {
      this.waterfallAnchorPos = null;
    }

    // Step by 1 block on X, Y, Z so every torch/campfire/lantern/furnace is discovered reliably
    let dxStart = -radius;
    let dxEnd = radius;
    if (staggered) {
      const span = radius * 2 + 1;
      const sliceWidth = 4;
      const offset = (this.scanSliceIndex * sliceWidth) % span;
      dxStart = -radius + offset;
      dxEnd = Math.min(radius, dxStart + sliceWidth - 1);
      this.scanSliceIndex++;
    }

    for (let dx = dxStart; dx <= dxEnd; dx += 1) {
      for (let dz = -radius; dz <= radius; dz += 1) {
        for (let dy = -3; dy <= 4; dy += 1) {
          const bx = px + dx;
          const by = py + dy;
          const bz = pz + dz;
          const b = world.getBlock(bx, by, bz);

          if (b === Block.TORCH || b === Block.CAMPFIRE || b === Block.LANTERN) {
            const key = this.getKey(bx, by, bz);
            if (!this.emitters.has(key)) {
              const type = b === Block.CAMPFIRE ? 'campfire' : b === Block.LANTERN ? 'lantern' : 'torch';
              this.tempVec.set(bx, by, bz);
              this.registerEmitter(this.tempVec, type);
            }
          } else if (
            b === Block.WATER &&
            this.waterfallScanCooldown <= 0 &&
            world.getBlock(bx, by - 1, bz) === Block.WATER &&
            world.getBlock(bx, by + 1, bz) === Block.WATER &&
            (world.getBlock(bx + 1, by, bz) === Block.AIR ||
              world.getBlock(bx - 1, by, bz) === Block.AIR ||
              world.getBlock(bx, by, bz + 1) === Block.AIR ||
              world.getBlock(bx, by, bz - 1) === Block.AIR)
          ) {
            if (!this.waterfallAnchorPos) {
              this.waterfallAnchorPos = new THREE.Vector3(bx + 0.5, by, bz + 0.5);
            } else {
              this.waterfallAnchorPos.set(bx + 0.5, by, bz + 0.5);
            }
            this.waterfallScanCooldown = 2.0;
          }
        }
      }
    }
  }

  private isCherryGroveOrBlossomBiome(biome: unknown): boolean {
    if (typeof biome !== 'string') return false;
    const lower = biome.toLowerCase();
    return lower.includes('cherry');
  }

  private isFireflyBiome(biome: unknown): boolean {
    if (typeof biome !== 'string') return true;
    const lower = biome.toLowerCase();
    return (
      lower === BiomeType.PLAINS.toLowerCase() ||
      lower === BiomeType.FOREST.toLowerCase() ||
      lower === BiomeType.JUNGLE.toLowerCase() ||
      lower.includes('meadow') ||
      lower.includes('cherry') ||
      lower.includes('swamp')
    );
  }

  public update(
    dt: number,
    playerPos?: THREE.Vector3,
    world?: World,
    heldItemId?: ItemId,
    playerLookDir?: THREE.Vector3,
    isNightTime: boolean = false
  ) {
    this.elapsedSeconds += dt;
    if (this.waterfallScanCooldown > 0) this.waterfallScanCooldown = Math.max(0, this.waterfallScanCooldown - dt);

    // 1. Staggered 1-block-step emitter discovery around player (never skips torches/campfires)
    if (playerPos && world) {
      this.scanTimer += dt;
      if (this.scanTimer >= 0.15) {
        this.scanTimer = 0;
        this.scanAroundPlayer(playerPos, world, 8, true);
      }

      // Check biome (cached every 0.35s) for Cherry Blossom petals, dusk fireflies, meadow pollen & desert wind sand
      this.biomeCheckTimer -= dt;
      if (this.biomeCheckTimer <= 0) {
        this.biomeCheckTimer = 0.35;
        this.cachedBiome = world.generator.getBiome(Math.floor(playerPos.x), Math.floor(playerPos.z));
      }
      const biome = this.cachedBiome;
      if (this.isCherryGroveOrBlossomBiome(biome)) {
        this.ambientTimer += dt;
        if (this.ambientTimer >= 0.08) {
          this.ambientTimer = 0;
          this.spawnCherryPetal(playerPos);
        }
      }

      if (!isNightTime && (biome === BiomeType.PLAINS || biome === BiomeType.FOREST || biome === BiomeType.CHERRY_GROVE || biome === BiomeType.JUNGLE) && playerPos.y >= 34) {
        this.pollenTimer += dt;
        if (this.pollenTimer >= 0.14) {
          this.pollenTimer = 0;
          this.spawnPollen(playerPos);
        }
      }

      if ((biome === BiomeType.DESERT || biome === BiomeType.BADLANDS || biome === BiomeType.SAVANNA) && playerPos.y >= 34) {
        this.sandTimer += dt;
        if (this.sandTimer >= 0.12) {
          this.sandTimer = 0;
          this.spawnSandMote(playerPos);
        }
      }

      if (this.waterfallAnchorPos) {
        this.mistTimer += dt;
        if (this.mistTimer >= 0.11) {
          this.mistTimer = 0;
          this.spawnWaterfallMist(this.waterfallAnchorPos);
        }
      }

      if (isNightTime && this.isFireflyBiome(biome) && playerPos.y >= 26) {
        this.fireflyTimer += dt;
        if (this.fireflyTimer >= 0.18) {
          this.fireflyTimer = 0;
          this.spawnFirefly(playerPos);
        }
      }
    }

    // 2. Emission from registered block emitters
    for (const [, em] of this.emitters) {
      em.timer += dt;
      const interval = em.type === 'campfire' ? 0.13 : em.type === 'lantern' ? 0.45 : 0.22;
      if (em.timer >= interval) {
        em.timer = 0;
        if (em.type === 'torch') {
          this.spawnTorchParticles(em.pos);
        } else if (em.type === 'lantern') {
          this.tempVec.set(em.pos.x, em.pos.y + 0.38, em.pos.z);
          this.spawnEmber(this.tempVec, 0.55);
        } else {
          this.spawnCampfireParticles(em.pos);
        }
      }
    }

    // 3. Held torch particle emissions drifting near player
    if (heldItemId === (Block.TORCH as number) && playerPos && playerLookDir) {
      this.heldTorchTimer += dt;
      if (this.heldTorchTimer >= 0.2) {
        this.heldTorchTimer = 0;
        this.tempRight.set(-playerLookDir.z, 0, playerLookDir.x).normalize();
        this.tempVec
          .set(playerPos.x, playerPos.y + 1.25, playerPos.z)
          .addScaledVector(playerLookDir, 0.45)
          .addScaledVector(this.tempRight, 0.32);

        this.spawnSmoke(this.tempVec, 0.8, 0.7);
        if (Math.random() < 0.5) {
          this.spawnEmber(this.tempVec, 0.85);
        }
      }
    }

    // 4. Simulate all active particles in-place and write directly into InstancedMesh buffers
    for (let i = this.activeCount - 1; i >= 0; i--) {
      this.age[i] += dt;
      const life = this.age[i];
      const lifeMax = this.maxAge[i];

      if (life >= lifeMax) {
        this.removeParticleAt(i);
        continue;
      }

      const progress = life / lifeMax;
      const k = this.kind[i];
      let scale = THREE.MathUtils.lerp(this.baseScale[i], this.targetScale[i], progress);
      let brightness = 1.0;

      if (k === KIND_SMOKE || k === KIND_DUST) {
        const phase = life * this.swaySpeed[i] + this.seed[i];
        this.px[i] += (this.vx[i] + Math.sin(phase) * this.swayAmount[i]) * dt;
        this.py[i] += this.vy[i] * dt;
        this.pz[i] += (this.vz[i] + Math.cos(phase * 0.85) * this.swayAmount[i]) * dt;
        scale = THREE.MathUtils.lerp(this.baseScale[i], this.targetScale[i], Math.sqrt(progress));
        const fade = 1.0 - progress;
        brightness = fade * fade;
        scale *= Math.max(0.08, 1.0 - progress * 0.25);
      } else if (k === KIND_EMBER) {
        this.vy[i] -= 1.8 * dt;
        this.vx[i] *= 0.94;
        this.vz[i] *= 0.94;
        this.px[i] += this.vx[i] * dt;
        this.py[i] += this.vy[i] * dt;
        this.pz[i] += this.vz[i] * dt;
        const flicker = 0.7 + Math.sin(life * 28.0 + this.seed[i]) * 0.3;
        scale *= flicker;
        brightness = (1.0 - progress * 0.4) * (0.85 + 0.4 * flicker);
      } else if (k === KIND_PETAL) {
        const phase = life * this.swaySpeed[i] + this.seed[i];
        this.px[i] += (this.vx[i] + Math.sin(phase) * this.swayAmount[i]) * dt;
        this.py[i] += this.vy[i] * dt;
        this.pz[i] += (this.vz[i] + Math.cos(phase * 0.7) * this.swayAmount[i] * 0.7) * dt;
        this.rx[i] += this.rvx[i] * dt;
        this.ry[i] += this.rvy[i] * dt;
        this.rz[i] += this.rvz[i] * dt;
        brightness = Math.min(1.0, (1.0 - progress) * 2.5);
      } else if (k === KIND_FIREFLY) {
        const phase = life * this.swaySpeed[i] + this.seed[i];
        this.px[i] += (this.vx[i] + Math.sin(phase) * this.swayAmount[i]) * dt;
        this.py[i] += (this.vy[i] + Math.cos(phase * 1.3) * 0.25) * dt;
        this.pz[i] += (this.vz[i] + Math.cos(phase * 0.8) * this.swayAmount[i]) * dt;
        const pulse = Math.max(0.12, 0.5 + 0.5 * Math.sin(life * 5.2 + this.seed[i]));
        const env = Math.sin(progress * Math.PI);
        scale *= 0.6 + 0.6 * pulse * env;
        brightness = 1.45 * pulse * env;
      } else if (k === KIND_POLLEN) {
        const phase = life * this.swaySpeed[i] + this.seed[i];
        this.px[i] += (this.vx[i] + Math.sin(phase) * this.swayAmount[i]) * dt;
        this.py[i] += (this.vy[i] + Math.sin(phase * 1.6) * 0.22) * dt;
        this.pz[i] += (this.vz[i] + Math.cos(phase * 0.9) * this.swayAmount[i]) * dt;
        this.rx[i] += this.rvx[i] * dt;
        this.ry[i] += this.rvy[i] * dt;
        brightness = Math.sin(progress * Math.PI);
      } else if (k === KIND_BUBBLE) {
        const phase = life * this.swaySpeed[i] + this.seed[i];
        this.px[i] += (this.vx[i] + Math.sin(phase) * this.swayAmount[i]) * dt;
        this.py[i] += this.vy[i] * dt;
        this.pz[i] += (this.vz[i] + Math.cos(phase * 1.1) * this.swayAmount[i]) * dt;
        brightness = Math.min(1.0, (1.0 - progress * 0.45) * 1.15);
      } else if (k === KIND_MIST) {
        const phase = life * this.swaySpeed[i] + this.seed[i];
        this.px[i] += (this.vx[i] + Math.sin(phase) * this.swayAmount[i]) * dt;
        this.py[i] += this.vy[i] * dt;
        this.pz[i] += (this.vz[i] + Math.cos(phase * 0.7) * this.swayAmount[i]) * dt;
        brightness = Math.sin(progress * Math.PI) * 0.82;
      } else {
        // DEBRIS, CRIT, SPLASH ballistic gravity
        const grav = k === KIND_SPLASH ? 13.5 : 15.0;
        this.vy[i] -= grav * dt;
        this.vx[i] *= 0.98;
        this.vz[i] *= 0.98;
        this.px[i] += this.vx[i] * dt;
        this.py[i] += this.vy[i] * dt;
        this.pz[i] += this.vz[i] * dt;
        this.rx[i] += this.rvx[i] * dt;
        this.ry[i] += this.rvy[i] * dt;
        this.rz[i] += this.rvz[i] * dt;
      }

      let nearCamFade = 1.0;
      if (playerPos) {
        const camDx = this.px[i] - playerPos.x;
        const camDy = this.py[i] - (playerPos.y + 1.5);
        const camDz = this.pz[i] - playerPos.z;
        const camDistSq = camDx * camDx + camDy * camDy + camDz * camDz;
        if (camDistSq < 1.25) {
          nearCamFade = Math.max(0.0, (camDistSq - 0.25) / 1.0);
        }
      }

      this.dummyPos.set(this.px[i], this.py[i], this.pz[i]);
      this.dummyEuler.set(this.rx[i], this.ry[i], this.rz[i]);
      this.dummyQuat.setFromEuler(this.dummyEuler);
      const safeScale = Math.max(0.002, scale * nearCamFade);
      if (k === KIND_PETAL) {
        this.dummyScale.set(safeScale * 1.4, safeScale * 0.35, safeScale);
      } else {
        this.dummyScale.set(safeScale, safeScale, safeScale);
      }
      this.dummyMatrix.compose(this.dummyPos, this.dummyQuat, this.dummyScale);
      this.instancedMesh.setMatrixAt(i, this.dummyMatrix);

      this.dummyColor.setRGB(
        this.baseR[i] * brightness,
        this.baseG[i] * brightness,
        this.baseB[i] * brightness
      );
      this.instancedMesh.setColorAt(i, this.dummyColor);
    }

    if (this.activeCount > 0 || this.prevActiveCount > 0) {
      this.instancedMesh.count = this.activeCount;
      this.instancedMesh.instanceMatrix.needsUpdate = true;
      if (this.instancedMesh.instanceColor) {
        this.instancedMesh.instanceColor.needsUpdate = true;
      }
      this.prevActiveCount = this.activeCount;
    }
  }

  public getParticleKindsSummary(): Record<ParticleKind, number> {
    const summary: Record<ParticleKind, number> = {
      smoke: 0,
      ember: 0,
      petal: 0,
      firefly: 0,
      debris: 0,
      dust: 0,
      crit: 0,
      splash: 0,
      pollen: 0,
      bubble: 0,
      mist: 0
    };
    for (let i = 0; i < this.activeCount; i++) {
      const name = KIND_NAMES[this.kind[i]];
      if (name) summary[name]++;
    }
    return summary;
  }

  public clear() {
    this.activeCount = 0;
    this.instancedMesh.count = 0;
    this.instancedMesh.instanceMatrix.needsUpdate = true;
    this.emitters.clear();
  }

  public dispose() {
    this.clear();
    this.group.remove(this.instancedMesh);
    this.sharedGeometry.dispose();
    this.sharedMaterial.dispose();
    this.scene.remove(this.group);
  }
}
