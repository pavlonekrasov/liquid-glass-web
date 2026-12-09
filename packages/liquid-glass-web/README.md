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

Use the icon library you already have. Every icon slot (tab bar, orb, button, slider, switch)
takes an icon component, and an icon that renders an `<svg>` is sized to its slot: 17px in a tab,
20px in the orb, 15, 17 or 19px in a small, medium or large button, 17px beside the slider, 12px in
the switch. It needs no size prop, and it draws in `currentColor`, so it follows the glass's
adaptive text colour.

```tsx
import { House, Search } from "lucide-react";

<GlassTabBar
  value={tab}
  onChange={setTab}
  items={[{ id: "home", label: "Home", icon: <House /> }]}
/>
<GlassOrb aria-label="Search" icon={<Search />} />
```

| Library | Import | Icon |
|---|---|---|
| Lucide | `import { House } from "lucide-react";` | `<House />` |
| Phosphor | `import { HouseIcon } from "@phosphor-icons/react";` | `<HouseIcon weight="bold" />` |
| Heroicons | `import { HomeIcon } from "@heroicons/react/24/outline";` | `<HomeIcon />` |
| Tabler | `import { IconHome } from "@tabler/icons-react";` | `<IconHome stroke={1.75} />` |
| Material Symbols (font) | Load the font in your page | `<span className="material-symbols-rounded" style={{ fontSize: 20 }}>home</span>` |
| Your own SVG | | `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><path d="M4 12l5 5L20 6" /></svg>` |
| Markup, any framework | | `{ kind: "svg", svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M4 12l5 5L20 6"/></svg>' }` |

To change the size, set `--lgw-icon-size` on the component, for example
`style={{ "--lgw-icon-size": "22px" } as CSSProperties}`. Set it to `auto` to keep the icon's own
size. A class or inline style on the icon itself also wins. Icon fonts and `<img>` icons keep their
own size. The markup form is a `GlassIconDescriptor`: plain data, sanitised before it's drawn, for
code that can't pass a React element.

## Tab indicators and scroll edges

Use `activePill="solid"` for an opaque tab indicator. Target
`.lgw-tabbar__thumb--solid` in custom CSS.

`GlassScrollEdge` takes its default tint from `--bg`. Pass `tintColor` to set the
color on an individual instance.

Try it live at [liquidglass.pavlonekrasov.com](https://liquidglass.pavlonekrasov.com) and tune every parameter in the [Material Lab](https://liquidglass.pavlonekrasov.com/lab).

See the [repository README](https://github.com/pavlonekrasov/liquid-glass-web) for full documentation and the Agent Skill.
