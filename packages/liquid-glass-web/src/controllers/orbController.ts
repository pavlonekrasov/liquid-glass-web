import { animate, type AnimationPlaybackControls } from "motion";
import {
  blendSpringVelocity,
  gelatinousPull,
  glassDeformationForSize,
  velocityStretch,
} from "../core/motion.ts";
import { resolveGlassConfig, type GlassMaterialProps, type ResolvedGlassConfig } from "../core/presets.ts";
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
import { NO_CONTAINER_VIEW, readStageView, type ContainerView, type StageView } from "./views.ts";

/** The orb's diameter: sm 52px, md 56px, lg 60px (matches the compact tab bar). */
export type OrbSize = "sm" | "md" | "lg";

const ORB_SIZES: Record<OrbSize, number> = { sm: 52, md: 56, lg: 60 };

/** The nodes GlassOrb renders, as nodes or getters. */
export interface OrbNodes {
  /** The `<button class="lgw-glass-surface lgw-orb">`: it bakes, moves and joins the union. */
  readonly root: GlassNodeSource<HTMLElement>;
  /** The orb's `<span class="lgw-touch-glow">`. */
  readonly glow?: GlassNodeSource<HTMLElement>;
  /** The orb's own `<svg class="lgw-svg-host">`, used only with no stage. */
  readonly localSvg?: GlassNodeSource<SVGSVGElement>;
}

/** What `createOrbController` takes, and what `update()` changes (GlassOrb's props). */
export interface OrbControllerOptions extends GlassMaterialProps {
  /** Merges the orb with sibling surfaces inside a container. */
  readonly merged?: boolean;
  /** Horizontal offset in px when merged (default -11). */
  readonly mergeOffsetPx?: number;
  /** Diameter: sm 52px, md 56px, lg 60px (default). */
  readonly size?: OrbSize;
  /** The stage as this render sees it (React: the `GlassStageContext` value). Default: the stage's last commit. */
  readonly stageView?: StageView;
  /** The container as this render sees it (React: the `GlassContainerContext` value). Default: `container.view`. */
  readonly containerView?: ContainerView;
}

/** Fixed for an orb's whole life. */
export interface OrbControllerHooks extends GlassControllerScheduling {
  /** Stable id of this orb on the Tier 0 bridge and in the union (React passes `useId()`). */
  readonly orbId?: string;
  /** Stable seed for the glass filter id (React passes `useId()`). */
  readonly idBase?: string;
  /**
   * The host renders (React): it calls `render()` in its render phase, then `update()` in its
   * effect phase, and `update()` commits what that render derived. Without it, a flush renders and
   * commits at once.
   */
  readonly hostRenders?: boolean;
}

/** What GlassOrb derived while rendering. */
export interface OrbSnapshot {
  readonly config: ResolvedGlassConfig;
  /** Tier 0 draws the orb (no SVG bake, geometry goes to the stage's bridge). */
  readonly useHic: boolean;
  readonly frostOnly: boolean;
  /** The orb's diameter in px, from `size`. */
  readonly diameter: number;
}

/** A pointer position, from a DOM `PointerEvent` or a framework's event. */
export interface OrbPoint {
  readonly clientX: number;
  readonly clientY: number;
}

export interface OrbDiagnostics extends OrbSnapshot {
  /** The orb's last bake (`useLiquidGlass().diag`), null before the first and on Tier 0. */
  readonly glass: LiquidGlassDiagnostics | null;
  readonly pressed: boolean;
  /** The merge offset in px now (0 detached, `mergeOffsetPx` merged). */
  readonly offsetX: number;
  /** The press compression now (1 at rest). */
  readonly scale: number;
}

export interface OrbController extends GlassController<OrbControllerOptions, OrbDiagnostics> {
  /** Derives the snapshot for these options with no side effects (a host's render phase). */
  render(next?: Partial<OrbControllerOptions>): OrbSnapshot;
  /** A press starts: touch glow and press squash, and the release is watched on `window`. */
  pointerDown(point: OrbPoint): void;
  /** The pointer moves while pressed: gelatinous pull. */
  pointerMove(point: OrbPoint): void;
  /** The press ends (pointerup, pointerleave, pointercancel): springs back. */
  release(): void;
  /** Runs every effect cleanup and keeps the state (React StrictMode); the next `update()` runs them again. */
  disconnect(): void;
}

interface OrbState {
  readonly pressed: boolean;
  readonly diag: LiquidGlassDiagnostics | null;
}

let nextOrbSeq = 1;

/**
 * Circular action button: the bake (through `createGlassController`), the merge flight, the press
 * squash and pull, the union and Tier 0 registration. The body of `GlassOrb`, framework-free: its
 * state, callbacks and effects keep their order and dependency lists, and the springs are the same,
 * from vanilla `motion`. The container is handed in, not read from a context.
 */
export function createOrbController(
  nodes: OrbNodes,
  stageController: StageController | null,
  containerController: ContainerController | null,
  options: OrbControllerOptions = {},
  hooks: OrbControllerHooks = {},
): OrbController {
  const { orbId = `lgwo${nextOrbSeq++}`, idBase, hostRenders = false, requestFlush } = hooks;
  let input: OrbControllerOptions = options;
  let destroyed = false;
  let flushing = false;
  let pending = false;
  let microtaskQueued = false;

  const node = <T extends Element>(source: GlassNodeSource<T> | undefined) => ({
    get current() {
      return source === undefined ? null : readNode(source);
    },
  });
  const btnRef = node(nodes.root);
  const glowRef = node(nodes.glow);
  const localSvgRef = node(nodes.localSvg);
  // useLiquidGlass's svgHost: the stage's SVG host, or the orb's own.
  const svgHost = () => (stageController ? stageController.svgHost : localSvgRef.current);

  // GlassOrb's useState (pressed) and useLiquidGlass's (diag). Setters bail out on Object.is, as
  // React's do; `rendered` is what the last render saw, and what a commit uses.
  let latest: OrbState = { pressed: false, diag: null };
  let rendered = latest;

  const live = {
    current: {
      offsetX: (options.merged ?? false) ? (options.mergeOffsetPx ?? -11) : 0,
      vx: 0,
      lastOffsetTime: 0,
      scale: 1,
      pullX: 0,
      pullY: 0,
      pullSx: 1,
      pullSy: 1,
      flightSx: 1,
      flightSy: 1,
      startX: 0,
      startY: 0,
      pressed: false,
      touchX: 0,
      touchY: 0,
      touchGlow: 0,
    },
  };
  const offsetAnimRef: { current: AnimationPlaybackControls | null } = { current: null };
  const scaleAnimRef: { current: AnimationPlaybackControls | null } = { current: null };
  const pullAnimsRef: { current: AnimationPlaybackControls[] } = { current: [] };
  const glowAnimRef: { current: AnimationPlaybackControls | null } = { current: null };
  const releaseCleanupRef: { current: (() => void) | null } = { current: null };

  const configMemo = memoSlot<ResolvedGlassConfig>();
  const deformMemo = memoSlot<ReturnType<typeof glassDeformationForSize>>();
  const paintOrbMemo = memoSlot<(syncChrome?: boolean) => void>();
  const stopPullAnimsMemo = memoSlot<() => void>();
  const animateGlowMemo = memoSlot<(target: number) => void>();
  const springPullToRestMemo = memoSlot<() => void>();
  const releasePressMemo = memoSlot<() => void>();
  const glassMountEffect = effectSlot();
  const glassUpdateEffect = effectSlot();
  const offsetEffect = effectSlot();
  const scaleEffect = effectSlot();
  const unionEffect = effectSlot();
  const hicListenEffect = effectSlot();
  const hicPaintEffect = effectSlot();
  const unmountEffect = effectSlot();
  let glass: LiquidGlassController | null = null;
  let glassCreatedThisCommit = false;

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
  const setPressed = (next: boolean) => {
    if (Object.is(latest.pressed, next)) return;
    latest = { ...latest, pressed: next };
    invalidate();
  };
  const setDiag = (next: LiquidGlassDiagnostics | null) => {
    if (Object.is(latest.diag, next)) return;
    latest = { ...latest, diag: next };
    invalidate();
  };

  /** GlassOrb's render: everything it derived from its props, its stage and its container. */
  function derive(props: OrbControllerOptions, state: OrbState) {
    const {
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
    } = props;
    const stage = readStageView(stageController, props.stageView);
    const container = props.containerView ?? containerController?.view ?? NO_CONTAINER_VIEW;
    const { pressed } = state;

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
        stage.config,
      ],
      () =>
        resolveGlassConfig(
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
            optics,
          },
          stage.config,
        ),
    );

    const useHic = Boolean(stage.hicBridge);
    const frostOnly = stage.tier === "frost" || config.engine === "frost";
    const diameter = ORB_SIZES[size];
    const deform = memo(deformMemo, [diameter, config.pressCompression], () =>
      glassDeformationForSize(diameter, diameter, config.pressCompression),
    );

    // Every option, every commit, as useLiquidGlass passed them.
    const glassInput: GlassControllerOptions = {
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

    const { registerUnionElement, notifyUnionMove } = container;

    const paintOrb = memo(
      paintOrbMemo,
      [
        config.interactive,
        container.mergeRadius,
        container.morphGroup,
        deform.touchGlowRadius,
        notifyUnionMove,
        orbId,
        stage.hicBridge,
      ],
      () =>
        (syncChrome = false) => {
          const btn = btnRef.current;
          const {
            offsetX,
            scale,
            pullX,
            pullY,
            pullSx,
            pullSy,
            flightSx,
            flightSy,
            touchX,
            touchY,
            touchGlow,
          } = live.current;
          if (btn) {
            const tx = offsetX + pullX;
            const sx = scale * pullSx * flightSx;
            const sy = scale * pullSy * flightSy;
            btn.style.transform = `translate3d(${tx.toFixed(2)}px, ${pullY.toFixed(2)}px, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
          }
          if (!stage.hicBridge) {
            paintTouchGlow(
              glowRef.current,
              btn,
              touchX,
              touchY,
              deform.touchGlowRadius,
              config.interactive ? touchGlow : 0,
            );
            if (syncChrome) notifyUnionMove();
            return;
          }
          if (!btn) return;
          const r = btn.getBoundingClientRect();
          if (r.width <= 4 || r.height <= 4) {
            stage.hicBridge.removeSurface(`orb-${orbId}`);
            return;
          }
          const cx = r.left + r.width / 2;
          const cy = r.top + r.height / 2;
          stage.hicBridge.upsertSurface(`orb-${orbId}`, {
            kind: "glass",
            morphGroup: container.morphGroup,
            mergeK: container.mergeRadius,
            applyScrim: false,
            cx,
            cy,
            w: r.width,
            h: r.height,
            radius: Math.min(r.width, r.height) / 2,
            touchX: touchX || cx,
            touchY: touchY || cy,
            touchGlow: config.interactive ? touchGlow : 0,
            touchRadius: deform.touchGlowRadius,
          });
          if (syncChrome) stage.hicBridge.requestPaint();
        },
    );

    const stopPullAnims = memo(stopPullAnimsMemo, [], () => () => {
      for (const c of pullAnimsRef.current) c.stop();
      pullAnimsRef.current = [];
    });

    const animateGlow = memo(
      animateGlowMemo,
      [config.interactive, config.motion.springs.micro, paintOrb, stage.reducedMotion],
      () => (target: number) => {
        if (!config.interactive) return;
        glowAnimRef.current?.stop();
        if (stage.reducedMotion) {
          live.current.touchGlow = target > 0.5 ? 0.6 : 0;
          paintOrb(false);
          return;
        }
        glowAnimRef.current = animate(live.current.touchGlow, target, {
          ...config.motion.springs.micro,
          onUpdate: (v) => {
            live.current.touchGlow = v;
            paintOrb(false);
          },
        });
      },
    );

    const springPullToRest = memo(
      springPullToRestMemo,
      [config.motion.springs.interactive, paintOrb, stage.reducedMotion, stopPullAnims],
      () => () => {
        stopPullAnims();
        const l = live.current;
        if (
          Math.abs(l.pullX) < 0.01 &&
          Math.abs(l.pullY) < 0.01 &&
          Math.abs(l.pullSx - 1) < 0.0005 &&
          Math.abs(l.pullSy - 1) < 0.0005
        ) {
          return;
        }
        if (stage.reducedMotion) {
          l.pullX = 0;
          l.pullY = 0;
          l.pullSx = 1;
          l.pullSy = 1;
          paintOrb(true);
          return;
        }
        const sp = config.motion.springs.interactive;
        pullAnimsRef.current = [
          animate(l.pullX, 0, {
            ...sp,
            onUpdate: (v) => {
              l.pullX = v;
              paintOrb(true);
            },
          }),
          animate(l.pullY, 0, {
            ...sp,
            onUpdate: (v) => {
              l.pullY = v;
              paintOrb(true);
            },
          }),
          animate(l.pullSx, 1, {
            ...sp,
            onUpdate: (v) => {
              l.pullSx = v;
              paintOrb(true);
            },
          }),
          animate(l.pullSy, 1, {
            ...sp,
            onUpdate: (v) => {
              l.pullSy = v;
              paintOrb(true);
            },
          }),
        ];
      },
    );

    const releasePress = memo(releasePressMemo, [animateGlow, springPullToRest], () => () => {
      if (!live.current.pressed) return;
      live.current.pressed = false;
      releaseCleanupRef.current?.();
      releaseCleanupRef.current = null;
      setPressed(false);
      animateGlow(0);
      springPullToRest();
    });

    return {
      merged,
      mergeOffsetPx,
      stage,
      container,
      pressed,
      config,
      useHic,
      frostOnly,
      diameter,
      deform,
      glassInput,
      registerUnionElement,
      notifyUnionMove,
      paintOrb,
      stopPullAnims,
      animateGlow,
      releasePress,
    };
  }

  type Derived = ReturnType<typeof derive>;
  let current: Derived | null = null;

  /** GlassOrb's effects (useLiquidGlass's two first), in its order, with its dependency lists. */
  function commit(derived: Derived) {
    const {
      merged,
      mergeOffsetPx,
      stage,
      container,
      pressed,
      config,
      useHic,
      frostOnly,
      deform,
      glassInput,
      registerUnionElement,
      notifyUnionMove,
      paintOrb,
      stopPullAnims,
    } = derived;

    commitEffects([
      // useLiquidGlass: the orb's glass controller lives as long as the orb.
      [
        glassMountEffect,
        [],
        () => {
          const { config: initialConfig, svgHost: initialSvgHost, ...initialOptions } = glassInput;
          const controller = createGlassController(() => btnRef.current, initialSvgHost, initialConfig, {
            ...initialOptions,
            idBase,
            onDiagnostics: setDiag,
            requestFlush: invalidate,
          });
          glass = controller;
          glassCreatedThisCommit = true;
          return () => {
            controller.destroy();
            glass = null;
          };
        },
      ],
      [
        glassUpdateEffect,
        null,
        () => {
          // The commit that created the glass already committed these options (F-1.1 trap 1).
          if (glassCreatedThisCommit) {
            glassCreatedThisCommit = false;
            return;
          }
          glass?.update(glassInput);
        },
      ],
      // Merge / detach spring with mid-flight velocity handoff and velocity-driven squash/stretch
      [
        offsetEffect,
        [
          merged,
          mergeOffsetPx,
          config.interactive,
          config.motion.elasticity,
          config.motion.springs.morph,
          deform.crossAxisRatio,
          deform.maxVelocityStretch,
          stage.reducedMotion,
          useHic,
          paintOrb,
        ],
        () => {
          offsetAnimRef.current?.stop();
          offsetAnimRef.current = null;

          const targetOffset = merged ? mergeOffsetPx : 0;
          const l = live.current;

          if (stage.reducedMotion) {
            l.offsetX = targetOffset;
            l.vx = 0;
            l.flightSx = 1;
            l.flightSy = 1;
            paintOrb(true);
            return;
          }

          if (Math.abs(l.offsetX - targetOffset) < 0.05 && Math.abs(l.vx) < 5) {
            l.offsetX = targetOffset;
            l.vx = 0;
            l.flightSx = 1;
            l.flightSy = 1;
            paintOrb(true);
            return;
          }

          const initialVelocity = Math.abs(l.vx) > 20 ? l.vx : undefined;
          l.lastOffsetTime = performance.now();
          const maxFlightStretch = deform.maxVelocityStretch * config.motion.elasticity * 0.75;

          offsetAnimRef.current = animate(l.offsetX, targetOffset, {
            ...config.motion.springs.morph,
            ...(initialVelocity !== undefined ? { velocity: initialVelocity } : {}),
            onUpdate: (v) => {
              const now = performance.now();
              const dt = Math.max(8, now - l.lastOffsetTime);
              const vx = blendSpringVelocity(l.offsetX, v, dt);
              l.offsetX = v;
              l.vx = vx;
              l.lastOffsetTime = now;
              if (config.interactive && maxFlightStretch > 0) {
                const stretch = velocityStretch(vx / 1000, maxFlightStretch);
                l.flightSx = 1 + stretch;
                l.flightSy = 1 - stretch * deform.crossAxisRatio;
              } else {
                l.flightSx = 1;
                l.flightSy = 1;
              }
              paintOrb(true);
            },
            onComplete: () => {
              l.offsetX = targetOffset;
              l.vx = 0;
              l.flightSx = 1;
              l.flightSy = 1;
              paintOrb(true);
            },
          });
        },
      ],
      // Tactile press compression spring
      [
        scaleEffect,
        [
          pressed,
          config.interactive,
          config.pressCompression,
          config.motion.springs.micro,
          deform.pressScale,
          stage.reducedMotion,
          paintOrb,
        ],
        () => {
          scaleAnimRef.current?.stop();
          scaleAnimRef.current = null;
          const targetScale =
            pressed && config.interactive && config.pressCompression ? deform.pressScale : 1;

          if (stage.reducedMotion) {
            live.current.scale = targetScale;
            paintOrb(true);
            return;
          }

          scaleAnimRef.current = animate(live.current.scale, targetScale, {
            ...config.motion.springs.micro,
            onUpdate: (v) => {
              live.current.scale = v;
              paintOrb(true);
            },
          });
        },
      ],
      [
        unionEffect,
        [useHic, frostOnly, container.mergeRadius, orbId, registerUnionElement, notifyUnionMove],
        () => {
          if (useHic || frostOnly || container.mergeRadius <= 0) return;
          const key = `orb-${orbId}`;
          registerUnionElement(key, btnRef.current);
          const raf = requestAnimationFrame(() => notifyUnionMove());
          return () => {
            cancelAnimationFrame(raf);
            registerUnionElement(key, null);
          };
        },
      ],
      [
        hicListenEffect,
        [stage.hicBridge, orbId, paintOrb],
        () => {
          const bridge = stage.hicBridge;
          if (!bridge) return;
          const onResize = () => paintOrb(false);
          window.addEventListener("resize", onResize);
          return () => {
            window.removeEventListener("resize", onResize);
            bridge.removeSurface(`orb-${orbId}`);
          };
        },
      ],
      [
        hicPaintEffect,
        [stage.hicBridge, stage.layoutVersion, paintOrb],
        () => {
          if (!stage.hicBridge) return;
          paintOrb(false);
          const raf = requestAnimationFrame(() => paintOrb(false));
          return () => cancelAnimationFrame(raf);
        },
      ],
      [
        unmountEffect,
        [stopPullAnims],
        () => () => {
          releaseCleanupRef.current?.();
          releaseCleanupRef.current = null;
          offsetAnimRef.current?.stop();
          scaleAnimRef.current?.stop();
          stopPullAnims();
          glowAnimRef.current?.stop();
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
      const derived = derive(input, rendered);
      current = derived;
      commit(derived);
    } finally {
      flushing = false;
    }
  }

  /** The last render's callbacks and values, as the host's event handlers of that render had them. */
  const lastRender = () => current ?? derive(input, rendered);

  const disconnect = () => {
    teardownEffects([
      glassMountEffect,
      glassUpdateEffect,
      offsetEffect,
      scaleEffect,
      unionEffect,
      hicListenEffect,
      hicPaintEffect,
      unmountEffect,
    ]);
    glassCreatedThisCommit = false;
  };

  const snapshotOf = (d: Derived): OrbSnapshot => ({
    config: d.config,
    useHic: d.useHic,
    frostOnly: d.frostOnly,
    diameter: d.diameter,
  });

  const controller: OrbController = {
    get el() {
      return btnRef.current;
    },
    render(next = {}) {
      rendered = latest;
      const derived = derive({ ...input, ...next }, rendered);
      current = derived;
      return snapshotOf(derived);
    },
    update(next) {
      if (destroyed) return;
      input = { ...input, ...next };
      flush();
    },
    pointerDown(e) {
      if (destroyed) return;
      const { stopPullAnims, animateGlow, releasePress } = lastRender();
      live.current.pressed = true;
      live.current.startX = e.clientX;
      live.current.startY = e.clientY;
      live.current.touchX = e.clientX;
      live.current.touchY = e.clientY;
      stopPullAnims();
      setPressed(true);
      animateGlow(1);
      releaseCleanupRef.current?.();
      const onUp = () => releasePress();
      window.addEventListener("pointerup", onUp, { once: true });
      window.addEventListener("pointercancel", onUp, { once: true });
      releaseCleanupRef.current = () => {
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
      };
    },
    pointerMove(e) {
      if (destroyed) return;
      const { stage, config, diameter, paintOrb } = lastRender();
      if (live.current.pressed) {
        live.current.touchX = e.clientX;
        live.current.touchY = e.clientY;
        if (config.interactive && !stage.reducedMotion && config.motion.elasticity > 0) {
          const pull = gelatinousPull(
            e.clientX - live.current.startX,
            e.clientY - live.current.startY,
            diameter,
            diameter,
            config.motion.elasticity,
          );
          live.current.pullX = pull.tx;
          live.current.pullY = pull.ty;
          live.current.pullSx = pull.sx;
          live.current.pullSy = pull.sy;
        }
        paintOrb(true);
      }
    },
    release() {
      if (destroyed) return;
      lastRender().releasePress();
    },
    disconnect,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      disconnect();
    },
    getDiagnostics() {
      const d = lastRender();
      return {
        ...snapshotOf(d),
        glass: latest.diag,
        pressed: latest.pressed,
        offsetX: live.current.offsetX,
        scale: live.current.scale,
      };
    },
  };
  if (!hostRenders) flush();
  return controller;
}
