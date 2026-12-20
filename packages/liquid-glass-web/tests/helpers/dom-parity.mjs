// Reusable G-F2 DOM-parity normaliser and harness (Phase F-2.1; reused by F-2.2–F-2.5, F-3, F-4).
//
// Normalises ONLY what the G-F2 contract permits:
//   1. Sort attributes alphabetically per element (and normalise CSS declaration whitespace in style,
//      boolean empty-attribute representation, and SVG self-closing tags).
//   2. Scope-strip React `useId` ids and the element/controller's own generated ids to stable tokens
//      (`__id_1__`, `__id_2__`, ...) in encounter order, leaving user-supplied ids (e.g. `nav`) intact.
//   3. Collapse inter-tag and text whitespace.
// Nothing else: every tag, class, `data-*` and ARIA attribute is compared verbatim.

import assert from "node:assert/strict";

const VOID_HTML_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

const BOOLEAN_ATTRS = new Set([
  "checked",
  "disabled",
  "drawable",
  "hidden",
  "inert",
  "layoutsubtree",
  "multiple",
  "readonly",
  "required",
  "selected",
]);

const ID_BEARING_ATTRS = new Set([
  "aria-controls",
  "aria-describedby",
  "aria-labelledby",
  "data-lgw-container",
  "filter",
  "for",
  "href",
  "id",
  "mask",
  "style",
  "xlink:href",
]);

// Generated ids that vary per render/runtime:
// - React 19 useId: `_R_0_`, `_R_q_`, `_R_1a2b_`
// - React 18 useId: `:r0:`, `:R1a:`
// - Sanitized React useId inside prefixed ids (e.g. `lgw-union-mask-r0`, `lgw-union-mask-_R_q_`)
// - Controller / element auto-generated ids: `lgwc1`, `lgws2`, `lgwel3`, `lgw-el-4`
const GENERATED_ID_RE =
  /(?:_R_[0-9a-zA-Z_-]+_|:[rR][0-9a-zA-Z]+:|(?<=(?:^|lgw-(?:union-mask|union-disp|filter|mask|clip|icon)-))(?:lgwc\d+|lgws\d+|lgwel\d+|lgw-el-\d+|[rR]\d+[0-9a-zA-Z]*)(?=$|[\s"')]))/g;

function normalizeStyleAttr(raw) {
  const parts = raw
    .split(";")
    .map((decl) => decl.trim())
    .filter(Boolean)
    .map((decl) => {
      const idx = decl.indexOf(":");
      if (idx < 0) return decl;
      const prop = decl.slice(0, idx).trim().toLowerCase();
      const val = decl
        .slice(idx + 1)
        .trim()
        .replace(/\s+/g, " ");
      return `${prop}:${val}`;
    })
    .sort((a, b) => a.localeCompare(b));
  return parts.join(";");
}

function parseAttributes(rawAttrs) {
  const attrs = [];
  const re = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = re.exec(rawAttrs)) !== null) {
    const name = m[1];
    const hasValue = m[2] !== undefined || m[3] !== undefined || m[4] !== undefined;
    const value = m[2] ?? m[3] ?? m[4] ?? "";
    attrs.push({ name, value, hasValue });
  }
  return attrs;
}

/**
 * Normalises an HTML string for G-F2 DOM parity comparison against React SSR markup.
 * Sorts attributes, normalises generated ids to stable tokens, and collapses whitespace.
 */
export function normalizeParityHtml(html) {
  const idMap = new Map();
  let nextId = 1;
  const scopeId = (token) => {
    let mapped = idMap.get(token);
    if (!mapped) {
      mapped = `__id_${nextId++}__`;
      idMap.set(token, mapped);
    }
    return mapped;
  };
  const scrubIds = (value) => value.replace(GENERATED_ID_RE, (match) => scopeId(match));

  // Strip HTML comments (React SSR hydration markers like <!-- -->).
  const cleaned = String(html).replace(/<!--[\s\S]*?-->/g, "");
  const tokenRe = /<(\/)?([a-zA-Z][a-zA-Z0-9:-]*)((?:\s+[^<>]*?)?)\s*(\/)?>|([^<]+)/g;
  const out = [];
  let match;
  while ((match = tokenRe.exec(cleaned)) !== null) {
    const [, closing, rawTag, rawAttrs, selfClosing, text] = match;
    if (text !== undefined) {
      const collapsed = text.replace(/\s+/g, " ");
      if (collapsed.trim().length > 0) out.push(collapsed.trim());
      continue;
    }
    const tag = rawTag.toLowerCase();
    if (closing) {
      if (!VOID_HTML_TAGS.has(tag)) out.push(`</${tag}>`);
      continue;
    }
    const parsed = parseAttributes(rawAttrs ?? "");
    const normalized = [];
    for (const attr of parsed) {
      const name = attr.name;
      const lower = name.toLowerCase();
      let val = attr.value;
      if (lower === "class") {
        val = val.trim().replace(/\s+/g, " ");
      } else if (lower === "style") {
        val = normalizeStyleAttr(val);
        if (!val) continue;
      }
      if (ID_BEARING_ATTRS.has(lower)) {
        val = scrubIds(val);
      }
      if (BOOLEAN_ATTRS.has(lower) && (!attr.hasValue || val === "" || val.toLowerCase() === lower)) {
        normalized.push({ name, serialized: `${name}=""` });
      } else {
        normalized.push({ name, serialized: `${name}="${val}"` });
      }
    }
    normalized.sort((a, b) => a.name.localeCompare(b.name));
    const attrStr = normalized.length ? ` ${normalized.map((a) => a.serialized).join(" ")}` : "";
    if (VOID_HTML_TAGS.has(tag)) {
      out.push(`<${tag}${attrStr}>`);
    } else if (selfClosing) {
      out.push(`<${tag}${attrStr}></${tag}>`);
    } else {
      out.push(`<${tag}${attrStr}>`);
    }
  }
  return out.join("");
}

/**
 * Explicit helper for composed multi-element trees only: unwraps transparent custom-element host
 * wrappers (after callers verify those hosts are `display: contents` wrappers) without altering
 * `normalizeParityHtml` itself.
 */
export function unwrapTransparentHosts(html, hostTags) {
  const escaped = hostTags.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  if (!escaped) return html;
  const openRe = new RegExp(`<(${escaped})(?:\\s+[^<>]*?)?>`, "gi");
  const closeRe = new RegExp(`</(${escaped})>`, "gi");
  return String(html).replace(openRe, "").replace(closeRe, "");
}

/**
 * Asserts G-F2 DOM parity between an element/framework's rendered HTML and React's SSR markup.
 */
export function assertDomParity(actualHtml, reactHtml, label = "DOM parity") {
  const actual = normalizeParityHtml(actualHtml);
  const expected = normalizeParityHtml(reactHtml);
  assert.equal(actual, expected, `${label}\n  actual:   ${actual}\n  expected: ${expected}`);
  return { actual, expected };
}
