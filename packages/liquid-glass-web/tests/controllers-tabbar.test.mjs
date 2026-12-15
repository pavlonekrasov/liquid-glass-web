// Phase F-1.8: createTabBarController (the body of GlassTabBar) in plain Node on a counted fake DOM.
//  - It paints the loupe, the rest thumb, the ghost bar and the loupe cutout mask exactly as
//    GlassTabBar did: the same transforms, opacities, offsets and mask geometry, to the same decimals.
//  - Keyboard, tab clicks and drag keep GlassTabBar's rules: arrows/Home/End select and focus, a
//    drag past the slop scrubs with a preview tab and selects the nearest tab on release.
//  - The bar and the loupe bake through two glass controllers on Tier 1/2; on Tier 0 the bar and the
//    loupe go to the stage's bridge, and leave it on destroy.
//  - The legibility schedule samples the backdrop, reports to the stage and drives the scrim.
//  - The bar joins its container's union, and leaves it on destroy.
//  - A host that renders (React) runs render(), layout() and update() where GlassTabBar ran its
//    render, its layout effect and its effects, and disconnect() for StrictMode.
//  - G-F3 at unit level: 100 create/press/drag/destroy cycles leave every counted resource at its baseline.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { installFakeDom } from "./helpers/fake-dom.mjs";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const distBuilt = existsSync(path.join(pkgRoot, "dist/index.js"));

const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const SAFARI_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 16_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1";
const SVG_NS = "http://www.w3.org/2000/svg";

const dom = installFakeDom({ userAgent: CHROME_UA, chromium: true });
dom.window.innerWidth = 1280;
dom.window.innerHeight = 800;
// The legibility schedule's 420 ms interval: the fake DOM has none, so count them here.
const intervals = new Map();
let nextInterval = 1;
dom.window.setInterval = (callback) => {
  const handle = nextInterval++;
  intervals.set(handle, callback);
  return handle;
};
dom.window.clearInterval = (handle) => {
  intervals.delete(handle);
};
const resources = () => ({ ...dom.resources(), intervals: intervals.size });

const load = async (rel) => import(pathToFileURL(path.join(pkgRoot, rel)).href);
const controllers = distBuilt ? await load("dist/controllers/index.js") : null;
const hasTabBar = typeof controllers?.createTabBarController === "function";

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

const make = (tag, className, box) => {
  const el = dom.document.createElement(tag);
  el.className = className;
  el.dataset = {};
  el.contains = () => false;
  if (box) el.box = box;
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

const ITEMS = [
  { id: "a", label: "Alpha" },
  { id: "b", label: "Beta" },
  { id: "c", label: "Gamma" },
  { id: "d", label: "Delta" },
];

/**
 * GlassTabBar's compact markup: a 354 x 62 bar at (100, 50), its track inset 6 px, four 84 x 50 tabs
 * (centres 48, 132, 216 and 300 px from the bar's left), and a 96 x 66 loupe with its ghost bar
 * (the ghost is always present; the controller writes it only on the content path).
 */
function tabBarMarkup(parent) {
  const root = make("div", "lgw-tabbar-wrap", { x: 100, y: 50, width: 354, height: 62, radius: 0 });
  const bar = make("div", "lgw-glass-surface lgw-tabbar lgw-tabbar--compact", {
    x: 100,
    y: 50,
    width: 354,
    height: 62,
    radius: 31,
  });
  const barGlow = make("span", "lgw-touch-glow");
  const track = make("div", "lgw-tabbar__track", { x: 106, y: 56, width: 342, height: 50, radius: 25 });
  track.setPointerCapture = (id) => {
    track.captured = id;
  };
  const thumb = make("div", "lgw-tabbar__thumb lgw-tabbar__thumb--refracting-loupe");
  const tabs = ITEMS.map((_, i) => {
    const tab = make("button", "lgw-tab", { x: 106 + 84 * i, y: 56, width: 84, height: 50, radius: 25 });
    tab.focus = () => {
      tab.focused = (tab.focused ?? 0) + 1;
    };
    return tab;
  });
  track.append(thumb, ...tabs);
  bar.append(make("div", "lgw-scrim"), barGlow, track);
  const loupe = make("div", "lgw-glass-surface lgw-loupe lgw-loupe--compact", {
    x: 100,
    y: 48,
    width: 96,
    height: 66,
    radius: 33,
  });
  const loupeGlow = make("span", "lgw-touch-glow");
  const clip = make("div", "lgw-loupe__content-clip");
  const ghostBar = make("div", "lgw-loupe__ghost-bar lgw-tabbar--compact");
  clip.append(ghostBar);
  loupe.append(loupeGlow, clip);
  root.append(bar, loupe);
  parent.append(root);
  return { root, bar, barGlow, track, thumb, tabs: () => tabs, tabList: tabs, loupe, loupeGlow, ghostBar };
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

const pointer = (clientX, pointerId = 1, pointerType = "mouse") => ({
  clientX,
  clientY: 81,
  pointerId,
  button: 0,
  pointerType,
});

const loupeCx = (n) => Number(/translate3d\((-?[\d.]+)px/.exec(n.loupe.style.transform)[1]);

// GlassTabBar's geometry: the loupe rests tab-sized (84/96 x 50/66) on the active tab's centre.
const REST_B = "translate3d(132.00px, 0, 0) scale(0.8750, 0.7576)";
const REST_D = "translate3d(300.00px, 0, 0) scale(0.8750, 0.7576)";
const THUMB_B = "translate3d(84.00px, 0, 0) scale(1.0000, 1.0000)";
const PARKED = "translate3d(90.00px, 0, 0) scale(1.0000, 1.0000)";

test("./controllers exports createTabBarController", (t) => {
  if (skipUnlessBuilt(t)) return;
  assert.equal(typeof controllers.createTabBarController, "function");
});

test("tab bar (vanilla, Tier 1): paints GlassTabBar's rest pose, bakes bar and loupe, keyboard and clicks select", async (t) => {
  if (skipUnlessBuilt(t) || !hasTabBar) return assert.ok(hasTabBar, "createTabBarController exists");
  chromium();
  const before = resources();
  const { host, svg, stage } = mountStage();
  await dom.settle();
  const n = tabBarMarkup(host);
  const calls = [];
  const tb = controllers.createTabBarController(n, stage, null, {
    items: ITEMS,
    value: "b",
    onChange: (v) => calls.push(v),
  });
  assert.equal(tb.el, n.root);
  assert.equal(n.loupe.style.transform, REST_B, "the loupe rests on the active tab, tab-sized");
  assert.equal(n.loupe.style.opacity, "0.000");
  assert.equal(n.thumb.style.transform, THUMB_B, "the rest thumb sits under the active tab");
  assert.equal(n.thumb.style.width, "84.00px");
  assert.equal(n.thumb.style.opacity, "1.000");
  assert.equal(n.ghostBar.style.marginLeft, undefined, "Tier 1: no content path, the ghost is never written");
  assert.equal(n.track.style.maskImage, undefined, "Tier 1: no loupe cutout");
  await settleAll();
  const diag = tb.getDiagnostics();
  assert.equal(diag.useHic, false);
  assert.equal(diag.useContentPath, false);
  assert.equal(diag.isRefractingLoupe, true);
  assert.equal(diag.activeIndex, 1);
  assert.equal(diag.shownIndex, 1);
  assert.ok(diag.bar, "the bar's glass baked");
  assert.ok(diag.loupe, "the loupe's glass baked");
  assert.equal(svg.children.length, 2, "both filters live in the stage's SVG host");

  let prevented = 0;
  tb.keyDown({ key: "ArrowRight", preventDefault: () => prevented++ });
  assert.deepEqual(calls, ["c"], "ArrowRight asks for the next tab");
  assert.equal(n.tabList[2].focused, 1, "...and focuses it");
  tb.keyDown({ key: "Home", preventDefault: () => prevented++ });
  tb.keyDown({ key: "End", preventDefault: () => prevented++ });
  tb.keyDown({ key: "ArrowLeft", preventDefault: () => prevented++ });
  tb.keyDown({ key: "x", preventDefault: () => prevented++ });
  assert.deepEqual(calls, ["c", "a", "d", "a"], "Home, End and ArrowLeft wrap like GlassTabBar");
  assert.equal(prevented, 4, "only the handled keys are prevented");

  tb.tabClick(3);
  assert.deepEqual(calls.at(-1), "d", "a click asks for its tab");
  tb.update({ value: "d" });
  assert.ok(dom.resources().rafHandles > 0, "the loupe flies on a spring");
  frames(8);
  assert.ok(Number(n.loupe.style.opacity) > 0, "a tap flight lifts the loupe");
  drainFrames();
  assert.equal(n.loupe.style.transform, REST_D);
  assert.equal(n.loupe.style.opacity, "0.000", "the loupe lands back in the thumb");
  assert.equal(tb.getDiagnostics().activeIndex, 3);

  tb.destroy();
  stage.destroy();
  assert.equal(svg.children.length, 0, "every filter is removed");
  assert.deepEqual({ ...resources(), glContexts: 0 }, { ...before, glContexts: 0 }, "destroy() releases everything");
  host.remove();
});

test("tab bar drag: a press lifts the loupe, a drag scrubs with a preview tab, release selects the nearest", async (t) => {
  if (skipUnlessBuilt(t) || !hasTabBar) return assert.ok(hasTabBar, "createTabBarController exists");
  chromium();
  const { host, stage } = mountStage();
  await dom.settle();
  const n = tabBarMarkup(host);
  const calls = [];
  const tb = controllers.createTabBarController(n, stage, null, {
    items: ITEMS,
    value: "b",
    onChange: (v) => calls.push(v),
  });
  await settleAll();
  drainFrames();
  const idle = resources();

  tb.pointerDown(pointer(232, 7));
  assert.equal(
    dom.resources().windowListeners["pointerup|false"] - (idle.windowListeners["pointerup|false"] ?? 0),
    1,
    "a press watches for a release outside the track",
  );
  await dom.settle();
  assert.equal(tb.getDiagnostics().pressed, true);
  assert.equal(tb.getDiagnostics().loupeLifted, true, "pressing the active tab lifts the loupe");
  frames(10);
  assert.ok(tb.getDiagnostics().lift > 0.3, "the press lifts the loupe on the loupeLift spring");
  tb.pointerMove(pointer(240, 8));
  assert.equal(tb.getDiagnostics().scrubbing, false, "another pointer does not drag");
  tb.pointerMove(pointer(235, 7));
  assert.equal(tb.getDiagnostics().scrubbing, false, "under the 4 px mouse slop nothing scrubs");
  tb.pointerMove(pointer(245, 7));
  await dom.settle();
  assert.equal(n.track.captured, 7, "past the slop the track captures the pointer");
  assert.equal(tb.getDiagnostics().scrubbing, true);
  frames(1);
  tb.pointerMove(pointer(330, 7));
  await dom.settle();
  assert.equal(tb.getDiagnostics().shownIndex, 2, "the preview follows the nearest tab");
  assert.equal(tb.getDiagnostics().activeIndex, 1, "...while the value stays");
  assert.ok(tb.getDiagnostics().stretchX > 1, "drag velocity stretches the droplet");
  frames(40);
  assert.ok(Math.abs(loupeCx(n) - 230) < 0.5, `the catch-up gap closes onto the finger (${loupeCx(n)})`);

  tb.pointerUp(pointer(330, 7));
  assert.deepEqual(calls, ["c"], "release selects the nearest tab");
  await dom.settle();
  assert.equal(tb.getDiagnostics().pressed, false);
  assert.equal(tb.getDiagnostics().scrubbing, false);
  tb.update({ value: "c" });
  drainFrames();
  assert.equal(n.loupe.style.transform, "translate3d(216.00px, 0, 0) scale(0.8750, 0.7576)", "the loupe settles on c");
  assert.equal(n.loupe.style.opacity, "0.000");
  dom.timers();
  drainFrames();
  assert.deepEqual({ ...resources(), glContexts: 0 }, { ...idle, glContexts: 0 }, "springs settled and the release guard left");

  tb.pointerDown(pointer(232, 9));
  tb.pointerCancel(pointer(232, 9));
  assert.deepEqual(calls, ["c"], "a press without a drag decides nothing on release");
  await dom.settle();
  assert.equal(tb.getDiagnostics().pressed, false);
  tb.destroy();
  stage.destroy();
  host.remove();
});

test("tab bar on Tier 2 WebKit: the content path offsets the ghost bar and cuts the loupe out of the track", async (t) => {
  if (skipUnlessBuilt(t) || !hasTabBar) return assert.ok(hasTabBar, "createTabBarController exists");
  webkit();
  const { host, stage } = mountStage();
  await dom.settle();
  assert.equal(stage.getDiagnostics().tier, "svg-content");
  const n = tabBarMarkup(host);
  const tb = controllers.createTabBarController(n, stage, null, { items: ITEMS, value: "b", onChange() {} });
  assert.equal(tb.getDiagnostics().useContentPath, true);
  assert.equal(n.ghostBar.style.width, "354px");
  assert.equal(n.ghostBar.style.height, "62px");
  assert.equal(n.ghostBar.style.marginLeft, "-84.00px", "ghost bar: -(132 - 96 / 2) px");
  assert.equal(n.ghostBar.style.marginTop, "2.00px", "ghost bar: (66 - 62) / 2 px");
  assert.equal(n.track.dataset.lgwCutout, undefined, "a resting loupe cuts nothing out");

  tb.update({ parkedLoupe: true });
  drainFrames();
  assert.equal(n.loupe.style.transform, PARKED, "parked: lifted between the first two tabs");
  assert.equal(n.loupe.style.opacity, "1.000");
  assert.match(n.track.style.maskImage, /^url\("data:image\/svg\+xml,/, "the lifted loupe cuts itself out of the track");
  assert.equal(n.track.style.webkitMaskImage, n.track.style.maskImage, "with the prefixed mask too (W2)");
  assert.equal(n.track.dataset.lgwCutout, n.track.style.maskImage);
  assert.equal(n.track.style.maskRepeat, "no-repeat");
  assert.equal(n.track.style.maskSize, "960.0px 200.0px");
  assert.equal(n.track.style.webkitMaskSize, "960.0px 200.0px");
  assert.equal(n.track.style.maskPosition, "-396.0px -75.0px");
  assert.equal(n.track.style.webkitMaskPosition, "-396.0px -75.0px");
  assert.equal(n.ghostBar.style.marginLeft, "-42.00px");

  tb.update({ parkedLoupe: false });
  drainFrames();
  assert.equal(n.loupe.style.transform, REST_B);
  assert.equal(n.track.dataset.lgwCutout, undefined, "the cutout leaves with the loupe");
  assert.equal(n.track.style.maskImage, "");
  assert.equal(n.track.style.webkitMaskImage, "");
  tb.destroy();
  stage.destroy();
  host.remove();
  chromium();
});

test("tab bar on Tier 0: the bar and the loupe go to the stage's bridge and leave it on destroy", async (t) => {
  if (skipUnlessBuilt(t) || !hasTabBar) return assert.ok(hasTabBar, "createTabBarController exists");
  chromium();
  await withHicApis(async () => {
    const before = resources();
    const { host, stage } = mountStage({ engine: "html-in-canvas" });
    await dom.settle();
    assert.equal(stage.getDiagnostics().tier, "html-in-canvas");
    const n = tabBarMarkup(host);
    const stageResize = dom.resources().windowListeners["resize|false"] ?? 0;
    const tb = controllers.createTabBarController(n, stage, null, { items: ITEMS, value: "b", onChange() {} }, { instanceId: ":r5:" });
    await settleAll();
    const surfaces = stage.bridge.getSurfaces();
    assert.equal(surfaces.length, 1);
    const [bar] = surfaces;
    assert.equal(bar.kind, "glass");
    assert.equal(bar.w, 354);
    assert.equal(bar.h, 62);
    assert.equal(bar.cx, 277);
    assert.equal(bar.pillCx, 232, "the pill at the active tab, in viewport px");
    const [loupe] = stage.bridge.getLoupes();
    assert.equal(stage.bridge.getLoupes().length, 1);
    assert.equal(loupe.nativeW, 96);
    assert.equal(loupe.nativeH, 66);
    assert.equal(loupe.alpha, 0);
    const diag = tb.getDiagnostics();
    assert.equal(diag.useHic, true);
    assert.equal(diag.bar.engine, "html-in-canvas", "Tier 0 reports the bar's optics from the clamp table");
    assert.equal(diag.loupe.engine, "html-in-canvas");
    assert.equal(diag.bar.width, 354);
    assert.ok(
      dom.resources().windowListeners["resize|false"] - stageResize >= 1,
      "Tier 0 re-paints on resize",
    );
    tb.destroy();
    assert.equal(stage.bridge.getSurfaces().length, 0);
    assert.equal(stage.bridge.getLoupes().length, 0);
    stage.destroy();
    drainFrames();
    assert.deepEqual({ ...resources(), glContexts: 0 }, { ...before, glContexts: 0 });
    host.remove();
  });
});

test("tab bar legibility: samples the backdrop, reports to the stage, feeds the scrim and onDiagnostics", async (t) => {
  if (skipUnlessBuilt(t) || !hasTabBar) return assert.ok(hasTabBar, "createTabBarController exists");
  chromium();
  const sample = make("div", "page");
  sample.setAttribute("data-lgw-bg-samples", "250,250,250");
  const savedHit = dom.document.elementsFromPoint;
  dom.document.elementsFromPoint = () => [sample];
  try {
    const { host, stage } = mountStage({ engine: "auto", adaptiveContrast: true });
    await dom.settle();
    const n = tabBarMarkup(host);
    const reports = [];
    const tb = controllers.createTabBarController(n, stage, null, {
      items: ITEMS,
      value: "a",
      onChange() {},
      adaptiveContrast: true,
      onDiagnostics: (d) => reports.push(d),
    });
    assert.equal(intervals.size, 1, "a 420 ms interval keeps sampling");
    assert.ok(dom.resources().windowListeners["scroll|false"] >= 1, "scrolling asks for a sample");
    try {
      await settleAll();
      const first = tb.getDiagnostics().legibility;
      assert.ok(first, "a sample landed");
      assert.equal(first.polarity, "light", "the first sample keeps the committed ink: dark waits on the dwell");
      assert.equal(stage.getDiagnostics().legibility?.polarity, "light", "...and the stage heard it");
      // Past the 220 ms polarity dwell, the confirming sample the schedule asked for commits dark ink.
      clockSkew += 300;
      await settleAll();
      const legibility = tb.getDiagnostics().legibility;
      assert.equal(legibility.polarity, "dark", "a light backdrop gets dark ink once the dwell confirms it");
      assert.equal(stage.getDiagnostics().legibility?.polarity, "dark", "...and the stage heard it");
      assert.ok(reports.some((d) => d.legibility === legibility), "onDiagnostics carries the legibility");
      assert.ok(reports.at(-1).bar && reports.at(-1).loupe, "...and both bakes");
    } finally {
      tb.destroy();
      stage.destroy();
      host.remove();
    }
    assert.equal(intervals.size, 0, "destroy() clears the interval");
    drainFrames();
    dom.timers();
  } finally {
    dom.document.elementsFromPoint = savedHit;
  }
});

test("tab bar in a container: the bar joins the union and leaves it on destroy", async (t) => {
  if (skipUnlessBuilt(t) || !hasTabBar) return assert.ok(hasTabBar, "createTabBarController exists");
  chromium();
  const { host, stage } = mountStage();
  await dom.settle();
  const n = tabBarMarkup(host);
  const registered = [];
  let moves = 0;
  const containerView = {
    id: "c1",
    morphGroup: 1,
    mergeRadius: 14,
    registerUnionElement: (key, el) => registered.push([key, el]),
    notifyUnionMove: () => moves++,
  };
  const tb = controllers.createTabBarController(
    n,
    stage,
    null,
    { items: ITEMS, value: "b", onChange() {}, containerView },
    { instanceId: ":r9:" },
  );
  assert.deepEqual(registered, [["tabbar-:r9:", n.bar]], "the bar joins the union under GlassTabBar's key");
  frames(1);
  assert.ok(moves >= 1, "and asks the union to measure on the next frame");
  tb.destroy();
  assert.deepEqual(registered.at(-1), ["tabbar-:r9:", null], "destroy() leaves the union");
  stage.destroy();
  host.remove();
});

test("tab bar (React host): render, layout and update split like GlassTabBar; StrictMode re-runs effects", async (t) => {
  if (skipUnlessBuilt(t) || !hasTabBar) return assert.ok(hasTabBar, "createTabBarController exists");
  chromium();
  const { host, svg, stage } = mountStage();
  await dom.settle();
  const stageView = stage.getDiagnostics();
  const n = tabBarMarkup(host);
  drainFrames();
  const before = resources();
  let flushes = 0;
  const opts = { items: ITEMS, value: "b", onChange() {}, stageView, stageBaseConfig: stageView.baseConfig };
  const tb = controllers.createTabBarController(
    { ...n, root: () => n.root, loupe: () => n.loupe },
    stage,
    null,
    opts,
    { instanceId: ":r1:", barIdBase: ":r2:", loupeIdBase: ":r3:", hostRenders: true, requestFlush: () => flushes++ },
  );
  assert.deepEqual(resources(), before, "creating while rendering touches nothing");
  assert.equal(n.loupe.style.transform, "", "...and paints nothing");
  const r1 = tb.render(opts);
  assert.equal(r1.config, tb.render(opts).config, "the config keeps its identity across equal renders");
  assert.notEqual(tb.render({ ...opts, variant: "clear" }).config, r1.config);
  assert.equal(r1.useHic, false);
  assert.equal(r1.useContentPath, false);
  assert.equal(r1.isRefractingLoupe, true);
  assert.equal(r1.isSolidPill, false);
  assert.equal(r1.activeIndex, 1);
  assert.equal(r1.shownIndex, 1);
  assert.equal(r1.scrubbing, false);
  assert.equal(r1.loupeLifted, false);

  tb.render(opts);
  tb.layout(opts);
  assert.equal(n.loupe.style.transform, REST_B, "the layout effect paints the rest pose");
  assert.equal(svg.children.length, 0, "...before any effect bakes");
  tb.update(opts);
  tb.render(opts);
  tb.layout(opts);
  tb.update(opts);
  assert.ok(flushes >= 1, "the glass measured itself and asked the host for a render");
  assert.equal(svg.children.length, 2, "the bar's and the loupe's filters baked");

  tb.pointerDown(pointer(232));
  assert.ok(flushes >= 2, "a press asks the host to render (pressed)");
  assert.equal(tb.getDiagnostics().pressed, true);
  assert.equal(tb.render(opts).loupeLifted, true);
  tb.pointerUp(pointer(232));
  assert.equal(tb.render(opts).loupeLifted, false, "the release drops it");

  tb.disconnect();
  assert.equal(svg.children.length, 0, "disconnect() destroys both glasses and removes their filters");
  drainFrames();
  assert.deepEqual(resources(), before, "disconnect() stops every spring, listener and interval");
  n.loupe.style.transform = "";
  tb.render(opts);
  tb.layout(opts);
  assert.equal(n.loupe.style.transform, REST_B, "after disconnect() the layout effect runs again");
  tb.update(opts);
  tb.render(opts);
  tb.update(opts);
  assert.equal(svg.children.length, 2, "update() after disconnect() runs every effect again");
  tb.destroy();
  drainFrames();
  assert.deepEqual(resources(), before);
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
  test(`G-F3: 100 tab bar create/drag/destroy cycles leak nothing, ${mode.name}`, async (t) => {
    if (skipUnlessBuilt(t) || !hasTabBar) return assert.ok(hasTabBar, "createTabBarController exists");
    mode.ua();
    const run = async () => {
      const cycle = async () => {
        const { host, svg, stage } = mountStage(mode.options);
        await dom.settle();
        const n = tabBarMarkup(host);
        let value = "b";
        let tb;
        const onChange = (v) => {
          value = v;
        };
        if (mode.strict) {
          const stageView = stage.getDiagnostics();
          const opts = { items: ITEMS, value, onChange, stageView, stageBaseConfig: stageView.baseConfig };
          tb = controllers.createTabBarController(n, stage, null, opts, { hostRenders: true, requestFlush: () => {} });
          tb.render(opts);
          tb.layout(opts);
          tb.update(opts);
          tb.disconnect();
          tb.layout(opts);
          tb.update(opts);
        } else {
          tb = controllers.createTabBarController(n, stage, null, { items: ITEMS, value, onChange });
        }
        await settleAll();
        tb.pointerDown(pointer(232));
        frames(3);
        tb.pointerMove(pointer(250));
        frames(1);
        tb.pointerMove(pointer(320));
        tb.pointerUp(pointer(320));
        tb.update({ value });
        frames(3);
        tb.destroy();
        stage.destroy();
        drainFrames();
        dom.timers();
        assert.equal(svg.children.length, 0, "no filter stays in the stage's SVG host");
        host.remove();
      };
      await cycle();
      const baseline = resources();
      await cycle();
      const perCycle = dom.resources().glContexts - baseline.glContexts;
      for (let i = 0; i < 99; i++) await cycle();
      const after = resources();
      assert.deepEqual({ ...after, glContexts: 0 }, { ...baseline, glContexts: 0 });
      assert.equal(baseline.rafHandles, 0, "no animation frame stays scheduled");
      assert.equal(baseline.timeouts, 0, "no legibility timer stays pending");
      assert.equal(baseline.intervals, 0, "no legibility interval stays");
      assert.equal(after.glContexts - baseline.glContexts, perCycle * 100, "the same WebGL requests every cycle");
    };
    if (mode.hic) await withHicApis(run);
    else await run();
  });
}
