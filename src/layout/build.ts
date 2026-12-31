/**
 * The builder's second step: a model made from a layout and a look. See "The builder's output" in
 * `docs/specs/look.md`.
 */

import type {
  Kind,
  Layout,
  LayoutPiece,
  Look,
  Material,
  MeshBuffer,
  MeshBuffers,
  MeshData,
  MissingKind,
  Model,
  Piece,
  Placement,
  Side,
  Vec3,
  WallFace,
  WallPart,
} from "../look.ts";
import { createMeshBuffer } from "../mesh/buffer.ts";
import {
  appendMesh,
  checkMesh,
  type GrowableMesh,
  type MeshArrays,
  freezeMesh,
} from "../mesh/data.ts";
import { baseKind } from "../model/holders.ts";
import type { BuildingModel } from "../model/types.ts";
import { triangulate } from "./arrangement.ts";
import type { Lod } from "./facet.ts";
import { layOutFor } from "./index.ts";
import {
  clipFace,
  clearOfMasonry,
  penetrationCells,
  Masonry,
  roofMasonry,
  wallCutsOf,
} from "./roof-geometry.ts";
import { lookInput, thrownMessage } from "./look-input.ts";
import {
  type Dressing,
  makeDressings,
  validateDressing,
} from "./wall-dressing.ts";
import { cross, dot, sub } from "../mesh/vec3.ts";
import { checkOrdinaryPerimeter } from "./wall-perimeter.ts";

const white: [number, number, number] = [1, 1, 1];

/** Emitting face of each dressed piece, kept with the in-memory piece identity. */
export const dressingSources: Readonly<WeakMap<Piece, WallFace>> =
  new WeakMap();

/**
 * Builds a building model with a look at a level of detail: lays it out, gives each face of the
 * shell its material, and has the look make each placement. Throws an `UnbuiltError` where the
 * model uses something the layout does not build yet.
 */
export function build(building: BuildingModel, look: Look, lod: Lod): Model {
  return buildLayout(layOutFor(building, lod, look), look);
}

/** Builds a model from a layout with a look. */
export function buildLayout(layout: Layout, look: Look): Model {
  const builder = new Builder(look, layout.exterior);
  builder.copyShell(layout);
  for (const placement of layout.placements)
    builder.place(placement, layout.lod);
  return builder.finish(layout.lod);
}

class Builder {
  readonly #look: Look;
  readonly #targets = new Map<string, GrowableMesh>();
  readonly #pieces: Piece[] = [];
  readonly #missing: MissingKind[] = [];
  readonly #reported = new Set<string>();
  #lastShellBuffer?: string;

  readonly #exterior: boolean;
  constructor(look: Look, exterior = false) {
    this.#exterior = exterior;
    this.#look = look;
  }

  /** Reports a kind as missing for a feature, once. */
  #miss(
    feature: string,
    kind: string,
    reason: MissingKind["reason"],
    wall?: WallFace,
  ): void {
    const key = `${feature}\u0000${kind}`;
    if (this.#reported.has(key)) return;
    this.#reported.add(key);
    const missing: MissingKind = { feature, kind, reason };
    if (wall)
      missing.wall = { face: wall.face, side: wall.side, frame: wall.frame };
    this.#missing.push(missing);
  }

  #target(material: string): GrowableMesh {
    let target = this.#targets.get(material);
    if (target === undefined) {
      target = {
        positions: [],
        normals: [],
        uvs: [],
        colours: [],
        indices: [],
      };
      this.#targets.set(material, target);
    }
    return target;
  }

  copyShell(layout: Layout): void {
    const dressings: Dressing[] = [];
    for (const record of layout.wallFaces ?? []) {
      checkOrdinaryPerimeter(layout, record);
      const { face } = record;
      const entry = this.#construction(face.construction);
      if (
        typeof entry !== "object" ||
        entry === null ||
        entry.dress === undefined
      )
        continue;
      let finish: ReturnType<NonNullable<typeof entry.dress>>;
      try {
        finish = entry.dress(lookInput(face));
      } catch (error) {
        this.#miss(
          face.feature,
          face.construction,
          {
            type: "threw",
            message: thrownMessage(error),
          },
          face,
        );
        continue;
      }
      if (finish === undefined) continue;
      try {
        validateDressing(finish, face.projection, this.#look);
        dressings.push({ record, finish });
      } catch (error) {
        this.#miss(
          face.feature,
          face.construction,
          {
            type: "invalid",
            message: thrownMessage(error),
          },
          face,
        );
      }
    }
    const made = makeDressings(
      dressings,
      this.#look,
      ({ record: { face } }, reason) =>
        this.#miss(face.feature, face.construction, reason, face),
    );
    const replaced = new Set<number>();
    const starts = new Map<number, () => void>();
    for (const [record, buffers] of made) {
      const first = record.pieces[0];
      if (first === undefined) continue;
      for (const index of record.pieces) replaced.add(index);
      starts.set(first, () => {
        const piece = layout.pieces[first] as LayoutPiece;
        for (const [material, buffer] of buffers) {
          const range = appendMesh(
            this.#target(material),
            buffer,
            record.face.frame,
          );
          const replacement = {
            feature: piece.feature,
            part: piece.part,
            side: piece.side,
            ...(piece.facingSpace === undefined
              ? {}
              : { facingSpace: piece.facingSpace }),
            material,
            ...range,
          };
          dressingSources.set(replacement, record.face);
          this.#add(replacement);
        }
        this.#lastShellBuffer = undefined;
      });
    }
    for (const [index, piece] of layout.pieces.entries()) {
      starts.get(index)?.();
      if (replaced.has(index)) continue;
      const source = layout.buffers[piece.material];
      if (source !== undefined) this.shell(source, piece);
    }
  }

  #construction(kind: string) {
    const { constructions, materials } = this.#look;
    const full = constructions?.[kind];
    return full === undefined ||
      (typeof full === "string" && !Object.hasOwn(materials, full))
      ? constructions?.[baseKind(kind)]
      : full;
  }

  /** The look's material for a layout buffer's name, reporting a construction or surface it lacks. */
  #materialFor(name: string, feature: string, wallPart?: WallPart): string {
    const look = this.#look;
    const has = (material: string | undefined): material is string =>
      material !== undefined && Object.hasOwn(look.materials, material);
    const [what, kind] = name.split(":") as [string, string | undefined];
    if (what === "ceiling") return has(look.ceiling) ? look.ceiling : "masonry";
    if (what === "earth") return "earth";
    const fallback = what === "construction" ? "masonry" : "earth";
    if (kind === undefined) return fallback;
    const base = baseKind(kind);
    if (what === "construction") {
      const entry = this.#construction(kind);
      if (typeof entry === "string") {
        if (has(entry)) return entry;
      } else if (entry != null) {
        const part =
          wallPart === undefined ? undefined : entry.parts?.[wallPart];
        if (has(part)) return part;
        if (
          wallPart === "sill" ||
          wallPart === "head" ||
          wallPart === "recess-back" ||
          wallPart === "soffit"
        ) {
          const reveal = entry.parts?.reveal;
          if (has(reveal)) return reveal;
        }
        if (has(entry.material)) return entry.material;
      }
    } else {
      const full = look.surfaces?.[kind];
      if (has(full)) return full;
      const surface = look.surfaces?.[base];
      if (has(surface)) return surface;
    }
    this.#miss(feature, kind, { type: "absent" });
    return fallback;
  }

  /** Copies a piece of the shell into its material's buffer, with its texture coordinates in repeats. */
  shell(source: MeshData, { wallPart, ...piece }: LayoutPiece): void {
    const material = this.#materialFor(piece.material, piece.feature, wallPart);
    const metres = this.#look.materials[material]?.texture?.metres ?? 1;
    const part = slice(source, piece.start, piece.count);
    for (let i = 0; i < part.uvs.length; i++)
      part.uvs[i] = (part.uvs[i] as number) / metres;
    const { start, count } = appendMesh(this.#target(material), part);
    const previous = this.#pieces.at(-1);
    if (
      previous?.material === material &&
      previous.feature === piece.feature &&
      previous.part === piece.part &&
      previous.side === piece.side &&
      previous.facingSpace === piece.facingSpace &&
      previous.start + previous.count === start &&
      this.#lastShellBuffer === piece.material
    ) {
      previous.count += count;
    } else {
      this.#add({ ...piece, material, start, count });
    }
    this.#lastShellBuffer = piece.material;
  }

  #add(piece: Piece): void {
    if (piece.count > 0) this.#pieces.push(piece);
  }

  /** Has the look make a placement, or makes its fallback. */
  place(placement: Placement, lod: Lod): void {
    const masonry = new Masonry(
      placement.group === "ceiling"
        ? (placement.masonry?.flatMap(penetrationCells) ?? [])
        : [],
    );
    const full =
      placement.variant === undefined
        ? placement.kind
        : `${placement.kind}.${placement.variant}`;
    const group = this.#look.kinds[placement.group] as
      Record<string, Kind<Placement>> | undefined;
    const kind = group?.[full] ?? group?.[placement.kind];
    const made =
      kind === undefined
        ? ({ type: "absent" } as const)
        : this.#make(kind, placement, lod);
    if (Array.isArray(made)) {
      for (const [side, buffers] of made) {
        for (const [material, buffer] of Object.entries(buffers)) {
          if (buffer.indices.length === 0) continue;
          const { start, count } = appendMesh(
            this.#target(material),
            clipMesh(buffer, masonry),
            placement.frame,
          );
          this.#add({
            feature: placement.feature,
            part: placement.group,
            kind: full,
            material,
            side,
            start,
            count,
          });
        }
      }
      return;
    }
    this.#miss(placement.feature, full, made);
    const preferred = this.#look.fallback;
    const material =
      !isRoofSurface(placement) &&
      preferred !== undefined &&
      Object.hasOwn(this.#look.materials, preferred)
        ? preferred
        : "masonry";
    for (const [side, buffer] of fallback(
      placement,
      this.#look.materials[material],
    )) {
      if (buffer.indices.length === 0) continue;
      const { start, count } = appendMesh(
        this.#target(material),
        clipMesh(buffer, masonry),
        placement.frame,
      );
      this.#add({
        feature: placement.feature,
        part: placement.group,
        kind: full,
        fallback: true,
        material,
        side,
        start,
        count,
      });
    }
  }

  /** The faces a look's kind makes, or the reason it failed. */
  #make(
    kind: Kind<Placement>,
    placement: Placement,
    lod: Lod,
  ): [Side, MeshBuffers][] | MissingKind["reason"] {
    const materials = Object.keys(this.#look.materials);
    const buffers = (): MeshBuffers =>
      Object.fromEntries(materials.map((m) => [m, createMeshBuffer()]));
    const inside = buffers();
    const outside = buffers();
    try {
      kind.make(
        lookInput(placement),
        { lod, inside, outside, ...(this.#exterior ? { exterior: true } : {}) },
        placement.side === "inside" ? inside : outside,
      );
    } catch (error) {
      return { type: "threw", message: thrownMessage(error) };
    }
    const made: [Side, MeshBuffers][] = [
      ["inside", inside],
      ["outside", outside],
    ];
    const cuts = isRoofSurface(placement) ? wallCutsOf(placement) : [];
    const masonry = isRoofSurface(placement)
      ? roofMasonry(placement)
      : undefined;
    for (const [side, set] of made) {
      for (const [material, buffer] of Object.entries(set)) {
        const message = bufferProblem(buffer, materials.includes(material));
        if (message !== undefined)
          return {
            type: "invalid",
            message: `${side} buffer ${material}: ${message}`,
          };
        if (cuts.some((cut) => crossesWallCut(buffer, cut))) {
          return {
            type: "invalid",
            message: `${side} buffer ${material}: crosses a roof's wall cut`,
          };
        }
        if (
          masonry?.cells.length &&
          [...roofTriangles(buffer)].some(
            (triangle) => masonry.firstCrossed(triangle) !== undefined,
          )
        ) {
          return {
            type: "invalid",
            message: `${side} buffer ${material}: crosses a roof's masonry penetration`,
          };
        }
      }
    }
    return made;
  }

  finish(lod: Lod): Model {
    const buffers: Record<string, MeshData> = {};
    const materials: Record<string, Material> = {};
    for (const [name, target] of [...this.#targets].sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      if (target.indices.length === 0) continue;
      buffers[name] = freezeMesh(target);
      const material = this.#look.materials[name];
      if (material !== undefined) materials[name] = material;
    }
    return {
      lod,
      materials,
      buffers,
      pieces: this.#pieces,
      missing: this.#missing,
    };
  }
}

/** Clips ceiling surfaces while retaining the look's interpolated vertex attributes. */
function clipMesh(mesh: MeshArrays, masonry: Masonry): MeshArrays {
  if (!masonry.cells.length) return mesh;
  const result: GrowableMesh = {
    positions: Array.from(mesh.positions),
    normals: Array.from(mesh.normals),
    uvs: Array.from(mesh.uvs),
    colours: Array.from(mesh.colours),
    indices: [],
  };
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const indices = Array.from(
      { length: 3 },
      (_, j) => mesh.indices[i + j] as number,
    );
    const triangle = indices.map((j): Vec3 => [
      mesh.positions[j * 3] as number,
      mesh.positions[j * 3 + 1] as number,
      mesh.positions[j * 3 + 2] as number,
    ]);
    const polygons = clearOfMasonry(triangle, masonry);
    if (polygons[0] === triangle) {
      result.indices.push(...indices);
      continue;
    }
    const [a, b, c] = triangle as [Vec3, Vec3, Vec3];
    const u = sub(b, a);
    const v = sub(c, a);
    const n = cross(u, v);
    const area = dot(n, n);
    for (const polygon of polygons) {
      const first = result.positions.length / 3;
      for (const p of polygon) {
        const offset = sub(p, a);
        const y = dot(cross(offset, v), n) / area;
        const z = dot(cross(u, offset), n) / area;
        const weights = [1 - y - z, y, z];
        const interpolate = (values: ArrayLike<number>, width: number) =>
          Array.from({ length: width }, (_, k) =>
            indices.reduce(
              (sum, j, m) =>
                sum +
                (values[j * width + k] as number) * (weights[m] as number),
              0,
            ),
          );
        const normal = interpolate(mesh.normals, 3);
        const length = Math.sqrt(
          normal.reduce((sum, value) => sum + value * value, 0),
        );
        result.positions.push(...p);
        result.normals.push(...normal.map((value) => value / length));
        result.uvs.push(...interpolate(mesh.uvs, 2));
        result.colours.push(...interpolate(mesh.colours, 3));
      }
      for (let j = 1; j + 1 < polygon.length; j++) {
        const ab = sub(polygon[j] as Vec3, polygon[0] as Vec3);
        const ac = sub(polygon[j + 1] as Vec3, polygon[0] as Vec3);
        const twiceArea = cross(ab, ac);
        if (dot(twiceArea, twiceArea) > 1e-20)
          result.indices.push(first, first + j, first + j + 1);
      }
    }
  }
  return result;
}

/** Tests triangles, including ones that span a bounded cut with every vertex outside its run. */
function crossesWallCut(
  buffer: MeshBuffer,
  { distance, limits }: ReturnType<typeof wallCutsOf>[number],
): boolean {
  const crosses = ([x, y]: Vec3) => distance([x, y]) < -1e-6;
  for (const triangle of roofTriangles(buffer)) {
    if (!triangle.some(crosses)) continue;
    const withinRun = limits.reduce(
      (face, { signed }) => clipFace(face, ([x, y]) => signed([x, y]) - 1e-6),
      triangle,
    );
    if (withinRun.some(crosses)) return true;
  }
  return false;
}

function* roofTriangles(buffer: MeshBuffer): Generator<Vec3[]> {
  for (let i = 0; i < buffer.indices.length; i += 3)
    yield buffer.indices
      .slice(i, i + 3)
      .map((index): Vec3 => [
        buffer.positions[index * 3] as number,
        buffer.positions[index * 3 + 1] as number,
        buffer.positions[index * 3 + 2] as number,
      ]);
}

function bufferProblem(
  buffer: MeshBuffer,
  knownMaterial: boolean,
): string | undefined {
  for (const field of [
    "positions",
    "normals",
    "uvs",
    "colours",
    "indices",
  ] as const) {
    if (!Array.isArray(buffer?.[field])) return `${field} must be an array`;
  }
  if (!knownMaterial && buffer.indices.length > 0)
    return "the material is not in the look";
  return checkMesh(buffer)[0];
}

export function formatMissingKind({
  feature,
  kind,
  reason,
  wall,
}: MissingKind): string {
  const threw = wall ? "dress threw" : "make threw";
  const invalid = wall ? "invalid dressing" : "invalid faces";
  const location = wall
    ? `, ${wall.face} face (${wall.side}) at [${wall.frame.origin.join(", ")}]`
    : "";
  const detail =
    reason.type === "absent"
      ? "the look has no such kind"
      : `${reason.type === "threw" ? threw : invalid}: ${reason.message}`;
  return `Missing kind ${kind} (${feature}${location}): ${detail}`.replace(
    /\s*[\r\n\u2028\u2029]+\s*/g,
    " ",
  );
}

function isRoofSurface(
  placement: Placement,
): placement is Extract<Placement, { facets: unknown }> {
  return (
    placement.group === "roof" &&
    placement.kind !== "dormer" &&
    placement.kind !== "parapet"
  );
}

/** The triangles from `start` to `start + count` of a mesh, with the vertices they use. */
export function slice(
  source: MeshArrays,
  start: number,
  count: number,
): GrowableMesh {
  const part: GrowableMesh = {
    positions: [],
    normals: [],
    uvs: [],
    colours: [],
    indices: [],
  };
  const renumber = new Map<number, number>();
  for (let i = start; i < start + count; i++) {
    const v = source.indices[i] as number;
    let n = renumber.get(v);
    if (n === undefined) {
      n = renumber.size;
      renumber.set(v, n);
      for (let k = 0; k < 3; k++) {
        part.positions.push(source.positions[3 * v + k] as number);
        part.normals.push(source.normals[3 * v + k] as number);
        part.colours.push(source.colours[3 * v + k] as number);
      }
      part.uvs.push(
        source.uvs[2 * v] as number,
        source.uvs[2 * v + 1] as number,
      );
    }
    part.indices.push(n);
  }
  return part;
}

/**
 * The builder's fallback for a placement whose kind is missing, in the placement's frame and in the
 * given material: a block that fills the bounds; for a roof, its facets as flat faces; for a
 * railing, a solid wall along its runs; and nothing for an arcade's dressing, a course or a variant
 * of a `flat` ceiling.
 */
export function fallback(
  placement: Placement,
  material: Material | undefined,
): [Side, MeshBuffer][] {
  const metres = material?.texture?.metres ?? 1;
  const side = createMeshBuffer();
  const back = createMeshBuffer();
  const result: [Side, MeshBuffer][] = [[placement.side, side]];
  if (placement.back !== undefined) result.push([placement.back, back]);
  const uv = (p: Vec3, n: Vec3): [number, number] => {
    const [x, y, z] = p;
    const up = Math.abs(n[2]) > 0.7;
    if (up) return [x / metres, y / metres];
    return Math.abs(n[0]) > Math.abs(n[1])
      ? [y / metres, z / metres]
      : [x / metres, z / metres];
  };
  if (placement.group === "arcade" || placement.group === "course")
    return result;
  if (placement.group === "ceiling" && placement.kind === "flat") return result;
  if (isRoofSurface(placement)) {
    const masonry = roofMasonry(placement);
    for (const facet of placement.facets) {
      const triangles = triangulate(facet.points.map((p) => [p[0], p[1]]));
      const under = facet.below === null ? undefined : createMeshBuffer();
      for (let i = 0; i < triangles.length; i += 3) {
        const corners = [0, 1, 2].map(
          (k) => facet.points[triangles[i + k] as number] as Vec3,
        );
        if (!(areaOf(corners) > 1e-12)) continue;
        for (const face of clearOfMasonry(corners, masonry)) {
          if (!(areaOf(face) > 1e-12)) continue;
          side.poly(face, uv, white, [0, 0, 1]);
          under?.poly(face, uv, white, [0, 0, -1]);
        }
      }
      if (under !== undefined && facet.below !== null)
        result.push([facet.below, under]);
    }
    return result;
  }
  if (placement.group === "construction") {
    const half = placement.thickness / 2;
    for (const run of placement.runs) {
      for (let i = 0; i + 1 < run.foot.length; i++) {
        const a = run.foot[i] as Vec3;
        const b = run.foot[i + 1] as Vec3;
        const at = run.top[i] as Vec3;
        const bt = run.top[i + 1] as Vec3;
        const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (length <= 1e-9) continue;
        const l: Vec3 = [
          (-(b[1] - a[1]) / length) * half,
          ((b[0] - a[0]) / length) * half,
          0,
        ];
        const move = (p: Vec3, s: number): Vec3 => [
          p[0] + l[0] * s,
          p[1] + l[1] * s,
          p[2],
        ];
        prism(
          side,
          back,
          [move(a, 1), move(b, 1), move(bt, 1), move(at, 1)],
          [move(a, -1), move(b, -1), move(bt, -1), move(at, -1)],
          uv,
        );
      }
    }
    return result;
  }
  const { min, max } = placement.bounds;
  if (!(max[0] > min[0] && max[1] > min[1] && max[2] > min[2])) return result;
  const corner = (x: number, y: number, z: number): Vec3 => [
    x ? max[0] : min[0],
    y ? max[1] : min[1],
    z ? max[2] : min[2],
  ];
  const faces: [Vec3[], Vec3][] = [
    [
      [corner(0, 0, 0), corner(1, 0, 0), corner(1, 0, 1), corner(0, 0, 1)],
      [0, -1, 0],
    ],
    [
      [corner(1, 1, 0), corner(0, 1, 0), corner(0, 1, 1), corner(1, 1, 1)],
      [0, 1, 0],
    ],
    [
      [corner(0, 1, 0), corner(0, 0, 0), corner(0, 0, 1), corner(0, 1, 1)],
      [-1, 0, 0],
    ],
    [
      [corner(1, 0, 0), corner(1, 1, 0), corner(1, 1, 1), corner(1, 0, 1)],
      [1, 0, 0],
    ],
    [
      [corner(0, 0, 1), corner(1, 0, 1), corner(1, 1, 1), corner(0, 1, 1)],
      [0, 0, 1],
    ],
    [
      [corner(0, 1, 0), corner(1, 1, 0), corner(1, 0, 0), corner(0, 0, 0)],
      [0, 0, -1],
    ],
  ];
  // A block between two sides faces each with the face towards it: an opening's back is +y, and
  // the underside of a shaft's filling is −z.
  const towardsBack = (facing: Vec3) =>
    placement.back !== undefined &&
    ((placement.group === "opening" && facing[1] > 0) ||
      (placement.group === "shaft" && facing[2] < 0));
  for (const [points, facing] of faces) {
    (towardsBack(facing) ? back : side).poly(points, uv, white, facing);
  }
  return result;
}

/**
 * Appends a solid between two quadrilaterals that face each other: `left` with its faces towards
 * `side`, `right` towards `back`, and the ends, top and foot towards `side`.
 */
function prism(
  side: MeshBuffer,
  back: MeshBuffer,
  left: Vec3[],
  right: Vec3[],
  uv: (p: Vec3, n: Vec3) => [number, number],
): void {
  const [a, b, c, d] = left as [Vec3, Vec3, Vec3, Vec3];
  const [e, f, g, h] = right as [Vec3, Vec3, Vec3, Vec3];
  const away = (from: Vec3[], to: Vec3[]): Vec3 => {
    const centre = (ps: Vec3[]) =>
      ps.reduce<Vec3>(
        (s, p) => [s[0] + p[0] / 4, s[1] + p[1] / 4, s[2] + p[2] / 4],
        [0, 0, 0],
      );
    const p = centre(from);
    const q = centre(to);
    return [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
  };
  side.poly([a, b, c, d], uv, white, away(left, right));
  back.poly([e, f, g, h], uv, white, away(right, left));
  side.poly([a, e, h, d], uv, white, away([a, e, h, d], [b, f, g, c]));
  side.poly([b, f, g, c], uv, white, away([b, f, g, c], [a, e, h, d]));
  side.poly([d, c, g, h], uv, white, [0, 0, 1]);
  side.poly([a, b, f, e], uv, white, [0, 0, -1]);
}

function areaOf([a, b, c]: Vec3[]): number {
  const u = [
    (b as Vec3)[0] - (a as Vec3)[0],
    (b as Vec3)[1] - (a as Vec3)[1],
    (b as Vec3)[2] - (a as Vec3)[2],
  ];
  const v = [
    (c as Vec3)[0] - (a as Vec3)[0],
    (c as Vec3)[1] - (a as Vec3)[1],
    (c as Vec3)[2] - (a as Vec3)[2],
  ];
  return (
    Math.hypot(
      (u[1] as number) * (v[2] as number) - (u[2] as number) * (v[1] as number),
      (u[2] as number) * (v[0] as number) - (u[0] as number) * (v[2] as number),
      (u[0] as number) * (v[1] as number) - (u[1] as number) * (v[0] as number),
    ) / 2
  );
}
