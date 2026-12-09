# @pavlonekrasov/liquid-glass-web

Apple's **Liquid Glass** for the web: React components that refract and light whatever is behind them, like real glass.

## Install

```bash
npm install @pavlonekrasov/liquid-glass-web
```

Spring animations use [Motion](https://motion.dev), a peer dependency. npm 7+, pnpm 8+ and bun
install it for you; with Yarn, run `yarn add motion` as well.

## Usage

```tsx
import {
  GlassStage,
  GlassContainer,
  GlassSurface,
  GlassTabBar,
  GlassOrb,
  GlassSwitch,
  GlassSlider,
  GlassButton,
  GlassScrollEdge,
} from "@pavlonekrasov/liquid-glass-web";
import "@pavlonekrasov/liquid-glass-web/styles.css";
```

The underlying math, with no React or DOM, is available at `@pavlonekrasov/liquid-glass-web/core`.

## Icons

Every icon slot (tab bar, orb, button, slider, switch) takes a React node or an icon descriptor.
The optional icon pack ships 23 descriptors. Your bundler keeps only the ones you import, and
the main entry never pulls them in.

```tsx
import { lgwHome, lgwHomeFilled, lgwSearch } from "@pavlonekrasov/liquid-glass-web/icons";

<GlassTabBar
  value={tab}
  onChange={setTab}
  items={[{ id: "home", label: "Home", icon: lgwHome, activeIcon: lgwHomeFilled }]}
/>
<GlassOrb aria-label="Search" icon={lgwSearch} />
```

An icon component from any React set (Lucide, Phosphor) goes in as is: `icon={<Search />}`.
Your own SVG works the same way: `{ kind: "svg", svg: "<svg …>…</svg>" }`. Set the size with
`--lgw-icon-size` and the stroke of the pack icons with `--lgw-icon-stroke` (default 1.9).

## Tab indicators and scroll edges

Use `activePill="solid"` for an opaque tab indicator. Target
`.lgw-tabbar__thumb--solid` in custom CSS.

`GlassScrollEdge` takes its default tint from `--bg`. Pass `tintColor` to set the
color on an individual instance.

Try it live at [liquidglass.pavlonekrasov.com](https://liquidglass.pavlonekrasov.com) and tune every parameter in the [Material Lab](https://liquidglass.pavlonekrasov.com/lab).

See the [repository README](https://github.com/pavlonekrasov/liquid-glass-web) for full documentation and the Agent Skill.
