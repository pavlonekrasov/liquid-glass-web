/**
 * When the tab bar samples what is behind it. Each sample hit-tests 10 points (1-3.8 ms in Tier 2)
 * and, in Tier 0, reads them back from the GPU, so a sample on every scroll frame is wasted work:
 * the 220 ms polarity dwell decides when the text switches anyway.
 *
 * Glass-HQ/liquid-glass (MIT) spaces its backdrop readings 120 ms apart
 * (packages/liquid-glass/src/render/measure.ts, READBACK_GAP_MS). Same gap here, counted between
 * the moments samples start reading, plus one more sample after the last request, so the text
 * colour settles on where a scroll stopped rather than on a sample taken mid-scroll.
 *
 * A new text colour only commits once a sample at least the polarity dwell (220 ms) later agrees.
 * `confirmAt` makes sure that sample happens even when nothing else asks for one (a still
 * backdrop, a scroll that stopped), instead of waiting for the 420 ms interval. It never holds
 * back a requested sample.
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

/**
 * `request()` samples on the next frame, but no sooner than `gapMs` after the previous sample
 * started. `sample(done, startedAt)` may finish later (the Tier 0 meter answers a frame or two on);
 * requests that arrive meanwhile get one more sample after it. `confirmAt(t)` asks for a sample no
 * sooner than `t` (and no sooner than the gap); a sample that starts before `t` doesn't count.
 */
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
