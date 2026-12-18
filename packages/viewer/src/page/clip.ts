/**
 * Cutting polygons by regions, without Three.js: what is left of a face outside the regions of
 * the walls a view hides.
 */

/**
 * A corner of a polygon: its position in the plot's frame, x and y in plan and z up, and the
 * values its attributes take there.
 */
export interface Vertex {
  point: [number, number, number];
  values: number[];
}

/** A prism, optionally swept upwards towards the camera and clipped at the top. */
export type Region = {
  /** The prism's convex outline in plan, anticlockwise. */
  plan: readonly (readonly [number, number])[];
  /** Feature IDs to which this region applies, regardless of their position in plan. */
  features?: readonly string[];
  /** Absent where the region has no top. */
  top?: number;
} & (
  | { base?: number; sweep?: undefined }
  | { base: number; sweep: readonly [number, number, number] }
);

type Side = (vertex: Vertex) => number;

/**
 * The parts of a convex polygon that lie outside every region, each a convex polygon. A polygon
 * that no region reaches is returned itself, alone in the list.
 */
export function outsideRegions(
  polygon: Vertex[],
  regions: readonly Region[],
): Vertex[][] {
  let parts = [polygon];
  for (const region of regions) {
    const sides = sidesOf(region);
    parts = parts.flatMap((part) => outside(part, sides));
  }
  return parts;
}

/** The parts of a convex polygon outside one convex region. */
function outside(polygon: Vertex[], sides: readonly Side[]): Vertex[][] {
  if (sides.some((side) => polygon.every((v) => side(v) <= 0))) {
    return [polygon];
  }
  const parts: Vertex[][] = [];
  let rest = polygon;
  for (const side of sides) {
    const [inside, beyond] = split(rest, side);
    if (beyond.length >= 3) parts.push(beyond);
    if (inside.length < 3) return parts;
    rest = inside;
  }
  // What is left lies inside the region.
  return parts;
}

/** For each face of a region, a function that is positive on the region's side of it. */
function sidesOf(region: Region): Side[] {
  const { plan, base, top, sweep } = region;
  const [dx, dy, up] = sweep ?? [0, 0, 1];
  const sides: Side[] = plan.map((a, i) => {
    const b = plan[(i + 1) % plan.length] as readonly [number, number];
    const u = b[0] - a[0];
    const v = b[1] - a[1];
    const drift = u * dy - v * dx;
    // At height z, the outline is expanded by the segment from zero to
    // (z - base) * (dx, dy) / up. Only the leading edges move.
    if (drift < 0)
      return ({ point: [x, y, z] }) =>
        up * (u * (y - a[1]) - v * (x - a[0])) - drift * (z - (base ?? 0));
    return ({ point: [x, y] }) => u * (y - a[1]) - v * (x - a[0]);
  });
  if (dx !== 0 || dy !== 0) {
    // The expanded outline also has two sides parallel to the sweep.
    const across = ([x, y]: readonly [number, number]) => dx * y - dy * x;
    const offsets = plan.map(across);
    const low = Math.min(...offsets);
    const high = Math.max(...offsets);
    sides.push(
      ({ point: [x, y] }) => across([x, y]) - low,
      ({ point: [x, y] }) => high - across([x, y]),
    );
  }
  if (base !== undefined) sides.push((v) => v.point[2] - base);
  if (top !== undefined) sides.push((v) => top - v.point[2]);
  return sides;
}

/** A convex polygon split by a plane, into the part where `side` is not negative and the rest. */
function split(
  polygon: Vertex[],
  side: (v: Vertex) => number,
): [Vertex[], Vertex[]] {
  const values = polygon.map(side);
  if (values.every((d) => d >= 0)) return [polygon, []];
  if (values.every((d) => d < 0)) return [[], polygon];
  const inside: Vertex[] = [];
  const beyond: Vertex[] = [];
  polygon.forEach((v, i) => {
    const j = (i + 1) % polygon.length;
    const w = polygon[j] as Vertex;
    const dv = values[i] as number;
    const dw = values[j] as number;
    (dv >= 0 ? inside : beyond).push(v);
    if (dv >= 0 !== dw >= 0) {
      const crossing = between(v, w, dv / (dv - dw));
      inside.push(crossing);
      beyond.push(crossing);
    }
  });
  return [inside, beyond];
}

/** The vertex a share `t` of the way from `v` to `w`. */
function between(v: Vertex, w: Vertex, t: number): Vertex {
  return {
    point: v.point.map(
      (x, k) => x + ((w.point[k] as number) - x) * t,
    ) as Vertex["point"],
    values: v.values.map((x, k) => x + ((w.values[k] as number) - x) * t),
  };
}
