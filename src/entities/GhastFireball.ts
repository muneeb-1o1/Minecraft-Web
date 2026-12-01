import * as THREE from 'three';
import { World } from '../world/World';
import { SoundManager } from '../audio/SoundManager';
import { BLOCK_DEFS } from '../world/BlockTypes';
import type { ParticleEmitterSystem } from '../gameplay/ParticleEmitter';

interface SharedFireballAssets {
  coreGeo: THREE.BoxGeometry;
  coreMat: THREE.MeshBasicMaterial;
  flameGeo: THREE.BoxGeometry;
  flameMat: THREE.MeshBasicMaterial;
  trailGeo: THREE.BoxGeometry;
  trailMats: THREE.MeshBasicMaterial[];
}

let _sharedFireballAssets: SharedFireballAssets | null = null;
const TRAIL_COLORS = [0xff2200, 0xff7700, 0xffbb00, 0x444444];

export function getSharedFireballAssets(): SharedFireballAssets {
  if (!_sharedFireballAssets) {
    _sharedFireballAssets = {
      coreGeo: new THREE.BoxGeometry(0.25, 0.25, 0.25),
      coreMat: new THREE.MeshBasicMaterial({ color: 0xffffff }),
      flameGeo: new THREE.BoxGeometry(0.38, 0.38, 0.38),
      flameMat: new THREE.MeshBasicMaterial({ color: 0xff6600, transparent: true, opacity: 0.85 }),
      trailGeo: new THREE.BoxGeometry(0.12, 0.12, 0.12),
      trailMats: TRAIL_COLORS.map(
        (color) => new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.8 })
      )
    };
  }
  return _sharedFireballAssets;
}

export class GhastFireball {
  public mesh: THREE.Group;
  public position: THREE.Vector3;
  public velocity: THREE.Vector3;
  public isAlive: boolean = true;
  public isDeflected: boolean = false;
  private scene: THREE.Scene;
  private world: World;
  private sounds: SoundManager;
  private particleEmitter?: ParticleEmitterSystem;
  private age: number = 0;
  private maxAge: number = 7.0;
  private trailParticles: THREE.Group;
  private readonly _playerCenter = new THREE.Vector3();

  constructor(
    scene: THREE.Scene,
    world: World,
    sounds: SoundManager,
    startPos: THREE.Vector3,
    direction: THREE.Vector3,
    speed: number = 14.0,
    particleEmitter?: ParticleEmitterSystem
  ) {
    this.scene = scene;
    this.world = world;
    this.sounds = sounds;
    this.particleEmitter = particleEmitter;
    this.position = startPos.clone();
    this.velocity = direction.clone().normalize().multiplyScalar(speed);

    const assets = getSharedFireballAssets();

    this.mesh = new THREE.Group();
    this.mesh.position.copy(this.position);

    const core = new THREE.Mesh(assets.coreGeo, assets.coreMat);
    this.mesh.add(core);

    const flame = new THREE.Mesh(assets.flameGeo, assets.flameMat);
    this.mesh.add(flame);

    this.scene.add(this.mesh);

    this.trailParticles = new THREE.Group();
    if (!this.particleEmitter) {
      this.scene.add(this.trailParticles);
    }
  }

  public update(
    dt: number,
    playerPos: THREE.Vector3,
    onPlayerDamage: (damage: number) => void,
    onExplosion: (pos: THREE.Vector3, radius: number) => void
  ): boolean {
    if (!this.isAlive) return false;

    this.age += dt;
    if (this.age >= this.maxAge) {
      this.explode(onExplosion);
      return false;
    }

    // Move forward
    this.position.addScaledVector(this.velocity, dt);
    this.mesh.position.copy(this.position);

    // Spin flame
    this.mesh.rotation.x += 4.0 * dt;
    this.mesh.rotation.y += 5.0 * dt;

    // Spawn flame trail sparks
    this.spawnTrailParticle();

    // 1. Check collision with player center (playerPos.y + 0.9)
    this._playerCenter.set(playerPos.x, playerPos.y + 0.9, playerPos.z);
    const distToPlayer = this.position.distanceTo(this._playerCenter);
    if (!this.isDeflected && distToPlayer < 1.35) {
      onPlayerDamage(9);
      this.explode(onExplosion);
      return false;
    }

    // 2. Check collision with world blocks
    const bx = Math.floor(this.position.x);
    const by = Math.floor(this.position.y);
    const bz = Math.floor(this.position.z);
    const block = this.world.getBlock(bx, by, bz);
    if (BLOCK_DEFS[block]?.solid) {
      this.explode(onExplosion);
      return false;
    }

    if (!this.particleEmitter) {
      this.updateTrail(dt);
    }

    return true;
  }

  // Deflect fireball back in player's look direction
  public deflect(newDir: THREE.Vector3) {
    this.isDeflected = true;
    this.velocity.copy(newDir.normalize().multiplyScalar(18.0));
    this.sounds.playMobHit();
    this.sounds.playLevelUp();
  }

  private explode(onExplosion: (pos: THREE.Vector3, radius: number) => void) {
    this.isAlive = false;
    this.sounds.playExplosion();
    onExplosion(this.position.clone(), 3.0);
    this.dispose();
  }

  private spawnTrailParticle() {
    if (Math.random() < 0.3) return;
    if (this.particleEmitter) {
      const col = TRAIL_COLORS[Math.floor(Math.random() * TRAIL_COLORS.length)];
      this.particleEmitter.spawnBurst(this.position.x, this.position.y, this.position.z, col, 1, {
        speed: 0.4,
        size: 0.14,
        maxAge: 0.35,
        upwardBias: 0.35,
        spread: 0.15,
        kind: col === 0x444444 ? 'smoke' : 'ember'
      });
      return;
    }
    const assets = getSharedFireballAssets();
    const pMat = assets.trailMats[Math.floor(Math.random() * assets.trailMats.length)];
    const p = new THREE.Mesh(assets.trailGeo, pMat);
    p.position.copy(this.position);
    this.trailParticles.add(p);
    p.userData = { age: 0, maxAge: 0.4 };
  }

  private updateTrail(dt: number) {
    for (let i = this.trailParticles.children.length - 1; i >= 0; i--) {
      const p = this.trailParticles.children[i] as THREE.Mesh;
      p.userData.age += dt;
      p.position.y += 0.5 * dt;
      if (p.userData.age >= p.userData.maxAge) {
        this.trailParticles.remove(p);
      }
    }
  }

  public dispose() {
    if (!this.isAlive && !this.mesh.parent && !this.trailParticles.parent) return;
    this.isAlive = false;
    this.scene.remove(this.mesh);
    this.scene.remove(this.trailParticles);
    this.mesh.clear();
    this.trailParticles.clear();
  }
}
