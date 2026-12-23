/** Checks on the drawings of buildings with outdoor rooms. */

import { expect } from "bun:test";
import { checkBuilding } from "../check.ts";
import { parseBuilding } from "../format/parse.ts";
import type { Model, Vec3 } from "../look.ts";
import { resolve } from "../model/resolve.ts";
import type { BuildingModel } from "../model/types.ts";
import { heightOut, pointOut } from "../model/frames.ts";
import { distance, type Point } from "../model/vector.ts";
import { boxesMeet } from "../walls/box.ts";
import { cross, sub } from "../mesh/vec3.ts";
import {
  ceilingSlice,
  clearedSolidAt,
  contextOf,
  holderFor,
  holdsAt,
} from "./context.ts";
import type { buildExteriors } from "./exterior.ts";
import {
  arrange,
  inRing,
  type Ring,
  ringArea,
  ringSegments,
} from "./arrangement.ts";
import { boxOfRing } from "./floors.ts";
import { layOut } from "./index.ts";
import { trianglesOf } from "./test-closure.ts";
import { describeOverlaps, overlappingFaces } from "./test-overlaps.ts";

export function modelOf(file: unknown) {
  expect(checkBuilding(JSON.stringify(file))).toEqual([]);
  const parsed = parseBuilding(file);
  if (!parsed.ok) throw new Error("the building does not parse");
  return resolve(parsed.file).building;
}

/**
 * The faces of both drawings that lie over one another. At full detail a look can set its own
 * fittings and steps flush with each other, so those do not count there.
 */
export function overlaps({ near, mid }: ReturnType<typeof buildExteriors>) {
  const shaped =
    /^(wall|mass|roof|ceiling|cap|floor|slab|ground|reveal|support)\//;
  return [
    describeOverlaps(
      overlappingFaces(near).filter(({ parts }) =>
        parts.every((part) => shaped.test(part)),
      ),
    ),
    describeOverlaps(overlappingFaces(mid)),
  ];
}

/**
 * The undersides of slabs, and of masses over rooms, drawn against masonry, which hides them, and the edges that
 * vaults are said to leave open though masonry closes the whole of them.
 */
export function buriedFaces(full: Model, model: BuildingModel): string[] {
  const context = contextOf(model, "full");
  const hidden = (p: Point, low: number, top: number) =>
    clearedSolidAt(context, p).some(([a, b]) => a <= low && top <= b);
  const undersides = trianglesOf(full.buffers, full.pieces).flatMap(
    ({ corners: [a, b, c], piece }) => {
      if (piece.part !== "slab" && piece.part !== "mass") return [];
      const mass = context.bodies.plan.masses.find(
        ({ id }) => id === piece.feature,
      );
      const across = cross(sub(b, a), sub(c, a));
      const area = Math.hypot(...across);
      if (area < 1e-6 || across[2] / area > -0.5) return [];
      const [x, y, z] = [0, 1, 2].map(
        (i) => ((a[i] as number) + (b[i] as number) + (c[i] as number)) / 3,
      ) as Vec3;
      // The underside of a mass over a room, not the bottom of the mass.
      if (mass && z < mass.bottom + 1e-4) return [];
      return hidden([x, y], z - 0.002, z - 0.001)
        ? [`${piece.feature} has a ${piece.part} buried near ${x}, ${y}, ${z}`]
        : [];
    },
  );
  const vaults = layOut(model, "full").placements.flatMap((p) => {
    if (p.group !== "ceiling" || p.kind === "flat" || !("open" in p)) return [];
    const { frame } = holderFor(context, p.feature);
    return p.open.flatMap(({ edge }) => {
      const a = pointOut(frame, p.outline[edge] as Point);
      const b = pointOut(
        frame,
        p.outline[(edge + 1) % p.outline.length] as Point,
      );
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const steps = Math.ceil(length / 0.05);
      const closed = Array.from({ length: steps }, (_, i) => {
        const t = (i + 0.5) / steps;
        return hidden(
          [
            a[0] + (b[0] - a[0]) * t + ((b[1] - a[1]) / length) * 0.01,
            a[1] + (b[1] - a[1]) * t - ((b[0] - a[0]) / length) * 0.01,
          ],
          heightOut(frame, p.springing),
          heightOut(frame, p.top),
        );
      });
      return closed.every(Boolean)
        ? [`${p.feature} has a vault closed by masonry along edge ${edge}`]
        : [];
    });
  });
  return [...undersides, ...vaults];
}

/**
 * The places in or over a room where masonry or a floor stands over open space and nothing faces
 * down to close it: beside a vault, beneath a mass, and over the head of a low wall, whatever the
 * room's ceiling. A vault closes what it covers.
 */
export function missingUndersides(full: Model, model: BuildingModel): string[] {
  const context = contextOf(model, "full");
  const { spaces, masses } = context.bodies.plan;
  const down = trianglesOf(full.buffers, full.pieces).flatMap(
    ({ corners: [a, b, c] }) => {
      const normal = cross(sub(b, a), sub(c, a));
      return normal[2] < -1e-9 ? [{ a, normal, corners: [a, b, c] }] : [];
    },
  );
  const closed = ([x, y]: Point, z: number) =>
    down.some(
      ({ a, normal, corners }) =>
        Math.abs(
          a[2] -
            (normal[0] * (x - a[0]) + normal[1] * (y - a[1])) / normal[2] -
            z,
        ) < 1e-3 &&
        // A face that looks down turns clockwise as seen from above.
        corners.every((from, i) => {
          const to = corners[(i + 1) % 3] as Vec3;
          return (
            (to[0] - from[0]) * (y - from[1]) <=
            (to[1] - from[1]) * (x - from[0]) + 1e-9
          );
        }),
    );
  const step = 0.09;
  return spaces.flatMap((space) => {
    const { ceiling } = space.space;
    const top = space.ceilingTop;
    const vaulted = typeof ceiling === "object" && ceiling.vault !== undefined;
    const near = masses.filter(({ box }) => boxesMeet(box, space.box));
    if (space.ofPlot || (!vaulted && near.length === 0)) return [];
    const covered = vaulted ? ceilingSlice(context, space) : undefined;
    const { min, max } = space.box;
    const missing: string[] = [];
    for (let x = min[0] + step / 3; x < max[0]; x += step)
      for (let y = min[1] + step / 3; y < max[1]; y += step) {
        const p: Point = [x, y];
        if (!vaulted && !near.some((mass) => holdsAt(context, mass.outline, p)))
          continue;
        // A point on an edge of the room or the vault can belong to what lies beyond it.
        const about = [-0.005, 0.005].flatMap((dx) =>
          [-0.005, 0.005].map((dy): Point => [x + dx, y + dy]),
        );
        if (!about.every((q) => holdsAt(context, space.outline, q))) continue;
        const beneathVault =
          covered && about.some((q) => holdsAt(context, covered.outline, q));
        // Rounding can leave a sliver between two parts of a room, one on top of the other.
        const masonry = clearedSolidAt(context, p).filter(
          ([a, b]) => b - a > 1e-6,
        );
        const solid = (z: number) => masonry.some(([a, b]) => a < z && z < b);
        const feet = masonry.map(([foot]) => foot);
        if (
          top !== undefined &&
          spaces.some(
            (above) =>
              top < above.floor &&
              context.undersides.get(above.id) === top &&
              holdsAt(context, above.outline, p),
          )
        )
          feet.push(top);
        for (const foot of new Set(feet)) {
          if (foot < space.floor + 0.05 || solid(foot - 0.001)) continue;
          // The point can also lie on an edge of the masonry above.
          if (
            foot !== top &&
            !about.every((q) =>
              clearedSolidAt(context, q).some(
                ([a]) => Math.abs(a - foot) < 0.02,
              ),
            )
          )
            continue;
          if (beneathVault && Math.abs(foot - (top as number)) < 1e-3) continue;
          if (!closed(p, foot))
            missing.push(`${space.id} is not closed above ${x}, ${y}, ${foot}`);
        }
      }
    return missing;
  });
}

/**
 * The holes that a drawing has when seen from straight above: the parts of the plot over which no face
 * points up. A missing face with another below it does not show here, and a hole narrower than `least`,
 * in metres, does not count.
 */
export function holesFromAbove(
  drawing: Model,
  plot: Ring,
  least = 1e-4,
): string[] {
  const faces = trianglesOf(drawing.buffers, drawing.pieces)
    .map(({ corners }) => corners.map(([x, y]): Point => [x, y]))
    .filter((ring) => ringArea(ring) > 0)
    .map((ring) => ({ ring, box: boxOfRing(ring) }));
  const cells = arrange(ringSegments([plot, ...faces.map(({ ring }) => ring)]));
  return cells.flatMap(({ sample, triangles }) => {
    const [x, y] = sample;
    const covered = faces.some(
      ({ ring, box: [x0, y0, x1, y1] }) =>
        x >= x0 && x <= x1 && y >= y0 && y <= y1 && inRing(sample, ring),
    );
    if (covered || !inRing(sample, plot)) return [];
    const width = Math.max(
      ...triangles.map((ring) => {
        const sides = ring.map((p, i) =>
          distance(p, ring[(i + 1) % 3] as Point),
        );
        return ringArea(ring) / Math.max(...sides);
      }),
    );
    return width > least
      ? [
          `${drawing.lod}: a hole ${(width * 1000).toFixed(1)} mm wide at ${sample.map((v) => v.toFixed(3))}`,
        ]
      : [];
  });
}
