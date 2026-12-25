// `__PACKAGE_VERSION__` is replaced with the `version` in package.json when the
// package is built (tsup.config.ts) and when its tests run (vitest.config.ts),
// so the version is written down in one place only.
declare const __PACKAGE_VERSION__: string | undefined;

/** The version of `@spiceai/spice-ai-provider`. */
export const VERSION: string =
  typeof __PACKAGE_VERSION__ !== "undefined"
    ? __PACKAGE_VERSION__
    : "0.0.0-unknown";
