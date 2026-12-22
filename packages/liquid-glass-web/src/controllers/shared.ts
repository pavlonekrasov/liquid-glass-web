import { readNode, type GlassNodeSource } from "./contract.ts";

export const SVG_NS = "http://www.w3.org/2000/svg";
export const REDUCED_MOTION_STRENGTH = 0.5;

/** Ref-shaped view of a node source so controller bodies keep reading `ref.current`. */
export function nodeRef<T extends Element>(
  source: GlassNodeSource<T> | undefined,
): { readonly current: T | null } {
  return {
    get current() {
      return source === undefined ? null : readNode(source);
    },
  };
}

/** Listens once for window `pointerup` / `pointercancel` and returns a cleanup callback. */
export function bindPointerRelease(onRelease: () => void): () => void {
  window.addEventListener("pointerup", onRelease, { once: true });
  window.addEventListener("pointercancel", onRelease, { once: true });
  return () => {
    window.removeEventListener("pointerup", onRelease);
    window.removeEventListener("pointercancel", onRelease);
  };
}
