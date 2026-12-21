---
name: liquid-glass-web
description: This skill should be used when the user asks to "add liquid glass", "build Apple iOS 26/27 glass UI", "use liquid-glass-web", "create a GlassTabBar", "fuse glass surfaces with GlassContainer", "add a refracting glass switch, slider, or scroll edge", or mentions GlassStage, GlassSurface, GlassOrb, GlassButton, GlassScrollEdge, Snell refraction, Cauchy dispersion, or progressive Liquid Glass fallbacks on the web.
version: 2.1.0
---

# liquid-glass-web

Build physically grounded Apple iOS 26/27 Liquid Glass interfaces on the web using `liquid-glass-web` with real `h(0) = 0` Snell refraction, continuous spectral dispersion, 3D bezel-normal dual-bounce Schlick Fresnel, Beer–Lambert absorption, `GlassContainer` smooth-min (`smin`) liquid meniscus fusion, and automatic 4-tier progressive enhancement.

## Installation & Setup

Install the library. Its `motion` peer dependency (used for spring animations) is installed
automatically by npm 7+, pnpm 8+ and bun; with Yarn, also run `yarn add motion`.

```bash
npm install @pavlonekrasov/liquid-glass-web
# or: pnpm add @pavlonekrasov/liquid-glass-web
```

Import the stylesheet once in the root layout or entry module (all engine, union, focus, and accessibility styles live inside this file; never copy or hand-write engine CSS in app components):

```tsx
import "@pavlonekrasov/liquid-glass-web/styles.css";
```

In SSR frameworks (Next.js App Router, Remix, Astro), inject `CHROMIUM_REFRACT_INIT_SCRIPT` in `<head>` (import it from `/core` so Server Components pull zero client JavaScript) so Chromium stamps `[data-lg-refract]` before first paint and avoids a tier flip on hydration:

```tsx
import { CHROMIUM_REFRACT_INIT_SCRIPT } from "@pavlonekrasov/liquid-glass-web/core";

<script dangerouslySetInnerHTML={{ __html: CHROMIUM_REFRACT_INIT_SCRIPT }} />
```

## Core Composition Pattern

Wrap scrollable page content inside `<GlassStage engine="auto">` and place floating interactive controls inside `<GlassStage.Chrome>`. `<GlassStage.Chrome>` has no layout of its own, so give it a viewport layer and position the controls inside it (see "Stage Layout" below). Group sibling surfaces that should merge optically via `smin` inside `<GlassContainer>`:

```tsx
"use client";

import { useState } from "react";
import type { CSSProperties } from "react";
import {
  GlassStage,
  GlassContainer,
  GlassTabBar,
  GlassOrb,
  GlassSwitch,
  GlassSlider,
} from "@pavlonekrasov/liquid-glass-web";
import type { ResolvedGlassTier } from "@pavlonekrasov/liquid-glass-web";
import "@pavlonekrasov/liquid-glass-web/styles.css";

// Pins the chrome to the viewport. Tier 0 already draws chrome in a viewport-sized
// layer, so there the layer is absolute instead of fixed.
const overlay = (tier: ResolvedGlassTier | null): CSSProperties => ({
  position: tier === "html-in-canvas" ? "absolute" : "fixed",
  inset: 0,
  zIndex: 60,
  pointerEvents: "none",
});

// Centers the controls at the bottom, clear of the home indicator.
const dock: CSSProperties = {
  position: "absolute",
  left: "50%",
  bottom: "max(24px, env(safe-area-inset-bottom))",
  translate: "-50% 0",
  width: "max-content",
  maxWidth: "calc(100vw - 32px)",
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  gap: 12,
};

export function AppShell() {
  const [tier, setTier] = useState<ResolvedGlassTier | null>(null);

  return (
    <GlassStage engine="auto" onTierChange={setTier}>
      <YourScrollablePageContent />

      <GlassStage.Chrome>
        <div style={overlay(tier)}>
          <div style={dock}>
            <GlassContainer id="nav" mergeRadius={22}>
              <GlassTabBar
                variant="regular"
                interactive
                adaptiveContrast
                items={tabs}
                value={activeTab}
                onChange={setActiveTab}
              />
              <GlassOrb
                merged={orbFused}
                onClick={() => setOrbFused((v) => !v)}
                aria-label="Search"
              >
                <SearchIcon />
              </GlassOrb>
            </GlassContainer>

            <GlassSwitch checked={enabled} onCheckedChange={setEnabled} aria-label="Enabled" />
            <GlassSlider value={level} onValueChange={setLevel} aria-label="Level" />
          </div>
        </div>
      </GlassStage.Chrome>
    </GlassStage>
  );
}
```

## Where Glass Belongs

Follow Apple's Human Interface Guidelines ([Materials](https://developer.apple.com/design/human-interface-guidelines/materials), [Adopting Liquid Glass](https://developer.apple.com/documentation/technologyoverviews/adopting-liquid-glass)). Decide where glass goes before tuning how it looks:

- **Glass is the control layer, not the content.** It belongs to navigation and controls that float above the page: tab bars, toolbars, floating buttons (`GlassOrb`, `GlassButton`), and panels or popovers built from `GlassSurface`. Put these in `<GlassStage.Chrome>`.
- **Keep the content layer solid.** Page backgrounds, articles, feed and list items, table rows and content cards use the page's ordinary surfaces, not glass. A grid of glass cards is the most common misuse.
- **Sliders and switches show glass only while in use.** `GlassSlider` and `GlassSwitch` already follow this: the thumb rests as a plain white pill and lifts into a refracting droplet only on press or drag (and never lifts under reduced motion). Still place them in `<GlassStage.Chrome>` like every other glass component; they register their own glass with the stage, and placing them inside the scrolling content is untested.
- **Never stack glass on glass.** Don't put a glass surface on top of another glass surface. Group nearby controls in one `<GlassContainer>` so they share one fused shape, and put related actions in the same group.
- **Use it sparingly.** Reserve glass for the few most important functional elements on a screen. If every element is glass, none of it reads as the control layer, and it distracts from the content. The stage also has a hard budget, and past it the fastest tier silently drops glass (see "Glass budget per stage" below).
- **Pick the variant for what is behind it.** `"regular"` almost everywhere, and for anything carrying a lot of text. `"clear"` only over visually rich media such as photos and video. When that media is bright, add a dark layer of about 35% opacity to the media itself, under the glass, so labels stay legible; the `"clear"` preset does not dim anything on its own.
- **Be sparing with colour.** Keep controls and navigation mostly neutral so they stay legible; when a control needs colour, use a colour that has light, dark and increased-contrast versions.
- **Let content scroll under bars with an edge effect.** Where content scrolls beneath a glass bar, add `<GlassScrollEdge>` so the content fades under it instead of colliding with its labels.
- **Don't add your own backgrounds to glass chrome.** Extra fills, borders or shadows on a bar fight the material and the scroll edge effect. To change the body colour, its strength or the edge ring, use the `tintColor`, `bodyOpacity` and `edgeRingAlpha` keys of `optics` (see `references/optical-reference.md`).

## Choosing Material Variants & Semantic Props

Prefer the semantic top-level props over raw optical constants. Reach for `optics={{ ... }}` only when custom art direction explicitly requires overriding IOR, bezel geometry, or lighting angles.

| Prop | Values & Default | When to Choose |
| --- | --- | --- |
| `variant` | `"regular"` (default), `"clear"`, `"tinted"` | Use `"regular"` for floating navigation over mixed scrolling content; `"clear"` only over photos and video (dim bright media about 35% beneath it); `"tinted"` (more frost) over dense daylight typography. |
| `shapeProfile` | `"circle"` (default), `"c2squircle"`, `"squircle"` | Keep `"circle"` by default (natively fold-free `minJ ≈ 0.36`); pick `"c2squircle"` for a tighter Apple shoulder (fold-clamped at `minJ = 0.25`). |
| `refraction` | `0..1.3` (default `1.0`) | `1.0` matches physical Schott N-BK7 (`n_d = 1.5168`). Reduce toward `0.5` for calmer secondary surfaces. |
| `dispersion` | `0..1` (default `0.62`) | Controls lifted-loupe spectral prism spread (`~1.12 px` at `0.62`); resting bars stay dispersion-free (`0`) for legibility. |
| `frost` | `0..16` CSS px | `1.4` for `"regular"`, `0.8` for `"clear"`, `6.0` for `"tinted"`. Avoid heavy blur (> 12 px) that erases bezel refraction. |
| `interactive` | `boolean` (default `true`) | Enables touch-point illumination, press compression, and gelatinous pull/stretch on pointer input. |
| `motion` | `{ preset?: "snappy" \| "smooth" \| "bouncy", response?, bounce?, elasticity? }` | Tunes the SwiftUI spring feel across `<GlassStage>` or per component: `"snappy"` (default), `"smooth"` (no overshoot), or `"bouncy"` (playful liquid). Set `elasticity: 0` for rigid glass with no pull or stretch. |
| `adaptiveContrast` | `boolean` (default `true`) | Adapts foreground color and capsule scrim to maintain `≥ 4.5:1` WCAG AA contrast as dark and light content scrolls behind glass. |
| `engine` | `"auto"` (default), `"html-in-canvas"`, `"svg-backdrop"`, `"svg-content"`, `"gpu-scene"`, `"frost"` | Leave `"auto"` in production so every browser gets its fastest verified tier. Pass `"gpu-scene"` in Chromium/Electron if you want the same WebGL2 GPU scene & worker renderer everywhere. |
| `proMotion120Hz` | `boolean` (default `false`, on `<GlassStage>`) | Opt-in iOS / iPadOS ProMotion 120 Hz pacing while glass moves or scrolls (auto-sleeps at rest, ignored under reduced motion). |

### Motion Reference on Built-In Components

The shipped components (`GlassTabBar`, `GlassOrb`, `GlassButton`, `GlassSwitch`, `GlassSlider`, `GlassSurface`) already implement Apple-style Liquid Glass motion and serve as the reference behavior when building custom controls:

- **Touch illumination & press yield:** Pressing illuminates glass at the pointer on every optical tier, gently compresses the surface, and yields elastically toward small drags (`GlassSurface`, `GlassOrb`, `GlassButton`), scaled by size so wide bars stay steady.
- **Velocity stretch, momentum & interruption:** Dragging or flicking `GlassTabBar`, `GlassSwitch`, and `GlassSlider` stretches along the travel axis, projects flick velocity on release, rubber-bands softly past track edges, and carries live velocity when interrupted mid-flight.
- **Restraint & accessibility:** Keyboard navigation stays crisp with no bounce or lifted lens, and `prefers-reduced-motion` switches to calm transitions automatically: no bounce, lift or stretch, while selections still slide on a spring that doesn't overshoot. Tune motion through the `motion` prop instead of wrapping glass in competing CSS `transform` transitions.

## Grouping for `smin` Liquid Meniscus Fusion

To make sibling surfaces fuse and split like real liquid droplets:

1. Place up to 8 sibling `<GlassTabBar>`, `<GlassOrb>`, `<GlassButton>`, or `<GlassSurface>` elements inside one `<GlassContainer id="nav" mergeRadius={22}>` (supports full capsules and custom-radius `<GlassSurface radius={...}>` cards).
2. Keep the resting gap around `14 px` (cleanly detached because `polySmin(7, 7, 22) > 0`).
3. Toggle `merged` on `<GlassOrb>` (pulls `-11 px` to a `3 px` bridge, crossing the exact kiss threshold `gap = mergeRadius / 2 = 11 px`) to form a real full-DPR `polySmin` liquid meniscus across **every** optical tier: Tier 0 renders it in full-stage WebGL2, while Tier 1–2 render the unified Fresnel rim and analytical Gaussian contact shadow in WebGL2 at full DPR with a synchronous inline DOM `<mask>` (plus live zero-bake translating Snell refraction during spring motion in Tier 1).
4. Add `<GlassScrollEdge position="bottom" />` for an iOS progressive-blur scroll edge that fades automatically as content reaches the scroll boundary. Set `tintColor` to the page background when using a custom surface.
5. Stay within the glass budget below.

## Glass Budget per Stage

Tier 0 (`html-in-canvas`) draws every glass element of a `<GlassStage>` in one WebGL2 pass with fixed-size arrays. Past these limits it does not warn; the extra glass is simply not drawn there:

| Budget | Limit | What counts |
| --- | --- | --- |
| Glass surfaces | 8 (`MAX_HIC_SURFACES`) | Each `GlassTabBar`, `GlassOrb`, `GlassButton`, `GlassSurface`, `GlassSwitch` and `GlassSlider` is one. |
| Lifted lenses | 4 (`MAX_HIC_LOUPES`) | Each `GlassTabBar`, `GlassSwitch` and `GlassSlider` owns one (its moving pill or lifted thumb). A fifth such control loses its lens. |
| Fusion groups | 3 | Each `GlassContainer` takes a group. A fourth container shares group 3 with the third, so their surfaces fuse into each other. |

A tab bar, a search orb, two switches and a slider is 5 surfaces and 4 lenses: the whole budget for lenses. Split larger screens across views or stages rather than adding more glass.

## Stage Layout

`<GlassStage>` (`fullscreen` defaults to `true`) lays out differently on Tier 0 than on the other tiers, and `<GlassStage.Chrome>` positions nothing on any of them:

- **Tiers 1–3:** the stage is an ordinary block. The window scrolls, and `<GlassStage.Chrome>` sits after the page content, so unpositioned controls end up at the bottom of the page instead of floating over it.
- **Tier 0:** the stage draws into a fixed, viewport-sized canvas. Its scene is its own scroll container, and the chrome sits in a viewport-sized layer above it.

So, as in the example above:

- Inside `<GlassStage.Chrome>`, add one viewport layer: `position: fixed; inset: 0; pointer-events: none`, switched to `position: absolute` when `onTierChange` reports `"html-in-canvas"`. Glass components turn pointer events back on for themselves.
- Place each control in that layer with `position: absolute`. To center one, use `left: 50%` with `translate: -50% 0`, not `transform`: `GlassOrb` and `GlassButton` write `transform` themselves while they animate.
- Keep `<GlassStage.Chrome>` a direct child of `<GlassStage>`. The stage looks for it among its direct children only, so inside a fragment, a wrapper element or another component it is treated as page content.
- Use `fullscreen={false}` only for an in-flow demo or preview box inside a normal page.

## Progressive Enhancement Tiers (`engine="auto"`)

| Tier | Engine | Target Browsers | Optical Pipeline |
| --- | --- | --- | --- |
| **Tier 0** | `html-in-canvas` | Chrome 157+ (`<canvas content="drawable">`) | Float32 WebGL2, 11-band Cauchy `n(λ)`, `polySmin` fusion + saddle damping, 4× Fresnel, 0 ms PNG bakes |
| **Tier 1** | `svg-backdrop` | Chromium (`backdrop-filter: url()`) | 1-tap linear `feDisplacementMap` fast-path + full-DPR WebGL2 `polySmin` union surface with synchronous inline `<mask>` & zero-bake motion refraction |
| **Tier 2** | `svg-content` / `gpu-scene` | Safari, iOS, Firefox (or opt-in Electron/Chromium) | Retained WebGL2 GPU scene & inline Web Worker (with automatic main-thread fallback on iOS 16 / strict CSP) for `<GlassStage>` scenes and up to 8 fused `<GlassContainer>` shapes + real-alpha masks and lifted loupe refraction |
| **Tier 3** | `frost` | Reduced transparency / high contrast / forced colors | Opaque high-contrast accessible DOM surfaces with full keyboard & ARIA parity |

### Bending Standalone Media on Tier 2 (`data-lgw-backdrop`)

Inside `<GlassStage>`, Safari, iOS, and Firefox automatically refract the scene behind glass controls with zero extra attributes. When placing a standalone `<GlassSurface>` outside `<GlassStage>` over an `<img>`, `<video>`, or `<canvas>`, add `data-lgw-backdrop=""` to the media element:

```tsx
<img data-lgw-backdrop="" src="/cover.jpg" alt="" />
```

- Glass over ~120,000 px² stays frost-only to stay responsive on mobile devices.
- Chromium ignores the attribute (Tier 0/1 already bend the live page directly).

## Accessibility Rules (Non-Negotiable)

Always preserve real interactive HTML inside `<GlassStage.Chrome>`:

- Maintain `≥ 44×44 px` touch targets on tabs, orbs, switches, sliders, and buttons.
- Provide `aria-label` (or associate a `<label htmlFor>` via `id` / `aria-labelledby`) on icon-only `<GlassOrb>`, `<GlassSwitch>`, and `<GlassSlider>` controls. `<GlassSwitch>` also accepts `defaultChecked`, `name`, and `value` for native HTML `<form>` submission and `form.reset()`.
- Keep `adaptiveContrast` enabled over scrolling or variable backgrounds so text and icons maintain `≥ 4.5:1` WCAG AA contrast; annotate gradient-only or complex media cards with `data-lgw-bg-samples="r,g,b;r,g,b"` when canvas readback is unavailable.
- Never suppress library CSS rules for `prefers-reduced-motion: reduce`, `prefers-reduced-transparency: reduce`, `prefers-contrast: more`, and `forced-colors: active`.
- Keep keyboard navigation crisp (`snappy-no-loupe`, critically damped $\zeta = 1.0$) rather than firing playful bounce animations on arrow keys.

## Critical Anti-Patterns to Reject

- **Do not replace `liquid-glass-web` with generic `backdrop-filter: blur(20px)` + white border CSS.** Flat blur lacks Snell refraction, grazing Fresnel decay, and scroll-adaptive WCAG AA contrast.
- **Do not pass `duration` or `bounce` keys to `motion/react`'s `animate()` spring objects.** Use `GLASS_SPRINGS` or `springFromDurationBounce()` from `@pavlonekrasov/liquid-glass-web/core`, which emit only `{ type: "spring", stiffness, damping, mass: 1 }`.
- **Do not place a multi-tap `feDisplacementMap` DAG inside Chromium `backdrop-filter: url(#...)`.** Chromium Skia falls off the GPU fast-path and stalls ~450 ms/frame. Use Tier 1's 1-tap linear path or Tier 0 WebGL2.
- **Do not mutate `<feDisplacementMap scale>` per frame during springs** or animate `background-color` on `::before` when `-webkit-mask-box-image` is active.
- **Do not apply CSS `filter: saturate(...)` to a full-viewport animated backdrop canvas** behind multiple `backdrop-filter` glass controls.
- **Do not add an opaque `H₀ > 0` elevation step or uniform 1 px white `ambientRim` wireframe ring** in custom shaders.

## Pure Core Math Entrypoint

Import zero-DOM physics helpers directly from `@pavlonekrasov/liquid-glass-web/core` in Node tests, Web Workers, or Server Components:

```ts
import {
  buildClampTable,
  cauchyIor,
  GLASS_SPRINGS,
  polySmin,
  resolveGlassConfig,
  solveAdaptiveLegibility,
} from "@pavlonekrasov/liquid-glass-web/core";
```

## Additional Resources

### Reference Files

For optical equations, browser compositor pitfalls, and custom `optics` tuning keys, consult:
- **`references/optical-reference.md`**: Snell/Cauchy/Fresnel physics, Tier 0–3 compositor notes, and full `GlassOpticsOverride` specification.
