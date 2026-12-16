// Phase F-1.7 DOM parity: GlassButton's server markup after the extraction is byte-identical to its
// markup before it, in every prop set below (sizes, icons, icon-only, native button attributes,
// material props, a stage, a container). The fixture was recorded from the pre-extraction build
// (#19 head 319eefd) with:
//   LGW_WRITE_BUTTON_SSR=path/to/that/build/packages/liquid-glass-web node --test tests/controllers-button-ssr.test.mjs
// React's server renderer needs no DOM, so this runs in bare Node.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const distBuilt = existsSync(path.join(pkgRoot, "dist/index.cjs"));
const SSR_FIXTURE = path.join(pkgRoot, "tests/fixtures/button-ssr.json");

const HOME = { kind: "path", d: "M3 11 12 3l9 8v10H3z" };
const STAR = { kind: "path", d: "M12 2l3 7h7l-6 4 2 7-6-4-6 4 2-7-6-4h7z", mode: "fill" };

function buttonSsrMatrix(libRoot) {
  // React from the same tree as the build, so the components and the renderer share one React.
  const require = createRequire(path.join(libRoot, "package.json"));
  const React = require("react");
  const { renderToString } = require("react-dom/server");
  const lib = require(path.join(libRoot, "dist/index.cjs"));
  const h = React.createElement;
  const cases = {
    "bare label": [{}, "Save"],
    "size sm": [{ size: "sm" }, "One"],
    "size lg": [{ size: "lg" }, "Continue"],
    "leading icon": [{ leadingIcon: HOME }, "Home"],
    "trailing icon": [{ trailingIcon: STAR }, "Star"],
    "both icons": [{ leadingIcon: HOME, trailingIcon: STAR }, "Both"],
    "icon only (leading wins)": [{ iconOnly: true, "aria-label": "Home", leadingIcon: HOME, trailingIcon: STAR }, null],
    "icon only (trailing)": [{ iconOnly: true, "aria-label": "Star", trailingIcon: STAR }, null],
    "react node icon": [{ leadingIcon: h("svg", { viewBox: "0 0 24 24" }, h("circle", { cx: 12, cy: 12, r: 6 })) }, "Node"],
    "native attributes": [
      { type: "submit", disabled: true, className: "x y", style: { margin: 3, transform: "rotate(1deg)" }, id: "go", name: "go", title: "Go", "data-test": "1", tabIndex: 2 },
      "Go",
    ],
    "material props": [{ variant: "clear", refraction: 0.4, frost: 0.2, interactive: false, adaptiveContrast: false }, "Clear"],
    "frost engine": [{ engine: "frost" }, "Frost"],
    "svg-content engine": [{ engine: "svg-content" }, "Content"],
  };
  const out = {};
  for (const [name, [props, label]] of Object.entries(cases)) {
    const button = h(lib.GlassButton, props, label);
    out[`no stage: ${name}`] = renderToString(button);
    out[`stage: ${name}`] = renderToString(h(lib.GlassStage, { variant: "regular" }, h(lib.GlassStage.Chrome, null, button)));
    out[`stage + container: ${name}`] = renderToString(
      h(
        lib.GlassStage,
        { variant: "regular" },
        h(lib.GlassStage.Chrome, null, h(lib.GlassContainer, { id: "actions", mergeRadius: 18 }, button, h(lib.GlassButton, { size: "sm" }, "B"))),
      ),
    );
  }
  return out;
}

test("GlassButton's server markup is byte-identical to its markup before the extraction", (t) => {
  if (!distBuilt) {
    t.skip("dist/ not built yet; run pnpm build:pkg first");
    return;
  }
  const writeFrom = process.env.LGW_WRITE_BUTTON_SSR;
  if (writeFrom) writeFileSync(SSR_FIXTURE, `${JSON.stringify(buttonSsrMatrix(path.resolve(writeFrom)), null, 2)}\n`);
  const expected = JSON.parse(readFileSync(SSR_FIXTURE, "utf8"));
  const now = buttonSsrMatrix(pkgRoot);
  assert.deepEqual(Object.keys(now), Object.keys(expected));
  for (const name of Object.keys(expected)) assert.equal(now[name], expected[name], name);
});
