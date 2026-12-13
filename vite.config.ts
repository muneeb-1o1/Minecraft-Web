import { defineConfig, type Plugin } from 'vite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { attachWsRoomRelay } from './scripts/wsRoomRelay';

function wsRoomRelayPlugin(): Plugin {
  return {
    name: 'ws-room-relay',
    configureServer(server) {
      if (server.httpServer) {
        attachWsRoomRelay(server.httpServer);
      }
    },
    configurePreviewServer(server) {
      if (server.httpServer) {
        attachWsRoomRelay(server.httpServer);
      }
    }
  };
}

function precompressAssetsPlugin(): Plugin {
  const compressibleExts = new Set(['.js', '.css', '.html', '.svg', '.json', '.webmanifest']);
  return {
    name: 'precompress-assets',
    apply: 'build',
    closeBundle() {
      const outDir = path.resolve(process.cwd(), 'dist');
      if (!fs.existsSync(outDir)) return;
      const walk = (dir: string) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            walk(full);
            continue;
          }
          const ext = path.extname(entry.name);
          if (!compressibleExts.has(ext)) continue;
          const raw = fs.readFileSync(full);
          if (raw.length < 512) continue;
          const gz = zlib.gzipSync(raw, { level: 9 });
          const br = zlib.brotliCompressSync(raw, {
            params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 }
          });
          fs.writeFileSync(`${full}.gz`, gz);
          fs.writeFileSync(`${full}.br`, br);
        }
      };
      walk(outDir);
    }
  };
}

function injectCriticalPreloadsPlugin(): Plugin {
  return {
    name: 'inject-critical-preloads',
    apply: 'build',
    closeBundle() {
      const outDir = path.resolve(process.cwd(), 'dist');
      const htmlPath = path.join(outDir, 'index.html');
      const assetsDir = path.join(outDir, 'assets');
      if (!fs.existsSync(htmlPath) || !fs.existsSync(assetsDir)) return;
      const files = fs.readdirSync(assetsDir);
      const priorityPatterns = [
        /^three-core-.*\.js$/,
        /^GameEngine-.*\.js$/,
        /^ChunkWorker-.*\.js$/
      ];
      let html = fs.readFileSync(htmlPath, 'utf8');
      const links: string[] = [];
      for (const pattern of priorityPatterns) {
        const match = files.find((f) => pattern.test(f));
        if (!match) continue;
        const href = `/assets/${match}`;
        if (html.includes(href)) continue;
        links.push(`  <link rel="modulepreload" crossorigin href="${href}">`);
      }
      if (links.length > 0 && html.includes('</head>')) {
        html = html.replace('</head>', `${links.join('\n')}\n</head>`);
        fs.writeFileSync(htmlPath, html, 'utf8');
      }
    }
  };
}

function stampServiceWorkerPlugin(): Plugin {
  return {
    name: 'stamp-service-worker',
    apply: 'build',
    closeBundle() {
      const outDir = path.resolve(process.cwd(), 'dist');
      const swPath = path.join(outDir, 'sw.js');
      const assetsDir = path.join(outDir, 'assets');
      if (!fs.existsSync(swPath) || !fs.existsSync(assetsDir)) return;
      const files = fs
        .readdirSync(assetsDir)
        .filter((f) => !f.endsWith('.gz') && !f.endsWith('.br'))
        .sort();
      const hash = crypto.createHash('sha256').update(files.join('|')).digest('hex').slice(0, 8);
      const sw = fs.readFileSync(swPath, 'utf8');
      if (sw.includes('__MC_WEB_CACHE_VERSION__')) {
        fs.writeFileSync(
          swPath,
          sw.replace(/__MC_WEB_CACHE_VERSION__/g, `mc-web-horizon-${hash}`),
          'utf8'
        );
      }
    }
  };
}

export default defineConfig({
  plugins: [wsRoomRelayPlugin(), injectCriticalPreloadsPlugin(), stampServiceWorkerPlugin(), precompressAssetsPlugin()],
  server: {
    port: 5173,
    host: true
  },
  worker: {
    format: 'es'
  },
  build: {
    target: 'esnext',
    chunkSizeWarningLimit: 700,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/three')) {
            return 'three-core';
          }
        }
      }
    }
  }
});
