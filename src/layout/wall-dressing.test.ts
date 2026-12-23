import type { LookInput } from "../look.ts";
import { describe, expect, test } from "bun:test";
import { parseBuilding } from "../format/parse.ts";
import type { BuildingEntry, FreeWall } from "../format/building.ts";
import type {
  Construction,
  Layout,
  Look,
  Model,
  Vec3,
  WallFace,
} from "../look.ts";
import { checkMesh, checkPieces } from "../mesh/data.ts";
import plain from "../looks/plain/index.ts";
import { pathEdges, segment } from "../model/edges.ts";
import { cross, dot, normalise, sub } from "../model/vector.ts";
import type { Point } from "../model/vector.ts";
import { checkOrder, checkSharedWallOrder, resolve } from "./test-order.ts";
import { frame, frameLook } from "../test-fixtures/frame-look.ts";
import { fileWith } from "../walls/test-walls.ts";
import {
  arrange,
  inFace,
  inRing,
  ringArea,
  ringSegments,
  type Ring,
  triangulate,
} from "./arrangement.ts";
import { buildLayout, formatMissingKind } from "./build.ts";
import {
  checkDressedCoverage,
  checkWallFaces,
  layOut,
  layOutAsFarAsBuilt,
} from "./test-wall-faces.ts";
import { layOutAsFarAsBuilt as rawLayout } from "./index.ts";
import { contextOf } from "./context.ts";
import { seedOf } from "./placements.ts";
import { shellGaps, trianglesOf } from "./test-closure.ts";
import { checkReliefIntersections, faceFrame } from "./test-intersections.ts";
import { randomOf } from "./test-coverage.ts";
import { rectangle, reserveWallFaces } from "./wall-faces.ts";
import { makeDressings } from "./wall-dressing.ts";
import {
  type Edge,
  ordinaryPerimeter,
  samePerimeter,
  type SeamSpan,
  sourceBoundary,
  triangleSeams,
  wallFaceRecord,
} from "./wall-perimeter.ts";
import { byPlan, Shell } from "./shell.ts";

const bare: Look = {
  ...frameLook,
  constructions: { masonry: "masonry", "timber-frame": "masonry" },
};
const room = {
  level: "ground",
  outline: { rect: [0, 0, 7, 5] },
  ceiling: "roof",
} as const;

function building(entry: Partial<BuildingEntry> = {}) {
  return model(
    fileWith({
      levels: { ground: 0, eaves: 3 },
      spaces: { hall: { ...room, outline: { rect: [...room.outline.rect] } } },
      roofs: {
        roof: {
          kind: "pitched",
          outline: { rect: [0, 0, 7, 5] },
          eaves: "eaves",
          slopes: [null, 45, null, 45],
        },
      },
      ...entry,
    }),
  );
}

function model(file: unknown) {
  const parsed = parseBuilding(file);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed));
  const resolved = resolve(parsed.file);
  if (!resolved.ok) throw new Error(JSON.stringify(resolved.findings));
  return resolved.building;
}

function look(dress: NonNullable<Construction["dress"]>): Look {
  return {
    ...bare,
    constructions: {
      masonry: { material: "masonry", dress },
      "timber-frame": { material: "masonry", dress },
    },
  };
}

function checked(layout: Layout, style: Look) {
  const built = buildLayout(layout, style);
  expect(checkPieces(built)).toEqual([]);
  for (const buffer of Object.values(built.buffers))
    expect(checkMesh(buffer)).toEqual([]);
  expect(shellGaps(built)).toEqual([]);
  const triangles = trianglesOf(
    built.buffers,
    built.pieces.filter((p) => p.part === "wall" || p.part === "party"),
  );
  const keys = triangles.map(({ corners }) =>
    corners
      .map((p) => p.join(","))
      .sort()
      .join("|"),
  );
  expect(new Set(keys).size).toBe(keys.length);
  expect(buildLayout(layout, style)).toEqual(built);
  checkReliefIntersections(layout, built, (material) => material === "oak");
  return built;
}

function local(face: LookInput<WallFace>, p: Vec3): Vec3 {
  const t = (face.frame.rotation * Math.PI) / 180;
  const x = p[0] - face.frame.origin[0],
    y = p[1] - face.frame.origin[1];
  return [
    Math.cos(t) * x + Math.sin(t) * y,
    -Math.sin(t) * x + Math.cos(t) * y,
    p[2] - face.frame.origin[2],
  ];
}

/** Overlay the triangles with the entire cut face, testing every open cell of the overlay. */
function covering(built: Model, face: LookInput<WallFace>) {
  const triangles = trianglesOf(
    built.buffers,
    built.pieces.filter(
      (p) =>
        p.feature === face.feature &&
        p.side === face.side &&
        ["oak", "plaster"].includes(p.material),
    ),
  ).map(({ corners }) => corners.map((p) => local(face, p)));
  expect(triangles.length).toBeGreaterThan(0);
  const fronts: Ring[] = [];
  for (const points of triangles) {
    for (const [, y] of points) {
      expect(y).toBeLessThanOrEqual(1e-6);
      expect(y).toBeGreaterThanOrEqual(-face.projection - 1e-6);
    }
    const ring: Ring = points.map(([x, , z]) => [x, z]);
    if (Math.abs(ringArea(ring)) > 1e-7) {
      fronts.push(ring);
      const centre: [number, number] = [
        ring.reduce((sum, p) => sum + p[0], 0) / 3,
        ring.reduce((sum, p) => sum + p[1], 0) / 3,
      ];
      if (face.flat.some((r) => inRing(centre, r)))
        expect(points[0]?.[1]).toBeCloseTo(0, 5);
    }
  }
  const polygon = { outer: face.outline, holes: face.cuts };
  for (const cell of arrange(
    ringSegments([face.outline, ...face.cuts, ...fronts]),
  )) {
    const area = cell.triangles.reduce(
      (sum, triangle) => sum + Math.abs(ringArea(triangle)),
      0,
    );
    if (area <= 1e-6) continue;
    expect(fronts.filter((r) => inRing(cell.sample, r))).toHaveLength(
      inFace(cell.sample, polygon) ? 1 : 0,
    );
  }
  return triangles;
}

const whole = { material: "plaster", panels: [] };

test("a plot edge 1.5 mm from an above-ground wall leaves its face exposed", () => {
  const file = fileWith(
    {
      levels: { ground: 0, eaves: 3 },
      spaces: { hall: { ...room, outline: { rect: [...room.outline.rect] } } },
      roofs: { roof: { kind: "flat", over: "hall", eaves: "eaves" } },
    },
    { outline: { rect: [-10, -0.252, 30, 30] } },
  );
  if (file.types?.walls?.stone === undefined)
    throw new Error("Missing wall type");
  file.types.walls.stone.thickness = 0.501;
  const source = model(file);
  const layout = rawLayout(source, "full").layout;
  const exposed = layout.wallFaces.find(
    ({ face }) =>
      face.face === "outside" &&
      face.frame.rotation === 0 &&
      Math.abs(face.frame.origin[1] + 0.2505) < 1e-6,
  );
  expect(exposed?.pieces.length ?? 0).toBeGreaterThan(0);
  const triangles = trianglesOf(layout.buffers, layout.pieces).filter(
    ({ corners }) =>
      corners.every(([, y, z]) => Math.abs(y + 0.2505) < 1e-6 && z >= 0),
  );
  const area = triangles.reduce(
    (sum, { corners }) =>
      sum + Math.abs(ringArea(corners.map(([x, , z]) => [x, z]))) / 2,
    0,
  );
  expect(area).toBeCloseTo(7.501 * 3, 5);
});

function ordinaryWall(face: WallFace, points: Vec3[]) {
  const shell = new Shell();
  shell.polygon(
    { buffer: "masonry", feature: "wall", part: "wall", side: "outside" },
    points,
    [0, -1, 0],
    byPlan,
  );
  const rounded = points.map((point) => point.map(Math.fround) as Vec3);
  return wallFaceRecord(
    shell.finish(),
    face,
    [0],
    rounded.map((point, i) => [
      point,
      rounded[(i + 1) % rounded.length] as Vec3,
    ]),
  );
}

test("a 1.25 µm apex rise exceeds the distance to the finite gable rakes", () => {
  const gable = (rise: number): Edge[] => {
    const left: Vec3 = [-1, 0, -0.95];
    const right: Vec3 = [1, 0, -0.95];
    const apex: Vec3 = [0, 0, rise];
    return [
      [left, right],
      [right, apex],
      [apex, left],
    ];
  };
  expect(samePerimeter(gable(0), gable(0.99e-6))).toBe(true);
  for (const rise of [1e-6, 1.25e-6]) {
    expect(samePerimeter(gable(0), gable(rise))).toBe(false);
    expect(samePerimeter(gable(rise), gable(0))).toBe(false);
  }
});

test.each(["parallel", "tapered"])(
  "a %s slit survives seam cancellation",
  (kind) => {
    const offset = 0.9e-6 / Math.SQRT2;
    const outer: Vec3[] = [
      [0, 0, 0],
      [4, 0, 0],
      [4, 0, 4],
      [0, 0, 4],
    ];
    const slit: Vec3[] =
      kind === "parallel"
        ? [
            [1, 0, 1],
            [3, 0, 3],
            [3 - offset, 0, 3 + offset],
            [1 - offset, 0, 1 + offset],
          ]
        : [
            [1, 0, 1],
            [3, 0, 1],
            [2, 0, 1 + 2 ** -35],
            [2, 0, 1 + 2 ** -35],
          ];
    const surround: SeamSpan[] = [];
    const replacement: Edge[] = [];
    const spans = (triangle: [Vec3, Vec3, Vec3]) =>
      triangleSeams(
        triangle,
        triangle.map(([x, , z]): Point => [x, z]) as [Point, Point, Point],
        (a, b) => [a, b],
      ).spans(triangle);
    for (let i = 0; i < outer.length; i++) {
      const j = (i + 1) % outer.length;
      const a = outer[i] as Vec3;
      const b = outer[j] as Vec3;
      const p = slit[i] as Vec3;
      const q = slit[j] as Vec3;
      surround.push(...spans([a, b, q]));
      if (p.some((v, axis) => v !== q[axis]))
        surround.push(...spans([a, q, p]));
      replacement.push([a, b]);
    }
    for (const edges of [surround, [...surround].reverse()]) {
      const ordinary = ordinaryPerimeter(edges);
      expect(ordinary).toHaveLength(kind === "parallel" ? 8 : 7);
      expect(samePerimeter(ordinary, replacement)).toBe(false);
    }
  },
);

test.each([
  { x: 3, z: 3 },
  { x: 7, z: 11 },
  { x: 3, z: 10.1 },
])("source seams at slope $z/$x retain the complete residual", ({ x, z }) => {
  const a: Vec3 = [0, 0, 0];
  const b: Vec3 = [x, 0, z];
  const p: Vec3 = [x / 4, 0, z / 4];
  const q: Vec3 = [(3 * x) / 4, 0, (3 * z) / 4];
  const span = (from: number, to: number, edge: Edge): SeamSpan => ({
    seam: "shared",
    from,
    to,
    edge,
  });
  const full = span(0, 1, [a, b]);
  const middle = span(0.75, 0.25, [q, p]);
  for (const order of [
    [full, middle],
    [middle, full],
  ]) {
    expect(ordinaryPerimeter(order)).toEqual([
      [a, p],
      [q, b],
    ]);
    expect(
      ordinaryPerimeter([
        ...order,
        span(0.25, 0, [p, a]),
        span(1, 0.75, [b, q]),
      ]),
    ).toEqual([]);
  }
  for (const order of [
    [full, full, middle],
    [full, middle, full],
    [middle, full, full],
  ]) {
    expect(ordinaryPerimeter(order)).toEqual([
      [a, p],
      [a, p],
      [p, q],
      [q, b],
      [q, b],
    ]);
  }
  const reverse = span(1, 0, [b, a]);
  for (const order of [
    [full, full, reverse],
    [full, reverse, full],
    [reverse, full, full],
  ])
    expect(ordinaryPerimeter(order)).toEqual([[a, b]]);
});

test("an arrangement chord crossing two T-junctions retains both ends", () => {
  const a: Point = [0, 0],
    p: Point = [1.75, 2.75],
    q: Point = [5.25, 8.25],
    b: Point = [7, 11];
  const c: Point = [0, 11],
    d: Point = [7, 0];
  const spans = (planar: [Point, Point, Point], outer: Ring) => {
    const triangle = planar.map(([x, z]): Vec3 => [x, 0, z]) as [
      Vec3,
      Vec3,
      Vec3,
    ];
    return triangleSeams(
      triangle,
      planar,
      sourceBoundary({ outer, holes: [] }),
    ).spans(triangle);
  };
  const input = [
    ...spans([a, b, c], [a, p, q, b, c]),
    ...spans([q, p, d], [q, p, d]),
  ];
  const expected: Edge[] = [
    [
      [0, 0, 0],
      [1.75, 0, 2.75],
    ],
    [
      [5.25, 0, 8.25],
      [7, 0, 11],
    ],
    [
      [7, 0, 11],
      [0, 0, 11],
    ],
    [
      [0, 0, 11],
      [0, 0, 0],
    ],
    [
      [1.75, 0, 2.75],
      [7, 0, 0],
    ],
    [
      [7, 0, 0],
      [5.25, 0, 8.25],
    ],
  ];
  for (const order of [input, input.toReversed()])
    expect(ordinaryPerimeter(order).map(String).sort()).toEqual(
      expected.map(String).sort(),
    );
});

test("coverage uses physical station gaps along diagonal segments", () => {
  const point = (station: number): Vec3 => [
    station / Math.SQRT2,
    0,
    station / Math.SQRT2,
  ];
  const whole: Edge[] = [[point(-1), point(1)]];
  const split = (halfGap: number): Edge[] => [
    [point(-1), point(-halfGap)],
    [point(halfGap), point(1)],
  ];
  expect(samePerimeter(whole, split(0.99e-6))).toBe(true);
  expect(samePerimeter(whole, split(1.01e-6))).toBe(false);
});

test("a cloned layout dresses a wall with a subdivided diagonal seam", () => {
  const layout = rawLayout(building(), "full").layout;
  const a: Point = [0, 0],
    b: Point = [3, 10.1],
    c: Point = [0, 10.1],
    d: Point = [3, 0];
  const p: Point = [1, 10.1 / 3],
    q: Point = [2, (2 * 10.1) / 3];
  const to3 = ([x, z]: Point): Vec3 => [x, 0, z];
  const outline = [a, d, b, c];
  const shell = new Shell();
  const owner = {
    buffer: "masonry",
    feature: "wall",
    part: "wall",
    side: "outside",
    wallFace: 0,
  } as const;
  for (const { ring, triangles } of [
    { ring: [a, p, q, b, c], triangles: [[a, b, c]] },
    {
      ring: [b, q, p, a, d],
      triangles: [
        [p, a, d],
        [q, p, d],
        [b, q, d],
      ],
    },
  ]) {
    const ringBoundary = sourceBoundary({ outer: ring, holes: [] });
    const boundary = (start: Point, end: Point) =>
      start === a && end === b ? [a, p, q, b] : ringBoundary(start, end);
    for (const points of triangles) {
      const planar = points as [Point, Point, Point];
      const triangle = planar.map(to3) as [Vec3, Vec3, Vec3];
      shell.triangles(owner, [triangle], [0, -1, 0], byPlan);
      shell.addWallSpans(0, () =>
        triangleSeams(triangle, planar, boundary).spans(triangle),
      );
    }
  }
  const { buffers, pieces } = shell.finish();
  const face: WallFace = {
    ...southFace(layout),
    feature: "wall",
    frame: { origin: [0, 0, 0], rotation: 0 },
    outline,
    cuts: [],
    flat: [],
    boundaries: [],
  };
  const ordinaryPerimeter = shell.wallPerimeter(0);
  expect(ordinaryPerimeter).toHaveLength(4);
  const original: Layout = {
    ...layout,
    buffers,
    pieces,
    placements: [],
    wallFaces: [
      wallFaceRecord({ buffers, pieces }, face, [0], ordinaryPerimeter),
    ],
  };
  const style = look(() => ({ field: whole, panels: [] }));
  const built = buildLayout(original, style);
  expect(built.missing).toEqual([]);
  expect(built.buffers.plaster).toBeDefined();
  expect(buildLayout(structuredClone(original), style)).toEqual(built);
});

test("buildLayout rejects missing or stale ordinary perimeters on every wall face", () => {
  const { layout } = rawLayout(building({ openings }), "full");
  const style = look((face) =>
    south(face) ? { field: whole, panels: [] } : undefined,
  );
  const dressed = buildLayout(layout, style);
  expect(dressed.buffers.plaster).toBeDefined();
  expect(buildLayout(structuredClone(layout), style)).toEqual(dressed);

  expect(layout.wallFaces.length).toBeGreaterThan(1);
  for (const [i, { face }] of layout.wallFaces.entries()) {
    for (const damage of ["missing", "perimeter", "pieces", "positions"]) {
      const changed = structuredClone(layout);
      const record = changed.wallFaces[i];
      if (record === undefined) throw new Error("Missing wall face");
      if (damage === "missing") {
        Reflect.deleteProperty(record, "ordinaryPerimeter");
      } else if (damage === "perimeter") {
        record.ordinaryPerimeter.pop();
      } else if (damage === "pieces") {
        record.pieces.pop();
      } else {
        const piece = changed.pieces[record.pieces[0] as number];
        const buffer =
          piece === undefined ? undefined : changed.buffers[piece.material];
        if (piece === undefined || buffer === undefined)
          throw new Error("Missing wall piece");
        const at = 3 * (buffer.indices[piece.start] as number);
        buffer.positions[at] = (buffer.positions[at] as number) + 1;
      }
      expect(() => buildLayout(changed, bare)).toThrow(
        `Wall face ${face.feature} (${face.face}): ordinary perimeter`,
      );
    }
  }
});

test("dressing a wall with 640 panels and openings stays within five seconds", () => {
  const layout = rawLayout(building(), "full").layout;
  const count = 640;
  const outline = rectangle(0, count + 1, 0, 3);
  const cuts = Array.from({ length: count }, (_, i) =>
    rectangle(i + 0.5, i + 1, 1, 2),
  );
  const face: WallFace = {
    ...southFace(layout),
    feature: "wall",
    frame: { origin: [0, 0, 0], rotation: 0 },
    outline,
    cuts,
    flat: [],
    boundaries: [],
  };
  const points = [outline, ...cuts].flat();
  const indices = triangulate(outline, cuts);
  const planar: [Point, Point, Point][] = [];
  for (let i = 0; i < indices.length; i += 3) {
    planar.push(
      [0, 1, 2].map((j) => points[indices[i + j] as number]) as [
        Point,
        Point,
        Point,
      ],
    );
  }
  const triangles = planar.map(
    (triangle) =>
      triangle.map(([x, z]): Vec3 => [x, 0, z]) as [Vec3, Vec3, Vec3],
  );
  const shell = new Shell();
  shell.triangles(
    { buffer: "masonry", feature: "wall", part: "wall", side: "outside" },
    triangles,
    [0, -1, 0],
    byPlan,
  );
  const ordinary = shell.finish();
  const panels = Array.from({ length: count }, (_, i) => ({
    material: "oak",
    outline: rectangle(i + 0.25, i + 0.75, -1, 4),
  }));
  const start = performance.now();
  const boundary = sourceBoundary({
    outer: outline,
    holes: cuts,
    triangles: planar,
  });
  shell.addWallSpans(0, () =>
    triangles.flatMap((triangle, i) =>
      triangleSeams(
        triangle,
        planar[i] as [Point, Point, Point],
        boundary,
      ).spans(triangle),
    ),
  );
  const record = wallFaceRecord(ordinary, face, [0], shell.wallPerimeter(0));
  const dressed = makeDressings(
    [{ record, finish: { field: whole, panels } }],
    bare,
    (_, failure) => {
      throw new Error(JSON.stringify(failure));
    },
  );
  expect(performance.now() - start).toBeLessThan(5000);
  expect(dressed.get(record)?.get("oak")).toBeDefined();
}, 15000);

test("rounded dressing must retain the original ordinary endpoint", () => {
  const x = -40;
  const endpoint = 33 + 2 ** -19 + 2 ** -47;
  const layout = rawLayout(building(), "full").layout;
  const face: WallFace = {
    ...southFace(layout),
    frame: { origin: [x, 0, 0], rotation: 0 },
    outline: rectangle(0, endpoint - x, 0, 3),
    cuts: [],
    flat: [],
    boundaries: [],
  };
  const points: Vec3[] = [
    [x, 0, 0],
    [endpoint, 0, 0],
    [endpoint, 0, 3],
    [x, 0, 3],
  ];
  expect(
    Math.fround(endpoint) - Math.fround(x + (endpoint - x)),
  ).toBeGreaterThan(1e-6);
  const control = makeDressings(
    [
      {
        record: ordinaryWall(
          {
            ...face,
            outline: rectangle(0, Math.fround(endpoint) - x, 0, 3),
          },
          points,
        ),
        finish: { field: whole, panels: [] },
      },
    ],
    bare,
    (_, failure) => {
      throw new Error(JSON.stringify(failure));
    },
  );
  expect(control.size).toBe(1);
  const failures: unknown[] = [];
  expect(
    makeDressings(
      [
        {
          record: ordinaryWall(face, points),
          finish: { field: whole, panels: [] },
        },
      ],
      bare,
      (_, failure) => failures.push(failure),
    ).size,
  ).toBe(0);
  expect(failures).toEqual([
    expect.objectContaining({
      message: expect.stringContaining("ordinary perimeter"),
    }),
  ]);
});

test("a reversal after float32 rounding leaves the whole wall face undressed", () => {
  const layout = rawLayout(building(), "full").layout;
  const face = {
    ...southFace(layout),
    frame: { origin: [0, 0, 2 ** 20] as Vec3, rotation: 0 },
    outline: rectangle(0, 4, 0, 3),
    cuts: [],
    flat: [],
    boundaries: [],
  };
  const outline: Ring = [
    [1, 0.56],
    [2, 1.07],
    [3, 1.59],
  ];
  expect(ringArea(outline)).toBeGreaterThan(0);
  expect(
    ringArea(outline.map(([x, z]) => [x, Math.fround(2 ** 20 + z)])),
  ).toBeLessThan(0);
  const failures: unknown[] = [];
  const buffers = makeDressings(
    [
      {
        record: ordinaryWall(
          face,
          face.outline.map(([x, z]) => [x, 0, 2 ** 20 + z]),
        ),
        finish: {
          field: whole,
          panels: [{ material: "oak", outline, projection: 0.03 }],
        },
      },
    ],
    bare,
    (_, reason) => failures.push(reason),
  );
  expect(buffers.size).toBe(0);
  expect(failures).toEqual([
    expect.objectContaining({
      message: expect.stringContaining("anticlockwise"),
    }),
  ]);
});

test("a flush panel cannot bend a rounded seam even when the area is preserved", () => {
  const layout = rawLayout(building(), "full").layout;
  const face = {
    ...southFace(layout),
    frame: { origin: [0, 0, 2 ** 20] as Vec3, rotation: 0 },
    outline: [
      [0, 0],
      [4, 0],
      [4, 2.125],
      [0, 2],
    ] as Ring,
    cuts: [],
    flat: [],
    boundaries: [],
  };
  const failures: unknown[] = [];
  const buffers = makeDressings(
    [
      {
        record: ordinaryWall(
          face,
          face.outline.map(([x, z]) => [x, 0, 2 ** 20 + z]),
        ),
        finish: {
          field: whole,
          panels: [{ material: "oak", outline: rectangle(1, 3, 1, 3) }],
        },
      },
    ],
    bare,
    (_, reason) => failures.push(reason),
  );
  expect(buffers.size).toBe(0);
  expect(failures).toEqual([
    expect.objectContaining({
      message: expect.stringContaining("ordinary perimeter"),
    }),
  ]);
});

test("a sloping verge reserves a band and leaves relief on both sides", () => {
  const source = building();
  const layout = rawLayout(source, "full").layout;
  const roof = layout.placements.find(
    (p) => p.group === "roof" && "facets" in p,
  );
  if (roof === undefined || !("facets" in roof))
    throw new Error("Missing roof");
  const face = {
    ...southFace(layout),
    frame: { origin: [0, 0, 0] as Vec3, rotation: 0 },
    outline: rectangle(0, 4, 0, 4),
    cuts: [],
    flat: [],
    boundaries: [],
  };
  reserveWallFaces(
    contextOf(source, "full"),
    [face],
    [
      {
        ...roof,
        frame: face.frame,
        facets: [
          {
            points: [
              [4, -0.03, 4],
              [0, -0.03, 0],
              [0, -1, 0],
            ],
            edges: ["verge", "wall", "wall"],
            below: "outside",
          },
        ],
      },
    ],
    { buffers: {}, pieces: [] },
  );
  const record = ordinaryWall(
    face,
    face.outline.map(([x, z]) => [x, 0, z]),
  );
  const buffers = makeDressings(
    [
      {
        record,
        finish: {
          field: whole,
          panels: [
            { material: "oak", outline: face.outline, projection: 0.05 },
          ],
        },
      },
    ],
    bare,
    (_, reason) => {
      throw new Error(JSON.stringify(reason));
    },
  );
  const panel = buffers.get(record)?.get("oak");
  if (panel === undefined) throw new Error("Missing panel");
  for (const [x, z] of [
    [1.7, 3.1],
    [3.2, 1.1],
  ]) {
    const projected = [];
    for (let i = 0; i < panel.indices.length; i += 3) {
      const points = panel.indices
        .slice(i, i + 3)
        .map((j) => panel.positions.slice(3 * j, 3 * j + 3) as Vec3);
      if (points.every((p) => p[1] < -0.049))
        projected.push(points.map(([u, , v]): [number, number] => [u, v]));
    }
    expect(
      projected.some((ring) => inRing([x as number, z as number], ring)),
    ).toBe(true);
  }
  expect(face.flat.some((ring) => inRing([2, 2.2], ring))).toBe(true);
});
const openings = {
  door: { on: "hall", edge: 0, at: 1.2, kind: "door", height: 2, width: 0.8 },
  window: {
    on: "hall",
    edge: 0,
    at: 4.8,
    kind: "window",
    head: "round",
    sill: 0.9,
    height: 1.6,
    width: 1.2,
    back: { width: 1.5, height: 1.7 },
  },
} satisfies BuildingEntry["openings"];
const south = (face: LookInput<WallFace>) =>
  face.feature === "hall:0" &&
  face.side === "outside" &&
  Math.abs(face.frame.rotation) < 1e-6 &&
  Math.abs(face.frame.origin[1] + 0.25) < 1e-6;

function southFace(layout: Layout): WallFace {
  const record = layout.wallFaces.find((r) => south(r.face));
  if (record === undefined) throw new Error("Missing south face of hall");
  return record.face;
}

test("an exterior gable is dressed across both rakes, an arch and a door notch", () => {
  const layout = layOut(building({ openings }), "full");
  const face = southFace(layout);
  expect(face.holes.map((h) => h.feature).sort()).toEqual(["door", "window"]);
  expect(face.cuts).toHaveLength(1);
  expect(face.outline.some((p) => p[1] > 4)).toBe(true);
  const built = checked(
    layout,
    look((face) =>
      south(face)
        ? {
            field: whole,
            panels: [
              {
                material: "oak",
                projection: 0.06,
                outline: rectangle(-1, 8, -1, 8),
              },
            ],
          }
        : undefined,
    ),
  );
  covering(built, face);
  expect(
    built.pieces.some(
      (p) =>
        p.feature === face.feature &&
        p.side === "inside" &&
        p.material === "masonry",
    ),
  ).toBe(true);
});

function flushGable(pitch: number, rotation: number) {
  const layout = layOut(
    building({
      origin: [9.37, 4.13],
      rotation,
      roofs: {
        roof: {
          kind: "pitched",
          outline: { rect: [0, 0, 7, 5] },
          eaves: "eaves",
          slopes: [null, pitch, null, pitch],
        },
      },
    }),
    "full",
  );
  const record = layout.wallFaces.find(
    ({ face }) => face.feature === "hall:0" && face.side === "outside",
  );
  if (record === undefined) throw new Error("Missing exterior gable");
  return { layout, face: record.face };
}

function checkFlushPanel(
  layout: Layout,
  face: WallFace,
  left: number,
  width: number,
  top: number,
) {
  const built = checked(
    layout,
    look((input) =>
      Bun.deepEquals(input, face)
        ? {
            field: whole,
            panels: [
              {
                material: "oak",
                outline: rectangle(left, left + width, 0, top),
              },
            ],
          }
        : undefined,
    ),
  );
  expect(
    built.missing.filter(({ feature }) => feature === face.feature),
    `Panel at ${left} m with width ${width} m`,
  ).toEqual([]);
  expect(built.pieces.some(({ material }) => material === "oak")).toBe(true);
  covering(built, face);
}

test("a flush panel crossing the lower end of a rake keeps its rounded seam", () => {
  const { layout, face } = flushGable(47, 0);
  const left = 5.658283579992711;
  const width = 0.19803619813174006;
  const top = Math.max(...face.outline.map(([, z]) => z)) + 1;
  const crossesRake = (x: number) =>
    ringSegments([face.outline]).some(([[ax, az], [bx, bz]]) => {
      if (az === bz || x <= Math.min(ax, bx) || x >= Math.max(ax, bx))
        return false;
      const height = az + ((x - ax) / (bx - ax)) * (bz - az);
      return height > 0 && height < top;
    });
  expect([left, left + width].every(crossesRake)).toBe(true);
  checkFlushPanel(layout, face, left, width, top);
});

test.each([19, 43, 47, 68])(
  "flush panels retain the perimeter of a %d-degree gable",
  (pitch) => {
    for (const rotation of [0, 31, 90, 143]) {
      const { layout, face } = flushGable(pitch, rotation);
      const span = Math.max(...face.outline.map(([x]) => x));
      const top = Math.max(...face.outline.map(([, z]) => z)) + 1;
      const random = randomOf(1409);
      for (let i = 0; i < 12; i++) {
        const left = ((i + random()) / 12) * span * 0.9;
        const width = (0.02 + random() * 0.08) * span;
        checkFlushPanel(layout, face, left, width, top);
      }
    }
  },
);

test("only visible panel edges and changes of relief subdivide the field", () => {
  const layout = layOut(building(), "full");
  const face = southFace(layout);
  face.flat = [];
  const count = (
    panels: { material: string; outline: Ring; projection?: number }[],
  ) => {
    const built = checked(
      layout,
      look((f) => (south(f) ? { field: whole, panels } : undefined)),
    );
    expect(built.missing.filter((m) => m.feature === face.feature)).toEqual([]);
    return covering(built, face).length;
  };
  const post = { material: "oak", outline: rectangle(2, 3, 0.3, 2.7) };
  const rail = (end: number) => ({
    material: "oak",
    outline: rectangle(1, end, 1, 1.5),
  });
  const plain = count([]);
  const framed = count([rail(2), post]);
  expect(count([rail(2.5), post])).toBe(framed);
  expect(count([rail(3), post])).toBe(framed);
  face.flat = [rectangle(0.5, 4, 1.8, 2.2)];
  expect(count([])).toBe(plain);
  expect(count([rail(2), post])).toBe(framed);
  expect(count([{ ...post, projection: 0.04 }])).toBeGreaterThan(count([post]));
});

test.each([0.032, 0.054])(
  "overlapping panels have one surface and one return with a rail at %f m",
  (projection) => {
    const layout = layOut(building(), "full");
    const face = southFace(layout);
    const built = checked(
      layout,
      look((face) =>
        south(face)
          ? {
              field: whole,
              panels: [
                {
                  material: "oak",
                  projection: 0.032,
                  outline: rectangle(2, 2.3, 0.5, 3.5),
                },
                {
                  material: "oak",
                  projection,
                  outline: rectangle(1, 5, 1.2, 1.4),
                  edge: { material: "plaster" },
                },
              ],
            }
          : undefined,
      ),
    );
    const triangles = covering(built, face);
    const returns = triangles.filter((points) =>
      points.every(([, , z]) => Math.abs(z - 1.2) < 1e-6),
    );
    const acrossPost = returns.filter((points) =>
      points.every(([x]) => x >= 2 - 1e-6 && x <= 2.3 + 1e-6),
    );
    expect(acrossPost).toHaveLength(projection === 0.032 ? 0 : 2);
    for (const points of acrossPost) {
      expect(Math.max(...points.map((p) => p[1]))).toBeCloseTo(-0.032, 6);
      expect(Math.min(...points.map((p) => p[1]))).toBeCloseTo(-projection, 6);
    }
  },
);

test("both sides of a partition can dress independently", () => {
  const layout = layOut(
    building({
      spaces: {
        hall: { ...room, outline: { rect: [0, 0, 4, 5] } },
        store: { ...room, outline: { rect: [4, 0, 3, 5] } },
      },
      roofs: {
        roof: { kind: "flat", outline: { rect: [0, 0, 7, 5] }, eaves: "eaves" },
      },
    }),
    "full",
  );
  const faces = layout.wallFaces
    .filter((r) => r.face.construction === "timber-frame")
    .map((r) => r.face);
  expect(faces).toHaveLength(2);
  expect(faces[0]?.run.id).toBe(faces[1]?.run.id);
  expect(faces.every((f) => f.side === "inside" && f.back === "inside")).toBe(
    true,
  );
  const built = checked(
    layout,
    look((f) =>
      f.construction === "timber-frame"
        ? {
            field: {
              material:
                f.frame.rotation === faces[0]?.frame.rotation
                  ? "oak"
                  : "plaster",
            },
            panels: [],
          }
        : undefined,
    ),
  );
  for (const material of ["oak", "plaster"])
    expect(built.pieces.filter((p) => p.material === material)).toHaveLength(1);
});

test("the order harness exercises a partition owner swap and rejects reversed holes", () => {
  const adjoining = building({
    spaces: {
      hall: { ...room, outline: { rect: [0, 0, 4, 5] } },
      store: { ...room, outline: { rect: [4, 0, 3, 5] } },
    },
    roofs: {
      roof: { kind: "flat", outline: { rect: [0, 0, 7, 5] }, eaves: "eaves" },
    },
  });
  const partition = (f: LookInput<WallFace>) =>
    f.construction === "timber-frame";
  checkSharedWallOrder(adjoining, ["hall", "store"], partition);
  expect(() =>
    checkSharedWallOrder(adjoining, ["hall", "store"], partition, (faces) =>
      faces.map((face) => ({ ...face, construction: "masonry" })),
    ),
  ).toThrow("Shared wall geometry or construction changed");
  expect(() =>
    checkSharedWallOrder(
      adjoining,
      ["hall", "store"],
      partition,
      undefined,
      (layout, [index]) => {
        const piece = index === undefined ? undefined : layout.pieces[index];
        if (piece === undefined || piece.count < 3)
          throw new Error("Missing shared wall triangle");
        piece.count -= 3;
      },
    ),
  ).toThrow("Shared wall shell triangles changed");

  const withHoles = building({ openings });
  const baseline = rawLayout(withHoles, "full");
  checkOrder(withHoles, "full", baseline);
  expect(() =>
    checkOrder(withHoles, "full", baseline, (faces) =>
      faces.map((face) => ({ ...face, holes: [...face.holes].reverse() })),
    ),
  ).toThrow("faces differ");
});

test("dressing harnesses reject missing coverage, flat relief and intersections in one piece", () => {
  const layout = rawLayout(building(), "full").layout;
  const target = layout.wallFaces.find(({ face }) => south(face));
  if (target === undefined) throw new Error("Missing face");
  const built = buildLayout(
    layout,
    look((face) =>
      south(face)
        ? {
            field: whole,
            panels: [
              {
                material: "oak",
                outline: rectangle(1, 3, 1, 2),
                projection: 0.02,
              },
              {
                material: "oak",
                outline: rectangle(2, 4, 1.3, 2.3),
                projection: 0.04,
              },
            ],
          }
        : undefined,
    ),
  );
  const coverageLayout = { ...layout, wallFaces: [target] };
  const isPanel = (material: string) => material === "oak";
  const triangles = trianglesOf(built.buffers, built.pieces);
  const panel = triangles.find(
    ({ piece, corners }) =>
      isPanel(piece.material) &&
      corners.every(([, y]) => Math.abs(y + 0.29) < 1e-6),
  );
  if (panel === undefined) throw new Error("Missing deep panel");
  const { piece } = panel;
  const cover = {
    ...built,
    pieces: built.pieces.map((p) =>
      p === piece ? { ...p, material: "plaster-panel" } : p,
    ),
    buffers: {
      ...built.buffers,
      "plaster-panel": built.buffers.oak as Model["buffers"][string],
    },
  };
  checkDressedCoverage(coverageLayout, cover, ["plaster"]);
  expect(() =>
    checkDressedCoverage(
      coverageLayout,
      {
        ...cover,
        pieces: cover.pieces.map((p) =>
          p.material === "plaster-panel"
            ? { ...p, start: p.start + 3, count: p.count - 3 }
            : p,
        ),
      },
      ["plaster"],
    ),
  ).toThrow();
  checkReliefIntersections(layout, built, isPanel, true);
  const flat = triangles.map((triangle) =>
    isPanel(triangle.piece.material)
      ? {
          ...triangle,
          corners: triangle.corners.map(([x, , z]): Vec3 => [
            x,
            -0.25,
            z,
          ]) as typeof triangle.corners,
        }
      : triangle,
  );
  expect(() =>
    checkReliefIntersections(layout, built, isPanel, true, flat),
  ).toThrow("Expected projected panel");

  const neighbour: typeof panel = {
    piece,
    corners: [
      [2.5, -0.3, 1.4],
      [2.5, -0.26, 1.4],
      [2.5, -0.28, 2],
    ],
  };
  expect(() =>
    checkReliefIntersections(layout, built, isPanel, true, [
      ...triangles,
      neighbour,
    ]),
  ).toThrow("intersects");
  const xs = panel.corners.map(([x]) => x);
  const wallX = (Math.min(...xs) + Math.max(...xs)) / 2 + 2;
  const wall = {
    piece: { ...piece, feature: "neighbour", material: "masonry" },
    corners: [
      [wallX, -0.4, 0],
      [wallX, -0.15, 0],
      [wallX, -0.29, 6],
    ] as typeof panel.corners,
  };
  checkReliefIntersections(layout, built, isPanel, true, [panel, wall]);
  const pushed = {
    ...panel,
    corners: panel.corners.map(([x, y, z]): Vec3 => [
      x + 2,
      y,
      z,
    ]) as typeof panel.corners,
  };
  expect(() =>
    checkReliefIntersections(layout, built, isPanel, true, [pushed, wall]),
  ).toThrow("of neighbour");

  const second = triangles.find(
    ({ piece, corners }) =>
      isPanel(piece.material) &&
      corners.every(([, y]) => Math.abs(y + 0.27) < 1e-6),
  );
  if (second === undefined) throw new Error("Missing shallow panel");
  const outward = {
    ...panel,
    // Push one corner to 80 mm, through the neighbouring face at 70 mm.
    corners: panel.corners.map(([x, y, z], i): Vec3 => [
      x,
      i === 0 ? -0.33 : y,
      z,
    ]) as typeof panel.corners,
  };
  const outsideWall = {
    piece: { ...wall.piece },
    corners: [
      [0, -0.32, 0],
      [7, -0.32, 0],
      [3.5, -0.32, 6],
    ] as typeof panel.corners,
  };
  checkReliefIntersections(layout, built, isPanel, true, [
    panel,
    second,
    outsideWall,
  ]);
  expect(() =>
    checkReliefIntersections(layout, built, isPanel, true, [
      outward,
      second,
      outsideWall,
    ]),
  ).toThrow("of neighbour");
  expect(() =>
    checkReliefIntersections(layout, built, isPanel, true, [outward, second]),
  ).toThrow("projection limit");
  const acrossReturn = {
    ...panel,
    corners: panel.corners.map(([x, y, z], i): Vec3 => {
      const end =
        target.face.frame.origin[0] +
        Math.max(...target.face.outline.map(([u]) => u));
      return [i === 0 ? end + 0.01 : x, y, z];
    }) as typeof panel.corners,
  };
  expect(() =>
    checkReliefIntersections(layout, built, isPanel, true, [
      acrossReturn,
      second,
    ]),
  ).toThrow("leaves its emitting face");
  const withoutSource = { ...panel, piece: { ...panel.piece } };
  expect(() =>
    checkReliefIntersections(layout, built, isPanel, true, [
      withoutSource,
      second,
    ]),
  ).toThrow("Unmatched panel triangle");
});

test("a projected cap cannot occupy a window cut", () => {
  const layout = rawLayout(building({ openings }), "full").layout;
  const face = southFace(layout);
  const built = buildLayout(
    layout,
    look((input) =>
      south(input)
        ? {
            field: whole,
            panels: [
              {
                material: "oak",
                outline: rectangle(3, 6, 0.5, 2.6),
                projection: 0.04,
              },
            ],
          }
        : undefined,
    ),
  );
  const isPanel = (material: string) => material === "oak";
  const triangles = trianglesOf(built.buffers, built.pieces);
  const { local, world } = faceFrame(face);
  const cap = triangles.find(
    ({ piece, corners }) =>
      isPanel(piece.material) &&
      corners.every((p) => Math.abs(local(p)[1] + 0.04) < 1e-6),
  );
  if (cap === undefined) throw new Error("Missing panel cap");
  checkReliefIntersections(layout, built, isPanel, true, triangles);
  const [x] = local([4.8, face.frame.origin[1], face.frame.origin[2]]);
  const footprint: Ring = [
    [x - 0.1, 1.2],
    [x + 0.1, 1.2],
    [x, 1.4],
  ];
  expect(footprint.every((p) => inRing(p, face.cuts[0] ?? []))).toBe(true);
  const inWindow = {
    ...cap,
    corners: footprint.map(([u, z]): Vec3 => {
      const [a, b, c] = world(u, z);
      return [a, b - 0.04, c];
    }) as typeof cap.corners,
  };
  expect(() =>
    checkReliefIntersections(
      layout,
      built,
      isPanel,
      true,
      triangles.map((triangle) => (triangle === cap ? inWindow : triangle)),
    ),
  ).toThrow("leaves its emitting face");
});

test("band projections meet across a shared edge and finish at a window jamb", () => {
  const layout = layOut(
    building({
      spaces: {
        hall: {
          ...room,
          outline: { rect: [0, 0, 7, 5] },
          edges: [
            {
              wall: "stone",
              bands: [{ from: 2.1, construction: "timber-frame" }],
            },
            null,
            null,
            null,
          ],
        },
      },
      openings,
    }),
    "full",
  );
  const faces = layout.wallFaces.filter((r) => south(r.face));
  expect(
    faces.filter((r) => r.face.holes.some((h) => h.feature === "window")),
  ).toHaveLength(2);
  const built = checked(
    layout,
    look((face) =>
      south(face)
        ? {
            field: whole,
            panels: [
              {
                material: "oak",
                projection: face.construction === "masonry" ? 0.02 : 0.05,
                outline: rectangle(-1, 8, -1, 9),
              },
            ],
          }
        : undefined,
    ),
  );
  const seam = trianglesOf(
    built.buffers,
    built.pieces.filter((p) => p.material === "oak"),
  ).filter(({ corners }) =>
    corners.every((p) => Math.abs(p[2] - 2.1) < 1e-6 && p[1] < -0.26),
  );
  expect(seam.length).toBeGreaterThan(0);
  for (const { corners } of seam)
    expect(Math.max(...corners.map((p) => p[1]))).toBeCloseTo(-0.27, 6);
});

test("invalid dressings fall back to the entire ordinary shell", () => {
  const layout = layOut(building({ openings }), "full");
  const ordinary = checked(layout, bare);
  const polygon = rectangle(1, 3, 1, 3);
  const invalid: NonNullable<Construction["dress"]>[] = [
    () => {
      throw new Error("fixture failure");
    },
    () => ({ field: { material: "missing" }, panels: [] }),
    () => ({
      field: whole,
      panels: [
        {
          material: "oak",
          outline: [
            [0, 0],
            [2, 2],
            [2, 0],
            [0, 3],
          ],
        },
      ],
    }),
    () => ({
      field: whole,
      panels: [{ material: "oak", outline: polygon, projection: 0.0600001 }],
    }),
    () => ({ field: { ...whole, uv: () => [NaN, 0] }, panels: [] }),
    () => ({
      field: {
        ...whole,
        colour: () => {
          throw new Error("colour");
        },
      },
      panels: [],
    }),
  ];
  for (const [i, dress] of invalid.entries()) {
    const built = checked(
      layout,
      look((face) => (south(face) ? dress(face) : undefined)),
    );
    expect(built.buffers).toEqual(ordinary.buffers);
    expect(built.pieces).toEqual(ordinary.pieces);
    expect(built.missing).toContainEqual({
      feature: "hall:0",
      kind: "masonry",
      wall: expect.objectContaining({
        face: southFace(layout).face,
        side: "outside",
      }),
      reason: {
        type: i === 0 ? "threw" : "invalid",
        message: expect.any(String),
      },
    });
  }
  const { wallFaces: _, ...legacy } = layout;
  expect(buildLayout(legacy as Layout, bare)).toEqual(ordinary);
});

test("framing is deterministic when openings are reordered and is flush at reduced detail", () => {
  const layout = layOut(building({ openings }), "full");
  const reversed = layOut(
    building({ openings: { window: openings.window, door: openings.door } }),
    "full",
  );
  const a = southFace(layout);
  const b = southFace(reversed);
  expect(b.run).toEqual(a.run);
  expect(frame(b)).toEqual(frame(a));
  const inputs: LookInput<WallFace>["holes"][] = [];
  const orderSensitive = look((face) => {
    if (!south(face)) return undefined;
    inputs.push(face.holes);
    return {
      field: {
        material: face.holes[0]?.feature === "door" ? "oak" : "plaster",
      },
      panels: [],
    };
  });
  for (const order of [layout, reversed])
    expect(buildLayout(order, orderSensitive).buffers.oak).toBeDefined();
  expect(inputs).toEqual([a.holes, a.holes]);
  expect(a.holes.map((h) => h.feature)).toEqual(["door", "window"]);
  const dressed = checked(layout, frameLook);
  expect(dressed.buffers.oak).toBeDefined();
  const { layout: reduced } = layOutAsFarAsBuilt(
    building({ openings }),
    "reduced",
  );
  expect(reduced.wallFaces.every((r) => r.face.projection === 0)).toBe(true);
  const reducedModel = checked(
    reduced,
    look((face) => (south(face) ? frame(face) : undefined)),
  );
  covering(reducedModel, southFace(reduced));
});

function gardenWall(path: FreeWall["path"], thickness = 0.3): FreeWall {
  return { path, thickness, construction: "masonry", top: 2.4 };
}

test("finish callbacks receive frozen points and normals", () => {
  const layout = layOut(building(), "full");
  const dress = (mutateUv: boolean, mutateColour: boolean) =>
    look((face) =>
      south(face)
        ? {
            field: {
              material: "oak",
              uv: (p, n) => {
                if (mutateUv) {
                  expect(() => {
                    // @ts-expect-error Look inputs are readonly.
                    p[2] += 1;
                  }).toThrow(TypeError);
                  expect(() => {
                    // @ts-expect-error Look inputs are readonly.
                    n[1] = 0;
                  }).toThrow(TypeError);
                }
                return [0, 0];
              },
              colour: (p) => {
                if (mutateColour)
                  expect(() => {
                    // @ts-expect-error Look inputs are readonly.
                    p[2] += 1;
                  }).toThrow(TypeError);
                return [1, 1, 1];
              },
            },
            panels: [],
          }
        : undefined,
    );
  const expected = checked(layout, dress(false, false));
  expect(checked(layout, dress(true, false))).toEqual(expected);
  expect(checked(layout, dress(false, true))).toEqual(expected);
});

test("look callbacks cannot change wall faces or placements", () => {
  const layout = layOut(building({ openings }), "full");
  function tryEveryMember(value: unknown): void {
    if (value === null || typeof value !== "object") return;
    expect(Object.isFrozen(value)).toBe(true);
    for (const [name, child] of Object.entries(value)) {
      expect(Reflect.set(value, name, undefined)).toBe(false);
      tryEveryMember(child);
    }
  }
  const make = () => {};
  const expected = buildLayout(layout, {
    ...bare,
    kinds: { opening: { door: { make } } },
  });
  const actual = buildLayout(layout, {
    ...look((face) => {
      tryEveryMember(face);
      expect(() => {
        // @ts-expect-error The input frame is readonly.
        face.frame.origin[0] = 10;
      }).toThrow(TypeError);
      expect(() => {
        // @ts-expect-error The input outline is readonly.
        face.outline.push([1, 1]);
      }).toThrow(TypeError);
      return undefined;
    }),
    kinds: {
      opening: {
        door: {
          make(placement) {
            tryEveryMember(placement);
            expect(() => {
              // @ts-expect-error The input placement is readonly.
              placement.feature = "other";
            }).toThrow(TypeError);
            expect(() => {
              // @ts-expect-error The input hole profile is readonly.
              placement.hole.filling.push([1, 1]);
            }).toThrow(TypeError);
          },
        },
      },
    },
  });
  expect(actual).toEqual(expected);
});

test("dressing reports thrown values and rejects float32 overflow before conversion", () => {
  const layout = layOut(building(), "full");
  const expected = buildLayout(layout, bare);
  for (const [type, message, dress] of [
    [
      "threw",
      "dress threw a string",
      () => {
        throw "dress threw a string";
      },
    ],
    [
      "invalid",
      "UV threw a string",
      () => ({
        field: {
          ...whole,
          uv: () => {
            throw "UV threw a string";
          },
        },
        panels: [],
      }),
    ],
    [
      "invalid",
      "outside float32 range",
      () => ({
        field: { ...whole, uv: (): [number, number] => [1e40, 0] },
        panels: [],
      }),
    ],
  ] as const) {
    const actual = buildLayout(
      layout,
      look((face) => (south(face) ? dress() : undefined)),
    );
    expect(actual.pieces).toEqual(expected.pieces);
    expect(actual.buffers).toEqual(expected.buffers);
    expect(actual.missing).toContainEqual({
      feature: "hall:0",
      kind: "masonry",
      wall: expect.objectContaining({ frame: southFace(layout).frame }),
      reason: { type, message: expect.stringContaining(message) },
    });
    const diagnostic = actual.missing.map(formatMissingKind).join("\n");
    expect(diagnostic).toContain(
      type === "threw" ? "dress threw" : "invalid dressing",
    );
    expect(diagnostic).toContain(southFace(layout).frame.origin.join(", "));
  }
});

test("a bridge between rings preserves their combined area in either input order", () => {
  const segments: [Ring[number], Ring[number]][] = [
    [
      [4, 4],
      [4, 2],
    ],
    [
      [2, 2],
      [0, 0],
    ],
    [
      [0, 10],
      [0, 0],
    ],
    [
      [0, 0],
      [10, 0],
    ],
    [
      [10, 0],
      [10, 10],
    ],
    [
      [10, 10],
      [0, 10],
    ],
    [
      [4, 2],
      [2, 2],
    ],
    [
      [2, 2],
      [2, 4],
    ],
    [
      [2, 4],
      [4, 4],
    ],
  ];
  for (const order of [segments, [...segments].reverse()]) {
    const areas = arrange(order).map(({ triangles }) =>
      triangles.reduce((area, triangle) => area + ringArea(triangle) / 2, 0),
    );
    expect(areas).toEqual([4, 96]);
  }
});

test("a narrow panel near the foot covers its region exactly once", () => {
  const layout = layOut(
    model(
      fileWith(
        {},
        {
          walls: {
            screen: gardenWall([
              [0, 0],
              [5, 0],
            ]),
          },
        },
      ),
    ),
    "full",
  );
  const built = buildLayout(
    layout,
    look((face) =>
      face.face === "right"
        ? {
            field: whole,
            panels: [
              {
                material: "oak",
                outline: rectangle(2, 3, 0.000005, 0.000025),
                projection: 0.03,
              },
            ],
          }
        : undefined,
    ),
  );
  expect(built.missing.filter((m) => m.feature === "screen")).toEqual([]);
  const face = layout.wallFaces.find((r) => r.face.face === "right")?.face;
  if (face === undefined) throw new Error("Missing screen face");
  const triangles = covering(built, face);
  const covers = triangles.filter((points) =>
    inRing(
      [2.37, 0.000016],
      points.map(([x, , z]) => [x, z]),
    ),
  );
  expect(covers).toHaveLength(1);
  expect(covers[0]?.[0]?.[1]).toBeCloseTo(-0.03, 5);
});

test("relief below the eaves clears the built roof soffit and fascia", () => {
  const layout = layOut(
    building({
      roofs: {
        roof: {
          kind: "pitched",
          outline: { rect: [0, 0, 7, 5] },
          eaves: "eaves",
          slopes: [45, null, 45, null],
          overhang: 0.29,
        },
      },
    }),
    "full",
  );
  const style: Look = {
    ...plain,
    materials: { ...plain.materials, oak: { colour: [0.4, 0.3, 0.2] } },
    constructions: {
      ...plain.constructions,
      masonry: {
        material: "masonry",
        dress: (face) =>
          south(face)
            ? {
                field: { material: "masonry" },
                panels: [
                  {
                    material: "oak",
                    outline: rectangle(2, 3, 1, 4),
                    projection: 0.03,
                  },
                ],
              }
            : undefined,
      },
    },
  };
  const built = checked(layout, style);
  expect(built.missing).toEqual([]);
  const roof = trianglesOf(
    built.buffers,
    built.pieces.filter((p) => p.part === "roof"),
  );
  const soffit = roof.find(
    ({ corners }) =>
      corners.every(([, y, z]) => y <= 1e-6 && Math.abs(z - y - 3) < 1e-6) &&
      corners.some(([, y]) => y < -0.28),
  );
  if (soffit === undefined) throw new Error("Missing overhang soffit");
  const fascia = roof.find(
    ({ corners }) =>
      corners.every(([, y]) => Math.abs(y + 0.29) < 1e-6) &&
      corners.some(([, , z]) => z > 2.72),
  );
  expect(fascia).toBeDefined();
  const wall = trianglesOf(
    built.buffers,
    built.pieces.filter((p) => p.material === "oak"),
  );
  expect(wall.some(({ corners }) => corners.every(([, y]) => y < -0.279))).toBe(
    true,
  );
  for (const { corners } of wall.filter(({ corners }) =>
    corners.some(([, y]) => y < -0.250001),
  )) {
    for (const [, y, z] of corners) {
      expect(y).toBeGreaterThan(-0.29);
      expect(z).toBeLessThan(3 + y);
    }
  }
});

test("relief inside an open roof outline clears the built soffit", () => {
  const layout = layOut(
    building({
      roofs: {
        roof: {
          kind: "pitched",
          over: "hall",
          eaves: 3,
          slopes: [45, null, 45, null],
        },
      },
      walls: {
        screen: {
          ...gardenWall([
            [1, 1],
            [6, 1],
          ]),
          top: 3.84,
        },
      },
    }),
    "full",
  );
  const screen = ({ feature, face }: LookInput<WallFace>) =>
    feature === "screen" && face === "right";
  const built = checked(layout, {
    ...plain,
    materials: { ...plain.materials, oak: { colour: [0.4, 0.3, 0.2] } },
    constructions: {
      ...plain.constructions,
      masonry: {
        material: "masonry",
        dress: (face) =>
          screen(face)
            ? {
                field: { material: "masonry" },
                panels: [
                  {
                    material: "oak",
                    outline: rectangle(1, 4, 3, 4),
                    projection: 0.03,
                  },
                ],
              }
            : undefined,
      },
    },
  });
  const face = layout.wallFaces.find((r) => screen(r.face))?.face;
  expect(face?.frame.origin[1]).toBeCloseTo(0.85, 6);
  expect(face?.flat.some((ring) => inRing([2, 3.83], ring))).toBe(true);
  const soffit = trianglesOf(
    built.buffers,
    built.pieces.filter((p) => p.part === "roof"),
  ).filter(({ corners }) =>
    corners.every(([, y, z]) => Math.abs(z - 3 - y) < 1e-6),
  );
  expect(soffit.length).toBeGreaterThan(0);
  const panels = trianglesOf(
    built.buffers,
    built.pieces.filter((p) => p.material === "oak"),
  );
  expect(panels.some(({ corners }) => corners.every(([, y]) => y < 0.83))).toBe(
    true,
  );
  for (const { corners } of panels)
    for (const [, y, z] of corners) expect(z).toBeLessThan(3 + y);
});

test("both sides of a freestanding screen in a room have inside marks", () => {
  const layout = layOut(
    building({
      walls: {
        screen: gardenWall([
          [2, 2],
          [5, 2],
        ]),
      },
    }),
    "full",
  );
  const faces = layout.wallFaces.filter(
    ({ face }) => face.feature === "screen",
  );
  expect(faces).toHaveLength(2);
  for (const { face } of faces)
    expect(face).toMatchObject({ side: "inside", back: "inside" });
});

test("facets on both sides of an arc share stations and reserve ends for the terminals", () => {
  const path: FreeWall["path"] = [
    [0, 0, 1],
    [5, 0],
  ];
  const length = pathEdges(path, false)[0]?.length;
  const layout = layOut(
    model(
      fileWith(
        {},
        {
          walls: { screen: gardenWall(path) },
        },
      ),
    ),
    "full",
  );
  const faces = layout.wallFaces
    .map(({ face }) => face)
    .filter((face) => face.feature === "screen");
  expect(new Set(faces.map(({ run }) => run.id)).size).toBe(1);
  expect(new Set(faces.map(({ run }) => run.seed)).size).toBe(1);
  const intervals = (side: "left" | "right") =>
    faces
      .filter((f) => f.face === side)
      .map((face): [number, number] => {
        const { run } = face;
        expect(run.length).toBeCloseTo(length ?? 0, 6);
        expect(run.direction).toBe(side === "left" ? -1 : 1);
        const station = (x: number) =>
          run.start + run.direction * run.scale * x;
        const ends = face.boundaries.filter(
          (b) => b.kind === "end" || b.kind === "seam",
        );
        expect(ends).toHaveLength(2);
        for (const { kind, points } of ends) {
          const point = points[0];
          if (point === undefined) throw new Error("Missing boundary point");
          const s = station(point[0]);
          expect(kind).toBe(s < 1e-6 || s > run.length - 1e-6 ? "end" : "seam");
        }
        const start = station(0);
        const end = station(Math.max(...face.outline.map(([x]) => x)));
        return [Math.min(start, end), Math.max(start, end)];
      })
      .sort((a, b) => a[0] - b[0]);
  const left = intervals("left");
  const right = intervals("right");
  expect(left.length).toBeGreaterThan(2);
  expect(right).toHaveLength(left.length);
  let previous = 0;
  for (const [i, [start, end]] of left.entries()) {
    const opposite = right[i];
    if (opposite === undefined) throw new Error("Missing opposite facet");
    expect(start).toBeCloseTo(previous, 5);
    expect(start).toBeCloseTo(opposite[0], 5);
    expect(end).toBeCloseTo(opposite[1], 5);
    previous = end;
  }
});

test("the facet trimmed at an arc junction shares a station with its preceding facet", () => {
  const path: FreeWall["path"] = [
    [0, 0, 1],
    [5, 0],
    [8, 0],
  ];
  const [arc] = pathEdges(path, false);
  if (arc === undefined) throw new Error("Missing arc");
  const layout = layOut(
    model(fileWith({}, { walls: { screen: gardenWall(path) } })),
    "full",
  );
  const ends = layout.wallFaces.flatMap(({ face }) =>
    face.feature === "screen" &&
    face.face === "right" &&
    Math.abs(face.run.length - arc.length) < 1e-6
      ? face.boundaries.flatMap(({ kind, points }) =>
          kind === "end" || kind === "seam"
            ? [
                {
                  kind,
                  station:
                    face.run.start +
                    (points[0] as Ring[number])[0] *
                      face.run.direction *
                      face.run.scale,
                },
              ]
            : [],
        )
      : [],
  );
  const seam = ends.filter(({ station }) => Math.abs(station - 5.131) < 0.001);
  expect(seam.map(({ kind }) => kind)).toEqual(["seam", "seam"]);
  expect(seam[0]?.station).toBeCloseTo(seam[1]?.station ?? Infinity, 5);
  expect(
    ends.some(({ station }) => Math.abs(station - arc.length) < 1e-5),
  ).toBe(true);
});

test("curved free walls preserve stations on both sides of seeded junctions", () => {
  for (const seed of [41, 79, 163, 227, 353, 479, 577, 683]) {
    const random = randomOf(seed * 7919);
    const length = Math.round(4000 + random() * 3000) / 1000;
    const sag =
      (Math.round(400 + random() * 1000) / 1000) * (seed % 3 === 0 ? -1 : 1);
    const arc: FreeWall["path"] = [
      [0, 0, sag],
      [length, 0],
    ];
    const path: FreeWall["path"] = [
      ...(seed % 3 !== 1 ? [[-2, -1] as [number, number]] : []),
      ...arc,
      ...(seed % 3 !== 2 ? [[length + 2, 1] as [number, number]] : []),
    ];
    const [edge] = pathEdges(arc, false);
    const layout = layOut(
      model(fileWith({}, { walls: { screen: gardenWall(path) } })),
      "full",
    );
    const facets = layout.wallFaces
      .map(({ face }) => face)
      .filter(({ run }) => Math.abs(run.length - (edge?.length ?? 0)) < 1e-6);
    for (const side of ["left", "right"] as const) {
      const selected = facets.filter((face) => face.face === side);
      expect(selected.length, `seed ${seed}, ${side}`).toBeGreaterThan(2);
      const ends = selected.flatMap((face) =>
        face.boundaries
          .filter(({ kind }) => kind === "end" || kind === "seam")
          .map(({ kind, points }) => {
            const x = points[0]?.[0] ?? NaN;
            return {
              face,
              kind,
              point: faceFrame(face).world(x, 0),
              station: face.run.start + x * face.run.direction * face.run.scale,
            };
          }),
      );
      expect(
        ends.filter(({ kind }) => kind === "end"),
        `seed ${seed}, ${side}`,
      ).toHaveLength(2);
      for (const end of ends) {
        const adjoining = ends.find(
          (other) =>
            other.face !== end.face &&
            Math.hypot(
              end.point[0] - other.point[0],
              end.point[1] - other.point[1],
            ) < 2e-5,
        );
        const label = `seed ${seed}, ${side}, station ${end.station}`;
        expect(end.kind, label).toBe(adjoining === undefined ? "end" : "seam");
        if (adjoining !== undefined)
          expect(Math.abs(end.station - adjoining.station), label).toBeLessThan(
            2e-5,
          );
      }
    }
  }
});

test.each(["apron", "yard"])(
  "the owning edge sets the run direction beside %s",
  (neighbour) => {
    const layout = layOut(
      building({
        spaces: {
          [neighbour]: {
            ...room,
            outline: { rect: [0, -5, 7, 5] },
            ceiling: { kind: "flat", top: 3 },
          },
          hall: {
            ...room,
            outline: { rect: [0, 0, 7, 5] },
            edges: ["stone", null, null, null],
          },
        },
        roofs: {
          roof: { kind: "flat", over: "hall", eaves: 3 },
          "apron-roof": { kind: "flat", over: neighbour, eaves: 3 },
        },
      }),
      "full",
    );
    const face = layout.wallFaces.find(
      ({ face }) => face.feature === "hall:0" && face.frame.rotation === 0,
    )?.face;
    expect(face?.run).toMatchObject({ direction: 1, length: 7 });
  },
);

test("a straight run joins aligned walls with disjoint height ranges", () => {
  const layout = layOut(
    building({
      levels: { ground: 0, first: 5 },
      spaces: {
        low: { ...room, outline: { rect: [0, 0, 4, 4] } },
        high: { ...room, level: "first", outline: { rect: [4, 0, 4, 4] } },
      },
      roofs: {
        "low-roof": { kind: "flat", over: "low", eaves: 3 },
        "high-roof": { kind: "flat", over: "high", eaves: 8 },
      },
    }),
    "full",
  );
  const low = layout.wallFaces.find(
    ({ face }) => face.feature === "low:0" && face.frame.rotation === 0,
  )?.face;
  const high = layout.wallFaces.find(
    ({ face }) => face.feature === "high:0" && face.frame.rotation === 0,
  )?.face;
  if (low === undefined || high === undefined)
    throw new Error("Missing aligned walls");
  expect(
    low.frame.origin[2] + Math.max(...low.outline.map(([, z]) => z)),
  ).toBeLessThan(high.frame.origin[2]);
  expect(low.run).toMatchObject({
    id: high.run.id,
    seed: high.run.seed,
    length: 8,
  });
});

test("wall dressings in a wing receive the building's placement seed", () => {
  const layout = layOut(
    building({
      wings: {
        annex: {
          origin: [12, 0],
          spaces: { workshop: { ...room, outline: { rect: [0, 0, 5, 5] } } },
          roofs: { "annex-roof": { kind: "flat", over: "workshop", eaves: 3 } },
        },
      },
    }),
    "full",
  );
  const seen: LookInput<WallFace>[] = [];
  buildLayout(
    layout,
    look((face) => {
      if (face.feature.startsWith("workshop:")) seen.push(face);
      return undefined;
    }),
  );
  expect(seen.length).toBeGreaterThan(0);
  for (const face of seen)
    expect(face).toMatchObject({
      building: "house",
      buildingSeed: seedOf("house"),
    });
  expect(
    layout.placements.find((p) => p.feature === "annex-roof"),
  ).toMatchObject({
    building: "house",
    buildingSeed: seedOf("house"),
  });
});

test.each([
  {
    name: "right-angle",
    point: [0, 5],
    kind: "corner",
    thickness: 0.3,
    tee: false,
  },
  { name: "acute", point: [-4, 3], kind: "corner", thickness: 0.3, tee: false },
  { name: "obtuse", point: [4, 3], kind: "corner", thickness: 0.3, tee: false },
  { name: "tee", point: [0, 5], kind: "tee", thickness: 0.3, tee: true },
  {
    name: "thickness step",
    point: [5, 0],
    kind: "continuation",
    thickness: 0.5,
    tee: false,
  },
] as const)(
  "the $name junction shares its identifier and keeps relief clear",
  ({ point, kind, thickness, tee }) => {
    const layout = layOut(
      model(
        fileWith(
          {},
          {
            walls: {
              west: gardenWall([[-5, 0], tee ? [5, 0] : [0, 0]]),
              other: gardenWall([[0, 0], [...point]], thickness),
            },
          },
        ),
      ),
      "full",
    );
    const occurrences = layout.wallFaces.flatMap(({ face }) =>
      face.junctions
        .filter((j) => j.kind === kind)
        .map((j) => ({ face, junction: j })),
    );
    expect(occurrences.length).toBeGreaterThanOrEqual(4);
    expect(new Set(occurrences.map((o) => o.junction.id)).size).toBe(1);
    expect(new Set(occurrences.map((o) => o.junction.seed)).size).toBe(1);
    expect(occurrences.some((o) => o.face.flat.length > 0)).toBe(true);
    if (thickness !== 0.3)
      expect(
        occurrences.some((o) =>
          o.face.boundaries.some((b) => b.kind === "step"),
        ),
      ).toBe(true);
    const built = checked(
      layout,
      look((face) => ({
        field: whole,
        panels: [
          {
            material: "oak",
            projection: face.projection,
            outline: rectangle(-1, 11, 0.4, 1.8),
          },
        ],
      })),
    );
    expect(built.buffers.oak).toBeDefined();

    // A horizontal cut through the relief should have no crossings or overlapping segments.
    const z = 1.234;
    const spans = trianglesOf(
      built.buffers,
      built.pieces.filter((p) => ["oak", "plaster"].includes(p.material)),
    ).flatMap(({ corners }) => {
      const points = corners.flatMap((p, i) => {
        const q = corners[(i + 1) % 3] as Vec3;
        if ((p[2] - z) * (q[2] - z) >= 0) return [];
        const t = (z - p[2]) / (q[2] - p[2]);
        return [
          [p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])] as [
            number,
            number,
          ],
        ];
      });
      return points.length === 2
        ? [
            segment(
              points[0] as [number, number],
              points[1] as [number, number],
            ),
          ]
        : [];
    });
    for (const [i, a] of spans.entries()) {
      for (const b of spans.slice(i + 1)) {
        const u = normalise(sub(a.end, a.start)),
          v = normalise(sub(b.end, b.start));
        const gap = sub(b.start, a.start);
        const determinant = cross(u, v);
        const tolerance = 1e-5;
        if (Math.abs(determinant) < tolerance) {
          if (Math.abs(cross(u, gap)) > tolerance) continue;
          const t = dot(u, gap),
            q = dot(u, sub(b.end, a.start));
          expect(
            Math.min(a.length, Math.max(t, q)) - Math.max(0, Math.min(t, q)),
          ).toBeLessThanOrEqual(tolerance);
          continue;
        }
        const t = cross(gap, v) / determinant,
          q = cross(gap, u) / determinant;
        if (
          t < -tolerance ||
          q < -tolerance ||
          t > a.length + tolerance ||
          q > b.length + tolerance
        )
          continue;
        expect(
          Math.min(Math.abs(t), Math.abs(a.length - t)),
        ).toBeLessThanOrEqual(tolerance);
        expect(
          Math.min(Math.abs(q), Math.abs(b.length - q)),
        ).toBeLessThanOrEqual(tolerance);
      }
    }
  },
);

test("placement reservations and a party wall's far face are flat", () => {
  const layout = layOut(
    building({
      spaces: {
        hall: {
          ...room,
          outline: { rect: [0, 0, 7, 5] },
          edges: [null, "neighbour", null, null],
        },
      },
      courses: {
        course: { on: "hall", edges: [0], kind: "string-course", height: 2.7 },
      },
      supports: {
        support: {
          on: "hall",
          edge: 0,
          at: 2,
          kind: "pilaster",
          width: 0.4,
          height: 1.2,
          projection: 0.15,
        },
      },
      fixtures: {
        lamp: {
          on: "hall",
          edge: 0,
          at: 4,
          kind: "lamp",
          width: 0.2,
          depth: 0.15,
          height: 0.3,
          base: 1.4,
        },
      },
    }),
    "full",
  );
  const outside = southFace(layout);
  for (const p of [
    [2.25, 0.8],
    [4.25, 1.5],
    [3, 2.8],
  ] as const)
    expect(outside.flat.some((r) => inRing([...p], r))).toBe(true);
  const far = layout.wallFaces.filter((r) => r.face.party);
  expect(far.length).toBeGreaterThan(0);
  expect(far.every((r) => r.face.projection === 0)).toBe(true);
  const built = checked(
    layout,
    look((face) => ({
      field: whole,
      panels: [
        {
          material: "oak",
          projection: face.projection,
          outline: rectangle(-1, 9, -1, 9),
        },
      ],
    })),
  );
  for (const record of far) {
    const { face } = record;
    const triangles = trianglesOf(
      built.buffers,
      built.pieces.filter(
        (p) =>
          p.part === "party" &&
          p.feature === face.feature &&
          p.material === "oak",
      ),
    );
    expect(
      triangles.some(({ corners }) =>
        corners.every((p) => Math.abs(local(face, p)[1]) < 1e-6),
      ),
    ).toBe(true);
  }
});

function jettied(ceilingOffset: number) {
  return layOut(
    building({
      levels: { ground: 0, first: 3, eaves: 6 },
      spaces: {
        hall: {
          level: "ground",
          outline: { rect: [0, 1, 7, 4] },
          ceiling: {
            kind: "flat",
            top: { level: "first", offset: ceilingOffset },
          },
        },
        loft: {
          level: "first",
          outline: { rect: [0, 0, 7, 5] },
          ceiling: { kind: "flat", top: { level: "eaves", offset: -0.3 } },
        },
      },
      roofs: { roof: { kind: "flat", over: "loft", eaves: "eaves" } },
    }),
    "full",
  );
}

describe("a jetty", () => {
  let laidOut: ReturnType<typeof jettied> | undefined;
  const layout = () => (laidOut ??= jettied(-0.3));
  test("describes the offset", () => {
    const changes = layout().wallFaces.flatMap((r) =>
      r.face.boundaries.filter((b) => b.kind === "jetty"),
    );
    expect(changes.some((b) => Math.abs((b.offset ?? 0) - 1) < 1e-6)).toBe(
      true,
    );
    expect(changes.some((b) => Math.abs((b.offset ?? 0) + 1) < 1e-6)).toBe(
      true,
    );
  });
  test.each([
    ["bare", bare],
    ["timber-framed", frameLook],
  ])("leaves the ledge clear with a %s look", (_, look) => {
    checked(layout(), look);
  });
});

test("a jettied slab over the street uses the local underside rather than the ceiling below", () => {
  const layout = jettied(-0.4);
  const loftFace = layout.wallFaces.find(
    ({ face }) =>
      face.feature.startsWith("loft:0") &&
      face.side === "outside" &&
      Math.abs(face.frame.origin[1] + 0.25) < 1e-6 &&
      face.storeys.some((s) => s.space === "loft"),
  )?.face;
  const loft = loftFace?.storeys.find((s) => s.space === "loft");
  if (loftFace === undefined || loft === undefined)
    throw new Error("Missing loft storey");
  expect(loft.underside.length).toBeGreaterThan(1);
  for (const [, z] of loft.underside)
    expect(z + loftFace.frame.origin[2]).toBeCloseTo(2.7, 6);
  const built = checked(layout, bare);
  const slabs = trianglesOf(
    built.buffers,
    built.pieces.filter((p) => p.feature === "loft" && p.part === "slab"),
  );
  const street = slabs.filter(({ corners }) =>
    corners.every(([, y, z]) => y < 1 && Math.abs(z - corners[0][2]) < 1e-6),
  );
  expect(street.length).toBeGreaterThan(0);
  for (const { corners } of street)
    for (const [, , z] of corners) expect(z).toBeCloseTo(2.7, 6);
});

test.each([3, 0.004])(
  "an enclosed roof bearing region %p m wide has four slab risers",
  (width) => {
    const source = building({
      levels: { first: 3, eaves: 6 },
      spaces: {
        loft: {
          ...room,
          level: "first",
          outline: { rect: [...room.outline.rect] },
        },
      },
      roofs: {
        upper: { kind: "flat", over: "loft", eaves: "eaves" },
        bearing: {
          kind: "flat",
          outline: { rect: [2, 1, width, 3] },
          eaves: 2.8,
        },
      },
    });
    const { layout } = rawLayout(source, "full");
    const risers = trianglesOf(
      layout.buffers,
      layout.pieces.filter(
        ({ feature, part }) => feature === "loft" && part === "slab",
      ),
    ).filter(
      ({ corners }) =>
        Math.min(...corners.map((p) => p[2])) < 2.71 &&
        Math.max(...corners.map((p) => p[2])) > 2.79 &&
        corners.every((p) => p[2] < 2.81),
    );
    for (const [axis, at] of [
      [0, 2],
      [0, 2 + width],
      [1, 1],
      [1, 4],
    ] as const) {
      const side = risers.filter(({ corners }) =>
        corners.every((p) => Math.abs(p[axis] - at) < 1e-6),
      );
      const area = side.reduce((sum, { corners: [a, b, c] }) => {
        const u = 1 - axis;
        return (
          sum +
          Math.abs(
            ((b[u] as number) - (a[u] as number)) * (c[2] - a[2]) -
              ((c[u] as number) - (a[u] as number)) * (b[2] - a[2]),
          ) /
            2
        );
      }, 0);
      expect(area).toBeCloseTo((axis === 0 ? 3 : width) * 0.1, 5);
    }
  },
);

test("an oblique ceiling support changes the underside at the sample line", () => {
  const source = building({
    levels: { ground: 0, first: 3, eaves: 6 },
    spaces: {
      hall: {
        level: "ground",
        outline: {
          points: [
            [1, -1],
            [7, -1],
            [7, 2],
            [4, 2],
          ],
        },
        ceiling: { kind: "flat", top: 2.6 },
      },
      loft: {
        ...room,
        level: "first",
        outline: { rect: [...room.outline.rect] },
      },
    },
    roofs: { upper: { kind: "flat", over: "loft", eaves: "eaves" } },
  });
  const { layout } = rawLayout(source, "full");
  const face = layout.wallFaces.find(
    ({ face }) =>
      face.storeys.some(({ space }) => space === "loft") &&
      face.frame.rotation === 0 &&
      Math.abs(face.frame.origin[1] + 0.25) < 1e-6 &&
      face.frame.origin[0] > 2,
  )?.face;
  if (face === undefined) throw new Error("Missing loft face");
  const storey = face.storeys.find(({ space }) => space === "loft");
  if (storey === undefined) throw new Error("Missing loft storey");
  const y = face.frame.origin[1] + face.thickness + 0.003;
  const crossing = 2 + y - face.frame.origin[0];
  const x = crossing - 0.0015;
  const i = storey.underside.findIndex(([at]) => at > x);
  expect(i).toBeGreaterThan(0);
  expect(storey.underside[i]?.[0]).toBeCloseTo(crossing, 6);
  expect(
    (storey.underside[i - 1]?.[1] ?? NaN) + face.frame.origin[2],
  ).toBeCloseTo(2.7, 6);
  checkWallFaces(layout, "oblique ceiling support", [
    { face, space: "loft", part: "slab", x },
  ]);
});

test("an oblique open-ceiling room interrupts the lower ceiling's slab bearing", () => {
  const source = building({
    defaults: { floor: 0.05 },
    levels: { ground: 0, intervening: 2.7, first: 3, eaves: 6 },
    spaces: {
      hall: {
        level: "ground",
        outline: { rect: [-1, -1, 9, 7] },
        ceiling: { kind: "flat", top: 2.6 },
      },
      intervening: {
        level: "intervening",
        outline: {
          points: [
            [2, -1],
            [7, -1],
            [7, 2],
            [5, 2],
          ],
        },
        ceiling: "roof",
      },
      loft: {
        ...room,
        level: "first",
        outline: { rect: [...room.outline.rect] },
      },
    },
    roofs: {
      upper: { kind: "flat", over: "loft", eaves: "eaves" },
      bearing: { kind: "flat", outline: { rect: [-1, -2, 9, 5] }, eaves: 2.9 },
    },
  });
  const { layout } = rawLayout(source, "full");
  const face = layout.wallFaces.find(
    ({ face }) =>
      face.frame.rotation === 0 &&
      Math.abs(face.frame.origin[1] + 0.25) < 1e-6 &&
      face.storeys.some(({ space }) => space === "loft") &&
      face.frame.origin[0] <= 3 &&
      face.frame.origin[0] + Math.max(...face.outline.map(([x]) => x)) > 3.26,
  )?.face;
  if (face === undefined)
    throw new Error("Missing loft face at the bearing change");
  const underside =
    face.storeys.find(({ space }) => space === "loft")?.underside ?? [];
  const crossing =
    3 + face.frame.origin[1] + face.thickness + 0.003 - face.frame.origin[0];
  const atCrossing = underside.filter(([x]) => Math.abs(x - crossing) < 1e-6);
  expect(atCrossing.map(([, z]) => z + face.frame.origin[2])).toEqual([
    2.6, 2.95,
  ]);
  const open = crossing + 0.45;
  checkWallFaces(layout, "open-ceiling slab bearing", [
    { face, space: "loft", part: "slab", x: open },
  ]);
  const { local } = faceFrame(face);
  const depth = face.thickness + 0.003;
  const supported = crossing - 0.15;
  // The hall ceiling supplies the slab's lower surface where the two meet.
  const flatHeights = (feature: string, part: string, x: number) =>
    trianglesOf(
      layout.buffers,
      layout.pieces.filter((p) => p.feature === feature && p.part === part),
    ).flatMap(({ corners }) => {
      const projected = corners.map(local);
      const height = corners[0][2];
      return corners.every(([, , z]) => Math.abs(z - height) < 1e-6) &&
        inRing(
          [x, depth],
          projected.map(([u, v]) => [u, v]),
        )
        ? [height]
        : [];
    });
  expect(flatHeights("hall", "ceiling", supported)).toEqual([
    expect.closeTo(2.6, 6),
  ]);
  expect(flatHeights("loft", "floor", supported)).toEqual([3]);
  expect(flatHeights("loft", "floor", open)).toEqual([3]);
});

test("storey underside profiles hit the exposed slab above a sloping roof", () => {
  const source = building({
    levels: { first: 3, eaves: 6 },
    spaces: {
      loft: {
        ...room,
        level: "first",
        outline: { rect: [...room.outline.rect] },
      },
    },
    roofs: {
      upper: { kind: "flat", over: "loft", eaves: "eaves" },
      bearing: {
        kind: "pitched",
        outline: { rect: [0, 0, 7, 2] },
        eaves: 2.72,
        slopes: [null, 6, null, 6],
      },
    },
  });
  const { layout } = rawLayout(source, "full");
  const record = layout.wallFaces.find(
    ({ face }) =>
      face.feature === "loft:0" &&
      face.face === "outside" &&
      Math.abs(face.frame.rotation) < 1e-6,
  );
  if (record === undefined) throw new Error("Missing loft face");
  const face = record.face;
  const samples = [1.17, 2.31].map((x) => ({
    face,
    space: "loft",
    part: "slab" as const,
    x,
  }));
  checkWallFaces(layout, "sloping roof", samples);
  const underside = face.storeys.find(
    ({ space }) => space === "loft",
  )?.underside;
  if (underside === undefined) throw new Error("Missing loft underside");
  expect(
    underside.some(([x, z], i) => {
      const next = underside[i + 1];
      return (
        next !== undefined &&
        next[0] > x + 0.1 &&
        Math.abs(
          Math.abs((next[1] - z) / (next[0] - x)) - Math.tan(Math.PI / 30),
        ) < 1e-6
      );
    }),
  ).toBe(true);
  const bad = {
    ...face,
    storeys: face.storeys.map((s) => ({
      ...s,
      underside: s.underside.map(([x, z]): [number, number] => [x, z + 0.1]),
    })),
  };
  const mutated = {
    ...layout,
    wallFaces: layout.wallFaces.map((r) =>
      r === record ? { ...r, face: bad } : r,
    ),
  };
  expect(() =>
    checkWallFaces(
      mutated,
      "offset underside",
      samples.map((p) => ({ ...p, face: bad })),
    ),
  ).toThrow("reports");
  expect(() =>
    checkWallFaces(
      {
        ...layout,
        pieces: layout.pieces.map((p) =>
          p.part === "slab" ? { ...p, count: 0 } : p,
        ),
      },
      "missing slab",
      samples,
    ),
  ).toThrow("missing built slab");
  const shortenedLoft = {
    ...face,
    storeys: face.storeys.map((storey) =>
      storey.space === "loft" ? { ...storey, to: 2 } : storey,
    ),
  };
  expect(() =>
    checkWallFaces(
      {
        ...layout,
        wallFaces: layout.wallFaces.map((r) =>
          r === record ? { ...r, face: shortenedLoft } : r,
        ),
      },
      "shortened loft storey",
      samples.map((sample) => ({ ...sample, face: shortenedLoft })),
    ),
  ).toThrow("missing face or storey for loft slab");
});

test("a material-only construction keeps the same geometry, UVs and attribution", () => {
  const layout = layOut(building({ openings }), "full");
  const materials: Look["materials"] = {
    ...bare.materials,
    masonry: {
      colour: [1, 1, 1],
      texture: {
        metres: 0.6,
        draw: (size) => new Uint8ClampedArray(size * size * 4).fill(255),
      },
    },
  };
  const ordinary = buildLayout(layout, { ...bare, materials });
  const fromObject = buildLayout(layout, {
    ...look(() => undefined),
    materials,
  });
  expect(fromObject).toEqual(ordinary);
});
