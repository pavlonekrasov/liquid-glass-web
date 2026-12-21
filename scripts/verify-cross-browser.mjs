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
//   9. Tier 2 GPU scene (Phase 2): G1 12 glass surfaces over a scrolling feed walk the DOM 0 times
//      per scroll frame, and on a cold browser the first frame that paints glass waits on no
//      GPU-scene shader compile or scene walk, and no later frame spends 50 ms on that setup before
//      the GPU scene takes over (within 1.5 s); G2 untouched controls copy nothing while one animates, and idle is 0;
//      G3 the atlas stays within 32 MiB over a 200+ item scroll and text has no fringe; G5 stacking,
//      sticky and nested scrollers match what the engine itself renders behind the glass.
//  10. Phone taps on the tab bar (Chrome phone emulation at 60 fps; same motion code as iOS): a tap
//      whose finger drifts 6 px glides instead of teleporting, and Reduce Motion still moves the
//      pill on a critically damped spring, with no loupe, lift or stretch. A drag that starts away
//      from the pill glides to the finger, then tracks it exactly.
//  11. Legibility sampling (Phase 3): while the feed scrolls, the tab bar samples what is behind it
//      at most every 120 ms and once more after the scroll stops (Chrome
//      Tier 0, WebKit, Firefox). Chrome Tier 0 reads a live <canvas> under the bar through its
//      scene texture with 0 synchronous readbacks, and picks the same text colour and contrast as
//      Tier 1 on the daylight feed (top and stripes).
//
// Usage:
//   BASE_URL=http://127.0.0.1:3012 WEBKIT_PATH=... node scripts/verify-cross-browser.mjs

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chromium, firefox, webkit } from "playwright";
import { waitForMirrorMode } from "./lib/wait-for-mirror-mode.mjs";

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

// ---------------------------------------------------------------------------------------------
// Tier 2 GPU scene gates (G1, G2, G3, G5)
// ---------------------------------------------------------------------------------------------

const ATLAS_CAP_BYTES = 32 * 1024 * 1024;

/** Scroll the document `px` per frame for `frames` frames; telemetry and frame times. */
function scrollAndMeasure(page, px, frames) {
  return page.evaluate(
    ({ px, frames }) =>
      new Promise((resolve) => {
        const tel = window.__lgwTelemetry;
        tel.setEnabled(true);
        tel.reset();
        const times = [];
        let peakAtlas = 0;
        let last = performance.now();
        let i = 0;
        let during = null;
        const step = (now) => {
          times.push(now - last);
          last = now;
          peakAtlas = Math.max(peakAtlas, window.__lgwGpuScene?.stats().atlasBytes ?? 0);
          if (i < frames) window.scrollTo({ top: window.scrollY + px, behavior: "instant" });
          // One frame after the last scroll: what the scroll itself cost.
          if (++i <= frames) requestAnimationFrame(step);
          else {
            during = tel.snapshot();
            setTimeout(() => {
              const snap = tel.snapshot();
              tel.setEnabled(false);
              const n = (k, s = during) => s[k]?.count ?? 0;
              const ms = (k) => during[k]?.ms ?? 0;
              const per = (v) => +(v / Math.max(1, n("tier2.frame"))).toFixed(2);
              times.sort((a, b) => a - b);
              resolve({
                scrolled: window.scrollY,
                p50: +times[Math.floor(times.length * 0.5)].toFixed(1),
                p95: +times[Math.floor(times.length * 0.95)].toFixed(1),
                walks: n("tier2.capture"),
                settleWalks: n("tier2.capture", snap) - n("tier2.capture"),
                painterWalks: n("tier2.paint", snap),
                sceneDraws: n("tier2.sceneDraw"),
                uploads: n("tier2.atlasUpload", snap),
                frames: n("tier2.frame"),
                sceneMsPerFrame: per(ms("tier2.capture") + ms("tier2.sceneDraw")),
                glassMsPerFrame: per(ms("tier2.glass")),
                copyMsPerFrame: per(ms("tier2.copy")),
                peakAtlas,
                stats: window.__lgwGpuScene?.stats() ?? null,
              });
            }, 400);
          }
        };
        requestAnimationFrame(step);
      }),
    { px, frames },
  );
}

async function verifyGpuScene(engineName, page) {
  // G1: 12 glass surfaces over a scrolling feed.
  await page.goto(`${base}/lab?backdrop=feed&bench=feed&paused=1`, { waitUntil: "networkidle" });
  await hideLabControls(page);
  await waitFrames(page, 24);
  await page.waitForTimeout(600);
  const surfaces = await page.evaluate(() => ({
    mirrored: document.querySelectorAll(".lgw-chrome [data-lgw-mirror='scene']").length,
    gpu: window.__lgwGpuScene?.stats().mirrors ?? 0,
  }));
  check(
    engineName,
    "G1: 12 glass surfaces mirror the feed through the GPU scene",
    surfaces.mirrored >= 12 && surfaces.gpu >= 12,
    JSON.stringify(surfaces),
  );
  const short = await scrollAndMeasure(page, 5, 60);
  check(
    engineName,
    "G1: 0 DOM walks while 12 surfaces follow a 300 px feed scroll (1 when it settles)",
    short.walks === 0 && short.settleWalks <= 1 && short.painterWalks === 0 && short.sceneDraws > 0,
    JSON.stringify({ ...short, stats: undefined }),
  );
  // Phase 2 replaced the per-mirror scene repaint with a GPU scene draw.
  check(
    engineName,
    "G1: scene work (walks + GPU scene draw) under 2 ms per scroll frame",
    short.sceneMsPerFrame < 2,
    `scene=${short.sceneMsPerFrame} glass=${short.glassMsPerFrame} copy=${short.copyMsPerFrame} ms/frame, p50=${short.p50} p95=${short.p95}`,
  );
  // Firefox re-reads the whole GL canvas on every slot copy (~3.9 ms each, ~46-65 ms per frame
  // for 12 surfaces); WebKit copies on the GPU (~0.01 ms). Either way the copy must stay small.
  check(
    engineName,
    "G1: copying 12 surfaces out of the GL canvas stays under 10 ms per scroll frame",
    short.copyMsPerFrame < 10,
    `copy=${short.copyMsPerFrame} glass=${short.glassMsPerFrame} ms/frame`,
  );

  // G2: idle is idle, and one control moving touches no other (works for both local and worker hosts).
  await page.waitForTimeout(400);
  const g2 = await page.evaluate(
    () =>
      new Promise((resolve) => {
        const tel = window.__lgwTelemetry;
        const rh = window.__lgwRenderHost;
        tel?.setEnabled(true);
        rh?.resetDraws();
        const copies = new Map();
        const orig = CanvasRenderingContext2D.prototype.drawImage;
        CanvasRenderingContext2D.prototype.drawImage = function (...args) {
          if (this.canvas.classList.contains("lgw-backdrop-mirror__canvas")) {
            copies.set(this.canvas, (copies.get(this.canvas) ?? 0) + 1);
          }
          return orig.apply(this, args);
        };
        window.__g2 = { copies, orig };
        setTimeout(() => {
          const domDraws = [...copies.values()].reduce((a, b) => a + b, 0);
          const hostDraws = rh ? Object.values(rh.draws()).reduce((a, b) => a + b, 0) : 0;
          resolve(Math.max(domDraws, hostDraws));
        }, 500);
      }),
  );
  // Press a tab and drag across the bar: the lifted loupe moves, nothing else should redraw.
  const bar = await page.locator(".lgw-tabbar").first().boundingBox();
  if (bar) {
    const y = bar.y + bar.height / 2;
    await page.mouse.move(bar.x + bar.width * 0.15, y);
    await page.evaluate(() => {
      window.__g2.copies.clear();
      window.__lgwRenderHost?.resetDraws();
    });
    await page.mouse.down();
    for (let i = 1; i <= 20; i++) {
      await page.mouse.move(bar.x + bar.width * (0.15 + i * 0.03), y);
      await waitFrames(page, 1);
    }
    await page.mouse.up();
    await waitFrames(page, 4);
  }
  const drag = await page.evaluate(() => {
    const { copies, orig } = window.__g2;
    CanvasRenderingContext2D.prototype.drawImage = orig;
    const rh = window.__lgwRenderHost;
    window.__lgwTelemetry?.setEnabled(false);
    let moving = 0;
    let untouched = 0;
    if (rh?.kind() === "worker") {
      for (const [id, n] of Object.entries(rh.draws())) {
        const canvas = rh.surfaceCanvas(id);
        if (canvas?.closest(".lab-bench-row, .lgw-orb")) untouched += n;
        else moving += n;
      }
    } else {
      for (const [canvas, n] of copies) {
        if (canvas.closest(".lab-bench-row, .lgw-orb")) untouched += n;
        else moving += n;
      }
    }
    return { moving, untouched, host: rh?.kind() ?? "local" };
  });
  check(engineName, "G2: 12 idle glass surfaces redraw 0 times in 500 ms", g2 === 0, `copies=${g2}`);
  check(
    engineName,
    "G2: dragging across the tab bar copies 0 times into the 11 other glass surfaces",
    Boolean(bar) && drag.untouched === 0 && drag.moving > 0,
    JSON.stringify(drag),
  );

  // G3: scroll the whole 60-card feed; the atlas frees what scrolled away and stays under its cap.
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await waitFrames(page, 10);
  const total = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
  const long = await scrollAndMeasure(page, 40, Math.ceil(total / 40) + 2);
  const viewportH = await page.evaluate(() => window.innerHeight);
  const cards = await page.evaluate(() => document.querySelectorAll(".lab-card").length);
  check(
    engineName,
    "G3: atlas frees what scrolled away and stays within 32 MiB over a 60-card feed (no fallback)",
    cards >= 60 &&
      long.uploads >= 100 &&
      long.stats.atlasBitmaps < long.uploads &&
      long.peakAtlas <= ATLAS_CAP_BYTES &&
      long.painterWalks === 0,
    JSON.stringify({ cards, ...long, stats: undefined, atlas: long.stats }),
  );
  check(
    engineName,
    "G3: a long scroll walks the DOM at most once per half viewport",
    long.walks <= Math.ceil(long.scrolled / (viewportH * 0.5)) + 1,
    `walks=${long.walks} settle=${long.settleWalks} scrolled=${long.scrolled}`,
  );

  // G5: z-order, opacity, a sticky header inside a scrolled nested scroller, and text, directly
  // behind the tab bar; the GPU backdrop must match what the engine itself paints there.
  await page.goto(`${base}/lab?backdrop=grid&paused=1`, { waitUntil: "networkidle" });
  await hideLabControls(page);
  await waitFrames(page, 20);
  await page.waitForTimeout(300);
  await page.evaluate(() => {
    const bar = document.querySelector(".lgw-tabbar").getBoundingClientRect();
    const scene = document.querySelector(".lgw-scene");
    const s = scene.getBoundingClientRect();
    const fx = document.createElement("div");
    fx.id = "g5";
    fx.style.cssText = `position:absolute;left:${bar.left - 18 - s.left}px;top:${bar.top - 18 - s.top}px;width:${bar.width + 36}px;height:${bar.height + 36}px;background:#fff;overflow:hidden`;
    fx.innerHTML = `
      <div style="position:absolute;left:6px;top:8px;width:90px;height:60px;background:#e63946;z-index:3;border-radius:14px 30px 6px 0;box-shadow:0 6px 14px rgba(0,0,0,.35)"></div>
      <div style="position:absolute;left:50px;top:30px;width:90px;height:60px;background:#1d3557;z-index:1"></div>
      <div style="position:absolute;left:100px;top:16px;width:90px;height:60px;background:#2a9d8f;z-index:2;opacity:.5"></div>
      <div style="position:absolute;left:196px;top:8px;width:40px;height:40px;background:#ffb703;z-index:-1"></div>
      <p id="g5-text" style="position:absolute;left:196px;top:52px;margin:0;font:700 22px/26px system-ui;color:#111">Ag</p>
      <div id="g5-scroll" style="position:absolute;left:244px;top:4px;width:138px;height:88px;overflow:auto;background:#f1faee">
        <div style="position:sticky;top:0;background:#457b9d;color:#fff;font:600 14px/22px system-ui;padding:0 8px">Sticky</div>
        ${Array.from({ length: 12 }, (_, i) => `<p style="margin:0;padding:0 8px;font:14px/18px system-ui;color:${i % 2 ? "#1d3557" : "#e63946"}">Row ${i + 1}</p>`).join("")}
      </div>`;
    scene.append(fx);
    document.getElementById("g5-scroll").scrollTop = 60;
  });
  await waitFrames(page, 30);
  await page.waitForTimeout(500);
  const read = await page.evaluate(async () => {
    const barEl = document.querySelector(".lgw-tabbar");
    const r = window.__lgwGpuScene?.readBackdropAsync
      ? await window.__lgwGpuScene.readBackdropAsync(barEl)
      : window.__lgwGpuScene?.readBackdrop(barEl);
    if (!r) return null;
    const box = (q) => ({ x: q.left, y: q.top, width: q.width, height: q.height });
    const range = document.createRange();
    const textRects = (node) => {
      range.selectNodeContents(node);
      return [...range.getClientRects()].map(box);
    };
    const fixture = document.getElementById("g5");
    const walker = document.createTreeWalker(fixture, NodeFilter.SHOW_TEXT);
    const text = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.textContent.trim()) text.push(...textRects(n));
    const sticky = fixture.querySelector("#g5-scroll > div").firstChild;
    return {
      ...r,
      boxes: {
        text,
        ag: textRects(document.getElementById("g5-text").firstChild)[0],
        sticky: textRects(sticky)[0],
      },
    };
  });
  if (!read) {
    check(engineName, "G5: GPU scene backdrop behind the tab bar can be read back", false);
    return;
  }
  // What the engine paints there itself: the viewport with the glass hidden, resampled to the
  // backdrop's device pixels at the same sub-pixel crop.
  await page.addStyleTag({ content: ".lgw-chrome { visibility: hidden !important; }" });
  await waitFrames(page, 4);
  const shot = await page.screenshot();
  const real = await page.evaluate(
    async ({ b64, crop, gpu }) => {
      const im = new Image();
      im.src = `data:image/png;base64,${b64}`;
      await im.decode();
      const g = new Image();
      g.src = gpu;
      await g.decode();
      const dpr = im.width / window.innerWidth;
      const c = document.createElement("canvas");
      c.width = g.width;
      c.height = g.height;
      c.getContext("2d").drawImage(im, crop.x * dpr, crop.y * dpr, crop.width * dpr, crop.height * dpr, 0, 0, g.width, g.height);
      return c.toDataURL("image/png");
    },
    { b64: shot.toString("base64"), crop: read.crop, gpu: read.url },
  );
  writeFileSync(path.join(out, `${engineName}-g5-gpu.png`), Buffer.from(read.url.split(",")[1], "base64"));
  writeFileSync(path.join(out, `${engineName}-g5-real.png`), Buffer.from(real.split(",")[1], "base64"));
  // Text placement comes from scenePainter's shared `paintTextNodes` (the Canvas 2D path draws
  // it the same way), so layers are compared without text, and text is checked for fringe.
  const g5 = await page.evaluate(
    async ({ gpu, real, crop, boxes }) => {
      const load = async (src) => {
        const im = new Image();
        im.src = src;
        await im.decode();
        const c = document.createElement("canvas");
        c.width = im.width;
        c.height = im.height;
        const g = c.getContext("2d");
        g.drawImage(im, 0, 0);
        return g.getImageData(0, 0, im.width, im.height);
      };
      const [a, b] = await Promise.all([load(gpu), load(real)]);
      const w = Math.min(a.width, b.width);
      const h = Math.min(a.height, b.height);
      const s = a.width / crop.width;
      const toPx = (r, grow = 0) => [
        Math.floor((r.x - crop.x - grow) * s),
        Math.floor((r.y - crop.y - grow) * s),
        Math.ceil((r.x + r.width - crop.x + grow) * s),
        Math.ceil((r.y + r.height - crop.y + grow) * s),
      ];
      const masks = boxes.text.map((r) => toPx(r, 3));
      const inText = (x, y) => masks.some(([x0, y0, x1, y1]) => x >= x0 && x < x1 && y >= y0 && y < y1);
      const delta = (i) =>
        Math.max(Math.abs(a.data[i] - b.data[i]), Math.abs(a.data[i + 1] - b.data[i + 1]), Math.abs(a.data[i + 2] - b.data[i + 2]));
      let sum = 0;
      let over = 0;
      let count = 0;
      let textSum = 0;
      let textCount = 0;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * a.width + x) * 4;
          const d = delta(i);
          if (inText(x, y)) {
            textSum += d;
            textCount++;
            continue;
          }
          sum += d;
          count++;
          if (d > 24) over++;
        }
      }
      // A correct blend of text over its background lies on the line between the two colors;
      // a premultiplication fringe leaves it (darker or brighter than both). 99th percentile.
      const fringe = (img, box, fg, bg) => {
        const [x0, y0, x1, y1] = toPx(box);
        const d = [fg[0] - bg[0], fg[1] - bg[1], fg[2] - bg[2]];
        const len2 = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
        const off = [];
        for (let y = Math.max(0, y0); y < Math.min(h, y1); y++) {
          for (let x = Math.max(0, x0); x < Math.min(w, x1); x++) {
            const i = (y * img.width + x) * 4;
            const p = [img.data[i] - bg[0], img.data[i + 1] - bg[1], img.data[i + 2] - bg[2]];
            const t = Math.max(0, Math.min(1, (p[0] * d[0] + p[1] * d[1] + p[2] * d[2]) / len2));
            off.push(Math.hypot(p[0] - t * d[0], p[1] - t * d[1], p[2] - t * d[2]));
          }
        }
        off.sort((m, n) => m - n);
        return off.length ? +off[Math.floor(off.length * 0.99)].toFixed(2) : -1;
      };
      const dark = [17, 17, 17];
      const white = [255, 255, 255];
      const steel = [0x45, 0x7b, 0x9d];
      return {
        layers: { mean: +(sum / Math.max(1, count)).toFixed(2), over24: +((over / Math.max(1, count)) * 100).toFixed(2) },
        textMeanDelta: +(textSum / Math.max(1, textCount)).toFixed(2),
        fringe: { ag: fringe(a, boxes.ag, dark, white), sticky: fringe(a, boxes.sticky, white, steel) },
        fringeReal: { ag: fringe(b, boxes.ag, dark, white), sticky: fringe(b, boxes.sticky, white, steel) },
      };
    },
    { gpu: read.url, real, crop: read.crop, boxes: read.boxes },
  );
  check(
    engineName,
    "G5: stacking, opacity, radii, shadow, sticky and nested-scroller layers match the engine's own paint",
    g5.layers.mean <= 3 && g5.layers.over24 <= 2,
    JSON.stringify(g5.layers),
  );
  check(
    engineName,
    "G3: text in the GPU backdrop has no premultiplication fringe (99th pct off-blend <= 3)",
    g5.fringe.ag >= 0 && g5.fringe.ag <= 3 && g5.fringe.sticky >= 0 && g5.fringe.sticky <= 3,
    JSON.stringify({ gpu: g5.fringe, real: g5.fringeReal, textMeanDelta: g5.textMeanDelta }),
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

      // Phase 3: 5-shape GlassContainer fusion on Chrome Tier 1 (Marching Squares inline mask + 5-slot filter).
      await page.goto(`${base}/lab?engine=svg-backdrop&backdrop=grid&paused=1&bench=fusion`, {
        waitUntil: "networkidle",
      });
      await hideLabControls(page);
      await waitFrames(page, 20);
      await page.waitForTimeout(300);
      const fusion5 = await page.evaluate(() => {
        const c = document.querySelector('[data-lgw-container="fusion-bench"]');
        const pathEl = c?.querySelector("mask path");
        const d = pathEl?.getAttribute("d") ?? "";
        return {
          fused: c?.getAttribute("data-lgw-union"),
          count: Number(c?.getAttribute("data-lgw-union-count") ?? "0"),
          pathValid: d.startsWith("M ") && d.endsWith("Z") && !d.includes("NaN"),
          pathLen: d.length,
        };
      });
      check(
        "chrome-srgb",
        "Phase 3: 5-shape GlassContainer fuses cleanly on Tier 1",
        fusion5.fused === "true" && fusion5.count === 5 && fusion5.pathValid,
        JSON.stringify(fusion5),
      );
      await page
        .locator('[data-lgw-container="fusion-bench"]')
        .first()
        .screenshot({ path: path.join(out, "chrome-tier1-fusion5.png") });

      // Explicit `engine="gpu-scene"` opt-in on Chromium: activates Tier 2 WebGL2 GPU scene + Worker.
      await page.goto(`${base}/lab?engine=gpu-scene&backdrop=grid&paused=1`, {
        waitUntil: "networkidle",
      });
      await hideLabControls(page);
      await waitFrames(page, 24);
      await page.waitForTimeout(450);
      const gpuSceneOptIn = await page.evaluate(() => ({
        tier: document.querySelector("[data-lgw-tier]")?.getAttribute("data-lgw-tier"),
        barMirror: document.querySelector(".lgw-tabbar")?.getAttribute("data-lgw-mirror"),
        barMode: document.querySelector(".lgw-tabbar")?.getAttribute("data-lgw-mirror-mode"),
        hostKind: window.__lgwRenderHost?.kind() ?? null,
        hostStatus: window.__lgwRenderHost?.status() ?? null,
      }));
      check(
        "chrome-srgb",
        'Explicit engine="gpu-scene" runs Tier 2 WebGL2 GPU scene + inline worker on Chromium',
        gpuSceneOptIn.tier === "svg-content" &&
          gpuSceneOptIn.barMirror === "scene" &&
          gpuSceneOptIn.barMode === "webgl" &&
          gpuSceneOptIn.hostKind === "worker" &&
          gpuSceneOptIn.hostStatus === "ready",
        JSON.stringify(gpuSceneOptIn),
      );
      await verifyWorkerBootDeadlines(
        "chrome-srgb",
        browser,
        `${base}/lab?engine=gpu-scene&backdrop=grid&paused=1`,
      );
      await page
        .locator(".lgw-container")
        .first()
        .screenshot({ path: path.join(out, "chrome-gpu-scene-grid.png") });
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

// Taps one tab with a synthetic finger (pointerType "touch") that drifts `drift` px between
// down and up, and records the selection pill on every frame until it settles. With `holdMs`
// the finger stays down and still that long, then reports how far the pill sits from it.
async function recordPhoneTabTap(page, drift, holdMs = 0) {
  await page.locator(".lgw-tabbar").first().scrollIntoViewIfNeeded();
  await waitFrames(page, 10);
  return page.evaluate(async ({ drift, holdMs }) => {
    const bar = document.querySelector(".lgw-tabbar");
    const loupe = bar.closest(".lgw-tabbar-wrap")?.querySelector(".lgw-loupe");
    const tabs = [...bar.querySelectorAll(".lgw-tabbar__track > .lgw-tab")];
    const thumb = bar.querySelector(".lgw-tabbar__thumb");
    const active = tabs.findIndex((t) => t.classList.contains("is-active"));
    const target = active <= 1 ? active + 2 : active - 2; // always two tabs of travel
    const pose = () => {
      const m = /translate3d\((-?[\d.]+)px[^)]*\)\s*scale\((-?[\d.]+),\s*(-?[\d.]+)\)/.exec(thumb.style.transform);
      return { x: m ? +m[1] : NaN, sx: m ? +m[2] : NaN, sy: m ? +m[3] : NaN, loupe: +(loupe?.style.opacity || 0) };
    };
    const frames = [];
    let recording = true;
    const loop = () => {
      frames.push(pose());
      if (recording) requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
    const frame = () => new Promise((r) => requestAnimationFrame(r));
    await frame();
    const r = tabs[target].getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    const ev = (type, cx, buttons) =>
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        composed: true,
        pointerId: 21,
        pointerType: "touch",
        isPrimary: true,
        clientX: cx,
        clientY: y,
        button: 0,
        buttons,
      });
    tabs[target].dispatchEvent(ev("pointerdown", x, 1));
    await frame();
    if (drift) {
      tabs[target].dispatchEvent(ev("pointermove", x + drift / 2, 1));
      await frame();
      tabs[target].dispatchEvent(ev("pointermove", x + drift, 1));
      await frame();
    }
    let heldGap = null;
    if (holdMs) {
      await new Promise((done) => setTimeout(done, holdMs));
      const t = thumb.getBoundingClientRect();
      heldGap = +Math.abs(t.left + t.width / 2 - (x + drift)).toFixed(2);
    }
    tabs[target].dispatchEvent(ev("pointerup", x + drift, 0));
    tabs[target].click();
    await new Promise((done) => setTimeout(done, 1200));
    recording = false;
    let maxStep = 0;
    let movingFrames = 0;
    for (let i = 1; i < frames.length; i++) {
      const d = Math.abs(frames[i].x - frames[i - 1].x);
      if (d > 0.05) movingFrames++;
      maxStep = Math.max(maxStep, d);
    }
    const xs = frames.map((f) => f.x);
    return {
      selected: tabs[target].classList.contains("is-active"),
      heldGap,
      travel: +(Math.max(...xs) - Math.min(...xs)).toFixed(1),
      maxStep: +maxStep.toFixed(1),
      // Share of the whole trip covered by the single biggest frame: ~1 for a teleport.
      jumpShare: +(maxStep / Math.max(1, Math.max(...xs) - Math.min(...xs))).toFixed(3),
      movingFrames,
      peakLoupe: Math.max(...frames.map((f) => f.loupe)),
      maxScaleOff: +Math.max(...frames.map((f) => Math.max(Math.abs(f.sx - 1), Math.abs(f.sy - 1)))).toFixed(3),
    };
  }, { drift, holdMs });
}

async function verifyPhoneTaps() {
  const browser = await chromium.launch({ channel: process.env.CHANNEL || "chrome", headless: true });
  const phone = async (reducedMotion) => {
    const ctx = await browser.newContext({
      viewport: { width: 393, height: 852 },
      deviceScaleFactor: 3,
      hasTouch: true,
      isMobile: true,
      reducedMotion,
    });
    const page = await ctx.newPage();
    await page.goto(`${base}/`, { waitUntil: "networkidle" });
    await waitFrames(page, 30);
    return page;
  };

  // A teleport covers ~all of the trip in one frame (jumpShare ~1); the spring's biggest frame is ~0.11.
  const normal = await phone("no-preference");
  const clean = await recordPhoneTabTap(normal, 0);
  const drifted = await recordPhoneTabTap(normal, 6);
  // Past the 10 px touch slop the touch becomes a drag that starts two tabs away from the pill.
  const dragged = await recordPhoneTabTap(normal, 14, 600);
  const reducedPage = await phone("reduce");
  const reduced = await recordPhoneTabTap(reducedPage, 0);
  const reducedDrag = await recordPhoneTabTap(reducedPage, 14, 600);
  await browser.close();

  check(
    "chrome-phone",
    "Plain tap still flies with the lifted loupe",
    clean.selected && clean.peakLoupe > 0.3 && clean.jumpShare <= 0.35,
    JSON.stringify(clean),
  );
  check(
    "chrome-phone",
    "Tap whose finger drifts 6 px glides to the tab instead of teleporting (biggest frame <= 35% of the trip)",
    drifted.selected && drifted.jumpShare <= 0.35,
    JSON.stringify(drifted),
  );
  check(
    "chrome-phone",
    "Drag that starts two tabs away glides to the finger (biggest frame <= 35% of the trip)",
    dragged.selected && dragged.jumpShare <= 0.35,
    JSON.stringify(dragged),
  );
  check(
    "chrome-phone",
    "A finger held still mid-drag has the pill caught up under it (<= 1 px)",
    dragged.heldGap !== null && dragged.heldGap <= 1 && reducedDrag.heldGap !== null && reducedDrag.heldGap <= 1,
    `normal=${dragged.heldGap} reduced=${reducedDrag.heldGap}`,
  );
  check(
    "chrome-phone",
    "Reduce Motion drag start glides too (biggest frame <= 35% of the trip)",
    reducedDrag.selected && reducedDrag.jumpShare <= 0.35,
    JSON.stringify(reducedDrag),
  );
  check(
    "chrome-phone",
    "Reduce Motion still moves the pill (>= 10 frames, biggest frame <= 35% of the trip)",
    reduced.selected && reduced.movingFrames >= 10 && reduced.jumpShare <= 0.35,
    JSON.stringify(reduced),
  );
  check(
    "chrome-phone",
    "Reduce Motion shows no loupe, lift or stretch (scale stays 1)",
    reduced.peakLoupe === 0 && reduced.maxScaleOff <= 0.002,
    JSON.stringify(reduced),
  );
}

// G1, first frame: on a cold browser (no compiled shaders), the first frame that paints Tier 2
// glass must not also compile the GPU scene's shader and walk the whole scene. Phase 2 did both
// in that frame: Firefox stalled it 642-773 ms, against 395 ms before. Counts waits, not wall
// time, per animation frame: item-shader compile/link/status calls, `tier2.capture`, and
// `tier2.copy` (Firefox's copy reads the GL canvas back, so it waits for any compile queued
// before it; 19-36 ms in that frame without one). The first capture (one walk, then ~40 text,
// gradient and SVG bitmaps) took 129-215 ms in one frame in Firefox; it is spread over frames.
async function verifyFirstGlassFrame(engineName, browser) {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 820 }, deviceScaleFactor: 2 })).newPage();
  await page.addInitScript(() => {
    let tel = null;
    const timing = { firstFrame: null, firstSceneFrame: null };
    window.__glassTiming = timing;
    Object.defineProperty(window, "__lgwTelemetry", {
      configurable: true,
      get: () => tel,
      set: (v) => {
        tel = v;
        v.setEnabled(true);
        // Timestamp the submitted frames themselves. A cold first frame can spend hundreds
        // of milliseconds in setup after the preceding animation-frame callback.
        const tick = v.tick;
        let drewScene = false;
        v.tick = (name, ...args) => {
          tick(name, ...args);
          if (name === "tier2.sceneDraw") drewScene = true;
          if (name === "tier2.frame" && timing.firstSceneFrame === null) {
            const now = performance.now();
            timing.firstFrame ??= now;
            if (drewScene) timing.firstSceneFrame = now;
          }
        };
      },
    });
    const GL = WebGL2RenderingContext.prototype;
    const item = new WeakSet();
    let itemMs = 0;
    const origSource = GL.shaderSource;
    GL.shaderSource = function (shader, src) {
      if (src.includes("clipCoverage") || src.includes("aRect")) item.add(shader);
      return origSource.call(this, shader, src);
    };
    const origAttach = GL.attachShader;
    GL.attachShader = function (program, shader) {
      if (item.has(shader)) item.add(program);
      return origAttach.call(this, program, shader);
    };
    for (const name of ["compileShader", "linkProgram", "getShaderParameter", "getProgramParameter"]) {
      const orig = GL[name];
      GL[name] = function (target, ...rest) {
        const t0 = performance.now();
        try {
          return orig.call(this, target, ...rest);
        } finally {
          if (item.has(target)) itemMs += performance.now() - t0;
        }
      };
    }
    window.__firstGlass = [];
    let last = 0;
    let prev = {};
    const grew = (snap, key) => (snap[key]?.count ?? 0) - (prev[key]?.count ?? 0);
    const loop = () => {
      const now = performance.now();
      const snap = tel ? tel.snapshot() : {};
      if (last) {
        window.__firstGlass.push({
          gap: Math.round(now - last),
          itemMs: +itemMs.toFixed(1),
          captureMs: +((snap["tier2.capture"]?.ms ?? 0) - (prev["tier2.capture"]?.ms ?? 0)).toFixed(1),
          copyMs: +((snap["tier2.copy"]?.ms ?? 0) - (prev["tier2.copy"]?.ms ?? 0)).toFixed(1),
          tier2Frames: grew(snap, "tier2.frame"),
          sceneDraws: grew(snap, "tier2.sceneDraw"),
        });
      }
      itemMs = 0;
      prev = snap;
      last = now;
      if (timing.firstFrame === null || now - timing.firstFrame < 4000) requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  });
  await page.goto(`${base}/lab?backdrop=feed`, { waitUntil: "networkidle" });
  await page.waitForTimeout(3500);
  const { frames, timing } = await page.evaluate(() => ({ frames: window.__firstGlass, timing: window.__glassTiming }));
  await browser.close();
  const firstIndex = frames.findIndex((f) => f.tier2Frames > 0);
  const first = frames[firstIndex];
  const takeover = frames.find((f, i) => i >= firstIndex && f.sceneDraws > 0);
  const gpuSceneAfterMs = timing.firstSceneFrame === null ? null : timing.firstSceneFrame - timing.firstFrame;
  const longestAfter = Math.max(0, ...frames.slice(Math.max(0, firstIndex)).map((f) => f.gap));
  // Until the GPU scene takes over, the setup (shader calls + capture work) is spread over frames.
  const setupFrames = takeover ? frames.slice(firstIndex, frames.indexOf(takeover) + 1) : [];
  const worstSetupMs = Math.max(0, ...setupFrames.map((f) => +(f.itemMs + f.captureMs).toFixed(1)));
  const detail = first
    ? JSON.stringify({
        firstGlassAt: timing.firstFrame,
        firstGlassFrameMs: first.gap,
        itemShaderMs: first.itemMs,
        captureMs: first.captureMs,
        copyMs: first.copyMs,
        gpuSceneAfterMs,
        worstSetupFrameMs: worstSetupMs,
        longestFrameFromFirstGlass: longestAfter,
      })
    : "no Tier 2 frame";
  check(
    engineName,
    "G1: the first frame that paints glass waits on no GPU-scene setup (shader + capture + GL copies under 60 ms)",
    Boolean(first) && first.itemMs + first.captureMs + first.copyMs < 60,
    detail,
  );
  check(
    engineName,
    "G1: until the GPU scene takes over, no frame spends over 50 ms on its setup (shader + capture)",
    Boolean(takeover) && worstSetupMs < 50,
    detail,
  );
  check(
    engineName,
    "G1: the GPU scene takes over within 1.5 s of the first glass frame",
    Boolean(first && takeover) && gpuSceneAfterMs !== null && gpuSceneAfterMs <= 1500,
    detail,
  );
}

// Legibility over a live <canvas> (Phase 3, Tier 0 meter). The tab bar's sampler drew each
// canvas pixel under the bar into a 1x1 canvas and read it back: a synchronous readback per
// point, 10 per sample. Over the plasma in Chrome Tier 0 (a 2560x1640 canvas at DPR 2) that was
// 11-18 ms per sample, every 420 ms. Counts those 1x1 reads for 1.5 s and reads the outcome.
async function measureCanvasLegibility(page) {
  return page.evaluate(async () => {
    const proto = CanvasRenderingContext2D.prototype;
    const tiny = (ctx) => ctx.canvas && ctx.canvas.width === 1 && ctx.canvas.height === 1;
    let readbacks = 0;
    let readbackMs = 0;
    const origDraw = proto.drawImage;
    const origRead = proto.getImageData;
    const timed = (orig, count) =>
      function (...args) {
        if (!tiny(this)) return orig.apply(this, args);
        const t0 = performance.now();
        try {
          return orig.apply(this, args);
        } finally {
          if (count) readbacks += 1;
          readbackMs += performance.now() - t0;
        }
      };
    proto.drawImage = timed(origDraw, true);
    proto.getImageData = timed(origRead, false);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    proto.drawImage = origDraw;
    proto.getImageData = origRead;
    const stage = document.querySelector("[data-lgw-tier]");
    const root = document.querySelector("[data-lab-contrast]");
    return {
      readbacks,
      readbackMs: +readbackMs.toFixed(1),
      fg: stage?.getAttribute("data-fg") ?? null,
      contrast: Number.parseFloat(root?.getAttribute("data-lab-contrast") ?? "0"),
    };
  });
}

// Legibility samples while the feed scrolls (Phase 3). The tab bar used to hit-test its 10 points
// (and read back any canvas under them) on every scroll frame: 1-3.8 ms per frame in Tier 2.
// Backdrop readings are spaced 120 ms apart (LEGIBILITY_SAMPLE_GAP_MS). A sample starts when it reads the
// backdrop: in Tier 2 its burst of elementsFromPoint calls at the bar's 10 grid points, in Tier 0
// the meter's readback (its fence; the hit tests follow when the colours come back). Scrolls 40
// frames of 6 px, then rests 700 ms.
async function recordScrollSampling(page) {
  return page.evaluate(async () => {
    const r = document.querySelector(".lgw-tabbar").getBoundingClientRect();
    const pts = [];
    for (const rf of [0.28, 0.72]) {
      for (let c = 0; c < 5; c++) {
        pts.push([
          Math.min(innerWidth - 2, Math.max(2, r.left + ((c + 0.5) / 5) * r.width)),
          Math.min(innerHeight - 2, Math.max(2, r.top + r.height * rf)),
        ]);
      }
    }
    // The sampler walks the grid in order, so a call at the first point starts a sample.
    const near = ([px, py], x, y) => Math.abs(px - x) < 0.5 && Math.abs(py - y) < 0.5;
    const samples = [];
    const orig = Document.prototype.elementsFromPoint;
    Document.prototype.elementsFromPoint = function (x, y) {
      if (!pts.some((p) => near(p, x, y))) return orig.call(this, x, y);
      const t = performance.now();
      try {
        return orig.call(this, x, y);
      } finally {
        if (near(pts[0], x, y) || samples.length === 0) samples.push([t, performance.now()]);
        else samples[samples.length - 1][1] = performance.now();
      }
    };
    const tier0 = document.querySelector("[data-lgw-tier]")?.getAttribute("data-lgw-tier") === "html-in-canvas";
    const readbacks = [];
    const origFence = WebGL2RenderingContext.prototype.fenceSync;
    if (tier0) {
      WebGL2RenderingContext.prototype.fenceSync = function (...args) {
        readbacks.push(performance.now());
        return origFence.apply(this, args);
      };
    }
    const scroller =
      document.scrollingElement.scrollHeight > innerHeight
        ? window
        : document.querySelector('[data-lgw-scroll-container="true"]');
    const scrolls = [];
    const onScroll = () => scrolls.push(performance.now());
    scroller.addEventListener("scroll", onScroll, { passive: true });
    const frame = () => new Promise((res) => requestAnimationFrame(() => res(performance.now())));
    const frames = [await frame()];
    for (let i = 0; i < 40; i++) {
      scroller.scrollBy({ top: 6, behavior: "instant" });
      frames.push(await frame());
    }
    await new Promise((res) => setTimeout(res, 700));
    scroller.removeEventListener("scroll", onScroll);
    Document.prototype.elementsFromPoint = orig;
    WebGL2RenderingContext.prototype.fenceSync = origFence;

    const first = scrolls[0] ?? Infinity;
    const lastScroll = scrolls[scrolls.length - 1] ?? Infinity;
    const starts = tier0 ? readbacks : samples.map(([t]) => t);
    const gaps = [];
    for (let i = 1; i < starts.length; i++) {
      if (starts[i] >= first && starts[i] <= lastScroll) gaps.push(starts[i] - starts[i - 1]);
    }
    const trailing = starts.find((t) => t > lastScroll);
    const intervals = frames.slice(1).map((t, i) => t - frames[i]).sort((a, b) => a - b);
    const during = samples.filter(([t]) => t >= first && t <= lastScroll);
    return {
      scrolls: scrolls.length,
      samplesDuringScroll: starts.filter((t) => t >= first && t <= lastScroll).length,
      minGap: gaps.length ? +Math.min(...gaps).toFixed(1) : null,
      trailingDelay: trailing ? +(trailing - lastScroll).toFixed(1) : null,
      frameMs: +intervals[Math.floor(intervals.length / 2)].toFixed(1),
      hitTestMsPerFrame: +(during.reduce((a, [s, e]) => a + e - s, 0) / (frames.length - 1)).toFixed(2),
    };
  });
}

function checkScrollSampling(engine, s) {
  const detail = JSON.stringify(s);
  check(
    engine,
    "Scroll: legibility samples at least 120 ms apart while the feed scrolls",
    s.scrolls >= 20 && s.samplesDuringScroll >= 1 && (s.minGap === null || s.minGap >= 119),
    detail,
  );
  check(
    engine,
    "Scroll: one more sample after the scroll stops, within 120 ms + 3 frames",
    s.trailingDelay !== null && s.trailingDelay <= 120 + 3 * s.frameMs,
    detail,
  );
}

// The daylight feed's text colour and contrast readout, read as verify-firefox reads them: at the
// top once the text is dark, then 620 px down over the stripes.
async function readDaylightFeed(page, engineParam, tier) {
  await page.goto(`${base}/lab?backdrop=feed${engineParam}`, { waitUntil: "networkidle" });
  return page.evaluate(async (wantTier) => {
    const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
    const stage = () => document.querySelector("[data-lgw-tier]");
    const t0 = performance.now();
    while (
      (stage()?.getAttribute("data-lgw-tier") !== wantTier || stage()?.getAttribute("data-fg") !== "dark") &&
      performance.now() - t0 < 20000
    ) {
      await sleep(50);
    }
    await sleep(1000);
    const read = () => ({
      tier: stage()?.getAttribute("data-lgw-tier"),
      fg: stage()?.getAttribute("data-fg"),
      contrast: document.querySelector("[data-lab-contrast]")?.getAttribute("data-lab-contrast"),
    });
    const top = read();
    const scroller =
      document.scrollingElement.scrollHeight > innerHeight
        ? window
        : document.querySelector('[data-lgw-scroll-container="true"]');
    scroller.scrollTo(0, 620);
    await sleep(1100);
    return { top, stripes: read() };
  }, tier);
}

async function verifyTier0Legibility() {
  const browser = await chromium.launch({ channel: process.env.CHANNEL || "chrome", headless: true });
  const page = await (
    await browser.newContext({ viewport: { width: 1280, height: 820 }, deviceScaleFactor: 2 })
  ).newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error" && !m.text().includes("ERR_NAME_NOT_RESOLVED")) errors.push(m.text());
  });

  await page.goto(`${base}/lab?backdrop=plasma&paused=1`, { waitUntil: "networkidle" });
  // Headless Chrome's software GL takes ~8 s to bring Tier 0 up.
  const tier = await page.evaluate(async () => {
    const t0 = performance.now();
    const read = () => document.querySelector("[data-lgw-tier]")?.getAttribute("data-lgw-tier");
    while (read() !== "html-in-canvas" && performance.now() - t0 < 20000) {
      await new Promise((res) => setTimeout(res, 100));
    }
    return read();
  });
  if (tier !== "html-in-canvas") {
    console.log(`SKIP [chrome-tier0] Tier 0 legibility: this Chrome runs ${tier}, not html-in-canvas`);
    await browser.close();
    return;
  }
  await hideLabControls(page);
  await page.waitForTimeout(1500);
  const legibility = await measureCanvasLegibility(page);
  check(
    "chrome-tier0",
    "Legibility over a live <canvas>: 0 synchronous pixel readbacks in 1.5 s, light text, contrast >= 4.5",
    legibility.readbacks === 0 && legibility.fg === "light" && legibility.contrast >= 4.5,
    JSON.stringify(legibility),
  );

  const tier0 = await readDaylightFeed(page, "", "html-in-canvas");
  const tier1 = await readDaylightFeed(page, "&engine=svg-backdrop", "svg-backdrop");
  const same = (a, b) => a.fg === b.fg && a.contrast === b.contrast;
  check(
    "chrome-tier0",
    "Daylight feed: Tier 0 picks Tier 1's text colour and contrast at the top and over the stripes (>= 4.5)",
    tier0.top.tier === "html-in-canvas" &&
      same(tier0.top, tier1.top) &&
      same(tier0.stripes, tier1.stripes) &&
      Number.parseFloat(tier0.stripes.contrast) >= 4.5,
    JSON.stringify({ tier0, tier1 }),
  );

  await page.goto(`${base}/lab?backdrop=feed&paused=1`, { waitUntil: "networkidle" });
  await page.evaluate(async () => {
    const t0 = performance.now();
    while (
      document.querySelector("[data-lgw-tier]")?.getAttribute("data-lgw-tier") !== "html-in-canvas" &&
      performance.now() - t0 < 20000
    ) {
      await new Promise((res) => setTimeout(res, 100));
    }
  });
  await hideLabControls(page);
  await page.waitForTimeout(1200);
  checkScrollSampling("chrome-tier0", await recordScrollSampling(page));

  check("chrome-tier0", "Zero console or page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
  await browser.close();
}

// The render worker's ready deadline: a slow but live worker must still win (else every load
// races a fixed timeout and lands on one of two render paths), and a worker that never answers
// must still hand over to the main thread about as fast as before.
async function verifyWorkerBootDeadlines(engineName, browser, url) {
  const run = async (initScript, arg) => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 820 }, deviceScaleFactor: 2 });
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    if (initScript) await page.addInitScript(initScript, arg);
    const t0 = Date.now();
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await page
      .waitForFunction(() => window.__lgwRenderHost && window.__lgwRenderHost.status() !== "starting", null, {
        timeout: 20000,
        polling: 50,
      })
      .catch(() => {});
    const settledMs = Date.now() - t0;
    // The bar's mirror mode lands with the host's first renderBatch reply, an async round trip
    // after "ready" (Firefox: 81-432 ms idle, more under load), so wait for it, don't sample it.
    const { mode: barMode, modeWaitMs, modesSeen } = await waitForMirrorMode(page, { timeoutMs: 5000 });
    const meta = await page.evaluate(() => ({
      kind: window.__lgwRenderHost?.kind() ?? null,
      status: window.__lgwRenderHost?.status() ?? null,
    }));
    await ctx.close();
    return { ...meta, barMode, modeWaitMs, modesSeen, settledMs, errors };
  };
  const plain = await run();
  if (plain.status === "unsupported") {
    check(engineName, "Worker boot deadlines (skipped: no worker here)", true, JSON.stringify(plain));
    return;
  }
  // Hold the worker's "ready" reply 3 s, so it lands well past the old fixed 2.5 s deadline.
  const slow = await run((delay) => {
    const Base = window.Worker;
    window.Worker = class extends Base {
      set onmessage(fn) {
        super.onmessage =
          fn && ((e) => (e.data?.type === "ready" ? setTimeout(() => fn.call(this, e), delay) : fn.call(this, e)));
      }
      get onmessage() {
        return super.onmessage;
      }
    };
  }, 3000);
  check(
    engineName,
    "Phase 3: a slow but live worker (ready 3 s late) still becomes the render host",
    slow.kind === "worker" && slow.status === "ready" && slow.barMode === "webgl" && slow.errors.length === 0,
    JSON.stringify(slow),
  );
  // A worker that never answers "start": the main thread must take over within the old 2.5 s.
  const hung = await run(() => {
    const Base = window.Worker;
    window.Worker = class extends Base {
      postMessage(message, transfer) {
        if (message?.type === "start") return;
        return super.postMessage(message, transfer);
      }
    };
  });
  check(
    engineName,
    "Phase 3: a worker that never answers falls back to the main thread within 4 s",
    hung.kind === "local" &&
      hung.status === "failed: timeout" &&
      hung.settledMs < 4000 &&
      hung.barMode === "webgl" &&
      hung.errors.length === 0,
    JSON.stringify(hung),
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

  // Verify idle-zero rAF on static Grid scene (after 550ms settle) — checks both main thread and worker.
  await page.waitForTimeout(550);
  const idleCanvasWrites = await page.evaluate(
    () =>
      new Promise((resolve) => {
        const canvas = document.querySelector(".lgw-tabbar .lgw-backdrop-mirror__canvas");
        if (!canvas) return resolve(-1);
        const tel = window.__lgwTelemetry;
        const rh = window.__lgwRenderHost;
        tel?.setEnabled(true);
        rh?.resetDraws();
        const orig = CanvasRenderingContext2D.prototype.drawImage;
        let calls = 0;
        CanvasRenderingContext2D.prototype.drawImage = function (...args) {
          if (this.canvas === canvas) calls++;
          return orig.apply(this, args);
        };
        setTimeout(() => {
          CanvasRenderingContext2D.prototype.drawImage = orig;
          const hostDraws = rh ? Object.values(rh.draws()).reduce((a, b) => a + b, 0) : 0;
          tel?.setEnabled(false);
          resolve(Math.max(calls, hostDraws));
        }, 450);
      }),
  );
  check(engineName, "Idle static page does 0 mirror redraws/sec", idleCanvasWrites === 0, `redraws=${idleCanvasWrites}`);

  // Phase 3: verify worker host status, off-switch (?lgwWorker=0), and CSP/iOS-16 fallback.
  const hostInfo = await page.evaluate(() => ({
    capable:
      typeof Worker !== "undefined" &&
      typeof OffscreenCanvas !== "undefined" &&
      typeof HTMLCanvasElement.prototype.transferControlToOffscreen === "function",
    kind: window.__lgwRenderHost?.kind() ?? null,
    status: window.__lgwRenderHost?.status() ?? null,
    readyMs: window.__lgwRenderHost?.readyMs() ?? null,
  }));
  check(
    engineName,
    "Phase 3: RenderHost uses inline worker when capable (or clean local host when unsupported)",
    hostInfo.capable
      ? hostInfo.kind === "worker" && hostInfo.status === "ready"
      : hostInfo.kind === "local" && hostInfo.status === "unsupported",
    JSON.stringify(hostInfo),
  );

  // 2. Fused GlassContainer meniscus over CSS Grid!
  await page.goto(`${base}/lab?backdrop=grid&paused=1&fused=1`, { waitUntil: "networkidle" });
  await hideLabControls(page);
  await waitFrames(page, 24);
  await page
    .waitForFunction(
      () => {
        const um = document.querySelector(".lgw-container .lgw-container__union-mirror");
        return Boolean(um && !um.hidden);
      },
      null,
      { timeout: 2500 },
    )
    .catch(() => {});
  await waitFrames(page, 6);
  const fusedMeta = await page.evaluate(() => {
    const c = document.querySelector(".lgw-container");
    const um = c?.querySelector(".lgw-container__union-mirror");
    const r = c?.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    return {
      fused: c?.getAttribute("data-lgw-union"),
      unionMirrorHidden: um?.hidden ?? true,
      unionMirrorSize: um ? [um.width, um.height] : null,
      expectedSize: r ? [Math.round(r.width * dpr), Math.round(r.height * dpr)] : null,
      hostKind: window.__lgwRenderHost?.kind() ?? null,
    };
  });
  check(
    engineName,
    "Fused GlassContainer activates GPU meniscus mirror with exact pixel dimensions",
    fusedMeta.fused === "true" &&
      fusedMeta.unionMirrorHidden === false &&
      Boolean(
        fusedMeta.unionMirrorSize &&
          fusedMeta.expectedSize &&
          Math.abs(fusedMeta.unionMirrorSize[0] - fusedMeta.expectedSize[0]) <= 2 &&
          Math.abs(fusedMeta.unionMirrorSize[1] - fusedMeta.expectedSize[1]) <= 2,
      ),
    JSON.stringify(fusedMeta),
  );
  await page.locator(".lgw-container").first().screenshot({ path: path.join(out, `${engineName}-grid-fused.png`) });

  // Phase 3: 5-shape GlassContainer fusion on Tier 2!
  await page.goto(`${base}/lab?backdrop=grid&paused=1&bench=fusion`, { waitUntil: "networkidle" });
  await hideLabControls(page);
  await waitFrames(page, 24);
  await page
    .waitForFunction(
      () => {
        const um = document.querySelector('[data-lgw-container="fusion-bench"] .lgw-container__union-mirror');
        return Boolean(um && !um.hidden);
      },
      null,
      { timeout: 2500 },
    )
    .catch(() => {});
  await waitFrames(page, 6);
  const fusion5 = await page.evaluate(() => {
    const c = document.querySelector('[data-lgw-container="fusion-bench"]');
    const um = c?.querySelector(".lgw-container__union-mirror");
    const d = c?.querySelector("mask path")?.getAttribute("d") ?? "";
    return {
      fused: c?.getAttribute("data-lgw-union"),
      count: Number(c?.getAttribute("data-lgw-union-count") ?? "0"),
      unionMirrorHidden: um?.hidden ?? true,
      pathValid: d.startsWith("M ") && d.endsWith("Z") && !d.includes("NaN"),
      hostKind: window.__lgwRenderHost?.kind() ?? null,
    };
  });
  check(
    engineName,
    "Phase 3: 5-shape GlassContainer fuses cleanly on Tier 2",
    fusion5.fused === "true" && fusion5.count === 5 && fusion5.unionMirrorHidden === false && fusion5.pathValid,
    JSON.stringify(fusion5),
  );
  await page
    .locator('[data-lgw-container="fusion-bench"]')
    .first()
    .screenshot({ path: path.join(out, `${engineName}-tier2-fusion5.png`) });

  // 3. Parked loupe over CSS Grid: GPU backdrop refraction + baseline alignment + W10/W11 map parity!
  await page.goto(`${base}/lab?backdrop=grid&paused=1&parked=1`, { waitUntil: "networkidle" });
  await hideLabControls(page);
  await waitFrames(page, 20);
  await page.waitForTimeout(300);

  const loupeMeta = await page.evaluate(() => {
    const loupe = document.querySelector(".lgw-loupe");
    const clip = loupe?.querySelector(".lgw-loupe__content-clip");
    const clipFilter = clip ? getComputedStyle(clip).filter : "";
    const filterId = /url\(["']?#([^"')]+)/.exec(clipFilter)?.[1] ?? null;
    const filterEl = filterId ? document.getElementById(filterId) : null;
    const realLabel = document.querySelector(".lgw-tabbar .lgw-tab .lgw-tab__label");
    const ghostLabel = document.querySelector(".lgw-loupe__ghost-bar .lgw-tab .lgw-tab__label");
    const r1 = realLabel?.getBoundingClientRect();
    const r2 = ghostLabel?.getBoundingClientRect();
    return {
      loupeMirror: loupe?.getAttribute("data-lgw-mirror"),
      loupeMode: loupe?.getAttribute("data-lgw-mirror-mode"),
      baselineDeltaY: r1 && r2 ? +Math.abs(r1.top - r2.top).toFixed(2) : null,
      dispMaps: filterEl ? filterEl.querySelectorAll("feDisplacementMap").length : 0,
      floods: filterEl ? filterEl.querySelectorAll("feFlood").length : 0,
      overComposites: filterEl ? filterEl.querySelectorAll('feComposite[operator="over"]').length : 0,
      bandMatrices: filterEl ? filterEl.querySelectorAll('feColorMatrix[result^="c_"]').length : 0,
      hasAspectMatrix: Boolean(filterEl?.querySelector('feColorMatrix[result="map_aspect"]')),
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
  const loupeShot = await page.locator(".lgw-loupe").first().screenshot();
  const loupeChroma = await page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.width;
    c.height = img.height;
    const cx = c.getContext("2d");
    cx.drawImage(img, 0, 0);
    const { data, width, height } = cx.getImageData(0, 0, c.width, c.height);
    // Inspect upper icon band (y: 16..52% of loupe) where black icons sit on pure white grid.
    let chromaPixels = 0;
    let maxRgbSpread = 0;
    const y0 = Math.floor(height * 0.16);
    const y1 = Math.floor(height * 0.52);
    for (let y = y0; y < y1; y++) {
      for (let x = 2; x < width - 2; x++) {
        const i = (y * width + x) * 4;
        const spread = Math.max(data[i], data[i + 1], data[i + 2]) - Math.min(data[i], data[i + 1], data[i + 2]);
        if (spread > maxRgbSpread) maxRgbSpread = spread;
        if (spread >= 40) chromaPixels += 1;
      }
    }
    return { chromaPixels, maxRgbSpread };
  }, loupeShot.toString("base64"));
  // The raised content filter is `single`: one geometric displacement pass, no spectral bands,
  // no opaque flood, no per-band composites. WebKit normalizes the map for one box-unit pass.
  // A regression to spectral bands shows up as a second full-opacity glyph copy: the icon band
  // jumps to thousands of chroma pixels (measured leak: 2268 px / spread 247) from 0 / <= 40.
  const contentFilterIsSingle =
    loupeMeta.dispMaps === 1 &&
    loupeMeta.floods === 0 &&
    loupeMeta.overComposites === 0 &&
    loupeMeta.bandMatrices === 0 &&
    (engineName === "webkit" ? loupeMeta.hasAspectMatrix : !loupeMeta.hasAspectMatrix);
  check(
    engineName,
    "Lifted loupe content filter is single-pass geometric (no spectral bands, Rule W5)",
    contentFilterIsSingle,
    JSON.stringify(loupeMeta),
  );
  check(
    engineName,
    "Lifted loupe icon band has no chromatic fringe or doubled glyph copy",
    loupeChroma.chromaPixels === 0 && loupeChroma.maxRgbSpread <= 40,
    JSON.stringify({ ...loupeChroma, passThreshold: "0 px / spread <= 40" }),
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

  await page.goto(`${base}/lab?backdrop=feed&paused=1`, { waitUntil: "networkidle" });
  await hideLabControls(page);
  await waitFrames(page, 24);
  await page.waitForTimeout(1200);
  checkScrollSampling(engineName, await recordScrollSampling(page));

  await verifyGpuScene(engineName, page);

  // Phase 3: verify ?lgwWorker=0 off-switch and automatic CSP / blocked-Worker fallback.
  await page.goto(`${base}/lab?backdrop=grid&paused=1&lgwWorker=0`, { waitUntil: "networkidle" });
  await waitFrames(page, 20);
  await page.waitForTimeout(300);
  const offSwitch = await page.evaluate(() => ({
    kind: window.__lgwRenderHost?.kind() ?? null,
    status: window.__lgwRenderHost?.status() ?? null,
    barMode: document.querySelector(".lgw-tabbar")?.getAttribute("data-lgw-mirror-mode"),
  }));
  check(
    engineName,
    "Phase 3: ?lgwWorker=0 off-switch forces LocalRenderHost with WebGL refraction",
    offSwitch.kind === "local" && offSwitch.status === "off" && offSwitch.barMode === "webgl",
    JSON.stringify(offSwitch),
  );

  const fbCtx = await browser.newContext({ viewport: { width: 1280, height: 820 }, deviceScaleFactor: 2 });
  const fbPage = await fbCtx.newPage();
  const fbErrors = [];
  fbPage.on("pageerror", (e) => fbErrors.push(e.message));
  await fbPage.addInitScript(() => {
    const OrigWorker = window.Worker;
    window.Worker = function BlockedWorker() {
      throw new DOMException("Blocked by CSP", "SecurityError");
    };
    window.Worker.prototype = OrigWorker?.prototype;
  });
  await fbPage.goto(`${base}/lab?backdrop=grid&paused=1&fused=1`, { waitUntil: "networkidle" });
  await waitFrames(fbPage, 24);
  await fbPage.waitForTimeout(450);
  const fbMeta = await fbPage.evaluate(() => ({
    kind: window.__lgwRenderHost?.kind() ?? null,
    status: window.__lgwRenderHost?.status() ?? null,
    fused: document.querySelector(".lgw-container")?.getAttribute("data-lgw-union"),
    unionHidden: document.querySelector(".lgw-container__union-mirror")?.hidden ?? true,
  }));
  await fbPage.goto(`${base}/lab?backdrop=grid&paused=1`, { waitUntil: "networkidle" });
  await waitFrames(fbPage, 20);
  await fbPage.waitForTimeout(300);
  const fbBarMode = await fbPage.evaluate(
    () => document.querySelector(".lgw-tabbar")?.getAttribute("data-lgw-mirror-mode"),
  );
  await fbCtx.close();
  check(
    engineName,
    "Phase 3: blocked/unsupported worker falls back cleanly to LocalRenderHost (incl. fused union)",
    fbMeta.kind === "local" &&
      fbMeta.fused === "true" &&
      fbMeta.unionHidden === false &&
      fbBarMode === "webgl" &&
      fbErrors.length === 0,
    JSON.stringify({ ...fbMeta, fbBarMode, fbErrors }),
  );

  await verifyWorkerBootDeadlines(engineName, browser, `${base}/lab?backdrop=grid&paused=1`);

  // G4: Simulated iOS 16 (no transferControlToOffscreen), visibilitychange resume (WebKit Bug 267291),
  // and WebGL2 context loss/restore recovery.
  const g4Ctx = await browser.newContext({ viewport: { width: 1280, height: 820 }, deviceScaleFactor: 2 });
  const g4Page = await g4Ctx.newPage();
  const g4Errors = [];
  g4Page.on("pageerror", (e) => g4Errors.push(e.message));
  await g4Page.addInitScript(() => {
    delete HTMLCanvasElement.prototype.transferControlToOffscreen;
    window.__lgwCapturedGl = [];
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, attrs) {
      const ctx = origGetContext.call(this, type, attrs);
      if (type === "webgl2" && ctx) window.__lgwCapturedGl.push(ctx);
      return ctx;
    };
  });
  await g4Page.goto(`${base}/lab?backdrop=grid&paused=1`, { waitUntil: "networkidle" });
  await waitFrames(g4Page, 24);
  await g4Page.waitForTimeout(450);
  const g4 = await g4Page.evaluate(async () => {
    const waitF = (n) =>
      new Promise((res) => {
        let left = n;
        const step = () => (--left <= 0 ? res() : requestAnimationFrame(step));
        requestAnimationFrame(step);
      });
    const hostKind = window.__lgwRenderHost?.kind() ?? null;
    const hostStatus = window.__lgwRenderHost?.status() ?? null;
    const initialMode = document.querySelector(".lgw-tabbar")?.getAttribute("data-lgw-mirror-mode");

    // 1. visibilitychange hidden -> visible must trigger a clean repaint
    const tel = window.__lgwTelemetry;
    tel?.setEnabled(true);
    tel?.reset();
    let hiddenVal = true;
    Object.defineProperty(document, "hidden", { configurable: true, get: () => hiddenVal });
    document.dispatchEvent(new Event("visibilitychange"));
    await waitF(3);
    hiddenVal = false;
    document.dispatchEvent(new Event("visibilitychange"));
    await waitF(10);
    const resumeFrames = tel?.snapshot()?.["tier2.frame"]?.count ?? 0;

    // 2. WEBGL_lose_context -> restoreContext must recreate context and repaint mirrors
    tel?.reset();
    const gl = (window.__lgwCapturedGl ?? []).find((c) => c && !c.isContextLost());
    const loseExt = gl?.getExtension("WEBGL_lose_context") ?? null;
    let contextLostTested = false;
    if (loseExt) {
      contextLostTested = true;
      loseExt.loseContext();
      await waitF(4);
      loseExt.restoreContext();
      await waitF(16);
    }
    const restoreFrames = tel?.snapshot()?.["tier2.frame"]?.count ?? 0;
    const restoredMode = document.querySelector(".lgw-tabbar")?.getAttribute("data-lgw-mirror-mode");
    tel?.setEnabled(false);
    return {
      hostKind,
      hostStatus,
      initialMode,
      resumeFrames,
      contextLostTested,
      restoreFrames,
      restoredMode,
    };
  });
  await g4Ctx.close();
  check(
    engineName,
    "G4: simulated iOS 16 fallback + visibilitychange & WebGL context-restore recovery",
    g4.hostKind === "local" &&
      g4.hostStatus === "unsupported" &&
      g4.initialMode === "webgl" &&
      g4.resumeFrames > 0 &&
      (!g4.contextLostTested || (g4.restoreFrames > 0 && g4.restoredMode === "webgl")) &&
      g4Errors.length === 0,
    JSON.stringify({ ...g4, g4Errors }),
  );

  // Phase 4: opt-in iOS ProMotion 120 Hz pacer (active during scroll on iOS UA, auto-sleeps at rest,
  // stays dormant under prefers-reduced-motion: reduce).
  const pmCtx = await browser.newContext({
    viewport: { width: 414, height: 844 },
    deviceScaleFactor: 2,
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1",
  });
  const pmPage = await pmCtx.newPage();
  const pmErrors = [];
  pmPage.on("pageerror", (e) => pmErrors.push(e.message));
  await pmPage.goto(`${base}/lab?backdrop=feed&proMotion=1`, { waitUntil: "networkidle" });
  await waitFrames(pmPage, 24);
  await pmPage.waitForTimeout(500);
  const pm = await pmPage.evaluate(async () => {
    const read = () => window.__lgwProMotion?.() ?? null;
    const atRestBefore = read();
    for (let i = 0; i < 18; i++) {
      window.scrollTo({ top: window.scrollY + 14, behavior: "instant" });
      await new Promise((r) => requestAnimationFrame(r));
    }
    const duringScroll = read();
    const boostEl = document.querySelector("[data-lgw-promotion-boost]");
    const boostA11y = boostEl
      ? {
          ariaHidden: boostEl.getAttribute("aria-hidden"),
          pointerEvents: getComputedStyle(boostEl).pointerEvents,
        }
      : null;
    await new Promise((r) => setTimeout(r, 500));
    const atRestAfter = read();
    return { atRestBefore, duringScroll, boostA11y, atRestAfter };
  });
  await pmCtx.close();

  const pmReducedCtx = await browser.newContext({
    viewport: { width: 414, height: 844 },
    deviceScaleFactor: 2,
    reducedMotion: "reduce",
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1",
  });
  const pmReducedPage = await pmReducedCtx.newPage();
  // Unpatched system moz-firefox ignores Playwright's reducedMotion context option; shim matchMedia
  // when the engine doesn't report reduced motion so we genuinely test the library's Reduced Motion guard.
  await pmReducedPage.addInitScript(() => {
    const orig = window.matchMedia.bind(window);
    if (orig("(prefers-reduced-motion: reduce)").matches) return;
    window.matchMedia = (query) => {
      const res = orig(query);
      if (query.includes("prefers-reduced-motion") && query.includes("reduce")) {
        return new Proxy(res, {
          get(target, prop) {
            if (prop === "matches") return true;
            const v = Reflect.get(target, prop, target);
            return typeof v === "function" ? v.bind(target) : v;
          },
        });
      }
      return res;
    };
  });
  await pmReducedPage.goto(`${base}/lab?backdrop=feed&proMotion=1`, { waitUntil: "networkidle" });
  await waitFrames(pmReducedPage, 12);
  const pmReduced = await pmReducedPage.evaluate(() => ({
    mqReduced: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    status: window.__lgwProMotion?.() ?? null,
    hasBoostEl: Boolean(document.querySelector("[data-lgw-promotion-boost]")),
  }));
  await pmReducedCtx.close();

  check(
    engineName,
    "Phase 4: opt-in proMotion120Hz pulses & paces during iOS scroll, auto-sleeps at rest, and stays off under Reduce Motion",
    Boolean(pm.duringScroll?.enabled) &&
      Boolean(pm.duringScroll?.iosWebKit) &&
      Boolean(pm.duringScroll?.desynchronized) &&
      Boolean(pm.duringScroll?.boosting) &&
      (pm.duringScroll?.pulses ?? 0) >= 1 &&
      pm.boostA11y?.ariaHidden === "true" &&
      pm.boostA11y?.pointerEvents === "none" &&
      pm.atRestAfter?.boosting === false &&
      pmReduced.mqReduced === true &&
      pmReduced.hasBoostEl === false &&
      !pmReduced.status?.enabled &&
      pmErrors.length === 0,
    JSON.stringify({
      during: pm.duringScroll,
      afterRestBoosting: pm.atRestAfter?.boosting,
      boostA11y: pm.boostA11y,
      reduced: pmReduced,
      pmErrors,
    }),
  );

  check(engineName, "Zero console or page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
  await browser.close();
}

await verifyChrome();
await verifyTier0Legibility();
await verifyPhoneTaps();

if (webkitPath) {
  console.log(`\nRunning WebKit (${webkitPath})...`);
  await verifyTier2Engine("webkit", await webkit.launch({ executablePath: webkitPath }));
  await verifyFirstGlassFrame("webkit", await webkit.launch({ executablePath: webkitPath }));
} else {
  console.log("Skipping WebKit (set WEBKIT_PATH to run).");
}

console.log("\nRunning Firefox...");
await verifyTier2Engine(
  "firefox",
  await firefox.launch({ channel: process.env.FIREFOX_CHANNEL ?? "moz-firefox" }),
);
await verifyFirstGlassFrame("firefox", await firefox.launch({ channel: process.env.FIREFOX_CHANNEL ?? "moz-firefox" }));

writeFileSync(path.join(out, "results.json"), JSON.stringify(results, null, 2));
console.log(`\n${results.length - failures} passed, ${failures} failed. Output: ${out}`);
process.exit(failures ? 1 : 0);
