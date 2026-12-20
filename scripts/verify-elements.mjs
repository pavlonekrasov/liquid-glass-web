// Phase F-2.1 browser robustness gate (R2, R3, R4, R5, R6, R9, R10 / G-F4 + browser G-F2).
// Runs against the built `apps/playground-html` Vite host and the React primitives oracle in
// Chrome, WebKit and Firefox. Joins CI so every future branch inherits it.
//
// Usage:
//   pnpm build:pkg && pnpm --filter @liquid-glass-web/playground-html build
//   node scripts/verify-elements.mjs
//   ENGINES=chrome,webkit,firefox node scripts/verify-elements.mjs

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, firefox, webkit } from "playwright";
import { normalizeParityHtml, unwrapTransparentHosts } from "../packages/liquid-glass-web/tests/helpers/dom-parity.mjs";
import { applyMediaEmulation, DEFAULT_WEBKIT_PATH, diffPngBuffers } from "./lib/pixel-parity.mjs";
import { startReactPrimitivesOracle } from "./lib/react-primitives-oracle.mjs";
import { createPlaygroundServer } from "./serve-playground.mjs";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const out = path.resolve(process.env.VERIFY_OUTPUT ?? path.join(root, "dist/verify-elements"));
const engines = (process.env.ENGINES ?? "chrome,webkit,firefox").split(",").map((s) => s.trim());
const timeoutMs = Number(process.env.VERIFY_TIMEOUT_MS ?? 45000);
mkdirSync(out, { recursive: true });

const results = [];
let failures = 0;

function check(engine, name, ok, detail = "") {
  results.push({ engine, name, ok, detail });
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"} [${engine}] ${name}${detail ? ` — ${detail}` : ""}`);
}

const launchers = {
  chrome: () =>
    chromium.launch({
      channel: process.env.CHANNEL || "chrome",
      executablePath: process.env.CHROME_PATH || undefined,
      headless: true,
      args: ["--force-device-scale-factor=2", "--window-size=1280,800"],
    }),
  webkit: () => webkit.launch(DEFAULT_WEBKIT_PATH ? { executablePath: DEFAULT_WEBKIT_PATH } : {}),
  firefox: () => firefox.launch({ channel: process.env.FIREFOX_CHANNEL ?? "moz-firefox", headless: true }),
};

const playgroundDir = path.join(root, "apps/playground-html/dist");
if (!existsSync(path.join(playgroundDir, "index.html"))) {
  console.error(`No built playground at ${playgroundDir}. Run pnpm --filter @liquid-glass-web/playground-html build first.`);
  process.exit(1);
}

const playground = await createPlaygroundServer({ dir: playgroundDir, port: 0 });
const oracle = await startReactPrimitivesOracle({ port: 0 });

try {
  for (const engineName of engines) {
    const browser = await launchers[engineName]();
    const version = browser.version();

    try {
      // 1. R2 (:not(:defined) frost fallback with 2 s delayed define) + R3 (CLS = 0 across upgrade)
      {
        const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
        const page = await ctx.newPage();
        await page.addInitScript(() => {
          window.__clsEntries = [];
          window.__clsScore = 0;
          try {
            const po = new PerformanceObserver((list) => {
              for (const entry of list.getEntries()) {
                if (!entry.hadRecentInput) {
                  window.__clsEntries.push({ value: entry.value, startTime: entry.startTime });
                  window.__clsScore += entry.value;
                }
              }
            });
            po.observe({ type: "layout-shift", buffered: true });
          } catch {
            // Firefox/WebKit do not expose layout-shift PerformanceObserver; we also check rects directly.
          }
        });
        await page.goto(`${playground.url}/lab?engine=auto&backdrop=grid&parked=1&delayDefine=2000`, {
          waitUntil: "domcontentloaded",
          timeout: timeoutMs,
        });
        await page.waitForTimeout(350);

        const before = await page.evaluate(() => {
          const surf = document.querySelector("lg-surface.lab-surface-pill");
          const cs = surf ? getComputedStyle(surf) : null;
          const r = surf?.getBoundingClientRect();
          const solo = document.querySelector("lg-surface.lab-surface-solo")?.getBoundingClientRect();
          return {
            defined: Boolean(customElements.get("lg-surface")),
            display: cs?.display || "",
            backdropFilter: cs?.backdropFilter || cs?.webkitBackdropFilter || "",
            boxShadow: cs?.boxShadow || "",
            backgroundColor: cs?.backgroundColor || "",
            width: r ? Math.round(r.width) : 0,
            height: r ? Math.round(r.height) : 0,
            pillRect: r ? { x: r.x, y: r.y, w: r.width, h: r.height } : null,
            soloRect: solo ? { x: solo.x, y: solo.y, w: solo.width, h: solo.height } : null,
          };
        });
        await page.screenshot({ path: path.join(out, `r2-pre-upgrade-${engineName}.png`) });

        const r2Ok =
          !before.defined &&
          // CSS Display L3 blockifies `inline-flex` flex items inside `lg-container` to `flex`.
          (before.display === "flex" || before.display === "inline-flex") &&
          before.width === 240 &&
          before.height === 56 &&
          before.backdropFilter.includes("blur(") &&
          before.boxShadow !== "none" &&
          before.backgroundColor !== "rgba(0, 0, 0, 0)";
        check(
          engineName,
          "R2 :not(:defined) intentional frost fallback (2 s delay)",
          r2Ok,
          `${version} defined=${before.defined} display=${before.display} box=${before.width}x${before.height} backdrop=${before.backdropFilter}`,
        );

        // Wait for the 2 s delayed define to run and glass to settle.
        await page.waitForFunction(() => window.__lgwElementsDefined === true, null, { timeout: 10000 });
        await page.waitForTimeout(700);

        const after = await page.evaluate(() => {
          const pill = document.querySelector("lg-surface.lab-surface-pill > .lgw-glass-surface")?.getBoundingClientRect();
          const solo = document.querySelector("lg-surface.lab-surface-solo > .lgw-glass-surface")?.getBoundingClientRect();
          const tier = document.querySelector("[data-lgw-tier]")?.getAttribute("data-lgw-tier") ?? null;
          return {
            tier,
            clsEntries: window.__clsEntries?.length ?? 0,
            clsScore: +(window.__clsScore ?? 0).toFixed(6),
            pillRect: pill ? { x: pill.x, y: pill.y, w: pill.width, h: pill.height } : null,
            soloRect: solo ? { x: solo.x, y: solo.y, w: solo.width, h: solo.height } : null,
          };
        });
        const maxShiftPx =
          before.pillRect && after.pillRect && before.soloRect && after.soloRect
            ? Math.max(
                Math.abs(before.pillRect.x - after.pillRect.x),
                Math.abs(before.pillRect.y - after.pillRect.y),
                Math.abs(before.pillRect.w - after.pillRect.w),
                Math.abs(before.pillRect.h - after.pillRect.h),
                Math.abs(before.soloRect.x - after.soloRect.x),
                Math.abs(before.soloRect.y - after.soloRect.y),
                Math.abs(before.soloRect.w - after.soloRect.w),
                Math.abs(before.soloRect.h - after.soloRect.h),
              )
            : 999;
        const r3Ok = after.clsEntries === 0 && after.clsScore === 0 && maxShiftPx <= 0.5 && Boolean(after.tier);
        check(
          engineName,
          "R3 CLS = 0 and 0 px box shift across upgrade",
          r3Ok,
          `tier=${after.tier} clsEntries=${after.clsEntries} cls=${after.clsScore} maxBoxShift=${maxShiftPx.toFixed(2)}px`,
        );
        await ctx.close();
      }

      // 2. R3 frames from first paint to final tier: Elements vs React
      {
        const measureUpgradeFrames = async (url) => {
          const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
          const page = await ctx.newPage();
          await page.addInitScript(() => {
            window.__tierTrace = { frames: 0, tierChanges: [], settledFrame: null };
            const seen = new Set();
            let lastTier = null;
            const step = () => {
              window.__tierTrace.frames++;
              const el = document.querySelector("[data-lgw-tier]");
              const t = el?.getAttribute("data-lgw-tier") ?? null;
              if (t && t !== lastTier) {
                lastTier = t;
                window.__tierTrace.tierChanges.push({ tier: t, frame: window.__tierTrace.frames });
                seen.add(t);
              }
              if (window.__tierTrace.frames < 45) requestAnimationFrame(step);
            };
            requestAnimationFrame(step);
          });
          await page.goto(url, { waitUntil: "networkidle", timeout: timeoutMs });
          await page.waitForTimeout(800);
          const trace = await page.evaluate(() => ({
            ...window.__tierTrace,
            finalTier: document.querySelector("[data-lgw-tier]")?.getAttribute("data-lgw-tier") ?? null,
          }));
          await ctx.close();
          return trace;
        };
        const wcTrace = await measureUpgradeFrames(`${playground.url}/lab?engine=auto&backdrop=grid&parked=1`);
        const reactTrace = await measureUpgradeFrames(`${oracle.url}/lab?engine=auto&backdrop=grid&parked=1`);
        const swapsOk =
          wcTrace.finalTier === reactTrace.finalTier &&
          wcTrace.tierChanges.length <= Math.max(2, reactTrace.tierChanges.length);
        check(
          engineName,
          "R3 tier swaps and final tier match React hydration",
          swapsOk,
          `wc=${wcTrace.finalTier} (${wcTrace.tierChanges.length} swaps @f${wcTrace.tierChanges.map((c) => c.frame).join(",")}) vs react=${reactTrace.finalTier} (${reactTrace.tierChanges.length} swaps @f${reactTrace.tierChanges.map((c) => c.frame).join(",")})`,
        );
      }

      // 3. R4 upgrade-order permutations in real browser: parent-first, child-first, pre-props
      {
        const snapshots = {};
        for (const order of ["default", "parent-first", "child-first", "pre-props"]) {
          const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
          const page = await ctx.newPage();
          await page.goto(`${playground.url}/lab?engine=svg-backdrop&backdrop=grid&order=${order}`, {
            waitUntil: "networkidle",
            timeout: timeoutMs,
          });
          await page.waitForTimeout(500);
          snapshots[order] = await page.evaluate(() => {
            const stageRoot = document.querySelector("lg-stage > .lgw-stage");
            const clone = stageRoot?.cloneNode(true);
            if (!clone) return "";
            // Strip runtime bake styles/data-lgw-lens so we compare structural DOM parity cleanly.
            for (const el of clone.querySelectorAll("*")) {
              if (el.classList?.contains("lgw-backdrop-mirror")) el.remove();
              el.removeAttribute("data-lgw-lit");
              el.removeAttribute("data-lgw-lens");
              el.removeAttribute("data-lgw-mirror");
              el.removeAttribute("data-lgw-mirror-mode");
              el.removeAttribute("data-lgw-union");
              el.removeAttribute("data-lgw-union-count");
              el.removeAttribute("data-lgw-union-orb-cx");
              if (el.tagName.toLowerCase() === "svg" && el.classList.contains("lgw-svg-host")) {
                for (const f of el.querySelectorAll("filter")) f.remove();
                el.removeAttribute("viewBox");
                for (const m of el.querySelectorAll("mask")) {
                  m.setAttribute("width", "0");
                  m.setAttribute("height", "0");
                }
                for (const p of el.querySelectorAll("path")) p.removeAttribute("d");
              }
              if (el.classList?.contains("lgw-glass-surface") || el.classList?.contains("lgw-container__union-backdrop")) {
                const rad = el.style.borderRadius;
                el.removeAttribute("style");
                if (rad) el.style.borderRadius = rad;
              }
              if (el.classList?.contains("lgw-container__union")) {
                el.setAttribute("style", "display: none;");
              }
            }
            return clone.outerHTML;
          });
          await ctx.close();
        }
        const norm = (s) =>
          normalizeParityHtml(unwrapTransparentHosts(s, ["lg-stage-chrome", "lg-container", "lg-surface"]));
        const ref = norm(snapshots.default);
        const allEqual = ["parent-first", "child-first", "pre-props"].every((o) => norm(snapshots[o]) === ref);
        check(
          engineName,
          "R4 upgrade orders (parent-first, child-first, pre-props) produce identical DOM",
          allEqual && ref.length > 100,
          `orders=4 equal=${allEqual}`,
        );
      }

      // 4. R5 100 same-task DOM moves keep GL context count flat
      {
        const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
        const page = await ctx.newPage();
        await page.addInitScript(() => {
          window.__glCount = 0;
          const seen = new WeakSet();
          const wrap = (C) => {
            if (!C) return;
            const orig = C.prototype.getContext;
            C.prototype.getContext = function getContext(kind, ...rest) {
              const out = orig.call(this, kind, ...rest);
              if (out && /webgl/i.test(String(kind)) && !seen.has(out)) {
                seen.add(out);
                window.__glCount++;
              }
              return out;
            };
          };
          wrap(window.HTMLCanvasElement);
          wrap(window.OffscreenCanvas);
        });
        await page.goto(`${playground.url}/lab?engine=auto&backdrop=grid&parked=1`, {
          waitUntil: "networkidle",
          timeout: timeoutMs,
        });
        await page.waitForTimeout(900);
        const moveRes = await page.evaluate(async () => {
          const dock = document.querySelector(".lab-chrome-dock");
          const container = document.querySelector("lg-container");
          const slotA = document.createElement("div");
          const slotB = document.createElement("div");
          dock.append(slotA, slotB);
          slotA.append(container);
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          const before = window.__glCount;
          for (let i = 0; i < 100; i++) {
            (i % 2 === 0 ? slotB : slotA).append(container);
          }
          await new Promise((r) => setTimeout(r, 250));
          const after = window.__glCount;
          return { before, after, delta: after - before };
        });
        check(
          engineName,
          "R5 100 same-task DOM moves keep WebGL contexts flat",
          moveRes.delta === 0,
          `before=${moveRes.before} after=${moveRes.after} delta=${moveRes.delta}`,
        );
        await ctx.close();
      }

      // 5. R6 child outside stage = NO_STAGE_VIEW; moving into lg-stage binds cleanly
      {
        const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
        const page = await ctx.newPage();
        await page.goto(`${playground.url}/lab?scene=nostage`, {
          waitUntil: "networkidle",
          timeout: timeoutMs,
        });
        await page.waitForTimeout(500);
        const r6 = await page.evaluate(async () => {
          const surface = document.querySelector("lg-surface");
          const hadLocalSvgBefore = Boolean(surface.querySelector(".lgw-glass-surface > svg.lgw-svg-host"));
          const stage = document.createElement("lg-stage");
          stage.setAttribute("engine", "auto");
          const chrome = document.createElement("lg-stage-chrome");
          stage.append(chrome);
          document.body.append(stage);
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          chrome.append(surface);
          await new Promise((r) => setTimeout(r, 400));
          const hasLocalSvgAfter = Boolean(surface.querySelector(".lgw-glass-surface > svg.lgw-svg-host"));
          const stageTier = stage.querySelector("[data-lgw-tier]")?.getAttribute("data-lgw-tier") ?? null;
          return { hadLocalSvgBefore, hasLocalSvgAfter, stageTier };
        });
        check(
          engineName,
          "R6 no-stage uses localSvg (NO_STAGE_VIEW), then binds when stage arrives",
          r6.hadLocalSvgBefore && !r6.hasLocalSvgAfter && Boolean(r6.stageTier),
          `beforeLocalSvg=${r6.hadLocalSvgBefore} afterLocalSvg=${r6.hasLocalSvgAfter} stageTier=${r6.stageTier}`,
        );
        await ctx.close();
      }

      // 6. R9 media queries hold (reduced-motion, reduced-transparency, contrast: more) vs React
      {
        const mediaCases = [
          { name: "prefers-reduced-motion: reduce", media: { reducedMotion: "reduce" } },
          ...(engineName === "chrome"
            ? [{ name: "prefers-reduced-transparency: reduce", media: { reducedTransparency: "reduce" } }]
            : []),
          { name: "prefers-contrast: more", media: { contrast: "more" } },
        ];
        const diffCtx = await browser.newContext({ viewport: { width: 320, height: 240 } });
        const diffPage = await diffCtx.newPage();
        try {
          for (const mc of mediaCases) {
            const shoot = async (url) => {
              const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
              const p = await ctx.newPage();
              await applyMediaEmulation(p, engineName === "chrome" ? "chrome-srgb" : engineName, mc.media);
              await p.goto(url, { waitUntil: "networkidle", timeout: timeoutMs });
              await p.waitForTimeout(800);
              const shot = await p.locator(".lab-chrome-dock").screenshot();
              await ctx.close();
              return shot;
            };
            const wcShot = await shoot(`${playground.url}/lab?engine=auto&backdrop=grid&parked=1`);
            const reactShot = await shoot(`${oracle.url}/lab?engine=auto&backdrop=grid&parked=1`);
            const diff = await diffPngBuffers(diffPage, wcShot, reactShot);
            const ok = !diff.sizeMismatch && diff.maxDelta <= 4;
            check(
              engineName,
              `R9 media query parity (${mc.name})`,
              ok,
              `maxDelta=${diff.maxDelta} meanDelta=${diff.meanDelta} pctOver2=${diff.pctOver2}%`,
            );
          }
        } finally {
          await diffCtx.close();
        }
      }

      // 7. R10 / G-F4: idle is zero (0 rAF and 0 draws over 2,000 ms on static playground)
      {
        const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
        const page = await ctx.newPage();
        await page.addInitScript(() => {
          window.__idleProbe = { active: false, rafs: 0, glDraws: 0 };
          const origRaf = window.requestAnimationFrame.bind(window);
          window.requestAnimationFrame = (cb) => {
            if (window.__idleProbe.active) window.__idleProbe.rafs++;
            return origRaf(cb);
          };
          const origCtx = HTMLCanvasElement.prototype.getContext;
          HTMLCanvasElement.prototype.getContext = function getContext(kind, ...rest) {
            const c = origCtx.call(this, kind, ...rest);
            if (c && /webgl/i.test(String(kind)) && !c.__lgwDrawWrapped) {
              c.__lgwDrawWrapped = true;
              const origDraw = c.drawArrays.bind(c);
              c.drawArrays = (...args) => {
                if (window.__idleProbe.active) window.__idleProbe.glDraws++;
                return origDraw(...args);
              };
            }
            return c;
          };
        });
        await page.goto(`${playground.url}/lab?engine=auto&backdrop=grid&parked=1`, {
          waitUntil: "networkidle",
          timeout: timeoutMs,
        });
        await page
          .waitForFunction(() => window.__lgwRenderHost?.status() !== "starting", null, { timeout: 15000 })
          .catch(() => {});
        await page.waitForTimeout(1500);
        const idle = await page.evaluate(async () => {
          window.__idleProbe.rafs = 0;
          window.__idleProbe.glDraws = 0;
          window.__idleProbe.active = true;
          await new Promise((r) => setTimeout(r, 2000));
          window.__idleProbe.active = false;
          return { rafs: window.__idleProbe.rafs, glDraws: window.__idleProbe.glDraws };
        });
        check(
          engineName,
          "R10 / G-F4 idle-zero over 2,000 ms on static playground",
          idle.rafs === 0 && idle.glDraws === 0,
          `rafs=${idle.rafs} glDraws=${idle.glDraws}`,
        );
        await ctx.close();
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  await playground.close();
  await oracle.close();
}

writeFileSync(path.join(out, "report.json"), JSON.stringify({ failures, results }, null, 2));
console.log(`\n${failures === 0 ? "ALL PASS" : `${failures} FAILED`} (${results.length} checks); report: ${path.join(out, "report.json")}`);
process.exit(failures === 0 ? 0 : 1);
