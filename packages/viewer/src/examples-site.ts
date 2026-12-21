/** Build the public examples with optional French and Roman look modules. */
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { serve } from "./server.ts";
import type { Look } from "precinct";

const [out, france, rome] = Bun.argv.slice(2);
if (!out || Boolean(france) !== Boolean(rome)) {
  throw new Error(
    "Usage: bun packages/viewer/src/examples-site.ts <new-directory> [<french-look> <roman-look>]",
  );
}

async function load(path?: string): Promise<Look | undefined> {
  if (!path) return undefined;
  const module = await import(pathToFileURL(resolve(path)).href);
  if (!module.default) throw new Error(`Missing default look in ${path}`);
  return module.default;
}

const french = await load(france);
const roman = await load(rome);
const looks = new Map([
  ["house", french],
  ["parish-church", french],
  ["priory", french],
  ["podium-temple", roman],
  ["public-baths", roman],
  ["distribution-tank", roman],
]);
const examples = join(import.meta.dir, "../../../examples");
const paths = [...looks.keys()].map((name) =>
  join(
    examples,
    name + (name === "parish-church" ? ".building.json" : ".scene.json"),
  ),
);
const viewer = await serve(paths, {
  host: "127.0.0.1",
  port: 0,
  look: (path) => looks.get(basename(path, ".building.json")),
  log: console.log,
});
try {
  await viewer.writeSite(out);
} finally {
  await viewer.stop();
}
