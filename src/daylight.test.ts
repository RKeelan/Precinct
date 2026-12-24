import { describe, expect, test } from "bun:test";
import type {
  BuildingEntry,
  BuildingFile,
  Opening,
  Plot,
} from "./format/building.ts";
import {
  type DaylightReport,
  daylightReport,
  formatDaylight,
} from "./daylight.ts";
import { resolved } from "./model/test-file.ts";
import { fileWith } from "./walls/test-walls.ts";

const window: Opening = {
  on: "room",
  edge: 0,
  at: 3,
  width: 1,
  height: 1.2,
  sill: 0.9,
  kind: "window.glazed",
};
const flat = { kind: "flat", top: 3 } as const;

/** A room of 6 m by 4 m, with what the test adds to it. */
function room(house: Partial<BuildingEntry> = {}, plot: Partial<Plot> = {}) {
  return fileWith(
    {
      ...house,
      spaces: {
        room: {
          level: "ground",
          outline: { rect: [0, 0, 6, 4] },
          ceiling: flat,
        },
        ...house.spaces,
      },
    },
    plot,
  );
}

/** The room with a second, 4 m wide, against its east wall. */
function rooms(house: Partial<BuildingEntry>, edges?: "open") {
  const store = {
    level: "ground",
    outline: { rect: [6, 0, 4, 4] as [number, number, number, number] },
    ceiling: flat,
  };
  return room({
    ...house,
    spaces: {
      store: edges ? { ...store, edges: [null, null, null, edges] } : store,
      ...house.spaces,
    },
  });
}

function reportOf(file: BuildingFile): DaylightReport {
  const result = resolved(file);
  if (!result.ok) throw new Error(JSON.stringify(result.findings));
  return daylightReport(result.building);
}

/** The daylight of each room, by its identifier. */
function daylightIn(file: BuildingFile) {
  return Object.fromEntries(
    reportOf(file).rooms.map((r) => [r.space, r.daylight]),
  );
}

const doorway: Opening = { on: "store", edge: 3, at: 2, width: 1, height: 2 };

describe("the daylight report", () => {
  test("finds a room lit by a window, and how far its floor reaches from it", () => {
    const { rooms: found, blocked } = reportOf(room({ openings: { window } }));
    expect(found).toEqual([
      {
        space: "room",
        daylight: "direct",
        from: [],
        farthest: expect.closeTo(Math.hypot(2.25, 3.75), 3),
      },
    ]);
    expect(blocked).toEqual([]);
  });

  test.each([
    ["window.shuttered", "direct"],
    ["window.parchment", "direct"],
    ["louvre", "direct"],
    ["grille", "direct"],
    ["gate", "direct"],
    ["loop", "direct"],
    [undefined, "direct"],
    ["door.plank", "none"],
  ] as const)("an opening filled by %s gives %s daylight", (kind, daylight) => {
    const { kind: _, ...hole } = window;
    const opening = kind === undefined ? hole : { ...hole, kind };
    expect(daylightIn(room({ openings: { opening } }))).toEqual({
      room: daylight,
    });
  });

  test("a recess gives no daylight", () => {
    const { kind: _, ...hole } = window;
    const niche: Opening = { ...hole, depth: 0.2, face: "inside" };
    expect(daylightIn(room({ openings: { niche } }))).toEqual({ room: "none" });
  });

  test("a room borrows daylight through a doorway with no door", () => {
    const { rooms: found } = reportOf(rooms({ openings: { window, doorway } }));
    expect(found.find((r) => r.space === "store")).toEqual({
      space: "store",
      daylight: "borrowed",
      from: ["room"],
    });
    const door: Opening = { ...doorway, kind: "door" };
    expect(daylightIn(rooms({ openings: { window, door } }))).toEqual({
      room: "direct",
      store: "none",
    });
  });

  test("a room does not borrow daylight from a room that borrows it", () => {
    const file = rooms({
      spaces: {
        closet: {
          level: "ground",
          outline: { rect: [10, 0, 3, 4] },
          ceiling: flat,
        },
      },
      openings: { window, doorway, inner: { ...doorway, on: "closet" } },
    });
    expect(daylightIn(file)).toEqual({
      room: "direct",
      store: "borrowed",
      closet: "none",
    });
  });

  test("rooms joined by an open edge share their daylight", () => {
    const { rooms: found } = reportOf(rooms({ openings: { window } }, "open"));
    const store = found.find((r) => r.space === "store");
    expect(store?.daylight).toBe("direct");
    expect(store?.farthest).toBeGreaterThan(6);
  });

  test("measures a vast room about as fast as a large one", () => {
    const size = 4000;
    const [report] = reportOf(
      fileWith(
        {
          spaces: {
            room: {
              level: "ground",
              outline: { rect: [0, 0, size, size] },
              ceiling: flat,
            },
          },
          openings: { window },
        },
        { outline: { rect: [-10, -10, size + 20, size + 20] } },
      ),
    ).rooms;
    expect(report?.daylight).toBe("direct");
    expect(report?.farthest).toBeGreaterThan(size);
  }, 2000);

  test("an edge open to the air gives daylight", () => {
    const file = room({
      spaces: {
        room: {
          level: "ground",
          outline: { rect: [0, 0, 6, 4] },
          ceiling: flat,
          edges: ["open", null, null, null],
        },
      },
    });
    expect(daylightIn(file)).toEqual({ room: "direct" });
  });

  test("a dormer lights the room open to its roof", () => {
    const dormer = {
      kind: "dormer" as const,
      edge: 0,
      at: 3,
      sill: 3.5,
      width: 1,
      height: 1,
    };
    const loft = (dormers: Record<string, typeof dormer>) =>
      room({
        spaces: {
          room: {
            level: "ground",
            outline: { rect: [0, 0, 6, 4] },
            ceiling: "roof",
          },
        },
        roofs: {
          roof: {
            kind: "pitched",
            over: "room",
            eaves: 3,
            slopes: [45, null, 45, null],
            dormers,
          },
        },
      });
    expect(daylightIn(loft({}))).toEqual({ room: "none" });
    expect(daylightIn(loft({ dormer }))).toEqual({ room: "direct" });
  });

  test("an oculus lights the room under it", () => {
    const chamber = (oculus?: number) =>
      room({
        spaces: {
          room: {
            level: "ground",
            outline: { circle: [0, 0, 4] },
            ceiling: {
              kind: "dome",
              springing: 3,
              top: 6,
              ...(oculus === undefined ? {} : { oculus }),
            },
          },
        },
      });
    expect(daylightIn(chamber())).toEqual({ room: "none" });
    expect(daylightIn(chamber(1))).toEqual({ room: "direct" });
  });

  test("a fixture taller than a window's sill blocks it, and a low one does not", () => {
    const cupboard = (height: number) =>
      room({
        openings: { window },
        fixtures: {
          cupboard: {
            kind: "cupboard.oak",
            in: "room",
            position: [3, 0.55],
            rotation: 90,
            width: 1.4,
            depth: 0.5,
            height,
          },
        },
      });
    const { rooms: found, blocked } = reportOf(cupboard(2.1));
    expect(found[0]?.daylight).toBe("none");
    expect(blocked).toEqual([
      {
        opening: "window",
        on: "room",
        by: [{ kind: "cupboard", id: "cupboard" }],
      },
    ]);
    expect(reportOf(cupboard(0.8)).blocked).toEqual([]);
  });

  test("a fixture in front of less than half of a window does not block it", () => {
    const file = room({
      openings: { window },
      fixtures: {
        post: {
          kind: "shelf",
          in: "room",
          position: [2.6, 0.55],
          width: 0.4,
          depth: 0.4,
          height: 2,
        },
      },
    });
    expect(reportOf(file).blocked).toEqual([]);
  });

  test("a wall close outside a window blocks it", () => {
    const against = (y: number) =>
      room(
        { openings: { window } },
        {
          walls: {
            screen: {
              path: [
                [-2, y],
                [8, y],
              ],
              construction: "masonry",
              thickness: 0.3,
              top: 3,
            },
          },
        },
      );
    expect(reportOf(against(-0.8)).blocked).toEqual([
      { opening: "window", on: "room", by: [{ kind: "masonry" }] },
    ]);
    expect(reportOf(against(-3)).blocked).toEqual([]);
  });

  test("the ground blocks a cellar's window, unless a shaft is dug outside it", () => {
    const cellar = (shafts: BuildingEntry["shafts"]) =>
      fileWith({
        levels: { cellar: -3, ground: 0 },
        spaces: {
          room: {
            level: "cellar",
            outline: { rect: [0, 0, 6, 4] },
            ceiling: { kind: "flat", top: -0.3 },
          },
        },
        openings: { window: { ...window, sill: -1.8 } },
        shafts,
      });
    expect(reportOf(cellar({})).blocked).toEqual([
      { opening: "window", on: "room", by: [{ kind: "ground" }] },
    ]);
    const area = cellar({
      area: {
        outline: { rect: [2, -1.4, 2, 1.15] },
        from: "cellar",
        to: "ground",
      },
    });
    expect(daylightIn(area)).toEqual({ room: "direct" });
  });

  test("a window onto the hollow of a roof is blocked", () => {
    const file = rooms({
      spaces: {
        room: {
          level: "ground",
          outline: { rect: [0, 0, 6, 4] },
          ceiling: { kind: "flat", top: 6 },
        },
      },
      roofs: {
        lean: {
          kind: "pitched",
          over: "store",
          eaves: 3.2,
          slopes: [null, 40, null, null],
        },
      },
      openings: { high: { ...window, edge: 1, at: 2, sill: 3.5 } },
    });
    expect(reportOf(file).blocked).toEqual([
      { opening: "high", on: "room", by: [{ kind: "roof", id: "lean" }] },
    ]);
  });
});

test("the report prints names, blockers and rooms in order of distance", () => {
  expect(
    formatDaylight({
      rooms: [
        {
          space: "hall",
          name: "Hall",
          daylight: "direct",
          from: [],
          farthest: 4,
        },
        { space: "attic", daylight: "direct", from: [], farthest: 9.26 },
        {
          space: "pantry",
          name: "Pantry",
          daylight: "borrowed",
          from: ["hall"],
        },
        { space: "cellar", daylight: "none", from: [] },
      ],
      blocked: [
        {
          opening: "light",
          on: "hall",
          by: [{ kind: "oven", id: "range" }, { kind: "masonry" }],
        },
      ],
    }),
  ).toEqual([
    "No daylight:",
    "  cellar",
    "Borrowed daylight:",
    "  Pantry (pantry), from Hall (hall)",
    "Blocked openings:",
    "  light in Hall (hall), by oven (range) and masonry",
    "Farthest from daylight:",
    "  9.3 m  attic",
    "  4.0 m  Hall (hall)",
    "2 of 4 rooms have daylight of their own, 1 borrow it and 1 have none",
  ]);
});
