// Shared helpers for `./elements` (L3 Web Components).
// Zero DOM globals read at import time (R1: SSR-safe in bare Node).

import type { ContainerController, ContainerSnapshot } from "../controllers/containerController.ts";
import type { StageController, StageSnapshot } from "../controllers/stageController.ts";
import type { GlassMotionConfig } from "../core/motion.ts";
import type {
  GlassEnginePreference,
  GlassMaterialProps,
  GlassOpticsOverride,
  GlassVariant,
} from "../core/presets.ts";
import type { GlassShapeProfile } from "../core/optics.ts";

export const SVG_NS = "http://www.w3.org/2000/svg";

export const STAGE_HOST_SYMBOL = Symbol.for("liquid-glass-web.elements.stageHost");
export const CONTAINER_HOST_SYMBOL = Symbol.for("liquid-glass-web.elements.containerHost");
export const CHROME_HOST_SYMBOL = Symbol.for("liquid-glass-web.elements.chromeHost");
export const ANCESTOR_BINDER_SYMBOL = Symbol.for("liquid-glass-web.elements.ancestorBinder");

export interface StageHostBinding {
  getController(): StageController | null;
  getSnapshot(): StageSnapshot | null;
  subscribe(listener: () => void): () => void;
}

export interface ContainerHostBinding {
  getController(): ContainerController | null;
  getSnapshot(): ContainerSnapshot | null;
  subscribe(listener: () => void): () => void;
}

export interface AncestorBinder {
  onAncestorReady(): void;
  forceTeardownIfDisconnected(): void;
}

export type StageHostElement = HTMLElement & {
  [STAGE_HOST_SYMBOL]: StageHostBinding;
};

export type ContainerHostElement = HTMLElement & {
  [CONTAINER_HOST_SYMBOL]: ContainerHostBinding;
};

export type AncestorBinderElement = HTMLElement & {
  [ANCESTOR_BINDER_SYMBOL]?: AncestorBinder;
};

let seq = 1;

export function nextElementId(prefix: "lgwc" | "lgws" | "lgwel"): string {
  return `${prefix}${seq++}`;
}

export function joinClasses(base: string, extra: string | null | undefined): string {
  const trimmed = extra?.trim();
  return trimmed ? `${base} ${trimmed}` : base;
}

export function parseOptionalBooleanAttr(raw: string | null): boolean | undefined {
  if (raw === null) return undefined;
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === "false") return false;
  return true;
}

export function parseNumberAttr(raw: string | null): number | undefined {
  if (raw === null || raw.trim() === "") return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

export function parseRadiusAttr(raw: string | null): number | string | undefined {
  if (raw === null) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(trimmed)) {
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : undefined;
  }
  return trimmed;
}

export function parseVariantAttr(raw: string | null): GlassVariant | undefined {
  return raw === "regular" || raw === "clear" || raw === "tinted" ? raw : undefined;
}

export function parseShapeProfileAttr(raw: string | null): GlassShapeProfile | undefined {
  return raw === "circle" || raw === "c2squircle" || raw === "squircle" ? raw : undefined;
}

export function parseEngineAttr(raw: string | null): GlassEnginePreference | undefined {
  return raw === "auto" ||
    raw === "html-in-canvas" ||
    raw === "svg-backdrop" ||
    raw === "svg-content" ||
    raw === "gpu-scene" ||
    raw === "frost"
    ? raw
    : undefined;
}

export function reflectOptionalAttr(el: HTMLElement, attr: string, value: string | undefined): void {
  if (value === undefined) {
    if (el.hasAttribute(attr)) el.removeAttribute(attr);
  } else if (el.getAttribute(attr) !== value) {
    el.setAttribute(attr, value);
  }
}

export function reflectOptionalBooleanAttr(el: HTMLElement, attr: string, value: boolean | undefined): void {
  if (value === undefined) {
    if (el.hasAttribute(attr)) el.removeAttribute(attr);
  } else {
    const next = value ? "true" : "false";
    if (el.getAttribute(attr) !== next) el.setAttribute(attr, next);
  }
}

export function reflectOptionalNumberAttr(el: HTMLElement, attr: string, value: number | undefined): void {
  if (value === undefined || !Number.isFinite(value)) {
    if (el.hasAttribute(attr)) el.removeAttribute(attr);
  } else {
    const next = String(value);
    if (el.getAttribute(attr) !== next) el.setAttribute(attr, next);
  }
}

/**
 * Replays any own property set on an un-upgraded element before `customElements.define` ran
 * (R4: avoids the custom-element lazy-property trap).
 */
export function upgradeProperties(el: HTMLElement, names: readonly string[]): void {
  const rec = el as unknown as Record<string, unknown>;
  for (const name of names) {
    if (Object.prototype.hasOwnProperty.call(el, name)) {
      const value = rec[name];
      delete rec[name];
      rec[name] = value;
    }
  }
}

/**
 * Mirrors user inline declarations from the custom element host onto its rendered inner root
 * without clobbering controller-owned `--lgw-*` variables or runtime animation transforms.
 */
export function syncHostStyle(
  host: HTMLElement,
  target: HTMLElement,
  lastApplied: Set<string>,
  fallbackBorderRadius?: string,
): void {
  const nextProps = new Set<string>();
  const hostStyle = host.style;
  const hasExplicitBorderRadius = hostStyle.getPropertyValue("border-radius") !== "";

  for (let i = 0; i < hostStyle.length; i++) {
    const prop = hostStyle[i];
    if (!prop) continue;
    nextProps.add(prop);
  }

  for (const prev of lastApplied) {
    if (nextProps.has(prev)) continue;
    if (prev === "border-radius" && fallbackBorderRadius !== undefined) continue;
    target.style.removeProperty(prev);
  }

  if (fallbackBorderRadius !== undefined && !hasExplicitBorderRadius) {
    if (target.style.getPropertyValue("border-radius") !== fallbackBorderRadius) {
      target.style.setProperty("border-radius", fallbackBorderRadius);
    }
    nextProps.add("border-radius");
  }

  for (let i = 0; i < hostStyle.length; i++) {
    const prop = hostStyle[i];
    if (!prop) continue;
    const val = hostStyle.getPropertyValue(prop);
    const prio = hostStyle.getPropertyPriority(prop);
    if (target.style.getPropertyValue(prop) !== val || target.style.getPropertyPriority(prop) !== prio) {
      target.style.setProperty(prop, val, prio);
    }
  }

  lastApplied.clear();
  for (const p of nextProps) lastApplied.add(p);
}

export function findAncestorStage(el: HTMLElement): StageHostElement | null {
  for (let cur = el.parentElement; cur; cur = cur.parentElement) {
    if (STAGE_HOST_SYMBOL in cur) return cur as StageHostElement;
  }
  return null;
}

export function findAncestorContainer(el: HTMLElement): ContainerHostElement | null {
  for (let cur = el.parentElement; cur; cur = cur.parentElement) {
    if (CONTAINER_HOST_SYMBOL in cur) return cur as ContainerHostElement;
    // Never bind across a stage boundary.
    if (STAGE_HOST_SYMBOL in cur) return null;
  }
  return null;
}

export function notifyDescendantBinders(root: Element): void {
  const all = root.querySelectorAll("*");
  for (let i = 0; i < all.length; i++) {
    const candidate = all[i] as AncestorBinderElement;
    candidate[ANCESTOR_BINDER_SYMBOL]?.onAncestorReady();
  }
}

export function teardownDisconnectedBinders(root: Element): void {
  const all = root.querySelectorAll("*");
  // Teardown deepest descendants first (surfaces -> containers -> stage).
  for (let i = all.length - 1; i >= 0; i--) {
    const candidate = all[i] as AncestorBinderElement;
    candidate[ANCESTOR_BINDER_SYMBOL]?.forceTeardownIfDisconnected();
  }
}

export interface MaterialPropStore {
  variant?: GlassVariant;
  shapeProfile?: GlassShapeProfile;
  refraction?: number;
  dispersion?: number;
  frost?: number;
  interactive?: boolean;
  adaptiveContrast?: boolean;
  engine?: GlassEnginePreference;
  motion?: GlassMotionConfig;
  optics?: GlassOpticsOverride;
}

export function readMaterialAttributes(el: HTMLElement, store: MaterialPropStore): GlassMaterialProps {
  return {
    variant: store.variant ?? parseVariantAttr(el.getAttribute("variant")),
    shapeProfile: store.shapeProfile ?? parseShapeProfileAttr(el.getAttribute("shape-profile")),
    refraction: store.refraction ?? parseNumberAttr(el.getAttribute("refraction")),
    dispersion: store.dispersion ?? parseNumberAttr(el.getAttribute("dispersion")),
    frost: store.frost ?? parseNumberAttr(el.getAttribute("frost")),
    interactive: store.interactive ?? parseOptionalBooleanAttr(el.getAttribute("interactive")),
    adaptiveContrast: store.adaptiveContrast ?? parseOptionalBooleanAttr(el.getAttribute("adaptive-contrast")),
    engine: store.engine ?? parseEngineAttr(el.getAttribute("engine")),
    motion: store.motion,
    optics: store.optics,
  };
}

export const MATERIAL_OBSERVED_ATTRIBUTES = [
  "variant",
  "shape-profile",
  "refraction",
  "dispersion",
  "frost",
  "interactive",
  "adaptive-contrast",
  "engine",
] as const;

export function createSvgHost(doc: Document): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "lgw-svg-host");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  return svg;
}

export function injectCustomPrefixStyles(prefix: string, tags: {
  readonly stage: string;
  readonly stageChrome: string;
  readonly container: string;
  readonly surface: string;
}): void {
  if (prefix === "lg" || typeof document === "undefined" || !document.head) return;
  const marker = `data-lgw-elements-prefix`;
  if (document.head.querySelector(`style[${marker}="${prefix}"]`)) return;
  const style = document.createElement("style");
  style.setAttribute(marker, prefix);
  style.textContent =
    `${tags.stage}:defined,${tags.stageChrome}:defined,${tags.container}:defined,${tags.surface}:defined{display:contents}` +
    `${tags.container}:defined>.lgw-container>:defined>.lgw-glass-surface{position:relative;z-index:1}`;
  document.head.append(style);
}
