import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ALL_SECTIONS_MASK,
  CHUNK_COLUMN_AREA,
  CHUNK_DEPTH,
  CHUNK_HEIGHT,
  CHUNK_VOLUME,
  CHUNK_WIDTH,
  SECTION_HEIGHT,
  SECTIONS_PER_CHUNK,
} from '../src/world/WorldConstants';
import * as ChunkModule from '../src/world/Chunk';
import * as ChunkMesherModule from '../src/world/ChunkMesher';
import {
  TerrainGenerator,
  CHUNK_DEPTH as TG_MODULE_CHUNK_DEPTH,
  CHUNK_HEIGHT as TG_MODULE_CHUNK_HEIGHT,
  CHUNK_WIDTH as TG_MODULE_CHUNK_WIDTH,
} from '../src/world/TerrainGenerator';
import * as RoomCodeModule from '../src/multiplayer/RoomCode';
import * as ProtocolModule from '../src/multiplayer/Protocol';
import { MenuClickAudio, type MenuClickSound } from '../src/audio/MenuClickAudio';
import { SoundManager } from '../src/audio/SoundManager';
import { MainMenu } from '../src/ui/MainMenu';
import { TextureAtlas } from '../src/textures/TextureAtlas';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

function createMockElement(tag = 'div') {
  const classes = new Set<string>();
  const listeners = new Map<string, Set<Function>>();
  const children: any[] = [];
  const styleProps = new Map<string, string>();
  let _textContent = '';

  const el: any = {
    tagName: tag.toUpperCase(),
    width: 16,
    height: 16,
    children,
    value: '',
    type: '',
    innerHTML: '',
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
    click() {
      el.dispatchEvent({ type: 'click', stopPropagation() {}, preventDefault() {} });
    },
    getContext() {
      const baseCtx: Record<string, any> = {
        imageSmoothingEnabled: true,
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        globalAlpha: 1,
        createRadialGradient() {
          return { addColorStop() {} };
        },
        createLinearGradient() {
          return { addColorStop() {} };
        },
        createPattern() {
          return {};
        },
        measureText() {
          return { width: 0 };
        },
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

function createEventSpyTarget() {
  const listeners = new Map<string, Set<Function>>();
  return {
    addEventListener(type: string, fn: Function) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    removeEventListener(type: string, fn: Function) {
      listeners.get(type)?.delete(fn);
    },
    emit(type: string, ev: any) {
      for (const fn of [...(listeners.get(type) || [])]) fn(ev);
    },
  };
}

function withDomEnv<T>(
  elementsById: Record<string, any>,
  fn: (env: { win: any; doc: any }) => T
): T {
  const prevWin = (globalThis as any).window;
  const prevDoc = (globalThis as any).document;

  const win = createEventSpyTarget() as any;
  const doc = createEventSpyTarget() as any;
  doc.activeElement = null;
  doc.fullscreenElement = null;
  doc.body = createMockElement('body');
  doc.documentElement = createMockElement('html');
  doc.createElement = (tag: string) => createMockElement(tag);
  doc.getElementById = (id: string) => elementsById[id] ?? null;
  doc.querySelector = () => null;

  (globalThis as any).window = win;
  (globalThis as any).document = doc;

  try {
    return fn({ win, doc });
  } finally {
    if (prevWin === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = prevWin;
    if (prevDoc === undefined) delete (globalThis as any).document;
    else (globalThis as any).document = prevDoc;
  }
}

function stripBlockAndLineComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/^\s*\/\/.*$/gm, '');
}

function extractStaticRuntimeImports(source: string): string[] {
  const cleaned = stripBlockAndLineComments(source);
  const specifiers: string[] = [];

  // Match `import ... from '...'` (ignoring `import type ...` and all-type named specifiers)
  const importFromRe = /\bimport\s+([\s\S]*?)\s+from\s+['"]([^'"]+)['"]\s*;?/g;
  for (const match of cleaned.matchAll(importFromRe)) {
    const clause = match[1].trim();
    const spec = match[2];
    if (/^type(?:\s+|\{|\*)/.test(clause)) continue;

    if (clause.startsWith('{') && clause.endsWith('}')) {
      const inner = clause.slice(1, -1).trim();
      const parts = inner
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean);
      if (parts.length > 0 && parts.every((p) => /^type\s+/.test(p))) {
        continue;
      }
    }
    specifiers.push(spec);
  }

  // Match side-effect `import '...'` (ignoring dynamic `import('...')`)
  const sideEffectRe = /(?:^|[;\n])\s*import\s+['"]([^'"]+)['"]\s*;?/g;
  for (const match of cleaned.matchAll(sideEffectRe)) {
    specifiers.push(match[1]);
  }

  // Match re-exports `export ... from '...'` (ignoring `export type ...`)
  const reExportRe = /\bexport\s+([\s\S]*?)\s+from\s+['"]([^'"]+)['"]\s*;?/g;
  for (const match of cleaned.matchAll(reExportRe)) {
    const clause = match[1].trim();
    const spec = match[2];
    if (/^type(?:\s+|\{|\*)/.test(clause)) continue;

    if (clause.startsWith('{') && clause.endsWith('}')) {
      const inner = clause.slice(1, -1).trim();
      const parts = inner
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean);
      if (parts.length > 0 && parts.every((p) => /^type\s+/.test(p))) {
        continue;
      }
    }
    specifiers.push(spec);
  }

  return specifiers;
}

function resolveLocalModule(fromFile: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null;
  const base = path.resolve(path.dirname(fromFile), spec);
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.js`,
    path.join(base, 'index.ts'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return base;
}

function collectReachableStaticGraph(entryFile: string): {
  files: Set<string>;
  externalSpecifiers: Set<string>;
} {
  const files = new Set<string>();
  const externalSpecifiers = new Set<string>();
  const queue = [path.resolve(entryFile)];

  while (queue.length > 0) {
    const current = queue.pop()!;
    if (files.has(current)) continue;
    files.add(current);

    const src = fs.readFileSync(current, 'utf8');
    for (const spec of extractStaticRuntimeImports(src)) {
      const resolved = resolveLocalModule(current, spec);
      if (resolved === null) {
        externalSpecifiers.add(spec);
      } else if (!files.has(resolved)) {
        queue.push(resolved);
      }
    }
  }

  return { files, externalSpecifiers };
}

test('Boot Decoupling (R1, R4): WorldConstants values and re-exports across Chunk, ChunkMesher, and TerrainGenerator match identically', () => {
  assert.equal(CHUNK_WIDTH, 16);
  assert.equal(CHUNK_HEIGHT, 256);
  assert.equal(CHUNK_DEPTH, 16);
  assert.equal(CHUNK_VOLUME, 65536);
  assert.equal(CHUNK_COLUMN_AREA, 256);
  assert.equal(SECTION_HEIGHT, 16);
  assert.equal(SECTIONS_PER_CHUNK, 16);
  assert.equal(ALL_SECTIONS_MASK, 0xffff);

  // TerrainGenerator static & module re-exports
  assert.equal(TerrainGenerator.CHUNK_WIDTH, CHUNK_WIDTH);
  assert.equal(TerrainGenerator.CHUNK_HEIGHT, CHUNK_HEIGHT);
  assert.equal(TerrainGenerator.CHUNK_DEPTH, CHUNK_DEPTH);
  assert.equal(TG_MODULE_CHUNK_WIDTH, CHUNK_WIDTH);
  assert.equal(TG_MODULE_CHUNK_HEIGHT, CHUNK_HEIGHT);
  assert.equal(TG_MODULE_CHUNK_DEPTH, CHUNK_DEPTH);

  // Chunk.ts re-exports & static properties
  assert.equal(ChunkModule.CHUNK_WIDTH, CHUNK_WIDTH);
  assert.equal(ChunkModule.CHUNK_HEIGHT, CHUNK_HEIGHT);
  assert.equal(ChunkModule.CHUNK_DEPTH, CHUNK_DEPTH);
  assert.equal(ChunkModule.CHUNK_VOLUME, CHUNK_VOLUME);
  assert.equal(ChunkModule.CHUNK_COLUMN_AREA, CHUNK_COLUMN_AREA);
  assert.equal(ChunkModule.SECTION_HEIGHT, SECTION_HEIGHT);
  assert.equal(ChunkModule.SECTIONS_PER_CHUNK, SECTIONS_PER_CHUNK);
  assert.equal(ChunkModule.ALL_SECTIONS_MASK, ALL_SECTIONS_MASK);
  assert.equal(ChunkModule.Chunk.SECTION_HEIGHT, SECTION_HEIGHT);
  assert.equal(ChunkModule.Chunk.SECTIONS_PER_CHUNK, SECTIONS_PER_CHUNK);

  // ChunkMesher.ts re-exports
  assert.equal(ChunkMesherModule.CHUNK_WIDTH, CHUNK_WIDTH);
  assert.equal(ChunkMesherModule.CHUNK_HEIGHT, CHUNK_HEIGHT);
  assert.equal(ChunkMesherModule.CHUNK_DEPTH, CHUNK_DEPTH);
  assert.equal(ChunkMesherModule.CHUNK_VOLUME, CHUNK_VOLUME);
  assert.equal(ChunkMesherModule.CHUNK_COLUMN_AREA, CHUNK_COLUMN_AREA);
  assert.equal(ChunkMesherModule.SECTION_HEIGHT, SECTION_HEIGHT);
  assert.equal(ChunkMesherModule.SECTIONS_PER_CHUNK, SECTIONS_PER_CHUNK);
  assert.equal(ChunkMesherModule.ALL_SECTIONS_MASK, ALL_SECTIONS_MASK);
});

test('Boot Decoupling (R1, R4): RoomCode and Protocol share identical exports and Protocol has zero heavy runtime world/weather imports', () => {
  const exportedKeys = [
    'ROOM_CODE_LENGTH',
    'ROOM_CODE_ALPHABET',
    'generateRoomCode',
    'extractRoomCodeCandidate',
    'sanitizeRoomCodeInput',
    'hasAmbiguousRoomCodeChars',
    'normalizeRoomCode',
    'isValidRoomCode',
  ] as const;

  for (const key of exportedKeys) {
    assert.strictEqual(
      (ProtocolModule as Record<string, unknown>)[key],
      (RoomCodeModule as Record<string, unknown>)[key],
      `Protocol.${key} must strictly re-export RoomCode.${key}`
    );
  }

  assert.equal(RoomCodeModule.ROOM_CODE_LENGTH, 6);
  const generated = RoomCodeModule.generateRoomCode();
  assert.equal(generated.length, 6);
  assert.equal(RoomCodeModule.isValidRoomCode(generated), true);
  assert.equal(RoomCodeModule.normalizeRoomCode('?room=ab-cd23'), 'ABCD23');
  assert.equal(RoomCodeModule.normalizeRoomCode('AB01OI'), null);
  assert.equal(RoomCodeModule.hasAmbiguousRoomCodeChars('AB0DEF'), true);
  assert.equal(RoomCodeModule.hasAmbiguousRoomCodeChars('ABCD23'), false);
  assert.equal(RoomCodeModule.sanitizeRoomCodeInput('  ab-cd2345 '), 'ABCD23');

  const protocolPath = path.join(REPO_ROOT, 'src', 'multiplayer', 'Protocol.ts');
  const protocolRuntimeImports = extractStaticRuntimeImports(fs.readFileSync(protocolPath, 'utf8'));
  for (const forbidden of [
    '../world/Chunk',
    '../world/TerrainGenerator',
    '../gameplay/WeatherSystem',
    '../world/BlockTypes',
    '../world/ChunkWorker',
  ]) {
    assert.equal(
      protocolRuntimeImports.includes(forbidden),
      false,
      `Protocol.ts must not keep runtime import of ${forbidden}`
    );
  }
  assert.ok(protocolRuntimeImports.includes('../world/WorldConstants'));
  assert.ok(protocolRuntimeImports.includes('./RoomCode'));
});

test('Boot Decoupling (R2, R4): MenuClickAudio lazy AudioContext, 45ms cooldown, volume clamping, dispose, and error resilience', () => {
  const prevWin = (globalThis as any).window;
  const hadOwnNow = Object.prototype.hasOwnProperty.call(performance, 'now');
  const prevNow = performance.now;

  let fakeNow = 1000;
  let ctorCount = 0;
  let resumeCalls = 0;
  let closeCalls = 0;
  let closeShouldReject = false;
  let windowListenersAdded = 0;
  const createdOscillators: Array<{ type: string; freq: number; startAt: number; stopAt: number }> = [];
  const createdGains: Array<{
    setValueCalls: Array<[number, number]>;
    setTargetCalls: Array<[number, number, number]>;
    expRampCalls: Array<[number, number]>;
  }> = [];

  class FakeAudioContext {
    public state: AudioContextState = 'suspended';
    public currentTime = 2.5;
    public destination = {} as AudioDestinationNode;

    constructor() {
      ctorCount++;
    }

    createGain() {
      const record = {
        setValueCalls: [] as Array<[number, number]>,
        setTargetCalls: [] as Array<[number, number, number]>,
        expRampCalls: [] as Array<[number, number]>,
      };
      createdGains.push(record);
      return {
        gain: {
          setValueAtTime: (val: number, t: number) => record.setValueCalls.push([val, t]),
          setTargetAtTime: (val: number, t: number, tc: number) =>
            record.setTargetCalls.push([val, t, tc]),
          exponentialRampToValueAtTime: (val: number, t: number) =>
            record.expRampCalls.push([val, t]),
        },
        connect() {},
      };
    }

    createOscillator() {
      const oscRecord = { type: '', freq: 0, startAt: -1, stopAt: -1 };
      createdOscillators.push(oscRecord);
      return {
        set type(v: string) {
          oscRecord.type = v;
        },
        get type() {
          return oscRecord.type;
        },
        frequency: {
          setValueAtTime: (v: number) => {
            oscRecord.freq = v;
          },
        },
        connect() {},
        start: (t: number) => {
          oscRecord.startAt = t;
        },
        stop: (t: number) => {
          oscRecord.stopAt = t;
        },
      };
    }

    resume() {
      resumeCalls++;
      this.state = 'running';
      return Promise.resolve();
    }

    close() {
      closeCalls++;
      if (closeShouldReject) {
        return Promise.reject(new Error('Simulated close rejection'));
      }
      return Promise.resolve();
    }
  }

  try {
    (performance as any).now = () => fakeNow;
    (globalThis as any).window = {
      AudioContext: FakeAudioContext,
      addEventListener() {
        windowListenersAdded++;
      },
    };

    const audio = new MenuClickAudio();
    assert.equal(ctorCount, 0, 'Constructor must not construct AudioContext eagerly');
    assert.equal(windowListenersAdded, 0, 'Constructor must not attach window listeners');

    // Pre-context volume clamping & non-finite ignoring
    audio.setMasterVolume(1.75);
    audio.setMasterVolume(Number.NaN);
    audio.setMasterVolume(Number.POSITIVE_INFINITY);

    audio.playClick();
    assert.equal(ctorCount, 1);
    assert.equal(resumeCalls, 1);
    assert.equal(createdOscillators.length, 1);
    assert.equal(createdOscillators[0].type, 'sine');
    assert.equal(createdOscillators[0].freq, 900);
    assert.equal(createdOscillators[0].startAt, 2.5);
    assert.ok(Math.abs(createdOscillators[0].stopAt - 2.53) < 1e-9);
    assert.equal(createdGains[0].setValueCalls[0][0], 1, 'Volume above 1 must clamp to 1');

    // 45ms cooldown deduplication
    fakeNow += 20;
    audio.playClick();
    assert.equal(createdOscillators.length, 1, 'Click within 45ms must be deduplicated');

    fakeNow += 25; // +45ms total
    audio.playClick();
    assert.equal(createdOscillators.length, 2, 'Click at >= 45ms must play');

    // Active context volume clamping & non-finite handling
    audio.setMasterVolume(-0.4);
    const masterGain = createdGains[0];
    assert.equal(masterGain.setTargetCalls.at(-1)?.[0], 0);
    const beforeInvalidCount = masterGain.setTargetCalls.length;
    audio.setMasterVolume(Number.NaN);
    audio.setMasterVolume(Number.NEGATIVE_INFINITY);
    assert.equal(masterGain.setTargetCalls.length, beforeInvalidCount);

    // dispose() safely closes AudioContext (including rejected close promise) and is idempotent
    closeShouldReject = true;
    audio.dispose();
    assert.equal(closeCalls, 1);
    audio.dispose();
    assert.equal(closeCalls, 1, 'Second dispose must be a safe no-op');

    // Subsequent playClick() lazily creates a new AudioContext
    fakeNow += 60;
    audio.playClick();
    assert.equal(ctorCount, 2);

    // Throwing AudioContext constructor degrades cleanly without throwing
    (globalThis as any).window = {
      AudioContext: function ThrowingAudioContext() {
        throw new Error('WebAudio blocked');
      },
    };
    const fallbackAudio = new MenuClickAudio();
    assert.doesNotThrow(() => fallbackAudio.playClick());
    assert.doesNotThrow(() => fallbackAudio.setMasterVolume(0.5));
    assert.doesNotThrow(() => fallbackAudio.dispose());
  } finally {
    if (prevWin === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = prevWin;
    if (hadOwnNow) (performance as any).now = prevNow;
    else delete (performance as any).now;
  }
});

test('Boot Decoupling (R2, R4): MainMenu accepts MenuClickAudio & SoundManager and attachSoundManager disposes prior distinct sound', () => {
  const titleScreen = createMockElement('div');
  const splashText = createMockElement('div');
  const worldSelectScreen = createMockElement('div');
  const worldList = createMockElement('div');
  const createWorldScreen = createMockElement('div');
  const optionsScreen = createMockElement('div');
  const controlsScreen = createMockElement('div');
  const optionsBtn = createMockElement('button');

  const elementsById: Record<string, any> = {
    'title-screen': titleScreen,
    'splash-text': splashText,
    'world-select-screen': worldSelectScreen,
    'world-list': worldList,
    'create-world-screen': createWorldScreen,
    'options-screen': optionsScreen,
    'controls-screen': controlsScreen,
    'title-options-btn': optionsBtn,
  };

  withDomEnv(elementsById, () => {
    let disposedCount = 0;
    let bootClickCount = 0;
    const bootAudio = new MenuClickAudio();
    const trackedBootSound: MenuClickSound = {
      playClick: () => {
        bootClickCount++;
        bootAudio.playClick();
      },
      setMasterVolume: (vol) => bootAudio.setMasterVolume(vol),
      dispose: () => {
        disposedCount++;
        bootAudio.dispose();
      },
    };

    const menu = new MainMenu(trackedBootSound);
    assert.strictEqual(menu.sounds, trackedBootSound);
    assert.ok(splashText.textContent.length > 0);

    optionsBtn.click();
    assert.equal(bootClickCount, 1);

    const soundManager = new SoundManager();
    let soundManagerClicks = 0;
    const origPlayClick = soundManager.playClick.bind(soundManager);
    soundManager.playClick = () => {
      soundManagerClicks++;
      origPlayClick();
    };

    menu.attachSoundManager(soundManager);
    assert.equal(disposedCount, 1, 'attachSoundManager must dispose prior distinct MenuClickSound');
    assert.strictEqual(menu.sounds, soundManager);

    // Re-attaching the same instance must not dispose it
    let sameInstanceDisposed = false;
    (soundManager as MenuClickSound).dispose = () => {
      sameInstanceDisposed = true;
    };
    menu.attachSoundManager(soundManager);
    assert.equal(sameInstanceDisposed, false);

    optionsBtn.click();
    assert.equal(bootClickCount, 1, 'Old boot audio must not receive clicks after hand-off');
    assert.equal(soundManagerClicks, 1, 'New SoundManager must receive clicks after hand-off');

    // Direct construction with SoundManager remains supported
    const directMenu = new MainMenu(new SoundManager());
    assert.ok(directMenu.sounds);
  });
});

test('Boot Decoupling (R1, R2, R4): Static import DAG from src/main.ts excludes engine/three/protocol/sound modules and GameEngine has zero dynamic import()', () => {
  const mainPath = path.join(REPO_ROOT, 'src', 'main.ts');
  const gameEnginePath = path.join(REPO_ROOT, 'src', 'GameEngine.ts');

  const { files, externalSpecifiers } = collectReachableStaticGraph(mainPath);
  const relFiles = new Set(Array.from(files, (f) => path.relative(REPO_ROOT, f).replace(/\\/g, '/')));

  assert.equal(
    externalSpecifiers.size,
    0,
    `Boot shell must not statically import external packages (found: ${[...externalSpecifiers].join(', ')})`
  );

  for (const expectedBootFile of [
    'src/main.ts',
    'src/audio/MenuClickAudio.ts',
    'src/ui/MainMenu.ts',
    'src/config/ShareLink.ts',
    'src/config/GraphicsSettings.ts',
    'src/multiplayer/RoomCode.ts',
    'src/persistence/WorldStorage.ts',
    'src/ui/ErrorOverlay.ts',
  ]) {
    assert.ok(relFiles.has(expectedBootFile), `Expected boot shell to reach ${expectedBootFile}`);
  }

  for (const forbidden of [
    'src/audio/SoundManager.ts',
    'src/multiplayer/Protocol.ts',
    'src/GameEngine.ts',
    'src/world/BlockTypes.ts',
    'src/world/Chunk.ts',
    'src/world/ChunkMesher.ts',
    'src/world/TerrainGenerator.ts',
    'src/world/ChunkWorker.ts',
    'src/gameplay/WeatherSystem.ts',
  ]) {
    assert.equal(relFiles.has(forbidden), false, `Boot shell must NOT statically reach ${forbidden}`);
  }

  const mainSrc = stripBlockAndLineComments(fs.readFileSync(mainPath, 'utf8'));
  assert.match(mainSrc, /\bimport\s*\(\s*['"]\.\/GameEngine['"]\s*\)/);

  const gameEngineSrc = stripBlockAndLineComments(fs.readFileSync(gameEnginePath, 'utf8'));
  assert.equal(
    /\bimport\s*\(/.test(gameEngineSrc),
    false,
    'src/GameEngine.ts must contain zero dynamic import() calls so it emits as a single chunk'
  );
});

test('Boot Decoupling (R3): TextureAtlas performance marks/measures guard cleanly and smoke-bench reads measure entries', () => {
  // 1. Headless Node without document
  assert.doesNotThrow(() => new TextureAtlas());

  // 2. With mocked document + working & throwing performance.mark/measure
  const hadOwnMark = Object.prototype.hasOwnProperty.call(performance, 'mark');
  const hadOwnMeasure = Object.prototype.hasOwnProperty.call(performance, 'measure');
  const prevMark = performance.mark;
  const prevMeasure = performance.measure;

  const marks: string[] = [];
  const measures: Array<[string, string, string]> = [];

  try {
    withDomEnv({}, () => {
      (performance as any).mark = (name: string) => {
        marks.push(name);
      };
      (performance as any).measure = (name: string, start: string, end: string) => {
        measures.push([name, start, end]);
      };

      const atlas = new TextureAtlas();
      assert.ok(atlas.texture);
      assert.ok(marks.includes('mc:texture-atlas:start'));
      assert.ok(marks.includes('mc:texture-atlas:end'));
      assert.ok(marks.includes('mc:texture-atlas:albedo:start'));
      assert.ok(marks.includes('mc:texture-atlas:albedo:end'));
      assert.ok(marks.includes('mc:texture-atlas:pbr:start'));
      assert.ok(marks.includes('mc:texture-atlas:pbr:end'));
      assert.deepEqual(
        measures.map((m) => m[0]),
        ['mc:texture-atlas:albedo', 'mc:texture-atlas:pbr', 'mc:texture-atlas']
      );

      // Throwing mark/measure must not abort TextureAtlas construction
      (performance as any).mark = () => {
        throw new Error('mark disabled');
      };
      (performance as any).measure = () => {
        throw new Error('measure disabled');
      };
      assert.doesNotThrow(() => new TextureAtlas());
    });
  } finally {
    if (hadOwnMark) (performance as any).mark = prevMark;
    else delete (performance as any).mark;
    if (hadOwnMeasure) (performance as any).measure = prevMeasure;
    else delete (performance as any).measure;
  }

  // 3. smoke-bench.mjs instrumentation contract
  const smokeSrc = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'smoke-bench.mjs'), 'utf8');
  assert.match(smokeSrc, /performance\.getEntriesByName\(\s*name\s*,\s*['"]measure['"]\s*\)/);
  assert.ok(smokeSrc.includes('mc:texture-atlas'));
  assert.ok(smokeSrc.includes('mc:texture-atlas:albedo'));
  assert.ok(smokeSrc.includes('mc:texture-atlas:pbr'));
  assert.ok(smokeSrc.includes('textureAtlasMs'));
  assert.ok(smokeSrc.includes('textureAtlasAlbedoMs'));
  assert.ok(smokeSrc.includes('textureAtlasPbrMs'));
});

test('Boot Decoupling (Acceptance): dist/ bundle meets < 20 KB boot shell, 1 GameEngine chunk, stamped sw.js, and < 512 KB Brotli budget when built', (t) => {
  const distDir = path.join(REPO_ROOT, 'dist');
  const assetsDir = path.join(distDir, 'assets');
  if (!fs.existsSync(assetsDir)) {
    t.skip('dist/assets does not exist yet (pre-build test run)');
    return;
  }

  const assetFiles = fs.readdirSync(assetsDir);
  const indexChunks = assetFiles.filter((f) => /^index-.*\.js$/.test(f));
  assert.ok(indexChunks.length >= 1, 'Expected at least one dist/assets/index-*.js chunk');

  for (const file of indexChunks) {
    const rawPath = path.join(assetsDir, file);
    const brPath = `${rawPath}.br`;
    const brBytes = fs.existsSync(brPath) ? fs.statSync(brPath).size : fs.statSync(rawPath).size;
    assert.ok(brBytes > 0 && brBytes < 20 * 1024, `${file} Brotli size ${brBytes} must be < 20 KB`);

    const content = fs.readFileSync(rawPath, 'utf8');
    const withoutVitePreloadMap = content.replace(
      /(?:const|let|var)\s+__vite__mapDeps\s*=[^;]+;/g,
      ''
    );
    assert.equal(
      withoutVitePreloadMap.includes('three-core'),
      false,
      `${file} must not reference three-core outside Vite preload metadata`
    );
    assert.equal(
      /\bfrom\s*['"][^'"]*three-core|import\s*\(?\s*['"][^'"]*three-core/.test(content),
      false,
      `${file} must not statically or directly import three-core`
    );
  }

  const gameEngineChunks = assetFiles.filter((f) => /^GameEngine-.*\.js$/.test(f));
  assert.equal(
    gameEngineChunks.length,
    1,
    `Expected exactly 1 GameEngine-*.js chunk, found ${gameEngineChunks.length}`
  );

  const swPath = path.join(distDir, 'sw.js');
  assert.ok(fs.existsSync(swPath), 'dist/sw.js must exist');
  const swContent = fs.readFileSync(swPath, 'utf8');
  assert.equal(
    swContent.includes('__MC_WEB_CACHE_VERSION__'),
    false,
    'dist/sw.js must have __MC_WEB_CACHE_VERSION__ stamped'
  );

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
  assert.ok(totalBr > 0 && totalBr < 512 * 1024, `Total dist/ .br size ${totalBr} must be < 512 KB`);
});
