// Phase F-1.1: createGlassController (the body of useLiquidGlass) and createBackdropMirrorController
// (the body of useBackdropMirror) in plain Node on a counted fake DOM.
//  - update(next) keeps the no-op guarantees of the hooks' deps arrays (0 bakes for equal values).
//  - getDiagnostics() is what the hook returns as `diag`.
//  - G-F3 at unit level: 100 create/destroy cycles leave every counted resource at its baseline.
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

const dom = installFakeDom({ userAgent: CHROME_UA, chromium: true });
const load = async (rel) => import(pathToFileURL(path.join(pkgRoot, rel)).href);
const controllers = distBuilt ? await load("dist/controllers/index.js") : null;
const core = distBuilt ? await load("dist/core/index.js") : null;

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

function mountGlass(options = {}, config = core.DEFAULT_GLASS_CONFIG, size) {
  const { el, svg } = dom.mount(size);
  const diags = [];
  const controller = controllers.createGlassController(el, svg, config, {
    ...options,
    onDiagnostics: (d) => diags.push(d),
  });
  return { el, svg, diags, controller };
}

test("createGlassController skips the bake until it has measured, then bakes once (like the hook's two renders)", async (t) => {
  if (skipUnlessBuilt(t)) return;
  chromium();
  const { el, svg, diags, controller } = mountGlass();
  assert.equal(controller.el, el, "el is the glass element");
  assert.equal(controller.getDiagnostics(), null, "no bake before the first measure lands");
  assert.equal(diags.length, 0);

  await dom.settle();
  assert.equal(diags.length, 1, "exactly one bake once size, DPR and media queries are known");
  assert.equal(controller.getDiagnostics(), diags[0], "getDiagnostics() returns the last bake's diag");
  assert.equal(diags[0].engine, "svg-backdrop");
  assert.equal(diags[0].width, 220);
  assert.equal(diags[0].height, 64);
  assert.equal(diags[0].dpr, 2);
  assert.match(el.style.getPropertyValue("--lgw-lens-url"), /^url\(#lgw-surface-[A-Za-z0-9_-]+\)$/);
  assert.equal(el.getAttribute("data-lgw-lens"), "");
  assert.equal(el.getAttribute("data-lgw-lit"), "");
  assert.equal(svg.children.length, 1, "one <filter> in the SVG host");
  assert.equal(svg.children[0].getAttribute("id"), el.style.getPropertyValue("--lgw-lens-url").slice(5, -1));

  controller.destroy();
  assert.equal(svg.children.length, 0, "destroy() removes the filter");
  controller.update({ blurOverride: 4 });
  await dom.settle();
  assert.equal(diags.length, 1, "a destroyed controller never bakes again");
});

test("createGlassController strips Tier 1 attrs and --lgw-* vars when enabled flips true -> false (Tier 1 -> Tier 0)", async (t) => {
  if (skipUnlessBuilt(t)) return;
  chromium();
  const { el, svg, controller } = mountGlass();
  await dom.settle();
  assert.equal(el.getAttribute("data-lgw-lit"), "");
  assert.equal(el.getAttribute("data-lgw-lens"), "");
  assert.ok(el.style.getPropertyValue("--lgw-backdrop"));
  assert.ok(el.style.getPropertyValue("--lgw-light-mask"));
  assert.ok(el.style.getPropertyValue("--lgw-body-mask"));
  assert.equal(svg.children.length, 1);

  controller.update({ enabled: false });
  assert.equal(svg.children.length, 0, "filter removed when disabled");
  assert.equal(el.hasAttribute("data-lgw-lit"), false, "data-lgw-lit stripped");
  assert.equal(el.hasAttribute("data-lgw-lens"), false, "data-lgw-lens stripped");
  for (const prop of [
    "--lgw-light-mask",
    "--lgw-light-color",
    "--lgw-light-inset",
    "--lgw-body-mask",
    "--lgw-body-color",
    "--lgw-body-inset",
    "--lgw-lens-url",
    "--lgw-content-filter",
    "--lgw-backdrop",
    "--lgw-mirror-filter",
    "--lgw-border-width",
    "--lgw-edge-color",
    "--lgw-shadow",
  ]) {
    assert.equal(el.style.getPropertyValue(prop), "", `${prop} stripped when disabled`);
  }

  // Re-enabling re-bakes cleanly.
  controller.update({ enabled: true });
  await dom.settle();
  assert.equal(svg.children.length, 1, "re-enabling restores filter");
  assert.equal(el.getAttribute("data-lgw-lit"), "");
  controller.destroy();
});

test("update() keeps the deps-array no-op guarantees: equal values bake 0 times, a real change bakes once", async (t) => {
  if (skipUnlessBuilt(t)) return;
  chromium();
  const config = core.DEFAULT_GLASS_CONFIG;
  const { el, diags, controller } = mountGlass({ role: "surface" }, config);
  await dom.settle();
  assert.equal(diags.length, 1);
  const backdrop = el.style.getPropertyValue("--lgw-backdrop");

  controller.update({});
  controller.update({ config: { ...config } });
  controller.update({
    config: {
      ...config,
      tintColor: { ...config.tintColor },
      highlightColor: { ...config.highlightColor },
      shadeColor: { ...config.shadeColor },
    },
  });
  controller.update({ role: "surface", enabled: true, frostOnly: false, scaleMultiplier: 1 });
  await dom.settle();
  assert.equal(diags.length, 1, "new objects with equal values never re-bake");

  controller.update({ blurOverride: 6 });
  assert.equal(diags.length, 2, "a changed option bakes once, synchronously");
  assert.match(el.style.getPropertyValue("--lgw-backdrop"), /blur\(6\.00px\)/);

  controller.update({ blurOverride: undefined });
  assert.equal(diags.length, 3, "passing undefined restores the default");
  assert.equal(el.style.getPropertyValue("--lgw-backdrop"), backdrop);

  dom.resize(el, 220, 64);
  await dom.settle();
  assert.equal(diags.length, 3, "a resize to the same size does not bake");
  dom.resize(el, 260, 64);
  await dom.settle();
  assert.equal(diags.length, 4, "a real resize bakes once");
  assert.equal(diags[3].width, 260);

  dom.setMedia("(prefers-contrast: more)", true);
  await dom.settle();
  assert.equal(diags.length, 5, "Increase Contrast re-bakes");
  assert.equal(diags[4].scale, 0, "Increase Contrast turns refraction off");
  dom.setMedia("(prefers-contrast: more)", false);
  await dom.settle();
  assert.equal(diags.length, 6);
  controller.destroy();
});

test("a host scheduler (requestFlush) decides when internal changes bake", async (t) => {
  if (skipUnlessBuilt(t)) return;
  chromium();
  let requests = 0;
  const { diags, controller } = mountGlass({ requestFlush: () => requests++ });
  await dom.settle();
  assert.ok(requests >= 1, "the controller asked its host for a flush after measuring");
  assert.equal(diags.length, 0, "with a host scheduler the controller never flushes on its own");
  controller.update({});
  assert.equal(diags.length, 1, "the host's update() runs the pending bake");
  controller.destroy();
});

test("enabled=false releases observers, listeners and the filter; enabled=true restores them", async (t) => {
  if (skipUnlessBuilt(t)) return;
  chromium();
  const before = dom.resources();
  const { el, svg, diags, controller } = mountGlass();
  await dom.settle();
  assert.equal(dom.resources().resizeTargets, before.resizeTargets + 1);

  controller.update({ enabled: false });
  assert.equal(svg.children.length, 0, "disabled glass has no filter");
  assert.equal(dom.resources().resizeTargets, before.resizeTargets, "and no ResizeObserver");
  assert.deepEqual(dom.resources().windowListeners, before.windowListeners, "and no resize listener");
  assert.equal(el.style.getPropertyValue("--lgw-lens-url").length > 0, true, "baked styles stay, as before");

  controller.update({ enabled: true });
  assert.equal(diags.length, 2, "re-enabling bakes at once with the size it already knows");
  assert.equal(svg.children.length, 1);
  controller.destroy();
  assert.deepEqual(dom.resources(), before);
});

test("setLiveScale rescales the displacement passes without a bake", async (t) => {
  if (skipUnlessBuilt(t)) return;
  chromium();
  const { svg, diags, controller } = mountGlass();
  await dom.settle();
  const scales = () =>
    svg.children[0].children
      .filter((n) => n.localName === "feDisplacementMap")
      .map((n) => Number(n.getAttribute("scale")));
  const rest = scales();
  assert.ok(rest.length >= 2 && rest.every((s) => s > 0), `rest scales ${rest}`);
  controller.setLiveScale(1.1);
  assert.ok(scales().every((s, i) => s > rest[i]), "pressing deepens the pull");
  controller.setLiveScale(1);
  assert.deepEqual(scales(), rest);
  assert.equal(diags.length, 1, "live scale never bakes");
  controller.destroy();
});

test("createBackdropMirrorController attaches a mirror only while eligible, and destroy() detaches it", async (t) => {
  if (skipUnlessBuilt(t)) return;
  webkit();
  const before = dom.resources();
  const { el } = dom.mount();
  const states = [];
  const optics = {
    radius: 32,
    bezel: 16,
    thickness: 22,
    ior: 1.5,
    profile: "circle",
    minJacobian: 0.22,
    strength: 1,
    dispersion: 0,
    blur: 2,
    saturate: 1.2,
    brightness: 1,
    contrast: 1,
  };
  const mirror = controllers.createBackdropMirrorController(
    el,
    { eligible: false, optics },
    { onState: (s) => states.push(s) },
  );
  assert.equal(el.children.length, 0, "not eligible: no mirror");
  assert.deepEqual(mirror.getDiagnostics(), { active: false, needsSvgFilter: false });

  mirror.update({ eligible: true });
  assert.equal(el.children.length, 1, "eligible: one mirror wrap");
  assert.equal(el.children[0].className, "lgw-backdrop-mirror");
  assert.ok(dom.resources().rafHandles >= 1, "the mirror loop is scheduled");

  mirror.update({ optics: { ...optics, blur: 4 } });
  mirror.update({ eligible: false });
  assert.equal(el.children.length, 0, "ineligible again: detached");
  assert.deepEqual(states.at(-1), { active: false, needsSvgFilter: false });

  mirror.update({ eligible: true });
  dom.frames(2);
  mirror.destroy();
  assert.equal(el.children.length, 0);
  dom.frames(2);
  const after = dom.resources();
  assert.deepEqual({ ...after, glContexts: 0 }, { ...before, glContexts: 0 }, "nothing left behind");
  assert.ok(
    after.glContexts - before.glContexts <= 1,
    "at most the one shared lens renderer, probed once per page on the first Tier 2 frame",
  );

  // Once that singleton exists, another full cycle adds nothing at all.
  const again = controllers.createBackdropMirrorController(el, { eligible: true, optics });
  dom.frames(3);
  again.update({ optics: { ...optics, strength: 0.5 } });
  again.destroy();
  dom.frames(2);
  assert.deepEqual(dom.resources(), after);
});

const MODES = [
  { name: "Tier 1 (Chromium svg-backdrop)", ua: chromium, options: {}, engine: "auto" },
  { name: "Tier 2 forced on Chromium (gpu-scene)", ua: chromium, options: {}, engine: "gpu-scene" },
  { name: "Tier 2 WebKit surface mirror", ua: webkit, options: {}, engine: "auto" },
  {
    name: "Tier 2 WebKit loupe content path",
    ua: webkit,
    options: { role: "loupe", contentPath: true, contentInk: "dark", mirrorBackdrop: true, blurOverride: 0 },
    engine: "auto",
  },
];

for (const mode of MODES) {
  test(`G-F3: 100 create/destroy cycles leak nothing, ${mode.name}`, async (t) => {
    if (skipUnlessBuilt(t)) return;
    mode.ua();
    const config = { ...core.DEFAULT_GLASS_CONFIG, engine: mode.engine };
    const cycle = async () => {
      const { el, svg, diags, controller } = mountGlass(mode.options, config);
      await dom.settle();
      dom.frames(3);
      assert.ok(diags.length >= 1, "each cycle bakes");
      controller.destroy();
      dom.frames(3);
      assert.equal(svg.children.length, 0, "no filter left in the SVG host");
      assert.equal(el.children.length, 0, "no mirror canvas left in the glass");
      assert.equal(el.hasAttribute("data-lgw-mirror"), false);
      el.remove();
      svg.remove();
    };

    await cycle(); // warm the shared singletons (render host, lens renderer probe, caches)
    const baseline = dom.resources();
    for (let i = 0; i < 100; i++) await cycle();
    assert.deepEqual(dom.resources(), baseline);
    assert.equal(baseline.rafHandles, 0, "no animation frame stays scheduled");
    assert.equal(baseline.resizeTargets, 0, "no element stays observed");
    assert.equal(baseline.mutationTargets, 0, "no MutationObserver stays connected");
  });
}
