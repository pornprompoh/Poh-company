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
