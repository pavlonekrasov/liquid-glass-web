import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  MAX_UNION_CAPSULES,
  evalCapsulesSmin,
  evalCapsulesSminWithGrad,
  probeCapsuleFusion,
  buildPolySminPath,
  buildPolySminPathForCapsules,
  buildPolySminDisplacementMap,
  buildPolySminDisplacementMapForCapsules,
  bakePolySminOptics,
  bakePolySminOpticsForCapsules,
  resolveGlassConfig,
} from "../dist/core/index.js";
import {
  getProMotionStatus,
  isIosWebKit,
  resolveEngineTier,
} from "../dist/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.resolve(__dirname, "../src");

const OPTICS = {
  bezel: 14,
  thickness: 20,
  ior: 1.5168,
  profile: "circle",
  minJacobian: 0.25,
  maxMultiplier: 1.15,
};

test("8-shape polySmin SDF and gradient match 2-shape union exactly and extend cleanly to 8 capsules", () => {
  assert.equal(MAX_UNION_CAPSULES, 8);

  const a = { cx: 60, cy: 32, hw: 56, hh: 28, r: 28 };
  const b = { cx: 148, cy: 32, hw: 28, hh: 28, r: 28 }; // gap = 4 px < k/2 = 11 px

  // Fast-path 2-capsule contour must be byte-identical to buildPolySminPath
  const c2Legacy = buildPolySminPath(a, b, 22);
  const c2Multi = buildPolySminPathForCapsules([a, b], 22);
  assert.ok(c2Legacy && c2Multi);
  assert.equal(c2Multi.path, c2Legacy.path);
  assert.equal(c2Multi.gap, c2Legacy.gap);

  // 8 horizontal pills with 4 px gaps -> every bridge midpoint must have negative SDF (inside liquid meniscus!)
  const eight = Array.from({ length: 8 }, (_, i) => ({
    cx: 30 + i * 52,
    cy: 30,
    hw: 24,
    hh: 24,
    r: 24,
  }));
  const probe8 = probeCapsuleFusion(eight, 22);
  assert.equal(probe8.fused, true);
  assert.ok(probe8.minGap <= 4.01, `expected minGap <= 4, got ${probe8.minGap}`);
  assert.ok(probe8.maxSaddleDepth > 3, `expected deep saddle, got ${probe8.maxSaddleDepth}`);

  for (let i = 0; i < 7; i++) {
    const midX = (eight[i].cx + eight[i + 1].cx) * 0.5;
    const d = evalCapsulesSmin(midX, 30, eight, 22);
    assert.ok(d < -2, `bridge ${i}-${i + 1} should be inside meniscus (got d=${d})`);
    const sg = evalCapsulesSminWithGrad(midX, 30, eight, 22);
    assert.ok(Math.abs(sg.dist - d) < 1e-6);
    assert.ok(Number.isFinite(sg.gx) && Number.isFinite(sg.gy));
  }

  // Separated shapes (gap = 40 px >> k/2 = 11 px) must NOT fuse
  const far = [
    { cx: 30, cy: 30, hw: 20, hh: 20, r: 20 },
    { cx: 110, cy: 30, hw: 20, hh: 20, r: 20 },
    { cx: 190, cy: 30, hw: 20, hh: 20, r: 20 },
  ];
  assert.equal(probeCapsuleFusion(far, 22).fused, false);
  assert.equal(buildPolySminPathForCapsules(far, 22), null);
});

test("Marching Squares contour produces closed, finite SVG paths for 3..8 horizontal, vertical, and 2D cluster layouts", () => {
  const layouts = [
    // 5-pill horizontal toolbar
    Array.from({ length: 5 }, (_, i) => ({ cx: 28 + i * 48, cy: 28, hw: 22, hh: 22, r: 22 })),
    // 3-pill vertical stack
    Array.from({ length: 3 }, (_, i) => ({ cx: 32, cy: 28 + i * 48, hw: 22, hh: 22, r: 22 })),
    // 8-shape 2x4 cluster
    Array.from({ length: 8 }, (_, i) => ({
      cx: 28 + (i % 4) * 48,
      cy: 28 + Math.floor(i / 4) * 48,
      hw: 22,
      hh: 22,
      r: 22,
    })),
    // 2 fused pills + 1 separated island (verifies multi-subpath closure!)
    [
      { cx: 28, cy: 28, hw: 22, hh: 22, r: 22 },
      { cx: 76, cy: 28, hw: 22, hh: 22, r: 22 },
      { cx: 180, cy: 28, hw: 22, hh: 22, r: 22 },
    ],
  ];

  for (const caps of layouts) {
    const contour = buildPolySminPathForCapsules(caps, 22);
    assert.ok(contour, "fused multi-capsule layout must produce a contour");
    assert.ok(contour.path.startsWith("M "), "path must start with M");
    assert.ok(contour.path.endsWith("Z"), "path must close with Z");
    assert.equal(contour.path.includes("NaN"), false, "path must never contain NaN");
    const mCount = (contour.path.match(/\bM /g) ?? []).length;
    const zCount = (contour.path.match(/\bZ\b/g) ?? []).length;
    assert.equal(mCount, zCount, "every subpath must be closed");
    assert.ok(mCount >= 1);
  }
});

test("buildPolySminDisplacementMapForCapsules and bakePolySminOpticsForCapsules match 2-capsule output and render 5-capsule fields cleanly", () => {
  const a = { cx: 40, cy: 26, hw: 34, hh: 22, r: 22 };
  const b = { cx: 100, cy: 26, hw: 22, hh: 22, r: 22 };
  const d2Legacy = buildPolySminDisplacementMap(128, 52, a, b, 22, OPTICS, 1);
  const d2Multi = buildPolySminDisplacementMapForCapsules(128, 52, [a, b], 22, OPTICS, 1);
  assert.equal(d2Multi.dMax, d2Legacy.dMax);
  assert.deepEqual(d2Multi.tile.data, d2Legacy.tile.data);

  const cfg = resolveGlassConfig({ variant: "regular" });
  const params = {
    optics: OPTICS,
    lighting: {
      angleDeg: cfg.lightAngleDeg,
      lift: cfg.lightLift,
      exponent: cfg.lightExponent,
      backBounce: cfg.backBounce,
      highlight: cfg.highlightColor,
      shade: cfg.shadeColor,
    },
    bodyRgb: cfg.tintColor,
    bodyAlpha: cfg.tintAlpha,
    rimAlphaMin: cfg.rimAlphaMin,
    scrimRgb: { r: 0, g: 0, b: 0 },
    scrimAlpha: 0,
    edgeRgb: { r: 255, g: 255, b: 255 },
    edgeAlpha: cfg.edgeRingAlpha,
    borderWidth: 1,
    shadowAlpha: cfg.shadowAlpha,
    padCss: 8,
    scale: 1,
  };
  const o2Legacy = bakePolySminOptics(128, 52, a, b, 22, params);
  const o2Multi = bakePolySminOpticsForCapsules(128, 52, [a, b], 22, params);
  assert.deepEqual(o2Multi.data, o2Legacy.data);

  // 5-capsule row produces valid non-empty displacement + optics at bridges and interiors
  const five = Array.from({ length: 5 }, (_, i) => ({ cx: 26 + i * 44, cy: 26, hw: 20, hh: 20, r: 20 }));
  const d5 = buildPolySminDisplacementMapForCapsules(228, 52, five, 22, OPTICS, 1);
  assert.ok(d5.dMax > 0);
  // Flat center of pill #3 (cx=114, cy=26) must be exact neutral 128
  const centerIdx = (26 * d5.tile.width + 114) * 4;
  assert.equal(d5.tile.data[centerIdx], 128);
  assert.equal(d5.tile.data[centerIdx + 1], 128);

  const o5 = bakePolySminOpticsForCapsules(228, 52, five, 22, params);
  // Bridge midpoint between pill #2 and #3 (x = 92, y = 26 -> +8 pad = (100, 34)) must have opaque glass alpha
  const bridgeIdx = (34 * o5.width + 100) * 4;
  assert.ok(o5.data[bridgeIdx + 3] > 20, `5-capsule bridge should be lit glass (alpha=${o5.data[bridgeIdx + 3]})`);
});

test("Phase 3 Dual-Host Worker & 8-shape contracts hold across source files", () => {
  const atlasPagesSrc = readFileSync(path.join(srcDir, "engines/gpu/atlasPages.ts"), "utf8");
  const workerHostSrc = readFileSync(path.join(srcDir, "engines/workerHost.ts"), "utf8");
  const workerSrc = readFileSync(path.join(srcDir, "engines/worker/renderWorker.ts"), "utf8");
  const mirrorSrc = readFileSync(path.join(srcDir, "engines/backdropMirror.ts"), "utf8");
  const lensSrc = readFileSync(path.join(srcDir, "engines/lensWebgl.ts"), "utf8");
  const unionGlSrc = readFileSync(path.join(srcDir, "engines/unionWebgl.ts"), "utf8");
  const containerSrc = readFileSync(path.join(srcDir, "controllers/containerController.ts"), "utf8");

  // 1. WebGL2 §6.10: ImageBitmap uploads into premultiplied atlas MUST route through GPU premultiply
  assert.match(atlasPagesSrc, /instanceof ImageBitmap/, "AtlasPages must premultiply ImageBitmap on the GPU");

  // 2. Worker host supports GPU scene, union, off-switch, and clean fallback preserving canvas hidden state
  assert.match(workerHostSrc, /class WorkerSceneGpuPort/, "workerHost must proxy SceneGpuPort into the worker");
  assert.match(workerHostSrc, /renderUnion\(/, "workerHost must route union rendering into the worker");
  assert.match(workerHostSrc, /lgwWorker/, "workerHost must keep explicit ?lgwWorker=0|1 override");
  assert.match(workerHostSrc, /fresh\.hidden\s*=\s*old\.hidden/, "SwitchingHost fallback must preserve hidden state");
  // A fixed ready deadline near the worker's boot time made each load race between two render
  // paths: only a worker that never answers "start" falls back on the short deadline.
  assert.match(workerSrc, /post\(\{ type: "booting" \}\)/, "renderWorker must answer start with booting");
  assert.match(workerHostSrc, /case "booting":[\s\S]{0,200}READY_TIMEOUT_MS/, "booting must re-arm the long ready deadline");
  assert.match(workerHostSrc, /setTimeout\(\(\) => this\.fail\("timeout"\), BOOT_TIMEOUT_MS\)/, "start must arm the short boot deadline");
  assert.match(workerSrc, /case "scene-paint":/, "renderWorker must paint GPU scene targets inside the worker");
  assert.match(workerSrc, /case "union":/, "renderWorker must render fused unions inside the worker");

  // 3. backdropMirror respects worker pending/busy backpressure and host reset recovery
  assert.match(mirrorSrc, /host\.pending\(\)/, "backdropMirror must wait while worker warms up");
  assert.match(mirrorSrc, /host\.busy\(\)/, "backdropMirror must honor MAX_IN_FLIGHT backpressure");
  assert.match(mirrorSrc, /getRenderHost\(\)\.onReset\(/, "backdropMirror must subscribe to RenderHost.onReset");

  // 4. All union shaders and GlassContainer support MAX_UNION_CAPSULES (8 shapes)
  assert.match(lensSrc, /uCaps\[MAX_CAPS\]/, "lensWebgl FRAG_UNION_LENS must support 8 capsules");
  assert.match(unionGlSrc, /uCaps\[MAX_CAPS\]/, "unionWebgl FRAG_UNION_OPTICS must support 8 capsules");
  assert.match(containerSrc, /MAX_UNION_CAPSULES/, "GlassContainer must support up to MAX_UNION_CAPSULES shapes");
  assert.match(containerSrc, /renderUnionCapsulesBackdropMirror/, "GlassContainer must route Tier 2 union through RenderHost");

  // 5. Async worker completions must not clobber newer dirty flags, and visible frost presets use FrostCache
  assert.match(mirrorSrc, /if \(!isWorker\)/, "backdropMirror must not overwrite m.dirty in async worker done callback");
  const inlineBlurMatch = lensSrc.match(/INLINE_BLUR_MAX_CSS\s*=\s*([\d.]+)/);
  assert.ok(inlineBlurMatch && Number(inlineBlurMatch[1]) <= 0.5, "INLINE_BLUR_MAX_CSS must stay <= 0.5 so regular/clear frost uses FrostCache without 3x3 ghosting");
  const frostSrc = readFileSync(path.join(srcDir, "engines/frostCache.ts"), "utf8");
  assert.match(frostSrc, /const cellPxX = srcW \/ width;/, "FrostCache must map UV 1:1 with 0.00 px fractional crop drift");
});

test("engine='gpu-scene' resolves to Tier 2 GPU scene and respects accessibility overrides", () => {
  const chromiumCaps = {
    htmlInCanvasWebGL: true,
    chromiumSvgBackdrop: true,
    reducedMotion: false,
    reducedTransparency: false,
    moreContrast: false,
    forcedColors: false,
  };
  assert.equal(resolveEngineTier("gpu-scene", chromiumCaps), "svg-content");
  assert.equal(resolveEngineTier("auto", chromiumCaps), "html-in-canvas");
  assert.equal(
    resolveEngineTier("gpu-scene", { ...chromiumCaps, reducedTransparency: true }),
    "frost",
  );
  assert.equal(
    resolveEngineTier("gpu-scene", { ...chromiumCaps, forcedColors: true }),
    "frost",
  );
});

test("Phase 4 opt-in ProMotion 120 Hz detector & default-off status", () => {
  assert.equal(
    isIosWebKit("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1", 5),
    true,
  );
  assert.equal(
    isIosWebKit("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15", 5),
    true,
  );
  assert.equal(
    isIosWebKit("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15", 0),
    false,
  );
  assert.equal(
    isIosWebKit("Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:161.0) Gecko/20100101 Firefox/161.0", 0),
    false,
  );
  const status = getProMotionStatus();
  assert.equal(status.enabled, false);
  assert.equal(status.boosting, false);
  assert.equal(status.pulses, 0);
});

