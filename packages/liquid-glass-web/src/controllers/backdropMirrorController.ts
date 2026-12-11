import { detectChromiumSvgBackdrop } from "../engines/capabilities.ts";
import {
  attachMirror,
  type BackdropMirrorOptics,
  type BackdropMirrorState,
} from "../engines/backdropMirror.ts";
import { readNode, type GlassController, type GlassNodeSource } from "./contract.ts";
import { commitEffects, effectSlot, teardownEffects } from "./runtime.ts";

export interface BackdropMirrorControllerOptions {
  /** Whether this glass should refract the scene behind it now. */
  readonly eligible: boolean;
  readonly optics: BackdropMirrorOptics;
  /** Attach in Chromium too (`engine="gpu-scene"` / `"svg-content"`). Default false. */
  readonly allowOnChromium?: boolean;
}

export interface BackdropMirrorControllerHooks {
  /** Every state the mirror reports, as `useBackdropMirror`'s `setState` received it. */
  readonly onState?: (next: BackdropMirrorState) => void;
}

export type BackdropMirrorController = GlassController<
  BackdropMirrorControllerOptions,
  BackdropMirrorState
>;

/**
 * Gives Tier 2 glass (`svg-content`: Safari, every iOS browser, Firefox) real GPU
 * glass refraction of whatever sits behind it — automatic `.lgw-scene` DOM/CSS/SVG/media
 * AND opt-in `data-lgw-backdrop` media. Does nothing in Chromium (Tier 0/1).
 * The body of `useBackdropMirror`, framework-free.
 */
export function createBackdropMirrorController(
  target: GlassNodeSource<HTMLElement>,
  options: BackdropMirrorControllerOptions,
  hooks?: BackdropMirrorControllerHooks,
): BackdropMirrorController {
  let input: Required<BackdropMirrorControllerOptions> = { allowOnChromium: false, ...options };
  let state: BackdropMirrorState = {
    active: false,
    needsSvgFilter: false,
  };
  let destroyed = false;
  const setState = (next: BackdropMirrorState) => {
    state = next;
    hooks?.onState?.(next);
  };
  let handle: ReturnType<typeof attachMirror> | null = null;
  const attachEffect = effectSlot();
  const opticsEffect = effectSlot();

  const commit = () => {
    const { eligible, optics, allowOnChromium } = input;
    commitEffects([
      [
        attachEffect,
        [eligible, allowOnChromium],
        () => {
          const el = readNode(target);
          if (!el || !eligible || (!allowOnChromium && detectChromiumSvgBackdrop())) return;
          const attached = attachMirror(el, input.optics, setState);
          handle = attached;
          return () => {
            attached.detach();
            handle = null;
            setState({ active: false, needsSvgFilter: false });
          };
        },
      ],
      [
        opticsEffect,
        [optics],
        () => {
          handle?.updateOptics(optics);
        },
      ],
    ]);
  };
  commit();

  return {
    get el() {
      return readNode(target);
    },
    update(next) {
      if (destroyed) return;
      const merged = { ...input, ...next };
      input = { ...merged, allowOnChromium: merged.allowOnChromium ?? false };
      commit();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      teardownEffects([attachEffect, opticsEffect]);
    },
    getDiagnostics() {
      return input.eligible ? state : { active: false, needsSvgFilter: false };
    },
  };
}
