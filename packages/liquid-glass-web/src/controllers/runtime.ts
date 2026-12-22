/* Effect, memo, and flush scheduler primitives for L2 controllers (no DOM). */

export type EffectCleanup = void | (() => void);

/** One `useEffect` call site: its last dependency list and the cleanup its body returned. */
export interface EffectSlot {
  deps: readonly unknown[] | undefined;
  cleanup: (() => void) | undefined;
}

export function effectSlot(): EffectSlot {
  return { deps: undefined, cleanup: undefined };
}

/** React's `areHookInputsEqual`, inverted: a missing or different-length list always counts as changed. */
export function depsChanged(prev: readonly unknown[] | undefined, next: readonly unknown[] | null): boolean {
  if (next === null || prev === undefined || prev.length !== next.length) return true;
  for (let i = 0; i < next.length; i++) {
    if (!Object.is(prev[i], next[i])) return true;
  }
  return false;
}

/** `[slot, deps, body]`: deps `null` runs the body on every commit, like an effect without a list. */
export type EffectEntry = readonly [EffectSlot, readonly unknown[] | null, () => EffectCleanup];

/** Runs one commit: cleanups of every changed effect first, then their bodies, in order. */
export function commitEffects(entries: readonly EffectEntry[]): void {
  const changed = entries.map(([slot, deps]) => depsChanged(slot.deps, deps));
  for (let i = 0; i < entries.length; i++) {
    if (!changed[i]) continue;
    const slot = entries[i][0];
    const cleanup = slot.cleanup;
    slot.cleanup = undefined;
    cleanup?.();
  }
  for (let i = 0; i < entries.length; i++) {
    if (!changed[i]) continue;
    const [slot, deps, body] = entries[i];
    slot.deps = deps ?? undefined;
    slot.cleanup = body() ?? undefined;
  }
}

/** Unmount: every cleanup, in declaration order. */
export function teardownEffects(slots: readonly EffectSlot[]): void {
  for (const slot of slots) {
    const cleanup = slot.cleanup;
    slot.cleanup = undefined;
    slot.deps = undefined;
    cleanup?.();
  }
}

/** One `useMemo` call site. */
export interface MemoSlot<T> {
  deps: readonly unknown[] | undefined;
  value: T | undefined;
}

export function memoSlot<T>(): MemoSlot<T> {
  return { deps: undefined, value: undefined };
}

/** Returns the cached value while `deps` stay `Object.is`-equal, like `useMemo`. */
export function memo<T>(slot: MemoSlot<T>, deps: readonly unknown[], factory: () => T): T {
  if (slot.deps === undefined || depsChanged(slot.deps, deps)) {
    slot.value = factory();
    slot.deps = deps;
  }
  return slot.value as T;
}

/** Coalesces internal state updates into a host flush or a single microtask, with re-entrancy guard. */
export function createScheduler(
  isDestroyed: () => boolean,
  runFlush: () => void,
  requestFlush?: () => void,
): { readonly invalidate: () => void; readonly flush: () => void } {
  let flushing = false;
  let pending = false;
  let microtaskQueued = false;

  const invalidate = () => {
    if (isDestroyed()) return;
    pending = true;
    if (requestFlush) {
      requestFlush();
      return;
    }
    if (microtaskQueued) return;
    microtaskQueued = true;
    queueMicrotask(() => {
      microtaskQueued = false;
      if (pending) flush();
    });
  };

  const flush = () => {
    if (isDestroyed()) return;
    if (flushing) {
      invalidate();
      return;
    }
    flushing = true;
    pending = false;
    try {
      runFlush();
    } finally {
      flushing = false;
    }
  };

  return { invalidate, flush };
}
