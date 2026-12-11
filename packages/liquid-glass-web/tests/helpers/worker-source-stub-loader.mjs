// Node module hook for importing package source in tests: `./entry.ts?worker-source` is a tsup build
// plugin (the bundled Tier 2 worker as a string), so here it resolves to an empty string module.
export async function resolve(specifier, context, nextResolve) {
  if (specifier.endsWith("?worker-source")) {
    return { url: "data:text/javascript,export default %22%22;", shortCircuit: true };
  }
  return nextResolve(specifier, context);
}
