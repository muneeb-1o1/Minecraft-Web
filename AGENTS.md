# Agent Working Rules (`Minecraft-Web` / Horizon Edition)

This repository is maintained primarily with AI coding agents. Read [`docs/architecture/README.md`](docs/architecture/README.md) before making architectural changes.

## Verification Gate (Required Before Any Commit or PR)

Run all verification commands and confirm zero errors:

```bash
npx tsc --noEmit
npm test
npm run build
npm run smoke
```

Also verify the production Brotli total across `dist/` remains under the **512 KB** CI budget (`< 380 KB` preferred; `npm run smoke` exercises the built `dist/` bundle in headless SwiftShader Chrome when Chromium is available).

## Core Architectural Invariants (Do Not Break)

1. **Menu-first boot & single background engine chunk (PR #29):** `src/main.ts` paints `MainMenu` first and loads `src/GameEngine.ts` in one chunk without mid-game dynamic-import stutters.
2. **Multi-broker Wi-Fi/4G co-op & WebRTC voice (PR #28):** Do not break `InternetTransport.ts` MQTT multi-broker bridging, reconnect resync, or tighten `public/_headers` CSP/Permissions-Policy headers in a way that blocks MQTT brokers (`https:`, `wss:`), WebSockets, WebRTC voice (`microphone=(self)`), `blob:` workers, or `data:` inventory icon URLs.
3. **Relay & protocol authority:** `worker.js`, `scripts/wsRoomRelay.ts`, `src/multiplayer/Protocol.ts`, and `src/multiplayer/SessionManager.ts` must continue rejecting client-forged `_relay_*` packets, unauthorized host-only commands (`kick`, `host_migrate`, `world_snapshot`, `time_weather`, `mob_snapshot`, `peer_join`), and spoofed `peerId` / `attackerId` fields.
4. **Save compatibility & safety:** Never alter `SerializedWorldState` (`src/persistence/WorldStorage.ts`) without a versioned `migrateWorldState` path and unit test. Preserve rolling `__bak1`/`__bak2` backup rotation and streaming size/schema guards on `.mcweb` import.
5. **Safe DOM updates:** Never introduce interpolated `innerHTML` for runtime or user-controlled data (`DebugScreen`, `Chat`, `HUD`, `Advancements`, `TradingGUI`, `MainMenu`). Always use `textContent` and explicit DOM node creation.
6. **World height parameterization:** Use `TerrainGenerator.CHUNK_HEIGHT` (not hardcoded `127`/`128`) whenever adding or editing vertical bounds checks.
7. **Asset & IP cleanliness:** All textures (`TextureAtlas.ts`), mobs (`Mob.ts`), and audio (`SoundManager.ts`) are procedurally generated. Do not commit third-party copyrighted assets or `dist/` build artifacts.
