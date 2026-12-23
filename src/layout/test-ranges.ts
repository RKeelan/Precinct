/** The ranges of rooms under one roof that the tests of outdoor rooms build. */

import type { Vec3 } from "../look.ts";
import { clipFace } from "./roof-geometry.ts";
import { randomOf } from "./test-coverage.ts";

export type Corner = [number, number];

/** A passage open at both ends, between a room with a ceiling and one open to the same roof. */
export function range(change: Record<string, unknown> = {}, more: object = {}) {
  return {
    version: 1,
    id: "plot",
    name: "Range",
    title: "Range",
    defaults: {
      wall: { construction: "masonry", thickness: 0.4 },
      partition: { construction: "masonry", thickness: 0.4 },
      surface: "stone",
    },
    plot: {
      outline: { rect: [0, 0, 30, 24] },
      frontage: [0],
      surface: "grass",
    },
    buildings: {
      range: {
        origin: [6, 8],
        levels: { ground: 0, upper: 3.2 },
        spaces: {
          store: {
            level: "ground",
            outline: { rect: [0, 0, 5, 6] },
            ceiling: { kind: "flat", top: 3 },
          },
          passage: {
            level: "ground",
            outline: { rect: [5, 0, 4, 6] },
            edges: ["open", null, "open", null],
            ceiling: "roof",
            ...change,
          },
          hall: {
            level: "ground",
            outline: { rect: [9, 0, 5, 6] },
            ceiling: "roof",
          },
        },
        openings: {
          door: {
            on: "store",
            edge: 3,
            at: 3,
            width: 1,
            height: 2,
            kind: "door",
            entrance: true,
          },
        },
        roofs: {
          roof: {
            kind: "pitched",
            outline: { rect: [0, 0, 14, 6] },
            eaves: 3.6,
            slopes: [40, null, 40, null],
          },
        },
        ...more,
      },
    },
  };
}

/**
 * A range of rooms in a row or a grid under one roof, with random ceilings, edges and storeys, or a
 * building that is round. `inside` gives a rectangle within each room. With `inBays`, a mass can
 * stand against an arcade, where it takes up part of the bays.
 */
export function randomRange(seed: number, { inBays = false } = {}) {
  const random = randomOf(seed * 7919 + 13);
  for (let i = 0; i < 5; i++) random();
  // Every tenth seed builds something round, and another two in ten have narrow gaps over walls.
  if (seed % 10 === 6) return randomRound(random);
  const tight = seed % 10 === 5 || seed % 10 === 9;
  // Every twentieth has tall masses against a wall that rises to a gable.
  const gabled = seed % 20 === 7;
  const pick = <T>(from: T[]) => from[Math.floor(random() * from.length)] as T;
  const wall = { construction: "masonry", thickness: 0.4 };
  const storeys = random() < 0.35;
  const massed = !storeys && random() < 0.3;
  const across = [0, pick([3, 4, 5]), pick([8, 9]), ...(massed ? [] : [13])];
  const along = random() < 0.5 ? [0, 6] : [0, pick([2.5, 3, 4]), 6];
  const eaves = storeys ? 6 : pick([3.6, 3.6, 5]);
  const pillars = {
    kind: "arcade",
    pattern: [{ count: pick([2, 3]) }],
    support: { kind: "pier", width: 0.5, depth: 0.5 },
    height: 2.4,
    wall,
  };
  const lowWall = () => ({ wall, top: pick([1, 2.6]) });
  // A third of the ranges have nothing but walls around them, some of them low.
  const walled = seed % 3 === 0;
  const edge = (outer: boolean) =>
    pick<unknown>(
      outer && walled
        ? [null, null, null, lowWall()]
        : outer
          ? ["open", "open", null, null, lowWall(), { arcade: pillars }]
          : ["open", null, null, { wall, top: 3.2 }],
    );
  const [columns, rows] = [across.length - 1, along.length - 1];
  // The edge between two rooms is chosen once and written on the first of them.
  const upright = across.map((_, i) =>
    Array.from({ length: rows }, () => edge(i === 0 || i === columns)),
  );
  const level = Array.from({ length: columns }, () =>
    along.map((_, j) => edge(j === 0 || j === rows)),
  );
  const spaces: Record<string, unknown> = {};
  const outdoors: [number, number][] = [];
  const over = storeys ? Math.floor(random() * columns) : -1;
  const isOpen = (value: unknown) =>
    value === "open" ||
    (value as { arcade?: unknown } | null)?.arcade !== undefined;
  for (let i = 0; i < columns; i++)
    for (let j = 0; j < rows; j++) {
      const [x, y] = [across[i] as number, along[j] as number];
      const [w, d] = [
        (across[i + 1] as number) - x,
        (along[j + 1] as number) - y,
      ];
      const top = i === over ? 3 : pick([2.6, 3, 3.4, eaves]);
      const kind = pick([
        ...(i === over ? [] : ["roof", "roof"]),
        "flat",
        "flat",
        "barrel",
        "groin",
        "dome",
      ]);
      const vault = {
        kind,
        springing: 1.9,
        top,
        ...(kind === "barrel" ? { axis: pick([0, 90]) } : {}),
      };
      const outer = [
        j === 0 && level[i]?.[0],
        i === columns - 1 && !massed && upright[columns]?.[j],
        j === rows - 1 && level[i]?.[rows],
        i === 0 && upright[0]?.[j],
      ];
      if (outer.some(isOpen)) outdoors.push([x + w / 2, y + d / 2]);
      spaces[`room-${i}-${j}`] = {
        level: "ground",
        outline: { rect: [x, y, w, d] },
        ceiling:
          kind === "roof" ? "roof" : kind === "flat" ? { kind, top } : vault,
        edges: [
          level[i]?.[j],
          i === columns - 1 && !massed ? upright[columns]?.[j] : null,
          j === rows - 1 ? level[i]?.[rows] : null,
          upright[i]?.[j],
        ],
      };
    }
  if (storeys) {
    const x = across[over] as number;
    spaces.upper = {
      level: "upper",
      outline: { rect: [x, 0, (across[over + 1] as number) - x, pick([3, 6])] },
      ceiling: pick(["roof", { kind: "flat", top: 5.6 }]),
    };
  }
  const base = range().buildings.range;
  const rotation = pick([0, 0, 27, 90]);
  const datum = pick([0, 0.6]);
  const masses: Record<string, unknown> = {};
  const mass = (id: string, rect: number[], top: number) => {
    const construction = "masonry";
    masses[id] = { outline: { rect }, bottom: 0, top, construction };
  };
  if (massed)
    mass(
      "end",
      [across[2] as number, 0, 13 - (across[2] as number), 6],
      pick([2.4, eaves]),
    );
  const slopes = pick([
    [40, null, 40, null],
    gabled ? [40, null, 40, null] : [40, 40, 40, 40],
    [30, null, null, null],
  ]);
  // Masses against the outer edges. One along the whole side of a room leaves the top of it open.
  for (const [i, x] of across.slice(0, -1).entries())
    for (const front of [true, false]) {
      if (random() > 0.35) continue;
      const row = level[i]?.[front ? 0 : rows] as { arcade?: unknown } | null;
      if (row?.arcade && !inBays) continue;
      const width = (across[i + 1] as number) - x;
      const whole = random() < 0.3;
      const long = whole ? width : 0.6 + 0.9 * random();
      const deep = 0.4 + 0.6 * random();
      const from = x + (width - long) * pick([0, 0.5, 0.5, random()]);
      mass(
        `${front ? "front" : "back"}-${i}`,
        [from, front ? -deep : 6, long, deep].map((v) => Number(v.toFixed(2))),
        pick(whole ? [0.6, 1, 1.8] : [0.6, 1.8, 2.8, 8]),
      );
    }
  // Some of the low walls reach the height of a ceiling, or nearly do.
  for (const low of [...upright, ...level].flat())
    if (Object.hasOwn(Object(low), "top") && random() < 0.4)
      Object.assign(low as object, {
        top: pick([2.5, 2.6, 3, 3.1, 3.4, eaves]),
      });
  // Some of the walls that rise to the roof are of another material.
  const timber = { wall: { construction: "timber-frame", thickness: 0.4 } };
  for (const [id, { edges }] of Object.entries(
    spaces as Record<string, { edges?: unknown[] }>,
  )) {
    const [i, j] = id.split("-").slice(1).map(Number);
    const outer = [j === 0, false, j === rows - 1, i === 0];
    for (const [side, value] of (edges ?? []).entries())
      if (value === null && outer[side] && random() < 0.3)
        edges?.splice(side, 1, timber);
  }
  // A mass gives way to the room within it, and can fill the space above the ceiling and the walls.
  if (!storeys && random() < 0.2) {
    const [id, { outline, ceiling }] = pick(
      Object.entries(
        spaces as Record<
          string,
          { outline: { rect: number[] }; ceiling: { top?: number } }
        >,
      ),
    );
    const top = (ceiling.top ?? 3) + pick([-0.4, 0.2, 0.4, 0.4]);
    mass(`around-${id}`, outline.rect, Number(top.toFixed(2)));
  }
  // In some of the walled ranges a room is open only through the loft beside it: over a vault that
  // stops at a low wall, or over a mass that fills the space above a ceiling.
  if (seed % 6 === 3 && !storeys) {
    const i = Math.floor(random() * (columns - 1));
    const [porch, store] = [spaces[`room-${i}-0`], spaces[`room-${i + 1}-0`]];
    const vaulted = random() < 0.5;
    const low = (top: number) => ({ wall, top });
    Object.assign(porch as object, {
      ceiling: vaulted
        ? { kind: pick(["groin", "dome"]), springing: 1.9, top: eaves }
        : { kind: "flat", top: 2.6 },
      edges: [low(vaulted ? eaves - 0.6 : 3.2), null, null, null],
    });
    Object.assign(store as object, {
      ceiling: "roof",
      edges: [null, null, null, low(vaulted ? eaves + 0.1 : 3.2)],
    });
    const id = `around-room-${i}-0`;
    delete masses[id];
    const { outline } = porch as { outline: { rect: number[] } };
    if (!vaulted) mass(id, outline.rect, 3);
  }
  if (tight) narrowGaps(spaces, random);
  if (gabled) massesAtGable(spaces, mass, random);
  const file = onPlot({
    ...base,
    origin: [16, 12],
    rotation,
    datum,
    spaces,
    openings: {},
    masses,
    roofs: {
      roof: {
        kind: "pitched",
        outline: { rect: [0, 0, 13, 6] },
        eaves,
        slopes,
      },
    },
  });
  const toPlot = placedBy(rotation, datum);
  const reach =
    Math.max(...slopes.map((slope) => slope ?? 0)) === 40 ? 2.7 : 3.6;
  return {
    file,
    view: {
      eyes: outdoors.map((p) => toPlot(p, 1.6)),
      bounds: boundsOf([0, 0, 13, 6], eaves + 2.5, toPlot),
      rays: 120,
    },
    // Room for the masses against the outer edges, and for the ridge of the roof.
    flood: {
      origin: [16, 12, datum] as Vec3,
      rotation,
      low: [-0.53, -1.31, 0.03] as Vec3,
      high: [13.6, 7.3, eaves + reach] as Vec3,
    },
    inside: Object.fromEntries(
      Object.entries(
        spaces as Record<string, { outline: { rect: number[] } }>,
      ).map(([id, { outline }]) => [id, outline.rect]),
    ),
  };
}

/** Where a building at [16, 12] puts a point of its own frame. */
function placedBy(rotation: number, datum: number) {
  const angle = (rotation * Math.PI) / 180;
  const [c, s] = [Math.cos(angle), Math.sin(angle)];
  return ([x, y]: Corner, z: number): Vec3 => [
    16 + x * c - y * s,
    12 + x * s + y * c,
    z + datum,
  ];
}

function boundsOf(
  [x, y, w, d]: [number, number, number, number],
  top: number,
  toPlot: ReturnType<typeof placedBy>,
): [Vec3, Vec3] {
  const corners = [
    [x, y],
    [x + w, y],
    [x + w, y + d],
    [x, y + d],
  ].map((p) => toPlot(p as Corner, 0));
  const [xs, ys] = [corners.map((p) => p[0]), corners.map((p) => p[1])];
  return [
    [Math.min(...xs), Math.min(...ys), 0],
    [Math.max(...xs), Math.max(...ys), top],
  ];
}

/** A plot with a building, and a hut that has the entrance every plot must have. */
export function onPlot<T extends { spaces: Record<string, unknown> }>(
  building: T,
) {
  return {
    ...range(),
    plot: {
      outline: { rect: [0, 0, 40, 34] },
      frontage: [0],
      surface: "grass",
    },
    buildings: {
      range: building,
      hut: {
        origin: [1, 1],
        levels: { ground: 0 },
        spaces: {
          "hut-room": {
            level: "ground",
            outline: { rect: [0, 0, 3, 3] },
            ceiling: { kind: "flat", top: 2.5 },
          },
        },
        openings: {
          "hut-door": {
            on: "hut-room",
            edge: 0,
            at: 1.5,
            width: 1,
            height: 2,
            kind: "door",
            entrance: true,
          },
        },
        roofs: {
          "hut-roof": {
            kind: "flat",
            outline: { rect: [0, 0, 3, 3] },
            eaves: 2.8,
          },
        },
      },
    },
  };
}

/** The gaps, in metres, that a narrow one is picked from. */
const narrow = [0.006, 0.02, 0.04];

/** Stops one wall of some of the rooms just below a ceiling. */
function narrowGaps(spaces: Record<string, unknown>, random: () => number) {
  const pick = <T>(from: T[]) => from[Math.floor(random() * from.length)] as T;
  const wall = { construction: "masonry", thickness: 0.4 };
  for (const { edges, ceiling } of Object.values(spaces) as {
    edges?: unknown[];
    ceiling: { top?: number };
  }[]) {
    const { top } = ceiling;
    const shut = (edges ?? []).flatMap((e, i) => (e === null ? [i] : []));
    if (top === undefined || shut.length === 0 || random() < 0.4) continue;
    const low = Number((top - pick(narrow)).toFixed(3));
    edges?.splice(pick(shut), 1, { wall, top: low });
  }
}

/** Shuts the rooms at the start of a range, and puts masses partway along their end wall. */
function massesAtGable(
  spaces: Record<string, unknown>,
  mass: (id: string, rect: number[], top: number) => void,
  random: () => number,
) {
  const rooms = ["room-0-0", "room-0-1"].flatMap((id) => spaces[id] ?? []);
  for (const { edges } of rooms as { edges: unknown[] }[])
    edges.splice(3, 1, null);
  for (const [i, from] of [0.3, 3.2].entries()) {
    const long = 0.6 + 0.9 * random();
    const rect = [-0.5, from + 0.8 * random(), 0.5 + 0.5 * random(), long];
    const top = 4 + 5 * random();
    mass(
      `gable-${i}`,
      rect.map((v) => Number(v.toFixed(2))),
      Number(top.toFixed(2)),
    );
  }
}

/**
 * A round room beneath a cone, a spire or a dome, or a hall with a round end beneath a flat roof.
 * Some of the walls stop just below the eaves or the ceiling.
 */
function randomRound(random: () => number) {
  const pick = <T>(from: T[]) => from[Math.floor(random() * from.length)] as T;
  const wall = { construction: "masonry", thickness: 0.4 };
  const eaves = pick([3, 3.6]);
  const rotation = pick([0, 45, 90]);
  const datum = pick([0, 0.6]);
  const ceiling = () => {
    const kind = pick(["roof", "roof", "flat", "groin", "dome"]);
    // A flat ceiling keeps out of the plane of a flat roof.
    const top = pick([2.6, kind === "flat" ? eaves - 0.2 : eaves]);
    if (kind === "roof") return kind;
    return kind === "flat" ? { kind, top } : { kind, springing: 1.5, top };
  };
  const room = (outline: object, edges: number) => {
    const over = ceiling();
    const to = typeof over === "string" ? eaves : over.top;
    const low = () => ({
      wall,
      top: Number((to - pick(narrow)).toFixed(3)),
    });
    return {
      level: "ground",
      outline,
      ceiling: over,
      edges: Array.from({ length: edges }, () =>
        random() < 0.3 ? low() : null,
      ),
    };
  };
  const radius = pick([2, 2.5, 3, 3.5]);
  const kind = pick(["cone", "spire", "dome", "flat"]);
  const round = { circle: [4, 4, radius] };
  const reach = radius * 0.6;
  const building: {
    spaces: Record<string, unknown>;
    roof: object;
    inside: Record<string, number[]>;
  } =
    kind === "flat"
      ? {
          spaces: {
            hall: room({ rect: [0, 1.5, 5, 5] }, 4),
            apse: room(
              {
                points: [
                  [5, 1.5, 2.5],
                  [5, 6.5],
                ],
              },
              2,
            ),
          },
          roof: {
            kind,
            eaves,
            outline: {
              points: [
                [0, 1.5],
                [5, 1.5, 2.5],
                [5, 6.5],
                [0, 6.5],
              ],
            },
          },
          inside: { hall: [0, 1.5, 5, 5], apse: [5, 2.5, 1.8, 3] },
        }
      : {
          spaces: { rotunda: room(round, 1) },
          roof: {
            kind,
            eaves,
            outline: round,
            rise: kind === "spire" ? 5 : pick([1, 1.5]),
          },
          inside: { rotunda: [4 - reach, 4 - reach, 2 * reach, 2 * reach] },
        };
  const { spaces, roof, inside } = building;
  const toPlot = placedBy(rotation, datum);
  return {
    file: onPlot({
      ...range().buildings.range,
      origin: [16, 12],
      rotation,
      datum,
      spaces,
      openings: {},
      roofs: { roof },
    }),
    view: {
      eyes: [] as Vec3[],
      bounds: boundsOf([0, 0, 8, 8], eaves + 2, toPlot),
      rays: 120,
    },
    flood: {
      origin: [16, 12, datum] as Vec3,
      rotation,
      low: [-0.53, -0.31, 0.03] as Vec3,
      high: [8.4, 8.4, eaves + (kind === "spire" ? 5.6 : 2.6)] as Vec3,
    },
    inside,
  };
}

/** A building of one room, or two of the same outline over one another, with walls of its own. */
export function stacked(
  points: Corner[],
  ceiling: object,
  walls: { lower: unknown[]; upper?: unknown[] },
) {
  const { upper } = walls;
  return range(
    {},
    {
      levels: { ground: 0, upper: 3.3 },
      spaces: {
        store: {
          level: "ground",
          outline: { points },
          ceiling,
          edges: walls.lower,
        },
        ...(upper && {
          over: {
            level: "upper",
            outline: { points },
            ceiling: { kind: "flat", top: 6 },
            edges: upper,
          },
        }),
      },
      openings: {
        door: {
          on: "store",
          edge: 0,
          at: 1,
          width: 0.8,
          height: 1.8,
          kind: "door",
          entrance: true,
        },
      },
      roofs: {
        roof: { kind: "flat", outline: { points }, eaves: upper ? 6.4 : 3.3 },
      },
    },
  );
}

/**
 * An L or a cross-shaped room, alone or beneath another, with random walls and a random ceiling. In
 * some, a mass fills the space round the room.
 */
export function randomCorners(seed: number) {
  const random = randomOf(seed * 7919 + 13);
  for (let i = 0; i < 5; i++) random();
  const pick = <T>(from: T[]) => from[Math.floor(random() * from.length)] as T;
  const [a, b, c] = [pick([2, 2.5]), pick([4.5, 5]), pick([7, 7.5])];
  const [d, e, f] = [pick([2, 2.5]), pick([4.5, 5]), pick([7, 7.5])];
  const points: Corner[] =
    random() < 0.5
      ? [
          [0, 0],
          [c, 0],
          [c, d],
          [b, d],
          [b, f],
          [0, f],
        ]
      : [
          [a, 0],
          [b, 0],
          [b, d],
          [c, d],
          [c, e],
          [b, e],
          [b, f],
          [a, f],
          [a, e],
          [0, e],
          [0, d],
          [a, d],
        ];
  const wall = (construction: string) => ({
    construction,
    thickness: pick([0.2, 0.3, 0.4, 0.6]),
  });
  const [below, above] = [wall("masonry"), wall("timber-frame")];
  const kind = pick(["flat", "barrel", "groin", "rib", "dome"]);
  const ceiling = {
    kind,
    top: 3,
    ...(kind === "flat" ? {} : { springing: pick([1.5, 1.9, 2.4]) }),
    ...(kind === "barrel" ? { axis: pick([0, 90]) } : {}),
  };
  const lower = points.map((_, i) =>
    i > 0 && random() < 0.15 ? { wall: below, top: 2.6 } : { wall: below },
  );
  const upper = points.map(() => ({ wall: above }));
  const file = stacked(
    points,
    ceiling,
    random() < 0.6 ? { lower, upper } : { lower },
  );
  if (random() < 0.6) return file;
  const mass = {
    construction: "masonry",
    outline: { points },
    bottom: 0,
    top: pick([2.8, 3, 3.1, 3.2]),
  };
  return range({}, { ...file.buildings.range, masses: { mass } });
}

/** A roof of one slope or more: its corners, and the pitch and eaves of each sloping edge. */
interface Slopes {
  points: Corner[];
  slopes: ({ pitch: number; eaves: number } | null)[];
  /** The edge that abuts a higher wall, if any does. */
  abuts?: number;
}

/**
 * A shut room, `tent`, with a straight-sided outline under a roof that rises from every side of it.
 * The corners are whole millimetres. An entrance is in a separate hut, and the room can have a
 * window.
 */
export function tent(
  points: Corner[],
  roof: object,
  ceiling: object | "roof",
  { thickness = 0.4, window = false } = {},
) {
  const outline = { points };
  const wall = { construction: "masonry", thickness };
  const hut = { rect: [0, 0, 3, 3] };
  const { buildings, plot, ...file } = range(
    {},
    {
      origin: [10, 12],
      spaces: {
        tent: {
          level: "ground",
          outline,
          ceiling,
          edges: points.map(() => ({ wall })),
        },
      },
      openings: window
        ? {
            light: {
              on: "tent",
              edge: 2,
              at: 1.6,
              sill: 1,
              width: 0.8,
              height: 1.2,
              kind: "window",
            },
          }
        : {},
      roofs: { roof: { ...roof, outline, eaves: 3.2 } },
    },
  );
  return {
    ...file,
    plot: { ...plot, outline: { rect: [-40, -40, 120, 120] } },
    buildings: {
      ...buildings,
      hut: {
        origin: [-20, -20],
        levels: { ground: 0 },
        spaces: {
          "hut-room": {
            level: "ground",
            outline: hut,
            ceiling: { kind: "flat", top: 2.5 },
          },
        },
        openings: {
          door: {
            on: "hut-room",
            edge: 0,
            at: 1.5,
            width: 1,
            height: 2,
            kind: "door",
            entrance: true,
          },
        },
        roofs: { cover: { kind: "flat", outline: hut, eaves: 2.8 } },
      },
    },
  };
}

/** A `tent` of three to eight sides, under a pyramid, a spire or a roof pitched on every side. */
export function randomTent(seed: number) {
  const random = randomOf(seed * 7919 + 13);
  for (let i = 0; i < 5; i++) random();
  const between = (low: number, high: number) =>
    Number((low + random() * (high - low)).toFixed(3));
  const kind = ["pyramid", "spire", "pitched"][seed % 3] as string;
  const sides = 3 + Math.floor(random() * 6);
  const [turn, radius] = [random() * 6, 2.5 + 2 * random()];
  const points = Array.from({ length: sides }, (_, i): Corner => {
    const angle = turn + (2 * Math.PI * i) / sides;
    return [
      Number((6 + radius * Math.cos(angle)).toFixed(3)),
      Number((6 + radius * Math.sin(angle)).toFixed(3)),
    ];
  });
  const roof =
    kind === "pitched"
      ? { kind, slopes: points.map(() => between(25, 60)) }
      : { kind, rise: between(1, kind === "spire" ? 13 : 8) };
  const thickness = [0.15, 0.3, 0.4][Math.floor(random() * 3)] as number;
  const tops = ["roof", "roof", { kind: "flat", top: 2.9 }] as const;
  const ceiling = tops[Math.floor(random() * 3)] as (typeof tops)[number];
  return tent(points, roof, ceiling, { thickness });
}

/**
 * A shut room under several roofs that meet along hips or valleys, some of them against a higher
 * wall. The roofs meet exactly but for the rounding of a file: corners and eaves are whole
 * millimetres, and pitches are thousandths of a degree. Some of the lines have a corner of one roof
 * partway along the edge of another.
 */
export function randomRoofs(seed: number) {
  const random = randomOf(seed * 7919 + 13);
  for (let i = 0; i < 5; i++) random();
  const pick = <T>(from: T[]) => from[Math.floor(random() * from.length)] as T;
  const between = (low: number, high: number) =>
    Number((low + random() * (high - low)).toFixed(3));
  const tan = (pitch: number) => Math.tan((pitch * Math.PI) / 180);
  const eaves = 3;
  const [width, depth] = [between(6, 11), between(5, 7)];
  const wing = random() < 0.5;
  const built = wing
    ? wingRoofs(width, depth)
    : hippedRoofs(width, depth, random() < 0.5);

  /** The roof over a rectangle as one roof for each slope. The back can be a higher wall instead. */
  function hippedRoofs(w: number, d: number, abuts: boolean) {
    const corners: Corner[] = [
      [0, 0],
      [w, 0],
      [w, d],
      [0, d],
    ];
    const pitches = corners.map(() => between(25, 65));
    const height = (i: number, [x, y]: Corner) =>
      ([y, w - x, d - y, x][i] as number) * tan(pitches[i] as number);
    const sides = abuts ? [0, 1, 3] : [0, 1, 2, 3];
    const roofs = sides.map((i): Slopes => {
      // Each slope covers the part of the plan where it is the lowest.
      const points = sides
        .filter((j) => j !== i)
        .reduce(
          (ring, j) => clip(ring, (p) => height(j, p) - height(i, p)),
          corners,
        );
      const from = points.findIndex((p) => distance(p, corners[i]) < 1e-9);
      const turned = [...points.slice(from), ...points.slice(0, from)];
      const back = turned.findIndex(
        (p, k) =>
          Math.abs(p[1] - d) < 1e-9 &&
          Math.abs((turned[(k + 1) % turned.length] as Corner)[1] - d) < 1e-9,
      );
      return {
        points: turned,
        slopes: turned.map((_, k) =>
          k === 0 ? { pitch: pitches[i] as number, eaves } : null,
        ),
        ...(abuts && back > 0 && { abuts: back }),
      };
    });
    return { roofs, outline: corners, tower: abuts };
  }

  /** The roofs of a range and of a wing that meets its front, with a valley on each side. */
  function wingRoofs(w: number, d: number) {
    const reach = between(1.5, 3);
    const [left, right] = [between(1, 2), between(w - 2, w - 1)];
    const [one, two, back] = [
      between(25, 65),
      between(25, 65),
      between(25, 65),
    ];
    const middle = (left * tan(one) + right * tan(two)) / (tan(one) + tan(two));
    const rise = (middle - left) * tan(one);
    // The ridge of the range is higher than the wing's, so the valleys end on its front slope.
    const front = between(55, 65);
    const deep = Math.max(d, 2 * (rise / tan(front)) + rise / tan(back));
    const apex: Corner = [middle, rise / tan(front)];
    const slope = (pitch: number, from = eaves) => ({ pitch, eaves: from });
    const start = (y: number) => slope(front, eaves + y * tan(front));
    const outer = (side: Corner, end: number): Slopes[] => {
      const flip = end > 0;
      const roof = (points: Corner[], slopes: Slopes["slopes"]): Slopes => ({
        points: flip ? [...points].reverse() : points,
        // Reversed, each edge joins the same corners but starts from the other.
        slopes: flip
          ? [...slopes.slice(0, -1).reverse(), slopes.at(-1) ?? null]
          : slopes,
      });
      const whole = [side, apex, [middle, deep], [end, deep]] as Corner[];
      if (random() < 0.4)
        return [
          roof(
            [[end, 0], ...whole],
            [slope(front), null, null, slope(back), null],
          ),
        ];
      // The front slope divides at a height, which leaves a corner partway along the valley.
      const t = between(0.3, 0.7);
      const part: Corner = [side[0] + t * (apex[0] - side[0]), t * apex[1]];
      return [
        roof(
          [[end, 0], side, part, [end, part[1]]],
          [slope(front), null, null, null],
        ),
        roof(
          [[end, part[1]], part, ...whole.slice(1)],
          [start(part[1]), null, null, slope(back), null],
        ),
      ];
    };
    const roofs: Slopes[] = [
      ...outer([left, 0], 0),
      ...outer([right, 0], w),
      {
        points: [[left, -reach], [right, -reach], [right, 0], apex, [left, 0]],
        slopes: [null, slope(two), null, null, slope(one)],
      },
    ];
    const outline: Corner[] = [
      [0, 0],
      [left, 0],
      [left, -reach],
      [right, -reach],
      [right, 0],
      [w, 0],
      [w, deep],
      [0, deep],
    ];
    return { roofs, outline, tower: false };
  }

  const round = (v: number) => Number(v.toFixed(3));
  const wall = { construction: "masonry", thickness: pick([0.2, 0.4]) };
  const { outline, roofs, tower } = built;
  const behind = { rect: [-2, depth, width + 4, 3] };
  const file = onPlot({
    ...range().buildings.range,
    origin: [16, 14],
    rotation: pick([0, 27, 90]),
    datum: pick([0, 0.6]),
    spaces: {
      garret: {
        level: "ground",
        outline: { points: outline.map((p) => p.map(round)) },
        ceiling: pick(["roof", "roof", { kind: "flat", top: 2.6 }]),
        edges: outline.map((_, i) => (tower && i === 2 ? null : { wall })),
      },
      ...(tower && {
        tower: { level: "ground", outline: behind, ceiling: "roof" },
      }),
    },
    openings: {},
    roofs: {
      ...Object.fromEntries(
        roofs.map(({ points, slopes, abuts }, i) => [
          `roof-${i}`,
          {
            kind: "pitched",
            outline: { points: points.map((p) => p.map(round)) },
            eaves,
            slopes: slopes.map(
              (slope) =>
                slope && {
                  pitch: round(slope.pitch),
                  eaves: round(slope.eaves),
                },
            ),
            ...(abuts !== undefined && { abutments: [abuts] }),
          },
        ]),
      ),
      ...(tower && {
        "tower-roof": { kind: "flat", outline: behind, eaves: 24 },
      }),
    },
  });
  return file;
}

function distance(a: Corner, b: Corner | undefined): number {
  return b ? Math.hypot(a[0] - b[0], a[1] - b[1]) : Infinity;
}

/** The part of a convex ring where a function of the plan is not negative. */
function clip(ring: Corner[], keep: (p: Corner) => number): Corner[] {
  return clipFace(
    ring.map(([x, y]): Vec3 => [x, y, 0]),
    ([x, y]) => keep([x, y]),
  ).map(([x, y]): Corner => [x, y]);
}

/** One of a pair of `houses`: a room with four sides, the first of them its front, under a roof. */
interface House {
  /** The third number of a corner is how far the side that starts there bulges out. */
  points: (Corner | [number, number, number])[];
  roof: object;
}

/** Houses that stand side by side, each with a door at the front, in a wide field. */
export function houses(built: Record<string, House>, rotation: number) {
  const { plot, ...file } = range();
  return {
    ...file,
    plot: { ...plot, outline: { rect: [0, 0, 80, 80] } },
    buildings: Object.fromEntries(
      Object.entries(built).map(([id, { points, roof }]) => {
        const [[ax, ay], [bx, by]] = points as [Corner, Corner];
        const outline = { points };
        const wall = { construction: "masonry", thickness: 0.4 };
        return [
          id,
          {
            origin: [40, 40],
            rotation,
            levels: { ground: 0 },
            spaces: {
              [`${id}-room`]: {
                level: "ground",
                outline,
                edges: points.map(() => ({ wall })),
                ceiling: { kind: "flat", top: 3 },
              },
            },
            openings: {
              [`${id}-door`]: {
                on: `${id}-room`,
                edge: 0,
                at: Number((Math.hypot(bx - ax, by - ay) / 2).toFixed(3)),
                width: 1,
                height: 2,
                kind: "door",
                entrance: true,
              },
            },
            roofs: { [`${id}-roof`]: { outline, eaves: 3.4, ...roof } },
          },
        ];
      }),
    ),
  };
}

/**
 * Two `houses` that share a wall, whose walls are a millimetre out of line, or whose walls are up
 * to 0.1 m apart, under roofs of their own. The back of each can bulge out.
 */
export function randomHouses(seed: number) {
  const random = randomOf(seed * 7919 + 13);
  for (let i = 0; i < 5; i++) random();
  const pick = <T>(from: T[]) => from[Math.floor(random() * from.length)] as T;
  const between = (low: number, high: number) =>
    Number((low + random() * (high - low)).toFixed(3));
  const depth = between(3.5, 5);
  const [front, back] = [between(-1, 1), between(-1, 1)];
  const gap = pick([0, 0, 0.001, between(0.41, 0.5)]);
  const apart = (x: number) => Number((x - gap).toFixed(3));
  // Only a straight side slopes, and the walls under a sloping roof with a curved side have no level top.
  const bulge = seed % 2 === 0 ? () => between(0.1, 0.8) : () => 0;
  const roof = () =>
    pick([
      { kind: "flat" },
      { kind: "flat", eaves: between(3.2, 4.2) },
      seed % 2 === 0
        ? { kind: "flat" }
        : {
            kind: "pitched",
            eaves: pick([3.4, between(3.2, 4.2)]),
            slopes: pick([
              [between(25, 50), null, between(25, 50), null],
              [null, between(25, 50), null, between(25, 50)],
            ]),
          },
    ]);
  return houses(
    {
      east: {
        points: [
          [front, 0],
          [between(5, 8), between(-1, 1)],
          [between(5, 8), depth + between(-1, 1), bulge()],
          [back, depth],
        ],
        roof: roof(),
      },
      west: {
        points: [
          [between(-8, -5), between(-1, 1)],
          [apart(front), 0],
          [apart(back), depth, bulge()],
          [between(-8, -5), depth + between(-1, 1)],
        ],
        roof: roof(),
      },
    },
    pick([0, Math.floor(random() * 360)]),
  );
}
