import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToString } from "react-dom/server";
import ts from "typescript";

import { renderSsrMatrix } from "./helpers/ssr-matrix.mjs";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const distCjs = path.join(pkgRoot, "dist/index.cjs");
const built = existsSync(distCjs);
const skip = built ? false : "dist/ not built yet; run pnpm build:pkg first";
const lib = built ? createRequire(import.meta.url)(distCjs) : {};
const h = React.createElement;

const GRADIENT = `<svg viewBox="0 0 24 24"><defs><linearGradient id="g"><stop offset="0" stop-color="#f00"/><stop offset="1" stop-color="#00f"/></linearGradient></defs><rect width="24" height="24" fill="url(#g)"/><script>alert(1)</script></svg>`;
const HOME = { kind: "path", d: "M3 11 12 3l9 8v10H3z" };
const HOME_FILLED = { kind: "path", d: "M3 11 12 3l9 8v10H3z", mode: "fill" };

const stage = (...children) =>
  renderToString(h(lib.GlassStage, { variant: "regular" }, h(lib.GlassStage.Chrome, null, ...children)));

test("components render byte-identical SSR markup to 2.1.0 when given 2.1.0's icon forms", { skip }, () => {
  const expected = JSON.parse(readFileSync(path.join(pkgRoot, "tests/fixtures/ssr-2.1.0.json"), "utf8"));
  const actual = renderSsrMatrix(lib);
  assert.deepEqual(Object.keys(actual), Object.keys(expected));
  for (const key of Object.keys(expected)) assert.equal(actual[key], expected[key], key);
});

test("tab icons take descriptors, with sanitised markup and ids scoped per tab bar", { skip }, () => {
  const html = stage(
    h(lib.GlassTabBar, {
      items: [
        { id: "a", label: "A", icon: { kind: "svg", svg: GRADIENT } },
        { id: "b", label: "B", icon: (active) => (active ? HOME_FILLED : HOME) },
      ],
      value: "a",
      onChange: () => {},
    }),
  );
  assert.doesNotMatch(html, /<script|alert/);
  // The bar and its loupe ghost each hold a copy of the icon, under their own id scope.
  const ids = [...html.matchAll(/\sid="([^"]+-g)"/g)].map((m) => m[1]);
  assert.equal(ids.length, 2, html);
  assert.notEqual(ids[0], ids[1]);
  assert.match(ids[1], /-ghost-g$/);
  for (const id of ids) {
    assert.equal(html.split(`fill="url(#${id})"`).length - 1, 1, `exactly one reference to ${id}`);
    assert.doesNotMatch(id, /[«»:]/, "useId() punctuation is folded out of the id");
  }
  assert.match(html, /<span class="lgw-tab__icon" aria-hidden="true"><svg [^>]*class="lgw-icon"/);
  assert.match(html, /fill="none" stroke="currentColor"[^>]*data-lgw-icon-stroke/, "inactive tab draws the stroked glyph");
});

test("activeIcon replaces icon on the active tab only, and an activeIcon alone still gets an icon box", { skip }, () => {
  const items = [
    { id: "a", label: "A", icon: HOME, activeIcon: HOME_FILLED },
    { id: "b", label: "B", icon: HOME, activeIcon: HOME_FILLED },
    { id: "c", label: "C", activeIcon: HOME_FILLED },
  ];
  const html = stage(h(lib.GlassTabBar, { items, value: "b", onChange: () => {} }));
  const tabs = html.split('role="tab"').slice(1);
  assert.equal(tabs.length, 3);
  assert.match(tabs[0], /fill="none" stroke="currentColor"/);
  assert.match(tabs[1], /fill="currentColor"/);
  assert.doesNotMatch(tabs[1], /stroke="currentColor"/);
  assert.match(tabs[2], /<span class="lgw-tab__icon" aria-hidden="true"><\/span>/, "inactive tab with only activeIcon keeps an empty box");
});

test("orb icon renders in an aria-hidden box, and children still win over it", { skip }, () => {
  const withIcon = stage(h(lib.GlassOrb, { icon: HOME, "aria-label": "Home" }));
  assert.match(withIcon, /<span class="lgw-orb__icon" aria-hidden="true"><svg [^>]*class="lgw-icon"/);
  assert.match(withIcon, /aria-label="Home"/);
  const childrenWin = stage(h(lib.GlassOrb, { icon: HOME, "aria-label": "Home" }, "S"));
  assert.doesNotMatch(childrenWin, /lgw-orb__icon/);
  assert.match(childrenWin, />S<\/button>/);
});

test("button leading and trailing icons, and the square icon-only button", { skip }, () => {
  const both = stage(h(lib.GlassButton, { leadingIcon: HOME, trailingIcon: { kind: "svg", svg: GRADIENT } }, "Go"));
  assert.match(both, /class="lgw-glass-surface lgw-button lgw-button--md lgw-button--has-icon"/);
  const order = [...both.matchAll(/lgw-button__icon--(leading|trailing)|>Go</g)].map((m) => m[1] ?? "label");
  assert.deepEqual(order, ["leading", "label", "trailing"]);
  assert.doesNotMatch(both, /<script/);

  const iconOnly = stage(h(lib.GlassButton, { iconOnly: true, leadingIcon: HOME, trailingIcon: HOME, "aria-label": "Home", size: "lg" }));
  assert.match(iconOnly, /lgw-button--lg lgw-button--has-icon lgw-button--icon-only/);
  assert.equal((iconOnly.match(/lgw-button__icon--/g) ?? []).length, 1, "icon-only shows one icon");
  assert.doesNotMatch(iconOnly, /icononly=/i, "iconOnly never reaches the DOM");
});

test("switch glyphs replace the built-in markers only when given", { skip }, () => {
  const plain = stage(h(lib.GlassSwitch, { checked: true, onCheckedChange: () => {} }));
  assert.equal((plain.match(/lgw-switch__marker-on/g) ?? []).length, 2, "track and loupe ghost");
  assert.match(plain, /lgw-switch__marker-off/);
  assert.doesNotMatch(plain, /lgw-switch__glyph/);

  const glyphs = stage(h(lib.GlassSwitch, { checked: false, onCheckedChange: () => {}, onIcon: HOME, offIcon: HOME_FILLED }));
  assert.doesNotMatch(glyphs, /lgw-switch__marker-(on|off)/);
  assert.equal((glyphs.match(/<span class="lgw-switch__glyph lgw-switch__glyph--on"><svg /g) ?? []).length, 2, "track and loupe ghost");
  assert.match(glyphs, /<span class="lgw-switch__glyph lgw-switch__glyph--off"><svg /);

  const onlyOn = stage(h(lib.GlassSwitch, { checked: false, onCheckedChange: () => {}, onIcon: HOME }));
  assert.match(onlyOn, /lgw-switch__glyph--on/);
  assert.match(onlyOn, /lgw-switch__marker-off/);
});

test("slider icons sit outside the slider, decorative or as named buttons", { skip }, () => {
  const deco = stage(h(lib.GlassSlider, { value: 0.5, onValueChange: () => {}, minIcon: HOME, maxIcon: HOME_FILLED, className: "x", style: { margin: 3 } }));
  assert.match(deco, /<div class="lgw-slider-control x" style="margin:3px"><span class="lgw-slider__icon lgw-slider__icon--min" aria-hidden="true"><svg /);
  assert.match(deco, /aria-valuetext="50%" class="lgw-slider">/, "the slider itself keeps a bare class and no style");
  assert.match(deco, /<\/div><span class="lgw-slider__icon lgw-slider__icon--max" aria-hidden="true"><svg /);
  assert.doesNotMatch(deco, /<button/);

  const buttons = stage(
    h(lib.GlassSlider, {
      value: 0.5,
      onValueChange: () => {},
      "aria-label": "Volume",
      minIcon: HOME,
      maxIcon: HOME,
      onMinIconClick: () => {},
      onMaxIconClick: () => {},
      maxIconLabel: "Loudest",
    }),
  );
  assert.match(buttons, /<button type="button" class="lgw-slider__icon lgw-slider__icon--min" aria-label="Minimum Volume">/);
  assert.match(buttons, /<button type="button" class="lgw-slider__icon lgw-slider__icon--max" aria-label="Loudest">/);
  assert.match(buttons, /<span class="lgw-slider__icon-glyph" aria-hidden="true"><svg /);
});

// ---- Types: every pre-2.2 form still compiles; an icon-only control without a name doesn't. ----

function typeErrors(code) {
  const file = path.join(pkgRoot, "__virtual_icon_slot_types__", "check.tsx");
  const options = {
    target: ts.ScriptTarget.ES2022,
    lib: ["lib.es2022.d.ts", "lib.dom.d.ts"],
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.ReactJSX,
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    baseUrl: pkgRoot,
    paths: { "@pavlonekrasov/liquid-glass-web": ["./dist/index.d.ts"] },
  };
  const base = ts.createCompilerHost(options);
  const host = {
    ...base,
    fileExists: (f) => path.resolve(f) === file || base.fileExists(f),
    readFile: (f) => (path.resolve(f) === file ? code : base.readFile(f)),
    getSourceFile: (f, v, onError, create) =>
      path.resolve(f) === file ? ts.createSourceFile(f, code, v) : base.getSourceFile(f, v, onError, create),
  };
  const program = ts.createProgram([file], options, host);
  return ts
    .getPreEmitDiagnostics(program)
    .filter((d) => d.file && path.resolve(d.file.fileName) === file)
    .map((d) => `${d.file.getLineAndCharacterOfPosition(d.start).line + 1}: ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`);
}

test("pre-2.2 code still type-checks, and unnamed icon-only controls don't", { skip }, () => {
  const errors = typeErrors(`
import type { ComponentProps } from "react";
import {
  GlassButton, GlassOrb, GlassSlider, GlassSwitch, GlassTabBar,
  type GlassButtonProps, type GlassIconDescriptor, type GlassOrbProps, type GlassTabItem,
} from "@pavlonekrasov/liquid-glass-web";

// 2.1.0 forms
const items: GlassTabItem[] = [
  { id: "a", label: "A", icon: <svg /> },
  { id: "b", label: "B", icon: (active: boolean) => (active ? <b /> : <i />) },
  { id: "c", label: "C" },
];
export const tabs = <GlassTabBar items={items} value="a" onChange={() => {}} />;
export const orbNoName = <GlassOrb>S</GlassOrb>;
export const orbNamed = <GlassOrb aria-label="Search" merged size="md">S</GlassOrb>;
export const button = <GlassButton size="sm" onClick={() => {}}>Go</GlassButton>;
export function OrbWrapper(props: GlassOrbProps) { return <GlassOrb {...props} />; }
export function ButtonWrapper(props: GlassButtonProps) { return <GlassButton {...props} />; }
export const orbProps: ComponentProps<typeof GlassOrb> = { "aria-label": "x", children: "S" };
export const buttonProps: ComponentProps<typeof GlassButton> = { children: "Go", size: "lg" };

// 2.2 forms
const home: GlassIconDescriptor = { kind: "path", d: "M0 0h24" };
const newItems: GlassTabItem[] = [
  { id: "d", label: "D", icon: home, activeIcon: { kind: "path", d: "M0 0h24", mode: "fill" } },
  { id: "e", label: "E", icon: (active) => (active ? home : <i />) },
  { id: "f", label: "F", icon: { kind: "svg", svg: "<svg/>" } },
];
export const newTabs = <GlassTabBar items={newItems} value="d" onChange={() => {}} />;
export const orbIcon = <GlassOrb icon={home} aria-label="Home" />;
export const orbIconLabelledBy = <GlassOrb icon={<svg />} aria-labelledby="h" />;
export const leading = <GlassButton leadingIcon={home} trailingIcon={<svg />}>Go</GlassButton>;
export const iconOnly = <GlassButton iconOnly leadingIcon={home} aria-label="Home" />;
export const slider = <GlassSlider value={0.5} onValueChange={() => {}} minIcon={home} maxIcon={<svg />} onMaxIconClick={() => {}} />;
export const sw = <GlassSwitch checked onCheckedChange={() => {}} onIcon={home} offIcon={<svg />} />;

// Must not compile
// @ts-expect-error an orb drawn from an icon needs an accessible name
export const orbIconNoName = <GlassOrb icon={home} />;
// @ts-expect-error an icon-only button needs an accessible name
export const iconOnlyNoName = <GlassButton iconOnly leadingIcon={home} />;
// @ts-expect-error descriptors need their fields
export const badItem: GlassTabItem = { id: "x", label: "X", icon: { kind: "path" } };
`);
  assert.deepEqual(errors, []);
});
