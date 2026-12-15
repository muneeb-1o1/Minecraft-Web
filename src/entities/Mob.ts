import * as THREE from 'three';
import { World } from '../world/World';
import { SoundManager } from '../audio/SoundManager';
import { Block, BLOCK_DEFS, ItemId } from '../world/BlockTypes';
import { TerrainGenerator } from '../world/TerrainGenerator';
import { findBlockPath, PathfindBudget, PathWaypoint } from './MobPathfinder';
import {
  MobDrop,
  MobType,
  getMobDeathDrops,
  getMobFavoredFoods,
} from './MobLoot';
import {
  MobResourceCache,
  MobSpeciesAssets,
  getSharedContactShadowResources,
} from './MobTextures';
import { buildMobModel, getSheepFleeceMaterial } from './MobModelBuilder';

export { MobType, MobResourceCache, type MobDrop, type MobSpeciesAssets };

const _avgSchoolDirScratch = new THREE.Vector3();
const _centerSchoolPosScratch = new THREE.Vector3();
const _separateDirScratch = new THREE.Vector3();
const _diffScratch = new THREE.Vector3();
const _zeroKnockbackScratch = new THREE.Vector3(0, 0, 0);
const _knockbackScratch = new THREE.Vector3();
const _attackOriginScratch = new THREE.Vector3();
const _attackAimScratch = new THREE.Vector3();
const _mobFlowScratch = new THREE.Vector3();

export class Mob {
  public id: number;
  public type: MobType;
  public position: THREE.Vector3;
  public prevPosition: THREE.Vector3;
  public velocity: THREE.Vector3;
  public rotationY: number = 0;
  public prevRotationY: number = 0;
  public health: number;
  public maxHealth: number;
  public daylightBurnTimer: number = 0;
  private dragonOrbitTime: number = 0;
  private navPath: PathWaypoint[] = [];
  private navIndex: number = 0;
  private navRepathTimer: number = 0;
  private navLastGoalX: number = NaN;
  private navLastGoalY: number = NaN;
  private navLastGoalZ: number = NaN;
  private navStuckTimer: number = 0;
  private navLastCheckX: number = 0;
  private navLastCheckZ: number = 0;

  private static dampFactor(base60Hz: number, dt: number): number {
    return Math.pow(base60Hz, Math.max(0, dt) * 60);
  }

  public width: number;
  public height: number;
  public depth: number;

  public group: THREE.Group;
  public headGroup: THREE.Group;
  public bodyMesh!: THREE.Mesh;
  public legMeshes: THREE.Mesh[] = [];
  public armMeshes: THREE.Mesh[] = [];
  public materials: THREE.MeshLambertMaterial[] = [];
  private materialBaseColors: Map<THREE.MeshLambertMaterial, THREE.Color> = new Map();
  private mobTextures: THREE.Texture[] = [];
  private partBindings: { mesh: THREE.Mesh; idleMaterial: THREE.MeshLambertMaterial }[] = [];
  private hurtMaterials: Map<THREE.MeshLambertMaterial, THREE.MeshLambertMaterial> | null = null;
  private shadowCasterMeshes: Set<THREE.Mesh> = new Set();
  private creeperFuseFlashing: boolean = false;

  public isAlive: boolean = true;
  public onGround: boolean = false;
  public inWater: boolean = false;

  public hurtTimer: number = 0;
  private soundTimer: number = 2 + Math.random() * 5;
  private aiTimer: number = 0;
  private walkCycle: number = 0;
  private moveSpeed: number = 2.2;
  private isMoving: boolean = false;
  public wanderDir: THREE.Vector3 = new THREE.Vector3();
  public panicTimer: number = 0;

  // Hostile mob specifics
  public isHostile: boolean = false;
  public attackCooldown: number = 0;
  public creeperFuseTimer: number = 0;
  public isHissing: boolean = false;

  // Nether & Phase 3 Boss/Hostile mob specific state
  public isAngry: boolean = false;
  public isBoss: boolean = false;
  public onPigmanAggro?: (pos: THREE.Vector3) => void;
  public onSpawnFireball?: (pos: THREE.Vector3, dir: THREE.Vector3) => void;
  public onSpawnArrow?: (pos: THREE.Vector3, dir: THREE.Vector3) => void;
  public onTeleport?: (from: THREE.Vector3, to: THREE.Vector3) => void;
  public tentacleMeshes: THREE.Mesh[] = [];
  public blazeRods: THREE.Mesh[] = [];
  public wingMeshes: THREE.Mesh[] = [];
  public tailMeshes: THREE.Mesh[] = [];
  public ghastAttackTimer: number = 0;
  public ghastCharging: boolean = false;
  public ghastBodyMesh?: THREE.Mesh;
  public ghastCalmMat?: THREE.MeshLambertMaterial;
  public ghastChargeMat?: THREE.MeshLambertMaterial;
  public swordMesh?: THREE.Group;
  public fishTailMesh?: THREE.Mesh;
  public fishFinMeshL?: THREE.Mesh;
  public fishFinMeshR?: THREE.Mesh;
  public fishVariant: 'cod' | 'salmon' = 'cod';
  public activeEndCrystals: number = 0;
  public crystalHealTimer: number = 0;
  public dragonOrbitAngle: number = 0;
  public teleportCooldown: number = 0;
  public pounceCooldown: number = 0;
  public isTamed: boolean = false;
  public isSitting: boolean = false;
  public isSheared: boolean = false;
  public shearRegrowTimer: number = 0;
  public sheepCoatVariant: 'white' | 'light_grey' | 'brown' | 'pink' = 'white';
  public wolfCollarMesh?: THREE.Mesh;
  public hoverPhase: number = Math.random() * Math.PI * 2;
  private cachedWorld?: World;
  public get isFish(): boolean {
    return this.type === MobType.FISH || this.type === MobType.COD || this.type === MobType.SALMON;
  }
  public get isAquatic(): boolean {
    return this.isFish || this.type === MobType.SQUID;
  }
  public get isAerial(): boolean {
    return this.type === MobType.BEE;
  }

  // Food Luring & Breeding
  public isLured: boolean = false;
  public inLove: number = 0;
  public isBaby: boolean = false;
  public growUpTimer: number = 0;
  public onSpawnHearts?: (pos: THREE.Vector3) => void;

  private scene: THREE.Scene;
  private sounds: SoundManager;
  private contactShadow?: THREE.Mesh;

  constructor(id: number, type: MobType, pos: THREE.Vector3, scene: THREE.Scene, sounds: SoundManager) {
    this.id = id;
    this.type = type;
    this.position = pos.clone();
    this.prevPosition = pos.clone();
    this.navLastCheckX = pos.x;
    this.navLastCheckZ = pos.z;
    this.velocity = new THREE.Vector3();
    this.scene = scene;
    this.sounds = sounds;

    this.group = new THREE.Group();
    this.headGroup = new THREE.Group();
    this.group.add(this.headGroup);

    // Default dimensions and health
    switch (type) {
      case MobType.COW:
        this.width = 0.9;
        this.height = 1.3;
        this.depth = 1.2;
        this.health = this.maxHealth = 10;
        break;
      case MobType.PIG:
        this.width = 0.85;
        this.height = 0.9;
        this.depth = 1.1;
        this.health = this.maxHealth = 10;
        break;
      case MobType.SHEEP: {
        this.width = 0.9;
        this.height = 1.3;
        this.depth = 1.2;
        this.health = this.maxHealth = 8;
        const roll = (Math.abs(id * 37) % 100);
        this.sheepCoatVariant = roll < 2 ? 'pink' : roll < 12 ? 'brown' : roll < 28 ? 'light_grey' : 'white';
        break;
      }
      case MobType.CHICKEN:
        this.width = 0.5;
        this.height = 0.7;
        this.depth = 0.5;
        this.health = this.maxHealth = 4;
        this.moveSpeed = 1.8;
        break;
      case MobType.VILLAGER:
        this.width = 0.6;
        this.height = 1.95;
        this.depth = 0.6;
        this.health = this.maxHealth = 20;
        break;
      case MobType.ZOMBIE:
        this.width = 0.6;
        this.height = 1.95;
        this.depth = 0.6;
        this.health = this.maxHealth = 20;
        this.isHostile = true;
        this.moveSpeed = 3.0;
        break;
      case MobType.CREEPER:
        this.width = 0.6;
        this.height = 1.7;
        this.depth = 0.6;
        this.health = this.maxHealth = 20;
        this.isHostile = true;
        this.moveSpeed = 2.8;
        break;
      case MobType.ZOMBIE_PIGMAN:
        this.width = 0.6;
        this.height = 1.95;
        this.depth = 0.6;
        this.health = this.maxHealth = 20;
        this.isHostile = false; // Neutral until attacked!
        this.moveSpeed = 2.4;
        break;
      case MobType.GHAST:
        this.width = 2.4;
        this.height = 2.4;
        this.depth = 2.4;
        this.health = this.maxHealth = 10;
        this.isHostile = true;
        this.moveSpeed = 3.2;
        break;
      case MobType.BLAZE:
        this.width = 0.8;
        this.height = 1.8;
        this.depth = 0.8;
        this.health = this.maxHealth = 20;
        this.isHostile = true;
        this.moveSpeed = 2.5;
        break;
      case MobType.FISH:
      case MobType.COD:
      case MobType.SALMON:
        this.width = 0.35;
        this.height = 0.3;
        this.depth = 0.55;
        this.health = this.maxHealth = 6;
        this.isHostile = false;
        this.moveSpeed = 2.4;
        if (type === MobType.SALMON) {
          this.fishVariant = 'salmon';
        } else if (type === MobType.COD) {
          this.fishVariant = 'cod';
        } else {
          this.fishVariant = Math.random() < 0.5 ? 'cod' : 'salmon';
        }
        break;
      case MobType.IRON_GOLEM:
        this.width = 1.4;
        this.height = 2.7;
        this.depth = 1.0;
        this.health = this.maxHealth = 50;
        this.isHostile = false;
        this.moveSpeed = 2.2;
        break;
      case MobType.SKELETON:
        this.width = 0.6;
        this.height = 1.95;
        this.depth = 0.6;
        this.health = this.maxHealth = 20;
        this.isHostile = true;
        this.moveSpeed = 2.6;
        break;
      case MobType.SPIDER:
        this.width = 1.35;
        this.height = 0.9;
        this.depth = 1.35;
        this.health = this.maxHealth = 16;
        this.isHostile = true;
        this.moveSpeed = 3.5;
        break;
      case MobType.ENDERMAN:
        this.width = 0.65;
        this.height = 2.9;
        this.depth = 0.65;
        this.health = this.maxHealth = 40;
        this.isHostile = false;
        this.moveSpeed = 3.9;
        break;
      case MobType.ENDER_DRAGON:
        this.width = 4.6;
        this.height = 2.8;
        this.depth = 4.6;
        this.health = this.maxHealth = 200;
        this.isHostile = true;
        this.isBoss = true;
        this.moveSpeed = 9.0;
        break;
      case MobType.WOLF:
        this.width = 0.6;
        this.height = 0.85;
        this.depth = 0.95;
        this.health = this.maxHealth = 8;
        this.isHostile = false;
        this.moveSpeed = 3.1;
        break;
      case MobType.RABBIT:
        this.width = 0.4;
        this.height = 0.5;
        this.depth = 0.55;
        this.health = this.maxHealth = 4;
        this.isHostile = false;
        this.moveSpeed = 2.9;
        break;
      case MobType.BEE:
        this.width = 0.5;
        this.height = 0.5;
        this.depth = 0.6;
        this.health = this.maxHealth = 6;
        this.isHostile = false;
        this.moveSpeed = 2.6;
        break;
      case MobType.SQUID:
        this.width = 0.8;
        this.height = 0.95;
        this.depth = 0.8;
        this.health = this.maxHealth = 10;
        this.isHostile = false;
        this.moveSpeed = 1.65;
        break;
    }

    buildMobModel(this);

    // Cast shadows only from primary body/head torso meshes; keep small limbs/fins/tails shadow-cast free
    this.group.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        const mesh = child as THREE.Mesh;
        mesh.castShadow = this.shadowCasterMeshes.has(mesh);
        mesh.receiveShadow = true;
      }
    });
    if (!this.isAquatic && type !== MobType.GHAST && type !== MobType.ENDER_DRAGON) {
      const { geo, mat } = getSharedContactShadowResources();
      const shadowMesh = new THREE.Mesh(geo, mat);
      shadowMesh.scale.set(this.width * 1.15, 1, this.depth * 1.15);
      shadowMesh.position.set(0, 0.018, 0);
      shadowMesh.userData.sharedContactShadow = true;
      shadowMesh.castShadow = false;
      shadowMesh.receiveShadow = false;
      this.contactShadow = shadowMesh;
      this.group.add(shadowMesh);
    }
    this.group.position.copy(this.position);
    this.scene.add(this.group);
  }

  public registerPartMesh(
    mesh: THREE.Mesh,
    idleMaterial: THREE.MeshLambertMaterial,
    castShadow: boolean
  ): THREE.Mesh {
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;
    mesh.userData.sharedMobAsset = true;
    if (castShadow) {
      this.shadowCasterMeshes.add(mesh);
    }
    this.partBindings.push({ mesh, idleMaterial });
    this.addMaterial(idleMaterial);
    return mesh;
  }

  private setPartIdleMaterial(mesh: THREE.Mesh | undefined, idleMaterial: THREE.MeshLambertMaterial | undefined) {
    if (!mesh || !idleMaterial) return;
    for (let i = 0; i < this.partBindings.length; i++) {
      if (this.partBindings[i].mesh === mesh) {
        this.partBindings[i].idleMaterial = idleMaterial;
        break;
      }
    }
    if (this.hurtTimer <= 0 && !this.creeperFuseFlashing) {
      mesh.material = idleMaterial;
    }
  }

  // Model builders extracted to ./MobModelBuilder

  public addMaterial(mat: THREE.MeshLambertMaterial): THREE.MeshLambertMaterial {
    if (!this.materialBaseColors.has(mat)) {
      this.materials.push(mat);
      this.materialBaseColors.set(mat, mat.color.clone());
      if (mat.map && !this.mobTextures.includes(mat.map)) {
        this.mobTextures.push(mat.map);
      }
    }
    return mat;
  }

  private syncFlashMaterials() {
    const isHurt = this.hurtTimer > 0;
    const isCreeperFlash = !isHurt && this.type === MobType.CREEPER && this.isHissing && this.creeperFuseFlashing;

    if (!isHurt && !isCreeperFlash) {
      if (this.hurtMaterials) {
        for (const binding of this.partBindings) {
          if (binding.mesh.material !== binding.idleMaterial) {
            binding.mesh.material = binding.idleMaterial;
          }
        }
        for (const transientMat of this.hurtMaterials.values()) {
          if (!MobResourceCache.hasMaterial(transientMat)) {
            transientMat.dispose();
          }
        }
        this.hurtMaterials.clear();
        this.hurtMaterials = null;
      }
      return;
    }

    if (!this.hurtMaterials) {
      this.hurtMaterials = new Map();
    }

    const pulse = isHurt ? 0.65 + 0.35 * Math.sin(this.hurtTimer * 30) : 0;

    for (const binding of this.partBindings) {
      const idleMat = binding.idleMaterial;
      let transientMat = this.hurtMaterials.get(idleMat);
      if (!transientMat) {
        transientMat = idleMat.clone();
        this.hurtMaterials.set(idleMat, transientMat);
      }

      if (isHurt) {
        const base = this.materialBaseColors.get(idleMat) || idleMat.color;
        transientMat.color.setRGB(
          Math.min(1, base.r * 1.15 + 0.35 * pulse),
          base.g * (1 - 0.6 * pulse),
          base.b * (1 - 0.6 * pulse)
        );
        transientMat.emissive.setRGB(0.55 * pulse, 0.04, 0.04);
      } else {
        transientMat.color.setRGB(1.4, 1.4, 1.4);
        transientMat.emissive.setRGB(0.65, 0.65, 0.65);
      }

      if (binding.mesh.material !== transientMat) {
        binding.mesh.material = transientMat;
      }
    }
  }

  public onFireTimer: number = 0;

  public setOnFire(durationSeconds: number) {
    this.onFireTimer = Math.max(this.onFireTimer, durationSeconds);
  }

  // --- DAMAGE, AUDIO & HURT FLASH ---

  public takeDamage(amount: number, knockbackDir: THREE.Vector3) {
    if (!this.isAlive) return;

    this.health = Math.max(0, this.health - amount);
    this.hurtTimer = 0.25;
    if (!this.isHostile && this.type !== MobType.SPIDER && this.type !== MobType.ENDERMAN) {
      this.panicTimer = 4.0; // Passive mobs panic and sprint away
    }
    this.syncFlashMaterials();

    // Knockback (heavy bosses resist knockback)
    const kbScale = this.isBoss ? 0.12 : 1.0;
    this.velocity.x += knockbackDir.x * 5.5 * kbScale;
    if (!this.isBoss) {
      this.velocity.y = 3.5;
    }
    this.velocity.z += knockbackDir.z * 5.5 * kbScale;

    // Audio
    if (this.type === MobType.IRON_GOLEM) {
      this.sounds.playIronGolemHit();
    } else {
      this.sounds.playMobHit();
      this.playAmbientSound();
    }

    if (this.health <= 0) {
      this.die();
      return;
    }

    // Provoke neutral / conditional hostiles and Zombie Pigman horde aggro
    if (this.type === MobType.ZOMBIE_PIGMAN && !this.isAngry) {
      this.isAngry = true;
      this.isHostile = true;
      this.moveSpeed = 4.2; // Sprints furiously towards player!
      this.sounds.playPigmanAngry();
      this.onPigmanAggro?.(this.position);
    } else if ((this.type === MobType.SPIDER || this.type === MobType.ENDERMAN) && !this.isAngry) {
      this.isAngry = true;
      this.isHostile = true;
    } else if (this.type === MobType.WOLF && !this.isTamed && !this.isAngry) {
      this.isAngry = true;
      this.isHostile = true;
      this.moveSpeed = 3.8;
      this.sounds.playWolfGrowl();
    }

    if (this.type === MobType.ENDERMAN && this.cachedWorld && this.teleportCooldown <= 0) {
      this.teleportSafe(this.cachedWorld);
    }
  }

  public playAmbientSound() {
    switch (this.type) {
      case MobType.COW: this.sounds.playCow(); break;
      case MobType.PIG: this.sounds.playPig(); break;
      case MobType.SHEEP: this.sounds.playSheep(); break;
      case MobType.CHICKEN: this.sounds.playChicken(); break;
      case MobType.VILLAGER: this.sounds.playVillager(); break;
      case MobType.ZOMBIE: this.sounds.playZombie(); break;
      case MobType.CREEPER: this.sounds.playCreeperHiss(); break;
      case MobType.ZOMBIE_PIGMAN:
        if (this.isAngry) this.sounds.playPigmanAngry();
        else this.sounds.playPigmanGrunt();
        break;
      case MobType.GHAST: this.sounds.playGhastWeep(); break;
      case MobType.BLAZE: this.sounds.playBlazeBreathe(); break;
      case MobType.SKELETON: this.sounds.playSkeletonRattle(); break;
      case MobType.SPIDER: this.sounds.playMobHit(); break;
      case MobType.ENDERMAN: this.sounds.playPortalHum(); break;
      case MobType.ENDER_DRAGON: this.sounds.playGhastWeep(); break;
      case MobType.WOLF:
        if (this.isAngry) this.sounds.playWolfGrowl();
        else this.sounds.playWolfBark();
        break;
      case MobType.RABBIT: this.sounds.playRabbitHop(); break;
      case MobType.BEE: this.sounds.playBeeBuzz(); break;
      case MobType.SQUID: this.sounds.playSquidSplash(); break;
    }
  }

  public getDeathDrops(): MobDrop[] {
    return getMobDeathDrops(this.type, this.isSheared);
  }

  // --- FOOD LURING, BREEDING, TAMING & SHEARING HELPERS ---

  public getFavoredFoods(): number[] {
    return getMobFavoredFoods(this.type);
  }

  public isFavoredFood(itemId: number): boolean {
    if (!itemId) return false;
    return this.getFavoredFoods().includes(itemId);
  }

  public feed() {
    if (this.type === MobType.WOLF && this.isTamed) {
      this.health = Math.min(this.maxHealth, this.health + 4);
      this.sounds.playWolfBark();
      this.onSpawnHearts?.(this.position);
      return;
    }
    if (this.isBaby || this.inLove > 0) return;
    this.inLove = 30.0;
    this.onSpawnHearts?.(this.position);
  }

  public tameWithBone(): boolean {
    if (this.type !== MobType.WOLF || this.isTamed) return false;
    this.isTamed = true;
    this.isAngry = false;
    this.isHostile = false;
    this.maxHealth = 20;
    this.health = 20;
    this.moveSpeed = 3.6;
    if (this.wolfCollarMesh) {
      this.wolfCollarMesh.visible = true;
    }
    this.sounds.playWolfBark();
    this.onSpawnHearts?.(this.position);
    return true;
  }

  public toggleSitting(): boolean {
    if (this.type !== MobType.WOLF || !this.isTamed) return false;
    this.isSitting = !this.isSitting;
    this.velocity.x = 0;
    this.velocity.z = 0;
    this.isMoving = false;
    this.sounds.playWolfBark();
    return true;
  }

  public shear(): number {
    if (this.type !== MobType.SHEEP || this.isSheared || this.isBaby) return 0;
    this.isSheared = true;
    this.shearRegrowTimer = 24.0;
    const assets = MobResourceCache.get(MobType.SHEEP);
    if (assets && this.bodyMesh) {
      if (assets.geometries.shearedBody) this.bodyMesh.geometry = assets.geometries.shearedBody;
      if (assets.materials.shearedSkin) this.setPartIdleMaterial(this.bodyMesh, assets.materials.shearedSkin);
    }
    this.sounds.playShear();
    return 1 + Math.floor(Math.random() * 3);
  }

  public die() {
    this.isAlive = false;
    this.scene.remove(this.group);
  }

  // --- UPDATE & AI LOOP ---

  private clearNavPath(): void {
    if (this.navPath.length === 0 && Number.isNaN(this.navLastGoalX)) return;
    this.navPath = [];
    this.navIndex = 0;
    this.navRepathTimer = 0;
    this.navLastGoalX = NaN;
    this.navLastGoalY = NaN;
    this.navLastGoalZ = NaN;
    this.navStuckTimer = 0;
  }

  private getPathfindHeightBlocks(): number {
    if (
      this.type === MobType.SPIDER ||
      this.type === MobType.WOLF ||
      this.type === MobType.RABBIT ||
      this.type === MobType.CHICKEN ||
      this.isBaby
    ) {
      return 1;
    }
    if (this.type === MobType.IRON_GOLEM || this.type === MobType.ENDERMAN) {
      return 3;
    }
    return 2;
  }

  private steerTowardTarget(
    targetPos: THREE.Vector3,
    speed: number,
    dt: number,
    pathBudget?: PathfindBudget
  ): void {
    const directDx = targetPos.x - this.position.x;
    const directDz = targetPos.z - this.position.z;
    const horizDist = Math.hypot(directDx, directDz);
    const vertDist = Math.abs(targetPos.y - this.position.y);

    if (this.navRepathTimer > 0) {
      this.navRepathTimer -= dt;
    }

    if (!this.cachedWorld || (horizDist < 2.4 && vertDist <= 1.2)) {
      this.clearNavPath();
      if (horizDist > 0.001) {
        const angle = Math.atan2(directDx, directDz);
        this.rotationY = angle + Math.PI;
        this.wanderDir.set(directDx / horizDist, 0, directDz / horizDist);
        this.isMoving = true;
        this.velocity.x = this.wanderDir.x * speed;
        this.velocity.z = this.wanderDir.z * speed;
      }
      return;
    }

    while (this.navIndex < this.navPath.length) {
      const wp = this.navPath[this.navIndex];
      const wpDx = wp.x - this.position.x;
      const wpDz = wp.z - this.position.z;
      if (Math.hypot(wpDx, wpDz) <= 0.55 && Math.abs(wp.y - this.position.y) <= 1.3) {
        this.navIndex++;
      } else {
        break;
      }
    }

    const movedDist = Math.hypot(this.position.x - this.navLastCheckX, this.position.z - this.navLastCheckZ);
    if (movedDist < 0.15) {
      this.navStuckTimer += dt;
    } else {
      this.navStuckTimer = 0;
      this.navLastCheckX = this.position.x;
      this.navLastCheckZ = this.position.z;
    }

    const goalMoved =
      Number.isNaN(this.navLastGoalX) ||
      Math.hypot(targetPos.x - this.navLastGoalX, targetPos.z - this.navLastGoalZ) > 1.5 ||
      Math.abs(targetPos.y - this.navLastGoalY) > 1.2;

    const needRepath =
      this.navIndex >= this.navPath.length ||
      this.navRepathTimer <= 0 ||
      goalMoved ||
      this.navStuckTimer > 0.6;

    if (needRepath) {
      this.navStuckTimer = 0;
      this.navLastCheckX = this.position.x;
      this.navLastCheckZ = this.position.z;
      const res = findBlockPath(this.cachedWorld, this.position, targetPos, {
        entityHeightBlocks: this.getPathfindHeightBlocks(),
        avoidWater: this.type === MobType.ENDERMAN,
        maxRange: 22,
        maxNodes: 96,
        budget: pathBudget
      });
      if (!res.exhaustedBudget || res.path.length > 0) {
        this.navPath = res.path;
        this.navIndex = 0;
        this.navLastGoalX = targetPos.x;
        this.navLastGoalY = targetPos.y;
        this.navLastGoalZ = targetPos.z;
      }
      this.navRepathTimer = 0.5 + Math.random() * 0.25;
    }

    const aimTarget = this.navIndex < this.navPath.length ? this.navPath[this.navIndex] : targetPos;
    const dx = aimTarget.x - this.position.x;
    const dz = aimTarget.z - this.position.z;
    const d = Math.hypot(dx, dz);
    if (d > 0.001) {
      const angle = Math.atan2(dx, dz);
      this.rotationY = angle + Math.PI;
      this.wanderDir.set(dx / d, 0, dz / d);
      this.isMoving = true;
      this.velocity.x = this.wanderDir.x * speed;
      this.velocity.z = this.wanderDir.z * speed;
    }
  }

  public syncVisuals(alpha: number, visualDt: number, animate: boolean = true): void {
    if (!this.isAlive) return;
    const a = THREE.MathUtils.clamp(alpha, 0, 1);
    if (this.prevPosition.distanceToSquared(this.position) > 16) {
      this.group.position.copy(this.position);
    } else {
      this.group.position.lerpVectors(this.prevPosition, this.position, a);
    }

    let rotDiff = this.rotationY - this.prevRotationY;
    while (rotDiff > Math.PI) rotDiff -= Math.PI * 2;
    while (rotDiff < -Math.PI) rotDiff += Math.PI * 2;
    this.group.rotation.y = this.prevRotationY + rotDiff * a;

    if (animate) {
      this.updateAnimations(visualDt);
    }
  }

  public update(
    dt: number,
    world: World,
    playerPos: THREE.Vector3,
    onPlayerDamage: (amt: number) => void,
    onExplosion: (pos: THREE.Vector3, radius: number) => void,
    allMobs?: Mob[],
    playerHeldItemId: number = 0,
    pathBudget?: PathfindBudget,
    runAnimations: boolean = true
  ) {
    if (!this.isAlive) return;
    this.prevPosition.copy(this.position);
    this.prevRotationY = this.rotationY;
    this.cachedWorld = world;
    if (this.teleportCooldown > 0) this.teleportCooldown = Math.max(0, this.teleportCooldown - dt);
    if (this.pounceCooldown > 0) this.pounceCooldown = Math.max(0, this.pounceCooldown - dt);

    // Sheep wool regrowth while grazing grass
    if (this.type === MobType.SHEEP && this.isSheared) {
      this.shearRegrowTimer -= dt;
      if (this.shearRegrowTimer <= 0) {
        this.isSheared = false;
        const assets = MobResourceCache.get(MobType.SHEEP);
        if (assets && this.bodyMesh) {
          this.bodyMesh.geometry = assets.geometries.body;
          this.setPartIdleMaterial(this.bodyMesh, getSheepFleeceMaterial(this, assets));
        }
      }
    }

    // Enderman takes rapid water damage and teleports away
    if (this.type === MobType.ENDERMAN && this.inWater) {
      if (this.hurtTimer <= 0) {
        this.takeDamage(2, _zeroKnockbackScratch);
        if (!this.isAlive) return;
      }
      if (this.teleportCooldown <= 0) {
        this.teleportSafe(world);
      }
    }

    // Burning tick (e.g. Flame arrows / Fire Aspect)
    if (this.onFireTimer > 0) {
      const prevFloor = Math.floor(this.onFireTimer);
      this.onFireTimer = Math.max(0, this.onFireTimer - dt);
      if (Math.floor(this.onFireTimer) < prevFloor) {
        this.takeDamage(1, _zeroKnockbackScratch);
        if (!this.isAlive) return;
      }
    }

    // Love timer and breeding hearts
    if (this.inLove > 0) {
      this.inLove -= dt;
      if (Math.random() < dt * 0.8) {
        this.onSpawnHearts?.(this.position);
      }
    }

    // Baby growth
    if (this.isBaby) {
      this.growUpTimer -= dt;
      if (this.growUpTimer <= 0) {
        this.isBaby = false;
        this.group.scale.set(1, 1, 1);
        this.health = this.maxHealth;
      }
    }

    // 1. Hurt flash timer (strictly per-mob transient material swap)
    if (this.hurtTimer > 0) {
      this.hurtTimer = Math.max(0, this.hurtTimer - dt);
    }

    // 2. Ambient sound timer
    this.soundTimer -= dt;
    if (this.soundTimer <= 0) {
      const distSq = this.position.distanceToSquared(playerPos);
      if (distSq < 22 * 22) {
        this.playAmbientSound();
      }
      this.soundTimer = 5 + Math.random() * 12;
    }

    // 3. AI & Behavior
    const distToPlayer = this.position.distanceTo(playerPos);
    this.isMoving = false;
    this.creeperFuseFlashing = false;

    if (this.type === MobType.IRON_GOLEM) {
      this.updateIronGolemAI(dt, allMobs, pathBudget);
    } else if (this.isHostile) {
      this.updateHostileAI(dt, distToPlayer, playerPos, onPlayerDamage, onExplosion, pathBudget);
    } else {
      this.updatePassiveAI(dt, distToPlayer, playerPos, allMobs, playerHeldItemId, pathBudget);
    }

    this.syncFlashMaterials();

    // 4. Physics & Ground/Water Movement
    this.updatePhysics(dt, world);

    // 5. Walking and limb animation
    if (runAnimations) {
      this.updateAnimations(dt);
    }

    // 6. Update mesh position and rotation
    this.group.position.copy(this.position);
    this.group.rotation.y = this.rotationY;

    // 7. Head tracking player if nearby
    if (distToPlayer < 10) {
      const dx = playerPos.x - this.position.x;
      const dz = playerPos.z - this.position.z;
      const targetAngle = Math.atan2(dx, dz) + Math.PI;
      const relativeAngle = THREE.MathUtils.euclideanModulo(targetAngle - this.rotationY + Math.PI, Math.PI * 2) - Math.PI;
      this.headGroup.rotation.y = THREE.MathUtils.clamp(relativeAngle, -Math.PI / 3, Math.PI / 3);
    } else {
      this.headGroup.rotation.y *= Mob.dampFactor(0.9, dt);
    }
  }

  private updateIronGolemAI(dt: number, allMobs?: Mob[], pathBudget?: PathfindBudget) {
    if (this.attackCooldown > 0) {
      this.attackCooldown -= dt;
    }

    let nearestMonster: Mob | null = null;
    let nearestDist = 16.0;

    if (allMobs) {
      for (const m of allMobs) {
        if (!m.isAlive || m === this) continue;
        if (
          m.type === MobType.ZOMBIE ||
          m.type === MobType.CREEPER ||
          m.type === MobType.SKELETON ||
          (m.type === MobType.SPIDER && m.isHostile) ||
          (m.type === MobType.ENDERMAN && m.isAngry) ||
          (m.type === MobType.ZOMBIE_PIGMAN && m.isAngry)
        ) {
          const d = this.position.distanceTo(m.position);
          if (d < nearestDist) {
            nearestDist = d;
            nearestMonster = m;
          }
        }
      }
    }

    if (nearestMonster) {
      // March toward threatening monster
      this.steerTowardTarget(nearestMonster.position, 3.0, dt, pathBudget);

      // Strike target monster if within melee reach
      if (nearestDist < 2.4 && this.attackCooldown <= 0) {
        this.attackCooldown = 1.2;
        this.sounds.playIronGolemAttack();
        const knockback = _knockbackScratch.copy(this.wanderDir).setY(0.7).normalize();
        nearestMonster.takeDamage(12, knockback);
        nearestMonster.velocity.y = 8.0; // Mighty uppercut launch into sky!
        for (const arm of this.armMeshes) {
          arm.rotation.x = -Math.PI / 1.5;
        }
      }
    } else {
      this.clearNavPath();
      // Peaceful village patrol
      this.aiTimer -= dt;
      if (this.aiTimer <= 0) {
        this.aiTimer = 4 + Math.random() * 6;
        if (Math.random() < 0.6) {
          const angle = Math.random() * Math.PI * 2;
          this.wanderDir.set(Math.sin(angle), 0, Math.cos(angle));
          this.rotationY = angle + Math.PI;
        } else {
          this.wanderDir.set(0, 0, 0);
        }
      }
      if (this.wanderDir.lengthSq() > 0.01) {
        this.isMoving = true;
        this.velocity.x = this.wanderDir.x * 1.8;
        this.velocity.z = this.wanderDir.z * 1.8;
      } else {
        const damp = Mob.dampFactor(0.85, dt);
        this.velocity.x *= damp;
        this.velocity.z *= damp;
      }
    }
  }

  private updatePassiveAI(
    dt: number,
    distToPlayer: number,
    playerPos: THREE.Vector3,
    allMobs?: Mob[],
    playerHeldItemId: number = 0,
    pathBudget?: PathfindBudget
  ) {
    if (this.isFish) {
      this.isMoving = true;
      this.aiTimer -= dt;

      // 1. Fleeing players when approached (within 5.5 blocks)
      if (distToPlayer < 5.5) {
        this.panicTimer = 3.0;
        const awayX = this.position.x - playerPos.x;
        const awayZ = this.position.z - playerPos.z;
        const distXZ = Math.hypot(awayX, awayZ) || 1;
        this.wanderDir.set(awayX / distXZ, 0, awayZ / distXZ).normalize();
        this.rotationY = Math.atan2(awayX, awayZ) + Math.PI;
        const sprintSpeed = this.moveSpeed * 2.0;
        this.velocity.x = this.wanderDir.x * sprintSpeed;
        this.velocity.z = this.wanderDir.z * sprintSpeed;
        this.walkCycle += dt * 5.0;
        return;
      }

      if (this.panicTimer > 0) {
        this.panicTimer -= dt;
        const sprintSpeed = this.moveSpeed * 1.8;
        this.velocity.x = this.wanderDir.x * sprintSpeed;
        this.velocity.z = this.wanderDir.z * sprintSpeed;
        this.walkCycle += dt * 4.5;
        return;
      }

      this.walkCycle += dt * 2.5;

      // 2. Schooling in small groups (Boids: alignment, cohesion, separation)
      if (this.aiTimer <= 0) {
        this.aiTimer = 2.5 + Math.random() * 3.5;

        let schoolCount = 0;
        const avgSchoolDir = _avgSchoolDirScratch.set(0, 0, 0);
        const centerSchoolPos = _centerSchoolPosScratch.set(0, 0, 0);
        const separateDir = _separateDirScratch.set(0, 0, 0);

        if (allMobs) {
          for (const other of allMobs) {
            if (other === this || !other.isAlive || !other.isFish) continue;
            const d = this.position.distanceTo(other.position);
            if (d < 6.5) {
              schoolCount++;
              avgSchoolDir.add(other.wanderDir);
              centerSchoolPos.add(other.position);
              if (d < 1.4 && d > 0.01) {
                _diffScratch.subVectors(this.position, other.position).divideScalar(d);
                separateDir.add(_diffScratch);
              }
            }
          }
        }

        if (schoolCount > 0 && Math.random() < 0.75) {
          centerSchoolPos.divideScalar(schoolCount);
          const toCenter = centerSchoolPos.sub(this.position).setY(0).normalize();
          avgSchoolDir.divideScalar(schoolCount).setY(0).normalize();

          this.wanderDir.copy(avgSchoolDir).multiplyScalar(0.45)
            .addScaledVector(toCenter, 0.4);
          if (separateDir.lengthSq() > 0.01) {
            this.wanderDir.addScaledVector(separateDir.normalize(), 0.35);
          }
          this.wanderDir.normalize();
        } else {
          // Smooth swim wander
          const angle = Math.random() * Math.PI * 2;
          this.wanderDir.set(Math.sin(angle), 0, Math.cos(angle)).normalize();
        }
        this.rotationY = Math.atan2(this.wanderDir.x, this.wanderDir.z) + Math.PI;
      }

      this.velocity.x = this.wanderDir.x * this.moveSpeed;
      this.velocity.z = this.wanderDir.z * this.moveSpeed;
      return;
    }

    this.aiTimer -= dt;

    // 1b. Squid serene deep-water roam
    if (this.type === MobType.SQUID) {
      this.isMoving = true;
      this.walkCycle += dt * 2.0;
      if (this.aiTimer <= 0) {
        this.aiTimer = 3.0 + Math.random() * 4.0;
        const angle = Math.random() * Math.PI * 2;
        this.wanderDir.set(Math.sin(angle), 0, Math.cos(angle)).normalize();
        this.rotationY = angle + Math.PI;
      }
      this.velocity.x = this.wanderDir.x * this.moveSpeed;
      this.velocity.z = this.wanderDir.z * this.moveSpeed;
      return;
    }

    // 1c. Bee aerial hover & flower attraction
    if (this.type === MobType.BEE) {
      this.walkCycle += dt * 4.0;
      this.hoverPhase += dt * 3.2;
      const isHoldingFlower = playerHeldItemId ? this.isFavoredFood(playerHeldItemId) : false;
      if (isHoldingFlower && distToPlayer <= 8.5) {
        this.isLured = true;
        const dx = playerPos.x - this.position.x;
        const dz = playerPos.z - this.position.z;
        const angle = Math.atan2(dx, dz);
        this.rotationY = angle + Math.PI;
        if (distToPlayer > 1.8) {
          this.wanderDir.set(Math.sin(angle), 0, Math.cos(angle)).normalize();
          this.isMoving = true;
          this.velocity.x = this.wanderDir.x * this.moveSpeed;
          this.velocity.z = this.wanderDir.z * this.moveSpeed;
        } else {
          const damp = Mob.dampFactor(0.7, dt);
          this.velocity.x *= damp;
          this.velocity.z *= damp;
        }
        return;
      }
      this.isLured = false;
      if (this.aiTimer <= 0) {
        this.aiTimer = 2.5 + Math.random() * 4.0;
        const angle = Math.random() * Math.PI * 2;
        this.wanderDir.set(Math.sin(angle), 0, Math.cos(angle)).normalize();
        this.rotationY = angle + Math.PI;
      }
      this.isMoving = true;
      this.velocity.x = this.wanderDir.x * this.moveSpeed * 0.75;
      this.velocity.z = this.wanderDir.z * this.moveSpeed * 0.75;
      return;
    }

    // 1d. Tamed Wolf Guard, Follow & Sit AI
    if (this.type === MobType.WOLF && this.isTamed) {
      if (this.attackCooldown > 0) this.attackCooldown -= dt;
      if (this.isSitting) {
        this.clearNavPath();
        this.wanderDir.set(0, 0, 0);
        const damp = Mob.dampFactor(0.6, dt);
        this.velocity.x *= damp;
        this.velocity.z *= damp;
        this.isMoving = false;
        return;
      }

      // Guard owner against nearby skeletons/zombies/spiders
      let guardTarget: Mob | null = null;
      let guardDist = 10.5;
      if (allMobs) {
        for (const m of allMobs) {
          if (!m.isAlive || m === this) continue;
          if (m.type === MobType.SKELETON || m.type === MobType.ZOMBIE || (m.type === MobType.SPIDER && m.isHostile)) {
            const d = this.position.distanceTo(m.position);
            if (d < guardDist) {
              guardDist = d;
              guardTarget = m;
            }
          }
        }
      }

      if (guardTarget) {
        this.steerTowardTarget(guardTarget.position, this.moveSpeed * 1.25, dt, pathBudget);
        if (guardDist < 1.8 && this.attackCooldown <= 0) {
          this.attackCooldown = 0.85;
          this.sounds.playWolfBark();
          guardTarget.takeDamage(4, this.wanderDir);
        }
        return;
      }

      if (distToPlayer > 4.2 && distToPlayer < 28) {
        const speedMult = distToPlayer > 10 ? 1.35 : 1.0;
        this.steerTowardTarget(playerPos, this.moveSpeed * speedMult, dt, pathBudget);
        return;
      }
    }

    if (this.panicTimer > 0) {
      this.clearNavPath();
      this.panicTimer -= dt;
      // Sprint away in panic
      this.isMoving = true;
      this.isLured = false;
      const dx = this.position.x - playerPos.x;
      const dz = this.position.z - playerPos.z;
      const angle = Math.atan2(dx, dz);
      this.wanderDir.set(Math.sin(angle), 0, Math.cos(angle)).normalize();
      this.rotationY = angle + Math.PI;
      const speed = this.moveSpeed * 2.2;
      this.velocity.x = this.wanderDir.x * speed;
      this.velocity.z = this.wanderDir.z * speed;
      return;
    }

    // Shy Rabbit scatter when player approaches closely without favored food
    if (this.type === MobType.RABBIT && distToPlayer < 3.4 && !(playerHeldItemId && this.isFavoredFood(playerHeldItemId))) {
      this.clearNavPath();
      this.panicTimer = 1.6;
      const dx = this.position.x - playerPos.x;
      const dz = this.position.z - playerPos.z;
      const angle = Math.atan2(dx, dz);
      this.wanderDir.set(Math.sin(angle), 0, Math.cos(angle)).normalize();
      this.rotationY = angle + Math.PI;
      this.isMoving = true;
      if (this.onGround) {
        this.velocity.y = 3.8;
        this.onGround = false;
      }
      this.velocity.x = this.wanderDir.x * this.moveSpeed * 1.9;
      this.velocity.z = this.wanderDir.z * this.moveSpeed * 1.9;
      return;
    }

    // Mob Food Luring: Cows follow Wheat, Chickens follow Wheat Seeds, Pigs follow Apples/Bread, Wolves Bone
    const isHoldingFood = playerHeldItemId ? this.isFavoredFood(playerHeldItemId) : false;
    if (isHoldingFood && distToPlayer <= 8.0) {
      this.isLured = true;
      const dx = playerPos.x - this.position.x;
      const dz = playerPos.z - this.position.z;
      const angle = Math.atan2(dx, dz);
      this.rotationY = angle + Math.PI;

      if (distToPlayer > 1.9) {
        // Follow player holding favored food
        this.steerTowardTarget(playerPos, this.moveSpeed * 1.25, dt, pathBudget);
      } else {
        // Close enough: stop and look up attentively at player
        this.clearNavPath();
        this.wanderDir.set(0, 0, 0);
        const damp = Mob.dampFactor(0.6, dt);
        this.velocity.x *= damp;
        this.velocity.z *= damp;
        this.isMoving = false;
      }
      return;
    }
    this.isLured = false;
    this.clearNavPath();

    if (this.aiTimer <= 0) {
      this.aiTimer = this.type === MobType.RABBIT ? 1.4 + Math.random() * 2.4 : 3 + Math.random() * 5;
      // Ambient vocal sounds when near player
      if (distToPlayer < 16 && Math.random() < 0.22) {
        if (this.type === MobType.COW) this.sounds.playCowMoo();
        else if (this.type === MobType.PIG) this.sounds.playPigOink();
        else if (this.type === MobType.SHEEP) this.sounds.playSheepBaa();
        else if (this.type === MobType.WOLF) this.sounds.playWolfBark();
      }

      if (Math.random() < 0.6) {
        // Pick new wandering direction
        const angle = Math.random() * Math.PI * 2;
        this.wanderDir.set(Math.sin(angle), 0, Math.cos(angle));
        this.rotationY = angle + Math.PI;
      } else {
        // Stand still and graze
        this.wanderDir.set(0, 0, 0);
      }
    }

    if (this.wanderDir.lengthSq() > 0.01) {
      this.isMoving = true;
      if (this.type === MobType.RABBIT && this.onGround && !this.inWater && Math.random() < dt * 4.5) {
        this.velocity.y = 3.2;
        this.onGround = false;
      }
      this.velocity.x = this.wanderDir.x * this.moveSpeed;
      this.velocity.z = this.wanderDir.z * this.moveSpeed;
    } else {
      const damp = Mob.dampFactor(0.8, dt);
      this.velocity.x *= damp;
      this.velocity.z *= damp;
    }
  }

  private updateHostileAI(
    dt: number,
    distToPlayer: number,
    playerPos: THREE.Vector3,
    onPlayerDamage: (amt: number) => void,
    onExplosion: (pos: THREE.Vector3, radius: number) => void,
    pathBudget?: PathfindBudget
  ) {
    if (this.attackCooldown > 0) {
      this.attackCooldown -= dt;
    }

    if (this.type === MobType.ZOMBIE) {
      // Occasional groaning when near player
      if (distToPlayer < 15 && Math.random() < dt * 0.48) {
        this.sounds.playZombieGroan();
      }

      // Zombie chases player if within 18 blocks
      if (distToPlayer < 18) {
        this.steerTowardTarget(playerPos, this.moveSpeed, dt, pathBudget);

        // Melee attack player
        if (distToPlayer < 1.3 && this.attackCooldown <= 0) {
          this.attackCooldown = 1.2;
          onPlayerDamage(3);
        }
      } else {
        // Idle wander
        this.updatePassiveAI(dt, distToPlayer, playerPos, undefined, 0, pathBudget);
      }
    } else if (this.type === MobType.CREEPER) {
      // Creeper stalks player, hisses, and detonates!
      if (distToPlayer < 16) {
        const dx = playerPos.x - this.position.x;
        const dz = playerPos.z - this.position.z;
        const angle = Math.atan2(dx, dz);

        if (distToPlayer < 3.2) {
          this.clearNavPath();
          this.rotationY = angle + Math.PI;
          // In fuse range! Stop and hiss
          this.velocity.x = 0;
          this.velocity.z = 0;
          this.isMoving = false;

          if (!this.isHissing) {
            this.isHissing = true;
            this.sounds.playCreeperHiss();
          }

          this.creeperFuseTimer += dt;

          // Inflate & flash white during fuse (strictly per-mob via syncFlashMaterials)
          const fuseRatio = this.creeperFuseTimer / 1.5;
          this.creeperFuseFlashing = Math.floor(fuseRatio * 16) % 2 === 0;
          const scaleVal = 1 + fuseRatio * 0.2;
          this.group.scale.set(scaleVal, scaleVal, scaleVal);

          // Detonate!
          if (this.creeperFuseTimer >= 1.5) {
            this.sounds.playExplosion();
            onExplosion(this.position.clone(), 3.5);
            if (distToPlayer < 5.0) {
              const damage = Math.round(18 * (1 - distToPlayer / 5.0));
              onPlayerDamage(damage);
            }
            this.die();
            return;
          }
        } else {
          // Out of detonation range, pursue
          if (this.isHissing) {
            // Player escaped, reset fuse
            this.isHissing = false;
            this.creeperFuseTimer = 0;
            this.creeperFuseFlashing = false;
            this.group.scale.set(1, 1, 1);
          }

          this.steerTowardTarget(playerPos, this.moveSpeed, dt, pathBudget);
        }
      } else {
        this.updatePassiveAI(dt, distToPlayer, playerPos, undefined, 0, pathBudget);
      }
    } else if (this.type === MobType.ZOMBIE_PIGMAN) {
      if (this.isAngry) {
        if (distToPlayer < 24) {
          this.steerTowardTarget(playerPos, this.moveSpeed, dt, pathBudget);

          // Melee strike with golden sword
          if (distToPlayer < 1.4 && this.attackCooldown <= 0) {
            this.attackCooldown = 0.9;
            this.sounds.playMobHit();
            onPlayerDamage(5);
          }
        } else {
          this.updatePassiveAI(dt, distToPlayer, playerPos, undefined, 0, pathBudget);
        }
      } else {
        this.updatePassiveAI(dt, distToPlayer, playerPos, undefined, 0, pathBudget);
      }
    } else if (this.type === MobType.GHAST) {
      // Ghast flight & artillery AI
      const dx = playerPos.x - this.position.x;
      const dz = playerPos.z - this.position.z;
      const dy = (playerPos.y + 7.5) - this.position.y;
      const angle = Math.atan2(dx, dz);
      this.rotationY = angle + Math.PI;

      // Hover spacing (14 - 28 blocks)
      if (distToPlayer < 14) {
        this.velocity.x = -Math.sin(angle) * 3.2;
        this.velocity.z = -Math.cos(angle) * 3.2;
      } else if (distToPlayer > 26) {
        this.velocity.x = Math.sin(angle) * 3.2;
        this.velocity.z = Math.cos(angle) * 3.2;
      } else {
        const damp = Mob.dampFactor(0.92, dt);
        this.velocity.x *= damp;
        this.velocity.z *= damp;
      }
      this.velocity.y = THREE.MathUtils.clamp(dy * 0.4, -2.2, 2.2);

      // Charge attack
      if (distToPlayer < 36) {
        this.ghastAttackTimer += dt;
        if (this.ghastAttackTimer > 1.8 && !this.ghastCharging) {
          this.ghastCharging = true;
          this.setPartIdleMaterial(this.ghastBodyMesh, this.ghastChargeMat);
          this.sounds.playGhastShoot();
        }

        if (this.ghastAttackTimer >= 3.0) {
          this.ghastAttackTimer = 0;
          this.ghastCharging = false;
          this.setPartIdleMaterial(this.ghastBodyMesh, this.ghastCalmMat);
          _attackOriginScratch.set(this.position.x, this.position.y + 0.4, this.position.z);
          _attackAimScratch
            .set(playerPos.x - _attackOriginScratch.x, playerPos.y + 1.0 - _attackOriginScratch.y, playerPos.z - _attackOriginScratch.z)
            .normalize();
          this.onSpawnFireball?.(_attackOriginScratch, _attackAimScratch);
        }
      } else {
        this.ghastAttackTimer = 0;
        if (this.ghastCharging) {
          this.ghastCharging = false;
          this.setPartIdleMaterial(this.ghastBodyMesh, this.ghastCalmMat);
        }
      }
    } else if (this.type === MobType.BLAZE) {
      // Blaze hovering AI
      const dx = playerPos.x - this.position.x;
      const dz = playerPos.z - this.position.z;
      const angle = Math.atan2(dx, dz);
      this.rotationY = angle + Math.PI;

      if (distToPlayer < 20) {
        this.isMoving = true;
        this.wanderDir.set(Math.sin(angle), 0, Math.cos(angle)).normalize();
        this.velocity.x = this.wanderDir.x * this.moveSpeed;
        this.velocity.z = this.wanderDir.z * this.moveSpeed;

        this.attackCooldown -= dt;
        if (this.attackCooldown <= 0) {
          this.attackCooldown = 2.4;
          this.sounds.playBlazeShoot();
          _attackOriginScratch.set(this.position.x, this.position.y + 1.2, this.position.z);
          _attackAimScratch
            .set(playerPos.x - _attackOriginScratch.x, playerPos.y + 0.9 - _attackOriginScratch.y, playerPos.z - _attackOriginScratch.z)
            .normalize();
          this.onSpawnFireball?.(_attackOriginScratch, _attackAimScratch);
        }
      } else {
        this.updatePassiveAI(dt, distToPlayer, playerPos, undefined, 0, pathBudget);
      }
    } else if (this.type === MobType.SKELETON) {
      // Skeleton kiting ranged archer
      const dx = playerPos.x - this.position.x;
      const dz = playerPos.z - this.position.z;
      const angle = Math.atan2(dx, dz);
      if (distToPlayer < 22) {
        if (distToPlayer > 11.5) {
          this.steerTowardTarget(playerPos, this.moveSpeed, dt, pathBudget);
        } else if (distToPlayer < 5.2) {
          this.clearNavPath();
          this.rotationY = angle + Math.PI;
          // Backpedal / strafe to maintain bow range
          this.isMoving = true;
          const backAngle = angle + Math.PI + (Math.sin(this.walkCycle * 0.5) > 0 ? 0.5 : -0.5);
          this.wanderDir.set(Math.sin(backAngle), 0, Math.cos(backAngle)).normalize();
          this.velocity.x = this.wanderDir.x * (this.moveSpeed * 0.85);
          this.velocity.z = this.wanderDir.z * (this.moveSpeed * 0.85);
        } else {
          this.clearNavPath();
          this.rotationY = angle + Math.PI;
          // Strafe slowly while lining up shot
          this.isMoving = true;
          const strafeAngle = angle + Math.PI / 2;
          this.wanderDir.set(Math.sin(strafeAngle), 0, Math.cos(strafeAngle)).normalize();
          this.velocity.x = this.wanderDir.x * (this.moveSpeed * 0.45);
          this.velocity.z = this.wanderDir.z * (this.moveSpeed * 0.45);
        }

        if (this.attackCooldown <= 0 && distToPlayer < 18) {
          this.attackCooldown = 2.2;
          this.sounds.playBowShoot();
          _attackOriginScratch.set(this.position.x, this.position.y + 1.45, this.position.z);
          _attackAimScratch
            .set(
              playerPos.x - _attackOriginScratch.x,
              playerPos.y + 1.05 + distToPlayer * 0.045 - _attackOriginScratch.y,
              playerPos.z - _attackOriginScratch.z
            )
            .normalize();
          this.onSpawnArrow?.(_attackOriginScratch, _attackAimScratch);
        }
      } else {
        this.updatePassiveAI(dt, distToPlayer, playerPos, undefined, 0, pathBudget);
      }
    } else if (this.type === MobType.SPIDER) {
      // Spider melee + leaping pounce + ledge climbing
      if (distToPlayer < 18) {
        const chaseSpeed = this.moveSpeed * (distToPlayer < 6 ? 1.25 : 1.0);
        this.steerTowardTarget(playerPos, chaseSpeed, dt, pathBudget);

        // Leap pounce toward player from mid-close distance
        if (this.onGround && distToPlayer > 2.2 && distToPlayer < 5.5 && this.pounceCooldown <= 0) {
          this.pounceCooldown = 2.4;
          this.velocity.y = 5.4;
          this.velocity.x = this.wanderDir.x * (this.moveSpeed * 2.1);
          this.velocity.z = this.wanderDir.z * (this.moveSpeed * 2.1);
        }

        if (distToPlayer < 1.5 && this.attackCooldown <= 0) {
          this.attackCooldown = 1.0;
          onPlayerDamage(2);
          this.sounds.playMobHit();
        }
      } else {
        this.updatePassiveAI(dt, distToPlayer, playerPos, undefined, 0, pathBudget);
      }
    } else if (this.type === MobType.ENDERMAN) {
      // Enderman: neutral until angry or approached closely; agile teleport flanking
      if (!this.isAngry && distToPlayer < 6.5) {
        this.isAngry = true;
      }

      if (this.isAngry && distToPlayer < 28) {
        this.steerTowardTarget(playerPos, this.moveSpeed * 1.45, dt, pathBudget);

        if (distToPlayer > 9.0 && this.teleportCooldown <= 0 && this.cachedWorld) {
          this.teleportSafe(this.cachedWorld, playerPos);
        }

        if (distToPlayer < 1.8 && this.attackCooldown <= 0) {
          this.attackCooldown = 1.1;
          onPlayerDamage(5);
          this.sounds.playPortalHum();
        }
      } else {
        this.updatePassiveAI(dt, distToPlayer, playerPos, undefined, 0, pathBudget);
      }
    } else if (this.type === MobType.ENDER_DRAGON) {
      // Ender Dragon: orbital boss flight around (0, 74, 0), crystal heal, swoop & dragon fireballs
      this.dragonOrbitTime += dt * 0.45;
      const orbitTime = this.dragonOrbitTime;
      const swooping = distToPlayer < 38 && Math.sin(orbitTime * 2.3) > 0.35;
      const targetX = swooping ? playerPos.x : Math.cos(orbitTime) * 26;
      const targetZ = swooping ? playerPos.z : Math.sin(orbitTime) * 26;
      const targetY = swooping ? Math.max(58, playerPos.y + 5.5) : 73 + Math.sin(orbitTime * 2.0) * 5.0;

      const dx = targetX - this.position.x;
      const dy = targetY - this.position.y;
      const dz = targetZ - this.position.z;
      const horizDist = Math.hypot(dx, dz) || 1;
      const angle = Math.atan2(dx, dz);
      this.rotationY = angle + Math.PI;
      this.isMoving = true;

      this.velocity.x = (dx / horizDist) * this.moveSpeed;
      this.velocity.z = (dz / horizDist) * this.moveSpeed;
      this.velocity.y = THREE.MathUtils.clamp(dy * 0.9, -6.5, 6.5);

      // End Crystal healing aura when hovering over obsidian pillars
      if (this.cachedWorld && this.health < this.maxHealth) {
        const px = Math.floor(this.position.x);
        const pz = Math.floor(this.position.z);
        for (let oy = 56; oy <= 86; oy += 2) {
          if (this.cachedWorld.getBlock(px, oy, pz) === Block.END_CRYSTAL) {
            this.health = Math.min(this.maxHealth, this.health + 2.5 * dt);
            break;
          }
        }
      }

      // Swoop contact wing-buffet damage
      if (distToPlayer < 4.5 && this.attackCooldown <= 0) {
        this.attackCooldown = 1.6;
        onPlayerDamage(6);
        this.sounds.playGhastWeep();
      }

      // Dragon fireball breath attack
      this.ghastAttackTimer += dt;
      if (distToPlayer < 52 && this.ghastAttackTimer >= 3.2) {
        this.ghastAttackTimer = 0;
        this.sounds.playGhastShoot();
        _attackOriginScratch.set(
          this.position.x + Math.sin(angle) * 2.6,
          this.position.y + 0.2,
          this.position.z + Math.cos(angle) * 2.6
        );
        _attackAimScratch
          .set(playerPos.x - _attackOriginScratch.x, playerPos.y + 1.0 - _attackOriginScratch.y, playerPos.z - _attackOriginScratch.z)
          .normalize();
        this.onSpawnFireball?.(_attackOriginScratch, _attackAimScratch);
      }
    }
  }

  public teleportSafe(world: World, focusPos?: THREE.Vector3): boolean {
    if (this.teleportCooldown > 0) return false;
    const from = this.position.clone();
    const base = focusPos ?? this.position;

    for (let attempt = 0; attempt < 10; attempt++) {
      const angle = Math.random() * Math.PI * 2;
      const dist = focusPos ? 3.5 + Math.random() * 4.5 : 5.0 + Math.random() * 7.0;
      const tx = Math.floor(base.x + Math.sin(angle) * dist) + 0.5;
      const tz = Math.floor(base.z + Math.cos(angle) * dist) + 0.5;
      const baseY = Math.floor(base.y);

      for (let dy = 4; dy >= -4; dy--) {
        const ty = baseY + dy;
        if (ty < 2 || ty >= TerrainGenerator.CHUNK_HEIGHT - 6) continue;
        const floor = world.getBlock(Math.floor(tx), ty - 1, Math.floor(tz));
        const body1 = world.getBlock(Math.floor(tx), ty, Math.floor(tz));
        const body2 = world.getBlock(Math.floor(tx), ty + 1, Math.floor(tz));
        const body3 = world.getBlock(Math.floor(tx), ty + 2, Math.floor(tz));
        if (
          floor !== Block.AIR &&
          floor !== Block.WATER &&
          floor !== Block.LAVA &&
          BLOCK_DEFS[floor]?.solid &&
          body1 === Block.AIR &&
          body2 === Block.AIR &&
          body3 === Block.AIR
        ) {
          this.position.set(tx, ty, tz);
          this.prevPosition.copy(this.position);
          this.clearNavPath();
          this.velocity.set(0, 0, 0);
          this.teleportCooldown = 2.0;
          this.inWater = false;
          this.sounds.playPortalWarp();
          this.onTeleport?.(from, this.position.clone());
          return true;
        }
      }
    }
    return false;
  }

  private isHazardAt(world: World, wx: number, wy: number, wz: number): boolean {
    const bx = Math.floor(wx);
    const by = Math.floor(wy);
    const bz = Math.floor(wz);
    for (let yOff = -1; yOff <= 1; yOff++) {
      const b = world.getBlock(bx, by + yOff, bz);
      if (b === Block.LAVA || b === Block.CACTUS) return true;
      if (this.type === MobType.ENDERMAN && b === Block.WATER) return true;
    }
    // Check steep drop (> 3 blocks) unless flying/boss
    if (this.onGround && !this.isBoss && this.type !== MobType.GHAST) {
      let hasSupport = false;
      for (let d = 1; d <= 3; d++) {
        const below = world.getBlock(bx, by - d, bz);
        if (below !== Block.AIR && below !== Block.WATER) {
          hasSupport = below !== Block.LAVA;
          break;
        }
      }
      if (!hasSupport) return true;
    }
    return false;
  }

  private steerAroundHazard(world: World, dt: number) {
    if (!this.isMoving || this.isFish || this.isBoss || this.type === MobType.GHAST || this.type === MobType.BLAZE) {
      return;
    }
    const speed = Math.hypot(this.velocity.x, this.velocity.z);
    if (speed < 0.05) return;
    const probeDist = Math.max(0.85, speed * dt * 2.5);
    const nx = this.velocity.x / speed;
    const nz = this.velocity.z / speed;
    const lookX = this.position.x + nx * probeDist;
    const lookZ = this.position.z + nz * probeDist;

    if (!this.isHazardAt(world, lookX, this.position.y, lookZ)) return;

    // Try 90-degree left, 90-degree right, then reverse without allocating candidate arrays
    if (!this.isHazardAt(world, this.position.x - nz * probeDist, this.position.y, this.position.z + nx * probeDist)) {
      this.velocity.x = -nz * speed * 0.7;
      this.velocity.z = nx * speed * 0.7;
      return;
    }
    if (!this.isHazardAt(world, this.position.x + nz * probeDist, this.position.y, this.position.z - nx * probeDist)) {
      this.velocity.x = nz * speed * 0.7;
      this.velocity.z = -nx * speed * 0.7;
      return;
    }
    if (!this.isHazardAt(world, this.position.x - nx * probeDist, this.position.y, this.position.z - nz * probeDist)) {
      this.velocity.x = -nx * speed * 0.7;
      this.velocity.z = -nz * speed * 0.7;
      return;
    }
    this.velocity.x = 0;
    this.velocity.z = 0;
    this.isMoving = false;
  }

  private hasSolidCollisionAt(world: World, x: number, y: number, z: number): boolean {
    const halfW = Math.min(0.45, this.width * 0.45);
    const halfD = Math.min(0.45, this.depth * 0.45);
    const minX = Math.floor(x - halfW);
    const maxX = Math.floor(x + halfW);
    const minZ = Math.floor(z - halfD);
    const maxZ = Math.floor(z + halfD);
    const minY = Math.floor(y + 0.15);
    const maxY = Math.floor(y + Math.max(0.5, this.height - 0.15));

    for (let bx = minX; bx <= maxX; bx++) {
      for (let by = minY; by <= maxY; by++) {
        for (let bz = minZ; bz <= maxZ; bz++) {
          const b = world.getBlock(bx, by, bz);
          if (b !== Block.AIR && b !== Block.WATER && b !== Block.LAVA && BLOCK_DEFS[b]?.solid) {
            return true;
          }
        }
      }
    }
    return false;
  }

  private updatePhysics(dt: number, world: World) {
    if (this.type === MobType.ENDER_DRAGON) {
      this.position.x += this.velocity.x * dt;
      this.position.y = Math.max(54, Math.min(108, this.position.y + this.velocity.y * dt));
      this.position.z += this.velocity.z * dt;
      this.onGround = false;
      this.inWater = false;
      return;
    }
    if (this.type === MobType.GHAST) {
      this.position.x += this.velocity.x * dt;
      this.position.y += this.velocity.y * dt;
      this.position.z += this.velocity.z * dt;
      return;
    }
    if (this.type === MobType.BLAZE) {
      const nextX = this.position.x + this.velocity.x * dt;
      if (!this.hasSolidCollisionAt(world, nextX, this.position.y, this.position.z)) {
        this.position.x = nextX;
      } else {
        this.velocity.x = 0;
      }
      const nextZ = this.position.z + this.velocity.z * dt;
      if (!this.hasSolidCollisionAt(world, this.position.x, this.position.y, nextZ)) {
        this.position.z = nextZ;
      } else {
        this.velocity.z = 0;
      }
      this.position.y += this.velocity.y * dt;
      const footY = Math.floor(this.position.y);
      if (world.getBlock(Math.floor(this.position.x), footY, Math.floor(this.position.z)) !== Block.AIR) {
        this.position.y = footY + 1.6;
      }
      return;
    }

    // Bee buoyant flower-hover aerial physics
    if (this.isAerial) {
      const bx = Math.floor(this.position.x);
      const bz = Math.floor(this.position.z);
      const groundH = typeof world.getLoadedOrEstimatedHeight === 'function' ? world.getLoadedOrEstimatedHeight(bx, bz) : 48;
      const targetHoverY = Math.max(groundH, 48) + 1.35 + Math.sin(this.hoverPhase) * 0.38;
      this.velocity.y = THREE.MathUtils.clamp((targetHoverY - this.position.y) * 2.2, -1.6, 1.6);

      const nextX = this.position.x + this.velocity.x * dt;
      if (!this.hasSolidCollisionAt(world, nextX, this.position.y, this.position.z)) {
        this.position.x = nextX;
      } else {
        this.wanderDir.x = -this.wanderDir.x;
        this.velocity.x = -this.velocity.x;
        this.rotationY = Math.atan2(this.wanderDir.x, this.wanderDir.z) + Math.PI;
      }
      const nextZ = this.position.z + this.velocity.z * dt;
      if (!this.hasSolidCollisionAt(world, this.position.x, this.position.y, nextZ)) {
        this.position.z = nextZ;
      } else {
        this.wanderDir.z = -this.wanderDir.z;
        this.velocity.z = -this.velocity.z;
        this.rotationY = Math.atan2(this.wanderDir.x, this.wanderDir.z) + Math.PI;
      }
      this.position.y += this.velocity.y * dt;
      this.onGround = false;
      this.inWater = false;
      return;
    }

    // Fish & Squid specialized aquatic swimming physics
    if (this.isAquatic) {
      const bx = Math.floor(this.position.x);
      const by = Math.floor(this.position.y);
      const bz = Math.floor(this.position.z);
      const inWater = world.getBlock(bx, by, bz) === Block.WATER || world.getBlock(bx, by + 1, bz) === Block.WATER;
      this.inWater = inWater;

      if (inWater) {
        this.group.rotation.z = 0;
        this.velocity.y = Math.sin(this.walkCycle * (this.type === MobType.SQUID ? 1.2 : 2.0)) * 0.22;
        const nextX = this.position.x + this.velocity.x * dt;
        const nextZ = this.position.z + this.velocity.z * dt;

        const blockNextX = world.getBlock(Math.floor(nextX), by, bz);
        if (blockNextX === Block.WATER || blockNextX === Block.AIR) {
          this.position.x = nextX;
        } else {
          this.wanderDir.x = -this.wanderDir.x;
          this.velocity.x = -this.velocity.x;
          this.rotationY = Math.atan2(this.wanderDir.x, this.wanderDir.z) + Math.PI;
        }

        const blockNextZ = world.getBlock(Math.floor(this.position.x), by, Math.floor(nextZ));
        if (blockNextZ === Block.WATER || blockNextZ === Block.AIR) {
          this.position.z = nextZ;
        } else {
          this.wanderDir.z = -this.wanderDir.z;
          this.velocity.z = -this.velocity.z;
          this.rotationY = Math.atan2(this.wanderDir.x, this.wanderDir.z) + Math.PI;
        }

        this.position.y += this.velocity.y * dt;

        // Steer away from solid obstacles
        const lookAheadX = Math.floor(this.position.x + (this.velocity.x > 0 ? 0.6 : -0.6));
        const lookAheadZ = Math.floor(this.position.z + (this.velocity.z > 0 ? 0.6 : -0.6));
        const forwardBlock = world.getBlock(lookAheadX, by, lookAheadZ);
        if (forwardBlock !== Block.WATER && forwardBlock !== Block.AIR) {
          this.wanderDir.negate();
          this.rotationY += Math.PI;
        }
        // Avoid jumping above surface
        if (world.getBlock(bx, by + 1, bz) === Block.AIR && this.position.y > by + 0.55) {
          this.velocity.y = -0.5;
        }
      } else {
        // Flop / settle on dry land
        this.velocity.y -= 18.0 * dt;
        this.position.y += this.velocity.y * dt;
        const groundY = typeof world.getSafeSpawnHeight === 'function' ? world.getSafeSpawnHeight(bx, bz) : 4;
        if (this.position.y <= groundY) {
          this.position.y = groundY;
          this.velocity.y = this.isFish ? 2.2 * Math.random() : 0;
          if (this.isFish) this.group.rotation.z = Math.PI / 2;
        }
      }
      return;
    }

    // Water check
    const blockAtPos = world.getBlock(
      Math.floor(this.position.x),
      Math.floor(this.position.y),
      Math.floor(this.position.z)
    );
    this.inWater = blockAtPos === Block.WATER;

    if (this.inWater) {
      // Buoyancy in water
      this.velocity.y = Math.min(this.velocity.y + 14.0 * dt, 1.8);
      const waterDrag = Mob.dampFactor(0.85, dt);
      this.velocity.x *= waterDrag;
      this.velocity.z *= waterDrag;

      // Water current flow push on mobs
      if (world.fluidSimulator) {
        const flow = world.fluidSimulator.getFlowVector(this.position.x, this.position.y + 0.3, this.position.z, _mobFlowScratch);
        if (flow.lengthSq() > 0.001) {
          this.velocity.x += flow.x * 2.2 * dt;
          this.velocity.z += flow.z * 2.2 * dt;
          if (flow.y < 0) {
            this.velocity.y += flow.y * 2.8 * dt;
          }
        }
      }
    } else {
      // Normal Gravity (+ slow-fall feather glide for Chickens!)
      this.velocity.y -= 18.0 * dt;
      if (this.type === MobType.CHICKEN && this.velocity.y < -2.2) {
        this.velocity.y = -2.2;
      }
    }

    // Auto step-climbing (jump up 1-block steps smoothly like Minecraft mobs, blocked by fences/2-high walls)
    if (this.isMoving && this.onGround && !this.inWater) {
      const stepX = this.position.x + (this.velocity.x > 0 ? 0.45 : (this.velocity.x < 0 ? -0.45 : 0));
      const stepZ = this.position.z + (this.velocity.z > 0 ? 0.45 : (this.velocity.z < 0 ? -0.45 : 0));
      const obstacleBlock = world.getBlock(Math.floor(stepX), Math.floor(this.position.y), Math.floor(stepZ));
      const overheadBlock = world.getBlock(Math.floor(stepX), Math.floor(this.position.y + 1.2), Math.floor(stepZ));
      const isFence = obstacleBlock === Block.OAK_FENCE || obstacleBlock === Block.NETHER_BRICK_FENCE;

      if (!isFence && obstacleBlock !== Block.AIR && obstacleBlock !== Block.WATER && BLOCK_DEFS[obstacleBlock]?.solid) {
        if (overheadBlock === Block.AIR || overheadBlock === Block.WATER || !BLOCK_DEFS[overheadBlock]?.solid) {
          this.velocity.y = 5.2; // Jump step!
          this.onGround = false;
        }
      }
    }

    // Steer around lava, cactus, water (Enderman), and cliff drops before horizontal integration
    this.steerAroundHazard(world, dt);

    // Horizontal solid-block collision resolution (prevents clipping through walls/fences)
    let hitWall = false;
    const nextX = this.position.x + this.velocity.x * dt;
    if (!this.hasSolidCollisionAt(world, nextX, this.position.y, this.position.z)) {
      this.position.x = nextX;
    } else {
      hitWall = true;
      this.velocity.x = 0;
      if (!this.isHostile) {
        this.wanderDir.x = -this.wanderDir.x;
        this.rotationY = Math.atan2(this.wanderDir.x, this.wanderDir.z) + Math.PI;
      }
    }

    const nextZ = this.position.z + this.velocity.z * dt;
    if (!this.hasSolidCollisionAt(world, this.position.x, this.position.y, nextZ)) {
      this.position.z = nextZ;
    } else {
      hitWall = true;
      this.velocity.z = 0;
      if (!this.isHostile) {
        this.wanderDir.z = -this.wanderDir.z;
        this.rotationY = Math.atan2(this.wanderDir.x, this.wanderDir.z) + Math.PI;
      }
    }

    if (hitWall && this.type === MobType.SPIDER && this.isHostile && this.isMoving) {
      this.velocity.y = 4.6;
      this.onGround = false;
    }

    // Vertical movement & ground/ceiling collision
    this.position.y += this.velocity.y * dt;

    // Ground block collision
    const footY = Math.floor(this.position.y);
    const groundBlock = world.getBlock(
      Math.floor(this.position.x),
      footY,
      Math.floor(this.position.z)
    );

    if (groundBlock !== Block.AIR && groundBlock !== Block.WATER && groundBlock !== Block.LAVA && BLOCK_DEFS[groundBlock]?.solid) {
      this.position.y = footY + 1;
      this.velocity.y = 0;
      this.onGround = true;
    } else {
      this.onGround = false;
    }

    // Drag
    if (this.onGround) {
      const groundDrag = Mob.dampFactor(0.85, dt);
      this.velocity.x *= groundDrag;
      this.velocity.z *= groundDrag;
    }
  }

  private updateAnimations(dt: number) {
    if (this.contactShadow) {
      this.contactShadow.visible = !this.inWater && !this.isAerial;
    }
    if (this.isMoving || (!this.onGround && !this.inWater)) {
      this.walkCycle += dt * 8.0;
    } else {
      this.walkCycle = 0;
    }

    const swing = Math.sin(this.walkCycle) * 0.55;

    // Four-legged mobs (Cow, Pig, Sheep, Wolf, Rabbit, Creeper)
    if (this.legMeshes.length === 8) {
      // Spider alternating arachnid gait
      for (let i = 0; i < 8; i++) {
        const sideSign = i % 2 === 0 ? 1 : -1;
        const pairPhase = (i >> 1) % 2 === 0 ? 1 : -1;
        this.legMeshes[i].rotation.y = sideSign * pairPhase * swing * 0.65;
      }
    } else if (this.legMeshes.length === 4) {
      if (this.type === MobType.RABBIT) {
        const hopTilt = !this.onGround ? THREE.MathUtils.clamp(-this.velocity.y * 0.16, -0.45, 0.45) : 0;
        this.group.rotation.x = hopTilt;
        this.legMeshes[0].rotation.x = hopTilt * 0.8;
        this.legMeshes[1].rotation.x = hopTilt * 0.8;
        this.legMeshes[2].rotation.x = -hopTilt * 1.1;
        this.legMeshes[3].rotation.x = -hopTilt * 1.1;
      } else if (this.type === MobType.WOLF && this.isSitting) {
        if (this.bodyMesh) {
          this.bodyMesh.position.y = 0.40;
          this.bodyMesh.rotation.x = -0.35;
        }
        this.headGroup.position.y = 0.56;
        this.legMeshes[0].rotation.x = 0;
        this.legMeshes[1].rotation.x = 0;
        this.legMeshes[2].rotation.x = -1.1;
        this.legMeshes[3].rotation.x = -1.1;
      } else {
        if (this.type === MobType.WOLF && this.bodyMesh) {
          this.bodyMesh.position.y = 0.56;
          this.bodyMesh.rotation.x = 0;
          this.headGroup.position.y = 0.64;
        }
        this.legMeshes[0].rotation.x = swing;
        this.legMeshes[1].rotation.x = -swing;
        this.legMeshes[2].rotation.x = -swing;
        this.legMeshes[3].rotation.x = swing;
      }
    } else if (this.legMeshes.length === 2) {
      // Two-legged mobs (Villager, Zombie, Skeleton, Enderman, Chicken)
      this.legMeshes[0].rotation.x = swing;
      this.legMeshes[1].rotation.x = -swing;
    }

    // Wolf tail angle indicates health & joy
    if (this.type === MobType.WOLF && this.tailMeshes.length > 0) {
      const hpRatio = THREE.MathUtils.clamp(this.health / Math.max(1, this.maxHealth), 0, 1);
      this.tailMeshes[0].rotation.x = 0.25 + (1 - hpRatio) * 0.75;
      this.tailMeshes[0].rotation.y = this.isTamed ? Math.sin(performance.now() * 0.011) * 0.28 : 0;
    }

    // Bee rapid iridescent wing flutter
    if (this.type === MobType.BEE && this.wingMeshes.length === 2) {
      const flutter = Math.sin(performance.now() * 0.045 + this.hoverPhase) * 0.58;
      this.wingMeshes[0].rotation.z = flutter;
      this.wingMeshes[1].rotation.z = -flutter;
      this.group.rotation.x = THREE.MathUtils.clamp(-this.velocity.y * 0.14, -0.25, 0.25);
    }

    // Squid rhythmic tentacle pulse flare
    if (this.type === MobType.SQUID && this.tentacleMeshes.length === 8) {
      const pulse = 0.25 + 0.35 * (0.5 + 0.5 * Math.sin(this.walkCycle * 2.2));
      for (let i = 0; i < 8; i++) {
        const angle = (i / 8) * Math.PI * 2;
        this.tentacleMeshes[i].rotation.x = Math.sin(angle) * pulse;
        this.tentacleMeshes[i].rotation.z = -Math.cos(angle) * pulse;
      }
    }

    // Skeleton raised bow-aim arms
    if (this.type === MobType.SKELETON && this.armMeshes.length === 2) {
      this.armMeshes[0].rotation.x = -Math.PI / 2 + 0.15 + Math.sin(this.walkCycle * 0.4) * 0.08;
      this.armMeshes[1].rotation.x = -Math.PI / 2 + 0.1;
    }

    // Ender Dragon wing flapping & tail wave
    if (this.type === MobType.ENDER_DRAGON) {
      const t = performance.now() * 0.006;
      if (this.wingMeshes.length === 2) {
        const flapAngle = Math.sin(t) * 0.48;
        this.wingMeshes[0].rotation.z = flapAngle;
        this.wingMeshes[1].rotation.z = -flapAngle;
      }
      for (let i = 0; i < this.tailMeshes.length; i++) {
        this.tailMeshes[i].position.y = -0.15 + Math.sin(t - i * 0.55) * 0.18;
      }
    }

    // Chicken wing flap
    if (this.type === MobType.CHICKEN && this.armMeshes.length === 2) {
      const flap = Math.sin(this.walkCycle * 2) * 0.45;
      this.armMeshes[0].rotation.z = -flap;
      this.armMeshes[1].rotation.z = flap;
    }

    // Iron Golem heavy arm swinging
    if (this.type === MobType.IRON_GOLEM && this.armMeshes.length === 2 && this.attackCooldown <= 0.6) {
      this.armMeshes[0].rotation.x = -swing * 0.7;
      this.armMeshes[1].rotation.x = swing * 0.7;
    }

    // Ghast tentacles swaying in sine waves
    if (this.type === MobType.GHAST && this.tentacleMeshes.length > 0) {
      const time = performance.now() * 0.0025;
      for (let i = 0; i < this.tentacleMeshes.length; i++) {
        this.tentacleMeshes[i].rotation.x = Math.sin(time + i * 0.7) * 0.35;
        this.tentacleMeshes[i].rotation.z = Math.cos(time + i * 0.5) * 0.25;
      }
    }

    // Fish tail fin and pectoral fin swimming oscillation
    if (this.isFish) {
      const swimRate = this.panicTimer > 0 ? 14 : 7;
      const amp = this.panicTimer > 0 ? 0.6 : 0.42;
      if (this.fishTailMesh) {
        this.fishTailMesh.rotation.y = Math.sin(this.walkCycle * swimRate) * amp;
      }
      if (this.fishFinMeshL && this.fishFinMeshR) {
        this.fishFinMeshL.rotation.z = Math.sin(this.walkCycle * 6) * 0.3;
        this.fishFinMeshR.rotation.z = -Math.sin(this.walkCycle * 6) * 0.3;
      }
      this.group.rotation.x = THREE.MathUtils.clamp(-this.velocity.y * 0.6, -0.4, 0.4);
    }

    // Blaze orbiting fire rods in 3 tiers
    if (this.type === MobType.BLAZE && this.blazeRods.length === 12) {
      const time = performance.now() * 0.003;
      for (let i = 0; i < 4; i++) {
        const theta = time * 2.2 + (i * Math.PI) / 2;
        this.blazeRods[i].position.set(Math.cos(theta) * 0.48, 0.45 + Math.sin(time * 3 + i) * 0.06, Math.sin(theta) * 0.48);
        this.blazeRods[i].rotation.y = -theta;
      }
      for (let i = 4; i < 8; i++) {
        const theta = -time * 1.8 + ((i - 4) * Math.PI) / 2;
        this.blazeRods[i].position.set(Math.cos(theta) * 0.58, 0.0 + Math.sin(time * 3 + i) * 0.06, Math.sin(theta) * 0.58);
        this.blazeRods[i].rotation.y = -theta;
      }
      for (let i = 8; i < 12; i++) {
        const theta = time * 2.0 + ((i - 8) * Math.PI) / 2;
        this.blazeRods[i].position.set(Math.cos(theta) * 0.46, -0.45 + Math.sin(time * 3 + i) * 0.06, Math.sin(theta) * 0.46);
        this.blazeRods[i].rotation.y = -theta;
      }
    }
  }

  public dispose() {
    this.isAlive = false;
    this.scene.remove(this.group);

    const disposedGeos = new Set<THREE.BufferGeometry>();
    const disposedMats = new Set<THREE.Material>();

    if (this.hurtMaterials) {
      for (const transientMat of this.hurtMaterials.values()) {
        if (!disposedMats.has(transientMat) && !MobResourceCache.hasMaterial(transientMat)) {
          disposedMats.add(transientMat);
          transientMat.dispose();
        }
      }
      this.hurtMaterials.clear();
      this.hurtMaterials = null;
    }

    this.group.traverse((child) => {
      if ((child as THREE.Light).isLight) {
        (child as THREE.Light).dispose?.();
        return;
      }
      if ((child as THREE.Mesh).isMesh) {
        if (child === this.contactShadow || child.userData?.sharedContactShadow) return;
        const mesh = child as THREE.Mesh;
        if (
          mesh.geometry &&
          !disposedGeos.has(mesh.geometry) &&
          !MobResourceCache.hasGeometry(mesh.geometry)
        ) {
          disposedGeos.add(mesh.geometry);
          mesh.geometry.dispose();
        }
        if (Array.isArray(mesh.material)) {
          for (const m of mesh.material) {
            if (!disposedMats.has(m) && !MobResourceCache.hasMaterial(m)) {
              disposedMats.add(m);
              m.dispose();
            }
          }
        } else if (
          mesh.material &&
          !disposedMats.has(mesh.material) &&
          !MobResourceCache.hasMaterial(mesh.material)
        ) {
          disposedMats.add(mesh.material);
          mesh.material.dispose();
        }
      }
    });
    this.contactShadow = undefined;

    for (const mat of this.materials) {
      if (!disposedMats.has(mat) && !MobResourceCache.hasMaterial(mat)) {
        disposedMats.add(mat);
        mat.dispose();
      }
    }
    this.materials = [];
    this.materialBaseColors.clear();
    this.partBindings = [];
    this.shadowCasterMeshes.clear();

    for (const tex of this.mobTextures) {
      if (!MobResourceCache.hasTexture(tex)) {
        tex.dispose();
      }
    }
    this.mobTextures = [];
  }
}
