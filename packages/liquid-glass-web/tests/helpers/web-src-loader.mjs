// Node module hooks that let package tests import apps/web source as is: the `@/` alias, extensionless
// relative imports, and .ts/.tsx files (transpiled with TypeScript, JSX → react-jsx). Test-only; the site
// itself is still built by Next.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const webSrc = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../apps/web/src");
const EXTENSIONS = [".ts", ".tsx", "/index.ts", "/index.tsx"];

function withExtension(base) {
  if (existsSync(base) && /\.(m?js|tsx?)$/.test(base)) return base;
  for (const ext of EXTENSIONS) if (existsSync(base + ext)) return base + ext;
  return null;
}

export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith("@/")) {
    const file = withExtension(path.join(webSrc, specifier.slice(2)));
    if (file) return { url: pathToFileURL(file).href, shortCircuit: true };
  }
  if (context.parentURL?.startsWith("file:") && (specifier.startsWith("./") || specifier.startsWith("../"))) {
    const parent = fileURLToPath(context.parentURL);
    if (parent.startsWith(webSrc)) {
      const file = withExtension(path.resolve(path.dirname(parent), specifier));
      if (file) return { url: pathToFileURL(file).href, shortCircuit: true };
    }
  }
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (url.startsWith("file:")) {
    const file = fileURLToPath(url);
    if (file.startsWith(webSrc) && /\.tsx?$/.test(file)) {
      const out = ts.transpileModule(readFileSync(file, "utf8"), {
        fileName: file,
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.ReactJSX,
          verbatimModuleSyntax: true,
        },
      });
      return { format: "module", source: out.outputText, shortCircuit: true };
    }
  }
  return nextLoad(url, context);
}
