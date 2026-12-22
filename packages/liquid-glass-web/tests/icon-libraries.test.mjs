import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { allResolvedToDist, compileSnippetsAgainstDist } from "./helpers/compile-snippets.mjs";

// Icons come from the user's own library (plan § 2.4, revised 2026-12-09). The package ships no icon set and
// the site offers no icon pickers; instead every icon slot sizes any <svg> it holds to --lgw-icon-size, so
// <House /> from Lucide, a Heroicon with no size at all or a Phosphor icon sized in em all fit with no props.
// The README recipes for each library must compile against the built dist/ and the library's own typings.

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(here, "..");
const webSrc = path.resolve(here, "../../../apps/web/src");
const read = (p) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const css = read(path.join(pkgRoot, "src/styles/styles.css"));

test("the package ships no icon pack: no ./icons entry, no src/icons, no icons build entry", () => {
  const pkg = JSON.parse(read(path.join(pkgRoot, "package.json")));
  assert.equal(pkg.exports["./icons"], undefined);
  assert.equal(existsSync(path.join(pkgRoot, "src/icons")), false);
  assert.doesNotMatch(read(path.join(pkgRoot, "tsup.config.ts")), /icons\/index/);
  for (const dep of Object.keys({ ...pkg.dependencies, ...pkg.peerDependencies })) {
    assert.doesNotMatch(dep, /icon|lucide|phosphor/i, `${dep}: icon libraries are the user's choice, never a dependency`);
  }
});

/** The declarations of the rule whose selector is exactly `selector`, or null. */
function rule(selector) {
  const at = css.indexOf(`${selector} {`);
  if (at < 0) return null;
  return css.slice(at + selector.length + 2, css.indexOf("}", at)).trim().replace(/\s+/g, " ");
}

test("every icon slot fits any <svg> child to --lgw-icon-size, at zero specificity, with the slot's default", () => {
  const fits = [
    [":where(.lgw-tab__icon, .lgw-button__icon, .lgw-slider__icon, .lgw-slider__icon-glyph) > :where(svg)", "17px"],
    [":where(.lgw-tabbar--icons .lgw-tab__icon, .lgw-orb__icon) > :where(svg)", "20px"],
    [":where(.lgw-button--sm .lgw-button__icon) > :where(svg)", "15px"],
    [":where(.lgw-button--lg .lgw-button__icon) > :where(svg)", "19px"],
    [":where(.lgw-switch__glyph) > :where(svg)", "12px"],
  ];
  let last = -1;
  for (const [selector, size] of fits) {
    assert.equal(rule(selector), `width: var(--lgw-icon-size, ${size}); height: var(--lgw-icon-size, ${size});`, selector);
    // Equal (zero) specificity: the size variants must come after the general rule to win.
    const at = css.indexOf(`${selector} {`);
    assert.ok(at > last, `${selector} is out of order`);
    last = at;
  }
  // Descriptor icons keep their own rules, with the same defaults.
  assert.match(css, /\.lgw-tab__icon > \.lgw-icon \{\s*width: var\(--lgw-icon-size, 17px\);/);
  assert.doesNotMatch(css, /\[stroke-width="1\.9"\]/, "stroke belongs to the icon library");
});

test("the site has no DialKit icon controls and no icon pack modules", () => {
  for (const gone of ["lib/iconCatalog.ts", "components/iconDials.tsx", "components/IconChoiceView.tsx"]) {
    assert.equal(existsSync(path.join(webSrc, gone)), false, gone);
  }
  const lab = read(path.join(webSrc, "components/MaterialLab.tsx"));
  assert.doesNotMatch(lab, /\bIcons: \{|iconsFolder|type: "image"/, "the lab's DialKit panel has no Icons folder");
  const docsWorkbench = path.join(webSrc, "components/docs/ComponentWorkbench.tsx");
  const workbench = existsSync(docsWorkbench)
    ? docsWorkbench
    : path.join(webSrc, "components/studies/ComponentWorkbench.tsx");
  if (existsSync(workbench)) {
    assert.doesNotMatch(read(workbench), /\bIcons: \{|iconsFolder|type: "image"/, "the docs workbench has no Icons folder");
  }
});

/** The README's icon recipes table: [library, import line or "", icon expression]. */
function recipes() {
  const readme = read(path.join(pkgRoot, "README.md"));
  const section = readme.slice(readme.indexOf("## Icons"));
  const rows = [...section.matchAll(/^\| ([^|]+?) \|\s*([^|]*?)\s*\| `([^`]+)` \|$/gm)];
  return rows.map((m) => [m[1].trim(), (m[2].match(/^`(import .+)`$/) ?? [])[1] ?? "", m[3]]);
}

test("README icon recipes for every library compile in each slot against dist/ and the library's typings", () => {
  const rows = recipes();
  assert.deepEqual(
    rows.map((r) => r[0]),
    ["Lucide", "Phosphor", "Heroicons", "Tabler", "Material Symbols (font)", "Your own SVG", "Markup, any framework"],
  );
  const snippets = rows.map(([library, imp, icon], i) => [
    `readme-recipe-${i}`,
    `import { useState } from "react";
import { GlassButton, GlassOrb, GlassSlider, GlassStage, GlassSwitch, GlassTabBar } from "@pavlonekrasov/liquid-glass-web";
${imp}

// ${library}
export function Recipe() {
  const [tab, setTab] = useState("home");
  const [on, setOn] = useState(false);
  const [level, setLevel] = useState(0.5);
  return (
    <GlassStage>
      <GlassTabBar value={tab} onChange={setTab} items={[{ id: "home", label: "Home", icon: ${icon} }]} />
      <GlassOrb aria-label="Home" icon={${icon}} />
      <GlassButton leadingIcon={${icon}}>Home</GlassButton>
      <GlassSwitch checked={on} onCheckedChange={setOn} aria-label="Home" onIcon={${icon}} />
      <GlassSlider value={level} onValueChange={setLevel} aria-label="Level" minIcon={${icon}} />
    </GlassStage>
  );
}
`,
  ]);
  // The block above the table is the one people copy first.
  const readme = read(path.join(pkgRoot, "README.md"));
  const block = readme.slice(readme.indexOf("## Icons")).match(/```tsx\n([\s\S]*?)```/)?.[1] ?? "";
  const imports = block.split("\n").filter((l) => l.startsWith("import")).join("\n");
  const jsx = block.split("\n").filter((l) => l && !l.startsWith("import")).join("\n");
  snippets.push([
    "readme-icons-block",
    `import { useState } from "react";
import { GlassOrb, GlassStage, GlassTabBar } from "@pavlonekrasov/liquid-glass-web";
${imports}

export function Demo() {
  const [tab, setTab] = useState("home");
  return (
    <GlassStage>
${jsx}
    </GlassStage>
  );
}
`,
  ]);
  const { errors, resolved } = compileSnippetsAgainstDist(snippets);
  const failed = Object.entries(errors).filter(([, e]) => e.length);
  assert.deepEqual(failed, [], `${snippets.length - failed.length}/${snippets.length} recipes compile`);
  assert.ok(allResolvedToDist(resolved), JSON.stringify(resolved));
});
