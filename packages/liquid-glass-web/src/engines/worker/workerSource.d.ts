/** `import source from "./entry.ts?worker-source"`: the entry bundled into one classic-worker script (see `tsup.config.ts`). */
declare module "*?worker-source" {
  const source: string;
  export default source;
}
