// verify-safari-path.mjs: reproduce old-WebKit rendering in Chrome and measure it.
//
// Runs the library's Safari code path (svg-content tier, no Chromium client hints, no
// HTML-in-canvas) and, with --old-webkit, forces every CSS mask to read as alpha
// (what iOS 16-17 Safari does when it ignores `mask-mode: luminance`).
//
//   node scripts/verify-safari-path.mjs --base http://127.0.0.1:3012 --out /tmp/a.png
//   node scripts/verify-safari-path.mjs --base http://127.0.0.1:3012 --out /tmp/b.png --old-webkit
//   node scripts/verify-safari-path.mjs --diff /tmp/a.png /tmp/b.png   # maxDelta must be 0
//   add --repeat 10 to a shooting run: 10 shots of the still scene must be identical
//   add --loads 10 to a shooting run: 10 fresh browser loads must give the identical shot

import { chromium } from "playwright";
import { createHash } from "node:crypto";
import { writeFileSync, readFileSync } from "node:fs";

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};

// Shoot at native DPR: Chrome started at the device scale, in a context of the same size and
// scale. With Playwright's DPR emulation alone (deviceScaleFactor, no flag) every capture makes
// Chrome re-raster the page, and GPU raster of blurred shadows and filters lands on one of two
// results: 3-7% of captures of a still page differ. At native DPR 1000+ captures are identical.
const DPR = 3;
const VIEWPORT = { width: 414, height: 736 };
const launch = () =>
  chromium.launch({
    channel: process.env.CHANNEL || "chrome",
    executablePath: process.env.CHROME_PATH || undefined,
    args: [`--force-device-scale-factor=${DPR}`, `--window-size=${VIEWPORT.width},${VIEWPORT.height}`],
  });
const newPage = async (b) => (await b.newContext({ viewport: VIEWPORT, deviceScaleFactor: DPR })).newPage();

const browser = await launch();

if (flag("--diff")) {
  // Only the diff uses a page here: an extra open page would make the first load differ.
  const page = await newPage(browser);
  const [a, b] = args.slice(args.indexOf("--diff") + 1);
  const toUrl = (p) => `data:image/png;base64,${readFileSync(p).toString("base64")}`;
  const result = await page.evaluate(
    async ([ua, ub]) => {
      const load = (src) =>
        new Promise((r) => {
          const i = new Image();
          i.onload = () => r(i);
          i.src = src;
        });
      const [ia, ib] = await Promise.all([load(ua), load(ub)]);
      if (ia.width !== ib.width || ia.height !== ib.height) return { sizeMismatch: true };
      const px = (img) => {
        const c = new OffscreenCanvas(img.width, img.height);
        const g = c.getContext("2d");
        g.drawImage(img, 0, 0);
        return g.getImageData(0, 0, img.width, img.height).data;
      };
      const da = px(ia);
      const db = px(ib);
      let max = 0;
      let over = 0;
      let sum = 0;
      for (let i = 0; i < da.length; i += 4) {
        const d = Math.max(
          Math.abs(da[i] - db[i]),
          Math.abs(da[i + 1] - db[i + 1]),
          Math.abs(da[i + 2] - db[i + 2]),
        );
        max = Math.max(max, d);
        sum += d;
        if (d > 24) over++;
      }
      const n = da.length / 4;
      return {
        maxDelta: max,
        meanDelta: +(sum / n).toFixed(2),
        pctOver24: +((100 * over) / n).toFixed(2),
      };
    },
    [toUrl(a), toUrl(b)],
  );
  console.log(JSON.stringify(result));
  await browser.close();
  process.exit(result.maxDelta === 0 ? 0 : 1);
}

const base = opt("--base", "http://127.0.0.1:3000");
const out = opt("--out", "dist/safari-path.png");
const repeat = Math.max(1, Number(opt("--repeat", 1)) || 1);
const loads = Math.max(1, Number(opt("--loads", 1)) || 1);

// One fresh load: shoot the still scene `repeat` times, cropped to the container.
async function shootLoad(b) {
  const page = await newPage(b);
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "userAgentData", {
      get: () => undefined,
      configurable: true,
    });
    delete HTMLCanvasElement.prototype.requestPaint;
  });
  await page.goto(`${base}/lab?engine=auto&backdrop=grid&paused=1&parked=1`, {
    waitUntil: "networkidle",
  });
  if (flag("--old-webkit")) {
    await page.addStyleTag({ content: "*, *::before, *::after { mask-mode: alpha !important; }" });
  }
  // The Tier 2 mirrors wait for the render worker (or the main-thread fallback) before drawing.
  await page
    .waitForFunction(() => window.__lgwRenderHost?.status() !== "starting", null, { timeout: 15000 })
    .catch(() => {});
  await page.waitForTimeout(2200);
  const dom = await page.evaluate(() => {
    const bar = document.querySelector(".lgw-tabbar");
    const track = document.querySelector(".lgw-tabbar__track");
    const bodyMask = decodeURIComponent(bar?.style.getPropertyValue("--lgw-body-mask") ?? "");
    return {
      tier: document.querySelector("[data-lgw-tier]")?.getAttribute("data-lgw-tier"),
      chromiumStamp: document.documentElement.hasAttribute("data-lg-refract"),
      bodyMaskCarriesAlpha: bodyMask.includes("<mask") || bodyMask.includes("data:image/png"),
      cutoutCarriesAlpha: decodeURIComponent(track?.style.maskImage ?? "").includes("<mask"),
      mirrorMode: bar?.getAttribute("data-lgw-mirror-mode"),
      mirrorKind: bar?.getAttribute("data-lgw-mirror"),
      host: window.__lgwRenderHost
        ? `${window.__lgwRenderHost.kind()} ${window.__lgwRenderHost.status()}`
        : null,
    };
  });
  // Shoot the whole viewport and crop the container out of it. Chrome serves a clipped
  // (element) screenshot by re-emulating the viewport at the clip and re-rastering the page,
  // which lands on one of two tile schedules (52-60 or ~91 raster tasks per shot) whose
  // box-shadow blurs and SVG-filtered loupe text differ by up to 9 per channel. The page draws
  // nothing between those shots; an unclipped capture rasters the same way every time.
  const box = await page.locator(".lgw-container").first().boundingBox();
  const dpr = await page.evaluate(() => window.devicePixelRatio);
  const cropRect = {
    x: Math.round(box.x * dpr),
    y: Math.round(box.y * dpr),
    width: Math.round(box.width * dpr),
    height: Math.round(box.height * dpr),
  };
  const crop = async (png) => {
    const b64 = await page.evaluate(
      async ([src, r]) => {
        const img = new Image();
        img.src = src;
        await img.decode();
        const c = new OffscreenCanvas(r.width, r.height);
        c.getContext("2d").drawImage(img, r.x, r.y, r.width, r.height, 0, 0, r.width, r.height);
        const bytes = new Uint8Array(await (await c.convertToBlob({ type: "image/png" })).arrayBuffer());
        let s = "";
        for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        return btoa(s);
      },
      [`data:image/png;base64,${png.toString("base64")}`, cropRect],
    );
    return Buffer.from(b64, "base64");
  };
  // --repeat N: shoot the still scene N times; every shot must match the first.
  const frames = [];
  for (let i = 0; i < repeat; i++) frames.push(await page.screenshot());
  const shots = [];
  for (const frame of frames) shots.push(await crop(frame));
  await page.context().close();
  return { dom, shots };
}

// --loads N: each load after the first starts a new browser, so the render worker boots cold.
const runs = [];
for (let i = 0; i < loads; i++) {
  const b = i === 0 ? browser : await launch();
  runs.push(await shootLoad(b));
  if (b !== browser) await b.close();
}
const { dom, shots } = runs[0];
writeFileSync(out, shots[0]);
dom.identicalShots = `${runs.reduce((n, r) => n + r.shots.filter((s) => s.equals(r.shots[0])).length, 0)}/${repeat * loads}`;
if (loads > 1) {
  dom.identicalLoads = `${runs.filter((r) => r.shots[0].equals(shots[0])).length}/${loads}`;
  dom.hosts = [...new Set(runs.map((r) => r.dom.host))];
  // Short content hashes of each load's first shot, so a split shows which loads agree.
  dom.loadHashes = runs.map((r) => createHash("sha256").update(r.shots[0]).digest("hex").slice(0, 8));
  // Keep each load that differs from the first next to --out, to diff it.
  runs.forEach((r, i) => {
    if (!r.shots[0].equals(shots[0])) writeFileSync(out.replace(/\.png$/, `-load${i}.png`), r.shots[0]);
  });
}
writeFileSync(out.replace(/\.png$/, ".json"), JSON.stringify(dom, null, 2));
console.log(JSON.stringify(dom));
if (runs.some((r) => r.dom.tier !== "svg-content" || r.dom.chromiumStamp)) {
  console.error("Not on the Safari path; the result says nothing about WebKit.");
  process.exitCode = 2;
} else if (runs.some((r) => r.shots.some((s) => !s.equals(r.shots[0])))) {
  console.error(`The still scene gave ${dom.identicalShots} identical shots; a diff against it means nothing.`);
  process.exitCode = 3;
} else if (runs.some((r) => !r.shots[0].equals(shots[0]))) {
  console.error(`Fresh loads gave ${dom.identicalLoads} identical shots (hosts: ${dom.hosts.join(", ")}).`);
  process.exitCode = 4;
}
await browser.close();
