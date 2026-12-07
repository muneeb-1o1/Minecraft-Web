import * as THREE from 'three';
import { Block, ItemId } from '../world/BlockTypes';
import { ItemStack } from './Inventory';
import { WorkerDimension } from '../world/ChunkWorker';

export interface BrewingStandData {
  key: string;
  dimension: WorkerDimension;
  x: number;
  y: number;
  z: number;
  ingredient: ItemStack | null;
  fuel: ItemStack | null;
  bottles: [ItemStack | null, ItemStack | null, ItemStack | null];
  fuelCharges: number; // Max 20 per Blaze Powder
  brewTime: number; // Counts up 0..MAX_BREW_TIME when active
}

export interface SerializedBrewingStand {
  dimension?: WorkerDimension;
  x: number;
  y: number;
  z: number;
  ingredient: ItemStack | null;
  fuel: ItemStack | null;
  bottles: [ItemStack | null, ItemStack | null, ItemStack | null];
  fuelCharges: number;
  brewTime: number;
}

export interface BrewingRecipeResult {
  outputId: number;
}

export class BrewingManager {
  public static readonly MAX_BREW_TIME = 10.0; // seconds per brew cycle
  public static readonly CHARGES_PER_POWDER = 20;

  private stands: Map<string, BrewingStandData> = new Map();
  public currentDimension: WorkerDimension = 'overworld';
  public onStandUpdated?: (stand: BrewingStandData) => void;
  public onStandSynced?: (key: string, data: SerializedBrewingStand | null) => void;

  private normalizeKey(rawKey: string): string {
    return rawKey.includes(':') ? rawKey : `overworld:${rawKey}`;
  }

  public getKey(x: number, y: number, z: number, dim: WorkerDimension = this.currentDimension): string {
    return `${dim}:${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
  }

  public getOrCreateStand(
    posOrX: THREE.Vector3 | number,
    y?: number,
    z?: number,
    dim: WorkerDimension = this.currentDimension
  ): BrewingStandData {
    let bx: number;
    let by: number;
    let bz: number;
    if (typeof posOrX === 'number') {
      bx = Math.floor(posOrX);
      by = Math.floor(y ?? 0);
      bz = Math.floor(z ?? 0);
    } else {
      bx = Math.floor(posOrX.x);
      by = Math.floor(posOrX.y);
      bz = Math.floor(posOrX.z);
    }
    const key = this.getKey(bx, by, bz, dim);
    let stand = this.stands.get(key);
    if (!stand) {
      stand = {
        key,
        dimension: dim,
        x: bx,
        y: by,
        z: bz,
        ingredient: null,
        fuel: null,
        bottles: [null, null, null],
        fuelCharges: 0,
        brewTime: 0
      };
      this.stands.set(key, stand);
    }
    return stand;
  }

  public getStand(posOrX: THREE.Vector3 | number, y?: number, z?: number): BrewingStandData | undefined {
    if (typeof posOrX === 'number') {
      return this.stands.get(this.getKey(posOrX, y ?? 0, z ?? 0));
    }
    return this.stands.get(this.getKey(posOrX.x, posOrX.y, posOrX.z));
  }

  public removeStand(posOrX: THREE.Vector3 | number, y?: number, z?: number): BrewingStandData | undefined {
    const key =
      typeof posOrX === 'number'
        ? this.getKey(posOrX, y ?? 0, z ?? 0)
        : this.getKey(posOrX.x, posOrX.y, posOrX.z);
    const existing = this.stands.get(key);
    this.stands.delete(key);
    this.onStandSynced?.(key, null);
    return existing;
  }

  public static resolveBrewOutput(bottleId: number, ingredientId: number): number | null {
    // Stage 1: Water Bottle + Nether Wart -> Awkward Potion
    if (bottleId === ItemId.WATER_BOTTLE && ingredientId === ItemId.NETHER_WART) {
      return ItemId.AWKWARD_POTION;
    }

    // Stage 2: Awkward Potion (also accept Water Bottle shortcut only if already intermediate) -> Effect Potions
    if (bottleId === ItemId.AWKWARD_POTION) {
      switch (ingredientId) {
        case ItemId.SPIDER_EYE:
        case ItemId.GHAST_TEAR:
          return ItemId.POTION_HEALING;
        case ItemId.SUGAR:
          return ItemId.POTION_SPEED;
        case ItemId.BLAZE_POWDER:
          return ItemId.POTION_STRENGTH;
        case ItemId.GOLD_NUGGET:
        case ItemId.GLOWSTONE_DUST:
          return ItemId.POTION_NIGHT_VISION;
        case Block.NETHERRACK:
          return ItemId.POTION_FIRE_RESISTANCE;
        default:
          return null;
      }
    }

    return null;
  }

  public static isValidBottleSlotItem(id: number): boolean {
    return (
      id === ItemId.WATER_BOTTLE ||
      id === ItemId.AWKWARD_POTION ||
      id === ItemId.POTION_HEALING ||
      id === ItemId.POTION_SPEED ||
      id === ItemId.POTION_FIRE_RESISTANCE ||
      id === ItemId.POTION_NIGHT_VISION ||
      id === ItemId.POTION_STRENGTH ||
      id === ItemId.GLASS_BOTTLE
    );
  }

  public canBrew(stand: BrewingStandData): boolean {
    if (!stand.ingredient || stand.ingredient.count <= 0) return false;
    const hasFuel =
      stand.fuelCharges > 0 || (stand.fuel !== null && stand.fuel.id === ItemId.BLAZE_POWDER && stand.fuel.count > 0);
    if (!hasFuel) return false;

    for (let i = 0; i < 3; i++) {
      const b = stand.bottles[i];
      if (b && BrewingManager.resolveBrewOutput(b.id, stand.ingredient.id) !== null) {
        return true;
      }
    }
    return false;
  }

  public update(dt: number) {
    if (dt <= 0) return;

    for (const stand of this.stands.values()) {
      // Auto-consume 1 Blaze Powder for +20 charges when empty
      if (
        stand.fuelCharges <= 0 &&
        stand.fuel &&
        stand.fuel.id === ItemId.BLAZE_POWDER &&
        stand.fuel.count > 0 &&
        stand.ingredient &&
        this.hasBrewableBottle(stand)
      ) {
        stand.fuel.count--;
        if (stand.fuel.count <= 0) stand.fuel = null;
        stand.fuelCharges = BrewingManager.CHARGES_PER_POWDER;
        this.onStandUpdated?.(stand);
      }

      if (!this.canBrew(stand) || stand.fuelCharges <= 0) {
        if (stand.brewTime !== 0) {
          stand.brewTime = 0;
          this.onStandUpdated?.(stand);
        }
        continue;
      }

      stand.brewTime += dt;
      if (stand.brewTime >= BrewingManager.MAX_BREW_TIME) {
        this.completeBrew(stand);
      }
    }
  }

  private hasBrewableBottle(stand: BrewingStandData): boolean {
    if (!stand.ingredient) return false;
    for (let i = 0; i < 3; i++) {
      const b = stand.bottles[i];
      if (b && BrewingManager.resolveBrewOutput(b.id, stand.ingredient.id) !== null) {
        return true;
      }
    }
    return false;
  }

  private completeBrew(stand: BrewingStandData) {
    if (!stand.ingredient || stand.fuelCharges <= 0) {
      stand.brewTime = 0;
      return;
    }

    let transformed = false;
    for (let i = 0; i < 3; i++) {
      const b = stand.bottles[i];
      if (!b) continue;
      const outId = BrewingManager.resolveBrewOutput(b.id, stand.ingredient.id);
      if (outId !== null) {
        stand.bottles[i] = { id: outId, count: 1 };
        transformed = true;
      }
    }

    if (transformed) {
      stand.ingredient.count--;
      if (stand.ingredient.count <= 0) {
        stand.ingredient = null;
      }
      stand.fuelCharges = Math.max(0, stand.fuelCharges - 1);
    }

    stand.brewTime = 0;
    this.onStandUpdated?.(stand);
  }

  public notifyStandSynced(posOrX: THREE.Vector3 | number, y?: number, z?: number) {
    const stand = this.getStand(posOrX, y, z);
    if (!stand) return;
    this.onStandSynced?.(stand.key, {
      dimension: stand.dimension,
      x: stand.x,
      y: stand.y,
      z: stand.z,
      ingredient: stand.ingredient ? { ...stand.ingredient } : null,
      fuel: stand.fuel ? { ...stand.fuel } : null,
      bottles: [
        stand.bottles[0] ? { ...stand.bottles[0] } : null,
        stand.bottles[1] ? { ...stand.bottles[1] } : null,
        stand.bottles[2] ? { ...stand.bottles[2] } : null
      ],
      fuelCharges: stand.fuelCharges,
      brewTime: stand.brewTime
    });
  }

  public applyRemoteStand(rawKey: string, entry: SerializedBrewingStand | null) {
    const key = this.normalizeKey(rawKey);
    if (!entry || typeof entry !== 'object') {
      this.stands.delete(key);
      return;
    }
    const dim = entry.dimension || (key.split(':')[0] as WorkerDimension) || 'overworld';
    const stand = this.getOrCreateStand(entry.x, entry.y, entry.z, dim);
    stand.ingredient = entry.ingredient ? { ...entry.ingredient } : null;
    stand.fuel = entry.fuel ? { ...entry.fuel } : null;
    stand.bottles = [
      entry.bottles?.[0] ? { ...entry.bottles[0] } : null,
      entry.bottles?.[1] ? { ...entry.bottles[1] } : null,
      entry.bottles?.[2] ? { ...entry.bottles[2] } : null
    ];
    stand.fuelCharges = typeof entry.fuelCharges === 'number' ? entry.fuelCharges : 0;
    stand.brewTime = typeof entry.brewTime === 'number' ? entry.brewTime : 0;
    this.onStandUpdated?.(stand);
  }

  public serialize(): SerializedBrewingStand[] {
    const out: SerializedBrewingStand[] = [];
    for (const s of this.stands.values()) {
      const hasData =
        s.ingredient !== null ||
        s.fuel !== null ||
        s.fuelCharges > 0 ||
        s.brewTime > 0 ||
        s.bottles.some((b) => b !== null);
      if (!hasData) continue;
      out.push({
        dimension: s.dimension,
        x: s.x,
        y: s.y,
        z: s.z,
        ingredient: s.ingredient ? { ...s.ingredient } : null,
        fuel: s.fuel ? { ...s.fuel } : null,
        bottles: [
          s.bottles[0] ? { ...s.bottles[0] } : null,
          s.bottles[1] ? { ...s.bottles[1] } : null,
          s.bottles[2] ? { ...s.bottles[2] } : null
        ],
        fuelCharges: s.fuelCharges,
        brewTime: s.brewTime
      });
    }
    return out;
  }

  public deserialize(items: SerializedBrewingStand[]) {
    this.stands.clear();
    if (!Array.isArray(items)) return;
    for (const entry of items) {
      if (!entry || typeof entry.x !== 'number') continue;
      const stand = this.getOrCreateStand(entry.x, entry.y, entry.z, entry.dimension || 'overworld');
      stand.ingredient = entry.ingredient ? { ...entry.ingredient } : null;
      stand.fuel = entry.fuel ? { ...entry.fuel } : null;
      stand.bottles = [
        entry.bottles?.[0] ? { ...entry.bottles[0] } : null,
        entry.bottles?.[1] ? { ...entry.bottles[1] } : null,
        entry.bottles?.[2] ? { ...entry.bottles[2] } : null
      ];
      stand.fuelCharges = typeof entry.fuelCharges === 'number' ? entry.fuelCharges : 0;
      stand.brewTime = typeof entry.brewTime === 'number' ? entry.brewTime : 0;
    }
  }
}
