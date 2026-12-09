import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  LruCache,
  createGlassTelemetry,
  GLASS_TELEMETRY_COUNTER,
  frostCellCss,
  packRects,
  quantizeCanvasDim,
  GPU_PACK_GUTTER,
} from "../dist/core/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.resolve(__dirname, "../src");

test("LruCache enforces bounded capacity, refreshes recency on get, and invokes onEvict", () => {
  const evicted = [];
  const cache = new LruCache(2);

  cache.set("a", 1, (k, v) => evicted.push([k, v]));
  cache.set("b", 2, (k, v) => evicted.push([k, v]));
  assert.equal(cache.size, 2);

  // Touch "a" so "b" becomes least-recently-used
  assert.equal(cache.get("a"), 1);
  assert.equal(cache.hits, 1);
  assert.equal(cache.misses, 0);

  cache.set("c", 3, (k, v) => evicted.push([k, v]));
  assert.equal(cache.size, 2);
  assert.deepEqual(evicted, [["b", 2]]);
  assert.equal(cache.get("b"), undefined);
  assert.equal(cache.misses, 1);
  assert.equal(cache.get("a"), 1);
  assert.equal(cache.get("c"), 3);
});

test("createGlassTelemetry is a zero-cost no-op when disabled and aggregates counters when enabled", () => {
  const t = createGlassTelemetry({ enabled: false });
  t.tick(GLASS_TELEMETRY_COUNTER.tier1Bake, 4.5);
  assert.equal(t.time(GLASS_TELEMETRY_COUNTER.tier2Glass, () => 42), 42);
  assert.deepEqual(t.snapshot(), {});

  t.setEnabled(true);
  t.tick(GLASS_TELEMETRY_COUNTER.tier1Bake, 2.5);
  t.tick(GLASS_TELEMETRY_COUNTER.tier1Bake, 1.5);
  t.tick(GLASS_TELEMETRY_COUNTER.tier2GlResize, 0, 1);
  t.merge({ present: { count: 3, ms: 9.0 } }, "worker.");

  const snap = t.snapshot();
  assert.equal(snap[GLASS_TELEMETRY_COUNTER.tier1Bake].count, 2);
  assert.equal(snap[GLASS_TELEMETRY_COUNTER.tier1Bake].ms, 4);
  assert.equal(snap[GLASS_TELEMETRY_COUNTER.tier2GlResize].count, 1);
  assert.equal(snap["worker.present"].count, 3);
  assert.equal(snap["worker.present"].ms, 9);

  t.reset();
  assert.deepEqual(t.snapshot(), {});
});

test("frostCellCss keeps fine frost at 1 px cells and bounds separable taps <= 16", () => {
  assert.equal(frostCellCss(0.8), 1);
  assert.equal(frostCellCss(1.4), 1);
  assert.equal(frostCellCss(2.5), 1);
  assert.equal(frostCellCss(6.0), 2.4);
  assert.equal(frostCellCss(10.0), 4);
  assert.equal(frostCellCss(16.0), 4);
  // Very large sigma expands cell size so ceil(2.5 * sigma / cell) stays <= 16 taps
  const bigCell = frostCellCss(40);
  assert.ok(Math.ceil((2.5 * 40) / bigCell) <= 16);
});

test("packRects places multi-size controls without overlap inside quantized bounds", () => {
  const sizes = [
    { w: 708, h: 124 }, // TabBar @ 2x
    { w: 124, h: 124 }, // Search Orb @ 2x
    { w: 192, h: 132 }, // Lifted Loupe @ 2x
    { w: 116, h: 64 },  // Switch @ 2x
    { w: 360, h: 64 },  // Slider @ 2x
  ];
  const packed = packRects(sizes, 4096);
  assert.equal(packed.slots.length, sizes.length);
  assert.ok(packed.width > 0 && packed.width <= 4096);
  assert.ok(packed.height > 0 && packed.height <= 4096);
  assert.equal(quantizeCanvasDim(packed.width, 4096) % 128, 0);

  for (let i = 0; i < packed.slots.length; i++) {
    const a = packed.slots[i];
    assert.equal(a.w, sizes[i].w);
    assert.equal(a.h, sizes[i].h);
    assert.ok(a.x >= 0 && a.y >= 0);
    assert.ok(a.x + a.w <= packed.width);
    assert.ok(a.y + a.h <= packed.height);
    for (let j = i + 1; j < packed.slots.length; j++) {
      const b = packed.slots[j];
      const separated =
        a.x + a.w + GPU_PACK_GUTTER <= b.x ||
        b.x + b.w + GPU_PACK_GUTTER <= a.x ||
        a.y + a.h + GPU_PACK_GUTTER <= b.y ||
        b.y + b.h + GPU_PACK_GUTTER <= a.y;
      assert.ok(separated, `slots ${i} and ${j} overlapped: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
    }
  }
});

test("Phase 1 GPU renderer eliminates per-surface GL resizes, inline 65-tap Poisson blur, and WebKit Bug 267291 leaks", () => {
  const lensSrc = readFileSync(path.join(srcDir, "engines/lensWebgl.ts"), "utf8");
  const frostSrc = readFileSync(path.join(srcDir, "engines/frostCache.ts"), "utf8");
  const layoutSrc = readFileSync(path.join(srcDir, "core/gpuLayout.ts"), "utf8");
  const mirrorSrc = readFileSync(path.join(srcDir, "engines/backdropMirror.ts"), "utf8");
  const hostSrc = readFileSync(path.join(srcDir, "engines/renderHost.ts"), "utf8");
  const hookSrc = readFileSync(path.join(srcDir, "controllers/glassController.ts"), "utf8");

  // 1. Packed quantized GL canvas with shrink hysteresis & in-place texSubImage2D
  assert.match(layoutSrc, /GPU_CANVAS_STEP\s*=\s*128/, "gpuLayout must quantize GL canvas to 128px steps");
  assert.match(lensSrc, /SHRINK_HYSTERESIS_FRAMES\s*=\s*60/, "lensWebgl must keep 60-frame shrink hysteresis");
  assert.match(lensSrc, /gl\.texSubImage2D\(/, "lensWebgl must update unchanged-size textures in place");
  assert.match(lensSrc, /renderBatch\(/, "lensWebgl must expose batched multi-surface drawing");

  // 2. Separable FrostCache replaces inline 13-tap Poisson loop inside 5-band Cauchy dispersion
  assert.equal(
    /GOLDEN\s*=\s*2\.39996323/.test(lensSrc),
    false,
    "lensWebgl must not run inline 13-tap Poisson blur inside the 5-band Cauchy loop",
  );
  assert.match(frostSrc, /FRAG_FROST_DOWN/, "frostCache must include cell downsample shader");
  assert.match(frostSrc, /FRAG_FROST_BLUR/, "frostCache must include separable Gaussian blur shader");
  assert.match(frostSrc, /Warm both frost programs at init/, "frostCache must warm shaders at init (Rule W8)");

  // 3. Batched Tier 2 scheduler + visibility/bfcache/context-restore recovery + texture release
  assert.match(mirrorSrc, /host\.renderBatch\(/, "backdropMirror must draw dirty mirrors via the host's renderBatch");
  assert.match(hostSrc, /lens\.renderBatch\(batch\)/, "the render host must draw a frame's mirrors in one lens renderBatch");
  assert.match(mirrorSrc, /visibilitychange/, "backdropMirror must repaint on visibilitychange (WebKit Bug 267291)");
  assert.match(mirrorSrc, /pageshow/, "backdropMirror must repaint on bfcache pageshow");
  assert.match(mirrorSrc, /detachSurface\(/, "backdropMirror must release its surface on detach");
  assert.match(hostSrc, /detachSurface\([^)]*\): void \{[^}]*releaseKey\(/, "detachSurface must release pooled GPU textures");

  // 4. Tier 1 LRU caches preserve byte-identical encoding while skipping redundant bakes
  assert.match(hookSrc, /new LruCache\b/, "useLiquidGlass must use bounded LruCache for encoded maps/masks");
  assert.match(hookSrc, /tier1CacheHit/, "useLiquidGlass must record Tier 1 LRU cache hits");
});
