# Next Steps Plan — Wave Next-1..Next-8 Implementation Log & Next-9..Next-10 Roadmap

This document tracks the **Wave Next-1..Next-8** performance, boot-shell, bundle, worker-offload, spawn/transition, audio/sky, shader-warmup, meshing, relighting, universal preload, adaptive scaling, pacing, and profiling improvements on `muneeb-1o1/Minecraft-Web`, together with the planned **Waves Next-9..Next-10** roadmap.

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
- **`N2-1` (`#38`) — Section-Sparse `Chunk` Backing (`src/world/Chunk.ts`, `src/world/World.ts`):** Replaced eager flat `65536`-element chunk arrays with lazy `16 × 16 × 16` section arrays (`sectionBlocks`, `sectionLight`, `sectionRgbLight`), added `compactSections()` and `getSparseMemoryStats()`, and added zero-materialization `extractNeighborEdgeInto()` + raw-array caller updates across `World.ts`.
- **`N2-2` (`#38`) — Scaled Chunk Worker Pool & Look-Ahead Scheduling (`src/world/World.ts`, `src/world/ChunkWorker.ts`):** Scaled worker pool up to 6 `ChunkWorker` instances (`computeChunkWorkerPoolSize()`), added forward-cone chunk prioritization (`computeChunkPriorityScore()`), and added `cancel` IPC (`markWorkerRequestsCancelled()`, `consumeCancelledWorkerRequest()`) to drop stale out-of-range jobs.
- **`N2-3` (`#39`) — Hot-Path Zero-Allocation Audit (`src/world/FluidSimulator.ts`, `src/entities/MobManager.ts`):** Updated `FluidSimulator.getFlowVector()` to mutate and return caller-reused `THREE.Vector3` scratch vectors and added `particlePool` reuse in `MobManager` (`updateParticles()`).
- **`N2-4` (`#39`) — Per-Section Frustum Culling & Static Mob Merging (`src/world/World.ts`, `src/entities/MobModelBuilder.ts`):** Added `World.updateSectionVisibility()` (`shadowGuardRadius = 52`) and `mergeStaticBoxParts()` in `MobModelBuilder.ts` to merge static vertex-colored sub-parts and cut mob draw calls.
- **`N2-5` (`#39`) — Headless Chromium Soak Harness (`scripts/smoke-bench.mjs`, `package.json`):** Added `parseSmokeArgs()` (`--soak`, `--soak-ms=<ms>`) and `evaluateSoakMetrics()` (`npm run smoke:soak`) gating `heapGrowthMB <= 96` and `domNodeGrowth <= 250`.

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

---

## 6. Wave Next-4 Implemented Changes (`N4-1` .. `N4-4`)

1. **`N4-1` — Shared `world-core` Chunk, Worker Deduplication & `< 380 KB` Brotli Bundle (`vite.config.ts`, `src/styles/main.css`, `src/entities/MobModelBuilder.ts`):**
   - Added `dedupChunkWorkerPlugin()` (`virtual:chunk-worker-url`) in `vite.config.ts` to emit a single `ChunkWorker-*.js` chunk and rewrite `new URL('./ChunkWorker.ts', import.meta.url)` in `World.ts` at build time, while routing pure DOM-free/Three-free shared world modules (`BlockTypes.ts`, `ChunkMesher.ts`, `TerrainGenerator.ts`, `StructureGenerator.ts`, `VoxelLighting.ts`, `LodBuilder.ts`, `Noise.ts`) into `manualChunks` (`world-core-*.js`) and preloading `/^world-core-.*\.js$/` in `injectCriticalPreloadsPlugin()`.
   - Refined `compactGlslPlugin()` (`compactGlslCodeSegment()`, `compactGlslChunk()`) to remove redundant GLSL whitespace safely while preserving `#` directive line breaks and two-character operators (`++`, `--`, `<=`, `>=`, `==`, `!=`, `&&`, `||`, etc.).
   - Trimmed unused `.loading-*` / `.enchanted-slot` CSS rules from `src/styles/main.css` and extracted shared `addPart()`, `addLegs()`, and `addMirrorPair()` helpers in `src/entities/MobModelBuilder.ts`.
   - Measured `dist/` build output: **`363.61 KB`** total `.br` (`1747.29 KB` raw, `443.22 KB` `.gz`), `index-*.js.br: 15.08 KB` (`< 20 KB`), `world-core-*.js.br: 24.94 KB`, `ChunkWorker-*.js.br: 1.09 KB`, `PbrAtlasBuilder-*.js.br: 3.78 KB`, `GameEngine-*.js.br: 202.18 KB`, `three-core-*.js.br: 99.58 KB`.
2. **`N4-2` — Off-Thread Worker-Backed `PbrAtlasBuilder` (`src/textures/PbrAtlasBuilder.ts`, `src/textures/TextureAtlas.ts`, `src/world/ChunkWorker.ts`, `src/world/World.ts`, `src/GameEngine.ts`):**
   - Extracted pure DOM-free / Three-free Sobel PBR map synthesis (`PbrAtlasInput`, `PbrAtlasPixelBuffers`, `buildPbrAtlasMaps()`, reusing `packRgba32` from `TextureUtils.ts`) into `src/textures/PbrAtlasBuilder.ts` with bit-for-bit pixel parity against `TextureAtlas.buildNormalRoughnessEmissiveMaps()`.
   - Added `BuildPbrAtlasRequest` (`type: 'buildPbr'`) and `PbrAtlasBuiltResponse` (`type: 'pbrBuilt'`) with zero-copy 4-buffer transfers to `ChunkWorker.ts`, plus `World.requestExternalAtlasPbr(input)` cloning input buffers and returning `null` cleanly when `workers.length === 0`.
   - Added `applyPbrPixelBuffers()` and `ensurePbrMapsAsync(offload?: PbrOffloadFn)` with in-flight promise coalescing and synchronous `ensurePbrMaps()` fallback in `TextureAtlas.ts` (resizing deferred `1x1` canvases to `512x512` before `putImageData`, marking textures `needsUpdate = true`, and emitting `'mc:texture-atlas:pbr'` marks/measures), driven non-blockingly by `GameEngine.warmupAtlasPbr()` on `medium+` presets.
3. **`N4-3` — Preset Launch & Full UI Round-Trip Chrome E2E (`scripts/smoke-bench.mjs`, `package.json`):**
   - Extended `parseSmokeArgs(argv)` to support `--preset=<potato|low|medium|high|ultra|cinematic>` and `--e2e` while keeping `{ soak, soakMs }` return compatibility, navigating Chrome to `/?preset=...`, measuring `textureAtlasPbrMs` on `medium+` tiers, and executing full UI round-trip E2E (`Escape` -> `#pause-menu` -> `#save-quit-btn` -> `#title-screen` & `window.game.isInGame === false` -> `#singleplayer-btn` -> `#world-list .world-item` -> `#play-selected-world-btn` -> `#hud` re-entry with 0 errors).
   - Added `"smoke:e2e": "node scripts/smoke-bench.mjs --preset=medium --e2e"` in `package.json`.
4. **`N4-4` — Documentation & Wave Next-4 Verification Suite (`docs/architecture/README.md`, `docs/NEXT_STEPS_PLAN.md`, `test/wave-next-4.test.ts`):**
   - Updated architecture and Wave Next-1..Next-4 implementation docs and added `test/wave-next-4.test.ts` verifying `PbrAtlasBuilder` determinism/tile clamping/parity, `TextureAtlas({ deferPbr: true })` async coalescing/fallback/perf marks, `World.requestExternalAtlasPbr` worker IPC/no-worker null fallback, `parseSmokeArgs` `--preset`/`--e2e`, and `< 380 KB` `dist/` bundle acceptance.

---

## 7. Wave Next-5 Implemented Changes (N5-1 .. N5-3)

1. **`N5-1` — Spawn Cross Priority, Loaded-Chunk Herd Placement & Transition Loop Guard (`src/world/World.ts`, `src/entities/MobManager.ts`, `src/GameEngine.ts`):**
   - Updated `World.getSafeSpawnLocation()` to floor `(targetX, targetZ)` to `(centerX, centerZ)`, check the center column first, and search via `findSpot()` across already-loaded cardinal cross chunks (`maxRadius = 16`, `loadedOnly = true`, `cardinalOnly = true`) and other loaded chunks within radius `16` (`this.getChunk(...)`) before falling back to radius `32` synchronous chunk generation.
   - Updated `MobManager.spawnNaturalHerds()` to pick initial herd, bee, village `(23, 7)`, and fish positions only inside already-loaded chunks via `tryPickLoadedSurface()` and `this.world.getChunk(...)` guards (with loaded cardinal-cross fallbacks), avoiding synchronous outer-chunk generation during `startWorld()`.
   - Added `private isTransitioningWorld: boolean = false` around `Game.startWorld()` in a `try/finally` block and an early-return skip in `Game.startLoop()` (resetting `lastTime`, `lastRenderTime`, and `this.simClock.reset()`) so title-vista rendering does not starve async IndexedDB `WorldStorage.loadWorld()` callbacks. Updated `Game.setupTitleVista()` to restore `this.isPureTitleWorld` when returning to an unmodified overworld title vista (`currentDimension === 'overworld' && getDeltaCount() === 0 && !isV1LegacyMode`), while keeping zero dynamic `import()` calls in `src/GameEngine.ts`.
2. **`N5-2` — Lazy Moon Phase Painting & Deferred Audio Buffer / Reverb IR Synthesis (`src/gameplay/DayNightCycle.ts`, `src/audio/SoundManager.ts`, `src/audio/AmbientMusicPlayer.ts`):**
   - Updated `DayNightCycle` (`normalizeMoonPhase()`, `ensureMoonPhaseTexture()`, `createMoonPhaseTextures()`, `setMoonPhase()`) to paint only the active initial moon phase (`currentMoonPhase`, default `4`) during construction (`1` `256x256` canvas instead of `8`) and lazily paint/cache remaining phases when `update()` crosses a day boundary, `setDayCount()` changes day, or `setMoonPhase()` switches phase.
   - Updated `SoundManager.ensureContext()` to defer `initCachedNoiseBuffers()` (`1.0 s` white, `3.0 s` white, and `3.0 s` pink noise buffers) via `scheduleDeferredTask(..., 0)` (with closed-context guards), while retaining synchronous per-buffer fallback inside `getNoiseBuffer()` (`ensureWhiteNoiseBuffer()`, `ensurePinkNoiseBuffer()`) for immediate noise SFX.
   - Updated `AmbientMusicPlayer.initReverbBus()` to wire dry playback and the lightweight cross-delayed echo tail (`delayL`/`delayR`) immediately while deferring the `2.6 s` stereo `Math.pow` impulse-response `AudioBuffer` + `ConvolverNode` setup into `attachConvolverReverb()` via `setTimeout(..., 60)`.
3. **`N5-3` — Mob Material Culling, Dead CSS Trim & Wave Next-5 Verification (`src/entities/MobModelBuilder.ts`, `src/styles/main.css`, `test/wave-next-5.test.ts`):**
   - Updated `MobModelBuilder.ts` to drop redundant `side: THREE.DoubleSide` on closed `BoxGeometry` parts in `buildBee()` (`wing`) and `buildEnderDragon()` (`membrane`), and converted `buildFish()` `dorsal` and `fin` geometries from `PlaneGeometry` + `DoubleSide` to thin `BoxGeometry(..., ..., 0.015)` with `FrontSide` (keeping `tail` as `PlaneGeometry` + `DoubleSide`).
   - Removed the unused `.v1-milestone-meta` CSS rule from `src/styles/main.css`.
   - Added `test/wave-next-5.test.ts` covering `World.getSafeSpawnLocation()`, `MobManager.spawnNaturalHerds()`, `DayNightCycle` lazy moon textures, `SoundManager`/`AmbientMusicPlayer` deferred synthesis + sync fallback, `GameEngine.ts` `isTransitioningWorld`/`isPureTitleWorld`/zero dynamic `import()`, and `MobModelBuilder`/CSS invariants (full build, test, and Chrome smoke/e2e/soak gates run in post-edit verification).

---

## 8. Wave Next-6 Implemented Changes (`N6-1` .. `N6-3`)

1. **`N6-1` — EntityShader Cache-Key Fix & Single-Pass Material Collapsing (`src/world/shaders/EntityShader.ts`, `src/gameplay/SplashSystem.ts`, `src/entities/MobModelBuilder.ts`, `src/world/World.ts`, `src/gameplay/DayNightCycle.ts`):**
   - Updated `applyEntityMaterialShader()` in `EntityShader.ts` to check own-property overrides (`Object.prototype.hasOwnProperty.call(...)` and inequality against `THREE.Material.prototype`) before binding `baseCacheKey` / `baseOnBefore`, returning `` `voxel_entity_v1_${mat.type}` `` by default (or `voxel_entity_v1_<custom>` when an own `customProgramCacheKey` exists) instead of letting `Material.prototype.customProgramCacheKey` embed `onBeforeCompile.toString()` source into program cache keys.
   - Switched `SplashSystem.rippleMat` (`RingGeometry` rotated `-Math.PI / 2` to face `+Y`) from `THREE.DoubleSide` to `THREE.FrontSide`, added `forceSinglePass: true` to `World.waterMaterial` and `MobModelBuilder.buildFish()` `tail` `MeshLambertMaterial` (retaining `THREE.DoubleSide`), and switched `DayNightCycle` celestial billboards (`sunMesh`, `sunGlowMesh`, `moonMesh`, `moonGlowMesh`, oriented via `lookAt(...)`) from `THREE.DoubleSide` to `THREE.FrontSide`.
2. **`N6-2` — Lazy Per-Container GUIs & `BrewingGUI` Rebind (`src/GameEngine.ts`, `src/multiplayer/CoopCoordinator.ts`):**
   - Removed `ensureSecondaryGuis()` from `Game.startWorld()` and `GameCoopHost` (`CoopCoordinator.ts`), and removed `warmNextSecondaryGui()` from `Game.startLoop()`, replacing them with individual lazy helpers (`ensureTradingGui()`, `ensureFurnaceGui()`, `ensureChestGui()`, `ensureEnchantingGui()`, `ensureBrewingGui()`) invoked only inside each open callback (`interaction.onOpenTrading`, `onOpenFurnace`, `onOpenChest`, `onOpenEnchanting`, `onOpenBrewing`, and `mobManager.onVillagerInteract`), while preserving zero dynamic `import()` calls in `src/GameEngine.ts`.
   - Rebound `this.brewingManager.onStandUpdated = () => { if (this.brewingGui?.isOpen) this.brewingGui.render(); };` inside `Game.startWorld()` when `this.brewingGui` already exists across world sessions.
3. **`N6-3` — Incremental Post-Vista Shader Warmup, `TS6133` Cleanup & Verification (`src/GameEngine.ts`, `src/world/World.ts`, `src/entities/*`, `src/gameplay/*`, `src/multiplayer/InternetTransport.ts`, `src/player/Player.ts`, `src/shaders/RTXPipeline.ts`, `src/textures/*`, `src/ui/InventoryGUI.ts`, `src/world/Noise.ts`, `test/wave-next-6.test.ts`):**
   - Added `World.getLodMaterial()` and `Game.stepIdleShaderWarmup()` (executed during `!this.isInGame && this.isVistaRevealed && !this.isTransitioningWorld && !this.mainMenu?.pendingWorldLaunch`, reset in `setupTitleVista()` and `setGraphicsPreset()`, and guarded safely when headless/mock renderers lack `renderer.compile`): Step 0 runs `renderer.compile(this.scene, this.camera)` directly (avoiding Three.js r160 `compileAsync`'s un-cancellable `setTimeout` readiness polling against disposed `World` materials on saved-world re-entry), and Steps 1–14 compile one temporary probe `THREE.Mesh` (`createWarmupProbeGeometry`) per idle frame against `this.scene` for `EntityShader`-patched `MeshStandardMaterial` and `MeshLambertMaterial` permutations, `getSharedContactShadowResources().mat`, `world.getLodMaterial()` (when `lodRadiusChunks > 0`, supplying `aIsWater`), and opaque/transparent `MeshBasicMaterial` variants, disposing temporary geometries immediately and cleaning up `warmupProbeMaterials` in `Game.dispose()` via `disposeWarmupProbeMaterials()`.
   - Removed unused locals, parameters, private fields, and imports (`TS6133`) in `GameEngine.ts` (`BLOCK_DEFS`), `World.ts` (`W`/`D` in `updateEntityLightGrid()`), `Mob.ts` (`ItemId`), `MobTextures.ts` (`_h`), `BedManager.ts` (`bedPosition`), `Inventory.ts` (`BLOCK_DEFS`), `InternetTransport.ts` (`primaryBrokerIndex`), `Player.ts` (`ItemId`, unread `fallDistance` while keeping `highestFallY` fall-damage tracking), `RTXPipeline.ts` (`savedExposure`), `BlockTexturePainters.ts` (`setTileMetalness`), `TextureUtils.ts` (`p3`), `InventoryGUI.ts` (`inventoryWindow`), and `Noise.ts` (`fade`, `lerp`, `grad2D`).
   - Added `test/wave-next-6.test.ts` verifying `EntityShader` cache-key isolation, single-pass/`FrontSide` material invariants (`SplashSystem`, `MobModelBuilder`, `World`, `DayNightCycle`), `GameEngine.ts` zero dynamic `import()` + per-GUI lazy instantiation + `BrewingGUI.onStandUpdated` rebind, and `stepIdleShaderWarmup()` / `renderer.compile()` headless-safe incremental warmup behavior.

---

## 9. Wave Next-7 Implemented Changes (`N7-1` .. `N7-3`)

> **Baseline vs. Wave Next-7 Delta (`ab550e1`):** Before Wave Next-7 edits, `src/world/ChunkMesher.ts` already implemented solid coplanar greedy meshing (`PASS 2`, `isGreedyOpaque`), 4-corner smooth AO (`computeFaceCornerAO()`, `AO_LEVELS`, `maskAO0..3`), `flipDiag = ao0 + ao2 < ao1 + ao3` in `emitGreedySolidQuad()`, quantized smooth biome tints (`smoothTintR/G/B`), and `aTileRect` UV tiling, while `src/world/VoxelLighting.ts` already derived its runtime dimensions from `TerrainGenerator.CHUNK_HEIGHT` (`256`, `CHUNK_VOL = 65536`, `X_EDGE_LEN = 4096`, `Z_EDGE_LEN = 4096`, `PAD_VOL = 82944`) despite carrying stale `128` / `2048` / `32768` / `41472` comments. Wave Next-7 completed the remaining geometry, relighting, and preload updates:

1. **`N7-1` — Solid Greedy AO Diagonal Flip Audit & Translucent Water Greedy Merge (`src/world/ChunkMesher.ts`):**
   - Audited `emitGreedySolidQuad()` (`flipDiag = ao0 + ao2 < ao1 + ao3`) and `pushQuad()` triangle winding against `MESHER_FACES[f].corners` across all 6 face normals (`PX`, `NX`, `PY`, `NY`, `PZ`, `NZ`), confirming single-corner AO flips indices cleanly on opposite corner pairs (`(0,2)` vs `(1,3)`) with zero Three/DOM imports.
   - Added module-level 256-entry slice scratch buffers (`waterTop*`, `waterBot*`) and `flushWaterHorizontalSlice()` inside Section 1G to greedy-merge coplanar horizontal `Block.WATER` top (`PY`) and bottom (`NY`) faces per Y slice whenever `wDepth` (`aWaterDepth` quantized at `1e-3` and `< 0.0005`), `yTop` (`y + 1 - 0.12` when exposed above), `skyLight`, `blockLight`, and `rgbLight` match—preserving shoreline taper (`0.05` shore vs `0.12` shallow), `y < seaLevel - 2` depth floor (`0.35`), `isMissingNeighbor` side culling, `meshChunkData` / `meshChunkSections` parity, and untouched `WaterShader.ts` / `TerrainShader.ts` contracts (reducing flat ocean top water from `1024v / 512t` to `4v / 2t`, and shoreline gradients from `960v / 480t` to `16v / 8t`).
2. **`N7-2` — `VoxelLighting.ts` 256-Height Audit & Section-Localized Incremental Relighting (`src/world/VoxelLighting.ts`, `src/world/ChunkWorker.ts`, `src/world/World.ts`):**
   - Updated all stale `128` / `2048` / `32768` / `41472` / `2KB` / `32KB` comments in `VoxelLighting.ts` to `256`-height `16 × 256 × 16` volumes (`CHUNK_VOL = 65536`, `X_EDGE_LEN = 4096`, `Z_EDGE_LEN = 4096`, `PAD_VOL = 82944`, `4KB`/`64KB`, zero hardcoded `128` bounds), sealed the 4 out-of-bounds diagonal corner columns (`px = 0|17, pz = 0|17`) as `Block.STONE` in `populatePadBlocksBand()`, and added auto-growing `pushBfsQueue` / `pushRemoveQueue`.
   - Added `LOCAL_RELIGHT_RADIUS = 16`, `MAX_SKYLIGHT_COL_SPAN = 32`, `MAX_LOCAL_RELIGHT_BAND_HEIGHT = 64`, `LocalRelightOptions`, `LocalRelightResult`, and `computeLocalRelight()` in `VoxelLighting.ts`, tracing only the edited `(x, z)` skylight column downward and running bounded `[minY - 1, maxY + 1]` skylight removal+re-flood and 3-channel RGB blocklight BFS (cleanly falling back to `computeChunkLighting()` on wide `> 32` skylight exposure, `> 64` band height, or missing neighbor light slabs).
   - Exported `RelightYRange`, `LocalRelightEdit`, and `resolveWorkerMeshLighting()` in `ChunkWorker.ts` (merging `changedSectionsMask` into `meshSections`), and wired `World.pendingLocalRelights` in `World.setBlock()`, `rebuildChunkMesh()`, `dispatchChunkMeshWorker()`, and `requestExternalChunkMesh()` (with full-chunk fallback on `setBlocksBatch()`, cross-border neighbor edits, or repeated dirty edits).
3. **`N7-3` — Universal Create-World Prewarming & Boot-Shell Isolation (`src/ui/MainMenu.ts`, `src/world/MenuWorldPreloader.ts`, `src/GameEngine.ts`):**
   - Exported pure `resolveWorldSeedInput(raw, fallbackSeed)` in `MainMenu.ts`, drafted `pendingCreateSeed` on `#create-new-world-btn` while clearing `#new-world-seed` and firing `onPreloadHint` with `id: '__create_preview__'` (`isNewWorld: true`), debounced (`180 ms`) `onPreloadHint` updates on `#new-world-seed` (`input`/`change`), `#worldtype-toggle-btn`, and `#gamemode-toggle-btn`, and reused `pendingCreateSeed` on `#confirm-create-world-btn` when blank (with timer/seed cleanup on cancel, `Escape`, and `launchWorld()`) while keeping `MainMenu.ts` 100% engine-free.
   - Exported `isVirtualWorldId()` (including `'__create_preview__'`), updated `buildTargetKey()` (`__preview__:${meta.seed}:${meta.worldType}`, ignoring `gameMode` so mode toggles reuse prewarmed terrain) and `scheduleCandidate()` metadata refresh, and updated `consumePrewarmedChunks()` in `MenuWorldPreloader.ts` to hand off matching `(seed, worldType, dimension)` chunks cleanly to newly launched `world_<ts>` worlds (`saved === null`, `isNewWorld: true`) while rejecting `__bench__`, `__coop_guest__`, and `__v1_milestone__`; verified `GameEngine.ts` preserves `0` dynamic `import()` calls and adopts prewarmed Create-World chunks cleanly.
4. **Wave Next-7 Verification Suite (`test/wave-next-7.test.ts`):**
   - Added `test/wave-next-7.test.ts` verifying solid AO diagonal flip parity across all 6 normals, horizontal water greedy merge vertex-reduction & shoreline/RGB/section parity, `256`-height illumination & `computeLocalRelight()` vs `computeChunkLighting()` parity + fallback + `World`/`ChunkWorker` integration, and `MainMenu` `'__create_preview__'` + `MenuWorldPreloader` `(seed, worldType)` handoff + boot-shell isolation.

---

## 10. Wave Next-8 Implemented Changes (`N8-1` .. `N8-3`)

1. **`N8-1` — Multi-Axis `AdaptiveFpsGuardian`, `RTXPipeline` Quality Hooks & Battery Saver (`src/config/GraphicsSettings.ts`, `src/shaders/RTXPipeline.ts`, `index.html`, `src/ui/Options.ts`, `src/GameEngine.ts`):**
   - Upgraded `AdaptiveFpsGuardian` (`GraphicsSettings.ts`) with exported `AdaptiveQualityState`, `AdaptiveFrameTimeStats`, and `AdaptiveFrameResult` types, a zero-GC `120`-sample `Float32Array` ring buffer (`frameMsRing` + `sortedScratch`, populated even during the initial `2.5 s` startup/vista warmup window), `P95_SPIKE_THRESHOLD_MS = 26`, `setTargetFps()`, `getFrameTimeStats()` (`{ sampleCount, avgFrameMs, p95FrameMs, maxFrameMs }`), `getQualityState()`, and `recordAdaptiveFrame(dtSeconds)` (while preserving `recordFrame(dtSeconds)` convergence invariants down to `MIN_SCALE = 0.65` and `HIGH_TIER_MIN_SCALE = 0.75`).
   - Stepped shader/pass quality before and alongside render-scale drops (`tier 0 -> 1` sets `ssrStepsScale: 0.5`, `cloudStepsScale: 0.5`, `halfResAtmosphere: true` on early `p95 > 26 ms` after `2.0 s` observation or sustained `< 45 FPS`; `tier 1 -> 2` sets `ssrStepsScale: 0`, `shadowResScale: 0.5`, `cutoutShadowsAllowed: false` before/alongside `renderScale` drops; recovery `2 -> 1 -> 0` requires `>= 57 FPS` and `p95 <= 26 ms`, scaling thresholds proportionally when `targetFps` is `< 60`).
   - Added `AdaptiveRtxQualityOptions`, `setAdaptiveHalfResScale(scale)` (clamped `[0.35, 1.0]`), `setAdaptiveQuality(opts)`, and `getAdaptiveQuality()` to `RTXPipeline` (`src/shaders/RTXPipeline.ts`) to modulate `ssrActive`, `AtmosphereDepthPass.halfResScale` / `ssaoStrength`, and `UnrealBloomPass` strength/enabled dynamically without disposing or recompiling render targets/shaders.
   - Added `#battery-saver-btn` (`"Battery Saver (30 FPS): OFF"` / `"Battery Saver (30 FPS): ON"`) in `index.html` and `OptionsManager` (`src/ui/Options.ts`), wired to `currentTargetFps` (`30` / `0`), `gameCallbacks.setTargetFps()`, and `PersistedSettingsState.targetFps` (`exportSettingsJson` / `importSettingsJson` / reset round-trip, keeping desktop uncapped 60 FPS default).
   - Wired `GameEngine.ts` (`setTargetFps()`, `getAdaptiveQualityState()`, `getAdaptiveFrameTimeStats()`, `applyAdaptiveQualityState()`) to apply `dayNight.setCloudSteps`, `dayNight.setShadowResolution` (only on actual change), `world.setCutoutShadows`, `world.setAdaptiveSsrSteps?.()`, and `rtxPipeline.setAdaptiveQuality()` zero-alloc in steady state while keeping `0` dynamic `import()` calls.
2. **`N8-2` — Per-Frame Upload Pacing, Staggered Distant LOD & Mob AI/Visual Pacing (`src/world/Chunk.ts`, `src/world/World.ts`, `src/world/DistantLodManager.ts`, `src/entities/MobManager.ts`):**
   - Updated `Chunk.applySectionMeshes()` (`src/world/Chunk.ts`) to return the uploaded non-empty section count (`number`).
   - Exported `MAX_SECTION_UPLOADS_PER_FRAME = 10`, `MAX_UPLOAD_MS_PER_FRAME = 2.5`, and `UploadBudgetStats` in `src/world/World.ts`; updated `flushReadyMeshes()` to enforce both section-upload count and `performance.now()` millisecond budgets while always admitting at least one urgent priority edit or unmounted spawn chunk so edits/spawn never starve; added `getUploadPacingStats()`, `sectionUploadsLastFrame` / `uploadMsLastFrame` fields on `WorldPerfStats` (`getPerfStats()`), and `setAdaptiveSsrSteps(steps)` updating `waterUniforms.uSsrSteps` / `terrainUniforms.uSsrSteps` and `uSsrEnabled`; routed `lodTileGenerated` messages to `lodManager.enqueueReadyTileBuffers()`.
   - Exported `MAX_LOD_TILE_APPLIES_PER_FRAME = 1`, `MAX_LOD_WORKER_DISPATCHES_PER_FRAME = 2`, `MAX_LOD_TILE_UNLOADS_PER_FRAME = 4`, `LOD_SCAN_COOLDOWN_SEC = 0.25`, and `LodPacingStats` in `src/world/DistantLodManager.ts`, adding `enqueueReadyTileBuffers()`, `getPacingStats()`, and time-sliced tile scanning, unloading (`<= 4`/frame), buffered/sync mounting (`<= 1`/frame), and worker dispatches (`<= 2`/frame) in `updateAroundPlayer()`.
   - Preserved `computeMobAnimLodStride(distSq): 1 | 2 | 4` in `src/entities/MobManager.ts`, exported `DEFAULT_MAX_AI_UPDATES_PER_TICK = 12` and `MobPacingStats`, added `getPacingStats()`, staggered off-stride distant `syncVisuals()` updates by `(visualFrameCounter + mob.id) % stride === 0` with bounded dt carryover (syncing close `stride === 1`, boss, and hurt mobs every frame), and prioritized close/boss/hurt mobs within `maxAiUpdatesPerTick` during `stepSimulation()`.
3. **`N8-3` — Real-Device Smoke Mode, Profile Telemetry & CI Timeout Hardening (`src/render/RenderBackend.ts`, `src/ui/DebugScreen.ts`, `scripts/smoke-bench.mjs`, `package.json`, `.github/workflows/ci.yml`):**
   - Added `programs: this.renderer.info.programs?.length ?? 0` to `RenderBackend.getInfo()` (`src/render/RenderBackend.ts`), and added `p95FrameMs` (computed zero-GC in `recomputeFrameMetrics()` into `cachedP95FrameMs` alongside `cachedAvgFrameMs`, `cachedMaxFrameMs`, and `cachedLow1PctFps`) plus `programs` to `PerfSnapshot` / `DebugScreen.getPerfSnapshot()` and the F3 debug HUD (`src/ui/DebugScreen.ts`).
   - Added `--profile` to `parseSmokeArgs()` (`scripts/smoke-bench.mjs`, keeping `preset`, `e2e`, and `profile` non-enumerable when omitted for exact `parseSmokeArgs([])` and `parseSmokeArgs(['--preset=medium'])` backward compatibility) and `"smoke:profile": "node scripts/smoke-bench.mjs --preset=high --profile"` in `package.json`; captured live engine telemetry (`drawCalls`, `triangles`, `programs`, `geometries`, `textures`, `loadedChunks`, `activeSections`, `lodTiles`, `avgFrameMs`, `p95FrameMs`, `maxFrameMs`, `low1PctFps`, `frameBudgetMs`, `frameBudgetOk`, `adaptiveQuality`) in `evaluateSoakMetrics()` and CLI output.
   - Fixed the 6-hour CI Chromium hang by draining `chromeProc.stdout`, rejecting pending CDP calls on WebSocket `close`/`error`, destroying Chrome `stdout`/`stderr`/`stdin` streams and force-killing/unref'ing the process in `cleanupChromeProcess()` alongside `server.closeAllConnections()`, adding an `.unref()`'d exit timer, and adding `timeout-minutes: 5` on the headless smoke step in `.github/workflows/ci.yml` (preserving `< 512 KB` Brotli and `< 20 KB` boot-shell checks).
4. **Wave Next-8 Verification Suite (`test/wave-next-8.test.ts`):**
   - Added `test/wave-next-8.test.ts` covering `AdaptiveFpsGuardian` multi-axis `AdaptiveQualityState` stepping/recovery + rolling `getFrameTimeStats()` + `RTXPipeline.setAdaptiveQuality()` + `#battery-saver-btn` / `OptionsManager` `targetFps` round-trip persistence, `World.flushReadyMeshes()` section/ms budgets + priority starvation guard + `setAdaptiveSsrSteps()`, `DistantLodManager` paced tile dispatch/mount/unload, `MobManager` distant visual/AI staggering preserving `computeMobAnimLodStride`, `RenderBackend.getInfo()` / `DebugScreen.getPerfSnapshot()` (`p95FrameMs`, `programs`), and `smoke-bench.mjs` `--preset=high --profile` telemetry + `parseSmokeArgs([])` backward compatibility.

---

## 11. Planned Roadmap (Waves Next-9 .. Next-10)

Synced from `LONG_TERM_ROADMAP.md` (North Star: flagship voxel visuals on capable GPUs *and* smooth, stutter-free playability across budget laptops, phones, and restricted browsers via scalable geometry, light, and pass budgets rather than heavy external assets):

### Wave Next-9 — Flagship Lighting, Atmosphere & Worker Simulation (`Quality Leap`)
- **`N9-1` — Rich Colored Voxel Light & Cave Bounce (`src/world/VoxelLighting.ts`, `src/world/shaders/TerrainShader.ts`):** Amplify `getBlockLightRGB()` colored blocklight transmission through translucent blocks (water, stained/tinted glass, ice) and add subtle ambient sky-bleed attenuation at cave entrances.
- **`N9-2` — Half-Res Bilateral Underwater Caustics & Shoreline Foam (`src/world/shaders/WaterShader.ts`, `src/shaders/RTXPipeline.ts`):** Refine shallow-to-deep exponential absorption gradients, shoreline intersection foam (`uOpaqueDepthMap` in `RTXPipeline`), and wave normal sharpening without extra full-res fragments.
- **`N9-3` — Worker-Backed Fixed 20 Hz Simulation & Binary Protocol (`src/core/SimulationClock.ts`, `src/multiplayer/Protocol.ts`, `src/persistence/WorldStorage.ts`):** Move fluid cellular steps, redstone propagation, and pathfinding off the render thread, and compact chunk delta / `.mcweb` / co-op snapshots with binary `Uint8Array` framing while keeping backwards-compatible `v1`–`v3` `WorldStorage` migrations.

### Wave Next-10 — WebGPU Path, Identity / Showcase & Co-op E2E Testing
- **`N10-1` — Experimental WebGPU + Compute Culling Backend (`src/render/RenderBackend.ts`):** Leverage `capabilities.webgpuAvailable` detection for an opt-in Three.js WebGPU / TSL path overcoming WebGL2 limits (removing the 4-torch dynamic light cap via clustered lighting and avoiding ANGLE shader-link pauses).
- **`N10-2` — Co-op E2E Regression & Showcase Deep Links (`scripts/smoke-bench.mjs`, `src/config/ShareLink.ts`, `README.md`):** Add headless Chrome multi-tab E2E coverage exercising `?room=<code>` against Vite's `wsRoomRelay` (`scripts/wsRoomRelay.ts`), surface 1-click **Showcase Presets** (Golden-Hour Coast `cinematic`, Amethyst Cave Lighting, Co-op Sandbox) + optional live F3/Dev Inspector stats, and finalize the original **Horizon** brand identity while keeping 100% procedural synthesis.
