import { Block, BLOCK_DEFS } from './BlockTypes';
import { TerrainGenerator } from './TerrainGenerator';

export interface NeighborChunkLightData {
  nx?: Uint8Array; // cx - 1, cz
  px?: Uint8Array; // cx + 1, cz
  nz?: Uint8Array; // cx, cz - 1
  pz?: Uint8Array; // cx, cz + 1
  nxLight?: Uint8Array;
  pxLight?: Uint8Array;
  nzLight?: Uint8Array;
  pzLight?: Uint8Array;
  nxRgbLight?: Uint16Array;
  pxRgbLight?: Uint16Array;
  nzRgbLight?: Uint16Array;
  pzRgbLight?: Uint16Array;
  nxEdge?: Uint8Array; // 2048 ([z * H + y])
  pxEdge?: Uint8Array;
  nzEdge?: Uint8Array; // 2048 ([x * H + y])
  pzEdge?: Uint8Array;
  nxEdgeLight?: Uint8Array;
  pxEdgeLight?: Uint8Array;
  nzEdgeLight?: Uint8Array;
  pzEdgeLight?: Uint8Array;
  nxEdgeRgbLight?: Uint16Array;
  pxEdgeRgbLight?: Uint16Array;
  nzEdgeRgbLight?: Uint16Array;
  pzEdgeRgbLight?: Uint16Array;
}

const W = TerrainGenerator.CHUNK_WIDTH;   // 16
const H = TerrainGenerator.CHUNK_HEIGHT;  // 128
const D = TerrainGenerator.CHUNK_DEPTH;   // 16
const CHUNK_VOL = W * H * D;              // 32768
const X_EDGE_LEN = H * D;                 // 2048
const Z_EDGE_LEN = W * H;                 // 2048

// Padded 18 x 128 x 18 volume for seamless cross-chunk sky & block light propagation
const PW = W + 2; // 18
const PD = D + 2; // 18
const PAD_VOL = PW * H * PD; // 41472

// Reusable scratch buffers in worker/module scope to minimize GC allocations
const padBlocks = new Uint8Array(PAD_VOL);
const padSky = new Uint8Array(PAD_VOL);
const padBlkR = new Uint8Array(PAD_VOL);
const padBlkG = new Uint8Array(PAD_VOL);
const padBlkB = new Uint8Array(PAD_VOL);
const seedList = new Int32Array(PAD_VOL);
const bfsQueue = new Int32Array(PAD_VOL * 2);

/**
 * Returns 4-bit-per-channel `[R, G, B]` emitter levels (0..15) whose max equals `BLOCK_DEFS[blockId].luminance`.
 */
export function getBlockLightRGB(blockId: number): [number, number, number] {
  const lum = BLOCK_DEFS[blockId]?.luminance ?? 0;
  if (lum <= 0) return [0, 0, 0];
  switch (blockId) {
    case Block.SEA_LANTERN:
      return [5, 14, 15]; // cool cyan-aquamarine
    case Block.REDSTONE_TORCH:
      return [11, 2, 2]; // crimson ruby
    case Block.REDSTONE_ORE:
      return [9, 2, 2];
    case Block.REDSTONE_WIRE:
      return [7, 1, 1];
    case Block.AMETHYST_CLUSTER:
      return [9, 5, 10]; // mystic violet
    case Block.END_CRYSTAL:
      return [14, 7, 15]; // crystal magenta-violet
    case Block.PORTAL:
      return [10, 4, 11]; // Nether portal violet
    case Block.END_PORTAL:
      return [6, 13, 15]; // arcane teal-indigo
    case Block.ENCHANTING_TABLE:
      return [5, 6, 7];
    case Block.LAVA:
      return [15, 6, 2]; // molten ember orange
    case Block.GLOWSTONE:
      return [15, 13, 6]; // warm golden glow
    case Block.REDSTONE_LAMP_LIT:
      return [15, 12, 6];
    case Block.TORCH:
      return [14, 9, 4]; // warm torchlight amber
    default:
      return [lum, Math.max(0, Math.round(lum * 0.65)), Math.max(0, Math.round(lum * 0.28))];
  }
}

const SKY_ATTENUATION_BLOCKS = new Set<number>([
  Block.WATER,
  Block.ICE,
  Block.PACKED_ICE,
  Block.OAK_LEAVES,
  Block.BIRCH_LEAVES,
  Block.CHERRY_LEAVES,
  Block.SPRUCE_LEAVES,
  Block.COBWEB,
  Block.KELP,
  Block.SEAGRASS
]);

function getPadIndex(px: number, y: number, pz: number): number {
  return (y * PD + pz) * PW + px;
}

function getChunkIndex(x: number, y: number, z: number): number {
  return (y * D + z) * W + x;
}

function getLightAbsorption(blockId: number): number {
  if (blockId === Block.AIR) return 1;
  const def = BLOCK_DEFS[blockId];
  if (!def) return 1;
  if (!def.transparent) return 15; // opaque blocks stop light
  if (blockId === Block.WATER || blockId === Block.ICE) return 2;
  if (
    blockId === Block.OAK_LEAVES ||
    blockId === Block.BIRCH_LEAVES ||
    blockId === Block.CHERRY_LEAVES ||
    blockId === Block.SPRUCE_LEAVES
  ) {
    return 2;
  }
  return 1;
}

function getSkyColumnAttenuation(blockId: number): number {
  if (blockId === Block.AIR) return 0;
  const def = BLOCK_DEFS[blockId];
  if (!def) return 0;
  if (!def.transparent) return 15;
  if (blockId === Block.WATER || blockId === Block.ICE) return 2;
  if (SKY_ATTENUATION_BLOCKS.has(blockId)) return 1;
  return 0;
}

/**
 * Pure TypedArray BFS voxel lighting engine.
 * Packs `(skyLight << 4) | blockLight` into each voxel byte (0..15 per channel).
 * Supports optional 1-block neighbor chunk data or compact 2KB edge slabs so caves, overhangs,
 * and torches bleed light smoothly across chunk boundaries.
 */
export function computeChunkLighting(
  data: Uint8Array,
  neighborData?: NeighborChunkLightData,
  outLight?: Uint8Array,
  hasSkyLight: boolean = true,
  outRgbLight?: Uint16Array
): Uint8Array {
  const light = outLight && outLight.length === CHUNK_VOL ? outLight : new Uint8Array(CHUNK_VOL);
  const rgbLight = outRgbLight && outRgbLight.length === CHUNK_VOL ? outRgbLight : null;

  padBlocks.fill(Block.AIR);
  padSky.fill(0);
  padBlkR.fill(0);
  padBlkG.fill(0);
  padBlkB.fill(0);

  // 1. Copy center chunk blocks into padded [1..16] x [0..127] x [1..16]
  for (let y = 0; y < H; y++) {
    const chunkYOffset = y * D * W;
    const padYOffset = y * PD * PW;
    for (let z = 0; z < D; z++) {
      const srcRow = chunkYOffset + z * W;
      const dstRow = padYOffset + (z + 1) * PW + 1;
      for (let x = 0; x < W; x++) {
        padBlocks[dstRow + x] = data[srcRow + x];
      }
    }
  }

  // Copy 1-block neighbor borders if provided (prefer compact 2KB edge slabs, fallback to 32KB full neighbor chunks)
  const nxEdge = neighborData?.nxEdge && neighborData.nxEdge.length >= X_EDGE_LEN ? neighborData.nxEdge : null;
  const pxEdge = neighborData?.pxEdge && neighborData.pxEdge.length >= X_EDGE_LEN ? neighborData.pxEdge : null;
  const nzEdge = neighborData?.nzEdge && neighborData.nzEdge.length >= Z_EDGE_LEN ? neighborData.nzEdge : null;
  const pzEdge = neighborData?.pzEdge && neighborData.pzEdge.length >= Z_EDGE_LEN ? neighborData.pzEdge : null;

  const nxArr = !nxEdge && neighborData?.nx && neighborData.nx.length >= CHUNK_VOL ? neighborData.nx : null;
  const pxArr = !pxEdge && neighborData?.px && neighborData.px.length >= CHUNK_VOL ? neighborData.px : null;
  const nzArr = !nzEdge && neighborData?.nz && neighborData.nz.length >= CHUNK_VOL ? neighborData.nz : null;
  const pzArr = !pzEdge && neighborData?.pz && neighborData.pz.length >= CHUNK_VOL ? neighborData.pz : null;

  for (let y = 0; y < H; y++) {
    for (let z = 0; z < D; z++) {
      padBlocks[getPadIndex(0, y, z + 1)] = nxEdge
        ? nxEdge[z * H + y]
        : nxArr
          ? nxArr[getChunkIndex(15, y, z)]
          : data[getChunkIndex(0, y, z)];
      padBlocks[getPadIndex(17, y, z + 1)] = pxEdge
        ? pxEdge[z * H + y]
        : pxArr
          ? pxArr[getChunkIndex(0, y, z)]
          : data[getChunkIndex(15, y, z)];
    }
    for (let x = 0; x < W; x++) {
      padBlocks[getPadIndex(x + 1, y, 0)] = nzEdge
        ? nzEdge[x * H + y]
        : nzArr
          ? nzArr[getChunkIndex(x, y, 15)]
          : data[getChunkIndex(x, y, 0)];
      padBlocks[getPadIndex(x + 1, y, 17)] = pzEdge
        ? pzEdge[x * H + y]
        : pzArr
          ? pzArr[getChunkIndex(x, y, 0)]
          : data[getChunkIndex(x, y, 15)];
    }
  }

  // 2. Sky light propagation (vertical column drop + BFS flood-fill)
  if (hasSkyLight) {
    let qHead = 0;
    let qTail = 0;

    // Only drop vertical sky columns inside chunk [1..16] unless neighbor edge blocks exist
    const hasNX = Boolean(nxEdge || nxArr);
    const hasPX = Boolean(pxEdge || pxArr);
    const hasNZ = Boolean(nzEdge || nzArr);
    const hasPZ = Boolean(pzEdge || pzArr);

    for (let pz = 0; pz < PD; pz++) {
      for (let px = 0; px < PW; px++) {
        // Skip outer padded border if neighbor chunk wasn't provided (mirror edge column opacity instead of glowing air)
        const isBorderX = px === 0 || px === PW - 1;
        const isBorderZ = pz === 0 || pz === PD - 1;
        if (isBorderX && isBorderZ) continue;
        if (px === 0 && !hasNX) continue;
        if (px === PW - 1 && !hasPX) continue;
        if (pz === 0 && !hasNZ) continue;
        if (pz === PD - 1 && !hasPZ) continue;

        let sky = 15;
        for (let y = H - 1; y >= 0; y--) {
          const idx = getPadIndex(px, y, pz);
          const b = padBlocks[idx];
          const colAtten = getSkyColumnAttenuation(b);
          if (colAtten >= 15) {
            sky = 0;
            break;
          }
          sky = Math.max(0, sky - colAtten);
          if (sky > 0) {
            padSky[idx] = sky;
            if (sky > 1) {
              bfsQueue[qTail++] = idx;
            }
          }
        }
      }
    }

    // Seed neighbor sky light on border slices when available (lets overhangs/caves sync across chunks)
    if (neighborData) {
      const seedBorderSky = (
        edgeArr: Uint8Array | undefined,
        fullArr: Uint8Array | undefined,
        isX: boolean,
        srcCoord: number,
        dstCoord: number
      ) => {
        const hasEdge = Boolean(edgeArr && edgeArr.length >= (isX ? X_EDGE_LEN : Z_EDGE_LEN));
        const hasFull = !hasEdge && Boolean(fullArr && fullArr.length >= CHUNK_VOL);
        if (!hasEdge && !hasFull) return;
        for (let y = 0; y < H; y++) {
          for (let i = 0; i < 16; i++) {
            const raw = hasEdge
              ? edgeArr![i * H + y]
              : fullArr![isX ? getChunkIndex(srcCoord, y, i) : getChunkIndex(i, y, srcCoord)];
            const s = (raw >> 4) & 0xf;
            if (s > 1) {
              const pIdx = isX ? getPadIndex(dstCoord, y, i + 1) : getPadIndex(i + 1, y, dstCoord);
              if (s > padSky[pIdx]) {
                padSky[pIdx] = s;
                bfsQueue[qTail++] = pIdx;
              }
            }
          }
        }
      };
      seedBorderSky(neighborData.nxEdgeLight, neighborData.nxLight, true, 15, 0);
      seedBorderSky(neighborData.pxEdgeLight, neighborData.pxLight, true, 0, 17);
      seedBorderSky(neighborData.nzEdgeLight, neighborData.nzLight, false, 15, 0);
      seedBorderSky(neighborData.pzEdgeLight, neighborData.pzLight, false, 0, 17);
    }

    const strideY = PD * PW;
    const strideZ = PW;

    while (qHead < qTail) {
      const idx = bfsQueue[qHead++];
      const level = padSky[idx];
      if (level <= 1) continue;

      const y = (idx / strideY) | 0;
      const rem = idx - y * strideY;
      const pz = (rem / strideZ) | 0;
      const px = rem - pz * strideZ;

      // 6 neighbors
      if (px > 0) {
        const nIdx = idx - 1;
        const nextLevel = level - getLightAbsorption(padBlocks[nIdx]);
        if (nextLevel > padSky[nIdx]) {
          padSky[nIdx] = nextLevel;
          if (nextLevel > 1) bfsQueue[qTail++] = nIdx;
        }
      }
      if (px < PW - 1) {
        const nIdx = idx + 1;
        const nextLevel = level - getLightAbsorption(padBlocks[nIdx]);
        if (nextLevel > padSky[nIdx]) {
          padSky[nIdx] = nextLevel;
          if (nextLevel > 1) bfsQueue[qTail++] = nIdx;
        }
      }
      if (pz > 0) {
        const nIdx = idx - strideZ;
        const nextLevel = level - getLightAbsorption(padBlocks[nIdx]);
        if (nextLevel > padSky[nIdx]) {
          padSky[nIdx] = nextLevel;
          if (nextLevel > 1) bfsQueue[qTail++] = nIdx;
        }
      }
      if (pz < PD - 1) {
        const nIdx = idx + strideZ;
        const nextLevel = level - getLightAbsorption(padBlocks[nIdx]);
        if (nextLevel > padSky[nIdx]) {
          padSky[nIdx] = nextLevel;
          if (nextLevel > 1) bfsQueue[qTail++] = nIdx;
        }
      }
      if (y > 0) {
        const nIdx = idx - strideY;
        const atten = getLightAbsorption(padBlocks[nIdx]);
        const nextLevel = level - atten;
        if (nextLevel > padSky[nIdx]) {
          padSky[nIdx] = nextLevel;
          if (nextLevel > 1) bfsQueue[qTail++] = nIdx;
        }
      }
      if (y < H - 1) {
        const nIdx = idx + strideY;
        const nextLevel = level - getLightAbsorption(padBlocks[nIdx]);
        if (nextLevel > padSky[nIdx]) {
          padSky[nIdx] = nextLevel;
          if (nextLevel > 1) bfsQueue[qTail++] = nIdx;
        }
      }
    }
  }

  // 3. Chromatic 3-channel RGB block light propagation (Sea Lantern cyan, Redstone crimson, Amethyst/Portal violet, Torch warm amber)
  {
    let seedCount = 0;

    for (let y = 0; y < H; y++) {
      const yOff = y * PD * PW;
      for (let pz = 0; pz < PD; pz++) {
        const rowOff = yOff + pz * PW;
        for (let px = 0; px < PW; px++) {
          const idx = rowOff + px;
          const b = padBlocks[idx];
          if (b === Block.AIR) continue;
          const lum = BLOCK_DEFS[b]?.luminance ?? 0;
          if (lum > 0) {
            const [er, eg, eb] = getBlockLightRGB(b);
            let seeded = false;
            if (er > padBlkR[idx]) { padBlkR[idx] = er; seeded = true; }
            if (eg > padBlkG[idx]) { padBlkG[idx] = eg; seeded = true; }
            if (eb > padBlkB[idx]) { padBlkB[idx] = eb; seeded = true; }
            if (seeded) seedList[seedCount++] = idx;
          }
        }
      }
    }

    if (neighborData) {
      const seedBorderBlock = (
        edgeRgb: Uint16Array | undefined,
        fullRgb: Uint16Array | undefined,
        edgeArr: Uint8Array | undefined,
        fullArr: Uint8Array | undefined,
        isX: boolean,
        srcCoord: number,
        dstCoord: number
      ) => {
        const edgeLen = isX ? X_EDGE_LEN : Z_EDGE_LEN;
        const hasEdgeRgb = Boolean(edgeRgb && edgeRgb.length >= edgeLen);
        const hasFullRgb = !hasEdgeRgb && Boolean(fullRgb && fullRgb.length >= CHUNK_VOL);
        const hasEdge = Boolean(edgeArr && edgeArr.length >= edgeLen);
        const hasFull = !hasEdge && Boolean(fullArr && fullArr.length >= CHUNK_VOL);
        if (!hasEdgeRgb && !hasFullRgb && !hasEdge && !hasFull) return;

        for (let y = 0; y < H; y++) {
          for (let i = 0; i < 16; i++) {
            let sr = 0;
            let sg = 0;
            let sb = 0;
            if (hasEdgeRgb || hasFullRgb) {
              const rgbRaw = hasEdgeRgb
                ? edgeRgb![i * H + y]
                : fullRgb![isX ? getChunkIndex(srcCoord, y, i) : getChunkIndex(i, y, srcCoord)];
              sr = (rgbRaw >> 8) & 0xf;
              sg = (rgbRaw >> 4) & 0xf;
              sb = rgbRaw & 0xf;
            }
            if ((sr | sg | sb) === 0 && (hasEdge || hasFull)) {
              const raw = hasEdge
                ? edgeArr![i * H + y]
                : fullArr![isX ? getChunkIndex(srcCoord, y, i) : getChunkIndex(i, y, srcCoord)];
              const bl = raw & 0xf;
              if (bl > 1) {
                sr = bl;
                sg = Math.round(bl * 0.65);
                sb = Math.round(bl * 0.28);
              }
            }
            if (sr > 1 || sg > 1 || sb > 1) {
              const pIdx = isX ? getPadIndex(dstCoord, y, i + 1) : getPadIndex(i + 1, y, dstCoord);
              let updated = false;
              if (sr > padBlkR[pIdx]) { padBlkR[pIdx] = sr; updated = true; }
              if (sg > padBlkG[pIdx]) { padBlkG[pIdx] = sg; updated = true; }
              if (sb > padBlkB[pIdx]) { padBlkB[pIdx] = sb; updated = true; }
              if (updated) seedList[seedCount++] = pIdx;
            }
          }
        }
      };

      seedBorderBlock(
        neighborData.nxEdgeRgbLight, neighborData.nxRgbLight,
        neighborData.nxEdgeLight, neighborData.nxLight,
        true, 15, 0
      );
      seedBorderBlock(
        neighborData.pxEdgeRgbLight, neighborData.pxRgbLight,
        neighborData.pxEdgeLight, neighborData.pxLight,
        true, 0, 17
      );
      seedBorderBlock(
        neighborData.nzEdgeRgbLight, neighborData.nzRgbLight,
        neighborData.nzEdgeLight, neighborData.nzLight,
        false, 15, 0
      );
      seedBorderBlock(
        neighborData.pzEdgeRgbLight, neighborData.pzRgbLight,
        neighborData.pzEdgeLight, neighborData.pzLight,
        false, 0, 17
      );
    }

    if (seedCount > 0) {
      const strideY = PD * PW;
      const strideZ = PW;
      const propagateChannel = (padChan: Uint8Array) => {
        let qHead = 0;
        let qTail = 0;
        for (let s = 0; s < seedCount; s++) {
          const idx = seedList[s];
          if (padChan[idx] > 1) {
            bfsQueue[qTail++] = idx;
          }
        }
        while (qHead < qTail) {
          const idx = bfsQueue[qHead++];
          const level = padChan[idx];
          if (level <= 1) continue;

          const y = (idx / strideY) | 0;
          const rem = idx - y * strideY;
          const pz = (rem / strideZ) | 0;
          const px = rem - pz * strideZ;

          if (px > 0) {
            const nIdx = idx - 1;
            const nextLevel = level - getLightAbsorption(padBlocks[nIdx]);
            if (nextLevel > padChan[nIdx]) {
              padChan[nIdx] = nextLevel;
              if (nextLevel > 1) bfsQueue[qTail++] = nIdx;
            }
          }
          if (px < PW - 1) {
            const nIdx = idx + 1;
            const nextLevel = level - getLightAbsorption(padBlocks[nIdx]);
            if (nextLevel > padChan[nIdx]) {
              padChan[nIdx] = nextLevel;
              if (nextLevel > 1) bfsQueue[qTail++] = nIdx;
            }
          }
          if (pz > 0) {
            const nIdx = idx - strideZ;
            const nextLevel = level - getLightAbsorption(padBlocks[nIdx]);
            if (nextLevel > padChan[nIdx]) {
              padChan[nIdx] = nextLevel;
              if (nextLevel > 1) bfsQueue[qTail++] = nIdx;
            }
          }
          if (pz < PD - 1) {
            const nIdx = idx + strideZ;
            const nextLevel = level - getLightAbsorption(padBlocks[nIdx]);
            if (nextLevel > padChan[nIdx]) {
              padChan[nIdx] = nextLevel;
              if (nextLevel > 1) bfsQueue[qTail++] = nIdx;
            }
          }
          if (y > 0) {
            const nIdx = idx - strideY;
            const nextLevel = level - getLightAbsorption(padBlocks[nIdx]);
            if (nextLevel > padChan[nIdx]) {
              padChan[nIdx] = nextLevel;
              if (nextLevel > 1) bfsQueue[qTail++] = nIdx;
            }
          }
          if (y < H - 1) {
            const nIdx = idx + strideY;
            const nextLevel = level - getLightAbsorption(padBlocks[nIdx]);
            if (nextLevel > padChan[nIdx]) {
              padChan[nIdx] = nextLevel;
              if (nextLevel > 1) bfsQueue[qTail++] = nIdx;
            }
          }
        }
      };

      propagateChannel(padBlkR);
      propagateChannel(padBlkG);
      propagateChannel(padBlkB);
    }
  }

  // 4. Pack center 16 x 128 x 16 into output Uint8Array and optional Uint16Array RGB light
  for (let y = 0; y < H; y++) {
    const chunkYOffset = y * D * W;
    const padYOffset = y * PD * PW;
    for (let z = 0; z < D; z++) {
      const dstRow = chunkYOffset + z * W;
      const srcRow = padYOffset + (z + 1) * PW + 1;
      for (let x = 0; x < W; x++) {
        const pIdx = srcRow + x;
        const r = padBlkR[pIdx] & 0xf;
        const g = padBlkG[pIdx] & 0xf;
        const b = padBlkB[pIdx] & 0xf;
        const maxBlk = r >= g ? (r >= b ? r : b) : (g >= b ? g : b);
        light[dstRow + x] = ((padSky[pIdx] & 0xf) << 4) | (maxBlk & 0xf);
        if (rgbLight) {
          rgbLight[dstRow + x] = (r << 8) | (g << 4) | b;
        }
      }
    }
  }

  return light;
}
