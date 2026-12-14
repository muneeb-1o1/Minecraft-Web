import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';

import {
  DEFAULT_KEYBINDS,
  KEYBIND_ACTIONS,
  KEYBIND_LABELS,
  formatKeyCode,
  rebindAction,
  sanitizeKeybinds,
} from '../src/player/Keybinds';
import { Controls } from '../src/player/Controls';
import { Player } from '../src/player/Player';
import { World } from '../src/world/World';
import { TextureAtlas } from '../src/textures/TextureAtlas';
import { SoundManager } from '../src/audio/SoundManager';
import { OptionsManager } from '../src/ui/Options';
import { DayNightCycle } from '../src/gameplay/DayNightCycle';
import { DebugScreen } from '../src/ui/DebugScreen';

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
    textContent: '',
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
    replaceChildren(...nodes: any[]) {
      children.length = 0;
      children.push(...nodes);
    },
    getContext() {
      return {
        imageSmoothingEnabled: true,
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        globalAlpha: 1,
        fillRect() {},
        strokeRect() {},
        clearRect() {},
        drawImage() {},
        beginPath() {},
        closePath() {},
        moveTo() {},
        lineTo() {},
        fill() {},
        stroke() {},
        save() {},
        restore() {},
        translate() {},
        scale() {},
        arc() {},
        createRadialGradient() {
          return { addColorStop() {} };
        },
        createLinearGradient() {
          return { addColorStop() {} };
        },
        createImageData(w = 16, h = 16) {
          return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
        },
        getImageData(_x = 0, _y = 0, w = 16, h = 16) {
          return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
        },
        putImageData() {},
      };
    },
    toDataURL() {
      return 'data:image/png;base64,';
    },
    focus() {},
    click() {
      el.dispatchEvent({ type: 'click', stopPropagation() {}, preventDefault() {} });
    },
    set innerHTML(_v: string) {
      throw new Error('innerHTML setter must not be used on accessible dynamic UI nodes');
    },
    get innerHTML() {
      return '';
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
  fn: (env: {
    win: any;
    doc: any;
    canvas: any;
  }) => T
): T {
  const prevWin = (globalThis as any).window;
  const prevDoc = (globalThis as any).document;

  const win = createEventSpyTarget() as any;
  win.matchMedia = () => ({ matches: false });

  const body = createMockElement('body');
  const documentElement = createMockElement('html');

  const doc = createEventSpyTarget() as any;
  doc.activeElement = null;
  doc.pointerLockElement = null;
  doc.body = body;
  doc.documentElement = documentElement;
  doc.createElement = (tag: string) => createMockElement(tag);
  doc.getElementById = (id: string) => elementsById[id] ?? null;
  doc.querySelector = () => null;
  doc.exitPointerLock = () => {};

  const canvas = createEventSpyTarget() as any;
  canvas.focus = () => {};
  canvas.requestPointerLock = () => undefined;

  (globalThis as any).window = win;
  (globalThis as any).document = doc;

  try {
    return fn({ win, doc, canvas });
  } finally {
    if (prevWin === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = prevWin;
    if (prevDoc === undefined) delete (globalThis as any).document;
    else (globalThis as any).document = prevDoc;
  }
}

function makeGamepad(opts: {
  connected?: boolean;
  axes?: number[];
  pressedButtons?: number[];
  buttonValues?: Record<number, number>;
}): Gamepad {
  const buttons: GamepadButton[] = Array.from({ length: 16 }, (_, idx) => {
    const val = opts.buttonValues?.[idx];
    const pressed = opts.pressedButtons?.includes(idx) ?? false;
    return {
      pressed,
      touched: pressed || (val ?? 0) > 0,
      value: val ?? (pressed ? 1 : 0),
    };
  });
  return {
    id: 'Standard Test Gamepad',
    index: 0,
    connected: opts.connected ?? true,
    mapping: 'standard',
    axes: opts.axes ?? [0, 0, 0, 0],
    buttons,
    timestamp: Date.now(),
    vibrationActuator: undefined as any,
    hapticActuators: [],
  };
}

test('Wave5 U-1: Keybinds conflict swapping, sanitization, formatting, and Escape protection', () => {
  assert.equal(KEYBIND_ACTIONS.length, 20);
  for (const action of KEYBIND_ACTIONS) {
    assert.ok(KEYBIND_LABELS[action], `Missing label for ${action}`);
    assert.ok(DEFAULT_KEYBINDS[action], `Missing default key for ${action}`);
  }

  // Swapping conflicting key
  const swapped = rebindAction(DEFAULT_KEYBINDS, 'jump', 'KeyW');
  assert.equal(swapped.jump, 'KeyW');
  assert.equal(swapped.moveForward, 'Space');
  assert.equal(DEFAULT_KEYBINDS.jump, 'Space', 'DEFAULT_KEYBINDS must remain immutable');

  // Escape and invalid codes are ignored
  const escAttempt = rebindAction(DEFAULT_KEYBINDS, 'jump', 'Escape');
  assert.equal(escAttempt.jump, 'Space');
  const badAttempt = rebindAction(DEFAULT_KEYBINDS, 'inventory', '<script>');
  assert.equal(badAttempt.inventory, 'KeyE');

  // Sanitization resolves duplicate assignments and garbage entries
  const sanitized = sanitizeKeybinds({
    moveForward: 'KeyU',
    moveBack: 'KeyU',
    jump: 'Escape',
    chat: 'not valid!',
  });
  assert.equal(sanitized.moveForward, 'KeyU');
  assert.notEqual(sanitized.moveBack, 'KeyU');
  assert.equal(new Set(Object.values(sanitized)).size, KEYBIND_ACTIONS.length);

  assert.equal(formatKeyCode('KeyW'), 'W');
  assert.equal(formatKeyCode('Digit4'), '4');
  assert.equal(formatKeyCode('ShiftLeft'), 'L Shift');
  assert.equal(formatKeyCode('ControlLeft'), 'L Ctrl');
  assert.equal(formatKeyCode('Space'), 'Space');
});

test('Wave5 U-1: Controls custom keybinds, legacy aliases, and W3C Gamepad polling lifecycle', () => {
  withDomEnv({}, ({ win, canvas }) => {
    const controls = new Controls(canvas);
    controls.isLocked = true;

    let invToggles = 0;
    let drops = 0;
    let pauses = 0;
    let views = 0;
    let flyDoubleTaps = 0;
    let leftClicks = 0;
    let rightClicks = 0;
    let rightUps = 0;
    const slotCycles: number[] = [];

    controls.onToggleInventory = () => invToggles++;
    controls.onDropItem = () => drops++;
    controls.onTogglePause = () => pauses++;
    controls.onTogglePerspective = () => views++;
    controls.onToggleFly = (src) => {
      if (src === 'double_space') flyDoubleTaps++;
    };
    controls.onLeftClick = () => leftClicks++;
    controls.onRightClick = () => rightClicks++;
    controls.onRightClickUp = () => rightUps++;
    controls.onSlotCycle = (delta) => slotCycles.push(delta);

    // Custom keybinds route isActionDown and hotkeys
    controls.setKeybinds({ inventory: 'KeyU', moveForward: 'KeyI' });
    win.emit('keydown', { code: 'KeyI', repeat: false, preventDefault() {} });
    assert.equal(controls.isActionDown('moveForward'), true);
    win.emit('keydown', { code: 'KeyW', repeat: false, preventDefault() {} });
    // Even if KeyW is pressed, moveForward is bound to KeyI
    win.emit('keyup', { code: 'KeyI' });
    assert.equal(controls.isActionDown('moveForward'), false);

    win.emit('keydown', { code: 'KeyE', repeat: false, preventDefault() {} });
    assert.equal(invToggles, 0, 'Unbound default KeyE should not open inventory once rebound to KeyU');
    win.emit('keydown', { code: 'KeyU', repeat: false, preventDefault() {} });
    assert.equal(invToggles, 1);

    // Backward compatibility aliases on defaults
    win.emit('keydown', { code: 'ShiftRight', repeat: false, preventDefault() {} });
    assert.equal(controls.isActionDown('sneak'), true);
    win.emit('keyup', { code: 'ShiftRight' });
    assert.equal(controls.isActionDown('sneak'), false);

    // Gamepad deadzone (< 0.18 ignored)
    controls.pollGamepad(0.016, [makeGamepad({ axes: [0.12, -0.15, 0.1, -0.1] })]);
    assert.equal(controls.moveAxisX, 0);
    assert.equal(controls.moveAxisY, 0);
    assert.equal(controls.mouseLook.dx, 0);
    assert.equal(controls.mouseLook.dy, 0);

    // Active touch joystick must NOT be overwritten by idle gamepad
    (controls as any).joystickTouchId = 42;
    controls.moveAxisX = 0.75;
    controls.moveAxisY = -0.4;
    controls.pollGamepad(0.016, [makeGamepad({ axes: [0, 0, 0, 0] })]);
    assert.equal(controls.moveAxisX, 0.75);
    assert.equal(controls.moveAxisY, -0.4);
    (controls as any).joystickTouchId = null;
    controls.moveAxisX = 0;
    controls.moveAxisY = 0;

    // Active sticks + edge-triggered buttons + triggers
    controls.pollGamepad(0.05, [
      makeGamepad({
        axes: [0.59, -0.59, 0.5, -0.5],
        pressedButtons: [0, 1, 2, 3, 4, 6, 7, 9, 10, 11],
      }),
    ]);

    assert.ok(controls.moveAxisX > 0.49 && controls.moveAxisX < 0.52);
    assert.ok(controls.moveAxisY > 0.49 && controls.moveAxisY < 0.52);
    assert.ok(controls.mouseLook.dx > 0);
    assert.ok(controls.mouseLook.dy < 0);
    assert.equal(controls.isActionDown('jump'), true);
    assert.equal(controls.isActionDown('sneak'), true);
    assert.equal(controls.isActionDown('sprint'), true);
    assert.equal(invToggles, 2);
    assert.equal(drops, 1);
    assert.equal(pauses, 1);
    assert.equal(views, 1);
    assert.equal(leftClicks, 1);
    assert.equal(rightClicks, 1);
    assert.equal(controls.mouseLeftDown, true);
    assert.equal(controls.mouseRightDown, true);
    assert.deepEqual(slotCycles, [-1]);

    // Holding does not re-trigger edge events; RB triggers +1
    controls.pollGamepad(0.016, [makeGamepad({ pressedButtons: [5, 6, 7] })]);
    assert.equal(invToggles, 2);
    assert.deepEqual(slotCycles, [-1, 1]);

    // Disconnect cleanly releases axes, holds, and triggers
    controls.pollGamepad(0.016, [null]);
    assert.equal(controls.moveAxisX, 0);
    assert.equal(controls.moveAxisY, 0);
    assert.equal(controls.isActionDown('jump'), false);
    assert.equal(controls.mouseLeftDown, false);
    assert.equal(controls.mouseRightDown, false);
    assert.equal(rightUps, 1);

    controls.dispose();
  });
});

test('Wave5 U-2: Player reducedMotion suppresses FOV kick & bobbing while respecting rebound keys', () => {
  const atlas = new TextureAtlas();
  const sounds = new SoundManager();
  withDomEnv({}, ({ win, canvas }) => {
    const scene = new THREE.Scene();
    const world = new World(scene, atlas, 101, 'flat');
    world.generateImmediateSpawnArea(0, 0);
    const controls = new Controls(canvas);
    const cam = new THREE.PerspectiveCamera(75, 16 / 9, 0.1, 1000);
    const player = new Player(cam, controls, world, sounds, atlas);

    try {
      player.setPosition(0.5, 5, 0.5);
      player.onGround = true;

      // Rebind moveForward to KeyI and press it + ControlLeft sprint
      controls.setKeybinds({ moveForward: 'KeyI' });
      win.emit('keydown', { code: 'KeyI', repeat: false, preventDefault() {} });
      win.emit('keydown', { code: 'ControlLeft', repeat: false, preventDefault() {} });

      player.reducedMotion = false;
      player.update(0.05);
      assert.equal(player.isSprinting, true);
      assert.equal(player.targetFov, player.baseFov + 8);
      assert.ok((player as any).bobTimer > 0, 'Normal motion advances camera bobTimer');

      // Enable reducedMotion and step again
      player.reducedMotion = true;
      player.update(0.05);
      assert.equal(player.targetFov, player.baseFov, 'reducedMotion must suppress sprint FOV kick');
      assert.equal((player as any).bobTimer, 0, 'reducedMotion must zero out bobTimer');
      assert.equal((player as any).swayX, 0);
      assert.equal((player as any).swayY, 0);
    } finally {
      controls.dispose();
      world.dispose();
    }
  });
});

test('Wave5 U-2/U-5: OptionsManager accessibility visuals, safe keybind DOM, and JSON export/import validation', () => {
  const reducedMotionBtn = createMockElement('button');
  const highContrastBtn = createMockElement('button');
  const guiScaleSlider = createMockElement('input');
  const guiScaleVal = createMockElement('span');
  const keybindsEditor = createMockElement('div');
  const resetKeybindsBtn = createMockElement('button');
  const resetOptionsBtn = createMockElement('button');

  const domById = {
    'reduced-motion-btn': reducedMotionBtn,
    'high-contrast-btn': highContrastBtn,
    'gui-scale-slider': guiScaleSlider,
    'gui-scale-val': guiScaleVal,
    'keybinds-editor': keybindsEditor,
    'reset-keybinds-btn': resetKeybindsBtn,
    'reset-options-btn': resetOptionsBtn,
  };

  const atlas = new TextureAtlas();
  const sounds = new SoundManager();
  const scene = new THREE.Scene();
  const dayNight = new DayNightCycle(scene);
  withDomEnv(domById, ({ doc, canvas }) => {
    const world = new World(scene, atlas, 202, 'flat');
    const controls = new Controls(canvas);
    const cam = new THREE.PerspectiveCamera(75, 16 / 9, 0.1, 1000);
    const player = new Player(cam, controls, world, sounds, atlas);
    const debug = new DebugScreen();

    try {
      const options = new OptionsManager(player, world, sounds, dayNight, debug);

      // Safe DOM creation rendered 20 keybind rows without innerHTML
      assert.equal(keybindsEditor.children.length, KEYBIND_ACTIONS.length);
      assert.equal(reducedMotionBtn.textContent, 'Reduced Motion: OFF');
      assert.equal(highContrastBtn.textContent, 'High Contrast HUD: OFF');
      assert.equal(guiScaleVal.textContent, '100%');

      reducedMotionBtn.click();
      highContrastBtn.click();
      guiScaleSlider.value = '130';
      guiScaleSlider.dispatchEvent({ type: 'input' });

      assert.equal(player.reducedMotion, true);
      assert.equal(doc.body.classList.contains('reduced-motion'), true);
      assert.equal(doc.body.classList.contains('high-contrast-hud'), true);
      assert.equal(doc.documentElement.style.getPropertyValue('--gui-scale'), '1.30');

      options.applySettingsState({
        fov: 95,
        keybinds: { jump: 'KeyK' },
      });
      assert.equal(controls.keybinds.jump, 'KeyK');

      const exported = options.exportSettingsJson();
      const parsed = JSON.parse(exported);
      assert.equal(parsed.schemaVersion, 1);
      assert.equal(parsed.settings.reducedMotion, true);
      assert.equal(parsed.settings.highContrastHud, true);
      assert.equal(parsed.settings.guiScale, 130);
      assert.equal(parsed.settings.keybinds.jump, 'KeyK');

      // Reset then import back
      resetOptionsBtn.click();
      assert.equal(player.reducedMotion, false);
      assert.equal(controls.keybinds.jump, 'Space');
      assert.equal(doc.body.classList.contains('high-contrast-hud'), false);

      const okImport = options.importSettingsJson(exported);
      assert.equal(okImport.ok, true);
      assert.equal(options.getSettingsState().fov, 95);
      assert.equal(options.getSettingsState().reducedMotion, true);
      assert.equal(options.getSettingsState().guiScale, 130);
      assert.equal(controls.keybinds.jump, 'KeyK');

      // Clamping & XSS/bad-key filtering
      const clampedImport = options.importSettingsJson(
        JSON.stringify({
          fov: 999,
          guiScale: 10,
          keybinds: { moveForward: '<img src=x>', jump: 'Escape', chat: 'KeyY' },
        })
      );
      assert.equal(clampedImport.ok, true);
      assert.equal(options.getSettingsState().fov, 120);
      assert.equal(options.getSettingsState().guiScale, 75);
      assert.equal(controls.keybinds.moveForward, DEFAULT_KEYBINDS.moveForward);
      assert.equal(controls.keybinds.jump, DEFAULT_KEYBINDS.jump);
      assert.equal(controls.keybinds.chat, 'KeyY');

      // Reject > 32 KB, invalid JSON, arrays, and unknown objects
      assert.equal(options.importSettingsJson('x'.repeat(33 * 1024)).ok, false);
      assert.equal(options.importSettingsJson('{bad json').ok, false);
      assert.equal(options.importSettingsJson('[]').ok, false);
      assert.equal(options.importSettingsJson('{"foo":"bar"}').ok, false);
    } finally {
      controls.dispose();
      world.dispose();
    }
  });
});

test('Wave5 H-9/L-2/P0-5: Security headers CSP invariants and launch files present', () => {
  const root = path.resolve(import.meta.dirname, '..');

  const headersPath = path.join(root, 'public', '_headers');
  assert.ok(fs.existsSync(headersPath), 'public/_headers must exist');
  const headers = fs.readFileSync(headersPath, 'utf8');
  assert.match(headers, /X-Content-Type-Options:\s*nosniff/);
  assert.match(headers, /Referrer-Policy:\s*strict-origin-when-cross-origin/);
  assert.match(headers, /Permissions-Policy:.*microphone=\(self\)/);
  assert.match(headers, /Content-Security-Policy:/);
  for (const requiredToken of ["'self'", 'https:', 'wss:', 'data:', 'blob:', "worker-src 'self' blob:"]) {
    assert.ok(headers.includes(requiredToken), `CSP must keep ${requiredToken}`);
  }

  for (const rel of [
    '.editorconfig',
    'SECURITY.md',
    'CONTRIBUTING.md',
    '.github/pull_request_template.md',
    'scripts/smoke-bench.mjs',
  ]) {
    assert.ok(fs.existsSync(path.join(root, rel)), `${rel} must exist`);
  }

  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts?.smoke, 'node scripts/smoke-bench.mjs');

  const indexHtml = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.ok(indexHtml.includes('id="keybinds-editor"'));
  assert.ok(indexHtml.includes('id="reduced-motion-btn"'));
  assert.ok(indexHtml.includes('id="high-contrast-btn"'));
  assert.ok(indexHtml.includes('id="gui-scale-slider"'));
  assert.ok(indexHtml.includes('role="dialog" aria-modal="true"'));
  assert.ok(indexHtml.includes('aria-live="polite"'));
});
