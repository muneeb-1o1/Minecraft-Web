import * as THREE from 'three';
import { ItemStack } from './Inventory';
import { ItemId, Block } from '../world/BlockTypes';
import { WorkerDimension } from '../world/ChunkWorker';

export interface SerializedChests {
  chests: Record<string, (ItemStack | null)[]>;
  playerPlacedKeys: string[];
}

export class ChestManager {
  // Key: 'dim:x,y,z' -> Array of 27 slots (ItemStack | null)
  private chests: Map<string, (ItemStack | null)[]> = new Map();
  private playerPlacedKeys: Set<string> = new Set();
  public currentDimension: WorkerDimension = 'overworld';
  public onChestChanged?: (
    key: string,
    payload: { slots: (ItemStack | null)[]; isPlayerPlaced: boolean } | null
  ) => void;

  private normalizeKey(rawKey: string): string {
    return rawKey.includes(':') ? rawKey : `overworld:${rawKey}`;
  }

  public getKey(x: number, y: number, z: number, dim: WorkerDimension = this.currentDimension): string {
    return `${dim}:${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
  }

  private getCoordsKey(posOrX: THREE.Vector3 | number, y?: number, z?: number): {
    key: string;
    x: number;
    y: number;
    z: number;
  } {
    if (typeof posOrX === 'number') {
      const bx = Math.floor(posOrX);
      const by = Math.floor(y ?? 0);
      const bz = Math.floor(z ?? 0);
      return { key: this.getKey(bx, by, bz), x: bx, y: by, z: bz };
    }
    const bx = Math.floor(posOrX.x);
    const by = Math.floor(posOrX.y);
    const bz = Math.floor(posOrX.z);
    return { key: this.getKey(bx, by, bz), x: bx, y: by, z: bz };
  }

  public registerPlayerChest(posOrX: THREE.Vector3 | number, y?: number, z?: number): (ItemStack | null)[] {
    const { key } = this.getCoordsKey(posOrX, y, z);
    this.playerPlacedKeys.add(key);
    let slots = this.chests.get(key);
    if (!slots) {
      slots = new Array(27).fill(null);
      this.chests.set(key, slots);
    }
    this.notifyChestChanged(posOrX, y, z);
    return slots;
  }

  public registerNaturalChest(posOrX: THREE.Vector3 | number, y?: number, z?: number): (ItemStack | null)[] {
    const { key, x: bx, y: by, z: bz } = this.getCoordsKey(posOrX, y, z);
    this.playerPlacedKeys.delete(key);
    let slots = this.chests.get(key);
    if (!slots) {
      slots = this.generateLootTable(bx, by, bz);
      this.chests.set(key, slots);
    }
    return slots;
  }

  public getChest(posOrX: THREE.Vector3 | number, y?: number, z?: number): (ItemStack | null)[] {
    const { key, x: bx, y: by, z: bz } = this.getCoordsKey(posOrX, y, z);
    let slots = this.chests.get(key);
    if (!slots) {
      if (this.playerPlacedKeys.has(key)) {
        slots = new Array(27).fill(null);
      } else {
        slots = this.generateLootTable(bx, by, bz);
      }
      this.chests.set(key, slots);
    }
    return slots;
  }

  public removeChest(posOrX: THREE.Vector3 | number, y?: number, z?: number): (ItemStack | null)[] | undefined {
    const { key } = this.getCoordsKey(posOrX, y, z);
    const existing = this.chests.get(key);
    this.chests.delete(key);
    this.playerPlacedKeys.delete(key);
    this.onChestChanged?.(key, null);
    return existing;
  }

  private generateLootTable(x: number, y: number, z: number): (ItemStack | null)[] {
    const slots: (ItemStack | null)[] = new Array(27).fill(null);
    const pseudoRand = (seed: number) => {
      const s = Math.sin(seed * 997 + x * 31.7 + y * 73.1 + z * 109.3) * 10000;
      return s - Math.floor(s);
    };

    const isSubterranean = y < 40;
    const isFortressBand = y >= 40 && y <= 50 && (Math.abs(x) > 20 || Math.abs(z) > 20);

    // Authentic Minecraft village, dungeon, temple & nether fortress loot pool
    const lootPool = isSubterranean
      ? [
          { id: ItemId.STRING, min: 2, max: 5 },
          { id: ItemId.BONE, min: 2, max: 5 },
          { id: ItemId.GUNPOWDER, min: 1, max: 4 },
          { id: ItemId.ENDER_PEARL, min: 1, max: 2 },
          { id: ItemId.IRON_INGOT, min: 2, max: 5 },
          { id: ItemId.GOLD_INGOT, min: 1, max: 3 },
          { id: ItemId.DIAMOND, min: 1, max: 2 },
          { id: ItemId.SUGAR, min: 1, max: 3 },
          { id: ItemId.IRON_PICKAXE, min: 1, max: 1 },
          { id: Block.TORCH, min: 4, max: 8 },
          { id: ItemId.BREAD, min: 2, max: 5 },
          { id: ItemId.COAL, min: 3, max: 8 }
        ]
      : isFortressBand
      ? [
          { id: ItemId.BLAZE_ROD, min: 1, max: 2 },
          { id: ItemId.NETHER_WART, min: 2, max: 5 },
          { id: ItemId.GOLD_INGOT, min: 2, max: 5 },
          { id: ItemId.DIAMOND, min: 1, max: 2 },
          { id: ItemId.IRON_SWORD, min: 1, max: 1 },
          { id: ItemId.GLOWSTONE_DUST, min: 2, max: 6 },
          { id: ItemId.GLASS_BOTTLE, min: 1, max: 3 },
          { id: ItemId.BREAD, min: 2, max: 4 }
        ]
      : [
          { id: ItemId.BREAD, min: 2, max: 6 },
          { id: ItemId.APPLE, min: 1, max: 4 },
          { id: ItemId.IRON_INGOT, min: 2, max: 5 },
          { id: ItemId.GOLD_INGOT, min: 1, max: 3 },
          { id: ItemId.EMERALD, min: 1, max: 4 },
          { id: ItemId.DIAMOND, min: 1, max: 2 },
          { id: ItemId.IRON_PICKAXE, min: 1, max: 1 },
          { id: ItemId.IRON_SWORD, min: 1, max: 1 },
          { id: ItemId.BOW, min: 1, max: 1 },
          { id: ItemId.ARROW, min: 4, max: 12 },
          { id: ItemId.WHEAT, min: 3, max: 7 },
          { id: ItemId.ENDER_PEARL, min: 1, max: 1 },
          { id: Block.TORCH, min: 4, max: 8 },
          { id: ItemId.COAL, min: 3, max: 8 },
          { id: ItemId.RAW_FISH, min: 1, max: 3 }
        ];

    // Populate 5 to 8 randomized distinct slots
    const numItems = 5 + Math.floor(pseudoRand(1) * 4);
    const chosenSlots = new Set<number>();
    let attempts = 0;
    while (chosenSlots.size < numItems && attempts < 40) {
      attempts++;
      chosenSlots.add(Math.floor(pseudoRand(attempts * 17) * 27));
    }

    let i = 0;
    for (const slot of chosenSlots) {
      if (slot === 0) continue; // Keep slot 0 available for player operations
      const entry = lootPool[(i + Math.floor(pseudoRand(slot + 23) * lootPool.length)) % lootPool.length];
      const count = entry.min + Math.floor(pseudoRand(slot + 57) * (entry.max - entry.min + 1));
      slots[slot] = { id: entry.id, count };
      i++;
    }

    // Guarantee authentic dungeon staples (iron ingots, bread, and coal)
    slots[1] = { id: ItemId.IRON_INGOT, count: 2 + Math.floor(pseudoRand(11) * 3) };
    slots[3] = { id: ItemId.BREAD, count: 2 + Math.floor(pseudoRand(22) * 4) };
    slots[5] = { id: ItemId.COAL, count: 3 + Math.floor(pseudoRand(33) * 5) };

    return slots;
  }

  public setSlot(x: number, y: number, z: number, slotIndex: number, stack: ItemStack | null) {
    const chest = this.getChest(x, y, z);
    if (slotIndex >= 0 && slotIndex < 27) {
      chest[slotIndex] = stack ? { ...stack } : null;
      this.notifyChestChanged(x, y, z);
    }
  }

  public notifyChestChanged(posOrX: THREE.Vector3 | number, y?: number, z?: number) {
    if (!this.onChestChanged) return;
    const { key } = this.getCoordsKey(posOrX, y, z);
    const slots = this.chests.get(key);
    if (!slots) {
      this.onChestChanged(key, null);
      return;
    }
    this.onChestChanged(key, {
      slots: slots.map((s) => (s ? { ...s } : null)),
      isPlayerPlaced: this.playerPlacedKeys.has(key)
    });
  }

  public applyRemoteChest(
    rawKey: string,
    payload: { slots?: (ItemStack | null)[]; isPlayerPlaced?: boolean } | null
  ) {
    const key = this.normalizeKey(rawKey);
    if (!payload || !Array.isArray(payload.slots)) {
      this.chests.delete(key);
      this.playerPlacedKeys.delete(key);
      return;
    }
    if (payload.isPlayerPlaced) {
      this.playerPlacedKeys.add(key);
    }
    let existing = this.chests.get(key);
    if (!existing) {
      existing = new Array(27).fill(null);
      this.chests.set(key, existing);
    }
    for (let i = 0; i < 27; i++) {
      const s = payload.slots[i];
      existing[i] = s && typeof s === 'object' && typeof s.id === 'number' && typeof s.count === 'number' ? { ...s } : null;
    }
  }

  public serialize(): SerializedChests {
    const chestsObj: Record<string, (ItemStack | null)[]> = {};
    for (const [key, slots] of this.chests.entries()) {
      chestsObj[key] = slots.map((s) => (s ? { ...s } : null));
    }
    return {
      chests: chestsObj,
      playerPlacedKeys: Array.from(this.playerPlacedKeys)
    };
  }

  public deserialize(raw: SerializedChests | Record<string, (ItemStack | null)[]> | string | null | undefined) {
    this.chests.clear();
    this.playerPlacedKeys.clear();
    if (!raw) return;

    let parsed: any = raw;
    if (typeof raw === 'string') {
      try {
        parsed = JSON.parse(raw);
      } catch {
        return;
      }
    }
    if (!parsed || typeof parsed !== 'object') return;

    if (Array.isArray(parsed.playerPlacedKeys)) {
      for (const k of parsed.playerPlacedKeys) {
        if (typeof k === 'string') this.playerPlacedKeys.add(this.normalizeKey(k));
      }
    }

    const sourceChests = parsed.chests && typeof parsed.chests === 'object' ? parsed.chests : parsed;
    for (const [key, slots] of Object.entries(sourceChests)) {
      if (key === 'playerPlacedKeys' || !Array.isArray(slots)) continue;
      const normalized: (ItemStack | null)[] = new Array(27).fill(null);
      for (let i = 0; i < 27; i++) {
        const s = slots[i];
        if (s && typeof s === 'object' && typeof s.id === 'number' && typeof s.count === 'number') {
          normalized[i] = { ...s };
        }
      }
      this.chests.set(this.normalizeKey(key), normalized);
    }
  }
}
