// The worker boot-deadline checks in verify-cross-browser read the tab bar's
// `data-lgw-mirror-mode` after the render host settles. That attribute flips to "webgl" only
// when the host's first renderBatch reply comes back "ok" (backdropMirror.ts updateState), an
// async round trip after "ready". In Firefox it lands 81-432 ms after ready (15 runs, idle box),
// later under load, so a read a fixed 12 frames (~200-300 ms) after ready races it.
// The check must wait for the attribute with a bounded timeout and report what it saw.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { waitForMirrorMode } from "../../../scripts/lib/wait-for-mirror-mode.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

/** A page whose tab bar shows `timeline` modes: [[atMs, mode], ...], on a fake clock. */
function fakePage(timeline) {
  let t = 0;
  const page = {
    reads: 0,
    evaluate: async () => {
      page.reads++;
      let mode = null;
      for (const [at, m] of timeline) if (t >= at) mode = m;
      return mode;
    },
  };
  const clock = { now: () => t, sleep: async (ms) => void (t += ms) };
  return { page, clock };
}

test("a mode that lands after a fixed 12-frame read (432 ms, Firefox's slowest measured) is still seen", async () => {
  const { page, clock } = fakePage([[432, "webgl"]]);
  const r = await waitForMirrorMode(page, { timeoutMs: 5000, ...clock });
  assert.equal(r.mode, "webgl");
  assert.equal(r.timedOut, false);
  assert.ok(r.modeWaitMs >= 432 && r.modeWaitMs < 432 + 100, `modeWaitMs ${r.modeWaitMs}`);
  assert.deepEqual(r.modesSeen, [null, "webgl"]);
});

test("a mode already set returns on the first read", async () => {
  const { page, clock } = fakePage([[0, "webgl"]]);
  const r = await waitForMirrorMode(page, { timeoutMs: 5000, ...clock });
  assert.deepEqual({ mode: r.mode, timedOut: r.timedOut, modeWaitMs: r.modeWaitMs, reads: page.reads }, {
    mode: "webgl",
    timedOut: false,
    modeWaitMs: 0,
    reads: 1,
  });
});

test("a mode that never arrives stops at the timeout and reports the last mode and elapsed ms", async () => {
  const { page, clock } = fakePage([]);
  const r = await waitForMirrorMode(page, { timeoutMs: 5000, ...clock });
  assert.equal(r.mode, null);
  assert.equal(r.timedOut, true);
  assert.ok(r.modeWaitMs >= 5000 && r.modeWaitMs < 5100, `modeWaitMs ${r.modeWaitMs}`);
});

test("a wrong mode (svg) is reported as observed, with the modes seen on the way", async () => {
  const { page, clock } = fakePage([[100, "svg"]]);
  const r = await waitForMirrorMode(page, { timeoutMs: 1000, ...clock });
  assert.equal(r.mode, "svg");
  assert.equal(r.timedOut, true);
  assert.deepEqual(r.modesSeen, [null, "svg"]);
});

test("verify-cross-browser's worker boot checks wait for the mirror mode, not a fixed frame count", () => {
  const src = readFileSync(path.join(repoRoot, "scripts/verify-cross-browser.mjs"), "utf8");
  const start = src.indexOf("async function verifyWorkerBootDeadlines(");
  assert.ok(start > 0, "verifyWorkerBootDeadlines exists");
  const body = src.slice(start, src.indexOf("\nasync function ", start + 1));
  assert.match(body, /waitForMirrorMode\(page/, "the run waits for data-lgw-mirror-mode with a bounded timeout");
  assert.doesNotMatch(
    body,
    /waitFrames\(page, \d+\);\s*const meta = await page\.evaluate\(\(\) => \(\{[^}]*data-lgw-mirror-mode/,
    "no one-shot read of data-lgw-mirror-mode a fixed number of frames after the host settles",
  );
  // The failure detail is JSON.stringify(run result): it must carry the observed mode and wait.
  assert.match(body, /modeWaitMs/);
  assert.match(body, /barMode/);
});
