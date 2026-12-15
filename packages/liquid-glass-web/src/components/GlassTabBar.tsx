"use client";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  createTabBarController,
  type TabBarControllerOptions,
} from "../controllers/tabBarController.ts";
import type { AdaptiveLegibilityResult } from "../core/legibility.ts";
import type { GlassActivePillStyle, GlassMaterialProps } from "../core/presets.ts";
import type { LiquidGlassDiagnostics } from "../controllers/glassController.ts";
import { useGlassContainer, useGlassStage } from "../primitives/context.tsx";
import { useContainerController } from "../primitives/containerControllerContext.ts";
import { useStageBaseConfig, useStageController } from "../primitives/stageControllerContext.ts";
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

function tabIconContent(tab: GlassTabItem, active: boolean, idScope: string) {
  const icon = active && tab.activeIcon !== undefined ? tab.activeIcon : tab.icon;
  if (!icon) return { children: null };
  return iconSlotContent(typeof icon === "function" ? icon(active) : icon, idScope);
}

const hasTabIcon = (tab: GlassTabItem) => tab.icon !== undefined || tab.activeIcon !== undefined;

/**
 * Glass tab bar (role="tablist"). The active tab rests under a pill that lifts into a refracting
 * loupe on press or drag.
 * A React caller of `createTabBarController` (`./controllers`): the controller lives as long as the
 * component, resolves the config while rendering, and runs the bakes, legibility, paint, springs,
 * drag, loupe cutout and Tier 0 work where this component's layout effect, effects and handlers ran them.
 */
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
  const stageController = useStageController();
  const containerController = useContainerController();
  // Three ids, in the order GlassTabBar and then its two glass hooks called useId before, so all
  // keep their values: the bridge and union key (and icon ids), the bar's and the loupe's filter seeds.
  const instanceId = useId();
  const barGlassId = useId();
  const loupeGlassId = useId();
  const stageBaseConfig = useStageBaseConfig();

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
  const [, setFlushRequests] = useState(0);
  const requestFlush = useCallback(() => setFlushRequests((n) => n + 1), []);

  const { hasStageSvg } = stage;

  // Every option, every render: one the caller leaves out means its default, not the last value.
  const input: TabBarControllerOptions = {
    items,
    value,
    onChange,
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
    activePill,
    parkedLoupe,
    onDiagnostics,
    stageView: stage,
    stageBaseConfig,
    containerView: container,
  };

  const [tabBar] = useState(() =>
    createTabBarController(
      {
        root: () => wrapRef.current,
        bar: () => pillRef.current,
        barGlow: () => barGlowRef.current,
        track: () => trackRef.current,
        thumb: () => restThumbRef.current,
        tabs: () => tabRefs.current,
        loupe: () => loupeRef.current,
        loupeGlow: () => loupeGlowRef.current,
        ghostBar: () => ghostBarRef.current,
        localSvg: () => localSvgRef.current,
      },
      stageController,
      containerController,
      input,
      { instanceId, barIdBase: barGlassId, loupeIdBase: loupeGlassId, hostRenders: true, requestFlush },
    ),
  );
  const {
    config,
    activeIndex: activeIdx,
    shownIndex: shownTab,
    scrubbing,
    loupeLifted,
    isRefractingLoupe,
    isSolidPill,
    useContentPath,
    legibility: activeLegibility,
  } = tabBar.render(input);

  useLayoutEffect(() => {
    tabBar.layout(input);
  });
  // StrictMode's extra unmount cleans the effects up; the next update() runs them again.
  useEffect(() => () => tabBar.disconnect(), [tabBar]);
  useEffect(() => {
    tabBar.update(input);
  });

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
          onKeyDown={(e) => tabBar.keyDown(e)}
          onPointerDown={(e) => tabBar.pointerDown(e)}
          onPointerMove={(e) => tabBar.pointerMove(e)}
          onPointerUp={(e) => tabBar.pointerUp(e)}
          onPointerCancel={(e) => tabBar.pointerCancel(e)}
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
                onClick={() => tabBar.tabClick(idx)}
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
