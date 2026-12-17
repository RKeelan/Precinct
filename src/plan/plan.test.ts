import { describe, expect, test } from "bun:test";
import church from "../../examples/parish-church.building.json";
import house from "../../examples/house.building.json";
import { parseBuilding } from "../format/parse.ts";
import { resolve } from "../model/resolve.ts";
import { bulgedArc } from "../model/edges.ts";
import { CUT, drawPlans, type LevelPlan, View } from "./index.ts";

function plansOf(json: unknown): LevelPlan[] {
  const parsed = parseBuilding(json);
  if (!parsed.ok) throw new Error("the example does not parse");
  const resolved = resolve(parsed.file);
  if (!resolved.ok) throw new Error("the example does not resolve");
  return drawPlans(resolved.building);
}

function planOf(plans: LevelPlan[], holder: string, level: string): string {
  const plan = plans.find((p) => p.holder === holder && p.level === level);
  if (plan === undefined) throw new Error(`no plan of ${holder} ${level}`);
  return plan.svg;
}

/** The points of the wall path's subpaths, each a list of [x, y]. */
function wallOutlines(svg: string): number[][][] {
  const d = svg.match(/<path d="([^"]*)" fill="#333"/)?.[1] ?? "";
  return d
    .split("M ")
    .filter((part) => part.trim() !== "")
    .map((part) =>
      [...part.matchAll(/(-?[\d.]+),(-?[\d.]+)/g)].map((m) => [
        Number(m[1]),
        Number(m[2]),
      ]),
    );
}

describe("drawPlans", () => {
  const housePlans = plansOf(house);

  test("draws every level of the house's plot and building, cut above its height", () => {
    expect(housePlans.map((p) => [p.holder, p.level, p.cut])).toEqual([
      ["town-house", "street", CUT],
      ["house", "basement", -2.3 + CUT],
      ["house", "ground", 0.2 + CUT],
      ["house", "first", 3.0 + CUT],
      ["house", "eaves", 5.4 + CUT],
    ]);
    for (const { svg } of housePlans) {
      expect(svg).toStartWith("<svg xmlns=");
      expect(svg.trimEnd()).toEndWith("</svg>");
    }
  });

  test("names the spaces a level's section passes through", () => {
    const ground = planOf(housePlans, "house", "ground");
    for (const name of ["hall", "kitchen", "yard"]) {
      expect(ground).toContain(`>${name}</text>`);
    }
    expect(ground).not.toContain(">cellar</text>");
    expect(planOf(housePlans, "house", "basement")).toContain(">cellar</text>");
  });

  test("marks the entrance, doors and windows the section passes through", () => {
    const ground = planOf(housePlans, "house", "ground");
    expect(ground.match(/stroke="#c0392b"/g)).toHaveLength(1);
    expect(ground).toContain('stroke="#9a6b3f" stroke-width="3"');
    expect(ground).toContain('stroke="#2471a3"');
    // The first floor has windows and an inner door, and no entrance.
    expect(planOf(housePlans, "house", "first")).not.toContain("#c0392b");
  });

  test("draws a flight on the levels it serves and not on others", () => {
    const tread = 'stroke="#9a6b3f" stroke-width="0.8"';
    expect(planOf(housePlans, "house", "basement")).toContain(tread);
    expect(planOf(housePlans, "house", "ground")).toContain(tread);
    expect(planOf(housePlans, "house", "first")).toContain(tread);
    expect(planOf(housePlans, "house", "eaves")).not.toContain(tread);
  });

  test("draws a wall only where it stands at the section's height", () => {
    // Under the gables only the middle of the front and back walls stands at the eaves' section,
    // so no wall there reaches the plot's sides as the walls of the ground floor do.
    const width = (svg: string) => {
      const xs = wallOutlines(svg).flatMap((o) => o.map((p) => p[0] ?? 0));
      return Math.max(...xs) - Math.min(...xs);
    };
    const ground = width(planOf(housePlans, "house", "ground"));
    const eaves = width(planOf(housePlans, "house", "eaves"));
    expect(eaves).toBeGreaterThan(0);
    expect(eaves).toBeLessThan(ground - 40);
  });

  test("draws the church, which the layout does not build yet", () => {
    const plans = plansOf(church);
    const floor = planOf(plans, "church", "floor");
    for (const name of ["nave", "choir", "north-aisle", "south-aisle"]) {
      expect(floor).toContain(`>${name}</text>`);
    }
    // The arcades' bays are gaps between the piers.
    expect(floor.match(/class="bay"/g)).toHaveLength(8);
    // The stair turret's mass, and the newel stair within it.
    expect(floor).toContain('fill="#666"');
    expect(floor).toContain("<circle");
  });
});

/** A file of one building with a hall, and what `extra` adds to the building. */
function hallFile(extra: Record<string, unknown>, name = "Hall"): unknown {
  return {
    version: 1,
    id: "probe",
    name,
    types: {
      walls: {
        thick: { construction: "masonry.ashlar", thickness: 0.8 },
      },
    },
    defaults: { wall: "thick", surface: "stone.flags" },
    plot: {
      outline: { rect: [0, 0, 12, 12] },
      frontage: [0],
      surface: "grass",
      levels: { ground: 0 },
    },
    buildings: {
      b: {
        origin: [6, 6],
        levels: { floor: 0 },
        roofs: {
          r: { kind: "flat", outline: { rect: [-4, -4, 8, 8] }, eaves: 3.5 },
        },
        ...extra,
      },
    },
  };
}

describe("View", () => {
  test("draws an arc that turns clockwise on the page with SVG's sweep-flag 1", () => {
    const view = new View([0, 0], [10, 10]);
    // From [0, 0] to [2, 0], bulging to +y: over the top, so clockwise as seen on the page.
    expect(view.path([bulgedArc([0, 0], [2, 0], -0.5)], false)).toContain(
      "A 50,50 0 0,1",
    );
    expect(view.path([bulgedArc([0, 0], [2, 0], 0.5)], false)).toContain(
      "A 50,50 0 0,0",
    );
  });
});

describe("drawPlans in particular cases", () => {
  test("follows a curved wall across the gap of an opening in it", () => {
    const [plan] = plansOf(
      hallFile({
        spaces: {
          tower: {
            level: "floor",
            outline: { circle: [0, 0, 2.5] },
            ceiling: { kind: "flat", top: 3 },
          },
        },
        openings: {
          door: {
            on: "tower",
            edge: 0,
            at: 3,
            width: 1.6,
            height: 2,
            kind: "door",
            entrance: true,
          },
        },
      }),
    ).filter((p) => p.holder === "b");
    const gap = plan?.svg.match(/<path class="opening" d="([^"]*)"/)?.[1];
    // Two curved faces of 16 pieces each, rather than a quadrilateral.
    expect(gap?.match(/L /g)?.length).toBeGreaterThan(20);
  });

  test("draws a space within a wall over the wall, and leaves out characters XML does not allow", () => {
    const [plan] = plansOf(
      hallFile(
        {
          spaces: {
            hall: {
              level: "floor",
              outline: { rect: [-3, -3, 6, 6] },
              ceiling: { kind: "flat", top: 3 },
            },
            passage: {
              level: "floor",
              outline: { rect: [-2, -3.3, 2, 0.6] },
              edges: "open",
              inWall: true,
              ceiling: { kind: "flat", top: 2.2 },
            },
          },
          openings: {
            door: {
              on: "hall",
              edge: 1,
              at: 3,
              width: 0.9,
              height: 2,
              kind: "door",
              entrance: true,
            },
          },
        },
        "Hall \u0001",
      ),
    ).filter((p) => p.holder === "b");
    const svg = plan?.svg ?? "";
    expect(svg.indexOf('fill="#333"')).toBeGreaterThan(0);
    const passage = svg.lastIndexOf('fill="#fff" stroke="#999"');
    expect(passage).toBeGreaterThan(svg.indexOf('fill="#333"'));
    expect(svg).not.toContain("\u0001");
  });
});
