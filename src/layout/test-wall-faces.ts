import { describe, test } from "bun:test";
import type { Layout, Look, Model, Vec3, WallFace } from "../look.ts";
import plain from "../looks/plain/index.ts";
import type { BuildingModel } from "../model/types.ts";
import { exactJsonDigest } from "../test-golden.ts";
import { checkMesh, checkPieces } from "../mesh/data.ts";
import { checkOrder, orderSeeds, sourceOf } from "./test-order.ts";
import { inFace, inRing, ringArea, ringSegments } from "./arrangement.ts";
import { buildLayout } from "./build.ts";
import type { Lod } from "./facet.ts";
import { layOutAsFarAsBuilt as makeLayout, UnbuiltError } from "./index.ts";
import { trianglesOf } from "./test-closure.ts";
import { once } from "./test-exteriors.ts";
import { checkCoverage, randomOf } from "./test-coverage.ts";
import { checkReliefIntersections, faceFrame } from "./test-intersections.ts";
import { baselineUpdateHint, shellDigest } from "./test-shell-baselines.ts";
import { rectangle } from "./wall-faces.ts";
import { checkMassIsolation, checkRoofMasonry } from "./test-masonry.ts";
import { checkStairEnds } from "./test-stair-ends.ts";

const tolerance = 2e-5;
/** The checks that each model's layouts have passed, by level of detail and name. */
const passed = new WeakMap<BuildingModel, Set<string>>();

type Result = ReturnType<typeof makeLayout>;

/** The checks that every layout must pass, whatever else a test asks of it. */
const layoutChecks: Record<
  string,
  (model: BuildingModel, lod: Lod, result: Result) => void
> = {
  "has sound pieces and wall faces": (model, lod, { layout }) => {
    const problems = [
      ...checkPieces(layout),
      ...Object.values(layout.buffers).flatMap((buffer) => checkMesh(buffer)),
    ];
    if (problems.length > 0)
      throw new Error(`${model.id} (${lod}): ${JSON.stringify(problems)}`);
    checkWallFaces(layout, model.id);
  },
  "closes the joints of its roofs and masonry": (model, _, result) =>
    checkRoofMasonry(model, result.layout, result.unbuilt),
  "keeps each storey apart from a mass on another": (model, lod) => {
    if (lod === "full") checkMassIsolation(model);
  },
  "leaves the way on and off its stairs clear": (model, _, { layout }) =>
    checkStairEnds(model, layout),
  ...Object.fromEntries(
    orderSeeds.map((seed) => [
      `is the same in any order (${seed})`,
      (model: BuildingModel, lod: Lod, result: Result) =>
        checkOrder(model, lod, result, undefined, [seed]),
    ]),
  ),
  "can be dressed": (model, _, { layout }) =>
    checkDressings(layout, model.id, 1409),
};

function runCheck(
  name: string,
  model: BuildingModel,
  lod: Lod,
  result: Result,
): void {
  const names = passed.get(model) ?? new Set<string>();
  passed.set(model, names);
  const key = `${lod}/${name}`;
  if (names.has(key)) return;
  layoutChecks[name]?.(model, lod, result);
  names.add(key);
}

/**
 * Runs each check of a model's layout as a test of its own. The tests after it that lay the model
 * out do not repeat them.
 */
export function testLayout(label: string, model: BuildingModel, lod: Lod) {
  describe(`the layout of ${label} at ${lod} detail`, () => {
    const result = once(() => makeLayout(model, lod));
    for (const name of Object.keys(layoutChecks))
      test(name, () => runCheck(name, model, lod, result()));
  });
}

export function layOut(
  model: BuildingModel,
  lod: Lod,
  compareOrdinary = false,
): Layout {
  const { layout, unbuilt } = layOutAsFarAsBuilt(model, lod, compareOrdinary);
  if (unbuilt.length) throw new UnbuiltError(unbuilt);
  return layout;
}

export function layOutAsFarAsBuilt(
  model: BuildingModel,
  lod: Lod,
  compareOrdinary = false,
) {
  const result = makeLayout(model, lod);
  if (compareOrdinary) checkOrdinaryShell(model, result.layout);
  for (const name of Object.keys(layoutChecks))
    runCheck(name, model, lod, result);
  return result;
}

const baselineFile = Bun.file(
  new URL("./ordinary-shell-baselines.txt", import.meta.url),
);
const baselineText = (await baselineFile.exists())
  ? await baselineFile.text()
  : "";
const ordinaryShells = new Map(
  baselineText
    .split(/\r?\n/)
    .filter((line) => line && !line.startsWith("#"))
    .map((line) => {
      const [input, lod, shell] = line.split(" ");
      return [`${input}/${lod}`, shell];
    }),
);

function checkOrdinaryShell(model: BuildingModel, layout: Layout): void {
  const file = sourceOf(model);
  if (file === undefined)
    throw new Error("Missing source for ordinary shell comparison");
  const key = `${exactJsonDigest(file)}/${layout.lod}`;
  const baseline = ordinaryShells.get(key);
  if (baseline === undefined)
    throw new Error(
      `Missing ordinary shell baseline for ${model.id} (${key}). ${baselineUpdateHint}`,
    );
  if (shellDigest(layout) !== baseline)
    throw new Error(
      `Ordinary shell differs from its baseline for ${model.id} (${key}). ${baselineUpdateHint}`,
    );
}

function checkDressings(layout: Layout, building: string, seed: number): void {
  const random = randomOf(seed);
  const labels: string[] = [];
  const materials = { ...plain.materials };
  const constructions: NonNullable<Look["constructions"]> = {
    ...plain.constructions,
  };
  let index = 0;
  for (const { face } of layout.wallFaces) {
    constructions[face.construction] = {
      material: "masonry",
      dress(input) {
        if (!Bun.deepEquals(input, layout.wallFaces[index]?.face))
          throw new Error("The dressing input differs from the layout face");
        const tag = `test-wall-${index++}`;
        labels.push(tag);
        const material = `${tag}-panel`;
        const colour = { colour: [1, 1, 1] as [number, number, number] };
        materials[tag] = materials[material] = colour;
        const width = Math.max(...input.outline.map(([x]) => x));
        const top = Math.max(...input.outline.map(([, z]) => z));
        const x = (random() - 0.3) * width;
        const z = (random() - 0.3) * top;
        return {
          field: { material: tag },
          panels: [
            {
              material,
              outline: rectangle(
                x,
                x + width * (0.3 + random()),
                z,
                z + top * (0.3 + random()),
              ),
              projection: random() * input.projection,
            },
          ],
        };
      },
    };
  }
  const model = buildLayout(layout, { ...plain, constructions, materials });
  const label = `${building} (${layout.lod}), dressing seed ${seed}`;
  try {
    checkDressedCoverage(layout, model, labels);
    checkReliefIntersections(layout, model, (material) =>
      material.endsWith("-panel"),
    );
  } catch (error) {
    throw new Error(
      `${label}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

export function checkDressedCoverage(
  layout: Layout,
  model: Model,
  labels: string[],
): void {
  for (const [i, { face, pieces }] of layout.wallFaces.entries()) {
    const tag = labels[i];
    const { local } = faceFrame(face);
    // An invalid replacement leaves the ordinary face in the model.
    const fallback = model.missing.some(
      ({ feature, kind, reason }) =>
        feature === face.feature &&
        kind === face.construction &&
        reason.type === "invalid",
    );
    let triangles = trianglesOf(
      model.buffers,
      model.pieces.filter(
        ({ material }) => material === tag || material === `${tag}-panel`,
      ),
    );
    if (triangles.length === 0 && fallback) {
      const part = layout.pieces[pieces[0] as number]?.part;
      triangles = trianglesOf(
        model.buffers,
        model.pieces.filter(
          (p) =>
            p.feature === face.feature &&
            p.side === face.side &&
            p.part === part,
        ),
      ).filter(({ corners }) => {
        // The same wall can have separate coplanar faces above and below a roof.
        const points = corners.map(local);
        if (!points.every((p) => Math.abs(p[1]) <= tolerance)) return false;
        const centre = (axis: 0 | 2) =>
          points.reduce((sum, p) => sum + p[axis], 0) / 3;
        return inFace([centre(0), centre(2)], {
          outer: face.outline,
          holes: face.cuts,
        });
      });
    }
    const fronts = triangles
      .map(({ corners }) =>
        corners.map(([x, y, z]) => {
          const [u, , v] = local([x, y, z]);
          return [u, v] as [number, number];
        }),
      )
      .filter((ring) => Math.abs(ringArea(ring)) > 1e-10);
    if (fronts.length === 0)
      throw new Error(
        `${face.feature}: no dressed triangles; ${JSON.stringify(model.missing.filter(({ feature }) => feature === face.feature))}`,
      );
    checkCoverage(
      { outer: face.outline, holes: face.cuts },
      fronts,
      face.feature,
      tolerance * Math.max(1, Math.abs(ringArea(face.outline))),
    );
  }
}

interface ExposedSample {
  face: WallFace;
  space: string;
  part: "floor" | "slab" | "ceiling";
  x: number;
}

export function checkWallFaces(
  layout: Layout,
  label: string,
  exposed: ExposedSample[] = [],
): void {
  const requiredByStorey = new Map<
    WallFace["storeys"][number],
    ExposedSample[]
  >();
  for (const sample of exposed) {
    const { face, space, x, part } = sample;
    const storey = layout.wallFaces
      .find((record) => record.face === face)
      ?.face.storeys.find(
        (record) =>
          record.space === space && x >= record.from && x <= record.to,
      );
    if (storey === undefined)
      throw new Error(
        `${label}: missing face or storey for ${space} ${part} at x=${x}`,
      );
    const required = requiredByStorey.get(storey) ?? [];
    required.push(sample);
    requiredByStorey.set(storey, required);
  }
  const runs = new Map<
    string,
    { across: number; at: Vec3; station: number }[]
  >();
  const surfaces = new Map<
    string,
    { part: string; corners: [Vec3, Vec3, Vec3] }[]
  >();
  for (const {
    corners,
    piece: { feature, part },
  } of trianglesOf(
    layout.buffers,
    layout.pieces.filter(
      ({ part }) => part === "floor" || part === "slab" || part === "ceiling",
    ),
  )) {
    const list = surfaces.get(feature) ?? [];
    list.push({ part, corners });
    surfaces.set(feature, list);
  }
  for (const { face, pieces } of layout.wallFaces) {
    const { local, world } = faceFrame(face);
    const { run } = face;
    const description = `${label}, ${face.feature} ${face.face} at ${face.frame.origin}`;
    const fronts = trianglesOf(
      layout.buffers,
      pieces.flatMap((i) => layout.pieces[i] ?? []),
    )
      .map(({ corners }) => corners.map(local))
      .map((triangle) => {
        if (triangle.some(([, y]) => Math.abs(y) > tolerance))
          throw new Error(
            `${description}: wall triangle lies outside the face plane`,
          );
        return triangle.map(([x, , z]): [number, number] => [x, z]);
      });
    checkCoverage(
      { outer: face.outline, holes: face.cuts },
      fronts,
      description,
      tolerance * Math.max(1, Math.abs(ringArea(face.outline))),
    );
    const perimeter = ringSegments([face.outline, ...face.cuts]);
    for (const boundary of face.boundaries) {
      if (
        boundary.kind === "storey" ||
        boundary.kind === "jetty" ||
        boundary.kind === "step"
      )
        continue;
      for (const [x, z] of boundary.points) {
        const onEdge = perimeter.some(([[a, b], [c, d]]) => {
          const length = Math.hypot(c - a, d - b);
          if (length < tolerance) return Math.hypot(x - a, z - b) <= tolerance;
          const along = ((x - a) * (c - a) + (z - b) * (d - b)) / length;
          const off = ((x - a) * (d - b) - (z - b) * (c - a)) / length;
          return (
            Math.abs(off) <= tolerance &&
            along >= -tolerance &&
            along <= length + tolerance
          );
        });
        if (!onEdge)
          throw new Error(
            `${description}: ${boundary.kind} leaves the built outline at ${x},${z}`,
          );
      }
    }
    for (const storey of face.storeys) {
      const profiles = [
        [
          "floor",
          [
            [storey.from, storey.floor],
            [storey.to, storey.floor],
          ],
        ],
        ["slab", storey.underside],
        ["ceiling", storey.ceiling ?? []],
      ] as const;
      const triangles = (surfaces.get(storey.space) ?? []).map(
        ({ part, corners }) => ({
          part,
          triangle: corners.map(local),
        }),
      );
      for (const [part, profile] of profiles) {
        const intervals = profile
          .slice(1)
          .map(([x, z], i) => {
            const [left, bottom] = profile[i] as readonly [number, number];
            return { left, right: x, bottom, top: z };
          })
          .filter(({ left, right }) => right - left >= tolerance);
        const required = (requiredByStorey.get(storey) ?? []).filter(
          (p) => p.part === part,
        );
        for (const { x } of required) {
          if (!intervals.some(({ left, right }) => x >= left && x <= right))
            throw new Error(
              `${description}: missing ${part} profile at x=${x}`,
            );
        }
        const samples = [
          ...intervals.map(({ left, right }) => ({
            x: (left + right) / 2,
            required: false,
          })),
          ...required.map(({ x }) => ({ x, required: true })),
        ];
        for (const { x, required } of samples) {
          const interval = intervals.find(
            ({ left, right }) => x >= left && x <= right,
          );
          if (interval === undefined) continue;
          const { left, right, bottom, top } = interval;
          const z = bottom + ((x - left) / (right - left)) * (top - bottom);
          const y = storey.side === "near" ? -0.003 : face.thickness + 0.003;
          let hit = false;
          for (const entry of triangles) {
            if (entry.part !== part) continue;
            const ring = entry.triangle.map(([u, v]): [number, number] => [
              u,
              v,
            ]);
            const area = ringArea(ring);
            if (Math.abs(area) < tolerance * tolerance || !inRing([x, y], ring))
              continue;
            hit = true;
            const weights = ring.map(
              (p, k) =>
                ringArea([[x, y], p, ring[(k + 1) % 3] as [number, number]]) /
                area,
            );
            const built = weights.reduce(
              (sum, weight, k) =>
                sum + weight * (entry.triangle[(k + 2) % 3]?.[2] ?? 0),
              0,
            );
            if (Math.abs(built - z) > tolerance)
              throw new Error(
                `${description}: ${storey.space} ${part} at x=${x} reports ${z}, built ${built}`,
              );
          }
          if (required && !hit)
            throw new Error(`${description}: missing built ${part} at x=${x}`);
        }
      }
    }
    const samples = runs.get(run.id) ?? [];
    const [id, start, centre, radius] = JSON.parse(run.id);
    const straight =
      Array.isArray(id) && Array.isArray(start) && Array.isArray(centre);
    const heading = straight
      ? Math.atan2(centre[1] - start[1], centre[0] - start[0])
      : 0;
    const closed =
      Array.isArray(centre) &&
      typeof radius === "number" &&
      Math.abs(run.length - 2 * Math.PI * radius) < tolerance;
    for (const [x, z] of face.outline) {
      const at = world(x, z);
      const station = run.start + run.direction * run.scale * x;
      const across = at[0] * Math.cos(heading) + at[1] * Math.sin(heading);
      for (const earlier of samples) {
        // Opposite faces of a straight run share stations across the wall's thickness.
        const separation = straight
          ? Math.abs(across - earlier.across)
          : Math.hypot(at[0] - earlier.at[0], at[1] - earlier.at[1]);
        if (separation > tolerance) continue;
        const difference = Math.abs(station - earlier.station);
        if (
          difference > tolerance &&
          !(closed && Math.abs(difference - run.length) < tolerance)
        )
          throw new Error(
            `${description}: incompatible stations ${station} and ${earlier.station} at ${at}`,
          );
      }
      samples.push({ across, at, station });
    }
    runs.set(run.id, samples);
  }
}
