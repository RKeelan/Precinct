/**
 * Plots with curved sides, for the tests of exterior drawings and placement records. Each is drawn
 * from `[-10, 0]` to `[10, 14]`, with its straight frontage along the bottom, then turned and moved.
 */

import type {
  BuildingFile,
  Mass,
  Outline,
  PathPoint,
  Space,
} from "../format/building.ts";
import type { Point } from "../model/vector.ts";
import type { LandmarkAssignments } from "./index.ts";

/** An arc of a circle, from one angle to another in degrees, clockwise where the second is less. */
export interface Curve {
  centre: Point;
  radius: number;
  from: number;
  to: number;
}

const radians = (degrees: number) => (degrees * Math.PI) / 180;

/** A length to the millimetre, as a file gives it. Arcs of one circle can then differ by as much. */
const whole = (length: number) => Math.round(length * 1000) / 1000;

/**
 * The points that a path runs through along an arc, each with its bulge but for the last. The arc is
 * `inset` metres within the plot whose outline `curve` belongs to, which is to its left.
 */
export function along(
  curve: Curve,
  inset = 0,
  { from = curve.from, to = curve.to }: Partial<Curve> = {},
): PathPoint[] {
  // A bulge is at most half its chord, so an arc of more than a semicircle is written in parts.
  const parts = Math.ceil(Math.abs(to - from) / 170);
  const half = radians((to - from) / parts / 2);
  return Array.from({ length: parts + 1 }, (_, i): PathPoint => {
    const [x, y] = pointAt(curve, inset, from + ((to - from) * i) / parts);
    const radius = Math.hypot(x - curve.centre[0], y - curve.centre[1]);
    return i === parts
      ? [x, y]
      : [x, y, Math.sign(half) * radius * (1 - Math.cos(half))];
  });
}

/** The curve through the ends of a chord that bulges by a height, to the right where it is positive. */
export function bulging(
  [ax, ay]: Point,
  [bx, by]: Point,
  bulge: number,
): Curve {
  const chord = Math.hypot(bx - ax, by - ay);
  const radius = ((chord / 2) ** 2 + bulge ** 2) / (2 * Math.abs(bulge));
  const [ux, uy] = [(bx - ax) / chord, (by - ay) / chord];
  const back = Math.sign(bulge) * (radius - Math.abs(bulge));
  const centre: Point = [(ax + bx) / 2 - uy * back, (ay + by) / 2 + ux * back];
  const angle = (x: number, y: number) =>
    (Math.atan2(y - centre[1], x - centre[0]) * 180) / Math.PI;
  const from = angle(ax, ay);
  const sweep =
    ((2 * Math.asin(chord / 2 / radius) * 180) / Math.PI) * Math.sign(bulge);
  return { centre, radius, from, to: from + sweep };
}

const back = (bulge: number) => bulging([10, 14], [-10, 14], bulge);

/** The side of each plot that its features stand on, and the outline. */
export const shapes: Record<string, { curve: Curve; outline: PathPoint[] }> = {
  "one side that bulges out": shape(back(5), [
    [-10, 0],
    [10, 0],
  ]),
  "one side that bulges in": shape(back(-3), [
    [-10, 0],
    [10, 0],
  ]),
  "a shallow side": shape(back(1.2), [
    [-10, 0],
    [10, 0],
  ]),
  "three curved sides": shape(back(4), [
    [-10, 14, -2],
    [-10, 0],
    [10, 0, 3],
  ]),
  "a circle with a short frontage": shape(
    { centre: [0, 8], radius: 9, from: -75, to: 255 },
    [],
  ),
};

function shape(curve: Curve, rest: PathPoint[]) {
  const points = along(curve);
  const [first, second] = rest;
  // Where a side of the rest starts at the end of the curve, it takes that point's place.
  if (first?.[2] !== undefined && second !== undefined) points.pop();
  return { curve, outline: [...points, ...rest] };
}

/** What stands along the curve. Paths and outlines are in the frame the plots are drawn in. */
export interface Features {
  walls?: Record<string, { path: PathPoint[]; thickness: number; top: number }>;
  /** A gate through a wall, `at` metres along it. */
  gate?: { on: string; at: number };
  /** Paved yards, which are spaces of the plot. */
  yards?: Record<string, Outline>;
  /** Buildings of one room each, with walls 0.4 m thick and a door in the middle of one edge. */
  rooms?: Record<string, Room>;
  /** Masses of the plot. */
  masses?: Record<string, Solid>;
  /** Round buildings with walls 0.4 m thick, which are entered from the hut. */
  towers?: Record<string, { circle: [number, number, number]; roof: object }>;
  /** The parts of the plan that are members, where the buildings do not make them plain. */
  regions?: Record<string, PathPoint[]>;
}

interface Solid {
  outline: Outline;
  top: number;
}

interface Room {
  outline: PathPoint[];
  edges?: Space["edges"];
  /** The edge the door is on. */
  door: number;
  /** Masses of the room's building. */
  masses?: Record<string, Solid>;
}

/** A strip whose curved side is straight pieces instead, for a region. */
export function wedge(
  curve: Curve,
  insets: [near: number, far: number],
  [from, to]: [from: number, to: number],
): PathPoint[] {
  const pieces = 6;
  const [near, far] = insets;
  const aside = 0.1 / curve.radius / radians(1);
  return [
    ...Array.from({ length: pieces + 1 }, (_, i) =>
      pointAt(curve, near, from + ((to - from) * i) / pieces),
    ),
    // Its sides turn at the edge of the plot, so that they pass through the corners of walls there,
    // and keep clear of the corners at the other end of the walls.
    pointAt(curve, 0, to),
    pointAt(curve, far, to + aside),
    pointAt(curve, far, from + aside),
    pointAt(curve, 0, from),
  ];
}

/** The point an inset within the plot at an angle along its curve. */
function pointAt(curve: Curve, inset: number, angle: number): PathPoint {
  const radius = curve.radius - Math.sign(curve.to - curve.from) * inset;
  return [
    curve.centre[0] + radius * Math.cos(radians(angle)),
    curve.centre[1] + radius * Math.sin(radians(angle)),
  ];
}

/** The outline of a part of the plot along its curve, between two angles and two insets. */
export function strip(
  curve: Curve,
  [near, far]: [near: number, far: number],
  [from, to]: [from: number, to: number],
): PathPoint[] {
  return [
    ...along(curve, near, { from, to }),
    pointAt(curve, far, to),
    pointAt(curve, far, from),
  ];
}

const wallType = { construction: "masonry", thickness: 0.4 } as const;

/** A plot with its features, turned by `rotation` degrees about its origin and then moved. */
export function curvedPlot(
  outline: PathPoint[],
  {
    walls = {},
    gate,
    yards = {},
    rooms = {},
    masses = {},
    towers = {},
    regions,
  }: Features,
  { rotation = 0, offset = [0, 0] as Point } = {},
): { file: BuildingFile; request: LandmarkAssignments } {
  const [c, s] = [Math.cos(radians(rotation)), Math.sin(radians(rotation))];
  const place = ([x, y, ...bulge]: PathPoint): PathPoint =>
    [offset[0] + x * c - y * s, offset[1] + x * s + y * c, ...bulge].map(
      whole,
    ) as PathPoint;
  const frontage = outline.findIndex(
    (p, i) =>
      p[2] === undefined && isLevel(p, outline[(i + 1) % outline.length]),
  );
  const file = {
    version: 1,
    id: "plot",
    types: { walls: { stone: wallType } },
    defaults: { wall: "stone", partition: "stone", surface: "stone" },
    plot: {
      outline: { points: outline.map(place) },
      frontage: [frontage],
      surface: "grass",
      levels: { ground: 0 },
      walls: Object.fromEntries(
        Object.entries(walls).map(([id, { path, thickness, top }]) => [
          id,
          {
            path: path.map(place),
            construction: "masonry",
            thickness,
            top,
          },
        ]),
      ),
      ...(gate
        ? {
            openings: {
              gate: {
                ...gate,
                edge: 0,
                width: 1.6,
                height: 1.8,
                kind: "gate",
                face: "right",
              },
            },
          }
        : {}),
      spaces: Object.fromEntries(
        Object.entries(yards).map(([id, of]) => [
          id,
          {
            level: "ground",
            outline: moved(of, place),
            edges: "open",
            ceiling: "none",
            surface: "stone",
          },
        ]),
      ),
      masses: massesOf(masses, place),
    },
    buildings: {
      hut: {
        origin: place([-2, 3]) as Point,
        rotation,
        levels: { ground: 0 },
        spaces: {
          "hut-room": {
            level: "ground",
            outline: { rect: [0, 0, 4, 3] },
            ceiling: { kind: "flat", top: 2.6 },
          },
        },
        openings: { "hut-door": door("hut-room", 0, 2) },
        roofs: { "hut-roof": { kind: "flat", over: "hut-room", eaves: 3 } },
      },
      ...Object.fromEntries(
        Object.entries(rooms).map(([id, room]) => [
          id,
          buildingOf(id, room, place([0, 0]) as Point, rotation),
        ]),
      ),
      ...Object.fromEntries(
        Object.entries(towers).map(
          ([
            id,
            {
              circle: [x, y, radius],
              roof,
            },
          ]) => [
            id,
            {
              origin: place([x, y]) as Point,
              rotation,
              levels: { ground: 0 },
              spaces: {
                [`${id}-room`]: {
                  level: "ground",
                  outline: { circle: [0, 0, radius] },
                  ceiling: { kind: "flat", top: 3.6 },
                },
              },
              roofs: {
                [`${id}-roof`]: { over: `${id}-room`, eaves: 4, ...roof },
              },
            },
          ],
        ),
      ),
    },
  } as unknown as BuildingFile;
  const members = Object.entries(regions ?? {}).map(([id, region]) => [
    id,
    { region: region.map(place) as Point[] },
  ]);
  return {
    file,
    request: {
      ...(members.length > 0 ? { members: Object.fromEntries(members) } : {}),
      ...(Object.keys(towers).length > 0
        ? {
            thresholds: {
              "hut-door": { serves: ["hut", ...Object.keys(towers)] },
            },
          }
        : {}),
    },
  };
}

function isLevel(a: PathPoint, b: PathPoint | undefined): boolean {
  return b !== undefined && Math.abs(a[1] - b[1]) < 1e-9 && a[1] < 1;
}

function corners([x, y, w, d]: [number, number, number, number]): PathPoint[] {
  return [
    [x, y],
    [x + w, y],
    [x + w, y + d],
    [x, y + d],
  ];
}

const massesOf = (
  masses: Record<string, Solid>,
  place = (p: PathPoint) => p.map(whole) as PathPoint,
): Record<string, Mass> =>
  Object.fromEntries(
    Object.entries(masses).map(([id, { outline, top }]) => [
      id,
      {
        outline: moved(outline, place),
        bottom: 0,
        top,
        construction: "masonry",
      },
    ]),
  );

function moved(of: Outline, place: (p: PathPoint) => PathPoint): Outline {
  if ("points" in of) return { points: of.points.map(place) };
  if ("rect" in of) return { points: corners(of.rect).map(place) };
  const [x, y, radius] = of.circle;
  return { circle: [...(place([x, y]) as Point), radius] };
}

const door = (on: string, edge: number, at: number) => ({
  on,
  edge,
  at,
  width: 1,
  height: 2,
  kind: "door",
  entrance: true,
});

function buildingOf(
  id: string,
  { outline, edges, door: edge, masses = {} }: Room,
  origin: Point,
  rotation: number,
) {
  const [a, b] = [outline[edge], outline[(edge + 1) % outline.length]] as [
    PathPoint,
    PathPoint,
  ];
  const middle = whole(Math.hypot(b[0] - a[0], b[1] - a[1]) / 2);
  return {
    origin,
    rotation,
    levels: { ground: 0 },
    spaces: {
      [`${id}-room`]: {
        level: "ground",
        outline: { points: outline.map((p) => p.map(whole) as PathPoint) },
        ceiling: { kind: "flat", top: 3 },
        ...(edges === undefined ? {} : { edges }),
      },
    },
    openings: { [`${id}-door`]: door(`${id}-room`, edge, middle) },
    masses: massesOf(masses),
    roofs: { [`${id}-roof`]: { kind: "flat", over: `${id}-room`, eaves: 3.4 } },
  };
}
