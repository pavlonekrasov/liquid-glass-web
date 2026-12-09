import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { register } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { allResolvedToDist, compileSnippetsAgainstDist, jsxParseErrors } from "./helpers/compile-snippets.mjs";

// The docs workbench (DialKit panel on every component page) exports code people paste into their own
// projects. These checks fail when an exported snippet doesn't compile under strict TypeScript against the
// built package, references an icon it never imports or defines, or drops icons the live preview shows.

register(pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "helpers/web-src-loader.mjs")));

// The docs workbench (apps/web/src/components/studies/) is private and gitignored. The icon catalog and the /lab
// picker are public, so their checks always run; the export checks skip in a public checkout.
const exportModule = new URL("../../../apps/web/src/components/studies/componentExport.ts", import.meta.url);
const hasDocsUi = existsSync(exportModule);
const skipExport = hasDocsUi ? false : "private docs UI (apps/web/src/components/studies) not in this checkout";
const { createDefaultComponentLabState, generateComponentCode } = hasDocsUi ? await import(exportModule.href) : {};
const { PACKAGE_NAME } = await import("../../../apps/web/src/lib/labExport.ts");

const SLUGS = [
  "glass-stage",
  "glass-container",
  "glass-surface",
  "glass-tab-bar",
  "glass-orb",
  "glass-button",
  "glass-switch",
  "glass-slider",
  "glass-scroll-edge",
];

const catalog = await import("../../../apps/web/src/lib/iconCatalog.ts");
const Icons = await import("../../../apps/web/src/components/Icons.tsx");
const { createElement } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");

test("every catalog icon draws exactly what its Icons.tsx component draws, filled and unfilled", () => {
  assert.ok(catalog.ICON_CATALOG.length >= 18, "catalog lost icons");
  for (const icon of catalog.ICON_CATALOG) {
    const Component = Icons[icon.component];
    assert.equal(typeof Component, "function", `${icon.component} is not exported by Icons.tsx`);
    const fillable = catalog.isFillable(icon);
    for (const filled of fillable ? [false, true] : [false]) {
      for (const size of [undefined, 17]) {
        const props = { ...(size === undefined ? {} : { size }), ...(fillable ? { filled } : {}) };
        assert.equal(
          catalog.iconSvgMarkup(icon, { size, filled }),
          renderToStaticMarkup(createElement(Component, props)),
          `${icon.id} filled=${filled} size=${size ?? "default"}`,
        );
      }
    }
  }
});

test("uploads and none render through the package: masks are alpha, prefixed and standard; unsafe draws nothing", async () => {
  const { renderGlassIconToString } = await import("../src/core/icon.ts");
  const png = "data:image/png;base64,iVBORw0KGgo=";
  const mask = renderGlassIconToString(catalog.iconDescriptor({ kind: "mask", src: png }));
  assert.match(mask, /^<span class="lgw-icon lgw-icon--mask" aria-hidden="true"/);
  assert.match(mask, /-webkit-mask:url\(&quot;data:image\/png/);
  assert.match(mask, /;mask:url\(/);
  assert.match(mask, /mask-mode:alpha/);
  assert.equal(renderGlassIconToString({ kind: "mask", src: "javascript:alert(1)" }), "");
  assert.equal(catalog.iconDescriptor({ kind: "none" }), null);
});

test("DialKit image values map back to icons; unsafe uploads never become icons", () => {
  const search = { kind: "catalog", id: "search" };
  const home = catalog.catalogIcon("home");
  assert.deepEqual(catalog.resolveIconChoice(catalog.iconThumbnailUrl(home), search), { kind: "catalog", id: "home" });
  assert.deepEqual(catalog.resolveIconChoice(undefined, search), search);
  const png = "data:image/png;base64,iVBORw0KGgo=";
  assert.deepEqual(catalog.resolveIconChoice(png, search), { kind: "mask", src: png });
  for (const bad of [
    "javascript:alert(1)",
    "http://example.com/a.svg",
    "data:text/html;base64,PHNjcmlwdD4=",
    'data:image/svg+xml,"),url(https://evil.test/x',
    "data:image/png;base64,AAA) ; background:red",
  ]) {
    assert.deepEqual(catalog.resolveIconChoice(bad, search), search, bad);
  }
  assert.equal(new Set(catalog.ICON_IMAGE_OPTIONS.map((o) => o.value)).size, catalog.ICON_CATALOG.length);
});

const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const bigPng = `data:image/png;base64,${"A".repeat(70 * 1024)}`;
const svgUpload = {
  kind: "svg",
  svg: '<svg viewBox="0 0 24 24"><title>Mine `x` ${y}</title><path d="M4 12l5 5L20 6"></path></svg>',
};

/** Every icon slot filled each way the workbench can fill it. */
function iconVariants() {
  const base = createDefaultComponentLabState(false);
  const all = catalog.ICON_CATALOG.map((i) => ({ kind: "catalog", id: i.id }));
  const icons = (patch) => ({ ...base, icons: { ...base.icons, ...patch } });
  return [
    ["default", base],
    ["every-icon", icons({ tabs: base.icons.tabs.map((t, i) => ({ ...t, icon: all[(i * 5) % all.length] })), orbIcon: all[3] })],
    [
      "uploads",
      icons({
        tabs: base.icons.tabs.map((t, i) => ({ ...t, icon: i % 2 ? { kind: "mask", src: png } : svgUpload })),
        orbIcon: { kind: "mask", src: bigPng },
        leadingIcon: svgUpload,
        trailingIcon: { kind: "mask", src: png },
        minIcon: svgUpload,
        maxIcon: { kind: "mask", src: png },
        switchLabels: true,
        onIcon: svgUpload,
        offIcon: { kind: "mask", src: png },
      }),
    ],
    ["labels", icons({ tabs: base.icons.tabs.map((t) => ({ ...t, label: `${t.label} "quoted" \\ ${"`"}` })), orbLabel: 'Find "it"' })],
    ["no-fill", icons({ fillActiveIcons: false })],
    ["text-only", { ...base, tabSize: "text" }],
    ["icons-size", { ...base, tabSize: "icons" }],
    ["button-icons", icons({ leadingIcon: { kind: "catalog", id: "check" }, trailingIcon: { kind: "catalog", id: "arrow-right" } })],
    ["icon-only", icons({ leadingIcon: { kind: "catalog", id: "close" }, iconOnly: true, buttonLabel: 'Close "now"' })],
    ["icon-only-trailing", { ...icons({ trailingIcon: { kind: "catalog", id: "copy" }, iconOnly: true, buttonLabel: "" }), buttonSize: "lg" }],
    ["slider-icons", icons({ minIcon: { kind: "catalog", id: "moon" }, maxIcon: { kind: "catalog", id: "sun" } })],
    ["switch-labels", icons({ switchLabels: true })],
    ["sized", icons({ size: 24, stroke: 2.2, minIcon: { kind: "catalog", id: "sun" }, leadingIcon: { kind: "catalog", id: "star" }, switchLabels: true })],
    ["small-button", { ...icons({ leadingIcon: { kind: "catalog", id: "check" }, size: 17 }), buttonSize: "sm" }],
  ];
}

test("every snippet x icon combo type-checks against the built dist/, and its JSX parses (100%)", { skip: skipExport }, () => {
  const snippets = [];
  for (const [name, state] of iconVariants()) {
    for (const slug of SLUGS) {
      snippets.push([`${name}-${slug}`, generateComponentCode(slug, state, state.tintColor, "tsx")]);
      assert.deepEqual(jsxParseErrors(`${name}-${slug}`, generateComponentCode(slug, state, state.tintColor, "jsx")), [], `${name}-${slug}.jsx`);
    }
  }
  const { errors, resolved } = compileSnippetsAgainstDist(snippets);
  const failed = Object.entries(errors).filter(([, e]) => e.length);
  assert.deepEqual(failed, [], `${snippets.length - failed.length}/${snippets.length} snippets compile`);
  assert.ok(allResolvedToDist(resolved), JSON.stringify(resolved));
});

const ICONS_IMPORT = new RegExp(`^import \\{ ([\\w, ]+) \\} from "${PACKAGE_NAME.replace("/", "\\/")}\\/icons";$`, "m");
const imported = (code) => (code.match(ICONS_IMPORT)?.[1] ?? "").split(", ").filter(Boolean);

test("exports import exactly the pack icons the preview shows; the fusion dock keeps its tab icons", { skip: skipExport }, () => {
  const state = createDefaultComponentLabState(false);
  const tabBar = generateComponentCode("glass-tab-bar", state, state.tintColor, "tsx");
  assert.deepEqual(imported(tabBar), ["lgwHeart", "lgwHeartFilled", "lgwHome", "lgwHomeFilled", "lgwLayers", "lgwLayersFilled", "lgwSearch"]);
  assert.ok(tabBar.includes(`{ id: "home", label: "Home", icon: lgwHome, activeIcon: lgwHomeFilled },`));
  assert.ok(tabBar.includes(`{ id: "search", label: "Search", icon: lgwSearch },`));
  assert.doesNotMatch(tabBar, /function \w+Icon|<svg|MaskIcon/, "icons come from the pack, not inline components");
  assert.doesNotMatch(tabBar, /--lgw-icon-size/, "the workbench draws tab icons at the package's 17 px");

  const fusion = generateComponentCode("glass-container", state, state.tintColor, "tsx");
  assert.deepEqual(imported(fusion), ["lgwHeart", "lgwHeartFilled", "lgwHome", "lgwHomeFilled", "lgwSearch"], "3 tabs + the orb");
  assert.ok(fusion.includes(`icon: lgwHome, activeIcon: lgwHomeFilled`), "fusion dock tabs lost their icons");
  assert.match(fusion, /<GlassOrb[\s\S]*?icon=\{lgwSearch\}[\s\S]*?style=\{\{ "--lgw-icon-size": "18px" \} as CSSProperties\}[\s\S]*?\/>/, "the orb draws at the preview's 18 px");

  const swapped = { ...state, icons: { ...state.icons, orbIcon: { kind: "catalog", id: "heart" }, orbLabel: "Favourites" } };
  const orb = generateComponentCode("glass-orb", swapped, state.tintColor, "tsx");
  assert.deepEqual(imported(orb), ["lgwHeart"]);
  assert.match(orb, /icon=\{lgwHeart\}/);
  assert.match(orb, /aria-label=\{"Favourites"\}/);

  for (const slug of ["glass-button", "glass-switch", "glass-slider"]) {
    const code = generateComponentCode(slug, state, state.tintColor, "tsx");
    assert.doesNotMatch(code, /\/icons"|Icon=\{|customIcon/, `${slug}: no icons by default (switch labels off, decision § 5.2)`);
  }
  for (const slug of SLUGS) {
    assert.doesNotMatch(generateComponentCode(slug, state, state.tintColor, "tsx"), /PageContent/, slug);
  }
});

test("button, slider and switch exports carry their icons; icon-only buttons are named", { skip: skipExport }, () => {
  const v = Object.fromEntries(iconVariants());
  const button = generateComponentCode("glass-button", v["button-icons"], "#0e121c", "tsx");
  assert.match(button, /leadingIcon=\{lgwCheck\}/);
  assert.match(button, /trailingIcon=\{lgwArrowRight\}/);
  assert.match(button, /Save changes/);

  const iconOnly = generateComponentCode("glass-button", v["icon-only"], "#0e121c", "tsx");
  assert.match(iconOnly, /iconOnly/);
  assert.match(iconOnly, /aria-label=\{"Close \\"now\\""\}/);
  assert.doesNotMatch(iconOnly, /Save changes/, "an icon-only button has no visible label");
  // An empty name still exports a name, because the types (and screen readers) need one.
  assert.match(generateComponentCode("glass-button", v["icon-only-trailing"], "#0e121c", "tsx"), /aria-label=\{"Copy"\}/);

  const slider = generateComponentCode("glass-slider", v["slider-icons"], "#0e121c", "tsx");
  assert.match(slider, /minIcon=\{lgwMoon\}/);
  assert.match(slider, /maxIcon=\{lgwSun\}/);

  const sw = generateComponentCode("glass-switch", v["switch-labels"], "#0e121c", "tsx");
  assert.match(sw, /onIcon=\{lgwCheck\}/);
  assert.match(sw, /offIcon=\{lgwClose\}/);

  const uploads = v.uploads;
  const up = generateComponentCode("glass-button", uploads, "#0e121c", "tsx");
  assert.ok(up.includes("const customIcon1 = { kind: \"svg\", svg: `<svg viewBox=\"0 0 24 24\"><title>Mine \\`x\\` \\${y}</title><path d=\"M4 12l5 5L20 6\"></path></svg>` } as const;"));
  assert.match(up, /const customIcon2 = \{ kind: "mask", src: "data:image\/png;base64,/);
  const big = generateComponentCode("glass-orb", uploads, "#0e121c", "tsx");
  assert.ok(big.length < 20_000, "a >64 KB upload must not be inlined");
  assert.match(big, /too large to inline[\s\S]*src: "https:\/\//);

  const sized = generateComponentCode("glass-slider", v.sized, "#0e121c", "tsx");
  assert.match(sized, /style=\{\{ "--lgw-icon-size": "24px", "--lgw-icon-stroke": "2.2" \} as CSSProperties\}/);
  const small = generateComponentCode("glass-button", v["small-button"], "#0e121c", "tsx");
  assert.match(small, /style=\{\{ "--lgw-icon-size": "17px" \} as CSSProperties\}/, "17 px on a small button differs from its 15 px default");
  const smallJs = generateComponentCode("glass-button", v["small-button"], "#0e121c", "jsx");
  assert.match(smallJs, /style=\{\{ "--lgw-icon-size": "17px" \}\}/);
});
