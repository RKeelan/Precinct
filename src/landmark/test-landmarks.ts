/** Building files for the landmark tests, each with one of the shapes the placement record handles. */

import type { BuildingFile, Outline, Space } from "../format/building.ts";
import type { ExteriorPair, Look } from "../look.ts";
import { parseBuilding } from "../format/parse.ts";
import { buildExteriors } from "../layout/exterior.ts";
import plain from "../looks/plain/index.ts";
import { resolve } from "../model/resolve.ts";
import type { BuildingModel } from "../model/types.ts";

const defaults: Pick<BuildingFile, "version" | "id" | "types" | "defaults"> = {
  version: 1,
  id: "test",
  types: {
    walls: {
      stone: { construction: "masonry", thickness: 0.5 },
      thin: { construction: "masonry", thickness: 0.4 },
    },
  },
  defaults: { wall: "stone", surface: "stone" },
};

/** A hall turned a quarter and raised 0.4 m, with a wing whose floor is 0.5 m above the hall's. */
export const turned: BuildingFile = {
  ...defaults,
  plot: { outline: { rect: [0, 0, 40, 40] }, frontage: [1], surface: "grass" },
  buildings: {
    house: {
      origin: [20, 5],
      rotation: 90,
      datum: 0.4,
      levels: { ground: 0 },
      spaces: {
        hall: {
          level: "ground",
          outline: { rect: [0, 0, 8, 5] },
          edges: "stone",
          ceiling: { kind: "flat", top: 2.8 },
        },
      },
      masses: {
        plinth: {
          outline: { rect: [-0.25, -0.25, 8.5, 5.5] },
          bottom: -0.4,
          top: 0,
          construction: "masonry",
        },
        footing: {
          outline: { rect: [-0.25, 5.25, 3.5, 3] },
          bottom: -0.4,
          top: 0.5,
          construction: "masonry",
        },
      },
      openings: {
        door: {
          on: "hall",
          edge: 0,
          at: 5,
          width: 1,
          height: 2,
          kind: "door",
          entrance: true,
        },
      },
      roofs: {
        roof: {
          kind: "pitched",
          over: "hall",
          eaves: 3,
          slopes: [45, null, 45, null],
        },
      },
      wings: {
        annexe: {
          origin: [0, 5],
          levels: { stage: 0.5 },
          spaces: {
            store: {
              level: "stage",
              outline: { rect: [0, 0, 3, 3] },
              edges: [null, "stone", "stone", "stone"],
              ceiling: { kind: "flat", top: 2.1 },
            },
          },
          roofs: { cap: { kind: "flat", over: "store", eaves: 2.4 } },
        },
      },
    },
  },
};

const room = (rect: [number, number, number, number]): Space => ({
  level: "ground",
  outline: { rect },
  edges: "thin",
  ceiling: { kind: "flat", top: 3 },
});

/** Four rooms round an open court, behind a plot wall with one gate. */
export const quadrangle: BuildingFile = {
  ...defaults,
  plot: {
    outline: { rect: [0, 0, 20, 20] },
    frontage: [0],
    surface: "gravel",
    walls: {
      front: {
        path: [
          [0, 0.25],
          [20, 0.25],
        ],
        construction: "masonry",
        thickness: 0.5,
        top: 2,
      },
    },
    openings: {
      gate: {
        on: "front",
        edge: 0,
        at: 6,
        width: 2,
        height: 2,
        kind: "gate",
        face: "right",
        entrance: true,
      },
    },
  },
  buildings: {
    quad: {
      origin: [4, 5],
      levels: { ground: 0 },
      spaces: {
        south: room([0, 0, 12, 4]),
        west: room([0, 4, 4, 4]),
        east: room([8, 4, 4, 4]),
        north: room([0, 8, 12, 4]),
        court: {
          level: "ground",
          outline: { rect: [4, 4, 4, 4] },
          ceiling: "none",
          surface: "grass",
        },
      },
      openings: {
        door: {
          on: "south",
          edge: 0,
          at: 6,
          width: 1,
          height: 2,
          kind: "door",
          entrance: true,
        },
      },
      roofs: {
        "south-roof": { kind: "flat", over: "south", eaves: 3.4 },
        "west-roof": { kind: "flat", over: "west", eaves: 3.4 },
        "east-roof": { kind: "flat", over: "east", eaves: 3.4 },
        "north-roof": { kind: "flat", over: "north", eaves: 5 },
      },
    },
  },
};

/** The regions that divide the quadrangle, from one corner of its court to the opposite one. */
export const quadrangleMembers: Record<string, { region: [number, number][] }> =
  {
    front: {
      region: [
        [0, 1],
        [17, 1],
        [17, 9],
        [12, 9],
        [8, 13],
        [0, 13],
      ],
    },
    back: {
      region: [
        [0, 18],
        [0, 13],
        [8, 13],
        [12, 9],
        [17, 9],
        [17, 18],
      ],
    },
  };

/** A room 4 m deep, entered from the back, with a porch in front that is open along its front edge. */
export const porch = (
  width: number,
  depth: number,
  rotation = 0,
): BuildingFile => ({
  ...defaults,
  defaults: { wall: "thin", partition: "thin", surface: "stone" },
  plot: { outline: { rect: [0, 0, 20, 20] }, frontage: [0], surface: "grass" },
  buildings: {
    house: {
      origin: [8, 6.3],
      rotation,
      levels: { ground: 0 },
      spaces: {
        porch: {
          level: "ground",
          outline: { rect: [0, 0, width, depth] },
          ceiling: { kind: "flat", top: 3 },
          edges: ["open", null, null, null],
        },
        room: {
          level: "ground",
          outline: { rect: [0, depth, width, 4] },
          ceiling: { kind: "flat", top: 3 },
        },
      },
      openings: {
        door: {
          on: "room",
          edge: 2,
          at: width / 2,
          width: 1,
          height: 2,
          kind: "door",
          entrance: true,
        },
      },
      roofs: {
        roof: {
          kind: "flat",
          outline: { rect: [0, 0, width, depth + 4] },
          eaves: 3.4,
        },
      },
    },
  },
});

/** A round tower on grass, reached by a gate in the plot's wall. */
export const roundTower: BuildingFile = {
  ...defaults,
  plot: {
    outline: { rect: [0, 0, 20, 20] },
    frontage: [0],
    surface: "grass",
    walls: quadrangle.plot.walls,
    openings: quadrangle.plot.openings,
  },
  buildings: {
    tower: {
      origin: [10, 11],
      levels: { ground: 0 },
      spaces: {
        chamber: {
          level: "ground",
          outline: { circle: [0, 0, 4] },
          edges: "stone",
          ceiling: { kind: "flat", top: 4 },
        },
      },
      roofs: { cone: { kind: "cone", over: "chamber", eaves: 5, rise: 4 } },
    },
  },
} as BuildingFile;

/** A solid causeway 4 m wide and 2 m high across a plot of water, with a gate at one end. */
export const causeway: BuildingFile = {
  ...defaults,
  plot: { outline: { rect: [0, 0, 20, 10] }, frontage: [0], surface: "water" },
  buildings: {
    bridge: {
      origin: [0, 0],
      levels: {
        deck: { height: 2, solid: true, construction: "masonry" },
      },
      spaces: {
        deck: {
          level: "deck",
          outline: { rect: [0, 3, 20, 4] },
          edges: "open",
          ceiling: "none",
          surface: "stone",
        },
      },
    },
  },
};

/** An inn with a coach passage 4 m wide through it, from the edge `front` states to a wall. */
export const inn = ({
  front,
  upper,
  thickness,
  rotation,
  datum,
}: {
  front: "open" | "arcade";
  /** Whether a room stands over the passage. */
  upper: boolean;
  thickness: number;
  rotation: number;
  datum: number;
}): BuildingFile => {
  const wall = { construction: "masonry" as const, thickness };
  const arcade = {
    arcade: {
      kind: "arcade",
      pattern: [4],
      support: { kind: "pier", width: 0.5, depth: 0.3 },
      height: 2.4,
      wall,
    },
  };
  return {
    ...defaults,
    defaults: { wall, surface: "stone" },
    plot: {
      outline: { rect: [-30, -30, 60, 60] },
      frontage: [0],
      surface: "grass",
    },
    buildings: {
      inn: {
        origin: [2, 3],
        rotation,
        datum,
        levels: { ground: 0, first: 3.4 },
        spaces: {
          passage: {
            level: "ground",
            outline: { rect: [0, 0, 4, 6] },
            edges: [
              front === "open" ? "open" : arcade,
              { wall },
              { wall },
              { wall },
            ],
            ceiling: { kind: "flat", top: 3 },
          } as unknown as Space,
          ...(upper
            ? {
                chamber: {
                  level: "first",
                  outline: { rect: [0, 0, 4, 6] },
                  ceiling: { kind: "flat", top: 6 },
                } as Space,
              }
            : {}),
        },
        ...(datum > 0
          ? {
              masses: {
                plinth: {
                  outline: { rect: [0, 0, 4, 6] },
                  bottom: -datum,
                  top: 0,
                  construction: "masonry",
                },
              },
            }
          : {}),
        roofs: {
          roof: { kind: "flat", over: "passage", eaves: upper ? 6.4 : 3.4 },
        },
      },
    },
  };
};

/** Walls of one height round a rectangle, less an edge that a neighbour's wall stands on. */
const walled = (top: number, shared?: number): Space["edges"] =>
  [0, 1, 2, 3].map((i) =>
    i === shared ? null : { wall: "stone", top },
  ) as Space["edges"];

/**
 * Two rooms that share the wall from x = 9.75 to 10.25, the west one 3.4 m high and the east one 8 m.
 * Each has its own roof, or neither has.
 */
export const stepped = (roofed = true): BuildingFile => ({
  ...defaults,
  plot: { outline: { rect: [0, 0, 20, 20] }, frontage: [0], surface: "grass" },
  buildings: {
    pair: {
      origin: [0, 0],
      levels: { ground: 0 },
      spaces: {
        low: {
          level: "ground",
          outline: { rect: [4, 5, 6, 6] },
          edges: roofed ? "stone" : walled(3.3, 1),
          ceiling: { kind: "flat", top: 3 },
        },
        tall: {
          level: "ground",
          outline: { rect: [10, 5, 6, 6] },
          edges: roofed ? "stone" : walled(8),
          ceiling: { kind: "flat", top: 7.5 },
        },
      },
      openings: Object.fromEntries(
        ["low", "tall"].map((on) => [
          `${on}-door`,
          {
            on,
            edge: 0,
            at: 3,
            width: 1,
            height: 2,
            kind: "door",
            entrance: true,
          },
        ]),
      ),
      ...(roofed
        ? {
            roofs: {
              "low-roof": { kind: "flat", over: "low", eaves: 3.4 },
              "tall-roof": { kind: "flat", over: "tall", eaves: 8 },
            },
          }
        : {}),
    },
  },
});

/** The two rooms as members, divided at a distance across the plot. */
export const cutAt = (x: number) => ({
  members: {
    low: {
      floors: ["low"],
      region: [
        [0, 0],
        [x, 0],
        [x, 20],
        [0, 20],
      ] as [number, number][],
    },
    tall: {
      floors: ["tall"],
      region: [
        [x, 0],
        [20, 0],
        [20, 20],
        [x, 20],
      ] as [number, number][],
    },
  },
});

/** The causeway with its deck in several pieces, each an outline and a height. */
export const decked =
  (...pieces: [outline: Outline, height: number][]) =>
  (file: BuildingFile): void => {
    const bridge = file.buildings?.bridge;
    if (bridge === undefined) return;
    bridge.levels = {};
    bridge.spaces = {};
    pieces.forEach(([outline, height], i) => {
      const id = `deck-${i}`;
      (bridge.levels as Record<string, unknown>)[id] = {
        height,
        solid: true,
        construction: "masonry",
      };
      (bridge.spaces as Record<string, Space>)[id] = {
        level: id,
        outline,
        edges: "open",
        ceiling: "none",
        surface: "stone",
      };
    });
  };

export function modelOf(
  file: BuildingFile,
  change: (file: BuildingFile) => void = () => {},
): BuildingModel {
  const copy = structuredClone(file);
  change(copy);
  const parsed = parseBuilding(copy);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.findings));
  const result = resolve(parsed.file);
  if (!result.ok) throw new Error(JSON.stringify(result.findings));
  return result.building;
}

/** The plain look, with water that the reduced exterior allows. */
const look: Look = {
  ...plain,
  materials: { ...plain.materials, water: { colour: [0.2, 0.3, 0.4] } },
};

export function drawn(
  file: BuildingFile,
  change?: (file: BuildingFile) => void,
): [BuildingModel, ExteriorPair] {
  const model = modelOf(file, change);
  return [model, buildExteriors(model, look)];
}
