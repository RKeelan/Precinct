import { describe, expect, test } from "bun:test";
import type { BuildingFile, Outline, Space } from "../format/building.ts";
import { type Ring, ringArea } from "../layout/arrangement.ts";
import type { Model } from "../look.ts";
import {
  checkAssignments,
  type LandmarkAssignments,
  type LandmarkThreshold,
  type PlacementRecord,
  placementRecord,
} from "./index.ts";
import { offRing } from "./rings.ts";
import {
  causeway,
  cutAt,
  inn,
  decked,
  drawn,
  modelOf,
  porch,
  quadrangle,
  quadrangleMembers,
  roundTower,
  stepped,
  turned,
} from "./test-landmarks.ts";

function recordOf(
  file: BuildingFile,
  request?: LandmarkAssignments,
  change?: (file: BuildingFile) => void,
): PlacementRecord {
  const result = placementRecord(...drawn(file, change), request);
  if (!result.ok) throw new Error(JSON.stringify(result.findings));
  return result.record;
}

/** What is wrong with a request, as "path: message". */
function faults(
  file: BuildingFile,
  request: LandmarkAssignments,
  change?: (file: BuildingFile) => void,
): string[] {
  return checkAssignments(modelOf(file, change), request).map(
    ({ path, message }) => `${path}: ${message}`,
  );
}

const both = { gate: { serves: ["front", "back"] } };
const quad = { members: quadrangleMembers, thresholds: both };

describe("a turned and raised building with a wing", () => {
  const record = recordOf(turned);

  // A point [a, b] of the building stands at [20 - b, 5 + a] of the plot.
  test("has its transforms and datum applied once", () => {
    expect(record.members).toEqual({
      house: {
        ring: [
          [11.75, 4.75],
          [20.25, 4.75],
          [20.25, 13.25],
          [14.75, 13.25],
          [14.75, 8.25],
          [11.75, 8.25],
        ],
        datum: 0.4,
        height: expect.any(Number),
        storeys: 1,
        // The hall is 7.5 by 4.5 m between its walls, and the store 2.5 by 2.5 m.
        floorArea: 40,
      },
    });
    // The ridge is 2.5 m above the eaves, and the plain look's covering adds its thickness.
    const height = record.members.house?.height as number;
    expect(height).toBeGreaterThan(5.5);
    expect(height).toBeLessThan(5.65);
  });

  test("has its entrance at the outward face of the wall, on the raised floor", () => {
    expect(record.thresholds).toEqual({
      door: { at: [20.25, 10, 0.4], out: [1, 0], serves: ["house"] },
    });
  });

  test("faces out of the plot's principal frontage", () => {
    expect(record.origin).toEqual([0, 0, 0]);
    expect(record.plot).toEqual([
      [0, 0],
      [40, 0],
      [40, 40],
      [0, 40],
    ]);
    expect(record.frontage).toBe(1);
    expect(record.facing).toEqual([1, 0]);
  });

  test("leaves the building out of the ground", () => {
    expect(record.coverage).toHaveLength(1);
    const [ground] = record.coverage;
    expect(ground?.layer).toBe("ground");
    expect(ground?.outer).toEqual([
      [0, 0, 0],
      [40, 0, 0],
      [40, 40, 0],
      [0, 40, 0],
    ]);
    const hole = record.members.house?.ring.map(([x, y]) => [x, y, 0]) ?? [];
    expect(new Set(ground?.holes[0]?.map(String))).toEqual(
      new Set(hole.map(String)),
    );
  });

  test("takes an assignment that agrees with the geometry", () => {
    const house = { floors: ["hall"], datum: 0.4, storeys: 1 };
    expect(recordOf(turned, { members: { house } }).members.house).toEqual({
      ...(record.members.house as object),
      floorArea: 33.75,
    } as PlacementRecord["members"][string]);
  });
});

test("water is no part of a usable floor", () => {
  const { members } = recordOf(turned, undefined, (file) => {
    const hall = file.buildings?.house?.spaces?.hall;
    if (hall)
      hall.areas = {
        pool: { outline: { rect: [2, 2, 2, 1] }, rise: 0.02, surface: "water" },
        dais: { outline: { rect: [5, 2, 2, 1] }, rise: 0.2 },
      };
  });
  expect(members.house?.floorArea).toBeCloseTo(38, 9);
});

describe("two ranges round an open court", () => {
  const record = recordOf(quadrangle, quad);

  test("share the corners of their boundary and leave the court open", () => {
    const front = [
      [3.8, 4.8],
      [16.2, 4.8],
      [16.2, 9],
      [12, 9],
      [11.8, 9.2],
      [8.2, 9.2],
      [8.2, 12.8],
      [8, 13],
      [3.8, 13],
    ];
    const back = [
      [3.8, 13],
      [8, 13],
      [8.2, 12.8],
      [11.8, 12.8],
      [11.8, 9.2],
      [12, 9],
      [16.2, 9],
      [16.2, 17.2],
      [3.8, 17.2],
    ];
    expect(record.members.front?.ring as number[][]).toEqual(front);
    expect(record.members.back?.ring as number[][]).toEqual(back);
  });

  test("have their own heights and floors", () => {
    // Each room is 0.4 m less than its outline either way.
    const { front, back } = record.members;
    expect(front?.floorArea).toBeCloseTo(11.6 * 3.6 + 3.6 * 3.6, 9);
    expect(back?.floorArea).toBeCloseTo(11.6 * 3.6 + 3.6 * 3.6, 9);
    expect(front?.height).toBeGreaterThanOrEqual(3.4);
    expect(front?.height).toBeLessThan(3.6);
    expect(back?.height).toBeGreaterThanOrEqual(5);
    expect(back?.height).toBeLessThan(5.2);
    expect(front?.storeys).toBe(1);
  });

  test("share the gate of the plot, which takes the place of the door", () => {
    expect(record.thresholds).toEqual({
      gate: { at: [6, 0, 0], out: [0, -1], serves: ["front", "back"] },
    });
  });

  test("are entered by the door where the plot has no gate", () => {
    const { thresholds } = recordOf(
      quadrangle,
      {
        members: quadrangleMembers,
        thresholds: { door: { serves: ["front", "back"] } },
      },
      (file) => {
        delete file.plot.openings;
        delete file.plot.walls;
      },
    );
    expect(thresholds).toEqual({
      door: { at: [10, 4.8, 0], out: [0, -1], serves: ["front", "back"] },
    });
  });

  test("have the court and the open ground in the coverage", () => {
    const [outside, court] = record.coverage;
    expect(record.coverage).toHaveLength(2);
    expect(outside?.holes).toHaveLength(1);
    expect(court).toEqual({
      layer: "ground",
      outer: [
        [8.2, 9.2, 0],
        [11.8, 9.2, 0],
        [11.8, 12.8, 0],
        [8.2, 12.8, 0],
      ],
      holes: [],
    });
  });

  test("are not joined by a cellar under the court", () => {
    expect(
      faults(quadrangle, quad, (file) => {
        const building = file.buildings?.quad;
        if (building?.levels === undefined || !building.spaces) return;
        building.levels.under = -4;
        building.spaces.cellar = {
          level: "under",
          outline: { rect: [4, 4, 4, 4] },
          edges: "stone",
          ceiling: { kind: "flat", top: -1 },
        };
      }),
    ).toEqual([]);
  });

  test("snap a region's corners that lie within the tolerance of the plan's", () => {
    // The cut meets the court's north-west corner a little off its walls.
    const members: LandmarkAssignments["members"] = {
      front: {
        region: [
          [0, 0],
          [20, 0],
          [20, 9],
          [12, 9],
          [8.2004, 12.8003],
          [0, 12.8],
        ],
      },
      back: {
        region: [
          [0, 12.8],
          [8.2004, 12.8003],
          [12, 9],
          [20, 9],
          [20, 20],
          [0, 20],
        ],
      },
    };
    const { front } = recordOf(quadrangle, { ...quad, members }).members;
    expect(front?.ring).toEqual([
      [3.8, 4.8],
      [16.2, 4.8],
      [16.2, 9],
      [12, 9],
      [11.8, 9.2],
      [8.2, 9.2],
      [8.2, 12.8],
      [3.8, 12.8],
    ]);
  });
});

describe("a passage", () => {
  const cases = (["open", "arcade"] as const).flatMap((front) =>
    [false, true].flatMap((upper) =>
      [0.3, 1.2].flatMap((thickness) =>
        [
          { rotation: 0, datum: 0 },
          { rotation: 90, datum: 0.6 },
          { rotation: 30, datum: 0.6 },
        ].map((frame) => ({ front, upper, thickness, ...frame })),
      ),
    ),
  );

  test.each(cases)("is a gate in the outward face of %j", (shape) => {
    const floors = shape.upper ? ["passage", "chamber"] : ["passage"];
    const { members, thresholds } = recordOf(inn(shape), {
      members: { inn: { floors } },
      thresholds: { passage: { edge: 0, serves: ["inn"] } },
    });
    // With no wall on or over the edge, the edge itself is the face.
    const bare = shape.front === "open" && !shape.upper;
    const y = bare ? 0 : -shape.thickness / 2;
    const turn = (shape.rotation * Math.PI) / 180;
    const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
    const { at, out } = thresholds.passage as LandmarkThreshold;
    expect(at[0]).toBeCloseTo(2 + 2 * cos - y * sin, 6);
    expect(at[1]).toBeCloseTo(3 + 2 * sin + y * cos, 6);
    expect(at[2]).toBeCloseTo(shape.datum, 9);
    expect(out[0]).toBeCloseTo(sin, 9);
    expect(out[1]).toBeCloseTo(-cos, 9);
    expect(offRing([at[0], at[1]], members.inn?.ring as Ring)).toBeLessThan(
      1e-6,
    );
  });
});

test("a passage is not blocked under the wall over it", () => {
  const shape = {
    front: "open",
    upper: true,
    thickness: 1.2,
    rotation: 0,
    datum: 0,
  } as const;
  const block = (file: BuildingFile) => {
    const { inn: building } = file.buildings ?? {};
    if (building)
      building.masses = {
        block: {
          outline: { rect: [1.5, -0.4, 1, 0.2] },
          bottom: 0,
          top: 2,
          construction: "masonry",
        },
      };
  };
  expect(
    faults(
      inn(shape),
      {
        members: { inn: { floors: ["passage", "chamber"] } },
        thresholds: { passage: { edge: 0, serves: ["inn"] } },
      },
      block,
    ),
  ).toEqual([
    '/thresholds/passage: masonry stands in the way at edge 0 of "passage"',
  ]);
});

describe.each([0, 0.5, 1])("a passage %p m behind another space", (gap) => {
  const file = inn({
    front: "open",
    upper: true,
    thickness: 0.3,
    rotation: 0,
    datum: 0,
  });
  /** Puts a space 3 m deep in front of the passage, with the upper room over both. */
  const before = (edges: Space["edges"]) => (changed: BuildingFile) => {
    const spaces = changed.buildings?.inn?.spaces;
    if (spaces?.chamber === undefined) return;
    spaces.chamber.outline = { rect: [0, -3 - gap, 4, 9 + gap] };
    spaces.front = {
      level: "ground",
      outline: { rect: [0, -3 - gap, 4, 3] },
      edges,
      ceiling: { kind: "flat", top: 3 },
    };
  };
  const through = (key: string): LandmarkAssignments => ({
    members: { inn: { floors: ["passage", "front", "chamber"] } },
    thresholds: { [key]: { edge: 0, serves: ["inn"] } },
  });
  const wall = { wall: { construction: "masonry", thickness: 0.3 } } as const;

  test("does not lead through a room", () => {
    const room = before([wall, wall, "open", wall]);
    expect(faults(file, through("passage"), room)).toEqual([
      expect.stringMatching(
        /^\/thresholds\/passage: (masonry stands in the way at|edge 0 of "passage" leads into "front")/,
      ),
    ]);
  });

  test("gives way to an open porch, which is the passage itself", () => {
    const porch = before("open");
    expect(faults(file, through("passage"), porch)).toEqual([
      '/thresholds/passage: edge 0 of "passage" leads into "front"',
    ]);
    expect(faults(file, through("front"), porch)).toEqual([]);
  });
});

describe("a low range beside a tall one", () => {
  // The rooms' shared wall runs from 9.75 to 10.25.
  const cuts = [9.75, 9.9, 10, 10.1, 10.25];

  test.each([true, false])(
    "keeps its height wherever the wall between is cut (roofed: %p)",
    (roofed) => {
      const [model, pair] = drawn(stepped(roofed));
      const heights = cuts.map((x) => {
        const result = placementRecord(model, pair, cutAt(x));
        if (!result.ok) throw new Error(JSON.stringify(result.findings));
        const { low, tall } = result.record.members;
        return [low?.height, tall?.height];
      });
      const [low, tall] = heights[0] as [number, number];
      expect(low).toBeGreaterThanOrEqual(3);
      expect(low).toBeLessThan(3.6);
      expect(tall).toBeGreaterThanOrEqual(7.5);
      expect(tall).toBeLessThan(8.2);
      expect(heights).toEqual(cuts.map(() => [low, tall]));
    },
  );

  test("does not take the height of a stack that mostly stands in the tall one", () => {
    const { members } = recordOf(stepped(false), cutAt(10.25), (file) => {
      const pair = file.buildings?.pair;
      // The low range holds 0.35 m of the stack's 2 m.
      if (pair)
        pair.masses = {
          stack: {
            outline: { rect: [9.9, 7, 2, 2] },
            bottom: 0,
            top: 10,
            construction: "masonry",
          },
        };
    });
    expect(members.low?.height).toBeCloseTo(3.3, 6);
    expect(members.tall?.height).toBe(10);
  });

  test("shares the height of a roof that runs on over both", () => {
    const { members } = recordOf(stepped(), cutAt(10), (file) => {
      const pair = file.buildings?.pair;
      if (pair)
        pair.roofs = {
          roof: {
            kind: "pitched",
            outline: { rect: [4, 5, 12, 6] },
            eaves: 8,
            slopes: [30, null, 30, null],
          },
        };
      const low = pair?.spaces?.low;
      if (low) low.ceiling = { kind: "flat", top: 7.5 };
    });
    expect(members.low?.height).toBeGreaterThan(9.7);
    expect(members.low?.height).toBe(members.tall?.height as number);
  });
});

test.each([undefined, -0.5])(
  "the lowest storey above the ground is floor zero, stated as %p",
  (datum) => {
    const { members } = recordOf(
      turned,
      { members: { house: { floors: ["cellar", "hall", "loft"], datum } } },
      (file) => {
        const house = file.buildings?.house;
        if (house?.levels === undefined || !house.spaces) return;
        house.datum = -0.5;
        Object.assign(house.levels, { upper: 3.5, under: -3 });
        const { hall } = house.spaces;
        house.spaces.loft = {
          ...(structuredClone(hall) as Space),
          level: "upper",
          ceiling: { kind: "flat", top: 6 },
        };
        house.spaces.cellar = {
          level: "under",
          outline: { rect: [0, 0, 8, 5] },
          edges: "stone",
          ceiling: { kind: "flat", top: -0.6 },
        };
        delete house.masses?.plinth;
        if (house.roofs?.roof) house.roofs.roof.eaves = 6.4;
      },
    );
    expect(members.house).toMatchObject({ datum: -0.5, storeys: 2 });
    // The eaves are at 6.4 over floor zero, and the ridge 2.5 above them before the covering.
    expect(members.house?.height).toBeGreaterThan(8.89);
    expect(members.house?.height).toBeLessThan(9.05);
    // Each clear floor is 7.5 by 4.5, but the store and its footing do not count.
    expect(members.house?.floorArea).toBeCloseTo(3 * 7.5 * 4.5, 6);
  },
);

test("a floor below the ground can be floor zero", () => {
  const { members } = recordOf(
    turned,
    { members: { house: { floors: ["hall"], datum: -0.5 } } },
    (file) => {
      const house = file.buildings?.house;
      if (house) house.datum = -0.5;
      const plinth = house?.masses?.plinth;
      if (plinth) plinth.bottom = -0.9;
    },
  );
  expect(members.house).toMatchObject({ datum: -0.5, storeys: 1 });
  expect(members.house?.height).toBeGreaterThan(5.5);
  expect(members.house?.height).toBeLessThan(5.65);
});

describe("a porch with an open side", () => {
  const cases = [3, 3.4, 4, 5.3].flatMap((width) =>
    [2, 2.7, 3].flatMap((depth) =>
      [0, 10].map((turn): [number, number, number] => [width, depth, turn]),
    ),
  );

  test.each(cases)(
    "%p m by %p m, turned %p degrees, has its floor in the coverage",
    (width, depth, turn) => {
      const { coverage } = recordOf(porch(width, depth, turn), {
        members: { house: { floors: ["room"] } },
      });
      const area = coverage
        .flatMap(({ outer, holes }) => [outer, ...holes])
        .reduce(
          (sum, ring) => sum + ringArea(ring.map(([x, y]) => [x, y])) / 2,
          0,
        );
      // The walls are 0.4 m thick and centred on the edges. None stands on the open edge.
      const occupied = (width + 0.4) * (depth + 4.2);
      expect(area).toBeCloseTo(
        20 * 20 - occupied + (width - 0.4) * (depth - 0.2),
        6,
      );
    },
  );
});

describe("a round tower", () => {
  const [model, pair] = drawn(roundTower);
  const request = { thresholds: { gate: { serves: ["tower"] } } };
  const result = placementRecord(model, pair, request);

  test("has one full-detail outline, which is also cut from the ground", () => {
    if (!result.ok) throw new Error(JSON.stringify(result.findings));
    const { members, coverage } = result.record;
    const ring = members.tower?.ring ?? [];
    expect(ring).toHaveLength(48);
    for (const [x, y] of ring)
      expect(Math.hypot(x - 10, y - 11)).toBeCloseTo(4.25, 8);
    const hole = coverage[0]?.holes[0] ?? [];
    expect(hole.map(([x, y]) => `${x},${y}`).sort()).toEqual(
      ring.map(String).sort(),
    );
    expect(members.tower?.floorArea).toBeCloseTo(
      24 * 3.75 ** 2 * Math.sin(Math.PI / 24),
      6,
    );
  });

  const curved = (bulge: number) =>
    drawn(roundTower, (file) => {
      file.plot.outline = {
        points: [
          [0, 0],
          [20, 0],
          [20, 20, bulge],
          [0, 20],
        ],
      };
    });

  test("is accepted on a curved plot, which both drawings meet in one outline", () => {
    const placed = placementRecord(...curved(10), request);
    if (!placed.ok) throw new Error(JSON.stringify(placed.findings));
    // The half circle has 24 sides, and the square has three.
    expect(placed.record.plot).toHaveLength(27);
    expect(placed.record.coverage[0]?.outer).toHaveLength(27);
  });

  test("is refused where the ground of a drawing does not meet the plot's outline", () => {
    const [model, own] = curved(10);
    // The ground of a plot whose side bulges out 5 cm less.
    const [, short] = curved(9.95);
    for (const level of ["near", "mid"] as const) {
      const refused = placementRecord(
        model,
        { ...own, [level]: short[level] },
        request,
      );
      expect(refused.ok).toBe(false);
      expect(JSON.stringify(refused)).toContain(
        `${level} drawing: the ground does not meet the plot's outline`,
      );
    }
  });

  test("is refused where a drawing's ground is not the coverage", () => {
    const without = (level: Model, part: string): Model => ({
      ...level,
      pieces: level.pieces.filter((piece) => piece.part !== part),
    });
    for (const level of ["near", "mid"] as const) {
      const changed = { ...pair, [level]: without(pair[level], "ground") };
      const refused = placementRecord(model, changed, request);
      expect(refused.ok).toBe(false);
      expect(JSON.stringify(refused)).toContain(`${level} drawing: `);
    }
  });
});

test("a record is refused where the ground is drawn round another building", () => {
  const [model] = drawn(roundTower);
  const [, narrower] = drawn(roundTower, (file) => {
    const chamber = file.buildings?.tower?.spaces?.chamber;
    if (chamber) chamber.outline = { circle: [0, 0, 3] };
  });
  const refused = placementRecord(model, narrower, {
    thresholds: { gate: { serves: ["tower"] } },
  });
  expect(refused.ok).toBe(false);
  expect(JSON.stringify(refused)).toMatch(
    /near drawing: the ground of .* is not in the coverage/,
  );
});

describe("a bridge", () => {
  const anchors: [[number, number, number], [number, number, number]] = [
    [0, 5, 2],
    [20, 5, 2],
  ];
  const crossing = { anchors, width: 4 };

  test("has a crossing, and needs no member or threshold", () => {
    const record = recordOf(causeway, { crossing });
    expect(record.members).toEqual({});
    expect(record.thresholds).toEqual({});
    expect(record.crossing).toEqual({
      anchors,
      out: [
        [-1, 0],
        [1, 0],
      ],
      width: 4,
    });
    expect(record.coverage.map(({ layer }) => layer)).toEqual([
      "water",
      "water",
    ]);
  });

  const rect = (x: number, y: number, w: number, h: number): Outline => ({
    rect: [x, y, w, h],
  });
  const at = (x: number, z = 2): [number, number, number] => [x, 5, z];
  const between = (a: number, b: number, width = 4) => ({
    crossing: { anchors: [at(a), at(b)], width } as NonNullable<
      LandmarkAssignments["crossing"]
    >,
  });

  test.each([
    [5, 20, ["/crossing/anchors/0: the deck carries on beyond [5, 5, 2]"]],
    [0, 10, ["/crossing/anchors/1: the deck carries on beyond [10, 5, 2]"]],
    [0.05, 19.95, []],
  ])("ends at its anchors, from %p to %p", (a, b, expected) => {
    expect(faults(causeway, between(a, b))).toEqual(expected);
  });

  test("has no gap in its deck", () => {
    const broken = decked([rect(0, 3, 5, 4), 2], [rect(15, 3, 5, 4), 2]);
    expect(faults(causeway, between(0, 20), broken)).toEqual([
      "/crossing/anchors/1: no deck joins [20, 5, 2] to the other anchor",
    ]);
    const pinched = decked(
      [rect(0, 3, 5, 4), 2],
      [rect(5, 4, 10, 2), 2],
      [rect(15, 3, 5, 4), 2],
    );
    expect(faults(causeway, between(0, 20), pinched)).toEqual([
      expect.stringMatching(
        /^\/crossing\/width: the deck is narrower than 4 m near \[/,
      ),
    ]);
    expect(faults(causeway, between(0, 20, 2), pinched)).toEqual([]);
  });

  test("can rise and fall by steps", () => {
    const humped = (height: number) =>
      decked(
        [rect(0, 3, 6, 4), 2],
        [rect(6, 3, 8, 4), height],
        [rect(14, 3, 6, 4), 2],
      );
    expect(faults(causeway, between(0, 20), humped(2.25))).toEqual([]);
    expect(faults(causeway, between(6, 14), humped(2.25))).not.toEqual([]);
    expect(faults(causeway, between(0, 20), humped(3))).toEqual([
      "/crossing/anchors/1: no deck joins [20, 5, 2] to the other anchor",
    ]);
  });

  test("runs to the end of an abutment that is level with it, but not over the ground", () => {
    const abutment = decked([rect(3, 3, 14, 4), 2]);
    const change = (file: BuildingFile) => {
      abutment(file);
      const bridge = file.buildings?.bridge;
      if (bridge)
        bridge.masses = {
          west: {
            outline: rect(0, 2, 3, 6),
            top: 2,
            bottom: 0,
            construction: "masonry",
          },
          east: {
            outline: rect(17, 2, 3, 6),
            top: 2,
            bottom: 0,
            construction: "masonry",
          },
        };
    };
    expect(faults(causeway, between(0, 20), change)).toEqual([]);
    expect(faults(causeway, between(3, 17), change)).toHaveLength(2);
    const level = decked([rect(4, 3, 12, 4), 0]);
    expect(
      faults(
        causeway,
        { crossing: { anchors: [at(4, 0), at(16, 0)], width: 4 } },
        level,
      ),
    ).toEqual([]);
  });

  test("is not interrupted by masonry, but may pass under it", () => {
    const blocked = (bottom: number) => (file: BuildingFile) => {
      decked([rect(0, 3, 20, 4), 2])(file);
      const bridge = file.buildings?.bridge;
      if (bridge)
        bridge.masses = {
          tower: {
            outline: rect(9, 2, 2, 6),
            bottom,
            top: 7,
            construction: "masonry",
          },
        };
    };
    expect(faults(causeway, between(0, 20), blocked(0))).toEqual([
      "/crossing/anchors/1: no deck joins [20, 5, 2] to the other anchor",
    ]);
    expect(faults(causeway, between(0, 20), blocked(4.5))).toEqual([]);
  });

  test("is the uppermost of the surfaces over one another", () => {
    const paved = (file: BuildingFile) => {
      decked([rect(0, 3, 20, 4), 2.15])(file);
      const bridge = file.buildings?.bridge;
      const deck = bridge?.levels?.["deck-0"];
      if (typeof deck === "object" && deck !== null)
        Object.assign(deck, { solid: false });
      if (bridge)
        bridge.masses = {
          arch: {
            outline: rect(0, 3, 20, 4),
            bottom: 0,
            top: 2,
            construction: "masonry",
          },
        };
    };
    const across = (z: number) => ({
      crossing: { anchors: [at(0, z), at(20, z)], width: 4 } as NonNullable<
        LandmarkAssignments["crossing"]
      >,
    });
    expect(faults(causeway, across(2.15), paved)).toEqual([]);
    expect(faults(causeway, across(2), paved)).toEqual([
      "/crossing/anchors/0: no deck lies at [0, 5, 2]",
      "/crossing/anchors/1: no deck lies at [20, 5, 2]",
    ]);
  });

  test("does not end in a point", () => {
    const pointed = decked([
      {
        points: [
          [0, 5],
          [2, 3],
          [20, 3],
          [20, 7],
          [2, 7],
        ],
      },
      2,
    ]);
    expect(faults(causeway, between(0, 20), pointed)).toEqual([
      expect.stringMatching(
        /^\/crossing\/width: the deck is narrower than 4 m/,
      ),
    ]);
  });

  test("can end askew", () => {
    // Each end leans 2 m along the deck over its 4 m width.
    const skew = decked([
      {
        points: [
          [1, 3],
          [17, 3],
          [19, 7],
          [3, 7],
        ],
      },
      2,
    ]);
    expect(faults(causeway, between(2, 18, 3.9), skew)).toEqual([]);
    expect(faults(causeway, between(2, 18, 4.2), skew)).toEqual([
      expect.stringMatching(
        /^\/crossing\/width: the deck is narrower than 4.2 m/,
      ),
    ]);
  });

  test("claims nothing with a deck that is level with the ground", () => {
    const { coverage } = recordOf(
      causeway,
      {
        crossing: {
          anchors: [
            [0, 5, 0],
            [20, 5, 0],
          ],
          width: 4,
        },
      },
      (file) => {
        const bridge = file.buildings?.bridge;
        if (bridge) bridge.levels = { deck: 0 };
      },
    );
    expect(coverage.map(({ layer }) => layer)).toEqual(["water", "water"]);
  });

  test("can turn its approaches", () => {
    const { crossing: made } = recordOf(causeway, {
      crossing: {
        ...crossing,
        out: [
          [-3, 4],
          [2, 0],
        ],
      },
    });
    expect(made?.out).toEqual([
      [-0.6, 0.8],
      [1, 0],
    ]);
  });

  test.each([
    [
      { ...crossing, width: 5 },
      [
        expect.stringMatching(
          /^\/crossing\/width: the deck is narrower than 5 m near \[/,
        ),
      ],
    ],
    [
      { ...crossing, anchors: [[0, 5, 2] as const, [20, 5, 3] as const] },
      ["/crossing/anchors/1: no deck lies at [20, 5, 3]"],
    ],
    [
      { ...crossing, anchors: [[0, 5, 2] as const, [0, 5, 2] as const] },
      ["/crossing/anchors: must be two different places in plan"],
    ],
    [
      { ...crossing, out: [[1, 0] as const, [1, 0] as const] },
      ["/crossing/out/0: must point away from the bridge"],
    ],
  ])("refuses the crossing %j", (stated, expected) => {
    expect(
      faults(causeway, {
        crossing: stated as unknown as LandmarkAssignments["crossing"],
      }),
    ).toEqual(expected);
  });

  test("must have its crossing stated", () => {
    expect(faults(causeway, {})).not.toEqual([]);
    expect(
      faults(causeway, {
        crossing,
        thresholds: { gate: { serves: ["bridge"] } },
      }),
    ).toEqual([
      "/thresholds/gate: the record has no member for an entrance to serve",
    ]);
  });
});
