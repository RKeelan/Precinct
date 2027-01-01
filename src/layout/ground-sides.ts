/**
 * The sides of the earth: the upright faces wherever the open air or a space lies beside the earth
 * under a higher surface. They run between two spaces of the plot, between a space and the ground
 * round it, between two rooms of which the higher rests on the ground, and under the foot of a wall
 * that a pool beside it is deeper than.
 *
 * `makeFloors` and `makeGround` make the sides between the floors of one space, `makeFloors` makes the
 * risers up to a floor that is clear of the ground, and `makeWalls` makes the earth's outer sides.
 */

import type { ShellPart, Side } from "../look.ts";
import {
  add,
  distance,
  type Point,
  right,
  scale,
  sub,
} from "../model/vector.ts";
import { boxesMeet } from "../walls/box.ts";
import { hasFloor, type PlanSpace } from "../walls/plan.ts";
import {
  adjoiningCells,
  arrange,
  inFace,
  inRing,
  pointBeside,
  type RegionSample,
  type Ring,
  ringSegments,
} from "./arrangement.ts";
import { baysBelow, inBay, type OpenBay } from "./bays.ts";
import {
  areasIn,
  beyond,
  beyondVertical,
  type Context,
  displacesGround,
  displacingFloor,
  clearedSolidAt,
  floorAt,
  floorOnGround,
  heightsOfChange,
  holdsAt,
  markOf,
  slabBearing,
} from "./context.ts";
import { outlinePoints } from "./facet.ts";
import { areaOver, type Ground, surfaceOf } from "./floors.ts";
import type { Shell } from "./shell.ts";
import { writeBare } from "./uprights.ts";
import { mappingFor } from "./walls.ts";

/** What is at a height in one cell of the plan. */
type Matter =
  /** The open air, or a space. */
  | { is: "open"; space?: PlanSpace }
  /** The earth, or a slab that rests on it, which has no edge of its own. */
  | { is: "earth" }
  /** Masonry, or a slab with a drawn edge. */
  | { is: "solid" };

/** A cell of the plan, by a point in it, with what the surface of the ground is there. */
interface Column {
  sample: RegionSample;
  outside: boolean;
  /** The space of the plot, or of a building, whose floor is the surface of the ground. */
  carrier?: PlanSpace;
  /** Whether a building takes the ground's place. */
  covered: boolean;
  /** The space of a building with a floor of its own that stands on the ground or in it. */
  room?: PlanSpace;
}

/** A height that can vary evenly along an edge: at its start, middle and end. */
type Along = [number, number, number];

const least = 1e-6;

/** Whether the slab of a space rests on nothing at a point, so that its edges show. */
function hasSlabEdge(
  context: Context,
  space: PlanSpace,
  p: RegionSample,
): boolean {
  const bearing = slabBearing(context, space, p);
  if (typeof bearing !== "number") return true;
  const below = beyondVertical(context, p, bearing, -1);
  if (below.is !== "space") return below.is === "air";
  return !((below.space.ceilingTop ?? -Infinity) >= bearing - least);
}

/**
 * Makes the sides of the earth, including those that show through `bays`. With `surrounded`, there is
 * ground at height 0 beyond the plot's outline, as there is round an exterior drawing, so a surface
 * below it has a side there too.
 */
export function makeGroundSides(
  context: Context,
  shell: Shell,
  ground: Ground,
  bays: readonly OpenBay[],
  surrounded: boolean,
): void {
  const { plan, pieces, fills, interiors } = context.bodies;
  const openContext = { ...context, bays };
  const rooms = plan.spaces.filter((s) => displacingFloor(context, s));
  const floorsOf = (space: PlanSpace) => [
    space.floor,
    ...areasIn(space, context.lod).map(({ floor }) => floor),
  ];
  const lowestOf = (space: PlanSpace) => Math.min(...floorsOf(space));
  const highestOf = (spaces: PlanSpace[]) =>
    Math.max(0, ...spaces.flatMap(floorsOf));
  const highest = highestOf(
    plan.spaces.filter((s) => floorOnGround(context, s)),
  );
  const deepest = Math.min(0, ...plan.spaces.map(lowestOf));
  if (highest - deepest <= least) return;
  // The walls on a floor clear of the ground end the risers down to a sunken room beside it.
  const highestBeside = Math.max(
    highest,
    highestOf(
      plan.spaces.filter(
        (s) =>
          !s.ofPlot &&
          rooms.some((r) => lowestOf(r) < 0 && boxesMeet(r.box, s.box)),
      ),
    ),
  );
  const levels = [deepest, 0, highest, ...heightsOfChange(context)].filter(
    (z) => z >= deepest && z <= highest,
  );

  // An exterior drawing leaves out the faces of the earth.
  const made = shell.uprights(surrounded ? ["earth"] : []);

  const ringOf = (outline: Parameters<typeof outlinePoints>[0]) =>
    outlinePoints(outline, context.lod);
  const reaches = (base: number, top = Infinity) =>
    base < highestBeside && top > deepest;
  const rings: Ring[] = [
    ...ground.rings,
    ...plan.spaces.flatMap((space) => [
      ringOf(space.outline),
      ...areasIn(space, context.lod).map(({ ring }) => ring),
      ...(interiors.get(space.id)?.slices ?? [])
        .filter(
          ({ base, top = Infinity }) =>
            reaches(base, top) ||
            // An area stops at the edge of the clear floor.
            (space.space.areas.size > 0 &&
              base <= space.floor + 1e-4 &&
              top > space.floor + 1e-4),
        )
        .map(({ outline }) => ringOf(outline)),
    ]),
    ...pieces
      .flat()
      .filter(({ base, top }) => reaches(base, top))
      .map(({ outline }) => ringOf(outline)),
    ...fills
      .filter(({ base, top }) => reaches(base, top))
      .map(({ outline }) => ringOf(outline)),
    ...plan.masses
      .filter(({ bottom, top }) => reaches(bottom, top))
      .map(({ outline }) => ringOf(outline)),
    ...baysBelow(bays, highestBeside),
  ];

  const columnAt = (sample: RegionSample): Column => {
    const covered = displacesGround(context, sample);
    return {
      sample,
      outside: !inRing(sample, context.plot),
      carrier: covered ? undefined : ground.carrierOf(sample),
      covered,
      room: rooms.find((s) => holdsAt(context, s.outline, sample)),
    };
  };

  const matterAt = (
    column: Column,
    middle: Point,
    z: number,
    masonry: [number, number][],
  ): Matter => {
    const { sample, room } = column;
    const is = (what: "earth" | "solid"): Matter => ({ is: what });
    if (masonry.some(([low, high]) => low < z && z < high)) return is("solid");
    const bay = bays.find((bay) => inBay([bay], sample, z, middle));
    if (bay !== undefined) return { is: "open", space: bay.space };
    const found = beyond(context, sample, z);
    if (found.is === "space" && !found.space.ofPlot)
      return { is: "open", space: found.space };
    if (column.outside)
      return surrounded && z < 0 ? is("earth") : { is: "open" };
    if (found.is === "hidden" && column.covered && room !== undefined) {
      const underside = slabBearing(context, room, sample);
      if (typeof underside !== "number" || z > underside)
        return is(
          z < floorAt(context, room, sample) &&
            !hasSlabEdge(context, room, sample)
            ? "earth"
            : "solid",
        );
    }
    const surface =
      column.carrier === undefined
        ? 0
        : floorAt(context, column.carrier, sample);
    if (z < surface) return is("earth");
    return found.is === "hidden"
      ? is("solid")
      : { is: "open", space: column.carrier };
  };

  /** The surface of a space's floor. One with no floor of its own has the surface of the plot. */
  const surfaceUnder = (space?: PlanSpace) =>
    space && (space.ofPlot || hasFloor(space))
      ? surfaceOf(space)
      : context.model.plot.surface;

  /** The feature, part and surface that a side takes from the space on one side of it. */
  const ownerOf = (space: PlanSpace | undefined, p: Point) => {
    const area = space && areaOver(context, space, p);
    return {
      feature: area?.id ?? space?.id ?? context.model.id,
      part: (area ? "area" : "riser") as ShellPart,
      surface: area?.surface ?? surfaceUnder(space),
    };
  };

  /**
   * Whether the earth in front of a space is below the floor of a room across an open edge that
   * `makeRisers` makes the riser of. Where such an edge curves, the clear outlines of the two rooms
   * can be a little apart, so the riser is not always in the plane of the side.
   */
  const isRiser = (open: Column, space: PlanSpace, earth: Column, z: number) =>
    !space.ofPlot &&
    plan.spaces.some(
      (s) =>
        s !== space &&
        !floorOnGround(context, s) &&
        holdsAt(context, s.outline, earth.sample) &&
        floorAt(context, s, earth.sample) > z,
    ) &&
    [open, earth].every(
      ({ sample }) => clearedSolidAt(context, sample).length === 0,
    );

  /**
   * Whether a height is in the open air under a floor slab that is deeper beside it, as over a
   * cellar. The edges of a slab are for `makeUnderside`.
   */
  const isUnderSlab = (
    open: Column,
    space: PlanSpace | undefined,
    earth: Column,
    z: number,
  ) =>
    z > 0 &&
    (space === undefined || space.ofPlot) &&
    open.room !== undefined &&
    open.room === earth.room;

  const writeSides = (a: Point, b: Point, open: Column, earth: Column) => {
    const normal = scale(right(sub(b, a)), -1 / distance(a, b));
    const at = (t: number) => add(a, scale(sub(b, a), t));
    const midpoint = at(0.5);
    const length = distance(a, b);
    /** The foot of a wall and the head and sill of an opening can slope along the edge. */
    const masonryOf = ({ sample }: Column): [Along, Along][] => {
      const ranges = (point: Point) =>
        clearedSolidAt(openContext, sample, point);
      const middle = ranges(midpoint);
      // A range can vanish at an endpoint, as where the crown meets the wall top.
      // In that case follow the slope from inside the facet to the endpoint.
      const atEnd = (point: Point) => {
        const end = ranges(point);
        if (end.length === middle.length) return end;
        const inner = ranges(scale(add(point, midpoint), 0.5));
        return middle.map((range, i) =>
          range.map((z, k) => {
            const v = inner[i]?.[k] ?? z;
            return v === z ? z : 2 * v - z;
          }),
        );
      };
      const start = atEnd(a);
      const end = atEnd(b);
      return middle.map((range, i) =>
        ([0, 1] as const).map((k) => [
          start[i]?.[k] ?? range[k],
          range[k],
          end[i]?.[k] ?? range[k],
        ]),
      ) as [Along, Along][];
    };
    const [before, behind] = [masonryOf(open), masonryOf(earth)];
    const slopes = [...before, ...behind].flat();
    // Divide the edge where a slope passes one of the levels.
    for (const [from, , to] of slopes) {
      if (length <= least || Math.abs(to - from) <= least) continue;
      const cut = levels
        .map((z) => (z - from) / (to - from))
        .find((t) => t > 1e-4 && t < 1 - 1e-4);
      if (cut === undefined) continue;
      writeSides(a, at(cut), open, earth);
      writeSides(at(cut), b, open, earth);
      return;
    }
    const middles = (ranges: [Along, Along][]) =>
      ranges.map(([low, high]): [number, number] => [low[1], high[1]]);
    const heights = [
      ...levels.map((z): Along => [z, z, z]),
      ...slopes.filter(([, z]) => z > deepest && z < highest),
    ].sort((x, y) => x[1] - y[1]);
    let side: { low: Along; high: Along; mark: Side } | undefined;
    let deep: PlanSpace | undefined;
    const finish = () => {
      if (side === undefined) return;
      const { low, high, mark } = side;
      side = undefined;
      const over = earth.outside ? undefined : (earth.room ?? earth.carrier);
      const upper = ownerOf(over, earth.sample);
      // Under masonry, or a building's floor beside the plot, the side takes the surface of the space
      // that it faces. Between two rooms it is a riser, with the surface of the higher floor.
      if (
        deep &&
        ((earth.room !== undefined && (deep.ofPlot || !hasFloor(deep))) ||
          behind.some(([foot]) => Math.abs(foot[1] - high[1]) <= least))
      )
        upper.surface = surfaceUnder(deep);
      // The side of an area sunk below the floor round it belongs to the area.
      const sunk =
        deep !== undefined &&
        floorAt(context, deep, open.sample) < deep.floor - least;
      const owner = sunk ? ownerOf(deep, open.sample) : upper;
      writeBare(
        shell,
        made,
        {
          buffer: `surface:${upper.surface}`,
          feature: owner.feature,
          part: owner.part,
          side: mark,
        },
        [a, b],
        normal,
        [
          [0, low[0]],
          [length, low[2]],
          [length, high[2]],
          [0, high[0]],
        ],
        mappingFor([...normal, 0]),
      );
    };
    for (const [i, high] of heights.entries()) {
      const low = heights[i - 1];
      if (low === undefined || high[1] - low[1] <= least) continue;
      const z = (low[1] + high[1]) / 2;
      const front = matterAt(open, midpoint, z, middles(before));
      const bare =
        front.is === "open" &&
        matterAt(earth, midpoint, z, middles(behind)).is === "earth" &&
        !(front.space && isRiser(open, front.space, earth, z)) &&
        !isUnderSlab(open, front.space, earth, z);
      if (!bare) {
        finish();
        continue;
      }
      const mark = front.space ? markOf(context, front.space.id) : "outside";
      if (side === undefined) {
        side = { low, high, mark };
        deep = front.space;
      } else side.high = high;
    }
    finish();
  };

  const cells = arrange(ringSegments(rings)).map((face) => ({
    face,
    column: columnAt(face.sample),
  }));
  const faces = cells.map(({ face }) => face);
  const columns = new Map(cells.map(({ face, column }) => [face, column]));
  const adjoining = adjoiningCells(faces);
  for (const { face, column } of cells)
    for (const ring of [face.outer, ...face.holes])
      for (const [i, a] of ring.entries()) {
        const b = ring[(i + 1) % ring.length] as Point;
        const length = distance(a, b);
        if (length <= 1e-9) continue;
        const next = adjoining(a, b);
        if (next !== undefined) {
          writeSides(a, b, column, columns.get(next) as Column);
          continue;
        }
        // The arrangement leaves out cells of almost no area, so look for the cell beyond one.
        const past = pointBeside(
          scale(add(a, b), 0.5),
          scale(right(sub(b, a)), 1 / length),
          rings,
        ) as RegionSample;
        const beyondIt = columnAt(past);
        writeSides(a, b, column, beyondIt);
        // Beyond the last ring there is no cell to make the sides that face the other way.
        if (!faces.some((other) => inFace(past, other)))
          writeSides(b, a, beyondIt, column);
      }
}
