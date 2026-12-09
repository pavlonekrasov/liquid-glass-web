import { createElement, type ReactElement, type SVGProps } from "react";
import type { GlassIconDescriptor } from "@pavlonekrasov/liquid-glass-web";
import {
  lgwArrowLeft,
  lgwArrowRight,
  lgwArrowUpRight,
  lgwCheck,
  lgwChevronDown,
  lgwChevronLeft,
  lgwChevronRight,
  lgwClose,
  lgwCopy,
  lgwFileText,
  lgwGrip,
  lgwHeart,
  lgwHeartFilled,
  lgwHome,
  lgwHomeFilled,
  lgwLayers,
  lgwLayersFilled,
  lgwLensMark,
  lgwMoon,
  lgwSearch,
  lgwStar,
  lgwStarFilled,
  lgwSun,
} from "@pavlonekrasov/liquid-glass-web/icons";

// The site's icons. Their drawings live in the package's ./icons pack (one source of truth): each component here
// turns a pack descriptor into React elements, so a page renders exactly what an app importing the pack draws,
// and the markup stays what it was before the pack existed (a package test pins it byte for byte). GitHubIcon
// (a brand mark) and SlidersIcon (filled with the site's own --bg) are the site's alone.

interface IconProps extends SVGProps<SVGSVGElement> {
  size?: number;
  filled?: boolean;
}

interface Drawing {
  readonly root: Readonly<Record<string, string>>;
  readonly children: readonly (ReactElement | string)[];
}

const TAG = /<(\/?)([\w:-]+)((?: [\w:-]+="[^"]*")*)>/g;
const ATTR = / ([\w:-]+)="([^"]*)"/g;
const camel = (name: string) => name.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
const unescape = (v: string) =>
  v.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

/** Reads a descriptor's canonical markup (sanitizeSvgMarkup's own form) into React props and elements. */
function read(svg: string): Drawing {
  type Open = { type: string; props: Record<string, string>; children: (ReactElement | string)[] };
  const stack: Open[] = [];
  let root: Open | undefined;
  let last = 0;
  for (const m of svg.matchAll(TAG)) {
    const text = svg.slice(last, m.index);
    if (text && stack.length) stack[stack.length - 1].children.push(unescape(text));
    last = m.index + m[0].length;
    if (m[1]) {
      const node = stack.pop()!;
      if (stack.length) stack[stack.length - 1].children.push(createElement(node.type, node.props, ...node.children));
      else root = node;
      continue;
    }
    const props: Record<string, string> = {};
    for (const [, name, value] of m[3].matchAll(ATTR)) if (name !== "xmlns") props[camel(name)] = unescape(value);
    stack.push({ type: m[2], props, children: [] });
  }
  if (!root) throw new Error("unreadable icon markup");
  return { root: root.props, children: root.children };
}

const drawings = new WeakMap<GlassIconDescriptor, Drawing>();

function draw(icon: GlassIconDescriptor, size: number, rest: SVGProps<SVGSVGElement>) {
  if (icon.kind !== "svg") throw new Error("site icons are SVG descriptors");
  let drawing = drawings.get(icon);
  if (!drawing) drawings.set(icon, (drawing = read(icon.svg)));
  return createElement("svg", { width: size, height: size, ...drawing.root, "aria-hidden": "true", ...rest }, ...drawing.children);
}

export function HomeIcon({ size = 20, filled = false, ...rest }: IconProps) {
  return draw(filled ? lgwHomeFilled : lgwHome, size, rest);
}

export function SearchIcon({ size = 20, ...rest }: IconProps) {
  return draw(lgwSearch, size, rest);
}

export function HeartIcon({ size = 20, filled = false, ...rest }: IconProps) {
  return draw(filled ? lgwHeartFilled : lgwHeart, size, rest);
}

export function LayersIcon({ size = 20, filled = false, ...rest }: IconProps) {
  return draw(filled ? lgwLayersFilled : lgwLayers, size, rest);
}

export function ArrowLeftIcon({ size = 16, ...rest }: IconProps) {
  return draw(lgwArrowLeft, size, rest);
}

export function ArrowRightIcon({ size = 16, ...rest }: IconProps) {
  return draw(lgwArrowRight, size, rest);
}

export function ArrowUpRightIcon({ size = 14, ...rest }: IconProps) {
  return draw(lgwArrowUpRight, size, rest);
}

export function ChevronDownIcon({ size = 14, ...rest }: IconProps) {
  return draw(lgwChevronDown, size, rest);
}

export function ChevronLeftIcon({ size = 14, ...rest }: IconProps) {
  return draw(lgwChevronLeft, size, rest);
}

export function ChevronRightIcon({ size = 14, ...rest }: IconProps) {
  return draw(lgwChevronRight, size, rest);
}

export function GripIcon({ size = 14, ...rest }: IconProps) {
  return draw(lgwGrip, size, rest);
}

export function GitHubIcon({ size = 18, ...rest }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" {...rest}>
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M12 2C6.477 2 2 6.589 2 12.248c0 4.528 2.865 8.37 6.839 9.725.5.095.683-.222.683-.493 0-.243-.009-.887-.014-1.741-2.782.619-3.369-1.375-3.369-1.375-.455-1.183-1.11-1.498-1.11-1.498-.908-.636.069-.623.069-.623 1.003.072 1.531 1.055 1.531 1.055.892 1.566 2.341 1.114 2.91.852.091-.662.349-1.114.635-1.37-2.221-.259-4.555-1.138-4.555-5.064 0-1.118.39-2.033 1.029-2.75-.103-.259-.446-1.301.098-2.712 0 0 .84-.276 2.75 1.051A9.364 9.364 0 0 1 12 6.844c.85.004 1.705.118 2.504.345 1.909-1.327 2.748-1.051 2.748-1.051.545 1.411.202 2.453.1 2.712.64.717 1.028 1.632 1.028 2.75 0 3.936-2.338 4.802-4.566 5.056.359.317.679.942.679 1.899 0 1.371-.012 2.477-.012 2.814 0 .274.18.593.688.492C19.138 20.614 22 16.774 22 12.248 22 6.589 17.523 2 12 2Z"
      />
    </svg>
  );
}

export function StarIcon({ size = 14, filled = false, ...rest }: IconProps) {
  return draw(filled ? lgwStarFilled : lgwStar, size, rest);
}

export function SunIcon({ size = 16, ...rest }: IconProps) {
  return draw(lgwSun, size, rest);
}

export function MoonIcon({ size = 16, ...rest }: IconProps) {
  return draw(lgwMoon, size, rest);
}

export function CopyIcon({ size = 14, ...rest }: IconProps) {
  return draw(lgwCopy, size, rest);
}

export function CheckIcon({ size = 14, ...rest }: IconProps) {
  return draw(lgwCheck, size, rest);
}

export function SlidersIcon({ size = 15, ...rest }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" {...rest}>
      <path
        d="M4 6h16M4 12h16M4 18h16"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      <circle cx="9" cy="6" r="2.25" fill="var(--bg)" stroke="currentColor" strokeWidth="1.6" />
      <circle cx="16" cy="12" r="2.25" fill="var(--bg)" stroke="currentColor" strokeWidth="1.6" />
      <circle cx="11" cy="18" r="2.25" fill="var(--bg)" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  );
}

export function FileTextIcon({ size = 14, ...rest }: IconProps) {
  return draw(lgwFileText, size, rest);
}

export function CloseIcon({ size = 15, ...rest }: IconProps) {
  return draw(lgwClose, size, rest);
}

export function LensMarkIcon({ size = 16, ...rest }: IconProps) {
  return draw(lgwLensMark, size, rest);
}
