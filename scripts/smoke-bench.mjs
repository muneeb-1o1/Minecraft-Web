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

  const hardTimeout = setTimeout(() => {
    console.error(JSON.stringify({ ok: false, error: 'Smoke benchmark exceeded 75s hard timeout.' }));
    try {
      chromeProc?.kill('SIGKILL');
    } catch {}
    process.exit(1);
  }, 75000);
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
          document.readyState === 'complete' &&
          title &&
          btn &&
          !title.classList.contains('hidden')
        );
      })()`);
    }, 20000, 75);

    if (!menuReady) {
      throw new Error('Title screen and #quick-play-btn did not appear within 20s');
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
        return {
          readyState: document.readyState,
          titleHidden: title?.classList.contains('hidden'),
          hudHidden: hud?.classList.contains('hidden'),
          pillText: pill?.textContent,
          canvasW: canvas?.width,
          canvasH: canvas?.height,
        };
      })()`).catch(() => null);
      throw new Error(`World did not finish entering playable HUD state within 25s: ${JSON.stringify(diag)}`);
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

    const rafStats = await cdp.evaluate(`new Promise((resolve) => {
      const warmupStart = performance.now();
      let warmupLeft = 3;
      let frames = 0;
      let start = 0;
      let warmupMs = 0;
      const canvas = document.getElementById('webgl-canvas');
      function step(now) {
        if (warmupLeft > 0) {
          warmupLeft--;
          if (warmupLeft === 0) {
            warmupMs = Math.round(now - warmupStart);
            start = now;
          }
          requestAnimationFrame(step);
          return;
        }
        frames++;
        const elapsed = now - start;
        if ((elapsed >= 1500 && frames >= 5) || elapsed >= 15000) {
          resolve({
            warmupMs,
            frames,
            elapsedMs: elapsed,
            width: canvas ? canvas.width : 0,
            height: canvas ? canvas.height : 0,
          });
          return;
        }
        requestAnimationFrame(step);
      }
      requestAnimationFrame(step);
    })`, true);

    const frames = Number(rafStats?.frames || 0);
    const warmupMs = Number(rafStats?.warmupMs || 0);
    const elapsedMs = Math.max(1, Number(rafStats?.elapsedMs || 1500));
    const avgFps = Number(((frames * 1000) / elapsedMs).toFixed(1));
    const ok = frames >= 5 && Number(rafStats?.width) > 0 && Number(rafStats?.height) > 0 && errors.length === 0;

    console.log(JSON.stringify({
      ok,
      bootMs,
      enterWorldMs,
      warmupMs,
      textureAtlasMs: textureAtlasTimings?.textureAtlasMs ?? null,
      textureAtlasAlbedoMs: textureAtlasTimings?.textureAtlasAlbedoMs ?? null,
      textureAtlasPbrMs: textureAtlasTimings?.textureAtlasPbrMs ?? null,
      frames,
      avgFps,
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
    clearTimeout(hardTimeout);
    try {
      await cdp?.send('Browser.close').catch(() => {});
    } catch {}
    cdp?.close();
    try {
      chromeProc?.kill('SIGKILL');
    } catch {}
    try {
      serverObj?.server?.close();
    } catch {}
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {}
  }
}

void main();
