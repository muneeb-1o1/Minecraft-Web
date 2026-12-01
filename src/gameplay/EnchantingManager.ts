import * as THREE from 'three';
import { ItemId, ITEM_DEFS, Block, EnchantmentType } from '../world/BlockTypes';
import { Player } from '../player/Player';
import { SoundManager } from '../audio/SoundManager';
import { Inventory, ItemStack } from './Inventory';
import { World } from '../world/World';

export interface EnchantOption {
  tier: number;
  type: EnchantmentType;
  level: number;
  levelCost: number;
  lapisCost: number;
  label: string;
  name: string;
  description: string;
}

export type EnchantmentOption = EnchantOption;

interface TableBook {
  group: THREE.Group;
  leftCover: THREE.Group;
  rightCover: THREE.Group;
  flippingPage: THREE.Mesh;
  tablePos: THREE.Vector3;
  currentYaw: number;
  openAngle: number;
  flipTime: number;
  glyphTimer: number;
}

interface PooledGlyph {
  mesh: THREE.Mesh;
  active: boolean;
  mode: 'ambient' | 'burst';
  age: number;
  maxAge: number;
  targetX: number;
  targetZ: number;
  vx: number;
  vy: number;
  vz: number;
}

const GLYPH_COLORS = [0x9b59b6, 0x3498db, 0x1abc9c, 0xe74c3c, 0xf1c40f] as const;

export class EnchantingManager {
  private player: Player;
  private inventory: Inventory;
  private sounds: SoundManager;
  private scene: THREE.Scene;
  private particleGroup: THREE.Group;

  // Active 3D hovering books on enchanting tables
  private books: Map<string, TableBook> = new Map();
  private scanTimer: number = 0;
  private bookMaterials: THREE.Material[] = [];

  // Shared glyph particle pool (zero per-glyph rAF / geometry / material allocation)
  private glyphGeometry: THREE.BoxGeometry;
  private glyphMaterials: THREE.MeshBasicMaterial[] = [];
  private glyphPool: PooledGlyph[] = [];
  private static readonly MAX_GLYPH_POOL = 48;

  constructor(player: Player, inventory: Inventory, sounds: SoundManager, scene: THREE.Scene) {
    this.player = player;
    this.inventory = inventory;
    this.sounds = sounds;
    this.scene = scene;
    this.particleGroup = new THREE.Group();
    scene.add(this.particleGroup);

    this.glyphGeometry = new THREE.BoxGeometry(0.045, 0.045, 0.045);
    for (let i = 0; i < GLYPH_COLORS.length; i++) {
      this.glyphMaterials.push(new THREE.MeshBasicMaterial({ color: GLYPH_COLORS[i] }));
    }
    for (let i = 0; i < EnchantingManager.MAX_GLYPH_POOL; i++) {
      const mesh = new THREE.Mesh(this.glyphGeometry, this.glyphMaterials[i % this.glyphMaterials.length]);
      mesh.visible = false;
      mesh.frustumCulled = false;
      this.particleGroup.add(mesh);
      this.glyphPool.push({
        mesh,
        active: false,
        mode: 'ambient',
        age: 0,
        maxAge: 0.85,
        targetX: 0,
        targetZ: 0,
        vx: 0,
        vy: 0,
        vz: 0,
      });
    }
  }

  // --- 3D INTERACTIVE ENCHANTING BOOK ON TABLE ---

  public registerTable(x: number, y: number, z: number) {
    const key = `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
    if (this.books.has(key)) return;

    const book = this.createTableBook(new THREE.Vector3(Math.floor(x), Math.floor(y), Math.floor(z)));
    this.books.set(key, book);
    this.scene.add(book.group);
  }

  public unregisterTable(x: number, y: number, z: number) {
    const key = `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
    const book = this.books.get(key);
    if (book) {
      this.scene.remove(book.group);
      this.books.delete(key);
    }
  }

  private createTableBook(tablePos: THREE.Vector3): TableBook {
    const group = new THREE.Group();
    group.position.set(tablePos.x + 0.5, tablePos.y + 0.96, tablePos.z + 0.5);

    // Authentic materials
    const coverMat = new THREE.MeshLambertMaterial({ color: 0x8b1e1e }); // Rich crimson/brown leather
    const pageMat = new THREE.MeshLambertMaterial({ color: 0xfbf7ed }); // Antique parchment
    const goldMat = new THREE.MeshLambertMaterial({ color: 0xf1c40f }); // Gold cornerpieces
    const spineMat = new THREE.MeshLambertMaterial({ color: 0x5c1111 });
    this.bookMaterials.push(coverMat, pageMat, goldMat, spineMat);

    // Spine
    const spineGeo = new THREE.BoxGeometry(0.04, 0.04, 0.32);
    const spine = new THREE.Mesh(spineGeo, spineMat);
    group.add(spine);

    // Left Cover & Page wing (hinged at spine)
    const leftCover = new THREE.Group();
    leftCover.position.set(-0.02, 0, 0);
    const lCoverMesh = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.025, 0.32), coverMat);
    lCoverMesh.position.set(-0.1, 0, 0);
    const lPagesMesh = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.035, 0.29), pageMat);
    lPagesMesh.position.set(-0.09, 0.025, 0);
    const lGold = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.028, 0.04), goldMat);
    lGold.position.set(-0.18, 0.005, 0.14);
    leftCover.add(lCoverMesh, lPagesMesh, lGold);
    group.add(leftCover);

    // Right Cover & Page wing (hinged at spine)
    const rightCover = new THREE.Group();
    rightCover.position.set(0.02, 0, 0);
    const rCoverMesh = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.025, 0.32), coverMat);
    rCoverMesh.position.set(0.1, 0, 0);
    const rPagesMesh = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.035, 0.29), pageMat);
    rPagesMesh.position.set(0.09, 0.025, 0);
    const rGold = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.028, 0.04), goldMat);
    rGold.position.set(0.18, 0.005, 0.14);
    rightCover.add(rCoverMesh, rPagesMesh, rGold);
    group.add(rightCover);

    // Dynamic fluttering middle page
    const flipGeo = new THREE.BoxGeometry(0.17, 0.008, 0.28);
    const flippingPage = new THREE.Mesh(flipGeo, pageMat);
    flippingPage.position.set(0, 0.03, 0);
    group.add(flippingPage);

    return {
      group,
      leftCover,
      rightCover,
      flippingPage,
      tablePos,
      currentYaw: Math.random() * Math.PI * 2,
      openAngle: 0,
      flipTime: Math.random() * 10,
      glyphTimer: 0
    };
  }

  public update(dt: number, playerPos: THREE.Vector3, world: World) {
    const clampedDt = Math.min(dt, 0.05);
    const time = performance.now() * 0.001;

    // 1. Periodic scan for nearby placed Enchanting Tables
    this.scanTimer -= clampedDt;
    if (this.scanTimer <= 0) {
      this.scanTimer = 2.5;
      this.scanNearbyTables(playerPos, world);
    }

    // 2. Animate all active books
    for (const [key, book] of this.books.entries()) {
      const currentBlock = world.getBlock(book.tablePos.x, book.tablePos.y, book.tablePos.z);
      if (currentBlock !== Block.ENCHANTING_TABLE) {
        this.scene.remove(book.group);
        this.books.delete(key);
        continue;
      }

      const dist = book.group.position.distanceTo(playerPos);
      const isPlayerNear = dist < 5.2;

      book.group.position.y = book.tablePos.y + 0.96 + Math.sin(time * 2.2 + book.tablePos.x) * 0.035;

      if (isPlayerNear) {
        book.openAngle = THREE.MathUtils.lerp(book.openAngle, 0.72, clampedDt * 5.0);

        const dx = playerPos.x - book.group.position.x;
        const dz = playerPos.z - book.group.position.z;
        const targetYaw = Math.atan2(dx, dz) + Math.PI / 2;
        book.currentYaw = THREE.MathUtils.lerp(book.currentYaw, targetYaw, clampedDt * 4.0);

        book.flipTime += clampedDt * 3.8;
        book.flippingPage.rotation.z = Math.sin(book.flipTime) * 0.45;

        book.glyphTimer += clampedDt;
        if (book.glyphTimer >= 0.45) {
          book.glyphTimer = 0;
          this.spawnSingleGlyph(book.tablePos);
        }
      } else {
        book.openAngle = THREE.MathUtils.lerp(book.openAngle, 0.0, clampedDt * 3.0);
        book.currentYaw += clampedDt * 0.45;
        book.flippingPage.rotation.z = 0;
      }

      book.group.rotation.y = book.currentYaw;
      book.leftCover.rotation.z = book.openAngle;
      book.rightCover.rotation.z = -book.openAngle;
    }

    // 3. Step pooled arcane glyph particles synchronously (no per-glyph rAF / GPU dispose spikes)
    const pullFactor = 1.0 - Math.exp(-2.45 * clampedDt);
    for (let i = 0; i < this.glyphPool.length; i++) {
      const glyph = this.glyphPool[i];
      if (!glyph.active) continue;

      glyph.age += clampedDt;
      if (glyph.age >= glyph.maxAge) {
        glyph.active = false;
        glyph.mesh.visible = false;
        continue;
      }

      const mesh = glyph.mesh;
      if (glyph.mode === 'ambient') {
        mesh.position.y += glyph.vy * clampedDt;
        mesh.position.x += (glyph.targetX - mesh.position.x) * pullFactor;
        mesh.position.z += (glyph.targetZ - mesh.position.z) * pullFactor;
        mesh.rotation.x += 4.8 * clampedDt;
        mesh.rotation.y += 4.8 * clampedDt;
      } else {
        mesh.position.x += glyph.vx * clampedDt;
        mesh.position.y += glyph.vy * clampedDt;
        mesh.position.z += glyph.vz * clampedDt;
        mesh.rotation.x += 6.0 * clampedDt;
        mesh.rotation.y += 6.0 * clampedDt;
      }
    }
  }

  private acquireGlyph(): PooledGlyph | null {
    for (let i = 0; i < this.glyphPool.length; i++) {
      if (!this.glyphPool[i].active) return this.glyphPool[i];
    }
    return null;
  }

  private scanNearbyTables(playerPos: THREE.Vector3, world: World) {
    const px = Math.floor(playerPos.x);
    const py = Math.floor(playerPos.y);
    const pz = Math.floor(playerPos.z);
    const radius = 5;

    for (let x = px - radius; x <= px + radius; x += 2) {
      for (let z = pz - radius; z <= pz + radius; z += 2) {
        for (let y = Math.max(1, py - 2); y <= Math.min(60, py + 2); y++) {
          if (world.getBlock(x, y, z) === Block.ENCHANTING_TABLE) {
            this.registerTable(x, y, z);
          }
        }
      }
    }
  }

  private spawnSingleGlyph(pos: THREE.Vector3) {
    const glyph = this.acquireGlyph();
    if (!glyph) return;

    const angle = Math.random() * Math.PI * 2;
    const r = 0.5 + Math.random() * 0.4;
    glyph.active = true;
    glyph.mode = 'ambient';
    glyph.age = 0;
    glyph.maxAge = 0.85;
    glyph.targetX = pos.x + 0.5;
    glyph.targetZ = pos.z + 0.5;
    glyph.vx = 0;
    glyph.vy = 1.08;
    glyph.vz = 0;

    glyph.mesh.material = this.glyphMaterials[Math.floor(Math.random() * this.glyphMaterials.length)];
    glyph.mesh.scale.setScalar(0.89);
    glyph.mesh.position.set(
      pos.x + 0.5 + Math.sin(angle) * r,
      pos.y + 0.3 + Math.random() * 0.4,
      pos.z + 0.5 + Math.cos(angle) * r
    );
    glyph.mesh.rotation.set(0, 0, 0);
    glyph.mesh.visible = true;
  }

  // --- ENCHANTING LOGIC & OPTIONS ---

  /**
   * Scans the 5x2x5 ring at distance 2 around an Enchanting Table for Block.BOOKSHELF (max 15).
   */
  public countBookshelves(tablePos: THREE.Vector3, world: World): number {
    const tx = Math.floor(tablePos.x);
    const ty = Math.floor(tablePos.y);
    const tz = Math.floor(tablePos.z);

    let count = 0;
    for (let dy = 0; dy <= 1; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        for (let dz = -2; dz <= 2; dz++) {
          if (Math.abs(dx) !== 2 && Math.abs(dz) !== 2) continue;
          if (world.getBlock(tx + dx, ty + dy, tz + dz) === Block.BOOKSHELF) {
            count++;
            if (count >= 15) return 15;
          }
        }
      }
    }
    return count;
  }

  private formatRoman(level: number): string {
    if (level === 1) return 'I';
    if (level === 2) return 'II';
    if (level === 3) return 'III';
    if (level === 4) return 'IV';
    return 'V';
  }

  public getOptionsForItem(
    stack: ItemStack | null,
    tablePos?: THREE.Vector3,
    world?: World
  ): EnchantOption[] {
    if (!stack) return [];
    const def = ITEM_DEFS[stack.id];
    if (!def) return [];

    const bookshelves = tablePos && world ? this.countBookshelves(tablePos, world) : 0;
    const bonusTier3Level = bookshelves >= 12 ? 3 : bookshelves >= 5 ? 2 : 1;
    const tier1Cost = 1;
    const tier2Cost = Math.max(2, Math.round(2 + (bookshelves / 15) * 6));
    const tier3Cost = Math.max(3, Math.round(3 + (bookshelves / 15) * 27));

    if (def.toolType === 'sword') {
      const fireLevel = bonusTier3Level >= 2 ? 2 : 1;
      return [
        {
          tier: 1,
          type: 'sharpness',
          level: 1,
          levelCost: tier1Cost,
          lapisCost: 1,
          label: `Sharpness ${this.formatRoman(1)}`,
          name: `Sharpness ${this.formatRoman(1)}`,
          description: '+1.5 Attack Damage'
        },
        {
          tier: 2,
          type: 'sharpness',
          level: 2,
          levelCost: tier2Cost,
          lapisCost: 2,
          label: `Sharpness ${this.formatRoman(2)}`,
          name: `Sharpness ${this.formatRoman(2)}`,
          description: '+3.0 Attack Damage'
        },
        {
          tier: 3,
          type: 'fire_aspect',
          level: fireLevel,
          levelCost: tier3Cost,
          lapisCost: 3,
          label: `Fire Aspect ${this.formatRoman(fireLevel)}`,
          name: `Fire Aspect ${this.formatRoman(fireLevel)}`,
          description: 'Ignites targets on hit'
        }
      ];
    }

    if (def.toolType === 'pickaxe' || def.toolType === 'axe' || def.toolType === 'shovel' || def.toolType === 'hoe') {
      const unbLevel = bookshelves >= 8 ? 2 : 1;
      const effHigh = Math.min(3, Math.max(2, bonusTier3Level));
      const tier3IsFortune = def.toolType === 'pickaxe' && bookshelves >= 10;
      const fortuneLevel = Math.min(3, bonusTier3Level);
      return [
        {
          tier: 1,
          type: 'efficiency',
          level: 1,
          levelCost: tier1Cost,
          lapisCost: 1,
          label: `Efficiency ${this.formatRoman(1)}`,
          name: `Efficiency ${this.formatRoman(1)}`,
          description: '+30% Mining Speed'
        },
        {
          tier: 2,
          type: 'unbreaking',
          level: unbLevel,
          levelCost: tier2Cost,
          lapisCost: 2,
          label: `Unbreaking ${this.formatRoman(unbLevel)}`,
          name: `Unbreaking ${this.formatRoman(unbLevel)}`,
          description: 'Extends tool durability'
        },
        {
          tier: 3,
          type: tier3IsFortune ? 'fortune' : 'efficiency',
          level: tier3IsFortune ? fortuneLevel : effHigh,
          levelCost: tier3Cost,
          lapisCost: 3,
          label: tier3IsFortune
            ? `Fortune ${this.formatRoman(fortuneLevel)}`
            : `Efficiency ${this.formatRoman(effHigh)}`,
          name: tier3IsFortune
            ? `Fortune ${this.formatRoman(fortuneLevel)}`
            : `Efficiency ${this.formatRoman(effHigh)}`,
          description: tier3IsFortune ? 'Increases ore drops' : '+90% Mining Speed'
        }
      ];
    }

    if (stack.id === ItemId.BOW) {
      const unbLevel = bookshelves >= 8 ? 2 : 1;
      const pwrHigh = Math.min(3, Math.max(2, bonusTier3Level));
      return [
        {
          tier: 1,
          type: 'power',
          level: 1,
          levelCost: tier1Cost,
          lapisCost: 1,
          label: `Power ${this.formatRoman(1)}`,
          name: `Power ${this.formatRoman(1)}`,
          description: '+25% Arrow Damage'
        },
        {
          tier: 2,
          type: 'unbreaking',
          level: unbLevel,
          levelCost: tier2Cost,
          lapisCost: 2,
          label: `Unbreaking ${this.formatRoman(unbLevel)}`,
          name: `Unbreaking ${this.formatRoman(unbLevel)}`,
          description: 'Extends bow durability'
        },
        {
          tier: 3,
          type: 'power',
          level: pwrHigh,
          levelCost: tier3Cost,
          lapisCost: 3,
          label: `Power ${this.formatRoman(pwrHigh)}`,
          name: `Power ${this.formatRoman(pwrHigh)}`,
          description: '+75% Arrow Damage'
        }
      ];
    }

    if (def.armorSlot) {
      const unbLevel = bookshelves >= 8 ? 2 : 1;
      const protHigh = Math.min(3, Math.max(2, bonusTier3Level));
      return [
        {
          tier: 1,
          type: 'protection',
          level: 1,
          levelCost: tier1Cost,
          lapisCost: 1,
          label: `Protection ${this.formatRoman(1)}`,
          name: `Protection ${this.formatRoman(1)}`,
          description: '+4% Damage Reduction'
        },
        {
          tier: 2,
          type: 'unbreaking',
          level: unbLevel,
          levelCost: tier2Cost,
          lapisCost: 2,
          label: `Unbreaking ${this.formatRoman(unbLevel)}`,
          name: `Unbreaking ${this.formatRoman(unbLevel)}`,
          description: 'Extends armor durability'
        },
        {
          tier: 3,
          type: 'protection',
          level: protHigh,
          levelCost: tier3Cost,
          lapisCost: 3,
          label: `Protection ${this.formatRoman(protHigh)}`,
          name: `Protection ${this.formatRoman(protHigh)}`,
          description: `+${protHigh * 4}% Damage Reduction`
        }
      ];
    }

    return [];
  }

  public applyEnchantmentToStack(
    stack: ItemStack,
    option: EnchantOption,
    player: Player,
    lapisSlot?: ItemStack | null
  ): boolean {
    if (!stack || !option) return false;

    const isSurvival = player.gameMode === 'survival';
    if (isSurvival) {
      if (player.level < option.levelCost) {
        player.showToast?.(`Requires Level ${option.levelCost} XP! (You have Level ${player.level})`);
        this.sounds?.playClick();
        return false;
      }

      if (lapisSlot !== undefined) {
        if (!lapisSlot || lapisSlot.id !== ItemId.LAPIS_LAZULI || lapisSlot.count < option.lapisCost) {
          player.showToast?.(`Requires ${option.lapisCost} Lapis Lazuli!`);
          this.sounds?.playClick();
          return false;
        }
      }
    }

    if (isSurvival) {
      player.level = Math.max(0, player.level - option.levelCost);
      if (lapisSlot && lapisSlot.id === ItemId.LAPIS_LAZULI) {
        lapisSlot.count = Math.max(0, lapisSlot.count - option.lapisCost);
      }
    }

    if (!Array.isArray(stack.enchantments)) {
      stack.enchantments = [];
    }

    const existing = stack.enchantments.find((e) => e.type === option.type);
    if (existing) {
      existing.level = Math.max(existing.level, option.level);
    } else {
      stack.enchantments.push({ type: option.type, level: option.level });
    }

    this.sounds?.playLevelUp();
    player.showToast?.(`Enchanted with ${option.label}!`);
    this.inventory?.onChange?.();
    return true;
  }

  // Legacy wrapper for backwards compatibility (never mutates ITEM_DEFS!)
  public getOptionsForHeldItem(): EnchantmentOption[] | null {
    const held = this.inventory.getSelectedItem();
    const opts = this.getOptionsForItem(held);
    return opts.length > 0 ? opts : null;
  }

  // Legacy wrapper (never mutates ITEM_DEFS!)
  public applyEnchantment(tierIndex: number = 0, tablePos?: THREE.Vector3): boolean {
    const held = this.inventory.getSelectedItem();
    const options = this.getOptionsForItem(held, tablePos, this.player?.world);
    if (!held || options.length === 0) {
      this.player.showToast('Hold a Tool, Weapon, or Armor to Enchant!');
      return false;
    }

    const chosen = options[Math.max(0, Math.min(tierIndex, options.length - 1))];
    const ok = this.applyEnchantmentToStack(held, chosen, this.player);
    if (ok && tablePos) {
      this.spawnEnchantingParticles(tablePos);
    }
    return ok;
  }

  // Arcane glowing glyph particles floating around enchanting table on enchant
  public spawnEnchantingParticles(pos: THREE.Vector3) {
    for (let i = 0; i < 24; i++) {
      const glyph = this.acquireGlyph();
      if (!glyph) break;

      glyph.active = true;
      glyph.mode = 'burst';
      glyph.age = 0;
      glyph.maxAge = 0.8;
      glyph.vx = (Math.random() - 0.5) * 1.5;
      glyph.vy = 1.0 + Math.random() * 1.5;
      glyph.vz = (Math.random() - 0.5) * 1.5;

      glyph.mesh.material = this.glyphMaterials[Math.floor(Math.random() * this.glyphMaterials.length)];
      glyph.mesh.scale.setScalar(1.11);
      glyph.mesh.position.set(
        pos.x + 0.5 + (Math.random() - 0.5) * 1.2,
        pos.y + 0.8 + Math.random() * 0.5,
        pos.z + 0.5 + (Math.random() - 0.5) * 1.2
      );
      glyph.mesh.rotation.set(0, 0, 0);
      glyph.mesh.visible = true;
    }
  }

  public dispose() {
    for (const book of this.books.values()) {
      this.scene.remove(book.group);
    }
    this.books.clear();
    for (const mat of this.bookMaterials) {
      mat.dispose();
    }
    this.bookMaterials = [];
    this.glyphPool = [];
    this.glyphGeometry.dispose();
    for (const mat of this.glyphMaterials) {
      mat.dispose();
    }
    this.glyphMaterials = [];
    this.scene.remove(this.particleGroup);
  }
}
