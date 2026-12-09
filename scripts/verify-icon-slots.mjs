// Icon slot checks in real browsers: Chrome (sRGB), WebKit and Firefox.
//
//  G-I1 Sanitizer: 32 known SVG XSS and fetch payloads, sanitised with sanitizeSvgMarkup and put in
//       the page with innerHTML (what React's dangerouslySetInnerHTML does), run no script and make
//       0 network requests in each engine's own parser. Raw payloads in the same page do trigger
//       both detectors, so the check can fail. The same hostile SVG uploaded through the lab's DialKit
//       image control reaches the tab bar sanitised: no script, no handler, 0 requests.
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
mkdirSync(out, { recursive: true });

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
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });

  await page.goto(`${base}/lab?backdrop=grid&paused=1&parked=1&icons=gradient`, { waitUntil: "networkidle" });
  await page.waitForSelector(".lgw-tabbar .lgw-tab__icon svg.lgw-icon");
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
    check(engine, "G-I2: gradient paints in the loupe ghost", refs.ghost === 4 && ghostSat - noneSat > 200, `saturated px ${ghostSat} vs ${noneSat} hidden, ${refs.ghost} ghost icons, ${refs.switchGhost} switch ghost glyphs`);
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
  await page.goto(`${base}/lab?backdrop=grid&paused=1&icons=gradient`, { waitUntil: "networkidle" });
  await page.waitForSelector(".lgw-tabbar .lgw-tab__icon svg.lgw-icon");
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

  await page.waitForTimeout(1200);
  const idle = await page.evaluate(
    () =>
      new Promise((resolve) => {
        const canvas = document.querySelector(".lgw-tabbar .lgw-backdrop-mirror__canvas");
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
          resolve({ redraws: Math.max(calls, hostDraws), mirror: Boolean(canvas), host: Boolean(rh) });
        }, 450);
      }),
  );
  check(engine, "Swap: engine idle afterwards (0 redraws over 450 ms)", idle.redraws === 0, JSON.stringify(idle));

  check(engine, "Zero console or page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
  await ctx.close();
}

// ---- G-I1 through the lab: a hostile SVG uploaded with the DialKit image control ---------------------
// Well-formed, so DialKit accepts it as an image; every vector the sanitizer must strip on the way to the tab.
const XSS_UPLOAD = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 24 24" onload="window.__pwned++">
<script>window.__pwned++</script>
<style>@import url(https://evil.example/x.css); path { fill: url(https://evil.example/f) }</style>
<image href="https://evil.example/track.png" width="1" height="1"/>
<use href="https://evil.example/sprite.svg#a"/>
<a href="javascript:window.__pwned++"><rect width="4" height="4"/></a>
<foreignObject width="8" height="8"><div xmlns="http://www.w3.org/1999/xhtml"><img src="https://evil.example/fo.png" onerror="window.__pwned++"/></div></foreignObject>
<path d="M4 12l5 5L20 6" fill="none" stroke="currentColor" stroke-width="2" onmouseover="window.__pwned++"/>
</svg>`;

async function verifyUpload(engine, browser) {
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
  await ctx.addInitScript(() => {
    window.__pwned = 0;
  });
  const page = await ctx.newPage();
  const evil = [];
  let dialogs = 0;
  page.on("dialog", (d) => {
    dialogs++;
    d.dismiss().catch(() => {});
  });
  page.on("request", (r) => {
    if (r.url().includes("evil.example")) evil.push(r.url());
  });
  await page.route(/evil\.example/, (route) => route.abort().catch(() => {}));
  await page.goto(`${base}/lab?backdrop=grid&paused=1`, { waitUntil: "networkidle" });

  const icons = page.locator('.dialkit-folder-header-top[aria-label="Icons"]');
  if ((await icons.getAttribute("aria-expanded")) !== "true") await icons.click();
  const trigger = page.locator('button.dialkit-image-control[aria-label^="Choose icon image"]').first();
  await trigger.click();
  await trigger
    .locator("xpath=following-sibling::input[@type='file']")
    .setInputFiles({ name: "hostile.svg", mimeType: "image/svg+xml", buffer: Buffer.from(XSS_UPLOAD) });
  const tick = page.locator('.lgw-tabbar .lgw-tab__icon svg.lgw-icon path[d="M4 12l5 5L20 6"]').first();
  const drawn = await tick.waitFor({ state: "attached", timeout: 8000 }).then(() => true, () => false);
  await page.keyboard.press("Escape");
  if (drawn) await tick.hover({ force: true }).catch(() => {});
  await page.waitForTimeout(500);
  await waitFrames(page, 4);

  const found = await page.evaluate(() => {
    const icons = [...document.querySelectorAll("svg.lgw-icon")];
    const bad = [];
    for (const svg of icons) {
      for (const el of [svg, ...svg.querySelectorAll("*")]) {
        if (/^(script|style|image|use|foreignObject|a|iframe|img)$/i.test(el.localName)) bad.push(`<${el.localName}>`);
        for (const a of el.attributes) {
          if (/^on/i.test(a.name) || /javascript:|evil\.example/i.test(a.value)) bad.push(`${el.localName}@${a.name}`);
        }
      }
    }
    return { pwned: window.__pwned, icons: icons.length, bad };
  });
  const clean = { ...found, requests: evil.length, dialogs, drawn };
  check(
    engine,
    "G-I1 upload: a hostile SVG picked in the lab's DialKit is drawn sanitised, runs no script, fetches nothing",
    drawn && clean.pwned === 0 && clean.bad.length === 0 && clean.requests === 0 && clean.dialogs === 0,
    JSON.stringify(clean),
  );

  // Positive control: the same detectors see a raw payload in this page.
  await page.evaluate(() => {
    const span = document.createElement("span");
    span.innerHTML = '<img src="https://evil.example/control.png" onerror="window.__pwned++">';
    document.body.appendChild(span);
  });
  await page.waitForTimeout(500);
  const raw = { pwned: await page.evaluate(() => window.__pwned), requests: evil.length };
  check(engine, "G-I1 upload control: a raw payload trips the detectors", raw.pwned > 0 && raw.requests > 0, JSON.stringify(raw));
  await ctx.close();
}

async function run(engine, launch) {
  const browser = await launch();
  try {
    await verifySanitizer(engine, browser);
    await verifyLab(engine, browser);
    await verifyUpload(engine, browser);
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
