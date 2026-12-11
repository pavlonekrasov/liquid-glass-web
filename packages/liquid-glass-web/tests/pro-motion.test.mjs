import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  VSyncPhaseTracker,
  isIosWebKit,
  GLASS_TELEMETRY_COUNTER,
} from "../dist/core/index.js";
import {
  createProMotionController,
  getProMotionStatus,
} from "../dist/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.resolve(__dirname, "../src");

test("VSyncPhaseTracker detects 60 Hz cap vs native 120 Hz, enforces work budget, and tracks effective Hz", () => {
  const tracker = new VSyncPhaseTracker();

  // Simulate steady 60 Hz-capped iOS rAF (16.67 ms cadence)
  let t = 1000;
  for (let i = 0; i < 8; i++) {
    tracker.recordRaf(t);
    tracker.recordWorkMs(1.8);
    t += 16.67;
  }
  const snap60 = tracker.snapshot();
  assert.ok(Math.abs(snap60.rafPeriodMs - 16.67) < 0.05, `expected ~16.67 ms, got ${snap60.rafPeriodMs}`);
  assert.equal(snap60.needsMidpoint, true);

  // Midpoint target lands cleanly at vsync + period / 2
  const plan = tracker.nextMidpointTarget(t, t + 1.5);
  assert.equal(plan.reason, "ok");
  assert.ok(plan.targetAt !== null && Math.abs(plan.targetAt - (t + 8.335)) < 0.05);

  // Too close to next rAF skips midpoint
  const late = tracker.nextMidpointTarget(t, t + 15.2);
  assert.equal(late.targetAt, null);
  assert.equal(late.reason, "too-late");

  // Idle 500 ms pause does not corrupt the 60 Hz median
  tracker.recordRaf(t + 500);
  assert.ok(Math.abs(tracker.snapshot().rafPeriodMs - 16.67) < 0.05);

  // Interleaved rAF + midpoint presents compute ~120 Hz effective rate
  let p = 2000;
  for (let i = 0; i < 6; i++) {
    tracker.recordRaf(p);
    tracker.recordMidpoint(p + 8.33, p + 8.33);
    p += 16.67;
  }
  const snap120 = tracker.snapshot();
  assert.ok(snap120.effectiveHz >= 110 && snap120.effectiveHz <= 130, `expected ~120 Hz, got ${snap120.effectiveHz}`);

  // Thermal / GPU work budget guard skips midpoint when EMA work > 6.5 ms
  for (let i = 0; i < 12; i++) tracker.recordWorkMs(9.0);
  const overBudget = tracker.nextMidpointTarget(p, p + 2.0);
  assert.equal(overBudget.targetAt, null);
  assert.equal(overBudget.reason, "over-budget");

  // Native 120 Hz rAF (8.33 ms cadence) disables midpoint injection automatically
  tracker.reset();
  let hi = 3000;
  for (let i = 0; i < 8; i++) {
    tracker.recordRaf(hi);
    tracker.recordWorkMs(1.2);
    hi += 8.33;
  }
  const native120 = tracker.snapshot();
  assert.equal(native120.needsMidpoint, false);
  assert.equal(tracker.nextMidpointTarget(hi, hi + 1.0).reason, "native-high-hz");
});

test("createProMotionController paces phase-locked MessageChannel midpoint frames and cleans up cleanly", async () => {
  const ctrl = createProMotionController({ forceIos: true });
  try {
    assert.equal(ctrl.status().enabled, false);
    assert.equal(ctrl.status().boosting, false);
    assert.equal(ctrl.wantsDesynchronized(), false);

    ctrl.setEnabled(true);
    assert.equal(ctrl.wantsDesynchronized(), true);

    // Seed a steady 60 Hz rAF cadence and low work cost
    const now = performance.now();
    ctrl.recordRaf(now - 33.34);
    ctrl.recordRaf(now - 16.67);
    ctrl.recordRaf(now);
    ctrl.recordWork(1.0);

    let firedAt = 0;
    await new Promise((resolve, reject) => {
      const failTimer = setTimeout(() => reject(new Error("Midpoint tick did not fire within 250 ms")), 250);
      ctrl.notifyActivity(now, (actualAt) => {
        clearTimeout(failTimer);
        firedAt = actualAt;
        resolve();
      });
    });

    const elapsed = firedAt - now;
    assert.ok(elapsed >= 5 && elapsed <= 200, `midpoint should fire after ~8.33 ms delay, got ${elapsed.toFixed(2)} ms`);
    assert.equal(ctrl.status().midpointTicks, 1);
    assert.equal(ctrl.status().boosting, true);

    // Calling recordRaf cancels an in-flight midpoint before it fires
    let cancelledFired = false;
    const t2 = performance.now();
    ctrl.recordRaf(t2);
    ctrl.notifyActivity(t2, () => {
      cancelledFired = true;
    });
    ctrl.recordRaf(t2 + 16.67);
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(cancelledFired, false, "real rAF arrival must cancel stale pending midpoint");

    // Exceeding the 6.5 ms work budget skips midpoints cleanly
    for (let i = 0; i < 12; i++) ctrl.recordWork(10.0);
    const t3 = performance.now();
    ctrl.notifyActivity(t3, () => {
      assert.fail("over-budget midpoint should not fire");
    });
    assert.ok(ctrl.status().skippedOverBudget >= 1);

    // Pause & dispose clear state and release MessageChannel ports
    ctrl.pause();
    assert.equal(ctrl.status().boosting, false);
  } finally {
    ctrl.dispose();
  }
  assert.equal(ctrl.status().enabled, false);
  assert.equal(ctrl.wantsDesynchronized(), false);
});

test("Phase 4 ProMotion contracts: default off, iOS detection, desynchronized plumbing, and Reduced Motion guard", () => {
  assert.equal(GLASS_TELEMETRY_COUNTER.tier2ProMotionMidpoint, "tier2.proMotionMidpoint");
  assert.equal(getProMotionStatus().enabled, false);
  assert.equal(
    isIosWebKit("Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1", 5),
    true,
  );
  assert.equal(isIosWebKit("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/158.0.0.0", 0), false);

  const proSrc = readFileSync(path.join(srcDir, "engines/proMotion.ts"), "utf8");
  const hostSrc = readFileSync(path.join(srcDir, "engines/renderHost.ts"), "utf8");
  const workerSrc = readFileSync(path.join(srcDir, "engines/worker/renderWorker.ts"), "utf8");
  const stageSrc = readFileSync(path.join(srcDir, "controllers/stageController.ts"), "utf8");
  const containerSrc = readFileSync(path.join(srcDir, "controllers/containerController.ts"), "utf8");

  assert.match(proSrc, /new MessageChannel\(\)/, "proMotion must use MessageChannel for phase-locked midpoint landing");
  assert.match(proSrc, /addEventListener\("touchstart"/, "proMotion must pre-lift ProMotion on touchstart");
  assert.match(proSrc, /addEventListener\("pagehide"/, "proMotion must pause immediately on pagehide");
  assert.match(hostSrc, /desynchronized:\s*true/, "LocalRenderHost must support desynchronized 2D contexts");
  assert.match(workerSrc, /message\.desynchronized/, "renderWorker must forward desynchronized attach option");
  assert.match(stageSrc, /if \(!proMotion120Hz \|\| prefersReduced \|\| tier !== "svg-content"\) return;/, "GlassStage must guard ProMotion behind opt-in and reducedMotion");
  assert.match(containerSrc, /onProMotionMidpoint\(/, "GlassContainer must align fused unions on ProMotion midpoint ticks");
});
