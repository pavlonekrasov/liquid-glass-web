// Phase F-1.4: createSwitchController (the body of GlassSwitch) in plain Node on a counted fake DOM.
//  - It paints the thumb, the loupe and the track fill exactly as GlassSwitch did: the same
//    transforms, opacities and ghost-track offsets, to the same number of decimals.
//  - Click, keyboard and drag keep GlassSwitch's rules: a drag decides on release, and the click
//    that trails it is swallowed for 200 ms.
//  - The loupe bakes through the glass controller on Tier 1/2; on Tier 0 the track and the loupe go
//    to the stage's bridge, and leave it on destroy.
//  - A host that renders (React) runs render(), layout() and update() where GlassSwitch ran its
//    render, its layout effect and its effects, and disconnect() for StrictMode.
//  - G-F3 at unit level: 100 create/press/drag/destroy cycles leave every counted resource at its baseline.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import React from "react";
import { renderToString } from "react-dom/server";

import { installFakeDom } from "./helpers/fake-dom.mjs";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const distBuilt = existsSync(path.join(pkgRoot, "dist/index.js"));

const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const SAFARI_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 16_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1";
const SVG_NS = "http://www.w3.org/2000/svg";

const dom = installFakeDom({ userAgent: CHROME_UA, chromium: true });
const load = async (rel) => import(pathToFileURL(path.join(pkgRoot, rel)).href);
const controllers = distBuilt ? await load("dist/controllers/index.js") : null;
const lgw = distBuilt ? await load("dist/index.js") : null;
const hasSwitch = typeof controllers?.createSwitchController === "function";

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

/** GlassSwitch's markup (the ghost track always present; the controller writes it only on the content path). */
function switchMarkup(parent) {
  const root = make("button", "lgw-switch");
  root.box = { x: 100, y: 50, width: 64, height: 30, radius: 15 };
  root.setPointerCapture = (id) => {
    root.captured = id;
  };
  const track = make("span", "lgw-switch__track");
  const trackFill = make("span", "lgw-switch__track-fill");
  track.append(trackFill);
  const thumb = make("span", "lgw-switch__thumb");
  const loupe = make("div", "lgw-glass-surface lgw-switch__loupe");
  loupe.box = { x: 96, y: 46, width: 50, height: 38, radius: 19 };
  const loupeGlow = make("span", "lgw-touch-glow");
  const clip = make("div", "lgw-switch__content-clip");
  const ghostTrack = make("div", "lgw-switch__ghost-track");
  const ghostFill = make("span", "lgw-switch__track-fill");
  ghostTrack.append(ghostFill);
  clip.append(ghostTrack);
  loupe.append(loupeGlow, clip);
  root.append(track, thumb, loupe);
  parent.append(root);
  return { root, trackFill, thumb, loupe, loupeGlow, ghostTrack, ghostFill };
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

const press = (clientX, pointerId = 1) => ({ clientX, clientY: 65, pointerId, button: 0 });

// GlassSwitch's geometry: thumb centre 21 px off, 43 px on; the loupe rests at 36/50 x 24/38.
const REST_OFF = "translate3d(21.00px, 0, 0) scale(0.7200, 0.6316)";
const REST_ON = "translate3d(43.00px, 0, 0) scale(0.7200, 0.6316)";
const THUMB_OFF = "translate3d(21.00px, 0, 0) scale(1.0000, 1.0000)";
const THUMB_ON = "translate3d(43.00px, 0, 0) scale(1.0000, 1.0000)";

test("./controllers exports createSwitchController", (t) => {
  if (skipUnlessBuilt(t)) return;
  assert.equal(typeof controllers.createSwitchController, "function");
});

test("switch (vanilla, Tier 1): paints GlassSwitch's rest pose, bakes the loupe, a click asks to toggle", async (t) => {
  if (skipUnlessBuilt(t) || !hasSwitch) return assert.ok(hasSwitch, "createSwitchController exists");
  chromium();
  const before = dom.resources();
  const { host, svg, stage } = mountStage();
  await dom.settle();
  const n = switchMarkup(host);
  const calls = [];
  const sw = controllers.createSwitchController(n, stage, { checked: false, onCheckedChange: (v) => calls.push(v) });
  assert.equal(sw.el, n.root);
  assert.equal(n.loupe.style.transform, REST_OFF, "the loupe rests at the off centre, thumb-sized");
  assert.equal(n.loupe.style.opacity, "0.000");
  assert.equal(n.thumb.style.transform, THUMB_OFF);
  assert.equal(n.thumb.style.opacity, "1.000");
  assert.equal(n.trackFill.style.opacity, "0.000");
  assert.equal(n.ghostTrack.style.marginLeft, undefined, "Tier 1: no content path, the ghost is never written");
  await settleAll();
  const diag = sw.getDiagnostics();
  assert.equal(diag.useHic, false);
  assert.equal(diag.useContentPath, false);
  assert.ok(diag.glass, "the loupe's glass baked");
  assert.equal(svg.children.length > 0, true, "the loupe's filter lives in the stage's SVG host");

  sw.click();
  assert.deepEqual(calls, [true], "a click asks for the other state");
  sw.update({ checked: true });
  assert.ok(dom.resources().rafHandles > 0, "the thumb flies on a spring");
  frames(8);
  assert.ok(Number(n.loupe.style.opacity) > 0, "a tap flight lifts the loupe");
  drainFrames();
  assert.equal(n.loupe.style.transform, REST_ON);
  assert.equal(n.loupe.style.opacity, "0.000", "the loupe lands back in the thumb");
  assert.equal(n.thumb.style.transform, THUMB_ON);
  assert.equal(n.trackFill.style.opacity, "1.000");

  sw.update({ disabled: true });
  sw.click();
  sw.pointerDown(press(140));
  assert.deepEqual(calls, [true], "disabled: clicks and presses do nothing");
  assert.equal(sw.getDiagnostics().pressed, false);

  sw.destroy();
  stage.destroy();
  assert.equal(svg.children.length, 0, "every filter is removed");
  assert.deepEqual({ ...dom.resources(), glContexts: 0 }, { ...before, glContexts: 0 }, "destroy() releases everything");
  host.remove();
});

test("switch drag: the thumb follows the pointer, release decides, the trailing click is swallowed", async (t) => {
  if (skipUnlessBuilt(t) || !hasSwitch) return assert.ok(hasSwitch, "createSwitchController exists");
  chromium();
  const { host, stage } = mountStage();
  await dom.settle();
  const n = switchMarkup(host);
  const calls = [];
  const sw = controllers.createSwitchController(n, stage, { checked: false, onCheckedChange: (v) => calls.push(v) });
  await settleAll();
  drainFrames();
  const idle = dom.resources();

  sw.pointerDown(press(121, 7));
  assert.equal(n.root.captured, 7, "the press captures its pointer on the switch");
  await dom.settle();
  assert.equal(sw.getDiagnostics().pressed, true);
  frames(10);
  assert.ok(sw.getDiagnostics().lift > 0.3, "the press lifts the loupe on the loupeLift spring");
  sw.pointerMove({ ...press(122, 8) });
  assert.match(n.thumb.style.transform, /^translate3d\(21\.00px/, "another pointer does not drag");
  sw.pointerMove(press(123, 7));
  assert.match(n.thumb.style.transform, /^translate3d\(21\.00px/, "under 3 px the thumb stays");
  frames(1);
  sw.pointerMove(press(136, 7));
  assert.match(n.loupe.style.transform, /^translate3d\(36\.00px/, "past 3 px the thumb follows the pointer");
  assert.equal(n.trackFill.style.opacity, (15 / 22).toFixed(3));
  frames(1);
  sw.pointerMove(press(160, 7));
  const cx = Number(/translate3d\(([\d.]+)px/.exec(n.loupe.style.transform)[1]);
  assert.ok(cx > 43 && cx < 60, `past the end the thumb rubber-bands (${cx})`);
  assert.ok(sw.getDiagnostics().stretchX > 1, "drag velocity stretches the droplet");

  sw.pointerUp(press(160, 7));
  assert.deepEqual(calls, [true], "release past the middle asks for on");
  await dom.settle();
  assert.equal(sw.getDiagnostics().pressed, false);
  sw.click();
  assert.deepEqual(calls, [true], "the click that trails a drag is swallowed");
  sw.update({ checked: true });
  drainFrames();
  assert.equal(n.loupe.style.transform, REST_ON, "the thumb settles on");
  assert.equal(n.loupe.style.opacity, "0.000");
  dom.timers();
  assert.deepEqual({ ...dom.resources(), glContexts: 0 }, { ...idle, glContexts: 0 }, "springs settled and the 200 ms timer ran");

  sw.keyDown({ key: " " });
  sw.click();
  assert.deepEqual(calls, [true, false], "keyboard Space then click toggles");

  sw.pointerDown(press(140, 9));
  sw.pointerCancel(press(140, 9));
  assert.deepEqual(calls, [true, false], "a press without a drag decides nothing on release");
  sw.destroy();
  stage.destroy();
  host.remove();
});

test("switch on Tier 2 WebKit: the content path offsets the ghost track inside the loupe", async (t) => {
  if (skipUnlessBuilt(t) || !hasSwitch) return assert.ok(hasSwitch, "createSwitchController exists");
  webkit();
  const { host, stage } = mountStage();
  await dom.settle();
  assert.equal(stage.getDiagnostics().tier, "svg-content");
  const n = switchMarkup(host);
  const sw = controllers.createSwitchController(n, stage, { checked: false, onCheckedChange() {} });
  assert.equal(sw.getDiagnostics().useContentPath, true);
  assert.equal(n.ghostTrack.style.marginLeft, "4.00px", "ghost track: -(21 - 50 / 2) px");
  assert.equal(n.ghostTrack.style.marginTop, "4.00px", "ghost track: (38 - 30) / 2 px");
  assert.equal(n.ghostFill.style.opacity, "0.000");
  sw.update({ checked: true });
  drainFrames();
  assert.equal(n.ghostTrack.style.marginLeft, "-18.00px");
  assert.equal(n.ghostFill.style.opacity, "1.000");
  sw.destroy();
  stage.destroy();
  host.remove();
  chromium();
});

test("switch on Tier 0: the track and the loupe go to the stage's bridge and leave it on destroy", async (t) => {
  if (skipUnlessBuilt(t) || !hasSwitch) return assert.ok(hasSwitch, "createSwitchController exists");
  chromium();
  await withHicApis(async () => {
    const before = dom.resources();
    const { host, stage } = mountStage({ engine: "html-in-canvas" });
    await dom.settle();
    assert.equal(stage.getDiagnostics().tier, "html-in-canvas");
    const n = switchMarkup(host);
    const stageResize = dom.resources().windowListeners["resize|false"] ?? 0;
    const sw = controllers.createSwitchController(n, stage, { checked: true, onCheckedChange() {} }, { instanceId: ":r3:" });
    await settleAll();
    const [track] = stage.bridge.getSurfaces();
    assert.equal(stage.bridge.getSurfaces().length, 1);
    assert.equal(track.kind, "switch-track");
    assert.equal(track.w, 64);
    assert.equal(track.h, 30);
    assert.equal(track.cx, 132);
    assert.equal(track.knobCx, 143, "knob at the on centre, in viewport px");
    assert.equal(track.fill, 1);
    const [loupe] = stage.bridge.getLoupes();
    assert.equal(stage.bridge.getLoupes().length, 1);
    assert.equal(loupe.nativeW, 50);
    assert.equal(loupe.nativeH, 38);
    assert.equal(loupe.alpha, 0);
    assert.equal(sw.getDiagnostics().glass, null, "no SVG bake on Tier 0");
    assert.equal(dom.resources().windowListeners["resize|false"] - stageResize, 1, "Tier 0 re-paints on resize");
    sw.destroy();
    assert.equal(stage.bridge.getSurfaces().length, 0);
    assert.equal(stage.bridge.getLoupes().length, 0);
    stage.destroy();
    assert.deepEqual({ ...dom.resources(), glContexts: 0 }, { ...before, glContexts: 0 });
    host.remove();
  });
});

test("switch under Reduce Motion: no lift, the thumb still moves on the snappy spring", async (t) => {
  if (skipUnlessBuilt(t) || !hasSwitch) return assert.ok(hasSwitch, "createSwitchController exists");
  chromium();
  dom.setMedia("(prefers-reduced-motion: reduce)", true);
  const { host, stage } = mountStage();
  await dom.settle();
  assert.equal(stage.getDiagnostics().reducedMotion, true);
  const n = switchMarkup(host);
  const sw = controllers.createSwitchController(n, stage, { checked: false, onCheckedChange() {} });
  await settleAll();
  drainFrames();
  const idle = dom.resources().rafHandles;
  sw.pointerDown(press(121));
  assert.equal(dom.resources().rafHandles, idle, "Reduce Motion: no lift spring");
  sw.pointerUp(press(121));
  await dom.settle();
  sw.update({ checked: true });
  frames(3);
  assert.equal(n.loupe.style.opacity, "0.000", "Reduce Motion: the loupe never shows");
  assert.equal(n.thumb.style.opacity, "1.000");
  const mid = Number(/translate3d\(([\d.]+)px/.exec(n.thumb.style.transform)[1]);
  assert.ok(mid > 21 && mid < 43, `the thumb moves, it does not jump (${mid})`);
  drainFrames();
  assert.equal(n.thumb.style.transform, THUMB_ON);
  sw.destroy();
  stage.destroy();
  dom.setMedia("(prefers-reduced-motion: reduce)", false);
  host.remove();
});

test("switch (React host): render, layout and update split like GlassSwitch; StrictMode re-runs effects", async (t) => {
  if (skipUnlessBuilt(t) || !hasSwitch) return assert.ok(hasSwitch, "createSwitchController exists");
  chromium();
  const { host, svg, stage } = mountStage();
  await dom.settle();
  const stageView = stage.getDiagnostics();
  const n = switchMarkup(host);
  drainFrames();
  const before = dom.resources();
  let flushes = 0;
  const opts = { checked: false, onCheckedChange() {}, stageView };
  const sw = controllers.createSwitchController(
    { ...n, root: () => n.root, loupe: () => n.loupe },
    stage,
    opts,
    { instanceId: ":r1:", idBase: ":r2:", hostRenders: true, requestFlush: () => flushes++ },
  );
  assert.deepEqual(dom.resources(), before, "creating while rendering touches nothing");
  assert.equal(n.loupe.style.transform, "", "...and paints nothing");
  const r1 = sw.render(opts);
  assert.equal(r1.config, sw.render(opts).config, "the config keeps its identity across equal renders");
  assert.notEqual(sw.render({ ...opts, variant: "clear" }).config, r1.config);
  assert.equal(r1.useHic, false);
  assert.equal(r1.useContentPath, false);
  assert.equal(r1.frostOnly, false);

  sw.render(opts);
  sw.layout(opts);
  assert.equal(n.loupe.style.transform, REST_OFF, "the layout effect paints the rest pose");
  assert.equal(svg.children.length, 0, "...before any effect bakes");
  sw.update(opts);
  sw.render(opts);
  sw.layout(opts);
  sw.update(opts);
  assert.ok(flushes >= 1, "the glass measured itself and asked the host for a render");
  assert.equal(svg.children.length, 1, "the loupe's filter baked");

  sw.pointerDown(press(121));
  assert.ok(flushes >= 2, "a press asks the host to render (pressed)");
  assert.equal(sw.getDiagnostics().pressed, true);

  sw.disconnect();
  assert.equal(svg.children.length, 0, "disconnect() destroys the glass and removes its filter");
  drainFrames();
  assert.deepEqual(dom.resources(), before, "disconnect() stops every spring and listener");
  n.loupe.style.transform = "";
  sw.render(opts);
  sw.layout(opts);
  assert.equal(n.loupe.style.transform, REST_OFF, "after disconnect() the layout effect runs again");
  sw.update(opts);
  sw.render(opts);
  sw.update(opts);
  assert.equal(svg.children.length, 1, "update() after disconnect() runs every effect again");
  sw.destroy();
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
  test(`G-F3: 100 switch create/drag/destroy cycles leak nothing, ${mode.name}`, async (t) => {
    if (skipUnlessBuilt(t) || !hasSwitch) return assert.ok(hasSwitch, "createSwitchController exists");
    mode.ua();
    const run = async () => {
      const cycle = async () => {
        const { host, svg, stage } = mountStage(mode.options);
        await dom.settle();
        const n = switchMarkup(host);
        let checked = false;
        let sw;
        const onCheckedChange = (v) => {
          checked = v;
        };
        if (mode.strict) {
          const stageView = stage.getDiagnostics();
          const opts = { checked, onCheckedChange, stageView };
          sw = controllers.createSwitchController(n, stage, opts, { hostRenders: true, requestFlush: () => {} });
          sw.render(opts);
          sw.layout(opts);
          sw.update(opts);
          sw.disconnect();
          sw.layout(opts);
          sw.update(opts);
        } else {
          sw = controllers.createSwitchController(n, stage, { checked, onCheckedChange });
        }
        await settleAll();
        sw.pointerDown(press(121));
        frames(3);
        sw.pointerMove(press(130));
        frames(1);
        sw.pointerMove(press(150));
        sw.pointerUp(press(150));
        sw.update({ checked });
        frames(3);
        sw.destroy();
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
      assert.equal(baseline.timeouts, 0, "no suppress timer stays pending");
      assert.equal(after.glContexts - baseline.glContexts, perCycle * 100, "the same WebGL requests every cycle");
    };
    if (mode.hic) await withHicApis(run);
    else await run();
  });
}

test("GlassSwitch React form ergonomics: name/value sibling hidden input, uncontrolled defaultChecked, id and aria-labelledby", (t) => {
  if (skipUnlessBuilt(t)) return;
  const h = React.createElement;
  const { GlassSwitch } = lgw;

  // Without `name`, zero extra nodes (byte-identical to bare <button>).
  const bare = renderToString(h(GlassSwitch, { checked: true, onCheckedChange: () => {} }));
  assert.ok(bare.startsWith("<button ") && bare.endsWith("</button>"), "bare switch renders single button");
  assert.equal(bare.includes("<input"), false, "no hidden input when name omitted");

  // With `name`, checked + enabled renders sibling hidden <input> after </button> (valid HTML).
  const namedOn = renderToString(
    h(GlassSwitch, { checked: true, onCheckedChange: () => {}, name: "wifi", value: "yes" }),
  );
  assert.match(
    namedOn,
    /<\/button><input type="hidden" name="wifi" value="yes"\/>$/,
    "hidden input sits outside button as a sibling",
  );

  // Unchecked or disabled omits the hidden input (matches native checkbox FormData).
  const namedOff = renderToString(
    h(GlassSwitch, { checked: false, onCheckedChange: () => {}, name: "wifi", value: "yes" }),
  );
  assert.equal(namedOff.includes("<input"), false, "unchecked switch omits hidden input");

  const namedDisabled = renderToString(
    h(GlassSwitch, { checked: true, disabled: true, onCheckedChange: () => {}, name: "wifi", value: "yes" }),
  );
  assert.equal(namedDisabled.includes("<input"), false, "disabled switch omits hidden input");

  // Uncontrolled defaultChecked works without `checked` or `onCheckedChange`.
  const uncontrolled = renderToString(h(GlassSwitch, { defaultChecked: true, name: "airplane" }));
  assert.match(uncontrolled, /aria-checked="true"/, "defaultChecked sets initial aria-checked");
  assert.match(uncontrolled, /<input type="hidden" name="airplane" value="on"\/>$/, "default value is 'on'");

  // Forwarding id + aria-labelledby omits the default aria-label fallback so <label> / heading wins.
  const labelled = renderToString(
    h(GlassSwitch, { checked: false, onCheckedChange: () => {}, id: "wifi-toggle", "aria-labelledby": "wifi-label", "aria-describedby": "wifi-hint" }),
  );
  assert.match(labelled, /id="wifi-toggle"/);
  assert.match(labelled, /aria-labelledby="wifi-label"/);
  assert.match(labelled, /aria-describedby="wifi-hint"/);
  assert.equal(labelled.includes('aria-label="Toggle switch"'), false, "aria-labelledby suppresses default fallback label");
});
