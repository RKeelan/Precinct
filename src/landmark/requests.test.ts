/** What the export request must state, and what contradicts the geometry. */

import { describe, expect, test } from "bun:test";
import type { BuildingFile, Space } from "../format/building.ts";
import { checkAssignments, type LandmarkAssignments } from "./index.ts";
import {
  modelOf,
  quadrangle,
  quadrangleMembers,
  turned,
} from "./test-landmarks.ts";

function faults(
  file: BuildingFile,
  request: LandmarkAssignments,
  change?: (file: BuildingFile) => void,
): string[] {
  return checkAssignments(modelOf(file, change), request).map(
    ({ path, message }) => `${path}: ${message}`,
  );
}

const { front, back } = quadrangleMembers as {
  front: { region: [number, number][] };
  back: { region: [number, number][] };
};
const gate = { serves: ["front", "back"] };

describe("a partition of the occupied plan", () => {
  test("is stated for a building round an open court", () => {
    const expected = [
      "/members/quad/region: the member encloses an open court near [8.2, 9.2]; divide the ranges round it into members, each with a region",
      '/thresholds/gate: state "serves", the members this gate serves',
    ];
    expect(faults(quadrangle, {})).toEqual(expected);
    expect(faults(quadrangle, { members: { quad: {} } })).toEqual(expected);
  });

  test("leaves nothing out", () => {
    const short = back.region.map(([x, y]): [number, number] => [
      Math.min(x, 15),
      y,
    ]);
    expect(
      faults(quadrangle, {
        members: { front, back: { region: short } },
        thresholds: { gate },
      }),
    ).toEqual([
      expect.stringMatching(
        /^\/members: the regions leave out part of building "quad", near \[1[56]\.\d+, \d+(\.\d+)?\]$/,
      ),
    ]);
  });

  test("covers nothing twice", () => {
    const wide: [number, number][] = [
      [0, 10],
      [17, 10],
      [17, 18],
      [0, 18],
    ];
    expect(
      faults(quadrangle, {
        members: { front, back: { region: wide } },
        thresholds: { gate },
      }),
    ).toEqual([
      expect.stringMatching(
        /^\/members\/front\/region: members "front" and "back" both cover the plan near/,
      ),
      expect.stringMatching(/^\/members: the regions leave out part/),
    ]);
  });

  test.each([
    [
      [
        [0, 0],
        [20, 20],
        [20, 0],
        [0, 20],
      ],
      "crosses or touches itself near [20, 0]",
    ],
    [
      [
        [0, 0],
        [0, 0],
        [20, 0],
        [20, 20],
      ],
      "repeats the point [0, 0]",
    ],
  ])("refuses the region %j", (region, message) => {
    expect(
      faults(turned, {
        members: { house: { region: region as [number, number][] } },
      }),
    ).toEqual([`/members/house/region: ${message}`]);
  });

  test("is of the plan and not beside it", () => {
    expect(
      faults(turned, {
        members: {
          house: {},
          yard: {
            region: [
              [30, 30],
              [35, 30],
              [35, 35],
            ],
          },
        },
      }),
    ).toEqual(["/members/yard/region: holds no part of the occupied plan"]);
  });

  test("needs a region for a member that is not a building", () => {
    expect(faults(turned, { members: { hall: {} } })).toEqual([
      '/members/hall: state "region": no building "hall" gives the member its ring',
    ]);
  });

  test("keeps each usable floor in one member", () => {
    const south = front.region.map(([x, y]): [number, number] => [
      x,
      y === 9 ? 7 : y,
    ]);
    const north = back.region.map(([x, y]): [number, number] => [
      x,
      y === 9 ? 7 : y,
    ]);
    const found = faults(quadrangle, {
      members: { front: { region: south }, back: { region: north } },
      thresholds: { gate },
    });
    expect(found).toContain(
      '/members/front/region: the floor of "south" lies partly outside the member',
    );
  });
});

/** The turned building with a second storey over its hall, and a cellar where `below` is set. */
const raise =
  ({ below = false } = {}) =>
  (file: BuildingFile) => {
    const house = file.buildings?.house;
    if (house?.levels === undefined || house.spaces === undefined) return;
    house.levels.upper = 4;
    const hall = house.spaces.hall as Space;
    house.spaces.loft = {
      ...structuredClone(hall),
      level: "upper",
      ceiling: { kind: "flat", top: 6.8 },
    };
    if (house.roofs?.roof) house.roofs.roof.eaves = 7;
    if (!below) return;
    house.levels.under = -3;
    house.spaces.cellar = {
      level: "under",
      outline: { rect: [0, 0, 8, 5] },
      edges: "stone",
      ceiling: { kind: "flat", top: -0.6 },
    };
    delete house.masses?.plinth;
  };

describe("a member's floors", () => {
  test("are stated where a room is below the ground", () => {
    const cellar = '"cellar" is below the ground';
    expect(faults(turned, {}, raise({ below: true }))).toEqual([
      `/members/house: state "floors", the spaces whose floors are usable: ${cellar}`,
    ]);
  });

  test.each([
    ["attic", 'there is no space "attic"'],
    ["yard", '"yard" is a space of the plot, not of a building'],
  ])("cannot be of %s", (id, message) => {
    expect(
      faults(
        turned,
        { members: { house: { floors: ["hall", id] } } },
        (file) => {
          file.plot.levels = { yard: 0 };
          file.plot.spaces = {
            yard: {
              level: "yard",
              outline: { rect: [25, 0, 10, 10] },
              ceiling: "none",
            },
          };
        },
      ),
    ).toEqual([`/members/house/floors/1: ${message}`]);
  });

  test("are within the member", () => {
    expect(
      faults(quadrangle, {
        members: { front: { ...front, floors: ["south", "north"] }, back },
        thresholds: { gate },
      }),
    ).toEqual([
      '/members/front/floors/1: the floor of "north" is not in member "front"',
    ]);
  });
});

describe("a member's datum", () => {
  test("is the height of a usable floor", () => {
    expect(faults(turned, { members: { house: { datum: 0 } } })).toEqual([
      "/members/house/datum: floor zero is at 0.4 m, the lowest usable floor above the ground",
    ]);
  });

  test("is not that of an upper storey", () => {
    const house = { floors: ["hall", "loft"], datum: 4.4 };
    expect(faults(turned, { members: { house } }, raise())).toEqual([
      "/members/house/datum: floor zero is at 0.4 m, the lowest usable floor above the ground",
    ]);
  });

  test("is stated for a member with no usable floor", () => {
    expect(faults(turned, { members: { house: { floors: [] } } })).toEqual([
      '/members/house: state "datum": the member has no usable floor above the ground',
    ]);
    expect(
      faults(turned, { members: { house: { floors: [], datum: 0 } } }),
    ).toEqual([
      '/members/house: state "storeys": the member has no usable floor above the ground',
    ]);
    expect(
      faults(turned, {
        members: { house: { floors: [], datum: 0, storeys: 1 } },
      }),
    ).toEqual([]);
  });
});

describe("a member's storeys", () => {
  test("are stated where they differ from place to place", () => {
    expect(faults(turned, {}, raise())).toEqual([
      '/members/house: state "storeys": the usable floors stand 1 deep in one place and 2 in another',
    ]);
    expect(
      faults(turned, { members: { house: { storeys: 2 } } }, raise()),
    ).toEqual([]);
  });

  test("are counted where they are the same everywhere", () => {
    const house = { floors: ["hall", "loft"] };
    expect(faults(turned, { members: { house } }, raise())).toEqual([]);
  });

  test("are neither fewer than the floors stand deep nor more than their heights", () => {
    expect(
      faults(turned, { members: { house: { storeys: 1 } } }, raise()),
    ).toEqual([
      "/members/house/storeys: the usable floors stand 2 deep, more than 1",
    ]);
    expect(faults(turned, { members: { house: { storeys: 3 } } })).toEqual([
      "/members/house/storeys: the usable floors are at 2 different heights, fewer than 3",
    ]);
  });

  test("leave out a cellar whose floor is usable", () => {
    const house = { floors: ["cellar", "hall", "loft"] };
    const cellar = raise({ below: true });
    expect(faults(turned, { members: { house } }, cellar)).toEqual([]);
    expect(
      faults(turned, { members: { house: { ...house, storeys: 3 } } }, cellar),
    ).toEqual([
      "/members/house/storeys: the usable floors are at 2 different heights, fewer than 3",
    ]);
  });

  test("do not include a cellar, even where floor zero is below the ground", () => {
    const sunk = (file: BuildingFile) => {
      raise({ below: true })(file);
      const house = file.buildings?.house;
      if (house) house.datum = -0.5;
    };
    const floors = ["cellar", "hall", "loft"];
    const house = { floors, datum: -0.5 };
    expect(faults(turned, { members: { house } }, sunk)).toEqual([]);
    expect(
      faults(turned, { members: { house: { ...house, storeys: 3 } } }, sunk),
    ).toEqual([
      "/members/house/storeys: the usable floors are at 2 different heights, fewer than 3",
    ]);
    expect(
      faults(turned, { members: { house: { floors, datum: -3.5 } } }, sunk),
    ).toEqual([
      "/members/house/datum: floor zero is at -0.5 m, the lowest usable floor above the ground",
    ]);
  });

  test("are stated where rooms side by side are at levels far apart", () => {
    const lift = (file: BuildingFile) => {
      const annexe = file.buildings?.house?.wings?.annexe;
      if (annexe?.levels === undefined) return;
      annexe.levels.stage = 1.8;
      (annexe.spaces?.store as Space).ceiling = { kind: "flat", top: 2.4 };
    };
    expect(faults(turned, {}, lift)).toEqual([
      '/members/house: state "storeys": usable floors that do not stand over one another are at different levels',
    ]);
  });
});

describe("a threshold", () => {
  const members = quadrangleMembers;

  test.each([
    [{}, '/thresholds/gate: state "serves", the members this gate serves'],
    [
      { gate: { serves: ["front", "stable"] } },
      '/thresholds/gate/serves/1: there is no member "stable"',
    ],
    [
      { gate, door: gate },
      '/thresholds/door: "door" is not a public entrance, since the plot has gates',
    ],
    [{ gate, arch: gate }, '/thresholds/arch: there is no opening "arch"'],
    [
      { gate, court: gate },
      '/thresholds/court: state "edge", the edge of "court" the passage crosses',
    ],
    [
      { gate, door: { ...gate, edge: 0 } },
      '/thresholds/door: "door" is an opening, which takes no "edge"',
    ],
    [
      { gate, arch: { ...gate, edge: 0 } },
      '/thresholds/arch: there is no space "arch"',
    ],
    [
      { gate, south: { ...gate, edge: 4 } },
      '/thresholds/south/edge: space "south" has no edge 4',
    ],
    [
      { gate, south: { ...gate, edge: 0, at: 13 } },
      '/thresholds/south/at: edge 0 of "south" is 12 m long',
    ],
    [
      { gate, south: { ...gate, edge: 0, at: 2 } },
      '/thresholds/south: masonry stands in the way at edge 0 of "south"',
    ],
  ])("is refused as %j", (thresholds, expected) => {
    expect(faults(quadrangle, { members, thresholds })).toEqual([expected]);
  });

  test("is one that serves each member", () => {
    expect(
      faults(quadrangle, {
        members,
        thresholds: { gate: { serves: ["front"] } },
      }),
    ).toEqual(['/thresholds: no entrance serves member "back"']);
  });

  test("names no inner door", () => {
    const inner = (file: BuildingFile) => {
      const quad = file.buildings?.quad;
      delete file.plot.openings;
      if (quad?.openings?.door) quad.openings.door.edge = 0;
      if (quad?.openings)
        quad.openings.inner = {
          on: "south",
          edge: 2,
          at: 10,
          width: 1,
          height: 2,
          kind: "door",
        };
    };
    expect(
      faults(
        quadrangle,
        {
          members,
          thresholds: { door: gate, inner: gate },
        },
        inner,
      ),
    ).toEqual(['/thresholds/inner: "inner" is not a public entrance']);
  });
});

describe("a passage", () => {
  const members = {
    front: { ...front, floors: ["south", "west"] },
    back: { ...back, floors: ["north", "east"] },
  };
  /** Opens the south range to the front and to the court, as a covered way beside a room. */
  const way = (edges: Space["edges"]) => (file: BuildingFile) => {
    const quad = file.buildings?.quad;
    if (quad?.spaces?.south === undefined) return;
    delete file.plot.openings;
    delete file.plot.walls;
    delete quad.openings;
    quad.spaces.south.edges = edges;
  };
  const arcade = {
    arcade: {
      kind: "arcade",
      pattern: [{ count: 3 }],
      support: { kind: "pier", width: 0.5, depth: 0.4 },
      height: 2.5,
    },
  } as unknown as NonNullable<Space["edges"]>;
  const arcaded = way([arcade, "thin", "thin", "thin"] as Space["edges"]);

  test("is at the outward face of its edge, on its floor", () => {
    const thresholds = { south: { ...gate, edge: 0 } };
    expect(faults(quadrangle, { members, thresholds }, arcaded)).toEqual([]);
  });

  test("does not lead into a walled yard, or towards another range", () => {
    const thresholds = { south: { ...gate, edge: 0 } };
    const yard = (edges: Space["edges"]) => (file: BuildingFile) => {
      arcaded(file);
      file.plot.levels = { yard: 0 };
      file.plot.spaces = {
        yard: {
          level: "yard",
          outline: { rect: [4, 1, 12, 4] },
          edges,
          ceiling: "none",
        },
      };
    };
    expect(
      faults(
        quadrangle,
        { members, thresholds },
        yard(["thin", "thin", null, "thin"] as Space["edges"]),
      ),
    ).toEqual([
      '/thresholds/south: edge 0 of "south" leads into the walled yard "yard"',
    ]);
    expect(faults(quadrangle, { members, thresholds }, yard("open"))).toEqual(
      [],
    );
    const lodge = (file: BuildingFile) => {
      arcaded(file);
      (file.buildings as NonNullable<BuildingFile["buildings"]>).lodge = {
        origin: [8, 1.5],
        levels: { ground: 0 },
        spaces: {
          porter: {
            level: "ground",
            outline: { rect: [0, 0, 4, 2] },
            edges: "thin",
            ceiling: { kind: "flat", top: 3 },
          },
        },
      };
    };
    // The front range's region, less the ground the lodge stands on.
    const region = members.front.region.map(([x, y]) => [x, y === 1 ? 4 : y]);
    expect(
      faults(
        quadrangle,
        {
          members: {
            ...members,
            front: { ...members.front, region },
          } as typeof members,
          thresholds: {
            south: { edge: 0, serves: ["front", "back", "lodge"] },
          },
        },
        lodge,
      ),
    ).toEqual([
      '/thresholds/south: edge 0 of "south" faces member "lodge", not the way out of the plot; mark an opening as an entrance instead',
    ]);
  });

  test("is through a bay of an arcade and not its pier", () => {
    const at = (at: number) =>
      faults(
        quadrangle,
        { members, thresholds: { south: { ...gate, edge: 0, at } } },
        arcaded,
      );
    expect(at(2)).toEqual([]);
    expect(at(4)).toEqual([
      '/thresholds/south: masonry stands in the way at edge 0 of "south"',
    ]);
  });

  test("leads out of the building", () => {
    const open = way(["thin", "thin", "open", "thin"] as Space["edges"]);
    const thresholds = { south: { ...gate, edge: 2, at: 6 } };
    const found = faults(quadrangle, { members, thresholds }, (file) => {
      open(file);
      const court = file.buildings?.quad?.spaces?.court;
      if (court) court.edges = ["open", null, null, null];
    });
    expect(found).toEqual([
      '/thresholds/south: edge 2 of "south" leads into "court"',
    ]);
  });
});
