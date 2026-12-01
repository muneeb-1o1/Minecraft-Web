import * as THREE from 'three';
import { World } from '../world/World';
import { Player } from '../player/Player';
import { Block, BLOCK_DEFS } from '../world/BlockTypes';
import { SoundManager } from '../audio/SoundManager';
import { TerrainGenerator } from '../world/TerrainGenerator';

let _sharedOrbGeo: THREE.OctahedronGeometry | null = null;
let _sharedOrbMat: THREE.MeshBasicMaterial | null = null;
const _orbPlayerCenter = new THREE.Vector3();
const _orbPullDir = new THREE.Vector3();

export function getSharedExperienceOrbAssets(): {
  geo: THREE.OctahedronGeometry;
  mat: THREE.MeshBasicMaterial;
} {
  if (!_sharedOrbGeo) {
    _sharedOrbGeo = new THREE.OctahedronGeometry(0.12, 0);
  }
  if (!_sharedOrbMat) {
    _sharedOrbMat = new THREE.MeshBasicMaterial({
      color: 0x88ff00,
      wireframe: false,
      transparent: true,
      opacity: 0.88
    });
  }
  return { geo: _sharedOrbGeo, mat: _sharedOrbMat };
}

export class ExperienceOrb {
  public value: number;
  public position: THREE.Vector3;
  public velocity: THREE.Vector3;
  public mesh: THREE.Mesh;
  public isAlive: boolean = true;
  private age: number = 0;
  private scene: THREE.Scene;

  constructor(scene: THREE.Scene, pos: THREE.Vector3, value: number = 1) {
    this.scene = scene;
    this.value = value;
    this.position = pos.clone();
    this.velocity = new THREE.Vector3(
      (Math.random() - 0.5) * 2,
      2.0 + Math.random() * 1.5,
      (Math.random() - 0.5) * 2
    );

    const { geo, mat } = getSharedExperienceOrbAssets();
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.position.copy(this.position);
    this.scene.add(this.mesh);
  }

  public update(dt: number, world: World, player: Player, sounds: SoundManager) {
    if (!this.isAlive) return;

    this.age += dt;

    if (this.position.y < -16 || this.position.y > TerrainGenerator.CHUNK_HEIGHT + 32) {
      this.dispose();
      return;
    }

    // Gravity
    this.velocity.y -= 10.0 * dt;

    // Velocity integration
    this.position.x += this.velocity.x * dt;
    this.position.y += this.velocity.y * dt;
    this.position.z += this.velocity.z * dt;

    // Ground bounce & collision within CHUNK_HEIGHT = 128
    const gy = Math.floor(this.position.y);
    if (gy >= 0 && gy < TerrainGenerator.CHUNK_HEIGHT) {
      const blockBelow = world.getBlock(
        Math.floor(this.position.x),
        gy,
        Math.floor(this.position.z)
      );

      if (blockBelow !== Block.AIR && blockBelow !== Block.WATER && BLOCK_DEFS[blockBelow]?.solid) {
        this.position.y = gy + 1;
        this.velocity.y = Math.abs(this.velocity.y) * 0.4;
        this.velocity.x *= 0.85;
        this.velocity.z *= 0.85;
      }
    }

    // Pulsating color shifting between green (#76ff03) and bright gold (#ffd600)
    const colorPhase = Math.sin(this.age * 12) * 0.5 + 0.5;
    const r = THREE.MathUtils.lerp(0.46, 1.0, colorPhase);
    const g = THREE.MathUtils.lerp(1.0, 0.84, colorPhase);
    (_sharedOrbMat as THREE.MeshBasicMaterial).color.setRGB(r, g, 0.01);

    // Floating bob & dynamic rotation
    const bob = Math.sin(this.age * 6) * 0.06;
    this.mesh.position.set(this.position.x, this.position.y + 0.08 + bob, this.position.z);
    this.mesh.rotation.x += dt * 3.5;
    this.mesh.rotation.y += dt * 4.2;

    // Magnetic pull towards player if closer than 6.5 blocks
    _orbPlayerCenter.set(player.position.x, player.position.y + 0.9, player.position.z);
    const distToPlayer = this.position.distanceTo(_orbPlayerCenter);

    if (distToPlayer < 6.5 && this.age > 0.2) {
      const accel = THREE.MathUtils.lerp(12.0, 4.0, distToPlayer / 6.5);
      _orbPullDir.copy(_orbPlayerCenter).sub(this.position).normalize();
      this.position.addScaledVector(_orbPullDir, dt * accel);

      // Collection radius
      if (distToPlayer < 0.9) {
        player.addXp(this.value);
        sounds.playOrb();
        this.dispose();
      }
    }

    // Despawn after 5 minutes
    if (this.age > 300) {
      this.dispose();
    }
  }

  public dispose() {
    if (!this.isAlive && !this.mesh.parent) return;
    this.isAlive = false;
    this.scene.remove(this.mesh);
  }
}
