# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in **Minecraft Web (Horizon Edition)** — including relay protocol spoofing, CSP bypasses, XSS vectors in UI overlays, or unsafe `.mcweb` / settings JSON parsing — please report it privately via GitHub Security Advisories on this repository rather than opening a public issue.

Please include:
- A clear description of the affected file(s) (`worker.js`, `src/multiplayer/`, `src/persistence/`, `public/_headers`, etc.).
- Minimal reproduction steps or test cases.
- Expected vs. actual security boundary behavior.

## Security Boundaries & Invariants

- All WebSocket room relays (`worker.js`, `scripts/wsRoomRelay.ts`, `src/multiplayer/SessionManager.ts`) enforce strict packet size limits (`1 MB`), reject spoofed `_relay_*` / `peerId` / `attackerId` packets, and authorize host-only commands.
- Runtime UI elements must never render user- or peer-controlled strings via interpolated `innerHTML`; DOM updates use `textContent`.
- World (`.mcweb`) and settings JSON imports validate schema, types, numeric ranges, and payload sizes (`<= 32 KB` for settings JSON).
- Production HTTP headers live in `public/_headers`.
