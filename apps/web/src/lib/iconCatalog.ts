// The icons a visitor can pick in the docs workbench and /lab. The drawings live in one place, the package's
// ./icons pack: components/Icons.tsx renders them, the previews pass them to the components' icon slots, and the
// exported code imports them by name. This file only names them and maps DialKit values back to icons.
//
// Uploads never reach the page as they came. An SVG goes through the package's sanitizeSvgMarkup (allow-list,
// 64 KB cap), so scripts, handlers, external references and styles are gone before it's drawn; a raster image is
// painted as an alpha mask filled with currentColor. Either way the icon follows the glass's adaptive text colour,
// and nothing leaves the browser.

import {
  GLASS_ICON_MAX_SVG_BYTES,
  isSafeGlassIconMaskSrc,
  sanitizeSvgMarkup,
  type GlassIconDescriptor,
} from "@pavlonekrasov/liquid-glass-web";
import * as pack from "@pavlonekrasov/liquid-glass-web/icons";

type PackName = keyof typeof pack;
type SvgDescriptor = Extract<GlassIconDescriptor, { kind: "svg" }>;

export interface CatalogIcon {
  readonly id: string;
  readonly label: string;
  /** Name of the matching component in Icons.tsx. */
  readonly component: string;
  /** Size the Icons.tsx component draws at when none is given. */
  readonly defaultSize: number;
  /** The pack export, as exported code imports it. */
  readonly exportName: PackName;
  readonly icon: SvgDescriptor;
  /** The filled twin (`lgwHomeFilled`), for icons that have one. */
  readonly filledExportName?: PackName;
  readonly filledIcon?: SvgDescriptor;
}

function entry(id: string, label: string, component: string, defaultSize: number, exportName: PackName): CatalogIcon {
  const filledExportName = `${exportName}Filled` as PackName;
  const filled = filledExportName in pack;
  return {
    id,
    label,
    component,
    defaultSize,
    exportName,
    icon: pack[exportName] as SvgDescriptor,
    ...(filled ? { filledExportName, filledIcon: pack[filledExportName] as SvgDescriptor } : {}),
  };
}

export const ICON_CATALOG: readonly CatalogIcon[] = [
  entry("home", "Home", "HomeIcon", 20, "lgwHome"),
  entry("search", "Search", "SearchIcon", 20, "lgwSearch"),
  entry("heart", "Heart", "HeartIcon", 20, "lgwHeart"),
  entry("layers", "Layers", "LayersIcon", 20, "lgwLayers"),
  entry("star", "Star", "StarIcon", 14, "lgwStar"),
  entry("sun", "Sun", "SunIcon", 16, "lgwSun"),
  entry("moon", "Moon", "MoonIcon", 16, "lgwMoon"),
  entry("file-text", "Document", "FileTextIcon", 14, "lgwFileText"),
  entry("copy", "Copy", "CopyIcon", 14, "lgwCopy"),
  entry("check", "Check", "CheckIcon", 14, "lgwCheck"),
  entry("close", "Close", "CloseIcon", 15, "lgwClose"),
  entry("arrow-left", "Arrow left", "ArrowLeftIcon", 16, "lgwArrowLeft"),
  entry("arrow-right", "Arrow right", "ArrowRightIcon", 16, "lgwArrowRight"),
  entry("arrow-up-right", "Arrow up right", "ArrowUpRightIcon", 14, "lgwArrowUpRight"),
  entry("chevron-left", "Chevron left", "ChevronLeftIcon", 14, "lgwChevronLeft"),
  entry("chevron-right", "Chevron right", "ChevronRightIcon", 14, "lgwChevronRight"),
  entry("chevron-down", "Chevron down", "ChevronDownIcon", 14, "lgwChevronDown"),
  entry("grip", "Grip", "GripIcon", 14, "lgwGrip"),
  entry("lens", "Lens", "LensMarkIcon", 16, "lgwLensMark"),
];

const BY_ID = new Map(ICON_CATALOG.map((icon) => [icon.id, icon]));

export function catalogIcon(id: string): CatalogIcon | undefined {
  return BY_ID.get(id);
}

export function isFillable(icon: CatalogIcon): boolean {
  return icon.filledIcon !== undefined;
}

/** The root attributes and the inside of a pack descriptor's canonical markup. */
export function splitSvg(svg: string): { attrs: [string, string][]; inner: string } {
  const open = /^<svg((?: [\w:-]+="[^"]*")*)>/.exec(svg);
  if (!open || !svg.endsWith("</svg>")) throw new Error("not a canonical pack icon");
  const attrs = [...open[1].matchAll(/ ([\w:-]+)="([^"]*)"/g)].map((m): [string, string] => [m[1], m[2]]);
  return { attrs: attrs.filter(([name]) => name !== "xmlns"), inner: svg.slice(open[0].length, -"</svg>".length) };
}

/** Static SVG markup, attribute for attribute what React renders for the Icons.tsx component. */
export function iconSvgMarkup(
  icon: CatalogIcon,
  { size = icon.defaultSize, filled = false, color }: { size?: number; filled?: boolean; color?: string } = {},
): string {
  const { attrs, inner } = splitSvg((filled && icon.filledIcon ? icon.filledIcon : icon.icon).svg);
  const paint = (markup: string) => (color ? markup.replaceAll('"currentColor"', `"${color}"`) : markup);
  const root = attrs.map(([name, value]) => ` ${name}="${value}"`).join("");
  return paint(`<svg width="${size}" height="${size}"${root} aria-hidden="true">${inner}</svg>`);
}

/**
 * Neutral grey reads on both the light and dark DialKit panel. Thumbnails are images, so `currentColor` would
 * resolve to black inside them.
 */
export const ICON_THUMBNAIL_COLOR = "#8e95a3";

/** The DialKit `image` option value for a catalog icon: a 48 px data URL drawn in the thumbnail grey. */
export function iconThumbnailUrl(icon: CatalogIcon): string {
  const svg = iconSvgMarkup(icon, { size: 48, color: ICON_THUMBNAIL_COLOR }).replace(
    "<svg ",
    '<svg xmlns="http://www.w3.org/2000/svg" ',
  );
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

export const ICON_IMAGE_OPTIONS: readonly { value: string; label: string }[] = ICON_CATALOG.map((icon) => ({
  value: iconThumbnailUrl(icon),
  label: icon.label,
}));

/** The first option of slots that can be empty (button, slider, switch): a dashed ring, "no icon". */
export const NONE_IMAGE_OPTION: { readonly value: string; readonly label: string } = {
  value: `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="7.25" stroke="${ICON_THUMBNAIL_COLOR}" stroke-width="1.5" stroke-dasharray="2.4 2.4"></circle></svg>`,
  )}`,
  label: "None",
};

const BY_THUMBNAIL = new Map(ICON_CATALOG.map((icon) => [iconThumbnailUrl(icon), icon]));

/** A picked icon: one from the pack, a sanitised SVG upload, a raster upload painted as a mask, or none. */
export type IconChoice =
  | { readonly kind: "catalog"; readonly id: string }
  | { readonly kind: "svg"; readonly svg: string }
  | { readonly kind: "mask"; readonly src: string }
  | { readonly kind: "none" };

export const NO_ICON: IconChoice = { kind: "none" };

/** Largest raster upload the exported code still inlines as a data URL (64 KB). */
export const MAX_INLINE_MASK_BYTES = 64 * 1024;

const SVG_DATA_URL = /^data:image\/svg\+xml(;[^,]*)?,/i;
const RASTER_DATA_URL = /^data:image\/(png|jpeg|gif|webp|avif)[;,]/i;

/** The text of an SVG data URL (base64 or percent-encoded, UTF-8), or null if it can't be read or is too big. */
function decodeSvgDataUrl(value: string): string | null {
  const head = SVG_DATA_URL.exec(value);
  if (!head) return null;
  const body = value.slice(head[0].length);
  try {
    if (/;base64$/i.test(head[1] ?? "")) {
      // Every 4 base64 characters hold 3 bytes: refuse oversize uploads before decoding them.
      if ((body.length * 3) / 4 > GLASS_ICON_MAX_SVG_BYTES + 3) return null;
      const bytes = Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
      return new TextDecoder().decode(bytes);
    }
    return decodeURIComponent(body);
  } catch {
    return null;
  }
}

/**
 * Maps a DialKit image value back to an icon: a catalog thumbnail, "None", an SVG upload (sanitised; refused when
 * empty or over 64 KB) or a raster upload (a mask). Anything else, unsafe values included, gives `fallback`.
 */
export function resolveIconChoice(value: string | undefined, fallback: IconChoice): IconChoice {
  if (!value) return fallback;
  if (value === NONE_IMAGE_OPTION.value) return NO_ICON;
  const icon = BY_THUMBNAIL.get(value);
  if (icon) return { kind: "catalog", id: icon.id };
  if (SVG_DATA_URL.test(value)) {
    const source = decodeSvgDataUrl(value);
    const svg = source === null ? "" : sanitizeSvgMarkup(source);
    return svg ? { kind: "svg", svg } : fallback;
  }
  if ((RASTER_DATA_URL.test(value) || value.startsWith("https://")) && isSafeGlassIconMaskSrc(value)) {
    return { kind: "mask", src: value };
  }
  return fallback;
}

/** The descriptor the package draws for a choice (the filled twin when asked and there is one), or null. */
export function iconDescriptor(choice: IconChoice, { filled = false }: { filled?: boolean } = {}): GlassIconDescriptor | null {
  switch (choice.kind) {
    case "catalog": {
      const icon = catalogIcon(choice.id);
      if (!icon) return null;
      return filled && icon.filledIcon ? icon.filledIcon : icon.icon;
    }
    case "svg":
      return { kind: "svg", svg: choice.svg };
    case "mask":
      return isSafeGlassIconMaskSrc(choice.src) ? { kind: "mask", src: choice.src } : null;
    case "none":
      return null;
  }
}

/** A short name for a choice, for accessible-name fallbacks. */
export function iconChoiceLabel(choice: IconChoice): string | undefined {
  if (choice.kind === "catalog") return catalogIcon(choice.id)?.label;
  return choice.kind === "none" ? undefined : "Custom icon";
}

/** Same shape for comparisons and memo keys. */
export function iconChoiceKey(choice: IconChoice): string {
  switch (choice.kind) {
    case "catalog":
      return `catalog:${choice.id}`;
    case "svg":
      return `svg:${choice.svg}`;
    case "mask":
      return `mask:${choice.src}`;
    case "none":
      return "none";
  }
}

/** The DialKit value that shows a choice: its thumbnail, or the upload itself. */
export function iconChoiceThumbnail(choice: IconChoice): string {
  switch (choice.kind) {
    case "catalog": {
      const icon = catalogIcon(choice.id);
      return icon ? iconThumbnailUrl(icon) : NONE_IMAGE_OPTION.value;
    }
    case "svg":
      return `data:image/svg+xml,${encodeURIComponent(choice.svg)}`;
    case "mask":
      return choice.src;
    case "none":
      return NONE_IMAGE_OPTION.value;
  }
}

/* --------------------------------------------------------------------------
   Demo tabs and picked icons: what the docs workbench and /lab show, before any edits
   -------------------------------------------------------------------------- */

/** One demo tab. `id` is the stable value; `label` and `icon` are the visitor's to change. */
export interface DemoTab {
  readonly id: string;
  readonly label: string;
  readonly icon: IconChoice;
}

export const DEFAULT_DEMO_TABS: readonly DemoTab[] = [
  { id: "home", label: "Home", icon: { kind: "catalog", id: "home" } },
  { id: "search", label: "Search", icon: { kind: "catalog", id: "search" } },
  { id: "saved", label: "Saved", icon: { kind: "catalog", id: "heart" } },
  { id: "library", label: "Library", icon: { kind: "catalog", id: "layers" } },
];

/** Every icon a preview can show, read back from the DialKit "Icons" folder. */
export interface PickedIcons {
  readonly tabs: readonly DemoTab[];
  readonly fillActiveIcons: boolean;
  readonly orbIcon: IconChoice;
  readonly orbLabel: string;
  readonly leadingIcon: IconChoice;
  readonly trailingIcon: IconChoice;
  /** Button shows its icon alone; `buttonLabel` (or the icon's name) becomes its accessible name. */
  readonly iconOnly: boolean;
  readonly buttonLabel: string;
  readonly minIcon: IconChoice;
  readonly maxIcon: IconChoice;
  /** On/off glyphs inside the switch track. Off by default (decision § 5.2: iOS leaves them to an a11y setting). */
  readonly switchLabels: boolean;
  readonly onIcon: IconChoice;
  readonly offIcon: IconChoice;
  /** Icon size in px for every icon in the preview, or null for the preview's own default. */
  readonly size: number | null;
  /** --lgw-icon-stroke, or null for the default 1.9. */
  readonly stroke: number | null;
}

export const DEFAULT_ICON_STROKE = 1.9;

export const DEFAULT_PICKED_ICONS: PickedIcons = {
  tabs: DEFAULT_DEMO_TABS,
  fillActiveIcons: true,
  orbIcon: { kind: "catalog", id: "search" },
  orbLabel: "Search",
  leadingIcon: NO_ICON,
  trailingIcon: NO_ICON,
  iconOnly: false,
  buttonLabel: "",
  minIcon: NO_ICON,
  maxIcon: NO_ICON,
  switchLabels: false,
  onIcon: { kind: "catalog", id: "check" },
  offIcon: { kind: "catalog", id: "close" },
  size: null,
  stroke: null,
};

/** The accessible name of an icon-only button: what the visitor typed, else the icon's own name. */
export function iconOnlyButtonName(icons: Pick<PickedIcons, "buttonLabel" | "leadingIcon" | "trailingIcon">): string {
  return (
    icons.buttonLabel.trim() ||
    iconChoiceLabel(icons.leadingIcon.kind !== "none" ? icons.leadingIcon : icons.trailingIcon) ||
    "Button"
  );
}
