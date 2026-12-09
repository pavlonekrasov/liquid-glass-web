import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("library CSS enforces -webkit-backdrop-filter order, border-radius: inherit, and all 4 a11y media queries", () => {
  const css = readFileSync(new URL("../src/styles/styles.css", import.meta.url), "utf8").replace(
    /\/\*[\s\S]*?\*\//g,
    "",
  );

  // Every backdrop-filter declaration block must have -webkit-backdrop-filter before backdrop-filter
  const rules = css.split("}");
  for (const rule of rules) {
    if (!/(?<!-webkit-)backdrop-filter/.test(rule)) continue;
    const wk = rule.indexOf("-webkit-backdrop-filter");
    const std = rule.search(/(?<!-webkit-)backdrop-filter/);
    assert.ok(
      wk >= 0 && std > wk,
      `Every rule using backdrop-filter must put -webkit-backdrop-filter before backdrop-filter:\n${rule.trim()}`,
    );
  }

  // ::before and ::after on .lgw-glass-surface must inherit border-radius
  assert.match(
    css,
    /\.lgw-glass-surface\[data-lgw-lit\]::before[\s\S]*?border-radius:\s*inherit/,
    "Beer-Lambert ::before must set border-radius: inherit",
  );
  assert.match(
    css,
    /\.lgw-glass-surface\[data-lgw-lit\]::after[\s\S]*?border-radius:\s*inherit/,
    "Fresnel ::after must set border-radius: inherit",
  );

  // Animating background-color on ::before flashes white in Chromium
  const beforeBlock =
    /\.lgw-glass-surface\[data-lgw-lit\]::before\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.equal(
    /transition\s*:[^;]*background-color/.test(beforeBlock),
    false,
    "::before must never transition background-color when -webkit-mask-box-image is used",
  );

  // All 4 accessibility media queries must be honored
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
  assert.match(css, /prefers-reduced-transparency:\s*reduce/);
  assert.match(css, /prefers-contrast:\s*more/);
  assert.match(css, /forced-colors:\s*active/);

  // Non-interactive loupe overlays must never inherit pointer-events: auto from .lgw-chrome
  assert.match(
    css,
    /\.lgw-chrome\s+\.lgw-glass-surface:not\(\.lgw-loupe\):not\(\.lgw-switch__loupe\):not\(\.lgw-slider__loupe\)/,
    ".lgw-chrome must exclude .lgw-loupe overlays from pointer-events: auto so active-tab scrubbing works",
  );

  // Cross-tier .interactive() touch glow layer must stay non-interactive, clipped, z-index >= 0 (z-index: -1 stalls Chromium ~410ms), hidden on Tier 0 and a11y fallbacks
  const touchGlowBlock = /\.lgw-touch-glow\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.match(
    css,
    /\.lgw-touch-glow\s*\{[^}]*pointer-events:\s*none[^}]*border-radius:\s*inherit/s,
    ".lgw-touch-glow must set pointer-events: none and border-radius: inherit",
  );
  assert.equal(
    /z-index:\s*-/.test(touchGlowBlock),
    false,
    ".lgw-touch-glow must NOT use negative z-index (stalls Chromium backdrop-filter compositor ~410ms)",
  );
  assert.match(
    css,
    /\[data-hic-webgl="true"\][\s\S]*?\.lgw-touch-glow[\s\S]*?visibility:\s*hidden/,
    "Tier 0 WebGL2 already draws touch glow so DOM .lgw-touch-glow must be hidden there",
  );
  assert.equal(
    /radial-gradient/.test(touchGlowBlock),
    false,
    ".lgw-touch-glow must not paint a milky radial spotlight over refracted glass or labels",
  );
  assert.equal(
    /\[data-fg="dark"\]\s*\.lgw-touch-glow/.test(css),
    false,
    "light-mode .lgw-touch-glow must not add a white wash over dark labels",
  );
});

test("--lgw-icon-stroke reaches strokes drawn at the default 1.9 weight inside SVG descriptors, and only those", () => {
  const css = readFileSync(new URL("../src/styles/styles.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  // Path descriptors: the root carries the default weight (I-1).
  assert.match(css, /svg\.lgw-icon\[data-lgw-icon-stroke\]\s*\{\s*stroke-width:\s*var\(--lgw-icon-stroke,\s*1\.9\);\s*\}/);
  // SVG descriptors (the ./icons pack, uploads): children drawn at exactly 1.9. Unset, the var falls back to
  // 1.9, the same value the attribute holds, so nothing changes until a page sets it.
  assert.match(css, /svg\.lgw-icon \[stroke-width="1\.9"\]\s*\{\s*stroke-width:\s*var\(--lgw-icon-stroke,\s*1\.9\);\s*\}/);
  // Strokes at any other weight keep it: no rule targets other stroke-width values.
  assert.equal([...css.matchAll(/\[stroke-width=/g)].length, 1);
});
