import * as THREE from 'three';
import { World } from '../world/World';
import { SoundManager } from '../audio/SoundManager';
import { Mob, MobResourceCache, MobType } from './Mob';
import { Block, BLOCK_DEFS } from '../world/BlockTypes';
import { DayNightCycle } from '../gameplay/DayNightCycle';
import { BiomeType, TerrainGenerator } from '../world/TerrainGenerator';
import { GhastFireball } from './GhastFireball';
import { ArrowEntity } from './ArrowEntity';
import type { WorkerDimension } from '../world/ChunkWorker';
import type { SerializedMobSnapshotEntry } from '../multiplayer/Protocol';
import type { PathfindBudget } from './MobPathfinder';
import { SeededRng } from '../core/Rng';

export const DEFAULT_MAX_AI_UPDATES_PER_TICK = 12;

export interface MobPacingStats {
  totalMobs: number;
  aiUpdatesLastTick: number;
  aiSkippedLastTick: number;
  visualUpdatesLastFrame: number;
  visualSkippedLastFrame: number;
}

export function computeMobAnimLodStride(distSq: number): 1 | 2 | 4 {
  if (distSq <= 24 * 24) return 1;
  if (distSq <= 42 * 42) return 2;
  return 4;
}

export class MobManager {
  public mobs: Mob[] = [];
  public fireballs: GhastFireball[] = [];
  public enemyArrows: ArrowEntity[] = [];
  public dragonDefeated: boolean = false;
  public onDragonDefeated?: () => void;
  public spawnerCooldowns: Map<string, number> = new Map();
  public remoteGuestMode: boolean = false;
  private guestTargets: Map<number, { x: number; y: number; z: number; yaw: number }> = new Map();
  private nextMobId: number = 1;
  private scene: THREE.Scene;
  private world: World;
  private sounds: SoundManager;

  // Max active mobs in simulation radius (scaled by graphics preset)
  public maxMobs: number = 16;
  public maxAiUpdatesPerTick: number = DEFAULT_MAX_AI_UPDATES_PER_TICK;
  public rng: SeededRng;
  private simTickCounter: number = 0;
  private visualFrameCounter: number = 0;
  private aiRobinCursor: number = 0;
  private aiActiveMask: Uint8Array = new Uint8Array(64);
  private aiDistSqScratch: Float64Array = new Float64Array(64);
  private aiStrideScratch: Uint8Array = new Uint8Array(64);
  private mobSimDtCarry: Map<number, number> = new Map();
  private mobVisualDtCarry: Map<number, number> = new Map();
  private pacingStats: MobPacingStats = {
    totalMobs: 0,
    aiUpdatesLastTick: 0,
    aiSkippedLastTick: 0,
    visualUpdatesLastFrame: 0,
    visualSkippedLastFrame: 0
  };
  private spawnTimer: number = 8.0;
  private aquaticSpawnTimer: number = 1.0;

  // Particle group for mob death poof & creeper explosions
  private particleGroup: THREE.Group;

  // Shared particle geometries & materials (zero per-particle allocation/leak)
  private sharedHeartGeo: THREE.BoxGeometry;
  private sharedPoofGeo: THREE.BoxGeometry;
  private sharedExplosionGeo: THREE.BoxGeometry;
  private sharedBurnGeo: THREE.BoxGeometry;
  private sharedHeartMat: THREE.MeshBasicMaterial;
  private sharedPoofMat: THREE.MeshBasicMaterial;
  private sharedBurnMat: THREE.MeshBasicMaterial;
  private sharedExplosionMats: THREE.MeshBasicMaterial[];
  private sharedMaterialsSet: Set<THREE.Material>;
  private sharedGeometriesSet: Set<THREE.BufferGeometry>;
  private readonly zeroKnockback = new THREE.Vector3(0, 0, 0);
  private readonly rayScratch = new THREE.Ray();
  private readonly boxScratch = new THREE.Box3();
  private readonly hitScratch = new THREE.Vector3();
  private readonly pathBudgetScratch: PathfindBudget = { remainingNodes: 256 };
  private particlePool: THREE.Mesh[] = [];

  // Callbacks
  public onVillagerInteract?: (villager: Mob) => void;
  public onSpawnDropItem?: (id: number, count: number, pos: THREE.Vector3) => void;
  public onPlayerDamage?: (damage: number) => void;
  public particleEmitter?: (type: 'heart' | 'poof' | 'explosion' | 'burn', pos: THREE.Vector3, radius?: number) => void;
  public particleSystem?: any;

  constructor(scene: THREE.Scene, world: World, sounds: SoundManager) {
    this.scene = scene;
    this.world = world;
    this.sounds = sounds;
    const worldSeed = (world as { generator?: { seed?: number } })?.generator?.seed ?? 2026;
    this.rng = new SeededRng((worldSeed | 0) ^ 0x4d4f4253);

    this.particleGroup = new THREE.Group();
    this.scene.add(this.particleGroup);

    this.sharedHeartGeo = new THREE.BoxGeometry(0.12, 0.12, 0.12);
    this.sharedPoofGeo = new THREE.BoxGeometry(0.12, 0.12, 0.12);
    this.sharedExplosionGeo = new THREE.BoxGeometry(0.2, 0.2, 0.2);
    this.sharedBurnGeo = new THREE.BoxGeometry(0.1, 0.1, 0.1);

    this.sharedHeartMat = new THREE.MeshBasicMaterial({ color: 0xff3366, transparent: true, opacity: 0.95 });
    this.sharedPoofMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9 });
    this.sharedBurnMat = new THREE.MeshBasicMaterial({ color: 0xff6600 });
    const expColors = [0x555555, 0x888888, 0xff7722, 0xffbb33, 0xffffff];
    this.sharedExplosionMats = expColors.map(
      (color) => new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.95 })
    );

    this.sharedMaterialsSet = new Set<THREE.Material>([
      this.sharedHeartMat,
      this.sharedPoofMat,
      this.sharedBurnMat,
      ...this.sharedExplosionMats
    ]);
    this.sharedGeometriesSet = new Set<THREE.BufferGeometry>([
      this.sharedHeartGeo,
      this.sharedPoofGeo,
      this.sharedExplosionGeo,
      this.sharedBurnGeo
    ]);
  }

  public setSeed(seed: number | string): void {
    this.rng.reset(typeof seed === 'number' ? ((seed | 0) ^ 0x4d4f4253) : `${seed}:mobs`);
  }

  public setMobCapForPreset(preset: string): void {
    const p = (preset || '').toLowerCase();
    if (p === 'potato') this.maxMobs = 8;
    else if (p === 'low') this.maxMobs = 12;
    else if (p === 'high') this.maxMobs = 20;
    else if (p === 'ultra') this.maxMobs = 24;
    else if (p === 'cinematic') this.maxMobs = 28;
    else this.maxMobs = 16;
  }

  public spawnMob(type: MobType, x: number, y: number, z: number, explicitId?: number): Mob {
    const id = explicitId !== undefined ? explicitId : this.nextMobId++;
    if (explicitId !== undefined && explicitId >= this.nextMobId) {
      this.nextMobId = explicitId + 1;
    }
    const mob = new Mob(id, type, new THREE.Vector3(x, y, z), this.scene, this.sounds);
    mob.onSpawnFireball = (pos, dir) => this.spawnFireball(pos, dir);
    mob.onSpawnArrow = (pos, dir) => this.spawnEnemyArrow(pos, dir);
    mob.onTeleport = (from, to) => {
      this.particleEmitter?.('poof', from);
      this.particleEmitter?.('poof', to);
    };
    mob.onPigmanAggro = (pos) => this.alertNearbyPigmen(pos);
    mob.onSpawnHearts = (pos) => this.createHeartParticles(pos);
    this.mobs.push(mob);
    return mob;
  }

  public findMobById(mobId: number): Mob | undefined {
    for (let i = 0; i < this.mobs.length; i++) {
      if (this.mobs[i].id === mobId && this.mobs[i].isAlive) return this.mobs[i];
    }
    return undefined;
  }

  public exportMobSnapshot(_dim: WorkerDimension, maxCount: number = 16): SerializedMobSnapshotEntry[] {
    const out: SerializedMobSnapshotEntry[] = [];
    for (let i = 0; i < this.mobs.length && out.length < maxCount; i++) {
      const m = this.mobs[i];
      if (!m.isAlive) continue;
      out.push({
        id: m.id,
        type: m.type,
        x: Number(m.position.x.toFixed(2)),
        y: Number(m.position.y.toFixed(2)),
        z: Number(m.position.z.toFixed(2)),
        yaw: Number(m.rotationY.toFixed(3)),
        hp: Number(m.health.toFixed(1)),
        maxHp: m.maxHealth,
        baby: m.isBaby || undefined,
        angry: m.isAngry || undefined
      });
    }
    return out;
  }

  public applyMobSnapshot(dim: WorkerDimension, snapshots: SerializedMobSnapshotEntry[]) {
    if (dim !== this.world.currentDimension) return;
    const activeIds = new Set<number>();
    for (const s of snapshots) {
      activeIds.add(s.id);
      let mob = this.mobs.find((m) => m.id === s.id);
      if (!mob) {
        mob = this.spawnMob(s.type as MobType, s.x, s.y, s.z, s.id);
        if (s.baby) {
          mob.isBaby = true;
          mob.group.scale.set(0.5, 0.5, 0.5);
        }
      }
      if (mob.health > s.hp) {
        mob.hurtTimer = 0.22;
      }
      mob.health = s.hp;
      mob.maxHealth = s.maxHp;
      mob.isAngry = Boolean(s.angry);
      this.guestTargets.set(s.id, { x: s.x, y: s.y, z: s.z, yaw: s.yaw });
    }

    for (let i = this.mobs.length - 1; i >= 0; i--) {
      const mob = this.mobs[i];
      if (!activeIds.has(mob.id)) {
        this.guestTargets.delete(mob.id);
        this.mobSimDtCarry.delete(mob.id);
        this.mobVisualDtCarry.delete(mob.id);
        mob.dispose();
        this.mobs.splice(i, 1);
      }
    }
  }

  public getActiveBossInfo(): { name: string; health: number; maxHealth: number } | null {
    for (const mob of this.mobs) {
      if (mob.isAlive && mob.isBoss) {
        return {
          name: mob.type === MobType.ENDER_DRAGON ? 'Ender Dragon' : mob.type,
          health: mob.health,
          maxHealth: mob.maxHealth
        };
      }
    }
    return null;
  }

  public spawnEnemyArrow(pos: THREE.Vector3, dir: THREE.Vector3) {
    const arrow = new ArrowEntity(this.scene, this.sounds, pos, dir, 0.72);
    this.enemyArrows.push(arrow);
  }

  public tickSpawners(dt: number, playerPos: THREE.Vector3) {
    // Decrement active cooldowns
    for (const [key, cd] of this.spawnerCooldowns.entries()) {
      if (cd - dt <= 0) {
        this.spawnerCooldowns.delete(key);
      } else {
        this.spawnerCooldowns.set(key, cd - dt);
      }
    }

    if (this.mobs.length >= this.maxMobs) return;

    const pChunkX = Math.floor(playerPos.x) >> 4;
    const pChunkZ = Math.floor(playerPos.z) >> 4;

    for (let dcx = -1; dcx <= 1; dcx++) {
      for (let dcz = -1; dcz <= 1; dcz++) {
        const chunk = this.world.getChunk(pChunkX + dcx, pChunkZ + dcz);
        if (!chunk) continue;

        const spawners = chunk.getSpawnerPositions();
        for (let s = 0; s < spawners.length; s++) {
          if (this.mobs.length >= this.maxMobs) return;
          const [sx, sy, sz] = spawners[s];
          const dx = sx + 0.5 - playerPos.x;
          const dy = sy + 0.5 - playerPos.y;
          const dz = sz + 0.5 - playerPos.z;
          if (dx * dx + dy * dy + dz * dz > 16 * 16) continue;

          const key = `${sx},${sy},${sz}`;
          if (this.spawnerCooldowns.has(key)) continue;

          // Count existing mobs near this spawner (cap <= 4)
          let localCount = 0;
          for (const m of this.mobs) {
            if (!m.isAlive) continue;
            const mdx = m.position.x - (sx + 0.5);
            const mdy = m.position.y - sy;
            const mdz = m.position.z - (sz + 0.5);
            if (mdx * mdx + mdy * mdy + mdz * mdz <= 12 * 12) {
              localCount++;
            }
          }
          if (localCount >= 4) {
            this.spawnerCooldowns.set(key, 6.0);
            continue;
          }

          this.spawnerCooldowns.set(key, 10.0);

          let spawnType: MobType;
          if (this.world.currentDimension === 'nether') {
            spawnType = MobType.BLAZE;
          } else {
            const hash = Math.abs((sx * 73856093) ^ (sy * 19349663) ^ (sz * 83492791)) % 3;
            spawnType = hash === 0 ? MobType.ZOMBIE : hash === 1 ? MobType.SKELETON : MobType.SPIDER;
          }

          for (let attempt = 0; attempt < 4; attempt++) {
            const ox = sx + Math.floor((this.rng.next() - 0.5) * 5);
            const oz = sz + Math.floor((this.rng.next() - 0.5) * 5);
            const b = this.world.getBlock(ox, sy, oz);
            const above = this.world.getBlock(ox, sy + 1, oz);
            if (b === Block.AIR && above === Block.AIR) {
              this.spawnMob(spawnType, ox + 0.5, sy + 0.1, oz + 0.5);
              break;
            }
          }
        }
      }
    }
  }

  public spawnFireball(pos: THREE.Vector3, dir: THREE.Vector3) {
    const fireball = new GhastFireball(this.scene, this.world, this.sounds, pos, dir, 14.0, this.particleSystem);
    this.fireballs.push(fireball);
  }

  public alertNearbyPigmen(pigmanPos: THREE.Vector3) {
    for (const mob of this.mobs) {
      if (mob.type === MobType.ZOMBIE_PIGMAN && !mob.isAngry) {
        if (mob.position.distanceTo(pigmanPos) < 28) {
          mob.isAngry = true;
          mob.isHostile = true;
          (mob as any).moveSpeed = 4.2;
        }
      }
    }
  }

  // Player melee swing can deflect incoming Ghast fireball back in crosshair direction!
  public deflectFireball(playerPos: THREE.Vector3, lookDir: THREE.Vector3): boolean {
    const playerCenterY = playerPos.y + 0.9;
    for (const fb of this.fireballs) {
      if (!fb.isAlive) continue;
      const dx = fb.position.x - playerPos.x;
      const dy = fb.position.y - playerCenterY;
      const dz = fb.position.z - playerPos.z;
      if (dx * dx + dy * dy + dz * dz < 3.4 * 3.4) {
        fb.deflect(lookDir);
        return true;
      }
    }
    return false;
  }

  // Spawn natural herds, village villagers, bees/rabbits, and swimming fish
  public spawnNaturalHerds(playerPos: THREE.Vector3) {
    const playerCX = Math.floor(playerPos.x) >> 4;
    const playerCZ = Math.floor(playerPos.z) >> 4;
    const tryPickLoadedSurface = (
      attempts: number,
      minDist: number,
      maxDist: number,
      baseAngle: number,
      requireGrass: boolean
    ): { x: number; y: number; z: number } | null => {
      for (let i = 0; i < attempts; i++) {
        const angle = i < 4 ? baseAngle + i * (Math.PI * 0.5) : this.rng.next() * Math.PI * 2;
        const dist = minDist + this.rng.next() * (maxDist - minDist);
        const cx = Math.floor(playerPos.x + Math.sin(angle) * dist);
        const cz = Math.floor(playerPos.z + Math.cos(angle) * dist);
        if (!this.world.getChunk(cx >> 4, cz >> 4)) continue;
        const cy = this.world.getSafeSpawnHeight(cx, cz);
        const below = this.world.getBlock(cx, cy - 1, cz);
        if (requireGrass) {
          if (below === Block.GRASS || below === Block.MOSS_BLOCK) {
            return { x: cx, y: cy, z: cz };
          }
        } else if (cy >= 48 && below !== Block.WATER && below !== Block.LAVA && BLOCK_DEFS[below]?.solid) {
          return { x: cx, y: cy, z: cz };
        }
      }
      const cardinalTargets: readonly [number, number][] = [
        [(playerCX - 1) * 16 + 8, playerCZ * 16 + 8],
        [(playerCX + 1) * 16 + 8, playerCZ * 16 + 8],
        [playerCX * 16 + 8, (playerCZ - 1) * 16 + 8],
        [playerCX * 16 + 8, (playerCZ + 1) * 16 + 8],
        [playerCX * 16 + 8, playerCZ * 16 + 8]
      ];
      for (let i = 0; i < cardinalTargets.length; i++) {
        const [cx, cz] = cardinalTargets[i];
        if (!this.world.getChunk(cx >> 4, cz >> 4)) continue;
        const cy = this.world.getSafeSpawnHeight(cx, cz);
        const below = this.world.getBlock(cx, cy - 1, cz);
        if (requireGrass ? below === Block.GRASS || below === Block.MOSS_BLOCK : cy >= 48) {
          return { x: cx, y: cy, z: cz };
        }
      }
      return null;
    };

    // 1. Natural animal herd (2-3 cows/sheep/pigs/rabbits) inside already-generated chunks only
    const animalTypes = [MobType.COW, MobType.SHEEP, MobType.PIG, MobType.RABBIT];
    const herdType = animalTypes[Math.floor(this.rng.next() * animalTypes.length)];
    const herdAngle = this.rng.next() * Math.PI * 2;
    const herdCount = 2 + Math.floor(this.rng.next() * 2); // 2 or 3 animals
    const herdAnchor = tryPickLoadedSurface(10, 10, 24, herdAngle, true);
    if (herdAnchor) {
      for (let i = 0; i < herdCount; i++) {
        const offsetX = herdAnchor.x + Math.floor((this.rng.next() - 0.5) * 5);
        const offsetZ = herdAnchor.z + Math.floor((this.rng.next() - 0.5) * 5);
        if (!this.world.getChunk(offsetX >> 4, offsetZ >> 4)) continue;
        const y = this.world.getSafeSpawnHeight(offsetX, offsetZ);
        const blockBelow = this.world.getBlock(offsetX, y - 1, offsetZ);
        if (blockBelow === Block.GRASS || blockBelow === Block.MOSS_BLOCK) {
          this.spawnMob(herdType, offsetX + 0.5, y + 0.1, offsetZ + 0.5);
        }
      }
    }

    // 1b. Buzzing bee near loaded spawn cross / wildflower meadows
    const beeSpot = tryPickLoadedSurface(6, 10, 20, herdAngle + 1.4, false);
    if (beeSpot && beeSpot.y >= 48) {
      this.spawnMob(MobType.BEE, beeSpot.x + 0.5, beeSpot.y + 1.3, beeSpot.z + 0.5);
    }

    // 2. Spawn Villagers and an Iron Golem guardian in the guaranteed spawn village at chunk (1, 0)
    if (this.world.getChunk(23 >> 4, 7 >> 4)) {
      const v1Y = this.world.getSafeSpawnHeight(23, 7);
      if (v1Y > 10) {
        this.spawnMob(MobType.VILLAGER, 23.5, v1Y + 0.1, 7.5);
        const v2Y = this.world.getSafeSpawnHeight(25, 8);
        this.spawnMob(MobType.VILLAGER, 25.5, v2Y + 0.1, 8.5);
        const gY = this.world.getSafeSpawnHeight(24, 9);
        this.spawnMob(MobType.IRON_GOLEM, 24.5, gY + 0.1, 9.5);
      }
    }

    // 3. Search nearby loaded water chunks to spawn swimming fish schools
    for (let search = 0; search < 32; search++) {
      const fx = Math.floor(playerPos.x + (this.rng.next() - 0.5) * 48);
      const fz = Math.floor(playerPos.z + (this.rng.next() - 0.5) * 48);
      if (!this.world.getChunk(fx >> 4, fz >> 4)) continue;
      for (let fy = 20; fy <= 48; fy++) {
        if (this.world.getBlock(fx, fy, fz) === Block.WATER) {
          const fishType = this.rng.next() < 0.5 ? MobType.COD : MobType.SALMON;
          this.spawnMob(fishType, fx + 0.5, fy + 0.5, fz + 0.5);
          this.spawnMob(fishType, fx + 1.2, fy + 0.5, fz + 0.8);
          this.spawnMob(fishType, fx - 0.8, fy + 0.5, fz + 1.1);
          search += 8;
          break;
        }
      }
    }
  }

  public update(dt: number, playerPos: THREE.Vector3, dayNight: DayNightCycle, playerHeldItemId: number = 0) {
    if (this.remoteGuestMode) {
      this.syncVisuals(1, dt, playerPos);
      return;
    }
    this.stepSimulation(dt, playerPos, dayNight, playerHeldItemId, true);
    this.updateParticles(dt);
  }

  public getPacingStats(): MobPacingStats {
    return {
      totalMobs: this.mobs.length,
      aiUpdatesLastTick: this.pacingStats.aiUpdatesLastTick,
      aiSkippedLastTick: this.pacingStats.aiSkippedLastTick,
      visualUpdatesLastFrame: this.pacingStats.visualUpdatesLastFrame,
      visualSkippedLastFrame: this.pacingStats.visualSkippedLastFrame
    };
  }

  public stepSimulation(
    dt: number,
    playerPos: THREE.Vector3,
    dayNight: DayNightCycle,
    playerHeldItemId: number = 0,
    runAnimations: boolean = false,
    maxAiUpdatesPerTick: number = this.maxAiUpdatesPerTick
  ) {
    if (this.remoteGuestMode) return;

    this.simTickCounter = (this.simTickCounter + 1) | 0;
    const pathBudget = this.pathBudgetScratch;
    pathBudget.remainingNodes = 256;

    // Immediately manifest the Ender Dragon when entering The End
    if (this.world.currentDimension === 'end' && !this.dragonDefeated) {
      let hasDragon = false;
      for (let i = 0; i < this.mobs.length; i++) {
        if (this.mobs[i].type === MobType.ENDER_DRAGON) {
          hasDragon = true;
          break;
        }
      }
      if (!hasDragon) {
        this.spawnMob(MobType.ENDER_DRAGON, 0, 74, 0);
      }
    }

    // 1. Spawner routine (natural mob cap + active dungeon/fortress Block.SPAWNER ticking)
    this.tickSpawners(dt, playerPos);

    this.spawnTimer -= dt;
    if (this.spawnTimer <= 0) {
      this.spawnTimer = 14.0;
      this.trySpawnNaturalMobs(playerPos, dayNight);
    }

    // Aquatic fish spawner (maintains swimming schools of fish in rivers, oceans, and lakes)
    this.aquaticSpawnTimer -= dt;
    if (this.aquaticSpawnTimer <= 0) {
      this.aquaticSpawnTimer = 3.2;
      this.trySpawnAquaticFish(playerPos);
    }

    // 2. Plan AI update budget & distance-staggered pacing when mob count is high
    const mobCount = this.mobs.length;
    if (mobCount > this.aiActiveMask.length) {
      const nextCap = Math.max(mobCount, this.aiActiveMask.length * 2);
      this.aiActiveMask = new Uint8Array(nextCap);
      this.aiDistSqScratch = new Float64Array(nextCap);
      this.aiStrideScratch = new Uint8Array(nextCap);
    }

    for (let i = 0; i < mobCount; i++) {
      const mob = this.mobs[i];
      const dx = mob.position.x - playerPos.x;
      const dy = mob.position.y - playerPos.y;
      const dz = mob.position.z - playerPos.z;
      const distSq = dx * dx + dy * dy + dz * dz;
      this.aiDistSqScratch[i] = distSq;
      this.aiStrideScratch[i] = computeMobAnimLodStride(distSq);
    }

    const effectiveCap = Math.max(0, Math.floor(maxAiUpdatesPerTick));
    if (mobCount <= effectiveCap) {
      this.aiActiveMask.fill(1, 0, mobCount);
    } else if (mobCount > 0) {
      this.aiActiveMask.fill(0, 0, mobCount);
      let remaining = effectiveCap;
      const start = this.aiRobinCursor % mobCount;

      // Pass 1: Close mobs (stride === 1), bosses, and hurt mobs get AI budget priority
      for (let k = 0; k < mobCount && remaining > 0; k++) {
        const idx = (start + k) % mobCount;
        const mob = this.mobs[idx];
        if (!mob.isAlive) continue;
        if (this.aiStrideScratch[idx] === 1 || mob.isBoss || mob.hurtTimer > 0) {
          this.aiActiveMask[idx] = 1;
          remaining--;
        }
      }

      // Pass 2: Far mobs (stride > 1) stagger by (simTickCounter + mob.id) % stride === 0
      for (let k = 0; k < mobCount && remaining > 0; k++) {
        const idx = (start + k) % mobCount;
        if (this.aiActiveMask[idx] === 1) continue;
        const mob = this.mobs[idx];
        if (!mob.isAlive) continue;
        const stride = this.aiStrideScratch[idx];
        if (((this.simTickCounter + mob.id) % stride) === 0) {
          this.aiActiveMask[idx] = 1;
          remaining--;
        }
      }

      this.aiRobinCursor = (this.aiRobinCursor + 1) % mobCount;
    }

    // 3. Update active mobs
    let aiUpdates = 0;
    let aiSkipped = 0;
    const isDay = dayNight.isDay;
    for (let i = mobCount - 1; i >= 0; i--) {
      const mob = this.mobs[i];

      // Spiders are neutral during bright outdoor daytime unless provoked or sheltered
      if (mob.type === MobType.SPIDER) {
        mob.isHostile = !isDay || mob.isAngry || !this.isExposedToSky(mob.position.x, mob.position.y, mob.position.z);
      }

      // Daylight burning for zombies & skeletons (1 damage per second, independent of framerate)
      if ((mob.type === MobType.ZOMBIE || mob.type === MobType.SKELETON) && isDay && mob.isAlive) {
        const exposedToSky = this.isExposedToSky(mob.position.x, mob.position.y, mob.position.z);
        if (exposedToSky) {
          mob.daylightBurnTimer += dt;
          if (mob.daylightBurnTimer >= 1.0) {
            mob.daylightBurnTimer -= 1.0;
            this.spawnBurnParticles(mob.position);
            mob.takeDamage(1, this.zeroKnockback);
          }
        } else {
          mob.daylightBurnTimer = 0;
        }
      } else if (mob.daylightBurnTimer > 0) {
        mob.daylightBurnTimer = 0;
      }

      const lodStride = this.aiStrideScratch[i];
      if (this.aiActiveMask[i] === 1) {
        const carry = this.mobSimDtCarry.get(mob.id) ?? 0;
        if (carry > 0) {
          this.mobSimDtCarry.set(mob.id, 0);
        }
        const effectiveDt = carry > 0 ? Math.min(0.12, dt + carry) : dt;
        const animateMob = runAnimations && (((this.simTickCounter + mob.id) % lodStride) === 0);

        mob.update(
          effectiveDt,
          this.world,
          playerPos,
          (amt) => this.onPlayerDamage?.(amt),
          (pos, radius) => this.createExplosionEffect(pos, radius),
          this.mobs,
          playerHeldItemId,
          pathBudget,
          animateMob
        );
        aiUpdates++;
      } else {
        this.mobSimDtCarry.set(mob.id, Math.min(0.12, (this.mobSimDtCarry.get(mob.id) ?? 0) + dt));
        aiSkipped++;
      }

      // If mob died, spawn death poof particles and valid item drops (count > 0)
      if (!mob.isAlive) {
        this.createDeathPoof(mob.position);
        const drops = mob.getDeathDrops();
        for (const drop of drops) {
          if (drop.count > 0) {
            this.onSpawnDropItem?.(drop.id, drop.count, mob.position.clone());
          }
        }
        if (mob.type === MobType.ENDER_DRAGON && !this.dragonDefeated) {
          this.dragonDefeated = true;
          this.world.setBlock(0, 56, 0, Block.BEDROCK);
          for (let dx = -1; dx <= 1; dx++) {
            for (let dz = -1; dz <= 1; dz++) {
              this.world.setBlock(dx, 55, dz, Block.END_PORTAL);
            }
          }
          this.onDragonDefeated?.();
        }
        this.mobSimDtCarry.delete(mob.id);
        this.mobVisualDtCarry.delete(mob.id);
        mob.dispose();
        this.mobs.splice(i, 1);
        continue;
      }

      // Despawn non-village / non-boss mobs that are far from player (> 54 blocks)
      if (mob.type !== MobType.VILLAGER && mob.type !== MobType.IRON_GOLEM && !mob.isBoss) {
        const distSq = this.aiDistSqScratch[i];
        if (distSq > 54 * 54) {
          this.mobSimDtCarry.delete(mob.id);
          this.mobVisualDtCarry.delete(mob.id);
          mob.dispose();
          this.mobs.splice(i, 1);
        }
      }
    }

    this.pacingStats.totalMobs = this.mobs.length;
    this.pacingStats.aiUpdatesLastTick = aiUpdates;
    this.pacingStats.aiSkippedLastTick = aiSkipped;

    // 4. Update active Ghast / Blaze / Dragon fireballs
    for (let i = this.fireballs.length - 1; i >= 0; i--) {
      const fb = this.fireballs[i];
      fb.update(
        dt,
        playerPos,
        (dmg: number) => this.onPlayerDamage?.(dmg),
        (pos: THREE.Vector3, rad: number) => this.createExplosionEffect(pos, rad)
      );
      if (!fb.isAlive) {
        fb.dispose();
        this.fireballs.splice(i, 1);
      }
    }

    // 4b. Update Skeleton arrows targeting the player
    for (let i = this.enemyArrows.length - 1; i >= 0; i--) {
      const arrow = this.enemyArrows[i];
      const alive = arrow.update(dt, this.world);
      if (!alive || !arrow.isAlive) {
        arrow.dispose();
        this.enemyArrows.splice(i, 1);
        continue;
      }
      if (!arrow.isStuck) {
        const dx = arrow.position.x - playerPos.x;
        const dz = arrow.position.z - playerPos.z;
        const dy = arrow.position.y - playerPos.y;
        if (dx * dx + dz * dz < 0.5 * 0.5 && dy >= -0.1 && dy <= 1.85) {
          this.onPlayerDamage?.(4);
          arrow.dispose();
          this.enemyArrows.splice(i, 1);
        }
      }
    }
  }

  public syncVisuals(alpha: number, dt: number, playerPos?: THREE.Vector3) {
    if (this.remoteGuestMode) {
      const blend = 1 - Math.exp(-12.0 * dt);
      let guestUpdates = 0;
      for (const mob of this.mobs) {
        if (!mob.isAlive) continue;
        const t = this.guestTargets.get(mob.id);
        if (t) {
          mob.position.x = THREE.MathUtils.lerp(mob.position.x, t.x, blend);
          mob.position.y = THREE.MathUtils.lerp(mob.position.y, t.y, blend);
          mob.position.z = THREE.MathUtils.lerp(mob.position.z, t.z, blend);
          let diff = t.yaw - mob.rotationY;
          while (diff > Math.PI) diff -= Math.PI * 2;
          while (diff < -Math.PI) diff += Math.PI * 2;
          mob.rotationY += diff * blend;
        }
        if (mob.hurtTimer > 0) {
          mob.hurtTimer = Math.max(0, mob.hurtTimer - dt);
        }
        mob.group.position.copy(mob.position);
        mob.group.rotation.y = mob.rotationY;
        guestUpdates++;
      }
      this.pacingStats.totalMobs = this.mobs.length;
      this.pacingStats.visualUpdatesLastFrame = guestUpdates;
      this.pacingStats.visualSkippedLastFrame = 0;
      this.updateParticles(dt);
      return;
    }

    if (playerPos) {
      this.visualFrameCounter = (this.visualFrameCounter + 1) | 0;
    }
    let visualUpdates = 0;
    let visualSkipped = 0;
    for (const mob of this.mobs) {
      if (!mob.isAlive) continue;
      if (!playerPos) {
        const carry = this.mobVisualDtCarry.get(mob.id) ?? 0;
        if (carry > 0) {
          this.mobVisualDtCarry.set(mob.id, 0);
        }
        mob.syncVisuals(alpha, dt + carry, true);
        visualUpdates++;
        continue;
      }

      const dx = mob.position.x - playerPos.x;
      const dy = mob.position.y - playerPos.y;
      const dz = mob.position.z - playerPos.z;
      const stride = computeMobAnimLodStride(dx * dx + dy * dy + dz * dz);

      if (stride === 1 || mob.isBoss || mob.hurtTimer > 0 || ((this.visualFrameCounter + mob.id) % stride) === 0) {
        const carry = this.mobVisualDtCarry.get(mob.id) ?? 0;
        if (carry > 0) {
          this.mobVisualDtCarry.set(mob.id, 0);
        }
        mob.syncVisuals(alpha, dt + carry, true);
        visualUpdates++;
      } else {
        this.mobVisualDtCarry.set(mob.id, Math.min(0.25, (this.mobVisualDtCarry.get(mob.id) ?? 0) + dt));
        visualSkipped++;
      }
    }

    this.pacingStats.totalMobs = this.mobs.length;
    this.pacingStats.visualUpdatesLastFrame = visualUpdates;
    this.pacingStats.visualSkippedLastFrame = visualSkipped;

    // 5. Update particle effects (death poof, explosions, fire)
    this.updateParticles(dt);
  }

  // Raycast against mob bounding volumes for attacks / right-click interaction
  public raycastMob(rayOrigin: THREE.Vector3, rayDir: THREE.Vector3, maxDist: number = 3.8): Mob | null {
    let closestMob: Mob | null = null;
    let closestDist = maxDist;

    this.rayScratch.set(rayOrigin, rayDir);
    const mobBox = this.boxScratch;
    const intersection = this.hitScratch;

    for (const mob of this.mobs) {
      if (!mob.isAlive) continue;

      const halfW = mob.width / 2;
      const halfD = mob.depth / 2;
      mobBox.min.set(mob.position.x - halfW, mob.position.y, mob.position.z - halfD);
      mobBox.max.set(mob.position.x + halfW, mob.position.y + mob.height, mob.position.z + halfD);

      if (this.rayScratch.intersectBox(mobBox, intersection)) {
        const dist = rayOrigin.distanceTo(intersection);
        if (dist < closestDist) {
          closestDist = dist;
          closestMob = mob;
        }
      }
    }

    return closestMob;
  }

  private trySpawnNaturalMobs(playerPos: THREE.Vector3, dayNight: DayNightCycle) {
    if (this.world.currentDimension === 'end') {
      if (!this.dragonDefeated && !this.mobs.some((m) => m.type === MobType.ENDER_DRAGON)) {
        this.spawnMob(MobType.ENDER_DRAGON, 0, 74, 0);
      }
      if (this.mobs.length >= this.maxMobs) return;
      const angle = this.rng.next() * Math.PI * 2;
      const dist = 12 + this.rng.next() * 24;
      const x = Math.floor(Math.sin(angle) * dist);
      const z = Math.floor(Math.cos(angle) * dist);
      if (!this.world.getChunk(x >> 4, z >> 4)) return;
      for (let ey = 58; ey >= 46; ey--) {
        if (this.world.getBlock(x, ey, z) === Block.END_STONE && this.world.getBlock(x, ey + 1, z) === Block.AIR && this.world.getBlock(x, ey + 2, z) === Block.AIR) {
          this.spawnMob(MobType.ENDERMAN, x + 0.5, ey + 1.1, z + 0.5);
          break;
        }
      }
      return;
    }

    if (this.mobs.length >= this.maxMobs) return;

    if (this.world.currentDimension === 'nether') {
      // Nether mob spawning algorithm (only inside already-loaded chunks)
      const angle = this.rng.next() * Math.PI * 2;
      const dist = 24 + this.rng.next() * 18;
      const x = Math.floor(playerPos.x + Math.sin(angle) * dist);
      const z = Math.floor(playerPos.z + Math.cos(angle) * dist);
      if (!this.world.getChunk(x >> 4, z >> 4)) return;

      const roll = this.rng.next();
      if (roll < 0.28) {
        // Ghast spawn high up in open cavern (y = 26..46)
        const ghastY = 26 + Math.floor(this.rng.next() * 18);
        if (this.world.getBlock(x, ghastY, z) === Block.AIR) {
          this.spawnMob(MobType.GHAST, x + 0.5, ghastY, z + 0.5);
        }
      } else if (roll < 0.55) {
        // Blaze spawn
        const safeY = this.world.getLoadedOrEstimatedHeight(x, z);
        if (safeY > 5 && safeY < 60) {
          this.spawnMob(MobType.BLAZE, x + 0.5, safeY + 0.5, z + 0.5);
        }
      } else {
        // Zombie Pigman pack (1 to 3 pigmen)
        const safeY = this.world.getLoadedOrEstimatedHeight(x, z);
        if (safeY > 5 && safeY < 60) {
          const packSize = 1 + Math.floor(this.rng.next() * 3);
          for (let p = 0; p < packSize; p++) {
            const px = x + Math.floor((this.rng.next() - 0.5) * 4);
            const pz = z + Math.floor((this.rng.next() - 0.5) * 4);
            if (!this.world.getChunk(px >> 4, pz >> 4)) continue;
            const py = this.world.getLoadedOrEstimatedHeight(px, pz);
            this.spawnMob(MobType.ZOMBIE_PIGMAN, px + 0.5, py + 0.1, pz + 0.5);
          }
        }
      }
      return;
    }

    // 1. Underground Dark Cave monster spawning (only inside already-loaded chunks)
    const caveAngle = this.rng.next() * Math.PI * 2;
    const caveDist = 16 + this.rng.next() * 24;
    const caveX = Math.floor(playerPos.x + Math.sin(caveAngle) * caveDist);
    const caveZ = Math.floor(playerPos.z + Math.cos(caveAngle) * caveDist);
    if (this.world.getChunk(caveX >> 4, caveZ >> 4)) {
      for (let cy = 6; cy <= 44; cy++) {
        const block = this.world.getBlock(caveX, cy, caveZ);
        const floorBlock = this.world.getBlock(caveX, cy - 1, caveZ);
        if (block === Block.AIR && BLOCK_DEFS[floorBlock]?.solid && floorBlock !== Block.LAVA && floorBlock !== Block.WATER) {
          if (!this.isExposedToSky(caveX, cy, caveZ)) {
            if (this.rng.next() < 0.45) {
              const r = this.rng.next();
              const mob =
                r < 0.30
                  ? MobType.ZOMBIE
                  : r < 0.55
                  ? MobType.SKELETON
                  : r < 0.78
                  ? MobType.SPIDER
                  : r < 0.92
                  ? MobType.CREEPER
                  : MobType.ENDERMAN;
              this.spawnMob(mob, caveX + 0.5, cy + 0.1, caveZ + 0.5);
              return;
            }
          }
        }
      }
    }

    // 2. Aquatic swimming fish spawning in oceans and rivers
    if (this.rng.next() < 0.35) {
      if (this.trySpawnAquaticFish(playerPos)) {
        return;
      }
    }

    // 3. Surface spawning (Plains, Forests, Mountains, Deserts, Villages) - loaded chunks only!
    const angle = this.rng.next() * Math.PI * 2;
    const dist = 24 + this.rng.next() * 18;
    const x = Math.floor(playerPos.x + Math.sin(angle) * dist);
    const z = Math.floor(playerPos.z + Math.cos(angle) * dist);
    if (!this.world.getChunk(x >> 4, z >> 4)) return;
    const y = this.world.getLoadedOrEstimatedHeight(x, z);

    const surfaceBlock = this.world.getBlock(x, y - 1, z);
    if (!BLOCK_DEFS[surfaceBlock]?.solid) return;

    // Replenish villagers if near spawn village (chunk 1, 0)
    const distToVillage = Math.hypot(x - 23, z - 7);
    if (distToVillage < 18) {
      const villagerCount = this.mobs.filter(m => m.type === MobType.VILLAGER).length;
      if (villagerCount < 3 && this.rng.next() < 0.4) {
        this.spawnMob(MobType.VILLAGER, x + 0.5, y + 0.1, z + 0.5);
        return;
      }
    }

    if (dayNight.isNight) {
      // Night-time: hostile mob on surface (35% chance)
      if (this.rng.next() < 0.35) {
        const r = this.rng.next();
        const hostileType =
          r < 0.28
            ? MobType.ZOMBIE
            : r < 0.55
            ? MobType.SKELETON
            : r < 0.78
            ? MobType.SPIDER
            : r < 0.93
            ? MobType.CREEPER
            : MobType.ENDERMAN;
        this.spawnMob(hostileType, x + 0.5, y + 0.1, z + 0.5);
      }
    } else {
      // Day-time: biome-native passive & neutral wildlife
      const biome = this.world.generator.getBiome(x, z);
      const validSurface =
        surfaceBlock === Block.GRASS ||
        surfaceBlock === Block.MOSS_BLOCK ||
        surfaceBlock === Block.SNOW ||
        surfaceBlock === Block.SAND;

      if (validSurface && this.rng.next() < 0.30) {
        let pool: MobType[];
        if (biome === BiomeType.FOREST) {
          pool = [MobType.WOLF, MobType.COW, MobType.SHEEP, MobType.RABBIT, MobType.BEE];
        } else if (biome === BiomeType.SNOWY_TAIGA) {
          pool = [MobType.WOLF, MobType.RABBIT, MobType.SHEEP];
        } else if (biome === BiomeType.CHERRY_GROVE) {
          pool = [MobType.BEE, MobType.RABBIT, MobType.SHEEP, MobType.CHICKEN];
        } else if (biome === BiomeType.JUNGLE) {
          pool = [MobType.CHICKEN, MobType.PIG, MobType.BEE];
        } else if (biome === BiomeType.SAVANNA) {
          pool = [MobType.COW, MobType.SHEEP, MobType.CHICKEN, MobType.PIG];
        } else if (biome === BiomeType.SWAMP) {
          pool = [MobType.PIG, MobType.CHICKEN, MobType.SHEEP];
        } else if (biome === BiomeType.DESERT || biome === BiomeType.BEACH) {
          pool = surfaceBlock === Block.SAND ? [MobType.RABBIT] : [];
        } else {
          pool = [MobType.COW, MobType.PIG, MobType.SHEEP, MobType.CHICKEN, MobType.RABBIT, MobType.BEE];
        }
        if (pool.length > 0) {
          const chosen = pool[Math.floor(this.rng.next() * pool.length)];
          const spawnY = chosen === MobType.BEE ? y + 1.3 : y + 0.1;
          this.spawnMob(chosen, x + 0.5, spawnY, z + 0.5);
        }
      }
    }
  }

  private isExposedToSky(x: number, y: number, z: number): boolean {
    const ix = Math.floor(x);
    const iz = Math.floor(z);
    const estH = Math.floor(this.world.getLoadedOrEstimatedHeight(ix, iz));
    const maxScanY = Math.min(TerrainGenerator.CHUNK_HEIGHT - 2, Math.max(Math.floor(y) + 18, estH + 14));
    for (let checkY = Math.floor(y) + 2; checkY < maxScanY; checkY++) {
      const block = this.world.getBlock(ix, checkY, iz);
      if (block !== Block.AIR && BLOCK_DEFS[block]?.solid) {
        return false;
      }
    }
    return true;
  }

  public trySpawnAquaticFish(playerPos: THREE.Vector3): boolean {
    let currentAquatic = 0;
    for (let i = 0; i < this.mobs.length; i++) {
      const m = this.mobs[i];
      if (m.isAquatic && m.isAlive) currentAquatic++;
    }
    if (currentAquatic >= 12) return false;

    // Scan loaded nearby chunks for water bodies within 28 blocks of player
    for (let attempts = 0; attempts < 14; attempts++) {
      const angle = this.rng.next() * Math.PI * 2;
      const dist = 8 + this.rng.next() * 20;
      const wx = Math.floor(playerPos.x + Math.sin(angle) * dist);
      const wz = Math.floor(playerPos.z + Math.cos(angle) * dist);
      if (!this.world.getChunk(wx >> 4, wz >> 4)) continue;

      for (let wy = 20; wy <= 48; wy++) {
        if (this.world.getBlock(wx, wy, wz) === Block.WATER) {
          const isDeepWater = wy <= 44 && this.world.getBlock(wx, wy + 2, wz) === Block.WATER;
          if (isDeepWater && this.rng.next() < 0.28) {
            this.spawnMob(MobType.SQUID, wx + 0.5, wy + 0.4, wz + 0.5);
            return true;
          }
          const schoolType = this.rng.next() < 0.5 ? MobType.COD : MobType.SALMON;
          this.spawnMob(schoolType, wx + 0.5, wy + 0.4, wz + 0.5);
          if (this.rng.next() < 0.75) {
            this.spawnMob(schoolType, wx + 0.9, wy + 0.4, wz + 0.8);
          }
          if (this.rng.next() < 0.5) {
            this.spawnMob(schoolType, wx - 0.6, wy + 0.5, wz + 0.3);
          }
          return true;
        }
      }
    }
    return false;
  }

  // --- BREEDING SYSTEM ---

  public checkBreeding(fedMob: Mob): boolean {
    if (fedMob.isBaby || fedMob.inLove <= 0) return false;

    for (const other of this.mobs) {
      if (other !== fedMob && other.type === fedMob.type && other.isAlive && !other.isBaby && other.inLove > 0) {
        const dist = fedMob.position.distanceTo(other.position);
        if (dist < 6.0) {
          fedMob.inLove = 0;
          other.inLove = 0;

          const midX = (fedMob.position.x + other.position.x) / 2;
          const midY = (fedMob.position.y + other.position.y) / 2;
          const midZ = (fedMob.position.z + other.position.z) / 2;
          const baby = this.spawnMob(fedMob.type, midX, midY, midZ);
          baby.isBaby = true;
          baby.growUpTimer = 60.0;
          baby.group.scale.set(0.5, 0.5, 0.5);
          baby.health = Math.round(baby.maxHealth / 2);

          this.createHeartParticles(baby.position);
          this.createHeartParticles(fedMob.position);
          this.createHeartParticles(other.position);

          return true;
        }
      }
    }
    return false;
  }

  private spawnPooledParticle(
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    px: number,
    py: number,
    pz: number,
    vx: number,
    vy: number,
    vz: number,
    maxAge: number
  ) {
    let mesh = this.particlePool.pop();
    if (!mesh) {
      mesh = new THREE.Mesh(geo, mat);
      mesh.userData = { vel: new THREE.Vector3(vx, vy, vz), age: 0, maxAge };
    } else {
      mesh.geometry = geo;
      mesh.material = mat;
      mesh.userData.vel.set(vx, vy, vz);
      mesh.userData.age = 0;
      mesh.userData.maxAge = maxAge;
    }
    mesh.position.set(px, py, pz);
    this.particleGroup.add(mesh);
  }

  public createHeartParticles(pos: THREE.Vector3) {
    this.particleEmitter?.('heart', pos);
    const count = 6;
    for (let i = 0; i < count; i++) {
      this.spawnPooledParticle(
        this.sharedHeartGeo,
        this.sharedHeartMat,
        pos.x + (this.rng.next() - 0.5) * 0.6,
        pos.y + 0.6 + this.rng.next() * 0.4,
        pos.z + (this.rng.next() - 0.5) * 0.6,
        (this.rng.next() - 0.5) * 0.5,
        0.8 + this.rng.next() * 0.6,
        (this.rng.next() - 0.5) * 0.5,
        0.8
      );
    }
  }

  // --- PARTICLE EFFECTS (DEATH POOF, EXPLOSION, FIRE) ---

  private createDeathPoof(pos: THREE.Vector3) {
    this.particleEmitter?.('poof', pos);
    const count = 16;
    for (let i = 0; i < count; i++) {
      this.spawnPooledParticle(
        this.sharedPoofGeo,
        this.sharedPoofMat,
        pos.x + (this.rng.next() - 0.5) * 0.6,
        pos.y + 0.5 + (this.rng.next() - 0.5) * 0.6,
        pos.z + (this.rng.next() - 0.5) * 0.6,
        (this.rng.next() - 0.5) * 2.5,
        1.0 + this.rng.next() * 1.5,
        (this.rng.next() - 0.5) * 2.5,
        0.6
      );
    }
  }

  private createExplosionEffect(pos: THREE.Vector3, radius: number) {
    this.particleEmitter?.('explosion', pos, radius);
    const count = 36;
    for (let i = 0; i < count; i++) {
      const pMat = this.sharedExplosionMats[Math.floor(this.rng.next() * this.sharedExplosionMats.length)];
      this.spawnPooledParticle(
        this.sharedExplosionGeo,
        pMat,
        pos.x + (this.rng.next() - 0.5) * 0.8,
        pos.y + 0.5 + (this.rng.next() - 0.5) * 0.8,
        pos.z + (this.rng.next() - 0.5) * 0.8,
        (this.rng.next() - 0.5) * 9.0,
        2.0 + this.rng.next() * 6.0,
        (this.rng.next() - 0.5) * 9.0,
        0.8
      );
    }
  }

  private spawnBurnParticles(pos: THREE.Vector3) {
    if (this.rng.next() < 0.6) return;
    this.particleEmitter?.('burn', pos);
    this.spawnPooledParticle(
      this.sharedBurnGeo,
      this.sharedBurnMat,
      pos.x + (this.rng.next() - 0.5) * 0.4,
      pos.y + 1.2 + this.rng.next() * 0.5,
      pos.z + (this.rng.next() - 0.5) * 0.4,
      (this.rng.next() - 0.5) * 0.5,
      1.2 + this.rng.next() * 0.8,
      (this.rng.next() - 0.5) * 0.5,
      0.35
    );
  }

  private updateParticles(dt: number) {
    for (let i = this.particleGroup.children.length - 1; i >= 0; i--) {
      const p = this.particleGroup.children[i] as THREE.Mesh;
      const data = p.userData;
      data.age += dt;

      data.vel.y -= 10.0 * dt;
      p.position.addScaledVector(data.vel, dt);

      if (data.age >= data.maxAge) {
        this.particleGroup.remove(p);
        if (this.particlePool.length < 96) {
          this.particlePool.push(p);
          continue;
        }
        if (p.geometry && !this.sharedGeometriesSet.has(p.geometry) && !MobResourceCache.hasGeometry(p.geometry)) {
          p.geometry.dispose();
        }
        if (p.material) {
          if (Array.isArray(p.material)) {
            for (const m of p.material) {
              if (!this.sharedMaterialsSet.has(m) && !MobResourceCache.hasMaterial(m)) m.dispose();
            }
          } else if (!this.sharedMaterialsSet.has(p.material) && !MobResourceCache.hasMaterial(p.material)) {
            p.material.dispose();
          }
        }
      }
    }
  }

  public dispose() {
    for (const mob of this.mobs) {
      mob.dispose();
    }
    this.mobs = [];
    this.mobSimDtCarry.clear();
    this.mobVisualDtCarry.clear();
    this.guestTargets.clear();
    for (const fb of this.fireballs) {
      fb.dispose();
    }
    this.fireballs = [];
    for (const arr of this.enemyArrows) {
      arr.dispose();
    }
    this.enemyArrows = [];

    for (let i = this.particleGroup.children.length - 1; i >= 0; i--) {
      const p = this.particleGroup.children[i] as THREE.Mesh;
      this.particleGroup.remove(p);
      if (p.geometry && !this.sharedGeometriesSet.has(p.geometry) && !MobResourceCache.hasGeometry(p.geometry)) {
        p.geometry.dispose();
      }
      if (p.material) {
        if (Array.isArray(p.material)) {
          for (const m of p.material) {
            if (!this.sharedMaterialsSet.has(m) && !MobResourceCache.hasMaterial(m)) m.dispose();
          }
        } else if (!this.sharedMaterialsSet.has(p.material) && !MobResourceCache.hasMaterial(p.material)) {
          p.material.dispose();
        }
      }
    }
    this.scene.remove(this.particleGroup);
    this.particlePool = [];

    // Dispose only MobManager's own particle resources; never touch cached MobResourceCache species assets
    for (const geo of this.sharedGeometriesSet) {
      if (!MobResourceCache.hasGeometry(geo)) {
        geo.dispose();
      }
    }
    for (const mat of this.sharedMaterialsSet) {
      if (!MobResourceCache.hasMaterial(mat)) {
        mat.dispose();
      }
    }
  }
}
