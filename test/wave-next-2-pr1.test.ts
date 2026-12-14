import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { Block } from '../src/world/BlockTypes';
import { Chunk, CHUNK_VOLUME, SECTION_VOLUME } from '../src/world/Chunk';
import { extractNeighborBoundarySlabs, type NeighborMeshData } from '../src/world/ChunkMesher';
import {
  consumeCancelledWorkerRequest,
  markWorkerRequestsCancelled,
  type ChunkWorkerRequest,
} from '../src/world/ChunkWorker';
import {
  World,
  computeChunkPriorityScore,
  computeChunkWorkerPoolSize,
} from '../src/world/World';
import { TextureAtlas } from '../src/textures/TextureAtlas';

test('N2-1: Chunk uses section-sparse lazy backing and compactSections reclaims empty sections', () => {
  const empty = new Chunk(0, 0);
  const initialStats = empty.getSparseMemoryStats();
  assert.equal(initialStats.blockSections, 0);
  assert.equal(initialStats.lightSections, 0);
  assert.equal(initialStats.rgbLightSections, 0);
  assert.equal(initialStats.allocatedBytes, 0);
  assert.equal(initialStats.hasMaterializedFallback, false);

  // Writing AIR into an unallocated section must not allocate a 4 KB section
  empty.setBlock(4, 180, 7, Block.AIR);
  assert.equal(empty.isBlockSectionAllocated(11), false);
  assert.equal(empty.getSparseMemoryStats().blockSections, 0);

  // Writing a solid block allocates only that single 16x16x16 section
  empty.setBlock(4, 20, 7, Block.STONE);
  assert.equal(empty.getBlock(4, 20, 7), Block.STONE);
  assert.equal(empty.isBlockSectionAllocated(1), true);
  assert.equal(empty.isBlockSectionAllocated(0), false);
  assert.equal(empty.getSparseMemoryStats().blockSections, 1);
  assert.equal(empty.getSparseMemoryStats().allocatedBytes, SECTION_VOLUME);

  // Clearing back to AIR and compacting frees the section
  empty.setBlock(4, 20, 7, Block.AIR);
  empty.compactSections();
  assert.equal(empty.isBlockSectionAllocated(1), false);
  assert.equal(empty.getSparseMemoryStats().allocatedBytes, 0);
});

test('N2-1: extractNeighborEdgeInto matches extractNeighborBoundarySlabs byte-for-byte without materializing', () => {
  const chunk = new Chunk(1, 2);
  chunk.setBlock(0, 12, 3, Block.STONE);
  chunk.setBlock(15, 75, 9, Block.GLASS);
  chunk.setBlock(6, 130, 0, Block.TORCH);
  chunk.setBlock(8, 210, 15, Block.GLOWSTONE);
  for (let i = 0; i < chunk.biomes.length; i++) {
    chunk.biomes[i] = i % 12;
  }
  chunk.computeLighting(undefined, true);
  assert.equal(chunk.getSparseMemoryStats().hasMaterializedFallback, false);

  const sparseOut: NeighborMeshData = {};
  chunk.extractNeighborEdgeInto(sparseOut, 'nx');
  chunk.extractNeighborEdgeInto(sparseOut, 'px');
  chunk.extractNeighborEdgeInto(sparseOut, 'nz');
  chunk.extractNeighborEdgeInto(sparseOut, 'pz');
  assert.equal(
    chunk.getSparseMemoryStats().hasMaterializedFallback,
    false,
    'extractNeighborEdgeInto must not materialize full 65KB arrays'
  );

  // Compare against full-array extractNeighborBoundarySlabs on copied flat buffers
  const flatData = chunk.copyData();
  const flatLight = chunk.copyLight();
  const flatRgb = chunk.copyRgbLight();
  const flatOut = extractNeighborBoundarySlabs({
    nx: flatData,
    px: flatData,
    nz: flatData,
    pz: flatData,
    nxLight: flatLight,
    pxLight: flatLight,
    nzLight: flatLight,
    pzLight: flatLight,
    nxRgbLight: flatRgb,
    pxRgbLight: flatRgb,
    nzRgbLight: flatRgb,
    pzRgbLight: flatRgb,
    nxBiomes: chunk.biomes,
    pxBiomes: chunk.biomes,
    nzBiomes: chunk.biomes,
    pzBiomes: chunk.biomes,
  });

  for (const key of [
    'nxEdge',
    'pxEdge',
    'nzEdge',
    'pzEdge',
    'nxEdgeLight',
    'pxEdgeLight',
    'nzEdgeLight',
    'pzEdgeLight',
    'nxEdgeRgbLight',
    'pxEdgeRgbLight',
    'nzEdgeRgbLight',
    'pzEdgeRgbLight',
    'nxEdgeBiomes',
    'pxEdgeBiomes',
    'nzEdgeBiomes',
    'pzEdgeBiomes',
  ] as const) {
    assert.deepEqual(sparseOut[key], flatOut[key], `Edge slab mismatch for ${key}`);
  }
});

test('N2-1: World operations keep sparse chunk backing intact without materializing flat arrays', () => {
  const scene = new THREE.Scene();
  const world = new World(scene, new TextureAtlas(), 2026, 'flat');
  try {
    world.generateImmediateSpawnArea(0, 0);
    world.setBlock(4, 10, 4, Block.TORCH);
    world.updateEntityLightGrid(4, 10, 4, 0.1, true);
    const exported = world.exportModifiedChunks();
    assert.equal(exported.length, 1);
    assert.equal(exported[0].data.length, CHUNK_VOLUME);

    for (const chunk of world.chunks.values()) {
      const stats = chunk.getSparseMemoryStats();
      assert.equal(
        stats.hasMaterializedFallback,
        false,
        `Chunk (${chunk.chunkX},${chunk.chunkZ}) should stay sparse across World hot paths`
      );
      assert.ok(
        stats.allocatedBytes < 64 * 1024,
        `Flat-world sparse chunk should allocate << 256 KB (got ${stats.allocatedBytes} B)`
      );
    }

    // Legacy compatibility view still works when explicitly accessed by external/test callers
    const c = world.getChunk(0, 0)!;
    const prevBlock = c.getBlock(1, 5, 1);
    assert.equal(c.data[c.getIndex(1, 5, 1)], prevBlock);
    c.data[c.getIndex(1, 5, 1)] = Block.GLOWSTONE;
    assert.equal(c.getBlock(1, 5, 1), Block.GLOWSTONE);
  } finally {
    world.dispose();
  }
});

test('N2-2: Worker pool sizing and look-ahead priority score favor forward cone', () => {
  assert.equal(computeChunkWorkerPoolSize(1), 1);
  assert.equal(computeChunkWorkerPoolSize(2), 2);
  assert.equal(computeChunkWorkerPoolSize(4), 3);
  assert.equal(computeChunkWorkerPoolSize(8), 6);
  assert.equal(computeChunkWorkerPoolSize(16), 6);
  assert.equal(computeChunkWorkerPoolSize(undefined), 2);

  // Immediate 3x3 stays highest priority regardless of look direction
  assert.ok(computeChunkPriorityScore(1, 0, 0, 0, -1, 0) <= 2);

  // At distance 5, chunk ahead (+X) beats perpendicular (+Z) and behind (-X)
  const ahead = computeChunkPriorityScore(5, 0, 0, 0, 1, 0);
  const side = computeChunkPriorityScore(0, 5, 0, 0, 1, 0);
  const behind = computeChunkPriorityScore(-5, 0, 0, 0, 1, 0);
  assert.ok(ahead < side, `Expected ahead (${ahead}) < side (${side})`);
  assert.ok(side < behind, `Expected side (${side}) < behind (${behind})`);
});

test('N2-2: World scales workers, dispatches look-ahead first, and cancels stale out-of-range worker jobs', () => {
  const prevWorker = (globalThis as any).Worker;
  const prevNav = (globalThis as any).navigator;

  const postedByWorker: ChunkWorkerRequest[][] = [];
  class FakeWorker {
    public onmessage: ((ev: any) => void) | null = null;
    public onerror: ((ev: any) => void) | null = null;
    private idx: number;

    constructor() {
      this.idx = postedByWorker.length;
      postedByWorker.push([]);
    }

    postMessage(msg: ChunkWorkerRequest) {
      postedByWorker[this.idx].push(msg);
    }

    terminate() {}
  }

  try {
    (globalThis as any).Worker = FakeWorker;
    Object.defineProperty(globalThis, 'navigator', {
      value: { hardwareConcurrency: 8 },
      configurable: true,
    });

    const scene = new THREE.Scene();
    const world = new World(scene, new TextureAtlas(), 2026, 'flat');
    world.renderDistance = 4;

    try {
      assert.equal(world.getPerfStats().workerCount, 6);

      // Update looking +X: dispatched generation requests should prefer cx > 0 over cx < 0
      world.updateAroundPlayer(8, 8, 0.3, false, 1, 0);
      const genRequests = postedByWorker
        .flat()
        .filter((r): r is Extract<ChunkWorkerRequest, { type: 'generate' }> => r.type === 'generate');
      assert.ok(genRequests.length >= 8, `Expected scaled worker dispatches, got ${genRequests.length}`);

      const forwardOrCenter = genRequests.filter((r) => r.cx >= 0).length;
      const strictlyBehindFar = genRequests.filter((r) => r.cx <= -3).length;
      assert.ok(
        forwardOrCenter > strictlyBehindFar,
        `Look-ahead should prioritize forward chunks (forward=${forwardOrCenter}, farBehind=${strictlyBehindFar})`
      );

      // Move far away so all pending requests around (0,0) become stale and get cancelled
      world.updateAroundPlayer(512, 512, 0.3, false, 1, 0);
      const cancelMsgs = postedByWorker
        .flat()
        .filter((r): r is Extract<ChunkWorkerRequest, { type: 'cancel' }> => r.type === 'cancel');
      assert.ok(cancelMsgs.length >= 1, 'Moving far out of range must send cancel messages to workers');
      const cancelledIds = cancelMsgs.flatMap((m) => m.requestIds);
      assert.ok(cancelledIds.length >= genRequests.length);
      assert.ok((world.getPerfStats().cancelledRequests ?? 0) >= cancelledIds.length);

      // Worker cancellation helper skips cancelled IDs and leaves others active
      markWorkerRequestsCancelled([9001, 9002]);
      assert.equal(consumeCancelledWorkerRequest(9001), true);
      assert.equal(consumeCancelledWorkerRequest(9001), false);
      assert.equal(consumeCancelledWorkerRequest(9003), false);
      assert.equal(consumeCancelledWorkerRequest(9002), true);
    } finally {
      world.dispose();
    }
  } finally {
    if (prevWorker === undefined) delete (globalThis as any).Worker;
    else (globalThis as any).Worker = prevWorker;
    if (prevNav === undefined) delete (globalThis as any).navigator;
    else Object.defineProperty(globalThis, 'navigator', { value: prevNav, configurable: true });
  }
});
