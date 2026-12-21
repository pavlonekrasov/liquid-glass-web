import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { directAlphaBoxKey, fieldSvg, loupeCutoutMaskSvg, rasterizeAlphaSheetTile } from "../src/core/overlay.ts";
import {
  NEUTRAL,
  buildDisplacementTiles,
  buildGreyDisplacementTiles,
  splitDisplacementTileGrey,
  tintField,
} from "../src/core/optics.ts";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(path.join(pkgRoot, rel), "utf8");

test("no shipped CSS or source relies on mask-mode: luminance (Rule W1)", () => {
  const files = [
    "src/styles/styles.css",
    "src/components/GlassTabBar.tsx",
    "src/controllers/tabBarController.ts",
    "src/components/GlassSwitch.tsx",
    "src/controllers/switchController.ts",
    "src/components/GlassSlider.tsx",
    "src/engines/useLiquidGlass.ts",
    "src/controllers/glassController.ts",
    "src/primitives/GlassContainer.tsx",
    "src/controllers/containerController.ts",
  ];
  for (const rel of files) {
    const src = read(rel)
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/[^\n]*/g, "");
    assert.doesNotMatch(src, /mask-mode\s*:\s*luminance/i, `${rel} sets mask-mode: luminance`);
    assert.doesNotMatch(src, /maskMode\s*=\s*["']luminance["']/i, `${rel} sets maskMode = "luminance"`);
  }
});

test("overlay masks are always baked with real alpha", () => {
  const hook = read("src/controllers/glassController.ts");
  assert.match(hook, /const asAlpha = true;/);
});

test("fieldSvg with asAlpha wraps the luminance field in an SVG <mask>", () => {
  const svg = fieldSvg(
    { radius: 24, band: 23, inset: 1, pad: 2, face: { r: 64, g: 64, b: 64 } },
    {},
    true,
  );
  assert.match(svg, /<mask id="f"/);
  assert.match(svg, /mask="url\(#f\)"/);
});

test("rasterizeAlphaSheetTile emits direct Retina RGBA alpha without SVG <mask> 1x downscaling", () => {
  const sheet = tintField(
    30,
    { bezel: 16, thickness: 22, ior: 1.5168, profile: "circle", minJacobian: 0.25 },
    0.22,
    0.04,
    2,
    1,
  );
  const tile = rasterizeAlphaSheetTile(sheet, 180, 60, 1);
  assert.equal(tile.width, 360);
  assert.equal(tile.height, 120);
  // Center pixel carries pure white RGB and real alpha from the sheet plateau.
  const cx = Math.floor(tile.width / 2);
  const cy = Math.floor(tile.height / 2);
  const k = (cy * tile.width + cx) * 4;
  assert.equal(tile.data[k], 255);
  assert.equal(tile.data[k + 1], 255);
  assert.equal(tile.data[k + 2], 255);
  assert.ok(tile.data[k + 3] > 30 && tile.data[k + 3] < 100, `expected plateau alpha, got ${tile.data[k + 3]}`);
  // Outside corner (0, 0) must be transparent.
  assert.equal(tile.data[3], 0);
});

test("direct-alpha mask cache key changes whenever the baked mask does (fractional box sizes)", () => {
  const sheet = tintField(
    31,
    { bezel: 16, thickness: 22, ior: 1.5168, profile: "circle", minJacobian: 0.25 },
    0.22,
    0.04,
    2,
    1,
  );
  // Firefox lays the tab bar out at 353.83 CSS px; a sibling or a resize can land on 354.2.
  const a = { width: 353.8, height: 61.8 };
  const b = { width: 354.2, height: 61.8 };
  const tileA = rasterizeAlphaSheetTile(sheet, a.width, a.height, 1);
  const tileB = rasterizeAlphaSheetTile(sheet, b.width, b.height, 1);
  assert.equal(tileA.width, tileB.width, "both round to 708 device px");
  assert.notEqual(
    Buffer.compare(Buffer.from(tileA.data.buffer), Buffer.from(tileB.data.buffer)),
    0,
    "but the rim sits 0.4 CSS px apart, so the baked masks differ",
  );
  assert.notEqual(
    directAlphaBoxKey(a),
    directAlphaBoxKey(b),
    "so they must not share an LRU entry (a stale mask would be stretched onto the other box)",
  );
  assert.equal(directAlphaBoxKey({ ...a }), directAlphaBoxKey(a), "identical boxes still share one entry");
  assert.equal(directAlphaBoxKey(undefined), "9");
});

test("loupe cutout mask carries a transparent hole via SVG <mask>, not a black luminance rect", () => {
  const svg = loupeCutoutMaskSvg(960, 200, 96, 66);
  assert.match(svg, /<mask id="c"/);
  assert.match(svg, /fill="#000"/);
  assert.match(svg, /mask="url\(#c\)"/);
});

test("Tier 2 loupe copies stay in normal flow so WebKit uses the clip's filter bounds (Rule W10)", () => {
  for (const rel of [
    // GlassTabBar's paint moved into its L2 controller (F-1.8).
    "src/controllers/tabBarController.ts",
    // GlassSwitch's paint moved into its L2 controller (F-1.4).
    "src/controllers/switchController.ts",
    "src/components/GlassSlider.tsx",
  ]) {
    const src = read(rel);
    assert.match(src, /(?:ghostBar|ghostTrackRef\.current)\.style\.marginLeft\s*=/);
    assert.match(src, /(?:ghostBar|ghostTrackRef\.current)\.style\.marginTop\s*=/);
  }
  const css = read("src/styles/styles.css");
  for (const sel of [
    ".lgw-loupe__ghost-bar",
    ".lgw-switch__ghost-track",
    ".lgw-slider__ghost-track",
  ]) {
    const escaped = sel.replace(".", "\\.");
    const m = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
    assert.ok(m, `missing CSS rule for ${sel}`);
    assert.doesNotMatch(m[1], /position\s*:\s*(?:absolute|relative|fixed|sticky)/i);
    assert.doesNotMatch(m[1], /will-change\s*:\s*[^;]*transform/i, `${sel} must not set will-change: transform`);
    assert.doesNotMatch(m[1], /(?:^|[\s;])transform\s*:/i, `${sel} must not set transform`);
  }
  const tabRule = css.match(/\.lgw-tab\s*\{([^}]*)\}/);
  assert.ok(tabRule, "missing CSS rule for .lgw-tab");
  assert.match(tabRule[1], /box-sizing\s*:\s*border-box/i, ".lgw-tab must enforce border-box so ghost <div> matches <button>");
});

test("WebKit bounding-box filter sizes against inset clip box on content path (Rule W11)", () => {
  const hook = read("src/controllers/glassController.ts");
  assert.match(hook, /const inset = contentPath \? borderWidth : 0;/);
  assert.match(hook, /size\.width - 2 \* inset/);
  assert.match(hook, /size\.height - 2 \* inset/);
});

test("Tier 1 pure-grey displacement tiles stay strictly achromatic and opaque for Display-P3 invariance (Rule W7)", () => {
  const optics = {
    bezel: 16,
    thickness: 22,
    ior: 1.5168,
    profile: "circle",
    minJacobian: 0.22,
    maxMultiplier: 1.15,
  };
  const grey = buildGreyDisplacementTiles(30, optics, 2, 1);
  const allTiles = [
    grey.neutral,
    grey.xEdges.left,
    grey.xEdges.right,
    grey.yEdges.top,
    grey.yEdges.bottom,
    ...Object.values(grey.xCorners),
    ...Object.values(grey.yCorners),
  ];
  for (const tile of allTiles) {
    for (let i = 0; i < tile.data.length; i += 4) {
      assert.equal(tile.data[i], tile.data[i + 1], "R must equal G in greyscale displacement tile");
      assert.equal(tile.data[i], tile.data[i + 2], "R must equal B in greyscale displacement tile");
      assert.equal(tile.data[i + 3], 255, "alpha must stay opaque 255");
    }
  }
  // Neutral tile must be exact 128 grey; left edge must pull inward (> 128) and right opposite (< 128).
  assert.equal(grey.neutral.data[0], NEUTRAL);
  assert.ok(grey.xEdges.left.data[Math.floor(grey.xEdges.left.width / 2) * 4] > NEUTRAL);
  assert.ok(grey.xEdges.right.data[Math.floor(grey.xEdges.right.width / 2) * 4] < NEUTRAL);

  // splitDisplacementTileGrey must produce achromatic opaque tiles matching neutral interior.
  const colored = buildDisplacementTiles(30, optics, 2);
  const split = splitDisplacementTileGrey(colored.corners.tl, 2 * colored.dMax * 2);
  for (const t of [split.x, split.y]) {
    for (let i = 0; i < t.data.length; i += 4) {
      assert.equal(t.data[i], t.data[i + 1]);
      assert.equal(t.data[i], t.data[i + 2]);
      assert.equal(t.data[i + 3], 255);
    }
  }
});
