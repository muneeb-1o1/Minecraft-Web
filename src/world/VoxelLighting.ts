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
  nxEdge?: Uint8Array; // 4096 ([z * H + y])
  pxEdge?: Uint8Array;
  nzEdge?: Uint8Array; // 4096 ([x * H + y])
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

export interface LocalRelightOptions {
  /** Local X coordinate inside chunk (0..15). */
  x: number;
  /** World/chunk Y coordinate (0..255). */
  y: number;
  /** Local Z coordinate inside chunk (0..15). */
  z: number;
  /** Block ID before the single-block edit. */
  prevBlock: number;
  /** Block ID after the single-block edit (matching `data` at `(x, y, z)`). */
  newBlock: number;
  /** Optional explicit inclusive Y-band lower bound (clamped to [0, H - 1]). */
  minY?: number;
  /** Optional explicit inclusive Y-band upper bound (clamped to [0, H - 1]). */
  maxY?: number;
  /** Optional neighbor chunk blocks/light/rgbLight (same structure as `computeChunkLighting`). */
  neighborData?: NeighborChunkLightData;
  /** Whether the dimension has skylight (true for Overworld/End, false for Nether). Default: true. */
  hasSkyLight?: boolean;
  /** Optional output byte array (updated in place or populated from `currentLight`). */
  outLight?: Uint8Array;
  /** Optional output RGB uint16 array. */
  outRgbLight?: Uint16Array;
}

export interface LocalRelightResult {
  light: Uint8Array;
  rgbLight: Uint16Array | null;
  minY: number;
  maxY: number;
  usedFullFallback: boolean;
  changedSectionsMask: number;
}

export const LOCAL_RELIGHT_RADIUS = 16;
export const MAX_SKYLIGHT_COL_SPAN = 32;
export const MAX_LOCAL_RELIGHT_BAND_HEIGHT = 64;

const W = TerrainGenerator.CHUNK_WIDTH;   // 16
const H = TerrainGenerator.CHUNK_HEIGHT;  // 256
const D = TerrainGenerator.CHUNK_DEPTH;   // 16
const CHUNK_VOL = W * H * D;              // 65536
const X_EDGE_LEN = H * D;                 // 4096
const Z_EDGE_LEN = W * H;                 // 4096
const ALL_SECTIONS_MASK = (1 << (H >> 4)) - 1; // 0xffff

// Padded 18 x 256 x 18 volume for seamless cross-chunk sky & block light propagation
const PW = W + 2; // 18
const PD = D + 2; // 18
const PAD_VOL = PW * H * PD; // 82944
const PAD_STRIDE_Y = PD * PW; // 324
const PAD_STRIDE_Z = PW;      // 18

// Reusable scratch buffers in worker/module scope to minimize GC allocations
const padBlocks = new Uint8Array(PAD_VOL);
const padSky = new Uint8Array(PAD_VOL);
const padBlkR = new Uint8Array(PAD_VOL);
const padBlkG = new Uint8Array(PAD_VOL);
const padBlkB = new Uint8Array(PAD_VOL);
const seedList = new Int32Array(PAD_VOL);
let bfsQueue = new Int32Array(PAD_VOL * 2);
let removeQueue = new Int32Array(PAD_VOL);

function pushBfsQueue(qTail: number, idx: number): number {
  if (qTail >= bfsQueue.length) {
    const grown = new Int32Array(bfsQueue.length * 2);
    grown.set(bfsQueue);
    bfsQueue = grown;
  }
  bfsQueue[qTail] = idx;
  return qTail + 1;
}

function pushRemoveQueue(rTail: number, idx: number, oldLevel: number): number {
  if (rTail >= removeQueue.length) {
    const grown = new Int32Array(removeQueue.length * 2);
    grown.set(removeQueue);
    removeQueue = grown;
  }
  removeQueue[rTail] = (idx & 0xfffff) | ((oldLevel & 0xf) << 20);
  return rTail + 1;
}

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

const DEFAULT_LIGHT_TINT: readonly [number, number, number] = [1, 1, 1];
const OPAQUE_LIGHT_TINT: readonly [number, number, number] = [15, 15, 15];

const TRANSLUCENT_LIGHT_TINTS: Record<number, readonly [number, number, number]> = {
  [Block.WATER]: [4, 2, 1],
  [Block.ICE]: [3, 2, 1],
  [Block.CHERRY_LEAVES]: [2, 4, 2],
  [Block.OAK_LEAVES]: [3, 2, 3],
  [Block.BIRCH_LEAVES]: [3, 2, 3],
  [Block.SPRUCE_LEAVES]: [3, 2, 3],
  [Block.PORTAL]: [2, 4, 1]
};

/**
 * Returns per-channel `[R, G, B]` blocklight absorption (1..15) for translucent and non-tinted blocks.
 */
export function getTranslucentLightTint(blockId: number): readonly [number, number, number] {
  const tint = TRANSLUCENT_LIGHT_TINTS[blockId];
  if (tint) return tint;
  const abs = getLightAbsorption(blockId);
  if (abs === 1) return DEFAULT_LIGHT_TINT;
  if (abs === 15) return OPAQUE_LIGHT_TINT;
  return [abs, abs, abs];
}

/**
 * Returns channel-specific blocklight absorption (`0=R, 1=G, 2=B`) bounded in `1..15`.
 */
export function getBlockLightChannelAbsorption(blockId: number, channel: 0 | 1 | 2): number {
  const tint = TRANSLUCENT_LIGHT_TINTS[blockId];
  const raw = tint ? tint[channel] : getLightAbsorption(blockId);
  return raw < 1 ? 1 : raw > 15 ? 15 : raw;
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

interface ResolvedNeighbors {
  nxEdge: Uint8Array | null;
  pxEdge: Uint8Array | null;
  nzEdge: Uint8Array | null;
  pzEdge: Uint8Array | null;
  nxArr: Uint8Array | null;
  pxArr: Uint8Array | null;
  nzArr: Uint8Array | null;
  pzArr: Uint8Array | null;
  hasNX: boolean;
  hasPX: boolean;
  hasNZ: boolean;
  hasPZ: boolean;
}

function resolveNeighbors(neighborData?: NeighborChunkLightData): ResolvedNeighbors {
  const nxEdge = neighborData?.nxEdge && neighborData.nxEdge.length >= X_EDGE_LEN ? neighborData.nxEdge : null;
  const pxEdge = neighborData?.pxEdge && neighborData.pxEdge.length >= X_EDGE_LEN ? neighborData.pxEdge : null;
  const nzEdge = neighborData?.nzEdge && neighborData.nzEdge.length >= Z_EDGE_LEN ? neighborData.nzEdge : null;
  const pzEdge = neighborData?.pzEdge && neighborData.pzEdge.length >= Z_EDGE_LEN ? neighborData.pzEdge : null;

  const nxArr = !nxEdge && neighborData?.nx && neighborData.nx.length >= CHUNK_VOL ? neighborData.nx : null;
  const pxArr = !pxEdge && neighborData?.px && neighborData.px.length >= CHUNK_VOL ? neighborData.px : null;
  const nzArr = !nzEdge && neighborData?.nz && neighborData.nz.length >= CHUNK_VOL ? neighborData.nz : null;
  const pzArr = !pzEdge && neighborData?.pz && neighborData.pz.length >= CHUNK_VOL ? neighborData.pz : null;

  return {
    nxEdge,
    pxEdge,
    nzEdge,
    pzEdge,
    nxArr,
    pxArr,
    nzArr,
    pzArr,
    hasNX: Boolean(nxEdge || nxArr),
    hasPX: Boolean(pxEdge || pxArr),
    hasNZ: Boolean(nzEdge || nzArr),
    hasPZ: Boolean(pzEdge || pzArr)
  };
}

function populatePadBlocksBand(
  data: Uint8Array,
  nb: ResolvedNeighbors,
  yStart: number,
  yEnd: number
): void {
  const bandH = yEnd - yStart + 1;
  // Seal the 4 diagonal out-of-bounds corner columns (px=0|17, pz=0|17) as opaque so light cannot
  // tunnel vertically across chunk corners outside the 4 cardinal neighbor slabs.
  padBlocks.fill(Block.STONE, 0, bandH * PAD_STRIDE_Y);

  const { nxEdge, pxEdge, nzEdge, pzEdge, nxArr, pxArr, nzArr, pzArr } = nb;

  for (let wy = yStart; wy <= yEnd; wy++) {
    const ly = wy - yStart;
    const chunkYOffset = wy * D * W;
    const padYOffset = ly * PAD_STRIDE_Y;

    for (let z = 0; z < D; z++) {
      const srcRow = chunkYOffset + z * W;
      const dstRow = padYOffset + (z + 1) * PAD_STRIDE_Z + 1;
      for (let x = 0; x < W; x++) {
        padBlocks[dstRow + x] = data[srcRow + x];
      }
    }

    for (let z = 0; z < D; z++) {
      padBlocks[getPadIndex(0, ly, z + 1)] = nxEdge
        ? nxEdge[z * H + wy]
        : nxArr
          ? nxArr[getChunkIndex(15, wy, z)]
          : data[getChunkIndex(0, wy, z)];
      padBlocks[getPadIndex(17, ly, z + 1)] = pxEdge
        ? pxEdge[z * H + wy]
        : pxArr
          ? pxArr[getChunkIndex(0, wy, z)]
          : data[getChunkIndex(15, wy, z)];
    }
    for (let x = 0; x < W; x++) {
      padBlocks[getPadIndex(x + 1, ly, 0)] = nzEdge
        ? nzEdge[x * H + wy]
        : nzArr
          ? nzArr[getChunkIndex(x, wy, 15)]
          : data[getChunkIndex(x, wy, 0)];
      padBlocks[getPadIndex(x + 1, ly, 17)] = pzEdge
        ? pzEdge[x * H + wy]
        : pzArr
          ? pzArr[getChunkIndex(x, wy, 0)]
          : data[getChunkIndex(x, wy, 15)];
    }
  }
}

function seedBorderSkyBand(
  edgeArr: Uint8Array | undefined,
  fullArr: Uint8Array | undefined,
  isX: boolean,
  srcCoord: number,
  dstCoord: number,
  yStart: number,
  yEnd: number,
  qTail: number,
  enqueue: boolean
): number {
  const hasEdge = Boolean(edgeArr && edgeArr.length >= (isX ? X_EDGE_LEN : Z_EDGE_LEN));
  const hasFull = !hasEdge && Boolean(fullArr && fullArr.length >= CHUNK_VOL);
  if (!hasEdge && !hasFull) return qTail;

  for (let wy = yStart; wy <= yEnd; wy++) {
    const ly = wy - yStart;
    for (let i = 0; i < 16; i++) {
      const raw = hasEdge
        ? edgeArr![i * H + wy]
        : fullArr![isX ? getChunkIndex(srcCoord, wy, i) : getChunkIndex(i, wy, srcCoord)];
      const s = (raw >> 4) & 0xf;
      if (s > 1) {
        const pIdx = isX ? getPadIndex(dstCoord, ly, i + 1) : getPadIndex(i + 1, ly, dstCoord);
        if (s > padSky[pIdx]) {
          padSky[pIdx] = s;
          if (enqueue) qTail = pushBfsQueue(qTail, pIdx);
        }
      } else if (!enqueue && s === 1) {
        const pIdx = isX ? getPadIndex(dstCoord, ly, i + 1) : getPadIndex(i + 1, ly, dstCoord);
        if (s > padSky[pIdx]) padSky[pIdx] = s;
      }
    }
  }
  return qTail;
}

function seedBorderBlockBand(
  edgeRgb: Uint16Array | undefined,
  fullRgb: Uint16Array | undefined,
  edgeArr: Uint8Array | undefined,
  fullArr: Uint8Array | undefined,
  isX: boolean,
  srcCoord: number,
  dstCoord: number,
  yStart: number,
  yEnd: number,
  seedCount: number
): number {
  const edgeLen = isX ? X_EDGE_LEN : Z_EDGE_LEN;
  const hasEdgeRgb = Boolean(edgeRgb && edgeRgb.length >= edgeLen);
  const hasFullRgb = !hasEdgeRgb && Boolean(fullRgb && fullRgb.length >= CHUNK_VOL);
  const hasEdge = Boolean(edgeArr && edgeArr.length >= edgeLen);
  const hasFull = !hasEdge && Boolean(fullArr && fullArr.length >= CHUNK_VOL);
  if (!hasEdgeRgb && !hasFullRgb && !hasEdge && !hasFull) return seedCount;

  for (let wy = yStart; wy <= yEnd; wy++) {
    const ly = wy - yStart;
    for (let i = 0; i < 16; i++) {
      let sr = 0;
      let sg = 0;
      let sb = 0;
      if (hasEdgeRgb || hasFullRgb) {
        const rgbRaw = hasEdgeRgb
          ? edgeRgb![i * H + wy]
          : fullRgb![isX ? getChunkIndex(srcCoord, wy, i) : getChunkIndex(i, wy, srcCoord)];
        sr = (rgbRaw >> 8) & 0xf;
        sg = (rgbRaw >> 4) & 0xf;
        sb = rgbRaw & 0xf;
      }
      if ((sr | sg | sb) === 0 && (hasEdge || hasFull)) {
        const raw = hasEdge
          ? edgeArr![i * H + wy]
          : fullArr![isX ? getChunkIndex(srcCoord, wy, i) : getChunkIndex(i, wy, srcCoord)];
        const bl = raw & 0xf;
        if (bl > 1) {
          sr = bl;
          sg = Math.round(bl * 0.65);
          sb = Math.round(bl * 0.28);
        }
      }
      if (sr > 1 || sg > 1 || sb > 1) {
        const pIdx = isX ? getPadIndex(dstCoord, ly, i + 1) : getPadIndex(i + 1, ly, dstCoord);
        let updated = false;
        if (sr > padBlkR[pIdx]) { padBlkR[pIdx] = sr; updated = true; }
        if (sg > padBlkG[pIdx]) { padBlkG[pIdx] = sg; updated = true; }
        if (sb > padBlkB[pIdx]) { padBlkB[pIdx] = sb; updated = true; }
        if (updated) seedList[seedCount++] = pIdx;
      }
    }
  }
  return seedCount;
}

function seedEmittersInPadBand(height: number, seedCount: number): number {
  for (let ly = 0; ly < height; ly++) {
    const yOff = ly * PAD_STRIDE_Y;
    for (let pz = 0; pz < PD; pz++) {
      const rowOff = yOff + pz * PAD_STRIDE_Z;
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
  return seedCount;
}

function seedChannelQueue(padChan: Uint8Array, seedCount: number): number {
  let qTail = 0;
  for (let s = 0; s < seedCount; s++) {
    const idx = seedList[s];
    if (padChan[idx] > 1) {
      qTail = pushBfsQueue(qTail, idx);
    }
  }
  return qTail;
}

function stepBfsNeighbor(
  padChan: Uint8Array,
  nIdx: number,
  level: number,
  channel: -1 | 0 | 1 | 2,
  qTail: number
): number {
  const b = padBlocks[nIdx];
  const nextLevel = level - (channel === -1 ? getLightAbsorption(b) : getBlockLightChannelAbsorption(b, channel));
  if (nextLevel > padChan[nIdx]) {
    padChan[nIdx] = nextLevel;
    if (nextLevel > 1) return pushBfsQueue(qTail, nIdx);
  }
  return qTail;
}

function propagateBfsChannel(
  padChan: Uint8Array,
  qTail: number,
  height: number,
  channel: -1 | 0 | 1 | 2 = -1
): void {
  let qHead = 0;
  while (qHead < qTail) {
    const idx = bfsQueue[qHead++];
    const level = padChan[idx];
    if (level <= 1) continue;

    const y = (idx / PAD_STRIDE_Y) | 0;
    const rem = idx - y * PAD_STRIDE_Y;
    const pz = (rem / PAD_STRIDE_Z) | 0;
    const px = rem - pz * PAD_STRIDE_Z;

    if (px > 0) qTail = stepBfsNeighbor(padChan, idx - 1, level, channel, qTail);
    if (px < PW - 1) qTail = stepBfsNeighbor(padChan, idx + 1, level, channel, qTail);
    if (pz > 0) qTail = stepBfsNeighbor(padChan, idx - PAD_STRIDE_Z, level, channel, qTail);
    if (pz < PD - 1) qTail = stepBfsNeighbor(padChan, idx + PAD_STRIDE_Z, level, channel, qTail);
    if (y > 0) qTail = stepBfsNeighbor(padChan, idx - PAD_STRIDE_Y, level, channel, qTail);
    if (y < height - 1) qTail = stepBfsNeighbor(padChan, idx + PAD_STRIDE_Y, level, channel, qTail);
  }
}

/**
 * Pure TypedArray BFS voxel lighting engine.
 * Packs `(skyLight << 4) | blockLight` into each voxel byte (0..15 per channel).
 * Supports optional 1-block neighbor chunk data or compact 4KB edge slabs so caves, overhangs,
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

  padSky.fill(0);
  padBlkR.fill(0);
  padBlkG.fill(0);
  padBlkB.fill(0);

  // 1. Copy center chunk blocks into padded [1..16] x [0..255] x [1..16] + 4KB/64KB neighbor borders
  const nb = resolveNeighbors(neighborData);
  populatePadBlocksBand(data, nb, 0, H - 1);

  // 2. Sky light propagation (vertical column drop + BFS flood-fill)
  if (hasSkyLight) {
    let qTail = 0;

    // Only drop vertical sky columns inside chunk [1..16] unless neighbor edge blocks exist
    const { hasNX, hasPX, hasNZ, hasPZ } = nb;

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
              qTail = pushBfsQueue(qTail, idx);
            }
          }
        }
      }
    }

    // Seed neighbor sky light on border slices when available (lets overhangs/caves sync across chunks)
    if (neighborData) {
      qTail = seedBorderSkyBand(neighborData.nxEdgeLight, neighborData.nxLight, true, 15, 0, 0, H - 1, qTail, true);
      qTail = seedBorderSkyBand(neighborData.pxEdgeLight, neighborData.pxLight, true, 0, 17, 0, H - 1, qTail, true);
      qTail = seedBorderSkyBand(neighborData.nzEdgeLight, neighborData.nzLight, false, 15, 0, 0, H - 1, qTail, true);
      qTail = seedBorderSkyBand(neighborData.pzEdgeLight, neighborData.pzLight, false, 0, 17, 0, H - 1, qTail, true);
    }

    propagateBfsChannel(padSky, qTail, H);
  }

  // 3. Chromatic 3-channel RGB block light propagation (Sea Lantern cyan, Redstone crimson, Amethyst/Portal violet, Torch warm amber)
  {
    let seedCount = seedEmittersInPadBand(H, 0);

    if (neighborData) {
      seedCount = seedBorderBlockBand(
        neighborData.nxEdgeRgbLight, neighborData.nxRgbLight,
        neighborData.nxEdgeLight, neighborData.nxLight,
        true, 15, 0, 0, H - 1, seedCount
      );
      seedCount = seedBorderBlockBand(
        neighborData.pxEdgeRgbLight, neighborData.pxRgbLight,
        neighborData.pxEdgeLight, neighborData.pxLight,
        true, 0, 17, 0, H - 1, seedCount
      );
      seedCount = seedBorderBlockBand(
        neighborData.nzEdgeRgbLight, neighborData.nzRgbLight,
        neighborData.nzEdgeLight, neighborData.nzLight,
        false, 15, 0, 0, H - 1, seedCount
      );
      seedCount = seedBorderBlockBand(
        neighborData.pzEdgeRgbLight, neighborData.pzRgbLight,
        neighborData.pzEdgeLight, neighborData.pzLight,
        false, 0, 17, 0, H - 1, seedCount
      );
    }

    if (seedCount > 0) {
      propagateBfsChannel(padBlkR, seedChannelQueue(padBlkR, seedCount), H, 0);
      propagateBfsChannel(padBlkG, seedChannelQueue(padBlkG, seedCount), H, 1);
      propagateBfsChannel(padBlkB, seedChannelQueue(padBlkB, seedCount), H, 2);
    }
  }

  // 4. Pack center 16 x 256 x 16 into output Uint8Array and optional Uint16Array RGB light
  for (let y = 0; y < H; y++) {
    const chunkYOffset = y * D * W;
    const padYOffset = y * PAD_STRIDE_Y;
    for (let z = 0; z < D; z++) {
      const dstRow = chunkYOffset + z * W;
      const srcRow = padYOffset + (z + 1) * PAD_STRIDE_Z + 1;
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

function readNeighborLightRaw(
  edgeArr: Uint8Array | undefined,
  fullArr: Uint8Array | undefined,
  isX: boolean,
  srcCoord: number,
  wy: number,
  i: number
): number {
  if (edgeArr && edgeArr.length >= (isX ? X_EDGE_LEN : Z_EDGE_LEN)) {
    return edgeArr[i * H + wy];
  }
  if (fullArr && fullArr.length >= CHUNK_VOL) {
    return fullArr[isX ? getChunkIndex(srcCoord, wy, i) : getChunkIndex(i, wy, srcCoord)];
  }
  return 0;
}

/**
 * Section-localized / Y-band incremental relighting for single-block edits (`prevBlock !== newBlock`).
 * Updates only the changed skylight column `(x, z)` downward and a bounded `[minY, maxY]` Y-band
 * (`±16` block light radius around `y`), cleanly falling back to full `computeChunkLighting`
 * when wide vertical skylight exposure (`> 32` blocks) or incomplete neighbor light data is encountered.
 */
export function computeLocalRelight(
  data: Uint8Array,
  currentLight: Uint8Array,
  currentRgbLight: Uint16Array | undefined,
  options: LocalRelightOptions
): LocalRelightResult {
  const hasSkyLight = options.hasSkyLight ?? true;
  const neighborData = options.neighborData;
  const light = options.outLight && options.outLight.length === CHUNK_VOL ? options.outLight : new Uint8Array(CHUNK_VOL);
  const hasCurrentRgb = Boolean(currentRgbLight && currentRgbLight.length === CHUNK_VOL);
  const wantRgb = Boolean(options.outRgbLight && options.outRgbLight.length === CHUNK_VOL) || hasCurrentRgb;
  const rgbLight = wantRgb
    ? (options.outRgbLight && options.outRgbLight.length === CHUNK_VOL ? options.outRgbLight : new Uint16Array(CHUNK_VOL))
    : null;

  const ex = Math.floor(options.x);
  const ey = Math.floor(options.y);
  const ez = Math.floor(options.z);
  const prevBlock = options.prevBlock & 0xff;
  const newBlock = options.newBlock & 0xff;

  const fullFallback = (): LocalRelightResult => {
    computeChunkLighting(data, neighborData, light, hasSkyLight, rgbLight ?? undefined);
    return {
      light,
      rgbLight,
      minY: 0,
      maxY: H - 1,
      usedFullFallback: true,
      changedSectionsMask: ALL_SECTIONS_MASK
    };
  };

  if (
    data.length !== CHUNK_VOL ||
    currentLight.length !== CHUNK_VOL ||
    ex < 0 || ex >= W ||
    ey < 0 || ey >= H ||
    ez < 0 || ez >= D ||
    (wantRgb && !hasCurrentRgb)
  ) {
    return fullFallback();
  }

  const centerIdx = getChunkIndex(ex, ey, ez);
  if (data[centerIdx] !== newBlock) {
    return fullFallback();
  }

  if (light !== currentLight) {
    light.set(currentLight);
  }
  if (rgbLight && currentRgbLight && rgbLight !== currentRgbLight) {
    rgbLight.set(currentRgbLight);
  }

  if (prevBlock === newBlock) {
    return {
      light,
      rgbLight,
      minY: ey,
      maxY: ey,
      usedFullFallback: false,
      changedSectionsMask: 0
    };
  }

  const nb = resolveNeighbors(neighborData);
  const hasNXLight = Boolean((neighborData?.nxEdgeLight && neighborData.nxEdgeLight.length >= X_EDGE_LEN) || (neighborData?.nxLight && neighborData.nxLight.length >= CHUNK_VOL));
  const hasPXLight = Boolean((neighborData?.pxEdgeLight && neighborData.pxEdgeLight.length >= X_EDGE_LEN) || (neighborData?.pxLight && neighborData.pxLight.length >= CHUNK_VOL));
  const hasNZLight = Boolean((neighborData?.nzEdgeLight && neighborData.nzEdgeLight.length >= Z_EDGE_LEN) || (neighborData?.nzLight && neighborData.nzLight.length >= CHUNK_VOL));
  const hasPZLight = Boolean((neighborData?.pzEdgeLight && neighborData.pzEdgeLight.length >= Z_EDGE_LEN) || (neighborData?.pzLight && neighborData.pzLight.length >= CHUNK_VOL));

  if (
    (nb.hasNX && !hasNXLight) ||
    (nb.hasPX && !hasPXLight) ||
    (nb.hasNZ && !hasNZLight) ||
    (nb.hasPZ && !hasPZLight)
  ) {
    return fullFallback();
  }

  const prevAbs = getLightAbsorption(prevBlock);
  const newAbs = getLightAbsorption(newBlock);
  const prevSkyAtten = getSkyColumnAttenuation(prevBlock);
  const newSkyAtten = getSkyColumnAttenuation(newBlock);
  const [prevR, prevG, prevB] = getBlockLightRGB(prevBlock);
  const [newR, newG, newB] = getBlockLightRGB(newBlock);

  const centerPrevByte = currentLight[centerIdx];
  const centerPrevSky = (centerPrevByte >> 4) & 0xf;
  const centerPrevBlk = centerPrevByte & 0xf;
  const centerPrevRgb = hasCurrentRgb ? currentRgbLight![centerIdx] : 0;

  const getPreEditLightByte = (cx: number, wy: number, cz: number): number => {
    if (wy < 0) return 0;
    if (wy >= H) return hasSkyLight ? 0xf0 : 0;
    if (cx >= 0 && cx < W && cz >= 0 && cz < D) {
      return currentLight[getChunkIndex(cx, wy, cz)];
    }
    if (cx === -1 && hasNXLight) {
      return readNeighborLightRaw(neighborData?.nxEdgeLight, neighborData?.nxLight, true, 15, wy, cz);
    }
    if (cx === W && hasPXLight) {
      return readNeighborLightRaw(neighborData?.pxEdgeLight, neighborData?.pxLight, true, 0, wy, cz);
    }
    if (cz === -1 && hasNZLight) {
      return readNeighborLightRaw(neighborData?.nzEdgeLight, neighborData?.nzLight, false, 15, wy, cx);
    }
    if (cz === D && hasPZLight) {
      return readNeighborLightRaw(neighborData?.pzEdgeLight, neighborData?.pzLight, false, 0, wy, cx);
    }
    return 0;
  };

  const [prevAbsR, prevAbsG, prevAbsB] = getTranslucentLightTint(prevBlock);
  const [newAbsR, newAbsG, newAbsB] = getTranslucentLightTint(newBlock);
  const blockAbsChanged = prevAbsR !== newAbsR || prevAbsG !== newAbsG || prevAbsB !== newAbsB;

  let needsBlockRelight = prevR !== newR || prevG !== newG || prevB !== newB;
  if (!needsBlockRelight && blockAbsChanged) {
    if (centerPrevBlk > 0 || centerPrevRgb > 0) {
      needsBlockRelight = true;
    } else if (
      (getPreEditLightByte(ex - 1, ey, ez) & 0xf) > 1 ||
      (getPreEditLightByte(ex + 1, ey, ez) & 0xf) > 1 ||
      (getPreEditLightByte(ex, ey, ez - 1) & 0xf) > 1 ||
      (getPreEditLightByte(ex, ey, ez + 1) & 0xf) > 1 ||
      (getPreEditLightByte(ex, ey - 1, ez) & 0xf) > 1 ||
      (getPreEditLightByte(ex, ey + 1, ez) & 0xf) > 1
    ) {
      needsBlockRelight = true;
    }
  }

  let needsSkyRelight = false;
  if (hasSkyLight && (prevSkyAtten !== newSkyAtten || prevAbs !== newAbs)) {
    if (centerPrevSky > 0) {
      needsSkyRelight = true;
    } else if (
      ((getPreEditLightByte(ex - 1, ey, ez) >> 4) & 0xf) > 1 ||
      ((getPreEditLightByte(ex + 1, ey, ez) >> 4) & 0xf) > 1 ||
      ((getPreEditLightByte(ex, ey, ez - 1) >> 4) & 0xf) > 1 ||
      ((getPreEditLightByte(ex, ey, ez + 1) >> 4) & 0xf) > 1 ||
      ((getPreEditLightByte(ex, ey - 1, ez) >> 4) & 0xf) > 1 ||
      ((getPreEditLightByte(ex, ey + 1, ez) >> 4) & 0xf) > 1
    ) {
      needsSkyRelight = true;
    }
  }

  let bandMinY = Math.max(0, ey - LOCAL_RELIGHT_RADIUS);
  let bandMaxY = Math.min(H - 1, ey + LOCAL_RELIGHT_RADIUS);
  if (options.minY !== undefined && Number.isFinite(options.minY)) {
    bandMinY = Math.min(bandMinY, Math.max(0, Math.floor(options.minY)));
  }
  if (options.maxY !== undefined && Number.isFinite(options.maxY)) {
    bandMaxY = Math.max(bandMaxY, Math.min(H - 1, Math.floor(options.maxY)));
  }

  if (!needsBlockRelight && !needsSkyRelight) {
    return {
      light,
      rgbLight,
      minY: bandMinY,
      maxY: bandMaxY,
      usedFullFallback: false,
      changedSectionsMask: 0
    };
  }

  // Trace only the changed column (ex, ez) for direct vertical skylight exposure
  let skyAbove = 0;
  let colBottomY = ey;
  if (needsSkyRelight) {
    skyAbove = 15;
    for (let wy = H - 1; wy > ey; wy--) {
      const atten = getSkyColumnAttenuation(data[getChunkIndex(ex, wy, ez)]);
      if (atten >= 15) {
        skyAbove = 0;
        break;
      }
      skyAbove = Math.max(0, skyAbove - atten);
      if (skyAbove === 0) break;
    }

    if (skyAbove > 0) {
      let oldColS = Math.max(0, skyAbove - prevSkyAtten);
      let newColS = Math.max(0, skyAbove - newSkyAtten);
      if (oldColS !== newColS) {
        for (let wy = ey - 1; wy >= 0; wy--) {
          const atten = getSkyColumnAttenuation(data[getChunkIndex(ex, wy, ez)]);
          oldColS = atten >= 15 ? 0 : Math.max(0, oldColS - atten);
          newColS = atten >= 15 ? 0 : Math.max(0, newColS - atten);
          if (oldColS === newColS) break;
          colBottomY = wy;
        }
      }
      if (ey - colBottomY > MAX_SKYLIGHT_COL_SPAN) {
        return fullFallback();
      }
      bandMinY = Math.min(bandMinY, Math.max(0, colBottomY - LOCAL_RELIGHT_RADIUS));
    }
  }

  if (bandMaxY - bandMinY + 1 > MAX_LOCAL_RELIGHT_BAND_HEIGHT) {
    return fullFallback();
  }

  const padMinY = Math.max(0, bandMinY - 1);
  const padMaxY = Math.min(H - 1, bandMaxY + 1);
  const padH = padMaxY - padMinY + 1;
  const bandPadVol = padH * PAD_STRIDE_Y;

  populatePadBlocksBand(data, nb, padMinY, padMaxY);

  // Localized skylight update inside [padMinY, padMaxY] via removal + re-flood BFS
  if (needsSkyRelight) {
    padSky.fill(0, 0, bandPadVol);

    for (let wy = padMinY; wy <= padMaxY; wy++) {
      const ly = wy - padMinY;
      const chunkYOffset = wy * D * W;
      const padYOffset = ly * PAD_STRIDE_Y;
      for (let z = 0; z < D; z++) {
        const srcRow = chunkYOffset + z * W;
        const dstRow = padYOffset + (z + 1) * PAD_STRIDE_Z + 1;
        for (let x = 0; x < W; x++) {
          padSky[dstRow + x] = (currentLight[srcRow + x] >> 4) & 0xf;
        }
      }
    }

    if (neighborData) {
      seedBorderSkyBand(neighborData.nxEdgeLight, neighborData.nxLight, true, 15, 0, padMinY, padMaxY, 0, false);
      seedBorderSkyBand(neighborData.pxEdgeLight, neighborData.pxLight, true, 0, 17, padMinY, padMaxY, 0, false);
      seedBorderSkyBand(neighborData.nzEdgeLight, neighborData.nzLight, false, 15, 0, padMinY, padMaxY, 0, false);
      seedBorderSkyBand(neighborData.pzEdgeLight, neighborData.pzLight, false, 0, 17, padMinY, padMaxY, 0, false);
    }

    // Reconstruct pre-edit outer padded sky ring inside [padMinY, padMaxY] so border removals stay exact
    {
      const editPadIdx = getPadIndex(ex + 1, ey - padMinY, ez + 1);
      const editLy = ey - padMinY;
      padBlocks[editPadIdx] = prevBlock;
      if (ex === 0 && !nb.hasNX) padBlocks[getPadIndex(0, editLy, ez + 1)] = prevBlock;
      if (ex === W - 1 && !nb.hasPX) padBlocks[getPadIndex(17, editLy, ez + 1)] = prevBlock;
      if (ez === 0 && !nb.hasNZ) padBlocks[getPadIndex(ex + 1, editLy, 0)] = prevBlock;
      if (ez === D - 1 && !nb.hasPZ) padBlocks[getPadIndex(ex + 1, editLy, 17)] = prevBlock;

      let rqTail = 0;
      for (let ly = 0; ly < padH; ly++) {
        const yOff = ly * PAD_STRIDE_Y;
        for (let z = 0; z < D; z++) {
          const pz = z + 1;
          const p0 = yOff + pz * PAD_STRIDE_Z;
          const p1 = p0 + 1;
          const s0 = padSky[p1] - getLightAbsorption(padBlocks[p0]);
          if (s0 > padSky[p0]) {
            padSky[p0] = s0;
            if (s0 > 1) rqTail = pushBfsQueue(rqTail, p0);
          }
          const p17 = p0 + 17;
          const p16 = p0 + 16;
          const s17 = padSky[p16] - getLightAbsorption(padBlocks[p17]);
          if (s17 > padSky[p17]) {
            padSky[p17] = s17;
            if (s17 > 1) rqTail = pushBfsQueue(rqTail, p17);
          }
        }
        for (let x = 0; x < W; x++) {
          const px = x + 1;
          const pz0 = yOff + px;
          const pz1 = yOff + PAD_STRIDE_Z + px;
          const sz0 = padSky[pz1] - getLightAbsorption(padBlocks[pz0]);
          if (sz0 > padSky[pz0]) {
            padSky[pz0] = sz0;
            if (sz0 > 1) rqTail = pushBfsQueue(rqTail, pz0);
          }
          const pz17 = yOff + 17 * PAD_STRIDE_Z + px;
          const pz16 = yOff + 16 * PAD_STRIDE_Z + px;
          const sz17 = padSky[pz16] - getLightAbsorption(padBlocks[pz17]);
          if (sz17 > padSky[pz17]) {
            padSky[pz17] = sz17;
            if (sz17 > 1) rqTail = pushBfsQueue(rqTail, pz17);
          }
        }
      }

      let rqHead = 0;
      while (rqHead < rqTail) {
        const idx = bfsQueue[rqHead++];
        const level = padSky[idx];
        if (level <= 1) continue;
        const ly = (idx / PAD_STRIDE_Y) | 0;
        const rem = idx - ly * PAD_STRIDE_Y;
        const pz = (rem / PAD_STRIDE_Z) | 0;
        const px = rem - pz * PAD_STRIDE_Z;

        const tryOuter = (nIdx: number, npx: number, npz: number) => {
          if (npx !== 0 && npx !== PW - 1 && npz !== 0 && npz !== PD - 1) return;
          const nextLevel = level - getLightAbsorption(padBlocks[nIdx]);
          if (nextLevel > padSky[nIdx]) {
            padSky[nIdx] = nextLevel;
            if (nextLevel > 1) rqTail = pushBfsQueue(rqTail, nIdx);
          }
        };
        if (px > 0) tryOuter(idx - 1, px - 1, pz);
        if (px < PW - 1) tryOuter(idx + 1, px + 1, pz);
        if (pz > 0) tryOuter(idx - PAD_STRIDE_Z, px, pz - 1);
        if (pz < PD - 1) tryOuter(idx + PAD_STRIDE_Z, px, pz + 1);
        if (ly > 0) tryOuter(idx - PAD_STRIDE_Y, px, pz);
        if (ly < padH - 1) tryOuter(idx + PAD_STRIDE_Y, px, pz);
      }

      // Restore post-edit block at (ex, ey, ez) and any mirrored edge
      padBlocks[editPadIdx] = newBlock;
      if (ex === 0 && !nb.hasNX) padBlocks[getPadIndex(0, editLy, ez + 1)] = newBlock;
      if (ex === W - 1 && !nb.hasPX) padBlocks[getPadIndex(17, editLy, ez + 1)] = newBlock;
      if (ez === 0 && !nb.hasNZ) padBlocks[getPadIndex(ex + 1, editLy, 0)] = newBlock;
      if (ez === D - 1 && !nb.hasPZ) padBlocks[getPadIndex(ex + 1, editLy, 17)] = newBlock;
    }

    let rTail = 0;
    let qTail = 0;

    // Apply vertical sky change along edited column (ex, ez) from ey down to colBottomY
    if (skyAbove > 0) {
      let oldColS = Math.max(0, skyAbove - prevSkyAtten);
      let newColS = Math.max(0, skyAbove - newSkyAtten);

      for (let wy = ey; wy >= colBottomY; wy--) {
        if (wy < ey) {
          const atten = getSkyColumnAttenuation(data[getChunkIndex(ex, wy, ez)]);
          oldColS = atten >= 15 ? 0 : Math.max(0, oldColS - atten);
          newColS = atten >= 15 ? 0 : Math.max(0, newColS - atten);
        }

        const pIdx = getPadIndex(ex + 1, wy - padMinY, ez + 1);
        const curSky = padSky[pIdx];

        if (newColS > oldColS) {
          if (newColS > curSky) {
            padSky[pIdx] = newColS;
            if (newColS > 1) qTail = pushBfsQueue(qTail, pIdx);
          }
        } else if (newColS < oldColS || (wy === ey && newAbs > prevAbs)) {
          if (curSky > newColS) {
            padSky[pIdx] = newColS;
            rTail = pushRemoveQueue(rTail, pIdx, curSky);
            if (newColS > 1) qTail = pushBfsQueue(qTail, pIdx);
          }
        }
      }
    } else if (newAbs > prevAbs) {
      const pIdx = getPadIndex(ex + 1, ey - padMinY, ez + 1);
      const curSky = padSky[pIdx];
      if (curSky > 0) {
        padSky[pIdx] = 0;
        rTail = pushRemoveQueue(rTail, pIdx, curSky);
      }
    }

    // If edited voxel became more transparent (or allows lateral light through), wake 6 neighbors
    if (newAbs < prevAbs || newSkyAtten < prevSkyAtten) {
      const ly = ey - padMinY;
      const pIdx = getPadIndex(ex + 1, ly, ez + 1);
      if (padSky[pIdx - 1] > 1) qTail = pushBfsQueue(qTail, pIdx - 1);
      if (padSky[pIdx + 1] > 1) qTail = pushBfsQueue(qTail, pIdx + 1);
      if (padSky[pIdx - PAD_STRIDE_Z] > 1) qTail = pushBfsQueue(qTail, pIdx - PAD_STRIDE_Z);
      if (padSky[pIdx + PAD_STRIDE_Z] > 1) qTail = pushBfsQueue(qTail, pIdx + PAD_STRIDE_Z);
      if (ly > 0 && padSky[pIdx - PAD_STRIDE_Y] > 1) qTail = pushBfsQueue(qTail, pIdx - PAD_STRIDE_Y);
      if (ly < padH - 1 && padSky[pIdx + PAD_STRIDE_Y] > 1) qTail = pushBfsQueue(qTail, pIdx + PAD_STRIDE_Y);
    }

    // If mirrored edge voxel changed at (0, ey, ez+1) etc. when neighbor absent, handle removal/relight
    if (newAbs > prevAbs) {
      const ly = ey - padMinY;
      if (ex === 0 && !nb.hasNX) {
        const mIdx = getPadIndex(0, ly, ez + 1);
        const oldM = padSky[mIdx];
        if (oldM > 0) { padSky[mIdx] = 0; rTail = pushRemoveQueue(rTail, mIdx, oldM); }
      }
      if (ex === W - 1 && !nb.hasPX) {
        const mIdx = getPadIndex(17, ly, ez + 1);
        const oldM = padSky[mIdx];
        if (oldM > 0) { padSky[mIdx] = 0; rTail = pushRemoveQueue(rTail, mIdx, oldM); }
      }
      if (ez === 0 && !nb.hasNZ) {
        const mIdx = getPadIndex(ex + 1, ly, 0);
        const oldM = padSky[mIdx];
        if (oldM > 0) { padSky[mIdx] = 0; rTail = pushRemoveQueue(rTail, mIdx, oldM); }
      }
      if (ez === D - 1 && !nb.hasPZ) {
        const mIdx = getPadIndex(ex + 1, ly, 17);
        const oldM = padSky[mIdx];
        if (oldM > 0) { padSky[mIdx] = 0; rTail = pushRemoveQueue(rTail, mIdx, oldM); }
      }
    }

    const getDirectSkyAtPad = (px: number, ly: number, pz: number, nIdx: number): number => {
      if ((ly === 0 && bandMinY > 0) || (ly === padH - 1 && bandMaxY < H - 1)) {
        return padSky[nIdx];
      }
      const wy = padMinY + ly;
      if (px === 0 || px === PW - 1 || pz === 0 || pz === PD - 1) {
        if ((px === 0 || px === PW - 1) && (pz === 0 || pz === PD - 1)) return 0;
        if (px === 0 && hasNXLight) return (readNeighborLightRaw(neighborData?.nxEdgeLight, neighborData?.nxLight, true, 15, wy, pz - 1) >> 4) & 0xf;
        if (px === PW - 1 && hasPXLight) return (readNeighborLightRaw(neighborData?.pxEdgeLight, neighborData?.pxLight, true, 0, wy, pz - 1) >> 4) & 0xf;
        if (pz === 0 && hasNZLight) return (readNeighborLightRaw(neighborData?.nzEdgeLight, neighborData?.nzLight, false, 15, wy, px - 1) >> 4) & 0xf;
        if (pz === PD - 1 && hasPZLight) return (readNeighborLightRaw(neighborData?.pzEdgeLight, neighborData?.pzLight, false, 0, wy, px - 1) >> 4) & 0xf;
        return 0;
      }

      const cx = px - 1;
      const cz = pz - 1;
      let attenSum = getSkyColumnAttenuation(data[getChunkIndex(cx, wy, cz)]);
      if (attenSum >= 15) return 0;
      const sameEditCol = cx === ex && cz === ez;
      for (let yy = wy + 1; yy < H; yy++) {
        const atten = getSkyColumnAttenuation(data[getChunkIndex(cx, yy, cz)]);
        if (atten >= 15) return 0;
        attenSum += atten;
        if (attenSum >= 15) return 0;
        if (!(sameEditCol && yy <= ey) && ((currentLight[getChunkIndex(cx, yy, cz)] >> 4) & 0xf) === 15) {
          return Math.max(0, 15 - attenSum);
        }
      }
      return Math.max(0, 15 - attenSum);
    };

    let rHead = 0;
    while (rHead < rTail) {
      const packed = removeQueue[rHead++];
      const idx = packed & 0xfffff;
      const oldU = (packed >>> 20) & 0xf;
      if (oldU <= 0) continue;

      const ly = (idx / PAD_STRIDE_Y) | 0;
      const rem = idx - ly * PAD_STRIDE_Y;
      const pz = (rem / PAD_STRIDE_Z) | 0;
      const px = rem - pz * PAD_STRIDE_Z;

      const checkNeighbor = (nIdx: number, npx: number, nly: number, npz: number) => {
        const nSky = padSky[nIdx];
        if (nSky === 0) return;
        if (nSky < oldU) {
          const direct = getDirectSkyAtPad(npx, nly, npz, nIdx);
          if (direct >= nSky) {
            if (nSky > 1) qTail = pushBfsQueue(qTail, nIdx);
          } else {
            padSky[nIdx] = direct;
            rTail = pushRemoveQueue(rTail, nIdx, nSky);
            if (direct > 1) qTail = pushBfsQueue(qTail, nIdx);
          }
        } else if (nSky > 1) {
          qTail = pushBfsQueue(qTail, nIdx);
        }
      };

      if (px > 0) checkNeighbor(idx - 1, px - 1, ly, pz);
      if (px < PW - 1) checkNeighbor(idx + 1, px + 1, ly, pz);
      if (pz > 0) checkNeighbor(idx - PAD_STRIDE_Z, px, ly, pz - 1);
      if (pz < PD - 1) checkNeighbor(idx + PAD_STRIDE_Z, px, ly, pz + 1);
      if (ly > 0) checkNeighbor(idx - PAD_STRIDE_Y, px, ly - 1, pz);
      if (ly < padH - 1) checkNeighbor(idx + PAD_STRIDE_Y, px, ly + 1, pz);
    }

    propagateBfsChannel(padSky, qTail, padH);
  }

  // Localized RGB blocklight update inside [padMinY, padMaxY]
  if (needsBlockRelight) {
    padBlkR.fill(0, 0, bandPadVol);
    padBlkG.fill(0, 0, bandPadVol);
    padBlkB.fill(0, 0, bandPadVol);

    let seedCount = 0;

    // Seed immutable horizontal floor/ceiling boundary slices outside [bandMinY, bandMaxY]
    const seedFixedYSlice = (wy: number, ly: number) => {
      const chunkYOff = wy * D * W;
      const padYOff = ly * PAD_STRIDE_Y;
      for (let z = 0; z < D; z++) {
        const srcRow = chunkYOff + z * W;
        const dstRow = padYOff + (z + 1) * PAD_STRIDE_Z + 1;
        for (let x = 0; x < W; x++) {
          let sr = 0;
          let sg = 0;
          let sb = 0;
          if (hasCurrentRgb) {
            const rgbRaw = currentRgbLight![srcRow + x];
            sr = (rgbRaw >> 8) & 0xf;
            sg = (rgbRaw >> 4) & 0xf;
            sb = rgbRaw & 0xf;
          } else {
            const bl = currentLight[srcRow + x] & 0xf;
            if (bl > 0) {
              sr = bl;
              sg = Math.round(bl * 0.65);
              sb = Math.round(bl * 0.28);
            }
          }
          if ((sr | sg | sb) !== 0) {
            const pIdx = dstRow + x;
            let updated = false;
            if (sr > padBlkR[pIdx]) { padBlkR[pIdx] = sr; updated = true; }
            if (sg > padBlkG[pIdx]) { padBlkG[pIdx] = sg; updated = true; }
            if (sb > padBlkB[pIdx]) { padBlkB[pIdx] = sb; updated = true; }
            if (updated && (sr > 1 || sg > 1 || sb > 1)) {
              seedList[seedCount++] = pIdx;
            }
          }
        }
      }
    };

    if (bandMinY > 0) seedFixedYSlice(padMinY, 0);
    if (bandMaxY < H - 1) seedFixedYSlice(padMaxY, padH - 1);

    // Seed all emitters inside [padMinY, padMaxY] (including mirrored border blocks)
    seedCount = seedEmittersInPadBand(padH, seedCount);

    if (neighborData) {
      seedCount = seedBorderBlockBand(
        neighborData.nxEdgeRgbLight, neighborData.nxRgbLight,
        neighborData.nxEdgeLight, neighborData.nxLight,
        true, 15, 0, padMinY, padMaxY, seedCount
      );
      seedCount = seedBorderBlockBand(
        neighborData.pxEdgeRgbLight, neighborData.pxRgbLight,
        neighborData.pxEdgeLight, neighborData.pxLight,
        true, 0, 17, padMinY, padMaxY, seedCount
      );
      seedCount = seedBorderBlockBand(
        neighborData.nzEdgeRgbLight, neighborData.nzRgbLight,
        neighborData.nzEdgeLight, neighborData.nzLight,
        false, 15, 0, padMinY, padMaxY, seedCount
      );
      seedCount = seedBorderBlockBand(
        neighborData.pzEdgeRgbLight, neighborData.pzRgbLight,
        neighborData.pzEdgeLight, neighborData.pzLight,
        false, 0, 17, padMinY, padMaxY, seedCount
      );
    }

    if (seedCount > 0) {
      propagateBfsChannel(padBlkR, seedChannelQueue(padBlkR, seedCount), padH, 0);
      propagateBfsChannel(padBlkG, seedChannelQueue(padBlkG, seedCount), padH, 1);
      propagateBfsChannel(padBlkB, seedChannelQueue(padBlkB, seedCount), padH, 2);
    }
  }

  // Pack only [bandMinY, bandMaxY] back into output buffers and track changed 16-block sections
  let changedSectionsMask = 0;
  for (let wy = bandMinY; wy <= bandMaxY; wy++) {
    const ly = wy - padMinY;
    const chunkYOffset = wy * D * W;
    const padYOffset = ly * PAD_STRIDE_Y;
    const secBit = 1 << (wy >> 4);
    for (let z = 0; z < D; z++) {
      const dstRow = chunkYOffset + z * W;
      const srcRow = padYOffset + (z + 1) * PAD_STRIDE_Z + 1;
      for (let x = 0; x < W; x++) {
        const dstIdx = dstRow + x;
        const pIdx = srcRow + x;
        const prevByte = light[dstIdx];
        const sky = needsSkyRelight ? (padSky[pIdx] & 0xf) : ((prevByte >> 4) & 0xf);

        let maxBlk = prevByte & 0xf;
        if (needsBlockRelight) {
          const r = padBlkR[pIdx] & 0xf;
          const g = padBlkG[pIdx] & 0xf;
          const b = padBlkB[pIdx] & 0xf;
          maxBlk = r >= g ? (r >= b ? r : b) : (g >= b ? g : b);
          if (rgbLight) {
            const nextRgb = (r << 8) | (g << 4) | b;
            if (rgbLight[dstIdx] !== nextRgb) {
              rgbLight[dstIdx] = nextRgb;
              changedSectionsMask |= secBit;
            }
          }
        }

        const nextByte = (sky << 4) | (maxBlk & 0xf);
        if (prevByte !== nextByte) {
          light[dstIdx] = nextByte;
          changedSectionsMask |= secBit;
        }
      }
    }
  }

  return {
    light,
    rgbLight,
    minY: bandMinY,
    maxY: bandMaxY,
    usedFullFallback: false,
    changedSectionsMask
  };
}
