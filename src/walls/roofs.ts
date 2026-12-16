/**
 * The surfaces of roofs, as building.md's Roofs section fixes them, in the plot's frame and z.
 *
 * A surface here is whole: where roofs overlap, each keeps its own surface, and cutting the lower
 * away is the layout's work. The walls take their tops from these surfaces.
 */

import { type Edge, segment, stationAt } from "../model/edges.ts";
import { edgeToPlot, heightOut, pointOut } from "../model/frames.ts";
import { baseKind } from "../model/holders.ts";
import { isCircle } from "../model/outlines.ts";
import { placePoint } from "../model/region.ts";
import { allHolders } from "../model/queries.ts";
import { type Box, boxOf, holds } from "./box.ts";
import { isConvex, meetings } from "../model/shape.ts";
import { TOLERANCE } from "../model/tolerance.ts";
import type { BuildingModel, Holder, Id, Roof } from "../model/types.ts";
import {
  add,
  distance,
  dot,
  left,
  normalise,
  type Point,
  scale,
  sub,
} from "../model/vector.ts";
import { linear, lowerOf, type Profile, sampled, upperOf } from "./profiles.ts";

/** A plane over the plan: its height at `p` is `constant + dot(gradient, p)`. */
export interface Plane {
  constant: number;
  gradient: Point;
}

/** The surface of one roof. */
export interface RoofSurface {
  id: Id;
  /** The roof's outline in the plot's frame. */
  outline: Edge[];
  box: Box;
  /**
   * The height of the surface at a plan position in the plot's frame, in the plot's z. Outside
   * the outline it is the surface continued, which has no meaning of its own.
   */
  heightAt(p: Point): number;
  /** Present where the surface is the lowest of these planes everywhere within the outline. */
  planes?: Plane[];
}

/** The height of a plane at a plan position. */
export function planeHeight(plane: Plane, p: Point): number {
  return plane.constant + dot(plane.gradient, p);
}

/** The surface of every roof in the model that has one. */
export function roofSurfaces(model: BuildingModel): RoofSurface[] {
  return allHolders(model).flatMap((holder) =>
    [...holder.roofs.values()].flatMap((roof) => {
      const surface = roofSurface(holder, roof);
      return surface === undefined ? [] : [surface];
    }),
  );
}

/**
 * The surface of a roof held by `holder`, or `undefined` where the roof does not state what its
 * kind needs: an outline, a `rise` and an apex, or a circle for a dome.
 */
export function roofSurface(
  holder: Holder,
  roof: Roof,
): RoofSurface | undefined {
  if (roof.outline.edges.length === 0) return undefined;
  const outline = roof.outline.edges.map((e) => edgeToPlot(holder.frame, e));
  const box = boxOf(outline);
  const eaves = heightOut(holder.frame, roof.eaves);
  const kind = baseKind(roof.kind);
  const fromPlanes = (planes: Plane[]): RoofSurface => ({
    id: roof.id,
    outline,
    box,
    planes,
    heightAt: (p) => Math.min(...planes.map((plane) => planeHeight(plane, p))),
  });

  if (kind === "flat")
    return fromPlanes([{ constant: eaves, gradient: [0, 0] }]);
  if (kind === "pitched") {
    const planes = (roof.slopes ?? []).flatMap((slope, i): Plane[] => {
      const edge = outline[i];
      if (slope === null || edge?.shape !== "segment" || edge.length === 0) {
        return [];
      }
      const inward = left(normalise(sub(edge.end, edge.start)));
      const gradient = scale(inward, Math.tan((slope.pitch * Math.PI) / 180));
      const height = heightOut(holder.frame, slope.eaves);
      return [{ constant: height - dot(gradient, edge.start), gradient }];
    });
    return fromPlanes(
      planes.length > 0 ? planes : [{ constant: eaves, gradient: [0, 0] }],
    );
  }
  if (roof.rise === undefined) return undefined;
  const rise = roof.rise;
  if (kind === "dome") {
    const circle = outline[0];
    if (!isCircle(roof.outline) || circle?.shape !== "arc") return undefined;
    return domeSurface(
      roof.id,
      outline,
      circle.centre,
      circle.radius,
      eaves,
      rise,
    );
  }
  if (roof.apex === undefined) return undefined;
  const apex = pointOut(holder.frame, roof.apex);
  const straight = outline.every((e) => e.shape === "segment");
  if (straight && isConvex(outline) && placePoint(apex, outline) === "inside") {
    return fromPlanes(
      outline.map((edge) => {
        const inward = left(normalise(sub(edge.end, edge.start)));
        const gradient = scale(
          inward,
          rise / dot(sub(apex, edge.start), inward),
        );
        return { constant: eaves - dot(gradient, edge.start), gradient };
      }),
    );
  }
  return {
    id: roof.id,
    outline,
    box,
    heightAt: (p) => coneHeight(outline, apex, eaves, rise, p),
  };
}

/**
 * A dome: part of a sphere through the circle of `radius` about `centre` at `eaves`, rising by
 * `rise` to its crown.
 */
function domeSurface(
  id: Id,
  outline: Edge[],
  centre: Point,
  radius: number,
  eaves: number,
  rise: number,
): RoofSurface {
  const sphere = (radius * radius + rise * rise) / (2 * rise);
  const crown = eaves + rise;
  return {
    id,
    outline,
    box: boxOf(outline),
    heightAt: (p) => {
      const d = distance(p, centre);
      return crown - sphere + Math.sqrt(Math.max(0, sphere * sphere - d * d));
    },
  };
}

/**
 * The height of a surface made of straight lines from each point of an outline at `eaves` to an
 * apex `rise` above it: a cone, or a pyramid or spire over an outline that is not convex. The line
 * through `p` is the one from the apex that passes through `p` to the outline.
 */
function coneHeight(
  outline: Edge[],
  apex: Point,
  eaves: number,
  rise: number,
  p: Point,
): number {
  const reach = distance(p, apex);
  if (reach <= 1e-9) return eaves + rise;
  const along = scale(sub(p, apex), 1 / reach);
  const far = outline.reduce(
    (most, e) =>
      Math.max(
        most,
        distance(e.start, apex) + (e.shape === "arc" ? 2 * e.radius : 0),
        distance(e.end, apex),
      ),
    reach,
  );
  const ray = segment(apex, add(apex, scale(along, far + 1)));
  const hits = outline
    .flatMap((e) => meetings(ray, e))
    .map((q) => distance(q, apex))
    .filter((d) => d > TOLERANCE);
  if (hits.length === 0) return eaves;
  return eaves + rise * (1 - reach / Math.min(...hits));
}

/** Whether a roof's outline covers a plan position, on its edge or inside it. */
export function covers(surface: RoofSurface, p: Point): boolean {
  return holds(surface.outline, surface.box, p);
}

/**
 * The highest surface at a plan position among the roofs that cover it, or `undefined` where none
 * does. With `below`, only surfaces no higher than `below` count.
 */
export function highestAt(
  surfaces: RoofSurface[],
  p: Point,
  below = Number.POSITIVE_INFINITY,
): number | undefined {
  let highest: number | undefined;
  for (const surface of surfaces) {
    if (!covers(surface, p)) continue;
    const z = surface.heightAt(p);
    if (z <= below + TOLERANCE && (highest === undefined || z > highest)) {
      highest = z;
    }
  }
  return highest;
}

/** The height of a roof's surface along a stretch, as a profile from the stretch's start. */
export function surfaceAlong(surface: RoofSurface, edge: Edge): Profile {
  if (edge.shape === "segment" && surface.planes !== undefined) {
    const lines = surface.planes.map((plane) =>
      linear(
        edge.length,
        planeHeight(plane, edge.start),
        planeHeight(plane, edge.end),
      ),
    );
    const profile = lowerOf(lines);
    if (profile !== undefined) return profile;
  }
  return sampled(edge.length, (at) =>
    surface.heightAt(stationAt(edge, at).point),
  );
}

/** The highest of several roofs' surfaces along a stretch, or `undefined` for none. */
export function highestAlong(
  surfaces: RoofSurface[],
  edge: Edge,
): Profile | undefined {
  return upperOf(surfaces.map((s) => surfaceAlong(s, edge)));
}
