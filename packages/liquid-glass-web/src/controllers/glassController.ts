import { GLASS_PHYSICS } from "../core/motion.ts";
import { LruCache } from "../core/lruCache.ts";
import { getGlassTelemetry, GLASS_TELEMETRY_COUNTER } from "../core/telemetry.ts";
import type { RgbColor } from "../core/color.ts";
import {
  bakeBodyOverlay,
  bakeLightOverlay,
  boundingBoxFilterUnits,
  boxAspectMapMatrix,
  boxDisplacementScale,
  buildDisplacementTiles,
  buildGreyDisplacementTiles,
  contentSpectralBandAlpha,
  LENS_ORDER,
  lensLayout,
  lensPartRect,
  lensRectInBoxUnits,
  maxSpectralFactor,
  sheetScale,
  SPECTRAL_BANDS,
  SPECTRAL_BANDS_2,
  spectralDelta,
  tileScale,
  type DualLightingSpec,
  type GlassOptics,
  type LensPart,
  type LensRect,
  type Srgba,
} from "../core/optics.ts";
import { directAlphaBoxKey, type Tile } from "../core/overlay.ts";
import type { ResolvedGlassConfig } from "../core/presets.ts";
import type { BackdropMirrorOptics, BackdropMirrorState } from "../engines/backdropMirror.ts";
import { detectChromiumSvgBackdrop } from "../engines/capabilities.ts";
import {
  createBackdropMirrorController,
  type BackdropMirrorController,
} from "./backdropMirrorController.ts";
import {
  readNode,
  type GlassController,
  type GlassControllerScheduling,
  type GlassNodeSource,
} from "./contract.ts";
import { commitEffects, effectSlot, memo, memoSlot, teardownEffects } from "./runtime.ts";

export interface LiquidGlassDiagnostics {
  readonly engine: "html-in-canvas" | "svg-backdrop" | "svg-content" | "frost";
  readonly dpr: number;
  readonly width: number;
  readonly height: number;
  readonly radius: number;
  readonly bezel: number;
  readonly dMax: number;
  readonly rawMinJacobian: number;
  readonly clampedMinJacobian: number;
  readonly foldClamped: boolean;
  readonly scale: number;
  readonly spectralSpreadPx: number;
  readonly bakeMs: number;
}

/** Per-glass options, shared by `createGlassController` and React's `useLiquidGlass`. */
export interface LiquidGlassOptions {
  readonly role?: "surface" | "loupe";
  readonly scaleMultiplier?: number;
  /** Tier 2: refract content through `filter: url(#...)` (Safari, Firefox). */
  readonly contentPath?: boolean;
  /** Foreground polarity of refracted content on Tier 2 ("dark" enables subtractive cyan/orange fringes over light glass). */
  readonly contentInk?: "light" | "dark";
  /** Tier 2: refract the live scene/backdrop behind this surface via GPU WebGL2 (defaults to true for surfaces). */
  readonly mirrorBackdrop?: boolean;
  /** Turns off refraction but keeps the lighting and tint overlays. */
  readonly frostOnly?: boolean;
  readonly blurOverride?: number;
  readonly tintAlphaOverride?: number;
  readonly enabled?: boolean;
}

const SVG_NS = "http://www.w3.org/2000/svg";
const LOUPE_SATURATE = 1.03;
const LOUPE_BRIGHTNESS = 1.03;
const LOUPE_RING_BUMP = 0.04;
const LOUPE_RING_MAX = 0.2;
const REDUCED_MOTION_STRENGTH = 0.5;
const FILTER_PIPELINE_VERSION = 6;

const GREY_X_PARTS: readonly Exclude<LensPart, "neutral" | "top" | "bottom">[] = [
  "left",
  "right",
  "tl",
  "tr",
  "bl",
  "br",
];
const GREY_Y_PARTS: readonly Exclude<LensPart, "neutral" | "left" | "right">[] = [
  "top",
  "bottom",
  "tl",
  "tr",
  "bl",
  "br",
];

interface CachedGreyTiles {
  readonly dMax: number;
  readonly rawMinJacobian: number;
  readonly clampedMinJacobian: number;
  readonly folded: boolean;
  readonly neutralUrl: string | null;
  readonly xUrls: Record<Exclude<LensPart, "neutral" | "top" | "bottom">, string | null>;
  readonly yUrls: Record<Exclude<LensPart, "neutral" | "left" | "right">, string | null>;
}

interface CachedColorTiles {
  readonly dMax: number;
  readonly rawMinJacobian: number;
  readonly clampedMinJacobian: number;
  readonly folded: boolean;
  readonly urls: Record<LensPart, string | null>;
}

// Bounded LRU caches for encoded overlay & displacement PNG data URLs.
// Identical sibling controls, theme toggles, and remounts reuse byte-identical
// encoded tiles in O(1) without repeating CPU rasterization or PNG encoding.
const lightOverlayCache = new LruCache<string, { readonly mask: string; readonly color: string }>(48);
const bodyOverlayCache = new LruCache<string, string>(48);
const greyTilesCache = new LruCache<string, CachedGreyTiles>(32);
const colorTilesCache = new LruCache<string, CachedColorTiles>(32);

function opticsKeyPart(o: GlassOptics): string {
  return `${o.bezel.toFixed(3)}|${o.thickness.toFixed(3)}|${o.ior.toFixed(4)}|${o.profile}|${o.minJacobian.toFixed(4)}|${(o.maxMultiplier ?? 1).toFixed(4)}`;
}

let sharedCanvas: HTMLCanvasElement | null = null;
let sharedCtx: CanvasRenderingContext2D | null = null;

function encodeTile(tile: Tile): string | null {
  sharedCanvas ??= document.createElement("canvas");
  sharedCtx ??= sharedCanvas.getContext("2d", { willReadFrequently: true });
  if (!sharedCtx) return null;
  sharedCanvas.width = tile.width;
  sharedCanvas.height = tile.height;
  sharedCtx.putImageData(
    new ImageData(new Uint8ClampedArray(tile.data), tile.width, tile.height),
    0,
    0,
  );
  return sharedCanvas.toDataURL("image/png");
}

function setAttrs(el: Element, attrs: Record<string, string | number>) {
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
}

function placeRect(el: Element, rect: LensRect | null, box?: { width: number; height: number }) {
  const r = box
    ? lensRectInBoxUnits(rect, box.width, box.height)
    : (rect ?? { x: 0, y: 0, width: 0, height: 0 });
  setAttrs(el, { x: r.x, y: r.y, width: r.width, height: r.height });
}

type DispersionMode = "single" | "spectral2" | "spectral5";

interface DisplacementPass {
  readonly el: SVGFEDisplacementMapElement;
  readonly band: number;
  readonly axis: "x" | "y" | "xy" | "min";
}

interface FilterRefs {
  filter: SVGFilterElement;
  parts: Partial<Record<LensPart, SVGFEImageElement>>;
  greyNeutral?: SVGFEImageElement;
  greyXParts?: Partial<Record<LensPart, SVGFEImageElement>>;
  greyYParts?: Partial<Record<LensPart, SVGFEImageElement>>;
  aspectMatrix?: SVGFEColorMatrixElement;
  displacements: DisplacementPass[];
  dispersionMode: DispersionMode;
  transparentSafe: boolean;
  darkInk: boolean;
  boxUnits: boolean;
  greySplit: boolean;
  box: { width: number; height: number };
  version: number;
}

/**
 * Tier 1 (Chromium `backdrop-filter: url()`) uses pure-greyscale X and Y displacement
 * maps (`greySplit = true`) fused with `feColorMatrix` into two sequential axis passes.
 * Neutral greys sit on the D65 achromatic axis so Display-P3 / Rec.2020 screens do not
 * skew or shrink the rim pull (Rule W7), while holding 60 fps (`p50 ~16.7 ms`).
 * Tier 2 uses five spectral bands on Gecko (`userSpaceOnUse`). On WebKit
 * (`objectBoundingBox`), every SVG filter stays strictly within Rule W5's 2-pass
 * `feDisplacementMap` budget: small lifted loupes normalize aspect ratio with one
 * `feColorMatrix` to run 2-band Warm/Cool dispersion (`spectral2`, 2 passes total), while
 * full-size SVG fallback mirrors run a single 2-pass axis split.
 */
function buildFilterNode(
  id: string,
  dispersionMode: DispersionMode,
  transparentSafe: boolean,
  boxUnits: boolean,
  greySplit: boolean,
  darkInk: boolean,
): FilterRefs {
  const filter = document.createElementNS(SVG_NS, "filter");
  const units = boxUnits ? "objectBoundingBox" : "userSpaceOnUse";
  setAttrs(filter, {
    id,
    filterUnits: units,
    primitiveUnits: units,
    "color-interpolation-filters": "sRGB",
    x: 0,
    y: 0,
    width: 0,
    height: 0,
  });

  const displacements: DisplacementPass[] = [];
  if (greySplit && !boxUnits) {
    const greyNeutral = document.createElementNS(SVG_NS, "feImage");
    setAttrs(greyNeutral, { preserveAspectRatio: "none", result: "n" });
    filter.append(greyNeutral);

    const greyXParts: Partial<Record<LensPart, SVGFEImageElement>> = {};
    const greyYParts: Partial<Record<LensPart, SVGFEImageElement>> = {};
    const mergeX = document.createElementNS(SVG_NS, "feMerge");
    mergeX.setAttribute("result", "gx");
    const mergeY = document.createElementNS(SVG_NS, "feMerge");
    mergeY.setAttribute("result", "gy");

    const addNeutralNode = (merge: SVGElement) => {
      const node = document.createElementNS(SVG_NS, "feMergeNode");
      node.setAttribute("in", "n");
      merge.append(node);
    };
    addNeutralNode(mergeX);
    addNeutralNode(mergeY);

    for (const part of GREY_X_PARTS) {
      const image = document.createElementNS(SVG_NS, "feImage");
      const resId = `x_${part}`;
      setAttrs(image, { preserveAspectRatio: "none", result: resId });
      filter.append(image);
      greyXParts[part] = image;
      const node = document.createElementNS(SVG_NS, "feMergeNode");
      node.setAttribute("in", resId);
      mergeX.append(node);
    }
    for (const part of GREY_Y_PARTS) {
      const image = document.createElementNS(SVG_NS, "feImage");
      const resId = `y_${part}`;
      setAttrs(image, { preserveAspectRatio: "none", result: resId });
      filter.append(image);
      greyYParts[part] = image;
      const node = document.createElementNS(SVG_NS, "feMergeNode");
      node.setAttribute("in", resId);
      mergeY.append(node);
    }

    const mx = document.createElementNS(SVG_NS, "feColorMatrix");
    setAttrs(mx, {
      in: "gx",
      type: "matrix",
      values: "1 0 0 0 0  0 0 0 0 0.5  0 0 0 0 0.5  0 0 0 1 0",
      result: "mx",
    });
    const my = document.createElementNS(SVG_NS, "feColorMatrix");
    setAttrs(my, {
      in: "gy",
      type: "matrix",
      values: "0 0 0 0 0.5  0 1 0 0 0  0 0 0 0 0.5  0 0 0 1 0",
      result: "my",
    });
    filter.append(mergeX, mergeY, mx, my);

    if (dispersionMode === "single") {
      const dispX = document.createElementNS(SVG_NS, "feDisplacementMap");
      setAttrs(dispX, {
        in: "SourceGraphic",
        in2: "mx",
        scale: 0,
        xChannelSelector: "R",
        yChannelSelector: "G",
        result: "dx",
      });
      const dispY = document.createElementNS(SVG_NS, "feDisplacementMap");
      setAttrs(dispY, {
        in: "dx",
        in2: "my",
        scale: 0,
        xChannelSelector: "R",
        yChannelSelector: "G",
      });
      filter.append(dispX, dispY);
      displacements.push({ el: dispX, band: -1, axis: "xy" }, { el: dispY, band: -1, axis: "xy" });
    } else {
      // Display-P3-invariant 5-band chromatic dispersion (Rule W7): every band reuses the
      // pure-greyscale `mx`/`my` maps at its Cauchy-offset scale and blends smoothly via
      // normalized channel weights that sum to (1, 1, 1), keeping flat areas exact.
      let accumResult = "";
      for (let i = 0; i < SPECTRAL_BANDS.length; i++) {
        const band = SPECTRAL_BANDS[i];
        const dxId = `dx_${band.id}`;
        const dId = `d_${band.id}`;
        const colId = `c_${band.id}`;

        const dispX = document.createElementNS(SVG_NS, "feDisplacementMap");
        setAttrs(dispX, {
          in: "SourceGraphic",
          in2: "mx",
          scale: 0,
          xChannelSelector: "R",
          yChannelSelector: "G",
          result: dxId,
        });
        const dispY = document.createElementNS(SVG_NS, "feDisplacementMap");
        setAttrs(dispY, {
          in: dxId,
          in2: "my",
          scale: 0,
          xChannelSelector: "R",
          yChannelSelector: "G",
          result: dId,
        });
        const mat = document.createElementNS(SVG_NS, "feColorMatrix");
        setAttrs(mat, {
          in: dId,
          type: "matrix",
          values: `${band.r} 0 0 0 0  0 ${band.g} 0 0 0  0 0 ${band.b} 0 0  0 0 0 1 0`,
          result: colId,
        });
        filter.append(dispX, dispY, mat);
        displacements.push(
          { el: dispX, band: i, axis: "xy" },
          { el: dispY, band: i, axis: "xy" },
        );

        if (i === 0) {
          accumResult = colId;
        } else {
          const nextResult = `acc_${i}`;
          const comp = document.createElementNS(SVG_NS, "feComposite");
          setAttrs(comp, {
            in: accumResult,
            in2: colId,
            operator: "arithmetic",
            k1: 0,
            k2: 1,
            k3: 1,
            k4: 0,
            result: nextResult,
          });
          filter.append(comp);
          accumResult = nextResult;
        }
      }
      const alphaClamp = document.createElementNS(SVG_NS, "feColorMatrix");
      setAttrs(alphaClamp, {
        in: accumResult,
        type: "matrix",
        values: "1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 0 1",
      });
      filter.append(alphaClamp);
    }

    return {
      filter,
      parts: {},
      greyNeutral,
      greyXParts,
      greyYParts,
      displacements,
      dispersionMode,
      transparentSafe,
      darkInk,
      boxUnits,
      greySplit: true,
      box: { width: 0, height: 0 },
      version: FILTER_PIPELINE_VERSION,
    };
  }

  const displace = (input: string, band: number, result?: string) => {
    if (!boxUnits) {
      const disp = document.createElementNS(SVG_NS, "feDisplacementMap");
      setAttrs(disp, {
        in: input,
        in2: "map",
        scale: 0,
        xChannelSelector: "R",
        yChannelSelector: "G",
        ...(result ? { result } : {}),
      });
      filter.append(disp);
      displacements.push({ el: disp, band, axis: "xy" });
      return;
    }
    const across = document.createElementNS(SVG_NS, "feDisplacementMap");
    const acrossResult = `${result ?? "lens"}_x`;
    setAttrs(across, {
      in: input,
      in2: "map",
      scale: 0,
      xChannelSelector: "R",
      yChannelSelector: "B",
      result: acrossResult,
    });
    const down = document.createElementNS(SVG_NS, "feDisplacementMap");
    setAttrs(down, {
      in: acrossResult,
      in2: "map",
      scale: 0,
      xChannelSelector: "B",
      yChannelSelector: "G",
      ...(result ? { result } : {}),
    });
    filter.append(across, down);
    displacements.push({ el: across, band, axis: "x" }, { el: down, band, axis: "y" });
  };

  const parts = {} as Record<LensPart, SVGFEImageElement>;
  const merge = document.createElementNS(SVG_NS, "feMerge");
  merge.setAttribute("result", "map");
  for (const name of LENS_ORDER) {
    const image = document.createElementNS(SVG_NS, "feImage");
    setAttrs(image, { preserveAspectRatio: "none", result: name });
    filter.append(image);
    parts[name] = image;
    const node = document.createElementNS(SVG_NS, "feMergeNode");
    node.setAttribute("in", name);
    merge.append(node);
  }
  filter.append(merge);

  let aspectMatrix: SVGFEColorMatrixElement | undefined;
  const refs = (): FilterRefs => ({
    filter,
    parts,
    aspectMatrix,
    displacements,
    dispersionMode,
    transparentSafe,
    darkInk,
    boxUnits,
    greySplit: false,
    box: { width: 0, height: 0 },
    version: FILTER_PIPELINE_VERSION,
  });

  if (dispersionMode === "single") {
    displace("SourceGraphic", -1);
    return refs();
  }

  if (dispersionMode === "spectral2") {
    // Aspect-normalize the RG map once so each spectral band takes 1 `feDisplacementMap`
    // pass instead of 2 (2 CPU passes total on WebKit, obeying Rule W5). Grounding RGB
    // over white (dark foreground) or black (light foreground) and masking with the alpha union produces
    // full-chroma orange & electric-blue fringes in normal blend mode with zero clamping.
    aspectMatrix = document.createElementNS(SVG_NS, "feColorMatrix");
    setAttrs(aspectMatrix, {
      in: "map",
      type: "matrix",
      values: "1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 1 0",
      result: "map_aspect",
    });
    filter.append(aspectMatrix);

    for (let i = 0; i < SPECTRAL_BANDS_2.length; i++) {
      const band = SPECTRAL_BANDS_2[i];
      const disp = document.createElementNS(SVG_NS, "feDisplacementMap");
      setAttrs(disp, {
        in: "SourceGraphic",
        in2: "map_aspect",
        scale: 0,
        xChannelSelector: "R",
        yChannelSelector: "G",
        result: `d_${band.id}`,
      });
      filter.append(disp);
      displacements.push({ el: disp, band: i, axis: "min" });
    }

    const alphaUnion = document.createElementNS(SVG_NS, "feComposite");
    setAttrs(alphaUnion, {
      in: `d_${SPECTRAL_BANDS_2[0].id}`,
      in2: `d_${SPECTRAL_BANDS_2[1].id}`,
      operator: "over",
      result: "a_over",
    });
    filter.append(alphaUnion);

    const ground = document.createElementNS(SVG_NS, "feFlood");
    setAttrs(ground, {
      "flood-color": darkInk ? "#ffffff" : "#000000",
      "flood-opacity": 1,
      result: "gnd",
    });
    filter.append(ground);

    let accum = "";
    for (let i = 0; i < SPECTRAL_BANDS_2.length; i++) {
      const band = SPECTRAL_BANDS_2[i];
      const gId = `g_${band.id}`;
      const colId = `c_${band.id}`;
      const overGnd = document.createElementNS(SVG_NS, "feComposite");
      setAttrs(overGnd, {
        in: `d_${band.id}`,
        in2: "gnd",
        operator: "over",
        result: gId,
      });
      const mat = document.createElementNS(SVG_NS, "feColorMatrix");
      setAttrs(mat, {
        in: gId,
        type: "matrix",
        values: `${band.r} 0 0 0 0  0 ${band.g} 0 0 0  0 0 ${band.b} 0 0  0 0 0 1 0`,
        result: colId,
      });
      filter.append(overGnd, mat);
      if (i === 0) {
        accum = colId;
      } else {
        const comp = document.createElementNS(SVG_NS, "feComposite");
        setAttrs(comp, {
          in: accum,
          in2: colId,
          operator: "arithmetic",
          k1: 0,
          k2: 1,
          k3: 1,
          k4: 0,
          result: "rgb_sum",
        });
        filter.append(comp);
        accum = "rgb_sum";
      }
    }

    const rgbFull = document.createElementNS(SVG_NS, "feColorMatrix");
    setAttrs(rgbFull, {
      in: accum,
      type: "matrix",
      values: "1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 0 1",
      result: "rgb_full",
    });
    const masked = document.createElementNS(SVG_NS, "feComposite");
    setAttrs(masked, {
      in: "rgb_full",
      in2: "a_over",
      operator: "in",
    });
    filter.append(rgbFull, masked);
    return refs();
  }

  let accumResult = "";
  let alphaAccumResult = "";
  const useWhiteGround = transparentSafe && darkInk;
  if (useWhiteGround) {
    const whiteGnd = document.createElementNS(SVG_NS, "feFlood");
    setAttrs(whiteGnd, { "flood-color": "#ffffff", "flood-opacity": 1, result: "w_gnd" });
    filter.append(whiteGnd);
  }

  for (let i = 0; i < SPECTRAL_BANDS.length; i++) {
    const band = SPECTRAL_BANDS[i];
    const dispId = `d_${band.id}`;
    const colId = `c_${band.id}`;

    displace("SourceGraphic", i, dispId);

    let colorIn = dispId;
    if (useWhiteGround) {
      const gId = `g_${band.id}`;
      const overW = document.createElementNS(SVG_NS, "feComposite");
      setAttrs(overW, { in: dispId, in2: "w_gnd", operator: "over", result: gId });
      filter.append(overW);
      colorIn = gId;
    }

    const mat = document.createElementNS(SVG_NS, "feColorMatrix");
    setAttrs(mat, {
      in: colorIn,
      type: "matrix",
      values: `${band.r} 0 0 0 0  0 ${band.g} 0 0 0  0 0 ${band.b} 0 0  0 0 0 1 0`,
      result: colId,
    });
    filter.append(mat);

    if (i === 0) {
      accumResult = colId;
    } else {
      const nextResult = `acc_${i}`;
      const comp = document.createElementNS(SVG_NS, "feComposite");
      setAttrs(comp, {
        in: accumResult,
        in2: colId,
        operator: "arithmetic",
        k1: 0,
        k2: 1,
        k3: 1,
        k4: 0,
        result: nextResult,
      });
      filter.append(comp);
      accumResult = nextResult;
    }

    if (useWhiteGround) {
      if (i === 0) {
        alphaAccumResult = dispId;
      } else {
        const nextAlpha = `a_over_${i}`;
        const aOver = document.createElementNS(SVG_NS, "feComposite");
        setAttrs(aOver, {
          in: alphaAccumResult,
          in2: dispId,
          operator: "over",
          result: nextAlpha,
        });
        filter.append(aOver);
        alphaAccumResult = nextAlpha;
      }
    } else if (transparentSafe) {
      const alpId = `a_${band.id}`;
      const aW = contentSpectralBandAlpha(band);
      const aMat = document.createElementNS(SVG_NS, "feColorMatrix");
      setAttrs(aMat, {
        in: dispId,
        type: "matrix",
        values: `0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 ${aW} 0`,
        result: alpId,
      });
      filter.append(aMat);

      if (i === 0) {
        alphaAccumResult = alpId;
      } else {
        const nextAlpha = `a_acc_${i}`;
        const aComp = document.createElementNS(SVG_NS, "feComposite");
        setAttrs(aComp, {
          in: alphaAccumResult,
          in2: alpId,
          operator: "arithmetic",
          k1: 0,
          k2: 1,
          k3: 1,
          k4: 0,
          result: nextAlpha,
        });
        filter.append(aComp);
        alphaAccumResult = nextAlpha;
      }
    }
  }

  if (useWhiteGround) {
    const rgbFull = document.createElementNS(SVG_NS, "feColorMatrix");
    setAttrs(rgbFull, {
      in: accumResult,
      type: "matrix",
      values: "1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 0 1",
      result: "rgb_full",
    });
    const masked = document.createElementNS(SVG_NS, "feComposite");
    setAttrs(masked, {
      in: "rgb_full",
      in2: alphaAccumResult,
      operator: "in",
    });
    filter.append(rgbFull, masked);
  } else if (!transparentSafe) {
    const alphaClamp = document.createElementNS(SVG_NS, "feColorMatrix");
    setAttrs(alphaClamp, {
      in: accumResult,
      type: "matrix",
      values: "1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 0 1",
    });
    filter.append(alphaClamp);
  } else {
    const blk = document.createElementNS(SVG_NS, "feFlood");
    setAttrs(blk, { "flood-color": "#000000", "flood-opacity": 1, result: "blk_pad" });
    filter.append(blk);

    const rgbOpaque = document.createElementNS(SVG_NS, "feComposite");
    setAttrs(rgbOpaque, {
      in: accumResult,
      in2: "blk_pad",
      operator: "arithmetic",
      k1: 0,
      k2: 1,
      k3: 1,
      k4: 0,
      result: "rgb_opaque",
    });
    filter.append(rgbOpaque);

    const invAlpha = document.createElementNS(SVG_NS, "feColorMatrix");
    setAttrs(invAlpha, {
      in: alphaAccumResult,
      type: "matrix",
      values: "0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -1 1",
      result: "inv_alpha",
    });
    filter.append(invAlpha);

    const finalComp = document.createElementNS(SVG_NS, "feComposite");
    setAttrs(finalComp, {
      in: "rgb_opaque",
      in2: "inv_alpha",
      operator: "arithmetic",
      k1: 0,
      k2: 1,
      k3: -1,
      k4: 0,
    });
    filter.append(finalComp);
  }

  return refs();
}

function watchMedia(query: string, setMatches: (matches: boolean) => void): () => void {
  const mq = window.matchMedia(query);
  const update = () => setMatches(mq.matches);
  update();
  mq.addEventListener("change", update);
  return () => mq.removeEventListener("change", update);
}

/** What `createGlassController` takes, and what `update()` changes. */
export interface GlassControllerOptions extends LiquidGlassOptions {
  readonly config: ResolvedGlassConfig;
  /** The `<svg class="lgw-svg-host">` that holds this glass's filter: the stage's, or the control's own. */
  readonly svgHost: GlassNodeSource<SVGSVGElement>;
}

/** Fixed for a controller's whole life. */
export interface GlassControllerHooks extends GlassControllerScheduling {
  /** Stable seed for the filter id (React passes `useId()`). Default: a per-page counter. */
  readonly idBase?: string;
  /** Called after every bake with that bake's diagnostics (what `useLiquidGlass` returns as `diag`). */
  readonly onDiagnostics?: (diag: LiquidGlassDiagnostics) => void;
}

export interface LiquidGlassController
  extends GlassController<GlassControllerOptions, LiquidGlassDiagnostics | null> {
  /** Rescales the refraction live for press feedback, with no bake (`useLiquidGlass().setLiveScale`). */
  readonly setLiveScale: (multiplier: number) => void;
}

const MIRROR_INACTIVE: BackdropMirrorState = { active: false, needsSvgFilter: false };
let nextControllerSeq = 1;

/**
 * Bakes the lighting, tint and refraction filters for Tier 1 and Tier 2. Does nothing on Tier 0.
 * The body of `useLiquidGlass`, framework-free: the hook's state, memos and effects keep their
 * order and their dependency lists (see `runtime.ts`), so the bake runs exactly when it did.
 */
export function createGlassController(
  target: GlassNodeSource<HTMLElement>,
  svgHost: GlassNodeSource<SVGSVGElement>,
  config: ResolvedGlassConfig,
  options?: LiquidGlassOptions & GlassControllerHooks,
): LiquidGlassController {
  const { idBase = `c${nextControllerSeq++}`, onDiagnostics, requestFlush, ...initial } = options ?? {};
  let input: GlassControllerOptions = { ...initial, config, svgHost };
  let destroyed = false;
  let flushing = false;
  let pending = false;
  let microtaskQueued = false;

  // What the hook kept in useState. Setters bail out on Object.is, as React's do, and each commit
  // reads one snapshot of them, as a render does.
  let reducedMotionState = false;
  let moreContrastState = false;
  let sizeState: { width: number; height: number; radius: number } = {
    width: 0,
    height: 0,
    radius: 999,
  };
  let dprState = 1;
  let diag: LiquidGlassDiagnostics | null = null;
  let mirrorRaw: BackdropMirrorState = MIRROR_INACTIVE;

  const filterRef: { current: FilterRefs | null } = { current: null };
  const contentVerRef = { current: 0 };
  const dMaxRef = { current: 0 };
  const liveParamsRef = { current: { activeStrength: 1, activeDispersion: 0 } };
  let mirror: BackdropMirrorController | null = null;

  const filterIdMemo = memoSlot<string>();
  const mirrorOpticsMemo = memoSlot<BackdropMirrorOptics>();
  const tintColorMemo = memoSlot<RgbColor>();
  const highlightColorMemo = memoSlot<Srgba>();
  const shadeColorMemo = memoSlot<Srgba>();
  const reducedMotionEffect = effectSlot();
  const moreContrastEffect = effectSlot();
  const measureEffect = effectSlot();
  const mirrorMountEffect = effectSlot();
  const mirrorUpdateEffect = effectSlot();
  const bakeEffect = effectSlot();
  const disableEffect = effectSlot();
  const unmountEffect = effectSlot();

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
  const setReducedMotion = (next: boolean) => {
    if (Object.is(reducedMotionState, next)) return;
    reducedMotionState = next;
    invalidate();
  };
  const setMoreContrast = (next: boolean) => {
    if (Object.is(moreContrastState, next)) return;
    moreContrastState = next;
    invalidate();
  };
  const setSize = (next: (prev: typeof sizeState) => typeof sizeState) => {
    const value = next(sizeState);
    if (Object.is(sizeState, value)) return;
    sizeState = value;
    invalidate();
  };
  const setDpr = (next: number) => {
    if (Object.is(dprState, next)) return;
    dprState = next;
    invalidate();
  };
  const setDiag = (next: LiquidGlassDiagnostics) => {
    diag = next;
    onDiagnostics?.(next);
  };
  const onMirrorState = (next: BackdropMirrorState) => {
    const changed = next.active !== mirrorRaw.active || next.needsSvgFilter !== mirrorRaw.needsSvgFilter;
    mirrorRaw = next;
    if (changed) invalidate();
  };

  const applyFilterScale = (s: number, dispersion: number) => {
    const f = filterRef.current;
    if (!f) return;
    const delta = spectralDelta(dispersion);
    const bands = f.dispersionMode === "spectral2" ? SPECTRAL_BANDS_2 : SPECTRAL_BANDS;
    const fmt = (n: number) => String(Math.round(n * 1000) / 1000);
    for (const pass of f.displacements) {
      const factor = pass.band < 0 ? 1 : 1 + bands[pass.band].offset * delta;
      const scale = boxDisplacementScale(s * factor, pass.axis, f.box.width, f.box.height);
      pass.el.setAttribute(
        "scale",
        pass.axis === "xy" ? fmt(s * factor) : String(Math.round(scale * 1e6) / 1e6),
      );
    }
  };

  const setLiveScale = (multiplier: number) => {
    const clamped = Math.max(0, Math.min(GLASS_PHYSICS.pressOpticalGain, multiplier));
    const { activeStrength: str, activeDispersion: disp } = liveParamsRef.current;
    applyFilterScale(2 * dMaxRef.current * Math.max(0, str) * clamped, disp);
  };

  function commit() {
    const reducedMotion = reducedMotionState;
    const moreContrast = moreContrastState;
    const size = sizeState;
    const dpr = dprState;
    const options = input;
    const config = options.config;
    const role = options.role ?? "surface";
    const scaleMultiplier = options.scaleMultiplier ?? 1;
    const contentPath = options.contentPath ?? false;
    const contentInk = options.contentInk ?? "light";
    const mirrorBackdrop = options.mirrorBackdrop ?? (!contentPath && role === "surface");
    const frostOnly = options.frostOnly ?? false;
    const blurOverride = options.blurOverride;
    const tintAlphaOverride = options.tintAlphaOverride;
    const enabled = options.enabled ?? true;
    const svgHostSource = options.svgHost;

    const filterId = memo(filterIdMemo, [idBase, role], () =>
      `lgw-${role}-${idBase.replace(/[^a-zA-Z0-9_-]/g, "")}`,
    );

    const activeBezel = role === "loupe" ? config.loupeBezel : config.bezel;
    const activeThickness = role === "loupe" ? config.loupeThickness : config.thickness;
    const rawStrength = role === "loupe" ? config.loupeStrength : config.strength;
    const activeStrength = moreContrast
      ? 0
      : reducedMotion
        ? rawStrength * REDUCED_MOTION_STRENGTH
        : rawStrength;
    const activeDispersion = moreContrast
      ? 0
      : role === "loupe"
        ? config.loupeDispersion
        : config.dispersion;
    const activeBlur = blurOverride ?? config.blur;
    const activeTintAlpha = tintAlphaOverride ?? config.tintAlpha;
    const effSaturate = role === "loupe" ? LOUPE_SATURATE : config.saturate;
    const effBrightness = role === "loupe" ? LOUPE_BRIGHTNESS : config.brightness;
    const effContrast = role === "loupe" ? 1.0 : config.contrast;

    const mirrorOptics = memo<BackdropMirrorOptics>(
      mirrorOpticsMemo,
      [
        size.radius,
        size.width,
        size.height,
        activeBezel,
        activeThickness,
        config.ior,
        config.profile,
        config.minJacobian,
        activeStrength,
        scaleMultiplier,
        activeDispersion,
        activeBlur,
        effSaturate,
        effBrightness,
        effContrast,
      ],
      () => ({
        radius: Math.min(size.radius, size.width / 2 || 999, size.height / 2 || 999),
        bezel: activeBezel,
        thickness: activeThickness,
        ior: config.ior,
        profile: config.profile,
        minJacobian: config.minJacobian,
        strength: activeStrength * scaleMultiplier,
        dispersion: activeDispersion,
        blur: activeBlur,
        saturate: effSaturate,
        brightness: effBrightness,
        contrast: effContrast,
      }),
    );

    const forceTier2 = config.engine === "svg-content" || config.engine === "gpu-scene";

    // Safari, every iOS browser, Firefox — and Chromium/Electron when explicitly opting into
    // `engine="gpu-scene"` / `"svg-content"` — bend the scene/backdrop behind glass via GPU WebGL2.
    const mirrorEligible = enabled && !frostOnly && mirrorBackdrop && activeStrength > 0;
    const mirrorState = mirrorEligible ? mirrorRaw : MIRROR_INACTIVE;
    const mirrorNeedsSvg = mirrorState.active && mirrorState.needsSvgFilter;

    const edgeAlpha =
      role === "loupe" && config.edgeRingAlpha > 0.005
        ? Math.min(LOUPE_RING_MAX, config.edgeRingAlpha + LOUPE_RING_BUMP)
        : config.edgeRingAlpha;
    const borderWidth = edgeAlpha > 0.005 ? 1 : 0;
    const { r: tintR, g: tintG, b: tintB } = config.tintColor;
    const tintColor = memo<RgbColor>(tintColorMemo, [tintR, tintG, tintB], () => ({
      r: tintR,
      g: tintG,
      b: tintB,
    }));
    const { r: hiR, g: hiG, b: hiB, a: hiA } = config.highlightColor;
    const highlightColor = memo<Srgba>(highlightColorMemo, [hiR, hiG, hiB, hiA], () => ({
      r: hiR,
      g: hiG,
      b: hiB,
      a: hiA,
    }));
    const { r: shR, g: shG, b: shB, a: shA } = config.shadeColor;
    const shadeColor = memo<Srgba>(shadeColorMemo, [shR, shG, shB, shA], () => ({
      r: shR,
      g: shG,
      b: shB,
      a: shA,
    }));

    commitEffects([
      [
        reducedMotionEffect,
        ["(prefers-reduced-motion: reduce)"],
        () => watchMedia("(prefers-reduced-motion: reduce)", setReducedMotion),
      ],
      [
        moreContrastEffect,
        ["(prefers-contrast: more)"],
        () => watchMedia("(prefers-contrast: more)", setMoreContrast),
      ],
      [
        measureEffect,
        [target, enabled],
        () => {
          const el = readNode(target);
          if (!el || !enabled) return;

          const measure = () => {
            const cs = getComputedStyle(el);
            const firstR = cs.borderTopLeftRadius.trim().split(/\s+/)[0] ?? "0";
            const parsedR = Number.parseFloat(firstR);
            const width = el.offsetWidth;
            const height = el.offsetHeight;
            const radius = Number.isFinite(parsedR)
              ? firstR.endsWith("%")
                ? (parsedR / 100) * width
                : parsedR
              : 0;
            setSize((prev) =>
              Math.abs(prev.width - width) < 0.25 &&
              Math.abs(prev.height - height) < 0.25 &&
              Math.abs(prev.radius - radius) < 0.25
                ? prev
                : { width, height, radius },
            );
            setDpr(window.devicePixelRatio || 1);
          };

          const ro = new ResizeObserver(measure);
          ro.observe(el, { box: "border-box" });

          const readRadiusAttrKey = () =>
            `${el.style.borderRadius}|${el.style.borderTopLeftRadius}|${el.style.getPropertyValue("border-start-start-radius")}|${el.className}`;
          let lastRadiusAttrKey = readRadiusAttrKey();
          const mo =
            typeof MutationObserver !== "undefined"
              ? new MutationObserver(() => {
                  const nextKey = readRadiusAttrKey();
                  if (nextKey !== lastRadiusAttrKey) {
                    lastRadiusAttrKey = nextKey;
                    measure();
                  }
                })
              : null;
          mo?.observe(el, { attributes: true, attributeFilter: ["style", "class"] });

          measure();

          window.addEventListener("resize", measure);
          return () => {
            ro.disconnect();
            mo?.disconnect();
            window.removeEventListener("resize", measure);
          };
        },
      ],
      [
        mirrorMountEffect,
        [],
        () => {
          const created = createBackdropMirrorController(
            target,
            { eligible: mirrorEligible, optics: mirrorOptics, allowOnChromium: forceTier2 },
            { onState: onMirrorState },
          );
          mirror = created;
          return () => {
            created.destroy();
            mirror = null;
          };
        },
      ],
      [
        mirrorUpdateEffect,
        null,
        () => {
          mirror?.update({ eligible: mirrorEligible, optics: mirrorOptics, allowOnChromium: forceTier2 });
        },
      ],
      [
        bakeEffect,
        [
          target,
          svgHostSource,
          filterId,
          enabled,
          contentPath,
          contentInk,
          forceTier2,
          mirrorState.active,
          mirrorNeedsSvg,
          frostOnly,
          size,
          dpr,
          role,
          scaleMultiplier,
          borderWidth,
          edgeAlpha,
          activeBezel,
          activeThickness,
          activeStrength,
          activeDispersion,
          activeBlur,
          activeTintAlpha,
          effSaturate,
          effBrightness,
          effContrast,
          reducedMotion,
          applyFilterScale,
          config.ior,
          config.profile,
          config.minJacobian,
          config.pressCompression,
          config.lightAngleDeg,
          config.lightLift,
          config.lightExponent,
          config.backBounce,
          highlightColor,
          shadeColor,
          config.rimAlphaMin,
          tintColor,
          config.saturate,
          config.brightness,
          config.contrast,
          config.edgeRingLight,
          config.shadowAlpha,
        ],
        () => {
          // Bake only when geometry or config changes, never during gestures
          const el = readNode(target);
          const host = readNode(svgHostSource);
          if (!el || !enabled || size.width <= 0 || size.height <= 0) return;

          liveParamsRef.current = { activeStrength, activeDispersion };
          const t0 = performance.now();
          const isChromium = detectChromiumSvgBackdrop();
          // Always carry real alpha in mask images (never `mask-mode: luminance`, Rule W1).
          const asAlpha = true;
          const boxUnits = !isChromium && boundingBoxFilterUnits(navigator.userAgent);
          // Off Chromium, bake direct Retina RGBA PNG masks so WebKit/Gecko never downscale
          // an inline SVG <mask> to coarse 1x pixels (Rule W12).
          const directAlphaBox = !isChromium ? { width: size.width, height: size.height } : undefined;

          const outerRadius = Math.min(size.radius, size.width / 2, size.height / 2);
          if (outerRadius < 2) return;
          const innerRadius = Math.max(2, outerRadius - borderWidth);

          const blueFactor = activeDispersion > 0.01 ? maxSpectralFactor(activeDispersion) : 1;
          const worstMultiplier =
            Math.max(1, activeStrength) *
            (config.pressCompression && !reducedMotion ? GLASS_PHYSICS.pressOpticalGain : 1) *
            blueFactor;

          const optics: GlassOptics = {
            bezel: Math.min(activeBezel, outerRadius),
            thickness: activeThickness,
            ior: config.ior,
            profile: config.profile,
            minJacobian: config.minJacobian,
            maxMultiplier: worstMultiplier,
          };

          const lightSpec: DualLightingSpec = {
            angleDeg: config.lightAngleDeg,
            lift: config.lightLift,
            exponent: config.lightExponent,
            backBounce: config.backBounce,
            highlight: highlightColor,
            shade: shadeColor,
          };
          const isOpaqueSheet = activeTintAlpha > 0.5;
          const lightRadius = isOpaqueSheet ? innerRadius : outerRadius;
          const lightOverlayInset = isOpaqueSheet ? borderWidth : 0;

          const telemetry = getGlassTelemetry();
          const sScale = sheetScale(dpr);
          const directKey = directAlphaBoxKey(directAlphaBox);
          const oKey = opticsKeyPart(optics);

          const lightCacheKey = `${lightRadius.toFixed(2)}|${lightOverlayInset}|${oKey}|${lightSpec.angleDeg.toFixed(2)}|${lightSpec.lift.toFixed(3)}|${lightSpec.exponent.toFixed(3)}|${lightSpec.backBounce.toFixed(3)}|${lightSpec.highlight.r},${lightSpec.highlight.g},${lightSpec.highlight.b},${lightSpec.highlight.a.toFixed(4)}|${lightSpec.shade.r},${lightSpec.shade.g},${lightSpec.shade.b},${lightSpec.shade.a.toFixed(4)}|${sScale.toFixed(3)}|${directKey}`;
          let bakedLight = lightOverlayCache.get(lightCacheKey);
          if (bakedLight) {
            telemetry.tick(GLASS_TELEMETRY_COUNTER.tier1CacheHit);
          } else {
            telemetry.tick(GLASS_TELEMETRY_COUNTER.tier1CacheMiss);
            const fresh = bakeLightOverlay(
              lightRadius,
              lightOverlayInset,
              optics,
              lightSpec,
              sScale,
              asAlpha,
              encodeTile,
              directAlphaBox,
            );
            if (fresh) {
              bakedLight = fresh;
              lightOverlayCache.set(lightCacheKey, fresh);
            }
          }
          if (bakedLight) {
            el.style.setProperty("--lgw-light-mask", `url("${bakedLight.mask}")`);
            el.style.setProperty("--lgw-light-color", `url("${bakedLight.color}")`);
            el.style.setProperty("--lgw-light-inset", `${borderWidth}px`);
            el.setAttribute("data-lgw-lit", "");
          }

          const bodyCacheKey = `${innerRadius.toFixed(2)}|${borderWidth}|${oKey}|${activeTintAlpha.toFixed(4)}|${config.rimAlphaMin.toFixed(4)}|${sScale.toFixed(3)}|${directKey}`;
          let bakedBody = bodyOverlayCache.get(bodyCacheKey);
          if (bakedBody !== undefined) {
            telemetry.tick(GLASS_TELEMETRY_COUNTER.tier1CacheHit);
          } else {
            telemetry.tick(GLASS_TELEMETRY_COUNTER.tier1CacheMiss);
            const fresh = bakeBodyOverlay(
              innerRadius,
              borderWidth,
              optics,
              activeTintAlpha,
              config.rimAlphaMin,
              sScale,
              asAlpha,
              encodeTile,
              directAlphaBox,
            );
            if (fresh) {
              bakedBody = fresh;
              bodyOverlayCache.set(bodyCacheKey, fresh);
            }
          }
          if (bakedBody) {
            el.style.setProperty("--lgw-body-mask", `url("${bakedBody}")`);
            el.style.setProperty(
              "--lgw-body-color",
              `rgb(${tintColor.r} ${tintColor.g} ${tintColor.b})`,
            );
            el.style.setProperty("--lgw-body-inset", `${borderWidth}px`);
          }

          // Tier 1 (Chromium backdrop): pure-grey X/Y maps (Display-P3 invariant, Rule W7),
          // with 5-band spectral dispersion when `activeDispersion > 0.01` (e.g. lifted loupes).
          // Tier 2 Gecko: 5 spectral bands on content/SVG-fallback.
          // Tier 2 WebKit (`boxUnits`): strictly <= 2 CPU `feDisplacementMap` passes (Rule W5).
          // Small lifted loupes normalize aspect ratio via one `feColorMatrix` to run 2-band
          // Warm/Cool dispersion (`spectral2`, 2 passes total); full-size fallback mirrors stay
          // at 1 tap (2 axis passes), while primary backdrop refraction runs on GPU WebGL2.
          const useBackdropUrl = !frostOnly && !contentPath && isChromium && !forceTier2;
          const useContentFilter = !frostOnly && (contentPath || mirrorNeedsSvg);
          const darkInk = contentPath && contentInk === "dark";
          const dispersionMode: DispersionMode =
            !boxUnits && (useBackdropUrl || useContentFilter) && activeDispersion > 0.01
              ? "spectral5"
              : boxUnits && contentPath && role === "loupe" && activeDispersion > 0.01
                ? "spectral2"
                : "single";
          const greySplit = useBackdropUrl && !boxUnits;
          const buildSvgLens = (useBackdropUrl || useContentFilter) && !!host;

          let dMax = 0;
          let rawMinJacobian = 1;
          let clampedMinJacobian = 1;
          let folded = false;
          let activeFilterId = filterId;

          if (buildSvgLens && host) {
            if (useContentFilter) {
              contentVerRef.current += 1;
              activeFilterId = `${filterId}-c${contentVerRef.current}`;
            }

            if (
              !filterRef.current ||
              filterRef.current.dispersionMode !== dispersionMode ||
              filterRef.current.transparentSafe !== useContentFilter ||
              filterRef.current.darkInk !== darkInk ||
              filterRef.current.boxUnits !== boxUnits ||
              filterRef.current.greySplit !== greySplit ||
              filterRef.current.version !== FILTER_PIPELINE_VERSION
            ) {
              filterRef.current?.filter.remove();
              const built = buildFilterNode(
                activeFilterId,
                dispersionMode,
                useContentFilter,
                boxUnits,
                greySplit,
                darkInk,
              );
              host.append(built.filter);
              filterRef.current = built;
            } else {
              if (filterRef.current.filter.parentNode !== host) {
                host.append(filterRef.current.filter);
              }
              if (useContentFilter) {
                filterRef.current.filter.setAttribute("id", activeFilterId);
              }
            }

            const f = filterRef.current;
            const layout = lensLayout(size.width, size.height, outerRadius, optics.bezel);
            // Bounding-box units are fractions of the *filtered* element: the content path filters
            // a clip inset inside the glass's 1px border, the mirror a canvas the glass's full size (Rule W11).
            const inset = contentPath ? borderWidth : 0;
            f.box = { width: Math.max(1, size.width - 2 * inset), height: Math.max(1, size.height - 2 * inset) };
            const box = f.boxUnits ? f.box : undefined;
            placeRect(f.filter, layout.region, box);
            if (f.aspectMatrix) {
              f.aspectMatrix.setAttribute("values", boxAspectMapMatrix(f.box.width, f.box.height));
            }

            if (f.greySplit && f.greyNeutral && f.greyXParts && f.greyYParts) {
              const effStr = Math.max(0, activeStrength) * scaleMultiplier;
              const tScale = tileScale(dpr);
              const gKey = `${outerRadius.toFixed(2)}|${oKey}|${tScale.toFixed(3)}|${effStr.toFixed(4)}`;
              let cached = greyTilesCache.get(gKey);
              if (cached) {
                telemetry.tick(GLASS_TELEMETRY_COUNTER.tier1CacheHit);
              } else {
                telemetry.tick(GLASS_TELEMETRY_COUNTER.tier1CacheMiss);
                const res = buildGreyDisplacementTiles(outerRadius, optics, tScale, effStr);
                const neutralUrl = encodeTile(res.neutral);
                const xSources: Record<Exclude<LensPart, "neutral" | "top" | "bottom">, Tile> = {
                  ...res.xEdges,
                  ...res.xCorners,
                };
                const xUrls = {} as Record<Exclude<LensPart, "neutral" | "top" | "bottom">, string | null>;
                for (const part of GREY_X_PARTS) xUrls[part] = encodeTile(xSources[part]);
                const ySources: Record<Exclude<LensPart, "neutral" | "left" | "right">, Tile> = {
                  ...res.yEdges,
                  ...res.yCorners,
                };
                const yUrls = {} as Record<Exclude<LensPart, "neutral" | "left" | "right">, string | null>;
                for (const part of GREY_Y_PARTS) yUrls[part] = encodeTile(ySources[part]);
                const built: CachedGreyTiles = {
                  dMax: res.dMax,
                  rawMinJacobian: res.rawMinJacobian,
                  clampedMinJacobian: res.clampedMinJacobian,
                  folded: res.folded,
                  neutralUrl,
                  xUrls,
                  yUrls,
                };
                cached = built;
                if (neutralUrl) greyTilesCache.set(gKey, built);
              }

              dMax = cached.dMax;
              rawMinJacobian = cached.rawMinJacobian;
              clampedMinJacobian = cached.clampedMinJacobian;
              folded = cached.folded;

              if (cached.neutralUrl) f.greyNeutral.setAttribute("href", cached.neutralUrl);
              placeRect(f.greyNeutral, layout.neutral);

              for (const part of GREY_X_PARTS) {
                const elPart = f.greyXParts[part];
                if (!elPart) continue;
                const url = cached.xUrls[part];
                if (url) elPart.setAttribute("href", url);
                placeRect(elPart, lensPartRect(layout, part, false));
              }

              for (const part of GREY_Y_PARTS) {
                const elPart = f.greyYParts[part];
                if (!elPart) continue;
                const url = cached.yUrls[part];
                if (url) elPart.setAttribute("href", url);
                placeRect(elPart, lensPartRect(layout, part, false));
              }
            } else {
              const tScale = tileScale(dpr);
              const cKey = `${outerRadius.toFixed(2)}|${oKey}|${tScale.toFixed(3)}`;
              let cached = colorTilesCache.get(cKey);
              if (cached) {
                telemetry.tick(GLASS_TELEMETRY_COUNTER.tier1CacheHit);
              } else {
                telemetry.tick(GLASS_TELEMETRY_COUNTER.tier1CacheMiss);
                const res = buildDisplacementTiles(outerRadius, optics, tScale);
                const sources: Record<LensPart, Tile> = {
                  neutral: res.neutral,
                  ...res.edges,
                  ...res.corners,
                };
                const urls = {} as Record<LensPart, string | null>;
                for (const part of LENS_ORDER) urls[part] = encodeTile(sources[part]);
                const built: CachedColorTiles = {
                  dMax: res.dMax,
                  rawMinJacobian: res.rawMinJacobian,
                  clampedMinJacobian: res.clampedMinJacobian,
                  folded: res.folded,
                  urls,
                };
                cached = built;
                if (urls.neutral) colorTilesCache.set(cKey, built);
              }

              dMax = cached.dMax;
              rawMinJacobian = cached.rawMinJacobian;
              clampedMinJacobian = cached.clampedMinJacobian;
              folded = cached.folded;

              for (const part of LENS_ORDER) {
                const elPart = f.parts[part];
                if (!elPart) continue;
                const url = cached.urls[part];
                if (url) elPart.setAttribute("href", url);
                placeRect(elPart, lensPartRect(layout, part, f.boxUnits), box);
              }
            }

            dMaxRef.current = dMax;
            // Scale is set once per bake, not per frame
            applyFilterScale(2 * dMax * Math.max(0, activeStrength) * scaleMultiplier, activeDispersion);

            el.style.setProperty("--lgw-lens-url", `url(#${activeFilterId})`);
            if (useContentFilter && contentPath) {
              el.style.setProperty("--lgw-content-filter", `url(#${activeFilterId})`);
            } else {
              el.style.removeProperty("--lgw-content-filter");
            }
            el.setAttribute("data-lgw-lens", "");
          } else {
            el.style.removeProperty("--lgw-content-filter");
            el.style.removeProperty("--lgw-lens-url");
            el.removeAttribute("data-lgw-lens");
          }

          const bfParts = [
            activeBlur > 0.05 ? `blur(${activeBlur.toFixed(2)}px)` : "",
            useBackdropUrl ? `url(#${activeFilterId})` : "",
            Math.abs(effSaturate - 1) > 0.005 ? `saturate(${effSaturate.toFixed(2)})` : "",
            Math.abs(effBrightness - 1) > 0.005 ? `brightness(${effBrightness.toFixed(2)})` : "",
            Math.abs(effContrast - 1) > 0.005 ? `contrast(${effContrast.toFixed(2)})` : "",
          ].filter(Boolean);
          el.style.setProperty("--lgw-backdrop", bfParts.join(" "));
          if (mirrorNeedsSvg && buildSvgLens) {
            el.style.setProperty("--lgw-mirror-filter", [`url(#${activeFilterId})`, ...bfParts].join(" "));
          } else {
            el.style.removeProperty("--lgw-mirror-filter");
          }

          const ringRgb = config.edgeRingLight ? "255 255 255" : "15 18 26";
          el.style.setProperty("--lgw-border-width", `${borderWidth}px`);
          el.style.setProperty("--lgw-edge-color", `rgb(${ringRgb} / ${edgeAlpha.toFixed(2)})`);
          el.style.setProperty(
            "--lgw-shadow",
            `0 1px 3px rgb(15 20 32 / ${(config.shadowAlpha * 0.55).toFixed(3)}), 0 8px 22px -6px rgb(15 20 32 / ${config.shadowAlpha.toFixed(3)})`,
          );

          const bakeMs = performance.now() - t0;
          telemetry.tick(GLASS_TELEMETRY_COUNTER.tier1Bake, bakeMs);
          const baseDiagScale = 2 * dMax * Math.max(0, activeStrength) * scaleMultiplier;
          const delta = spectralDelta(activeDispersion);
          const totalBandSpan =
            SPECTRAL_BANDS[SPECTRAL_BANDS.length - 1].offset - SPECTRAL_BANDS[0].offset;
          const spectralSpreadPx = dMax * Math.max(0, activeStrength) * totalBandSpan * delta;

          setDiag({
            engine:
              useContentFilter || mirrorState.active
                ? "svg-content"
                : useBackdropUrl
                  ? "svg-backdrop"
                  : "frost",
            dpr,
            width: Math.round(size.width),
            height: Math.round(size.height),
            radius: Math.round(outerRadius * 10) / 10,
            bezel: Math.round(optics.bezel * 10) / 10,
            dMax,
            rawMinJacobian,
            clampedMinJacobian,
            foldClamped: folded,
            scale: baseDiagScale,
            spectralSpreadPx,
            bakeMs,
          });
        },
      ],
      [
        disableEffect,
        [enabled],
        () => {
          if (!enabled && filterRef.current) {
            filterRef.current.filter.remove();
            filterRef.current = null;
          }
        },
      ],
      [
        unmountEffect,
        [],
        () => {
          return () => {
            filterRef.current?.filter.remove();
            filterRef.current = null;
          };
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
      commit();
    } finally {
      flushing = false;
    }
  }

  const controller: LiquidGlassController = {
    get el() {
      return readNode(target);
    },
    update(next) {
      if (destroyed) return;
      const merged = { ...input, ...next };
      input = { ...merged, config: merged.config ?? input.config };
      flush();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      teardownEffects([
        reducedMotionEffect,
        moreContrastEffect,
        measureEffect,
        mirrorMountEffect,
        mirrorUpdateEffect,
        bakeEffect,
        disableEffect,
        unmountEffect,
      ]);
    },
    getDiagnostics() {
      return diag;
    },
    setLiveScale,
  };
  flush();
  return controller;
}
