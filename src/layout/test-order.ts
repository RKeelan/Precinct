import type { BuildingFile } from "../format/building.ts";
import type {
  Layout,
  LayoutPiece,
  Look,
  LookInput,
  WallFace,
} from "../look.ts";
import plain from "../looks/plain/index.ts";
import { featureMembers } from "../model/identifiers.ts";
import { resolve as resolveFile } from "../model/resolve.ts";
import type { BuildingModel } from "../model/types.ts";
import { buildLayout } from "./build.ts";
import type { Lod } from "./facet.ts";
import { layOutAsFarAsBuilt } from "./index.ts";
import { seedOf } from "./placements.ts";
import { randomOf } from "./test-coverage.ts";
import { trianglesOf } from "./test-closure.ts";
import { once } from "./test-exteriors.ts";

const files = new WeakMap<BuildingModel, BuildingFile>();
const checked = new Set<string>();
const dictionaries = new Set([
  ...featureMembers.map(([name]) => name),
  "buildings",
  "wings",
  "areas",
  "dormers",
  "levels",
]);

export function resolve(file: BuildingFile) {
  const result = resolveFile(file);
  files.set(result.building, file);
  return result;
}

export function sourceOf(model: BuildingModel): BuildingFile | undefined {
  return files.get(model);
}

function permute(
  file: BuildingFile,
  seed: number,
  names: Map<string, string>,
): BuildingFile {
  const random = randomOf(seed);
  const visit = (value: unknown, member?: string): unknown => {
    if (
      typeof value === "string" &&
      member !== undefined &&
      spaceReferences.has(member)
    )
      return names.get(value) ?? value;
    if (Array.isArray(value)) return value.map((entry) => visit(entry));
    if (value === null || typeof value !== "object") return value;
    const entries = Object.entries(value);
    for (
      let i =
        member !== undefined && dictionaries.has(member)
          ? entries.length - 1
          : 0;
      i > 0;
      i--
    ) {
      const j = Math.floor(random() * (i + 1));
      [entries[i], entries[j]] = [
        entries[j] as [string, unknown],
        entries[i] as [string, unknown],
      ];
    }
    return Object.fromEntries(
      entries.map(([key, child]) => [
        member === "openings" || member === "spaces"
          ? (names.get(key) ?? key)
          : key,
        visit(child, key),
      ]),
    );
  };
  return visit(file) as BuildingFile;
}

const spaceReferences = new Set(["on", "in", "over"]);

function recorded(layout: Layout) {
  const inputs: LookInput<WallFace>[] = [];
  const look: Look = {
    ...plain,
    kinds: {},
    constructions: Object.fromEntries(
      layout.wallFaces.map(({ face }) => [
        face.construction,
        {
          material: "masonry",
          dress(input: LookInput<WallFace>) {
            inputs.push(input);
          },
        },
      ]),
    ),
  };
  buildLayout({ ...layout, placements: [] }, look);
  return inputs;
}

function normalise(value: unknown): unknown {
  if (typeof value === "number") return Math.round(value * 1e6) / 1e6 || 0;
  if (Array.isArray(value)) return value.map(normalise);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, member]) => [key, normalise(member)]),
  );
}

function canonical(
  layout: Layout,
  inputs: LookInput<WallFace>[],
  names: Map<string, string>,
) {
  const name = (value: string) => {
    const separator = value.indexOf(":");
    const id = separator < 0 ? value : value.slice(0, separator);
    const base = names.get(id);
    if (base !== undefined)
      return base + (separator < 0 ? "" : value.slice(separator));
    for (const [prefix, original] of names) {
      if (value.startsWith(`${prefix}-`))
        return original + value.slice(prefix.length);
    }
    return value;
  };
  const sorted = (values: unknown[]) =>
    values.map((v) => JSON.stringify(normalise(v))).sort();
  const triangles = layout.pieces
    .flatMap((piece) => {
      const buffer = layout.buffers[piece.material];
      if (buffer === undefined) return [];
      const owner = [
        name(piece.feature),
        piece.material,
        piece.part,
        piece.side,
        piece.wallPart,
      ].join("/");
      const result: string[] = [];
      for (let i = piece.start; i < piece.start + piece.count; i += 3) {
        const corners = [i, i + 1, i + 2].map((j) => {
          const v = buffer.indices[j] as number;
          return [
            ...buffer.positions.subarray(3 * v, 3 * v + 3),
            ...buffer.normals.subarray(3 * v, 3 * v + 3),
            ...buffer.uvs.subarray(2 * v, 2 * v + 2),
            ...buffer.colours.subarray(3 * v, 3 * v + 3),
          ]
            .map((n) => Math.round(n * 1e6))
            .join(",");
        });
        const first = corners.indexOf([...corners].sort()[0] as string);
        result.push(
          `${owner}|${[...corners.slice(first), ...corners.slice(0, first)].join("|")}`,
        );
      }
      return result;
    })
    .sort();
  return {
    triangles,
    placements: sorted(
      layout.placements.map((p) => ({
        ...p,
        feature: name(p.feature),
        seed: seedOf(name(p.feature)),
        buildingSeed: seedOf(name(p.building)),
      })),
    ),
    faces: sorted(
      inputs.map((face) => ({
        ...face,
        seed: seedOf(name(face.feature)),
        buildingSeed: seedOf(name(face.building)),
        holes: face.holes.map((hole) => ({
          ...hole,
          feature: name(hole.feature),
        })),
      })),
    ),
  };
}

/** The orders that `checkOrder` tries, each a seed. The last also renames the openings. */
export const orderSeeds = [713, 997, 1291];

/** What the layouts in other orders are compared with, for each layout in the file's own order. */
const baselines = new WeakMap<Layout, ReturnType<typeof baselineOf>>();

function baselineOf(layout: Layout) {
  const inputs = once(() => recorded(layout));
  return {
    inputs,
    canonical: once(() => canonical(layout, inputs(), new Map())),
  };
}

/** Checks that a layout is the same with the features of its file in the orders that `seeds` give. */
export function checkOrder(
  model: BuildingModel,
  lod: Lod,
  baseline: ReturnType<typeof layOutAsFarAsBuilt>,
  mutate?: (inputs: LookInput<WallFace>[]) => LookInput<WallFace>[],
  seeds: readonly number[] = orderSeeds,
): void {
  const file = files.get(model);
  if (file === undefined) return;
  const original = JSON.stringify(file);
  const keyOf = (seed: number) => `${lod}/${seed}/${original}`;
  const wanted = seeds.filter(
    (seed) => mutate !== undefined || !checked.has(keyOf(seed)),
  );
  if (wanted.length === 0) return;
  const known = baselines.get(baseline.layout) ?? baselineOf(baseline.layout);
  baselines.set(baseline.layout, known);
  const openings = [...model.features.values()]
    .filter(({ sort }) => sort === "opening")
    .map(({ id }) => id)
    .sort();
  const tried = new Set([original]);
  for (const seed of orderSeeds) {
    const rename = new Map(
      seed === 1291
        ? openings.map((id, i) => [
            id,
            `permuted-opening-${String(openings.length - i).padStart(4, "0")}`,
          ])
        : [],
    );
    const variant = permute(file, seed, rename);
    const serial = JSON.stringify(variant);
    if (tried.has(serial)) continue;
    tried.add(serial);
    if (!wanted.includes(seed)) continue;
    const changed = resolveFile(variant);
    const label = `${model.id} (${lod}), seed ${seed}`;
    if (!changed.ok)
      throw new Error(
        `${label}: permutation did not resolve: ${JSON.stringify(changed.findings)}`,
      );
    const { layout } = layOutAsFarAsBuilt(changed.building, lod);
    const seen = (mutate ?? ((inputs) => inputs))(recorded(layout));
    if (
      Bun.deepEquals(layout, baseline.layout) &&
      Bun.deepEquals(seen, known.inputs())
    )
      continue;
    const expected = known.canonical();
    const actual = canonical(
      layout,
      seen,
      new Map([...rename].map(([a, b]) => [b, a])),
    );
    for (const key of ["triangles", "placements", "faces"] as const) {
      if (!Bun.deepEquals(actual[key], expected[key])) {
        const i = expected[key].findIndex(
          (entry, j) => entry !== actual[key][j],
        );
        throw new Error(
          `${label}: ${key} differ (${expected[key].length} vs ${actual[key].length}); expected ${expected[key][i]}, got ${actual[key][i]}`,
        );
      }
    }
  }
  if (mutate === undefined) for (const seed of wanted) checked.add(keyOf(seed));
}

/** A shared wall may change owner when its two source spaces change sort order. */
export function checkSharedWallOrder(
  model: BuildingModel,
  spaces: [string, string],
  onSharedWall: (face: LookInput<WallFace>) => boolean,
  mutate?: (faces: LookInput<WallFace>[]) => LookInput<WallFace>[],
  mutateShell?: (layout: Layout, shared: number[]) => void,
): void {
  const file = files.get(model);
  if (file === undefined) throw new Error("Missing source file");
  const [first, second] = spaces;
  const renamed = resolveFile(
    permute(
      file,
      713,
      new Map([
        [first, second],
        [second, first],
      ]),
    ),
  );
  if (!renamed.ok) throw new Error(JSON.stringify(renamed.findings));
  const shared = (building: BuildingModel, swap = false) => {
    const { layout } = layOutAsFarAsBuilt(building, "full");
    const faces = recorded(layout).filter(onSharedWall);
    const records = layout.wallFaces.filter(({ face }) => onSharedWall(face));
    if (swap)
      mutateShell?.(
        layout,
        records.flatMap(({ pieces }) => pieces),
      );
    const shell = records
      .map(({ face, pieces }) => ({
        frame: JSON.stringify(normalise(face.frame)),
        triangles: trianglesOf(
          layout.buffers,
          pieces.map((i) => layout.pieces[i] as LayoutPiece),
        )
          .map(({ corners }) => {
            const points = corners.map((p) => JSON.stringify(normalise(p)));
            const first = points.indexOf([...points].sort()[0] as string);
            return [...points.slice(first), ...points.slice(0, first)].join(
              "|",
            );
          })
          .sort(),
      }))
      .sort((a, b) => a.frame.localeCompare(b.frame));
    return { faces, shell };
  };
  const baseline = shared(model);
  const swapped = shared(renamed.building, true);
  const before = baseline.faces;
  const variants = mutate?.(swapped.faces) ?? swapped.faces;
  if (before.length !== 2 || variants.length !== 2)
    throw new Error("Expected both sides of the shared wall");
  const geometry = (faces: LookInput<WallFace>[]) =>
    faces
      .map(({ frame, outline, cuts, construction, thickness }) =>
        JSON.stringify(
          normalise({ frame, outline, cuts, construction, thickness }),
        ),
      )
      .sort();
  if (!Bun.deepEquals(geometry(before), geometry(variants)))
    throw new Error("Shared wall geometry or construction changed");
  if (!Bun.deepEquals(baseline.shell, swapped.shell))
    throw new Error("Shared wall shell triangles changed");
  for (const face of before) {
    const other = variants.find(({ frame }) =>
      Bun.deepEquals(normalise(face.frame), normalise(frame)),
    );
    if (other === undefined || other.face === face.face)
      throw new Error("Expected shared wall ownership to change sides");
  }
}
