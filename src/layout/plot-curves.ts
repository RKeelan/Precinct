/**
 * How the reduced exterior drawing divides its curves. What surrounds a plot meets both drawings
 * along one line, so a curve on the plot's outline has the same points in the reduced drawing as in
 * the full one. See "Exterior drawings" in `docs/specs/look.md`.
 */

import type { Layout as Bodies } from "../bodies/layout.ts";
import { type Arc, type Edge, segment, stationAt } from "../model/edges.ts";
import { edgeToPlot } from "../model/frames.ts";
import { placePoint, runsThrough } from "../model/region.ts";
import { TOLERANCE } from "../model/tolerance.ts";
import type { BuildingModel } from "../model/types.ts";
import { add, distance, type Point, polar, scale } from "../model/vector.ts";
import { type Detail, stepOf, uniform } from "./facet.ts";

const STEP = stepOf("reduced");
/** The steps in a whole circle. */
const TURN = Math.round((2 * Math.PI) / STEP);

/**
 * The curves that the reduced drawing divides finely, one step of the reduced level at a time:
 *
 * - those of the plot's outline, and of the faces of walls that stand on it beyond it;
 * - any whose chord over the step would reach or cross another that is divided finely, or that lies
 *   within that one by less than the depth of its chords;
 * - the other face of a wall with a face that is divided finely, so that the wall keeps its thickness.
 *
 * The second rule covers what is built along the outline, and a curve beside it that a coarse chord
 * would carry over the edge or through a neighbour. Every other curve is coarse. The steps start at
 * fixed angles, so arcs that share a circle change from fine to coarse at the same points.
 */
export function exteriorDetail(model: BuildingModel, bodies: Bodies): Detail {
  const outline = model.plot.outline.edges.map((edge) =>
    edgeToPlot(model.plot.frame, edge),
  );
  const curves = outline.filter((edge) => edge.shape === "arc");
  if (curves.length === 0) return uniform.reduced;
  const fine = [...curves];
  const known = new Map<string, boolean>();
  const isFine = (circle: Arc, step: number): boolean => {
    const at = ((step % TURN) + TURN) % TURN;
    const key = [...circle.centre, circle.radius, at].join();
    let found = known.get(key);
    if (found === undefined) {
      const reach = reachOf(circle, at);
      found = fine.some((arc) => runsThrough(arc, reach));
      known.set(key, found);
    }
    return found;
  };

  const { pieces, fills, plan } = bodies;
  const walls = [...pieces.flat(), ...fills].map((wall) => wall.outline);
  for (const wall of walls) {
    if (!curves.some((edge) => runsThrough(edge, wall))) continue;
    for (const { arc } of wall.flatMap(partsOf)) {
      const middle = stationAt(arc, arc.length / 2).point;
      if (placePoint(middle, outline) === "outside") fine.push(arc);
    }
  }
  const others = [...plan.masses, ...plan.spaces, ...plan.roofs];
  const areas = plan.spaces.flatMap(({ space, holder }) =>
    [...space.areas.values()].flatMap((area) =>
      area.outline.edges.map((edge) => edgeToPlot(holder.frame, edge)),
    ),
  );
  // The parts of one wall are taken together, and those of anything else one by one.
  let coarse = [
    ...walls.map((wall) => wall.flatMap(partsOf)),
    ...[...others.flatMap((of) => of.outline), ...areas]
      .flatMap(partsOf)
      .map((part) => [part]),
  ];
  for (let before = 0; before < fine.length;) {
    before = fine.length;
    known.clear();
    coarse = coarse.map((parts) => {
      const reached = parts.filter(({ arc, step }) => isFine(arc, step));
      const [near, far] = [[] as Part[], [] as Part[]];
      for (const part of parts)
        (reached.some((face) => areOpposite(part, face)) ? near : far).push(
          part,
        );
      fine.push(...near.map(({ arc }) => arc));
      return far;
    });
  }
  return { level: "reduced", isFine };
}

/** The part of an arc that lies within one step. */
interface Part {
  arc: Arc;
  step: number;
}

/** Whether two parts of a wall are of one face, or face each other across it. */
function areOpposite(a: Part, b: Part): boolean {
  return a.step === b.step && distance(a.arc.centre, b.arc.centre) <= TOLERANCE;
}

/** The parts of an edge that lie within one step each. A straight edge has none. */
function partsOf(edge: Edge): Part[] {
  if (edge.shape === "segment") return [];
  const { startAngle, sweep, radius } = edge;
  const ends = [startAngle, startAngle + sweep];
  const [low, high] = [Math.min(...ends), Math.max(...ends)];
  const parts: Part[] = [];
  for (let step = Math.floor(low / STEP); step * STEP < high; step++) {
    const from = Math.max(low, step * STEP);
    const to = Math.min(high, (step + 1) * STEP);
    if ((to - from) * radius > TOLERANCE)
      parts.push({ arc: arcOf(edge.centre, radius, from, to), step });
  }
  return parts;
}

/**
 * What lies between a circle and its chord over one step, and beyond the circle by the depth of a
 * chord of the full level. The chords of a curve that is divided finely lie that far within it, so
 * the corners of a wall nearer to it than that stand out through them, and the two drawings must
 * have the same outline there.
 */
function reachOf({ centre, radius }: Arc, step: number): Edge[] {
  const [from, to] = [step * STEP, (step + 1) * STEP];
  const { start, end } = arcOf(centre, radius, from, to);
  const depth = radius * (1 - Math.cos(stepOf("full") / 2));
  const beyond = arcOf(centre, radius + depth, from, to);
  return [
    beyond,
    segment(beyond.end, end),
    segment(end, start),
    segment(start, beyond.start),
  ];
}

/** The arc of a circle that runs anticlockwise from one angle to another, in radians. */
function arcOf(centre: Point, radius: number, from: number, to: number): Arc {
  const at = (angle: number) => add(centre, scale(polar(angle), radius));
  return {
    shape: "arc",
    start: at(from),
    end: at(to),
    centre,
    radius,
    startAngle: from,
    sweep: to - from,
    length: radius * (to - from),
  };
}
