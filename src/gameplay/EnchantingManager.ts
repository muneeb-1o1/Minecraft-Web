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

  constructor(player: Player, inventory: Inventory, sounds: SoundManager, scene: THREE.Scene) {
    this.player = player;
    this.inventory = inventory;
    this.sounds = sounds;
    this.scene = scene;
    this.particleGroup = new THREE.Group();
    scene.add(this.particleGroup);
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
    const time = performance.now() * 0.001;

    // 1. Periodic scan for nearby placed Enchanting Tables
    this.scanTimer -= dt;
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
        book.openAngle = THREE.MathUtils.lerp(book.openAngle, 0.72, dt * 5.0);

        const dx = playerPos.x - book.group.position.x;
        const dz = playerPos.z - book.group.position.z;
        const targetYaw = Math.atan2(dx, dz) + Math.PI / 2;
        book.currentYaw = THREE.MathUtils.lerp(book.currentYaw, targetYaw, dt * 4.0);

        book.flipTime += dt * 3.8;
        book.flippingPage.rotation.z = Math.sin(book.flipTime) * 0.45;

        book.glyphTimer += dt;
        if (book.glyphTimer >= 0.45) {
          book.glyphTimer = 0;
          this.spawnSingleGlyph(book.tablePos);
        }
      } else {
        book.openAngle = THREE.MathUtils.lerp(book.openAngle, 0.0, dt * 3.0);
        book.currentYaw += dt * 0.45;
        book.flippingPage.rotation.z = 0;
      }

      book.group.rotation.y = book.currentYaw;
      book.leftCover.rotation.z = book.openAngle;
      book.rightCover.rotation.z = -book.openAngle;
    }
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
    const colors = [0x9b59b6, 0x3498db, 0x1abc9c, 0xe74c3c, 0xf1c40f];
    const col = colors[Math.floor(Math.random() * colors.length)];
    const pGeo = new THREE.BoxGeometry(0.04, 0.04, 0.04);
    const pMat = new THREE.MeshBasicMaterial({ color: col });
    const pMesh = new THREE.Mesh(pGeo, pMat);

    const angle = Math.random() * Math.PI * 2;
    const r = 0.5 + Math.random() * 0.4;
    pMesh.position.set(
      pos.x + 0.5 + Math.sin(angle) * r,
      pos.y + 0.3 + Math.random() * 0.4,
      pos.z + 0.5 + Math.cos(angle) * r
    );

    this.particleGroup.add(pMesh);

    const startTime = performance.now();
    const animate = () => {
      const elapsed = (performance.now() - startTime) / 1000;
      if (elapsed > 0.85) {
        this.particleGroup.remove(pMesh);
        pGeo.dispose();
        pMat.dispose();
        return;
      }
      pMesh.position.y += 0.018;
      pMesh.position.x += (pos.x + 0.5 - pMesh.position.x) * 0.04;
      pMesh.position.z += (pos.z + 0.5 - pMesh.position.z) * 0.04;
      pMesh.rotation.x += 0.08;
      pMesh.rotation.y += 0.08;
      if (typeof requestAnimationFrame !== 'undefined') {
        requestAnimationFrame(animate);
      }
    };
    if (typeof requestAnimationFrame !== 'undefined') {
      requestAnimationFrame(animate);
    }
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
    const colors = [0x9b59b6, 0x3498db, 0x1abc9c, 0xe74c3c, 0xf1c40f];
    for (let i = 0; i < 24; i++) {
      const col = colors[Math.floor(Math.random() * colors.length)];
      const pGeo = new THREE.BoxGeometry(0.05, 0.05, 0.05);
      const pMat = new THREE.MeshBasicMaterial({ color: col });
      const pMesh = new THREE.Mesh(pGeo, pMat);

      pMesh.position.set(
        pos.x + 0.5 + (Math.random() - 0.5) * 1.2,
        pos.y + 0.8 + Math.random() * 0.5,
        pos.z + 0.5 + (Math.random() - 0.5) * 1.2
      );

      const vel = new THREE.Vector3(
        (Math.random() - 0.5) * 1.5,
        1.0 + Math.random() * 1.5,
        (Math.random() - 0.5) * 1.5
      );

      this.particleGroup.add(pMesh);

      const startTime = performance.now();
      const animate = () => {
        const elapsed = (performance.now() - startTime) / 1000;
        if (elapsed > 0.8) {
          this.particleGroup.remove(pMesh);
          pGeo.dispose();
          pMat.dispose();
          return;
        }
        pMesh.position.addScaledVector(vel, 0.016);
        pMesh.rotation.x += 0.1;
        pMesh.rotation.y += 0.1;
        if (typeof requestAnimationFrame !== 'undefined') {
          requestAnimationFrame(animate);
        }
      };
      if (typeof requestAnimationFrame !== 'undefined') {
        requestAnimationFrame(animate);
      }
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
    this.scene.remove(this.particleGroup);
  }
}
