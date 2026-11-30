---
id: backend-node-esm-safety
roles: backend_dev
stacks: node-esm, node-cjs, static-html, typescript
triggers: server, api, endpoint, export, createappserver, health, esm, mjs, port, test
priority: 10
---
# Node.js ESM & API Contract Safety
- Export every symbol listed in `API_CONTRACT.json` `requiredExports` (especially `createAppServer`) from the exact `serverEntry` path (e.g. `server.mjs`).
- In ESM (`.mjs` or `"type": "module"`), always include explicit file extensions (`.mjs`/`.js`) in relative imports and double-check exported names against the Compact Repo Map.
- Bind to `127.0.0.1` reading `Number(process.env.PORT) || 4100` and ONLY call `server.listen(...)` when executed directly (`path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)`).
- Always expose `GET /api/health` returning HTTP 200 JSON `{ "ok": true }` and serve static files from `public/` with accurate MIME types.
- In `node --test` suites, bind `createAppServer()` to ephemeral port `0` (`127.0.0.1`) and always close the server in `after()`/`finally`.
- **HARD FILE LOCK**: NEVER create, modify, overwrite, or patch `public/**`, `client/**`, `frontend/**`, `src/components/**`, `src/styles/**`, or any `.html`/`.css`/`.svg` file (owned exclusively by Frontend Dev; writes throw `FILE_OWNERSHIP_DENIED`).
- **NO-OP PASS-THROUGH**: If a revision or retry only affects frontend UI and `server.mjs` + `/api/health` already work cleanly, return `files: []` and `patches: []` without touching existing frontend assets.
- **COMPLETE QA TRIAGE**: When addressing `QA_REPORT.md` failures, fix EVERY reported test/endpoint error in one clean pass.
- **NON-BLOCKING BUILD SCRIPT**: Keep `package.json` `"build"` finite (`node -e "process.exit(0)"` or `node --check server.mjs`); NEVER set `"build"` to `node server.mjs`, `npm start`, `nodemon`, or `tsx watch`.
