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

// F-1.6: every spring GlassOrb starts, with the exact options it passes: the touch glow and the
// press squash (micro), the release pull (interactive, back to 0 / 1), and the merge flight (morph,
// with the mid-flight velocity it hands over above 20 px/s), over its own ranges (offset -11 <-> 0,
// squash 1 <-> pressScale, pull back to rest, glow 0 <-> 1).
function orbSprings() {
  const out = [];
  const sets = [["default", resolveGlassMotion()]];
  for (const preset of ["snappy", "smooth", "bouncy"]) sets.push([preset, resolveGlassMotion({ preset })]);
  for (const [name, motion] of sets) {
    const s = motion.springs;
    out.push([`${name}.micro (orb glow, squash)`, s.micro, [[0, 1], [1, 0], [0.4, 0], [1, 0.945], [0.945, 1]]]);
    out.push([`${name}.interactive (orb pull release)`, s.interactive, [[6.5, 0], [-4.2, 0], [1.06, 1], [0.95, 1]]]);
    out.push([`${name}.morph (orb merge)`, s.morph, [[0, -11], [-11, 0], [-6, -20]]]);
    for (const velocity of [-400, -21, 21, 400]) {
      out.push([`${name}.morph + velocity ${velocity} (orb merge handoff)`, { ...s.morph, velocity }, [[-5.5, 0], [-5.5, -11]]]);
    }
  }
  return out;
}

test("GlassOrb springs: vanilla motion matches motion/react on every orb spring (60 frames, max delta 0)", async () => {
  const springs = orbSprings();
  assert.equal(springs.length, 4 * (3 + 4), `sampled ${springs.length} orb springs`);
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

// F-1.8: every spring GlassTabBar starts, with the exact options it passes: the five presets it reads,
// the tap flight and the momentum release with the incoming velocity it adds, over its own ranges
// (loupe centre between tab centres 48..300 px, tab width 72..120 px, lift 0 <-> 1, press gain
// 1 <-> 1.12, stretch back to 1, bar lean back to 0, the drag catch-up gap to 0, glow 0 <-> 1).
function tabBarSprings() {
  const out = [];
  const sets = [["default", resolveGlassMotion()]];
  for (const preset of ["snappy", "smooth", "bouncy"]) sets.push([preset, resolveGlassMotion({ preset })]);
  for (const [name, motion] of sets) {
    const s = motion.springs;
    out.push([`${name}.micro (bar touch glow)`, s.micro, [[0, 1], [1, 0], [0.4, 0]]]);
    out.push([`${name}.loupeLift (press, scrub lift)`, s.loupeLift, [[0, 1], [0.35, 1], [1, 1.12]]]);
    out.push([`${name}.loupeSettle (settle from lift)`, s.loupeSettle, [[1, 0], [1.12, 1], [132, 216]]]);
    out.push([
      `${name}.snappy (centre, width, stretch, catch-up)`,
      s.snappy,
      [[48, 300], [216, 132], [84, 96], [1.06, 1], [0.97, 1], [-13, 0]],
    ]);
    out.push([`${name}.interactive (bar lean)`, s.interactive, [[3.2, 0], [-2.4, 0]]]);
    for (const velocity of [-900, -120, 120, 900]) {
      out.push([`${name}.snappy + velocity ${velocity} (tap flight)`, { ...s.snappy, velocity }, [[48, 300], [216, 132]]]);
      out.push([`${name}.interactive + velocity ${velocity} (momentum release)`, { ...s.interactive, velocity }, [[260, 216], [140, 132], [300, 48]]]);
    }
  }
  return out;
}

test("GlassTabBar springs: vanilla motion matches motion/react on every tab bar spring (60 frames, max delta 0)", async () => {
  const springs = tabBarSprings();
  assert.equal(springs.length, 4 * (5 + 8), `sampled ${springs.length} tab bar springs`);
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

// F-1.7: every spring GlassButton starts, with the exact options it passes: the touch glow and the
// press scale on the micro spring, and the four pull channels back to rest on the interactive
// spring, over its own ranges (glow 0 <-> 1, scale 1 <-> the size's press scale, pull back to 0/1).
const buttonMotionModule = await import(pathToFileURL(path.join(pkgRoot, "src/core/motion.ts")).href);

function buttonSprings() {
  const out = [];
  const sets = [["default", resolveGlassMotion()]];
  for (const preset of ["snappy", "smooth", "bouncy"]) sets.push([preset, resolveGlassMotion({ preset })]);
  // Press scales of a small icon button, the default md capsule and a wide lg one.
  const pressScales = [
    [44, 44],
    [120, 46],
    [220, 56],
  ].map(([w, h]) => buttonMotionModule.glassDeformationForSize(w, h, true).pressScale);
  for (const [name, motion] of sets) {
    const s = motion.springs;
    out.push([`${name}.micro (touch glow)`, s.micro, [[0, 1], [1, 0], [0.4, 0]]]);
    out.push([`${name}.micro (press scale)`, s.micro, pressScales.flatMap((p) => [[1, p], [p, 1]])]);
    out.push([`${name}.interactive (pull back to rest)`, s.interactive, [[6.4, 0], [-3.1, 0], [1.0412, 1], [0.9733, 1]]]);
  }
  return out;
}

test("GlassButton springs: vanilla motion matches motion/react on every button spring (60 frames, max delta 0)", async () => {
  const springs = buttonSprings();
  assert.equal(springs.length, 4 * 3, `sampled ${springs.length} button springs`);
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
