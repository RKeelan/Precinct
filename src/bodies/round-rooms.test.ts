import { describe, expect, test } from "bun:test";
import type {
  BuildingFile,
  FreeWall,
  Outline,
  PathPoint,
  Roof,
  Space,
} from "../format/building.ts";
import { checkBuilding } from "../check.ts";
import type { Finding } from "../findings.ts";
import { randomOf } from "../layout/test-coverage.ts";
import { resolved } from "../model/test-file.ts";
import { cross, distance, dot, type Point } from "../model/vector.ts";
import { deriveWalls } from "../walls/derive.ts";
import { fileWith } from "../walls/test-walls.ts";
import { layoutOf } from "./derive.ts";

const WHOLE = 2 * Math.PI;
const WALL = { construction: "masonry", thickness: 0.4 } as const;

/** A room of the storey on a level, with a ceiling 3 m above its floor. */
function room(outline: Outline, level = "ground"): Space {
  const top = (level === "ground" ? 0 : 3.4) + 3;
  return { level, outline, ceiling: { kind: "flat", top } };
}

/**
 * A round room whose circle starts beside a wall of a room to its east, on that wall's line or a
 * millimetre or more off it. Another round room, or one with a curved side, can stand beyond it, a
 * second storey over the first room, and free-standing walls can leave the point where the circle
 * starts. The walls differ in thickness and many of them are short, so some walls overlap.
 */
function randomRounds(seed: number): BuildingFile {
  const random = randomOf(seed * 7919 + 13);
  for (let i = 0; i < 5; i++) random();
  const pick = <T>(from: T[]) => from[Math.floor(random() * from.length)] as T;
  const between = (low: number, high: number) =>
    Number((low + random() * (high - low)).toFixed(3));
  const mm = (x: number) => Number(x.toFixed(3));
  // Half the buildings have walls long enough to run clear of the round room.
  const roomy = random() < 0.5;
  const off = () =>
    pick(roomy ? [0, 0, 0.001] : [0, 0.001, -0.001, 0.002, between(-0.3, 0.6)]);
  const wall = () => ({
    ...WALL,
    thickness: pick([0.4, 0.4, between(0.15, 0.9)]),
  });
  const space = (outline: Outline, edges: number, level?: string): Space => ({
    ...room(outline, level),
    edges: Array.from({ length: edges }, () =>
      pick([null, null, { wall: wall() }]),
    ),
  });
  const radius = between(0.8, roomy ? 2 : 3.5);
  const west = mm(radius + off());
  const [south, north] = roomy
    ? [between(-5, -3), between(3, 5)]
    : [between(-3, 0.2), between(0.4, 4)];
  const east = mm(west + between(1.5, 5));
  const bulged: PathPoint = pick<PathPoint>([
    [east, north],
    [east, north, mm((east - west) * between(0.05, 0.45))],
  ]);
  const spaces: Record<string, Space> = {
    round: space({ circle: [0, 0, radius] }, 1),
    beside: space(
      {
        points: [
          [west, south],
          [east, mm(south + pick([0, between(-0.5, 0.5)]))],
          bulged,
          [mm(west + pick([0, 0, 0.001, between(-0.02, 0.02)])), north],
        ],
      },
      4,
    ),
  };
  const further = between(0.6, 3);
  if (random() < 0.4) {
    spaces.further = space(
      {
        circle: [
          mm(east + further + off()),
          between(-1, roomy ? 1 : 2),
          further,
        ],
      },
      1,
    );
  }
  if (random() < 0.4) {
    const over = pick([radius, radius, mm(radius + between(-0.3, 0.3))]);
    spaces.over = space({ circle: [0, 0, over] }, 1, "upper");
  }
  const walls: Record<string, FreeWall> = {};
  for (const name of ["first", "second"]) {
    if (random() < 0.7) continue;
    const angle = pick([0, Math.PI / 2, -Math.PI / 2, random() * WHOLE]);
    const length = between(0.4, 4);
    const start: PathPoint = pick<PathPoint>([
      [radius, 0],
      [radius, 0, mm(length * between(-0.45, 0.45))],
    ]);
    walls[name] = {
      path: [
        start,
        [mm(radius + length * Math.cos(angle)), mm(length * Math.sin(angle))],
      ],
      ...wall(),
      base: 0,
      top: between(1, 5),
    };
  }
  const roofs = Object.fromEntries(
    Object.entries(spaces).map(([over, { level }]) => [
      `${over}-roof`,
      { kind: "flat", over, eaves: level === "ground" ? 3.4 : 6.8 } as Roof,
    ]),
  );
  const entry: FreeWall = {
    path: [
      [-15, -15],
      [-10, -15],
    ],
    construction: "masonry",
    thickness: 0.3,
    top: 2,
  };
  const file = fileWith(
    {
      origin: [between(5, 15), between(5, 15)],
      rotation: pick([0, 90, 180, between(0, 360)]),
      levels: { ground: 0, upper: 3.4 },
      spaces,
      walls,
      roofs,
    },
    {
      walls: { entry },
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
  return { ...file, defaults: { wall: wall(), partition: wall() } };
}

/** How far a direction lies anticlockwise of another, in [0, 2π). */
function turnFrom(a: Point, b: Point): number {
  const angle = Math.atan2(cross(a, b), dot(a, b));
  return angle < -1e-6 ? angle + WHOLE : Math.max(0, angle);
}

/**
 * What is wrong with how the ground round each point is shared out: sectors and fills that do not
 * make one whole turn, and walls left with no ground there that no finding names.
 */
function badlyShared(file: BuildingFile, findings: Finding[]): string[] {
  const result = resolved(file);
  if (!result.ok) return [];
  const derived = deriveWalls(result.building);
  if (derived.findings.length > 0) return [];
  const { slices, bodies } = layoutOf(
    result.building,
    derived.walls,
    () => {},
  ).layout;
  const named = (name: string) =>
    findings.some(
      ({ feature, message }) =>
        feature === name || message.includes(`"${name}"`),
    );
  return slices.flatMap(({ node, reaches, joins, ends }) => {
    if (ends.length === 0) return [];
    const problems: string[] = [];
    let turn = 0;
    for (const [k, { sector }] of ends.entries()) {
      const width = turnFrom(sector.from, sector.to);
      const name = bodies[reaches[k]?.body ?? -1]?.name ?? "";
      if (width === 0 && !named(name)) problems.push(`${name} at node ${node}`);
      turn += width;
      if (joins[k]?.kind !== "opening") continue;
      // The gap lies between the square ends of the walls either side of it.
      const a = reaches[k]?.faces.tangent as Point;
      const b = reaches[(k + 1) % ends.length]?.faces.tangent as Point;
      turn += turnFrom([-a[1], a[0]], [b[1], -b[0]]);
    }
    if (Math.abs(turn - WHOLE) > 1e-4) {
      problems.push(`${turn} radians round node ${node}`);
    }
    return problems;
  });
}

/** A wall's end from its start, the bulge of the curve between them, and the wall's thickness. */
type End = [x: number, y: number, bulge?: number, thickness?: number];

/** A round room with free-standing walls that leave the point where its circle starts. */
function roundWith(radius: number, ends: Record<string, End>): BuildingFile {
  const walls = Object.entries(ends).map(
    ([name, [x, y, bulge = 0, thickness = 0.4]]): [string, FreeWall] => [
      name,
      {
        path: [bulge ? [radius, 0, bulge] : [radius, 0], [radius + x, y]],
        ...WALL,
        thickness,
        base: 0,
        top: 3,
      },
    ],
  );
  const file = fileWith({
    spaces: { round: room({ circle: [0, 0, radius] }) },
    walls: Object.fromEntries(walls),
    roofs: { roof: { kind: "flat", over: "round", eaves: 3.4 } },
  });
  return { ...file, defaults: { wall: WALL } };
}

/** The bodies of a file's walls and the ground round each point. */
function laidOut(file: BuildingFile) {
  const result = resolved(file);
  if (!result.ok) throw new Error(JSON.stringify(result.findings));
  const { walls } = deriveWalls(result.building);
  return layoutOf(result.building, walls, () => {}).layout;
}

/** The ground of each wall at the point where a round room's circle starts, 0 to 3 m up. */
function groundAt(file: BuildingFile): string[] {
  const { slices, bodies } = laidOut(file);
  const [slice] = slices
    .filter(({ base }) => base === 0)
    .toSorted((a, b) => b.reaches.length - a.reaches.length);
  const degrees = ([x, y]: Point) =>
    (Math.round((Math.atan2(y, x) * 180) / Math.PI) + 360) % 360;
  return (slice?.ends ?? []).map(({ sector }, k) => {
    const name = bodies[slice?.reaches[k]?.body ?? -1]?.name.split(":")[0];
    const [from, to] = [degrees(sector.from), degrees(sector.to)];
    return from === to ? `${name} none` : `${name} ${from} to ${to}`;
  });
}

describe("walls that meet a round room", () => {
  test("a wall cut by the edge of a cone roof beside a round room's wall can be checked", () => {
    // The east room's west wall runs beside the round room's, a millimetre off its line. The cone's
    // edge cuts it where the two walls stand side by side, and turns the piece within the cone by
    // the millimetre over its length, so the junction rule ends the wall there, within the round
    // room's. With the walls exactly in line there is no such end and nothing to report.
    const file = fileWith({
      spaces: {
        round: room({ circle: [0, 0, 2.039] }),
        beside: room({
          points: [
            [2.04, -1.859],
            [7.638, -1.859],
            [7.638, 2.528],
            [2.04, 2.528],
          ],
        }),
      },
      roofs: {
        "round-roof": {
          kind: "cone",
          outline: { circle: [0, 0, 2.239] },
          eaves: 3.242,
          rise: 1.945,
        },
        "beside-roof": { kind: "flat", over: "beside", eaves: 3.4 },
      },
      openings: {
        door: {
          on: "beside",
          edge: 0,
          at: 2.8,
          width: 1,
          height: 2,
          entrance: true,
        },
      },
    });
    const findings = checkBuilding(
      JSON.stringify({ ...file, defaults: { wall: WALL, partition: WALL } }),
    );
    expect(findings).not.toBeEmpty();
    for (const { feature, message } of findings) {
      expect(`${feature}: ${message}`).toMatch(
        /^round:0: the wall's body overlaps the body of wall "beside:3:stretch-\d"$/,
      );
    }
  });

  test("a short wall within the round room's wall is reported", () => {
    const messages = checkBuilding(
      JSON.stringify(roundWith(2, { short: [0, 0.2], long: [2, 2] })),
    ).map(({ feature, message }) => `${feature}: ${message}`);
    expect(messages).toContain(
      `short: the wall's body overlaps the body of wall "round:0"`,
    );
  });

  // The directions, in degrees, that the ground of each wall at the point runs between.
  test.each<[string, number, Record<string, End>, string[]]>([
    [
      // The wall's outer end lies 0.5 m up, where the round room's outer face, 2.2 m from its
      // centre, is 0.142 m to the right.
      "a short wall takes the ground as far as its square end",
      2,
      { short: [0, 0.5, 0, 0.8] },
      ["short 0 to 74", "round 74 to 180", "round 180 to 0"],
    ],
    [
      // The long wall's left face crosses the round room's outer face at (2.156, 0.439).
      "the walls either side of one left with no ground meet where their own faces cross",
      2,
      { short: [0, 0.2], long: [2, 2] },
      ["long 337 to 70", "short none", "round 70 to 180", "round 180 to 337"],
    ],
    [
      // The first wall has the half turn between its own end and the round room's.
      "a wall takes the ground of the wall beside it that has none",
      1,
      { first: [0.2, 0, -0.1], second: [0, -0.2, -0.1] },
      ["second 333 to 0", "first 0 to 180", "round none", "round 180 to 333"],
    ],
    [
      // The last wall leaves at 272 degrees and the round room's at 270, and they curve apart.
      "walls that curve apart are divided between their directions",
      0.65,
      {
        first: [0.15, 0, -0.07],
        second: [0, 2.7, 1.35],
        last: [0.25, 0, 0.12],
      },
      [
        "second 304 to 58",
        "first none",
        "round 58 to 180",
        "round 180 to 271",
        "last 271 to 304",
      ],
    ],
  ])("%s", (_, radius, walls, expected) => {
    expect(groundAt(roundWith(radius, walls))).toEqual(expected);
  });

  test("the walls either side of one left with no ground touch as far as their corner", () => {
    // Their faces cross at (2.156, 0.439), 0.466 m from the point.
    const { slices, bodies } = laidOut(
      roundWith(2, { short: [0, 0.2], long: [2, 2] }),
    );
    const slice = slices.find(({ reaches }) => reaches.length === 4);
    const covered = slice?.ends.map(({ left, right }, k) => [
      bodies[slice.reaches[k]?.body ?? -1]?.name,
      Number(left.covered.toFixed(3)),
      Number(right.covered.toFixed(3)),
    ]);
    expect(covered?.[0]?.slice(0, 2)).toEqual(["long", 0.466]);
    expect([covered?.[2]?.[0], covered?.[2]?.[2]]).toEqual(["round:0", 0.466]);
  });

  test("walls whose points lie a millimetre apart end where their faces cross", () => {
    // The hall's south wall starts a millimetre south of the point where the tower's circle does.
    const file = fileWith({
      spaces: {
        tower: room({ circle: [0, 0, 1.584] }),
        hall: {
          ...room({
            points: [
              [1.584, -0.001],
              [3.492, 0.001],
              [3.492, 3.633],
              [0, 3.633],
              [0, 1.584, -0.464],
            ],
          }),
          edges: [
            null,
            null,
            null,
            { wall: { ...WALL, thickness: 0.364 } },
            null,
          ],
        },
      },
    });
    const { slices } = laidOut({
      ...file,
      defaults: {
        wall: { ...WALL, thickness: 0.672 },
        partition: { ...WALL, thickness: 0.3 },
      },
    });
    const missed = slices.flatMap(({ joins, ends }) =>
      ends.flatMap(({ left }, k) => {
        const next = ends[(k + 1) % ends.length] as (typeof ends)[number];
        const meet = joins[k]?.meet;
        if (meet === undefined) return [];
        return [left.point, next.right.point]
          .map((p) => (p === undefined ? 0 : distance(p, meet)))
          .filter((d) => d > 1e-6 && d < 0.002);
      }),
    );
    expect(missed).toEqual([]);
  });

  for (let first = 0; first < 60; first += 10) {
    test(`random walls ${first} to ${first + 9} share the ground at every point`, () => {
      for (let seed = first; seed < first + 10; seed++) {
        const file = randomRounds(seed);
        const findings = checkBuilding(JSON.stringify(file));
        expect([seed, ...badlyShared(file, findings)]).toEqual([seed]);
        expect(findings.map((f) => f.category)).not.toContain("schema");
      }
    });
  }
});
