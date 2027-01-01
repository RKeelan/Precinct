import { describe, expect, test } from "bun:test";
import type { BuildingEntry, Plot } from "../format/building.ts";
import { resolve } from "../model/resolve.ts";
import { fileWith } from "../walls/test-walls.ts";
import { checkBodies } from "./derive.ts";
import { bodiesFrom, bodyFindings, wall } from "./test-bodies.ts";

/** A room of 6 m by 4 m with a door in its south edge, and what the test adds to it. */
function room(house: Partial<BuildingEntry> = {}, plot: Partial<Plot> = {}) {
  return fileWith(
    {
      ...house,
      spaces: {
        room: {
          level: "ground",
          outline: { rect: [0, 0, 6, 4] },
          ceiling: { kind: "flat", top: 3 },
        },
        ...house.spaces,
      },
      roofs: {
        roof: { kind: "flat", over: "room", eaves: 3.5 },
        ...house.roofs,
      },
      openings: {
        door: {
          on: "room",
          edge: 0,
          at: 2,
          width: 0.9,
          height: 2,
          entrance: true,
        },
        ...house.openings,
      },
    },
    plot,
  );
}

describe("the checks that need the bodies", () => {
  test("a room with a door has no findings", () => {
    expect(bodyFindings(room())).toEqual([]);
  });

  test("the door's cut is given with the bodies", () => {
    const { bodies } = bodiesFrom(room());
    expect(bodies.openings).toEqual([
      {
        opening: "door",
        stretch: expect.any(Number),
        at: 2,
        half: 0.45,
        low: 0,
        high: 2,
        front: expect.stringMatching(/left|right/),
        depths: [0, 0.5],
        thickness: 0.5,
        masonry: false,
      },
    ]);
  });

  test("two spaces overlap", () => {
    expect(
      bodyFindings(
        room({
          spaces: {
            store: {
              level: "ground",
              outline: { rect: [5, 1, 3, 2] },
              ceiling: { kind: "flat", top: 3 },
            },
          },
          roofs: { over: { kind: "flat", over: "store", eaves: 3.5 } },
        }),
      ),
    ).toContain(
      '/buildings/house/spaces/store/outline: the space overlaps space "room" (store)',
    );
  });

  test("a free-standing wall of the plot runs through a building's room", () => {
    const garden = wall(
      [
        [-2, 2],
        [8, 2],
      ],
      0.3,
      2,
    );
    expect(bodyFindings(room({}, { walls: { garden } }))).toContain(
      '/buildings/house/spaces/room/outline: the space\'s clear interior overlaps wall "garden" (room)',
    );
  });

  test("a building's screen may stand inside its room", () => {
    const screen = wall(
      [
        [2, 1],
        [4, 1],
      ],
      0.1,
      2,
    );
    expect(bodyFindings(room({ walls: { screen } }))).toEqual([]);
  });

  test("an opening that does not resolve leaves the overlap of spaces checked", () => {
    const result = resolve(
      room({
        spaces: {
          store: {
            level: "ground",
            outline: { rect: [5, 1, 3, 2] },
            ceiling: { kind: "flat", top: 3 },
          },
        },
        roofs: { over: { kind: "flat", over: "store", eaves: 3.5 } },
        openings: {
          lost: { on: "nowhere", edge: 0, at: 1, width: 1, height: 1 },
        },
      }),
    );
    expect(result.ok).toBe(false);
    expect(checkBodies(result.building).map((f) => f.message)).toContain(
      'the space overlaps space "room"',
    );
  });

  test("a clear interior overlaps a wall", () => {
    // The store's west wall, 1 m thick on x = 6.1, reaches into the room's clear interior.
    const findings = bodyFindings(
      room({
        spaces: {
          store: {
            level: "ground",
            outline: { rect: [6.1, 0, 3, 4] },
            ceiling: { kind: "flat", top: 3 },
            edges: [
              "stone",
              "stone",
              "stone",
              { wall: { construction: "masonry", thickness: 1 } },
            ],
          },
        },
        roofs: { over: { kind: "flat", over: "store", eaves: 3.5 } },
      }),
    );
    expect(findings).toContain(
      '/buildings/house/spaces/room/outline: the space\'s clear interior overlaps wall "store:3" (room)',
    );
  });

  test("a junction fill at the eaves overlaps a room only if its local ceiling reaches the fill", () => {
    const house: Partial<BuildingEntry> = {
      spaces: {
        tower: {
          level: "ground",
          outline: { rect: [6, 9, 4, 5] },
          ceiling: "roof",
        },
        annex: {
          level: "ground",
          outline: { rect: [10, 9, 5, 5] },
          ceiling: "roof",
        },
        hall: {
          level: "ground",
          outline: { rect: [8, 4, 7, 5] },
          ceiling: "roof",
          edges: ["stone", "stone", null, "stone"],
        },
      },
      roofs: {
        "tower-roof": { kind: "flat", over: "tower", eaves: 8 },
        "annex-roof": {
          kind: "pitched",
          over: "annex",
          eaves: 3.5,
          slopes: [null, 35, null, null],
        },
        "hall-roof": {
          kind: "pitched",
          over: "hall",
          eaves: 3.5,
          slopes: [55, 55, 55, 55],
        },
      },
    };
    const finding = expect.stringContaining(
      "the space's clear interior overlaps the fill of a junction",
    );
    expect(bodyFindings(room(house))).not.toContainEqual(finding);
    expect(
      bodyFindings(
        room({
          ...house,
          roofs: {
            ...house.roofs,
            raised: {
              kind: "flat",
              outline: { rect: [10.05, 8.82, 0.1, 0.1] },
              eaves: 7.4,
            },
          },
        }),
      ),
    ).toContainEqual(finding);
  });

  test("a space in a wall overlaps another's clear interior", () => {
    expect(
      bodyFindings(
        room({
          spaces: {
            stair: {
              level: "ground",
              outline: { rect: [2, -0.2, 1, 0.6] },
              ceiling: { kind: "flat", top: 3 },
              inWall: true,
              edges: "open",
            },
          },
          openings: {
            door: {
              on: "room",
              edge: 0,
              at: 4.5,
              width: 0.9,
              height: 2,
              entrance: true,
            },
          },
        }),
      ),
    ).toContain(
      '/buildings/house/spaces/stair/outline: the space\'s clear interior overlaps the clear interior of space "room" (stair)',
    );
  });

  test("two walls' bodies overlap away from a junction", () => {
    expect(
      bodyFindings(
        room(
          {},
          {
            walls: {
              a: wall(
                [
                  [10, 0],
                  [14, 0],
                ],
                0.4,
                2,
              ),
              b: wall(
                [
                  [12, 0.1],
                  [16, 0.1],
                ],
                0.4,
                2,
              ),
            },
          },
        ),
      ),
    ).toContain(
      '/plot/walls/b: the wall\'s body overlaps the body of wall "a" (b)',
    );
  });

  test.each([false, true])(
    "a wall overlaps a junction fill with a construction band: %s",
    (banded) => {
      expect(
        bodyFindings(
          room(
            {},
            {
              walls: {
                a: {
                  ...wall(
                    [
                      [20, 0],
                      [24, 0],
                    ],
                    0.6,
                    2,
                  ),
                  bands: banded
                    ? [{ from: 0.001, construction: "timber" }]
                    : undefined,
                },
                b: wall(
                  [
                    [20, 0],
                    [19.306, 3.939],
                  ],
                  0.6,
                  2,
                ),
                c: wall(
                  [
                    [19.8, -0.25],
                    [18, -2],
                  ],
                  0.1,
                  0.002,
                ),
              },
            },
          ),
        ),
      ).toEqual([
        '/plot/walls/c: the wall\'s body overlaps the fill between walls "b" and "a" (c)',
      ]);
    },
  );

  test("a wall that folds back alongside itself overlaps itself", () => {
    expect(
      bodyFindings(
        room(
          {},
          {
            walls: {
              a: wall(
                [
                  [10, 0],
                  [14, 0],
                  [14, 0.5],
                  [10, 0.5],
                ],
                0.6,
                2,
              ),
            },
          },
        ),
      ),
    ).toContain(
      '/plot/walls/a: the wall\'s body overlaps the body of wall "a" (a)',
    );
  });

  test("a third wall's run-back is among the ends that two walls are compared with", () => {
    expect(
      bodyFindings(
        room(
          {},
          {
            walls: {
              a: wall(
                [
                  [20, 0],
                  [24, 0],
                ],
                0.15,
                2,
              ),
              b: wall(
                [
                  [20, 0],
                  [16, 0.2],
                ],
                0.6,
                2,
              ),
              c: wall(
                [
                  [20, 0],
                  [20, -3],
                ],
                0.2,
                2,
              ),
            },
          },
        ),
      ),
    ).toEqual([]);
  });

  test("an arcade's opening has no span", () => {
    const findings = bodyFindings(
      room({
        spaces: {
          room: {
            level: "ground",
            outline: { rect: [0, 0, 6, 4] },
            ceiling: { kind: "flat", top: 3 },
            edges: [
              "stone",
              "stone",
              {
                arcade: {
                  kind: "arcade",
                  support: { kind: "pier", width: 1.5, depth: 0.5 },
                  height: 2.5,
                  pattern: [1, 1, 1, 1, 1, 1],
                },
              },
              "stone",
            ],
          },
        },
      }),
    );
    expect(findings).toContain(
      "/buildings/house/spaces/room/edges/2/arcade: the arcade's opening has no span (room:2:bay-0)",
    );
  });

  test("an arcade's opening is too wide for a round head of its height", () => {
    const arcaded = (count: number) =>
      bodyFindings(
        room({
          spaces: {
            room: {
              level: "ground",
              outline: { rect: [0, 0, 6, 4] },
              ceiling: { kind: "flat", top: 3 },
              edges: [
                "stone",
                "stone",
                {
                  arcade: {
                    kind: "arcade",
                    support: { kind: "pier", width: 0.5, depth: 0.5 },
                    height: 2.5,
                    pattern: [{ count }],
                  },
                },
                "stone",
              ],
            },
          },
        }),
      );
    expect(arcaded(1)).toEqual([
      expect.stringMatching(
        /^\/buildings\/house\/spaces\/room\/edges\/2\/arcade: the head's rise of 2\.\d+ is greater than the arcade's height of 2\.5 \(room\)$/,
      ),
    ]);
    expect(arcaded(2)).toEqual([]);
  });

  test("an opening runs beyond the end of its edge", () => {
    expect(
      bodyFindings(
        room({
          openings: {
            window: {
              on: "room",
              edge: 1,
              at: 3.8,
              width: 1,
              height: 1,
              sill: 1,
            },
          },
        }),
      ),
    ).toContain(
      "/buildings/house/openings/window: the opening runs beyond the end of its edge (window)",
    );
  });

  test("an opening is not clear of the end of its wall", () => {
    expect(
      bodyFindings(
        room({
          openings: {
            window: {
              on: "room",
              edge: 1,
              at: 0.4,
              width: 0.6,
              height: 1,
              sill: 1,
            },
          },
        }),
      ),
    ).toContain(
      "/buildings/house/openings/window: the opening is not clear of the end of its wall (window)",
    );
  });

  test("a wall built against the face behind a door blocks it", () => {
    const screen = wall(
      [
        [2, 0.25],
        [2, 3],
      ],
      0.1,
      2,
    );
    expect(bodyFindings(room({ walls: { screen } }))).toContain(
      "/buildings/house/openings/door: the opening is not clear of the end of its wall (door)",
    );
  });

  test("a floor crosses an opening", () => {
    expect(
      bodyFindings(
        room({
          levels: { ground: 0, upper: 3 },
          spaces: {
            chamber: {
              level: "upper",
              outline: { rect: [0, 0, 6, 4] },
              ceiling: { kind: "flat", top: 5.5 },
            },
          },
          roofs: { roof: { kind: "flat", over: "chamber", eaves: 6 } },
          openings: {
            window: {
              on: "room",
              edge: 1,
              at: 2,
              width: 1,
              height: 2,
              sill: 2,
            },
          },
        }),
      ),
    ).toContain(
      "/buildings/house/openings/window: a floor or a roof crosses the opening (window)",
    );
  });

  test.each([
    { storey: "cellar", floor: -3, above: -0.5 },
    { storey: "first floor", floor: 3, above: 6 },
  ])(
    "a $storey door with no face sizes starts at its floor",
    ({ floor, above }) => {
      const { bodies, findings } = bodiesFrom(
        fileWith({
          levels: { lower: floor, upper: above },
          spaces: {
            lower: {
              level: "lower",
              outline: { rect: [0, 0, 6, 4] },
              ceiling: { kind: "flat", top: above },
            },
            upper: {
              level: "upper",
              outline: { rect: [0, 0, 6, 4] },
              ceiling: { kind: "flat", top: above + 3 },
            },
          },
          roofs: { roof: { kind: "flat", over: "upper", eaves: above + 3.5 } },
          openings: {
            door: {
              on: "lower",
              edge: 0,
              at: 2,
              width: 0.9,
              height: 2,
              kind: "door",
              entrance: true,
            },
          },
        }),
      );
      expect(findings).toEqual([]);
      expect(bodies.openings).toMatchObject([
        { opening: "door", half: 0.45, low: floor, high: floor + 2 },
      ]);
    },
  );

  test("an opening cuts an arcade's openings", () => {
    const findings = bodyFindings(
      room({
        spaces: {
          room: {
            level: "ground",
            outline: { rect: [0, 0, 6, 4] },
            ceiling: { kind: "flat", top: 5 },
            edges: [
              "stone",
              "stone",
              {
                arcade: {
                  kind: "arcade",
                  support: { kind: "column", diameter: 0.4 },
                  height: 2.5,
                  pattern: [3, 3],
                  wall: "stone",
                },
              },
              "stone",
            ],
          },
        },
        roofs: { roof: { kind: "flat", over: "room", eaves: 5.5 } },
        openings: {
          window: {
            on: "room",
            edge: 2,
            at: 1.5,
            width: 1,
            height: 1,
            sill: 2,
          },
        },
      }),
    );
    expect(findings).toContain(
      "/buildings/house/openings/window: the opening cuts the openings of the arcade on its edge (window)",
    );
  });

  describe("an arcade on one storey of an edge", () => {
    const arcade = (wall?: string) => ({
      arcade: {
        kind: "colonnade" as const,
        support: { kind: "column" as const, diameter: 0.4 },
        height: 2.4,
        pattern: [3, 3],
        ...(wall !== undefined && { wall }),
      },
    });
    /** Two storeys, one with an arcade on its north edge, and an opening on that edge. */
    const storeys = (
      arcaded: "room" | "upper",
      opening: { on: "room" | "upper"; sill: number; height: number },
      wall?: string,
    ) => {
      const storey = (id: string, floor: number) => ({
        level: "ground",
        floor,
        outline: { rect: [0, 0, 6, 4] as [number, number, number, number] },
        ceiling: { kind: "flat" as const, top: floor + 2.8 },
        ...(id === arcaded && {
          edges: ["stone", "stone", arcade(wall), "stone"],
        }),
      });
      return bodyFindings(
        room({
          spaces: { room: storey("room", 0), upper: storey("upper", 3) },
          roofs: { roof: { kind: "flat", over: "upper", eaves: 6 } },
          openings: { hole: { edge: 2, at: 1.5, width: 1, ...opening } },
        }),
      );
    };
    const cut =
      "/buildings/house/openings/hole: the opening cuts the openings of the arcade on its edge (hole)";

    test.each([undefined, "stone"])(
      "allows an opening in the storey below, with %p on the arcade",
      (wall) => {
        const door = { on: "room", sill: 0, height: 2 } as const;
        expect(storeys("upper", door, wall)).toEqual([]);
      },
    );

    test.each([undefined, "stone"])(
      "allows an opening in the storey above, with %p on the arcade",
      (wall) => {
        const window = { on: "upper", sill: 4, height: 1 } as const;
        expect(storeys("room", window, wall)).toEqual([]);
      },
    );

    test("reports an opening in the arcade's own storey", () => {
      const own = { on: "upper", sill: 4, height: 1 } as const;
      expect(storeys("upper", own)).toContain(cut);
      expect(storeys("upper", own, "stone")).toContain(cut);
    });
  });

  /** The room with a floor area in front of its door, and the area's rise. */
  function dais(outline: [number, number, number, number], rise: number) {
    return bodyFindings(
      room({
        spaces: {
          room: {
            level: "ground",
            outline: { rect: [0, 0, 6, 4] },
            ceiling: { kind: "flat", top: 3 },
            areas: { dais: { outline: { rect: outline }, rise } },
          },
        },
      }),
    );
  }

  test("a floor area stands above an opening's sill", () => {
    expect(dais([1, 0, 3, 1], 0.4)).toContain(
      "/buildings/house/openings/door: a floor area stands above the opening's sill (door)",
    );
  });

  test("a floor area away from an opening, or sunk below its sill, is not reported", () => {
    const message = "a floor area stands above the opening's sill";
    expect(dais([4, 2, 2, 2], 0.4).some((f) => f.includes(message))).toBe(
      false,
    );
    expect(dais([1, 0, 3, 1], -0.2).some((f) => f.includes(message))).toBe(
      false,
    );
  });

  test("an opening on an open edge has no masonry behind it", () => {
    const findings = bodyFindings(
      room({
        spaces: {
          niche: {
            level: "ground",
            outline: { rect: [2, 4, 1, 0.3] },
            ceiling: { kind: "flat", top: 2 },
            inWall: true,
            edges: ["open", "open", "open", "open"],
          },
        },
        openings: {
          hatch: {
            on: "niche",
            edge: 2,
            at: 0.5,
            width: 0.6,
            height: 1,
            sill: 0.5,
          },
        },
      }),
    );
    expect(findings).toContain(
      "/buildings/house/openings/hatch: the opening is on an open edge with no masonry behind the whole of it (hatch)",
    );
  });

  test("two openings' cuts meet", () => {
    expect(
      bodyFindings(
        room({
          openings: {
            a: { on: "room", edge: 1, at: 2, width: 1, height: 1, sill: 1 },
            b: { on: "room", edge: 1, at: 2.6, width: 1, height: 1, sill: 1.5 },
          },
        }),
      ),
    ).toContain(
      '/buildings/house/openings/b: the opening\'s cut meets the cut of opening "a" (b)',
    );
  });

  test("a recess on one face does not meet a recess behind it on the other", () => {
    const findings = bodyFindings(
      room({
        openings: {
          a: {
            on: "room",
            edge: 1,
            at: 2,
            width: 1,
            height: 1,
            sill: 1,
            depth: 0.2,
            face: "inside",
          },
          b: {
            on: "room",
            edge: 1,
            at: 2,
            width: 1,
            height: 1,
            sill: 1,
            depth: 0.2,
            face: "outside",
          },
        },
      }),
    );
    expect(findings.filter((f) => f.includes("cut"))).toEqual([]);
  });

  test("an opening overlaps an attached support", () => {
    expect(
      bodyFindings(
        room({
          supports: {
            pilaster: {
              kind: "pilaster",
              on: "room",
              edge: 1,
              at: 2,
              width: 0.4,
              height: 3,
              projection: 0.1,
            },
          },
          openings: {
            window: {
              on: "room",
              edge: 1,
              at: 2.3,
              width: 1,
              height: 1,
              sill: 1,
            },
          },
        }),
      ),
    ).toContain(
      '/buildings/house/openings/window: the opening overlaps attached support "pilaster" (window)',
    );
  });

  test("a recess as deep as a wall whose thickness its edge does not state", () => {
    const findings = bodyFindings(
      fileWith(
        {
          spaces: {
            room: {
              level: "ground",
              outline: { rect: [0, 0, 6, 4] },
              ceiling: { kind: "flat", top: 3 },
              edges: "open",
            },
          },
          roofs: { roof: { kind: "flat", over: "room", eaves: 3.5 } },
          openings: {
            door: {
              on: "room",
              edge: 0,
              at: 2,
              width: 0.9,
              height: 2,
              entrance: true,
            },
            niche: {
              on: "room",
              edge: 1,
              at: 2,
              width: 0.5,
              height: 1,
              sill: 1,
              depth: 0.5,
            },
          },
        },
        {
          walls: {
            shell: {
              path: [
                [-0.25, -0.25],
                [6.25, -0.25],
                [6.25, 4.25],
                [-0.25, 4.25],
              ],
              closed: true,
              construction: "masonry",
              thickness: 0.5,
              top: 3.5,
            },
          },
        },
      ),
    );
    expect(findings).toContain(
      "/buildings/house/openings/niche/depth: the recess is 0.5 deep, which is not less than the wall's thickness of 0.5 (niche)",
    );
  });

  test("an entrance faces into its building", () => {
    expect(
      bodyFindings(
        room({
          openings: {
            door: {
              on: "room",
              edge: 0,
              at: 2,
              width: 0.9,
              height: 2,
              entrance: true,
              face: "inside",
            },
          },
        }),
      ),
    ).toEqual(
      expect.arrayContaining([
        '/buildings/house/openings/door/entrance: the entrance\'s inward side is not a space of building "house" (door)',
        '/buildings/house/openings/door/entrance: the entrance\'s outward side is a space of building "house" (door)',
      ]),
    );
  });

  test("a precinct has no entrance", () => {
    expect(
      bodyFindings(
        room({
          openings: {
            door: { on: "room", edge: 0, at: 2, width: 0.9, height: 2 },
          },
        }),
      ),
    ).toContain("/plot: the precinct has no entrance (test)");
  });

  test("a course lies above its wall", () => {
    expect(
      bodyFindings(
        room({
          courses: { cornice: { kind: "cornice", on: "room", height: 4 } },
        }),
      ),
    ).toContain(
      "/buildings/house/courses/cornice/height: the course is above the top of its wall (cornice)",
    );
  });

  test("a course lies below its wall", () => {
    expect(
      bodyFindings(
        room({
          courses: { plinth: { kind: "plinth", on: "room", height: -1 } },
        }),
      ),
    ).toContain(
      "/buildings/house/courses/plinth/height: the course is below the base of its wall (plinth)",
    );
  });

  test("a support's footprint runs into a wall", () => {
    expect(
      bodyFindings(
        room({
          supports: {
            post: {
              kind: "column",
              position: [0.3, 2],
              in: "room",
              diameter: 0.3,
              height: 3,
            },
          },
        }),
      ),
    ).toContain(
      '/buildings/house/supports/post/position: the footprint lies outside space "room" (post)',
    );
  });

  test("a fixture set back into a recess lies within its space", () => {
    const findings = bodyFindings(
      room({
        openings: {
          niche: {
            on: "room",
            edge: 1,
            at: 2,
            width: 0.8,
            height: 1,
            sill: 0,
            depth: 0.3,
            face: "inside",
          },
        },
        fixtures: {
          press: {
            kind: "cupboard",
            in: "room",
            on: "room",
            edge: 1,
            at: 2,
            face: "inside",
            width: 0.6,
            depth: 0.4,
            height: 1,
          },
        },
      }),
    );
    expect(findings).toEqual([]);
  });

  test("a round fixture only needs room between the jambs for the part inside the recess", () => {
    const findings = (width: number) =>
      bodyFindings(
        room({
          openings: {
            niche: {
              on: "room",
              edge: 1,
              at: 2,
              width,
              height: 1,
              depth: 0.04,
              face: "inside",
            },
          },
          fixtures: {
            urn: {
              kind: "monument",
              in: "room",
              on: "room",
              edge: 1,
              at: 2,
              face: "inside",
              diameter: 0.4,
              height: 1,
            },
          },
        }),
      );
    // A 40 mm deep cut through a 200 mm radius circle is 240 mm across.
    expect(findings(0.26)).toEqual([]);
    expect(findings(0.22)).toEqual([
      '/buildings/house/fixtures/urn: the footprint lies outside space "room" (urn)',
    ]);
  });

  test("a round fixture on one wall must clear the adjoining wall", () => {
    const findings = bodyFindings(
      room({
        fixtures: {
          urn: {
            kind: "monument",
            in: "room",
            on: "room",
            edge: 1,
            at: 0.44,
            face: "inside",
            diameter: 0.4,
            height: 1,
          },
        },
      }),
    );
    expect(findings).toEqual([
      '/buildings/house/fixtures/urn: the footprint lies outside space "room" (urn)',
    ]);
  });

  test("a fixture wider than the recess it stands in runs into the wall", () => {
    const findings = bodyFindings(
      room({
        openings: {
          niche: {
            on: "room",
            edge: 1,
            at: 2,
            width: 0.4,
            height: 1,
            sill: 0,
            depth: 0.3,
            face: "inside",
          },
        },
        fixtures: {
          press: {
            kind: "cupboard",
            in: "room",
            on: "room",
            edge: 1,
            at: 2,
            face: "inside",
            width: 0.6,
            depth: 0.4,
            height: 1,
          },
        },
      }),
    );
    expect(findings).toEqual([
      '/buildings/house/fixtures/press: the footprint lies outside space "room" (press)',
    ]);
  });
});
