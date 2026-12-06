# liquid-glass-web Guardrails

## Local Preview & Verification
- After rebuilding `packages/liquid-glass-web` or `apps/web`, check for and restart any already-running local `next start` / `next dev` server (for example on port `3010`) before asking the user to inspect the preview, so they never test a stale build.

## Public vs. Private Repository Files
- Respect `.gitignore`. Never force-add or commit private showcase files (`apps/web/src/app/page.tsx`, `ShowcaseExperience.*`, `CodeEditor.*`, `paper-scan.jpg`, `.vercel`), internal notes (`docs/verification.md`), or local `.claude/` files.

## Package, Skill & Docs Sync
- When updating public props, defaults, or the package version, keep `packages/liquid-glass-web/package.json` and `skills/liquid-glass-web/SKILL.md` in sync.
- Keep `skills/liquid-glass-web/SKILL.md` and public docs focused on what consumers import and customize, not internal engine CSS.

## Fragile Glass UI Invariants
- Keep `.lgw-loupe`, `.lgw-switch__loupe`, and `.lgw-slider__loupe` excluded from `.lgw-chrome` `pointer-events: auto` so dragging/scrubbing over active indicators keeps working.
- In `GlassContainer` SVG tiers, keep the same layer order as `GlassSurface` (outline, body tint, readability scrim, rim highlight on top), update `<svg><mask>` inline in the DOM rather than per-frame `data:image/svg+xml` URLs, and render outer shadows directly rather than punching holes with `destination-out`.
