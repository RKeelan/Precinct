import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "bun:test";
import church from "../../examples/parish-church.building.json";
import house from "../../examples/house.building.json";
import { layoutOf } from "../bodies/derive.ts";
import { placeAll } from "../bodies/opening-checks.ts";
import { checkBuilding } from "../check.ts";
import { parseBuilding } from "../format/parse.ts";
import { boundaryStations } from "../layout/arrangement.ts";
import { contextOf } from "../layout/context.ts";
import {
  type HoleFrame,
  holeFrame,
  holePoint,
  revealsOf,
} from "../layout/holes.ts";
import { ordinaryShellCases } from "../layout/test-shell-baselines.ts";
import { openingFillingKind } from "../model/holders.ts";
import { resolve } from "../model/resolve.ts";
import { bulgedArc } from "../model/edges.ts";
import { edgeToPlot } from "../model/frames.ts";
import { add, dot, scale, sub, type Point } from "../model/vector.ts";
import { boxOf } from "../walls/box.ts";
import { deriveWalls } from "../walls/derive.ts";
import sunkenRoom from "../test-fixtures/sunken-room.building.json";
import { CUT, drawPlans, type LevelPlan, View } from "./index.ts";

function buildingOf(json: unknown) {
  const parsed = parseBuilding(json);
  if (!parsed.ok) throw new Error("the example does not parse");
  const resolved = resolve(parsed.file);
  if (!resolved.ok) throw new Error(JSON.stringify(resolved.findings));
  return resolved.building;
}

function plansOf(json: unknown): LevelPlan[] {
  return drawPlans(buildingOf(json));
}

function planOf(plans: LevelPlan[], holder: string, level: string): string {
  const plan = plans.find((p) => p.holder === holder && p.level === level);
  if (plan === undefined) throw new Error(`no plan of ${holder} ${level}`);
  return plan.svg;
}

/** Decode the predefined XML entities in title text in a single pass. */
function titleText(text: string): string {
  const entities: Record<string, string> = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
  };
  return text.replace(
    /&(amp|lt|gt|quot|apos);/g,
    (_, entity: string) => entities[entity] as string,
  );
}

const FILLING =
  /<path class="filling" d="M (-?[\d.]+),(-?[\d.]+) L (-?[\d.]+),(-?[\d.]+)"/;
const LOCK =
  /<g class="lock" transform="translate\((-?[\d.]+) (-?[\d.]+)\) [^>]*><title>Locked: ([^<]*)<\/title>/;

const GAP_PATH = /^ d="([^"]*)"/;
const SVG_POINT = /(-?[\d.]+),(-?[\d.]+)/g;

/** The horizontal interval of a profile at a height, with the head excluded by default. */
function intervalAt(profile: Point[], height: number, boundary = false): Point {
  const xs = profile.flatMap(([x, z], i) => {
    const [u, v] = profile[(i + 1) % profile.length] as Point;
    if (height < Math.min(z, v) || height > Math.max(z, v)) return [];
    if (boundary && v === z) return [x, u];
    if (height === Math.max(z, v) && !boundary) return [];
    return v === z ? [] : [x + ((height - z) / (v - z)) * (u - x)];
  });
  return [Math.min(...xs), Math.max(...xs)];
}

/** Independently interpolate a profile across the builder's triangulated reveal. */
function profileAt(frame: HoleFrame, y: number): Point[] {
  const { front, filling, back, inset, depth } = frame;
  if (back === undefined) return front;
  const [from, to, t] =
    y < inset
      ? [front, filling, y / inset]
      : y === depth
        ? [back, back, 0]
        : [filling, back, (y - inset) / (depth - inset)];
  return from.flatMap((p, i) => {
    const q = to[i] as Point;
    const next = to[(i + 1) % to.length] as Point;
    return [
      add(scale(p, 1 - t), scale(q, t)),
      add(scale(p, 1 - t), scale(next, t)),
    ];
  });
}

const GAP_TOLERANCE = 0.007; // Metres, allowing for SVG rounding and curved wall facets.

function checkGap(
  gap: string,
  frame: HoleFrame,
  height: number,
  pageOrigin: Point,
) {
  const { placed, origin, x, y, depth } = frame;
  const chordOrigin: Point = [origin[0], origin[1]];
  for (const points of gapRings(gap, pageOrigin)) {
    for (const [i, p] of points.entries()) {
      const q = points[(i + 1) % points.length] as Point;
      for (const sample of [p, scale(add(p, q), 0.5)]) {
        const local = sub(sample, chordOrigin);
        const along = dot(local, x);
        const across = dot(local, y);
        if (placed.stretch.edge.shape === "segment") {
          expect(across).toBeGreaterThanOrEqual(-GAP_TOLERANCE);
        }
        if (placed.stretch.edge.shape === "segment" || !frame.through) {
          expect(across).toBeLessThanOrEqual(depth + GAP_TOLERANCE);
        }
        const profiles = [-1, 0, 1].map((shift) =>
          profileAt(
            frame,
            Math.max(0, Math.min(depth, across + shift * GAP_TOLERANCE)),
          ),
        );
        const intervals = profiles.map((profile) =>
          intervalAt(profile, height, true),
        );
        expect(along).toBeGreaterThanOrEqual(
          Math.min(...intervals.map(([a]) => a)) - GAP_TOLERANCE,
        );
        expect(along).toBeLessThanOrEqual(
          Math.max(...intervals.map(([, b]) => b)) + GAP_TOLERANCE,
        );
      }
    }
  }
}

function gapRings(gap: string, [x, y]: Point): Point[][] {
  const outline = gap.match(GAP_PATH)?.[1];
  expect(outline).toBeTruthy();
  return (outline ?? "")
    .split("Z")
    .filter((part) => part.trim())
    .map((path) =>
      [...path.matchAll(SVG_POINT)].map((m): Point => [
        (Number(m[1]) - x) / 40,
        (y - Number(m[2])) / 40,
      ]),
    );
}

function checkOpeningSections(json: unknown) {
  const model = buildingOf(json);
  const { layout } = layoutOf(model, deriveWalls(model).walls, () => {});
  const placed = placeAll(layout);
  const context = contextOf(model, "full");
  const frames = placed.map((p) => holeFrame(context, p));
  const { min, max } = boxOf(
    model.plot.outline.edges.map((edge) => edgeToPlot(model.plot.frame, edge)),
  );
  const view = new View(min, max);
  const plans = drawPlans(model);
  for (const { cut, svg } of plans) {
    const gaps = svg.split('<path class="opening"').slice(1);
    const cutOpenings = frames.filter((frame) =>
      revealsOf(frame).some((reveal) => {
        if (reveal === undefined || reveal.fromY === reveal.toY) return false;
        const heights = [...reveal.from, ...reveal.to].map((p) => p[1]);
        const height = cut - frame.origin[2];
        return Math.min(...heights) <= height && height < Math.max(...heights);
      }),
    );
    expect(gaps).toHaveLength(cutOpenings.length);
    let locks = 0;
    for (const [i, frame] of cutOpenings.entries()) {
      const { opening, sill } = frame.placed;
      const gap = gaps[i] as string;
      const filling = gap.match(FILLING);
      const lock = gap.match(LOCK);
      const height = cut - sill;
      checkGap(gap, frame, height, view.point([0, 0]));
      const [from, to] = intervalAt(frame.filling, height);
      const cutsFilling =
        openingFillingKind(opening) !== undefined && from < to;
      if (!cutsFilling) {
        expect(gap).not.toContain('class="filling"');
        expect(lock).toBeNull();
        continue;
      }
      expect(filling).not.toBeNull();
      const [x1, y1, x2, y2] = filling?.slice(1).map(Number) ?? [];
      const ends = [from, to].map((x) => {
        const [u, v] = holePoint(frame, [x, height], frame.inset);
        return view.point([u, v]);
      });
      for (const [x, y] of [
        [x1, y1],
        [x2, y2],
      ]) {
        const distance = Math.min(
          ...ends.map(([u, v]) => Math.hypot(Number(x) - u, Number(y) - v)),
        );
        expect(distance).toBeLessThan(0.15);
      }
      if (opening.lock) {
        locks++;
        expect(lock).not.toBeNull();
        expect(titleText(lock?.[3] ?? "")).toBe(opening.name ?? opening.id);
        expect(
          Math.abs(Number(lock?.[1]) - (Number(x1) + Number(x2)) / 2),
        ).toBeLessThan(0.11);
        expect(
          Math.abs(Number(lock?.[2]) - (Number(y1) + Number(y2)) / 2),
        ).toBeLessThan(0.11);
      } else {
        expect(lock).toBeNull();
      }
    }
    expect(svg.match(/class="lock"/g) ?? []).toHaveLength(locks);
  }
  return plans;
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

const shellCases = await ordinaryShellCases();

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

  const examples = fileURLToPath(new URL("../../examples/", import.meta.url));
  for (const file of new Bun.Glob("**/*.building.json").scanSync(examples)) {
    test(`sections every opening in ${file}`, async () => {
      checkOpeningSections(await Bun.file(join(examples, file)).json());
    });
  }

  test("compares decoded lock titles with resolved opening names", () => {
    const named = structuredClone(house);
    Object.assign(named.buildings.house.openings["front-door"], {
      name: 'Hall & yard <"west"> &amp;',
    });
    const ground = planOf(checkOpeningSections(named), "house", "ground");
    expect(ground).toContain(
      "Locked: Hall &amp; yard &lt;&quot;west&quot;&gt; &amp;amp;</title>",
    );
  });

  const fixtures = new Set(
    shellCases.map(([, input]) => JSON.stringify(input)),
  );
  test.each([...fixtures].map((file, i) => [i + 1, file] as const))(
    "sections every opening in ordinary shell fixture %i",
    (_, file) => {
      checkOpeningSections(JSON.parse(file));
    },
  );

  test("sections every opening in the sunken room fixture", () => {
    checkOpeningSections(sunkenRoom);
  });

  test("centres the padlock on the entrance's filling within the jambs", () => {
    const ground = planOf(housePlans, "house", "ground");
    const match = ground.match(
      /<path class="filling" d="M ([\d.]+),([\d.]+) L ([\d.]+),([\d.]+)" fill="none" stroke="#c0392b"[^>]*>\s*<g class="lock" transform="translate\(([\d.]+) ([\d.]+)\) scale\(([\d.]+)\)"><title>Locked: front-door<\/title>/,
    );
    expect(match).not.toBeNull();
    const [x1, y1, x2, y2, x, y, width] = match?.slice(1).map(Number) ?? [];
    expect(x).toBeCloseTo((Number(x1) + Number(x2)) / 2, 1);
    expect(y).toBe(y1);
    expect(y).toBe(y2);
    expect(width).toBeGreaterThan(0);
    expect(width).toBeLessThan(Math.abs(Number(x2) - Number(x1)));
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

  test("puts the church's west portal on the back face when only its front is specified", () => {
    const floor = planOf(plansOf(church), "church", "floor");
    const portal = floor
      .split('<path class="opening"')
      .find((gap) => gap.includes("<title>Locked: west-portal</title>"));
    // The front face is at x = 444 and the 1 m wall ends at x = 484.
    expect(portal?.match(FILLING)?.slice(1).map(Number)).toEqual([
      484, 704, 484, 776,
    ]);
    expect(portal?.match(LOCK)?.slice(1, 3).map(Number)).toEqual([484, 740]);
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

describe("holeFrame on an open edge with masonry behind it", () => {
  test.each([
    ["inside", 3, 2.75, 2.2, "outside"],
    ["outside", 2.2, 2.45, 3, "inside"],
  ] as const)(
    "positions the %s front, filling and back",
    (face, front, filling, back, backMark) => {
      const context = contextOf(
        buildingOf(
          hallFile({
            spaces: {
              hall: {
                level: "floor",
                outline: { rect: [-3, -3, 6, 6] },
                ceiling: { kind: "flat", top: 3 },
                edges: ["open", "thick", "thick", "thick"],
              },
            },
            masses: {
              block: {
                outline: { rect: [-3, -3.8, 6, 0.8] },
                bottom: 0,
                top: 3,
              },
            },
            openings: {
              door: {
                on: "hall",
                edge: 0,
                at: 3,
                width: 0.9,
                height: 2,
                face,
                inset: 0.25,
                kind: "door",
              },
            },
          }),
        ),
        "full",
      );
      const [placed] = context.placed;
      if (placed === undefined)
        throw new Error("the door did not reach the builder");
      expect(placed.masonry).toBe(true);
      const frame = holeFrame(context, placed);
      expect(frame.origin[0]).toBe(6);
      expect(frame.origin[1]).toBeCloseTo(front, 6);
      expect(frame.origin[2]).toBe(0);
      expect(holePoint(frame, [0, 0], frame.inset)[1]).toBeCloseTo(filling, 6);
      expect(holePoint(frame, [0, 0], frame.depth)[1]).toBeCloseTo(back, 6);
      expect(frame.backMark).toBe(backMark);
    },
  );
});

describe("drawPlans in particular cases", () => {
  test("draws a curved gap with a straight filling across its chord", () => {
    const [plan] = checkOpeningSections(
      hallFile({
        spaces: {
          tower: {
            level: "floor",
            outline: { circle: [0, 0, 2.5] },
            ceiling: { kind: "flat", top: 3 },
          },
        },
        openings: {
          gate: {
            name: "Tower & yard",
            on: "tower",
            edge: 0,
            at: 3,
            width: 1.6,
            height: 2,
            kind: "gate",
            entrance: true,
            lock: true,
          },
        },
      }),
    ).filter((p) => p.holder === "b");
    const gap = plan?.svg.match(/<path class="opening" d="([^"]*)"/)?.[1];
    // The wall faces curve round the gap.
    expect(gap?.match(/L /g)?.length).toBeGreaterThan(20);
    const angle = 3 / 2.5;
    const view = new View([0, 0], [12, 12]);
    const normal: Point = [Math.cos(angle), -Math.sin(angle)];
    const chordRadius = Math.sqrt(2.9 ** 2 - 0.8 ** 2);
    const [x1, y1, x2, y2] =
      plan?.svg.match(FILLING)?.slice(1).map(Number) ?? [];
    const midpoint: Point = [
      (Number(x1) + Number(x2)) / 2,
      (Number(y1) + Number(y2)) / 2,
    ];
    const radius = dot(sub(midpoint, view.point([6, 6])), normal) / 40;
    expect(chordRadius - radius).toBeCloseTo(0.4, 3);
    expect(plan?.svg).toContain("<title>Locked: Tower &amp; yard</title>");
  });

  test.each([
    [0.4, 2],
    [0.15, 1.9],
  ] as const)(
    "keeps the back of a %p m recess inside a curved wall",
    (depth, back) => {
      const file = hallFile({
        spaces: {
          tower: {
            level: "floor",
            outline: { circle: [0, 0, 2] },
            ceiling: { kind: "flat", top: 3 },
            edges: { wall: { construction: "masonry", thickness: 0.5 } },
          },
        },
        openings: {
          niche: {
            on: "tower",
            edge: 0,
            face: "inside",
            at: 3,
            width: 2,
            height: 1.5,
            sill: 0.7,
            depth,
          },
          door: {
            on: "tower",
            edge: 0,
            at: 9.425,
            width: 0.8,
            height: 2,
            entrance: true,
          },
        },
      });
      expect(checkBuilding(JSON.stringify(file))).toEqual([]);
      const svg = planOf(checkOpeningSections(file), "b", "floor");
      const view = new View([0, 0], [12, 12]);
      const gap = svg.split('<path class="opening"')[1] ?? "";
      const rings = gapRings(gap, view.point([0, 0]));
      const angle = 3 / 2;
      const radial: Point = [Math.cos(angle), Math.sin(angle)];
      // At the jambs the outer face is only 2.016 m from the centre along the cut.
      for (const x of [-0.98, 0, 0.98]) {
        const start: Point = [6 - x * radial[1], 6 + x * radial[0]];
        const stations = boundaryStations(start, radial, rings);
        expect(Math.max(...stations)).toBeCloseTo(back, 2);
      }
    },
  );

  test.each([
    [3.2, false],
    [3.9, false],
    [2, true],
  ] as const)(
    "meets both jambs across a %p m splayed opening (masonry %p)",
    (width, masonry) => {
      const at = 5.341;
      const file = hallFile({
        spaces: {
          tower: {
            level: "floor",
            outline: { circle: [0, 0, 3.4] },
            ceiling: { kind: "flat", top: 3 },
            edges: masonry
              ? "open"
              : { wall: { construction: "masonry", thickness: 0.5 } },
          },
        },
        ...(masonry
          ? {
              roofs: {},
              masses: {
                block: {
                  outline: { rect: [-3.9, -3.9, 7.8, 7.8] },
                  bottom: 0,
                  top: 3.5,
                  construction: "masonry",
                },
              },
            }
          : {}),
        openings: {
          window: {
            on: "tower",
            edge: 0,
            at,
            width: 2,
            height: 2,
            sill: 0.5,
            kind: "window",
            ...(masonry ? { face: "inside" } : { front: { width, height: 2 } }),
            back: { width: 2.2, height: 2 },
          },
          door: {
            on: "tower",
            edge: 0,
            at: 16.022,
            width: 0.8,
            height: 2,
            entrance: true,
          },
        },
      });
      expect(checkBuilding(JSON.stringify(file))).toEqual([]);
      const svg = planOf(plansOf(file), "b", "floor");
      const gap = svg.split('<path class="opening"')[1] ?? "";
      const origin = new View([0, 0], [12, 12]).point([6, 6]);
      const angle = at / 3.4;
      const normal: Point = [Math.cos(angle), Math.sin(angle)];
      const points = gapRings(gap, origin).flat();
      if (masonry) {
        const coords = gap.match(FILLING)?.slice(1).map(Number) ?? [];
        const y =
          (origin[1] - (Number(coords[1]) + Number(coords[3])) / 2) / 40;
        expect(y).toBeCloseTo(3.4, 2);
        return;
      }
      for (const [radius, half] of [
        [3.65, width / 2],
        [3.15, 1.1],
      ] as const) {
        for (const x of [-half, half]) {
          const point = add(
            scale(normal, Math.sqrt(radius * radius - x * x)),
            scale([-normal[1], normal[0]], x),
          );
          expect(
            Math.min(...points.map((p) => Math.hypot(...sub(p, point)))),
          ).toBeLessThan(0.003);
        }
      }
    },
  );

  test("ends a curved wall's splayed reveal at the sliced chord depth", () => {
    const file = hallFile({
      spaces: {
        tower: {
          level: "floor",
          outline: { circle: [0, 0, 2.5] },
          ceiling: { kind: "flat", top: 3 },
        },
      },
      openings: {
        gate: {
          on: "tower",
          edge: 0,
          at: 3,
          width: 1,
          height: 1,
          front: { width: 1.6, height: 1.6 },
          kind: "gate",
          entrance: true,
        },
      },
    });
    expect(checkBuilding(JSON.stringify(file))).toEqual([]);
    const svg = planOf(checkOpeningSections(file), "b", "floor");
    const gap = svg.split('<path class="opening"')[1] ?? "";
    const view = new View([0, 0], [12, 12]);
    const angle = 3 / 2.5;
    const radial: Point = [Math.cos(angle), Math.sin(angle)];
    const stations = boundaryStations(
      [6, 6],
      radial,
      gapRings(gap, view.point([0, 0])),
    );
    const chordRadius = Math.sqrt(2.9 ** 2 - 0.8 ** 2);
    // The filling touches the inner face at its centre, 2.1 m from the axis.
    const slicedDepth = ((chordRadius - 2.1) * (1.6 - CUT)) / (1.6 - 1);
    expect(Math.min(...stations)).toBeCloseTo(chordRadius - slicedDepth, 2);
    expect(Math.max(...stations)).toBeCloseTo(2.9, 2);
    expect(svg).not.toContain('class="filling"');
  });

  test.each([
    ["door", "flat", 0.9, { width: 1.2, height: 1.6 }],
    ["window", "circle", 1, { width: 1.6, height: 1 }],
  ] as const)(
    "draws the front reveal above the filling of a %s",
    (kind, head, width, front) => {
      const file = hallFile({
        spaces: {
          hall: {
            level: "floor",
            outline: { rect: [-3, -3, 6, 6] },
            ceiling: { kind: "flat", top: 3 },
          },
        },
        openings: {
          ...(kind === "window"
            ? {
                door: {
                  on: "hall",
                  edge: 1,
                  at: 3,
                  width: 0.9,
                  height: 1,
                  kind: "door",
                  entrance: true,
                },
              }
            : {}),
          opening: {
            on: "hall",
            edge: 0,
            at: 3,
            width,
            height: 1,
            front,
            head,
            kind,
            entrance: kind === "door",
            lock: kind === "door",
          },
        },
      });
      expect(checkBuilding(JSON.stringify(file))).toEqual([]);
      const plans = checkOpeningSections(file);
      const svg = planOf(plans, "b", "floor");
      expect(svg).toContain('class="opening"');
      const gap = svg.split('<path class="opening"')[1] ?? "";
      const ys = [...(gap.match(GAP_PATH)?.[1] ?? "").matchAll(SVG_POINT)].map(
        (m) => Number(m[2]),
      );
      const view = new View([0, 0], [12, 12]);
      const stop = 2.6 + (0.8 * (1.6 - CUT)) / (1.6 - 1);
      expect(Math.min(...ys)).toBe(view.point([6, stop])[1]);
      expect(Math.min(...ys)).toBeGreaterThan(view.point([6, 3.4])[1]);
      expect(svg).not.toContain('class="filling"');
      expect(svg).not.toContain('class="lock"');
    },
  );

  test("draws a space within a wall over the wall, and leaves out characters XML does not allow", () => {
    const [plan] = checkOpeningSections(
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
            "passage-door": {
              on: "passage",
              edge: 1,
              at: 0.3,
              width: 0.4,
              height: 1.8,
              face: "inside",
              inset: 0.2,
              kind: "door",
              lock: true,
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
    const passageDoor = svg.split('<path class="opening"').at(-1);
    expect(passageDoor?.match(FILLING)?.slice(1).map(Number)).toEqual([
      272, 420, 272, 404,
    ]);
    expect(passageDoor?.match(LOCK)?.slice(1, 3).map(Number)).toEqual([
      272, 412,
    ]);
  });
});
