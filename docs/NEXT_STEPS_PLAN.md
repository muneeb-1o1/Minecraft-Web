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

## 4. Wave Next-2+ Follow-On Opportunities

Any Wave Next-2+ optimization must be driven strictly by measurements observed via `npm run smoke`:

1. **Conditional PBR / `OffscreenCanvas` TextureAtlas Synthesis (R3 Rule):**
   - Only defer `buildNormalRoughnessEmissiveMaps()` or offload `TextureAtlas` synthesis to an `OffscreenCanvas` worker if `npm run smoke` measures **`textureAtlasMs > 150` ms** **and** deferring measurably reduces `enterWorldMs` without regressing `bootMs`.
2. **Preload Priority Tuning (`injectCriticalPreloadsPlugin`):**
   - Evaluate from `npm run smoke` telemetry whether preloading `ChunkWorker-*.js` (loaded via `new Worker(...)` rather than main-thread ES import) or `GameEngine-*.js` helps `enterWorldMs` or competes with initial menu paint (`bootMs`), and narrow `priorityPatterns` only if measured evidence warrants it.
3. **CI Bundle & Smoke Telemetry Parity:**
   - Extend `.github/workflows/ci.yml` with explicit boot-shell checks (`index-*.js` `< 20 KB`, zero `three-core`, single `GameEngine-*.js`, stamped `sw.js`, `_headers`) and run `npm run smoke` whenever `/usr/bin/google-chrome` or `/usr/bin/chromium` is present on the runner.
4. **Post-Boot Engine Startup Smoothing:**
   - Profile secondary GUI initialization (`TradingGUI`, `FurnaceGUI`, `ChestGUI`, `EnchantingGUI`, `BrewingGUI`), worker pool warmup, and initial spawn-vista meshing inside `GameEngine` without splitting `GameEngine` into multiple dynamic chunks.
