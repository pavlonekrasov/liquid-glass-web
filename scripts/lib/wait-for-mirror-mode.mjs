// wait-for-mirror-mode.mjs: wait for a glass's `data-lgw-mirror-mode` instead of reading it once.
//
// The backdrop mirror sets `data-lgw-mirror-mode` only when the render host's first renderBatch
// reply comes back (backdropMirror.ts `updateState`). On the worker host that is an async round
// trip after "ready": Firefox measured 81-432 ms on an idle box, more under load. A read a fixed
// number of frames after the host settles races it, so poll until `want` shows up or `timeoutMs`
// passes, and hand back what was seen so a failure says which mode and how long.
//
// Tested in packages/liquid-glass-web/tests/worker-boot-mirror-mode.test.mjs.

const readMode = (selector) =>
  document.querySelector(selector)?.getAttribute("data-lgw-mirror-mode") ?? null;

/**
 * @param {{ evaluate: Function }} page Playwright page (or anything with the same `evaluate`).
 * @returns {Promise<{ mode: string | null, modeWaitMs: number, modesSeen: (string | null)[], timedOut: boolean }>}
 */
export async function waitForMirrorMode(
  page,
  {
    selector = ".lgw-tabbar",
    want = "webgl",
    timeoutMs = 5000,
    intervalMs = 50,
    now = () => performance.now(),
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  } = {},
) {
  const t0 = now();
  const modesSeen = [];
  for (;;) {
    const mode = await page.evaluate(readMode, selector);
    if (modesSeen.at(-1) !== mode || modesSeen.length === 0) modesSeen.push(mode);
    const modeWaitMs = Math.round(now() - t0);
    if (mode === want) return { mode, modeWaitMs, modesSeen, timedOut: false };
    if (modeWaitMs >= timeoutMs) return { mode, modeWaitMs, modesSeen, timedOut: true };
    await sleep(intervalMs);
  }
}
