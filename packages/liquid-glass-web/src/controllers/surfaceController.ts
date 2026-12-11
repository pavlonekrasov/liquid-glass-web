import { animate, type AnimationPlaybackControls } from "motion";
import { gelatinousPull, glassDeformationForSize } from "../core/motion.ts";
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

/** What `createSurfaceController` takes, and what `update()` changes (GlassSurface's props). */
export interface SurfaceControllerOptions extends GlassMaterialProps {
  /** Applies the stage's legibility scrim to this surface (default true). */
  readonly applyScrim?: boolean;
  /** Corner radius the host renders (CSS px or length). A change re-measures the union and Tier 0. */
  readonly radius?: number | string;
  /** The host's extra class names. A change re-measures the union and Tier 0. */
  readonly className?: string;
  /** The host's own inline `transform`: press motion is appended to it, and it is restored at rest. */
  readonly transform?: string;
  /** The host's inline corner radii. A change re-measures the union and Tier 0. */
  readonly borderRadius?: string | number;
  readonly borderTopLeftRadius?: string | number;
  readonly borderStartStartRadius?: string | number;
  /** Called with each bake's diagnostics, one commit after it lands (null before the first). */
  readonly onDiagnostics?: (diag: LiquidGlassDiagnostics | null) => void;
  /** The stage as this render sees it (React: the `GlassStageContext` value). Default: the stage's last commit. */
  readonly stageView?: StageView;
  /** The container as this render sees it (React: the `GlassContainerContext` value). Default: `container.view`. */
  readonly containerView?: ContainerView;
}

/** Fixed for a surface's whole life. */
export interface SurfaceControllerHooks extends GlassControllerScheduling {
  /** Stable seed for the glass filter id (React passes `useId()`). */
  readonly idBase?: string;
  /** Stable id of this surface on the Tier 0 bridge (React passes `useId()`). */
  readonly surfaceId?: string;
  /** The surface's `<span class="lgw-touch-glow">`. */
  readonly glow?: GlassNodeSource<HTMLElement>;
  /** The surface's own `<svg class="lgw-svg-host">`, used only with no stage. */
  readonly localSvg?: GlassNodeSource<SVGSVGElement>;
  /**
   * The host renders (React): it calls `render()` in its render phase, then `update()` in its
   * effect phase, and `update()` commits what that render derived. Without it, a flush renders and
   * commits at once.
   */
  readonly hostRenders?: boolean;
}

/** What GlassSurface derived while rendering. */
export interface SurfaceSnapshot {
  readonly config: ResolvedGlassConfig;
  /** Tier 0 draws this surface (no SVG bake, geometry goes to the stage's bridge). */
  readonly useHic: boolean;
  readonly frostOnly: boolean;
}

/** A pointer position, from a DOM `PointerEvent` or a framework's event. */
export interface SurfacePoint {
  readonly clientX: number;
  readonly clientY: number;
}

export interface SurfaceController
  extends GlassController<SurfaceControllerOptions, LiquidGlassDiagnostics | null> {
  /** Derives the snapshot for these options with no side effects (a host's render phase). */
  render(next?: Partial<SurfaceControllerOptions>): SurfaceSnapshot;
  /** A press starts: touch glow and press squash, and the release is watched on `window`. */
  pointerDown(point: SurfacePoint): void;
  /** The pointer moves while pressed: gelatinous pull. */
  pointerMove(point: SurfacePoint): void;
  /** The press ends (pointerup, pointerleave, pointercancel): springs back. */
  release(): void;
  /** Runs every effect cleanup and keeps the state (React StrictMode); the next `update()` runs them again. */
  disconnect(): void;
}

interface SurfaceState {
  readonly diag: LiquidGlassDiagnostics | null;
}

let nextSurfaceSeq = 1;

/**
 * Glass surface: the bake (through `createGlassController`), the union and Tier 0 registration,
 * and the press feel. The body of `GlassSurface`, framework-free: its state, callbacks and effects
 * keep their order and dependency lists, and the springs are the same, from vanilla `motion`.
 */
export function createSurfaceController(
  target: GlassNodeSource<HTMLElement>,
  stageController: StageController | null,
  containerController: ContainerController | null,
  options: SurfaceControllerOptions = {},
  hooks: SurfaceControllerHooks = {},
): SurfaceController {
  const {
    idBase,
    surfaceId = `lgws${nextSurfaceSeq++}`,
    glow,
    localSvg,
    hostRenders = false,
    requestFlush,
  } = hooks;
  let input: SurfaceControllerOptions = options;
  let destroyed = false;
  let flushing = false;
  let pending = false;
  let microtaskQueued = false;

  const elRef = {
    get current() {
      return readNode(target);
    },
  };
  const glowRef = {
    get current() {
      return glow === undefined ? null : readNode(glow);
    },
  };
  // useLiquidGlass's svgHost: the stage's SVG host, or the surface's own.
  const svgHost = () =>
    stageController ? stageController.svgHost : localSvg === undefined ? null : readNode(localSvg);

  // What useLiquidGlass kept in useState (its diag). Setters bail out on Object.is, as React's do;
  // `rendered` is what the last render saw, and what a commit uses.
  let latest: SurfaceState = { diag: null };
  let rendered = latest;

  const touchRef = {
    current: {
      x: 0,
      y: 0,
      startX: 0,
      startY: 0,
      glow: 0,
      scale: 1,
      tx: 0,
      ty: 0,
      sx: 1,
      sy: 1,
      pressed: false,
    },
  };
  const glowAnimRef: { current: AnimationPlaybackControls | null } = { current: null };
  const deformAnimsRef: { current: AnimationPlaybackControls[] } = { current: [] };
  const releaseCleanupRef: { current: (() => void) | null } = { current: null };
  const baseTransformRef = { current: options.transform ?? "" };

  const configMemo = memoSlot<ResolvedGlassConfig>();
  const pushHicMemo = memoSlot<() => void>();
  const stopDeformAnimsMemo = memoSlot<() => void>();
  const animateGlowMemo = memoSlot<(target: number) => void>();
  type SpringDeformTo = (
    targetScale: number,
    targetTx: number,
    targetTy: number,
    targetSx: number,
    targetSy: number,
    release: boolean,
  ) => void;
  const springDeformToMemo = memoSlot<SpringDeformTo>();
  const releasePressMemo = memoSlot<() => void>();
  const glassMountEffect = effectSlot();
  const glassUpdateEffect = effectSlot();
  const diagEffect = effectSlot();
  const unionRegisterEffect = effectSlot();
  const unionNotifyEffect = effectSlot();
  const hicBridgeEffect = effectSlot();
  const hicPushEffect = effectSlot();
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
  const setDiag = (next: LiquidGlassDiagnostics | null) => {
    if (Object.is(latest.diag, next)) return;
    latest = { ...latest, diag: next };
    invalidate();
  };

  /** GlassSurface's render: everything it derived from its props, its stage and its container. */
  function derive(props: SurfaceControllerOptions, state: SurfaceState) {
    const {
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
      onDiagnostics,
      radius,
      className,
    } = props;
    const applyScrim = props.applyScrim ?? true;
    const stage = readStageView(stageController, props.stageView);
    const container = props.containerView ?? containerController?.view ?? NO_CONTAINER_VIEW;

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

    baseTransformRef.current = props.transform ?? "";

    const { registerUnionElement, notifyUnionMove } = container;

    const pushHic = memo(
      pushHicMemo,
      [
        applyScrim,
        config.interactive,
        config.pressCompression,
        container.mergeRadius,
        container.morphGroup,
        notifyUnionMove,
        stage.hicBridge,
        surfaceId,
      ],
      () => () => {
        const el = elRef.current;
        const t = touchRef.current;

        if (el) {
          const atRest =
            Math.abs(t.tx) < 0.01 &&
            Math.abs(t.ty) < 0.01 &&
            Math.abs(t.scale * t.sx - 1) < 0.0005 &&
            Math.abs(t.scale * t.sy - 1) < 0.0005;
          if (atRest) {
            if (el.style.transform !== baseTransformRef.current) {
              el.style.transform = baseTransformRef.current;
            }
          } else {
            const motionTransform = `translate3d(${t.tx.toFixed(2)}px, ${t.ty.toFixed(2)}px, 0) scale(${(t.scale * t.sx).toFixed(4)}, ${(t.scale * t.sy).toFixed(4)})`;
            el.style.transform = baseTransformRef.current
              ? `${baseTransformRef.current} ${motionTransform}`
              : motionTransform;
          }
        }

        const bridge = stage.hicBridge;
        if (!bridge) {
          if (el) {
            const deform = glassDeformationForSize(
              el.offsetWidth || 160,
              el.offsetHeight || 56,
              config.pressCompression,
            );
            paintTouchGlow(
              glowRef.current,
              el,
              t.x,
              t.y,
              deform.touchGlowRadius,
              config.interactive ? t.glow : 0,
            );
          }
          notifyUnionMove();
          return;
        }
        if (!el) return;
        const r = el.getBoundingClientRect();
        if (r.width <= 2 || r.height <= 2) return;
        const cs = getComputedStyle(el);
        const firstR = cs.borderTopLeftRadius.trim().split(/\s+/)[0] ?? "";
        const parsedR = Number.parseFloat(firstR);
        const cssR = Number.isFinite(parsedR)
          ? firstR.endsWith("%")
            ? (parsedR / 100) * r.width
            : parsedR
          : Math.min(r.width, r.height) / 2;
        const effR = Math.max(0, Math.min(cssR, r.width / 2, r.height / 2));
        const deform = glassDeformationForSize(r.width, r.height, config.pressCompression);
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;

        bridge.upsertSurface(`surface-${surfaceId}`, {
          kind: "glass",
          morphGroup: container.morphGroup,
          mergeK: container.mergeRadius,
          applyScrim,
          cx,
          cy,
          w: r.width,
          h: r.height,
          radius: effR,
          touchX: t.x || cx,
          touchY: t.y || cy,
          touchGlow: config.interactive ? t.glow : 0,
          touchRadius: deform.touchGlowRadius,
        });
      },
    );

    const styleBorderRadius = props.borderRadius;
    const styleTopLeftRadius = props.borderTopLeftRadius;
    const styleStartStartRadius = props.borderStartStartRadius;

    const stopDeformAnims = memo(stopDeformAnimsMemo, [], () => () => {
      for (const c of deformAnimsRef.current) c.stop();
      deformAnimsRef.current = [];
    });

    const animateGlow = memo(
      animateGlowMemo,
      [config.interactive, config.motion.springs.micro, pushHic, stage.reducedMotion],
      () => (target: number) => {
        if (!config.interactive) return;
        glowAnimRef.current?.stop();
        if (stage.reducedMotion) {
          touchRef.current.glow = target > 0.5 ? 0.5 : 0;
          pushHic();
          return;
        }
        glowAnimRef.current = animate(touchRef.current.glow, target, {
          ...config.motion.springs.micro,
          onUpdate: (v) => {
            touchRef.current.glow = v;
            pushHic();
          },
        });
      },
    );

    const springDeformTo = memo(
      springDeformToMemo,
      [
        config.interactive,
        config.motion.springs.interactive,
        config.motion.springs.micro,
        pushHic,
        stage.reducedMotion,
        stopDeformAnims,
      ],
      (): SpringDeformTo =>
        (targetScale, targetTx, targetTy, targetSx, targetSy, release) => {
          stopDeformAnims();
          const t = touchRef.current;
          if (stage.reducedMotion || !config.interactive) {
            t.scale = 1;
            t.tx = 0;
            t.ty = 0;
            t.sx = 1;
            t.sy = 1;
            pushHic();
            return;
          }
          const sp = release ? config.motion.springs.interactive : config.motion.springs.micro;
          deformAnimsRef.current = [
            animate(t.scale, targetScale, {
              ...sp,
              onUpdate: (v) => {
                t.scale = v;
                pushHic();
              },
            }),
            animate(t.tx, targetTx, {
              ...sp,
              onUpdate: (v) => {
                t.tx = v;
                pushHic();
              },
            }),
            animate(t.ty, targetTy, {
              ...sp,
              onUpdate: (v) => {
                t.ty = v;
                pushHic();
              },
            }),
            animate(t.sx, targetSx, {
              ...sp,
              onUpdate: (v) => {
                t.sx = v;
                pushHic();
              },
            }),
            animate(t.sy, targetSy, {
              ...sp,
              onUpdate: (v) => {
                t.sy = v;
                pushHic();
              },
            }),
          ];
        },
    );

    const releasePress = memo(releasePressMemo, [animateGlow, springDeformTo], () => () => {
      if (!touchRef.current.pressed) return;
      touchRef.current.pressed = false;
      releaseCleanupRef.current?.();
      releaseCleanupRef.current = null;
      animateGlow(0);
      springDeformTo(1, 0, 0, 1, 1, true);
    });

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

    return {
      stage,
      container,
      config,
      useHic,
      frostOnly,
      glassInput,
      diag: state.diag,
      onDiagnostics,
      radius,
      className,
      styleBorderRadius,
      styleTopLeftRadius,
      styleStartStartRadius,
      registerUnionElement,
      notifyUnionMove,
      pushHic,
      stopDeformAnims,
      animateGlow,
      springDeformTo,
      releasePress,
    };
  }

  type Derived = ReturnType<typeof derive>;
  let current: Derived | null = null;

  /** GlassSurface's effects (useLiquidGlass's two first), in its order, with its dependency lists. */
  function commit(derived: Derived) {
    const {
      stage,
      container,
      useHic,
      frostOnly,
      glassInput,
      diag,
      onDiagnostics,
      radius,
      className,
      styleBorderRadius,
      styleTopLeftRadius,
      styleStartStartRadius,
      registerUnionElement,
      notifyUnionMove,
      pushHic,
      stopDeformAnims,
    } = derived;

    commitEffects([
      // useLiquidGlass: the glass controller lives as long as the surface.
      [
        glassMountEffect,
        [],
        () => {
          const { config: initialConfig, svgHost: initialSvgHost, ...initialOptions } = glassInput;
          const controller = createGlassController(() => elRef.current, initialSvgHost, initialConfig, {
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
      [
        diagEffect,
        [diag, onDiagnostics],
        () => {
          onDiagnostics?.(diag);
        },
      ],
      [
        unionRegisterEffect,
        [useHic, frostOnly, container.mergeRadius, surfaceId, registerUnionElement, notifyUnionMove],
        () => {
          if (useHic || frostOnly || container.mergeRadius <= 0) return;
          const key = `surface-${surfaceId}`;
          registerUnionElement(key, elRef.current);
          const raf = requestAnimationFrame(() => notifyUnionMove());
          return () => {
            cancelAnimationFrame(raf);
            registerUnionElement(key, null);
          };
        },
      ],
      [
        unionNotifyEffect,
        [
          useHic,
          frostOnly,
          container.mergeRadius,
          notifyUnionMove,
          radius,
          styleBorderRadius,
          styleTopLeftRadius,
          styleStartStartRadius,
          className,
        ],
        () => {
          if (useHic || frostOnly || container.mergeRadius <= 0) return;
          notifyUnionMove();
        },
      ],
      [
        hicBridgeEffect,
        [stage.hicBridge, pushHic, surfaceId],
        () => {
          const bridge = stage.hicBridge;
          if (!bridge) return;
          const el = elRef.current;
          const ro = el ? new ResizeObserver(pushHic) : null;
          if (el && ro) ro.observe(el);
          let mo: MutationObserver | null = null;
          if (el && typeof MutationObserver !== "undefined") {
            const readRadiusKey = () =>
              `${el.style.borderRadius}|${el.style.borderTopLeftRadius}|${el.style.getPropertyValue("border-start-start-radius")}|${el.className}`;
            let lastKey = readRadiusKey();
            mo = new MutationObserver(() => {
              const nextKey = readRadiusKey();
              if (nextKey !== lastKey) {
                lastKey = nextKey;
                pushHic();
              }
            });
            mo.observe(el, { attributes: true, attributeFilter: ["style", "class"] });
          }
          window.addEventListener("resize", pushHic);
          return () => {
            ro?.disconnect();
            mo?.disconnect();
            window.removeEventListener("resize", pushHic);
            bridge.removeSurface(`surface-${surfaceId}`);
          };
        },
      ],
      [
        hicPushEffect,
        [
          stage.hicBridge,
          stage.layoutVersion,
          pushHic,
          radius,
          styleBorderRadius,
          styleTopLeftRadius,
          styleStartStartRadius,
          className,
        ],
        () => {
          if (!stage.hicBridge) return;
          pushHic();
          const raf = requestAnimationFrame(pushHic);
          return () => cancelAnimationFrame(raf);
        },
      ],
      [
        unmountEffect,
        [stopDeformAnims],
        () => () => {
          releaseCleanupRef.current?.();
          releaseCleanupRef.current = null;
          glowAnimRef.current?.stop();
          stopDeformAnims();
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
  const live = () => current ?? derive(input, rendered);

  const disconnect = () => {
    teardownEffects([
      glassMountEffect,
      glassUpdateEffect,
      diagEffect,
      unionRegisterEffect,
      unionNotifyEffect,
      hicBridgeEffect,
      hicPushEffect,
      unmountEffect,
    ]);
    glassCreatedThisCommit = false;
  };

  const controller: SurfaceController = {
    get el() {
      return elRef.current;
    },
    render(next = {}) {
      rendered = latest;
      const derived = derive({ ...input, ...next }, rendered);
      current = derived;
      return { config: derived.config, useHic: derived.useHic, frostOnly: derived.frostOnly };
    },
    update(next) {
      if (destroyed) return;
      input = { ...input, ...next };
      flush();
    },
    pointerDown(e) {
      if (destroyed) return;
      const { config, stage, animateGlow, springDeformTo, releasePress } = live();
      touchRef.current.pressed = true;
      touchRef.current.x = e.clientX;
      touchRef.current.y = e.clientY;
      touchRef.current.startX = e.clientX;
      touchRef.current.startY = e.clientY;
      animateGlow(1);
      if (config.interactive && config.pressCompression && !stage.reducedMotion) {
        const el = elRef.current;
        const deform = glassDeformationForSize(
          el?.offsetWidth || 160,
          el?.offsetHeight || 56,
          config.pressCompression,
        );
        springDeformTo(deform.pressScale, 0, 0, 1, 1, false);
      }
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
      const { config, stage, pushHic } = live();
      if (touchRef.current.pressed) {
        touchRef.current.x = e.clientX;
        touchRef.current.y = e.clientY;
        if (config.interactive && !stage.reducedMotion && config.motion.elasticity > 0) {
          const el = elRef.current;
          const pull = gelatinousPull(
            e.clientX - touchRef.current.startX,
            e.clientY - touchRef.current.startY,
            el?.offsetWidth || 160,
            el?.offsetHeight || 56,
            config.motion.elasticity,
          );
          touchRef.current.tx = pull.tx;
          touchRef.current.ty = pull.ty;
          touchRef.current.sx = pull.sx;
          touchRef.current.sy = pull.sy;
        }
        pushHic();
      }
    },
    release() {
      if (destroyed) return;
      live().releasePress();
    },
    disconnect,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      disconnect();
    },
    getDiagnostics() {
      return latest.diag;
    },
  };
  if (!hostRenders) flush();
  return controller;
}
