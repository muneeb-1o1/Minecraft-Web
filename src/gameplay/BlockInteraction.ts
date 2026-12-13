import * as THREE from 'three';
import { World, RaycastHit } from '../world/World';
import { Player, CameraPerspective } from '../player/Player';
import { Controls } from '../player/Controls';
import { SoundManager } from '../audio/SoundManager';
import { Inventory, ItemStack } from './Inventory';
import {
  Block,
  BLOCK_DEFS,
  ItemId,
  ITEM_DEFS,
  ItemEnchantment,
  EnchantmentType,
  isBlockItem
} from '../world/BlockTypes';
import { ItemEntity } from './ItemEntity';
import { ExperienceOrb } from './ExperienceOrb';
import { TextureAtlas } from '../textures/TextureAtlas';
import { MobManager } from '../entities/MobManager';
import { MobType } from '../entities/Mob';
import { ArrowEntity } from '../entities/ArrowEntity';
import { EnchantingManager } from './EnchantingManager';
import { PotionManager } from './PotionManager';
import { AdvancementManager } from './Advancements';
import { RedstoneManager } from './RedstoneManager';
import { SplashSystem } from './SplashSystem';
import { ParticleEmitterSystem } from './ParticleEmitter';
import { ChestManager } from './ChestManager';
import { BrewingManager } from './BrewingManager';
import { BoatEntity } from '../entities/BoatEntity';
import { MinecartEntity } from '../entities/MinecartEntity';
import { TerrainGenerator } from '../world/TerrainGenerator';

type EnchantedItemStack = ItemStack & {
  enchantments?: ItemEnchantment[];
  enchanted?: boolean;
  enchantment?: string;
};

export class BlockInteraction {
  public scene: THREE.Scene;
  public world: World;
  public player: Player;
  public controls: Controls;
  public sounds: SoundManager;
  public inventory: Inventory;
  public atlas: TextureAtlas;
  public mobManager?: MobManager;
  public potionManager?: PotionManager;
  public splashSystem?: SplashSystem;
  public particleEmitter?: ParticleEmitterSystem;
  public enchantingManager: EnchantingManager;
  public redstoneManager?: RedstoneManager;
  public externalRedstoneTick: boolean = false;
  public advancements?: AdvancementManager;
  public chestManager?: ChestManager;
  public brewingManager?: BrewingManager;

  public isMultiplayerGuest: boolean = false;
  public onAttackRemotePlayer?: (origin: THREE.Vector3, dir: THREE.Vector3, maxDist: number, damage: number) => boolean;
  public onNetworkMobHit?: (mobId: number, damage: number, knockback: THREE.Vector3) => void;
  public onNetworkItemSpawn?: (item: ItemEntity) => void;
  public onNetworkItemPickup?: (itemUid: string) => void;

  // Real-time eating & drinking mechanics
  public isEating: boolean = false;
  public eatingTimer: number = 0;
  public eatingItemId: number = 0;
  private eatSoundTimer: number = 0;

  // Visual outline and soft pulsing face fill around targeted block
  private highlightBox: THREE.LineSegments;
  private highlightFill: THREE.Mesh;
  private highlightFillMat: THREE.MeshBasicMaterial;
  private highlightPulseTime: number = 0;
  private currentHit: RaycastHit | null = null;
  private rayOriginScratch = new THREE.Vector3();
  private rayDirScratch = new THREE.Vector3();
  private isoCenterScratch = new THREE.Vector3();
  private rayHitScratch: RaycastHit = {
    hit: false,
    pos: new THREE.Vector3(),
    normal: new THREE.Vector3(),
    block: 0,
    distance: 0,
  };
  private secondaryRayHitScratch: RaycastHit = {
    hit: false,
    pos: new THREE.Vector3(),
    normal: new THREE.Vector3(),
    block: 0,
    distance: 0,
  };
  private emptyHit: RaycastHit = {
    hit: false,
    pos: new THREE.Vector3(),
    normal: new THREE.Vector3(),
    block: 0,
    distance: 0,
  };

  // Mining progress state
  public isMining: boolean = false;
  public miningProgress: number = 0; // 0 to 1
  private miningTarget: THREE.Vector3 | null = null;
  private miningTargetScratch = new THREE.Vector3();
  private dropPosScratch = new THREE.Vector3();
  public crackMesh: THREE.Mesh;
  private creativeBreakTimer: number = 0;
  private miningSoundTimer: number = 0;

  // Pre-allocated typed buffers for bounded 15x13x15 leaf-decay BFS (zero per-break heap allocations)
  private static readonly LEAF_BFS_W = 15;
  private static readonly LEAF_BFS_H = 13;
  private static readonly LEAF_BFS_D = 15;
  private static readonly LEAF_BFS_VOL = 15 * 13 * 15;
  private leafBlocksScratch = new Uint8Array(BlockInteraction.LEAF_BFS_VOL);
  private leafDistScratch = new Int8Array(BlockInteraction.LEAF_BFS_VOL);
  private leafQueueScratch = new Int32Array(BlockInteraction.LEAF_BFS_VOL);

  // Legacy particle group kept for compatibility
  public particleGroup: THREE.Group;

  // Dropped items, XP orbs, flying arrows, boats, and minecarts
  public itemEntities: ItemEntity[] = [];
  public experienceOrbs: ExperienceOrb[] = [];
  public arrows: ArrowEntity[] = [];
  public boats: BoatEntity[] = [];
  public minecarts: MinecartEntity[] = [];
  private nextVehicleId: number = 1;
  private portalTimer: number = 0;
  private endPortalTimer: number = 0;

  // Callbacks
  public onOpenCraftingTable?: () => void;
  public onOpenTrading?: () => void;
  public onOpenFurnace?: (pos: THREE.Vector3) => void;
  public onOpenChest?: (pos: THREE.Vector3) => void;
  public onOpenBed?: (pos: THREE.Vector3) => void;
  public onOpenEnchanting?: (pos: THREE.Vector3) => void;
  public onOpenBrewing?: (pos: THREE.Vector3) => void;

  constructor(
    scene: THREE.Scene,
    world: World,
    player: Player,
    controls: Controls,
    sounds: SoundManager,
    inventory: Inventory,
    atlas: TextureAtlas
  ) {
    this.scene = scene;
    this.world = world;
    this.player = player;
    this.controls = controls;
    this.sounds = sounds;
    this.inventory = inventory;
    this.atlas = atlas;
    this.enchantingManager = new EnchantingManager(this.player, this.inventory, this.sounds, this.scene);

    // 1. High-visibility highlight box + pulsing translucent face tint
    const boxGeo = new THREE.BoxGeometry(1.003, 1.003, 1.003);
    const wireGeo = new THREE.EdgesGeometry(boxGeo);
    const wireMat = new THREE.LineBasicMaterial({
      color: 0x0b1018,
      transparent: true,
      opacity: 0.78,
      linewidth: 2,
    });
    this.highlightBox = new THREE.LineSegments(wireGeo, wireMat);
    this.highlightBox.visible = false;
    this.highlightBox.renderOrder = 3;
    this.scene.add(this.highlightBox);

    this.highlightFillMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.08,
      depthTest: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    this.highlightFill = new THREE.Mesh(boxGeo, this.highlightFillMat);
    this.highlightFill.visible = false;
    this.highlightFill.renderOrder = 2;
    this.scene.add(this.highlightFill);

    // 2. Crack overlay box mesh
    const crackGeo = new THREE.BoxGeometry(1.004, 1.004, 1.004);
    const crackMat = new THREE.MeshBasicMaterial({
      map: this.atlas.crackTexture,
      transparent: true,
      opacity: 0.7,
      depthTest: true,
      depthWrite: false
    });
    this.crackMesh = new THREE.Mesh(crackGeo, crackMat);
    this.crackMesh.visible = false;
    this.scene.add(this.crackMesh);

    // 3. Legacy particle debris group
    this.particleGroup = new THREE.Group();
    this.scene.add(this.particleGroup);

    // 4. Fluid simulation event callbacks
    this.world.fluidSimulator.onExtinguish = (pos, _resultBlock) => {
      this.sounds.playExtinguish();
      this.spawnSteamParticles(pos);
    };

    this.world.fluidSimulator.onDropItem = (id, count, pos) => {
      this.spawnDroppedItem(id, count, pos);
    };

    this.initControls();
  }

  private getEnchantmentLevel(stack: ItemStack | null | undefined, type: EnchantmentType): number {
    if (!stack) return 0;
    const s = stack as EnchantedItemStack;
    let level = 0;

    if (Array.isArray(s.enchantments)) {
      for (const ench of s.enchantments) {
        if (ench.type === type) {
          level = Math.max(level, ench.level);
        }
      }
    }

    // Legacy string enchantment compatibility (e.g. 'Sharpness II', 'Efficiency III')
    if (level === 0 && typeof s.enchantment === 'string') {
      const lower = s.enchantment.toLowerCase();
      const normalizedType = type.replace('_', ' ');
      if (lower.includes(normalizedType)) {
        if (lower.includes('iii') || lower.includes('3')) level = 3;
        else if (lower.includes('ii') || lower.includes('2')) level = 2;
        else if (lower.includes('iv') || lower.includes('4')) level = 4;
        else if (lower.includes('v') || lower.includes('5')) level = 5;
        else level = 1;
      }
    }

    return level;
  }

  private getAttackDamage(): number {
    const held = this.inventory.getSelectedItem();
    let dmg = 1;
    if (held) {
      switch (held.id) {
        case ItemId.DIAMOND_SWORD: dmg = 7; break;
        case ItemId.IRON_SWORD: dmg = 6; break;
        case ItemId.STONE_SWORD: dmg = 5; break;
        case ItemId.WOODEN_SWORD: dmg = 4; break;
        case ItemId.DIAMOND_AXE: dmg = 6; break;
        case ItemId.IRON_AXE: dmg = 5; break;
        case ItemId.STONE_AXE: dmg = 4; break;
        case ItemId.WOODEN_AXE: dmg = 3; break;
        case ItemId.DIAMOND_PICKAXE: dmg = 4; break;
        case ItemId.IRON_PICKAXE: dmg = 3; break;
        case ItemId.STONE_PICKAXE: dmg = 2; break;
        case ItemId.WOODEN_PICKAXE: dmg = 2; break;
        default: dmg = 1; break;
      }

      const sharpnessLevel = this.getEnchantmentLevel(held, 'sharpness');
      if (sharpnessLevel > 0) {
        dmg += 1 + sharpnessLevel * 1.25;
      }
    }
    if (this.player.potionStrengthMultiplier > 1.0) {
      dmg *= this.player.potionStrengthMultiplier;
    }
    return dmg;
  }

  public dropHeldItem(): boolean {
    const slotIdx = this.inventory.getSelectedSlot();
    const stack = this.inventory.getSelectedItem() as EnchantedItemStack | null;
    if (!stack) return false;

    const dropDurability = stack.durability;
    const dropMaxDurability = stack.maxDurability;
    const dropEnchantments = stack.enchantments?.map((e) => ({ ...e }));

    const removed = this.inventory.removeFromSlot(slotIdx, 1);
    if (!removed) return false;

    const lookDir = new THREE.Vector3(0, 0, -1).applyQuaternion(this.player.camera.quaternion).normalize();
    const dropPos = this.player.position
      .clone()
      .add(new THREE.Vector3(0, 1.35, 0))
      .addScaledVector(lookDir, 0.85);

    const dropped = new ItemEntity(
      this.scene,
      this.world,
      stack.id,
      1,
      dropPos,
      dropDurability,
      dropMaxDurability,
      dropEnchantments
    );
    dropped.velocity.copy(lookDir).multiplyScalar(4.2);
    dropped.velocity.y += 1.4;
    dropped.onWaterSplash = (p) => this.spawnWaterSplashParticles(p, 8);
    this.itemEntities.push(dropped);

    this.player.triggerSwing();
    this.sounds.playPop();
    return true;
  }

  public spawnVehicle(kind: 'boat' | 'minecart', pos: THREE.Vector3, yaw: number = 0): void {
    if (kind === 'boat') {
      const boat = new BoatEntity(this.nextVehicleId++, pos, this.scene, this.sounds);
      boat.rotationY = yaw;
      this.boats.push(boat);
    } else {
      const cart = new MinecartEntity(this.nextVehicleId++, pos, this.scene, this.sounds);
      cart.rotationY = yaw;
      this.minecarts.push(cart);
    }
  }

  // Spawn dropped item with nearby same-item stack coalescence (radius <= 1.25 blocks, max stack 64)
  public spawnDroppedItem(
    id: number,
    count: number,
    pos: THREE.Vector3,
    durability?: number,
    maxDurability?: number,
    enchantments?: ItemEnchantment[],
    opts?: { isRemote?: boolean; uid?: string; vel?: { x: number; y: number; z: number } }
  ): ItemEntity | null {
    if (count <= 0 || id === Block.AIR) return null;
    let remaining = count;
    const hasCustomDurability = durability !== undefined || maxDurability !== undefined;
    const hasEnchantments = Array.isArray(enchantments) && enchantments.length > 0;
    const mergeRadiusSq = 1.25 * 1.25;

    if (!opts?.isRemote && !hasCustomDurability && !hasEnchantments) {
      for (let i = 0; i < this.itemEntities.length && remaining > 0; i++) {
        const existing = this.itemEntities[i];
        if (!existing.isAlive || existing.id !== id) continue;
        if (existing.durability !== undefined || existing.maxDurability !== undefined) continue;
        if (existing.enchantments && existing.enchantments.length > 0) continue;
        if (existing.count >= 64) continue;
        if (existing.position.distanceToSquared(pos) <= mergeRadiusSq) {
          const room = Math.min(remaining, 64 - existing.count);
          existing.count += room;
          remaining -= room;
          if (remaining === 0) {
            return existing;
          }
        }
      }
    }

    let lastSpawned: ItemEntity | null = null;
    while (remaining > 0) {
      const stackCount = Math.min(64, remaining);
      const item = new ItemEntity(
        this.scene,
        this.world,
        id,
        stackCount,
        pos.clone(),
        durability,
        maxDurability,
        enchantments,
        opts?.uid,
        opts?.vel
      );
      item.onWaterSplash = (p) => this.spawnWaterSplashParticles(p, 8);
      this.itemEntities.push(item);
      lastSpawned = item;
      if (!opts?.isRemote) {
        this.onNetworkItemSpawn?.(item);
      }
      remaining -= stackCount;
    }
    return lastSpawned;
  }

  public spawnRemoteDroppedItem(
    uid: string,
    id: number,
    count: number,
    pos: THREE.Vector3,
    vel?: { x: number; y: number; z: number },
    durability?: number,
    maxDurability?: number,
    enchantments?: ItemEnchantment[]
  ): ItemEntity | null {
    if (this.itemEntities.some((e) => e.uid === uid && e.isAlive)) return null;
    return this.spawnDroppedItem(id, count, pos, durability, maxDurability, enchantments, {
      isRemote: true,
      uid,
      vel
    });
  }

  public removeDroppedItemByUid(uid: string): boolean {
    for (let i = this.itemEntities.length - 1; i >= 0; i--) {
      if (this.itemEntities[i].uid === uid) {
        this.itemEntities[i].dispose();
        this.itemEntities.splice(i, 1);
        return true;
      }
    }
    return false;
  }

  private addItemStackToInventory(
    id: number,
    count: number,
    durability?: number,
    maxDurability?: number,
    enchantments?: ItemEnchantment[]
  ): boolean {
    const invAny = this.inventory as unknown as {
      addItem: (
        id: number,
        count: number,
        durability?: number,
        maxDurability?: number,
        enchantments?: ItemEnchantment[]
      ) => boolean;
      addItemStack?: (stack: EnchantedItemStack) => boolean;
    };

    if (typeof invAny.addItemStack === 'function' && (enchantments?.length || durability !== undefined)) {
      return invAny.addItemStack({
        id,
        count,
        ...(durability !== undefined ? { durability } : {}),
        ...(maxDurability !== undefined ? { maxDurability } : {}),
        ...(enchantments && enchantments.length > 0 ? { enchantments } : {})
      });
    }

    return invAny.addItem(id, count, durability, maxDurability, enchantments);
  }

  private isFoodItem(id: number): boolean {
    return [
      ItemId.APPLE,
      ItemId.BREAD,
      ItemId.RAW_BEEF,
      ItemId.COOKED_BEEF,
      ItemId.PORKCHOP,
      ItemId.RAW_CHICKEN,
      ItemId.RAW_FISH,
      ItemId.COOKED_FISH,
      ItemId.SPIDER_EYE
    ].includes(id);
  }

  private isPotionItem(id: number): boolean {
    return [
      ItemId.WATER_BOTTLE,
      ItemId.AWKWARD_POTION,
      ItemId.POTION_HEALING,
      ItemId.POTION_SPEED,
      ItemId.POTION_FIRE_RESISTANCE,
      ItemId.POTION_NIGHT_VISION,
      ItemId.POTION_STRENGTH
    ].includes(id);
  }

  private getFoodRestore(id: number): { hunger: number; health: number } {
    switch (id) {
      case ItemId.APPLE: return { hunger: 4, health: 2 };
      case ItemId.BREAD: return { hunger: 5, health: 3 };
      case ItemId.COOKED_BEEF: return { hunger: 8, health: 4 };
      case ItemId.PORKCHOP: return { hunger: 3, health: 1 };
      case ItemId.RAW_BEEF: return { hunger: 3, health: 1 };
      case ItemId.RAW_CHICKEN: return { hunger: 2, health: 1 };
      case ItemId.RAW_FISH: return { hunger: 2, health: 1 };
      case ItemId.COOKED_FISH: return { hunger: 5, health: 3 };
      case ItemId.SPIDER_EYE: return { hunger: 2, health: -2 };
      default: return { hunger: 2, health: 1 };
    }
  }

  private raycastVehicle(ray: THREE.Ray, maxDist: number = 4.5): {
    vehicle: BoatEntity | MinecartEntity;
    kind: 'boat' | 'minecart';
    dist: number;
  } | null {
    let closest: { vehicle: BoatEntity | MinecartEntity; kind: 'boat' | 'minecart'; dist: number } | null = null;

    for (const boat of this.boats) {
      if (!boat.isAlive) continue;
      const dist = boat.intersectsRay(ray, maxDist);
      if (dist !== null && (!closest || dist < closest.dist)) {
        closest = { vehicle: boat, kind: 'boat', dist };
      }
    }

    for (const cart of this.minecarts) {
      if (!cart.isAlive) continue;
      const dist = cart.intersectsRay(ray, maxDist);
      if (dist !== null && (!closest || dist < closest.dist)) {
        closest = { vehicle: cart, kind: 'minecart', dist };
      }
    }

    return closest;
  }

  private initControls() {
    this.controls.onLeftClick = () => {
      this.player.triggerSwing();

      const rayOrigin = this.player.camera.position.clone();
      const rayDir = new THREE.Vector3(0, 0, -1).applyQuaternion(this.player.camera.quaternion).normalize();
      const ray = new THREE.Ray(rayOrigin, rayDir);

      // Check breaking a Boat / Minecart
      const hitVehicle = this.raycastVehicle(ray, 4.5);
      if (hitVehicle && this.player.mountedVehicle !== hitVehicle.vehicle) {
        const dropId = hitVehicle.kind === 'boat' ? ItemId.BOAT : ItemId.MINECART;
        const dropPos = hitVehicle.vehicle.position.clone().add(new THREE.Vector3(0, 0.3, 0));
        hitVehicle.vehicle.dispose();
        if (hitVehicle.kind === 'boat') {
          this.boats = this.boats.filter((b) => b !== hitVehicle.vehicle);
        } else {
          this.minecarts = this.minecarts.filter((m) => m !== hitVehicle.vehicle);
        }
        this.sounds.playBreak('wood');
        if (this.player.gameMode === 'survival') {
          this.spawnDroppedItem(dropId, 1, dropPos);
        }
        return;
      }

      // Check if striking a remote player (PvP) or a mob first
      if (this.onAttackRemotePlayer) {
        const dmg = this.getAttackDamage();
        if (this.onAttackRemotePlayer(rayOrigin, rayDir, 3.8, dmg)) {
          this.sounds.playCritHit();
          this.player.triggerSwing();
          return;
        }
      }

      if (this.mobManager) {
        // Deflect incoming Ghast fireball on swing!
        if (this.mobManager.deflectFireball(this.player.position, rayDir)) {
          this.sounds.playCritHit();
          return;
        }

        const hitMob = this.mobManager.raycastMob(rayOrigin, rayDir, 3.8);
        if (hitMob) {
          const dmg = this.getAttackDamage();
          const knockback = rayDir.clone().setY(0.3).normalize();
          if (this.isMultiplayerGuest && this.onNetworkMobHit) {
            this.onNetworkMobHit(hitMob.id, dmg, knockback);
          } else {
            hitMob.takeDamage(dmg, knockback);
          }

          const held = this.inventory.getSelectedItem();
          const fireAspectLevel = this.getEnchantmentLevel(held, 'fire_aspect');
          if (fireAspectLevel > 0) {
            hitMob.setOnFire(4 * fireAspectLevel);
          }

          this.sounds.playCritHit();
          this.spawnCritParticles(hitMob.position);
          if (hitMob.type === MobType.ZOMBIE || hitMob.type === MobType.CREEPER) {
            this.advancements?.award('monster_hunter');
          }
          return;
        }
      }

      if (this.currentHit && this.currentHit.hit) {
        // Creative mode instant break
        if (this.player.gameMode === 'creative') {
          const hitPos = this.miningTargetScratch.copy(this.currentHit.pos);
          this.miningTarget = hitPos;
          this.creativeBreakTimer = -0.15; // delay before continuous breaking begins
          this.breakBlock(hitPos, this.currentHit.block);
        }
      }
    };

    this.controls.onRightClick = () => {
      const rayOrigin = this.player.camera.position.clone();
      const rayDir = new THREE.Vector3(0, 0, -1).applyQuaternion(this.player.camera.quaternion).normalize();
      const ray = new THREE.Ray(rayOrigin, rayDir);

      // 0. Right-click Boat / Minecart to mount or dismount
      const hitVehicle = this.raycastVehicle(ray, 4.5);
      if (hitVehicle) {
        if (this.player.mountedVehicle === hitVehicle.vehicle) {
          hitVehicle.vehicle.dismount();
        } else if (!hitVehicle.vehicle.passenger) {
          if (this.player.mountedVehicle) {
            this.player.mountedVehicle.dismount();
          }
          hitVehicle.vehicle.mount(this.player);
        }
        return;
      }

      // Check Mob right click interaction (Villager trading or Cow milking)
      if (this.mobManager) {
        const hitMob = this.mobManager.raycastMob(rayOrigin, rayDir, 3.8);
        if (hitMob && hitMob.type === MobType.VILLAGER) {
          this.onOpenTrading?.();
          return;
        }

        const heldItem = this.inventory.getSelectedItem();
        if (hitMob && hitMob.type === MobType.COW && heldItem && heldItem.id === ItemId.BUCKET) {
          this.sounds.playCowMoo();
          this.player.triggerSwing();
          if (this.player.gameMode === 'survival') {
            const slot = this.inventory.getSelectedSlot();
            if (heldItem.count <= 1) {
              this.inventory.setSlot(slot, { id: ItemId.MILK_BUCKET, count: 1 });
            } else {
              this.inventory.removeFromSlot(slot, 1);
              this.inventory.addItem(ItemId.MILK_BUCKET, 1);
            }
          }
          return;
        }

        // Shear Sheep with Shears -> drops 1-3 Wool & leaves naked sheared coat
        if (hitMob && hitMob.type === MobType.SHEEP && heldItem && heldItem.id === ItemId.SHEARS && !hitMob.isSheared && !hitMob.isBaby) {
          const woolCount = hitMob.shear();
          if (woolCount > 0) {
            this.player.triggerSwing();
            this.spawnDroppedItem(
              ItemId.WOOL,
              woolCount,
              this.dropPosScratch.set(hitMob.position.x, hitMob.position.y + 0.9, hitMob.position.z)
            );
            if (this.player.gameMode === 'survival' && heldItem.durability !== undefined) {
              heldItem.durability -= 1;
              if (heldItem.durability <= 0) {
                this.inventory.setSlot(this.inventory.getSelectedSlot(), null);
                this.sounds.playBreak();
              }
            }
            return;
          }
        }

        // Tame wild Wolf with Bone, or toggle sit/stand on tamed Wolf
        if (hitMob && hitMob.type === MobType.WOLF) {
          if (!hitMob.isTamed && heldItem && heldItem.id === ItemId.BONE) {
            this.player.triggerSwing();
            if (this.player.gameMode === 'survival') {
              this.inventory.removeFromSlot(this.inventory.getSelectedSlot(), 1);
            }
            hitMob.tameWithBone();
            return;
          }
          if (hitMob.isTamed && (!heldItem || !hitMob.isFavoredFood(heldItem.id))) {
            this.player.triggerSwing();
            hitMob.toggleSitting();
            return;
          }
        }

        // Animal feeding & breeding with favored food
        if (hitMob && heldItem && hitMob.isFavoredFood(heldItem.id) && !hitMob.isBaby && hitMob.inLove <= 0) {
          this.sounds.playEat();
          this.player.triggerSwing();
          if (this.player.gameMode === 'survival') {
            const slot = this.inventory.getSelectedSlot();
            this.inventory.removeFromSlot(slot, 1);
          }
          hitMob.feed();
          const bred = this.mobManager.checkBreeding(hitMob);
          if (bred) {
            this.advancements?.award('the_parrots_and_the_bats');
          }
          return;
        }
      }

      const held = this.inventory.getSelectedItem();

      // 1. Bow Charging
      if (held && held.id === ItemId.BOW) {
        const hasArrow = this.player.gameMode === 'creative' || this.inventory.countItem(ItemId.ARROW) > 0;
        if (hasArrow) {
          this.player.isChargingBow = true;
          this.player.bowCharge = 0;
          this.sounds.playBowPull();
        } else {
          this.sounds.playClick();
        }
        return;
      }

      // 2. Armor Quick Equip
      if (held && ITEM_DEFS[held.id]?.armorSlot) {
        const replaced = this.inventory.equipArmor(held);
        this.inventory.setSlot(this.inventory.getSelectedSlot(), replaced);
        this.sounds.playArmorEquip();
        return;
      }

      // 3. Food Eating (Apple, Bread, Meats) - start eating hold timer
      if (held && this.isFoodItem(held.id)) {
        if (this.player.hunger < 20 || this.player.health < 20) {
          this.isEating = true;
          this.eatingTimer = 0;
          this.eatingItemId = held.id;
          this.eatSoundTimer = 0;
        }
        return;
      }

      // 4. Potion & Milk Drinking - start drinking hold timer
      if (held && (this.isPotionItem(held.id) || held.id === ItemId.MILK_BUCKET)) {
        this.isEating = true;
        this.eatingTimer = 0;
        this.eatingItemId = held.id;
        this.eatSoundTimer = 0;
        return;
      }

      // 5. Bucket & Glass Bottle Fluid Scooping (Raycast targeting water/lava blocks)
      if (held && held.id === ItemId.GLASS_BOTTLE) {
        const isIso = this.player.perspective === CameraPerspective.THIRD_PERSON_ISOMETRIC;
        const maxRayDist = isIso ? (this.player.isoDistance + 6.0) : 5.5;
        const fluidHit = this.world.raycast(rayOrigin, rayDir, maxRayDist, true, this.secondaryRayHitScratch);

        if (fluidHit.hit && fluidHit.block === Block.WATER) {
          this.sounds.playSplash();
          this.player.triggerSwing();
          if (this.player.gameMode === 'survival') {
            const slot = this.inventory.getSelectedSlot();
            if (held.count <= 1) {
              this.inventory.setSlot(slot, { id: ItemId.WATER_BOTTLE, count: 1 });
            } else {
              this.inventory.removeFromSlot(slot, 1);
              this.inventory.addItem(ItemId.WATER_BOTTLE, 1);
            }
          } else {
            this.inventory.addItem(ItemId.WATER_BOTTLE, 1);
          }
          return;
        }
      }

      if (held && held.id === ItemId.BUCKET) {
        const isIso = this.player.perspective === CameraPerspective.THIRD_PERSON_ISOMETRIC;
        const maxRayDist = isIso ? (this.player.isoDistance + 6.0) : 5.5;
        const fluidHit = this.world.raycast(rayOrigin, rayDir, maxRayDist, true, this.secondaryRayHitScratch);

        if (fluidHit.hit && (fluidHit.block === Block.WATER || fluidHit.block === Block.LAVA)) {
          const isWater = fluidHit.block === Block.WATER;
          const bucketResult = isWater ? ItemId.WATER_BUCKET : ItemId.LAVA_BUCKET;
          this.world.setBlock(fluidHit.pos.x, fluidHit.pos.y, fluidHit.pos.z, Block.AIR);
          this.sounds.playSplash();
          this.player.triggerSwing();
          if (this.player.gameMode === 'survival') {
            const slot = this.inventory.getSelectedSlot();
            if (held.count <= 1) {
              this.inventory.setSlot(slot, { id: bucketResult, count: 1 });
            } else {
              this.inventory.removeFromSlot(slot, 1);
              this.inventory.addItem(bucketResult, 1);
            }
          }
          return;
        }
      }

      // 5b. Boat Placement on water or ground
      if (held && held.id === ItemId.BOAT) {
        const isIso = this.player.perspective === CameraPerspective.THIRD_PERSON_ISOMETRIC;
        const maxRayDist = isIso ? (this.player.isoDistance + 6.0) : 5.5;
        const boatHit = this.world.raycast(rayOrigin, rayDir, maxRayDist, true, this.secondaryRayHitScratch);
        if (boatHit.hit) {
          const placePos = boatHit.block === Block.WATER
            ? new THREE.Vector3(boatHit.pos.x + 0.5, boatHit.pos.y + 0.25, boatHit.pos.z + 0.5)
            : new THREE.Vector3(
                boatHit.pos.x + boatHit.normal.x + 0.5,
                boatHit.pos.y + boatHit.normal.y + 0.1,
                boatHit.pos.z + boatHit.normal.z + 0.5
              );
          const boat = new BoatEntity(this.nextVehicleId++, placePos, this.scene, this.sounds);
          boat.rotationY = this.player.yaw;
          this.boats.push(boat);
          this.sounds.playPlace('wood');
          this.player.triggerSwing();
          if (this.player.gameMode === 'survival') {
            this.inventory.removeFromSlot(this.inventory.getSelectedSlot(), 1);
          }
          return;
        }
      }

      // 6. Water Bucket & Lava Bucket Placement
      if (held && (held.id === ItemId.WATER_BUCKET || held.id === ItemId.LAVA_BUCKET)) {
        if (this.currentHit && this.currentHit.hit) {
          const placePos = this.currentHit.pos.clone().add(this.currentHit.normal);
          if (placePos.y >= 0 && placePos.y < TerrainGenerator.CHUNK_HEIGHT) {
            const fluidBlock = held.id === ItemId.WATER_BUCKET ? Block.WATER : Block.LAVA;
            this.world.setBlock(placePos.x, placePos.y, placePos.z, fluidBlock);
            this.world.fluidSimulator.registerSource(placePos.x, placePos.y, placePos.z, fluidBlock);
            this.sounds.playSplash();
            this.player.triggerSwing();
            if (this.player.gameMode === 'survival') {
              this.inventory.setSlot(this.inventory.getSelectedSlot(), { id: ItemId.BUCKET, count: 1 });
            }
            return;
          }
        }
      }

      // 7. Hoe Tilling (Turn Grass / Dirt into Farmland)
      const isHoe = held && (
        held.id === ItemId.WOODEN_HOE ||
        held.id === ItemId.STONE_HOE ||
        held.id === ItemId.IRON_HOE ||
        held.id === ItemId.DIAMOND_HOE
      );
      if (isHoe && this.currentHit && this.currentHit.hit) {
        const hitBlock = this.currentHit.block;
        const hitPos = this.currentHit.pos;
        if (hitBlock === Block.GRASS || hitBlock === Block.DIRT) {
          const aboveBlock = this.world.getBlock(hitPos.x, hitPos.y + 1, hitPos.z);
          if (aboveBlock === Block.AIR || !BLOCK_DEFS[aboveBlock]?.solid) {
            this.world.setBlock(hitPos.x, hitPos.y, hitPos.z, Block.FARMLAND);
            this.sounds.playDig('gravel');
            this.player.triggerSwing();
            if (this.player.gameMode === 'survival') {
              const broke = this.inventory.damageHeldItem(1);
              if (broke) {
                this.sounds.playItemBreak();
                this.spawnToolBreakParticles();
              }
            }
            return;
          }
        }
      }

      // 8. Wheat Seeds Planting (On Farmland with Air above)
      if (held && held.id === ItemId.WHEAT_SEEDS && this.currentHit && this.currentHit.hit) {
        const hitBlock = this.currentHit.block;
        const hitPos = this.currentHit.pos;
        if (hitBlock === Block.FARMLAND) {
          const plantY = hitPos.y + 1;
          const aboveBlock = this.world.getBlock(hitPos.x, plantY, hitPos.z);
          if (aboveBlock === Block.AIR) {
            this.world.setBlock(hitPos.x, plantY, hitPos.z, Block.WHEAT_CROP);
            this.sounds.playPlace('grass');
            this.player.triggerSwing();
            if (this.player.gameMode === 'survival') {
              this.inventory.removeFromSlot(this.inventory.getSelectedSlot(), 1);
            }
            return;
          }
        }
      }

      if (!this.currentHit || !this.currentHit.hit) return;

      const hitPos = this.currentHit.pos;
      const hitBlock = this.currentHit.block;

      // Minecart Placement on Rail
      if (held && held.id === ItemId.MINECART && hitBlock === Block.RAIL) {
        const cartPos = new THREE.Vector3(hitPos.x + 0.5, hitPos.y + 0.08, hitPos.z + 0.5);
        const cart = new MinecartEntity(this.nextVehicleId++, cartPos, this.scene, this.sounds);
        this.minecarts.push(cart);
        this.sounds.playPlace('stone');
        this.player.triggerSwing();
        if (this.player.gameMode === 'survival') {
          this.inventory.removeFromSlot(this.inventory.getSelectedSlot(), 1);
        }
        return;
      }

      // Eye of Ender placed in End Portal Frame
      if (held && held.id === ItemId.EYE_OF_ENDER && hitBlock === Block.END_PORTAL_FRAME) {
        this.world.setBlock(hitPos.x, hitPos.y, hitPos.z, Block.END_PORTAL_FRAME_FILLED);
        this.sounds.playEnchant();
        this.player.triggerSwing();
        if (this.player.gameMode === 'survival') {
          this.inventory.removeFromSlot(this.inventory.getSelectedSlot(), 1);
        }
        this.tryActivateEndPortal(hitPos);
        return;
      }

      // Obsidian Portal Frame Ignition
      if (hitBlock === Block.OBSIDIAN) {
        const ignited = this.tryIgnitePortal(hitPos);
        if (ignited) {
          this.sounds.playPortalHum();
          return;
        }
      }

      // Right-click Crafting Table
      if (hitBlock === Block.CRAFTING_TABLE) {
        this.sounds.playClick();
        this.onOpenCraftingTable?.();
        return;
      }

      // Right-click Furnace
      if (hitBlock === Block.FURNACE) {
        this.sounds.playClick();
        this.onOpenFurnace?.(hitPos);
        return;
      }

      // Right-click Chest
      if (hitBlock === Block.CHEST) {
        this.sounds.playClick();
        this.onOpenChest?.(hitPos);
        return;
      }

      // Right-click Bed
      if (hitBlock === Block.BED) {
        this.onOpenBed?.(hitPos);
        return;
      }

      // Right-click Lever
      if (hitBlock === Block.LEVER) {
        this.redstoneManager?.toggleLever(hitPos.x, hitPos.y, hitPos.z);
        this.player.triggerSwing();
        return;
      }

      // Right-click TNT
      if (hitBlock === Block.TNT) {
        this.redstoneManager?.primeTNT(hitPos.x, hitPos.y, hitPos.z);
        this.player.triggerSwing();
        return;
      }

      // Right-click Enchanting Table
      if (hitBlock === Block.ENCHANTING_TABLE) {
        this.sounds.playClick();
        if (this.onOpenEnchanting) {
          this.onOpenEnchanting(hitPos);
        } else {
          this.enchantingManager.applyEnchantment(0, hitPos);
        }
        return;
      }

      // Right-click Brewing Stand
      if (hitBlock === Block.BREWING_STAND) {
        this.sounds.playClick();
        this.onOpenBrewing?.(hitPos);
        return;
      }

      // Right-click Oak Door (toggle open/closed)
      if (hitBlock === Block.OAK_DOOR_CLOSED || hitBlock === Block.OAK_DOOR_OPEN) {
        const nextDoor = hitBlock === Block.OAK_DOOR_CLOSED ? Block.OAK_DOOR_OPEN : Block.OAK_DOOR_CLOSED;
        this.world.setBlock(hitPos.x, hitPos.y, hitPos.z, nextDoor);
        this.sounds.playPlace('wood');
        this.player.triggerSwing();
        return;
      }

      if (!held) return;

      // Check if held item is a placeable block or Redstone Dust
      const blockToPlace = (held.id === ItemId.REDSTONE_DUST) ? Block.REDSTONE_WIRE : (isBlockItem(held.id) ? (held.id as Block) : null);
      if (blockToPlace !== null) {
        const placePos = hitPos.clone().add(this.currentHit.normal);
        if (placePos.y < 0 || placePos.y >= TerrainGenerator.CHUNK_HEIGHT) return;

        // Verify that placing block does not collide with player's bounding box
        const blockAABB = new THREE.Box3(
          placePos,
          new THREE.Vector3(placePos.x + 1, placePos.y + 1, placePos.z + 1)
        );

        const playerBox3 = new THREE.Box3(
          this.player.aabb.min,
          this.player.aabb.max
        );

        const def = BLOCK_DEFS[blockToPlace];
        if (def?.solid && blockAABB.intersectsBox(playerBox3)) {
          return; // Cannot place inside player
        }

        // Place block
        const success = this.world.setBlock(placePos.x, placePos.y, placePos.z, blockToPlace);
        if (success) {
          if (blockToPlace === Block.ENCHANTING_TABLE) {
            this.enchantingManager.registerTable(placePos.x, placePos.y, placePos.z);
          }
          if (blockToPlace === Block.CHEST) {
            this.chestManager?.registerPlayerChest(placePos);
          }
          if (this.redstoneManager?.isRedstoneComponent(blockToPlace)) {
            this.redstoneManager.updateNetworkAround(placePos.x, placePos.y, placePos.z);
          }
          this.sounds.playPlace(def?.soundType || 'stone');
          this.controls.triggerHaptic?.(10);
          this.player.triggerSwing();

          if (this.player.gameMode === 'survival') {
            this.inventory.removeFromSlot(this.inventory.getSelectedSlot(), 1);
          }
        }
      }
    };

    // Release right click
    this.controls.onRightClickUp = () => {
      this.isEating = false;
      this.eatingTimer = 0;

      if (this.player.isChargingBow) {
        const charge = this.player.bowCharge;
        this.player.isChargingBow = false;
        this.player.bowCharge = 0;

        if (charge >= 0.15) {
          const held = this.inventory.getSelectedItem();
          const powerLevel = this.getEnchantmentLevel(held, 'power');
          const punchLevel = this.getEnchantmentLevel(held, 'punch' as EnchantmentType);
          const hasFlame = this.getEnchantmentLevel(held, 'flame' as EnchantmentType) > 0 ||
            this.getEnchantmentLevel(held, 'fire_aspect') > 0;

          const rayOrigin = this.player.camera.position.clone().add(
            new THREE.Vector3(0.1, -0.12, -0.4).applyQuaternion(this.player.camera.quaternion)
          );
          const rayDir = new THREE.Vector3(0, 0, -1).applyQuaternion(this.player.camera.quaternion).normalize();
          const arrow = new ArrowEntity(this.scene, this.sounds, rayOrigin, rayDir, charge, {
            powerLevel,
            punchLevel,
            flame: hasFlame
          });
          this.arrows.push(arrow);
          this.sounds.playBowShoot();

          if (this.player.gameMode === 'survival') {
            this.inventory.removeItem(ItemId.ARROW, 1);
            const broke = this.inventory.damageHeldItem(1);
            if (broke) {
              this.sounds.playItemBreak();
              this.spawnToolBreakParticles();
            }
          }
        }
      }
    };
  }

  private tryActivateEndPortal(centerPos: THREE.Vector3): boolean {
    const fx = Math.floor(centerPos.x);
    const fy = Math.floor(centerPos.y);
    const fz = Math.floor(centerPos.z);

    // Search for a 3x3 interior framed by END_PORTAL_FRAME_FILLED around the filled frame block
    for (let ox = fx - 4; ox <= fx + 1; ox++) {
      for (let oz = fz - 4; oz <= fz + 1; oz++) {
        let allFilled = true;
        for (let i = 0; i < 3 && allFilled; i++) {
          if (this.world.getBlock(ox + i, fy, oz - 1) !== Block.END_PORTAL_FRAME_FILLED) allFilled = false;
          if (this.world.getBlock(ox + i, fy, oz + 3) !== Block.END_PORTAL_FRAME_FILLED) allFilled = false;
          if (this.world.getBlock(ox - 1, fy, oz + i) !== Block.END_PORTAL_FRAME_FILLED) allFilled = false;
          if (this.world.getBlock(ox + 3, fy, oz + i) !== Block.END_PORTAL_FRAME_FILLED) allFilled = false;
        }
        if (allFilled) {
          const portalEdits: { x: number; y: number; z: number; block: Block }[] = [];
          for (let dx = 0; dx < 3; dx++) {
            for (let dz = 0; dz < 3; dz++) {
              const cur = this.world.getBlock(ox + dx, fy, oz + dz);
              if (cur === Block.AIR || cur === Block.END_PORTAL) {
                portalEdits.push({ x: ox + dx, y: fy, z: oz + dz, block: Block.END_PORTAL });
              }
            }
          }
          if (portalEdits.length > 0) {
            this.applyWorldBatch(portalEdits);
          }
          this.sounds.playPortalWarp();
          return true;
        }
      }
    }

    // Fallback: if 3+ filled frames exist nearby within 3 blocks, activate adjacent air cavity up to 3x3
    let filledCount = 0;
    for (let dx = -3; dx <= 3; dx++) {
      for (let dz = -3; dz <= 3; dz++) {
        if (this.world.getBlock(fx + dx, fy, fz + dz) === Block.END_PORTAL_FRAME_FILLED) {
          filledCount++;
        }
      }
    }
    if (filledCount >= 12) {
      const portalEdits: { x: number; y: number; z: number; block: Block }[] = [];
      for (let dx = -2; dx <= 2; dx++) {
        for (let dz = -2; dz <= 2; dz++) {
          if (this.world.getBlock(fx + dx, fy, fz + dz) === Block.AIR) {
            portalEdits.push({ x: fx + dx, y: fy, z: fz + dz, block: Block.END_PORTAL });
          }
        }
      }
      if (portalEdits.length > 0) {
        this.applyWorldBatch(portalEdits);
      }
      this.sounds.playPortalWarp();
      return true;
    }

    return false;
  }

  public update(dt: number) {
    // Process continuous eating/drinking hold mechanics
    if (this.isEating) {
      const held = this.inventory.getSelectedItem();
      if (!this.controls.mouseRightDown || !held || held.id !== this.eatingItemId) {
        this.isEating = false;
        this.eatingTimer = 0;
      } else {
        this.eatingTimer += dt;
        this.eatSoundTimer += dt;

        // Rapid hand bobbing towards player's mouth
        this.player.handContainer.position.y += Math.sin(this.eatingTimer * 28) * 0.008;

        if (this.eatSoundTimer >= 0.22) {
          this.eatSoundTimer = 0;
          if (this.isFoodItem(this.eatingItemId)) {
            this.sounds.playEat();
            this.spawnFoodCrumbParticles(this.eatingItemId);
          } else {
            this.sounds.playDrinkPotion();
          }
        }

        if (this.eatingTimer >= 1.2) {
          this.isEating = false;
          this.eatingTimer = 0;

          if (this.isFoodItem(this.eatingItemId)) {
            const restore = this.getFoodRestore(this.eatingItemId);
            this.player.hunger = Math.min(20, this.player.hunger + restore.hunger);
            this.player.saturation = Math.min(20, this.player.saturation + restore.hunger * 0.8);
            this.player.health = Math.min(20, this.player.health + restore.health);
            if (this.player.gameMode === 'survival') {
              this.inventory.removeFromSlot(this.inventory.getSelectedSlot(), 1);
            }
            this.sounds.playBurp();
          } else if (this.isPotionItem(this.eatingItemId)) {
            if (this.potionManager) {
              const drank = this.potionManager.drinkPotion(this.eatingItemId);
              if (drank && this.player.gameMode === 'survival') {
                this.inventory.removeFromSlot(this.inventory.getSelectedSlot(), 1);
                this.inventory.addItem(ItemId.GLASS_BOTTLE, 1);
              }
            }
          } else if (this.eatingItemId === ItemId.MILK_BUCKET) {
            this.potionManager?.clearEffects();
            this.player.hunger = Math.min(20, this.player.hunger + 1);
            this.player.health = Math.min(20, this.player.health + 1);
            if (this.player.gameMode === 'survival') {
              this.inventory.setSlot(this.inventory.getSelectedSlot(), { id: ItemId.BUCKET, count: 1 });
            }
            this.sounds.playBurp();
          }
        }
      }
    }

    // 1. Raycast from camera center (zero per-frame vector allocations)
    const rayOrigin = this.rayOriginScratch.copy(this.player.camera.position);
    const rayDir = this.rayDirScratch.set(0, 0, -1).applyQuaternion(this.player.camera.quaternion).normalize();

    const isIso = this.player.perspective === CameraPerspective.THIRD_PERSON_ISOMETRIC;
    const maxRayDist = isIso ? (this.player.isoDistance + 6.0) : 5.5;

    this.currentHit = this.world.raycast(rayOrigin, rayDir, maxRayDist, false, this.rayHitScratch);

    // In isometric mode, enforce that the targeted block is within player's reach (5.5 blocks from Steve)
    if (this.currentHit.hit && isIso) {
      const distFromPlayer = this.isoCenterScratch
        .set(this.currentHit.pos.x + 0.5, this.currentHit.pos.y + 0.5, this.currentHit.pos.z + 0.5)
        .distanceTo(this.player.position);
      if (distFromPlayer > 5.5) {
        this.currentHit = this.emptyHit;
      }
    }

    if (this.currentHit.hit) {
      this.highlightPulseTime += dt;
      this.highlightFillMat.opacity = 0.055 + Math.sin(this.highlightPulseTime * 4.2) * 0.028;
      this.highlightBox.visible = true;
      this.highlightFill.visible = true;
      const b = this.currentHit.block;
      if (b === Block.TORCH || b === Block.REDSTONE_TORCH) {
        this.highlightBox.scale.set(0.2, 0.65, 0.2);
        this.highlightBox.position.set(
          this.currentHit.pos.x + 0.5,
          this.currentHit.pos.y + 0.325,
          this.currentHit.pos.z + 0.5
        );
        this.crackMesh.scale.set(0.21, 0.66, 0.21);
      } else if (b === Block.RAIL || b === Block.LILY_PAD) {
        this.highlightBox.scale.set(1.0, 0.08, 1.0);
        this.highlightBox.position.set(
          this.currentHit.pos.x + 0.5,
          this.currentHit.pos.y + 0.04,
          this.currentHit.pos.z + 0.5
        );
        this.crackMesh.scale.set(1.01, 0.09, 1.01);
      } else {
        this.highlightBox.scale.set(1.0, 1.0, 1.0);
        this.highlightBox.position.set(
          this.currentHit.pos.x + 0.5,
          this.currentHit.pos.y + 0.5,
          this.currentHit.pos.z + 0.5
        );
        this.crackMesh.scale.set(1.0, 1.0, 1.0);
      }
      this.highlightFill.scale.copy(this.highlightBox.scale);
      this.highlightFill.position.copy(this.highlightBox.position);
    } else {
      this.highlightBox.visible = false;
      this.highlightFill.visible = false;
      this.stopMining();
    }

    // 2. Continuous Mining logic via continued press (Creative & Survival)
    if (this.controls.mouseLeftDown && this.player.gameMode === 'creative' && this.currentHit.hit) {
      this.creativeBreakTimer += dt;
      const hitPos = this.currentHit.pos;
      if (this.creativeBreakTimer >= 0.18) {
        this.creativeBreakTimer = 0;
        this.miningTarget = this.miningTargetScratch.copy(hitPos);
        this.player.triggerSwing();
        this.breakBlock(this.miningTarget, this.currentHit.block);

        const nextHit = this.world.raycast(rayOrigin, rayDir, maxRayDist, false, this.rayHitScratch);
        if (nextHit.hit) {
          this.currentHit = nextHit;
          this.highlightBox.visible = true;
          this.highlightFill.visible = true;
          this.highlightBox.position.set(nextHit.pos.x + 0.5, nextHit.pos.y + 0.5, nextHit.pos.z + 0.5);
          this.highlightFill.position.copy(this.highlightBox.position);
          this.highlightFill.scale.set(1.0, 1.0, 1.0);
        } else {
          this.highlightBox.visible = false;
          this.highlightFill.visible = false;
        }
      }
    } else if (this.controls.mouseLeftDown && this.player.gameMode === 'survival' && this.currentHit.hit) {
      const hitPos = this.currentHit.pos;
      if (!this.miningTarget || !this.miningTarget.equals(hitPos)) {
        this.miningTarget = this.miningTargetScratch.copy(hitPos);
        this.miningProgress = 0;
        this.miningSoundTimer = 0;
      }

      this.isMining = true;
      this.player.triggerSwing();

      const blockDef = BLOCK_DEFS[this.currentHit.block];
      if (blockDef && blockDef.hardness < Infinity) {
        this.miningSoundTimer += dt;
        if (this.miningSoundTimer >= 0.24) {
          this.miningSoundTimer = 0;
          this.sounds.playDig(blockDef.soundType || 'stone');
        }

        let speedMultiplier = 1.0;
        const held = this.inventory.getSelectedItem();
        const itemDef = held ? ITEM_DEFS[held.id] : undefined;

        const isStoneCategory = [
          Block.STONE, Block.COBBLESTONE, Block.COAL_ORE, Block.IRON_ORE,
          Block.GOLD_ORE, Block.DIAMOND_ORE, Block.REDSTONE_ORE, Block.BRICKS,
          Block.FURNACE, Block.SANDSTONE, Block.OBSIDIAN, Block.NETHERRACK,
          Block.NETHER_BRICKS, Block.NETHER_QUARTZ_ORE, Block.ENCHANTING_TABLE,
          Block.DEEPSLATE, Block.COPPER_ORE, Block.COPPER_BLOCK, Block.BASALT, Block.END_STONE
        ].includes(this.currentHit.block);

        const isWoodCategory = [
          Block.OAK_LOG, Block.BIRCH_LOG, Block.CHERRY_LOG, Block.SPRUCE_LOG,
          Block.OAK_PLANKS, Block.BIRCH_PLANKS, Block.CHERRY_PLANKS, Block.SPRUCE_PLANKS,
          Block.BOOKSHELF, Block.CRAFTING_TABLE, Block.CHEST, Block.BED
        ].includes(this.currentHit.block);

        const isDirtCategory = [
          Block.DIRT, Block.GRASS, Block.SAND, Block.RED_SAND, Block.GRAVEL, Block.SNOW, Block.FARMLAND
        ].includes(this.currentHit.block);

        if (isStoneCategory) {
          if (itemDef?.toolType === 'pickaxe') {
            const tier = itemDef.toolTier || 1;
            const meetsTier = (this.currentHit.block === Block.OBSIDIAN && tier >= 4) ||
              ((this.currentHit.block === Block.DIAMOND_ORE || this.currentHit.block === Block.GOLD_ORE || this.currentHit.block === Block.REDSTONE_ORE) && tier >= 3) ||
              ((this.currentHit.block === Block.IRON_ORE || this.currentHit.block === Block.COPPER_ORE) && tier >= 2) ||
              (![Block.OBSIDIAN, Block.DIAMOND_ORE, Block.GOLD_ORE, Block.REDSTONE_ORE, Block.IRON_ORE, Block.COPPER_ORE].includes(this.currentHit.block));
            speedMultiplier = meetsTier ? (itemDef.miningSpeedMultiplier || 2.0) : 1.0;
          } else {
            speedMultiplier = 0.35;
          }
        } else if (isWoodCategory) {
          if (itemDef?.toolType === 'axe') {
            speedMultiplier = itemDef.miningSpeedMultiplier || 2.0;
          } else {
            speedMultiplier = 0.6;
          }
        } else if (isDirtCategory) {
          if (itemDef?.toolType === 'shovel') {
            speedMultiplier = itemDef.miningSpeedMultiplier || 2.0;
          } else {
            speedMultiplier = 1.0;
          }
        }

        // Apply Efficiency enchantment bonus
        const efficiencyLevel = this.getEnchantmentLevel(held, 'efficiency');
        if (efficiencyLevel > 0) {
          speedMultiplier *= 1 + efficiencyLevel * 0.45;
        }

        const breakDuration = Math.max(0.04, blockDef.hardness / speedMultiplier);
        this.miningProgress += dt / breakDuration;

        this.crackMesh.visible = true;
        this.crackMesh.position.copy(this.highlightBox.position);

        const stage = Math.min(9, Math.floor(this.miningProgress * 10));
        this.atlas.crackTexture.offset.x = stage * 0.1;
        this.atlas.crackTexture.repeat.x = 0.1;

        if (this.miningProgress >= 1.0) {
          const brokenBlock = this.currentHit.block;
          this.breakBlock(hitPos, brokenBlock);

          const nextHit = this.world.raycast(rayOrigin, rayDir, maxRayDist, false, this.rayHitScratch);
          const nextDef = nextHit.hit ? BLOCK_DEFS[nextHit.block] : undefined;
          if (nextHit.hit && this.controls.mouseLeftDown && nextDef && nextDef.hardness < Infinity) {
            this.currentHit = nextHit;
            this.miningTarget = this.miningTargetScratch.copy(nextHit.pos);
            this.miningProgress = 0;
            this.miningSoundTimer = 0;
            this.isMining = true;
            this.highlightBox.visible = true;
            this.highlightFill.visible = true;
            this.highlightBox.position.set(nextHit.pos.x + 0.5, nextHit.pos.y + 0.5, nextHit.pos.z + 0.5);
            this.highlightFill.position.copy(this.highlightBox.position);
            this.highlightFill.scale.set(1.0, 1.0, 1.0);
            this.crackMesh.visible = true;
            this.crackMesh.position.copy(this.highlightBox.position);
            this.atlas.crackTexture.offset.x = 0;
            this.player.triggerSwing();
          } else {
            this.stopMining();
            if (nextHit.hit) {
              this.currentHit = nextHit;
              this.highlightBox.visible = true;
              this.highlightFill.visible = true;
              this.highlightBox.position.set(nextHit.pos.x + 0.5, nextHit.pos.y + 0.5, nextHit.pos.z + 0.5);
              this.highlightFill.position.copy(this.highlightBox.position);
              this.highlightFill.scale.set(1.0, 1.0, 1.0);
            }
          }
        }
      } else {
        this.crackMesh.visible = false;
      }
    } else {
      this.stopMining();
      this.creativeBreakTimer = 0;
      this.miningSoundTimer = 0;
    }

    // 3-5b & 7. Update passive world entities (dropped items, orbs, arrows, vehicles, redstone/TNT)
    this.updatePassiveEntities(dt);

    // 6. Nether & End portal standing teleport check
    const px = Math.floor(this.player.position.x);
    const py = Math.floor(this.player.position.y);
    const pz = Math.floor(this.player.position.z);
    const blockFeet = this.world.getBlock(px, py, pz);
    const blockBody = this.world.getBlock(px, py + 1, pz);

    if (blockFeet === Block.PORTAL || blockBody === Block.PORTAL) {
      this.portalTimer += dt;
      if (this.portalTimer > 2.0) {
        this.portalTimer = 0;
        const nextDim = this.world.currentDimension === 'overworld' ? 'nether' : 'overworld';
        this.world.switchDimension(nextDim);
        const spawn = this.world.getSafeSpawnLocation(0, 0);
        this.player.setPosition(spawn.x, spawn.y + 0.5, spawn.z);
        this.sounds.playPortalWarp();
      }
    } else {
      this.portalTimer = 0;
    }

    if (blockFeet === Block.END_PORTAL || blockBody === Block.END_PORTAL) {
      this.endPortalTimer += dt;
      if (this.endPortalTimer > 0.6) {
        this.endPortalTimer = 0;
        const nextDim = this.world.currentDimension === 'end' ? 'overworld' : 'end';
        this.world.switchDimension(nextDim);
        const spawn = this.world.getSafeSpawnLocation(0, 0);
        this.player.setPosition(spawn.x, spawn.y + 0.5, spawn.z);
        this.sounds.playPortalWarp();
      }
    } else {
      this.endPortalTimer = 0;
    }
  }

  public updatePassiveEntities(dt: number) {
    // 3. Update dropped items
    for (let i = this.itemEntities.length - 1; i >= 0; i--) {
      const entity = this.itemEntities[i];
      let pickedUp = false;
      entity.update(dt, this.world, this.player, this.sounds, (id, count, dur, maxDur, ench) => {
        const added = this.addItemStackToInventory(id, count, dur, maxDur, ench);
        if (added) pickedUp = true;
        return added;
      });
      if (pickedUp) {
        this.onNetworkItemPickup?.(entity.uid);
      }
      if (!entity.isAlive) {
        this.itemEntities.splice(i, 1);
      }
    }

    // 4. Update experience orbs
    for (let i = this.experienceOrbs.length - 1; i >= 0; i--) {
      const orb = this.experienceOrbs[i];
      orb.update(dt, this.world, this.player, this.sounds);
      if (!orb.isAlive) {
        this.experienceOrbs.splice(i, 1);
      }
    }

    // 5. Update flying projectile arrows
    for (let i = this.arrows.length - 1; i >= 0; i--) {
      const alive = this.arrows[i].update(dt, this.world, this.mobManager);
      if (!alive) {
        this.arrows.splice(i, 1);
      }
    }

    // 5b. Update Boats & Minecarts (skip mounted vehicle since Player.physicsStep updates it)
    for (let i = this.boats.length - 1; i >= 0; i--) {
      const boat = this.boats[i];
      if (!boat.isAlive) {
        this.boats.splice(i, 1);
        continue;
      }
      if (this.player.mountedVehicle !== boat) {
        boat.update(dt, this.world);
      }
    }

    for (let i = this.minecarts.length - 1; i >= 0; i--) {
      const cart = this.minecarts[i];
      if (!cart.isAlive) {
        this.minecarts.splice(i, 1);
        continue;
      }
      if (this.player.mountedVehicle !== cart) {
        cart.update(dt, this.world);
      }
    }

    // 7. Update redstone automation & TNT physics
    if (!this.externalRedstoneTick) {
      this.redstoneManager?.update(dt);
    }
  }

  // Check if an obsidian portal frame exists around clicked block and fill interior with portal blocks
  private tryIgnitePortal(pos: THREE.Vector3): boolean {
    const x = Math.floor(pos.x);
    const y = Math.floor(pos.y);
    const z = Math.floor(pos.z);

    const checkFrameX = (ox: number, oy: number, oz: number) => {
      for (let dx = 0; dx < 2; dx++) {
        for (let dy = 1; dy <= 3; dy++) {
          const b = this.world.getBlock(ox + dx, oy + dy, oz);
          if (b !== Block.AIR && b !== Block.PORTAL) return false;
        }
      }
      if (this.world.getBlock(ox, oy, oz) !== Block.OBSIDIAN || this.world.getBlock(ox + 1, oy, oz) !== Block.OBSIDIAN) return false;
      if (this.world.getBlock(ox, oy + 4, oz) !== Block.OBSIDIAN || this.world.getBlock(ox + 1, oy + 4, oz) !== Block.OBSIDIAN) return false;
      for (let dy = 1; dy <= 3; dy++) {
        if (this.world.getBlock(ox - 1, oy + dy, oz) !== Block.OBSIDIAN) return false;
        if (this.world.getBlock(ox + 2, oy + dy, oz) !== Block.OBSIDIAN) return false;
      }
      return true;
    };

    const checkFrameZ = (ox: number, oy: number, oz: number) => {
      for (let dz = 0; dz < 2; dz++) {
        for (let dy = 1; dy <= 3; dy++) {
          const b = this.world.getBlock(ox, oy + dy, oz + dz);
          if (b !== Block.AIR && b !== Block.PORTAL) return false;
        }
      }
      if (this.world.getBlock(ox, oy, oz) !== Block.OBSIDIAN || this.world.getBlock(ox, oy, oz + 1) !== Block.OBSIDIAN) return false;
      if (this.world.getBlock(ox, oy + 4, oz) !== Block.OBSIDIAN || this.world.getBlock(ox, oy + 4, oz + 1) !== Block.OBSIDIAN) return false;
      for (let dy = 1; dy <= 3; dy++) {
        if (this.world.getBlock(ox, oy + dy, oz - 1) !== Block.OBSIDIAN) return false;
        if (this.world.getBlock(ox, oy + dy, oz + 2) !== Block.OBSIDIAN) return false;
      }
      return true;
    };

    for (let testX = x - 2; testX <= x + 1; testX++) {
      for (let testY = y - 4; testY <= y; testY++) {
        if (checkFrameX(testX, testY, z)) {
          const portalEdits: { x: number; y: number; z: number; block: Block }[] = [];
          for (let dx = 0; dx < 2; dx++) {
            for (let dy = 1; dy <= 3; dy++) {
              portalEdits.push({ x: testX + dx, y: testY + dy, z, block: Block.PORTAL });
            }
          }
          this.applyWorldBatch(portalEdits);
          this.advancements?.award('into_the_nether');
          return true;
        }
      }
    }

    for (let testZ = z - 2; testZ <= z + 1; testZ++) {
      for (let testY = y - 4; testY <= y; testY++) {
        if (checkFrameZ(x, testY, testZ)) {
          const portalEdits: { x: number; y: number; z: number; block: Block }[] = [];
          for (let dz = 0; dz < 2; dz++) {
            for (let dy = 1; dy <= 3; dy++) {
              portalEdits.push({ x, y: testY + dy, z: testZ + dz, block: Block.PORTAL });
            }
          }
          this.applyWorldBatch(portalEdits);
          this.advancements?.award('into_the_nether');
          return true;
        }
      }
    }

    return false;
  }

  private stopMining() {
    this.isMining = false;
    this.miningProgress = 0;
    this.miningTarget = null;
    this.crackMesh.visible = false;
  }

  // Destroy a block at hit position
  public breakBlock(pos: THREE.Vector3, block: Block) {
    const success = this.world.setBlock(pos.x, pos.y, pos.z, Block.AIR);
    if (success) {
      if (block === Block.ENCHANTING_TABLE) {
        this.enchantingManager.unregisterTable(pos.x, pos.y, pos.z);
      }
      if (block === Block.BREWING_STAND && this.brewingManager) {
        const stand = this.brewingManager.removeStand(pos);
        if (stand) {
          const dropCenter = new THREE.Vector3(pos.x + 0.5, pos.y + 0.5, pos.z + 0.5);
          if (stand.ingredient) this.spawnDroppedItem(stand.ingredient.id, stand.ingredient.count, dropCenter);
          if (stand.fuel) this.spawnDroppedItem(stand.fuel.id, stand.fuel.count, dropCenter);
          for (const b of stand.bottles) {
            if (b) this.spawnDroppedItem(b.id, b.count, dropCenter);
          }
        }
      }
      if (block === Block.CHEST) {
        this.chestManager?.removeChest(pos);
      }
      if (this.redstoneManager?.isRedstoneComponent(block)) {
        this.redstoneManager.updateNetworkAround(pos.x, pos.y, pos.z);
      }
      const def = BLOCK_DEFS[block];
      this.sounds.playBreak(def?.soundType || 'stone');
      this.controls.triggerHaptic?.(10);
      this.spawnBlockParticles(pos, block);

      // Advancement triggers
      if (block === Block.OAK_LOG || block === Block.BIRCH_LOG || block === Block.CHERRY_LOG || block === Block.SPRUCE_LOG) {
        this.advancements?.award('getting_wood');
      } else if (block === Block.COAL_ORE || block === Block.IRON_ORE || block === Block.DIAMOND_ORE || block === Block.GOLD_ORE || block === Block.COPPER_ORE) {
        this.advancements?.award('time_to_mine');
      }

      // Check tool category and tier requirements BEFORE damaging tool so final hit still harvests
      const held = this.inventory.getSelectedItem();
      const itemDef = held ? ITEM_DEFS[held.id] : undefined;
      const fortuneLevel = this.getEnchantmentLevel(held, 'fortune');

      // Damage held tool durability if survival mode
      if (this.player.gameMode === 'survival') {
        if (held && ITEM_DEFS[held.id]?.maxDurability) {
          const unbreakingLevel = this.getEnchantmentLevel(held, 'unbreaking');
          const consumeChance = unbreakingLevel > 0 ? 1 / (unbreakingLevel + 1) : 1.0;
          if (Math.random() <= consumeChance) {
            const broke = this.inventory.damageHeldItem(1);
            if (broke) {
              this.sounds.playItemBreak();
              this.spawnToolBreakParticles();
            }
          }
        }
      }

      const isStoneCategory = [
        Block.STONE, Block.COBBLESTONE, Block.COAL_ORE, Block.IRON_ORE,
        Block.GOLD_ORE, Block.DIAMOND_ORE, Block.REDSTONE_ORE, Block.BRICKS,
        Block.FURNACE, Block.SANDSTONE, Block.OBSIDIAN, Block.NETHERRACK,
        Block.NETHER_BRICKS, Block.NETHER_QUARTZ_ORE, Block.ENCHANTING_TABLE,
        Block.DEEPSLATE, Block.COPPER_ORE, Block.COPPER_BLOCK, Block.BASALT, Block.END_STONE
      ].includes(block);

      let canHarvest = true;
      if (isStoneCategory) {
        if (itemDef?.toolType !== 'pickaxe') {
          canHarvest = false;
        } else {
          const tier = itemDef.toolTier || 1;
          if (block === Block.OBSIDIAN && tier < 4) {
            canHarvest = false;
          } else if ((block === Block.DIAMOND_ORE || block === Block.GOLD_ORE || block === Block.REDSTONE_ORE) && tier < 3) {
            canHarvest = false;
          } else if ((block === Block.IRON_ORE || block === Block.COPPER_ORE) && tier < 2) {
            canHarvest = false;
          }
        }
      }

      if (canHarvest) {
        const dropId = def.dropId !== undefined ? def.dropId : block;
        const isFortuneOre = [
          Block.COAL_ORE,
          Block.DIAMOND_ORE,
          Block.REDSTONE_ORE,
          Block.NETHER_QUARTZ_ORE
        ].includes(block);
        let dropCount = 1;
        if (fortuneLevel > 0 && (isFortuneOre || block === Block.WHEAT_CROP)) {
          dropCount += Math.floor(Math.random() * (fortuneLevel + 1));
        }

        if (dropId !== Block.AIR) {
          this.dropPosScratch.set(pos.x + 0.5, pos.y + 0.5, pos.z + 0.5);
          this.spawnDroppedItem(dropId, dropCount, this.dropPosScratch);
        }

        // Spawn experience orbs for ores only when correctly harvested
        if (block === Block.COAL_ORE) {
          this.spawnExperienceOrbs(pos, 2, 1);
        } else if (block === Block.DIAMOND_ORE) {
          this.spawnExperienceOrbs(pos, 4, 2);
        } else if (block === Block.REDSTONE_ORE) {
          this.spawnExperienceOrbs(pos, 3, 1);
        } else if (block === Block.NETHER_QUARTZ_ORE) {
          this.spawnExperienceOrbs(pos, 3, 2);
        }

        // Bonus crop & grass seed drops
        if (block === Block.WHEAT_CROP) {
          const seedCount = 1 + Math.floor(Math.random() * (2 + fortuneLevel));
          this.dropPosScratch.set(pos.x + 0.5, pos.y + 0.5, pos.z + 0.5);
          this.spawnDroppedItem(ItemId.WHEAT_SEEDS, seedCount, this.dropPosScratch);
        } else if (block === Block.GRASS && Math.random() < 0.25) {
          this.dropPosScratch.set(pos.x + 0.5, pos.y + 0.5, pos.z + 0.5);
          this.spawnDroppedItem(ItemId.WHEAT_SEEDS, 1, this.dropPosScratch);
        }

        // Trigger leaf decay when tree trunk logs are chopped
        if (block === Block.OAK_LOG || block === Block.BIRCH_LOG || block === Block.CHERRY_LOG || block === Block.SPRUCE_LOG) {
          this.triggerNearbyLeafDecay(pos);
        }
      }
    }
  }

  // Authentic leaf decay mechanics using bounded multi-source Int32Array BFS (zero per-break heap allocations)
  public triggerNearbyLeafDecay(pos: THREE.Vector3) {
    const px = Math.floor(pos.x);
    const py = Math.floor(pos.y);
    const pz = Math.floor(pos.z);

    const W = BlockInteraction.LEAF_BFS_W; // 15 (px - 7 .. px + 7)
    const H = BlockInteraction.LEAF_BFS_H; // 13 (py - 5 .. py + 7)
    const D = BlockInteraction.LEAF_BFS_D; // 15 (pz - 7 .. pz + 7)
    const SLICE = W * D;

    const baseX = px - 7;
    const baseY = py - 5;
    const baseZ = pz - 7;

    const isLeaf = (b: number): boolean =>
      b === Block.OAK_LEAVES || b === Block.BIRCH_LEAVES || b === Block.CHERRY_LEAVES || b === Block.SPRUCE_LEAVES;
    const isLog = (b: number): boolean =>
      b === Block.OAK_LOG || b === Block.BIRCH_LOG || b === Block.CHERRY_LOG || b === Block.SPRUCE_LOG;

    const blocks = this.leafBlocksScratch;
    const dists = this.leafDistScratch;
    const queue = this.leafQueueScratch;
    dists.fill(-1);

    let hasCandidateLeaf = false;
    let tail = 0;

    for (let iy = 0; iy < H; iy++) {
      const wy = baseY + iy;
      const inY = iy >= 3 && iy <= 9;
      const inWorldY = wy >= 0 && wy < TerrainGenerator.CHUNK_HEIGHT;
      const yOffset = iy * SLICE;
      for (let iz = 0; iz < D; iz++) {
        const wz = baseZ + iz;
        const inYZ = inY && iz >= 3 && iz <= 11;
        const rowOffset = yOffset + iz * W;
        for (let ix = 0; ix < W; ix++) {
          const idx = rowOffset + ix;
          const b = inWorldY ? this.world.getBlock(baseX + ix, wy, wz) : Block.AIR;
          blocks[idx] = b;
          if (inYZ && ix >= 3 && ix <= 11 && isLeaf(b)) {
            hasCandidateLeaf = true;
          } else if (isLog(b)) {
            dists[idx] = 0;
            queue[tail++] = idx;
          }
        }
      }
    }

    if (!hasCandidateLeaf) return;

    // Seed distance propagation up to 5 orthogonal leaf steps from connected logs
    let head = 0;
    while (head < tail) {
      const idx = queue[head++];
      const d = dists[idx];
      if (d >= 5) continue;
      const nextD = d + 1;

      const ix = idx % W;
      const rem = (idx / W) | 0;
      const iz = rem % D;
      const iy = (rem / D) | 0;

      if (ix > 0) {
        const nIdx = idx - 1;
        if (dists[nIdx] === -1 && isLeaf(blocks[nIdx])) {
          dists[nIdx] = nextD;
          queue[tail++] = nIdx;
        }
      }
      if (ix + 1 < W) {
        const nIdx = idx + 1;
        if (dists[nIdx] === -1 && isLeaf(blocks[nIdx])) {
          dists[nIdx] = nextD;
          queue[tail++] = nIdx;
        }
      }
      if (iz > 0) {
        const nIdx = idx - W;
        if (dists[nIdx] === -1 && isLeaf(blocks[nIdx])) {
          dists[nIdx] = nextD;
          queue[tail++] = nIdx;
        }
      }
      if (iz + 1 < D) {
        const nIdx = idx + W;
        if (dists[nIdx] === -1 && isLeaf(blocks[nIdx])) {
          dists[nIdx] = nextD;
          queue[tail++] = nIdx;
        }
      }
      if (iy > 0) {
        const nIdx = idx - SLICE;
        if (dists[nIdx] === -1 && isLeaf(blocks[nIdx])) {
          dists[nIdx] = nextD;
          queue[tail++] = nIdx;
        }
      }
      if (iy + 1 < H) {
        const nIdx = idx + SLICE;
        if (dists[nIdx] === -1 && isLeaf(blocks[nIdx])) {
          dists[nIdx] = nextD;
          queue[tail++] = nIdx;
        }
      }
    }

    // Collect all unsupported candidate leaves and remove them in a single coalesced batch
    const decayEdits: { x: number; y: number; z: number; block: Block }[] = [];
    const decayedLeaves: { x: number; y: number; z: number; b: Block }[] = [];
    for (let iy = 3; iy <= 9; iy++) {
      const wy = baseY + iy;
      if (wy < 0 || wy >= TerrainGenerator.CHUNK_HEIGHT) continue;
      const yOffset = iy * SLICE;
      for (let iz = 3; iz <= 11; iz++) {
        const wz = baseZ + iz;
        const rowOffset = yOffset + iz * W;
        for (let ix = 3; ix <= 11; ix++) {
          const idx = rowOffset + ix;
          const b = blocks[idx];
          if (isLeaf(b) && dists[idx] === -1) {
            const lx = baseX + ix;
            decayEdits.push({ x: lx, y: wy, z: wz, block: Block.AIR });
            decayedLeaves.push({ x: lx, y: wy, z: wz, b });
          }
        }
      }
    }
    if (decayEdits.length > 0) {
      this.applyWorldBatch(decayEdits);
      for (let i = 0; i < decayedLeaves.length; i++) {
        const d = decayedLeaves[i];
        this.spawnBlockParticles(this.dropPosScratch.set(d.x, d.y, d.z), d.b);
        if (Math.random() < 0.15) {
          const dropId = Math.random() < 0.4 ? ItemId.APPLE : ItemId.STICK;
          this.spawnDroppedItem(dropId, 1, this.dropPosScratch.set(d.x + 0.5, d.y + 0.5, d.z + 0.5));
        }
      }
    }
  }

  private applyWorldBatch(edits: { x: number; y: number; z: number; block: Block }[]) {
    if (edits.length === 0) return;
    if (typeof this.world.setBlocksBatch === 'function') {
      this.world.setBlocksBatch(edits);
    } else {
      for (let i = 0; i < edits.length; i++) {
        const e = edits[i];
        this.world.setBlock(e.x, e.y, e.z, e.block);
      }
    }
  }

  // Spawn experience orbs in the world
  public spawnExperienceOrbs(pos: THREE.Vector3, count: number = 1, valuePerOrb: number = 1) {
    for (let i = 0; i < count; i++) {
      const dropPos = new THREE.Vector3(
        pos.x + 0.5 + (Math.random() - 0.5) * 0.4,
        pos.y + 0.5 + Math.random() * 0.3,
        pos.z + 0.5 + (Math.random() - 0.5) * 0.4
      );
      const orb = new ExperienceOrb(this.scene, dropPos, valuePerOrb);
      this.experienceOrbs.push(orb);
    }
  }

  // Burst particles when a tool breaks in hand (GPU-instanced via ParticleEmitterSystem)
  private spawnToolBreakParticles() {
    const handPos = this.player.camera.position.clone().add(
      new THREE.Vector3(0.25, -0.25, -0.4).applyQuaternion(this.player.camera.quaternion)
    );
    this.particleEmitter?.spawnBlockBreakParticles(
      handPos.clone().addScalar(-0.5),
      [0x886644, 0x6e4e2a, 0xa88255],
      14
    );
  }

  // Crumb particles when eating food (GPU-instanced via ParticleEmitterSystem)
  private spawnFoodCrumbParticles(itemId: number) {
    let col = 0xc4823f;
    if (itemId === ItemId.APPLE) col = 0xdc143c;
    else if (itemId === ItemId.RAW_BEEF || itemId === ItemId.PORKCHOP) col = 0xb23b3b;
    else if (itemId === ItemId.COOKED_BEEF) col = 0x6e3822;

    const handPos = this.player.camera.position.clone().add(
      new THREE.Vector3(0.18, -0.22, -0.45).applyQuaternion(this.player.camera.quaternion)
    );
    this.particleEmitter?.spawnDust(handPos, 4, col);
  }

  // Helper to get authentic colors for block break particles
  private getBlockParticleColors(block: Block): number[] {
    switch (block) {
      case Block.GRASS: return [0x5c8e32, 0x866043, 0x4c7828, 0x71ab3e];
      case Block.DIRT: return [0x866043, 0x6b4d36, 0x9c724f];
      case Block.STONE: return [0x757575, 0x8a8a8a, 0x616161];
      case Block.COBBLESTONE: return [0x666666, 0x888888, 0x4f4f4f];
      case Block.OAK_LOG: return [0x6b5335, 0x4d3b25, 0xb89758];
      case Block.OAK_PLANKS: return [0xbc9862, 0x9e7c47, 0xcaa670];
      case Block.OAK_LEAVES: return [0x3c7324, 0x4a8c2c, 0x2e591b];
      case Block.SAND: return [0xdcd39e, 0xc8be88, 0xe8dfaf];
      case Block.GRAVEL: return [0x888082, 0x746d6f, 0x9c9496];
      case Block.GLASS: return [0xd6eaff, 0xffffff, 0xb8dcff];
      case Block.COAL_ORE: return [0x757575, 0x222222, 0x111111];
      case Block.IRON_ORE: return [0x757575, 0xd8af93, 0xbf957a];
      case Block.GOLD_ORE: return [0x757575, 0xfcee4b, 0xd6c72b];
      case Block.DIAMOND_ORE: return [0x757575, 0x4dedf4, 0x2bc4cb];
      case Block.REDSTONE_ORE: return [0x757575, 0xee2222, 0xaa1111];
      case Block.TNT: return [0xdb2c16, 0xffffff, 0x222222];
      case Block.BRICKS: return [0x9b3b2b, 0xd0d0d0, 0x802b1c];
      case Block.BOOKSHELF: return [0x9e7c47, 0xa64b2a, 0x3d6b8c];
      case Block.TORCH: return [0x866043, 0xffaa00, 0xff5500];
      case Block.SNOW: return [0xffffff, 0xe8f0f8, 0xd0e0f0];
      case Block.CACTUS: return [0x4d7a27, 0x395b1c, 0x5e9430];
      case Block.OBSIDIAN: return [0x140f1d, 0x392150, 0x643888];
      case Block.NETHERRACK: return [0x651c1c, 0x852222, 0x420f0f];
      case Block.SOUL_SAND: return [0x4a382e, 0x5c463a, 0x35271f];
      case Block.GLOWSTONE: return [0xcb982e, 0xfce475, 0xe8ba46];
      case Block.NETHER_BRICKS: return [0x2b141a, 0x3c1d25, 0x17090d];
      case Block.NETHER_QUARTZ_ORE: return [0x651c1c, 0xedeae0, 0xffffff];
      case Block.ENCHANTING_TABLE: return [0x140f1d, 0x941818, 0x4dedf4];
      case Block.CHERRY_LEAVES: return [0xf7a8c8, 0xffc6df, 0xeb78a8];
      case Block.DEEPSLATE: return [0x44464b, 0x2c2e33, 0x555862];
      case Block.END_STONE: return [0xe2e4a7, 0xcacda0, 0xf0f2c4];
      default: return [0x777777, 0x888888, 0x666666];
    }
  }

  public spawnBlockParticles(pos: THREE.Vector3, block: Block) {
    const colors = this.getBlockParticleColors(block);
    this.particleEmitter?.spawnBlockBreakParticles(pos, colors, 20);
  }

  // Critical hit sparkle particles (Golden Stars)
  public spawnCritParticles(targetPos: THREE.Vector3) {
    this.particleEmitter?.spawnCritStars(targetPos, 14);
  }

  // Water splash droplet and bubble particles
  public spawnWaterSplashParticles(pos: THREE.Vector3, count: number = 10) {
    this.splashSystem?.spawnSplash(pos, count);
    this.particleEmitter?.spawnWaterSplash(pos, count);
  }

  // Steam billowing particles when water and lava collide
  public spawnSteamParticles(pos: THREE.Vector3, count: number = 8) {
    this.particleEmitter?.spawnDust(pos, count, 0xeeeeee);
  }
}
