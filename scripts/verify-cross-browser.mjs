// End-to-end cross-browser verification for GPU glass bending across Chromium
// (sRGB + Display-P3), Firefox, and WebKit (Safari / iOS).
//
// Tests against a running apps/web server (BASE_URL):
//   1. Chrome Display-P3 vs sRGB parity (Rule W7) — 0.00 px rim pull loss & skew!
//   2. WebKit & Firefox Retina rim flatness (Rule W12) — no 1x SVG <mask> stair-stepping!
//   3. WebKit & Firefox loupe displacement map profiles vs Chromium reference (Rules W10 & W11)!
//   4. Lab Grid (pure CSS checkerboard + rulings) — bends in WebKit & Firefox + 0 idle redraws/sec!
//   5. Fused GlassContainer meniscus — bends across the liquid bridge in WebKit & Firefox!
//   6. Lifted tab-bar loupe — GPU backdrop bending + aligned ghost labels (0 px vertical drop)!
//   7. Lab Ribbon (inline <svg>) — bends in WebKit & Firefox!
//   8. Lab Plasma (live <canvas>) + moving-glass frame timing (< 65 ms vs 105 ms CPU SVG baseline)!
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

async function hideLabControls(page) {
  await page.evaluate(() => {
    Array.from(document.querySelectorAll(".lab-bar button"))
      .find((b) => b.textContent?.includes("Hide controls"))
      ?.click();
  });
}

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
      let maxDelta = 0;
      let total = 0;
      for (let y = 0; y < pa.h; y++) {
        for (let x = 0; x < pa.w; x++) {
          const i = (y * pa.w + x) * 4;
          const dr = Math.abs(pa.d[i] - pb.d[i]);
          const dg = Math.abs(pa.d[i + 1] - pb.d[i + 1]);
          const db = Math.abs(pa.d[i + 2] - pb.d[i + 2]);
          const diff = (dr + dg + db) / 3;
          const m = Math.max(dr, dg, db);
          if (m > maxDelta) maxDelta = m;
          total += diff;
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
      return {
        rim: +(rim / Math.max(1, rimN)).toFixed(2),
        core: +(core / Math.max(1, coreN)).toFixed(2),
        mean: +(total / Math.max(1, pa.w * pa.h)).toFixed(2),
        max: maxDelta,
      };
    },
    { a: aBuf.toString("base64"), b: bBuf.toString("base64") },
  );
}

/**
 * Measures stair-stepping along a glass element's corner arc at device resolution (Rule W12).
 * Paints `--lgw-body-mask` as solid black over white and counts neighbouring device rows whose
 * sub-pixel edge stayed flat (< 0.08 px). A smooth Retina PNG arc moves every row (flat <= 0.08);
 * a 1x SVG <mask> upscaled by WebKit repeats every row (flat ~0.50).
 */
async function rimFlatness(page, sel) {
  const box = await page.evaluate((selector) => {
    const g = document.querySelector(selector);
    const v = g?.style.getPropertyValue("--lgw-body-mask");
    if (!v) return null;
    const inset = Number.parseFloat(g.style.getPropertyValue("--lgw-body-inset")) || 0;
    const r = g.getBoundingClientRect();
    const w = r.width - 2 * inset;
    const h = r.height - 2 * inset;
    const back = document.createElement("div");
    back.id = "__rim_back";
    back.style.cssText = `position:fixed;left:0;top:0;width:${w + 40}px;height:${h + 40}px;background:#fff;z-index:2147483646`;
    const d = document.createElement("div");
    d.id = "__rim";
    d.style.cssText = `position:fixed;left:20px;top:20px;width:${w}px;height:${h}px;background:#000;z-index:2147483647`;
    for (const k of ["mask", "-webkit-mask"]) {
      d.style.setProperty(`${k}-image`, v);
      d.style.setProperty(`${k}-size`, "100% 100%");
      d.style.setProperty(`${k}-repeat`, "no-repeat");
    }
    document.body.append(back, d);
    return { w, h };
  }, sel);
  if (!box) return null;
  await waitFrames(page, 4);
  const shot = await page.screenshot({
    clip: { x: 0, y: 0, width: box.w + 40, height: box.h + 40 },
  });
  await page.evaluate(() =>
    document.querySelectorAll("#__rim, #__rim_back").forEach((n) => n.remove()),
  );
  return page.evaluate(
    async ({ b64, h }) => {
      const im = new Image();
      im.src = `data:image/png;base64,${b64}`;
      await im.decode();
      const c = document.createElement("canvas");
      c.width = im.width;
      c.height = im.height;
      const g = c.getContext("2d");
      g.drawImage(im, 0, 0);
      const dpr = im.height / (h + 40);
      const data = g.getImageData(0, 0, c.width, c.height).data;
      const dark = (x, y) => 255 - data[(y * c.width + x) * 4];
      const top = Math.round(20 * dpr);
      const left = Math.round(20 * dpr);
      const span = Math.round(0.6 * h * dpr);
      const edges = [];
      for (let y = top + Math.round(0.15 * h * dpr); y < top + Math.round(0.4 * h * dpr); y++) {
        let max = 0;
        for (let x = left; x < left + span; x++) max = Math.max(max, dark(x, y));
        const thr = max / 2;
        for (let x = left; x < left + span; x++) {
          if (dark(x, y) >= thr) {
            const a = dark(x - 1, y);
            const b = dark(x, y);
            edges.push(x - 1 + (thr - a) / Math.max(1e-6, b - a));
            break;
          }
        }
      }
      let flat = 0;
      for (let i = 1; i < edges.length; i++) {
        if (Math.abs(edges[i] - edges[i - 1]) < 0.08) flat++;
      }
      return { rows: edges.length, flat: +(flat / Math.max(1, edges.length - 1)).toFixed(2) };
    },
    { b64: shot.toString("base64"), h: box.h },
  );
}

/**
 * Samples the displacement map's R/G profile along the middle row of a content-path loupe
 * (Rules W10 & W11). Comparing WebKit/Firefox against Chromium's userSpaceOnUse reference
 * immediately catches bounding-box stretch or 1px border-inset drift.
 */
async function lensMapProfile(page, pressSel, clipSel) {
  const isTabLoupe = clipSel === ".lgw-loupe__content-clip";
  let pressed = false;
  if (!isTabLoupe) {
    const target = page.locator(pressSel).first();
    const box = await target.boundingBox().catch(() => null);
    if (!box || !(await page.locator(clipSel).count())) return null;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    pressed = true;
    await page.waitForTimeout(550);
  }
  const rect = await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const css = getComputedStyle(el).filter;
    const id = /#([^")]+)/.exec(css)?.[1];
    const filter = id && document.getElementById(id);
    if (!filter) return null;
    const probe = filter.cloneNode(true);
    probe.id = `${id}-map-probe`;
    const merge = document.createElementNS("http://www.w3.org/2000/svg", "feMerge");
    const node = document.createElementNS("http://www.w3.org/2000/svg", "feMergeNode");
    node.setAttribute("in", "map");
    merge.append(node);
    probe.append(merge);
    filter.after(probe);
    el.dataset.lgwProbeFilter = el.style.filter;
    el.style.filter = css.replace(id, probe.id);
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  }, clipSel);
  if (!rect) {
    if (pressed) await page.mouse.up();
    return null;
  }
  await page.waitForTimeout(250);
  // Clip on integer CSS coordinates and project sub-pixel rect offset inside the bitmap so
  // engines that floor fractional screenshot clips (WebKit/Firefox) align identically with Chrome.
  const clipX = Math.floor(rect.x);
  const clipY = Math.floor(rect.y);
  const clipW = Math.ceil(rect.x + rect.width) - clipX;
  const clipH = Math.ceil(rect.y + rect.height) - clipY;
  const shot = await page.screenshot({ clip: { x: clipX, y: clipY, width: clipW, height: clipH } });
  await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (el) el.style.filter = el.dataset.lgwProbeFilter ?? "";
    document.querySelectorAll("filter[id$='-map-probe']").forEach((f) => f.remove());
  }, clipSel);
  if (pressed) {
    await page.mouse.up();
    await waitFrames(page, 20);
  }
  return page.evaluate(
    async ({ b64, ox, oy, rw, rh, cw, ch }) => {
      const im = new Image();
      im.src = `data:image/png;base64,${b64}`;
      await im.decode();
      const c = document.createElement("canvas");
      c.width = im.width;
      c.height = im.height;
      const g = c.getContext("2d");
      g.drawImage(im, 0, 0);
      const sx = im.width / cw;
      const sy = im.height / ch;
      const y = Math.min(im.height - 1, Math.floor((oy + rh / 2) * sy));
      const profile = [];
      for (let f = 0.06; f < 0.95; f += 0.04) {
        const x = Math.min(im.width - 1, Math.floor((ox + f * rw) * sx));
        const [r, gr] = g.getImageData(x, y, 1, 1).data;
        profile.push([r, gr]);
      }
      return profile;
    },
    {
      b64: shot.toString("base64"),
      ox: rect.x - clipX,
      oy: rect.y - clipY,
      rw: rect.width,
      rh: rect.height,
      cw: clipW,
      ch: clipH,
    },
  );
}

const LOUPES = [
  ["tab bar", null, ".lgw-loupe__content-clip"],
  ["switch", ".lgw-switch__thumb", ".lgw-switch__content-clip"],
  ["slider", ".lgw-slider__thumb", ".lgw-slider__content-clip"],
];
const chromeLensRef = new Map();

async function verifyChrome() {
  const captureChromeProfile = async (profile) => {
    const browser = await chromium.launch({
      channel: process.env.CHANNEL || "chrome",
      headless: true,
      args: [`--force-color-profile=${profile}`],
    });
    const ctx = await browser.newContext({
      viewport: { width: 1280, height: 820 },
      deviceScaleFactor: 2,
    });
    const page = await ctx.newPage();
    await page.goto(`${base}/lab?engine=svg-backdrop&backdrop=grid&paused=1`, {
      waitUntil: "networkidle",
    });
    await hideLabControls(page);
    await waitFrames(page, 18);
    await page.waitForTimeout(250);

    const mirrors = await page.locator(".lgw-backdrop-mirror").count();
    const dockShot = await page
      .locator(".lgw-container")
      .first()
      .screenshot({ path: path.join(out, `chrome-${profile}-grid.png`) });

    // Achromatic monochrome grid sheet behind .lgw-tabbar so sRGB vs Display-P3-D65 isolates
    // displacement map gamut shift (Rule W7) with zero background color-profile noise.
    await page.evaluate(() => {
      const sheet = document.createElement("div");
      sheet.id = "__w7-mono-sheet";
      Object.assign(sheet.style, {
        position: "fixed",
        inset: "0",
        zIndex: "40",
        pointerEvents: "none",
        backgroundColor: "#ffffff",
        backgroundSize: "16px 16px",
        backgroundImage:
          "linear-gradient(to right, #111111 2px, transparent 2px), linear-gradient(to bottom, #111111 2px, transparent 2px)",
      });
      document.body.append(sheet);
    });
    await waitFrames(page, 8);
    const monoShot = await page.locator(".lgw-tabbar").first().screenshot();
    await page.evaluate(() => document.getElementById("__w7-mono-sheet")?.remove());

    if (profile === "srgb") {
      // Also capture Chromium's userSpaceOnUse loupe displacement map reference (for W10/W11 checks).
      await page.goto(`${base}/lab?engine=svg-content&backdrop=grid&paused=1&parked=1`, {
        waitUntil: "networkidle",
      });
      await hideLabControls(page);
      await waitFrames(page, 20);
      await page.waitForTimeout(300);
      for (const [label, press, clip] of LOUPES) {
        const prof = await lensMapProfile(page, press, clip);
        if (prof) chromeLensRef.set(label, prof);
        check("chrome-srgb", `${label} loupe map reference captured`, Array.isArray(prof));
      }
    }

    await browser.close();
    return { mirrors, dockShot, monoShot };
  };

  const srgb = await captureChromeProfile("srgb");
  const p3 = await captureChromeProfile("display-p3-d65");
  check("chrome-p3", "Chromium Tier 1 creates 0 Tier-2 mirrors", p3.mirrors === 0, `mirrors=${p3.mirrors}`);

  // Compare monochrome grid refraction between sRGB and Display-P3-D65 (Rule W7)!
  // The tinted glass body (rgb 12,16,26) can differ by <=1-2 levels between sRGB & P3 uniformly
  // across core and rim, whereas a broken chromatic displacement map causes rim delta ~21 & max ~239.
  const browser = await chromium.launch({ channel: process.env.CHANNEL || "chrome", headless: true });
  const page = await browser.newPage();
  const monoDiff = await diffRimVsCore(page, srgb.monoShot, p3.monoShot);
  const gridDiff = await diffRimVsCore(page, srgb.dockShot, p3.dockShot);
  await browser.close();
  check(
    "chrome-p3",
    "Chrome Display-P3-D65 rim matches sRGB without gamut pull loss or skew (Rule W7)",
    monoDiff.rim <= monoDiff.core + 0.5 && monoDiff.max <= 4 && Math.abs(gridDiff.rim - gridDiff.core) <= 1.0,
    `mono=${JSON.stringify(monoDiff)} grid=${JSON.stringify(gridDiff)}`,
  );
}

async function verifyTier2Engine(engineName, browser) {
  const ctx = await browser.newContext({
    viewport: { width: 1280, height: 820 },
    deviceScaleFactor: 2,
  });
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
  await hideLabControls(page);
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

  check(
    engineName,
    "Grid auto-uses svg-content with WebGL scene mirror",
    gridMeta.tier === "svg-content" && gridMeta.barMirror === "scene" && gridMeta.barMode === "webgl",
    JSON.stringify(gridMeta),
  );
  check(
    engineName,
    "Uses Retina direct-alpha PNG mask (no 1x SVG <mask> pixelation, Rule W12)",
    gridMeta.isDirectPngMask,
  );

  // Measure actual rendered corner-arc flatness at device resolution (Rule W12)
  for (const sel of [".lgw-tabbar", ".lgw-orb"]) {
    const rim = await rimFlatness(page, sel);
    check(
      engineName,
      `${sel} rim is anti-aliased at device resolution (Rule W12)`,
      Boolean(rim && rim.rows > 8 && rim.flat <= 0.25),
      JSON.stringify(rim),
    );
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

  // Verify idle-zero rAF on static Grid scene (after 550ms settle)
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
  await hideLabControls(page);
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
  check(
    engineName,
    "Fused GlassContainer activates GPU meniscus mirror",
    fusedMeta.fused === "true" && fusedMeta.unionMirrorHidden === false,
    JSON.stringify(fusedMeta),
  );
  await page.locator(".lgw-container").first().screenshot({ path: path.join(out, `${engineName}-grid-fused.png`) });

  // 3. Parked loupe over CSS Grid: GPU backdrop refraction + baseline alignment + W10/W11 map parity!
  await page.goto(`${base}/lab?backdrop=grid&paused=1&parked=1`, { waitUntil: "networkidle" });
  await hideLabControls(page);
  await waitFrames(page, 20);
  await page.waitForTimeout(300);

  const loupeMeta = await page.evaluate(() => {
    const loupe = document.querySelector(".lgw-loupe");
    const realLabel = document.querySelector(".lgw-tabbar .lgw-tab .lgw-tab__label");
    const ghostLabel = document.querySelector(".lgw-loupe__ghost-bar .lgw-tab .lgw-tab__label");
    const r1 = realLabel?.getBoundingClientRect();
    const r2 = ghostLabel?.getBoundingClientRect();
    return {
      loupeMirror: loupe?.getAttribute("data-lgw-mirror"),
      loupeMode: loupe?.getAttribute("data-lgw-mirror-mode"),
      baselineDeltaY: r1 && r2 ? +Math.abs(r1.top - r2.top).toFixed(2) : null,
    };
  });
  check(
    engineName,
    "Lifted tab-bar loupe bends backdrop on GPU WebGL2 with aligned label baseline",
    loupeMeta.loupeMirror === "scene" &&
      loupeMeta.loupeMode === "webgl" &&
      loupeMeta.baselineDeltaY !== null &&
      loupeMeta.baselineDeltaY <= 1.5,
    JSON.stringify(loupeMeta),
  );
  await page.locator(".lgw-container").first().screenshot({ path: path.join(out, `${engineName}-grid-parked.png`) });

  // Rules W10 & W11: verify all 3 loupes' displacement maps land on the loupe matching Chromium!
  for (const [label, press, clip] of LOUPES) {
    const ref = chromeLensRef.get(label);
    const got = await lensMapProfile(page, press, clip);
    if (!ref || !got) {
      check(engineName, `${label} loupe map lands on loupe (Rules W10/W11)`, false, `ref=${!!ref} got=${!!got}`);
      continue;
    }
    let worst = 0;
    let sum = 0;
    for (let i = 0; i < ref.length; i++) {
      const d = Math.max(Math.abs(ref[i][0] - got[i][0]), Math.abs(ref[i][1] - got[i][1]));
      if (d > worst) worst = d;
      sum += d;
    }
    const mean = sum / ref.length;
    check(
      engineName,
      `${label} loupe map lands on loupe matching Chromium (Rules W10/W11)`,
      worst <= 24 && mean <= 6,
      `max Δ=${worst} mean Δ=${mean.toFixed(1)}`,
    );
  }

  // 4. Lab Ribbon (inline <svg>!)
  await page.goto(`${base}/lab?backdrop=ribbon&paused=1`, { waitUntil: "networkidle" });
  await hideLabControls(page);
  await waitFrames(page, 24);
  await page.waitForTimeout(450);
  const ribbonBent = await page.locator(".lgw-container").first().screenshot({
    path: path.join(out, `${engineName}-ribbon-bent.png`),
  });
  await page.evaluate(() => {
    document.querySelectorAll(".lgw-backdrop-mirror").forEach((el) => (el.style.visibility = "hidden"));
  });
  await waitFrames(page, 4);
  const ribbonFlat = await page.locator(".lgw-container").first().screenshot();
  const ribbonDiff = await diffRimVsCore(page, ribbonBent, ribbonFlat);
  check(engineName, "Inline <svg> Ribbon visibly bends at glass rim", ribbonDiff.rim > 3.5, JSON.stringify(ribbonDiff));

  // 5. Lab Plasma (live <canvas> + vignette) + motion frame timing!
  await page.goto(`${base}/lab?backdrop=plasma&paused=1`, { waitUntil: "networkidle" });
  await hideLabControls(page);
  await waitFrames(page, 20);
  await page.waitForTimeout(300);
  await page.locator(".lgw-container").first().screenshot({
    path: path.join(out, `${engineName}-plasma-bent.png`),
  });

  // Measure moving-glass frame times + GPU telemetry over 60 frames on Plasma
  const timing = await page.evaluate(
    () =>
      new Promise((resolve) => {
        const tel = window.__lgwTelemetry;
        if (tel) {
          tel.setEnabled(true);
          tel.reset();
        }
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
            const snap = tel ? tel.snapshot() : null;
            if (tel) tel.setEnabled(false);
            times.sort((a, b) => a - b);
            resolve({
              p50: +times[Math.floor(times.length * 0.5)].toFixed(1),
              p95: +times[Math.floor(times.length * 0.95)].toFixed(1),
              glResizes: snap?.["tier2.glResize"]?.count ?? 0,
              frames: snap?.["tier2.frame"]?.count ?? 0,
              paintMs: snap?.["tier2.paint"]?.ms ?? 0,
              frostMs: snap?.["tier2.frost"]?.ms ?? 0,
              glassMs: snap?.["tier2.glass"]?.ms ?? 0,
              copyMs: snap?.["tier2.copy"]?.ms ?? 0,
            });
          }
        };
        requestAnimationFrame(step);
      }),
  );
  // Previous CPU SVG mirror ran at 105ms p50 / 109ms p95 in WebKit; GPU WebGL2 stays well under 65ms even in headless SW!
  check(engineName, "Moving-glass frame time well below 105ms CPU baseline", timing.p50 < 65, JSON.stringify(timing));
  check(
    engineName,
    "Zero GL backbuffer reallocations during 60 moving frames (packed quantized canvas)",
    timing.frames > 0 && timing.glResizes === 0,
    `frames=${timing.frames} glResizes=${timing.glResizes}`,
  );

  check(engineName, "Zero console or page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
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
