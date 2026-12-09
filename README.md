# liquid-glass-web

> Apple's **Liquid Glass** for the web: React components that refract and light whatever is behind them, like real glass.

**Live demo:** [liquidglass.pavlonekrasov.com](https://liquidglass.pavlonekrasov.com) · **Material Lab:** [liquidglass.pavlonekrasov.com/lab](https://liquidglass.pavlonekrasov.com/lab)

Most "glass" on the web is a blurred box. `liquid-glass-web` bends the content behind it the way real glass does, with subtle rainbow prism edges on lifted controls and soft highlights that catch the light, so it looks and feels like the glass in iOS 26. Up to 8 shapes can melt into one piece of glass when they get close, controls spring and stretch like native ones, and text on top stays readable while the page scrolls. It works in every major browser (including Safari, every iOS browser, and Firefox) and picks the best rendering each one supports.

---

## What's included

1. **npm package (`packages/liquid-glass-web`):** React components (`@pavlonekrasov/liquid-glass-web`), their styles (`@pavlonekrasov/liquid-glass-web/styles.css`), and the underlying math on its own, with no React or DOM (`@pavlonekrasov/liquid-glass-web/core`).
2. **Demo site & Material Lab ([live](https://liquidglass.pavlonekrasov.com)):** See the components in a real scrolling page ([`/`](https://liquidglass.pavlonekrasov.com)), then tune every setting with sliders in the [Material Lab](https://liquidglass.pavlonekrasov.com/lab) and copy the TSX, JSX, or agent prompt.
3. **Agent Skill (`skills/liquid-glass-web/SKILL.md`):** Teaches coding agents (Claude Code, Cursor, Codex, Antigravity) how to use the library correctly.

---

## Quick Start

```bash
npm install @pavlonekrasov/liquid-glass-web
# or
pnpm add @pavlonekrasov/liquid-glass-web
```

Spring animations use [Motion](https://motion.dev), a peer dependency. npm 7+, pnpm 8+ and bun
install it for you; with Yarn, run `yarn add motion` as well.

To teach your coding agent the API, add the Agent Skill:

```bash
npx skills add pavlonekrasov/liquid-glass-web
```

The skill is updated with every release. To pull the latest, or to see whether yours is behind:

```bash
npx skills update liquid-glass-web
npx skills check
```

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
import { Search } from "lucide-react"; // or any icon library

// Keeps the controls on screen while the page scrolls (see below).
const overlay = (tier: ResolvedGlassTier | null): CSSProperties => ({
  position: tier === "html-in-canvas" ? "absolute" : "fixed",
  inset: 0,
  zIndex: 60,
  pointerEvents: "none",
});

const dock: CSSProperties = {
  position: "absolute",
  left: "50%",
  bottom: 24,
  translate: "-50% 0",
  width: "max-content",
  maxWidth: "calc(100vw - 32px)",
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  gap: 12,
};

export function NavigationShell() {
  const [tier, setTier] = useState<ResolvedGlassTier | null>(null);

  return (
    <GlassStage engine="auto" onTierChange={setTier}>
      <YourScrollablePageContent />

      <GlassStage.Chrome>
        <div style={overlay(tier)}>
          <div style={dock}>
            <GlassContainer id="nav" mergeRadius={22}>
              <GlassTabBar
                variant="regular"       // "regular" | "clear" | "tinted"
                interactive             // lifts, squishes, and stretches on touch or drag
                adaptiveContrast        // keeps labels readable over any background
                items={tabs}
                value={activeTab}
                onChange={setActiveTab}
              />
              <GlassOrb
                merged={orbFused}
                onClick={() => setOrbFused((v) => !v)}
                aria-label="Search"
                icon={<Search />}
              />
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

`GlassStage.Chrome` doesn't position anything by itself: without the `overlay` layer, the controls would sit at the bottom of the page instead of floating over it. The layer is `fixed` to the screen, except in Chrome's newest engine (`"html-in-canvas"`), which already draws the controls in a screen-sized layer. Keep `GlassStage.Chrome` a direct child of `GlassStage`, not wrapped in a fragment or another component, or it's treated as page content.

Icons come from the library you already use (Lucide, Phosphor, Heroicons, Tabler, your own SVG). Each icon slot sizes the icon for you, so it needs no size prop. See [Icons](packages/liquid-glass-web/README.md#icons).

Up to 8 sibling shapes inside a `GlassContainer` merge into one continuous piece of glass when they come within `mergeRadius` of each other.

With server rendering (Next.js App Router, Remix), add this script to `<head>` so Chromium gets the full effect from the first frame:

```tsx
import { CHROMIUM_REFRACT_INIT_SCRIPT } from "@pavlonekrasov/liquid-glass-web/core";

<script dangerouslySetInnerHTML={{ __html: CHROMIUM_REFRACT_INIT_SCRIPT }} />
```

---

## Components

| Component | What it does |
| --- | --- |
| `GlassStage` | Wraps your scrolling page and floating `GlassStage.Chrome` controls so every browser bends what sits behind them. |
| `GlassContainer` | Groups up to 8 sibling glass shapes so nearby controls fuse into one liquid shape as they move. |
| `GlassSurface` | General-purpose glass panel or bar for custom toolbars, popovers, and floating cards. |
| `GlassTabBar` | Floating navigation bar with a draggable, lifting lens pill and scroll-adaptive text contrast. |
| `GlassOrb` | Circular floating action button that can dock onto or pull away from a sibling bar. |
| `GlassButton` | Pill-shaped glass action button with press compression and elastic drag feel. |
| `GlassSwitch` | iOS-style toggle whose thumb lifts into a refracting droplet while pressed or dragged. |
| `GlassSlider` | Range slider whose thumb lifts into a refracting lens as you scrub. |
| `GlassScrollEdge` | Soft top or bottom edge fade where page content scrolls under floating bars. |

---

## Variants & Customization

| Variant | Look | Best for |
| --- | --- | --- |
| `regular` *(default)* | Lightly frosted, balances see-through and readable | Most UI: nav bars, toolbars, scrolling pages |
| `clear` | Barely frosted, the most see-through | Photos, video, dark scenes |
| `tinted` | Heavily frosted, closer to solid | Text-heavy or very bright pages |

Fine-tune the look with top-level props (`shapeProfile` (`"circle"` | `"c2squircle"` | `"squircle"`), `refraction`, `dispersion`, `frost`, `interactive`, `adaptiveContrast`, or `optics={{ ... }}`) and tune the spring feel with `motion={{ preset: "snappy" | "smooth" | "bouncy", response, bounce, elasticity }}`.

On ProMotion iPhones and iPads, you can also opt into 120 Hz pacing while glass moves or scrolls with `<GlassStage proMotion120Hz>` (off by default, sleeps when idle, and stays off under Reduce Motion).

---

## Browser Support

`engine="auto"` picks the best option for each browser:

| Engine | Browser | What you get |
| --- | --- | --- |
| `html-in-canvas` | Chrome 157+ | The full effect rendered in WebGL, including smooth frost, prism edges, and multi-shape fusion |
| `svg-backdrop` | Other Chromium browsers (Chrome, Edge, Arc…) | Full refraction of the live page with consistent color on Display-P3 screens and prism dispersion on lifted lenses |
| `svg-content` | Safari, every iOS browser, and Firefox | Shared GPU refraction of the page scene behind the glass (running off the main thread in a worker when supported), including grids, gradients, SVGs, photos, video, prism lenses, and up to 8 fused controls |
| `gpu-scene` | Any browser (opt-in) | Uses the same shared GPU scene and background worker renderer everywhere, including Chromium and Electron |
| `frost` | Reduced transparency, high contrast or forced colors | Solid, high-contrast surfaces |

### Bending backgrounds in Safari, iOS, and Firefox

Inside `<GlassStage>`, glass surfaces and fused `<GlassContainer>` controls automatically refract the scene behind them in Safari, every iOS browser, and Firefox, including CSS backgrounds, grids, gradients, inline SVGs, images, video, canvases, and text, with zero extra configuration. Stationary controls do zero redraws when nothing is moving, and browsers that support off-main-thread rendering keep the work in a background worker (falling back seamlessly on older iOS or strict CSP).

If you place a standalone `<GlassSurface>` outside `<GlassStage>` over a photo, video, or canvas, add `data-lgw-backdrop` to that media element so Safari and Firefox bend it too:

```tsx
<div className="hero">
  <img data-lgw-backdrop="" src="/cover.jpg" alt="" />
  {/* standalone glass over the image */}
</div>
```

- Glass larger than about 120,000 px² (roughly 350 × 350 px) stays frost-only to keep scrolling smooth on phones.
- Chrome and Edge ignore `data-lgw-backdrop` when using `engine="auto"` since they already bend the live page directly.

---

## Accessibility

- **Real controls:** proper HTML and ARIA roles with full keyboard support for the tab bar, switch and slider, and touch targets of at least 44×44 px.
- **Readable text:** labels keep WCAG AA contrast (4.5:1) as content scrolls behind the glass, without flickering.
- **Respects user settings:** reduced motion (controls glide smoothly without lifting, bouncing, or stretching), reduced transparency, increased contrast and forced colors.

---

## Development

```bash
pnpm install
pnpm test            # Unit tests
pnpm typecheck       # TypeScript checks
pnpm lint            # ESLint
pnpm build           # Build the package and the demo site
pnpm publint         # Check the package's exports
pnpm dev             # Run the demo site (/) and Material Lab (/lab)
```

Visual and cross-browser checks in real browsers at several screen densities (run with the demo site running):

```bash
# Chrome (Tier 0 & Tier 1 visual gates)
pnpm verify:visuals

# Firefox
pnpm verify:firefox

# Safari / old-WebKit mask parity
pnpm verify:safari

# Full matrix: Chrome (sRGB + Display-P3), WebKit, and Firefox
pnpm verify:cross-browser
```

Curious how it works under the hood? See [docs/architecture.md](docs/architecture.md).

### Releasing

The Agent Skill in `skills/liquid-glass-web` installs from this repo's main branch, so each release updates it too:

1. Bump `version` in `packages/liquid-glass-web/package.json`.
2. Run `pnpm skill:version` to give the skill the same version.
3. Update the skill for anything the release adds, renames or removes, then run `pnpm test`. A contract test fails if the
   skill names a component, variant, engine or optics key the library no longer has, misses a new optics key, quotes a
   stale glass budget, or carries a different version.
4. Commit, push and publish. People who installed the skill get it with `npx skills update`.

---

## Credits

- **[DialKit](https://dialkit.dev)** by **[Josh Puckett](https://github.com/joshpuckett/dialkit)**: the slider panel behind the [Material Lab](https://liquidglass.pavlonekrasov.com/lab).
- **Apple's Liquid Glass (WWDC 2025)**: the design language, including merging shapes, the touch glow and spring motion.

## License

MIT
