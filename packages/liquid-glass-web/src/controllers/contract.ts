/** Framework-free L2 controller interface shared across all glass primitives and controls. */
export interface GlassController<Options, Diagnostics = unknown> {
  /** Applies changed options (`Object.is` no-op per field; pass `undefined` to reset). */
  update(next: Partial<Options>): void;
  /** Releases GL surfaces, worker refs, observers, listeners, rAF, and timers. */
  destroy(): void;
  getDiagnostics(): Diagnostics;
  readonly el: HTMLElement | null;
}

/** Direct DOM element or lazy getter (e.g. React `ref.current`). */
export type GlassNodeSource<T extends Element> = T | null | (() => T | null);

export function readNode<T extends Element>(source: GlassNodeSource<T>): T | null {
  return typeof source === "function" ? source() : source;
}

export interface GlassControllerScheduling {
  /** Host flush trigger on internal state change (defaults to a microtask flush). */
  readonly requestFlush?: () => void;
}
