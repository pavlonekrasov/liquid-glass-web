"use client";

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type HTMLAttributes,
  type ReactNode,
} from "react";
import {
  createSurfaceController,
  type SurfaceControllerOptions,
} from "../controllers/surfaceController.ts";
import type { GlassMaterialProps } from "../core/presets.ts";
import type { LiquidGlassDiagnostics } from "../controllers/glassController.ts";
import { useGlassContainer, useGlassStage } from "./context.tsx";
import { useContainerController } from "./containerControllerContext.ts";
import { useStageController } from "./stageControllerContext.ts";

export interface GlassSurfaceProps
  extends GlassMaterialProps,
    Omit<HTMLAttributes<HTMLDivElement>, "children"> {
  children?: ReactNode;
  /** Applies the stage's legibility scrim to this surface (default true). */
  applyScrim?: boolean;
  /** Corner radius in CSS px or CSS length (default "999px" capsule). */
  radius?: number | string;
  onDiagnostics?: (diag: LiquidGlassDiagnostics | null) => void;
}

/** Glass surface primitive across all optical tiers; merges inside `<GlassContainer>`. */
export function GlassSurface({
  children,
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
  applyScrim = true,
  radius,
  onDiagnostics,
  className,
  style,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerLeave,
  onPointerCancel,
  ...rest
}: GlassSurfaceProps) {
  const stage = useGlassStage();
  const container = useGlassContainer();
  const stageController = useStageController();
  const containerController = useContainerController();
  // Preserve useId order so bridge keys and filter seeds stay hydration-stable.
  const surfaceId = useId();
  const glassId = useId();
  const elRef = useRef<HTMLDivElement>(null);
  const glowRef = useRef<HTMLSpanElement>(null);
  const localSvgRef = useRef<SVGSVGElement>(null);
  const [, setFlushRequests] = useState(0);
  const requestFlush = useCallback(() => setFlushRequests((n) => n + 1), []);

  const { hasStageSvg } = stage;

  const input: SurfaceControllerOptions = {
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
    applyScrim,
    radius,
    className,
    transform: style?.transform,
    borderRadius: style?.borderRadius,
    borderTopLeftRadius: style?.borderTopLeftRadius,
    borderStartStartRadius: style?.borderStartStartRadius,
    onDiagnostics,
    stageView: stage,
    containerView: container,
  };

  const [surface] = useState(() =>
    createSurfaceController(() => elRef.current, stageController, containerController, input, {
      idBase: glassId,
      surfaceId,
      glow: () => glowRef.current,
      localSvg: () => localSvgRef.current,
      hostRenders: true,
      requestFlush,
    }),
  );
  const { config } = surface.render(input);

  useEffect(() => () => surface.disconnect(), [surface]);
  useEffect(() => {
    surface.update(input);
  });

  const scrimStyle: CSSProperties =
    applyScrim && config.adaptiveContrast && stage.legibility
      ? {
          backgroundColor: `rgb(${stage.legibility.scrimRgb[0]} ${stage.legibility.scrimRgb[1]} ${stage.legibility.scrimRgb[2]})`,
          opacity: stage.legibility.scrimAlpha > 0.005 ? stage.legibility.scrimAlpha : 0,
        }
      : { opacity: 0 };

  const mergedStyle: CSSProperties = {
    ...(radius !== undefined
      ? { borderRadius: typeof radius === "number" ? `${radius}px` : radius }
      : {}),
    ...style,
  };

  return (
    <div
      ref={elRef}
      className={className ? `lgw-glass-surface ${className}` : "lgw-glass-surface"}
      style={mergedStyle}
      onPointerDown={(e) => {
        surface.pointerDown(e);
        onPointerDown?.(e);
      }}
      onPointerMove={(e) => {
        surface.pointerMove(e);
        onPointerMove?.(e);
      }}
      onPointerUp={(e) => {
        surface.release();
        onPointerUp?.(e);
      }}
      onPointerLeave={(e) => {
        surface.release();
        onPointerLeave?.(e);
      }}
      onPointerCancel={(e) => {
        surface.release();
        onPointerCancel?.(e);
      }}
      {...rest}
    >
      {!hasStageSvg && (
        <svg ref={localSvgRef} className="lgw-svg-host" aria-hidden="true" focusable="false" />
      )}
      {applyScrim && <span className="lgw-scrim" style={scrimStyle} aria-hidden="true" />}
      <span ref={glowRef} className="lgw-touch-glow" aria-hidden="true" />
      {children}
    </div>
  );
}
