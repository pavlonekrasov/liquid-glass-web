import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  BACKDROP_ATTRIBUTE,
  MAX_BACKDROP_MIRROR_AREA,
  backdropCrop,
  canMirrorBackdrop,
  clippingAncestors,
  containsBox,
  objectFitRect,
  paddedMirrorBox,
  parseCssBackgroundLayers,
  parseObjectPosition,
} from "../src/core/backdrop.ts";
import {
  LENS_ORDER,
  SPECTRAL_BANDS_2,
  boundingBoxFilterUnits,
  boxAspectMapMatrix,
  boxDisplacementScale,
  lensLayout,
  lensPartRect,
  lensRectInBoxUnits,
} from "../src/core/optics.ts";
import { isChromiumBackdropCandidate } from "../src/engines/capabilities.ts";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(path.join(pkgRoot, rel), "utf8");

test("backdrop attribute and area budget contracts hold", () => {
  assert.equal(BACKDROP_ATTRIBUTE, "data-lgw-backdrop");
  assert.equal(MAX_BACKDROP_MIRROR_AREA, 120_000);
  assert.equal(canMirrorBackdrop(360, 62), true);
  assert.equal(canMirrorBackdrop(760, 200), false);
  assert.equal(canMirrorBackdrop(0, 60), false);
});

test("parseObjectPosition and objectFitRect match CSS object-fit geometry", () => {
  assert.deepEqual(parseObjectPosition("50% 50%", -160, 0), [-80, 0]);
  assert.deepEqual(parseObjectPosition("left top", 100, 50), [0, 0]);
  assert.deepEqual(parseObjectPosition("bottom right 10px", 100, 50), [90, 50]);
  assert.deepEqual(parseObjectPosition("top", 100, 50), [50, 0]);

  const cover = objectFitRect("cover", "50% 50%", 1280, 640, 640, 400);
  assert.deepEqual(cover, { x: -80, y: 0, width: 800, height: 400 });

  const contain = objectFitRect("contain", "50% 50%", 1280, 640, 640, 400);
  assert.deepEqual(contain, { x: 0, y: 40, width: 640, height: 320 });
});

test("containsBox, backdropCrop, and paddedMirrorBox compute exact mirror crops", () => {
  assert.equal(
    containsBox({ x: 40, y: 40, width: 640, height: 400 }, { x: 120, y: 160, width: 260, height: 72 }),
    true,
  );
  assert.equal(
    containsBox({ x: 40, y: 40, width: 640, height: 400 }, { x: 560, y: 160, width: 260, height: 72 }),
    false,
  );

  const crop = backdropCrop(
    { x: 120, y: 160, width: 260, height: 72 },
    { x: -40, y: 40, width: 800, height: 400 },
    1280,
    640,
    520,
    144,
  );
  assert.ok(crop);
  assert.equal(Math.round(crop.sx), 256);
  assert.equal(Math.round(crop.sy), 192);
  assert.equal(Math.round(crop.dw), 520);
  assert.equal(Math.round(crop.dh), 144);

  const padded = paddedMirrorBox({ x: 100, y: 200, width: 200, height: 60 }, 24);
  assert.deepEqual(padded, { x: 76, y: 176, width: 248, height: 108, pad: 24 });
});

test("clippingAncestors respects CSS containing-block rules", () => {
  const clipsFixed = clippingAncestors("fixed", [
    { position: "relative", overflowX: "hidden", overflowY: "hidden" },
    { position: "static", overflowX: "hidden", overflowY: "hidden", transform: "translateZ(0)" },
  ]);
  assert.deepEqual(clipsFixed, [1]);

  const clipsAbs = clippingAncestors("absolute", [
    { position: "static", overflowX: "hidden", overflowY: "hidden" },
    { position: "relative", overflowX: "hidden", overflowY: "hidden" },
  ]);
  assert.deepEqual(clipsAbs, [1]);
});

test("parseCssBackgroundLayers parses multi-layer CSS grids, linear gradients, repeating stripes, and radial gradients", () => {
  const grid = parseCssBackgroundLayers(
    "linear-gradient(to right, rgba(20, 24, 34, 0.08) 1px, transparent 1px), linear-gradient(to bottom, rgba(20, 24, 34, 0.08) 1px, transparent 1px)",
    "32px 32px, 32px 32px",
    "0px 0px, 0px 0px",
    "repeat, repeat",
  );
  assert.equal(grid.length, 2);
  assert.equal(grid[0].kind, "linear-gradient");
  assert.equal(grid[0].angleDeg, 90);
  assert.equal(grid[0].stops.length, 2);
  assert.equal(grid[0].stops[0].posUnit, "px");
  assert.equal(grid[0].stops[0].posValue, 1);
  assert.equal(grid[0].sizeX, 32);
  assert.equal(grid[0].sizeY, 32);
  assert.equal(grid[1].angleDeg, 180);

  const radial = parseCssBackgroundLayers(
    "radial-gradient(circle at 50% 35%, rgba(255, 255, 255, 0.4) 0%, transparent 70%)",
    "auto",
    "0% 0%",
    "no-repeat",
  );
  assert.equal(radial.length, 1);
  assert.equal(radial[0].kind, "radial-gradient");
  assert.equal(radial[0].stops.length, 2);

  const stripes = parseCssBackgroundLayers(
    "repeating-linear-gradient(90deg, rgb(255, 59, 48) 0px, rgb(255, 59, 48) 16px, rgb(255, 255, 255) 16px, rgb(255, 255, 255) 32px)",
    "auto",
    "0% 0%",
    "repeat",
  );
  assert.equal(stripes.length, 1);
  assert.equal(stripes[0].kind, "linear-gradient");
  assert.equal(stripes[0].repeating, true);
  assert.equal(stripes[0].stops.length, 4);

  // WebKit serializes oklch() CSS variables as lab(...). Comma-separated rgba() emitted for
  // Canvas 2D must use integer 0..255 channels so iOS 16 Safari addColorStop never throws SyntaxError.
  const labGrid = parseCssBackgroundLayers(
    "linear-gradient(to right, lab(6.67758 -0.330344 -2.43506 / 0.085) 1px, rgba(0, 0, 0, 0) 1px), linear-gradient(lab(6.67758 -0.330344 -2.43506 / 0.085) 1px, rgba(0, 0, 0, 0) 1px)",
    "32px 32px",
    "0% 0%",
    "repeat",
  );
  assert.equal(labGrid.length, 2);
  assert.match(labGrid[0].stops[0].color, /^rgba\(\d+, \d+, \d+, [\d.]+\)$/);
  assert.match(labGrid[1].stops[0].color, /^rgba\(\d+, \d+, \d+, [\d.]+\)$/);
});

test("WebKit bounding-box filter helpers avoid empty slices and compute per-axis scales (Rules W3 & W6)", () => {
  assert.equal(
    boundingBoxFilterUnits(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1",
    ),
    true,
  );
  assert.equal(
    boundingBoxFilterUnits(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/124.0.6367.88 Mobile/15E148 Safari/604.1",
    ),
    true,
  );
  assert.equal(
    boundingBoxFilterUnits(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36",
    ),
    false,
  );
  assert.equal(
    boundingBoxFilterUnits(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:138.0) Gecko/20100101 Firefox/138.0",
    ),
    false,
  );

  assert.deepEqual(lensRectInBoxUnits({ x: 30, y: 10, width: 60, height: 20 }, 120, 40), {
    x: 0.25,
    y: 0.25,
    width: 0.5,
    height: 0.5,
  });
  assert.equal(boxDisplacementScale(20, "x", 200, 50), 0.1);
  assert.equal(boxDisplacementScale(20, "y", 200, 50), 0.4);
  assert.equal(boxDisplacementScale(20, "min", 200, 50), 0.4);
  assert.equal(boxDisplacementScale(20, "xy", 200, 50), 20);

  // Aspect-normalized WebKit map matrix keeps neutral 128/255 exact and scales both axes to exact CSS px.
  const neutral = 128 / 255;
  for (const [w, h] of [
    [94, 64],
    [64, 94],
    [64, 64],
  ]) {
    const vals = boxAspectMapMatrix(w, h).trim().split(/\s+/).map(Number);
    assert.equal(vals.length, 20);
    const kX = vals[0];
    const offX = vals[4];
    const kY = vals[6];
    const offY = vals[9];
    assert.ok(kX > 0 && kX <= 1 && kY > 0 && kY <= 1, "scale factors must stay in (0, 1] without clipping");
    assert.ok(Math.abs(kX * neutral + offX - neutral) < 1e-5, "X neutral must stay exact");
    assert.ok(Math.abs(kY * neutral + offY - neutral) < 1e-5, "Y neutral must stay exact");
    const sc = boxDisplacementScale(14, "min", w, h);
    assert.ok(Math.abs(sc * w * kX - 14) < 1e-4, "X displacement must match CSS px");
    assert.ok(Math.abs(sc * h * kY - 14) < 1e-4, "Y displacement must match CSS px");
  }

  // Public two-band export stays exact (1, 1, 1) for downstream consumers. The content path no
  // longer instantiates it: `single` is the only geometric mode, so this is an API invariant,
  // not a rendering path.
  assert.equal(SPECTRAL_BANDS_2.length, 2);
  assert.equal(
    SPECTRAL_BANDS_2.reduce((s, b) => s + b.r, 0),
    1,
  );
  assert.equal(
    SPECTRAL_BANDS_2.reduce((s, b) => s + b.g, 0),
    1,
  );
  assert.equal(
    SPECTRAL_BANDS_2.reduce((s, b) => s + b.b, 0),
    1,
  );

  // Circle has zero straight edges: avoidEmpty must never return null or 0-size.
  const circle = lensLayout(60, 60, 30, 16);
  for (const part of LENS_ORDER) {
    const r = lensPartRect(circle, part, true);
    assert.ok(r && r.width > 0 && r.height > 0, `part ${part} must be non-empty in WebKit`);
  }
});

test("content-path loupes never run spectral bands; WebKit obeys Rule W5 (<= 2 CPU passes)", () => {
  const hook = read("src/controllers/glassController.ts");
  // Backdrop dispersion (Tier 1 / Gecko SVG mirror) keeps spectral5, but the raised content
  // path (labels and icons on the ghost bar) is one geometric pass. Spectral bands pulled 11 px
  // label ink apart by up to 2.8 px (WebKit) / 3.7 px (Gecko), and each band's opaque flood drew
  // a second, coloured full-opacity glyph copy. W5 also forbids 10 WebKit passes.
  assert.match(hook, /const dispersionMode: DispersionMode =\s*!boxUnits\s*&&/);
  assert.match(hook, /useBackdropUrl \|\| \(useContentFilter && !contentPath\)/);
  assert.doesNotMatch(hook, /boxUnits && contentPath && role === "loupe"/);
  assert.doesNotMatch(hook, /spectral2/, "the dead 2-band branch must not come back");
  // WebKit content path is `aspect`: `map_aspect` + one feDisplacementMap (1 CPU pass, was 2).
  // WebKit SVG-fallback mirrors keep `single` = 1 tap as two axis passes, untouched: a full-size
  // bar (aspect ~5:1) would lose ~80% of its long-axis 8-bit map precision to `map_aspect`.
  assert.match(hook, /: boxUnits && contentPath\s*\?\s*"aspect"\s*:\s*"single"/);
  assert.match(hook, /if \(dispersionMode === "single"\) \{\s*displace\("SourceGraphic", -1\);\s*return refs\(\);/);
  assert.match(hook, /if \(dispersionMode === "aspect"\) \{/);
  assert.match(hook, /result: "map_aspect"/);
  assert.match(hook, /displacements\.push\(\{ el: disp, band: -1, axis: "min" \}\)/);
  assert.match(hook, /const bands = f\.dispersionMode === "spectral5" \? SPECTRAL_BANDS : null/);
});

test("backdrop mirror keeps GPU spectral dispersion after the content-path fix", () => {
  const shader = read("src/engines/lensWebgl.ts");
  // Dispersion belongs to the backdrop mirror: the shader still receives it every frame and
  // converts it to a Cauchy delta. Only the raised content filter dropped spectral bands.
  assert.match(shader, /uniform vec4 uDisp/);
  assert.match(shader, /params\.dispersion > 0\.01 \? spectralDelta\(params\.dispersion\) : 0/);
  assert.match(shader, /float delta = uDisp\.z;/);
});

test("styles.css hides child backdrop mirrors when GlassContainer is fused and keeps mirror below tint", () => {
  const css = read("src/styles/styles.css");
  assert.match(css, /\.lgw-backdrop-mirror\s*\{[^}]*z-index:\s*-2;/);
  assert.match(css, /\.lgw-backdrop-mirror\s*\{[^}]*pointer-events:\s*none;/);
  assert.match(css, /\.lgw-container\[data-lgw-union="true"\][\s\S]*?\.lgw-backdrop-mirror/);
  assert.match(css, /\.lgw-orb\s*>\s*[^\n]*:not\(\.lgw-backdrop-mirror\)/);
  assert.match(css, /\.lgw-button\s*>\s*[^\n]*:not\(\.lgw-backdrop-mirror\)/);
});

test("scenePainter skips hidden .lgw-scene stages and guards against self/chrome feedback loops", () => {
  const src = read("src/engines/scenePainter.ts");
  assert.match(src, /sceneCs\.display === "none"/);
  assert.match(src, /if \(!reachedScene \|\| overlays\.length === 0\) return \[\];/);
  assert.match(src, /el\.contains\(glass\)/);
  assert.match(src, /lgw-backdrop-mirror/);
});

test("Chromium detection recovers HTTP non-secure Chromium while preserving Safari simulation", () => {
  // Secure context with userAgentData -> Chromium Tier 1.
  assert.equal(
    isChromiumBackdropCandidate({
      hasAttr: false,
      hasUserAgentData: true,
      isSecureContext: true,
      userAgent: "Chrome/136.0.0.0",
    }),
    true,
  );
  // Secure context without userAgentData -> false (iOS Safari, Firefox, and verify-safari-path.mjs).
  assert.equal(
    isChromiumBackdropCandidate({
      hasAttr: false,
      hasUserAgentData: false,
      isSecureContext: true,
      userAgent: "Chrome/136.0.0.0",
    }),
    false,
  );
  // Non-secure HTTP LAN with desktop/Android Chrome UA -> recovers Tier 1.
  assert.equal(
    isChromiumBackdropCandidate({
      hasAttr: false,
      hasUserAgentData: false,
      isSecureContext: false,
      userAgent: "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/136.0.0.0 Mobile Safari/537.36",
    }),
    true,
  );
  // Non-secure HTTP LAN with iOS Chrome (CriOS = WebKit!) -> MUST stay false.
  assert.equal(
    isChromiumBackdropCandidate({
      hasAttr: false,
      hasUserAgentData: false,
      isSecureContext: false,
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4) AppleWebKit/605.1.15 CriOS/124.0 Mobile Safari/604.1",
    }),
    false,
  );
});

test("scenePainter places repeating background tiles on whole device pixels (no hard-stop seams)", () => {
  const src = read("src/engines/scenePainter.ts");
  assert.match(src, /snapTileToDevice\(/);
  assert.match(src, /ctx\.setTransform\(1, 0, 0, 1, snap\.x, snap\.y\)/);
});

test("scene capture places background bitmaps on whole device pixels (no blended rows between hard edges)", () => {
  const src = read("src/engines/sceneCapture.ts");
  const backgrounds = src.slice(src.indexOf("  private backgrounds("), src.indexOf("  private media("));
  assert.match(backgrounds, /snapRectToDevice\(box, this\.scale\)/);
  assert.match(backgrounds, /snapRectToDevice\(\s*\{ x: area\.x \+ c\.x/);
  // The chunk is drawn at its snapped rect, not the element's fractional one.
  assert.match(backgrounds, /rect: this\.norm\(cell, own\.scroller\)/);
  assert.doesNotMatch(backgrounds, /rect: this\.norm\(\{ x: box\.x \+ c\.x/);
});

test("the content-path tab bar loupe is frosted like the bar it sits on, as on the SVG path", () => {
  // GlassTabBar's loupe options moved into its L2 controller (F-1.8).
  const src = read("src/controllers/tabBarController.ts");
  assert.match(src, /blurOverride: useContentPath \? config\.blur : 0,/);
});
