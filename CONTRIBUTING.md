# Contributing to Minecraft Web (Horizon Edition)

Thank you for contributing! Before starting a branch, please review [AGENTS.md](AGENTS.md) and [docs/architecture/README.md](docs/architecture/README.md) so core architectural invariants stay intact.

## Development Workflow

```bash
npm install
npm run dev
```

To test LAN / Internet WebSocket room co-op locally:

```bash
npm run relay
```

## Required Verification Gate

Every PR must pass all checks with zero errors before merging into `main`:

```bash
npx tsc --noEmit
npm test
npm run build
npm run smoke   # Headless WebGL SwiftShader smoke test (requires Chrome/Chromium)
```

Also verify:
- Total Brotli size across `dist/` stays strictly under the **512 KB** CI budget (`< 430 KB` preferred).
- `src/GameEngine.ts` remains in a single lazy background bundle behind the menu-first boot (`src/main.ts`).
- `dist/` build output is never committed.
- New UI strings from peers, chat, worlds, or keybinds use `textContent` / safe DOM nodes (never interpolated `innerHTML`).
