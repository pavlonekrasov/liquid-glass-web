# How `liquid-glass-web` is built

A short tour of the code, for anyone who wants to contribute or is curious how the glass works.

## Folder layout

```text
liquid-glass-web/
├── packages/liquid-glass-web/
│   ├── src/
│   │   ├── core/          # The math: light, color, shapes, readability and springs (no React, no DOM)
│   │   ├── engines/       # The different ways of drawing the glass, and picking one per browser
│   │   ├── primitives/    # The building blocks: GlassStage, GlassContainer, GlassSurface
│   │   ├── components/    # Ready-made controls: GlassTabBar, GlassOrb, GlassSwitch, GlassSlider, GlassButton, GlassScrollEdge
│   │   └── styles/        # The stylesheet, shipped as styles.css
│   └── tests/             # Unit tests that run in Node
├── apps/web/              # The demo site (/) and Material Lab (/lab)
├── skills/liquid-glass-web/
│   ├── SKILL.md           # The Agent Skill for coding agents
│   └── references/        # Extra detail the skill can look up
├── scripts/
│   ├── verify-visuals.mjs # Screenshot checks in Chrome at several screen densities
│   └── verify-firefox.mjs # The same kind of checks in Firefox
└── docs/
    └── architecture.md    # This file
```

## The math (`core/`)

Everything that decides how the glass looks and moves lives here, as plain functions with no React or DOM. That keeps it easy to test in Node and safe to run during server rendering. It's published on its own at `@pavlonekrasov/liquid-glass-web/core`.

- **`optics.ts`**: how much the glass bends what's behind it, the rainbow edges, the highlights along the rim, and how the glass gets slightly darker where it's thicker. It also keeps the bending from folding the image over on itself, and adjusts for screen density.
- **`overlay.ts`**: draws the rim highlights and shading in nine pieces (corners, edges, middle) that fit together without hairline gaps, even on 1.25× or 1.5× screens.
- **`legibility.ts`**: keeps text on the glass readable. It checks how bright the content behind the glass is, picks light or dark text, and adds just enough backing to reach WCAG AA contrast (4.5:1). It waits briefly before switching so the text doesn't flicker while you scroll.
- **`motion.ts`**: turns Apple's spring settings (duration and bounce) into springs that [Motion](https://motion.dev) can run.
- **`hicShaders.ts`**: writes the WebGL shaders that the Chrome 157+ engine uses.

## Picking an engine (`engines/`)

`<GlassStage engine="auto">` checks what the browser supports and picks the best way to draw the glass:

1. **`html-in-canvas`** (Chrome 157+): the full effect, drawn with WebGL. Spring animations update the shader directly on every frame, without re-rendering React.
2. **`svg-backdrop`** (other Chromium browsers): bends the page behind the glass with an SVG filter. It's fast, and it stays smooth during drags.
3. **`svg-content` / `gpu-scene`** (Safari, every iOS browser, and Firefox — or opt-in on Chromium/Electron via `engine="gpu-scene"`): these browsers can't run custom refraction filters directly on `backdrop-filter`. Inside `<GlassStage>`, the library captures the scene behind each glass control (CSS backgrounds, grids, gradients, SVGs, images, video, canvases, and text) and bends it on the GPU through one shared WebGL2 context (`engines/lensWebgl.ts`, `engines/backdropMirror.ts`) — including across fused `<GlassContainer>` bridges. Where the browser supports it (Safari 17+, Firefox, Chromium/Electron), all WebGL2 work runs inside an inline Web Worker (`engines/workerHost.ts`, `engines/worker/renderWorker.ts`); on iOS 16 or strict-CSP pages it automatically falls back to the same WebGL2 renderer on the main thread. Standalone glass outside `<GlassStage>` can also bend any `<img>`, `<video>`, or `<canvas>` tagged with `data-lgw-backdrop`. Lifted loupes bend their own track copy cleanly using real-alpha masks and WebKit-safe bounding-box coordinates.

   **How the scene is captured.** The library reads the page once and keeps it as a list of boxes and small images on the GPU (`engines/sceneCapture.ts`, `core/displayList.ts`, `engines/gpu/`). Text, images and patterned backgrounds are packed into a shared texture capped at 32 MiB. When the page scrolls, only the scroll positions change; nothing is read again, and each control redraws its part of the scene on the GPU. The page is read again when something on it changes (the DOM, a hover, a resize, an image finishing loading), once when a scroll stops, and every half screen of scrolling. Layers are drawn in the same order the browser uses, including `z-index`, opacity, sticky headers and scrolling boxes inside the page. If a page uses something this can't reproduce (`mix-blend-mode`, images from another site that the page can't read, more than the texture can hold, media tagged `data-lgw-backdrop`, overlays stacked between the scene and the glass, or a glass control inside its own scene), that control falls back to redrawing its backdrop with Canvas 2D (`engines/scenePainter.ts`), as before.

   **Opt-in iOS 120 Hz pacing.** Pass `proMotion120Hz` on `<GlassStage>` to let moving or scrolling glass pace at up to 120 Hz on ProMotion iPhones and iPads (`engines/proMotion.ts`). It defaults to `false`, auto-sleeps when the page is still or hidden, and stays off under Reduce Motion.
4. **`frost`**: a solid, high-contrast surface. It's used when someone has turned on reduced transparency, increased contrast or forced colors, or when you pass `engine="frost"`.

## Shapes that merge (`GlassContainer`)

Glass shapes inside the same `<GlassContainer>` act as one group (up to 8 shapes per container). When they get within `mergeRadius` pixels of each other, they melt together into a single piece of glass, like the search button joining the tab bar or a row of glass buttons merging in iOS. On Chrome 157+ this runs inside the stage's WebGL shader; on other browsers a small dedicated WebGL layer keeps the merged shape sharp and smooth while it moves.

The group also shares one decision about text color. The tab bar checks what's behind it and chooses light or dark text, and every other shape in the group follows, so the whole group always matches.
