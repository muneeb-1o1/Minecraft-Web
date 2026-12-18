import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';

import { AdaptiveFpsGuardian } from '../src/config/GraphicsSettings';
import { RTXPipeline } from '../src/shaders/RTXPipeline';
import { OptionsManager } from '../src/ui/Options';
import { Controls } from '../src/player/Controls';
import { Player } from '../src/player/Player';
import { SoundManager } from '../src/audio/SoundManager';
import { DayNightCycle } from '../src/gameplay/DayNightCycle';
import { TextureAtlas } from '../src/textures/TextureAtlas';
import { Block } from '../src/world/BlockTypes';
import { meshChunkSections, type ChunkSectionsMeshResult } from '../src/world/ChunkMesher';
import type { ChunkWorkerRequest, ChunkWorkerResponse } from '../src/world/ChunkWorker';
import { TerrainGenerator } from '../src/world/TerrainGenerator';
import {
  MAX_SECTION_UPLOADS_PER_FRAME,
  MAX_UPLOAD_MS_PER_FRAME,
  World,
} from '../src/world/World';
import {
  DistantLodManager,
  LOD_SCAN_COOLDOWN_SEC,
  MAX_LOD_TILE_APPLIES_PER_FRAME,
  MAX_LOD_TILE_UNLOADS_PER_FRAME,
  MAX_LOD_WORKER_DISPATCHES_PER_FRAME,
  buildLodTileBuffers,
  type LodTileBuffers,
} from '../src/world/DistantLodManager';
import {
  DEFAULT_MAX_AI_UPDATES_PER_TICK,
  MobManager,
  computeMobAnimLodStride,
} from '../src/entities/MobManager';
import { MobType } from '../src/entities/Mob';
import { RenderBackend } from '../src/render/RenderBackend';
import { DebugScreen } from '../src/ui/DebugScreen';
import { evaluateSoakMetrics, parseSmokeArgs } from '../scripts/smoke-bench.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

function createMockElement(tag = 'div') {
  const classes = new Set<string>();
  const listeners = new Map<string, Set<Function>>();
  const children: any[] = [];
  const styleProps = new Map<string, string>();
  const dataset: Record<string, string> = {};
  let _textContent = '';

  const el: any = {
    tagName: tag.toUpperCase(),
    width: 16,
    height: 16,
    children,
    dataset,
    value: '',
    type: '',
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
    style: {
      setProperty: (k: string, v: string) => styleProps.set(k, v),
      getPropertyValue: (k: string) => styleProps.get(k) || '',
    },
    addEventListener(type: string, cb: Function) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(cb);
    },
    removeEventListener(type: string, cb: Function) {
      listeners.get(type)?.delete(cb);
    },
    dispatchEvent(ev: any) {
      for (const cb of [...(listeners.get(ev.type) || [])]) cb(ev);
      return true;
    },
    click() {
      el.dispatchEvent({ type: 'click', stopPropagation() {}, preventDefault() {} });
    },
    appendChild(child: any) {
      children.push(child);
      return child;
    },
    replaceChildren(...nodes: any[]) {
      children.length = 0;
      children.push(...nodes);
    },
    getContext() {
      const baseCtx: Record<string, any> = {
        imageSmoothingEnabled: true,
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        globalAlpha: 1,
        createImageData(w = 16, h = 16) {
          return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
        },
        getImageData(_x = 0, _y = 0, w = 16, h = 16) {
          return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
        },
      };
      return new Proxy(baseCtx, {
        get(target, prop) {
          if (prop in target) return target[prop as string];
          return () => {};
        },
      });
    },
    toDataURL() {
      return 'data:image/png;base64,';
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

function withDomEnv<T>(
  domById: Record<string, any>,
  fn: (ctx: { doc: any; win: any; canvas: any }) => T
): T {
  const prevWin = (globalThis as any).window;
  const prevDoc = (globalThis as any).document;
  const prevNav = (globalThis as any).navigator;

  const winListeners = new Map<string, Set<Function>>();
  const docListeners = new Map<string, Set<Function>>();
  const canvas = createMockElement('canvas');
  canvas.focus = () => {};

  const win: any = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    screen: { width: 1920, height: 1080 },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener(type: string, cb: Function) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type)!.add(cb);
    },
    removeEventListener(type: string, cb: Function) {
      winListeners.get(type)?.delete(cb);
    },
  };

  const doc: any = {
    activeElement: null,
    fullscreenElement: null,
    pointerLockElement: null,
    body: createMockElement('body'),
    documentElement: createMockElement('html'),
    getElementById: (id: string) => domById[id] ?? null,
    querySelector: () => null,
    createElement: (tag: string) => createMockElement(tag),
    addEventListener(type: string, cb: Function) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type)!.add(cb);
    },
    removeEventListener(type: string, cb: Function) {
      docListeners.get(type)?.delete(cb);
    },
  };

  (globalThis as any).window = win;
  (globalThis as any).document = doc;
  Object.defineProperty(globalThis, 'navigator', {
    value: { maxTouchPoints: 0, getGamepads: () => [] },
    configurable: true,
  });

  try {
    return fn({ doc, win, canvas });
  } finally {
    if (prevWin === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = prevWin;
    if (prevDoc === undefined) delete (globalThis as any).document;
    else (globalThis as any).document = prevDoc;
    if (prevNav === undefined) delete (globalThis as any).navigator;
    else Object.defineProperty(globalThis, 'navigator', { value: prevNav, configurable: true });
  }
}

test('N8-1: AdaptiveFpsGuardian records early rolling p95 stats, steps multi-axis quality tiers before renderScale, recovers cleanly, and honors 30 FPS targetFps', () => {
  const guardian = new AdaptiveFpsGuardian();
  guardian.configure('high', 1.0);

  // Initial state is tier 0 with full multipliers
  const initial = guardian.getQualityState();
  assert.deepEqual(initial, {
    tier: 0,
    ssrStepsScale: 1.0,
    cloudStepsScale: 1.0,
    shadowResScale: 1.0,
    cutoutShadowsAllowed: true,
    halfResAtmosphere: false,
    renderScale: 1.0,
  });

  // Captures frame times even during the initial 2.5s startup/vista warmup window
  for (let i = 0; i < 100; i++) {
    const res = guardian.recordAdaptiveFrame(0.016); // 16ms (1.6s total)
    assert.equal(res.qualityChanged, false);
    assert.equal(res.renderScale, null);
  }
  const earlyStats = guardian.getFrameTimeStats();
  assert.equal(earlyStats.sampleCount, 100);
  assert.ok(Math.abs(earlyStats.avgFrameMs - 16) < 0.05);
  assert.ok(Math.abs(earlyStats.p95FrameMs - 16) < 0.05);
  assert.ok(Math.abs(earlyStats.maxFrameMs - 16) < 0.05);

  // Cross 2.0s observation with >26ms p95 spikes while still inside 2.5s warmup -> steps tier 0 -> 1 early
  let tier1Res = guardian.recordAdaptiveFrame(0.04);
  for (let i = 0; i < 20 && !tier1Res.qualityChanged; i++) {
    tier1Res = guardian.recordAdaptiveFrame(0.04);
  }
  assert.equal(tier1Res.qualityChanged, true);
  assert.equal(tier1Res.renderScale, null, 'Tier 0 -> 1 must step shader axes before dropping renderScale');
  assert.deepEqual(tier1Res.state, {
    tier: 1,
    ssrStepsScale: 0.5,
    cloudStepsScale: 0.5,
    shadowResScale: 1.0,
    cutoutShadowsAllowed: true,
    halfResAtmosphere: true,
    renderScale: 1.0,
  });

  // Sustained low FPS (20 FPS = 0.05s) steps tier 1 -> 2 and drops renderScale down toward HIGH_TIER_MIN_SCALE (0.75)
  let sawTier2 = false;
  for (let i = 0; i < 240; i++) {
    const res = guardian.recordAdaptiveFrame(0.05);
    if (res.state.tier === 2) {
      sawTier2 = true;
    }
  }
  assert.equal(sawTier2, true, 'Sustained low FPS must step down to tier 2');
  const tier2State = guardian.getQualityState();
  assert.deepEqual(
    {
      tier: tier2State.tier,
      ssrStepsScale: tier2State.ssrStepsScale,
      cloudStepsScale: tier2State.cloudStepsScale,
      shadowResScale: tier2State.shadowResScale,
      cutoutShadowsAllowed: tier2State.cutoutShadowsAllowed,
      halfResAtmosphere: tier2State.halfResAtmosphere,
    },
    {
      tier: 2,
      ssrStepsScale: 0,
      cloudStepsScale: 0.5,
      shadowResScale: 0.5,
      cutoutShadowsAllowed: false,
      halfResAtmosphere: true,
    }
  );
  assert.ok(
    tier2State.renderScale >= AdaptiveFpsGuardian.HIGH_TIER_MIN_SCALE &&
      tier2State.renderScale <= AdaptiveFpsGuardian.HIGH_TIER_MIN_SCALE + 0.015,
    `Expected high-tier renderScale near ${AdaptiveFpsGuardian.HIGH_TIER_MIN_SCALE}, got ${tier2State.renderScale}`
  );

  // Sustained recovery (>= 57 FPS and p95 <= 26ms) restores both renderScale and tier 2 -> 1 -> 0
  for (let i = 0; i < 2200; i++) {
    guardian.recordAdaptiveFrame(0.015);
  }
  const recovered = guardian.getQualityState();
  assert.equal(recovered.tier, 0);
  assert.equal(recovered.ssrStepsScale, 1.0);
  assert.equal(recovered.cloudStepsScale, 1.0);
  assert.equal(recovered.shadowResScale, 1.0);
  assert.equal(recovered.cutoutShadowsAllowed, true);
  assert.equal(recovered.halfResAtmosphere, false);
  assert.equal(recovered.renderScale, 1.0);

  // Battery Saver 30 FPS mode scales thresholds proportionally so steady 30 FPS (33.3ms) does NOT downgrade
  guardian.configure('medium', 1.0);
  guardian.setTargetFps(30);
  for (let i = 0; i < 300; i++) {
    const res = guardian.recordAdaptiveFrame(1 / 30);
    assert.equal(res.qualityChanged, false, 'Steady 30 FPS must not trigger tier degradation when targetFps=30');
    assert.equal(res.renderScale, null, 'Steady 30 FPS must not drop renderScale when targetFps=30');
  }
  assert.equal(guardian.getQualityState().tier, 0);
  assert.equal(guardian.getCurrentScale(), 1.0);

  // Manual override resets tier to 0 and locks scale; cinematic remains inactive
  guardian.setManualOverride(true, 0.9);
  assert.equal(guardian.isActive(), false);
  assert.equal(guardian.getQualityState().tier, 0);
  assert.equal(guardian.getCurrentScale(), 0.9);

  guardian.configure('cinematic', 1.0);
  assert.equal(guardian.isActive(), false);
  for (let i = 0; i < 200; i++) {
    assert.equal(guardian.recordFrame(0.05), null);
  }
});

test('N8-1: RTXPipeline dynamic adaptive quality hooks adjust SSR, half-res atmosphere, SSAO, and bloom without disposal', () => {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(75, 16 / 9, 0.1, 1000);
  const mockRenderer = {
    capabilities: { isWebGL2: false },
    toneMapping: THREE.ACESFilmicToneMapping,
    toneMappingExposure: 1.0,
    getSize: (v: THREE.Vector2) => v.set(1280, 720),
    getPixelRatio: () => 1,
    setSize: () => {},
    render: () => {},
  };

  const pipe = new RTXPipeline(mockRenderer as any, scene, camera);
  try {
    pipe.setGraphicsPreset('high');
    const baseComposer = pipe.composer;
    const baseSsao = pipe.atmospherePass!.uniforms.ssaoStrength.value;
    const baseBloom = pipe.bloomPass!.strength;
    assert.ok(baseSsao > 0);
    assert.ok(baseBloom > 0);

    pipe.setAdaptiveQuality({
      ssrEnabled: false,
      ssaoScale: 0.5,
      bloomRate: 0.5,
      halfResScale: 0.6,
    });
    assert.strictEqual(pipe.composer, baseComposer, 'Adaptive quality updates must not recreate composer');
    assert.equal(pipe.renderPass!.ssrActive, false);
    assert.ok(Math.abs(pipe.atmospherePass!.halfResScale - 0.6) < 1e-4);
    assert.ok(Math.abs(pipe.atmospherePass!.uniforms.ssaoStrength.value - baseSsao * 0.5) < 1e-4);
    assert.ok(Math.abs(pipe.bloomPass!.strength - baseBloom * 0.5) < 1e-4);
    assert.equal(pipe.bloomPass!.enabled, true);

    pipe.setAdaptiveQuality({ bloomRate: 0, ssaoScale: 0, halfResScale: 0.1 });
    assert.equal(pipe.bloomPass!.enabled, false);
    assert.equal(pipe.atmospherePass!.halfResScale, 0.35, 'halfResScale must clamp at 0.35 floor');
    assert.deepEqual(pipe.getAdaptiveQuality(), {
      ssrEnabled: false,
      ssaoScale: 0,
      bloomRate: 0,
      halfResScale: 0.35,
    });
  } finally {
    pipe.dispose();
  }
});

test('N8-1: Battery Saver (30 FPS) toggle and targetFps roundtrip in OptionsManager + boot-shell/GameEngine invariants', () => {
  const batterySaverBtn = createMockElement('button');
  const resetOptionsBtn = createMockElement('button');
  const fpsPill = createMockElement('div');
  const domById = {
    'battery-saver-btn': batterySaverBtn,
    'reset-options-btn': resetOptionsBtn,
    'fps-pill': fpsPill,
  };

  const atlas = new TextureAtlas();
  const sounds = new SoundManager();
  const scene = new THREE.Scene();
  const dayNight = new DayNightCycle(scene);

  withDomEnv(domById, ({ canvas }) => {
    const world = new World(scene, atlas, 2026, 'flat');
    const controls = new Controls(canvas);
    const cam = new THREE.PerspectiveCamera(75, 16 / 9, 0.1, 1000);
    const player = new Player(cam, controls, world, sounds, atlas);
    const debug = new DebugScreen(player, world);
    const observedTargetFps: number[] = [];

    try {
      const options = new OptionsManager(player, world, sounds, dayNight, debug, {
        applyResolution: () => ({ width: 1280, height: 720 }),
        setGraphicsPreset: () => {},
        setExposure: () => {},
        setToneMapping: () => {},
        setTargetFps: (fps) => {
          observedTargetFps.push(fps);
        },
        toggleFullscreen: () => {},
        toggleGodRays: () => false,
        toggleBloom: () => false,
      });

      assert.equal(options.currentTargetFps, 0, 'Desktop default must stay uncapped (targetFps = 0)');
      assert.equal(batterySaverBtn.textContent, 'Battery Saver (30 FPS): OFF');

      // Toggle Battery Saver ON -> targetFps = 30
      batterySaverBtn.click();
      assert.equal(options.currentTargetFps, 30);
      assert.equal(batterySaverBtn.textContent, 'Battery Saver (30 FPS): ON');
      assert.equal(observedTargetFps[observedTargetFps.length - 1], 30);
      assert.equal(options.getSettingsState().targetFps, 30);

      // Export JSON, reset to 0, and import back to 30
      const exported = options.exportSettingsJson();
      assert.equal(JSON.parse(exported).settings.targetFps, 30);

      resetOptionsBtn.click();
      assert.equal(options.currentTargetFps, 0);
      assert.equal(batterySaverBtn.textContent, 'Battery Saver (30 FPS): OFF');
      assert.equal(observedTargetFps[observedTargetFps.length - 1], 0);

      const res = options.importSettingsJson(exported);
      assert.equal(res.ok, true);
      assert.equal(options.currentTargetFps, 30);
      assert.equal(batterySaverBtn.textContent, 'Battery Saver (30 FPS): ON');
      assert.equal(observedTargetFps[observedTargetFps.length - 1], 30);

      // Toggle Battery Saver OFF -> targetFps = 0
      batterySaverBtn.click();
      assert.equal(options.currentTargetFps, 0);
      assert.equal(batterySaverBtn.textContent, 'Battery Saver (30 FPS): OFF');
    } finally {
      controls.dispose();
      world.dispose();
    }
  });

  const indexHtml = fs.readFileSync(path.join(REPO_ROOT, 'index.html'), 'utf8');
  assert.ok(indexHtml.includes('id="battery-saver-btn"'), 'index.html must include #battery-saver-btn');

  const engineSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'GameEngine.ts'), 'utf8');
  assert.equal(/\bimport\s*\(/.test(engineSrc), false, 'GameEngine.ts must contain 0 dynamic import() calls');
  assert.ok(engineSrc.includes('getAdaptiveQualityState'));
  assert.ok(engineSrc.includes('getAdaptiveFrameTimeStats'));
});

test('N8-2: World paces ready mesh uploads by section count & ms budget with urgent starvation guard and adaptive SSR steps', () => {
  assert.equal(MAX_SECTION_UPLOADS_PER_FRAME, 10);
  assert.equal(MAX_UPLOAD_MS_PER_FRAME, 2.5);

  const prevWorker = (globalThis as any).Worker;
  const createdWorkers: Array<{
    onmessage: ((ev: { data: ChunkWorkerResponse }) => void) | null;
    posted: ChunkWorkerRequest[];
  }> = [];

  class FakeWorker {
    public onmessage: ((ev: { data: ChunkWorkerResponse }) => void) | null = null;
    public onerror: ((ev: any) => void) | null = null;
    public posted: ChunkWorkerRequest[] = [];

    constructor() {
      createdWorkers.push(this);
    }

    postMessage(msg: ChunkWorkerRequest) {
      this.posted.push(msg);
    }

    terminate() {}
  }

  try {
    (globalThis as any).Worker = FakeWorker;
    const scene = new THREE.Scene();
    const world = new World(scene, new TextureAtlas(), 2026, 'flat');

    const flushFakeMeshResponses = () => {
      for (const w of createdWorkers) {
        while (w.posted.length > 0) {
          const req = w.posted.shift()!;
          if (req.type !== 'meshSections') continue;
          const sectionsResult: ChunkSectionsMeshResult = meshChunkSections(
            req.cx,
            req.cz,
            req.data,
            req.light,
            req.biomes,
            req.neighbors,
            { smoothLighting: req.smoothLighting, rgbLight: req.rgbLight },
            req.sectionMask
          );
          w.onmessage?.({
            data: {
              type: 'meshedSections',
              requestId: req.requestId,
              cx: req.cx,
              cz: req.cz,
              meshVersion: req.meshVersion,
              sectionsResult,
              light: req.light,
              rgbLight: req.rgbLight ?? new Uint16Array(0),
            },
          });
        }
      }
    };

    try {
      // Adaptive SSR uniform wiring
      world.setAdaptiveSsrSteps(8);
      assert.equal(world.waterUniforms.uSsrSteps.value, 8);
      assert.equal(world.terrainUniforms.uSsrSteps.value, 8);
      assert.equal(world.waterUniforms.uSsrEnabled.value, 1);
      assert.equal(world.terrainUniforms.uSsrEnabled.value, 1);
      world.setAdaptiveSsrSteps(0);
      assert.equal(world.waterUniforms.uSsrSteps.value, 0);
      assert.equal(world.terrainUniforms.uSsrSteps.value, 0);
      assert.equal(world.waterUniforms.uSsrEnabled.value, 0);
      assert.equal(world.terrainUniforms.uSsrEnabled.value, 0);

      // Prepare 3 chunks each spanning 4 non-empty vertical sections (y = 4, 20, 36, 52)
      const coords: Array<[number, number]> = [
        [0, 0],
        [1, 0],
        [2, 0],
      ];
      for (const [cx, cz] of coords) {
        const chunk = world.getOrCreateChunk(cx, cz);
        for (const y of [20, 36, 52]) {
          chunk.setBlock(8, y, 8, Block.STONE);
        }
        chunk.markAllSectionsDirty();
        world.enqueueChunkMesh(chunk);
      }

      // Dispatch all 3 mesh requests to FakeWorkers without flushing yet
      world.updateAroundPlayer(8, 8, 0.016);
      const meshDispatches = createdWorkers
        .flatMap((w) => w.posted)
        .filter((r) => r.type === 'meshSections');
      assert.equal(meshDispatches.length, 3);
      flushFakeMeshResponses();

      // Section-count pacing: cap at 5 sections per frame -> chunk 1 (4 sections) mounts, chunk 2 (+4 > 5) waits
      const stats1 = world.flushReadyMeshes(0, 0, { maxSectionUploads: 5, maxUploadMs: 100 });
      assert.equal(stats1.chunksMountedLastFrame, 1);
      assert.equal(stats1.sectionUploadsLastFrame, 4);
      assert.equal(stats1.readyQueueRemaining, 2);
      assert.equal(stats1.budgetExhaustedCount, 1);

      const perf = world.getPerfStats();
      assert.equal(perf.sectionUploadsLastFrame, 4);
      assert.equal(typeof perf.uploadMsLastFrame, 'number');

      // Drain remaining 2 chunks across subsequent frames
      const stats2 = world.flushReadyMeshes(0, 0, { maxSectionUploads: 5, maxUploadMs: 100 });
      assert.equal(stats2.chunksMountedLastFrame, 1);
      assert.equal(stats2.readyQueueRemaining, 1);

      const stats3 = world.flushReadyMeshes(0, 0, { maxSectionUploads: 5, maxUploadMs: 100 });
      assert.equal(stats3.chunksMountedLastFrame, 1);
      assert.equal(stats3.readyQueueRemaining, 0);

      // Starvation guard: a priority/unmounted chunk with 4 sections still mounts even under tight budget (maxSections=2, maxUploadMs=0)
      const urgentChunk = world.getOrCreateChunk(3, 0);
      for (const y of [20, 36, 52]) {
        urgentChunk.setBlock(4, y, 4, Block.OAK_PLANKS);
      }
      urgentChunk.markAllSectionsDirty();
      world.enqueuePriorityMesh(urgentChunk);
      world.updateAroundPlayer(8, 8, 0.016);
      flushFakeMeshResponses();

      const urgentStats = world.flushReadyMeshes(0, 0, { maxSectionUploads: 2, maxUploadMs: 0 });
      assert.equal(urgentStats.chunksMountedLastFrame, 1, 'Priority/unmounted chunk must not starve');
      assert.equal(urgentStats.sectionUploadsLastFrame, 4);
      assert.equal(urgentChunk.hasMountedMesh(), true);

      // Non-urgent already-mounted chunk respects zero budget when mounted === 0 && !isUrgent
      urgentChunk.setBlock(4, 20, 4, Block.STONE);
      world.enqueueChunkMesh(urgentChunk);
      world.updateAroundPlayer(8, 8, 0.016);
      flushFakeMeshResponses();
      const nonUrgentZero = world.flushReadyMeshes(0, 0, { maxSectionUploads: 0, maxUploadMs: 100 });
      assert.equal(nonUrgentZero.chunksMountedLastFrame, 0);
      assert.equal(nonUrgentZero.readyQueueRemaining, 1);
      world.flushReadyMeshes(0, 0, { maxSectionUploads: 10, maxUploadMs: 100 });

      // Millisecond upload budget: simulate 2ms per upload step with maxUploadMs = 1.5ms
      for (const [cx, cz] of coords) {
        const c = world.getChunk(cx, cz)!;
        c.setBlock(8, 20, 8, Block.GLASS);
        c.markAllSectionsDirty();
        world.enqueueChunkMesh(c);
      }
      world.updateAroundPlayer(8, 8, 0.016);
      flushFakeMeshResponses();

      const origNow = performance.now.bind(performance);
      let fakeClock = 1000;
      (performance as any).now = () => {
        const val = fakeClock;
        fakeClock += 2.0;
        return val;
      };
      try {
        const msLimited = world.flushReadyMeshes(0, 0, { maxSectionUploads: 50, maxUploadMs: 1.5 });
        assert.equal(msLimited.chunksMountedLastFrame, 1, 'Elapsed ms budget must halt additional uploads after 1st chunk');
        assert.equal(msLimited.readyQueueRemaining, 2);
      } finally {
        (performance as any).now = origNow;
      }
    } finally {
      world.dispose();
    }
  } finally {
    if (prevWorker === undefined) delete (globalThis as any).Worker;
    else (globalThis as any).Worker = prevWorker;
  }
});

test('N8-2: DistantLodManager paces worker dispatches, buffered mounts, sync fallback, and out-of-range unloads', () => {
  assert.equal(MAX_LOD_TILE_APPLIES_PER_FRAME, 1);
  assert.equal(MAX_LOD_WORKER_DISPATCHES_PER_FRAME, 2);
  assert.equal(MAX_LOD_TILE_UNLOADS_PER_FRAME, 4);
  assert.equal(LOD_SCAN_COOLDOWN_SEC, 0.25);

  const scene = new THREE.Scene();
  const generator = new TerrainGenerator(2026, 'flat');
  const lod = new DistantLodManager(scene);
  lod.lodRadiusChunks = 16;

  try {
    const dispatched: Array<[number, number]> = [];
    lod.updateAroundPlayer(0, 0, 4, generator, 'overworld', 0.016, (tx, tz) => {
      dispatched.push([tx, tz]);
      return true;
    });
    const firstStats = lod.getPacingStats();
    assert.equal(firstStats.dispatchesLastFrame, MAX_LOD_WORKER_DISPATCHES_PER_FRAME);
    assert.equal(dispatched.length, 2);
    assert.ok(firstStats.queuedCount > 0);
    assert.equal(firstStats.appliesLastFrame, 0);

    // Enqueue 3 buffered tiles and ensure only 1 mounts per frame
    const readyBufs: LodTileBuffers[] = [
      buildLodTileBuffers(0, 0, generator),
      buildLodTileBuffers(1, 0, generator),
      buildLodTileBuffers(0, 1, generator),
    ];
    for (const buf of readyBufs) {
      lod.enqueueReadyTileBuffers(buf);
    }
    assert.equal(lod.getPacingStats().readyCount, 3);

    lod.updateAroundPlayer(0, 0, 4, generator, 'overworld', 0.016, (tx, tz) => {
      dispatched.push([tx, tz]);
      return true;
    });
    const applyStats1 = lod.getPacingStats();
    assert.equal(applyStats1.appliesLastFrame, 1);
    assert.equal(applyStats1.readyCount, 2);
    assert.equal(lod.getActiveTileCount(), 1);

    lod.updateAroundPlayer(0, 0, 4, generator, 'overworld', 0.016, () => true);
    lod.updateAroundPlayer(0, 0, 4, generator, 'overworld', 0.016, () => true);
    assert.equal(lod.getActiveTileCount(), 3);
    assert.equal(lod.getPacingStats().readyCount, 0);

    // Add 3 more tiles (total 6) and jump far away -> unload caps at <= 4 tiles per frame
    for (const [tx, tz] of [
      [-1, 0],
      [0, -1],
      [-1, -1],
    ]) {
      lod.applyTileBuffers(buildLodTileBuffers(tx, tz, generator));
    }
    assert.equal(lod.getActiveTileCount(), 6);

    lod.updateAroundPlayer(20000, 20000, 4, generator, 'overworld', 0.5, () => true);
    const unloadStats1 = lod.getPacingStats();
    assert.equal(unloadStats1.unloadsLastFrame, 4, 'Tile unloads must be sliced to <= 4 per frame');
    assert.equal(lod.getActiveTileCount(), 2);

    lod.updateAroundPlayer(20000, 20000, 4, generator, 'overworld', 0.016, () => true);
    const unloadStats2 = lod.getPacingStats();
    assert.equal(unloadStats2.unloadsLastFrame, 2);
    assert.equal(lod.getActiveTileCount(), 0);

    // Sync fallback path (no worker callback) mounts at most 1 tile per frame
    lod.clear();
    lod.updateAroundPlayer(0, 0, 4, generator, 'overworld', 0.016);
    assert.equal(lod.getPacingStats().appliesLastFrame, 1);
    assert.equal(lod.getActiveTileCount(), 1);
  } finally {
    lod.dispose();
  }
});

test('N8-2: MobManager preserves computeMobAnimLodStride, staggers distant visual updates with dt carry, and caps AI updates per tick', () => {
  assert.equal(DEFAULT_MAX_AI_UPDATES_PER_TICK, 12);
  assert.equal(computeMobAnimLodStride(0), 1);
  assert.equal(computeMobAnimLodStride(24 * 24), 1);
  assert.equal(computeMobAnimLodStride(25 * 25), 2);
  assert.equal(computeMobAnimLodStride(42 * 42), 2);
  assert.equal(computeMobAnimLodStride(43 * 43), 4);
  assert.equal(computeMobAnimLodStride(60 * 60), 4);

  const scene = new THREE.Scene();
  const world = new World(scene, new TextureAtlas(), 2026, 'flat');
  const sounds = new SoundManager();
  const mgr = new MobManager(scene, world, sounds);
  const dayNight = new DayNightCycle(scene);

  try {
    world.generateImmediateSpawnArea(0, 0);
    const playerPos = new THREE.Vector3(0, 10, 0);

    const closeMob = mgr.spawnMob(MobType.COW, 6, 10, 0);       // dist 6 -> stride 1
    const midA = mgr.spawnMob(MobType.SHEEP, 30, 10, 0);        // dist 30 -> stride 2
    const midB = mgr.spawnMob(MobType.PIG, -30, 10, 0);         // dist 30 -> stride 2 (adjacent id)
    const farA = mgr.spawnMob(MobType.ZOMBIE, 48, 10, 0);       // dist 48 -> stride 4
    const farHurt = mgr.spawnMob(MobType.SKELETON, -48, 10, 0); // hurt -> always syncs
    farHurt.hurtTimer = 0.5;

    const tracked = [closeMob, midA, midB, farA, farHurt];
    const visualCalls = new Map<number, number[]>();
    const aiCalls = new Map<number, number>();
    for (const m of tracked) {
      visualCalls.set(m.id, []);
      aiCalls.set(m.id, 0);
      const origSync = m.syncVisuals.bind(m);
      m.syncVisuals = (alpha: number, dt: number, animate?: boolean) => {
        visualCalls.get(m.id)!.push(dt);
        origSync(alpha, dt, animate);
      };
      const origUpdate = m.update.bind(m);
      m.update = (...args: Parameters<typeof m.update>) => {
        aiCalls.set(m.id, (aiCalls.get(m.id) ?? 0) + 1);
        origUpdate(...args);
      };
    }

    // 4 visual frames at 16ms each
    for (let f = 0; f < 4; f++) {
      mgr.syncVisuals(0.5, 0.016, playerPos);
    }

    assert.equal(visualCalls.get(closeMob.id)!.length, 4, 'Close mob (stride=1) must sync every frame');
    assert.equal(visualCalls.get(farHurt.id)!.length, 4, 'Hurt distant mob must sync every frame');
    assert.equal(visualCalls.get(midA.id)!.length, 2, 'Mid-distance mob (stride=2) must sync on half the frames');
    assert.equal(visualCalls.get(midB.id)!.length, 2, 'Mid-distance mob (stride=2) must stagger across opposite parity');
    assert.equal(visualCalls.get(farA.id)!.length, 1, 'Far mob (stride=4) must sync once per 4 frames');
    const farDtSum = visualCalls.get(farA.id)!.reduce((a, b) => a + b, 0);
    assert.ok(farDtSum >= 0.016 && farDtSum <= 0.065, 'Carried visual dt must accumulate cleanly');

    const vStats = mgr.getPacingStats();
    assert.equal(vStats.totalMobs, 5);
    assert.equal(vStats.visualUpdatesLastFrame + vStats.visualSkippedLastFrame, 5);

    // AI pacing cap: cap at 3 updates across 5 mobs -> close + hurt get priority, far mobs get capped/staggered
    mgr.maxAiUpdatesPerTick = 3;
    mgr.stepSimulation(0.05, playerPos, dayNight, 0, true);
    const aiStats = mgr.getPacingStats();
    assert.equal(aiStats.aiUpdatesLastTick, 3);
    assert.equal(aiStats.aiSkippedLastTick, 2);
    assert.equal(aiCalls.get(closeMob.id), 1, 'Close mob must receive AI priority');
    assert.equal(aiCalls.get(farHurt.id), 1, 'Hurt mob must receive AI priority');
  } finally {
    mgr.dispose();
    dayNight.dispose();
    world.dispose();
  }
});

test('N8-3: RenderBackend.getInfo exposes programs and DebugScreen.getPerfSnapshot computes live p95FrameMs & programs', () => {
  const infoWithPrograms = RenderBackend.prototype.getInfo.call({
    renderer: {
      info: {
        render: { calls: 77, triangles: 32322 },
        memory: { geometries: 120, textures: 18 },
        programs: new Array(25),
      },
    },
  });
  assert.deepEqual(infoWithPrograms, {
    calls: 77,
    triangles: 32322,
    geometries: 120,
    textures: 18,
    programs: 25,
  });

  const infoWithoutPrograms = RenderBackend.prototype.getInfo.call({
    renderer: {
      info: {
        render: { calls: 3, triangles: 90 },
        memory: { geometries: 2, textures: 1 },
      },
    },
  });
  assert.equal(infoWithoutPrograms.programs, 0);

  withDomEnv({}, ({ canvas }) => {
    const scene = new THREE.Scene();
    const world = new World(scene, new TextureAtlas(), 2026, 'flat');
    const controls = new Controls(canvas);
    const player = new Player(
      new THREE.PerspectiveCamera(75, 16 / 9, 0.1, 1000),
      controls,
      world,
      new SoundManager(),
      world.atlas
    );
    const debug = new DebugScreen(player, world);

    try {
      debug.renderer = {
        info: {
          render: { calls: 64, triangles: 19200 },
          memory: { geometries: 42, textures: 12 },
          programs: new Array(17),
        },
      } as any;

      for (let i = 0; i < 95; i++) {
        debug.recordFrame(10);
      }
      for (let i = 0; i < 5; i++) {
        debug.recordFrame(40);
      }

      const snap = debug.getPerfSnapshot();
      assert.equal(snap.avgFrameMs, 11.5);
      assert.equal(snap.p95FrameMs, 40);
      assert.equal(snap.maxFrameMs, 40);
      assert.equal(snap.programs, 17);
      assert.equal(snap.drawCalls, 64);
      assert.equal(snap.triangles, 19200);
    } finally {
      controls.dispose();
      world.dispose();
    }
  });
});

test('N8-3: smoke-bench --profile CLI parsing, telemetry evaluation, backward compatibility, and CI timeout', () => {
  // Exact backward compatibility for existing tests
  assert.deepEqual(parseSmokeArgs([]), { soak: false, soakMs: 15000 });
  assert.equal((parseSmokeArgs([]) as any).profile, false);
  assert.deepEqual(parseSmokeArgs(['--preset=medium']), {
    soak: false,
    soakMs: 15000,
    preset: 'medium',
    e2e: false,
  });
  assert.equal((parseSmokeArgs(['--preset=medium']) as any).profile, false);

  assert.deepEqual(parseSmokeArgs(['--preset=high', '--profile']), {
    soak: false,
    soakMs: 15000,
    preset: 'high',
    e2e: false,
    profile: true,
  });

  const profileOk = evaluateSoakMetrics({
    soak: false,
    profile: true,
    frames: 150,
    elapsedMs: 2500,
    avgFrameMs: 11.24,
    p95FrameMs: 15.83,
    maxFrameMs: 21.41,
    low1PctFps: 47,
    drawCalls: 77,
    triangles: 32322,
    programs: 25,
    geometries: 110,
    textures: 14,
    loadedChunks: 81,
    activeSections: 240,
    lodTiles: 16,
    adaptiveQuality: { tier: 0, renderScale: 1.0 },
    width: 1280,
    height: 720,
    errors: [],
  });
  assert.equal(profileOk.ok, true);
  assert.equal(profileOk.mode, 'profile');
  assert.equal(profileOk.drawCalls, 77);
  assert.equal(profileOk.triangles, 32322);
  assert.equal(profileOk.programs, 25);
  assert.equal(profileOk.geometries, 110);
  assert.equal(profileOk.textures, 14);
  assert.equal(profileOk.loadedChunks, 81);
  assert.equal(profileOk.activeSections, 240);
  assert.equal(profileOk.lodTiles, 16);
  assert.equal(profileOk.avgFrameMs, 11.2);
  assert.equal(profileOk.p95FrameMs, 15.8);
  assert.equal(profileOk.maxFrameMs, 21.4);
  assert.equal(profileOk.low1PctFps, 47);
  assert.equal(profileOk.frameBudgetMs, 16.7);
  assert.equal(profileOk.frameBudgetOk, true);
  assert.deepEqual(profileOk.adaptiveQuality, { tier: 0, renderScale: 1.0 });

  // Enforce frameBudget when explicitly requested and verify 30 FPS target budget scaling
  const budgetFailed = evaluateSoakMetrics({
    profile: true,
    enforceFrameBudget: true,
    frames: 30,
    elapsedMs: 1000,
    p95FrameMs: 29.5,
    width: 1280,
    height: 720,
    errors: [],
  });
  assert.equal(budgetFailed.frameBudgetOk, false);
  assert.equal(budgetFailed.ok, false);

  const batteryBudgetOk = evaluateSoakMetrics({
    profile: true,
    enforceFrameBudget: true,
    targetFps: 30,
    frames: 30,
    elapsedMs: 1000,
    p95FrameMs: 30.2,
    width: 1280,
    height: 720,
    errors: [],
  });
  assert.equal(batteryBudgetOk.frameBudgetMs, 33.3);
  assert.equal(batteryBudgetOk.frameBudgetOk, true);
  assert.equal(batteryBudgetOk.ok, true);

  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts['smoke:profile'], 'node scripts/smoke-bench.mjs --preset=high --profile');

  const ciYml = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
  assert.match(ciYml, /timeout-minutes:\s*5/);
  assert.ok(ciYml.includes('512 * 1024'));
  assert.ok(ciYml.includes('20 * 1024'));
});
