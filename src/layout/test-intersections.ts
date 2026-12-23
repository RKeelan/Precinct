import type { Layout, Model, Vec3, LookInput, WallFace } from "../look.ts";
import { cross, dot, sub } from "../mesh/vec3.ts";
import { dressingSources } from "./build.ts";
import { trianglesOf } from "./test-closure.ts";
import { triangleContainment } from "./test-coverage.ts";

export function faceFrame({
  frame: { origin, rotation },
}: LookInput<WallFace>) {
  const angle = (rotation * Math.PI) / 180;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return {
    local([x, y, z]: Vec3): Vec3 {
      x -= origin[0];
      y -= origin[1];
      return [c * x + s * y, c * y - s * x, z - origin[2]];
    },
    world(x: number, z: number): Vec3 {
      return [origin[0] + c * x, origin[1] + s * x, origin[2] + z];
    },
  };
}

const tolerance = 2e-6;
type Triangle = [Vec3, Vec3, Vec3];

/** Whether two triangles overlap with positive area in a shared plane. */
export function coplanarOverlap(a: Triangle, b: Triangle): boolean {
  const n = cross(sub(b[1], b[0]), sub(b[2], b[0]));
  const size = Math.hypot(...n);
  return (
    size > tolerance * tolerance &&
    a.every((p) => Math.abs(dot(n, sub(p, b[0]))) <= tolerance * size) &&
    cuts(a, b)
  );
}

function mix(a: Vec3, b: Vec3, t: number): Vec3 {
  return [
    a[0] + t * (b[0] - a[0]),
    a[1] + t * (b[1] - a[1]),
    a[2] + t * (b[2] - a[2]),
  ];
}

function clip(points: Vec3[], distance: (p: Vec3) => number): Vec3[] {
  return points.flatMap((p, i) => {
    const q = points[(i + 1) % points.length] as Vec3;
    const a = distance(p);
    const b = distance(q);
    const crossing = a > 0 !== b > 0 ? [mix(p, q, a / (a - b))] : [];
    return a > 0 ? [p, ...crossing] : crossing;
  });
}

/** Whether a triangle crosses the interior of another or overlaps it in its plane. */
function cuts(a: Triangle, b: Triangle): boolean {
  const n = cross(sub(b[1], b[0]), sub(b[2], b[0]));
  const size = Math.hypot(...n);
  if (size < tolerance * tolerance) return false;
  const distances = a.map((p) => dot(n, sub(p, b[0])) / size);
  if (
    distances.every((d) => d > tolerance) ||
    distances.every((d) => d < -tolerance)
  )
    return false;
  const coplanar = distances.every((d) => Math.abs(d) <= tolerance);
  // An edge can terminate on a surface, for example at a panel's seat against
  // opening trim. A crossing has material on both sides of the other plane.
  if (
    !coplanar &&
    (!distances.some((d) => d < -tolerance) ||
      !distances.some((d) => d > tolerance))
  )
    return false;
  let section: Vec3[] = coplanar
    ? a
    : a.flatMap((p, i) => {
        const j = (i + 1) % 3;
        const d = distances[i] as number;
        const e = distances[j] as number;
        if (Math.abs(d) <= tolerance) return [p];
        return d * e < -tolerance * tolerance && Math.abs(e) > tolerance
          ? [mix(p, a[j] as Vec3, d / (d - e))]
          : [];
      });
  if (section.length < 2) return false;
  for (const [i, p] of b.entries()) {
    const inward = cross(n, sub(b[(i + 1) % 3] as Vec3, p));
    const length = Math.hypot(...inward);
    section = clip(section, (q) => dot(inward, sub(q, p)) / length - tolerance);
  }
  return section.some(
    (p, i) =>
      Math.hypot(...sub(p, section[(i + 1) % section.length] as Vec3)) >
      tolerance,
  );
}

type Bounds = (readonly [number, number])[];

/** Whether the bounds of two triangles meet along every axis. */
function boundsMeet(a: Bounds, b: Bounds): boolean {
  for (let axis = 0; axis < 3; axis++) {
    const [min, max] = a[axis] as Bounds[number];
    const [lo, hi] = b[axis] as Bounds[number];
    if (!(max >= lo - tolerance && hi >= min - tolerance)) return false;
  }
  return true;
}

export function checkReliefIntersections(
  layout: Layout,
  model: Model,
  isPanel: (material: string) => boolean,
  requireRelief = false,
  triangles = trianglesOf(model.buffers, model.pieces),
): void {
  const faces = triangles
    .map((face) => ({
      ...face,
      bounds: [0, 1, 2].map((axis) => {
        const coordinates = face.corners.map((p) => p[axis] as number);
        return [Math.min(...coordinates), Math.max(...coordinates)] as const;
      }),
    }))
    .sort((a, b) => (a.bounds[0]?.[0] ?? 0) - (b.bounds[0]?.[0] ?? 0));
  const active = new Set<(typeof faces)[number]>();
  let next = 0;
  const facesBySource = new Map(
    layout.wallFaces.map(({ face }) => [
      face,
      {
        frame: faceFrame(face),
        contains: triangleContainment(
          { outer: face.outline, holes: face.cuts },
          tolerance,
        ),
      },
    ]),
  );
  let projectedCount = 0;
  const excessive: string[] = [];
  const outside: string[] = [];
  for (const panel of faces.filter(({ piece }) => isPanel(piece.material))) {
    const face = dressingSources.get(panel.piece);
    const domain = face === undefined ? undefined : facesBySource.get(face);
    if (face === undefined || domain === undefined)
      throw new Error(`Unmatched panel triangle on ${panel.piece.feature}`);
    const points = panel.corners.map(domain.frame.local);
    if (!domain.contains(points.map(([x, , z]) => [x, z])))
      outside.push(panel.piece.feature);
    const depths = points.map(([, y]) => -y);
    const min = Math.min(...depths);
    const max = Math.max(...depths);
    if (min < -tolerance || max > face.projection + tolerance)
      excessive.push(panel.piece.feature);
    else if (max > tolerance) projectedCount++;
    if (max <= tolerance) continue;
    const [left, right] = panel.bounds[0] as readonly [number, number];
    // Panels are visited in left-edge order. Once a triangle falls left of a
    // panel, it cannot intersect that panel or any of the remaining panels.
    while (next < faces.length) {
      const other = faces[next] as (typeof faces)[number];
      if ((other.bounds[0]?.[0] ?? 0) > right + tolerance) break;
      active.add(other);
      next++;
    }
    for (const other of active) {
      const [lo, hi] = other.bounds[0] as readonly [number, number];
      if (hi < left - tolerance) {
        active.delete(other);
        continue;
      }
      if (lo > right + tolerance) continue;
      if (panel === other) continue;
      if (!boundsMeet(panel.bounds, other.bounds)) continue;
      if (
        cuts(panel.corners, other.corners) ||
        cuts(other.corners, panel.corners)
      )
        throw new Error(
          `Panel on ${panel.piece.feature} intersects ${other.piece.part} of ${other.piece.feature}: ${JSON.stringify(panel.corners)} / ${JSON.stringify(other.corners)}`,
        );
    }
  }
  if (outside.length > 0)
    throw new Error(`Panel triangle on ${outside[0]} leaves its emitting face`);
  if (excessive.length > 0)
    throw new Error(`Panel on ${excessive[0]} exceeds its projection limit`);
  if (requireRelief && projectedCount === 0)
    throw new Error("Expected projected panel triangles");
}
