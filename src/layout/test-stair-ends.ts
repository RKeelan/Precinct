/** A check that nobody has to climb a railing to step on or off a stair. */

import type { Layout, RailingPlacement } from "../look.ts";
import { pathEdges, stationAt } from "../model/edges.ts";
import { frameFrom, heightOut, pointOut } from "../model/frames.ts";
import { allHolders } from "../model/queries.ts";
import { distanceTo } from "../model/region.ts";
import { near } from "../model/tolerance.ts";
import type { BuildingModel } from "../model/types.ts";
import {
  add,
  direction,
  left,
  type Point,
  scale,
  sub,
} from "../model/vector.ts";

/** Where somebody steps between a stair and a floor. */
export interface StairEnd {
  stair: string;
  height: number;
  /** The width of the way, in metres. */
  width: number;
  /** Points across the middle of the stair's end, each with the way off the stair there. */
  across: { point: Point; off: Point }[];
}

/** How far across the stair's end the way is checked, as fractions of half its width. */
const FRACTIONS = [-0.7, -0.35, 0, 0.35, 0.7];
/** How far off the stair the way is checked, in metres. */
const REACH = 0.3;

/** The ends of a model's stairs, in the plot's frame. */
export function stairEndsOf(model: BuildingModel): StairEnd[] {
  return allHolders(model).flatMap(({ frame, stairs }) =>
    [...stairs.values()].flatMap((stair) =>
      stair.serves.map((height, i): StairEnd => {
        // A newel's treads start at the middle of its lowest exit and end at the middle of its
        // highest, so the way there is the half of the exit after the one and before the other.
        const isTop = i === stair.serves.length - 1;
        const halfAngle = i === 0 || isTop ? 15 : 30;
        const pointsAt = (fraction: number) => {
          if ("exits" in stair) {
            const climb = stair.clockwise ? -1 : 1;
            const middle = i === 0 ? 15 * climb : isTop ? -15 * climb : 0;
            const off = direction(
              (stair.exits[i] ?? 0) + middle + halfAngle * fraction,
            );
            return {
              point: add(stair.position, scale(off, stair.diameter / 2)),
              off,
            };
          }
          const { edges } = stair.centreline;
          const edge = i === 0 ? edges[0] : edges[edges.length - 1];
          if (edge === undefined) throw new Error(`${stair.id} has no path`);
          const { point, tangent } = stationAt(edge, i === 0 ? 0 : edge.length);
          return {
            point: add(
              point,
              scale(left(tangent), (fraction * stair.width) / 2),
            ),
            off: scale(tangent, i === 0 ? -1 : 1),
          };
        };
        return {
          stair: stair.id,
          height: heightOut(frame, height),
          width:
            "exits" in stair
              ? stair.diameter * Math.sin((halfAngle * Math.PI) / 180)
              : stair.width,
          across: FRACTIONS.map(pointsAt).map(({ point, off }) => ({
            point: pointOut(frame, point),
            off: sub(pointOut(frame, add(point, off)), pointOut(frame, point)),
          })),
        };
      }),
    ),
  );
}

/** The railings of a layout, with their runs in the plot's frame. */
export function railingsOf(layout: Layout) {
  return layout.placements
    .filter((p): p is RailingPlacement => p.kind === "railing")
    .map((railing) => {
      const { origin, rotation } = railing.frame;
      const frame = frameFrom([origin[0], origin[1]], rotation, origin[2]);
      return {
        ...railing,
        height: heightOut(frame, railing.runs[0]?.foot[0]?.[2] ?? 0),
        edges: railing.runs.flatMap(({ foot }) =>
          pathEdges(
            foot.map(([x, y]) => pointOut(frame, [x, y])),
            false,
          ),
        ),
      };
    });
}

/** Throws where a railing stands across the way on or off the end of a stair. */
export function checkStairEnds(model: BuildingModel, layout: Layout): void {
  const railings = railingsOf(layout);
  if (railings.length === 0) return;
  for (const { stair, height, across } of stairEndsOf(model)) {
    for (const railing of railings) {
      if (!near(railing.height, height)) continue;
      for (const { point, off } of across) {
        for (let at = 0; at <= REACH; at += 0.025) {
          const on = add(point, scale(off, at));
          if (
            railing.edges.some(
              (edge) => distanceTo(edge, on) < railing.thickness / 2 - 1e-3,
            )
          )
            throw new Error(
              `${model.id}: the railing of ${railing.feature} stands across the end of ${stair} at ${height}, ${at.toFixed(3)} m off it`,
            );
        }
      }
    }
  }
}
