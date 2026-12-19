import "./generate-validators.ts";

import house from "../examples/house.building.json";
import church from "../examples/parish-church.building.json";
import { parseBuilding } from "../src/format/parse.ts";
import { writeGltf } from "../src/gltf/index.ts";
import { buildLayout } from "../src/layout/build.ts";
import { layOutAsFarAsBuilt } from "../src/layout/index.ts";
import plain from "../src/looks/plain/index.ts";
import { resolve } from "../src/model/resolve.ts";
import { glbGolden } from "../src/test-golden.ts";

const example = process.argv[2] ?? "church";
if (example !== "church" && example !== "house") {
  throw new Error("Usage: bun run golden:pieces [church|house]");
}
const parsed = parseBuilding(example === "church" ? church : house);
if (!parsed.ok) throw new Error(`Could not parse ${example}`);
const resolved = resolve(parsed.file);
if (!resolved.ok) throw new Error(`Could not resolve ${example}`);
const { layout } = layOutAsFarAsBuilt(resolved.building, "full");
const { pieces } = glbGolden(
  await writeGltf(buildLayout(layout, plain), {}),
  true,
);
for (const piece of pieces) console.log(JSON.stringify(piece));
