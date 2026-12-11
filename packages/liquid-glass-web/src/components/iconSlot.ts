import type { ReactNode } from "react";
import { isGlassIconDescriptor, renderGlassIconToString, type GlassIconDescriptor } from "../core/icon.ts";

/** An icon: any React node (`<HomeIcon />`, an `<svg>`, text), or a framework-neutral `GlassIconDescriptor`. */
export type GlassIconInput = ReactNode | GlassIconDescriptor;

/** Icon-only controls need a name screen readers can announce, since the icon itself is `aria-hidden`. */
export type GlassAccessibleName = { readonly "aria-label": string } | { readonly "aria-labelledby": string };

type SlotContent = { children: ReactNode } | { dangerouslySetInnerHTML: { __html: string } };

/**
 * Content for the element that holds an icon. A React node stays a child, exactly as before icon
 * slots existed. A descriptor becomes sanitised markup whose ids are prefixed with `idScope`, so
 * the tab bar and its loupe ghost can each hold a copy of one gradient icon.
 */
export function iconSlotContent(icon: GlassIconInput, idScope: string): SlotContent {
  if (!isGlassIconDescriptor(icon)) return { children: icon };
  return { dangerouslySetInnerHTML: { __html: renderGlassIconToString(icon, { idScope }) } };
}

/** True when a slot was given something to draw. */
export function hasIcon(icon: GlassIconInput | undefined): boolean {
  return icon !== undefined && icon !== null && icon !== false;
}
