/** Round rooms that share or touch the walls of their neighbours, for the tests of the shell. */

import type { PathPoint, Space, WallSpec } from "../format/building.ts";
import {
  add,
  direction,
  distance,
  type Point,
  scale,
} from "../model/vector.ts";
import { fileWith } from "../walls/test-walls.ts";
import { randomOf } from "./test-coverage.ts";
import { onPlot } from "./test-ranges.ts";

const mm = (x: number) => Number(x.toFixed(3));

interface Beside {
  radius: number;
  /** The hall's outline, from the tower's centre. The curved edge follows the tower's circle. */
  points: PathPoint[];
  edges: ({ wall: WallSpec } | null)[];
  /** The wall between the two rooms. */
  shared: WallSpec;
  /** Every other wall that `edges` leaves out. */
  wall: WallSpec;
  origin: Point;
  rotation: number;
}

/** A round room, `tower`, and a room beside it, `hall`, under flat ceilings and roofs. */
export function besideTower(beside: Beside) {
  const { radius, points, edges, shared, wall, origin, rotation } = beside;
  const room = (outline: Space["outline"], more: object = {}): Space => ({
    level: "ground",
    outline,
    ceiling: { kind: "flat", top: 3 },
    ...more,
  });
  return {
    ...onPlot({
      origin,
      rotation,
      levels: { ground: 0 },
      spaces: {
        tower: room({ circle: [0, 0, radius] }),
        hall: room({ points }, { edges }),
      },
      roofs: {
        "tower-roof": { kind: "flat", over: "tower", eaves: 3.4 },
        "hall-roof": { kind: "flat", over: "hall", eaves: 3.4 },
      },
    }),
    defaults: { wall, partition: shared, surface: "stone" },
  };
}

/**
 * A round room, `tower`, and a room beside it, `hall`, that shares an arc of its wall. The arc often
 * starts or ends at the seam, the point where the tower's circle starts and ends. The walls differ
 * in thickness, and the hall's leave the tower at various angles. Every ceiling is flat.
 */
export function randomRound(seed: number) {
  const random = randomOf(seed * 7919 + 13);
  for (let i = 0; i < 5; i++) random();
  const pick = <T>(from: T[]) => from[Math.floor(random() * from.length)] as T;
  const between = (low: number, high: number) =>
    mm(low + random() * (high - low));
  const wall = (): { wall: WallSpec } => ({
    wall: {
      construction: "masonry",
      thickness: pick([0.3, 0.4, between(0.15, 0.9)]),
    },
  });
  const radius = between(1.4, 2.5);
  const sweep = pick([60, 90, 90, 120, between(40, 120)]);
  const start = pick([0, 0, -sweep, -sweep / 2, between(0, 360)]);
  const on = (degrees: number): Point => {
    const [x, y] = scale(direction(degrees), radius);
    return [mm(x), mm(y)];
  };
  const [first, last] = [on(start), on(start + sweep)];
  // The hall's far wall clears the tower.
  const least = Math.max(
    2,
    (radius + 1.2) / Math.cos((sweep * Math.PI) / 360) - radius,
  );
  const out = (from: Point, degrees: number): Point => {
    const length = between(least, least + 2);
    const [x, y] = add(from, scale(direction(degrees), length));
    return [mm(x), mm(y)];
  };
  /** How far a wall of the hall leans away from the other, in degrees, or towards it below 0. */
  const lean = () => pick([0, 0, between(-sweep / 4, 35)]);
  const points: PathPoint[] = [
    first,
    out(first, start - lean()),
    out(last, start + sweep + lean()),
    [
      ...last,
      -mm(radius - Math.sqrt(radius ** 2 - (distance(first, last) / 2) ** 2)),
    ],
  ];
  const [shared, right, far, left] = [wall(), wall(), wall(), wall()];
  return besideTower({
    radius,
    points,
    edges: [right, far, left, shared],
    shared: shared.wall,
    origin: [between(15, 20), between(14, 18)],
    rotation: pick([0, 90, between(0, 360)]),
    wall: wall().wall,
  });
}

/**
 * A round tower under a cone, and a house beside it, under a flat roof, whose wall touches the
 * tower's circle. Each coordinate of the house can be a millimetre out. The cone's eaves reach over
 * the house, so they cut its walls near where the two touch.
 */
export function randomTower(seed: number) {
  const random = randomOf(seed * 7919 + 29);
  for (let i = 0; i < 5; i++) random();
  const pick = <T>(from: T[]) => from[Math.floor(random() * from.length)] as T;
  const between = (low: number, high: number) =>
    mm(low + random() * (high - low));
  const slip = () => pick([-0.001, 0, 0.001]);
  const wall = {
    construction: "masonry" as const,
    thickness: pick([0.4, 0.4, between(0.25, 0.5)]),
  };
  const radius = between(1, 2.8);
  const [width, depth] = [between(3, 7), between(3.5, 6.5)];
  const rotation = pick([0, 0, 90, between(0, 360)]);
  // From the tower's centre, in the house's frame, to the house's corner. The tower touches the
  // house's wall at one of its corners or along it.
  const along = pick([0, 0, -depth, -depth / 2]);
  const corner: Point = add(
    scale(direction(rotation), radius + slip()),
    scale(direction(rotation + 90), along + slip()),
  );
  const room = (outline: Space["outline"]): Space => ({
    level: "ground",
    outline,
    ceiling: { kind: "flat", top: 3 },
  });
  const points: Point[] = [
    [0, 0],
    [width, 0],
    [width, depth],
    [0, depth],
  ];
  const file = fileWith(
    {},
    {
      walls: {
        entry: {
          path: [
            [-15, -15],
            [-10, -15],
          ],
          construction: "masonry",
          thickness: 0.3,
          top: 2,
        },
      },
      openings: {
        gate: {
          on: "entry",
          edge: 0,
          at: 2,
          width: 1,
          height: 1.5,
          sill: 0,
          entrance: true,
        },
      },
    },
  );
  return {
    ...file,
    defaults: { wall, partition: wall },
    buildings: {
      tower: {
        origin: [10, 10],
        levels: { ground: 0 },
        spaces: { "tower-room": room({ circle: [0, 0, radius] }) },
        roofs: {
          "tower-roof": {
            kind: "cone",
            outline: { circle: [0, 0, mm(radius + wall.thickness / 2)] },
            eaves: 3.4,
            rise: 2,
          },
        },
      },
      house: {
        origin: [mm(10 + corner[0]), mm(10 + corner[1])],
        rotation,
        levels: { ground: 0 },
        spaces: { "house-room": room({ points }) },
        roofs: {
          "house-roof": { kind: "flat", over: "house-room", eaves: 3.4 },
        },
      },
    },
  };
}
