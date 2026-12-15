import * as THREE from 'three';
import { Block, ItemId } from './BlockTypes';
import { World } from './World';
import { Chunk } from './Chunk';
import { TerrainGenerator } from './TerrainGenerator';

export interface FluidCell {
  type: Block.WATER | Block.LAVA;
  dist: number; // 0 = source, 1..MAX_DIST = flowing
  isSource: boolean;
  x?: number;
  y?: number;
  z?: number;
}

const FLUID_COORD_OFFSET = 524288; // 2^19: supports x, z in [-524288, +524287]
const FLUID_Z_STRIDE = 256;        // 2^8: supports y in [0, 255]
const FLUID_X_STRIDE = 268435456;  // 2^28 (2^20 * 2^8): lossless non-overlapping packing (< 2^48 < MAX_SAFE_INTEGER)

function packFluidKey(x: number, y: number, z: number): number {
  const bx = Math.floor(x);
  const by = Math.floor(y);
  const bz = Math.floor(z);
  return (bx + FLUID_COORD_OFFSET) * FLUID_X_STRIDE + (bz + FLUID_COORD_OFFSET) * FLUID_Z_STRIDE + (by & 255);
}

function unpackFluidX(key: number): number {
  return Math.floor(key / FLUID_X_STRIDE) - FLUID_COORD_OFFSET;
}

function unpackFluidZ(key: number): number {
  const px = Math.floor(key / FLUID_X_STRIDE);
  return ((key - px * FLUID_X_STRIDE) >> 8) - FLUID_COORD_OFFSET;
}

function unpackFluidY(key: number): number {
  return key & 255;
}

const CARDINALS: readonly [number, number][] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1]
];

export class FluidSimulator {
  private world: World;
  private updateQueue: number[] = [];
  private queueHead: number = 0;
  private queuedKeys: Set<number> = new Set();
  public flowMap: Map<number, FluidCell> = new Map();

  public static readonly MAX_WATER_DIST = 5;
  public static readonly MAX_LAVA_DIST = 3;

  private waterTimer: number = 0;
  private lavaTimer: number = 0;
  private readonly WATER_TICK = 0.10; // ~10 ticks/sec
  private readonly LAVA_TICK = 0.30; // ~3 ticks/sec (slower, viscous lava)
  private readonly eventPosScratch: THREE.Vector3 = new THREE.Vector3();
  public enabled: boolean = true;
  private pendingFluidEdits: { x: number; y: number; z: number; block: Block }[] = [];

  public onExtinguish?: (pos: THREE.Vector3, resultBlock: Block) => void;
  public onDropItem?: (id: number, count: number, pos: THREE.Vector3) => void;

  constructor(world: World) {
    this.world = world;
  }

  public getKey(x: number, y: number, z: number): number {
    return packFluidKey(x, y, z);
  }

  public clear() {
    this.updateQueue = [];
    this.queueHead = 0;
    this.queuedKeys.clear();
    this.flowMap.clear();
    this.pendingFluidEdits.length = 0;
    this.waterTimer = 0;
    this.lavaTimer = 0;
  }

  public pruneChunk(cx: number, cz: number) {
    for (const [key, cell] of this.flowMap.entries()) {
      const cellX = cell.x !== undefined ? cell.x : unpackFluidX(key);
      const cellZ = cell.z !== undefined ? cell.z : unpackFluidZ(key);
      if ((cellX >> 4) === cx && (cellZ >> 4) === cz) {
        this.flowMap.delete(key);
      }
    }

    if (this.queueHead < this.updateQueue.length) {
      const remaining: number[] = [];
      for (let i = this.queueHead; i < this.updateQueue.length; i++) {
        const key = this.updateQueue[i];
        const x = unpackFluidX(key);
        const z = unpackFluidZ(key);
        if ((x >> 4) === cx && (z >> 4) === cz) {
          this.queuedKeys.delete(key);
        } else {
          remaining.push(key);
        }
      }
      this.updateQueue = remaining;
      this.queueHead = 0;
    } else if (this.updateQueue.length > 0) {
      this.updateQueue.length = 0;
      this.queueHead = 0;
    }
  }

  public isFragile(block: Block): boolean {
    return (
      block === Block.TORCH ||
      block === Block.REDSTONE_WIRE ||
      block === Block.REDSTONE_TORCH ||
      block === Block.LEVER ||
      block === Block.DANDELION ||
      block === Block.POPPY ||
      block === Block.BLUE_ORCHID ||
      block === Block.PINK_BLOSSOM ||
      block === Block.TALL_GRASS ||
      block === Block.SEAGRASS ||
      block === Block.KELP ||
      block === Block.WHEAT_CROP ||
      block === Block.SUGAR_CANE ||
      block === Block.RED_MUSHROOM ||
      block === Block.BROWN_MUSHROOM ||
      block === Block.LILY_PAD
    );
  }

  public getFragileDrop(block: Block): number | null {
    switch (block) {
      case Block.TORCH: return Block.TORCH;
      case Block.REDSTONE_WIRE: return ItemId.REDSTONE_DUST;
      case Block.REDSTONE_TORCH: return Block.REDSTONE_TORCH;
      case Block.LEVER: return Block.LEVER;
      case Block.DANDELION: return Block.DANDELION;
      case Block.POPPY: return Block.POPPY;
      case Block.BLUE_ORCHID: return Block.BLUE_ORCHID;
      case Block.PINK_BLOSSOM: return Block.PINK_BLOSSOM;
      case Block.SUGAR_CANE: return Block.SUGAR_CANE;
      case Block.RED_MUSHROOM: return Block.RED_MUSHROOM;
      case Block.BROWN_MUSHROOM: return Block.BROWN_MUSHROOM;
      case Block.LILY_PAD: return Block.LILY_PAD;
      case Block.WHEAT_CROP: return ItemId.WHEAT_SEEDS;
      default: return null;
    }
  }

  public registerSource(x: number, y: number, z: number, type: Block.WATER | Block.LAVA) {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    if (by < 0 || by >= TerrainGenerator.CHUNK_HEIGHT) return;
    const key = packFluidKey(bx, by, bz);
    this.flowMap.set(key, { type, dist: 0, isSource: true, x: bx, y: by, z: bz });
    this.queueUpdate(bx, by, bz);
  }

  public onBlockChanged(x: number, y: number, z: number, newBlock: Block) {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    if (by < 0 || by >= TerrainGenerator.CHUNK_HEIGHT) return;
    const key = packFluidKey(bx, by, bz);

    if (newBlock === Block.WATER || newBlock === Block.LAVA) {
      if (!this.flowMap.has(key)) {
        this.flowMap.set(key, { type: newBlock, dist: 0, isSource: true, x: bx, y: by, z: bz });
      }
    } else {
      this.flowMap.delete(key);
    }

    this.queueUpdate(bx, by, bz);
    this.queueUpdate(bx + 1, by, bz);
    this.queueUpdate(bx - 1, by, bz);
    if (by + 1 < TerrainGenerator.CHUNK_HEIGHT) this.queueUpdate(bx, by + 1, bz);
    if (by - 1 >= 0) this.queueUpdate(bx, by - 1, bz);
    this.queueUpdate(bx, by, bz + 1);
    this.queueUpdate(bx, by, bz - 1);
  }

  public queueUpdate(x: number, y: number, z: number) {
    const by = Math.floor(y);
    if (by < 0 || by >= TerrainGenerator.CHUNK_HEIGHT) return;
    const bx = Math.floor(x);
    const bz = Math.floor(z);
    const key = packFluidKey(bx, by, bz);
    if (!this.queuedKeys.has(key)) {
      this.queuedKeys.add(key);
      this.updateQueue.push(key);
    }
  }

  public maxTickMs: number = 4.0;

  public update(dt: number) {
    if (!this.enabled) return;
    this.waterTimer += dt;
    this.lavaTimer += dt;

    const canWater = this.waterTimer >= this.WATER_TICK;
    const canLava = this.lavaTimer >= this.LAVA_TICK;

    if (!canWater && !canLava) return;
    if (canWater) this.waterTimer = 0;
    if (canLava) this.lavaTimer = 0;

    const pending = this.updateQueue.length - this.queueHead;
    if (pending <= 0) return;

    const dirtyChunks = new Set<Chunk>();
    const processBudget = Math.min(pending, 36);
    const nowMs = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now());
    const startMs = nowMs();

    for (let i = 0; i < processBudget; i++) {
      if (i > 0 && nowMs() - startMs >= this.maxTickMs) {
        break;
      }
      const key = this.updateQueue[this.queueHead++];
      this.queuedKeys.delete(key);

      const y = unpackFluidY(key);
      if (y < 0 || y >= TerrainGenerator.CHUNK_HEIGHT) continue;
      const x = unpackFluidX(key);
      const z = unpackFluidZ(key);
      this.processFluidAt(x, y, z, dirtyChunks);
    }

    if (this.queueHead >= this.updateQueue.length) {
      this.updateQueue.length = 0;
      this.queueHead = 0;
    } else if (this.queueHead >= 64 && this.queueHead * 2 >= this.updateQueue.length) {
      this.updateQueue = this.updateQueue.slice(this.queueHead);
      this.queueHead = 0;
    }

    if (this.pendingFluidEdits.length > 0) {
      const batch = this.pendingFluidEdits.splice(0, this.pendingFluidEdits.length);
      this.world.recordFluidDeltas?.(batch);
    }

    const useAsyncWorkers = typeof this.world.hasActiveWorkers === 'function' && this.world.hasActiveWorkers();
    for (const chunk of dirtyChunks) {
      chunk.isDirty = true;
      chunk.isLightDirty = true;
      if (useAsyncWorkers) {
        this.world.enqueueChunkMesh(chunk);
      } else {
        this.world.rebuildChunkMesh(chunk);
      }
    }
  }

  private countAdjacentWaterSources(x: number, y: number, z: number): number {
    let sources = 0;
    for (let i = 0; i < 4; i++) {
      const nx = x + CARDINALS[i][0];
      const nz = z + CARDINALS[i][1];
      if (this.world.getBlock(nx, y, nz) === Block.WATER) {
        const cell = this.flowMap.get(packFluidKey(nx, y, nz));
        if (!cell || cell.isSource) {
          sources++;
        }
      }
    }
    return sources;
  }

  private findClosestDropSlopeDist(x: number, y: number, z: number, fluidType: Block.WATER | Block.LAVA, maxDepth: number = 3): number {
    if (y <= 0) return 99;
    const below = this.world.getBlock(x, y - 1, z);
    if (below === Block.AIR || below === fluidType || this.isFragile(below)) return 0;

    let best = 99;
    if (maxDepth <= 0) return best;

    for (let i = 0; i < 4; i++) {
      const nx = x + CARDINALS[i][0];
      const nz = z + CARDINALS[i][1];
      const nb = this.world.getBlock(nx, y, nz);
      if (nb === Block.AIR || nb === fluidType || this.isFragile(nb)) {
        const nbBelow = this.world.getBlock(nx, y - 1, nz);
        if (nbBelow === Block.AIR || nbBelow === fluidType || this.isFragile(nbBelow)) {
          return 1;
        }
        if (maxDepth > 1) {
          for (let j = 0; j < 4; j++) {
            const nnx = nx + CARDINALS[j][0];
            const nnz = nz + CARDINALS[j][1];
            if (nnx === x && nnz === z) continue;
            const nnb = this.world.getBlock(nnx, y, nnz);
            if (nnb === Block.AIR || nnb === fluidType || this.isFragile(nnb)) {
              const nnbBelow = this.world.getBlock(nnx, y - 1, nnz);
              if (nnbBelow === Block.AIR || nnbBelow === fluidType || this.isFragile(nnbBelow)) {
                best = Math.min(best, 2);
              }
            }
          }
        }
      }
    }
    return best;
  }

  private processFluidAt(x: number, y: number, z: number, dirtyChunks: Set<Chunk>) {
    if (y < 0 || y >= TerrainGenerator.CHUNK_HEIGHT) return;
    const block = this.world.getBlock(x, y, z);
    const key = packFluidKey(x, y, z);

    // If block is air/fragile, check if neighboring fluid wants to flow into it
    if (block === Block.AIR || this.isFragile(block)) {
      let bestFluid: { type: Block.WATER | Block.LAVA; dist: number; isSource?: boolean } | null = null;

      // 1. Check above (waterfall flowing directly down)
      if (y + 1 < TerrainGenerator.CHUNK_HEIGHT) {
        const aboveBlock = this.world.getBlock(x, y + 1, z);
        if (aboveBlock === Block.WATER || aboveBlock === Block.LAVA) {
          bestFluid = { type: aboveBlock, dist: 1, isSource: false };
        }
      }

      // 2. Check infinite 2x2 water source rule when supported by solid or water underneath
      if (!bestFluid && y > 0 && this.countAdjacentWaterSources(x, y, z) >= 2) {
        const below = this.world.getBlock(x, y - 1, z);
        if (below === Block.WATER || (below !== Block.AIR && below !== Block.LAVA && !this.isFragile(below))) {
          bestFluid = { type: Block.WATER, dist: 0, isSource: true };
        }
      }

      // 3. Check 4 horizontal neighbors if no vertical flow from directly above
      if (!bestFluid) {
        for (let i = 0; i < 4; i++) {
          const nx = x + CARDINALS[i][0];
          const nz = z + CARDINALS[i][1];
          const nb = this.world.getBlock(nx, y, nz);
          if (nb === Block.WATER || nb === Block.LAVA) {
            const nKey = packFluidKey(nx, y, nz);
            const nCell = this.flowMap.get(nKey);
            const nDist = nCell ? nCell.dist : 0;
            const maxDist = nb === Block.WATER ? FluidSimulator.MAX_WATER_DIST : FluidSimulator.MAX_LAVA_DIST;

            if (nDist < maxDist) {
              if (!bestFluid || nDist + 1 < bestFluid.dist) {
                bestFluid = { type: nb, dist: nDist + 1, isSource: false };
              }
            }
          }
        }
      }

      if (bestFluid) {
        if (this.isFragile(block)) {
          const drop = this.getFragileDrop(block);
          if (drop) {
            this.eventPosScratch.set(x + 0.5, y + 0.5, z + 0.5);
            this.onDropItem?.(drop, 1, this.eventPosScratch.clone());
          }
        }

        this.flowMap.set(key, {
          type: bestFluid.type,
          dist: bestFluid.dist,
          isSource: Boolean(bestFluid.isSource),
          x,
          y,
          z
        });
        this.setBlockSilently(x, y, z, bestFluid.type, dirtyChunks);

        if (y - 1 >= 0) this.queueUpdate(x, y - 1, z);
        this.queueUpdate(x + 1, y, z);
        this.queueUpdate(x - 1, y, z);
        this.queueUpdate(x, y, z + 1);
        this.queueUpdate(x, y, z - 1);
      }
      return;
    }

    // If block is water or lava, handle propagation, infinite source promotion, and drainage
    if (block === Block.WATER || block === Block.LAVA) {
      let cell = this.flowMap.get(key);
      if (!cell) {
        cell = { type: block, dist: 0, isSource: true, x, y, z };
        this.flowMap.set(key, cell);
      } else if (cell.x === undefined || cell.y === undefined || cell.z === undefined) {
        cell.x = x;
        cell.y = y;
        cell.z = z;
      }

      // Promote flowing water between >=2 sources into a permanent water source (infinite 2x2 spring)
      if (block === Block.WATER && !cell.isSource && y > 0 && this.countAdjacentWaterSources(x, y, z) >= 2) {
        const below = this.world.getBlock(x, y - 1, z);
        if (below === Block.WATER || (below !== Block.AIR && below !== Block.LAVA && !this.isFragile(below))) {
          cell.dist = 0;
          cell.isSource = true;
        }
      }

      // Check drainage for non-source flowing fluids
      if (!cell.isSource && cell.dist > 0) {
        let hasSourceSupply = false;

        const above = y + 1 < TerrainGenerator.CHUNK_HEIGHT ? this.world.getBlock(x, y + 1, z) : Block.AIR;
        if (above === cell.type) {
          hasSourceSupply = true;
        } else {
          for (let i = 0; i < 4; i++) {
            const nx = x + CARDINALS[i][0];
            const nz = z + CARDINALS[i][1];
            const nb = this.world.getBlock(nx, y, nz);
            if (nb === cell.type) {
              const nCell = this.flowMap.get(packFluidKey(nx, y, nz));
              if (nCell && nCell.dist < cell.dist) {
                hasSourceSupply = true;
                break;
              }
            }
          }
        }

        if (!hasSourceSupply) {
          this.flowMap.delete(key);
          this.setBlockSilently(x, y, z, Block.AIR, dirtyChunks);
          if (y - 1 >= 0) this.queueUpdate(x, y - 1, z);
          this.queueUpdate(x + 1, y, z);
          this.queueUpdate(x - 1, y, z);
          this.queueUpdate(x, y, z + 1);
          this.queueUpdate(x, y, z - 1);
          return;
        }
      }

      // Downward propagation check
      if (y > 0) {
        const below = this.world.getBlock(x, y - 1, z);
        if (below === Block.AIR || this.isFragile(below)) {
          this.queueUpdate(x, y - 1, z);
          return;
        }

        if (cell.type === Block.WATER && below === Block.LAVA) {
          const belowKey = packFluidKey(x, y - 1, z);
          const belowCell = this.flowMap.get(belowKey);
          const isLavaSource = !belowCell || belowCell.isSource;
          const result = isLavaSource ? Block.OBSIDIAN : Block.COBBLESTONE;
          this.flowMap.delete(belowKey);
          this.setBlockSilently(x, y - 1, z, result, dirtyChunks);
          this.eventPosScratch.set(x + 0.5, y - 0.5, z + 0.5);
          this.onExtinguish?.(this.eventPosScratch.clone(), result);
          return;
        }
      }

      // Horizontal spread check (prefers slopes when a drop-off exists nearby, otherwise spreads uniformly)
      const maxDist = cell.type === Block.WATER ? FluidSimulator.MAX_WATER_DIST : FluidSimulator.MAX_LAVA_DIST;
      if (cell.dist < maxDist) {
        let minSlope = 99;
        const slopeScores: number[] = [99, 99, 99, 99];
        for (let i = 0; i < 4; i++) {
          const nx = x + CARDINALS[i][0];
          const nz = z + CARDINALS[i][1];
          const nb = this.world.getBlock(nx, y, nz);
          if (nb === Block.AIR || this.isFragile(nb)) {
            const d = this.findClosestDropSlopeDist(nx, y, nz, cell.type, 2);
            slopeScores[i] = d;
            if (d < minSlope) minSlope = d;
          }
        }

        for (let i = 0; i < 4; i++) {
          const nx = x + CARDINALS[i][0];
          const nz = z + CARDINALS[i][1];
          const nb = this.world.getBlock(nx, y, nz);

          if (cell.type === Block.WATER && nb === Block.LAVA) {
            const nKey = packFluidKey(nx, y, nz);
            this.flowMap.delete(nKey);
            this.setBlockSilently(nx, y, nz, Block.COBBLESTONE, dirtyChunks);
            this.eventPosScratch.set(nx + 0.5, y + 0.5, nz + 0.5);
            this.onExtinguish?.(this.eventPosScratch.clone(), Block.COBBLESTONE);
            continue;
          }

          if (cell.type === Block.LAVA && nb === Block.WATER) {
            const nKey = packFluidKey(nx, y, nz);
            this.flowMap.delete(nKey);
            this.setBlockSilently(nx, y, nz, Block.STONE, dirtyChunks);
            this.eventPosScratch.set(nx + 0.5, y + 0.5, nz + 0.5);
            this.onExtinguish?.(this.eventPosScratch.clone(), Block.STONE);
            continue;
          }

          if (nb === Block.AIR || this.isFragile(nb)) {
            // If a steep cliff/drop is within reach (minSlope < 99), funnel preferentially toward lowest slope(s)
            if (minSlope < 99 && slopeScores[i] > minSlope) {
              continue;
            }
            this.queueUpdate(nx, y, nz);
          }
        }
      }
    }
  }

  private setBlockSilently(x: number, y: number, z: number, block: Block, dirtyChunks: Set<Chunk>) {
    if (y < 0 || y >= TerrainGenerator.CHUNK_HEIGHT) return;
    const { cx, cz, lx, lz } = this.world.worldToChunkCoords(x, z);
    const chunk = this.world.getOrCreateChunk(cx, cz);
    const prevBlock =
      typeof chunk.getBlock === 'function' ? chunk.getBlock(lx, y, lz) : this.world.getBlock(x, y, z);
    if (prevBlock !== block) {
      this.pendingFluidEdits.push({ x: Math.floor(x), y: Math.floor(y), z: Math.floor(z), block });
    }
    chunk.setBlock(lx, y, lz, block);
    dirtyChunks.add(chunk);

    if (lx === 0) {
      const nb = this.world.getChunk(cx - 1, cz);
      if (nb) dirtyChunks.add(nb);
    }
    if (lx === 15) {
      const nb = this.world.getChunk(cx + 1, cz);
      if (nb) dirtyChunks.add(nb);
    }
    if (lz === 0) {
      const nb = this.world.getChunk(cx, cz - 1);
      if (nb) dirtyChunks.add(nb);
    }
    if (lz === 15) {
      const nb = this.world.getChunk(cx, cz + 1);
      if (nb) dirtyChunks.add(nb);
    }
  }

  public getFlowVector(x: number, y: number, z: number, out?: THREE.Vector3): THREE.Vector3 {
    const flow = out ?? new THREE.Vector3(0, 0, 0);
    flow.set(0, 0, 0);
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    if (by < 0 || by >= TerrainGenerator.CHUNK_HEIGHT) {
      return flow;
    }

    const currentBlock = this.world.getBlock(bx, by, bz);
    if (currentBlock !== Block.WATER && currentBlock !== Block.LAVA) {
      return flow;
    }
    const key = packFluidKey(bx, by, bz);
    const cell = this.flowMap.get(key);
    const currentDist = cell ? cell.dist : 0;

    for (let i = 0; i < 4; i++) {
      const dx = CARDINALS[i][0];
      const dz = CARDINALS[i][1];
      const nx = bx + dx;
      const nz = bz + dz;
      const nb = this.world.getBlock(nx, by, nz);
      const nbBelow = by > 0 ? this.world.getBlock(nx, by - 1, nz) : Block.BEDROCK;

      if (nbBelow === Block.AIR || this.isFragile(nbBelow)) {
        flow.x += dx * 3.0;
        flow.z += dz * 3.0;
      } else if (nb === Block.AIR || this.isFragile(nb)) {
        flow.x += dx * 2.0;
        flow.z += dz * 2.0;
      } else if (nb === currentBlock) {
        const nCell = this.flowMap.get(packFluidKey(nx, by, nz));
        const nDist = nCell ? nCell.dist : 0;
        const diff = nDist - currentDist;
        flow.x += dx * diff;
        flow.z += dz * diff;
      }
    }

    const above = by + 1 < TerrainGenerator.CHUNK_HEIGHT ? this.world.getBlock(bx, by + 1, bz) : Block.AIR;
    const below = by > 0 ? this.world.getBlock(bx, by - 1, bz) : Block.BEDROCK;
    if (above === currentBlock || below === Block.AIR || below === currentBlock) {
      flow.y -= 1.0;
    }

    const horizLen = Math.sqrt(flow.x * flow.x + flow.z * flow.z);
    if (horizLen > 0.001) {
      flow.x /= horizLen;
      flow.z /= horizLen;
    }

    if (currentBlock === Block.LAVA) {
      flow.multiplyScalar(0.4);
    }

    return flow;
  }
}
