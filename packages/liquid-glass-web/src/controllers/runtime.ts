/* ===========================================================================
   Effect bookkeeping for L2 controllers.

   The controllers are the bodies of the old React hooks, moved. To keep their timing and their
   no-op guarantees identical, they keep the hooks' shape: a "render" step derives values from the
   inputs and internal state, then a "commit" step runs effects whose dependency list changed. The
   rules are React's: dependencies compare with `Object.is`, every changed effect's cleanup runs
   before any changed effect's body, bodies run in declaration order, and teardown runs cleanups in
   declaration order. Nothing here touches the DOM.
   =========================================================================== */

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
