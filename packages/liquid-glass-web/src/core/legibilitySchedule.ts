/**
 * Rate-limits backdrop legibility sampling to 120 ms gaps + 1 trailing settle sample (matching
 * the 220 ms polarity dwell) and schedules `confirmAt` so still/stopped scrolls commit promptly.
 */

export const LEGIBILITY_SAMPLE_GAP_MS = 120;

export interface LegibilityScheduleHost {
  now: () => number;
  frame: (cb: () => void) => number;
  cancelFrame: (id: number) => void;
  setTimer: (cb: () => void, ms: number) => number;
  clearTimer: (id: number) => void;
}

const browserHost: LegibilityScheduleHost = {
  now: () => performance.now(),
  frame: (cb) => requestAnimationFrame(cb),
  cancelFrame: (id) => cancelAnimationFrame(id),
  setTimer: (cb, ms) => window.setTimeout(cb, ms),
  clearTimer: (id) => window.clearTimeout(id),
};

/** Schedules `sample(done, startedAt)` with `gapMs` spacing, trailing settle, and `confirmAt(t)`. */
export function createLegibilitySchedule(
  sample: (done: () => void, startedAt: number) => void,
  gapMs: number = LEGIBILITY_SAMPLE_GAP_MS,
  host: LegibilityScheduleHost = browserHost,
) {
  let frame = 0;
  let timer = 0;
  let armedFor = Number.POSITIVE_INFINITY;
  let busy = false;
  let disposed = false;
  let requested = false;
  let confirmDue = Number.POSITIVE_INFINITY;
  let last = Number.NEGATIVE_INFINITY;

  const disarm = () => {
    if (frame) host.cancelFrame(frame);
    if (timer) host.clearTimer(timer);
    frame = 0;
    timer = 0;
    armedFor = Number.POSITIVE_INFINITY;
  };

  // Schedule the next sample at the earliest time anything wants one, never sooner than the gap.
  const arm = () => {
    if (disposed || busy) return;
    const wanted = requested ? Number.NEGATIVE_INFINITY : confirmDue;
    if (wanted === Number.POSITIVE_INFINITY) return;
    const due = Math.max(wanted, last + gapMs);
    if (frame || timer) {
      if (armedFor <= due) return;
      disarm();
    }
    armedFor = due;
    const wait = due - host.now();
    if (wait > 0) {
      timer = host.setTimer(() => {
        timer = 0;
        frame = host.frame(run);
      }, wait);
    } else {
      frame = host.frame(run);
    }
  };

  const run = () => {
    frame = 0;
    armedFor = Number.POSITIVE_INFINITY;
    busy = true;
    last = host.now();
    requested = false;
    if (last >= confirmDue) confirmDue = Number.POSITIVE_INFINITY;
    let finished = false;
    sample(() => {
      if (finished) return;
      finished = true;
      busy = false;
      arm();
    }, last);
  };

  return {
    request() {
      requested = true;
      arm();
    },
    confirmAt(t: number) {
      confirmDue = Math.min(confirmDue, t);
      arm();
    },
    dispose() {
      disposed = true;
      disarm();
    },
  };
}
