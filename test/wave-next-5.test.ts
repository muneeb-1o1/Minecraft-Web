import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';

import { World } from '../src/world/World';
import { Block } from '../src/world/BlockTypes';
import { TerrainGenerator } from '../src/world/TerrainGenerator';
import { TextureAtlas } from '../src/textures/TextureAtlas';
import { Mob, MobType } from '../src/entities/Mob';
import { MobManager } from '../src/entities/MobManager';
import { DayNightCycle } from '../src/gameplay/DayNightCycle';
import { SoundManager } from '../src/audio/SoundManager';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

function createFakeWorker(): any {
  return {
    onmessage: null,
    onerror: null,
    postMessage() {},
    terminate() {},
  };
}

function stripBlockAndLineComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
}

function createMockGradient() {
  return { addColorStop() {} };
}

function createMockCanvasElement(
  tag = 'div',
  hooks?: {
    onCanvasCreated?: (canvas: any) => void;
    onImageDataCreated?: (w: number, h: number) => void;
    onPutImageData?: (canvas: any, img: any) => void;
  }
) {
  const classes = new Set<string>();
  const children: any[] = [];
  let _textContent = '';

  const el: any = {
    tagName: tag.toUpperCase(),
    width: 16,
    height: 16,
    children,
    style: {},
    lastPutImageData: null as any,
    classList: {
      add: (...names: string[]) => names.forEach((n) => classes.add(n)),
      remove: (...names: string[]) => names.forEach((n) => classes.delete(n)),
      contains: (name: string) => classes.has(name),
    },
    addEventListener() {},
    appendChild(child: any) {
      children.push(child);
      return child;
    },
    getContext() {
      const baseCtx: Record<string, any> = {
        imageSmoothingEnabled: true,
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        globalAlpha: 1,
        globalCompositeOperation: 'source-over',
        createRadialGradient: () => createMockGradient(),
        createLinearGradient: () => createMockGradient(),
        createImageData(w = 16, h = 16) {
          hooks?.onImageDataCreated?.(w, h);
          return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
        },
        getImageData(_x = 0, _y = 0, w = 16, h = 16) {
          return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
        },
        putImageData(img: any, dx = 0, dy = 0) {
          if (dx === 0 && dy === 0) {
            el.lastPutImageData = img;
            hooks?.onPutImageData?.(el, img);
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

  if (tag.toLowerCase() === 'canvas') {
    hooks?.onCanvasCreated?.(el);
  }
  return el;
}

function withMockDomEnv<T>(
  hooks: {
    onCanvasCreated?: (canvas: any) => void;
    onImageDataCreated?: (w: number, h: number) => void;
    onPutImageData?: (canvas: any, img: any) => void;
  },
  fn: () => T
): T {
  const prevWin = (globalThis as any).window;
  const prevDoc = (globalThis as any).document;

  (globalThis as any).window = {
    addEventListener() {},
    setTimeout,
  };
  (globalThis as any).document = {
    activeElement: null,
    fullscreenElement: null,
    addEventListener() {},
    getElementById: () => null,
    createElement: (tag: string) => createMockCanvasElement(tag, hooks),
  };

  try {
    return fn();
  } finally {
    if (prevWin === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = prevWin;
    if (prevDoc === undefined) delete (globalThis as any).document;
    else (globalThis as any).document = prevDoc;
  }
}

function submergeChunkSurface(chunk: ReturnType<World['getOrCreateChunk']>) {
  const seaY = TerrainGenerator.SEA_LEVEL;
  for (let lx = 0; lx < 16; lx++) {
    for (let lz = 0; lz < 16; lz++) {
      for (let y = seaY - 4; y < TerrainGenerator.CHUNK_HEIGHT; y++) {
        if (y <= seaY) {
          chunk.setBlock(lx, y, lz, y === seaY - 4 ? Block.SAND : Block.WATER);
        } else {
          chunk.setBlock(lx, y, lz, Block.AIR);
        }
      }
    }
  }
}

function buildDryPadAt(chunk: ReturnType<World['getOrCreateChunk']>, lx: number, lz: number, groundY: number) {
  for (let dx = -1; dx <= 1; dx++) {
    const px = lx + dx;
    if (px < 0 || px >= 16) continue;
    for (let y = 1; y <= groundY; y++) {
      chunk.setBlock(px, y, lz, y === groundY ? Block.GRASS : Block.DIRT);
    }
    for (let y = groundY + 1; y < groundY + 6; y++) {
      chunk.setBlock(px, y, lz, Block.AIR);
    }
  }
}

test('N5-2: World.getSafeSpawnLocation prioritizes center and loaded cardinal cross chunks without forcing corner generation', () => {
  const scene = new THREE.Scene();
  const atlas = new TextureAtlas();

  // 1. Real seed 2026 5-chunk spawn cross keeps chunks.size === 5
  const world = new World(scene, atlas, 2026, 'default', {
    existingWorkers: [createFakeWorker()],
  });
  try {
    world.generateImmediateSpawnArea(0, 0, { centerOnly: true });
    assert.equal(world.chunks.size, 5);

    const spawn = world.getSafeSpawnLocation(0.7, -0.3);
    assert.equal(Number.isInteger(spawn.x), true);
    assert.equal(Number.isInteger(spawn.z), true);
    assert.equal(world.chunks.size, 5, 'getSafeSpawnLocation must not generate diagonal corner chunks on a 5-chunk cross');
    assert.equal(world.getChunk(-1, -1), undefined);
  } finally {
    world.dispose();
  }

  // 2. When center chunk (0,0) is submerged, search prioritizes loaded cardinal cross chunks before corners
  const cardinalWorld = new World(scene, atlas, 9001, 'default', {
    existingWorkers: [createFakeWorker()],
  });
  try {
    cardinalWorld.generateImmediateSpawnArea(0, 0, { centerOnly: true });
    assert.equal(cardinalWorld.chunks.size, 5);

    submergeChunkSurface(cardinalWorld.getChunk(0, 0)!);
    submergeChunkSurface(cardinalWorld.getChunk(-1, 0)!);
    submergeChunkSurface(cardinalWorld.getChunk(0, -1)!);
    submergeChunkSurface(cardinalWorld.getChunk(0, 1)!);
    const eastChunk = cardinalWorld.getChunk(1, 0)!;
    submergeChunkSurface(eastChunk);
    // (16, 0) is at r=16 cardinal offset (lx=0, lz=0 in chunk (1,0)); also keep lx=1 clear for eye-level check
    buildDryPadAt(eastChunk, 0, 0, TerrainGenerator.SEA_LEVEL + 4);

    const spawn = cardinalWorld.getSafeSpawnLocation(0, 0);
    assert.deepEqual(spawn, { x: 16, y: TerrainGenerator.SEA_LEVEL + 5, z: 0 });
    assert.equal(cardinalWorld.chunks.size, 5, 'Cardinal cross hit must not trigger corner chunk creation');
    assert.equal(cardinalWorld.getChunk(-1, -1), undefined);
  } finally {
    cardinalWorld.dispose();
  }

  // 3. When all cardinal chunks are submerged but a corner chunk (-1,-1) is already loaded, use loaded corner without creating new chunks
  const loadedCornerWorld = new World(scene, atlas, 9002, 'default', {
    existingWorkers: [createFakeWorker()],
  });
  try {
    loadedCornerWorld.generateImmediateSpawnArea(0, 0, { centerOnly: true });
    for (const [cx, cz] of [[0, 0], [-1, 0], [1, 0], [0, -1], [0, 1]] as const) {
      submergeChunkSurface(loadedCornerWorld.getChunk(cx, cz)!);
    }
    const cornerChunk = loadedCornerWorld.getOrCreateChunk(-1, -1);
    submergeChunkSurface(cornerChunk);
    // (-2, -2) => lx=14, lz=14 in chunk (-1, -1)
    buildDryPadAt(cornerChunk, 14, 14, TerrainGenerator.SEA_LEVEL + 4);
    assert.equal(loadedCornerWorld.chunks.size, 6);

    const spawn = loadedCornerWorld.getSafeSpawnLocation(0, 0);
    assert.deepEqual(spawn, { x: -2, y: TerrainGenerator.SEA_LEVEL + 5, z: -2 });
    assert.equal(loadedCornerWorld.chunks.size, 6, 'Loaded corner search must not generate additional unloaded chunks');
  } finally {
    loadedCornerWorld.dispose();
  }
});

test('N5-2: MobManager.spawnNaturalHerds restricts initial herd, bee, village, and fish placement to already-loaded chunks', () => {
  const scene = new THREE.Scene();
  const atlas = new TextureAtlas();
  const sounds = new SoundManager();

  // 1. Seed 2026 5-chunk cross keeps chunks.size === 5 while spawning mobs inside loaded chunks
  const world = new World(scene, atlas, 2026, 'default', {
    existingWorkers: [createFakeWorker()],
  });
  const mobManager = new MobManager(scene, world, sounds);
  try {
    world.generateImmediateSpawnArea(0, 0, { centerOnly: true });
    assert.equal(world.chunks.size, 5);

    const spawnLoc = world.getSafeSpawnLocation(0, 0);
    mobManager.spawnNaturalHerds(new THREE.Vector3(spawnLoc.x + 0.5, spawnLoc.y + 1.2, spawnLoc.z + 0.5));

    assert.equal(world.chunks.size, 5, 'spawnNaturalHerds must not synchronously generate outer chunks');
    assert.ok(mobManager.mobs.length > 0, 'spawnNaturalHerds should still populate initial mobs inside loaded cross');
    for (const mob of mobManager.mobs) {
      const mcx = Math.floor(mob.position.x) >> 4;
      const mcz = Math.floor(mob.position.z) >> 4;
      assert.ok(
        world.getChunk(mcx, mcz) !== undefined,
        `Spawned mob ${mob.type} at chunk (${mcx}, ${mcz}) must reside in an already-loaded chunk`
      );
    }
  } finally {
    mobManager.dispose();
    world.dispose();
  }

  // 2. Distant single loaded chunk (62, 62) must not touch village chunk (1, 0) or neighbors
  const distantWorld = new World(scene, atlas, 2026, 'flat');
  const distantMobs = new MobManager(scene, distantWorld, sounds);
  try {
    distantWorld.getOrCreateChunk(62, 62);
    assert.equal(distantWorld.chunks.size, 1);

    distantMobs.spawnNaturalHerds(new THREE.Vector3(62 * 16 + 8, 6, 62 * 16 + 8));
    assert.equal(distantWorld.chunks.size, 1, 'spawnNaturalHerds must leave chunks.size unchanged when outer/village chunks are unloaded');
    assert.equal(distantWorld.getChunk(1, 0), undefined);
  } finally {
    distantMobs.dispose();
    distantWorld.dispose();
  }
});

test('N5-3: DayNightCycle eagerly paints only 1 active moon phase texture and lazily builds others on demand', () => {
  const scene = new THREE.Scene();
  const createdCanvases: any[] = [];
  let imageDataCount = 0;
  let putImageDataCount = 0;

  withMockDomEnv(
    {
      onCanvasCreated: (c) => createdCanvases.push(c),
      onImageDataCreated: (w, h) => {
        if (w === 256 && h === 256) imageDataCount++;
      },
      onPutImageData: (_c, img) => {
        if (img.width === 256 && img.height === 256) putImageDataCount++;
      },
    },
    () => {
      const dayNight = new DayNightCycle(scene);
      try {
        // Constructor paints sun, sunGlow, moonGlow (gradients) + ONLY 1 moon phase (createImageData/putImageData)
        assert.equal(dayNight.currentMoonPhase, 4);
        assert.equal(dayNight.moonTextures.length, 8);
        assert.equal(imageDataCount, 1, 'Only 1 initial moon phase texture should be painted during DayNightCycle boot');
        assert.equal(putImageDataCount, 1);
        assert.equal(createdCanvases.length, 4);

        for (let p = 0; p < 8; p++) {
          if (p === 4) {
            assert.ok(dayNight.moonTextures[p], 'Active phase 4 texture must be eagerly populated');
          } else {
            assert.equal(dayNight.moonTextures[p], undefined, `Inactive phase ${p} must remain unallocated at boot`);
          }
        }

        const moonMat = dayNight.moonMesh.material as THREE.MeshBasicMaterial;
        assert.strictEqual(moonMat.map, dayNight.moonTextures[4]);

        // Re-requesting cached phase (including wrap-around 12 -> 4) does not repaint
        assert.strictEqual(dayNight.ensureMoonPhaseTexture(4), dayNight.moonTextures[4]);
        assert.strictEqual(dayNight.ensureMoonPhaseTexture(12), dayNight.moonTextures[4]);
        assert.equal(putImageDataCount, 1);

        // Crossing day boundary in update() lazily paints phase 5 without painting remaining phases
        dayNight.dayDurationSeconds = 60;
        dayNight.isTimeAdvancing = true;
        dayNight.setTime(23990);
        dayNight.update(0.1, new THREE.Vector3(0, 64, 0), 1.0, 'overworld');

        assert.equal(dayNight.dayCount, 1);
        assert.equal(dayNight.currentMoonPhase, 5);
        assert.equal(putImageDataCount, 2);
        assert.ok(dayNight.moonTextures[5]);
        assert.strictEqual(moonMat.map, dayNight.moonTextures[5]);
        assert.equal(dayNight.moonTextures[0], undefined);
        assert.equal(dayNight.moonTextures[6], undefined);

        // Negative phase in setMoonPhase(-1) normalizes to 7 and lazily paints + caches
        const prevVersion = moonMat.version;
        dayNight.setMoonPhase(-1);
        assert.equal(dayNight.currentMoonPhase, 7);
        assert.equal(putImageDataCount, 3);
        assert.ok(dayNight.moonTextures[7]);
        assert.strictEqual(moonMat.map, dayNight.moonTextures[7]);
        assert.ok(moonMat.version > prevVersion);

        // Calling setMoonPhase(7) again hits cache
        dayNight.setMoonPhase(7);
        assert.equal(putImageDataCount, 3);

        // setDayCount(2) transitions to phase 6 and lazily paints
        dayNight.setDayCount(2);
        assert.equal(dayNight.dayCount, 2);
        assert.equal(dayNight.currentMoonPhase, 6);
        assert.equal(putImageDataCount, 4);
        assert.ok(dayNight.moonTextures[6]);
        assert.strictEqual(moonMat.map, dayNight.moonTextures[6]);
      } finally {
        dayNight.dispose();
      }
    }
  );
});

async function withMockWebAudioEnv(
  fn: (stats: {
    contexts: any[];
    createdBuffers: Array<{ channels: number; length: number; sampleRate: number; buffer: any }>;
    createdConvolvers: any[];
    createdDelays: any[];
    createdOscillators: any[];
  }) => Promise<void>
) {
  const prevWin = (globalThis as any).window;
  const contexts: any[] = [];
  const createdBuffers: Array<{ channels: number; length: number; sampleRate: number; buffer: any }> = [];
  const createdConvolvers: any[] = [];
  const createdDelays: any[] = [];
  const createdOscillators: any[] = [];

  const makeParam = (initial = 0) => ({
    value: initial,
    setValueAtTime() {},
    linearRampToValueAtTime() {},
    exponentialRampToValueAtTime() {},
    setTargetAtTime() {},
  });

  class FakeAudioContext {
    public sampleRate = 44100;
    public currentTime = 0;
    public state: 'running' | 'suspended' | 'closed' = 'running';
    public destination: any = { connected: [] };

    constructor() {
      contexts.push(this);
    }

    createGain() {
      return {
        gain: makeParam(1),
        connections: [] as any[],
        connect(dest: any) {
          this.connections.push(dest);
          return dest;
        },
      };
    }

    createBiquadFilter() {
      return {
        type: 'lowpass',
        frequency: makeParam(1000),
        Q: makeParam(1),
        connect(dest: any) {
          return dest;
        },
      };
    }

    createDelay() {
      const node = {
        delayTime: makeParam(0),
        connect(dest: any) {
          return dest;
        },
      };
      createdDelays.push(node);
      return node;
    }

    createStereoPanner() {
      return {
        pan: makeParam(0),
        connect(dest: any) {
          return dest;
        },
      };
    }

    createOscillator() {
      const osc = {
        type: 'sine',
        frequency: makeParam(440),
        connect(dest: any) {
          return dest;
        },
        start() {},
        stop() {},
      };
      createdOscillators.push(osc);
      return osc;
    }

    createConvolver() {
      const conv = {
        buffer: null as any,
        connections: [] as any[],
        connect(dest: any) {
          this.connections.push(dest);
          return dest;
        },
      };
      createdConvolvers.push(conv);
      return conv;
    }

    createBuffer(channels: number, length: number, sampleRate: number) {
      const channelData = Array.from({ length: channels }, () => new Float32Array(length));
      const buffer = {
        numberOfChannels: channels,
        length,
        sampleRate,
        duration: length / sampleRate,
        getChannelData: (ch: number) => channelData[ch],
      };
      createdBuffers.push({ channels, length, sampleRate, buffer });
      return buffer;
    }

    createBufferSource() {
      return {
        buffer: null as any,
        loop: false,
        connect(dest: any) {
          return dest;
        },
        start() {},
        stop() {},
      };
    }

    resume() {
      this.state = 'running';
      return Promise.resolve();
    }

    close() {
      this.state = 'closed';
      return Promise.resolve();
    }
  }

  (globalThis as any).window = {
    AudioContext: FakeAudioContext,
    addEventListener() {},
    setTimeout,
  };

  try {
    await fn({ contexts, createdBuffers, createdConvolvers, createdDelays, createdOscillators });
  } finally {
    if (prevWin === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = prevWin;
  }
}

test('N5-3: SoundManager & AmbientMusicPlayer defer noise and IR buffer synthesis off startAmbientMusic while keeping getNoiseBuffer sync fallback', async () => {
  // 1. Deferred synthesis path: 0 sync AudioBuffers on startAmbientMusic(), then 3 noise + 1 stereo 2.6s IR after timers run
  await withMockWebAudioEnv(async ({ contexts, createdBuffers, createdConvolvers, createdDelays, createdOscillators }) => {
    const sounds = new SoundManager();
    try {
      sounds.startAmbientMusic();
      assert.equal(contexts.length, 1);
      assert.equal(createdBuffers.length, 0, 'startAmbientMusic/ensureContext must defer heavy noise & IR buffers');
      assert.equal(createdConvolvers.length, 0, 'ConvolverNode IR must be deferred off startAmbientMusic');
      assert.equal(createdDelays.length, 2, 'Lightweight echo delay tail should wire immediately');
      assert.ok(createdOscillators.length > 0, 'Dry/delay ambient notes should start immediately');

      await new Promise((r) => setTimeout(r, 110));

      assert.equal(createdBuffers.length, 4, 'Deferred timers should synthesize 3 noise buffers + 1 stereo reverb IR');
      assert.equal(createdConvolvers.length, 1);
      assert.ok(createdConvolvers[0].buffer, 'ConvolverNode must receive deferred 2.6s stereo IR buffer');
      assert.equal(createdConvolvers[0].buffer.numberOfChannels, 2);
      assert.equal(createdConvolvers[0].buffer.length, Math.floor(44100 * 2.6));
      assert.ok(createdConvolvers[0].connections.length > 0);
    } finally {
      sounds.stopAmbientMusic();
      await contexts[0]?.close();
    }
  });

  // 2. Immediate synchronous getNoiseBuffer() fallback for early SFX without duplicating deferred buffers
  await withMockWebAudioEnv(async ({ contexts, createdBuffers, createdConvolvers }) => {
    const sounds = new SoundManager();
    try {
      sounds.startAmbientMusic();
      assert.equal(createdBuffers.length, 0);

      // Immediate short white-noise SFX synthesizes only noiseBuffer1s synchronously
      sounds.playDig('stone');
      assert.equal(createdBuffers.length, 1);
      assert.equal(createdBuffers[0].channels, 1);
      assert.equal(createdBuffers[0].length, 44100);

      // Second short white-noise SFX reuses cached noiseBuffer1s
      sounds.playBreak('stone');
      assert.equal(createdBuffers.length, 1);

      // Immediate pink-noise SFX synthesizes only pinkNoiseBuffer3s synchronously
      sounds.playFootstep('grass');
      assert.equal(createdBuffers.length, 2);
      assert.equal(createdBuffers[1].channels, 1);
      assert.equal(createdBuffers[1].length, 44100 * 3);

      // Deferred completion fills only remaining noiseBuffer3s + 2.6s stereo convolver IR
      await new Promise((r) => setTimeout(r, 110));
      assert.equal(createdBuffers.length, 4);
      assert.equal(createdConvolvers.length, 1);
    } finally {
      sounds.stopAmbientMusic();
      await contexts[0]?.close();
    }
  });

  // 3. Closed AudioContext guard prevents deferred allocation after teardown
  await withMockWebAudioEnv(async ({ contexts, createdBuffers, createdConvolvers }) => {
    const sounds = new SoundManager();
    const ctx = sounds.ensureContext();
    assert.equal(createdBuffers.length, 0);
    await ctx.close();
    await new Promise((r) => setTimeout(r, 110));
    assert.equal(contexts.length, 1);
    assert.equal(createdBuffers.length, 0);
    assert.equal(createdConvolvers.length, 0);
  });
});

test('N5-2 & Guardrails: GameEngine preserves zero dynamic import(), isTransitioningWorld guard, and MobModelBuilder / CSS trims', () => {
  const gameEngineSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'GameEngine.ts'), 'utf8');
  const codeOnly = stripBlockAndLineComments(gameEngineSrc);

  // Zero dynamic import() invariant keeps single GameEngine-*.js chunk
  assert.equal(/\bimport\s*\(/.test(codeOnly), false, 'GameEngine.ts must contain zero dynamic import() calls');

  // isTransitioningWorld guard around startWorld and startLoop
  assert.match(codeOnly, /private\s+isTransitioningWorld\s*:\s*boolean\s*=\s*false/);
  assert.match(
    codeOnly,
    /private\s+async\s+startWorld\s*\([^)]*\)\s*\{[\s\S]*?this\.isTransitioningWorld\s*=\s*true;[\s\S]*?try\s*\{[\s\S]*?\}\s*finally\s*\{\s*this\.isTransitioningWorld\s*=\s*false;\s*\}/
  );
  assert.match(
    codeOnly,
    /if\s*\(\s*this\.isTransitioningWorld\s*\)\s*\{\s*this\.lastTime\s*=\s*now;\s*this\.lastRenderTime\s*=\s*now;\s*this\.simClock\.reset\(\);\s*return;\s*\}/
  );

  // setupTitleVista restores isPureTitleWorld cleanly for unmodified overworld
  assert.match(
    codeOnly,
    /this\.isPureTitleWorld\s*=\s*this\.world\.currentDimension\s*===\s*['"]overworld['"]\s*&&\s*this\.world\.getDeltaCount\(\)\s*===\s*0\s*&&\s*!this\.isV1LegacyMode;/
  );

  // MobModelBuilder closed BoxGeometry parts drop redundant DoubleSide while fish tail keeps PlaneGeometry + DoubleSide
  const scene = new THREE.Scene();
  const sounds = new SoundManager();
  const bee = new Mob(101, MobType.BEE, new THREE.Vector3(0, 10, 0), scene, sounds);
  const dragon = new Mob(102, MobType.ENDER_DRAGON, new THREE.Vector3(0, 70, 0), scene, sounds);
  const cod = new Mob(103, MobType.COD, new THREE.Vector3(4, 30, 0), scene, sounds);
  const salmon = new Mob(104, MobType.SALMON, new THREE.Vector3(8, 30, 0), scene, sounds);
  try {
    assert.equal((bee.wingMeshes[0].material as THREE.Material).side, THREE.FrontSide);
    assert.equal((dragon.wingMeshes[0].children[0] as THREE.Mesh & { material: THREE.Material }).material.side, THREE.FrontSide);

    for (const fish of [cod, salmon]) {
      assert.equal((fish.fishFinMeshL!.material as THREE.Material).side, THREE.FrontSide);
      assert.ok(fish.fishFinMeshL!.geometry instanceof THREE.BoxGeometry);
      assert.equal((fish.fishTailMesh!.material as THREE.Material).side, THREE.DoubleSide);
      assert.ok(fish.fishTailMesh!.geometry instanceof THREE.PlaneGeometry);
    }
  } finally {
    bee.dispose();
    dragon.dispose();
    cod.dispose();
    salmon.dispose();
  }

  // Dead .v1-milestone-meta CSS rule stays absent
  const mainCss = fs.readFileSync(path.join(REPO_ROOT, 'src', 'styles', 'main.css'), 'utf8');
  assert.equal(mainCss.includes('.v1-milestone-meta'), false);
});
