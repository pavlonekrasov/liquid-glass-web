// Phase F-1.9: createScrollEdgeController (the body of GlassScrollEdge) in plain Node on a counted fake DOM.
//  - It measures the distance left to the scroll edge exactly as GlassScrollEdge did: the stage's
//    scroll container when it overflows, the window otherwise; 4 px dead zone, the fade over
//    max(16, fadeDistance), changes under 0.015 ignored, and the opacity to 3 decimals.
//  - Scroll and resize schedule one rAF measure; a ResizeObserver watches the document, the scroll
//    host and its first child. alwaysVisible holds 1 and listens to nothing.
//  - update() re-subscribes only when GlassScrollEdge's effect dependencies change (alwaysVisible,
//    fadeDistance, position, the stage's tier and layoutVersion), and an explicit scroll host; the
//    old listeners, observer targets and pending frame go first.
//  - A host that renders (React) runs render() and update() where GlassScrollEdge ran its render
//    and its effect, and disconnect() for StrictMode.
//  - G-F3 at unit level: 100 create/scroll/destroy cycles leave 0 listeners on window and host,
//    0 ResizeObserver targets, 0 pending rAF and 0 timers.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { installFakeDom } from "./helpers/fake-dom.mjs";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const distBuilt = existsSync(path.join(pkgRoot, "dist/index.js"));

const dom = installFakeDom();
const load = async (rel) => import(pathToFileURL(path.join(pkgRoot, rel)).href);
const controllers = distBuilt ? await load("dist/controllers/index.js") : null;
const hasScrollEdge = typeof controllers?.createScrollEdgeController === "function";

const skipUnlessReady = (t) => {
  if (!distBuilt) {
    t.skip("dist/ not built yet; run pnpm build:pkg first");
    return true;
  }
  assert.ok(hasScrollEdge, "./controllers exports createScrollEdgeController");
  return false;
};

// ---- Listener spies: the fake DOM's window keeps its listeners private, and its elements drop them.

/** Wraps a target's add/removeEventListener so a test can count live listeners and fire them. */
function spy(target) {
  const live = new Map();
  const add = target.addEventListener?.bind(target);
  const remove = target.removeEventListener?.bind(target);
  const key = (type, options) => `${type}|${typeof options === "boolean" ? options : Boolean(options?.capture)}`;
  let adds = 0;
  target.addEventListener = (type, fn, options) => {
    adds++;
    const k = key(type, options);
    if (!live.has(k)) live.set(k, new Set());
    live.get(k).add(fn);
    add?.(type, fn, options);
  };
  target.removeEventListener = (type, fn, options) => {
    live.get(key(type, options))?.delete(fn);
    remove?.(type, fn, options);
  };
  return {
    /** Live listeners by `type|capture`, empty keys dropped. */
    counts() {
      return Object.fromEntries(
        [...live]
          .filter(([, fns]) => fns.size > 0)
          .map(([k, fns]) => [k, fns.size])
          .sort(([a], [b]) => a.localeCompare(b)),
      );
    },
    total() {
      return [...live.values()].reduce((n, fns) => n + fns.size, 0);
    },
    get adds() {
      return adds;
    },
    fire(type) {
      for (const [k, fns] of live) if (k.startsWith(`${type}|`)) for (const fn of [...fns]) fn({ type });
    },
  };
}

const win = spy(dom.window);
const docEl = dom.document.documentElement;

/** The page: 2000 px of document in a 600 px window, scrolled to `y`. */
function page(scrollHeight = 2000, innerHeight = 600, y = 0) {
  docEl.scrollHeight = scrollHeight;
  docEl.scrollTop = 0;
  dom.window.innerHeight = innerHeight;
  dom.window.scrollY = y;
}
page();

/** A scroll container (`[data-lgw-scroll-container="true"]`) with a content child. */
function scrollHost({ clientHeight = 400, scrollHeight = 1400, scrollTop = 0 } = {}) {
  const el = dom.document.createElement("div");
  el.className = "lgw-scene";
  el.setAttribute("data-lgw-scroll-container", "true");
  el.box = { x: 0, y: 0, width: 800, height: clientHeight, radius: 0 };
  el.scrollHeight = scrollHeight;
  el.scrollTop = scrollTop;
  const content = dom.document.createElement("div");
  el.append(content);
  el.firstElementChild = content;
  const listeners = spy(el);
  dom.document.body.append(el);
  return { el, content, listeners };
}

/** GlassScrollEdge's markup: the root with its three bands and the tint. */
function edgeMarkup(position = "bottom", parent = dom.document.body) {
  const root = dom.document.createElement("div");
  root.className = `lgw-scroll-edge lgw-scroll-edge--${position}`;
  root.setAttribute("data-lgw-scroll-edge", position);
  root.setAttribute("aria-hidden", "true");
  for (const part of ["band--far", "band--mid", "band--near"]) {
    const band = dom.document.createElement("span");
    band.className = `lgw-scroll-edge__band lgw-scroll-edge__${part}`;
    root.append(band);
  }
  const tint = dom.document.createElement("span");
  tint.className = "lgw-scroll-edge__tint";
  root.append(tint);
  parent.append(root);
  return root;
}

/** Puts `root` in a `.lgw-stage` whose scroll container is `host` (closest + querySelector, as the DOM would). */
function inStage(root, host) {
  const stageEl = dom.document.createElement("div");
  stageEl.className = "lgw-stage";
  stageEl.querySelector = (sel) => (sel === '[data-lgw-scroll-container="true"]' ? host : null);
  root.closest = (sel) => (sel === ".lgw-stage" ? stageEl : null);
  return stageEl;
}

/** The document's first `[data-lgw-scroll-container="true"]`, the fallback GlassScrollEdge used. */
function documentHost(host) {
  dom.document.querySelector = (sel) => (sel === '[data-lgw-scroll-container="true"]' ? host : null);
}

const view = (over = {}) => ({ ...controllers.NO_STAGE_VIEW, tier: "svg-backdrop", ...over });
const opacity = (root) => root.style.getPropertyValue("--lgw-edge-opacity");

function reset() {
  page();
  dom.document.querySelector = () => null;
  dom.frames(4);
  dom.timers();
}

test("./controllers exports createScrollEdgeController", (t) => {
  if (!distBuilt) return t.skip("dist/ not built yet; run pnpm build:pkg first");
  assert.equal(typeof controllers.createScrollEdgeController, "function");
});

test("scroll edge (vanilla, window): paints GlassScrollEdge's style, fades over the last 76 px, one rAF per burst", async (t) => {
  if (skipUnlessReady(t)) return;
  reset();
  const before = { ...dom.resources(), window: win.counts() };
  const root = edgeMarkup("bottom");
  const edge = controllers.createScrollEdgeController({ root }, null, { position: "bottom" });
  assert.equal(edge.el, root);
  assert.equal(root.style.height, "112px", "default band height");
  assert.equal(root.style.getPropertyValue("--lgw-edge-tint"), "var(--bg, #faf8f4)", "default tint");
  assert.equal(opacity(root), "1.000", "1400 px from the bottom: full strength after the first measure");
  assert.deepEqual(win.counts(), { "resize|false": 1, "scroll|false": 1 }, "window scroll + resize");
  assert.equal(dom.resources().resizeTargets, 1, "the ResizeObserver watches the document only (no scroll host)");
  assert.equal(edge.getDiagnostics().scrollHost, null);

  dom.window.scrollY = 1360; // 40 px left: (40 - 4) / 72 = 0.5
  win.fire("scroll");
  win.fire("scroll");
  win.fire("resize");
  assert.equal(dom.resources().rafHandles, 1, "a burst of scroll/resize events schedules one frame");
  assert.equal(opacity(root), "1.000", "nothing moves before the frame");
  dom.frames(1);
  await dom.settle();
  assert.equal(opacity(root), "0.500");
  assert.equal(edge.getDiagnostics().intensity, 0.5);

  dom.window.scrollY = 1361; // (39 - 4) / 72 = 0.4861: under 0.015 from 0.5, ignored
  win.fire("scroll");
  dom.frames(1);
  await dom.settle();
  assert.equal(opacity(root), "0.500", "changes under 0.015 are ignored");

  dom.window.scrollY = 1397; // 3 px left: inside the 4 px dead zone
  win.fire("scroll");
  dom.frames(1);
  await dom.settle();
  assert.equal(opacity(root), "0.000", "at the edge the effect is off");

  edge.destroy();
  assert.deepEqual({ ...dom.resources(), window: win.counts() }, before, "destroy() releases everything");
  edge.update({ position: "top" });
  assert.deepEqual({ ...dom.resources(), window: win.counts() }, before, "update() after destroy() does nothing");
  root.remove();
});

test("scroll edge (top): distance is the scroll offset itself; fadeDistance under 16 fades over 16 px", async (t) => {
  if (skipUnlessReady(t)) return;
  reset();
  const root = edgeMarkup("top");
  const edge = controllers.createScrollEdgeController({ root }, null, { position: "top", fadeDistance: 8 });
  assert.equal(opacity(root), "0.000", "at the top nothing is under the top edge");
  dom.window.scrollY = 12; // (12 - 4) / 16 = 0.5
  win.fire("scroll");
  dom.frames(1);
  await dom.settle();
  assert.equal(opacity(root), "0.500");
  edge.destroy();
  root.remove();
});

test("scroll edge: invalid height and fadeDistance fall back to 112 and 72, as GlassScrollEdge did", async (t) => {
  if (skipUnlessReady(t)) return;
  reset();
  const root = edgeMarkup("bottom");
  dom.window.scrollY = 1360;
  const edge = controllers.createScrollEdgeController({ root }, null, {
    height: Number.NaN,
    fadeDistance: -5,
    tintColor: "rgb(1 2 3)",
  });
  assert.equal(root.style.height, "112px");
  assert.equal(root.style.getPropertyValue("--lgw-edge-tint"), "rgb(1 2 3)");
  assert.equal(opacity(root), "0.500", "fades over 72 px");
  edge.update({ height: 64 });
  assert.equal(root.style.height, "64px");
  assert.equal(edge.render().height, 64);
  edge.destroy();
  root.remove();
});

test("scroll edge in a stage: tracks the stage's scroll container, its observers, and its first child", async (t) => {
  if (skipUnlessReady(t)) return;
  reset();
  const host = scrollHost({ clientHeight: 400, scrollHeight: 1400, scrollTop: 0 });
  const root = edgeMarkup("bottom");
  inStage(root, host.el);
  const edge = controllers.createScrollEdgeController({ root }, null, { position: "bottom", stageView: view() });
  assert.equal(edge.getDiagnostics().scrollHost, host.el, "the stage's [data-lgw-scroll-container] is the scroll host");
  assert.deepEqual(host.listeners.counts(), { "scroll|false": 1 });
  assert.equal(dom.resources().resizeTargets, 3, "document, scroll host and its first child");
  assert.equal(opacity(root), "1.000");

  host.el.scrollTop = 960; // 1400 - 400 - 960 = 40 px left
  host.listeners.fire("scroll");
  dom.frames(1);
  await dom.settle();
  assert.equal(opacity(root), "0.500", "measures the host, not the window");

  dom.resize(host.el, 800, 1399); // no longer overflows: falls back to the window (1400 px left)
  dom.frames(1);
  await dom.settle();
  assert.equal(opacity(root), "1.000", "a host that stops overflowing hands over to the window");

  edge.destroy();
  assert.equal(host.listeners.total(), 0, "the host's scroll listener is gone");
  assert.equal(dom.resources().resizeTargets, 0);
  host.el.remove();
  root.remove();
});

test("scroll edge outside a stage: falls back to the document's scroll container", async (t) => {
  if (skipUnlessReady(t)) return;
  reset();
  const host = scrollHost({ clientHeight: 400, scrollHeight: 1400, scrollTop: 1000 });
  documentHost(host.el);
  const root = edgeMarkup("top");
  const edge = controllers.createScrollEdgeController({ root }, null, { position: "top" });
  assert.equal(edge.getDiagnostics().scrollHost, host.el);
  assert.equal(opacity(root), "1.000", "1000 px scrolled under the top edge");
  edge.destroy();
  assert.equal(host.listeners.total(), 0);
  host.el.remove();
  root.remove();
});

test("update(): switching the edge side and the scroll host re-subscribes without leaking the old ones", async (t) => {
  if (skipUnlessReady(t)) return;
  reset();
  const a = scrollHost({ scrollTop: 0 });
  const b = scrollHost({ scrollTop: 500 });
  const root = edgeMarkup("bottom");
  inStage(root, a.el);
  const edge = controllers.createScrollEdgeController({ root }, null, { position: "bottom", stageView: view() });
  const baseline = { window: win.counts(), resizeTargets: dom.resources().resizeTargets };
  assert.deepEqual(a.listeners.counts(), { "scroll|false": 1 });

  // A pending frame from the old subscription must not survive the switch.
  a.listeners.fire("scroll");
  assert.equal(dom.resources().rafHandles, 1);
  edge.update({ position: "top" });
  assert.equal(root.style.height, "112px");
  assert.equal(dom.resources().rafHandles, 0, "the old subscription's frame is cancelled");
  assert.deepEqual(win.counts(), baseline.window, "window listeners replaced, not added");
  assert.deepEqual(a.listeners.counts(), { "scroll|false": 1 }, "the host listener replaced, not added");
  assert.equal(dom.resources().resizeTargets, baseline.resizeTargets);
  assert.equal(opacity(root), "0.000", "top edge, host at 0: nothing under it");
  await dom.settle();

  // An explicit scroll host (a vanilla host, a Web Component) replaces the resolved one.
  edge.update({ scrollHost: b.el });
  assert.equal(a.listeners.total(), 0, "the old host lets go");
  assert.deepEqual(b.listeners.counts(), { "scroll|false": 1 }, "the new host listens once");
  assert.equal(edge.getDiagnostics().scrollHost, b.el);
  assert.equal(dom.resources().resizeTargets, 3, "document, the new host and its child");
  await dom.settle();
  assert.equal(opacity(root), "1.000", "b is 500 px down under the top edge");

  // Equal values are no-ops: no listener is added again.
  const adds = win.adds;
  edge.update({ position: "top", scrollHost: b.el, fadeDistance: 72, alwaysVisible: false });
  edge.update({});
  assert.equal(win.adds, adds, "equal options do not re-subscribe");

  // Back to the stage's own (resolved) host.
  edge.update({ scrollHost: undefined });
  assert.equal(b.listeners.total(), 0);
  assert.deepEqual(a.listeners.counts(), { "scroll|false": 1 });

  edge.destroy();
  assert.equal(a.listeners.total() + b.listeners.total(), 0);
  assert.equal(dom.resources().resizeTargets, 0);
  a.el.remove();
  b.el.remove();
  root.remove();
});

test("update(): a stage relayout (layoutVersion) or tier change re-resolves the scroll host", async (t) => {
  if (skipUnlessReady(t)) return;
  reset();
  const a = scrollHost();
  const b = scrollHost();
  const root = edgeMarkup("bottom");
  let current = a.el;
  const stageEl = inStage(root, a.el);
  stageEl.querySelector = () => current;
  const edge = controllers.createScrollEdgeController({ root }, null, { stageView: view({ layoutVersion: 1 }) });
  assert.equal(edge.getDiagnostics().scrollHost, a.el);
  current = b.el; // GlassStage swapped its scene (Tier 0 fallback remounts it)
  edge.update({ stageView: view({ layoutVersion: 1 }) });
  assert.equal(edge.getDiagnostics().scrollHost, a.el, "same layoutVersion: no re-resolve");
  edge.update({ stageView: view({ layoutVersion: 2 }) });
  assert.equal(edge.getDiagnostics().scrollHost, b.el);
  assert.equal(a.listeners.total(), 0);
  assert.equal(b.listeners.total(), 1);
  current = a.el;
  edge.update({ stageView: view({ layoutVersion: 2, tier: "svg-content" }) });
  assert.equal(edge.getDiagnostics().scrollHost, a.el, "a tier change re-resolves too");
  assert.equal(b.listeners.total(), 0);
  edge.destroy();
  a.el.remove();
  b.el.remove();
  root.remove();
});

test("update(): the stage controller's last commit stands in for stageView", async (t) => {
  if (skipUnlessReady(t)) return;
  reset();
  const host = scrollHost();
  const root = edgeMarkup("bottom");
  inStage(root, host.el);
  let diag = view({ layoutVersion: 3 });
  const stage = { getDiagnostics: () => diag };
  const edge = controllers.createScrollEdgeController({ root }, stage, {});
  const adds = host.listeners.adds;
  edge.update({});
  assert.equal(host.listeners.adds, adds, "same stage commit: no re-subscribe");
  diag = view({ layoutVersion: 4 });
  edge.update({});
  assert.equal(host.listeners.adds, adds + 1, "a new stage layout re-subscribes");
  assert.equal(host.listeners.total(), 1);
  edge.destroy();
  host.el.remove();
  root.remove();
});

test("alwaysVisible holds 1 and listens to nothing; turning it off subscribes, on again lets go", async (t) => {
  if (skipUnlessReady(t)) return;
  reset();
  dom.window.scrollY = 1397;
  const before = { ...dom.resources(), window: win.counts() };
  const root = edgeMarkup("bottom");
  const edge = controllers.createScrollEdgeController({ root }, null, { alwaysVisible: true });
  assert.equal(opacity(root), "1.000");
  assert.deepEqual({ ...dom.resources(), window: win.counts() }, before, "no listener, observer or frame");
  edge.update({ alwaysVisible: false });
  await dom.settle();
  assert.equal(opacity(root), "0.000", "measured: 3 px from the bottom");
  assert.deepEqual(win.counts(), { "resize|false": 1, "scroll|false": 1 });
  edge.update({ alwaysVisible: true });
  await dom.settle();
  assert.equal(opacity(root), "1.000");
  assert.deepEqual({ ...dom.resources(), window: win.counts() }, before);
  edge.destroy();
  root.remove();
});

test("scroll edge (React host): render() is pure, intensity changes ask the host to flush, StrictMode re-runs the effect", async (t) => {
  if (skipUnlessReady(t)) return;
  reset();
  const host = scrollHost({ scrollTop: 0 });
  const root = edgeMarkup("bottom");
  inStage(root, host.el);
  let flushes = 0;
  const edge = controllers.createScrollEdgeController({ root: () => root }, null, { stageView: view() }, {
    hostRenders: true,
    requestFlush: () => flushes++,
  });
  assert.deepEqual(
    edge.render({ stageView: view() }),
    { position: "bottom", height: 112, tintColor: "var(--bg, #faf8f4)", intensity: 0, opacity: "0.000" },
    "the first render: useState(alwaysVisible ? 1 : 0)",
  );
  assert.equal(host.listeners.total(), 0, "render() subscribes to nothing");
  assert.equal(root.style.height, undefined, "a rendering host paints its own style");

  edge.update({ stageView: view() }); // GlassScrollEdge's effect: subscribes and measures at once
  assert.equal(flushes, 1, "the first measure (0 -> 1) asks for a render");
  assert.equal(edge.render({ stageView: view() }).opacity, "1.000");
  assert.equal(opacity(root), "", "still painted by the host only");
  edge.update({ stageView: view() });
  assert.equal(host.listeners.adds, 1, "the re-render's update() is a no-op");

  edge.disconnect(); // StrictMode's extra cleanup
  assert.equal(host.listeners.total(), 0);
  assert.deepEqual(win.counts(), {});
  edge.update({ stageView: view() });
  assert.equal(host.listeners.total(), 1, "the next update() subscribes again");
  assert.equal(flushes, 1, "same intensity: no new render");

  host.el.scrollTop = 960;
  host.listeners.fire("scroll");
  dom.frames(1);
  assert.equal(flushes, 2);
  assert.equal(edge.render({ stageView: view() }).opacity, "0.500");

  edge.destroy();
  assert.equal(host.listeners.total(), 0);
  assert.deepEqual(win.counts(), {});
  host.el.remove();
  root.remove();
});

test("G-F3 (unit): 100 create/scroll/destroy cycles leave 0 listeners, observer targets, frames and timers", async (t) => {
  if (skipUnlessReady(t)) return;
  reset();
  const host = scrollHost();
  const base = { ...dom.resources(), window: win.counts(), host: host.listeners.counts() };
  assert.deepEqual(base.window, {});
  assert.deepEqual(base.host, {});
  for (let i = 0; i < 100; i++) {
    const position = i % 2 ? "top" : "bottom";
    const root = edgeMarkup(position);
    inStage(root, host.el);
    const edge = controllers.createScrollEdgeController({ root }, null, {
      position,
      alwaysVisible: i % 10 === 9,
      stageView: view({ layoutVersion: i }),
    });
    host.el.scrollTop = (i * 37) % 1000;
    host.listeners.fire("scroll");
    win.fire("resize");
    if (i % 3 === 0) dom.frames(1);
    if (i % 4 === 0) edge.update({ position: position === "top" ? "bottom" : "top" });
    if (i % 5 === 0) edge.update({ stageView: view({ layoutVersion: i + 1 }) });
    // Destroy while a frame may still be pending.
    edge.destroy();
    root.remove();
  }
  await dom.settle();
  assert.deepEqual(
    { ...dom.resources(), window: win.counts(), host: host.listeners.counts() },
    base,
    "every counted resource is back at its baseline",
  );
  assert.equal(dom.resources().rafHandles, 0);
  assert.equal(dom.resources().timeouts, 0);
  assert.equal(dom.resources().resizeTargets, 0);
  host.el.remove();
});
