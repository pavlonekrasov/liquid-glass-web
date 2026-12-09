// The icons a visitor can pick in the docs workbench, as plain data. This is a second view of the shapes in
// components/Icons.tsx, not a replacement: the site keeps rendering those components, and this data drives
// DialKit thumbnails and the exported code. A package test (component-export-contract) fails if any icon here
// stops producing exactly the same SVG as its Icons.tsx component.
//
// Uploaded images never become inline markup. They are painted as an alpha mask filled with currentColor, so an
// SVG upload can't run script or fetch anything (SVG loaded as an image is sandboxed), a PNG works the same way,
// and the icon still follows the glass's adaptive text colour.

/** A plain value, or one value per `filled` state. */
export type IconAttrValue = string | { readonly off: string; readonly on: string };

export interface IconNode {
  readonly tag: "path" | "circle" | "rect";
  /** React prop names (camelCase), in the order Icons.tsx writes them. */
  readonly attrs: Readonly<Record<string, IconAttrValue>>;
}

export interface CatalogIcon {
  readonly id: string;
  readonly label: string;
  /** Name of the matching component in Icons.tsx, also used for the exported component. */
  readonly component: string;
  readonly defaultSize: number;
  readonly rootFill: "none" | "currentColor";
  readonly nodes: readonly IconNode[];
}

const C = "currentColor";
const round = { strokeLinecap: "round", strokeLinejoin: "round" } as const;
const fillToggle = { off: "none", on: C } as const;

export const ICON_CATALOG: readonly CatalogIcon[] = [
  {
    id: "home",
    label: "Home",
    component: "HomeIcon",
    defaultSize: 20,
    rootFill: "none",
    nodes: [
      {
        tag: "path",
        attrs: {
          d: "M3.75 10.6L12 3.5l8.25 7.1v8.65a1.5 1.5 0 0 1-1.5 1.5h-4.5v-5.5a2.25 2.25 0 0 0-4.5 0v5.5h-4.5a1.5 1.5 0 0 1-1.5-1.5V10.6Z",
          fill: fillToggle,
          stroke: C,
          strokeWidth: { off: "1.9", on: "1.6" },
          ...round,
        },
      },
    ],
  },
  {
    id: "search",
    label: "Search",
    component: "SearchIcon",
    defaultSize: 20,
    rootFill: "none",
    nodes: [
      { tag: "circle", attrs: { cx: "11", cy: "11", r: "6.75", stroke: C, strokeWidth: "1.9" } },
      { tag: "path", attrs: { d: "M16.2 16.2L20.5 20.5", stroke: C, strokeWidth: "2", strokeLinecap: "round" } },
    ],
  },
  {
    id: "heart",
    label: "Heart",
    component: "HeartIcon",
    defaultSize: 20,
    rootFill: "none",
    nodes: [
      {
        tag: "path",
        attrs: {
          d: "M12 20.4s-7.5-4.65-7.5-10.3A4.35 4.35 0 0 1 12 7.25a4.35 4.35 0 0 1 7.5 2.85c0 5.65-7.5 10.3-7.5 10.3Z",
          fill: fillToggle,
          stroke: C,
          strokeWidth: { off: "1.9", on: "1.6" },
          ...round,
        },
      },
    ],
  },
  {
    id: "layers",
    label: "Layers",
    component: "LayersIcon",
    defaultSize: 20,
    rootFill: "none",
    nodes: [
      {
        tag: "path",
        attrs: { d: "M12 3.75 3.75 8.25 12 12.75l8.25-4.5L12 3.75Z", fill: fillToggle, stroke: C, strokeWidth: "1.9", ...round },
      },
      {
        tag: "path",
        attrs: { d: "M3.75 12.5 12 17l8.25-4.5M3.75 16.75 12 21.25l8.25-4.5", stroke: C, strokeWidth: "1.9", ...round },
      },
    ],
  },
  {
    id: "star",
    label: "Star",
    component: "StarIcon",
    defaultSize: 14,
    rootFill: "none",
    nodes: [
      {
        tag: "path",
        attrs: {
          d: "m12 3.2 2.72 5.51 6.08.88-4.4 4.29 1.04 6.06L12 17.08l-5.44 2.86 1.04-6.06-4.4-4.29 6.08-.88L12 3.2Z",
          fill: fillToggle,
          stroke: C,
          strokeWidth: "1.65",
          strokeLinejoin: "round",
        },
      },
    ],
  },
  {
    id: "sun",
    label: "Sun",
    component: "SunIcon",
    defaultSize: 16,
    rootFill: "none",
    nodes: [
      { tag: "circle", attrs: { cx: "12", cy: "12", r: "4", stroke: C, strokeWidth: "1.65" } },
      {
        tag: "path",
        attrs: {
          d: "M12 2.75v2.1M12 19.15v2.1M4.75 12h-2M21.25 12h-2M6.87 6.87 5.4 5.4M18.6 18.6l-1.47-1.47M17.13 6.87 18.6 5.4M5.4 18.6l1.47-1.47",
          stroke: C,
          strokeWidth: "1.65",
          strokeLinecap: "round",
        },
      },
    ],
  },
  {
    id: "moon",
    label: "Moon",
    component: "MoonIcon",
    defaultSize: 16,
    rootFill: "none",
    nodes: [
      {
        tag: "path",
        attrs: { d: "M19.8 14.3A7.75 7.75 0 0 1 9.7 4.2a7.75 7.75 0 1 0 10.1 10.1Z", stroke: C, strokeWidth: "1.65", ...round },
      },
    ],
  },
  {
    id: "file-text",
    label: "Document",
    component: "FileTextIcon",
    defaultSize: 14,
    rootFill: "none",
    nodes: [
      {
        tag: "path",
        attrs: {
          d: "M14 3.5H7.5A2.5 2.5 0 0 0 5 6v12a2.5 2.5 0 0 0 2.5 2.5h9A2.5 2.5 0 0 0 19 18V8.5L14 3.5Z",
          stroke: C,
          strokeWidth: "1.65",
          strokeLinejoin: "round",
        },
      },
      { tag: "path", attrs: { d: "M14 3.5V8.5H19M8.5 12.5h7M8.5 16h5", stroke: C, strokeWidth: "1.65", ...round } },
    ],
  },
  {
    id: "copy",
    label: "Copy",
    component: "CopyIcon",
    defaultSize: 14,
    rootFill: "none",
    nodes: [
      { tag: "rect", attrs: { x: "9", y: "9", width: "11", height: "11", rx: "2.2", stroke: C, strokeWidth: "1.7" } },
      {
        tag: "path",
        attrs: {
          d: "M5 15H4.5A2.5 2.5 0 0 1 2 12.5v-8A2.5 2.5 0 0 1 4.5 2h8A2.5 2.5 0 0 1 15 4.5V5",
          stroke: C,
          strokeWidth: "1.7",
          strokeLinecap: "round",
        },
      },
    ],
  },
  {
    id: "check",
    label: "Check",
    component: "CheckIcon",
    defaultSize: 14,
    rootFill: "none",
    nodes: [{ tag: "path", attrs: { d: "M4.5 12.75 9.5 17.75 19.5 6.75", stroke: C, strokeWidth: "2", ...round } }],
  },
  {
    id: "close",
    label: "Close",
    component: "CloseIcon",
    defaultSize: 15,
    rootFill: "none",
    nodes: [{ tag: "path", attrs: { d: "M6 6 18 18M18 6 6 18", stroke: C, strokeWidth: "1.75", strokeLinecap: "round" } }],
  },
  {
    id: "arrow-left",
    label: "Arrow left",
    component: "ArrowLeftIcon",
    defaultSize: 16,
    rootFill: "none",
    nodes: [{ tag: "path", attrs: { d: "M19 12H5.5M11 5.5 4.5 12l6.5 6.5", stroke: C, strokeWidth: "1.75", ...round } }],
  },
  {
    id: "arrow-right",
    label: "Arrow right",
    component: "ArrowRightIcon",
    defaultSize: 16,
    rootFill: "none",
    nodes: [{ tag: "path", attrs: { d: "M5 12h13.5M13 5.5 19.5 12 13 18.5", stroke: C, strokeWidth: "1.75", ...round } }],
  },
  {
    id: "arrow-up-right",
    label: "Arrow up right",
    component: "ArrowUpRightIcon",
    defaultSize: 14,
    rootFill: "none",
    nodes: [{ tag: "path", attrs: { d: "M7 17 17 7M9 7h8v8", stroke: C, strokeWidth: "1.75", ...round } }],
  },
  {
    id: "chevron-left",
    label: "Chevron left",
    component: "ChevronLeftIcon",
    defaultSize: 14,
    rootFill: "none",
    nodes: [{ tag: "path", attrs: { d: "m15 6-6 6 6 6", stroke: C, strokeWidth: "1.75", ...round } }],
  },
  {
    id: "chevron-right",
    label: "Chevron right",
    component: "ChevronRightIcon",
    defaultSize: 14,
    rootFill: "none",
    nodes: [{ tag: "path", attrs: { d: "m9 6 6 6-6 6", stroke: C, strokeWidth: "1.75", ...round } }],
  },
  {
    id: "chevron-down",
    label: "Chevron down",
    component: "ChevronDownIcon",
    defaultSize: 14,
    rootFill: "none",
    nodes: [{ tag: "path", attrs: { d: "m6 9 6 6 6-6", stroke: C, strokeWidth: "1.75", ...round } }],
  },
  {
    id: "grip",
    label: "Grip",
    component: "GripIcon",
    defaultSize: 14,
    rootFill: "currentColor",
    nodes: [
      { tag: "circle", attrs: { cx: "9", cy: "6", r: "1.6" } },
      { tag: "circle", attrs: { cx: "15", cy: "6", r: "1.6" } },
      { tag: "circle", attrs: { cx: "9", cy: "12", r: "1.6" } },
      { tag: "circle", attrs: { cx: "15", cy: "12", r: "1.6" } },
      { tag: "circle", attrs: { cx: "9", cy: "18", r: "1.6" } },
      { tag: "circle", attrs: { cx: "15", cy: "18", r: "1.6" } },
    ],
  },
  {
    id: "lens",
    label: "Lens",
    component: "LensMarkIcon",
    defaultSize: 16,
    rootFill: "none",
    nodes: [
      {
        tag: "rect",
        attrs: { x: "3.25", y: "4.75", width: "17.5", height: "14.5", rx: "7.25", stroke: C, strokeWidth: "1.65" },
      },
      {
        tag: "path",
        attrs: { d: "M8.75 9.25A3.25 3.25 0 0 1 12 7.75h1.5", stroke: C, strokeWidth: "1.5", strokeLinecap: "round" },
      },
    ],
  },
];

const BY_ID = new Map(ICON_CATALOG.map((icon) => [icon.id, icon]));

export function catalogIcon(id: string): CatalogIcon | undefined {
  return BY_ID.get(id);
}

/** True when the icon has a filled variant (its `filled` prop changes the drawing). */
export function isFillable(icon: CatalogIcon): boolean {
  return icon.nodes.some((n) => Object.values(n.attrs).some((v) => typeof v !== "string"));
}

function attrValue(v: IconAttrValue, filled: boolean): string {
  return typeof v === "string" ? v : filled ? v.on : v.off;
}

function kebab(name: string): string {
  return name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
}

function escapeAttr(v: string): string {
  return v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

/** Static SVG markup, attribute for attribute what React renders for the Icons.tsx component. */
export function iconSvgMarkup(
  icon: CatalogIcon,
  { size = icon.defaultSize, filled = false, color }: { size?: number; filled?: boolean; color?: string } = {},
): string {
  const paint = (v: string) => (color && v === C ? color : v);
  const nodes = icon.nodes
    .map((n) => {
      const attrs = Object.entries(n.attrs)
        .map(([k, v]) => ` ${kebab(k)}="${escapeAttr(paint(attrValue(v, filled)))}"`)
        .join("");
      return `<${n.tag}${attrs}></${n.tag}>`;
    })
    .join("");
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="${paint(icon.rootFill)}" aria-hidden="true">${nodes}</svg>`;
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

const BY_THUMBNAIL = new Map(ICON_CATALOG.map((icon) => [iconThumbnailUrl(icon), icon]));

/** A picked icon: one from the catalog, or an uploaded/pasted image painted as a mask. */
export type IconChoice = { readonly kind: "catalog"; readonly id: string } | { readonly kind: "mask"; readonly src: string };

/** Largest upload the exported code still inlines as a data URL (64 KB). */
export const MAX_INLINE_MASK_BYTES = 64 * 1024;

const SAFE_MASK_SRC = /^(data:image\/(png|jpeg|gif|webp|avif|svg\+xml)[;,]|https:\/\/)/i;

/** Data image URLs and https URLs only, with nothing that could end a quoted CSS `url("…")`. */
export function isSafeMaskSrc(src: string): boolean {
  return SAFE_MASK_SRC.test(src) && !/["'\\\s()<>]/.test(src);
}

/** Maps a DialKit image value back to an icon. Unknown or unsafe values fall back to `fallbackId`. */
export function resolveIconChoice(value: string | undefined, fallbackId: string): IconChoice {
  if (value) {
    const icon = BY_THUMBNAIL.get(value);
    if (icon) return { kind: "catalog", id: icon.id };
    if (isSafeMaskSrc(value)) return { kind: "mask", src: value };
  }
  return { kind: "catalog", id: fallbackId };
}

/** Same shape for comparisons and memo keys. */
export function iconChoiceKey(choice: IconChoice): string {
  return choice.kind === "catalog" ? `catalog:${choice.id}` : `mask:${choice.src}`;
}

/* --------------------------------------------------------------------------
   Demo tabs: the tab bar the docs workbench and /lab show, before any edits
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
