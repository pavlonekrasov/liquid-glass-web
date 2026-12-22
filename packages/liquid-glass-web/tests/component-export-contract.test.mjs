import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { register } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { allResolvedToDist, compileSnippetsAgainstDist, jsxParseErrors } from "./helpers/compile-snippets.mjs";

// The docs workbench (DialKit panel on every component page) exports code people paste into their own
// projects. These checks fail when an exported snippet doesn't compile under strict TypeScript against the
// built package and the icon library it imports, references an icon it never imports, or drops icons the
// live preview shows. Icons come from the user's own library: exports use lucide-react, the most common one.

register(pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "helpers/web-src-loader.mjs")));

// The docs workbench (apps/web/src/components/docs/) is private and gitignored, so these checks skip in a
// public checkout.
const docsExportModule = new URL("../../../apps/web/src/components/docs/componentExport.ts", import.meta.url);
const legacyExportModule = new URL("../../../apps/web/src/components/studies/componentExport.ts", import.meta.url);
const exportModule = existsSync(docsExportModule) ? docsExportModule : legacyExportModule;
const hasDocsUi = existsSync(exportModule);
const skipExport = hasDocsUi ? false : "private docs UI (apps/web/src/components/docs) not in this checkout";
const { createDefaultComponentLabState, generateComponentCode } = hasDocsUi ? await import(exportModule.href) : {};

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

function variants() {
  const base = createDefaultComponentLabState(false);
  return [
    ["default", base],
    ["dark", createDefaultComponentLabState(true)],
    ["text-tabs", { ...base, tabSize: "text" }],
    ["icon-tabs", { ...base, tabSize: "icons" }],
    ["small-button", { ...base, buttonSize: "sm" }],
    ["large-button", { ...base, buttonSize: "lg" }],
  ];
}

test("every snippet type-checks against the built dist/ and lucide-react, and its JSX parses (100%)", { skip: skipExport }, () => {
  const snippets = [];
  for (const [name, state] of variants()) {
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

const LUCIDE_IMPORT = /^import \{ ([\w, ]+) \} from "lucide-react";$/m;
const imported = (code) => (code.match(LUCIDE_IMPORT)?.[1] ?? "").split(", ").filter(Boolean);

test("exports import exactly the lucide icons the preview shows; the fusion dock keeps its tab icons", { skip: skipExport }, () => {
  const state = createDefaultComponentLabState(false);
  const tabBar = generateComponentCode("glass-tab-bar", state, state.tintColor, "tsx");
  assert.deepEqual(imported(tabBar), ["Heart", "House", "Layers", "Search"]);
  for (const [id, label, icon] of [["home", "Home", "House"], ["search", "Search", "Search"], ["saved", "Saved", "Heart"], ["library", "Library", "Layers"]]) {
    assert.ok(tabBar.includes(`{ id: "${id}", label: "${label}", icon: <${icon} /> },`), `${id} tab`);
  }
  assert.doesNotMatch(tabBar, /function \w+Icon|<svg|\/icons"|lgw[A-Z]/, "icons come from lucide-react, not inline components or a pack");
  assert.doesNotMatch(tabBar, /--lgw-icon-size/, "the preview's 17 px tab icons are the compact tab bar's own size");
  assert.match(tabBar, /npm install lucide-react/, "the snippet says where its icons come from");

  // In the larger tab bar the icons fit its 20 px slot, in the preview and in the export alike.
  const iconTabs = generateComponentCode("glass-tab-bar", { ...state, tabSize: "icons" }, state.tintColor, "tsx");
  assert.doesNotMatch(iconTabs, /--lgw-icon-size/);

  const fusion = generateComponentCode("glass-container", state, state.tintColor, "tsx");
  assert.deepEqual(imported(fusion), ["Heart", "House", "Search"], "3 tabs + the orb");
  assert.ok(fusion.includes(`icon: <House />`), "fusion dock tabs lost their icons");
  assert.match(fusion, /<GlassOrb[\s\S]*?icon=\{<Search \/>\}[\s\S]*?style=\{\{ "--lgw-icon-size": "18px" \} as CSSProperties\}[\s\S]*?\/>/, "the orb draws at the preview's 18 px");

  const orb = generateComponentCode("glass-orb", state, state.tintColor, "tsx");
  assert.deepEqual(imported(orb), ["Search"]);
  assert.match(orb, /icon=\{<Search \/>\}/);
  assert.match(orb, /aria-label="Search"/);
  assert.match(generateComponentCode("glass-orb", state, state.tintColor, "jsx"), /style=\{\{ "--lgw-icon-size": "18px" \}\}/, "no cast in JSX");

  for (const slug of ["glass-stage", "glass-surface", "glass-button", "glass-switch", "glass-slider", "glass-scroll-edge"]) {
    const code = generateComponentCode(slug, state, state.tintColor, "tsx");
    assert.doesNotMatch(code, /lucide-react|Icon=\{|--lgw-icon-size/, `${slug}: the preview shows no icons, so the export has none`);
  }
});
