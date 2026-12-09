// Type-checks generated snippets the way a user's project would: each snippet is its own .tsx file
// that imports "@pavlonekrasov/liquid-glass-web" by its published name, resolved through the site's
// node_modules link and the package.json `exports` map to the BUILT `dist/` typings, not to `src/`.
// Icon libraries (lucide-react and the others the README shows) are dev dependencies of this
// package, so anything the site can't resolve is looked up from here. Run `pnpm build:pkg` first.
// Equivalent to `tsc --noEmit` under strict settings, with the snippets held in memory so nothing is
// written into the repo.
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../../../..");
/** Snippets live (virtually) inside apps/web so the package resolves like it does for any app. */
const virtualDir = path.join(repo, "apps/web/__export_check__");
const distDir = path.join(repo, "packages/liquid-glass-web/dist");
/** Where a snippet's other imports (icon libraries) resolve from when the site has no link to them. */
const packageAnchor = path.join(repo, "packages/liquid-glass-web/tests/__snippet__.tsx");

export const STRICT_OPTIONS = {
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
  verbatimModuleSyntax: true,
  isolatedModules: true,
  types: [],
};

/**
 * @param {Iterable<[string, string]>} snippets `[name, tsxSource]` pairs
 * @returns {{ errors: Record<string, string[]>, resolved: string[] }} errors per snippet name, and
 *   every file the package imports resolved to (all must sit in dist/).
 */
export function compileSnippetsAgainstDist(snippets) {
  const files = new Map();
  const nameOf = new Map();
  for (const [name, code] of snippets) {
    const file = path.join(virtualDir, `${name}.tsx`);
    files.set(file, code);
    nameOf.set(file, name);
  }
  const base = ts.createCompilerHost(STRICT_OPTIONS);
  const resolved = new Set();
  const host = {
    ...base,
    fileExists: (f) => files.has(path.resolve(f)) || base.fileExists(f),
    readFile: (f) => files.get(path.resolve(f)) ?? base.readFile(f),
    getSourceFile: (f, v, onError, create) => {
      const content = files.get(path.resolve(f));
      return content !== undefined ? ts.createSourceFile(f, content, v) : base.getSourceFile(f, v, onError, create);
    },
    resolveModuleNameLiterals: (literals, containingFile, redirected, options) =>
      literals.map((lit) => {
        let out = ts.resolveModuleName(lit.text, containingFile, options, host, undefined, redirected);
        if (!out.resolvedModule && files.has(path.resolve(containingFile))) {
          out = ts.resolveModuleName(lit.text, packageAnchor, options, host, undefined, redirected);
        }
        if (lit.text.startsWith("@pavlonekrasov/liquid-glass-web") && out.resolvedModule) {
          resolved.add(path.resolve(out.resolvedModule.resolvedFileName));
        }
        return out;
      }),
  };
  const program = ts.createProgram([...files.keys()], STRICT_OPTIONS, host);
  const errors = {};
  for (const name of nameOf.values()) errors[name] = [];
  for (const d of ts.getPreEmitDiagnostics(program)) {
    const file = d.file && path.resolve(d.file.fileName);
    const name = file && nameOf.get(file);
    const text = ts.flattenDiagnosticMessageText(d.messageText, "\n");
    if (name) errors[name].push(text);
    else if (!d.file) {
      for (const k of Object.keys(errors)) errors[k].push(`(global) ${text}`);
    }
  }
  return { errors, resolved: [...resolved] };
}

/** True when every package import resolved to a declaration file inside the built dist/. */
export function allResolvedToDist(resolved) {
  return resolved.length > 0 && resolved.every((f) => f.startsWith(distDir + path.sep) && /\.d\.(c|m)?ts$/.test(f));
}

/** Syntax errors of a .jsx snippet (JavaScript has no types to check). */
export function jsxParseErrors(name, code) {
  const sf = ts.createSourceFile(`${name}.jsx`, code, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JSX);
  return (sf.parseDiagnostics ?? []).map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"));
}
