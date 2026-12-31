import { deriveBodies, layoutOf } from "../bodies/derive.ts";
import { highestTop } from "../bodies/interiors.ts";
import { pathEdges, stationAt } from "../model/edges.ts";
import { edgeToPlot, heightIn, pointIn } from "../model/frames.ts";
import { distanceAlong } from "../model/region.ts";
import { meetings } from "../model/shape.ts";
import type { BuildingModel, Mass } from "../model/types.ts";
import {
  add,
  cross,
  dot,
  left,
  normalise,
  right,
  scale,
  sub,
  type Point,
} from "../model/vector.ts";
import { deriveWalls } from "../walls/derive.ts";
import { highest, lowest } from "../walls/profiles.ts";
import { changesBearing } from "../walls/slabs.ts";
import type { Stretch, Walls } from "../walls/types.ts";
import { boxOf } from "../walls/box.ts";
import type { Layout, Look, RoofPlacement, Vec3 } from "../look.ts";
import { newell } from "../mesh/vec3.ts";
import plain from "../looks/plain/index.ts";
import { buildLayout } from "./build.ts";
import { outlinePoints } from "./facet.ts";
import type { Unbuilt } from "./index.ts";
import {
  crossesMasonry,
  clipFace,
  clearOfMasonry,
  eavesOf,
  facetPlane,
  overhangEdge,
  penetrationCells,
  type PlaneDistance,
  roofMasonry,
  roofPointToPlot,
  roofWallBody,
  wallCells,
  wallCutsOf,
} from "./roof-geometry.ts";
import { trianglesOf } from "./test-closure.ts";
import {
  boundaryStations,
  inRing,
  ringArea,
  triangulate,
} from "./arrangement.ts";
import { TOLERANCE } from "../model/tolerance.ts";

/** Make the roof triangles prove that they clear masonry, even when all their vertices clear it. */
export function checkRoofMasonry(
  model: BuildingModel,
  layout: Layout,
  unbuilt: readonly Unbuilt[],
  look: Look = plain,
) {
  const roofs = layout.placements.filter(
    (p): p is RoofPlacement =>
      p.group === "roof" &&
      "facets" in p &&
      !unbuilt.some((u) => u.feature === p.feature),
  );
  if (!roofs.length) return [];
  const top = Math.max(
    ...roofs.map((roof) => roof.frame.origin[2] + roof.bounds.max[2]),
  );
  const { layout: bodies } = layoutOf(
    model,
    deriveWalls(model).walls,
    () => {},
  );
  const walls = bodies.pieces.flatMap((pieces) =>
    pieces.map((piece) =>
      wallCells(
        roofWallBody(
          piece,
          bodies.walls.stretches[piece.body.stretch]?.edge,
          layout.lod,
          top,
        ),
      ),
    ),
  );
  const solids = [
    ...walls,
    ...bodies.fills.flatMap(({ outline, base, top }) =>
      top === undefined
        ? []
        : [
            penetrationCells({
              outline: outlinePoints(outline, layout.lod),
              bottom: base,
              top,
            }),
          ],
    ),
    ...bodies.plan.masses.map(({ outline, bottom, top }) =>
      penetrationCells({
        outline: outlinePoints(outline, layout.lod),
        bottom,
        top,
      }),
    ),
  ];
  const built = buildLayout(
    {
      ...layout,
      buffers: {},
      pieces: [],
      wallFaces: [],
      placements: roofs,
    },
    look,
  );
  for (const missing of built.missing)
    throw new Error(
      `${model.id}: ${missing.feature}: ${missing.reason.type === "absent" ? "missing kind" : missing.reason.message}`,
    );
  const triangles = trianglesOf(built.buffers, built.pieces);
  for (const { piece, corners } of triangles) {
    if (solids.some((cells) => crossesMasonry(corners, cells, 1e-4)))
      throw new Error(`${model.id}: roof "${piece.feature}" enters masonry`);
  }
  return roofs.flatMap((roof) => {
    const made = triangles.filter(
      ({ piece }) => piece.feature === roof.feature,
    );
    if (!made.length)
      throw new Error(
        `${model.id}: roof "${roof.feature}" is missing covering`,
      );
    if (!roof.penetrations?.length) return [];
    return checkPenetrationCoverage(model.id, roof, made);
  });
}

/** The plain look covers the field at 80 mm and bends the lead 5 mm out from the joint. */
function checkPenetrationCoverage(
  building: string,
  roof: RoofPlacement,
  made: ReturnType<typeof trianglesOf>,
) {
  const toPlot = roofPointToPlot(roof);
  const masonry = roofMasonry(roof);
  const thickness = 0.08;
  const clearance = 0.005;
  const lift =
    clearance *
    Math.max(
      1,
      ...roof.facets.map(({ points }) => {
        const n = newell(points);
        return n[2] > 0 ? Math.hypot(...n) / n[2] : 1;
      }),
    );
  const where = `${building}: roof "${roof.feature}"`;
  const joints: { roof: string; facet: number; face: number }[] = [];
  const gaps: string[] = [];
  const eaves = eavesOf(roof.facets);
  const overhang = roof.dimensions.overhang ?? 0;
  const cuts = wallCutsOf(roof);
  const blockers = [
    ...masonry.cells,
    ...cuts.map(({ distance, limits }) => [
      ([x, y]: Vec3) => -distance([x, y]) - 1e-8,
      ...limits.map(
        ({ signed }) =>
          ([x, y]: Vec3) =>
            signed([x, y]),
      ),
    ]),
  ];
  for (const [facet, { points, edges }] of roof.facets.entries()) {
    const top = points.map(([x, y, z]): Vec3 => [x, y, z + thickness]);
    const plane = facetPlane(top.map(toPlot));
    const localPlane = facetPlane(top);
    if (plane === undefined || localPlane === undefined) continue;
    const field = made.filter(
      ({ corners }) =>
        newell(corners)[2] > 0 &&
        corners.every(
          ([x, y, z]) =>
            Math.abs(z - plane.constant - dot([x, y], plane.gradient)) < 1e-5,
        ),
    );
    const ring = top.map(([x, y]): Point => [x, y]);
    const indices = triangulate(ring);
    if (!roof.abutments?.length) {
      for (let i = 0; i < indices.length; i += 3) {
        const corners = indices.slice(i, i + 3).map((j) => top[j] as Vec3);
        for (const face of clearOfMasonry(corners, masonry)) {
          const boundary = face.map(toPlot).map(([x, y]): Point => [x, y]);
          const covered = field.reduce((area, { corners }) => {
            const intersection = boundary.reduce(
              (polygon, a, k) => {
                const b = boundary[(k + 1) % boundary.length] as Point;
                return clipFace(polygon, ([x, y]) =>
                  cross(sub(b, a), sub([x, y], a)),
                );
              },
              [...corners],
            );
            return area + newell(intersection)[2] / 2;
          }, 0);
          if (covered < newell(face)[2] / 2 - 1e-4)
            throw new Error(`${where} is missing covering near its masonry`);
        }
      }
    }
    const domains = [
      ring,
      ...ring.flatMap((a, i) => {
        if (overhang <= 0 || edges[i] !== "eaves") return [];
        const b = ring[(i + 1) % ring.length] as Point;
        const { a2, b2 } = overhangEdge(a, b, eaves, overhang);
        return [[a, a2, b2, b]];
      }),
    ];
    for (const { outline, bottom, top } of roof.penetrations ?? []) {
      for (const [i, a] of outline.entries()) {
        const b = outline[(i + 1) % outline.length] as Point;
        const direction = normalise(sub(b, a));
        const outward = right(direction);
        const bent = add(a, scale(outward, clearance));
        const length = Math.hypot(...sub(b, a));
        const bend = (u: number): Vec3 => {
          const p = add(bent, scale(direction, u));
          return [
            ...p,
            localPlane.constant + dot(p, localPlane.gradient) + lift,
          ];
        };
        const span: Interval = [0, length];
        const hidden = blockers.flatMap((planes) =>
          intervalOn(
            span,
            bend,
            planes.map((signed) => (p) => signed(p) - 1e-7),
          ),
        );
        // An apron can reach a pier exactly at the bend. The pier's face
        // then takes the place of the upstand, but the apron must still meet it.
        const flush = masonry.cells.flatMap((planes) =>
          intervalOn(
            span,
            (u) => {
              const [x, y, z] = bend(u);
              return [x, y, z + 1e-7];
            },
            planes.map((signed) => (p) => signed(p) + 1e-12),
          ),
        );
        const withinHeight = intervalOn(span, bend, [
          ([, , z]) => z - lift - bottom,
          ([, , z]) => top - z - 1e-7,
        ]);
        if (!withinHeight.length) continue;
        const origin = toPlot([...bent, 0]);
        const end = toPlot([...add(bent, direction), 0]);
        const axis: Point = [end[0] - origin[0], end[1] - origin[1]];
        const offset = ([x, y]: Vec3): Point => [x - origin[0], y - origin[1]];
        const flashing = made.filter(({ piece }) => piece.material === "lead");
        const upstands = flashing.flatMap(({ corners }) =>
          corners.every((p) => Math.abs(cross(axis, offset(p))) < 1e-5)
            ? triangleInterval(
                span,
                (u) => toPlot(bend(u)),
                corners,
                (p) => [dot(axis, offset(p)), p[2]],
              )
            : [],
        );
        const upright = [...upstands, ...flush];
        const aprons = flashing.flatMap(({ corners }) =>
          corners.every(
            ([x, y, z]) =>
              Math.abs(
                z - plane.constant - dot([x, y], plane.gradient) - lift,
              ) < 1e-5,
          )
            ? triangleInterval(
                span,
                (u) => toPlot(bend(u)),
                corners,
                ([x, y]) => [x, y],
              )
            : [],
        );
        for (const domain of domains) {
          const stations = [
            0,
            length,
            ...boundaryStations(bent, direction, [domain]).filter(
              (u) => u > 0 && u < length,
            ),
          ].sort((a, b) => a - b);
          for (let k = 1; k < stations.length; k++) {
            const start = stations[k - 1] as number;
            const end = stations[k] as number;
            if (!inRing(add(bent, scale(direction, (start + end) / 2)), domain))
              continue;
            const [low, high] = withinHeight[0] as Interval;
            const exposed = uncovered(
              [Math.max(start, low), Math.min(end, high)],
              hidden,
            );
            if (exposed.length)
              joints.push({ roof: roof.feature, facet, face: i });
            for (const joint of exposed)
              for (const [part, covered] of [
                ["upstand", upright],
                ["apron", aprons],
              ] as const)
                for (const [from, to] of uncovered(joint, covered))
                  gaps.push(
                    `${part} on face ${i} (${a} to ${b}), stations ${from.toFixed(4)}–${to.toFixed(4)}`,
                  );
          }
        }
      }
    }
  }
  if (gaps.length)
    throw new Error(
      `${where} is missing penetration flashing: ${gaps.join("; ")}`,
    );
  return joints;
}

type Interval = [number, number];

function triangleInterval(
  span: Interval,
  point: (u: number) => Vec3,
  corners: Vec3[],
  project: (p: Vec3) => Point,
): Interval[] {
  const triangle = corners.map(project);
  const area = ringArea(triangle);
  if (Math.abs(area) < 1e-10) return [];
  return intervalOn(
    span,
    point,
    triangle.map((a, k) => {
      const b = triangle[(k + 1) % 3] as Point;
      const edge = normalise(sub(b, a));
      return (p) => Math.sign(area) * cross(edge, sub(project(p), a)) + 1e-6;
    }),
  );
}

/** The interval on a straight joint inside all the given half-spaces. */
function intervalOn(
  [start, end]: Interval,
  point: (u: number) => Vec3,
  planes: PlaneDistance[],
): Interval[] {
  let low = start;
  let high = end;
  for (const signed of planes) {
    const a = signed(point(start));
    const b = signed(point(end));
    if (a < 0 && b < 0) return [];
    if (a < 0) low = Math.max(low, start + ((end - start) * a) / (a - b));
    if (b < 0) high = Math.min(high, start + ((end - start) * a) / (a - b));
  }
  return high > low ? [[low, high]] : [];
}

function uncovered([start, end]: Interval, covered: Interval[]): Interval[] {
  const gaps: Interval[] = [];
  let at = start;
  for (const [low, high] of [...covered].sort(([a], [b]) => a - b)) {
    if (low >= end) break;
    if (high <= at) continue;
    if (low - at > 1e-5) gaps.push([at, low]);
    at = Math.max(at, high);
  }
  if (end - at > 1e-5) gaps.push([at, end]);
  return gaps;
}

/** Insert a crossing at every wall, independently on each bounded storey. */
export function checkMassIsolation(
  model: BuildingModel,
  derive = deriveWalls,
): void {
  const { walls, findings } = deriveWalls(model);
  const { layout } = layoutOf(model, walls, () => {});
  const { plan } = layout;
  const storeys = plan.spaces.filter((s) => !s.ofPlot);
  if (new Set(storeys.map((s) => s.floor)).size < 2) return;
  const ranges = new Map(
    storeys.map((s) => [s.id, [s.floor, highestTop(plan, s)] as const]),
  );
  for (const [index, body] of layout.bodies.entries()) {
    const bounds = layout.pieces[index] ?? [];
    for (const id of [
      body.name.replace(/:stretch-\d+/g, ""),
      walls.stretches[body.stretch]?.freeWall?.wall,
    ]) {
      if (id === undefined || bounds.length === 0) continue;
      const before = ranges.get(id);
      ranges.set(id, [
        Math.min(before?.[0] ?? Infinity, ...bounds.map((p) => p.base)),
        Math.max(before?.[1] ?? -Infinity, ...bounds.map((p) => p.top)),
      ]);
    }
  }
  const baseline = [...findings, ...deriveBodies(model, walls).findings];
  const floors = [...new Set(storeys.map((s) => s.floor))].sort(
    (a, b) => a - b,
  );
  for (const [i, bottom] of floors.entries()) {
    const ceiling = Math.min(
      ...storeys
        .filter((s) => s.floor === bottom)
        .map((s) => highestTop(plan, s))
        .filter((top) => top > bottom),
    );
    const top = Math.min(ceiling, floors[i + 1] ?? Infinity);
    if (!Number.isFinite(top)) continue;
    const disjoint = (feature: string) => {
      const range = ranges.get(feature.replace(/:stretch-\d+/g, ""));
      return range !== undefined && (range[1] <= bottom || range[0] >= top);
    };
    const findingsOutside = (findings: typeof baseline) =>
      [
        ...new Set(
          findings
            .filter((f) => f.feature !== undefined && disjoint(f.feature))
            .map((f) => `${f.path}: ${f.message.replace(/:stretch-\d+/g, "")}`),
        ),
      ]
        .sort()
        .join("\n");
    const expected = findingsOutside(baseline);
    const owners = (stretch: Stretch) => [
      ...stretch.edges.map(({ space, edge }) => `${space}:${edge}`),
      ...(stretch.freeWall === undefined
        ? []
        : [`${stretch.freeWall.wall}:${stretch.freeWall.edge}`]),
    ];
    const bandsOutside = (walls: Walls, bearingEdges: Set<string>) =>
      walls.stretches
        .flatMap((stretch) =>
          owners(stretch).some((owner) => bearingEdges.has(owner))
            ? []
            : stretch.bands.flatMap((band) => {
                if (
                  band.stands.is === "open" ||
                  (lowest(band.base) <= top + TOLERANCE &&
                    (band.top === undefined ||
                      highest(band.top) >= bottom - TOLERANCE))
                )
                  return [];
                const { name: _, ...stands } = band.stands;
                return [
                  JSON.stringify({
                    edge: stretch.edge,
                    band: { ...band, stands },
                  }),
                ];
              }),
        )
        .sort();
    for (const stretch of walls.stretches) {
      if (
        !stretch.bands.some(
          (band) =>
            band.stands.is !== "open" &&
            lowest(band.base) < top &&
            (band.top === undefined || highest(band.top) > bottom),
        )
      )
        continue;
      const { point, tangent } = stationAt(
        stretch.edge,
        stretch.edge.length * 0.43,
      );
      const along = scale(tangent, Math.min(stretch.edge.length / 5, 0.35));
      const across = scale(left(tangent), 0.4);
      const corners = [
        sub(sub(point, along), across),
        add(sub(point, across), along),
        add(add(point, along), across),
        add(sub(point, along), across),
      ].map((p) => pointIn(model.plot.frame, p));
      const id = "mass-isolation-probe";
      const mass: Mass = {
        id,
        holder: model.plot.id,
        path: `/plot/masses/${id}`,
        construction: "masonry",
        mode: "subtractive",
        outline: { edges: pathEdges(corners, true) },
        bottom: heightIn(model.plot.frame, bottom),
        top: heightIn(model.plot.frame, top),
      };
      const withMass = {
        ...model,
        plot: {
          ...model.plot,
          masses: new Map([...model.plot.masses, [id, mass]]),
        },
      };
      const derived = derive(withMass);
      const outline = mass.outline.edges.map((edge) =>
        edgeToPlot(model.plot.frame, edge),
      );
      const probe = { ...mass, outline, box: boxOf(outline), bottom, top };
      // A cut at a change in slab bearing can also split bands on the same authored edge.
      const bearingEdges = new Set(
        walls.stretches.flatMap((stretch) =>
          outline.some((edge) =>
            meetings(edge, stretch.edge).some((p) =>
              changesBearing(
                plan,
                probe,
                p,
                stationAt(stretch.edge, distanceAlong(stretch.edge, p)).tangent,
              ),
            ),
          )
            ? owners(stretch)
            : [],
        ),
      );
      const expectedBands = bandsOutside(walls, bearingEdges);
      const foundBands = bandsOutside(derived.walls, bearingEdges);
      if (!Bun.deepEquals(foundBands, expectedBands))
        throw new Error(
          `${model.id}: mass at ${point.join(", ")} from ${bottom} to ${top} changed wall bands outside its height range\nExpected: ${expectedBands
            .filter((b) => !foundBands.includes(b))
            .slice(0, 2)
            .join("\n")}\nFound: ${foundBands
            .filter((b) => !expectedBands.includes(b))
            .slice(0, 2)
            .join("\n")}`,
        );
      const found = findingsOutside([
        ...derived.findings,
        ...deriveBodies(withMass, derived.walls).findings,
      ]);
      if (found !== expected)
        throw new Error(
          `${model.id}: mass at ${point.join(", ")} from ${bottom} to ${top} changed findings outside its height range\nExpected: ${expected}\nFound: ${found}`,
        );
    }
  }
}
