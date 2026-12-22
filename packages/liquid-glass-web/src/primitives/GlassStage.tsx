"use client";

import {
  Children,
  Suspense,
  isValidElement,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  createStageController,
  type StageControllerOptions,
} from "../controllers/stageController.ts";
import type { AdaptiveLegibilityResult } from "../core/legibility.ts";
import type { GlassMaterialProps } from "../core/presets.ts";
import type { ResolvedGlassTier } from "../engines/capabilities.ts";
import { GlassStageContext, type GlassStageContextValue } from "./context.tsx";
import { GlassStageBaseConfigContext, GlassStageControllerContext } from "./stageControllerContext.ts";

const LazyHicStage = lazy(() =>
  import("../engines/HicStage.tsx").then((m) => ({ default: m.HicStage })),
);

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
  const hostRef = useRef<HTMLDivElement>(null);
  const svgHostRef = useRef<SVGSVGElement>(null);
  const [, setFlushRequests] = useState(0);
  const requestFlush = useCallback(() => setFlushRequests((n) => n + 1), []);

  const { sceneNodes, chromeNodes } = useMemo(() => {
    const sNodes: ReactNode[] = [];
    const cNodes: ReactNode[] = [];
    for (const child of Children.toArray(children)) {
      if (isChromeSlot(child)) cNodes.push(child);
      else sNodes.push(child);
    }
    return { sceneNodes: sNodes, chromeNodes: cNodes };
  }, [children]);

  // Every option, every render: one the caller leaves out means its default, not the last value.
  const input: StageControllerOptions = {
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
    continuousScene,
    sceneKey,
    layoutVersion,
    fullscreen,
    hasScene: sceneNodes.length > 0,
    proMotion120Hz,
    onTierChange,
    onLegibilityChange,
  };

  // Children read the stage's bridge and morph groups in their first render, so the stage is
  // created while rendering. It touches nothing until update() runs in the effect phase.
  const [stage] = useState(() =>
    createStageController(() => hostRef.current, input, {
      svgHost: () => svgHostRef.current,
      hostRenders: true,
      requestFlush,
    }),
  );
  const {
    tier,
    capabilities,
    config: effectiveConfig,
    baseConfig,
    hicBridge: activeBridge,
    useHic,
    legibility,
    effectiveFg,
    layoutVersion: effectiveLayoutVersion,
    attributes: stageAttrs,
    reportLegibility,
    registerMorphGroup,
    requestChromePaint,
    syncStageConfig,
    handleFallbackNeeded,
  } = stage.render(input);

  // The stage's effects run here, where GlassStage's own effects ran, on this render's state.
  // StrictMode's extra unmount cleans them up and the next update() runs them again.
  useEffect(() => () => stage.disconnect(), [stage]);
  useEffect(() => {
    stage.update(input);
  });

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

  const nonHicContent = (
    <>
      <div
        className={sceneClassName ? `lgw-scene ${sceneClassName}` : "lgw-scene"}
        data-lgw-scroll-container="true"
      >
        {sceneNodes}
      </div>
      {chromeNodes}
    </>
  );

  return (
    <GlassStageControllerContext.Provider value={stage}>
      <GlassStageBaseConfigContext.Provider value={baseConfig}>
        <GlassStageContext.Provider value={ctxValue}>
          <div
            ref={hostRef}
            className={`lgw-stage${fullscreen ? " lgw-stage--fullscreen" : ""}${className ? ` ${className}` : ""}`}
            style={style}
            {...stageAttrs}
          >
            <svg ref={svgHostRef} className="lgw-svg-host" aria-hidden="true" focusable="false" />

            {useHic ? (
              <Suspense fallback={nonHicContent}>
                <LazyHicStage
                  config={effectiveConfig}
                  bridge={stage.bridge}
                  continuousScene={continuousScene}
                  sceneKey={sceneKey}
                  sceneClassName={sceneClassName}
                  chromeClassName={chromeClassName}
                  onFallbackNeeded={handleFallbackNeeded}
                  sceneChildren={sceneNodes}
                  chromeChildren={chromeNodes}
                />
              </Suspense>
            ) : (
              nonHicContent
            )}
          </div>
        </GlassStageContext.Provider>
      </GlassStageBaseConfigContext.Provider>
    </GlassStageControllerContext.Provider>
  );
}

export const GlassStage = Object.assign(GlassStageRoot, {
  Chrome: GlassStageChrome,
});
