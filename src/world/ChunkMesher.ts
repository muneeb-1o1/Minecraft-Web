import { Block, BLOCK_DEFS, TextureIndex } from './BlockTypes';
import { TerrainGenerator, BiomeType, indexToBiome } from './TerrainGenerator';

export const ATLAS_TILES_PER_ROW = 16;
export const ATLAS_SIZE = 512;
export const ATLAS_TILE_SIZE = 32;

export function getAtlasUV(index: number): [number, number, number, number] {
  const tileU = (index % ATLAS_TILES_PER_ROW) * ATLAS_TILE_SIZE;
  const tileV = Math.floor(index / ATLAS_TILES_PER_ROW) * ATLAS_TILE_SIZE;
  const uMin = tileU / ATLAS_SIZE;
  const uMax = (tileU + ATLAS_TILE_SIZE) / ATLAS_SIZE;
  const vMax = 1 - tileV / ATLAS_SIZE;
  const vMin = 1 - (tileV + ATLAS_TILE_SIZE) / ATLAS_SIZE;
  return [uMin, vMin, uMax, vMax];
}

// Face definitions matching Chunk.ts FACES: PX=0, NX=1, PY=2, NY=3, PZ=4, NZ=5
export const MESHER_FACES = [
  { dir: [1, 0, 0], norm: [1, 0, 0], light: 0.78, corners: [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]] }, // PX
  { dir: [-1, 0, 0], norm: [-1, 0, 0], light: 0.78, corners: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]] }, // NX
  { dir: [0, 1, 0], norm: [0, 1, 0], light: 1.0, corners: [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]] }, // PY
  { dir: [0, -1, 0], norm: [0, -1, 0], light: 0.56, corners: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]] }, // NY
  { dir: [0, 0, 1], norm: [0, 0, 1], light: 0.88, corners: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]] }, // PZ
  { dir: [0, 0, -1], norm: [0, 0, -1], light: 0.88, corners: [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]] } // NZ
] as const;

export interface MeshGeometryBuffers {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  colors: Float32Array;
  aLight: Float32Array;
  aFoliage?: Float32Array;
  aWaterDepth?: Float32Array;
  aTileRect?: Float32Array;
  indices: Uint32Array;
}

export interface ChunkMeshResult {
  solid: MeshGeometryBuffers | null;
  cutout: MeshGeometryBuffers | null;
  water: MeshGeometryBuffers | null;
  torchPositions: number[]; // flat [x, y, z, ...]
}

export interface NeighborMeshData {
  nx?: Uint8Array;
  px?: Uint8Array;
  nz?: Uint8Array;
  pz?: Uint8Array;
  nxLight?: Uint8Array;
  pxLight?: Uint8Array;
  nzLight?: Uint8Array;
  pzLight?: Uint8Array;
}

export interface ChunkMesherOptions {
  smoothLighting?: boolean;
  seaLevel?: number;
}

const W = TerrainGenerator.CHUNK_WIDTH;  // 16
const H = TerrainGenerator.CHUNK_HEIGHT; // 128
const D = TerrainGenerator.CHUNK_DEPTH;  // 16
const CHUNK_VOL = W * H * D;

const AO_LEVELS = [0.46, 0.66, 0.84, 1.0];

function getBiomeFoliageTint(biomeIdx: number, block: Block): [number, number, number] {
  // Cherry blossom leaves & pink blossoms carry their own rich pink palette -> neutral white tint
  if (block === Block.CHERRY_LEAVES || block === Block.PINK_BLOSSOM) {
    return [1.0, 1.0, 1.0];
  }
  // Flowers/crops keep crisp natural colors
  if (block === Block.DANDELION || block === Block.POPPY || block === Block.BLUE_ORCHID ||
      block === Block.RED_MUSHROOM || block === Block.BROWN_MUSHROOM || block === Block.WHEAT_CROP) {
    return [1.0, 1.0, 1.0];
  }
  const biome = indexToBiome(biomeIdx);
  switch (biome) {
    case BiomeType.PLAINS:
      return [0.96, 1.02, 0.88];
    case BiomeType.FOREST:
      return [0.88, 0.99, 0.84];
    case BiomeType.CHERRY_GROVE:
      return [0.94, 1.03, 0.90];
    case BiomeType.SNOWY_TAIGA:
      return [0.76, 0.92, 0.86];
    case BiomeType.MOUNTAINS:
      return [0.84, 0.95, 0.86];
    case BiomeType.DESERT:
    case BiomeType.BADLANDS:
      return [1.05, 0.94, 0.72];
    case BiomeType.OCEAN:
      return [0.90, 1.0, 0.90];
    default:
      return [1.0, 1.0, 1.0];
  }
}

function isOpaqueForAO(block: Block): boolean {
  if (block === Block.AIR) return false;
  const def = BLOCK_DEFS[block];
  if (!def) return false;
  return !def.transparent;
}

function isLeavesBlock(block: Block): boolean {
  return (
    block === Block.OAK_LEAVES ||
    block === Block.BIRCH_LEAVES ||
    block === Block.CHERRY_LEAVES ||
    block === Block.SPRUCE_LEAVES
  );
}

function isCutoutCubeBlock(block: Block): boolean {
  return (
    isLeavesBlock(block) ||
    block === Block.SPAWNER ||
    block === Block.BREWING_STAND
  );
}

function isTranslucentBlock(block: Block): boolean {
  return (
    block === Block.WATER ||
    block === Block.ICE ||
    block === Block.GLASS ||
    block === Block.PORTAL
  );
}

interface DynamicMeshBuilder {
  positions: number[];
  normals: number[];
  uvs: number[];
  colors: number[];
  aLight: number[];
  extra: number[]; // aFoliage for solid/cutout, aWaterDepth for water
  indices: number[];
  vertexCount: number;
}

function createBuilder(): DynamicMeshBuilder {
  return {
    positions: [],
    normals: [],
    uvs: [],
    colors: [],
    aLight: [],
    extra: [],
    indices: [],
    vertexCount: 0
  };
}

function finalizeBuilder(b: DynamicMeshBuilder, extraKey: 'aFoliage' | 'aWaterDepth'): MeshGeometryBuffers | null {
  if (b.vertexCount === 0) return null;
  const out: MeshGeometryBuffers = {
    positions: new Float32Array(b.positions),
    normals: new Float32Array(b.normals),
    uvs: new Float32Array(b.uvs),
    colors: new Float32Array(b.colors),
    aLight: new Float32Array(b.aLight),
    indices: new Uint32Array(b.indices)
  };
  if (extraKey === 'aFoliage') {
    out.aFoliage = new Float32Array(b.extra);
  } else {
    out.aWaterDepth = new Float32Array(b.extra);
  }
  return out;
}

function pushQuad(
  b: DynamicMeshBuilder,
  p0: [number, number, number],
  p1: [number, number, number],
  p2: [number, number, number],
  p3: [number, number, number],
  norm: [number, number, number],
  u0: number, v0: number, u1: number, v1: number,
  c0: [number, number, number],
  c1: [number, number, number],
  c2: [number, number, number],
  c3: [number, number, number],
  l0: [number, number],
  l1: [number, number],
  l2: [number, number],
  l3: [number, number],
  ex0: number, ex1: number, ex2: number, ex3: number,
  flipDiag: boolean = false
) {
  const v = b.vertexCount;
  b.positions.push(
    p0[0], p0[1], p0[2],
    p1[0], p1[1], p1[2],
    p2[0], p2[1], p2[2],
    p3[0], p3[1], p3[2]
  );
  for (let i = 0; i < 4; i++) {
    b.normals.push(norm[0], norm[1], norm[2]);
  }
  b.uvs.push(u0, v0, u1, v0, u1, v1, u0, v1);
  b.colors.push(
    c0[0], c0[1], c0[2],
    c1[0], c1[1], c1[2],
    c2[0], c2[1], c2[2],
    c3[0], c3[1], c3[2]
  );
  b.aLight.push(
    l0[0], l0[1],
    l1[0], l1[1],
    l2[0], l2[1],
    l3[0], l3[1]
  );
  b.extra.push(ex0, ex1, ex2, ex3);

  if (flipDiag) {
    b.indices.push(v + 1, v + 2, v + 3, v + 1, v + 3, v + 0);
  } else {
    b.indices.push(v + 0, v + 1, v + 2, v + 0, v + 2, v + 3);
  }
  b.vertexCount += 4;
}

function pushBox(
  b: DynamicMeshBuilder,
  x0: number, y0: number, z0: number,
  x1: number, y1: number, z1: number,
  uvs: [number, number, number, number][],
  col: [number, number, number],
  skyNorm: number,
  blkNorm: number,
  foliage: number = 0
) {
  // PX, NX, PY, NY, PZ, NZ
  const shades = [0.85, 0.85, 1.0, 0.62, 0.92, 0.92];
  const faces: {
    norm: [number, number, number];
    pts: [[number, number, number], [number, number, number], [number, number, number], [number, number, number]];
  }[] = [
    { norm: [1, 0, 0], pts: [[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]] },
    { norm: [-1, 0, 0], pts: [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]] },
    { norm: [0, 1, 0], pts: [[x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]] },
    { norm: [0, -1, 0], pts: [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]] },
    { norm: [0, 0, 1], pts: [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]] },
    { norm: [0, 0, -1], pts: [[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]] }
  ];

  for (let f = 0; f < 6; f++) {
    const s = shades[f];
    const c: [number, number, number] = [col[0] * s, col[1] * s, col[2] * s];
    const [u0, v0, u1, v1] = uvs[f];
    const l: [number, number] = [skyNorm, blkNorm];
    pushQuad(
      b,
      faces[f].pts[0], faces[f].pts[1], faces[f].pts[2], faces[f].pts[3],
      faces[f].norm,
      u0, v0, u1, v1,
      c, c, c, c,
      l, l, l, l,
      foliage, foliage, foliage, foliage,
      false
    );
  }
}

export function meshChunkData(
  chunkX: number,
  chunkZ: number,
  data: Uint8Array,
  light: Uint8Array,
  biomes: Uint8Array,
  neighbors?: NeighborMeshData,
  options?: ChunkMesherOptions
): ChunkMeshResult {
  const smoothLighting = options?.smoothLighting ?? true;
  const seaLevel = options?.seaLevel ?? TerrainGenerator.SEA_LEVEL;
  const worldX = chunkX * W;
  const worldZ = chunkZ * D;

  const solid = createBuilder();
  const cutout = createBuilder();
  const water = createBuilder();
  const torchPositions: number[] = [];

  const getChunkIdx = (x: number, y: number, z: number) => (y * D + z) * W + x;

  const getBlockLocalOrNeighbor = (lx: number, y: number, lz: number): Block => {
    if (y < 0 || y >= H) return Block.AIR;
    if (lx >= 0 && lx < W && lz >= 0 && lz < D) {
      return data[getChunkIdx(lx, y, lz)] as Block;
    }
    if (lx === -1 && lz >= 0 && lz < D && neighbors?.nx) {
      return neighbors.nx[getChunkIdx(15, y, lz)] as Block;
    }
    if (lx === W && lz >= 0 && lz < D && neighbors?.px) {
      return neighbors.px[getChunkIdx(0, y, lz)] as Block;
    }
    if (lz === -1 && lx >= 0 && lx < W && neighbors?.nz) {
      return neighbors.nz[getChunkIdx(lx, y, 15)] as Block;
    }
    if (lz === D && lx >= 0 && lx < W && neighbors?.pz) {
      return neighbors.pz[getChunkIdx(lx, y, 0)] as Block;
    }
    return Block.AIR;
  };

  const getLightLocalOrNeighbor = (lx: number, y: number, lz: number): [number, number] => {
    if (y >= H) return [15, 0];
    if (y < 0) return [0, 0];
    let byte = 0xf0;
    if (lx >= 0 && lx < W && lz >= 0 && lz < D) {
      byte = light[getChunkIdx(lx, y, lz)];
    } else if (lx === -1 && lz >= 0 && lz < D && neighbors?.nxLight) {
      byte = neighbors.nxLight[getChunkIdx(15, y, lz)];
    } else if (lx === W && lz >= 0 && lz < D && neighbors?.pxLight) {
      byte = neighbors.pxLight[getChunkIdx(0, y, lz)];
    } else if (lz === -1 && lx >= 0 && lx < W && neighbors?.nzLight) {
      byte = neighbors.nzLight[getChunkIdx(lx, y, 15)];
    } else if (lz === D && lx >= 0 && lx < W && neighbors?.pzLight) {
      byte = neighbors.pzLight[getChunkIdx(lx, y, 0)];
    }
    return [(byte >> 4) & 0xf, byte & 0xf];
  };

  // Precompute greedy mask workspace (16x16 slice max)
  // Key encodes: blockId (bits 0..8), ao0..3 (bits 9..16), sky (bits 17..20), blk (bits 21..24), biomeTintFlag (bits 25..28)
  const SLICE_SIZE = 16 * 128; // max slice size along U*V is 16*128 = 2048
  const maskKey = new Int32Array(SLICE_SIZE);
  const maskTex = new Int16Array(SLICE_SIZE);
  const maskAO0 = new Uint8Array(SLICE_SIZE);
  const maskAO1 = new Uint8Array(SLICE_SIZE);
  const maskAO2 = new Uint8Array(SLICE_SIZE);
  const maskAO3 = new Uint8Array(SLICE_SIZE);
  const maskSky = new Uint8Array(SLICE_SIZE);
  const maskBlk = new Uint8Array(SLICE_SIZE);
  const maskColR = new Float32Array(SLICE_SIZE);
  const maskColG = new Float32Array(SLICE_SIZE);
  const maskColB = new Float32Array(SLICE_SIZE);
  const maskFoliage = new Uint8Array(SLICE_SIZE);

  // Track water depth per column for Beer-Lambert gradient
  const waterBottomY = new Int16Array(256);
  waterBottomY.fill(-1);
  for (let z = 0; z < D; z++) {
    for (let x = 0; x < W; x++) {
      let lastSolid = -1;
      for (let y = 0; y < H; y++) {
        const b = data[getChunkIdx(x, y, z)] as Block;
        if (b !== Block.WATER && b !== Block.AIR && b !== Block.KELP && b !== Block.SEAGRASS) {
          lastSolid = y;
        }
      }
      // Actually find depth down from sea level / surface per water voxel via quick loop
      waterBottomY[z * 16 + x] = lastSolid;
    }
  }

  // Compute exact depth of water column beneath (x, y, z)
  const getWaterDepth = (x: number, y: number, z: number): number => {
    let depth = 1;
    for (let cy = y - 1; cy >= 0 && depth < 16; cy--) {
      const b = data[getChunkIdx(x, cy, z)] as Block;
      if (b === Block.WATER || b === Block.KELP || b === Block.SEAGRASS) {
        depth++;
      } else {
        break;
      }
    }
    return depth;
  };

  // --- PASS 1: Non-cube & Cutout & Translucent geometry ---
  for (let y = 0; y < H; y++) {
    for (let z = 0; z < D; z++) {
      for (let x = 0; x < W; x++) {
        const block = data[getChunkIdx(x, y, z)] as Block;
        if (block === Block.AIR) continue;

        const def = BLOCK_DEFS[block];
        if (!def) continue;

        const wx = worldX + x;
        const wz = worldZ + z;
        const shape = def.renderShape ?? 'cube';
        const biomeIdx = biomes[z * 16 + x] ?? 0;
        const [skyL, blkL] = getLightLocalOrNeighbor(x, y, z);
        const skyNorm = skyL / 15;
        const blkNorm = blkL / 15;

        // 1A. Cross geometry (flowers, tall grass, crops, mushrooms, cobwebs, seagrass, kelp, amethyst cluster, end crystal)
        if (shape === 'cross') {
          const texIdx = (block === Block.KELP && getBlockLocalOrNeighbor(x, y + 1, z) !== Block.KELP)
            ? TextureIndex.KELP_TOP
            : def.textures[0];
          const [u0, v0, u1, v1] = getAtlasUV(texIdx);
          const tint = def.foliageTint ? getBiomeFoliageTint(biomeIdx, block) : [1.0, 1.0, 1.0];
          const c: [number, number, number] = [0.92 * tint[0], 0.92 * tint[1], 0.92 * tint[2]];
          const isEmissive = block === Block.AMETHYST_CLUSTER || block === Block.END_CRYSTAL;
          const bNorm = isEmissive ? Math.max(blkNorm, 0.75) : blkNorm;
          const sway = (block === Block.COBWEB || block === Block.AMETHYST_CLUSTER || block === Block.END_CRYSTAL) ? 0.0 : 1.0;
          const l: [number, number] = [skyNorm, bNorm];

          // Two crossed diagonal planes (front & back rendered because cutoutMaterial is DoubleSide)
          pushQuad(
            cutout,
            [wx + 0.1, y, wz + 0.1],
            [wx + 0.9, y, wz + 0.9],
            [wx + 0.9, y + 0.95, wz + 0.9],
            [wx + 0.1, y + 0.95, wz + 0.1],
            [0, 1, 0],
            u0, v0, u1, v1,
            c, c, c, c,
            l, l, l, l,
            sway, sway, sway, sway,
            false
          );
          pushQuad(
            cutout,
            [wx + 0.9, y, wz + 0.1],
            [wx + 0.1, y, wz + 0.9],
            [wx + 0.1, y + 0.95, wz + 0.9],
            [wx + 0.9, y + 0.95, wz + 0.1],
            [0, 1, 0],
            u0, v0, u1, v1,
            c, c, c, c,
            l, l, l, l,
            sway, sway, sway, sway,
            false
          );
          continue;
        }

        // 1B. Flat attachments (rails, lily pads, redstone wire, end portal)
        if (shape === 'flat') {
          const [u0, v0, u1, v1] = getAtlasUV(def.textures[0]);
          const yOff = block === Block.END_PORTAL ? y + 0.75 : y + 0.03;
          const tint = def.foliageTint ? getBiomeFoliageTint(biomeIdx, block) : [1.0, 1.0, 1.0];
          const c: [number, number, number] = [0.95 * tint[0], 0.95 * tint[1], 0.95 * tint[2]];
          const bNorm = block === Block.END_PORTAL ? 1.0 : blkNorm;
          const target = block === Block.END_PORTAL ? water : cutout;
          const sway = block === Block.LILY_PAD ? 1.0 : 0.0;
          const l: [number, number] = [skyNorm, bNorm];

          pushQuad(
            target,
            [wx, yOff, wz + 1],
            [wx + 1, yOff, wz + 1],
            [wx + 1, yOff, wz],
            [wx, yOff, wz],
            [0, 1, 0],
            u0, v0, u1, v1,
            c, c, c, c,
            l, l, l, l,
            sway, sway, sway, sway,
            false
          );
          continue;
        }

        // 1C. Torches (clean slender 3D post, fixing old East face vertex bug!)
        if (shape === 'torch') {
          const [uMin, vMin, uMax, vMax] = getAtlasUV(def.textures[0]);
          const uSpan = uMax - uMin;
          const vSpan = vMax - vMin;
          const u0 = uMin + uSpan * (7.0 / 16.0);
          const u1 = uMin + uSpan * (9.0 / 16.0);
          const v0 = vMin;
          const v1 = vMin + vSpan * (14.0 / 16.0);
          const vFlame = vMin + vSpan * (10.0 / 16.0);

          const x0 = wx + 0.4375;
          const x1 = wx + 0.5625;
          const z0 = wz + 0.4375;
          const z1 = wz + 0.5625;
          const y0 = y;
          const y1 = y + 0.625;

          const isRedstone = block === Block.REDSTONE_TORCH;
          const flameCol: [number, number, number] = isRedstone ? [1.5, 0.35, 0.3] : [1.45, 1.25, 0.85];
          const stickCol: [number, number, number] = [0.92, 0.84, 0.72];
          const l: [number, number] = [skyNorm, Math.max(blkNorm, isRedstone ? 0.55 : 0.95)];

          // Top flame cap
          pushQuad(cutout, [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], [0, 1, 0], u0, vFlame, u1, v1, flameCol, flameCol, flameCol, flameCol, l, l, l, l, 0, 0, 0, 0);
          // Bottom
          pushQuad(cutout, [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0], u0, v0, u1, vFlame, [0.5, 0.4, 0.3], [0.5, 0.4, 0.3], [0.5, 0.4, 0.3], [0.5, 0.4, 0.3], l, l, l, l, 0, 0, 0, 0);
          // North (NZ)
          pushQuad(cutout, [x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [0, 0, -1], u1, v0, u0, v1, stickCol, stickCol, flameCol, flameCol, l, l, l, l, 0, 0, 0, 0);
          // South (PZ)
          pushQuad(cutout, [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1], u0, v0, u1, v1, stickCol, stickCol, flameCol, flameCol, l, l, l, l, 0, 0, 0, 0);
          // West (NX)
          pushQuad(cutout, [x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [-1, 0, 0], u0, v0, u1, v1, stickCol, stickCol, flameCol, flameCol, l, l, l, l, 0, 0, 0, 0);
          // East (PX) — FIXED y1 on both top corners!
          pushQuad(cutout, [x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [1, 0, 0], u1, v0, u0, v1, stickCol, stickCol, flameCol, flameCol, l, l, l, l, 0, 0, 0, 0);

          torchPositions.push(wx + 0.5, y + 0.65, wz + 0.5);
          continue;
        }

        // 1D. Lantern (iron cap + glowing warm cage + optional hanging link)
        if (shape === 'lantern') {
          const [uMin, vMin, uMax, vMax] = getAtlasUV(def.textures[0]);
          const uSpan = uMax - uMin;
          const vSpan = vMax - vMin;
          // Body UVs (centered on glowing cage)
          const bodyUV: [number, number, number, number] = [
            uMin + uSpan * 0.25, vMin + vSpan * 0.06,
            uMin + uSpan * 0.75, vMin + vSpan * 0.68
          ];
          const capUV: [number, number, number, number] = [
            uMin + uSpan * 0.28, vMin + vSpan * 0.65,
            uMin + uSpan * 0.72, vMin + vSpan * 0.85
          ];
          const bNorm = Math.max(blkNorm, 1.0);
          // Main lantern body
          pushBox(
            cutout,
            wx + 0.3125, y, wz + 0.3125,
            wx + 0.6875, y + 0.4375, wz + 0.6875,
            [bodyUV, bodyUV, capUV, capUV, bodyUV, bodyUV],
            [1.15, 1.08, 0.92],
            skyNorm, bNorm, 0
          );
          // Top iron cap
          pushBox(
            cutout,
            wx + 0.375, y + 0.4375, wz + 0.375,
            wx + 0.625, y + 0.5625, wz + 0.625,
            [capUV, capUV, capUV, capUV, capUV, capUV],
            [0.85, 0.88, 0.92],
            skyNorm, bNorm, 0
          );
          // Hanging chain if attached to ceiling
          const above = getBlockLocalOrNeighbor(x, y + 1, z);
          if (above !== Block.AIR && above !== Block.WATER) {
            pushBox(
              cutout,
              wx + 0.45, y + 0.5625, wz + 0.45,
              wx + 0.55, y + 1.0, wz + 0.55,
              [capUV, capUV, capUV, capUV, capUV, capUV],
              [0.7, 0.75, 0.8],
              skyNorm, bNorm, 0
            );
          }
          torchPositions.push(wx + 0.5, y + 0.3, wz + 0.5);
          continue;
        }

        // 1E. Campfire (crossed logs + glowing ember bed + flame planes)
        if (shape === 'campfire') {
          const sideUV = getAtlasUV(TextureIndex.OAK_LOG_SIDE);
          const topUV = getAtlasUV(TextureIndex.CAMPFIRE_TOP);
          const fireUV = getAtlasUV(TextureIndex.CAMPFIRE_SIDE);
          const bNorm = 1.0;

          // 4 stacked logs
          pushBox(
            solid,
            wx + 0.05, y, wz + 0.12,
            wx + 0.95, y + 0.22, wz + 0.34,
            [sideUV, sideUV, sideUV, sideUV, sideUV, sideUV],
            [0.85, 0.82, 0.80],
            skyNorm, bNorm, 0
          );
          pushBox(
            solid,
            wx + 0.05, y, wz + 0.66,
            wx + 0.95, y + 0.22, wz + 0.88,
            [sideUV, sideUV, sideUV, sideUV, sideUV, sideUV],
            [0.85, 0.82, 0.80],
            skyNorm, bNorm, 0
          );
          pushBox(
            solid,
            wx + 0.12, y + 0.16, wz + 0.05,
            wx + 0.34, y + 0.38, wz + 0.95,
            [sideUV, sideUV, sideUV, sideUV, sideUV, sideUV],
            [0.90, 0.86, 0.82],
            skyNorm, bNorm, 0
          );
          pushBox(
            solid,
            wx + 0.66, y + 0.16, wz + 0.05,
            wx + 0.88, y + 0.38, wz + 0.95,
            [sideUV, sideUV, sideUV, sideUV, sideUV, sideUV],
            [0.90, 0.86, 0.82],
            skyNorm, bNorm, 0
          );
          // Ember bed
          pushBox(
            solid,
            wx + 0.18, y + 0.02, wz + 0.18,
            wx + 0.82, y + 0.24, wz + 0.82,
            [topUV, topUV, topUV, topUV, topUV, topUV],
            [1.35, 1.15, 0.9],
            skyNorm, bNorm, 0
          );
          // Crossed flames
          const fCol: [number, number, number] = [1.4, 1.25, 0.95];
          const fl: [number, number] = [skyNorm, 1.0];
          const [fu0, fv0, fu1, fv1] = fireUV;
          pushQuad(
            cutout,
            [wx + 0.12, y + 0.15, wz + 0.12],
            [wx + 0.88, y + 0.15, wz + 0.88],
            [wx + 0.88, y + 0.95, wz + 0.88],
            [wx + 0.12, y + 0.95, wz + 0.12],
            [0, 1, 0],
            fu0, fv0, fu1, fv1,
            fCol, fCol, fCol, fCol,
            fl, fl, fl, fl,
            1.0, 1.0, 1.0, 1.0
          );
          pushQuad(
            cutout,
            [wx + 0.88, y + 0.15, wz + 0.12],
            [wx + 0.12, y + 0.15, wz + 0.88],
            [wx + 0.12, y + 0.95, wz + 0.88],
            [wx + 0.88, y + 0.95, wz + 0.12],
            [0, 1, 0],
            fu0, fv0, fu1, fv1,
            fCol, fCol, fCol, fCol,
            fl, fl, fl, fl,
            1.0, 1.0, 1.0, 1.0
          );
          torchPositions.push(wx + 0.5, y + 0.55, wz + 0.5);
          continue;
        }

        // 1F. Fences (center post + connected horizontal rails to adjacent fences or solid blocks)
        if (shape === 'fence') {
          const uv = getAtlasUV(def.textures[0]);
          const uvs: [number, number, number, number][] = [uv, uv, uv, uv, uv, uv];
          const col: [number, number, number] = [0.95, 0.95, 0.95];

          // Center post (0.375 .. 0.625)
          pushBox(solid, wx + 0.375, y, wz + 0.375, wx + 0.625, y + 1.0, wz + 0.625, uvs, col, skyNorm, blkNorm, 0);

          const connectsTo = (nb: Block) => {
            if (nb === Block.OAK_FENCE || nb === Block.NETHER_BRICK_FENCE) return true;
            const nDef = BLOCK_DEFS[nb];
            return Boolean(nDef && nDef.solid && !nDef.transparent);
          };

          if (connectsTo(getBlockLocalOrNeighbor(x + 1, y, z))) {
            pushBox(solid, wx + 0.625, y + 0.72, wz + 0.4375, wx + 1.0, y + 0.91, wz + 0.5625, uvs, col, skyNorm, blkNorm, 0);
            pushBox(solid, wx + 0.625, y + 0.34, wz + 0.4375, wx + 1.0, y + 0.53, wz + 0.5625, uvs, col, skyNorm, blkNorm, 0);
          }
          if (connectsTo(getBlockLocalOrNeighbor(x - 1, y, z))) {
            pushBox(solid, wx, y + 0.72, wz + 0.4375, wx + 0.375, y + 0.91, wz + 0.5625, uvs, col, skyNorm, blkNorm, 0);
            pushBox(solid, wx, y + 0.34, wz + 0.4375, wx + 0.375, y + 0.53, wz + 0.5625, uvs, col, skyNorm, blkNorm, 0);
          }
          if (connectsTo(getBlockLocalOrNeighbor(x, y, z + 1))) {
            pushBox(solid, wx + 0.4375, y + 0.72, wz + 0.625, wx + 0.5625, y + 0.91, wz + 1.0, uvs, col, skyNorm, blkNorm, 0);
            pushBox(solid, wx + 0.4375, y + 0.34, wz + 0.625, wx + 0.5625, y + 0.53, wz + 1.0, uvs, col, skyNorm, blkNorm, 0);
          }
          if (connectsTo(getBlockLocalOrNeighbor(x, y, z - 1))) {
            pushBox(solid, wx + 0.4375, y + 0.72, wz, wx + 0.5625, y + 0.91, wz + 0.375, uvs, col, skyNorm, blkNorm, 0);
            pushBox(solid, wx + 0.4375, y + 0.34, wz, wx + 0.5625, y + 0.53, wz + 0.375, uvs, col, skyNorm, blkNorm, 0);
          }
          continue;
        }

        // 1G. Translucent blocks (Water, Ice, Glass, Portal) & Lava (liquid in solid/emissive buffer)
        if (isTranslucentBlock(block) || block === Block.LAVA) {
          const isWater = block === Block.WATER;
          const isLava = block === Block.LAVA;
          const target = isLava ? solid : water;
          const wDepth = isWater ? Math.min(1.0, getWaterDepth(x, y, z) / 10.0) : 0.0;

          for (let f = 0; f < 6; f++) {
            const face = MESHER_FACES[f];
            const nx = x + face.dir[0];
            const ny = y + face.dir[1];
            const nz = z + face.dir[2];
            const neighbor = getBlockLocalOrNeighbor(nx, ny, nz);
            const nDef = BLOCK_DEFS[neighbor] || BLOCK_DEFS[Block.AIR];

            if (isWater) {
              if (neighbor === Block.WATER || neighbor === Block.KELP || neighbor === Block.SEAGRASS) continue;
              if (!nDef.transparent && neighbor !== Block.AIR) continue;
            } else if (isLava) {
              if (neighbor === Block.LAVA) continue;
              if (!nDef.transparent && neighbor !== Block.AIR) continue;
            } else {
              if (neighbor === block) continue;
              if (!nDef.transparent && neighbor !== Block.AIR) continue;
            }

            const [u0, v0, u1, v1] = getAtlasUV(def.textures[f]);
            const [nSky, nBlk] = getLightLocalOrNeighbor(nx, ny, nz);
            const lVal: [number, number] = [
              Math.max(skyNorm, nSky / 15),
              (isLava || block === Block.PORTAL) ? 1.0 : Math.max(blkNorm, nBlk / 15)
            ];

            const dropAbove = (isWater || isLava) && getBlockLocalOrNeighbor(x, y + 1, z) !== block;
            const dropAmount = isWater ? -0.12 : isLava ? -0.10 : 0;

            const c0 = face.corners[0];
            const c1 = face.corners[1];
            const c2 = face.corners[2];
            const c3 = face.corners[3];

            const getDrop = (cy: number) => {
              if (!dropAbove) return 0;
              if (f === 2) return dropAmount;
              if (cy === 1) return dropAmount;
              return 0;
            };

            const tint: [number, number, number] = isLava
              ? [1.15, 1.05, 0.95]
              : [face.light, face.light, face.light];

            const extraVal = isWater ? (y < seaLevel - 2 ? Math.max(wDepth, 0.35) : wDepth) : 0.0;

            pushQuad(
              target,
              [wx + c0[0], y + c0[1] + getDrop(c0[1]), wz + c0[2]],
              [wx + c1[0], y + c1[1] + getDrop(c1[1]), wz + c1[2]],
              [wx + c2[0], y + c2[1] + getDrop(c2[1]), wz + c2[2]],
              [wx + c3[0], y + c3[1] + getDrop(c3[1]), wz + c3[2]],
              [face.norm[0], face.norm[1], face.norm[2]],
              u0, v0, u1, v1,
              tint, tint, tint, tint,
              lVal, lVal, lVal, lVal,
              extraVal, extraVal, extraVal, extraVal,
              false
            );
          }
          continue;
        }

        // 1H. Alpha-cutout full cubes (leaves, spawner, brewing stand)
        if (isCutoutCubeBlock(block)) {
          const isLeaves = isLeavesBlock(block);
          const tint = def.foliageTint ? getBiomeFoliageTint(biomeIdx, block) : [1.0, 1.0, 1.0];
          const sway = isLeaves ? 1.0 : 0.0;

          for (let f = 0; f < 6; f++) {
            const face = MESHER_FACES[f];
            const nx = x + face.dir[0];
            const ny = y + face.dir[1];
            const nz = z + face.dir[2];
            const neighbor = getBlockLocalOrNeighbor(nx, ny, nz);
            const nDef = BLOCK_DEFS[neighbor] || BLOCK_DEFS[Block.AIR];

            if (!nDef.transparent) continue;
            if (isLeaves && neighbor === block) continue; // Cull internal faces between same leaf type for huge perf gain

            const [u0, v0, u1, v1] = getAtlasUV(def.textures[f]);
            const [nSky, nBlk] = getLightLocalOrNeighbor(nx, ny, nz);
            const lVal: [number, number] = [nSky / 15, nBlk / 15];
            const shade = face.light * 0.95;
            const c: [number, number, number] = [shade * tint[0], shade * tint[1], shade * tint[2]];

            const c0 = face.corners[0];
            const c1 = face.corners[1];
            const c2 = face.corners[2];
            const c3 = face.corners[3];

            pushQuad(
              cutout,
              [wx + c0[0], y + c0[1], wz + c0[2]],
              [wx + c1[0], y + c1[1], wz + c1[2]],
              [wx + c2[0], y + c2[1], wz + c2[2]],
              [wx + c3[0], y + c3[1], wz + c3[2]],
              [face.norm[0], face.norm[1], face.norm[2]],
              u0, v0, u1, v1,
              c, c, c, c,
              lVal, lVal, lVal, lVal,
              sway, sway, sway, sway,
              false
            );
          }
          continue;
        }
      }
    }
  }

  // --- PASS 2: AO-Aware Greedy Mesher for opaque solid cubes ---
  const isGreedyOpaque = (b: Block): boolean => {
    if (b === Block.AIR || b === Block.LAVA) return false;
    const def = BLOCK_DEFS[b];
    if (!def) return false;
    const shape = def.renderShape ?? 'cube';
    if (shape !== 'cube') return false;
    if (isCutoutCubeBlock(b) || isTranslucentBlock(b)) return false;
    return !def.transparent;
  };

  // Compute AO [0..3] for 4 corners of face `f` at (x, y, z)
  const computeFaceCornerAO = (
    x: number, y: number, z: number,
    f: number,
    cIdx: number
  ): number => {
    if (!smoothLighting) return 3;
    const corner = MESHER_FACES[f].corners[cIdx];
    let s1 = false, s2 = false, cor = false;
    if (f === 2) { // PY
      const dx = corner[0] === 1 ? 1 : -1;
      const dz = corner[2] === 1 ? 1 : -1;
      s1 = isOpaqueForAO(getBlockLocalOrNeighbor(x + dx, y + 1, z));
      s2 = isOpaqueForAO(getBlockLocalOrNeighbor(x, y + 1, z + dz));
      cor = isOpaqueForAO(getBlockLocalOrNeighbor(x + dx, y + 1, z + dz));
    } else if (f === 3) { // NY
      const dx = corner[0] === 1 ? 1 : -1;
      const dz = corner[2] === 1 ? 1 : -1;
      s1 = isOpaqueForAO(getBlockLocalOrNeighbor(x + dx, y - 1, z));
      s2 = isOpaqueForAO(getBlockLocalOrNeighbor(x, y - 1, z + dz));
      cor = isOpaqueForAO(getBlockLocalOrNeighbor(x + dx, y - 1, z + dz));
    } else if (f === 0) { // PX
      const dy = corner[1] === 1 ? 1 : -1;
      const dz = corner[2] === 1 ? 1 : -1;
      s1 = isOpaqueForAO(getBlockLocalOrNeighbor(x + 1, y + dy, z));
      s2 = isOpaqueForAO(getBlockLocalOrNeighbor(x + 1, y, z + dz));
      cor = isOpaqueForAO(getBlockLocalOrNeighbor(x + 1, y + dy, z + dz));
    } else if (f === 1) { // NX
      const dy = corner[1] === 1 ? 1 : -1;
      const dz = corner[2] === 1 ? 1 : -1;
      s1 = isOpaqueForAO(getBlockLocalOrNeighbor(x - 1, y + dy, z));
      s2 = isOpaqueForAO(getBlockLocalOrNeighbor(x - 1, y, z + dz));
      cor = isOpaqueForAO(getBlockLocalOrNeighbor(x - 1, y + dy, z + dz));
    } else if (f === 4) { // PZ
      const dx = corner[0] === 1 ? 1 : -1;
      const dy = corner[1] === 1 ? 1 : -1;
      s1 = isOpaqueForAO(getBlockLocalOrNeighbor(x + dx, y, z + 1));
      s2 = isOpaqueForAO(getBlockLocalOrNeighbor(x, y + dy, z + 1));
      cor = isOpaqueForAO(getBlockLocalOrNeighbor(x + dx, y + dy, z + 1));
    } else { // NZ
      const dx = corner[0] === 1 ? 1 : -1;
      const dy = corner[1] === 1 ? 1 : -1;
      s1 = isOpaqueForAO(getBlockLocalOrNeighbor(x + dx, y, z - 1));
      s2 = isOpaqueForAO(getBlockLocalOrNeighbor(x, y + dy, z - 1));
      cor = isOpaqueForAO(getBlockLocalOrNeighbor(x + dx, y + dy, z - 1));
    }
    if (s1 && s2) return 0;
    return 3 - ((s1 ? 1 : 0) + (s2 ? 1 : 0) + (cor ? 1 : 0));
  };

  // Sweep each of the 6 face orientations with AO-aware greedy rectangle extraction

  const solidTileRects: number[] = [];

  const emitGreedySolidQuad = (
    p0: [number, number, number],
    p1: [number, number, number],
    p2: [number, number, number],
    p3: [number, number, number],
    norm: [number, number, number],
    texIndex: number,
    wTiles: number,
    hTiles: number,
    ao0: number, ao1: number, ao2: number, ao3: number,
    sky: number, blk: number,
    tintR: number, tintG: number, tintB: number,
    faceLight: number
  ) => {
    const [u0, v0, u1, v1] = getAtlasUV(texIndex);
    const l: [number, number] = [sky / 15, blk / 15];
    const m0 = faceLight * AO_LEVELS[ao0];
    const m1 = faceLight * AO_LEVELS[ao1];
    const m2 = faceLight * AO_LEVELS[ao2];
    const m3 = faceLight * AO_LEVELS[ao3];

    // Flip quad diagonal when ao0 + ao2 < ao1 + ao3 to eliminate AO anisotropy artifacts
    const flipDiag = ao0 + ao2 < ao1 + ao3;

    if (wTiles === 1 && hTiles === 1) {
      pushQuad(
        solid,
        p0, p1, p2, p3,
        norm,
        u0, v0, u1, v1,
        [m0 * tintR, m0 * tintG, m0 * tintB],
        [m1 * tintR, m1 * tintG, m1 * tintB],
        [m2 * tintR, m2 * tintG, m2 * tintB],
        [m3 * tintR, m3 * tintG, m3 * tintB],
        l, l, l, l,
        0, 0, 0, 0,
        flipDiag
      );
      for (let i = 0; i < 4; i++) solidTileRects.push(0, 0, 0, 0);
    } else {
      // Tile-local coordinates [0..wTiles] x [0..hTiles] paired with atlas tile rect
      pushQuad(
        solid,
        p0, p1, p2, p3,
        norm,
        0, 0, wTiles, hTiles,
        [m0 * tintR, m0 * tintG, m0 * tintB],
        [m1 * tintR, m1 * tintG, m1 * tintB],
        [m2 * tintR, m2 * tintG, m2 * tintB],
        [m3 * tintR, m3 * tintG, m3 * tintB],
        l, l, l, l,
        0, 0, 0, 0,
        flipDiag
      );
      const uSpan = u1 - u0;
      const vSpan = v1 - v0;
      for (let i = 0; i < 4; i++) solidTileRects.push(u0, v0, uSpan, vSpan);
    }
  };

  // Run greedy meshing for each of the 6 faces
  for (let f = 0; f < 6; f++) {
    const face = MESHER_FACES[f];
    const isX = f === 0 || f === 1;
    const isY = f === 2 || f === 3;
    const dLen = isY ? H : W;
    const uLen = W;
    const vLen = isY ? D : H;

    for (let d = 0; d < dLen; d++) {
      let hasAnyFace = false;
      for (let v = 0; v < vLen; v++) {
        const rowOff = v * uLen;
        for (let u = 0; u < uLen; u++) {
          const x = isX ? d : u;
          const y = isY ? d : v;
          const z = isX ? u : isY ? v : d;

          const block = data[getChunkIdx(x, y, z)] as Block;
          const mIdx = rowOff + u;
          if (!isGreedyOpaque(block)) {
            maskKey[mIdx] = 0;
            continue;
          }

          const nx = x + face.dir[0];
          const ny = y + face.dir[1];
          const nz = z + face.dir[2];
          const neighbor = getBlockLocalOrNeighbor(nx, ny, nz);
          const nDef = BLOCK_DEFS[neighbor] || BLOCK_DEFS[Block.AIR];
          if (!nDef.transparent) {
            maskKey[mIdx] = 0;
            continue;
          }

          hasAnyFace = true;
          const def = BLOCK_DEFS[block]!;
          const texIndex = def.textures[f];

          const ao0 = computeFaceCornerAO(x, y, z, f, 0);
          const ao1 = computeFaceCornerAO(x, y, z, f, 1);
          const ao2 = computeFaceCornerAO(x, y, z, f, 2);
          const ao3 = computeFaceCornerAO(x, y, z, f, 3);

          const [nSky, nBlk] = getLightLocalOrNeighbor(nx, ny, nz);
          const biomeIdx = biomes[z * 16 + x] ?? 0;
          const applyTint = Boolean(def.foliageTint && (f === 2 || block === Block.MOSS_BLOCK));
          const tint = applyTint ? getBiomeFoliageTint(biomeIdx, block) : [1.0, 1.0, 1.0];
          const tintKey = applyTint ? biomeIdx : 15;

          const key =
            ((block & 0xff) + 1) |
            ((texIndex & 0xff) << 9) |
            ((ao0 | (ao1 << 2) | (ao2 << 4) | (ao3 << 6)) << 17) |
            ((nSky & 0xf) << 25) |
            (((nBlk & 0xf) ^ ((tintKey & 0xf) << 4)) << 29);

          maskKey[mIdx] = key || 1;
          maskTex[mIdx] = texIndex;
          maskAO0[mIdx] = ao0;
          maskAO1[mIdx] = ao1;
          maskAO2[mIdx] = ao2;
          maskAO3[mIdx] = ao3;
          maskSky[mIdx] = nSky;
          maskBlk[mIdx] = nBlk;
          maskColR[mIdx] = tint[0];
          maskColG[mIdx] = tint[1];
          maskColB[mIdx] = tint[2];
          maskFoliage[mIdx] = block;
        }
      }

      if (!hasAnyFace) continue;

      const canMerge = (a: number, b: number) =>
        maskKey[a] === maskKey[b] &&
        maskFoliage[a] === maskFoliage[b] &&
        maskTex[a] === maskTex[b] &&
        maskAO0[a] === maskAO0[b] &&
        maskAO1[a] === maskAO1[b] &&
        maskAO2[a] === maskAO2[b] &&
        maskAO3[a] === maskAO3[b] &&
        maskSky[a] === maskSky[b] &&
        maskBlk[a] === maskBlk[b] &&
        Math.abs(maskColR[a] - maskColR[b]) < 0.002 &&
        Math.abs(maskColG[a] - maskColG[b]) < 0.002 &&
        Math.abs(maskColB[a] - maskColB[b]) < 0.002;

      for (let v = 0; v < vLen; v++) {
        for (let u = 0; u < uLen; ) {
          const startIdx = v * uLen + u;
          if (maskKey[startIdx] === 0) {
            u++;
            continue;
          }

          let w = 1;
          while (u + w < uLen && maskKey[startIdx + w] !== 0 && canMerge(startIdx, startIdx + w)) {
            w++;
          }

          let h = 1;
          outer: while (v + h < vLen) {
            const rowBase = (v + h) * uLen + u;
            for (let k = 0; k < w; k++) {
              const cmpIdx = rowBase + k;
              if (maskKey[cmpIdx] === 0 || !canMerge(startIdx, cmpIdx)) {
                break outer;
              }
            }
            h++;
          }

          const texIndex = maskTex[startIdx];
          const ao0 = maskAO0[startIdx];
          const ao1 = maskAO1[startIdx];
          const ao2 = maskAO2[startIdx];
          const ao3 = maskAO3[startIdx];
          const sky = maskSky[startIdx];
          const blk = maskBlk[startIdx];
          const tintR = maskColR[startIdx];
          const tintG = maskColG[startIdx];
          const tintB = maskColB[startIdx];

          let p0: [number, number, number];
          let p1: [number, number, number];
          let p2: [number, number, number];
          let p3: [number, number, number];

          if (f === 0) {
            // PX: x = d + 1, Z = [u..u+w], Y = [v..v+h]
            const px = worldX + d + 1;
            const z0 = worldZ + u;
            const z1 = z0 + w;
            p0 = [px, v, z1];
            p1 = [px, v, z0];
            p2 = [px, v + h, z0];
            p3 = [px, v + h, z1];
          } else if (f === 1) {
            // NX: x = d, Z = [u..u+w], Y = [v..v+h]
            const px = worldX + d;
            const z0 = worldZ + u;
            const z1 = z0 + w;
            p0 = [px, v, z0];
            p1 = [px, v, z1];
            p2 = [px, v + h, z1];
            p3 = [px, v + h, z0];
          } else if (f === 2) {
            // PY: y = d + 1, X = [u..u+w], Z = [v..v+h]
            const py = d + 1;
            const x0 = worldX + u;
            const x1 = x0 + w;
            const z0 = worldZ + v;
            const z1 = z0 + h;
            p0 = [x0, py, z1];
            p1 = [x1, py, z1];
            p2 = [x1, py, z0];
            p3 = [x0, py, z0];
          } else if (f === 3) {
            // NY: y = d, X = [u..u+w], Z = [v..v+h]
            const py = d;
            const x0 = worldX + u;
            const x1 = x0 + w;
            const z0 = worldZ + v;
            const z1 = z0 + h;
            p0 = [x0, py, z0];
            p1 = [x1, py, z0];
            p2 = [x1, py, z1];
            p3 = [x0, py, z1];
          } else if (f === 4) {
            // PZ: z = d + 1, X = [u..u+w], Y = [v..v+h]
            const pz = worldZ + d + 1;
            const x0 = worldX + u;
            const x1 = x0 + w;
            p0 = [x0, v, pz];
            p1 = [x1, v, pz];
            p2 = [x1, v + h, pz];
            p3 = [x0, v + h, pz];
          } else {
            // NZ: z = d, X = [u..u+w], Y = [v..v+h]
            const pz = worldZ + d;
            const x0 = worldX + u;
            const x1 = x0 + w;
            p0 = [x1, v, pz];
            p1 = [x0, v, pz];
            p2 = [x0, v + h, pz];
            p3 = [x1, v + h, pz];
          }

          emitGreedySolidQuad(
            p0, p1, p2, p3,
            [face.norm[0], face.norm[1], face.norm[2]],
            texIndex,
            w, h,
            ao0, ao1, ao2, ao3,
            sky, blk,
            tintR, tintG, tintB,
            face.light
          );

          // Clear covered cells from mask
          for (let dv = 0; dv < h; dv++) {
            const rowBase = (v + dv) * uLen + u;
            for (let du = 0; du < w; du++) {
              maskKey[rowBase + du] = 0;
            }
          }

          u += w;
        }
      }
    }
  }

  const solidOut = finalizeBuilder(solid, 'aFoliage');
  const cutoutOut = finalizeBuilder(cutout, 'aFoliage');
  const waterOut = finalizeBuilder(water, 'aWaterDepth');

  if (solidOut) {
    const totalVertices = solidOut.positions.length / 3;
    const preGreedyVertices = totalVertices - solidTileRects.length / 4;
    if (preGreedyVertices > 0) {
      const fullTileRect = new Float32Array(totalVertices * 4);
      fullTileRect.set(solidTileRects, preGreedyVertices * 4);
      solidOut.aTileRect = fullTileRect;
    } else {
      solidOut.aTileRect = new Float32Array(solidTileRects);
    }
  }

  return {
    solid: solidOut,
    cutout: cutoutOut,
    water: waterOut,
    torchPositions
  };
}
