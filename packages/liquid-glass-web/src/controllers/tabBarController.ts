import { animate, type AnimationPlaybackControls } from "motion";
import type { SRGB } from "../core/color.ts";
import { loupeCutoutMaskSvg } from "../core/overlay.ts";
import {
  DEFAULT_POLARITY_DWELL_MS,
  solveAdaptiveLegibility,
  stabilizePolarity,
  type AdaptiveLegibilityResult,
  type PolarityStabilityState,
} from "../core/legibility.ts";
import {
  blendSpringVelocity,
  clamp01,
  decayDragVelocity,
  GLASS_PHYSICS,
  glassDeformationForSize,
  projectMomentum,
  resolveGlassTransitionMode,
  rubberband,
  smoothDragVelocity,
  smoothstep,
  stepDragStretch,
  tapFlightBell,
  velocityStretch,
  type InteractionSource,
} from "../core/motion.ts";
import {
  buildClampTable,
  maxSpectralFactor,
  SPECTRAL_BANDS,
  spectralDelta,
} from "../core/optics.ts";
import {
  resolveGlassConfig,
  type GlassActivePillStyle,
  type GlassMaterialProps,
  type ResolvedGlassConfig,
} from "../core/presets.ts";
import { notifyBackdropMirrorsDirty } from "../engines/backdropMirror.ts";
import { createLegibilitySchedule } from "../core/legibilitySchedule.ts";
import {
  backdropSamplePoints,
  sampleBackdropBehind,
  type MeteredBackdrop,
} from "../engines/backdropSampler.ts";
import { paintTouchGlow } from "../engines/touchGlow.ts";
import type { ContainerController } from "./containerController.ts";
import {
  readNode,
  type GlassController,
  type GlassControllerScheduling,
  type GlassNodeSource,
} from "./contract.ts";
import {
  createGlassController,
  type GlassControllerOptions,
  type LiquidGlassController,
  type LiquidGlassDiagnostics,
} from "./glassController.ts";
import { commitEffects, effectSlot, memo, memoSlot, teardownEffects } from "./runtime.ts";
import type { StageController } from "./stageController.ts";
import { NO_CONTAINER_VIEW, NO_STAGE_VIEW, type ContainerView, type StageView } from "./views.ts";

const TAP_LOUPE_PEAK_NEAR = 0.62;
const TAP_LOUPE_PEAK_FAR = 0.78;
const HANDOFF_HI = 0.34;
/* How far a finger may drift before a tap becomes a drag: UIKit's long press allows 10 pt
   (UILongPressGestureRecognizer.allowableMovement). A mouse keeps the 4 px threshold. */
const TOUCH_SLOP_PX = 10;
const MOUSE_SLOP_PX = 4;
const HANDOFF_LO = 0.02;
const CUTOUT_W = 960;
const CUTOUT_H = 200;

function buildLoupeCutoutMask(loupeW: number, loupeH: number): string {
  const svg = loupeCutoutMaskSvg(CUTOUT_W, CUTOUT_H, loupeW, loupeH);
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

/** What the controller needs of a tab: its id (labels and icons are the host's to render). */
export interface TabBarItem {
  readonly id: string;
}

export type TabBarSize = "compact" | "icons" | "text";

/** The nodes GlassTabBar renders, as nodes or getters (the loupe and its ghost bar come and go). */
export interface TabBarNodes {
  /** `.lgw-tabbar-wrap`, the element everything is measured from. */
  readonly root: GlassNodeSource<HTMLElement>;
  /** `.lgw-glass-surface.lgw-tabbar` (role="tablist"), the bar's glass. */
  readonly bar: GlassNodeSource<HTMLElement>;
  /** The bar's `<span class="lgw-touch-glow">`. */
  readonly barGlow?: GlassNodeSource<HTMLElement>;
  /** `.lgw-tabbar__track`. Drags capture their pointer on it; the lifted loupe cuts itself out of it. */
  readonly track: GlassNodeSource<HTMLElement>;
  /** `.lgw-tabbar__thumb`, the pill at rest. */
  readonly thumb: GlassNodeSource<HTMLElement>;
  /** The tab buttons, in item order (read every time GlassTabBar read its tab refs). */
  readonly tabs: readonly (HTMLElement | null)[] | (() => readonly (HTMLElement | null)[]);
  /** `.lgw-glass-surface.lgw-loupe`, rendered only with the refracting loupe. */
  readonly loupe?: GlassNodeSource<HTMLElement>;
  /** The loupe's `<span class="lgw-touch-glow">`. */
  readonly loupeGlow?: GlassNodeSource<HTMLElement>;
  /** `.lgw-loupe__ghost-bar` inside the loupe's content clip (Tier 2 content path). */
  readonly ghostBar?: GlassNodeSource<HTMLElement>;
  /** The tab bar's own `<svg class="lgw-svg-host">`, used only with no stage. */
  readonly localSvg?: GlassNodeSource<SVGSVGElement>;
}

/** The stage as the tab bar reads it: what every child reads, plus what the tab bar writes back. */
export interface TabBarStageView extends StageView {
  readonly reportLegibility: (res: AdaptiveLegibilityResult | null) => void;
  readonly requestChromePaint: () => void;
  readonly syncStageConfig: (next: ResolvedGlassConfig) => void;
}

/** What a tab bar sees with no stage around it: the same values as `GlassStageContext`'s default. */
const NO_TABBAR_STAGE_VIEW: TabBarStageView = {
  ...NO_STAGE_VIEW,
  reportLegibility: () => {},
  requestChromePaint: () => {},
  syncStageConfig: () => {},
};

/** What the tab bar's `onDiagnostics` receives (GlassTabBar's `GlassTabBarDiagnostics`). */
export interface TabBarGlassDiagnostics {
  readonly bar: LiquidGlassDiagnostics | null;
  readonly loupe: LiquidGlassDiagnostics | null;
  readonly legibility: AdaptiveLegibilityResult | null;
}

/** What `createTabBarController` takes, and what `update()` changes (GlassTabBar's props). */
export interface TabBarControllerOptions extends GlassMaterialProps {
  readonly items: readonly TabBarItem[];
  readonly value: string;
  /** Asked for a tab's id on a click, an arrow key, Home/End, or the release of a drag. */
  readonly onChange?: (value: string) => void;
  readonly size?: TabBarSize;
  readonly activePill?: GlassActivePillStyle;
  /** Parks the lifted loupe between the first two tabs, for inspecting the optics. */
  readonly parkedLoupe?: boolean;
  readonly onDiagnostics?: (diag: TabBarGlassDiagnostics) => void;
  /** The stage as this render sees it (React: the `GlassStageContext` value). Default: the stage's last commit. */
  readonly stageView?: TabBarStageView;
  /**
   * The stage's own material, before any child synced its config (React: the stage's base config
   * context, null outside a stage). Default: the stage's last commit (`baseConfig`).
   */
  readonly stageBaseConfig?: ResolvedGlassConfig | null;
  /** The container as this render sees it (React: the `GlassContainerContext` value). Default: `container.view`. */
  readonly containerView?: ContainerView;
}

/** Fixed for a tab bar's whole life. */
export interface TabBarControllerHooks extends GlassControllerScheduling {
  /** Stable id of this tab bar on the Tier 0 bridge and in the union (React passes `useId()`). */
  readonly instanceId?: string;
  /** Stable seed for the bar's filter id (React passes `useId()`). */
  readonly barIdBase?: string;
  /** Stable seed for the loupe's filter id (React passes `useId()`). */
  readonly loupeIdBase?: string;
  /**
   * The host renders (React): it calls `render()` in its render phase, `layout()` in its layout
   * effects and `update()` in its effect phase. Without it, a flush renders and commits at once.
   */
  readonly hostRenders?: boolean;
}

/** What GlassTabBar derived while rendering, for the host's markup. */
export interface TabBarSnapshot {
  readonly config: ResolvedGlassConfig;
  /** The selected tab (`value`'s index, 0 when no item matches). */
  readonly activeIndex: number;
  /** The tab drawn active: the scrub preview while dragging, else the selected tab. */
  readonly shownIndex: number;
  /** A drag past the slop is in progress (`is-scrubbing`). */
  readonly scrubbing: boolean;
  /** The loupe is lifted (`is-lifted`). */
  readonly loupeLifted: boolean;
  /** `activePill` is the refracting loupe: the host renders the loupe. */
  readonly isRefractingLoupe: boolean;
  /** `activePill` is solid: the shown tab is `is-inverted`. */
  readonly isSolidPill: boolean;
  /** Tier 0 draws the bar and the loupe (both go to the stage's bridge). */
  readonly useHic: boolean;
  readonly frostOnly: boolean;
  /** Tier 2 content path: the host renders the scrim and the ghost bar inside the loupe (`is-aave-content`). */
  readonly useContentPath: boolean;
  /** The legibility the scrim follows: the tab bar's own sample, else the stage's. */
  readonly legibility: AdaptiveLegibilityResult | null;
}

/** A pointer event, from a DOM `PointerEvent` or a framework's event. */
export interface TabBarPointer {
  readonly clientX: number;
  readonly clientY: number;
  readonly pointerId: number;
  /** Required on `pointerDown` (only the primary button presses). */
  readonly button?: number;
  /** "mouse" drags past 4 px; anything else past 10 px. */
  readonly pointerType?: string;
}

export interface TabBarDiagnostics extends TabBarSnapshot, TabBarGlassDiagnostics {
  readonly pressed: boolean;
  /** Loupe centre in px from the wrap's left edge. */
  readonly loupeCx: number;
  readonly lift: number;
  readonly stretchX: number;
  readonly stretchY: number;
  readonly pressGain: number;
  readonly barLeanX: number;
}

export interface TabBarController extends GlassController<TabBarControllerOptions, TabBarDiagnostics> {
  /** Derives the snapshot for these options with no side effects (a host's render phase). */
  render(next?: Partial<TabBarControllerOptions>): TabBarSnapshot;
  /** GlassTabBar's layout effect: snaps the indicators when the layout changes, and paints them. */
  layout(next?: Partial<TabBarControllerOptions>): void;
  keyDown(e: { readonly key: string; preventDefault(): void }): void;
  pointerDown(e: TabBarPointer): void;
  pointerMove(e: TabBarPointer): void;
  pointerUp(e: TabBarPointer): void;
  pointerCancel(e: TabBarPointer): void;
  /** A tab button was clicked. */
  tabClick(index: number): void;
  /** Runs every effect cleanup and keeps the state (React StrictMode); the next commit runs them again. */
  disconnect(): void;
}

interface TabBarState {
  readonly barPressed: boolean;
  readonly scrubbing: boolean;
  readonly previewTab: number | null;
  readonly localLegibility: AdaptiveLegibilityResult | null;
  readonly barDiag: LiquidGlassDiagnostics | null;
  readonly loupeDiag: LiquidGlassDiagnostics | null;
}

let nextTabBarSeq = 1;

/**
 * Glass tab bar: the bar and loupe bakes (two `createGlassController`s), the legibility schedule,
 * keyboard and click selection, press-and-bloom, scrubbing with velocity stretch and rubber-band
 * lean, the tap flight, the Tier 2 ghost bar and loupe cutout, backdrop mirror notifications, the
 * Tier 0 bridge and the container union. The body of `GlassTabBar`, framework-free: its state,
 * callbacks and effects keep their order and dependency lists, and the springs are the same, from
 * vanilla `motion`.
 */
export function createTabBarController(
  nodes: TabBarNodes,
  stageController: StageController | null,
  containerController: ContainerController | null,
  options: TabBarControllerOptions,
  hooks: TabBarControllerHooks = {},
): TabBarController {
  const {
    instanceId = `lgwtb${nextTabBarSeq++}`,
    barIdBase,
    loupeIdBase,
    hostRenders = false,
    requestFlush,
  } = hooks;
  let input: TabBarControllerOptions = options;
  let destroyed = false;
  let flushing = false;
  let pending = false;
  let microtaskQueued = false;

  const node = <T extends Element>(source: GlassNodeSource<T> | undefined) => ({
    get current() {
      return source === undefined ? null : readNode(source);
    },
  });
  const wrapRef = node(nodes.root);
  const pillRef = node(nodes.bar);
  const barGlowRef = node(nodes.barGlow);
  const loupeRef = node(nodes.loupe);
  const loupeGlowRef = node(nodes.loupeGlow);
  const ghostBarRef = node(nodes.ghostBar);
  const trackRef = node(nodes.track);
  const restThumbRef = node(nodes.thumb);
  const localSvgRef = node(nodes.localSvg);
  const tabRefs = {
    get current(): readonly (HTMLElement | null)[] {
      return typeof nodes.tabs === "function" ? nodes.tabs() : nodes.tabs;
    },
  };
  // useLiquidGlass's svgHost: the stage's SVG host, or the tab bar's own.
  const svgHost = () => (stageController ? stageController.svgHost : localSvgRef.current);

  const indexOf = (items: readonly TabBarItem[], value: string) =>
    Math.max(
      0,
      items.findIndex((item) => item.id === value),
    );

  // GlassTabBar's useState (pressed, scrubbing, preview, legibility) and its two useLiquidGlass
  // diags. Setters bail out on Object.is, as React's do; `rendered` is what the last render saw,
  // and what a commit uses.
  let latest: TabBarState = {
    barPressed: false,
    scrubbing: false,
    previewTab: null,
    localLegibility: null,
    barDiag: null,
    loupeDiag: null,
  };
  let rendered = latest;

  const polarityStateRef: { current: PolarityStabilityState } = {
    current: {
      committed: null,
      candidate: null,
      candidateSince: null,
    },
  };

  const live = {
    current: {
      cx: 0,
      vx: 0,
      lastCxTime: 0,
      barLeanX: 0,
      w: 84,
      h: 50,
      trackLeft: 6,
      lift: 0,
      stretchX: 1,
      stretchY: 1,
      pressGain: 1,
      touchX: 0,
      touchY: 0,
      touchGlow: 0,
    },
  };

  const anims: { current: AnimationPlaybackControls[] } = { current: [] };
  const flyingRef = { current: false };
  const barGlowAnim: { current: AnimationPlaybackControls | null } = { current: null };
  const dragStretchRafRef = { current: 0 };
  const dragStretchLastRef = { current: 0 };
  const releaseVelocityRef = { current: 0 };
  const wasLiftedRef = { current: false };
  const liftedByDragOrParkRef = { current: false };
  const lastSourceRef: { current: InteractionSource } = { current: "pointer" };

  const scrubRef = {
    current: {
      active: false,
      pointerId: -1,
      startX: 0,
      grabOffsetX: 0,
      /** Gap between pill and finger when a drag starts; springs to 0 so the pill glides to the finger. */
      catchUpX: 0,
      moved: false,
      lastX: 0,
      lastTime: 0,
      vxPxPerSec: 0,
      targetIdx: indexOf(options.items, options.value),
    },
  };

  const cutoutMaskCacheRef: { current: { key: string; url: string } } = { current: { key: "", url: "" } };
  const lastLoupeMirrorSigRef = { current: "" };
  const scrubCleanupRef: { current: (() => void) | null } = { current: null };

  const configMemo = memoSlot<ResolvedGlassConfig>();
  const pillDeformMemo = memoSlot<ReturnType<typeof glassDeformationForSize>>();
  const runLegibilitySampleMemo = memoSlot<(metered?: MeteredBackdrop, at?: number) => number | null>();
  const hicDiagnosticsMemo = memoSlot<{ bar: LiquidGlassDiagnostics; loupe: LiquidGlassDiagnostics } | null>();
  const measureTabMemo = memoSlot<(idx: number) => { cx: number; w: number; h: number; trackLeft: number } | null>();
  const paintIndicatorsMemo = memoSlot<() => void>();
  const stopDragStretchMemo = memoSlot<() => void>();
  const stopAnimsMemo = memoSlot<() => void>();
  const animateBarTouchGlowMemo = memoSlot<(target: number) => void>();
  const springToTargetMemo =
    memoSlot<
      (
        targetCx: number,
        targetW: number,
        targetH: number,
        trackLeft: number,
        lifted: boolean,
        instant?: boolean,
        releaseVelocity?: number,
      ) => void
    >();
  const syncIndicatorsMemo = memoSlot<(instant: boolean) => void>();
  const nearestTabIndexMemo = memoSlot<(localCx: number) => number>();

  const layoutEffect = effectSlot();
  const syncConfigEffect = effectSlot();
  const barGlassMountEffect = effectSlot();
  const barGlassUpdateEffect = effectSlot();
  const loupeGlassMountEffect = effectSlot();
  const loupeGlassUpdateEffect = effectSlot();
  const polarityEffect = effectSlot();
  const legibilityEffect = effectSlot();
  const diagnosticsEffect = effectSlot();
  const hicListenEffect = effectSlot();
  const contentPaintEffect = effectSlot();
  const hicPaintEffect = effectSlot();
  const unmountEffect = effectSlot();
  const syncEffect = effectSlot();
  const syncRefEffect = effectSlot();
  const unionEffect = effectSlot();
  const resizeEffect = effectSlot();
  const chromePaintEffect = effectSlot();
  let barGlass: LiquidGlassController | null = null;
  let loupeGlass: LiquidGlassController | null = null;
  let barGlassCreatedThisCommit = false;
  let loupeGlassCreatedThisCommit = false;
  const syncIndicatorsRef: { current: (instant: boolean) => void } = { current: () => {} };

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
  const setState = <K extends keyof TabBarState>(key: K, next: TabBarState[K]) => {
    if (Object.is(latest[key], next)) return;
    latest = { ...latest, [key]: next };
    invalidate();
  };
  const setBarPressed = (next: boolean) => setState("barPressed", next);
  const setScrubbing = (next: boolean) => setState("scrubbing", next);
  const setPreviewTab = (next: number | null) => setState("previewTab", next);
  const setLocalLegibility = (
    update: (prev: AdaptiveLegibilityResult | null) => AdaptiveLegibilityResult | null,
  ) => setState("localLegibility", update(latest.localLegibility));
  const setBarDiag = (next: LiquidGlassDiagnostics | null) => setState("barDiag", next);
  const setLoupeDiag = (next: LiquidGlassDiagnostics | null) => setState("loupeDiag", next);

  /** GlassTabBar's render: everything it derived from its props, its stage and its container. */
  function derive(props: TabBarControllerOptions, state: TabBarState) {
    const {
      items,
      value,
      onChange,
      size = "compact",
      variant,
      shapeProfile,
      refraction,
      dispersion,
      frost,
      interactive,
      adaptiveContrast,
      engine,
      motion,
      optics,
      activePill,
      parkedLoupe = false,
      onDiagnostics,
    } = props;
    const stage: TabBarStageView = props.stageView ?? stageController?.getDiagnostics() ?? NO_TABBAR_STAGE_VIEW;
    const container: ContainerView = props.containerView ?? containerController?.view ?? NO_CONTAINER_VIEW;
    const { barPressed, scrubbing, previewTab, localLegibility, barDiag, loupeDiag } = state;

    const activeIdx = indexOf(items, value);

    // Resolve from the stage's own material, not `stage.config`: the stage hands the config synced
    // below back as `stage.config`, and resolving on top of that never settles (a new object every
    // round, and an rgba tint's alpha compounding). Outside a stage, the default context config.
    const baseConfig =
      (props.stageBaseConfig !== undefined
        ? props.stageBaseConfig
        : (stageController?.getDiagnostics().baseConfig ?? null)) ?? stage.config;
    const config = memo(
      configMemo,
      [
        variant,
        shapeProfile,
        refraction,
        dispersion,
        frost,
        interactive,
        adaptiveContrast,
        engine,
        motion,
        optics,
        activePill,
        baseConfig,
      ],
      () => {
        const mergedOptics = activePill ? { ...optics, activePill } : optics;
        return resolveGlassConfig(
          {
            variant,
            shapeProfile,
            refraction,
            dispersion,
            frost,
            interactive,
            adaptiveContrast,
            engine,
            motion,
            optics: mergedOptics,
          },
          baseConfig,
        );
      },
    );

    const { syncStageConfig } = stage;

    const useHic = Boolean(stage.hicBridge);
    const frostOnly = stage.tier === "frost" || config.engine === "frost";
    const isRefractingLoupe = config.activePill === "refracting-loupe";
    const isSolidPill = config.activePill === "solid";
    const loupeLifted = isRefractingLoupe && (scrubbing || barPressed || parkedLoupe);
    const useContentPath =
      !useHic &&
      !frostOnly &&
      isRefractingLoupe &&
      (stage.tier === "svg-content" || config.engine === "svg-content" || config.engine === "gpu-scene");

    const pillDeform = memo(pillDeformMemo, [config.pressCompression], () =>
      glassDeformationForSize(84, 50, config.pressCompression),
    );

    const activeLegibility = localLegibility ?? stage.legibility;
    const activeContentInk: "light" | "dark" =
      config.adaptiveContrast && activeLegibility ? activeLegibility.polarity : config.foreground;

    // Every option, every commit, as each useLiquidGlass passed them.
    const barGlassInput: GlassControllerOptions = {
      config,
      svgHost,
      role: "surface",
      scaleMultiplier: undefined,
      contentPath: undefined,
      contentInk: undefined,
      mirrorBackdrop: undefined,
      frostOnly,
      blurOverride: undefined,
      tintAlphaOverride: undefined,
      enabled: !useHic,
    };
    const loupeGlassInput: GlassControllerOptions = {
      config,
      svgHost,
      role: "loupe",
      scaleMultiplier: 1.0,
      contentPath: useContentPath,
      contentInk: activeContentInk,
      mirrorBackdrop: useContentPath,
      frostOnly,
      // The loupe sits on the frosted bar. On the SVG path it refracts that frost; the content path
      // mirrors the page under the bar, so it applies the bar's frost itself.
      blurOverride: useContentPath ? config.blur : 0,
      tintAlphaOverride: useContentPath
        ? Math.min(0.22, config.tintAlpha * 0.65)
        : Math.min(0.04, config.tintAlpha * 0.25),
      enabled: !useHic && isRefractingLoupe,
    };

    const {
      reportLegibility,
      layoutVersion: stageLayoutVersion,
      requestChromePaint,
      hicBridge,
    } = stage;

    // Legibility sampler, skipped while scrubbing or animating. `at` is when the sample read the
    // backdrop. Returns when a confirming sample is due if a new text colour is waiting on the dwell.
    const runLegibilitySample = memo(
      runLegibilitySampleMemo,
      [
        config.adaptiveContrast,
        config.foreground,
        config.tintAlpha,
        config.tintColor,
        reportLegibility,
      ],
      () => (
        metered?: MeteredBackdrop,
        at: number = performance.now(),
      ): number | null => {
        if (flyingRef.current) return null;
        const barEl = pillRef.current;
        if (!barEl) return null;
        const { polaritySamples, contrastSamples } = sampleBackdropBehind(
          barEl,
          wrapRef.current,
          metered,
        );
        if (contrastSamples.length === 0) return null;

        const baseTintRgb: SRGB = [config.tintColor.r, config.tintColor.g, config.tintColor.b];
        const prevPol = polarityStateRef.current.committed ?? config.foreground;
        const solved = solveAdaptiveLegibility(contrastSamples, {
          baseTintAlpha: config.tintAlpha,
          baseTintRgb,
          polaritySamples,
          previousPolarity: prevPol,
          forcedPolarity: config.adaptiveContrast ? undefined : config.foreground,
        });

        let nextRes = solved;
        let confirmAt: number | null = null;
        if (config.adaptiveContrast) {
          const obs = stabilizePolarity(
            polarityStateRef.current,
            solved.polarity,
            at,
            DEFAULT_POLARITY_DWELL_MS,
          );
          polarityStateRef.current = obs.state;
          if (obs.state.candidateSince !== null) {
            confirmAt = obs.state.candidateSince + DEFAULT_POLARITY_DWELL_MS;
          }
          const committed = obs.state.committed ?? prevPol;
          if (committed !== solved.polarity) {
            nextRes = solveAdaptiveLegibility(contrastSamples, {
              baseTintAlpha: config.tintAlpha,
              baseTintRgb: committed === "light" ? [12, 16, 26] : [250, 251, 254],
              polaritySamples,
              forcedPolarity: committed,
            });
          }
        }

        setLocalLegibility((prev) =>
          prev &&
          prev.polarity === nextRes.polarity &&
          Math.abs(prev.scrimAlpha - nextRes.scrimAlpha) < 0.015 &&
          Math.abs(prev.worstContrast - nextRes.worstContrast) < 0.2
            ? prev
            : nextRes,
        );
        reportLegibility(nextRes);
        return confirmAt;
      },
    );

    const hicDiagnostics = memo(
      hicDiagnosticsMemo,
      [useHic, size, config],
      (): {
        bar: LiquidGlassDiagnostics;
        loupe: LiquidGlassDiagnostics;
      } | null => {
        if (!useHic) return null;
        const dprVal = typeof window !== "undefined" ? Math.min(3, window.devicePixelRatio || 1) : 2;
        const barR = size === "text" ? 27 : size === "icons" ? 28 : 30;
        const loupeR = size === "text" ? 29 : size === "icons" ? 30 : 33;
        const barStats = buildClampTable({
          profile: config.profile,
          bezel: Math.min(config.bezel, barR),
          thickness: config.thickness,
          ior: config.ior,
          minJacobian: config.minJacobian,
          maxMultiplier:
            Math.max(1, config.strength) *
            (config.pressCompression ? GLASS_PHYSICS.pressOpticalGain : 1),
        });
        const blueFactor = config.loupeDispersion > 0.01 ? maxSpectralFactor(config.loupeDispersion) : 1;
        const loupeStats = buildClampTable({
          profile: config.profile,
          bezel: Math.min(config.loupeBezel, loupeR),
          thickness: config.loupeThickness,
          ior: config.ior,
          minJacobian: config.minJacobian,
          maxMultiplier:
            Math.max(1, config.loupeStrength) *
            (config.pressCompression ? GLASS_PHYSICS.pressOpticalGain : 1) *
            blueFactor,
        });
        const delta = spectralDelta(config.loupeDispersion);
        const totalSpan = SPECTRAL_BANDS[SPECTRAL_BANDS.length - 1].offset - SPECTRAL_BANDS[0].offset;
        const spreadPx = loupeStats.dMax * Math.max(0, config.loupeStrength) * totalSpan * delta;
        return {
          bar: {
            engine: "html-in-canvas",
            dpr: dprVal,
            width: 354,
            height: barR * 2,
            radius: barR,
            bezel: Math.min(config.bezel, barR),
            dMax: barStats.dMax,
            rawMinJacobian: barStats.rawMinJacobian,
            clampedMinJacobian: barStats.clampedMinJacobian,
            foldClamped: barStats.folded,
            scale: 2 * barStats.dMax * config.strength,
            spectralSpreadPx: 0,
            bakeMs: 0,
          },
          loupe: {
            engine: "html-in-canvas",
            dpr: dprVal,
            width: size === "icons" ? 72 : 96,
            height: loupeR * 2,
            radius: loupeR,
            bezel: Math.min(config.loupeBezel, loupeR),
            dMax: loupeStats.dMax,
            rawMinJacobian: loupeStats.rawMinJacobian,
            clampedMinJacobian: loupeStats.clampedMinJacobian,
            foldClamped: loupeStats.folded,
            scale: 2 * loupeStats.dMax * config.loupeStrength,
            spectralSpreadPx: spreadPx,
            bakeMs: 0,
          },
        };
      },
    );

    const { registerUnionElement, notifyUnionMove } = container;

    const measureTab = memo(measureTabMemo, [], () => (idx: number) => {
      const btn = tabRefs.current[idx];
      const wrap = wrapRef.current;
      const track = trackRef.current;
      if (!btn || !wrap || !track) return null;
      const wrapRect = wrap.getBoundingClientRect();
      const btnRect = btn.getBoundingClientRect();
      const trackRect = track.getBoundingClientRect();
      const lean = live.current.barLeanX;
      return {
        cx: btnRect.left - lean - wrapRect.left + btnRect.width / 2,
        w: btn.offsetWidth,
        h: btn.offsetHeight,
        trackLeft: trackRect.left - lean - wrapRect.left,
      };
    });

    const paintIndicators = memo(
      paintIndicatorsMemo,
      [
        config.interactive,
        container.mergeRadius,
        container.morphGroup,
        instanceId,
        isRefractingLoupe,
        notifyUnionMove,
        pillDeform.touchGlowRadius,
        requestChromePaint,
        stage.hicBridge,
        stage.reducedMotion,
        useContentPath,
      ],
      () => () => {
        const {
          cx,
          barLeanX,
          w,
          h,
          trackLeft,
          lift,
          stretchX,
          stretchY,
          pressGain,
          touchX,
          touchY,
          touchGlow,
        } = live.current;

        const loupe = loupeRef.current;
        const pill = pillRef.current;
        const loupeW = loupe?.offsetWidth || 96;
        const loupeH = loupe?.offsetHeight || 66;
        const barW = pill?.offsetWidth || 354;
        const barH = pill?.offsetHeight || 62;

        if (pill) {
          const leanActive = Math.abs(barLeanX) >= 0.02;
          const nextTransform = leanActive ? `translate3d(${barLeanX.toFixed(2)}px, 0, 0)` : "";
          if (pill.style.transform !== nextTransform) {
            pill.style.transform = nextTransform;
            if (stage.hicBridge) requestChromePaint();
            else notifyUnionMove();
          }
        }

        const restSx = w / loupeW;
        const restSy = h / loupeH;
        const safeLift = Math.max(-0.08, lift);
        const sx = (restSx + (1 - restSx) * safeLift) * stretchX;
        const sy = (restSy + (1 - restSy) * safeLift) * stretchY;

        const loupeOpacity = stage.reducedMotion
          ? lift > 0.5
            ? 1
            : 0
          : smoothstep(HANDOFF_LO, HANDOFF_HI * 0.85, lift);
        const thumbOpacity = stage.reducedMotion
          ? lift > 0.5
            ? 0
            : 1
          : 1 - smoothstep(0, HANDOFF_HI, lift);

        if (loupe) {
          loupe.style.transform = `translate3d(${(cx + barLeanX).toFixed(2)}px, 0, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
          loupe.style.opacity = loupeOpacity.toFixed(3);
          if (useContentPath) {
            const sig =
              loupeOpacity > 0.01
                ? `${(cx + barLeanX).toFixed(2)},${sx.toFixed(4)},${sy.toFixed(4)},1`
                : "0";
            if (sig !== lastLoupeMirrorSigRef.current) {
              lastLoupeMirrorSigRef.current = sig;
              notifyBackdropMirrorsDirty();
            }
          }
        }

        const ghostBar = ghostBarRef.current;
        if (ghostBar && useContentPath) {
          ghostBar.style.width = `${barW}px`;
          ghostBar.style.height = `${barH}px`;
          const lx = loupe?.clientLeft ?? 0;
          const ly = loupe?.clientTop ?? 0;
          const offsetX = -(cx - loupeW / 2) - lx;
          const offsetY = (loupeH - barH) / 2 - ly;
          ghostBar.style.marginLeft = `${offsetX.toFixed(2)}px`;
          ghostBar.style.marginTop = `${offsetY.toFixed(2)}px`;
        }

        const track = trackRef.current;
        if (track) {
          if (useContentPath && loupeOpacity > 0.15) {
            const maskKey = `${loupeW}x${loupeH}`;
            if (cutoutMaskCacheRef.current.key !== maskKey) {
              cutoutMaskCacheRef.current = {
                key: maskKey,
                url: buildLoupeCutoutMask(loupeW, loupeH),
              };
            }
            const cutoutUrl = cutoutMaskCacheRef.current.url;
            const mw = CUTOUT_W * sx;
            const mh = CUTOUT_H * sy;
            const mx = cx - trackLeft - mw / 2;
            const my = h / 2 - mh / 2;
            if (track.dataset.lgwCutout !== cutoutUrl) {
              track.dataset.lgwCutout = cutoutUrl;
              track.style.maskImage = cutoutUrl;
              track.style.webkitMaskImage = cutoutUrl;
              track.style.maskRepeat = "no-repeat";
              track.style.webkitMaskRepeat = "no-repeat";
            }
            track.style.maskSize = `${mw.toFixed(1)}px ${mh.toFixed(1)}px`;
            track.style.webkitMaskSize = `${mw.toFixed(1)}px ${mh.toFixed(1)}px`;
            track.style.maskPosition = `${mx.toFixed(1)}px ${my.toFixed(1)}px`;
            track.style.webkitMaskPosition = `${mx.toFixed(1)}px ${my.toFixed(1)}px`;
          } else if (track.dataset.lgwCutout) {
            delete track.dataset.lgwCutout;
            track.style.maskImage = "";
            track.style.webkitMaskImage = "";
          }
        }

        const refrProgress = clamp01(lift);
        const effGain = 1 + (pressGain - 1) * refrProgress;

        const restThumb = restThumbRef.current;
        const thumbSx = (loupeW * sx) / Math.max(1, w);
        const thumbSy = (loupeH * sy) / Math.max(1, h);
        if (restThumb) {
          const thumbLeft = cx - trackLeft - w / 2;
          restThumb.style.width = `${w.toFixed(2)}px`;
          restThumb.style.transform = `translate3d(${thumbLeft.toFixed(2)}px, 0, 0) scale(${thumbSx.toFixed(4)}, ${thumbSy.toFixed(4)})`;
          restThumb.style.opacity = thumbOpacity.toFixed(3);
        }

        const activeGlow = config.interactive ? touchGlow : 0;

        if (!stage.hicBridge) {
          paintTouchGlow(
            barGlowRef.current,
            pill,
            touchX,
            touchY,
            pillDeform.touchGlowRadius,
            activeGlow * (1 - (isRefractingLoupe ? loupeOpacity * 0.85 : 0)),
          );
          paintTouchGlow(
            loupeGlowRef.current,
            loupe,
            touchX,
            touchY,
            pillDeform.touchGlowRadius * 0.9,
            isRefractingLoupe ? activeGlow * loupeOpacity : 0,
          );
          return;
        }

        if (pill && wrapRef.current) {
          const barRect = pill.getBoundingClientRect();
          const wrapRect = wrapRef.current.getBoundingClientRect();
          const barCy = barRect.top + barRect.height / 2;
          const loupeViewportX = wrapRect.left + cx + barLeanX;
          const loupeViewportY = wrapRect.top + wrapRect.height / 2;
          const glowX = touchX || loupeViewportX;
          const glowY = touchY || barCy;

          stage.hicBridge.upsertSurface(`tabbar-${instanceId}`, {
            kind: "glass",
            morphGroup: container.morphGroup,
            mergeK: container.mergeRadius,
            applyScrim: true,
            cx: barRect.left + barRect.width / 2,
            cy: barCy,
            w: barRect.width,
            h: barRect.height,
            radius: Math.min(barRect.width, barRect.height) / 2,
            pillCx: loupeViewportX,
            pillCy: barCy,
            pillW: w * thumbSx,
            pillH: h * thumbSy,
            pillAlpha: thumbOpacity,
            touchX: glowX,
            touchY: glowY,
            // Dim the bar glow while the loupe is up so the two don't stack into haze
            touchGlow: activeGlow * (1 - (isRefractingLoupe ? loupeOpacity * 0.85 : 0)),
            touchRadius: pillDeform.touchGlowRadius,
          });

          stage.hicBridge.upsertLoupe(`tabbar-loupe-${instanceId}`, {
            cx: loupeViewportX,
            cy: loupeViewportY,
            nativeW: loupeW,
            nativeH: loupeH,
            scaleX: sx,
            scaleY: sy,
            alpha: isRefractingLoupe ? loupeOpacity : 0,
            pressGain: effGain,
            touchX: glowX,
            touchY: glowY,
            touchGlow: activeGlow,
            touchRadius: pillDeform.touchGlowRadius,
          });
        }
      },
    );

    const stopDragStretch = memo(stopDragStretchMemo, [], () => () => {
      if (dragStretchRafRef.current) {
        cancelAnimationFrame(dragStretchRafRef.current);
        dragStretchRafRef.current = 0;
      }
    });

    const stopAnims = memo(stopAnimsMemo, [stopDragStretch], () => () => {
      stopDragStretch();
      for (const c of anims.current) c.stop();
      anims.current = [];
      flyingRef.current = false;
    });

    const animateBarTouchGlow = memo(
      animateBarTouchGlowMemo,
      [config.interactive, config.motion.springs.micro, paintIndicators, stage.reducedMotion],
      () => (target: number) => {
        if (!config.interactive) return;
        barGlowAnim.current?.stop();
        if (stage.reducedMotion) {
          live.current.touchGlow = target > 0.5 ? 0.6 : 0;
          paintIndicators();
          return;
        }
        barGlowAnim.current = animate(live.current.touchGlow, target, {
          ...config.motion.springs.micro,
          onUpdate: (v) => {
            live.current.touchGlow = v;
            paintIndicators();
          },
        });
      },
    );

    const springToTarget = memo(
      springToTargetMemo,
      [
        config.motion.elasticity,
        config.motion.springs,
        config.pressCompression,
        isRefractingLoupe,
        paintIndicators,
        parkedLoupe,
        pillDeform.crossAxisRatio,
        pillDeform.maxVelocityStretch,
        pillDeform.pressOpticalGain,
        stage.reducedMotion,
        stopAnims,
      ],
      () => (
        targetCx: number,
        targetW: number,
        targetH: number,
        trackLeft: number,
        lifted: boolean,
        instant = false,
        releaseVelocity = 0,
      ) => {
        const targetLift = lifted ? 1.0 : 0.0;
        const targetPress =
          lifted && config.pressCompression && !stage.reducedMotion
            ? pillDeform.pressOpticalGain
            : 1.0;
        const startCx = live.current.cx;
        const startLift = live.current.lift;
        const prevFlightVx = live.current.vx;
        const travelDist = Math.abs(targetCx - startCx);
        const fromDragOrPark = liftedByDragOrParkRef.current;
        const settlingFromLift = !lifted && (wasLiftedRef.current || startLift > 0.08);
        const transitionMode = resolveGlassTransitionMode(lastSourceRef.current, stage.reducedMotion);
        const springs = config.motion.springs;
        const effMaxStretch = pillDeform.maxVelocityStretch * config.motion.elasticity;

        const tapFlightPulse =
          transitionMode === "full-liquid" &&
          !lifted &&
          isRefractingLoupe &&
          travelDist > 24 &&
          !fromDragOrPark &&
          !instant;

        wasLiftedRef.current = lifted;
        if (lifted && (scrubRef.current.moved || parkedLoupe)) {
          liftedByDragOrParkRef.current = true;
        } else if (!lifted) {
          liftedByDragOrParkRef.current = false;
        }

        live.current.trackLeft = trackLeft;
        live.current.h = targetH;
        stopAnims();

        if (instant || transitionMode === "instant") {
          live.current.cx = targetCx;
          live.current.vx = 0;
          live.current.barLeanX = 0;
          live.current.w = targetW;
          live.current.lift = targetLift;
          live.current.stretchX = 1;
          live.current.stretchY = 1;
          live.current.pressGain = targetPress;
          paintIndicators();
          return;
        }

        if (transitionMode === "reduced") {
          // Reduce Motion: lift, press, stretch and lean snap as before, but the pill still
          // slides on the critically damped snappy spring, so a selection reads as a move.
          live.current.vx = 0;
          live.current.barLeanX = 0;
          live.current.lift = targetLift;
          live.current.stretchX = 1;
          live.current.stretchY = 1;
          live.current.pressGain = targetPress;
          anims.current = [
            animate(live.current.cx, targetCx, {
              ...springs.snappy,
              onUpdate: (v) => {
                live.current.cx = v;
                paintIndicators();
              },
            }),
            animate(live.current.w, targetW, {
              ...springs.snappy,
              onUpdate: (v) => {
                live.current.w = v;
                paintIndicators();
              },
            }),
          ];
          paintIndicators();
          return;
        }

        const incomingVelocity =
          Math.abs(releaseVelocity) > 40
            ? releaseVelocity
            : transitionMode === "full-liquid" && Math.abs(prevFlightVx) > 40
              ? prevFlightVx
              : 0;
        const hasMomentum = Math.abs(incomingVelocity) > 40;
        const posSpring =
          transitionMode === "snappy-no-loupe"
            ? springs.snappy
            : hasMomentum
              ? { ...springs.interactive, velocity: incomingVelocity }
              : settlingFromLift && !tapFlightPulse
                ? springs.loupeSettle
                : springs.snappy;
        const liftSpring = lifted ? springs.loupeLift : springs.loupeSettle;
        live.current.lastCxTime = performance.now();

        if (tapFlightPulse) {
          flyingRef.current = true;
          const startW = live.current.w;
          const peakLift = Math.max(
            startLift,
            travelDist > 130 ? TAP_LOUPE_PEAK_FAR : TAP_LOUPE_PEAK_NEAR,
          );
          const flightSpring = hasMomentum
            ? { ...springs.snappy, velocity: incomingVelocity }
            : springs.snappy;
          anims.current = [
            animate(startCx, targetCx, {
              ...flightSpring,
              onUpdate: (v) => {
                const now = performance.now();
                const dt = Math.max(8, now - live.current.lastCxTime);
                live.current.vx = blendSpringVelocity(live.current.cx, v, dt);
                live.current.lastCxTime = now;
                live.current.cx = v;
                const p = clamp01(1 - Math.abs(targetCx - v) / Math.max(1, travelDist));
                const bell = tapFlightBell(p, 0.85);
                const carry = startLift * (1 - p);
                live.current.w = startW + (targetW - startW) * p;
                live.current.lift = Math.max(carry, peakLift * bell);
                live.current.stretchX = 1 + effMaxStretch * bell;
                live.current.stretchY = 1 - effMaxStretch * pillDeform.crossAxisRatio * bell;
                live.current.pressGain = 1;
                paintIndicators();
              },
              onComplete: () => {
                flyingRef.current = false;
                live.current.cx = targetCx;
                live.current.vx = 0;
                live.current.w = targetW;
                live.current.lift = 0;
                live.current.stretchX = 1;
                live.current.stretchY = 1;
                paintIndicators();
              },
            }),
            ...(Math.abs(live.current.barLeanX) >= 0.02
              ? [
                  animate(live.current.barLeanX, 0, {
                    ...springs.interactive,
                    onUpdate: (v) => {
                      live.current.barLeanX = v;
                      paintIndicators();
                    },
                  }),
                ]
              : []),
          ];
          return;
        }

        anims.current = [
          animate(live.current.cx, targetCx, {
            ...posSpring,
            onUpdate: (v) => {
              const now = performance.now();
              const dt = Math.max(8, now - live.current.lastCxTime);
              live.current.vx = blendSpringVelocity(live.current.cx, v, dt);
              live.current.lastCxTime = now;
              live.current.cx = v;
              paintIndicators();
            },
            onComplete: () => {
              live.current.vx = 0;
            },
          }),
          animate(live.current.w, targetW, {
            ...springs.snappy,
            onUpdate: (v) => {
              live.current.w = v;
              paintIndicators();
            },
          }),
          animate(live.current.lift, targetLift, {
            ...liftSpring,
            onUpdate: (v) => {
              live.current.lift = v;
              paintIndicators();
            },
          }),
          animate(live.current.pressGain, targetPress, {
            ...liftSpring,
            onUpdate: (v) => {
              live.current.pressGain = v;
              paintIndicators();
            },
          }),
          animate(live.current.stretchX, 1, {
            ...springs.snappy,
            onUpdate: (v) => {
              live.current.stretchX = v;
              paintIndicators();
            },
          }),
          animate(live.current.stretchY, 1, {
            ...springs.snappy,
            onUpdate: (v) => {
              live.current.stretchY = v;
              paintIndicators();
            },
          }),
          ...(Math.abs(live.current.barLeanX) >= 0.02
            ? [
                animate(live.current.barLeanX, 0, {
                  ...springs.interactive,
                  onUpdate: (v) => {
                    live.current.barLeanX = v;
                    paintIndicators();
                  },
                  onComplete: () => {
                    live.current.barLeanX = 0;
                    paintIndicators();
                  },
                }),
              ]
            : []),
        ];
      },
    );

    const syncIndicators = memo(
      syncIndicatorsMemo,
      [parkedLoupe, isRefractingLoupe, items.length, measureTab, activeIdx, loupeLifted, springToTarget],
      () => (instant: boolean) => {
        const vel = releaseVelocityRef.current;
        releaseVelocityRef.current = 0;

        if (parkedLoupe && isRefractingLoupe && items.length >= 2) {
          const m0 = measureTab(0);
          const m1 = measureTab(1);
          if (m0 && m1) {
            springToTarget((m0.cx + m1.cx) / 2, m0.w, m0.h, m0.trackLeft, true, instant, 0);
            return;
          }
        }
        const m = measureTab(activeIdx);
        if (m) springToTarget(m.cx, m.w, m.h, m.trackLeft, loupeLifted, instant, vel);
      },
    );

    const nearestTabIndex = memo(
      nearestTabIndexMemo,
      [activeIdx, items.length, measureTab],
      () => (localCx: number) => {
        let nearest = activeIdx;
        let bestDist = Infinity;
        for (let i = 0; i < items.length; i++) {
          const m = measureTab(i);
          if (!m) continue;
          const dist = Math.abs(localCx - m.cx);
          if (dist < bestDist) {
            bestDist = dist;
            nearest = i;
          }
        }
        return nearest;
      },
    );

    return {
      items,
      onChange,
      size,
      parkedLoupe,
      onDiagnostics,
      stage,
      container,
      barPressed,
      scrubbing,
      previewTab,
      barDiag,
      loupeDiag,
      activeIdx,
      config,
      syncStageConfig,
      useHic,
      frostOnly,
      isRefractingLoupe,
      isSolidPill,
      loupeLifted,
      useContentPath,
      pillDeform,
      activeLegibility,
      barGlassInput,
      loupeGlassInput,
      stageLayoutVersion,
      requestChromePaint,
      hicBridge,
      runLegibilitySample,
      hicDiagnostics,
      registerUnionElement,
      notifyUnionMove,
      measureTab,
      paintIndicators,
      stopDragStretch,
      stopAnims,
      animateBarTouchGlow,
      springToTarget,
      syncIndicators,
      nearestTabIndex,
    };
  }

  type Derived = ReturnType<typeof derive>;
  let current: Derived | null = null;

  /** GlassTabBar's layout effect. */
  function commitLayout(derived: Derived) {
    const { size, isRefractingLoupe, useContentPath, items, syncIndicators } = derived;
    commitEffects([
      [
        layoutEffect,
        [size, isRefractingLoupe, useContentPath, items.length],
        () => {
          syncIndicators(true);
        },
      ],
    ]);
  }

  /** Creates one of GlassTabBar's two useLiquidGlass controllers, as the hook's mount effect did. */
  function mountGlass(
    glassInput: GlassControllerOptions,
    target: () => HTMLElement | null,
    idBase: string | undefined,
    onDiagnostics: (diag: LiquidGlassDiagnostics | null) => void,
  ): LiquidGlassController {
    const { config: initialConfig, svgHost: initialSvgHost, ...initialOptions } = glassInput;
    return createGlassController(target, initialSvgHost, initialConfig, {
      ...initialOptions,
      idBase,
      onDiagnostics,
      requestFlush: invalidate,
    });
  }

  /** GlassTabBar's effects (each useLiquidGlass's two in its place), in its order, with its dependency lists. */
  function commit(derived: Derived) {
    const {
      size,
      parkedLoupe,
      onDiagnostics,
      stage,
      container,
      scrubbing,
      previewTab,
      barDiag,
      loupeDiag,
      activeIdx,
      config,
      syncStageConfig,
      useHic,
      frostOnly,
      isRefractingLoupe,
      loupeLifted,
      useContentPath,
      activeLegibility,
      barGlassInput,
      loupeGlassInput,
      stageLayoutVersion,
      requestChromePaint,
      hicBridge,
      runLegibilitySample,
      hicDiagnostics,
      registerUnionElement,
      notifyUnionMove,
      paintIndicators,
      stopAnims,
      syncIndicators,
    } = derived;

    commitEffects([
      [
        syncConfigEffect,
        [config, syncStageConfig],
        () => {
          syncStageConfig(config);
        },
      ],
      // useLiquidGlass (bar): its glass controller lives as long as the tab bar.
      [
        barGlassMountEffect,
        [],
        () => {
          const controller = mountGlass(barGlassInput, () => pillRef.current, barIdBase, setBarDiag);
          barGlass = controller;
          barGlassCreatedThisCommit = true;
          return () => {
            controller.destroy();
            barGlass = null;
          };
        },
      ],
      [
        barGlassUpdateEffect,
        null,
        () => {
          // The commit that created the glass already committed these options (F-1.1 trap 1).
          if (barGlassCreatedThisCommit) {
            barGlassCreatedThisCommit = false;
            return;
          }
          barGlass?.update(barGlassInput);
        },
      ],
      // useLiquidGlass (loupe).
      [
        loupeGlassMountEffect,
        [],
        () => {
          const controller = mountGlass(loupeGlassInput, () => loupeRef.current, loupeIdBase, setLoupeDiag);
          loupeGlass = controller;
          loupeGlassCreatedThisCommit = true;
          return () => {
            controller.destroy();
            loupeGlass = null;
          };
        },
      ],
      [
        loupeGlassUpdateEffect,
        null,
        () => {
          if (loupeGlassCreatedThisCommit) {
            loupeGlassCreatedThisCommit = false;
            return;
          }
          loupeGlass?.update(loupeGlassInput);
        },
      ],
      [
        polarityEffect,
        [config.foreground],
        () => {
          polarityStateRef.current = {
            committed: config.foreground,
            candidate: null,
            candidateSince: null,
          };
        },
      ],
      // Samples at most every 120 ms, once more after the last scroll event, and at the end of the
      // polarity dwell when a new text colour is waiting on it.
      [
        legibilityEffect,
        [runLegibilitySample, size, hicBridge, scrubbing, stageLayoutVersion],
        () => {
          if (scrubbing) return;
          let live = true;
          const legibilitySchedule = createLegibilitySchedule((done, at) => {
            const confirm = (due: number | null) => {
              if (due !== null) legibilitySchedule.confirmAt(due);
            };
            const barEl = pillRef.current;
            const points = hicBridge && barEl ? backdropSamplePoints(barEl) : [];
            if (!hicBridge || points.length === 0) {
              confirm(runLegibilitySample(undefined, at));
              done();
              return;
            }
            // Tier 0: the scene texture already holds what is behind the bar; meter it without a stall.
            // The colours are the scene at `at`, when the readback was asked for.
            hicBridge.meter(points, (colors) => {
              if (live) confirm(runLegibilitySample(colors ? { points, colors } : undefined, at));
              done();
            });
          });
          const { request: schedule, dispose } = legibilitySchedule;
          schedule();
          const scrollHost =
            pillRef.current
              ?.closest(".lgw-stage")
              ?.querySelector<HTMLElement>('[data-lgw-scroll-container="true"]') ??
            document.querySelector<HTMLElement>('[data-lgw-scroll-container="true"]');
          window.addEventListener("scroll", schedule, { passive: true });
          scrollHost?.addEventListener("scroll", schedule, { passive: true });
          window.addEventListener("resize", schedule, { passive: true });
          const interval = window.setInterval(schedule, 420);
          return () => {
            live = false;
            dispose();
            window.removeEventListener("scroll", schedule);
            scrollHost?.removeEventListener("scroll", schedule);
            window.removeEventListener("resize", schedule);
            window.clearInterval(interval);
          };
        },
      ],
      [
        diagnosticsEffect,
        [hicDiagnostics, barDiag, loupeDiag, isRefractingLoupe, activeLegibility, onDiagnostics],
        () => {
          onDiagnostics?.({
            bar: hicDiagnostics ? hicDiagnostics.bar : barDiag,
            loupe: isRefractingLoupe ? (hicDiagnostics ? hicDiagnostics.loupe : loupeDiag) : null,
            legibility: activeLegibility,
          });
        },
      ],
      [
        hicListenEffect,
        [stage.hicBridge, instanceId, paintIndicators],
        () => {
          const bridge = stage.hicBridge;
          if (!bridge) return;
          const onResize = () => paintIndicators();
          window.addEventListener("resize", onResize);
          return () => {
            window.removeEventListener("resize", onResize);
            bridge.removeSurface(`tabbar-${instanceId}`);
            bridge.removeLoupe(`tabbar-loupe-${instanceId}`);
          };
        },
      ],
      [
        contentPaintEffect,
        [useContentPath, barDiag?.width, barDiag?.height, loupeDiag?.width, loupeDiag?.height, paintIndicators],
        () => {
          if (!useContentPath) return;
          paintIndicators();
        },
      ],
      [
        hicPaintEffect,
        [stage.hicBridge, stage.layoutVersion, paintIndicators],
        () => {
          if (!stage.hicBridge) return;
          paintIndicators();
          const raf = requestAnimationFrame(paintIndicators);
          return () => cancelAnimationFrame(raf);
        },
      ],
      [
        unmountEffect,
        [stopAnims],
        () => () => {
          scrubCleanupRef.current?.();
          scrubCleanupRef.current = null;
          stopAnims();
          barGlowAnim.current?.stop();
        },
      ],
      [
        syncEffect,
        [activeIdx, loupeLifted, parkedLoupe, scrubbing, syncIndicators],
        () => {
          if (!scrubRef.current.active) {
            syncIndicators(false);
          }
        },
      ],
      [
        syncRefEffect,
        [syncIndicators],
        () => {
          syncIndicatorsRef.current = syncIndicators;
        },
      ],
      [
        unionEffect,
        [useHic, frostOnly, container.mergeRadius, instanceId, registerUnionElement, notifyUnionMove],
        () => {
          if (useHic || frostOnly || container.mergeRadius <= 0) return;
          const key = `tabbar-${instanceId}`;
          registerUnionElement(key, pillRef.current);
          const raf = requestAnimationFrame(() => notifyUnionMove());
          return () => {
            cancelAnimationFrame(raf);
            registerUnionElement(key, null);
          };
        },
      ],
      [
        resizeEffect,
        [notifyUnionMove],
        () => {
          const wrap = wrapRef.current;
          if (!wrap) return;
          let prevW = wrap.offsetWidth;
          let prevH = wrap.offsetHeight;
          const ro = new ResizeObserver(() => {
            const nextW = wrap.offsetWidth;
            const nextH = wrap.offsetHeight;
            if (Math.abs(nextW - prevW) < 0.5 && Math.abs(nextH - prevH) < 0.5) return;
            prevW = nextW;
            prevH = nextH;
            if (!scrubRef.current.active) syncIndicatorsRef.current(true);
            notifyUnionMove();
          });
          ro.observe(wrap);
          return () => ro.disconnect();
        },
      ],
      [
        chromePaintEffect,
        [useHic, requestChromePaint, activeIdx, previewTab, size],
        () => {
          if (useHic) {
            requestChromePaint();
          }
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
      // A rendering host already took the state in render() and ran layout(); everyone else does both here.
      if (!hostRenders) rendered = latest;
      const derived = derive(input, rendered);
      current = derived;
      if (!hostRenders) commitLayout(derived);
      commit(derived);
    } finally {
      flushing = false;
    }
  }

  /** The last render's callbacks and values, as the host's event handlers of that render had them. */
  const lastRender = () => current ?? derive(input, rendered);

  // Puts the lifted pill at the finger, plus whatever catch-up gap is still closing.
  const placeScrubPill = (d: Derived, clientX: number): boolean => {
    const { items, stage, config, measureTab, nearestTabIndex } = d;
    const s = scrubRef.current;
    const wrap = wrapRef.current;
    if (!wrap) return false;
    const rawCx = clientX - wrap.getBoundingClientRect().left + s.grabOffsetX + s.catchUpX;

    const firstM = measureTab(0);
    const lastM = measureTab(items.length - 1);
    if (!firstM || !lastM) return false;

    const overshoot =
      rawCx < firstM.cx ? rawCx - firstM.cx : rawCx > lastM.cx ? rawCx - lastM.cx : 0;
    const clampedCx =
      rawCx < firstM.cx
        ? firstM.cx + rubberband(rawCx - firstM.cx, GLASS_PHYSICS.tabRubberbandDim)
        : rawCx > lastM.cx
          ? lastM.cx + rubberband(rawCx - lastM.cx, GLASS_PHYSICS.tabRubberbandDim)
          : rawCx;

    const nearest = nearestTabIndex(clampedCx);
    const nearestM = measureTab(nearest);
    if (!nearestM) return false;
    s.targetIdx = nearest;
    setPreviewTab(nearest);

    live.current.cx = clampedCx;
    live.current.barLeanX =
      overshoot !== 0 && !stage.reducedMotion && config.interactive && config.motion.elasticity > 0
        ? rubberband(overshoot, 3.5 * Math.min(1.15, config.motion.elasticity), 0.18)
        : 0;
    live.current.w = nearestM.w;
    live.current.h = nearestM.h;
    live.current.trackLeft = nearestM.trackLeft;
    return true;
  };

  const finishScrub = (e: TabBarPointer) => {
    if (destroyed) return;
    const { items, onChange, nearestTabIndex, stopDragStretch, animateBarTouchGlow } = lastRender();
    const s = scrubRef.current;
    if (!s.active || s.pointerId !== e.pointerId) return;
    stopDragStretch();
    scrubCleanupRef.current?.();
    scrubCleanupRef.current = null;
    const wasMoved = s.moved;
    const vx = wasMoved ? s.vxPxPerSec : 0;
    // Choose by the finger, not the pill: a quick flick may end before the pill catches up.
    const projectedCx = live.current.cx - s.catchUpX + (wasMoved ? projectMomentum(vx) : 0);
    const chosen = wasMoved ? nearestTabIndex(projectedCx) : s.targetIdx;

    s.active = false;
    s.moved = false;
    s.catchUpX = 0;
    s.vxPxPerSec = 0;
    releaseVelocityRef.current = vx;
    setBarPressed(false);
    setScrubbing(false);
    setPreviewTab(null);
    animateBarTouchGlow(0);

    if (wasMoved && items[chosen]) {
      onChange?.(items[chosen].id);
    }
  };

  const disconnect = () => {
    teardownEffects([
      layoutEffect,
      syncConfigEffect,
      barGlassMountEffect,
      barGlassUpdateEffect,
      loupeGlassMountEffect,
      loupeGlassUpdateEffect,
      polarityEffect,
      legibilityEffect,
      diagnosticsEffect,
      hicListenEffect,
      contentPaintEffect,
      hicPaintEffect,
      unmountEffect,
      syncEffect,
      syncRefEffect,
      unionEffect,
      resizeEffect,
      chromePaintEffect,
    ]);
    barGlassCreatedThisCommit = false;
    loupeGlassCreatedThisCommit = false;
  };

  const snapshotOf = (d: Derived): TabBarSnapshot => ({
    config: d.config,
    activeIndex: d.activeIdx,
    shownIndex: d.previewTab ?? d.activeIdx,
    scrubbing: d.scrubbing,
    loupeLifted: d.loupeLifted,
    isRefractingLoupe: d.isRefractingLoupe,
    isSolidPill: d.isSolidPill,
    useHic: d.useHic,
    frostOnly: d.frostOnly,
    useContentPath: d.useContentPath,
    legibility: d.activeLegibility,
  });

  const controller: TabBarController = {
    get el() {
      return wrapRef.current;
    },
    render(next = {}) {
      rendered = latest;
      const derived = derive({ ...input, ...next }, rendered);
      current = derived;
      return snapshotOf(derived);
    },
    layout(next = {}) {
      if (destroyed) return;
      input = { ...input, ...next };
      const derived = derive(input, rendered);
      current = derived;
      commitLayout(derived);
    },
    update(next) {
      if (destroyed) return;
      input = { ...input, ...next };
      flush();
    },
    keyDown(e) {
      if (destroyed) return;
      const { items, onChange, activeIdx } = lastRender();
      if (items.length === 0) return;
      let next: number | null = null;
      if (e.key === "ArrowRight") next = (activeIdx + 1) % items.length;
      else if (e.key === "ArrowLeft") next = (activeIdx - 1 + items.length) % items.length;
      else if (e.key === "Home") next = 0;
      else if (e.key === "End") next = items.length - 1;
      if (next === null) return;
      e.preventDefault();
      lastSourceRef.current = "keyboard";
      onChange?.(items[next].id);
      tabRefs.current[next]?.focus();
    },
    pointerDown(e) {
      if (destroyed) return;
      const d = lastRender();
      const {
        stage,
        config,
        activeIdx,
        isRefractingLoupe,
        pillDeform,
        nearestTabIndex,
        paintIndicators,
        stopAnims,
        animateBarTouchGlow,
      } = d;
      if (e.button !== 0) return;
      lastSourceRef.current = "pointer";
      const wrap = wrapRef.current;
      const localX = wrap ? e.clientX - wrap.getBoundingClientRect().left : live.current.cx;
      live.current.touchX = e.clientX;
      live.current.touchY = e.clientY;
      animateBarTouchGlow(1);
      setBarPressed(true);
      const deltaFromLoupe = live.current.cx - localX;
      scrubRef.current = {
        active: true,
        pointerId: e.pointerId,
        startX: e.clientX,
        grabOffsetX:
          live.current.lift > 0.25 && Math.abs(deltaFromLoupe) <= 64 ? deltaFromLoupe : 0,
        catchUpX: 0,
        moved: false,
        lastX: e.clientX,
        lastTime: performance.now(),
        vxPxPerSec: 0,
        targetIdx: activeIdx,
      };

      // Native iOS 26 press-and-bloom: pressing the active tab lifts the refracting droplet immediately
      if (
        isRefractingLoupe &&
        !stage.reducedMotion &&
        nearestTabIndex(localX) === activeIdx &&
        live.current.lift < 0.99
      ) {
        stopAnims();
        const liftSpring = config.motion.springs.loupeLift;
        anims.current = [
          animate(live.current.lift, 1.0, {
            ...liftSpring,
            onUpdate: (v) => {
              live.current.lift = v;
              paintIndicators();
            },
          }),
          animate(live.current.pressGain, pillDeform.pressOpticalGain, {
            ...liftSpring,
            onUpdate: (v) => {
              live.current.pressGain = v;
              paintIndicators();
            },
          }),
        ];
      }

      // Guard against releasing outside the track before the 4px drag capture threshold
      scrubCleanupRef.current?.();
      const onGlobalRelease = (ev: PointerEvent) => {
        const s = scrubRef.current;
        if (!s.active || s.pointerId !== ev.pointerId) return;
        if (s.moved) return;
        s.active = false;
        setBarPressed(false);
        animateBarTouchGlow(0);
        scrubCleanupRef.current?.();
        scrubCleanupRef.current = null;
      };
      window.addEventListener("pointerup", onGlobalRelease);
      window.addEventListener("pointercancel", onGlobalRelease);
      scrubCleanupRef.current = () => {
        window.removeEventListener("pointerup", onGlobalRelease);
        window.removeEventListener("pointercancel", onGlobalRelease);
      };
    },
    pointerMove(e) {
      if (destroyed) return;
      const d = lastRender();
      const { items, stage, config, pillDeform, paintIndicators, stopAnims } = d;
      const s = scrubRef.current;
      if (!s.active || s.pointerId !== e.pointerId) return;
      const track = trackRef.current;
      const wrap = wrapRef.current;
      if (!track || !wrap || items.length === 0) return;

      live.current.touchX = e.clientX;
      live.current.touchY = e.clientY;

      const dx = e.clientX - s.startX;
      if (!s.moved && Math.abs(dx) > (e.pointerType === "mouse" ? MOUSE_SLOP_PX : TOUCH_SLOP_PX)) {
        s.moved = true;
        setScrubbing(true);
        try {
          track.setPointerCapture(e.pointerId);
        } catch {
          // Synthetic PointerEvents in test harnesses have no active browser pointerId
        }
        stopAnims();
        if (!stage.reducedMotion && live.current.lift < 0.99) {
          const liftSpring = config.motion.springs.loupeLift;
          anims.current = [
            animate(live.current.lift, 1.0, {
              ...liftSpring,
              onUpdate: (v) => {
                live.current.lift = v;
                paintIndicators();
              },
            }),
            animate(live.current.pressGain, pillDeform.pressOpticalGain, {
              ...liftSpring,
              onUpdate: (v) => {
                live.current.pressGain = v;
                paintIndicators();
              },
            }),
          ];
        } else {
          live.current.lift = 1.0;
          live.current.pressGain = stage.reducedMotion ? 1.0 : pillDeform.pressOpticalGain;
        }
        // Start from where the pill is and close the gap to the finger on the critically damped
        // spring instead of jumping there; once closed, the pill tracks the finger exactly.
        s.lastX = e.clientX;
        s.lastTime = performance.now();
        const gap = live.current.cx - (e.clientX - wrap.getBoundingClientRect().left + s.grabOffsetX);
        if (Math.abs(gap) > 0.5) {
          s.catchUpX = gap;
          anims.current.push(
            animate(gap, 0, {
              ...config.motion.springs.snappy,
              onUpdate: (v) => {
                s.catchUpX = v;
                if (s.active && s.moved && placeScrubPill(d, s.lastX)) paintIndicators();
              },
            }),
          );
        }
      }
      if (!s.moved) return;

      if (!placeScrubPill(d, e.clientX)) return;

      const now = performance.now();
      const dt = Math.max(8, now - s.lastTime);
      const vxPxPerMs = (e.clientX - s.lastX) / dt;
      s.vxPxPerSec = smoothDragVelocity(s.vxPxPerSec, vxPxPerMs * 1000);
      const effMaxStretch = pillDeform.maxVelocityStretch * config.motion.elasticity;
      const targetStretch =
        stage.reducedMotion || !config.interactive
          ? 0
          : velocityStretch(s.vxPxPerSec / 1000, effMaxStretch);
      s.lastX = e.clientX;
      s.lastTime = now;

      // Follow smoothed drag velocity gently so uneven mouse polling never vibrates the loupe,
      // and relax back to 1.0 whenever the pointer pauses mid-drag.
      const nextStretch = stepDragStretch(live.current.stretchX - 1, targetStretch, dt);
      live.current.stretchX = 1 + nextStretch;
      live.current.stretchY = 1 - nextStretch * pillDeform.crossAxisRatio;
      paintIndicators();

      if (!stage.reducedMotion && config.interactive && !dragStretchRafRef.current) {
        dragStretchLastRef.current = now;
        const tickStretch = (ts: number) => {
          dragStretchRafRef.current = 0;
          const sc = scrubRef.current;
          if (!sc.active || !sc.moved) return;
          const stepDt = Math.max(4, ts - dragStretchLastRef.current);
          dragStretchLastRef.current = ts;
          const idleMs = ts - sc.lastTime;
          const effVx = decayDragVelocity(sc.vxPxPerSec, idleMs);
          if (idleMs > 20) sc.vxPxPerSec = effVx;
          const maxS = pillDeform.maxVelocityStretch * config.motion.elasticity;
          const goal = velocityStretch(effVx / 1000, maxS);
          const cur = live.current.stretchX - 1;
          const next = stepDragStretch(cur, goal, stepDt);
          if (Math.abs(next - cur) > 1e-5) {
            live.current.stretchX = 1 + next;
            live.current.stretchY = 1 - next * pillDeform.crossAxisRatio;
            paintIndicators();
          }
          if (Math.abs(next) > 0.0005 || Math.abs(sc.vxPxPerSec) > 8) {
            dragStretchRafRef.current = requestAnimationFrame(tickStretch);
          }
        };
        dragStretchRafRef.current = requestAnimationFrame(tickStretch);
      }
    },
    pointerUp: finishScrub,
    pointerCancel: finishScrub,
    tabClick(index) {
      if (destroyed) return;
      const { items, onChange } = lastRender();
      const tab = items[index];
      if (!tab) return;
      lastSourceRef.current = "pointer";
      onChange?.(tab.id);
    },
    disconnect,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      disconnect();
    },
    getDiagnostics() {
      const d = lastRender();
      const { cx, lift, stretchX, stretchY, pressGain, barLeanX } = live.current;
      return {
        ...snapshotOf(d),
        bar: d.hicDiagnostics ? d.hicDiagnostics.bar : latest.barDiag,
        loupe: d.isRefractingLoupe ? (d.hicDiagnostics ? d.hicDiagnostics.loupe : latest.loupeDiag) : null,
        pressed: latest.barPressed,
        loupeCx: cx,
        lift,
        stretchX,
        stretchY,
        pressGain,
        barLeanX,
      };
    },
  };
  if (!hostRenders) flush();
  return controller;
}
