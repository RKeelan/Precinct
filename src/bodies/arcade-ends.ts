/**
 * What stands at each end of an arcade, and where its end openings stop (building.md, Arcades and
 * colonnades).
 *
 * An end that meets a wall as high as the openings stops at the wall's face. Where the walls there
 * stand behind only part of the arcade's thickness, as where a thinner wall runs on, a short length of
 * the arcade's own wall comes first, for its arch to rest on. At any other end, the
 * opening stops at the side of the support on the end line, or at the face of whatever else stands
 * there where that is farther in: a lower wall, or another arcade. Whatever meets the arcade at a
 * slant reaches farther along one of the arcade's faces than along the other, and the opening is
 * clear of it at both. Arcades that meet share one support.
 *
 * A pier has flat sides, which must not lie in the plane of a wall's face. A pier stands alone
 * where the arcade's wall can be cut away round it: where nothing else reaches the end, and at a
 * square corner between two arcades. Anywhere else a short length of the arcade's wall stays, and
 * the pier stands round it if it is larger than the walls there, or is left out.
 */

import { type Edge, segment, stationAt } from "../model/edges.ts";
import { distanceAlong, insideOutline, placePoint } from "../model/region.ts";
import { meetings } from "../model/shape.ts";
import { TOLERANCE } from "../model/tolerance.ts";
import type { Arcade } from "../model/types.ts";
import {
  add,
  cross,
  dot,
  type Point,
  right,
  scale,
  sub,
} from "../model/vector.ts";
import { boxOf, boxesMeet } from "../walls/box.ts";
import { cutsMass, type Plan } from "../walls/plan.ts";
import { massRanges, topAt } from "./interiors.ts";
import type { NodeSlice } from "./junctions.ts";
import { fillsNear, type Layout, piecesNear, topOf } from "./layout.ts";
import { covers } from "./spots.ts";
import type { ArcadeEnd, Body, EndSupport } from "./types.ts";

/** An arcade, as far as its ends depend on it. */
export interface Row {
  arcade: Arcade;
  space: string;
  edgeNumber: number;
  /** How many edges the space has. */
  edges: number;
  edge: Edge;
  thickness: number;
  sill: number;
  /** The top of the openings, or their springing where it is known. */
  high: number;
  stretches: Set<number>;
  nodes: { start?: number; end?: number };
}

/** A body that reaches a node beside an arcade. */
interface Neighbour {
  body: Body;
  /** The unit direction in which it leaves the node. */
  tangent: Point;
  half: number;
  base: number;
  top: number;
}

interface FreeEnd {
  row: Row;
  at: "start" | "end";
  point: Point;
  /** The unit direction in which the arcade leaves the node. */
  ray: Point;
  neighbours: Neighbour[];
  /** How far the end opening stops from the node. */
  bound: number;
  group: Group;
}

/** The arcades that meet at a node at one height, and the support they share. */
interface Group {
  ends: FreeEnd[];
  owner: FreeEnd;
  size: EndSupport["size"];
}

/** Where the openings of an arcade stop at each end, as a distance from the end line. */
export interface Bounds {
  start: { bound: number; free?: FreeEnd };
  end: { bound: number; free?: FreeEnd };
}

/**
 * How far from a node the junction there takes up an arcade's own body, through the heights of its
 * openings: to where the farther of its faces leaves the junction.
 */
function junctionReach(
  row: Row,
  ray: Point,
  slices: NodeSlice[],
  bodies: Body[],
): number {
  const reaches = slices
    .filter((slice) => meetsOpenings(row, slice))
    .flatMap(({ reaches, ends }) =>
      reaches.flatMap(({ body, faces }, k) => {
        const cut = ends[k];
        if (
          cut === undefined ||
          !row.stretches.has((bodies[body] as Body).stretch)
        )
          return [];
        const along = (p: Point) => dot(sub(p, faces.node), ray);
        return [
          ...[
            [faces.left, cut.left] as const,
            [faces.right, cut.right] as const,
          ].map(([face, { corner, face: shows }]) =>
            along(stationAt(face, Math.max(corner, shows)).point),
          ),
          ...(cut.via ?? []).map(along),
        ];
      }),
    );
  // Rounded to the picometre, which is about as finely as the points of a plan are held, so that at a
  // square corner it is half the other wall's thickness, however the building is turned.
  return Math.round(Math.max(0, ...reaches) * 1e12) / 1e12;
}

/** Whether a junction holds at any of the heights of an arcade's openings. */
function meetsOpenings(row: Row, { base, top }: NodeSlice): boolean {
  return Math.min(top, row.high) - Math.max(base, row.sill) > TOLERANCE;
}

function neighboursAt(row: Row, slices: NodeSlice[], bodies: Body[]) {
  return slices.flatMap((slice): Neighbour[] =>
    !meetsOpenings(row, slice)
      ? []
      : slice.reaches.flatMap(({ body: index, faces }) => {
          const body = bodies[index] as Body;
          if (row.stretches.has(body.stretch)) return [];
          const { tangent, half } = faces;
          return [{ body, tangent, half, base: slice.base, top: slice.top }];
        }),
  );
}

const widthOf = ({ support }: Arcade) =>
  "diameter" in support ? support.diameter : support.width;

const parallel = (a: Point, b: Point) => Math.abs(cross(a, b)) < 1e-6;
const square = (a: Point, b: Point) => Math.abs(dot(a, b)) < 1e-6;

/** The support that some arcades share: the largest, and at least as large as any it lines up with. */
function groupOf(ends: FreeEnd[]): Pick<Group, "owner" | "size"> {
  const across = ({ row: { arcade } }: FreeEnd) =>
    "diameter" in arcade.support
      ? arcade.support.diameter
      : Math.max(arcade.support.width, arcade.support.depth);
  const owner = ends.reduce((a, b) => (across(b) > across(a) ? b : a));
  const own = owner.row.arcade.support;
  if ("diameter" in own) return { owner, size: { diameter: own.diameter } };
  const size = { width: own.width, depth: own.depth };
  for (const { row, ray } of ends) {
    const { support } = row.arcade;
    if ("diameter" in support) continue;
    const turned = square(ray, owner.ray);
    if (!turned && !parallel(ray, owner.ray)) continue;
    size.width = Math.max(size.width, turned ? support.depth : support.width);
    size.depth = Math.max(size.depth, turned ? support.width : support.depth);
  }
  return { owner, size };
}

/** Half the width of the shared support along an arcade it lines up with, or of the arcade's own. */
function halfAlong({ row, ray, group }: FreeEnd): number {
  const { owner, size } = group;
  if ("diameter" in size)
    return "diameter" in row.arcade.support
      ? size.diameter / 2
      : widthOf(row.arcade) / 2;
  const turned = square(ray, owner.ray);
  if (
    "diameter" in row.arcade.support ||
    (!turned && !parallel(ray, owner.ray))
  )
    return widthOf(row.arcade) / 2;
  return (turned ? size.depth : size.width) / 2;
}

/** The wall bodies, junction fills and masses that can support an arch. */
export type Masonry = Pick<Layout, "pieces" | "fills" | "plan" | "interiors">;

/** Look just inside masonry whose face coincides with the opening within the plan tolerance. */
const BEHIND = TOLERANCE + 1e-9;

/**
 * Whether masonry stands behind the whole side of an end opening that stops at a distance from the
 * end line.
 */
function isBacked(
  row: Row,
  { point, ray }: Pick<FreeEnd, "point" | "ray">,
  distance: number,
  masonry: Masonry,
): boolean {
  if (row.edge.shape !== "segment") return true;
  const middle = add(point, scale(ray, distance - BEHIND));
  const across = scale(right(ray), row.thickness / 2);
  const side = segment(sub(middle, across), add(middle, across));
  const extent = { ...boxOf([side]), low: row.sill, high: row.high };
  const walls = [
    ...piecesNear(masonry, extent).map(({ piece }) => piece),
    ...fillsNear(masonry, extent).map(
      (i) => masonry.fills[i] as Layout["fills"][number],
    ),
  ];
  const { plan, interiors } = masonry;
  const masses = plan.masses.filter(
    (mass) =>
      mass.top > row.sill &&
      mass.bottom < row.high &&
      boxesMeet(mass.box, extent),
  );
  const cavities = masses.some((m) => m.mode === "subtractive")
    ? plan.spaces
        .filter(
          (space) =>
            boxesMeet(space.box, extent) &&
            masses.some((mass) => cutsMass(space, mass)),
        )
        .flatMap((space) =>
          (interiors.get(space.id)?.slices ?? []).map((slice) => ({
            ...slice,
            space,
          })),
        )
    : [];

  const backedAt = (p: Point) => {
    const ranges = walls
      .filter(({ outline }) => insideOutline(p, outline))
      .map((wall): [number, number] => [wall.base, topOf(wall)]);
    for (const mass of masses) {
      if (!insideOutline(p, mass.outline)) continue;
      const cuts = cavities
        .filter(
          ({ space, outline }) =>
            cutsMass(space, mass) && insideOutline(p, outline),
        )
        .map((slice): [number, number] => [
          slice.base,
          Math.min(topOf(slice), topAt(plan, slice.space, p)),
        ]);
      ranges.push(...massRanges(mass, cuts));
    }
    return covers(ranges, row.sill, row.high);
  };

  // A block at one height can divide a gap at another. Apply the tolerance to
  // the whole unsupported width, even where several outlines cross it.
  const cuts = [0, side.length];
  for (const { outline } of [...walls, ...masses, ...cavities])
    for (const edge of outline)
      for (const p of meetings(side, edge))
        cuts.push(Math.max(0, Math.min(side.length, distanceAlong(side, p))));
  cuts.sort((a, b) => a - b);
  let backedTo = 0;
  for (let i = 1; i < cuts.length; i++) {
    const from = cuts[i - 1] as number;
    const to = cuts[i] as number;
    if (to - from < 1e-9) continue;
    if (backedAt(stationAt(side, (from + to) / 2).point)) backedTo = to;
    else if (to - backedTo > TOLERANCE + 1e-9) return false;
  }
  return true;
}

/** Where the end openings of each arcade stop. */
export function endBounds(
  rows: readonly Row[],
  byNode: ReadonlyMap<number, NodeSlice[]>,
  bodies: Body[],
  masonry: Masonry,
): Bounds[] {
  const free: { node: number | undefined; end: Omit<FreeEnd, "group"> }[] = [];
  const bounds = rows.map((row): Partial<Bounds> => {
    const found: Partial<Bounds> = {};
    for (const at of ["start", "end"] as const) {
      const station = stationAt(row.edge, at === "start" ? 0 : row.edge.length);
      const ray = at === "start" ? station.tangent : scale(station.tangent, -1);
      const node = row.nodes[at];
      const slices = node === undefined ? [] : (byNode.get(node) ?? []);
      const neighbours = neighboursAt(row, slices, bodies);
      const reach = junctionReach(row, ray, slices, bodies);
      const walls = neighbours.filter(({ body }) => body.is === "wall");
      const { point } = station;
      if (walls.some(({ top }) => top > row.high - TOLERANCE)) {
        const projection = row.arcade.respond?.projection ?? 0;
        const length = isBacked(row, { point, ray }, reach, masonry)
          ? 0
          : widthOf(row.arcade) / 2;
        found[at] = { bound: reach + length + projection };
      } else {
        free.push({
          node,
          end: { row, at, point, ray, neighbours, bound: reach },
        });
      }
    }
    return found;
  });
  while (free.length > 0) {
    const first = free.shift() as (typeof free)[number];
    const { sill, high } = first.end.row;
    const meets = ({ node, end: { row } }: typeof first) =>
      node !== undefined &&
      node === first.node &&
      Math.min(row.high, high) - Math.max(row.sill, sill) > TOLERANCE;
    const group = {} as Group;
    const ends = [first, ...free.filter(meets)].map(({ end }): FreeEnd => ({
      ...end,
      group,
    }));
    for (let i = free.length - 1; i >= 0; i--)
      if (meets(free[i] as typeof first)) free.splice(i, 1);
    Object.assign(group, { ends, ...groupOf(ends) });
    for (const end of ends) {
      end.bound = Math.max(halfAlong(end), end.bound);
      const own = bounds[rows.indexOf(end.row)] as Partial<Bounds>;
      own[end.at] = { bound: end.bound, free: end };
    }
  }
  return bounds as Bounds[];
}

/** What stands at an end of an arcade, once every arcade's springing is known. */
export function endOfArcade(
  plan: Plan,
  end: FreeEnd | undefined,
  springingOf: (row: Row) => number,
): ArcadeEnd {
  if (end === undefined) return { is: "wall", hidden: false };
  const { group } = end;
  const { owner, ends, size } = group;
  const tops = ends.map(({ row }) => springingOf(row));
  const support: EndSupport = {
    size,
    base: Math.min(...ends.map(({ row }) => row.sill)),
    top: Math.max(...tops),
  };
  const owned = end === owner && support.top - support.base > 1e-6;
  const stands = owned ? { support } : {};
  if (isCorner(plan, group, tops))
    return { is: "corner", hidden: true, ...stands };
  const column = "diameter" in size;
  if (!column && isAlone(plan, group))
    return { is: "support", hidden: true, ...stands };
  if (!clears(group, support)) return { is: "post", hidden: false };
  if (column) return { is: "post", hidden: false, ...stands };
  // The pier's side is in the plane of the opening's, and covers it.
  const turned = square(end.ray, owner.ray);
  const hidden =
    (turned || parallel(end.ray, owner.ray)) &&
    Math.abs(end.bound - halfAlong(end)) <= TOLERANCE;
  return { is: "post", hidden, ...stands };
}

/** Whether a mass stands against an arcade's wall, beyond its end. */
function againstMass(plan: Plan, { row, point, ray }: FreeEnd): boolean {
  const beyond = add(point, scale(ray, -0.01));
  return plan.masses.some(
    ({ outline, bottom, top }) =>
      bottom < row.high &&
      top > row.sill + TOLERANCE &&
      [-1, 0, 1].some(
        (side) =>
          placePoint(
            add(beyond, scale(right(ray), (side * row.thickness) / 2)),
            outline,
          ) !== "outside",
      ),
  );
}

/** Whether nothing but its support stands at the end of a straight arcade. */
function isAlone(plan: Plan, { ends }: Group): boolean {
  const [end] = ends;
  return (
    end !== undefined &&
    ends.length === 1 &&
    end.row.edge.shape === "segment" &&
    end.neighbours.length === 0 &&
    !againstMass(plan, end)
  );
}

/**
 * Whether two arcades of one space, alike in height and thickness, meet alone at a square corner. A column stands alone there only where it is as wide as the walls.
 */
function isCorner(plan: Plan, { ends, size }: Group, tops: number[]): boolean {
  const before = ends.find(({ at }) => at === "end");
  const after = ends.find(({ at }) => at === "start");
  if (ends.length !== 2 || before === undefined || after === undefined)
    return false;
  const [a, b] = [before.row, after.row];
  const thickness = a.thickness;
  return (
    a.space === b.space &&
    b.edgeNumber === (a.edgeNumber + 1) % a.edges &&
    a.edge.shape === "segment" &&
    b.edge.shape === "segment" &&
    square(before.ray, after.ray) &&
    b.thickness === thickness &&
    Math.abs(a.sill - b.sill) <= 1e-6 &&
    Math.abs((tops[0] as number) - (tops[1] as number)) <= 1e-6 &&
    ends.every(({ row, neighbours }) =>
      neighbours.every(({ body }) =>
        ends.some((e) => e.row !== row && e.row.stretches.has(body.stretch)),
      ),
    ) &&
    ends.every(
      ({ row }) =>
        "diameter" in row.arcade.support ===
        "diameter" in before.row.arcade.support,
    ) &&
    ("diameter" in size
      ? size.diameter === thickness
      : ends.every((end) => !againstMass(plan, end)))
  );
}

/**
 * Whether a support can stand round the walls that meet at its foot, with no side or top in the
 * plane of one of theirs. It is not as high as another wall there, and a pier is wider than the
 * wall of each arcade it lines up with and not as wide as any other wall.
 */
function clears({ ends, owner, size }: Group, { base, top }: EndSupport) {
  /** A pier's width across a wall that leaves the node along or square to one of its sides. */
  const across = (ray: Point): number | undefined => {
    if ("diameter" in size) return undefined;
    if (parallel(ray, owner.ray)) return size.depth;
    return square(ray, owner.ray) ? size.width : undefined;
  };
  return ends.every(({ ray, row, neighbours }) => {
    const width = across(ray);
    if (width !== undefined && width <= row.thickness + TOLERANCE) return false;
    return neighbours.every((n) => {
      if (n.body.is !== "wall" || n.base >= top || n.top <= base) return true;
      const width = across(n.tangent);
      return (
        Math.abs(n.top - top) > TOLERANCE &&
        (width === undefined || Math.abs(width - 2 * n.half) > TOLERANCE)
      );
    });
  });
}
