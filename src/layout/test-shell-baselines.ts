import church from "../../examples/parish-church.building.json";
import house from "../../examples/house.building.json";
import { parseBuilding } from "../format/parse.ts";
import type { Layout } from "../look.ts";
import { resolve } from "../model/resolve.ts";
import { exactJsonDigest } from "../test-golden.ts";
import type { Lod } from "./facet.ts";
import { layOutAsFarAsBuilt } from "./index.ts";
import { trianglesOf } from "./test-closure.ts";

export const baselineUpdateHint =
  "A difference is expected only when the change intentionally alters the ordinary shell. In that case, run `bun run baselines`.";

export function houseWithHalfCellar(input = house): typeof house {
  const file = structuredClone(input);
  file.buildings.house.spaces.cellar.outline.rect = [0, 5, 5.5, 3.5];
  return file;
}

type ShellCase = readonly [lod: Lod, input: unknown];

/** The canonical shell cases, including the live example files and their variants. */
export async function ordinaryShellCases(
  houseInput = house,
): Promise<ShellCase[]> {
  const fixtures = await Bun.file(
    new URL("./ordinary-shell-cases.jsonl", import.meta.url),
  ).text();
  return [
    ["full", houseInput],
    ["full", houseWithHalfCellar(houseInput)],
    ["full", church],
    ...fixtures
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as ShellCase),
  ];
}

export function shellBaseline([lod, input]: ShellCase): string {
  const parsed = parseBuilding(input);
  if (!parsed.ok)
    throw new Error(`Invalid shell case: ${JSON.stringify(parsed.findings)}`);
  const resolved = resolve(parsed.file);
  if (!resolved.ok)
    throw new Error(
      `Unresolved shell case: ${JSON.stringify(resolved.findings)}`,
    );
  const { layout } = layOutAsFarAsBuilt(resolved.building, lod);
  return `${exactJsonDigest(parsed.file)} ${lod} ${shellDigest(layout)}`;
}

export function formatShellBaselines(
  cases: ShellCase[],
  baselineOf = shellBaseline,
): string {
  return [
    "# SHA-256 digests of the attributed, oriented triangle sets for the ordinary shell.",
    "# Columns are building file SHA-256, level of detail, and triangle-set SHA-256.",
    "# Regenerate with bun run baselines.",
    ...cases.map((entry) => baselineOf(entry)).sort(),
    "",
  ].join("\n");
}

/** Hash the attributed, oriented triangle set independently of buffer and piece order. */
export function shellDigest(layout: Layout): string {
  const triangles = new Set<string>();
  for (const {
    piece,
    corners: [a, b, c],
  } of trianglesOf(layout.buffers, layout.pieces)) {
    const corners = [
      [a, b, c],
      [b, c, a],
      [c, a, b],
    ]
      .map((triangle) => JSON.stringify(triangle))
      .sort()[0];
    triangles.add(
      JSON.stringify([
        piece.feature,
        piece.part,
        piece.side,
        piece.material,
        corners,
      ]),
    );
  }
  return exactJsonDigest([...triangles].sort());
}
