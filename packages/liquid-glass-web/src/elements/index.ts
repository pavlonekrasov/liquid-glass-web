/**
 * `@pavlonekrasov/liquid-glass-web/elements`: the L3 light-DOM Web Components layer.
 * Framework-free (0 React imports) and SSR-safe (0 DOM globals read at import time).
 *
 * Call `defineLiquidGlassElements()` in the browser to register `lg-stage`, `lg-stage-chrome`,
 * `lg-container` and `lg-surface` (or pass `{ prefix }` to avoid micro-frontend collisions).
 */

import { createContainerElementClass, type LgContainerElement } from "./containerElement.ts";
import { injectCustomPrefixStyles } from "./shared.ts";
import {
  createStageChromeElementClass,
  createStageElementClass,
  type LgStageChromeElement,
  type LgStageElement,
} from "./stageElement.ts";
import { createSurfaceElementClass, type LgSurfaceElement } from "./surfaceElement.ts";

export type { LgContainerElement, LgStageChromeElement, LgStageElement, LgSurfaceElement };

export type LiquidGlassElementKey = "stage" | "stageChrome" | "container" | "surface";

export interface LiquidGlassElementTagMap {
  readonly stage: string;
  readonly stageChrome: string;
  readonly container: string;
  readonly surface: string;
}

export const LIQUID_GLASS_ELEMENT_NAMES: LiquidGlassElementTagMap = {
  stage: "lg-stage",
  stageChrome: "lg-stage-chrome",
  container: "lg-container",
  surface: "lg-surface",
};

export interface DefineLiquidGlassElementsOptions {
  /** Custom-element tag prefix (default `"lg"`, producing `lg-stage`, `lg-surface`, ...). */
  readonly prefix?: string;
  /** Target registry (default `globalThis.customElements`). */
  readonly registry?: CustomElementRegistry;
  /** Optional subset of elements to register (default: all). */
  readonly elements?: readonly LiquidGlassElementKey[];
}

export interface DefinedLiquidGlassElements {
  readonly prefix: string;
  readonly tags: LiquidGlassElementTagMap;
  /** Tag names newly defined by this call (empty when already defined or running without a DOM). */
  readonly defined: readonly string[];
}

const ALL_KEYS: readonly LiquidGlassElementKey[] = ["stage", "stageChrome", "container", "surface"];

function normalizePrefix(raw: string | undefined): string {
  const cleaned = (raw ?? "lg").trim().toLowerCase();
  if (!/^[a-z][a-z0-9-]*$/.test(cleaned)) {
    throw new RangeError(`Invalid custom element prefix "${raw}": must start with a letter and use [a-z0-9-]`);
  }
  return cleaned;
}

/**
 * Registers the Liquid Glass custom elements idempotently. Safe to call in SSR (no-op when
 * `customElements` or `HTMLElement` is absent) and safe to call multiple times or with distinct
 * prefixes on the same page.
 */
export function defineLiquidGlassElements(
  options: DefineLiquidGlassElementsOptions = {},
): DefinedLiquidGlassElements {
  const prefix = normalizePrefix(options.prefix);
  const tags: LiquidGlassElementTagMap = {
    stage: `${prefix}-stage`,
    stageChrome: `${prefix}-stage-chrome`,
    container: `${prefix}-container`,
    surface: `${prefix}-surface`,
  };

  const registry = options.registry ?? (typeof globalThis !== "undefined" ? globalThis.customElements : undefined);
  const Base = typeof globalThis !== "undefined" ? globalThis.HTMLElement : undefined;
  if (!registry || typeof Base !== "function") {
    return { prefix, tags, defined: [] };
  }

  injectCustomPrefixStyles(prefix, tags);

  const selected = options.elements ?? ALL_KEYS;
  const defined: string[] = [];

  const defineOne = (tag: string, createCtor: () => CustomElementConstructor) => {
    if (registry.get(tag)) return;
    registry.define(tag, createCtor());
    defined.push(tag);
  };

  for (const key of selected) {
    switch (key) {
      case "stage":
        defineOne(tags.stage, () => createStageElementClass(Base, tags.stageChrome));
        break;
      case "stageChrome":
        defineOne(tags.stageChrome, () => createStageChromeElementClass(Base));
        break;
      case "container":
        defineOne(tags.container, () => createContainerElementClass(Base));
        break;
      case "surface":
        defineOne(tags.surface, () => createSurfaceElementClass(Base));
        break;
    }
  }

  return { prefix, tags, defined };
}
