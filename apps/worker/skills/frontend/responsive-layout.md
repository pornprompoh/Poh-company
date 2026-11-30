---
id: frontend-responsive-layout
roles: frontend_dev
stacks: any
triggers: responsive, mobile, 390px, 1440px, font, overflow, layout, centered, css, html, ui
priority: 10
---
# Responsive Layout & Design Token Precision
- Match `DESIGN_TOKENS.json` typography strictly: set desktop `h1` size for `1440px` and add an explicit `@media (max-width: 768px)` rule for mobile `390px` `h1` font-size (within ±2px tolerance).
- Prevent horizontal overflow on `390px`: apply `box-sizing: border-box`, `max-width: 100%`, responsive flex/grid wrapping, and avoid fixed widths exceeding `360px`.
- When `layout.centered` is `true`, center the primary wrapper/heading horizontally with `margin-inline: auto`, `text-align: center`, or flex `justify-content: center`.
- Keep sibling buttons, links, and headings cleanly separated with explicit `gap` so no interactive elements overlap or clip off-screen.
- Prefer surgical `"patches"` (`patch_file`) with 2-3 surrounding context lines when editing existing files during retries or revisions.
- **THREE-FILE SYNCHRONIZATION**: Whenever editing HTML element IDs in `public/index.html`, update `public/styles.css` selectors and `public/app.js` `getElementById`/`querySelector` lookups together, and keep linked `.css` files intact (>= 40 chars).
- **DEFENSIVE JAVASCRIPT**: Assign `const el = document.getElementById(...)` cleanly before mutating `.onsubmit`, `.innerHTML`, `.onclick`, or calling `.addEventListener(...)`, guarding with `if (el)` or optional chaining (`?.`).
- **INCREMENTAL EDITS ONLY**: During retries/revisions, apply focused surgical edits and NEVER modify backend files (`server.*`, `src/server/**`, `backend/**`, `routes/**`, `api/**`, `*.test.*`) — Frontend Dev writes to backend files throw `FILE_OWNERSHIP_DENIED`.
- **CSS CASCADE ORDER**: Always place `@media (max-width: 768px)` mobile overrides at the bottom of `public/styles.css` so later desktop rules never shadow mobile rules.
