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

import { chromium } from "playwright";
import { writeFileSync, readFileSync } from "node:fs";

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};

const browser = await chromium.launch({
  channel: process.env.CHANNEL || "chrome",
  executablePath: process.env.CHROME_PATH || undefined,
});
const ctx = await browser.newContext({ viewport: { width: 414, height: 736 }, deviceScaleFactor: 3 });
const page = await ctx.newPage();

if (flag("--diff")) {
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
await ctx.addInitScript(() => {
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
const repeat = Math.max(1, Number(opt("--repeat", 1)) || 1);
const frames = [];
for (let i = 0; i < repeat; i++) frames.push(await page.screenshot());
const shots = [];
for (const frame of frames) shots.push(await crop(frame));
writeFileSync(out, shots[0]);
dom.identicalShots = `${shots.filter((s) => s.equals(shots[0])).length}/${repeat}`;
writeFileSync(out.replace(/\.png$/, ".json"), JSON.stringify(dom, null, 2));
console.log(JSON.stringify(dom));
if (dom.tier !== "svg-content" || dom.chromiumStamp) {
  console.error("Not on the Safari path; the result says nothing about WebKit.");
  process.exitCode = 2;
} else if (shots.some((s) => !s.equals(shots[0]))) {
  console.error(`The still scene gave ${dom.identicalShots} identical shots; a diff against it means nothing.`);
  process.exitCode = 3;
}
await browser.close();
