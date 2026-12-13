import * as THREE from 'three';
import { World } from '../world/World';
import { Block, BLOCK_DEFS } from '../world/BlockTypes';
import { SoundManager } from '../audio/SoundManager';
import { Player } from '../player/Player';
import { MobManager } from '../entities/MobManager';
import type { ParticleEmitterSystem } from './ParticleEmitter';
import type { WorkerDimension } from '../world/ChunkWorker';
import { TerrainGenerator } from '../world/TerrainGenerator';

const _sharedTntGeo = new THREE.BoxGeometry(0.98, 0.98, 0.98);
const _sharedExplosionGeo = new THREE.BoxGeometry(0.2, 0.2, 0.2);
const _sharedExplosionMats = new Map<number, THREE.MeshBasicMaterial>();
function getSharedExplosionMat(colorHex: number): THREE.MeshBasicMaterial {
  let mat = _sharedExplosionMats.get(colorHex);
  if (!mat) {
    mat = new THREE.MeshBasicMaterial({ color: colorHex });
    _sharedExplosionMats.set(colorHex, mat);
  }
  return mat;
}

export interface PoweredNode {
  x: number;
  y: number;
  z: number;
  power: number; // 0 - 15
}

export interface PrimedTNT {
  mesh: THREE.Mesh;
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  fuseTime: number; // seconds
  flashTimer: number;
}

export class RedstoneManager {
  private world: World;
  private sounds: SoundManager;
  private scene: THREE.Scene;
  private player?: Player;
  private mobManager?: MobManager;
  public particleEmitter?: ParticleEmitterSystem;

  // Track coordinates of toggled levers: 'x,y,z' -> boolean (true = ON)
  public leverStates: Map<string, boolean> = new Map();

  // Active primed TNT entities
  public primedTntList: PrimedTNT[] = [];
  private tntGroup: THREE.Group;

  // Particle group for explosion smoke & debris
  private particleGroup: THREE.Group;

  // Power cache 'x,y,z' -> power (0-15)
  private powerMap: Map<string, number> = new Map();
  private leverPowerMap: Map<string, number> = new Map();

  public onSpawnDropItem?: (id: number, count: number, pos: THREE.Vector3) => void;

  constructor(world: World, sounds: SoundManager, scene: THREE.Scene) {
    this.world = world;
    this.sounds = sounds;
    this.scene = scene;

    this.tntGroup = new THREE.Group();
    this.scene.add(this.tntGroup);

    this.particleGroup = new THREE.Group();
    this.scene.add(this.particleGroup);
  }

  public setEntities(player: Player, mobManager: MobManager) {
    this.player = player;
    this.mobManager = mobManager;
  }

  public onLeverToggled?: (key: string, active: boolean) => void;
  public onTntPrimed?: (dim: WorkerDimension, x: number, y: number, z: number) => void;

  private normalizeKey(rawKey: string): string {
    return rawKey.includes(':') ? rawKey : `overworld:${rawKey}`;
  }

  private getKey(x: number, y: number, z: number, dim: WorkerDimension = this.world.currentDimension): string {
    return `${dim}:${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
  }

  // Check if a block is a redstone conductor or component
  public isRedstoneComponent(block: Block): boolean {
    return (
      block === Block.REDSTONE_WIRE ||
      block === Block.REDSTONE_TORCH ||
      block === Block.LEVER ||
      block === Block.REDSTONE_LAMP ||
      block === Block.REDSTONE_LAMP_LIT ||
      block === Block.TNT
    );
  }

  // Toggle lever state (right-click)
  public toggleLever(x: number, y: number, z: number, isRemote: boolean = false): boolean {
    const key = this.getKey(x, y, z);
    const currentState = this.leverStates.get(key) || false;
    const newState = !currentState;
    this.leverStates.set(key, newState);

    this.sounds.playClick();
    this.updateNetworkAround(x, y, z, 16);
    if (!isRemote) {
      this.onLeverToggled?.(key, newState);
    }
    return newState;
  }

  public applyRemoteLever(rawKey: string, active: boolean) {
    const key = this.normalizeKey(rawKey);
    this.leverStates.set(key, active);
    const colon = key.indexOf(':');
    const dim = key.slice(0, colon) as WorkerDimension;
    const coords = key.slice(colon + 1).split(',').map(Number);
    if (dim === this.world.currentDimension && coords.length === 3 && coords.every((n) => Number.isFinite(n))) {
      this.updateNetworkAround(coords[0], coords[1], coords[2], 16);
    }
  }

  public isLeverActive(x: number, y: number, z: number): boolean {
    return this.leverStates.get(this.getKey(x, y, z)) || false;
  }

  // Calculate power emitted directly by a block (optionally checking prevPowerMap for inverters)
  public getDirectPower(x: number, y: number, z: number, prevPowerMap?: Map<string, number>): number {
    const block = this.world.getBlock(x, y, z);
    if (block === Block.LEVER) {
      return this.isLeverActive(x, y, z) ? 15 : 0;
    }
    if (block === Block.REDSTONE_TORCH) {
      const lookup = prevPowerMap ?? this.powerMap;
      // Redstone torch inverts: if block below is powered in prevPowerMap, torch turns OFF (0)
      const belowPower = lookup.get(this.getKey(x, y - 1, z)) || 0;
      if (belowPower > 0) return 0;

      // Also invert if an adjacent block/wire is externally powered by a Lever (prevents self-feedback)
      const adjOffsets = [
        [1, 0, 0],
        [-1, 0, 0],
        [0, 0, 1],
        [0, 0, -1]
      ];
      for (const [dx, dy, dz] of adjOffsets) {
        const adjKey = this.getKey(x + dx, y + dy, z + dz);
        if ((this.leverPowerMap.get(adjKey) || 0) > 0) {
          return 0;
        }
      }
      return 15;
    }
    return 0;
  }

  // Query calculated redstone power at coordinate (0 to 15)
  public getPower(x: number, y: number, z: number): number {
    return this.powerMap.get(this.getKey(x, y, z)) || 0;
  }

  public serializeLevers(): [string, boolean][] {
    return Array.from(this.leverStates.entries());
  }

  public loadLevers(entries: [string, boolean][]) {
    this.leverStates.clear();
    if (!Array.isArray(entries)) return;
    for (const entry of entries) {
      if (Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'boolean') {
        const key = this.normalizeKey(entry[0]);
        this.leverStates.set(key, entry[1]);
        if (entry[1]) {
          const colon = key.indexOf(':');
          const dim = key.slice(0, colon) as WorkerDimension;
          const parts = key.slice(colon + 1).split(',').map(Number);
          if (dim === this.world.currentDimension && parts.length === 3 && parts.every((n) => !Number.isNaN(n))) {
            this.updateNetworkAround(parts[0], parts[1], parts[2], 16);
          }
        }
      }
    }
  }

  // Propagate signals across redstone wire and connected components in radius
  public updateNetworkAround(centerX: number, centerY: number, centerZ: number, radius: number = 15) {
    const minX = Math.floor(centerX - radius);
    const maxX = Math.floor(centerX + radius);
    const minY = Math.max(0, Math.floor(centerY - 4));
    const maxY = Math.min(TerrainGenerator.CHUNK_HEIGHT - 1, Math.floor(centerY + 4));
    const minZ = Math.floor(centerZ - radius);
    const maxZ = Math.floor(centerZ + radius);

    const directions = [
      [1, 0, 0], [-1, 0, 0],
      [0, 1, 0], [0, -1, 0],
      [0, 0, 1], [0, 0, -1]
    ];

    // Pre-pass: compute pure Lever power map so same-Y wires/levers invert torches without torch self-feedback
    for (let x = minX; x <= maxX; x++) {
      for (let y = minY; y <= maxY; y++) {
        for (let z = minZ; z <= maxZ; z++) {
          this.leverPowerMap.delete(this.getKey(x, y, z));
        }
      }
    }
    const leverQueue: PoweredNode[] = [];
    for (let x = minX; x <= maxX; x++) {
      for (let y = minY; y <= maxY; y++) {
        for (let z = minZ; z <= maxZ; z++) {
          if (this.world.getBlock(x, y, z) === Block.LEVER && this.isLeverActive(x, y, z)) {
            this.leverPowerMap.set(this.getKey(x, y, z), 15);
            leverQueue.push({ x, y, z, power: 15 });
          }
        }
      }
    }
    while (leverQueue.length > 0) {
      const current = leverQueue.shift()!;
      if (current.power <= 0) continue;
      for (const [dx, dy, dz] of directions) {
        const nx = current.x + dx;
        const ny = current.y + dy;
        const nz = current.z + dz;
        if (nx < minX || nx > maxX || ny < minY || ny > maxY || nz < minZ || nz > maxZ) continue;
        const nb = this.world.getBlock(nx, ny, nz);
        const nk = this.getKey(nx, ny, nz);
        const existing = this.leverPowerMap.get(nk) || 0;
        if (nb === Block.REDSTONE_WIRE) {
          const np = current.power - 1;
          if (np > existing) {
            this.leverPowerMap.set(nk, np);
            leverQueue.push({ x: nx, y: ny, z: nz, power: np });
          }
        } else if (BLOCK_DEFS[nb]?.solid) {
          const np = current.power - 1;
          if (np > existing) {
            this.leverPowerMap.set(nk, np);
          }
        }
      }
    }

    // Run 2 propagation passes so Redstone Torch inverters evaluate prevPowerMap and propagate downstream
    for (let pass = 0; pass < 2; pass++) {
      // 1. Snapshot previous power values before clearing radius
      const prevPowerMap = new Map<string, number>();
      for (let x = minX; x <= maxX; x++) {
        for (let y = minY; y <= maxY; y++) {
          for (let z = minZ; z <= maxZ; z++) {
            const k = this.getKey(x, y, z);
            const oldP = this.powerMap.get(k);
            if (oldP !== undefined && oldP > 0) {
              prevPowerMap.set(k, oldP);
            }
            this.powerMap.delete(k);
          }
        }
      }

      // 2. Multi-source BFS queue for signal propagation
      const queue: PoweredNode[] = [];

      // Find all primary power sources (Levers, Redstone Torches)
      for (let x = minX; x <= maxX; x++) {
        for (let y = minY; y <= maxY; y++) {
          for (let z = minZ; z <= maxZ; z++) {
            const power = this.getDirectPower(x, y, z, prevPowerMap);
            if (power > 0) {
              this.powerMap.set(this.getKey(x, y, z), power);
              queue.push({ x, y, z, power });
            }
          }
        }
      }

      // 3. Propagate power with signal decay
      while (queue.length > 0) {
        const current = queue.shift()!;
        if (current.power <= 0) continue;
        const currentBlock = this.world.getBlock(current.x, current.y, current.z);

        for (const [dx, dy, dz] of directions) {
          // A Redstone Torch never powers the block directly beneath it
          if (currentBlock === Block.REDSTONE_TORCH && dy === -1) continue;

          const nx = current.x + dx;
          const ny = current.y + dy;
          const nz = current.z + dz;

          if (nx < minX || nx > maxX || ny < minY || ny > maxY || nz < minZ || nz > maxZ) continue;

          const neighborBlock = this.world.getBlock(nx, ny, nz);
          const neighborKey = this.getKey(nx, ny, nz);
          const existingPower = this.powerMap.get(neighborKey) || 0;

          // Propagates through redstone wire with -1 decay, or powers consumer/conductor blocks
          if (neighborBlock === Block.REDSTONE_WIRE) {
            const newPower = current.power - 1;
            if (newPower > existingPower) {
              this.powerMap.set(neighborKey, newPower);
              queue.push({ x: nx, y: ny, z: nz, power: newPower });
            }
          } else if (
            neighborBlock === Block.REDSTONE_LAMP ||
            neighborBlock === Block.REDSTONE_LAMP_LIT ||
            neighborBlock === Block.TNT ||
            (BLOCK_DEFS[neighborBlock]?.solid && neighborBlock !== Block.REDSTONE_TORCH)
          ) {
            const propagated = BLOCK_DEFS[neighborBlock]?.solid &&
              neighborBlock !== Block.REDSTONE_LAMP &&
              neighborBlock !== Block.REDSTONE_LAMP_LIT &&
              neighborBlock !== Block.TNT
              ? current.power - 1
              : current.power;
            if (propagated > existingPower) {
              this.powerMap.set(neighborKey, propagated);
            }
          }
        }
      }
    }

    // 4. Update state of consumer blocks
    for (let x = minX; x <= maxX; x++) {
      for (let y = minY; y <= maxY; y++) {
        for (let z = minZ; z <= maxZ; z++) {
          const b = this.world.getBlock(x, y, z);
          const p = this.powerMap.get(this.getKey(x, y, z)) || 0;

          // Redstone Lamp toggle
          if (b === Block.REDSTONE_LAMP && p > 0) {
            this.world.setBlock(x, y, z, Block.REDSTONE_LAMP_LIT);
          } else if (b === Block.REDSTONE_LAMP_LIT && p === 0) {
            this.world.setBlock(x, y, z, Block.REDSTONE_LAMP);
          }

          // TNT ignition on redstone power
          if (b === Block.TNT && p > 0) {
            this.primeTNT(x, y, z);
          }
        }
      }
    }
  }

  // Prime TNT block (spawns flashing white TNT entity and starts fuse)
  public primeTNT(x: number, y: number, z: number, fuseSeconds: number = 3.0, isRemote: boolean = false) {
    this.world.setBlock(x, y, z, Block.AIR, { isRemote });

    // Create 3D primed TNT mesh using shared pooled geometry
    const mat = new THREE.MeshLambertMaterial({ color: 0xdb2b2b });
    const mesh = new THREE.Mesh(_sharedTntGeo, mat);
    mesh.position.set(x + 0.5, y + 0.5, z + 0.5);
    this.tntGroup.add(mesh);

    // Initial slight upward pop velocity
    const velocity = new THREE.Vector3(
      (Math.random() - 0.5) * 0.8,
      2.5,
      (Math.random() - 0.5) * 0.8
    );

    const tnt: PrimedTNT = {
      mesh,
      position: mesh.position,
      velocity,
      fuseTime: fuseSeconds,
      flashTimer: 0
    };

    this.primedTntList.push(tnt);
    this.sounds.playBowPull(); // Authentic fuse sizzle
    if (!isRemote) {
      this.onTntPrimed?.(this.world.currentDimension, Math.floor(x), Math.floor(y), Math.floor(z));
    }
  }

  // Update primed TNT physics, flashing, and detonation
  public update(dt: number) {
    for (let i = this.primedTntList.length - 1; i >= 0; i--) {
      const tnt = this.primedTntList[i];
      tnt.fuseTime -= dt;
      tnt.flashTimer += dt;

      // Flashing white effect
      const isWhite = Math.floor(tnt.flashTimer * 8) % 2 === 0;
      (tnt.mesh.material as THREE.MeshLambertMaterial).color.setHex(isWhite ? 0xffffff : 0xdb2b2b);

      // Expansion swelling near detonation
      if (tnt.fuseTime < 0.8) {
        const scale = 1.0 + (0.8 - tnt.fuseTime) * 0.35;
        tnt.mesh.scale.set(scale, scale, scale);
      }

      // Physics: gravity and drag
      tnt.velocity.y -= 9.8 * dt;
      tnt.position.addScaledVector(tnt.velocity, dt);

      // Floor collision check
      const blockX = Math.floor(tnt.position.x);
      const blockY = Math.floor(tnt.position.y);
      const blockZ = Math.floor(tnt.position.z);
      const blockBelow = this.world.getBlock(blockX, blockY, blockZ);
      if (BLOCK_DEFS[blockBelow]?.solid) {
        tnt.position.y = blockY + 1.0;
        tnt.velocity.set(0, 0, 0);
      }

      // Detonation!
      if (tnt.fuseTime <= 0) {
        this.detonate(tnt.position);
        this.tntGroup.remove(tnt.mesh);
        (tnt.mesh.material as THREE.Material).dispose();
        this.primedTntList.splice(i, 1);
      }
    }

    this.updateParticles(dt);
  }

  // Execute authentic Minecraft explosion (coalesced single batch edit = zero frame freeze)
  public detonate(pos: THREE.Vector3, blastRadius: number = 3.5) {
    this.sounds.playExplosion();

    const originX = pos.x;
    const originY = pos.y;
    const originZ = pos.z;

    // 1. Collect all blocks destroyed in blast sphere and apply as a single coalesced batch
    const edits: { x: number; y: number; z: number; block: Block }[] = [];
    const rInt = Math.ceil(blastRadius);
    for (let dx = -rInt; dx <= rInt; dx++) {
      for (let dy = -rInt; dy <= rInt; dy++) {
        for (let dz = -rInt; dz <= rInt; dz++) {
          const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
          if (dist <= blastRadius) {
            const bx = Math.floor(originX + dx);
            const by = Math.floor(originY + dy);
            const bz = Math.floor(originZ + dz);

            const block = this.world.getBlock(bx, by, bz);
            if (block !== Block.AIR && block !== Block.BEDROCK) {
              edits.push({ x: bx, y: by, z: bz, block: Block.AIR });

              // 40% chance to drop item
              if (Math.random() < 0.4) {
                this.onSpawnDropItem?.(block, 1, new THREE.Vector3(bx + 0.5, by + 0.5, bz + 0.5));
              }
            }
          }
        }
      }
    }
    if (edits.length > 0) {
      if (typeof this.world.setBlocksBatch === 'function') {
        this.world.setBlocksBatch(edits);
      } else {
        for (let i = 0; i < edits.length; i++) {
          const e = edits[i];
          this.world.setBlock(e.x, e.y, e.z, e.block);
        }
      }
    }

    // 2. Damage & Knockback nearby Player
    if (this.player) {
      const pDist = this.player.position.distanceTo(pos);
      if (pDist < blastRadius * 2.2) {
        const damage = Math.round((1 - pDist / (blastRadius * 2.2)) * 14);
        if (damage > 0) {
          const knockDir = this.player.position.clone().sub(pos).normalize();
          this.player.takeDamage(damage);
          this.player.velocity.addScaledVector(knockDir, 8.0);
        }
      }
    }

    // 3. Damage & Knockback nearby Mobs
    if (this.mobManager) {
      for (const mob of this.mobManager.mobs) {
        if (!mob.isAlive) continue;
        const mDist = mob.position.distanceTo(pos);
        if (mDist < blastRadius * 2.2) {
          const damage = Math.round((1 - mDist / (blastRadius * 2.2)) * 16);
          if (damage > 0) {
            const knockDir = mob.position.clone().sub(pos).normalize();
            mob.takeDamage(damage, knockDir.multiplyScalar(6.0));
          }
        }
      }
    }

    // 4. Spawn Explosion Particles via pooled InstancedMesh (or shared fallback pool)
    this.spawnExplosionParticles(pos);
  }

  private spawnExplosionParticles(pos: THREE.Vector3) {
    const colors = [0xffffff, 0x444444, 0x777777, 0xff7700, 0xff2200];
    if (this.particleEmitter) {
      for (let i = 0; i < colors.length; i++) {
        this.particleEmitter.spawnBurst(pos.x, pos.y + 0.4, pos.z, colors[i], 10, {
          speed: 7.5,
          size: 0.24,
          maxAge: 0.85,
          upwardBias: 3.2,
          spread: 0.9,
          kind: i === 1 || i === 2 ? 'smoke' : 'ember'
        });
      }
      return;
    }

    for (let i = 0; i < 48; i++) {
      const col = colors[Math.floor(Math.random() * colors.length)];
      const pMesh = new THREE.Mesh(_sharedExplosionGeo, getSharedExplosionMat(col));
      pMesh.position.copy(pos);
      const s = 0.75 + Math.random() * 1.25;
      pMesh.scale.setScalar(s);
      pMesh.userData = {
        vel: new THREE.Vector3(
          (Math.random() - 0.5) * 12.0,
          Math.random() * 10.0 + 2.0,
          (Math.random() - 0.5) * 12.0
        ),
        age: 0,
        maxAge: 0.9
      };
      this.particleGroup.add(pMesh);
    }
  }

  private updateParticles(dt: number) {
    for (let i = this.particleGroup.children.length - 1; i >= 0; i--) {
      const pMesh = this.particleGroup.children[i] as THREE.Mesh;
      const u = pMesh.userData;
      u.age += dt;
      if (u.age >= u.maxAge) {
        this.particleGroup.remove(pMesh);
        continue;
      }
      u.vel.y -= 14.0 * dt;
      pMesh.position.addScaledVector(u.vel, dt);
      pMesh.rotation.x += 12.0 * dt;
      pMesh.rotation.z += 12.0 * dt;
    }
  }

  public dispose() {
    this.scene.remove(this.tntGroup);
    this.scene.remove(this.particleGroup);
    this.primedTntList = [];
    this.leverStates.clear();
    this.powerMap.clear();
  }
}
