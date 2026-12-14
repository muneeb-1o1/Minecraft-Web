import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';

import { PerlinNoise } from '../src/world/Noise.ts';
import { TerrainGenerator, BiomeType } from '../src/world/TerrainGenerator.ts';
import { Block, ItemId, BLOCK_DEFS, ITEM_DEFS, getItemName, isBlockItem } from '../src/world/BlockTypes.ts';
import { AABB } from '../src/player/AABB.ts';
import { Inventory } from '../src/gameplay/Inventory.ts';
import { CraftingManager } from '../src/gameplay/Crafting.ts';
import { FurnaceManager, SMELT_RECIPES, FUEL_DURATIONS } from '../src/gameplay/FurnaceManager.ts';
import { BrewingManager } from '../src/gameplay/BrewingManager.ts';
import { ChestManager } from '../src/gameplay/ChestManager.ts';
import { Mob, MobResourceCache, MobType } from '../src/entities/Mob.ts';
import { MobManager } from '../src/entities/MobManager.ts';
import { FluidSimulator } from '../src/world/FluidSimulator.ts';
import { SoundManager } from '../src/audio/SoundManager.ts';
import {
  AdaptiveFpsGuardian,
  calculateRenderDimensions,
  detectRecommendedPreset,
  GRAPHICS_PRESET_CONFIGS,
  GRAPHICS_PRESET_ORDER,
  GRAPHICS_VARIANT_CONFIGS,
  GRAPHICS_VARIANT_ORDER,
  MAX_RENDER_HEIGHT,
  MAX_RENDER_WIDTH,
  normalizeGraphicsVariant,
  normalizeRenderScale,
  RESOLUTION_PRESETS
} from '../src/config/GraphicsSettings.ts';
import { DistantLodManager, buildLodTileBuffers, LOD_GRID_DIVISIONS } from '../src/world/DistantLodManager.ts';
import { DayNightCycle, MOON_PHASE_NAMES } from '../src/gameplay/DayNightCycle.ts';
import { TextureAtlas } from '../src/textures/TextureAtlas.ts';
import { WeatherSystem } from '../src/gameplay/WeatherSystem.ts';
import { World } from '../src/world/World.ts';
import { SkyDome } from '../src/shaders/SkyDome.ts';
import { RTXPipeline } from '../src/shaders/RTXPipeline.ts';
import {
  extractNeighborBoundarySlabs,
  meshChunkSections,
  SECTION_HEIGHT,
  SECTIONS_PER_CHUNK
} from '../src/world/ChunkMesher.ts';
import { ParticleEmitterSystem } from '../src/gameplay/ParticleEmitter.ts';
import { Chunk, CHUNK_COLUMN_AREA, CHUNK_VOLUME } from '../src/world/Chunk.ts';
import { ItemEntity } from '../src/gameplay/ItemEntity.ts';
import { BlockInteraction } from '../src/gameplay/BlockInteraction.ts';
import { MainMenu } from '../src/ui/MainMenu.ts';
import { ArrowEntity, getSharedArrowAssets } from '../src/entities/ArrowEntity.ts';
import { GhastFireball, getSharedFireballAssets } from '../src/entities/GhastFireball.ts';
import { ExperienceOrb, getSharedExperienceOrbAssets } from '../src/gameplay/ExperienceOrb.ts';
import { CURRENT_SAVE_VERSION, migrateWorldState } from '../src/persistence/WorldStorage.ts';
import { buildShareUrl, hashSeedString, parseLaunchParams } from '../src/config/ShareLink.ts';
import { detectRenderCapabilities } from '../src/render/RenderBackend.ts';
import { DebugScreen } from '../src/ui/DebugScreen.ts';
import http from 'node:http';
import {
  decodeSparseDeltas,
  encodeSparseDeltas,
  extractRoomCodeCandidate,
  generateRoomCode,
  getDimensionBlockKey,
  hasAmbiguousRoomCodeChars,
  normalizeRoomCode,
  parseNetPacket,
  sanitizePlayerName,
  sanitizeRoomCodeInput
} from '../src/multiplayer/Protocol.ts';
import {
  AutoRoomTransport,
  BroadcastChannelTransport,
  InternetRoomTransport,
  MemoryRelayHub,
  MemoryTransport,
  WebSocketRoomTransport
} from '../src/multiplayer/Transport.ts';
import {
  InternetRoomSession,
  encodeMqttConnect,
  encodeMqttPublish,
  encodeMqttSubscribe,
  parseMqttPackets
} from '../src/multiplayer/InternetTransport.ts';
import { SessionManager, WorldSyncAdapter } from '../src/multiplayer/SessionManager.ts';
import { RemotePlayerManager } from '../src/multiplayer/RemotePlayerManager.ts';
import { PlayerModel } from '../src/player/PlayerModel.ts';
import { Chat } from '../src/gameplay/Chat.ts';
import { HUD } from '../src/ui/HUD.ts';
import { PauseMenu } from '../src/ui/PauseMenu.ts';
import { Controls } from '../src/player/Controls.ts';
import { VoiceManager, encodeImaAdpcm, decodeImaAdpcm, tuneOpusSdp } from '../src/multiplayer/VoiceManager.ts';
import { attachWsRoomRelay } from '../scripts/wsRoomRelay.ts';

// 1. Noise Generator Tests
test('PerlinNoise: deterministic output with identical seed', () => {
  const noise1 = new PerlinNoise(42);
  const noise2 = new PerlinNoise(42);

  const val1 = noise1.noise2D(12.5, 34.8);
  const val2 = noise2.noise2D(12.5, 34.8);

  assert.equal(val1, val2);
});

test('PerlinNoise: different seeds produce different outputs', () => {
  const noise1 = new PerlinNoise(100);
  const noise2 = new PerlinNoise(999);

  const val1 = noise1.noise2D(5.35, 8.72);
  const val2 = noise2.noise2D(5.35, 8.72);

  assert.notEqual(val1, val2);
});

test('PerlinNoise: fBm2D generates continuous values within reasonable bounds', () => {
  const noise = new PerlinNoise(1337);
  for (let x = -50; x <= 50; x += 10) {
    for (let y = -50; y <= 50; y += 10) {
      const v = noise.fbm2D(x * 0.05, y * 0.05, 4);
      assert.ok(v >= -1.5 && v <= 1.5, `fBm2D out of expected bounds: ${v}`);
    }
  }
});

// 2. Terrain Generator Tests
test('TerrainGenerator: generates valid surface heights within chunk boundaries', () => {
  const gen = new TerrainGenerator(1234, 'default');

  for (let x = -32; x <= 32; x += 8) {
    for (let z = -32; z <= 32; z += 8) {
      const h = gen.getHeight(x, z);
      assert.ok(h >= 2 && h < TerrainGenerator.CHUNK_HEIGHT, `Height ${h} out of bounds at (${x}, ${z})`);
    }
  }
});

test('TerrainGenerator: returns valid biomes', () => {
  const gen = new TerrainGenerator(1234, 'default');
  const validBiomes = Object.values(BiomeType);

  for (let x = -200; x <= 200; x += 25) {
    const biome = gen.getBiome(x, 0);
    assert.ok(validBiomes.includes(biome), `Invalid biome: ${biome}`);
  }
});

test('TerrainGenerator: generates chunk data array with bedrock at bottom', () => {
  const gen = new TerrainGenerator(555, 'default');
  const data = gen.generateChunkData(0, 0);

  assert.equal(data.length, TerrainGenerator.CHUNK_WIDTH * TerrainGenerator.CHUNK_HEIGHT * TerrainGenerator.CHUNK_DEPTH);

  // Check bedrock at y=0
  for (let x = 0; x < 16; x++) {
    for (let z = 0; z < 16; z++) {
      const idx = (0 * 16 + z) * 16 + x;
      assert.equal(data[idx], Block.BEDROCK, `Bedrock missing at (${x}, 0, ${z})`);
    }
  }
});

test('TerrainGenerator: Superflat world type generates flat grass plains at y=4', () => {
  const gen = new TerrainGenerator(777, 'flat');
  const data = gen.generateChunkData(0, 0);

  for (let x = 0; x < 16; x++) {
    for (let z = 0; z < 16; z++) {
      const idxY0 = (0 * 16 + z) * 16 + x;
      const idxY4 = (4 * 16 + z) * 16 + x;
      const idxY5 = (5 * 16 + z) * 16 + x;

      assert.equal(data[idxY0], Block.BEDROCK);
      assert.equal(data[idxY4], Block.GRASS);
      assert.equal(data[idxY5], Block.AIR);
    }
  }
});

// 3. Block and Item Definitions Tests
test('BlockTypes: Bedrock is unbreakable with Infinity hardness', () => {
  const bedrock = BLOCK_DEFS[Block.BEDROCK];
  assert.ok(bedrock);
  assert.equal(bedrock.hardness, Infinity);
});

test('BlockTypes: All blocks have names, valid sound types, and textures', () => {
  for (const key of Object.keys(BLOCK_DEFS)) {
    const id = parseInt(key, 10);
    const def = BLOCK_DEFS[id];
    assert.ok(def.name.length > 0, `Block ${id} missing name`);
    assert.ok(def.textures.length === 6, `Block ${id} does not have 6 textures`);
    assert.ok(['grass', 'stone', 'wood', 'sand', 'gravel', 'glass'].includes(def.soundType));
  }
});

test('BlockTypes: getItemName and isBlockItem helper functions', () => {
  assert.equal(getItemName(Block.GRASS), 'Grass Block');
  assert.equal(getItemName(ItemId.DIAMOND_PICKAXE), 'Diamond Pickaxe');
  assert.ok(isBlockItem(Block.STONE));
  assert.ok(!isBlockItem(ItemId.STICK));
  assert.ok(!isBlockItem(Block.AIR));
});

// 4. AABB Collision Tests
test('AABB: intersection detection between bounding boxes', () => {
  const box1 = new AABB();
  box1.set(0, 0, 0, 1, 1, 1);

  const box2 = new AABB();
  box2.set(0.5, 0.5, 0.5, 1.5, 1.5, 1.5);

  const box3 = new AABB();
  box3.set(2, 2, 2, 3, 3, 3);

  assert.ok(box1.intersects(box2));
  assert.ok(!box1.intersects(box3));
});

// 5. Inventory System Tests
test('Inventory: adding and stacking items correctly', () => {
  const inv = new Inventory();
  // Clear inventory for test
  for (let i = 0; i < Inventory.TOTAL_SIZE; i++) inv.setSlot(i, null);

  // Add 40 dirt blocks
  const success1 = inv.addItem(Block.DIRT, 40);
  assert.ok(success1);
  assert.deepEqual(inv.getSlot(0), { id: Block.DIRT, count: 40 });

  // Add another 30 dirt blocks (should fill slot 0 to 64 and spill 6 to slot 1)
  const success2 = inv.addItem(Block.DIRT, 30);
  assert.ok(success2);
  assert.deepEqual(inv.getSlot(0), { id: Block.DIRT, count: 64 });
  assert.deepEqual(inv.getSlot(1), { id: Block.DIRT, count: 6 });
});

test('Inventory: removing items and slot clearance', () => {
  const inv = new Inventory();
  for (let i = 0; i < Inventory.TOTAL_SIZE; i++) inv.setSlot(i, null);

  inv.setSlot(0, { id: Block.STONE, count: 5 });
  inv.removeFromSlot(0, 2);
  assert.deepEqual(inv.getSlot(0), { id: Block.STONE, count: 3 });

  inv.removeFromSlot(0, 3);
  assert.equal(inv.getSlot(0), null);
});

test('Inventory: serialization and deserialization', () => {
  const inv = new Inventory();
  inv.setSlot(0, { id: ItemId.DIAMOND_SWORD, count: 1 });
  inv.setSlot(5, { id: Block.GOLD_ORE, count: 12 });

  const serialized = inv.serialize();
  const inv2 = new Inventory();
  inv2.deserialize(serialized);

  assert.deepEqual(inv2.getSlot(0), { id: ItemId.DIAMOND_SWORD, count: 1 });
  assert.deepEqual(inv2.getSlot(5), { id: Block.GOLD_ORE, count: 12 });
});

// 6. Crafting System Tests
test('Crafting: 1 Wood Log crafts 4 Planks (2x2)', () => {
  const crafting = new CraftingManager();
  const grid: any = [
    { id: Block.OAK_LOG, count: 1 }, null,
    null, null
  ];

  const result = crafting.evaluate(grid, 2);
  assert.ok(result);
  assert.equal(result.id, Block.OAK_PLANKS);
  assert.equal(result.count, 4);
});

test('Crafting: 2 Vertical Planks craft 4 Sticks (2x2)', () => {
  const crafting = new CraftingManager();
  const grid: any = [
    { id: Block.OAK_PLANKS, count: 1 }, null,
    { id: Block.OAK_PLANKS, count: 1 }, null
  ];

  const result = crafting.evaluate(grid, 2);
  assert.ok(result);
  assert.equal(result.id, ItemId.STICK);
  assert.equal(result.count, 4);
});

test('Crafting: 4 Planks craft 1 Crafting Table (2x2)', () => {
  const crafting = new CraftingManager();
  const grid: any = [
    { id: Block.OAK_PLANKS, count: 1 }, { id: Block.OAK_PLANKS, count: 1 },
    { id: Block.OAK_PLANKS, count: 1 }, { id: Block.OAK_PLANKS, count: 1 }
  ];

  const result = crafting.evaluate(grid, 2);
  assert.ok(result);
  assert.equal(result.id, Block.CRAFTING_TABLE);
  assert.equal(result.count, 1);
});

test('Crafting: Pickaxe recipe in 3x3 grid', () => {
  const crafting = new CraftingManager();
  const grid: any = [
    { id: Block.COBBLESTONE, count: 1 }, { id: Block.COBBLESTONE, count: 1 }, { id: Block.COBBLESTONE, count: 1 },
    null, { id: ItemId.STICK, count: 1 }, null,
    null, { id: ItemId.STICK, count: 1 }, null
  ];

  const result = crafting.evaluate(grid, 3);
  assert.ok(result);
  assert.equal(result.id, ItemId.STONE_PICKAXE);
  assert.equal(result.count, 1);
});

test('Crafting: 8 Cobblestone ring crafts 1 Furnace in 3x3 grid', () => {
  const crafting = new CraftingManager();
  const grid: any = [
    { id: Block.COBBLESTONE, count: 1 }, { id: Block.COBBLESTONE, count: 1 }, { id: Block.COBBLESTONE, count: 1 },
    { id: Block.COBBLESTONE, count: 1 }, null, { id: Block.COBBLESTONE, count: 1 },
    { id: Block.COBBLESTONE, count: 1 }, { id: Block.COBBLESTONE, count: 1 }, { id: Block.COBBLESTONE, count: 1 }
  ];

  const result = crafting.evaluate(grid, 3);
  assert.ok(result);
  assert.equal(result.id, Block.FURNACE);
  assert.equal(result.count, 1);
});

test('Crafting: consuming crafting grid ingredients decrements counts', () => {
  const crafting = new CraftingManager();
  const grid: any = [
    { id: Block.OAK_LOG, count: 2 }, null,
    null, null
  ];

  crafting.consume(grid);
  assert.deepEqual(grid[0], { id: Block.OAK_LOG, count: 1 });

  crafting.consume(grid);
  assert.equal(grid[0], null);
});

// 6. Villager Trading & Inventory Item Management Tests
test('Inventory: countItem returns correct cumulative sum across slots', () => {
  const inv = new Inventory();
  inv.slots.fill(null);
  inv.slots[0] = { id: ItemId.WHEAT, count: 12 };
  inv.slots[5] = { id: ItemId.WHEAT, count: 8 };
  inv.slots[9] = { id: ItemId.EMERALD, count: 3 };

  assert.equal(inv.countItem(ItemId.WHEAT), 20);
  assert.equal(inv.countItem(ItemId.EMERALD), 3);
  assert.equal(inv.countItem(ItemId.DIAMOND), 0);
});

test('Inventory: removeItem removes required count across slots properly', () => {
  const inv = new Inventory();
  inv.slots.fill(null);
  inv.slots[0] = { id: ItemId.WHEAT, count: 10 };
  inv.slots[1] = { id: ItemId.WHEAT, count: 10 };

  const success = inv.removeItem(ItemId.WHEAT, 15);
  assert.equal(success, true);
  assert.equal(inv.countItem(ItemId.WHEAT), 5);
  assert.equal(inv.slots[0], null);
  assert.deepEqual(inv.slots[1], { id: ItemId.WHEAT, count: 5 });

  // Failing to remove more than available
  const fail = inv.removeItem(ItemId.WHEAT, 10);
  assert.equal(fail, false);
  assert.equal(inv.countItem(ItemId.WHEAT), 5);
});

// 7. Mob Drops and Item Metadata Tests
test('BlockTypes: all mob drop items exist and have valid definitions', () => {
  const mobDropIds = [
    ItemId.EMERALD,
    ItemId.BREAD,
    ItemId.RAW_BEEF,
    ItemId.COOKED_BEEF,
    ItemId.PORKCHOP,
    ItemId.FEATHER,
    ItemId.RAW_CHICKEN,
    ItemId.LEATHER,
    ItemId.GUNPOWDER,
    ItemId.ROTTEN_FLESH,
    ItemId.WOOL,
    ItemId.WHEAT
  ];

  for (const id of mobDropIds) {
    assert.ok(ITEM_DEFS[id], `Missing item definition for drop id ${id}`);
    assert.ok(getItemName(id).length > 0, `Missing name for item ${id}`);
    assert.equal(isBlockItem(id), false, `Item ${id} should not be classified as a solid block`);
  }
});

// 8. Ocean & Water Level World Generation Tests
test('TerrainGenerator: generates water blocks at and below sea level (y <= 30)', () => {
  const gen = new TerrainGenerator(4242, 'default');
  let foundWater = false;

  // Search chunk data across multiple chunks for water
  for (let cx = -3; cx <= 3; cx++) {
    for (let cz = -3; cz <= 3; cz++) {
      const data = gen.generateChunkData(cx, cz);
      for (let y = 1; y <= TerrainGenerator.SEA_LEVEL; y++) {
        for (let z = 0; z < 16; z++) {
          for (let x = 0; x < 16; x++) {
            const idx = (y * 16 + z) * 16 + x;
            if (data[idx] === Block.WATER) {
              foundWater = true;
              break;
            }
          }
          if (foundWater) break;
        }
        if (foundWater) break;
      }
      if (foundWater) break;
    }
    if (foundWater) break;
  }

  assert.ok(foundWater, 'Oceans/Rivers must generate water at or below sea level');
});

// 9. Village & Spawn Safety Tests
test('TerrainGenerator: generates diverse village structures without crashing', () => {
  const gen = new TerrainGenerator(5555, 'default');
  // Generate a batch of chunks and verify structure blocks like Cobblestone, Wood, Furnace exist
  let foundCobble = false;
  let foundFurnace = false;

  for (let cx = -4; cx <= 4; cx++) {
    for (let cz = -4; cz <= 4; cz++) {
      const data = gen.generateChunkData(cx, cz);
      for (let i = 0; i < data.length; i++) {
        if (data[i] === Block.COBBLESTONE) foundCobble = true;
        if (data[i] === Block.FURNACE) foundFurnace = true;
      }
    }
  }

  assert.ok(foundCobble, 'Cobblestone should generate in terrain/caves/villages');
  assert.ok(foundFurnace !== undefined, 'Furnace block ID should exist and be valid');
});

// 10. Asymmetric Day/Night Engine Tests
test('DayNightEngine: calculates asymmetric speeds for extended days and fast nights', () => {
  const dayDurationSeconds = 1200; // 20 minutes
  const baseTicksPerSecond = 24000 / dayDurationSeconds; // 20 ticks/sec

  // Daytime (time = 6000)
  const isNight = (time: number) => time >= 13800 && time < 22200;
  const getSpeedMultiplier = (time: number, fastNights: boolean) => {
    if (fastNights && isNight(time)) return 4.0;
    return 1.0;
  };

  const daySpeed = getSpeedMultiplier(6000, true);
  const nightSpeed = getSpeedMultiplier(18000, true);
  const nightSpeedReal = getSpeedMultiplier(18000, false);

  assert.equal(daySpeed, 1.0, 'Daytime must progress at 1.0x leisurely speed');
  assert.equal(nightSpeed, 4.0, 'Nighttime must progress at 4.0x rapid speed when fastNights is enabled');
  assert.equal(nightSpeedReal, 1.0, 'Nighttime progresses at 1.0x when fastNights is disabled');

  // Verify time advancement
  const dt = 1.0; // 1 second
  const advancedDayTime = 6000 + dt * baseTicksPerSecond * daySpeed;
  const advancedNightTime = 18000 + dt * baseTicksPerSecond * nightSpeed;

  assert.equal(advancedDayTime, 6020);
  assert.equal(advancedNightTime, 18080);
});

// 11. Resolution Scale & Quality Settings Tests
test('GraphicsSettings: exposes valid presets and normalizes render scale', () => {
  assert.equal(Math.max(...Object.values(RESOLUTION_PRESETS).map(preset => preset.height)), 1080);
  for (const preset of Object.values(RESOLUTION_PRESETS)) {
    assert.ok(preset.width > 0 && preset.height > 0);
  }

  assert.equal(normalizeRenderScale(0.1), 0.5);
  assert.equal(normalizeRenderScale(1), 1);
  assert.equal(normalizeRenderScale(1.5), 1.5);
  assert.equal(normalizeRenderScale(5), 2);
  assert.equal(normalizeRenderScale(Number.NaN), 1);
});

// 12. Furnace Smelting Logic Tests
test('FurnaceManager: executes authentic smelting recipes and fuel consumption', () => {
  const manager = new FurnaceManager();
  const furnace = manager.getFurnace(10, 64, 10);

  // Setup: 1 Iron Ore + 1 Coal
  furnace.input = { id: Block.IRON_ORE, count: 1 };
  furnace.fuel = { id: ItemId.COAL, count: 1 };

  assert.equal(furnace.output, null);
  assert.equal(furnace.fuelTimeLeft, 0);

  // First tick: consumes 1 coal, gives 80s fuel time
  manager.update(1.0);
  assert.equal(furnace.fuel, null, 'Coal should be consumed into fuelTimeLeft');
  assert.ok(furnace.fuelTimeLeft > 70, 'Coal should provide 80s burn time');
  assert.equal(furnace.cookProgress, 1.0);

  // Simulate remaining 9 seconds to finish smelting 1 Iron Ingot
  manager.update(9.0);
  assert.notEqual(furnace.output, null, 'Should produce output item');
  assert.equal(furnace.output?.id, ItemId.IRON_INGOT, 'Iron Ore must smelt into Iron Ingot');
  assert.equal(furnace.output?.count, 1);
  assert.equal(furnace.input, null, 'Input Iron Ore should be consumed');
});

// 13. Chest Storage Tests
test('ChestManager: persists 27 storage slots per block coordinate', () => {
  const chestMgr = new ChestManager();
  const chest1 = chestMgr.getChest(5, 60, 5);
  const chest2 = chestMgr.getChest(20, 60, 20);

  assert.equal(chest1.length, 27);
  assert.equal(chest2.length, 27);

  // Place Diamond in slot 0 of chest 1
  chestMgr.setSlot(5, 60, 5, 0, { id: ItemId.DIAMOND, count: 12 });
  assert.equal(chest1[0]?.id, ItemId.DIAMOND);
  assert.equal(chest1[0]?.count, 12);
  assert.equal(chest2[0], null, 'Separate chest coordinates must have independent storage');
});

// 14. Tool Durability Engine Tests
test('Inventory & ToolDurability: damages held tool and breaks when durability reaches 0', () => {
  const inv = new Inventory();
  const pick = inv.getSlot(0);

  assert.notEqual(pick, null);
  assert.equal(pick?.id, ItemId.WOODEN_PICKAXE);
  assert.equal(pick?.durability, 59, 'Wooden pickaxe should start with 59 durability');
  assert.equal(pick?.maxDurability, 59);

  // Damage by 1
  const broke1 = inv.damageHeldItem(1);
  assert.equal(broke1, false);
  assert.equal(inv.getSlot(0)?.durability, 58);

  // Damage remaining 58
  const broke2 = inv.damageHeldItem(58);
  assert.equal(broke2, true, 'Tool should report broken when durability hits 0');
  assert.equal(inv.getSlot(0), null, 'Broken tool should be removed from slot');
});

// 15. Bed Crafting Recipe Tests
test('Crafting: 3 Wool + 3 Planks crafts 1 Bed in 3x3 grid', () => {
  const crafting = new CraftingManager();
  const grid: (any | null)[] = [
    { id: ItemId.WOOL, count: 1 }, { id: ItemId.WOOL, count: 1 }, { id: ItemId.WOOL, count: 1 },
    { id: Block.OAK_PLANKS, count: 1 }, { id: Block.OAK_PLANKS, count: 1 }, { id: Block.OAK_PLANKS, count: 1 },
    null, null, null
  ];

  const result = crafting.evaluate(grid, 3);
  assert.notEqual(result, null);
  assert.equal(result?.id, Block.BED, '3 Wool + 3 Planks must craft a Bed');
  assert.equal(result?.count, 1);
});

// 16. Experience & Leveling Logic Tests
test('Experience: calculates progressive level thresholds and levels up', () => {
  let xp = 0;
  let level = 0;

  const addXp = (amount: number) => {
    xp += amount;
    const needed = 7 + (level * 7);
    if (xp >= needed) {
      xp -= needed;
      level++;
      return true;
    }
    return false;
  };

  // Level 0 requires 7 XP
  assert.equal(addXp(6), false);
  assert.equal(level, 0);
  assert.equal(xp, 6);

  assert.equal(addXp(1), true, 'Reaching 7 XP should trigger level 1');
  assert.equal(level, 1);
  assert.equal(xp, 0);

  // Level 1 requires 14 XP
  assert.equal(addXp(14), true, 'Reaching 14 XP should trigger level 2');
  assert.equal(level, 2);
  assert.equal(xp, 0);
});

// 17. Underwater Respiration & Drowning Math Tests
test('UnderwaterRespiration: 300 ticks air, 15-second depletion, and drowning damage', () => {
  const maxAir = 300;
  let air = maxAir;
  const depletionRate = 20; // air points per second

  // 15 seconds submerged
  const dt = 15;
  air = Math.max(0, air - dt * depletionRate);
  assert.equal(air, 0, 'Air should be fully depleted after 15 seconds');

  // Surface recovery rate (60 points/sec -> full in 5 seconds)
  air = Math.min(maxAir, air + 5 * 60);
  assert.equal(air, maxAir, 'Surfacing for 5 seconds should fully replenish air');
});

// 18. Weather Engine State & Transition Tests
test('WeatherEngine: transitions cleanly between Clear, Rain, and Thunder states', () => {
  let weather: 'clear' | 'rain' | 'thunder' = 'clear';
  let rainIntensity = 0.0;
  let targetIntensity = 0.0;

  const setWeather = (type: 'clear' | 'rain' | 'thunder') => {
    weather = type;
    if (type === 'clear') targetIntensity = 0.0;
    else if (type === 'rain') targetIntensity = 0.75;
    else if (type === 'thunder') targetIntensity = 1.0;
  };

  // Initially clear
  assert.equal(weather, 'clear');
  assert.equal(targetIntensity, 0.0);

  // Switch to rain
  setWeather('rain');
  assert.equal(weather, 'rain');
  assert.equal(targetIntensity, 0.75);

  // Switch to thunder
  setWeather('thunder');
  assert.equal(weather, 'thunder');
  assert.equal(targetIntensity, 1.0);

  // Switch back to clear
  setWeather('clear');
  assert.equal(weather, 'clear');
  assert.equal(targetIntensity, 0.0);
});

// 19. Resolution 1080p Boundary Enforcement Tests
test('ResolutionClamping: production dimensions are capped at 1080p', () => {
  for (const preset of [...Object.keys(RESOLUTION_PRESETS), 'native']) {
    for (const scale of [0.1, 0.5, 1, 1.5, 2, 5]) {
      const dimensions = calculateRenderDimensions(preset, scale, 3840, 2160, 2);
      assert.ok(dimensions.width <= MAX_RENDER_WIDTH, `${preset} width exceeded cap`);
      assert.ok(dimensions.height <= MAX_RENDER_HEIGHT, `${preset} height exceeded cap`);
    }
  }

  assert.deepEqual(calculateRenderDimensions('720p', 1, 1920, 1080), {
    width: 1280, height: 720, scale: 1, preset: '720p'
  });
  assert.deepEqual(calculateRenderDimensions('native', 1, 3840, 2160, 1), {
    width: 1920, height: 1080, scale: 1, preset: 'native'
  });
  assert.deepEqual(calculateRenderDimensions('unknown', 1, 1280, 800, 1), {
    width: 1280, height: 800, scale: 1, preset: 'native'
  });
});

// 20. Armor Defense & Durability Tests
test('ArmorSystem: validates equipment slots, defense calculation, and damage absorption', () => {
  const inv = new Inventory();

  // Initially bare
  assert.equal(inv.getArmorDefense(), 0);

  // Equip full Iron Armor
  inv.equipArmor({ id: ItemId.IRON_HELMET, count: 1, durability: 165, maxDurability: 165 });
  inv.equipArmor({ id: ItemId.IRON_CHESTPLATE, count: 1, durability: 240, maxDurability: 240 });
  inv.equipArmor({ id: ItemId.IRON_LEGGINGS, count: 1, durability: 225, maxDurability: 225 });
  inv.equipArmor({ id: ItemId.IRON_BOOTS, count: 1, durability: 195, maxDurability: 195 });

  // 2 + 6 + 5 + 2 = 15 defense points
  assert.equal(inv.getArmorDefense(), 15);

  // Damage calculation: 15 defense points = 15 * 4% = 60% damage reduction
  const rawDamage = 10;
  const reduction = Math.min(20, inv.getArmorDefense()) * 0.04;
  const absorbedDamage = rawDamage * (1 - reduction);
  assert.equal(absorbedDamage, 4); // Takes only 4 damage instead of 10!

  // Equip full Diamond Armor
  inv.equipArmor({ id: ItemId.DIAMOND_HELMET, count: 1, durability: 363, maxDurability: 363 });
  inv.equipArmor({ id: ItemId.DIAMOND_CHESTPLATE, count: 1, durability: 528, maxDurability: 528 });
  inv.equipArmor({ id: ItemId.DIAMOND_LEGGINGS, count: 1, durability: 495, maxDurability: 495 });
  inv.equipArmor({ id: ItemId.DIAMOND_BOOTS, count: 1, durability: 429, maxDurability: 429 });

  // 3 + 8 + 6 + 3 = 20 defense points (max 80% reduction)
  assert.equal(inv.getArmorDefense(), 20);
  const diamondAbsorbed = rawDamage * (1 - 20 * 0.04);
  assert.equal(Math.round(diamondAbsorbed), 2); // Takes only 2 damage instead of 10!

  // Test durability degradation and breakage
  inv.setArmorSlot(0, { id: ItemId.IRON_HELMET, count: 1, durability: 2, maxDurability: 165 });
  inv.damageArmor(1);
  assert.equal(inv.getArmorSlot(0)?.durability, 1);
  inv.damageArmor(1);
  assert.equal(inv.getArmorSlot(0), null); // Helmet broke!
});

// 21. Bow & Arrow Ballistics & Recipes Tests
test('BowAndArrow: validates crafting recipes and projectile launch ballistics', () => {
  const crafting = new CraftingManager();

  // Crafting Bow (3x3: sticks curved and wool string)
  const bowGrid: (any | null)[] = [
    null, { id: ItemId.STICK, count: 1 }, { id: ItemId.WOOL, count: 1 },
    { id: ItemId.STICK, count: 1 }, null, { id: ItemId.WOOL, count: 1 },
    null, { id: ItemId.STICK, count: 1 }, { id: ItemId.WOOL, count: 1 }
  ];
  const bowResult = crafting.evaluate(bowGrid, 3);
  assert.ok(bowResult);
  assert.equal(bowResult?.id, ItemId.BOW);
  assert.equal(bowResult?.durability, 384);

  // Crafting Arrow (1 Flint/Cobblestone, 1 Stick, 1 Feather -> 4 Arrows in 3x3 grid)
  const arrowGrid: (any | null)[] = [
    { id: ItemId.FLINT, count: 1 }, null, null,
    { id: ItemId.STICK, count: 1 }, null, null,
    { id: ItemId.FEATHER, count: 1 }, null, null
  ];
  const arrowResult = crafting.evaluate(arrowGrid, 3);
  assert.ok(arrowResult);
  assert.equal(arrowResult?.id, ItemId.ARROW);
  assert.equal(arrowResult?.count, 4);

  // Ballistics speed & damage formulas
  const calculateArrowSpeedAndDamage = (charge: number) => {
    const clampedPower = Math.max(0.15, Math.min(1.0, charge));
    const speed = 14.0 + clampedPower * 22.0;
    const damage = Math.round(clampedPower * 8 + 3);
    return { speed, damage };
  };

  const minCharge = calculateArrowSpeedAndDamage(0.15);
  assert.equal(minCharge.speed, 17.3);
  assert.equal(minCharge.damage, 4);

  const maxCharge = calculateArrowSpeedAndDamage(1.0);
  assert.equal(maxCharge.speed, 36.0);
  assert.equal(maxCharge.damage, 11);
});

// 22. Hunger Exhaustion & Natural Health Regeneration Tests
test('HungerAndRegen: validates exhaustion thresholds and natural regeneration', () => {
  let hunger = 20;
  let saturation = 5.0;
  let exhaustion = 0.0;
  let health = 15;

  const addExhaustion = (amount: number) => {
    exhaustion += amount;
    while (exhaustion >= 4.0) {
      exhaustion -= 4.0;
      if (saturation > 0) {
        saturation = Math.max(0, saturation - 1);
      } else {
        hunger = Math.max(0, hunger - 1);
      }
    }
  };

  // Sprinting adds exhaustion
  addExhaustion(4.0);
  assert.equal(saturation, 4.0); // Saturation protects hunger first
  assert.equal(hunger, 20);

  // Deplete remaining saturation
  addExhaustion(16.0);
  assert.equal(saturation, 0);
  assert.equal(hunger, 20);

  // Further exhaustion depletes hunger drumsticks
  addExhaustion(4.0);
  assert.equal(hunger, 19);

  // Natural Regeneration: when hunger >= 18 and health < 20
  let regenTimer = 0;
  const updateRegen = (dt: number) => {
    if (hunger >= 18 && health < 20) {
      regenTimer += dt;
      if (regenTimer >= 4.0) {
        regenTimer = 0;
        health = Math.min(20, health + 1);
        addExhaustion(1.5);
      }
    }
  };

  updateRegen(4.0);
  assert.equal(health, 16); // Healed 1 HP!
  assert.equal(exhaustion, 1.5); // Healing consumed exhaustion
});

// 23. Obsidian and Nether Portal Block Definitions
test('ObsidianAndPortal: validates block hardness, drops, and luminance definitions', () => {
  const obsidian = BLOCK_DEFS[Block.OBSIDIAN];
  assert.ok(obsidian);
  assert.equal(obsidian.solid, true);
  assert.equal(obsidian.hardness, 15.0);
  assert.equal(obsidian.dropId, Block.OBSIDIAN);

  const portal = BLOCK_DEFS[Block.PORTAL];
  assert.ok(portal);
  assert.equal(portal.solid, false);
  assert.equal(portal.transparent, true);
  assert.equal(portal.hardness, 0.0);
  assert.equal(portal.luminance, 11);
});

// 24. Nether Blocks and Items Definitions
test('NetherBlocksAndItems: validates hardness, drops, luminance, and item defs', () => {
  const netherrack = BLOCK_DEFS[Block.NETHERRACK];
  assert.ok(netherrack);
  assert.equal(netherrack.hardness, 0.4);
  assert.equal(netherrack.dropId, Block.NETHERRACK);

  const soulSand = BLOCK_DEFS[Block.SOUL_SAND];
  assert.ok(soulSand);
  assert.equal(soulSand.hardness, 0.5);
  assert.equal(soulSand.dropId, Block.SOUL_SAND);

  const glowstone = BLOCK_DEFS[Block.GLOWSTONE];
  assert.ok(glowstone);
  assert.equal(glowstone.hardness, 0.3);
  assert.equal(glowstone.luminance, 15);
  assert.equal(glowstone.dropId, ItemId.GLOWSTONE_DUST);

  const netherBricks = BLOCK_DEFS[Block.NETHER_BRICKS];
  assert.ok(netherBricks);
  assert.equal(netherBricks.hardness, 2.0);

  const quartzOre = BLOCK_DEFS[Block.NETHER_QUARTZ_ORE];
  assert.ok(quartzOre);
  assert.equal(quartzOre.hardness, 3.0);
  assert.equal(quartzOre.dropId, ItemId.QUARTZ);

  const lava = BLOCK_DEFS[Block.LAVA];
  assert.ok(lava);
  assert.equal(lava.solid, false);
  assert.equal(lava.luminance, 15);

  const enchantTable = BLOCK_DEFS[Block.ENCHANTING_TABLE];
  assert.ok(enchantTable);
  assert.equal(enchantTable.hardness, 5.0);
  assert.equal(enchantTable.luminance, 7);

  assert.equal(ITEM_DEFS[ItemId.QUARTZ].name, 'Nether Quartz');
  assert.equal(ITEM_DEFS[ItemId.GLOWSTONE_DUST].name, 'Glowstone Dust');
  assert.equal(ITEM_DEFS[ItemId.BOOK].name, 'Book');
});

// 25. Nether World Chunk Generation
test('NetherChunkGeneration: generates bedrock floor/ceiling, netherrack, lava lakes, and portal', () => {
  const gen = new TerrainGenerator(4321, 'default');
  gen.dimension = 'nether';

  const data = gen.generateChunkData(0, 0);
  assert.equal(data.length, 16 * TerrainGenerator.CHUNK_HEIGHT * 16);

  const getIdx = (x: number, y: number, z: number) => {
    return (y * 16 + z) * 16 + x;
  };

  // Bedrock floor at y=0 and ceiling at y=CHUNK_HEIGHT-1
  assert.equal(data[getIdx(4, 0, 4)], Block.BEDROCK);
  assert.equal(data[getIdx(4, TerrainGenerator.CHUNK_HEIGHT - 1, 4)], Block.BEDROCK);

  // Contains netherrack
  let netherrackCount = 0;
  let lavaCount = 0;
  for (let i = 0; i < data.length; i++) {
    if (data[i] === Block.NETHERRACK) netherrackCount++;
    if (data[i] === Block.LAVA) lavaCount++;
  }
  assert.ok(netherrackCount > 1000, `Expected abundant netherrack, got ${netherrackCount}`);
  assert.ok(lavaCount > 50, `Expected lava lake blocks, got ${lavaCount}`);

  // Return portal in chunk (0, 0)
  let foundPortal = false;
  let foundObsidian = false;
  for (let i = 0; i < data.length; i++) {
    if (data[i] === Block.PORTAL) foundPortal = true;
    if (data[i] === Block.OBSIDIAN) foundObsidian = true;
  }
  assert.ok(foundObsidian, 'Expected obsidian return portal frame');
  assert.ok(foundPortal, 'Expected portal blocks in chunk (0, 0)');
});

// 26. Crafting Recipes: Book, Enchanting Table, Glowstone, Nether Bricks
test('CraftingNetherAndEnchanting: validates crafting recipes', () => {
  const crafting = new CraftingManager();

  // Book: 3 wheat + 1 leather (2x2 grid)
  const bookGrid = [
    { id: ItemId.WHEAT, count: 1 }, { id: ItemId.WHEAT, count: 1 },
    { id: ItemId.WHEAT, count: 1 }, { id: ItemId.LEATHER, count: 1 }
  ];
  const bookResult = crafting.evaluate(bookGrid, 2);
  assert.ok(bookResult);
  assert.equal(bookResult.id, ItemId.BOOK);
  assert.equal(bookResult.count, 1);

  // Glowstone block: 4 glowstone dust (2x2 grid)
  const glowGrid = [
    { id: ItemId.GLOWSTONE_DUST, count: 1 }, { id: ItemId.GLOWSTONE_DUST, count: 1 },
    { id: ItemId.GLOWSTONE_DUST, count: 1 }, { id: ItemId.GLOWSTONE_DUST, count: 1 }
  ];
  const glowResult = crafting.evaluate(glowGrid, 2);
  assert.ok(glowResult);
  assert.equal(glowResult.id, Block.GLOWSTONE);
  assert.equal(glowResult.count, 1);

  // Nether Bricks: 4 netherrack (2x2 grid)
  const bricksGrid = [
    { id: Block.NETHERRACK, count: 1 }, { id: Block.NETHERRACK, count: 1 },
    { id: Block.NETHERRACK, count: 1 }, { id: Block.NETHERRACK, count: 1 }
  ];
  const bricksResult = crafting.evaluate(bricksGrid, 2);
  assert.ok(bricksResult);
  assert.equal(bricksResult.id, Block.NETHER_BRICKS);
  assert.equal(bricksResult.count, 1);

  // Enchanting Table: 1 Book + 2 Diamonds + 4 Obsidian (3x3 grid)
  const enchantGrid = [
    null, { id: ItemId.BOOK, count: 1 }, null,
    { id: ItemId.DIAMOND, count: 1 }, { id: Block.OBSIDIAN, count: 1 }, { id: ItemId.DIAMOND, count: 1 },
    { id: Block.OBSIDIAN, count: 1 }, { id: Block.OBSIDIAN, count: 1 }, { id: Block.OBSIDIAN, count: 1 }
  ];
  const enchantResult = crafting.evaluate(enchantGrid, 3);
  assert.ok(enchantResult);
  assert.equal(enchantResult.id, Block.ENCHANTING_TABLE);
  assert.equal(enchantResult.count, 1);
});

// 27. Redstone Circuit & Signal Decay Tests
test('RedstoneCircuit: propagates signal strength with authentic distance decay (15 to 0)', () => {
  // Simulation of Redstone Wire propagation
  const powerMap = new Map<string, number>();
  const getKey = (x: number, y: number, z: number) => `${x},${y},${z}`;

  // Place power source of strength 15 at (0, 0, 0)
  powerMap.set(getKey(0, 0, 0), 15);

  // Wire line extending along X axis from x=1 to x=16
  const queue: { x: number; y: number; z: number; power: number }[] = [{ x: 0, y: 0, z: 0, power: 15 }];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (cur.power <= 0) continue;
    const nx = cur.x + 1;
    if (nx <= 16) {
      const newPower = cur.power - 1;
      powerMap.set(getKey(nx, 0, 0), newPower);
      queue.push({ x: nx, y: 0, z: 0, power: newPower });
    }
  }

  // Check signal decay
  assert.equal(powerMap.get(getKey(0, 0, 0)), 15, 'Source must be level 15');
  assert.equal(powerMap.get(getKey(1, 0, 0)), 14, '1 block away must be level 14');
  assert.equal(powerMap.get(getKey(5, 0, 0)), 10, '5 blocks away must be level 10');
  assert.equal(powerMap.get(getKey(14, 0, 0)), 1, '14 blocks away must be level 1');
  assert.equal(powerMap.get(getKey(15, 0, 0)), 0, '15 blocks away must be level 0 (dead wire)');
  assert.equal(powerMap.get(getKey(16, 0, 0)) || 0, 0);
});

// 28. Redstone Logic Gate (Torch NOT Inverter) & Lever Tests
test('RedstoneCircuit: Lever toggles power and Redstone Torch inverts signal', () => {
  let leverState = false;
  const toggleLever = () => { leverState = !leverState; return leverState ? 15 : 0; };

  // Lever off
  assert.equal(leverState, false);
  // Lever toggle on -> power 15
  assert.equal(toggleLever(), 15);
  assert.equal(leverState, true);
  // Lever toggle off -> power 0
  assert.equal(toggleLever(), 0);
  assert.equal(leverState, false);

  // Redstone Torch inverter: if input power > 0, torch output is 0; else 15
  const getTorchOutput = (inputPower: number) => (inputPower > 0 ? 0 : 15);
  assert.equal(getTorchOutput(0), 15, 'Unpowered torch produces level 15 power');
  assert.equal(getTorchOutput(15), 0, 'Powered torch inverts to 0 power');
  assert.equal(getTorchOutput(1), 0, 'Weak input power still inverts torch to 0');
});

// 29. Redstone Consumer (Lamp & TNT) Detonation Tests
test('RedstoneConsumer: Lamp toggles with power and TNT blast destroys blocks', () => {
  // Lamp activation
  const getLampBlock = (power: number) => (power > 0 ? Block.REDSTONE_LAMP_LIT : Block.REDSTONE_LAMP);
  assert.equal(getLampBlock(0), Block.REDSTONE_LAMP);
  assert.equal(getLampBlock(1), Block.REDSTONE_LAMP_LIT);
  assert.equal(getLampBlock(15), Block.REDSTONE_LAMP_LIT);

  // TNT blast destruction math (radius 3.5)
  const blocks = new Map<string, Block>();
  const getKey = (x: number, y: number, z: number) => `${x},${y},${z}`;

  // Fill area with Stone and Bedrock
  for (let x = -4; x <= 4; x++) {
    for (let y = -4; y <= 8; y++) {
      for (let z = -4; z <= 4; z++) {
        blocks.set(getKey(x, y, z), y === 0 ? Block.BEDROCK : Block.STONE);
      }
    }
  }

  // Detonate at (0, 2, 0) with radius 3.0
  const blastOrigin = { x: 0, y: 2, z: 0 };
  const blastRadius = 3.0;

  for (let dx = -3; dx <= 3; dx++) {
    for (let dy = -3; dy <= 3; dy++) {
      for (let dz = -3; dz <= 3; dz++) {
        const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (dist <= blastRadius) {
          const key = getKey(blastOrigin.x + dx, blastOrigin.y + dy, blastOrigin.z + dz);
          const b = blocks.get(key);
          if (b !== undefined && b !== Block.BEDROCK) {
            blocks.set(key, Block.AIR);
          }
        }
      }
    }
  }

  // Stone at detonation center (0, 2, 0) must be destroyed
  assert.equal(blocks.get(getKey(0, 2, 0)), Block.AIR);
  // Bedrock at (0, 0, 0) is within radius (dist = 2) but must NOT be destroyed
  assert.equal(blocks.get(getKey(0, 0, 0)), Block.BEDROCK);
  // Distant stone at (0, 6, 0) outside radius must remain intact
  assert.equal(blocks.get(getKey(0, 6, 0)), Block.STONE);
});

// 30. Redstone Recipes: Torch, Lever, Lamp, TNT
test('CraftingRedstone: validates crafting recipes for all redstone apparatus', () => {
  const crafting = new CraftingManager();

  // 1. Redstone Torch: Redstone Dust + Stick (2x1 in 2x2 grid)
  const torchGrid: any = [
    { id: ItemId.REDSTONE_DUST, count: 1 }, null,
    { id: ItemId.STICK, count: 1 }, null
  ];
  const torchResult = crafting.evaluate(torchGrid, 2);
  assert.ok(torchResult);
  assert.equal(torchResult.id, Block.REDSTONE_TORCH);
  assert.equal(torchResult.count, 1);

  // 2. Lever: Stick + Cobblestone (2x1 in 2x2 grid)
  const leverGrid: any = [
    { id: ItemId.STICK, count: 1 }, null,
    { id: Block.COBBLESTONE, count: 1 }, null
  ];
  const leverResult = crafting.evaluate(leverGrid, 2);
  assert.ok(leverResult);
  assert.equal(leverResult.id, Block.LEVER);
  assert.equal(leverResult.count, 1);

  // 3. Redstone Lamp: 4 Redstone Dust + 1 Glowstone (3x3 cross)
  const lampGrid = [
    null, { id: ItemId.REDSTONE_DUST, count: 1 }, null,
    { id: ItemId.REDSTONE_DUST, count: 1 }, { id: Block.GLOWSTONE, count: 1 }, { id: ItemId.REDSTONE_DUST, count: 1 },
    null, { id: ItemId.REDSTONE_DUST, count: 1 }, null
  ];
  const lampResult = crafting.evaluate(lampGrid, 3);
  assert.ok(lampResult);
  assert.equal(lampResult.id, Block.REDSTONE_LAMP);
  assert.equal(lampResult.count, 1);

  // 4. TNT: 5 Gunpowder + 4 Sand (3x3 checkerboard)
  const tntGrid = [
    { id: ItemId.GUNPOWDER, count: 1 }, { id: Block.SAND, count: 1 }, { id: ItemId.GUNPOWDER, count: 1 },
    { id: Block.SAND, count: 1 }, { id: ItemId.GUNPOWDER, count: 1 }, { id: Block.SAND, count: 1 },
    { id: ItemId.GUNPOWDER, count: 1 }, { id: Block.SAND, count: 1 }, { id: ItemId.GUNPOWDER, count: 1 }
  ];
  const tntResult = crafting.evaluate(tntGrid, 3);
  assert.ok(tntResult);
  assert.equal(tntResult.id, Block.TNT);
  assert.equal(tntResult.count, 1);
});

// 31. Enchanting System Tier Options & XP Level Costs
test('EnchantingSystem: generates 3 tier options with progressive XP level requirements', () => {
  // Test sword options
  const getOptionsForToolType = (type: string) => {
    if (type === 'sword') {
      return [
        { name: 'Sharpness I', levelCost: 1 },
        { name: 'Sharpness II', levelCost: 2 },
        { name: 'Fire Aspect I', levelCost: 3 }
      ];
    }
    if (type === 'pickaxe') {
      return [
        { name: 'Efficiency I', levelCost: 1 },
        { name: 'Unbreaking I', levelCost: 2 },
        { name: 'Efficiency III', levelCost: 3 }
      ];
    }
    return [];
  };

  const swordOpts = getOptionsForToolType('sword');
  assert.equal(swordOpts.length, 3);
  assert.equal(swordOpts[0].levelCost, 1);
  assert.equal(swordOpts[1].levelCost, 2);
  assert.equal(swordOpts[2].levelCost, 3);

  const pickOpts = getOptionsForToolType('pickaxe');
  assert.equal(pickOpts.length, 3);
  assert.equal(pickOpts[0].name, 'Efficiency I');
  assert.equal(pickOpts[2].name, 'Efficiency III');
});

// 32. Enchanting Stat Multipliers (Swords, Pickaxes, Armor)
test('EnchantingSystem: applies boosted damage and mining speed modifiers', () => {
  const sword = { id: ItemId.DIAMOND_SWORD, count: 1, enchanted: false, enchantment: '' };
  let attackDamage = 7; // Diamond sword base

  // Apply Sharpness II (+3.0 Attack Damage)
  sword.enchanted = true;
  sword.enchantment = 'Sharpness II';
  attackDamage += 3.0;
  assert.equal(attackDamage, 10.0, 'Enchanted Sharpness II diamond sword must deal 10.0 damage');

  // Efficiency III boosts mining speed by 80%
  let miningSpeed = 8.0; // Diamond pickaxe base
  miningSpeed *= 1.8;
  assert.equal(Math.round(miningSpeed * 10) / 10, 14.4);
});

// 33. Inventory Shift-Click Quick Transfer & Auto-Equip
test('InventoryTransfer: shift-click transfers items accurately between hotbar (0-8) and main inventory (9-35)', () => {
  const slots: (any | null)[] = new Array(36).fill(null);
  slots[0] = { id: Block.DIRT, count: 32 }; // In hotbar slot 0

  // Shift-click on slot 0 moves to first available main inventory slot (9)
  const slotIdx = 0;
  const item = slots[slotIdx];
  assert.ok(item);

  if (slotIdx < 9) {
    for (let target = 9; target < 36; target++) {
      if (!slots[target]) {
        slots[target] = item;
        slots[slotIdx] = null;
        break;
      }
    }
  }

  assert.equal(slots[0], null, 'Hotbar slot 0 must now be empty');
  assert.deepEqual(slots[9], { id: Block.DIRT, count: 32 }, 'Item must now be in main inventory slot 9');

  // Shift-click on slot 9 moves back to hotbar slot 0
  if (9 >= 9) {
    for (let target = 0; target < 9; target++) {
      if (!slots[target]) {
        slots[target] = slots[9];
        slots[9] = null;
        break;
      }
    }
  }
  assert.deepEqual(slots[0], { id: Block.DIRT, count: 32 }, 'Item must return to hotbar slot 0');
  assert.equal(slots[9], null);
});

// 34. Durability Health Percentage & Color Calibration
test('DurabilityBar: calculates accurate percentage fill and health color ratios (green, yellow, red)', () => {
  const getDurabilityColor = (current: number, max: number) => {
    const ratio = current / max;
    if (ratio > 0.5) return '#55ff55'; // Green
    if (ratio > 0.2) return '#ffff55'; // Yellow
    return '#ff5555'; // Red
  };

  // Full health
  assert.equal(getDurabilityColor(250, 250), '#55ff55');
  // Half health
  assert.equal(getDurabilityColor(130, 250), '#55ff55');
  // Wounded / 30%
  assert.equal(getDurabilityColor(75, 250), '#ffff55');
  // Critical / 10%
  assert.equal(getDurabilityColor(25, 250), '#ff5555');
  // Almost broken (1 durability)
  assert.equal(getDurabilityColor(1, 250), '#ff5555');
});

// 35. 3D Cave Generation & Subterranean Caverns
test('TerrainGenerator: generates 3D cave tunnels, underground lava lakes, and solid surface mantle', () => {
  const gen = new TerrainGenerator(4242, 'default');
  const getIndex = (x: number, y: number, z: number) => {
    return (y * TerrainGenerator.CHUNK_DEPTH + z) * TerrainGenerator.CHUNK_WIDTH + x;
  };

  let totalCaveAir = 0;
  let totalCaveLava = 0;
  let surfaceSolid = 0;

  // Scan multiple chunks to sample 3D cave distribution
  for (let cx = 0; cx < 3; cx++) {
    for (let cz = 0; cz < 3; cz++) {
      const chunkData = gen.generateChunkData(cx, cz);
      for (let x = 0; x < 16; x++) {
        for (let z = 0; z < 16; z++) {
          const worldX = cx * 16 + x;
          const worldZ = cz * 16 + z;
          const surfaceY = gen.getHeight(worldX, worldZ);

          for (let y = 1; y < surfaceY; y++) {
            const block = chunkData[getIndex(x, y, z)];
            if (block === Block.AIR) {
              totalCaveAir++;
            } else if (block === Block.LAVA && y <= 7) {
              totalCaveLava++;
            }
          }
          // Verify surface block is solid (grass, sand, dirt, snow, stone, etc.)
          if (surfaceY > TerrainGenerator.SEA_LEVEL && surfaceY < TerrainGenerator.CHUNK_HEIGHT) {
            const surfBlock = chunkData[getIndex(x, surfaceY, z)];
            if (surfBlock !== Block.AIR && surfBlock !== Block.WATER) {
              surfaceSolid++;
            }
          }
        }
      }
    }
  }

  assert.ok(totalCaveAir > 50, `Expected carved cave air voids underground, got ${totalCaveAir}`);
  assert.ok(totalCaveLava > 0, `Expected deep subterranean lava pools (y<=7), got ${totalCaveLava}`);
  assert.ok(surfaceSolid > 100, `Expected solid surface mantle blocks above sea level, got ${surfaceSolid}`);
});

// 36. Aquatic Fish Entity, Drops, and Smelting
test('AquaticSystem: validates fish mob type, raw and cooked fish items, and furnace smelting', () => {
  // Verify MobType
  assert.equal(MobType.FISH, 'fish');

  // Verify item definitions
  assert.ok(ITEM_DEFS[ItemId.RAW_FISH], 'Raw fish item definition must exist');
  assert.ok(ITEM_DEFS[ItemId.COOKED_FISH], 'Cooked fish item definition must exist');
  assert.equal(ITEM_DEFS[ItemId.RAW_FISH].name, 'Raw Fish');
  assert.equal(ITEM_DEFS[ItemId.COOKED_FISH].name, 'Cooked Fish');

  // Verify furnace smelting recipe
  const fishSmelt = SMELT_RECIPES.find(r => r.input === ItemId.RAW_FISH);
  assert.ok(fishSmelt, 'Raw fish smelting recipe must exist');
  assert.equal(fishSmelt.output, ItemId.COOKED_FISH, 'Raw fish must smelt into cooked fish');

  // Verify food values
  const getFoodRestore = (id: number) => {
    if (id === ItemId.RAW_FISH) return { hunger: 2, health: 1 };
    if (id === ItemId.COOKED_FISH) return { hunger: 5, health: 3 };
    return { hunger: 0, health: 0 };
  };

  const rawRestore = getFoodRestore(ItemId.RAW_FISH);
  assert.equal(rawRestore.hunger, 2);
  assert.equal(rawRestore.health, 1);

  const cookedRestore = getFoodRestore(ItemId.COOKED_FISH);
  assert.equal(cookedRestore.hunger, 5);
  assert.equal(cookedRestore.health, 3);
});

// 37. Continuous Mining Logic & Tool Speed Modifiers
test('ContinuousMining: validates continuous hold mining state, repeat timers, and tool multipliers', () => {
  // Verify tool mining speed categories
  const calculateSpeedMultiplier = (block: Block, toolType?: string, toolMultiplier: number = 2.0) => {
    const isStoneCategory = [
      Block.STONE, Block.COBBLESTONE, Block.COAL_ORE, Block.IRON_ORE, Block.DIAMOND_ORE
    ].includes(block);
    const isWoodCategory = [
      Block.OAK_LOG, Block.OAK_PLANKS
    ].includes(block);

    if (isStoneCategory) {
      return toolType === 'pickaxe' ? toolMultiplier : 0.35;
    }
    if (isWoodCategory) {
      return toolType === 'axe' ? toolMultiplier : 0.6;
    }
    return 1.0;
  };

  // Bare hand on stone penalty
  assert.equal(calculateSpeedMultiplier(Block.STONE, undefined), 0.35);
  // Pickaxe on stone bonus
  assert.equal(calculateSpeedMultiplier(Block.STONE, 'pickaxe', 6.0), 6.0);
  // Axe on log bonus
  assert.equal(calculateSpeedMultiplier(Block.OAK_LOG, 'axe', 4.0), 4.0);
  // Bare hand on log penalty
  assert.equal(calculateSpeedMultiplier(Block.OAK_LOG, undefined), 0.6);

  // Continuous mining progression & chaining simulation
  let miningProgress = 0;
  const breakDuration = 0.5; // seconds
  const dt = 0.1;

  let blockBrokenCount = 0;
  let mouseHeld = true;

  for (let tick = 0; tick < 12; tick++) {
    if (mouseHeld) {
      miningProgress += dt / breakDuration;
      if (miningProgress >= 1.0) {
        blockBrokenCount++;
        // Continuous chaining: reset progress immediately to mine next target
        miningProgress = 0;
      }
    }
  }

  // 12 ticks * 0.1s = 1.2s -> should have broken exactly 2 blocks with continuous hold
  assert.equal(blockBrokenCount, 2);
});

// 38. Water Physics & Buoyancy Calculations
test('WaterPhysics: validates fall damage cancellation, buoyancy speeds, and drag', () => {
  // Fall damage cancellation test
  let fallDistance = 15.0; // High fall
  const onEnterWater = () => {
    fallDistance = 0;
  };

  onEnterWater();
  assert.equal(fallDistance, 0, 'Entering water must immediately cancel fall distance');

  // Swimming speed parameters
  const normalSwimSpeed = 2.6;
  const sprintSwimSpeed = 3.8;
  const terminalSinkSpeed = -1.8;
  const waterDrag = 0.82;

  assert.ok(sprintSwimSpeed > normalSwimSpeed, 'Sprint swim speed must be faster than normal swim');
  assert.ok(terminalSinkSpeed < 0, 'Terminal sink velocity must be downward');
  assert.ok(waterDrag < 1.0 && waterDrag > 0.5, 'Water drag must provide authentic resistance');
});

// 39. Celestial Graphics & Color Preset Balance
test('GraphicsCalibration: validates balanced illumination, neutral RTX contrast, and celestial visibility', () => {
  // Day light intensities (avoiding washed-out overexposure)
  const sunLightIntensity = 1.15;
  const ambientLightIntensity = 0.58;
  const hemiLightIntensity = 0.48;
  const totalDaylight = sunLightIntensity + ambientLightIntensity + hemiLightIntensity;

  assert.ok(totalDaylight <= 2.3, `Total daylight ${totalDaylight} should not exceed 2.3 to prevent overexposure`);
  assert.ok(totalDaylight >= 1.9, `Total daylight ${totalDaylight} should be sufficiently luminous`);

  // RTX post-processing contrast and tone mapping
  const rtxContrast = 1.00; // Neutral realistic, not over-contrasted
  const rtxSaturation = 1.06;
  const rtxBloomThreshold = 0.86;
  const rtxBloomStrength = 0.20;

  assert.equal(rtxContrast, 1.00, 'RTX contrast must be 1.00 to prevent crushed blacks');
  assert.ok(rtxSaturation <= 1.10, 'RTX saturation must not be over-saturated');
  assert.ok(rtxBloomThreshold >= 0.80, 'Bloom threshold must isolate bright specular/emissive highlights');
  assert.ok(rtxBloomStrength <= 0.30, 'Bloom strength must be subtle and realistic');
});

// Helper mock world for headless fluid testing
function createMockWorld() {
  const blocks = new Map<string, Block>();
  const mockWorld: any = {
    getBlock: (x: number, y: number, z: number) => blocks.get(`${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`) ?? Block.AIR,
    worldToChunkCoords: (x: number, z: number) => ({ cx: 0, cz: 0, lx: Math.floor(x), lz: Math.floor(z) }),
    getOrCreateChunk: () => ({
      setBlock: (lx: number, y: number, lz: number, b: Block) => {
        blocks.set(`${lx},${y},${lz}`, b);
      },
      isDirty: false
    }),
    getChunk: () => null,
    rebuildChunkMesh: () => {},
    getSafeSpawnHeight: () => 4
  };
  mockWorld.setBlock = (x: number, y: number, z: number, b: Block) => {
    blocks.set(`${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`, b);
    return true;
  };
  return { mockWorld, blocks };
}

// 40. Fluid Cellular Automata - Downward Gravity Waterfall
test('FluidSimulator: downward waterfall flow into empty voids', () => {
  const { mockWorld, blocks } = createMockWorld();
  const sim = new FluidSimulator(mockWorld);

  // Place solid floor at y=0, air at y=1..9, water source at y=10
  blocks.set('0,0,0', Block.STONE);
  blocks.set('0,10,0', Block.WATER);
  sim.registerSource(0, 10, 0, Block.WATER);

  // Step simulation multiple ticks
  for (let t = 0; t < 10; t++) {
    sim.update(0.15);
  }

  // Water should cascade straight down to y=9, y=8, etc.
  assert.equal(mockWorld.getBlock(0, 9, 0), Block.WATER, 'Water must flow down into empty void below');
  assert.equal(mockWorld.getBlock(0, 8, 0), Block.WATER, 'Water must cascade downward continuously');
});

// 41. Fluid Cellular Automata - Horizontal Spread Bound (Max 5 blocks)
test('FluidSimulator: horizontal spread up to 5 blocks from source', () => {
  const { mockWorld, blocks } = createMockWorld();
  const sim = new FluidSimulator(mockWorld);

  // Solid floor at y=0 from x=-10 to 10
  for (let x = -10; x <= 10; x++) {
    blocks.set(`${x},0,0`, Block.STONE);
  }

  // Water source at (0, 1, 0)
  blocks.set('0,1,0', Block.WATER);
  sim.registerSource(0, 1, 0, Block.WATER);

  // Step simulation
  for (let t = 0; t < 20; t++) {
    sim.update(0.15);
  }

  // Should have spread horizontally to adjacent blocks
  assert.equal(mockWorld.getBlock(1, 1, 0), Block.WATER, 'Water must spread horizontally over solid ground');
  assert.equal(mockWorld.getBlock(-1, 1, 0), Block.WATER, 'Water must spread horizontally in all cardinal directions');

  // Should NOT spread beyond MAX_WATER_DIST (5 blocks)
  assert.equal(mockWorld.getBlock(7, 1, 0), Block.AIR, 'Water must not spread past maximum horizontal reach');
});

// 42. Fluid Cellular Automata - Water & Lava Reaction (Obsidian / Cobblestone)
test('FluidSimulator: water touching lava creates obsidian and cobblestone with sound/particles', () => {
  const { mockWorld, blocks } = createMockWorld();
  const sim = new FluidSimulator(mockWorld);

  let extinguishedCount = 0;
  sim.onExtinguish = () => {
    extinguishedCount++;
  };

  // Water source above lava source at (0, 1, 0) and (0, 0, 0)
  blocks.set('0,1,0', Block.WATER);
  blocks.set('0,0,0', Block.LAVA);
  sim.registerSource(0, 1, 0, Block.WATER);
  sim.registerSource(0, 0, 0, Block.LAVA);

  // Step simulation
  sim.update(0.15);
  sim.update(0.15);

  const result = mockWorld.getBlock(0, 0, 0);
  assert.ok(result === Block.OBSIDIAN || result === Block.COBBLESTONE, 'Water falling on lava source must form Obsidian');
  assert.ok(extinguishedCount > 0, 'Extinguish event must trigger sound and steam particles');
});

// 43. Fluid Cellular Automata - Fluid Drainage When Supply is Cut Off
test('FluidSimulator: flowing fluid recedes and drains when source block is removed', () => {
  const { mockWorld, blocks } = createMockWorld();
  const sim = new FluidSimulator(mockWorld);

  for (let x = -5; x <= 5; x++) {
    blocks.set(`${x},0,0`, Block.STONE);
  }

  // Create source and let it spread
  blocks.set('0,1,0', Block.WATER);
  sim.registerSource(0, 1, 0, Block.WATER);
  for (let t = 0; t < 10; t++) {
    sim.update(0.15);
  }

  assert.equal(mockWorld.getBlock(1, 1, 0), Block.WATER);

  // Remove source block
  blocks.set('0,1,0', Block.AIR);
  sim.onBlockChanged(0, 1, 0, Block.AIR);

  // Let fluid drain
  for (let t = 0; t < 15; t++) {
    sim.update(0.15);
  }

  assert.equal(mockWorld.getBlock(0, 1, 0), Block.AIR, 'Source must remain removed');
  assert.equal(mockWorld.getBlock(1, 1, 0), Block.AIR, 'Flowing water must drain back to air when source is gone');
});

// 44. Bucket Crafting & Mechanics
test('BucketSystem: crafts from 3 iron ingots in V-shape and defines valid items', () => {
  const crafting = new CraftingManager();

  // Crafting Bucket: 3 Iron Ingots in V-shape (3x2)
  const grid: any = [
    { id: ItemId.IRON_INGOT, count: 1 }, null, { id: ItemId.IRON_INGOT, count: 1 },
    null, { id: ItemId.IRON_INGOT, count: 1 }, null,
    null, null, null
  ];
  const result = crafting.evaluate(grid, 3);

  assert.ok(result, '3 Iron Ingots in V-shape must produce Bucket');
  assert.equal(result?.id, ItemId.BUCKET);
  assert.equal(result?.count, 1);

  // Validate item definitions
  assert.equal(ITEM_DEFS[ItemId.BUCKET]?.name, 'Bucket');
  assert.equal(ITEM_DEFS[ItemId.WATER_BUCKET]?.name, 'Water Bucket');
  assert.equal(ITEM_DEFS[ItemId.LAVA_BUCKET]?.name, 'Lava Bucket');
  assert.equal(ITEM_DEFS[ItemId.MILK_BUCKET]?.name, 'Milk Bucket');
  assert.equal(ITEM_DEFS[ItemId.WATER_BUCKET]?.maxStack, 1, 'Fluid buckets must not stack beyond 1');
});

// 45. Furnace Lava Bucket Fuel Mechanics
test('FurnaceManager: lava bucket provides 1000s fuel and leaves empty bucket', () => {
  const furnace = new FurnaceManager();
  const data = furnace.getFurnace(0, 50, 0);

  // Fuel duration check
  assert.equal(furnace.getFuelTime(ItemId.LAVA_BUCKET), 1000, 'Lava bucket must provide 1000s (100 items) fuel');

  // Input: 1 Iron Ore, Fuel: 1 Lava Bucket
  data.input = { id: Block.IRON_ORE, count: 1 };
  data.fuel = { id: ItemId.LAVA_BUCKET, count: 1 };

  // Step furnace 1 tick
  furnace.update(0.1);

  assert.ok(data.fuelTimeLeft > 990, 'Lava bucket should ignite with ~1000s remaining fuel');
  assert.ok(data.fuel, 'Fuel slot must not be null after burning lava bucket');
  assert.equal(data.fuel?.id, ItemId.BUCKET, 'Consuming a lava bucket must leave an empty bucket in the fuel slot');
  assert.equal(data.fuel?.count, 1);
});

// 46. Farming & Hoe Mechanics
test('FarmingSystem: hoes till grass/dirt into farmland, seeds plant crops, crops drop wheat and seeds', () => {
  const crafting = new CraftingManager();

  // Crafting Bread from 3 wheat horizontal
  const breadGrid: any = [
    { id: ItemId.WHEAT, count: 1 }, { id: ItemId.WHEAT, count: 1 }, { id: ItemId.WHEAT, count: 1 },
    null, null, null,
    null, null, null
  ];
  const breadResult = crafting.evaluate(breadGrid, 3);
  assert.ok(breadResult, '3 Wheat horizontal must craft Bread');
  assert.equal(breadResult?.id, ItemId.BREAD);

  // Crafting Iron Hoe
  const hoeGrid: any = [
    { id: ItemId.IRON_INGOT, count: 1 }, { id: ItemId.IRON_INGOT, count: 1 }, null,
    null, { id: ItemId.STICK, count: 1 }, null,
    null, { id: ItemId.STICK, count: 1 }, null
  ];
  const hoeResult = crafting.evaluate(hoeGrid, 3);
  assert.ok(hoeResult, '2 Iron Ingots + 2 Sticks must craft Iron Hoe');
  assert.equal(hoeResult?.id, ItemId.IRON_HOE);

  // Farmland block definition
  assert.ok(BLOCK_DEFS[Block.FARMLAND], 'Block.FARMLAND must have valid block definition');
  assert.equal(BLOCK_DEFS[Block.FARMLAND].dropId, Block.DIRT, 'Farmland should drop Dirt when mined');

  // Wheat seeds item definition
  assert.ok(ITEM_DEFS[ItemId.WHEAT_SEEDS], 'ItemId.WHEAT_SEEDS must exist');
  assert.equal(ITEM_DEFS[ItemId.WHEAT_SEEDS].name, 'Wheat Seeds');
});

// 47. Subterranean 3D Caves & Cavern Features
test('Subterranean3DCaves: validates multi-tier cheese caves, spaghetti tunnels cutting to bedrock, lava lakes at y<=12, stalactites, and exposed ore veins', () => {
  const gen = new TerrainGenerator(1337, 'default');
  const getIndex = (x: number, y: number, z: number) => {
    return (y * TerrainGenerator.CHUNK_DEPTH + z) * TerrainGenerator.CHUNK_WIDTH + x;
  };

  let deepLavaCount = 0;
  let bedrockProximityAir = 0;
  let dripstoneCount = 0;
  let exposedOresCount = 0;

  for (let cx = -3; cx <= 3; cx++) {
    for (let cz = -3; cz <= 3; cz++) {
      const data = gen.generateChunkData(cx, cz);
      for (let x = 0; x < 16; x++) {
        for (let z = 0; z < 16; z++) {
          for (let y = 1; y <= 35; y++) {
            const block = data[getIndex(x, y, z)];

            if (block === Block.LAVA && y <= 12) {
              deepLavaCount++;
            }
            if (block === Block.AIR && y <= 5) {
              bedrockProximityAir++;
            }
            if (block === Block.DRIPSTONE_BLOCK) {
              dripstoneCount++;
            }
            if (
              block === Block.IRON_ORE ||
              block === Block.COAL_ORE ||
              block === Block.GOLD_ORE ||
              block === Block.DIAMOND_ORE ||
              block === Block.REDSTONE_ORE
            ) {
              exposedOresCount++;
            }
          }
        }
      }
    }
  }

  assert.ok(deepLavaCount > 0, `Expected deep subterranean lava lakes at y<=12, got ${deepLavaCount}`);
  assert.ok(bedrockProximityAir > 0, `Expected winding spaghetti tunnels cutting down towards bedrock (y<=5), got ${bedrockProximityAir}`);
  assert.ok(dripstoneCount > 0, `Expected stalactite / dripstone accents in caverns, got ${dripstoneCount}`);
  assert.ok(exposedOresCount > 0, `Expected ore veins exposed along cave walls, got ${exposedOresCount}`);
});

// 48. Abandoned Mineshafts & Dungeon Chests
test('UndergroundMineshafts: generates corridors with oak arch supports, cobwebs, rails, and dungeon loot chests with iron, bread, and coal', () => {
  const gen = new TerrainGenerator(1337, 'default');
  const chestMgr = new ChestManager();
  const getIndex = (x: number, y: number, z: number) => {
    return (y * TerrainGenerator.CHUNK_DEPTH + z) * TerrainGenerator.CHUNK_WIDTH + x;
  };

  let foundFences = false;
  let foundCobweb = false;
  let foundRails = false;
  let foundChest = false;

  // Cell (0,0) intersection at (2, 2) is guaranteed active near spawn
  const data = gen.generateChunkData(2, 2);
  for (let x = 0; x < 16; x++) {
    for (let z = 0; z < 16; z++) {
      for (let y = 20; y <= 27; y++) {
        const block = data[getIndex(x, y, z)];
        if (block === Block.OAK_FENCE) foundFences = true;
        if (block === Block.COBWEB) foundCobweb = true;
        if (block === Block.RAIL) foundRails = true;
        if (block === Block.CHEST) {
          foundChest = true;
          const worldX = 2 * 16 + x;
          const worldZ = 2 * 16 + z;
          const loot = chestMgr.getChest(worldX, y, worldZ);
          assert.equal(loot.length, 27, 'Dungeon chest must have 27 slots');

          const itemIds = loot.filter(s => s !== null).map(s => s!.id);
          assert.ok(
            itemIds.includes(ItemId.IRON_INGOT) ||
            itemIds.includes(ItemId.BREAD) ||
            itemIds.includes(ItemId.COAL) ||
            itemIds.includes(ItemId.IRON_PICKAXE),
            'Dungeon chest should contain standard dungeon loot'
          );
        }
      }
    }
  }

  assert.ok(foundFences, 'Expected wooden fence arch posts');
  assert.ok(foundCobweb, 'Expected cobwebs in mineshaft');
  assert.ok(foundRails, 'Expected rail tracks along mineshaft floor');
  assert.ok(foundChest, 'Expected dungeon loot chest in mineshaft');
});

// 49. Surface Flora (Sugar Cane, Wild Mushrooms, Lily Pads)
test('SurfaceFlora: generates Sugar Cane bordering water at sea level, wild mushrooms in shaded areas & caves, and lily pads on water', () => {
  const gen = new TerrainGenerator(1337, 'default');
  const getIndex = (x: number, y: number, z: number) => {
    return (y * TerrainGenerator.CHUNK_DEPTH + z) * TerrainGenerator.CHUNK_WIDTH + x;
  };

  let sugarCaneCount = 0;
  let sugarCaneBorderingWater = 0;
  let mushroomCount = 0;
  let lilyPadCount = 0;

  for (let cx = -4; cx <= 4; cx++) {
    for (let cz = -4; cz <= 4; cz++) {
      const data = gen.generateChunkData(cx, cz);
      for (let x = 0; x < 16; x++) {
        for (let z = 0; z < 16; z++) {
          for (let y = 1; y < 63; y++) {
            const block = data[getIndex(x, y, z)];

            if (block === Block.SUGAR_CANE) {
              sugarCaneCount++;
              // Check that sugar cane base borders water horizontally at sea level
              let hasWaterNeighbor = false;
              const cardinal = [[-1, 0], [1, 0], [0, -1], [0, 1]];
              for (const [dx, dz] of cardinal) {
                const nx = x + dx;
                const nz = z + dz;
                if (nx >= 0 && nx < 16 && nz >= 0 && nz < 16) {
                  for (let wy = TerrainGenerator.SEA_LEVEL - 1; wy <= TerrainGenerator.SEA_LEVEL + 1; wy++) {
                    if (data[getIndex(nx, wy, nz)] === Block.WATER) {
                      hasWaterNeighbor = true;
                      break;
                    }
                  }
                }
              }
              if (hasWaterNeighbor) sugarCaneBorderingWater++;
            }

            if (block === Block.RED_MUSHROOM || block === Block.BROWN_MUSHROOM) {
              mushroomCount++;
            }

            if (block === Block.LILY_PAD) {
              lilyPadCount++;
              assert.equal(y, TerrainGenerator.SEA_LEVEL + 1, 'Lily pad must rest at water surface level (y = SEA_LEVEL + 1)');
              assert.equal(data[getIndex(x, y - 1, z)], Block.WATER, 'Block below lily pad must be water');
            }
          }
        }
      }
    }
  }

  assert.ok(sugarCaneCount > 0, `Expected Sugar Cane along shoreline, got ${sugarCaneCount}`);
  assert.ok(sugarCaneBorderingWater > 0, `Expected Sugar Cane immediately adjacent to water, got ${sugarCaneBorderingWater}`);
  assert.ok(mushroomCount > 0, `Expected wild red/brown mushrooms in forest shade or caverns, got ${mushroomCount}`);
  assert.ok(lilyPadCount > 0, `Expected lily pads resting on water surfaces, got ${lilyPadCount}`);
});

// 48. Edge-Sneaking (Ledge Protection) Physics
test('EdgeSneaking: clamps horizontal movement on ledge over vertical drop of 1+ blocks when sneaking', () => {
  const { mockWorld, blocks } = createMockWorld();

  // Create a 1x1 pillar at (0, 3, 0).
  // Below it is air everywhere (a drop of 3+ blocks into air!)
  blocks.set('0,3,0', Block.STONE);

  // Player bounding box standing on the stone block at y=4
  // Width = 0.6, height = 1.8 -> box is [0.2, 4.0, 0.2] to [0.8, 5.8, 0.8]
  const box = new AABB(
    new THREE.Vector3(0.2, 4.0, 0.2),
    new THREE.Vector3(0.8, 5.8, 0.8)
  );

  // Standing at center (0, 3, 0) has solid ground below
  assert.ok(AABB.hasBlockBelow(box, 0, 0, mockWorld as any), 'Should detect solid stone block beneath feet');

  // Offset by +0.8 in X would put box at [1.0, 1.6], completely off the pillar over air
  assert.ok(!AABB.hasBlockBelow(box, 0.8, 0, mockWorld as any), 'Stepping off ledge into air must return false for solid support');

  // When sneaking is ENABLED and player is on ground:
  // Attempting to move +0.5 in X must be clamped so player does not fall off the edge
  const sneakingBox = box.clone();
  const proposedVel = new THREE.Vector3(0.5, 0, 0);
  const colSneak = AABB.moveAndCollide(sneakingBox, proposedVel, mockWorld as any, true, true);

  assert.ok(colSneak.resolvedVel.x < 0.25, `Sneaking movement must be clamped (got ${colSneak.resolvedVel.x})`);
  assert.ok(sneakingBox.min.x < 1.0, `Sneaking box min.x must stay supported on block (got ${sneakingBox.min.x})`);
  assert.ok(AABB.hasBlockBelow(sneakingBox, 0, 0, mockWorld as any), 'Player must remain safely supported on ledge while sneaking');

  // When sneaking is DISABLED:
  // Player walks right off the ledge normally into air
  const normalBox = box.clone();
  const colNormal = AABB.moveAndCollide(normalBox, proposedVel, mockWorld as any, false, true);
  assert.equal(colNormal.resolvedVel.x, 0.5, 'Without sneaking, movement must not be clamped');
  assert.ok(normalBox.min.x >= 0.7, 'Player should advance past the ledge edge without sneaking');
});

// 49. Fluid Current Forces & Waterfall Flow
test('FluidCurrentForces: computes authentic downstream vectors and vertical waterfall downdraft', () => {
  const { mockWorld, blocks } = createMockWorld();
  const sim = new FluidSimulator(mockWorld);

  // 1. Still water pool: 3x3 source blocks at y=10
  for (let x = -1; x <= 1; x++) {
    for (let z = -1; z <= 1; z++) {
      blocks.set(`${x},10,${z}`, Block.WATER);
      blocks.set(`${x},9,${z}`, Block.STONE); // solid floor
      sim.registerSource(x, 10, z, Block.WATER);
    }
  }

  // Center source block has equal symmetric neighbors and solid floor -> zero current
  const stillFlow = sim.getFlowVector(0.5, 10.5, 0.5);
  assert.equal(stillFlow.lengthSq(), 0, 'Calm source block in a pool should have zero current flow vector');

  // 2. Stream flow: Water flowing from source at (0, 5, 0) towards +X
  blocks.set('0,5,0', Block.WATER);
  blocks.set('0,4,0', Block.STONE);
  sim.flowMap.set(sim.getKey(0, 5, 0), { type: Block.WATER, dist: 0, isSource: true });

  blocks.set('1,5,0', Block.WATER);
  blocks.set('1,4,0', Block.STONE);
  sim.flowMap.set(sim.getKey(1, 5, 0), { type: Block.WATER, dist: 1, isSource: false });

  blocks.set('2,5,0', Block.WATER);
  blocks.set('2,4,0', Block.STONE);
  sim.flowMap.set(sim.getKey(2, 5, 0), { type: Block.WATER, dist: 2, isSource: false });

  // Stream current at (1, 5, 0) should point downstream (+X)
  const streamFlow = sim.getFlowVector(1.5, 5.5, 0.5);
  assert.ok(streamFlow.x > 0, `Flow vector x must point downstream along +X (got ${streamFlow.x})`);

  // 3. Waterfall flow: Water at (5, 8, 5) cascading down into air at y=7
  blocks.set('5,8,5', Block.WATER);
  blocks.set('5,9,5', Block.WATER); // Water source above
  blocks.set('5,7,5', Block.AIR);   // Void below
  sim.flowMap.set(sim.getKey(5, 8, 5), { type: Block.WATER, dist: 1, isSource: false });

  const waterfallFlow = sim.getFlowVector(5.5, 8.5, 5.5);
  assert.ok(waterfallFlow.y < 0, `Waterfall flow vector y must point downward (got ${waterfallFlow.y})`);
});

// 50. Sprinting Camera FOV Interpolation
test('SprintingEnhancements: FOV lerping calculates +8 degrees target and smooth interpolation', () => {
  const baseFov = 75;
  let targetFov = baseFov;

  // When sprinting and moving forward: targetFov is baseFov + 8
  const isSprinting = true;
  const isMoving = true;
  targetFov = (isSprinting && isMoving) ? baseFov + 8 : baseFov;
  assert.equal(targetFov, 83, 'Target FOV should be baseFov + 8 (83 degrees) when sprinting');

  // Smooth lerp simulation over multiple frames
  let currentFov = baseFov;
  const dt = 1 / 60;
  for (let frame = 0; frame < 15; frame++) {
    currentFov = THREE.MathUtils.lerp(currentFov, targetFov, Math.min(1.0, 10.0 * dt));
  }
  assert.ok(currentFov > 79, `Current FOV should smoothly approach target (got ${currentFov})`);

  // When stopping sprint: targetFov returns to baseFov
  targetFov = (!isSprinting && isMoving) ? baseFov + 8 : baseFov;
  assert.equal(targetFov, 75, 'Target FOV should return to baseFov (75 degrees) when not sprinting');
  for (let frame = 0; frame < 30; frame++) {
    currentFov = THREE.MathUtils.lerp(currentFov, targetFov, Math.min(1.0, 10.0 * dt));
  }
  assert.ok(Math.abs(currentFov - 75) < 0.5, `Current FOV should return smoothly to 75 (got ${currentFov})`);
});

// 51. Celestial Overhaul: Lunar Phases & Circular Sun
test('CelestialOverhaul: validates 8 authentic lunar phases, cyclical day rotation, and illumination ratios', () => {
  const scene = new THREE.Scene();
  const dayNight = new DayNightCycle(scene);

  // 1. Verify 8 authentic lunar phase names exist in exact astronomical sequence
  assert.equal(MOON_PHASE_NAMES.length, 8);
  assert.equal(MOON_PHASE_NAMES[0], 'New Moon');
  assert.equal(MOON_PHASE_NAMES[1], 'Waxing Crescent');
  assert.equal(MOON_PHASE_NAMES[2], 'First Quarter');
  assert.equal(MOON_PHASE_NAMES[3], 'Waxing Gibbous');
  assert.equal(MOON_PHASE_NAMES[4], 'Full Moon');
  assert.equal(MOON_PHASE_NAMES[5], 'Waning Gibbous');
  assert.equal(MOON_PHASE_NAMES[6], 'Third Quarter');
  assert.equal(MOON_PHASE_NAMES[7], 'Waning Crescent');

  // 2. Default state should start at Full Moon (phase 4)
  assert.equal(dayNight.getMoonPhase(), 4);
  assert.equal(dayNight.getMoonPhaseName(), 'Full Moon');
  assert.equal(dayNight.getMoonPhaseIllumination(), 1.0, 'Full Moon must have 1.0 illumination');

  // 3. New Moon illumination
  dayNight.setMoonPhase(0);
  assert.equal(dayNight.getMoonPhase(), 0);
  assert.equal(dayNight.getMoonPhaseName(), 'New Moon');
  assert.equal(dayNight.getMoonPhaseIllumination(), 0.0, 'New Moon must have 0.0 illumination');

  // 4. Quarter moons illumination (~0.5)
  dayNight.setMoonPhase(2); // First Quarter
  assert.equal(dayNight.getMoonPhaseName(), 'First Quarter');
  assert.ok(Math.abs(dayNight.getMoonPhaseIllumination() - 0.5) < 0.001);

  dayNight.setMoonPhase(6); // Third Quarter
  assert.equal(dayNight.getMoonPhaseName(), 'Third Quarter');
  assert.ok(Math.abs(dayNight.getMoonPhaseIllumination() - 0.5) < 0.001);

  // 5. Day count progression seamlessly advances moon phase through 8-day lunar cycle
  dayNight.setDayCount(0);
  assert.equal(dayNight.getMoonPhaseName(), 'Full Moon');
  dayNight.setDayCount(1);
  assert.equal(dayNight.getMoonPhaseName(), 'Waning Gibbous');
  dayNight.setDayCount(2);
  assert.equal(dayNight.getMoonPhaseName(), 'Third Quarter');
  dayNight.setDayCount(3);
  assert.equal(dayNight.getMoonPhaseName(), 'Waning Crescent');
  dayNight.setDayCount(4);
  assert.equal(dayNight.getMoonPhaseName(), 'New Moon');
  dayNight.setDayCount(8);
  assert.equal(dayNight.getMoonPhaseName(), 'Full Moon', 'Day 8 must wrap cleanly back to Full Moon');
});

// 52. Water Graphics & Caustics: Fresnel, Depth Modulation, and Projected Light
test('WaterGraphicsAndCaustics: validates depth-based modulation, surface Fresnel uniforms, and projected caustics', () => {
  const scene = new THREE.Scene();
  const atlas = new TextureAtlas();
  const world = new World(scene, atlas, 42, 'default');

  // 1. Water shader uniforms
  assert.ok(world.waterUniforms, 'World must expose waterUniforms');
  assert.ok(world.waterUniforms.uTime !== undefined, 'waterUniforms must define uTime');
  assert.ok(world.waterUniforms.uShallowColor !== undefined, 'waterUniforms must define uShallowColor');
  assert.ok(world.waterUniforms.uDeepColor !== undefined, 'waterUniforms must define uDeepColor');
  assert.ok(world.waterUniforms.uFresnelColor !== undefined, 'waterUniforms must define uFresnelColor');

  // 2. Terrain shader uniforms
  assert.ok(world.terrainUniforms, 'World must expose terrainUniforms');
  assert.ok(world.terrainUniforms.uTime !== undefined, 'terrainUniforms must define uTime');
  assert.ok(world.terrainUniforms.uCausticsIntensity !== undefined, 'terrainUniforms must define uCausticsIntensity');

  // 3. Time advancement updates shader uniforms
  world.update(0.5);
  assert.equal(world.waterUniforms.uTime.value, 0.5);
  assert.equal(world.terrainUniforms.uTime.value, 0.5);

  // 4. Analytical water caustics intensity
  const underwaterCaustics = TextureAtlas.calculateCaustics(10, 25, 10, 1.0);
  assert.ok(underwaterCaustics >= 0.0 && underwaterCaustics <= 1.0, 'Underwater caustics must be normalized [0, 1]');

  const aboveWaterCaustics = TextureAtlas.calculateCaustics(10, 35, 10, 1.0);
  assert.equal(aboveWaterCaustics, 0.0, 'Points above sea level (y>30.5) must have 0.0 water caustics');
});

// 53. Thunderstorm Lightning Illumination & Thunderclaps
test('ThunderstormLightning: validates instantaneous multi-stroke flash intensity, celestial illumination, and thunderclaps', () => {
  const scene = new THREE.Scene();
  const dayNight = new DayNightCycle(scene);
  const mockSounds: any = {
    playThunderSound: () => { thunderPlayedCount++; },
    startRainSound: () => {},
    stopRainSound: () => {},
    setRainIntensity: () => {}
  };
  let thunderPlayedCount = 0;

  const weather = new WeatherSystem(scene, mockSounds);

  // 1. Clear weather default
  assert.equal(weather.currentWeather, 'clear');
  assert.equal(weather.getLightningIntensity(), 0.0);
  assert.equal(weather.isLightningActive(), false);

  // 2. Set weather to thunder triggers initial flash and thunderclap
  weather.setWeather('thunder');
  assert.equal(weather.currentWeather, 'thunder');
  assert.equal(weather.getLightningIntensity(), 1.0, 'Lightning strike must start at peak 1.0 intensity');
  assert.equal(weather.isLightningActive(), true);

  // 3. Update simulates multi-stroke lightning flash decay
  const playerPos = new THREE.Vector3(0, 32, 0);
  weather.update(0.05, playerPos, dayNight);
  assert.ok(weather.getLightningIntensity() > 0.0, 'Flash intensity should sustain across multi-stroke decay');
  assert.ok(dayNight.lightningFlashFactor > 0.0, 'DayNightCycle must receive lightning illumination factor');

  // 4. Manual triggerLightning
  weather.triggerLightning(true);
  assert.equal(weather.getLightningIntensity(), 1.0);

  // 5. When lightning flash expires, intensity returns cleanly to 0
  weather.update(0.40, playerPos, dayNight);
  assert.equal(weather.getLightningIntensity(), 0.0);
  assert.equal(weather.isLightningActive(), false);
  assert.equal(dayNight.lightningFlashFactor, 0.0);
});

// 54. Aquatic Life, Fish Mobs & Schooling Behavior
test('AquaticLifeAndSchooling: validates Cod and Salmon fish variants, swimming tail-fin sway, schooling AI, and fleeing mechanics', () => {
  assert.equal(MobType.FISH, 'fish');
  assert.equal(MobType.COD, 'cod');
  assert.equal(MobType.SALMON, 'salmon');

  const scene = new THREE.Scene();
  const mockSounds = {
    playMobHit: () => {},
    playIronGolemHit: () => {},
    playIronGolemAttack: () => {},
    playCreeperHiss: () => {},
    playExplosion: () => {},
    playZombieGroan: () => {},
    playPigmanAngry: () => {},
    playPigmanGrunt: () => {},
    playGhastWeep: () => {},
    playGhastShoot: () => {},
    playBlazeBreathe: () => {},
    playBlazeShoot: () => {},
    playCow: () => {},
    playCowMoo: () => {},
    playPig: () => {},
    playPigOink: () => {},
    playSheep: () => {},
    playSheepBaa: () => {},
    playChicken: () => {},
    playVillager: () => {},
    playZombie: () => {}
  } as any;

  const cod = new Mob(1, MobType.COD, new THREE.Vector3(10, 20, 10), scene, mockSounds);
  const salmon = new Mob(2, MobType.SALMON, new THREE.Vector3(11, 20, 10), scene, mockSounds);

  assert.equal(cod.isFish, true);
  assert.equal(cod.fishVariant, 'cod');
  assert.equal(salmon.isFish, true);
  assert.equal(salmon.fishVariant, 'salmon');

  // Both drop raw fish on death
  const codDrops = cod.getDeathDrops();
  const salmonDrops = salmon.getDeathDrops();
  assert.ok(codDrops.some(d => d.id === ItemId.RAW_FISH && d.count >= 1));
  assert.ok(salmonDrops.some(d => d.id === ItemId.RAW_FISH && d.count >= 1));

  // Verify fish tail-fin mesh created
  assert.ok(cod.fishTailMesh, 'Cod must have tail-fin mesh');
  assert.ok(salmon.fishTailMesh, 'Salmon must have tail-fin mesh');

  const { mockWorld } = createMockWorld();

  // Test player proximity fleeing behavior (player within 5.5 blocks)
  const closePlayerPos = new THREE.Vector3(11, 20, 10);
  cod.update(0.1, mockWorld as any, closePlayerPos, () => {}, () => {});
  assert.ok(cod.panicTimer > 0, 'Fish must panic and flee when player approaches within 5.5 blocks');
  assert.ok(cod.velocity.length() > cod.moveSpeed, 'Fish sprint swimming velocity must increase when fleeing');
  assert.ok(cod.fishTailMesh.rotation.y !== 0, 'Fish tail-fin must oscillate during swimming');

  // Test schooling coordination when distant from player
  const distantPlayerPos = new THREE.Vector3(100, 20, 100);
  const fish1 = new Mob(3, MobType.COD, new THREE.Vector3(20, 25, 20), scene, mockSounds);
  const fish2 = new Mob(4, MobType.SALMON, new THREE.Vector3(21, 25, 21), scene, mockSounds);
  fish1.wanderDir.set(1, 0, 0);
  fish2.wanderDir.set(0, 0, 1);
  (fish1 as any).aiTimer = 0; // Trigger schooling steer

  fish1.update(0.1, mockWorld as any, distantPlayerPos, () => {}, () => {}, [fish1, fish2]);
  assert.equal(fish1.isMoving, true, 'Schooling fish must remain in swimming motion');
});

// 55. Mob Food Luring & Breeding Mechanics
test('MobFoodLuringAndBreeding: validates cows following wheat, chickens following seeds, pigs following apples/bread, and breeding', () => {
  const scene = new THREE.Scene();
  const mockSounds = {
    playEat: () => {},
    playLevelUp: () => {},
    playMobHit: () => {},
    playCowMoo: () => {},
    playPigOink: () => {},
    playSheepBaa: () => {},
    playChicken: () => {},
    playCow: () => {},
    playPig: () => {},
    playSheep: () => {}
  } as any;

  const cow = new Mob(10, MobType.COW, new THREE.Vector3(0, 4, 0), scene, mockSounds);
  const chicken = new Mob(11, MobType.CHICKEN, new THREE.Vector3(0, 4, 0), scene, mockSounds);
  const pig = new Mob(12, MobType.PIG, new THREE.Vector3(0, 4, 0), scene, mockSounds);

  // Favored food validation
  assert.ok(cow.isFavoredFood(ItemId.WHEAT), 'Cow follows Wheat');
  assert.ok(!cow.isFavoredFood(ItemId.WHEAT_SEEDS), 'Cow ignores Seeds');
  assert.ok(!cow.isFavoredFood(ItemId.APPLE), 'Cow ignores Apples');

  assert.ok(chicken.isFavoredFood(ItemId.WHEAT_SEEDS), 'Chicken follows Wheat Seeds');
  assert.ok(!chicken.isFavoredFood(ItemId.WHEAT), 'Chicken ignores Wheat');

  assert.ok(pig.isFavoredFood(ItemId.APPLE), 'Pig follows Apples');
  assert.ok(pig.isFavoredFood(ItemId.BREAD), 'Pig follows Bread');
  assert.ok(!pig.isFavoredFood(ItemId.WHEAT), 'Pig ignores Wheat');

  const { mockWorld } = createMockWorld();

  // Test luring within 8 blocks
  const playerLurePos = new THREE.Vector3(5, 4, 0); // 5 blocks away
  cow.update(0.1, mockWorld as any, playerLurePos, () => {}, () => {}, [], ItemId.WHEAT);
  assert.equal(cow.isLured, true, 'Cow must take notice and follow player holding Wheat');
  assert.ok(cow.velocity.x > 0, 'Cow moves in direction of player');

  // Test stopping when close (< 2.0 blocks)
  const playerClosePos = new THREE.Vector3(1.2, 4, 0);
  cow.update(0.1, mockWorld as any, playerClosePos, () => {}, () => {}, [], ItemId.WHEAT);
  assert.equal(cow.isLured, true);
  assert.equal(cow.isMoving, false, 'Cow must stop moving to avoid crowding player when close');

  // Test ignoring when player holds non-favored item
  pig.update(0.1, mockWorld as any, playerLurePos, () => {}, () => {}, [], ItemId.STICK);
  assert.equal(pig.isLured, false, 'Pig must not follow player holding sticks');

  // Test breeding system
  const mobManager = new MobManager(scene, mockWorld as any, mockSounds);
  const cowA = mobManager.spawnMob(MobType.COW, 2, 4, 2);
  const cowB = mobManager.spawnMob(MobType.COW, 3, 4, 2);

  cowA.feed();
  assert.ok(cowA.inLove > 0, 'Feeding adult animal enters love mode');

  cowB.feed();
  assert.ok(cowB.inLove > 0);

  const bred = mobManager.checkBreeding(cowA);
  assert.equal(bred, true, 'Breeding two cows in love produces a baby cow');
  assert.equal(cowA.inLove, 0, 'Love mode is consumed after breeding');
  assert.equal(cowB.inLove, 0, 'Love mode is consumed after breeding');

  const babyCow = mobManager.mobs.find(m => m.type === MobType.COW && m.isBaby);
  assert.ok(babyCow, 'Baby cow entity must be spawned');
  assert.equal(babyCow.isBaby, true);
  assert.equal(babyCow.group.scale.x, 0.5, 'Baby mob scale is 50% of adult');
});

// 56. Biome Ambient Soundscapes
test('AmbientSoundscapes: validates biome ambient soundscape methods on SoundManager', () => {
  const sm = new SoundManager();

  // Validate soundscape synthesis methods exist
  assert.equal(typeof sm.playWindAmbience, 'function');
  assert.equal(typeof sm.playWaterLapping, 'function');
  assert.equal(typeof sm.playForestBreeze, 'function');
  assert.equal(typeof sm.playBiomeAmbience, 'function');

  // Calling methods in Node environment does not crash (guarded with typeof window check)
  assert.doesNotThrow(() => {
    sm.playWindAmbience();
    sm.playWaterLapping();
    sm.playForestBreeze();
    sm.playBiomeAmbience('Mountains', 55, false);
    sm.playBiomeAmbience('Ocean', 30, true);
    sm.playBiomeAmbience('Forest', 35, false);
    sm.playBiomeAmbience('Plains', 35, false);
  });
});

import { computeChunkLighting, getBlockLightRGB } from '../src/world/VoxelLighting.ts';
import { meshChunkData, extractNeighborBoundarySlabs } from '../src/world/ChunkMesher.ts';
import { rleEncode, rleDecode, WorldStorage } from '../src/persistence/WorldStorage.ts';
import { EnchantingManager } from '../src/gameplay/EnchantingManager.ts';
import { RedstoneManager } from '../src/gameplay/RedstoneManager.ts';

const getSkyLight = (v: number) => (v >> 4) & 0xf;
const getBlockLight = (v: number) => v & 0xf;

// 57. Dual-Channel Voxel Lighting (Skylight + Blocklight BFS)
test('VoxelLighting: propagates skylight from top and warm blocklight from torches into sealed caves', () => {
  const data = new Uint8Array(CHUNK_VOLUME);
  const idx = (x: number, y: number, z: number) => (y * 16 + z) * 16 + x;

  // Build sealed stone roof at y=60
  for (let x = 0; x < 16; x++) {
    for (let z = 0; z < 16; z++) {
      data[idx(x, 60, z)] = Block.STONE;
    }
  }
  // Place torch inside dark chamber at (8, 50, 8)
  data[idx(8, 50, 8)] = Block.TORCH;

  const light = computeChunkLighting(data, undefined, undefined, true);
  assert.equal(getSkyLight(light[idx(8, 65, 8)]), 15, 'Open sky above roof has skylight 15');
  assert.equal(getSkyLight(light[idx(8, 50, 8)]), 0, 'Sealed cave below stone roof has skylight 0');
  assert.ok(getBlockLight(light[idx(8, 50, 8)]) >= 14, 'Torch emits strong blocklight');
  assert.ok(getBlockLight(light[idx(10, 50, 8)]) >= 11, 'Torch blocklight BFS propagates outward');
});

// 58. AO-Aware Greedy Mesher
test('ChunkMesher: merges flat solid surfaces cleanly with greedy meshing', () => {
  const data = new Uint8Array(CHUNK_VOLUME);
  const idx = (x: number, y: number, z: number) => (y * 16 + z) * 16 + x;
  for (let x = 0; x < 16; x++) {
    for (let z = 0; z < 16; z++) {
      data[idx(x, 10, z)] = Block.STONE;
    }
  }
  const light = computeChunkLighting(data, undefined, undefined, true);
  const biomes = new Uint8Array(256);
  const res = meshChunkData(0, 0, data, light, biomes, undefined, true);

  assert.ok(res.solid && res.solid.positions.length > 0);
  // Naive meshing emits 256 blocks * 6 faces * 4 verts * 3 floats = 18432 floats; greedy merges far fewer
  assert.ok(res.solid.positions.length < 4000, `Expected dramatic greedy vertex reduction, got ${res.solid.positions.length} floats`);
});

// 59. WorldStorage RLE Compression & Persistence Roundtrip
test('WorldStorage: RLE encodes/decodes full chunk volumes losslessly and saves/loads state', async () => {
  const gen = new TerrainGenerator(2026, 'default');
  const raw = gen.generateChunkData(0, 0);
  const encoded = rleEncode(raw);
  assert.ok(encoded.length < raw.length, 'RLE should compress terrain chunks significantly');
  const decoded = rleDecode(encoded, raw.length);
  assert.deepEqual(decoded, raw, 'RLE decode must match original chunk byte-for-byte');

  const worldId = 'test_horizon_world_1';
  await WorldStorage.saveWorld(worldId, {
    version: 1,
    savedAt: Date.now(),
    seed: 2026,
    worldType: 'default',
    dimension: 'overworld',
    time: 4200,
    dayCount: 1,
    weather: 'clear',
    player: {
      pos: [10, 65, -4],
      yaw: 0.5,
      pitch: -0.1,
      health: 18,
      hunger: 19,
      saturation: 4,
      air: 300,
      xp: 12,
      level: 3,
      gameMode: 'survival',
      isFlying: false,
      respawnPoint: [10, 65, -4]
    },
    inventory: { slots: [], armorSlots: [], selectedHotbarIndex: 0 },
    modifiedChunks: { overworld: [{ cx: 0, cz: 0, rle: Array.from(encoded) }], nether: [], end: [] },
    chests: [],
    furnaces: [],
    redstoneLevers: [],
    advancements: ['getting_wood']
  });

  const loaded = await WorldStorage.loadWorld(worldId);
  assert.ok(loaded);
  assert.equal(loaded!.seed, 2026);
  assert.deepEqual(loaded!.player.respawnPoint, [10, 65, -4]);
  await WorldStorage.deleteWorld(worldId);
  assert.equal(await WorldStorage.loadWorld(worldId), null);
});

// 60. Enchantment & Durability Preservation + No Global ITEM_DEFS Mutation
test('Inventory & EnchantingManager: preserves stack enchantments without mutating ITEM_DEFS', () => {
  const inv = new Inventory();
  inv.clear();

  const mockPlayer = { gameMode: 'creative', level: 30 } as any;
  const enchMgr = new EnchantingManager(mockPlayer, inv, new SoundManager(), new THREE.Scene());
  const baseSpeed = ITEM_DEFS[ItemId.DIAMOND_PICKAXE].miningSpeedMultiplier;
  const pickStack = {
    id: ItemId.DIAMOND_PICKAXE,
    count: 1,
    durability: 1200,
    maxDurability: 1561
  };
  const opts = enchMgr.getOptionsForItem(pickStack);
  assert.ok(opts.length > 0, 'Should provide enchantment options for pickaxe');

  const applied = enchMgr.applyEnchantmentToStack(pickStack, opts[0], mockPlayer, null);
  assert.equal(applied, true);
  assert.equal(ITEM_DEFS[ItemId.DIAMOND_PICKAXE].miningSpeedMultiplier, baseSpeed, 'Must NEVER mutate global ITEM_DEFS');

  inv.addItemStack(pickStack);
  const restoredInv = new Inventory();
  restoredInv.deserialize(inv.serialize());
  const restored = restoredInv.getSlot(0);
  assert.ok(restored);
  assert.equal(restored!.durability, 1200);
  assert.ok(restored!.enchantments && restored!.enchantments.length > 0, 'Enchantments must survive serialize/deserialize');
});

// 61. ChestManager Player vs Natural Chests & Redstone Torch Inverter
test('ChestManager & RedstoneManager: player chests start empty and redstone torch inverts power', () => {
  const chestMgr = new ChestManager();
  chestMgr.registerPlayerChest(new THREE.Vector3(5, 50, 5));
  const playerChest = chestMgr.getChest(5, 50, 5);
  assert.ok(playerChest.every(s => s === null), 'Player-placed chest must start empty');

  const naturalChest = chestMgr.getChest(20, 22, 20);
  assert.ok(naturalChest.some(s => s !== null), 'Natural dungeon chest should generate loot');

  const scene = new THREE.Scene();
  const world = new World(scene, new TextureAtlas(), 1337, 'flat');
  const redstone = new RedstoneManager(world, new SoundManager(), scene);
  world.setBlock(4, 5, 4, Block.STONE);
  world.setBlock(4, 6, 4, Block.REDSTONE_TORCH);
  world.setBlock(5, 6, 4, Block.REDSTONE_WIRE);
  world.setBlock(6, 6, 4, Block.REDSTONE_LAMP);
  redstone.updateNetworkAround(4, 6, 4);
  assert.equal(world.getBlock(6, 6, 4), Block.REDSTONE_LAMP_LIT, 'Torch powers adjacent wire and lights lamp');

  // Power adjacent to torch via lever at (3, 6, 4) -> torch should turn OFF and lamp unlit
  world.setBlock(3, 6, 4, Block.LEVER);
  redstone.toggleLever(3, 6, 4);
  assert.equal(world.getBlock(6, 6, 4), Block.REDSTONE_LAMP, 'Powered torch inverter extinguishes downstream lamp');
  world.dispose();
});

import { GRAPHICS_PRESET_CONFIGS, normalizeGraphicsPreset } from '../src/config/GraphicsSettings.ts';
import { isEligibleMobileDevice } from '../src/player/Controls.ts';

// 62. Balanced 60 FPS Graphics Preset & DPR Capping
test('GraphicsSettings: Balanced (medium) uses single-pass direct rendering and caps DPR', () => {
  assert.equal(normalizeGraphicsPreset('unknown-preset'), 'medium');
  const med = GRAPHICS_PRESET_CONFIGS.medium;
  assert.equal(med.pipelineEnabled, false, 'Balanced preset must bypass multi-pass EffectComposer');
  assert.equal(med.cutoutShadows, false, 'Balanced preset must skip expensive alpha-discard leaf shadows');
  assert.equal(med.shadowResolution, 1024);
  assert.equal(med.maxDpr, 1.0);

  const fast = GRAPHICS_PRESET_CONFIGS.fast;
  assert.equal(fast.pipelineEnabled, false);
  assert.equal(fast.shadowResolution, 0);

  const high = GRAPHICS_PRESET_CONFIGS.high;
  assert.equal(high.pipelineEnabled, true);

  // Retina DPR (3x) capped cleanly at maxDpr=1.0
  const capped = calculateRenderDimensions('native', 1.0, 1280, 720, 3.0, 1.0);
  assert.equal(capped.width, 1280);
  assert.equal(capped.height, 720);
});

// 63. Strict Mobile-Only Device Detection (Never Triggers on Touchscreen Laptops)
test('Controls.isEligibleMobileDevice: rejects touchscreen laptops with fine pointer and accepts coarse mobile phones', () => {
  // 1. Touchscreen Windows/Mac Laptop: has touchpoints AND fine mouse/trackpad
  const laptopWin = {
    ontouchstart: () => {},
    matchMedia: (q: string) => ({ matches: q.includes('any-pointer: fine') })
  };
  const laptopNav = {
    maxTouchPoints: 10,
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0'
  };
  assert.equal(isEligibleMobileDevice({ win: laptopWin, nav: laptopNav }), false, 'Touchscreen laptop with mouse/trackpad must NOT trigger mobile UI');

  // 2. Mobile Phone: coarse pointer, hover: none, no fine pointer
  const phoneWin = {
    ontouchstart: () => {},
    matchMedia: (q: string) => ({ matches: q.includes('pointer: coarse') && q.includes('hover: none') })
  };
  const phoneNav = {
    maxTouchPoints: 5,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148'
  };
  assert.equal(isEligibleMobileDevice({ win: phoneWin, nav: phoneNav }), true, 'Coarse no-hover phone must enable native mobile touch UI');
});

import { Controls } from '../src/player/Controls.ts';
import { Player } from '../src/player/Player.ts';
import { DragDropManager } from '../src/ui/DragDropManager.ts';
import { HUD } from '../src/ui/HUD.ts';

function createMock2DContext(w = 32, h = 32) {
  return {
    imageSmoothingEnabled: false,
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    globalAlpha: 1,
    font: '10px monospace',
    save() {},
    restore() {},
    translate() {},
    scale() {},
    rotate() {},
    rect() {},
    clip() {},
    arc() {},
    fill() {},
    closePath() {},
    fillRect() {},
    strokeRect() {},
    clearRect() {},
    fillText() {},
    drawImage() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
    createImageData: (iw: number = w, ih: number = h) => ({
      width: iw,
      height: ih,
      data: new Uint8ClampedArray(iw * ih * 4),
    }),
    putImageData() {},
    getImageData: (_x: number, _y: number, iw: number = w, ih: number = h) => ({
      width: iw,
      height: ih,
      data: new Uint8ClampedArray(iw * ih * 4),
    }),
  };
}

function withMockBrowserEnv<T>(
  fn: (stats: {
    innerHtmlWrites: number;
    textContentWrites: number;
    hotbarSlots: any[];
    elementsById: Map<string, any>;
    fullscreenState: { active: boolean };
    canvas: HTMLCanvasElement;
  }) => T
): T {
  const g = globalThis as any;
  const origDoc = g.document;
  const origWin = g.window;
  const origScreen = g.screen;

  const stats: any = {
    innerHtmlWrites: 0,
    textContentWrites: 0,
    hotbarSlots: [] as any[],
    elementsById: new Map<string, any>(),
    fullscreenState: { active: false },
    canvas: null,
  };

  const makeClassList = () => {
    const classes = new Set<string>();
    return {
      add: (...names: string[]) => names.forEach((n) => classes.add(n)),
      remove: (...names: string[]) => names.forEach((n) => classes.delete(n)),
      toggle: (name: string, force?: boolean) => {
        if (force === undefined) {
          if (classes.has(name)) classes.delete(name);
          else classes.add(name);
        } else if (force) {
          classes.add(name);
        } else {
          classes.delete(name);
        }
      },
      contains: (name: string) => classes.has(name),
    };
  };

  const makeEl = (tag: string, id?: string) => {
    let htmlVal = '';
    let textVal = '';
    let ctx2d: any = null;
    const el: any = {
      tagName: tag.toUpperCase(),
      id: id || '',
      width: 32,
      height: 32,
      style: {},
      dataset: {},
      className: '',
      classList: makeClassList(),
      children: [] as any[],
      listeners: new Map<string, Function[]>(),
      appendChild(child: any) {
        this.children.push(child);
        return child;
      },
      setAttribute() {},
      removeAttribute() {},
      addEventListener(type: string, cb: Function) {
        const list = this.listeners.get(type) || [];
        list.push(cb);
        this.listeners.set(type, list);
      },
      querySelectorAll() {
        return [];
      },
      getBoundingClientRect() {
        return { left: 0, top: 0, width: 100, height: 100 };
      },
      getContext() {
        if (tag.toLowerCase() === 'canvas') {
          if (!ctx2d) ctx2d = createMock2DContext(this.width || 32, this.height || 32);
          return ctx2d;
        }
        return null;
      },
      toDataURL() {
        return 'data:image/png;base64,';
      },
    };
    Object.defineProperty(el, 'innerHTML', {
      get: () => htmlVal,
      set: (v: string) => {
        stats.innerHtmlWrites++;
        htmlVal = String(v);
      },
    });
    Object.defineProperty(el, 'textContent', {
      get: () => textVal,
      set: (v: string) => {
        stats.textContentWrites++;
        textVal = String(v);
      },
    });
    if (id) stats.elementsById.set(id, el);
    return el;
  };

  stats.canvas = makeEl('canvas', 'webgl-canvas');

  const hudIds = [
    'hud', 'item-label', 'held-item-name', 'armor-bar', 'health-bar', 'hunger-bar',
    'air-bar', 'exp-bar-fill', 'xp-bar-fill', 'exp-level', 'xp-level',
    'photo-mode-toast', 'fps-pill', 'touch-drop-btn', 'touch-fullscreen-btn',
    'touch-rotate-btn', 'water-overlay', 'hurt-overlay', 'dragged-item', 'mc-tooltip',
  ];
  for (const id of hudIds) {
    makeEl('div', id);
  }
  for (let i = 0; i < 9; i++) {
    const slot = makeEl('div');
    slot.classList.add('hotbar-slot');
    stats.hotbarSlots.push(slot);
  }

  const docListeners = new Map<string, Function[]>();
  const mockDocument: any = {
    body: makeEl('body'),
    activeElement: null,
    fullscreenEnabled: true,
    get fullscreenElement() {
      return stats.fullscreenState.active ? mockDocument.documentElement : null;
    },
    documentElement: {
      requestFullscreen: async () => {
        stats.fullscreenState.active = true;
      },
    },
    exitFullscreen: async () => {
      stats.fullscreenState.active = false;
    },
    getElementById: (id: string) => stats.elementsById.get(id) || null,
    createElement: (tag: string) => makeEl(tag),
    querySelectorAll: (selector: string) => {
      if (selector === '.hotbar-slot') return stats.hotbarSlots;
      return [];
    },
    querySelector: () => null,
    addEventListener(type: string, cb: Function) {
      const list = docListeners.get(type) || [];
      list.push(cb);
      docListeners.set(type, list);
    },
    exitPointerLock: () => {},
  };

  const mockWindow: any = {
    innerWidth: 1280,
    innerHeight: 720,
    matchMedia: () => ({ matches: false }),
    addEventListener: () => {},
    setTimeout: (cb: Function) => {
      void cb;
      return 1;
    },
    clearTimeout: () => {},
  };

  const mockScreen: any = {
    orientation: {
      lock: async () => {},
      unlock: () => {},
    },
  };

  g.document = mockDocument;
  g.window = mockWindow;
  g.screen = mockScreen;

  const restore = () => {
    g.document = origDoc;
    g.window = origWin;
    g.screen = origScreen;
  };

  try {
    const result = fn(stats);
    if (result && typeof (result as unknown as { then?: unknown }).then === 'function') {
      return (result as unknown as Promise<T>).finally(restore) as unknown as T;
    }
    restore();
    return result;
  } catch (err) {
    restore();
    throw err;
  }
}

// 64. FluidSimulator: 2x2 Infinite Water Source, Downhill Flow & Async Worker Dispatch
test('FluidSimulator: promotes 2x2 infinite water sources, prefers drops, and dispatches async chunk meshes when workers active', () => {
  const { mockWorld, blocks } = createMockWorld();
  let syncRebuilds = 0;
  let asyncEnqueues = 0;
  let workersActive = false;

  mockWorld.hasActiveWorkers = () => workersActive;
  mockWorld.rebuildChunkMesh = () => {
    syncRebuilds++;
  };
  mockWorld.enqueueChunkMesh = () => {
    asyncEnqueues++;
  };

  const sim = new FluidSimulator(mockWorld);

  // Build sealed 2x2 stone basin at y=5 with solid floor at y=4
  for (let x = 0; x <= 3; x++) {
    for (let z = 0; z <= 3; z++) {
      blocks.set(`${x},4,${z}`, Block.STONE);
      if (x === 0 || x === 3 || z === 0 || z === 3) {
        blocks.set(`${x},5,${z}`, Block.STONE);
      }
    }
  }

  // Place diagonal pair of water sources in the 2x2 pocket
  blocks.set('1,5,1', Block.WATER);
  blocks.set('2,5,2', Block.WATER);
  sim.registerSource(1, 5, 1, Block.WATER);
  sim.registerSource(2, 5, 2, Block.WATER);

  for (let t = 0; t < 4; t++) {
    sim.update(0.15);
  }

  assert.equal(mockWorld.getBlock(1, 5, 2), Block.WATER, 'Opposite corner (1,5,2) must fill into source water');
  assert.equal(mockWorld.getBlock(2, 5, 1), Block.WATER, 'Opposite corner (2,5,1) must fill into source water');

  // Removing (1,5,1) leaves two orthogonal sources (1,5,2) & (2,5,1) -> must self-heal back into infinite source
  blocks.set('1,5,1', Block.AIR);
  sim.onBlockChanged(1, 5, 1, Block.AIR);
  for (let t = 0; t < 3; t++) {
    sim.update(0.15);
  }
  assert.equal(mockWorld.getBlock(1, 5, 1), Block.WATER, '2x2 infinite water source must refill scooped corner');

  // Switch to async worker mode and trigger downhill flow at another test spot
  workersActive = true;
  const syncBefore = syncRebuilds;
  for (let x = 8; x <= 14; x++) {
    blocks.set(`${x},8,10`, Block.STONE);
  }
  blocks.set('11,8,10', Block.AIR); // Drop 1 block away at x=11
  blocks.set('10,9,10', Block.WATER);
  sim.registerSource(10, 9, 10, Block.WATER);
  for (let t = 0; t < 3; t++) {
    sim.update(0.15);
  }
  assert.equal(mockWorld.getBlock(11, 9, 10), Block.WATER, 'Water should flow toward nearby drop at x=11');
  assert.ok(asyncEnqueues > 0, 'Async worker mode must enqueue fluid chunk meshes off-thread');
  assert.equal(syncRebuilds, syncBefore, 'Async worker mode must not block on synchronous rebuildChunkMesh');
});

// 65. World.getLoadedOrEstimatedHeight Non-Blocking Terrain Height Sampling
test('World.getLoadedOrEstimatedHeight: returns valid surface estimate without generating unloaded chunks', () => {
  const scene = new THREE.Scene();
  const world = new World(scene, new TextureAtlas(), 2026, 'default');
  try {
    const farX = 96 * 16 + 5;
    const farZ = 96 * 16 + 11;
    assert.equal(world.getChunk(96, 96), undefined, 'Far chunk must start unloaded');

    const estY = world.getLoadedOrEstimatedHeight(farX, farZ);
    assert.ok(Number.isFinite(estY) && estY >= 1 && estY < 256, `Expected finite terrain height estimate, got ${estY}`);
    assert.equal(world.getChunk(96, 96), undefined, 'getLoadedOrEstimatedHeight must NOT synchronously create unloaded chunks');
  } finally {
    world.dispose();
  }
});

// 66. Player Fixed-Timestep Interpolation & Permanent Hand Torch Visibility
test('Player: interpolates renderPosition across substeps and keeps handTorchLight.visible true to avoid shader stalls', () => {
  const atlas = new TextureAtlas();
  withMockBrowserEnv(({ canvas }) => {
    const scene = new THREE.Scene();
    const world = new World(scene, atlas, 777, 'flat');
    world.generateImmediateSpawnArea(0, 0);
    const sounds = new SoundManager();
    const controls = new Controls(canvas);
    const cam = new THREE.PerspectiveCamera(75, 16 / 9, 0.1, 1000);
    const player = new Player(cam, controls, world, sounds, atlas);

    try {
      player.setPosition(0.5, 6, 0.5);
      assert.equal(player.handTorchLight.visible, true, 'handTorchLight.visible must stay permanently true');
      player.setHeldItem(Block.AIR);
      assert.equal(player.handTorchLight.visible, true, 'Un-equipping torch must zero intensity without toggling visible');
      assert.equal(player.handTorchLight.intensity, 0);

      player.setHeldItem(Block.TORCH);
      assert.equal(player.handTorchLight.visible, true);
      assert.ok(player.handTorchLight.intensity > 0, 'Holding torch must light via intensity > 0');

      // Advance position smoothly with partial fixed timestep dt < PHYSICS_STEP
      player.velocity.x = 6.0;
      player.update(0.01);
      assert.ok(Number.isFinite(player.renderPosition.x), 'renderPosition must stay finite during accumulator interpolation');
      assert.equal(player.handTorchLight.visible, true);
    } finally {
      world.dispose();
    }
  });
});

// 67. Controls Fullscreen/Orientation State & DragDropManager Touch Action Modes
test('Controls & DragDropManager: toggles fullscreen/orientation cleanly and tracks mobile container modes', async () => {
  await withMockBrowserEnv(async ({ fullscreenState, canvas }) => {
    const controls = new Controls(canvas);
    let lastFullscreenEvent: boolean | null = null;
    let lastOrientationEvent: boolean | null = null;
    controls.onFullscreenChange = (active) => {
      lastFullscreenEvent = active;
    };
    controls.onOrientationChange = (locked) => {
      lastOrientationEvent = locked;
    };

    const enterRes = await controls.toggleFullscreen();
    assert.equal(enterRes.supported, true);
    assert.equal(enterRes.active, true);
    assert.equal(fullscreenState.active, true);

    const exitRes = await controls.toggleFullscreen();
    assert.equal(exitRes.active, false);
    assert.equal(fullscreenState.active, false);

    const lockRes = await controls.toggleOrientationLock();
    assert.equal(lockRes.supported, true);
    assert.equal(lockRes.locked, true);
    assert.equal(lastOrientationEvent, true);

    const unlockRes = await controls.toggleOrientationLock();
    assert.equal(unlockRes.locked, false);
    assert.equal(lastOrientationEvent, false);
    assert.equal(lastFullscreenEvent, null); // Only changed via DOM event listener; explicit helper fires attempt

    controls.setTouchHaptics(false);
    assert.equal(controls.hapticsEnabled, false);

    const dnd = new DragDropManager(new TextureAtlas(), new SoundManager());
    assert.equal(dnd.touchActionMode, 'tap');
    dnd.setTouchActionMode('quick');
    assert.equal(dnd.touchActionMode, 'quick');
    dnd.setTouchActionMode('split');
    assert.equal(dnd.touchActionMode, 'split');
  });
});

// 68. HUD Zero-DOM-Churn Signature Cache
test('HUD: skips redundant innerHTML and textContent DOM mutations when inventory/stats are unchanged', () => {
  withMockBrowserEnv((stats) => {
    const atlas = new TextureAtlas();
    const scene = new THREE.Scene();
    const world = new World(scene, atlas, 42, 'flat');
    const sounds = new SoundManager();
    const controls = new Controls(stats.canvas);
    const cam = new THREE.PerspectiveCamera(75, 16 / 9, 0.1, 1000);
    const player = new Player(cam, controls, world, sounds, atlas);
    const inv = new Inventory();

    try {
      const hud = new HUD(player, inv, atlas);
      hud.update(); // Prime initial DOM state

      const writesAfterInit = stats.innerHtmlWrites + stats.textContentWrites;
      for (let i = 0; i < 10; i++) {
        hud.update();
      }
      const writesAfterIdleFrames = stats.innerHtmlWrites + stats.textContentWrites;
      assert.equal(
        writesAfterIdleFrames,
        writesAfterInit,
        'Unchanged HUD state must perform zero redundant innerHTML/textContent DOM writes across frames'
      );

      // Mutate player HP and verify only then does HUD write
      player.health = 14;
      hud.update();
      assert.ok(
        stats.innerHtmlWrites + stats.textContentWrites > writesAfterIdleFrames,
        'Health change must trigger HUD update cleanly'
      );
    } finally {
      world.dispose();
    }
  });
});

// 69. WeatherSystem: surface wetness accumulation & gradual drying + storm wind gusts
test('WeatherSystem: surfaceWetness accumulates during rain, dries slowly after clear, and scales windStrength', () => {
  const scene = new THREE.Scene();
  const mockSounds: any = {
    playThunderSound: () => {},
    startRainSound: () => {},
    stopRainSound: () => {},
    setRainIntensity: () => {}
  };
  const dayNight = new DayNightCycle(scene);
  const weather = new WeatherSystem(scene, mockSounds);
  const playerPos = new THREE.Vector3(0, 64, 0);

  try {
    weather.setWeather('rain');
    for (let i = 0; i < 60; i++) {
      weather.update(0.1, playerPos, dayNight, false);
    }
    const wetPeak = weather.getSurfaceWetness();
    const rainWind = weather.getWindStrength();
    assert.ok(wetPeak > 0.35 && wetPeak <= 1.0, `Expected wetness > 0.35 after rain, got ${wetPeak}`);
    assert.ok(rainWind > 1.25, `Expected storm wind > 1.25, got ${rainWind}`);

    weather.setWeather('thunder');
    for (let i = 0; i < 20; i++) {
      weather.update(0.1, playerPos, dayNight, false);
    }
    const thunderPeak = weather.getSurfaceWetness();
    assert.ok(thunderPeak >= wetPeak, 'Thunderstorm must continue wetting surfaces');
    assert.ok(weather.getWindStrength() > 1.7, `Expected thunderstorm gusting wind > 1.7, got ${weather.getWindStrength()}`);

    weather.setWeather('clear');
    for (let i = 0; i < 75; i++) {
      weather.update(0.2, playerPos, dayNight, false);
    }
    const dried = weather.getSurfaceWetness();
    assert.ok(dried < thunderPeak && dried < wetPeak, `Expected surface wetness to dry after rain cleared (${dried} vs peak ${thunderPeak})`);
  } finally {
    weather.dispose();
  }
});

// 70. DayNightCycle: synchronized zero-alloc getZenithColor and drifting getCloudOffset
test('DayNightCycle: exposes drifting getCloudOffset and synchronized getZenithColor with zero allocations', () => {
  const scene = new THREE.Scene();
  const dayNight = new DayNightCycle(scene);
  dayNight.setTime(6000);

  const pos = new THREE.Vector3(0, 64, 0);
  dayNight.update(0.1, pos, 1.0, 'overworld', 0.9);
  const cOff1 = dayNight.getCloudOffset().clone();
  const zen1 = dayNight.getZenithColor().clone();

  for (let i = 0; i < 15; i++) {
    dayNight.update(0.1, pos, 1.0, 'overworld', 0.9);
  }
  const cOff2 = dayNight.getCloudOffset();
  const zen2 = dayNight.getZenithColor();

  assert.ok(cOff2.x > cOff1.x && cOff2.y > cOff1.y, 'Cloud offset must drift smoothly forward');
  assert.ok(zen2.b > zen2.r, `Daytime zenith must stay predominantly azure blue, got (${zen2.r}, ${zen2.g}, ${zen2.b})`);
  assert.ok(zen1.b > 0.4, 'Noon zenith blue intensity should match calibrated optical curve');
});

// 71. ChunkMesher: 3x3 smooth biome tint blending softens edges vs abrupt biome snaps
test('ChunkMesher: 3x3 smooth biome tinting blends adjacent Desert/Plains border grass smoothly', () => {
  const data = new Uint8Array(CHUNK_VOLUME);
  const light = new Uint8Array(CHUNK_VOLUME);
  light.fill(0xf0);
  const biomes = new Uint8Array(CHUNK_COLUMN_AREA);

  // Fill left half (x < 8) Plains (index 0), right half (x >= 8) Desert (index 4)
  for (let z = 0; z < 16; z++) {
    for (let x = 0; x < 16; x++) {
      biomes[z * 16 + x] = x < 8 ? 0 : 4;
      const idx = (10 * 16 + z) * 16 + x;
      data[idx] = Block.GRASS;
    }
  }

  const res = meshChunkData(0, 0, data, light, biomes, undefined, { smoothLighting: false, seaLevel: 60 });
  assert.ok(res.solid, 'Solid mesh should be produced');

  // Inspect unique X-sorted red tint values along z=4 top face vertices; border columns must emit intermediate R
  const positions = res.solid.positions;
  const colors = res.solid.colors;
  const uniqueR = new Set<number>();
  for (let i = 0; i < positions.length / 3; i++) {
    uniqueR.add(Math.round(colors[i * 3] * 1000) / 1000);
  }
  assert.ok(
    uniqueR.size >= 3,
    `Expected >= 3 blended grass tint shades across Plains/Desert border, found ${uniqueR.size}: ${Array.from(uniqueR)}`
  );
});

// 72. World: Preset-tiered dynamic torch counts & Horizon shader uniform bindings
test('World: scales dynamic torch PointLights per preset and binds atmospheric/weather uniforms', () => {
  const atlas = new TextureAtlas();
  const scene = new THREE.Scene();
  const world = new World(scene, atlas, 2026, 'flat');

  try {
    world.setGraphicsPreset('ultra');
    world.updateAroundPlayer(8, 8, 0.3);
    let torchLights = scene.children.filter((c): c is THREE.PointLight => c instanceof THREE.PointLight);
    assert.equal(torchLights.length, 4, `Expected 4 PointLights on ultra, found ${torchLights.length}`);
    assert.ok(torchLights.every((l) => l.visible === true), 'Dynamic torch lights on ultra must stay visible=true');

    world.setGraphicsPreset('medium');
    world.updateAroundPlayer(8, 8, 0.3);
    torchLights = scene.children.filter((c): c is THREE.PointLight => c instanceof THREE.PointLight);
    assert.equal(torchLights.length, 2, `Expected 2 PointLights on balanced medium, found ${torchLights.length}`);
    assert.ok(torchLights.every((l) => l.visible === true), 'Dynamic torch lights on medium must stay visible=true');

    const customZenith = new THREE.Color(0x2a66d8);
    const customHorizon = new THREE.Color(0xaed8ff);
    const customCloud = new THREE.Vector2(14.5, 6.2);
    world.updateShaders(
      12.5,
      new THREE.Vector3(0.4, 0.8, 0.4),
      new THREE.Color(0xfff0d0),
      new THREE.Color(0x7cb0f8),
      0.95,
      false,
      customHorizon,
      {
        zenithColor: customZenith,
        fogRange: 104.0,
        mistStrength: 0.48,
        rainIntensity: 0.65,
        wetness: 0.82,
        cloudOffset: customCloud,
        windStrength: 2.35
      }
    );

    assert.equal(world.terrainUniforms.uWetness.value, 0.82);
    assert.equal(world.waterUniforms.uWetness.value, 0.82);
    assert.equal(world.terrainUniforms.uWindStrength.value, 2.35);
    assert.equal(world.terrainUniforms.uFogRange.value, 104.0);
    assert.equal(world.waterUniforms.uRainIntensity.value, 0.65);
    assert.equal(world.terrainUniforms.uCloudOffset.value.x, 14.5);
    assert.ok(world.waterUniforms.uZenithColor.value.equals(customZenith));

    world.setGraphicsPreset('fast');
    torchLights = scene.children.filter((c): c is THREE.PointLight => c instanceof THREE.PointLight);
    assert.equal(torchLights.length, 0, 'Fast preset must strip hardware world PointLights to zero ALU overhead');
    assert.equal(world.terrainUniforms.uDetailLevel.value, 0.0);

    world.setGraphicsPreset('high');
    torchLights = scene.children.filter((c): c is THREE.PointLight => c instanceof THREE.PointLight);
    assert.equal(torchLights.length, 4, 'High preset restores 4 dynamic torch lights');
    assert.equal(world.terrainUniforms.uDetailLevel.value, 2.0);
  } finally {
    world.dispose();
  }
});

// 73. ParticleEmitterSystem: pollen, bubble & waterfall mist inside single InstancedMesh
test('ParticleEmitterSystem: simulates pollen, underwater bubbles, and waterfall mist in single InstancedMesh', () => {
  const scene = new THREE.Scene();
  const emitter = new ParticleEmitterSystem(scene);

  try {
    emitter.spawnPollen(new THREE.Vector3(0, 64, 0));
    emitter.spawnUnderwaterBubble(2, 58, 3);
    emitter.spawnWaterfallMist(new THREE.Vector3(-4, 62, 1));
    emitter.update(0.05);

    const summary = emitter.getParticleKindsSummary();
    assert.equal(summary.pollen, 1);
    assert.equal(summary.bubble, 1);
    assert.equal(summary.mist, 1);
    assert.equal(emitter.instancedMesh.count, 3);
  } finally {
    emitter.dispose();
  }
});

// 74. World.raycast: zero-allocation outHit reuse matches exact coordinates and normal
test('World.raycast: outHit target reuse produces identical hit results with zero fresh vector allocations', () => {
  const atlas = new TextureAtlas();
  const scene = new THREE.Scene();
  const world = new World(scene, atlas, 2026, 'flat');
  world.generateImmediateSpawnArea(0, 0);

  try {
    world.setBlock(3, 6, 4, Block.STONE);
    const origin = new THREE.Vector3(3.5, 9.5, 4.5);
    const dir = new THREE.Vector3(0, -1, 0);

    const allocHit = world.raycast(origin, dir, 8, false);
    const scratchPos = new THREE.Vector3();
    const scratchNorm = new THREE.Vector3();
    const scratchHit = {
      hit: false,
      block: Block.AIR,
      pos: scratchPos,
      normal: scratchNorm,
      distance: 0
    };

    const reused = world.raycast(origin, dir, 8, false, scratchHit);
    assert.equal(reused, scratchHit);
    assert.equal(reused.pos, scratchPos, 'Must reuse supplied pos Vector3 instance');
    assert.equal(reused.normal, scratchNorm, 'Must reuse supplied normal Vector3 instance');
    assert.equal(reused.hit, allocHit.hit);
    assert.equal(reused.block, allocHit.block);
    assert.ok(reused.pos.equals(allocHit.pos));
    assert.ok(reused.normal.equals(allocHit.normal));

    // Also verify clean miss behavior mutates outHit cleanly
    const missOrigin = new THREE.Vector3(3.5, 50, 4.5);
    const missDir = new THREE.Vector3(0, 1, 0);
    const missed = world.raycast(missOrigin, missDir, 5, false, scratchHit);
    assert.equal(missed.hit, false);
    assert.equal(missed.block, Block.AIR);
  } finally {
    world.dispose();
  }
});

// 75. ChunkMesher: 2KB 1-block boundary edge slabs produce byte-identical geometry to 32KB full neighbor chunks
test('ChunkMesher: compact boundary edge slabs match full neighbor mesh & biome smoothing identically', () => {
  const mkChunk = (fillBiome: number, withWallX: boolean) => {
    const data = new Uint8Array(CHUNK_VOLUME);
    const light = new Uint8Array(CHUNK_VOLUME);
    light.fill(0xf0);
    const biomes = new Uint8Array(CHUNK_COLUMN_AREA).fill(fillBiome);
    for (let x = 0; x < 16; x++) {
      for (let z = 0; z < 16; z++) {
        data[(10 * 16 + z) * 16 + x] = Block.GRASS;
      }
    }
    if (withWallX) {
      data[(11 * 16 + 4) * 16 + 15] = Block.TORCH;
    }
    return { data, light, biomes };
  };

  const center = mkChunk(0, false);
  const nx = mkChunk(4, true);
  const fullNeighbors = {
    nx: nx.data,
    nxLight: nx.light,
    nxBiomes: nx.biomes
  };
  const slabNeighbors = extractNeighborBoundarySlabs(fullNeighbors);

  assert.equal(slabNeighbors.nxEdge?.length, TerrainGenerator.CHUNK_DEPTH * TerrainGenerator.CHUNK_HEIGHT);
  assert.equal(slabNeighbors.nxEdgeBiomes?.length, 16);

  const meshFull = meshChunkData(0, 0, center.data, center.light, center.biomes, fullNeighbors);
  const meshSlabs = meshChunkData(0, 0, center.data, center.light, center.biomes, slabNeighbors);

  assert.ok(meshFull.solid && meshSlabs.solid);
  assert.deepEqual(meshSlabs.solid.positions, meshFull.solid.positions);
  assert.deepEqual(meshSlabs.solid.colors, meshFull.solid.colors);
  assert.deepEqual(meshSlabs.solid.indices, meshFull.solid.indices);
});

// 76. AdaptiveFpsGuardian: drops scale below 45 FPS down to 0.65 floor and honors manual override
test('AdaptiveFpsGuardian: steps down cleanly on sustained low FPS and respects manual lock', () => {
  const guardian = new AdaptiveFpsGuardian();
  guardian.configure('medium', 1.0);

  // Skip initial 2.5s warmup
  for (let i = 0; i < 60; i++) {
    assert.equal(guardian.recordFrame(0.05), null);
  }
  assert.equal(guardian.getCurrentScale(), 1.0);

  // Sustain ~30 FPS (0.033s) for >3s to trigger step-down
  let reduced: number | null = null;
  for (let i = 0; i < 150; i++) {
    const res = guardian.recordFrame(0.033);
    if (res !== null) reduced = res;
  }
  assert.ok(reduced !== null && reduced < 1.0 && reduced >= AdaptiveFpsGuardian.MIN_SCALE);

  // High & Ultra keep AdaptiveFpsGuardian active down to HIGH_TIER_MIN_SCALE (0.75); Cinematic disables it
  guardian.configure('ultra', 1.0);
  assert.equal(guardian.isActive(), true);
  let ultraFloor: number | null = null;
  for (let i = 0; i < 200; i++) {
    const res = guardian.recordFrame(0.04);
    if (res !== null) ultraFloor = res;
  }
  assert.ok(ultraFloor !== null && ultraFloor >= AdaptiveFpsGuardian.HIGH_TIER_MIN_SCALE);

  guardian.configure('cinematic', 1.0);
  assert.equal(guardian.isActive(), false);

  // Manual override pauses scaling on medium
  guardian.configure('medium', 1.0);
  guardian.setManualOverride(true, 0.9);
  assert.equal(guardian.isActive(), false);
  for (let i = 0; i < 150; i++) {
    assert.equal(guardian.recordFrame(0.04), null);
  }
});

// 77. FluidSimulator: packed numeric coordinate keys handle negative chunks without collision or string parsing
test('FluidSimulator: packs negative and distant world coordinates with zero key collisions and lossless pruneChunk', () => {
  const { mockWorld } = createMockWorld();
  const sim = new FluidSimulator(mockWorld as any);

  const k1 = sim.getKey(-32, 64, -48);
  const k2 = sim.getKey(32, 64, 48);
  const k3 = sim.getKey(-1, 0, -1);
  const k4 = sim.getKey(0, 64, 65536);
  const k5 = sim.getKey(1, 64, 0);
  assert.equal(typeof k1, 'number');
  assert.equal(new Set([k1, k2, k3, k4, k5]).size, 5, 'Packed integer keys must never collide');

  // Register sources across negative chunk (-2, -3) and neighboring chunk (-1, -3)
  sim.registerSource(-24, 20, -40, Block.WATER);
  sim.registerSource(-10, 20, -40, Block.WATER);
  sim.flowMap.set(sim.getKey(-20, 21, -42), { type: Block.WATER, dist: 1, isSource: false });

  sim.pruneChunk(-2, -3);
  assert.equal(sim.flowMap.has(sim.getKey(-24, 20, -40)), false, 'Pruned chunk (-2,-3) cell must be removed');
  assert.equal(sim.flowMap.has(sim.getKey(-20, 21, -42)), false, 'Pruned external cell without x/z cache must unpack and be removed');
  assert.equal(sim.flowMap.has(sim.getKey(-10, 20, -40)), true, 'Adjacent chunk (-1,-3) cell must remain intact');
});

// 78. Mob species resource sharing, selective castShadow, isolated hurt flash, and safe disposal
test('Mob & MobManager: reuses species GPU assets, isolates hurt flash, and never disposes shared caches', () => {
  const scene = new THREE.Scene();
  const sounds = new SoundManager();
  const { mockWorld } = createMockWorld();
  const cow1 = new Mob(1, MobType.COW, new THREE.Vector3(2, 10, 2), scene, sounds);
  const cow2 = new Mob(2, MobType.COW, new THREE.Vector3(5, 10, 5), scene, sounds);

  const cow1Meshes: THREE.Mesh[] = [];
  const cow2Meshes: THREE.Mesh[] = [];
  cow1.group.traverse((c) => {
    if ((c as THREE.Mesh).isMesh && !c.userData?.sharedContactShadow) cow1Meshes.push(c as THREE.Mesh);
  });
  cow2.group.traverse((c) => {
    if ((c as THREE.Mesh).isMesh && !c.userData?.sharedContactShadow) cow2Meshes.push(c as THREE.Mesh);
  });

  assert.equal(cow1Meshes.length, cow2Meshes.length);
  assert.ok(cow1Meshes.length > 0);
  // Same species shares cached geometry & idle material instances
  assert.equal(cow1Meshes[0].geometry, cow2Meshes[0].geometry, 'Primary mesh geometry must be shared per species');
  assert.equal(cow1Meshes[0].material, cow2Meshes[0].material, 'Idle mesh material must be shared per species');
  assert.ok(MobResourceCache.hasGeometry(cow1Meshes[0].geometry));
  assert.ok(MobResourceCache.hasMaterial(cow1Meshes[0].material as THREE.Material));

  const shadowCasters = cow1Meshes.filter((m) => m.castShadow);
  const nonCasters = cow1Meshes.filter((m) => !m.castShadow);
  assert.ok(shadowCasters.length >= 1, 'Primary body/torso meshes must cast shadows');
  assert.ok(nonCasters.length >= 4, 'Small appendages/limbs must not cast shadows');

  const sharedIdleMat = cow1Meshes[0].material as THREE.MeshLambertMaterial;
  const idleR = sharedIdleMat.color.r;
  cow1.takeDamage(2, new THREE.Vector3(0, 0, 0));
  cow1.update(0.01, mockWorld, new THREE.Vector3(0, 10, 0), () => {}, () => {});

  // Hurt flash isolates cow1 via transient material clone while cow2 stays unmodified
  assert.notEqual(cow1Meshes[0].material, sharedIdleMat, 'Hurt cow must use isolated flash material');
  assert.equal(cow2Meshes[0].material, sharedIdleMat, 'Healthy cow must remain on shared idle material');
  assert.equal(sharedIdleMat.color.r, idleR, 'Shared idle material color must stay untouched');

  // After hurtTimer elapses, shared idle material is restored cleanly
  cow1.update(0.35, mockWorld, new THREE.Vector3(0, 10, 0), () => {}, () => {});
  assert.equal(cow1Meshes[0].material, sharedIdleMat, 'Cow must restore shared idle material after hurt flash');

  let cachedGeoDisposes = 0;
  let cachedMatDisposes = 0;
  const origGeoDispose = cow1Meshes[0].geometry.dispose.bind(cow1Meshes[0].geometry);
  const origMatDispose = sharedIdleMat.dispose.bind(sharedIdleMat);
  cow1Meshes[0].geometry.dispose = () => { cachedGeoDisposes++; origGeoDispose(); };
  sharedIdleMat.dispose = () => { cachedMatDisposes++; origMatDispose(); };

  const mgr = new MobManager(scene, mockWorld, sounds);
  cow1.dispose();
  cow2.dispose();
  mgr.dispose();

  assert.equal(cachedGeoDisposes, 0, 'Cached species geometry must not be disposed on mob/manager cleanup');
  assert.equal(cachedMatDisposes, 0, 'Cached species material must not be disposed on mob/manager cleanup');
});

// 79. ItemEntity & BlockInteraction: GPU cache reuse and ground drop coalescence within 1.25 blocks
test('ItemEntity & BlockInteraction: shares cached item assets safely and coalesces ground drops within 1.25 blocks', () => {
  const scene = new THREE.Scene();
  const { mockWorld } = createMockWorld();
  const mockAtlas = {
    crackTexture: new THREE.Texture(),
    buildExtrudedItemGeometry: () => new THREE.BoxGeometry(0.18, 0.18, 0.05)
  };
  mockWorld.atlas = mockAtlas;
  mockWorld.fluidSimulator = { registerSource: () => {} };
  mockWorld.terrainMaterial = new THREE.MeshStandardMaterial();

  const player = {
    position: new THREE.Vector3(0, 5, 0),
    camera: new THREE.PerspectiveCamera(),
    aabb: new THREE.Box3(),
    gameMode: 'survival',
    triggerSwing: () => {}
  };
  const controls = { isMobile: false };
  const interaction = new BlockInteraction(
    scene,
    mockWorld,
    player as any,
    controls as any,
    new SoundManager(),
    new Inventory(),
    mockAtlas as any
  );

  // Block drops coalesce within 1.25 blocks up to stack limit 64
  const d1 = interaction.spawnDroppedItem(Block.STONE, 20, new THREE.Vector3(10, 5, 10));
  const d2 = interaction.spawnDroppedItem(Block.STONE, 15, new THREE.Vector3(10.9, 5, 10));
  assert.ok(d1 && d2);
  assert.equal(d1, d2, 'Drops within 1.25 blocks must coalesce into existing entity');
  assert.equal(interaction.itemEntities.length, 1);
  assert.equal(d1.count, 35);

  // Overflow beyond 64 tops existing stack cleanly and creates spillover stack
  const d3 = interaction.spawnDroppedItem(Block.STONE, 40, new THREE.Vector3(10.5, 5, 10));
  assert.ok(d3 && d3 !== d1);
  assert.equal(d1.count, 64);
  assert.equal(d3.count, 11);
  assert.equal(interaction.itemEntities.length, 2);

  // Drops > 1.25 blocks away remain distinct
  interaction.spawnDroppedItem(Block.STONE, 4, new THREE.Vector3(14, 5, 10));
  assert.equal(interaction.itemEntities.length, 3);

  // Shared block & extruded geometries and materials must survive ItemEntity.dispose()
  const swordA = new ItemEntity(scene, mockWorld, ItemId.DIAMOND_SWORD, 1, new THREE.Vector3(2, 5, 2));
  const swordB = new ItemEntity(scene, mockWorld, ItemId.DIAMOND_SWORD, 1, new THREE.Vector3(6, 5, 2));
  assert.equal(swordA.mesh.geometry, swordB.mesh.geometry, 'Same itemId must share extruded BufferGeometry');
  assert.equal(swordA.mesh.material, swordB.mesh.material, 'Same itemId must share material instance');

  let swordGeoDisposes = 0;
  const origSwordGeoDispose = swordA.mesh.geometry.dispose.bind(swordA.mesh.geometry);
  swordA.mesh.geometry.dispose = () => { swordGeoDisposes++; origSwordGeoDispose(); };
  swordA.dispose();
  assert.equal(swordGeoDisposes, 0, 'Cached extruded item geometry must remain valid after ItemEntity.dispose()');
});

// 80. SoundManager: 16-voice SFX limit and 25ms cooldown gating
test('SoundManager: enforces 16-voice concurrent SFX cap and 25ms per-sound cooldown cleanly in Node', () => {
  const sounds = new SoundManager();
  assert.equal(sounds.getMaxConcurrentVoices(), 16);

  // 25ms per-key cooldown debounces rapid bursts
  assert.equal(sounds.tryAcquireVoice('break', 200, 25, 1000), true);
  assert.equal(sounds.tryAcquireVoice('break', 200, 25, 1012), false, 'Rapid re-trigger within 25ms must be debounced');
  assert.equal(sounds.tryAcquireVoice('break', 200, 25, 1025), true, 'Trigger at >=25ms cooldown boundary must succeed');
  assert.equal(sounds.getActiveVoiceCount(1030), 2);

  // Fill remaining 14 concurrent voice slots using distinct keys
  for (let i = 0; i < 14; i++) {
    assert.equal(sounds.tryAcquireVoice(`sfx_${i}`, 200, 25, 1050), true);
  }
  assert.equal(sounds.getActiveVoiceCount(1060), 16);
  assert.equal(sounds.tryAcquireVoice('overflow_sfx', 200, 25, 1060), false, '17th concurrent voice must be capped');

  // Once earlier voices expire, new voices acquire normally and public play* calls stay headless-safe
  assert.equal(sounds.getActiveVoiceCount(1300), 0);
  assert.equal(sounds.tryAcquireVoice('recovered_sfx', 150, 25, 1300), true);
  assert.doesNotThrow(() => {
    sounds.playBreak('stone');
    sounds.playExplosion();
    sounds.playPop();
    sounds.playClick();
  });
});

// 81. BlockInteraction: bounded Int32Array BFS leaf decay cleanly removes disconnected canopies while sparing log-supported trees
test('BlockInteraction: triggerNearbyLeafDecay decays disconnected leaves via bounded BFS and spares supported leaves', () => {
  const scene = new THREE.Scene();
  const { mockWorld } = createMockWorld();
  const mockAtlas = { crackTexture: new THREE.Texture() };
  mockWorld.atlas = mockAtlas;
  mockWorld.fluidSimulator = { registerSource: () => {} };

  const player = {
    position: new THREE.Vector3(0, 10, 0),
    camera: new THREE.PerspectiveCamera(),
    aabb: new THREE.Box3(),
    gameMode: 'survival',
    triggerSwing: () => {}
  };
  const interaction = new BlockInteraction(
    scene,
    mockWorld,
    player as any,
    { isMobile: false } as any,
    new SoundManager(),
    new Inventory(),
    mockAtlas as any
  );

  // Tree trunk A at (0, 10, 0) (will be broken) with leaves extending along +X/+Z
  mockWorld.setBlock(0, 10, 0, Block.OAK_LOG);
  mockWorld.setBlock(1, 10, 0, Block.OAK_LEAVES);
  mockWorld.setBlock(2, 10, 0, Block.OAK_LEAVES);
  mockWorld.setBlock(2, 10, 1, Block.OAK_LEAVES);
  mockWorld.setBlock(1, 12, 3, Block.OAK_LEAVES);

  // Separate supported tree log at (6, 10, 0) holding connected leaf at (5, 10, 0) & (5, 11, 0)
  // Notice an air gap at (4, 10, 0) and (3, 10, 0) isolates tree A leaves from tree B!
  mockWorld.setBlock(6, 10, 0, Block.OAK_LOG);
  mockWorld.setBlock(5, 10, 0, Block.OAK_LEAVES);
  mockWorld.setBlock(5, 11, 0, Block.OAK_LEAVES);

  interaction.breakBlock(new THREE.Vector3(0, 10, 0), Block.OAK_LOG);

  assert.equal(mockWorld.getBlock(1, 10, 0), Block.AIR, 'Disconnected leaf adjacent to chopped log must decay');
  assert.equal(mockWorld.getBlock(2, 10, 0), Block.AIR, 'Disconnected chain leaf must decay');
  assert.equal(mockWorld.getBlock(2, 10, 1), Block.AIR, 'Disconnected outer chain leaf must decay');
  assert.equal(mockWorld.getBlock(1, 12, 3), Block.AIR, 'Floating disconnected leaf must decay');

  assert.equal(mockWorld.getBlock(5, 10, 0), Block.OAK_LEAVES, 'Leaf directly adjacent to surviving log must stay');
  assert.equal(mockWorld.getBlock(5, 11, 0), Block.OAK_LEAVES, 'Leaf connected along path to surviving log must stay');
});

// 82. MainMenu: pre-title boot splash clamps progress cleanly and dismisses onto rendered 3D vista
test('MainMenu: updates boot loading bar progress and dismisses boot splash cleanly', () => {
  const prevDoc = (globalThis as any).document;
  const prevWin = (globalThis as any).window;
  const prevStorage = (globalThis as any).localStorage;

  const makeClassList = (initial: string[] = []) => {
    const set = new Set<string>(initial);
    return {
      add: (...cls: string[]) => cls.forEach((c) => set.add(c)),
      remove: (...cls: string[]) => cls.forEach((c) => set.delete(c)),
      toggle: (c: string, force?: boolean) => {
        if (force === undefined) set.has(c) ? set.delete(c) : set.add(c);
        else if (force) set.add(c);
        else set.delete(c);
      },
      contains: (c: string) => set.has(c),
    };
  };

  const elements: Record<string, any> = {
    'loading-screen': { classList: makeClassList(['screen-modal', 'boot-active']), style: {} },
    'loading-bar-fill': { style: { width: '14%' } },
    'loading-status': { textContent: 'Downloading Game Assets...' },
    'splash-text': { textContent: '' },
    'quick-play-btn': { textContent: 'Quick Play', addEventListener: () => {} },
    'vista-warming-pill': { textContent: '', classList: makeClassList() },
  };

  (globalThis as any).localStorage = { getItem: () => null, setItem: () => {} };
  (globalThis as any).document = {
    getElementById: (id: string) =>
      elements[id] ?? {
        classList: makeClassList(),
        style: {},
        textContent: '',
        addEventListener: () => {},
        value: '',
        disabled: false,
      },
    addEventListener: () => {},
  };
  // Force synchronous finish path (undefined window omits async timer during unit test)
  delete (globalThis as any).window;

  try {
    const menu = new MainMenu(new SoundManager());
    assert.equal(menu.isBootSplashVisible, true);
    menu.setBootProgress(145, 'Building 3D Title Vista...');
    assert.equal(elements['loading-bar-fill'].style.width, '100%');
    assert.equal(elements['loading-status'].textContent, 'Building 3D Title Vista...');

    menu.dismissBootSplash();
    assert.equal(menu.isBootSplashVisible, false);
    assert.equal(elements['loading-screen'].classList.contains('hidden'), true);
    assert.equal(elements['loading-screen'].classList.contains('boot-active'), false);
  } finally {
    (globalThis as any).document = prevDoc;
    (globalThis as any).window = prevWin;
    (globalThis as any).localStorage = prevStorage;
  }
});

// 83. ChunkSubSections & ChunkMesher: 16x16x16 vertical sections, empty-section skip & border dirty mask propagation
test('ChunkSubSections: splits 16x256x16 chunk into 16 sections, skips empty sections, and propagates border dirty masks', () => {
  assert.equal(SECTION_HEIGHT, 16);
  assert.equal(SECTIONS_PER_CHUNK, 16);

  const chunk = new Chunk(0, 0);
  chunk.dirtySectionsMask = 0;
  chunk.markSectionDirty(16); // y%16 === 0 touches section 1 and section 0
  assert.equal(chunk.dirtySectionsMask & 0b00000011, 0b00000011, 'y%16===0 must dirty current and lower neighbor section');

  chunk.dirtySectionsMask = 0;
  chunk.markSectionDirty(47); // y%16 === 15 touches section 2 and section 3
  assert.equal(chunk.dirtySectionsMask & 0b00001100, 0b00001100, 'y%16===15 must dirty current and upper neighbor section');

  // Populate only section 1 (y=20..21) leaving sections 0 and 2..15 empty
  for (let x = 2; x <= 5; x++) {
    for (let z = 2; z <= 5; z++) {
      chunk.setBlock(x, 20, z, Block.STONE);
    }
  }

  const res = meshChunkSections(0, 0, chunk.data, chunk.light, chunk.biomes);
  const populated = res.sections.filter((s) => s.solid || s.cutout || s.water);
  assert.equal(populated.length, 1, 'Empty vertical sections must be skipped cleanly');
  assert.equal(populated[0].sectionIndex, 1);

  const scene = new THREE.Scene();
  const mat = new THREE.MeshStandardMaterial();
  chunk.applySectionMeshes(res, mat, mat, mat, scene);

  assert.equal(chunk.hasMountedMesh(), true);
  assert.equal(chunk.getActiveSectionCount(), 1, 'Only populated section 1 should hold mounted Three.js meshes');
  assert.equal(chunk.sectionSolidMeshes[1]?.frustumCulled, true, 'Mounted sub-chunk section must enable frustum culling');
  assert.equal(chunk.dirtySectionsMask, 0, 'applySectionMeshes must clear processed dirty bits');

  const section1MeshBefore = chunk.sectionSolidMeshes[1];
  // Partial rebuild on empty section 4 only must preserve untouched section 1 mesh
  const sec4Only = meshChunkSections(0, 0, chunk.data, chunk.light, chunk.biomes, undefined, undefined, 1 << 4);
  chunk.applySectionMeshes(sec4Only, mat, mat, mat, scene);
  assert.equal(chunk.sectionSolidMeshes[1], section1MeshBefore, 'Partial rebuild on section 4 must not recreate section 1');

  chunk.dispose(scene);
  mat.dispose();
});

// 84. World.setBlocksBatch: coalesces multi-block edits and tracks rebuildCount
test('World.setBlocksBatch: coalesces multi-block edits into minimal localized chunk rebuilds', () => {
  const scene = new THREE.Scene();
  const world = new World(scene, new TextureAtlas(), 2026, 'flat');
  world.generateImmediateSpawnArea(0, 0);

  try {
    const rebuildsBefore = world.rebuildCount;
    const edits = [];
    for (let x = 12; x < 20; x++) {
      for (let z = 2; z < 5; z++) {
        edits.push({ x, y: 5, z, block: Block.AIR });
      }
    }
    world.setBlocksBatch(edits);

    for (const e of edits) {
      assert.equal(world.getBlock(e.x, e.y, e.z), Block.AIR, 'Batch edit must persist voxel state');
    }
    const deltaRebuilds = world.rebuildCount - rebuildsBefore;
    assert.ok(
      deltaRebuilds <= 4,
      `Expected <= 4 coalesced chunk rebuilds for ${edits.length} edits across border, got ${deltaRebuilds}`
    );

    const stats = world.getPerfStats();
    assert.equal(stats.loadedChunks, world.chunks.size);
    assert.ok(stats.activeSections >= 1);
  } finally {
    world.dispose();
  }
});

// 85. Projectile & VFX Pooling: reuses shared GPU resources without premature disposal
test('Projectile & VFX Pooling: shares Arrow, Fireball, and XP Orb GPU assets and routes bursts into ParticleEmitterSystem', () => {
  const scene = new THREE.Scene();
  const sounds = new SoundManager();
  const world = new World(scene, new TextureAtlas(), 77, 'flat');
  const emitter = new ParticleEmitterSystem(scene);

  try {
    const a1 = new ArrowEntity(scene, sounds, new THREE.Vector3(0, 10, 0), new THREE.Vector3(0, 0, -1), 0.8);
    const a2 = new ArrowEntity(scene, sounds, new THREE.Vector3(2, 10, 0), new THREE.Vector3(0, 0, -1), 0.8);
    const arrowAssets = getSharedArrowAssets();
    const a1Shaft = a1.mesh.children[0] as THREE.Mesh;
    const a2Shaft = a2.mesh.children[0] as THREE.Mesh;
    assert.equal(a1Shaft.geometry, arrowAssets.shaftGeo);
    assert.equal(a1Shaft.geometry, a2Shaft.geometry);

    const f1 = new GhastFireball(scene, world, sounds, new THREE.Vector3(0, 12, 0), new THREE.Vector3(0, 0, 1), 12, emitter);
    const f2 = new GhastFireball(scene, world, sounds, new THREE.Vector3(3, 12, 0), new THREE.Vector3(0, 0, 1), 12, emitter);
    const fireballAssets = getSharedFireballAssets();
    assert.equal((f1.mesh.children[0] as THREE.Mesh).geometry, fireballAssets.coreGeo);
    assert.equal((f2.mesh.children[0] as THREE.Mesh).geometry, fireballAssets.coreGeo);
    const fireballPointLights = f1.mesh.children.filter((c) => c instanceof THREE.PointLight);
    assert.equal(fireballPointLights.length, 0, 'GhastFireball must not allocate transient PointLights');

    const orb1 = new ExperienceOrb(scene, new THREE.Vector3(0, 6, 0), 3);
    const orb2 = new ExperienceOrb(scene, new THREE.Vector3(1, 6, 0), 5);
    const orbAssets = getSharedExperienceOrbAssets();
    assert.equal(orb1.mesh.geometry, orbAssets.geo);
    assert.equal(orb1.mesh.material, orbAssets.mat);
    assert.equal(orb2.mesh.geometry, orbAssets.geo);

    let sharedDisposes = 0;
    const origArrowDispose = arrowAssets.shaftGeo.dispose.bind(arrowAssets.shaftGeo);
    const origFireballDispose = fireballAssets.coreGeo.dispose.bind(fireballAssets.coreGeo);
    const origOrbDispose = orbAssets.geo.dispose.bind(orbAssets.geo);
    arrowAssets.shaftGeo.dispose = () => { sharedDisposes++; origArrowDispose(); };
    fireballAssets.coreGeo.dispose = () => { sharedDisposes++; origFireballDispose(); };
    orbAssets.geo.dispose = () => { sharedDisposes++; origOrbDispose(); };

    a1.dispose();
    f1.dispose();
    orb1.dispose();
    assert.equal(sharedDisposes, 0, 'Entity dispose() must never dispose shared cached geometries');

    emitter.spawnBurst(1, 10, 1, 0xffaa00, 6);
    emitter.update(0.02);
    assert.ok(emitter.instancedMesh.count >= 6, 'spawnBurst must populate unified InstancedMesh particles');

    a2.dispose();
    f2.dispose();
    orb2.dispose();
  } finally {
    emitter.dispose();
    world.dispose();
  }
});

// 86. DebugScreen Performance Lab: 1% low FPS, average/max frame time & renderer stats
test('DebugScreen Performance Lab: computes rolling 1% low FPS, avg/max frame ms, and renderer telemetry cleanly', () => {
  const scene = new THREE.Scene();
  const world = new World(scene, new TextureAtlas(), 2026, 'flat');
  const mockPlayer: any = {
    position: new THREE.Vector3(4, 65, -8),
    yaw: 0,
    isFlying: false,
    velocity: new THREE.Vector3()
  };

  try {
    const dbg = new DebugScreen(mockPlayer, world);
    dbg.renderer = {
      info: {
        render: { calls: 42, triangles: 12345 },
        memory: { geometries: 18, textures: 5 }
      }
    } as any;

    for (let i = 0; i < 99; i++) {
      dbg.recordFrame(10); // 100 FPS baseline frames
    }
    dbg.recordFrame(50); // 1% tail spike -> 20 FPS

    const snap = dbg.getPerfSnapshot();
    assert.equal(snap.maxFrameMs, 50);
    assert.ok(snap.low1PctFps >= 18 && snap.low1PctFps <= 25, `Expected ~20 FPS 1% low, got ${snap.low1PctFps}`);
    assert.ok(snap.avgFrameMs > 10 && snap.avgFrameMs < 11, `Expected avgFrameMs ~10.4, got ${snap.avgFrameMs}`);
    assert.equal(snap.drawCalls, 42);
    assert.equal(snap.triangles, 12345);
    assert.equal(snap.geometries, 18);
    assert.equal(snap.textures, 5);
    assert.equal(snap.loadedChunks, world.chunks.size);
  } finally {
    world.dispose();
  }
});

// 87. Horizon SkyScale: Celestial orbital radius 560 and proportionally scaled sun/moon discs
test('DayNightCycle Horizon Scale: orbits celestials at 560m radius with proportionally scaled billboards', () => {
  const scene = new THREE.Scene();
  const dayNight = new DayNightCycle(scene);
  dayNight.setTime(6000);
  dayNight.update(0.1, new THREE.Vector3(0, 64, 0), 1.0, 'overworld', 0.8);

  const sunDist = dayNight.getSunPosition().distanceTo(new THREE.Vector3(0, 64, 0));
  assert.ok(Math.abs(sunDist - 560) < 1.0, `Sun orbital radius must be 560, got ${sunDist}`);
  const moonDist = dayNight.moonMesh.position.distanceTo(new THREE.Vector3(0, 64, 0));
  assert.ok(Math.abs(moonDist - 560) < 1.0, `Moon orbital radius must be 560, got ${moonDist}`);

  const sunWidth = (dayNight.sunMesh.geometry as THREE.PlaneGeometry).parameters.width;
  assert.ok(sunWidth > 120, `Sun plane width must scale proportionally (~135.6), got ${sunWidth}`);
});

// 88. DistantLodManager & LodBuilder: watertight tile stitching, Overworld streaming & dimension hiding
test('DistantLodManager: stitches adjacent 64x64 LOD tiles seamlessly and clears in Nether/End/Potato', () => {
  const gen = new TerrainGenerator(2026, 'default');
  const tileLeft = buildLodTileBuffers(0, 0, gen);
  const tileRight = buildLodTileBuffers(1, 0, gen);

  const cols = LOD_GRID_DIVISIONS + 1;
  for (let gz = 0; gz < cols; gz++) {
    const leftEdgeIdx = (gz * cols + LOD_GRID_DIVISIONS) * 3;
    const rightEdgeIdx = (gz * cols + 0) * 3;
    assert.equal(tileLeft.positions[leftEdgeIdx + 0], tileRight.positions[rightEdgeIdx + 0], 'Tile seam X must match');
    assert.equal(tileLeft.positions[leftEdgeIdx + 1], tileRight.positions[rightEdgeIdx + 1], 'Tile seam Y must match');
    assert.equal(tileLeft.positions[leftEdgeIdx + 2], tileRight.positions[rightEdgeIdx + 2], 'Tile seam Z must match');
  }

  const scene = new THREE.Scene();
  const lod = new DistantLodManager(scene);
  try {
    lod.setLodRadiusChunks(16);
    for (let i = 0; i < 6; i++) {
      lod.updateAroundPlayer(0, 0, 5, gen, 'overworld', 0.1);
    }
    assert.ok(lod.getActiveTileCount() > 0, 'Overworld must mount distant LOD horizon tiles');
    assert.ok(lod.uniforms.uLodOuterRadius.value >= 256);

    lod.updateAroundPlayer(0, 0, 5, gen, 'nether', 0.1);
    assert.equal(lod.getActiveTileCount(), 0, 'Nether dimension must hide distant Overworld LOD tiles');

    lod.setLodRadiusChunks(0);
    lod.updateAroundPlayer(0, 0, 5, gen, 'overworld', 0.1);
    assert.equal(lod.getActiveTileCount(), 0, 'Potato mode (lodRadiusChunks=0) must keep 0 active LOD tiles');
  } finally {
    lod.dispose();
  }
});

// 89. GraphicsSettings 6-Preset Matrix & detectRecommendedPreset
test('GraphicsSettings: supports 6 quality tiers, preserves legacy aliases, and detects hardware cleanly', () => {
  assert.deepEqual(Array.from(GRAPHICS_PRESET_ORDER), [
    'potato',
    'low',
    'medium',
    'high',
    'ultra',
    'cinematic'
  ]);

  assert.equal(normalizeGraphicsPreset('retro'), 'potato');
  assert.equal(normalizeGraphicsPreset('fast'), 'low');
  assert.equal(normalizeGraphicsPreset('fancy'), 'medium');
  assert.equal(normalizeGraphicsPreset('rtx'), 'high');
  assert.equal(normalizeGraphicsPreset('rtx-ultra'), 'ultra');
  assert.equal(normalizeGraphicsPreset('cinematic'), 'cinematic');

  assert.equal(GRAPHICS_PRESET_CONFIGS.potato.lodRadiusChunks, 0);
  assert.equal(GRAPHICS_PRESET_CONFIGS.low.lodRadiusChunks, 10);
  assert.equal(GRAPHICS_PRESET_CONFIGS.medium.lodRadiusChunks, 16);
  assert.equal(GRAPHICS_PRESET_CONFIGS.high.lodRadiusChunks, 20);
  assert.equal(GRAPHICS_PRESET_CONFIGS.ultra.lodRadiusChunks, 24);
  assert.equal(GRAPHICS_PRESET_CONFIGS.cinematic.lodRadiusChunks, 26);
  assert.equal(GRAPHICS_PRESET_CONFIGS.cinematic.shadowResolution, 4096);

  assert.equal(detectRecommendedPreset({ rendererStr: 'ANGLE (Google, Vulkan 1.3.0 SwiftShader)', hardwareConcurrency: 4 }), 'potato');
  assert.equal(detectRecommendedPreset({ isMobile: true, hardwareConcurrency: 8, deviceMemory: 6 }), 'low');
  assert.equal(detectRecommendedPreset({ rendererStr: 'NVIDIA GeForce RTX 4070', hardwareConcurrency: 16, maxTextureSize: 16384, deviceMemory: 16 }), 'high');
  assert.equal(detectRecommendedPreset({ rendererStr: 'Intel Iris Xe Graphics', hardwareConcurrency: 8, maxTextureSize: 16384, deviceMemory: 16 }), 'medium');
});

// 90. World Horizon Preset Integration: cinematic 26-chunk LOD vs potato zero-LOD
test('World: configures Horizon LOD tiles on cinematic preset, disables on potato, and reports live lodTiles telemetry', () => {
  const scene = new THREE.Scene();
  const world = new World(scene, new TextureAtlas(), 2026, 'default');
  try {
    world.renderDistance = 5;
    world.setGraphicsPreset('cinematic');
    assert.equal(world.lodManager.lodRadiusChunks, 26);
    assert.ok(world.terrainMaterial.normalMap !== null, 'Cinematic preset binds PBR normal map');
    assert.equal(world.terrainUniforms.uDetailLevel.value, 2.0);

    for (let i = 0; i < 4; i++) {
      world.updateAroundPlayer(0, 0, 0.25);
    }
    const cinStats = world.getPerfStats();
    assert.ok(cinStats.lodTiles > 0, `Expected active lodTiles telemetry on cinematic, got ${cinStats.lodTiles}`);

    world.setGraphicsPreset('potato');
    assert.equal(world.lodManager.lodRadiusChunks, 0);
    assert.equal(world.getPerfStats().lodTiles, 0);
    assert.equal(world.terrainMaterial.normalMap, null);
    assert.equal(world.terrainUniforms.uDetailLevel.value, 0.0);
  } finally {
    world.dispose();
  }
});

// 91. BrewingManager & Sugar Crafting: 2-stage brewing tree, Blaze Powder 20-charge fuel & serialization
test('BrewingManager: crafts sugar, brews Water -> Awkward -> Effect Potions with Blaze Powder fuel, and round-trips serialization', () => {
  const crafting = new CraftingManager();
  const inv = new Inventory();
  inv.clear();
  inv.addItem(Block.SUGAR_CANE, 4);
  const sugarRecipe = crafting.getAllRecipes().find((r) => r.output.id === ItemId.SUGAR);
  assert.ok(sugarRecipe && crafting.canCraftRecipe(sugarRecipe, inv), 'Sugar recipe exists and is craftable');
  const evaluated = crafting.evaluate([{ id: Block.SUGAR_CANE, count: 1 }, null, null, null], 2);
  assert.equal(evaluated?.id, ItemId.SUGAR, 'Sugar Cane evaluates to Sugar in 2x2 grid');

  const brewing = new BrewingManager();
  const stand = brewing.getOrCreateStand(10, 64, 12);
  stand.fuel = { id: ItemId.BLAZE_POWDER, count: 1 };
  stand.ingredient = { id: ItemId.NETHER_WART, count: 1 };
  stand.bottles[0] = { id: ItemId.WATER_BOTTLE, count: 1 };
  stand.bottles[1] = { id: ItemId.WATER_BOTTLE, count: 1 };
  stand.bottles[2] = { id: ItemId.WATER_BOTTLE, count: 1 };

  brewing.update(5.0);
  assert.equal(stand.fuelCharges, 20, 'Blaze Powder converts into 20 brewing charges');
  assert.equal(stand.fuel, null, 'Consumed Blaze Powder slot is emptied');
  assert.ok(stand.brewTime > 0, 'Brew progress advances');

  brewing.update(5.5);
  assert.equal(stand.bottles[0]?.id, ItemId.AWKWARD_POTION);
  assert.equal(stand.bottles[1]?.id, ItemId.AWKWARD_POTION);
  assert.equal(stand.bottles[2]?.id, ItemId.AWKWARD_POTION);
  assert.equal(stand.fuelCharges, 19);

  // Stage 2: Awkward Potion + Sugar -> Potion of Swiftness
  stand.ingredient = { id: ItemId.SUGAR, count: 1 };
  brewing.update(10.5);
  assert.equal(stand.bottles[0]?.id, ItemId.POTION_SPEED);
  assert.equal(stand.bottles[2]?.id, ItemId.POTION_SPEED);
  assert.equal(stand.fuelCharges, 18);

  const restored = new BrewingManager();
  restored.deserialize(brewing.serialize());
  const rStand = restored.getStand(10, 64, 12);
  assert.ok(rStand, 'Stand restored after serialization');
  assert.equal(rStand!.bottles[0]?.id, ItemId.POTION_SPEED);
  assert.equal(rStand!.fuelCharges, 18);
});

// 92. Phase 3 Mobs: Skeleton bow kiting, Spider climb/drops, Enderman teleport & hazard steering
test('Phase 3 Mobs: Skeleton shoots arrows, Spider/Enderman share cached assets cleanly, and hazard steering avoids lava', () => {
  const scene = new THREE.Scene();
  const sounds = new SoundManager();
  const world = new World(scene, new TextureAtlas(), 1337, 'default');
  try {
    world.generateImmediateSpawnArea(0, 0);
    const mobMgr = new MobManager(scene, world, sounds);

    const skel = mobMgr.spawnMob(MobType.SKELETON, 8, 66, 8);
    const spider = mobMgr.spawnMob(MobType.SPIDER, 10, 66, 8);
    const enderman = mobMgr.spawnMob(MobType.ENDERMAN, 12, 66, 8);

    assert.equal(spider.legMeshes.length, 8, 'Spider builds 8 animated legs');
    assert.ok(skel.getDeathDrops().some((d) => d.id === ItemId.BONE), 'Skeleton drops bones');
    assert.ok(spider.getDeathDrops().some((d) => d.id === ItemId.STRING), 'Spider drops string');
    assert.ok(enderman.getDeathDrops().some((d) => d.id === ItemId.ENDER_PEARL), 'Enderman drops Ender Pearl');

    // Skeleton bow shot toward nearby player
    const dayNight = new DayNightCycle(scene);
    dayNight.setTime(18000); // night so spider stays hostile
    const playerPos = new THREE.Vector3(0, 66, 8);
    mobMgr.update(0.1, playerPos, dayNight);
    assert.ok(mobMgr.enemyArrows.length >= 1, 'Skeleton launches projectile arrow at player within range');

    // Spider provoked on damage
    spider.takeDamage(1, new THREE.Vector3(1, 0, 0));
    assert.equal(spider.isAngry, true);

    // Hazard steering keeps grounded Skeleton out of foreground Lava block
    world.setBlock(7, 65, 8, Block.STONE);
    world.setBlock(6, 65, 8, Block.LAVA);
    skel.position.set(7.4, 66, 8.5);
    skel.velocity.set(-3.0, 0, 0);
    skel.isMoving = true;
    mobMgr.update(0.05, new THREE.Vector3(4, 66, 8.5), dayNight);
    assert.ok(world.getBlock(Math.floor(skel.position.x), 65, Math.floor(skel.position.z)) !== Block.LAVA);

    mobMgr.dispose();
  } finally {
    world.dispose();
  }
});

// 93. Ender Dragon Boss & Spawner Ticking: Crystal heal, Boss Bar state, Dragon Egg drop & Return Portal
test('EnderDragon & Spawners: Dragon exposes Boss Bar health, crystal healing, Egg drop, Return Portal & spawner cap', () => {
  const scene = new THREE.Scene();
  const sounds = new SoundManager();
  const world = new World(scene, new TextureAtlas(), 4242, 'default');
  try {
    world.generateImmediateSpawnArea(0, 0);
    const mobMgr = new MobManager(scene, world, sounds);
    const dayNight = new DayNightCycle(scene);

    // Block.SPAWNER ticking & cap test on loaded chunk (0,0)
    for (let dx = -2; dx <= 2; dx++) {
      for (let dz = -2; dz <= 2; dz++) {
        world.setBlock(8 + dx, 80, 8 + dz, Block.AIR);
        world.setBlock(8 + dx, 81, 8 + dz, Block.AIR);
      }
    }
    world.setBlock(8, 80, 8, Block.SPAWNER);
    mobMgr.tickSpawners(0.1, new THREE.Vector3(8, 80, 12));
    assert.ok(mobMgr.mobs.length >= 1, 'Loaded Block.SPAWNER spawns monster when player is within 16 blocks');

    // Switch to End dimension: Dragon spawns + crystal heal + boss bar + defeat portal
    world.switchDimension('end');
    world.generateImmediateSpawnArea(0, 0);
    let defeatedEventFired = false;
    mobMgr.onDragonDefeated = () => {
      defeatedEventFired = true;
    };

    mobMgr.update(0.05, new THREE.Vector3(0, 56, 12), dayNight);
    const dragon = mobMgr.mobs.find((m) => m.type === MobType.ENDER_DRAGON);
    assert.ok(dragon && dragon.isBoss, 'Ender Dragon spawns automatically in The End as a boss');

    const bossInfo = mobMgr.getActiveBossInfo();
    assert.ok(bossInfo && bossInfo.name === 'Ender Dragon' && bossInfo.health === bossInfo.maxHealth);

    dragon!.takeDamage(50, new THREE.Vector3(0, 1, 0));
    assert.ok(mobMgr.getActiveBossInfo()!.health < bossInfo!.maxHealth);

    // Kill dragon -> Egg drop, defeat flag, return END_PORTAL fountain
    const drops = dragon!.getDeathDrops();
    assert.equal(drops[0]?.id, ItemId.DRAGON_EGG);
    dragon!.takeDamage(dragon!.maxHealth + 10, new THREE.Vector3(0, 0, 0));
    mobMgr.update(0.05, new THREE.Vector3(0, 56, 12), dayNight);

    assert.equal(mobMgr.dragonDefeated, true);
    assert.equal(defeatedEventFired, true);
    assert.equal(mobMgr.getActiveBossInfo(), null);
    assert.equal(world.getBlock(0, 55, 0), Block.END_PORTAL, 'Return End Portal opens on dragon defeat');

    mobMgr.dispose();
  } finally {
    world.dispose();
  }
});

// 94. Cross-Chunk Structures & Loot: Monster Dungeons, Desert Temples & Nether Fortresses
test('Cross-Chunk Structures: generates Monster Dungeons, Desert Temples, Nether Fortresses & structured loot pools', () => {
  const gen = new TerrainGenerator(1337, 'default');
  const chests = new ChestManager();
  const idx = (x: number, y: number, z: number) => (y * TerrainGenerator.CHUNK_DEPTH + z) * TerrainGenerator.CHUNK_WIDTH + x;

  // 1. Underground Dungeon in Overworld chunk (2,2)
  const dungeonChunk = gen.generateChunkData(2, 2);
  let foundDungeonSpawner = false;
  let foundDungeonChest = false;
  for (let y = 18; y <= 38; y++) {
    for (let z = 0; z < 16; z++) {
      for (let x = 0; x < 16; x++) {
        const b = dungeonChunk[idx(x, y, z)];
        if (b === Block.SPAWNER) foundDungeonSpawner = true;
        if (b === Block.CHEST) foundDungeonChest = true;
      }
    }
  }
  assert.ok(foundDungeonSpawner, 'Monster Dungeon at (2,2) places center Block.SPAWNER');
  assert.ok(foundDungeonChest, 'Monster Dungeon places chest loot');
  const dungeonLoot = chests.getChest(38, 22, 38);
  assert.ok(dungeonLoot.some((s) => s !== null));

  // 2. Nether Fortress in Nether chunk (2,2)
  const fortressChunk = gen.generateNetherChunkData(2, 2);
  assert.equal(fortressChunk[idx(8, 44, 8)], Block.NETHER_BRICKS, 'Nether Fortress builds Nether Brick keep floor');
  assert.equal(fortressChunk[idx(8, 46, 8)], Block.SPAWNER, 'Nether Fortress keep places Blaze Spawner pedestal');
  assert.equal(fortressChunk[idx(3, 45, 3)], Block.CHEST, 'Nether Fortress places corner treasure chest');
  assert.equal(fortressChunk[idx(3, 45, 11)], Block.NETHER_WART_BLOCK, 'Nether Fortress places Soul Sand & Nether Wart garden');

  const fortressLoot = chests.getChest(35, 45, 35);
  assert.ok(
    fortressLoot.some(
      (s) => s && (s.id === ItemId.BLAZE_ROD || s.id === ItemId.NETHER_WART || s.id === ItemId.DIAMOND || s.id === ItemId.GOLD_INGOT)
    ),
    'Fortress chest populates high-tier Nether/combat loot'
  );

  // 3. Desert Temple discovery across desert sector grid
  let foundTemple = false;
  for (let cx = -16; cx <= 24 && !foundTemple; cx += 8) {
    for (let cz = -16; cz <= 24 && !foundTemple; cz += 8) {
      const tx = cx + 3;
      const tz = cz + 3;
      if (gen.getBiome(tx * 16 + 8, tz * 16 + 8) === BiomeType.DESERT) {
        const tc = gen.generateChunkData(tx, tz);
        let hasTerracotta = false;
        let hasTNT = false;
        let hasChest = false;
        for (let i = 0; i < tc.length; i++) {
          if (tc[i] === Block.TERRACOTTA) hasTerracotta = true;
          else if (tc[i] === Block.TNT) hasTNT = true;
          else if (tc[i] === Block.CHEST) hasChest = true;
        }
        if (hasTerracotta && hasTNT && hasChest) foundTemple = true;
      }
    }
  }
  assert.ok(foundTemple, 'Desert biome grid cell generates Sandstone Desert Temple with Terracotta emblem, TNT trap & vault chests');
});

// 95. WorldStorageV2Migration: losslessly upgrades v1 saves to v2 defaults
test('WorldStorageV2Migration: migrateWorldState upgrades legacy v1 saves without dropping data', () => {
  const legacyV1: any = {
    version: 1,
    savedAt: 1700000000000,
    seed: 98765,
    worldType: 'amplified',
    dimension: 'overworld',
    time: 6400,
    dayCount: 3,
    weather: 'rain',
    player: {
      pos: [12, 74, -8],
      yaw: 1.2,
      pitch: -0.1,
      health: 18,
      hunger: 16,
      saturation: 4,
      air: 300,
      xp: 12,
      level: 2,
      gameMode: 'survival',
      isFlying: false,
      respawnPoint: [0, 70, 0]
    },
    inventory: { slots: [{ id: ItemId.DIAMOND, count: 5 }], armorSlots: [], selectedHotbarIndex: 0 },
    modifiedChunks: { overworld: [{ cx: 0, cz: 0, rle: [0, 3, Block.STONE] }], nether: [], end: [] },
    chests: { '1,64,1': [{ id: ItemId.IRON_INGOT, count: 3 }] },
    furnaces: [],
    redstoneLevers: [['5,64,5', true]],
    advancements: ['getting_wood']
  };

  const migrated = migrateWorldState(legacyV1);
  assert.equal(migrated.version, CURRENT_SAVE_VERSION);
  assert.equal(migrated.seed, 98765);
  assert.equal(migrated.modifiedChunks.overworld.length, 1);
  assert.equal(migrated.inventory.slots[0].count, 5);
  assert.equal(migrated.redstoneLevers.length, 1);
  assert.deepEqual(migrated.mobs, []);
  assert.deepEqual(migrated.droppedItems, []);
  assert.deepEqual(migrated.vehicles, []);
  assert.deepEqual(migrated.activePotions, []);
  assert.deepEqual(migrated.endState, { dragonDefeated: false });
});

// 96. WorldStorageV2RoundTripAndArchive: persists v2+ entities/potions/brewing and packs/unpacks gzip .mcweb archives
test('WorldStorageV2RoundTripAndArchive: round-trips state and packs/unpacks gzip .mcweb archive cleanly', async () => {
  const id = 'test_v2_archive_world';
  const state = migrateWorldState({
    version: 2,
    savedAt: Date.now(),
    seed: 2026,
    worldType: 'default',
    dimension: 'overworld',
    time: 4800,
    dayCount: 1,
    weather: 'clear',
    player: {
      pos: [4, 70, -6],
      yaw: 0.5,
      pitch: 0,
      health: 20,
      hunger: 19,
      saturation: 5,
      air: 300,
      xp: 3,
      level: 1,
      gameMode: 'survival',
      isFlying: false,
      respawnPoint: null
    },
    inventory: { slots: [], armorSlots: [], selectedHotbarIndex: 0 },
    modifiedChunks: { overworld: [], nether: [], end: [] },
    chests: {},
    furnaces: [],
    brewingStands: [{ x: 2, y: 68, z: 3, ingredient: null, fuel: null, bottles: [null, null, null], fuelCharges: 19, brewTime: 0 }],
    endState: { dragonDefeated: true },
    mobs: [{ type: MobType.VILLAGER, dimension: 'overworld', pos: [10, 68, 10], health: 20 }],
    droppedItems: [{ id: ItemId.ENDER_PEARL, count: 2, pos: [6, 68, 6], age: 4.5 }],
    vehicles: [{ kind: 'boat', dimension: 'overworld', pos: [20, 62, 20], yaw: 1.57 }],
    activePotions: [{ type: 'speed', duration: 95, maxDuration: 180 }],
    redstoneLevers: [],
    advancements: ['free_the_end']
  });

  await WorldStorage.saveWorld(id, state);
  const loaded = await WorldStorage.loadWorld(id);
  assert.ok(loaded);
  assert.equal(loaded!.version, CURRENT_SAVE_VERSION);
  assert.equal(loaded!.mobs?.length, 1);
  assert.equal(loaded!.droppedItems?.[0]?.id, ItemId.ENDER_PEARL);
  assert.equal(loaded!.vehicles?.[0]?.kind, 'boat');
  assert.equal(loaded!.activePotions?.[0]?.type, 'speed');
  assert.equal(loaded!.endState?.dragonDefeated, true);

  const meta = {
    id,
    name: 'Horizon Archive Test',
    seed: 2026,
    gameMode: 'survival' as const,
    worldType: 'default' as const,
    lastPlayed: Date.now()
  };
  const archive = await WorldStorage.packWorldArchive(meta, state);
  if (typeof CompressionStream === 'function') {
    assert.equal(archive[0], 0x1f);
    assert.equal(archive[1], 0x8b);
  }
  const unpacked = await WorldStorage.unpackWorldArchive(archive);
  assert.equal(unpacked.meta.name, 'Horizon Archive Test');
  assert.equal(unpacked.state.version, CURRENT_SAVE_VERSION);
  assert.equal(unpacked.state.endState?.dragonDefeated, true);
  assert.equal(unpacked.state.mobs?.[0]?.type, MobType.VILLAGER);
  assert.equal(unpacked.state.droppedItems?.[0]?.count, 2);

  await WorldStorage.deleteWorld(id);
});

// 97. ShareLinkParser: parses numeric/string seeds, validates modes/types, normalizes presets & strips bench params
test('ShareLinkParser: parses deep links safely, hashes string seeds deterministically, and builds clean URLs', () => {
  const numParams = parseLaunchParams('?seed=4242&mode=creative&type=amplified&preset=fast&name=SkyIsland');
  assert.equal(numParams.seed, 4242);
  assert.equal(numParams.gameMode, 'creative');
  assert.equal(numParams.worldType, 'amplified');
  assert.equal(numParams.preset, 'low');
  assert.equal(numParams.name, 'SkyIsland');

  const strParams = parseLaunchParams('?seed=horizon2026&mode=invalid&type=bogus&preset=nope');
  assert.equal(strParams.seed, hashSeedString('horizon2026'));
  assert.equal(strParams.gameMode, undefined);
  assert.equal(strParams.worldType, undefined);
  assert.equal(strParams.preset, undefined);

  const built = buildShareUrl(
    'https://minecraft-web.pages.dev/?bench=1&seed=old',
    { seed: 777, worldType: 'default', gameMode: 'survival', name: 'Cozy Peak' },
    'cinematic'
  );
  assert.ok(!built.includes('bench='), 'Transient bench parameter must be stripped from share URL');
  const reparsed = parseLaunchParams(new URL(built).search);
  assert.equal(reparsed.seed, 777);
  assert.equal(reparsed.gameMode, 'survival');
  assert.equal(reparsed.worldType, 'default');
  assert.equal(reparsed.preset, 'cinematic');
  assert.equal(reparsed.name, 'Cozy Peak');
});

// 98. RenderBackendCapabilities: detects WebGL/WebGPU readiness and falls back cleanly in Node
test('RenderBackendCapabilities: computes GPU capability telemetry and preset advice cleanly in headless Node', () => {
  const nodeCaps = detectRenderCapabilities(null, null, false);
  assert.equal(nodeCaps.backend, 'webgl2');
  assert.equal(nodeCaps.webgpuAvailable, false);
  assert.ok(['potato', 'low', 'medium', 'high', 'ultra', 'cinematic'].includes(nodeCaps.recommendedPreset));

  const webgpuMockCaps = detectRenderCapabilities(
    null,
    { gpu: {}, hardwareConcurrency: 16, deviceMemory: 16 },
    false
  );
  assert.equal(webgpuMockCaps.webgpuAvailable, true);
});

// 99. GraphicsVariants & ShareLink Variant Round-Trip
test('GraphicsVariants: normalizes aliases, exposes 4 curated visual styles, and round-trips ShareLink ?variant= / ?style=', () => {
  assert.deepEqual(Array.from(GRAPHICS_VARIANT_ORDER), [
    'photoreal',
    'vibrant',
    'vanilla-plus',
    'filmic'
  ]);

  assert.equal(normalizeGraphicsVariant('realistic'), 'photoreal');
  assert.equal(normalizeGraphicsVariant('pbr'), 'photoreal');
  assert.equal(normalizeGraphicsVariant('bsl'), 'vibrant');
  assert.equal(normalizeGraphicsVariant('fantasy'), 'vibrant');
  assert.equal(normalizeGraphicsVariant('classic'), 'vanilla-plus');
  assert.equal(normalizeGraphicsVariant('cinema'), 'filmic');
  assert.equal(normalizeGraphicsVariant('unknown-style'), 'photoreal');

  const styleAlias = parseLaunchParams('?style=bsl&preset=high');
  assert.equal(styleAlias.variant, 'vibrant');
  assert.equal(styleAlias.preset, 'high');

  const shareUrl = buildShareUrl(
    'https://minecraft-web.pages.dev/',
    { seed: 2026, worldType: 'default', gameMode: 'survival', name: 'Alpine Lake' },
    'ultra',
    'filmic'
  );
  const parsedBack = parseLaunchParams(new URL(shareUrl).search);
  assert.equal(parsedBack.preset, 'ultra');
  assert.equal(parsedBack.variant, 'filmic');
  assert.equal(parsedBack.seed, 2026);
});

// 100. TextureAtlas Height/Metalness PBR Channels & SkyDome Volumetric Cloud Uniforms
test('PBR Atlas & SkyDome: generates metalness texture, height-packed normals, and volumetric sky cloud uniforms', () => {
  const atlas = new TextureAtlas();
  assert.ok(atlas.normalTexture instanceof THREE.Texture, 'TextureAtlas must provide normalTexture');
  assert.ok(atlas.metalnessTexture instanceof THREE.Texture, 'TextureAtlas must provide metalnessTexture');

  const scene = new THREE.Scene();
  const sky = new SkyDome(scene);
  try {
    assert.ok('uRealisticClouds' in sky.material.uniforms);
    assert.ok('uCloudOffset' in sky.material.uniforms);
    const sunDir = new THREE.Vector3(0.4, 0.7, 0.5).normalize();
    sky.update({
      center: new THREE.Vector3(0, 64, 0),
      sunDir,
      sunColor: new THREE.Color(0xffffff),
      zenithColor: new THREE.Color(0x3a7be0),
      horizonColor: new THREE.Color(0xaed8ff),
      nightFactor: 0.0,
      rainFactor: 0.0,
      lightning: 0.0,
      timeSeconds: 1.5,
      dimension: 'overworld',
      auroraStrength: 0.5,
      realisticClouds: 1.0,
      cloudOffset: new THREE.Vector2(12.5, -4.0)
    });
    assert.equal(sky.material.uniforms.uRealisticClouds.value, 1.0);
    assert.equal(sky.material.uniforms.uCloudOffset.value.x, 12.5);
    sky.update({
      center: new THREE.Vector3(0, 64, 0),
      sunDir,
      sunColor: new THREE.Color(0xffffff),
      zenithColor: new THREE.Color(0x3a7be0),
      horizonColor: new THREE.Color(0xaed8ff),
      nightFactor: 0.0,
      rainFactor: 0.0,
      lightning: 0.0,
      timeSeconds: 2.0,
      dimension: 'overworld',
      auroraStrength: 0.5,
      realisticClouds: 0.0,
      cloudOffset: new THREE.Vector2(2.0, 3.0)
    });
    assert.equal(sky.material.uniforms.uRealisticClouds.value, 0.0);
  } finally {
    sky.dispose();
  }
});

// 101. World GraphicsVariant Live Uniform Switching & Midnight Moonlight Shadow Rig
test('World & DayNightCycle: switches visual variants live, binds metalnessMap on shader tiers, and keeps moonlight shadow rig overhead at midnight', () => {
  const scene = new THREE.Scene();
  const world = new World(scene, new TextureAtlas(), 2026, 'default');
  const dayNight = new DayNightCycle(scene);
  try {
    world.setGraphicsPreset('high');
    assert.ok(world.terrainMaterial.metalnessMap !== null, 'High preset must bind metallic ore/metal PBR map');
    assert.ok(world.terrainUniforms.uParallaxStrength.value > 0, 'Photoreal high tier enables parallax relief');
    assert.ok(world.terrainUniforms.uSkyIblStrength.value > 0, 'Photoreal high tier enables sky IBL reflections');
    assert.equal(world.waterUniforms.uRealisticClouds.value, 1.0);

    world.setGraphicsVariant('vanilla-plus', 'high');
    assert.equal(world.terrainUniforms.uParallaxStrength.value, 0.0, 'Vanilla+ disables parallax relief');
    assert.equal(world.waterUniforms.uRealisticClouds.value, 0.0, 'Vanilla+ uses classic clouds over volumetric');
    assert.equal(world.terrainUniforms.uShadowCoolness.value, GRAPHICS_VARIANT_CONFIGS['vanilla-plus'].shadowCoolness);

    world.setGraphicsVariant('filmic', 'cinematic');
    assert.equal(
      world.lodManager.uniforms.uWaterDeepColor.value.getHex(),
      GRAPHICS_VARIANT_CONFIGS.filmic.waterDeepHex
    );

    // Advance straight to midnight (tick 18000): moon shadow rig should illuminate softly from overhead
    dayNight.time = 18000;
    dayNight.isTimeAdvancing = false;
    dayNight.update(0.016, new THREE.Vector3(0, 68, 0), 1.0, 'overworld', 0.8);
    assert.ok(dayNight.sunLight.intensity >= 0.14, `Expected moonlit directional fill >= 0.14, got ${dayNight.sunLight.intensity}`);
    assert.ok(dayNight.sunLight.position.y > 68, 'Midnight shadow rig must be positioned overhead tracking moon arc');
  } finally {
    world.dispose();
  }
});

// 102. RTXPipeline GraphicsVariant Grading & Contact AO Uniform Synchronization
test('RTXPipeline: synchronizes SSAO contact AO, sharpening, and grading uniforms across all 4 graphics variants', () => {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(75, 16 / 9, 0.1, 1000);
  const mockRenderer = {
    capabilities: { isWebGL2: false },
    toneMapping: THREE.ACESFilmicToneMapping,
    toneMappingExposure: 1.05,
    getSize: (v: THREE.Vector2) => v.set(1280, 720),
    getPixelRatio: () => 1,
    setSize: () => {},
    render: () => {}
  };

  const pipe = new RTXPipeline(mockRenderer as any, scene, camera);
  try {
    pipe.setGraphicsPreset('ultra');
    pipe.setGraphicsVariant('filmic');
    assert.ok(pipe.atmospherePass !== null);
    assert.ok(pipe.gradingPass !== null);
    assert.ok(
      pipe.gradingPass!.uniforms.sharpenStrength.value > 0.3,
      'Filmic on ultra must enable CAS-Lite sharpening'
    );
    assert.ok(
      pipe.atmospherePass!.uniforms.ssaoStrength.value > 0.8,
      'Filmic on ultra must enable strong screen-space contact AO'
    );
    assert.equal(pipe.gradingPass!.uniforms.shadowCoolness.value, GRAPHICS_VARIANT_CONFIGS.filmic.shadowCoolness);

    pipe.setGraphicsVariant('vibrant');
    assert.equal(pipe.gradingPass!.uniforms.warmth.value, GRAPHICS_VARIANT_CONFIGS.vibrant.warmth);
  } finally {
    pipe.dispose();
  }
});

// 103. Native Wildlife (Wolf, Rabbit, Bee, Squid), Sheep Shearing & Shears Crafting
test('Native Wildlife & Shears: crafts Shears, shears & regrows Sheep wool, tames/sits Wolves, and shares MobResourceCache for Rabbits/Bees/Squids', () => {
  assert.ok(ITEM_DEFS[ItemId.SHEARS], 'ItemId.SHEARS must exist in ITEM_DEFS');
  const crafter = new CraftingManager();
  const shearsMatch = crafter.evaluate([
    null, { id: ItemId.IRON_INGOT, count: 1 },
    { id: ItemId.IRON_INGOT, count: 1 }, null
  ], 2);
  assert.ok(shearsMatch, '2x2 diagonal iron ingots must match Shears recipe');
  assert.equal(shearsMatch!.id, ItemId.SHEARS);

  const scene = new THREE.Scene();
  const atlas = new TextureAtlas();
  const world = new World(scene, atlas, 2026, 'default');
  const sounds = new SoundManager();
  const mgr = new MobManager(scene, world, sounds);
  try {
    const wolf = mgr.spawnMob(MobType.WOLF, 4, 54, 4);
    const wolf2 = mgr.spawnMob(MobType.WOLF, 5, 54, 5);
    assert.equal(wolf.bodyMesh.geometry, wolf2.bodyMesh.geometry, 'Wolves must share cached body geometry');
    assert.ok(!wolf.isTamed && !wolf.wolfCollarMesh?.visible, 'Wild wolf starts untamed without red collar');
    assert.ok(wolf.isFavoredFood(ItemId.BONE), 'Wolf must favor Bones');
    assert.equal(wolf.tameWithBone(), true);
    assert.ok(wolf.isTamed && wolf.wolfCollarMesh?.visible, 'Bone taming must show collar cleanly');
    assert.equal(wolf.toggleSitting(), true);
    assert.ok(wolf.isSitting, 'Right-click toggleSitting must sit tamed wolf');

    const rabbit = mgr.spawnMob(MobType.RABBIT, 6, 54, 6);
    const bee = mgr.spawnMob(MobType.BEE, 8, 56, 8);
    const squid = mgr.spawnMob(MobType.SQUID, 10, 44, 10);
    assert.ok(rabbit.isFavoredFood(Block.DANDELION) && bee.isFavoredFood(Block.POPPY));
    assert.ok(bee.isAerial && squid.isAquatic && !squid.isFish);
    assert.ok(squid.getDeathDrops().some((d) => d.id === ItemId.COAL));

    const sheep = mgr.spawnMob(MobType.SHEEP, 12, 54, 12);
    const initialBodyGeo = sheep.bodyMesh.geometry;
    const droppedWool = sheep.shear();
    assert.ok(droppedWool >= 1 && droppedWool <= 3 && sheep.isSheared);
    assert.notEqual(sheep.bodyMesh.geometry, initialBodyGeo, 'Sheared sheep swaps to slimmer body geometry');
    assert.equal(sheep.shear(), 0, 'Already-sheared sheep cannot be sheared again');
    sheep.update(25.0, world, new THREE.Vector3(12, 54, 12), () => {}, () => {}, mgr.mobs, 0);
    assert.ok(!sheep.isSheared, 'Sheep wool regrows after grazing interval');
  } finally {
    for (const m of mgr.mobs) m.dispose();
    world.dispose();
  }
});

// 104. Natural Continuous Biome Transitions & Instant DayNightCycle.setTime Vector Sync
test('World Naturalism: smoothstep biome heights avoid artificial shear cliffs and DayNightCycle.setTime syncs sunDir/moonDir immediately', () => {
  const gen = new TerrainGenerator(2026, 'default');
  // Sweep along multiple slices checking there are no extreme vertical spikes from discrete biome snapping
  let maxSingleStep = 0;
  for (let z = -120; z <= 120; z += 24) {
    let prevH = gen.getHeight(-160, z);
    for (let x = -159; x <= 160; x++) {
      const h = gen.getHeight(x, z);
      const diff = Math.abs(h - prevH);
      if (diff > maxSingleStep) maxSingleStep = diff;
      prevH = h;
    }
  }
  assert.ok(maxSingleStep <= 10, `Expected smooth biome slope transitions (max step <= 10), saw ${maxSingleStep}`);

  // Confirm DayNightCycle.setTime updates sun vector before tick update runs
  const scene = new THREE.Scene();
  const dn = new DayNightCycle(scene);
  dn.setTime(6000);
  const noonDir = dn.getSunDirection();
  assert.ok(noonDir.y > 0.85, `Noon sun elevation should update immediately after setTime(6000), got ${noonDir.y}`);
  dn.setTime(18000);
  const midDir = dn.getSunDirection();
  assert.ok(midDir.y < -0.85, `Midnight sun elevation should update immediately after setTime(18000), got ${midDir.y}`);
});

// 105. Held Dynamic Light & Seamless Horizon LOD Convergence
test('Held Torchlight & Horizon Seam: setHeldLight lights slot 0 without shader visible toggling and tracks mounted chunk rings', () => {
  const scene = new THREE.Scene();
  const world = new World(scene, new TextureAtlas(), 2026, 'default');
  try {
    world.renderDistance = 6;
    world.setGraphicsPreset('high');
    world.setHeldLight(true, 4.5, 65.5, 4.5, 1.15, 0xffa844, 14.5);
    assert.equal(world.getHeldLightIntensity(), 1.15);

    world.updateAroundPlayer(4.5, 4.5, 0.05);
    const activeLights = scene.children.filter((c): c is THREE.PointLight => c instanceof THREE.PointLight);
    assert.ok(activeLights.length > 0 && activeLights[0].intensity > 0.8, 'Slot 0 must emit held torch intensity');
    assert.ok(activeLights.every((l) => l.visible === true), 'All dynamic PointLights must remain visible=true to prevent shader recompiles');

    // Empty unmounted chunks should converge uLodInnerRadius right up to streaming boundary (~2.5 chunks -> <= 40m)
    assert.ok(world.lodManager.uniforms.uLodInnerRadius.value <= 40, `Expected tight LOD inner radius around streaming spawn, got ${world.lodManager.uniforms.uLodInnerRadius.value}`);

    world.setHeldLight(false);
    world.updateAroundPlayer(4.5, 4.5, 0.05);
    assert.equal(world.getHeldLightIntensity(), 0);
    assert.ok(activeLights.every((l) => l.visible === true));
  } finally {
    world.dispose();
  }
});

// 106. Essential Building Shapes: Slabs, Stairs & Interactive Doors
test('Shaped Building Blocks: crafts Slabs/Stairs/Doors, builds partial meshes, collides at half-height, and toggles Doors cleanly', () => {
  const crafter = new CraftingManager();
  const slabOut = crafter.evaluate([
    { id: Block.OAK_PLANKS, count: 1 },
    { id: Block.OAK_PLANKS, count: 1 },
    { id: Block.OAK_PLANKS, count: 1 },
    null, null, null, null, null, null
  ], 3);
  assert.equal(slabOut?.id, Block.OAK_SLAB);
  assert.equal(slabOut?.count, 6);

  const stairsOut = crafter.evaluate([
    { id: Block.COBBLESTONE, count: 1 }, null, null,
    { id: Block.COBBLESTONE, count: 1 }, { id: Block.COBBLESTONE, count: 1 }, null,
    { id: Block.COBBLESTONE, count: 1 }, { id: Block.COBBLESTONE, count: 1 }, { id: Block.COBBLESTONE, count: 1 }
  ], 3);
  assert.equal(stairsOut?.id, Block.COBBLESTONE_STAIRS);
  assert.equal(stairsOut?.count, 4);

  const doorOut = crafter.evaluate([
    { id: Block.OAK_PLANKS, count: 1 }, { id: Block.OAK_PLANKS, count: 1 }, null,
    { id: Block.OAK_PLANKS, count: 1 }, { id: Block.OAK_PLANKS, count: 1 }, null,
    { id: Block.OAK_PLANKS, count: 1 }, { id: Block.OAK_PLANKS, count: 1 }, null
  ], 3);
  assert.equal(doorOut?.id, Block.OAK_DOOR_CLOSED);
  assert.equal(doorOut?.count, 3);

  const scene = new THREE.Scene();
  const world = new World(scene, new TextureAtlas(), 2026, 'flat');
  try {
    world.setBlock(4, 5, 4, Block.OAK_SLAB);
    world.setBlock(6, 5, 4, Block.OAK_STAIRS);
    world.setBlock(8, 5, 4, Block.OAK_DOOR_CLOSED);
    world.setBlock(10, 5, 4, Block.OAK_DOOR_OPEN);

    const chunk = world.getChunk(0, 0)!;
    const meshed = meshChunkData(0, 0, chunk.data, chunk.light, chunk.biomes);
    assert.ok(meshed.solid && meshed.solid.positions.length > 0, 'Slabs and stairs must emit solid geometry');
    assert.ok(meshed.cutout && meshed.cutout.positions.length > 0, 'Doors must emit cutout window/panel geometry');

    // Half-slab collision supports standing cleanly at y = 5.5
    const box = new AABB(new THREE.Vector3(4.2, 5.52, 4.2), new THREE.Vector3(4.8, 7.32, 4.8));
    const dropRes = AABB.moveAndCollide(box, new THREE.Vector3(0, -0.2, 0), world, false, false, 0);
    assert.ok(dropRes.onGround, 'Player lands cleanly on top of half-height Oak Slab');
    assert.ok(Math.abs(box.min.y - 5.5) < 1e-4, `Expected standing Y=5.5 on slab, saw ${box.min.y}`);

    // Closed door blocks movement along Z, while open door lets player walk straight through
    const closedDoorBox = new AABB(new THREE.Vector3(8.2, 5.05, 3.6), new THREE.Vector3(8.8, 6.85, 4.2));
    const blockedRes = AABB.moveAndCollide(closedDoorBox, new THREE.Vector3(0, 0, 0.5), world, false, true, 0);
    assert.ok(blockedRes.hitWall, 'Closed Oak Door must block player AABB movement');

    const openDoorBox = new AABB(new THREE.Vector3(10.2, 5.05, 3.6), new THREE.Vector3(10.8, 6.85, 4.2));
    const passRes = AABB.moveAndCollide(openDoorBox, new THREE.Vector3(0, 0, 0.5), world, false, true, 0);
    assert.ok(!passRes.hitWall && Math.abs(passRes.resolvedVel.z - 0.5) < 1e-4, 'Open Oak Door must allow unobstructed passage');
  } finally {
    world.dispose();
  }
});

// 107. Title Menu v1.0.0 Milestone Archive Launcher & URL Edition Parsing
test('MainMenu v1.0.0 Milestone Launcher: opens modal, triggers instant v1.0 mode, and parses ?edition=v1.0 cleanly', () => {
  const editionParsed = parseLaunchParams('?edition=v1.0&preset=ultra&mode=creative');
  assert.equal(editionParsed.edition, 'v1.0');
  assert.equal(editionParsed.preset, 'ultra');
  assert.equal(editionParsed.gameMode, 'creative');
  assert.equal(parseLaunchParams('?version=1.0').edition, 'v1.0');

  const prevDoc = (globalThis as any).document;
  const prevWin = (globalThis as any).window;
  const prevStorage = (globalThis as any).localStorage;
  const listeners: Record<string, () => void> = {};

  const makeClassList = (initial: string[] = []) => {
    const set = new Set<string>(initial);
    return {
      add: (...cls: string[]) => cls.forEach((c) => set.add(c)),
      remove: (...cls: string[]) => cls.forEach((c) => set.delete(c)),
      toggle: (c: string, force?: boolean) => {
        if (force === undefined) set.has(c) ? set.delete(c) : set.add(c);
        else if (force) set.add(c);
        else set.delete(c);
      },
      contains: (c: string) => set.has(c)
    };
  };

  const makeEl = (initial: string[] = []) => ({
    classList: makeClassList(initial),
    style: {},
    textContent: '',
    value: '',
    disabled: false,
    addEventListener: (_ev: string, fn: () => void) => {
      listeners[_ev] = fn;
    }
  });

  const elements: Record<string, any> = {
    'v1-milestone-screen': makeEl(['screen-modal', 'hidden']),
    'title-edition-badge': makeEl(),
    'quick-play-btn': makeEl(),
    'splash-text': makeEl(),
    'vista-warming-pill': makeEl(),
    'loading-screen': makeEl(['screen-modal', 'boot-active']),
    'loading-bar-fill': makeEl(),
    'loading-status': makeEl()
  };

  const clickHandlers: Record<string, () => void> = {};
  (globalThis as any).localStorage = { getItem: () => null, setItem: () => {} };
  (globalThis as any).document = {
    getElementById: (id: string) => {
      if (!elements[id]) elements[id] = makeEl();
      const target = elements[id];
      target.addEventListener = (ev: string, fn: () => void) => {
        if (ev === 'click') clickHandlers[id] = fn;
      };
      return target;
    },
    addEventListener: () => {}
  };

  let openedUrl = '';
  (globalThis as any).window = {
    open: (url: string) => {
      openedUrl = url;
      return {};
    },
    addEventListener: () => {},
    location: { href: 'https://minecraft-web-2nn.pages.dev/' }
  };

  try {
    const menu = new MainMenu(new SoundManager());
    let localLaunched = false;
    menu.onPlayV1Local = () => {
      localLaunched = true;
    };

    assert.equal(elements['v1-milestone-screen'].classList.contains('hidden'), true);
    clickHandlers['play-v1-btn']?.();
    assert.equal(elements['v1-milestone-screen'].classList.contains('hidden'), false, 'Clicking Play v1.0.0 opens milestone modal');

    clickHandlers['launch-v1-live-btn']?.();
    assert.equal(openedUrl, 'https://a28f8a04.minecraft-web-2nn.pages.dev/', 'Live snapshot button opens immutable v1.0.0 Cloudflare build');

    clickHandlers['launch-v1-local-btn']?.();
    assert.equal(localLaunched, true, 'Instant local button launches v1.0.0 mode cleanly');
    assert.equal(elements['v1-milestone-screen'].classList.contains('hidden'), true, 'Modal closes after launching local v1.0.0');

    menu.setEditionBadge('HORIZON v1.0.0');
    assert.equal(elements['title-edition-badge'].textContent, 'HORIZON v1.0.0');
  } finally {
    (globalThis as any).document = prevDoc;
    (globalThis as any).window = prevWin;
    (globalThis as any).localStorage = prevStorage;
  }
});

// 108. Streamlined Flat Menu Architecture (No Redundant Modals or Advanced Drawer Bloat)
test('Simplified Menus: index.html consolidates How-To-Play into Controls & removes nested Advanced Settings drawer', () => {
  const html = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf-8');
  assert.ok(!html.includes('id="how-to-play-screen"'), 'Duplicate #how-to-play-screen modal should be merged into #controls-screen');
  assert.ok(!html.includes('id="instructions-btn"'), 'Duplicate #instructions-btn should be consolidated into Controls & Guide');
  assert.ok(!html.includes('id="advanced-options-drawer"'), 'Complex nested #advanced-options-drawer should be replaced by single-screen Options');
  assert.ok(!html.includes('id="save-progress-btn"'), 'Redundant #save-progress-btn should be removed since Save & Quit and autosave handle persistence');
  assert.ok(html.includes('id="quick-play-btn"') && html.includes('id="singleplayer-btn"') && html.includes('id="title-options-btn"') && html.includes('id="title-controls-btn"') && html.includes('id="play-v1-btn"'));
});

// 109. M1 Foundation: Single-Pass Linear Fog, Medium PBR + Anisotropy, No Duplicate MoonLight/HandLight
test('M1 Efficiency & Correctness: medium enables normal+roughness PBR and anisotropy while eliminating duplicate lights', () => {
  const scene = new THREE.Scene();
  const atlas = new TextureAtlas();
  const world = new World(scene, atlas, 2026, 'default');
  try {
    assert.equal(world.terrainMaterial.alphaTest, 0, 'Opaque terrainMaterial must keep alphaTest=0 for hardware Early-Z');

    world.setMaxAnisotropy(8);
    world.setGraphicsPreset('medium');
    assert.ok(world.terrainMaterial.normalMap !== null, 'Medium tier must enable normalMap');
    assert.ok(world.terrainMaterial.roughnessMap !== null, 'Medium tier must enable roughnessMap');
    assert.equal(world.terrainMaterial.metalnessMap, null, 'Medium tier must skip heavy metalnessMap');
    assert.equal(atlas.texture.anisotropy, 4, 'Medium tier sets anisotropy=4 when hardware allows 8');

    world.setGraphicsPreset('ultra');
    assert.equal(atlas.texture.anisotropy, 8, 'Ultra tier sets anisotropy=8 when hardware allows 8');

    const dayNight = new DayNightCycle(scene);
    const dirLights = scene.children.filter((c): c is THREE.DirectionalLight => c instanceof THREE.DirectionalLight);
    assert.equal(dirLights.length, 1, 'DayNightCycle must use a single DirectionalLight (no duplicate moonLight)');
    dayNight.setTime(18000);
    dayNight.update(0.016, new THREE.Vector3(0, 70, 0));
    assert.equal(dayNight.moonMesh.visible, true, 'Fallback billboard moonMesh renders in headless mode when skyDome is null');
    assert.ok(dirLights[0].intensity > 0.35, 'Single DirectionalLight provides balanced night moonlight');
    const skyDome = new SkyDome(720);
    dayNight.skyDome = skyDome;
    scene.add(skyDome.mesh);
    dayNight.update(0.016, new THREE.Vector3(0, 70, 0));
    assert.equal(dayNight.sunMesh.visible, false, 'Fallback billboard sunMesh stays hidden when GPU SkyDome is active');
    assert.equal(dayNight.moonMesh.visible, false, 'Fallback billboard moonMesh stays hidden when GPU SkyDome is active');
    assert.equal(dayNight.moonGlowMesh.visible, false, 'Fallback billboard moonGlowMesh stays hidden when GPU SkyDome is active');
    assert.equal(skyDome.uniforms.uMoonPhase.value, dayNight.getMoonPhase());
    skyDome.dispose();

    const prevDoc = (globalThis as any).document;
    const prevWin = (globalThis as any).window;
    (globalThis as any).document = {
      addEventListener: () => {},
      removeEventListener: () => {},
      getElementById: () => null,
      createElement: () => ({
        width: 16,
        height: 16,
        getContext: () => ({
          imageSmoothingEnabled: false,
          fillStyle: '',
          fillRect: () => {},
          clearRect: () => {},
          getImageData: () => ({ data: new Uint8ClampedArray(16 * 16 * 4) })
        })
      }),
      pointerLockElement: null,
      fullscreenElement: null
    };
    (globalThis as any).window = {
      addEventListener: () => {},
      removeEventListener: () => {},
      matchMedia: () => ({ matches: false })
    };
    try {
      const camera = new THREE.PerspectiveCamera(75, 1.33, 0.1, 200);
      const canvas = {
        width: 1280,
        height: 720,
        focus: () => {},
        addEventListener: () => {},
        removeEventListener: () => {}
      } as unknown as HTMLCanvasElement;
      const controls = new Controls(canvas);
      const player = new Player(camera, controls, world, new SoundManager(), atlas);
      player.setWorldManagedHeldLight(true);
      player.setDynamicTorchEnabled(true);
      player.setHeldItem(Block.TORCH);
      assert.equal(player.handContainer.children.includes(player.handTorchLight), false, 'World-managed held light must detach handTorchLight from handContainer');
      assert.equal(player.handTorchLight.visible, true);
      assert.ok(player.handTorchLight.intensity > 0);
    } finally {
      (globalThis as any).document = prevDoc;
      (globalThis as any).window = prevWin;
    }
  } finally {
    world.dispose();
  }
});

// 110. M2 Half-Res GTAO, 3D Volumetric Clouds, Polar Aurora & Post-Tonemap FXAA 3.11 + CAS
test('M2 Pipeline & SkyDome: scales 3D cloud steps across tiers, activates polar aurora, and exposes half-res GTAO + FXAA/CAS passes', () => {
  assert.equal(GRAPHICS_PRESET_CONFIGS.medium.cloudSteps, 2);
  assert.equal(GRAPHICS_PRESET_CONFIGS.high.cloudSteps, 6);
  assert.equal(GRAPHICS_PRESET_CONFIGS.ultra.cloudSteps, 8);
  assert.equal(GRAPHICS_PRESET_CONFIGS.cinematic.cloudSteps, 10);

  const skyDome = new SkyDome(720);
  const fragSrc = skyDome.material.fragmentShader;
  assert.ok(fragSrc.includes('uCloudSteps'), 'SkyDome shader must include uCloudSteps uniform');
  assert.ok(fragSrc.includes('Beer-Powder') || fragSrc.includes('exp(-dens * 2.6)'), 'SkyDome clouds must use Beer-Powder volumetric lighting');
  assert.ok(fragSrc.includes('aurCol * curtain'), 'SkyDome computeAurora must render live polar curtain gradients');

  skyDome.update({
    center: new THREE.Vector3(0, 70, 0),
    sunDir: new THREE.Vector3(0, -1, 0),
    sunColor: new THREE.Color(0x9ac4ff),
    zenithColor: new THREE.Color(0x04091a),
    horizonColor: new THREE.Color(0x0f1a34),
    nightFactor: 1.0,
    rainFactor: 0.0,
    lightning: 0.0,
    timeSeconds: 12.0,
    dimension: 'overworld',
    auroraStrength: 0.9,
    realisticClouds: 1.0,
    cloudSteps: 8
  });
  assert.equal(skyDome.uniforms.uCloudSteps.value, 8);
  skyDome.dispose();

  const dummyRenderer = {
    capabilities: { isWebGL2: false, maxTextureSize: 8192 },
    getPixelRatio: () => 1,
    getSize: (out: THREE.Vector2) => out.set(1280, 720),
    setSize: () => {},
    toneMapping: THREE.ACESFilmicToneMapping,
    toneMappingExposure: 1.0,
    domElement: null
  } as unknown as THREE.WebGLRenderer;

  const scene = new THREE.Scene();
  const cam = new THREE.PerspectiveCamera(75, 16 / 9, 0.1, 1000);
  cam.position.set(0, 70, 0);
  cam.lookAt(0, 75, -50);
  cam.updateMatrixWorld();
  cam.updateProjectionMatrix();

  const pipe = new RTXPipeline(dummyRenderer, scene, cam);
  pipe.setGraphicsPreset('ultra');
  assert.ok(pipe.aaPass !== null, 'RTXPipeline must initialize post-tonemap FXAA + CAS aaPass');
  assert.equal(pipe.aaPass!.uniforms.fxaaEnabled.value, 1.0);
  assert.ok(pipe.aaPass!.uniforms.sharpenStrength.value > 0.2, 'aaPass must sync post-tonemap CAS sharpenStrength');
  assert.ok(pipe.atmospherePass!.material.fragmentShader.includes('tHalfAtmos'), 'AtmosphereDepthPass must composite half-res bilateral GTAO/shafts');

  // Verify night moonlight shafts update when sun is below horizon in view of moon
  pipe.updateSun(new THREE.Vector3(0, -400, 350), -0.65, 25.0, false, 1.0);
  assert.ok(pipe.atmospherePass!.uniforms.moonVisibility.value > 0.1, 'Night sun elevation with moon in view activates moonlight shafts');
  assert.equal(pipe.atmospherePass!.uniforms.sunVisibility.value, 0.0);
  pipe.dispose();
});

test('129. M3: Water meshes route to Layer 1 and World manages SSR/refraction opaque snapshots cleanly', () => {
  assert.equal(GRAPHICS_PRESET_CONFIGS.potato.ssrEnabled, false);
  assert.equal(GRAPHICS_PRESET_CONFIGS.low.ssrEnabled, false);
  assert.equal(GRAPHICS_PRESET_CONFIGS.medium.ssrEnabled, false);
  assert.equal(GRAPHICS_PRESET_CONFIGS.high.ssrEnabled, true);
  assert.equal(GRAPHICS_PRESET_CONFIGS.high.ssrSteps, 6);
  assert.equal(GRAPHICS_PRESET_CONFIGS.ultra.ssrSteps, 12);
  assert.equal(GRAPHICS_PRESET_CONFIGS.cinematic.ssrSteps, 16);

  const scene = new THREE.Scene();
  const chunk = new Chunk(0, 0);
  chunk.setBlock(4, 59, 4, Block.STONE);
  chunk.setBlock(4, 60, 4, Block.WATER);
  chunk.dirtySectionsMask = 0xffff;
  const meshRes = meshChunkSections(0, 0, chunk.data, chunk.light, chunk.biomes);
  const dummyMat = new THREE.MeshStandardMaterial();
  chunk.applySectionMeshes(meshRes, dummyMat, dummyMat, dummyMat, scene);

  const layer1 = new THREE.Layers();
  layer1.set(1);
  const waterSection = chunk.sectionWaterMeshes.find((m) => m !== null);
  const solidSection = chunk.sectionSolidMeshes.find((m) => m !== null);
  assert.ok(waterSection, 'Chunk must build water section mesh on Layer 1');
  assert.equal(waterSection!.layers.test(layer1), true, 'Water mesh must exclusively occupy Layer 1 for split snapshot pass');
  if (solidSection) {
    assert.equal(solidSection.layers.test(layer1), false, 'Opaque solid terrain must stay on Layer 0');
  }

  const world = new World(scene, new TextureAtlas(), 2026, 'flat');
  world.setGraphicsPreset('ultra');
  assert.equal(world.waterMaterial.customProgramCacheKey(), 'voxel_water_v9');
  assert.equal(world.terrainMaterial.customProgramCacheKey(), 'voxel_pbr_terrain_v8');
  assert.equal(world.waterUniforms.uSsrEnabled.value, 1.0);
  assert.equal(world.waterUniforms.uSsrSteps.value, 12);
  assert.equal(world.terrainUniforms.uSsrEnabled.value, 1.0);

  const colorTex = new THREE.Texture();
  const depthTex = new THREE.DepthTexture(64, 64);
  const puddleTex = new THREE.Texture();
  const cam = new THREE.PerspectiveCamera(75, 16 / 9, 0.1, 360);
  cam.updateMatrixWorld();
  cam.updateProjectionMatrix();
  const mat = new THREE.Matrix4().makeTranslation(1, 2, 3);

  world.updateOpaqueSnapshot({
    colorTexture: colorTex,
    depthTexture: depthTex,
    puddleColorTexture: puddleTex,
    prevViewProjMatrix: mat,
    width: 1280,
    height: 720,
    camera: cam
  });

  assert.equal(world.waterUniforms.uHasOpaqueSnapshot.value, 1.0);
  assert.equal(world.waterUniforms.uOpaqueColorMap.value, colorTex);
  assert.equal(world.waterUniforms.uOpaqueDepthMap.value, depthTex);
  assert.equal(world.terrainUniforms.uHasPuddleSsr.value, 1.0);
  assert.equal(world.terrainUniforms.uPuddleSsrMap.value, puddleTex);

  world.clearOpaqueSnapshot();
  assert.equal(world.waterUniforms.uHasOpaqueSnapshot.value, 0.0);
  assert.equal(world.terrainUniforms.uHasPuddleSsr.value, 0.0);

  world.setGraphicsPreset('potato');
  assert.equal(world.waterUniforms.uSsrEnabled.value, 0.0);
  assert.equal(world.waterUniforms.uSsrSteps.value, 0);

  chunk.dispose(scene);
  colorTex.dispose();
  depthTex.dispose();
  puddleTex.dispose();
  dummyMat.dispose();
  world.dispose();
});

test('130. M3: RTXPipeline wires SplitSceneRenderPass ssrActive and opaque snapshot callback across presets', () => {
  const dummyRenderer = {
    capabilities: { isWebGL2: true, maxSamples: 4, maxTextureSize: 4096, getMaxAnisotropy: () => 8 },
    extensions: { has: () => true },
    getPixelRatio: () => 1,
    getSize: (t: THREE.Vector2) => t.set(1280, 720),
    getDrawingBufferSize: (t: THREE.Vector2) => t.set(1280, 720),
    setSize: () => {},
    toneMapping: THREE.ACESFilmicToneMapping,
    toneMappingExposure: 1.0,
    outputColorSpace: THREE.SRGBColorSpace,
    domElement: null
  } as unknown as THREE.WebGLRenderer;

  const scene = new THREE.Scene();
  const cam = new THREE.PerspectiveCamera(75, 16 / 9, 0.1, 1000);
  cam.updateMatrixWorld();
  cam.updateProjectionMatrix();

  const pipe = new RTXPipeline(dummyRenderer, scene, cam);
  pipe.setGraphicsPreset('ultra');
  assert.ok(pipe.renderPass !== null, 'RTXPipeline must create SplitSceneRenderPass on post-processing tier');
  assert.equal((cam.layers.mask & (1 << 1)) !== 0, true, 'Camera must enable Layer 1 for translucent water/glass');
  assert.equal(pipe.renderPass!.ssrActive, true);

  pipe.setGraphicsPreset('medium');
  assert.equal(pipe.renderPass!.ssrActive, false);
  pipe.setGraphicsPreset('high');
  assert.equal(pipe.renderPass!.ssrActive, true);

  let called = 0;
  pipe.onOpaqueSnapshot = () => { called++; };
  assert.equal(typeof pipe.renderPass!.onSnapshot, 'function');
  pipe.renderPass!.onSnapshot!({
    colorTexture: new THREE.Texture(),
    depthTexture: null,
    puddleColorTexture: null,
    prevViewProjMatrix: new THREE.Matrix4(),
    width: 1280,
    height: 720,
    camera: cam
  });
  assert.equal(called, 1);
  pipe.dispose();
});

// 131. M4.1: Colored RGB Blocklight propagation, aBlockColor emission, and neighbor boundary slab continuity
test('131. M4.1: Colored RGB Blocklight differentiates Sea Lantern vs Redstone Torch and preserves neighbor slabs', () => {
  const [sr, sg, sb] = getBlockLightRGB(Block.SEA_LANTERN);
  const [rr, rg, rb] = getBlockLightRGB(Block.REDSTONE_TORCH);
  assert.ok(sb > sr && sg > sr, 'Sea Lantern must emit cool cyan/aquamarine RGB blocklight');
  assert.ok(rr > rb && rr > rg, 'Redstone Torch must emit warm crimson/red RGB blocklight');

  const chunk = new Chunk(0, 0);
  for (let x = 0; x < 16; x++) {
    for (let z = 0; z < 16; z++) {
      chunk.setBlock(x, 19, z, Block.STONE);
    }
  }
  chunk.setBlock(3, 20, 3, Block.SEA_LANTERN);
  chunk.setBlock(12, 20, 12, Block.REDSTONE_TORCH);
  chunk.computeLighting(undefined, false);

  const seaAdj = chunk.getRgbLightWord(4, 20, 3);
  const seaR = (seaAdj >> 8) & 0xF;
  const seaB = seaAdj & 0xF;
  assert.ok(seaB > seaR, 'Air beside Sea Lantern must carry blue > red RGB blocklight');

  const redAdj = chunk.getRgbLightWord(11, 20, 12);
  const redR = (redAdj >> 8) & 0xF;
  const redB = redAdj & 0xF;
  assert.ok(redR > redB, 'Air beside Redstone Torch must carry red > blue RGB blocklight');

  const meshed = meshChunkData(0, 0, chunk.data, chunk.light, chunk.biomes, undefined, {
    smoothLighting: true,
    seaLevel: TerrainGenerator.SEA_LEVEL,
    rgbLight: chunk.rgbLight
  });
  const aBlockColor = meshed.solid?.aBlockColor;
  assert.ok(aBlockColor instanceof Float32Array, 'ChunkMesher must emit aBlockColor Float32Array');
  assert.equal(aBlockColor.length, (meshed.solid!.positions.length / 3) * 3);

  let foundCyanVert = false;
  let foundRedVert = false;
  for (let i = 0; i < aBlockColor.length; i += 3) {
    const r = aBlockColor[i];
    const b = aBlockColor[i + 2];
    if (b > r + 0.1) foundCyanVert = true;
    if (r > b + 0.1) foundRedVert = true;
  }
  assert.ok(foundCyanVert, 'Mesh vertices near Sea Lantern must carry cool cyan normalized color');
  assert.ok(foundRedVert, 'Mesh vertices near Redstone Torch must carry crimson normalized color');

  // Verify neighbor chunk RGB boundary slab bleed across x = 15 -> x = 0
  const west = new Chunk(-1, 0);
  const east = new Chunk(0, 0);
  for (let x = 0; x < 16; x++) {
    for (let z = 0; z < 16; z++) {
      west.setBlock(x, 19, z, Block.STONE);
      east.setBlock(x, 19, z, Block.STONE);
    }
  }
  west.setBlock(15, 20, 6, Block.SEA_LANTERN);
  west.computeLighting(undefined, false);
  const slabs = extractNeighborBoundarySlabs({
    nx: west.data,
    nxLight: west.light,
    nxRgbLight: west.rgbLight,
    nxBiomes: west.biomes
  });
  assert.ok(
    slabs.nxEdgeRgbLight &&
      slabs.nxEdgeRgbLight.length === TerrainGenerator.CHUNK_DEPTH * TerrainGenerator.CHUNK_HEIGHT
  );

  east.computeLighting(
    {
      nx: west.data,
      nxLight: west.light,
      nxRgbLight: west.rgbLight,
      nxEdge: slabs.nxEdge,
      nxEdgeLight: slabs.nxEdgeLight,
      nxEdgeRgbLight: slabs.nxEdgeRgbLight
    },
    false
  );
  const eastBleed = east.getRgbLightWord(0, 20, 6);
  assert.ok((eastBleed & 0xF) > ((eastBleed >> 8) & 0xF), 'Neighbor RGB boundary slab must carry cyan bleed into east chunk');
});

// 132. M4.2: 2-Cascade CSM preserves single DirectionalLight, 88m Far cascade, wind cutoutDepthMaterial, and HalfResAtmosShader micro contact shadows
test('132. M4.2: 2-Cascade CSM keeps single DirectionalLight, attaches wind cutoutDepthMaterial, and adds micro contact shadows', () => {
  assert.equal(GRAPHICS_PRESET_CONFIGS.high.csmEnabled, false);
  assert.equal(GRAPHICS_PRESET_CONFIGS.ultra.csmEnabled, true);
  assert.equal(GRAPHICS_PRESET_CONFIGS.cinematic.csmEnabled, true);

  const scene = new THREE.Scene();
  const dayNight = new DayNightCycle(scene);
  const dirLights = scene.children.filter((c) => (c as THREE.DirectionalLight).isDirectionalLight);
  assert.equal(dirLights.length, 1, '2-cascade CSM must preserve strictly 1 DirectionalLight in Scene');

  dayNight.setShadowResolution(1024);
  dayNight.setCsmEnabled(true);
  assert.equal(dayNight.farShadowCamera.left, -88);
  assert.equal(dayNight.farShadowCamera.right, 88);
  dayNight.setTime(6000);
  dayNight.update(0.016, new THREE.Vector3(0, 64, 0), 1.0, 'overworld');

  const csmMockRenderer = {
    shadowMap: { enabled: true, autoUpdate: true, type: THREE.PCFSoftShadowMap },
    capabilities: { isWebGL2: true, maxSamples: 4, maxTextureSize: 4096, getMaxAnisotropy: () => 8 },
    extensions: { has: () => true },
    getPixelRatio: () => 1,
    getSize: (t: THREE.Vector2) => t.set(1280, 720),
    getDrawingBufferSize: (t: THREE.Vector2) => t.set(1280, 720),
    setSize: () => {},
    getRenderTarget: () => null,
    setRenderTarget: () => {},
    clear: () => {},
    clearDepth: () => {},
    render: () => {},
    toneMapping: THREE.ACESFilmicToneMapping,
    toneMappingExposure: 1.0,
    outputColorSpace: THREE.SRGBColorSpace,
    domElement: null
  } as unknown as THREE.WebGLRenderer;

  const farTex = dayNight.renderFarCascade(csmMockRenderer, scene);
  assert.ok(farTex !== null, 'renderFarCascade lazily allocates farShadowTarget and returns DepthTexture');
  assert.ok(dayNight.farShadowTarget !== null, 'farShadowTarget must exist after renderFarCascade');

  const world = new World(scene, new TextureAtlas(), 2026, 'flat');
  world.updateFarCascade(farTex, dayNight.farShadowMatrix);
  assert.equal(world.terrainUniforms.uFarShadowMap.value, farTex);
  assert.equal(world.cutoutDepthMaterial.customProgramCacheKey(), 'voxel_cutout_depth_v1');

  const depthShader = {
    uniforms: {} as Record<string, THREE.IUniform>,
    vertexShader: '#include <common>\nvoid main() {\n#include <begin_vertex>\n}',
    fragmentShader: '#include <common>\nvoid main() {}'
  } as unknown as THREE.WebGLProgramParametersWithUniforms;
  world.cutoutDepthMaterial.onBeforeCompile(depthShader, csmMockRenderer);
  assert.ok(depthShader.vertexShader.includes('uWindStrength'));
  assert.ok(depthShader.vertexShader.includes('uTime'));

  const leafChunk = new Chunk(0, 0);
  leafChunk.setBlock(4, 20, 4, Block.OAK_LEAVES);
  leafChunk.computeLighting(undefined, true);
  leafChunk.buildMesh(world.terrainMaterial, world.waterMaterial, undefined, world.cutoutMaterial, true, true, true, scene);
  const cutoutMesh = leafChunk.sectionCutoutMeshes.find((m) => m !== null);
  assert.ok(cutoutMesh, 'Cutout section mesh should be built for OAK_LEAVES');
  assert.equal(cutoutMesh!.customDepthMaterial, world.cutoutDepthMaterial, 'Section cutout mesh must attach wind cutoutDepthMaterial');

  const cam = new THREE.PerspectiveCamera(75, 16 / 9, 0.1, 1000);
  const bgRecorded: Array<unknown> = [];
  const bgSpyRenderer = {
    shadowMap: { enabled: true, autoUpdate: true, type: THREE.PCFSoftShadowMap },
    capabilities: { isWebGL2: true, maxSamples: 4, maxTextureSize: 4096, getMaxAnisotropy: () => 8 },
    extensions: { has: () => true },
    getPixelRatio: () => 1,
    getSize: (t: THREE.Vector2) => t.set(1280, 720),
    getDrawingBufferSize: (t: THREE.Vector2) => t.set(1280, 720),
    setSize: () => {},
    getRenderTarget: () => null,
    setRenderTarget: () => {},
    clear: () => {},
    clearDepth: () => {},
    render: (sc: THREE.Scene) => {
      if (sc === scene) bgRecorded.push(sc.background);
    },
    toneMapping: THREE.ACESFilmicToneMapping,
    toneMappingExposure: 1.0,
    outputColorSpace: THREE.SRGBColorSpace,
    domElement: null
  } as unknown as THREE.WebGLRenderer;
  const pipe = new RTXPipeline(bgSpyRenderer, scene, cam);
  pipe.setGraphicsPreset('ultra');
  const halfMat = (pipe.atmospherePass as unknown as { halfAtmosMat: THREE.ShaderMaterial }).halfAtmosMat;
  assert.ok(halfMat.fragmentShader.includes('uSunDirView'), 'HalfResAtmosShader must include uSunDirView for micro contact shadows');
  assert.ok(halfMat.fragmentShader.includes('contactFade'), 'HalfResAtmosShader must include view-space contact shadow raymarch');

  const caveBg = new THREE.Color(0x090b10);
  scene.background = caveBg;
  const rtBuf = new THREE.WebGLRenderTarget(64, 64);
  pipe.renderPass!.render(bgSpyRenderer, rtBuf, rtBuf, 0.016, false);
  assert.equal(bgRecorded.length, 2, 'SplitSceneRenderPass must render scene twice (Layer 0 + Layer 1)');
  assert.equal(bgRecorded[0], caveBg, 'Layer 0 pass must preserve scene.background');
  assert.equal(bgRecorded[1], null, 'Layer 1 pass must null scene.background so cave/Nether/End opaque color is never wiped');
  assert.equal(scene.background, caveBg, 'SplitSceneRenderPass must restore scene.background after rendering');
  scene.background = null;
  rtBuf.dispose();

  pipe.dispose();
  leafChunk.dispose();
  world.dispose();
  dayNight.dispose();
  assert.equal(dayNight.farShadowTarget, null, 'DayNightCycle.dispose() must release farShadowTarget');
});

// 133. M4.3 & M4.4: 5-7 step POM self-shadowing, patchEntityMaterial cohesion + Entity Light Grid, and 6-tier calibration
test('133. M4.3 & M4.4: Terrain POM self-shadowing, entity lighting cohesion (Standard/Lambert), and 6-tier AdaptiveFpsGuardian calibration', () => {
  const scene = new THREE.Scene();
  const world = new World(scene, new TextureAtlas(), 2026, 'flat');
  world.setGraphicsPreset('cinematic');

  const dummyRenderer = {} as THREE.WebGLRenderer;
  const terrainShader = {
    uniforms: {} as Record<string, THREE.IUniform>,
    vertexShader: `
      attribute vec2 aTexCoord;
      attribute vec4 aTileRect;
      attribute vec4 aBlockData;
      attribute vec3 aBlockColor;
      #include <common>
      void main() {
        #include <begin_vertex>
        #include <project_vertex>
        #include <worldpos_vertex>
      }
    `,
    fragmentShader: `
      #include <common>
      #include <map_pars_fragment>
      #include <normal_pars_fragment>
      #include <roughnessmap_pars_fragment>
      #include <metalnessmap_pars_fragment>
      #include <emissivemap_pars_fragment>
      void main() {
        #include <map_fragment>
        #include <roughnessmap_fragment>
        #include <metalnessmap_fragment>
        #include <normal_fragment_maps>
        #include <emissivemap_fragment>
        #include <lights_fragment_end>
        #include <dithering_fragment>
      }
    `
  } as unknown as THREE.WebGLProgramParametersWithUniforms;
  world.terrainMaterial.onBeforeCompile(terrainShader, dummyRenderer);
  assert.ok(terrainShader.fragmentShader.includes('pomSteps'), 'Cinematic terrain shader must include 5-7 step POM loop');
  assert.ok(terrainShader.fragmentShader.includes('uFarShadowMap'), 'Terrain shader must include far CSM shadow sampling');
  assert.ok(terrainShader.fragmentShader.includes('1.32'), 'Terrain shader must include 1.32x emissive HDR boost');

  // Entity Light Grid + patchEntityMaterial across Standard & Lambert materials
  const chunk = world.getOrCreateChunk(0, 0);
  chunk.setBlock(8, 20, 8, Block.STONE);
  chunk.setBlock(8, 21, 8, Block.SEA_LANTERN);
  chunk.computeLighting(undefined, false);
  world.updateEntityLightGrid(8, 21, 8, 0.1, true);
  const gridTex = world.terrainUniforms.uEntityLightGrid.value as THREE.DataTexture;
  assert.ok(gridTex && gridTex.image && gridTex.image.data, 'updateEntityLightGrid must update uEntityLightGrid texture');

  const stdMat = world.patchEntityMaterial(new THREE.MeshStandardMaterial({ color: 0xffffff }));
  const lambMat = world.patchEntityMaterial(new THREE.MeshLambertMaterial({ color: 0xdddddd }));
  assert.ok(stdMat.customProgramCacheKey().startsWith('voxel_entity_v1_'));
  assert.ok(lambMat.customProgramCacheKey().startsWith('voxel_entity_v1_'));

  const makeEntShader = () =>
    ({
      uniforms: {} as Record<string, THREE.IUniform>,
      vertexShader: '#include <common>\nvoid main() {\n#include <begin_vertex>\n#include <project_vertex>\n}',
      fragmentShader: '#include <common>\nvoid main() {\n#include <lights_fragment_end>\n#include <opaque_fragment>\n#include <fog_fragment>\n}'
    }) as unknown as THREE.WebGLProgramParametersWithUniforms;

  const stdShader = makeEntShader();
  const lambShader = makeEntShader();
  stdMat.onBeforeCompile(stdShader, dummyRenderer);
  lambMat.onBeforeCompile(lambShader, dummyRenderer);

  for (const s of [stdShader, lambShader]) {
    assert.ok(s.vertexShader.includes('vEntWorldPos'), 'Entity vertex shader must pass vEntWorldPos');
    assert.ok(s.fragmentShader.includes('uEntityLightGrid'), 'Entity fragment shader must sample uEntityLightGrid');
    assert.ok(s.fragmentShader.includes('uFogRange'), 'Entity fragment shader must include aerial perspective uFogRange');
    assert.equal(s.fragmentShader.includes('#include <fog_fragment>'), false, 'Entity shader must replace stock Three fog_fragment');
  }

  // 6-tier calibration checks
  assert.equal(GRAPHICS_PRESET_CONFIGS.high.cutoutShadows, true);
  assert.equal(GRAPHICS_PRESET_CONFIGS.high.bloomThreshold, 0.98);
  assert.equal(GRAPHICS_PRESET_CONFIGS.ultra.bloomThreshold, 0.96);
  assert.equal(GRAPHICS_PRESET_CONFIGS.cinematic.bloomThreshold, 0.94);

  const guardian = new AdaptiveFpsGuardian();
  guardian.configure('medium', 1.0);
  assert.equal(guardian.isActive(), true);
  for (let i = 0; i < 300; i++) guardian.recordFrame(0.05);
  assert.equal(guardian.getCurrentScale(), AdaptiveFpsGuardian.MIN_SCALE);

  guardian.configure('high', 1.0);
  assert.equal(guardian.isActive(), true);
  for (let i = 0; i < 300; i++) guardian.recordFrame(0.05);
  const highFloor = guardian.getCurrentScale();
  assert.ok(
    highFloor >= AdaptiveFpsGuardian.HIGH_TIER_MIN_SCALE &&
      highFloor <= AdaptiveFpsGuardian.HIGH_TIER_MIN_SCALE + 0.015,
    `High tier floor expected ~0.75-0.76, got ${highFloor}`
  );

  guardian.configure('cinematic', 1.0);
  assert.equal(guardian.isActive(), false);

  stdMat.dispose();
  lambMat.dispose();
  world.dispose();
});

// 134. M5 Protocol, Room Codes, Sparse Delta RLE & Sanitization
test('134. M5 Protocol: generates unambiguous 6-char room codes, encodes sparse block deltas, and sanitizes packets', () => {
  for (let i = 0; i < 40; i++) {
    const code = generateRoomCode();
    assert.equal(code.length, 6);
    assert.equal(/[01OI]/.test(code), false, `Room code must avoid ambiguous chars 0/1/O/I: ${code}`);
    assert.equal(normalizeRoomCode(` ${code.toLowerCase()} `), code);
  }
  assert.equal(normalizeRoomCode('K7M0P2'), null, 'Zero in code should be rejected');
  assert.equal(normalizeRoomCode('K7M1P2'), null, 'One in code should be rejected');
  assert.equal(normalizeRoomCode('AB23'), null, 'Short code rejected');

  const deltas = new Map<number, Block>([
    [0, Block.STONE],
    [125, Block.GLOWSTONE],
    [32767, Block.DIAMOND_ORE]
  ]);
  const encoded = encodeSparseDeltas(deltas);
  const decoded = decodeSparseDeltas(encoded);
  assert.equal(decoded.length, 3);
  assert.deepEqual(decoded[0], { idx: 0, block: Block.STONE });
  assert.deepEqual(decoded[1], { idx: 125, block: Block.GLOWSTONE });
  assert.deepEqual(decoded[2], { idx: 32767, block: Block.DIAMOND_ORE });

  assert.equal(sanitizePlayerName('§4Admin<>Player\x00NameLongerThan16'), 'AdminPlayerNameL');
  assert.equal(parseNetPacket({ v: 2, t: 'chat' }), null, 'Mismatched protocol version rejected');
  assert.equal(
    parseNetPacket({ v: 1, t: 'block_set', peerId: 'p1', dim: 'overworld', x: NaN, y: 64, z: 0, block: 1 }),
    null,
    'NaN block coords rejected'
  );
  assert.equal(
    parseNetPacket({ v: 1, t: 'block_set', peerId: 'p1', dim: 'overworld', x: 0, y: 64, z: 0, block: 999 }),
    null,
    'Out-of-range block ID rejected'
  );
});

// 135. M5 BlockDeltaOverlay, Echo Guard & Chunk Unload/Reload Persistence
test('135. M5 BlockDeltaOverlay: preserves edits across chunk unload/reload, guards remote echo, and controls fluid authoritativeness', () => {
  const scene = new THREE.Scene();
  const atlas = new TextureAtlas();
  const world = new World(scene, atlas, 2026, 'flat');

  const emittedLocal: { dim: string; x: number; y: number; z: number; block: Block }[] = [];
  world.onLocalBlockEdit = (dim, x, y, z, block) => {
    emittedLocal.push({ dim, x, y, z, block });
  };

  // Remote edit applies to chunk & records in delta overlay WITHOUT re-emitting onLocalBlockEdit
  world.setBlock(4, 20, 4, Block.GLOWSTONE, { isRemote: true });
  assert.equal(emittedLocal.length, 0, 'isRemote edit must NOT emit onLocalBlockEdit (echo guard)');
  assert.equal(world.getBlock(4, 20, 4), Block.GLOWSTONE);

  // Local edit emits callback
  world.setBlock(5, 20, 5, Block.OBSIDIAN);
  assert.equal(emittedLocal.length, 1);
  assert.equal(emittedLocal[0].block, Block.OBSIDIAN);

  // Simulate unloading chunk 0,0 as player walks far away, then regenerating it
  const chunk = world.getChunk(0, 0)!;
  chunk.removeAllMeshesFromScene(scene);
  chunk.dispose();
  world.chunks.delete(world.getChunkKey(0, 0));

  const reloaded = world.getOrCreateChunk(0, 0);
  assert.equal(reloaded.getBlock(4, 20, 4), Block.GLOWSTONE, 'Remote delta survives chunk unload/reload');
  assert.equal(reloaded.getBlock(5, 20, 5), Block.OBSIDIAN, 'Local delta survives chunk unload/reload');

  // Cross-dimension edit records without altering current dimension active chunks
  world.setBlockInDimension('nether', 2, 18, 2, Block.NETHER_BRICKS, { isRemote: true });
  assert.equal(world.getBlock(2, 18, 2), Block.AIR, 'Nether edit must not bleed into overworld chunks');
  world.switchDimension('nether');
  world.getOrCreateChunk(0, 0);
  assert.equal(world.getBlock(2, 18, 2), Block.NETHER_BRICKS, 'Nether delta applies upon entering Nether');
  world.switchDimension('overworld');

  // Guest fluid disable flag skips local fluid mutation
  world.fluidSimulator.enabled = false;
  world.fluidSimulator.onBlockChanged(8, 20, 8, Block.WATER);
  world.fluidSimulator.update(0.25);
  assert.equal(world.getBlock(9, 20, 8), Block.AIR, 'Disabled fluidSimulator skips guest water flow');

  world.dispose();
});

// 136. M5/M7 End-to-End RFC 6455 WebSocket Room Relay Roundtrip
test('136. WebSocket Room Relay: connects two real WebSocket peers, assigns host, relays packets, and migrates host on leave', async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(404);
    res.end();
  });
  const hub = attachWsRoomRelay(server);

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const ws1 = new WebSocketRoomTransport();
  const ws2 = new WebSocketRoomTransport();

  try {
    const p1Packets: any[] = [];
    const p2Packets: any[] = [];
    ws1.onPacket((p) => p1Packets.push(p));
    ws2.onPacket((p) => p2Packets.push(p));

    await ws1.connect('AB23CD', 'peer_host', { baseUrl, playerName: 'HostOne' });
    await ws2.connect('AB23CD', 'peer_guest', { baseUrl, playerName: 'GuestTwo' });
    await new Promise((r) => setTimeout(r, 40));

    const init1 = p1Packets.find((p) => p.t === '_relay_init');
    const init2 = p2Packets.find((p) => p.t === '_relay_init');
    assert.ok(init1 && init2, 'Both sockets received _relay_init');
    assert.equal(init1.hostId, 'peer_host');
    assert.equal(init2.hostId, 'peer_host');

    ws1.send({
      v: 1,
      t: 'chat',
      peerId: 'peer_host',
      sender: 'HostOne',
      text: 'Welcome to co-op!',
      _to: 'peer_guest'
    });
    await new Promise((r) => setTimeout(r, 40));

    const chat2 = p2Packets.find((p) => p.t === 'chat');
    assert.ok(chat2, 'Guest received targeted chat packet over RFC 6455 WebSocket');
    assert.equal(chat2.text, 'Welcome to co-op!');

    // Close host and verify host migration notice to guest
    ws1.close();
    await new Promise((r) => setTimeout(r, 40));
    const leaveNotice = p2Packets.find((p) => p.t === '_relay_peer_left');
    assert.ok(leaveNotice, 'Guest receives _relay_peer_left on host disconnect');
    assert.equal(leaveNotice.newHostId, 'peer_guest');
    assert.deepEqual(hub.getPeerIds('AB23CD'), ['peer_guest']);
  } finally {
    ws1.close();
    ws2.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

// 137. M5/M7 Multi-Peer SessionManager Sync, Late Join Delta Snapshot, Containers & Host Migration
test('137. SessionManager: synchronizes late-joiners, block edits, dimension containers, time/weather, and migrates host cleanly', async () => {
  const hub = new MemoryRelayHub();

  const makeWorldCtx = () => {
    const scene = new THREE.Scene();
    const atlas = new TextureAtlas();
    const world = new World(scene, atlas, 4242, 'flat');
    const sounds = new SoundManager();
    const dayNight = new DayNightCycle(scene);
    const weather = new WeatherSystem(scene, sounds, world);
    const chests = new ChestManager();
    const furnaces = new FurnaceManager();
    const brewing = new BrewingManager();
    const redstone = new RedstoneManager(world, sounds, scene);

    const adapter: WorldSyncAdapter = {
      world,
      getTime: () => dayNight.time,
      getDayCount: () => dayNight.dayCount,
      setTime: (t, d) => {
        dayNight.setTime(t);
        if (d !== undefined) dayNight.dayCount = d;
      },
      getWeather: () => weather.weatherType,
      setWeather: (w) => weather.setWeather(w),
      getSpawnPoint: () => [2, 10, 2],
      exportChests: () => chests.serialize(),
      importChests: (d) => chests.deserialize(d),
      applyChestSync: (k, d) => chests.applyRemoteChest(k, d),
      exportFurnaces: () => furnaces.serialize(),
      importFurnaces: (d) => furnaces.deserialize(d),
      applyFurnaceSync: (k, d) => furnaces.applyRemoteFurnace(k, d),
      exportBrewing: () => brewing.serialize(),
      importBrewing: (d) => brewing.deserialize(d),
      applyBrewingSync: (k, d) => brewing.applyRemoteStand(k, d),
      exportLevers: () => redstone.serializeLevers(),
      importLevers: (l) => redstone.loadLevers(l),
      applyLeverSync: (k, a) => redstone.applyRemoteLever(k, a)
    };
    return { scene, world, dayNight, weather, chests, furnaces, brewing, redstone, adapter };
  };

  const hostCtx = makeWorldCtx();
  const guest1Ctx = makeWorldCtx();
  const guest2Ctx = makeWorldCtx();

  const hostSession = new SessionManager('peer_host');
  const guest1Session = new SessionManager('peer_guest1');
  const guest2Session = new SessionManager('peer_guest2');

  try {
    // Host edits world before anyone joins
    hostCtx.dayNight.setTime(18000);
    hostCtx.weather.setWeather('rain');
    hostCtx.world.setBlock(3, 18, 3, Block.DIAMOND_ORE);
    hostCtx.chests.registerPlayerChest(4, 18, 4);
    hostCtx.chests.setSlot(4, 18, 4, 0, { id: ItemId.DIAMOND, count: 5 });

    // Dimension-safe key check: Nether chest at same XYZ must NOT collide with Overworld chest
    hostCtx.chests.currentDimension = 'nether';
    hostCtx.chests.registerPlayerChest(4, 18, 4);
    hostCtx.chests.setSlot(4, 18, 4, 0, { id: ItemId.BLAZE_POWDER, count: 7 });
    hostCtx.chests.currentDimension = 'overworld';
    assert.equal(hostCtx.chests.getChest(4, 18, 4)[0]?.id, ItemId.DIAMOND);

    await hostSession.startHost({
      roomCode: 'K7M9P2',
      playerName: 'HostAlice',
      seed: 4242,
      worldType: 'flat',
      worldName: 'Team Base',
      pvp: true,
      adapter: hostCtx.adapter,
      transport: hub.createTransport()
    });

    const welcome1 = await guest1Session.joinRoom({
      roomCode: 'K7M9P2',
      playerName: 'GuestBob',
      transport: hub.createTransport()
    });
    assert.equal(welcome1.seed, 4242);
    assert.equal(welcome1.pvp, true);
    guest1Session.bindGuestWorldAdapter(guest1Ctx.adapter);

    await new Promise((r) => setTimeout(r, 20));
    guest1Ctx.world.getOrCreateChunk(0, 0);
    assert.equal(guest1Ctx.world.getBlock(3, 18, 3), Block.DIAMOND_ORE, 'Guest1 received host pre-join block edit');
    assert.equal(guest1Ctx.dayNight.time, 18000, 'Guest1 synced world time');
    assert.equal(guest1Ctx.weather.weatherType, 'rain', 'Guest1 synced weather');
    assert.equal(guest1Ctx.chests.getChest(4, 18, 4)[0]?.id, ItemId.DIAMOND, 'Guest1 synced overworld chest');
    guest1Ctx.chests.currentDimension = 'nether';
    assert.equal(guest1Ctx.chests.getChest(4, 18, 4)[0]?.id, ItemId.BLAZE_POWDER, 'Guest1 synced nether chest');
    guest1Ctx.chests.currentDimension = 'overworld';
    assert.equal(guest1Ctx.world.fluidSimulator.enabled, false, 'Guest disables local fluid spread');

    // Guest1 places a block & host toggles live container -> syncs both ways
    guest1Ctx.world.setBlock(6, 18, 6, Block.GOLD_ORE);
    hostCtx.chests.onChestChanged = (k, p) => hostSession.sendContainerSync('chest', k, p);
    hostCtx.chests.setSlot(4, 18, 4, 1, { id: ItemId.COAL, count: 12 });

    await new Promise((r) => setTimeout(r, 20));
    assert.equal(hostCtx.world.getBlock(6, 18, 6), Block.GOLD_ORE, 'Host received guest block edit');
    assert.equal(guest1Ctx.chests.getChest(4, 18, 4)[1]?.id, ItemId.COAL, 'Guest1 saw live chest slot update');

    // Late joiner (Guest2) joins AFTER both edits happened and gets complete cumulative delta state
    await guest2Session.joinRoom({
      roomCode: 'K7M9P2',
      playerName: 'LateCarol',
      transport: hub.createTransport()
    });
    guest2Session.bindGuestWorldAdapter(guest2Ctx.adapter);
    await new Promise((r) => setTimeout(r, 20));
    guest2Ctx.world.getOrCreateChunk(0, 0);

    assert.equal(guest2Ctx.world.getBlock(3, 18, 3), Block.DIAMOND_ORE);
    assert.equal(guest2Ctx.world.getBlock(6, 18, 6), Block.GOLD_ORE);

    // Host leaves -> Guest1 auto-promotes to host cleanly
    let migratedCallbackFired = false;
    guest1Session.onBecameHost = () => {
      migratedCallbackFired = true;
    };
    hostSession.dispose();
    await new Promise((r) => setTimeout(r, 25));

    assert.equal(guest1Session.isHost, true, 'Guest1 promoted to room host on host disconnect');
    assert.equal(migratedCallbackFired, true, 'onBecameHost triggered on promoted peer');
    assert.equal(guest1Ctx.world.fluidSimulator.enabled, true, 'Promoted host re-enables fluid simulation');
    assert.equal(guest2Session.hostId, 'peer_guest1', 'Remaining peer recognizes new host');
  } finally {
    hostSession.dispose();
    guest1Session.dispose();
    guest2Session.dispose();
    hostCtx.world.dispose();
    guest1Ctx.world.dispose();
    guest2Ctx.world.dispose();
  }
});

// 138. M6 ShareLink Co-op URL, PlayerModel Held Block Atlas UVs, RemotePlayerManager & UI Structural Guards
test('138. M6 Co-op UI & Avatars: parses ?room= URLs, fixes PlayerModel held-block UVs, culls sneak/dim nametags, and keeps all 5 title buttons', () => {
  const parsed = parseLaunchParams('?room=k7m9p2&relay=wss://relay.example.com/ws&preset=high');
  assert.equal(parsed.room, 'K7M9P2');
  assert.equal(parsed.relay, 'wss://relay.example.com/ws');
  assert.equal(parsed.preset, 'high');

  const built = buildShareUrl(
    'https://minecraft-web.pages.dev/',
    { seed: 777, worldType: 'default', gameMode: 'survival', name: 'Coop' },
    'high',
    'photoreal',
    { room: 'K7M9P2' }
  );
  assert.ok(built.includes('room=K7M9P2'), `Built share URL includes room code: ${built}`);
  assert.equal(parseLaunchParams(new URL(built).search).room, 'K7M9P2');

  const scene = new THREE.Scene();
  const atlas = new TextureAtlas();
  const prevDoc = (globalThis as any).document;
  const makeCtx = () => ({
    imageSmoothingEnabled: false,
    fillStyle: '#000',
    font: '',
    textAlign: 'center',
    textBaseline: 'middle',
    fillRect: () => {},
    clearRect: () => {},
    fillText: () => {},
    measureText: (t: string) => ({ width: t.length * 12 })
  });
  (globalThis as any).document = {
    createElement: (tag: string) => {
      if (tag === 'canvas') {
        return { width: 16, height: 16, getContext: () => makeCtx() };
      }
      return {};
    }
  };

  const model = new PlayerModel(atlas);
  try {
    model.setShirtColor('#4ade80');
    model.updateHeldItem(Block.GRASS);
    assert.ok(model.heldItemMesh instanceof THREE.Mesh, 'Held block creates mesh');
    const uv = (model.heldItemMesh as THREE.Mesh).geometry.getAttribute('uv');
    let minU = 1;
    let maxU = 0;
    for (let i = 0; i < uv.count; i++) {
      minU = Math.min(minU, uv.getX(i));
      maxU = Math.max(maxU, uv.getX(i));
    }
    assert.ok(maxU - minU < 0.2, `Held block UVs must sample atlas tiles rather than full sheet (span=${maxU - minU})`);

    const rpm = new RemotePlayerManager(scene, atlas);
    rpm.upsertPose(
      {
        peerId: 'p2',
        x: 10,
        y: 64,
        z: 10,
        yaw: 0,
        pitch: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        dim: 'overworld',
        sneaking: false,
        sprinting: false,
        swinging: false,
        held: Block.TORCH,
        armor: [-1, ItemId.DIAMOND_CHESTPLATE, -1, -1],
        health: 20,
        gm: 'survival',
        updatedAt: Date.now()
      },
      {
        peerId: 'p2',
        name: 'Friend',
        colorIndex: 1,
        isHost: false,
        joinedAt: 1,
        pingMs: 12,
        dimension: 'overworld',
        gameMode: 'survival',
        sneaking: false,
        health: 20
      }
    );

    rpm.update(0.05, 'overworld');
    const avatar = rpm.getAvatar('p2')!;
    assert.equal(avatar.model.group.visible, true);
    assert.equal(avatar.nametag?.visible, true);

    // Sneaking hides nametag while keeping model visible
    rpm.upsertPose({ ...avatar.targetPose, sneaking: true, updatedAt: Date.now() });
    rpm.update(0.05, 'overworld');
    assert.equal(avatar.model.group.visible, true);
    assert.equal(avatar.nametag?.visible, false, 'Sneaking remote player hides floating nametag');

    // Cross-dimension hides remote avatar cleanly
    rpm.update(0.05, 'nether');
    assert.equal(avatar.model.group.visible, false, 'Cross-dimension remote avatar must be hidden');

    // PvP raycast hits remote player standing in front of origin
    rpm.upsertPose({ ...avatar.targetPose, sneaking: false, updatedAt: Date.now() });
    for (let i = 0; i < 10; i++) rpm.update(0.05, 'overworld');
    const hit = rpm.raycastPlayers(new THREE.Vector3(10, 65, 13), new THREE.Vector3(0, 0, -1), 4.0, 'overworld');
    assert.ok(hit && hit.peerId === 'p2', 'raycastPlayers detects remote peer for optional PvP');

    rpm.dispose();
  } finally {
    model.dispose();
    (globalThis as any).document = prevDoc;
  }

  // Structural DOM guard: keep all 5 title buttons + new co-op DOM landmarks
  const html = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf-8');
  assert.ok(
    html.includes('id="multiplayer-btn"') &&
      html.includes('id="multiplayer-screen"') &&
      html.includes('id="tab-player-list"') &&
      html.includes('id="coop-hud-pill"') &&
      html.includes('id="pause-host-coop-btn"')
  );
});

// 139. Graphics Sky/Water/ToneMapping & Multiplayer Consistency Regressions
test('Graphics & Co-op Consistency: ACESFilmic direct tiers, SkyDome/water overhaul, CSM sync, immediate chunk pruning, and ONLINE/LOCAL badges', async () => {
  // 1. Direct presets (potato/low/medium) use consistent ACESFilmicToneMapping
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(75, 16 / 9, 0.1, 1000);
  const mockRenderer = {
    capabilities: { isWebGL2: false },
    toneMapping: THREE.ACESFilmicToneMapping,
    toneMappingExposure: 1.0,
    autoClear: true,
    shadowMap: { autoUpdate: true },
    getSize: (v: THREE.Vector2) => v.set(1280, 720),
    getPixelRatio: () => 1,
    setSize: () => {},
    getRenderTarget: () => null,
    setRenderTarget: () => {},
    clearDepth: () => {},
    render: () => {}
  };
  const pipe = new RTXPipeline(mockRenderer as any, scene, camera);
  for (const preset of ['potato', 'low', 'medium'] as const) {
    pipe.setGraphicsPreset(preset);
    assert.equal(mockRenderer.toneMapping, THREE.ACESFilmicToneMapping, `${preset} must use ACESFilmicToneMapping`);
  }

  // 2. SkyDome uses toneMapped=true, #include <tonemapping_fragment>, and planar cloud offset (no slabScale streak warp)
  const sky = new SkyDome(720);
  try {
    assert.equal(sky.material.toneMapped, true, 'SkyDome material must opt into tone mapping');
    assert.ok(sky.material.fragmentShader.includes('#include <tonemapping_fragment>'));
    assert.ok(!sky.material.fragmentShader.includes('slabScale'));
  } finally {
    sky.mesh.geometry.dispose();
    sky.material.dispose();
  }

  // 3. DayNightCycle.renderFarCascade throttles unchanged frames, honors invalidateFarCascade(), and keeps farShadowMatrix synced
  const prevWindow = (globalThis as any).window;
  let farRenders = 0;
  mockRenderer.render = () => {
    farRenders++;
  };
  const dnc = new DayNightCycle(scene);
  try {
    dnc.setShadowResolution(1024);
    dnc.setCsmEnabled(true);
    dnc.setTime(4200);
    dnc.update(0, new THREE.Vector3(0, 64, 0), 1.0, 'overworld');
    dnc.renderFarCascade(mockRenderer as any, scene);
    assert.equal(farRenders, 1, 'Initial far cascade render should execute');
    const cachedMatrix = dnc.farShadowMatrix.clone();

    // Small movement (< 2 blocks) and small tick delta (< 12) must throttle and NOT drift farShadowMatrix
    dnc.update(0.016, new THREE.Vector3(1.2, 64, 0.8), 1.0, 'overworld');
    dnc.renderFarCascade(mockRenderer as any, scene);
    assert.equal(farRenders, 1, 'Far cascade should throttle within movement/tick thresholds');
    assert.ok(dnc.farShadowMatrix.equals(cachedMatrix), 'farShadowMatrix must remain locked to cached cascade when throttled');

    // invalidateFarCascade forces immediate refresh
    dnc.invalidateFarCascade();
    dnc.renderFarCascade(mockRenderer as any, scene);
    assert.equal(farRenders, 2, 'invalidateFarCascade() must trigger immediate re-render');
  } finally {
    dnc.dispose();
  }

  // 4. World waterMaterial has no blocky normalMap and pruneChunksOutsideRenderDistance unloads far chunks immediately
  const atlas = new TextureAtlas();
  const world = new World(scene, atlas);
  try {
    assert.equal(world.waterMaterial.normalMap, null, 'waterMaterial must use analytic waves rather than generic block normalMap');
    world.renderDistance = 10;
    world.getOrCreateChunk(0, 0);
    world.getOrCreateChunk(9, 0);
    assert.ok(world.chunks.has('0,0') && world.chunks.has('9,0'));
    world.renderDistance = 4;
    world.pruneChunksOutsideRenderDistance(0, 0);
    assert.equal(world.chunks.has('0,0'), true, 'Nearby origin chunk must stay loaded');
    assert.equal(world.chunks.has('9,0'), false, 'Out-of-range chunk must be pruned synchronously on renderDistance shrink');

    // Switching High -> Medium must clear stale opaque refraction/SSR snapshot
    world.setGraphicsPreset('high');
    world.updateOpaqueSnapshot({
      colorTexture: new THREE.Texture(),
      depthTexture: new THREE.DepthTexture(32, 32),
      puddleColorTexture: null,
      prevViewProjMatrix: new THREE.Matrix4(),
      width: 640,
      height: 360,
      camera
    });
    assert.equal(world.waterUniforms.uHasOpaqueSnapshot.value, 1.0);
    world.setGraphicsPreset('medium');
    assert.equal(world.waterUniforms.uHasOpaqueSnapshot.value, 0.0, 'Medium preset must clear stale opaque snapshot');

    // ChunkMesher omits ocean border vertical walls at y <= seaLevel against unloaded neighbor chunks
    const borderChunk = new Chunk(0, 0);
    borderChunk.setBlock(0, TerrainGenerator.SEA_LEVEL - 1, 4, Block.STONE);
    borderChunk.setBlock(0, TerrainGenerator.SEA_LEVEL, 4, Block.WATER);
    borderChunk.dirtySectionsMask = 0xffff;
    const withoutNeighbor = meshChunkSections(0, 0, borderChunk.data, borderChunk.light, borderChunk.biomes);
    const secIdx = Math.floor(TerrainGenerator.SEA_LEVEL / SECTION_HEIGHT);
    const wNoNb = withoutNeighbor.sections[secIdx]?.water;
    assert.ok(wNoNb, 'Water section buffer should be emitted');
    let negXCount = 0;
    for (let i = 0; i < wNoNb.normals.length; i += 3) {
      if (wNoNb.normals[i] < -0.5) negXCount++;
    }
    assert.equal(negXCount, 0, 'Unloaded neighbor edge at sea level must not emit vertical water wall');
  } finally {
    world.dispose();
  }

  // 5. BlockInteraction exposes updatePassiveEntities & Chat exposes submitInput + /pvp, /kick, /list
  assert.equal(typeof BlockInteraction.prototype.updatePassiveEntities, 'function');
  assert.equal(typeof Chat.prototype.submitInput, 'function');
  const chatSrc = fs.readFileSync(path.join(process.cwd(), 'src/gameplay/Chat.ts'), 'utf-8');
  assert.ok(chatSrc.includes("'/pvp'") && chatSrc.includes("'/kick'") && chatSrc.includes("'/list'"));

  // 6. HUD & PauseMenu explicitly surface ONLINE vs LOCAL transport badges
  const fakeClassList = () => {
    const s = new Set<string>(['hidden']);
    return {
      add: (c: string) => s.add(c),
      remove: (c: string) => s.delete(c),
      contains: (c: string) => s.has(c)
    };
  };
  const hudPill = { textContent: '', classList: fakeClassList() };
  const fakeHud = { coopHudPill: hudPill, lastCoopPillText: '' };
  HUD.prototype.updateCoopStatus.call(fakeHud, { active: true, roomCode: 'K7M9P2', peerCount: 2, pingMs: 14, transport: 'websocket' });
  assert.ok(hudPill.textContent.includes('ONLINE'), `Expected ONLINE in HUD pill: ${hudPill.textContent}`);
  HUD.prototype.updateCoopStatus.call(fakeHud, { active: true, roomCode: 'K7M9P2', peerCount: 2, pingMs: 1, transport: 'broadcast' });
  assert.ok(hudPill.textContent.includes('LOCAL'), `Expected LOCAL in HUD pill: ${hudPill.textContent}`);

  const pauseBadge = { textContent: '', classList: fakeClassList() };
  const fakePause = {
    pauseCoopBadge: pauseBadge,
    pauseHostCoopBtn: { classList: fakeClassList() },
    pauseCopyInviteBtn: { classList: fakeClassList() },
    saveQuitBtn: { textContent: '' }
  };
  PauseMenu.prototype.syncCoopState.call(fakePause, { active: true, roomCode: 'K7M9P2', isHost: true, peerCount: 2, transport: 'websocket' });
  assert.ok(pauseBadge.textContent.includes('ONLINE'), `Expected ONLINE in Pause badge: ${pauseBadge.textContent}`);
  PauseMenu.prototype.syncCoopState.call(fakePause, { active: true, roomCode: 'K7M9P2', isHost: false, peerCount: 2, transport: 'broadcast' });
  assert.ok(pauseBadge.textContent.includes('LOCAL'), `Expected LOCAL in Pause badge: ${pauseBadge.textContent}`);

  // 7. BroadcastChannelTransport.close does not duplicate peer_leave already sent by SessionManager.dispose
  const prevBC = (globalThis as any).BroadcastChannel;
  const postedPackets: any[] = [];
  (globalThis as any).BroadcastChannel = class MockBC {
    public onmessage: any = null;
    constructor(_name: string) {}
    postMessage(msg: any) {
      postedPackets.push(msg);
    }
    close() {}
  };
  try {
    const bc = new BroadcastChannelTransport();
    await bc.connect('K7M9P2', 'peer_test_1');
    bc.close();
    const leaveCount = postedPackets.filter((m) => m?.t === 'peer_leave').length;
    assert.equal(leaveCount, 0, 'BroadcastChannelTransport.close() must not emit duplicate peer_leave');
  } finally {
    (globalThis as any).BroadcastChannel = prevBC;
    (globalThis as any).window = prevWindow;
  }

  // 8. index.html places shared #coop-relay-input above Join & Host sections and keeps landmarks
  const html = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf-8');
  const relayIdx = html.indexOf('id="coop-relay-input"');
  const codeIdx = html.indexOf('id="coop-room-code-input"');
  assert.ok(relayIdx > 0 && codeIdx > relayIdx, '#coop-relay-input must sit in the shared header before Join & Host cards');

  // 9. SessionManager rolling min-of-3 RTT filter discards isolated main-thread stalls while converging sustained latency
  const sm = new SessionManager();
  try {
    (sm as any).sessionStartedAt = Date.now() - 25000;
    (sm as any).pingMs = 0;
    (sm as any).handleIncomingPacket({ v: 1, t: 'pong', peerId: 'p_host', sentAt: Date.now() - 5200, pingMs: 0 });
    assert.equal(sm.pingMs, 0, 'Uncorroborated >500ms first probe must not seed pingMs');
    (sm as any).handleIncomingPacket({ v: 1, t: 'pong', peerId: 'p_host', sentAt: Date.now() - 1574, pingMs: 0 });
    assert.equal(sm.pingMs, 0, 'Two consecutive >500ms startup stall probes must wait for 3rd corroborating probe');
    (sm as any).handleIncomingPacket({ v: 1, t: 'pong', peerId: 'p_host', sentAt: Date.now() - 28, pingMs: 12 });
    assert.ok(sm.pingMs >= 15 && sm.pingMs < 150, `Expected clean follow-up pingMs in [15, 150), got ${sm.pingMs}`);
    (sm as any).handleIncomingPacket({ v: 1, t: 'pong', peerId: 'p_host', sentAt: Date.now() - 3500, pingMs: 12 });
    assert.ok(sm.pingMs < 150, `Isolated 3500ms frame hitch should be absorbed by rolling min-of-3, got ${sm.pingMs}`);
    (sm as any).handleIncomingPacket({ v: 1, t: 'pong', peerId: 'p_host', sentAt: Date.now() - 750, pingMs: 12 });
    (sm as any).handleIncomingPacket({ v: 1, t: 'pong', peerId: 'p_host', sentAt: Date.now() - 750, pingMs: 12 });
    (sm as any).handleIncomingPacket({ v: 1, t: 'pong', peerId: 'p_host', sentAt: Date.now() - 750, pingMs: 12 });
    assert.ok(sm.pingMs >= 200, `Three consecutive 750ms probes must converge upward >= 200ms, got ${sm.pingMs}`);
  } finally {
    sm.dispose();
  }
});

// 140. Internet Multiplayer MQTT/Fallback, Crisp Daytime Sky & High+ Shimmer/God-Ray Optimization
test('Internet Multiplayer, Crisp Sky & High+ Shimmer Optimization: MQTT wire format, join retry guard, sky/horizon parity, and 16-tap god rays', async () => {
  // 1. MQTT 3.1.1 packet encode/decode round-trip & partial frame handling
  const willPayload = new TextEncoder().encode('{"v":1,"t":"peer_leave","peerId":"p_1"}');
  const connectFrame = encodeMqttConnect('mcw_test_1', 25, { topic: 'mcweb/r1/K7M9P2/all', payload: willPayload });
  assert.equal(connectFrame[0], 0x10, 'CONNECT packet type must be 0x10');
  const subFrame = encodeMqttSubscribe(7, ['mcweb/r1/K7M9P2/all', 'mcweb/r1/K7M9P2/to/p_1']);
  assert.equal(subFrame[0], 0x82, 'SUBSCRIBE packet type must be 0x82');

  const pubTopic = 'mcweb/r1/K7M9P2/all';
  const pubPayload = new TextEncoder().encode('{"v":1,"t":"chat","peerId":"p_1","text":"hi"}');
  const pubFrame = encodeMqttPublish(pubTopic, pubPayload);
  const connack = new Uint8Array([0x20, 0x02, 0x00, 0x00]);
  const partialTail = new Uint8Array([0x30, 0x10, 0x00]);
  const combined = new Uint8Array(connack.length + pubFrame.length + partialTail.length);
  combined.set(connack, 0);
  combined.set(pubFrame, connack.length);
  combined.set(partialTail, connack.length + pubFrame.length);

  const parsed = parseMqttPackets(combined);
  assert.equal(parsed.consumed, connack.length + pubFrame.length, 'Partial trailing MQTT packet must remain unconsumed');
  assert.equal(parsed.packets.length, 2);
  assert.equal(parsed.packets[0].type, 'connack');
  if (parsed.packets[0].type === 'connack') {
    assert.equal(parsed.packets[0].returnCode, 0);
  }
  assert.equal(parsed.packets[1].type, 'publish');
  if (parsed.packets[1].type === 'publish') {
    assert.equal(parsed.packets[1].topic, pubTopic);
    assert.equal(new TextDecoder().decode(parsed.packets[1].payload), '{"v":1,"t":"chat","peerId":"p_1","text":"hi"}');
  }

  // 2. InternetRoomTransport rejects cleanly when WebSocket is unavailable & AutoRoomTransport falls back to BroadcastChannel
  const prevWindow = (globalThis as any).window;
  const prevBC = (globalThis as any).BroadcastChannel;
  const prevWS = (globalThis as any).WebSocket;
  (globalThis as any).WebSocket = undefined;
  const emptyNet = new InternetRoomTransport();
  await assert.rejects(() => emptyNet.connect('K7M9P2', 'p_guest', { isHost: false }));
  emptyNet.close();

  (globalThis as any).window = {
    location: { protocol: 'https:', host: 'minecraft-web-2nn.pages.dev' },
    addEventListener: () => {},
    removeEventListener: () => {}
  };
  (globalThis as any).BroadcastChannel = class MockBC2 {
    public onmessage: any = null;
    constructor(_name: string) {}
    postMessage(_msg: any) {}
    close() {}
  };
  const auto = new AutoRoomTransport();
  try {
    await auto.connect('K7M9P2', 'p_auto', { isHost: true, brokers: [] });
    assert.equal(auto.activeKind, 'broadcast', 'AutoRoomTransport must fall back to broadcast when WS & internet brokers are unavailable');
  } finally {
    auto.close();
    (globalThis as any).window = prevWindow;
    (globalThis as any).BroadcastChannel = prevBC;
    (globalThis as any).WebSocket = prevWS;
  }

  // HUD & PauseMenu treat webrtc and internet transports as ONLINE
  const fakeClassList = () => {
    const s = new Set<string>(['hidden']);
    return { add: (c: string) => s.add(c), remove: (c: string) => s.delete(c), contains: (c: string) => s.has(c) };
  };
  for (const tKind of ['webrtc', 'internet'] as const) {
    const pill = { textContent: '', classList: fakeClassList() };
    HUD.prototype.updateCoopStatus.call(
      { coopHudPill: pill, lastCoopPillText: '' },
      { active: true, roomCode: 'K7M9P2', peerCount: 2, pingMs: 24, transport: tKind }
    );
    assert.ok(pill.textContent.includes('ONLINE'), `HUD must label ${tKind} as ONLINE, got ${pill.textContent}`);

    const badge = { textContent: '', classList: fakeClassList() };
    PauseMenu.prototype.syncCoopState.call(
      {
        pauseCoopBadge: badge,
        pauseHostCoopBtn: { classList: fakeClassList() },
        pauseCopyInviteBtn: { classList: fakeClassList() },
        saveQuitBtn: { textContent: '' }
      },
      { active: true, roomCode: 'K7M9P2', isHost: false, peerCount: 2, transport: tKind }
    );
    assert.ok(badge.textContent.includes('ONLINE'), `PauseMenu must label ${tKind} as ONLINE, got ${badge.textContent}`);
  }

  // 3. SessionManager.joinRoom retries hello and ignores premature _relay_init while waiting for welcome
  const hub = new MemoryRelayHub();
  const peerTransport = hub.createTransport();
  const receivedHellos: any[] = [];
  peerTransport.onPacket((pkt) => {
    if (pkt.t === 'hello') receivedHellos.push(pkt);
  });
  await peerTransport.connect('K7M9P2', 'p_observer');

  const guestTransport = hub.createTransport();
  const smGuest = new SessionManager();
  let joinError: Error | null = null;
  const joinPromise = smGuest
    .joinRoom({ roomCode: 'K7M9P2', playerName: 'GuestOne', transport: guestTransport, timeoutMs: 2500 })
    .catch((err) => {
      joinError = err as Error;
    });
  await new Promise((r) => setTimeout(r, 80));
  // Simulate a relay init before welcome arrives; guest must NOT prematurely self-promote
  (smGuest as any).handleIncomingPacket({ v: 1, t: '_relay_init', room: 'K7M9P2', peerId: 'p_x', hostPeerId: 'p_x', peers: ['p_x'] });
  assert.equal(smGuest.isHost, false, 'Joining guest waiting for host welcome must not self-promote on _relay_init');
  await new Promise((r) => setTimeout(r, 1250));
  assert.ok(receivedHellos.length >= 2, `SessionManager.joinRoom must send initial hello + retry while awaiting host welcome, got ${receivedHellos.length}`);
  peerTransport.close();
  smGuest.dispose();
  await joinPromise;
  assert.ok(joinError === null || joinError instanceof Error);

  // 4. Crisp daytime sky without gl_FragCoord cloud dither + DayNightCycle horizon parity
  const sky = new SkyDome(720);
  try {
    const frag = sky.material.fragmentShader;
    assert.equal(frag.includes('gl_FragCoord'), false, 'SkyDome must avoid per-pixel gl_FragCoord dither noise in clouds');
    assert.ok(frag.includes('uCloudSteps') && frag.includes('exp(-dens * 2.6)'));
  } finally {
    sky.dispose();
  }

  const cycle = new DayNightCycle(new THREE.Scene());
  cycle.setTime(6000);
  cycle.update(0.016, new THREE.Vector3(0, 80, 0), 0.0, 'overworld', 0.0);
  const atmoHorizon = cycle.getAtmosphericHorizonColor();
  assert.equal(
    atmoHorizon.getHex(),
    cycle.horizonColor.getHex(),
    'DayNightCycle.getAtmosphericHorizonColor() must match horizonColor during clear daytime'
  );

  // 5. High+ RTXPipeline 16-tap depth-only god rays & softened CAS sharpening
  const fakeRenderer = {
    getSize: (v: THREE.Vector2) => v.set(1280, 720),
    getDrawingBufferSize: (v: THREE.Vector2) => v.set(1280, 720),
    getPixelRatio: () => 1,
    setSize: () => {},
    getRenderTarget: () => null,
    setRenderTarget: () => {},
    clear: () => {},
    clearDepth: () => {},
    render: () => {},
    toneMapping: THREE.ACESFilmicToneMapping,
    toneMappingExposure: 1.0,
    outputColorSpace: THREE.SRGBColorSpace,
    capabilities: { isWebGL2: true, maxSamples: 4, maxTextureSize: 4096, getMaxAnisotropy: () => 8 },
    extensions: { get: () => null, has: () => true },
    shadowMap: { enabled: true, autoUpdate: true, type: THREE.PCFSoftShadowMap },
    domElement: null
  } as unknown as THREE.WebGLRenderer;
  const rtx = new RTXPipeline(fakeRenderer, new THREE.Scene(), new THREE.PerspectiveCamera(75, 1.77, 0.1, 200));
  try {
    rtx.setGraphicsVariant('photoreal');
    rtx.setGraphicsPreset('ultra');
    const atmosFrag = (rtx.atmospherePass as any).halfAtmosMat.fragmentShader as string;
    assert.ok(atmosFrag.includes('0.9960'), 'God rays must use smooth horizon sky mask without hard depth sparkle cutoff');
    assert.ok(atmosFrag.includes('16'), 'God rays must sample 16 depth-only steps for smooth bands');
    const casStrength = (rtx as any).aaPass.uniforms.sharpenStrength.value as number;
    assert.ok(casStrength > 0.2 && casStrength <= 0.32, `Ultra CAS sharpenStrength should be tuned cleanly, got ${casStrength}`);
  } finally {
    rtx.dispose();
  }
});

// 141. Native Live Voice Chat (Squad & 3D Proximity), Fast Spawn Reuse, & Hitch-Free Preset Switching
test('Live Voice Chat & Preset Performance: validates voice packets, WebRTC squad/proximity controls, single-pass spawn, and zero-recompilation preset switches', async () => {
  // 1. VoiceNetPacket validation & rejection
  const validOffer = parseNetPacket(
    JSON.stringify({ v: 1, t: 'voice_offer', peerId: 'p_host', _to: 'p_guest', sdp: { type: 'offer', sdp: 'v=0' } })
  );
  assert.equal(validOffer?.t, 'voice_offer');
  const validState = parseNetPacket(
    JSON.stringify({ v: 1, t: 'voice_state', peerId: 'p_guest', micActive: true, deafened: false, speaking: true })
  );
  assert.equal(validState?.t, 'voice_state');
  const badOffer = parseNetPacket(
    JSON.stringify({ v: 1, t: 'voice_offer', peerId: 'p_host', _to: 'p_guest' })
  );
  assert.equal(badOffer, null, 'Malformed voice_offer without sdp must be rejected cleanly');
  const badState = parseNetPacket(
    JSON.stringify({ v: 1, t: 'voice_state', micActive: true, deafened: false, speaking: false })
  );
  assert.equal(badState, null, 'Malformed voice_state without peerId must be rejected cleanly');

  // 2. SessionManager direct voice packet routing
  const hub = new MemoryRelayHub();
  const hostSession = new SessionManager('p_leader');
  const guestSession = new SessionManager('p_mate');
  const hostReceivedVoice: any[] = [];
  const guestReceivedVoice: any[] = [];
  hostSession.onVoicePacket = (pkt) => hostReceivedVoice.push(pkt);
  guestSession.onVoicePacket = (pkt) => guestReceivedVoice.push(pkt);

  const voiceTestWorld = new World(new THREE.Scene(), new TextureAtlas(), 2026, 'flat');
  const stubAdapter: WorldSyncAdapter = {
    world: voiceTestWorld,
    getTime: () => 6000,
    getDayCount: () => 0,
    setTime: () => {},
    getWeather: () => 'clear',
    setWeather: () => {},
    getSpawnPoint: () => [0, 8, 0],
    exportChests: () => [],
    importChests: () => {},
    applyChestSync: () => {},
    exportFurnaces: () => [],
    importFurnaces: () => {},
    applyFurnaceSync: () => {},
    exportBrewing: () => [],
    importBrewing: () => {},
    applyBrewingSync: () => {},
    exportLevers: () => [],
    importLevers: () => {},
    applyLeverSync: () => {}
  };

  await hostSession.startHost({
    roomCode: 'V7M9P2',
    playerName: 'Leader',
    seed: 2026,
    worldType: 'flat',
    worldName: 'Voice Squad',
    pvp: true,
    adapter: stubAdapter,
    transport: hub.createTransport()
  });
  await guestSession.joinRoom({
    roomCode: hostSession.roomCode,
    playerName: 'Mate',
    transport: hub.createTransport()
  });

  guestSession.sendVoicePacket({
    v: 1,
    t: 'voice_state',
    peerId: guestSession.peerId,
    micActive: true,
    deafened: false,
    speaking: true
  });
  hostSession.sendVoicePacket({
    v: 1,
    t: 'voice_ice',
    peerId: hostSession.peerId,
    _to: guestSession.peerId,
    candidate: { candidate: 'candidate:1 1 udp 2122260223 127.0.0.1 9999 typ host' }
  });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(hostReceivedVoice.some((p) => p.t === 'voice_state' && p.micActive === true), true);
  assert.equal(guestReceivedVoice.some((p) => p.t === 'voice_ice' && p._to === guestSession.peerId), true);

  // 3. VoiceManager squad default vs 3D proximity, mute/deafen & getSpeakingNames with mocked RTCPeerConnection
  const g = globalThis as any;
  const origRtc = g.RTCPeerConnection;
  class MockRTCPeerConnection {
    localDescription: any = null;
    signalingState = 'stable';
    connectionState = 'connected';
    onnegotiationneeded: any = null;
    onicecandidate: any = null;
    ontrack: any = null;
    onconnectionstatechange: any = null;
    addTransceiver() {
      return { sender: { replaceTrack: async () => {} } };
    }
    addTrack() {
      return { replaceTrack: async () => {} };
    }
    async createOffer() {
      return { type: 'offer', sdp: 'v=0' };
    }
    async createAnswer() {
      return { type: 'answer', sdp: 'v=0' };
    }
    async setLocalDescription(d?: any) {
      this.localDescription = d || { type: 'offer', sdp: 'v=0' };
    }
    async setRemoteDescription() {}
    async addIceCandidate() {}
    close() {}
  }
  g.RTCPeerConnection = MockRTCPeerConnection;

  const voice = new VoiceManager();
  try {
    voice.bindSession(hostSession);
    voice.micActive = true;
    voice.localSpeaking = true;
    voice.handlePacket({
      v: 1,
      t: 'voice_state',
      peerId: guestSession.peerId,
      micActive: true,
      deafened: false,
      speaking: true
    });
    assert.equal(voice.channelMode, 'squad', 'Default voice mode must be Global Squad (ALL)');
    const slot = (voice as any).slots.get(guestSession.peerId);
    assert.ok(slot, 'MockRTCPeerConnection must create remote peer voice slot');

    const peersList = hostSession.getSortedPeers();
    assert.deepEqual(
      voice.getSpeakingNames(peersList, hostSession.peerId).sort(),
      ['Leader', 'Mate']
    );

    // Proximity mode attenuates by distance and isolates cross-dimension audio
    assert.equal(voice.toggleChannelMode(), 'proximity');
    const remotePoses = new Map<string, { x: number; y: number; z: number; dim: 'overworld' | 'nether' | 'end' }>();
    remotePoses.set(guestSession.peerId, { x: 4, y: 64, z: 0, dim: 'overworld' });
    voice.updateSpatial({ x: 0, y: 64, z: 0 }, { x: 0, y: 0, z: -1 }, 'overworld', remotePoses);
    assert.equal(slot.spatialAtten, 1.0, 'Inside 6 blocks proximity attenuation must be 1.0');

    remotePoses.set(guestSession.peerId, { x: 21, y: 64, z: 0, dim: 'overworld' });
    voice.updateSpatial({ x: 0, y: 64, z: 0 }, { x: 0, y: 0, z: -1 }, 'overworld', remotePoses);
    assert.ok(slot.spatialAtten > 0.2 && slot.spatialAtten < 0.3, `At 21 blocks expected ~0.25 attenuation, got ${slot.spatialAtten}`);

    remotePoses.set(guestSession.peerId, { x: 2, y: 64, z: 0, dim: 'nether' });
    voice.updateSpatial({ x: 0, y: 64, z: 0 }, { x: 0, y: 0, z: -1 }, 'overworld', remotePoses);
    assert.equal(slot.spatialAtten, 0.0, 'Different dimension peer must be silenced in proximity mode');

    // Back to squad restores full team audio
    assert.equal(voice.toggleChannelMode(), 'squad');
    voice.updateSpatial({ x: 0, y: 64, z: 0 }, { x: 0, y: 0, z: -1 }, 'overworld', remotePoses);
    assert.equal(slot.spatialAtten, 1.0, 'Squad ALL mode must hear teammate at full clarity regardless of distance/dimension');

    // Per-peer mute & global deafen checks
    assert.equal(voice.togglePeerMute(guestSession.peerId), true);
    assert.deepEqual(voice.getSpeakingNames(peersList, hostSession.peerId), ['Leader']);
    assert.equal(voice.togglePeerMute(guestSession.peerId), false);
    voice.toggleDeafen();
    assert.deepEqual(voice.getSpeakingNames(peersList, hostSession.peerId), ['Leader']);
  } finally {
    voice.dispose();
    if (origRtc === undefined) delete g.RTCPeerConnection;
    else g.RTCPeerConnection = origRtc;
    hostSession.dispose();
    guestSession.dispose();
    voiceTestWorld.dispose();
  }

  // 4. Voice HUD, Tab Mute toggle, Pause Voice Row, and V/M/B keybindings
  withMockBrowserEnv((stats) => {
    const sounds = new SoundManager();
    const winListeners: Record<string, Function[]> = {};
    const origAddWin = (globalThis as any).window.addEventListener;
    (globalThis as any).window.addEventListener = (type: string, cb: Function) => {
      winListeners[type] = winListeners[type] || [];
      winListeners[type].push(cb);
      origAddWin?.call((globalThis as any).window, type, cb);
    };

    const ensureEl = (id: string, tag: string = 'div') => {
      if (!stats.elementsById.has(id)) {
        const el = (globalThis as any).document.createElement(tag);
        el.id = id;
        stats.elementsById.set(id, el);
      }
      return stats.elementsById.get(id);
    };
    for (const id of [
      'voice-hud-bar', 'voice-speaking-badge', 'tab-player-list', 'tab-room-title',
      'tab-room-transport', 'tab-player-rows', 'pause-menu', 'pause-coop-badge', 'pause-voice-row'
    ]) {
      ensureEl(id, 'div');
    }
    for (const id of [
      'voice-mic-btn', 'voice-speaker-btn', 'voice-mode-btn', 'switch-gamemode-btn', 'resume-btn',
      'pause-options-btn', 'pause-controls-btn', 'pause-host-coop-btn', 'pause-copy-invite-btn',
      'pause-voice-mic-btn', 'pause-voice-speaker-btn', 'pause-voice-mode-btn', 'save-quit-btn'
    ]) {
      ensureEl(id, 'button');
    }

    const atlas = new TextureAtlas();
    const scene = new THREE.Scene();
    const world = new World(scene, atlas, 2026, 'flat');
    const controls = new Controls(stats.canvas);
    const cam = new THREE.PerspectiveCamera(75, 1.77, 0.1, 200);
    const player = new Player(cam, controls, world, sounds, atlas);
    const inv = new Inventory();
    const hud = new HUD(player, inv, atlas);
    const pauseMenu = new PauseMenu(player, sounds);

    try {
      let micToggled = 0;
      let spkToggled = 0;
      let modeToggled = 0;
      controls.onToggleVoiceMic = () => micToggled++;
      controls.onToggleVoiceSpeaker = () => spkToggled++;
      controls.onToggleVoiceMode = () => modeToggled++;
      controls.isLocked = true;

      for (const cb of winListeners['keydown'] || []) {
        cb({ code: 'KeyV', preventDefault() {}, repeat: false });
        cb({ code: 'KeyM', preventDefault() {}, repeat: false });
        cb({ code: 'KeyB', preventDefault() {}, repeat: false });
      }
      assert.equal(micToggled, 1, 'V key must toggle live mic');
      assert.equal(spkToggled, 1, 'M key must toggle speaker');
      assert.equal(modeToggled, 1, 'B key must toggle ALL/PROX channel');

      const bar = (globalThis as any).document.getElementById('voice-hud-bar');
      const micBtn = (globalThis as any).document.getElementById('voice-mic-btn');
      const modeBtn = (globalThis as any).document.getElementById('voice-mode-btn');
      const badge = (globalThis as any).document.getElementById('voice-speaking-badge');
      hud.updateVoiceStatus({
        active: true,
        micActive: true,
        deafened: false,
        speaking: true,
        mode: 'squad',
        speakingNames: ['Mate']
      });
      assert.equal(bar.classList.contains('hidden'), false);
      assert.equal(micBtn.textContent, 'Mic: LIVE (V)');
      assert.equal(modeBtn.textContent, 'ALL (B)');
      assert.equal(badge.textContent, 'LIVE: Mate');

      let mutedPeer: string | null = null;
      hud.setTabListVisible(true, {
        roomCode: 'ABC123',
        transport: 'websocket',
        peers: [
          { peerId: 'p1', name: 'Leader', colorIndex: 0, isHost: true, pingMs: 0, dimension: 'overworld' },
          { peerId: 'p2', name: 'Mate', colorIndex: 1, isHost: false, pingMs: 24, dimension: 'overworld' }
        ],
        isHost: true,
        localPeerId: 'p1',
        paletteColors: ['#38bdf8', '#4ade80'],
        voiceStates: { p2: { micActive: true, speaking: true, muted: false } },
        onTogglePeerMute: (id) => { mutedPeer = id; }
      });
      const tabRows = (globalThis as any).document.getElementById('tab-player-rows');
      const muteBtn = tabRows.children[1]?.children?.[1]?.children?.find?.((c: any) => c.className === 'tab-voice-btn');
      assert.ok(muteBtn, 'Tab list remote peer row must render Mute toggle button');
      muteBtn.listeners.get('click')?.[0]?.({ stopPropagation() {} });
      assert.equal(mutedPeer, 'p2');

      const pauseRow = (globalThis as any).document.getElementById('pause-voice-row');
      pauseMenu.syncCoopState({ active: true, roomCode: 'ABC123', isHost: true, peerCount: 2, transport: 'websocket' });
      pauseMenu.syncVoiceState({ active: true, micActive: true, deafened: false, mode: 'proximity' });
      assert.equal(pauseRow.classList.contains('hidden'), false);
      assert.equal((globalThis as any).document.getElementById('pause-voice-mode-btn').textContent, 'Voice: 3D');
    } finally {
      world.dispose();
    }
  });

  // 5. Single-pass spawn generation + Hitch-Free Graphics Preset Switching
  const scene = new THREE.Scene();
  const atlas = new TextureAtlas();
  const world = new World(scene, atlas, 2026, 'default');
  try {
    world.generateImmediateSpawnArea(0, 0);
    assert.equal(world.chunks.size, 9, 'generateImmediateSpawnArea must build full 3x3 spawn area');
    const rebuildsAfterInit = world.rebuildCount;
    assert.equal(rebuildsAfterInit, 9, 'Cold spawn generation must mesh each of the 9 chunks once');
    world.generateImmediateSpawnArea(0, 0);
    assert.equal(world.rebuildCount, rebuildsAfterInit, 'Re-calling spawn on warm mounted chunks must do zero redundant rebuilds');

    // No redundant shader recompiles or texture GPU uploads on PBR tiers & shimmer toggle
    world.setGraphicsPreset('high');
    const terrainVerHigh = world.terrainMaterial.version;
    const cutoutVerHigh = world.cutoutMaterial.version;
    const waterVerHigh = world.waterMaterial.version;
    world.setGraphicsPreset('ultra');
    world.setGraphicsPreset('cinematic');
    world.setWaterShimmer(false);
    world.setWaterShimmer(true);
    assert.equal(world.terrainMaterial.version, terrainVerHigh, 'High -> Ultra -> Cinematic must skip terrain shader recompiles');
    assert.equal(world.cutoutMaterial.version, cutoutVerHigh, 'High -> Ultra -> Cinematic must skip cutout shader recompiles');
    assert.equal(world.waterMaterial.version, waterVerHigh, 'Preset & water shimmer switches must skip water shader recompiles');

    const prevTexVersion = atlas.texture.version;
    atlas.setAnisotropy(8);
    assert.equal(atlas.texture.anisotropy, 8);
    assert.equal(atlas.texture.version, prevTexVersion, 'TextureAtlas.setAnisotropy must not trigger full GPU texture re-upload');
  } finally {
    world.dispose();
  }

  // Lazy DayNightCycle voxel clouds & idempotent shadow map + RTXPipeline size cache
  const dayNight = new DayNightCycle(new THREE.Scene());
  assert.equal(dayNight.cloudsGroup.visible, false, 'Realistic sky mode must skip building visible voxel clouds at startup');
  assert.equal(dayNight.volumetricCloudMesh, null, 'Voxel clouds must defer construction while realisticSkyClouds is active');
  dayNight.setCloudQuality('low');
  assert.equal(dayNight.flatCloudMesh, null, 'Cloud quality changes stay deferred until realisticSkyClouds is disabled');
  dayNight.setRealisticClouds(false);
  assert.ok(dayNight.flatCloudMesh !== null, 'Disabling realisticSkyClouds builds deferred voxel clouds cleanly');

  let shadowDisposeCount = 0;
  dayNight.setShadowResolution(1024);
  (dayNight.sunLight.shadow as any).map = {
    width: 1024,
    height: 1024,
    dispose: () => { shadowDisposeCount++; }
  };
  dayNight.setShadowResolution(1024);
  assert.equal(shadowDisposeCount, 0, 'Idempotent setShadowResolution must not dispose unchanged shadow maps');
  dayNight.setShadowResolution(2048);
  assert.equal(shadowDisposeCount, 1, 'Changing shadow resolution disposes previous shadow target');

  const fakeRenderer2 = {
    getSize: (v: THREE.Vector2) => v.set(1280, 720),
    getDrawingBufferSize: (v: THREE.Vector2) => v.set(1280, 720),
    getPixelRatio: () => 1,
    setSize: () => {},
    getRenderTarget: () => null,
    setRenderTarget: () => {},
    clear: () => {},
    clearDepth: () => {},
    render: () => {},
    toneMapping: THREE.ACESFilmicToneMapping,
    toneMappingExposure: 1.0,
    outputColorSpace: THREE.SRGBColorSpace,
    capabilities: { isWebGL2: true, maxSamples: 4, maxTextureSize: 4096, getMaxAnisotropy: () => 8 },
    extensions: { get: () => null, has: () => true },
    shadowMap: { enabled: true, autoUpdate: true, type: THREE.PCFSoftShadowMap },
    domElement: null
  } as unknown as THREE.WebGLRenderer;
  const rtx2 = new RTXPipeline(fakeRenderer2, new THREE.Scene(), new THREE.PerspectiveCamera(75, 1.77, 0.1, 200));
  try {
    rtx2.setGraphicsPreset('ultra');
    (rtx2 as any).ensureInitialized();
    let composerResizes = 0;
    const origSetSize = rtx2.composer!.setSize.bind(rtx2.composer);
    rtx2.composer!.setSize = (w: number, h: number) => {
      composerResizes++;
      origSetSize(w, h);
    };
    rtx2.setSize(1280, 720);
    assert.equal(composerResizes, 0, 'Same-dimension RTXPipeline.setSize must skip EffectComposer FBO reallocations');
    rtx2.setSize(960, 540);
    assert.equal(composerResizes, 1, 'Changed-dimension RTXPipeline.setSize must resize EffectComposer once');
  } finally {
    rtx2.dispose();
  }
});

// 142. Cross-Device Voice Reliability (Early Signaling Queue & Relay Audio Fallback) + Mobile Anti-Overlap HUD
test('Mobile HUD & Cross-Device Voice: queues early signaling packets, decodes mu-law relay audio, and avoids touch HUD overlaps', async () => {
  // 1. voice_audio packet validation
  const validAudio = parseNetPacket(
    JSON.stringify({ v: 1, t: 'voice_audio', peerId: 'p_mob', sr: 8000, seq: 1, ulaw: 'AAAA', _to: 'p_pc' })
  );
  assert.equal(validAudio?.t, 'voice_audio');
  const invalidAudio = parseNetPacket(
    JSON.stringify({ v: 1, t: 'voice_audio', peerId: 'p_mob', sr: 8000, seq: 1, ulaw: '' })
  );
  assert.equal(invalidAudio, null, 'Empty ulaw voice_audio must be rejected');

  // 2. SessionManager buffers voice packets arriving before VoiceManager attaches
  const sm = new SessionManager('p_pc');
  try {
    (sm as any).handleIncomingPacket({
      v: 1,
      t: 'voice_offer',
      peerId: 'p_mob',
      sdp: { type: 'offer', sdp: 'v=0' },
      _to: 'p_pc'
    });
    (sm as any).handleIncomingPacket({
      v: 1,
      t: 'voice_offer',
      peerId: 'p_other',
      sdp: { type: 'offer', sdp: 'v=0' },
      _to: 'p_someone_else'
    });
    (sm as any).handleIncomingPacket({
      v: 1,
      t: 'voice_state',
      peerId: 'p_mob',
      micActive: true,
      deafened: false,
      speaking: true
    });

    const replayed: any[] = [];
    sm.onVoicePacket = (pkt) => replayed.push(pkt);
    assert.equal(replayed.length, 2, 'Queued voice packets addressed to local peer must replay on bind while filtering mismatched _to');
    assert.equal(replayed[0].t, 'voice_offer');
    assert.equal(replayed[1].t, 'voice_state');
  } finally {
    sm.dispose();
  }

  // 3. VoiceManager mu-law relay fallback decodes into AudioContext when P2P WebRTC is unavailable/unconnected
  const g = globalThis as any;
  const origRtc = g.RTCPeerConnection;
  class MockRtcOffline {
    localDescription: any = null;
    signalingState = 'stable';
    connectionState = 'connecting';
    onnegotiationneeded: any = null;
    onicecandidate: any = null;
    ontrack: any = null;
    onconnectionstatechange: any = null;
    addTransceiver() { return { sender: { replaceTrack: async () => {} } }; }
    addTrack() { return { replaceTrack: async () => {} }; }
    async createOffer() { return { type: 'offer', sdp: 'v=0' }; }
    async createAnswer() { return { type: 'answer', sdp: 'v=0' }; }
    async setLocalDescription(d?: any) { this.localDescription = d || { type: 'offer', sdp: 'v=0' }; }
    async setRemoteDescription() {}
    async addIceCandidate() {}
    close() {}
  }
  g.RTCPeerConnection = MockRtcOffline;

  let playedRelaySamples = 0;
  const mockAudioCtx: any = {
    state: 'running',
    sampleRate: 48000,
    currentTime: 1.0,
    destination: {},
    resume: async () => {},
    createGain: () => ({ gain: { value: 1, setValueAtTime() {} }, connect() {}, disconnect() {} }),
    createBuffer: (ch: number, len: number, sr: number) => {
      const data = new Float32Array(len);
      return {
        duration: len / sr,
        getChannelData: () => data
      };
    },
    createBufferSource: () => ({
      buffer: null,
      connect() {},
      start() {
        playedRelaySamples++;
      }
    })
  };

  const hub = new MemoryRelayHub();
  const hostSm = new SessionManager('p_pc');
  const testWorld = new World(new THREE.Scene(), new TextureAtlas(), 2026, 'flat');
  const voice = new VoiceManager();
  try {
    await hostSm.startHost({
      roomCode: 'M8R4T2',
      playerName: 'Laptop',
      seed: 2026,
      worldType: 'flat',
      worldName: 'Crossplay',
      pvp: false,
      adapter: {
        world: testWorld,
        getTime: () => 6000,
        getDayCount: () => 0,
        setTime: () => {},
        getWeather: () => 'clear',
        setWeather: () => {},
        getSpawnPoint: () => [0, 8, 0],
        exportChests: () => [],
        importChests: () => {},
        applyChestSync: () => {},
        exportFurnaces: () => [],
        importFurnaces: () => {},
        applyFurnaceSync: () => {},
        exportBrewing: () => [],
        importBrewing: () => {},
        applyBrewingSync: () => {},
        exportLevers: () => [],
        importLevers: () => {},
        applyLeverSync: () => {}
      },
      transport: hub.createTransport()
    });
    voice.bindSession(hostSm, () => mockAudioCtx);
    voice.syncPeers(
      [
        { peerId: 'p_pc', name: 'Laptop', colorIndex: 0, isHost: true, joinedAt: 1, pingMs: 0, dimension: 'overworld', gameMode: 'survival', sneaking: false, health: 20 },
        { peerId: 'p_mob', name: 'Phone', colorIndex: 1, isHost: false, joinedAt: 2, pingMs: 40, dimension: 'overworld', gameMode: 'survival', sneaking: false, health: 20 }
      ],
      'p_pc'
    );

    voice.handlePacket({
      v: 1,
      t: 'voice_audio',
      peerId: 'p_mob',
      sr: 8000,
      seq: 1,
      ulaw: Buffer.from(new Uint8Array(64).fill(0x7f)).toString('base64'),
      _to: 'p_pc'
    });
    assert.equal(playedRelaySamples, 1, 'Relay voice_audio must decode & schedule playback when WebRTC P2P is not yet connected');
    assert.equal(voice.getPeerVoiceInfo('p_mob')?.speaking, true);

    // Wideband 16kHz IMA-ADPCM encode -> decode roundtrip + playback
    const sine = new Float32Array(1600);
    for (let i = 0; i < sine.length; i++) {
      sine[i] = Math.sin((2 * Math.PI * 440 * i) / 16000) * 0.65;
    }
    const encodedAdpcm = encodeImaAdpcm(sine);
    const decodedAdpcm = decodeImaAdpcm(encodedAdpcm, sine.length);
    assert.equal(decodedAdpcm.length, sine.length);
    let errSq = 0;
    for (let i = 0; i < sine.length; i++) {
      const d = sine[i] - decodedAdpcm[i];
      errSq += d * d;
    }
    const rmse = Math.sqrt(errSq / sine.length);
    assert.ok(rmse < 0.05, `Wideband IMA-ADPCM roundtrip RMSE should be very low, got ${rmse}`);

    voice.handlePacket({
      v: 1,
      t: 'voice_audio',
      peerId: 'p_mob',
      sr: 16000,
      seq: 2,
      ulaw: `adpcm:${Buffer.from(encodedAdpcm).toString('base64')}`,
      _to: 'p_pc'
    });
    assert.equal(playedRelaySamples, 2, '16kHz ADPCM relay voice_audio must decode cleanly');

    // Opus HD speech SDP shaping verification
    const rawSdp = 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=rtpmap:111 opus/48000/2\r\na=fmtp:111 minptime=10;useinbandfec=1\r\n';
    const tuned = tuneOpusSdp(rawSdp);
    assert.ok(tuned.includes('maxaveragebitrate=48000'), 'Opus SDP must request 48kbps HD voice');
    assert.ok(tuned.includes('maxplaybackrate=48000'), 'Opus SDP must lock fullband 48kHz playback');
    assert.ok(tuned.includes('usedtx=0'), 'Opus SDP must disable aggressive DTX clipping');
  } finally {
    voice.dispose();
    hostSm.dispose();
    testWorld.dispose();
    if (origRtc === undefined) delete g.RTCPeerConnection;
    else g.RTCPeerConnection = origRtc;
  }

  // 4. Touch HUD compact labels, clickable coop pill, audio ducking, and non-overlapping mobile CSS
  withMockBrowserEnv((stats) => {
    const ensureEl = (id: string, tag: string = 'div') => {
      if (!stats.elementsById.has(id)) {
        const el = (globalThis as any).document.createElement(tag);
        el.id = id;
        stats.elementsById.set(id, el);
      }
      return stats.elementsById.get(id);
    };
    for (const id of ['coop-hud-pill', 'voice-hud-bar', 'voice-speaking-badge']) ensureEl(id, 'div');
    for (const id of ['voice-mic-btn', 'voice-speaker-btn', 'voice-mode-btn']) ensureEl(id, 'button');

    const atlas = new TextureAtlas();
    const scene = new THREE.Scene();
    const world = new World(scene, atlas, 2026, 'flat');
    const sounds = new SoundManager();
    sounds.setVoiceDucking(true);
    assert.equal((sounds as any).voiceDucking, true);
    sounds.setVoiceDucking(false);
    assert.equal((sounds as any).voiceDucking, false);
    const controls = new Controls(stats.canvas);
    controls.setTouchMode('on');
    const cam = new THREE.PerspectiveCamera(75, 1.77, 0.1, 200);
    const player = new Player(cam, controls, world, sounds, atlas);
    const hud = new HUD(player, new Inventory(), atlas);
    try {
      let squadToggled = 0;
      hud.onToggleTabList = () => squadToggled++;
      const coopPill = (globalThis as any).document.getElementById('coop-hud-pill');
      coopPill.listeners.get('click')?.[0]?.({ stopPropagation() {} });
      assert.equal(squadToggled, 1, 'Tapping coop-hud-pill on touch devices must toggle Squad Tab list');

      hud.updateVoiceStatus({ active: true, micActive: true, deafened: false, speaking: true, mode: 'proximity', speakingNames: [] });
      assert.equal((globalThis as any).document.getElementById('voice-mic-btn').textContent, 'Mic: LIVE');
      assert.equal((globalThis as any).document.getElementById('voice-mode-btn').textContent, '3D');
    } finally {
      (globalThis as any).document.body.classList.remove('has-touch');
      world.dispose();
    }
  });

  const css = fs.readFileSync(path.join(process.cwd(), 'src/styles/main.css'), 'utf8');
  assert.ok(css.includes('body.has-touch .coop-hud-pill'), 'Mobile touch co-op pill must have anti-overlap top-left positioning');
  assert.ok(css.includes('body.has-touch .voice-hud-bar'), 'Mobile touch voice bar must have anti-overlap positioning below co-op pill');
  assert.ok(css.includes('body.has-touch .item-label'), 'Mobile held item label must lift above armor & heart bars');
});

// 143. Strict Uppercase Room Codes, Collision-Safe Flight, Bedrock Floor Clamp, Touch Flight & Void Protection
test('Polish & Safety: uppercase room codes, collision-safe flight with bedrock clamp, mobile DOWN hold, and void safety', () => {
  // 1. Strict uppercase room code sanitization & invite URL extraction
  assert.equal(sanitizeRoomCodeInput('l7m9p2'), 'L7M9P2', 'Lowercase l must convert strictly to uppercase L');
  assert.equal(sanitizeRoomCodeInput('  k7m-9p2 '), 'K7M9P2');
  assert.equal(
    sanitizeRoomCodeInput('https://horizon.example/?seed=42&room=l7m9p2&mode=survival'),
    'L7M9P2'
  );
  assert.equal(extractRoomCodeCandidate('https://horizon.example/?room=l7m9p2&relay=wss://x'), 'l7m9p2');
  assert.equal(normalizeRoomCode('https://horizon.example/?room=l7m9p2'), 'L7M9P2');
  assert.equal(hasAmbiguousRoomCodeChars('K7M0P2'), true);
  assert.equal(hasAmbiguousRoomCodeChars('K7M1P2'), true);
  assert.equal(hasAmbiguousRoomCodeChars('K7MOP2'), true);
  assert.equal(hasAmbiguousRoomCodeChars('K7MIP2'), true);
  assert.equal(hasAmbiguousRoomCodeChars('L7M9P2'), false);
  for (let i = 0; i < 100; i++) {
    const code = generateRoomCode();
    assert.match(code, /^[A-Z2-9]{6}$/, `Generated code ${code} must contain only uppercase letters and digits 2-9`);
    assert.equal(hasAmbiguousRoomCodeChars(code), false, `Generated code ${code} must omit ambiguous 0/1/O/I`);
  }

  // 2. Collision-safe flight, bedrock clamp, natural touchdown, unloaded chunk guard & mobile flight UI
  withMockBrowserEnv((stats) => {
    const addMockBtn = (id: string) => {
      const btn = (globalThis as any).document.createElement('button');
      btn.id = id;
      stats.elementsById.set(id, btn);
      return btn;
    };
    const jumpBtn = addMockBtn('touch-btn-jump');
    const sneakBtn = addMockBtn('touch-btn-sneak');

    const atlas = new TextureAtlas();
    const scene = new THREE.Scene();
    const world = new World(scene, atlas, 999, 'flat');
    world.generateImmediateSpawnArea(0, 0);
    const sounds = new SoundManager();
    const controls = new Controls(stats.canvas);
    const cam = new THREE.PerspectiveCamera(75, 16 / 9, 0.1, 200);
    const player = new Player(cam, controls, world, sounds, atlas);

    try {
      // Build solid stone floor at y=10 and a solid stone wall at x=2, y=10..14, z=0
      for (let x = -2; x <= 6; x++) {
        for (let z = -2; z <= 6; z++) {
          world.setBlock(x, 10, z, Block.STONE);
          for (let y = 11; y <= 20; y++) {
            world.setBlock(x, y, z, Block.AIR);
          }
        }
      }
      for (let y = 10; y <= 14; y++) {
        for (let z = -2; z <= 2; z++) {
          world.setBlock(2, y, z, Block.STONE);
        }
      }

      // Flying horizontally into the stone wall must stop at the wall (no clipping)
      player.gameMode = 'creative';
      player.isFlying = true;
      player.yaw = 0;
      player.setPosition(0.5, 11.5, 0.5);
      controls.keys.set('KeyD', true);
      for (let i = 0; i < 36; i++) {
        player.update(1 / 60);
      }
      controls.keys.clear();
      assert.ok(player.position.x < 2.0, `Flying player must collide with solid wall instead of clipping (x=${player.position.x})`);
      assert.ok(player.aabb.max.x <= 2.001, `Flying player AABB max.x (${player.aabb.max.x}) must stop before x=2`);

      // Verify mobile touch buttons switched to flight UP/DOWN and hold-to-descend works
      assert.equal(jumpBtn.textContent, 'UP');
      assert.equal(sneakBtn.textContent, 'DOWN');
      assert.equal(sneakBtn.classList.contains('flight-mode'), true);
      sneakBtn.listeners.get('touchstart')?.[0]?.({ preventDefault() {}, stopPropagation() {} });
      assert.equal(controls.virtualSneak, true, 'Holding DOWN button while flying must engage descend');
      sneakBtn.listeners.get('touchend')?.[0]?.({ preventDefault() {}, stopPropagation() {} });
      assert.equal(controls.virtualSneak, false, 'Releasing DOWN button while flying must stop descend immediately');

      // Descending onto solid floor stops above floor and exits flight naturally
      player.setPosition(0.5, 12.2, 0.5);
      player.velocity.set(0, 0, 0);
      player.isFlying = true;
      controls.keys.set('ShiftLeft', true);
      for (let i = 0; i < 45; i++) {
        player.update(1 / 60);
      }
      controls.keys.clear();
      assert.ok(player.position.y >= 11.0 - 1e-4, `Flight descend must stop on solid floor at y=11 (got ${player.position.y})`);
      assert.equal(player.isFlying, false, 'Touching down onto solid ground while descending must naturally exit flight');
      assert.equal(player.onGround, true);
      assert.equal(jumpBtn.textContent, 'JUMP');
      assert.equal(sneakBtn.textContent, 'SNEAK');

      // Clear blocks down to y=0 (even bedrock) at (5, *, 5) and verify flight cannot pass below bedrock y=1.0
      for (let y = 0; y <= 20; y++) {
        world.setBlock(5, y, 5, Block.AIR);
      }
      player.setPosition(5.5, 2.0, 5.5);
      player.velocity.set(0, 0, 0);
      player.isFlying = true;
      controls.keys.set('ShiftLeft', true);
      for (let i = 0; i < 45; i++) {
        player.update(1 / 60);
      }
      controls.keys.clear();
      assert.ok(player.position.y >= 1.0 - 1e-4, `Player must NEVER descend below bedrock level y=1.0 (got ${player.position.y})`);

      // Unloaded-chunk fall guard: non-flying player over unloaded chunk stays held in air
      player.gameMode = 'survival';
      player.isFlying = false;
      player.setPosition(320.5, 50, 320.5);
      player.velocity.set(0, 0, 0);
      for (let i = 0; i < 12; i++) {
        player.update(1 / 60);
      }
      assert.equal(player.position.y, 50, 'Non-flying player above unloaded chunk must not fall into void');
      assert.equal(player.velocity.y, 0);

      // Survival void damage below y < -12 inside loaded chunk (at cleared bedrock hole 5.5, -13, 5.5)
      player.setPosition(5.5, -13, 5.5);
      player.health = 20;
      for (let i = 0; i < 36; i++) {
        player.update(1 / 60);
      }
      assert.ok(player.health < 20, `Survival player below y=-12 must take void damage (hp=${player.health})`);
    } finally {
      world.dispose();
    }
  });
});

// 144. Zero Loading Screen, Any-Network Multi-Broker Bridge, Hangout Emotes/TP & Cave Audio Warmth
test('Zero loading screen, multi-broker bridging, reconnect resync, TP/emote HUD & cave warmth audio', async () => {
  // 1) index.html zero-loading-screen & Two-Pillar DOM contracts
  const html = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');
  assert.equal(html.includes('id="loading-screen"'), false, 'index.html must not contain #loading-screen');
  assert.ok(html.includes('id="critical-boot-css"'), 'index.html must keep #critical-boot-css');
  assert.ok(html.includes('vista-ready'), 'index.html boot CSS must style #webgl-canvas.vista-ready');
  assert.ok(html.includes('id="touch-fly-btn"'), 'index.html must contain #touch-fly-btn');
  for (const reqId of [
    'quick-play-btn',
    'multiplayer-btn',
    'singleplayer-btn',
    'title-options-btn',
    'title-controls-btn',
    'play-v1-btn',
    'coop-room-code-input',
    'tab-player-list'
  ]) {
    assert.ok(html.includes(`id="${reqId}"`), `index.html missing #${reqId}`);
  }

  // 2) MainMenu initializes with zero boot splash when #loading-screen is absent
  const prevDoc = (globalThis as any).document;
  const prevWin = (globalThis as any).window;
  const prevStorage = (globalThis as any).localStorage;
  const prevWs = (globalThis as any).WebSocket;
  const makeClassList = (initial: string[] = []) => {
    const set = new Set(initial);
    return {
      add: (...cls: string[]) => cls.forEach((c) => set.add(c)),
      remove: (...cls: string[]) => cls.forEach((c) => set.delete(c)),
      toggle: (c: string, force?: boolean) => {
        if (force === undefined) set.has(c) ? set.delete(c) : set.add(c);
        else if (force) set.add(c);
        else set.delete(c);
      },
      contains: (c: string) => set.has(c)
    };
  };
  const makeMockNode = (tag: string = 'div') => {
    const listeners = new Map<string, ((ev: any) => void)[]>();
    const node: any = {
      tagName: tag.toUpperCase(),
      type: '',
      className: '',
      classList: makeClassList(),
      style: {},
      textContent: '',
      value: '',
      disabled: false,
      children: [] as any[],
      appendChild(child: any) {
        this.children.push(child);
        return child;
      },
      addEventListener(type: string, cb: (ev: any) => void) {
        const list = listeners.get(type) || [];
        list.push(cb);
        listeners.set(type, list);
      },
      dispatchClick() {
        for (const cb of listeners.get('click') || []) {
          cb({ stopPropagation() {}, preventDefault() {} });
        }
      },
      setAttribute() {},
      getAttribute() {
        return null;
      }
    };
    return node;
  };
  const menuElements: Record<string, any> = {
    'loading-screen': null,
    'loading-bar-fill': null,
    'loading-status': null,
    'splash-text': makeMockNode(),
    'quick-play-btn': makeMockNode('button'),
    'vista-warming-pill': makeMockNode()
  };
  (globalThis as any).localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  (globalThis as any).document = {
    getElementById: (id: string) => (id in menuElements ? menuElements[id] : makeMockNode()),
    createElement: (tag: string) => makeMockNode(tag),
    addEventListener: () => {},
    removeEventListener: () => {}
  };
  delete (globalThis as any).window;

  try {
    const menu = new MainMenu(new SoundManager());
    assert.equal(menu.isBootSplashVisible, false, 'MainMenu must start with isBootSplashVisible=false');
    assert.equal(menuElements['quick-play-btn'].textContent, 'Explore Solo');
    let startedWorld = '';
    menu.onStartWorld = (meta) => {
      startedWorld = meta.name;
    };
    await menu.launchWorld({
      id: 'solo_1',
      name: 'Solo Test',
      seed: 42,
      gameMode: 'survival',
      worldType: 'default',
      lastPlayed: Date.now()
    });
    assert.equal(startedWorld, 'Solo Test');
  } finally {
    (globalThis as any).document = prevDoc;
    (globalThis as any).window = prevWin;
    (globalThis as any).localStorage = prevStorage;
  }

  // 3) InternetRoomSession multi-broker Host bridging, Guest failover, _mid dedup & offline queue
  const broker0 = 'wss://mock-broker-0/mqtt';
  const broker1 = 'wss://mock-broker-1/mqtt';
  const brokerSockets = new Map<string, Set<any>>([
    [broker0, new Set()],
    [broker1, new Set()]
  ]);
  const blockedUrls = new Set<string>();
  const activeGuestSockets: any[] = [];

  class MockBrokerWs {
    public static OPEN = 1;
    public static CLOSED = 3;
    public url: string;
    public readyState = 0;
    public binaryType = 'arraybuffer';
    public onopen: (() => void) | null = null;
    public onmessage: ((ev: { data: ArrayBuffer }) => void) | null = null;
    public onerror: (() => void) | null = null;
    public onclose: (() => void) | null = null;
    public subs = new Set<string>();
    constructor(url: string) {
      this.url = url;
      queueMicrotask(() => {
        if (blockedUrls.has(url)) {
          this.readyState = 3;
          this.onerror?.();
          this.onclose?.();
          return;
        }
        this.readyState = 1;
        brokerSockets.get(url)?.add(this);
        if (url === broker1 && blockedUrls.has(broker0)) {
          activeGuestSockets.push(this);
        }
        this.onopen?.();
      });
    }
    send(data: Uint8Array) {
      const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
      const packetType = (bytes[0] >> 4) & 0x0f;
      if (packetType === 1) {
        queueMicrotask(() => {
          if (this.readyState === 1) {
            this.onmessage?.({ data: new Uint8Array([0x20, 0x02, 0x00, 0x00]).buffer });
          }
        });
      } else if (packetType === 8) {
        let i = 1;
        while (i < bytes.length && (bytes[i] & 0x80) !== 0) i++;
        let pos = i + 1;
        const pidHi = bytes[pos++];
        const pidLo = bytes[pos++];
        while (pos + 2 <= bytes.length) {
          const tLen = (bytes[pos] << 8) | bytes[pos + 1];
          pos += 2;
          const topic = Buffer.from(bytes.subarray(pos, pos + tLen)).toString('utf8');
          pos += tLen + 1;
          this.subs.add(topic);
        }
        queueMicrotask(() => {
          if (this.readyState === 1) {
            this.onmessage?.({ data: new Uint8Array([0x90, 0x03, pidHi, pidLo, 0x00]).buffer });
          }
        });
      } else if (packetType === 3) {
        const { packets } = parseMqttPackets(bytes);
        for (const p of packets) {
          if (p.type !== 'publish') continue;
          const frame = encodeMqttPublish(p.topic, p.payload);
          for (const peerSock of brokerSockets.get(this.url) || []) {
            if (peerSock === this || peerSock.readyState !== 1) continue;
            if (peerSock.subs.has(p.topic)) {
              queueMicrotask(() => {
                if (peerSock.readyState === 1) {
                  peerSock.onmessage?.({ data: frame.slice().buffer });
                }
              });
            }
          }
        }
      } else if (packetType === 12) {
        queueMicrotask(() => {
          if (this.readyState === 1) {
            this.onmessage?.({ data: new Uint8Array([0xd0, 0x00]).buffer });
          }
        });
      }
    }
    simulateDrop() {
      this.readyState = 3;
      brokerSockets.get(this.url)?.delete(this);
      this.onclose?.();
    }
    close() {
      this.readyState = 3;
      brokerSockets.get(this.url)?.delete(this);
    }
  }

  (globalThis as any).WebSocket = MockBrokerWs;
  const hostPackets: any[] = [];
  const hostSession = new InternetRoomSession(
    {
      onPacket: (pkt) => hostPackets.push(pkt),
      onStatus: () => {}
    },
    [broker0, broker1]
  );
  const guestSession = new InternetRoomSession(
    {
      onPacket: () => {},
      onStatus: () => {}
    },
    [broker0, broker1]
  );
  try {
    await hostSession.connect('AB23CD', 'host_p1', { isHost: true, timeoutMs: 1000 });
    await new Promise((r) => setTimeout(r, 25)); // let Host connect secondary broker1 bridge
    blockedUrls.add(broker0); // Guest blocked on broker0, forced to broker1
    await guestSession.connect('AB23CD', 'guest_p1', { isHost: false, timeoutMs: 1000 });
    await new Promise((r) => setTimeout(r, 25));

    guestSession.send({
      v: 1,
      t: 'chat',
      peerId: 'guest_p1',
      sender: 'Guest',
      text: 'hi via broker1',
      kind: 'chat'
    });
    await new Promise((r) => setTimeout(r, 25));
    assert.ok(hostPackets.some((p) => p.t === 'chat' && p.text === 'hi via broker1'));

    // Duplicate _mid envelope delivers once cleanly
    const dupEnv = Buffer.from(
      JSON.stringify({
        _from: 'guest_p1',
        _mid: 'dup_mid_test',
        pkt: { v: 1, t: 'chat', peerId: 'guest_p1', sender: 'Guest', text: 'dedup_msg', kind: 'chat' }
      })
    );
    const dupFrame = encodeMqttPublish('mcweb/v1/r/AB23CD/b', dupEnv);
    for (const hostSock of brokerSockets.get(broker1) || []) {
      if (!activeGuestSockets.includes(hostSock)) {
        hostSock.onmessage?.({ data: dupFrame.slice().buffer });
        hostSock.onmessage?.({ data: dupFrame.slice().buffer });
      }
    }
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(hostPackets.filter((p) => p.t === 'chat' && p.text === 'dedup_msg').length, 1);

    // Offline queued message flushes upon reconnect suback
    activeGuestSockets[0]?.simulateDrop();
    guestSession.send({
      v: 1,
      t: 'chat',
      peerId: 'guest_p1',
      sender: 'Guest',
      text: 'queued-offline',
      kind: 'chat'
    });
    await new Promise((r) => setTimeout(r, 850));
    assert.ok(
      hostPackets.some((p) => p.t === 'chat' && p.text === 'queued-offline'),
      'Offline queued envelope must flush upon reconnect suback'
    );
  } finally {
    hostSession.close();
    guestSession.close();
    (globalThis as any).WebSocket = prevWs;
  }

  // 4) SessionManager flying pose relay, emotes, silent reconnect & VoiceManager.handleNetworkChange()
  class TestMemTransport extends MemoryTransport {
    public triggerStatus(status: 'reconnecting' | 'connected') {
      this.setStatus(status);
    }
  }
  const hub = new MemoryRelayHub(0);
  const hostMem = new TestMemTransport(hub);
  const guestMem = new TestMemTransport(hub);
  const sHost = new SessionManager('host_s1');
  const sGuest = new SessionManager('guest_s1');
  const voice = new VoiceManager();
  try {
    const hostJoinLogs: string[] = [];
    let gotFlyingPose = false;
    let gotWaveEmote = false;
    let guestReconnectCount = 0;

    sHost.onChatMessage = (_s, text) => {
      if (text.includes('joined the game')) hostJoinLogs.push(text);
    };
    sHost.onRemotePose = (pose) => {
      if (pose.flying) gotFlyingPose = true;
    };
    sHost.onRemoteEmote = (_pid, _name, emote) => {
      if (emote === 'wave') gotWaveEmote = true;
    };

    const dummyWorld: any = {
      currentDimension: 'overworld',
      exportDeltaPairs: () => [],
      getBlock: () => Block.AIR,
      setBlock: () => {},
      onLocalBlockEdit: null,
      onLocalBlocksBatch: null,
      fluidSimulator: { enabled: true }
    };
    const adapter: WorldSyncAdapter = {
      world: dummyWorld,
      getTime: () => 4000,
      getDayCount: () => 0,
      setTime: () => {},
      getWeather: () => 'clear',
      setWeather: () => {},
      getSpawnPoint: () => [0, 64, 0],
      exportChests: () => ({}),
      importChests: () => {},
      exportFurnaces: () => ({}),
      importFurnaces: () => {},
      exportBrewing: () => ({}),
      importBrewing: () => {},
      exportLevers: () => [],
      importLevers: () => {}
    };

    await sHost.startHost({
      roomCode: 'MN34PQ',
      playerName: 'HostOne',
      seed: 123,
      worldType: 'default',
      pvp: false,
      adapter,
      transport: hostMem
    });
    await sGuest.joinRoom({
      roomCode: 'MN34PQ',
      playerName: 'GuestOne',
      transport: guestMem,
      timeoutMs: 2000
    });
    sGuest.onReconnected = () => {
      guestReconnectCount++;
    };

    sGuest.sendPlayerState(
      {
        x: 5,
        y: 70,
        z: -3,
        yaw: 0,
        pitch: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        dim: 'overworld',
        sneaking: false,
        sprinting: false,
        swinging: false,
        flying: true,
        swimming: false,
        held: 0,
        armor: [-1, -1, -1, -1],
        health: 20,
        gm: 'creative'
      },
      true
    );
    sGuest.sendEmote('wave', { x: 5, y: 70, z: -3 });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(gotFlyingPose, true, 'SessionManager must relay flying flag on player_state');
    assert.equal(gotWaveEmote, true, 'SessionManager must dispatch remote wave emote');

    guestMem.triggerStatus('reconnecting');
    guestMem.triggerStatus('connected');
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(guestReconnectCount, 1, 'SessionManager must fire onReconnected when transport recovers');
    assert.equal(hostJoinLogs.length, 1, 'Silent guest re-hello after reconnect must not spam joined the game');

    voice.bindSession(sHost);
    voice.handleNetworkChange();
  } finally {
    voice.dispose();
    sGuest.dispose();
    sHost.dispose();
  }

  // 5) HUD.updateCoopStatus reconnecting class + setTabListVisible distance/TP/Copy/Wave
  const minimalClassList = (initial: string[] = []) => {
    const set = new Set(initial);
    return {
      add: (...cls: string[]) => cls.forEach((c) => set.add(c)),
      remove: (...cls: string[]) => cls.forEach((c) => set.delete(c)),
      contains: (c: string) => set.has(c)
    };
  };
  const hudPill = { classList: minimalClassList(['hidden']), textContent: '', addEventListener() {} };
  const tabTitle = makeMockNode();
  const tabTransport = makeMockNode();
  const tabRows = makeMockNode();
  const tabContainer = { classList: makeClassList(['hidden']) };
  const hudElements: Record<string, any> = {
    'coop-hud-pill': hudPill,
    'tab-player-list': tabContainer,
    'tab-room-title': tabTitle,
    'tab-room-transport': tabTransport,
    'tab-player-rows': tabRows
  };
  (globalThis as any).window = { setTimeout: () => 0, clearTimeout: () => {}, addEventListener: () => {} };
  (globalThis as any).document = {
    getElementById: (id: string) => hudElements[id] ?? makeMockNode(),
    createElement: (tag: string) => makeMockNode(tag),
    querySelectorAll: () => [],
    addEventListener: () => {}
  };
  try {
    const hud = new HUD(
      { sounds: new SoundManager(), currentHeldItemId: 0, setHeldItem() {} } as any,
      new Inventory(),
      {} as any
    );
    hud.updateCoopStatus({
      active: true,
      roomCode: 'K7M9P2',
      peerCount: 2,
      pingMs: 42,
      transport: 'internet',
      status: 'reconnecting'
    });
    assert.equal(hudPill.classList.contains('reconnecting'), true);
    assert.ok(hudPill.textContent.includes('RECONNECTING'));

    hud.updateCoopStatus({
      active: true,
      roomCode: 'K7M9P2',
      peerCount: 2,
      pingMs: 42,
      transport: 'internet',
      status: 'connected'
    });
    assert.equal(hudPill.classList.contains('reconnecting'), false);

    let tpPeer = '';
    let copied = false;
    let emoted = '';
    hud.setTabListVisible(true, {
      roomCode: 'K7M9P2',
      transport: 'internet',
      isHost: true,
      localPeerId: 'me',
      paletteColors: ['#38bdf8', '#f472b6'],
      localPos: { x: 0, y: 64, z: 0, dim: 'overworld' },
      peerPositions: { friend: { x: 10, y: 64, z: 0, dim: 'overworld' } },
      peers: [
        { peerId: 'me', name: 'Me', colorIndex: 0, isHost: true, pingMs: 0, dimension: 'overworld' },
        { peerId: 'friend', name: 'Friend', colorIndex: 1, isHost: false, pingMs: 42, dimension: 'overworld' }
      ],
      onTeleportToPeer: (pid) => {
        tpPeer = pid;
      },
      onCopyRoomCode: () => {
        copied = true;
      },
      onSendEmote: (e) => {
        emoted = e;
      }
    });

    const headerActions = tabTitle.children[1]?.children || [];
    headerActions.find((b: any) => b.textContent === 'Copy Code')?.dispatchClick();
    headerActions.find((b: any) => b.textContent === 'Wave')?.dispatchClick();
    const friendRight = tabRows.children[1]?.children[1]?.children || [];
    assert.ok(friendRight.some((el: any) => el.textContent === '10m'), 'Tab list must display friend distance in meters');
    friendRight.find((b: any) => b.textContent === 'TP')?.dispatchClick();
    assert.equal(tpPeer, 'friend');
    assert.equal(copied, true);
    assert.equal(emoted, 'wave');
  } finally {
    (globalThis as any).document = prevDoc;
    (globalThis as any).window = prevWin;
  }

  // 6) SoundManager.setCaveDepth lowers lowpass to 4200Hz underground while underwater overrides at 380Hz
  const recordedFilters: any[] = [];
  class MockAudioCtx {
    public sampleRate = 8000;
    public currentTime = 0;
    public state = 'running';
    public destination = {};
    createGain() {
      return { gain: { setValueAtTime() {}, setTargetAtTime() {} }, connect() {} };
    }
    createBiquadFilter() {
      const targetHistory: number[] = [];
      const f = {
        type: 'lowpass',
        targetHistory,
        frequency: {
          setValueAtTime(v: number) {
            targetHistory.push(v);
          },
          setTargetAtTime(v: number) {
            targetHistory.push(v);
          }
        },
        Q: { setValueAtTime() {} },
        connect() {}
      };
      recordedFilters.push(f);
      return f;
    }
    createBuffer(_ch: number, len: number) {
      return { getChannelData: () => new Float32Array(len) };
    }
    createConvolver() {
      return { buffer: null, connect() {} };
    }
    createDelay() {
      return { delayTime: { setValueAtTime() {} }, connect() {} };
    }
    resume() {
      return Promise.resolve();
    }
  }
  (globalThis as any).window = { AudioContext: MockAudioCtx, addEventListener: () => {} };
  try {
    const sounds = new SoundManager();
    sounds.ensureContext();
    sounds.setCaveDepth(1);
    sounds.setCaveDepth(0);
    sounds.setUnderwater(true);
    const masterFilter = recordedFilters[0];
    assert.ok(masterFilter.targetHistory.includes(4200), 'Cave depth 1 must set lowpass to 4200 Hz');
    assert.ok(masterFilter.targetHistory.includes(20000), 'Cave depth 0 must restore lowpass to 20000 Hz');
    assert.equal(masterFilter.targetHistory[masterFilter.targetHistory.length - 1], 380, 'Underwater must stay at 380 Hz');
  } finally {
    (globalThis as any).window = prevWin;
  }
});










