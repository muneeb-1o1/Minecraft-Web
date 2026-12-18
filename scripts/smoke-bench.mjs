import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const distDir = path.join(repoRoot, 'dist');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const VALID_PRESETS = new Set(['potato', 'low', 'medium', 'high', 'ultra', 'cinematic']);

export function parseSmokeArgs(argv = process.argv.slice(2)) {
  let soak = false;
  let soakMs = 15000;
  let preset = null;
  let e2e = false;
  let profile = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (typeof arg !== 'string') continue;
    if (arg === '--soak') {
      soak = true;
    } else if (arg.startsWith('--soak-ms=')) {
      const parsed = Number(arg.slice('--soak-ms='.length));
      if (Number.isFinite(parsed) && parsed > 0) {
        soakMs = Math.max(3000, Math.min(120000, Math.round(parsed)));
      }
    } else if (arg.startsWith('--preset=')) {
      const candidate = arg.slice('--preset='.length).trim().toLowerCase();
      if (VALID_PRESETS.has(candidate)) {
        preset = candidate;
      }
    } else if (arg === '--e2e') {
      e2e = true;
    } else if (arg === '--profile') {
      profile = true;
    }
  }
  if (preset === null && !e2e && !profile) {
    const result = { soak, soakMs };
    Object.defineProperties(result, {
      preset: { value: null, enumerable: false, configurable: true, writable: true },
      e2e: { value: false, enumerable: false, configurable: true, writable: true },
      profile: { value: false, enumerable: false, configurable: true, writable: true },
    });
    return result;
  }
  if (!profile) {
    const result = { soak, soakMs, preset, e2e };
    Object.defineProperties(result, {
      profile: { value: false, enumerable: false, configurable: true, writable: true },
    });
    return result;
  }
  return { soak, soakMs, preset, e2e, profile };
}

export function evaluateSoakMetrics(input) {
  const frames = Number(input?.frames || 0);
  const elapsedMs = Math.max(1, Number(input?.elapsedMs || 1500));
  const avgFps = Number(((frames * 1000) / elapsedMs).toFixed(1));
  const roundTo = (val, decimals) => {
    if (typeof val !== 'number' || !Number.isFinite(val)) return null;
    const factor = 10 ** decimals;
    return Math.round(val * factor) / factor;
  };
  const intOrNull = (val) =>
    typeof val === 'number' && Number.isFinite(val) ? Math.round(val) : null;

  const avgFrameMs =
    roundTo(input?.avgFrameMs, 1) ?? (frames > 0 ? roundTo(elapsedMs / frames, 1) : null);
  const p95FrameMs = roundTo(input?.p95FrameMs, 1);
  const maxFrameMs = roundTo(input?.maxFrameMs, 1);
  const low1PctFps = intOrNull(input?.low1PctFps);
  const startHeapMB = roundTo(input?.startHeapMB, 2);
  const endHeapMB = roundTo(input?.endHeapMB, 2);
  const heapGrowthMB =
    startHeapMB !== null && endHeapMB !== null
      ? Math.round((endHeapMB - startHeapMB) * 100) / 100
      : null;
  const startDomNodes = intOrNull(input?.startDomNodes);
  const endDomNodes = intOrNull(input?.endDomNodes);
  const domNodeGrowth =
    startDomNodes !== null && endDomNodes !== null ? endDomNodes - startDomNodes : null;

  const drawCalls = intOrNull(input?.drawCalls);
  const triangles = intOrNull(input?.triangles);
  const programs = intOrNull(input?.programs);
  const geometries = intOrNull(input?.geometries);
  const textures = intOrNull(input?.textures);
  const loadedChunks = intOrNull(input?.loadedChunks);
  const activeSections = intOrNull(input?.activeSections);
  const lodTiles = intOrNull(input?.lodTiles);
  const adaptiveQuality =
    input?.adaptiveQuality && typeof input.adaptiveQuality === 'object'
      ? input.adaptiveQuality
      : null;

  const errors = Array.isArray(input?.errors) ? input.errors : [];
  const soak = Boolean(input?.soak);
  const profile = Boolean(input?.profile);

  const targetFps =
    typeof input?.targetFps === 'number' && Number.isFinite(input.targetFps) && input.targetFps > 0
      ? input.targetFps
      : null;
  const frameBudgetMs =
    typeof input?.frameBudgetMs === 'number' && Number.isFinite(input.frameBudgetMs) && input.frameBudgetMs > 0
      ? roundTo(input.frameBudgetMs, 1)
      : targetFps !== null
        ? roundTo(1000 / targetFps, 1)
        : 16.7;
  const frameBudgetOk = p95FrameMs !== null ? p95FrameMs <= frameBudgetMs : null;
  const enforceFrameBudget = Boolean(input?.enforceFrameBudget);

  const minFrames = soak ? Math.min(20, Math.max(6, Math.floor(elapsedMs / 2500))) : 5;
  const heapOk = !soak || heapGrowthMB === null || heapGrowthMB <= 96;
  const domOk = !soak || domNodeGrowth === null || domNodeGrowth <= 250;
  const budgetPass = !enforceFrameBudget || frameBudgetOk === true;
  const ok =
    frames >= minFrames &&
    Number(input?.width) > 0 &&
    Number(input?.height) > 0 &&
    errors.length === 0 &&
    heapOk &&
    domOk &&
    budgetPass;

  return {
    ok,
    mode: soak ? 'soak' : profile ? 'profile' : 'smoke',
    frames,
    avgFps,
    avgFrameMs,
    p95FrameMs,
    maxFrameMs,
    low1PctFps,
    frameBudgetMs,
    frameBudgetOk,
    drawCalls,
    triangles,
    programs,
    geometries,
    textures,
    loadedChunks,
    activeSections,
    lodTiles,
    adaptiveQuality,
    startHeapMB,
    endHeapMB,
    heapGrowthMB,
    startDomNodes,
    endDomNodes,
    domNodeGrowth,
  };
}

function findChromeBinary() {
  const candidates = [
    process.env.CHROME_BIN,
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function startDistServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      let relPath = decodeURIComponent(reqUrl.pathname);
      if (relPath === '/' || relPath === '') relPath = '/index.html';

      const targetPath = path.resolve(distDir, `.${relPath}`);
      if (!targetPath.startsWith(distDir)) {
        res.statusCode = 403;
        res.end('Forbidden');
        return;
      }

      fs.readFile(targetPath, (err, data) => {
        if (err) {
          res.statusCode = 404;
          res.end('Not found');
          return;
        }
        const ext = path.extname(targetPath).toLowerCase();
        res.setHeader('Content-Type', MIME_TYPES[ext] || 'application/octet-stream');
        res.end(data);
      });
    });

    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Failed to bind local dist server'));
        return;
      }
      resolve({ server, port: addr.port });
    });
  });
}

function launchChrome(chromeBin, userDataDir) {
  return new Promise((resolve, reject) => {
    const args = [
      '--headless=new',
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--ignore-gpu-blocklist',
      '--remote-debugging-port=0',
      '--window-size=1280,720',
      `--user-data-dir=${userDataDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      'about:blank',
    ];

    const proc = spawn(chromeBin, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    proc.stdout?.resume?.();

    let stderrBuf = '';
    let resolved = false;

    const cleanupProc = () => {
      try {
        proc.stdout?.removeAllListeners?.();
        proc.stderr?.removeAllListeners?.();
        proc.stdin?.destroy?.();
        proc.stdout?.destroy?.();
        proc.stderr?.destroy?.();
      } catch {}
      try {
        proc.kill('SIGKILL');
      } catch {}
      try {
        proc.unref?.();
      } catch {}
    };

    const timer = setTimeout(() => {
      if (!resolved) {
        resolved = true;
        cleanupProc();
        reject(new Error(`Timed out waiting for Chrome DevTools port.\nStderr:\n${stderrBuf}`));
      }
    }, 10000);
    timer.unref?.();

    proc.on('error', (err) => {
      if (!resolved) {
        resolved = true;
        clearTimeout(timer);
        cleanupProc();
        reject(err);
      }
    });

    proc.on('exit', (code) => {
      if (!resolved) {
        resolved = true;
        clearTimeout(timer);
        cleanupProc();
        reject(new Error(`Chrome exited prematurely (${code}).\nStderr:\n${stderrBuf}`));
      }
    });

    proc.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString('utf8');
      const match = stderrBuf.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
      if (match && !resolved) {
        resolved = true;
        clearTimeout(timer);
        resolve({ proc, debugPort: Number(match[1]) });
      }
    });
  });
}

async function waitForPageTarget(debugPort) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
      if (res.ok) {
        const targets = await res.json();
        const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        if (pageTarget) return pageTarget.webSocketDebuggerUrl;
      }
    } catch {
      // Retry until DevTools HTTP endpoint is ready
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error('Could not find Chrome DevTools page target');
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.closed = false;
  }

  rejectPending(reason) {
    for (const entry of this.pending.values()) {
      entry.reject(new Error(reason));
    }
    this.pending.clear();
  }

  async connect() {
    await new Promise((resolve, reject) => {
      const onOpen = () => {
        cleanup();
        resolve();
      };
      const onError = (ev) => {
        cleanup();
        reject(new Error(`CDP WebSocket error: ${ev?.message || 'connection failed'}`));
      };
      const cleanup = () => {
        this.ws.removeEventListener('open', onOpen);
        this.ws.removeEventListener('error', onError);
      };
      this.ws.addEventListener('open', onOpen);
      this.ws.addEventListener('error', onError);
    });

    this.ws.addEventListener('close', () => {
      this.closed = true;
      this.rejectPending('CDP WebSocket closed');
    });
    this.ws.addEventListener('error', () => {
      this.closed = true;
      this.rejectPending('CDP WebSocket error');
    });

    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data));
      if (typeof msg.id === 'number') {
        const entry = this.pending.get(msg.id);
        if (entry) {
          this.pending.delete(msg.id);
          if (msg.error) {
            entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          } else {
            entry.resolve(msg.result);
          }
        }
      } else if (msg.method) {
        const handlers = this.listeners.get(msg.method);
        if (handlers) {
          for (const h of handlers) h(msg.params);
        }
      }
    });
  }

  on(method, handler) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(handler);
  }

  send(method, params = {}) {
    if (this.closed || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error(`CDP WebSocket not open (method=${method})`));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  async evaluate(expression, awaitPromise = false) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise,
    });
    if (res?.exceptionDetails) {
      throw new Error(
        res.exceptionDetails.exception?.description ||
          res.exceptionDetails.text ||
          'Page evaluation threw an exception'
      );
    }
    return res?.result?.value;
  }

  close() {
    this.closed = true;
    this.rejectPending('CDP client closed');
    this.listeners.clear();
    try {
      this.ws.close();
    } catch {
      // ignore close errors
    }
  }
}

async function waitUntil(fn, timeoutMs, intervalMs = 100) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val) return val;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return null;
}

async function readTextureAtlasTimings(cdp, waitForPbrMs = 0) {
  if (waitForPbrMs > 0) {
    await waitUntil(async () => {
      return cdp.evaluate(`(() => {
        if (typeof performance === 'undefined' || typeof performance.getEntriesByName !== 'function') {
          return true;
        }
        return performance.getEntriesByName('mc:texture-atlas:pbr', 'measure').length > 0;
      })()`);
    }, waitForPbrMs, 75);
  }

  return cdp.evaluate(`(() => {
    const readMeasure = (name) => {
      if (typeof performance === 'undefined' || typeof performance.getEntriesByName !== 'function') {
        return null;
      }
      const entries = performance.getEntriesByName(name, 'measure');
      if (!entries || entries.length === 0) return null;
      const latest = entries[entries.length - 1];
      const d = Number(latest?.duration);
      return Number.isFinite(d) ? Math.round(d * 10) / 10 : null;
    };
    return {
      textureAtlasMs: readMeasure('mc:texture-atlas'),
      textureAtlasAlbedoMs: readMeasure('mc:texture-atlas:albedo'),
      textureAtlasPbrMs: readMeasure('mc:texture-atlas:pbr'),
    };
  })()`);
}

async function runE2eRoundTrip(cdp, errors) {
  const roundTripStart = Date.now();
  const errorStartIndex = errors.length;
  const fail = (error, partial = {}) => ({
    ok: false,
    pauseOpened: false,
    returnedToTitle: false,
    savedWorldCount: 0,
    selectedWorldPlayEnabled: false,
    reenteredWorld: false,
    reenterFrames: 0,
    roundTripMs: Date.now() - roundTripStart,
    ...partial,
    error,
  });

  // 1. Open pause menu via Escape
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'Escape',
    code: 'Escape',
    windowsVirtualKeyCode: 27,
    nativeVirtualKeyCode: 27,
  });
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Escape',
    code: 'Escape',
    windowsVirtualKeyCode: 27,
    nativeVirtualKeyCode: 27,
  });

  const pauseOpened = Boolean(
    await waitUntil(async () => {
      return cdp.evaluate(`(() => {
        const pause = document.getElementById('pause-menu');
        const saveQuit = document.getElementById('save-quit-btn');
        const g = window.game;
        return Boolean(
          pause &&
          !pause.classList.contains('hidden') &&
          saveQuit &&
          !saveQuit.disabled &&
          g?.pauseMenu?.isPaused === true
        );
      })()`);
    }, 5000, 75)
  );
  if (!pauseOpened) {
    return fail('Pause menu did not open cleanly after pressing Escape.');
  }

  // 2. Save & Quit back to title screen
  const clickedSaveQuit = await cdp.evaluate(`(() => {
    const btn = document.getElementById('save-quit-btn');
    if (!btn || btn.disabled) return false;
    btn.click();
    return true;
  })()`);
  if (!clickedSaveQuit) {
    return fail('#save-quit-btn was missing or disabled.', { pauseOpened: true });
  }

  const returnedToTitle = Boolean(
    await waitUntil(async () => {
      return cdp.evaluate(`(() => {
        const title = document.getElementById('title-screen');
        const hud = document.getElementById('hud');
        const pause = document.getElementById('pause-menu');
        const g = window.game;
        return Boolean(
          title && !title.classList.contains('hidden') &&
          hud && hud.classList.contains('hidden') &&
          (!pause || pause.classList.contains('hidden')) &&
          g && g.isInGame === false
        );
      })()`);
    }, 15000, 100)
  );
  if (!returnedToTitle) {
    return fail('Did not return to #title-screen with #hud hidden and window.game.isInGame === false.', {
      pauseOpened: true,
    });
  }

  // 3. Open My Worlds (#singleplayer-btn -> #world-list)
  const clickedSingleplayer = await cdp.evaluate(`(() => {
    const btn = document.getElementById('singleplayer-btn');
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  if (!clickedSingleplayer) {
    return fail('#singleplayer-btn was not found on title screen.', {
      pauseOpened: true,
      returnedToTitle: true,
    });
  }

  const worldListState = await waitUntil(async () => {
    return cdp.evaluate(`(() => {
      const screen = document.getElementById('world-select-screen');
      const title = document.getElementById('title-screen');
      const items = document.querySelectorAll('#world-list .world-item');
      const playBtn = document.getElementById('play-selected-world-btn');
      if (!screen || screen.classList.contains('hidden')) return null;
      if (!title || !title.classList.contains('hidden')) return null;
      if (!playBtn || items.length === 0) return null;
      return { count: items.length };
    })()`);
  }, 5000, 75);

  const savedWorldCount = Number(worldListState?.count || 0);
  if (savedWorldCount <= 0) {
    return fail('#world-list did not display a saved world item after Save & Quit.', {
      pauseOpened: true,
      returnedToTitle: true,
      savedWorldCount,
    });
  }

  // 4. Select saved world item and verify #play-selected-world-btn becomes enabled
  await cdp.evaluate(`(() => {
    const item = document.querySelector('#world-list .world-item');
    if (item) item.click();
  })()`);

  const selectedWorldPlayEnabled = Boolean(
    await waitUntil(async () => {
      return cdp.evaluate(`(() => {
        const item = document.querySelector('#world-list .world-item');
        const playBtn = document.getElementById('play-selected-world-btn');
        return Boolean(
          item &&
          item.classList.contains('selected') &&
          playBtn &&
          playBtn.disabled === false
        );
      })()`);
    }, 3000, 50)
  );
  if (!selectedWorldPlayEnabled) {
    return fail('#play-selected-world-btn remained disabled after selecting saved world item.', {
      pauseOpened: true,
      returnedToTitle: true,
      savedWorldCount,
    });
  }

  // 5. Launch selected world and verify re-entry into playable #hud state
  const clickedPlaySelected = await cdp.evaluate(`(() => {
    const playBtn = document.getElementById('play-selected-world-btn');
    if (!playBtn || playBtn.disabled) return false;
    playBtn.click();
    return true;
  })()`);
  if (!clickedPlaySelected) {
    return fail('#play-selected-world-btn could not be clicked.', {
      pauseOpened: true,
      returnedToTitle: true,
      savedWorldCount,
      selectedWorldPlayEnabled: true,
    });
  }

  const reenteredWorld = Boolean(
    await waitUntil(async () => {
      return cdp.evaluate(`(() => {
        const title = document.getElementById('title-screen');
        const worldSelect = document.getElementById('world-select-screen');
        const hud = document.getElementById('hud');
        const canvas = document.getElementById('webgl-canvas');
        const g = window.game;
        return Boolean(
          title && title.classList.contains('hidden') &&
          (!worldSelect || worldSelect.classList.contains('hidden')) &&
          hud && !hud.classList.contains('hidden') &&
          canvas && canvas.width > 0 && canvas.height > 0 &&
          g && g.isInGame === true
        );
      })()`);
    }, 25000, 150)
  );
  if (!reenteredWorld) {
    return fail('World did not re-enter playable #hud state cleanly.', {
      pauseOpened: true,
      returnedToTitle: true,
      savedWorldCount,
      selectedWorldPlayEnabled: true,
    });
  }

  const reenterFrames = Number(
    await cdp.evaluate(`new Promise((resolve) => {
      let count = 0;
      function tick() {
        count++;
        if (count >= 5) {
          resolve(count);
          return;
        }
        requestAnimationFrame(tick);
      }
      requestAnimationFrame(tick);
    })`, true)
  );

  const e2eErrors = errors.slice(errorStartIndex);
  const roundTripMs = Date.now() - roundTripStart;
  const ok =
    pauseOpened &&
    returnedToTitle &&
    savedWorldCount > 0 &&
    selectedWorldPlayEnabled &&
    reenteredWorld &&
    reenterFrames >= 5 &&
    e2eErrors.length === 0;

  return {
    ok,
    pauseOpened,
    returnedToTitle,
    savedWorldCount,
    selectedWorldPlayEnabled,
    reenteredWorld,
    reenterFrames,
    roundTripMs,
    error: e2eErrors.length > 0 ? e2eErrors[0] : undefined,
  };
}

function cleanupChromeProcess(chromeProc) {
  if (!chromeProc) return;
  try {
    chromeProc.stdout?.removeAllListeners?.();
    chromeProc.stderr?.removeAllListeners?.();
    chromeProc.stdin?.destroy?.();
    chromeProc.stdout?.destroy?.();
    chromeProc.stderr?.destroy?.();
  } catch {}
  try {
    chromeProc.kill('SIGKILL');
  } catch {}
  try {
    chromeProc.unref?.();
  } catch {}
}

async function main() {
  const { soak, soakMs, preset, e2e, profile } = parseSmokeArgs(process.argv.slice(2));
  if (!fs.existsSync(path.join(distDir, 'index.html'))) {
    console.error(JSON.stringify({ ok: false, error: 'dist/index.html missing — run npm run build first.' }));
    process.exit(1);
  }

  const chromeBin = findChromeBinary();
  if (!chromeBin) {
    console.error(JSON.stringify({ ok: false, error: 'No Chromium/Chrome binary found (set CHROME_BIN).' }));
    process.exit(1);
  }

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcweb-smoke-'));
  let serverObj = null;
  let chromeProc = null;
  let cdp = null;

  const baseTimeoutMs = e2e ? 105000 : 75000;
  const hardTimeoutMs = soak ? Math.max(baseTimeoutMs, soakMs + (e2e ? 90000 : 60000)) : baseTimeoutMs;
  const hardTimeout = setTimeout(() => {
    console.error(JSON.stringify({ ok: false, error: `Smoke benchmark exceeded ${Math.round(hardTimeoutMs / 1000)}s hard timeout.` }));
    try {
      cdp?.close();
    } catch {}
    cleanupChromeProcess(chromeProc);
    try {
      serverObj?.server?.closeAllConnections?.();
      serverObj?.server?.close();
    } catch {}
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {}
    process.exit(1);
  }, hardTimeoutMs);
  hardTimeout.unref();

  try {
    serverObj = await startDistServer();
    const { proc, debugPort } = await launchChrome(chromeBin, userDataDir);
    chromeProc = proc;

    const pageWsUrl = await waitForPageTarget(debugPort);
    cdp = new CdpClient(pageWsUrl);
    await cdp.connect();

    const errors = [];
    cdp.on('Runtime.exceptionThrown', (params) => {
      const desc =
        params?.exceptionDetails?.exception?.description ||
        params?.exceptionDetails?.text ||
        'Uncaught runtime exception';
      errors.push(desc);
    });
    cdp.on('Runtime.consoleAPICalled', (params) => {
      if (params?.type === 'error') {
        const text = (params.args || [])
          .map((a) => a.value ?? a.description ?? '')
          .filter(Boolean)
          .join(' ');
        if (text) errors.push(`console.error: ${text}`);
      }
    });

    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');

    const bootStart = Date.now();
    const targetUrl = preset
      ? `http://127.0.0.1:${serverObj.port}/?preset=${encodeURIComponent(preset)}`
      : `http://127.0.0.1:${serverObj.port}/`;
    await cdp.send('Page.navigate', { url: targetUrl });

    const menuReady = await waitUntil(async () => {
      return cdp.evaluate(`(() => {
        const title = document.getElementById('title-screen');
        const btn = document.getElementById('quick-play-btn');
        return Boolean(
          document.readyState !== 'loading' &&
          title &&
          btn &&
          !title.classList.contains('hidden')
        );
      })()`);
    }, 20000, 75);

    if (!menuReady) {
      const diag = await cdp.evaluate(`(() => ({
        href: location.href,
        readyState: document.readyState,
        hasTitle: Boolean(document.getElementById('title-screen')),
        titleHidden: document.getElementById('title-screen')?.classList.contains('hidden'),
        hasBtn: Boolean(document.getElementById('quick-play-btn')),
        bodyLen: document.body?.innerHTML?.length ?? 0,
      }))()`).catch((e) => ({ evalError: String(e) }));
      throw new Error(`Title screen and #quick-play-btn did not appear within 20s: ${JSON.stringify({ diag, errors })}`);
    }
    const bootMs = Date.now() - bootStart;

    const enterStart = Date.now();
    let clickedOnce = false;
    const worldReady = await waitUntil(async () => {
      const state = await cdp.evaluate(`(() => {
        const title = document.getElementById('title-screen');
        const hud = document.getElementById('hud');
        const canvas = document.getElementById('webgl-canvas');
        const pill = document.getElementById('vista-warming-pill');
        const loading = document.getElementById('loading-screen');
        const btn = document.getElementById('quick-play-btn');
        const titleHidden = Boolean(title && title.classList.contains('hidden'));
        const hudVisible = Boolean(hud && !hud.classList.contains('hidden'));
        const canvasReady = Boolean(canvas && canvas.width > 0 && canvas.height > 0);
        const entering = Boolean(
          (pill && /Entering/i.test(pill.textContent || '')) ||
          (loading && !loading.classList.contains('hidden'))
        );
        if (!titleHidden && !entering && btn) {
          btn.click();
        }
        return {
          ready: titleHidden && hudVisible && canvasReady,
          titleHidden,
          hudVisible,
          entering,
          canvasWidth: canvas ? canvas.width : 0,
          canvasHeight: canvas ? canvas.height : 0,
        };
      })()`);
      clickedOnce = clickedOnce || Boolean(state);
      return state?.ready ? state : null;
    }, 25000, 150);

    if (!worldReady) {
      const diag = await cdp.evaluate(`(() => {
        const title = document.getElementById('title-screen');
        const hud = document.getElementById('hud');
        const canvas = document.getElementById('webgl-canvas');
        const pill = document.getElementById('vista-warming-pill');
        const g = window.game;
        return {
          readyState: document.readyState,
          titleHidden: title?.classList.contains('hidden'),
          hudHidden: hud?.classList.contains('hidden'),
          pillText: pill?.textContent,
          canvasW: canvas?.width,
          canvasH: canvas?.height,
          hasGame: Boolean(g),
          isBootReady: g?.isBootReady,
          isInGame: g?.isInGame,
          hasAtlas: Boolean(g?.atlas),
          hasWorld: Boolean(g?.world),
          worldChunks: g?.world?.chunks?.size,
        };
      })()`).catch(() => null);
      throw new Error(`World did not finish entering playable HUD state within 25s: ${JSON.stringify({ diag, errors })}`);
    }
    const enterWorldMs = Date.now() - enterStart;

    const sampleDurationMs = soak ? soakMs : profile ? 2500 : 1500;
    const minFramesTarget = soak ? 6 : 5;
    const maxSampleMs = soak ? soakMs + 15000 : 15000;

    if (soak) {
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'w', code: 'KeyW' }).catch(() => {});
    }

    const rafStats = await cdp.evaluate(`new Promise((resolve) => {
      const sampleDurationMs = ${sampleDurationMs};
      const minFramesTarget = ${minFramesTarget};
      const maxSampleMs = ${maxSampleMs};
      const readHeapMB = () => {
        const mem = performance && performance.memory;
        return mem && typeof mem.usedJSHeapSize === 'number'
          ? mem.usedJSHeapSize / (1024 * 1024)
          : null;
      };
      const readDomNodes = () => document.getElementsByTagName('*').length;

      const warmupStart = performance.now();
      let warmupLeft = 3;
      let frames = 0;
      let start = 0;
      let prev = 0;
      let warmupMs = 0;
      let startHeapMB = null;
      let startDomNodes = null;
      const frameTimes = [];
      const canvas = document.getElementById('webgl-canvas');
      function step(now) {
        if (warmupLeft > 0) {
          warmupLeft--;
          if (warmupLeft === 0) {
            warmupMs = Math.round(now - warmupStart);
            start = now;
            prev = now;
            startHeapMB = readHeapMB();
            startDomNodes = readDomNodes();
          }
          requestAnimationFrame(step);
          return;
        }
        frames++;
        frameTimes.push(now - prev);
        prev = now;
        const elapsed = now - start;
        if ((elapsed >= sampleDurationMs && frames >= minFramesTarget) || elapsed >= maxSampleMs) {
          const sorted = frameTimes.slice().sort((a, b) => a - b);
          const p95Idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95));
          const p99Idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.99));
          let sumFrameMs = 0;
          for (let i = 0; i < frameTimes.length; i++) sumFrameMs += frameTimes[i];
          const avgFrameMs = frameTimes.length > 0 ? sumFrameMs / frameTimes.length : null;
          const p99FrameMs = sorted.length > 0 ? sorted[p99Idx] : null;
          const low1PctFps = p99FrameMs !== null ? Math.max(1, Math.round(1000 / Math.max(1, p99FrameMs))) : null;

          const g = window.game;
          const snap = g?.debugScreen?.getPerfSnapshot?.() ?? null;
          const rbInfo = g?.renderBackend?.getInfo?.() ?? null;
          const adaptiveQuality = g?.getAdaptiveQualityState?.() ?? null;
          const targetFps = typeof g?.options?.targetFps === 'number' ? g.options.targetFps : null;

          resolve({
            warmupMs,
            frames,
            elapsedMs: elapsed,
            avgFrameMs: avgFrameMs ?? snap?.avgFrameMs ?? null,
            p95FrameMs: sorted.length > 0 ? sorted[p95Idx] : (snap?.p95FrameMs ?? null),
            maxFrameMs: sorted.length > 0 ? sorted[sorted.length - 1] : (snap?.maxFrameMs ?? null),
            low1PctFps: low1PctFps ?? snap?.low1PctFps ?? null,
            drawCalls: snap?.drawCalls ?? rbInfo?.calls ?? null,
            triangles: snap?.triangles ?? rbInfo?.triangles ?? null,
            programs: snap?.programs ?? rbInfo?.programs ?? null,
            geometries: snap?.geometries ?? rbInfo?.geometries ?? null,
            textures: snap?.textures ?? rbInfo?.textures ?? null,
            loadedChunks: snap?.loadedChunks ?? g?.world?.chunks?.size ?? null,
            activeSections: snap?.activeSections ?? null,
            lodTiles: snap?.lodTiles ?? null,
            adaptiveQuality,
            targetFps,
            startHeapMB,
            endHeapMB: readHeapMB(),
            startDomNodes,
            endDomNodes: readDomNodes(),
            width: canvas ? canvas.width : 0,
            height: canvas ? canvas.height : 0,
          });
          return;
        }
        requestAnimationFrame(step);
      }
      requestAnimationFrame(step);
    })`, true);

    if (soak) {
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'w', code: 'KeyW' }).catch(() => {});
    }

    const warmupMs = Number(rafStats?.warmupMs || 0);
    const expectsPbr = preset === 'medium' || preset === 'high' || preset === 'ultra' || preset === 'cinematic';
    const textureAtlasTimings = await readTextureAtlasTimings(cdp, expectsPbr ? 3000 : 0);
    const e2eResult = e2e ? await runE2eRoundTrip(cdp, errors) : undefined;
    const evaluated = evaluateSoakMetrics({
      ...rafStats,
      soak,
      profile,
      errors,
    });
    const ok = evaluated.ok && (!e2e || Boolean(e2eResult?.ok));

    console.log(JSON.stringify({
      ok,
      mode: evaluated.mode,
      preset,
      profile,
      bootMs,
      enterWorldMs,
      warmupMs,
      soakDurationMs: soak ? sampleDurationMs : undefined,
      textureAtlasMs: textureAtlasTimings?.textureAtlasMs ?? null,
      textureAtlasAlbedoMs: textureAtlasTimings?.textureAtlasAlbedoMs ?? null,
      textureAtlasPbrMs: textureAtlasTimings?.textureAtlasPbrMs ?? null,
      frames: evaluated.frames,
      avgFps: evaluated.avgFps,
      avgFrameMs: evaluated.avgFrameMs,
      p95FrameMs: evaluated.p95FrameMs,
      maxFrameMs: evaluated.maxFrameMs,
      low1PctFps: evaluated.low1PctFps,
      frameBudgetMs: evaluated.frameBudgetMs,
      frameBudgetOk: evaluated.frameBudgetOk,
      drawCalls: evaluated.drawCalls,
      triangles: evaluated.triangles,
      programs: evaluated.programs,
      geometries: evaluated.geometries,
      textures: evaluated.textures,
      loadedChunks: evaluated.loadedChunks,
      activeSections: evaluated.activeSections,
      lodTiles: evaluated.lodTiles,
      adaptiveQuality: evaluated.adaptiveQuality,
      startHeapMB: evaluated.startHeapMB,
      endHeapMB: evaluated.endHeapMB,
      heapGrowthMB: evaluated.heapGrowthMB,
      startDomNodes: evaluated.startDomNodes,
      endDomNodes: evaluated.endDomNodes,
      domNodeGrowth: evaluated.domNodeGrowth,
      e2e: e2e ? e2eResult : undefined,
      errors,
    }));

    process.exitCode = ok ? 0 : 1;
  } catch (err) {
    console.error(JSON.stringify({
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    }));
    process.exitCode = 1;
  } finally {
    try {
      await Promise.race([
        cdp?.send('Browser.close').catch(() => {}),
        new Promise((r) => {
          const t = setTimeout(r, 1500);
          t.unref?.();
        }),
      ]);
    } catch {}
    cdp?.close();
    cleanupChromeProcess(chromeProc);
    try {
      serverObj?.server?.closeAllConnections?.();
      serverObj?.server?.close();
    } catch {}
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {}
    clearTimeout(hardTimeout);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main().finally(() => {
    const forceExitTimer = setTimeout(() => {
      process.exit(typeof process.exitCode === 'number' ? process.exitCode : 0);
    }, 250);
    forceExitTimer.unref();
  });
}
