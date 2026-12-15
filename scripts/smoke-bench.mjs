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

export function parseSmokeArgs(argv = process.argv.slice(2)) {
  let soak = false;
  let soakMs = 15000;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--soak') {
      soak = true;
    } else if (arg.startsWith('--soak-ms=')) {
      const parsed = Number(arg.slice('--soak-ms='.length));
      if (Number.isFinite(parsed) && parsed > 0) {
        soakMs = Math.max(3000, Math.min(120000, Math.round(parsed)));
      }
    }
  }
  return { soak, soakMs };
}

export function evaluateSoakMetrics(input) {
  const frames = Number(input?.frames || 0);
  const elapsedMs = Math.max(1, Number(input?.elapsedMs || 1500));
  const avgFps = Number(((frames * 1000) / elapsedMs).toFixed(1));
  const p95FrameMs =
    typeof input?.p95FrameMs === 'number' && Number.isFinite(input.p95FrameMs)
      ? Math.round(input.p95FrameMs * 10) / 10
      : null;
  const maxFrameMs =
    typeof input?.maxFrameMs === 'number' && Number.isFinite(input.maxFrameMs)
      ? Math.round(input.maxFrameMs * 10) / 10
      : null;
  const startHeapMB =
    typeof input?.startHeapMB === 'number' && Number.isFinite(input.startHeapMB)
      ? Math.round(input.startHeapMB * 100) / 100
      : null;
  const endHeapMB =
    typeof input?.endHeapMB === 'number' && Number.isFinite(input.endHeapMB)
      ? Math.round(input.endHeapMB * 100) / 100
      : null;
  const heapGrowthMB =
    startHeapMB !== null && endHeapMB !== null
      ? Math.round((endHeapMB - startHeapMB) * 100) / 100
      : null;
  const startDomNodes =
    typeof input?.startDomNodes === 'number' && Number.isFinite(input.startDomNodes)
      ? Math.round(input.startDomNodes)
      : null;
  const endDomNodes =
    typeof input?.endDomNodes === 'number' && Number.isFinite(input.endDomNodes)
      ? Math.round(input.endDomNodes)
      : null;
  const domNodeGrowth =
    startDomNodes !== null && endDomNodes !== null ? endDomNodes - startDomNodes : null;
  const errors = Array.isArray(input?.errors) ? input.errors : [];
  const soak = Boolean(input?.soak);

  const minFrames = soak ? Math.min(20, Math.max(6, Math.floor(elapsedMs / 2500))) : 5;
  const heapOk = !soak || heapGrowthMB === null || heapGrowthMB <= 96;
  const domOk = !soak || domNodeGrowth === null || domNodeGrowth <= 250;
  const ok =
    frames >= minFrames &&
    Number(input?.width) > 0 &&
    Number(input?.height) > 0 &&
    errors.length === 0 &&
    heapOk &&
    domOk;

  return {
    ok,
    mode: soak ? 'soak' : 'smoke',
    frames,
    avgFps,
    p95FrameMs,
    maxFrameMs,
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

    let stderrBuf = '';
    let resolved = false;

    const timer = setTimeout(() => {
      if (!resolved) {
        resolved = true;
        reject(new Error(`Timed out waiting for Chrome DevTools port.\nStderr:\n${stderrBuf}`));
      }
    }, 10000);

    proc.on('error', (err) => {
      if (!resolved) {
        resolved = true;
        clearTimeout(timer);
        reject(err);
      }
    });

    proc.on('exit', (code) => {
      if (!resolved) {
        resolved = true;
        clearTimeout(timer);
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
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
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

async function main() {
  const { soak, soakMs } = parseSmokeArgs(process.argv.slice(2));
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

  const hardTimeoutMs = soak ? Math.max(75000, soakMs + 60000) : 75000;
  const hardTimeout = setTimeout(() => {
    console.error(JSON.stringify({ ok: false, error: `Smoke benchmark exceeded ${Math.round(hardTimeoutMs / 1000)}s hard timeout.` }));
    try {
      chromeProc?.kill('SIGKILL');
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
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${serverObj.port}/` });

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

    const textureAtlasTimings = await cdp.evaluate(`(() => {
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

    const sampleDurationMs = soak ? soakMs : 1500;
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
          resolve({
            warmupMs,
            frames,
            elapsedMs: elapsed,
            p95FrameMs: sorted.length > 0 ? sorted[p95Idx] : null,
            maxFrameMs: sorted.length > 0 ? sorted[sorted.length - 1] : null,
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
    const evaluated = evaluateSoakMetrics({
      ...rafStats,
      soak,
      errors,
    });

    console.log(JSON.stringify({
      ok: evaluated.ok,
      mode: evaluated.mode,
      bootMs,
      enterWorldMs,
      warmupMs,
      soakDurationMs: soak ? sampleDurationMs : undefined,
      textureAtlasMs: textureAtlasTimings?.textureAtlasMs ?? null,
      textureAtlasAlbedoMs: textureAtlasTimings?.textureAtlasAlbedoMs ?? null,
      textureAtlasPbrMs: textureAtlasTimings?.textureAtlasPbrMs ?? null,
      frames: evaluated.frames,
      avgFps: evaluated.avgFps,
      p95FrameMs: evaluated.p95FrameMs,
      maxFrameMs: evaluated.maxFrameMs,
      startHeapMB: evaluated.startHeapMB,
      endHeapMB: evaluated.endHeapMB,
      heapGrowthMB: evaluated.heapGrowthMB,
      startDomNodes: evaluated.startDomNodes,
      endDomNodes: evaluated.endDomNodes,
      domNodeGrowth: evaluated.domNodeGrowth,
      errors,
    }));

    process.exitCode = evaluated.ok ? 0 : 1;
  } catch (err) {
    console.error(JSON.stringify({
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    }));
    process.exitCode = 1;
  } finally {
    clearTimeout(hardTimeout);
    try {
      await Promise.race([
        cdp?.send('Browser.close').catch(() => {}),
        new Promise((r) => setTimeout(r, 1500)),
      ]);
    } catch {}
    cdp?.close();
    try {
      chromeProc?.kill('SIGKILL');
    } catch {}
    try {
      serverObj?.server?.closeAllConnections?.();
      serverObj?.server?.close();
    } catch {}
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {}
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main();
}
