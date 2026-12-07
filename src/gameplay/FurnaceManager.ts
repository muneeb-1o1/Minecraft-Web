import { Block, ItemId } from '../world/BlockTypes';
import { ItemStack } from './Inventory';
import { WorkerDimension } from '../world/ChunkWorker';

export interface FurnaceData {
  input: ItemStack | null;
  fuel: ItemStack | null;
  output: ItemStack | null;
  fuelTimeLeft: number; // Remaining seconds for current fuel item
  maxFuelTime: number; // Total seconds current fuel item lasts
  cookProgress: number; // 0 to 10 seconds
}

export interface SmeltRecipe {
  input: number;
  output: number;
  xp: number;
}

export const SMELT_RECIPES: SmeltRecipe[] = [
  { input: Block.IRON_ORE, output: ItemId.IRON_INGOT, xp: 0.7 },
  { input: Block.GOLD_ORE, output: ItemId.GOLD_INGOT, xp: 1.0 },
  { input: ItemId.RAW_BEEF, output: ItemId.COOKED_BEEF, xp: 0.35 },
  { input: ItemId.PORKCHOP, output: ItemId.COOKED_BEEF, xp: 0.35 },
  { input: ItemId.RAW_CHICKEN, output: ItemId.COOKED_BEEF, xp: 0.35 },
  { input: ItemId.RAW_FISH, output: ItemId.COOKED_FISH, xp: 0.35 },
  { input: Block.SAND, output: Block.GLASS, xp: 0.1 },
  { input: Block.COBBLESTONE, output: Block.STONE, xp: 0.1 },
  { input: Block.OAK_LOG, output: ItemId.COAL, xp: 0.15 },
  { input: Block.BIRCH_LOG, output: ItemId.COAL, xp: 0.15 },
  { input: Block.COPPER_ORE, output: Block.COPPER_BLOCK, xp: 0.7 }
];

export const FUEL_DURATIONS: Record<number, number> = {
  [ItemId.COAL]: 80, // 8 items
  [Block.OAK_PLANKS]: 15, // 1.5 items
  [Block.BIRCH_PLANKS]: 15,
  [Block.CHERRY_PLANKS]: 15,
  [Block.SPRUCE_PLANKS]: 15,
  [Block.OAK_LOG]: 15,
  [Block.BIRCH_LOG]: 15,
  [Block.CHERRY_LOG]: 15,
  [Block.SPRUCE_LOG]: 15,
  [ItemId.STICK]: 5, // 0.5 items
  [ItemId.LAVA_BUCKET]: 1000 // 100 items (1000s)
};

export class FurnaceManager {
  private furnaces: Map<string, FurnaceData> = new Map();
  public currentDimension: WorkerDimension = 'overworld';
  public onFurnaceUpdate?: (posKey: string, data: FurnaceData) => void;
  public onFurnaceSynced?: (key: string, data: FurnaceData | null) => void;

  private normalizeKey(rawKey: string): string {
    return rawKey.includes(':') ? rawKey : `overworld:${rawKey}`;
  }

  public getKey(x: number, y: number, z: number, dim: WorkerDimension = this.currentDimension): string {
    return `${dim}:${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
  }

  public getFurnace(x: number, y: number, z: number): FurnaceData {
    const key = this.getKey(x, y, z);
    let data = this.furnaces.get(key);
    if (!data) {
      data = {
        input: null,
        fuel: null,
        output: null,
        fuelTimeLeft: 0,
        maxFuelTime: 0,
        cookProgress: 0
      };
      this.furnaces.set(key, data);
    }
    return data;
  }

  public getRecipe(inputId: number): SmeltRecipe | undefined {
    return SMELT_RECIPES.find(r => r.input === inputId);
  }

  public getFuelTime(fuelId: number): number {
    return FUEL_DURATIONS[fuelId] || 0;
  }

  public update(dt: number) {
    const COOK_TIME = 10; // 10 seconds per item

    for (const [key, data] of this.furnaces.entries()) {
      let isBurning = data.fuelTimeLeft > 0;
      let changed = false;

      // Burn remaining fuel
      if (isBurning) {
        data.fuelTimeLeft = Math.max(0, data.fuelTimeLeft - dt);
        changed = true;
      }

      // Check if we can cook
      const recipe = data.input ? this.getRecipe(data.input.id) : undefined;
      const canOutput = recipe && (
        !data.output || (data.output.id === recipe.output && data.output.count < 64)
      );

      if (recipe && canOutput) {
        // If fuel ran out, try consume next fuel item
        if (data.fuelTimeLeft <= 0 && data.fuel && data.fuel.count > 0) {
          const duration = this.getFuelTime(data.fuel.id);
          if (duration > 0) {
            data.maxFuelTime = duration;
            data.fuelTimeLeft = duration;
            const consumedId = data.fuel.id;
            data.fuel.count--;
            if (data.fuel.count <= 0) {
              if (consumedId === ItemId.LAVA_BUCKET) {
                data.fuel = { id: ItemId.BUCKET, count: 1 };
              } else {
                data.fuel = null;
              }
            }
            isBurning = true;
            changed = true;
          }
        }

        // Cook if burning
        if (data.fuelTimeLeft > 0) {
          data.cookProgress += dt;
          changed = true;

          if (data.cookProgress >= COOK_TIME) {
            data.cookProgress = 0;
            // Produce item
            if (!data.output) {
              data.output = { id: recipe.output, count: 1 };
            } else {
              data.output.count++;
            }
            // Consume input
            data.input!.count--;
            if (data.input!.count <= 0) {
              data.input = null;
            }
          }
        } else {
          // Slowly cool down if no fuel
          if (data.cookProgress > 0) {
            data.cookProgress = Math.max(0, data.cookProgress - dt * 2);
            changed = true;
          }
        }
      } else {
        // No valid recipe: reset cook progress
        if (data.cookProgress > 0) {
          data.cookProgress = 0;
          changed = true;
        }
      }

      if (changed && this.onFurnaceUpdate) {
        this.onFurnaceUpdate(key, data);
      }
    }
  }

  public removeFurnace(x: number, y: number, z: number) {
    const key = this.getKey(x, y, z);
    this.furnaces.delete(key);
    this.onFurnaceSynced?.(key, null);
  }

  public notifyFurnaceChanged(x: number, y: number, z: number) {
    const key = this.getKey(x, y, z);
    const data = this.furnaces.get(key);
    this.onFurnaceSynced?.(
      key,
      data
        ? {
            input: data.input ? { ...data.input } : null,
            fuel: data.fuel ? { ...data.fuel } : null,
            output: data.output ? { ...data.output } : null,
            fuelTimeLeft: data.fuelTimeLeft,
            maxFuelTime: data.maxFuelTime,
            cookProgress: data.cookProgress
          }
        : null
    );
  }

  public applyRemoteFurnace(rawKey: string, val: FurnaceData | null) {
    const key = this.normalizeKey(rawKey);
    if (!val || typeof val !== 'object') {
      this.furnaces.delete(key);
      return;
    }
    const existing = this.furnaces.get(key);
    if (existing) {
      existing.input = val.input ? { ...val.input } : null;
      existing.fuel = val.fuel ? { ...val.fuel } : null;
      existing.output = val.output ? { ...val.output } : null;
      existing.fuelTimeLeft = typeof val.fuelTimeLeft === 'number' ? val.fuelTimeLeft : 0;
      existing.maxFuelTime = typeof val.maxFuelTime === 'number' ? val.maxFuelTime : 0;
      existing.cookProgress = typeof val.cookProgress === 'number' ? val.cookProgress : 0;
    } else {
      this.furnaces.set(key, {
        input: val.input ? { ...val.input } : null,
        fuel: val.fuel ? { ...val.fuel } : null,
        output: val.output ? { ...val.output } : null,
        fuelTimeLeft: typeof val.fuelTimeLeft === 'number' ? val.fuelTimeLeft : 0,
        maxFuelTime: typeof val.maxFuelTime === 'number' ? val.maxFuelTime : 0,
        cookProgress: typeof val.cookProgress === 'number' ? val.cookProgress : 0
      });
    }
  }

  public serialize(): Record<string, FurnaceData> {
    const out: Record<string, FurnaceData> = {};
    for (const [key, data] of this.furnaces.entries()) {
      out[key] = {
        input: data.input ? { ...data.input } : null,
        fuel: data.fuel ? { ...data.fuel } : null,
        output: data.output ? { ...data.output } : null,
        fuelTimeLeft: data.fuelTimeLeft,
        maxFuelTime: data.maxFuelTime,
        cookProgress: data.cookProgress
      };
    }
    return out;
  }

  public deserialize(raw: Record<string, FurnaceData> | string | null | undefined) {
    this.furnaces.clear();
    if (!raw) return;
    let parsed: Record<string, any>;
    if (typeof raw === 'string') {
      try {
        parsed = JSON.parse(raw);
      } catch {
        return;
      }
    } else {
      parsed = raw;
    }
    if (!parsed || typeof parsed !== 'object') return;

    for (const [key, val] of Object.entries(parsed)) {
      if (!val || typeof val !== 'object') continue;
      this.furnaces.set(this.normalizeKey(key), {
        input: val.input ? { ...val.input } : null,
        fuel: val.fuel ? { ...val.fuel } : null,
        output: val.output ? { ...val.output } : null,
        fuelTimeLeft: typeof val.fuelTimeLeft === 'number' ? val.fuelTimeLeft : 0,
        maxFuelTime: typeof val.maxFuelTime === 'number' ? val.maxFuelTime : 0,
        cookProgress: typeof val.cookProgress === 'number' ? val.cookProgress : 0
      });
    }
  }
}
