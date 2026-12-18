import {
  inFace,
  boundaryStations,
  ringArea,
  triangulate,
  type Ring,
} from "./arrangement.ts";
import { add, dot, scale, sub, type Point } from "../model/vector.ts";

export function randomOf(seed: number): () => number {
  return () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 2 ** 32;
  };
}

type Box = [number, number, number, number];

function box(ring: Ring): Box {
  const xs = ring.map(([x]) => x);
  const ys = ring.map(([, y]) => y);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** Twice the area a triangle takes inside a second triangle. */
function overlap(
  a: Ring,
  b: Ring,
  [x0, y0, x1, y1]: Box,
  [u0, v0, u1, v1]: Box,
): number {
  if (x0 >= u1 || x1 <= u0 || y0 >= v1 || y1 <= v0) return 0;
  const sign = Math.sign(ringArea(b));
  let clipped = a;
  for (const [i, [x, y]] of b.entries()) {
    const [u, v] = b[(i + 1) % 3] as Point;
    const distance = ([p, q]: Point) =>
      sign * ((u - x) * (q - y) - (v - y) * (p - x));
    const next: Ring = [];
    for (const [j, p] of clipped.entries()) {
      const q = clipped[(j + 1) % clipped.length] as Point;
      const d = distance(p);
      const e = distance(q);
      if (d >= 0) next.push(p);
      if (d * e < 0) {
        const t = d / (d - e);
        next.push([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])]);
      }
    }
    clipped = next;
  }
  return Math.abs(ringArea(clipped));
}

type Polygon = Parameters<typeof inFace>[1];

function domainOf(polygon: Polygon) {
  const [outer, ...holes] = [polygon.outer, ...polygon.holes].map((ring) =>
    ring.map(([x, y]): Point => [x, y]),
  );
  if (outer === undefined) return [];
  const points = [outer, ...holes].flat();
  const indices = triangulate(outer, holes);
  const inside: Ring[] = [];
  for (let i = 0; i < indices.length; i += 3)
    inside.push(indices.slice(i, i + 3).map((j) => points[j] as Point));
  return inside.map((ring) => ({ ring, box: box(ring) }));
}

function outsideArea(
  triangle: Ring,
  bounds: Box,
  domain: ReturnType<typeof domainOf>,
): number {
  let contained = 0;
  for (const cell of domain)
    contained += overlap(triangle, cell.ring, bounds, cell.box);
  return Math.max(0, Math.abs(ringArea(triangle)) - contained);
}

/** Check the projected cap area and the traces of relief sides against the face. */
export function triangleContainment(polygon: Polygon, tolerance: number) {
  const domain = domainOf(polygon);
  const rings = [polygon.outer, ...polygon.holes].map((ring) =>
    ring.map(([x, y]): Point => [x, y]),
  );
  const onBoundary = (p: Point) =>
    rings.some((ring) =>
      ring.some((a, i) => {
        const b = ring[(i + 1) % ring.length] as Point;
        const d = sub(b, a);
        const length2 = dot(d, d);
        const t =
          length2 === 0
            ? 0
            : Math.min(1, Math.max(0, dot(sub(p, a), d) / length2));
        return Math.hypot(...sub(p, add(a, scale(d, t)))) <= tolerance;
      }),
    );
  const contains = (p: Point) => inFace(p, polygon) || onBoundary(p);
  return (triangle: Ring): boolean => {
    const [a, b, c] = triangle as [Point, Point, Point];
    const edges = [
      [a, b],
      [b, c],
      [c, a],
    ] as const;
    const perimeter = edges.reduce(
      (sum, [p, q]) => sum + Math.hypot(...sub(p, q)),
      0,
    );
    if (
      outsideArea(triangle, box(triangle), domain) >
      2 * perimeter * tolerance
    )
      return false;
    return edges.every(([p, q]) => {
      if (!contains(p)) return false;
      const delta = sub(q, p);
      const length = Math.hypot(...delta);
      if (length <= tolerance) return true;
      const axis = scale(delta, 1 / length);
      const stations = [
        0,
        ...boundaryStations(p, axis, rings)
          .filter((x) => x > 0 && x < length)
          .sort((x, y) => x - y),
        length,
      ];
      return stations.slice(1).every((end, i) => {
        const start = stations[i] as number;
        return (
          end - start <= tolerance ||
          contains(add(p, scale(axis, (start + end) / 2)))
        );
      });
    });
  };
}

/** Checks containment, non-overlap and total area independently of the arrangement. */
export function checkCoverage(
  polygon: Polygon,
  triangles: Ring[],
  label: string,
  tolerance: number,
): void {
  const expected =
    Math.abs(ringArea(polygon.outer)) -
    polygon.holes.reduce((sum, hole) => sum + Math.abs(ringArea(hole)), 0);
  const actual = triangles.reduce(
    (sum, triangle) => sum + Math.abs(ringArea(triangle)),
    0,
  );
  if (Math.abs(actual - expected) > tolerance)
    throw new Error(`${label}: area ${actual / 2}, expected ${expected / 2}`);
  const domain = domainOf(polygon);
  const boxes = triangles.map(box);
  let outside = 0;
  let duplicate = 0;
  for (const [i, triangle] of triangles.entries()) {
    const bounds = boxes[i] as Box;
    outside += outsideArea(triangle, bounds, domain);
    for (let j = 0; j < i; j++)
      duplicate += overlap(
        triangle,
        triangles[j] as Ring,
        bounds,
        boxes[j] as Box,
      );
  }
  if (outside > tolerance || duplicate > tolerance)
    throw new Error(
      `${label}: ${outside / 2} m² outside the face and ${duplicate / 2} m² covered more than once`,
    );
}
