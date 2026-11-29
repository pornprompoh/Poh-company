---
id: qa-deterministic-verification
roles: qa_engineer
stacks: any
triggers: qa, test, build, server, health, endpoint, contract, probe, port
priority: 10
---
# Deterministic QA Verification Discipline
- Inspect `package.json` scripts before execution and verify that script target files exist inside the sandbox.
- Probe both `GET /` and `GET /api/health`, plus every non-parameterized `GET` endpoint declared in `API_CONTRACT.json` for exact HTTP status and JSON `responseKeys`.
- Always stop the managed Dev Server and release the local port in `finally` regardless of pass, fail, or timeout.
- When reporting failures in `QA_REPORT.md`, include exact command exit codes, root-cause diagnostics, and concise file paths so developers can patch surgically.
