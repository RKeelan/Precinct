import { describe, expect, test } from "bun:test";
import type {
  BuildingEntry,
  BuildingFile,
  Plot,
  Space,
} from "../format/building.ts";
import { changed, findingsOf, resolved } from "./test-file.ts";

type Change = (file: BuildingFile, house: BuildingEntry, plot: Plot) => void;

/** The test file's space `hall`. */
function hall(house: BuildingEntry): Space {
  const space = house.spaces?.hall;
  if (space === undefined) throw new Error("no hall");
  return space;
}

const H = "/buildings/house";

/** Each case: what it checks, the change that breaks it, and the finding it gives. */
function check(cases: [string, Change, string][]) {
  test.each(cases)("%s", (_, change, finding) => {
    expect(findingsOf(changed(change))).toContain(finding);
  });
}

describe("identifiers and references", () => {
  check([
    [
      "an identifier used twice",
      (_, h) => {
        h.walls = {
          hall: {
            path: [
              [0, -2],
              [8, -2],
            ],
            type: "stone",
            top: 2,
          },
        };
      },
      `${H}/walls/hall: identifier "hall" is already used at ${H}/spaces/hall (hall)`,
    ],
    [
      "a copy's identifier used twice",
      (_, h) => {
        h.openings = {
          "hall-door": {
            on: "hall",
            edge: 2,
            division: "bays",
            bays: [0, 1],
            type: "door",
          },
          "hall-door-1": { on: "hall", edge: 0, at: 6, type: "door" },
        };
      },
      `${H}/openings/hall-door: identifier "hall-door-1" is already used at ${H}/openings/hall-door-1 (hall-door-1)`,
    ],
    [
      "a level name used by a building and its wing",
      (_, h) => {
        h.wings = { tower: { levels: { first: 3.2 } } };
      },
      `${H}/wings/tower/levels/first: level "first" is also a level of building "house"`,
    ],
    [
      "a reference to a level that does not exist",
      (_, h) => {
        hall(h).ceiling = {
          kind: "flat",
          top: { level: "attic", offset: -0.2 },
        };
      },
      `${H}/spaces/hall/ceiling/top/level: unknown level "attic" (hall)`,
    ],
    [
      "a level held by a wing, named by its building",
      (_, h) => {
        h.wings = { tower: { levels: { belfry: 9 } } };
        hall(h).ceiling = { kind: "flat", top: "belfry" };
      },
      `${H}/spaces/hall/ceiling/top: level "belfry" is held by wing "tower", not building "house" (hall)`,
    ],
    [
      "a reference to a wall type that does not exist",
      (_, h) => {
        hall(h).edges = "brick";
      },
      `${H}/spaces/hall/edges: unknown wall type "brick" (hall)`,
    ],
    [
      "a reference to a division that does not exist",
      (_, h) => {
        h.openings = {
          light: { on: "hall", edge: 0, division: "bay", bay: 0, type: "door" },
        };
      },
      `${H}/openings/light/division: unknown division "bay" (light)`,
    ],
    [
      "a reference to a space held by a wing",
      (_, h) => {
        h.wings = {
          tower: {
            spaces: {
              stage: {
                level: "ground",
                outline: { rect: [20, 0, 4, 4] },
                ceiling: "none",
              },
            },
          },
        };
        h.openings = { light: { on: "stage", edge: 0, at: 1, type: "door" } };
      },
      `${H}/openings/light/on: space "stage" is held by wing "tower", not building "house" (light)`,
    ],
    [
      "a reference to a feature of the wrong sort",
      (_, h) => {
        h.stairs = {
          steps: {
            kind: "flight",
            in: "roof",
            path: [
              [1, 1],
              [3, 1],
            ],
            width: 1,
            serves: ["ground", "first"],
          },
        };
      },
      `${H}/stairs/steps/in: "roof" is a roof, not a space (steps)`,
    ],
    [
      "an opening type that does not exist",
      (_, h) => {
        h.openings = { light: { on: "hall", edge: 0, at: 1, type: "window" } };
      },
      `${H}/openings/light/type: unknown opening type "window" (light)`,
    ],
    [
      "a fixture type that does not exist",
      (_, h) => {
        h.fixtures = { bench: { type: "pew", position: [1, 1] } };
      },
      `${H}/fixtures/bench/type: unknown fixture type "pew" (bench)`,
    ],
    [
      "a frontage edge the outline does not have",
      (_, __, p) => {
        p.frontage = [0, 4];
      },
      "/plot/frontage/1: edge 4 does not exist: the outline has 4 edges (test)",
    ],
    [
      "an opening's edge the outline does not have",
      (_, h) => {
        h.openings = { light: { on: "hall", edge: 4, at: 1, type: "door" } };
      },
      `${H}/openings/light/edge: edge 4 does not exist: the outline has 4 edges (light)`,
    ],
    [
      "a course's edge the outline does not have",
      (_, h) => {
        h.courses = {
          plinth: { kind: "plinth", on: "hall", edges: [0, 7], height: 0.4 },
        };
      },
      `${H}/courses/plinth/edges/1: edge 7 does not exist: the outline has 4 edges (plinth)`,
    ],
    [
      "a roof parapet's edge the outline does not have",
      (_, h) => {
        h.roofs = {
          roof: {
            kind: "flat",
            over: "hall",
            eaves: 3,
            parapet: { kind: "parapet", height: 1, edges: [5] },
          },
        };
      },
      `${H}/roofs/roof/parapet/edges/0: edge 5 does not exist: the outline has 4 edges (roof)`,
    ],
    [
      "inside or outside given for a path",
      (_, h) => {
        h.walls = {
          screen: {
            path: [
              [0, -2],
              [8, -2],
            ],
            type: "stone",
            top: 2,
          },
        };
        h.openings = {
          gap: { on: "screen", edge: 0, at: 4, type: "door", face: "inside" },
        };
      },
      `${H}/openings/gap/face: "inside" is a face of a space's edge: on a path, use "left" or "right" (gap)`,
    ],
    [
      "left or right given for an edge of a space",
      (_, h) => {
        h.courses = {
          string: {
            kind: "string-course",
            on: "hall",
            face: "left",
            height: 2,
          },
        };
      },
      `${H}/courses/string/face: "left" is a face of a path: on a space's edge, use "inside" or "outside" (string)`,
    ],
    [
      "a length that is not a whole number of millimetres",
      (_, h) => {
        h.origin = [10.0005, 10];
      },
      `${H}/origin/0: must be a whole number of millimetres (house)`,
    ],
    [
      "an angle finer than a thousandth of a degree",
      (_, h) => {
        h.rotation = 12.0001;
      },
      `${H}/rotation: must be a whole number of thousandths of a degree (house)`,
    ],
    [
      "an opening kind given a dimension it does not take",
      (file) => {
        if (file.types?.openings !== undefined) {
          file.types.openings.slit = {
            width: 0.3,
            height: 1,
            kind: "window",
            leaves: 2,
          };
        }
      },
      '/types/openings/slit/leaves: kind "window" does not take "leaves" (slit)',
    ],
    [
      "a fixture placed by position whose type has a width and no depth",
      (file, h) => {
        file.types = {
          ...file.types,
          fixtures: { bar: { kind: "barrier", width: 1, height: 0.8 } },
        };
        h.fixtures = { table: { type: "bar", in: "hall", position: [2, 2] } };
      },
      `${H}/fixtures/table/type: missing dimension "depth" (table)`,
    ],
    [
      "a fixture on a path whose type has a diameter",
      (_, h) => {
        h.fixtures = {
          row: {
            type: "stool",
            path: [
              [1, 1],
              [4, 1],
            ],
          },
        };
      },
      `${H}/fixtures/row/type: a fixture on a path takes a width and a height, and not "diameter" (row)`,
    ],
  ]);
});

describe("outlines and divisions", () => {
  check([
    [
      "an outline that crosses itself",
      (_, h) => {
        h.masses = {
          tie: {
            outline: {
              points: [
                [0, 6],
                [2, 8],
                [2, 6],
                [0, 8],
              ],
            },
            bottom: 0,
            top: 1,
          },
        };
      },
      `${H}/masses/tie/outline/points: the outline crosses itself (tie)`,
    ],
    [
      "an outline that runs clockwise",
      (_, h) => {
        h.masses = {
          block: {
            outline: {
              points: [
                [0, 6],
                [0, 8],
                [2, 8],
                [2, 6],
              ],
            },
            bottom: 0,
            top: 1,
          },
        };
      },
      `${H}/masses/block/outline/points: the outline runs clockwise (block)`,
    ],
    [
      "an outline with an edge of no length",
      (_, h) => {
        h.masses = {
          block: {
            outline: {
              points: [
                [0, 6],
                [2, 6],
                [2, 6],
                [2, 8],
              ],
            },
            bottom: 0,
            top: 1,
          },
        };
      },
      `${H}/masses/block/outline/points/1: edge 1 has no length (block)`,
    ],
    [
      "a bulge greater than half its chord",
      (_, h) => {
        h.masses = {
          block: {
            outline: {
              points: [
                [0, 6],
                [2, 6, -1.2],
                [2, 8],
                [0, 8],
              ],
            },
            bottom: 0,
            top: 1,
          },
        };
      },
      `${H}/masses/block/outline/points/1/2: the bulge is greater than half the chord (block)`,
    ],
    [
      "a path with two successive points that coincide",
      (_, h) => {
        h.walls = {
          screen: {
            path: [
              [0, -2],
              [0, -2],
              [8, -2],
            ],
            type: "stone",
            top: 2,
          },
        };
      },
      `${H}/walls/screen/path/0: points 0 and 1 coincide (screen)`,
    ],
    [
      "a free-standing wall whose path crosses itself",
      (_, h) => {
        h.walls = {
          screen: {
            path: [
              [0, -2],
              [4, -4],
              [4, -2],
              [0, -4],
            ],
            type: "stone",
            top: 2,
          },
        };
      },
      `${H}/walls/screen/path: the path crosses itself (screen)`,
    ],
    [
      "a principal frontage edge that is curved",
      (_, __, p) => {
        p.outline = {
          points: [
            [0, 0, 5],
            [40, 0],
            [40, 40],
            [0, 40],
          ],
        };
      },
      "/plot/frontage/0: the principal frontage edge, 0, is curved (test)",
    ],
    [
      "a division whose lengths do not fit its axis",
      (_, h) => {
        h.divisions = { bays: { from: [0, 0], to: [8, 0], pattern: [3, 3] } };
      },
      `${H}/divisions/bays/pattern: the bays add up to 6, but the length to divide is 8 (bays)`,
    ],
    [
      "a division whose shared bays have no length",
      (_, h) => {
        h.divisions = {
          bays: { from: [0, 0], to: [8, 0], pattern: [8, { count: 2 }] },
        };
      },
      `${H}/divisions/bays/pattern: the bays of fixed length add up to 8, which leaves no length for the shared bays of the 8 to divide (bays)`,
    ],
    [
      "a bay the division does not have",
      (_, h) => {
        h.openings = {
          light: {
            on: "hall",
            edge: 0,
            division: "bays",
            bay: 4,
            type: "door",
          },
        };
      },
      `${H}/openings/light/bay: bay 4 does not exist: division "bays" has 4 bays (light)`,
    ],
    [
      "a line the division does not have",
      (_, h) => {
        h.supports = {
          pier: {
            kind: "pilaster",
            on: "hall",
            edge: 0,
            division: "bays",
            lines: [3, 5],
            width: 0.3,
            projection: 0.2,
            height: 2,
          },
        };
      },
      `${H}/supports/pier/lines: line 5 does not exist: division "bays" has 5 lines (pier)`,
    ],
    [
      "a run whose first is greater than its last",
      (_, h) => {
        h.openings = {
          light: {
            on: "hall",
            edge: 0,
            division: "bays",
            bays: [2, 1],
            type: "door",
          },
        };
      },
      `${H}/openings/light/bays: the run [2, 1] starts after it ends (light)`,
    ],
    [
      "a bay whose centre does not fall on the edge",
      (_, h) => {
        h.divisions = {
          bays: { from: [0, 0], to: [16, 0], pattern: [{ count: 4 }] },
        };
        h.openings = {
          light: {
            on: "hall",
            edge: 0,
            division: "bays",
            bay: 3,
            type: "door",
          },
        };
      },
      `${H}/openings/light/bay: the centre of bay 3 of division "bays" does not fall on edge 0 (light)`,
    ],
    [
      "a named division used on a curved edge",
      (_, h) => {
        h.spaces = {
          apse: {
            level: "ground",
            outline: {
              points: [
                [0, 0, 4],
                [8, 0],
              ],
            },
            ceiling: { kind: "flat", top: 2.8 },
          },
        };
        h.roofs = {};
        h.openings = {
          light: {
            on: "apse",
            edge: 0,
            division: "bays",
            bay: 0,
            type: "door",
          },
        };
      },
      `${H}/openings/light/division: edge 0 is curved, and a named division is used only on a straight edge (light)`,
    ],
    [
      "a division line that does not cross the edge",
      (_, h) => {
        h.supports = {
          pier: {
            kind: "pilaster",
            on: "hall",
            edge: 1,
            division: "bays",
            line: 2,
            width: 0.3,
            projection: 0.2,
            height: 2,
          },
        };
      },
      `${H}/supports/pier/line: line 2 of division "bays" does not cross edge 1 (pier)`,
    ],
    [
      "a vault whose space does not begin and end on division lines",
      (_, h) => {
        h.divisions = {
          bays: { from: [-1, 0], to: [9, 0], pattern: [{ count: 4 }] },
        };
        hall(h).ceiling = {
          kind: "groin",
          springing: 2,
          top: 2.8,
          division: "bays",
        };
      },
      `${H}/spaces/hall/ceiling/division: the space does not begin and end on lines of division "bays" (hall)`,
    ],
    [
      "a vault whose span does not divide the bays it covers",
      (_, h) => {
        h.divisions = {
          bays: { from: [0, 0], to: [8, 0], pattern: [{ count: 3 }] },
        };
        hall(h).ceiling = {
          kind: "groin",
          springing: 2,
          top: 2.8,
          division: "bays",
          span: 2,
        };
      },
      `${H}/spaces/hall/ceiling/span: a span of 2 does not divide the 3 bays the space covers (hall)`,
    ],
    [
      "an edges list of the wrong length",
      (_, h) => {
        hall(h).edges = ["stone", "stone", "stone"];
      },
      `${H}/spaces/hall/edges: has 3 entries, but the outline has 4 edges (hall)`,
    ],
  ]);
});

describe("spaces, walls and placements", () => {
  check([
    [
      "a ceiling whose top is not above the floor",
      (_, h) => {
        hall(h).ceiling = { kind: "flat", top: -0.5 };
      },
      `${H}/spaces/hall/ceiling/top: the ceiling's top is not above the floor (hall)`,
    ],
    [
      "a vault whose top is not above its springing",
      (_, h) => {
        hall(h).ceiling = { kind: "barrel", springing: 2.8, top: 2.8 };
      },
      `${H}/spaces/hall/ceiling/top: the vault's top is not above its springing (hall)`,
    ],
    [
      "a wall type with party named in defaults",
      (file) => {
        file.defaults = { wall: "neighbour" };
      },
      '/defaults/wall: wall type "neighbour" is a party wall, which only an edge entry may name (test)',
    ],
    [
      "a wall type with party named by a free-standing wall",
      (_, h) => {
        h.walls = {
          screen: {
            path: [
              [0, -2],
              [8, -2],
            ],
            type: "neighbour",
            top: 2,
          },
        };
      },
      `${H}/walls/screen/type: wall type "neighbour" is a party wall, which only an edge entry may name (screen)`,
    ],
    [
      "a wall type with party named as an arcade's wall",
      (_, h) => {
        hall(h).edges = [
          {
            arcade: {
              kind: "arcade",
              pattern: [{ count: 2 }],
              support: { kind: "column", diameter: 0.4 },
              height: 2,
              wall: "neighbour",
            },
          },
          null,
          null,
          null,
        ];
      },
      `${H}/spaces/hall/edges/0/arcade/wall: wall type "neighbour" is a party wall, which only an edge entry may name (hall)`,
    ],
    [
      "an edge entry that names a party wall type and states party",
      (_, h) => {
        hall(h).edges = [{ wall: "neighbour", party: true }, null, null, null];
      },
      `${H}/spaces/hall/edges/0/party: wall type "neighbour" already makes the wall a party wall (hall)`,
    ],
    [
      "a parapet thicker than its wall",
      (_, h) => {
        h.walls = {
          screen: {
            path: [
              [0, -2],
              [8, -2],
            ],
            type: "stone",
            top: 2,
            parapet: { kind: "parapet", height: 1, side: "both" },
          },
        };
      },
      `${H}/walls/screen/parapet/thickness: a parapet on both sides needs 0.6, more than the wall's thickness of 0.5 (screen)`,
    ],
    [
      "an arcade whose edge does not end on division lines",
      (_, h) => {
        h.divisions = {
          bays: { from: [1, 0], to: [9, 0], pattern: [{ count: 4 }] },
        };
        hall(h).edges = [
          {
            arcade: {
              kind: "arcade",
              division: "bays",
              support: { kind: "column", diameter: 0.4 },
              height: 2,
            },
          },
          null,
          null,
          null,
        ];
      },
      `${H}/spaces/hall/edges/0/arcade/division: edge 0 does not begin and end on lines of division "bays" (hall)`,
    ],
    [
      "a bay counted on an edge with no arcade and no division",
      (_, h) => {
        h.openings = { light: { on: "hall", edge: 0, bay: 1, type: "door" } };
      },
      `${H}/openings/light/edge: edge 0 has no arcade whose division a bay or line could count in: name a division (light)`,
    ],
    [
      "a position beyond the ends of its edge",
      (_, h) => {
        h.openings = { light: { on: "hall", edge: 1, at: 6, type: "door" } };
      },
      `${H}/openings/light: the position is beyond the ends of edge 1 (light)`,
    ],
  ]);
});

describe("openings", () => {
  check([
    [
      "a pointed arch whose wider back puts its springing below the sill",
      (_, h) => {
        h.openings = {
          arch: {
            on: "hall",
            edge: 0,
            at: 4,
            sill: 0.3,
            width: 1.5,
            height: 1.6,
            head: "pointed",
            back: { width: 2, height: 1.7, drop: 0.1 },
          },
        };
      },
      `${H}/openings/arch/back/height: the head's rise of 1.732 at the back is greater than its height of 1.7 (arch)`,
    ],
    [
      "an opening type whose stated rise scales with the front's width",
      (file) => {
        file.types = {
          ...file.types,
          openings: {
            arch: {
              width: 1,
              height: 1.1,
              head: "pointed",
              rise: 0.75,
              front: { width: 2, height: 1.4 },
            },
          },
        };
      },
      "/types/openings/arch/front/height: the head's rise of 1.5 at the front is greater than its height of 1.4 (arch)",
    ],
    [
      "a head whose rise is greater than the hole's height",
      (_, h) => {
        h.openings = {
          arch: {
            on: "hall",
            edge: 0,
            at: 4,
            width: 3,
            height: 2,
            head: "pointed",
          },
        };
      },
      `${H}/openings/arch/head: the head's rise of 2.598 is greater than the hole's height of 2 (arch)`,
    ],
    [
      "a segmental head with no rise",
      (_, h) => {
        h.openings = {
          arch: {
            on: "hall",
            edge: 0,
            at: 4,
            width: 1,
            height: 2,
            head: "segmental",
          },
        };
      },
      `${H}/openings/arch/rise: a segmental head needs a rise (arch)`,
    ],
    [
      "a circle whose width and height differ",
      (_, h) => {
        h.openings = {
          rose: {
            on: "hall",
            edge: 0,
            at: 4,
            width: 1,
            height: 1.2,
            head: "circle",
            sill: 1,
          },
        };
      },
      `${H}/openings/rose/height: a circular hole's width and height must be equal (rose)`,
    ],
    [
      "a recess as deep as its wall",
      (_, h) => {
        h.openings = {
          niche: {
            on: "hall",
            edge: 0,
            at: 4,
            width: 1,
            height: 1,
            depth: 0.5,
            face: "inside",
          },
        };
      },
      `${H}/openings/niche/depth: the recess is 0.5 deep, which is not less than the wall's thickness of 0.5 (niche)`,
    ],
    [
      "a front smaller than the hole",
      (_, h) => {
        h.openings = {
          portal: {
            on: "hall",
            edge: 0,
            at: 4,
            width: 1.2,
            height: 2,
            front: { width: 1, height: 2.2 },
          },
        };
      },
      `${H}/openings/portal/front: the front is smaller than the hole (portal)`,
    ],
    [
      "an inset of 0 with a front",
      (_, h) => {
        h.openings = {
          portal: {
            on: "hall",
            edge: 0,
            at: 4,
            width: 1,
            height: 2,
            front: { width: 1.4, height: 2.2 },
            inset: 0,
          },
        };
      },
      `${H}/openings/portal/inset: with a front, the inset must be greater than 0 (portal)`,
    ],
    [
      "an inset as thick as the wall with a back",
      (_, h) => {
        h.openings = {
          splay: {
            on: "hall",
            edge: 0,
            at: 4,
            width: 1,
            height: 1,
            sill: 1,
            back: { width: 1.4, height: 1.2 },
            inset: 0.5,
          },
        };
      },
      `${H}/openings/splay/inset: with a back, the inset must be less than the wall's thickness (splay)`,
    ],
    [
      "an entrance that is a recess",
      (_, h) => {
        h.openings = {
          blind: {
            on: "hall",
            edge: 0,
            at: 4,
            width: 1,
            height: 2,
            depth: 0.2,
            entrance: true,
          },
        };
      },
      `${H}/openings/blind/entrance: an entrance cannot be a recess (blind)`,
    ],
  ]);

  test("allows the rise at a splayed face to exceed its height by exactly 1 mm", () => {
    const file = changed((_, h) => {
      h.openings = {
        arch: {
          on: "hall",
          edge: 0,
          at: 4,
          width: 0.5,
          height: 0.4,
          head: "round",
          back: { width: 1.002, height: 0.5 },
        },
      };
    });
    expect(findingsOf(file)).toEqual([]);
  });

  test("an inset greater than the wall's thickness", () => {
    const findings = findingsOf(
      changed((_, h) => {
        h.openings = {
          gap: { on: "hall", edge: 0, at: 4, width: 1, height: 2, inset: 0.6 },
        };
      }),
    );
    expect(findings).toEqual([
      `${H}/openings/gap/inset: the inset is greater than the wall's thickness of 0.5 (gap)`,
    ]);
  });

  test.each([undefined, "niche.lined", "fireplace.stone"] as const)(
    "a lock without a filling across the opening (%s)",
    (kind) => {
      const findings = findingsOf(
        changed((_, h) => {
          h.openings = {
            recess: {
              on: "hall",
              edge: 0,
              at: 4,
              width: 1,
              height: 2,
              depth: 0.2,
              lock: true,
              ...(kind === undefined ? {} : { kind }),
            },
          };
        }),
      );
      expect(findings).toContain(
        `${H}/openings/recess/lock: a lock needs a filling across the opening (recess)`,
      );
    },
  );

  test("an empty through opening cannot have a lock", () => {
    const findings = findingsOf(
      changed((_, h) => {
        h.openings = {
          gap: { on: "hall", edge: 0, at: 4, width: 1, height: 2, lock: true },
        };
      }),
    );
    expect(findings).toContain(
      `${H}/openings/gap/lock: a lock needs a filling across the opening (gap)`,
    );
  });

  test("a hole problem in a type is reported once, against the type", () => {
    const findings = findingsOf(
      changed((file, h) => {
        if (file.types?.openings !== undefined) {
          file.types.openings.arch = { width: 1, height: 2, head: "segmental" };
        }
        h.openings = {
          left: { on: "hall", edge: 0, at: 2, type: "arch" },
          right: { on: "hall", edge: 0, at: 6, type: "arch" },
        };
      }),
    );
    expect(findings).toEqual([
      "/types/openings/arch/rise: a segmental head needs a rise (arch)",
    ]);
  });
});

describe("roofs, shafts, masses and stairs", () => {
  check([
    [
      "a slopes list of the wrong length",
      (_, h) => {
        h.roofs = {
          roof: {
            kind: "pitched",
            over: "hall",
            eaves: 3,
            slopes: [40, null, 40],
          },
        };
      },
      `${H}/roofs/roof/slopes: has 3 slopes, but the outline has 4 edges (roof)`,
    ],
    [
      "a slope on a curved edge",
      (_, h) => {
        h.roofs = {
          roof: {
            kind: "pitched",
            outline: {
              points: [
                [0, 0],
                [8, 0],
                [8, 5, 1],
                [0, 5],
              ],
            },
            eaves: 3,
            slopes: [40, null, 40, null],
          },
        };
      },
      `${H}/roofs/roof/slopes/2: edge 2 is curved, and only a straight edge slopes (roof)`,
    ],
    [
      "a pitched roof whose outline is not convex",
      (_, h) => {
        h.roofs = {
          roof: {
            kind: "pitched",
            outline: {
              points: [
                [0, 0],
                [8, 0],
                [8, 5],
                [4, 2],
                [0, 5],
              ],
            },
            eaves: 3,
            slopes: [40, null, null, null, null],
          },
        };
      },
      `${H}/roofs/roof/outline: the outline of a pitched roof must be convex (roof)`,
    ],
    [
      "a dome on an outline that is not a circle",
      (_, h) => {
        h.roofs = { roof: { kind: "dome", over: "hall", eaves: 3, rise: 2 } };
      },
      `${H}/roofs/roof/over: a dome roof needs an outline that is a circle (roof)`,
    ],
    [
      "a dormer on an edge with no slope",
      (_, h) => {
        h.roofs = {
          roof: {
            kind: "pitched",
            over: "hall",
            eaves: 3,
            slopes: [40, null, 40, null],
            dormers: {
              dormer: {
                kind: "dormer",
                edge: 1,
                at: 2,
                sill: 3,
                width: 1,
                height: 1,
              },
            },
          },
        };
      },
      `${H}/roofs/roof/dormers/dormer/edge: edge 1 of the roof has no slope (dormer)`,
    ],
    [
      "a shaft whose to is not above its from",
      (_, h) => {
        h.shafts = {
          hatch: {
            outline: { rect: [1, 1, 1, 1] },
            from: "first",
            to: "ground",
          },
        };
      },
      `${H}/shafts/hatch/to: "to" is not above "from" (hatch)`,
    ],
    [
      "a mass whose top is not above its bottom",
      (_, h) => {
        h.masses = {
          block: { outline: { rect: [0, 6, 2, 2] }, bottom: 1, top: 1 },
        };
      },
      `${H}/masses/block/top: the top is not above the bottom (block)`,
    ],
    [
      "serves out of order",
      (_, h) => {
        h.stairs = {
          steps: {
            kind: "flight",
            path: [
              [1, 1],
              [3, 1],
            ],
            width: 1,
            serves: ["first", "ground"],
          },
        };
      },
      `${H}/stairs/steps/serves/1: the heights served must be in order, lowest first (steps)`,
    ],
    [
      "exits that do not number as serves",
      (_, h) => {
        h.stairs = {
          newel: {
            kind: "newel",
            position: [2, 2],
            diameter: 1.4,
            exits: [0, 90],
            serves: ["ground", "first", 6],
          },
        };
      },
      `${H}/stairs/newel/exits: has 2 exits, but the stair serves 3 heights (newel)`,
    ],
    [
      "a newel that climbs too little in a whole turn for headroom",
      (_, h) => {
        h.stairs = {
          newel: {
            kind: "newel",
            position: [2, 2],
            diameter: 1.4,
            exits: [0, 0],
            serves: [1, 3],
          },
        };
      },
      `${H}/stairs/newel/serves: the stair climbs only 2 m in a whole turn, which leaves less than 2 m of headroom; it must climb at least 2.2 m (newel)`,
    ],
    [
      "a newel whose treads are too shallow to walk, as a warning",
      (_, h) => {
        h.stairs = {
          newel: {
            kind: "newel",
            position: [2, 2],
            diameter: 1.4,
            exits: [270, 90],
            serves: [0, 2.8],
          },
        };
      },
      `${H}/stairs/newel/exits: warning: the stair's treads are 0.085 m deep at their centre line, less than 0.145 m; make the stair wider or give it more turn between its exits (newel)`,
    ],
    [
      "a ladder whose path has more than one segment",
      (_, h) => {
        h.stairs = {
          ladder: {
            kind: "ladder",
            path: [
              [1, 1],
              [2, 1],
              [2, 2],
            ],
            width: 0.5,
            serves: ["ground", "first"],
          },
        };
      },
      `${H}/stairs/ladder/path: a ladder's path has only one segment (ladder)`,
    ],
  ]);
});

describe("floor areas, dormers and fixtures on roofs", () => {
  check([
    [
      "a floor area outside its space",
      (_, h) => {
        hall(h).areas = {
          dais: { outline: { rect: [6, 1, 3, 2] }, rise: 0.2 },
        };
      },
      `${H}/spaces/hall/areas/dais/outline: the floor area is not within space "hall" (dais)`,
    ],
    [
      "two floor areas that partly overlap",
      (_, h) => {
        hall(h).areas = {
          dais: { outline: { rect: [1, 1, 3, 2] }, rise: 0.2 },
          step: { outline: { rect: [3, 2, 3, 2] }, rise: 0.1 },
        };
      },
      `${H}/spaces/hall/areas/step/outline: the floor area partly overlaps floor area "dais" (step)`,
    ],
    [
      "a dormer whose width runs beyond its edge",
      (_, h) => {
        h.roofs = {
          roof: {
            kind: "pitched",
            over: "hall",
            eaves: 3,
            slopes: [40, null, 40, null],
            dormers: {
              dormer: {
                kind: "dormer",
                edge: 0,
                at: 7.6,
                sill: 3,
                width: 1,
                height: 1,
              },
            },
          },
        };
      },
      `${H}/roofs/roof/dormers/dormer/width: the dormer runs beyond the ends of edge 0 (dormer)`,
    ],
    [
      "a fixture on a roof whose footprint is not within the roof's outline",
      (_, h) => {
        h.fixtures = {
          stack: {
            kind: "chimney",
            roof: "roof",
            position: [7.8, 2],
            width: 0.6,
            depth: 0.6,
            height: 2,
          },
        };
      },
      `${H}/fixtures/stack/position: the fixture's footprint is not within the outline of roof "roof" (stack)`,
    ],
    [
      "a round fixture on a roof that overhangs its outline",
      (_, h) => {
        h.fixtures = {
          finial: {
            kind: "finial",
            roof: "roof",
            position: [4, 0.2],
            diameter: 0.6,
            height: 1,
          },
        };
      },
      `${H}/fixtures/finial/position: the fixture's footprint is not within the outline of roof "roof" (finial)`,
    ],
    [
      "a pointed head whose written rise is greater than the height",
      (_, h) => {
        h.openings = {
          arch: {
            on: "hall",
            edge: 0,
            at: 4,
            width: 1,
            height: 2,
            head: "pointed",
            rise: 2.5,
          },
        };
      },
      `${H}/openings/arch/rise: the head's rise of 2.5 is greater than the hole's height of 2 (arch)`,
    ],
    [
      "an inset as thick as the wall with a front and a back",
      (_, h) => {
        h.openings = {
          splay: {
            on: "hall",
            edge: 0,
            at: 4,
            width: 1,
            height: 1,
            sill: 1,
            front: { width: 1.2, height: 1.1 },
            back: { width: 1.4, height: 1.2 },
            inset: 0.5,
          },
        };
      },
      `${H}/openings/splay/inset: with a back, the inset must be less than the wall's thickness (splay)`,
    ],
    [
      "a flying buttress's span that is not a whole number of millimetres",
      (_, h) => {
        h.supports = {
          flyer: {
            kind: "flying-buttress",
            on: "hall",
            edge: 0,
            at: 4,
            width: 0.5,
            span: 2.0005,
            height: 3,
          },
        };
      },
      `${H}/supports/flyer/span: must be a whole number of millimetres (flyer)`,
    ],
    [
      "a wing feature that names a division of its building",
      (_, h) => {
        h.wings = {
          tower: {
            spaces: {
              stage: {
                level: "ground",
                outline: { rect: [20, 0, 4, 4] },
                ceiling: {
                  kind: "groin",
                  springing: 2,
                  top: 2.8,
                  division: "bays",
                },
              },
            },
          },
        };
      },
      `${H}/wings/tower/spaces/stage/ceiling/division: division "bays" is held by building "house", not wing "tower" (stage)`,
    ],
    [
      "a wing feature that names a space of its building",
      (_, h) => {
        h.wings = {
          tower: {
            openings: { slit: { on: "hall", edge: 0, at: 2, type: "door" } },
          },
        };
      },
      `${H}/wings/tower/openings/slit/on: space "hall" is held by building "house", not wing "tower" (slit)`,
    ],
  ]);

  test("one area wholly within another, and areas that only touch, are allowed", () => {
    const file = changed((_, h) => {
      hall(h).areas = {
        dais: { outline: { rect: [1, 1, 4, 3] }, rise: 0.2 },
        step: { outline: { rect: [2, 2, 1, 1] }, rise: 0.4 },
        bay: { outline: { rect: [5, 1, 3, 3] }, rise: 0.1 },
      };
    });
    expect(findingsOf(file)).toEqual([]);
  });

  test("a span counts bays only in a ceiling", () => {
    const file = changed((_, h) => {
      hall(h).ceiling = {
        kind: "groin",
        springing: 2,
        top: 2.8,
        division: "bays",
        span: 2,
      };
    });
    expect(findingsOf(file)).toEqual([]);
  });
});

describe("one fault, one finding", () => {
  test("a bad wall type in one edge entry keeps the space", () => {
    const file = changed((_, h) => {
      hall(h).edges = ["brick", "stone", "stone", "stone"];
      h.openings = { light: { on: "hall", edge: 0, at: 2, type: "door" } };
    });
    expect(findingsOf(file)).toEqual([
      `${H}/spaces/hall/edges/0: unknown wall type "brick" (hall)`,
    ]);
  });

  test("an arcade whose division does not resolve keeps the space, and a bay counted in it gives no second finding", () => {
    const file = changed((_, h) => {
      hall(h).edges = [
        {
          arcade: {
            kind: "arcade",
            division: "aisle-bays",
            support: { kind: "column", diameter: 0.4 },
            height: 2,
          },
        },
        "stone",
        "stone",
        "stone",
      ];
      h.openings = {
        light: { on: "hall", edge: 0, bay: 1, type: "door", sill: 1 },
      };
    });
    expect(findingsOf(file)).toEqual([
      `${H}/spaces/hall/edges/0/arcade/division: unknown division "aisle-bays" (hall)`,
    ]);
  });

  test("an arcade whose pattern does not fit keeps the space", () => {
    const file = changed((_, h) => {
      hall(h).edges = [
        {
          arcade: {
            kind: "arcade",
            pattern: [3, 3],
            support: { kind: "column", diameter: 0.4 },
            height: 2,
          },
        },
        "stone",
        "stone",
        "stone",
      ];
    });
    expect(findingsOf(file)).toEqual([
      `${H}/spaces/hall/edges/0/arcade/pattern: the bays add up to 6, but the length to divide is 8 (hall)`,
    ]);
  });

  test("a ceiling whose height does not resolve keeps the space", () => {
    const file = changed((_, h) => {
      hall(h).ceiling = { kind: "flat", top: "attic" };
      h.openings = { light: { on: "hall", edge: 0, at: 2, type: "door" } };
    });
    expect(findingsOf(file)).toEqual([
      `${H}/spaces/hall/ceiling/top: unknown level "attic" (hall)`,
    ]);
  });
});

describe("newel treads", () => {
  test("finds nothing for a newel whose treads are deep enough", () => {
    const file = changed((_, h) => {
      h.stairs = {
        newel: {
          kind: "newel",
          position: [2, 2],
          diameter: 1.4,
          exits: [270, 270],
          serves: [0, 2.8],
        },
      };
    });
    expect(findingsOf(file)).toEqual([]);
  });

  test("leaves the model complete for a newel whose treads are shallow", () => {
    const file = changed((_, h) => {
      h.stairs = {
        newel: {
          kind: "newel",
          position: [2, 2],
          diameter: 1.4,
          exits: [270, 90],
          serves: [0, 2.8],
        },
      };
    });
    expect(resolved(file).ok).toBe(true);
  });
});
