"use client";

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
} from "react";
import { createOrbController, type OrbControllerOptions } from "../controllers/orbController.ts";
import type { GlassMaterialProps } from "../core/presets.ts";
import { useGlassContainer, useGlassStage } from "../primitives/context.tsx";
import { useContainerController } from "../primitives/containerControllerContext.ts";
import { useStageController } from "../primitives/stageControllerContext.ts";
import { hasIcon, iconSlotContent, type GlassAccessibleName, type GlassIconInput } from "./iconSlot.ts";

export type GlassOrbSize = "sm" | "md" | "lg";

export interface GlassOrbProps
  extends GlassMaterialProps,
    Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  children?: ReactNode;
  /** Merges the orb with sibling surfaces inside a GlassContainer. */
  merged?: boolean;
  /** Horizontal offset in px when merged on Tier 0 (default -11). */
  mergeOffsetPx?: number;
  /** Diameter: sm 52px, md 56px, lg 60px (default, matches the compact tab bar). */
  size?: GlassOrbSize;
}

/**
 * An orb drawn from an icon. The orb is icon-only, so it needs an accessible name: `aria-label`
 * or `aria-labelledby`. `children`, when given, win over `icon`.
 */
export type GlassOrbIconProps = GlassOrbProps & { readonly icon: GlassIconInput } & GlassAccessibleName;

/**
 * Circular action button that can merge with sibling surfaces inside <GlassContainer>.
 * A React caller of `createOrbController` (`./controllers`): the controller lives as long as the
 * component, resolves the config while rendering, and runs the bake, merge flight, press, union
 * and Tier 0 work where this component's effects and handlers ran it.
 */
export function GlassOrb(props: GlassOrbIconProps): ReactElement;
export function GlassOrb(props: GlassOrbProps & { readonly icon?: undefined }): ReactElement;
export function GlassOrb({
  children,
  icon,
  merged = false,
  mergeOffsetPx = -11,
  size = "lg",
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
  className,
  style,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerLeave,
  onPointerCancel,
  ...rest
}: GlassOrbProps & { readonly icon?: GlassIconInput }): ReactElement {
  const stage = useGlassStage();
  const container = useGlassContainer();
  const stageController = useStageController();
  const containerController = useContainerController();
  // Two ids, in the order GlassOrb and then its glass hook called useId before, so both keep their
  // values: the bridge and union key (and icon ids) and the filter id seed.
  const orbId = useId();
  const glassId = useId();
  const btnRef = useRef<HTMLButtonElement>(null);
  const glowRef = useRef<HTMLSpanElement>(null);
  const localSvgRef = useRef<SVGSVGElement>(null);
  const [, setFlushRequests] = useState(0);
  const requestFlush = useCallback(() => setFlushRequests((n) => n + 1), []);

  const { hasStageSvg } = stage;

  // Every option, every render: one the caller leaves out means its default, not the last value.
  const input: OrbControllerOptions = {
    merged,
    mergeOffsetPx,
    size,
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
    stageView: stage,
    containerView: container,
  };

  const [orb] = useState(() =>
    createOrbController(
      { root: () => btnRef.current, glow: () => glowRef.current, localSvg: () => localSvgRef.current },
      stageController,
      containerController,
      input,
      { orbId, idBase: glassId, hostRenders: true, requestFlush },
    ),
  );
  const { config } = orb.render(input);

  // StrictMode's extra unmount cleans the effects up; the next update() runs them again.
  useEffect(() => () => orb.disconnect(), [orb]);
  useEffect(() => {
    orb.update(input);
  });

  const scrimStyle: CSSProperties =
    config.adaptiveContrast && stage.legibility
      ? {
          backgroundColor: `rgb(${stage.legibility.scrimRgb[0]} ${stage.legibility.scrimRgb[1]} ${stage.legibility.scrimRgb[2]})`,
          opacity: stage.legibility.scrimAlpha > 0.005 ? stage.legibility.scrimAlpha : 0,
        }
      : { opacity: 0 };

  return (
    <button
      ref={btnRef}
      type="button"
      className={`lgw-glass-surface lgw-orb lgw-orb--${size}${className ? ` ${className}` : ""}`}
      style={style}
      aria-pressed={rest["aria-pressed"] ?? merged}
      onPointerDown={(e) => {
        orb.pointerDown(e);
        onPointerDown?.(e);
      }}
      onPointerMove={(e) => {
        orb.pointerMove(e);
        onPointerMove?.(e);
      }}
      onPointerUp={(e) => {
        orb.release();
        onPointerUp?.(e);
      }}
      onPointerLeave={(e) => {
        orb.release();
        onPointerLeave?.(e);
      }}
      onPointerCancel={(e) => {
        orb.release();
        onPointerCancel?.(e);
      }}
      {...rest}
    >
      {!hasStageSvg && (
        <svg ref={localSvgRef} className="lgw-svg-host" aria-hidden="true" focusable="false" />
      )}
      <span className="lgw-scrim" style={scrimStyle} aria-hidden="true" />
      <span ref={glowRef} className="lgw-touch-glow" aria-hidden="true" />
      {children === undefined && hasIcon(icon) ? (
        <span className="lgw-orb__icon" aria-hidden="true" {...iconSlotContent(icon, `${orbId}-icon`)} />
      ) : (
        children
      )}
    </button>
  );
}
