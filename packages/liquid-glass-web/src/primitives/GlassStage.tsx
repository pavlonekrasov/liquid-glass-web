"use client";

import {
  Children,
  isValidElement,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import type { AdaptiveLegibilityResult } from "../core/legibility.ts";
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
import { createHicGlassBridge } from "../engines/hicBridge.ts";
import { HicStage } from "../engines/HicStage.tsx";
import { acquireProMotion120Hz } from "../engines/proMotion.ts";
import { GlassStageContext, type GlassStageContextValue } from "./context.tsx";

const CHROME_SLOT_SYMBOL = Symbol.for("liquid-glass-web.GlassStage.Chrome");

export interface GlassStageChromeProps {
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
}

function GlassStageChrome({ children, className, style }: GlassStageChromeProps) {
  return (
    <div className={className ? `lgw-chrome ${className}` : "lgw-chrome"} style={style}>
      {children}
    </div>
  );
}
(GlassStageChrome as unknown as Record<symbol, boolean>)[CHROME_SLOT_SYMBOL] = true;

function isChromeSlot(node: ReactNode): boolean {
  if (!isValidElement(node)) return false;
  const t = node.type as unknown as Record<symbol, boolean> | undefined;
  return Boolean(t && t[CHROME_SLOT_SYMBOL]);
}

export interface GlassStageProps extends GlassMaterialProps {
  children?: ReactNode;
  /** Streams animated canvas backdrops (~30 Hz) into the Tier 0 scene. */
  continuousScene?: boolean;
  /** Change it to refresh the Tier 0 scene texture right away. */
  sceneKey?: string;
  /** Change it to make Tier 0 nodes re-measure (e.g. after moving chrome). */
  layoutVersion?: number;
  /** Fixed full-viewport stage (default true) or in-flow. */
  fullscreen?: boolean;
  /**
   * Opt-in iOS / iPadOS ProMotion 120 Hz pacing while glass moves or scrolls (default false).
   * Ignored off iOS WebKit and under `prefers-reduced-motion: reduce`, and auto-sleeps at rest.
   */
  proMotion120Hz?: boolean;
  className?: string;
  sceneClassName?: string;
  chromeClassName?: string;
  style?: CSSProperties;
  /** Called when the active tier changes. */
  onTierChange?: (tier: ResolvedGlassTier) => void;
  /** Called when legibility (text polarity and scrim) updates. */
  onLegibilityChange?: (legibility: AdaptiveLegibilityResult | null) => void;
}

function GlassStageRoot({
  children,
  variant,
  shapeProfile,
  refraction,
  dispersion,
  frost,
  interactive,
  adaptiveContrast,
  engine = "auto",
  motion,
  optics,
  continuousScene = false,
  sceneKey,
  layoutVersion = 0,
  fullscreen = true,
  proMotion120Hz = false,
  className,
  sceneClassName,
  chromeClassName,
  style,
  onTierChange,
  onLegibilityChange,
}: GlassStageProps) {
  const svgHostRef = useRef<SVGSVGElement>(null);
  const hicBridge = useMemo(() => createHicGlassBridge(), []);
  const morphMapRef = useRef<Map<string, number>>(new Map());

  const [capabilities, setCapabilities] = useState<GlassCapabilities>({
    htmlInCanvasWebGL: false,
    chromiumSvgBackdrop: false,
    reducedMotion: false,
    reducedTransparency: false,
    moreContrast: false,
    forcedColors: false,
  });
  const [hicFailed, setHicFailed] = useState(false);
  const [legibility, setLegibility] = useState<AdaptiveLegibilityResult | null>(null);
  const [childConfigOverride, setChildConfigOverride] = useState<ResolvedGlassConfig | null>(null);
  const [scrollLayoutTick, setScrollLayoutTick] = useState(0);

  useEffect(() => {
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
  }, []);

  const motionPreset = motion?.preset;
  const motionResponse = motion?.response;
  const motionBounce = motion?.bounce;
  const motionElasticity = motion?.elasticity;
  const hasMotion =
    motionPreset !== undefined ||
    motionResponse !== undefined ||
    motionBounce !== undefined ||
    motionElasticity !== undefined;

  const stageConfig = useMemo(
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

  const tier = useMemo(
    () => resolveEngineTier(engine, capabilities, hicFailed),
    [engine, capabilities, hicFailed],
  );

  useEffect(() => {
    onTierChange?.(tier);
  }, [tier, onTierChange]);

  useEffect(() => {
    const prefersReduced =
      capabilities.reducedMotion ||
      (typeof window !== "undefined" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    if (!proMotion120Hz || prefersReduced || tier !== "svg-content") return;
    return acquireProMotion120Hz();
  }, [proMotion120Hz, capabilities.reducedMotion, tier]);

  const handleFallbackNeeded = useCallback(() => {
    setHicFailed(true);
  }, []);

  const reportLegibility = useCallback(
    (next: AdaptiveLegibilityResult | null) => {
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
    [onLegibilityChange],
  );

  const registerMorphGroup = useCallback((containerId: string): number => {
    const map = morphMapRef.current;
    const existing = map.get(containerId);
    if (existing !== undefined) return existing;
    const nextGroup = Math.min(3, map.size + 1);
    map.set(containerId, nextGroup);
    return nextGroup;
  }, []);

  const useHic = tier === "html-in-canvas";
  const activeBridge = useHic ? hicBridge : null;

  // Keep in-flow Tier 0 surfaces aligned while the page scrolls
  useEffect(() => {
    if (fullscreen || !useHic) return;
    let raf = 0;
    const onScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        setScrollLayoutTick((t) => t + 1);
      });
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("scroll", onScroll);
    };
  }, [fullscreen, useHic]);

  const effectiveLayoutVersion = layoutVersion + scrollLayoutTick;

  const requestChromePaint = useCallback(() => {
    activeBridge?.requestPaint();
  }, [activeBridge]);

  const syncStageConfig = useCallback((next: ResolvedGlassConfig) => {
    setChildConfigOverride((prev) => (prev === next ? prev : next));
  }, []);

  const effectiveFg =
    effectiveConfig.adaptiveContrast && legibility
      ? legibility.polarity
      : effectiveConfig.foreground;

  useEffect(() => {
    if (!activeBridge) return;
    activeBridge.updateLegibility(
      effectiveFg === "dark",
      effectiveConfig.adaptiveContrast,
      legibility ? legibility.scrimRgb : [12, 16, 26],
      legibility ? legibility.scrimAlpha : 0,
    );
    activeBridge.requestPaint();
  }, [activeBridge, effectiveFg, effectiveConfig.adaptiveContrast, legibility]);

  const { sceneNodes, chromeNodes } = useMemo(() => {
    const sNodes: ReactNode[] = [];
    const cNodes: ReactNode[] = [];
    for (const child of Children.toArray(children)) {
      if (isChromeSlot(child)) cNodes.push(child);
      else sNodes.push(child);
    }
    return { sceneNodes: sNodes, chromeNodes: cNodes };
  }, [children]);

  const ctxValue = useMemo<GlassStageContextValue>(
    () => ({
      tier,
      capabilities,
      config: effectiveConfig,
      svgHostRef,
      hasStageSvg: true,
      hicBridge: activeBridge,
      reducedMotion: capabilities.reducedMotion,
      legibility,
      effectiveFg,
      reportLegibility,
      registerMorphGroup,
      requestChromePaint,
      syncStageConfig,
      layoutVersion: effectiveLayoutVersion,
    }),
    [
      tier,
      capabilities,
      effectiveConfig,
      activeBridge,
      legibility,
      effectiveFg,
      reportLegibility,
      registerMorphGroup,
      requestChromePaint,
      syncStageConfig,
      effectiveLayoutVersion,
    ],
  );

  const stageAttrs = {
    "data-lgw-tier": tier,
    "data-fg": effectiveFg,
    "data-adaptive-a11y": effectiveConfig.adaptiveContrast ? "true" : "false",
    "data-hic-webgl": useHic ? "true" : "false",
  };

  return (
    <GlassStageContext.Provider value={ctxValue}>
      <div
        className={`lgw-stage${fullscreen ? " lgw-stage--fullscreen" : ""}${className ? ` ${className}` : ""}`}
        style={style}
        {...stageAttrs}
      >
        <svg ref={svgHostRef} className="lgw-svg-host" aria-hidden="true" focusable="false" />

        {useHic ? (
          <HicStage
            config={effectiveConfig}
            bridge={hicBridge}
            continuousScene={continuousScene}
            sceneKey={sceneKey}
            sceneClassName={sceneClassName}
            chromeClassName={chromeClassName}
            onFallbackNeeded={handleFallbackNeeded}
            sceneChildren={sceneNodes}
            chromeChildren={chromeNodes}
          />
        ) : (
          <>
            <div
              className={sceneClassName ? `lgw-scene ${sceneClassName}` : "lgw-scene"}
              data-lgw-scroll-container="true"
            >
              {sceneNodes}
            </div>
            {chromeNodes}
          </>
        )}
      </div>
    </GlassStageContext.Provider>
  );
}

export const GlassStage = Object.assign(GlassStageRoot, {
  Chrome: GlassStageChrome,
});
