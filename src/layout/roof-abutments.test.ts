import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import scene from "../../examples/roof-abutments.scene.json";
import { checkBuilding } from "../check.ts";
import type { BuildingFile } from "../format/building.ts";
import type { SceneFile } from "../format/scene.ts";
import type { Layout, Model, RoofPlacement, Vec3 } from "../look.ts";
import { cross, dot, newell, sub } from "../mesh/vec3.ts";
import plain from "../looks/plain/index.ts";
import { resolved } from "../model/test-file.ts";
import { resolveScene } from "../scene/resolve.ts";
import { buildLayout } from "./build.ts";
import { layOut } from "./index.ts";
import { clipFace, roofPointToPlot } from "./roof-geometry.ts";
import { trianglesOf } from "./test-closure.ts";
import { coplanarOverlap } from "./test-intersections.ts";
import { checkRoofMasonry } from "./test-masonry.ts";
import { overlappingFaces } from "./test-overlaps.ts";

type Triangle = [Vec3, Vec3, Vec3];
const down: Vec3 = [0, 0, -1];
const clearance = 0.005;
const tolerance = 1e-5;

test("clipping retains a corner on the plane through signed-distance round-off", () => {
  const corners: Vec3[] = [
    [0, 0, 0],
    [1, 0, 0],
    [-1, 1, 0],
  ];
  for (const error of [-Number.EPSILON, Number.EPSILON]) {
    const signed = ([x]: Vec3) => (x === 0 ? error : x);
    expect(clipFace(corners, signed)).toEqual([
      [0, 0, 0],
      [1, 0, 0],
      [0, 0.5, 0],
    ]);
    expect(clipFace(corners, (p) => -signed(p))).toEqual([
      [0, 0, 0],
      [0, 0.5, 0],
      [-1, 1, 0],
    ]);
  }
});

/** Distance along a ray to a front face, in units of the ray's direction vector. */
function hit(origin: Vec3, direction: Vec3, triangle: Triangle): number {
  const normal = newell(triangle);
  const facing = dot(normal, direction);
  if (facing >= -1e-10) return Infinity;
  const t = dot(normal, sub(triangle[0], origin)) / facing;
  if (t < 0) return Infinity;
  const point = advance(origin, direction, t);
  for (const [i, a] of triangle.entries()) {
    const b = triangle[(i + 1) % 3] as Vec3;
    if (
      dot(cross(sub(b, a), sub(point, a)), normal) <
      -1e-8 * dot(normal, normal)
    )
      return Infinity;
  }
  return t;
}

function advance([x, y, z]: Vec3, [dx, dy, dz]: Vec3, t: number): Vec3 {
  return [x + t * dx, y + t * dy, z + t * dz];
}

function unit(v: Vec3): Vec3 {
  return advance([0, 0, 0], v, 1 / Math.hypot(...v));
}

function roofFaces(layout: Layout, id: string) {
  const roof = layout.placements.find(
    (p): p is RoofPlacement =>
      p.group === "roof" && "facets" in p && p.feature === id,
  );
  if (!roof) throw new Error(`Expected a roof placement for ${id}`);
  const plot = roofPointToPlot(roof);
  return roof.facets.map(({ points, edges }) => ({
    points: points.map(plot),
    edges,
  }));
}

function edgeRun(points: Vec3[], i: number) {
  const a = points[i] as Vec3;
  const b = points[(i + 1) % points.length] as Vec3;
  const delta = sub(b, a);
  const inward = unit([-delta[1], delta[0], 0]);
  return { a, b, delta, inward };
}

function checkFlashing(layout: Layout, model: Model) {
  expect(model.missing).toEqual([]);
  const triangles = trianglesOf(model.buffers, model.pieces);
  const walls = triangles.filter(({ piece }) => piece.part === "wall");
  let joints = 0;
  for (const roof of layout.placements) {
    if (
      roof.group !== "roof" ||
      !("facets" in roof) ||
      !roof.facets.some(({ edges }) => edges.includes("wall"))
    )
      continue;
    const shell = triangles.filter(
      ({ piece }) => piece.feature === roof.feature && piece.side === "outside",
    );
    const lead = shell.filter(({ piece }) => piece.material === "lead");
    const plot = roofPointToPlot(roof);
    const runs = roof.abutments?.map(({ start, end, flashing }) => ({
      origin: plot([...start, 0]),
      along: unit(sub(plot([...end, 0]), plot([...start, 0]))),
      ends: flashing.map((p) => plot([...p, 0])),
    }));
    const top = roofPointToPlot(roof)(roof.bounds.max)[2];
    for (const face of lead) {
      for (const [, , z] of face.corners)
        expect(z).toBeLessThanOrEqual(top + tolerance);
      expect(
        [...walls, ...shell].some(
          (other) =>
            other !== face && coplanarOverlap(face.corners, other.corners),
        ),
        `${roof.feature} has overlapping flashing faces`,
      ).toBe(false);
    }
    for (const { points, edges } of roofFaces(layout, roof.feature)) {
      for (const [i, edge] of edges.entries()) {
        if (edge !== "wall") continue;
        joints++;
        const { a, delta, inward } = edgeRun(points, i);
        for (let station = 0.0625; station < 1; station += 0.125) {
          const joint = advance(a, delta, station);
          if (
            runs &&
            !runs.some(
              ({ origin, along, ends: [first, last] }) =>
                first &&
                last &&
                Math.abs(dot(sub(joint, origin), inward)) < tolerance &&
                dot(sub(joint, first), along) >= tolerance &&
                dot(sub(last, joint), along) >= tolerance,
            )
          )
            continue;
          const label = `${roof.feature} at ${joint.join(", ")}`;
          for (const offset of [0.02, 0.075, 0.13]) {
            const above = advance(advance(joint, inward, offset), down, -0.5);
            const hits = shell
              .map((face) => ({ face, t: hit(above, down, face.corners) }))
              .filter(({ t }) => Number.isFinite(t))
              .sort((a, b) => a.t - b.t);
            const apron = hits[0];
            // A sample on a triangle seam can hit both triangles of the same face.
            const covering =
              apron && hits.find(({ t }) => t > apron.t + tolerance);
            if (!apron || !covering)
              throw new Error(`Missing apron or covering at ${label}`);
            expect(apron.face.piece.material, label).toBe("lead");
            const normal = unit(newell(covering.face.corners));
            expect(
              (covering.t - apron.t) * normal[2],
              label,
            ).toBeGreaterThanOrEqual(clearance - tolerance);
          }
          const outside = advance(joint, inward, 0.25);
          outside[2] += 0.17;
          const toward = advance([0, 0, 0], inward, -1);
          expect(
            Math.min(
              ...walls.map(({ corners }) => hit(outside, toward, corners)),
            ),
            label,
          ).toBeCloseTo(0.25, 5);
          const upstand = Math.min(
            ...lead.map(({ corners }) => hit(outside, toward, corners)),
          );
          expect(upstand, label).toBeGreaterThanOrEqual(
            0.25 - clearance - tolerance,
          );
          expect(upstand, label).toBeLessThanOrEqual(
            0.25 - clearance + tolerance,
          );
        }
      }
    }
  }
  expect(joints).toBeGreaterThan(0);
}

const example = await Bun.file(
  new URL("../../examples/roof-abutments.building.json", import.meta.url),
).text();
const file = () => JSON.parse(example) as BuildingFile;

function hippedWithOutline(input: BuildingFile, points: [number, number][]) {
  const range = input.buildings?.range;
  const roofs = range?.roofs;
  const roof = roofs?.hipped;
  if (!roof || !roofs || !range.spaces)
    throw new Error("expected a hipped roof and room");
  delete range.spaces["hipped-room"];
  const { over: _over, ...parameters } = roof as typeof roof & {
    over?: string;
  };
  roofs.hipped = { ...parameters, outline: { points } };
}

function vertices(model: Model, feature: string, material: string): Vec3[] {
  const mesh = model.buffers[material];
  if (mesh === undefined) return [];
  return model.pieces
    .filter(
      (p) =>
        p.feature === feature &&
        p.material === material &&
        p.side === "outside",
    )
    .flatMap(({ start, count }) =>
      Array.from(mesh.indices.subarray(start, start + count), (i): Vec3 => [
        mesh.positions[3 * i] as number,
        mesh.positions[3 * i + 1] as number,
        mesh.positions[3 * i + 2] as number,
      ]),
    );
}

test("covering and flashing meet the wall along every marked edge", () => {
  expect(checkBuilding(example)).toEqual([]);
  const layout = layOut(resolved(file()).building, "full");
  const model = buildLayout(layout, plain);
  checkFlashing(layout, model);
  for (const [id, face, sign, material, from, to, pieces] of [
    ["lean-to", 7.7, -1, "roof-tile", 3, 7, 1],
    ["hipped", 8.3, 1, "slate", 8, 13, 3],
  ] as const) {
    const covering = vertices(model, id, material);
    const flashing = vertices(model, id, "lead");
    expect(covering.length).toBeGreaterThan(0);
    expect(flashing.length).toBeGreaterThan(0);
    for (const [x] of [...covering, ...flashing]) {
      expect((x - face) * sign).toBeGreaterThan(-1e-5);
    }
    const runs = roofFaces(layout, id).flatMap(({ edges, points }) =>
      edges.flatMap((edge, i) =>
        edge === "wall"
          ? [[points[i] as Vec3, points[(i + 1) % points.length] as Vec3]]
          : [],
      ),
    );
    expect(runs).toHaveLength(pieces);
    const stations = runs.flat().map((p) => (p as Vec3)[1]);
    expect(Math.min(...stations)).toBeCloseTo(from, 6);
    expect(Math.max(...stations)).toBeCloseTo(to, 6);
    expect(
      runs.reduce(
        (length, [a, b]) => length + Math.abs((a as Vec3)[1] - (b as Vec3)[1]),
        0,
      ),
    ).toBeCloseTo(to - from, 6);
    for (const [x, y, z] of runs.flat() as Vec3[]) {
      expect(x).toBeCloseTo(face, 6);
      expect(
        covering.some(
          (p) => Math.hypot(p[0] - x, p[1] - y, p[2] - z - 0.08) < 1e-5,
        ),
      ).toBe(true);
    }
    expect(Math.max(...flashing.map(([x]) => (x - face) * sign))).toBeCloseTo(
      0.15,
      5,
    );
  }
});

test("a pier and a wall 100 mm apart share a single apron", () => {
  const input = file();
  const range = input.buildings?.range;
  if (!range) throw new Error("expected a range");
  range.masses = {
    pier: {
      outline: { rect: [4.6, 2, 1, 1] },
      bottom: 0,
      top: 6,
      construction: "masonry",
      mode: "additive",
    },
  };
  const model = resolved(input).building;
  const layout = layOut(model, "full");
  expect(overlappingFaces(buildLayout(layout, plain))).toEqual([]);
  expect(checkRoofMasonry(model, layout, [])).toHaveLength(4);
});

test("every building example and fixture with abutments has clear flashing", async () => {
  let count = 0;
  for (const folder of ["../../examples/", "../test-fixtures/"]) {
    const cwd = fileURLToPath(new URL(folder, import.meta.url));
    for await (const path of new Bun.Glob("**/*.building.json").scan({
      cwd,
      absolute: true,
    })) {
      const source = await Bun.file(path).text();
      if (!/"abutments"\s*:/.test(source)) continue;
      count++;
      expect(checkBuilding(source), path).toEqual([]);
      const layout = layOut(
        resolved(JSON.parse(source) as BuildingFile).building,
        "full",
      );
      checkFlashing(layout, buildLayout(layout, plain));
    }
  }
  expect(count).toBeGreaterThan(1);
});

test("a walled lean-to cuts to the taller wall and flashes between its side walls", async () => {
  const url = new URL(
    "../test-fixtures/walled-lean-to.building.json",
    import.meta.url,
  );
  const input = await Bun.file(url).text();
  expect(checkBuilding(input)).toEqual([]);
  const layout = layOut(
    resolved(JSON.parse(input) as BuildingFile).building,
    "full",
  );
  const roof = layout.placements.find(
    (p): p is RoofPlacement =>
      p.group === "roof" && "facets" in p && p.feature === "lean-to",
  );
  expect(roof?.abutments).toEqual([
    {
      start: [7.3, 9],
      end: [7.3, 5],
      flashing: [
        [7.3, 8.7],
        [7.3, 5.3],
      ],
      limitStart: false,
      limitEnd: false,
      clearance: expect.any(Number),
    },
  ]);
  const model = buildLayout(layout, plain);
  checkFlashing(layout, model);
  const lead = trianglesOf(model.buffers, model.pieces)
    .filter(
      ({ piece }) => piece.feature === "lean-to" && piece.material === "lead",
    )
    .flatMap(({ corners }) => corners);
  expect(Math.min(...lead.map(([, y]) => y))).toBeCloseTo(5.3, 6);
  expect(Math.max(...lead.map(([, y]) => y))).toBeCloseTo(8.7, 6);
});

test("the hipped example has wall heads under each eaves run", () => {
  const layout = layOut(resolved(file()).building, "full");
  const model = buildLayout(layout, plain);
  const triangles = trianglesOf(model.buffers, model.pieces);
  const walls = triangles.filter(({ piece }) => piece.part === "wall");
  const covering = triangles.filter(
    ({ piece }) => piece.feature === "hipped" && piece.material === "slate",
  );
  for (const { points, edges } of roofFaces(layout, "hipped")) {
    for (const [i, edge] of edges.entries()) {
      if (edge !== "eaves") continue;
      const { a, delta, inward } = edgeRun(points, i);
      for (const station of [0.2, 0.5, 0.8]) {
        const origin = advance(advance(a, delta, station), inward, -0.35);
        origin[2] -= 0.18;
        const distance = Math.min(
          ...walls.map(({ corners }) => hit(origin, inward, corners)),
        );
        expect(distance).toBeLessThan(0.35);
        for (const inset of [0.0001, 0.01]) {
          const above = advance(
            advance(origin, inward, distance + inset),
            down,
            -0.5,
          );
          const roofTop = Math.min(
            ...covering.map(({ corners }) => hit(above, down, corners)),
          );
          const wallTop = Math.min(
            ...walls.map(({ corners }) => hit(above, down, corners)),
          );
          expect(Number.isFinite(roofTop)).toBe(true);
          expect(Number.isFinite(wallTop)).toBe(true);
          expect(wallTop).toBeGreaterThan(roofTop);
        }
      }
    }
  }
});

test("the hipped detail camera frames the whole joint with a clear view of the apron", () => {
  const building = resolved(file()).building;
  const result = resolveScene(scene as SceneFile, building);
  expect(result.findings).toEqual([]);
  const camera = result.scene.cameras.find(({ id }) => id === "hipped");
  if (camera?.view !== "free")
    throw new Error("Expected a free hipped detail camera");
  const forward = unit(sub(camera.target, camera.position));
  const right = unit(cross(forward, [0, 0, 1]));
  const up = cross(right, forward);
  const scale = Math.tan((camera.fov * Math.PI) / 360);
  const layout = layOut(building, "full");
  const model = buildLayout(layout, plain);
  const triangles = trianglesOf(model.buffers, model.pieces);
  const screenX: number[] = [];
  for (const { points, edges } of roofFaces(layout, "hipped")) {
    for (const [i, edge] of edges.entries()) {
      if (edge !== "wall") continue;
      const { a, delta, inward } = edgeRun(points, i);
      expect(dot(sub(camera.position, a), inward)).toBeGreaterThan(0);
      for (const station of [0, 0.125, 0.5, 0.875, 1]) {
        const joint = advance(a, delta, station);
        const above = advance(advance(joint, inward, 0.075), down, -0.5);
        const vertical = Math.min(
          ...triangles
            .filter(
              ({ piece }) =>
                piece.feature === "hipped" && piece.material === "lead",
            )
            .map(({ corners }) => hit(above, down, corners)),
        );
        // At the eaves endpoints the projection uses the joint itself.
        const endpoint = station === 0 || station === 1;
        if (!endpoint) expect(Number.isFinite(vertical)).toBe(true);
        const q = endpoint ? joint : advance(above, down, vertical);
        const ray = sub(q, camera.position);
        const depth = dot(ray, forward) * scale;
        expect(depth).toBeGreaterThan(0);
        const x = dot(ray, right) / (depth * 1.6);
        screenX.push(x);
        expect(Math.abs(x)).toBeLessThan(0.95);
        expect(Math.abs(dot(ray, up) / depth)).toBeLessThan(0.95);
        if (endpoint) continue;
        const first = triangles
          .map(({ corners, piece }) => ({
            piece,
            t: hit(camera.position, ray, corners),
          }))
          .sort((a, b) => a.t - b.t)[0];
        expect(first?.piece).toMatchObject({
          feature: "hipped",
          material: "lead",
        });
        expect(first?.t).toBeCloseTo(1, 4);
      }
    }
  }
  expect(Math.max(...screenX) - Math.min(...screenX)).toBeGreaterThan(1.35);
});

test("an abutment can start on the wall face", () => {
  const input = file();
  // The neighbouring eaves run at an angle and their overhang needs clipping too.
  hippedWithOutline(input, [
    [6.3, 6],
    [11.3, 5],
    [11.3, 11],
    [6.3, 11],
  ]);
  expect(checkBuilding(JSON.stringify(input))).toEqual([]);
  const layout = layOut(resolved(input).building, "full");
  const model = buildLayout(layout, plain);
  checkFlashing(layout, model);
  const covering = vertices(model, "hipped", "slate");
  expect(Math.min(...covering.map(([x]) => x))).toBeCloseTo(8.3, 5);
});

test("an abutment needs support through the entire cut, including at changes of slope", () => {
  const input = file();
  const wall = input.buildings?.range?.walls?.["high-wall"];
  if (!wall) throw new Error("expected a wall");
  wall.top = 3.1;
  const findings = checkBuilding(JSON.stringify(input));
  expect(findings).toContainEqual(
    expect.objectContaining({
      feature: "hipped",
      path: "/buildings/range/roofs/hipped/abutments/0",
      message: "no wall face rises above the roof along this whole edge",
    }),
  );
  wall.top = 7;
  wall.path = [
    [6, 0],
    [6, 9],
  ];
  expect(checkBuilding(JSON.stringify(input))).toContainEqual(
    expect.objectContaining({
      feature: "hipped",
      path: "/buildings/range/roofs/hipped/abutments/0",
    }),
  );
});

test("a look that crosses a roof's wall cut is reported and falls back", () => {
  const layout = layOut(resolved(file()).building, "full");
  const model = buildLayout(layout, {
    ...plain,
    kinds: {
      ...plain.kinds,
      roof: {
        pitched: {
          make(_roof, _context, buffers) {
            buffers.slate?.poly(
              [
                [6, 7, 3],
                [8, 7, 3],
                [8, 9, 3],
              ],
              () => [0, 0],
              [1, 1, 1],
            );
          },
        },
      },
    },
  });
  expect(model.missing).toContainEqual(
    expect.objectContaining({
      feature: "hipped",
      reason: {
        type: "invalid",
        message: "outside buffer slate: crosses a roof's wall cut",
      },
    }),
  );
});

test("the wall must reach the cut corner when it extends beyond the authored edge", () => {
  const input = file();
  const range = input.buildings?.range;
  const wall = range?.walls?.["high-wall"];
  if (!wall) throw new Error("expected a wall");
  hippedWithOutline(input, [
    [6, 6],
    [11.3, 6],
    [11.3, 12],
    [6, 11],
  ]);
  wall.path = [
    [6, 0],
    [6, 11],
  ];
  expect(checkBuilding(JSON.stringify(input))).toContainEqual(
    expect.objectContaining({
      feature: "hipped",
      path: "/buildings/range/roofs/hipped/abutments/0",
    }),
  );
});

test("a window crossing the abutment interrupts the solid backing", () => {
  const input = file();
  const range = input.buildings?.range;
  if (!range) throw new Error("expected a range");
  range.openings = {
    ...range.openings,
    "joint-window": {
      on: "high-wall",
      edge: 0,
      at: 8.5,
      sill: 3.02,
      width: 1,
      height: 1,
      kind: "window",
    },
  };
  expect(checkBuilding(JSON.stringify(input))).toContainEqual(
    expect.objectContaining({
      path: "/buildings/range/roofs/hipped/abutments/0",
    }),
  );
  const window = range.openings["joint-window"];
  if (!window) throw new Error("expected a window");
  window.sill = 5;
  expect(checkBuilding(JSON.stringify(input))).toEqual([]);
});

test("the plain look reports an unsupported joint when the covering and upstand cannot fit", () => {
  const input = file();
  const range = input.buildings?.range;
  const wall = range?.walls?.["high-wall"];
  if (!wall || !range?.roofs) throw new Error("expected a wall and roofs");
  delete range.roofs["lean-to"];
  wall.top = 3.26;
  expect(checkBuilding(JSON.stringify(input))).toEqual([]);
  const model = buildLayout(layOut(resolved(input).building, "full"), plain);
  expect(model.missing).toContainEqual(
    expect.objectContaining({
      feature: "hipped",
      reason: expect.objectContaining({
        message: expect.stringContaining("insufficient solid height"),
      }),
    }),
  );
  expect(vertices(model, "hipped", "lead")).toEqual([]);
});

test("a steep abutment cannot exceed the covering height to clear the roof", () => {
  const input = file();
  const range = input.buildings?.range;
  const wall = range?.walls?.["high-wall"];
  const leanTo = range?.roofs?.["lean-to"];
  if (
    !wall ||
    !leanTo ||
    !("slopes" in leanTo) ||
    !range?.roofs ||
    !range.spaces
  )
    throw new Error("expected a wall, roofs and spaces");
  delete range.roofs.hipped;
  delete range.spaces["hipped-room"];
  leanTo.slopes = [89.5, null, null, null];
  wall.top = 600;
  expect(checkBuilding(JSON.stringify(input))).toEqual([]);
  const model = buildLayout(layOut(resolved(input).building, "full"), plain);
  expect(model.missing).toContainEqual(
    expect.objectContaining({
      feature: "lean-to",
      reason: expect.objectContaining({
        message: expect.stringContaining("0.5 m covering height"),
      }),
    }),
  );
  expect(vertices(model, "lean-to", "lead")).toEqual([]);
});

test("an angled overhang has an end face where it crosses the cut beyond the wall", () => {
  const input = file();
  const range = input.buildings?.range;
  const wall = range?.walls?.["high-wall"];
  if (!wall || !range?.roofs) throw new Error("expected a wall and roofs");
  delete range.roofs["lean-to"];
  wall.path = [
    [6, 6],
    [6, 12],
  ];
  hippedWithOutline(input, [
    [6.3, 6],
    [11.3, 5],
    [11.3, 11],
    [6.3, 11],
  ]);
  expect(checkBuilding(JSON.stringify(input))).toEqual([]);
  const model = buildLayout(layOut(resolved(input).building, "full"), plain);
  expect(model.missing).toEqual([]);
  const slate = trianglesOf(model.buffers, model.pieces).filter(
    ({ piece }) => piece.feature === "hipped" && piece.material === "slate",
  );
  const above: Vec3 = [8.3 + 0.0001, 7.9, 3.5];
  const top = Math.min(
    ...slate.map(({ corners }) => hit(above, down, corners)),
  );
  expect(Number.isFinite(top)).toBe(true);
  const outside: Vec3 = [8.2, above[1], above[2] - top - 0.04];
  const end = Math.min(
    ...slate.map(({ corners }) => hit(outside, [1, 0, 0], corners)),
  );
  expect(end).toBeCloseTo(0.1, 5);
});

test("the marked part of a straight side has its own wall run", async () => {
  const input = (await Bun.file(
    new URL(
      "../test-fixtures/partial-roof-abutment.building.json",
      import.meta.url,
    ),
  ).json()) as BuildingFile;
  expect(checkBuilding(JSON.stringify(input))).toEqual([]);
  const layout = layOut(resolved(input).building, "full");
  const runs = roofFaces(layout, "flat-roof").flatMap(({ points, edges }) =>
    edges.flatMap((edge, i) => (edge === "wall" ? [edgeRun(points, i)] : [])),
  );
  expect(runs.map(({ a, b }) => [a, b])).toEqual([
    [
      [6, 11, 3],
      [6, 8, 3],
    ],
  ]);
  expect(
    roofFaces(layout, "flat-roof").flatMap(({ points }) => points),
  ).toContainEqual([6, 6, 3]);
  const wall = input.buildings?.range?.walls?.["high-wall"];
  if (!wall) throw new Error("expected a wall");
  wall.path = [
    [6, 8],
    [6, 12],
  ];
  expect(checkBuilding(JSON.stringify(input))).toEqual([]);
  const trimmed = layOut(resolved(input).building, "full");
  checkFlashing(trimmed, buildLayout(trimmed, plain));
  const points = roofFaces(trimmed, "flat-roof").flatMap(
    (facet) => facet.points,
  );
  expect(points).toContainEqual([6, 6, 3]);
  expect(points).toContainEqual([6.3, 8, 3]);
  expect(points).toContainEqual([6.3, 11, 3]);
  wall.path = [
    [5.7, 9],
    [5.7, 12],
  ];
  expect(checkBuilding(JSON.stringify(input))).toContainEqual(
    expect.objectContaining({
      path: "/buildings/range/roofs/flat-roof/abutments/0",
    }),
  );
});
