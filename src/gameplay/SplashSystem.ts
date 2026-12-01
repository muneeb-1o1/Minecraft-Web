import * as THREE from 'three';
import { World } from '../world/World';
import { Block } from '../world/BlockTypes';

export interface WaterRipple {
  x: number;
  y: number;
  z: number;
  currentScale: number;
  maxScale: number;
  speed: number;
  age: number;
  maxAge: number;
  initialOpacity: number;
}

export interface WaterDroplet {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  rz: number;
  rvx: number;
  rvy: number;
  rvz: number;
  size: number;
  colorHex: number;
  age: number;
  maxAge: number;
  waterY: number;
}

const MAX_RIPPLES = 64;
const MAX_DROPLETS = 256;

/**
 * Dynamic Water Splash & Ripple System
 * Pooled / GPU-instanced ring ripples & water droplets with zero per-splash geometry/material allocations.
 */
export class SplashSystem {
  public group: THREE.Group;
  private scene: THREE.Scene;
  public world?: World;

  public ripples: WaterRipple[] = [];
  public droplets: WaterDroplet[] = [];

  // Shared pooled geometries & materials + InstancedMeshes
  private rippleGeo: THREE.RingGeometry;
  private rippleMat: THREE.MeshBasicMaterial;
  private rippleInstanced: THREE.InstancedMesh;

  private dropletGeo: THREE.BoxGeometry;
  private dropletMat: THREE.MeshBasicMaterial;
  private dropletInstanced: THREE.InstancedMesh;

  // Reusable scratch math objects
  private dummyMatrix: THREE.Matrix4 = new THREE.Matrix4();
  private dummyPos: THREE.Vector3 = new THREE.Vector3();
  private dummyQuat: THREE.Quaternion = new THREE.Quaternion();
  private dummyEuler: THREE.Euler = new THREE.Euler();
  private dummyScale: THREE.Vector3 = new THREE.Vector3();
  private dummyColor: THREE.Color = new THREE.Color();
  private prevRippleCount: number = 0;
  private prevDropletCount: number = 0;
  private readonly ripplePosScratch: THREE.Vector3 = new THREE.Vector3();

  private static readonly DROPLET_COLORS = [0xa6d8fc, 0xcbe7ff, 0xffffff, 0x88c4f5, 0x6bb5ed];

  constructor(scene: THREE.Scene, world?: World) {
    this.scene = scene;
    this.world = world;
    this.group = new THREE.Group();
    this.group.name = 'SplashSystemGroup';

    // Flat ring geometry oriented on XZ plane
    this.rippleGeo = new THREE.RingGeometry(0.22, 0.32, 24);
    this.rippleGeo.rotateX(-Math.PI / 2);

    this.rippleMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.72,
      side: THREE.DoubleSide,
      depthWrite: false
    });

    this.rippleInstanced = new THREE.InstancedMesh(this.rippleGeo, this.rippleMat, MAX_RIPPLES);
    this.rippleInstanced.name = 'InstancedWaterRipples';
    this.rippleInstanced.count = 0;
    this.rippleInstanced.frustumCulled = false;
    this.rippleInstanced.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

    const initRippleCol = new THREE.Color(0x9ed6ff);
    for (let i = 0; i < MAX_RIPPLES; i++) {
      this.rippleInstanced.setColorAt(i, initRippleCol);
    }
    if (this.rippleInstanced.instanceColor) {
      this.rippleInstanced.instanceColor.setUsage(THREE.DynamicDrawUsage);
      this.rippleInstanced.instanceColor.needsUpdate = true;
    }
    this.group.add(this.rippleInstanced);

    // Pooled droplet box mesh
    this.dropletGeo = new THREE.BoxGeometry(1, 1, 1);
    this.dropletMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.88,
      depthWrite: false
    });

    this.dropletInstanced = new THREE.InstancedMesh(this.dropletGeo, this.dropletMat, MAX_DROPLETS);
    this.dropletInstanced.name = 'InstancedWaterDroplets';
    this.dropletInstanced.count = 0;
    this.dropletInstanced.frustumCulled = false;
    this.dropletInstanced.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

    const initDropCol = new THREE.Color(0xa6d8fc);
    for (let i = 0; i < MAX_DROPLETS; i++) {
      this.dropletInstanced.setColorAt(i, initDropCol);
    }
    if (this.dropletInstanced.instanceColor) {
      this.dropletInstanced.instanceColor.setUsage(THREE.DynamicDrawUsage);
      this.dropletInstanced.instanceColor.needsUpdate = true;
    }
    this.group.add(this.dropletInstanced);

    this.scene.add(this.group);
  }

  public getWaterSurfaceY(pos: THREE.Vector3): number {
    const bx = Math.floor(pos.x);
    const by = Math.floor(pos.y);
    const bz = Math.floor(pos.z);

    if (this.world) {
      if (this.world.getBlock(bx, by, bz) === Block.WATER) {
        let topY = by;
        while (this.world.getBlock(bx, topY + 1, bz) === Block.WATER) {
          topY++;
        }
        return topY + 0.88;
      }
      if (this.world.getBlock(bx, by - 1, bz) === Block.WATER) {
        return by - 1 + 0.88;
      }
    }

    return Math.floor(pos.y) + 0.88;
  }

  public spawnSplash(pos: THREE.Vector3, intensity: number = 10, scale: number = 1.0) {
    const waterY = this.getWaterSurfaceY(pos);
    const surfacePos = new THREE.Vector3(pos.x, waterY, pos.z);

    // 1. Concentric ripples on water surface
    this.spawnRipple(surfacePos, scale);

    // 2. Pooled upward droplet spray
    const dropletCount = Math.min(24, Math.max(4, Math.floor(intensity)));
    for (let i = 0; i < dropletCount; i++) {
      if (this.droplets.length >= MAX_DROPLETS) {
        this.droplets.shift();
      }
      const col = SplashSystem.DROPLET_COLORS[Math.floor(Math.random() * SplashSystem.DROPLET_COLORS.length)];
      const size = 0.038 + Math.random() * 0.032;
      const angle = Math.random() * Math.PI * 2;
      const dist = Math.random() * 0.28 * scale;
      const horizSpeed = 0.6 + Math.random() * 1.8 * Math.min(scale, 1.5);
      const vertSpeed = 1.8 + Math.random() * 2.8 * Math.min(scale, 1.4);

      this.droplets.push({
        x: surfacePos.x + Math.cos(angle) * dist,
        y: surfacePos.y + 0.05 + Math.random() * 0.15,
        z: surfacePos.z + Math.sin(angle) * dist,
        vx: Math.cos(angle) * horizSpeed,
        vy: vertSpeed,
        vz: Math.sin(angle) * horizSpeed,
        rx: Math.random() * Math.PI * 2,
        ry: Math.random() * Math.PI * 2,
        rz: Math.random() * Math.PI * 2,
        rvx: (Math.random() - 0.5) * 16,
        rvy: (Math.random() - 0.5) * 16,
        rvz: (Math.random() - 0.5) * 16,
        size,
        colorHex: col,
        age: 0,
        maxAge: 0.45 + Math.random() * 0.35,
        waterY
      });
    }
  }

  public spawnRipple(surfacePos: THREE.Vector3, scale: number = 1.0, ringCount: number = 2) {
    const waterY = surfacePos.y;

    for (let r = 0; r < ringCount; r++) {
      if (this.ripples.length >= MAX_RIPPLES) {
        this.ripples.shift();
      }
      const startScale = (0.2 + r * 0.3) * scale;
      this.ripples.push({
        x: surfacePos.x,
        y: waterY + 0.015 + r * 0.002,
        z: surfacePos.z,
        currentScale: startScale,
        maxScale: (1.35 + r * 0.4) * scale,
        speed: (1.6 + r * 0.35) * Math.max(0.6, scale),
        age: 0,
        maxAge: 0.65 + r * 0.25,
        initialOpacity: 0.75 - r * 0.18
      });
    }
  }

  public update(dt: number) {
    // 1. Update expanding concentric ripples in InstancedMesh
    for (let i = this.ripples.length - 1; i >= 0; i--) {
      const rip = this.ripples[i];
      rip.age += dt;
      const progress = rip.age / rip.maxAge;
      rip.currentScale = THREE.MathUtils.lerp(rip.currentScale, rip.maxScale, Math.min(1.0, rip.speed * dt));

      const fade = Math.max(0, 1.0 - progress);
      const opacity = rip.initialOpacity * (fade * fade);

      if (rip.age >= rip.maxAge || opacity <= 0.01) {
        this.ripples.splice(i, 1);
      }
    }

    const rCount = Math.min(this.ripples.length, MAX_RIPPLES);
    if (rCount > 0 || this.prevRippleCount > 0) {
      this.dummyQuat.identity();
      for (let i = 0; i < rCount; i++) {
        const rip = this.ripples[i];
        const progress = rip.age / rip.maxAge;
        const fade = Math.max(0, 1.0 - progress);
        const brightness = Math.max(0.1, fade * fade);

        this.dummyPos.set(rip.x, rip.y, rip.z);
        this.dummyScale.set(rip.currentScale, 1.0, rip.currentScale);
        this.dummyMatrix.compose(this.dummyPos, this.dummyQuat, this.dummyScale);
        this.rippleInstanced.setMatrixAt(i, this.dummyMatrix);

        this.dummyColor.setHex(0x9ed6ff).multiplyScalar(brightness);
        this.rippleInstanced.setColorAt(i, this.dummyColor);
      }
      this.rippleInstanced.count = rCount;
      this.rippleInstanced.instanceMatrix.needsUpdate = true;
      if (this.rippleInstanced.instanceColor) {
        this.rippleInstanced.instanceColor.needsUpdate = true;
      }
      this.prevRippleCount = rCount;
    }

    // 2. Update pooled water droplets
    const gravity = 13.5;
    for (let i = this.droplets.length - 1; i >= 0; i--) {
      const drop = this.droplets[i];
      drop.age += dt;
      drop.vy -= gravity * dt;
      drop.vx *= 0.985;
      drop.vz *= 0.985;
      drop.x += drop.vx * dt;
      drop.y += drop.vy * dt;
      drop.z += drop.vz * dt;

      drop.rx += drop.rvx * dt;
      drop.ry += drop.rvy * dt;
      drop.rz += drop.rvz * dt;

      const belowWater = drop.y <= drop.waterY && drop.vy < 0;
      if (drop.age >= drop.maxAge || belowWater) {
        if (belowWater && Math.random() < 0.25 && this.ripples.length < 16) {
          this.ripplePosScratch.set(drop.x, drop.waterY, drop.z);
          this.spawnRipple(this.ripplePosScratch, 0.35, 1);
        }
        this.droplets.splice(i, 1);
      }
    }

    const dCount = Math.min(this.droplets.length, MAX_DROPLETS);
    if (dCount > 0 || this.prevDropletCount > 0) {
      for (let i = 0; i < dCount; i++) {
        const drop = this.droplets[i];
        const lifeRatio = Math.max(0.05, 1.0 - drop.age / drop.maxAge);
        const s = drop.size * lifeRatio;

        this.dummyPos.set(drop.x, drop.y, drop.z);
        this.dummyEuler.set(drop.rx, drop.ry, drop.rz);
        this.dummyQuat.setFromEuler(this.dummyEuler);
        this.dummyScale.set(s, s, s);
        this.dummyMatrix.compose(this.dummyPos, this.dummyQuat, this.dummyScale);
        this.dropletInstanced.setMatrixAt(i, this.dummyMatrix);

        this.dummyColor.setHex(drop.colorHex);
        this.dropletInstanced.setColorAt(i, this.dummyColor);
      }
      this.dropletInstanced.count = dCount;
      this.dropletInstanced.instanceMatrix.needsUpdate = true;
      if (this.dropletInstanced.instanceColor) {
        this.dropletInstanced.instanceColor.needsUpdate = true;
      }
      this.prevDropletCount = dCount;
    }
  }

  public clear() {
    this.ripples = [];
    this.droplets = [];
    this.rippleInstanced.count = 0;
    this.dropletInstanced.count = 0;
    this.prevRippleCount = 0;
    this.prevDropletCount = 0;
    this.rippleInstanced.instanceMatrix.needsUpdate = true;
    this.dropletInstanced.instanceMatrix.needsUpdate = true;
  }

  public dispose() {
    this.clear();
    this.group.remove(this.rippleInstanced);
    this.group.remove(this.dropletInstanced);
    this.rippleGeo.dispose();
    this.rippleMat.dispose();
    this.dropletGeo.dispose();
    this.dropletMat.dispose();
    this.scene.remove(this.group);
  }
}
