import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { Block } from '../src/world/BlockTypes';
import { World } from '../src/world/World';
import { TextureAtlas } from '../src/textures/TextureAtlas';
import { SoundManager } from '../src/audio/SoundManager';
import { Mob, MobType } from '../src/entities/Mob';
import { MobManager } from '../src/entities/MobManager';
import { mergeStaticBoxParts } from '../src/entities/MobModelBuilder';
import { evaluateSoakMetrics, parseSmokeArgs } from '../scripts/smoke-bench.mjs';

function countMeshesExcludingContactShadow(group: THREE.Object3D): number {
  let count = 0;
  group.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh && !obj.userData?.sharedContactShadow) {
      count++;
    }
  });
  return count;
}

test('N2-3: FluidSimulator.getFlowVector reuses caller scratch vector and MobManager pools expired particle meshes', () => {
  const scene = new THREE.Scene();
  const world = new World(scene, new TextureAtlas(), 2026, 'flat');
  const sounds = new SoundManager();
  const mgr = new MobManager(scene, world, sounds);

  try {
    world.generateImmediateSpawnArea(0, 0);
    world.setBlock(4, 5, 4, Block.WATER);
    world.setBlock(3, 5, 4, Block.STONE);
    world.setBlock(4, 5, 3, Block.STONE);
    world.setBlock(4, 5, 5, Block.STONE);
    world.setBlock(5, 5, 4, Block.AIR);

    const scratch = new THREE.Vector3(99, 99, 99);
    const returned = world.fluidSimulator.getFlowVector(4.5, 5.5, 4.5, scratch);
    assert.strictEqual(returned, scratch, 'getFlowVector must mutate and return the provided scratch Vector3');
    assert.ok(returned.x > 0, 'Water adjacent to air must produce horizontal flow');

    const emptyScratch = new THREE.Vector3(7, 7, 7);
    const dryReturned = world.fluidSimulator.getFlowVector(0.5, 50.5, 0.5, emptyScratch);
    assert.strictEqual(dryReturned, emptyScratch);
    assert.deepEqual([dryReturned.x, dryReturned.y, dryReturned.z], [0, 0, 0]);

    // Particle pool reuse across burst -> expire -> burst
    const origin = new THREE.Vector3(0, 10, 0);
    mgr.createHeartParticles(origin);
    const particleGroup = (mgr as any).particleGroup as THREE.Group;
    assert.equal(particleGroup.children.length, 6);
    const firstBurstMeshes = new Set(particleGroup.children);

    // Advance past maxAge (0.8s) to return meshes to pool
    (mgr as any).updateParticles(1.0);
    assert.equal(particleGroup.children.length, 0);
    assert.equal(((mgr as any).particlePool as THREE.Mesh[]).length, 6);

    mgr.createHeartParticles(origin);
    assert.equal(particleGroup.children.length, 6);
    assert.equal(((mgr as any).particlePool as THREE.Mesh[]).length, 0);
    for (const child of particleGroup.children) {
      assert.ok(firstBurstMeshes.has(child), 'Second burst should reuse pooled particle Mesh instances');
    }
  } finally {
    mgr.dispose();
    world.dispose();
  }
});

test('N2-4: World.updateSectionVisibility culls out-of-frustum distant sections while guarding nearby shadow casters', () => {
  const scene = new THREE.Scene();
  const world = new World(scene, new TextureAtlas(), 2026, 'flat');
  world.renderDistance = 6;

  try {
    // Generate near chunk (0,0) and far behind-camera chunk (-5, 0) at x = -80
    const nearChunk = world.getOrCreateChunk(0, 0);
    world.rebuildChunkMesh(nearChunk);
    const farBehindChunk = world.getOrCreateChunk(-5, 0);
    farBehindChunk.setBlock(8, 20, 8, Block.WATER);
    world.rebuildChunkMesh(farBehindChunk);

    const camera = new THREE.PerspectiveCamera(75, 16 / 9, 0.1, 300);
    camera.position.set(8, 12, 8);
    // Look strictly +X so x = -80 is far behind the camera
    camera.lookAt(64, 12, 8);
    camera.updateMatrixWorld();

    const stats = world.updateSectionVisibility(camera, 160, 52);
    assert.ok(stats.totalSections >= 2);
    assert.ok(stats.visibleSections >= 1, 'Near in-frustum section must stay visible');
    assert.ok(stats.culledSections >= 1, 'Far behind-camera section must be culled');

    assert.equal(nearChunk.sectionSolidMeshes[0]?.visible, true);
    assert.equal(farBehindChunk.sectionSolidMeshes[0]?.visible, false);
    assert.equal(farBehindChunk.sectionWaterMeshes[1]?.visible, false);
  } finally {
    world.dispose();
  }
});

test('N2-4: MobModelBuilder merges static sub-parts to reduce draw calls while preserving animation & hurt flash', () => {
  const scene = new THREE.Scene();
  const sounds = new SoundManager();

  const merged = mergeStaticBoxParts([
    { geo: new THREE.BoxGeometry(1, 1, 1), pos: [-1, 0, 0], colorHex: 0xff0000 },
    { geo: new THREE.BoxGeometry(1, 1, 1), pos: [1, 0, 0], colorHex: 0x00ff00 },
  ]);
  assert.ok(merged.getAttribute('color'), 'Merged multi-color geometry must emit vertex colors');
  assert.ok(merged.boundingBox && merged.boundingSphere);
  merged.dispose();

  const bee = new Mob(1, MobType.BEE, new THREE.Vector3(0, 10, 0), scene, sounds);
  const spider = new Mob(2, MobType.SPIDER, new THREE.Vector3(4, 10, 0), scene, sounds);
  const pigman = new Mob(3, MobType.ZOMBIE_PIGMAN, new THREE.Vector3(8, 10, 0), scene, sounds);
  const skeleton = new Mob(4, MobType.SKELETON, new THREE.Vector3(12, 10, 0), scene, sounds);
  const dragon = new Mob(5, MobType.ENDER_DRAGON, new THREE.Vector3(0, 70, 0), scene, sounds);
  const cow = new Mob(6, MobType.COW, new THREE.Vector3(16, 10, 0), scene, sounds);
  const wolf = new Mob(7, MobType.WOLF, new THREE.Vector3(20, 10, 0), scene, sounds);
  const rabbit = new Mob(8, MobType.RABBIT, new THREE.Vector3(24, 10, 0), scene, sounds);
  const chicken = new Mob(9, MobType.CHICKEN, new THREE.Vector3(28, 10, 0), scene, sounds);

  try {
    // Bee merged 6 legs -> 1 mesh and 2 antennae -> 1 mesh (6 total meshes vs 12 previously)
    assert.equal(countMeshesExcludingContactShadow(bee.group), 6);
    assert.equal(bee.wingMeshes.length, 2);

    // Spider merged abdomen+thorax -> 1 and 4 eyes -> 1 (11 total vs 15 previously)
    assert.equal(countMeshesExcludingContactShadow(spider.group), 11);
    assert.equal(spider.legMeshes.length, 8);

    // Zombie Pigman sword merged into 1 mesh inside swordMesh group
    assert.equal(countMeshesExcludingContactShadow(pigman.swordMesh!), 1);

    // Skeleton bow merged into 1 mesh (7 total vs 8 previously)
    assert.equal(countMeshesExcludingContactShadow(skeleton.group), 7);

    // Ender Dragon merged torso+neck, head+snout, 2 eyes, 2 horns (12 total vs 16 previously)
    assert.equal(countMeshesExcludingContactShadow(dragon.group), 12);
    assert.equal(dragon.wingMeshes.length, 2);
    assert.equal(dragon.tailMeshes.length, 4);

    // Cow (8 vs 9), Wolf (10 vs 12), Rabbit (8 vs 10), Chicken (7 vs 8)
    assert.equal(countMeshesExcludingContactShadow(cow.group), 8);
    assert.equal(countMeshesExcludingContactShadow(wolf.group), 10);
    assert.equal(countMeshesExcludingContactShadow(rabbit.group), 8);
    assert.equal(countMeshesExcludingContactShadow(chicken.group), 7);

    // Hurt flash works cleanly on vertex-colored merged meshes
    assert.doesNotThrow(() => {
      chicken.takeDamage(1, new THREE.Vector3(0, 0, 0));
      pigman.takeDamage(1, new THREE.Vector3(0, 0, 0));
      wolf.takeDamage(1, new THREE.Vector3(0, 0, 0));
      rabbit.takeDamage(1, new THREE.Vector3(0, 0, 0));
    });
  } finally {
    bee.dispose();
    spider.dispose();
    pigman.dispose();
    skeleton.dispose();
    dragon.dispose();
    cow.dispose();
    wolf.dispose();
    rabbit.dispose();
    chicken.dispose();
  }
});

test('N2-5: smoke-bench --soak CLI parsing and soak metric threshold evaluation', () => {
  assert.deepEqual(parseSmokeArgs([]), { soak: false, soakMs: 15000 });
  assert.deepEqual(parseSmokeArgs(['--soak']), { soak: true, soakMs: 15000 });
  assert.deepEqual(parseSmokeArgs(['--soak', '--soak-ms=30000']), { soak: true, soakMs: 30000 });
  assert.deepEqual(parseSmokeArgs(['--soak', '--soak-ms=500']), { soak: true, soakMs: 3000 });

  const healthy = evaluateSoakMetrics({
    soak: true,
    frames: 360,
    elapsedMs: 15000,
    p95FrameMs: 42.34,
    maxFrameMs: 68.12,
    startHeapMB: 85.5,
    endHeapMB: 98.25,
    startDomNodes: 140,
    endDomNodes: 152,
    width: 1280,
    height: 720,
    errors: [],
  });
  assert.equal(healthy.ok, true);
  assert.equal(healthy.mode, 'soak');
  assert.equal(healthy.avgFps, 24);
  assert.equal(healthy.heapGrowthMB, 12.75);
  assert.equal(healthy.domNodeGrowth, 12);

  const heapLeak = evaluateSoakMetrics({
    soak: true,
    frames: 300,
    elapsedMs: 15000,
    startHeapMB: 80,
    endHeapMB: 210,
    startDomNodes: 140,
    endDomNodes: 145,
    width: 1280,
    height: 720,
    errors: [],
  });
  assert.equal(heapLeak.ok, false, 'Runaway heap growth > 96 MB must fail soak gate');

  const domLeak = evaluateSoakMetrics({
    soak: true,
    frames: 300,
    elapsedMs: 15000,
    startHeapMB: 80,
    endHeapMB: 90,
    startDomNodes: 140,
    endDomNodes: 500,
    width: 1280,
    height: 720,
    errors: [],
  });
  assert.equal(domLeak.ok, false, 'Runaway DOM node growth > 250 must fail soak gate');
});
