---
id: ui-design-tokens-precision
roles: ui_designer
stacks: any
triggers: design, tokens, typography, font, color, contrast, centered, 1440px, 390px, mobile
priority: 10
---
# Design Tokens & Responsive Precision
- Always emit a machine-readable `designTokens` object matching `DESIGN_TOKENS.json` alongside `DESIGN.md` with explicit `typography.headingDesktopPx`, `typography.headingMobilePx`, `typography.bodyPx`, `theme` hex colors, and `layout.centered`.
- Define clear responsive rules for BOTH Desktop (`1440px`) and Mobile (`390px`) with `allowHorizontalOverflow: false`.
- Guarantee accessible foreground-to-background color contrast on `body`, headings, and primary buttons; never match text color to its container background.
- Specify clear empty, loading, and error UI states and >= 44px touch targets on mobile.
