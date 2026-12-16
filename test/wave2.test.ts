import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { SimulationClock } from '../src/core/SimulationClock.ts';
import { canStandAt, findBlockPath, PathBlockAccessor, PathfindBudget } from '../src/entities/MobPathfinder.ts';
import { Mob, MobType } from '../src/entities/Mob.ts';
import { MobManager } from '../src/entities/MobManager.ts';
import { Block } from '../src/world/BlockTypes.ts';
import { applyWaterMaterialShader, WaterUniforms } from '../src/world/shaders/WaterShader.ts';
import {
  applyCutoutDepthShader,
  applyTerrainMaterialShader,
  TerrainUniforms
} from '../src/world/shaders/TerrainShader.ts';
import { applyEntityMaterialShader, SHARED_ENTITY_UNIFORMS } from '../src/world/shaders/EntityShader.ts';

function createVoxelTestWorld(
  xMin: number = -12,
  xMax: number = 24,
  zMin: number = -12,
  zMax: number = 12,
  floorY: number = 3
) {
  const blocks = new Map<string, Block>();
  for (let x = xMin; x <= xMax; x++) {
    for (let z = zMin; z <= zMax; z++) {
      blocks.set(`${x},${floorY},${z}`, Block.STONE);
    }
  }

  const world: PathBlockAccessor & {
    setBlock: (x: number, y: number, z: number, b: Block) => void;
    clearColumn: (x: number, z: number, yFrom?: number, yTo?: number) => void;
    getLoadedOrEstimatedHeight: () => number;
    getSafeSpawnHeight: () => number;
    currentDimension: 'overworld';
  } = {
    currentDimension: 'overworld',
    getBlock: (x: number, y: number, z: number) =>
      blocks.get(`${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`) ?? Block.AIR,
    setBlock: (x: number, y: number, z: number, b: Block) => {
      const k = `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
      if (b === Block.AIR) {
        blocks.delete(k);
      } else {
        blocks.set(k, b);
      }
    },
    clearColumn: (x: number, z: number, yFrom: number = 0, yTo: number = 10) => {
      for (let y = yFrom; y <= yTo; y++) {
        blocks.delete(`${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`);
      }
    },
    getLoadedOrEstimatedHeight: () => floorY + 1,
    getSafeSpawnHeight: () => floorY + 1,
    getChunk: () => null
  };

  return world;
}

const silentSounds = new Proxy({}, { get: () => () => {} }) as any;

test('SimulationClock: produces identical tick count and accumulated state across 30, 60, and 144 FPS', () => {
  const simulateFps = (fps: number, durationSec: number) => {
    const clock = new SimulationClock(0.05, 4, 0.1);
    let value = 0;
    const frames = Math.round(fps * durationSec);
    const frameDt = 1 / fps;
    for (let i = 0; i < frames; i++) {
      clock.advance(frameDt, (tickDt) => {
        value += tickDt * 10;
      });
    }
    return { tickCount: clock.tickCount, simTime: clock.simTime, value, alpha: clock.alpha };
  };

  const r30 = simulateFps(30, 2.0);
  const r60 = simulateFps(60, 2.0);
  const r144 = simulateFps(144, 2.0);

  assert.equal(r30.tickCount, 40, '30 FPS over 2s must execute exactly 40 20Hz ticks');
  assert.equal(r60.tickCount, 40, '60 FPS over 2s must execute exactly 40 20Hz ticks');
  assert.equal(r144.tickCount, 40, '144 FPS over 2s must execute exactly 40 20Hz ticks');
  assert.ok(Math.abs(r30.value - 20) < 1e-6 && Math.abs(r144.value - r30.value) < 1e-6);
  assert.ok(r144.alpha >= 0 && r144.alpha <= 1);
});

test('SimulationClock: clamps lag spikes without spiral of death, guards invalid dt, and resets cleanly', () => {
  const defaultClock = new SimulationClock(0.05, 4, 0.1);
  assert.equal(defaultClock.advance(Number.NaN, () => {}), 0);
  assert.equal(defaultClock.advance(-0.25, () => {}), 0);
  assert.equal(defaultClock.advance(0, () => {}), 0);

  // maxFrameDt = 0.1 caps huge 5s stall to 2 ticks
  assert.equal(defaultClock.advance(5.0, () => {}), 2);
  assert.equal(defaultClock.tickCount, 2);

  // maxSubsteps = 4 prevents runaway when maxFrameDt is higher
  const customClock = new SimulationClock(0.05, 4, 1.0);
  assert.equal(customClock.advance(0.6, () => {}), 4);
  assert.ok(customClock.accumulator < customClock.fixedDt, 'Remainder clamped below fixedDt');

  customClock.reset(false);
  assert.equal(customClock.accumulator, 0);
  assert.equal(customClock.tickCount, 4);

  customClock.reset(true);
  assert.equal(customClock.tickCount, 0);
  assert.equal(customClock.simTime, 0);
});

test('MobManager & Mob: daylight burn rate and ground drag are invariant across 30 FPS and 144 FPS', () => {
  const runBurnTest = (fps: number) => {
    const world = createVoxelTestWorld(-10, 20, -10, 20, 3);
    // 3x3 roof shelter at y=7 over (12, 4, 2) plus walls so sheltered zombie stays covered
    for (let x = 11; x <= 13; x++) {
      for (let z = 1; z <= 3; z++) {
        world.setBlock(x, 7, z, Block.STONE);
      }
    }
    for (let y = 4; y <= 6; y++) {
      world.setBlock(11, y, 2, Block.STONE);
      world.setBlock(13, y, 2, Block.STONE);
      world.setBlock(12, y, 1, Block.STONE);
      world.setBlock(12, y, 3, Block.STONE);
    }

    const scene = new THREE.Scene();
    const mgr = new MobManager(scene, world as any, silentSounds);
    const exposed = mgr.spawnMob(MobType.ZOMBIE, 2.5, 4, 2.5);
    const sheltered = mgr.spawnMob(MobType.ZOMBIE, 12.5, 4, 2.5);
    // ~31.8m from exposed (2.5,4,2.5): stays outside 18m zombie aggro and inside 54m despawn even after max 9m/3s wander
    const farPlayer = new THREE.Vector3(25, 4, 25);
    const dayCycle = { isDay: true } as any;

    const clock = new SimulationClock(0.05, 4, 0.1);
    const frames = Math.round(fps * 3.0);
    const dt = 1 / fps;
    for (let i = 0; i < frames; i++) {
      clock.advance(dt, (tickDt) => {
        mgr.stepSimulation(tickDt, farPlayer, dayCycle, 0, false);
      });
      mgr.syncVisuals(clock.alpha, dt);
    }

    return {
      exposedHp: exposed.health,
      shelteredHp: sheltered.health,
      shelteredBurnTimer: sheltered.daylightBurnTimer
    };
  };

  const burn30 = runBurnTest(30);
  const burn144 = runBurnTest(144);

  assert.equal(burn30.exposedHp, 17, 'Exposed zombie loses exactly 3 HP over 3s at 30 FPS');
  assert.equal(burn144.exposedHp, 17, 'Exposed zombie loses exactly 3 HP over 3s at 144 FPS');
  assert.equal(burn30.shelteredHp, 20, 'Sheltered zombie takes 0 daylight burn damage');
  assert.equal(burn144.shelteredBurnTimer, 0);

  // Velocity damping equivalence between dt=1/60 and dt=0.05 over 0.5s
  const scene = new THREE.Scene();
  const flatWorld = createVoxelTestWorld(-5, 20, -5, 5, 3);
  const pig60 = new Mob(101, MobType.PIG, new THREE.Vector3(0.5, 4, 0.5), scene, silentSounds);
  const pig20 = new Mob(102, MobType.PIG, new THREE.Vector3(0.5, 4, 0.5), scene, silentSounds);
  pig60.onGround = true;
  pig20.onGround = true;
  pig60.velocity.set(8, 0, 0);
  pig20.velocity.set(8, 0, 0);
  (pig60 as any).aiTimer = 10;
  (pig20 as any).aiTimer = 10;

  const far = new THREE.Vector3(50, 4, 50);
  for (let i = 0; i < 30; i++) pig60.update(1 / 60, flatWorld as any, far, () => {}, () => {}, [], 0);
  for (let i = 0; i < 10; i++) pig20.update(0.05, flatWorld as any, far, () => {}, () => {}, [], 0);

  assert.ok(
    Math.abs(pig60.velocity.x - pig20.velocity.x) < 0.01,
    `Exponential drag must match across step sizes (${pig60.velocity.x} vs ${pig20.velocity.x})`
  );

  // Interpolation and teleport snap check
  const enderman = new Mob(103, MobType.ENDERMAN, new THREE.Vector3(1.5, 4, 1.5), scene, silentSounds);
  enderman.prevPosition.set(1.5, 4, 1.5);
  enderman.position.set(3.5, 4, 1.5);
  enderman.syncVisuals(0, 0.016);
  assert.equal(enderman.group.position.x, 1.5);
  enderman.syncVisuals(0.5, 0.016);
  assert.equal(enderman.group.position.x, 2.5);
  enderman.syncVisuals(1.0, 0.016);
  assert.equal(enderman.group.position.x, 3.5);

  const jumped = enderman.teleportSafe(flatWorld as any, new THREE.Vector3(8, 4, 0));
  assert.equal(jumped, true);
  assert.equal(enderman.prevPosition.distanceToSquared(enderman.position), 0, 'teleportSafe snaps prevPosition');
});

test('MobPathfinder: routes around walls, climbs stairs, avoids lava/cliffs/water, respects headroom and node budget', () => {
  // 1. Route around a 3-block tall solid wall
  const wallWorld = createVoxelTestWorld(-4, 12, -6, 6, 3);
  for (let z = -3; z <= 2; z++) {
    for (let y = 4; y <= 6; y++) {
      wallWorld.setBlock(4, y, z, Block.STONE);
    }
  }
  const aroundRes = findBlockPath(wallWorld, { x: 1.5, y: 4, z: 0.5 }, { x: 7.5, y: 4, z: 0.5 });
  assert.equal(aroundRes.reached, true, 'Must find path around wall opening at z=3');
  assert.ok(aroundRes.path.length >= 2);
  assert.ok(aroundRes.path.some((wp) => wp.z >= 3), 'Path must route past wall edge at z>=3');

  // 2. Climb 1-block stairs, reject 2-block sheer vertical wall
  const stairWorld = createVoxelTestWorld(0, 10, -2, 2, 3);
  // Step 1 at x=3, Step 2 at x=4..6 (only along z=0)
  stairWorld.setBlock(3, 4, 0, Block.STONE);
  for (let x = 4; x <= 6; x++) {
    stairWorld.setBlock(x, 4, 0, Block.STONE);
    stairWorld.setBlock(x, 5, 0, Block.STONE);
  }
  const stairRes = findBlockPath(stairWorld, { x: 1.5, y: 4, z: 0.5 }, { x: 6.5, y: 6, z: 0.5 });
  assert.equal(stairRes.reached, true, 'Must climb 1-block staircase to y=6');
  assert.equal(stairRes.path[stairRes.path.length - 1].y, 6);

  // Isolated 2-high pillar with no staircase
  const cliffWorld = createVoxelTestWorld(0, 8, -2, 2, 3);
  cliffWorld.setBlock(4, 4, 0, Block.STONE);
  cliffWorld.setBlock(4, 5, 0, Block.STONE);
  const sheerRes = findBlockPath(cliffWorld, { x: 2.5, y: 4, z: 0.5 }, { x: 4.5, y: 6, z: 0.5 });
  assert.equal(sheerRes.reached, false, '2-block sheer rise without step-up must be unreachable');

  // 3. Safe drops (<=3 allowed, >3 avoided)
  const dropWorld = createVoxelTestWorld(0, 6, -1, 1, 1);
  // High ledge at x=0..1 y=5 (floor y=4), drop to y=4 at x=2 (drop 1) or gap at x=3
  for (let y = 2; y <= 4; y++) {
    dropWorld.setBlock(1, y, 0, Block.STONE);
    dropWorld.setBlock(1, y, 1, Block.STONE);
    dropWorld.setBlock(1, y, -1, Block.STONE);
  }
  assert.equal(
    findBlockPath(dropWorld, { x: 1.5, y: 5, z: 0.5 }, { x: 3.5, y: 2, z: 0.5 }, { maxDropHeight: 3 }).reached,
    true,
    'Safe 3-block drop must be allowed'
  );
  // 4-block drop (ledge at y=6 -> floor at y=2) without intermediate steps
  const steepWorld = createVoxelTestWorld(0, 6, -2, 2, 1);
  for (let y = 2; y <= 5; y++) {
    for (let z = -2; z <= 2; z++) steepWorld.setBlock(1, y, z, Block.STONE);
  }
  assert.equal(
    findBlockPath(steepWorld, { x: 1.5, y: 6, z: 0.5 }, { x: 3.5, y: 2, z: 0.5 }, { maxDropHeight: 3 }).reached,
    false,
    'Lethal 4-block drop must be rejected when maxDropHeight=3'
  );

  // 4. Avoid lava & cactus and take dry bridge
  const hazardWorld = createVoxelTestWorld(0, 8, -3, 3, 3);
  for (let z = -1; z <= 1; z++) {
    hazardWorld.setBlock(4, 3, z, Block.LAVA);
  }
  hazardWorld.setBlock(4, 4, 2, Block.CACTUS);
  // Safe bridge remains along z = -2 (plus z = 3)
  const safeRes = findBlockPath(hazardWorld, { x: 1.5, y: 4, z: 0.5 }, { x: 6.5, y: 4, z: 0.5 });
  assert.equal(safeRes.reached, true, 'Must route around lava trench and cactus');
  for (const wp of safeRes.path) {
    assert.ok(!(Math.floor(wp.x) === 4 && Math.floor(wp.z) >= -1 && Math.floor(wp.z) <= 1), 'Must never step in lava');
    assert.ok(!(Math.floor(wp.x) === 4 && Math.floor(wp.z) === 2), 'Must never step on cactus');
  }

  // 5. Headroom check: 1-high tunnel navigable by height=1 mob (spider), blocked for height=2 (zombie)
  const tunnelWorld = createVoxelTestWorld(0, 8, -2, 2, 3);
  for (let y = 4; y <= 6; y++) {
    for (let z = -2; z <= 2; z++) {
      tunnelWorld.setBlock(4, y, z, Block.STONE);
    }
  }
  tunnelWorld.setBlock(4, 4, 0, Block.AIR); // 1-high hole at y=4, ceiling at y=5
  assert.equal(
    canStandAt(tunnelWorld, 4, 4, 0, 2, false),
    false,
    '2-high mob cannot stand inside 1-high tunnel'
  );
  assert.equal(
    canStandAt(tunnelWorld, 4, 4, 0, 1, false),
    true,
    '1-high mob can stand inside 1-high tunnel'
  );
  assert.equal(
    findBlockPath(tunnelWorld, { x: 1.5, y: 4, z: 0.5 }, { x: 6.5, y: 4, z: 0.5 }, { entityHeightBlocks: 2 }).reached,
    false
  );
  assert.equal(
    findBlockPath(tunnelWorld, { x: 1.5, y: 4, z: 0.5 }, { x: 6.5, y: 4, z: 0.5 }, { entityHeightBlocks: 1 }).reached,
    true
  );

  // 6. avoidWater (Enderman) routes around water pool
  const waterWorld = createVoxelTestWorld(0, 8, -3, 3, 3);
  for (let z = -1; z <= 1; z++) {
    waterWorld.setBlock(4, 4, z, Block.WATER);
  }
  const endermanPath = findBlockPath(
    waterWorld,
    { x: 1.5, y: 4, z: 0.5 },
    { x: 6.5, y: 4, z: 0.5 },
    { avoidWater: true }
  );
  assert.equal(endermanPath.reached, true);
  for (const wp of endermanPath.path) {
    assert.notEqual(waterWorld.getBlock(wp.x, wp.y, wp.z), Block.WATER, 'avoidWater must skip water tiles');
  }

  // 7. Shared node budget enforcement
  const sharedBudget: PathfindBudget = { remainingNodes: 5 };
  const budgetRes = findBlockPath(wallWorld, { x: 1.5, y: 4, z: 0.5 }, { x: 7.5, y: 4, z: 0.5 }, { budget: sharedBudget });
  assert.equal(budgetRes.exhaustedBudget, true);
  assert.equal(sharedBudget.remainingNodes, 0);
  const emptyRes = findBlockPath(wallWorld, { x: 1.5, y: 4, z: 0.5 }, { x: 7.5, y: 4, z: 0.5 }, { budget: sharedBudget });
  assert.equal(emptyRes.nodesExpanded, 0);
  assert.equal(emptyRes.exhaustedBudget, true);
});

test('Mob end-to-end: Zombie steers around solid wall opening instead of pushing blindly into center', () => {
  const world = createVoxelTestWorld(-4, 12, -5, 7, 3);
  // Wall at x=4, z=-3..2, y=4..6 (open doorway at z>=3)
  for (let z = -3; z <= 2; z++) {
    for (let y = 4; y <= 6; y++) {
      world.setBlock(4, y, z, Block.STONE);
    }
  }

  const scene = new THREE.Scene();
  const zombie = new Mob(201, MobType.ZOMBIE, new THREE.Vector3(1.5, 4, 0.5), scene, silentSounds);
  const playerPos = new THREE.Vector3(6.5, 4, 0.5);
  const budget: PathfindBudget = { remainingNodes: 256 };

  for (let i = 0; i < 90; i++) {
    budget.remainingNodes = 256;
    zombie.update(0.05, world as any, playerPos, () => {}, () => {}, [zombie], 0, budget, false);
  }

  assert.ok(
    zombie.position.x > 4.2,
    `Zombie should have navigated around the wall through opening z>=3 (final pos: ${zombie.position.x.toFixed(2)}, ${zombie.position.z.toFixed(2)})`
  );
});

test('Extracted World shaders: Water, Terrain, CutoutDepth, and Entity patchers attach uniforms and inject GLSL cleanly', () => {
  const makeMockShader = () => ({
    uniforms: {} as Record<string, any>,
    vertexShader: `
      void main() {
        #include <uv_vertex>
        #include <begin_vertex>
        #include <project_vertex>
      }
    `,
    fragmentShader: `
      void main() {
        #include <map_fragment>
        #include <roughnessmap_fragment>
        #include <metalnessmap_fragment>
        #include <normal_fragment_maps>
        #include <emissivemap_fragment>
        #include <lights_fragment_begin>
        #include <lights_fragment_end>
        #include <opaque_fragment>
        #include <fog_fragment>
      }
    `
  });

  const tex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
  const terrainUniforms: TerrainUniforms = {
    uTime: { value: 0 },
    uCausticsIntensity: { value: 1 },
    uSunDirection: { value: new THREE.Vector3(0, 1, 0) },
    uSunColor: { value: new THREE.Color(0xffffff) },
    uSkyColor: { value: new THREE.Color(0x87ceeb) },
    uZenithColor: { value: new THREE.Color(0x4a90d9) },
    uHorizonColor: { value: new THREE.Color(0xc5e3f6) },
    uSunIntensity: { value: 1 },
    uFogRange: { value: 96 },
    uMistStrength: { value: 0.35 },
    uRainIntensity: { value: 0 },
    uWetness: { value: 0 },
    uCloudOffset: { value: new THREE.Vector2() },
    uWindStrength: { value: 1 },
    uDetailLevel: { value: 2 },
    uSeaLevel: { value: 48 },
    uUnderwater: { value: 0 },
    uParallaxStrength: { value: 0.5 },
    uSkyIblStrength: { value: 0.6 },
    uSssStrength: { value: 0.5 },
    uShadowCoolness: { value: 0.4 },
    uWaterTileRect: { value: new THREE.Vector4(0, 0, 0.0625, 0.0625) },
    uLavaTileRect: { value: new THREE.Vector4(0, 0, 0.0625, 0.0625) },
    uPortalTileRect: { value: new THREE.Vector4(0, 0, 0.0625, 0.0625) },
    uEndPortalTileRect: { value: new THREE.Vector4(0, 0, 0.0625, 0.0625) },
    uPuddleSsrMap: { value: tex },
    uHasPuddleSsr: { value: 0 },
    uPrevViewProjMatrix: { value: new THREE.Matrix4() },
    uSsrEnabled: { value: 1 },
    uSsrSteps: { value: 8 },
    uFarShadowMap: { value: tex },
    uFarShadowMatrix: { value: new THREE.Matrix4() },
    uCsmEnabled: { value: 1 },
    uEntityLightGrid: { value: tex },
    uEntityGridOrigin: { value: new THREE.Vector3() }
  };

  const waterUniforms: WaterUniforms = {
    uTime: terrainUniforms.uTime,
    uShallowColor: { value: new THREE.Color(0x22aacc) },
    uDeepColor: { value: new THREE.Color(0x0a3366) },
    uFresnelColor: { value: new THREE.Color(0x99ddff) },
    uCausticsIntensity: terrainUniforms.uCausticsIntensity,
    uSunDirection: terrainUniforms.uSunDirection,
    uSunColor: terrainUniforms.uSunColor,
    uSkyColor: terrainUniforms.uSkyColor,
    uZenithColor: terrainUniforms.uZenithColor,
    uHorizonColor: terrainUniforms.uHorizonColor,
    uFogRange: terrainUniforms.uFogRange,
    uMistStrength: terrainUniforms.uMistStrength,
    uRainIntensity: terrainUniforms.uRainIntensity,
    uWetness: terrainUniforms.uWetness,
    uDetailLevel: terrainUniforms.uDetailLevel,
    uSeaLevel: terrainUniforms.uSeaLevel,
    uWaterShimmer: { value: 1 },
    uUnderwater: terrainUniforms.uUnderwater,
    uWaterClarity: { value: 0.8 },
    uRealisticClouds: { value: 1 },
    uCloudOffset: terrainUniforms.uCloudOffset,
    uOpaqueColorMap: { value: tex },
    uOpaqueDepthMap: { value: tex },
    uHasOpaqueSnapshot: { value: 0 },
    uSsrEnabled: terrainUniforms.uSsrEnabled,
    uSsrSteps: terrainUniforms.uSsrSteps,
    uResolution: { value: new THREE.Vector2(1280, 720) },
    uCameraNear: { value: 0.1 },
    uCameraFar: { value: 500 },
    uProjMatrix: { value: new THREE.Matrix4() },
    uInvProjMatrix: { value: new THREE.Matrix4() }
  };

  const waterMat = new THREE.MeshStandardMaterial();
  applyWaterMaterialShader(waterMat, waterUniforms, terrainUniforms);
  assert.equal(waterMat.customProgramCacheKey(), 'voxel_water_v9');
  const waterShader = makeMockShader();
  waterMat.onBeforeCompile(waterShader as any, {} as any);
  assert.ok(waterShader.uniforms.uShallowColor === waterUniforms.uShallowColor);
  assert.ok(waterShader.vertexShader.includes('vWaterDepth'));
  assert.ok(waterShader.fragmentShader.includes('waterVoronoi'));
  assert.equal(waterShader.fragmentShader.includes('#include <fog_fragment>'), false);

  const depthMat = new THREE.MeshDepthMaterial();
  applyCutoutDepthShader(depthMat, terrainUniforms);
  assert.equal(depthMat.customProgramCacheKey(), 'voxel_cutout_depth_v1');
  const depthShader = makeMockShader();
  depthMat.onBeforeCompile(depthShader as any, {} as any);
  assert.ok(depthShader.vertexShader.includes('aFoliage'));

  const terrainMat = new THREE.MeshStandardMaterial();
  applyTerrainMaterialShader(terrainMat, 'terrain', terrainUniforms);
  assert.equal(terrainMat.customProgramCacheKey(), 'voxel_pbr_terrain_v8');
  const terrainShader = makeMockShader();
  terrainMat.onBeforeCompile(terrainShader as any, {} as any);
  assert.ok(terrainShader.uniforms.uParallaxStrength === terrainUniforms.uParallaxStrength);
  assert.ok(terrainShader.fragmentShader.includes('terrainVoronoi'));
  assert.ok(terrainShader.fragmentShader.includes('vTerrainWorldPos'));
  assert.equal(terrainShader.fragmentShader.includes('#include <fog_fragment>'), false);

  const entityMat = new THREE.MeshLambertMaterial();
  applyEntityMaterialShader(entityMat, SHARED_ENTITY_UNIFORMS);
  assert.equal(entityMat.userData.__entityCohesionPatched, true);
  assert.ok(entityMat.customProgramCacheKey().startsWith('voxel_entity_v1_'));
  const entityShader = makeMockShader();
  entityMat.onBeforeCompile(entityShader as any, {} as any);
  assert.ok(entityShader.uniforms.uEntityLightGrid === SHARED_ENTITY_UNIFORMS.uEntityLightGrid);
  assert.ok(entityShader.fragmentShader.includes('entSky'));
  assert.equal(entityShader.fragmentShader.includes('#include <fog_fragment>'), false);

  waterMat.dispose();
  depthMat.dispose();
  terrainMat.dispose();
  entityMat.dispose();
  tex.dispose();
});
