import type { ComponentType, CSSProperties } from "react";
import { catalogIcon, isFillable, isSafeMaskSrc, type IconChoice } from "@/lib/iconCatalog";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpRightIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  CopyIcon,
  FileTextIcon,
  GripIcon,
  HeartIcon,
  HomeIcon,
  LayersIcon,
  LensMarkIcon,
  MoonIcon,
  SearchIcon,
  StarIcon,
  SunIcon,
} from "./Icons";

type SiteIcon = ComponentType<{ size?: number; filled?: boolean }>;

/** Catalog ids → the site's own icon components, so picked icons render exactly as everywhere else. */
const COMPONENTS: Readonly<Record<string, SiteIcon>> = {
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpRightIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  CopyIcon,
  FileTextIcon,
  GripIcon,
  HeartIcon,
  HomeIcon,
  LayersIcon,
  LensMarkIcon,
  MoonIcon,
  SearchIcon,
  StarIcon,
  SunIcon,
};

/**
 * Draws a picked icon. Uploads are painted as an alpha mask filled with currentColor: never inline markup, so
 * an uploaded SVG can't run script, and the glyph still flips with the glass's adaptive text colour. Both
 * prefixed and standard mask properties are set (WebKit rule W2) and the mask is alpha, never luminance (W1).
 */
export function IconChoiceView({ choice, size, filled = false }: { choice: IconChoice; size: number; filled?: boolean }) {
  if (choice.kind === "mask") {
    if (!isSafeMaskSrc(choice.src)) return null;
    const mask = `url("${choice.src}") center / contain no-repeat`;
    const style: CSSProperties = {
      display: "inline-block",
      width: size,
      height: size,
      backgroundColor: "currentColor",
      WebkitMask: mask,
      mask,
      WebkitMaskSourceType: "alpha",
      maskMode: "alpha",
    } as CSSProperties;
    return <span aria-hidden="true" style={style} />;
  }
  const icon = catalogIcon(choice.id);
  const Component = icon ? COMPONENTS[icon.component] : undefined;
  if (!icon || !Component) return null;
  return isFillable(icon) ? <Component size={size} filled={filled} /> : <Component size={size} />;
}
