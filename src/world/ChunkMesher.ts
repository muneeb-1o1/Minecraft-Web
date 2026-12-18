import { Block, BLOCK_DEFS, TextureIndex, resolveStairHighSide, resolveDoorAlignedX } from './BlockTypes';
import { TerrainGenerator, BiomeType, indexToBiome } from './TerrainGenerator';
import {
  CHUNK_WIDTH,
  CHUNK_HEIGHT,
  CHUNK_DEPTH,
  CHUNK_VOLUME,
  CHUNK_COLUMN_AREA,
  SECTION_HEIGHT,
  SECTIONS_PER_CHUNK,
  ALL_SECTIONS_MASK
} from './WorldConstants';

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
  aBlockColor?: Float32Array;
  aFoliage?: Float32Array;
  aWaterDepth?: Float32Array;
  aTileRect?: Float32Array;
  indices: Uint32Array;
}

export {
  SECTION_HEIGHT,
  SECTIONS_PER_CHUNK,
  ALL_SECTIONS_MASK,
  CHUNK_WIDTH,
  CHUNK_HEIGHT,
  CHUNK_DEPTH,
  CHUNK_VOLUME,
  CHUNK_COLUMN_AREA
} from './WorldConstants';

export interface ChunkMeshResult {
  solid: MeshGeometryBuffers | null;
  cutout: MeshGeometryBuffers | null;
  water: MeshGeometryBuffers | null;
  torchPositions: number[]; // flat [x, y, z, ...]
}

export interface SectionMeshEntry {
  sectionIndex: number; // 0..15
  solid: MeshGeometryBuffers | null;
  cutout: MeshGeometryBuffers | null;
  water: MeshGeometryBuffers | null;
  torchPositions: number[]; // flat [x, y, z, ...] inside this section
}

export interface ChunkSectionsMeshResult {
  sectionMask: number;
  sections: SectionMeshEntry[];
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
  nxRgbLight?: Uint16Array;
  pxRgbLight?: Uint16Array;
  nzRgbLight?: Uint16Array;
  pzRgbLight?: Uint16Array;
  nxBiomes?: Uint8Array;
  pxBiomes?: Uint8Array;
  nzBiomes?: Uint8Array;
  pzBiomes?: Uint8Array;
  nxEdge?: Uint8Array;
  pxEdge?: Uint8Array;
  nzEdge?: Uint8Array;
  pzEdge?: Uint8Array;
  nxEdgeLight?: Uint8Array;
  pxEdgeLight?: Uint8Array;
  nzEdgeLight?: Uint8Array;
  pzEdgeLight?: Uint8Array;
  nxEdgeRgbLight?: Uint16Array;
  pxEdgeRgbLight?: Uint16Array;
  nzEdgeRgbLight?: Uint16Array;
  pzEdgeRgbLight?: Uint16Array;
  nxEdgeBiomes?: Uint8Array;
  pxEdgeBiomes?: Uint8Array;
  nzEdgeBiomes?: Uint8Array;
  pzEdgeBiomes?: Uint8Array;
}

export interface ChunkMesherOptions {
  smoothLighting?: boolean;
  seaLevel?: number;
  rgbLight?: Uint16Array;
}

const W = CHUNK_WIDTH;  // 16
const H = CHUNK_HEIGHT; // 256
const D = CHUNK_DEPTH;  // 16
const CHUNK_VOL = CHUNK_VOLUME;
const X_EDGE_LEN = H * D; // 4096 ([z * H + y])
const Z_EDGE_LEN = W * H; // 4096 ([x * H + y])
const BIOME_LEN = CHUNK_COLUMN_AREA;  // 256

function extractXEdge(src: Uint8Array, colX: number): Uint8Array {
  const edge = new Uint8Array(X_EDGE_LEN);
  for (let y = 0; y < H; y++) {
    const yBase = y * D * W + colX;
    for (let z = 0; z < D; z++) {
      edge[z * H + y] = src[yBase + z * W];
    }
  }
  return edge;
}

function extractZEdge(src: Uint8Array, rowZ: number): Uint8Array {
  const edge = new Uint8Array(Z_EDGE_LEN);
  for (let y = 0; y < H; y++) {
    const rowBase = (y * D + rowZ) * W;
    for (let x = 0; x < W; x++) {
      edge[x * H + y] = src[rowBase + x];
    }
  }
  return edge;
}

function extractXEdge16(src: Uint16Array, colX: number): Uint16Array {
  const edge = new Uint16Array(X_EDGE_LEN);
  for (let y = 0; y < H; y++) {
    const yBase = y * D * W + colX;
    for (let z = 0; z < D; z++) {
      edge[z * H + y] = src[yBase + z * W];
    }
  }
  return edge;
}

function extractZEdge16(src: Uint16Array, rowZ: number): Uint16Array {
  const edge = new Uint16Array(Z_EDGE_LEN);
  for (let y = 0; y < H; y++) {
    const rowBase = (y * D + rowZ) * W;
    for (let x = 0; x < W; x++) {
      edge[x * H + y] = src[rowBase + x];
    }
  }
  return edge;
}

function extractBiomeXEdge(src: Uint8Array, colX: number): Uint8Array {
  const edge = new Uint8Array(D);
  for (let z = 0; z < D; z++) {
    edge[z] = src[z * W + colX];
  }
  return edge;
}

function extractBiomeZEdge(src: Uint8Array, rowZ: number): Uint8Array {
  const edge = new Uint8Array(W);
  const rowBase = rowZ * W;
  for (let x = 0; x < W; x++) {
    edge[x] = src[rowBase + x];
  }
  return edge;
}

/**
 * Extract compact 1-block boundary slabs (2KB per face, 16B per biome edge) from full neighbor chunk arrays
 * so worker postMessage payloads shrink 16x without importing Chunk.
 */
export function extractNeighborBoundarySlabs(neighborsFull: NeighborMeshData): NeighborMeshData {
  const out: NeighborMeshData = {};

  if (neighborsFull.nx && neighborsFull.nx.length >= CHUNK_VOL) {
    out.nxEdge = extractXEdge(neighborsFull.nx, W - 1);
  } else if (neighborsFull.nxEdge && neighborsFull.nxEdge.length >= X_EDGE_LEN) {
    out.nxEdge = neighborsFull.nxEdge.slice(0, X_EDGE_LEN);
  }

  if (neighborsFull.px && neighborsFull.px.length >= CHUNK_VOL) {
    out.pxEdge = extractXEdge(neighborsFull.px, 0);
  } else if (neighborsFull.pxEdge && neighborsFull.pxEdge.length >= X_EDGE_LEN) {
    out.pxEdge = neighborsFull.pxEdge.slice(0, X_EDGE_LEN);
  }

  if (neighborsFull.nz && neighborsFull.nz.length >= CHUNK_VOL) {
    out.nzEdge = extractZEdge(neighborsFull.nz, D - 1);
  } else if (neighborsFull.nzEdge && neighborsFull.nzEdge.length >= Z_EDGE_LEN) {
    out.nzEdge = neighborsFull.nzEdge.slice(0, Z_EDGE_LEN);
  }

  if (neighborsFull.pz && neighborsFull.pz.length >= CHUNK_VOL) {
    out.pzEdge = extractZEdge(neighborsFull.pz, 0);
  } else if (neighborsFull.pzEdge && neighborsFull.pzEdge.length >= Z_EDGE_LEN) {
    out.pzEdge = neighborsFull.pzEdge.slice(0, Z_EDGE_LEN);
  }

  if (neighborsFull.nxLight && neighborsFull.nxLight.length >= CHUNK_VOL) {
    out.nxEdgeLight = extractXEdge(neighborsFull.nxLight, W - 1);
  } else if (neighborsFull.nxEdgeLight && neighborsFull.nxEdgeLight.length >= X_EDGE_LEN) {
    out.nxEdgeLight = neighborsFull.nxEdgeLight.slice(0, X_EDGE_LEN);
  }

  if (neighborsFull.pxLight && neighborsFull.pxLight.length >= CHUNK_VOL) {
    out.pxEdgeLight = extractXEdge(neighborsFull.pxLight, 0);
  } else if (neighborsFull.pxEdgeLight && neighborsFull.pxEdgeLight.length >= X_EDGE_LEN) {
    out.pxEdgeLight = neighborsFull.pxEdgeLight.slice(0, X_EDGE_LEN);
  }

  if (neighborsFull.nzLight && neighborsFull.nzLight.length >= CHUNK_VOL) {
    out.nzEdgeLight = extractZEdge(neighborsFull.nzLight, D - 1);
  } else if (neighborsFull.nzEdgeLight && neighborsFull.nzEdgeLight.length >= Z_EDGE_LEN) {
    out.nzEdgeLight = neighborsFull.nzEdgeLight.slice(0, Z_EDGE_LEN);
  }

  if (neighborsFull.pzLight && neighborsFull.pzLight.length >= CHUNK_VOL) {
    out.pzEdgeLight = extractZEdge(neighborsFull.pzLight, 0);
  } else if (neighborsFull.pzEdgeLight && neighborsFull.pzEdgeLight.length >= Z_EDGE_LEN) {
    out.pzEdgeLight = neighborsFull.pzEdgeLight.slice(0, Z_EDGE_LEN);
  }

  if (neighborsFull.nxRgbLight && neighborsFull.nxRgbLight.length >= CHUNK_VOL) {
    out.nxEdgeRgbLight = extractXEdge16(neighborsFull.nxRgbLight, W - 1);
  } else if (neighborsFull.nxEdgeRgbLight && neighborsFull.nxEdgeRgbLight.length >= X_EDGE_LEN) {
    out.nxEdgeRgbLight = neighborsFull.nxEdgeRgbLight.slice(0, X_EDGE_LEN);
  }

  if (neighborsFull.pxRgbLight && neighborsFull.pxRgbLight.length >= CHUNK_VOL) {
    out.pxEdgeRgbLight = extractXEdge16(neighborsFull.pxRgbLight, 0);
  } else if (neighborsFull.pxEdgeRgbLight && neighborsFull.pxEdgeRgbLight.length >= X_EDGE_LEN) {
    out.pxEdgeRgbLight = neighborsFull.pxEdgeRgbLight.slice(0, X_EDGE_LEN);
  }

  if (neighborsFull.nzRgbLight && neighborsFull.nzRgbLight.length >= CHUNK_VOL) {
    out.nzEdgeRgbLight = extractZEdge16(neighborsFull.nzRgbLight, D - 1);
  } else if (neighborsFull.nzEdgeRgbLight && neighborsFull.nzEdgeRgbLight.length >= Z_EDGE_LEN) {
    out.nzEdgeRgbLight = neighborsFull.nzEdgeRgbLight.slice(0, Z_EDGE_LEN);
  }

  if (neighborsFull.pzRgbLight && neighborsFull.pzRgbLight.length >= CHUNK_VOL) {
    out.pzEdgeRgbLight = extractZEdge16(neighborsFull.pzRgbLight, 0);
  } else if (neighborsFull.pzEdgeRgbLight && neighborsFull.pzEdgeRgbLight.length >= Z_EDGE_LEN) {
    out.pzEdgeRgbLight = neighborsFull.pzEdgeRgbLight.slice(0, Z_EDGE_LEN);
  }

  if (neighborsFull.nxBiomes && neighborsFull.nxBiomes.length >= BIOME_LEN) {
    out.nxEdgeBiomes = extractBiomeXEdge(neighborsFull.nxBiomes, W - 1);
  } else if (neighborsFull.nxEdgeBiomes && neighborsFull.nxEdgeBiomes.length >= D) {
    out.nxEdgeBiomes = neighborsFull.nxEdgeBiomes.slice(0, D);
  }

  if (neighborsFull.pxBiomes && neighborsFull.pxBiomes.length >= BIOME_LEN) {
    out.pxEdgeBiomes = extractBiomeXEdge(neighborsFull.pxBiomes, 0);
  } else if (neighborsFull.pxEdgeBiomes && neighborsFull.pxEdgeBiomes.length >= D) {
    out.pxEdgeBiomes = neighborsFull.pxEdgeBiomes.slice(0, D);
  }

  if (neighborsFull.nzBiomes && neighborsFull.nzBiomes.length >= BIOME_LEN) {
    out.nzEdgeBiomes = extractBiomeZEdge(neighborsFull.nzBiomes, D - 1);
  } else if (neighborsFull.nzEdgeBiomes && neighborsFull.nzEdgeBiomes.length >= W) {
    out.nzEdgeBiomes = neighborsFull.nzEdgeBiomes.slice(0, W);
  }

  if (neighborsFull.pzBiomes && neighborsFull.pzBiomes.length >= BIOME_LEN) {
    out.pzEdgeBiomes = extractBiomeZEdge(neighborsFull.pzBiomes, 0);
  } else if (neighborsFull.pzEdgeBiomes && neighborsFull.pzEdgeBiomes.length >= W) {
    out.pzEdgeBiomes = neighborsFull.pzEdgeBiomes.slice(0, W);
  }

  return out;
}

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
const SLICE_SIZE = 16 * H;
const maskKey = new Int32Array(SLICE_SIZE);
const maskTex = new Int16Array(SLICE_SIZE);
const maskAO0 = new Uint8Array(SLICE_SIZE);
const maskAO1 = new Uint8Array(SLICE_SIZE);
const maskAO2 = new Uint8Array(SLICE_SIZE);
const maskAO3 = new Uint8Array(SLICE_SIZE);
const maskSky = new Uint8Array(SLICE_SIZE);
const maskBlk = new Uint8Array(SLICE_SIZE);
const maskRgb16 = new Uint16Array(SLICE_SIZE);
const maskColR = new Float32Array(SLICE_SIZE);
const maskColG = new Float32Array(SLICE_SIZE);
const maskColB = new Float32Array(SLICE_SIZE);
const maskFoliage = new Uint8Array(SLICE_SIZE);
const smoothTintR = new Float32Array(256);
const smoothTintG = new Float32Array(256);
const smoothTintB = new Float32Array(256);
const waterTopKey = new Int32Array(BIOME_LEN);
const waterTopDepth = new Float32Array(BIOME_LEN);
const waterTopY = new Float32Array(BIOME_LEN);
const waterTopRgb = new Uint16Array(BIOME_LEN);
const waterTopSky = new Uint8Array(BIOME_LEN);
const waterTopBlk = new Uint8Array(BIOME_LEN);
const waterBotKey = new Int32Array(BIOME_LEN);
const waterBotDepth = new Float32Array(BIOME_LEN);
const waterBotRgb = new Uint16Array(BIOME_LEN);
const waterBotSky = new Uint8Array(BIOME_LEN);
const waterBotBlk = new Uint8Array(BIOME_LEN);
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
    case BiomeType.JUNGLE:
      scratchTint[0] = 0.78; scratchTint[1] = 1.06; scratchTint[2] = 0.72;
      return;
    case BiomeType.SAVANNA:
      scratchTint[0] = 1.06; scratchTint[1] = 0.98; scratchTint[2] = 0.70;
      return;
    case BiomeType.SWAMP:
      scratchTint[0] = 0.72; scratchTint[1] = 0.86; scratchTint[2] = 0.70;
      return;
    case BiomeType.BEACH:
      scratchTint[0] = 0.98; scratchTint[1] = 1.01; scratchTint[2] = 0.86;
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
  const nxEdgeBiomes = neighbors?.nxEdgeBiomes && neighbors.nxEdgeBiomes.length >= D ? neighbors.nxEdgeBiomes : null;
  const pxEdgeBiomes = neighbors?.pxEdgeBiomes && neighbors.pxEdgeBiomes.length >= D ? neighbors.pxEdgeBiomes : null;
  const nzEdgeBiomes = neighbors?.nzEdgeBiomes && neighbors.nzEdgeBiomes.length >= W ? neighbors.nzEdgeBiomes : null;
  const pzEdgeBiomes = neighbors?.pzEdgeBiomes && neighbors.pzEdgeBiomes.length >= W ? neighbors.pzEdgeBiomes : null;

  const nxFullBiomes = !nxEdgeBiomes && neighbors?.nxBiomes && neighbors.nxBiomes.length >= BIOME_LEN ? neighbors.nxBiomes : null;
  const pxFullBiomes = !pxEdgeBiomes && neighbors?.pxBiomes && neighbors.pxBiomes.length >= BIOME_LEN ? neighbors.pxBiomes : null;
  const nzFullBiomes = !nzEdgeBiomes && neighbors?.nzBiomes && neighbors.nzBiomes.length >= BIOME_LEN ? neighbors.nzBiomes : null;
  const pzFullBiomes = !pzEdgeBiomes && neighbors?.pzBiomes && neighbors.pzBiomes.length >= BIOME_LEN ? neighbors.pzBiomes : null;

  const getBiomeAt = (lx: number, lz: number): number => {
    if (lx >= 0 && lx < W && lz >= 0 && lz < D) {
      return biomes[lz * W + lx] ?? 0;
    }
    if (lx < 0 && lz >= 0 && lz < D) {
      if (nxEdgeBiomes) return nxEdgeBiomes[lz] ?? 0;
      if (nxFullBiomes) return nxFullBiomes[lz * W + (W - 1)] ?? 0;
    }
    if (lx >= W && lz >= 0 && lz < D) {
      if (pxEdgeBiomes) return pxEdgeBiomes[lz] ?? 0;
      if (pxFullBiomes) return pxFullBiomes[lz * W] ?? 0;
    }
    if (lz < 0 && lx >= 0 && lx < W) {
      if (nzEdgeBiomes) return nzEdgeBiomes[lx] ?? 0;
      if (nzFullBiomes) return nzFullBiomes[(D - 1) * W + lx] ?? 0;
    }
    if (lz >= D && lx >= 0 && lx < W) {
      if (pzEdgeBiomes) return pzEdgeBiomes[lx] ?? 0;
      if (pzFullBiomes) return pzFullBiomes[lx] ?? 0;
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

let activeBlkR = 1.0;
let activeBlkG = 0.58;
let activeBlkB = 0.24;

function setActiveBlockRgb(rgb16: number, fallbackBlkNorm: number) {
  const r4 = (rgb16 >> 8) & 0xf;
  const g4 = (rgb16 >> 4) & 0xf;
  const b4 = rgb16 & 0xf;
  const maxC = r4 >= g4 ? (r4 >= b4 ? r4 : b4) : (g4 >= b4 ? g4 : b4);
  if (maxC > 0) {
    const invM = 1.0 / maxC;
    activeBlkR = r4 * invM;
    activeBlkG = g4 * invM;
    activeBlkB = b4 * invM;
  } else if (fallbackBlkNorm > 0.001) {
    activeBlkR = 1.0;
    activeBlkG = 0.58;
    activeBlkB = 0.24;
  } else {
    activeBlkR = 0.0;
    activeBlkG = 0.0;
    activeBlkB = 0.0;
  }
}

interface DynamicMeshBuilder {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  colors: Float32Array;
  aLight: Float32Array;
  aBlockColor: Float32Array;
  extra: Float32Array; // aFoliage for solid/cutout, aWaterDepth for water
  tileRects: Float32Array | null; // aTileRect for solid
  indices: Uint32Array;
  vertexCount: number;
  indexCount: number;
  vertexCapacity: number;
  indexCapacity: number;
}

function createBuilder(initialVerts: number = 256, withTileRects: boolean = false): DynamicMeshBuilder {
  const initialIndices = Math.ceil((initialVerts / 4) * 6);
  return {
    positions: new Float32Array(initialVerts * 3),
    normals: new Float32Array(initialVerts * 3),
    uvs: new Float32Array(initialVerts * 2),
    colors: new Float32Array(initialVerts * 3),
    aLight: new Float32Array(initialVerts * 2),
    aBlockColor: new Float32Array(initialVerts * 3),
    extra: new Float32Array(initialVerts),
    tileRects: withTileRects ? new Float32Array(initialVerts * 4) : null,
    indices: new Uint32Array(initialIndices),
    vertexCount: 0,
    indexCount: 0,
    vertexCapacity: initialVerts,
    indexCapacity: initialIndices
  };
}

function resetBuilder(b: DynamicMeshBuilder, defaultVerts: number) {
  b.vertexCount = 0;
  b.indexCount = 0;
  // Cap retained scratch capacity if an unusually dense chunk expanded past 65536 vertices
  if (b.vertexCapacity > 65536) {
    const fresh = createBuilder(defaultVerts, b.tileRects !== null);
    b.positions = fresh.positions;
    b.normals = fresh.normals;
    b.uvs = fresh.uvs;
    b.colors = fresh.colors;
    b.aLight = fresh.aLight;
    b.aBlockColor = fresh.aBlockColor;
    b.extra = fresh.extra;
    b.tileRects = fresh.tileRects;
    b.indices = fresh.indices;
    b.vertexCapacity = fresh.vertexCapacity;
    b.indexCapacity = fresh.indexCapacity;
  }
}

function ensureBuilderCapacity(b: DynamicMeshBuilder, addVerts: number, addIndices: number) {
  if (b.vertexCount + addVerts > b.vertexCapacity) {
    let newCap = b.vertexCapacity;
    while (b.vertexCount + addVerts > newCap) {
      newCap *= 2;
    }
    const v = b.vertexCount;

    const nextPos = new Float32Array(newCap * 3);
    nextPos.set(b.positions.subarray(0, v * 3));
    b.positions = nextPos;

    const nextNorm = new Float32Array(newCap * 3);
    nextNorm.set(b.normals.subarray(0, v * 3));
    b.normals = nextNorm;

    const nextUv = new Float32Array(newCap * 2);
    nextUv.set(b.uvs.subarray(0, v * 2));
    b.uvs = nextUv;

    const nextCol = new Float32Array(newCap * 3);
    nextCol.set(b.colors.subarray(0, v * 3));
    b.colors = nextCol;

    const nextLight = new Float32Array(newCap * 2);
    nextLight.set(b.aLight.subarray(0, v * 2));
    b.aLight = nextLight;

    const nextBlkCol = new Float32Array(newCap * 3);
    nextBlkCol.set(b.aBlockColor.subarray(0, v * 3));
    b.aBlockColor = nextBlkCol;

    const nextExtra = new Float32Array(newCap);
    nextExtra.set(b.extra.subarray(0, v));
    b.extra = nextExtra;

    if (b.tileRects) {
      const nextTileRects = new Float32Array(newCap * 4);
      nextTileRects.set(b.tileRects.subarray(0, v * 4));
      b.tileRects = nextTileRects;
    }

    b.vertexCapacity = newCap;
  }

  if (b.indexCount + addIndices > b.indexCapacity) {
    let newIdxCap = b.indexCapacity;
    while (b.indexCount + addIndices > newIdxCap) {
      newIdxCap *= 2;
    }
    const nextIdx = new Uint32Array(newIdxCap);
    nextIdx.set(b.indices.subarray(0, b.indexCount));
    b.indices = nextIdx;
    b.indexCapacity = newIdxCap;
  }
}

const solidBuilder = createBuilder(1024, true);
const cutoutBuilder = createBuilder(256, false);
const waterBuilder = createBuilder(256, false);

function finalizeBuilder(b: DynamicMeshBuilder, extraKey: 'aFoliage' | 'aWaterDepth'): MeshGeometryBuffers | null {
  if (b.vertexCount === 0) return null;
  const v = b.vertexCount;
  const out: MeshGeometryBuffers = {
    positions: b.positions.slice(0, v * 3),
    normals: b.normals.slice(0, v * 3),
    uvs: b.uvs.slice(0, v * 2),
    colors: b.colors.slice(0, v * 3),
    aLight: b.aLight.slice(0, v * 2),
    aBlockColor: b.aBlockColor.slice(0, v * 3),
    indices: b.indices.slice(0, b.indexCount)
  };
  if (extraKey === 'aFoliage') {
    out.aFoliage = b.extra.slice(0, v);
  } else {
    out.aWaterDepth = b.extra.slice(0, v);
  }
  if (b.tileRects) {
    out.aTileRect = b.tileRects.slice(0, v * 4);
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
  flipDiag: boolean = false,
  tu: number = 0, tv: number = 0, tw: number = 0, th: number = 0
) {
  ensureBuilderCapacity(b, 4, 6);
  const v = b.vertexCount;
  const pOff = v * 3;
  const uOff = v * 2;
  const iOff = b.indexCount;

  const pos = b.positions;
  pos[pOff + 0] = x0; pos[pOff + 1] = y0; pos[pOff + 2] = z0;
  pos[pOff + 3] = x1; pos[pOff + 4] = y1; pos[pOff + 5] = z1;
  pos[pOff + 6] = x2; pos[pOff + 7] = y2; pos[pOff + 8] = z2;
  pos[pOff + 9] = x3; pos[pOff + 10] = y3; pos[pOff + 11] = z3;

  const norm = b.normals;
  norm[pOff + 0] = nx; norm[pOff + 1] = ny; norm[pOff + 2] = nz;
  norm[pOff + 3] = nx; norm[pOff + 4] = ny; norm[pOff + 5] = nz;
  norm[pOff + 6] = nx; norm[pOff + 7] = ny; norm[pOff + 8] = nz;
  norm[pOff + 9] = nx; norm[pOff + 10] = ny; norm[pOff + 11] = nz;

  const uvs = b.uvs;
  uvs[uOff + 0] = u0; uvs[uOff + 1] = v0;
  uvs[uOff + 2] = u1; uvs[uOff + 3] = v0;
  uvs[uOff + 4] = u1; uvs[uOff + 5] = v1;
  uvs[uOff + 6] = u0; uvs[uOff + 7] = v1;

  const col = b.colors;
  col[pOff + 0] = r0; col[pOff + 1] = g0; col[pOff + 2] = b0;
  col[pOff + 3] = r1; col[pOff + 4] = g1; col[pOff + 5] = b1;
  col[pOff + 6] = r2; col[pOff + 7] = g2; col[pOff + 8] = b2;
  col[pOff + 9] = r3; col[pOff + 10] = g3; col[pOff + 11] = b3;

  const lt = b.aLight;
  lt[uOff + 0] = sky0; lt[uOff + 1] = blk0;
  lt[uOff + 2] = sky1; lt[uOff + 3] = blk1;
  lt[uOff + 4] = sky2; lt[uOff + 5] = blk2;
  lt[uOff + 6] = sky3; lt[uOff + 7] = blk3;

  const bc = b.aBlockColor;
  bc[pOff + 0] = activeBlkR; bc[pOff + 1] = activeBlkG; bc[pOff + 2] = activeBlkB;
  bc[pOff + 3] = activeBlkR; bc[pOff + 4] = activeBlkG; bc[pOff + 5] = activeBlkB;
  bc[pOff + 6] = activeBlkR; bc[pOff + 7] = activeBlkG; bc[pOff + 8] = activeBlkB;
  bc[pOff + 9] = activeBlkR; bc[pOff + 10] = activeBlkG; bc[pOff + 11] = activeBlkB;

  const ex = b.extra;
  ex[v + 0] = ex0; ex[v + 1] = ex1; ex[v + 2] = ex2; ex[v + 3] = ex3;

  if (b.tileRects) {
    const tr = b.tileRects;
    const trOff = v * 4;
    tr[trOff + 0] = tu; tr[trOff + 1] = tv; tr[trOff + 2] = tw; tr[trOff + 3] = th;
    tr[trOff + 4] = tu; tr[trOff + 5] = tv; tr[trOff + 6] = tw; tr[trOff + 7] = th;
    tr[trOff + 8] = tu; tr[trOff + 9] = tv; tr[trOff + 10] = tw; tr[trOff + 11] = th;
    tr[trOff + 12] = tu; tr[trOff + 13] = tv; tr[trOff + 14] = tw; tr[trOff + 15] = th;
  }

  const idx = b.indices;
  if (flipDiag) {
    idx[iOff + 0] = v + 1; idx[iOff + 1] = v + 2; idx[iOff + 2] = v + 3;
    idx[iOff + 3] = v + 1; idx[iOff + 4] = v + 3; idx[iOff + 5] = v + 0;
  } else {
    idx[iOff + 0] = v + 0; idx[iOff + 1] = v + 1; idx[iOff + 2] = v + 2;
    idx[iOff + 3] = v + 0; idx[iOff + 4] = v + 2; idx[iOff + 5] = v + 3;
  }
  b.vertexCount = v + 4;
  b.indexCount = iOff + 6;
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
  ensureBuilderCapacity(b, 4, 6);
  const v = b.vertexCount;
  const pOff = v * 3;
  const uOff = v * 2;
  const iOff = b.indexCount;

  const pos = b.positions;
  pos[pOff + 0] = x0; pos[pOff + 1] = y0; pos[pOff + 2] = z0;
  pos[pOff + 3] = x1; pos[pOff + 4] = y1; pos[pOff + 5] = z1;
  pos[pOff + 6] = x2; pos[pOff + 7] = y2; pos[pOff + 8] = z2;
  pos[pOff + 9] = x3; pos[pOff + 10] = y3; pos[pOff + 11] = z3;

  const norm = b.normals;
  norm[pOff + 0] = nx; norm[pOff + 1] = ny; norm[pOff + 2] = nz;
  norm[pOff + 3] = nx; norm[pOff + 4] = ny; norm[pOff + 5] = nz;
  norm[pOff + 6] = nx; norm[pOff + 7] = ny; norm[pOff + 8] = nz;
  norm[pOff + 9] = nx; norm[pOff + 10] = ny; norm[pOff + 11] = nz;

  const uvs = b.uvs;
  uvs[uOff + 0] = u0; uvs[uOff + 1] = v0;
  uvs[uOff + 2] = u1; uvs[uOff + 3] = v0;
  uvs[uOff + 4] = u1; uvs[uOff + 5] = v1;
  uvs[uOff + 6] = u0; uvs[uOff + 7] = v1;

  const col = b.colors;
  col[pOff + 0] = r; col[pOff + 1] = g; col[pOff + 2] = bl;
  col[pOff + 3] = r; col[pOff + 4] = g; col[pOff + 5] = bl;
  col[pOff + 6] = r; col[pOff + 7] = g; col[pOff + 8] = bl;
  col[pOff + 9] = r; col[pOff + 10] = g; col[pOff + 11] = bl;

  const lt = b.aLight;
  lt[uOff + 0] = sky; lt[uOff + 1] = blk;
  lt[uOff + 2] = sky; lt[uOff + 3] = blk;
  lt[uOff + 4] = sky; lt[uOff + 5] = blk;
  lt[uOff + 6] = sky; lt[uOff + 7] = blk;

  const bc = b.aBlockColor;
  bc[pOff + 0] = activeBlkR; bc[pOff + 1] = activeBlkG; bc[pOff + 2] = activeBlkB;
  bc[pOff + 3] = activeBlkR; bc[pOff + 4] = activeBlkG; bc[pOff + 5] = activeBlkB;
  bc[pOff + 6] = activeBlkR; bc[pOff + 7] = activeBlkG; bc[pOff + 8] = activeBlkB;
  bc[pOff + 9] = activeBlkR; bc[pOff + 10] = activeBlkG; bc[pOff + 11] = activeBlkB;

  const extra = b.extra;
  extra[v + 0] = ex; extra[v + 1] = ex; extra[v + 2] = ex; extra[v + 3] = ex;

  if (b.tileRects) {
    const tr = b.tileRects;
    const trOff = v * 4;
    for (let k = 0; k < 16; k++) tr[trOff + k] = 0;
  }

  const idx = b.indices;
  idx[iOff + 0] = v + 0; idx[iOff + 1] = v + 1; idx[iOff + 2] = v + 2;
  idx[iOff + 3] = v + 0; idx[iOff + 4] = v + 2; idx[iOff + 5] = v + 3;

  b.vertexCount = v + 4;
  b.indexCount = iOff + 6;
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

/** Greedy-merge coplanar horizontal water top/bottom faces within a single Y slice. */
function flushWaterHorizontalSlice(
  b: DynamicMeshBuilder,
  worldX: number,
  worldZ: number,
  y: number,
  isTop: boolean,
  keys: Int32Array,
  depths: Float32Array,
  yLevels: Float32Array | null,
  rgbs: Uint16Array,
  skys: Uint8Array,
  blks: Uint8Array
) {
  const f = isTop ? 2 : 3;
  const face = MESHER_FACES[f];
  const fnx = face.norm[0];
  const fny = face.norm[1];
  const fnz = face.norm[2];
  const faceLight = face.light;
  const tOff = BLOCK_DEFS[Block.WATER]!.textures[f] * 4;
  const u0 = ATLAS_UV_TABLE[tOff];
  const v0 = ATLAS_UV_TABLE[tOff + 1];
  const u1 = ATLAS_UV_TABLE[tOff + 2];
  const v1 = ATLAS_UV_TABLE[tOff + 3];

  const canMerge = (a: number, c: number): boolean =>
    keys[a] === keys[c] &&
    skys[a] === skys[c] &&
    blks[a] === blks[c] &&
    rgbs[a] === rgbs[c] &&
    Math.abs(depths[a] - depths[c]) < 0.0005 &&
    (yLevels === null || Math.abs(yLevels[a] - yLevels[c]) < 0.0005);

  for (let v = 0; v < D; v++) {
    for (let u = 0; u < W; ) {
      const startIdx = v * W + u;
      if (keys[startIdx] === 0) {
        u++;
        continue;
      }

      let w = 1;
      while (u + w < W && keys[startIdx + w] !== 0 && canMerge(startIdx, startIdx + w)) {
        w++;
      }

      let h = 1;
      outer: while (v + h < D) {
        const rowBase = (v + h) * W + u;
        for (let k = 0; k < w; k++) {
          const cmpIdx = rowBase + k;
          if (keys[cmpIdx] === 0 || !canMerge(startIdx, cmpIdx)) {
            break outer;
          }
        }
        h++;
      }

      const x0 = worldX + u;
      const x1 = x0 + w;
      const z0 = worldZ + v;
      const z1 = z0 + h;
      const py = yLevels ? yLevels[startIdx] : y;
      const lSky = skys[startIdx] / 15;
      const lBlk = blks[startIdx] / 15;
      setActiveBlockRgb(rgbs[startIdx], lBlk);

      if (isTop) {
        pushQuadUniform(
          b,
          x0, py, z1, x1, py, z1, x1, py, z0, x0, py, z0,
          fnx, fny, fnz,
          u0, v0, u1, v1,
          faceLight, faceLight, faceLight,
          lSky, lBlk,
          depths[startIdx]
        );
      } else {
        pushQuadUniform(
          b,
          x0, py, z0, x1, py, z0, x1, py, z1, x0, py, z1,
          fnx, fny, fnz,
          u0, v0, u1, v1,
          faceLight, faceLight, faceLight,
          lSky, lBlk,
          depths[startIdx]
        );
      }

      for (let dv = 0; dv < h; dv++) {
        const rowBase = (v + dv) * W + u;
        for (let du = 0; du < w; du++) {
          keys[rowBase + du] = 0;
        }
      }

      u += w;
    }
  }
}

function meshChunkCore(
  chunkX: number,
  chunkZ: number,
  data: Uint8Array,
  light: Uint8Array,
  biomes: Uint8Array,
  neighbors: NeighborMeshData | undefined,
  options: ChunkMesherOptions | undefined,
  sectionMask: number,
  fullColumn: boolean
): { full: ChunkMeshResult; sections: SectionMeshEntry[] } {
  const smoothLighting = options?.smoothLighting ?? true;
  const seaLevel = options?.seaLevel ?? TerrainGenerator.SEA_LEVEL;
  const worldX = chunkX * W;
  const worldZ = chunkZ * D;

  const solid = solidBuilder;
  const cutout = cutoutBuilder;
  const water = waterBuilder;

  precomputeSmoothBiomeTints(biomes, neighbors);

  const getChunkIdx = (x: number, y: number, z: number) => (y * D + z) * W + x;

  const nxEdge = neighbors?.nxEdge;
  const pxEdge = neighbors?.pxEdge;
  const nzEdge = neighbors?.nzEdge;
  const pzEdge = neighbors?.pzEdge;
  const nxEdgeLight = neighbors?.nxEdgeLight;
  const pxEdgeLight = neighbors?.pxEdgeLight;
  const nzEdgeLight = neighbors?.nzEdgeLight;
  const pzEdgeLight = neighbors?.pzEdgeLight;
  const rgbLight = options?.rgbLight;
  const nxEdgeRgbLight = neighbors?.nxEdgeRgbLight;
  const pxEdgeRgbLight = neighbors?.pxEdgeRgbLight;
  const nzEdgeRgbLight = neighbors?.nzEdgeRgbLight;
  const pzEdgeRgbLight = neighbors?.pzEdgeRgbLight;

  const getBlockLocalOrNeighbor = (lx: number, y: number, lz: number): Block => {
    if (y < 0 || y >= H) return Block.AIR;
    if (lx >= 0 && lx < W && lz >= 0 && lz < D) {
      return data[getChunkIdx(lx, y, lz)] as Block;
    }
    if (lx === -1 && lz >= 0 && lz < D) {
      if (nxEdge) return nxEdge[lz * H + y] as Block;
      if (neighbors?.nx) return neighbors.nx[getChunkIdx(15, y, lz)] as Block;
    }
    if (lx === W && lz >= 0 && lz < D) {
      if (pxEdge) return pxEdge[lz * H + y] as Block;
      if (neighbors?.px) return neighbors.px[getChunkIdx(0, y, lz)] as Block;
    }
    if (lz === -1 && lx >= 0 && lx < W) {
      if (nzEdge) return nzEdge[lx * H + y] as Block;
      if (neighbors?.nz) return neighbors.nz[getChunkIdx(lx, y, 15)] as Block;
    }
    if (lz === D && lx >= 0 && lx < W) {
      if (pzEdge) return pzEdge[lx * H + y] as Block;
      if (neighbors?.pz) return neighbors.pz[getChunkIdx(lx, y, 0)] as Block;
    }
    return Block.AIR;
  };

  const isMissingNeighbor = (lx: number, lz: number): boolean => {
    if (lx === -1) return !nxEdge && !neighbors?.nx;
    if (lx === W) return !pxEdge && !neighbors?.px;
    if (lz === -1) return !nzEdge && !neighbors?.nz;
    if (lz === D) return !pzEdge && !neighbors?.pz;
    return false;
  };

  const getLightByteLocalOrNeighbor = (lx: number, y: number, lz: number): number => {
    if (y >= H) return 0xf0;
    if (y < 0) return 0x00;
    if (lx >= 0 && lx < W && lz >= 0 && lz < D) {
      return light[getChunkIdx(lx, y, lz)];
    }
    if (lx === -1 && lz >= 0 && lz < D) {
      if (nxEdgeLight) return nxEdgeLight[lz * H + y];
      if (neighbors?.nxLight) return neighbors.nxLight[getChunkIdx(15, y, lz)];
    }
    if (lx === W && lz >= 0 && lz < D) {
      if (pxEdgeLight) return pxEdgeLight[lz * H + y];
      if (neighbors?.pxLight) return neighbors.pxLight[getChunkIdx(0, y, lz)];
    }
    if (lz === -1 && lx >= 0 && lx < W) {
      if (nzEdgeLight) return nzEdgeLight[lx * H + y];
      if (neighbors?.nzLight) return neighbors.nzLight[getChunkIdx(lx, y, 15)];
    }
    if (lz === D && lx >= 0 && lx < W) {
      if (pzEdgeLight) return pzEdgeLight[lx * H + y];
      if (neighbors?.pzLight) return neighbors.pzLight[getChunkIdx(lx, y, 0)];
    }
    return 0xf0;
  };

  const getRgbLightLocalOrNeighbor = (lx: number, y: number, lz: number): number => {
    if (y < 0 || y >= H) return 0;
    if (lx >= 0 && lx < W && lz >= 0 && lz < D) {
      return rgbLight ? rgbLight[getChunkIdx(lx, y, lz)] : 0;
    }
    if (lx === -1 && lz >= 0 && lz < D) {
      if (nxEdgeRgbLight) return nxEdgeRgbLight[lz * H + y];
      if (neighbors?.nxRgbLight) return neighbors.nxRgbLight[getChunkIdx(15, y, lz)];
    }
    if (lx === W && lz >= 0 && lz < D) {
      if (pxEdgeRgbLight) return pxEdgeRgbLight[lz * H + y];
      if (neighbors?.pxRgbLight) return neighbors.pxRgbLight[getChunkIdx(0, y, lz)];
    }
    if (lz === -1 && lx >= 0 && lx < W) {
      if (nzEdgeRgbLight) return nzEdgeRgbLight[lx * H + y];
      if (neighbors?.nzRgbLight) return neighbors.nzRgbLight[getChunkIdx(lx, y, 15)];
    }
    if (lz === D && lx >= 0 && lx < W) {
      if (pzEdgeRgbLight) return pzEdgeRgbLight[lx * H + y];
      if (neighbors?.pzRgbLight) return neighbors.pzRgbLight[getChunkIdx(lx, y, 0)];
    }
    return 0;
  };

  // Compute exact depth of water column beneath (x, y, z) across sections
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

  const meshRange = (yMin: number, yMax: number): ChunkMeshResult => {
    const byteStart = yMin * D * W;
    const byteEnd = yMax * D * W;
    let hasNonAir = false;
    for (let i = byteStart; i < byteEnd; i++) {
      if (data[i] !== 0) {
        hasNonAir = true;
        break;
      }
    }
    if (!hasNonAir) {
      return { solid: null, cutout: null, water: null, torchPositions: [] };
    }

    resetBuilder(solid, fullColumn ? 1024 : 384);
    resetBuilder(cutout, fullColumn ? 256 : 128);
    resetBuilder(water, fullColumn ? 256 : 128);
    const torchPositions: number[] = [];

    // --- PASS 1: Non-cube & Cutout & Translucent geometry ---
    for (let y = yMin; y < yMax; y++) {
      let hasWaterTop = false;
      let hasWaterBot = false;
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
        setActiveBlockRgb(getRgbLightLocalOrNeighbor(x, y, z), blkNorm);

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

        // 1F2. Slabs (half-height blocks with aspect-preserving side UVs)
        if (shape === 'slab') {
          const topIdx = def.textures[2];
          const botIdx = def.textures[3];
          const setSlabUVs = () => {
            for (let f = 0; f < 6; f++) {
              const tOff = def.textures[f] * 4;
              const u0 = ATLAS_UV_TABLE[tOff];
              const v0 = ATLAS_UV_TABLE[tOff + 1];
              const u1 = ATLAS_UV_TABLE[tOff + 2];
              const v1 = ATLAS_UV_TABLE[tOff + 3];
              if (f === 2 || f === 3) {
                setBoxFaceUV(f, u0, v0, u1, v1);
              } else {
                setBoxFaceUV(f, u0, v0, u1, v0 + (v1 - v0) * 0.5);
              }
            }
          };
          void topIdx;
          void botIdx;
          setSlabUVs();
          pushBox(solid, wx, y, wz, wx + 1, y + 0.5, wz + 1, 0.96, 0.96, 0.96, skyNorm, blkNorm, 0);
          continue;
        }

        // 1F3. Stairs (lower half slab + auto-oriented upper riser step)
        if (shape === 'stair') {
          for (let f = 0; f < 6; f++) {
            const tOff = def.textures[f] * 4;
            const u0 = ATLAS_UV_TABLE[tOff];
            const v0 = ATLAS_UV_TABLE[tOff + 1];
            const u1 = ATLAS_UV_TABLE[tOff + 2];
            const v1 = ATLAS_UV_TABLE[tOff + 3];
            if (f === 2 || f === 3) {
              setBoxFaceUV(f, u0, v0, u1, v1);
            } else {
              setBoxFaceUV(f, u0, v0, u1, v0 + (v1 - v0) * 0.5);
            }
          }
          pushBox(solid, wx, y, wz, wx + 1, y + 0.5, wz + 1, 0.96, 0.96, 0.96, skyNorm, blkNorm, 0);

          const highSide = resolveStairHighSide(
            getBlockLocalOrNeighbor(x + 1, y, z),
            getBlockLocalOrNeighbor(x - 1, y, z),
            getBlockLocalOrNeighbor(x, y, z + 1),
            getBlockLocalOrNeighbor(x, y, z - 1)
          );
          for (let f = 0; f < 6; f++) {
            const tOff = def.textures[f] * 4;
            const u0 = ATLAS_UV_TABLE[tOff];
            const v0 = ATLAS_UV_TABLE[tOff + 1];
            const u1 = ATLAS_UV_TABLE[tOff + 2];
            const v1 = ATLAS_UV_TABLE[tOff + 3];
            if (f === 2 || f === 3) {
              setBoxFaceUV(f, u0, v0, u0 + (u1 - u0) * 0.5, v1);
            } else {
              setBoxFaceUV(f, u0, v0 + (v1 - v0) * 0.5, u1, v1);
            }
          }
          if (highSide === 0) {
            pushBox(solid, wx + 0.5, y + 0.5, wz, wx + 1.0, y + 1.0, wz + 1.0, 0.96, 0.96, 0.96, skyNorm, blkNorm, 0);
          } else if (highSide === 1) {
            pushBox(solid, wx, y + 0.5, wz, wx + 0.5, y + 1.0, wz + 1.0, 0.96, 0.96, 0.96, skyNorm, blkNorm, 0);
          } else if (highSide === 2) {
            pushBox(solid, wx, y + 0.5, wz + 0.5, wx + 1.0, y + 1.0, wz + 1.0, 0.96, 0.96, 0.96, skyNorm, blkNorm, 0);
          } else {
            pushBox(solid, wx, y + 0.5, wz, wx + 1.0, y + 1.0, wz + 0.5, 0.96, 0.96, 0.96, skyNorm, blkNorm, 0);
          }
          continue;
        }

        // 1F4. Hinged Wooden Doors (cutout window panes + 90-degree swung open state)
        if (shape === 'door') {
          const alignedX = resolveDoorAlignedX(
            getBlockLocalOrNeighbor(x + 1, y, z),
            getBlockLocalOrNeighbor(x - 1, y, z),
            getBlockLocalOrNeighbor(x, y, z + 1),
            getBlockLocalOrNeighbor(x, y, z - 1)
          );
          const isOpen = block === Block.OAK_DOOR_OPEN;
          const doorOff = TextureIndex.OAK_DOOR * 4;
          const trimOff = TextureIndex.OAK_PLANKS * 4;
          for (let f = 0; f < 6; f++) {
            const isTrimFace = alignedX
              ? (isOpen ? (f === 2 || f === 3 || f === 4 || f === 5) : (f === 2 || f === 3 || f === 0 || f === 1))
              : (isOpen ? (f === 2 || f === 3 || f === 0 || f === 1) : (f === 2 || f === 3 || f === 4 || f === 5));
            const off = isTrimFace ? trimOff : doorOff;
            setBoxFaceUV(f, ATLAS_UV_TABLE[off], ATLAS_UV_TABLE[off + 1], ATLAS_UV_TABLE[off + 2], ATLAS_UV_TABLE[off + 3]);
          }
          if (alignedX) {
            if (isOpen) {
              pushBox(cutout, wx, y, wz + 0.41, wx + 0.18, y + 1.0, wz + 1.0, 0.95, 0.95, 0.95, skyNorm, blkNorm, 0);
            } else {
              pushBox(cutout, wx, y, wz + 0.41, wx + 1.0, y + 1.0, wz + 0.59, 0.95, 0.95, 0.95, skyNorm, blkNorm, 0);
            }
          } else {
            if (isOpen) {
              pushBox(cutout, wx + 0.41, y, wz, wx + 1.0, y + 1.0, wz + 0.18, 0.95, 0.95, 0.95, skyNorm, blkNorm, 0);
            } else {
              pushBox(cutout, wx + 0.41, y, wz, wx + 0.59, y + 1.0, wz + 1.0, 0.95, 0.95, 0.95, skyNorm, blkNorm, 0);
            }
          }
          continue;
        }

        // 1G. Translucent blocks (Water, Ice, Glass, Portal) & Lava (liquid in solid/emissive buffer)
        if (isTranslucentBlock(block) || block === Block.LAVA) {
          const isWater = block === Block.WATER;
          const isLava = block === Block.LAVA;
          const target = isLava ? solid : water;
          let wDepth = 0.0;
          if (isWater) {
            const rawDepth = getWaterDepth(x, y, z);
            if (rawDepth === 1) {
              const bpx = getBlockLocalOrNeighbor(x + 1, y, z);
              const bnx = getBlockLocalOrNeighbor(x - 1, y, z);
              const bpz = getBlockLocalOrNeighbor(x, y, z + 1);
              const bnz = getBlockLocalOrNeighbor(x, y, z - 1);
              const touchesSolidShore =
                (bpx !== Block.AIR && bpx !== Block.WATER && BLOCK_DEFS[bpx]?.solid) ||
                (bnx !== Block.AIR && bnx !== Block.WATER && BLOCK_DEFS[bnx]?.solid) ||
                (bpz !== Block.AIR && bpz !== Block.WATER && BLOCK_DEFS[bpz]?.solid) ||
                (bnz !== Block.AIR && bnz !== Block.WATER && BLOCK_DEFS[bnz]?.solid);
              wDepth = touchesSolidShore ? 0.05 : 0.12;
            } else {
              wDepth = Math.min(1.0, rawDepth / 10.0);
            }
          }
          const dropAbove = (isWater || isLava) && getBlockLocalOrNeighbor(x, y + 1, z) !== block;
          const dropAmount = isWater ? -0.12 : isLava ? -0.10 : 0;
          const extraVal = isWater ? (y < seaLevel - 2 ? Math.max(wDepth, 0.35) : wDepth) : 0.0;
          const cSky = (lByte >> 4) & 0xf;
          const cBlk = lByte & 0xf;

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
              if (f !== 2 && f !== 3 && y <= seaLevel && isMissingNeighbor(nx, nz)) continue;
            } else if (isLava) {
              if (neighbor === Block.LAVA) continue;
              if (!nDef.transparent && neighbor !== Block.AIR) continue;
            } else {
              if (neighbor === block) continue;
              if (!nDef.transparent && neighbor !== Block.AIR) continue;
            }

            const nlByte = getLightByteLocalOrNeighbor(nx, ny, nz);
            const nSkyByte = (nlByte >> 4) & 0xf;
            const nBlkByte = nlByte & 0xf;
            const maxSkyByte = cSky >= nSkyByte ? cSky : nSkyByte;
            const maxBlkByte = cBlk >= nBlkByte ? cBlk : nBlkByte;
            const lSky = maxSkyByte / 15;
            const lBlk = (isLava || block === Block.PORTAL) ? 1.0 : maxBlkByte / 15;
            const faceRgb = isLava
              ? 0xf62
              : block === Block.PORTAL
                ? 0xa4b
                : (getRgbLightLocalOrNeighbor(nx, ny, nz) || getRgbLightLocalOrNeighbor(x, y, z));

            // Coplanar greedy merge for horizontal water top/bottom faces preserving exact wDepth, yTop, light, and rgbLight
            if (isWater && (f === 2 || f === 3)) {
              const wDepthQ = Math.round(extraVal * 1000);
              if (f === 2) {
                if (!hasWaterTop) {
                  waterTopKey.fill(0);
                  hasWaterTop = true;
                }
                const yTop = y + 1 + (dropAbove ? dropAmount : 0);
                const yOffQ = dropAbove ? 88 : 100;
                const key =
                  1 |
                  ((maxSkyByte & 0xf) << 1) |
                  ((maxBlkByte & 0xf) << 5) |
                  ((wDepthQ & 0x3ff) << 9) |
                  ((yOffQ & 0x7f) << 19) |
                  ((faceRgb & 0x3f) << 26);
                waterTopKey[colIdx] = key || 1;
                waterTopDepth[colIdx] = extraVal;
                waterTopY[colIdx] = yTop;
                waterTopRgb[colIdx] = faceRgb;
                waterTopSky[colIdx] = maxSkyByte;
                waterTopBlk[colIdx] = maxBlkByte;
              } else {
                if (!hasWaterBot) {
                  waterBotKey.fill(0);
                  hasWaterBot = true;
                }
                const key =
                  1 |
                  ((maxSkyByte & 0xf) << 1) |
                  ((maxBlkByte & 0xf) << 5) |
                  ((wDepthQ & 0x3ff) << 9) |
                  ((faceRgb & 0x3f) << 26);
                waterBotKey[colIdx] = key || 1;
                waterBotDepth[colIdx] = extraVal;
                waterBotRgb[colIdx] = faceRgb;
                waterBotSky[colIdx] = maxSkyByte;
                waterBotBlk[colIdx] = maxBlkByte;
              }
              continue;
            }

            const tOff = def.textures[f] * 4;
            const u0 = ATLAS_UV_TABLE[tOff];
            const v0 = ATLAS_UV_TABLE[tOff + 1];
            const u1 = ATLAS_UV_TABLE[tOff + 2];
            const v1 = ATLAS_UV_TABLE[tOff + 3];

            setActiveBlockRgb(faceRgb, lBlk);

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
            setActiveBlockRgb(getRgbLightLocalOrNeighbor(nx, ny, nz), lBlk);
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
    if (hasWaterTop) {
      flushWaterHorizontalSlice(
        water, worldX, worldZ, y, true,
        waterTopKey, waterTopDepth, waterTopY, waterTopRgb, waterTopSky, waterTopBlk
      );
    }
    if (hasWaterBot) {
      flushWaterHorizontalSlice(
        water, worldX, worldZ, y, false,
        waterBotKey, waterBotDepth, null, waterBotRgb, waterBotSky, waterBotBlk
      );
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
    sky: number, blk: number, rgb16: number,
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
    setActiveBlockRgb(rgb16, blkNorm);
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
    } else {
      // Tile-local coordinates [0..wTiles] x [0..hTiles] paired with atlas tile rect
      const uSpan = u1 - u0;
      const vSpan = v1 - v0;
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
        flipDiag,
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
      const dStart = isY ? yMin : 0;
      const dEnd = isY ? yMax : W;
      const uLen = W;
      const vLen = isY ? D : (yMax - yMin);
      const yBase = isY ? 0 : yMin;

      for (let d = dStart; d < dEnd; d++) {
        let hasAnyFace = false;
        for (let v = 0; v < vLen; v++) {
          const rowOff = v * uLen;
          for (let u = 0; u < uLen; u++) {
            const x = isX ? d : u;
            const y = isY ? d : (yBase + v);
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
            const nlRgb = getRgbLightLocalOrNeighbor(nx, ny, nz);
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
            maskRgb16[mIdx] = nlRgb;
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
          maskRgb16[a] === maskRgb16[b] &&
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
            const rgb16 = maskRgb16[startIdx];
            const tintR = maskColR[startIdx];
            const tintG = maskColG[startIdx];
            const tintB = maskColB[startIdx];

            if (f === 0) {
              const px = worldX + d + 1;
              const vy0 = yBase + v;
              const vy1 = vy0 + h;
              const z0 = worldZ + u;
              const z1 = z0 + w;
              emitGreedySolidQuad(
                px, vy0, z1, px, vy0, z0, px, vy1, z0, px, vy1, z1,
                fnx, fny, fnz, texIndex, w, h, ao0, ao1, ao2, ao3, sky, blk, rgb16, tintR, tintG, tintB, face.light
              );
            } else if (f === 1) {
              const px = worldX + d;
              const vy0 = yBase + v;
              const vy1 = vy0 + h;
              const z0 = worldZ + u;
              const z1 = z0 + w;
              emitGreedySolidQuad(
                px, vy0, z0, px, vy0, z1, px, vy1, z1, px, vy1, z0,
                fnx, fny, fnz, texIndex, w, h, ao0, ao1, ao2, ao3, sky, blk, rgb16, tintR, tintG, tintB, face.light
              );
            } else if (f === 2) {
              const py = d + 1;
              const x0 = worldX + u;
              const x1 = x0 + w;
              const z0 = worldZ + v;
              const z1 = z0 + h;
              emitGreedySolidQuad(
                x0, py, z1, x1, py, z1, x1, py, z0, x0, py, z0,
                fnx, fny, fnz, texIndex, w, h, ao0, ao1, ao2, ao3, sky, blk, rgb16, tintR, tintG, tintB, face.light
              );
            } else if (f === 3) {
              const py = d;
              const x0 = worldX + u;
              const x1 = x0 + w;
              const z0 = worldZ + v;
              const z1 = z0 + h;
              emitGreedySolidQuad(
                x0, py, z0, x1, py, z0, x1, py, z1, x0, py, z1,
                fnx, fny, fnz, texIndex, w, h, ao0, ao1, ao2, ao3, sky, blk, rgb16, tintR, tintG, tintB, face.light
              );
            } else if (f === 4) {
              const pz = worldZ + d + 1;
              const vy0 = yBase + v;
              const vy1 = vy0 + h;
              const x0 = worldX + u;
              const x1 = x0 + w;
              emitGreedySolidQuad(
                x0, vy0, pz, x1, vy0, pz, x1, vy1, pz, x0, vy1, pz,
                fnx, fny, fnz, texIndex, w, h, ao0, ao1, ao2, ao3, sky, blk, rgb16, tintR, tintG, tintB, face.light
              );
            } else {
              const pz = worldZ + d;
              const vy0 = yBase + v;
              const vy1 = vy0 + h;
              const x0 = worldX + u;
              const x1 = x0 + w;
              emitGreedySolidQuad(
                x1, vy0, pz, x0, vy0, pz, x0, vy1, pz, x1, vy1, pz,
                fnx, fny, fnz, texIndex, w, h, ao0, ao1, ao2, ao3, sky, blk, rgb16, tintR, tintG, tintB, face.light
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

    return {
      solid: finalizeBuilder(solid, 'aFoliage'),
      cutout: finalizeBuilder(cutout, 'aFoliage'),
      water: finalizeBuilder(water, 'aWaterDepth'),
      torchPositions
    };
  };

  if (fullColumn) {
    return { full: meshRange(0, H), sections: [] };
  }

  const sections: SectionMeshEntry[] = [];
  for (let s = 0; s < SECTIONS_PER_CHUNK; s++) {
    if ((sectionMask & (1 << s)) === 0) continue;
    const yMin = s * SECTION_HEIGHT;
    const yMax = Math.min(H, yMin + SECTION_HEIGHT);
    const res = meshRange(yMin, yMax);
    sections.push({
      sectionIndex: s,
      solid: res.solid,
      cutout: res.cutout,
      water: res.water,
      torchPositions: res.torchPositions
    });
  }

  return {
    full: { solid: null, cutout: null, water: null, torchPositions: [] },
    sections
  };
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
  return meshChunkCore(chunkX, chunkZ, data, light, biomes, neighbors, options, ALL_SECTIONS_MASK, true).full;
}

export function meshChunkSections(
  chunkX: number,
  chunkZ: number,
  data: Uint8Array,
  light: Uint8Array,
  biomes: Uint8Array,
  neighbors?: NeighborMeshData,
  options?: ChunkMesherOptions,
  sectionMask: number = ALL_SECTIONS_MASK
): ChunkSectionsMeshResult {
  const masked = sectionMask & ALL_SECTIONS_MASK;
  const { sections } = meshChunkCore(chunkX, chunkZ, data, light, biomes, neighbors, options, masked, false);
  return { sectionMask: masked, sections };
}
