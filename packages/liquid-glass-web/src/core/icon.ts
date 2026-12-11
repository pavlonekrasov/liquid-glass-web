// Framework-neutral icons. A `GlassIconDescriptor` is plain data, so the same icon can be rendered by
// React, a Web Component, Vue, Svelte or Angular, serialised into exported code, and rendered on the
// server. Nothing here touches the DOM at import time: `createGlassIconElement` takes the document.
//
// Every SVG goes through one allow-list parser. The output is rebuilt from the parsed tree with every
// attribute and text value escaped, so it holds only allow-listed elements and attributes whatever
// the input was. The string renderer and the DOM builder share that tree, so they emit the same icon.

export type GlassIconDescriptor =
  /** Full `<svg>…</svg>` markup. Sanitised with `sanitizeSvgMarkup` before it's rendered. */
  | { readonly kind: "svg"; readonly svg: string }
  /** One or more path `d` strings, drawn in `currentColor`. */
  | {
      readonly kind: "path";
      readonly d: string | readonly string[];
      /** Default "0 0 24 24". */
      readonly viewBox?: string;
      /** Default "stroke". */
      readonly mode?: "stroke" | "fill";
      /** Default: `--lgw-icon-stroke`, else 1.9 (the site's icon set). */
      readonly strokeWidth?: number;
    }
  /** An image URL (`https:` or a `data:image/…` URL) painted as an alpha mask in `currentColor`. */
  | { readonly kind: "mask"; readonly src: string };

export type GlassIconState = { readonly active: boolean };
export type GlassIconSlot = GlassIconDescriptor | ((state: GlassIconState) => GlassIconDescriptor | null);

export interface GlassIconRenderOptions {
  /** Width and height in px. Inside a component, `--lgw-icon-size` sets the size instead. */
  readonly size?: number;
  /** Prefix for every `id` in the icon, so two copies of one icon (tab bar and loupe ghost) never collide. */
  readonly idScope?: string;
}

/** Largest SVG source `sanitizeSvgMarkup` accepts, in UTF-8 bytes. */
export const GLASS_ICON_MAX_SVG_BYTES = 64 * 1024;

const SVG_NS = "http://www.w3.org/2000/svg";
const XLINK_NS = "http://www.w3.org/1999/xlink";
const DEFAULT_VIEWBOX = "0 0 24 24";
const DEFAULT_STROKE_WIDTH = 1.9;

// ---- Allow-lists (lowercase lookup → SVG's own spelling) -------------------------------------------

const ELEMENTS = new Map(
  [
    "svg",
    "g",
    "path",
    "circle",
    "ellipse",
    "rect",
    "line",
    "polyline",
    "polygon",
    "defs",
    "linearGradient",
    "radialGradient",
    "stop",
    "clipPath",
    "mask",
    "title",
  ].map((n) => [n.toLowerCase(), n]),
);

const ATTRIBUTES = new Map(
  [
    "id",
    "d",
    "x",
    "y",
    "x1",
    "y1",
    "x2",
    "y2",
    "cx",
    "cy",
    "r",
    "rx",
    "ry",
    "fx",
    "fy",
    "fr",
    "width",
    "height",
    "points",
    "pathLength",
    "viewBox",
    "preserveAspectRatio",
    "transform",
    "fill",
    "fill-opacity",
    "fill-rule",
    "stroke",
    "stroke-width",
    "stroke-linecap",
    "stroke-linejoin",
    "stroke-miterlimit",
    "stroke-dasharray",
    "stroke-dashoffset",
    "stroke-opacity",
    "opacity",
    "color",
    "clip-path",
    "clip-rule",
    "mask",
    "vector-effect",
    "shape-rendering",
    "paint-order",
    "display",
    "visibility",
    "offset",
    "stop-color",
    "stop-opacity",
    "gradientUnits",
    "gradientTransform",
    "spreadMethod",
    "clipPathUnits",
    "maskUnits",
    "maskContentUnits",
    "href",
    "xlink:href",
    "xmlns",
    "xmlns:xlink",
    "version",
    "data-lgw-icon-tone",
  ].map((n) => [n.toLowerCase(), n]),
);

const LOCAL_URL = /url\(\s*(['"]?)#([^'")\s]+)\1\s*\)/g;
const ID_VALUE = /^[A-Za-z0-9_.-]+$/;

function attributeValueAllowed(name: string, value: string): boolean {
  if (name === "xmlns") return value === SVG_NS;
  if (name === "xmlns:xlink") return value === XLINK_NS;
  if (name === "data-lgw-icon-tone") return value === "preserve";
  if (name === "id") return ID_VALUE.test(value);
  if (name === "href" || name === "xlink:href") return /^#[A-Za-z0-9_.-]+$/.test(value.trim());
  // Every remaining allowed attribute is geometry or paint. A colon only ever appears in a URL
  // (javascript:, https:, data:), and the only url() a paint may hold points inside the icon.
  if (value.includes(":") || value.includes("\\")) return false;
  if (/url\(/i.test(value) && value.replace(LOCAL_URL, "").match(/url\(/i)) return false;
  return true;
}

// ---- Parsing ------------------------------------------------------------------------------------------

interface SvgElementNode {
  readonly tag: string;
  attrs: [string, string][];
  readonly children: SvgNode[];
}
type SvgNode = SvgElementNode | string;

const TAG = /<(\/?)([A-Za-z][A-Za-z0-9:_-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/y;

const NAMED_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? whole;
  });
}

const escapeText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escapeAttr = (s: string) => escapeText(s).replace(/"/g, "&quot;");

function parseAttributes(source: string): [string, string][] {
  const out: [string, string][] = [];
  const re = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source))) {
    out.push([m[1], decodeEntities(m[2] ?? m[3] ?? m[4] ?? "")]);
  }
  return out;
}

/**
 * Parses SVG markup into a tree of allow-listed elements and attributes. Elements off the list are
 * dropped with everything inside them. Text is kept only inside `<title>`.
 */
function parseSvg(source: string): SvgElementNode | null {
  if (typeof source !== "string" || !source) return null;
  if (new TextEncoder().encode(source).length > GLASS_ICON_MAX_SVG_BYTES) return null;

  type Open = { tagLower: string; node: SvgElementNode | null };
  const stack: Open[] = [];
  let root: SvgElementNode | null = null;
  let done = false;
  let i = 0;

  const keptParent = (): SvgElementNode | null => {
    const top = stack[stack.length - 1];
    return top ? top.node : null;
  };

  const skipTo = (needle: string, from: number) => {
    const end = source.indexOf(needle, from);
    return end < 0 ? source.length : end + needle.length;
  };

  while (i < source.length && !done) {
    const lt = source.indexOf("<", i);
    const textEnd = lt < 0 ? source.length : lt;
    if (textEnd > i) {
      const parent = keptParent();
      if (parent && parent.tag === "title" && stack.every((o) => o.node)) {
        parent.children.push(decodeEntities(source.slice(i, textEnd)));
      }
      i = textEnd;
      continue;
    }

    if (source.startsWith("<!--", i)) {
      i = skipTo("-->", i + 4);
      continue;
    }
    if (source.startsWith("<![CDATA[", i)) {
      i = skipTo("]]>", i + 9);
      continue;
    }
    if (source.startsWith("<?", i)) {
      i = skipTo("?>", i + 2);
      continue;
    }
    if (source.startsWith("<!", i)) {
      // <!DOCTYPE …> may carry an internal subset in brackets: skip it whole.
      let j = i + 2;
      let depth = 0;
      for (; j < source.length; j++) {
        const c = source[j];
        if (c === "[") depth++;
        else if (c === "]") depth = Math.max(0, depth - 1);
        else if (c === ">" && depth === 0) break;
      }
      i = j + 1;
      continue;
    }

    TAG.lastIndex = i;
    const tagMatch = TAG.exec(source);
    if (!tagMatch) {
      // A lone "<" that starts no tag is text.
      i += 1;
      continue;
    }
    i += tagMatch[0].length;
    const [, closing, rawName, rawAttrs] = tagMatch;
    const tagLower = rawName.toLowerCase();

    if (closing) {
      const at = stack.map((o) => o.tagLower).lastIndexOf(tagLower);
      if (at >= 0) {
        stack.length = at;
        if (at === 0) done = true;
      }
      continue;
    }

    const selfClosing = /\/\s*$/.test(rawAttrs);
    const parentKept = stack.length === 0 || stack.every((o) => o.node);
    const canonical = ELEMENTS.get(tagLower);
    let node: SvgElementNode | null = null;

    if (parentKept && canonical && (stack.length > 0 || canonical === "svg")) {
      const attrs: [string, string][] = [];
      for (const [name, value] of parseAttributes(rawAttrs.replace(/\/\s*$/, ""))) {
        const attr = ATTRIBUTES.get(name.toLowerCase());
        if (!attr || attrs.some(([n]) => n === attr)) continue;
        if (!attributeValueAllowed(attr, value)) continue;
        attrs.push([attr, value]);
      }
      node = { tag: canonical, attrs, children: [] };
      const parent = keptParent();
      if (parent) parent.children.push(node);
      else root = node;
    } else if (stack.length === 0) {
      // Anything before the root <svg> that isn't one (a stray <div>, <img>) means this isn't an icon.
      return null;
    }

    if (selfClosing) {
      if (stack.length === 0) done = true;
    } else {
      stack.push({ tagLower, node });
    }
  }

  return root;
}

function serialize(node: SvgNode): string {
  if (typeof node === "string") return escapeText(node);
  const attrs = node.attrs.map(([n, v]) => ` ${n}="${escapeAttr(v)}"`).join("");
  return `<${node.tag}${attrs}>${node.children.map(serialize).join("")}</${node.tag}>`;
}

/**
 * Returns `svg` rebuilt from allow-listed elements (`svg g path circle ellipse rect line polyline
 * polygon defs linearGradient radialGradient stop clipPath mask title`) and presentation attributes.
 * Scripts, styles, `foreignObject`, images, `use`, links, animation, event handlers, non-local
 * `href`s and non-local `url()`s are removed. Returns "" for markup that isn't an SVG or is larger
 * than `GLASS_ICON_MAX_SVG_BYTES`.
 */
export function sanitizeSvgMarkup(svg: string): string {
  const tree = parseSvg(svg);
  return tree ? serialize(tree) : "";
}

// ---- Id scoping -----------------------------------------------------------------------------------

function scopeIds(root: SvgElementNode, scope: string): void {
  const prefix = scope.replace(/[^A-Za-z0-9_-]/g, "_");
  const ids = new Set<string>();
  const walk = (n: SvgElementNode, fn: (el: SvgElementNode) => void) => {
    fn(n);
    for (const c of n.children) if (typeof c !== "string") walk(c, fn);
  };
  walk(root, (el) => {
    for (const [name, value] of el.attrs) if (name === "id") ids.add(value);
  });
  if (ids.size === 0) return;
  const scoped = (id: string) => `${prefix}-${id}`;
  walk(root, (el) => {
    el.attrs = el.attrs.map(([name, value]): [string, string] => {
      if (name === "id") return [name, scoped(value)];
      if (name === "href" || name === "xlink:href") {
        const id = value.trim().slice(1);
        return ids.has(id) ? [name, `#${scoped(id)}`] : [name, value];
      }
      return [name, value.replace(LOCAL_URL, (whole, q: string, id: string) => (ids.has(id) ? `url(${q}#${scoped(id)}${q})` : whole))];
    });
  });
}

// ---- Building an icon tree --------------------------------------------------------------------------

const PATH_DATA = /^[MmZzLlHhVvCcSsQqTtAa0-9eE.,+\-\s]+$/;
const VIEWBOX = /^\s*-?[\d.]+(?:e-?\d+)?(?:[\s,]+-?[\d.]+(?:e-?\d+)?){3}\s*$/i;

function iconSizeAttrs(size: number | undefined): [string, string][] {
  return typeof size === "number" && Number.isFinite(size) && size > 0
    ? [
        ["width", String(size)],
        ["height", String(size)],
      ]
    : [];
}

const A11Y_ATTRS: [string, string][] = [
  ["aria-hidden", "true"],
  ["focusable", "false"],
];

function pathTree(icon: Extract<GlassIconDescriptor, { kind: "path" }>, size: number | undefined): SvgElementNode {
  const ds = (typeof icon.d === "string" ? [icon.d] : Array.isArray(icon.d) ? icon.d : []).filter(
    (d): d is string => typeof d === "string" && d.trim() !== "" && PATH_DATA.test(d),
  );
  const viewBox = typeof icon.viewBox === "string" && VIEWBOX.test(icon.viewBox) ? icon.viewBox.trim() : DEFAULT_VIEWBOX;
  const attrs: [string, string][] = [
    ["class", "lgw-icon"],
    ["viewBox", viewBox],
  ];
  if (icon.mode === "fill") {
    attrs.push(["fill", "currentColor"]);
  } else {
    const explicit = typeof icon.strokeWidth === "number" && Number.isFinite(icon.strokeWidth) && icon.strokeWidth > 0;
    attrs.push(
      ["fill", "none"],
      ["stroke", "currentColor"],
      ["stroke-width", String(explicit ? icon.strokeWidth : DEFAULT_STROKE_WIDTH)],
      ["stroke-linecap", "round"],
      ["stroke-linejoin", "round"],
    );
    // Marks the stroke width as the default, so `--lgw-icon-stroke` may override it (styles.css).
    if (!explicit) attrs.push(["data-lgw-icon-stroke", ""]);
  }
  attrs.push(...iconSizeAttrs(size), ...A11Y_ATTRS);
  return { tag: "svg", attrs, children: ds.map((d) => ({ tag: "path", attrs: [["d", d]], children: [] })) };
}

function svgTree(icon: Extract<GlassIconDescriptor, { kind: "svg" }>, opts: GlassIconRenderOptions): SvgElementNode | null {
  const root = parseSvg(icon.svg);
  if (!root) return null;
  if (opts.idScope) scopeIds(root, opts.idScope);
  const own = root.attrs;
  const get = (n: string) => own.find(([k]) => k === n)?.[1];
  const attrs: [string, string][] = [];
  const w = Number(get("width"));
  const h = Number(get("height"));
  if (get("viewBox") === undefined && w > 0 && h > 0) attrs.push(["viewBox", `0 0 ${w} ${h}`]);
  attrs.push(...own.filter(([k]) => k !== "width" && k !== "height"));
  if (get("fill") === undefined && get("data-lgw-icon-tone") !== "preserve") attrs.push(["fill", "currentColor"]);
  attrs.push(["class", "lgw-icon"]);
  const sized = iconSizeAttrs(opts.size);
  if (sized.length) attrs.push(...sized);
  else {
    if (get("width") !== undefined) attrs.push(["width", get("width")!]);
    if (get("height") !== undefined) attrs.push(["height", get("height")!]);
  }
  attrs.push(...A11Y_ATTRS);
  root.attrs = attrs;
  return root;
}

const SAFE_MASK_SRC = /^(data:image\/(png|jpeg|gif|webp|avif|svg\+xml)[;,]|https:\/\/)/i;

/** `https:` URLs and `data:image/…` URLs only, with nothing that could end a quoted CSS `url("…")`. */
export function isSafeGlassIconMaskSrc(src: unknown): src is string {
  return typeof src === "string" && SAFE_MASK_SRC.test(src) && !/["'\\\s()<>]/.test(src);
}

/** The inline style of a `kind: "mask"` icon: alpha only, never luminance (W1), prefixed and standard (W2). */
function maskStyle(src: string, size: number | undefined): [string, string][] {
  const mask = `url("${src}") center / contain no-repeat`;
  const style: [string, string][] = [
    ["-webkit-mask", mask],
    ["mask", mask],
    ["-webkit-mask-source-type", "alpha"],
    ["mask-mode", "alpha"],
    ["background-color", "currentColor"],
    ["display", "inline-block"],
  ];
  if (typeof size === "number" && Number.isFinite(size) && size > 0) style.push(["width", `${size}px`], ["height", `${size}px`]);
  return style;
}

/** True for a well-formed `GlassIconDescriptor` (and false for React elements, arrays, strings). */
export function isGlassIconDescriptor(value: unknown): value is GlassIconDescriptor {
  if (typeof value !== "object" || value === null || Array.isArray(value) || "$$typeof" in value) return false;
  const v = value as Record<string, unknown>;
  switch (v.kind) {
    case "svg":
      return typeof v.svg === "string";
    case "path":
      return typeof v.d === "string" || (Array.isArray(v.d) && v.d.every((d) => typeof d === "string"));
    case "mask":
      return typeof v.src === "string";
    default:
      return false;
  }
}

/** Resolves a slot (a descriptor, or a function of the control's state) to a descriptor or null. */
export function resolveGlassIconSlot(slot: GlassIconSlot | null | undefined, state: GlassIconState): GlassIconDescriptor | null {
  const value = typeof slot === "function" ? slot(state) : slot;
  return isGlassIconDescriptor(value) ? value : null;
}

/**
 * Renders an icon as markup: an `<svg class="lgw-icon">` for `svg` and `path` icons, a masked
 * `<span class="lgw-icon lgw-icon--mask">` for `mask` icons, or "" when there's nothing safe to draw.
 * Icons are `aria-hidden`: the control they sit in carries the accessible name.
 */
export function renderGlassIconToString(icon: GlassIconDescriptor, opts: GlassIconRenderOptions = {}): string {
  if (!isGlassIconDescriptor(icon)) return "";
  if (icon.kind === "mask") {
    if (!isSafeGlassIconMaskSrc(icon.src)) return "";
    const style = maskStyle(icon.src, opts.size)
      .map(([p, v]) => `${p}:${v}`)
      .join(";");
    return `<span class="lgw-icon lgw-icon--mask" aria-hidden="true" style="${escapeAttr(style)}"></span>`;
  }
  const tree = icon.kind === "path" ? pathTree(icon, opts.size) : svgTree(icon, opts);
  return tree ? serialize(tree) : "";
}

/** The same icon as `renderGlassIconToString`, built as DOM nodes in `doc`. Returns null when there's nothing safe to draw. */
export function createGlassIconElement(doc: Document, icon: GlassIconDescriptor, opts: GlassIconRenderOptions = {}): Element | null {
  if (!isGlassIconDescriptor(icon)) return null;
  if (icon.kind === "mask") {
    if (!isSafeGlassIconMaskSrc(icon.src)) return null;
    const span = doc.createElement("span");
    span.setAttribute("class", "lgw-icon lgw-icon--mask");
    span.setAttribute("aria-hidden", "true");
    for (const [p, v] of maskStyle(icon.src, opts.size)) span.style.setProperty(p, v);
    return span;
  }
  const tree = icon.kind === "path" ? pathTree(icon, opts.size) : svgTree(icon, opts);
  if (!tree) return null;
  const build = (node: SvgElementNode): Element => {
    const el = doc.createElementNS(SVG_NS, node.tag);
    for (const [name, value] of node.attrs) {
      if (name === "xmlns" || name === "xmlns:xlink") continue;
      if (name === "xlink:href") el.setAttributeNS(XLINK_NS, name, value);
      else el.setAttribute(name, value);
    }
    for (const child of node.children) {
      el.appendChild(typeof child === "string" ? doc.createTextNode(child) : build(child));
    }
    return el;
  };
  return build(tree);
}
