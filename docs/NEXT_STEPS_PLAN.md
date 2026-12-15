# Next Steps Plan — Wave Next-1 & Follow-On Roadmap

This document tracks the **Wave Next-1 (Boot-Shell Decoupling & Startup Optimization)** engineering changes on `muneeb-1o1/Minecraft-Web` and defines the guarded roadmap for Wave Next-2+.

---

## 1. Wave Next-1 Implemented Changes (`N1-1` .. `N1-4`)

### `N1-1` — Zero-Dependency World Constants (`src/world/WorldConstants.ts`)
- Created `src/world/WorldConstants.ts` with **zero runtime imports**, exporting:
  - `CHUNK_WIDTH = 16`, `CHUNK_HEIGHT = 256`, `CHUNK_DEPTH = 16`
  - `CHUNK_VOLUME = 65536`, `CHUNK_COLUMN_AREA = 256`
  - `SECTION_HEIGHT = 16`, `SECTIONS_PER_CHUNK = 16`, `ALL_SECTIONS_MASK = 0xffff`
- Updated `src/world/TerrainGenerator.ts`, `src/world/Chunk.ts`, and `src/world/ChunkMesher.ts` to source and re-export these constants from `WorldConstants.ts` so all existing callers and `TerrainGenerator.CHUNK_HEIGHT` invariants remain intact.

### `N1-2` — Zero-Dependency Room Code Extraction (`src/multiplayer/RoomCode.ts`)
- Extracted `ROOM_CODE_LENGTH`, `ROOM_CODE_ALPHABET`, `generateRoomCode`, `extractRoomCodeCandidate`, `sanitizeRoomCodeInput`, `hasAmbiguousRoomCodeChars`, `normalizeRoomCode`, and `isValidRoomCode` into zero-dependency `src/multiplayer/RoomCode.ts`.
- Re-exported all room-code symbols from `src/multiplayer/Protocol.ts`, switched `src/config/ShareLink.ts` and `src/ui/MainMenu.ts` to import directly from `../multiplayer/RoomCode`, and cleaned `Protocol.ts` to use `import type` for `BlockTypes`, `ChunkWorker`, and `WeatherSystem` plus `WorldConstants.ts` for `CHUNK_HEIGHT` / `CHUNK_VOLUME` (eliminating `../world/Chunk` and `../world/TerrainGenerator` runtime imports).

### `N1-3` — Lightweight Menu Boot Audio & Hand-off (`src/audio/MenuClickAudio.ts`)
- Created zero-dependency `src/audio/MenuClickAudio.ts` exporting `MenuClickSound` (`playClick`, optional `setMasterVolume`, optional `dispose`) and `MenuClickAudio` with:
  - Lazy `AudioContext` creation (none in constructor; zero global window listeners at boot)
  - `45 ms` click cooldown deduplication matching `SoundManager.playClick()`
  - Clamped `[0, 1]` master volume with non-finite guards and safe `dispose()`
- Updated `src/ui/MainMenu.ts` to depend only on `import type { MenuClickSound }` and expose `attachSoundManager(sounds: MenuClickSound): void` (disposing a prior distinct instance).
- Updated `src/main.ts` to boot with `new MenuClickAudio()`, and `src/GameEngine.ts` to construct/attach the full `SoundManager` via `this.mainMenu.attachSoundManager(this.sounds)` while keeping the `Game` constructor signature unchanged.

### `N1-4` — Startup Instrumentation, Preloads & Bundle Gate
- Instrumented `src/textures/TextureAtlas.ts` constructor with `try/catch`-guarded `performance.mark` / `performance.measure` spans:
  - `mc:texture-atlas` (full constructor)
  - `mc:texture-atlas:albedo` (`generateAllTextures()`)
  - `mc:texture-atlas:pbr` (`buildNormalRoughnessEmissiveMaps()`)
- Updated `scripts/smoke-bench.mjs` to query `performance.getEntriesByName(name, 'measure')` and emit `textureAtlasMs`, `textureAtlasAlbedoMs`, and `textureAtlasPbrMs` alongside `bootMs`, `enterWorldMs`, `warmupMs`, `frames`, `avgFps`, and `errors` (runtime figures are measured directly via `npm run smoke` rather than estimated).
- Preserved `injectCriticalPreloadsPlugin` in `vite.config.ts` and added `verifyBootShellBundlePlugin()` to enforce the boot-shell and Brotli bundle budgets at `npm run build` time.

---

## 2. Boot-Shell Dependency DAG

Post Wave Next-1, every module statically reachable from `src/main.ts` is lightweight and engine-free:

- `src/main.ts`
  - `./audio/MenuClickAudio` (0 imports)
  - `./ui/MainMenu`
    - `import type { MenuClickSound }` (erased at compile time)
    - `../config/ShareLink` -> `./GraphicsSettings` (0 imports), `../multiplayer/RoomCode` (0 imports)
    - `../persistence/WorldStorage` (0 imports)
    - `../multiplayer/RoomCode` (0 imports)
  - `./persistence/WorldStorage` (0 imports)
  - `./config/ShareLink`
  - `./ui/ErrorOverlay` (0 imports)
  - `void import('./GameEngine')` (sole dynamic import -> single `GameEngine-*.js` chunk)

---

## 3. Architectural Invariants & Acceptance Budgets

All changes in Wave Next-1 and Wave Next-2+ must uphold the invariants in `AGENTS.md` and `docs/architecture/README.md`:

- **Menu-First Boot & Single Engine Chunk:** `src/main.ts` paints `MainMenu` first without waiting for `three` or `GameEngine`. `src/GameEngine.ts` must contain zero dynamic `import()` calls so exactly one `dist/assets/GameEngine-*.js` chunk is emitted.
- **Bundle & Service Worker Budgets:**
  - `dist/assets/index-*.js` Brotli (`.br`) size **< 20 KB** (`20 * 1024` bytes) with **0** `three-core` references.
  - `dist/sw.js` stamped (`mc-web-horizon-<8hex>`, no `__MC_WEB_CACHE_VERSION__` placeholder) and `dist/_headers` emitted.
  - Total `dist/` `.br` size **< 512 KB** (`< 380 KB` preferred); `dist/` is never committed.
- **100% Procedural Assets:** All textures (`TextureAtlas.ts`), mobs (`Mob.ts`), and audio (`SoundManager.ts`, `MenuClickAudio.ts`) remain 100% code-synthesized with zero copyrighted external assets.
- **Security, CSP & Authority:** Preserve `public/_headers` CSP & `Permissions-Policy` (`https:`, `wss:`, `ws:`, `microphone=(self)`, `blob:`, `data:`), safe DOM updates (`textContent` + explicit node creation; zero interpolated `innerHTML`), and relay/session authority checks (`worker.js`, `wsRoomRelay.ts`, `Protocol.ts`, `SessionManager.ts`).
- **Save Compatibility & World Height:** Preserve `WorldStorage.ts` (`SerializedWorldState`, `migrateWorldState`, `__bak1`/`__bak2` rolling backups, `.mcweb` streaming bounds) and `CHUNK_HEIGHT = 256` (`TerrainGenerator.CHUNK_HEIGHT` / `WorldConstants.CHUNK_HEIGHT`).
- **Verification Gate:** `npx tsc --noEmit`, `npm test`, `npm run build`, `npm run smoke` (when Chromium is available), and green `verify` + `Cloudflare Pages` CI checks.

---

## 4. Wave Next-2 Implemented Changes (`N2-1` .. `N2-5`)

Merged via `#38` (`d6e9d03`) and `#39` (`f47658c`):
- **`N2-1` & `N2-2` (`#38`):** Section-sparse lazy `Chunk` backing (`sectionBlocks` / `sectionLight` / `sectionRgbLight`), `compactSections()`, raw-array caller updates, CPU-scaled Web Worker pool (`computeChunkWorkerPoolSize`), forward-cone look-ahead prioritization (`computeChunkPriorityScore`), and stale worker request cancellation (`cancel` IPC).
- **`N2-3` .. `N2-5` (`#39`):** Hot-path allocation audit (caller-reused flow vectors & particle pooling), frustum/distance section culling in `World.updateSectionVisibility`, merged static `MobModelBuilder` meshes for draw-call reduction, and `scripts/smoke-bench.mjs --soak` (`npm run smoke:soak`) stability metrics.

---

## 5. Wave Next-3 Implemented Changes (`N3-1` .. `N3-4`)

Triggered directly by `npm run smoke` telemetry on `f47658c` (`textureAtlasMs: 544.5 ms > 150 ms`, `bootMs: 716 ms`, `enterWorldMs: 11230 ms`):

1. **`N3-1` — Zero-Skia Buffered `TextureAtlas` & Conditional Deferred PBR (`src/textures/TextureAtlas.ts`, `src/textures/TextureUtils.ts`, `src/world/World.ts`):**
   - Replaced per-pixel Canvas2D `fillRect(1,1)` and RegExp `parseColor()` calls in tile painters with packed `Uint32Array` backing buffers (`packColor32`, single `putImageData` flush, with seamless real-context fallback for the 5 vector/text tiles).
   - Added `{ deferPbr?: boolean }` + idempotent `ensurePbrMaps()` so `potato`/`low` presets skip normal/roughness/metalness `512x512` synthesis and GPU mipmap uploads cleanly, while upgrading automatically when selecting `medium+`.
   - Measured improvement in headless Chromium (`npm run smoke`): **`textureAtlasMs` `544.5 ms -> 118.3–172.1 ms` (`-68%` to `-78%`)**; **`bootMs` `716 ms -> 200–316 ms`**.
2. **`N3-2` — Seamless 3D Menu Reveal (`index.html`, `src/styles/main.css`, `src/ui/MainMenu.ts`, `src/GameEngine.ts`):**
   - Added deep twilight `#critical-boot-css` backdrop and `.title-screen-container.vista-warming` crossfade veil so first paint has zero flat-gradient flash.
   - Deferred `#webgl-canvas.vista-ready` reveal until core 3×3 spawn vista chunks mount (with a `1400 ms` safety ceiling) so the menu transitions directly onto a cohesive 3D panorama instead of streaming chunks piecemeal in void.
3. **`N3-3` — Background Playable World Preloading & Hot Worker Pool Reuse (`src/world/MenuWorldPreloader.ts`, `src/world/World.ts`, `src/GameEngine.ts`, `src/ui/MainMenu.ts`):**
   - Added `MenuWorldPreloader` (prefetches saved world state via `WorldStorage.loadWorld`, runs `generate` + `meshSections` around saved player position on idle Web Workers, emits `onPreloadHint` from world/co-op selection, and cancels safely on target change or `dispose()`).
   - Added `World.detachWorkerPool()` + `existingWorkers` reuse (`globalWorldRequestId` monotonic IDs), `World.adoptPrewarmedChunks()`, incremental idle `warmNextSecondaryGui()`, immediate `MainMenu.pendingWorldLaunch` tracking, and `{ centerOnly: this.world.hasActiveWorkers() }` spawn streaming.
   - Measured improvement in headless Chromium (`npm run smoke` / `npm run smoke:soak`): **`enterWorldMs` `11230 ms -> 5882–6593 ms` (`-41%` to `-48%`)**, 15s soak `ok: true`, `heapGrowthMB: -5.95` to `1.24`, `domNodeGrowth: 0`, `errors: []`.
4. **`N3-4` — CI Boot-Shell & Smoke Telemetry Parity (`.github/workflows/ci.yml`, `vite.config.ts`):**
   - Evaluated `injectCriticalPreloadsPlugin()` (`ChunkWorker` preload retained alongside `three-core` and `GameEngine` to keep worker startup warm for `enterWorldMs`).
   - Extended `.github/workflows/ci.yml` to enforce `< 20 KB` boot-shell `.br`, single `GameEngine-*.js`, stamped `sw.js`, `_headers`, `< 512 KB` total `.br`, and execute `npm run smoke` when Chrome/Chromium is present on the runner.
