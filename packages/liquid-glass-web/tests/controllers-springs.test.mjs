// Phase F-1: L2 controllers animate with vanilla `motion` instead of `motion/react`. This proves the
// switch is pixel-neutral before any spring moves: every spring the library resolves, driven frame by
// frame on one manual clock, gives the same sampled curve from both entries (max delta 0).
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// motion's frame loop picks requestAnimationFrame when it loads, so install a manual one first.
const frames = [];
globalThis.requestAnimationFrame = (callback) => frames.push(callback);
globalThis.cancelAnimationFrame = () => {};
// motion checks `instanceof HTMLElement` / `SVGElement` before trying WAAPI on a value.
globalThis.HTMLElement ??= class {};
globalThis.SVGElement ??= class {};

const vanilla = await import("motion");
const react = await import("motion/react");
const { GLASS_SPRINGS, resolveGlassMotion } = await import(pathToFileURL(path.join(pkgRoot, "src/core/motion.ts")).href);

vanilla.MotionGlobalConfig.useManualTiming = true;
const FRAME_MS = 1000 / 60;
let clock = 0;

function runFrames(n) {
  for (let i = 0; i < n; i++) {
    clock += FRAME_MS;
    vanilla.frameData.timestamp = clock;
    for (const callback of frames.splice(0)) callback(clock);
  }
}

/**
 * Samples 60 frames of `animate(from, to, spring)`; a spring that settles early stops updating.
 * motion caches its clock until the next microtask, so each run starts after one.
 */
async function sampleCurve(animate, spring, from = 0, to = 100) {
  await new Promise((resolve) => setImmediate(resolve));
  const values = [];
  const controls = animate(from, to, { ...spring, onUpdate: (v) => values.push(v) });
  runFrames(60);
  controls.stop();
  runFrames(2);
  return values;
}

function everySpring() {
  const out = Object.entries(GLASS_SPRINGS).map(([name, spring]) => [`GLASS_SPRINGS.${name}`, spring]);
  for (const preset of ["snappy", "smooth", "bouncy"]) {
    for (const [name, spring] of Object.entries(resolveGlassMotion({ preset }).springs)) {
      out.push([`${preset}.${name}`, spring]);
    }
  }
  return out;
}

test("motion and motion/react share one frame clock in this harness", () => {
  assert.equal(vanilla.frameData, react.frameData);
});

test("vanilla motion animate draws the same spring curves as motion/react (60 frames, max delta 0)", async () => {
  const springs = everySpring();
  assert.ok(springs.length >= 20, `sampled ${springs.length} springs`);
  for (const [name, spring] of springs) {
    for (const [from, to] of [
      [0, 100],
      [1, 0.945],
      [-12, 40],
    ]) {
      const a = await sampleCurve(vanilla.animate, spring, from, to);
      const b = await sampleCurve(react.animate, spring, from, to);
      assert.ok(a.length >= 2, `${name} produced frames`);
      assert.equal(a.length, b.length, `${name} ${from}->${to}: same number of frames`);
      const maxDelta = Math.max(...a.map((v, i) => Math.abs(v - b[i])));
      assert.equal(maxDelta, 0, `${name} ${from}->${to}: max delta ${maxDelta}`);
    }
  }
});

// F-1.4: every spring GlassSwitch starts, with the exact options it passes: the five presets it
// reads, the tap flight and the release settle with the incoming velocity it adds, over its own
// ranges (thumb centre 21 <-> 43 px, lift 0 <-> 1, stretch back to 1, glow 0 <-> 1).
function switchSprings() {
  const out = [];
  const sets = [["default", resolveGlassMotion()]];
  for (const preset of ["snappy", "smooth", "bouncy"]) sets.push([preset, resolveGlassMotion({ preset })]);
  for (const [name, motion] of sets) {
    const s = motion.springs;
    out.push([`${name}.micro (touch glow)`, s.micro, [[0, 1], [1, 0], [0.4, 0]]]);
    out.push([`${name}.loupeLift (press)`, s.loupeLift, [[0, 1], [0.35, 1]]]);
    out.push([`${name}.loupeSettle (release)`, s.loupeSettle, [[1, 0], [0.6, 0]]]);
    out.push([`${name}.snappy (thumb, stretch)`, s.snappy, [[21, 43], [43, 21], [1.08, 1], [0.94, 1]]]);
    for (const velocity of [-900, -120, 120, 900]) {
      out.push([`${name}.snappy + velocity ${velocity} (tap flight)`, { ...s.snappy, velocity }, [[21, 43], [43, 21]]]);
      out.push([`${name}.interactive + velocity ${velocity} (drag release)`, { ...s.interactive, velocity }, [[47.5, 43], [30, 21], [30, 43]]]);
    }
  }
  return out;
}

test("GlassSwitch springs: vanilla motion matches motion/react on every switch spring (60 frames, max delta 0)", async () => {
  const springs = switchSprings();
  assert.equal(springs.length, 4 * (4 + 8), `sampled ${springs.length} switch springs`);
  for (const [name, spring, ranges] of springs) {
    for (const [from, to] of ranges) {
      const a = await sampleCurve(vanilla.animate, spring, from, to);
      const b = await sampleCurve(react.animate, spring, from, to);
      assert.ok(a.length >= 2, `${name} produced frames`);
      assert.equal(a.length, b.length, `${name} ${from}->${to}: same number of frames`);
      const maxDelta = Math.max(...a.map((v, i) => Math.abs(v - b[i])));
      assert.equal(maxDelta, 0, `${name} ${from}->${to}: max delta ${maxDelta}`);
    }
  }
});

// F-1.5: every spring GlassSlider starts, with the exact options it passes: the five presets it
// reads (the release settle without momentum is the plain interactive spring, unlike the switch),
// the release settle with the incoming velocity it adds, over its own ranges (thumb centre
// 16 <-> 140 px on a 156 px track, lift 0 <-> 1, stretch back to 1, glow 0 <-> 1).
function sliderSprings() {
  const out = [];
  const sets = [["default", resolveGlassMotion()]];
  for (const preset of ["snappy", "smooth", "bouncy"]) sets.push([preset, resolveGlassMotion({ preset })]);
  for (const [name, motion] of sets) {
    const s = motion.springs;
    out.push([`${name}.micro (touch glow)`, s.micro, [[0, 1], [1, 0], [0.6, 0]]]);
    out.push([`${name}.loupeLift (press)`, s.loupeLift, [[0, 1], [0.4, 1]]]);
    out.push([`${name}.loupeSettle (release)`, s.loupeSettle, [[1, 0], [0.55, 0]]]);
    out.push([`${name}.snappy (keyboard, Reduce Motion, stretch)`, s.snappy, [[78, 84.2], [16, 140], [140, 16], [1.08, 1], [0.94, 1]]]);
    out.push([`${name}.interactive (release settle)`, s.interactive, [[109, 78], [151.3, 140], [8.4, 16]]]);
    for (const velocity of [-2400, -120, 120, 2400]) {
      out.push([`${name}.interactive + velocity ${velocity} (drag release)`, { ...s.interactive, velocity }, [[109, 78], [151.3, 140], [8.4, 16]]]);
    }
  }
  return out;
}

test("GlassSlider springs: vanilla motion matches motion/react on every slider spring (60 frames, max delta 0)", async () => {
  const springs = sliderSprings();
  assert.equal(springs.length, 4 * (5 + 4), `sampled ${springs.length} slider springs`);
  for (const [name, spring, ranges] of springs) {
    for (const [from, to] of ranges) {
      const a = await sampleCurve(vanilla.animate, spring, from, to);
      const b = await sampleCurve(react.animate, spring, from, to);
      assert.ok(a.length >= 2, `${name} produced frames`);
      assert.equal(a.length, b.length, `${name} ${from}->${to}: same number of frames`);
      const maxDelta = Math.max(...a.map((v, i) => Math.abs(v - b[i])));
      assert.equal(maxDelta, 0, `${name} ${from}->${to}: max delta ${maxDelta}`);
    }
  }
});
