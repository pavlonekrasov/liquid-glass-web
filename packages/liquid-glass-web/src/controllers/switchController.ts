import { animate, type AnimationPlaybackControls } from "motion";
import {
  blendSpringVelocity,
  clamp01,
  decideSwitchRelease,
  decayDragVelocity,
  GLASS_PHYSICS,
  glassDeformationForSize,
  resolveGlassTransitionMode,
  rubberband,
  smoothDragVelocity,
  smoothstep,
  stepDragStretch,
  tapFlightBell,
  velocityStretch,
  type InteractionSource,
} from "../core/motion.ts";
import {
  resolveGlassConfig,
  type GlassMaterialProps,
  type ResolvedGlassConfig,
} from "../core/presets.ts";
import { paintTouchGlow } from "../engines/touchGlow.ts";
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
import { readStageView, type StageView } from "./views.ts";

const TRACK_W = 64;
const TRACK_H = 30;
const THUMB_W = 36;
const THUMB_H = 24;
const LOUPE_W = 50;
const LOUPE_H = 38;
const OFF_CX = 3 + THUMB_W / 2;
const ON_CX = TRACK_W - 3 - THUMB_W / 2;
const TRAVEL_X = ON_CX - OFF_CX;

const HANDOFF_HI = 0.38;
const HANDOFF_LO = 0.04;

/** The nodes GlassSwitch renders, as nodes or getters (the ghost track exists only on the content path). */
export interface SwitchNodes {
  /** The `<button class="lgw-switch" role="switch">`. Presses capture their pointer on it. */
  readonly root: GlassNodeSource<HTMLElement>;
  /** `.lgw-switch__track-fill` in the track. */
  readonly trackFill: GlassNodeSource<HTMLElement>;
  /** `.lgw-switch__thumb`, the white pill at rest. */
  readonly thumb: GlassNodeSource<HTMLElement>;
  /** `.lgw-glass-surface.lgw-switch__loupe`, the refracting droplet. */
  readonly loupe: GlassNodeSource<HTMLElement>;
  /** The loupe's `<span class="lgw-touch-glow">`. */
  readonly loupeGlow?: GlassNodeSource<HTMLElement>;
  /** `.lgw-switch__ghost-track` inside the loupe's content clip (Tier 2 content path). */
  readonly ghostTrack?: GlassNodeSource<HTMLElement>;
  /** The ghost track's `.lgw-switch__track-fill`. */
  readonly ghostFill?: GlassNodeSource<HTMLElement>;
  /** The switch's own `<svg class="lgw-svg-host">`, used only with no stage. */
  readonly localSvg?: GlassNodeSource<SVGSVGElement>;
}

/** What `createSwitchController` takes, and what `update()` changes (GlassSwitch's props). */
export interface SwitchControllerOptions extends GlassMaterialProps {
  readonly checked: boolean;
  /** Asked for the next state on a click, or on the release of a drag. */
  readonly onCheckedChange?: (next: boolean) => void;
  /** Called when an enclosing `<form>` fires `reset` (used for uncontrolled `defaultChecked`). */
  readonly onFormReset?: () => void;
  readonly disabled?: boolean;
  /** The stage as this render sees it (React: the `GlassStageContext` value). Default: the stage's last commit. */
  readonly stageView?: StageView;
}

/** Fixed for a switch's whole life. */
export interface SwitchControllerHooks extends GlassControllerScheduling {
  /** Stable id of this switch on the Tier 0 bridge (React passes `useId()`). */
  readonly instanceId?: string;
  /** Stable seed for the loupe's filter id (React passes `useId()`). */
  readonly idBase?: string;
  /**
   * The host renders (React): it calls `render()` in its render phase, `layout()` in its layout
   * effects and `update()` in its effect phase. Without it, a flush renders and commits at once.
   */
  readonly hostRenders?: boolean;
}

/** What GlassSwitch derived while rendering. */
export interface SwitchSnapshot {
  readonly config: ResolvedGlassConfig;
  /** Tier 0 draws the switch (track and loupe go to the stage's bridge). */
  readonly useHic: boolean;
  readonly frostOnly: boolean;
  /** Tier 2 content path: the host renders the ghost track inside the loupe. */
  readonly useContentPath: boolean;
}

/** A pointer event, from a DOM `PointerEvent` or a framework's event. */
export interface SwitchPointer {
  readonly clientX: number;
  readonly clientY: number;
  readonly pointerId: number;
  /** Required on `pointerDown` (only the primary button presses). */
  readonly button?: number;
}

export interface SwitchDiagnostics extends SwitchSnapshot {
  /** The loupe's last bake (`useLiquidGlass().diag`), null before the first and on Tier 0. */
  readonly glass: LiquidGlassDiagnostics | null;
  readonly pressed: boolean;
  /** Thumb centre in px from the track's left edge (21 off, 43 on). */
  readonly thumbCx: number;
  readonly lift: number;
  readonly fill: number;
  readonly stretchX: number;
  readonly stretchY: number;
}

export interface SwitchController extends GlassController<SwitchControllerOptions, SwitchDiagnostics> {
  /** Derives the snapshot for these options with no side effects (a host's render phase). */
  render(next?: Partial<SwitchControllerOptions>): SwitchSnapshot;
  /** GlassSwitch's layout effect: resets the pose when the path changes, and paints it. */
  layout(next?: Partial<SwitchControllerOptions>): void;
  pointerDown(e: SwitchPointer): void;
  pointerMove(e: SwitchPointer): void;
  pointerUp(e: SwitchPointer): void;
  pointerCancel(e: SwitchPointer): void;
  keyDown(e: { readonly key: string }): void;
  click(): void;
  /** Runs every effect cleanup and keeps the state (React StrictMode); the next commit runs them again. */
  disconnect(): void;
}

interface SwitchState {
  readonly pressed: boolean;
  readonly diag: LiquidGlassDiagnostics | null;
}

let nextSwitchSeq = 1;

/**
 * Glass switch: paint, press lift, drag with velocity stretch, release decision, the thumb's
 * springs, the touch glow, click suppression, and the loupe it bakes through
 * `createGlassController`. The body of `GlassSwitch`, framework-free: its state, callbacks and
 * effects keep their order and dependency lists, and the springs are the same, from vanilla `motion`.
 */
export function createSwitchController(
  nodes: SwitchNodes,
  stageController: StageController | null,
  options: SwitchControllerOptions,
  hooks: SwitchControllerHooks = {},
): SwitchController {
  const { instanceId = `lgwsw${nextSwitchSeq++}`, idBase, hostRenders = false, requestFlush } = hooks;
  let input: SwitchControllerOptions = options;
  let destroyed = false;
  let flushing = false;
  let pending = false;
  let microtaskQueued = false;

  const node = <T extends Element>(source: GlassNodeSource<T> | undefined) => ({
    get current() {
      return source === undefined ? null : readNode(source);
    },
  });
  const wrapRef = node(nodes.root);
  const loupeRef = node(nodes.loupe);
  const loupeGlowRef = node(nodes.loupeGlow);
  const thumbRef = node(nodes.thumb);
  const trackFillRef = node(nodes.trackFill);
  const ghostTrackRef = node(nodes.ghostTrack);
  const ghostFillRef = node(nodes.ghostFill);
  const localSvgRef = node(nodes.localSvg);
  // useLiquidGlass's svgHost: the stage's SVG host, or the switch's own.
  const svgHost = () => (stageController ? stageController.svgHost : localSvgRef.current);

  // GlassSwitch's useState (pressed) and useLiquidGlass's (diag). Setters bail out on Object.is, as
  // React's do; `rendered` is what the last render saw, and what a commit uses.
  let latest: SwitchState = { pressed: false, diag: null };
  let rendered = latest;

  const live = {
    current: {
      cx: options.checked ? ON_CX : OFF_CX,
      vx: 0,
      lastCxTime: 0,
      lift: 0,
      stretchX: 1,
      stretchY: 1,
      fill: options.checked ? 1 : 0,
      touchX: 0,
      touchY: 0,
      touchGlow: 0,
    },
  };
  const anims: { current: AnimationPlaybackControls[] } = { current: [] };
  const glowAnim: { current: AnimationPlaybackControls | null } = { current: null };
  const dragStretchRafRef = { current: 0 };
  const dragStretchLastRef = { current: 0 };
  const dragRef = {
    current: {
      active: false,
      pointerId: -1,
      startX: 0,
      lastX: 0,
      lastTime: 0,
      vxPxPerSec: 0,
      originCx: OFF_CX,
      moved: false,
    },
  };
  const releaseVelocityRef = { current: 0 };
  const draggedReleaseRef = { current: false };
  const suppressNextClickRef = { current: false };
  const suppressTimerRef: { current: number | null } = { current: null };
  const lastSourceRef: { current: InteractionSource } = { current: "pointer" };

  const baseConfigMemo = memoSlot<ResolvedGlassConfig>();
  const deformMemo = memoSlot<ReturnType<typeof glassDeformationForSize>>();
  const switchConfigMemo = memoSlot<ResolvedGlassConfig>();
  const paintMemo = memoSlot<() => void>();
  const stopDragStretchMemo = memoSlot<() => void>();
  const stopAnimsMemo = memoSlot<() => void>();
  const animateTouchGlowMemo = memoSlot<(target: number) => void>();
  const layoutEffect = effectSlot();
  const glassMountEffect = effectSlot();
  const glassUpdateEffect = effectSlot();
  const hicListenEffect = effectSlot();
  const hicPaintEffect = effectSlot();
  const checkedEffect = effectSlot();
  const formResetEffect = effectSlot();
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

  /** GlassSwitch's render: everything it derived from its props and its stage. */
  function derive(props: SwitchControllerOptions, state: SwitchState) {
    const {
      checked,
      onCheckedChange,
      onFormReset,
      disabled = false,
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
    const { pressed } = state;

    const baseConfig = memo(
      baseConfigMemo,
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
    const frostOnly = stage.tier === "frost" || baseConfig.engine === "frost";
    const useContentPath =
      !useHic &&
      !frostOnly &&
      (stage.tier === "svg-content" || baseConfig.engine === "svg-content" || baseConfig.engine === "gpu-scene");

    const deform = memo(deformMemo, [baseConfig.pressCompression], () =>
      glassDeformationForSize(THUMB_W, THUMB_H, baseConfig.pressCompression),
    );

    const switchConfig = memo(
      switchConfigMemo,
      [baseConfig],
      (): ResolvedGlassConfig => ({
        ...baseConfig,
        loupeBezel: Math.min(11, baseConfig.loupeBezel),
        loupeThickness: Math.min(16, baseConfig.loupeThickness),
        loupeDispersion: baseConfig.loupeDispersion * 0.85,
        edgeRingAlpha: Math.max(0.14, baseConfig.edgeRingAlpha),
        edgeRingLight: baseConfig.edgeRingLight,
      }),
    );

    // Every option, every commit, as useLiquidGlass passed them.
    const glassInput: GlassControllerOptions = {
      config: switchConfig,
      svgHost,
      role: "loupe",
      scaleMultiplier: 1.0,
      contentPath: useContentPath,
      contentInk: undefined,
      mirrorBackdrop: undefined,
      frostOnly,
      blurOverride: 0,
      tintAlphaOverride: 0.03,
      enabled: !useHic,
    };

    const paint = memo(
      paintMemo,
      [
        baseConfig.edgeRingAlpha,
        baseConfig.interactive,
        baseConfig.loupeBezel,
        baseConfig.loupeThickness,
        baseConfig.pressCompression,
        deform.touchGlowRadius,
        instanceId,
        stage.hicBridge,
        stage.reducedMotion,
        useContentPath,
      ],
      () => () => {
        const { cx, lift, stretchX, stretchY, fill, touchX, touchY, touchGlow } = live.current;
        const restSx = THUMB_W / LOUPE_W;
        const restSy = THUMB_H / LOUPE_H;
        const safeLift = Math.max(-0.05, lift);
        const sx = (restSx + (1 - restSx) * safeLift) * stretchX;
        const sy = (restSy + (1 - restSy) * safeLift) * stretchY;

        const loupeOp = stage.reducedMotion ? 0 : smoothstep(HANDOFF_LO, HANDOFF_HI, lift);
        const thumbOp = stage.reducedMotion ? 1 : 1 - smoothstep(0.02, HANDOFF_HI * 0.9, lift);

        if (loupeRef.current) {
          loupeRef.current.style.transform = `translate3d(${cx.toFixed(2)}px, 0, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
          loupeRef.current.style.opacity = loupeOp.toFixed(3);
        }

        const thumbSx = (LOUPE_W * sx) / THUMB_W;
        const thumbSy = (LOUPE_H * sy) / THUMB_H;
        if (thumbRef.current) {
          thumbRef.current.style.transform = `translate3d(${cx.toFixed(2)}px, 0, 0) scale(${thumbSx.toFixed(4)}, ${thumbSy.toFixed(4)})`;
          thumbRef.current.style.opacity = thumbOp.toFixed(3);
        }

        if (trackFillRef.current) {
          trackFillRef.current.style.opacity = clamp01(fill).toFixed(3);
        }

        if (ghostTrackRef.current && useContentPath) {
          const lx = loupeRef.current?.clientLeft ?? 0;
          const ly = loupeRef.current?.clientTop ?? 0;
          const ox = -(cx - LOUPE_W / 2) - lx;
          const oy = (LOUPE_H - TRACK_H) / 2 - ly;
          ghostTrackRef.current.style.marginLeft = `${ox.toFixed(2)}px`;
          ghostTrackRef.current.style.marginTop = `${oy.toFixed(2)}px`;
        }
        if (ghostFillRef.current && useContentPath) {
          ghostFillRef.current.style.opacity = clamp01(fill).toFixed(3);
        }

        const activeGlow = baseConfig.interactive ? touchGlow : 0;
        if (!stage.hicBridge) {
          paintTouchGlow(
            loupeGlowRef.current,
            loupeRef.current,
            touchX,
            touchY,
            deform.touchGlowRadius,
            activeGlow * loupeOp,
          );
          return;
        }

        if (wrapRef.current) {
          const r = wrapRef.current.getBoundingClientRect();
          const trackCy = r.top + r.height / 2;
          const knobViewportX = r.left + cx;
          const glowX = touchX || knobViewportX;
          const glowY = touchY || trackCy;

          stage.hicBridge.upsertSurface(`switch-${instanceId}`, {
            kind: "switch-track",
            cx: r.left + r.width / 2,
            cy: trackCy,
            w: TRACK_W,
            h: TRACK_H,
            radius: TRACK_H / 2,
            fill: clamp01(fill),
            knobCx: knobViewportX,
            knobW: THUMB_W,
            knobH: THUMB_H,
            knobScaleX: thumbSx,
            knobScaleY: thumbSy,
            knobAlpha: thumbOp,
            touchX: glowX,
            touchY: glowY,
            touchGlow: activeGlow,
            touchRadius: deform.touchGlowRadius,
          });

          stage.hicBridge.upsertLoupe(`switch-loupe-${instanceId}`, {
            cx: knobViewportX,
            cy: trackCy,
            nativeW: LOUPE_W,
            nativeH: LOUPE_H,
            scaleX: sx,
            scaleY: sy,
            alpha: loupeOp,
            pressGain: baseConfig.pressCompression ? 1.08 : 1,
            bezel: Math.min(11, baseConfig.loupeBezel),
            thickness: Math.min(16, baseConfig.loupeThickness),
            dispersionScale: 0.85,
            tintAlpha: 0.03,
            ringAlpha: Math.max(0.16, baseConfig.edgeRingAlpha + 0.04),
            touchX: glowX,
            touchY: glowY,
            touchGlow: activeGlow,
            touchRadius: deform.touchGlowRadius,
          });
        }
      },
    );

    const stopDragStretch = memo(stopDragStretchMemo, [], () => () => {
      if (dragStretchRafRef.current) {
        cancelAnimationFrame(dragStretchRafRef.current);
        dragStretchRafRef.current = 0;
      }
    });

    const stopAnims = memo(stopAnimsMemo, [stopDragStretch], () => () => {
      stopDragStretch();
      for (const c of anims.current) c.stop();
      anims.current = [];
    });

    const animateTouchGlow = memo(
      animateTouchGlowMemo,
      [baseConfig.interactive, baseConfig.motion.springs.micro, paint, stage.reducedMotion],
      () => (target: number) => {
        if (!baseConfig.interactive) return;
        glowAnim.current?.stop();
        if (stage.reducedMotion) {
          live.current.touchGlow = target > 0.5 ? 0.6 : 0;
          paint();
          return;
        }
        glowAnim.current = animate(live.current.touchGlow, target, {
          ...baseConfig.motion.springs.micro,
          onUpdate: (v) => {
            live.current.touchGlow = v;
            paint();
          },
        });
      },
    );

    return {
      checked,
      onCheckedChange,
      onFormReset,
      disabled,
      stage,
      pressed,
      baseConfig,
      useHic,
      frostOnly,
      useContentPath,
      deform,
      glassInput,
      paint,
      stopDragStretch,
      stopAnims,
      animateTouchGlow,
    };
  }

  type Derived = ReturnType<typeof derive>;
  let current: Derived | null = null;

  /** GlassSwitch's layout effect. */
  function commitLayout(derived: Derived) {
    const { useContentPath, useHic, paint } = derived;
    commitEffects([
      [
        layoutEffect,
        [useContentPath, useHic],
        () => {
          // Reads the props of the render it commits, as the layout effect's closure did.
          live.current.cx = derived.checked ? ON_CX : OFF_CX;
          live.current.fill = derived.checked ? 1 : 0;
          live.current.lift = 0;
          live.current.stretchX = 1;
          live.current.stretchY = 1;
          paint();
        },
      ],
    ]);
  }

  /** GlassSwitch's effects (useLiquidGlass's two first), in its order, with its dependency lists. */
  function commit(derived: Derived) {
    const { checked, onFormReset, stage, pressed, baseConfig, deform, glassInput, paint, stopAnims } = derived;

    commitEffects([
      // useLiquidGlass: the loupe's glass controller lives as long as the switch.
      [
        glassMountEffect,
        [],
        () => {
          const { config: initialConfig, svgHost: initialSvgHost, ...initialOptions } = glassInput;
          const controller = createGlassController(() => loupeRef.current, initialSvgHost, initialConfig, {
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
        hicListenEffect,
        [stage.hicBridge, instanceId, paint],
        () => {
          const bridge = stage.hicBridge;
          if (!bridge) return;
          const onResize = () => paint();
          window.addEventListener("resize", onResize);
          return () => {
            window.removeEventListener("resize", onResize);
            bridge.removeSurface(`switch-${instanceId}`);
            bridge.removeLoupe(`switch-loupe-${instanceId}`);
          };
        },
      ],
      [
        hicPaintEffect,
        [stage.hicBridge, stage.layoutVersion, paint],
        () => {
          if (!stage.hicBridge) return;
          paint();
          const raf = requestAnimationFrame(paint);
          return () => cancelAnimationFrame(raf);
        },
      ],
      [
        checkedEffect,
        [
          checked,
          pressed,
          stage.reducedMotion,
          baseConfig.motion.elasticity,
          baseConfig.motion.springs,
          deform.crossAxisRatio,
          deform.maxVelocityStretch,
          paint,
          stopAnims,
        ],
        () => {
          if (dragRef.current.active) return;

          const targetCx = checked ? ON_CX : OFF_CX;
          const targetFill = checked ? 1 : 0;
          const startCx = live.current.cx;
          const startLift = live.current.lift;
          const prevFlightVx = live.current.vx;
          const releaseVel = releaseVelocityRef.current;
          releaseVelocityRef.current = 0;
          const dist = Math.abs(targetCx - startCx);
          const wasDragged = draggedReleaseRef.current;
          draggedReleaseRef.current = false;

          const springs = baseConfig.motion.springs;
          const effMaxStretch = deform.maxVelocityStretch * baseConfig.motion.elasticity;
          const transitionMode = resolveGlassTransitionMode(lastSourceRef.current, stage.reducedMotion);
          stopAnims();

          if (transitionMode === "instant") {
            live.current.cx = targetCx;
            live.current.vx = 0;
            live.current.fill = targetFill;
            live.current.lift = 0;
            live.current.stretchX = 1;
            live.current.stretchY = 1;
            paint();
            return;
          }

          if (transitionMode === "reduced") {
            // Reduce Motion: no lift or stretch, but the thumb and fill still move on the
            // critically damped snappy spring instead of jumping.
            live.current.vx = 0;
            live.current.lift = 0;
            live.current.stretchX = 1;
            live.current.stretchY = 1;
            anims.current = [
              animate(startCx, targetCx, {
                ...springs.snappy,
                onUpdate: (v) => {
                  live.current.cx = v;
                  live.current.fill = clamp01((v - OFF_CX) / TRAVEL_X);
                  paint();
                },
                onComplete: () => {
                  live.current.cx = targetCx;
                  live.current.fill = targetFill;
                  paint();
                },
              }),
            ];
            paint();
            return;
          }

          if (pressed) {
            anims.current = [
              animate(startLift, 1, {
                ...springs.loupeLift,
                onUpdate: (v) => {
                  live.current.lift = v;
                  paint();
                },
              }),
            ];
            return;
          }

          const incomingVelocity =
            Math.abs(releaseVel) > 40
              ? releaseVel
              : transitionMode === "full-liquid" && Math.abs(prevFlightVx) > 40
                ? prevFlightVx
                : 0;
          const hasMomentum = Math.abs(incomingVelocity) > 40;
          live.current.lastCxTime = performance.now();

          if (dist > 4 && !wasDragged && transitionMode === "full-liquid") {
            anims.current = [
              animate(startCx, targetCx, {
                ...springs.snappy,
                ...(hasMomentum ? { velocity: incomingVelocity } : {}),
                onUpdate: (v) => {
                  const now = performance.now();
                  const dt = Math.max(8, now - live.current.lastCxTime);
                  live.current.vx = blendSpringVelocity(live.current.cx, v, dt);
                  live.current.lastCxTime = now;
                  live.current.cx = v;
                  const p = clamp01(1 - Math.abs(targetCx - v) / Math.max(1, dist));
                  const bell = tapFlightBell(p, 0.8);
                  live.current.lift = Math.max(startLift * (1 - p), 0.92 * bell);
                  live.current.stretchX = 1 + effMaxStretch * bell;
                  live.current.stretchY = 1 - effMaxStretch * deform.crossAxisRatio * bell;
                  live.current.fill = clamp01((v - OFF_CX) / TRAVEL_X);
                  paint();
                },
                onComplete: () => {
                  live.current.cx = targetCx;
                  live.current.vx = 0;
                  live.current.lift = 0;
                  live.current.stretchX = 1;
                  live.current.stretchY = 1;
                  live.current.fill = targetFill;
                  paint();
                },
              }),
            ];
            return;
          }

          const settleSpring =
            transitionMode === "snappy-no-loupe"
              ? springs.snappy
              : hasMomentum
                ? { ...springs.interactive, velocity: incomingVelocity }
                : springs.snappy;

          anims.current = [
            animate(startCx, targetCx, {
              ...settleSpring,
              onUpdate: (v) => {
                const now = performance.now();
                const dt = Math.max(8, now - live.current.lastCxTime);
                live.current.vx = blendSpringVelocity(live.current.cx, v, dt);
                live.current.lastCxTime = now;
                live.current.cx = v;
                live.current.fill = clamp01((v - OFF_CX) / TRAVEL_X);
                paint();
              },
              onComplete: () => {
                live.current.vx = 0;
              },
            }),
            animate(startLift, 0, {
              ...springs.loupeSettle,
              onUpdate: (v) => {
                live.current.lift = v;
                paint();
              },
            }),
            animate(live.current.stretchX, 1, {
              ...springs.snappy,
              onUpdate: (v) => {
                live.current.stretchX = v;
                paint();
              },
            }),
            animate(live.current.stretchY, 1, {
              ...springs.snappy,
              onUpdate: (v) => {
                live.current.stretchY = v;
                paint();
              },
            }),
          ];
        },
      ],
      [
        formResetEffect,
        [onFormReset],
        () => {
          if (!onFormReset) return;
          const form = wrapRef.current?.closest("form");
          if (!form) return;
          const handler = () => onFormReset();
          form.addEventListener("reset", handler);
          return () => form.removeEventListener("reset", handler);
        },
      ],
      [
        unmountEffect,
        [stopAnims],
        () => () => {
          if (suppressTimerRef.current !== null) window.clearTimeout(suppressTimerRef.current);
          stopAnims();
          glowAnim.current?.stop();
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
      // A rendering host already took the state in render() and ran layout(); everyone else does both here.
      if (!hostRenders) rendered = latest;
      const derived = derive(input, rendered);
      current = derived;
      if (!hostRenders) commitLayout(derived);
      commit(derived);
    } finally {
      flushing = false;
    }
  }

  /** The last render's callbacks and values, as the host's event handlers of that render had them. */
  const lastRender = () => current ?? derive(input, rendered);

  const finishPointer = (e: SwitchPointer) => {
    if (destroyed) return;
    const { checked, onCheckedChange, animateTouchGlow, stopDragStretch } = lastRender();
    const d = dragRef.current;
    if (!d.active || d.pointerId !== e.pointerId) return;
    stopDragStretch();
    const wasMoved = d.moved;
    const stale = performance.now() - d.lastTime > 120;
    const vx = wasMoved && !stale ? d.vxPxPerSec : 0;
    d.active = false;
    d.moved = false;
    d.vxPxPerSec = 0;
    releaseVelocityRef.current = vx;
    setPressed(false);
    animateTouchGlow(0);

    if (wasMoved) {
      draggedReleaseRef.current = true;
      suppressNextClickRef.current = true;
      if (suppressTimerRef.current !== null) window.clearTimeout(suppressTimerRef.current);
      // Wait past any delayed trailing click after pointerup/React commit; cleared early on click/pointerdown/keydown
      suppressTimerRef.current = window.setTimeout(() => {
        suppressNextClickRef.current = false;
        suppressTimerRef.current = null;
      }, 200);
      const nextChecked = decideSwitchRelease(live.current.cx, OFF_CX, ON_CX, vx);
      if (nextChecked !== checked) {
        onCheckedChange?.(nextChecked);
      }
    }
  };

  const disconnect = () => {
    teardownEffects([
      layoutEffect,
      glassMountEffect,
      glassUpdateEffect,
      hicListenEffect,
      hicPaintEffect,
      checkedEffect,
      formResetEffect,
      unmountEffect,
    ]);
    glassCreatedThisCommit = false;
  };

  const snapshotOf = (d: Derived): SwitchSnapshot => ({
    config: d.baseConfig,
    useHic: d.useHic,
    frostOnly: d.frostOnly,
    useContentPath: d.useContentPath,
  });

  const controller: SwitchController = {
    get el() {
      return wrapRef.current;
    },
    render(next = {}) {
      rendered = latest;
      const derived = derive({ ...input, ...next }, rendered);
      current = derived;
      return snapshotOf(derived);
    },
    layout(next = {}) {
      if (destroyed) return;
      input = { ...input, ...next };
      const derived = derive(input, rendered);
      current = derived;
      commitLayout(derived);
    },
    update(next) {
      if (destroyed) return;
      input = { ...input, ...next };
      flush();
    },
    pointerDown(e) {
      if (destroyed) return;
      const { disabled, stage, baseConfig, paint, stopAnims, animateTouchGlow } = lastRender();
      if (disabled || e.button !== 0) return;
      lastSourceRef.current = "pointer";
      suppressNextClickRef.current = false;
      if (suppressTimerRef.current !== null) {
        window.clearTimeout(suppressTimerRef.current);
        suppressTimerRef.current = null;
      }
      try {
        wrapRef.current?.setPointerCapture(e.pointerId);
      } catch {
        // Synthetic PointerEvents in test harnesses have no active browser pointerId
      }
      setPressed(true);
      live.current.touchX = e.clientX;
      live.current.touchY = e.clientY;
      animateTouchGlow(1);
      dragRef.current = {
        active: true,
        pointerId: e.pointerId,
        startX: e.clientX,
        lastX: e.clientX,
        lastTime: performance.now(),
        vxPxPerSec: 0,
        originCx: live.current.cx,
        moved: false,
      };
      stopAnims();
      if (!stage.reducedMotion) {
        anims.current = [
          animate(live.current.lift, 1, {
            ...baseConfig.motion.springs.loupeLift,
            onUpdate: (v) => {
              live.current.lift = v;
              paint();
            },
          }),
        ];
      }
    },
    pointerMove(e) {
      if (destroyed) return;
      const { stage, baseConfig, deform, paint, stopAnims } = lastRender();
      const d = dragRef.current;
      if (!d.active || d.pointerId !== e.pointerId) return;
      live.current.touchX = e.clientX;
      live.current.touchY = e.clientY;
      const dx = e.clientX - d.startX;
      if (!d.moved && Math.abs(dx) < 3) return;
      const justStartedMoving = !d.moved;
      if (justStartedMoving) {
        d.moved = true;
        if (stage.reducedMotion) {
          stopAnims();
          live.current.lift = 0;
        } else if (anims.current.length === 0 && live.current.lift < 0.99) {
          anims.current = [
            animate(live.current.lift, 1, {
              ...baseConfig.motion.springs.loupeLift,
              onUpdate: (v) => {
                live.current.lift = v;
                paint();
              },
            }),
          ];
        }
      }
      const rawCx = d.originCx + dx;
      const cx =
        rawCx < OFF_CX
          ? OFF_CX + rubberband(rawCx - OFF_CX, GLASS_PHYSICS.controlRubberbandDim)
          : rawCx > ON_CX
            ? ON_CX + rubberband(rawCx - ON_CX, GLASS_PHYSICS.controlRubberbandDim)
            : rawCx;

      const now = performance.now();
      // On the first move crossing the drag threshold, exclude prior press-and-hold time from dt
      const rawDt = Math.max(8, now - d.lastTime);
      const dt = justStartedMoving ? Math.min(24, rawDt) : rawDt;
      const vxPxPerMs = (e.clientX - d.lastX) / dt;
      d.vxPxPerSec = smoothDragVelocity(d.vxPxPerSec, vxPxPerMs * 1000);
      d.lastX = e.clientX;
      d.lastTime = now;

      if (!stage.reducedMotion && baseConfig.interactive) {
        const targetStretch = velocityStretch(
          d.vxPxPerSec / 1000,
          deform.maxVelocityStretch * baseConfig.motion.elasticity,
        );
        const nextStretch = stepDragStretch(live.current.stretchX - 1, targetStretch, dt);
        live.current.stretchX = 1 + nextStretch;
        live.current.stretchY = 1 - nextStretch * deform.crossAxisRatio;

        if (!dragStretchRafRef.current) {
          dragStretchLastRef.current = now;
          const tickStretch = (ts: number) => {
            dragStretchRafRef.current = 0;
            const dr = dragRef.current;
            if (!dr.active || !dr.moved) return;
            const stepDt = Math.max(4, ts - dragStretchLastRef.current);
            dragStretchLastRef.current = ts;
            const idleMs = ts - dr.lastTime;
            const effVx = decayDragVelocity(dr.vxPxPerSec, idleMs);
            if (idleMs > 20) dr.vxPxPerSec = effVx;
            const goal = velocityStretch(
              effVx / 1000,
              deform.maxVelocityStretch * baseConfig.motion.elasticity,
            );
            const cur = live.current.stretchX - 1;
            const next = stepDragStretch(cur, goal, stepDt);
            if (Math.abs(next - cur) > 1e-5) {
              live.current.stretchX = 1 + next;
              live.current.stretchY = 1 - next * deform.crossAxisRatio;
              paint();
            }
            if (Math.abs(next) > 0.0005 || Math.abs(dr.vxPxPerSec) > 8) {
              dragStretchRafRef.current = requestAnimationFrame(tickStretch);
            }
          };
          dragStretchRafRef.current = requestAnimationFrame(tickStretch);
        }
      }

      live.current.cx = cx;
      live.current.fill = clamp01((cx - OFF_CX) / TRAVEL_X);
      paint();
    },
    pointerUp: finishPointer,
    pointerCancel: finishPointer,
    keyDown(e) {
      if (destroyed) return;
      if (e.key === " " || e.key === "Enter") {
        lastSourceRef.current = "keyboard";
        suppressNextClickRef.current = false;
        if (suppressTimerRef.current !== null) {
          window.clearTimeout(suppressTimerRef.current);
          suppressTimerRef.current = null;
        }
      }
    },
    click() {
      if (destroyed) return;
      const { checked, onCheckedChange, disabled } = lastRender();
      if (disabled) return;
      if (suppressNextClickRef.current) {
        suppressNextClickRef.current = false;
        if (suppressTimerRef.current !== null) {
          window.clearTimeout(suppressTimerRef.current);
          suppressTimerRef.current = null;
        }
        return;
      }
      onCheckedChange?.(!checked);
    },
    disconnect,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      disconnect();
    },
    getDiagnostics() {
      const d = lastRender();
      const { cx, lift, fill, stretchX, stretchY } = live.current;
      return {
        ...snapshotOf(d),
        glass: latest.diag,
        pressed: latest.pressed,
        thumbCx: cx,
        lift,
        fill,
        stretchX,
        stretchY,
      };
    },
  };
  if (!hostRenders) flush();
  return controller;
}
