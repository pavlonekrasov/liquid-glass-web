import type { CSSProperties, ReactNode } from "react";
import { isGlassIconDescriptor, renderGlassIconToString, type GlassIconDescriptor } from "../core/icon.ts";
import type { AdaptiveLegibilityResult } from "../core/legibility.ts";

/** React node (`<HomeIcon />`, `<svg>`, text) or framework-neutral `GlassIconDescriptor`. */
export type GlassIconInput = ReactNode | GlassIconDescriptor;

/** Accessible name required on icon-only controls (`aria-hidden` icon). */
export type GlassAccessibleName = { readonly "aria-label": string } | { readonly "aria-labelledby": string };

type SlotContent = { children: ReactNode } | { dangerouslySetInnerHTML: { __html: string } };

/** Renders React nodes as children or sanitised descriptors with `idScope`-prefixed SVG ids. */
export function iconSlotContent(icon: GlassIconInput, idScope: string): SlotContent {
  if (!isGlassIconDescriptor(icon)) return { children: icon };
  return { dangerouslySetInnerHTML: { __html: renderGlassIconToString(icon, { idScope }) } };
}

export function hasIcon(icon: GlassIconInput | undefined): boolean {
  return icon !== undefined && icon !== null && icon !== false;
}

export function scrimStyleFor(
  adaptiveContrast: boolean,
  legibility: AdaptiveLegibilityResult | null,
): CSSProperties {
  if (!adaptiveContrast || !legibility) return { opacity: 0 };
  const [r, g, b] = legibility.scrimRgb;
  return {
    backgroundColor: `rgb(${r} ${g} ${b})`,
    opacity: legibility.scrimAlpha > 0.005 ? legibility.scrimAlpha : 0,
  };
}
