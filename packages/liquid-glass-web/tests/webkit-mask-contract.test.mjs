import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { fieldSvg, loupeCutoutMaskSvg, rasterizeAlphaSheetTile } from "../src/core/overlay.ts";
import { tintField } from "../src/core/optics.ts";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(path.join(pkgRoot, rel), "utf8");

test("no shipped CSS or source relies on mask-mode: luminance (Rule W1)", () => {
  const files = [
    "src/styles/styles.css",
    "src/components/GlassTabBar.tsx",
    "src/components/GlassSwitch.tsx",
    "src/components/GlassSlider.tsx",
    "src/engines/useLiquidGlass.ts",
    "src/primitives/GlassContainer.tsx",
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
  const hook = read("src/engines/useLiquidGlass.ts");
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

test("loupe cutout mask carries a transparent hole via SVG <mask>, not a black luminance rect", () => {
  const svg = loupeCutoutMaskSvg(960, 200, 96, 66);
  assert.match(svg, /<mask id="c"/);
  assert.match(svg, /fill="#000"/);
  assert.match(svg, /mask="url\(#c\)"/);
});

test("Tier 2 loupe ghost tracks use left/top instead of transform so WebKit objectBoundingBox stays tight", () => {
  for (const rel of [
    "src/components/GlassTabBar.tsx",
    "src/components/GlassSwitch.tsx",
    "src/components/GlassSlider.tsx",
  ]) {
    const src = read(rel);
    assert.doesNotMatch(src, /ghost(?:Bar|TrackRef)\.current\.style\.transform\s*=/);
    assert.doesNotMatch(src, /ghostBar\.style\.transform\s*=/);
  }
});
