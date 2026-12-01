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
  nxBiomes?: Uint8Array;
  pxBiomes?: Uint8Array;
  nzBiomes?: Uint8Array;
  pzBiomes?: Uint8Array;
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

// Precomputed atlas UV table (256 tiles * 4 floats) to avoid [u0, v0, u1, v1] allocations in hot meshing loops
const ATLAS_UV_TABLE = new Float32Array(256 * 4);
const UV_PAD = 0.25 / ATLAS_SIZE;
for (let i = 0; i < 256; i++) {
  const tileU = (i % ATLAS_TILES_PER_ROW) * ATLAS_TILE_SIZE;
  const tileV = Math.floor(i / ATLAS_TILES_PER_ROW) * ATLAS_TILE_SIZE;
  ATLAS_UV_TABLE[i * 4 + 0] = tileU / ATLAS_SIZE + UV_PAD;
  ATLAS_UV_TABLE[i * 4 + 1] = 1 - (tileV + ATLAS_TILE_SIZE) / ATLAS_SIZE + UV_PAD;
  ATLAS_UV_TABLE[i * 4 + 2] = (tileU + ATLAS_TILE_SIZE) / ATLAS_SIZE - UV_PAD;
  ATLAS_UV_TABLE[i * 4 + 3] = 1 - tileV / ATLAS_SIZE - UV_PAD;
}

// Module-level scratch buffers (safe in both main thread and isolated Web Worker scope)
const SLICE_SIZE = 16 * 128;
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
const smoothTintR = new Float32Array(256);
const smoothTintG = new Float32Array(256);
const smoothTintB = new Float32Array(256);
const scratchTint = new Float32Array(3);
const scratchBoxUV = new Float32Array(24); // 6 faces * 4 floats

function writeRawBiomeTint(biomeIdx: number) {
  const biome = indexToBiome(biomeIdx);
  switch (biome) {
    case BiomeType.PLAINS:
      scratchTint[0] = 0.96; scratchTint[1] = 1.02; scratchTint[2] = 0.88;
      return;
    case BiomeType.FOREST:
      scratchTint[0] = 0.88; scratchTint[1] = 0.99; scratchTint[2] = 0.84;
      return;
    case BiomeType.CHERRY_GROVE:
      scratchTint[0] = 0.94; scratchTint[1] = 1.03; scratchTint[2] = 0.90;
      return;
    case BiomeType.SNOWY_TAIGA:
      scratchTint[0] = 0.76; scratchTint[1] = 0.92; scratchTint[2] = 0.86;
      return;
    case BiomeType.MOUNTAINS:
      scratchTint[0] = 0.84; scratchTint[1] = 0.95; scratchTint[2] = 0.86;
      return;
    case BiomeType.DESERT:
    case BiomeType.BADLANDS:
      scratchTint[0] = 1.05; scratchTint[1] = 0.94; scratchTint[2] = 0.72;
      return;
    case BiomeType.OCEAN:
      scratchTint[0] = 0.90; scratchTint[1] = 1.0; scratchTint[2] = 0.90;
      return;
    default:
      scratchTint[0] = 1.0; scratchTint[1] = 1.0; scratchTint[2] = 1.0;
      return;
  }
}

function isNeutralFoliageTintBlock(block: Block): boolean {
  return (
    block === Block.CHERRY_LEAVES ||
    block === Block.PINK_BLOSSOM ||
    block === Block.DANDELION ||
    block === Block.POPPY ||
    block === Block.BLUE_ORCHID ||
    block === Block.RED_MUSHROOM ||
    block === Block.BROWN_MUSHROOM ||
    block === Block.WHEAT_CROP
  );
}

function precomputeSmoothBiomeTints(biomes: Uint8Array, neighbors?: NeighborMeshData) {
  const getBiomeAt = (lx: number, lz: number): number => {
    if (lx >= 0 && lx < W && lz >= 0 && lz < D) {
      return biomes[lz * W + lx] ?? 0;
    }
    if (lx < 0 && lz >= 0 && lz < D && neighbors?.nxBiomes) {
      return neighbors.nxBiomes[lz * W + (W - 1)] ?? 0;
    }
    if (lx >= W && lz >= 0 && lz < D && neighbors?.pxBiomes) {
      return neighbors.pxBiomes[lz * W + 0] ?? 0;
    }
    if (lz < 0 && lx >= 0 && lx < W && neighbors?.nzBiomes) {
      return neighbors.nzBiomes[(D - 1) * W + lx] ?? 0;
    }
    if (lz >= D && lx >= 0 && lx < W && neighbors?.pzBiomes) {
      return neighbors.pzBiomes[0 * W + lx] ?? 0;
    }
    const cx = lx < 0 ? 0 : lx >= W ? W - 1 : lx;
    const cz = lz < 0 ? 0 : lz >= D ? D - 1 : lz;
    return biomes[cz * W + cx] ?? 0;
  };

  for (let z = 0; z < D; z++) {
    for (let x = 0; x < W; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let weightSum = 0;
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          const w = dx === 0 && dz === 0 ? 2 : (dx === 0 || dz === 0 ? 1 : 1);
          writeRawBiomeTint(getBiomeAt(x + dx, z + dz));
          r += scratchTint[0] * w;
          g += scratchTint[1] * w;
          b += scratchTint[2] * w;
          weightSum += w;
        }
      }
      const idx = z * W + x;
      // Quantize smoothly to 1/32 steps so uniform regions stay 100% greedy-merged while borders feather smoothly
      smoothTintR[idx] = Math.round((r / weightSum) * 32) / 32;
      smoothTintG[idx] = Math.round((g / weightSum) * 32) / 32;
      smoothTintB[idx] = Math.round((b / weightSum) * 32) / 32;
    }
  }
}

function writeColumnFoliageTint(colIdx: number, block: Block) {
  if (isNeutralFoliageTintBlock(block)) {
    scratchTint[0] = 1.0;
    scratchTint[1] = 1.0;
    scratchTint[2] = 1.0;
    return;
  }
  scratchTint[0] = smoothTintR[colIdx];
  scratchTint[1] = smoothTintG[colIdx];
  scratchTint[2] = smoothTintB[colIdx];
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
  x0: number, y0: number, z0: number,
  x1: number, y1: number, z1: number,
  x2: number, y2: number, z2: number,
  x3: number, y3: number, z3: number,
  nx: number, ny: number, nz: number,
  u0: number, v0: number, u1: number, v1: number,
  r0: number, g0: number, b0: number,
  r1: number, g1: number, b1: number,
  r2: number, g2: number, b2: number,
  r3: number, g3: number, b3: number,
  sky0: number, blk0: number,
  sky1: number, blk1: number,
  sky2: number, blk2: number,
  sky3: number, blk3: number,
  ex0: number, ex1: number, ex2: number, ex3: number,
  flipDiag: boolean = false
) {
  const v = b.vertexCount;
  b.positions.push(
    x0, y0, z0,
    x1, y1, z1,
    x2, y2, z2,
    x3, y3, z3
  );
  b.normals.push(
    nx, ny, nz,
    nx, ny, nz,
    nx, ny, nz,
    nx, ny, nz
  );
  b.uvs.push(u0, v0, u1, v0, u1, v1, u0, v1);
  b.colors.push(
    r0, g0, b0,
    r1, g1, b1,
    r2, g2, b2,
    r3, g3, b3
  );
  b.aLight.push(
    sky0, blk0,
    sky1, blk1,
    sky2, blk2,
    sky3, blk3
  );
  b.extra.push(ex0, ex1, ex2, ex3);

  if (flipDiag) {
    b.indices.push(v + 1, v + 2, v + 3, v + 1, v + 3, v + 0);
  } else {
    b.indices.push(v + 0, v + 1, v + 2, v + 0, v + 2, v + 3);
  }
  b.vertexCount += 4;
}

function pushQuadUniform(
  b: DynamicMeshBuilder,
  x0: number, y0: number, z0: number,
  x1: number, y1: number, z1: number,
  x2: number, y2: number, z2: number,
  x3: number, y3: number, z3: number,
  nx: number, ny: number, nz: number,
  u0: number, v0: number, u1: number, v1: number,
  r: number, g: number, bl: number,
  sky: number, blk: number,
  ex: number
) {
  const v = b.vertexCount;
  b.positions.push(
    x0, y0, z0,
    x1, y1, z1,
    x2, y2, z2,
    x3, y3, z3
  );
  b.normals.push(
    nx, ny, nz,
    nx, ny, nz,
    nx, ny, nz,
    nx, ny, nz
  );
  b.uvs.push(u0, v0, u1, v0, u1, v1, u0, v1);
  b.colors.push(
    r, g, bl,
    r, g, bl,
    r, g, bl,
    r, g, bl
  );
  b.aLight.push(
    sky, blk,
    sky, blk,
    sky, blk,
    sky, blk
  );
  b.extra.push(ex, ex, ex, ex);
  b.indices.push(v + 0, v + 1, v + 2, v + 0, v + 2, v + 3);
  b.vertexCount += 4;
}

function setBoxFaceUV(faceIndex: number, u0: number, v0: number, u1: number, v1: number) {
  const off = faceIndex * 4;
  scratchBoxUV[off + 0] = u0;
  scratchBoxUV[off + 1] = v0;
  scratchBoxUV[off + 2] = u1;
  scratchBoxUV[off + 3] = v1;
}

function setBoxUniformTileUV(texIndex: number) {
  const tOff = texIndex * 4;
  const u0 = ATLAS_UV_TABLE[tOff];
  const v0 = ATLAS_UV_TABLE[tOff + 1];
  const u1 = ATLAS_UV_TABLE[tOff + 2];
  const v1 = ATLAS_UV_TABLE[tOff + 3];
  for (let f = 0; f < 6; f++) {
    setBoxFaceUV(f, u0, v0, u1, v1);
  }
}

function pushBox(
  b: DynamicMeshBuilder,
  x0: number, y0: number, z0: number,
  x1: number, y1: number, z1: number,
  cr: number, cg: number, cb: number,
  skyNorm: number,
  blkNorm: number,
  foliage: number = 0
) {
  // PX, NX, PY, NY, PZ, NZ
  pushQuadUniform(b, x1, y0, z1, x1, y0, z0, x1, y1, z0, x1, y1, z1, 1, 0, 0,
    scratchBoxUV[0], scratchBoxUV[1], scratchBoxUV[2], scratchBoxUV[3],
    cr * 0.85, cg * 0.85, cb * 0.85, skyNorm, blkNorm, foliage);
  pushQuadUniform(b, x0, y0, z0, x0, y0, z1, x0, y1, z1, x0, y1, z0, -1, 0, 0,
    scratchBoxUV[4], scratchBoxUV[5], scratchBoxUV[6], scratchBoxUV[7],
    cr * 0.85, cg * 0.85, cb * 0.85, skyNorm, blkNorm, foliage);
  pushQuadUniform(b, x0, y1, z1, x1, y1, z1, x1, y1, z0, x0, y1, z0, 0, 1, 0,
    scratchBoxUV[8], scratchBoxUV[9], scratchBoxUV[10], scratchBoxUV[11],
    cr, cg, cb, skyNorm, blkNorm, foliage);
  pushQuadUniform(b, x0, y0, z0, x1, y0, z0, x1, y0, z1, x0, y0, z1, 0, -1, 0,
    scratchBoxUV[12], scratchBoxUV[13], scratchBoxUV[14], scratchBoxUV[15],
    cr * 0.62, cg * 0.62, cb * 0.62, skyNorm, blkNorm, foliage);
  pushQuadUniform(b, x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1, 0, 0, 1,
    scratchBoxUV[16], scratchBoxUV[17], scratchBoxUV[18], scratchBoxUV[19],
    cr * 0.92, cg * 0.92, cb * 0.92, skyNorm, blkNorm, foliage);
  pushQuadUniform(b, x1, y0, z0, x0, y0, z0, x0, y1, z0, x1, y1, z0, 0, 0, -1,
    scratchBoxUV[20], scratchBoxUV[21], scratchBoxUV[22], scratchBoxUV[23],
    cr * 0.92, cg * 0.92, cb * 0.92, skyNorm, blkNorm, foliage);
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

  precomputeSmoothBiomeTints(biomes, neighbors);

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

  const getLightByteLocalOrNeighbor = (lx: number, y: number, lz: number): number => {
    if (y >= H) return 0xf0;
    if (y < 0) return 0x00;
    if (lx >= 0 && lx < W && lz >= 0 && lz < D) {
      return light[getChunkIdx(lx, y, lz)];
    }
    if (lx === -1 && lz >= 0 && lz < D && neighbors?.nxLight) {
      return neighbors.nxLight[getChunkIdx(15, y, lz)];
    }
    if (lx === W && lz >= 0 && lz < D && neighbors?.pxLight) {
      return neighbors.pxLight[getChunkIdx(0, y, lz)];
    }
    if (lz === -1 && lx >= 0 && lx < W && neighbors?.nzLight) {
      return neighbors.nzLight[getChunkIdx(lx, y, 15)];
    }
    if (lz === D && lx >= 0 && lx < W && neighbors?.pzLight) {
      return neighbors.pzLight[getChunkIdx(lx, y, 0)];
    }
    return 0xf0;
  };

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
        const colIdx = z * 16 + x;
        const lByte = getLightByteLocalOrNeighbor(x, y, z);
        const skyNorm = ((lByte >> 4) & 0xf) / 15;
        const blkNorm = (lByte & 0xf) / 15;

        // 1A. Cross geometry (flowers, tall grass, crops, mushrooms, cobwebs, seagrass, kelp, amethyst cluster, end crystal)
        if (shape === 'cross') {
          const texIdx = (block === Block.KELP && getBlockLocalOrNeighbor(x, y + 1, z) !== Block.KELP)
            ? TextureIndex.KELP_TOP
            : def.textures[0];
          const tOff = texIdx * 4;
          const u0 = ATLAS_UV_TABLE[tOff];
          const v0 = ATLAS_UV_TABLE[tOff + 1];
          const u1 = ATLAS_UV_TABLE[tOff + 2];
          const v1 = ATLAS_UV_TABLE[tOff + 3];

          let cr = 0.92, cg = 0.92, cb = 0.92;
          if (def.foliageTint) {
            writeColumnFoliageTint(colIdx, block);
            cr *= scratchTint[0];
            cg *= scratchTint[1];
            cb *= scratchTint[2];
          }
          const isEmissive = block === Block.AMETHYST_CLUSTER || block === Block.END_CRYSTAL;
          const bNorm = isEmissive ? Math.max(blkNorm, 0.75) : blkNorm;
          const sway = (block === Block.COBWEB || block === Block.AMETHYST_CLUSTER || block === Block.END_CRYSTAL) ? 0.0 : 1.0;

          // Two crossed diagonal planes (front & back rendered because cutoutMaterial is DoubleSide)
          pushQuadUniform(
            cutout,
            wx + 0.1, y, wz + 0.1,
            wx + 0.9, y, wz + 0.9,
            wx + 0.9, y + 0.95, wz + 0.9,
            wx + 0.1, y + 0.95, wz + 0.1,
            0, 1, 0,
            u0, v0, u1, v1,
            cr, cg, cb,
            skyNorm, bNorm,
            sway
          );
          pushQuadUniform(
            cutout,
            wx + 0.9, y, wz + 0.1,
            wx + 0.1, y, wz + 0.9,
            wx + 0.1, y + 0.95, wz + 0.9,
            wx + 0.9, y + 0.95, wz + 0.1,
            0, 1, 0,
            u0, v0, u1, v1,
            cr, cg, cb,
            skyNorm, bNorm,
            sway
          );
          continue;
        }

        // 1B. Flat attachments (rails, lily pads, redstone wire, end portal)
        if (shape === 'flat') {
          const tOff = def.textures[0] * 4;
          const u0 = ATLAS_UV_TABLE[tOff];
          const v0 = ATLAS_UV_TABLE[tOff + 1];
          const u1 = ATLAS_UV_TABLE[tOff + 2];
          const v1 = ATLAS_UV_TABLE[tOff + 3];
          const yOff = block === Block.END_PORTAL ? y + 0.75 : y + 0.03;

          let cr = 0.95, cg = 0.95, cb = 0.95;
          if (def.foliageTint) {
            writeColumnFoliageTint(colIdx, block);
            cr *= scratchTint[0];
            cg *= scratchTint[1];
            cb *= scratchTint[2];
          }
          const bNorm = block === Block.END_PORTAL ? 1.0 : blkNorm;
          const target = block === Block.END_PORTAL ? water : cutout;
          const sway = block === Block.LILY_PAD ? 1.0 : 0.0;

          pushQuadUniform(
            target,
            wx, yOff, wz + 1,
            wx + 1, yOff, wz + 1,
            wx + 1, yOff, wz,
            wx, yOff, wz,
            0, 1, 0,
            u0, v0, u1, v1,
            cr, cg, cb,
            skyNorm, bNorm,
            sway
          );
          continue;
        }

        // 1C. Torches (clean slender 3D post, fixing old East face vertex bug!)
        if (shape === 'torch') {
          const tOff = def.textures[0] * 4;
          const uMin = ATLAS_UV_TABLE[tOff];
          const vMin = ATLAS_UV_TABLE[tOff + 1];
          const uMax = ATLAS_UV_TABLE[tOff + 2];
          const vMax = ATLAS_UV_TABLE[tOff + 3];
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
          const fr = isRedstone ? 1.5 : 1.45;
          const fg = isRedstone ? 0.35 : 1.25;
          const fb = isRedstone ? 0.3 : 0.85;
          const sr = 0.92, sg = 0.84, sb = 0.72;
          const bNorm = Math.max(blkNorm, isRedstone ? 0.55 : 0.95);

          // Top flame cap
          pushQuadUniform(cutout, x0, y1, z1, x1, y1, z1, x1, y1, z0, x0, y1, z0, 0, 1, 0, u0, vFlame, u1, v1, fr, fg, fb, skyNorm, bNorm, 0);
          // Bottom
          pushQuadUniform(cutout, x0, y0, z0, x1, y0, z0, x1, y0, z1, x0, y0, z1, 0, -1, 0, u0, v0, u1, vFlame, 0.5, 0.4, 0.3, skyNorm, bNorm, 0);
          // North (NZ)
          pushQuad(cutout, x1, y0, z0, x0, y0, z0, x0, y1, z0, x1, y1, z0, 0, 0, -1, u1, v0, u0, v1, sr, sg, sb, sr, sg, sb, fr, fg, fb, fr, fg, fb, skyNorm, bNorm, skyNorm, bNorm, skyNorm, bNorm, skyNorm, bNorm, 0, 0, 0, 0);
          // South (PZ)
          pushQuad(cutout, x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1, 0, 0, 1, u0, v0, u1, v1, sr, sg, sb, sr, sg, sb, fr, fg, fb, fr, fg, fb, skyNorm, bNorm, skyNorm, bNorm, skyNorm, bNorm, skyNorm, bNorm, 0, 0, 0, 0);
          // West (NX)
          pushQuad(cutout, x0, y0, z0, x0, y0, z1, x0, y1, z1, x0, y1, z0, -1, 0, 0, u0, v0, u1, v1, sr, sg, sb, sr, sg, sb, fr, fg, fb, fr, fg, fb, skyNorm, bNorm, skyNorm, bNorm, skyNorm, bNorm, skyNorm, bNorm, 0, 0, 0, 0);
          // East (PX)
          pushQuad(cutout, x1, y0, z1, x1, y0, z0, x1, y1, z0, x1, y1, z1, 1, 0, 0, u1, v0, u0, v1, sr, sg, sb, sr, sg, sb, fr, fg, fb, fr, fg, fb, skyNorm, bNorm, skyNorm, bNorm, skyNorm, bNorm, skyNorm, bNorm, 0, 0, 0, 0);

          torchPositions.push(wx + 0.5, y + 0.65, wz + 0.5);
          continue;
        }

        // 1D. Lantern (iron cap + glowing warm cage + optional hanging link)
        if (shape === 'lantern') {
          const tOff = def.textures[0] * 4;
          const uMin = ATLAS_UV_TABLE[tOff];
          const vMin = ATLAS_UV_TABLE[tOff + 1];
          const uMax = ATLAS_UV_TABLE[tOff + 2];
          const vMax = ATLAS_UV_TABLE[tOff + 3];
          const uSpan = uMax - uMin;
          const vSpan = vMax - vMin;

          const bu0 = uMin + uSpan * 0.25, bv0 = vMin + vSpan * 0.06, bu1 = uMin + uSpan * 0.75, bv1 = vMin + vSpan * 0.68;
          const cu0 = uMin + uSpan * 0.28, cv0 = vMin + vSpan * 0.65, cu1 = uMin + uSpan * 0.72, cv1 = vMin + vSpan * 0.85;
          const bNorm = Math.max(blkNorm, 1.0);

          // Main lantern body
          setBoxFaceUV(0, bu0, bv0, bu1, bv1);
          setBoxFaceUV(1, bu0, bv0, bu1, bv1);
          setBoxFaceUV(2, cu0, cv0, cu1, cv1);
          setBoxFaceUV(3, cu0, cv0, cu1, cv1);
          setBoxFaceUV(4, bu0, bv0, bu1, bv1);
          setBoxFaceUV(5, bu0, bv0, bu1, bv1);
          pushBox(cutout, wx + 0.3125, y, wz + 0.3125, wx + 0.6875, y + 0.4375, wz + 0.6875, 1.15, 1.08, 0.92, skyNorm, bNorm, 0);

          // Top iron cap
          for (let f = 0; f < 6; f++) setBoxFaceUV(f, cu0, cv0, cu1, cv1);
          pushBox(cutout, wx + 0.375, y + 0.4375, wz + 0.375, wx + 0.625, y + 0.5625, wz + 0.625, 0.85, 0.88, 0.92, skyNorm, bNorm, 0);

          // Hanging chain if attached to ceiling
          const above = getBlockLocalOrNeighbor(x, y + 1, z);
          if (above !== Block.AIR && above !== Block.WATER) {
            pushBox(cutout, wx + 0.45, y + 0.5625, wz + 0.45, wx + 0.55, y + 1.0, wz + 0.55, 0.7, 0.75, 0.8, skyNorm, bNorm, 0);
          }
          torchPositions.push(wx + 0.5, y + 0.3, wz + 0.5);
          continue;
        }

        // 1E. Campfire (crossed logs + glowing ember bed + flame planes)
        if (shape === 'campfire') {
          const bNorm = 1.0;

          // 4 stacked logs
          setBoxUniformTileUV(TextureIndex.OAK_LOG_SIDE);
          pushBox(solid, wx + 0.05, y, wz + 0.12, wx + 0.95, y + 0.22, wz + 0.34, 0.85, 0.82, 0.80, skyNorm, bNorm, 0);
          pushBox(solid, wx + 0.05, y, wz + 0.66, wx + 0.95, y + 0.22, wz + 0.88, 0.85, 0.82, 0.80, skyNorm, bNorm, 0);
          pushBox(solid, wx + 0.12, y + 0.16, wz + 0.05, wx + 0.34, y + 0.38, wz + 0.95, 0.90, 0.86, 0.82, skyNorm, bNorm, 0);
          pushBox(solid, wx + 0.66, y + 0.16, wz + 0.05, wx + 0.88, y + 0.38, wz + 0.95, 0.90, 0.86, 0.82, skyNorm, bNorm, 0);

          // Ember bed
          setBoxUniformTileUV(TextureIndex.CAMPFIRE_TOP);
          pushBox(solid, wx + 0.18, y + 0.02, wz + 0.18, wx + 0.82, y + 0.24, wz + 0.82, 1.35, 1.15, 0.9, skyNorm, bNorm, 0);

          // Crossed flames
          const fOff = TextureIndex.CAMPFIRE_SIDE * 4;
          const fu0 = ATLAS_UV_TABLE[fOff];
          const fv0 = ATLAS_UV_TABLE[fOff + 1];
          const fu1 = ATLAS_UV_TABLE[fOff + 2];
          const fv1 = ATLAS_UV_TABLE[fOff + 3];
          pushQuadUniform(
            cutout,
            wx + 0.12, y + 0.15, wz + 0.12,
            wx + 0.88, y + 0.15, wz + 0.88,
            wx + 0.88, y + 0.95, wz + 0.88,
            wx + 0.12, y + 0.95, wz + 0.12,
            0, 1, 0,
            fu0, fv0, fu1, fv1,
            1.4, 1.25, 0.95,
            skyNorm, 1.0,
            1.0
          );
          pushQuadUniform(
            cutout,
            wx + 0.88, y + 0.15, wz + 0.12,
            wx + 0.12, y + 0.15, wz + 0.88,
            wx + 0.12, y + 0.95, wz + 0.88,
            wx + 0.88, y + 0.95, wz + 0.12,
            0, 1, 0,
            fu0, fv0, fu1, fv1,
            1.4, 1.25, 0.95,
            skyNorm, 1.0,
            1.0
          );
          torchPositions.push(wx + 0.5, y + 0.55, wz + 0.5);
          continue;
        }

        // 1F. Fences (center post + connected horizontal rails to adjacent fences or solid blocks)
        if (shape === 'fence') {
          setBoxUniformTileUV(def.textures[0]);

          // Center post (0.375 .. 0.625)
          pushBox(solid, wx + 0.375, y, wz + 0.375, wx + 0.625, y + 1.0, wz + 0.625, 0.95, 0.95, 0.95, skyNorm, blkNorm, 0);

          const connectsTo = (nb: Block) => {
            if (nb === Block.OAK_FENCE || nb === Block.NETHER_BRICK_FENCE) return true;
            const nDef = BLOCK_DEFS[nb];
            return Boolean(nDef && nDef.solid && !nDef.transparent);
          };

          if (connectsTo(getBlockLocalOrNeighbor(x + 1, y, z))) {
            pushBox(solid, wx + 0.625, y + 0.72, wz + 0.4375, wx + 1.0, y + 0.91, wz + 0.5625, 0.95, 0.95, 0.95, skyNorm, blkNorm, 0);
            pushBox(solid, wx + 0.625, y + 0.34, wz + 0.4375, wx + 1.0, y + 0.53, wz + 0.5625, 0.95, 0.95, 0.95, skyNorm, blkNorm, 0);
          }
          if (connectsTo(getBlockLocalOrNeighbor(x - 1, y, z))) {
            pushBox(solid, wx, y + 0.72, wz + 0.4375, wx + 0.375, y + 0.91, wz + 0.5625, 0.95, 0.95, 0.95, skyNorm, blkNorm, 0);
            pushBox(solid, wx, y + 0.34, wz + 0.4375, wx + 0.375, y + 0.53, wz + 0.5625, 0.95, 0.95, 0.95, skyNorm, blkNorm, 0);
          }
          if (connectsTo(getBlockLocalOrNeighbor(x, y, z + 1))) {
            pushBox(solid, wx + 0.4375, y + 0.72, wz + 0.625, wx + 0.5625, y + 0.91, wz + 1.0, 0.95, 0.95, 0.95, skyNorm, blkNorm, 0);
            pushBox(solid, wx + 0.4375, y + 0.34, wz + 0.625, wx + 0.5625, y + 0.53, wz + 1.0, 0.95, 0.95, 0.95, skyNorm, blkNorm, 0);
          }
          if (connectsTo(getBlockLocalOrNeighbor(x, y, z - 1))) {
            pushBox(solid, wx + 0.4375, y + 0.72, wz, wx + 0.5625, y + 0.91, wz + 0.375, 0.95, 0.95, 0.95, skyNorm, blkNorm, 0);
            pushBox(solid, wx + 0.4375, y + 0.34, wz, wx + 0.5625, y + 0.53, wz + 0.375, 0.95, 0.95, 0.95, skyNorm, blkNorm, 0);
          }
          continue;
        }

        // 1G. Translucent blocks (Water, Ice, Glass, Portal) & Lava (liquid in solid/emissive buffer)
        if (isTranslucentBlock(block) || block === Block.LAVA) {
          const isWater = block === Block.WATER;
          const isLava = block === Block.LAVA;
          const target = isLava ? solid : water;
          const wDepth = isWater ? Math.min(1.0, getWaterDepth(x, y, z) / 10.0) : 0.0;
          const dropAbove = (isWater || isLava) && getBlockLocalOrNeighbor(x, y + 1, z) !== block;
          const dropAmount = isWater ? -0.12 : isLava ? -0.10 : 0;
          const extraVal = isWater ? (y < seaLevel - 2 ? Math.max(wDepth, 0.35) : wDepth) : 0.0;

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

            const tOff = def.textures[f] * 4;
            const u0 = ATLAS_UV_TABLE[tOff];
            const v0 = ATLAS_UV_TABLE[tOff + 1];
            const u1 = ATLAS_UV_TABLE[tOff + 2];
            const v1 = ATLAS_UV_TABLE[tOff + 3];

            const nlByte = getLightByteLocalOrNeighbor(nx, ny, nz);
            const lSky = Math.max(skyNorm, ((nlByte >> 4) & 0xf) / 15);
            const lBlk = (isLava || block === Block.PORTAL) ? 1.0 : Math.max(blkNorm, (nlByte & 0xf) / 15);

            const c0 = face.corners[0];
            const c1 = face.corners[1];
            const c2 = face.corners[2];
            const c3 = face.corners[3];

            const d0 = dropAbove && (f === 2 || c0[1] === 1) ? dropAmount : 0;
            const d1 = dropAbove && (f === 2 || c1[1] === 1) ? dropAmount : 0;
            const d2 = dropAbove && (f === 2 || c2[1] === 1) ? dropAmount : 0;
            const d3 = dropAbove && (f === 2 || c3[1] === 1) ? dropAmount : 0;

            const tr = isLava ? 1.15 : face.light;
            const tg = isLava ? 1.05 : face.light;
            const tb = isLava ? 0.95 : face.light;

            pushQuadUniform(
              target,
              wx + c0[0], y + c0[1] + d0, wz + c0[2],
              wx + c1[0], y + c1[1] + d1, wz + c1[2],
              wx + c2[0], y + c2[1] + d2, wz + c2[2],
              wx + c3[0], y + c3[1] + d3, wz + c3[2],
              face.norm[0], face.norm[1], face.norm[2],
              u0, v0, u1, v1,
              tr, tg, tb,
              lSky, lBlk,
              extraVal
            );
          }
          continue;
        }

        // 1H. Alpha-cutout full cubes (leaves, spawner, brewing stand)
        if (isCutoutCubeBlock(block)) {
          const isLeaves = isLeavesBlock(block);
          let tr = 1.0, tg = 1.0, tb = 1.0;
          if (def.foliageTint) {
            writeColumnFoliageTint(colIdx, block);
            tr = scratchTint[0]; tg = scratchTint[1]; tb = scratchTint[2];
          }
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

            const tOff = def.textures[f] * 4;
            const u0 = ATLAS_UV_TABLE[tOff];
            const v0 = ATLAS_UV_TABLE[tOff + 1];
            const u1 = ATLAS_UV_TABLE[tOff + 2];
            const v1 = ATLAS_UV_TABLE[tOff + 3];

            const nlByte = getLightByteLocalOrNeighbor(nx, ny, nz);
            const lSky = ((nlByte >> 4) & 0xf) / 15;
            const lBlk = (nlByte & 0xf) / 15;
            const shade = face.light * 0.95;

            const c0 = face.corners[0];
            const c1 = face.corners[1];
            const c2 = face.corners[2];
            const c3 = face.corners[3];

            pushQuadUniform(
              cutout,
              wx + c0[0], y + c0[1], wz + c0[2],
              wx + c1[0], y + c1[1], wz + c1[2],
              wx + c2[0], y + c2[1], wz + c2[2],
              wx + c3[0], y + c3[1], wz + c3[2],
              face.norm[0], face.norm[1], face.norm[2],
              u0, v0, u1, v1,
              shade * tr, shade * tg, shade * tb,
              lSky, lBlk,
              sway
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
    x0: number, y0: number, z0: number,
    x1: number, y1: number, z1: number,
    x2: number, y2: number, z2: number,
    x3: number, y3: number, z3: number,
    nx: number, ny: number, nz: number,
    texIndex: number,
    wTiles: number,
    hTiles: number,
    ao0: number, ao1: number, ao2: number, ao3: number,
    sky: number, blk: number,
    tintR: number, tintG: number, tintB: number,
    faceLight: number
  ) => {
    const tOff = texIndex * 4;
    const u0 = ATLAS_UV_TABLE[tOff];
    const v0 = ATLAS_UV_TABLE[tOff + 1];
    const u1 = ATLAS_UV_TABLE[tOff + 2];
    const v1 = ATLAS_UV_TABLE[tOff + 3];

    const skyNorm = sky / 15;
    const blkNorm = blk / 15;
    const m0 = faceLight * AO_LEVELS[ao0];
    const m1 = faceLight * AO_LEVELS[ao1];
    const m2 = faceLight * AO_LEVELS[ao2];
    const m3 = faceLight * AO_LEVELS[ao3];

    // Flip quad diagonal when ao0 + ao2 < ao1 + ao3 to eliminate AO anisotropy artifacts
    const flipDiag = ao0 + ao2 < ao1 + ao3;

    if (wTiles === 1 && hTiles === 1) {
      pushQuad(
        solid,
        x0, y0, z0, x1, y1, z1, x2, y2, z2, x3, y3, z3,
        nx, ny, nz,
        u0, v0, u1, v1,
        m0 * tintR, m0 * tintG, m0 * tintB,
        m1 * tintR, m1 * tintG, m1 * tintB,
        m2 * tintR, m2 * tintG, m2 * tintB,
        m3 * tintR, m3 * tintG, m3 * tintB,
        skyNorm, blkNorm, skyNorm, blkNorm, skyNorm, blkNorm, skyNorm, blkNorm,
        0, 0, 0, 0,
        flipDiag
      );
      solidTileRects.push(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
    } else {
      // Tile-local coordinates [0..wTiles] x [0..hTiles] paired with atlas tile rect
      pushQuad(
        solid,
        x0, y0, z0, x1, y1, z1, x2, y2, z2, x3, y3, z3,
        nx, ny, nz,
        0, 0, wTiles, hTiles,
        m0 * tintR, m0 * tintG, m0 * tintB,
        m1 * tintR, m1 * tintG, m1 * tintB,
        m2 * tintR, m2 * tintG, m2 * tintB,
        m3 * tintR, m3 * tintG, m3 * tintB,
        skyNorm, blkNorm, skyNorm, blkNorm, skyNorm, blkNorm, skyNorm, blkNorm,
        0, 0, 0, 0,
        flipDiag
      );
      const uSpan = u1 - u0;
      const vSpan = v1 - v0;
      solidTileRects.push(
        u0, v0, uSpan, vSpan,
        u0, v0, uSpan, vSpan,
        u0, v0, uSpan, vSpan,
        u0, v0, uSpan, vSpan
      );
    }
  };

  // Run greedy meshing for each of the 6 faces
  for (let f = 0; f < 6; f++) {
    const face = MESHER_FACES[f];
    const fnx = face.norm[0];
    const fny = face.norm[1];
    const fnz = face.norm[2];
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

          const nlByte = getLightByteLocalOrNeighbor(nx, ny, nz);
          const nSky = (nlByte >> 4) & 0xf;
          const nBlk = nlByte & 0xf;
          const colIdx = z * 16 + x;
          const applyTint = Boolean(def.foliageTint && (f === 2 || block === Block.MOSS_BLOCK));
          let tR = 1.0, tG = 1.0, tB = 1.0;
          if (applyTint) {
            writeColumnFoliageTint(colIdx, block);
            tR = scratchTint[0]; tG = scratchTint[1]; tB = scratchTint[2];
          }
          const tintKey = applyTint
            ? ((Math.round(tR * 16) + Math.round(tG * 16) * 3 + Math.round(tB * 16) * 7) & 0xf)
            : 15;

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
          maskColR[mIdx] = tR;
          maskColG[mIdx] = tG;
          maskColB[mIdx] = tB;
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

          if (f === 0) {
            const px = worldX + d + 1;
            const z0 = worldZ + u;
            const z1 = z0 + w;
            emitGreedySolidQuad(
              px, v, z1, px, v, z0, px, v + h, z0, px, v + h, z1,
              fnx, fny, fnz, texIndex, w, h, ao0, ao1, ao2, ao3, sky, blk, tintR, tintG, tintB, face.light
            );
          } else if (f === 1) {
            const px = worldX + d;
            const z0 = worldZ + u;
            const z1 = z0 + w;
            emitGreedySolidQuad(
              px, v, z0, px, v, z1, px, v + h, z1, px, v + h, z0,
              fnx, fny, fnz, texIndex, w, h, ao0, ao1, ao2, ao3, sky, blk, tintR, tintG, tintB, face.light
            );
          } else if (f === 2) {
            const py = d + 1;
            const x0 = worldX + u;
            const x1 = x0 + w;
            const z0 = worldZ + v;
            const z1 = z0 + h;
            emitGreedySolidQuad(
              x0, py, z1, x1, py, z1, x1, py, z0, x0, py, z0,
              fnx, fny, fnz, texIndex, w, h, ao0, ao1, ao2, ao3, sky, blk, tintR, tintG, tintB, face.light
            );
          } else if (f === 3) {
            const py = d;
            const x0 = worldX + u;
            const x1 = x0 + w;
            const z0 = worldZ + v;
            const z1 = z0 + h;
            emitGreedySolidQuad(
              x0, py, z0, x1, py, z0, x1, py, z1, x0, py, z1,
              fnx, fny, fnz, texIndex, w, h, ao0, ao1, ao2, ao3, sky, blk, tintR, tintG, tintB, face.light
            );
          } else if (f === 4) {
            const pz = worldZ + d + 1;
            const x0 = worldX + u;
            const x1 = x0 + w;
            emitGreedySolidQuad(
              x0, v, pz, x1, v, pz, x1, v + h, pz, x0, v + h, pz,
              fnx, fny, fnz, texIndex, w, h, ao0, ao1, ao2, ao3, sky, blk, tintR, tintG, tintB, face.light
            );
          } else {
            const pz = worldZ + d;
            const x0 = worldX + u;
            const x1 = x0 + w;
            emitGreedySolidQuad(
              x1, v, pz, x0, v, pz, x0, v + h, pz, x1, v + h, pz,
              fnx, fny, fnz, texIndex, w, h, ao0, ao1, ao2, ao3, sky, blk, tintR, tintG, tintB, face.light
            );
          }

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
