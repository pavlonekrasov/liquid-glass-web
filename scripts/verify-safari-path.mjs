// verify-safari-path.mjs: reproduce old-WebKit rendering in Chrome and measure it.
//
// Runs the library's Safari code path (svg-content tier, no Chromium client hints, no
// HTML-in-canvas) and, with --old-webkit, forces every CSS mask to read as alpha
// (what iOS 16-17 Safari does when it ignores `mask-mode: luminance`).
//
//   node scripts/verify-safari-path.mjs --base http://127.0.0.1:3012 --out /tmp/a.png
//   node scripts/verify-safari-path.mjs --base http://127.0.0.1:3012 --out /tmp/b.png --old-webkit
//   node scripts/verify-safari-path.mjs --diff /tmp/a.png /tmp/b.png   # maxDelta must be 0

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
await page.locator(".lgw-container").first().screenshot({ path: out });
writeFileSync(out.replace(/\.png$/, ".json"), JSON.stringify(dom, null, 2));
console.log(JSON.stringify(dom));
if (dom.tier !== "svg-content" || dom.chromiumStamp) {
  console.error("Not on the Safari path; the result says nothing about WebKit.");
  process.exitCode = 2;
}
await browser.close();
