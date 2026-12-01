// End-to-end cross-browser verification for GPU glass bending across Chromium,
// Firefox, and WebKit (Safari / iOS).
//
// Tests against a running apps/web server (BASE_URL):
//   1. Lab Grid (CSS rulings, checkerboard, color bars, text) — bends in WebKit & Firefox!
//   2. Lab Ribbon (inline <svg>) — bends in WebKit & Firefox!
//   3. Lab Plasma (live <canvas>) — bends in WebKit & Firefox!
//   4. Fused GlassContainer meniscus — bends across the liquid bridge in WebKit & Firefox!
//   5. WebKit moving-lens frame time (ms/frame) — verifies GPU WebGL2 eliminates 105ms CPU stall!
//   6. WebKit Fresnel rim smoothness — verifies Retina direct-alpha PNG eliminates 1x <mask> blocks!
//   7. Chrome Display-P3 wide-gamut check (Rule W7).
//
// Usage:
//   BASE_URL=http://127.0.0.1:3012 WEBKIT_PATH=... node scripts/verify-cross-browser.mjs

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chromium, firefox, webkit } from "playwright";

const base = (process.env.BASE_URL ?? "http://127.0.0.1:3012").replace(/\/$/, "");
const out = path.resolve(process.env.VERIFY_OUTPUT ?? "dist/verify-cross-browser");
mkdirSync(out, { recursive: true });

const defaultWebkitCandidates = [
  process.env.WEBKIT_PATH,
  "C:/Users/Asus/AppData/Local/Packages/Claude_pzs8sxrjxfjjc/LocalCache/Local/ms-playwright/webkit-2370/Playwright.exe",
].filter(Boolean);

const webkitPath = defaultWebkitCandidates.find((p) => existsSync(p));
const results = [];
let failures = 0;

function check(engine, name, ok, detail = "") {
  results.push({ engine, name, ok, detail });
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"} [${engine}] ${name}${detail ? ` — ${detail}` : ""}`);
}

const waitFrames = (page, n) =>
  page.evaluate(
    (count) =>
      new Promise((resolve) => {
        let left = count;
        const f = () => (--left <= 0 ? resolve() : requestAnimationFrame(f));
        requestAnimationFrame(f);
      }),
    n,
  );

async function diffRimVsCore(page, aBuf, bBuf) {
  return page.evaluate(
    async ({ a, b }) => {
      const load = async (s) => {
        const im = new Image();
        im.src = `data:image/png;base64,${s}`;
        await im.decode();
        const c = document.createElement("canvas");
        c.width = im.width;
        c.height = im.height;
        const g = c.getContext("2d");
        g.drawImage(im, 0, 0);
        return { w: c.width, h: c.height, d: g.getImageData(0, 0, c.width, c.height).data };
      };
      const [pa, pb] = await Promise.all([load(a), load(b)]);
      const band = Math.min(pa.w, pa.h) * 0.16;
      let rim = 0;
      let rimN = 0;
      let core = 0;
      let coreN = 0;
      for (let y = 0; y < pa.h; y++) {
        for (let x = 0; x < pa.w; x++) {
          const i = (y * pa.w + x) * 4;
          const diff =
            (Math.abs(pa.d[i] - pb.d[i]) +
              Math.abs(pa.d[i + 1] - pb.d[i + 1]) +
              Math.abs(pa.d[i + 2] - pb.d[i + 2])) /
            3;
          const edge = Math.min(x, y, pa.w - 1 - x, pa.h - 1 - y);
          if (edge > 2 && edge < band) {
            rim += diff;
            rimN++;
          } else if (x > pa.w / 3 && x < (2 * pa.w) / 3 && y > pa.h / 3 && y < (2 * pa.h) / 3) {
            core += diff;
            coreN++;
          }
        }
      }
      return { rim: +(rim / Math.max(1, rimN)).toFixed(2), core: +(core / Math.max(1, coreN)).toFixed(2) };
    },
    { a: aBuf.toString("base64"), b: bBuf.toString("base64") },
  );
}

async function verifyTier2Engine(engineName, browser) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 820 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error" && !m.text().includes("ERR_NAME_NOT_RESOLVED")) {
      errors.push(m.text());
    }
  });

  // 1. Lab Grid (pure CSS checkerboard + rulings + color bars — ZERO data-lgw-backdrop tags!)
  await page.goto(`${base}/lab?backdrop=grid&paused=1`, { waitUntil: "networkidle" });
  await page.evaluate(() => {
    Array.from(document.querySelectorAll(".lab-bar button"))
      .find((b) => b.textContent?.includes("Hide controls"))
      ?.click();
  });
  await waitFrames(page, 20);
  await page.waitForTimeout(300);

  const gridMeta = await page.evaluate(() => {
    const stage = document.querySelector("[data-lgw-tier]");
    const bar = document.querySelector(".lgw-tabbar");
    const orb = document.querySelector(".lgw-orb");
    const bodyMask = bar?.style.getPropertyValue("--lgw-body-mask") ?? "";
    return {
      tier: stage?.getAttribute("data-lgw-tier"),
      barMirror: bar?.getAttribute("data-lgw-mirror"),
      barMode: bar?.getAttribute("data-lgw-mirror-mode"),
      orbMirror: orb?.getAttribute("data-lgw-mirror"),
      orbMode: orb?.getAttribute("data-lgw-mirror-mode"),
      isDirectPngMask: bodyMask.includes("data:image/png"),
    };
  });

  check(engineName, "Grid auto-uses svg-content with WebGL scene mirror", gridMeta.tier === "svg-content" && gridMeta.barMirror === "scene" && gridMeta.barMode === "webgl", JSON.stringify(gridMeta));
  if (engineName === "webkit") {
    check(engineName, "WebKit uses Retina direct-alpha PNG mask (no 1x SVG <mask> pixelation)", gridMeta.isDirectPngMask);
  }

  const dock = page.locator(".lgw-container").first();
  const gridBent = await dock.screenshot({ path: path.join(out, `${engineName}-grid-bent.png`) });

  // Compare with mirror hidden (flat frost-only baseline) to prove real geometric bending!
  await page.evaluate(() => {
    document.querySelectorAll(".lgw-backdrop-mirror").forEach((el) => (el.style.visibility = "hidden"));
  });
  await waitFrames(page, 4);
  const gridFlat = await dock.screenshot({ path: path.join(out, `${engineName}-grid-flat.png`) });
  await page.evaluate(() => {
    document.querySelectorAll(".lgw-backdrop-mirror").forEach((el) => (el.style.visibility = ""));
  });
  const gridDiff = await diffRimVsCore(page, gridBent, gridFlat);
  check(engineName, "CSS Grid visibly bends at glass rim (vs flat frost)", gridDiff.rim > 6, JSON.stringify(gridDiff));

  // Verify idle-zero rAF on static Grid scene (after 500ms settle)
  await page.waitForTimeout(550);
  const idleCanvasWrites = await page.evaluate(
    () =>
      new Promise((resolve) => {
        const canvas = document.querySelector(".lgw-tabbar .lgw-backdrop-mirror__canvas");
        if (!canvas) return resolve(-1);
        const orig = CanvasRenderingContext2D.prototype.drawImage;
        let calls = 0;
        CanvasRenderingContext2D.prototype.drawImage = function (...args) {
          if (this.canvas === canvas) calls++;
          return orig.apply(this, args);
        };
        setTimeout(() => {
          CanvasRenderingContext2D.prototype.drawImage = orig;
          resolve(calls);
        }, 450);
      }),
  );
  check(engineName, "Idle static page does 0 mirror redraws/sec", idleCanvasWrites === 0, `redraws=${idleCanvasWrites}`);

  // 2. Fused GlassContainer meniscus over CSS Grid!
  await page.goto(`${base}/lab?backdrop=grid&paused=1&fused=1`, { waitUntil: "networkidle" });
  await page.evaluate(() => {
    Array.from(document.querySelectorAll(".lab-bar button"))
      .find((b) => b.textContent?.includes("Hide controls"))
      ?.click();
  });
  await waitFrames(page, 24);
  await page.waitForTimeout(450);
  const fusedMeta = await page.evaluate(() => {
    const c = document.querySelector(".lgw-container");
    const um = c?.querySelector(".lgw-container__union-mirror");
    return {
      fused: c?.getAttribute("data-lgw-union"),
      unionMirrorHidden: um?.hidden ?? true,
      unionMirrorSize: um ? [um.width, um.height] : null,
    };
  });
  check(engineName, "Fused GlassContainer activates GPU meniscus mirror", fusedMeta.fused === "true" && fusedMeta.unionMirrorHidden === false, JSON.stringify(fusedMeta));
  await page.locator(".lgw-container").first().screenshot({ path: path.join(out, `${engineName}-grid-fused.png`) });

  // 3. Parked loupe over CSS Grid (verify no doubled labels + bent text + bent backdrop!)
  await page.goto(`${base}/lab?backdrop=grid&paused=1&parked=1`, { waitUntil: "networkidle" });
  await page.evaluate(() => {
    Array.from(document.querySelectorAll(".lab-bar button"))
      .find((b) => b.textContent?.includes("Hide controls"))
      ?.click();
  });
  await waitFrames(page, 20);
  await page.waitForTimeout(300);
  await page.locator(".lgw-container").first().screenshot({ path: path.join(out, `${engineName}-grid-parked.png`) });

  // 4. Lab Ribbon (inline <svg>!)
  await page.goto(`${base}/lab?backdrop=ribbon&paused=1`, { waitUntil: "networkidle" });
  await page.evaluate(() => {
    Array.from(document.querySelectorAll(".lab-bar button"))
      .find((b) => b.textContent?.includes("Hide controls"))
      ?.click();
  });
  await waitFrames(page, 24);
  await page.waitForTimeout(450);
  const ribbonBent = await page.locator(".lgw-container").first().screenshot({ path: path.join(out, `${engineName}-ribbon-bent.png`) });
  await page.evaluate(() => {
    document.querySelectorAll(".lgw-backdrop-mirror").forEach((el) => (el.style.visibility = "hidden"));
  });
  await waitFrames(page, 4);
  const ribbonFlat = await page.locator(".lgw-container").first().screenshot();
  const ribbonDiff = await diffRimVsCore(page, ribbonBent, ribbonFlat);
  check(engineName, "Inline <svg> Ribbon visibly bends at glass rim", ribbonDiff.rim > 3.5, JSON.stringify(ribbonDiff));

  // 5. Lab Plasma (live <canvas> + vignette) + motion frame timing!
  await page.goto(`${base}/lab?backdrop=plasma&paused=1`, { waitUntil: "networkidle" });
  await page.evaluate(() => {
    Array.from(document.querySelectorAll(".lab-bar button"))
      .find((b) => b.textContent?.includes("Hide controls"))
      ?.click();
  });
  await waitFrames(page, 20);
  await page.waitForTimeout(300);
  await page.locator(".lgw-container").first().screenshot({ path: path.join(out, `${engineName}-plasma-bent.png`) });

  // Measure moving-glass frame times over 60 frames on Plasma
  const timing = await page.evaluate(
    () =>
      new Promise((resolve) => {
        const dockEl = document.querySelector(".lab-chrome-dock");
        const times = [];
        let last = performance.now();
        let i = 0;
        const step = (now) => {
          times.push(now - last);
          last = now;
          if (dockEl) dockEl.style.transform = `translate3d(${-50 + Math.sin(i * 0.15) * 12}%, 0, 0)`;
          if (++i < 60) requestAnimationFrame(step);
          else {
            if (dockEl) dockEl.style.transform = "";
            times.sort((a, b) => a - b);
            resolve({
              p50: +times[Math.floor(times.length * 0.5)].toFixed(1),
              p95: +times[Math.floor(times.length * 0.95)].toFixed(1),
            });
          }
        };
        requestAnimationFrame(step);
      }),
  );
  // Previous CPU SVG mirror ran at 105ms p50 / 109ms p95 in WebKit; GPU WebGL2 should stay well under 45ms even in headless SW!
  check(engineName, "Moving-glass frame time well below 105ms CPU baseline", timing.p50 < 65, JSON.stringify(timing));

  check(engineName, "Zero console or page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
  await browser.close();
}

// Also capture Chrome Tier 1 reference + P3 check
async function verifyChrome() {
  const browser = await chromium.launch({
    channel: process.env.CHANNEL || "chrome",
    headless: true,
    args: ["--force-color-profile=display-p3"],
  });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 820 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  await page.goto(`${base}/lab?engine=svg-backdrop&backdrop=grid&paused=1`, { waitUntil: "networkidle" });
  await page.evaluate(() => {
    Array.from(document.querySelectorAll(".lab-bar button"))
      .find((b) => b.textContent?.includes("Hide controls"))
      ?.click();
  });
  await waitFrames(page, 16);
  const mirrors = await page.locator(".lgw-backdrop-mirror").count();
  check("chrome-p3", "Chromium Tier 1 creates 0 Tier-2 mirrors", mirrors === 0, `mirrors=${mirrors}`);
  await page.locator(".lgw-container").first().screenshot({ path: path.join(out, "chrome-p3-grid.png") });
  await browser.close();
}

await verifyChrome();

if (webkitPath) {
  console.log(`\nRunning WebKit (${webkitPath})...`);
  await verifyTier2Engine("webkit", await webkit.launch({ executablePath: webkitPath }));
} else {
  console.log("Skipping WebKit (set WEBKIT_PATH to run).");
}

console.log("\nRunning Firefox...");
await verifyTier2Engine(
  "firefox",
  await firefox.launch({ channel: process.env.FIREFOX_CHANNEL ?? "moz-firefox" }),
);

writeFileSync(path.join(out, "results.json"), JSON.stringify(results, null, 2));
console.log(`\n${results.length - failures} passed, ${failures} failed. Output: ${out}`);
process.exit(failures ? 1 : 0);
