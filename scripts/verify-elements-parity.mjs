// Reusable pixel-parity CLI over `scripts/lib/pixel-parity.mjs` (Phase F-2.1; reused by F-2.2–F-4).
//
// Two modes:
//   1. Default (no --base-a/--branch): compares `apps/playground-html` (WC) against two independent
//      React primitives oracle servers (baseA vs baseB noise floor, then playground vs baseA)
//      across Chrome sRGB, Chrome display-p3-d65, WebKit and Firefox.
//   2. Custom URLs (`--base-a http://... --base-b http://... --branch http://... --path /lab?...`):
//      compares any two servers (e.g. `apps/web` main A / main B vs branch, or F-2.2–F-4
//      playgrounds vs `apps/web` /lab) using the exact same interleaved noise-floor protocol.
//
// Usage:
//   node scripts/verify-elements-parity.mjs
//   CAPTURES=50 ENGINES=chrome-srgb,chrome-p3,webkit,firefox node scripts/verify-elements-parity.mjs
//   node scripts/verify-elements-parity.mjs --base-a http://127.0.0.1:3171 --base-b http://127.0.0.1:3172 \
//     --branch http://127.0.0.1:3170 --path "/lab?engine=auto&backdrop=grid&parked=1" --selector ".lab-chrome-dock"

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchParityBrowser, measureInterleavedPair } from "./lib/pixel-parity.mjs";
import { startReactPrimitivesOracle } from "./lib/react-primitives-oracle.mjs";
import { createPlaygroundServer } from "./serve-playground.mjs";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};

const baseAArg = opt("--base-a", null);
const baseBArg = opt("--base-b", null);
const branchArg = opt("--branch", null);
const customPath = opt("--path", null);
const selector = opt("--selector", ".lab-chrome-dock");
const outPath = path.resolve(
  opt("--out", process.env.VERIFY_OUTPUT ?? path.join(root, "dist/verify-elements-parity/report.json")),
);
const captures = Math.max(1, Number(opt("--captures", process.env.CAPTURES ?? "50")) || 50);
const dpr = Number(opt("--dpr", process.env.DPR ?? "2")) || 2;
const engines = (opt("--engines", process.env.ENGINES ?? "chrome-srgb,chrome-p3,webkit,firefox"))
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

mkdirSync(path.dirname(outPath), { recursive: true });

const defaultCases = [
  { name: "grid-auto", path: "/lab?engine=auto&backdrop=grid&parked=1" },
  { name: "grid-fused", path: "/lab?engine=auto&backdrop=grid&parked=1&fused=1" },
  { name: "grid-svg-backdrop", path: "/lab?engine=svg-backdrop&backdrop=grid&parked=1" },
  { name: "split-tinted", path: "/lab?engine=auto&backdrop=split&variant=tinted" },
];

const cases = customPath
  ? [{ name: opt("--case", "custom"), path: customPath }]
  : defaultCases;

const closers = [];
let baseAUrl = baseAArg;
let baseBUrl = baseBArg;
let branchUrl = branchArg;

if (!baseAUrl || !baseBUrl || !branchUrl) {
  const playground = await createPlaygroundServer({ port: Number(process.env.PLAYGROUND_PORT ?? 3175) });
  const oracleA = await startReactPrimitivesOracle({ port: Number(process.env.ORACLE_A_PORT ?? 3176) });
  const oracleB = await startReactPrimitivesOracle({ port: 0 });
  closers.push(() => playground.close(), () => oracleA.close(), () => oracleB.close());
  branchUrl = branchUrl ?? playground.url;
  baseAUrl = baseAUrl ?? oracleA.url;
  baseBUrl = baseBUrl ?? oracleB.url;
}

const report = { captures, dpr, selector, baseA: baseAUrl, baseB: baseBUrl, branch: branchUrl, rows: [] };
let failures = 0;

try {
  for (const engineName of engines) {
    const browser = await launchParityBrowser(engineName, { dpr });
    const version = browser.version();
    try {
      for (const c of cases) {
        // Skip svg-backdrop-only case on non-Chromium engines where auto already picks svg-content.
        if (
          c.name === "grid-svg-backdrop" &&
          engineName !== "chrome-srgb" &&
          engineName !== "chrome-p3"
        ) {
          continue;
        }
        const floor = await measureInterleavedPair(browser, `${baseAUrl}${c.path}`, `${baseBUrl}${c.path}`, {
          engineName,
          captures,
          dpr,
          selector,
        });
        const branch = await measureInterleavedPair(browser, `${branchUrl}${c.path}`, `${baseAUrl}${c.path}`, {
          engineName,
          captures,
          dpr,
          selector,
        });
        const pass =
          branch.sizeMismatches === 0 &&
          branch.errorsA === 0 &&
          branch.errorsB === 0 &&
          branch.outliers <= floor.outliers &&
          (branch.outliers === 0 ? branch.maxDelta <= Math.max(2, floor.maxDelta) : true);
        if (!pass) failures++;
        const row = { engine: engineName, version, case: c.name, path: c.path, floor, branch, pass };
        report.rows.push(row);
        console.log(
          `${pass ? "PASS" : "FAIL"} [${engineName}] ${c.name}: floor ${floor.outliers}/${captures} >2 (max ${floor.maxDelta}, mean ${floor.meanDelta}) | branch ${branch.outliers}/${captures} >2 (max ${branch.maxDelta}, mean ${branch.meanDelta})`,
        );
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  for (const close of closers) await close();
}

writeFileSync(outPath, JSON.stringify(report, null, 2));
console.log(`\n${failures === 0 ? "ALL PASS" : `${failures} FAILED`}; report: ${outPath}`);
process.exit(failures === 0 ? 0 : 1);
