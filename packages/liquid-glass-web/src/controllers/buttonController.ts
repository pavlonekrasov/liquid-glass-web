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

/** The nodes GlassButton renders, as nodes or getters. */
export interface ButtonNodes {
  /** The `<button class="lgw-glass-surface lgw-button">`: it bakes, presses and joins the union. */
  readonly root: GlassNodeSource<HTMLElement>;
  /** The button's `<span class="lgw-touch-glow">`. */
  readonly glow?: GlassNodeSource<HTMLElement>;
  /** The button's own `<svg class="lgw-svg-host">`, used only with no stage. */
  readonly localSvg?: GlassNodeSource<SVGSVGElement>;
}

/** What `createButtonController` takes, and what `update()` changes (GlassButton's material props). */
export interface ButtonControllerOptions extends GlassMaterialProps {
  /** The stage as this render sees it (React: the `GlassStageContext` value). Default: the stage's last commit. */
  readonly stageView?: StageView;
  /** The container as this render sees it (React: the `GlassContainerContext` value). Default: `container.view`. */
  readonly containerView?: ContainerView;
}

/** Fixed for a button's whole life. */
export interface ButtonControllerHooks extends GlassControllerScheduling {
  /** Stable id of this button on the Tier 0 bridge and in its container's union (React passes `useId()`). */
  readonly instanceId?: string;
  /** Stable seed for the glass filter id (React passes `useId()`). */
  readonly idBase?: string;
  /**
   * The host renders (React): it calls `render()` in its render phase, then `update()` in its
   * effect phase, and `update()` commits what that render derived. Without it, a flush renders and
   * commits at once.
   */
  readonly hostRenders?: boolean;
}

/** What GlassButton derived while rendering. */
export interface ButtonSnapshot {
  readonly config: ResolvedGlassConfig;
  /** Tier 0 draws the button (no SVG bake, geometry goes to the stage's bridge). */
  readonly useHic: boolean;
  readonly frostOnly: boolean;
}

/** A pointer position, from a DOM `PointerEvent` or a framework's event. */
export interface ButtonPoint {
  readonly clientX: number;
  readonly clientY: number;
}

export interface ButtonDiagnostics extends ButtonSnapshot {
  /** The button's last bake (`useLiquidGlass().diag`), null before the first and on Tier 0. */
  readonly glass: LiquidGlassDiagnostics | null;
  readonly pressed: boolean;
  /** Press squash, 1 at rest. */
  readonly scale: number;
  /** Gelatinous pull: offset in px and stretch per axis (0, 0, 1, 1 at rest). */
  readonly pullX: number;
  readonly pullY: number;
  readonly pullSx: number;
  readonly pullSy: number;
  readonly touchGlow: number;
}

export interface ButtonController extends GlassController<ButtonControllerOptions, ButtonDiagnostics> {
  /** Derives the snapshot for these options with no side effects (a host's render phase). */
  render(next?: Partial<ButtonControllerOptions>): ButtonSnapshot;
  /** A press starts: touch glow and press squash, and the release is watched on `window`. */
  pointerDown(point: ButtonPoint): void;
  /** The pointer moves while pressed: gelatinous pull. */
  pointerMove(point: ButtonPoint): void;
  /** The press ends (pointerup, pointerleave, pointercancel): springs back. */
  release(): void;
  /** Runs every effect cleanup and keeps the state (React StrictMode); the next `update()` runs them again. */
  disconnect(): void;
}

interface ButtonState {
  readonly pressed: boolean;
  readonly diag: LiquidGlassDiagnostics | null;
}

let nextButtonSeq = 1;

/**
 * Glass button: the bake (through `createGlassController`), the press squash, the gelatinous pull
 * and its spring back, the touch glow, the union registration and the Tier 0 surface. The body of
 * `GlassButton`, framework-free: its state, callbacks and effects keep their order and dependency
 * lists, and the springs are the same, from vanilla `motion`.
 */
export function createButtonController(
  nodes: ButtonNodes,
  stageController: StageController | null,
  containerController: ContainerController | null,
  options: ButtonControllerOptions = {},
  hooks: ButtonControllerHooks = {},
): ButtonController {
  const { instanceId: btnId = `lgwbtn${nextButtonSeq++}`, idBase, hostRenders = false, requestFlush } = hooks;
  let input: ButtonControllerOptions = options;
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
  // useLiquidGlass's svgHost: the stage's SVG host, or the button's own.
  const svgHost = () => (stageController ? stageController.svgHost : localSvgRef.current);

  // GlassButton's useState (pressed) and useLiquidGlass's (diag). Setters bail out on Object.is, as
  // React's do; `rendered` is what the last render saw, and what a commit uses.
  let latest: ButtonState = { pressed: false, diag: null };
  let rendered = latest;

  const live = {
    current: {
      scale: 1,
      pullX: 0,
      pullY: 0,
      pullSx: 1,
      pullSy: 1,
      startX: 0,
      startY: 0,
      pressed: false,
      touchX: 0,
      touchY: 0,
      touchGlow: 0,
    },
  };
  const scaleAnimRef: { current: AnimationPlaybackControls | null } = { current: null };
  const pullAnimsRef: { current: AnimationPlaybackControls[] } = { current: [] };
  const glowAnimRef: { current: AnimationPlaybackControls | null } = { current: null };
  const releaseCleanupRef: { current: (() => void) | null } = { current: null };

  const configMemo = memoSlot<ResolvedGlassConfig>();
  const paintBtnMemo = memoSlot<(syncChrome?: boolean) => void>();
  const stopPullAnimsMemo = memoSlot<() => void>();
  const animateGlowMemo = memoSlot<(target: number) => void>();
  const springPullToRestMemo = memoSlot<() => void>();
  const releasePressMemo = memoSlot<() => void>();
  const glassMountEffect = effectSlot();
  const glassUpdateEffect = effectSlot();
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

  /** GlassButton's render: everything it derived from its props, its stage and its container. */
  function derive(props: ButtonControllerOptions, state: ButtonState) {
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

    const paintBtn = memo(
      paintBtnMemo,
      [
        btnId,
        config.interactive,
        config.pressCompression,
        container.mergeRadius,
        container.morphGroup,
        notifyUnionMove,
        stage.hicBridge,
      ],
      () =>
        (syncChrome = false) => {
          const btn = btnRef.current;
          const { scale, pullX, pullY, pullSx, pullSy, touchX, touchY, touchGlow } = live.current;
          if (btn) {
            const sx = scale * pullSx;
            const sy = scale * pullSy;
            btn.style.transform = `translate3d(${pullX.toFixed(2)}px, ${pullY.toFixed(2)}px, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
          }
          if (!stage.hicBridge) {
            if (btn) {
              const deform = glassDeformationForSize(
                btn.offsetWidth || 120,
                btn.offsetHeight || 46,
                config.pressCompression,
              );
              paintTouchGlow(
                glowRef.current,
                btn,
                touchX,
                touchY,
                deform.touchGlowRadius,
                config.interactive ? touchGlow : 0,
              );
            }
            if (syncChrome) notifyUnionMove();
            return;
          }
          if (!btn) return;
          const r = btn.getBoundingClientRect();
          if (r.width <= 4 || r.height <= 4) {
            stage.hicBridge.removeSurface(`btn-${btnId}`);
            return;
          }
          const deform = glassDeformationForSize(r.width, r.height, config.pressCompression);
          const cx = r.left + r.width / 2;
          const cy = r.top + r.height / 2;
          stage.hicBridge.upsertSurface(`btn-${btnId}`, {
            kind: "glass",
            morphGroup: container.morphGroup,
            mergeK: container.mergeRadius,
            applyScrim: true,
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
      [config.interactive, config.motion.springs.micro, paintBtn, stage.reducedMotion],
      () => (target: number) => {
        if (!config.interactive) return;
        glowAnimRef.current?.stop();
        if (stage.reducedMotion) {
          live.current.touchGlow = target > 0.5 ? 0.55 : 0;
          paintBtn(false);
          return;
        }
        glowAnimRef.current = animate(live.current.touchGlow, target, {
          ...config.motion.springs.micro,
          onUpdate: (v) => {
            live.current.touchGlow = v;
            paintBtn(false);
          },
        });
      },
    );

    const springPullToRest = memo(
      springPullToRestMemo,
      [config.motion.springs.interactive, paintBtn, stage.reducedMotion, stopPullAnims],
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
          paintBtn(true);
          return;
        }
        const sp = config.motion.springs.interactive;
        pullAnimsRef.current = [
          animate(l.pullX, 0, {
            ...sp,
            onUpdate: (v) => {
              l.pullX = v;
              paintBtn(true);
            },
          }),
          animate(l.pullY, 0, {
            ...sp,
            onUpdate: (v) => {
              l.pullY = v;
              paintBtn(true);
            },
          }),
          animate(l.pullSx, 1, {
            ...sp,
            onUpdate: (v) => {
              l.pullSx = v;
              paintBtn(true);
            },
          }),
          animate(l.pullSy, 1, {
            ...sp,
            onUpdate: (v) => {
              l.pullSy = v;
              paintBtn(true);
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
      stage,
      container,
      pressed,
      config,
      useHic,
      frostOnly,
      glassInput,
      registerUnionElement,
      notifyUnionMove,
      paintBtn,
      stopPullAnims,
      animateGlow,
      releasePress,
    };
  }

  type Derived = ReturnType<typeof derive>;
  let current: Derived | null = null;

  /** GlassButton's effects (useLiquidGlass's two first), in its order, with its dependency lists. */
  function commit(derived: Derived) {
    const {
      stage,
      container,
      pressed,
      config,
      useHic,
      frostOnly,
      glassInput,
      registerUnionElement,
      notifyUnionMove,
      paintBtn,
      stopPullAnims,
    } = derived;

    commitEffects([
      // useLiquidGlass: the glass controller lives as long as the button.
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
      [
        scaleEffect,
        [
          pressed,
          config.interactive,
          config.pressCompression,
          config.motion.springs.micro,
          stage.reducedMotion,
          paintBtn,
        ],
        () => {
          scaleAnimRef.current?.stop();
          const btn = btnRef.current;
          const deform = glassDeformationForSize(
            btn?.offsetWidth || 120,
            btn?.offsetHeight || 46,
            config.pressCompression,
          );
          const target = pressed && config.interactive && config.pressCompression ? deform.pressScale : 1;
          if (stage.reducedMotion) {
            live.current.scale = target;
            paintBtn(true);
            return;
          }
          scaleAnimRef.current = animate(live.current.scale, target, {
            ...config.motion.springs.micro,
            onUpdate: (v) => {
              live.current.scale = v;
              paintBtn(true);
            },
          });
        },
      ],
      [
        unionEffect,
        [useHic, frostOnly, container.mergeRadius, btnId, registerUnionElement, notifyUnionMove],
        () => {
          if (useHic || frostOnly || container.mergeRadius <= 0) return;
          const key = `btn-${btnId}`;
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
        [stage.hicBridge, btnId, paintBtn],
        () => {
          const bridge = stage.hicBridge;
          if (!bridge) return;
          const onResize = () => paintBtn(false);
          window.addEventListener("resize", onResize);
          return () => {
            window.removeEventListener("resize", onResize);
            bridge.removeSurface(`btn-${btnId}`);
          };
        },
      ],
      [
        hicPaintEffect,
        [stage.hicBridge, stage.layoutVersion, paintBtn],
        () => {
          if (!stage.hicBridge) return;
          paintBtn(false);
          const raf = requestAnimationFrame(() => paintBtn(false));
          return () => cancelAnimationFrame(raf);
        },
      ],
      [
        unmountEffect,
        [stopPullAnims],
        () => () => {
          releaseCleanupRef.current?.();
          releaseCleanupRef.current = null;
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
      scaleEffect,
      unionEffect,
      hicListenEffect,
      hicPaintEffect,
      unmountEffect,
    ]);
    glassCreatedThisCommit = false;
  };

  const snapshotOf = (d: Derived): ButtonSnapshot => ({
    config: d.config,
    useHic: d.useHic,
    frostOnly: d.frostOnly,
  });

  const controller: ButtonController = {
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
      const { config, stage, paintBtn } = lastRender();
      if (live.current.pressed) {
        live.current.touchX = e.clientX;
        live.current.touchY = e.clientY;
        if (config.interactive && !stage.reducedMotion && config.motion.elasticity > 0) {
          const btn = btnRef.current;
          const pull = gelatinousPull(
            e.clientX - live.current.startX,
            e.clientY - live.current.startY,
            btn?.offsetWidth || 120,
            btn?.offsetHeight || 46,
            config.motion.elasticity,
          );
          live.current.pullX = pull.tx;
          live.current.pullY = pull.ty;
          live.current.pullSx = pull.sx;
          live.current.pullSy = pull.sy;
        }
        paintBtn(true);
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
      const { scale, pullX, pullY, pullSx, pullSy, touchGlow } = live.current;
      return {
        ...snapshotOf(d),
        glass: latest.diag,
        pressed: latest.pressed,
        scale,
        pullX,
        pullY,
        pullSx,
        pullSy,
        touchGlow,
      };
    },
  };
  if (!hostRenders) flush();
  return controller;
}
