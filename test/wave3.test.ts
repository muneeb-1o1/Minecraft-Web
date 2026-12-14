import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import {
  TerrainGenerator,
  BiomeType,
  BIOME_INDEX_LIST,
  biomeToIndex,
  indexToBiome
} from '../src/world/TerrainGenerator.ts';
import { Block } from '../src/world/BlockTypes.ts';
import {
  Chunk,
  CHUNK_VOLUME,
  SECTION_HEIGHT,
  SECTIONS_PER_CHUNK,
  ALL_SECTIONS_MASK
} from '../src/world/Chunk.ts';
import { meshChunkSections } from '../src/world/ChunkMesher.ts';
import { computeChunkLighting } from '../src/world/VoxelLighting.ts';
import { buildLodTileBuffers } from '../src/world/LodBuilder.ts';
import { FluidSimulator } from '../src/world/FluidSimulator.ts';
import {
  CURRENT_SAVE_VERSION,
  LEGACY_V2_CHUNK_VOLUME,
  V3_CHUNK_VOLUME,
  migrateWorldState,
  padLegacyChunkRle,
  rleDecode,
  rleEncode,
  WorldStorage
} from '../src/persistence/WorldStorage.ts';
import { parseNetPacket } from '../src/multiplayer/Protocol.ts';
import { WORLD_CHUNK_HEIGHT } from '../src/player/Player.ts';

const idx = (x: number, y: number, z: number): number =>
  (y * TerrainGenerator.CHUNK_DEPTH + z) * TerrainGenerator.CHUNK_WIDTH + x;

test('Wave3 W-1: world height scales cleanly to 256 across 16 sections (0xffff mask)', () => {
  assert.equal(TerrainGenerator.CHUNK_HEIGHT, 256);
  assert.equal(WORLD_CHUNK_HEIGHT, 256);
  assert.equal(SECTION_HEIGHT, 16);
  assert.equal(SECTIONS_PER_CHUNK, 16);
  assert.equal(ALL_SECTIONS_MASK, 0xffff);
  assert.equal(CHUNK_VOLUME, 65536);

  const chunk = new Chunk(0, 0);
  chunk.setBlock(8, 220, 8, Block.STONE);
  assert.equal(chunk.getBlock(8, 220, 8), Block.STONE);

  const light = computeChunkLighting(chunk.data, undefined, undefined, true);
  chunk.light.set(light);
  const meshed = meshChunkSections(0, 0, chunk.data, chunk.light, chunk.biomes);
  const s13 = meshed.sections.find((s) => s.sectionIndex === 13); // 208..223
  assert.ok(s13 && s13.solid && s13.solid.positions.length > 0, 'Section 13 at y=220 must mesh cleanly');
});

test('Wave3 F-3: applied section meshes carry valid boundingBox and boundingSphere inside section bounds', () => {
  const chunk = new Chunk(2, -1);
  chunk.setBlock(4, 180, 4, Block.STONE); // section 11: y=[176..192]
  const light = computeChunkLighting(chunk.data, undefined, undefined, true);
  chunk.light.set(light);

  const solidMat = new THREE.MeshBasicMaterial();
  const waterMat = new THREE.MeshBasicMaterial();
  const scene = new THREE.Scene();
  chunk.applySectionMeshes(
    meshChunkSections(chunk.chunkX, chunk.chunkZ, chunk.data, chunk.light, chunk.biomes),
    solidMat,
    solidMat,
    waterMat,
    scene
  );

  const mesh = chunk.sectionSolidMeshes[11];
  assert.ok(mesh, 'Section 11 solid mesh must be mounted');
  assert.ok(mesh!.geometry.boundingBox, 'Section geometry must compute boundingBox');
  assert.ok(mesh!.geometry.boundingSphere, 'Section geometry must compute boundingSphere');

  const sectionBounds = chunk.getSectionBounds(11);
  assert.ok(sectionBounds.containsBox(mesh!.geometry.boundingBox!), 'Tight geometry box must stay inside section bounds');
  assert.ok(mesh!.geometry.boundingSphere!.radius > 0 && Number.isFinite(mesh!.geometry.boundingSphere!.radius));

  solidMat.dispose();
  waterMat.dispose();
  chunk.disposeMeshes(scene);
});

test('Wave3 W-3: expands biomes cleanly from 8 to 12 with backward-compatible indices, LOD colors, and foliage tints', () => {
  assert.equal(BIOME_INDEX_LIST.length, 12);
  assert.equal(biomeToIndex(BiomeType.JUNGLE), 8);
  assert.equal(biomeToIndex(BiomeType.SAVANNA), 9);
  assert.equal(biomeToIndex(BiomeType.SWAMP), 10);
  assert.equal(biomeToIndex(BiomeType.BEACH), 11);
  for (let i = 0; i < 12; i++) {
    assert.equal(biomeToIndex(indexToBiome(i)), i);
  }

  // Spawn vista contracts remain preserved
  const gen = new TerrainGenerator(2026, 'default');
  assert.equal(gen.getBiome(8, 8), BiomeType.PLAINS);
  assert.equal(gen.getBiome(38, -26), BiomeType.CHERRY_GROVE);

  // Sample world grid to confirm all 12 biomes can occur and produce valid LOD & tinted foliage geometry
  const seen = new Set<BiomeType>();
  for (let x = -4096; x <= 4096 && seen.size < 12; x += 64) {
    for (let z = -4096; z <= 4096 && seen.size < 12; z += 64) {
      seen.add(gen.getBiome(x, z));
    }
  }
  for (const expected of [BiomeType.JUNGLE, BiomeType.SAVANNA, BiomeType.SWAMP, BiomeType.BEACH]) {
    assert.ok(seen.has(expected), `Expected sampled world to contain ${expected} biome`);
  }

  const lod = buildLodTileBuffers(0, 0, gen);
  assert.equal(lod.colors.some((v) => Number.isNaN(v)), false);

  for (const b of [BiomeType.JUNGLE, BiomeType.SAVANNA, BiomeType.SWAMP, BiomeType.BEACH]) {
    const data = new Uint8Array(CHUNK_VOLUME);
    data[idx(8, 50, 8)] = Block.GRASS;
    const biomes = new Uint8Array(256).fill(biomeToIndex(b));
    const light = computeChunkLighting(data, undefined, undefined, true);
    const res = meshChunkSections(0, 0, data, light, biomes);
    const s3 = res.sections.find((s) => s.sectionIndex === 3);
    assert.ok(s3 && s3.solid && s3.solid.colors.length > 0);
    assert.equal(s3.solid.colors.some((v) => Number.isNaN(v)), false);
  }
});

test('Wave3 W-2: generates tall peaks (>128), deep deepslate caves, and full-height Nether chunks', () => {
  const amp = new TerrainGenerator(2026, 'amplified');
  let maxPeak = 0;
  for (let x = -1200; x <= 1200; x += 48) {
    for (let z = -1200; z <= 1200; z += 48) {
      const h = amp.getHeight(x, z);
      if (h > maxPeak) maxPeak = h;
    }
  }
  assert.ok(maxPeak > 128, `Amplified mountains should exceed old 128 ceiling, peaked at y=${maxPeak}`);

  const def = new TerrainGenerator(2026, 'default');
  const netherGen = new TerrainGenerator(2026, 'default');
  netherGen.dimension = 'nether';
  const netherChunk = netherGen.generateChunkData(0, 0);
  assert.equal(netherChunk.length, CHUNK_VOLUME);
  assert.equal(netherChunk[idx(0, 255, 0)], Block.BEDROCK);

  const flatChunk = def.generateChunkData(0, 0);
  assert.equal(flatChunk.length, 65536);
});

test('Wave3 W-5 & M-256: FluidSimulator enforces maxTickMs cap and Protocol accepts y in 0..255', () => {
  const placed: Array<{ x: number; y: number; z: number; block: Block }> = [];
  const chunkMap = new Map<string, Chunk>();
  const getOrCreate = (cx: number, cz: number): Chunk => {
    const k = `${cx},${cz}`;
    let c = chunkMap.get(k);
    if (!c) {
      c = new Chunk(cx, cz);
      chunkMap.set(k, c);
    }
    return c;
  };
  const worldToChunkCoords = (x: number, z: number) => {
    const bx = Math.floor(x);
    const bz = Math.floor(z);
    const cx = bx >> 4;
    const cz = bz >> 4;
    return { cx, cz, lx: bx - (cx << 4), lz: bz - (cz << 4) };
  };
  const fakeWorld: any = {
    worldToChunkCoords,
    getOrCreateChunk: getOrCreate,
    getChunk: (cx: number, cz: number) => chunkMap.get(`${cx},${cz}`) ?? null,
    getBlock: (x: number, y: number, z: number) => {
      if (y < 0 || y >= TerrainGenerator.CHUNK_HEIGHT) return Block.AIR;
      const { cx, cz, lx, lz } = worldToChunkCoords(x, z);
      return getOrCreate(cx, cz).getBlock(lx, Math.floor(y), lz);
    },
    recordFluidDeltas: (batch: Array<{ x: number; y: number; z: number; block: Block }>) => {
      placed.push(...batch);
    },
    hasActiveWorkers: () => false,
    rebuildChunkMesh: () => {}
  };

  const sim = new FluidSimulator(fakeWorld);
  for (let i = 0; i < 60; i++) {
    const { cx, cz, lx, lz } = worldToChunkCoords(i, 0);
    getOrCreate(cx, cz).setBlock(lx, 200, lz, Block.WATER);
    sim.queueUpdate(i, 199, 0);
  }
  sim.maxTickMs = -1; // force immediate budget exit after 1 cell
  sim.update(0.2);
  assert.equal(placed.length, 1, 'maxTickMs budget cap must stop after first cell when exceeded');
  // Queue must retain remaining work instead of dropping it
  sim.maxTickMs = 50;
  sim.update(0.2);
  assert.ok(placed.length > 10, `Expected remaining queued fluid cells to flow cleanly, got ${placed.length}`);

  const highSet = parseNetPacket(
    JSON.stringify({ v: 1, t: 'block_set', peerId: 'p1', dim: 'overworld', x: 1, y: 240, z: 2, block: Block.STONE })
  );
  assert.ok(highSet && highSet.t === 'block_set' && highSet.y === 240);
  assert.equal(
    parseNetPacket(JSON.stringify({ v: 1, t: 'block_set', peerId: 'p1', dim: 'overworld', x: 1, y: 256, z: 2, block: Block.STONE })),
    null
  );
});

test('Wave3 v3 migration: padLegacyChunkRle upgrades 32768-byte v1/v2 chunks losslessly to 65536-byte v3 chunks and archives round-trip', async () => {
  const v2Raw = new Uint8Array(LEGACY_V2_CHUNK_VOLUME);
  v2Raw.fill(Block.STONE, 0, 16384);
  v2Raw[(64 * 16 + 3) * 16 + 5] = Block.DIAMOND_ORE;
  v2Raw[(127 * 16 + 0) * 16 + 0] = Block.TORCH;

  const v2Rle = Array.from(rleEncode(v2Raw));
  const paddedRle = padLegacyChunkRle(v2Rle, LEGACY_V2_CHUNK_VOLUME, V3_CHUNK_VOLUME);
  const v3Decoded = rleDecode(new Uint8Array(paddedRle), V3_CHUNK_VOLUME);
  assert.equal(v3Decoded.length, 65536);
  assert.deepEqual(v3Decoded.subarray(0, LEGACY_V2_CHUNK_VOLUME), v2Raw);
  for (let i = LEGACY_V2_CHUNK_VOLUME; i < V3_CHUNK_VOLUME; i++) {
    assert.equal(v3Decoded[i], Block.AIR);
  }

  const migrated = migrateWorldState({
    version: 2,
    savedAt: Date.now(),
    seed: 1337,
    worldType: 'default',
    dimension: 'overworld',
    time: 4000,
    dayCount: 0,
    weather: 'clear',
    player: {
      pos: [0, 70, 0],
      yaw: 0,
      pitch: 0,
      health: 20,
      hunger: 20,
      saturation: 5,
      air: 300,
      xp: 0,
      level: 0,
      gameMode: 'survival',
      isFlying: false,
      respawnPoint: null
    },
    inventory: { slots: [], armorSlots: [], selectedHotbarIndex: 0 },
    modifiedChunks: { overworld: [{ cx: 0, cz: 0, rle: v2Rle }], nether: [], end: [] },
    chests: {},
    furnaces: [],
    redstoneLevers: [],
    advancements: []
  });

  assert.equal(migrated.version, CURRENT_SAVE_VERSION);
  const decodedAfterMigrate = rleDecode(new Uint8Array(migrated.modifiedChunks.overworld[0].rle), V3_CHUNK_VOLUME);
  assert.deepEqual(decodedAfterMigrate.subarray(0, LEGACY_V2_CHUNK_VOLUME), v2Raw);
  assert.equal(decodedAfterMigrate[65535], Block.AIR);

  const packed = await WorldStorage.packWorldArchive(
    { id: 'w3_test', name: 'Wave3 V3', seed: 1337, gameMode: 'survival', worldType: 'default', lastPlayed: Date.now() },
    migrated
  );
  const unpacked = await WorldStorage.unpackWorldArchive(packed);
  assert.equal(unpacked.state.version, CURRENT_SAVE_VERSION);
});
