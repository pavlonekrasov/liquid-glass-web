import { animate, type AnimationPlaybackControls } from "motion";
import {
  blendSpringVelocity,
  clamp01,
  decayDragVelocity,
  GLASS_PHYSICS,
  glassDeformationForSize,
  resolveGlassTransitionMode,
  rubberband,
  smoothDragVelocity,
  smoothstep,
  stepDragStretch,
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

const TRACK_W = 156;
const TRACK_H = 6;
const THUMB_W = 32;
const THUMB_H = 20;
const LOUPE_W = 46;
const LOUPE_H = 32;
const MIN_CX = THUMB_W / 2;
const MAX_CX = TRACK_W - THUMB_W / 2;
const TRAVEL_X = MAX_CX - MIN_CX;

const HANDOFF_HI = 0.36;
const HANDOFF_LO = 0.04;

/** The nodes GlassSlider renders, as nodes or getters (the ghost track exists only on the content path). */
export interface SliderNodes {
  /** The `<div class="lgw-slider" role="slider">`. Presses capture their pointer on it. */
  readonly root: GlassNodeSource<HTMLElement>;
  /** `.lgw-slider__track`: pointer positions are measured from its left edge. */
  readonly track: GlassNodeSource<HTMLElement>;
  /** `.lgw-slider__fill` in the track. */
  readonly fill: GlassNodeSource<HTMLElement>;
  /** `.lgw-slider__thumb`, the white pill at rest. */
  readonly thumb: GlassNodeSource<HTMLElement>;
  /** `.lgw-glass-surface.lgw-slider__loupe`, the refracting bead. */
  readonly loupe: GlassNodeSource<HTMLElement>;
  /** The loupe's `<span class="lgw-touch-glow">`. */
  readonly loupeGlow?: GlassNodeSource<HTMLElement>;
  /** `.lgw-slider__ghost-track` inside the loupe's content clip (Tier 2 content path). */
  readonly ghostTrack?: GlassNodeSource<HTMLElement>;
  /** The ghost track's `.lgw-slider__fill`. */
  readonly ghostFill?: GlassNodeSource<HTMLElement>;
  /** The slider's own `<svg class="lgw-svg-host">`, used only with no stage. */
  readonly localSvg?: GlassNodeSource<SVGSVGElement>;
}

/** What `createSliderController` takes, and what `update()` changes (GlassSlider's props). */
export interface SliderControllerOptions extends GlassMaterialProps {
  /** Slider value in [min, max] (defaults to normalized [0, 1]). */
  readonly value: number;
  /** Asked for the next value on a press, a drag, a key or an icon button. */
  readonly onValueChange?: (next: number) => void;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly disabled?: boolean;
  /** The stage as this render sees it (React: the `GlassStageContext` value). Default: the stage's last commit. */
  readonly stageView?: StageView;
}

/** Fixed for a slider's whole life. */
export interface SliderControllerHooks extends GlassControllerScheduling {
  /** Stable id of this slider on the Tier 0 bridge (React passes `useId()`). */
  readonly instanceId?: string;
  /** Stable seed for the loupe's filter id (React passes `useId()`). */
  readonly idBase?: string;
  /**
   * The host renders (React): it calls `render()` in its render phase, `layout()` in its layout
   * effects and `update()` in its effect phase. Without it, a flush renders and commits at once.
   */
  readonly hostRenders?: boolean;
}

/** What GlassSlider derived while rendering. */
export interface SliderSnapshot {
  readonly config: ResolvedGlassConfig;
  /** Tier 0 draws the slider (track and loupe go to the stage's bridge). */
  readonly useHic: boolean;
  readonly frostOnly: boolean;
  /** Tier 2 content path: the host renders the ghost track inside the loupe. */
  readonly useContentPath: boolean;
  /** `min` made finite (`aria-valuemin`). */
  readonly min: number;
  /** `max` made finite and at least `min` (`aria-valuemax`). */
  readonly max: number;
  /** `value` made finite and clamped to [min, max]. */
  readonly value: number;
  /** `value` mapped to [0, 1] along the track. */
  readonly normalized: number;
  /** `aria-valuenow`: the value to 3 decimals. */
  readonly valueNow: number;
  /** `aria-valuetext`: the position in whole percent. */
  readonly valueText: string;
}

/** A pointer event, from a DOM `PointerEvent` or a framework's event. */
export interface SliderPointer {
  readonly clientX: number;
  readonly clientY: number;
  readonly pointerId: number;
  /** Required on `pointerDown` (only the primary button presses). */
  readonly button?: number;
}

/** A key event, from a DOM `KeyboardEvent` or a framework's event. */
export interface SliderKey {
  readonly key: string;
  readonly shiftKey?: boolean;
  /** Called when the slider handles the key. */
  preventDefault?(): void;
}

export interface SliderDiagnostics extends SliderSnapshot {
  /** The loupe's last bake (`useLiquidGlass().diag`), null before the first and on Tier 0. */
  readonly glass: LiquidGlassDiagnostics | null;
  readonly pressed: boolean;
  /** Thumb centre in px from the track's left edge (16 at min, 140 at max). */
  readonly thumbCx: number;
  readonly lift: number;
  readonly fill: number;
  readonly stretchX: number;
  readonly stretchY: number;
}

export interface SliderController extends GlassController<SliderControllerOptions, SliderDiagnostics> {
  /** Derives the snapshot for these options with no side effects (a host's render phase). */
  render(next?: Partial<SliderControllerOptions>): SliderSnapshot;
  /** GlassSlider's layout effect: resets the pose when the path changes, and paints it. */
  layout(next?: Partial<SliderControllerOptions>): void;
  pointerDown(e: SliderPointer): void;
  pointerMove(e: SliderPointer): void;
  pointerUp(e: SliderPointer): void;
  pointerCancel(e: SliderPointer): void;
  keyDown(e: SliderKey): void;
  /** A min or max icon button: asks for `min` or `max` (the host then calls its own click callback). */
  iconClick(end: "min" | "max"): void;
  /** Runs every effect cleanup and keeps the state (React StrictMode); the next commit runs them again. */
  disconnect(): void;
}

interface SliderState {
  readonly pressed: boolean;
  readonly diag: LiquidGlassDiagnostics | null;
}

let nextSliderSeq = 1;

/**
 * Glass slider: value mapping, paint, press lift, drag with velocity stretch, the thumb's springs,
 * the touch glow, keyboard steps, and the loupe it bakes through `createGlassController`. The body
 * of `GlassSlider`, framework-free: its state, callbacks and effects keep their order and dependency
 * lists, and the springs are the same, from vanilla `motion`.
 */
export function createSliderController(
  nodes: SliderNodes,
  stageController: StageController | null,
  options: SliderControllerOptions,
  hooks: SliderControllerHooks = {},
): SliderController {
  const { instanceId = `lgwsl${nextSliderSeq++}`, idBase, hostRenders = false, requestFlush } = hooks;
  let input: SliderControllerOptions = options;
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
  const trackRef = node(nodes.track);
  const fillRef = node(nodes.fill);
  const thumbRef = node(nodes.thumb);
  const loupeRef = node(nodes.loupe);
  const loupeGlowRef = node(nodes.loupeGlow);
  const ghostTrackRef = node(nodes.ghostTrack);
  const ghostFillRef = node(nodes.ghostFill);
  const localSvgRef = node(nodes.localSvg);
  // useLiquidGlass's svgHost: the stage's SVG host, or the slider's own.
  const svgHost = () => (stageController ? stageController.svgHost : localSvgRef.current);

  // GlassSlider's useState (pressed) and useLiquidGlass's (diag). Setters bail out on Object.is, as
  // React's do; `rendered` is what the last render saw, and what a commit uses.
  let latest: SliderState = { pressed: false, diag: null };
  let rendered = latest;

  const initialNormalized = sanitize(options).normalized;
  const live = {
    current: {
      cx: MIN_CX + initialNormalized * TRAVEL_X,
      vx: 0,
      lastCxTime: 0,
      fill: initialNormalized,
      lift: 0,
      stretchX: 1,
      stretchY: 1,
      touchX: 0,
      touchY: 0,
      touchGlow: 0,
    },
  };
  const anims: { current: AnimationPlaybackControls[] } = { current: [] };
  const glowAnim: { current: AnimationPlaybackControls | null } = { current: null };
  const dragStretchRafRef = { current: 0 };
  const dragStretchLastRef = { current: 0 };
  const releaseVelocityRef = { current: 0 };
  const lastSourceRef: { current: InteractionSource } = { current: "pointer" };

  const dragRef = {
    current: {
      active: false,
      pointerId: -1,
      grabOffsetX: 0,
      lastX: 0,
      lastTime: 0,
      vxPxPerSec: 0,
    },
  };

  const emitNormalizedMemo = memoSlot<(norm: number) => void>();
  const baseConfigMemo = memoSlot<ResolvedGlassConfig>();
  const deformMemo = memoSlot<ReturnType<typeof glassDeformationForSize>>();
  const sliderConfigMemo = memoSlot<ResolvedGlassConfig>();
  const paintMemo = memoSlot<() => void>();
  const stopDragStretchMemo = memoSlot<() => void>();
  const stopAnimsMemo = memoSlot<() => void>();
  const animateTouchGlowMemo = memoSlot<(target: number) => void>();
  const glassMountEffect = effectSlot();
  const glassUpdateEffect = effectSlot();
  const layoutEffect = effectSlot();
  const hicListenEffect = effectSlot();
  const hicPaintEffect = effectSlot();
  const valueEffect = effectSlot();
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

  /** GlassSlider's value sanitising: finite bounds, max at least min, the value clamped between. */
  function sanitize({ value, min = 0, max = 1 }: SliderControllerOptions) {
    const safeMin = Number.isFinite(min) ? min : 0;
    const safeMax = Number.isFinite(max) && max >= safeMin ? max : safeMin;
    const safeValue = Number.isFinite(value)
      ? Math.min(safeMax, Math.max(safeMin, value))
      : safeMin;
    const span = Math.max(1e-6, safeMax - safeMin);
    const normalized = safeMax > safeMin ? clamp01((safeValue - safeMin) / span) : 0;
    return { safeMin, safeMax, safeValue, span, normalized };
  }

  /** GlassSlider's render: everything it derived from its props and its stage. */
  function derive(props: SliderControllerOptions, state: SliderState) {
    const {
      onValueChange,
      step,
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

    const { safeMin, safeMax, safeValue, span, normalized } = sanitize(props);
    const emitNormalized = memo(emitNormalizedMemo, [safeMax, safeMin, onValueChange, step], () => (norm: number) => {
      let next = safeMin + clamp01(norm) * (safeMax - safeMin);
      if (step && Number.isFinite(step) && step > 0) {
        next = Math.round((next - safeMin) / step) * step + safeMin;
      }
      onValueChange?.(Math.min(safeMax, Math.max(safeMin, Number(next.toFixed(6)))));
    });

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

    const sliderConfig = memo(
      sliderConfigMemo,
      [baseConfig],
      (): ResolvedGlassConfig => ({
        ...baseConfig,
        loupeBezel: Math.min(10, baseConfig.loupeBezel),
        loupeThickness: Math.min(15, baseConfig.loupeThickness),
        loupeDispersion: baseConfig.loupeDispersion * 0.85,
        edgeRingAlpha: Math.max(0.14, baseConfig.edgeRingAlpha),
        edgeRingLight: baseConfig.edgeRingLight,
      }),
    );

    // Every option, every commit, as useLiquidGlass passed them.
    const glassInput: GlassControllerOptions = {
      config: sliderConfig,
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
        deform.pressOpticalGain,
        deform.touchGlowRadius,
        instanceId,
        stage.hicBridge,
        stage.reducedMotion,
        useContentPath,
      ],
      () => () => {
        const { cx, fill, lift, stretchX, stretchY, touchX, touchY, touchGlow } = live.current;
        const restSx = THUMB_W / LOUPE_W;
        const restSy = THUMB_H / LOUPE_H;
        const safeLift = Math.max(-0.04, lift);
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

        const fillPct = `${(clamp01(fill) * 100).toFixed(2)}%`;
        if (fillRef.current) fillRef.current.style.width = fillPct;

        if (ghostTrackRef.current && useContentPath) {
          const lx = loupeRef.current?.clientLeft ?? 0;
          const ly = loupeRef.current?.clientTop ?? 0;
          const ox = -(cx - LOUPE_W / 2) - lx;
          const oy = (LOUPE_H - TRACK_H) / 2 - ly;
          ghostTrackRef.current.style.marginLeft = `${ox.toFixed(2)}px`;
          ghostTrackRef.current.style.marginTop = `${oy.toFixed(2)}px`;
        }
        if (ghostFillRef.current && useContentPath) {
          ghostFillRef.current.style.width = fillPct;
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

        if (trackRef.current) {
          const r = trackRef.current.getBoundingClientRect();
          const knobViewportX = r.left + cx;
          const trackCy = r.top + r.height / 2;
          const glowX = touchX || knobViewportX;
          const glowY = touchY || trackCy;

          stage.hicBridge.upsertSurface(`slider-${instanceId}`, {
            kind: "slider-track",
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

          stage.hicBridge.upsertLoupe(`slider-loupe-${instanceId}`, {
            cx: knobViewportX,
            cy: trackCy,
            nativeW: LOUPE_W,
            nativeH: LOUPE_H,
            scaleX: sx,
            scaleY: sy,
            alpha: loupeOp,
            pressGain: deform.pressOpticalGain,
            bezel: Math.min(10, baseConfig.loupeBezel),
            thickness: Math.min(15, baseConfig.loupeThickness),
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
      onValueChange,
      step,
      disabled,
      stage,
      pressed,
      safeMin,
      safeMax,
      safeValue,
      span,
      normalized,
      emitNormalized,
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

  /** GlassSlider's layout effect. */
  function commitLayout(derived: Derived) {
    const { useContentPath, useHic, paint } = derived;
    commitEffects([
      [
        layoutEffect,
        [useContentPath, useHic],
        () => {
          // Reads the props of the render it commits, as the layout effect's closure did.
          live.current.cx = MIN_CX + derived.normalized * TRAVEL_X;
          live.current.fill = derived.normalized;
          live.current.lift = 0;
          live.current.stretchX = 1;
          live.current.stretchY = 1;
          paint();
        },
      ],
    ]);
  }

  /** GlassSlider's effects (useLiquidGlass's two first), in its order, with its dependency lists. */
  function commit(derived: Derived) {
    const { stage, pressed, normalized, baseConfig, glassInput, paint, stopAnims } = derived;

    commitEffects([
      // useLiquidGlass: the loupe's glass controller lives as long as the slider.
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
            bridge.removeSurface(`slider-${instanceId}`);
            bridge.removeLoupe(`slider-loupe-${instanceId}`);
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
        valueEffect,
        [normalized, pressed, stage.reducedMotion, baseConfig.motion.springs, paint, stopAnims],
        () => {
          if (dragRef.current.active) return;

          const targetCx = MIN_CX + normalized * TRAVEL_X;
          const springs = baseConfig.motion.springs;
          const prevFlightVx = live.current.vx;
          const releaseVel = releaseVelocityRef.current;
          releaseVelocityRef.current = 0;
          const mode = resolveGlassTransitionMode(lastSourceRef.current, stage.reducedMotion);
          stopAnims();

          if (mode === "instant") {
            live.current.cx = targetCx;
            live.current.vx = 0;
            live.current.fill = normalized;
            live.current.lift = 0;
            live.current.stretchX = 1;
            live.current.stretchY = 1;
            paint();
            return;
          }

          if (mode === "reduced") {
            // Reduce Motion: no lift or stretch, but the thumb and fill still move on the
            // critically damped snappy spring instead of jumping.
            live.current.vx = 0;
            live.current.lift = 0;
            live.current.stretchX = 1;
            live.current.stretchY = 1;
            anims.current = [
              animate(live.current.cx, targetCx, {
                ...springs.snappy,
                onUpdate: (v) => {
                  live.current.cx = v;
                  live.current.fill = clamp01((v - MIN_CX) / TRAVEL_X);
                  paint();
                },
                onComplete: () => {
                  live.current.cx = targetCx;
                  live.current.fill = normalized;
                  paint();
                },
              }),
            ];
            paint();
            return;
          }

          if (pressed) {
            anims.current = [
              animate(live.current.lift, 1, {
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
              : mode === "full-liquid" && Math.abs(prevFlightVx) > 40
                ? prevFlightVx
                : 0;
          const hasMomentum = Math.abs(incomingVelocity) > 40;
          const settleSpring =
            mode === "snappy-no-loupe"
              ? springs.snappy
              : hasMomentum
                ? { ...springs.interactive, velocity: incomingVelocity }
                : springs.interactive;
          live.current.lastCxTime = performance.now();

          anims.current = [
            animate(live.current.cx, targetCx, {
              ...settleSpring,
              onUpdate: (v) => {
                const now = performance.now();
                const dt = Math.max(8, now - live.current.lastCxTime);
                live.current.vx = blendSpringVelocity(live.current.cx, v, dt);
                live.current.lastCxTime = now;
                live.current.cx = v;
                live.current.fill = clamp01((v - MIN_CX) / TRAVEL_X);
                paint();
              },
              onComplete: () => {
                live.current.vx = 0;
              },
            }),
            animate(live.current.lift, 0, {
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
        unmountEffect,
        [stopAnims],
        () => () => {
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

  const updateFromClientX = (clientX: number, clientY: number, isMove: boolean) => {
    const { stage, baseConfig, deform, paint, emitNormalized } = lastRender();
    const track = trackRef.current;
    if (!track) return;
    const r = track.getBoundingClientRect();
    const rawLocalX = clientX - r.left + dragRef.current.grabOffsetX;

    const clampedCx =
      rawLocalX < MIN_CX
        ? MIN_CX + rubberband(rawLocalX - MIN_CX, GLASS_PHYSICS.controlRubberbandDim)
        : rawLocalX > MAX_CX
          ? MAX_CX + rubberband(rawLocalX - MAX_CX, GLASS_PHYSICS.controlRubberbandDim)
          : rawLocalX;

    const nextNorm = clamp01((rawLocalX - MIN_CX) / TRAVEL_X);

    if (isMove) {
      const now = performance.now();
      const dt = Math.max(8, now - dragRef.current.lastTime);
      const vxPxPerMs = (clientX - dragRef.current.lastX) / dt;
      dragRef.current.vxPxPerSec = smoothDragVelocity(dragRef.current.vxPxPerSec, vxPxPerMs * 1000);
      dragRef.current.lastX = clientX;
      dragRef.current.lastTime = now;

      if (!stage.reducedMotion && baseConfig.interactive) {
        const targetStretch = velocityStretch(
          dragRef.current.vxPxPerSec / 1000,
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
            if (!dr.active) return;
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
    }

    live.current.cx = clampedCx;
    live.current.fill = nextNorm;
    live.current.touchX = clientX;
    live.current.touchY = clientY;
    paint();
    emitNormalized(nextNorm);
  };

  const finishPointer = (e: SliderPointer) => {
    if (destroyed) return;
    const { stopDragStretch, animateTouchGlow } = lastRender();
    const d = dragRef.current;
    if (!d.active || d.pointerId !== e.pointerId) return;
    stopDragStretch();
    const stale = performance.now() - d.lastTime > 120;
    releaseVelocityRef.current = stale ? 0 : d.vxPxPerSec;
    d.active = false;
    d.grabOffsetX = 0;
    d.vxPxPerSec = 0;
    setPressed(false);
    animateTouchGlow(0);
  };

  const disconnect = () => {
    teardownEffects([
      glassMountEffect,
      glassUpdateEffect,
      layoutEffect,
      hicListenEffect,
      hicPaintEffect,
      valueEffect,
      unmountEffect,
    ]);
    glassCreatedThisCommit = false;
  };

  const snapshotOf = (d: Derived): SliderSnapshot => ({
    config: d.baseConfig,
    useHic: d.useHic,
    frostOnly: d.frostOnly,
    useContentPath: d.useContentPath,
    min: d.safeMin,
    max: d.safeMax,
    value: d.safeValue,
    normalized: d.normalized,
    valueNow: Number(d.safeValue.toFixed(3)),
    valueText: `${Math.round(d.normalized * 100)}%`,
  });

  const controller: SliderController = {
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
      try {
        wrapRef.current?.setPointerCapture(e.pointerId);
      } catch {
        // Synthetic PointerEvents in test harnesses have no active browser pointerId
      }
      setPressed(true);
      const track = trackRef.current;
      const rawDownX = track ? e.clientX - track.getBoundingClientRect().left : live.current.cx;
      const deltaFromThumb = live.current.cx - rawDownX;
      const grabOffsetX = Math.abs(deltaFromThumb) <= THUMB_W / 2 + 4 ? deltaFromThumb : 0;
      dragRef.current = {
        active: true,
        pointerId: e.pointerId,
        grabOffsetX,
        lastX: e.clientX,
        lastTime: performance.now(),
        vxPxPerSec: 0,
      };
      stopAnims();
      live.current.touchX = e.clientX;
      live.current.touchY = e.clientY;
      animateTouchGlow(1);
      updateFromClientX(e.clientX, e.clientY, false);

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
      const d = dragRef.current;
      if (!d.active || d.pointerId !== e.pointerId) return;
      updateFromClientX(e.clientX, e.clientY, true);
    },
    pointerUp: finishPointer,
    pointerCancel: finishPointer,
    keyDown(e) {
      if (destroyed) return;
      const { disabled, step, span, normalized, emitNormalized } = lastRender();
      if (disabled) return;
      const baseStep = step ? step / span : 0.05;
      const delta = e.shiftKey ? baseStep * 2 : baseStep;
      let next: number | null = null;
      if (e.key === "ArrowRight" || e.key === "ArrowUp") next = clamp01(normalized + delta);
      else if (e.key === "ArrowLeft" || e.key === "ArrowDown") next = clamp01(normalized - delta);
      else if (e.key === "PageUp") next = clamp01(normalized + 0.15);
      else if (e.key === "PageDown") next = clamp01(normalized - 0.15);
      else if (e.key === "Home") next = 0;
      else if (e.key === "End") next = 1;
      if (next === null) return;
      e.preventDefault?.();
      lastSourceRef.current = "keyboard";
      emitNormalized(next);
    },
    iconClick(end) {
      if (destroyed) return;
      const { onValueChange, safeMin, safeMax } = lastRender();
      onValueChange?.(end === "min" ? safeMin : safeMax);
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
