import { TerrainGenerator, BiomeType } from './TerrainGenerator';
import { hash2D } from './Noise';

export const LOD_TILE_CHUNKS = 4; // 4x4 chunks = 64x64 blocks per macro LOD tile
export const LOD_TILE_BLOCKS = LOD_TILE_CHUNKS * TerrainGenerator.CHUNK_WIDTH; // 64
export const LOD_GRID_DIVISIONS = 8; // 8x8 heightfield grid (64 quads / 128 tris per tile)
export const LOD_CELL_STEP = LOD_TILE_BLOCKS / LOD_GRID_DIVISIONS; // 8 blocks
export const LOD_SEAM_Y_DROP = 0.9;

export interface LodTileBuffers {
  tx: number;
  tz: number;
  positions: Float32Array;
  normals: Float32Array;
  colors: Float32Array;
  isWater: Float32Array;
  indices: Uint16Array;
}

function srgbByteToLinear(byteVal: number): number {
  const c = byteVal / 255;
  return c <= 0.04045 ? c * 0.0773993808 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function rgbLinear(hex: number): [number, number, number] {
  return [
    srgbByteToLinear((hex >> 16) & 0xff),
    srgbByteToLinear((hex >> 8) & 0xff),
    srgbByteToLinear(hex & 0xff)
  ];
}

const PALETTE = {
  snow: rgbLinear(0xeaf2fa),
  stone: rgbLinear(0x747b84),
  sand: rgbLinear(0xd9cf96),
  desert: rgbLinear(0xdcc786),
  badlands: rgbLinear(0xb85f38),
  cherry: rgbLinear(0x6da45d),
  forest: rgbLinear(0x457d36),
  taiga: rgbLinear(0x557b65),
  mountains: rgbLinear(0x647858),
  plains: rgbLinear(0x5a9742),
  jungle: rgbLinear(0x3a8c28),
  savanna: rgbLinear(0x889942),
  swamp: rgbLinear(0x4c6848),
  beach: rgbLinear(0xe2d89f),
  waterShallow: rgbLinear(0x2c83b8),
  waterDeep: rgbLinear(0x1b4e86)
} as const;

function sampleSurfacePoint(
  generator: TerrainGenerator,
  wx: number,
  wz: number
): { y: number; rawH: number; waterFlag: number; biome: BiomeType } {
  const rawH = generator.worldType === 'flat' ? 4 : generator.getHeight(wx, wz);
  const biome = generator.worldType === 'flat' ? BiomeType.PLAINS : generator.getBiome(wx, wz);
  if (generator.worldType !== 'flat' && rawH < TerrainGenerator.SEA_LEVEL) {
    return {
      y: TerrainGenerator.SEA_LEVEL - 0.45,
      rawH,
      waterFlag: 1.0,
      biome
    };
  }
  return {
    y: rawH - LOD_SEAM_Y_DROP,
    rawH,
    waterFlag: 0.0,
    biome
  };
}

/**
 * Generates a watertight 9x9 vertex (128 triangle) distant horizon LOD tile mesh
 * without Three.js runtime dependencies so Web Workers stay tiny (<90 KB).
 */
export function buildLodTileBuffers(
  tx: number,
  tz: number,
  generator: TerrainGenerator
): LodTileBuffers {
  const cols = LOD_GRID_DIVISIONS + 1; // 9
  const vertCount = cols * cols; // 81
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const colors = new Float32Array(vertCount * 3);
  const isWater = new Float32Array(vertCount);
  const indices = new Uint16Array(LOD_GRID_DIVISIONS * LOD_GRID_DIVISIONS * 6);

  const originX = tx * LOD_TILE_BLOCKS;
  const originZ = tz * LOD_TILE_BLOCKS;

  for (let gz = 0; gz < cols; gz++) {
    const wz = originZ + gz * LOD_CELL_STEP;
    for (let gx = 0; gx < cols; gx++) {
      const wx = originX + gx * LOD_CELL_STEP;
      const vi = gz * cols + gx;
      const p3 = vi * 3;

      const s = sampleSurfacePoint(generator, wx, wz);
      positions[p3 + 0] = wx;
      positions[p3 + 1] = s.y;
      positions[p3 + 2] = wz;
      isWater[vi] = s.waterFlag;

      let nx = 0;
      let ny = 1;
      let nz = 0;
      let cr = 0;
      let cg = 0;
      let cb = 0;

      if (s.waterFlag > 0.5) {
        const depthT = Math.min(1, Math.max(0, (TerrainGenerator.SEA_LEVEL - s.rawH) / 18));
        cr = PALETTE.waterShallow[0] + (PALETTE.waterDeep[0] - PALETTE.waterShallow[0]) * depthT;
        cg = PALETTE.waterShallow[1] + (PALETTE.waterDeep[1] - PALETTE.waterShallow[1]) * depthT;
        cb = PALETTE.waterShallow[2] + (PALETTE.waterDeep[2] - PALETTE.waterShallow[2]) * depthT;
      } else {
        const hL = sampleSurfacePoint(generator, wx - LOD_CELL_STEP, wz).y;
        const hR = sampleSurfacePoint(generator, wx + LOD_CELL_STEP, wz).y;
        const hD = sampleSurfacePoint(generator, wx, wz - LOD_CELL_STEP).y;
        const hU = sampleSurfacePoint(generator, wx, wz + LOD_CELL_STEP).y;

        const dx = hL - hR;
        const dy = LOD_CELL_STEP * 2;
        const dz = hD - hU;
        const invLen = 1 / Math.hypot(dx, dy, dz);
        nx = dx * invLen;
        ny = dy * invLen;
        nz = dz * invLen;

        const snowJitter = (hash2D(wx, wz, 709) - 0.5) * 4.5;
        let base: readonly [number, number, number] = PALETTE.plains;
        if (s.rawH >= 96 + snowJitter || (s.biome === BiomeType.SNOWY_TAIGA && s.rawH >= 52)) {
          base = PALETTE.snow;
        } else if (s.rawH >= 82 + snowJitter * 0.7 || ny < 0.72) {
          base = PALETTE.stone;
        } else if (s.rawH <= TerrainGenerator.SEA_LEVEL + 2 && generator.worldType !== 'flat' && s.biome !== BiomeType.BADLANDS && s.biome !== BiomeType.SWAMP) {
          base = PALETTE.sand;
        } else {
          switch (s.biome) {
            case BiomeType.DESERT:
              base = PALETTE.desert;
              break;
            case BiomeType.BADLANDS:
              base = PALETTE.badlands;
              break;
            case BiomeType.CHERRY_GROVE:
              base = PALETTE.cherry;
              break;
            case BiomeType.FOREST:
              base = PALETTE.forest;
              break;
            case BiomeType.SNOWY_TAIGA:
              base = PALETTE.taiga;
              break;
            case BiomeType.MOUNTAINS:
              base = PALETTE.mountains;
              break;
            case BiomeType.JUNGLE:
              base = PALETTE.jungle;
              break;
            case BiomeType.SAVANNA:
              base = PALETTE.savanna;
              break;
            case BiomeType.SWAMP:
              base = PALETTE.swamp;
              break;
            case BiomeType.BEACH:
              base = PALETTE.beach;
              break;
            default:
              base = PALETTE.plains;
              break;
          }
        }

        const microTone = 0.92 + hash2D(wx * 0.125, wz * 0.125) * 0.16;
        cr = base[0] * microTone;
        cg = base[1] * microTone;
        cb = base[2] * microTone;
      }

      normals[p3 + 0] = nx;
      normals[p3 + 1] = ny;
      normals[p3 + 2] = nz;

      colors[p3 + 0] = cr;
      colors[p3 + 1] = cg;
      colors[p3 + 2] = cb;
    }
  }

  let ii = 0;
  for (let gz = 0; gz < LOD_GRID_DIVISIONS; gz++) {
    for (let gx = 0; gx < LOD_GRID_DIVISIONS; gx++) {
      const a = gz * cols + gx;
      const b = a + 1;
      const c = a + cols;
      const d = c + 1;
      indices[ii++] = a;
      indices[ii++] = c;
      indices[ii++] = b;
      indices[ii++] = b;
      indices[ii++] = c;
      indices[ii++] = d;
    }
  }

  return { tx, tz, positions, normals, colors, isWater, indices };
}
