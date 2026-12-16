/**
 * Builds the package: the library, and the plain look as a module of its own, as ES modules for
 * browsers and workers, the `precinct` command for Bun, and the declarations of the public API. It writes them to `dist/`,
 * or to the directory given as its argument, which it empties first.
 *
 * The library is bundled with everything it uses except its dependencies and peer dependencies,
 * so that a page without a bundler needs an import map entry only for those.
 */

import { rm } from "node:fs/promises";
import { resolve } from "node:path";
import { $ } from "bun";
import "./generate-validators.ts";

const root = resolve(import.meta.dir, "..");
const outdir = resolve(process.argv[2] ?? `${root}/dist`);

const manifest: {
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
} = await Bun.file(`${root}/package.json`).json();
const external = Object.keys({
  ...manifest.dependencies,
  ...manifest.peerDependencies,
});

const tsc = Bun.which("tsc", { PATH: `${root}/node_modules/.bin` });
if (tsc === null) throw new Error("tsc is not installed; run bun install");

await rm(outdir, { recursive: true, force: true });

for (const { entry, target } of [
  { entry: "index.ts", target: "browser" },
  { entry: "looks/plain/index.ts", target: "browser" },
  { entry: "cli.ts", target: "bun" },
] as const) {
  const result = await Bun.build({
    entrypoints: [`${root}/src/${entry}`],
    outdir: resolve(outdir, entry, ".."),
    target,
    format: "esm",
    minify: true,
    sourcemap: "linked",
    external,
  });
  if (!result.success) {
    for (const log of result.logs) console.error(log);
    process.exit(1);
  }
}

await $`${tsc} -p ${root}/tsconfig.build.json --outDir ${outdir}`;
