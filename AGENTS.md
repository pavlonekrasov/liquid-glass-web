# AGENTS.md: liquid-glass-web

Standing rules for any coding agent (Claude Code, Codex, Cursor) working in this repo.
Claude Code: keep a one-line `CLAUDE.md` containing `@AGENTS.md` so it loads this file.

## What this project is

React components that refract and light whatever is behind them, like Apple's Liquid Glass,
in four tiers (see `docs/architecture.md`): Tier 0 HTML-in-canvas WebGL (Chromium with
`requestPaint`), Tier 1 `backdrop-filter: url(#svg)` (Chromium, Display-P3-invariant pure-grey
maps), Tier 2 `svg-content` (Safari, Firefox, every iOS browser — GPU WebGL2 scene & backdrop
refraction with idle-zero scheduling + budgeted content-path loupes), and a frost-only
fallback. **Every iOS browser is WebKit.** Tier 2 is what most phones see.

## Sources of truth, in this order

1. Measurement on a real device. It beats every document below.
2. Apple HIG: Materials (`developer.apple.com/design/human-interface-guidelines/materials`)
   and *Adopting Liquid Glass*. Read them again before changing material behaviour.
3. WebKit: `bugs.webkit.org`, `webkit.org/blog` release notes, Safari release notes. For
   any CSS/SVG feature, check caniuse's **Safari and Safari on iOS** rows, including
   "partial" footnotes, before relying on it.
4. Prior art (both MIT; credit any code you adapt in a comment with the source path):
   - `0kzh/glisse`: WebKit quirks documented in `src/internal/lens.ts`, `drawn.ts`, `optics.ts`.
   - `Glass-HQ/liquid-glass`: worker + WebGL2 renderer, 120 Hz on iOS, readability adaptation
     (`packages/liquid-glass/README.md`, "Browser support" and "Readability").
5. This repo's `docs/architecture.md` and `skills/liquid-glass-web/references/optical-reference.md`.

If two sources disagree, say so in the PR and follow the higher one.

## WebKit & Chromium rules (each one cost a real bug)

| # | Rule | Why |
|---|---|---|
| W1 | Never rely on CSS `mask-mode: luminance`. Every mask image carries real alpha (wrap grey fields in an SVG `<mask>` or direct RGBA PNG). Guarded by `tests/webkit-mask-contract.test.mjs`. | caniuse marks Safari "partial" through 26.x; luminance is ignored before 15.4 and breaks `mask-size` until WebKit 279312@main (bug 264800). On iOS 16-17 this painted rim and tint as opaque slabs and doubled tab labels under the loupe. |
| W2 | Set masks with both `-webkit-mask-*` and `mask-*`. For composite, older WebKit wants `xor` where the standard says `exclude`. | Older WebKit only knows the prefixed names (glisse `lens.ts`, `mask()`). |
| W3 | Treat SVG filters on HTML in WebKit as **bounding-box units**. Any `userSpaceOnUse` filter on the Tier 2 path needs a real-device check. | glisse: WebKit scales displacement by the box's width across and height down. |
| W4 | WebKit shows a filter's old output until the filter's **id** changes. Mutating an attribute live (e.g. `scale`) may not repaint. | glisse `lens.ts` header. Matters for `setLiveScale`. |
| W5 | WebKit runs `feDisplacementMap` on the CPU (~20 ms/pass for a 420×235 lens at 2×; ~105 ms on 5-band SVG mirror). Primary Tier 2 backdrop refraction runs in a shared WebGL2 context (`lensWebgl.ts`, ~0.77 ms/frame), and any WebKit SVG content/fallback path is budgeted to 1 tap (2 axis passes). | A moving lens at 5–10 CPU SVG passes can't hold 60 fps on iPhone. |
| W6 | WebKit paints no filter output outside the element. Leave room for the whole lens, and don't clip filtered content round corners. | glisse `lens.ts`. Shows up as cut-off labels near the loupe. |
| W7 | Chrome converts a **coloured** displacement map to the display's gamut on wide-gamut screens (Display-P3 / Rec.2020), shrinking pull by ~13% and adding 1–2 px sideways skew. Tier 1 encodes pure-greyscale X and Y maps (`R === G === B`, `A = 255`) with inverse-prewarped corners (`buildGreyDisplacementTiles` / `splitDisplacementTileGrey`) and fused `feColorMatrix` passes, achieving **0.00 px** Display-P3 delta at 60 fps. | Greys sit on the D65 achromatic axis and pass through Display-P3 and Rec.2020 gamut conversion unchanged. Verified with `--force-color-profile=display-p3-d65`. |
| W8 | WebGL in WebKit: draw once at init to warm each shader (first draw stalls ~50 ms), disable `gl.DITHER` for deterministic output, and `await img.decode()` before uploading an image (an undecoded image uploads black). | glisse `optics.ts`. Applies to Tier 0 (`HicStage`) and Tier 2 (`lensWebgl.ts`). |
| W9 | iOS Safari caps `requestAnimationFrame` at 60 Hz on 120 Hz screens. | Glass-HQ README, "Browser support". Know it before blaming a spring for judder. |
| W10 | Never move a child of a bounding-box-filtered element with `transform` (or `will-change: transform`) when it overflows that element. Use `left`/`top`. Guarded by `tests/webkit-mask-contract.test.mjs`. | WebKit sizes the filter's box by transformed descendants that overflow it, **even when `overflow: hidden` clips them**; Chromium doesn't. Switching loupe ghosts to `left`/`top` cut WebKit map Δ vs Chromium from 105–125 down to ≤ 6. |
| W11 | The bounding box is the **filtered element's** box. If the filter sits on an inset child (the content clip inside the 1 px border), bake the bounding-box fractions for `size - 2 * borderWidth`, not the outer glass size. | Fractions computed against the outer box land 1 px off per side, which shows on small lenses (slider/switch loupes). |
| W12 | Don't use an SVG `<mask>` inside a CSS `mask-image` for anything with a visible edge off Chromium. Bake masks to a direct Retina RGBA PNG at device resolution (`rasterizeAlphaSheetTile` in `overlay.ts`). | WebKit renders an SVG `<mask>` inside CSS `mask-image` at 1× and upscales it, stair-stepping every rim on 2×/3× displays (rim flatness 0.50 → ≤ 0.04). |

## HIG rules

- Glass belongs to the **functional layer**: tab bars, toolbars, controls, sidebars. Never content.
- **Clear** only over visually rich backgrounds, with a dimming layer, and with bold, bright foreground content. **Regular** everywhere else.
- No glass on glass in a steady state.
- Respect Reduce Transparency (`prefers-reduced-transparency`), Increase Contrast (`prefers-contrast: more`) and Reduce Motion (`prefers-reduced-motion`). Reduce or replace motion, don't just delete it: status motion keeps a calmer substitute.
- A fallback tier must look **intentional**: frost, rim and legible labels. A broken refraction is worse than none.

## How to work

1. **Diagnose before you change anything.** Reproduce, name the exact line and the violated assumption, state one falsifiable hypothesis, and write the smallest test that would refute it. No fix without a failing test or a measured repro.
2. **Say precisely what you mean.** No "smoother", "cleaner", "better". Name the property: easing, duration, passes per frame, ms per frame, Δ pixels, contrast ratio.
3. **Smallest diff that fixes the root cause.** No drive-by refactors. Chromium Tier 0/1 output must stay verified across both sRGB and Display-P3.
4. **"Impossible" is a hypothesis.** Before you call something impossible in a browser, you need a minimal repro, a measured number, and a spec line or WebKit bug that explains it. Then look for a third option (a different tier, a precomputed asset, a drawn path, or WebGL2).

## Verification gate (all of these, every PR)

```sh
pnpm build:pkg && pnpm test && pnpm --filter @pavlonekrasov/liquid-glass-web typecheck && pnpm exec eslint packages apps scripts --max-warnings 0 && pnpm publint
node scripts/verify-safari-path.mjs --out /tmp/a.png            # needs the site running
node scripts/verify-safari-path.mjs --out /tmp/b.png --old-webkit
node scripts/verify-safari-path.mjs --diff /tmp/a.png /tmp/b.png  # must print maxDelta 0
pnpm verify:firefox
pnpm verify:cross-browser                                         # Chrome (sRGB + P3) + WebKit + Firefox
pnpm verify:visuals                                               # Chrome Tier 0/1 gates
```

- Build the package **before** `pnpm test`: some tests read `dist/`.
- `verify-safari-path` defaults to `http://127.0.0.1:3000`; pass `--base` for another port.
  `verify-visuals`, `verify-firefox`, and `verify-cross-browser` take `BASE_URL`.
- `verify-cross-browser` runs Chrome (sRGB + `--force-color-profile=display-p3-d65`), Firefox,
  and real Playwright WebKit (catching W1–W12: P3 pull/skew parity, GPU scene/backdrop/union
  refraction, WebKit loupe map profiles vs Chromium, rim flatness anti-aliasing, idle-zero
  redraws, and moving-backdrop frame times).

The simulation is necessary but not sufficient. Before merging anything that touches Tier 2,
masks, filters or motion, check the **device matrix** and paste the results into the PR:

| Device | Engine | Check |
|---|---|---|
| iPhone 8 Plus, iOS 16 | old WebKit | Paper + Navy + lab `?engine=auto&backdrop=grid&parked=1`: curved grid refraction, no slabs, no doubled labels, aligned loupe text |
| Current iPhone, iOS 26 | current WebKit | same, plus a 60 fps drag in the Timelines (Web Inspector) |
| Mac Safari | WebKit | same |
| Mac Chrome on the built-in P3 display | Chromium | rim bends straight in, 0.0 px sideways skew (W7) |
| Firefox | Gecko | `pnpm verify:firefox` + `pnpm verify:cross-browser` |

Report results as **Before / After / Why**, one row per change, with numbers.
