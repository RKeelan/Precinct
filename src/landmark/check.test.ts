/** The validator that every placement record passes through. */

import { describe, expect, test } from "bun:test";
import { checkPlacement, type PlacementRecord } from "./index.ts";

const spec = await Bun.file(
  new URL("../../docs/specs/landmark.md", import.meta.url),
).text();

/** The placement data of the specification's example. */
const example: PlacementRecord = JSON.parse(
  spec
    .split("## Placement record")[1]
    ?.match(/```json\n([\s\S]*?)\n```/)?.[1] ?? "null",
);

function faults(change: (record: PlacementRecord) => void): string[] {
  const record = structuredClone(example);
  change(record);
  return checkPlacement(record).map(
    ({ path, message }) => `${path}: ${message}`,
  );
}

const { west, east } = example.members as Record<
  "west" | "east",
  PlacementRecord["members"][string]
>;

describe("the specification's example", () => {
  test("keeps every rule", () => {
    expect(Object.keys(example.members)).toEqual(["west", "east"]);
    expect(checkPlacement(example)).toEqual([]);
  });

  test("lands where its placement check says", () => {
    // A quarter turn anticlockwise, with the middle of the frontage at [100, 100, 10].
    const place = ([x, y, z]: readonly [number, number, number]) => [
      100 - y,
      92 + x,
      10 + z,
    ];
    const { at, out } = example.thresholds
      .gate as PlacementRecord["thresholds"][string];
    expect(place(at)).toEqual([100, 100, 10]);
    const [x, y] = out;
    expect([-y, x]).toEqual([1, 0]);
    expect(
      [west, east].map((m) => place([0, 0, m.datum + m.height])[2]),
    ).toEqual([17, 15.4]);
    expect(place([0, 0, east.datum])[2]).toBe(10.4);
  });
});

const square = (x: number, y: number, size: number) =>
  [
    [x, y, 0],
    [x + size, y, 0],
    [x + size, y + size, 0],
    [x, y + size, 0],
  ] as [number, number, number][];

describe("a record is refused", () => {
  const cases: [string, (record: PlacementRecord) => void, string | RegExp][] =
    [
      [
        "a number that is not finite",
        (r) => {
          (r.members.west as typeof west).height = Number.NaN;
        },
        "/members/west/height: is not a finite number",
      ],
      [
        "a moved origin",
        (r) => {
          r.origin = [1, 0, 0];
        },
        "/origin: is not the origin of the plot's frame",
      ],
      [
        "a clockwise plot",
        (r) => {
          r.plot.reverse();
        },
        "/plot: does not run anticlockwise",
      ],
      [
        "a frontage past the end",
        (r) => {
          r.frontage = 4;
        },
        "/frontage: is not a corner of the plot",
      ],
      [
        "a facing that is not the frontage's",
        (r) => {
          r.facing = [0, 1];
        },
        "/facing: is not square to the principal frontage",
      ],
      [
        "a facing that is not a unit vector",
        (r) => {
          r.facing = [0, -2];
        },
        "/facing: is not a unit vector",
      ],
      [
        "no member and no crossing",
        (r) => {
          r.members = {};
          r.thresholds = {};
        },
        "/members: is empty, and there is no crossing",
      ],
      [
        "a ring that ends where it starts",
        (r) => {
          r.members.west?.ring.push([0, 2]);
        },
        "/members/west/ring: repeats the point [0, 2]",
      ],
      [
        "a ring that crosses itself",
        (r) => {
          (r.members.west as typeof west).ring = [
            [0, 2],
            [6, 12],
            [6, 2],
            [0, 12],
          ];
        },
        /^\/members\/west\/ring: crosses or touches itself near/,
      ],
      [
        "a ring that doubles back",
        (r) => {
          r.members.west?.ring.splice(2, 0, [6, 14], [6, 12.5]);
        },
        /^\/members\/west\/ring: crosses or touches itself near/,
      ],
      [
        "members that overlap",
        (r) => {
          (r.members.west as typeof west).ring = [
            [0, 2],
            [11, 2],
            [11, 12],
            [0, 12],
          ];
        },
        /^\/members\/east\/ring: overlaps member "west" near/,
      ],
      [
        "members that meet without sharing a corner",
        (r) => {
          (r.members.west as typeof west).ring = [
            [0, 2],
            [10, 2],
            [10, 8],
            [0, 8],
          ];
        },
        '/members/east/ring: does not have the corner [10, 8] of member "west"',
      ],
      [
        "a height of nothing",
        (r) => {
          (r.members.east as typeof east).height = 0;
        },
        "/members/east/height: is not greater than 0",
      ],
      [
        "part of a storey",
        (r) => {
          (r.members.east as typeof east).storeys = 1.5;
        },
        "/members/east/storeys: is not a whole number of at least 1",
      ],
      [
        "a floor area below nothing",
        (r) => {
          (r.members.east as typeof east).floorArea = -1;
        },
        "/members/east/floorArea: is less than 0",
      ],
      [
        "a threshold with an unknown member",
        (r) => {
          r.thresholds.gate?.serves.push("north");
        },
        '/thresholds/gate/serves: there is no member "north"',
      ],
      [
        "a threshold with a member twice",
        (r) => {
          r.thresholds.gate?.serves.push("west");
        },
        "/thresholds/gate/serves: names a member twice",
      ],
      [
        "a threshold that serves nothing",
        (r) => {
          r.thresholds.door = { at: [3, 2, 0], out: [0, -1], serves: [] };
        },
        "/thresholds/door/serves: names no member",
      ],
      [
        "a member that no threshold serves",
        (r) => {
          r.thresholds.gate?.serves.pop();
        },
        '/thresholds: no public entrance serves member "east"',
      ],
      [
        "coverage of one layer twice",
        (r) => {
          r.coverage.push({
            layer: "paving",
            outer: square(7, 1, 2),
            holes: [],
          });
        },
        /^\/coverage\/1: overlaps the paving of coverage 0 near/,
      ],
      [
        "an anticlockwise cutout",
        (r) => {
          r.coverage[0]?.holes.push(square(7, 0.5, 1));
        },
        "/coverage/0/holes/0: does not run clockwise",
      ],
      [
        "a cutout beyond its surface",
        (r) => {
          r.coverage[0]?.holes.push(square(9.5, 0.5, 1).reverse());
        },
        "/coverage/0/holes/0: leaves the surface it cuts",
      ],
      [
        "cutouts that overlap",
        (r) => {
          r.coverage[0]?.holes.push(
            square(7, 0.5, 1).reverse(),
            square(7.5, 0.7, 1).reverse(),
          );
        },
        "/coverage/0/holes/1: overlaps hole 0",
      ],
      [
        "coverage beyond the plot",
        (r) => {
          (r.coverage[0] as { outer: unknown }).outer = square(15, 0, 2);
        },
        "/coverage/0/outer: leaves the plot",
      ],
      [
        "coverage of an unknown layer",
        (r) => {
          (r.coverage[0] as { layer: string }).layer = "lava";
        },
        '/coverage/0/layer: is not one of "ground", "paving", "water"',
      ],
      [
        "coverage across a notch in the plot",
        (r) => {
          // The notch reaches in between the corners of the coverage, which all lie in the plot.
          r.plot = [
            [0, 0],
            [16, 0],
            [16, 12],
            [9, 12],
            [8, 1],
            [7, 12],
            [0, 12],
          ];
        },
        "/coverage/0/outer: leaves the plot",
      ],
      [
        "a cutout across a notch in its surface",
        (r) => {
          const claim = r.coverage[0] as PlacementRecord["coverage"][number];
          claim.outer.splice(3, 0, [8, 0.5, 0]);
          claim.holes.push([
            [6.5, 1.6, 0],
            [9.5, 1.6, 0],
            [8, 0.2, 0],
          ]);
        },
        "/coverage/0/holes/0: leaves the surface it cuts",
      ],
      [
        "more floor than its storeys can hold",
        (r) => {
          (r.members.east as typeof east).floorArea = 60 * 4 + 1;
        },
        "/members/east/floorArea: is more than 1 storey and 3 cellars can hold",
      ],
      [
        "a door that faces into its own member",
        (r) => {
          r.thresholds.door = { at: [3, 2, 0], out: [0, 1], serves: ["west"] };
        },
        '/thresholds/door/out: faces into member "west"',
      ],
      [
        "a door above its member",
        (r) => {
          r.thresholds.door = { at: [3, 2, 7], out: [0, -1], serves: ["west"] };
        },
        '/thresholds/door/at: is above the top of member "west"',
      ],
      [
        "a gate in mid-air",
        (r) => {
          (r.thresholds.gate as { at: number[] }).at = [8, 0, 3];
        },
        "/thresholds/gate/at: is at no member, and not at the height of the ground",
      ],
      [
        "a gate in mid-air where nothing is covered",
        (r) => {
          r.coverage = [];
          (r.thresholds.gate as { at: number[] }).at = [8, 0, 3];
        },
        "/thresholds/gate/at: is at no member, and not at the height of the ground",
      ],
      [
        "a gate off the plot",
        (r) => {
          (r.thresholds.gate as { at: number[] }).at = [8, -2, 0];
        },
        "/thresholds/gate/at: is at no member, and leaves the plot",
      ],
      [
        "bounds far wider than the plot",
        (r) => {
          r.bounds[1][0] = 27;
        },
        "/bounds: reaches more than 10 m past everything in the record along x",
      ],
      [
        "bounds far higher than the roofs",
        (r) => {
          r.bounds[1][2] = 60;
        },
        "/bounds: reaches more than 50 m past everything in the record along z",
      ],
      [
        "bounds the wrong way round",
        (r) => {
          r.bounds.reverse();
        },
        "/bounds: has its corners the wrong way round",
      ],
      [
        "a roof above the bounds",
        (r) => {
          r.bounds[1][2] = 6;
        },
        "/members/west: [0, 2, 7] lies outside the bounds",
      ],
      [
        "a crossing at one place",
        (r) => {
          r.crossing = {
            anchors: [
              [1, 1, 0],
              [1, 1, 3],
            ],
            out: [
              [1, 0],
              [-1, 0],
            ],
            width: 2,
          };
        },
        "/crossing/anchors: are at one place in plan",
      ],
      [
        "a crossing that points inwards, with no width",
        (r) => {
          r.crossing = {
            anchors: [
              [1, 1, 0],
              [5, 1, 0],
            ],
            out: [
              [1, 0],
              [1, 0],
            ],
            width: 0,
          };
        },
        "/crossing/width: is not greater than 0",
      ],
    ];
  test.each(cases)("for %s", (_, change, expected) => {
    expect(faults(change)[0]).toMatch(
      typeof expected === "string"
        ? new RegExp(`^${expected.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`)
        : expected,
    );
  });

  test("allows a cutout, and one layer over another", () => {
    expect(
      faults((r) => {
        r.coverage[0]?.holes.push(square(7, 0.5, 1).reverse());
        r.coverage.push(
          { layer: "paving", outer: square(7, 0.5, 1), holes: [] },
          { layer: "water", outer: square(7, 0.5, 1), holes: [] },
        );
      }),
    ).toEqual([]);
  });

  test("allows a floor below the ground, and a cellar's floor area", () => {
    expect(
      faults((r) => {
        r.members.east = { ...east, datum: -0.5, floorArea: 110 };
        r.thresholds.door = { at: [3, 2, 3], out: [0, -1], serves: ["west"] };
      }),
    ).toEqual([]);
  });

  test("allows a gate on the ground where nothing is covered", () => {
    expect(
      faults((r) => {
        r.coverage = [];
      }),
    ).toEqual([]);
  });

  test("allows a crossing alone", () => {
    expect(
      faults((r) => {
        r.members = {};
        r.thresholds = {};
        r.coverage = [];
        r.crossing = {
          anchors: [
            [0, 6, 0],
            [16, 6, 0],
          ],
          out: [
            [-1, 0],
            [1, 0],
          ],
          width: 4,
        };
      }),
    ).toEqual([]);
  });
});
