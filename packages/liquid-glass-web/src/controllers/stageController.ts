import type { AdaptiveLegibilityResult, LegibilityPolarity } from "../core/legibility.ts";
import {
  resolveGlassConfig,
  type GlassMaterialProps,
  type ResolvedGlassConfig,
} from "../core/presets.ts";
import {
  readGlassCapabilities,
  resolveEngineTier,
  type GlassCapabilities,
  type ResolvedGlassTier,
} from "../engines/capabilities.ts";
import { createHicGlassBridge, type HicGlassBridge } from "../engines/hicBridge.ts";
import { acquireProMotion120Hz } from "../engines/proMotion.ts";
import {
  readNode,
  type GlassController,
  type GlassControllerScheduling,
  type GlassNodeSource,
} from "./contract.ts";
import type {
  HicStageController,
  HicStageControllerOptions,
  HicStageNodes,
} from "./hicStageController.ts";
import { commitEffects, effectSlot, memo, memoSlot, teardownEffects } from "./runtime.ts";

/** What `createStageController` takes, and what `update()` changes (GlassStage's props). */
export interface StageControllerOptions extends GlassMaterialProps {
  /** Streams animated canvas backdrops (~30 Hz) into the Tier 0 scene. */
  readonly continuousScene?: boolean;
  /** Change it to refresh the Tier 0 scene texture right away. */
  readonly sceneKey?: string;
  /** Change it to make Tier 0 nodes re-measure (e.g. after moving chrome). */
  readonly layoutVersion?: number;
  /** Fixed full-viewport stage (default true) or in-flow. */
  readonly fullscreen?: boolean;
  /** False when the stage holds only chrome over the page (no scene children for Tier 0 to refract). */
  readonly hasScene?: boolean;
  /**
   * Opt-in iOS / iPadOS ProMotion 120 Hz pacing while glass moves or scrolls (default false).
   * Ignored off iOS WebKit and under `prefers-reduced-motion: reduce`, and auto-sleeps at rest.
   */
  readonly proMotion120Hz?: boolean;
  /** Called when the active tier changes. */
  readonly onTierChange?: (tier: ResolvedGlassTier) => void;
  /** Called when legibility (text polarity and scrim) updates. */
  readonly onLegibilityChange?: (legibility: AdaptiveLegibilityResult | null) => void;
}

/** Fixed for a stage's whole life. */
export interface StageControllerHooks extends GlassControllerScheduling {
  /** The stage's `<svg class="lgw-svg-host">`: where children put their filters (`createGlassController`). */
  readonly svgHost?: GlassNodeSource<SVGSVGElement>;
  /**
   * The Tier 0 canvas and its two drawable layers, for a host that lets the stage run HicStage
   * itself (vanilla, Web Components). React leaves it out: its `HicStage` component runs
   * `createHicStageController` at its own place in the tree.
   */
  readonly hic?: HicStageNodes;
  /**
   * The host renders (React): it calls `render()` in its render phase, then `update()` in its
   * effect phase, and `update()` commits what that render derived, as a component's effects see
   * their own render's state. The stage commits nothing until the first `update()`, so it can be
   * created while rendering: children read its bridge and morph groups in their first render.
   */
  readonly hostRenders?: boolean;
}

/** What GlassStage derived while rendering: the stage context, framework-free. */
export interface StageSnapshot {
  readonly tier: ResolvedGlassTier;
  readonly capabilities: GlassCapabilities;
  /** The stage's material: its own props, or the config a child synced (`syncStageConfig`). */
  readonly config: ResolvedGlassConfig;
  /**
   * The stage's own material: its props resolved, before any child's `syncStageConfig`. A child
   * that syncs its config resolves it from this, not from `config`: `config` is its own output
   * echoed back, and resolving on top of it never settles (a new object each round, and an rgba
   * tint's alpha compounding into `tintAlpha`).
   */
  readonly baseConfig: ResolvedGlassConfig;
  /** The Tier 0 bridge while the tier is `html-in-canvas`, else null. */
  readonly hicBridge: HicGlassBridge | null;
  readonly useHic: boolean;
  readonly reducedMotion: boolean;
  readonly legibility: AdaptiveLegibilityResult | null;
  readonly effectiveFg: LegibilityPolarity;
  /** `layoutVersion` plus the in-flow Tier 0 scroll ticks. */
  readonly layoutVersion: number;
  /** The stage element's `data-lgw-*` attributes, in GlassStage's order. */
  readonly attributes: {
    readonly "data-lgw-tier": ResolvedGlassTier;
    readonly "data-fg": LegibilityPolarity;
    readonly "data-adaptive-a11y": "true" | "false";
    readonly "data-hic-webgl": "true" | "false";
  };
  readonly reportLegibility: (res: AdaptiveLegibilityResult | null) => void;
  readonly registerMorphGroup: (containerId: string) => number;
  readonly requestChromePaint: () => void;
  readonly syncStageConfig: (next: ResolvedGlassConfig) => void;
  /** What HicStage calls when Tier 0 can't run here: the tier moves on to Tier 1 or 2. */
  readonly handleFallbackNeeded: () => void;
}

export interface StageDiagnostics extends StageSnapshot {
  readonly hicFailed: boolean;
  /** This stage holds a ProMotion 120 Hz reference now. */
  readonly proMotion: boolean;
}

export interface StageController extends GlassController<StageControllerOptions, StageDiagnostics> {
  /** The stage's Tier 0 bridge, for the stage's whole life (children read `hicBridge` to know if it's live). */
  readonly bridge: HicGlassBridge;
  /** The SVG host children bake their filters into, read now. */
  readonly svgHost: SVGSVGElement | null;
  /** Derives the snapshot for these options with no side effects (a host's render phase). */
  render(next?: Partial<StageControllerOptions>): StageSnapshot;
  /**
   * Runs every effect cleanup and keeps the state, as a host does that unmounts and may mount
   * again (React StrictMode, a custom element moved in the DOM). The next `update()` runs every
   * effect again. Dropping a disconnected stage leaks nothing.
   */
  disconnect(): void;
}

interface StageState {
  readonly capabilities: GlassCapabilities;
  readonly hicFailed: boolean;
  readonly legibility: AdaptiveLegibilityResult | null;
  readonly childConfigOverride: ResolvedGlassConfig | null;
  readonly scrollLayoutTick: number;
}

/**
 * Tier resolution, the Tier 0 bridge (and HicStage for hosts that pass `hic`), the SVG host,
 * legibility, morph groups and ProMotion for one stage. The body of `GlassStage`, framework-free:
 * its state, its memos and its five effects keep their order and dependency lists (see
 * `runtime.ts`), so the tier, the bridge legibility and ProMotion change exactly when they did.
 */
export function createStageController(
  host: GlassNodeSource<HTMLElement>,
  options: StageControllerOptions,
  hooks: StageControllerHooks = {},
): StageController {
  const { svgHost, hic, hostRenders = false, requestFlush } = hooks;
  let input: StageControllerOptions = options;
  let destroyed = false;
  let flushing = false;
  let pending = false;
  let microtaskQueued = false;

  const hicBridge = createHicGlassBridge();
  const morphMapRef: { current: Map<string, number> } = { current: new Map() };

  // What GlassStage kept in useState. `latest` takes every set at once (setters bail out on
  // Object.is, as React's do); `rendered` is what the last render saw, and what a commit uses.
  let latest: StageState = {
    capabilities: {
      htmlInCanvasWebGL: false,
      chromiumSvgBackdrop: false,
      reducedMotion: false,
      reducedTransparency: false,
      moreContrast: false,
      forcedColors: false,
    },
    hicFailed: false,
    legibility: null,
    childConfigOverride: null,
    scrollLayoutTick: 0,
  };
  let rendered = latest;
  let committed: { view: StageSnapshot; state: StageState } | null = null;

  const stageConfigMemo = memoSlot<ResolvedGlassConfig>();
  const tierMemo = memoSlot<ResolvedGlassTier>();
  const reportLegibilityMemo = memoSlot<StageSnapshot["reportLegibility"]>();
  const requestChromePaintMemo = memoSlot<() => void>();
  const attributesMemo = memoSlot<StageSnapshot["attributes"]>();
  const snapshotMemo = memoSlot<StageSnapshot>();
  const hicMountEffect = effectSlot();
  const hicUpdateEffect = effectSlot();
  const capabilitiesEffect = effectSlot();
  const tierChangeEffect = effectSlot();
  const proMotionEffect = effectSlot();
  const scrollEffect = effectSlot();
  const legibilityEffect = effectSlot();
  let hicController: HicStageController | null = null;
  let hicCreatedThisCommit = false;
  let latestHicInput: HicStageControllerOptions | null = null;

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
  const setState = <K extends keyof StageState>(
    key: K,
    next: (prev: StageState[K]) => StageState[K],
  ) => {
    const prev = latest[key];
    const value = next(prev);
    if (Object.is(prev, value)) return;
    latest = { ...latest, [key]: value };
    invalidate();
  };
  const setCapabilities = (next: GlassCapabilities) => setState("capabilities", () => next);
  const setHicFailed = (next: boolean) => setState("hicFailed", () => next);
  const setLegibility = (
    next: (prev: AdaptiveLegibilityResult | null) => AdaptiveLegibilityResult | null,
  ) => setState("legibility", next);
  const setChildConfigOverride = (
    next: (prev: ResolvedGlassConfig | null) => ResolvedGlassConfig | null,
  ) => setState("childConfigOverride", next);
  const setScrollLayoutTick = (next: (prev: number) => number) => setState("scrollLayoutTick", next);

  // GlassStage's useCallback([]) callbacks: one identity for the stage's life.
  const handleFallbackNeeded = () => {
    setHicFailed(true);
  };

  const registerMorphGroup = (containerId: string): number => {
    const map = morphMapRef.current;
    const existing = map.get(containerId);
    if (existing !== undefined) return existing;
    const nextGroup = Math.min(3, map.size + 1);
    map.set(containerId, nextGroup);
    return nextGroup;
  };

  const syncStageConfig = (next: ResolvedGlassConfig) => {
    setChildConfigOverride((prev) => (prev === next ? prev : next));
  };

  /** GlassStage's render: everything it derived from its props and state, with its memos. */
  function derive(props: StageControllerOptions, state: StageState): StageSnapshot {
    const {
      variant,
      shapeProfile,
      refraction,
      dispersion,
      frost,
      interactive,
      adaptiveContrast,
      motion,
      optics,
      onLegibilityChange,
    } = props;
    const engine = props.engine ?? "auto";
    const hasScene = props.hasScene ?? true;
    const layoutVersion = props.layoutVersion ?? 0;
    const { capabilities, hicFailed, legibility, childConfigOverride, scrollLayoutTick } = state;

    const motionPreset = motion?.preset;
    const motionResponse = motion?.response;
    const motionBounce = motion?.bounce;
    const motionElasticity = motion?.elasticity;
    const hasMotion =
      motionPreset !== undefined ||
      motionResponse !== undefined ||
      motionBounce !== undefined ||
      motionElasticity !== undefined;

    const stageConfig = memo(
      stageConfigMemo,
      [
        variant,
        shapeProfile,
        refraction,
        dispersion,
        frost,
        interactive,
        adaptiveContrast,
        engine,
        hasMotion,
        motionPreset,
        motionResponse,
        motionBounce,
        motionElasticity,
        optics,
      ],
      () =>
        resolveGlassConfig({
          variant,
          shapeProfile,
          refraction,
          dispersion,
          frost,
          interactive,
          adaptiveContrast,
          engine,
          ...(hasMotion
            ? {
                motion: {
                  preset: motionPreset,
                  response: motionResponse,
                  bounce: motionBounce,
                  elasticity: motionElasticity,
                },
              }
            : {}),
          optics,
        }),
    );

    // Explicit stage props win; otherwise children can sync config for Tier 0
    const hasExplicitStageStyle =
      variant !== undefined ||
      shapeProfile !== undefined ||
      refraction !== undefined ||
      dispersion !== undefined ||
      frost !== undefined ||
      interactive !== undefined ||
      adaptiveContrast !== undefined ||
      hasMotion ||
      optics !== undefined;

    const effectiveConfig = hasExplicitStageStyle ? stageConfig : (childConfigOverride ?? stageConfig);

    // Chrome-only stages (no scene children) cannot refract the page through HTML-in-canvas; skip
    // Tier 0 in auto mode so floating pills don't spin up a doomed WebGL2 context and 800 ms fallback.
    const hicDisabled = hicFailed || (engine === "auto" && !hasScene);
    const tier = memo(tierMemo, [engine, capabilities, hicDisabled], () =>
      resolveEngineTier(engine, capabilities, hicDisabled),
    );

    const reportLegibility = memo(
      reportLegibilityMemo,
      [onLegibilityChange],
      () => (next: AdaptiveLegibilityResult | null) => {
        setLegibility((prev) => {
          if (
            prev &&
            next &&
            prev.polarity === next.polarity &&
            Math.abs(prev.scrimAlpha - next.scrimAlpha) < 0.015 &&
            Math.abs(prev.worstContrast - next.worstContrast) < 0.2
          ) {
            return prev;
          }
          return next;
        });
        onLegibilityChange?.(next);
      },
    );

    const useHic = tier === "html-in-canvas";
    const activeBridge = useHic ? hicBridge : null;

    const effectiveLayoutVersion = layoutVersion + scrollLayoutTick;

    const requestChromePaint = memo(requestChromePaintMemo, [activeBridge], () => () => {
      activeBridge?.requestPaint();
    });

    const effectiveFg =
      effectiveConfig.adaptiveContrast && legibility
        ? legibility.polarity
        : effectiveConfig.foreground;

    const attributes = memo(
      attributesMemo,
      [tier, effectiveFg, effectiveConfig.adaptiveContrast, useHic],
      (): StageSnapshot["attributes"] => ({
        "data-lgw-tier": tier,
        "data-fg": effectiveFg,
        "data-adaptive-a11y": effectiveConfig.adaptiveContrast ? "true" : "false",
        "data-hic-webgl": useHic ? "true" : "false",
      }),
    );

    return memo(
      snapshotMemo,
      [
        tier,
        capabilities,
        effectiveConfig,
        stageConfig,
        activeBridge,
        legibility,
        effectiveFg,
        reportLegibility,
        requestChromePaint,
        effectiveLayoutVersion,
        attributes,
      ],
      () => ({
        tier,
        capabilities,
        config: effectiveConfig,
        baseConfig: stageConfig,
        hicBridge: activeBridge,
        useHic,
        reducedMotion: capabilities.reducedMotion,
        legibility,
        effectiveFg,
        layoutVersion: effectiveLayoutVersion,
        attributes,
        reportLegibility,
        registerMorphGroup,
        requestChromePaint,
        syncStageConfig,
        handleFallbackNeeded,
      }),
    );
  }

  /** GlassStage's effects, in its order, with its dependency lists. */
  function commit(props: StageControllerOptions, view: StageSnapshot) {
    const {
      tier,
      capabilities,
      config: effectiveConfig,
      hicBridge: activeBridge,
      useHic,
      legibility,
      effectiveFg,
    } = view;
    const { onTierChange, sceneKey } = props;
    const continuousScene = props.continuousScene ?? false;
    const fullscreen = props.fullscreen ?? true;
    const proMotion120Hz = props.proMotion120Hz ?? false;
    const hicInput: HicStageControllerOptions = {
      config: effectiveConfig,
      bridge: hicBridge,
      continuousScene,
      sceneKey,
      onFallbackNeeded: handleFallbackNeeded,
    };
    latestHicInput = hicInput;

    commitEffects([
      // HicStage, for hosts that pass `hic`: lazy-loaded so non-Tier-0 bundles never pull Tier 0 GLSL/WebGL2.
      [
        hicMountEffect,
        [useHic],
        () => {
          if (!useHic || !hic) return;
          let active = true;
          void import("./hicStageController.ts").then(({ createHicStageController }) => {
            if (!active || destroyed) return;
            const controller = createHicStageController(hic, latestHicInput ?? hicInput);
            hicController = controller;
            hicCreatedThisCommit = true;
          });
          return () => {
            active = false;
            hicController?.destroy();
            hicController = null;
          };
        },
      ],
      [
        hicUpdateEffect,
        null,
        () => {
          if (hicCreatedThisCommit) {
            hicCreatedThisCommit = false;
            return;
          }
          hicController?.update(hicInput);
        },
      ],
      [
        capabilitiesEffect,
        [],
        () => {
          const sync = () => setCapabilities(readGlassCapabilities());
          sync();
          const rm = window.matchMedia("(prefers-reduced-motion: reduce)");
          const rt = window.matchMedia("(prefers-reduced-transparency: reduce)");
          const hc = window.matchMedia("(prefers-contrast: more)");
          const fc = window.matchMedia("(forced-colors: active)");
          rm.addEventListener("change", sync);
          rt.addEventListener("change", sync);
          hc.addEventListener("change", sync);
          fc.addEventListener("change", sync);
          return () => {
            rm.removeEventListener("change", sync);
            rt.removeEventListener("change", sync);
            hc.removeEventListener("change", sync);
            fc.removeEventListener("change", sync);
          };
        },
      ],
      [
        tierChangeEffect,
        [tier, onTierChange],
        () => {
          onTierChange?.(tier);
        },
      ],
      [
        proMotionEffect,
        [proMotion120Hz, capabilities.reducedMotion, tier],
        () => {
          const prefersReduced =
            capabilities.reducedMotion ||
            (typeof window !== "undefined" &&
              window.matchMedia("(prefers-reduced-motion: reduce)").matches);
          if (!proMotion120Hz || prefersReduced || tier !== "svg-content") return;
          return acquireProMotion120Hz();
        },
      ],
      // Keep in-flow Tier 0 surfaces aligned while the page scrolls (skip when scrolled off-screen).
      [
        scrollEffect,
        [fullscreen, useHic],
        () => {
          if (fullscreen || !useHic) return;
          let raf = 0;
          const onScroll = () => {
            if (raf) return;
            raf = requestAnimationFrame(() => {
              raf = 0;
              const hostEl = readNode(host);
              if (hostEl) {
                const r = hostEl.getBoundingClientRect();
                if (r.height > 0 && (r.bottom <= 0 || r.top >= window.innerHeight)) return;
              }
              setScrollLayoutTick((t) => t + 1);
            });
          };
          window.addEventListener("scroll", onScroll, { passive: true });
          return () => {
            cancelAnimationFrame(raf);
            window.removeEventListener("scroll", onScroll);
          };
        },
      ],
      [
        legibilityEffect,
        [activeBridge, effectiveFg, effectiveConfig.adaptiveContrast, legibility],
        () => {
          if (!activeBridge) return;
          activeBridge.updateLegibility(
            effectiveFg === "dark",
            effectiveConfig.adaptiveContrast,
            legibility ? legibility.scrimRgb : [12, 16, 26],
            legibility ? legibility.scrimAlpha : 0,
          );
          activeBridge.requestPaint();
        },
      ],
    ]);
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
      // A rendering host already took the state in render(); everyone else renders here.
      if (!hostRenders) rendered = latest;
      const state = rendered;
      const view = derive(input, state);
      committed = { view, state };
      commit(input, view);
    } finally {
      flushing = false;
    }
  }

  const disconnect = () => {
    // A deleted React subtree cleans up parent first: the stage, then its HicStage.
    teardownEffects([
      capabilitiesEffect,
      tierChangeEffect,
      proMotionEffect,
      scrollEffect,
      legibilityEffect,
      hicMountEffect,
      hicUpdateEffect,
    ]);
    hicCreatedThisCommit = false;
  };

  const controller: StageController = {
    get el() {
      return readNode(host);
    },
    get svgHost() {
      return svgHost ? readNode(svgHost) : null;
    },
    bridge: hicBridge,
    render(next = {}) {
      rendered = latest;
      return derive({ ...input, ...next }, rendered);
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
      const { view, state } = committed ?? { view: derive(input, rendered), state: rendered };
      return {
        ...view,
        hicFailed: state.hicFailed,
        proMotion: proMotionEffect.cleanup !== undefined,
      };
    },
  };
  if (!hostRenders) flush();
  return controller;
}
