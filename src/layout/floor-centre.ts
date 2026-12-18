import { segment } from "../model/edges.ts";
import { distanceTo } from "../model/region.ts";
import type { Point } from "../model/vector.ts";
import { frameFrom, pointOut } from "../model/frames.ts";
import type { Layout } from "../look.ts";
import {
  arrange,
  inRing,
  type Ring,
  ringArea,
  ringSegments,
} from "./arrangement.ts";
import type { FloorRegion } from "./floors.ts";

type Patch = Pick<FloorRegion, "outer" | "holes"> & { sample: Point };

export const FLOOR_CENTRE_TOLERANCE = 0.02;

/** Signed distance to the nearest boundary of a floor patch. */
export function floorClearance({ outer, holes }: Patch) {
  const edges = [outer, ...holes].flatMap((ring) =>
    ring.map((p, i) => segment(p, ring[(i + 1) % ring.length] as Point)),
  );
  return (point: Point) => {
    const distance = edges.reduce(
      (nearest, edge) => Math.min(nearest, distanceTo(edge, point)),
      Infinity,
    );
    return inRing(point, outer) && !holes.some((hole) => inRing(point, hole))
      ? distance
      : -distance;
  };
}

/** Approximates the pole of inaccessibility of a floor patch, within 2 cm. */
export function floorCentre(patch: Patch) {
  const { outer, sample } = patch;
  const clearance = floorClearance(patch);
  let best = { point: sample, clearance: clearance(sample) };
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const [x, y] of outer) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  const cells = [
    {
      x: (minX + maxX) / 2,
      y: (minY + maxY) / 2,
      w: (maxX - minX) / 2,
      h: (maxY - minY) / 2,
    },
  ];
  for (let cell = cells.pop(); cell !== undefined; cell = cells.pop()) {
    const { x, y, w, h } = cell;
    const point: Point = [x, y];
    const distance = clearance(point);
    if (distance > best.clearance) best = { point, clearance: distance };
    // The signed distance cannot increase by more than the distance to the cell's corner.
    if (distance + Math.hypot(w, h) <= best.clearance + FLOOR_CENTRE_TOLERANCE)
      continue;
    if (w >= h) {
      cells.push(
        { x: x - w / 2, y, w: w / 2, h },
        { x: x + w / 2, y, w: w / 2, h },
      );
    } else {
      cells.push(
        { x, y: y - h / 2, w, h: h / 2 },
        { x, y: y + h / 2, w, h: h / 2 },
      );
    }
  }
  return best;
}

export function floorArea({ outer, holes }: Patch) {
  return (
    Math.abs(ringArea(outer)) -
    holes.reduce((area, hole) => area + Math.abs(ringArea(hole)), 0)
  );
}

/** Finished floor available to a label, after removing fixture and support envelopes in plot coordinates. */
export function clearFloor(
  patch: Patch,
  height: number,
  placements: Layout["placements"],
): Patch[] {
  const obstacles: Ring[] = [];
  for (const placement of placements) {
    if (placement.group !== "fixture" && placement.group !== "support")
      continue;
    const {
      frame,
      bounds: { min, max },
      dimensions: { diameter },
    } = placement;
    if (
      frame.origin[2] + min[2] > height + 1e-4 ||
      frame.origin[2] + max[2] <= height + 1e-4
    )
      continue;
    const transform = frameFrom(
      [frame.origin[0], frame.origin[1]],
      frame.rotation,
      frame.origin[2],
    );
    const footprint: Ring =
      diameter === undefined
        ? [
            [min[0], min[1]],
            [max[0], min[1]],
            [max[0], max[1]],
            [min[0], max[1]],
          ]
        : Array.from({ length: 32 }, (_, i) => {
            const angle = (i * Math.PI) / 16;
            const radius = diameter / (2 * Math.cos(Math.PI / 32));
            return [radius * Math.cos(angle), radius * Math.sin(angle)];
          });
    const ring = footprint.map((p) => pointOut(transform, p));
    if (
      [0, 1].some((axis) => {
        const values = patch.outer.map((p) => p[axis] as number);
        const limits = ring.map((p) => p[axis] as number);
        return (
          Math.max(...values) <= Math.min(...limits) ||
          Math.max(...limits) <= Math.min(...values)
        );
      })
    )
      continue;
    obstacles.push(ring);
  }
  if (obstacles.length === 0) return [patch];
  return arrange(
    ringSegments([patch.outer, ...patch.holes, ...obstacles]),
  ).filter(
    ({ sample }) =>
      inRing(sample, patch.outer) &&
      !patch.holes.some((hole) => inRing(sample, hole)) &&
      !obstacles.some((obstacle) => inRing(sample, obstacle)),
  );
}
