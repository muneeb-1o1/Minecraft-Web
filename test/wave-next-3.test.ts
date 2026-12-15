import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';

import { TextureAtlas } from '../src/textures/TextureAtlas';
import { packColor32 } from '../src/textures/TextureUtils';
import { Block } from '../src/world/BlockTypes';
import { CHUNK_VOLUME, Chunk } from '../src/world/Chunk';
import { World } from '../src/world/World';
import { MenuWorldPreloader } from '../src/world/MenuWorldPreloader';
import { TerrainGenerator } from '../src/world/TerrainGenerator';
import { MainMenu, type WorldSaveMetadata } from '../src/ui/MainMenu';
import { MenuClickAudio } from '../src/audio/MenuClickAudio';
import { CURRENT_SAVE_VERSION, rleEncode, type SerializedWorldState } from '../src/persistence/WorldStorage';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

function createMockElement(tag = 'div') {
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
    click() {
      el.dispatchEvent({ type: 'click', stopPropagation() {}, preventDefault() {} });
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

function withMockEnv<T>(elements: Record<string, any>, storage: Record<string, string>, fn: () => T): T {
  const prevWin = (globalThis as any).window;
  const prevDoc = (globalThis as any).document;
  const prevStorage = (globalThis as any).localStorage;

  (globalThis as any).window = {
    addEventListener() {},
    setTimeout,
  };
  (globalThis as any).document = {
    activeElement: null,
    fullscreenElement: null,
    addEventListener() {},
    getElementById: (id: string) => elements[id] || null,
    createElement: (tag: string) => createMockElement(tag),
  };
  (globalThis as any).localStorage = {
    getItem: (k: string) => (k in storage ? storage[k] : null),
    setItem: (k: string, v: string) => {
      storage[k] = String(v);
    },
    removeItem: (k: string) => {
      delete storage[k];
    },
  };

  try {
    return fn();
  } finally {
    if (prevWin === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = prevWin;
    if (prevDoc === undefined) delete (globalThis as any).document;
    else (globalThis as any).document = prevDoc;
    if (prevStorage === undefined) delete (globalThis as any).localStorage;
    else (globalThis as any).localStorage = prevStorage;
  }
}

test('N3-1: TextureAtlas deferPbr skips eager PBR build and builds idempotently on ensurePbrMaps or preset upgrade', () => {
  const packedA = packColor32('#5b982d');
  const packedB = packColor32('rgb(91, 152, 45)');
  assert.equal(packedA, packedB);

  const prevMark = performance.mark;
  const prevMeasure = performance.measure;
  const measures: string[] = [];

  try {
    withMockEnv({}, {}, () => {
      (performance as any).mark = () => {};
      (performance as any).measure = (name: string) => {
        measures.push(name);
      };

      const deferredAtlas = new TextureAtlas({ deferPbr: true });
      assert.equal(deferredAtlas.isPbrReady, false);
      assert.deepEqual(measures, ['mc:texture-atlas:albedo', 'mc:texture-atlas']);

      // World starts cleanly on low without triggering PBR synthesis
      const scene = new THREE.Scene();
      const world = new World(scene, deferredAtlas, 2026, 'flat');
      world.setGraphicsPreset('low');
      assert.equal(deferredAtlas.isPbrReady, false);

      // Upgrading to medium/high builds PBR maps automatically and idempotently
      world.setGraphicsPreset('high');
      assert.equal(deferredAtlas.isPbrReady, true);
      assert.ok(measures.includes('mc:texture-atlas:pbr'));
      assert.equal(deferredAtlas.ensurePbrMaps(), false);
      world.dispose();
    });
  } finally {
    (performance as any).mark = prevMark;
    (performance as any).measure = prevMeasure;
  }
});

test('N3-2: MainMenu vista-warming reveal state, launch candidate resolution, and World mounted radius helper', () => {
  const titleEl = createMockElement('div');
  titleEl.classList.add('title-screen-container', 'vista-warming');
  const pillEl = createMockElement('div');
  const worldListEl = createMockElement('div');

  const worlds: WorldSaveMetadata[] = [
    { id: 'w_old', name: 'Old Base', seed: 101, gameMode: 'survival', worldType: 'default', lastPlayed: 1000 },
    { id: 'w_new', name: 'Sky Citadel', seed: 7777, gameMode: 'creative', worldType: 'amplified', lastPlayed: 9000 },
  ];

  withMockEnv(
    {
      'title-screen': titleEl,
      'splash-text': createMockElement('div'),
      'world-select-screen': createMockElement('div'),
      'world-list': worldListEl,
      'create-world-screen': createMockElement('div'),
      'options-screen': createMockElement('div'),
      'controls-screen': createMockElement('div'),
      'vista-warming-pill': pillEl,
    },
    { minecraft_worlds: JSON.stringify(worlds) },
    () => {
      const menu = new MainMenu(new MenuClickAudio());
      assert.equal(menu.getPrimaryLaunchCandidate().id, 'w_new');

      menu.setVistaWarmupStatus(false, 'Streaming 3D Vista...');
      assert.equal(titleEl.classList.contains('vista-warming'), true);
      assert.equal(pillEl.classList.contains('hidden'), false);

      menu.setVistaWarmupStatus(true, 'Preloading World...', { keepPillVisible: true });
      assert.equal(titleEl.classList.contains('vista-warming'), false);
      assert.equal(pillEl.classList.contains('hidden'), false);

      menu.setVistaWarmupStatus(true, 'World Ready');
      assert.equal(titleEl.classList.contains('vista-warming'), false);
      assert.equal(pillEl.classList.contains('hidden'), true);

      const hints: WorldSaveMetadata[] = [];
      menu.onPreloadHint = (m) => hints.push(m);
      menu.renderWorldList();
      worldListEl.children[0].click();
      assert.equal(hints.length, 1);
      assert.equal(hints[0].id, 'w_old');
    }
  );

  // World.countMountedChunksInRadius accurately counts mounted spawn chunks
  const scene = new THREE.Scene();
  const world = new World(scene, new TextureAtlas(), 2026, 'flat');
  assert.equal(world.countMountedChunksInRadius(0, 0, 1), 0);
  world.generateImmediateSpawnArea(0, 0);
  assert.equal(world.countMountedChunksInRadius(0, 0, 1), 9);
  world.dispose();
});

test('N3-3: MenuWorldPreloader prewarms saved world chunks around saved player pos, supports cancellation, and reuses worker pools', async () => {
  const scene = new THREE.Scene();
  const atlas = new TextureAtlas();
  const titleWorld = new World(scene, atlas, 2026, 'flat');
  titleWorld.generateImmediateSpawnArea(0, 0);

  // Build saved world state positioned at chunk (2, 3) with a player-placed BRICKS block
  const modGen = new TerrainGenerator(4242, 'flat');
  const modData = modGen.generateChunkData(2, 3);
  const bx = 5;
  const by = 12;
  const bz = 6;
  modData[by * 256 + bz * 16 + bx] = Block.BRICKS;
  const savedState: SerializedWorldState = {
    version: CURRENT_SAVE_VERSION,
    savedAt: Date.now(),
    seed: 4242,
    worldType: 'flat',
    dimension: 'overworld',
    time: 5000,
    dayCount: 1,
    weather: 'clear',
    player: {
      pos: [37, 15, 54], // chunk (2, 3)
      yaw: 0,
      pitch: 0,
      health: 20,
      hunger: 20,
      saturation: 5,
      air: 300,
      xp: 0,
      level: 0,
      gameMode: 'creative',
      isFlying: true,
      respawnPoint: null,
    },
    inventory: { slots: [], armorSlots: [], selectedHotbarIndex: 0 },
    modifiedChunks: {
      overworld: [{ cx: 2, cz: 3, rle: rleEncode(modData) }],
      nether: [],
      end: [],
    },
    chests: {},
    furnaces: [],
    redstoneLevers: [],
    advancements: [],
  };

  let loadCalls = 0;
  let inGame = false;
  let vistaRevealed = true;
  const statuses: string[] = [];

  const preloader = new MenuWorldPreloader({
    getActiveWorld: () => titleWorld,
    isInGame: () => inGame,
    isTitleVistaRevealed: () => vistaRevealed,
    isPureTitleWorld: () => true,
    getConfiguredRenderDistance: () => 5,
    getSmoothLighting: () => true,
    loadWorldState: async (id) => {
      loadCalls++;
      return id === 'saved_citadel' ? savedState : null;
    },
    onStatusChange: (s) => statuses.push(s.state),
  });

  const savedMeta: WorldSaveMetadata = {
    id: 'saved_citadel',
    name: 'Saved Citadel',
    seed: 4242,
    gameMode: 'creative',
    worldType: 'flat',
    lastPlayed: Date.now(),
  };

  preloader.scheduleCandidate(savedMeta, 0);
  // Wait for async preload pipeline to finish
  for (let i = 0; i < 40 && preloader.getStats().prewarmedChunkCount < 9; i++) {
    await new Promise((r) => setTimeout(r, 15));
  }

  assert.equal(loadCalls, 1);
  assert.equal(preloader.getStats().prewarmedChunkCount, 9);
  assert.ok(statuses.includes('preloading'));
  assert.ok(statuses.includes('ready'));

  // Consuming saved state hits memory cache (no second IDB read)
  const consumedSaved = await preloader.consumeSavedState(savedMeta);
  assert.equal(loadCalls, 1);
  assert.ok(consumedSaved);

  const prewarmed = preloader.consumePrewarmedChunks(savedMeta, consumedSaved);
  assert.equal(prewarmed.chunks.length, 9);

  // Adopt prewarmed chunks onto fresh destination World after importModifiedChunks
  const destWorld = new World(new THREE.Scene(), atlas, 4242, 'flat');
  destWorld.importModifiedChunks([
    { dimension: 'overworld', cx: 2, cz: 3, data: modData },
  ]);
  const adoptedCount = destWorld.adoptPrewarmedChunks(prewarmed.chunks);
  assert.equal(adoptedCount, 9);

  const spawnChunk = destWorld.getChunk(2, 3);
  assert.ok(spawnChunk);
  assert.equal(spawnChunk.getBlock(bx, by, bz), Block.BRICKS);
  assert.equal(spawnChunk.hasMountedMesh(), true);
  assert.equal(spawnChunk.isLightDirty, false);
  assert.equal(spawnChunk.dirtySectionsMask, 0);

  // Cancellation guard when scheduling a non-matching world
  const otherMeta: WorldSaveMetadata = {
    id: 'other_world',
    name: 'Other',
    seed: 9999,
    gameMode: 'survival',
    worldType: 'default',
    lastPlayed: Date.now(),
  };
  preloader.scheduleCandidate(otherMeta, 5);
  preloader.cancel();
  assert.equal(preloader.getStats().cacheKey, null);
  assert.equal(preloader.getStats().prewarmedChunkCount, 0);

  // Worker pool reuse & monotonic requestId handoff
  const postedToFake: any[] = [];
  const fakeWorker: any = {
    onmessage: null,
    onerror: null,
    postMessage(msg: any) {
      postedToFake.push(msg);
    },
    terminate() {},
  };
  const donorWorld = new World(new THREE.Scene(), atlas, 2026, 'flat', {
    existingWorkers: [fakeWorker],
  });
  assert.equal(donorWorld.hasActiveWorkers(), true);
  const firstGenPromise = donorWorld.requestExternalChunkGenerate(0, 0, 2026, 'flat', 'overworld');
  assert.equal(postedToFake.length, 1);
  const firstReqId = postedToFake[0].requestId;

  const recycled = donorWorld.detachWorkerPool();
  assert.equal(recycled.length, 1);
  assert.equal(donorWorld.hasActiveWorkers(), false);
  assert.equal(await firstGenPromise, null);
  assert.ok(postedToFake.some((m) => m.type === 'cancel' && m.requestIds.includes(firstReqId)));

  const receiverWorld = new World(new THREE.Scene(), atlas, 4242, 'flat', {
    existingWorkers: recycled,
  });
  assert.equal(receiverWorld.hasActiveWorkers(), true);
  const secondGenPromise = receiverWorld.requestExternalChunkGenerate(1, 1, 4242, 'flat', 'overworld');
  const secondReq = postedToFake.find((m) => m.type === 'generate' && m.cx === 1 && m.cz === 1);
  assert.ok(secondReq && secondReq.requestId > firstReqId, 'Recycled world requestId must be strictly monotonic');
  fakeWorker.onmessage({
    data: {
      type: 'generated',
      requestId: secondReq.requestId,
      cx: 1,
      cz: 1,
      data: new Uint8Array(CHUNK_VOLUME),
      biomes: new Uint8Array(256),
      light: new Uint8Array(CHUNK_VOLUME),
      rgbLight: new Uint16Array(CHUNK_VOLUME),
    },
  });
  const genResult = await secondGenPromise;
  assert.ok(genResult && genResult.data.length === CHUNK_VOLUME);

  donorWorld.dispose();
  receiverWorld.dispose();
  destWorld.dispose();
  titleWorld.dispose();
  preloader.dispose();
});

test('N3-4: CI workflow enforces boot-shell budgets and headless Chrome smoke parity', () => {
  const ciSrc = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
  assert.ok(ciSrc.includes('20 * 1024'), 'CI must verify < 20 KB boot-shell budget');
  assert.ok(ciSrc.includes('gameEngineChunks.length !== 1'), 'CI must verify single GameEngine chunk');
  assert.ok(ciSrc.includes('npm run smoke'), 'CI must run npm run smoke when browser binary is available');
});
