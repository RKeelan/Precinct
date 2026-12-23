/**
 * The check of a landmark's drawings after a packager has compressed them, against the export they
 * were made from. See `docs/specs/landmark.md`.
 */

import { type Finding, isError } from "../findings.ts";
import type { LandmarkClass } from "../format/landmark.ts";
import {
  around,
  type Box,
  type Coordinates,
  type GlbDrawing,
  GlbError,
  type GlbMaterial,
  type MaterialValue,
  readGlb,
} from "../gltf/read.ts";
import { checkLimits, landmarkLimits, type Level, levels } from "./budget.ts";

/** How far a side of the box round a material may move, in metres. */
export const BOUNDS_TOLERANCE = 0.01;
/** How far a material's value may change. */
export const VALUE_TOLERANCE = 0.0001;
/** How far the limits of texture coordinates may move, as a fraction of their range. */
export const COORDINATE_TOLERANCE = 0.001;
/** What a vertex takes in memory, in bytes. */
export const VERTEX_BYTES = 48;

/** How far the bounds of a placement record may be from those of its own drawings, in metres. */
const PLACEMENT_TOLERANCE = 0.001;

/** The files that `precinct build --exteriors` writes for a landmark. */
export interface ExportedLandmark extends Record<Level, Uint8Array> {
  /** The parsed `<name>.report.json`. */
  report: unknown;
  /** The parsed `<name>.placement.json`. */
  placement: unknown;
}

export interface PackedCheck {
  /** What is wrong. A warning is something that the check cannot settle. */
  findings: Finding[];
  /** What the packed pair uses, where its files can be read and are the right way round. */
  packed?: PackedReport;
}

export interface PackedReport extends Record<
  Level,
  { triangles: number; materials: number }
> {
  class: LandmarkClass;
  /** The bytes of the two files without their textures. */
  download: number;
  /** The bytes that the geometry takes in memory, estimated. */
  resident: number;
}

/** Checks a packed pair of drawings against the export it was made from and its class's limits. */
export function checkPacked(
  exported: ExportedLandmark,
  packed: Record<Level, Uint8Array>,
): PackedCheck {
  const findings: Finding[] = [];
  const fail: Fail = (message) => {
    findings.push({
      category: "consistency",
      message,
    });
  };
  const source = readPair(exported, "exported", fail);
  const target = readPair(packed, "packed", fail);
  if (source === undefined || target === undefined) return { findings };
  const landmarkClass = checkExport(source, exported, fail);
  if (landmarkClass === undefined) return { findings };

  const differences = compare(source, target);
  const crossed = compare(source, { near: target.mid, mid: target.near });
  if (differences.some(isError) && !crossed.some(isError)) {
    fail("the packed near and mid drawings are the wrong way round");
    return { findings };
  }
  findings.push(...differences);

  const report: PackedReport = {
    class: landmarkClass,
    near: countsOf(target.near),
    mid: countsOf(target.mid),
    download: sum(target, (d) => d.bytes - d.textureBytes),
    resident: sum(target, (d) => d.vertices * VERTEX_BYTES + d.indexBytes),
  };
  findings.push(...checkLimits(report));
  for (const [what, use] of [
    ["download", "to download"],
    ["resident", "in memory"],
  ] as const) {
    const limit = landmarkLimits[landmarkClass][what];
    if (report[what] > limit)
      fail(
        `packed pair: ${report[what]} bytes ${use}, over the ${landmarkClass} limit of ${limit}`,
      );
  }
  return { findings, packed: report };
}

type Fail = (message: string) => void;

/** What the check warns of. Each is one finding to a drawing, which lists the materials. */
const warnings = {
  texture: "no texture, so the receiver must supply one",
  coordinates:
    "texture coordinates that cannot be checked, since they are compressed floating-point numbers with no min and max",
  colours:
    "vertex colours that the export does not have, and that must all be white",
};
type Warn = (kind: keyof typeof warnings, material: string) => void;
type Pair = Record<Level, GlbDrawing>;

function sum(pair: Pair, of: (drawing: GlbDrawing) => number): number {
  return levels.reduce((total, level) => total + of(pair[level]), 0);
}

function readPair(
  files: Record<Level, Uint8Array>,
  which: string,
  fail: Fail,
): Pair | undefined {
  const [near, mid] = levels.map((level) => {
    try {
      return readGlb(files[level]);
    } catch (error) {
      if (!(error instanceof GlbError)) throw error;
      fail(`the ${which} ${level} drawing ${error.message}`);
      return undefined;
    }
  });
  return near && mid && { near, mid };
}

/** The triangles of a drawing, and the names of the materials they are drawn in. */
function countsOf({ materials }: GlbDrawing): {
  triangles: number;
  materials: number;
} {
  return {
    triangles: materials.reduce((total, m) => total + m.triangles, 0),
    materials: new Set(materials.map((m) => m.name)).size,
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Checks that the files of an export belong together, and returns the landmark's class. */
function checkExport(
  drawings: Pair,
  { report, placement }: ExportedLandmark,
  fail: Fail,
): LandmarkClass | undefined {
  const landmarkClass = isObject(report) ? report.class : undefined;
  if (landmarkClass !== "standard" && landmarkClass !== "compound") {
    fail("the export report does not state a class");
    return undefined;
  }
  for (const level of levels) {
    if (drawings[level].compressed) {
      fail(`the exported ${level} drawing is compressed`);
      return undefined;
    }
    const stated = (report as Record<string, unknown>)[level];
    const counts = countsOf(drawings[level]);
    if (
      !isObject(stated) ||
      stated.triangles !== counts.triangles ||
      stated.materials !== counts.materials
    )
      fail(`the export report is not of the exported ${level} drawing`);
  }
  const { min, max } = around(
    levels.flatMap((level) => drawings[level].materials.map((m) => m.bounds)),
  ) as { min: [number, number, number]; max: [number, number, number] };
  // The plot's (x, y, z) is written as (x, z, -y).
  const box = [
    [min[0], -max[2], min[1]],
    [max[0], -min[2], max[1]],
  ];
  const bounds = isObject(placement) ? placement.bounds : undefined;
  const matches = box.every((corner, i) =>
    corner.every((value, axis) => {
      const side: unknown = Array.isArray(bounds) ? bounds[i] : undefined;
      return (
        Array.isArray(side) &&
        Math.abs(side[axis] - value) <= PLACEMENT_TOLERANCE
      );
    }),
  );
  if (!matches) fail("the placement record is not of the exported drawings");
  return landmarkClass;
}

function compare(source: Pair, target: Pair): Finding[] {
  return levels.flatMap((level) => {
    const findings: Finding[] = [];
    const add = (message: string, severity?: "warning") => {
      findings.push({
        category: "consistency",
        message: `${level} drawing: ${message}`,
        ...(severity === undefined ? {} : { severity }),
      });
    };
    const warned: Record<keyof typeof warnings, string[]> = {
      texture: [],
      coordinates: [],
      colours: [],
    };
    compareDrawings(
      source[level],
      target[level],
      (message) => add(message),
      (kind, material) => warned[kind].push(material),
    );
    for (const kind of ["texture", "coordinates", "colours"] as const)
      if (warned[kind].length > 0)
        add(`${warnings[kind]}: ${warned[kind].join(", ")}`, "warning");
    return findings;
  });
}

function compareDrawings(
  source: GlbDrawing,
  target: GlbDrawing,
  fail: Fail,
  warn: Warn,
): void {
  const named = Map.groupBy(target.materials, (material) => material.name);
  for (const material of source.materials) {
    const found = named.get(material.name);
    if (found !== undefined) {
      compareMaterial(material, found, fail, warn);
      continue;
    }
    const twin = source.materials.find(
      (other) =>
        other !== material &&
        named.has(other.name) &&
        differencesIn(material.values, other.values).length === 0,
    );
    fail(
      `the material ${material.name} is missing${twin === undefined ? "" : `, and may be merged into ${twin.name}, which has the same values`}`,
    );
  }
  for (const name of named.keys())
    if (!source.materials.some((material) => material.name === name))
      fail(`the material ${name} is not in the export`);

  if (target.lod !== undefined && target.lod !== source.lod)
    fail(`its level of detail is ${target.lod}, not ${source.lod}`);
}

/** Compares a material with those of its name in the packed file, which may have split it. */
function compareMaterial(
  source: GlbMaterial,
  parts: GlbMaterial[],
  fail: Fail,
  warn: Warn,
): void {
  const { name } = source;
  const triangles = parts.reduce((total, part) => total + part.triangles, 0);
  if (triangles !== source.triangles)
    fail(`${name} has ${triangles} triangles, not ${source.triangles}`);

  const bounds = around(parts.map((part) => part.bounds));
  if (!near(bounds, source.bounds, () => BOUNDS_TOLERANCE))
    fail(
      `the bounds of ${name} are ${show(bounds)}, not ${show(source.bounds)}`,
    );

  for (const difference of new Set(
    parts.flatMap((part) => differencesIn(source.values, part.values)),
  ))
    fail(`${name}: ${difference}`);

  compareTextures(source, parts, fail, warn);

  const colours = parts.flatMap((part) => part.colours);
  const primitives = parts.reduce((total, part) => total + part.primitives, 0);
  if (source.colours.length > 0 && colours.length < primitives)
    fail(`${name} has lost its vertex colours`);
  for (const colour of colours) {
    if (colour.known === "nothing") {
      fail(
        `the vertex colours of ${name} cannot be checked: they are compressed floating-point numbers with no min and max`,
      );
      break;
    }
    const { min, max } = colour.box;
    if (![...min, ...max].every((value) => value >= 0 && value <= 1)) {
      fail(`the vertex colours of ${name} are not all from 0 to 1`);
      break;
    }
    if (source.colours.length === 0 && !min.every((value) => value === 1)) {
      if (colour.known === "values")
        fail(`${name} has vertex colours that the export does not`);
      else warn("colours", name);
      break;
    }
  }
}

function compareTextures(
  source: GlbMaterial,
  parts: GlbMaterial[],
  fail: Fail,
  warn: Warn,
): void {
  const { name } = source;
  if (source.texture === undefined) {
    if (parts.some((part) => part.texture !== undefined))
      fail(`${name} has a texture that the export does not`);
    return;
  }
  const textured = parts.flatMap((part) =>
    part.texture === undefined ? [] : [part.texture],
  );
  if (textured.length < parts.length) warn("texture", name);
  for (const difference of new Set(
    textured.flatMap((texture) =>
      differencesIn(source.texture as Record<string, MaterialValue>, texture),
    ),
  ))
    fail(`${name}: ${difference}`);

  const coordinates = parts.flatMap((part) => part.coordinates);
  const primitives = parts.reduce((total, part) => total + part.primitives, 0);
  if (coordinates.length < primitives)
    fail(`${name} has lost its texture coordinates`);
  else {
    if (coordinates.some((c) => c.known === "nothing"))
      warn("coordinates", name);
    compareCoordinates(source.coordinates, coordinates, (problem) =>
      fail(`the texture coordinates of ${name} ${problem}`),
    );
  }
}

function compareCoordinates(
  source: Coordinates[],
  target: Coordinates[],
  fail: Fail,
): void {
  if (target.some((c) => c.integers && !c.transformed)) {
    fail("are integers with no texture transform, so their scale is lost");
    return;
  }
  const known = target.filter((c) => c.known !== "nothing");
  if (known.length === 0) return;

  const from = around(source.flatMap(boxOf));
  const tolerance = from.max.map(
    (high, axis) =>
      COORDINATE_TOLERANCE * Math.max(1, high - (from.min[axis] as number)),
  );
  if (
    known.some(
      (c) =>
        c.known === "limits" &&
        c.step.some((step, axis) => step / 2 > (tolerance[axis] as number)),
    )
  ) {
    fail("are too coarse, or have the wrong scale");
    return;
  }
  const covers = (outer: Box, inner: Box) =>
    tolerance.every(
      (slack, axis) =>
        (outer.min[axis] as number) <= (inner.min[axis] as number) + slack &&
        (outer.max[axis] as number) >= (inner.max[axis] as number) - slack,
    );
  const to = around(known.flatMap(boxOf));
  // Integers can stand for more than they do, so only values have to be within the export's range.
  const values = known.filter((c) => c.known === "values");
  if (
    values.some((c) => !boxOf(c).every((box) => covers(from, box))) ||
    (known.length === target.length && !covers(to, from))
  )
    fail(`run over ${show(to)}, not ${show(from)}`);
}

function boxOf(coordinates: Coordinates): Box[] {
  return coordinates.known === "nothing" ? [] : [coordinates.box];
}

/** Whether two boxes agree. A side that is not a number agrees with nothing. */
function near(a: Box, b: Box, tolerance: (axis: number) => number): boolean {
  return (["min", "max"] as const).every((side) =>
    a[side].every(
      (value, axis) =>
        Math.abs(value - (b[side][axis] as number)) <= tolerance(axis),
    ),
  );
}

/** Each value that differs, as in `opacity is 0.5, not 0.3`. */
function differencesIn(
  source: Record<string, MaterialValue>,
  target: Record<string, MaterialValue>,
): string[] {
  const agree = (a: MaterialValue | undefined, b: MaterialValue | undefined) =>
    typeof a === "number" && typeof b === "number"
      ? Math.abs(a - b) <= VALUE_TOLERANCE * Math.max(1, Math.abs(a))
      : a === b;
  return Object.keys({ ...source, ...target }).flatMap((key) => {
    const [a, b] = [source[key], target[key]];
    const same =
      Array.isArray(a) && Array.isArray(b)
        ? a.every((value, i) => agree(value, b[i]))
        : agree(a, b);
    return same ? [] : [`${key} is ${showValue(b)}, not ${showValue(a)}`];
  });
}

function showValue(value: MaterialValue = "unset"): string {
  return Array.isArray(value) ? `[${value.join(", ")}]` : String(value);
}

function show({ min, max }: Box): string {
  const corner = (values: number[]) =>
    `[${values.map((value) => Number(value.toFixed(3))).join(", ")}]`;
  return `${corner(min)} to ${corner(max)}`;
}
