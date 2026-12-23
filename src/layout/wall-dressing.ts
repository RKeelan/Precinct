/** Subdivides a plane of dressed wall faces and closes the changes in projection. */
import type {
  LayoutWallFace,
  Look,
  Material,
  MeshBuffer,
  MissingKind,
  Vec3,
  WallDressing,
  WallFinish,
} from "../look.ts";
import { createMeshBuffer } from "../mesh/buffer.ts";
import { cross, sub } from "../mesh/vec3.ts";
import { appendMesh, checkMesh, freezeMesh, turn } from "../mesh/data.ts";
import { cross as cross2, sub as sub2, type Point } from "../model/vector.ts";
import {
  adjoiningCells,
  arrange,
  inFace,
  inRing,
  ringArea,
  ringSegments,
  type Ring,
  SNAP,
} from "./arrangement.ts";
import { lookInput, thrownMessage } from "./look-input.ts";
import { edgeKey, lineSegments } from "./wall-faces.ts";
import { samePerimeter } from "./wall-perimeter.ts";
import { mappingFor } from "./walls.ts";

export interface Dressing {
  record: LayoutWallFace;
  finish: WallDressing;
}

type Buffers = Map<string, MeshBuffer>;
type Failure = (dressing: Dressing, reason: MissingKind["reason"]) => void;

/** Whether a material hides what is behind it, whatever its texture. */
export function drawsOpaque({ alpha, opacity = 1 }: Material): boolean {
  return alpha === undefined ? opacity >= 1 : alpha === "opaque";
}

export function validateDressing(
  { field, panels }: WallDressing,
  limit: number,
  look: Look,
): void {
  const finish = (f: WallFinish) => {
    if (!Object.hasOwn(look.materials, f.material))
      throw new Error(`Unknown wall finish material ${f.material}`);
    if (!drawsOpaque(look.materials[f.material] as Material))
      throw new Error(`Wall finish ${f.material} must be opaque`);
    if (f.uv !== undefined && typeof f.uv !== "function")
      throw new Error("Wall finish UV must be a function");
    if (
      f.colour !== undefined &&
      typeof f.colour !== "function" &&
      !Array.isArray(f.colour)
    )
      throw new Error("Wall finish colour must be an RGB triple or a function");
  };
  finish(field);
  if (!Array.isArray(panels))
    throw new Error("Wall dressing panels must be an array");
  for (const panel of panels) {
    finish(panel);
    if (panel.edge !== undefined) finish(panel.edge);
    const p = panel.projection ?? 0;
    if (!Number.isFinite(p) || p < 0 || p > limit)
      throw new Error(`Wall panel projection must be between 0 and ${limit} m`);
    const ring: Ring = panel.outline;
    if (
      !Array.isArray(ring) ||
      ring.length < 3 ||
      ring.some(
        (p) =>
          p.length !== 2 || !p.every((n) => Number.isFinite(Math.fround(n))),
      ) ||
      !simple(ring)
    ) {
      throw new Error("Wall panel outline must be a simple polygon");
    }
  }
}

/** A simple polygon bounds one cell, with every input edge on its perimeter. */
function simple(ring: Ring): boolean {
  const edges = ringSegments([ring]);
  const [cell, extra] = arrange(edges);
  if (
    cell === undefined ||
    extra !== undefined ||
    cell.holes.length !== 0 ||
    cell.outer.length !== ring.length ||
    Math.abs(ringArea(ring)) <= SNAP * SNAP
  )
    return false;
  const perimeter = new Set(
    ringSegments([cell.outer]).map(([a, b]) => edgeKey(a, b)),
  );
  return edges.every(
    ([a, b]) => perimeter.has(edgeKey(a, b)) || perimeter.has(edgeKey(b, a)),
  );
}

interface Plane {
  members: Dressing[];
  origin: Vec3;
  rotation: number;
  x: Point;
  y: Point;
}

interface Surface {
  dressing: Dressing;
  outer: Ring;
  holes: Ring[];
  flat: Ring[];
  panels: Ring[];
  joins: [Point, Point][];
  at: Point;
}

interface Covering {
  surface: Surface;
  finish: WallFinish;
  edge: WallFinish;
  height: number;
}

/** A failed surface leaves the group, so its neighbours return to the ordinary plane there. */
export function makeDressings(
  dressings: Dressing[],
  look: Look,
  fail: Failure,
): Map<LayoutWallFace, Buffers> {
  const planes: Plane[] = [];
  for (const dressing of dressings) {
    const { origin, rotation } = dressing.record.face.frame;
    const angle = (rotation * Math.PI) / 180;
    let plane = planes.find(
      (p) =>
        Math.abs(Math.sin(((rotation - p.rotation) * Math.PI) / 360)) < 1e-7 &&
        Math.abs(
          (origin[0] - p.origin[0]) * p.y[0] +
            (origin[1] - p.origin[1]) * p.y[1],
        ) < SNAP,
    );
    if (plane === undefined) {
      plane = {
        members: [],
        origin,
        rotation,
        x: [Math.cos(angle), Math.sin(angle)],
        y: [-Math.sin(angle), Math.cos(angle)],
      };
      planes.push(plane);
    }
    plane.members.push(dressing);
  }
  const result = new Map<LayoutWallFace, Buffers>();
  for (const plane of planes) {
    let surfaces = plane.members.map((dressing) => surfaceOf(plane, dressing));
    while (surfaces.length > 0) {
      const { made, failed } = subdivide(plane, surfaces, look, fail);
      if (failed.size === 0) {
        for (const [surface, buffers] of made)
          result.set(surface.dressing.record, buffers);
        break;
      }
      surfaces = surfaces.filter((s) => !failed.has(s));
    }
  }
  return result;
}

function surfaceOf(plane: Plane, dressing: Dressing): Surface {
  const { face } = dressing.record;
  const [x, y, z] = face.frame.origin;
  const at: Point = [
    (x - plane.origin[0]) * plane.x[0] + (y - plane.origin[1]) * plane.x[1],
    z - plane.origin[2],
  ];
  const translate = (ring: Ring): Ring =>
    ring.map(([x, z]) => [x + at[0], z + at[1]]);
  return {
    dressing,
    at,
    outer: translate(face.outline),
    holes: face.cuts.map(translate),
    flat: dressing.finish.panels.some((p) => p.projection)
      ? face.flat.map(translate)
      : [],
    panels: dressing.finish.panels.map((p) => translate(p.outline)),
    joins: face.boundaries
      .filter((b) => b.kind === "storey")
      .flatMap((b) => lineSegments(translate(b.points))),
  };
}

/** Check the seam at the ordinary wall plane, including every subdivision vertex. */
function sameRoundedPerimeter(
  surface: Surface,
  perimeter: [Point, Point][],
): boolean {
  const { origin, rotation } = surface.dressing.record.face.frame;
  const [cos, sin] = turn(rotation);
  const rounded = ([x, z]: Point): Vec3 => [
    Math.fround(origin[0] + cos * (x - surface.at[0])),
    Math.fround(origin[1] + sin * (x - surface.at[0])),
    Math.fround(origin[2] + (z - surface.at[1])),
  ];
  return samePerimeter(
    surface.dressing.record.ordinaryPerimeter,
    perimeter.map(([a, b]) => [rounded(a), rounded(b)]),
  );
}

function covering(surface: Surface, point: Point): Covering {
  const { finish } = surface.dressing;
  const panel =
    finish.panels[surface.panels.findLastIndex((r) => inRing(point, r))];
  return {
    surface,
    finish: panel ?? finish.field,
    edge: panel?.edge ?? panel ?? finish.field,
    height: surface.flat.some((r) => inRing(point, r))
      ? 0
      : (panel?.projection ?? 0),
  };
}

/** Only a change of panel or projection needs to cut the wall plane. */
function dressingEdges(surface: Surface): [Point, Point][] {
  const rings = [...surface.panels, ...surface.flat];
  const segments = ringSegments(rings);
  if (rings.length < 2) return segments;
  const cells = arrange(segments);
  const neighbour = adjoiningCells(cells);
  const covers = new Map(
    cells.map((cell) => [cell, covering(surface, cell.sample)]),
  );
  const neighbours = new Map<Point, Set<Point>>();
  const connect = (a: Point, b: Point) => {
    const adjacent = neighbours.get(a) ?? new Set<Point>();
    adjacent.add(b);
    neighbours.set(a, adjacent);
  };
  for (const [cell, cover] of covers) {
    for (const ring of [cell.outer, ...cell.holes]) {
      for (const [i, a] of ring.entries()) {
        const b = ring[(i + 1) % ring.length] as Point;
        const other = neighbour(a, b);
        const next = other && covers.get(other);
        if (
          cover.finish === (next?.finish ?? surface.dressing.finish.field) &&
          cover.height === (next?.height ?? 0)
        )
          continue;
        connect(a, b);
        connect(b, a);
      }
    }
  }
  // An obscured edge can still leave a vertex halfway along a straight run.
  for (const [p, ends] of neighbours) {
    if (ends.size !== 2) continue;
    const [a, b] = [...ends] as [Point, Point];
    if (Math.abs(cross2(sub2(a, p), sub2(b, p))) > 1e-14) continue;
    neighbours.get(a)?.delete(p);
    neighbours.get(b)?.delete(p);
    neighbours.delete(p);
    connect(a, b);
    connect(b, a);
  }
  const edges: [Point, Point][] = [];
  for (const [a, ends] of neighbours) {
    for (const b of ends) {
      edges.push([a, b]);
      neighbours.get(b)?.delete(a);
    }
  }
  return edges;
}

function subdivide(
  plane: Plane,
  surfaces: Surface[],
  look: Look,
  fail: Failure,
) {
  const cells = arrange([
    ...ringSegments(surfaces.flatMap((s) => [s.outer, ...s.holes])),
    ...surfaces.flatMap(dressingEdges),
    ...surfaces.flatMap((s) => s.joins),
  ]);
  const made = new Map<Surface, Buffers>();
  const failed = new Set<Surface>();
  const edges = new Map<string, { a: Point; b: Point; cover: Covering }>();
  const perimeters = new Map<Surface, Map<string, [Point, Point]>>();
  const vertexKeys = new Map<Surface, Map<string, string>>();
  const roundedVertices = new Map<string, Vec3>();
  const problem = (surface: Surface, error: unknown) => {
    if (failed.has(surface)) return;
    failed.add(surface);
    fail(surface.dressing, {
      type: "invalid",
      message: thrownMessage(error),
    });
  };
  const emit = (
    cover: Covering,
    finish: WallFinish,
    points: Vec3[],
    normal: Vec3,
  ) => {
    const { surface } = cover;
    if (failed.has(surface)) return;
    try {
      let buffers = made.get(surface);
      if (buffers === undefined) {
        buffers = new Map();
        made.set(surface, buffers);
      }
      let buffer = buffers.get(finish.material);
      if (buffer === undefined) {
        buffer = createMeshBuffer();
        buffers.set(finish.material, buffer);
      }
      const metres = look.materials[finish.material]?.texture?.metres ?? 1;
      const uv =
        finish.uv ??
        (([x, y, z]: Vec3, [nx, ny, nz]: Vec3): Point => {
          const mapping = mappingFor([
            nx * plane.x[0] + ny * plane.y[0],
            nx * plane.x[1] + ny * plane.y[1],
            nz,
          ]);
          const [u, v] = mapping([
            x * plane.x[0] +
              y * plane.y[0] +
              surface.dressing.record.face.frame.origin[0],
            x * plane.x[1] +
              y * plane.y[1] +
              surface.dressing.record.face.frame.origin[1],
            z + surface.dressing.record.face.frame.origin[2],
          ]);
          return [u / metres, v / metres];
        });
      const colour = finish.colour;
      buffer.poly(
        points,
        (point, n) => uv(lookInput([...point]), lookInput([...n])),
        typeof colour === "function"
          ? (point: Vec3) => colour(lookInput([...point]))
          : (colour ?? [1, 1, 1]),
        normal,
      );
    } catch (error) {
      problem(surface, error);
    }
  };
  const vertex = (c: Covering, [x, z]: Point, height: number): Vec3 => {
    const point: Vec3 = [x - c.surface.at[0], -height, z - c.surface.at[1]];
    let keys = vertexKeys.get(c.surface);
    if (keys === undefined) {
      keys = new Map();
      vertexKeys.set(c.surface, keys);
    }
    keys.set(point.join(","), `${x},${z},${height}`);
    return point;
  };
  const strip = (a: Point, b: Point, cover: Covering, low: number) => {
    if (cover.height <= low) return;
    emit(
      cover,
      cover.edge,
      [
        vertex(cover, a, cover.height),
        vertex(cover, b, cover.height),
        vertex(cover, b, low),
        vertex(cover, a, low),
      ],
      [b[1] - a[1], 0, a[0] - b[0]],
    );
  };
  for (const cell of cells) {
    const surface = surfaces.find((s) => inFace(cell.sample, s));
    if (surface === undefined) continue;
    const cover = covering(surface, cell.sample);
    for (const triangle of cell.triangles) {
      emit(
        cover,
        cover.finish,
        triangle.map((p) => vertex(cover, p, cover.height)),
        [0, -1, 0],
      );
    }
    for (const [a, b] of ringSegments([cell.outer, ...cell.holes])) {
      const key = edgeKey(b, a);
      const perimeter =
        perimeters.get(surface) ?? new Map<string, [Point, Point]>();
      if (!perimeter.delete(key)) perimeter.set(edgeKey(a, b), [a, b]);
      perimeters.set(surface, perimeter);
      const previous = edges.get(key);
      if (previous === undefined) {
        edges.set(edgeKey(a, b), { a, b, cover });
      } else {
        edges.delete(key);
        strip(a, b, cover, previous.cover.height);
        strip(b, a, previous.cover, cover.height);
      }
    }
  }
  for (const { a, b, cover } of edges.values()) strip(a, b, cover, 0);
  for (const surface of surfaces) {
    const buffers = made.get(surface);
    if (buffers === undefined) {
      problem(surface, new Error("Wall subdivision did not cover its face"));
      continue;
    }
    for (const buffer of buffers.values()) {
      const world: MeshBuffer = createMeshBuffer();
      appendMesh(world, buffer, surface.dressing.record.face.frame);
      const rounded = freezeMesh(world);
      const keys = vertexKeys.get(surface);
      for (let i = 0; i < rounded.positions.length; i += 3) {
        const key = keys?.get(buffer.positions.slice(i, i + 3).join(","));
        if (key === undefined) continue;
        const point: Vec3 = [
          rounded.positions[i] as number,
          rounded.positions[i + 1] as number,
          rounded.positions[i + 2] as number,
        ];
        const previous = roundedVertices.get(key);
        if (previous === undefined) roundedVertices.set(key, point);
        else if (Math.hypot(...sub(point, previous)) > SNAP)
          problem(
            surface,
            new Error("Rounded wall subdivision split a shared edge"),
          );
      }
      const kept: number[] = [];
      for (let i = 0; i < rounded.indices.length; i += 3) {
        const indices = world.indices.slice(i, i + 3);
        const [a, b, c] = indices.map((v): Vec3 => [
          rounded.positions[3 * v] as number,
          rounded.positions[3 * v + 1] as number,
          rounded.positions[3 * v + 2] as number,
        ]) as [Vec3, Vec3, Vec3];
        const ab = sub(b, a);
        const ac = sub(c, a);
        const normal = cross(ab, ac);
        // The directed edges of a collinear triangle cancel along the line.
        // Every triangle with area must retain its winding and all three edges.
        if (normal.every((v) => v === 0)) continue;
        kept.push(...indices);
      }
      buffer.indices = world.indices = kept;
      rounded.indices = Uint32Array.from(kept);
      const issue = checkMesh(world)[0] ?? checkMesh(rounded)[0];
      if (issue !== undefined) problem(surface, new Error(issue));
    }
    if (
      !sameRoundedPerimeter(surface, [
        ...(perimeters.get(surface)?.values() ?? []),
      ])
    )
      problem(
        surface,
        new Error(
          "Rounded wall subdivision diverged from the ordinary perimeter",
        ),
      );
  }
  return { made, failed };
}
