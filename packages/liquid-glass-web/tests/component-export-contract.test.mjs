import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { register } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

// The docs workbench (DialKit panel on every component page) exports code people paste into their own
// projects. These checks fail when an exported snippet doesn't compile under strict TypeScript, references
// an icon or component it never defines, or drops icons the live preview shows.

register(pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "helpers/web-src-loader.mjs")));

// The docs workbench (apps/web/src/components/studies/) is private and gitignored. The icon catalog and the /lab
// picker are public, so their checks always run; the export checks skip in a public checkout.
const exportModule = new URL("../../../apps/web/src/components/studies/componentExport.ts", import.meta.url);
const hasDocsUi = existsSync(exportModule);
const skipExport = hasDocsUi ? false : "private docs UI (apps/web/src/components/studies) not in this checkout";
const { createDefaultComponentLabState, generateComponentCode } = hasDocsUi ? await import(exportModule.href) : {};
const { PACKAGE_NAME } = await import("../../../apps/web/src/lib/labExport.ts");

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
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

/** Type-checks every snippet as its own .tsx file against the package source. Returns one line per error. */
function compileDiagnostics(snippets) {
  const virtualDir = path.join(pkgRoot, "__virtual_component_export_check__");
  const ambientPath = path.join(virtualDir, "css.d.ts");
  const files = new Map([[ambientPath, `declare module "${PACKAGE_NAME}/styles.css";\n`]]);
  for (const [name, code] of snippets) files.set(path.join(virtualDir, `${name}.tsx`), code);

  const options = {
    target: ts.ScriptTarget.ES2022,
    lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.ReactJSX,
    strict: true,
    noUnusedLocals: true,
    noUnusedParameters: true,
    noEmit: true,
    skipLibCheck: true,
    allowImportingTsExtensions: true,
    verbatimModuleSyntax: true,
    baseUrl: pkgRoot,
    paths: { [PACKAGE_NAME]: ["./src/index.ts"] },
  };
  const base = ts.createCompilerHost(options);
  const host = {
    ...base,
    fileExists: (f) => files.has(path.resolve(f)) || base.fileExists(f),
    readFile: (f) => files.get(path.resolve(f)) ?? base.readFile(f),
    getSourceFile: (f, v, onError, create) => {
      const content = files.get(path.resolve(f));
      return content !== undefined ? ts.createSourceFile(f, content, v) : base.getSourceFile(f, v, onError, create);
    },
  };
  const program = ts.createProgram([...files.keys()], options, host);
  return ts
    .getPreEmitDiagnostics(program)
    .filter((d) => d.file && files.has(path.resolve(d.file.fileName)))
    .map((d) => `${path.basename(d.file.fileName)}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`);
}

function jsxParseErrors(name, code) {
  const sf = ts.createSourceFile(`${name}.jsx`, code, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JSX);
  return (sf.parseDiagnostics ?? []).map((d) => `${name}.jsx: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`);
}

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

test("the workbench preview draws every catalog icon and paints safe uploads as an alpha mask", async () => {
  const { IconChoiceView } = await import("../../../apps/web/src/components/IconChoiceView.tsx");
  for (const icon of catalog.ICON_CATALOG) {
    const html = renderToStaticMarkup(createElement(IconChoiceView, { choice: { kind: "catalog", id: icon.id }, size: 17 }));
    assert.equal(html, catalog.iconSvgMarkup(icon, { size: 17 }), `${icon.id} not drawn by IconChoiceView`);
  }
  const png = "data:image/png;base64,iVBORw0KGgo=";
  const mask = renderToStaticMarkup(createElement(IconChoiceView, { choice: { kind: "mask", src: png }, size: 18 }));
  assert.match(mask, /^<span aria-hidden="true"/);
  assert.match(mask, /-webkit-mask:url\(&quot;data:image\/png/);
  assert.match(mask, /;mask:url\(/);
  assert.match(mask, /mask-mode:alpha/);
  assert.doesNotMatch(mask, /<svg|<img/);
  const bad = renderToStaticMarkup(
    createElement(IconChoiceView, { choice: { kind: "mask", src: "javascript:alert(1)" }, size: 18 }),
  );
  assert.equal(bad, "");
});

test("DialKit image values map back to icons; unsafe uploads never become mask sources", () => {
  const home = catalog.catalogIcon("home");
  assert.deepEqual(catalog.resolveIconChoice(catalog.iconThumbnailUrl(home), "search"), { kind: "catalog", id: "home" });
  assert.deepEqual(catalog.resolveIconChoice(undefined, "search"), { kind: "catalog", id: "search" });
  const png = "data:image/png;base64,iVBORw0KGgo=";
  assert.deepEqual(catalog.resolveIconChoice(png, "search"), { kind: "mask", src: png });
  for (const bad of [
    "javascript:alert(1)",
    "http://example.com/a.svg",
    "data:text/html;base64,PHNjcmlwdD4=",
    'data:image/svg+xml,"),url(https://evil.test/x',
    "data:image/png;base64,AAA) ; background:red",
  ]) {
    assert.deepEqual(catalog.resolveIconChoice(bad, "search"), { kind: "catalog", id: "search" }, bad);
  }
  assert.equal(new Set(catalog.ICON_IMAGE_OPTIONS.map((o) => o.value)).size, catalog.ICON_CATALOG.length);
});

test("every default component snippet compiles under strict TypeScript and parses as JSX", { skip: skipExport }, () => {
  const state = createDefaultComponentLabState(false);
  const snippets = SLUGS.map((slug) => [slug, generateComponentCode(slug, state, state.tintColor, "tsx")]);
  assert.deepEqual(compileDiagnostics(snippets), []);
  for (const slug of SLUGS) {
    assert.deepEqual(jsxParseErrors(slug, generateComponentCode(slug, state, state.tintColor, "jsx")), []);
  }
});

const ICON_SLUGS = ["glass-tab-bar", "glass-container", "glass-orb"];
const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const huge = `data:image/svg+xml;base64,${"A".repeat(70 * 1024)}`;

function iconVariants() {
  const base = createDefaultComponentLabState(false);
  const allIcons = catalog.ICON_CATALOG.map((i) => ({ kind: "catalog", id: i.id }));
  return [
    ["every-icon", { ...base, tabs: base.tabs.map((t, i) => ({ ...t, icon: allIcons[(i * 5) % allIcons.length] })) }],
    [
      "uploads",
      {
        ...base,
        tabs: base.tabs.map((t, i) => ({ ...t, icon: i % 2 ? { kind: "mask", src: png } : t.icon })),
        orbIcon: { kind: "mask", src: huge },
      },
    ],
    ["labels", { ...base, tabs: base.tabs.map((t) => ({ ...t, label: `${t.label} "quoted" \\ ${"`"}` })), orbLabel: "Find \"it\"" }],
    ["no-fill", { ...base, fillActiveIcons: false }],
    ["text-only", { ...base, tabSize: "text" }],
  ];
}

test("snippets with picked icons, uploads, edited labels and every tab size still compile", { skip: skipExport }, () => {
  const snippets = [];
  for (const [name, state] of iconVariants()) {
    for (const slug of ICON_SLUGS) {
      snippets.push([`${name}-${slug}`, generateComponentCode(slug, state, state.tintColor, "tsx")]);
      assert.deepEqual(jsxParseErrors(`${name}-${slug}`, generateComponentCode(slug, state, state.tintColor, "jsx")), []);
    }
  }
  assert.deepEqual(compileDiagnostics(snippets), []);
});

test("exports define exactly the icons the preview shows, and the fusion dock keeps its tab icons", { skip: skipExport }, () => {
  const state = createDefaultComponentLabState(false);
  const tabBar = generateComponentCode("glass-tab-bar", state, state.tintColor, "tsx");
  for (const name of ["HomeIcon", "SearchIcon", "HeartIcon", "LayersIcon"]) {
    assert.match(tabBar, new RegExp(`function ${name}\\(`), `${name} not defined`);
  }
  assert.match(tabBar, /icon: \(active\) => <HomeIcon size=\{17\} filled=\{active\} \/>/);

  const fusion = generateComponentCode("glass-container", state, state.tintColor, "tsx");
  assert.match(fusion, /icon: \(active\) => <HomeIcon/, "fusion dock tabs lost their icons");
  assert.doesNotMatch(fusion, /function LayersIcon/, "fusion dock shows 3 tabs; the 4th icon must not be defined");
  assert.match(fusion, /<SearchIcon size=\{18\} \/>/);

  const swapped = { ...state, orbIcon: { kind: "catalog", id: "heart" }, orbLabel: "Favourites" };
  const orb = generateComponentCode("glass-orb", swapped, state.tintColor, "tsx");
  assert.match(orb, /<HeartIcon size=\{18\} \/>/);
  assert.match(orb, /aria-label=\{"Favourites"\}/);
  assert.doesNotMatch(orb, /SearchIcon/);

  const uploads = iconVariants().find(([n]) => n === "uploads")[1];
  const withHuge = generateComponentCode("glass-orb", uploads, state.tintColor, "tsx");
  assert.ok(withHuge.length < 20_000, "a >64 KB upload must not be inlined");
  assert.match(withHuge, /\/icons\/custom-icon-1\.svg/);
  assert.match(generateComponentCode("glass-tab-bar", uploads, state.tintColor, "tsx"), /const customIcon1 = "data:image\/png/);

  for (const slug of SLUGS) {
    assert.doesNotMatch(generateComponentCode(slug, state, state.tintColor, "tsx"), /PageContent/, slug);
  }
});
