import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';

import {
  applyEntityMaterialShader,
  SHARED_ENTITY_UNIFORMS,
} from '../src/world/shaders/EntityShader';
import { SplashSystem } from '../src/gameplay/SplashSystem';
import { Mob, MobType } from '../src/entities/Mob';
import { getSharedContactShadowResources } from '../src/entities/MobTextures';
import { SoundManager } from '../src/audio/SoundManager';
import { World } from '../src/world/World';
import { TextureAtlas } from '../src/textures/TextureAtlas';
import { DayNightCycle } from '../src/gameplay/DayNightCycle';
import { Game } from '../src/GameEngine';
import { BrewingGUI } from '../src/ui/BrewingGUI';
import { BrewingManager } from '../src/gameplay/BrewingManager';
import { Inventory } from '../src/gameplay/Inventory';
import { Block, ItemId } from '../src/world/BlockTypes';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

function stripBlockAndLineComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
}

function createMockElement(tag = 'div', id = '') {
  const classes = new Set<string>();
  const children: any[] = [];
  let _textContent = '';

  const el: any = {
    id,
    tagName: tag.toUpperCase(),
    width: 16,
    height: 16,
    children,
    dataset: {} as Record<string, string>,
    style: {} as Record<string, string>,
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
    addEventListener() {},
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
    closest() {
      return null;
    },
    getContext() {
      const baseCtx: Record<string, any> = {
        imageSmoothingEnabled: true,
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        globalAlpha: 1,
        createRadialGradient: () => ({ addColorStop() {} }),
        createLinearGradient: () => ({ addColorStop() {} }),
        createImageData: (w = 16, h = 16) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
        getImageData: (_x = 0, _y = 0, w = 16, h = 16) => ({
          width: w,
          height: h,
          data: new Uint8ClampedArray(w * h * 4),
        }),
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

function withMockDomEnv<T>(elementsById: Record<string, any>, fn: () => T): T {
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
    getElementById: (id: string) => elementsById[id] ?? null,
    createElement: (tag: string) => createMockElement(tag),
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

test('N6-1: EntityShader customProgramCacheKey omits onBeforeCompile source while preserving own-property keys', () => {
  // 1. Default materials without own customProgramCacheKey return voxel_entity_v1_<type>
  const stdMat = new THREE.MeshStandardMaterial({ color: 0xffffff });
  const lambMat = new THREE.MeshLambertMaterial({ color: 0xdddddd });
  const basicMat = new THREE.MeshBasicMaterial({ color: 0xaaaaaa });

  applyEntityMaterialShader(stdMat, SHARED_ENTITY_UNIFORMS);
  applyEntityMaterialShader(lambMat, SHARED_ENTITY_UNIFORMS);
  applyEntityMaterialShader(basicMat, SHARED_ENTITY_UNIFORMS);

  try {
    const stdKey = stdMat.customProgramCacheKey();
    const lambKey = lambMat.customProgramCacheKey();
    const basicKey = basicMat.customProgramCacheKey();

    assert.equal(stdKey, 'voxel_entity_v1_MeshStandardMaterial');
    assert.equal(lambKey, 'voxel_entity_v1_MeshLambertMaterial');
    assert.equal(basicKey, 'voxel_entity_v1_MeshBasicMaterial');

    for (const [mat, key] of [
      [stdMat, stdKey],
      [lambMat, lambKey],
      [basicMat, basicKey],
    ] as const) {
      assert.equal(key.includes('function'), false, 'Cache key must not leak JS function source');
      assert.equal(key.includes('uEntityLightGrid'), false, 'Cache key must not embed onBeforeCompile shader code');
      assert.equal(key.includes('vEntWorldPos'), false, 'Cache key must not embed onBeforeCompile body');
      assert.equal(key.includes(mat.onBeforeCompile.toString()), false);
    }

    // Re-applying must remain idempotent
    applyEntityMaterialShader(stdMat, SHARED_ENTITY_UNIFORMS);
    assert.equal(stdMat.customProgramCacheKey(), 'voxel_entity_v1_MeshStandardMaterial');
  } finally {
    stdMat.dispose();
    lambMat.dispose();
    basicMat.dispose();
  }

  // 2. Custom onBeforeCompile without own customProgramCacheKey still runs baseOnBefore without leaking its source
  const preHookMat = new THREE.MeshStandardMaterial({ color: 0xffffff });
  let baseOnBeforeCalls = 0;
  preHookMat.onBeforeCompile = () => {
    baseOnBeforeCalls++;
  };
  applyEntityMaterialShader(preHookMat, SHARED_ENTITY_UNIFORMS);
  try {
    assert.equal(preHookMat.customProgramCacheKey(), 'voxel_entity_v1_MeshStandardMaterial');
    const mockShader = {
      uniforms: {} as Record<string, THREE.IUniform>,
      vertexShader: '#include <common>\nvoid main() {\n#include <project_vertex>\n}',
      fragmentShader:
        '#include <common>\nvoid main() {\n#include <lights_fragment_end>\n#include <opaque_fragment>\n#include <fog_fragment>\n}',
    } as unknown as THREE.WebGLProgramParametersWithUniforms;
    preHookMat.onBeforeCompile(mockShader, {} as THREE.WebGLRenderer);
    assert.equal(baseOnBeforeCalls, 1, 'Existing own onBeforeCompile hook must still run before EntityShader patch');
    assert.ok(mockShader.fragmentShader.includes('uEntityLightGrid'));
  } finally {
    preHookMat.dispose();
  }

  // 3. Explicit own-property customProgramCacheKey is preserved; explicit prototype ref is ignored
  const customKeyMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
  customKeyMat.customProgramCacheKey = () => 'custom_banner_v2';
  applyEntityMaterialShader(customKeyMat, SHARED_ENTITY_UNIFORMS);

  const protoRefMat = new THREE.MeshStandardMaterial({ color: 0xffffff });
  protoRefMat.customProgramCacheKey = THREE.Material.prototype.customProgramCacheKey;
  applyEntityMaterialShader(protoRefMat, SHARED_ENTITY_UNIFORMS);

  try {
    assert.equal(customKeyMat.customProgramCacheKey(), 'voxel_entity_v1_custom_banner_v2');
    assert.equal(protoRefMat.customProgramCacheKey(), 'voxel_entity_v1_MeshStandardMaterial');
  } finally {
    customKeyMat.dispose();
    protoRefMat.dispose();
  }
});

test('N6-1: SplashSystem rippleMat, MobModelBuilder fish tail, World waterMaterial, and DayNightCycle celestial material invariants', () => {
  const scene = new THREE.Scene();
  const sounds = new SoundManager();

  // 1. SplashSystem rippleMat uses FrontSide (avoiding DoubleSide two-pass split)
  const splash = new SplashSystem(scene);
  try {
    const rippleMesh = splash.group.getObjectByName('InstancedWaterRipples') as THREE.InstancedMesh | undefined;
    const dropletMesh = splash.group.getObjectByName('InstancedWaterDroplets') as THREE.InstancedMesh | undefined;
    assert.ok(rippleMesh, 'InstancedWaterRipples must exist on SplashSystem group');
    assert.ok(dropletMesh, 'InstancedWaterDroplets must exist on SplashSystem group');

    const rippleMat = rippleMesh.material as THREE.MeshBasicMaterial;
    const dropletMat = dropletMesh.material as THREE.MeshBasicMaterial;
    assert.equal(rippleMat.side, THREE.FrontSide);
    assert.equal(rippleMat.transparent, true);
    assert.equal(rippleMat.depthWrite, false);
    assert.equal(dropletMat.side, THREE.FrontSide);
  } finally {
    splash.dispose();
  }

  // 2. MobModelBuilder buildFish tail retains DoubleSide + transparent while setting forceSinglePass: true
  const cod = new Mob(201, MobType.COD, new THREE.Vector3(0, 30, 0), scene, sounds);
  const salmon = new Mob(202, MobType.SALMON, new THREE.Vector3(4, 30, 0), scene, sounds);
  try {
    for (const fish of [cod, salmon]) {
      const tailMat = fish.fishTailMesh!.material as THREE.MeshLambertMaterial;
      assert.equal(tailMat.transparent, true);
      assert.equal(tailMat.side, THREE.DoubleSide);
      assert.equal(tailMat.forceSinglePass, true);
      assert.equal((fish.fishFinMeshL!.material as THREE.Material).side, THREE.FrontSide);
    }
  } finally {
    cod.dispose();
    salmon.dispose();
  }

  // 3. World waterMaterial sets forceSinglePass: true and getLodMaterial() exposes horizon_lod_v3
  withMockDomEnv({}, () => {
    const atlas = new TextureAtlas({ deferPbr: true });
    const world = new World(scene, atlas, 2026, 'flat');
    try {
      assert.equal(world.waterMaterial.transparent, true);
      assert.equal(world.waterMaterial.depthWrite, false);
      assert.equal(world.waterMaterial.side, THREE.DoubleSide);
      assert.equal(world.waterMaterial.forceSinglePass, true);

      const lodMat = world.getLodMaterial();
      assert.ok(lodMat instanceof THREE.MeshLambertMaterial);
      assert.equal(lodMat.customProgramCacheKey(), 'horizon_lod_v3');
    } finally {
      world.dispose();
    }

    // 4. DayNightCycle celestial billboards use FrontSide (plane local +Z oriented via lookAt)
    const dayNight = new DayNightCycle(scene);
    try {
      for (const mesh of [
        dayNight.sunMesh,
        dayNight.sunGlowMesh,
        dayNight.moonMesh,
        dayNight.moonGlowMesh,
      ]) {
        const mat = mesh.material as THREE.MeshBasicMaterial;
        assert.equal(mat.side, THREE.FrontSide);
        assert.equal(mat.transparent, true);
        assert.equal(mat.depthWrite, false);
      }
      assert.equal((dayNight.sunGlowMesh.material as THREE.Material).blending, THREE.AdditiveBlending);
      assert.equal((dayNight.moonGlowMesh.material as THREE.Material).blending, THREE.AdditiveBlending);
    } finally {
      dayNight.dispose();
    }
  });
});

test('N6-2 & N6-3: GameEngine zero dynamic import(), per-GUI lazy factories, and BrewingGUI.onStandUpdated rebind', () => {
  const gameEngineSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'GameEngine.ts'), 'utf8');
  const coopSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'multiplayer', 'CoopCoordinator.ts'), 'utf8');
  const gameCode = stripBlockAndLineComments(gameEngineSrc);
  const coopCode = stripBlockAndLineComments(coopSrc);

  // Zero dynamic import() keeps a single GameEngine-*.js chunk
  assert.equal(/\bimport\s*\(/.test(gameCode), false, 'GameEngine.ts must contain zero dynamic import() calls');

  // Legacy bulk / Vista GUI warming methods must be completely absent
  assert.equal(gameCode.includes('ensureSecondaryGuis'), false);
  assert.equal(gameCode.includes('warmNextSecondaryGui'), false);
  assert.equal(coopCode.includes('ensureSecondaryGuis'), false);

  // Per-GUI lazy factories exist and only each matching open callback calls its helper
  for (const methodName of [
    'ensureTradingGui',
    'ensureFurnaceGui',
    'ensureChestGui',
    'ensureEnchantingGui',
    'ensureBrewingGui',
  ]) {
    assert.match(gameCode, new RegExp(`private\\s+${methodName}\\s*\\(`));
  }

  assert.match(gameCode, /this\.interaction\.onOpenTrading\s*=\s*\(\)\s*=>\s*\{[\s\S]*?this\.ensureTradingGui\(\)\.open\(\);/);
  assert.match(gameCode, /this\.interaction\.onOpenFurnace\s*=\s*\(pos\)\s*=>\s*\{[\s\S]*?this\.ensureFurnaceGui\(\)\.open\(pos\);/);
  assert.match(gameCode, /this\.interaction\.onOpenChest\s*=\s*\(pos\)\s*=>\s*\{[\s\S]*?this\.ensureChestGui\(\)\.open\(pos\);/);
  assert.match(gameCode, /this\.interaction\.onOpenEnchanting\s*=\s*\(pos\)\s*=>\s*\{[\s\S]*?this\.ensureEnchantingGui\(\)\.open\(pos\);/);
  assert.match(gameCode, /this\.interaction\.onOpenBrewing\s*=\s*\(pos\)\s*=>\s*\{[\s\S]*?this\.ensureBrewingGui\(\)\.open\(pos\);/);
  assert.equal(
    (gameCode.match(/this\.mobManager\.onVillagerInteract\s*=\s*\(\)\s*=>\s*\{[\s\S]*?this\.ensureTradingGui\(\)\.open\(\);/g) || [])
      .length,
    2
  );

  // startWorld() must NOT eagerly build secondary GUIs (only lazy onVillagerInteract handler may reference ensureTradingGui),
  // and must rebind brewingManager.onStandUpdated
  const startWorldStart = gameCode.indexOf('private async startWorld(');
  const startWorldEnd = gameCode.indexOf('private quitToTitle(');
  assert.ok(startWorldStart >= 0 && startWorldEnd > startWorldStart);
  const startWorldBody = gameCode.slice(startWorldStart, startWorldEnd);
  assert.equal(
    /new\s+(?:Trading|Furnace|Chest|Enchanting|Brewing)GUI\b/.test(startWorldBody),
    false,
    'startWorld() must not directly instantiate secondary GUIs'
  );
  const startWorldLazyCalls = startWorldBody.match(/ensure(?:Trading|Furnace|Chest|Enchanting|Brewing)Gui\s*\(/g) || [];
  assert.equal(
    startWorldLazyCalls.length,
    1,
    'startWorld() may only reference a lazy GUI helper inside the deferred onVillagerInteract callback'
  );
  assert.match(
    startWorldBody,
    /if\s*\(\s*this\.brewingGui\s*\)\s*\{\s*this\.brewingGui\.brewingManager\s*=\s*this\.brewingManager;\s*this\.brewingManager\.onStandUpdated\s*=\s*\(\)\s*=>\s*\{\s*if\s*\(\s*this\.brewingGui\?\.isOpen\s*\)\s*this\.brewingGui\.render\(\);\s*\};\s*\}/
  );

  // Runtime test of Game.prototype.ensureBrewingGui isolation + BrewingGUI.onStandUpdated rebind across worlds
  const domEls: Record<string, any> = {
    'brewing-screen': createMockElement('div', 'brewing-screen'),
    'brewing-fuel-slot': createMockElement('div', 'brewing-fuel-slot'),
    'brewing-ingredient-slot': createMockElement('div', 'brewing-ingredient-slot'),
    'brewing-bottle-0': createMockElement('div', 'brewing-bottle-0'),
    'brewing-bottle-1': createMockElement('div', 'brewing-bottle-1'),
    'brewing-bottle-2': createMockElement('div', 'brewing-bottle-2'),
    'brewing-fuel-fill': createMockElement('div', 'brewing-fuel-fill'),
    'brewing-progress-fill': createMockElement('div', 'brewing-progress-fill'),
    'brewing-player-slots': createMockElement('div', 'brewing-player-slots'),
    'brewing-hotbar-slots': createMockElement('div', 'brewing-hotbar-slots'),
    'brewing-touch-actions': createMockElement('div', 'brewing-touch-actions'),
    'brewing-close-btn': createMockElement('button', 'brewing-close-btn'),
  };
  domEls['brewing-screen'].classList.add('hidden');

  withMockDomEnv(domEls, () => {
    const atlas = new TextureAtlas({ deferPbr: true });
    const sounds = new SoundManager();
    const firstManager = new BrewingManager();
    const fakeGame = Object.create(Game.prototype) as any;
    fakeGame.player = {
      isOpen: false,
      controls: {
        unlockPointer() {},
        lockPointer() {},
      },
    };
    fakeGame.inventory = new Inventory();
    fakeGame.brewingManager = firstManager;
    fakeGame.atlas = atlas;
    fakeGame.sounds = sounds;
    fakeGame.dragDrop = {
      bindSlotPress() {},
      bindTooltip() {},
      setTouchActionMode() {},
      handleSlotInteraction() {},
      setContainerOpen() {},
      returnHeldToInventory() {},
      hideTooltip() {},
      renderSlotContent() {},
    };
    fakeGame.tradingGui = null;
    fakeGame.furnaceGui = null;
    fakeGame.chestGui = null;
    fakeGame.enchantingGui = null;
    fakeGame.brewingGui = null;

    const gui: BrewingGUI = fakeGame.ensureBrewingGui();
    assert.ok(gui instanceof BrewingGUI);
    assert.strictEqual(fakeGame.ensureBrewingGui(), gui);
    assert.equal(fakeGame.tradingGui, null);
    assert.equal(fakeGame.furnaceGui, null);
    assert.equal(fakeGame.chestGui, null);
    assert.equal(fakeGame.enchantingGui, null);

    // Simulate second-world BrewingManager replacement + rebind from startWorld()
    const secondManager = new BrewingManager();
    fakeGame.brewingManager = secondManager;
    gui.brewingManager = secondManager;
    secondManager.onStandUpdated = () => {
      if (gui.isOpen) gui.render();
    };

    let renderCalls = 0;
    const origRender = gui.render.bind(gui);
    gui.render = () => {
      renderCalls++;
      origRender();
    };

    const stand = secondManager.getOrCreateStand(10, 64, 12);
    stand.fuel = { id: ItemId.BLAZE_POWDER, count: 1 };
    stand.ingredient = { id: ItemId.NETHER_WART, count: 1 };
    stand.bottles[0] = { id: ItemId.WATER_BOTTLE, count: 1 };

    // Closed GUI must not render on stand update
    secondManager.update(0.1);
    assert.equal(renderCalls, 0);

    // Open GUI must re-render when the rebound second-world BrewingManager completes a brew
    gui.open({ x: 10, y: 64, z: 12 });
    assert.equal(gui.isOpen, true);
    const rendersAtOpen = renderCalls;
    secondManager.update(BrewingManager.MAX_BREW_TIME);
    assert.ok(renderCalls > rendersAtOpen, 'Rebound onStandUpdated must trigger BrewingGUI.render() when open');
    assert.equal(stand.bottles[0]?.id, ItemId.AWKWARD_POTION);
    assert.equal(Block.BREWING_STAND > 0, true);
  });
});

test('N6-3: Game.stepIdleShaderWarmup() runs incrementally post-Vista via renderer.compile and handles headless/missing compile safely', () => {
  const gameEngineSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'GameEngine.ts'), 'utf8');
  const gameCode = stripBlockAndLineComments(gameEngineSrc);

  // Verify Vista loop wiring, state resets, disposal hooks, and zero compileAsync polling in GameEngine.ts
  assert.equal(gameCode.includes('compileAsync'), false, 'GameEngine.ts must avoid Three r160 compileAsync polling timer');
  assert.match(
    gameCode,
    /else\s+if\s*\(\s*this\.isVistaRevealed\s*&&\s*!this\.isTransitioningWorld\s*\)\s*\{\s*this\.stepIdleShaderWarmup\(\);\s*\}/
  );
  assert.equal((gameCode.match(/this\.idleShaderWarmupStep\s*=\s*0;\s*this\.idleShaderWarmupDone\s*=\s*false;/g) || []).length, 2);
  assert.match(gameCode, /public\s+dispose\s*\(\)\s*\{[\s\S]*?this\.disposeWarmupProbeMaterials\(\);/);

  withMockDomEnv({}, () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(75, 1, 0.1, 100);
    const atlas = new TextureAtlas({ deferPbr: true });
    const world = new World(scene, atlas, 2026, 'flat');

    const makeFakeGame = (renderer: any, opts?: { lodRadiusChunks?: number }) => {
      const g = Object.create(Game.prototype) as any;
      g.isInGame = false;
      g.isVistaRevealed = true;
      g.isTransitioningWorld = false;
      g.mainMenu = { pendingWorldLaunch: null };
      g.idleShaderWarmupStep = 0;
      g.idleShaderWarmupDone = false;
      g.warmupProbeMaterials = new Map<string, THREE.Material>();
      g.renderer = renderer;
      g.scene = scene;
      g.camera = camera;
      g.atlas = atlas;
      g.world = world;
      if (opts?.lodRadiusChunks !== undefined) {
        world.lodManager.lodRadiusChunks = opts.lodRadiusChunks;
      }
      return g;
    };

    try {
      // 1. Guards: does not run when Vista isn't revealed, or in-game, or transitioning, or world launch pending
      let compileCount = 0;
      let compileAsyncCount = 0;
      const guardedGame = makeFakeGame({
        compile: () => {
          compileCount++;
        },
        compileAsync: async () => {
          compileAsyncCount++;
        },
      });
      guardedGame.isVistaRevealed = false;
      assert.equal(guardedGame.stepIdleShaderWarmup(), false);
      guardedGame.isVistaRevealed = true;
      guardedGame.isInGame = true;
      assert.equal(guardedGame.stepIdleShaderWarmup(), false);
      guardedGame.isInGame = false;
      guardedGame.isTransitioningWorld = true;
      assert.equal(guardedGame.stepIdleShaderWarmup(), false);
      guardedGame.isTransitioningWorld = false;
      guardedGame.mainMenu.pendingWorldLaunch = { id: 'world_1' };
      assert.equal(guardedGame.stepIdleShaderWarmup(), false);
      assert.equal(compileCount, 0);
      assert.equal(compileAsyncCount, 0);

      // 2. Headless renderer without compile (even if compileAsync exists) resolves immediately without throwing
      const headlessGame = makeFakeGame({});
      assert.equal(headlessGame.stepIdleShaderWarmup(), true);
      assert.equal(headlessGame.idleShaderWarmupDone, true);

      let skippedCompileAsyncCalls = 0;
      const asyncOnlyGame = makeFakeGame({
        compileAsync: async () => {
          skippedCompileAsyncCalls++;
        },
      });
      assert.equal(asyncOnlyGame.stepIdleShaderWarmup(), true);
      assert.equal(asyncOnlyGame.idleShaderWarmupDone, true);
      assert.equal(skippedCompileAsyncCalls, 0);

      // 3. Full incremental warmup (step 0 renderer.compile(scene, camera) + 14 single-step probes) with LOD active
      const sceneCompiles: Array<{ obj: THREE.Object3D; cam: THREE.Camera; targetScene: THREE.Scene | undefined }> = [];
      const compiledProbes: Array<{ mesh: THREE.Object3D; cam: THREE.Camera; targetScene: THREE.Scene | undefined }> = [];
      let fullGameCompileAsyncCalls = 0;
      const fullGame = makeFakeGame(
        {
          compileAsync: async () => {
            fullGameCompileAsyncCalls++;
          },
          compile: (obj: THREE.Object3D, cam: THREE.Camera, targetScene?: THREE.Scene) => {
            if (obj === scene) {
              sceneCompiles.push({ obj, cam, targetScene });
            } else {
              compiledProbes.push({ mesh: obj, cam, targetScene });
            }
          },
        },
        { lodRadiusChunks: 16 }
      );

      // Step 0: renderer.compile(this.scene, this.camera) directly (never compileAsync)
      assert.equal(fullGame.stepIdleShaderWarmup(), false);
      assert.equal(fullGameCompileAsyncCalls, 0);
      assert.equal(sceneCompiles.length, 1);
      assert.strictEqual(sceneCompiles[0].obj, scene);
      assert.strictEqual(sceneCompiles[0].cam, camera);
      assert.equal(sceneCompiles[0].targetScene, undefined);
      assert.equal(compiledProbes.length, 0);

      // Track geometry disposal across steps 1..14
      const origGeoDispose = THREE.BufferGeometry.prototype.dispose;
      let disposedProbeGeos = 0;
      THREE.BufferGeometry.prototype.dispose = function patchedDispose(this: THREE.BufferGeometry) {
        disposedProbeGeos++;
        return origGeoDispose.call(this);
      };

      try {
        for (let step = 1; step <= 13; step++) {
          assert.equal(fullGame.stepIdleShaderWarmup(), false, `Step ${step} should keep advancing`);
          assert.equal(compiledProbes.length, step, 'Must compile at most 1 probe per idle frame');
        }
        assert.equal(fullGame.stepIdleShaderWarmup(), true, 'Step 14 must mark idle warmup complete');
        assert.equal(compiledProbes.length, 14);
        assert.equal(disposedProbeGeos, 14, 'Every temporary probe BufferGeometry must be disposed immediately');

        // Additional calls after completion are strict no-ops
        assert.equal(fullGame.stepIdleShaderWarmup(), true);
        assert.equal(compiledProbes.length, 14);
      } finally {
        THREE.BufferGeometry.prototype.dispose = origGeoDispose;
      }

      // Verify all probes compiled against `this.scene`, LOD probe carries `aIsWater`, and persistent mats remain separate
      for (const entry of compiledProbes) {
        assert.strictEqual(entry.cam, camera);
        assert.strictEqual(entry.targetScene, scene);
      }

      const lodEntry = compiledProbes[11].mesh as THREE.Mesh;
      assert.ok(lodEntry.geometry.getAttribute('aIsWater'), 'LOD warmup probe must supply aIsWater attribute');
      assert.strictEqual(lodEntry.material, world.getLodMaterial());

      const contactEntry = compiledProbes[10].mesh as THREE.Mesh;
      assert.strictEqual(contactEntry.material, getSharedContactShadowResources().mat);

      // Verify cached probe materials dispose cleanly while persistent shared materials are NOT disposed
      assert.equal(fullGame.warmupProbeMaterials.size, 12);
      const persistentContactMat = getSharedContactShadowResources().mat;
      const persistentLodMat = world.getLodMaterial()!;
      let contactDisposed = false;
      let lodDisposed = false;
      const origContactDispose = persistentContactMat.dispose.bind(persistentContactMat);
      const origLodDispose = persistentLodMat.dispose.bind(persistentLodMat);
      persistentContactMat.dispose = () => {
        contactDisposed = true;
        origContactDispose();
      };
      persistentLodMat.dispose = () => {
        lodDisposed = true;
        origLodDispose();
      };

      let probeDisposedCount = 0;
      for (const mat of fullGame.warmupProbeMaterials.values()) {
        const origMatDispose = mat.dispose.bind(mat);
        mat.dispose = () => {
          probeDisposedCount++;
          origMatDispose();
        };
      }

      fullGame.disposeWarmupProbeMaterials();
      assert.equal(probeDisposedCount, 12);
      assert.equal(fullGame.warmupProbeMaterials.size, 0);
      assert.equal(contactDisposed, false, 'Persistent shared contact shadow material must not be disposed by probe cleanup');
      assert.equal(lodDisposed, false, 'Persistent LOD material must not be disposed by probe cleanup');

      // 5. When lodRadiusChunks === 0 and compile throws, warmup still completes safely and disposes geometries
      const noLodThrowingGame = makeFakeGame(
        {
          compile: () => {
            throw new Error('simulated compile error');
          },
        },
        { lodRadiusChunks: 0 }
      );
      let completed = false;
      for (let i = 0; i < 20; i++) {
        completed = noLodThrowingGame.stepIdleShaderWarmup();
        if (completed) break;
      }
      assert.equal(completed, true);
      assert.equal(noLodThrowingGame.warmupProbeMaterials.has('distant-lod'), false);
      noLodThrowingGame.disposeWarmupProbeMaterials();
    } finally {
      world.dispose();
    }
  });
});
