// Phase F-1.5: createSliderController (the body of GlassSlider) in plain Node on a counted fake DOM.
//  - It paints the thumb, the loupe and the fill exactly as GlassSlider did: the same transforms,
//    opacities, fill widths and ghost-track offsets, to the same number of decimals.
//  - Value mapping keeps GlassSlider's rules: min/max/step sanitised, a press on the thumb keeps its
//    grab offset, a press on the track jumps there, past the ends the thumb rubber-bands, keys step.
//  - The loupe bakes through the glass controller on Tier 1/2; on Tier 0 the track and the loupe go
//    to the stage's bridge, and leave it on destroy.
//  - A host that renders (React) runs render(), layout() and update() where GlassSlider ran its
//    render, its layout effect and its effects, and disconnect() for StrictMode.
//  - GlassSlider's server markup is byte-identical to the markup it rendered before the extraction.
//  - G-F3 at unit level: 100 create/press/drag/destroy cycles leave every counted resource at its baseline.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { installFakeDom } from "./helpers/fake-dom.mjs";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const distBuilt = existsSync(path.join(pkgRoot, "dist/index.js"));
const SSR_FIXTURE = path.join(pkgRoot, "tests/fixtures/slider-ssr.json");

const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const SAFARI_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 16_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1";
const SVG_NS = "http://www.w3.org/2000/svg";

// GlassSlider's server markup, before the fake DOM exists (React's server renderer needs no DOM).
const HOME = { kind: "path", d: "M3 11 12 3l9 8v10H3z" };
const HOME_FILLED = { kind: "path", d: "M3 11 12 3l9 8v10H3z", mode: "fill" };
function sliderSsrMatrix() {
  const require = createRequire(import.meta.url);
  const React = require("react");
  const { renderToString } = require("react-dom/server");
  const lib = require(path.join(pkgRoot, "dist/index.cjs"));
  const h = React.createElement;
  const noop = () => {};
  const cases = {
    "bare 0.62": { value: 0.62, onValueChange: noop },
    "range step label class style": {
      value: 35,
      min: 10,
      max: 60,
      step: 5,
      "aria-label": "Volume",
      className: "x",
      style: { margin: 3 },
      onValueChange: noop,
    },
    disabled: { value: 0.3, disabled: true, onValueChange: noop },
    "min === max": { value: 50, min: 10, max: 10, onValueChange: noop },
    "NaN value": { value: Number.NaN, min: 0, max: 1, onValueChange: noop },
    "out of range": { value: 7, onValueChange: noop },
    "svg-content engine (ghost track)": { value: 0.4, engine: "svg-content", onValueChange: noop },
    "frost engine": { value: 0.4, engine: "frost", onValueChange: noop },
    "decorative icons": { value: 0.5, minIcon: HOME, maxIcon: HOME_FILLED, className: "x", style: { margin: 3 }, onValueChange: noop },
    "icon buttons": {
      value: 0.5,
      "aria-label": "Volume",
      minIcon: HOME,
      maxIcon: HOME,
      onMinIconClick: noop,
      onMaxIconClick: noop,
      maxIconLabel: "Loudest",
      disabled: true,
      onValueChange: noop,
    },
    "min icon only": { value: 0.1, minIcon: HOME, onValueChange: noop },
  };
  const out = {};
  for (const [name, props] of Object.entries(cases)) {
    out[`stage: ${name}`] = renderToString(
      h(lib.GlassStage, { variant: "regular" }, h(lib.GlassStage.Chrome, null, h(lib.GlassSlider, props))),
    );
    out[`no stage: ${name}`] = renderToString(h(lib.GlassSlider, props));
  }
  return out;
}
const ssrBefore = distBuilt ? sliderSsrMatrix() : null;

const dom = installFakeDom({ userAgent: CHROME_UA, chromium: true });
const load = async (rel) => import(pathToFileURL(path.join(pkgRoot, rel)).href);
const controllers = distBuilt ? await load("dist/controllers/index.js") : null;
const hasSlider = typeof controllers?.createSliderController === "function";

const skipUnlessBuilt = (t) => {
  if (distBuilt) return false;
  t.skip("dist/ not built yet; run pnpm build:pkg first");
  return true;
};

function chromium() {
  dom.setUserAgent(CHROME_UA, { chromiumAttr: true });
}

function webkit() {
  dom.setUserAgent(SAFARI_UA, { chromiumAttr: false });
}

/** Makes `supportsHtmlInCanvasWebGL()` true: the fake canvas still returns no WebGL2 context. */
function withHicApis(fn) {
  const proto = globalThis.HTMLCanvasElement.prototype;
  const saved = globalThis.WebGL2RenderingContext;
  globalThis.WebGL2RenderingContext = function WebGL2RenderingContext() {};
  globalThis.WebGL2RenderingContext.prototype.texElementSubImage2D = () => {};
  proto.requestPaint = () => {};
  proto.updateElementGeometry = () => {};
  proto.getElementImageDefaultSize = () => ({ width: 0, height: 0 });
  const restore = () => {
    delete proto.requestPaint;
    delete proto.updateElementGeometry;
    delete proto.getElementImageDefaultSize;
    if (saved === undefined) delete globalThis.WebGL2RenderingContext;
    else globalThis.WebGL2RenderingContext = saved;
  };
  return Promise.resolve()
    .then(fn)
    .finally(restore);
}

const make = (tag, className) => {
  const el = dom.document.createElement(tag);
  el.className = className;
  return el;
};

/** GlassStage's markup (no Tier 0 canvas) and its controller. */
function mountStage(options = { engine: "auto" }) {
  const host = make("div", "lgw-stage");
  const svg = dom.document.createElementNS(SVG_NS, "svg");
  svg.className = "lgw-svg-host";
  host.append(svg);
  dom.document.body.append(host);
  const stage = controllers.createStageController(host, options, { svgHost: svg });
  return { host, svg, stage };
}

// The track's left edge in viewport px: the thumb centre is TRACK_X + cx.
const TRACK_X = 100;

/** GlassSlider's markup (the ghost track always present; the controller writes it only on the content path). */
function sliderMarkup(parent) {
  const root = make("div", "lgw-slider");
  root.box = { x: TRACK_X, y: 46, width: 156, height: 28, radius: 0 };
  root.setPointerCapture = (id) => {
    root.captured = id;
  };
  const track = make("div", "lgw-slider__track");
  track.box = { x: TRACK_X, y: 57, width: 156, height: 6, radius: 3 };
  const fill = make("div", "lgw-slider__fill");
  track.append(fill);
  const thumb = make("div", "lgw-slider__thumb");
  const loupe = make("div", "lgw-glass-surface lgw-slider__loupe");
  loupe.box = { x: 155, y: 44, width: 46, height: 32, radius: 16 };
  const loupeGlow = make("span", "lgw-touch-glow");
  const clip = make("div", "lgw-slider__content-clip");
  const ghostTrack = make("div", "lgw-slider__ghost-track");
  const ghostFill = make("div", "lgw-slider__fill");
  ghostTrack.append(ghostFill);
  clip.append(ghostTrack);
  loupe.append(loupeGlow, clip);
  root.append(track, thumb, loupe);
  parent.append(root);
  return { root, track, fill, thumb, loupe, loupeGlow, ghostTrack, ghostFill };
}

// A 60 Hz frame clock: motion times springs from each frame's timestamp.
const realNow = performance.now.bind(performance);
let clockSkew = 0;
performance.now = () => realNow() + clockSkew;
function frames(n = 1) {
  for (let i = 0; i < n; i++) {
    clockSkew += 1000 / 60;
    dom.frames(1);
  }
}

async function settleAll() {
  for (let i = 0; i < 4; i++) {
    await dom.settle();
    frames(1);
    dom.timers();
  }
  await dom.settle();
}

function drainFrames(cap = 2000) {
  for (let i = 0; i < cap && dom.resources().rafHandles > 0; i++) frames(1);
}

const press = (cx, pointerId = 1) => ({ clientX: TRACK_X + cx, clientY: 60, pointerId, button: 0 });
const key = (k, shiftKey = false) => {
  const e = { key: k, shiftKey, prevented: false };
  e.preventDefault = () => {
    e.prevented = true;
  };
  return e;
};

// GlassSlider's geometry: thumb centre 16..140 px on a 156 px track; the loupe rests at 32/46 x 20/32.
const loupeAt = (cx) => `translate3d(${cx.toFixed(2)}px, 0, 0) scale(0.6957, 0.6250)`;
const thumbAt = (cx) => `translate3d(${cx.toFixed(2)}px, 0, 0) scale(1.0000, 1.0000)`;
const cxOf = (el) => Number(/translate3d\((-?[\d.]+)px/.exec(el.style.transform)[1]);

test("./controllers exports createSliderController", (t) => {
  if (skipUnlessBuilt(t)) return;
  assert.equal(typeof controllers.createSliderController, "function");
});

test("GlassSlider's server markup is byte-identical to its markup before the extraction", (t) => {
  if (skipUnlessBuilt(t)) return;
  if (process.env.LGW_WRITE_SLIDER_SSR === "1") writeFileSync(SSR_FIXTURE, `${JSON.stringify(ssrBefore, null, 2)}\n`);
  const expected = JSON.parse(readFileSync(SSR_FIXTURE, "utf8"));
  assert.deepEqual(Object.keys(ssrBefore), Object.keys(expected));
  for (const name of Object.keys(expected)) assert.equal(ssrBefore[name], expected[name], name);
});

test("slider (vanilla, Tier 1): paints GlassSlider's rest pose, bakes the loupe, keys step the value", async (t) => {
  if (skipUnlessBuilt(t) || !hasSlider) return assert.ok(hasSlider, "createSliderController exists");
  chromium();
  const before = dom.resources();
  const { host, svg, stage } = mountStage();
  await dom.settle();
  const n = sliderMarkup(host);
  const calls = [];
  const s = controllers.createSliderController(n, stage, { value: 0.5, onValueChange: (v) => calls.push(v) });
  assert.equal(s.el, n.root);
  assert.equal(n.loupe.style.transform, loupeAt(78), "the loupe rests at the value's centre, thumb-sized");
  assert.equal(n.loupe.style.opacity, "0.000");
  assert.equal(n.thumb.style.transform, thumbAt(78));
  assert.equal(n.thumb.style.opacity, "1.000");
  assert.equal(n.fill.style.width, "50.00%");
  assert.equal(n.ghostTrack.style.marginLeft, undefined, "Tier 1: no content path, the ghost is never written");
  await settleAll();
  const diag = s.getDiagnostics();
  assert.equal(diag.useHic, false);
  assert.equal(diag.useContentPath, false);
  assert.equal(diag.min, 0);
  assert.equal(diag.max, 1);
  assert.equal(diag.value, 0.5);
  assert.equal(diag.normalized, 0.5);
  assert.equal(diag.valueNow, 0.5);
  assert.equal(diag.valueText, "50%");
  assert.ok(diag.glass, "the loupe's glass baked");
  assert.equal(svg.children.length > 0, true, "the loupe's filter lives in the stage's SVG host");

  for (const [k, shift, want] of [
    ["ArrowRight", false, 0.55],
    ["ArrowUp", true, 0.6],
    ["ArrowLeft", false, 0.45],
    ["ArrowDown", true, 0.4],
    ["PageUp", false, 0.65],
    ["PageDown", false, 0.35],
    ["Home", false, 0],
    ["End", false, 1],
  ]) {
    const e = key(k, shift);
    s.keyDown(e);
    assert.equal(e.prevented, true, `${k} is handled`);
    assert.equal(calls.at(-1), want, `${k}${shift ? "+Shift" : ""} asks for ${want}`);
  }
  const other = key("a");
  s.keyDown(other);
  assert.equal(other.prevented, false, "other keys pass through");
  assert.equal(calls.length, 8);

  s.update({ value: 0.75 });
  assert.ok(dom.resources().rafHandles > 0, "a keyboard step moves the thumb on a spring");
  frames(4);
  assert.equal(n.loupe.style.opacity, "0.000", "keyboard: snappy, no loupe");
  drainFrames();
  assert.equal(n.loupe.style.transform, loupeAt(109));
  assert.equal(n.thumb.style.transform, thumbAt(109));
  assert.equal(n.fill.style.width, "75.00%");
  assert.equal(s.getDiagnostics().valueText, "75%");

  s.iconClick("min");
  s.iconClick("max");
  assert.deepEqual(calls.slice(-2), [0, 1], "the icon buttons ask for min and max");

  s.update({ disabled: true });
  s.keyDown(key("End"));
  s.pointerDown(press(30));
  assert.equal(calls.length, 10, "disabled: keys and presses do nothing");
  assert.equal(s.getDiagnostics().pressed, false);

  s.destroy();
  stage.destroy();
  assert.equal(svg.children.length, 0, "every filter is removed");
  assert.deepEqual({ ...dom.resources(), glContexts: 0 }, { ...before, glContexts: 0 }, "destroy() releases everything");
  host.remove();
});

test("slider value mapping: min/max/step are sanitised, emitted values snap to the step", async (t) => {
  if (skipUnlessBuilt(t) || !hasSlider) return assert.ok(hasSlider, "createSliderController exists");
  chromium();
  const { host, stage } = mountStage();
  await dom.settle();
  const n = sliderMarkup(host);
  const calls = [];
  const s = controllers.createSliderController(n, stage, {
    value: 35,
    min: 10,
    max: 60,
    step: 5,
    onValueChange: (v) => calls.push(v),
  });
  assert.equal(n.fill.style.width, "50.00%", "35 in [10, 60] is half way");
  const d = s.getDiagnostics();
  assert.deepEqual([d.min, d.max, d.value, d.valueNow, d.valueText], [10, 60, 35, 35, "50%"]);
  s.keyDown(key("ArrowRight"));
  assert.equal(calls.at(-1), 40, "a key moves one step (5 of 50)");
  s.keyDown(key("ArrowRight", true));
  assert.equal(calls.at(-1), 45, "Shift moves two");
  s.iconClick("min");
  assert.equal(calls.at(-1), 10);
  s.iconClick("max");
  assert.equal(calls.at(-1), 60);

  s.pointerDown(press(16 + 124 * 0.33, 3));
  assert.equal(calls.at(-1), 25, "a track press at 33% snaps to the 5-step (26.5 -> 25)");
  s.pointerUp(press(16 + 124 * 0.33, 3));

  for (const [opts, want] of [
    [{ value: 50, min: 10, max: 10 }, [10, 10, 10, 0, "0%"]],
    [{ value: Number.NaN, min: 0, max: 1 }, [0, 1, 0, 0, "0%"]],
    [{ value: 7, min: 0, max: 1 }, [0, 1, 1, 1, "100%"]],
    [{ value: 0.123456, min: Number.NaN, max: Infinity }, [0, 0, 0, 0, "0%"]],
  ]) {
    s.update({ ...opts, step: undefined });
    const g = s.getDiagnostics();
    assert.deepEqual([g.min, g.max, g.value, g.normalized, g.valueText], want, JSON.stringify(opts));
  }
  s.destroy();
  stage.destroy();
  host.remove();
});

test("slider drag: a thumb press keeps its grab offset, the track follows, the ends rubber-band", async (t) => {
  if (skipUnlessBuilt(t) || !hasSlider) return assert.ok(hasSlider, "createSliderController exists");
  chromium();
  const { host, stage } = mountStage();
  await dom.settle();
  const n = sliderMarkup(host);
  const calls = [];
  const s = controllers.createSliderController(n, stage, { value: 0.5, onValueChange: (v) => calls.push(v) });
  await settleAll();
  drainFrames();
  const idle = dom.resources();

  s.pointerDown(press(82, 7));
  assert.equal(n.root.captured, 7, "the press captures its pointer on the slider");
  assert.equal(n.thumb.style.transform, thumbAt(78), "a press 4 px off the thumb centre keeps the thumb still");
  assert.deepEqual(calls, [0.5], "the press reports the value under the thumb");
  await dom.settle();
  assert.equal(s.getDiagnostics().pressed, true);
  frames(10);
  assert.ok(s.getDiagnostics().lift > 0.3, "the press lifts the loupe on the loupeLift spring");
  assert.ok(Number(n.loupe.style.opacity) > 0, "the lifted loupe shows");
  s.pointerMove(press(100, 8));
  assert.equal(calls.length, 1, "another pointer does not drag");
  frames(1);
  s.pointerMove(press(113, 7));
  assert.equal(cxOf(n.loupe), 109, "the thumb follows with the 4 px grab offset");
  assert.equal(n.fill.style.width, "75.00%");
  assert.equal(calls.at(-1), 0.75);
  frames(1);
  s.pointerMove(press(190, 7));
  const cx = cxOf(n.loupe);
  assert.ok(cx > 140 && cx < 170, `past the end the thumb rubber-bands (${cx})`);
  assert.equal(n.fill.style.width, "100.00%");
  assert.equal(calls.at(-1), 1);
  assert.ok(s.getDiagnostics().stretchX > 1, "drag velocity stretches the bead");

  s.pointerUp(press(190, 7));
  await dom.settle();
  assert.equal(s.getDiagnostics().pressed, false);
  s.update({ value: 1 });
  drainFrames();
  assert.equal(n.loupe.style.transform, loupeAt(140), "the thumb settles at the end");
  assert.equal(n.loupe.style.opacity, "0.000");
  dom.timers();
  assert.deepEqual({ ...dom.resources(), glContexts: 0 }, { ...idle, glContexts: 0 }, "springs and the stretch rAF settled");

  s.pointerDown(press(30, 9));
  assert.equal(cxOf(n.thumb), 30, "a press on the track, away from the thumb, jumps there");
  assert.equal(calls.at(-1), Number(((30 - 16) / 124).toFixed(6)));
  s.pointerCancel(press(30, 9));
  s.pointerMove(press(60, 9));
  assert.equal(cxOf(n.thumb), 30, "after cancel the pointer no longer drags");
  s.pointerDown({ ...press(30, 10), button: 2 });
  assert.equal(n.root.captured, 9, "only the primary button presses");
  s.destroy();
  stage.destroy();
  host.remove();
});

test("slider on Tier 2 WebKit: the content path offsets the ghost track inside the loupe", async (t) => {
  if (skipUnlessBuilt(t) || !hasSlider) return assert.ok(hasSlider, "createSliderController exists");
  webkit();
  const { host, stage } = mountStage();
  await dom.settle();
  assert.equal(stage.getDiagnostics().tier, "svg-content");
  const n = sliderMarkup(host);
  const s = controllers.createSliderController(n, stage, { value: 0.5, onValueChange() {} });
  assert.equal(s.getDiagnostics().useContentPath, true);
  assert.equal(n.ghostTrack.style.marginLeft, "-55.00px", "ghost track: -(78 - 46 / 2) px");
  assert.equal(n.ghostTrack.style.marginTop, "13.00px", "ghost track: (32 - 6) / 2 px");
  assert.equal(n.ghostFill.style.width, "50.00%");
  s.update({ value: 1 });
  drainFrames();
  assert.equal(n.ghostTrack.style.marginLeft, "-117.00px");
  assert.equal(n.ghostFill.style.width, "100.00%");
  s.destroy();
  stage.destroy();
  host.remove();
  chromium();
});

test("slider on Tier 0: the track and the loupe go to the stage's bridge and leave it on destroy", async (t) => {
  if (skipUnlessBuilt(t) || !hasSlider) return assert.ok(hasSlider, "createSliderController exists");
  chromium();
  await withHicApis(async () => {
    const before = dom.resources();
    const { host, stage } = mountStage({ engine: "html-in-canvas" });
    await dom.settle();
    assert.equal(stage.getDiagnostics().tier, "html-in-canvas");
    const n = sliderMarkup(host);
    const stageResize = dom.resources().windowListeners["resize|false"] ?? 0;
    const s = controllers.createSliderController(n, stage, { value: 0.25, onValueChange() {} }, { instanceId: ":r3:" });
    await settleAll();
    const [track] = stage.bridge.getSurfaces();
    assert.equal(stage.bridge.getSurfaces().length, 1);
    assert.equal(track.kind, "slider-track");
    assert.equal(track.w, 156);
    assert.equal(track.h, 6);
    assert.equal(track.radius, 3);
    assert.equal(track.cx, TRACK_X + 78);
    assert.equal(track.cy, 60);
    assert.equal(track.knobCx, TRACK_X + 47, "knob at the value's centre, in viewport px");
    assert.equal(track.fill, 0.25);
    const [loupe] = stage.bridge.getLoupes();
    assert.equal(stage.bridge.getLoupes().length, 1);
    assert.equal(loupe.nativeW, 46);
    assert.equal(loupe.nativeH, 32);
    assert.equal(loupe.alpha, 0);
    assert.equal(loupe.pressGain, 1.12, "the slider's loupe gains the press optical gain");
    assert.equal(s.getDiagnostics().glass, null, "no SVG bake on Tier 0");
    assert.equal(dom.resources().windowListeners["resize|false"] - stageResize, 1, "Tier 0 re-paints on resize");
    s.destroy();
    assert.equal(stage.bridge.getSurfaces().length, 0);
    assert.equal(stage.bridge.getLoupes().length, 0);
    stage.destroy();
    assert.deepEqual({ ...dom.resources(), glContexts: 0 }, { ...before, glContexts: 0 });
    host.remove();
  });
});

test("slider under Reduce Motion: no lift, the thumb still moves on the snappy spring", async (t) => {
  if (skipUnlessBuilt(t) || !hasSlider) return assert.ok(hasSlider, "createSliderController exists");
  chromium();
  dom.setMedia("(prefers-reduced-motion: reduce)", true);
  const { host, stage } = mountStage();
  await dom.settle();
  assert.equal(stage.getDiagnostics().reducedMotion, true);
  const n = sliderMarkup(host);
  const s = controllers.createSliderController(n, stage, { value: 0, onValueChange() {} });
  await settleAll();
  drainFrames();
  const idle = dom.resources().rafHandles;
  s.pointerDown(press(16));
  assert.equal(dom.resources().rafHandles, idle, "Reduce Motion: no lift spring");
  s.pointerUp(press(16));
  await dom.settle();
  drainFrames();
  s.update({ value: 1 });
  frames(3);
  assert.equal(n.loupe.style.opacity, "0.000", "Reduce Motion: the loupe never shows");
  assert.equal(n.thumb.style.opacity, "1.000");
  const mid = cxOf(n.thumb);
  assert.ok(mid > 16 && mid < 140, `the thumb moves, it does not jump (${mid})`);
  drainFrames();
  assert.equal(n.thumb.style.transform, thumbAt(140));
  s.destroy();
  stage.destroy();
  dom.setMedia("(prefers-reduced-motion: reduce)", false);
  host.remove();
});

test("slider (React host): render, layout and update split like GlassSlider; StrictMode re-runs effects", async (t) => {
  if (skipUnlessBuilt(t) || !hasSlider) return assert.ok(hasSlider, "createSliderController exists");
  chromium();
  const { host, svg, stage } = mountStage();
  await dom.settle();
  const stageView = stage.getDiagnostics();
  const n = sliderMarkup(host);
  drainFrames();
  const before = dom.resources();
  let flushes = 0;
  const opts = { value: 0.5, onValueChange() {}, stageView };
  const s = controllers.createSliderController(
    { ...n, root: () => n.root, loupe: () => n.loupe, track: () => n.track },
    stage,
    opts,
    { instanceId: ":r1:", idBase: ":r2:", hostRenders: true, requestFlush: () => flushes++ },
  );
  assert.deepEqual(dom.resources(), before, "creating while rendering touches nothing");
  assert.equal(n.loupe.style.transform, "", "...and paints nothing");
  const r1 = s.render(opts);
  assert.equal(r1.config, s.render(opts).config, "the config keeps its identity across equal renders");
  assert.notEqual(s.render({ ...opts, variant: "clear" }).config, r1.config);
  assert.equal(r1.useHic, false);
  assert.equal(r1.useContentPath, false);
  assert.equal(r1.frostOnly, false);
  assert.deepEqual([r1.min, r1.max, r1.value, r1.normalized, r1.valueNow, r1.valueText], [0, 1, 0.5, 0.5, 0.5, "50%"]);
  const r2 = s.render({ ...opts, value: 0.62 });
  assert.deepEqual([r2.valueNow, r2.valueText], [0.62, "62%"], "render() derives ARIA values from the props it is given");

  s.render(opts);
  s.layout(opts);
  assert.equal(n.loupe.style.transform, loupeAt(78), "the layout effect paints the rest pose");
  assert.equal(svg.children.length, 0, "...before any effect bakes");
  s.update(opts);
  s.render(opts);
  s.layout(opts);
  s.update(opts);
  assert.ok(flushes >= 1, "the glass measured itself and asked the host for a render");
  assert.equal(svg.children.length, 1, "the loupe's filter baked");

  s.pointerDown(press(78));
  assert.ok(flushes >= 2, "a press asks the host to render (pressed)");
  assert.equal(s.getDiagnostics().pressed, true);

  s.disconnect();
  assert.equal(svg.children.length, 0, "disconnect() destroys the glass and removes its filter");
  drainFrames();
  assert.deepEqual(dom.resources(), before, "disconnect() stops every spring and listener");
  n.loupe.style.transform = "";
  s.render(opts);
  s.layout(opts);
  assert.equal(n.loupe.style.transform, loupeAt(78), "after disconnect() the layout effect runs again");
  s.update(opts);
  s.render(opts);
  s.update(opts);
  assert.equal(svg.children.length, 1, "update() after disconnect() runs every effect again");
  s.destroy();
  assert.deepEqual(dom.resources(), before);
  stage.destroy();
  host.remove();
});

const MODES = [
  { name: "Tier 1 (Chromium svg-backdrop)", ua: chromium, options: { engine: "auto" } },
  { name: "Tier 2 forced (gpu-scene)", ua: chromium, options: { engine: "gpu-scene" } },
  { name: "Tier 2 WebKit (svg-content)", ua: webkit, options: { engine: "auto" } },
  { name: "Tier 0 (html-in-canvas bridge)", ua: chromium, options: { engine: "html-in-canvas" }, hic: true },
  { name: "rendering host, StrictMode double effects", ua: chromium, options: { engine: "auto" }, strict: true },
];

for (const mode of MODES) {
  test(`G-F3: 100 slider create/drag/destroy cycles leak nothing, ${mode.name}`, async (t) => {
    if (skipUnlessBuilt(t) || !hasSlider) return assert.ok(hasSlider, "createSliderController exists");
    mode.ua();
    const run = async () => {
      const cycle = async () => {
        const { host, svg, stage } = mountStage(mode.options);
        await dom.settle();
        const n = sliderMarkup(host);
        let value = 0.5;
        let s;
        const onValueChange = (v) => {
          value = v;
        };
        if (mode.strict) {
          const stageView = stage.getDiagnostics();
          const opts = { value, onValueChange, stageView };
          s = controllers.createSliderController(n, stage, opts, { hostRenders: true, requestFlush: () => {} });
          s.render(opts);
          s.layout(opts);
          s.update(opts);
          s.disconnect();
          s.layout(opts);
          s.update(opts);
        } else {
          s = controllers.createSliderController(n, stage, { value, onValueChange });
        }
        await settleAll();
        s.pointerDown(press(78));
        frames(3);
        s.pointerMove(press(90));
        frames(1);
        s.pointerMove(press(130));
        s.update({ value });
        s.pointerUp(press(130));
        s.update({ value });
        s.keyDown(key("ArrowLeft"));
        s.update({ value });
        frames(3);
        s.destroy();
        stage.destroy();
        drainFrames();
        dom.timers();
        assert.equal(svg.children.length, 0, "no filter stays in the stage's SVG host");
        host.remove();
      };
      await cycle();
      const baseline = dom.resources();
      await cycle();
      const perCycle = dom.resources().glContexts - baseline.glContexts;
      for (let i = 0; i < 99; i++) await cycle();
      const after = dom.resources();
      assert.deepEqual({ ...after, glContexts: 0 }, { ...baseline, glContexts: 0 });
      assert.equal(baseline.rafHandles, 0, "no animation frame stays scheduled");
      assert.equal(baseline.timeouts, 0, "no timer stays pending");
      assert.equal(after.glContexts - baseline.glContexts, perCycle * 100, "the same WebGL requests every cycle");
    };
    if (mode.hic) await withHicApis(run);
    else await run();
  });
}
