import { PerlinNoise, hash2D, hash3D } from './Noise';
import { Block } from './BlockTypes';

export enum BiomeType {
  PLAINS = 'Plains',
  FOREST = 'Forest',
  DESERT = 'Desert',
  MOUNTAINS = 'Mountains',
  OCEAN = 'Ocean',
  CHERRY_GROVE = 'Cherry Grove',
  SNOWY_TAIGA = 'Snowy Taiga',
  BADLANDS = 'Badlands',
  JUNGLE = 'Jungle',
  SAVANNA = 'Savanna',
  SWAMP = 'Swamp',
  BEACH = 'Beach'
}

export const BIOME_INDEX_LIST: readonly BiomeType[] = [
  BiomeType.PLAINS,       // 0
  BiomeType.FOREST,       // 1
  BiomeType.DESERT,       // 2
  BiomeType.MOUNTAINS,    // 3
  BiomeType.OCEAN,        // 4
  BiomeType.CHERRY_GROVE, // 5
  BiomeType.SNOWY_TAIGA,  // 6
  BiomeType.BADLANDS,     // 7
  BiomeType.JUNGLE,       // 8
  BiomeType.SAVANNA,      // 9
  BiomeType.SWAMP,        // 10
  BiomeType.BEACH         // 11
];

export function biomeToIndex(biome: BiomeType): number {
  switch (biome) {
    case BiomeType.PLAINS: return 0;
    case BiomeType.FOREST: return 1;
    case BiomeType.DESERT: return 2;
    case BiomeType.MOUNTAINS: return 3;
    case BiomeType.OCEAN: return 4;
    case BiomeType.CHERRY_GROVE: return 5;
    case BiomeType.SNOWY_TAIGA: return 6;
    case BiomeType.BADLANDS: return 7;
    case BiomeType.JUNGLE: return 8;
    case BiomeType.SAVANNA: return 9;
    case BiomeType.SWAMP: return 10;
    case BiomeType.BEACH: return 11;
    default: return 0;
  }
}

export function indexToBiome(idx: number): BiomeType {
  return BIOME_INDEX_LIST[idx] ?? BiomeType.PLAINS;
}

export class TerrainGenerator {
  public static readonly CHUNK_WIDTH = 16;
  public static readonly CHUNK_DEPTH = 16;
  public static readonly CHUNK_HEIGHT = 256;
  public static readonly SEA_LEVEL = 48;

  private heightNoise: PerlinNoise;
  private biomeNoise: PerlinNoise;
  private caveNoise: PerlinNoise;
  private caveNoise2: PerlinNoise;
  private detailNoise: PerlinNoise;
  private continentalNoise: PerlinNoise;
  private riverNoise: PerlinNoise;
  private ridgeNoise: PerlinNoise;
  private erosionNoise: PerlinNoise;

  public worldType: 'default' | 'flat' | 'amplified' = 'default';
  public dimension: 'overworld' | 'nether' | 'end' = 'overworld';
  public seed: number;

  constructor(seed: number = 2026, worldType: 'default' | 'flat' | 'amplified' = 'default') {
    this.seed = seed;
    this.worldType = worldType;
    this.heightNoise = new PerlinNoise(seed);
    this.biomeNoise = new PerlinNoise(seed + 101);
    this.caveNoise = new PerlinNoise(seed + 202);
    this.caveNoise2 = new PerlinNoise(seed + 606);
    this.detailNoise = new PerlinNoise(seed + 303);
    this.continentalNoise = new PerlinNoise(seed + 404);
    this.riverNoise = new PerlinNoise(seed + 505);
    this.ridgeNoise = new PerlinNoise(seed + 707);
    this.erosionNoise = new PerlinNoise(seed + 808);
  }

  private static getIndex(x: number, y: number, z: number): number {
    return (y * TerrainGenerator.CHUNK_DEPTH + z) * TerrainGenerator.CHUNK_WIDTH + x;
  }

  // Continentalness determines land vs deep ocean (-1..1 roughly)
  public getContinentalness(worldX: number, worldZ: number): number {
    if (this.worldType === 'flat') return 0.25;

    let cont = this.continentalNoise.fbm2D(worldX * 0.0026, worldZ * 0.0026, 3, 0.5);

    // Scenic spawn vista framing around (0, 0):
    // Gentle lake/lagoon bay around (-28, -28) and lush peninsula/meadow around (0..24, 0..24)
    const distOrigin = Math.hypot(worldX, worldZ);
    if (distOrigin < 96) {
      const w = 1 - distOrigin / 96;
      const smoothW = w * w * (3 - 2 * w);
      // Keep origin spawn peninsula comfortably inland
      cont = cont * (1 - smoothW * 0.75) + 0.14 * (smoothW * 0.75);
    }
    const lakeDist = Math.hypot(worldX + 26, worldZ + 22);
    if (lakeDist < 26) {
      const lw = 1 - lakeDist / 26;
      const smoothLw = lw * lw * (3 - 2 * lw);
      cont -= smoothLw * 0.36; // Carves a crystal clear vista lake just off the spawn meadow
    }
    return cont;
  }

  public getErosion(worldX: number, worldZ: number): number {
    return this.erosionNoise.fbm2D(worldX * 0.0032, worldZ * 0.0032, 3, 0.5);
  }

  public getTemperature(worldX: number, worldZ: number): number {
    return this.biomeNoise.fbm2D(worldX * 0.0038 + 41.2, worldZ * 0.0038 - 17.6, 2, 0.5);
  }

  public getHumidity(worldX: number, worldZ: number): number {
    return this.biomeNoise.fbm2D((worldX + 512) * 0.0038, (worldZ + 512) * 0.0038, 2, 0.5);
  }

  private static smooth01(t: number): number {
    const c = t < 0 ? 0 : t > 1 ? 1 : t;
    return c * c * (3 - 2 * c);
  }

  private classifyBiomeFromParams(
    worldX: number,
    worldZ: number,
    cont: number,
    temp: number,
    humidity: number,
    erosion: number
  ): BiomeType {
    if (cont < -0.22) return BiomeType.OCEAN;

    const cherryVistaDistSq = (worldX - 38) * (worldX - 38) + (worldZ + 26) * (worldZ + 26);
    if (cherryVistaDistSq < 34 * 34) {
      return BiomeType.CHERRY_GROVE;
    }
    const spawnMeadowDistSq = (worldX - 8) * (worldX - 8) + (worldZ - 8) * (worldZ - 8);
    if (spawnMeadowDistSq < 26 * 26) {
      return BiomeType.PLAINS;
    }

    if (cont < -0.14) {
      return temp < -0.15 ? BiomeType.SNOWY_TAIGA : BiomeType.BEACH;
    }
    if ((cont > 0.16 && erosion < -0.14) || (temp < -0.22 && erosion < 0.04)) {
      return BiomeType.MOUNTAINS;
    }
    if (temp < -0.11) {
      return BiomeType.SNOWY_TAIGA;
    }
    if (temp > 0.24 && humidity < -0.12) {
      return BiomeType.BADLANDS;
    }
    if (temp > 0.12 && humidity > 0.14) {
      return BiomeType.JUNGLE;
    }
    if (temp > 0.14 && humidity < 0.02) {
      return BiomeType.DESERT;
    }
    if (temp > 0.14 && humidity >= 0.02 && humidity <= 0.14) {
      return BiomeType.SAVANNA;
    }
    if (humidity > 0.12 && erosion > 0.03 && cont < 0.20 && temp >= -0.06 && temp <= 0.12) {
      return BiomeType.SWAMP;
    }
    if (temp >= -0.04 && temp <= 0.16 && humidity > 0.14 && erosion < 0.12) {
      return BiomeType.CHERRY_GROVE;
    }
    if (humidity > 0.06) {
      return BiomeType.FOREST;
    }
    return BiomeType.PLAINS;
  }

  // Determine biome based on continentalness, erosion, temperature, and humidity
  public getBiome(worldX: number, worldZ: number): BiomeType {
    if (this.worldType === 'flat') return BiomeType.PLAINS;

    const cont = this.getContinentalness(worldX, worldZ);
    const temp = this.getTemperature(worldX, worldZ);
    const humidity = this.getHumidity(worldX, worldZ);
    const erosion = this.getErosion(worldX, worldZ);
    return this.classifyBiomeFromParams(worldX, worldZ, cont, temp, humidity, erosion);
  }

  private evaluateHeightAndBiome(worldX: number, worldZ: number): { height: number; biome: BiomeType } {
    if (this.worldType === 'flat') return { height: 4, biome: BiomeType.PLAINS };

    const cont = this.getContinentalness(worldX, worldZ);

    // Oceans (cont < -0.22)
    if (cont < -0.22) {
      const t = Math.max(0, Math.min(1, (-0.22 - cont) / 0.22));
      const floorRipple = this.heightNoise.noise2D(worldX * 0.035, worldZ * 0.035) * 2.5;
      const reefMound = this.detailNoise.noise2D(worldX * 0.08, worldZ * 0.08) * 1.5;
      const depth = Math.floor(43 - t * 18 + floorRipple + reefMound);
      return { height: Math.max(20, Math.min(45, depth)), biome: BiomeType.OCEAN };
    }

    const temp = this.getTemperature(worldX, worldZ);
    const humidity = this.getHumidity(worldX, worldZ);
    const erosion = this.getErosion(worldX, worldZ);
    const biome = this.classifyBiomeFromParams(worldX, worldZ, cont, temp, humidity, erosion);

    // Coastal beach / transition (-0.22 .. -0.14)
    const coastDetail = this.detailNoise.noise2D(worldX * 0.05, worldZ * 0.05) * 1.0;
    if (cont < -0.14) {
      const t = (cont + 0.22) / 0.08;
      const smoothT = t * t * (3 - 2 * t);
      const coastHeight = Math.floor(45 + smoothT * 6 + coastDetail);
      return { height: Math.max(44, Math.min(52, coastHeight)), biome };
    }

    const fbm = this.heightNoise.fbm2D(worldX * 0.0085, worldZ * 0.0085, 4, 0.48);
    const ridged = this.ridgeNoise.ridged2D(worldX * 0.0065, worldZ * 0.0065, 4, 0.5);
    const detail = this.detailNoise.noise2D(worldX * 0.055, worldZ * 0.055) * 1.4;
    const ampMult = this.worldType === 'amplified' ? 1.55 : 1.0;

    // Continuous smooth biome weights eliminate abrupt 1-block boundary cliffs
    const mtnErosionW = TerrainGenerator.smooth01((-0.02 - erosion) / 0.18) * TerrainGenerator.smooth01((cont - 0.06) / 0.14);
    const coldPeakW = TerrainGenerator.smooth01((-0.14 - temp) / 0.14) * TerrainGenerator.smooth01((0.12 - erosion) / 0.14);
    const spawnKeepFlat = TerrainGenerator.smooth01((Math.hypot(worldX - 8, worldZ - 8) - 20) / 22);
    const mtnW = Math.max(mtnErosionW, coldPeakW) * spawnKeepFlat;

    const badlandsW =
      TerrainGenerator.smooth01((temp - 0.16) / 0.12) *
      TerrainGenerator.smooth01((-0.04 - humidity) / 0.12) *
      (1 - mtnW);
    const desertW =
      TerrainGenerator.smooth01((temp - 0.09) / 0.09) *
      TerrainGenerator.smooth01((0.08 - humidity) / 0.10) *
      (1 - badlandsW) *
      (1 - mtnW);
    const jungleW =
      TerrainGenerator.smooth01((temp - 0.08) / 0.10) *
      TerrainGenerator.smooth01((humidity - 0.10) / 0.10) *
      (1 - mtnW);
    const savannaW =
      TerrainGenerator.smooth01((temp - 0.10) / 0.08) *
      TerrainGenerator.smooth01((humidity + 0.01) / 0.06) *
      TerrainGenerator.smooth01((0.14 - humidity) / 0.06) *
      (1 - mtnW) *
      (1 - badlandsW);
    const swampW =
      TerrainGenerator.smooth01((humidity - 0.09) / 0.08) *
      TerrainGenerator.smooth01((erosion + 0.02) / 0.08) *
      TerrainGenerator.smooth01((0.22 - cont) / 0.08) *
      (1 - mtnW) *
      (1 - jungleW) *
      spawnKeepFlat;
    const forestW = TerrainGenerator.smooth01((humidity - 0.02) / 0.10) * (1 - mtnW) * (1 - desertW) * (1 - badlandsW);

    const lowlandBase = 52 + forestW * 2.0 + jungleW * 5.0 + savannaW * 6.0 - swampW * 4.5;
    const lowlandOffset =
      fbm * (6.2 + forestW * 3.2 + jungleW * 5.0 - swampW * 3.5) * ampMult +
      Math.max(0, ridged - 0.38) * ((forestW * 5.0 + jungleW * 8.0) * ampMult) +
      detail * (0.7 + forestW * 0.3);

    // Taller 256-height mountain peaks while keeping lower slopes natural
    const peakWeight = Math.max(0.28, Math.min(1.0, 0.65 - erosion * 0.7));
    const mtnBase = 62;
    const mtnOffset = (ridged * 96 * peakWeight + fbm * 26) * ampMult + detail;

    const dune = Math.sin(worldX * 0.085 + detail * 2.1) * 1.45;
    const desertOffset = fbm * 6 * ampMult + dune + detail * 0.45;

    const rawMesa = fbm * 18 + ridged * 16;
    const mesaOffset = Math.round(rawMesa / 3.5) * 3.5 * ampMult + detail * 0.4;

    const baseHeight = lowlandBase * (1 - mtnW) + mtnBase * mtnW + badlandsW * 4.5;
    let heightOffset =
      lowlandOffset * Math.max(0, 1 - mtnW - desertW - badlandsW) +
      mtnOffset * mtnW +
      desertOffset * desertW +
      mesaOffset * badlandsW;

    const cherryDist = Math.hypot(worldX - 38, worldZ + 26);
    if (cherryDist < 42) {
      heightOffset += TerrainGenerator.smooth01((42 - cherryDist) / 14) * 2.2;
    }

    const inlandBlend = TerrainGenerator.smooth01((cont + 0.14) / 0.12);
    const coastAnchor = 51 + coastDetail;
    let height = Math.floor(coastAnchor * (1 - inlandBlend) + (baseHeight + heightOffset) * inlandBlend);

    // Scenic mountain massif backdrop to the North-West of spawn (-54, 46) with coastal fade
    let massifMask = 0;
    const mtnRidgeDist = Math.hypot(worldX + 54, worldZ - 46);
    if (mtnRidgeDist < 54 && inlandBlend > 0) {
      const mw = 1 - mtnRidgeDist / 54;
      const quinticMw = mw * mw * mw * (mw * (mw * 6 - 15) + 10);
      massifMask = quinticMw;
      const ridgeTarget = 55 + quinticMw * (28 + ridged * 18);
      if (ridgeTarget > height) {
        const ridgeBlend = quinticMw * 0.75 * inlandBlend;
        height = Math.floor(height * (1 - ridgeBlend) + ridgeTarget * ridgeBlend);
      }
    }

    // Gently flatten spawn village pad around chunk (1, 0) (wx: 16..31, wz: 0..15)
    if (worldX >= 14 && worldX <= 33 && worldZ >= -2 && worldZ <= 17) {
      const villageBase = 53;
      const dxEdge = worldX < 16 ? (16 - worldX) : worldX > 31 ? (worldX - 31) : 0;
      const dzEdge = worldZ < 0 ? (0 - worldZ) : worldZ > 15 ? (worldZ - 15) : 0;
      const edgeDist = Math.max(dxEdge, dzEdge);
      const blend = Math.max(0, Math.min(1, 1 - edgeDist / 3));
      height = Math.floor(height * (1 - blend) + villageBase * blend);
    }

    // Natural winding river channels carving valleys with smooth fading near peaks, massif, and village pad
    const riverMtnFade = TerrainGenerator.smooth01((0.58 - mtnW) / 0.24);
    const villageDist = Math.max(Math.abs(worldX - 23.5) - 9, Math.abs(worldZ - 7.5) - 9);
    const riverVillageFade = TerrainGenerator.smooth01(villageDist / 4);
    const riverMask = riverMtnFade * riverVillageFade * inlandBlend * (1 - massifMask * 0.85);
    if (riverMask > 0.02) {
      const r = Math.abs(this.riverNoise.fbm2D(worldX * 0.0042, worldZ * 0.0042, 2));
      const riverWidth = 0.025;
      if (r < riverWidth) {
        const t = r / riverWidth;
        const smoothT = t * t * (3 - 2 * t);
        const riverBed = 44 + smoothT * 5;
        const carved = riverBed * (1 - smoothT) + height * smoothT;
        height = Math.floor(height * (1 - riverMask) + carved * riverMask);
      }
    }

    return {
      height: Math.max(12, Math.min(TerrainGenerator.CHUNK_HEIGHT - 8, height)),
      biome
    };
  }

  // Calculate terrain surface height at (worldX, worldZ) in 0..127 space
  public getHeight(worldX: number, worldZ: number): number {
    return this.evaluateHeightAndBiome(worldX, worldZ).height;
  }

  // Generate scenic title vista chunk or default chunk data
  public generateTitleVista(chunkX: number, chunkZ: number): Uint8Array {
    return this.generateChunkData(chunkX, chunkZ);
  }

  // Compute biome index map (256 bytes = 16x16 column) for fast meshing & biome tinting
  public generateChunkBiomes(chunkX: number, chunkZ: number): Uint8Array {
    const biomes = new Uint8Array(TerrainGenerator.CHUNK_WIDTH * TerrainGenerator.CHUNK_DEPTH);
    const startX = chunkX * TerrainGenerator.CHUNK_WIDTH;
    const startZ = chunkZ * TerrainGenerator.CHUNK_DEPTH;
    for (let z = 0; z < TerrainGenerator.CHUNK_DEPTH; z++) {
      for (let x = 0; x < TerrainGenerator.CHUNK_WIDTH; x++) {
        biomes[z * TerrainGenerator.CHUNK_WIDTH + x] = biomeToIndex(this.getBiome(startX + x, startZ + z));
      }
    }
    return biomes;
  }

  // Populate voxel block array (16 * 128 * 16) for a chunk at (chunkX, chunkZ)
  public generateChunkData(chunkX: number, chunkZ: number, outBiomes?: Uint8Array): Uint8Array {
    const data = new Uint8Array(
      TerrainGenerator.CHUNK_WIDTH * TerrainGenerator.CHUNK_HEIGHT * TerrainGenerator.CHUNK_DEPTH
    );

    if (this.dimension === 'nether') {
      if (outBiomes) outBiomes.fill(biomeToIndex(BiomeType.BADLANDS));
      return this.generateNetherChunkData(chunkX, chunkZ);
    }
    if (this.dimension === 'end') {
      if (outBiomes) outBiomes.fill(biomeToIndex(BiomeType.MOUNTAINS));
      return this.generateEndChunkData(chunkX, chunkZ);
    }

    if (this.worldType === 'flat') {
      if (outBiomes) outBiomes.fill(biomeToIndex(BiomeType.PLAINS));
      for (let x = 0; x < 16; x++) {
        for (let z = 0; z < 16; z++) {
          data[TerrainGenerator.getIndex(x, 0, z)] = Block.BEDROCK;
          data[TerrainGenerator.getIndex(x, 1, z)] = Block.DIRT;
          data[TerrainGenerator.getIndex(x, 2, z)] = Block.DIRT;
          data[TerrainGenerator.getIndex(x, 3, z)] = Block.DIRT;
          data[TerrainGenerator.getIndex(x, 4, z)] = Block.GRASS;
        }
      }
      return data;
    }

    const startX = chunkX * TerrainGenerator.CHUNK_WIDTH;
    const startZ = chunkZ * TerrainGenerator.CHUNK_DEPTH;
    const surfaceHeights = new Int16Array(256);
    const columnBiomes = outBiomes && outBiomes.length >= 256 ? outBiomes : new Uint8Array(256);

    // First pass: base terrain, caves, strata, deepslate, ores, and water
    for (let z = 0; z < TerrainGenerator.CHUNK_DEPTH; z++) {
      for (let x = 0; x < TerrainGenerator.CHUNK_WIDTH; x++) {
        const worldX = startX + x;
        const worldZ = startZ + z;
        const sampled = this.evaluateHeightAndBiome(worldX, worldZ);
        const surfaceY = sampled.height;
        const biome = sampled.biome;
        surfaceHeights[z * 16 + x] = surfaceY;
        columnBiomes[z * 16 + x] = biomeToIndex(biome);

        const isUnderwater = surfaceY < TerrainGenerator.SEA_LEVEL;
        const isBeach = biome === BiomeType.BEACH || (surfaceY >= TerrainGenerator.SEA_LEVEL && surfaceY <= TerrainGenerator.SEA_LEVEL + 2);

        // Hoist column-constant 2D noises outside inner y loop (~30k calls saved per chunk)
        const ravineN1 = !isUnderwater ? this.riverNoise.noise2D(worldX * 0.011 + 150, worldZ * 0.011 + 350) : 1.0;
        const isColumnRavine = !isUnderwater && Math.abs(ravineN1) < 0.022 && this.heightNoise.noise2D(worldX * 0.011 - 70, worldZ * 0.011 + 80) > 0.22;
        const entranceNoise = this.detailNoise.noise2D(worldX * 0.045, worldZ * 0.045);
        const isMountainMouth = biome === BiomeType.MOUNTAINS && surfaceY >= 58 && entranceNoise > 0.68;
        const isRareRavineMouth = isColumnRavine && entranceNoise > 0.58 && surfaceY >= 52;
        const isAboveSea = surfaceY >= TerrainGenerator.SEA_LEVEL + 1;
        const canBreachSurface = isAboveSea && !isUnderwater && (isMountainMouth || isRareRavineMouth);
        const bedPatchNoise = isUnderwater ? this.detailNoise.noise2D(worldX * 0.16 + 19.3, worldZ * 0.16 - 8.7) : 0;
        const snowThresh = 96 + entranceNoise * 5.0;
        const stoneThresh = 82 + entranceNoise * 4.0;
        const mossPatchNoise =
          biome === BiomeType.CHERRY_GROVE || biome === BiomeType.JUNGLE || biome === BiomeType.SWAMP
            ? this.detailNoise.noise2D(worldX * 0.08 + 70, worldZ * 0.08 + 70)
            : 0;

        // Bedrock floor (with organic 1-3 block unevenness)
        data[TerrainGenerator.getIndex(x, 0, z)] = Block.BEDROCK;
        if (hash2D(worldX, worldZ, this.seed + 11) > 0.5) {
          data[TerrainGenerator.getIndex(x, 1, z)] = Block.BEDROCK;
        }

        // Fill underground & surface
        for (let y = 1; y <= surfaceY; y++) {
          if (y === 1 && data[TerrainGenerator.getIndex(x, 1, z)] === Block.BEDROCK) continue;

          // 3D Cave generation with deeper deepslate cheese caverns & alpine tunnels (W-2)
          const wormRadius = y < 32 ? 0.042 : 0.030;
          const c1 = this.caveNoise.noise3D(worldX * 0.030, y * 0.036, worldZ * 0.030);
          const c2 = this.caveNoise2.noise3D(worldX * 0.030 + 31.7, y * 0.036 + 11.2, worldZ * 0.030 + 53.4);
          const wormDistSq = c1 * c1 + c2 * c2;

          let isTunnel = wormDistSq < wormRadius;
          if (!isTunnel) {
            const c3 = this.caveNoise.noise3D(worldX * 0.024 + 110.3, y * 0.030 + 45.1, worldZ * 0.024 + 77.9);
            const c4 = this.caveNoise2.noise3D(worldX * 0.024 + 82.5, y * 0.030 + 93.7, worldZ * 0.024 + 21.6);
            isTunnel = (c3 * c3 + c4 * c4) < wormRadius * 0.85;
          }

          let isCheeseCave = false;
          let cheeseNoise1 = 0;
          if (!isTunnel && y > 3 && y < surfaceY - 4) {
            cheeseNoise1 = this.detailNoise.noise3D(worldX * 0.019, y * 0.024, worldZ * 0.019);
            const cheeseThresh = y < 28 ? 0.28 : 0.34;
            if (cheeseNoise1 > cheeseThresh) {
              const cheeseNoise2 = this.caveNoise.noise3D(worldX * 0.015 + 140, y * 0.020 + 60, worldZ * 0.015 + 80);
              isCheeseCave = cheeseNoise2 > (y < 28 ? -0.26 : -0.22);
            }
          }

          const isRavine = isColumnRavine && y > 6;
          const isNearSurface = y >= surfaceY - 3;

          let isCave = (isTunnel || isCheeseCave || isRavine) && y > 1;
          if (isUnderwater && y >= surfaceY - 6) {
            isCave = false;
          }
          if (isNearSurface && !canBreachSurface) {
            isCave = false;
          }

          if (isCave) {
            if (y <= 11 && !isUnderwater && (y <= 6 || isCheeseCave || (y <= 9 && cheeseNoise1 > 0.25))) {
              data[TerrainGenerator.getIndex(x, y, z)] = Block.LAVA;
            } else if (y >= 12 && y <= 18 && cheeseNoise1 > 0.42 && y <= 16 && !isUnderwater) {
              data[TerrainGenerator.getIndex(x, y, z)] = Block.WATER;
            } else {
              data[TerrainGenerator.getIndex(x, y, z)] = Block.AIR;
            }
            continue;
          }

          if (y === surfaceY) {
            if (isUnderwater) {
              data[TerrainGenerator.getIndex(x, y, z)] = bedPatchNoise > 0.22 ? Block.GRAVEL : Block.SAND;
            } else if (biome === BiomeType.BADLANDS) {
              data[TerrainGenerator.getIndex(x, y, z)] = y <= TerrainGenerator.SEA_LEVEL + 4 ? Block.RED_SAND : Block.TERRACOTTA;
            } else if (isBeach && biome !== BiomeType.SWAMP) {
              data[TerrainGenerator.getIndex(x, y, z)] = Block.SAND;
            } else if (biome === BiomeType.DESERT) {
              data[TerrainGenerator.getIndex(x, y, z)] = Block.SAND;
            } else if (biome === BiomeType.MOUNTAINS) {
              if (y >= snowThresh) data[TerrainGenerator.getIndex(x, y, z)] = Block.SNOW;
              else if (y >= stoneThresh) data[TerrainGenerator.getIndex(x, y, z)] = Block.STONE;
              else data[TerrainGenerator.getIndex(x, y, z)] = Block.GRASS;
            } else if (biome === BiomeType.SNOWY_TAIGA) {
              data[TerrainGenerator.getIndex(x, y, z)] = Block.SNOW;
            } else if (biome === BiomeType.CHERRY_GROVE || biome === BiomeType.JUNGLE || biome === BiomeType.SWAMP) {
              data[TerrainGenerator.getIndex(x, y, z)] = mossPatchNoise > 0.36 ? Block.MOSS_BLOCK : Block.GRASS;
            } else {
              data[TerrainGenerator.getIndex(x, y, z)] = Block.GRASS;
            }
          } else if (y >= surfaceY - 3) {
            if (biome === BiomeType.BADLANDS) {
              data[TerrainGenerator.getIndex(x, y, z)] = y <= TerrainGenerator.SEA_LEVEL + 3 ? Block.RED_SAND : Block.TERRACOTTA;
            } else if (isUnderwater || (isBeach && biome !== BiomeType.SWAMP) || biome === BiomeType.DESERT) {
              data[TerrainGenerator.getIndex(x, y, z)] = Block.SANDSTONE;
            } else if (biome === BiomeType.MOUNTAINS && surfaceY >= stoneThresh) {
              data[TerrainGenerator.getIndex(x, y, z)] = Block.STONE;
            } else {
              data[TerrainGenerator.getIndex(x, y, z)] = Block.DIRT;
            }
          } else if (biome === BiomeType.BADLANDS && y >= TerrainGenerator.SEA_LEVEL - 2) {
            // Stratified terracotta canyon layers
            data[TerrainGenerator.getIndex(x, y, z)] = (y % 4 === 0) ? Block.SANDSTONE : Block.TERRACOTTA;
          } else {
            data[TerrainGenerator.getIndex(x, y, z)] = this.getOreBlock(worldX, y, worldZ);
          }
        }

        // Fill water up to sea level (or ice in freezing Snowy Taiga shallow edges)
        if (isUnderwater) {
          for (let y = surfaceY + 1; y <= TerrainGenerator.SEA_LEVEL; y++) {
            if (y === TerrainGenerator.SEA_LEVEL && biome === BiomeType.SNOWY_TAIGA) {
              data[TerrainGenerator.getIndex(x, y, z)] = Block.ICE;
            } else {
              data[TerrainGenerator.getIndex(x, y, z)] = Block.WATER;
            }
          }
        }
      }
    }

    // Second pass: Amethyst Geodes, Cave Decorations, Cross-Chunk Deterministic Structures & Flora
    this.generateAmethystGeodes(data, chunkX, chunkZ);
    this.decorateCaveFeatures(data, startX, startZ);
    this.decorateChunk(data, chunkX, chunkZ, surfaceHeights, columnBiomes);

    return data;
  }

  // Determine ore / stone / deepslate at depth + high-elevation alpine veins (W-2)
  private getOreBlock(x: number, y: number, z: number): Block {
    const oreNoise = this.detailNoise.noise3D(x * 0.2, y * 0.2, z * 0.2);

    if (y >= 92 && y <= TerrainGenerator.CHUNK_HEIGHT - 8) {
      if (y >= 120 && oreNoise > 0.72) return Block.GOLD_ORE;
      if (y >= 100 && oreNoise > 0.64) return Block.IRON_ORE;
      if (oreNoise > 0.56) return Block.COAL_ORE;
    }

    if (y <= 18 && oreNoise > 0.72) return Block.DIAMOND_ORE;
    if (y <= 24 && oreNoise > 0.66) return Block.REDSTONE_ORE;
    if (y <= 36 && oreNoise > 0.68) return Block.GOLD_ORE;
    if (y <= 60 && oreNoise > 0.60) return Block.COPPER_ORE;
    if (y <= 72 && oreNoise > 0.56) return Block.IRON_ORE;
    if (y <= 92 && oreNoise > 0.52) return Block.COAL_ORE;
    if (y <= 44 && oreNoise < -0.74) return Block.COBBLESTONE;
    if (oreNoise < -0.66) return Block.GRAVEL;

    // Deep slate layer below y=24 (with organic transition band y=20..24)
    if (y < 20 || (y <= 24 && hash3D(x, y, z, this.seed + 91) > (y - 20) * 0.22)) {
      return Block.DEEPSLATE;
    }

    return Block.STONE;
  }

  // Deterministic cross-chunk Amethyst Geodes underground (y = 10..34)
  private generateAmethystGeodes(data: Uint8Array, chunkX: number, chunkZ: number) {
    const startX = chunkX * 16;
    const startZ = chunkZ * 16;

    // Check 3x3 chunk neighborhood for geodes that overlap this chunk
    for (let ncx = chunkX - 1; ncx <= chunkX + 1; ncx++) {
      for (let ncz = chunkZ - 1; ncz <= chunkZ + 1; ncz++) {
        if (hash2D(ncx, ncz, this.seed + 31337) > 0.085) continue;

        const gx = ncx * 16 + Math.floor(hash2D(ncx, ncz, this.seed + 31338) * 16);
        const gz = ncz * 16 + Math.floor(hash2D(ncx, ncz, this.seed + 31339) * 16);
        const gy = 12 + Math.floor(hash2D(ncx, ncz, this.seed + 31340) * 20);
        const radius = 4.2 + hash2D(ncx, ncz, this.seed + 31341) * 1.8;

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

              const idx = TerrainGenerator.getIndex(lx, y, lz);
              if (dSq >= rShellSq) {
                data[idx] = Block.BASALT;
              } else if (dSq >= rInnerSq) {
                data[idx] = Block.AMETHYST_BLOCK;
              } else {
                data[idx] = Block.AIR;
                // Place glowing amethyst crystals on inner amethyst shell
                if (dSq >= (radius - 2.8) * (radius - 2.8) && hash3D(wx, y, wz, this.seed + 777) > 0.72) {
                  data[idx] = Block.AMETHYST_CLUSTER;
                }
              }
            }
          }
        }
      }
    }
  }

  // Deterministic cross-chunk stamp helper: sets block only if within current chunk [0..15]
  private setChunkBlockIfInBounds(
    data: Uint8Array,
    chunkStartX: number,
    chunkStartZ: number,
    wx: number,
    wy: number,
    wz: number,
    block: Block,
    onlyIfAir: boolean = false
  ) {
    if (wy < 1 || wy >= TerrainGenerator.CHUNK_HEIGHT) return;
    const lx = wx - chunkStartX;
    const lz = wz - chunkStartZ;
    if (lx < 0 || lx >= 16 || lz < 0 || lz >= 16) return;
    const idx = TerrainGenerator.getIndex(lx, wy, lz);
    if (onlyIfAir && data[idx] !== Block.AIR) return;
    data[idx] = block;
  }

  // Place cross-chunk deterministic trees, cacti, oasis, flowers, villages, and mineshafts
  private decorateChunk(
    data: Uint8Array,
    chunkX: number,
    chunkZ: number,
    surfaceHeights: Int16Array,
    columnBiomes: Uint8Array
  ) {
    const startX = chunkX * TerrainGenerator.CHUNK_WIDTH;
    const startZ = chunkZ * TerrainGenerator.CHUNK_DEPTH;

    // 1. Villages (deterministic cross-chunk footprints, including spawn village centered around chunk (1,0))
    const isSpawnVillage = chunkX === 1 && chunkZ === 0;
    const isVillageCandidate = (cx: number, cz: number) => {
      if (cx === 1 && cz === 0) return true;
      if (Math.abs(cx) < 6 && Math.abs(cz) < 6) return false;
      const cell = Math.abs(cx % 18) === 9 && Math.abs(cz % 18) === 9;
      if (!cell) return false;
      const b = this.getBiome(cx * 16 + 8, cz * 16 + 8);
      const h = this.getHeight(cx * 16 + 8, cz * 16 + 8);
      return (b === BiomeType.PLAINS || b === BiomeType.DESERT || b === BiomeType.CHERRY_GROVE) &&
        h >= TerrainGenerator.SEA_LEVEL + 1 && h < TerrainGenerator.CHUNK_HEIGHT - 16;
    };

    if (isVillageCandidate(chunkX, chunkZ)) {
      const midY = this.getHeight(startX + 8, startZ + 8);
      const vFloor = isSpawnVillage ? Math.max(TerrainGenerator.SEA_LEVEL + 2, midY) : Math.max(TerrainGenerator.SEA_LEVEL + 1, midY);
      this.generateSpawnVillage(data, vFloor);
      return;
    }

    // 2. Abandoned Mineshafts (deterministic across chunk boundaries via continuous corridor grid)
    this.generateMineshaftNetwork(data, chunkX, chunkZ);

    // 2b. Underground Monster Dungeons & Desert Temples (deterministic cross-chunk structures)
    this.generateMonsterDungeons(data, chunkX, chunkZ);
    this.generateDesertTemples(data, chunkX, chunkZ);

    // 3. Desert Palm Oasis (cross-chunk deterministic at sparse desert cells)
    for (let wx = startX - 5; wx < startX + 21; wx++) {
      for (let wz = startZ - 5; wz < startZ + 21; wz++) {
        if ((wx & 7) !== 3 || (wz & 7) !== 5) continue;
        if (hash2D(wx, wz, this.seed + 5511) > 0.035) continue;
        const b = this.getBiome(wx, wz);
        if (b !== BiomeType.DESERT) continue;
        const sy = this.getHeight(wx, wz);
        if (sy <= TerrainGenerator.SEA_LEVEL || sy >= TerrainGenerator.CHUNK_HEIGHT - 14) continue;
        this.stampDesertOasis(data, startX, startZ, wx, sy, wz);
      }
    }

    // 4. Underwater Coral Reefs, Kelp, Seagrass, Sea Lanterns, and Lily Pads
    for (let z = 0; z < 16; z++) {
      for (let x = 0; x < 16; x++) {
        const worldX = startX + x;
        const worldZ = startZ + z;
        const surfaceY = surfaceHeights[z * 16 + x];
        const biome = indexToBiome(columnBiomes[z * 16 + x]);

        if (surfaceY < TerrainGenerator.SEA_LEVEL) {
          // Lily pads on calm shallow lake/river/swamp surfaces
          const isLilyBiome =
            biome === BiomeType.PLAINS ||
            biome === BiomeType.FOREST ||
            biome === BiomeType.CHERRY_GROVE ||
            biome === BiomeType.SWAMP ||
            biome === BiomeType.JUNGLE;
          const isShallow = surfaceY >= TerrainGenerator.SEA_LEVEL - 8;
          const lilyNoise = this.detailNoise.noise2D(worldX * 0.22 + 400, worldZ * 0.22 + 400);
          if (isLilyBiome && isShallow && lilyNoise > (biome === BiomeType.SWAMP ? 0.14 : 0.36)) {
            if (
              data[TerrainGenerator.getIndex(x, TerrainGenerator.SEA_LEVEL, z)] === Block.WATER &&
              data[TerrainGenerator.getIndex(x, TerrainGenerator.SEA_LEVEL + 1, z)] === Block.AIR
            ) {
              data[TerrainGenerator.getIndex(x, TerrainGenerator.SEA_LEVEL + 1, z)] = Block.LILY_PAD;
            }
          }

          if (biome === BiomeType.OCEAN || surfaceY <= TerrainGenerator.SEA_LEVEL - 3) {
            const oceanNoise = this.detailNoise.noise2D(worldX * 0.15, worldZ * 0.15);
            const coralNoise = this.detailNoise.noise2D(worldX * 0.28 + 100, worldZ * 0.28 + 100);

            if (coralNoise > 0.30 && surfaceY + 2 < TerrainGenerator.SEA_LEVEL) {
              const coralTypes = [
                Block.CORAL_BRAIN,
                Block.CORAL_BUBBLE,
                Block.CORAL_FIRE,
                Block.CORAL_HORN,
                Block.CORAL_TUBE
              ];
              const cIdx = Math.floor(hash2D(worldX, worldZ, this.seed + 710) * coralTypes.length);
              const coralBlock = coralTypes[cIdx];
              const coralH = 1 + Math.floor((coralNoise - 0.30) * 5);
              for (let cy = 0; cy < coralH && surfaceY + cy < TerrainGenerator.SEA_LEVEL - 1; cy++) {
                data[TerrainGenerator.getIndex(x, surfaceY + cy, z)] = coralBlock;
              }
              if (coralNoise > 0.66 && surfaceY + 1 < TerrainGenerator.SEA_LEVEL) {
                data[TerrainGenerator.getIndex(x, surfaceY + 1, z)] = Block.SEA_LANTERN;
              }
            } else if (oceanNoise > 0.40) {
              const kelpMax = Math.min(TerrainGenerator.SEA_LEVEL - 1, surfaceY + 3 + Math.floor(oceanNoise * 8));
              for (let ky = surfaceY + 1; ky <= kelpMax; ky++) {
                data[TerrainGenerator.getIndex(x, ky, z)] = Block.KELP;
              }
            } else if (oceanNoise > 0.10 && surfaceY + 1 < TerrainGenerator.SEA_LEVEL) {
              data[TerrainGenerator.getIndex(x, surfaceY + 1, z)] = Block.SEAGRASS;
            }
          }
          continue;
        }

        // Surface flora (sugar cane, grass tufts, flowers, mushrooms)
        const blockBelow = data[TerrainGenerator.getIndex(x, surfaceY, z)];
        const rand = hash2D(worldX, worldZ, this.seed + 9091);

        // Sugar Cane on shoreline bordering water
        if (
          (blockBelow === Block.SAND || blockBelow === Block.DIRT || blockBelow === Block.GRASS) &&
          surfaceY >= TerrainGenerator.SEA_LEVEL - 1 &&
          surfaceY <= TerrainGenerator.SEA_LEVEL + 2
        ) {
          let bordersWater = false;
          const cardinal = [[-1, 0], [1, 0], [0, -1], [0, 1]];
          for (const [dx, dz] of cardinal) {
            const nx = x + dx;
            const nz = z + dz;
            if (nx >= 0 && nx < 16 && nz >= 0 && nz < 16) {
              const checkY = Math.min(surfaceY, TerrainGenerator.SEA_LEVEL);
              if (
                data[TerrainGenerator.getIndex(nx, checkY, nz)] === Block.WATER ||
                data[TerrainGenerator.getIndex(nx, TerrainGenerator.SEA_LEVEL, nz)] === Block.WATER
              ) {
                bordersWater = true;
                break;
              }
            } else {
              // Deterministic check across chunk edge
              if (this.getHeight(worldX + dx, worldZ + dz) < TerrainGenerator.SEA_LEVEL) {
                bordersWater = true;
                break;
              }
            }
          }

          if (bordersWater && rand > 0.72) {
            const caneHeight = hash2D(worldX, worldZ, this.seed + 9092) > 0.5 ? 3 : 2;
            for (let cy = 1; cy <= caneHeight; cy++) {
              if (surfaceY + cy < TerrainGenerator.CHUNK_HEIGHT) {
                data[TerrainGenerator.getIndex(x, surfaceY + cy, z)] = Block.SUGAR_CANE;
              }
            }
            continue;
          }
        }

        if (surfaceY + 1 >= TerrainGenerator.CHUNK_HEIGHT) continue;
        if (data[TerrainGenerator.getIndex(x, surfaceY + 1, z)] !== Block.AIR) continue;

        if (blockBelow === Block.GRASS || blockBelow === Block.MOSS_BLOCK) {
          const meadowPatch = this.detailNoise.noise2D(worldX * 0.08 + 13.7, worldZ * 0.08 - 9.2);
          if (biome === BiomeType.CHERRY_GROVE) {
            if (meadowPatch > -0.05 && rand > 0.58) {
              data[TerrainGenerator.getIndex(x, surfaceY + 1, z)] = Block.PINK_BLOSSOM;
            } else if (rand > 0.62) {
              data[TerrainGenerator.getIndex(x, surfaceY + 1, z)] = Block.TALL_GRASS;
            }
          } else if (biome === BiomeType.PLAINS) {
            if (meadowPatch > 0.22 && rand > 0.70) {
              const speciesNoise = this.biomeNoise.noise2D(worldX * 0.05, worldZ * 0.05);
              data[TerrainGenerator.getIndex(x, surfaceY + 1, z)] =
                speciesNoise > 0.14 ? Block.POPPY : speciesNoise < -0.14 ? Block.BLUE_ORCHID : Block.DANDELION;
            } else if (meadowPatch > -0.18 && rand > 0.64) {
              data[TerrainGenerator.getIndex(x, surfaceY + 1, z)] = Block.TALL_GRASS;
            }
          } else if (biome === BiomeType.FOREST) {
            if (meadowPatch > 0.26 && rand > 0.74) {
              data[TerrainGenerator.getIndex(x, surfaceY + 1, z)] = rand > 0.88 ? Block.POPPY : Block.DANDELION;
            } else if (rand > 0.66) {
              data[TerrainGenerator.getIndex(x, surfaceY + 1, z)] = Block.TALL_GRASS;
            }
          } else if (biome === BiomeType.JUNGLE) {
            if (rand > 0.45) {
              data[TerrainGenerator.getIndex(x, surfaceY + 1, z)] = Block.TALL_GRASS;
            } else if (meadowPatch > 0.30 && rand > 0.30) {
              data[TerrainGenerator.getIndex(x, surfaceY + 1, z)] = Block.BLUE_ORCHID;
            }
          } else if (biome === BiomeType.SAVANNA) {
            if (rand > 0.58) {
              data[TerrainGenerator.getIndex(x, surfaceY + 1, z)] = Block.TALL_GRASS;
            }
          } else if (biome === BiomeType.SWAMP) {
            if (meadowPatch > 0.22 && rand > 0.68) {
              data[TerrainGenerator.getIndex(x, surfaceY + 1, z)] = Block.BLUE_ORCHID;
            } else if (rand > 0.76) {
              data[TerrainGenerator.getIndex(x, surfaceY + 1, z)] = rand > 0.88 ? Block.BROWN_MUSHROOM : Block.TALL_GRASS;
            }
          }
        }

        // Cacti in desert & badlands
        if ((blockBelow === Block.SAND || blockBelow === Block.RED_SAND) &&
            (biome === BiomeType.DESERT || biome === BiomeType.BADLANDS)) {
          if (rand > 0.975 && surfaceY + 4 < TerrainGenerator.CHUNK_HEIGHT) {
            const cactusHeight = 2 + Math.floor(hash2D(worldX, worldZ, this.seed + 4123) * 3);
            for (let cy = 0; cy < cactusHeight; cy++) {
              data[TerrainGenerator.getIndex(x, surfaceY + 1 + cy, z)] = Block.CACTUS;
            }
          }
        }
      }
    }

    // 5. Cross-Chunk Deterministic Trees (scan [-4..19] so canopies & wide cherry branches overlap seamlessly!)
    for (let wx = startX - 4; wx < startX + 20; wx++) {
      for (let wz = startZ - 4; wz < startZ + 20; wz++) {
        // Avoid placing overlapping trees into the spawn village footprint
        if (wx >= 14 && wx <= 33 && wz >= -2 && wz <= 17) continue;

        if (!this.hasTreeAt(wx, wz)) continue;

        const sampled = this.evaluateHeightAndBiome(wx, wz);
        const baseY = sampled.height;
        if (baseY <= TerrainGenerator.SEA_LEVEL || baseY >= TerrainGenerator.CHUNK_HEIGHT - 14) continue;

        const biome = sampled.biome;
        if (biome === BiomeType.DESERT || biome === BiomeType.BADLANDS || biome === BiomeType.OCEAN || biome === BiomeType.BEACH) continue;
        if (biome === BiomeType.MOUNTAINS && baseY >= 90) continue;

        if (biome === BiomeType.CHERRY_GROVE) {
          this.stampCherryTree(data, startX, startZ, wx, baseY + 1, wz);
        } else if (biome === BiomeType.SNOWY_TAIGA) {
          this.stampSpruceTree(data, startX, startZ, wx, baseY + 1, wz);
        } else if (biome === BiomeType.JUNGLE) {
          this.stampJungleTree(data, startX, startZ, wx, baseY + 1, wz);
        } else if (biome === BiomeType.SAVANNA) {
          this.stampSavannaTree(data, startX, startZ, wx, baseY + 1, wz);
        } else if (biome === BiomeType.SWAMP) {
          this.stampSwampTree(data, startX, startZ, wx, baseY + 1, wz);
        } else {
          const isBirch = hash2D(wx, wz, this.seed + 2401) > 0.72;
          this.stampOakOrBirchTree(data, startX, startZ, wx, baseY + 1, wz, isBirch);
        }
      }
    }

    // 6. Shaded forest floor mushrooms (after tree canopies are stamped)
    for (let z = 0; z < 16; z++) {
      for (let x = 0; x < 16; x++) {
        const worldX = startX + x;
        const worldZ = startZ + z;
        const surfaceY = surfaceHeights[z * 16 + x];
        if (surfaceY < TerrainGenerator.SEA_LEVEL || surfaceY + 2 >= TerrainGenerator.CHUNK_HEIGHT) continue;
        const biome = indexToBiome(columnBiomes[z * 16 + x]);
        if (biome !== BiomeType.FOREST && biome !== BiomeType.SNOWY_TAIGA) continue;

        const below = data[TerrainGenerator.getIndex(x, surfaceY, z)];
        if (below !== Block.GRASS && below !== Block.DIRT) continue;
        if (data[TerrainGenerator.getIndex(x, surfaceY + 1, z)] !== Block.AIR) continue;

        let isShaded = false;
        for (let cy = surfaceY + 2; cy <= Math.min(surfaceY + 8, TerrainGenerator.CHUNK_HEIGHT - 1); cy++) {
          const bAbove = data[TerrainGenerator.getIndex(x, cy, z)];
          if (bAbove === Block.OAK_LEAVES || bAbove === Block.BIRCH_LEAVES || bAbove === Block.SPRUCE_LEAVES) {
            isShaded = true;
            break;
          }
        }
        if (isShaded && hash2D(worldX, worldZ, this.seed + 8821) > 0.72) {
          data[TerrainGenerator.getIndex(x, surfaceY + 1, z)] =
            hash2D(worldX, worldZ, this.seed + 8822) > 0.5 ? Block.RED_MUSHROOM : Block.BROWN_MUSHROOM;
        }
      }
    }

    // 7. Living Biome Micro-Props: shoreline pebble banks, mossy boulders & fallen logs (kept clear of central spawn hub)
    for (let z = 1; z < 15; z++) {
      for (let x = 1; x < 15; x++) {
        const worldX = startX + x;
        const worldZ = startZ + z;
        if (worldX * worldX + worldZ * worldZ < 256) continue; // preserve spawn landing clear

        const surfaceY = surfaceHeights[z * 16 + x];
        if (surfaceY < TerrainGenerator.SEA_LEVEL - 1 || surfaceY + 3 >= TerrainGenerator.CHUNK_HEIGHT) continue;
        const biome = indexToBiome(columnBiomes[z * 16 + x]);
        const topBlock = data[TerrainGenerator.getIndex(x, surfaceY, z)];
        const aboveBlock = data[TerrainGenerator.getIndex(x, surfaceY + 1, z)];

        // 7a. Shoreline gravel/pebble patches adjacent to sea-level water
        if (
          Math.abs(surfaceY - TerrainGenerator.SEA_LEVEL) <= 1 &&
          (topBlock === Block.SAND || topBlock === Block.GRASS || topBlock === Block.DIRT) &&
          (aboveBlock === Block.AIR || aboveBlock === Block.WATER) &&
          hash2D(worldX, worldZ, this.seed + 9101) > 0.80
        ) {
          const touchesWater =
            data[TerrainGenerator.getIndex(x + 1, TerrainGenerator.SEA_LEVEL, z)] === Block.WATER ||
            data[TerrainGenerator.getIndex(x - 1, TerrainGenerator.SEA_LEVEL, z)] === Block.WATER ||
            data[TerrainGenerator.getIndex(x, TerrainGenerator.SEA_LEVEL, z + 1)] === Block.WATER ||
            data[TerrainGenerator.getIndex(x, TerrainGenerator.SEA_LEVEL, z - 1)] === Block.WATER;
          if (touchesWater) {
            data[TerrainGenerator.getIndex(x, surfaceY, z)] = Block.GRAVEL;
            continue;
          }
        }

        if (surfaceY <= TerrainGenerator.SEA_LEVEL + 1 || aboveBlock !== Block.AIR) continue;
        if (topBlock !== Block.GRASS && topBlock !== Block.DIRT && topBlock !== Block.SNOW) continue;

        // 7b. Mossy boulders in Forest / Snowy Taiga / Mountains
        if (
          (biome === BiomeType.FOREST || biome === BiomeType.SNOWY_TAIGA || biome === BiomeType.MOUNTAINS) &&
          hash2D(worldX, worldZ, this.seed + 9201) > 0.994
        ) {
          const bx0 = x;
          const bz0 = z;
          data[TerrainGenerator.getIndex(bx0, surfaceY + 1, bz0)] = Block.COBBLESTONE;
          if (data[TerrainGenerator.getIndex(bx0 + 1, surfaceY + 1, bz0)] === Block.AIR) {
            data[TerrainGenerator.getIndex(bx0 + 1, surfaceY + 1, bz0)] =
              biome === BiomeType.SNOWY_TAIGA ? Block.COBBLESTONE : Block.MOSS_BLOCK;
          }
          if (data[TerrainGenerator.getIndex(bx0, surfaceY + 1, bz0 + 1)] === Block.AIR) {
            data[TerrainGenerator.getIndex(bx0, surfaceY + 1, bz0 + 1)] = Block.MOSS_BLOCK;
          }
          if (hash2D(worldX, worldZ, this.seed + 9202) > 0.45 && data[TerrainGenerator.getIndex(bx0, surfaceY + 2, bz0)] === Block.AIR) {
            data[TerrainGenerator.getIndex(bx0, surfaceY + 2, bz0)] =
              biome === BiomeType.SNOWY_TAIGA ? Block.COBBLESTONE : Block.MOSS_BLOCK;
          }
          continue;
        }

        // 7c. Fallen mossy logs with mushroom cap on top in Forest / Plains
        if (
          x <= 11 &&
          (biome === BiomeType.FOREST || biome === BiomeType.PLAINS) &&
          hash2D(worldX, worldZ, this.seed + 9301) > 0.995
        ) {
          const logLen = hash2D(worldX, worldZ, this.seed + 9302) > 0.5 ? 3 : 2;
          let canLay = true;
          for (let ox = 0; ox < logLen; ox++) {
            const sy = surfaceHeights[z * 16 + (x + ox)];
            const ground = data[TerrainGenerator.getIndex(x + ox, surfaceY, z)];
            const air = data[TerrainGenerator.getIndex(x + ox, surfaceY + 1, z)];
            if (Math.abs(sy - surfaceY) > 0 || (ground !== Block.GRASS && ground !== Block.DIRT) || air !== Block.AIR) {
              canLay = false;
              break;
            }
          }
          if (canLay) {
            const logBlock = hash2D(worldX, worldZ, this.seed + 9303) > 0.72 ? Block.BIRCH_LOG : Block.OAK_LOG;
            for (let ox = 0; ox < logLen; ox++) {
              data[TerrainGenerator.getIndex(x + ox, surfaceY + 1, z)] = logBlock;
            }
            if (data[TerrainGenerator.getIndex(x + 1, surfaceY + 2, z)] === Block.AIR) {
              data[TerrainGenerator.getIndex(x + 1, surfaceY + 2, z)] =
                hash2D(worldX, worldZ, this.seed + 9304) > 0.45 ? Block.BROWN_MUSHROOM : Block.RED_MUSHROOM;
            }
          }
        }
      }
    }
  }

  // Deterministic grid-jittered tree placement (never creates side-by-side trunk clusters, identical across chunks)
  private hasTreeAt(wx: number, wz: number): boolean {
    const cellSize = 4;
    const cellX = Math.floor(wx / cellSize);
    const cellZ = Math.floor(wz / cellSize);
    const ox = Math.floor(hash2D(cellX, cellZ, this.seed + 1701) * cellSize);
    const oz = Math.floor(hash2D(cellX, cellZ, this.seed + 1702) * cellSize);
    if (wx !== cellX * cellSize + ox || wz !== cellZ * cellSize + oz) return false;

    const biome = this.getBiome(wx, wz);
    let chance = 0.08;
    if (biome === BiomeType.FOREST) chance = 0.62;
    else if (biome === BiomeType.JUNGLE) chance = 0.74;
    else if (biome === BiomeType.CHERRY_GROVE) chance = 0.45;
    else if (biome === BiomeType.SNOWY_TAIGA) chance = 0.52;
    else if (biome === BiomeType.SWAMP) chance = 0.28;
    else if (biome === BiomeType.SAVANNA) chance = 0.16;
    else if (biome === BiomeType.PLAINS) chance = 0.06;
    else if (biome === BiomeType.MOUNTAINS) chance = 0.14;

    return hash2D(cellX, cellZ, this.seed + 1703) < chance;
  }

  private stampOakOrBirchTree(
    data: Uint8Array,
    startX: number,
    startZ: number,
    wx: number,
    startY: number,
    wz: number,
    isBirch: boolean
  ) {
    const trunkHeight = 5 + (hash2D(wx, wz, this.seed + 3001) > 0.65 ? 1 : 0);
    const logBlock = isBirch ? Block.BIRCH_LOG : Block.OAK_LOG;
    const leafBlock = isBirch ? Block.BIRCH_LEAVES : Block.OAK_LEAVES;

    for (let ty = 0; ty < trunkHeight; ty++) {
      this.setChunkBlockIfInBounds(data, startX, startZ, wx, startY + ty, wz, logBlock, false);
    }

    const leafStart = startY + trunkHeight - 2;
    for (let ly = 0; ly < 4; ly++) {
      const cy = leafStart + ly;
      const radius = ly >= 2 ? 1 : 2;
      for (let dx = -radius; dx <= radius; dx++) {
        for (let dz = -radius; dz <= radius; dz++) {
          if (radius === 2 && Math.abs(dx) === 2 && Math.abs(dz) === 2) {
            if (hash3D(wx + dx, cy, wz + dz, this.seed + 3002) > 0.35) continue;
          }
          this.setChunkBlockIfInBounds(data, startX, startZ, wx + dx, cy, wz + dz, leafBlock, true);
        }
      }
    }
  }

  private stampCherryTree(
    data: Uint8Array,
    startX: number,
    startZ: number,
    wx: number,
    startY: number,
    wz: number
  ) {
    const trunkHeight = 5 + Math.floor(hash2D(wx, wz, this.seed + 3201) * 2);
    for (let ty = 0; ty < trunkHeight; ty++) {
      this.setChunkBlockIfInBounds(data, startX, startZ, wx, startY + ty, wz, Block.CHERRY_LOG, false);
    }

    // Characteristic spreading cherry branch
    const branchDirX = hash2D(wx, wz, this.seed + 3202) > 0.5 ? 1 : -1;
    const branchDirZ = hash2D(wx, wz, this.seed + 3203) > 0.5 ? 1 : -1;
    this.setChunkBlockIfInBounds(data, startX, startZ, wx + branchDirX, startY + trunkHeight - 1, wz, Block.CHERRY_LOG, false);
    this.setChunkBlockIfInBounds(data, startX, startZ, wx + branchDirX * 2, startY + trunkHeight, wz, Block.CHERRY_LOG, false);

    // Wide, layered pink blossom canopy
    const canopyCenterY = startY + trunkHeight;
    for (let ly = -1; ly <= 2; ly++) {
      const radius = ly === 2 ? 2 : 3;
      for (let dx = -radius; dx <= radius; dx++) {
        for (let dz = -radius; dz <= radius; dz++) {
          const dist = Math.hypot(dx - branchDirX * 0.5, dz - branchDirZ * 0.25);
          if (dist > radius + 0.3) continue;
          this.setChunkBlockIfInBounds(data, startX, startZ, wx + dx, canopyCenterY + ly, wz + dz, Block.CHERRY_LEAVES, true);
        }
      }
    }
    // Hanging blossom fringe
    for (let dx = -2; dx <= 2; dx++) {
      for (let dz = -2; dz <= 2; dz++) {
        if ((Math.abs(dx) === 2 || Math.abs(dz) === 2) && hash3D(wx + dx, canopyCenterY - 2, wz + dz, this.seed + 3205) > 0.55) {
          this.setChunkBlockIfInBounds(data, startX, startZ, wx + dx, canopyCenterY - 2, wz + dz, Block.CHERRY_LEAVES, true);
        }
      }
    }
  }

  private stampSpruceTree(
    data: Uint8Array,
    startX: number,
    startZ: number,
    wx: number,
    startY: number,
    wz: number
  ) {
    const trunkHeight = 7 + Math.floor(hash2D(wx, wz, this.seed + 3401) * 3);
    for (let ty = 0; ty < trunkHeight; ty++) {
      this.setChunkBlockIfInBounds(data, startX, startZ, wx, startY + ty, wz, Block.SPRUCE_LOG, false);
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
          this.setChunkBlockIfInBounds(data, startX, startZ, wx + dx, cy, wz + dz, Block.SPRUCE_LEAVES, true);
        }
      }
    }
  }

  private stampJungleTree(
    data: Uint8Array,
    startX: number,
    startZ: number,
    wx: number,
    startY: number,
    wz: number
  ) {
    const trunkHeight = 7 + Math.floor(hash2D(wx, wz, this.seed + 3601) * 4);
    for (let ty = 0; ty < trunkHeight; ty++) {
      this.setChunkBlockIfInBounds(data, startX, startZ, wx, startY + ty, wz, Block.OAK_LOG, false);
    }
    const topY = startY + trunkHeight;
    for (let ly = -2; ly <= 1; ly++) {
      const radius = ly === 1 ? 2 : 3;
      for (let dx = -radius; dx <= radius; dx++) {
        for (let dz = -radius; dz <= radius; dz++) {
          if (Math.hypot(dx, dz) > radius + 0.35) continue;
          this.setChunkBlockIfInBounds(data, startX, startZ, wx + dx, topY + ly, wz + dz, Block.OAK_LEAVES, true);
        }
      }
    }
  }

  private stampSavannaTree(
    data: Uint8Array,
    startX: number,
    startZ: number,
    wx: number,
    startY: number,
    wz: number
  ) {
    const trunkHeight = 5 + Math.floor(hash2D(wx, wz, this.seed + 3701) * 2);
    const leanX = hash2D(wx, wz, this.seed + 3702) > 0.5 ? 1 : -1;
    for (let ty = 0; ty < trunkHeight; ty++) {
      const ox = ty >= 3 ? leanX : 0;
      this.setChunkBlockIfInBounds(data, startX, startZ, wx + ox, startY + ty, wz, Block.OAK_LOG, false);
    }
    const cx = wx + leanX;
    const topY = startY + trunkHeight;
    for (let dx = -3; dx <= 3; dx++) {
      for (let dz = -3; dz <= 3; dz++) {
        const d = Math.hypot(dx, dz);
        if (d <= 3.1) {
          this.setChunkBlockIfInBounds(data, startX, startZ, cx + dx, topY, wz + dz, Block.OAK_LEAVES, true);
        }
        if (d <= 1.8) {
          this.setChunkBlockIfInBounds(data, startX, startZ, cx + dx, topY + 1, wz + dz, Block.OAK_LEAVES, true);
        }
      }
    }
  }

  private stampSwampTree(
    data: Uint8Array,
    startX: number,
    startZ: number,
    wx: number,
    startY: number,
    wz: number
  ) {
    const trunkHeight = 5;
    for (let ty = 0; ty < trunkHeight; ty++) {
      this.setChunkBlockIfInBounds(data, startX, startZ, wx, startY + ty, wz, Block.OAK_LOG, false);
    }
    const topY = startY + trunkHeight - 1;
    for (let ly = 0; ly <= 2; ly++) {
      const radius = ly === 2 ? 1 : 2;
      for (let dx = -radius; dx <= radius; dx++) {
        for (let dz = -radius; dz <= radius; dz++) {
          this.setChunkBlockIfInBounds(data, startX, startZ, wx + dx, topY + ly, wz + dz, Block.OAK_LEAVES, true);
        }
      }
    }
    for (let dx = -2; dx <= 2; dx++) {
      for (let dz = -2; dz <= 2; dz++) {
        if ((Math.abs(dx) === 2 || Math.abs(dz) === 2) && hash2D(wx + dx, wz + dz, this.seed + 3801) > 0.55) {
          this.setChunkBlockIfInBounds(data, startX, startZ, wx + dx, topY - 1, wz + dz, Block.OAK_LEAVES, true);
        }
      }
    }
  }

  private stampDesertOasis(
    data: Uint8Array,
    startX: number,
    startZ: number,
    wx: number,
    baseY: number,
    wz: number
  ) {
    for (let dx = -3; dx <= 3; dx++) {
      for (let dz = -3; dz <= 3; dz++) {
        const d = Math.hypot(dx, dz);
        if (d <= 2.2) {
          this.setChunkBlockIfInBounds(data, startX, startZ, wx + dx, baseY, wz + dz, Block.WATER, false);
          this.setChunkBlockIfInBounds(data, startX, startZ, wx + dx, baseY - 1, wz + dz, Block.SAND, false);
        } else if (d <= 3.4) {
          this.setChunkBlockIfInBounds(data, startX, startZ, wx + dx, baseY, wz + dz, Block.GRASS, false);
        }
      }
    }
    // Curved desert palm (oak log + lush oak leaves crown)
    const px = wx + 3;
    const pz = wz;
    for (let ty = 1; ty <= 4; ty++) {
      this.setChunkBlockIfInBounds(data, startX, startZ, px, baseY + ty, pz, Block.OAK_LOG, false);
    }
    this.setChunkBlockIfInBounds(data, startX, startZ, px - 1, baseY + 5, pz, Block.OAK_LOG, false);
    for (let dx = -2; dx <= 2; dx++) {
      for (let dz = -2; dz <= 2; dz++) {
        if (Math.abs(dx) === 2 && Math.abs(dz) === 2) continue;
        this.setChunkBlockIfInBounds(data, startX, startZ, px - 1 + dx, baseY + 6, pz + dz, Block.OAK_LEAVES, true);
      }
    }
  }

  // Procedural Village Blacksmith Workshop
  private generateBlacksmith(data: Uint8Array, startX: number, floorY: number, startZ: number) {
    const w = 5;
    const d = 5;
    const h = 4;
    if (floorY + h + 2 >= TerrainGenerator.CHUNK_HEIGHT) return;

    for (let x = 0; x < w; x++) {
      for (let z = 0; z < d; z++) {
        data[TerrainGenerator.getIndex(startX + x, floorY, startZ + z)] = Block.COBBLESTONE;
      }
    }

    for (let y = 1; y <= h; y++) {
      for (let x = 0; x < w; x++) {
        for (let z = 0; z < d; z++) {
          const isEdge = x === 0 || x === w - 1 || z === 0 || z === d - 1;
          const isCorner = (x === 0 || x === w - 1) && (z === 0 || z === d - 1);

          if (isCorner) {
            data[TerrainGenerator.getIndex(startX + x, floorY + y, startZ + z)] = Block.OAK_LOG;
          } else if (isEdge) {
            if (z === 0 && x === 2 && (y === 1 || y === 2)) {
              data[TerrainGenerator.getIndex(startX + x, floorY + y, startZ + z)] = Block.AIR;
            } else if (y === 2 && (x === 0 || x === w - 1)) {
              data[TerrainGenerator.getIndex(startX + x, floorY + y, startZ + z)] = Block.GLASS;
            } else {
              data[TerrainGenerator.getIndex(startX + x, floorY + y, startZ + z)] = Block.COBBLESTONE;
            }
          } else {
            data[TerrainGenerator.getIndex(startX + x, floorY + y, startZ + z)] = Block.AIR;
          }
        }
      }
    }

    for (let x = 0; x < w; x++) {
      for (let z = 0; z < d; z++) {
        data[TerrainGenerator.getIndex(startX + x, floorY + h + 1, startZ + z)] = Block.COBBLESTONE;
      }
    }

    data[TerrainGenerator.getIndex(startX + 1, floorY + 1, startZ + d - 2)] = Block.FURNACE;
    data[TerrainGenerator.getIndex(startX + 2, floorY + 1, startZ + d - 2)] = Block.FURNACE;
    data[TerrainGenerator.getIndex(startX + w - 2, floorY + 1, startZ + d - 2)] = Block.CHEST;
    data[TerrainGenerator.getIndex(startX + w - 2, floorY + 1, startZ + 1)] = Block.CRAFTING_TABLE;
    data[TerrainGenerator.getIndex(startX + 2, floorY + 3, startZ + d - 2)] = Block.TORCH;
    data[TerrainGenerator.getIndex(startX + 2, floorY + 2, startZ - 1)] = Block.LANTERN;
  }

  // Procedural Village Cottage
  private generateVillageCottage(data: Uint8Array, startX: number, floorY: number, startZ: number) {
    const w = 6;
    const d = 6;
    const h = 4;
    if (floorY + h + 2 >= TerrainGenerator.CHUNK_HEIGHT) return;

    for (let x = 0; x < w; x++) {
      for (let z = 0; z < d; z++) {
        data[TerrainGenerator.getIndex(startX + x, floorY, startZ + z)] = Block.COBBLESTONE;
      }
    }

    for (let y = 1; y <= h; y++) {
      for (let x = 0; x < w; x++) {
        for (let z = 0; z < d; z++) {
          const isEdge = x === 0 || x === w - 1 || z === 0 || z === d - 1;
          const isCorner = (x === 0 || x === w - 1) && (z === 0 || z === d - 1);

          if (isCorner) {
            data[TerrainGenerator.getIndex(startX + x, floorY + y, startZ + z)] = Block.OAK_LOG;
          } else if (isEdge) {
            if (z === 0 && (x === 2 || x === 3) && (y === 1 || y === 2)) {
              data[TerrainGenerator.getIndex(startX + x, floorY + y, startZ + z)] = Block.AIR;
            } else if (y === 2 && ((z === d - 1 && x === 2) || (x === 0 && z === 2) || (x === w - 1 && z === 2))) {
              data[TerrainGenerator.getIndex(startX + x, floorY + y, startZ + z)] = Block.GLASS;
            } else {
              data[TerrainGenerator.getIndex(startX + x, floorY + y, startZ + z)] = Block.OAK_PLANKS;
            }
          } else {
            data[TerrainGenerator.getIndex(startX + x, floorY + y, startZ + z)] = Block.AIR;
          }
        }
      }
    }

    for (let x = 0; x < w; x++) {
      for (let z = 0; z < d; z++) {
        data[TerrainGenerator.getIndex(startX + x, floorY + h + 1, startZ + z)] = Block.OAK_PLANKS;
      }
    }

    data[TerrainGenerator.getIndex(startX + 1, floorY + 1, startZ + d - 2)] = Block.CRAFTING_TABLE;
    data[TerrainGenerator.getIndex(startX + w - 2, floorY + 1, startZ + d - 2)] = Block.BOOKSHELF;
    data[TerrainGenerator.getIndex(startX + 2, floorY + 3, startZ + d - 2)] = Block.TORCH;
  }

  // Procedural Village Well (Town Center)
  private generateVillageWell(data: Uint8Array, startX: number, floorY: number, startZ: number) {
    const size = 5;
    if (floorY + 5 >= TerrainGenerator.CHUNK_HEIGHT) return;

    for (let x = -1; x <= size; x++) {
      for (let z = -1; z <= size; z++) {
        const lx = startX + x;
        const lz = startZ + z;
        if (lx >= 0 && lx < 16 && lz >= 0 && lz < 16) {
          data[TerrainGenerator.getIndex(lx, floorY, lz)] = Block.GRAVEL;
        }
      }
    }

    for (let x = 0; x < size; x++) {
      for (let z = 0; z < size; z++) {
        const isBorder = x === 0 || x === size - 1 || z === 0 || z === size - 1;
        if (isBorder) {
          data[TerrainGenerator.getIndex(startX + x, floorY + 1, startZ + z)] = Block.COBBLESTONE;
        } else {
          data[TerrainGenerator.getIndex(startX + x, floorY, startZ + z)] = Block.WATER;
          data[TerrainGenerator.getIndex(startX + x, floorY + 1, startZ + z)] = Block.WATER;
        }
      }
    }

    const corners = [[0, 0], [size - 1, 0], [0, size - 1], [size - 1, size - 1]];
    for (const [cx, cz] of corners) {
      data[TerrainGenerator.getIndex(startX + cx, floorY + 2, startZ + cz)] = Block.OAK_LOG;
      data[TerrainGenerator.getIndex(startX + cx, floorY + 3, startZ + cz)] = Block.OAK_LOG;
    }

    for (let x = 0; x < size; x++) {
      for (let z = 0; z < size; z++) {
        data[TerrainGenerator.getIndex(startX + x, floorY + 4, startZ + z)] = Block.COBBLESTONE;
      }
    }
    data[TerrainGenerator.getIndex(startX + 2, floorY + 3, startZ + 2)] = Block.LANTERN;
  }

  // Procedural Wheat Farm Plot (5x5)
  private generateWheatFarm(data: Uint8Array, startX: number, floorY: number, startZ: number) {
    if (startX + 5 >= 16 || startZ + 5 >= 16 || floorY + 2 >= TerrainGenerator.CHUNK_HEIGHT) return;

    for (let x = 0; x < 5; x++) {
      for (let z = 0; z < 5; z++) {
        const isBorder = x === 0 || x === 4 || z === 0 || z === 4;
        const isCenterChannel = z === 2;

        if (isBorder) {
          data[TerrainGenerator.getIndex(startX + x, floorY, startZ + z)] = Block.OAK_LOG;
        } else if (isCenterChannel) {
          data[TerrainGenerator.getIndex(startX + x, floorY, startZ + z)] = Block.WATER;
        } else {
          data[TerrainGenerator.getIndex(startX + x, floorY, startZ + z)] = Block.FARMLAND;
          data[TerrainGenerator.getIndex(startX + x, floorY + 1, startZ + z)] = Block.WHEAT_CROP;
        }
      }
    }
  }

  // Continuous cross-chunk Abandoned Mineshaft network
  private generateMineshaftNetwork(data: Uint8Array, chunkX: number, chunkZ: number) {
    // Use continuous mineshaft grid cells (every 6 chunks = 96 blocks) so tunnels continue seamlessly across chunks!
    const period = 6;
    const cellX = Math.floor(chunkX / period);
    const cellZ = Math.floor(chunkZ / period);
    const localCX = ((chunkX % period) + period) % period;
    const localCZ = ((chunkZ % period) + period) % period;

    // Only activate certain cells deterministically, plus guarantee one near spawn (cell 0,0)
    const isCellActive = (cellX === 0 && cellZ === 0) || hash2D(cellX, cellZ, this.seed + 6101) < 0.45;
    if (!isCellActive) return;

    const onNSLine = localCX === 2 && localCZ >= 1 && localCZ <= 4;
    const onEWLine = localCZ === 2 && localCX >= 1 && localCX <= 4;
    if (!onNSLine && !onEWLine) return;

    const floorY = 22;

    if (onNSLine) {
      for (let z = 0; z < 16; z++) {
        for (let x = 7; x <= 9; x++) {
          for (let y = floorY + 1; y <= floorY + 3; y++) {
            data[TerrainGenerator.getIndex(x, y, z)] = Block.AIR;
          }
          if (data[TerrainGenerator.getIndex(x, floorY, z)] !== Block.LAVA) {
            data[TerrainGenerator.getIndex(x, floorY, z)] = (z + x) % 3 === 0 ? Block.COBBLESTONE : Block.OAK_PLANKS;
          }
        }
        if (z % 6 !== 3) {
          data[TerrainGenerator.getIndex(8, floorY + 1, z)] = Block.RAIL;
        }
        if (z === 2 || z === 6 || z === 10 || z === 14) {
          data[TerrainGenerator.getIndex(7, floorY + 1, z)] = Block.OAK_FENCE;
          data[TerrainGenerator.getIndex(7, floorY + 2, z)] = Block.OAK_FENCE;
          data[TerrainGenerator.getIndex(9, floorY + 1, z)] = Block.OAK_FENCE;
          data[TerrainGenerator.getIndex(9, floorY + 2, z)] = Block.OAK_FENCE;
          data[TerrainGenerator.getIndex(7, floorY + 3, z)] = Block.OAK_PLANKS;
          data[TerrainGenerator.getIndex(8, floorY + 3, z)] = Block.OAK_PLANKS;
          data[TerrainGenerator.getIndex(9, floorY + 3, z)] = Block.OAK_PLANKS;
          data[TerrainGenerator.getIndex(8, floorY + 4, z)] = Block.OAK_PLANKS;
          if (z === 6) {
            data[TerrainGenerator.getIndex(7, floorY + 3, z - 1)] = Block.TORCH;
          }
        }
        if (z === 3 || z === 11) data[TerrainGenerator.getIndex(7, floorY + 3, z)] = Block.COBWEB;
        if (z === 1 || z === 9) data[TerrainGenerator.getIndex(9, floorY + 3, z)] = Block.COBWEB;
      }
    }

    if (onEWLine) {
      for (let x = 0; x < 16; x++) {
        if (!onNSLine || x < 7 || x > 9) {
          for (let z = 7; z <= 9; z++) {
            for (let y = floorY + 1; y <= floorY + 3; y++) {
              data[TerrainGenerator.getIndex(x, y, z)] = Block.AIR;
            }
            if (data[TerrainGenerator.getIndex(x, floorY, z)] !== Block.LAVA) {
              data[TerrainGenerator.getIndex(x, floorY, z)] = Block.OAK_PLANKS;
            }
          }
          if (x % 5 !== 2) {
            data[TerrainGenerator.getIndex(x, floorY + 1, 8)] = Block.RAIL;
          }
          if (x === 3 || x === 13) {
            data[TerrainGenerator.getIndex(x, floorY + 1, 7)] = Block.OAK_FENCE;
            data[TerrainGenerator.getIndex(x, floorY + 2, 7)] = Block.OAK_FENCE;
            data[TerrainGenerator.getIndex(x, floorY + 1, 9)] = Block.OAK_FENCE;
            data[TerrainGenerator.getIndex(x, floorY + 2, 9)] = Block.OAK_FENCE;
            data[TerrainGenerator.getIndex(x, floorY + 3, 7)] = Block.OAK_PLANKS;
            data[TerrainGenerator.getIndex(x, floorY + 3, 8)] = Block.OAK_PLANKS;
            data[TerrainGenerator.getIndex(x, floorY + 3, 9)] = Block.OAK_PLANKS;
          }
          if (x === 2 || x === 12) {
            data[TerrainGenerator.getIndex(x, floorY + 3, 7)] = Block.COBWEB;
          }
        }
      }
    }

    // Loot chest alcove at intersection chunk (localCX === 2 && localCZ === 2)
    if (onNSLine && onEWLine) {
      data[TerrainGenerator.getIndex(5, floorY, 8)] = Block.OAK_PLANKS;
      data[TerrainGenerator.getIndex(5, floorY + 1, 8)] = Block.CHEST;
      data[TerrainGenerator.getIndex(5, floorY + 2, 8)] = Block.TORCH;
      data[TerrainGenerator.getIndex(5, floorY + 1, 9)] = Block.COBWEB;
      data[TerrainGenerator.getIndex(6, floorY + 1, 9)] = Block.COBWEB;
      data[TerrainGenerator.getIndex(5, floorY + 1, 7)] = Block.COBBLESTONE;
    }
  }

  // Subterranean cave decorations: stalactites, dripstone accents, exposed ore veins, cavern mushrooms
  private decorateCaveFeatures(data: Uint8Array, startX: number, startZ: number) {
    for (let x = 1; x < 15; x++) {
      for (let z = 1; z < 15; z++) {
        const worldX = startX + x;
        const worldZ = startZ + z;

        for (let y = 2; y <= 44; y++) {
          const b = data[TerrainGenerator.getIndex(x, y, z)];

          if (b === Block.AIR) {
            const above = data[TerrainGenerator.getIndex(x, y + 1, z)];
            const below = data[TerrainGenerator.getIndex(x, y - 1, z)];

            if ((above === Block.STONE || above === Block.DEEPSLATE || above === Block.DRIPSTONE_BLOCK) && y > 10) {
              const dripNoise = this.detailNoise.noise3D(worldX * 0.32 + 80, y * 0.32, worldZ * 0.32 + 80);
              if (dripNoise > 0.64) {
                data[TerrainGenerator.getIndex(x, y, z)] = Block.DRIPSTONE_BLOCK;
                if (dripNoise > 0.80 && y > 12 && data[TerrainGenerator.getIndex(x, y - 1, z)] === Block.AIR) {
                  data[TerrainGenerator.getIndex(x, y - 1, z)] = Block.DRIPSTONE_BLOCK;
                }
              }
            }

            if ((below === Block.STONE || below === Block.DEEPSLATE) && y > 10 && y < 38) {
              const stalagNoise = this.detailNoise.noise3D(worldX * 0.32 - 80, y * 0.32, worldZ * 0.32 - 80);
              if (stalagNoise > 0.68) {
                data[TerrainGenerator.getIndex(x, y, z)] = Block.DRIPSTONE_BLOCK;
              }
            }

            if ((below === Block.STONE || below === Block.DEEPSLATE || below === Block.DIRT || below === Block.GRAVEL) && y >= 8 && y <= 34) {
              const shroomNoise = this.detailNoise.noise3D(worldX * 0.28 + 150, y * 0.28, worldZ * 0.28 + 150);
              if (shroomNoise > 0.72) {
                data[TerrainGenerator.getIndex(x, y, z)] = shroomNoise > 0.84 ? Block.RED_MUSHROOM : Block.BROWN_MUSHROOM;
              }
            }
          } else if ((b === Block.STONE || b === Block.DEEPSLATE) && y >= 6 && y <= 42) {
            const hasAdjacentAir =
              data[TerrainGenerator.getIndex(x + 1, y, z)] === Block.AIR ||
              data[TerrainGenerator.getIndex(x - 1, y, z)] === Block.AIR ||
              data[TerrainGenerator.getIndex(x, y, z + 1)] === Block.AIR ||
              data[TerrainGenerator.getIndex(x, y, z - 1)] === Block.AIR ||
              data[TerrainGenerator.getIndex(x, y + 1, z)] === Block.AIR ||
              data[TerrainGenerator.getIndex(x, y - 1, z)] === Block.AIR;

            if (hasAdjacentAir) {
              const veinNoise = this.detailNoise.noise3D(worldX * 0.22, y * 0.22, worldZ * 0.22);
              if (veinNoise > 0.58) {
                if (y <= 14 && veinNoise > 0.78) {
                  data[TerrainGenerator.getIndex(x, y, z)] = Block.DIAMOND_ORE;
                } else if (y <= 22 && veinNoise > 0.72) {
                  data[TerrainGenerator.getIndex(x, y, z)] = Block.REDSTONE_ORE;
                } else if (y <= 32 && veinNoise > 0.68) {
                  data[TerrainGenerator.getIndex(x, y, z)] = Block.GOLD_ORE;
                } else if (veinNoise > 0.65) {
                  data[TerrainGenerator.getIndex(x, y, z)] = Block.COPPER_ORE;
                } else if (veinNoise > 0.62) {
                  data[TerrainGenerator.getIndex(x, y, z)] = Block.IRON_ORE;
                } else {
                  data[TerrainGenerator.getIndex(x, y, z)] = Block.COAL_ORE;
                }
              }
            }
          }
        }
      }
    }
  }

  // Generate The End dimension: floating central island of End Stone with obsidian pillars & end crystals
  public generateEndChunkData(chunkX: number, chunkZ: number): Uint8Array {
    const data = new Uint8Array(
      TerrainGenerator.CHUNK_WIDTH * TerrainGenerator.CHUNK_HEIGHT * TerrainGenerator.CHUNK_DEPTH
    );

    const startX = chunkX * TerrainGenerator.CHUNK_WIDTH;
    const startZ = chunkZ * TerrainGenerator.CHUNK_DEPTH;

    for (let x = 0; x < 16; x++) {
      for (let z = 0; z < 16; z++) {
        const wx = startX + x;
        const wz = startZ + z;
        const distSq = wx * wx + wz * wz;
        const radius = 42;

        if (distSq > (radius + 4) * (radius + 4)) continue;

        const edgeFade = Math.max(0, 1 - Math.sqrt(distSq) / radius);
        const islandHeight = Math.floor(46 + edgeFade * 8 + this.detailNoise.noise2D(wx * 0.05, wz * 0.05) * 2.5);
        const bottomY = Math.floor(40 + (1 - edgeFade) * 4);

        for (let y = bottomY; y <= islandHeight; y++) {
          if (y >= 0 && y < TerrainGenerator.CHUNK_HEIGHT) {
            data[TerrainGenerator.getIndex(x, y, z)] = Block.END_STONE;
          }
        }
        if (distSq < radius * radius) {
          data[TerrainGenerator.getIndex(x, bottomY, z)] = Block.BEDROCK;
        }
      }
    }

    // Obsidian pillars with End Crystals at ring around (0, 0)
    const pillars = [
      [20, 0, 14], [-20, 0, 16], [0, 20, 15], [0, -20, 17],
      [14, 14, 12], [-14, 14, 18], [14, -14, 13], [-14, -14, 15]
    ];
    for (const [px, pz, ph] of pillars) {
      const baseTop = 52;
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          for (let dy = 0; dy < ph; dy++) {
            this.setChunkBlockIfInBounds(data, startX, startZ, px + dx, baseTop + dy, pz + dz, Block.OBSIDIAN, false);
          }
        }
      }
      this.setChunkBlockIfInBounds(data, startX, startZ, px, baseTop + ph, pz, Block.BEDROCK, false);
      this.setChunkBlockIfInBounds(data, startX, startZ, px, baseTop + ph + 1, pz, Block.END_CRYSTAL, false);
    }

    // Exit portal fountain at center (0, 54, 0)
    if (Math.abs(chunkX) <= 1 && Math.abs(chunkZ) <= 1) {
      for (let dx = -2; dx <= 2; dx++) {
        for (let dz = -2; dz <= 2; dz++) {
          const d = Math.abs(dx) + Math.abs(dz);
          if (d <= 3) {
            this.setChunkBlockIfInBounds(data, startX, startZ, dx, 54, dz, Block.BEDROCK, false);
            if (Math.abs(dx) <= 1 && Math.abs(dz) <= 1) {
              this.setChunkBlockIfInBounds(data, startX, startZ, dx, 55, dz, Block.END_PORTAL, false);
            }
          }
        }
      }
      for (let dy = 55; dy <= 58; dy++) {
        this.setChunkBlockIfInBounds(data, startX, startZ, 0, dy, 0, Block.BEDROCK, false);
      }
      this.setChunkBlockIfInBounds(data, startX, startZ, 1, 57, 0, Block.TORCH, false);
      this.setChunkBlockIfInBounds(data, startX, startZ, -1, 57, 0, Block.TORCH, false);
    }

    return data;
  }

  // Generate cavernous Nether dimension chunk (full CHUNK_HEIGHT height with Basalt columns & Glowstone)
  public generateNetherChunkData(chunkX: number, chunkZ: number): Uint8Array {
    const data = new Uint8Array(
      TerrainGenerator.CHUNK_WIDTH * TerrainGenerator.CHUNK_HEIGHT * TerrainGenerator.CHUNK_DEPTH
    );

    const startX = chunkX * TerrainGenerator.CHUNK_WIDTH;
    const startZ = chunkZ * TerrainGenerator.CHUNK_DEPTH;
    const LAVA_LEVEL = 28;
    const TOP_BEDROCK = TerrainGenerator.CHUNK_HEIGHT - 1;
    const midY = Math.min(84, TerrainGenerator.CHUNK_HEIGHT * 0.45);
    const glowCeilingTop = TOP_BEDROCK - 12;
    const glowCeilingMin = Math.max(48, TOP_BEDROCK - 36);

    for (let x = 0; x < TerrainGenerator.CHUNK_WIDTH; x++) {
      for (let z = 0; z < TerrainGenerator.CHUNK_DEPTH; z++) {
        const worldX = startX + x;
        const worldZ = startZ + z;

        data[TerrainGenerator.getIndex(x, 0, z)] = Block.BEDROCK;
        data[TerrainGenerator.getIndex(x, TOP_BEDROCK, z)] = Block.BEDROCK;
        data[TerrainGenerator.getIndex(x, TOP_BEDROCK - 1, z)] = Block.NETHERRACK;

        for (let y = 1; y < TOP_BEDROCK - 1; y++) {
          const cavernNoise = this.caveNoise.fbm3D(worldX * 0.036, y * 0.045, worldZ * 0.036, 3);
          const midDist = Math.abs(y - midY) / midY;
          const openBias = (1.0 - Math.min(1.0, midDist)) * 0.42;
          const isOpen = cavernNoise + openBias > 0.44;

          if (isOpen) {
            data[TerrainGenerator.getIndex(x, y, z)] = y <= LAVA_LEVEL ? Block.LAVA : Block.AIR;
          } else {
            const oreVal = this.detailNoise.noise3D(worldX * 0.16, y * 0.16, worldZ * 0.16);
            if (oreVal > 0.68 && y > 8 && y < TOP_BEDROCK - 6) {
              data[TerrainGenerator.getIndex(x, y, z)] = Block.NETHER_QUARTZ_ORE;
            } else if (y <= LAVA_LEVEL + 3 && (oreVal < -0.42 || (worldX + worldZ) % 7 === 0)) {
              data[TerrainGenerator.getIndex(x, y, z)] = Block.SOUL_SAND;
            } else if (oreVal < -0.58) {
              data[TerrainGenerator.getIndex(x, y, z)] = Block.BASALT;
            } else {
              data[TerrainGenerator.getIndex(x, y, z)] = Block.NETHERRACK;
            }
          }
        }
      }
    }

    // Glowstone ceiling clusters hanging down
    for (let x = 2; x < 14; x += 3) {
      for (let z = 2; z < 14; z += 3) {
        const worldX = startX + x;
        const worldZ = startZ + z;
        const clusterNoise = this.detailNoise.noise2D(worldX * 0.08, worldZ * 0.08);
        if (clusterNoise > 0.32) {
          for (let gy = glowCeilingTop; gy >= glowCeilingMin; gy--) {
            if (data[TerrainGenerator.getIndex(x, gy + 1, z)] !== Block.AIR &&
                data[TerrainGenerator.getIndex(x, gy, z)] === Block.AIR) {
              data[TerrainGenerator.getIndex(x, gy, z)] = Block.GLOWSTONE;
              if ((x + z) % 2 === 0 && x + 1 < 16) data[TerrainGenerator.getIndex(x + 1, gy, z)] = Block.GLOWSTONE;
              if ((x + z) % 3 === 0 && z + 1 < 16) data[TerrainGenerator.getIndex(x, gy, z + 1)] = Block.GLOWSTONE;
              break;
            }
          }
        }
      }
    }

    // Nether Fortresses (continuous Nether Brick viaducts, Blaze spawner keeps, Wart alcoves & loot chests)
    this.generateNetherFortresses(data, chunkX, chunkZ);

    // Return Portal frame at chunk (0, 0)
    if (chunkX === 0 && chunkZ === 0) {
      const px = 6;
      const py = 36;
      const pz = 6;
      for (let dx = -1; dx <= 4; dx++) {
        for (let dz = -1; dz <= 3; dz++) {
          data[TerrainGenerator.getIndex(px + dx, py - 1, pz + dz)] = Block.NETHER_BRICKS;
          for (let dy = 0; dy <= 4; dy++) {
            data[TerrainGenerator.getIndex(px + dx, py + dy, pz + dz)] = Block.AIR;
          }
        }
      }
      for (let dx = 0; dx < 4; dx++) {
        data[TerrainGenerator.getIndex(px + dx, py, pz)] = Block.OBSIDIAN;
        data[TerrainGenerator.getIndex(px + dx, py + 4, pz)] = Block.OBSIDIAN;
      }
      for (let dy = 1; dy <= 3; dy++) {
        data[TerrainGenerator.getIndex(px, py + dy, pz)] = Block.OBSIDIAN;
        data[TerrainGenerator.getIndex(px + 3, py + dy, pz)] = Block.OBSIDIAN;
        data[TerrainGenerator.getIndex(px + 1, py + dy, pz)] = Block.PORTAL;
        data[TerrainGenerator.getIndex(px + 2, py + dy, pz)] = Block.PORTAL;
      }
    }

    return data;
  }

  // Cross-chunk Underground Monster Dungeons (cobble chamber, center Spawner, corner Chests)
  private generateMonsterDungeons(data: Uint8Array, chunkX: number, chunkZ: number) {
    const startX = chunkX * TerrainGenerator.CHUNK_WIDTH;
    const startZ = chunkZ * TerrainGenerator.CHUNK_DEPTH;

    for (let cx = chunkX - 1; cx <= chunkX + 1; cx++) {
      for (let cz = chunkZ - 1; cz <= chunkZ + 1; cz++) {
        const modX = ((cx % 5) + 5) % 5;
        const modZ = ((cz % 5) + 5) % 5;
        if (modX !== 2 || modZ !== 2) continue;

        const centerX = cx * 16 + 8;
        const centerZ = cz * 16 + 8;
        const baseY = 20 + Math.floor(hash2D(cx, cz, this.seed + 8811) * 14);

        for (let dx = -3; dx <= 3; dx++) {
          for (let dz = -3; dz <= 3; dz++) {
            for (let dy = 0; dy <= 4; dy++) {
              const isBoundaryX = Math.abs(dx) === 3;
              const isBoundaryZ = Math.abs(dz) === 3;
              const isWall = isBoundaryX || isBoundaryZ;
              if (dy === 0 || dy === 4 || isWall) {
                const isMossyAccent = ((cx * 7 + dx * 3 + dy + dz * 5) & 3) === 0;
                const block = isMossyAccent ? Block.STONE : Block.COBBLESTONE;
                this.setChunkBlockIfInBounds(data, startX, startZ, centerX + dx, baseY + dy, centerZ + dz, block, false);
              } else {
                this.setChunkBlockIfInBounds(data, startX, startZ, centerX + dx, baseY + dy, centerZ + dz, Block.AIR, false);
              }
            }
          }
        }

        // Center Monster Spawner + loot chests + dungeon torches
        this.setChunkBlockIfInBounds(data, startX, startZ, centerX, baseY + 1, centerZ, Block.SPAWNER, false);
        this.setChunkBlockIfInBounds(data, startX, startZ, centerX - 2, baseY + 1, centerZ - 2, Block.CHEST, false);
        this.setChunkBlockIfInBounds(data, startX, startZ, centerX + 2, baseY + 1, centerZ + 2, Block.CHEST, false);
        this.setChunkBlockIfInBounds(data, startX, startZ, centerX - 2, baseY + 2, centerZ + 2, Block.TORCH, false);
        this.setChunkBlockIfInBounds(data, startX, startZ, centerX + 2, baseY + 2, centerZ - 2, Block.TORCH, false);
      }
    }
  }

  // Cross-chunk Sandstone Desert Temples with Terracotta emblem & hidden 4-chest treasure vault
  private generateDesertTemples(data: Uint8Array, chunkX: number, chunkZ: number) {
    const startX = chunkX * TerrainGenerator.CHUNK_WIDTH;
    const startZ = chunkZ * TerrainGenerator.CHUNK_DEPTH;

    for (let cx = chunkX - 1; cx <= chunkX + 1; cx++) {
      for (let cz = chunkZ - 1; cz <= chunkZ + 1; cz++) {
        if (Math.abs(cx) < 2 && Math.abs(cz) < 2) continue;
        const modX = ((cx % 8) + 8) % 8;
        const modZ = ((cz % 8) + 8) % 8;
        if (modX !== 3 || modZ !== 3) continue;

        const centerX = cx * 16 + 8;
        const centerZ = cz * 16 + 8;
        if (this.getBiome(centerX, centerZ) !== BiomeType.DESERT) continue;

        const surfaceY = this.getHeight(centerX, centerZ);
        if (surfaceY < TerrainGenerator.SEA_LEVEL + 2 || surfaceY >= TerrainGenerator.CHUNK_HEIGHT - 18) continue;

        const floorY = surfaceY;

        // Solid foundation + outer sandstone enclosure (13x13 pyramid stepped inward)
        for (let dx = -6; dx <= 6; dx++) {
          for (let dz = -6; dz <= 6; dz++) {
            for (let yOff = -8; yOff <= 0; yOff++) {
              this.setChunkBlockIfInBounds(data, startX, startZ, centerX + dx, floorY + yOff, centerZ + dz, Block.SANDSTONE, false);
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
                this.setChunkBlockIfInBounds(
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
                this.setChunkBlockIfInBounds(data, startX, startZ, centerX + dx, py, centerZ + dz, Block.AIR, false);
              }
            }
          }
        }

        // Front archway doorway
        for (let dy = 1; dy <= 3; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            this.setChunkBlockIfInBounds(data, startX, startZ, centerX + dx, floorY + dy, centerZ + 6, Block.AIR, false);
          }
        }

        // Subterranean treasure vault below center Terracotta capstone
        this.setChunkBlockIfInBounds(data, startX, startZ, centerX, floorY, centerZ, Block.TERRACOTTA, false);
        this.setChunkBlockIfInBounds(data, startX, startZ, centerX + 1, floorY, centerZ, Block.TERRACOTTA, false);
        this.setChunkBlockIfInBounds(data, startX, startZ, centerX - 1, floorY, centerZ, Block.TERRACOTTA, false);
        this.setChunkBlockIfInBounds(data, startX, startZ, centerX, floorY, centerZ + 1, Block.TERRACOTTA, false);
        this.setChunkBlockIfInBounds(data, startX, startZ, centerX, floorY, centerZ - 1, Block.TERRACOTTA, false);

        for (let vy = floorY - 6; vy <= floorY - 1; vy++) {
          for (let dx = -2; dx <= 2; dx++) {
            for (let dz = -2; dz <= 2; dz++) {
              this.setChunkBlockIfInBounds(data, startX, startZ, centerX + dx, vy, centerZ + dz, Block.AIR, false);
            }
          }
        }
        const vaultY = floorY - 6;
        this.setChunkBlockIfInBounds(data, startX, startZ, centerX, vaultY, centerZ, Block.TNT, false);
        this.setChunkBlockIfInBounds(data, startX, startZ, centerX + 2, vaultY, centerZ, Block.CHEST, false);
        this.setChunkBlockIfInBounds(data, startX, startZ, centerX - 2, vaultY, centerZ, Block.CHEST, false);
        this.setChunkBlockIfInBounds(data, startX, startZ, centerX, vaultY, centerZ + 2, Block.CHEST, false);
        this.setChunkBlockIfInBounds(data, startX, startZ, centerX, vaultY, centerZ - 2, Block.CHEST, false);
        this.setChunkBlockIfInBounds(data, startX, startZ, centerX + 1, floorY + 2, centerZ + 5, Block.TORCH, false);
        this.setChunkBlockIfInBounds(data, startX, startZ, centerX - 1, floorY + 2, centerZ + 5, Block.TORCH, false);
      }
    }
  }

  // Deterministic cross-chunk Nether Fortresses (viaduct bridges, Blaze Spawner keep, Nether Wart alcove & chests)
  private generateNetherFortresses(data: Uint8Array, chunkX: number, chunkZ: number) {
    const regionX = Math.floor(chunkX / 6);
    const regionZ = Math.floor(chunkZ / 6);
    const isNearOrigin = regionX === 0 && regionZ === 0;
    if (!isNearOrigin && hash2D(regionX, regionZ, this.seed + 9173) > 0.55) {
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
          data[TerrainGenerator.getIndex(x, BRIDGE_Y, z)] = Block.NETHER_BRICKS;
          for (let dy = 1; dy <= 5; dy++) {
            data[TerrainGenerator.getIndex(x, BRIDGE_Y + dy, z)] = Block.AIR;
          }
          if (x === 5 || x === 11) {
            data[TerrainGenerator.getIndex(x, BRIDGE_Y + 1, z)] = Block.NETHER_BRICK_FENCE;
          }
        }
      }
      // Massive support arches down into magma/netherrack
      if (localCZ % 2 === 0) {
        for (let py = 16; py < BRIDGE_Y; py++) {
          for (const px of [5, 6, 10, 11]) {
            data[TerrainGenerator.getIndex(px, py, 7)] = Block.NETHER_BRICKS;
            data[TerrainGenerator.getIndex(px, py, 8)] = Block.NETHER_BRICKS;
          }
        }
      }
    }

    if (onEWBridge) {
      for (let x = 0; x < 16; x++) {
        for (let z = 5; z <= 11; z++) {
          data[TerrainGenerator.getIndex(x, BRIDGE_Y, z)] = Block.NETHER_BRICKS;
          for (let dy = 1; dy <= 5; dy++) {
            data[TerrainGenerator.getIndex(x, BRIDGE_Y + dy, z)] = Block.AIR;
          }
          if (z === 5 || z === 11) {
            data[TerrainGenerator.getIndex(x, BRIDGE_Y + 1, z)] = Block.NETHER_BRICK_FENCE;
          }
        }
      }
      if (localCX % 2 === 0) {
        for (let py = 16; py < BRIDGE_Y; py++) {
          for (const pz of [5, 6, 10, 11]) {
            data[TerrainGenerator.getIndex(7, py, pz)] = Block.NETHER_BRICKS;
            data[TerrainGenerator.getIndex(8, py, pz)] = Block.NETHER_BRICKS;
          }
        }
      }
    }

    // Fortress Intersection Keep: Blaze Spawner Arena + Nether Wart Alcove + Fortress Chests
    if (onNSBridge && onEWBridge) {
      for (let x = 2; x <= 13; x++) {
        for (let z = 2; z <= 13; z++) {
          data[TerrainGenerator.getIndex(x, BRIDGE_Y, z)] = Block.NETHER_BRICKS;
          for (let dy = 1; dy <= 6; dy++) {
            data[TerrainGenerator.getIndex(x, BRIDGE_Y + dy, z)] = Block.AIR;
          }
          const isRim = x === 2 || x === 13 || z === 2 || z === 13;
          if (isRim && !(x >= 6 && x <= 10) && !(z >= 6 && z <= 10)) {
            data[TerrainGenerator.getIndex(x, BRIDGE_Y + 1, z)] = Block.NETHER_BRICK_FENCE;
          }
        }
      }

      // Central Blaze Spawner dais
      for (let x = 6; x <= 10; x++) {
        for (let z = 6; z <= 10; z++) {
          data[TerrainGenerator.getIndex(x, BRIDGE_Y + 1, z)] = Block.NETHER_BRICKS;
        }
      }
      data[TerrainGenerator.getIndex(8, BRIDGE_Y + 2, 8)] = Block.SPAWNER;

      // Soul Sand & Nether Wart garden corner
      for (let x = 3; x <= 4; x++) {
        for (let z = 11; z <= 12; z++) {
          data[TerrainGenerator.getIndex(x, BRIDGE_Y, z)] = Block.SOUL_SAND;
          data[TerrainGenerator.getIndex(x, BRIDGE_Y + 1, z)] = Block.NETHER_WART_BLOCK;
        }
      }

      // Fortress Treasure Chests
      data[TerrainGenerator.getIndex(3, BRIDGE_Y + 1, 3)] = Block.CHEST;
      data[TerrainGenerator.getIndex(12, BRIDGE_Y + 1, 3)] = Block.CHEST;
    }
  }

  // Generate a full thriving village settlement at spawn chunk (1, 0)
  public generateSpawnVillage(data: Uint8Array, floorY: number) {
    for (let x = 0; x < 16; x++) {
      for (let z = 0; z < 16; z++) {
        for (let y = floorY + 1; y < Math.min(floorY + 10, TerrainGenerator.CHUNK_HEIGHT); y++) {
          data[TerrainGenerator.getIndex(x, y, z)] = Block.AIR;
        }
        for (let y = Math.max(1, floorY - 6); y <= floorY; y++) {
          data[TerrainGenerator.getIndex(x, y, z)] = y === floorY ? Block.GRASS : Block.DIRT;
        }
      }
    }

    for (let i = 0; i < 16; i++) {
      data[TerrainGenerator.getIndex(7, floorY, i)] = Block.GRAVEL;
      data[TerrainGenerator.getIndex(8, floorY, i)] = Block.GRAVEL;
      data[TerrainGenerator.getIndex(i, floorY, 7)] = Block.GRAVEL;
      data[TerrainGenerator.getIndex(i, floorY, 8)] = Block.GRAVEL;
    }

    // Warm lanterns & campfires at village plaza
    const lamps = [[6, 6], [9, 6], [6, 9], [9, 9]];
    for (const [lx, lz] of lamps) {
      data[TerrainGenerator.getIndex(lx, floorY + 1, lz)] = Block.OAK_FENCE;
      data[TerrainGenerator.getIndex(lx, floorY + 2, lz)] = Block.OAK_FENCE;
      data[TerrainGenerator.getIndex(lx, floorY + 3, lz)] = Block.LANTERN;
    }
    data[TerrainGenerator.getIndex(7, floorY + 1, 8)] = Block.CAMPFIRE;

    this.generateVillageCottage(data, 1, floorY, 1);
    this.generateVillageWell(data, 10, floorY, 1);
    this.generateWheatFarm(data, 1, floorY, 10);
    this.generateBlacksmith(data, 10, floorY, 10);
  }
}
