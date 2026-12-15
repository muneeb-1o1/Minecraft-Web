import { defineConfig, type Plugin } from 'vite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import zlib from 'node:zlib';
import { attachWsRoomRelay } from './scripts/wsRoomRelay';

const GLSL_IDENT_CHAR_RE = /[A-Za-z0-9_]/;
const GLSL_TWO_CHAR_TOKENS = new Set([
  '++', '--', '<=', '>=', '==', '!=', '&&', '||', '^^',
  '<<', '>>', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=',
  '/*', '*/', '//'
]);

function compactGlslCodeSegment(segment: string): string {
  const collapsed = segment.replace(/\s+/g, ' ').trim();
  if (!collapsed) return '';
  let out = '';
  for (let i = 0; i < collapsed.length; i++) {
    const ch = collapsed[i];
    if (ch !== ' ') {
      out += ch;
      continue;
    }
    const prev = out.length > 0 ? out[out.length - 1] : '';
    const next = i + 1 < collapsed.length ? collapsed[i + 1] : '';
    if (!prev || !next) continue;
    const bothIdent = GLSL_IDENT_CHAR_RE.test(prev) && GLSL_IDENT_CHAR_RE.test(next);
    const formsTwoCharOp = GLSL_TWO_CHAR_TOKENS.has(prev + next);
    if (bothIdent || formsTwoCharOp) {
      out += ' ';
    }
  }
  return out;
}

function compactGlslChunk(raw: string): string {
  const withoutBlock = raw.replace(/\r\n?/g, '\n').replace(/\/\*[\s\S]*?\*\//g, ' ');
  const cleanedLines = withoutBlock
    .split('\n')
    .map((line) => line.replace(/\/\/[^\n]*/, '').replace(/[ \t]+/g, ' ').trim())
    .filter((line) => line.length > 0);

  const outLines: string[] = [];
  let codeBuffer: string[] = [];

  const flushCode = () => {
    if (codeBuffer.length === 0) return;
    const compacted = compactGlslCodeSegment(codeBuffer.join(' '));
    if (compacted) outLines.push(compacted);
    codeBuffer = [];
  };

  for (const line of cleanedLines) {
    if (line.startsWith('#')) {
      flushCode();
      outLines.push(line);
    } else {
      codeBuffer.push(line);
    }
  }
  flushCode();
  return outLines.join('\n');
}

function compactGlslPlugin(): Plugin {
  const glslHintRe = /(?:\b(?:gl_Position|gl_FragColor|void\s+main|uniform\s+\w+|varying\s+\w+|attribute\s+\w+)\b|#(?:include\s+<|ifdef\b|if\b))/;
  return {
    name: 'compact-glsl',
    apply: 'build',
    enforce: 'pre',
    transform(code, id) {
      const normalized = id.replace(/\\/g, '/');
      if (
        !normalized.endsWith('.ts') ||
        (!normalized.includes('/src/shaders/') &&
          !normalized.includes('/src/world/shaders/') &&
          !normalized.endsWith('/src/world/DistantLodManager.ts') &&
          !normalized.endsWith('/src/gameplay/DayNightCycle.ts'))
      ) {
        return null;
      }

      const sourceFile = ts.createSourceFile(normalized, code, ts.ScriptTarget.ESNext, false, ts.ScriptKind.TS);
      const replacements: Array<{ start: number; end: number; text: string }> = [];

      const visit = (node: ts.Node) => {
        if (ts.isNoSubstitutionTemplateLiteral(node)) {
          const inner = code.slice(node.getStart(sourceFile) + 1, node.getEnd() - 1);
          if (glslHintRe.test(inner)) {
            const compacted = compactGlslChunk(inner);
            replacements.push({
              start: node.getStart(sourceFile) + 1,
              end: node.getEnd() - 1,
              text: compacted
            });
          }
          return;
        }
        if (ts.isTemplateExpression(node)) {
          const fullText = code.slice(node.getStart(sourceFile), node.getEnd());
          if (glslHintRe.test(fullText)) {
            const headStart = node.head.getStart(sourceFile) + 1;
            const headEnd = node.head.getEnd() - 2; // stop before '${'
            const headCompacted = compactGlslChunk(code.slice(headStart, headEnd));
            replacements.push({
              start: headStart,
              end: headEnd,
              text: headCompacted ? `${headCompacted}\n` : ''
            });
            for (const span of node.templateSpans) {
              const lit = span.literal;
              const litStart = lit.getStart(sourceFile) + 1; // right after '}'
              const litEnd = ts.isTemplateTail(lit) ? lit.getEnd() - 1 : lit.getEnd() - 2;
              const rawSpan = code.slice(litStart, litEnd);
              const compactedSpan = compactGlslChunk(rawSpan);
              const prefix = compactedSpan.startsWith('#') ? '\n' : '';
              const suffix = !ts.isTemplateTail(lit) && compactedSpan.length > 0 ? '\n' : '';
              replacements.push({
                start: litStart,
                end: litEnd,
                text: `${prefix}${compactedSpan}${suffix}`
              });
            }
          }
        }
        ts.forEachChild(node, visit);
      };

      visit(sourceFile);
      if (replacements.length === 0) return null;

      replacements.sort((a, b) => b.start - a.start);
      let out = code;
      for (const r of replacements) {
        out = `${out.slice(0, r.start)}${r.text}${out.slice(r.end)}`;
      }
      return { code: out, map: null };
    }
  };
}

function minifyIndexHtmlPlugin(): Plugin {
  return {
    name: 'minify-index-html',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        return html
          .replace(/<!--[\s\S]*?-->/g, '')
          .replace(/>\s+</g, '><')
          .replace(/\s{2,}/g, ' ')
          .trim();
      }
    }
  };
}

const VIRTUAL_CHUNK_WORKER_URL_ID = 'virtual:chunk-worker-url';
const RESOLVED_VIRTUAL_CHUNK_WORKER_URL_ID = '\0virtual:chunk-worker-url';

function dedupChunkWorkerPlugin(): Plugin {
  let chunkWorkerRefId: string | null = null;
  const workerEntryPath = path.resolve(process.cwd(), 'src/world/ChunkWorker.ts');

  return {
    name: 'dedup-chunk-worker',
    apply: 'build',
    enforce: 'pre',
    buildStart() {
      chunkWorkerRefId = null;
    },
    resolveId(id) {
      if (id === VIRTUAL_CHUNK_WORKER_URL_ID) {
        return RESOLVED_VIRTUAL_CHUNK_WORKER_URL_ID;
      }
      return null;
    },
    load(id) {
      if (id === RESOLVED_VIRTUAL_CHUNK_WORKER_URL_ID) {
        if (!chunkWorkerRefId) {
          chunkWorkerRefId = this.emitFile({
            type: 'chunk',
            id: workerEntryPath,
            name: 'ChunkWorker'
          });
        }
        return `export default import.meta.ROLLUP_FILE_URL_${chunkWorkerRefId};`;
      }
      return null;
    },
    transform(code, id) {
      const normalized = id.replace(/\\/g, '/');
      if (!normalized.endsWith('/src/world/World.ts')) return null;
      const needle = "new URL('./ChunkWorker.ts', import.meta.url)";
      if (!code.includes(needle)) return null;
      const injected = `import __chunkWorkerUrl from '${VIRTUAL_CHUNK_WORKER_URL_ID}';\n${code.replace(
        needle,
        '__chunkWorkerUrl'
      )}`;
      return { code: injected, map: null };
    }
  };
}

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
        /^world-core-.*\.js$/,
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

function verifyBootShellBundlePlugin(): Plugin {
  return {
    name: 'verify-boot-shell-bundle',
    apply: 'build',
    closeBundle() {
      const outDir = path.resolve(process.cwd(), 'dist');
      const assetsDir = path.join(outDir, 'assets');
      if (!fs.existsSync(assetsDir)) {
        throw new Error(`Missing dist/assets directory at ${assetsDir}`);
      }

      const assetFiles = fs.readdirSync(assetsDir);
      const indexEntryNames = assetFiles.filter((f) => /^index-.*\.js$/.test(f));
      if (indexEntryNames.length === 0) {
        throw new Error('Boot-shell bundle check failed: no dist/assets/index-*.js chunk found');
      }

      const indexFiles: Array<{ file: string; rawBytes: number; brBytes: number; brKB: string }> = [];
      for (const file of indexEntryNames) {
        const full = path.join(assetsDir, file);
        const rawBytes = fs.statSync(full).size;
        const brPath = `${full}.br`;
        const brBytes = fs.existsSync(brPath) ? fs.statSync(brPath).size : rawBytes;
        if (brBytes <= 0 || brBytes >= 20 * 1024) {
          throw new Error(
            `Boot-shell bundle ${file} Brotli size ${brBytes} bytes violates (0, ${20 * 1024}) budget`
          );
        }
        const content = fs.readFileSync(full, 'utf8');
        const withoutVitePreloadMap = content.replace(
          /(?:const|let|var)\s+__vite__mapDeps\s*=[^;]+;/g,
          ''
        );
        if (
          withoutVitePreloadMap.includes('three-core') ||
          /\bfrom\s*['"][^'"]*three-core|import\s*\(?\s*['"][^'"]*three-core/.test(content)
        ) {
          throw new Error(
            `Boot-shell bundle ${file} must not statically import or reference three-core outside Vite preload metadata`
          );
        }
        indexFiles.push({
          file,
          rawBytes,
          brBytes,
          brKB: (brBytes / 1024).toFixed(2)
        });
      }

      const gameEngineFiles = assetFiles.filter((f) => /^GameEngine-.*\.js$/.test(f));
      if (gameEngineFiles.length !== 1) {
        throw new Error(
          `Expected exactly 1 dist/assets/GameEngine-*.js chunk, found ${gameEngineFiles.length}: ${gameEngineFiles.join(', ')}`
        );
      }

      const swPath = path.join(outDir, 'sw.js');
      if (!fs.existsSync(swPath)) {
        throw new Error(`Missing dist/sw.js at ${swPath}`);
      }
      const swContent = fs.readFileSync(swPath, 'utf8');
      if (swContent.includes('__MC_WEB_CACHE_VERSION__')) {
        throw new Error('dist/sw.js still contains unstamped __MC_WEB_CACHE_VERSION__ placeholder');
      }

      const headersPath = path.join(outDir, '_headers');
      if (!fs.existsSync(headersPath)) {
        throw new Error(`Missing dist/_headers at ${headersPath}`);
      }

      let totalRaw = 0;
      let totalGz = 0;
      let totalBr = 0;
      const walk = (dir: string) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            walk(full);
          } else if (entry.name.endsWith('.br')) {
            totalBr += fs.statSync(full).size;
          } else if (entry.name.endsWith('.gz')) {
            totalGz += fs.statSync(full).size;
          } else {
            totalRaw += fs.statSync(full).size;
          }
        }
      };
      walk(outDir);

      const totalRawKB = (totalRaw / 1024).toFixed(2);
      const totalGzKB = (totalGz / 1024).toFixed(2);
      const totalBrKB = (totalBr / 1024).toFixed(2);

      console.log(
        '[bundle-budget]',
        JSON.stringify({ indexFiles, gameEngineFiles, totalRawKB, totalGzKB, totalBrKB })
      );

      if (totalBr <= 0 || totalBr >= 512 * 1024) {
        throw new Error(
          `Total dist/ Brotli size ${totalBr} bytes violates (0, ${512 * 1024}) budget`
        );
      }
    }
  };
}

export default defineConfig({
  plugins: [
    dedupChunkWorkerPlugin(),
    compactGlslPlugin(),
    minifyIndexHtmlPlugin(),
    wsRoomRelayPlugin(),
    injectCriticalPreloadsPlugin(),
    stampServiceWorkerPlugin(),
    precompressAssetsPlugin(),
    verifyBootShellBundlePlugin()
  ],
  esbuild: {
    legalComments: 'none'
  },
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
          const normalized = id.replace(/\\/g, '/');
          if (normalized.includes('node_modules/three')) {
            return 'three-core';
          }
          if (
            /\/src\/world\/(?:BlockTypes|ChunkMesher|TerrainGenerator|StructureGenerator|VoxelLighting|LodBuilder|Noise)\.ts$/.test(
              normalized
            )
          ) {
            return 'world-core';
          }
        }
      }
    }
  }
});
