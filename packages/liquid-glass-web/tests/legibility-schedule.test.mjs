import assert from "node:assert/strict";
import test from "node:test";

import {
  createLegibilitySchedule,
  LEGIBILITY_SAMPLE_GAP_MS,
} from "../src/core/legibilitySchedule.ts";
import { sceneTexelAt } from "../src/engines/hicBridge.ts";

// A fake browser clock: frames every `frameMs`, timers at their due time, run in time order.
function fakeHost(frameMs = 16) {
  let now = 0;
  let nextId = 1;
  const timers = new Map();
  const frames = new Map();
  const host = {
    now: () => now,
    frame: (cb) => {
      const id = nextId++;
      frames.set(id, cb);
      return id;
    },
    cancelFrame: (id) => frames.delete(id),
    setTimer: (cb, ms) => {
      const id = nextId++;
      timers.set(id, { at: now + Math.max(0, ms), cb });
      return id;
    },
    clearTimer: (id) => timers.delete(id),
  };
  const advanceTo = (end) => {
    for (;;) {
      const nextFrame = (Math.floor(now / frameMs) + 1) * frameMs;
      let due = null;
      for (const [id, t] of timers) if (!due || t.at < due[1].at) due = [id, t];
      const step = Math.min(nextFrame, due ? due[1].at : Infinity);
      if (step > end) break;
      now = step;
      if (due && due[1].at === step) {
        timers.delete(due[0]);
        due[1].cb();
        continue;
      }
      const batch = [...frames.values()];
      frames.clear();
      for (const cb of batch) cb();
    }
    now = end;
  };
  return { host, advanceTo, get now() { return now; } };
}

test("the default legibility sampling gap is 120 ms", () => {
  assert.equal(LEGIBILITY_SAMPLE_GAP_MS, 120);
});

test("a lone request samples on the next frame", () => {
  const clock = fakeHost();
  const runs = [];
  const s = createLegibilitySchedule((done) => {
    runs.push(clock.now);
    done();
  }, 120, clock.host);
  s.request();
  clock.advanceTo(100);
  assert.deepEqual(runs, [16]);
});

test("a request on every scroll frame samples at most every 120 ms, then once more after the last", () => {
  const clock = fakeHost();
  const runs = [];
  const s = createLegibilitySchedule((done) => {
    runs.push(clock.now);
    done();
  }, 120, clock.host);
  let lastRequest = 0;
  for (let t = 0; t <= 1000; t += 16) {
    clock.advanceTo(t);
    s.request();
    lastRequest = t;
  }
  clock.advanceTo(1600);
  for (let i = 1; i < runs.length; i++) assert.ok(runs[i] - runs[i - 1] >= 120, `gap ${runs[i] - runs[i - 1]}`);
  const last = runs[runs.length - 1];
  assert.ok(last > lastRequest, "a sample after the last request");
  assert.ok(last <= lastRequest + 120 + 16, `trailing sample ${last - lastRequest} ms after the last request`);
  assert.ok(runs.length <= Math.ceil(1000 / 120) + 2, `${runs.length} samples in 1 s`);
});

test("a sample that finishes later (Tier 0 meter) holds requests for one more sample", () => {
  const clock = fakeHost();
  let pending = null;
  const s = createLegibilitySchedule((done) => {
    pending = done;
  }, 120, clock.host);
  s.request();
  clock.advanceTo(16);
  assert.ok(pending, "sample started");
  s.request();
  s.request();
  clock.advanceTo(40);
  const first = pending;
  pending = null;
  first();
  clock.advanceTo(130);
  assert.equal(pending, null, "no second sample before the gap (due 136)");
  clock.advanceTo(150);
  assert.ok(pending, "exactly one more sample after the gap");
  const second = pending;
  pending = null;
  second();
  clock.advanceTo(1000);
  assert.equal(pending, null, "nothing more without requests");
});

test("the gap counts from when a sample starts, so a late answer doesn't push the next one out", () => {
  const clock = fakeHost();
  const starts = [];
  let pending = null;
  const s = createLegibilitySchedule((done, startedAt) => {
    starts.push(startedAt);
    pending = done;
  }, 120, clock.host);
  s.request();
  clock.advanceTo(60);
  assert.deepEqual(starts, [16], "the sample is told when it started");
  pending();
  pending = null;
  s.request();
  clock.advanceTo(300);
  // From the start at 16: due at 136, first frame 144. (From the answer at 60 it would be 192.)
  assert.deepEqual(starts, [16, 144]);
});

test("confirmAt adds one sample at the dwell's end when nothing else asks for one", () => {
  const clock = fakeHost();
  const runs = [];
  let schedule = null;
  schedule = createLegibilitySchedule((done, startedAt) => {
    runs.push(startedAt);
    if (runs.length === 1) schedule.confirmAt(startedAt + 220);
    done();
  }, 120, clock.host);
  schedule.request();
  clock.advanceTo(1000);
  // Due at 16 + 220 = 236; the first frame after it is 240. Without confirmAt: no second sample.
  assert.deepEqual(runs, [16, 240]);
});

test("confirmAt never holds back a requested sample, and keeps the gap", () => {
  const clock = fakeHost();
  const runs = [];
  let schedule = null;
  schedule = createLegibilitySchedule((done, startedAt) => {
    runs.push(startedAt);
    // As the tab bar does: every sample while a candidate is pending asks for the dwell's end.
    if (startedAt < 236) schedule.confirmAt(16 + 220);
    done();
  }, 120, clock.host);
  let lastRequest = 0;
  for (let t = 0; t <= 300; t += 16) {
    clock.advanceTo(t);
    schedule.request();
    lastRequest = t;
  }
  clock.advanceTo(1000);
  assert.equal(runs[0], 16);
  assert.equal(runs[1], 144, "the gap sample is not pushed out to the dwell's end");
  // The dwell's end (236) falls inside the next gap (due 264), so the confirming sample is that one.
  assert.equal(runs[2], 272);
  for (let i = 1; i < runs.length; i++) assert.ok(runs[i] - runs[i - 1] >= 120, `gap ${runs[i] - runs[i - 1]}`);
  const last = runs[runs.length - 1];
  assert.ok(last > lastRequest && last <= lastRequest + 120 + 16, `trailing sample ${last - lastRequest} ms after the last request`);
});

test("a sample that starts before the confirm time doesn't count as the confirming one", () => {
  const clock = fakeHost();
  const runs = [];
  const s = createLegibilitySchedule((done, startedAt) => {
    runs.push(startedAt);
    done();
  }, 120, clock.host);
  s.request();
  clock.advanceTo(16);
  s.request();
  s.confirmAt(300);
  clock.advanceTo(400);
  assert.deepEqual(runs, [16, 144, 304]);
});

test("dispose cancels a pending frame or timer", () => {
  const clock = fakeHost();
  const runs = [];
  const s = createLegibilitySchedule((done) => {
    runs.push(clock.now);
    done();
  }, 120, clock.host);
  s.request();
  clock.advanceTo(20);
  s.request();
  s.dispose();
  clock.advanceTo(500);
  assert.deepEqual(runs, [16]);
});

test("sceneTexelAt reads the texel the Tier 0 shader samples (uv = x / w, 1 - y / h; rows bottom-up)", () => {
  // 1280 x 820 CSS px canvas at DPR 2, scene texture 2560 x 1640.
  assert.deepEqual(sceneTexelAt(0.25, 0.25, 1280, 820, 2560, 1640), [0, 1639]);
  assert.deepEqual(sceneTexelAt(640.2, 410.2, 1280, 820, 2560, 1640), [1280, 819]);
  assert.deepEqual(sceneTexelAt(1279.9, 819.9, 1280, 820, 2560, 1640), [2559, 0]);
  // Outside the canvas clamps to the edge texel.
  assert.deepEqual(sceneTexelAt(-5, 900, 1280, 820, 2560, 1640), [0, 0]);
});
