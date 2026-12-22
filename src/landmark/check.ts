/** The rules every placement record keeps, whatever it is made from. */

import type { Finding } from "../findings.ts";
import {
  arrange,
  type Face,
  inRing,
  ringSegments,
  SNAP,
} from "../layout/arrangement.ts";
import type { Vec2, Vec3 } from "../look.ts";
import { pointer } from "../model/pointer.ts";
import { TOLERANCE } from "../model/tolerance.ts";
import { distance, dot, normalise, type Point, sub } from "../model/vector.ts";
import {
  areaOf,
  holdsRing,
  isSliver,
  offRing,
  ringFault,
  show,
} from "./rings.ts";
import { type Report, reportTo } from "./site.ts";
import type { PlacementRecord } from "./types.ts";

/** The rounding of a drawing's single-precision vertices, for a plot some hundreds of metres wide. */
const ROUNDING = 1e-4;

/** How far in front of and behind a threshold its surroundings are looked for. */
const BESIDE = 0.05;
/** How far a gate's sill may be above or below all of the plot's ground and what the record covers. */
const RISE = 1.5;
/** The most floors below ground a member's floor area is taken to include. */
const CELLARS = 3;
/** How far the drawings may reach past the plot and members in plan, and past their heights. */
const MARGIN = { plan: 10, height: 50 };

const layers: readonly string[] = ["ground", "paving", "water"];

const flat = (ring: readonly (Vec2 | Vec3)[]) =>
  ring.map(([x, y]): Point => [x, y]);

/**
 * Checks a placement record against the rules of `docs/specs/landmark.md` that need nothing but the
 * record. The path of each finding is a JSON Pointer into the record.
 */
export function checkPlacement(record: PlacementRecord): Finding[] {
  const findings: Finding[] = [];
  const report = reportTo(findings);
  checkNumbers("", record, report);
  if (findings.length > 0) return findings;
  checkPlot(record, report);
  checkMembers(record, report);
  checkThresholds(record, report);
  checkCoverage(record, report);
  if (findings.length === 0) checkPlaces(record, report);
  checkCrossing(record, report);
  if (findings.length === 0) checkBounds(record, report);
  return findings;
}

function checkNumbers(path: string, value: unknown, report: Report): void {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) report(path, "is not a finite number");
  } else if (typeof value === "object" && value !== null) {
    for (const [key, item] of Object.entries(value))
      checkNumbers(pointer(path, key), item, report);
  }
}

function checkRing(
  path: string,
  ring: readonly (Vec2 | Vec3)[],
  direction: "anticlockwise" | "clockwise",
  report: Report,
): boolean {
  const fault = ringFault(ring, direction);
  if (fault !== undefined) report(path, fault);
  return fault === undefined;
}

function checkUnit(path: string, direction: Vec2, report: Report): void {
  if (Math.abs(Math.hypot(...direction) - 1) > 1e-9)
    report(path, "is not a unit vector");
}

function checkPlot(
  { origin, plot, frontage, facing }: PlacementRecord,
  report: Report,
): void {
  if (origin.some((v) => v !== 0))
    report("/origin", "is not the origin of the plot's frame");
  checkUnit("/facing", facing, report);
  if (!checkRing("/plot", plot, "anticlockwise", report)) return;
  const start = plot[frontage];
  if (start === undefined) {
    report("/frontage", "is not a corner of the plot");
    return;
  }
  const end = plot[(frontage + 1) % plot.length] as Vec2;
  const [x, y] = normalise(sub(end, start));
  if (distance([y, -x], facing) > SNAP)
    report("/facing", "is not square to the principal frontage");
}

function checkMembers(
  { members, crossing }: PlacementRecord,
  report: Report,
): void {
  const entries = Object.entries(members);
  if (entries.length === 0 && crossing === undefined)
    report("/members", "is empty, and there is no crossing");
  let simple = true;
  for (const [key, member] of entries) {
    const path = pointer("/members", key);
    if (!checkRing(pointer(path, "ring"), member.ring, "anticlockwise", report))
      simple = false;
    if (!(member.height > 0))
      report(pointer(path, "height"), "is not greater than 0");
    if (!Number.isInteger(member.storeys) || member.storeys < 1)
      report(pointer(path, "storeys"), "is not a whole number of at least 1");
    if (!(member.floorArea >= 0))
      report(pointer(path, "floorArea"), "is less than 0");
  }
  if (!simple) return;
  for (const [key, { ring, storeys, floorArea }] of entries)
    if (floorArea > (storeys + CELLARS) * areaOf({ outer: ring, holes: [] }))
      report(
        pointer("/members", key, "floorArea"),
        `is more than ${storeys} ${storeys === 1 ? "storey" : "storeys"} and ${CELLARS} cellars can hold`,
      );
  const rings = entries.map(([, member]) => member.ring);
  reportOverlaps(rings, (i, j, face) =>
    report(
      pointer("/members", entries[j]?.[0] as string, "ring"),
      `overlaps member "${entries[i]?.[0]}" near ${show(face.sample)}`,
    ),
  );
  rings.forEach((ring, i) => {
    rings.forEach((other, j) => {
      if (i === j) return;
      const loose = ring.find(
        (p) =>
          offRing(p, other) <= TOLERANCE &&
          !other.some(([x, y]) => x === p[0] && y === p[1]),
      );
      if (loose !== undefined)
        report(
          pointer("/members", entries[j]?.[0] as string, "ring"),
          `does not have the corner ${show(loose)} of member "${entries[i]?.[0]}"`,
        );
    });
  });
}

/** Finds the regions that two rings of a list both hold. */
function reportOverlaps(
  rings: readonly Vec2[][],
  report: (i: number, j: number, face: Face) => void,
): void {
  const seen = new Set<string>();
  for (const face of arrange(ringSegments(rings))) {
    if (isSliver(face)) continue;
    const [i, j] = rings.flatMap((ring, k) =>
      inRing(face.sample, ring) ? [k] : [],
    );
    if (i === undefined || j === undefined || seen.has(`${i}:${j}`)) continue;
    seen.add(`${i}:${j}`);
    report(i, j, face);
  }
}

function checkThresholds(
  { thresholds, members }: PlacementRecord,
  report: Report,
): void {
  const keys = Object.keys(members);
  const served = new Set<string>();
  for (const [key, { out, serves }] of Object.entries(thresholds)) {
    const path = pointer("/thresholds", key);
    checkUnit(pointer(path, "out"), out, report);
    if (serves.length === 0) report(pointer(path, "serves"), "names no member");
    if (new Set(serves).size < serves.length)
      report(pointer(path, "serves"), "names a member twice");
    for (const member of serves) {
      served.add(member);
      if (!keys.includes(member))
        report(pointer(path, "serves"), `there is no member "${member}"`);
    }
  }
  for (const key of keys)
    if (!served.has(key))
      report("/thresholds", `no public entrance serves member "${key}"`);
}

/** Checks that each threshold is in the face of a member, or is a gate at the height of the ground. */
function checkPlaces(
  { thresholds, members, plot, coverage }: PlacementRecord,
  report: Report,
): void {
  // The ground of the plot is at 0, whether or not the record covers it.
  const heights = [
    0,
    ...coverage.flatMap(({ outer }) => outer.map(([, , z]) => z)),
  ];
  const lowest = Math.min(...heights) - RISE;
  const highest = Math.max(...heights) + RISE;
  const memberAt = (p: Point) =>
    Object.entries(members).find(([, { ring }]) => inRing(p, ring));
  for (const [key, { at, out }] of Object.entries(thresholds)) {
    const path = pointer("/thresholds", key);
    const [x, y, z] = at;
    const holder = memberAt([x - BESIDE * out[0], y - BESIDE * out[1]]);
    const faced = memberAt([x + BESIDE * out[0], y + BESIDE * out[1]]);
    if (holder === undefined && faced !== undefined) {
      report(pointer(path, "out"), `faces into member "${faced[0]}"`);
    } else if (holder !== undefined) {
      const [name, { datum, height }] = holder;
      if (z >= datum + height)
        report(pointer(path, "at"), `is above the top of member "${name}"`);
    } else if (!inRing([x, y], plot) && offRing([x, y], plot) > TOLERANCE) {
      report(pointer(path, "at"), "is at no member, and leaves the plot");
    } else if (z < lowest || z > highest) {
      report(
        pointer(path, "at"),
        "is at no member, and not at the height of the ground",
      );
    }
  }
}

function checkCoverage(
  { coverage, plot }: PlacementRecord,
  report: Report,
): void {
  const sound = coverage.map(({ layer, outer, holes }, i) => {
    const path = pointer("/coverage", i);
    if (!layers.includes(layer))
      report(
        pointer(path, "layer"),
        `is not one of ${layers.map((name) => `"${name}"`).join(", ")}`,
      );
    const ring = flat(outer);
    if (!checkRing(pointer(path, "outer"), outer, "anticlockwise", report))
      return false;
    if (!holdsRing(plot, ring))
      report(pointer(path, "outer"), "leaves the plot");
    return holes.every((hole, k) => {
      const at = pointer(path, "holes", k);
      if (!checkRing(at, hole, "clockwise", report)) return false;
      if (holdsRing(ring, flat(hole))) return true;
      report(at, "leaves the surface it cuts");
      return false;
    });
  });
  if (sound.includes(false)) return;
  coverage.forEach(({ holes }, i) => {
    reportOverlaps(holes.map(flat), (a, b) =>
      report(pointer("/coverage", i, "holes", b), `overlaps hole ${a}`),
    );
  });
  for (const layer of ["ground", "paving", "water"] as const) {
    const claims = coverage.flatMap((claim, i) =>
      claim.layer === layer
        ? [{ i, outer: flat(claim.outer), holes: claim.holes.map(flat) }]
        : [],
    );
    const rings = claims.flatMap(({ outer, holes }) => [outer, ...holes]);
    const seen = new Set<string>();
    for (const face of arrange(ringSegments(rings))) {
      if (isSliver(face)) continue;
      const [a, b] = claims.filter(
        ({ outer, holes }) =>
          inRing(face.sample, outer) &&
          !holes.some((hole) => inRing(face.sample, hole)),
      );
      if (a === undefined || b === undefined) continue;
      if (seen.has(`${a.i}:${b.i}`)) continue;
      seen.add(`${a.i}:${b.i}`);
      report(
        pointer("/coverage", b.i),
        `overlaps the ${layer} of coverage ${a.i} near ${show(face.sample)}`,
      );
    }
  }
}

function checkCrossing({ crossing }: PlacementRecord, report: Report): void {
  if (crossing === undefined) return;
  const { anchors, out, width } = crossing;
  const [a, b] = flat(anchors) as [Point, Point];
  if (!(width > 0)) report("/crossing/width", "is not greater than 0");
  if (distance(a, b) <= TOLERANCE) {
    report("/crossing/anchors", "are at one place in plan");
    return;
  }
  const along = sub(a, b);
  out.forEach((direction, i) => {
    checkUnit(pointer("/crossing/out", i), direction, report);
    if (dot(direction, along) * (i === 0 ? 1 : -1) <= 0)
      report(pointer("/crossing/out", i), "points across the bridge");
  });
}

function checkBounds(record: PlacementRecord, report: Report): void {
  const { bounds, members, thresholds, coverage, crossing } = record;
  const [min, max] = bounds;
  const outside = (p: Point | Vec3) =>
    p.some(
      (value, axis) =>
        value < (min[axis] as number) - ROUNDING ||
        value > (max[axis] as number) + ROUNDING,
    );
  const need = (path: string, points: readonly (Vec2 | Vec3)[]) => {
    const p = points.find(outside);
    if (p !== undefined) report(path, `${show(p)} lies outside the bounds`);
  };
  if (min.some((value, axis) => value > (max[axis] as number)))
    report("/bounds", "has its corners the wrong way round");
  for (const [key, { ring, datum, height }] of Object.entries(members))
    need(
      pointer("/members", key),
      ring.map(([x, y]): Vec3 => [x, y, datum + height]),
    );
  for (const [key, { at }] of Object.entries(thresholds))
    need(pointer("/thresholds", key, "at"), [at]);
  coverage.forEach(({ outer }, i) => {
    need(pointer("/coverage", i), outer);
  });
  if (crossing !== undefined) need("/crossing/anchors", crossing.anchors);
  checkMargin(record, report);
}

/** Checks that the bounds do not reach far past everything else in the record. */
function checkMargin(
  { bounds, plot, members, thresholds, coverage, crossing }: PlacementRecord,
  report: Report,
): void {
  const places: Vec3[] = [
    ...plot.map(([x, y]): Vec3 => [x, y, 0]),
    ...Object.values(members).flatMap(({ ring, datum, height }) =>
      ring.flatMap(([x, y]): Vec3[] => [
        [x, y, datum],
        [x, y, datum + height],
      ]),
    ),
    ...Object.values(thresholds).map(({ at }) => at),
    ...coverage.flatMap(({ outer }) => outer),
    ...(crossing?.anchors ?? []),
  ];
  const [min, max] = bounds;
  for (const axis of [0, 1, 2] as const) {
    const values = places.map((p) => p[axis]);
    const margin = axis === 2 ? MARGIN.height : MARGIN.plan;
    if (
      min[axis] < Math.min(...values) - margin ||
      max[axis] > Math.max(...values) + margin
    ) {
      report(
        "/bounds",
        `reaches more than ${margin} m past everything in the record along ${"xyz"[axis]}`,
      );
      return;
    }
  }
}
