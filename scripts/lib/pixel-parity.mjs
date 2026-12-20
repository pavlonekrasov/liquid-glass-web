// Reusable pixel-parity harness (Phase F-2.1; reused by F-2.2–F-2.5, F-3, F-4).
//
// Enforces the measurement rules from Part 1.6 and Part 2.5:
//   - Native DPR launches on Chromium (`--force-device-scale-factor=<dpr>`) with matching viewport
//     and full-viewport capture + OffscreenCanvas crop so Chrome never re-rasters per clip.
//   - Interleaved load-by-load captures (`A, B, A, B, ...`) to cancel wall-clock drift.
//   - Noise floor measured first (two independent base builds against each other), then branch
//     against base, 50 captures per state by default.
//   - Supports Chrome sRGB, Chrome `display-p3-d65`, Playwright WebKit, and Firefox, plus media
//     query emulation (R9: reduced-motion, reduced-transparency, more-contrast).

import { existsSync } from "node:fs";
import { chromium, firefox, webkit } from "playwright";

export const DEFAULT_WEBKIT_PATH = [
  process.env.WEBKIT_PATH,
  "C:/Users/Asus/AppData/Local/Packages/Claude_pzs8sxrjxfjjc/LocalCache/Local/ms-playwright/webkit-2370/Playwright.exe",
].find((p) => p && existsSync(p));

/** Launches one browser configured at native DPR (and optional Display-P3 profile on Chromium). */
export async function launchParityBrowser(engineName, { dpr = 2, viewport = { width: 1280, height: 800 } } = {}) {
  if (engineName === "chrome-srgb" || engineName === "chrome-p3") {
    const args = [
      `--force-device-scale-factor=${dpr}`,
      `--window-size=${viewport.width},${viewport.height}`,
    ];
    if (engineName === "chrome-p3") {
      args.push("--force-color-profile=display-p3-d65");
    }
    return chromium.launch({
      channel: process.env.CHANNEL || "chrome",
      executablePath: process.env.CHROME_PATH || undefined,
      headless: true,
      args,
    });
  }
  if (engineName === "webkit") {
    return webkit.launch(DEFAULT_WEBKIT_PATH ? { executablePath: DEFAULT_WEBKIT_PATH } : {});
  }
  if (engineName === "firefox") {
    return firefox.launch({ channel: process.env.FIREFOX_CHANNEL ?? "moz-firefox", headless: true });
  }
  throw new Error(`Unknown parity engine "${engineName}"`);
}

/** Applies media-query overrides on a page (supports prefers-reduced-transparency via CDP on Chromium). */
export async function applyMediaEmulation(page, engineName, media = null) {
  if (!media) return;
  const standard = {};
  if (media.reducedMotion) standard.reducedMotion = media.reducedMotion;
  if (media.contrast) standard.contrast = media.contrast;
  if (media.forcedColors) standard.forcedColors = media.forcedColors;
  if (Object.keys(standard).length > 0) {
    await page.emulateMedia(standard);
  }
  if (media.reducedTransparency && (engineName === "chrome-srgb" || engineName === "chrome-p3")) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-transparency", value: media.reducedTransparency }],
    });
  }
}

/**
 * Loads one URL in a fresh context, waits for glass to settle, takes a full-viewport screenshot,
 * and crops `selector` (or the whole viewport when `selector` is null) at device resolution.
 */
export async function captureCroppedPng(
  browser,
  url,
  {
    engineName = "chrome-srgb",
    viewport = { width: 1280, height: 800 },
    dpr = 2,
    selector = ".lab-chrome-dock",
    pad = 24,
    settleMs = 900,
    media = null,
    beforeShot = null,
  } = {},
) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: dpr });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (msg) => {
    if (msg.type() === "error" && !msg.text().includes("ERR_NAME_NOT_RESOLVED")) {
      errors.push(msg.text());
    }
  });
  try {
    await applyMediaEmulation(page, engineName, media);
    await page.goto(url, { waitUntil: "networkidle", timeout: Number(process.env.VERIFY_TIMEOUT_MS ?? 45000) });
    await page
      .waitForFunction(() => window.__lgwRenderHost?.status() !== "starting", null, { timeout: 15000 })
      .catch(() => {});
    if (beforeShot) await beforeShot(page);
    await page.waitForTimeout(settleMs);
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve(null))),
        ),
    );
    const fullPng = await page.screenshot();
    if (!selector) {
      return { png: fullPng, errors };
    }
    const rect = await page.evaluate(
      ({ sel, p }) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        const scale = window.devicePixelRatio || 1;
        const x = Math.max(0, Math.round((r.left - p) * scale));
        const y = Math.max(0, Math.round((r.top - p) * scale));
        const maxW = Math.round(window.innerWidth * scale) - x;
        const maxH = Math.round(window.innerHeight * scale) - y;
        const width = Math.max(1, Math.min(maxW, Math.round((r.width + p * 2) * scale)));
        const height = Math.max(1, Math.min(maxH, Math.round((r.height + p * 2) * scale)));
        return { x, y, width, height };
      },
      { sel: selector, p: pad },
    );
    if (!rect) {
      throw new Error(`Selector "${selector}" not found at ${url}`);
    }
    const b64 = await page.evaluate(
      async ([src, r]) => {
        const img = new Image();
        img.src = src;
        await img.decode();
        const c = document.createElement("canvas");
        c.width = Math.min(r.width, Math.max(1, img.width - r.x));
        c.height = Math.min(r.height, Math.max(1, img.height - r.y));
        c.getContext("2d").drawImage(img, r.x, r.y, c.width, c.height, 0, 0, c.width, c.height);
        return c.toDataURL("image/png").split(",")[1];
      },
      [`data:image/png;base64,${fullPng.toString("base64")}`, rect],
    );
    return { png: Buffer.from(b64, "base64"), errors };
  } finally {
    await ctx.close();
  }
}

/** Computes exact per-channel RGB delta between two PNG buffers inside a browser page. */
export async function diffPngBuffers(page, bufA, bufB) {
  return page.evaluate(
    async ({ a, b }) => {
      const load = async (s) => {
        const img = new Image();
        img.src = `data:image/png;base64,${s}`;
        await img.decode();
        const c = document.createElement("canvas");
        c.width = img.width;
        c.height = img.height;
        const g = c.getContext("2d", { willReadFrequently: true });
        g.drawImage(img, 0, 0);
        return { w: c.width, h: c.height, d: g.getImageData(0, 0, c.width, c.height).data };
      };
      const [pa, pb] = await Promise.all([load(a), load(b)]);
      if (pa.w !== pb.w || pa.h !== pb.h) {
        return { sizeMismatch: true, a: [pa.w, pa.h], b: [pb.w, pb.h], maxDelta: 255, meanDelta: 255, pctOver2: 100 };
      }
      let maxDelta = 0;
      let sum = 0;
      let over2 = 0;
      const pixels = pa.w * pa.h;
      for (let i = 0; i < pa.d.length; i += 4) {
        const d = Math.max(
          Math.abs(pa.d[i] - pb.d[i]),
          Math.abs(pa.d[i + 1] - pb.d[i + 1]),
          Math.abs(pa.d[i + 2] - pb.d[i + 2]),
        );
        if (d > maxDelta) maxDelta = d;
        if (d > 2) over2++;
        sum += d;
      }
      return {
        sizeMismatch: false,
        width: pa.w,
        height: pa.h,
        maxDelta,
        meanDelta: +(sum / Math.max(1, pixels)).toFixed(3),
        pctOver2: +((100 * over2) / Math.max(1, pixels)).toFixed(3),
      };
    },
    { a: bufA.toString("base64"), b: bufB.toString("base64") },
  );
}

/**
 * Interleaved load-by-load paired captures (`urlA` vs `urlB`).
 * For `captures` pairs: captures A[i] then B[i] (flipping order on odd i) and computes per-pair
 * max/mean delta and outlier count (`maxDelta > threshold`).
 */
export async function measureInterleavedPair(
  browser,
  urlA,
  urlB,
  {
    engineName = "chrome-srgb",
    captures = 50,
    threshold = 2,
    viewport = { width: 1280, height: 800 },
    dpr = 2,
    selector = ".lab-chrome-dock",
    pad = 24,
    settleMs = 900,
    media = null,
    beforeShot = null,
  } = {},
) {
  const rawPairs = [];
  const errorsA = [];
  const errorsB = [];
  const opts = { engineName, viewport, dpr, selector, pad, settleMs, media, beforeShot };
  for (let i = 0; i < captures; i++) {
    let shotA;
    let shotB;
    if (i % 2 === 0) {
      shotA = await captureCroppedPng(browser, urlA, opts);
      shotB = await captureCroppedPng(browser, urlB, opts);
    } else {
      shotB = await captureCroppedPng(browser, urlB, opts);
      shotA = await captureCroppedPng(browser, urlA, opts);
    }
    errorsA.push(...shotA.errors);
    errorsB.push(...shotB.errors);
    rawPairs.push([shotA.png, shotB.png]);
  }

  // Open the diff context only after every capture context has closed, so no extra open page
  // can shift the first load's raster tile schedule.
  const diffCtx = await browser.newContext({ viewport: { width: 320, height: 240 } });
  const diffPage = await diffCtx.newPage();
  const pairs = [];
  try {
    for (const [pngA, pngB] of rawPairs) {
      pairs.push(await diffPngBuffers(diffPage, pngA, pngB));
    }
  } finally {
    await diffCtx.close();
  }

  const outliers = pairs.filter((p) => p.sizeMismatch || p.maxDelta > threshold).length;
  const maxDelta = pairs.reduce((m, p) => Math.max(m, p.maxDelta), 0);
  const meanDelta = +(pairs.reduce((s, p) => s + p.meanDelta, 0) / Math.max(1, pairs.length)).toFixed(3);
  const sizeMismatches = pairs.filter((p) => p.sizeMismatch).length;

  return {
    captures,
    threshold,
    outliers,
    maxDelta,
    meanDelta,
    sizeMismatches,
    errorsA: errorsA.length,
    errorsB: errorsB.length,
    perCaptureMax: pairs.map((p) => p.maxDelta),
  };
}
