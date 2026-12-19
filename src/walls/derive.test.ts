import { describe, expect, test } from "bun:test";
import type { BuildingEntry, FreeWall } from "../format/building.ts";
import { changed } from "../model/test-file.ts";
import { heightAt } from "./profiles.ts";
import {
  bandHeights,
  derived,
  fileWith,
  round,
  stretchNamed,
  wallFindings,
  wallNamed,
} from "./test-walls.ts";

const flat = (top: number) => ({ kind: "flat" as const, top });

describe("two rooms sharing a wall", () => {
  const file = fileWith({
    spaces: {
      east: {
        level: "ground",
        outline: { rect: [4, 0, 4, 4] },
        ceiling: flat(3),
      },
      west: {
        level: "ground",
        outline: { rect: [0, 0, 4, 4] },
        ceiling: flat(3),
      },
    },
    roofs: {
      roof: { kind: "flat", outline: { rect: [0, 0, 8, 4] }, eaves: 3.5 },
    },
  });

  test("the shared edges are one stretch, between nodes the outer walls share", () => {
    const { walls, findings } = derived(file);
    expect(findings).toEqual([]);
    expect(walls.nodes).toHaveLength(6);
    expect(walls.stretches).toHaveLength(7);
    const shared = stretchNamed(walls, "east:3");
    expect(shared.edges.map((e) => [e.name, e.side])).toEqual([
      ["east:3", "left"],
      ["west:1", "right"],
    ]);
  });

  test("a partition stands between them from the slab to the roof", () => {
    const { walls } = derived(file);
    expect(wallNamed(walls, "east:3")).toEqual([
      { heights: [-0.3, 3.5], construction: "timber-frame", is: "wall" },
    ]);
    const [band] = stretchNamed(walls, "east:3").bands;
    expect([band?.left, band?.right]).toEqual(["east", "west"]);
    expect(wallNamed(walls, "west:0")).toEqual([
      { heights: [-0.3, 3.5], construction: "masonry", is: "wall" },
    ]);
  });
});

describe("an arcade both rooms state", () => {
  const arcade = (pattern: number[]) => ({
    arcade: {
      kind: "arcade" as const,
      pattern,
      support: { kind: "column" as const, diameter: 0.4 },
      height: 2.5,
    },
  });
  const file = (westPattern: number[]) =>
    fileWith({
      spaces: {
        east: {
          level: "ground",
          outline: { rect: [4, 0, 4, 4] },
          edges: [null, null, null, arcade([1, 3])],
          ceiling: flat(3),
        },
        west: {
          level: "ground",
          outline: { rect: [0, 0, 4, 4] },
          edges: [null, arcade(westPattern), null, null],
          ceiling: flat(3),
        },
      },
      roofs: {
        roof: { kind: "flat", outline: { rect: [0, 0, 8, 4] }, eaves: 3.5 },
      },
    });

  test("is the same arcade where its lines fall at the same places, measured from either end", () => {
    const { walls, findings } = derived(file([3, 1]));
    expect(findings).toEqual([]);
    const [band] = stretchNamed(walls, "east:3").bands;
    expect(band?.stands.is).toBe("arcade");
    if (band?.stands.is === "arcade") expect(band.stands.sill).toBe(0);
  });

  test("differs where its lines fall elsewhere", () => {
    expect(wallFindings(file([1, 3]))).toEqual([
      '/buildings/house/spaces/west/edges/1: the entry differs from the one space "east" states for the same stretch (west:1)',
    ]);
  });

  test("is the same arcade whether its wall is named or written in place, in any order", () => {
    const named = file([3, 1]);
    const spaces = named.buildings?.house?.spaces;
    const eastEdges = spaces?.east?.edges;
    const westEdges = spaces?.west?.edges;
    if (!Array.isArray(eastEdges) || !Array.isArray(westEdges)) {
      throw new Error("the file writes an entry for each edge");
    }
    eastEdges[3] = {
      arcade: {
        kind: "arcade",
        pattern: [1, 3],
        support: { kind: "column", diameter: 0.4 },
        height: 2.5,
        wall: "stone",
      },
    };
    westEdges[1] = {
      arcade: {
        wall: { thickness: 0.5, construction: "masonry" },
        height: 2.5,
        support: { diameter: 0.4, kind: "column" },
        pattern: [3, 1],
        kind: "arcade",
      },
    };
    expect(wallFindings(named)).toEqual([]);
  });

  test("gives its division lines as distances along the stretch, with its crown and springing", () => {
    const withRise = file([3, 1]);
    const east = withRise.buildings?.house?.spaces?.east?.edges;
    const entry = Array.isArray(east) ? east[3] : undefined;
    if (typeof entry === "object" && entry !== null && "arcade" in entry) {
      entry.arcade.rise = 1;
    }
    const west = withRise.buildings?.house?.spaces?.west?.edges;
    const other = Array.isArray(west) ? west[1] : undefined;
    if (typeof other === "object" && other !== null && "arcade" in other) {
      other.arcade.rise = 1;
    }
    const { walls, findings } = derived(withRise);
    expect(findings).toEqual([]);
    const [band] = stretchNamed(walls, "east:3").bands;
    if (band?.stands.is !== "arcade") throw new Error("an arcade stands");
    expect(band.stands.lines.map((l) => l.at)).toEqual([0, 1, 4]);
    expect([
      band.stands.sill,
      band.stands.crown,
      band.stands.springing,
    ]).toEqual([0, 2.5, 1.5]);
  });
});

describe("a room over a cellar", () => {
  test("each governs its edge from its own slab to the next", () => {
    const { walls, findings } = derived(
      fileWith({
        levels: { cellar: -2.5, ground: 0 },
        spaces: {
          cellar: {
            level: "cellar",
            outline: { rect: [0, 0, 4, 4] },
            ceiling: flat(-0.2),
          },
          room: {
            level: "ground",
            outline: { rect: [0, 0, 4, 4] },
            ceiling: flat(2.8),
          },
        },
        roofs: { roof: { kind: "flat", over: "room", eaves: 3 } },
      }),
    );
    expect(findings).toEqual([]);
    expect(walls.stretches).toHaveLength(4);
    expect(wallNamed(walls, "cellar:0")).toEqual([
      { heights: [-2.8, -0.2], construction: "masonry", is: "wall" },
    ]);
    expect(wallNamed(walls, "room:0")).toEqual([
      { heights: [-0.2, 3], construction: "masonry", is: "wall" },
    ]);
  });
});

describe("a tall space beside two storeys", () => {
  const house = (hallEntry: string | null) =>
    fileWith({
      levels: { ground: 0, first: 3.3 },
      spaces: {
        hall: {
          level: "ground",
          outline: { rect: [0, 0, 6, 5] },
          edges: [null, hallEntry, null, null],
          ceiling: "roof",
        },
        lower: {
          level: "ground",
          outline: { rect: [6, 0, 4, 5] },
          edges: [null, null, null, "stone"],
          ceiling: flat(3),
        },
        upper: {
          level: "first",
          outline: { rect: [6, 0, 4, 5] },
          edges: [null, null, null, "stud"],
          ceiling: "roof",
        },
      },
      roofs: {
        roof: { kind: "flat", outline: { rect: [0, 0, 10, 5] }, eaves: 7 },
      },
    });

  test("each storey states its own wall where the hall states none", () => {
    const { walls, findings } = derived(house(null));
    expect(findings).toEqual([]);
    expect(wallNamed(walls, "lower:3")).toEqual([
      { heights: [-0.3, 3], construction: "masonry", is: "wall" },
    ]);
    expect(wallNamed(walls, "upper:3")).toEqual([
      { heights: [3, 7], construction: "timber-frame", is: "wall" },
    ]);
  });

  test("an entry of the hall that differs from a storey's is a finding", () => {
    expect(wallFindings(house("stone"))).toEqual([
      '/buildings/house/spaces/upper/edges/3: the entry differs from the one space "hall" states for the same stretch (upper:3)',
    ]);
  });
});

describe("walls under pitched roofs", () => {
  const { walls, findings } = derived(
    fileWith({
      spaces: {
        hall: {
          level: "ground",
          outline: { rect: [0, 0, 6, 4] },
          ceiling: "roof",
        },
        outshut: {
          level: "ground",
          outline: { rect: [0, 4, 6, 2] },
          ceiling: "roof",
        },
      },
      roofs: {
        main: {
          kind: "pitched",
          over: "hall",
          eaves: 4,
          slopes: [45, null, 45, null],
        },
        lean: {
          kind: "pitched",
          over: "outshut",
          eaves: 2.2,
          slopes: [null, null, 30, null],
        },
      },
    }),
  );
  const leanHigh = round(2.2 + 2 * Math.tan(Math.PI / 6));

  test("have no findings", () => {
    expect(findings).toEqual([]);
  });

  test("a gable rises with the roof to its ridge", () => {
    const gable = stretchNamed(walls, "hall:1");
    const [band] = gable.bands;
    expect(band?.top?.map((k) => [round(k.at), round(k.z)])).toEqual([
      [0, 4],
      [2, 6],
      [4, 4],
    ]);
  });

  test("the wall a lean-to stands against rises above it as an outer wall", () => {
    expect(wallNamed(walls, "hall:2")).toEqual([
      { heights: [-0.3, leanHigh], construction: "timber-frame", is: "wall" },
      { heights: [leanHigh, 4], construction: "masonry", is: "wall" },
    ]);
  });

  test("the end of a lean-to falls with its slope", () => {
    const end = stretchNamed(walls, "outshut:1");
    const top = end.bands[0]?.top ?? [];
    expect(round(heightAt(top, 0))).toBe(leanHigh);
    expect(round(heightAt(top, 2))).toBe(2.2);
  });
});

describe("an attic over a partition", () => {
  test("the partition stops at the attic's slab, and the attic's walls stand on the rooms'", () => {
    const { walls, findings } = derived(
      fileWith({
        levels: { ground: 0, attic: 3 },
        spaces: {
          east: {
            level: "ground",
            outline: { rect: [4, 0, 4, 4] },
            ceiling: flat(2.8),
          },
          west: {
            level: "ground",
            outline: { rect: [0, 0, 4, 4] },
            ceiling: flat(2.8),
          },
          attic: {
            level: "attic",
            outline: { rect: [0, 0, 8, 4] },
            ceiling: "roof",
          },
        },
        roofs: {
          roof: {
            kind: "pitched",
            over: "attic",
            eaves: 3.5,
            slopes: [40, null, 40, null],
          },
        },
      }),
    );
    expect(findings).toEqual([]);
    expect(wallNamed(walls, "east:3")).toEqual([
      { heights: [-0.3, 2.8], construction: "timber-frame", is: "wall" },
    ]);
    expect(wallNamed(walls, "west:0")).toEqual([
      { heights: [-0.3, 2.8], construction: "masonry", is: "wall" },
    ]);
    expect(wallNamed(walls, "attic:0:stretch-0")).toEqual([
      { heights: [2.8, 3.5], construction: "masonry", is: "wall" },
    ]);
  });
});

describe("a jettied storey", () => {
  const { walls, findings } = derived(
    fileWith({
      levels: { ground: 0, first: 3 },
      defaults: { floor: 0.2 },
      spaces: {
        shop: {
          level: "ground",
          outline: { rect: [0, 0, 5, 4] },
          ceiling: flat(2.7),
        },
        chamber: {
          level: "first",
          outline: { rect: [0, -0.5, 5, 4.5] },
          ceiling: "roof",
        },
      },
      roofs: { roof: { kind: "flat", over: "chamber", eaves: 5.5 } },
    }),
  );

  test("has no findings", () => {
    expect(findings).toEqual([]);
  });

  test("the wall below stops at the slab of the storey over it", () => {
    expect(wallNamed(walls, "shop:0")).toEqual([
      { heights: [-0.2, 2.7], construction: "masonry", is: "wall" },
    ]);
  });

  test("the jettied front has nothing beneath it", () => {
    const front = stretchNamed(walls, "chamber:0");
    expect(front.bands.map((b) => bandHeights(front, b))).toEqual([[2.8, 5.5]]);
  });

  test("the side wall over the room takes its slab from the room's ceiling, and beyond it the default", () => {
    expect(wallNamed(walls, "chamber:3:stretch-0")).toEqual([
      { heights: [2.7, 5.5], construction: "masonry", is: "wall" },
    ]);
    expect(wallNamed(walls, "chamber:3:stretch-1")).toEqual([
      { heights: [2.8, 5.5], construction: "masonry", is: "wall" },
    ]);
  });
});

describe("an arc against a segment", () => {
  const { walls, findings } = derived(
    fileWith({
      spaces: {
        apse: {
          level: "ground",
          outline: {
            points: [
              [0, 0],
              [4, 0, 2],
              [4, 4],
              [0, 4],
            ],
          },
          ceiling: flat(2.5),
        },
        ambulatory: {
          level: "ground",
          outline: {
            points: [
              [4, 0],
              [8, 0],
              [8, 4],
              [4, 4, -2],
            ],
          },
          ceiling: flat(2.5),
        },
      },
      walls: {
        screen: {
          path: [
            [5, -1],
            [5, 5],
          ],
          type: "stud",
          base: 0,
          top: 2,
        },
      },
      roofs: {
        roof: { kind: "flat", outline: { rect: [0, 0, 8, 4] }, eaves: 3 },
      },
    }),
  );
  const arcs = walls.stretches.filter((s) => s.edge.shape === "arc");

  test("has no findings", () => {
    expect(findings).toEqual([]);
  });

  test("the two arcs are one curve, cut where the segment crosses it", () => {
    expect(arcs.map((s) => s.edges.map((e) => e.name))).toEqual([
      ["ambulatory:3:stretch-0", "apse:1:stretch-2"],
      ["ambulatory:3:stretch-1", "apse:1:stretch-1"],
      ["ambulatory:3:stretch-2", "apse:1:stretch-0"],
    ]);
    const total = arcs.reduce((sum, s) => sum + s.edge.length, 0);
    expect(total).toBeCloseTo(2 * Math.PI, 9);
    for (const arc of arcs) {
      if (arc.edge.shape !== "arc") continue;
      expect(arc.edge.centre[0]).toBeCloseTo(4, 9);
      expect(arc.edge.centre[1]).toBeCloseTo(2, 9);
      expect(arc.edge.radius).toBeCloseTo(2, 9);
    }
  });

  test("the segment and the arc share the nodes where they cross", () => {
    const screen = walls.stretches.filter((s) => s.freeWall?.wall === "screen");
    expect(screen).toHaveLength(5);
    const crossings = walls.nodes
      .map((p, i) => ({ p, i }))
      .filter(({ p }) => Math.abs(p[0] - 5) < 1e-9 && p[1] > 0.1 && p[1] < 3.9);
    expect(crossings.map(({ p }) => round(p[1])).sort()).toEqual([
      round(2 - Math.sqrt(3)),
      round(2 + Math.sqrt(3)),
    ]);
    for (const { i } of crossings) {
      expect(arcs.filter((s) => s.start === i || s.end === i)).toHaveLength(2);
      expect(screen.filter((s) => s.start === i || s.end === i)).toHaveLength(
        2,
      );
    }
  });

  test("the free-standing wall stands from its base to its top", () => {
    const middle = stretchNamed(walls, "screen");
    expect(wallNamed(walls, "screen").map((w) => w.heights)).toEqual([
      [0, 2],
      [0, 2],
      [0, 2],
      [0, 2],
      [0, 2],
    ]);
    expect(middle.bands).toHaveLength(1);
  });
});

describe("a free-standing wall along a stretch", () => {
  const file = (entry: string | null) =>
    fileWith(
      {},
      {
        spaces: {
          garden: {
            level: "yard",
            outline: { rect: [20, 0, 6, 6] },
            edges: [entry, null, null, null],
            ceiling: "none",
          },
        },
        walls: {
          "garden-wall": {
            path: [
              [20, 0],
              [26, 0],
              [26, 6],
              [20, 6],
            ],
            construction: "masonry",
            thickness: 0.4,
            top: 2,
          },
        },
      },
    );

  test("is the stretch's wall, from the garden's floor, with the open air above it", () => {
    const { walls, findings } = derived(file(null));
    expect(findings).toEqual([]);
    const along = stretchNamed(walls, "garden:0");
    expect(along.freeWall).toEqual({
      wall: "garden-wall",
      edge: 0,
      reversed: false,
      from: 0,
      to: 6,
    });
    expect(
      along.bands.map((b) => [b.stands.is, ...bandHeights(along, b)]),
    ).toEqual([
      ["wall", 0, 2],
      ["open", 2, Number.POSITIVE_INFINITY],
    ]);
    const open = stretchNamed(walls, "garden:3");
    expect(open.bands.map((b) => b.stands.is)).toEqual(["open"]);
  });

  test("an edge entry that states a wall along it is a finding", () => {
    expect(wallFindings(file("stone"))).toEqual([
      '/plot/spaces/garden/edges/0: the edge lies along free-standing wall "garden-wall", so its entry must be null or "open" (garden:0)',
    ]);
  });
});

describe("a yard that writes open against a house", () => {
  test("the house's wall stands, and the yard is open above the house's roof", () => {
    const { walls, findings } = derived(
      fileWith(
        {
          spaces: {
            room: {
              level: "ground",
              outline: { rect: [0, 0, 8, 4] },
              ceiling: flat(2.8),
            },
          },
          roofs: { roof: { kind: "flat", over: "room", eaves: 3 } },
        },
        {
          spaces: {
            yard: {
              level: "yard",
              outline: { rect: [0, 4, 8, 4] },
              edges: "open",
              ceiling: "none",
            },
          },
        },
      ),
    );
    expect(findings).toEqual([]);
    expect(wallNamed(walls, "room:2")).toEqual([
      { heights: [-0.3, 0], construction: "masonry", is: "wall" },
      { heights: [0, 3], construction: "masonry", is: "wall" },
    ]);
    const shared = stretchNamed(walls, "room:2");
    const top = shared.bands.at(-1);
    expect(top?.stands).toEqual({ is: "open" });
    expect(top?.right).toBe("yard");
    expect(stretchNamed(walls, "yard:1").bands.map((b) => b.stands.is)).toEqual(
      ["open"],
    );
  });
});

describe("a wing at an angle meeting its building", () => {
  test("the wing's edge and the building's are one stretch, cut where the wing meets it", () => {
    const { walls, findings } = derived(
      fileWith({
        origin: [10, 10],
        rotation: 20,
        spaces: {
          room: {
            level: "ground",
            outline: { rect: [0, 0, 6, 4] },
            ceiling: flat(2.8),
          },
        },
        roofs: { roof: { kind: "flat", over: "room", eaves: 3 } },
        wings: {
          wing: {
            origin: [6, 1],
            rotation: 90,
            spaces: {
              annex: {
                level: "ground",
                outline: { rect: [0, -3, 2, 3] },
                ceiling: flat(2.8),
              },
            },
            roofs: { "annex-roof": { kind: "flat", over: "annex", eaves: 3 } },
          },
        },
      }),
    );
    expect(findings).toEqual([]);
    expect(walls.nodes).toHaveLength(8);
    expect(walls.stretches).toHaveLength(9);
    expect(
      walls.stretches
        .flatMap((s) => s.edges)
        .filter((e) => e.space === "room" && e.edge === 1)
        .sort((a, b) => a.from - b.from)
        .map((e) => [e.name, round(e.from), round(e.to)]),
    ).toEqual([
      ["room:1:stretch-0", 0, 1],
      ["room:1:stretch-1", 1, 3],
      ["room:1:stretch-2", 3, 4],
    ]);
    expect(
      stretchNamed(walls, "room:1:stretch-1").edges.map((e) => e.name),
    ).toEqual(["annex:2", "room:1:stretch-1"]);
    expect(wallNamed(walls, "annex:2")).toEqual([
      { heights: [-0.3, 3], construction: "timber-frame", is: "wall" },
    ]);
  });
});

describe("a storey over a mass under part of it", () => {
  test("only a mass that can carry a floor cuts its wall stretches", () => {
    for (const top of [2.9, 3, 3.1, 4]) {
      const { walls } = derived(
        fileWith({
          levels: { upper: 3 },
          spaces: {
            room: {
              level: "upper",
              outline: { rect: [0, 0, 8, 5] },
              ceiling: flat(5.5),
            },
          },
          roofs: { roof: { kind: "flat", over: "room", eaves: 6 } },
          masses: {
            block: { outline: { rect: [1, -2, 4, 10] }, bottom: 2.7, top },
          },
        }),
      );
      const faces = walls.stretches.flatMap((stretch) =>
        stretch.edges.filter(
          (edge) => edge.space === "room" && edge.edge === 0,
        ),
      );
      expect(faces).toHaveLength(top <= 3 ? 3 : 1);
    }
  });

  test("the mass's outline cuts the stretch, so the mass sets the slab underside over it alone", () => {
    const { walls, findings } = derived(
      fileWith(
        {
          levels: { ground: 0, first: 3 },
          spaces: {
            upper: {
              level: "first",
              outline: { rect: [0, 0, 8, 5] },
              ceiling: flat(5.5),
            },
          },
          roofs: {
            roof: { kind: "flat", over: "upper", eaves: 6 },
          },
        },
        {
          masses: {
            block: { outline: { rect: [0, -2, 4, 10] }, bottom: 0, top: 3 },
          },
        },
      ),
    );
    expect(findings).toEqual([]);
    expect(
      ["upper:0:stretch-0", "upper:0:stretch-1"].flatMap((name) =>
        wallNamed(walls, name).map((w) => w.heights),
      ),
    ).toEqual([
      [3, 6],
      [2.7, 6],
    ]);
  });
});

describe("free-standing walls in a hall over a cellar", () => {
  const file = (walls: NonNullable<BuildingEntry["walls"]>) =>
    fileWith({
      levels: { cellar: -2.5, ground: 0 },
      spaces: {
        cellar: {
          level: "cellar",
          outline: { rect: [0, 0, 8, 5] },
          ceiling: flat(-0.3),
        },
        hall: {
          level: "ground",
          outline: { rect: [0, 0, 8, 5] },
          ceiling: flat(2.8),
        },
      },
      roofs: { roof: { kind: "flat", over: "hall", eaves: 3.2 } },
      walls,
    });
  const path: [number, number][] = [
    [2, 1],
    [2, 4],
  ];

  test("a wall that states its top stands on the floor of the space that holds its top", () => {
    const { walls, findings } = derived(
      file({
        screen: { path, construction: "masonry", thickness: 0.2, top: 2.8 },
      }),
    );
    expect(findings).toEqual([]);
    expect(wallNamed(walls, "screen")).toEqual([
      { heights: [0, 2.8], construction: "masonry", is: "wall" },
    ]);
  });

  test("a wall in the cellar rises to the slab of the hall over it", () => {
    const { walls, findings } = derived(
      file({
        screen: { path, construction: "masonry", thickness: 0.2, base: -2.5 },
      }),
    );
    expect(findings).toEqual([]);
    expect(wallNamed(walls, "screen")).toEqual([
      { heights: [-2.5, -0.3], construction: "masonry", is: "wall" },
    ]);
  });
});

describe("what lies along a stretch", () => {
  const file = changed((_, house) => {
    const hall = house.spaces?.hall;
    if (hall !== undefined) hall.edges = ["stone", "stone", "stone", "stone"];
    house.spaces = {
      ...house.spaces,
      store: {
        level: "ground",
        outline: { rect: [8, 0, 3, 5] },
        edges: ["stone", "stone", "stone", "stone"],
        ceiling: flat(2.8),
      },
    };
    house.roofs = {
      ...house.roofs,
      "store-roof": { kind: "flat", over: "store", eaves: 3 },
    };
    house.openings = {
      hatch: { on: "store", edge: 3, at: 1, width: 0.6, height: 1, sill: 1 },
    };
  });

  test("the roofs over a stretch, with the side each is on", () => {
    const { walls, findings } = derived(file);
    expect(findings).toEqual([]);
    expect(
      stretchNamed(walls, "hall:1").roofs.map((r) => [r.roof, r.on]),
    ).toEqual([
      ["roof", "left"],
      ["store-roof", "right"],
    ]);
  });

  test("where an opening on an edge that runs against its stretch lies along it", () => {
    const { walls } = derived(file);
    const [place] = walls.openings;
    const stretch = walls.stretches[place?.stretch ?? -1];
    expect(stretch?.edges.map((e) => [e.name, e.reversed])).toEqual([
      ["hall:1", false],
      ["store:3", true],
    ]);
    expect(place?.opening).toBe("hatch");
    expect(round(place?.at ?? 0)).toBe(4);
    const band = stretch?.bands[place?.band ?? -1];
    expect(band && stretch && bandHeights(stretch, band)).toEqual([-0.3, 3]);
  });
});

describe("centrelines that meet near one point", () => {
  test("are reported where the points joined at one node lie more than 10 mm apart", () => {
    // Each wall crosses the first half a millimetre from the one before, so the crossings form a
    // chain 11 mm long, while the walls' ends lie 2 mm or more apart.
    const walls: Record<string, FreeWall> = {
      across: {
        path: [
          [-5, 0],
          [5, 0],
        ],
        construction: "masonry",
        thickness: 0.1,
        top: 2,
      },
    };
    for (let k = 0; k <= 22; k++) {
      walls[`w${k}`] = {
        path: [
          [(-2 * k) / 1000, -3],
          [(3 * k) / 1000, 3],
        ],
        construction: "masonry",
        thickness: 0.1,
        top: 2,
      };
    }
    const findings = wallFindings(fileWith({}, { walls }));
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatch(
      /^\/plot\/walls\/across\/path: the centrelines of "across", "w0", .* are joined at one point, but the points joined lie 11 mm apart \(across\)$/,
    );
  });
});
