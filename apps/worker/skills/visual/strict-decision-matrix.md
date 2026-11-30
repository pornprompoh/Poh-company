---
id: visual-strict-decision-matrix
roles: visual_reviewer
stacks: any
triggers: visual, review, screenshot, layout, padding, margin, spacing, audit, decision, aesthetic
priority: 15
---
# Strict Visual Decision Matrix (Blocking vs Advisory)
- **ALWAYS BLOCK (`passed: false` -> `retry`) ONLY FOR**:
  - `blank` or unstyled/raw HTML rendering (missing/broken CSS)
  - `missing component` or missing core feature required by `SPEC.md`
  - `overlapping` text/buttons, `clipped` labels, or horizontal `overflow` on desktop (`1440px`) or mobile (`390px`)
  - `unreadable` text contrast, broken icons/images, or wrong heading/body font sizes verified by Deterministic Audit
  - Runtime browser errors (`pageerror`, `console.error`, failed local assets)
- **ALWAYS PASS (`passed: true` + advisory notes) FOR AESTHETIC POLISH ONLY**:
  - Subtle `padding`, `margin`, `spacing`, minor alignment tweaks, or `aesthetic` polish preferences when Deterministic Playwright Audit already passed and zero blocking functional/layout defects exist.
  - NEVER trigger a retry loop solely for subjective aesthetic nitpicks.
