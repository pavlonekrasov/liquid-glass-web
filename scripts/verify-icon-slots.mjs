// Icon slot checks in real browsers: Chrome (sRGB), WebKit and Firefox.
//
//  G-I1 Sanitizer: 32 known SVG XSS and fetch payloads, sanitised with sanitizeSvgMarkup and put in
//       the page with innerHTML (what React's dangerouslySetInnerHTML does), run no script and make
//       0 network requests in each engine's own parser. Raw payloads in the same page do trigger
//       both detectors, so the check can fail.
//  G-I2 Ghost parity: /lab?icons=gradient gives every tab the same gradient + clip-path icon (same
//       ids). Ids are unique in the document, every url(#…) resolves inside its own icon, and the
//       gradient paints in the bar and, on the Tier 2 content path, in the loupe ghost.
//  Swap: tapping a tab swaps icon / activeIcon; the loupe ghost matches the bar on the next frame,
//       then the engine is idle (0 redraws over 450 ms).
//  W12: a 20 px kind: "mask" icon at 3x is as sharp as the same glyph drawn inline (WebKit rasterises
//       an SVG <mask> inside CSS mask-image at 1x; a mask image must not go the same way).
//  Slider icons: a clickable max icon is a named 44 px button that sets the slider to its max.
//
// Usage:
//   BASE_URL=http://127.0.0.1:3010 pnpm verify:icons
//   BASE_URL=http://127.0.0.1:3010 node scripts/verify-icon-slots.mjs

import { mkdirSync, writeFileSync } from "node:fs";
import { existsSync } from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { chromium, firefox, webkit } from "playwright";
import { renderGlassIconToString, sanitizeSvgMarkup } from "../packages/liquid-glass-web/src/core/icon.ts";
import { svgXssPayloads } from "../packages/liquid-glass-web/tests/fixtures/svg-xss.mjs";

const base = (process.env.BASE_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");
const out = path.resolve(process.env.VERIFY_OUTPUT ?? "dist/verify-icon-slots");
// Playwright's 30 s default fits a desktop GPU. A CI runner has none, so Chrome draws Tier 0 in
// software: its first /lab load took 45 to 49 s there and timed out in 3 of 6 runs. CI sets this.
const timeout = Number(process.env.VERIFY_TIMEOUT_MS ?? 30_000);
mkdirSync(out, { recursive: true });

/**
 * Open the lab and wait for its own readiness signals, not "networkidle": the lab keeps a blob
 * script and a Google Fonts file in flight for ~10 s locally and never went idle within 30 s on CI.
 *
 * Waits use the context's default timeout (VERIFY_TIMEOUT_MS, 120 s on CI, where a lab load took
 * 30 to 49 s against ~3 s locally). Each load's time is logged so a real slowdown still shows up.
 */
async function openLab(page, query) {
  const t0 = Date.now();
  await page.goto(`${base}/lab?${query}`, { waitUntil: "load" });
  await page.waitForSelector(".lgw-tabbar .lgw-tab__icon svg.lgw-icon");
  await page.evaluate(() => Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 5000))]));
  console.log(`  lab ready in ${Date.now() - t0} ms (${query})`);
}

const webkitPath = [
  process.env.WEBKIT_PATH,
  "C:/Users/Asus/AppData/Local/Packages/Claude_pzs8sxrjxfjjc/LocalCache/Local/ms-playwright/webkit-2370/Playwright.exe",
].find((p) => p && existsSync(p));

const results = [];
let failures = 0;
function check(engine, name, ok, detail = "") {
  results.push({ engine, name, ok, detail });
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"} [${engine}] ${name}${detail ? ` — ${detail}` : ""}`);
}

// ---- PNG → RGBA (Playwright screenshots: 8-bit RGB or RGBA, not interlaced) ----------------------
function decodePng(buf) {
  let pos = 8;
  let width = 0;
  let height = 0;
  let colorType = 6;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString("ascii", pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      colorType = data[9];
    } else if (type === "IDAT") idat.push(data);
    pos += 12 + len;
  }
  const bpp = colorType === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const px = Buffer.alloc(width * height * 4);
  const prev = Buffer.alloc(stride);
  const cur = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    raw.copy(cur, 0, y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? cur[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      let v = cur[x];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      cur[x] = v & 255;
    }
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      px[o] = cur[x * bpp];
      px[o + 1] = cur[x * bpp + 1];
      px[o + 2] = cur[x * bpp + 2];
      px[o + 3] = bpp === 4 ? cur[x * bpp + 3] : 255;
    }
    cur.copy(prev);
  }
  return { width, height, px };
}

/** Pixels whose channels spread by more than 120: the fixture's gradients, never the grey glass. */
function saturatedPixels(png) {
  const { px } = decodePng(png);
  let n = 0;
  for (let i = 0; i < px.length; i += 4) {
    if (Math.max(px[i], px[i + 1], px[i + 2]) - Math.min(px[i], px[i + 1], px[i + 2]) > 120) n++;
  }
  return n;
}

function lumaDelta(aBuf, bBuf) {
  const a = decodePng(aBuf);
  const b = decodePng(bBuf);
  if (a.width !== b.width || a.height !== b.height) return { max: 255, mean: 255, size: `${a.width}x${a.height} vs ${b.width}x${b.height}` };
  let max = 0;
  let sum = 0;
  for (let i = 0; i < a.px.length; i += 4) {
    const la = 0.2126 * a.px[i] + 0.7152 * a.px[i + 1] + 0.0722 * a.px[i + 2];
    const lb = 0.2126 * b.px[i] + 0.7152 * b.px[i + 1] + 0.0722 * b.px[i + 2];
    const d = Math.abs(la - lb);
    max = Math.max(max, d);
    sum += d;
  }
  return { max: Math.round(max), mean: +(sum / (a.px.length / 4)).toFixed(2), size: `${a.width}x${a.height}` };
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

// ---- G-I1 ------------------------------------------------------------------------------------------
async function verifySanitizer(engine, browser) {
  const page = await browser.newPage();
  page.setDefaultTimeout(timeout);
  const requests = [];
  let dialogs = 0;
  page.on("dialog", (d) => {
    dialogs++;
    d.dismiss().catch(() => {});
  });
  await page.route("**/*", (route) => {
    requests.push(route.request().url());
    route.abort().catch(() => {});
  });
  await page.setContent("<!doctype html><html><body><div id=root></div><div id=raw></div></body></html>");
  await page.evaluate(() => {
    window.__pwned = 0;
  });

  const js = "window.__pwned++";
  const sanitized = svgXssPayloads(js).map((p) => sanitizeSvgMarkup(p));
  await page.evaluate((list) => {
    const root = document.getElementById("root");
    for (const html of list) {
      const holder = document.createElement("span");
      holder.innerHTML = html;
      root.appendChild(holder);
    }
  }, sanitized);
  await page.waitForTimeout(400);
  await waitFrames(page, 4);
  const clean = { pwned: await page.evaluate(() => window.__pwned), requests: requests.length, dialogs };
  check(
    engine,
    "G-I1: 32 sanitised XSS payloads run no script and fetch nothing",
    clean.pwned === 0 && clean.requests === 0 && clean.dialogs === 0,
    JSON.stringify(clean),
  );

  // Positive control: the raw payloads in the same page trip both detectors.
  await page.evaluate((html) => {
    document.getElementById("raw").innerHTML = html;
  }, `<img src="https://evil.example/x.png" onerror="${js}">${svgXssPayloads(js)[7]}`);
  await page.waitForTimeout(400);
  const raw = { pwned: await page.evaluate(() => window.__pwned), requests: requests.length };
  check(engine, "G-I1 control: raw payloads trip the detectors", raw.pwned > 0 && raw.requests > 0, JSON.stringify(raw));
  await page.close();
}

// ---- W12 -------------------------------------------------------------------------------------------
async function maskSharpness(browser) {
  const ctx = await browser.newContext({ viewport: { width: 200, height: 120 }, deviceScaleFactor: 3 });
  ctx.setDefaultTimeout(timeout);
  const page = await ctx.newPage();
  const d = ["M4 20 20 4", "M4 4h16v16H4z", "M12 6a6 6 0 1 0 0 12 6 6 0 0 0 0-12z"];
  const inline = renderGlassIconToString({ kind: "path", d, strokeWidth: 1.5 }, { size: 20 });
  const standalone = inline.replace("<svg ", '<svg xmlns="http://www.w3.org/2000/svg" ').replace(/stroke="currentColor"/, 'stroke="#000"');
  const src = `data:image/svg+xml;base64,${Buffer.from(standalone).toString("base64")}`;
  const mask = renderGlassIconToString({ kind: "mask", src }, { size: 20 });
  await page.setContent(
    `<!doctype html><body style="margin:0;background:#fff;color:#000"><div style="display:flex;gap:20px;padding:20px">` +
      `<span id=a style="display:inline-flex">${inline}</span><span id=b style="display:inline-flex">${mask}</span></div></body>`,
  );
  await page.evaluate(() => Promise.all([...document.images].map((i) => i.decode?.())).then(() => new Promise((r) => setTimeout(r, 300))));
  const a = await page.locator("#a").screenshot();
  const b = await page.locator("#b").screenshot();
  await ctx.close();
  return lumaDelta(a, b);
}

// ---- G-I2, swap, slider icons ------------------------------------------------------------------------
async function verifyLab(engine, browser) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 820 }, deviceScaleFactor: 2 });
  ctx.setDefaultTimeout(timeout);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });

  await openLab(page, "backdrop=grid&paused=1&parked=1&icons=gradient");
  await page.evaluate(() =>
    Array.from(document.querySelectorAll(".lab-bar button"))
      .find((b) => b.textContent?.includes("Hide controls"))
      ?.click(),
  );
  await page.waitForTimeout(700);
  await waitFrames(page, 6);

  const tier = await page.evaluate(() => document.querySelector(".lgw-stage")?.getAttribute("data-lgw-tier"));
  const refs = await page.evaluate(() => {
    const icons = [...document.querySelectorAll("svg.lgw-icon")];
    const ids = icons.flatMap((svg) => [...svg.querySelectorAll("[id]")].map((el) => el.id));
    const dupes = ids.filter((id, i) => ids.indexOf(id) !== i);
    const broken = [];
    for (const svg of icons) {
      for (const el of [svg, ...svg.querySelectorAll("*")]) {
        for (const attr of el.attributes) {
          const refs = /href$/.test(attr.name)
            ? [...attr.value.matchAll(/^#(.+)$/g)]
            : [...attr.value.matchAll(/url\(\s*['"]?#([^'")\s]+)/g)];
          for (const m of refs) {
            const id = m[1];
            const target = document.getElementById(id);
            if (!target || target.closest("svg.lgw-icon") !== svg) broken.push(`${attr.name}=${attr.value}`);
          }
        }
      }
    }
    return {
      bar: document.querySelectorAll(".lgw-tabbar .lgw-tab__icon svg.lgw-icon").length,
      ghost: document.querySelectorAll(".lgw-loupe .lgw-tab__icon svg.lgw-icon").length,
      switchGhost: document.querySelectorAll(".lgw-switch__ghost-track .lgw-switch__glyph svg.lgw-icon").length,
      ids: ids.length,
      dupes,
      broken,
    };
  });
  check(engine, `G-I2: ${refs.ids} icon ids unique, every url(#…) resolves inside its own icon (tier ${tier})`, refs.dupes.length === 0 && refs.broken.length === 0 && refs.bar === 4, JSON.stringify(refs));

  // Pixels: the gradient paints in the last tab of the bar (clear of the loupe, parked over the
  // first two), and in the loupe ghost with the bar's icons hidden (so the ghost can't borrow the
  // bar's pixels), each against a control with its icons hidden.
  const lastTab = page.locator(".lgw-tabbar .lgw-tab").last();
  const loupe = page.locator(".lgw-loupe").first();
  const setHidden = (sel, hidden) =>
    page.evaluate(
      ([s, h]) => document.querySelectorAll(s).forEach((el) => (el.style.visibility = h ? "hidden" : "")),
      [sel, hidden],
    );
  const barSat = saturatedPixels(await lastTab.screenshot());
  await setHidden(".lgw-tabbar .lgw-tab__icon", true);
  await waitFrames(page, 3);
  const barHiddenSat = saturatedPixels(await lastTab.screenshot());
  check(engine, "G-I2: gradient paints in the bar", barSat - barHiddenSat > 200, `saturated px ${barSat} vs ${barHiddenSat} hidden`);
  if (refs.ghost > 0) {
    const ghostSat = saturatedPixels(await loupe.screenshot());
    await setHidden(".lgw-loupe .lgw-tab__icon", true);
    await waitFrames(page, 3);
    const noneSat = saturatedPixels(await loupe.screenshot());
    await setHidden(".lgw-loupe .lgw-tab__icon", false);
    // The ghost has no spectral bands any more (one geometric pass), so only the gradient itself
    // is saturated: working +201 WebKit / +208 Firefox (Windows), +158 Firefox (CI Linux); every
    // url(#…) paint forced to flat currentColor gives exactly 0. On the old 5-/2-band filter the
    // colour fringes alone scored +146..+150 with a broken gradient, hence the old 200 threshold.
    check(engine, "G-I2: gradient paints in the loupe ghost", refs.ghost === 4 && ghostSat - noneSat > 60,`saturated px ${ghostSat} vs ${noneSat} hidden, ${refs.ghost} ghost icons, ${refs.switchGhost} switch ghost glyphs`);
  } else {
    check(engine, "G-I2: no loupe ghost on this tier (bar only)", tier === "svg-backdrop" || tier === "html-in-canvas", `tier ${tier}`);
  }
  await setHidden(".lgw-tabbar .lgw-tab__icon", false);

  // Slider max icon: a named 44 px button that sets the slider to its max.
  const sliderIcon = await page.evaluate(() => {
    const btn = document.querySelector("button.lgw-slider__icon--max");
    const slider = document.querySelector(".lgw-slider-control [role=slider]");
    if (!btn || !slider) return null;
    const r = btn.getBoundingClientRect();
    btn.click();
    return { w: r.width, h: r.height, label: btn.getAttribute("aria-label") };
  });
  await waitFrames(page, 3);
  const valueNow = await page.evaluate(() => document.querySelector(".lgw-slider-control [role=slider]")?.getAttribute("aria-valuenow"));
  check(
    engine,
    "Slider max icon is a named 44 px button that sets the max",
    sliderIcon && sliderIcon.w >= 44 && sliderIcon.h >= 44 && sliderIcon.label && valueNow === "1",
    JSON.stringify({ ...sliderIcon, valueNow }),
  );

  // Swap: unparked, tap "Saved". The bar and ghost must agree on the next frame, then go idle.
  await openLab(page, "backdrop=grid&paused=1&icons=gradient");
  await page.waitForTimeout(700);
  const swap = await page.evaluate(async () => {
    const colours = (root) =>
      [...document.querySelectorAll(`${root} .lgw-tab__icon svg.lgw-icon`)].map((svg) => svg.querySelector("stop")?.getAttribute("stop-color"));
    const tabs = document.querySelectorAll(".lgw-tabbar .lgw-tab");
    const before = colours(".lgw-tabbar");
    tabs[2].click();
    await new Promise((r) => requestAnimationFrame(() => r()));
    return { before, bar: colours(".lgw-tabbar"), ghost: colours(".lgw-loupe") };
  });
  const expected = ["#ff0000", "#ff0000", "#00ff00", "#ff0000"];
  const ghostOk = swap.ghost.length === 0 || JSON.stringify(swap.ghost) === JSON.stringify(expected);
  check(engine, "Swap: active glyph moves to the tapped tab, bar and ghost agree on the next frame", JSON.stringify(swap.bar) === JSON.stringify(expected) && ghostOk, JSON.stringify(swap));

  // Settle, then stay idle: count redraws in 450 ms windows from 1.2 s after the tap, and pass once
  // two windows in a row are empty (900 ms with no draw). A fixed 1.2 s sleep and one window flaked on
  // a slow CI WebKit (3 late redraws, the same head passed on the next run). An engine that keeps
  // drawing never gets two empty windows and fails after 12 windows (5.4 s of measuring). The cap
  // counts windows, not wall time: CI's software-GL Chrome starves its timers so one 450 ms window
  // can take 25 s of wall time there, and a 6 s wall-clock deadline ended the loop after one window.
  await page.waitForTimeout(1200);
  const idle = await page.evaluate(async () => {
    const canvas = document.querySelector(".lgw-tabbar .lgw-backdrop-mirror__canvas");
    const tel = window.__lgwTelemetry;
    const rh = window.__lgwRenderHost;
    tel?.setEnabled(true);
    const orig = CanvasRenderingContext2D.prototype.drawImage;
    let calls = 0;
    CanvasRenderingContext2D.prototype.drawImage = function (...args) {
      if (this.canvas === canvas) calls++;
      return orig.apply(this, args);
    };
    // The html-in-canvas tier (Chrome) draws in WebGL on the stage canvas, not through the Tier 2
    // mirror or render host above, so count its draw calls too. Without this the check saw 0 on
    // Chrome even while tabs were tapped every 400 ms. Only draws to the canvas itself count (no
    // framebuffer bound): the tab bar's legibility meter copies one texel row into its own texture
    // every 420 ms by design (GlassTabBar), which is a readback, not a redraw.
    const hic = document.querySelector(".lgw-hic-canvas");
    let glCalls = 0;
    const glRestore = [];
    for (const proto of [globalThis.WebGLRenderingContext?.prototype, globalThis.WebGL2RenderingContext?.prototype]) {
      if (!proto) continue;
      for (const name of ["drawArrays", "drawElements"]) {
        const fn = proto[name];
        proto[name] = function (...args) {
          if (hic && this.canvas === hic && this.getParameter(this.FRAMEBUFFER_BINDING) === null) glCalls++;
          return fn.apply(this, args);
        };
        glRestore.push(() => (proto[name] = fn));
      }
    }
    const windowRedraws = () =>
      new Promise((resolve) => {
        calls = 0;
        glCalls = 0;
        rh?.resetDraws();
        setTimeout(() => {
          const hostDraws = rh ? Object.values(rh.draws()).reduce((a, b) => a + b, 0) : 0;
          resolve(Math.max(calls, hostDraws, glCalls));
        }, 450);
      });
    const windows = [];
    let quiet = 0;
    while (quiet < 2 && windows.length < 12) {
      const n = await windowRedraws();
      windows.push(n);
      quiet = n === 0 ? quiet + 1 : 0;
    }
    CanvasRenderingContext2D.prototype.drawImage = orig;
    for (const restore of glRestore) restore();
    tel?.setEnabled(false);
    const settleMs = Math.round(1200 + (windows.length - 2) * 450);
    return { settled: quiet >= 2, settleMs, windows, mirror: Boolean(canvas), host: Boolean(rh), hic: Boolean(hic) };
  });
  check(engine, "Swap: engine settles and stays idle (2 × 450 ms with 0 redraws, within 12 windows)", idle.settled, JSON.stringify(idle));

  check(engine, "Zero console or page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
  await ctx.close();
}

async function run(engine, launch) {
  const browser = await launch();
  try {
    await verifySanitizer(engine, browser);
    await verifyLab(engine, browser);
  } finally {
    await browser.close();
  }
}

await run("chrome", () => chromium.launch({ channel: process.env.CHANNEL || "chrome", headless: true }));
if (webkitPath) await run("webkit", () => webkit.launch({ executablePath: webkitPath }));
else console.log("Skipping WebKit (set WEBKIT_PATH to run).");
await run("firefox", () => firefox.launch({ channel: process.env.FIREFOX_CHANNEL ?? "moz-firefox" }));

// W12: WebKit's mask icon against inline, with Chrome's as the noise floor.
const chromeBrowser = await chromium.launch({ channel: process.env.CHANNEL || "chrome", headless: true });
const chromeMask = await maskSharpness(chromeBrowser);
await chromeBrowser.close();
check("chrome", "W12 reference: 20 px mask icon vs inline at 3x", chromeMask.max < 255, JSON.stringify(chromeMask));
if (webkitPath) {
  const wk = await webkit.launch({ executablePath: webkitPath });
  const wkMask = await maskSharpness(wk);
  await wk.close();
  check(
    "webkit",
    "W12: 20 px mask icon at 3x is as sharp as inline (within Chrome's noise floor + 2)",
    wkMask.mean <= chromeMask.mean + 2,
    `webkit ${JSON.stringify(wkMask)}, chrome ${JSON.stringify(chromeMask)}`,
  );
}

writeFileSync(path.join(out, "results.json"), JSON.stringify(results, null, 2));
console.log(`\n${results.length - failures} passed, ${failures} failed. Output: ${out}`);
process.exit(failures ? 1 : 0);
