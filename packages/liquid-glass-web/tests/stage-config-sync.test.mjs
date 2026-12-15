// GlassTabBar resolved its config from `stage.config` and synced it back through
// `syncStageConfig`. A GlassStage with no material props of its own hands that config back as
// `stage.config`, so the tab bar resolved again, on top of its own output. `resolveGlassConfig`
// returns a new object every time, so the two never settled: React re-rendered the stage and the
// tab bar forever (production build: thousands of commits a second in Chrome and Firefox). And an
// rgba tint compounds: its alpha multiplied `tintAlpha` once per round, fading the tint to 0.
// The fix: the stage snapshot carries `baseConfig`, its own material before any child sync, and
// the tab bar resolves from that. These checks replay the tab bar's rule round by round against
// the real stage controller.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { installFakeDom } from "./helpers/fake-dom.mjs";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const distBuilt = existsSync(path.join(pkgRoot, "dist/index.js"));

const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const dom = installFakeDom({ userAgent: CHROME_UA, chromium: true });
const load = async (rel) => import(pathToFileURL(path.join(pkgRoot, rel)).href);
const controllers = distBuilt ? await load("dist/controllers/index.js") : null;
const lib = distBuilt ? await load("dist/index.js") : null;

const skipUnlessBuilt = (t) => {
  if (distBuilt) return false;
  t.skip("dist/ not built yet; run pnpm build:pkg first");
  return true;
};

function mountStage(options) {
  const host = dom.document.createElement("div");
  host.className = "lgw-stage";
  const svg = dom.document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.className = "lgw-svg-host";
  host.append(svg);
  dom.document.body.append(host);
  const stage = controllers.createStageController(host, options, { svgHost: svg });
  return { host, stage };
}

/**
 * GlassTabBar's rule: `config = resolveGlassConfig(props, base)` whenever the base changes, where
 * the base is the stage's own material (`baseConfig`; before the fix, `config`), then
 * `syncStageConfig(config)` in an effect. Returns how many rounds ran before the tab bar's config
 * stopped changing (the cap when it never does), and the last config.
 */
async function replayTabBar(stage, tabBarProps, cap = 20) {
  let base;
  let config;
  for (let round = 0; round < cap; round++) {
    const seen = stage.getDiagnostics();
    const nextBase = seen.baseConfig ?? seen.config;
    if (round > 0 && nextBase === base) return { rounds: round - 1, config };
    base = nextBase;
    config = lib.resolveGlassConfig(tabBarProps, base);
    seen.syncStageConfig(config);
    await dom.settle();
  }
  return { rounds: cap, config };
}

test("a tab bar with no material of its own settles in one round", async (t) => {
  if (skipUnlessBuilt(t)) return;
  const { host, stage } = mountStage({ engine: "svg-backdrop" });
  await dom.settle();
  const own = stage.getDiagnostics().config;
  const { rounds, config } = await replayTabBar(stage, {});
  assert.equal(rounds, 0, `the tab bar resolved again for ${rounds} more rounds`);
  assert.equal(stage.getDiagnostics().config, config, "the stage takes the tab bar's config");
  assert.deepEqual(config, own, "and it is the stage's own material");
  stage.destroy();
  host.remove();
});

test("a tab bar with its own material settles in one round, its config wins, and an rgba tint applies once", async (t) => {
  if (skipUnlessBuilt(t)) return;
  const { host, stage } = mountStage({ engine: "svg-backdrop" });
  await dom.settle();
  const own = stage.getDiagnostics().config;
  const props = { variant: "clear", refraction: 0.8, optics: { tintColor: "rgba(40, 90, 200, 0.5)" } };
  const { rounds } = await replayTabBar(stage, props);
  assert.equal(rounds, 0, `the tab bar resolved again for ${rounds} more rounds`);
  const config = stage.getDiagnostics().config;
  assert.equal(config.variant, "clear");
  assert.equal(config.strength, 0.8);
  assert.deepEqual(config, lib.resolveGlassConfig(props, own));
  assert.equal(stage.getDiagnostics().baseConfig, own, "the stage's own material is unchanged by the sync");
  stage.destroy();
  host.remove();
});

test("a later change from the tab bar still reaches the stage", async (t) => {
  if (skipUnlessBuilt(t)) return;
  const { host, stage } = mountStage({ engine: "svg-backdrop" });
  await dom.settle();
  const first = await replayTabBar(stage, { variant: "clear" });
  const second = await replayTabBar(stage, { variant: "clear", frost: 9 });
  assert.equal(second.rounds, 0);
  assert.notEqual(second.config, first.config);
  assert.equal(stage.getDiagnostics().config, second.config);
  assert.equal(second.config.blur, 9);
  stage.destroy();
  host.remove();
});

test("explicit stage material props still win, and are the tab bar's base", async (t) => {
  if (skipUnlessBuilt(t)) return;
  const { host, stage } = mountStage({ engine: "svg-backdrop", variant: "regular", frost: 6 });
  await dom.settle();
  const own = stage.getDiagnostics().config;
  assert.equal(stage.getDiagnostics().baseConfig, own, "with explicit props the base is the stage's config itself");
  const { rounds } = await replayTabBar(stage, { variant: "clear" });
  assert.equal(rounds, 0);
  assert.equal(stage.getDiagnostics().config, own);
  stage.destroy();
  host.remove();
});

test("GlassTabBar resolves its config from the stage's own material, not from stage.config", () => {
  const src = readFileSync(path.join(pkgRoot, "src/components/GlassTabBar.tsx"), "utf8");
  // The config memo moved into GlassTabBar's L2 controller (F-1.8); GlassTabBar hands it the base.
  const controller = readFileSync(path.join(pkgRoot, "src/controllers/tabBarController.ts"), "utf8");
  const resolve = controller.match(/const config = memo\(\s*configMemo,[\s\S]*?\r?\n {4}\);/)?.[0] ?? "";
  assert.ok(resolve, "GlassTabBar's config memo");
  assert.ok(/useStageBaseConfig\(\)/.test(src), "GlassTabBar reads the stage's own material with useStageBaseConfig()");
  assert.ok(/\bstageBaseConfig,/.test(src), "...and hands it to the controller");
  assert.ok(
    !/stage\.config/.test(resolve),
    "the config memo must not read stage.config: that is the tab bar's own output echoed back",
  );
});
