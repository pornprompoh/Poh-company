---
id: architect-contract-first-design
roles: architect
stacks: any
triggers: architecture, api, contract, endpoint, server, database, schema, routes
priority: 10
---
# Contract-First System Design
- Always emit a valid `apiContract` matching `API_CONTRACT.json` alongside `ARCHITECTURE.md` with exact `appType`, `serverEntry`, `requiredExports`, `staticFiles`, and `endpoints`.
- Keep one single-port Node.js server (`server.mjs`) that serves static files from `public/` and exposes REST endpoints under `/api/*` plus `GET /api/health` returning HTTP 200 `{ "ok": true }`.
- Never require uninstalled third-party npm packages in zero-dependency sandbox workspaces; design with Node.js built-in modules (`node:http`, `node:fs`, `node:path`, `node:test`) unless `node_modules` already exists.
- Keep `package.json` scripts (`start`, `build`, `test`) strictly cross-platform (Windows + Linux) and aligned with real file paths.
