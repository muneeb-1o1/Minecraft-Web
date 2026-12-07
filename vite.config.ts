import { defineConfig, type Plugin } from 'vite';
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

export default defineConfig({
  plugins: [wsRoomRelayPlugin(), precompressAssetsPlugin()],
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
          if (id.includes('node_modules/three/examples/jsm/postprocessing')) {
            return 'three-postfx';
          }
          if (id.includes('node_modules/three')) {
            return 'three-core';
          }
        }
      }
    }
  }
});
