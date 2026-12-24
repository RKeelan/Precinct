import { describe, expect, test } from "bun:test";
import house from "../../examples/house.building.json";
import church from "../../examples/parish-church.building.json";
import buildingSchema from "../../schema/building-v1.json";
import type { Finding } from "../findings.ts";
import { parseBuilding, parseLandmark, parseScene } from "./parse.ts";

// biome-ignore lint/suspicious/noExplicitAny: the tests edit copies of the examples freely.
type Editable = any;

/** A copy of the town house example, changed by `change`. */
function changedHouse(
  change: (file: Record<string, Editable>) => void,
): unknown {
  const file = structuredClone(house) as Record<string, Editable>;
  change(file);
  return file;
}

function findingsOf(input: unknown): Finding[] {
  const result = parseBuilding(input);
  if (result.ok) throw new Error("expected findings");
  return result.findings;
}

const scene = {
  version: 1,
  id: "vespers",
  name: "Vespers",
  building: "wayside-chapel.building.json",
  light: { time: "17:30" },
  figures: {
    priest: { height: 1.75, in: "chapel-room", position: [3.4, 7.2] },
    carter: { frame: "chapel", position: [3.4, -2.5], facing: 90 },
  },
  cameras: {
    "from-door": { view: "eye", in: "chapel-room", position: [3.4, 0.8] },
    plan: { view: "floor-plan", of: "chapel", level: "floor" },
    interior: { view: "three-quarters", of: "chapel-room", facing: 45 },
    outside: { view: "whole", facing: 60, pitch: -20 },
    "over-altar": {
      view: "free",
      frame: "chapel",
      position: [3.4, 9.2],
      height: { level: "floor", offset: 3 },
      target: [3.4, 1],
      targetHeight: { level: "floor", offset: 1.5 },
      fov: 60,
    },
  },
};

describe("parseBuilding", () => {
  test.each([
    ["the town house", house],
    ["the parish church", church],
  ])("%s parses with no findings", (_, file) => {
    const result = parseBuilding(JSON.stringify(file));
    expect(result.ok ? [] : result.findings).toEqual([]);
    if (result.ok) expect(result.file.id).toBe(file.id);
  });

  test("accepts an already parsed value", () => {
    expect(parseBuilding(house).ok).toBe(true);
  });

  test("rejects an unknown mass mode", () => {
    const input = changedHouse((file) => {
      file.plot.masses = {
        pier: {
          outline: { rect: [1, 1, 1, 1] },
          bottom: 0,
          top: 2,
          mode: "solid",
        },
      };
    });
    expect(findingsOf(input)).toContainEqual(
      expect.objectContaining({ path: "/plot/masses/pier/mode" }),
    );
  });

  test("ignores a byte order mark", () => {
    expect(
      parseBuilding(String.fromCharCode(0xfeff) + JSON.stringify(house)).ok,
    ).toBe(true);
  });

  test("gives one finding, with its place, for invalid JSON", () => {
    expect(findingsOf('{\n  "version": 1,\n  "id" "x"\n}')).toEqual([
      {
        category: "schema",
        message: "Invalid JSON at line 3, column 8: expected a colon",
      },
    ]);
  });

  test("gives the place of the first error in invalid JSON", () => {
    expect(findingsOf("[1,]")[0]?.message).toBe(
      "Invalid JSON at line 1, column 4: expected a value",
    );
    expect(findingsOf("")[0]?.message).toBe(
      "Invalid JSON at line 1, column 1: expected a value",
    );
  });

  test("reports a file that is not an object", () => {
    expect(findingsOf("[]")).toEqual([
      { category: "schema", message: "must be an object", path: "" },
    ]);
  });

  test("reports a missing plot", () => {
    const findings = findingsOf(changedHouse((f) => delete f.plot));
    expect(findings).toEqual([
      {
        category: "schema",
        message: 'missing required member "plot"',
        path: "",
      },
    ]);
  });

  test("reports an unknown member at the member", () => {
    const findings = findingsOf(
      changedHouse((f) => {
        f.buildings.house.spaces.hall.colour = "red";
      }),
    );
    expect(findings).toEqual([
      {
        category: "schema",
        message: "unknown member",
        feature: "hall",
        path: "/buildings/house/spaces/hall/colour",
      },
    ]);
  });

  test("reports a bad identifier as a key", () => {
    const findings = findingsOf(
      changedHouse((f) => {
        f.buildings.house.spaces.Parlour = f.buildings.house.spaces.hall;
        delete f.buildings.house.spaces.hall;
      }),
    );
    expect(findings).toEqual([
      {
        category: "schema",
        message:
          'must be an identifier: lower-case kebab-case, and not the word "open"',
        feature: "Parlour",
        path: "/buildings/house/spaces/Parlour",
      },
    ]);
  });

  test("reports a bad identifier as a reference", () => {
    const findings = findingsOf(
      changedHouse((f) => {
        f.buildings.house.spaces.hall.level = "Ground Floor";
      }),
    );
    expect(findings).toEqual([
      {
        category: "schema",
        message:
          'must be an identifier: lower-case kebab-case, and not the word "open"',
        feature: "hall",
        path: "/buildings/house/spaces/hall/level",
      },
    ]);
  });

  test("reports an outline of no known form once", () => {
    const findings = findingsOf(
      changedHouse((f) => {
        f.buildings.house.spaces.hall.outline = { square: [0, 0, 4, 4] };
      }),
    );
    expect(findings).toEqual([
      {
        category: "schema",
        message: 'must have "rect", "circle" or "points"',
        feature: "hall",
        path: "/buildings/house/spaces/hall/outline",
      },
    ]);
  });

  test("reports an outline with two forms once", () => {
    const findings = findingsOf(
      changedHouse((f) => {
        f.buildings.house.spaces.hall.outline.circle = [0, 0, 1];
      }),
    );
    expect(findings.map((f) => f.message)).toEqual([
      'must have only one of "rect", "circle" or "points"',
    ]);
  });

  test("reports a problem inside the outline's form", () => {
    const findings = findingsOf(
      changedHouse((f) => {
        f.plot.outline = { rect: [0, 0, -6, 16] };
      }),
    );
    expect(findings).toEqual([
      {
        category: "schema",
        message: "must be greater than 0",
        path: "/plot/outline/rect/2",
      },
    ]);
  });

  test.each<[string, Parameters<typeof changedHouse>[0], string]>([
    [
      "/plot/outline/rect/2",
      (f) => {
        f.plot.outline = { rect: [0, 0, 10_000.001, 16] };
      },
      "must be at most 10000",
    ],
    [
      "/plot/outline/circle/0",
      (f) => {
        f.plot.outline = { circle: [-10_000.001, 0, 5] };
      },
      "must be at least -10000",
    ],
    [
      "/buildings/house/spaces/hall/floor",
      (f) => {
        f.buildings.house.spaces.hall.floor = 1000.001;
      },
      "must be at most 1000",
    ],
    [
      "/buildings/house/divisions/bays/pattern/0/count",
      (f) => {
        f.buildings.house.divisions = {
          bays: { from: [0, 0], to: [6, 0], pattern: [{ count: 501 }] },
        };
      },
      "must be at most 500",
    ],
  ])("reports a number at %s beyond its limit", (path, change, message) => {
    expect(findingsOf(changedHouse(change))).toEqual([
      expect.objectContaining({ category: "schema", message, path }),
    ]);
  });

  test("accepts a plot of several kilometres", () => {
    const file = changedHouse((f) => {
      f.plot.outline = { rect: [-10_000, -10_000, 10_000, 10_000] };
    });
    expect(parseBuilding(file).ok).toBe(true);
  });

  test("the schema limits every length, coordinate, height and count of things to build", () => {
    // Angles turn, the numbers of edges, bays and lines are looked up, and a ceiling's span is
    // compared with the bays there are, so none of them sets how much there is to do.
    const free = new Set([
      "north",
      "facing",
      "rotation",
      "axis",
      "exits",
      "index",
      "span",
    ]);
    const limitless: string[] = [];
    const visit = (node: unknown, path: string[]) => {
      if (typeof node !== "object" || node === null) return;
      const { type, maximum, exclusiveMaximum } = node as Record<
        string,
        unknown
      >;
      if (
        (type === "number" || type === "integer") &&
        (maximum ?? exclusiveMaximum) === undefined &&
        !path.some((key) => free.has(key))
      )
        limitless.push(path.join("/"));
      for (const [key, value] of Object.entries(node))
        visit(value, [...path, key]);
    };
    visit(buildingSchema, []);
    expect(limitless).toEqual([]);
  });

  test("reports a height of the wrong type once", () => {
    const findings = findingsOf(
      changedHouse((f) => {
        f.buildings.house.spaces.hall.floor = true;
      }),
    );
    expect(findings).toEqual([
      {
        category: "schema",
        message: "must be a number, a level's name, or a level and an offset",
        feature: "hall",
        path: "/buildings/house/spaces/hall/floor",
      },
    ]);
  });

  test("reports a height in the form the author chose", () => {
    const findings = findingsOf(
      changedHouse((f) => {
        f.buildings.house.spaces.hall.floor = { level: "street", ofset: 0.2 };
      }),
    );
    expect(findings).toEqual([
      {
        category: "schema",
        message: "unknown member",
        feature: "hall",
        path: "/buildings/house/spaces/hall/floor/ofset",
      },
    ]);
  });

  test("reports a missing position along an edge", () => {
    const findings = findingsOf(
      changedHouse((f) => {
        const [opening] = Object.values(
          f.buildings.house.openings,
        ) as Editable[];
        delete opening.at;
        delete opening.bay;
        delete opening.bays;
      }),
    );
    expect(findings.map((f) => f.message)).toEqual([
      'must have "at", "bay" or "bays"',
    ]);
  });

  test("reports two positions along an edge", () => {
    const findings = findingsOf(
      changedHouse((f) => {
        const [opening] = Object.values(
          f.buildings.house.openings,
        ) as Editable[];
        opening.at = 1;
        opening.bays = [0, 1];
      }),
    );
    expect(findings.map((f) => f.message)).toEqual([
      'must have only one of "at", "bay" or "bays"',
    ]);
  });

  test("reports a member the form does not allow", () => {
    const findings = findingsOf(
      changedHouse((f) => {
        f.plot.fixtures["yard-well"].depth = 1;
      }),
    );
    expect(findings).toEqual([
      {
        category: "schema",
        message: "is not allowed here",
        feature: "yard-well",
        path: "/plot/fixtures/yard-well/depth",
      },
    ]);
  });

  test("reports the missing member of the form the author chose", () => {
    const findings = findingsOf(
      changedHouse((f) => {
        delete f.plot.fixtures["yard-well"].height;
      }),
    );
    expect(findings.map((f) => f.message)).toEqual([
      'missing required member "height"',
    ]);
  });

  test("reports a kind that is not listed", () => {
    const findings = findingsOf(
      changedHouse((f) => {
        f.types.walls.brick.construction = "concrete";
      }),
    );
    expect(findings).toEqual([
      {
        category: "schema",
        message:
          "must be masonry, timber-frame, timber, earth or railing, or one of those with a variant",
        feature: "brick",
        path: "/types/walls/brick/construction",
      },
    ]);
  });

  test("reports edge entries of the wrong form", () => {
    const findings = findingsOf(
      changedHouse((f) => {
        f.buildings.house.spaces.hall.edges = [
          "Brick",
          { wall: "brick", height: 3 },
          true,
          null,
        ];
      }),
    );
    expect(findings.map((f) => `${f.path}: ${f.message}`)).toEqual([
      '/buildings/house/spaces/hall/edges/0: must be "open", a wall type\'s identifier, a wall or an arcade',
      "/buildings/house/spaces/hall/edges/1/height: unknown member",
      "/buildings/house/spaces/hall/edges/2: must be null or an edge entry",
    ]);
  });

  test("reports the missing position of a fixture placed on an edge", () => {
    const findings = findingsOf(
      changedHouse((f) => {
        f.buildings.house.fixtures = {
          "hall-bench": {
            kind: "bench",
            in: "hall",
            on: "hall",
            edge: 0,
            width: 1,
            depth: 0.4,
            height: 0.45,
          },
        };
      }),
    );
    expect(findings).toEqual([
      {
        category: "schema",
        message: 'must have "at", "bay", "bays", "line" or "lines"',
        feature: "hall-bench",
        path: "/buildings/house/fixtures/hall-bench",
      },
    ]);
  });

  test("reports only the kind of a support whose kind is wrong", () => {
    const findings = findingsOf(
      changedHouse((f) => {
        f.buildings.house.supports = {
          "cellar-post": {
            kind: "colum",
            position: [1, 1],
            diameter: 0.3,
            height: 2,
          },
        };
      }),
    );
    expect(findings.map((f) => f.path)).toEqual([
      "/buildings/house/supports/cellar-post/kind",
    ]);
  });

  test("reports only the kind of a ceiling whose kind is wrong", () => {
    const findings = findingsOf(
      changedHouse((f) => {
        f.buildings.house.spaces.hall.ceiling.kind = "flatt";
      }),
    );
    expect(findings.map((f) => `${f.path}: ${f.message}`)).toEqual([
      "/buildings/house/spaces/hall/ceiling/kind: must be flat, barrel, groin, rib, half-dome or dome, or one of those with a variant",
    ]);
  });

  test('says what an edge entry may be for "Open"', () => {
    const findings = findingsOf(
      changedHouse((f) => {
        f.buildings.house.spaces.hall.edges = "Open";
      }),
    );
    expect(findings.map((f) => `${f.path}: ${f.message}`)).toEqual([
      '/buildings/house/spaces/hall/edges: must be "open", a wall type\'s identifier, a wall or an arcade',
    ]);
  });

  test("reports a roof with no slope once", () => {
    const findings = findingsOf(
      changedHouse((f) => {
        f.buildings.house.roofs["house-roof"].slopes = [null, null, null, null];
      }),
    );
    expect(findings.map((f) => `${f.path}: ${f.message}`)).toEqual([
      "/buildings/house/roofs/house-roof/slopes: must have at least one slope that is not null",
    ]);
  });

  test("names the building for a finding under its levels", () => {
    const findings = findingsOf(
      changedHouse((f) => {
        f.buildings.house.levels.first = "high";
      }),
    );
    expect(findings).toEqual([
      {
        category: "schema",
        message: "must be a number, or an object with a height",
        feature: "house",
        path: "/buildings/house/levels/first",
      },
    ]);
  });

  test("reports enums, constants and limits", () => {
    const findings = findingsOf(
      changedHouse((f) => {
        f.version = 2;
        f.plot.frontage = [0, 0];
        f.plot.walls["yard-wall"].parapet = {
          kind: "parapet",
          height: 1,
          side: "top",
        };
        f.plot.walls["yard-wall"].path = [[0, 0]];
      }),
    );
    expect(findings.map((f) => `${f.path}: ${f.message}`).sort()).toEqual([
      "/plot/frontage: must not have duplicate items",
      '/plot/walls/yard-wall/parapet/side: must be "left", "right" or "both"',
      "/plot/walls/yard-wall/path: must have at least 2 items",
      "/version: must be 1",
    ]);
  });

  test("requires a wall parapet's side", () => {
    const findings = findingsOf(
      changedHouse((f) => {
        f.plot.walls["yard-wall"].parapet = { kind: "parapet", height: 1 };
      }),
    );
    expect(findings.map((f) => `${f.path}: ${f.message}`)).toEqual([
      '/plot/walls/yard-wall/parapet: missing required member "side"',
    ]);
  });

  test("requires a depth with a width, except on a path", () => {
    const findings = findingsOf(
      changedHouse((f) => {
        f.buildings.house.fixtures["kitchen-table"] = {
          kind: "table",
          in: "kitchen",
          position: [2, 6],
          width: 1.2,
          height: 0.75,
        };
      }),
    );
    expect(findings.map((f) => `${f.path}: ${f.message}`)).toEqual([
      '/buildings/house/fixtures/kitchen-table: missing member "depth", which "width" needs',
    ]);
  });
});

describe("parseScene", () => {
  test("parses a scene with no findings", () => {
    const result = parseScene(JSON.stringify(scene));
    expect(result.ok ? [] : result.findings).toEqual([]);
    if (result.ok) expect(result.file.building).toBe(scene.building);
  });

  test("reports a place with neither in nor position", () => {
    const result = parseScene({
      ...scene,
      figures: { sexton: { height: 1.6 } },
    });
    expect(result.ok ? [] : result.findings).toEqual([
      {
        category: "schema",
        message: 'must have "in" or "position"',
        feature: "sexton",
        path: "/figures/sexton",
      },
    ]);
  });

  test("reports only the frame of a place with in, frame and position", () => {
    const result = parseScene({
      ...scene,
      figures: {
        priest: { in: "chapel-room", frame: "chapel", position: [3.4, 7.2] },
      },
    });
    expect(result.ok ? [] : result.findings).toEqual([
      {
        category: "schema",
        message: "is not allowed here",
        feature: "priest",
        path: "/figures/priest/frame",
      },
    ]);
  });

  test("reports a cut without a level", () => {
    const result = parseScene({
      ...scene,
      cameras: { interior: { view: "three-quarters", cut: 2 } },
    });
    expect(result.ok ? [] : result.findings).toEqual([
      {
        category: "schema",
        message: 'missing member "level", which "cut" needs',
        feature: "interior",
        path: "/cameras/interior",
      },
    ]);
  });

  test("reports a building path and a time of the wrong form", () => {
    const result = parseScene({
      ...scene,
      building: "/srv/chapel.json",
      light: { time: "5pm" },
    });
    expect(
      result.ok ? [] : result.findings.map((f) => `${f.path}: ${f.message}`),
    ).toEqual([
      "/building: must be a relative path with / between its parts, ending in .building.json",
      "/light/time: must be a time of day, HH:MM on a 24-hour clock",
    ]);
  });
});

describe("parseLandmark", () => {
  const request = { version: 1, building: "abbey.building.json" };

  test("reads every member of a request", () => {
    const file = {
      ...request,
      members: {
        west: {
          region: [
            [0, 0],
            [4, 0],
            [4, 4],
          ],
          floors: ["hall"],
          datum: -0.2,
          storeys: 2,
        },
      },
      thresholds: { gate: { serves: ["west"], edge: 3, at: 1.5 } },
      crossing: {
        anchors: [
          [0, 0, 0],
          [4, 0, 0],
        ],
        out: [
          [-1, 0],
          [1, 0],
        ],
        width: 2,
      },
    };
    expect(parseLandmark(JSON.stringify(file))).toEqual({
      ok: true,
      file: file as never,
    });
  });

  test.each([
    [{ version: 1 }, "", 'missing required member "building"', undefined],
    [
      { ...request, building: "/abbey.building.json" },
      "/building",
      "must be a relative path with / between its parts, ending in .building.json",
      undefined,
    ],
    [
      { ...request, members: { West: {} } },
      "/members/West",
      'must be an identifier: lower-case kebab-case, and not the word "open"',
      "West",
    ],
    [
      { ...request, members: { west: { storeys: 0 } } },
      "/members/west/storeys",
      "must be at least 1",
      "west",
    ],
    [
      { ...request, thresholds: { gate: { serves: [] } } },
      "/thresholds/gate/serves",
      "must have at least 1 item",
      "gate",
    ],
    [
      { ...request, thresholds: { gate: { serves: ["a"], at: 1 } } },
      "/thresholds/gate",
      'missing member "edge", which "at" needs',
      "gate",
    ],
    [
      { ...request, crossing: { anchors: [[0, 0, 0]], width: 1 } },
      "/crossing/anchors",
      "must have at least 2 items",
      undefined,
    ],
  ])("finds what is wrong with %j", (file, path, message, feature) => {
    const result = parseLandmark(file);
    if (result.ok) throw new Error("expected findings");
    expect(result.findings).toEqual([
      {
        category: "schema",
        path,
        message,
        ...(feature === undefined ? {} : { feature }),
      },
    ]);
  });
});

describe("a repeated member", () => {
  const twice = (path: string) => ({
    category: "schema",
    path,
    message: "repeated member",
  });

  test.each([
    [
      "building",
      parseBuilding,
      JSON.stringify(house).replace('"version":1', '"version":1,"version":1'),
      "/version",
    ],
    [
      "scene",
      parseScene,
      JSON.stringify(scene).replace(
        '"figures":{',
        '"figures":{"car\\u0074er":{"in":"nave"},',
      ),
      "/figures/carter",
    ],
    [
      "landmark",
      parseLandmark,
      '{"version":1,"building":"a.building.json","members":{"a":{"datum":1,"datum":0}}}',
      "/members/a/datum",
    ],
  ])("is reported in a %s file", (_, parse, text, path) => {
    const result = parse(text);
    expect(result.ok ? [] : result.findings).toEqual([
      expect.objectContaining(twice(path)),
    ]);
  });

  test("is in no example", async () => {
    const folder = new URL("../../examples/", import.meta.url);
    const files = [
      ...new Bun.Glob("*.json").scanSync(Bun.fileURLToPath(folder)),
    ];
    expect(files.length).toBeGreaterThan(10);
    for (const file of files) {
      const text = await Bun.file(new URL(file, folder)).text();
      const parse = file.endsWith(".scene.json")
        ? parseScene
        : file.endsWith(".landmark.json")
          ? parseLandmark
          : parseBuilding;
      const result = parse(text);
      expect([file, result.ok ? [] : result.findings]).toEqual([file, []]);
    }
  });
});
