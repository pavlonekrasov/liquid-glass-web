// The local production server (scripts/serve-prod.mjs) must hand browsers the same
// Cache-Control that Vercel's edge does, or the verify scripts measure a site nobody gets.
//
// `next start` sends Next.js's CDN header (`s-maxage=75, stale-while-revalidate=…`) to the
// browser. Chrome honours it: after an in-tab navigation it answers a <Link> prefetch from its
// disk cache and holds a background revalidation open for ~27 s, which pushed every
// `networkidle` wait in verify-cross-browser past 30 s. Vercel never sends that header.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import test from "node:test";
import {
  BROWSER_CACHE_CONTROL,
  edgeCacheControl,
  withEdgeCacheControl,
} from "../../../scripts/lib/edge-cache-control.mjs";

const requireFromWeb = createRequire(new URL("../../../apps/web/package.json", import.meta.url));
const { getCacheControlHeader } = requireFromWeb("next/dist/server/lib/cache-control.js");
const ONE_YEAR = 31536000;

test("pages and RSC payloads: every Cache-Control Next.js writes for a prerender reaches the browser as Vercel sends it", () => {
  const nextHeaders = [
    getCacheControlHeader({ revalidate: 75, expire: ONE_YEAR }), // ISR page (the GitHub stars fetch)
    getCacheControlHeader({ revalidate: ONE_YEAR, expire: undefined }), // fully static page
    getCacheControlHeader({ revalidate: false, expire: undefined }), // static, no revalidate
  ];
  assert.equal(nextHeaders[0], "s-maxage=75, stale-while-revalidate=31535925");
  for (const header of nextHeaders) assert.equal(edgeCacheControl(header), BROWSER_CACHE_CONTROL, header);
  // Measured on liquidglass.pavlonekrasov.com (Vercel) for /, /lab, an RSC prefetch of /,
  // /robots.txt and /icon.svg on 2026-12-09.
  assert.equal(BROWSER_CACHE_CONTROL, "public, max-age=0, must-revalidate");
});

test("headers meant for the browser pass through unchanged, as they do on Vercel", () => {
  for (const header of [
    "public, max-age=3600, stale-while-revalidate=86400", // llms.txt route handler (measured on Vercel)
    "public, max-age=31536000, immutable", // /_next/static
    getCacheControlHeader({ revalidate: 0, expire: undefined }), // dynamic render
    "no-store", // /api/github-stars
  ]) {
    assert.equal(edgeCacheControl(header), header);
  }
  assert.equal(edgeCacheControl(undefined), undefined);
  assert.equal(edgeCacheControl(42), 42);
});

test("the server rewrites Cache-Control whether Next sets it with setHeader or passes it to writeHead", async (t) => {
  const server = createServer((req, res) => {
    withEdgeCacheControl(res);
    if (req.url === "/set-header") {
      res.setHeader("Cache-Control", "s-maxage=75, stale-while-revalidate=31535925");
      res.end("a");
    } else if (req.url === "/write-head-object") {
      res.writeHead(200, { "content-type": "text/plain", "CACHE-CONTROL": "s-maxage=31536000" });
      res.end("b");
    } else if (req.url === "/write-head-pairs") {
      res.writeHead(200, "OK", [["Cache-Control", "s-maxage=31536000"], ["X-Kept", "1"]]);
      res.end("c");
    } else {
      res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      res.end("d");
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const got = async (path) => {
    const res = await fetch(base + path);
    await res.text();
    return [res.headers.get("cache-control"), res.headers.get("x-kept")];
  };
  assert.deepEqual(await got("/set-header"), [BROWSER_CACHE_CONTROL, null]);
  assert.deepEqual(await got("/write-head-object"), [BROWSER_CACHE_CONTROL, null]);
  assert.deepEqual(await got("/write-head-pairs"), [BROWSER_CACHE_CONTROL, "1"]);
  assert.deepEqual(await got("/static"), ["public, max-age=31536000, immutable", null]);
});
