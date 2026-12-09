import { AsyncLocalStorage } from "node:async_hooks";

const scope = new AsyncLocalStorage<typeof fetch>();
let original: typeof fetch | undefined;
const router: typeof fetch = (input, init) => {
  const scoped = scope.getStore();
  // Leave the scope so a Host transport built on the global fetch reaches the
  // original implementation instead of recursing into itself.
  return scoped ? scope.exit(() => scoped(input, init)) : original!(input, init);
};

/** Pi 0.83's Google adapter rejects `options.fetch` and @google/genai 1.52
 * calls the global fetch. Route only requests started inside `run` to
 * `requestFetch`; every other caller keeps the current global. Remove once Pi
 * forwards `options.fetch` to @google/genai (Pi >= 1.6). */
export function withScopedGlobalFetch<T>(requestFetch: typeof fetch, run: () => T): T {
  // Re-wrap whenever something (tests, other libraries) replaced the global.
  if (globalThis.fetch !== router) {
    original = globalThis.fetch;
    globalThis.fetch = router;
  }
  return scope.run(requestFetch, run);
}
