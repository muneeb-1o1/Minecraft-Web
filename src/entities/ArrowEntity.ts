import * as THREE from 'three';
import { World } from '../world/World';
import { SoundManager } from '../audio/SoundManager';
import { MobManager } from './MobManager';
import { Block, BLOCK_DEFS } from '../world/BlockTypes';

export interface ArrowEnchantmentOptions {
  powerLevel?: number;
  flame?: boolean;
  punchLevel?: number;
}

export class ArrowEntity {
  public position: THREE.Vector3;
  public velocity: THREE.Vector3;
  public isStuck: boolean = false;
  public isAlive: boolean = true;
  public power: number; // 0.1 to 1.0
  public damage: number;
  public age: number = 0;
  public powerLevel: number = 0;
  public isFlame: boolean = false;
  public punchLevel: number = 0;

  public mesh: THREE.Group;
  private scene: THREE.Scene;
  private sounds: SoundManager;

  constructor(
    scene: THREE.Scene,
    sounds: SoundManager,
    origin: THREE.Vector3,
    direction: THREE.Vector3,
    power: number,
    options?: ArrowEnchantmentOptions
  ) {
    this.scene = scene;
    this.sounds = sounds;
    this.power = Math.max(0.15, Math.min(1.0, power));
    this.powerLevel = options?.powerLevel ?? 0;
    this.isFlame = options?.flame ?? false;
    this.punchLevel = options?.punchLevel ?? 0;

    // Base damage (4..11) + Power enchantment bonus (+25% * (level + 1) when Power > 0)
    let baseDamage = this.power * 8 + 3;
    if (this.powerLevel > 0) {
      baseDamage += Math.ceil(baseDamage * 0.25 * (this.powerLevel + 1));
    }
    this.damage = Math.round(baseDamage);

    this.position = origin.clone();
    const speed = 14.0 + this.power * 22.0; // 17 to 36 m/s
    this.velocity = direction.clone().normalize().multiplyScalar(speed);

    // Build authentic 3D arrow mesh
    this.mesh = new THREE.Group();

    // 1. Wooden Shaft
    const shaftGeo = new THREE.BoxGeometry(0.04, 0.04, 0.6);
    const shaftMat = new THREE.MeshStandardMaterial({
      color: 0x8b5a2b,
      roughness: 0.8,
      emissive: this.isFlame ? new THREE.Color(0xff5500) : new THREE.Color(0x000000),
      emissiveIntensity: this.isFlame ? 0.6 : 0
    });
    const shaft = new THREE.Mesh(shaftGeo, shaftMat);
    this.mesh.add(shaft);

    // 2. Metallic Flint Arrowhead Tip
    const tipGeo = new THREE.ConeGeometry(0.06, 0.14, 4);
    tipGeo.rotateX(-Math.PI / 2);
    const tipMat = new THREE.MeshStandardMaterial({
      color: this.isFlame ? 0xff7722 : 0x3d3d3d,
      metalness: 0.6,
      roughness: 0.4,
      emissive: this.isFlame ? new THREE.Color(0xff4400) : new THREE.Color(0x000000),
      emissiveIntensity: this.isFlame ? 0.9 : 0
    });
    const tip = new THREE.Mesh(tipGeo, tipMat);
    tip.position.set(0, 0, -0.36);
    this.mesh.add(tip);

    // 3. Feather Fletching Fins
    const finGeo = new THREE.BoxGeometry(0.12, 0.01, 0.12);
    const finMat = new THREE.MeshStandardMaterial({ color: 0xf1f2f6, roughness: 0.9 });
    const fin1 = new THREE.Mesh(finGeo, finMat);
    fin1.position.set(0, 0, 0.24);
    this.mesh.add(fin1);

    const fin2 = new THREE.Mesh(finGeo, finMat);
    fin2.rotation.z = Math.PI / 2;
    fin2.position.set(0, 0, 0.24);
    this.mesh.add(fin2);

    this.mesh.position.copy(this.position);
    this.orientMesh();

    this.scene.add(this.mesh);
  }

  private orientMesh() {
    if (this.velocity.lengthSq() > 0.01) {
      const forward = new THREE.Vector3(0, 0, -1);
      const dir = this.velocity.clone().normalize();
      this.mesh.quaternion.setFromUnitVectors(forward, dir);
    }
  }

  private segmentIntersectsBox(
    p0: THREE.Vector3,
    p1: THREE.Vector3,
    minX: number,
    minY: number,
    minZ: number,
    maxX: number,
    maxY: number,
    maxZ: number
  ): boolean {
    let tMin = 0.0;
    let tMax = 1.0;

    const axes: [number, number, number, number][] = [
      [p0.x, p1.x - p0.x, minX, maxX],
      [p0.y, p1.y - p0.y, minY, maxY],
      [p0.z, p1.z - p0.z, minZ, maxZ]
    ];

    for (let i = 0; i < 3; i++) {
      const [start, delta, bMin, bMax] = axes[i];
      if (Math.abs(delta) < 1e-8) {
        if (start < bMin || start > bMax) return false;
      } else {
        const inv = 1.0 / delta;
        let t1 = (bMin - start) * inv;
        let t2 = (bMax - start) * inv;
        if (t1 > t2) {
          const tmp = t1;
          t1 = t2;
          t2 = tmp;
        }
        tMin = Math.max(tMin, t1);
        tMax = Math.min(tMax, t2);
        if (tMin > tMax) return false;
      }
    }
    return true;
  }

  public update(dt: number, world: World, mobManager?: MobManager): boolean {
    if (!this.isAlive) return false;

    this.age += dt;

    // Despawn if stuck too long or out of bounds
    if ((this.isStuck && this.age > 45) || this.age > 60 || this.position.y < -10 || this.position.y > 160) {
      this.dispose();
      return false;
    }

    if (this.isStuck) {
      return true;
    }

    // Ballistic Physics
    this.velocity.y -= 15.0 * dt; // Gravity
    this.velocity.x *= (1 - 0.02 * dt); // Air drag
    this.velocity.z *= (1 - 0.02 * dt);

    const step = this.velocity.clone().multiplyScalar(dt);
    const nextPos = this.position.clone().add(step);

    // 1. Check Mob Bounding Box Collision (supports Ghasts, Golems, Chickens, Fish accurately)
    if (mobManager) {
      const pad = 0.14;
      for (const mob of mobManager.mobs) {
        if (!mob.isAlive) continue;
        const scale = mob.group?.scale?.x ?? 1.0;
        const halfW = (mob.width * 0.5) * scale + pad;
        const halfD = (mob.depth * 0.5) * scale + pad;
        const minX = mob.position.x - halfW;
        const maxX = mob.position.x + halfW;
        const minY = mob.position.y - pad;
        const maxY = mob.position.y + mob.height * scale + pad;
        const minZ = mob.position.z - halfD;
        const maxZ = mob.position.z + halfD;

        if (this.segmentIntersectsBox(this.position, nextPos, minX, minY, minZ, maxX, maxY, maxZ)) {
          const kbStrength = 1.2 + this.punchLevel * 0.65;
          const knockback = this.velocity.clone().normalize().setY(0.35).multiplyScalar(kbStrength);
          mob.takeDamage(this.damage, knockback);
          if (this.isFlame) {
            mob.setOnFire(5.0);
          }
          this.sounds.playCritHit();
          this.sounds.playArrowHit();
          this.dispose();
          return false;
        }
      }
    }

    // 2. Check Solid Voxel Collision
    const blockX = Math.floor(nextPos.x);
    const blockY = Math.floor(nextPos.y);
    const blockZ = Math.floor(nextPos.z);
    const block = world.getBlock(blockX, blockY, blockZ);

    if (block !== Block.AIR && block !== Block.WATER && block !== Block.LAVA && BLOCK_DEFS[block]?.solid) {
      // Arrow embeds into the block
      this.isStuck = true;
      this.position.copy(nextPos);
      this.mesh.position.copy(this.position);
      this.sounds.playArrowHit();
      return true;
    }

    // Advance position
    this.position.copy(nextPos);
    this.mesh.position.copy(this.position);
    this.orientMesh();

    return true;
  }

  public dispose() {
    if (!this.isAlive && !this.mesh.parent) return;
    this.isAlive = false;
    this.scene.remove(this.mesh);

    const disposedGeos = new Set<THREE.BufferGeometry>();
    const disposedMats = new Set<THREE.Material>();
    this.mesh.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        const mesh = child as THREE.Mesh;
        if (mesh.geometry && !disposedGeos.has(mesh.geometry)) {
          disposedGeos.add(mesh.geometry);
          mesh.geometry.dispose();
        }
        if (Array.isArray(mesh.material)) {
          for (const m of mesh.material) {
            if (!disposedMats.has(m)) {
              disposedMats.add(m);
              m.dispose();
            }
          }
        } else if (mesh.material && !disposedMats.has(mesh.material)) {
          disposedMats.add(mesh.material);
          mesh.material.dispose();
        }
      }
    });
  }
}
