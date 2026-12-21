// G-F3 on real engines: mounting and unmounting glass 100 times leaks nothing, in Chrome, WebKit
// and Firefox, through the L2 controllers (`./controllers`) and through the React components in
// React's development StrictMode (effects mount, clean up and mount again).
//
// The page is a small harness bundled from the built package (dist/index.js and
// dist/controllers/index.js) with React's development build. An init script counts what a glass
// can hold on to: WebGL contexts, Workers and the Tier 2 surfaces attached to the render worker,
// ResizeObserver targets, active MutationObservers, pending requestAnimationFrame callbacks,
// intervals and timeouts, listeners on window, document, visualViewport and media queries, and
// the filters, mirrors and lens markers in the DOM. Each mode warms up, takes a baseline, runs
// 100 cycles, and must land back on that baseline exactly. The controllers must create no WebGL
// context or Worker during the 100 cycles. The React modes include GlassStage, whose Tier 0
// (HicStage, picked by `auto` where HTML-in-canvas ships) makes one WebGL2 context per mount; with
// BASELINE they must match another build's report mode for mode: same contexts and Workers per
// cycle, same counts while mounted.
//
// Usage:
//   pnpm build:pkg && node scripts/verify-controllers.mjs
//   LGW_PACKAGE=path/to/packages/liquid-glass-web node scripts/verify-controllers.mjs   # another build
//   BASELINE=path/to/report.json node scripts/verify-controllers.mjs                   # parity
//   CYCLES=100 ENGINES=chrome,webkit,firefox node scripts/verify-controllers.mjs
//   MODES=react-container,container-controller node scripts/verify-controllers.mjs   # some modes
//   MODES=react-orb,orb-controller node scripts/verify-controllers.mjs                # the orb (F-1.6)
//   MODES=container-recreate node scripts/verify-controllers.mjs   # union canvas re-create only
//   MODES=react-tabbar-fused node scripts/verify-controllers.mjs   # tab bar dragged in a fused union
//   MODES=container-many node scripts/verify-controllers.mjs       # 40 fused unions + a busy context
//   MANY_COUNT=100 FIREFOX_PATH="C:/Program Files/Mozilla Firefox/firefox.exe" ...  # more, a given Firefox

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, firefox, webkit } from "playwright";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const pkgRoot = path.resolve(process.env.LGW_PACKAGE ?? path.join(root, "packages/liquid-glass-web"));
const out = path.resolve(process.env.VERIFY_OUTPUT ?? path.join(root, "dist/verify-controllers"));
const cycles = Number(process.env.CYCLES ?? 100);
const engines = (process.env.ENGINES ?? "chrome,webkit,firefox").split(",").map((s) => s.trim());
const baselineReport = process.env.BASELINE ? JSON.parse(readFileSync(process.env.BASELINE, "utf8")) : null;

// React development warnings an older build already logs, with where they come from. They are
// reported, not failed: they belong to code this gate does not own. Anything else fails. (Empty:
// the GlassTabBar / syncStageConfig "Maximum update depth exceeded" loop is fixed, and now fails.)
const KNOWN_WARNINGS = [];
mkdirSync(out, { recursive: true });

const webkitPath = [
  process.env.WEBKIT_PATH,
  "C:/Users/Asus/AppData/Local/Packages/Claude_pzs8sxrjxfjjc/LocalCache/Local/ms-playwright/webkit-2370/Playwright.exe",
].find((p) => p && existsSync(p));

const hasControllers = existsSync(path.join(pkgRoot, "dist/controllers/index.js"));
const hasStageController =
  hasControllers && readFileSync(path.join(pkgRoot, "dist/controllers/index.js"), "utf8").includes("createStageController");
const hasContainerController =
  hasControllers &&
  readFileSync(path.join(pkgRoot, "dist/controllers/index.js"), "utf8").includes("createContainerController");
const hasSwitchController =
  hasControllers &&
  readFileSync(path.join(pkgRoot, "dist/controllers/index.js"), "utf8").includes("createSwitchController");
// Orb (F-1.6): a build with createOrbController also runs the vanilla orb mode.
const hasOrbController =
  hasControllers &&
  readFileSync(path.join(pkgRoot, "dist/controllers/index.js"), "utf8").includes("createOrbController");
// Run only some modes (comma-separated names), e.g. MODES=react-container,container-controller.
const onlyModes = process.env.MODES ? process.env.MODES.split(",").map((s) => s.trim()) : null;
if (!existsSync(path.join(pkgRoot, "dist/index.js"))) {
  console.error(`No build at ${pkgRoot}/dist. Run pnpm build:pkg first.`);
  process.exit(1);
}

// esbuild comes with tsup, which builds the package.
const pkgRequire = createRequire(path.join(pkgRoot, "package.json"));
const esbuild = createRequire(pkgRequire.resolve("tsup"))("esbuild");

const entry = `
import * as React from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import * as lgw from ${JSON.stringify(path.join(pkgRoot, "dist/index.js").replaceAll("\\", "/"))};
${hasControllers ? `import * as controllers from ${JSON.stringify(path.join(pkgRoot, "dist/controllers/index.js").replaceAll("\\", "/"))};` : "const controllers = null;"}
window.__harness = { React, flushSync, createRoot, lgw, controllers };
`;
const bundle = await esbuild.build({
  stdin: { contents: entry, resolveDir: pkgRoot, sourcefile: "harness.js" },
  bundle: true,
  write: false,
  format: "iife",
  platform: "browser",
  define: { "process.env.NODE_ENV": '"development"' },
  logLevel: "error",
});
const harnessJs = bundle.outputFiles[0].text;
const css = readFileSync(path.join(pkgRoot, "dist/styles.css"), "utf8");
const html = `<!doctype html><html><head><meta charset="utf-8"><style>${css}
html,body{margin:0;background:linear-gradient(135deg,#f5c16c,#4f7cff 60%,#16243f);min-height:100vh}
#host{position:relative;width:640px;height:400px;padding:40px}
#scene{position:absolute;inset:0;background:repeating-linear-gradient(45deg,#fff 0 12px,#222 12px 24px)}
</style></head><body><div id="scene"></div><div id="host"></div><script src="/harness.js"></script></body></html>`;

const server = createServer((req, res) => {
  if (req.url?.startsWith("/harness.js")) {
    res.writeHead(200, { "content-type": "text/javascript" });
    res.end(harnessJs);
    return;
  }
  res.writeHead(200, { "content-type": "text/html" });
  res.end(html);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}/`;

// Runs in the page before anything else: counts what glass can leak.
function instrument() {
  const live = {
    glCreated: 0,
    workersCreated: 0,
    workersTerminated: 0,
    workerSurfaces: 0,
    roObservers: new Set(),
    moActive: new Set(),
    raf: new Set(),
    intervals: new Set(),
    timeouts: new Set(),
    listeners: [],
  };
  const seenContexts = new WeakSet();
  // Weak, so counting them keeps none alive: a context is live until it is lost or collected.
  const contextRefs = [];
  let glLostEvents = 0;
  const wrapGetContext = (C) => {
    if (!C) return;
    const orig = C.prototype.getContext;
    C.prototype.getContext = function getContext(kind, ...rest) {
      const ctx = orig.call(this, kind, ...rest);
      if (ctx && /webgl/i.test(String(kind)) && !seenContexts.has(ctx)) {
        seenContexts.add(ctx);
        live.glCreated++;
        contextRefs.push(new WeakRef(ctx));
        // Every context the engine drops (a slot limit, a GPU reset) fires webglcontextlost.
        this.addEventListener?.("webglcontextlost", () => glLostEvents++);
      }
      return ctx;
    };
  };
  window.__lgwLiveContexts = () => {
    let n = 0;
    for (const ref of contextRefs) {
      const ctx = ref.deref();
      if (ctx && !ctx.isContextLost()) n++;
    }
    return n;
  };
  window.__lgwGlCreated = () => live.glCreated;
  window.__lgwGlLostEvents = () => glLostEvents;
  wrapGetContext(window.HTMLCanvasElement);
  wrapGetContext(window.OffscreenCanvas);

  if (window.Worker) {
    const W = window.Worker;
    window.Worker = class extends W {
      constructor(...args) {
        super(...args);
        live.workersCreated++;
      }
      terminate() {
        live.workersTerminated++;
        return super.terminate();
      }
      postMessage(message, ...rest) {
        if (message && message.type === "attach") live.workerSurfaces++;
        if (message && message.type === "detach") live.workerSurfaces--;
        return super.postMessage(message, ...rest);
      }
    };
  }

  const RO = window.ResizeObserver;
  window.ResizeObserver = class extends RO {
    constructor(cb) {
      super(cb);
      this.__targets = new Set();
      live.roObservers.add(this);
    }
    observe(target, options) {
      this.__targets.add(target);
      return super.observe(target, options);
    }
    unobserve(target) {
      this.__targets.delete(target);
      return super.unobserve(target);
    }
    disconnect() {
      this.__targets.clear();
      return super.disconnect();
    }
  };
  const MO = window.MutationObserver;
  window.MutationObserver = class extends MO {
    observe(target, options) {
      live.moActive.add(this);
      return super.observe(target, options);
    }
    disconnect() {
      live.moActive.delete(this);
      return super.disconnect();
    }
  };

  const rAF = window.requestAnimationFrame.bind(window);
  const cAF = window.cancelAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb) => {
    const id = rAF((t) => {
      live.raf.delete(id);
      cb(t);
    });
    live.raf.add(id);
    return id;
  };
  window.cancelAnimationFrame = (id) => {
    live.raf.delete(id);
    return cAF(id);
  };
  const sI = window.setInterval.bind(window);
  const cI = window.clearInterval.bind(window);
  window.setInterval = (...args) => {
    const id = sI(...args);
    live.intervals.add(id);
    return id;
  };
  window.clearInterval = (id) => {
    live.intervals.delete(id);
    return cI(id);
  };
  const sT = window.setTimeout.bind(window);
  const cT = window.clearTimeout.bind(window);
  window.setTimeout = (cb, ms, ...args) => {
    const id = sT(
      (...a) => {
        live.timeouts.delete(id);
        if (typeof cb === "function") cb(...a);
      },
      ms,
      ...args,
    );
    live.timeouts.add(id);
    return id;
  };
  window.clearTimeout = (id) => {
    live.timeouts.delete(id);
    return cT(id);
  };

  const label = (t) =>
    t === window
      ? "window"
      : t === document
        ? "document"
        : window.visualViewport && t === window.visualViewport
          ? "visualViewport"
          : window.MediaQueryList && t instanceof window.MediaQueryList
            ? "mediaQuery"
            : null;
  const capOf = (o) => (typeof o === "boolean" ? o : Boolean(o && o.capture));
  const add = EventTarget.prototype.addEventListener;
  const remove = EventTarget.prototype.removeEventListener;
  EventTarget.prototype.addEventListener = function addEventListener(type, l, o) {
    const where = label(this);
    if (where && l) {
      const cap = capOf(o);
      if (!live.listeners.some((e) => e.t === this && e.type === type && e.l === l && e.cap === cap)) {
        live.listeners.push({ t: this, where, type, l, cap });
      }
    }
    return add.call(this, type, l, o);
  };
  EventTarget.prototype.removeEventListener = function removeEventListener(type, l, o) {
    const cap = capOf(o);
    const i = live.listeners.findIndex((e) => e.t === this && e.type === type && e.l === l && e.cap === cap);
    if (i >= 0) live.listeners.splice(i, 1);
    return remove.call(this, type, l, o);
  };
  // MediaQueryList.addListener / removeListener forward to the EventTarget methods.

  window.__lgwLeaks = () => {
    const listeners = {};
    for (const e of live.listeners) {
      const k = `${e.where}:${e.type}${e.cap ? ":capture" : ""}`;
      listeners[k] = (listeners[k] ?? 0) + 1;
    }
    let roTargets = 0;
    for (const o of live.roObservers) roTargets += o.__targets.size;
    return {
      glCreated: live.glCreated,
      glLive: window.__lgwLiveContexts(),
      workersCreated: live.workersCreated,
      workersAlive: live.workersCreated - live.workersTerminated,
      workerSurfaces: live.workerSurfaces,
      resizeTargets: roTargets,
      mutationObservers: live.moActive.size,
      rafPending: live.raf.size,
      intervals: live.intervals.size,
      timeouts: live.timeouts.size,
      listeners,
      filters: document.querySelectorAll("filter").length,
      mirrors: document.querySelectorAll(".lgw-backdrop-mirror").length,
      lensMarkers: document.querySelectorAll("[data-lgw-lens]").length,
      elements: document.getElementsByTagName("*").length,
    };
  };
}

// Runs in the page: the modes.
async function runMode({ mode, engine, cycles }) {
  const { React, flushSync, createRoot, lgw, controllers } = window.__harness;
  const h = React.createElement;
  const host = document.getElementById("host");
  const frames = (n) =>
    new Promise((resolve) => {
      let left = n;
      const f = () => (--left <= 0 ? resolve() : requestAnimationFrame(f));
      requestAnimationFrame(f);
    });
  const settle = async () => {
    await frames(4);
    await new Promise((r) => setTimeout(r, 700));
    await frames(4);
  };
  const config = lgw.resolveGlassConfig({ engine });
  // React commits of the glass subtree (Profiler works in the development build).
  let commits = 0;
  const onRender = () => {
    commits++;
  };

  // A press, a 3 px+ drag past the middle and a release: lift, drag stretch, release springs and
  // the 200 ms click-suppress timer all start, and the unmount lands while they run.
  const dragSwitch = async (target) => {
    const r = target.getBoundingClientRect();
    const y = r.top + r.height / 2;
    const ev = (type, x) =>
      target.dispatchEvent(
        new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, button: 0, isPrimary: true, clientX: x, clientY: y }),
      );
    ev("pointerdown", r.left + 21);
    await frames(2);
    ev("pointermove", r.left + 30);
    await frames(1);
    ev("pointermove", r.left + 50);
    ev("pointerup", r.left + 50);
    await frames(2);
  };

  // F-1.8: a press on the first tab (the loupe blooms), a drag past the 10 px touch slop onto the
  // next tab (scrub, catch-up spring, drag-stretch rAF, cutout mask on Tier 2) and a release that
  // selects it; the unmount lands while the settle springs and the legibility schedule run.
  const dragTabBar = async (track) => {
    const tabs = track.querySelectorAll(".lgw-tab");
    const a = tabs[0].getBoundingClientRect();
    const b = tabs[1].getBoundingClientRect();
    const y = a.top + a.height / 2;
    const ev = (type, x) =>
      track.dispatchEvent(
        new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, button: 0, isPrimary: true, clientX: x, clientY: y }),
      );
    const x0 = a.left + a.width / 2;
    ev("pointerdown", x0);
    await frames(2);
    ev("pointermove", x0 + 14);
    await frames(1);
    ev("pointermove", b.left + b.width / 2);
    await frames(1);
    ev("pointerup", b.left + b.width / 2);
    await frames(2);
  };

  let mounted = null;
  // `idle`: hold the React mount, let it settle for 500 ms, then count the glass subtree's commits
  // over the next 700 ms into `idle.commits`. A settled page commits nothing.
  const once = async (idle = null) => {
    if (mode === "react-orb" || mode === "orb-controller" || mode === "react-tabbar-fused") {
      // Orb (F-1.6): the orb beside a tab bar in one container, so it joins the union and fuses.
      // Each cycle presses, pulls and releases the orb, then clicks it, which toggles `merged`, and
      // unmounts while the merge spring runs.
      const pressOrb = async (target) => {
        const r = target.getBoundingClientRect();
        const ev = (type, x, y) =>
          target.dispatchEvent(
            new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, button: 0, isPrimary: true, clientX: x, clientY: y }),
          );
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        ev("pointerdown", cx, cy);
        await frames(2);
        ev("pointermove", cx + 12, cy + 4);
        await frames(1);
        ev("pointerup", cx + 12, cy + 4);
        target.click();
        await frames(2);
      };
      // react-tabbar-fused: the same dock with the orb merged from the start, so the tab bar and the
      // orb are one fused union, and each cycle drags the tab bar from the first tab onto the second
      // (createTabBarController moves the union under it), then unmounts mid-spring.
      if (mode === "react-orb" || mode === "react-tabbar-fused") {
        const OrbDock = function OrbDock() {
          const [merged, setMerged] = React.useState(mode === "react-tabbar-fused");
          return h(lgw.GlassContainer, { id: "dock", style: { display: "flex", alignItems: "center", gap: 8, width: 380 } }, [
            h(lgw.GlassTabBar, {
              key: "bar",
              items: [
                { id: "a", label: "Home" },
                { id: "b", label: "Search" },
                { id: "c", label: "Library" },
              ],
              value: "a",
              onChange() {},
            }),
            h(lgw.GlassOrb, { key: "orb", merged, onClick: () => setMerged((m) => !m), "aria-label": "Search" }, "S"),
          ]);
        };
        const container = document.createElement("div");
        host.append(container);
        const rootApi = createRoot(container);
        flushSync(() =>
          rootApi.render(
            h(
              React.StrictMode,
              null,
              h(
                lgw.GlassStage,
                { fullscreen: false, engine },
                h(lgw.GlassStage.Chrome, null, h(React.Profiler, { id: "glass", onRender }, h(OrbDock))),
              ),
            ),
          ),
        );
        await frames(3);
        if (mode === "react-tabbar-fused") {
          // The union count the container reports while fused (absent on Tier 0, which draws no
          // union canvas), read before the drag: its capsules, 2 for the tab bar and the orb.
          const unionCount = container.querySelector(".lgw-container")?.getAttribute("data-lgw-union-count") ?? null;
          mounted ??= { snapshot: window.__lgwLeaks(), diag: { fused: unionCount } };
          await dragTabBar(container.querySelector(".lgw-tabbar__track"));
        } else {
          mounted ??= { snapshot: window.__lgwLeaks(), diag: null };
          await pressOrb(container.querySelector(".lgw-orb"));
        }
        rootApi.unmount();
        container.remove();
        return;
      }
      // orb-controller: the vanilla stage (GlassStage's Tier 0 markup), a container, a glass surface
      // standing in for the tab bar's pill, and GlassOrb's markup driven by createOrbController.
      const stageEl = document.createElement("div");
      stageEl.className = "lgw-stage";
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("class", "lgw-svg-host");
      svg.setAttribute("aria-hidden", "true");
      const canvas = document.createElement("canvas");
      canvas.className = "lgw-hic-canvas";
      canvas.setAttribute("layoutsubtree", "");
      const scene = document.createElement("div");
      scene.className = "lgw-hic-scene";
      scene.textContent = "Scene";
      const chrome = document.createElement("div");
      chrome.className = "lgw-hic-chrome";
      canvas.append(scene, chrome);
      stageEl.append(svg, canvas);
      host.append(stageEl);
      const s = controllers.createStageController(
        stageEl,
        { engine, fullscreen: false },
        { svgHost: svg, hic: { canvas, scene, chrome } },
      );
      if (s.getDiagnostics().tier !== "html-in-canvas") stageEl.append(chrome);
      const containerEl = document.createElement("div");
      containerEl.className = "lgw-container";
      containerEl.style.cssText = "display:flex;align-items:center;gap:8px;width:380px";
      const maskSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      maskSvg.setAttribute("class", "lgw-svg-host");
      const mask = document.createElementNS("http://www.w3.org/2000/svg", "mask");
      const maskPath = document.createElementNS("http://www.w3.org/2000/svg", "path");
      maskPath.setAttribute("fill", "#fff");
      mask.append(maskPath);
      maskSvg.append(mask);
      const unionWrap = document.createElement("div");
      unionWrap.className = "lgw-container__union";
      unionWrap.style.display = "none";
      const unionBackdrop = document.createElement("div");
      unionBackdrop.className = "lgw-container__union-backdrop";
      const unionMirror = document.createElement("canvas");
      unionMirror.className = "lgw-container__union-mirror";
      unionMirror.hidden = true;
      const surfaceCanvas = document.createElement("canvas");
      surfaceCanvas.className = "lgw-container__union-surface lgw-container__union-optics";
      unionWrap.append(unionBackdrop, unionMirror, surfaceCanvas);
      containerEl.append(maskSvg, unionWrap);
      chrome.append(containerEl);
      const c = controllers.createContainerController(
        { container: containerEl, maskSvg, mask, maskPath, unionWrap, unionBackdrop, unionMirror, surfaceCanvas },
        s,
        { id: "dock" },
      );
      const barEl = document.createElement("div");
      barEl.className = "lgw-glass-surface";
      barEl.style.cssText = "width:240px;height:60px";
      const barGlow = document.createElement("span");
      barGlow.className = "lgw-touch-glow";
      barGlow.setAttribute("aria-hidden", "true");
      barEl.append(barGlow, "Tabs");
      containerEl.append(barEl);
      const bar = controllers.createSurfaceController(barEl, s, c, {}, { glow: barGlow });
      const root = document.createElement("button");
      root.type = "button";
      root.className = "lgw-glass-surface lgw-orb lgw-orb--lg";
      root.setAttribute("aria-label", "Search");
      root.setAttribute("aria-pressed", "false");
      const scrim = document.createElement("span");
      scrim.className = "lgw-scrim";
      scrim.setAttribute("aria-hidden", "true");
      scrim.style.opacity = "0";
      const glow = document.createElement("span");
      glow.className = "lgw-touch-glow";
      glow.setAttribute("aria-hidden", "true");
      root.append(scrim, glow, "S");
      containerEl.append(root);
      let merged = false;
      const orb = controllers.createOrbController({ root, glow }, s, c, { merged });
      root.addEventListener("pointerdown", (e) => orb.pointerDown(e));
      root.addEventListener("pointermove", (e) => orb.pointerMove(e));
      for (const type of ["pointerup", "pointerleave", "pointercancel"]) root.addEventListener(type, () => orb.release());
      root.addEventListener("click", () => {
        merged = !merged;
        root.setAttribute("aria-pressed", String(merged));
        orb.update({ merged });
      });
      await frames(3);
      if (s.getDiagnostics().tier !== "html-in-canvas" && chrome.parentNode === canvas) stageEl.append(chrome);
      // No stage subscription yet (F-2): a vanilla host passes the stage's settled tier down.
      c.update({});
      bar.update({});
      orb.update({});
      await frames(3);
      mounted ??= {
        snapshot: window.__lgwLeaks(),
        diag: { tier: s.getDiagnostics().tier, fused: c.getDiagnostics().fused },
      };
      await pressOrb(root);
      orb.destroy();
      bar.destroy();
      c.destroy();
      s.destroy();
      stageEl.remove();
      return;
    }
    if (mode === "controller") {
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("class", "lgw-svg-host");
      svg.setAttribute("aria-hidden", "true");
      const el = document.createElement("div");
      el.style.cssText = "position:relative;width:220px;height:64px;border-radius:32px";
      host.append(svg, el);
      const c = controllers.createGlassController(el, svg, config, {});
      await frames(3);
      mounted ??= { snapshot: window.__lgwLeaks(), diag: c.getDiagnostics() };
      c.destroy();
      el.remove();
      svg.remove();
      return;
    }
    if (mode === "stage-controller") {
      // The markup GlassStage renders for Tier 0, driven by the vanilla stage controller.
      const stageEl = document.createElement("div");
      stageEl.className = "lgw-stage";
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("class", "lgw-svg-host");
      svg.setAttribute("aria-hidden", "true");
      const canvas = document.createElement("canvas");
      canvas.className = "lgw-hic-canvas";
      canvas.setAttribute("content", "drawable");
      canvas.setAttribute("layoutsubtree", "");
      const scene = document.createElement("div");
      scene.className = "lgw-hic-scene";
      scene.setAttribute("drawable", "");
      scene.textContent = "Scene";
      const chrome = document.createElement("div");
      chrome.className = "lgw-hic-chrome";
      chrome.setAttribute("drawable", "");
      chrome.textContent = "Chrome";
      canvas.append(scene, chrome);
      stageEl.append(svg, canvas);
      host.append(stageEl);
      const s = controllers.createStageController(
        stageEl,
        { engine, fullscreen: false },
        { svgHost: svg, hic: { canvas, scene, chrome } },
      );
      await frames(3);
      mounted ??= { snapshot: window.__lgwLeaks(), diag: { tier: s.getDiagnostics().tier } };
      s.destroy();
      stageEl.remove();
      return;
    }
    if (mode === "switch-controller") {
      // The vanilla stage (GlassStage's Tier 0 markup) and GlassSwitch's markup in its chrome layer,
      // driven by createSwitchController: the host renders the ghost track only on the content path.
      const stageEl = document.createElement("div");
      stageEl.className = "lgw-stage";
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("class", "lgw-svg-host");
      svg.setAttribute("aria-hidden", "true");
      const canvas = document.createElement("canvas");
      canvas.className = "lgw-hic-canvas";
      canvas.setAttribute("layoutsubtree", "");
      const scene = document.createElement("div");
      scene.className = "lgw-hic-scene";
      scene.textContent = "Scene";
      const chrome = document.createElement("div");
      chrome.className = "lgw-hic-chrome";
      canvas.append(scene, chrome);
      stageEl.append(svg, canvas);
      host.append(stageEl);
      const s = controllers.createStageController(
        stageEl,
        { engine, fullscreen: false },
        { svgHost: svg, hic: { canvas, scene, chrome } },
      );
      if (s.getDiagnostics().tier !== "html-in-canvas") stageEl.append(chrome);
      const el = (tag, className) => {
        const n = document.createElement(tag);
        n.className = className;
        n.setAttribute("aria-hidden", "true");
        return n;
      };
      const root = document.createElement("button");
      root.type = "button";
      root.className = "lgw-switch";
      root.setAttribute("role", "switch");
      root.setAttribute("aria-checked", "false");
      const track = el("span", "lgw-switch__track");
      const trackFill = el("span", "lgw-switch__track-fill");
      const markers = el("span", "lgw-switch__markers");
      markers.removeAttribute("aria-hidden");
      markers.append(el("span", "lgw-switch__marker-on"), el("span", "lgw-switch__marker-off"));
      markers.querySelectorAll("span").forEach((m) => m.removeAttribute("aria-hidden"));
      track.append(trackFill, markers);
      const thumb = el("span", "lgw-switch__thumb");
      const loupe = el("div", "lgw-glass-surface lgw-switch__loupe");
      const loupeGlow = el("span", "lgw-touch-glow");
      loupe.append(loupeGlow);
      root.append(track, thumb, loupe);
      chrome.append(root);
      let ghostTrack = null;
      let ghostFill = null;
      const syncGhost = (contentPath) => {
        if (contentPath && !ghostTrack) {
          const clip = el("div", "lgw-switch__content-clip");
          ghostTrack = el("div", "lgw-switch__ghost-track");
          ghostFill = el("span", "lgw-switch__track-fill");
          ghostFill.removeAttribute("aria-hidden");
          ghostTrack.append(ghostFill);
          clip.append(ghostTrack);
          loupe.append(clip);
        }
      };
      let checked = false;
      const c = controllers.createSwitchController(
        { root, trackFill, thumb, loupe, loupeGlow, ghostTrack: () => ghostTrack, ghostFill: () => ghostFill },
        s,
        {
          checked,
          onCheckedChange(next) {
            checked = next;
            root.setAttribute("aria-checked", String(next));
            c.update({ checked: next });
          },
        },
      );
      syncGhost(c.getDiagnostics().useContentPath);
      const forward = (type, fn) => root.addEventListener(type, fn);
      forward("pointerdown", (e) => c.pointerDown(e));
      forward("pointermove", (e) => c.pointerMove(e));
      forward("pointerup", (e) => c.pointerUp(e));
      forward("pointercancel", (e) => c.pointerCancel(e));
      forward("keydown", (e) => c.keyDown(e));
      forward("click", () => c.click());
      await frames(3);
      if (s.getDiagnostics().tier !== "html-in-canvas" && chrome.parentNode === canvas) stageEl.append(chrome);
      // No stage subscription yet (F-2): a vanilla host passes the stage's settled tier down.
      c.update({});
      syncGhost(c.getDiagnostics().useContentPath);
      await frames(3);
      mounted ??= {
        snapshot: window.__lgwLeaks(),
        diag: { tier: s.getDiagnostics().tier, contentPath: c.getDiagnostics().useContentPath },
      };
      await dragSwitch(root);
      c.destroy();
      s.destroy();
      stageEl.remove();
      return;
    }
    if (mode === "tabbar-controller") {
      // F-1.8: the vanilla stage (GlassStage's Tier 0 markup) and GlassTabBar's markup in its chrome
      // layer, driven by createTabBarController: the host renders the loupe's scrim and ghost bar
      // only on the content path, and re-renders aria-selected, tabindex and is-active on a change.
      const stageEl = document.createElement("div");
      stageEl.className = "lgw-stage";
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("class", "lgw-svg-host");
      svg.setAttribute("aria-hidden", "true");
      const canvas = document.createElement("canvas");
      canvas.className = "lgw-hic-canvas";
      canvas.setAttribute("layoutsubtree", "");
      const scene = document.createElement("div");
      scene.className = "lgw-hic-scene";
      scene.textContent = "Scene";
      const chrome = document.createElement("div");
      chrome.className = "lgw-hic-chrome";
      canvas.append(scene, chrome);
      stageEl.append(svg, canvas);
      host.append(stageEl);
      const s = controllers.createStageController(
        stageEl,
        { engine, fullscreen: false },
        { svgHost: svg, hic: { canvas, scene, chrome } },
      );
      if (s.getDiagnostics().tier !== "html-in-canvas") stageEl.append(chrome);
      const el = (tag, className, hidden = true) => {
        const n = document.createElement(tag);
        n.className = className;
        if (hidden) n.setAttribute("aria-hidden", "true");
        return n;
      };
      const items = [
        { id: "a", label: "Home" },
        { id: "b", label: "Search" },
        { id: "c", label: "Library" },
      ];
      const wrap = el("div", "lgw-tabbar-wrap", false);
      const bar = el("div", "lgw-glass-surface lgw-tabbar lgw-tabbar--compact", false);
      bar.setAttribute("role", "tablist");
      bar.setAttribute("aria-label", "Navigation tabs");
      const scrim = el("div", "lgw-scrim");
      scrim.style.opacity = "0";
      const barGlow = el("span", "lgw-touch-glow");
      const track = el("div", "lgw-tabbar__track", false);
      const thumb = el("div", "lgw-tabbar__thumb lgw-tabbar__thumb--refracting-loupe");
      const tabs = items.map((item) => {
        const b = el("button", "lgw-tab", false);
        b.type = "button";
        b.setAttribute("role", "tab");
        b.setAttribute("aria-label", item.label);
        const label = el("span", "lgw-tab__label", false);
        label.textContent = item.label;
        b.append(label);
        return b;
      });
      track.append(thumb, ...tabs);
      bar.append(scrim, barGlow, track);
      const loupe = el("div", "lgw-glass-surface lgw-loupe lgw-loupe--compact");
      const loupeGlow = el("span", "lgw-touch-glow");
      loupe.append(loupeGlow);
      wrap.append(bar, loupe);
      chrome.append(wrap);
      let ghostBar = null;
      const syncGhost = (contentPath) => {
        if (!contentPath || ghostBar) return;
        loupe.classList.add("is-aave-content");
        const loupeScrim = el("div", "lgw-scrim");
        loupeScrim.style.opacity = "0";
        const clip = el("div", "lgw-loupe__content-clip");
        ghostBar = el("div", "lgw-loupe__ghost-bar lgw-tabbar--compact");
        ghostBar.inert = true;
        const ghostTrack = el("div", "lgw-tabbar__track", false);
        for (const item of items) {
          const t = el("div", "lgw-tab", false);
          const label = el("span", "lgw-tab__label", false);
          label.textContent = item.label;
          t.append(label);
          ghostTrack.append(t);
        }
        ghostBar.append(ghostTrack);
        clip.append(ghostBar);
        loupe.prepend(loupeScrim);
        loupe.append(clip);
      };
      let value = "a";
      const paint = (snap) => {
        bar.classList.toggle("is-scrubbing", snap.scrubbing);
        loupe.classList.toggle("is-lifted", snap.loupeLifted);
        tabs.forEach((t, i) => {
          t.setAttribute("aria-selected", String(i === snap.activeIndex));
          t.tabIndex = i === snap.activeIndex ? 0 : -1;
          t.classList.toggle("is-active", i === snap.shownIndex);
        });
      };
      const c = controllers.createTabBarController(
        { root: wrap, bar, barGlow, track, thumb, tabs, loupe, loupeGlow, ghostBar: () => ghostBar },
        s,
        null,
        {
          items,
          value,
          onChange(next) {
            value = next;
            c.update({ value: next });
            paint(c.getDiagnostics());
          },
        },
      );
      syncGhost(c.getDiagnostics().useContentPath);
      paint(c.getDiagnostics());
      const forward = (type, fn) => track.addEventListener(type, fn);
      forward("pointerdown", (e) => c.pointerDown(e));
      forward("pointermove", (e) => c.pointerMove(e));
      forward("pointerup", (e) => c.pointerUp(e));
      forward("pointercancel", (e) => c.pointerCancel(e));
      forward("keydown", (e) => c.keyDown(e));
      tabs.forEach((t, i) => t.addEventListener("click", () => c.tabClick(i)));
      await frames(3);
      if (s.getDiagnostics().tier !== "html-in-canvas" && chrome.parentNode === canvas) stageEl.append(chrome);
      // No stage subscription yet (F-2): a vanilla host passes the stage's settled tier down.
      c.update({});
      syncGhost(c.getDiagnostics().useContentPath);
      c.update({});
      paint(c.getDiagnostics());
      await frames(3);
      mounted ??= {
        snapshot: window.__lgwLeaks(),
        diag: { tier: s.getDiagnostics().tier, contentPath: c.getDiagnostics().useContentPath },
      };
      await dragTabBar(track);
      c.destroy();
      s.destroy();
      stageEl.remove();
      return;
    }
    if (mode === "container-controller" || mode === "surface-controller") {
      // The vanilla stage (with GlassStage's Tier 0 markup), then a container with two surfaces, or
      // one surface alone, in its chrome layer: the markup GlassContainer and GlassSurface render.
      const stageEl = document.createElement("div");
      stageEl.className = "lgw-stage";
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("class", "lgw-svg-host");
      svg.setAttribute("aria-hidden", "true");
      const canvas = document.createElement("canvas");
      canvas.className = "lgw-hic-canvas";
      canvas.setAttribute("layoutsubtree", "");
      const scene = document.createElement("div");
      scene.className = "lgw-hic-scene";
      scene.textContent = "Scene";
      const chrome = document.createElement("div");
      chrome.className = "lgw-hic-chrome";
      canvas.append(scene, chrome);
      stageEl.append(svg, canvas);
      host.append(stageEl);
      const s = controllers.createStageController(
        stageEl,
        { engine, fullscreen: false },
        { svgHost: svg, hic: { canvas, scene, chrome } },
      );
      // Off Tier 0 a canvas's children get no layout: GlassStage renders its chrome outside the
      // canvas there, and so does a vanilla host.
      if (s.getDiagnostics().tier !== "html-in-canvas") stageEl.append(chrome);
      const surfaceEl = (label) => {
        const el = document.createElement("div");
        el.className = "lgw-glass-surface";
        el.style.cssText = "width:110px;height:48px";
        const glow = document.createElement("span");
        glow.className = "lgw-touch-glow";
        glow.setAttribute("aria-hidden", "true");
        el.append(glow, label);
        return { el, glow };
      };
      let c = null;
      let parent = chrome;
      if (mode === "container-controller") {
        const containerEl = document.createElement("div");
        containerEl.className = "lgw-container";
        containerEl.style.cssText = "display:flex;gap:8px;width:240px";
        const maskSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        maskSvg.setAttribute("class", "lgw-svg-host");
        const mask = document.createElementNS("http://www.w3.org/2000/svg", "mask");
        const maskPath = document.createElementNS("http://www.w3.org/2000/svg", "path");
        maskPath.setAttribute("fill", "#fff");
        mask.append(maskPath);
        maskSvg.append(mask);
        const unionWrap = document.createElement("div");
        unionWrap.className = "lgw-container__union";
        unionWrap.style.display = "none";
        const unionBackdrop = document.createElement("div");
        unionBackdrop.className = "lgw-container__union-backdrop";
        const unionMirror = document.createElement("canvas");
        unionMirror.className = "lgw-container__union-mirror";
        unionMirror.hidden = true;
        const surfaceCanvas = document.createElement("canvas");
        surfaceCanvas.className = "lgw-container__union-surface lgw-container__union-optics";
        unionWrap.append(unionBackdrop, unionMirror, surfaceCanvas);
        containerEl.append(maskSvg, unionWrap);
        chrome.append(containerEl);
        c = controllers.createContainerController(
          { container: containerEl, maskSvg, mask, maskPath, unionWrap, unionBackdrop, unionMirror, surfaceCanvas },
          s,
          { id: "dock" },
        );
        parent = containerEl;
      }
      const glasses = (mode === "container-controller" ? ["A", "B"] : ["Glass"]).map((label) => {
        const { el, glow } = surfaceEl(label);
        parent.append(el);
        return controllers.createSurfaceController(el, s, c, {}, { glow });
      });
      await frames(3);
      // When Tier 0 falls back (Chrome: texture verify), React's GlassStage remounts its chrome
      // outside the canvas; a vanilla host moves it out.
      if (s.getDiagnostics().tier !== "html-in-canvas" && chrome.parentNode === canvas) stageEl.append(chrome);
      // No stage subscription yet (F-2): a vanilla host passes the stage's settled tier down.
      c?.update({});
      for (const g of glasses) g.update({});
      await frames(3);
      mounted ??= {
        snapshot: window.__lgwLeaks(),
        diag: { tier: s.getDiagnostics().tier, fused: c?.getDiagnostics().fused ?? null },
      };
      for (const g of glasses) g.destroy();
      c?.destroy();
      s.destroy();
      stageEl.remove();
      return;
    }
    const container = document.createElement("div");
    host.append(container);
    const rootApi = createRoot(container);
    const glass =
      mode === "react-stage"
        ? h("div", { style: { width: 220, height: 64 } }, "Scene")
        : mode === "react-container"
        ? h(lgw.GlassContainer, { id: "dock", style: { display: "flex", gap: 8, width: 240 } }, [
            h(lgw.GlassSurface, { key: "a", style: { width: 110, height: 48 } }, "A"),
            h(lgw.GlassSurface, { key: "b", style: { width: 110, height: 48 } }, "B"),
          ])
        : mode === "react-switch"
        ? h(function SwitchHost() {
            const [checked, setChecked] = React.useState(false);
            return h(lgw.GlassSwitch, { checked, onCheckedChange: setChecked, "aria-label": "Switch" });
          })
        : mode === "react-tabbar"
        ? h(lgw.GlassTabBar, {
            items: [
              { id: "a", label: "Home" },
              { id: "b", label: "Search" },
              { id: "c", label: "Library" },
            ],
            value: "a",
            onChange() {},
          })
        : h(lgw.GlassSurface, { style: { width: 220, height: 64 } }, "Glass");
    flushSync(() =>
      rootApi.render(
        h(
          React.StrictMode,
          null,
          h(
            lgw.GlassStage,
            { fullscreen: false, engine },
            mode === "react-stage"
              ? [
                  h(React.Profiler, { id: "glass", onRender, key: "scene" }, glass),
                  h(lgw.GlassStage.Chrome, { key: "chrome" }, h("span", null, "Chrome")),
                ]
              : h(lgw.GlassStage.Chrome, null, h(React.Profiler, { id: "glass", onRender }, glass)),
          ),
        ),
      ),
    );
    await frames(3);
    mounted ??= { snapshot: window.__lgwLeaks(), diag: null };
    if (mode === "react-switch") await dragSwitch(container.querySelector(".lgw-switch"));
    if (mode === "react-tabbar") await dragTabBar(container.querySelector(".lgw-tabbar__track"));
    if (idle) {
      await new Promise((r) => setTimeout(r, 500));
      const before = commits;
      await new Promise((r) => setTimeout(r, 700));
      idle.commits = commits - before;
    }
    rootApi.unmount();
    container.remove();
  };

  for (let i = 0; i < 3; i++) await once();
  await settle();
  const baseline = window.__lgwLeaks();
  mounted = null;
  commits = 0;
  const t0 = performance.now();
  for (let i = 0; i < cycles; i++) await once();
  const ms = performance.now() - t0;
  const commitsPerMount = commits / cycles;
  // GlassTabBar syncs its config to the stage; the two must settle, not re-render each other.
  let idleCommits = null;
  if (mode === "react-tabbar") {
    const idle = { commits: 0 };
    await once(idle);
    idleCommits = idle.commits;
  }
  await settle();
  const after = window.__lgwLeaks();
  return { baseline, after, mounted, ms, commitsPerMount, idleCommits };
}

// Runs in the page: the union surface canvas must paint the same union when a container is created
// again on it. `same-canvas`: the canvas stays in the document (StrictMode's cleanup + setup, an
// effect re-run). `reinserted`: the canvas leaves the document and the same element comes back (a
// host that caches DOM, e.g. a router or a tab panel). Each is compared with a fresh mount. The union
// renders in one shared WebGL2 context and the canvas shows it through 2D, so no re-create may make
// a WebGL context, and the canvas must end its life as it began, but for its size.
async function runRecreate({ engine }) {
  const { controllers } = window.__harness;
  const host = document.getElementById("host");
  const frames = (n) =>
    new Promise((resolve) => {
      let left = n;
      const f = () => (--left <= 0 ? resolve() : requestAnimationFrame(f));
      requestAnimationFrame(f);
    });
  const settle = async () => {
    await frames(4);
    await new Promise((r) => setTimeout(r, 300));
    await frames(4);
  };
  const stageEl = document.createElement("div");
  stageEl.className = "lgw-stage";
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "lgw-svg-host");
  svg.setAttribute("aria-hidden", "true");
  const chrome = document.createElement("div");
  chrome.className = "lgw-hic-chrome";
  stageEl.append(svg, chrome);
  host.append(stageEl);
  const s = controllers.createStageController(stageEl, { engine, fullscreen: false }, { svgHost: svg });

  const containerEl = document.createElement("div");
  containerEl.className = "lgw-container";
  containerEl.style.cssText = "display:flex;gap:8px;width:240px";
  const maskSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  maskSvg.setAttribute("class", "lgw-svg-host");
  const mask = document.createElementNS("http://www.w3.org/2000/svg", "mask");
  const maskPath = document.createElementNS("http://www.w3.org/2000/svg", "path");
  maskPath.setAttribute("fill", "#fff");
  mask.append(maskPath);
  maskSvg.append(mask);
  const unionWrap = document.createElement("div");
  unionWrap.className = "lgw-container__union";
  unionWrap.style.display = "none";
  const unionBackdrop = document.createElement("div");
  unionBackdrop.className = "lgw-container__union-backdrop";
  const unionMirror = document.createElement("canvas");
  unionMirror.className = "lgw-container__union-mirror";
  unionMirror.hidden = true;
  const surfaceCanvas = document.createElement("canvas");
  surfaceCanvas.className = "lgw-container__union-surface lgw-container__union-optics";
  unionWrap.append(unionBackdrop, unionMirror, surfaceCanvas);
  containerEl.append(maskSvg, unionWrap);
  const surfaces = ["A", "B"].map((label) => {
    const el = document.createElement("div");
    el.className = "lgw-glass-surface";
    el.style.cssText = "width:110px;height:48px";
    const glow = document.createElement("span");
    glow.className = "lgw-touch-glow";
    glow.setAttribute("aria-hidden", "true");
    el.append(glow, label);
    containerEl.append(el);
    return { el, glow };
  });
  chrome.append(containerEl);
  const nodes = { container: containerEl, maskSvg, mask, maskPath, unionWrap, unionBackdrop, unionMirror, surfaceCanvas };

  let c = null;
  let glasses = [];
  const mount = async () => {
    c = controllers.createContainerController(nodes, s, { id: "dock" });
    glasses = surfaces.map(({ el, glow }) => controllers.createSurfaceController(el, s, c, {}, { glow }));
    await frames(3);
    c.update({});
    for (const g of glasses) g.update({});
    await settle();
  };
  const unmount = () => {
    for (const g of glasses) g.destroy();
    c.destroy();
  };
  // The union canvas's pixels (a 2D canvas keeps its last frame).
  const unionCanvases = () => [...unionWrap.querySelectorAll("canvas.lgw-container__union-surface")];
  const capture = () => {
    const target = surfaceCanvas;
    const w = target.width;
    const h = target.height;
    const probe = document.createElement("canvas");
    probe.width = w;
    probe.height = h;
    const ctx = probe.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(target, 0, 0);
    const data = ctx.getImageData(0, 0, w, h).data;
    let covered = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] > 0) covered++;
    return {
      w,
      h,
      data,
      covered,
      union: c.getDiagnostics().fused,
      shown: unionCanvases().filter((el) => getComputedStyle(el).display !== "none").length,
      glCreated: window.__lgwGlCreated(),
    };
  };
  const compare = (a, b) => {
    if (a.w !== b.w || a.h !== b.h) return { sameSize: false, maxDelta: 255, diffPixels: a.w * a.h };
    let maxDelta = 0;
    let diffPixels = 0;
    for (let i = 0; i < a.data.length; i += 4) {
      let d = 0;
      for (let k = 0; k < 4; k++) d = Math.max(d, Math.abs(a.data[i + k] - b.data[i + k]));
      if (d) diffPixels++;
      maxDelta = Math.max(maxDelta, d);
    }
    return { sameSize: true, maxDelta, diffPixels };
  };
  const summary = (x) => ({
    size: `${x.w}x${x.h}`,
    covered: x.covered,
    fused: x.union,
    shown: x.shown,
    glCreated: x.glCreated,
  });

  // Serialised DOM: the host's canvas, and every union-surface canvas in the wrap.
  const serialise = () => ({
    host: surfaceCanvas.outerHTML,
    surfaces: unionCanvases()
      .map((el) => el.outerHTML)
      .join(""),
  });
  // Attribute names whose values differ between two serialised canvases.
  const attrDiff = (a, b) => {
    const attrs = (html) => {
      const t = document.createElement("template");
      t.innerHTML = html;
      return Object.fromEntries([...t.content.firstElementChild.attributes].map((x) => [x.name, x.value]));
    };
    const x = attrs(a);
    const y = attrs(b);
    return [...new Set([...Object.keys(x), ...Object.keys(y)])].filter((k) => x[k] !== y[k]).sort();
  };
  const pristine = serialise();
  const glBefore = window.__lgwGlCreated();
  await mount();
  const fresh = capture();
  unmount();
  await settle(); // the container paints on a later frame than its effects: keep the gap real
  await mount();
  const sameCanvas = capture();
  unmount();
  containerEl.remove();
  await settle();
  chrome.append(containerEl);
  const beforeReinsertMount = serialise();
  await mount();
  const reinserted = capture();
  unmount();
  await settle();
  const afterReinsert = serialise();
  const afterReinsertUnmount = {
    canvases: unionCanvases().length,
    hostDisplay: surfaceCanvas.style.display,
    // The re-created container leaves the host canvas and the wrap byte for byte as it found them.
    hostSame: afterReinsert.host === beforeReinsertMount.host,
    surfacesSame: afterReinsert.surfaces === beforeReinsertMount.surfaces,
    hostBefore: beforeReinsertMount.host,
    hostAfter: afterReinsert.host,
  };
  s.destroy();
  stageEl.remove();
  await settle();
  return {
    afterReinsertUnmount,
    // Whole life (before the first mount, after the last unmount): only the canvas's own drawing-
    // buffer size (width / height, set by every paint, on main too) may differ.
    lifecycleAttrDiff: attrDiff(pristine.host, surfaceCanvas.outerHTML),
    // WebGL contexts made by the first mount, and by the two re-creates after it.
    glByFirstMount: fresh.glCreated - glBefore,
    glByRecreates: reinserted.glCreated - fresh.glCreated,
    fresh: summary(fresh),
    sameCanvas: { ...summary(sameCanvas), ...compare(fresh, sameCanvas) },
    reinserted: { ...summary(reinserted), ...compare(fresh, reinserted) },
    liveAtEnd: window.__lgwLiveContexts(),
  };
}

// Runs in the page: `count` fused containers stay mounted while another WebGL2 context (a stand-in
// for the lens context) draws every frame. WebKit allows 16 active contexts and frees a slot only
// on GC; Chrome recycles the oldest context, live or not. No context may be lost, no "too many
// active WebGL contexts" may be logged, and every union must stay painted.
async function runMany({ engine, count }) {
  const { controllers } = window.__harness;
  const host = document.getElementById("host");
  const frames = (n) =>
    new Promise((resolve) => {
      let left = n;
      const f = () => (--left <= 0 ? resolve() : requestAnimationFrame(f));
      requestAnimationFrame(f);
    });
  const stageEl = document.createElement("div");
  stageEl.className = "lgw-stage";
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "lgw-svg-host");
  svg.setAttribute("aria-hidden", "true");
  const chrome = document.createElement("div");
  chrome.className = "lgw-hic-chrome";
  chrome.style.cssText = "display:flex;flex-wrap:wrap;gap:6px;width:880px";
  stageEl.append(svg, chrome);
  host.append(stageEl);
  const s = controllers.createStageController(stageEl, { engine, fullscreen: false }, { svgHost: svg });

  // The busy context: in the document, drawing every frame.
  const busyCanvas = document.createElement("canvas");
  busyCanvas.width = 64;
  busyCanvas.height = 64;
  host.append(busyCanvas);
  const busy = busyCanvas.getContext("webgl2");
  let busyLostEvents = 0;
  busyCanvas.addEventListener("webglcontextlost", () => busyLostEvents++);
  let spinning = true;
  const spin = (t) => {
    if (!spinning) return;
    if (!busy.isContextLost()) {
      busy.clearColor((t % 1000) / 1000, 0.5, 0.5, 1);
      busy.clear(busy.COLOR_BUFFER_BIT);
    }
    requestAnimationFrame(spin);
  };
  requestAnimationFrame(spin);

  const mounted = [];
  for (let i = 0; i < count; i++) {
    const containerEl = document.createElement("div");
    containerEl.className = "lgw-container";
    containerEl.style.cssText = "display:flex;gap:4px;width:128px";
    const maskSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    maskSvg.setAttribute("class", "lgw-svg-host");
    const mask = document.createElementNS("http://www.w3.org/2000/svg", "mask");
    const maskPath = document.createElementNS("http://www.w3.org/2000/svg", "path");
    maskPath.setAttribute("fill", "#fff");
    mask.append(maskPath);
    maskSvg.append(mask);
    const unionWrap = document.createElement("div");
    unionWrap.className = "lgw-container__union";
    unionWrap.style.display = "none";
    const unionBackdrop = document.createElement("div");
    unionBackdrop.className = "lgw-container__union-backdrop";
    const unionMirror = document.createElement("canvas");
    unionMirror.className = "lgw-container__union-mirror";
    unionMirror.hidden = true;
    const surfaceCanvas = document.createElement("canvas");
    surfaceCanvas.className = "lgw-container__union-surface lgw-container__union-optics";
    unionWrap.append(unionBackdrop, unionMirror, surfaceCanvas);
    containerEl.append(maskSvg, unionWrap);
    const surfaces = ["A", "B"].map((label) => {
      const el = document.createElement("div");
      el.className = "lgw-glass-surface";
      el.style.cssText = "width:60px;height:28px";
      const glow = document.createElement("span");
      glow.className = "lgw-touch-glow";
      glow.setAttribute("aria-hidden", "true");
      el.append(glow, label);
      containerEl.append(el);
      return { el, glow };
    });
    chrome.append(containerEl);
    const nodes = { container: containerEl, maskSvg, mask, maskPath, unionWrap, unionBackdrop, unionMirror, surfaceCanvas };
    const c = controllers.createContainerController(nodes, s, { id: `dock-${i}` });
    const glasses = surfaces.map(({ el, glow }) => controllers.createSurfaceController(el, s, c, {}, { glow }));
    mounted.push({ c, glasses, surfaceCanvas });
  }
  await frames(3);
  for (const m of mounted) {
    m.c.update({});
    for (const g of m.glasses) g.update({});
  }
  await frames(120); // ~2 s with the busy context drawing every frame
  await new Promise((r) => setTimeout(r, 300));
  await frames(4);
  const probe = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  let fused = 0;
  let blank = 0;
  for (const m of mounted) {
    if (!m.c.getDiagnostics().fused) continue;
    fused++;
    const { width: w, height: h } = m.surfaceCanvas;
    probe.canvas.width = w;
    probe.canvas.height = h;
    probe.clearRect(0, 0, w, h);
    probe.drawImage(m.surfaceCanvas, 0, 0);
    const d = probe.getImageData(0, 0, w, h).data;
    let covered = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 0) covered++;
    if (covered === 0) blank++;
  }
  const result = {
    count,
    fused,
    blank,
    busyLost: busy.isContextLost(),
    busyLostEvents,
    lostEvents: window.__lgwGlLostEvents(),
    glCreated: window.__lgwGlCreated(),
    glLive: window.__lgwLiveContexts(),
  };
  spinning = false;
  for (const m of mounted) {
    for (const g of m.glasses) g.destroy();
    m.c.destroy();
  }
  s.destroy();
  stageEl.remove();
  busyCanvas.remove();
  return result;
}

const STAGE_ENGINES = ["auto", "html-in-canvas", "svg-backdrop", "svg-content", "gpu-scene"];
const modes = [
  ...(hasControllers
    ? [
        { mode: "controller", engine: "auto" },
        { mode: "controller", engine: "gpu-scene" },
      ]
    : []),
  { mode: "react-surface", engine: "auto" },
  { mode: "react-surface", engine: "gpu-scene" },
  // GlassStage with no material props + GlassTabBar: the stage takes the tab bar's config. Its idle
  // check needs 0 commits once settled, on Tier 0 (auto on Chrome), Tier 1 and Tier 2.
  ...["auto", "svg-backdrop", "svg-content"].map((engine) => ({ mode: "react-tabbar", engine })),
  // Container and surface (F-1.3): GlassStage + GlassContainer with two GlassSurfaces, and
  // GlassStage + one GlassSurface, per tier (react-surface auto and gpu-scene are above).
  ...STAGE_ENGINES.map((engine) => ({ mode: "react-container", engine })),
  ...["html-in-canvas", "svg-backdrop", "svg-content"].map((engine) => ({ mode: "react-surface", engine })),
  ...(hasContainerController
    ? STAGE_ENGINES.flatMap((engine) => [
        { mode: "container-controller", engine },
        { mode: "surface-controller", engine },
      ])
    : []),
  // Switch (F-1.4): GlassStage + GlassSwitch, and the vanilla stage + createSwitchController, per
  // tier. Each cycle presses, drags past the middle and releases, then unmounts mid-spring.
  ...STAGE_ENGINES.map((engine) => ({ mode: "react-switch", engine })),
  ...(hasSwitchController ? STAGE_ENGINES.map((engine) => ({ mode: "switch-controller", engine })) : []),
  // Tab bar (F-1.8): GlassStage + GlassTabBar (react-tabbar above, plus the two engines it lacked),
  // and the vanilla stage + createTabBarController, per tier. Each cycle presses the first tab,
  // scrubs onto the second and releases, then unmounts mid-spring.
  ...["html-in-canvas", "gpu-scene"].map((engine) => ({ mode: "react-tabbar", engine })),
  ...(hasControllers &&
  readFileSync(path.join(pkgRoot, "dist/controllers/index.js"), "utf8").includes("createTabBarController")
    ? STAGE_ENGINES.map((engine) => ({ mode: "tabbar-controller", engine }))
    : []),
  // Stage only (F-1.2): GlassStage with no glass in it, per tier. On Chrome, auto and
  // html-in-canvas are Tier 0 (HicStage); WebKit and Firefox resolve them to Tier 2.
  ...STAGE_ENGINES.map((engine) => ({ mode: "react-stage", engine })),
  ...(hasStageController ? STAGE_ENGINES.map((engine) => ({ mode: "stage-controller", engine })) : []),
  // Orb (F-1.6): GlassStage + GlassContainer with GlassTabBar and GlassOrb, and the vanilla stage +
  // container + surface + createOrbController, per tier. Each cycle presses, pulls, releases and
  // clicks the orb (toggling merged), then unmounts mid-spring.
  ...STAGE_ENGINES.map((engine) => ({ mode: "react-orb", engine })),
  ...(hasOrbController ? STAGE_ENGINES.map((engine) => ({ mode: "orb-controller", engine })) : []),
  // Fused tab bar (union leak fix): react-orb's dock with the orb merged, each cycle drags the tab
  // bar onto its second tab, per tier; the union count while fused is shown beside it.
  ...STAGE_ENGINES.map((engine) => ({ mode: "react-tabbar-fused", engine })),
];

const launchers = {
  chrome: () => chromium.launch({ channel: process.env.CHANNEL || "chrome", headless: true }),
  webkit: () => webkit.launch(webkitPath ? { executablePath: webkitPath } : {}),
  // FIREFOX_PATH: an exact Firefox build, e.g. the installed one verify-firefox.mjs drives.
  firefox: () =>
    firefox.launch({
      channel: process.env.FIREFOX_CHANNEL ?? "moz-firefox",
      ...(process.env.FIREFOX_PATH ? { executablePath: process.env.FIREFOX_PATH } : {}),
    }),
};

// What must come back: everything but the running totals of contexts and Workers created.
// Live contexts are checked on their own below (GC can drop a leaked one at any time).
const steady = (s) =>
  Object.fromEntries(
    Object.entries(s).filter(([k]) => k !== "glCreated" && k !== "workersCreated" && k !== "glLive"),
  );

let failures = 0;
const report = { package: path.relative(root, pkgRoot) || ".", cycles, results: [] };
for (const engineName of engines) {
  const browser = await launchers[engineName]();
  const version = browser.version();
  for (const m of modes) {
    if (onlyModes && !onlyModes.includes(m.mode)) continue;
    const page = await browser.newPage({ viewport: { width: 900, height: 600 }, deviceScaleFactor: 2 });
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    await page.addInitScript(instrument);
    await page.goto(base);
    await page.waitForFunction(() => Boolean(window.__harness));
    const r = await page.evaluate(runMode, { ...m, cycles });
    const label = `[${engineName} ${version}] ${m.mode} engine=${m.engine}`;
    const same = JSON.stringify(steady(r.after)) === JSON.stringify(steady(r.baseline));
    const newGl = r.after.glCreated - r.baseline.glCreated;
    const liveGl = r.after.glLive - r.baseline.glLive;
    const newWorkers = r.after.workersCreated - r.baseline.workersCreated;
    const ref = baselineReport?.results.find(
      (x) => x.engine === engineName && x.mode === m.mode && x.engineOption === m.engine,
    );
    let creationOk;
    let parity = "";
    if (m.mode === "controller") {
      creationOk = newGl === 0 && newWorkers === 0;
    } else if (m.mode === "stage-controller") {
      // Same WebGL contexts per cycle as the React GlassStage in this run (Tier 0 makes one per
      // mount on both), no Workers, and the same tier.
      const react = report.results.find(
        (x) => x.engine === engineName && x.mode === "react-stage" && x.engineOption === m.engine,
      );
      creationOk = newWorkers === 0 && react !== undefined && newGl === react.newGl;
      parity = `, React GlassStage in this run: contexts ${react?.newGl}, tier ${r.mounted.diag?.tier}`;
    } else if (m.mode === "switch-controller") {
      // As the container controllers: the vanilla stage never remounts its children on a Tier 0
      // fallback, so contexts per cycle may differ from React's, but must not pile up; no Worker.
      const react = report.results.find(
        (x) => x.engine === engineName && x.mode === "react-switch" && x.engineOption === m.engine,
      );
      creationOk = newWorkers === 0 && newGl % cycles === 0;
      parity = `, contexts per cycle ${newGl / cycles} (React react-switch in this run: ${react ? react.newGl / cycles : "n/a"}), tier ${r.mounted.diag?.tier}, content path ${r.mounted.diag?.contentPath}`;
    } else if (m.mode === "orb-controller") {
      // Orb (F-1.6): as the container controllers, contexts per cycle must not pile up; no Worker.
      const react = report.results.find(
        (x) => x.engine === engineName && x.mode === "react-orb" && x.engineOption === m.engine,
      );
      creationOk = newWorkers === 0 && newGl % cycles === 0;
      parity = `, contexts per cycle ${newGl / cycles} (React react-orb in this run: ${react ? react.newGl / cycles : "n/a"}), tier ${r.mounted.diag?.tier}, fused ${r.mounted.diag?.fused}`;
    } else if (m.mode === "tabbar-controller") {
      // As the switch: contexts per cycle may differ from React's on a Tier 0 fallback, but must
      // not pile up; no Worker.
      const react = report.results.find(
        (x) => x.engine === engineName && x.mode === "react-tabbar" && x.engineOption === m.engine,
      );
      creationOk = newWorkers === 0 && newGl % cycles === 0;
      parity = `, contexts per cycle ${newGl / cycles} (React react-tabbar in this run: ${react ? react.newGl / cycles : "n/a"}), tier ${r.mounted.diag?.tier}, content path ${r.mounted.diag?.contentPath}`;
    } else if (m.mode === "container-controller" || m.mode === "surface-controller") {
      // The vanilla stage never remounts its children when Tier 0 falls back (React does), so its
      // WebGL requests per cycle can differ from React's. They must be the same every cycle (no
      // context piles up), with no Worker; React's count in this run is shown beside it.
      const reactMode = m.mode === "container-controller" ? "react-container" : "react-surface";
      const react = report.results.find(
        (x) => x.engine === engineName && x.mode === reactMode && x.engineOption === m.engine,
      );
      creationOk = newWorkers === 0 && newGl % cycles === 0;
      parity = `, contexts per cycle ${newGl / cycles} (React ${reactMode} in this run: ${react ? react.newGl / cycles : "n/a"}), tier ${r.mounted.diag?.tier}, fused ${r.mounted.diag?.fused}`;
    } else if (m.mode === "react-tabbar-fused" && !ref) {
      creationOk = newWorkers === 0;
      parity = `, union count while fused ${r.mounted.diag?.fused}`;
    } else if (ref) {
      const mountedSame =
        JSON.stringify(steady(ref.mounted.snapshot)) === JSON.stringify(steady(r.mounted.snapshot));
      creationOk = newGl === ref.newGl && newWorkers === ref.newWorkers && mountedSame;
      parity = `, baseline build: contexts ${ref.newGl}, Workers ${ref.newWorkers}, mounted counts equal ${mountedSame}`;
      if (!mountedSame) {
        console.log("  mounted (baseline build)", JSON.stringify(steady(ref.mounted.snapshot)));
        console.log("  mounted (this build)    ", JSON.stringify(steady(r.mounted.snapshot)));
      }
    } else if (baselineReport) {
      // With BASELINE every React mode must have its counterpart there: parity is required.
      creationOk = false;
      parity = ", no matching mode in BASELINE (run this script on the baseline build too)";
    } else {
      creationOk = newWorkers === 0;
      if (newGl) parity = " (GlassStage Tier 0 context per mount; pass BASELINE to check parity)";
    }
    const known = errors.filter((e) =>
      KNOWN_WARNINGS.some((k) => k.modes.includes(m.mode) && k.match.test(e)),
    );
    const unknown = errors.filter((e) => !known.includes(e));
    if (known.length) parity += `, known baseline warnings ${known.length}`;
    const settled = r.idleCommits === null || r.idleCommits === 0;
    if (r.idleCommits !== null) parity += `, commits while idle ${r.idleCommits}`;
    const ok = same && creationOk && settled && unknown.length === 0;
    if (!ok) failures++;
    console.log(
      `${ok ? "PASS" : "FAIL"} ${label}: ${cycles} cycles in ${Math.round(r.ms)} ms, ${r.commitsPerMount} React commits per mount, back to baseline ${same}, new WebGL contexts ${newGl} (still live ${liveGl}), new Workers ${newWorkers}, page errors ${unknown.length}${parity}`,
    );
    if (!same) {
      console.log("  baseline", JSON.stringify(steady(r.baseline)));
      console.log("  after   ", JSON.stringify(steady(r.after)));
    }
    if (unknown.length) console.log("  errors", unknown.slice(0, 5));
    if (known.length) {
      const k = KNOWN_WARNINGS.find((w) => w.match.test(known[0]));
      console.log(`  known: ${k.why}`);
    }
    report.results.push({
      engine: engineName,
      version,
      mode: m.mode,
      engineOption: m.engine,
      ok,
      newGl,
      liveGl,
      newWorkers,
      errors,
      ...r,
    });
    await page.close();
  }
  // Re-creating a container on the same union canvas paints the same union (see runRecreate).
  if (hasContainerController && (!onlyModes || onlyModes.includes("container-recreate"))) {
    for (const engine of ["svg-backdrop", "svg-content"]) {
      const page = await browser.newPage({ viewport: { width: 900, height: 600 }, deviceScaleFactor: 2 });
      const errors = [];
      page.on("pageerror", (e) => errors.push(String(e)));
      page.on("console", (msg) => {
        if (msg.type() === "error") errors.push(msg.text());
      });
      await page.addInitScript(instrument);
      await page.goto(base);
      await page.waitForFunction(() => Boolean(window.__harness));
      const r = await page.evaluate(runRecreate, { engine });
      const label = `[${engineName} ${version}] container-recreate engine=${engine}`;
      const drew = r.fresh.covered > 0;
      const ok =
        drew &&
        [r.sameCanvas, r.reinserted].every((x) => x.sameSize && x.maxDelta === 0 && x.covered > 0) &&
        // A container made again (same canvas or reinserted) makes no WebGL context.
        r.glByRecreates === 0 &&
        [r.fresh, r.sameCanvas, r.reinserted].every((x) => x.shown === 1) &&
        r.afterReinsertUnmount.canvases === 1 &&
        r.afterReinsertUnmount.hostDisplay === "" &&
        r.afterReinsertUnmount.hostSame &&
        r.afterReinsertUnmount.surfacesSame &&
        r.lifecycleAttrDiff.every((k) => k === "width" || k === "height") &&
        errors.length === 0;
      if (!ok) failures++;
      console.log(
        `${ok ? "PASS" : "FAIL"} ${label}: fresh mount ${r.fresh.size} covered ${r.fresh.covered} px (fused ${r.fresh.fused}); ` +
          `same canvas maxDelta ${r.sameCanvas.maxDelta} (${r.sameCanvas.diffPixels} px differ, covered ${r.sameCanvas.covered}); ` +
          `reinserted maxDelta ${r.reinserted.maxDelta} (${r.reinserted.diffPixels} px differ, covered ${r.reinserted.covered}); ` +
          `after its unmount ${r.afterReinsertUnmount.canvases} union canvas, host outerHTML same ${r.afterReinsertUnmount.hostSame}, ` +
          `wrap surfaces same ${r.afterReinsertUnmount.surfacesSame}; whole-life host attrs differing [${r.lifecycleAttrDiff.join(",")}]; ` +
          `new WebGL contexts: first mount ${r.glByFirstMount}, re-creates ${r.glByRecreates}; still live at end ${r.liveAtEnd}; page errors ${errors.length}`,
      );
      if (!r.afterReinsertUnmount.hostSame) {
        console.log("  host before", r.afterReinsertUnmount.hostBefore);
        console.log("  host after ", r.afterReinsertUnmount.hostAfter);
      }
      if (errors.length) console.log("  errors", errors.slice(0, 5));
      report.results.push({ engine: engineName, version, mode: "container-recreate", engineOption: engine, ok, errors, ...r });
      await page.close();
    }
  }
  // Many fused containers at once beside a busy context (see runMany).
  if (hasContainerController && (!onlyModes || onlyModes.includes("container-many"))) {
    const page = await browser.newPage({ viewport: { width: 900, height: 600 }, deviceScaleFactor: 2 });
    const errors = [];
    const tooMany = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (msg) => {
      // Chrome / WebKit: "too many active WebGL contexts"; Firefox: "Exceeded N live WebGL contexts".
      if (/too many active webgl contexts|live webgl contexts/i.test(msg.text())) tooMany.push(msg.text());
      else if (msg.type() === "error") errors.push(msg.text());
    });
    await page.addInitScript(instrument);
    await page.goto(base);
    await page.waitForFunction(() => Boolean(window.__harness));
    const r = await page.evaluate(runMany, { engine: "svg-content", count: Number(process.env.MANY_COUNT ?? 40) });
    const label = `[${engineName} ${version}] container-many engine=svg-content`;
    const ok =
      r.fused === r.count &&
      r.blank === 0 &&
      !r.busyLost &&
      r.busyLostEvents === 0 &&
      r.lostEvents === 0 &&
      tooMany.length === 0 &&
      errors.length === 0;
    if (!ok) failures++;
    console.log(
      `${ok ? "PASS" : "FAIL"} ${label}: ${r.count} containers, ${r.fused} fused, ${r.blank} blank; ` +
        `busy context lost ${r.busyLost} (${r.busyLostEvents} loss events); contexts lost on the page ${r.lostEvents}; ` +
        `"too many" / "exceeded live WebGL contexts" messages ${tooMany.length}; ` +
        `WebGL contexts created ${r.glCreated}, live ${r.glLive}; page errors ${errors.length}`,
    );
    if (errors.length) console.log("  errors", errors.slice(0, 5));
    if (tooMany.length) console.log("  too many", tooMany.slice(0, 2));
    report.results.push({ engine: engineName, version, mode: "container-many", engineOption: "svg-content", ok, errors, tooMany: tooMany.length, ...r });
    await page.close();
  }
  await browser.close();
}
server.close();
writeFileSync(path.join(out, "report.json"), JSON.stringify(report, null, 2));
console.log(`\n${failures === 0 ? "ALL PASS" : `${failures} FAILED`}; report: ${path.join(out, "report.json")}`);
process.exit(failures === 0 ? 0 : 1);
