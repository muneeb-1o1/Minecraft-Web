import { hash2D, hash3D } from './Noise';
import { Block } from './BlockTypes';

export interface StructureGenContext {
  readonly seed: number;
  readonly chunkWidth: number;
  readonly chunkDepth: number;
  readonly chunkHeight: number;
  readonly seaLevel: number;
  getIndex(x: number, y: number, z: number): number;
  setChunkBlockIfInBounds(
    data: Uint8Array,
    chunkStartX: number,
    chunkStartZ: number,
    wx: number,
    wy: number,
    wz: number,
    block: Block,
    onlyIfAir?: boolean
  ): void;
  detailNoise3D(x: number, y: number, z: number): number;
  getHeight(wx: number, wz: number): number;
  isDesertAt(wx: number, wz: number): boolean;
}

export function generateAmethystGeodes(
  ctx: StructureGenContext,
  data: Uint8Array,
  chunkX: number,
  chunkZ: number
): void {
  const startX = chunkX * 16;
  const startZ = chunkZ * 16;

  // Check 3x3 chunk neighborhood for geodes that overlap this chunk
  for (let ncx = chunkX - 1; ncx <= chunkX + 1; ncx++) {
    for (let ncz = chunkZ - 1; ncz <= chunkZ + 1; ncz++) {
      if (hash2D(ncx, ncz, ctx.seed + 31337) > 0.085) continue;

      const gx = ncx * 16 + Math.floor(hash2D(ncx, ncz, ctx.seed + 31338) * 16);
      const gz = ncz * 16 + Math.floor(hash2D(ncx, ncz, ctx.seed + 31339) * 16);
      const gy = 12 + Math.floor(hash2D(ncx, ncz, ctx.seed + 31340) * 20);
      const radius = 4.2 + hash2D(ncx, ncz, ctx.seed + 31341) * 1.8;

      // Fast AABB cull against current chunk
      if (gx + radius < startX || gx - radius >= startX + 16) continue;
      if (gz + radius < startZ || gz - radius >= startZ + 16) continue;

      const rOuterSq = radius * radius;
      const rShellSq = (radius - 1.1) * (radius - 1.1);
      const rInnerSq = (radius - 2.1) * (radius - 2.1);

      const minX = Math.max(0, Math.floor(gx - radius) - startX);
      const maxX = Math.min(15, Math.ceil(gx + radius) - startX);
      const minZ = Math.max(0, Math.floor(gz - radius) - startZ);
      const maxZ = Math.min(15, Math.ceil(gz + radius) - startZ);
      const minY = Math.max(2, Math.floor(gy - radius));
      const maxY = Math.min(40, Math.ceil(gy + radius));

      for (let y = minY; y <= maxY; y++) {
        for (let lz = minZ; lz <= maxZ; lz++) {
          const wz = startZ + lz;
          for (let lx = minX; lx <= maxX; lx++) {
            const wx = startX + lx;
            const dSq = (wx - gx) * (wx - gx) + (y - gy) * (y - gy) + (wz - gz) * (wz - gz);
            if (dSq > rOuterSq) continue;

            const idx = ctx.getIndex(lx, y, lz);
            if (dSq >= rShellSq) {
              data[idx] = Block.BASALT;
            } else if (dSq >= rInnerSq) {
              data[idx] = Block.AMETHYST_BLOCK;
            } else {
              data[idx] = Block.AIR;
              // Place glowing amethyst crystals on inner amethyst shell
              if (dSq >= (radius - 2.8) * (radius - 2.8) && hash3D(wx, y, wz, ctx.seed + 777) > 0.72) {
                data[idx] = Block.AMETHYST_CLUSTER;
              }
            }
          }
        }
      }
    }
  }
}

export function stampOakOrBirchTree(
  ctx: StructureGenContext,
  data: Uint8Array,
  startX: number,
  startZ: number,
  wx: number,
  startY: number,
  wz: number,
  isBirch: boolean
): void {
  const trunkHeight = 5 + (hash2D(wx, wz, ctx.seed + 3001) > 0.65 ? 1 : 0);
  const logBlock = isBirch ? Block.BIRCH_LOG : Block.OAK_LOG;
  const leafBlock = isBirch ? Block.BIRCH_LEAVES : Block.OAK_LEAVES;

  for (let ty = 0; ty < trunkHeight; ty++) {
    ctx.setChunkBlockIfInBounds(data, startX, startZ, wx, startY + ty, wz, logBlock, false);
  }

  const leafStart = startY + trunkHeight - 2;
  for (let ly = 0; ly < 4; ly++) {
    const cy = leafStart + ly;
    const radius = ly >= 2 ? 1 : 2;
    for (let dx = -radius; dx <= radius; dx++) {
      for (let dz = -radius; dz <= radius; dz++) {
        if (radius === 2 && Math.abs(dx) === 2 && Math.abs(dz) === 2) {
          if (hash3D(wx + dx, cy, wz + dz, ctx.seed + 3002) > 0.35) continue;
        }
        ctx.setChunkBlockIfInBounds(data, startX, startZ, wx + dx, cy, wz + dz, leafBlock, true);
      }
    }
  }
}

export function stampCherryTree(
  ctx: StructureGenContext,
  data: Uint8Array,
  startX: number,
  startZ: number,
  wx: number,
  startY: number,
  wz: number
): void {
  const trunkHeight = 5 + Math.floor(hash2D(wx, wz, ctx.seed + 3201) * 2);
  for (let ty = 0; ty < trunkHeight; ty++) {
    ctx.setChunkBlockIfInBounds(data, startX, startZ, wx, startY + ty, wz, Block.CHERRY_LOG, false);
  }

  // Characteristic spreading cherry branch
  const branchDirX = hash2D(wx, wz, ctx.seed + 3202) > 0.5 ? 1 : -1;
  const branchDirZ = hash2D(wx, wz, ctx.seed + 3203) > 0.5 ? 1 : -1;
  ctx.setChunkBlockIfInBounds(data, startX, startZ, wx + branchDirX, startY + trunkHeight - 1, wz, Block.CHERRY_LOG, false);
  ctx.setChunkBlockIfInBounds(data, startX, startZ, wx + branchDirX * 2, startY + trunkHeight, wz, Block.CHERRY_LOG, false);

  // Wide, layered pink blossom canopy
  const canopyCenterY = startY + trunkHeight;
  for (let ly = -1; ly <= 2; ly++) {
    const radius = ly === 2 ? 2 : 3;
    for (let dx = -radius; dx <= radius; dx++) {
      for (let dz = -radius; dz <= radius; dz++) {
        const dist = Math.hypot(dx - branchDirX * 0.5, dz - branchDirZ * 0.25);
        if (dist > radius + 0.3) continue;
        ctx.setChunkBlockIfInBounds(data, startX, startZ, wx + dx, canopyCenterY + ly, wz + dz, Block.CHERRY_LEAVES, true);
      }
    }
  }
  // Hanging blossom fringe
  for (let dx = -2; dx <= 2; dx++) {
    for (let dz = -2; dz <= 2; dz++) {
      if ((Math.abs(dx) === 2 || Math.abs(dz) === 2) && hash3D(wx + dx, canopyCenterY - 2, wz + dz, ctx.seed + 3205) > 0.55) {
        ctx.setChunkBlockIfInBounds(data, startX, startZ, wx + dx, canopyCenterY - 2, wz + dz, Block.CHERRY_LEAVES, true);
      }
    }
  }
}

export function stampSpruceTree(
  ctx: StructureGenContext,
  data: Uint8Array,
  startX: number,
  startZ: number,
  wx: number,
  startY: number,
  wz: number
): void {
  const trunkHeight = 7 + Math.floor(hash2D(wx, wz, ctx.seed + 3401) * 3);
  for (let ty = 0; ty < trunkHeight; ty++) {
    ctx.setChunkBlockIfInBounds(data, startX, startZ, wx, startY + ty, wz, Block.SPRUCE_LOG, false);
  }

  // Conical tiered pine needles
  for (let ly = 2; ly <= trunkHeight + 1; ly++) {
    const cy = startY + ly;
    const fromTop = trunkHeight + 1 - ly;
    let radius = 0;
    if (fromTop === 0) radius = 0;
    else if (fromTop === 1) radius = 1;
    else if (fromTop % 2 === 0) radius = Math.min(3, 1 + Math.floor(fromTop / 3));
    else radius = Math.min(2, Math.floor(fromTop / 2));

    for (let dx = -radius; dx <= radius; dx++) {
      for (let dz = -radius; dz <= radius; dz++) {
        if (radius >= 2 && Math.abs(dx) + Math.abs(dz) > radius + 1) continue;
        ctx.setChunkBlockIfInBounds(data, startX, startZ, wx + dx, cy, wz + dz, Block.SPRUCE_LEAVES, true);
      }
    }
  }
}

export function stampJungleTree(
  ctx: StructureGenContext,
  data: Uint8Array,
  startX: number,
  startZ: number,
  wx: number,
  startY: number,
  wz: number
): void {
  const trunkHeight = 7 + Math.floor(hash2D(wx, wz, ctx.seed + 3601) * 4);
  for (let ty = 0; ty < trunkHeight; ty++) {
    ctx.setChunkBlockIfInBounds(data, startX, startZ, wx, startY + ty, wz, Block.OAK_LOG, false);
  }
  const topY = startY + trunkHeight;
  for (let ly = -2; ly <= 1; ly++) {
    const radius = ly === 1 ? 2 : 3;
    for (let dx = -radius; dx <= radius; dx++) {
      for (let dz = -radius; dz <= radius; dz++) {
        if (Math.hypot(dx, dz) > radius + 0.35) continue;
        ctx.setChunkBlockIfInBounds(data, startX, startZ, wx + dx, topY + ly, wz + dz, Block.OAK_LEAVES, true);
      }
    }
  }
}

export function stampSavannaTree(
  ctx: StructureGenContext,
  data: Uint8Array,
  startX: number,
  startZ: number,
  wx: number,
  startY: number,
  wz: number
): void {
  const trunkHeight = 5 + Math.floor(hash2D(wx, wz, ctx.seed + 3701) * 2);
  const leanX = hash2D(wx, wz, ctx.seed + 3702) > 0.5 ? 1 : -1;
  for (let ty = 0; ty < trunkHeight; ty++) {
    const ox = ty >= 3 ? leanX : 0;
    ctx.setChunkBlockIfInBounds(data, startX, startZ, wx + ox, startY + ty, wz, Block.OAK_LOG, false);
  }
  const cx = wx + leanX;
  const topY = startY + trunkHeight;
  for (let dx = -3; dx <= 3; dx++) {
    for (let dz = -3; dz <= 3; dz++) {
      const d = Math.hypot(dx, dz);
      if (d <= 3.1) {
        ctx.setChunkBlockIfInBounds(data, startX, startZ, cx + dx, topY, wz + dz, Block.OAK_LEAVES, true);
      }
      if (d <= 1.8) {
        ctx.setChunkBlockIfInBounds(data, startX, startZ, cx + dx, topY + 1, wz + dz, Block.OAK_LEAVES, true);
      }
    }
  }
}

export function stampSwampTree(
  ctx: StructureGenContext,
  data: Uint8Array,
  startX: number,
  startZ: number,
  wx: number,
  startY: number,
  wz: number
): void {
  const trunkHeight = 5;
  for (let ty = 0; ty < trunkHeight; ty++) {
    ctx.setChunkBlockIfInBounds(data, startX, startZ, wx, startY + ty, wz, Block.OAK_LOG, false);
  }
  const topY = startY + trunkHeight - 1;
  for (let ly = 0; ly <= 2; ly++) {
    const radius = ly === 2 ? 1 : 2;
    for (let dx = -radius; dx <= radius; dx++) {
      for (let dz = -radius; dz <= radius; dz++) {
        ctx.setChunkBlockIfInBounds(data, startX, startZ, wx + dx, topY + ly, wz + dz, Block.OAK_LEAVES, true);
      }
    }
  }
  for (let dx = -2; dx <= 2; dx++) {
    for (let dz = -2; dz <= 2; dz++) {
      if ((Math.abs(dx) === 2 || Math.abs(dz) === 2) && hash2D(wx + dx, wz + dz, ctx.seed + 3801) > 0.55) {
        ctx.setChunkBlockIfInBounds(data, startX, startZ, wx + dx, topY - 1, wz + dz, Block.OAK_LEAVES, true);
      }
    }
  }
}

export function stampDesertOasis(
  ctx: StructureGenContext,
  data: Uint8Array,
  startX: number,
  startZ: number,
  wx: number,
  baseY: number,
  wz: number
): void {
  for (let dx = -3; dx <= 3; dx++) {
    for (let dz = -3; dz <= 3; dz++) {
      const d = Math.hypot(dx, dz);
      if (d <= 2.2) {
        ctx.setChunkBlockIfInBounds(data, startX, startZ, wx + dx, baseY, wz + dz, Block.WATER, false);
        ctx.setChunkBlockIfInBounds(data, startX, startZ, wx + dx, baseY - 1, wz + dz, Block.SAND, false);
      } else if (d <= 3.4) {
        ctx.setChunkBlockIfInBounds(data, startX, startZ, wx + dx, baseY, wz + dz, Block.GRASS, false);
      }
    }
  }
  // Curved desert palm (oak log + lush oak leaves crown)
  const px = wx + 3;
  const pz = wz;
  for (let ty = 1; ty <= 4; ty++) {
    ctx.setChunkBlockIfInBounds(data, startX, startZ, px, baseY + ty, pz, Block.OAK_LOG, false);
  }
  ctx.setChunkBlockIfInBounds(data, startX, startZ, px - 1, baseY + 5, pz, Block.OAK_LOG, false);
  for (let dx = -2; dx <= 2; dx++) {
    for (let dz = -2; dz <= 2; dz++) {
      if (Math.abs(dx) === 2 && Math.abs(dz) === 2) continue;
      ctx.setChunkBlockIfInBounds(data, startX, startZ, px - 1 + dx, baseY + 6, pz + dz, Block.OAK_LEAVES, true);
    }
  }
}

// Procedural Village Blacksmith Workshop
function generateBlacksmith(
  ctx: StructureGenContext,
  data: Uint8Array,
  startX: number,
  floorY: number,
  startZ: number
): void {
  const w = 5;
  const d = 5;
  const h = 4;
  if (floorY + h + 2 >= ctx.chunkHeight) return;

  for (let x = 0; x < w; x++) {
    for (let z = 0; z < d; z++) {
      data[ctx.getIndex(startX + x, floorY, startZ + z)] = Block.COBBLESTONE;
    }
  }

  for (let y = 1; y <= h; y++) {
    for (let x = 0; x < w; x++) {
      for (let z = 0; z < d; z++) {
        const isEdge = x === 0 || x === w - 1 || z === 0 || z === d - 1;
        const isCorner = (x === 0 || x === w - 1) && (z === 0 || z === d - 1);

        if (isCorner) {
          data[ctx.getIndex(startX + x, floorY + y, startZ + z)] = Block.OAK_LOG;
        } else if (isEdge) {
          if (z === 0 && x === 2 && (y === 1 || y === 2)) {
            data[ctx.getIndex(startX + x, floorY + y, startZ + z)] = Block.AIR;
          } else if (y === 2 && (x === 0 || x === w - 1)) {
            data[ctx.getIndex(startX + x, floorY + y, startZ + z)] = Block.GLASS;
          } else {
            data[ctx.getIndex(startX + x, floorY + y, startZ + z)] = Block.COBBLESTONE;
          }
        } else {
          data[ctx.getIndex(startX + x, floorY + y, startZ + z)] = Block.AIR;
        }
      }
    }
  }

  for (let x = 0; x < w; x++) {
    for (let z = 0; z < d; z++) {
      data[ctx.getIndex(startX + x, floorY + h + 1, startZ + z)] = Block.COBBLESTONE;
    }
  }

  data[ctx.getIndex(startX + 1, floorY + 1, startZ + d - 2)] = Block.FURNACE;
  data[ctx.getIndex(startX + 2, floorY + 1, startZ + d - 2)] = Block.FURNACE;
  data[ctx.getIndex(startX + w - 2, floorY + 1, startZ + d - 2)] = Block.CHEST;
  data[ctx.getIndex(startX + w - 2, floorY + 1, startZ + 1)] = Block.CRAFTING_TABLE;
  data[ctx.getIndex(startX + 2, floorY + 3, startZ + d - 2)] = Block.TORCH;
  data[ctx.getIndex(startX + 2, floorY + 2, startZ - 1)] = Block.LANTERN;
}

// Procedural Village Cottage
function generateVillageCottage(
  ctx: StructureGenContext,
  data: Uint8Array,
  startX: number,
  floorY: number,
  startZ: number
): void {
  const w = 6;
  const d = 6;
  const h = 4;
  if (floorY + h + 2 >= ctx.chunkHeight) return;

  for (let x = 0; x < w; x++) {
    for (let z = 0; z < d; z++) {
      data[ctx.getIndex(startX + x, floorY, startZ + z)] = Block.COBBLESTONE;
    }
  }

  for (let y = 1; y <= h; y++) {
    for (let x = 0; x < w; x++) {
      for (let z = 0; z < d; z++) {
        const isEdge = x === 0 || x === w - 1 || z === 0 || z === d - 1;
        const isCorner = (x === 0 || x === w - 1) && (z === 0 || z === d - 1);

        if (isCorner) {
          data[ctx.getIndex(startX + x, floorY + y, startZ + z)] = Block.OAK_LOG;
        } else if (isEdge) {
          if (z === 0 && (x === 2 || x === 3) && (y === 1 || y === 2)) {
            data[ctx.getIndex(startX + x, floorY + y, startZ + z)] = Block.AIR;
          } else if (y === 2 && ((z === d - 1 && x === 2) || (x === 0 && z === 2) || (x === w - 1 && z === 2))) {
            data[ctx.getIndex(startX + x, floorY + y, startZ + z)] = Block.GLASS;
          } else {
            data[ctx.getIndex(startX + x, floorY + y, startZ + z)] = Block.OAK_PLANKS;
          }
        } else {
          data[ctx.getIndex(startX + x, floorY + y, startZ + z)] = Block.AIR;
        }
      }
    }
  }

  for (let x = 0; x < w; x++) {
    for (let z = 0; z < d; z++) {
      data[ctx.getIndex(startX + x, floorY + h + 1, startZ + z)] = Block.OAK_PLANKS;
    }
  }

  data[ctx.getIndex(startX + 1, floorY + 1, startZ + d - 2)] = Block.CRAFTING_TABLE;
  data[ctx.getIndex(startX + w - 2, floorY + 1, startZ + d - 2)] = Block.BOOKSHELF;
  data[ctx.getIndex(startX + 2, floorY + 3, startZ + d - 2)] = Block.TORCH;
}

// Procedural Village Well (Town Center)
function generateVillageWell(
  ctx: StructureGenContext,
  data: Uint8Array,
  startX: number,
  floorY: number,
  startZ: number
): void {
  const size = 5;
  if (floorY + 5 >= ctx.chunkHeight) return;

  for (let x = -1; x <= size; x++) {
    for (let z = -1; z <= size; z++) {
      const lx = startX + x;
      const lz = startZ + z;
      if (lx >= 0 && lx < 16 && lz >= 0 && lz < 16) {
        data[ctx.getIndex(lx, floorY, lz)] = Block.GRAVEL;
      }
    }
  }

  for (let x = 0; x < size; x++) {
    for (let z = 0; z < size; z++) {
      const isBorder = x === 0 || x === size - 1 || z === 0 || z === size - 1;
      if (isBorder) {
        data[ctx.getIndex(startX + x, floorY + 1, startZ + z)] = Block.COBBLESTONE;
      } else {
        data[ctx.getIndex(startX + x, floorY, startZ + z)] = Block.WATER;
        data[ctx.getIndex(startX + x, floorY + 1, startZ + z)] = Block.WATER;
      }
    }
  }

  const corners = [[0, 0], [size - 1, 0], [0, size - 1], [size - 1, size - 1]];
  for (const [cx, cz] of corners) {
    data[ctx.getIndex(startX + cx, floorY + 2, startZ + cz)] = Block.OAK_LOG;
    data[ctx.getIndex(startX + cx, floorY + 3, startZ + cz)] = Block.OAK_LOG;
  }

  for (let x = 0; x < size; x++) {
    for (let z = 0; z < size; z++) {
      data[ctx.getIndex(startX + x, floorY + 4, startZ + z)] = Block.COBBLESTONE;
    }
  }
  data[ctx.getIndex(startX + 2, floorY + 3, startZ + 2)] = Block.LANTERN;
}

// Procedural Wheat Farm Plot (5x5)
function generateWheatFarm(
  ctx: StructureGenContext,
  data: Uint8Array,
  startX: number,
  floorY: number,
  startZ: number
): void {
  if (startX + 5 >= 16 || startZ + 5 >= 16 || floorY + 2 >= ctx.chunkHeight) return;

  for (let x = 0; x < 5; x++) {
    for (let z = 0; z < 5; z++) {
      const isBorder = x === 0 || x === 4 || z === 0 || z === 4;
      const isCenterChannel = z === 2;

      if (isBorder) {
        data[ctx.getIndex(startX + x, floorY, startZ + z)] = Block.OAK_LOG;
      } else if (isCenterChannel) {
        data[ctx.getIndex(startX + x, floorY, startZ + z)] = Block.WATER;
      } else {
        data[ctx.getIndex(startX + x, floorY, startZ + z)] = Block.FARMLAND;
        data[ctx.getIndex(startX + x, floorY + 1, startZ + z)] = Block.WHEAT_CROP;
      }
    }
  }
}

// Continuous cross-chunk Abandoned Mineshaft network
export function generateMineshaftNetwork(
  ctx: StructureGenContext,
  data: Uint8Array,
  chunkX: number,
  chunkZ: number
): void {
  // Use continuous mineshaft grid cells (every 6 chunks = 96 blocks) so tunnels continue seamlessly across chunks!
  const period = 6;
  const cellX = Math.floor(chunkX / period);
  const cellZ = Math.floor(chunkZ / period);
  const localCX = ((chunkX % period) + period) % period;
  const localCZ = ((chunkZ % period) + period) % period;

  // Only activate certain cells deterministically, plus guarantee one near spawn (cell 0,0)
  const isCellActive = (cellX === 0 && cellZ === 0) || hash2D(cellX, cellZ, ctx.seed + 6101) < 0.45;
  if (!isCellActive) return;

  const onNSLine = localCX === 2 && localCZ >= 1 && localCZ <= 4;
  const onEWLine = localCZ === 2 && localCX >= 1 && localCX <= 4;
  if (!onNSLine && !onEWLine) return;

  const floorY = 22;

  if (onNSLine) {
    for (let z = 0; z < 16; z++) {
      for (let x = 7; x <= 9; x++) {
        for (let y = floorY + 1; y <= floorY + 3; y++) {
          data[ctx.getIndex(x, y, z)] = Block.AIR;
        }
        if (data[ctx.getIndex(x, floorY, z)] !== Block.LAVA) {
          data[ctx.getIndex(x, floorY, z)] = (z + x) % 3 === 0 ? Block.COBBLESTONE : Block.OAK_PLANKS;
        }
      }
      if (z % 6 !== 3) {
        data[ctx.getIndex(8, floorY + 1, z)] = Block.RAIL;
      }
      if (z === 2 || z === 6 || z === 10 || z === 14) {
        data[ctx.getIndex(7, floorY + 1, z)] = Block.OAK_FENCE;
        data[ctx.getIndex(7, floorY + 2, z)] = Block.OAK_FENCE;
        data[ctx.getIndex(9, floorY + 1, z)] = Block.OAK_FENCE;
        data[ctx.getIndex(9, floorY + 2, z)] = Block.OAK_FENCE;
        data[ctx.getIndex(7, floorY + 3, z)] = Block.OAK_PLANKS;
        data[ctx.getIndex(8, floorY + 3, z)] = Block.OAK_PLANKS;
        data[ctx.getIndex(9, floorY + 3, z)] = Block.OAK_PLANKS;
        data[ctx.getIndex(8, floorY + 4, z)] = Block.OAK_PLANKS;
        if (z === 6) {
          data[ctx.getIndex(7, floorY + 3, z - 1)] = Block.TORCH;
        }
      }
      if (z === 3 || z === 11) data[ctx.getIndex(7, floorY + 3, z)] = Block.COBWEB;
      if (z === 1 || z === 9) data[ctx.getIndex(9, floorY + 3, z)] = Block.COBWEB;
    }
  }

  if (onEWLine) {
    for (let x = 0; x < 16; x++) {
      if (!onNSLine || x < 7 || x > 9) {
        for (let z = 7; z <= 9; z++) {
          for (let y = floorY + 1; y <= floorY + 3; y++) {
            data[ctx.getIndex(x, y, z)] = Block.AIR;
          }
          if (data[ctx.getIndex(x, floorY, z)] !== Block.LAVA) {
            data[ctx.getIndex(x, floorY, z)] = Block.OAK_PLANKS;
          }
        }
        if (x % 5 !== 2) {
          data[ctx.getIndex(x, floorY + 1, 8)] = Block.RAIL;
        }
        if (x === 3 || x === 13) {
          data[ctx.getIndex(x, floorY + 1, 7)] = Block.OAK_FENCE;
          data[ctx.getIndex(x, floorY + 2, 7)] = Block.OAK_FENCE;
          data[ctx.getIndex(x, floorY + 1, 9)] = Block.OAK_FENCE;
          data[ctx.getIndex(x, floorY + 2, 9)] = Block.OAK_FENCE;
          data[ctx.getIndex(x, floorY + 3, 7)] = Block.OAK_PLANKS;
          data[ctx.getIndex(x, floorY + 3, 8)] = Block.OAK_PLANKS;
          data[ctx.getIndex(x, floorY + 3, 9)] = Block.OAK_PLANKS;
        }
        if (x === 2 || x === 12) {
          data[ctx.getIndex(x, floorY + 3, 7)] = Block.COBWEB;
        }
      }
    }
  }

  // Loot chest alcove at intersection chunk (localCX === 2 && localCZ === 2)
  if (onNSLine && onEWLine) {
    data[ctx.getIndex(5, floorY, 8)] = Block.OAK_PLANKS;
    data[ctx.getIndex(5, floorY + 1, 8)] = Block.CHEST;
    data[ctx.getIndex(5, floorY + 2, 8)] = Block.TORCH;
    data[ctx.getIndex(5, floorY + 1, 9)] = Block.COBWEB;
    data[ctx.getIndex(6, floorY + 1, 9)] = Block.COBWEB;
    data[ctx.getIndex(5, floorY + 1, 7)] = Block.COBBLESTONE;
  }
}

// Subterranean cave decorations: stalactites, dripstone accents, exposed ore veins, cavern mushrooms
export function decorateCaveFeatures(
  ctx: StructureGenContext,
  data: Uint8Array,
  startX: number,
  startZ: number
): void {
  for (let x = 1; x < 15; x++) {
    for (let z = 1; z < 15; z++) {
      const worldX = startX + x;
      const worldZ = startZ + z;

      for (let y = 2; y <= 44; y++) {
        const b = data[ctx.getIndex(x, y, z)];

        if (b === Block.AIR) {
          const above = data[ctx.getIndex(x, y + 1, z)];
          const below = data[ctx.getIndex(x, y - 1, z)];

          if ((above === Block.STONE || above === Block.DEEPSLATE || above === Block.DRIPSTONE_BLOCK) && y > 10) {
            const dripNoise = ctx.detailNoise3D(worldX * 0.32 + 80, y * 0.32, worldZ * 0.32 + 80);
            if (dripNoise > 0.64) {
              data[ctx.getIndex(x, y, z)] = Block.DRIPSTONE_BLOCK;
              if (dripNoise > 0.80 && y > 12 && data[ctx.getIndex(x, y - 1, z)] === Block.AIR) {
                data[ctx.getIndex(x, y - 1, z)] = Block.DRIPSTONE_BLOCK;
              }
            }
          }

          if ((below === Block.STONE || below === Block.DEEPSLATE) && y > 10 && y < 38) {
            const stalagNoise = ctx.detailNoise3D(worldX * 0.32 - 80, y * 0.32, worldZ * 0.32 - 80);
            if (stalagNoise > 0.68) {
              data[ctx.getIndex(x, y, z)] = Block.DRIPSTONE_BLOCK;
            }
          }

          if ((below === Block.STONE || below === Block.DEEPSLATE || below === Block.DIRT || below === Block.GRAVEL) && y >= 8 && y <= 34) {
            const shroomNoise = ctx.detailNoise3D(worldX * 0.28 + 150, y * 0.28, worldZ * 0.28 + 150);
            if (shroomNoise > 0.72) {
              data[ctx.getIndex(x, y, z)] = shroomNoise > 0.84 ? Block.RED_MUSHROOM : Block.BROWN_MUSHROOM;
            }
          }
        } else if ((b === Block.STONE || b === Block.DEEPSLATE) && y >= 6 && y <= 42) {
          const hasAdjacentAir =
            data[ctx.getIndex(x + 1, y, z)] === Block.AIR ||
            data[ctx.getIndex(x - 1, y, z)] === Block.AIR ||
            data[ctx.getIndex(x, y, z + 1)] === Block.AIR ||
            data[ctx.getIndex(x, y, z - 1)] === Block.AIR ||
            data[ctx.getIndex(x, y + 1, z)] === Block.AIR ||
            data[ctx.getIndex(x, y - 1, z)] === Block.AIR;

          if (hasAdjacentAir) {
            const veinNoise = ctx.detailNoise3D(worldX * 0.22, y * 0.22, worldZ * 0.22);
            if (veinNoise > 0.58) {
              if (y <= 14 && veinNoise > 0.78) {
                data[ctx.getIndex(x, y, z)] = Block.DIAMOND_ORE;
              } else if (y <= 22 && veinNoise > 0.72) {
                data[ctx.getIndex(x, y, z)] = Block.REDSTONE_ORE;
              } else if (y <= 32 && veinNoise > 0.68) {
                data[ctx.getIndex(x, y, z)] = Block.GOLD_ORE;
              } else if (veinNoise > 0.65) {
                data[ctx.getIndex(x, y, z)] = Block.COPPER_ORE;
              } else if (veinNoise > 0.62) {
                data[ctx.getIndex(x, y, z)] = Block.IRON_ORE;
              } else {
                data[ctx.getIndex(x, y, z)] = Block.COAL_ORE;
              }
            }
          }
        }
      }
    }
  }
}

// Cross-chunk Underground Monster Dungeons (cobble chamber, center Spawner, corner Chests)
export function generateMonsterDungeons(
  ctx: StructureGenContext,
  data: Uint8Array,
  chunkX: number,
  chunkZ: number
): void {
  const startX = chunkX * ctx.chunkWidth;
  const startZ = chunkZ * ctx.chunkDepth;

  for (let cx = chunkX - 1; cx <= chunkX + 1; cx++) {
    for (let cz = chunkZ - 1; cz <= chunkZ + 1; cz++) {
      const modX = ((cx % 5) + 5) % 5;
      const modZ = ((cz % 5) + 5) % 5;
      if (modX !== 2 || modZ !== 2) continue;

      const centerX = cx * 16 + 8;
      const centerZ = cz * 16 + 8;
      const baseY = 20 + Math.floor(hash2D(cx, cz, ctx.seed + 8811) * 14);

      for (let dx = -3; dx <= 3; dx++) {
        for (let dz = -3; dz <= 3; dz++) {
          for (let dy = 0; dy <= 4; dy++) {
            const isBoundaryX = Math.abs(dx) === 3;
            const isBoundaryZ = Math.abs(dz) === 3;
            const isWall = isBoundaryX || isBoundaryZ;
            if (dy === 0 || dy === 4 || isWall) {
              const isMossyAccent = ((cx * 7 + dx * 3 + dy + dz * 5) & 3) === 0;
              const block = isMossyAccent ? Block.STONE : Block.COBBLESTONE;
              ctx.setChunkBlockIfInBounds(data, startX, startZ, centerX + dx, baseY + dy, centerZ + dz, block, false);
            } else {
              ctx.setChunkBlockIfInBounds(data, startX, startZ, centerX + dx, baseY + dy, centerZ + dz, Block.AIR, false);
            }
          }
        }
      }

      // Center Monster Spawner + loot chests + dungeon torches
      ctx.setChunkBlockIfInBounds(data, startX, startZ, centerX, baseY + 1, centerZ, Block.SPAWNER, false);
      ctx.setChunkBlockIfInBounds(data, startX, startZ, centerX - 2, baseY + 1, centerZ - 2, Block.CHEST, false);
      ctx.setChunkBlockIfInBounds(data, startX, startZ, centerX + 2, baseY + 1, centerZ + 2, Block.CHEST, false);
      ctx.setChunkBlockIfInBounds(data, startX, startZ, centerX - 2, baseY + 2, centerZ + 2, Block.TORCH, false);
      ctx.setChunkBlockIfInBounds(data, startX, startZ, centerX + 2, baseY + 2, centerZ - 2, Block.TORCH, false);
    }
  }
}

// Cross-chunk Sandstone Desert Temples with Terracotta emblem & hidden 4-chest treasure vault
export function generateDesertTemples(
  ctx: StructureGenContext,
  data: Uint8Array,
  chunkX: number,
  chunkZ: number
): void {
  const startX = chunkX * ctx.chunkWidth;
  const startZ = chunkZ * ctx.chunkDepth;

  for (let cx = chunkX - 1; cx <= chunkX + 1; cx++) {
    for (let cz = chunkZ - 1; cz <= chunkZ + 1; cz++) {
      if (Math.abs(cx) < 2 && Math.abs(cz) < 2) continue;
      const modX = ((cx % 8) + 8) % 8;
      const modZ = ((cz % 8) + 8) % 8;
      if (modX !== 3 || modZ !== 3) continue;

      const centerX = cx * 16 + 8;
      const centerZ = cz * 16 + 8;
      if (!ctx.isDesertAt(centerX, centerZ)) continue;

      const surfaceY = ctx.getHeight(centerX, centerZ);
      if (surfaceY < ctx.seaLevel + 2 || surfaceY >= ctx.chunkHeight - 18) continue;

      const floorY = surfaceY;

      // Solid foundation + outer sandstone enclosure (13x13 pyramid stepped inward)
      for (let dx = -6; dx <= 6; dx++) {
        for (let dz = -6; dz <= 6; dz++) {
          for (let yOff = -8; yOff <= 0; yOff++) {
            ctx.setChunkBlockIfInBounds(data, startX, startZ, centerX + dx, floorY + yOff, centerZ + dz, Block.SANDSTONE, false);
          }
        }
      }

      // Stepped pyramid facade & interior atrium
      for (let tier = 0; tier <= 5; tier++) {
        const half = 6 - tier;
        const py = floorY + 1 + tier;
        for (let dx = -half; dx <= half; dx++) {
          for (let dz = -half; dz <= half; dz++) {
            const onShell = Math.abs(dx) === half || Math.abs(dz) === half || tier === 5;
            if (onShell) {
              const isEmblem = tier >= 1 && tier <= 3 && (dx === 0 || dz === 0);
              ctx.setChunkBlockIfInBounds(
                data,
                startX,
                startZ,
                centerX + dx,
                py,
                centerZ + dz,
                isEmblem ? Block.TERRACOTTA : Block.SANDSTONE,
                false
              );
            } else {
              ctx.setChunkBlockIfInBounds(data, startX, startZ, centerX + dx, py, centerZ + dz, Block.AIR, false);
            }
          }
        }
      }

      // Front archway doorway
      for (let dy = 1; dy <= 3; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          ctx.setChunkBlockIfInBounds(data, startX, startZ, centerX + dx, floorY + dy, centerZ + 6, Block.AIR, false);
        }
      }

      // Subterranean treasure vault below center Terracotta capstone
      ctx.setChunkBlockIfInBounds(data, startX, startZ, centerX, floorY, centerZ, Block.TERRACOTTA, false);
      ctx.setChunkBlockIfInBounds(data, startX, startZ, centerX + 1, floorY, centerZ, Block.TERRACOTTA, false);
      ctx.setChunkBlockIfInBounds(data, startX, startZ, centerX - 1, floorY, centerZ, Block.TERRACOTTA, false);
      ctx.setChunkBlockIfInBounds(data, startX, startZ, centerX, floorY, centerZ + 1, Block.TERRACOTTA, false);
      ctx.setChunkBlockIfInBounds(data, startX, startZ, centerX, floorY, centerZ - 1, Block.TERRACOTTA, false);

      for (let vy = floorY - 6; vy <= floorY - 1; vy++) {
        for (let dx = -2; dx <= 2; dx++) {
          for (let dz = -2; dz <= 2; dz++) {
            ctx.setChunkBlockIfInBounds(data, startX, startZ, centerX + dx, vy, centerZ + dz, Block.AIR, false);
          }
        }
      }
      const vaultY = floorY - 6;
      ctx.setChunkBlockIfInBounds(data, startX, startZ, centerX, vaultY, centerZ, Block.TNT, false);
      ctx.setChunkBlockIfInBounds(data, startX, startZ, centerX + 2, vaultY, centerZ, Block.CHEST, false);
      ctx.setChunkBlockIfInBounds(data, startX, startZ, centerX - 2, vaultY, centerZ, Block.CHEST, false);
      ctx.setChunkBlockIfInBounds(data, startX, startZ, centerX, vaultY, centerZ + 2, Block.CHEST, false);
      ctx.setChunkBlockIfInBounds(data, startX, startZ, centerX, vaultY, centerZ - 2, Block.CHEST, false);
      ctx.setChunkBlockIfInBounds(data, startX, startZ, centerX + 1, floorY + 2, centerZ + 5, Block.TORCH, false);
      ctx.setChunkBlockIfInBounds(data, startX, startZ, centerX - 1, floorY + 2, centerZ + 5, Block.TORCH, false);
    }
  }
}

// Deterministic cross-chunk Nether Fortresses (viaduct bridges, Blaze Spawner keep, Nether Wart alcove & chests)
export function generateNetherFortresses(
  ctx: StructureGenContext,
  data: Uint8Array,
  chunkX: number,
  chunkZ: number
): void {
  const regionX = Math.floor(chunkX / 6);
  const regionZ = Math.floor(chunkZ / 6);
  const isNearOrigin = regionX === 0 && regionZ === 0;
  if (!isNearOrigin && hash2D(regionX, regionZ, ctx.seed + 9173) > 0.55) {
    return;
  }

  const localCX = chunkX - regionX * 6;
  const localCZ = chunkZ - regionZ * 6;
  const onNSBridge = localCX === 2;
  const onEWBridge = localCZ === 2;
  if (!onNSBridge && !onEWBridge) return;

  const BRIDGE_Y = 44;

  if (onNSBridge) {
    for (let z = 0; z < 16; z++) {
      for (let x = 5; x <= 11; x++) {
        data[ctx.getIndex(x, BRIDGE_Y, z)] = Block.NETHER_BRICKS;
        for (let dy = 1; dy <= 5; dy++) {
          data[ctx.getIndex(x, BRIDGE_Y + dy, z)] = Block.AIR;
        }
        if (x === 5 || x === 11) {
          data[ctx.getIndex(x, BRIDGE_Y + 1, z)] = Block.NETHER_BRICK_FENCE;
        }
      }
    }
    // Massive support arches down into magma/netherrack
    if (localCZ % 2 === 0) {
      for (let py = 16; py < BRIDGE_Y; py++) {
        for (const px of [5, 6, 10, 11]) {
          data[ctx.getIndex(px, py, 7)] = Block.NETHER_BRICKS;
          data[ctx.getIndex(px, py, 8)] = Block.NETHER_BRICKS;
        }
      }
    }
  }

  if (onEWBridge) {
    for (let x = 0; x < 16; x++) {
      for (let z = 5; z <= 11; z++) {
        data[ctx.getIndex(x, BRIDGE_Y, z)] = Block.NETHER_BRICKS;
        for (let dy = 1; dy <= 5; dy++) {
          data[ctx.getIndex(x, BRIDGE_Y + dy, z)] = Block.AIR;
        }
        if (z === 5 || z === 11) {
          data[ctx.getIndex(x, BRIDGE_Y + 1, z)] = Block.NETHER_BRICK_FENCE;
        }
      }
    }
    if (localCX % 2 === 0) {
      for (let py = 16; py < BRIDGE_Y; py++) {
        for (const pz of [5, 6, 10, 11]) {
          data[ctx.getIndex(7, py, pz)] = Block.NETHER_BRICKS;
          data[ctx.getIndex(8, py, pz)] = Block.NETHER_BRICKS;
        }
      }
    }
  }

  // Fortress Intersection Keep: Blaze Spawner Arena + Nether Wart Alcove + Fortress Chests
  if (onNSBridge && onEWBridge) {
    for (let x = 2; x <= 13; x++) {
      for (let z = 2; z <= 13; z++) {
        data[ctx.getIndex(x, BRIDGE_Y, z)] = Block.NETHER_BRICKS;
        for (let dy = 1; dy <= 6; dy++) {
          data[ctx.getIndex(x, BRIDGE_Y + dy, z)] = Block.AIR;
        }
        const isRim = x === 2 || x === 13 || z === 2 || z === 13;
        if (isRim && !(x >= 6 && x <= 10) && !(z >= 6 && z <= 10)) {
          data[ctx.getIndex(x, BRIDGE_Y + 1, z)] = Block.NETHER_BRICK_FENCE;
        }
      }
    }

    // Central Blaze Spawner dais
    for (let x = 6; x <= 10; x++) {
      for (let z = 6; z <= 10; z++) {
        data[ctx.getIndex(x, BRIDGE_Y + 1, z)] = Block.NETHER_BRICKS;
      }
    }
    data[ctx.getIndex(8, BRIDGE_Y + 2, 8)] = Block.SPAWNER;

    // Soul Sand & Nether Wart garden corner
    for (let x = 3; x <= 4; x++) {
      for (let z = 11; z <= 12; z++) {
        data[ctx.getIndex(x, BRIDGE_Y, z)] = Block.SOUL_SAND;
        data[ctx.getIndex(x, BRIDGE_Y + 1, z)] = Block.NETHER_WART_BLOCK;
      }
    }

    // Fortress Treasure Chests
    data[ctx.getIndex(3, BRIDGE_Y + 1, 3)] = Block.CHEST;
    data[ctx.getIndex(12, BRIDGE_Y + 1, 3)] = Block.CHEST;
  }
}

// Generate a full thriving village settlement at spawn chunk (1, 0)
export function generateSpawnVillage(
  ctx: StructureGenContext,
  data: Uint8Array,
  floorY: number
): void {
  for (let x = 0; x < 16; x++) {
    for (let z = 0; z < 16; z++) {
      for (let y = floorY + 1; y < Math.min(floorY + 10, ctx.chunkHeight); y++) {
        data[ctx.getIndex(x, y, z)] = Block.AIR;
      }
      for (let y = Math.max(1, floorY - 6); y <= floorY; y++) {
        data[ctx.getIndex(x, y, z)] = y === floorY ? Block.GRASS : Block.DIRT;
      }
    }
  }

  for (let i = 0; i < 16; i++) {
    data[ctx.getIndex(7, floorY, i)] = Block.GRAVEL;
    data[ctx.getIndex(8, floorY, i)] = Block.GRAVEL;
    data[ctx.getIndex(i, floorY, 7)] = Block.GRAVEL;
    data[ctx.getIndex(i, floorY, 8)] = Block.GRAVEL;
  }

  // Warm lanterns & campfires at village plaza
  const lamps = [[6, 6], [9, 6], [6, 9], [9, 9]];
  for (const [lx, lz] of lamps) {
    data[ctx.getIndex(lx, floorY + 1, lz)] = Block.OAK_FENCE;
    data[ctx.getIndex(lx, floorY + 2, lz)] = Block.OAK_FENCE;
    data[ctx.getIndex(lx, floorY + 3, lz)] = Block.LANTERN;
  }
  data[ctx.getIndex(7, floorY + 1, 8)] = Block.CAMPFIRE;

  generateVillageCottage(ctx, data, 1, floorY, 1);
  generateVillageWell(ctx, data, 10, floorY, 1);
  generateWheatFarm(ctx, data, 1, floorY, 10);
  generateBlacksmith(ctx, data, 10, floorY, 10);
}
