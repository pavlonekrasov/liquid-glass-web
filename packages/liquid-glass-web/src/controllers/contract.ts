/**
 * The contract every L2 controller keeps (Layer F, plan § 3.2). A controller is the body of a former
 * React hook, moved out of React so Web Components, Vue, Svelte and Angular can drive it directly.
 */
export interface GlassController<Options, Diagnostics = unknown> {
  /**
   * Applies changed options. Keys left out keep their value; pass `undefined` to reset one. Equal
   * values (by `Object.is`, field by field, as React compares a deps array) do no work. With a host
   * scheduler (`requestFlush`), this is also where pending internal changes run: `update({})`.
   */
  update(next: Partial<Options>): void;
  /** Releases everything it holds: GL surfaces, worker refs, observers, listeners, rAF and timers. */
  destroy(): void;
  /** What the matching React hook returns today (`useLiquidGlass().diag`, `useBackdropMirror()`). */
  getDiagnostics(): Diagnostics;
  /** The element it drives, read now: `null` while a host has it unmounted (a conditional loupe). */
  readonly el: HTMLElement | null;
}

/**
 * Where a controller finds a node: the node itself, or a getter read every time the old hook read
 * `ref.current` (a React ref, a Vue template ref, an Angular `ViewChild`). A getter lets one
 * controller follow an element its host mounts and unmounts, as the hooks did.
 */
export type GlassNodeSource<T extends Element> = T | null | (() => T | null);

export function readNode<T extends Element>(source: GlassNodeSource<T>): T | null {
  return typeof source === "function" ? source() : source;
}

/** What a controller calls when its internal state changed and it needs a flush. */
export interface GlassControllerScheduling {
  /**
   * Host scheduler. Called when internal state changes (a resize, a media query, the mirror's
   * state); the host must then call `update({})` from its own update phase. React passes a state
   * setter so the bake runs in the same effect phase as before. Default: a microtask flush.
   */
  readonly requestFlush?: () => void;
}
