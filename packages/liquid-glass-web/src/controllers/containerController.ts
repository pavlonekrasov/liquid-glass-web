import { GLASS_PHYSICS } from "../core/motion.ts";
import {
  maxSpectralFactor,
  sheetScale,
  splitDisplacementTileGrey,
  tileScale,
  type DualLightingSpec,
  type GlassOptics,
} from "../core/optics.ts";
import {
  bakePolySminOpticsForCapsules,
  buildCapsuleDisplacementMap,
  buildPolySminDisplacementMapForCapsules,
  buildPolySminPathForCapsules,
  MAX_UNION_CAPSULES,
  type PolySminOpticsParams,
  type UnionCapsule,
} from "../core/union.ts";
import {
  attachUnionBackdropSurface,
  detachUnionBackdropSurface,
  notifyBackdropMirrorsDirty,
  onUnionRenderHostReset,
  renderUnionCapsulesBackdropMirror,
} from "../engines/backdropMirror.ts";
import { detectChromiumSvgBackdrop } from "../engines/capabilities.ts";
import { onProMotionMidpoint } from "../engines/proMotion.ts";
import {
  createUnionWebGLRenderer,
  isReleasedUnionCanvas,
  type UnionWebGLRenderer,
} from "../engines/unionWebgl.ts";
import { readNode, type GlassController, type GlassNodeSource } from "./contract.ts";
import { commitEffects, effectSlot, memo, memoSlot, teardownEffects } from "./runtime.ts";
import type { StageController } from "./stageController.ts";
import { readStageView, type ContainerView, type StageView } from "./views.ts";

/** What `createContainerController` takes, and what `update()` changes (GlassContainer's props). */
export interface ContainerControllerOptions {
  /** Group name (e.g. "nav"). Default: the host's own id (`idBase`). */
  readonly id?: string;
  /** Merge radius in px (default 22). */
  readonly mergeRadius?: number;
  /** The stage as this render sees it (React: the `GlassStageContext` value). Default: the stage's last commit. */
  readonly stageView?: StageView;
}

/**
 * GlassContainer's markup: the container and its union layers. A host that has no union layers yet
 * (they render only while the union can run) passes getters, read every time the component read a ref.
 */
export interface ContainerNodes {
  readonly container: GlassNodeSource<HTMLElement>;
  readonly unionWrap?: GlassNodeSource<HTMLElement>;
  readonly unionBackdrop?: GlassNodeSource<HTMLElement>;
  readonly unionMirror?: GlassNodeSource<HTMLCanvasElement>;
  readonly surfaceCanvas?: GlassNodeSource<HTMLCanvasElement>;
  readonly maskSvg?: GlassNodeSource<SVGSVGElement>;
  readonly mask?: GlassNodeSource<SVGMaskElement>;
  readonly maskPath?: GlassNodeSource<SVGPathElement>;
  /** The container's own `<svg class="lgw-svg-host">`, used only with no stage. */
  readonly localSvg?: GlassNodeSource<SVGSVGElement>;
}

/** Fixed for a container's whole life. */
export interface ContainerControllerHooks {
  /** Stable id (React passes `useId()`): the default group name and the seed of the union ids. */
  readonly idBase?: string;
  /**
   * The host renders (React): `render()` in its render phase, `layout()` in its layout effects and
   * `update()` in its passive effects. Without it, `update()` runs both effect phases at once.
   */
  readonly hostRenders?: boolean;
}

/** What GlassContainer derived while rendering. */
export interface ContainerSnapshot {
  /** The container context its children read (`GlassContainerContext`), with the same identities. */
  readonly view: ContainerView;
  readonly resolvedId: string;
  /** The union layers render (Tier 1 and Tier 2, merge radius above 0). */
  readonly enableCssUnion: boolean;
  readonly unionMaskId: string;
}

export interface ContainerDiagnostics extends ContainerSnapshot {
  /** Two or more children are fused into one union now. */
  readonly fused: boolean;
  readonly capsules: number;
  /** The Tier 1 displacement map in use: per-capsule tiles in motion, or the settled polySmin map. */
  readonly displacement: "none" | "motion" | "settled";
}

export interface ContainerController extends GlassController<ContainerControllerOptions, ContainerDiagnostics> {
  /** The container context of the last render, for children (`createSurfaceController`). */
  readonly view: ContainerView;
  /** Derives the snapshot for these options with no side effects (a host's render phase). */
  render(next?: Partial<ContainerControllerOptions>): ContainerSnapshot;
  /** GlassContainer's layout effect: the live stage values its paint loop reads. */
  layout(next?: Partial<ContainerControllerOptions>): void;
  /** Runs every effect cleanup and keeps the state (React StrictMode); the next `update()` runs them again. */
  disconnect(): void;
}

const SVG_NS = "http://www.w3.org/2000/svg";
const SHADOW_PAD = 28;
const REDUCED_MOTION_STRENGTH = 0.5;
const MAX_MOTION_TILE_CACHE = 24;

let unionEncodeCanvas: HTMLCanvasElement | null = null;
let unionEncodeCtx: CanvasRenderingContext2D | null = null;

function encodeUnionTile(width: number, height: number, data: Uint8ClampedArray): string | null {
  unionEncodeCanvas ??= document.createElement("canvas");
  unionEncodeCtx ??= unionEncodeCanvas.getContext("2d", { willReadFrequently: true });
  if (!unionEncodeCtx) return null;
  unionEncodeCanvas.width = width;
  unionEncodeCanvas.height = height;
  unionEncodeCtx.putImageData(new ImageData(new Uint8ClampedArray(data), width, height), 0, 0);
  return unionEncodeCanvas.toDataURL("image/png");
}

interface CachedCapsuleDisp {
  readonly urlX: string;
  readonly urlY: string;
  readonly dMax: number;
}

function sameCapsules(a: readonly UnionCapsule[], b: readonly UnionCapsule[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const ca = a[i];
    const cb = b[i];
    if (
      Math.abs(ca.cx - cb.cx) > 0.02 ||
      Math.abs(ca.cy - cb.cy) > 0.02 ||
      Math.abs(ca.hw - cb.hw) > 0.05 ||
      Math.abs(ca.hh - cb.hh) > 0.05 ||
      Math.abs(ca.r - cb.r) > 0.1
    ) {
      return false;
    }
  }
  return true;
}

/** A ref-shaped view of a node source, so the moved bodies keep reading `ref.current`. */
function nodeRef<T extends Element>(source: GlassNodeSource<T> | undefined): { readonly current: T | null } {
  return {
    get current() {
      return source === undefined ? null : readNode(source);
    },
  };
}

interface StageLive {
  config: StageView["config"];
  tier: StageView["tier"];
  effectiveFg: StageView["effectiveFg"];
  legibility: StageView["legibility"];
  reducedMotion: boolean;
  moreContrast: boolean;
}

type OpticsSpec = {
  optics: GlassOptics;
  lighting: DualLightingSpec;
  activeStrength: number;
  edgeAlpha: number;
  borderWidth: number;
};

let nextContainerSeq = 1;

/**
 * Like SwiftUI's GlassEffectContainer: up to 8 glass children inside it merge into one
 * continuous `polySmin` liquid-glass shape on Tier 0, Tier 1, and Tier 2.
 * The body of `GlassContainer`, framework-free: its refs, its callbacks (same dependency lists, so
 * the same identities for its children), its layout effect and its four effects keep their order.
 */
export function createContainerController(
  nodes: ContainerNodes,
  stageController: StageController | null,
  options: ContainerControllerOptions = {},
  hooks: ContainerControllerHooks = {},
): ContainerController {
  const { idBase = `lgwc${nextContainerSeq++}`, hostRenders = false } = hooks;
  const autoId = idBase;
  let input: ContainerControllerOptions = options;
  let destroyed = false;

  const containerRef = nodeRef(nodes.container);
  const unionWrapRef = nodeRef(nodes.unionWrap);
  const unionBackdropRef = nodeRef(nodes.unionBackdrop);
  const unionMirrorCanvasRef = nodeRef(nodes.unionMirror);
  const unionMirrorBackingRef: { current: HTMLCanvasElement | null } = { current: null };
  const unionMirrorAttachedRef = { current: false };
  const surfaceCanvasRef = nodeRef(nodes.surfaceCanvas);
  const maskSvgRef = nodeRef(nodes.maskSvg);
  const maskElRef = nodeRef(nodes.mask);
  const maskPathRef = nodeRef(nodes.maskPath);
  const localSvgRef = nodeRef(nodes.localSvg);

  const webglRef: { current: UnionWebGLRenderer | null } = { current: null };
  const webglInitTriedRef = { current: false };
  // The host's union canvas had its context given back (it left the document on an earlier
  // teardown) and came back: no context can draw on it again, so the union draws on a twin
  // (same tag, attributes, classes) right after it, and the host's canvas is hidden until destroy.
  // The host is hidden and shown again through its `style` attribute only, never the CSSOM: Blink
  // and WebKit write a CSSOM change back to the attribute lazily, and removeAttribute("style") after
  // `style.display = "none"` left `style=""` behind in Chrome 159 and WebKit 27.2 (not Firefox). So
  // after destroy the host's canvas serialises byte for byte as it did before the twin.
  const unionTwinRef: {
    current: { host: HTMLCanvasElement; twin: HTMLCanvasElement; style: string | null } | null;
  } = { current: null };
  const dropUnionTwin = () => {
    const t = unionTwinRef.current;
    if (!t) return;
    unionTwinRef.current = null;
    t.twin.remove();
    if (t.style === null) t.host.removeAttribute("style");
    else t.host.setAttribute("style", t.style);
  };
  const unionCanvas = (): HTMLCanvasElement | null => {
    const host = surfaceCanvasRef.current;
    if (!host) return null;
    const t = unionTwinRef.current;
    if (t && t.host === host) return t.twin;
    if (!isReleasedUnionCanvas(host) || !host.parentNode) return host;
    dropUnionTwin();
    const twin = host.cloneNode(false) as HTMLCanvasElement;
    host.after(twin);
    const style = host.getAttribute("style");
    unionTwinRef.current = { host, twin, style };
    host.setAttribute("style", `${style ? `${style}; ` : ""}display: none !important`);
    return twin;
  };

  const elementsRef: { current: Map<string, HTMLElement> } = { current: new Map() };
  const settleTimerRef: { current: number | null } = { current: null };
  const filterNodeRef: {
    current: {
      filter: SVGFilterElement;
      feX: SVGFEImageElement[];
      feY: SVGFEImageElement[];
      feDispX: SVGFEDisplacementMapElement;
      feDispY: SVGFEDisplacementMapElement;
    } | null;
  } = { current: null };
  const motionTileCacheRef: { current: Map<string, CachedCapsuleDisp> } = { current: new Map() };

  // Tracks the EXACT last rendered snapshot (never overwritten when skipped -> zero spring-tail drift!)
  const lastRenderedRef: {
    current: {
      w: number;
      h: number;
      dpr: number;
      k: number;
      caps: readonly UnionCapsule[];
      pathD: string;
    } | null;
  } = { current: null };
  const dispModeRef: { current: "none" | "motion" | "settled" } = { current: "none" };
  const lastToneKeyRef = { current: "" };
  // useRef(opticalKey): the first render's key.
  const lastOpticalKeyRef: { current: string | null } = { current: null };

  const initialStage = readStageView(stageController, options.stageView);
  // Latest values live in a ref so the 120Hz paint loop never rebinds callbacks
  const stageLiveRef: { current: StageLive } = {
    current: {
      config: initialStage.config,
      tier: initialStage.tier,
      effectiveFg: initialStage.effectiveFg,
      legibility: initialStage.legibility,
      reducedMotion: initialStage.reducedMotion,
      moreContrast: initialStage.capabilities.moreContrast,
    },
  };

  const safeIdMemo = memoSlot<string>();
  const morphGroupMemo = memoSlot<number>();
  const getLiveUnionMirrorCanvasMemo = memoSlot<() => HTMLCanvasElement | null>();
  const applyBackdropCssMemo = memoSlot<(withDispFilter: boolean) => void>();
  const buildOpticsSpecMemo = memoSlot<(caps: readonly UnionCapsule[]) => OpticsSpec>();
  const ensureFilterNodeMemo = memoSlot<() => typeof filterNodeRef.current>();
  type Paint = (w: number, h: number, caps: readonly UnionCapsule[]) => void;
  const paintUnionSurfaceMemo = memoSlot<Paint>();
  const paintUnionBackdropMirrorMemo = memoSlot<Paint>();
  const updateMotionDisplacementMemo = memoSlot<Paint>();
  const bakeSettledDisplacementMemo = memoSlot<() => void>();
  const syncUnionMemo = memoSlot<() => void>();
  const registerUnionElementMemo = memoSlot<ContainerView["registerUnionElement"]>();
  const notifyUnionMoveMemo = memoSlot<() => void>();
  const ctxMemo = memoSlot<ContainerView>();
  const unionEffect = effectSlot();
  const opticalEffect = effectSlot();
  const toneEffect = effectSlot();
  const teardownEffect = effectSlot();

  /** GlassContainer's render: everything it derived from its props and the stage, with its memos. */
  function derive(props: ContainerControllerOptions) {
    const { id } = props;
    const mergeRadius = props.mergeRadius ?? GLASS_PHYSICS.sminMergeRadiusPx;
    const safeId = memo(safeIdMemo, [autoId], () => autoId.replace(/[^a-zA-Z0-9_-]/g, ""));
    const resolvedId = id ?? autoId;
    const stage = readStageView(stageController, props.stageView);
    const { registerMorphGroup } = stage;

    const safeMergeRadius = Math.max(0, mergeRadius);
    const useHic = Boolean(stage.hicBridge);
    const frostOnly = stage.tier === "frost" || stage.config.engine === "frost";
    const enableCssUnion = !useHic && !frostOnly && safeMergeRadius > 0;

    const morphGroup = memo(morphGroupMemo, [safeMergeRadius, registerMorphGroup, resolvedId], () =>
      safeMergeRadius > 0 ? registerMorphGroup(resolvedId) : 0,
    );

    const unionFilterId = `lgw-union-disp-${safeId}`;
    const unionMaskId = `lgw-union-mask-${safeId}`;
    const unionSurfaceId = `union-${safeId}`;

    // Always resolve the live union mirror canvas from the DOM because `SwitchingHost.fallBack`
    // replaces a transferred OffscreenCanvas placeholder with a fresh `<canvas>` element.
    const getLiveUnionMirrorCanvas = memo(getLiveUnionMirrorCanvasMemo, [], () => (): HTMLCanvasElement | null => {
      return (
        unionWrapRef.current?.querySelector<HTMLCanvasElement>(".lgw-container__union-mirror") ??
        unionMirrorCanvasRef.current
      );
    });

    const useGpuUnionMirror = stage.tier === "svg-content";

    const applyBackdropCss = memo(applyBackdropCssMemo, [unionFilterId], () => (withDispFilter: boolean) => {
      const backdropEl = unionBackdropRef.current;
      if (!backdropEl) return;
      const c = stageLiveRef.current.config;
      const parts = [
        c.blur > 0.05 ? `blur(${c.blur.toFixed(2)}px)` : "",
        withDispFilter ? `url(#${unionFilterId})` : "",
        Math.abs(c.saturate - 1) > 0.005 ? `saturate(${c.saturate.toFixed(2)})` : "",
        Math.abs(c.brightness - 1) > 0.005 ? `brightness(${c.brightness.toFixed(2)})` : "",
        Math.abs(c.contrast - 1) > 0.005 ? `contrast(${c.contrast.toFixed(2)})` : "",
      ].filter(Boolean);
      const val = parts.join(" ") || "blur(2px) saturate(1.25)";
      backdropEl.style.setProperty("--lgw-union-backdrop", val);
    });

    const buildOpticsSpec = memo(buildOpticsSpecMemo, [], () => (caps: readonly UnionCapsule[]): {
      optics: GlassOptics;
      lighting: DualLightingSpec;
      activeStrength: number;
      edgeAlpha: number;
      borderWidth: number;
    } => {
      const { config: c, reducedMotion, moreContrast } = stageLiveRef.current;
      let outerRadius = Infinity;
      for (const cap of caps) outerRadius = Math.min(outerRadius, cap.r, cap.hw, cap.hh);
      if (!Number.isFinite(outerRadius)) outerRadius = 24;

      const activeStrength = moreContrast
        ? 0
        : reducedMotion
          ? c.strength * REDUCED_MOTION_STRENGTH
          : c.strength;
      const activeDispersion = moreContrast ? 0 : c.dispersion;
      const blueFactor = activeDispersion > 0.01 ? maxSpectralFactor(activeDispersion) : 1;
      const worstMultiplier =
        Math.max(1, activeStrength) *
        (c.pressCompression && !reducedMotion ? GLASS_PHYSICS.pressOpticalGain : 1) *
        blueFactor;

      const optics: GlassOptics = {
        bezel: Math.min(c.bezel, outerRadius),
        thickness: c.thickness,
        ior: c.ior,
        profile: c.profile,
        minJacobian: c.minJacobian,
        maxMultiplier: worstMultiplier,
      };

      const lighting: DualLightingSpec = {
        angleDeg: c.lightAngleDeg,
        lift: c.lightLift,
        exponent: c.lightExponent,
        backBounce: c.backBounce,
        highlight: c.highlightColor,
        shade: c.shadeColor,
      };

      const edgeAlpha = c.edgeRingAlpha;
      const borderWidth = edgeAlpha > 0.005 ? 1 : 0;
      return { optics, lighting, activeStrength, edgeAlpha, borderWidth };
    });

    const ensureFilterNode = memo(ensureFilterNodeMemo, [stageController, unionFilterId], () => () => {
      const host = stageController ? stageController.svgHost : localSvgRef.current;
      if (!host) return null;

      if (!filterNodeRef.current) {
        const filter = document.createElementNS(SVG_NS, "filter");
        filter.setAttribute("id", unionFilterId);
        filter.setAttribute("filterUnits", "userSpaceOnUse");
        filter.setAttribute("primitiveUnits", "userSpaceOnUse");
        filter.setAttribute("color-interpolation-filters", "sRGB");

        const feFlood = document.createElementNS(SVG_NS, "feFlood");
        feFlood.setAttribute("flood-color", "rgb(128,128,128)");
        feFlood.setAttribute("flood-opacity", "1");
        feFlood.setAttribute("result", "neutral");

        const mkImg = (result: string) => {
          const el = document.createElementNS(SVG_NS, "feImage");
          el.setAttribute("preserveAspectRatio", "none");
          el.setAttribute("result", result);
          el.setAttribute("x", "0");
          el.setAttribute("y", "0");
          el.setAttribute("width", "0");
          el.setAttribute("height", "0");
          return el;
        };

        const feX: SVGFEImageElement[] = [];
        const feY: SVGFEImageElement[] = [];
        const xInputs = ["neutral"];
        const yInputs = ["neutral"];
        for (let i = 0; i < MAX_UNION_CAPSULES; i++) {
          const rx = `cap_x_${i}`;
          const ry = `cap_y_${i}`;
          feX.push(mkImg(rx));
          feY.push(mkImg(ry));
          xInputs.push(rx);
          yInputs.push(ry);
        }

        const mkMerge = (result: string, inputs: readonly string[]) => {
          const m = document.createElementNS(SVG_NS, "feMerge");
          m.setAttribute("result", result);
          for (const src of inputs) {
            const node = document.createElementNS(SVG_NS, "feMergeNode");
            node.setAttribute("in", src);
            m.append(node);
          }
          return m;
        };
        const feMergeX = mkMerge("gx", xInputs);
        const feMergeY = mkMerge("gy", yInputs);

        const feMatX = document.createElementNS(SVG_NS, "feColorMatrix");
        feMatX.setAttribute("in", "gx");
        feMatX.setAttribute("type", "matrix");
        feMatX.setAttribute("values", "1 0 0 0 0  0 0 0 0 0.5  0 0 0 0 0.5  0 0 0 1 0");
        feMatX.setAttribute("result", "mx");

        const feMatY = document.createElementNS(SVG_NS, "feColorMatrix");
        feMatY.setAttribute("in", "gy");
        feMatY.setAttribute("type", "matrix");
        feMatY.setAttribute("values", "0 0 0 0 0.5  0 1 0 0 0  0 0 0 0 0.5  0 0 0 1 0");
        feMatY.setAttribute("result", "my");

        const feDispX = document.createElementNS(SVG_NS, "feDisplacementMap");
        feDispX.setAttribute("in", "SourceGraphic");
        feDispX.setAttribute("in2", "mx");
        feDispX.setAttribute("xChannelSelector", "R");
        feDispX.setAttribute("yChannelSelector", "G");
        feDispX.setAttribute("result", "dx");

        const feDispY = document.createElementNS(SVG_NS, "feDisplacementMap");
        feDispY.setAttribute("in", "dx");
        feDispY.setAttribute("in2", "my");
        feDispY.setAttribute("xChannelSelector", "R");
        feDispY.setAttribute("yChannelSelector", "G");

        filter.append(
          feFlood,
          ...feX,
          ...feY,
          feMergeX,
          feMergeY,
          feMatX,
          feMatY,
          feDispX,
          feDispY,
        );
        host.append(filter);
        filterNodeRef.current = { filter, feX, feY, feDispX, feDispY };
      } else if (filterNodeRef.current.filter.parentNode !== host) {
        host.append(filterNodeRef.current.filter);
      }

      return filterNodeRef.current;
    });

    /**
     * Renders unified pure-SDF outer shadow + Beer–Lambert tint + scrim + exact 3D Schlick
     * Fresnel + 1px optical edge across 2..8 capsules at FULL Retina DPR on EVERY frame via
     * WebGL2 (~0.15ms/frame), falling back seamlessly to the identical pure-math CPU renderer.
     */
    const paintUnionSurface = memo(
      paintUnionSurfaceMemo,
      [buildOpticsSpec, safeMergeRadius],
      () => (w: number, h: number, caps: readonly UnionCapsule[]) => {
        const canvas = unionCanvas();
        if (!canvas || caps.length === 0) return;
        const { config: c, effectiveFg, legibility } = stageLiveRef.current;
        const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
        const scale = sheetScale(dpr);

        const { optics, lighting, edgeAlpha, borderWidth } = buildOpticsSpec(caps);
        const isLightFg = effectiveFg === "light";
        const bodyRgb = c.adaptiveContrast
          ? isLightFg
            ? { r: 12, g: 16, b: 26 }
            : { r: 250, g: 251, b: 254 }
          : c.tintColor;
        const scrimRgb =
          c.adaptiveContrast && legibility
            ? { r: legibility.scrimRgb[0], g: legibility.scrimRgb[1], b: legibility.scrimRgb[2] }
            : { r: 0, g: 0, b: 0 };
        const scrimAlpha =
          c.adaptiveContrast && legibility && legibility.scrimAlpha > 0.005
            ? legibility.scrimAlpha
            : 0;
        const edgeRgb = c.edgeRingLight ? { r: 255, g: 255, b: 255 } : { r: 15, g: 18, b: 26 };

        const params: PolySminOpticsParams = {
          optics,
          lighting,
          bodyRgb,
          bodyAlpha: c.tintAlpha,
          rimAlphaMin: c.rimAlphaMin,
          scrimRgb,
          scrimAlpha,
          edgeRgb,
          edgeAlpha,
          borderWidth,
          shadowAlpha: c.shadowAlpha,
          padCss: SHADOW_PAD,
          scale,
        };

        if (!webglInitTriedRef.current) {
          webglInitTriedRef.current = true;
          webglRef.current = createUnionWebGLRenderer(canvas);
        }

        if (webglRef.current && webglRef.current.renderCapsules(w, h, caps, safeMergeRadius, params)) {
          return;
        }

        // Identical pure-math CPU fallback (still full DPR and zero destination-out fringe)
        const tile = bakePolySminOpticsForCapsules(w, h, caps, safeMergeRadius, params);
        if (canvas.width !== tile.width || canvas.height !== tile.height) {
          canvas.width = tile.width;
          canvas.height = tile.height;
        }
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.putImageData(
          new ImageData(new Uint8ClampedArray(tile.data), tile.width, tile.height),
          0,
          0,
        );
      },
    );

    const paintUnionBackdropMirror: Paint = memo(
      paintUnionBackdropMirrorMemo,
      [buildOpticsSpec, getLiveUnionMirrorCanvas, safeMergeRadius, unionSurfaceId],
      () => (w: number, h: number, caps: readonly UnionCapsule[]) => {
        const mirrorCanvas = getLiveUnionMirrorCanvas();
        const containerEl = containerRef.current;
        if (!mirrorCanvas || !containerEl) return;
        const forceGpuMirror = stageLiveRef.current.tier === "svg-content";
        if (!forceGpuMirror && detectChromiumSvgBackdrop()) {
          mirrorCanvas.hidden = true;
          return;
        }
        const { optics, activeStrength } = buildOpticsSpec(caps);
        if (activeStrength <= 0.01) {
          mirrorCanvas.hidden = true;
          return;
        }
        if (!unionMirrorAttachedRef.current) {
          unionMirrorAttachedRef.current = attachUnionBackdropSurface(
            unionSurfaceId,
            mirrorCanvas,
            forceGpuMirror,
          );
          if (!unionMirrorAttachedRef.current) {
            mirrorCanvas.hidden = true;
            return;
          }
        }
        const c = stageLiveRef.current.config;
        if (!unionMirrorBackingRef.current) {
          unionMirrorBackingRef.current = document.createElement("canvas");
        }
        let minR = Infinity;
        for (const cap of caps) minR = Math.min(minR, cap.r, cap.hw, cap.hh);
        renderUnionCapsulesBackdropMirror(
          unionSurfaceId,
          containerEl,
          unionMirrorBackingRef.current,
          w,
          h,
          caps,
          safeMergeRadius,
          {
            radius: Number.isFinite(minR) ? minR : 24,
            bezel: optics.bezel,
            thickness: optics.thickness,
            ior: optics.ior,
            profile: optics.profile,
            minJacobian: optics.minJacobian,
            strength: activeStrength,
            dispersion: c.dispersion,
            blur: c.blur,
            saturate: c.saturate,
            brightness: c.brightness,
            contrast: c.contrast,
          },
          () => {
            const snap = lastRenderedRef.current;
            if (snap) paintUnionBackdropMirror(snap.w, snap.h, snap.caps);
          },
          (ok) => {
            const live = getLiveUnionMirrorCanvas();
            if (live && lastRenderedRef.current) live.hidden = !ok;
          },
          forceGpuMirror,
        );
      },
    );

    /**
     * Keeps Tier 1 Snell refraction LIVE on every single 120Hz motion frame across 2..8 shapes
     * by translating pre-baked static per-capsule displacement tiles (0 PNG encodes per frame!).
     */
    const updateMotionDisplacement = memo(
      updateMotionDisplacementMemo,
      [applyBackdropCss, buildOpticsSpec, ensureFilterNode, paintUnionBackdropMirror],
      () => (w: number, h: number, caps: readonly UnionCapsule[]) => {
        if (stageLiveRef.current.tier === "svg-content" || !detectChromiumSvgBackdrop()) {
          applyBackdropCss(false);
          paintUnionBackdropMirror(w, h, caps);
          dispModeRef.current = "none";
          return;
        }

        const { optics, activeStrength } = buildOpticsSpec(caps);
        if (activeStrength <= 0.01) {
          applyBackdropCss(false);
          dispModeRef.current = "none";
          return;
        }

        const node = ensureFilterNode();
        if (!node) return;

        const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
        const s = tileScale(dpr);
        const cache = motionTileCacheRef.current;
        const optSig = [
          optics.profile,
          optics.bezel.toFixed(2),
          optics.thickness.toFixed(2),
          optics.ior.toFixed(4),
          optics.minJacobian.toFixed(3),
          (optics.maxMultiplier ?? 1).toFixed(3),
          Math.max(0, activeStrength).toFixed(3),
          s.toFixed(2),
        ].join("|");

        const tiles: CachedCapsuleDisp[] = [];
        let maxD = 0;
        const count = Math.min(MAX_UNION_CAPSULES, caps.length);
        for (let i = 0; i < count; i++) {
          const cap = caps[i];
          const cw = cap.hw * 2;
          const ch = cap.hh * 2;
          const key = `${cw.toFixed(1)}|${ch.toFixed(1)}|${cap.r.toFixed(1)}|${optSig}`;
          let entry = cache.get(key);
          if (!entry) {
            const res = buildCapsuleDisplacementMap(cw, ch, cap.r, optics, s);
            const prewarpDevPx = 2 * res.dMax * Math.max(0, activeStrength) * s;
            const grey = splitDisplacementTileGrey(res.tile, prewarpDevPx);
            const urlX = encodeUnionTile(grey.x.width, grey.x.height, grey.x.data);
            const urlY = encodeUnionTile(grey.y.width, grey.y.height, grey.y.data);
            if (!urlX || !urlY) return;
            entry = { urlX, urlY, dMax: res.dMax };
            if (cache.size >= MAX_MOTION_TILE_CACHE) {
              const oldest = cache.keys().next().value;
              if (oldest !== undefined) cache.delete(oldest);
            }
            cache.set(key, entry);
          }
          tiles.push(entry);
          if (entry.dMax > maxD) maxD = entry.dMax;
        }

        const { filter, feX, feY, feDispX, feDispY } = node;
        const wStr = w.toFixed(2);
        const hStr = h.toFixed(2);
        filter.setAttribute("x", "0");
        filter.setAttribute("y", "0");
        filter.setAttribute("width", wStr);
        filter.setAttribute("height", hStr);

        for (let i = 0; i < MAX_UNION_CAPSULES; i++) {
          const elX = feX[i];
          const elY = feY[i];
          if (i < count) {
            const cap = caps[i];
            const tile = tiles[i];
            if (dispModeRef.current !== "motion" || elX.getAttribute("href") !== tile.urlX) {
              elX.setAttribute("href", tile.urlX);
              elY.setAttribute("href", tile.urlY);
            }
            const xStr = (cap.cx - cap.hw).toFixed(2);
            const yStr = (cap.cy - cap.hh).toFixed(2);
            const cwStr = (cap.hw * 2).toFixed(2);
            const chStr = (cap.hh * 2).toFixed(2);
            for (const el of [elX, elY]) {
              el.setAttribute("x", xStr);
              el.setAttribute("y", yStr);
              el.setAttribute("width", cwStr);
              el.setAttribute("height", chStr);
            }
          } else {
            for (const el of [elX, elY]) {
              el.setAttribute("x", "0");
              el.setAttribute("y", "0");
              el.setAttribute("width", "0");
              el.setAttribute("height", "0");
            }
          }
        }

        const dispScale = 2 * maxD * Math.max(0, activeStrength);
        const scaleStr = String(Math.round(dispScale * 1000) / 1000);
        feDispX.setAttribute("scale", scaleStr);
        feDispY.setAttribute("scale", scaleStr);
        applyBackdropCss(dispScale > 0.05);
        dispModeRef.current = "motion";
      },
    );

    /** Upgrades Tier 1 displacement map to the unified 2x polySmin saddle field once settled. */
    const bakeSettledDisplacement = memo(
      bakeSettledDisplacementMemo,
      [
        applyBackdropCss,
        buildOpticsSpec,
        enableCssUnion,
        ensureFilterNode,
        paintUnionBackdropMirror,
        paintUnionSurface,
        safeMergeRadius,
      ],
      () => () => {
        const snap = lastRenderedRef.current;
        if (!enableCssUnion || !snap) return;

        // Ensure full-DPR surface reflects latest optics/config
        paintUnionSurface(snap.w, snap.h, snap.caps);

        if (stageLiveRef.current.tier === "svg-content" || !detectChromiumSvgBackdrop()) {
          applyBackdropCss(false);
          paintUnionBackdropMirror(snap.w, snap.h, snap.caps);
          dispModeRef.current = "none";
          return;
        }

        const { optics, activeStrength } = buildOpticsSpec(snap.caps);
        if (activeStrength <= 0.01) {
          applyBackdropCss(false);
          dispModeRef.current = "none";
          return;
        }

        const node = ensureFilterNode();
        if (!node) return;

        const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
        const s = tileScale(dpr);
        const { tile, dMax } = buildPolySminDisplacementMapForCapsules(
          snap.w,
          snap.h,
          snap.caps,
          safeMergeRadius,
          optics,
          s,
        );
        const dispScale = 2 * dMax * Math.max(0, activeStrength);
        const grey = splitDisplacementTileGrey(tile, dispScale * s);
        const dataUrlX = encodeUnionTile(grey.x.width, grey.x.height, grey.x.data);
        const dataUrlY = encodeUnionTile(grey.y.width, grey.y.height, grey.y.data);
        if (!dataUrlX || !dataUrlY) return;

        const { filter, feX, feY, feDispX, feDispY } = node;
        const wStr = snap.w.toFixed(2);
        const hStr = snap.h.toFixed(2);
        filter.setAttribute("x", "0");
        filter.setAttribute("y", "0");
        filter.setAttribute("width", wStr);
        filter.setAttribute("height", hStr);

        for (const [el, url] of [
          [feX[0], dataUrlX],
          [feY[0], dataUrlY],
        ] as const) {
          el.setAttribute("x", "0");
          el.setAttribute("y", "0");
          el.setAttribute("width", wStr);
          el.setAttribute("height", hStr);
          el.setAttribute("href", url);
        }

        // Collapse extra motion slots while unified polySmin saddle tile is active
        for (let i = 1; i < MAX_UNION_CAPSULES; i++) {
          for (const el of [feX[i], feY[i]]) {
            el.setAttribute("x", "0");
            el.setAttribute("y", "0");
            el.setAttribute("width", "0");
            el.setAttribute("height", "0");
          }
        }

        const scaleStr = String(Math.round(dispScale * 1000) / 1000);
        feDispX.setAttribute("scale", scaleStr);
        feDispY.setAttribute("scale", scaleStr);
        applyBackdropCss(dispScale > 0.05);
        dispModeRef.current = "settled";
      },
    );

    const syncUnion = memo(
      syncUnionMemo,
      [
        bakeSettledDisplacement,
        enableCssUnion,
        getLiveUnionMirrorCanvas,
        paintUnionSurface,
        safeMergeRadius,
        unionMaskId,
        updateMotionDisplacement,
      ],
      () => () => {
        // A destroyed container paints nothing more (a vanilla host may unregister children after it).
        if (destroyed) return;
        const containerEl = containerRef.current;
        const unionWrap = unionWrapRef.current;
        if (!containerEl || !unionWrap) return;

        const clearUnion = () => {
          const wasFused = containerEl.hasAttribute("data-lgw-union");
          containerEl.removeAttribute("data-lgw-union");
          containerEl.removeAttribute("data-lgw-union-orb-cx");
          containerEl.removeAttribute("data-lgw-union-count");
          unionWrap.style.display = "none";
          const liveMirror = getLiveUnionMirrorCanvas();
          if (liveMirror) liveMirror.hidden = true;
          lastRenderedRef.current = null;
          dispModeRef.current = "none";
          if (settleTimerRef.current !== null) {
            window.clearTimeout(settleTimerRef.current);
            settleTimerRef.current = null;
          }
          if (wasFused) notifyBackdropMirrorsDirty();
        };

        if (!enableCssUnion || elementsRef.current.size < 2) {
          clearUnion();
          return;
        }

        const cr = containerEl.getBoundingClientRect();
        if (cr.width <= 4 || cr.height <= 4) {
          clearUnion();
          return;
        }

        const caps: UnionCapsule[] = [];
        for (const el of elementsRef.current.values()) {
          const r = el.getBoundingClientRect();
          if (r.width <= 4 || r.height <= 4) continue;
          const hw = r.width / 2;
          const hh = r.height / 2;
          const rawRad = getComputedStyle(el).borderTopLeftRadius.trim().split(/\s+/)[0] ?? "";
          const parsedRad = Number.parseFloat(rawRad);
          const cssRad = Number.isFinite(parsedRad)
            ? rawRad.endsWith("%")
              ? (parsedRad / 100) * r.width
              : parsedRad
            : Math.min(hw, hh);
          caps.push({
            cx: r.left - cr.left + hw,
            cy: r.top - cr.top + hh,
            hw,
            hh,
            r: Math.max(2, Math.min(cssRad, hw, hh)),
          });
          if (caps.length >= MAX_UNION_CAPSULES) break;
        }

        if (caps.length < 2) {
          clearUnion();
          return;
        }

        // Deterministic left-to-right, top-to-bottom ordering for stable SDF folding & change checks.
        caps.sort((p, q) => (Math.abs(p.cx - q.cx) > 0.5 ? p.cx - q.cx : p.cy - q.cy));

        const contour = buildPolySminPathForCapsules(caps, safeMergeRadius);
        if (!contour) {
          clearUnion();
          return;
        }

        containerEl.setAttribute("data-lgw-union", "true");
        containerEl.setAttribute("data-lgw-union-count", String(caps.length));
        unionWrap.style.display = "block";

        // Exact fractional CSS dimensions (eliminates Math.ceil sub-pixel rim stretch)
        const w = cr.width;
        const h = cr.height;
        const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;

        // Compare against the LAST ACTUALLY RENDERED pose (tight 0.02px threshold -> zero spring-tail drift!)
        const prev = lastRenderedRef.current;
        const changed =
          !prev ||
          Math.abs(dpr - prev.dpr) > 0.01 ||
          Math.abs(prev.k - safeMergeRadius) > 0.05 ||
          Math.abs(prev.w - w) > 0.05 ||
          Math.abs(prev.h - h) > 0.05 ||
          !sameCapsules(prev.caps, caps);

        if (!changed) return;

        const pathD = contour.path;
        lastRenderedRef.current = { w, h, dpr, k: safeMergeRadius, caps, pathD };
        const rightmost = caps[caps.length - 1];
        containerEl.setAttribute("data-lgw-union-orb-cx", rightmost.cx.toFixed(2));

        // 1. Synchronous inline DOM SVG <mask> (ZERO async data-URI decode lag!)
        const wStr = w.toFixed(2);
        const hStr = h.toFixed(2);
        maskSvgRef.current?.setAttribute("viewBox", `0 0 ${wStr} ${hStr}`);
        if (maskElRef.current) {
          maskElRef.current.setAttribute("width", wStr);
          maskElRef.current.setAttribute("height", hStr);
        }
        maskPathRef.current?.setAttribute("d", pathD);

        const backdropEl = unionBackdropRef.current;
        if (backdropEl) {
          const maskRef = `url(#${unionMaskId})`;
          if (backdropEl.style.maskImage !== maskRef) {
            backdropEl.style.setProperty("-webkit-mask-image", maskRef);
            backdropEl.style.maskImage = maskRef;
          }
        }

        // 2. Full-DPR WebGL2 pure-SDF outer shadow + Beer–Lambert + exact 3D Schlick Fresnel (~0.15ms!)
        paintUnionSurface(w, h, caps);

        // 3. Live zero-bake Tier 1 Snell refraction during motion (never snaps flat!)
        updateMotionDisplacement(w, h, caps);

        // 4. Upgrade displacement map to unified 2x polySmin saddle once motion truly settles
        if (settleTimerRef.current !== null) window.clearTimeout(settleTimerRef.current);
        settleTimerRef.current = window.setTimeout(() => {
          settleTimerRef.current = null;
          bakeSettledDisplacement();
        }, 65);
      },
    );

    const registerUnionElement = memo(
      registerUnionElementMemo,
      [syncUnion],
      () => (key: string, el: HTMLElement | null) => {
        if (el) elementsRef.current.set(key, el);
        else elementsRef.current.delete(key);
        syncUnion();
      },
    );

    const notifyUnionMove = memo(notifyUnionMoveMemo, [syncUnion], () => () => {
      syncUnion();
    });

    // Rebake only when optical or accessibility properties change (motion preset/spring changes need zero re-bakes)
    const opticalKey = `${stage.config.variant}|${stage.config.profile}|${stage.config.bezel}|${stage.config.thickness}|${stage.config.ior}|${stage.config.minJacobian}|${stage.config.strength}|${stage.config.blur}|${stage.config.saturate}|${stage.config.brightness}|${stage.config.contrast}|${stage.config.tintColor.r},${stage.config.tintColor.g},${stage.config.tintColor.b}|${stage.config.tintAlpha}|${stage.config.rimAlphaMin}|${stage.config.lightAngleDeg}|${stage.config.lightLift}|${stage.config.lightExponent}|${stage.config.backBounce}|${stage.config.highlightColor.r},${stage.config.highlightColor.g},${stage.config.highlightColor.b},${stage.config.highlightColor.a}|${stage.config.shadeColor.r},${stage.config.shadeColor.g},${stage.config.shadeColor.b},${stage.config.shadeColor.a}|${stage.config.edgeRingAlpha}|${stage.config.edgeRingLight}|${stage.config.shadowAlpha}|${stage.reducedMotion}|${stage.capabilities.moreContrast}`;
    lastOpticalKeyRef.current ??= opticalKey;

    // Repaint only the WebGL2 surface when text polarity or scrim values change (keeps Snell filter intact)
    const scrimKey = stage.legibility
      ? `${stage.legibility.scrimRgb.join(",")}:${stage.legibility.scrimAlpha.toFixed(3)}`
      : "none";
    const toneKey = `${stage.effectiveFg}|${scrimKey}`;

    const ctx = memo(
      ctxMemo,
      [resolvedId, morphGroup, safeMergeRadius, registerUnionElement, notifyUnionMove],
      (): ContainerView => ({
        id: resolvedId,
        morphGroup,
        mergeRadius: safeMergeRadius,
        registerUnionElement,
        notifyUnionMove,
      }),
    );
    lastView = ctx;

    return {
      stage,
      resolvedId,
      enableCssUnion,
      unionMaskId,
      unionSurfaceId,
      useGpuUnionMirror,
      paintUnionBackdropMirror,
      paintUnionSurface,
      bakeSettledDisplacement,
      syncUnion,
      opticalKey,
      toneKey,
      ctx,
    };
  }

  type Derived = ReturnType<typeof derive>;
  let lastView: ContainerView | null = null;
  let committed: Derived | null = null;

  /** GlassContainer's layout effect (every commit). */
  function commitLayout({ stage }: Derived) {
    stageLiveRef.current = {
      config: stage.config,
      tier: stage.tier,
      effectiveFg: stage.effectiveFg,
      legibility: stage.legibility,
      reducedMotion: stage.reducedMotion,
      moreContrast: stage.capabilities.moreContrast,
    };
  }

  /** GlassContainer's effects, in its order, with its dependency lists. */
  function commit(derived: Derived) {
    const {
      stage,
      enableCssUnion,
      unionSurfaceId,
      useGpuUnionMirror,
      paintUnionBackdropMirror,
      paintUnionSurface,
      bakeSettledDisplacement,
      syncUnion,
      opticalKey,
      toneKey,
    } = derived;
    committed = derived;

    commitEffects([
      [
        unionEffect,
        [enableCssUnion, paintUnionBackdropMirror, syncUnion, stage.layoutVersion, useGpuUnionMirror],
        () => {
          if (!enableCssUnion) {
            containerRef.current?.removeAttribute("data-lgw-union");
            containerRef.current?.removeAttribute("data-lgw-union-orb-cx");
            containerRef.current?.removeAttribute("data-lgw-union-count");
            if (unionWrapRef.current) unionWrapRef.current.style.display = "none";
            lastRenderedRef.current = null;
            dispModeRef.current = "none";
            return;
          }
          syncUnion();
          const raf = requestAnimationFrame(syncUnion);
          const el = containerRef.current;
          const ro = el ? new ResizeObserver(() => syncUnion()) : null;
          if (el && ro) ro.observe(el);
          window.addEventListener("resize", syncUnion);
          const onScroll = () => {
            const snap = lastRenderedRef.current;
            if (snap && (stageLiveRef.current.tier === "svg-content" || !detectChromiumSvgBackdrop())) {
              paintUnionBackdropMirror(snap.w, snap.h, snap.caps);
            }
          };
          window.addEventListener("scroll", onScroll, { passive: true, capture: true });
          // Repaint union mirror when worker becomes ready, falls back to local, or resumes from background.
          const unsubReset = onUnionRenderHostReset(() => {
            const snap = lastRenderedRef.current;
            if (snap && (stageLiveRef.current.tier === "svg-content" || !detectChromiumSvgBackdrop())) {
              paintUnionBackdropMirror(snap.w, snap.h, snap.caps);
            }
          }, useGpuUnionMirror);
          // Phase 4 opt-in ProMotion: keep fused unions aligned on 120 Hz midpoint ticks during motion.
          const unsubMidpoint = onProMotionMidpoint(() => {
            const snap = lastRenderedRef.current;
            if (snap && (stageLiveRef.current.tier === "svg-content" || !detectChromiumSvgBackdrop())) {
              syncUnion();
            }
          });
          return () => {
            cancelAnimationFrame(raf);
            ro?.disconnect();
            window.removeEventListener("resize", syncUnion);
            window.removeEventListener("scroll", onScroll, true);
            unsubReset();
            unsubMidpoint();
          };
        },
      ],
      [
        opticalEffect,
        [enableCssUnion, opticalKey, bakeSettledDisplacement],
        () => {
          if (lastOpticalKeyRef.current === opticalKey) return;
          lastOpticalKeyRef.current = opticalKey;
          if (!enableCssUnion || !lastRenderedRef.current) return;
          motionTileCacheRef.current.clear();
          bakeSettledDisplacement();
        },
      ],
      [
        toneEffect,
        [enableCssUnion, toneKey, paintUnionSurface],
        () => {
          const snap = lastRenderedRef.current;
          if (!enableCssUnion || !snap) {
            lastToneKeyRef.current = toneKey;
            return;
          }
          if (lastToneKeyRef.current === toneKey) return;
          lastToneKeyRef.current = toneKey;
          paintUnionSurface(snap.w, snap.h, snap.caps);
        },
      ],
      [
        teardownEffect,
        [enableCssUnion, unionSurfaceId],
        () => {
          if (!enableCssUnion) return;
          return () => {
            if (settleTimerRef.current !== null) {
              window.clearTimeout(settleTimerRef.current);
              settleTimerRef.current = null;
            }
            filterNodeRef.current?.filter.remove();
            filterNodeRef.current = null;
            if (unionMirrorAttachedRef.current) {
              detachUnionBackdropSurface(unionSurfaceId, true);
              unionMirrorAttachedRef.current = false;
            }
            // The twin leaves first, so its context is given back at once.
            dropUnionTwin();
            webglRef.current?.destroy();
            webglRef.current = null;
            webglInitTriedRef.current = false;
          };
        },
      ],
    ]);
  }

  const snapshotOf = (d: Derived): ContainerSnapshot => ({
    view: d.ctx,
    resolvedId: d.resolvedId,
    enableCssUnion: d.enableCssUnion,
    unionMaskId: d.unionMaskId,
  });

  const disconnect = () => {
    teardownEffects([unionEffect, opticalEffect, toneEffect, teardownEffect]);
  };

  const controller: ContainerController = {
    get el() {
      return containerRef.current;
    },
    get view() {
      return lastView ?? derive(input).ctx;
    },
    render(next = {}) {
      return snapshotOf(derive({ ...input, ...next }));
    },
    layout(next = {}) {
      if (destroyed) return;
      input = { ...input, ...next };
      commitLayout(derive(input));
    },
    update(next) {
      if (destroyed) return;
      input = { ...input, ...next };
      const derived = derive(input);
      // A rendering host ran the layout effect already (`layout()`); everyone else runs it here.
      if (!hostRenders) commitLayout(derived);
      commit(derived);
    },
    disconnect,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      disconnect();
    },
    getDiagnostics() {
      const d = committed ?? derive(input);
      const snap = lastRenderedRef.current;
      return {
        ...snapshotOf(d),
        fused: snap !== null,
        capsules: snap ? snap.caps.length : 0,
        displacement: dispModeRef.current,
      };
    },
  };
  if (!hostRenders) controller.update({});
  return controller;
}
