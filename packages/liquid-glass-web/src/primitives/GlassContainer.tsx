"use client";

import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  createContainerController,
  type ContainerControllerOptions,
} from "../controllers/containerController.ts";
import { GLASS_PHYSICS } from "../core/motion.ts";
import { GlassContainerContext, useGlassStage } from "./context.tsx";
import { GlassContainerControllerContext } from "./containerControllerContext.ts";
import { useStageController } from "./stageControllerContext.ts";

export interface GlassContainerProps {
  /** Group name (e.g. "nav"). */
  id?: string;
  /** Merge radius in px (default 22). */
  mergeRadius?: number;
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
}

/**
 * Like SwiftUI's GlassEffectContainer: up to 8 glass children inside it merge into one
 * continuous `polySmin` liquid-glass shape on Tier 0, Tier 1, and Tier 2.
 * A React caller of `createContainerController` (`./controllers`): the controller lives as long as
 * the component, derives the container context while rendering, and runs the layout effect and
 * the effects where this component ran them.
 */
export function GlassContainer({
  id,
  mergeRadius = GLASS_PHYSICS.sminMergeRadiusPx,
  children,
  className,
  style,
}: GlassContainerProps) {
  const autoId = useId();
  const stage = useGlassStage();
  const stageController = useStageController();

  const containerRef = useRef<HTMLDivElement>(null);
  const unionWrapRef = useRef<HTMLDivElement>(null);
  const unionBackdropRef = useRef<HTMLDivElement>(null);
  const unionMirrorCanvasRef = useRef<HTMLCanvasElement>(null);
  const surfaceCanvasRef = useRef<HTMLCanvasElement>(null);
  const maskSvgRef = useRef<SVGSVGElement>(null);
  const maskElRef = useRef<SVGMaskElement>(null);
  const maskPathRef = useRef<SVGPathElement>(null);
  const localSvgRef = useRef<SVGSVGElement>(null);

  // Every option, every render. The stage values are this render's, from the stage context.
  const input: ContainerControllerOptions = { id, mergeRadius, stageView: stage };

  // Children read the container context in their first render, so the container is created while
  // rendering. It touches nothing until its effects run.
  const [container] = useState(() =>
    createContainerController(
      {
        container: () => containerRef.current,
        unionWrap: () => unionWrapRef.current,
        unionBackdrop: () => unionBackdropRef.current,
        unionMirror: () => unionMirrorCanvasRef.current,
        surfaceCanvas: () => surfaceCanvasRef.current,
        maskSvg: () => maskSvgRef.current,
        mask: () => maskElRef.current,
        maskPath: () => maskPathRef.current,
        localSvg: () => localSvgRef.current,
      },
      stageController,
      input,
      { idBase: autoId, hostRenders: true },
    ),
  );
  const { view, resolvedId, enableCssUnion, unionMaskId } = container.render(input);

  useLayoutEffect(() => {
    container.layout(input);
  });
  // StrictMode's extra unmount cleans the effects up; the next update() runs them again.
  useEffect(() => () => container.disconnect(), [container]);
  useEffect(() => {
    container.update(input);
  });

  return (
    <GlassContainerControllerContext.Provider value={container}>
      <GlassContainerContext.Provider value={view}>
        <div
          ref={containerRef}
          className={className ? `lgw-container ${className}` : "lgw-container"}
          data-lgw-container={resolvedId}
          style={style}
        >
          {enableCssUnion && (
            <>
              {!stage.hasStageSvg && (
                <svg ref={localSvgRef} className="lgw-svg-host" aria-hidden="true" focusable="false" />
              )}
              <svg
                ref={maskSvgRef}
                className="lgw-svg-host"
                aria-hidden="true"
                focusable="false"
              >
                <mask
                  ref={maskElRef}
                  id={unionMaskId}
                  maskUnits="userSpaceOnUse"
                  maskContentUnits="userSpaceOnUse"
                  x="0"
                  y="0"
                  width="0"
                  height="0"
                >
                  <path ref={maskPathRef} fill="#fff" />
                </mask>
              </svg>
              <div
                ref={unionWrapRef}
                className="lgw-container__union"
                style={{ display: "none" }}
                aria-hidden="true"
              >
                {/* Live backdrop-filter masked synchronously via inline DOM <mask> */}
                <div ref={unionBackdropRef} className="lgw-container__union-backdrop" />

                {/* Tier 2 GPU-refracted polySmin meniscus backdrop (Safari, iOS, Firefox) */}
                <canvas
                  ref={unionMirrorCanvasRef}
                  className="lgw-container__union-mirror"
                  hidden
                />

                {/* Full-DPR WebGL2 pure-SDF outer shadow + Beer–Lambert + 3D Schlick Fresnel */}
                <canvas
                  ref={surfaceCanvasRef}
                  className="lgw-container__union-surface lgw-container__union-optics"
                />
              </div>
            </>
          )}
          {children}
        </div>
      </GlassContainerContext.Provider>
    </GlassContainerControllerContext.Provider>
  );
}
