"use client";

import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import {
  createScrollEdgeController,
  type ScrollEdgeControllerOptions,
} from "../controllers/scrollEdgeController.ts";
import { useGlassStage } from "../primitives/context.tsx";
import { useStageController } from "../primitives/stageControllerContext.ts";

export interface GlassScrollEdgeProps {
  /** Edge the effect sits on (default "bottom"). */
  readonly position?: "bottom" | "top";
  /** Band height in CSS pixels (default 112). */
  readonly height?: number;
  /** CSS color of the tonal fade behind the blur bands. */
  readonly tintColor?: string;
  /** Keep the effect visible when scrolled all the way to the edge (default false). */
  readonly alwaysVisible?: boolean;
  /** Distance in px over which the effect fades near the scroll edge (default 72). */
  readonly fadeDistance?: number;
  readonly className?: string;
  readonly style?: CSSProperties;
}

/**
 * Progressive blur at a scroll edge that fades out as content reaches the boundary.
 * Turns off under prefers-reduced-transparency and forced-colors.
 * A React caller of `createScrollEdgeController` (`./controllers`): the controller lives as long
 * as the component, and measures the scroll where this component's effect did.
 */
export function GlassScrollEdge({
  position = "bottom",
  height = 112,
  tintColor = "var(--bg, #faf8f4)",
  alwaysVisible = false,
  fadeDistance = 72,
  className,
  style,
}: GlassScrollEdgeProps) {
  const stage = useGlassStage();
  const stageController = useStageController();
  const edgeRef = useRef<HTMLDivElement>(null);
  const [, setFlushRequests] = useState(0);
  const requestFlush = useCallback(() => setFlushRequests((n) => n + 1), []);

  // Every option, every render: one the caller leaves out means its default, not the last value.
  const input: ScrollEdgeControllerOptions = {
    position,
    height,
    tintColor,
    alwaysVisible,
    fadeDistance,
    stageView: stage,
  };

  const [edge] = useState(() =>
    createScrollEdgeController({ root: () => edgeRef.current }, stageController, input, {
      hostRenders: true,
      requestFlush,
    }),
  );
  const snapshot = edge.render(input);

  // StrictMode's extra unmount cleans the effect up; the next update() runs it again.
  useEffect(() => () => edge.disconnect(), [edge]);
  useEffect(() => {
    edge.update(input);
  });

  const edgeStyle = {
    height: `${snapshot.height}px`,
    "--lgw-edge-tint": tintColor,
    "--lgw-edge-opacity": snapshot.opacity,
    ...style,
  } as CSSProperties;

  return (
    <div
      ref={edgeRef}
      className={`lgw-scroll-edge lgw-scroll-edge--${position}${className ? ` ${className}` : ""}`}
      style={edgeStyle}
      data-lgw-scroll-edge={position}
      aria-hidden="true"
    >
      <span className="lgw-scroll-edge__band lgw-scroll-edge__band--far" />
      <span className="lgw-scroll-edge__band lgw-scroll-edge__band--mid" />
      <span className="lgw-scroll-edge__band lgw-scroll-edge__band--near" />
      <span className="lgw-scroll-edge__tint" />
    </div>
  );
}
