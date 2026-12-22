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

/** Extents in the plot's frame. */
export interface Bounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  bottom: number;
  top: number;
}

export function emptyBounds(): Bounds {
  return {
    minX: Infinity,
    maxX: -Infinity,
    minY: Infinity,
    maxY: -Infinity,
    bottom: Infinity,
    top: -Infinity,
  };
}

export function extendBounds(box: Bounds, x: number, y: number, z: number) {
  box.minX = Math.min(box.minX, x);
  box.maxX = Math.max(box.maxX, x);
  box.minY = Math.min(box.minY, y);
  box.maxY = Math.max(box.maxY, y);
  box.bottom = Math.min(box.bottom, z);
  box.top = Math.max(box.top, z);
}

export interface PreparedRegion {
  sides: readonly Side[];
  /** Can any part of the box reach the region? */
  reaches: (bounds: Bounds) => boolean;
  /** A height-only region can remove an entire feature without clipping its faces. */
  covers: (bounds: Bounds) => boolean;
}

/**
 * The parts of a convex polygon that lie outside every region, each a convex polygon. A polygon
 * that no region reaches is returned itself, alone in the list.
 */
export function outsideRegions(
  polygon: Vertex[],
  regions: readonly PreparedRegion[],
): Vertex[][] {
  let parts = [polygon];
  // Long walls can reach many regions. Test the triangle once against
  // each plane before testing its individual fragments.
  const bounds = regions.length > 1 ? emptyBounds() : undefined;
  if (bounds) for (const { point } of polygon) extendBounds(bounds, ...point);
  for (const region of regions) {
    if (!parts.length) break;
    if (bounds && !region.reaches(bounds)) continue;
    const { sides } = region;
    parts =
      parts.length === 1
        ? outside(parts[0] as Vertex[], sides)
        : parts.flatMap((part) => outside(part, sides));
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

/** Prepare the half-planes once for all triangles cut by this region. */
export function prepareRegion(region: Region): PreparedRegion {
  const { plan, base, top, sweep } = region;
  const [dx, dy, up] = sweep ?? [0, 0, 1];
  const edges: { x: number; y: number; u: number; v: number }[] = [];
  const sides: Side[] = plan.map((a, i) => {
    const b = plan[(i + 1) % plan.length] as readonly [number, number];
    const u = b[0] - a[0];
    const v = b[1] - a[1];
    edges.push({ x: a[0], y: a[1], u, v });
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
  return {
    sides,
    covers(box) {
      return (
        !sweep &&
        plan.length === 0 &&
        (base === undefined || box.bottom > base) &&
        (top === undefined || box.top < top)
      );
    },
    reaches(box) {
      if (base !== undefined && box.top < base) return false;
      if (top !== undefined && box.bottom > top) return false;
      if (sweep) return true;
      // Reject only on a clipping plane the polygon test itself uses. A
      // disjoint plan box alone can still leave a diagonal face subdivided.
      for (const { x, y, u, v } of edges) {
        const farX = v > 0 ? box.minX : box.maxX;
        const farY = u > 0 ? box.maxY : box.minY;
        if (u * (farY - y) - v * (farX - x) < -1e-8) return false;
      }
      return true;
    },
  };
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
