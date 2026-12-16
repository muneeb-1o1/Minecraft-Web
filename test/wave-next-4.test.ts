import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';

import { buildPbrAtlasMaps, type PbrAtlasInput } from '../src/textures/PbrAtlasBuilder';
import { TextureAtlas } from '../src/textures/TextureAtlas';
import { ATLAS_SIZE, TILE_SIZE } from '../src/textures/TextureUtils';
import type { ChunkWorkerRequest } from '../src/world/ChunkWorker';
import { World } from '../src/world/World';
import { parseSmokeArgs } from '../scripts/smoke-bench.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

function createMockCanvasElement(tag = 'div', capturedPuts?: Array<{ canvas: any; img: any }>) {
  const classes = new Set<string>();
  const listeners = new Map<string, Set<Function>>();
  const children: any[] = [];
  let _textContent = '';

  const el: any = {
    tagName: tag.toUpperCase(),
    width: 16,
    height: 16,
    children,
    value: '',
    disabled: false,
    title: '',
    innerHTML: '',
    style: {},
    lastPutImageData: null as any,
    classList: {
      add: (...names: string[]) => names.forEach((n) => classes.add(n)),
      remove: (...names: string[]) => names.forEach((n) => classes.delete(n)),
      toggle: (name: string, force?: boolean) => {
        if (force === undefined) {
          if (classes.has(name)) {
            classes.delete(name);
            return false;
          }
          classes.add(name);
          return true;
        }
        if (force) classes.add(name);
        else classes.delete(name);
        return force;
      },
      contains: (name: string) => classes.has(name),
    },
    addEventListener(type: string, cb: Function) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(cb);
    },
    dispatchEvent(ev: any) {
      for (const cb of [...(listeners.get(ev.type) || [])]) cb(ev);
      return true;
    },
    appendChild(child: any) {
      children.push(child);
      return child;
    },
    querySelectorAll() {
      return [];
    },
    querySelector() {
      return null;
    },
    getContext() {
      const baseCtx: Record<string, any> = {
        imageSmoothingEnabled: true,
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        globalAlpha: 1,
        font: '10px sans-serif',
        createImageData(w = 16, h = 16) {
          return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
        },
        getImageData(_x = 0, _y = 0, w = 16, h = 16) {
          return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
        },
        putImageData(img: any, dx = 0, dy = 0) {
          if (dx === 0 && dy === 0) {
            el.lastPutImageData = img;
            capturedPuts?.push({ canvas: el, img });
          }
        },
      };
      return new Proxy(baseCtx, {
        get(target, prop) {
          if (prop in target) return target[prop as string];
          return () => {};
        },
      });
    },
  };

  Object.defineProperty(el, 'textContent', {
    get: () => _textContent,
    set: (v: string) => {
      _textContent = String(v);
    },
    enumerable: true,
  });

  return el;
}

async function withMockDomEnv<T>(
  fn: (ctx: {
    marks: string[];
    measures: string[];
    capturedPuts: Array<{ canvas: any; img: any }>;
  }) => T | Promise<T>
): Promise<T> {
  const prevWin = (globalThis as any).window;
  const prevDoc = (globalThis as any).document;
  const prevMark = performance.mark;
  const prevMeasure = performance.measure;

  const marks: string[] = [];
  const measures: string[] = [];
  const capturedPuts: Array<{ canvas: any; img: any }> = [];

  (globalThis as any).window = {
    addEventListener() {},
    setTimeout,
  };
  (globalThis as any).document = {
    activeElement: null,
    fullscreenElement: null,
    addEventListener() {},
    getElementById: () => null,
    createElement: (tag: string) => createMockCanvasElement(tag, capturedPuts),
  };
  (performance as any).mark = (name: string) => {
    marks.push(name);
  };
  (performance as any).measure = (name: string) => {
    measures.push(name);
  };

  try {
    return await fn({ marks, measures, capturedPuts });
  } finally {
    if (prevWin === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = prevWin;
    if (prevDoc === undefined) delete (globalThis as any).document;
    else (globalThis as any).document = prevDoc;
    (performance as any).mark = prevMark;
    (performance as any).measure = prevMeasure;
  }
}

test('N4-2: PbrAtlasBuilder is deterministic, tile-clamped, and bit-for-bit identical to sync TextureAtlas', async () => {
  // 1. Small 64x64 (2x2 tiles) correctness, tile clamping, dirty-tile skip, and determinism
  const S = 64;
  const T = 32;
  const pxCount = S * S;
  const heightBuffer = new Float32Array(pxCount).fill(0.5);
  const roughnessBuffer = new Float32Array(pxCount).fill(0.85);
  const metalnessBuffer = new Float32Array(pxCount).fill(0.0);
  const emissiveBuffer = new Uint8ClampedArray(pxCount * 4);
  const dirtyPbrTiles = new Uint8Array([1, 1, 0, 0]);

  // Tile 1 top-left pixel (gx=32, gy=0): step from height 1.0 at x=32 to 0.0 at x=33, and keep y=1 at 1.0 so dy=0
  // Tile 0 neighbor (gx=31, gy=0) stays at 0.5 -> clamping must keep both tiles isolated
  heightBuffer[32] = 1.0;
  heightBuffer[S + 32] = 1.0;
  heightBuffer[33] = 0.0;
  roughnessBuffer[32] = 0.4;
  metalnessBuffer[32] = 0.8;
  emissiveBuffer[32 * 4] = 120;
  emissiveBuffer[32 * 4 + 1] = 60;
  emissiveBuffer[32 * 4 + 2] = 240;
  emissiveBuffer[32 * 4 + 3] = 255;

  const input: PbrAtlasInput = {
    heightBuffer,
    roughnessBuffer,
    metalnessBuffer,
    emissiveBuffer,
    dirtyPbrTiles,
    atlasSize: S,
    tileSize: T,
  };

  const outA = buildPbrAtlasMaps(input);
  const outB = buildPbrAtlasMaps(input);
  assert.equal(Buffer.compare(Buffer.from(outA.normalData), Buffer.from(outB.normalData)), 0);
  assert.equal(Buffer.compare(Buffer.from(outA.roughnessData), Buffer.from(outB.roughnessData)), 0);
  assert.equal(Buffer.compare(Buffer.from(outA.emissiveData), Buffer.from(outB.emissiveData)), 0);
  assert.equal(Buffer.compare(Buffer.from(outA.metalnessData), Buffer.from(outB.metalnessData)), 0);

  // Tile 0 right edge (gx=31, gy=0) must NOT bleed height=1.0 from tile 1 (gx=32)
  const tile0EdgeIdx = 31 * 4;
  assert.deepEqual(
    Array.from(outA.normalData.subarray(tile0EdgeIdx, tile0EdgeIdx + 4)),
    [128, 128, 255, 128],
    'Tile boundary clamping must prevent cross-tile Sobel normal bleeding'
  );

  // Untouched tile 2 (ox=0, oy=32) keeps flat defaults
  const tile2Idx = 32 * S * 4;
  assert.deepEqual(Array.from(outA.normalData.subarray(tile2Idx, tile2Idx + 4)), [128, 128, 255, 128]);
  assert.deepEqual(Array.from(outA.roughnessData.subarray(tile2Idx, tile2Idx + 4)), [217, 217, 217, 255]);
  assert.deepEqual(Array.from(outA.metalnessData.subarray(tile2Idx, tile2Idx + 4)), [0, 0, 0, 255]);
  assert.deepEqual(Array.from(outA.emissiveData.subarray(tile2Idx, tile2Idx + 4)), [0, 0, 0, 255]);

  // Exact Sobel math at (gx=32, gy=0): hL=1.0 (clamped), hR=0.0 -> dx=3.4, dy=0
  const dx = 3.4;
  const invLen = 1 / Math.sqrt(dx * dx + 1);
  const expNx = ((dx * invLen * 0.5 + 0.5) * 255 + 0.5) | 0;
  const expNz = ((invLen * 0.5 + 0.5) * 255 + 0.5) | 0;
  const t1Idx = 32 * 4;
  assert.deepEqual(Array.from(outA.normalData.subarray(t1Idx, t1Idx + 4)), [expNx, 128, expNz, 255]);
  assert.deepEqual(Array.from(outA.roughnessData.subarray(t1Idx, t1Idx + 4)), [102, 102, 102, 255]);
  assert.deepEqual(Array.from(outA.metalnessData.subarray(t1Idx, t1Idx + 4)), [204, 204, 204, 255]);
  assert.deepEqual(Array.from(outA.emissiveData.subarray(t1Idx, t1Idx + 4)), [120, 60, 240, 255]);

  // 2. Full 512x512 parity between sync TextureAtlas and deferPbr + buildPbrAtlasMaps
  await withMockDomEnv(async () => {
    const syncAtlas = new TextureAtlas();
    const deferredAtlas = new TextureAtlas({ deferPbr: true });

    const normalCanvasDef = (deferredAtlas as any).normalCanvas;
    const roughCanvasDef = (deferredAtlas as any).roughnessCanvas;
    const metalCanvasDef = (deferredAtlas as any).metalnessCanvas;
    assert.equal(normalCanvasDef.width, 1);
    assert.equal(roughCanvasDef.width, 1);
    assert.equal(metalCanvasDef.width, 1);

    const applied = await deferredAtlas.ensurePbrMapsAsync((atlasInput) =>
      Promise.resolve(buildPbrAtlasMaps(atlasInput))
    );
    assert.equal(applied, true);
    assert.equal(normalCanvasDef.width, ATLAS_SIZE);
    assert.equal(roughCanvasDef.width, ATLAS_SIZE);
    assert.equal(metalCanvasDef.width, ATLAS_SIZE);

    for (const key of ['normalCanvas', 'roughnessCanvas', 'emissiveCanvas', 'metalnessCanvas'] as const) {
      const syncImg = (syncAtlas as any)[key].lastPutImageData;
      const defImg = (deferredAtlas as any)[key].lastPutImageData;
      assert.ok(syncImg && defImg, `Missing ImageData for ${key}`);
      assert.equal(syncImg.data.length, ATLAS_SIZE * ATLAS_SIZE * 4);
      assert.equal(
        Buffer.compare(Buffer.from(syncImg.data), Buffer.from(defImg.data)),
        0,
        `${key} pixels from deferred worker PbrAtlasBuilder must match sync TextureAtlas bit-for-bit`
      );
    }
  });
});

test('N4-2: TextureAtlas({ deferPbr: true }) ensurePbrMapsAsync coalesces in-flight calls, supports sync fallback, and emits mc:texture-atlas:pbr', async () => {
  await withMockDomEnv(async ({ marks, measures }) => {
    const atlas = new TextureAtlas({ deferPbr: true });
    assert.equal(atlas.isPbrReady, false);
    assert.deepEqual(measures, ['mc:texture-atlas:albedo', 'mc:texture-atlas']);

    const initialNormalVer = atlas.normalTexture.version;
    const initialRoughVer = atlas.roughnessTexture.version;
    const initialMetalVer = atlas.metalnessTexture.version;
    const initialEmissiveVer = atlas.emissiveTexture.version;

    let workerCalls = 0;
    let resolveOffload!: (buf: ReturnType<typeof buildPbrAtlasMaps>) => void;
    const offload = (input: PbrAtlasInput) => {
      workerCalls++;
      return new Promise<ReturnType<typeof buildPbrAtlasMaps>>((resolve) => {
        resolveOffload = (buf) => resolve(buf);
        // Capture input synchronously; defer resolution to verify coalescing
        queueMicrotask(() => resolveOffload(buildPbrAtlasMaps(input)));
      });
    };

    // Concurrent calls share the same in-flight promise and execute workerFn only once
    const p1 = atlas.ensurePbrMapsAsync(offload);
    const p2 = atlas.ensurePbrMapsAsync(offload);
    assert.equal(workerCalls, 1, 'Duplicate concurrent ensurePbrMapsAsync calls must coalesce');

    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1, true);
    assert.equal(r2, true);
    assert.equal(atlas.isPbrReady, true);
    assert.ok(atlas.normalTexture.version > initialNormalVer);
    assert.ok(atlas.roughnessTexture.version > initialRoughVer);
    assert.ok(atlas.metalnessTexture.version > initialMetalVer);
    assert.ok(atlas.emissiveTexture.version > initialEmissiveVer);
    assert.ok(marks.includes('mc:texture-atlas:pbr:start'));
    assert.ok(marks.includes('mc:texture-atlas:pbr:end'));
    assert.deepEqual(measures, ['mc:texture-atlas:albedo', 'mc:texture-atlas', 'mc:texture-atlas:pbr']);

    // Idempotent once ready
    const r3 = await atlas.ensurePbrMapsAsync(offload);
    assert.equal(r3, false);
    assert.equal(workerCalls, 1);

    // Sync fallbacks: null return, rejected promise, and omitted workerFn
    for (const mode of ['null', 'reject', 'none'] as const) {
      measures.length = 0;
      const fallbackAtlas = new TextureAtlas({ deferPbr: true });
      assert.equal(fallbackAtlas.isPbrReady, false);
      const ok =
        mode === 'null'
          ? await fallbackAtlas.ensurePbrMapsAsync(async () => null)
          : mode === 'reject'
            ? await fallbackAtlas.ensurePbrMapsAsync(async () => {
                throw new Error('Worker offline');
              })
            : await fallbackAtlas.ensurePbrMapsAsync();
      assert.equal(ok, true, `Fallback mode ${mode} must complete PBR synthesis`);
      assert.equal(fallbackAtlas.isPbrReady, true);
      assert.ok(measures.includes('mc:texture-atlas:pbr'));
    }
  });
});

test('N4-2: World.requestExternalAtlasPbr sends buildPbr / handles pbrBuilt cleanly and returns null without workers', async () => {
  const pixelCount = ATLAS_SIZE * ATLAS_SIZE;
  const sampleInput: PbrAtlasInput = {
    heightBuffer: new Float32Array(pixelCount).fill(0.5),
    roughnessBuffer: new Float32Array(pixelCount).fill(0.85),
    metalnessBuffer: new Float32Array(pixelCount).fill(0.0),
    emissiveBuffer: new Uint8ClampedArray(pixelCount * 4),
    dirtyPbrTiles: new Uint8Array(256),
    atlasSize: ATLAS_SIZE,
    tileSize: TILE_SIZE,
  };
  sampleInput.heightBuffer[10] = 0.9;
  sampleInput.dirtyPbrTiles![0] = 1;

  // 1. No-worker fallback returns null cleanly
  const noWorkerWorld = new World(new THREE.Scene(), new TextureAtlas(), 2026, 'flat');
  try {
    assert.equal(noWorkerWorld.hasActiveWorkers(), false);
    const res = await noWorkerWorld.requestExternalAtlasPbr(sampleInput);
    assert.equal(res, null);
  } finally {
    noWorkerWorld.dispose();
  }

  // 2. Fake worker handles buildPbr -> pbrBuilt without detaching caller input buffers
  const posted: Array<{ msg: ChunkWorkerRequest; transfer: Transferable[] }> = [];
  const fakeWorker: any = {
    onmessage: null as ((ev: any) => void) | null,
    onerror: null as ((ev: any) => void) | null,
    postMessage(msg: ChunkWorkerRequest, transfer: Transferable[] = []) {
      posted.push({ msg, transfer });
    },
    terminate() {},
  };

  const workerWorld = new World(new THREE.Scene(), new TextureAtlas(), 2026, 'flat', {
    existingWorkers: [fakeWorker],
  });

  try {
    assert.equal(workerWorld.hasActiveWorkers(), true);
    const pending = workerWorld.requestExternalAtlasPbr(sampleInput);

    assert.equal(posted.length, 1);
    const req = posted[0].msg;
    assert.equal(req.type, 'buildPbr');
    if (req.type !== 'buildPbr') throw new Error('Expected buildPbr request');

    // Input buffers must be cloned so caller retains intact, non-detached typed arrays
    assert.notStrictEqual(req.heightBuffer.buffer, sampleInput.heightBuffer.buffer);
    assert.notStrictEqual(req.roughnessBuffer.buffer, sampleInput.roughnessBuffer.buffer);
    assert.notStrictEqual(req.metalnessBuffer.buffer, sampleInput.metalnessBuffer.buffer);
    assert.notStrictEqual(req.emissiveBuffer.buffer, sampleInput.emissiveBuffer.buffer);
    assert.equal(sampleInput.heightBuffer.length, pixelCount);
    assert.equal(sampleInput.heightBuffer[10], Math.fround(0.9));
    assert.equal(posted[0].transfer.length, 5);

    const built = buildPbrAtlasMaps(req);
    fakeWorker.onmessage!({
      data: {
        type: 'pbrBuilt',
        requestId: req.requestId,
        normalData: built.normalData,
        roughnessData: built.roughnessData,
        emissiveData: built.emissiveData,
        metalnessData: built.metalnessData,
      },
    });

    const result = await pending;
    assert.ok(result);
    assert.equal(Buffer.compare(Buffer.from(result.normalData), Buffer.from(built.normalData)), 0);
    assert.equal(Buffer.compare(Buffer.from(result.roughnessData), Buffer.from(built.roughnessData)), 0);
    assert.equal(Buffer.compare(Buffer.from(result.emissiveData), Buffer.from(built.emissiveData)), 0);
    assert.equal(Buffer.compare(Buffer.from(result.metalnessData), Buffer.from(built.metalnessData)), 0);
    assert.equal(workerWorld.getPendingWorkerWorkCount(), 0);

    // 3. Detaching worker pool cancels in-flight buildPbr request and resolves null cleanly
    const inFlight = workerWorld.requestExternalAtlasPbr(sampleInput);
    const req2 = posted[1].msg;
    assert.equal(req2.type, 'buildPbr');
    const detached = workerWorld.detachWorkerPool();
    assert.equal(detached.length, 1);
    assert.equal(await inFlight, null);
    assert.ok(
      posted.some((p) => p.msg.type === 'cancel' && p.msg.requestIds.includes((req2 as any).requestId)),
      'Detaching worker pool should cancel pending buildPbr request'
    );
  } finally {
    workerWorld.dispose();
  }
});

test('N4-3: scripts/smoke-bench.mjs parseSmokeArgs parses --preset and --e2e and package.json exposes smoke:e2e', () => {
  const defaults = parseSmokeArgs([]);
  assert.deepEqual(defaults, { soak: false, soakMs: 15000 });
  assert.equal((defaults as any).preset, null);
  assert.equal((defaults as any).e2e, false);

  assert.deepEqual(parseSmokeArgs(['--preset=medium']), {
    soak: false,
    soakMs: 15000,
    preset: 'medium',
    e2e: false,
  });

  assert.deepEqual(parseSmokeArgs(['--preset=CINEMATIC', '--e2e']), {
    soak: false,
    soakMs: 15000,
    preset: 'cinematic',
    e2e: true,
  });

  for (const tier of ['potato', 'low', 'medium', 'high', 'ultra', 'cinematic'] as const) {
    assert.equal((parseSmokeArgs([`--preset=${tier}`]) as any).preset, tier);
  }

  // Invalid presets are ignored cleanly
  const invalidPreset = parseSmokeArgs(['--preset=mythic', '--e2e']);
  assert.deepEqual(invalidPreset, {
    soak: false,
    soakMs: 15000,
    preset: null,
    e2e: true,
  });

  assert.deepEqual(parseSmokeArgs(['--soak', '--soak-ms=8000', '--preset=high', '--e2e']), {
    soak: true,
    soakMs: 8000,
    preset: 'high',
    e2e: true,
  });

  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts['smoke:e2e'], 'node scripts/smoke-bench.mjs --preset=medium --e2e');
});

test('N4-1: dist/ bundle meets < 380 KB total Brotli budget, shared world-core chunk, < 20 KB boot shell, and stamped SW when built', (t) => {
  const distDir = path.join(REPO_ROOT, 'dist');
  const assetsDir = path.join(distDir, 'assets');
  if (!fs.existsSync(assetsDir)) {
    t.skip('dist/assets does not exist yet (tested post-build in verifier)');
    return;
  }

  const assetFiles = fs.readdirSync(assetsDir);
  const indexChunks = assetFiles.filter((f) => /^index-.*\.js$/.test(f));
  assert.ok(indexChunks.length >= 1, 'Expected at least one dist/assets/index-*.js chunk');
  for (const file of indexChunks) {
    const brBytes = fs.statSync(path.join(assetsDir, `${file}.br`)).size;
    assert.ok(brBytes > 0 && brBytes < 20 * 1024, `${file} Brotli size ${brBytes} must be < 20 KB`);
  }

  const gameEngineChunks = assetFiles.filter((f) => /^GameEngine-.*\.js$/.test(f));
  assert.equal(gameEngineChunks.length, 1, `Expected 1 GameEngine-*.js chunk, got ${gameEngineChunks.length}`);

  const worldCoreChunks = assetFiles.filter((f) => /^world-core-.*\.js$/.test(f));
  assert.ok(worldCoreChunks.length >= 1, 'Expected shared world-core-*.js chunk');

  const swPath = path.join(distDir, 'sw.js');
  assert.ok(fs.existsSync(swPath), 'dist/sw.js must exist');
  assert.equal(fs.readFileSync(swPath, 'utf8').includes('__MC_WEB_CACHE_VERSION__'), false);
  assert.ok(fs.existsSync(path.join(distDir, '_headers')), 'dist/_headers must exist');

  let totalBr = 0;
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.br')) totalBr += fs.statSync(full).size;
    }
  };
  walk(distDir);
  assert.ok(totalBr > 0 && totalBr < 380 * 1024, `Total dist/ .br size ${totalBr} bytes must be < 380 KB`);
});
