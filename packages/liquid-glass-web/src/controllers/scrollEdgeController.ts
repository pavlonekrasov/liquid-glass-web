import { clamp01 } from "../core/motion.ts";
import { readNode, type GlassController, type GlassControllerScheduling, type GlassNodeSource } from "./contract.ts";
import { commitEffects, effectSlot, teardownEffects } from "./runtime.ts";
import type { StageController } from "./stageController.ts";
import { readStageView, type StageView } from "./views.ts";

/** The node GlassScrollEdge renders, as a node or a getter. */
export interface ScrollEdgeNodes {
  /** The `<div class="lgw-scroll-edge lgw-scroll-edge--{position}">` with its bands and tint. */
  readonly root: GlassNodeSource<HTMLElement>;
}

/** What `createScrollEdgeController` takes, and what `update()` changes (GlassScrollEdge's props). */
export interface ScrollEdgeControllerOptions {
  /** Edge the effect sits on (default "bottom"). */
  readonly position?: "bottom" | "top";
  /** Band height in CSS pixels (default 112). */
  readonly height?: number;
  /** CSS color of the tonal fade behind the blur bands (default `var(--bg, #faf8f4)`). */
  readonly tintColor?: string;
  /** Keep the effect visible when scrolled all the way to the edge (default false). */
  readonly alwaysVisible?: boolean;
  /** Distance in px over which the effect fades near the scroll edge (default 72). */
  readonly fadeDistance?: number;
  /**
   * The element whose scroll the edge tracks. Default (undefined): the stage's
   * `[data-lgw-scroll-container="true"]`, else the document's first one, as GlassScrollEdge found
   * it; when that element doesn't overflow, the window. `null`: the window only.
   */
  readonly scrollHost?: HTMLElement | null;
  /** The stage as this render sees it (React: the `GlassStageContext` value). Default: the stage's last commit. */
  readonly stageView?: StageView;
}

/** Fixed for a scroll edge's whole life. */
export interface ScrollEdgeControllerHooks extends GlassControllerScheduling {
  /**
   * The host renders (React): it calls `render()` in its render phase, writes the snapshot's style
   * itself, and calls `update()` in its effect phase. Without it, the controller writes the root's
   * `height`, `--lgw-edge-tint` and `--lgw-edge-opacity` itself.
   */
  readonly hostRenders?: boolean;
}

/** What GlassScrollEdge derived while rendering: its root's style. */
export interface ScrollEdgeSnapshot {
  readonly position: "bottom" | "top";
  /** Band height in px, 112 for a missing or invalid `height`. */
  readonly height: number;
  readonly tintColor: string;
  /** 0 at the scroll edge, 1 a fade distance or more away. */
  readonly intensity: number;
  /** `--lgw-edge-opacity`: the intensity to 3 decimals. */
  readonly opacity: string;
}

export interface ScrollEdgeDiagnostics extends ScrollEdgeSnapshot {
  readonly alwaysVisible: boolean;
  /** The scroll host the live subscription found (null: the window, or alwaysVisible). */
  readonly scrollHost: HTMLElement | null;
  /** A subscription is live: window scroll and resize, the host's scroll, a ResizeObserver. */
  readonly listening: boolean;
}

export interface ScrollEdgeController extends GlassController<ScrollEdgeControllerOptions, ScrollEdgeDiagnostics> {
  /** Derives the snapshot for these options with no side effects (a host's render phase). */
  render(next?: Partial<ScrollEdgeControllerOptions>): ScrollEdgeSnapshot;
  /** Runs the effect's cleanup and keeps the state (React StrictMode); the next commit runs it again. */
  disconnect(): void;
}

const SCROLL_CONTAINER = '[data-lgw-scroll-container="true"]';

/**
 * Progressive blur at a scroll edge: measures how far the content is from the edge (the stage's
 * scroll container, or the window) on scroll, resize and layout changes, one rAF per burst, and
 * fades the edge out over the last `fadeDistance` px. The body of `GlassScrollEdge`, framework-free:
 * its state, its effect and that effect's dependency list are the same.
 */
export function createScrollEdgeController(
  nodes: ScrollEdgeNodes,
  stageController: StageController | null,
  options: ScrollEdgeControllerOptions,
  hooks: ScrollEdgeControllerHooks = {},
): ScrollEdgeController {
  const { hostRenders = false, requestFlush } = hooks;
  let input: ScrollEdgeControllerOptions = options;
  let destroyed = false;
  let flushing = false;
  let pending = false;
  let microtaskQueued = false;

  const edgeRef = {
    get current() {
      return readNode(nodes.root);
    },
  };

  // GlassScrollEdge's useState(alwaysVisible ? 1 : 0). The setter bails out like React's.
  let intensity = options.alwaysVisible ? 1 : 0;
  // What the live subscription resolved, for diagnostics.
  let liveHost: HTMLElement | null = null;
  let listening = false;

  const scrollEffect = effectSlot();

  const invalidate = () => {
    if (destroyed) return;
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
  const setIntensity = (next: number | ((prev: number) => number)) => {
    const value = typeof next === "function" ? next(intensity) : next;
    if (Object.is(intensity, value)) return;
    intensity = value;
    invalidate();
  };

  /** GlassScrollEdge's render: everything it derived from its props and its stage. */
  function derive(props: ScrollEdgeControllerOptions) {
    const {
      position = "bottom",
      height = 112,
      tintColor = "var(--bg, #faf8f4)",
      alwaysVisible = false,
      fadeDistance = 72,
      scrollHost,
    } = props;
    const stage = readStageView(stageController, props.stageView);

    const safeHeight = Number.isFinite(height) && height > 0 ? height : 112;
    const safeFadeDistance = Number.isFinite(fadeDistance) && fadeDistance > 0 ? fadeDistance : 72;

    return { position, safeHeight, tintColor, alwaysVisible, safeFadeDistance, scrollHost, stage };
  }

  type Derived = ReturnType<typeof derive>;

  /** GlassScrollEdge's effect, with its dependency list (and the explicit scroll host). */
  function commit(derived: Derived) {
    const { alwaysVisible, safeFadeDistance, position, scrollHost, stage } = derived;
    commitEffects([
      [
        scrollEffect,
        [alwaysVisible, safeFadeDistance, position, stage.tier, stage.layoutVersion, scrollHost],
        () => {
          if (alwaysVisible) {
            setIntensity(1);
            return;
          }

          const resolveScrollHost = (): HTMLElement | null =>
            scrollHost !== undefined
              ? scrollHost
              : (edgeRef.current?.closest(".lgw-stage")?.querySelector<HTMLElement>(SCROLL_CONTAINER) ??
                document.querySelector<HTMLElement>(SCROLL_CONTAINER));

          let raf = 0;
          const measure = () => {
            raf = 0;
            const host = resolveScrollHost();
            const useHost = Boolean(host && host.scrollHeight > host.clientHeight + 1);
            let remaining: number;
            if (useHost && host) {
              const scrollTop = host.scrollTop || 0;
              remaining =
                position === "bottom"
                  ? Math.max(0, host.scrollHeight - host.clientHeight - scrollTop)
                  : Math.max(0, scrollTop);
            } else {
              const doc = document.documentElement;
              const scrollTop = window.scrollY || doc.scrollTop || 0;
              remaining =
                position === "bottom"
                  ? Math.max(0, doc.scrollHeight - window.innerHeight - scrollTop)
                  : Math.max(0, scrollTop);
            }
            const next = remaining <= 4 ? 0 : clamp01((remaining - 4) / Math.max(16, safeFadeDistance));
            setIntensity((prev) => (Math.abs(prev - next) < 0.015 ? prev : next));
          };

          const schedule = () => {
            if (raf) return;
            raf = requestAnimationFrame(measure);
          };

          const host = resolveScrollHost();
          liveHost = host;
          listening = true;
          measure();
          window.addEventListener("scroll", schedule, { passive: true });
          host?.addEventListener("scroll", schedule, { passive: true });
          window.addEventListener("resize", schedule, { passive: true });
          const ro = new ResizeObserver(schedule);
          ro.observe(document.documentElement);
          if (host) {
            ro.observe(host);
            if (host.firstElementChild) ro.observe(host.firstElementChild);
          }

          return () => {
            cancelAnimationFrame(raf);
            window.removeEventListener("scroll", schedule);
            host?.removeEventListener("scroll", schedule);
            window.removeEventListener("resize", schedule);
            ro.disconnect();
            liveHost = null;
            listening = false;
          };
        },
      ],
    ]);
  }

  const snapshotOf = (d: Derived): ScrollEdgeSnapshot => ({
    position: d.position,
    height: d.safeHeight,
    tintColor: d.tintColor,
    intensity,
    opacity: intensity.toFixed(3),
  });

  /** A vanilla host's paint: the root's style as GlassScrollEdge rendered it. */
  function paint(derived: Derived) {
    const el = edgeRef.current;
    if (!el) return;
    const s = snapshotOf(derived);
    el.style.height = `${s.height}px`;
    el.style.setProperty("--lgw-edge-tint", s.tintColor);
    el.style.setProperty("--lgw-edge-opacity", s.opacity);
  }

  function flush() {
    if (destroyed) return;
    if (flushing) {
      invalidate();
      return;
    }
    flushing = true;
    pending = false;
    try {
      const derived = derive(input);
      commit(derived);
      if (!hostRenders) paint(derived);
    } finally {
      flushing = false;
    }
  }

  const disconnect = () => {
    teardownEffects([scrollEffect]);
  };

  const controller: ScrollEdgeController = {
    get el() {
      return edgeRef.current;
    },
    render(next = {}) {
      return snapshotOf(derive({ ...input, ...next }));
    },
    update(next) {
      if (destroyed) return;
      input = { ...input, ...next };
      flush();
    },
    disconnect,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      disconnect();
    },
    getDiagnostics() {
      const d = derive(input);
      return { ...snapshotOf(d), alwaysVisible: d.alwaysVisible, scrollHost: liveHost, listening };
    },
  };
  if (!hostRenders) flush();
  return controller;
}
