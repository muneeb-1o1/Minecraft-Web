import { PerlinNoise, hash2D, hash3D } from './Noise';
import { Block } from './BlockTypes';
import { CHUNK_WIDTH, CHUNK_HEIGHT, CHUNK_DEPTH } from './WorldConstants';
import {
  StructureGenContext,
  decorateCaveFeatures,
  generateAmethystGeodes,
  generateDesertTemples,
  generateMineshaftNetwork,
  generateMonsterDungeons,
  generateNetherFortresses,
  generateSpawnVillage as generateSpawnVillageStructure,
  stampCherryTree,
  stampDesertOasis,
  stampJungleTree,
  stampOakOrBirchTree,
  stampSavannaTree,
  stampSpruceTree,
  stampSwampTree,
} from './StructureGenerator';

export { CHUNK_WIDTH, CHUNK_HEIGHT, CHUNK_DEPTH } from './WorldConstants';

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
  public static readonly CHUNK_WIDTH = CHUNK_WIDTH;
  public static readonly CHUNK_DEPTH = CHUNK_DEPTH;
  public static readonly CHUNK_HEIGHT = CHUNK_HEIGHT;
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
  private readonly structureCtx: StructureGenContext;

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

    const self = this;
    this.structureCtx = {
      get seed() {
        return self.seed;
      },
      chunkWidth: TerrainGenerator.CHUNK_WIDTH,
      chunkDepth: TerrainGenerator.CHUNK_DEPTH,
      chunkHeight: TerrainGenerator.CHUNK_HEIGHT,
      seaLevel: TerrainGenerator.SEA_LEVEL,
      getIndex: (x, y, z) => TerrainGenerator.getIndex(x, y, z),
      setChunkBlockIfInBounds: (data, chunkStartX, chunkStartZ, wx, wy, wz, block, onlyIfAir) =>
        this.setChunkBlockIfInBounds(data, chunkStartX, chunkStartZ, wx, wy, wz, block, onlyIfAir),
      detailNoise3D: (x, y, z) => this.detailNoise.noise3D(x, y, z),
      getHeight: (wx, wz) => this.getHeight(wx, wz),
      isDesertAt: (wx, wz) => this.getBiome(wx, wz) === BiomeType.DESERT,
    };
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
    generateAmethystGeodes(this.structureCtx, data, chunkX, chunkZ);
    decorateCaveFeatures(this.structureCtx, data, startX, startZ);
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
      generateSpawnVillageStructure(this.structureCtx, data, vFloor);
      return;
    }

    // 2. Abandoned Mineshafts (deterministic across chunk boundaries via continuous corridor grid)
    generateMineshaftNetwork(this.structureCtx, data, chunkX, chunkZ);

    // 2b. Underground Monster Dungeons & Desert Temples (deterministic cross-chunk structures)
    generateMonsterDungeons(this.structureCtx, data, chunkX, chunkZ);
    generateDesertTemples(this.structureCtx, data, chunkX, chunkZ);

    // 3. Desert Palm Oasis (cross-chunk deterministic at sparse desert cells)
    for (let wx = startX - 5; wx < startX + 21; wx++) {
      for (let wz = startZ - 5; wz < startZ + 21; wz++) {
        if ((wx & 7) !== 3 || (wz & 7) !== 5) continue;
        if (hash2D(wx, wz, this.seed + 5511) > 0.035) continue;
        const b = this.getBiome(wx, wz);
        if (b !== BiomeType.DESERT) continue;
        const sy = this.getHeight(wx, wz);
        if (sy <= TerrainGenerator.SEA_LEVEL || sy >= TerrainGenerator.CHUNK_HEIGHT - 14) continue;
        stampDesertOasis(this.structureCtx, data, startX, startZ, wx, sy, wz);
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
          stampCherryTree(this.structureCtx, data, startX, startZ, wx, baseY + 1, wz);
        } else if (biome === BiomeType.SNOWY_TAIGA) {
          stampSpruceTree(this.structureCtx, data, startX, startZ, wx, baseY + 1, wz);
        } else if (biome === BiomeType.JUNGLE) {
          stampJungleTree(this.structureCtx, data, startX, startZ, wx, baseY + 1, wz);
        } else if (biome === BiomeType.SAVANNA) {
          stampSavannaTree(this.structureCtx, data, startX, startZ, wx, baseY + 1, wz);
        } else if (biome === BiomeType.SWAMP) {
          stampSwampTree(this.structureCtx, data, startX, startZ, wx, baseY + 1, wz);
        } else {
          const isBirch = hash2D(wx, wz, this.seed + 2401) > 0.72;
          stampOakOrBirchTree(this.structureCtx, data, startX, startZ, wx, baseY + 1, wz, isBirch);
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
    generateNetherFortresses(this.structureCtx, data, chunkX, chunkZ);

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

  public generateSpawnVillage(data: Uint8Array, floorY: number) {
    generateSpawnVillageStructure(this.structureCtx, data, floorY);
  }
}
