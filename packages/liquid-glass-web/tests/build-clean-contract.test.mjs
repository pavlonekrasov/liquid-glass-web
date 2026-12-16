// The package build must never let one tsup config delete another config's type declarations.
//
// tsup.config.ts exports three configs (index, controllers/index, core/index) that build at the
// same time into the same `dist`. When a config sets `clean`, tsup 8's dts worker for that config
// runs a `tsup:clean` rollup plugin at buildStart that deletes `**/*.d.{ts,mts,cts}` under the
// whole outDir. If a sibling config's dts worker has already written its .d.ts by then (idle
// margin ~1.7-2.0 s, gone under CPU contention), that file is deleted for good, tsup still exits 0,
// and only publint notices: `pkg.exports["./core"].import.types is ./dist/core/index.d.ts but the
// file does not exist`. Holding the clean worker 3 s loses core's types in 3 builds out of 3.
// So no config cleans; the build script empties `dist` once, before tsup starts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import tsupConfig from "../tsup.config.ts";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(path.join(pkgRoot, "package.json"), "utf8"));

test("no tsup config cleans the shared dist (its dts worker would delete sibling configs' .d.ts)", () => {
  const configs = Array.isArray(tsupConfig) ? tsupConfig : [tsupConfig];
  assert.ok(configs.length > 1, "the package builds several entries as separate tsup configs");
  const cleaning = configs.filter((c) => c.clean).map((c) => Object.keys(c.entry ?? {}).join(","));
  assert.deepEqual(cleaning, [], `configs with clean set: ${cleaning.join(" | ")}`);
});

test("the build script empties dist once, before tsup starts", () => {
  const build = pkg.scripts.build;
  const rm = build.search(/rmSync\(\s*['"]dist['"]\s*,\s*\{\s*recursive:\s*true,\s*force:\s*true\s*\}\s*\)/);
  const tsup = build.search(/(^|&&\s*)tsup(\s|$)/);
  assert.ok(rm >= 0, `build script removes dist: ${build}`);
  assert.ok(tsup > rm, `tsup runs after dist is removed: ${build}`);
});

test("every types path in the exports map is under dist (so the build above produces it)", () => {
  const typesPaths = [];
  const walk = (node) => {
    if (node && typeof node === "object") {
      for (const [k, v] of Object.entries(node)) {
        if (k === "types" && typeof v === "string") typesPaths.push(v);
        else walk(v);
      }
    }
  };
  walk(pkg.exports);
  assert.ok(typesPaths.length >= 6, `types paths: ${typesPaths.join(", ")}`);
  for (const p of typesPaths) assert.match(p, /^\.\/dist\/.+\.d\.c?ts$/);
});
