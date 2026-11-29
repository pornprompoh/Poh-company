---
id: frontend-react-vite-hygiene
roles: frontend_dev
stacks: react, vite, typescript
triggers: react, vite, tsx, jsx, component, hook, state, tailwind, build
priority: 9
---
# React & Vite Project Hygiene
- Verify every named/default import against the Compact Repo Map before referencing components, hooks, or utilities across modules.
- Avoid TypeScript `any`; type component props, API payloads, and event handlers explicitly so `tsc --noEmit` and `vite build` pass cleanly.
- Keep `index.html` script entry paths and `package.json` `build`/`preview` scripts aligned with `vite.config.*`.
- Avoid unguarded browser-only globals during initial render and handle async fetch loading/error states cleanly inside `useEffect` with cleanup/abort.
