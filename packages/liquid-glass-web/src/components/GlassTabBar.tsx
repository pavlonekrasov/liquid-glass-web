"use client";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { animate, type AnimationPlaybackControls } from "motion/react";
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
} from "../core/presets.ts";
import { notifyBackdropMirrorsDirty } from "../engines/backdropMirror.ts";
import { createLegibilitySchedule } from "../core/legibilitySchedule.ts";
import {
  backdropSamplePoints,
  sampleBackdropBehind,
  type MeteredBackdrop,
} from "../engines/backdropSampler.ts";
import { paintTouchGlow } from "../engines/touchGlow.ts";
import { useLiquidGlass, type LiquidGlassDiagnostics } from "../engines/useLiquidGlass.ts";
import { useGlassContainer, useGlassStage } from "../primitives/context.tsx";
import { useStageBaseConfig } from "../primitives/stageControllerContext.ts";
import type { GlassIconDescriptor } from "../core/icon.ts";
import { iconSlotContent } from "./iconSlot.ts";

export interface GlassTabItem {
  readonly id: string;
  readonly label: string;
  /**
   * A React node, a framework-neutral `GlassIconDescriptor`, or a function of the tab's active
   * state that returns either.
   */
  readonly icon?:
    | ReactNode
    | GlassIconDescriptor
    | ((active: boolean) => ReactNode | GlassIconDescriptor);
  /** Shown in place of `icon` while the tab is active (a filled glyph, say). */
  readonly activeIcon?: ReactNode | GlassIconDescriptor;
  readonly ariaLabel?: string;
}

export type GlassTabBarSize = "compact" | "icons" | "text";

export interface GlassTabBarDiagnostics {
  readonly bar: LiquidGlassDiagnostics | null;
  readonly loupe: LiquidGlassDiagnostics | null;
  readonly legibility: AdaptiveLegibilityResult | null;
}

export interface GlassTabBarProps extends GlassMaterialProps {
  readonly items: readonly GlassTabItem[];
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly size?: GlassTabBarSize;
  readonly activePill?: GlassActivePillStyle;
  /** Parks the lifted loupe between the first two tabs, for inspecting the optics. */
  readonly parkedLoupe?: boolean;
  readonly "aria-label"?: string;
  readonly className?: string;
  readonly style?: CSSProperties;
  readonly onDiagnostics?: (diag: GlassTabBarDiagnostics) => void;
}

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

function tabIconContent(tab: GlassTabItem, active: boolean, idScope: string) {
  const icon = active && tab.activeIcon !== undefined ? tab.activeIcon : tab.icon;
  if (!icon) return { children: null };
  return iconSlotContent(typeof icon === "function" ? icon(active) : icon, idScope);
}

const hasTabIcon = (tab: GlassTabItem) => tab.icon !== undefined || tab.activeIcon !== undefined;

export function GlassTabBar({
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
  "aria-label": ariaLabel = "Navigation tabs",
  className,
  style,
  onDiagnostics,
}: GlassTabBarProps) {
  const stage = useGlassStage();
  const container = useGlassContainer();
  const instanceId = useId();

  const wrapRef = useRef<HTMLDivElement>(null);
  const pillRef = useRef<HTMLDivElement>(null);
  const barGlowRef = useRef<HTMLSpanElement>(null);
  const loupeRef = useRef<HTMLDivElement>(null);
  const loupeGlowRef = useRef<HTMLSpanElement>(null);
  const ghostBarRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const restThumbRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const localSvgRef = useRef<SVGSVGElement>(null);

  const { hasStageSvg } = stage;
  const svgRef = hasStageSvg ? stage.svgHostRef : localSvgRef;

  const activeIdx = Math.max(
    0,
    items.findIndex((item) => item.id === value),
  );

  // Resolve from the stage's own material, not `stage.config`: the stage hands the config synced
  // below back as `stage.config`, and resolving on top of that never settles (a new object every
  // round, and an rgba tint's alpha compounding). Outside a stage, the default context config.
  const baseConfig = useStageBaseConfig() ?? stage.config;
  const config = useMemo(() => {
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
  }, [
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
  ]);

  const { syncStageConfig } = stage;
  useEffect(() => {
    syncStageConfig(config);
  }, [config, syncStageConfig]);

  const [barPressed, setBarPressed] = useState(false);
  const [scrubbing, setScrubbing] = useState(false);
  const [previewTab, setPreviewTab] = useState<number | null>(null);
  const [localLegibility, setLocalLegibility] = useState<AdaptiveLegibilityResult | null>(null);

  const polarityStateRef = useRef<PolarityStabilityState>({
    committed: null,
    candidate: null,
    candidateSince: null,
  });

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

  const pillDeform = useMemo(
    () => glassDeformationForSize(84, 50, config.pressCompression),
    [config.pressCompression],
  );

  const activeLegibility = localLegibility ?? stage.legibility;
  const activeContentInk: "light" | "dark" =
    config.adaptiveContrast && activeLegibility ? activeLegibility.polarity : config.foreground;

  const { diag: barDiag } = useLiquidGlass(pillRef, svgRef, config, {
    role: "surface",
    enabled: !useHic,
    frostOnly,
  });

  const { diag: loupeDiag } = useLiquidGlass(loupeRef, svgRef, config, {
    role: "loupe",
    enabled: !useHic && isRefractingLoupe,
    contentPath: useContentPath,
    contentInk: activeContentInk,
    mirrorBackdrop: useContentPath,
    frostOnly,
    scaleMultiplier: 1.0,
    // The loupe sits on the frosted bar. On the SVG path it refracts that frost; the content path
    // mirrors the page under the bar, so it applies the bar's frost itself.
    blurOverride: useContentPath ? config.blur : 0,
    tintAlphaOverride: useContentPath
      ? Math.min(0.22, config.tintAlpha * 0.65)
      : Math.min(0.04, config.tintAlpha * 0.25),
  });

  useEffect(() => {
    polarityStateRef.current = {
      committed: config.foreground,
      candidate: null,
      candidateSince: null,
    };
  }, [config.foreground]);

  const {
    reportLegibility,
    layoutVersion: stageLayoutVersion,
    requestChromePaint,
    hicBridge,
  } = stage;

  // Legibility sampler, skipped while scrubbing or animating. `at` is when the sample read the
  // backdrop. Returns when a confirming sample is due if a new text colour is waiting on the dwell.
  const runLegibilitySample = useCallback((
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
  }, [
    config.adaptiveContrast,
    config.foreground,
    config.tintAlpha,
    config.tintColor,
    reportLegibility,
  ]);

  // Samples at most every 120 ms, once more after the last scroll event, and at the end of the
  // polarity dwell when a new text colour is waiting on it.
  useEffect(() => {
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
  }, [runLegibilitySample, size, hicBridge, scrubbing, stageLayoutVersion]);

  const hicDiagnostics = useMemo<{
    bar: LiquidGlassDiagnostics;
    loupe: LiquidGlassDiagnostics;
  } | null>(() => {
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
  }, [useHic, size, config]);

  useEffect(() => {
    onDiagnostics?.({
      bar: hicDiagnostics ? hicDiagnostics.bar : barDiag,
      loupe: isRefractingLoupe ? (hicDiagnostics ? hicDiagnostics.loupe : loupeDiag) : null,
      legibility: activeLegibility,
    });
  }, [hicDiagnostics, barDiag, loupeDiag, isRefractingLoupe, activeLegibility, onDiagnostics]);

  const live = useRef({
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
  });

  const anims = useRef<AnimationPlaybackControls[]>([]);
  const flyingRef = useRef(false);
  const barGlowAnim = useRef<AnimationPlaybackControls | null>(null);
  const dragStretchRafRef = useRef(0);
  const dragStretchLastRef = useRef(0);
  const releaseVelocityRef = useRef(0);
  const wasLiftedRef = useRef(false);
  const liftedByDragOrParkRef = useRef(false);
  const lastSourceRef = useRef<InteractionSource>("pointer");

  const scrubRef = useRef({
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
    targetIdx: activeIdx,
  });

  const cutoutMaskCacheRef = useRef<{ key: string; url: string }>({ key: "", url: "" });
  const lastLoupeMirrorSigRef = useRef("");
  const { registerUnionElement, notifyUnionMove } = container;

  const measureTab = useCallback((idx: number) => {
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
  }, []);

  const paintIndicators = useCallback(() => {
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
  }, [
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
  ]);

  const stopDragStretch = useCallback(() => {
    if (dragStretchRafRef.current) {
      cancelAnimationFrame(dragStretchRafRef.current);
      dragStretchRafRef.current = 0;
    }
  }, []);

  const stopAnims = useCallback(() => {
    stopDragStretch();
    for (const c of anims.current) c.stop();
    anims.current = [];
    flyingRef.current = false;
  }, [stopDragStretch]);

  const animateBarTouchGlow = useCallback(
    (target: number) => {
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
    [config.interactive, config.motion.springs.micro, paintIndicators, stage.reducedMotion],
  );

  useEffect(() => {
    const bridge = stage.hicBridge;
    if (!bridge) return;
    const onResize = () => paintIndicators();
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      bridge.removeSurface(`tabbar-${instanceId}`);
      bridge.removeLoupe(`tabbar-loupe-${instanceId}`);
    };
  }, [stage.hicBridge, instanceId, paintIndicators]);

  useEffect(() => {
    if (!useContentPath) return;
    paintIndicators();
  }, [useContentPath, barDiag?.width, barDiag?.height, loupeDiag?.width, loupeDiag?.height, paintIndicators]);

  useEffect(() => {
    if (!stage.hicBridge) return;
    paintIndicators();
    const raf = requestAnimationFrame(paintIndicators);
    return () => cancelAnimationFrame(raf);
  }, [stage.hicBridge, stage.layoutVersion, paintIndicators]);

  const scrubCleanupRef = useRef<(() => void) | null>(null);

  useEffect(
    () => () => {
      scrubCleanupRef.current?.();
      scrubCleanupRef.current = null;
      stopAnims();
      barGlowAnim.current?.stop();
    },
    [stopAnims],
  );

  const springToTarget = useCallback(
    (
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
  );

  const syncIndicators = useCallback(
    (instant: boolean) => {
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
    [parkedLoupe, isRefractingLoupe, items.length, measureTab, activeIdx, loupeLifted, springToTarget],
  );

  useLayoutEffect(() => {
    syncIndicators(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size, isRefractingLoupe, useContentPath, items.length]);

  useEffect(() => {
    if (!scrubRef.current.active) {
      syncIndicators(false);
    }
  }, [activeIdx, loupeLifted, parkedLoupe, scrubbing, syncIndicators]);

  const syncIndicatorsRef = useRef(syncIndicators);
  useEffect(() => {
    syncIndicatorsRef.current = syncIndicators;
  }, [syncIndicators]);

  useEffect(() => {
    if (useHic || frostOnly || container.mergeRadius <= 0) return;
    const key = `tabbar-${instanceId}`;
    registerUnionElement(key, pillRef.current);
    const raf = requestAnimationFrame(() => notifyUnionMove());
    return () => {
      cancelAnimationFrame(raf);
      registerUnionElement(key, null);
    };
  }, [useHic, frostOnly, container.mergeRadius, instanceId, registerUnionElement, notifyUnionMove]);

  useEffect(() => {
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
  }, [notifyUnionMove]);

  const nearestTabIndex = useCallback(
    (localCx: number) => {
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
    [activeIdx, items.length, measureTab],
  );

  const onTrackKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (items.length === 0) return;
    let next: number | null = null;
    if (e.key === "ArrowRight") next = (activeIdx + 1) % items.length;
    else if (e.key === "ArrowLeft") next = (activeIdx - 1 + items.length) % items.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = items.length - 1;
    if (next === null) return;
    e.preventDefault();
    lastSourceRef.current = "keyboard";
    onChange(items[next].id);
    tabRefs.current[next]?.focus();
  };

  const onTrackPointerDown = (e: PointerEvent<HTMLDivElement>) => {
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
    const onGlobalRelease = (ev: globalThis.PointerEvent) => {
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
  };

  // Puts the lifted pill at the finger, plus whatever catch-up gap is still closing.
  const placeScrubPill = (clientX: number): boolean => {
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

  const onTrackPointerMove = (e: PointerEvent<HTMLDivElement>) => {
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
              if (s.active && s.moved && placeScrubPill(s.lastX)) paintIndicators();
            },
          }),
        );
      }
    }
    if (!s.moved) return;

    if (!placeScrubPill(e.clientX)) return;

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
  };

  const finishScrub = (e: PointerEvent<HTMLDivElement>) => {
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
      onChange(items[chosen].id);
    }
  };

  useEffect(() => {
    if (useHic) {
      requestChromePaint();
    }
  }, [useHic, requestChromePaint, activeIdx, previewTab, size]);

  const shownTab = previewTab ?? activeIdx;
  const scrimStyle: CSSProperties =
    config.adaptiveContrast && activeLegibility
      ? {
          backgroundColor: `rgb(${activeLegibility.scrimRgb[0]} ${activeLegibility.scrimRgb[1]} ${activeLegibility.scrimRgb[2]})`,
          opacity: activeLegibility.scrimAlpha > 0.005 ? activeLegibility.scrimAlpha : 0,
        }
      : { opacity: 0 };

  return (
    <div
      ref={wrapRef}
      className={className ? `lgw-tabbar-wrap ${className}` : "lgw-tabbar-wrap"}
      style={style}
    >
      {!hasStageSvg && (
        <svg ref={localSvgRef} className="lgw-svg-host" aria-hidden="true" focusable="false" />
      )}

      <div
        ref={pillRef}
        className={`lgw-glass-surface lgw-tabbar lgw-tabbar--${size}${scrubbing ? " is-scrubbing" : ""}`}
        role="tablist"
        aria-label={ariaLabel}
      >
        <div className="lgw-scrim" style={scrimStyle} aria-hidden="true" />
        <span ref={barGlowRef} className="lgw-touch-glow" aria-hidden="true" />

        <div
          ref={trackRef}
          className="lgw-tabbar__track"
          onKeyDown={onTrackKeyDown}
          onPointerDown={onTrackPointerDown}
          onPointerMove={onTrackPointerMove}
          onPointerUp={finishScrub}
          onPointerCancel={finishScrub}
        >
          <div
            ref={restThumbRef}
            className={`lgw-tabbar__thumb lgw-tabbar__thumb--${config.activePill}`}
            aria-hidden="true"
          />

          {items.map((tab, idx) => {
            const isActive = idx === shownTab;
            const isSelected = idx === activeIdx;
            return (
              <button
                key={tab.id}
                ref={(el) => {
                  tabRefs.current[idx] = el;
                }}
                type="button"
                role="tab"
                tabIndex={isSelected ? 0 : -1}
                aria-selected={isSelected}
                aria-label={tab.ariaLabel ?? tab.label}
                className={`lgw-tab${isActive ? " is-active" : ""}${isSolidPill && isActive ? " is-inverted" : ""}`}
                onClick={() => {
                  lastSourceRef.current = "pointer";
                  onChange(tab.id);
                }}
              >
                {size !== "text" && hasTabIcon(tab) && (
                  <span
                    className="lgw-tab__icon"
                    aria-hidden="true"
                    {...tabIconContent(tab, isActive, `${instanceId}-${idx}`)}
                  />
                )}
                {size !== "icons" && <span className="lgw-tab__label">{tab.label}</span>}
              </button>
            );
          })}
        </div>
      </div>

      {isRefractingLoupe && (
        <div
          ref={loupeRef}
          className={`lgw-glass-surface lgw-loupe lgw-loupe--${size}${loupeLifted ? " is-lifted" : ""}${useContentPath ? " is-aave-content" : ""}`}
          aria-hidden="true"
        >
          {useContentPath && <div className="lgw-scrim" style={scrimStyle} aria-hidden="true" />}
          <span ref={loupeGlowRef} className="lgw-touch-glow" aria-hidden="true" />
          {useContentPath && (
            <div className="lgw-loupe__content-clip" aria-hidden="true">
              <div
                ref={ghostBarRef}
                className={`lgw-loupe__ghost-bar lgw-tabbar--${size}`}
                aria-hidden="true"
                inert
              >
                <div className="lgw-tabbar__track">
                  {items.map((tab, idx) => {
                    const isActive = idx === shownTab;
                    return (
                      <div
                        key={tab.id}
                        className={`lgw-tab${isActive ? " is-active" : ""}${isSolidPill && isActive ? " is-inverted" : ""}`}
                      >
                        {size !== "text" && hasTabIcon(tab) && (
                          <span
                            className="lgw-tab__icon"
                            {...tabIconContent(tab, isActive, `${instanceId}-${idx}-ghost`)}
                          />
                        )}
                        {size !== "icons" && <span className="lgw-tab__label">{tab.label}</span>}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
