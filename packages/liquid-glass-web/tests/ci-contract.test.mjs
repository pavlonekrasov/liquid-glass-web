// CI must run on every branch, not only on PRs into main.
//
// On 2026-12-10 the only workflow lived on one feature branch and pushed only for `main`, so the
// stacked F-1.1 and F-1.2 PRs (based on other feature branches) showed 0 checks and their gate
// numbers were self-reported. The rule in AGENTS.md ("CI on every branch") is guarded here.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

const CI = new URL("../../../.github/workflows/ci.yml", import.meta.url);

/** The `on:` block as { trigger: [its indented lines] }, for a workflow written in block style. */
function triggers(yaml) {
  const lines = yaml.split(/\r?\n/);
  const start = lines.findIndex((l) => /^on:\s*$/.test(l));
  assert.ok(start >= 0, "ci.yml has a block-style `on:` key");
  const out = {};
  let current = null;
  for (const line of lines.slice(start + 1)) {
    if (/^\S/.test(line)) break; // next top-level key
    const key = /^ {2}([a-z_]+):/.exec(line);
    if (key) {
      current = key[1];
      out[current] = [];
    } else if (current && line.trim()) out[current].push(line.trim());
  }
  return out;
}

test("CI workflow exists", () => {
  assert.ok(existsSync(CI), ".github/workflows/ci.yml is missing");
});

test("CI runs on a push to every branch", () => {
  const on = triggers(readFileSync(CI, "utf8"));
  assert.ok("push" in on, "no push trigger");
  const filters = on.push.filter((l) => /^(branches|branches-ignore|paths|paths-ignore):/.test(l));
  assert.deepEqual(filters, ['branches: ["**"]'], `push must cover every branch, found ${JSON.stringify(on.push)}`);
});

test("CI runs on every pull request, whatever its base branch", () => {
  const on = triggers(readFileSync(CI, "utf8"));
  assert.ok("pull_request" in on, "no pull_request trigger");
  assert.deepEqual(on.pull_request, [], `pull_request must have no filters, found ${JSON.stringify(on.pull_request)}`);
});

test("CI runs the unit gate and the browser icon gate", () => {
  const yaml = readFileSync(CI, "utf8");
  for (const step of ["pnpm build:pkg", "pnpm typecheck", "pnpm lint", "pnpm test", "pnpm publint", "pnpm verify:icons"]) {
    assert.ok(yaml.includes(`run: ${step}`), `missing step: ${step}`);
  }
});
