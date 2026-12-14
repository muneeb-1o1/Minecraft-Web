## Summary
-

## Verification
- [ ] `npx tsc --noEmit` (0 errors)
- [ ] `npm test` (all tests pass)
- [ ] `npm run build` (`dist/` Brotli total < 512 KB, single `GameEngine` chunk, `dist/sw.js` stamped)
- [ ] `npm run smoke` (headless WebGL boot & render verified)

## Invariants Checklist
- [ ] Menu-first boot (`src/main.ts`) and single background `GameEngine` chunk preserved
- [ ] No interpolated `innerHTML` for runtime or user/peer-controlled strings
- [ ] `public/_headers` keeps MQTT (`https:`, `wss:`), WebRTC (`microphone=(self)`), `data:`, and `blob:` workers working
- [ ] No `dist/` artifacts or third-party copyrighted assets committed
