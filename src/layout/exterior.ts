/** Exterior drawings of masonry buildings and their grounds. */
import type {
  ExteriorPair,
  Look,
  Model,
  OpeningPlacement,
  Layout,
  Piece,
  Vec2,
  Vec3,
  MeshBuffer,
  MeshData,
  Material,
  Placement,
  Rgb,
} from "../look.ts";
import type { BuildingModel } from "../model/types.ts";
import {
  appendMesh,
  checkMesh,
  checkPieces,
  freezeMesh,
  type GrowableMesh,
  turn,
} from "../mesh/data.ts";
import { createMeshBuffer } from "../mesh/buffer.ts";
import { cross, dot, newell, sub } from "../mesh/vec3.ts";
import { planarIndices, vertex } from "../mesh/planar.ts";
import {
  arrange,
  inRing,
  ringArea,
  ringSegments,
  SNAP,
  triangulate,
} from "./arrangement.ts";
import {
  clearOfMasonry,
  clearOfWalls,
  clipFace,
  facetPlane,
  Masonry,
  type PlaneDistance,
  planBox,
  plotPointToRoof,
  roofMasonry,
  roofPointToPlot,
  wallCutsOf,
} from "./roof-geometry.ts";
import { BoxIndex } from "./box-index.ts";
import { buildLayout, slice, formatMissingKind } from "./build.ts";
import { exteriorLayout, UnbuiltError } from "./index.ts";
import type { OpenAir } from "./open-air.ts";
import { boxesOverlap, boxOfRing } from "./floors.ts";
import { simplifiedArch } from "./holes.ts";
import { drawsOpaque } from "./wall-dressing.ts";

// Keep the shape of the head but replace each curved side of an arch by one chord.
// The uncut wall behind the panel provides closure at every viewing angle.
function flatten(p: OpeningPlacement): OpeningPlacement {
  const { hole, frame } = p;
  const [c, s] = turn(frame.rotation);
  const [x, y, z] = frame.origin;
  const filling =
    hole.head === "pointed" ? simplifiedArch(hole.filling) : hole.filling;
  return {
    ...p,
    frame: { ...frame, origin: [x + 0.035 * s, y - 0.035 * c, z] },
    hole: {
      ...hole,
      surface: true,
      front: filling,
      filling,
      back: filling,
      inset: 0,
    },
  };
}

/**
 * The most by which a coordinate of a corner in a model can differ from the layout's. The layout
 * merges points within `SNAP`, and single precision keeps 24 binary digits.
 */
function roundingOf(model: Model): number {
  let largest = 0;
  for (const { positions } of Object.values(model.buffers))
    for (const value of positions) largest = Math.max(largest, Math.abs(value));
  return SNAP + largest * 2 ** -24;
}

/** The roofs bound the enclosed rooms, the lofts and the outdoor rooms beneath them. */
function roofVolumes(layout: Layout, openAir: OpenAir, rounding: number) {
  const plates = layout.placements.flatMap((p) => {
    if (p.group !== "roof" || !("facets" in p)) return [];
    const plot = roofPointToPlot(p);
    const z = Math.min(
      ...p.facets.flatMap((f) => f.points.map((q) => plot(q)[2])),
    );
    return [
      {
        z,
        outline: p.outline.map(([x, y]): Vec2 => {
          const [u, v] = plot([x, y, 0]);
          return [Math.fround(u), Math.fround(v)];
        }),
      },
    ];
  });
  const covers = layout.placements.flatMap((p) => {
    if (p.group !== "roof" || !("facets" in p)) return [];
    const plot = roofPointToPlot(p);
    return p.facets.flatMap((f) => {
      const points = f.points.map(plot);
      const plane = facetPlane(points);
      if (!plane) return [];
      const outline = points.map(([x, y]): Vec2 => [x, y]);
      return [{ ...plane, outline }];
    });
  });
  function belowRoof([x, y, z]: Vec3, n: Vec3) {
    // Test a vertical face just outside its wall. An underside in the plane
    // of the roof is covered by the roof itself.
    const u = x + (n[2] === 0 ? n[0] * 0.001 : 0),
      v = y + (n[2] === 0 ? n[1] * 0.001 : 0);
    return covers.some(
      ({ gradient: g, constant, outline }) =>
        inRing([u, v], outline) &&
        g[0] * u + g[1] * v + constant > z + (n[2] === 0 ? 0.0001 : -0.00001),
    );
  }
  // A face that is wholly below the roofs is hidden unless some part of it lines
  // an outdoor room or an open loft. Check it just beyond the masonry. Contract the
  // corners towards the centre so a shared eaves line is tested from the interior
  // of the triangle. A face that points up is for hiddenTop.
  function hidden(points: Vec3[], n: Vec3) {
    const centre = [0, 1, 2].map((i) =>
      points.reduce((sum, p) => sum + (p[i] as number) / 3, 0),
    ) as Vec3;
    if (!belowRoof(centre, n)) return false;
    return (
      points.every((p) =>
        belowRoof(
          p.map((v, j) => v * 0.995 + (centre[j] as number) * 0.005) as Vec3,
          n,
        ),
      ) && !openAir.faces(points, n)
    );
  }
  // The space beneath each part of the roofs that is drawn, and the masonry that stands through the
  // roofs, as convex cells. A roof is not drawn over that masonry, however little it stands above.
  const covered = layout.placements.flatMap((p) => {
    if (p.group !== "roof" || !("facets" in p)) return [];
    const plot = roofPointToPlot(p);
    const cuts = wallCutsOf(p);
    const masonry = roofMasonry(p);
    const toRoof = plotPointToRoof(p);
    // Masonry hides what is inside it, but not its own top, so its head is the one side of it that
    // rounding must never put a point beneath.
    const inside = masonry.cells.map((planes) =>
      planes.map((signed) =>
        allowing((point) => signed(toRoof(point)), rounding, "under"),
      ),
    );
    const drawn = p.facets.flatMap(({ points }) => {
      const plane = facetPlane(points.map(plot));
      if (!plane) return [];
      const { gradient: g, constant } = plane;
      const under: PlaneDistance = ([x, y, z]) =>
        g[0] * x + g[1] * y + constant - z;
      const indices = triangulate(points.map(([x, y]): Vec2 => [x, y]));
      return Array.from({ length: indices.length / 3 }, (_, i) =>
        [0, 1, 2].map((k) => points[indices[3 * i + k] as number] as Vec3),
      )
        .flatMap((triangle) => clearOfWalls(triangle, cuts, masonry))
        .map((part) => part.map(plot))
        .filter((part) => !isThin(part))
        .map((part) =>
          [...sidesOf(part), under].map((signed) =>
            allowing(signed, rounding, "in"),
          ),
        );
    });
    return [...drawn, ...inside];
  });
  const beneath = new Masonry(covered);
  // The top of a wall can stick out past the edge of a roof, and the head of a gable can stand
  // through it, so a top is hidden only where drawn roofs or masonry cover the whole of it.
  function hiddenTop(points: Vec3[], n: Vec3) {
    return (
      clearOfMasonry(points, beneath).every(isThin) && !openAir.faces(points, n)
    );
  }
  return {
    // A lid at the eaves can span a hidden loft but would cut an outdoor room in two.
    plates: plates.filter(
      ({ z, outline }) =>
        !openAir.faces(
          outline.map(([x, y]): Vec3 => [x, y, z]),
          [0, 0, 1],
        ),
    ),
    hidden,
    hiddenTop,
  };
}

/**
 * Makes the distance from one side of a cell allow for the rounding of the point that it is given,
 * each coordinate of which can be out by `rounding`. A steep side takes a larger allowance, since
 * moving a point across the slope changes its height above the side as well. With "in", a point on
 * the side counts as inside the cell. With "under", it does not where the side is above the cell.
 */
function allowing(
  signed: PlaneDistance,
  rounding: number,
  onSide: "in" | "under",
): PlaneDistance {
  const constant = signed([0, 0, 0]);
  const gradient = [
    signed([1, 0, 0]) - constant,
    signed([0, 1, 0]) - constant,
    signed([0, 0, 1]) - constant,
  ] as Vec3;
  const error =
    rounding * gradient.reduce((sum, part) => sum + Math.abs(part), 0);
  const allowance = onSide === "under" && gradient[2] < -1e-9 ? -error : error;
  return (point) => signed(point) + allowance;
}

/** The distances inward from the sides of a convex polygon that runs anticlockwise in plan. */
function sidesOf(polygon: Vec3[]): PlaneDistance[] {
  return polygon.flatMap(([ax, ay], k) => {
    const [bx, by] = polygon[(k + 1) % polygon.length] as Vec3;
    const length = Math.hypot(bx - ax, by - ay);
    // The direction of a side this short is all rounding.
    if (length < 1e-6) return [];
    return [
      ([x, y]: Vec3) => ((bx - ax) * (y - ay) - (by - ay) * (x - ax)) / length,
    ];
  });
}

/** Whether a convex polygon is under 0.02 mm wide, which is too thin to see. */
function isThin(polygon: Vec3[]): boolean {
  const start = polygon[0] as Vec3;
  const reach = Math.max(...polygon.map((p) => Math.hypot(...sub(p, start))));
  return Math.hypot(...newell(polygon)) <= 2e-5 * reach;
}

type RoofVolumes = ReturnType<typeof roofVolumes>;
type ExteriorLayout = ReturnType<typeof exteriorLayout>;

function enclosedOpening(p: Placement): p is OpeningPlacement {
  return p.group === "opening" && p.side === "outside" && p.back === "inside";
}

function panels(
  source: Model,
  backs: Set<string>,
  { hidden, hiddenTop }: RoofVolumes,
) {
  const reduced = source.lod === "reduced";
  const groups = new Map<
    string,
    { piece: Piece; indices: number[]; planar: boolean }
  >();
  for (const piece of source.pieces) {
    if (
      piece.side === "inside" &&
      !(!reduced && piece.part === "reveal" && backs.has(piece.feature))
    )
      continue;
    const data = source.buffers[piece.material] as MeshData;
    const planar =
      piece.part === "wall" ||
      piece.part === "floor" ||
      piece.part === "ground" ||
      piece.part === "mass" ||
      piece.part === "reveal";
    if (piece.part === "earth") continue;
    const key = JSON.stringify([
      piece.part,
      reduced && piece.part === "wall" ? null : piece.feature,
      piece.kind,
      piece.material,
    ]);
    for (let i = piece.start; i < piece.start + piece.count; i += 3) {
      const a = data.indices[i] as number;
      const n = vertex(data.normals, a);
      if (planar && n[2] < -0.999 && vertex(data.positions, a)[2] <= 0)
        continue;
      if (
        reduced &&
        (((piece.part === "wall" || piece.part === "mass") && n[2] < 0.999) ||
          (piece.part === "roof" && n[2] < 0))
      ) {
        const points = [0, 1, 2].map((k) =>
          vertex(data.positions, data.indices[i + k] as number),
        );
        if ((n[2] > 1e-6 ? hiddenTop : hidden)(points, n)) continue;
      }
      // The thresholds of adjacent bays form a continuous sill. Keep the
      // arch and jambs separate so each bay still has its own lining.
      const panel =
        reduced && piece.part === "reveal" && n[2] === 1
          ? JSON.stringify([
              piece.part,
              piece.feature.split(":bay-")[0],
              piece.kind,
              piece.material,
            ])
          : key;
      const patch = planar
        ? panel +
          JSON.stringify(
            [...n, dot(n, vertex(data.positions, a))].map((x) =>
              Math.round(x * 1000),
            ),
          )
        : key;
      let group = groups.get(patch);
      if (!group) {
        group = { piece, indices: [], planar };
        groups.set(patch, group);
      }
      group.indices.push(
        a,
        data.indices[i + 1] as number,
        data.indices[i + 2] as number,
      );
    }
  }
  return groups.values();
}

/** The least area, in square metres, of a triangle that has a normal. */
const leastArea = 1e-7;

/** Leaves out the triangles so thin that nobody can see them and that rounding can turn over. */
function withoutSlivers(mesh: MeshData, indices: number[]): number[] {
  return trianglesWhere(mesh, indices, (_, thin) => !thin);
}

/** Leaves out the triangles so thin that rounding has turned them over, or left them no area. */
function withoutTurned(mesh: MeshData, indices: number[]): number[] {
  return trianglesWhere(mesh, indices, (upright, thin) => upright || !thin);
}

/** The triangles to keep, by whether they face as their normal does and whether they are slivers. */
function trianglesWhere(
  mesh: MeshData,
  indices: number[],
  keep: (upright: boolean, thin: boolean) => boolean,
): number[] {
  const kept: number[] = [];
  for (let i = 0; i < indices.length; i += 3) {
    const ids = indices.slice(i, i + 3);
    const [a, b, c] = ids.map((id) => vertex(mesh.positions, id)) as [
      Vec3,
      Vec3,
      Vec3,
    ];
    const longest = Math.max(
      ...[sub(b, a), sub(c, b), sub(a, c)].map((v) => Math.hypot(...v)),
    );
    const across = cross(sub(b, a), sub(c, a));
    const upright = dot(across, vertex(mesh.normals, ids[0] as number)) > 0;
    if (keep(upright, Math.hypot(...across) <= 1e-4 * longest))
      kept.push(...ids);
  }
  return kept;
}

// A horizontal wall top can span the hidden loft. Use the union only if
// doing so saves triangles and keep the original top around open courts.
function wallTop(
  data: MeshData,
  ids: number[],
  plates: RoofVolumes["plates"],
  metres: number,
) {
  const z = vertex(data.positions, ids[0] as number)[2];
  // The panel key rounds heights to millimetres. Flattening a higher corner
  // onto a lower wall can hide the corner's top inside its own masonry.
  if (ids.some((id) => Math.abs(vertex(data.positions, id)[2] - z) > 1e-5))
    return undefined;
  const rings = plates
    .filter((plate) => Math.abs(plate.z - z) < 1e-5)
    .map((plate) => plate.outline);
  if (rings.length) {
    for (let i = 0; i < ids.length; i += 3)
      rings.push(
        ids.slice(i, i + 3).map((id) => {
          const [x, y] = vertex(data.positions, id);
          return [x, y];
        }),
      );

    const lid = createMeshBuffer();
    for (const face of arrange(ringSegments(rings))) {
      if (rings.some((r) => inRing(face.sample, r)))
        // The slivers stay until the lid is simplified, which needs triangles that meet edge to
        // edge. Some have no area, so `poly` cannot take them.
        for (const [x, y] of face.triangles.flat()) {
          lid.indices.push(lid.positions.length / 3);
          lid.positions.push(x, y, z);
          lid.normals.push(0, 0, 1);
          lid.uvs.push(x / metres, y / metres);
          lid.colours.push(1, 1, 1);
        }
    }
    const flat = freezeMesh(lid);
    const reduced = withoutSlivers(flat, planarIndices(flat, lid.indices));
    if (reduced.length && reduced.length < ids.length)
      return slice({ ...lid, indices: reduced }, 0, reduced.length);
  }
  return undefined;
}

/** A triangle of a part that finishes a surface, with its unit normal. */
interface Covering {
  corners: Vec3[];
  normal: Vec3;
}

function coveringsOf(
  data: Record<"positions" | "normals", ArrayLike<number>>,
  indices: ArrayLike<number>,
): Covering[] {
  return Array.from({ length: indices.length / 3 }, (_, i) => ({
    corners: [0, 1, 2].map((k) =>
      vertex(data.positions, indices[3 * i + k] as number),
    ),
    normal: vertex(data.normals, indices[3 * i] as number),
  }));
}

/** The coverings of a drawing, found by where they lie in plan. */
class Coverings {
  readonly #first: readonly Covering[];
  readonly #index: BoxIndex;
  readonly #added: Covering[] = [];

  constructor(first: readonly Covering[]) {
    this.#first = first;
    this.#index = new BoxIndex(first.map(({ corners }) => planBox(corners)));
  }

  add(more: readonly Covering[]): void {
    for (const covering of more) this.#added.push(covering);
  }

  /** The coverings that can lie on a part with these positions, in the order they were given. */
  over(positions: ArrayLike<number>): Covering[] {
    const points = Array.from({ length: positions.length / 3 }, (_, i) =>
      vertex(positions, i),
    );
    return [
      ...Array.from(
        this.#index.meeting(planBox(points)),
        (at) => this.#first[at] as Covering,
      ),
      ...this.#added,
    ];
  }
}

/** Two faces nearer than this, in metres, flicker where they overlap. */
const coplanar = 0.001;

/** The parts that finish a wall or a mass wherever they lie on its faces. */
const coverings = new Set(["roof", "floor", "cap"]);

/**
 * Leaves out what a covering hides of a wall or a mass. The head of a gable wall lies in the plane
 * of its roof, a low wall can end level with a floor, and the edge of a roof can be flush with the
 * wall beneath it. Both faces point the same way, so a renderer would show a mixture of the two. The
 * result is the part of the panel that is bare.
 */
function barePart(part: GrowableMesh, covering: Coverings) {
  const origin = vertex(part.positions, 0);
  const normal = vertex(part.normals, 0);
  // Work in the two directions that the panel faces least.
  const sizes = normal.map(Math.abs);
  const w = sizes.indexOf(Math.max(...sizes));
  const [u, v] = [(w + 1) % 3, (w + 2) % 3];
  const toPlane = (p: Vec3): Vec2 => [p[u] as number, p[v] as number];
  const fromPlane = ([x, y]: Vec2): Vec3 => {
    const p: Vec3 = [0, 0, 0];
    p[u] = x;
    p[v] = y;
    p[w] =
      (origin[w] as number) -
      ((normal[u] as number) * (x - (origin[u] as number)) +
        (normal[v] as number) * (y - (origin[v] as number))) /
        (normal[w] as number);
    return p;
  };
  const offset = (p: Vec3) =>
    dot(normal, p.map((v, i) => v - (origin[i] as number)) as Vec3);
  const triangles: { ids: number[]; ring: Vec2[] }[] = [];
  for (let i = 0; i < part.indices.length; i += 3) {
    const ids = part.indices.slice(i, i + 3);
    const ring = ids.map((id) => toPlane(vertex(part.positions, id)));
    triangles.push({ ids, ring });
  }
  const box = boxOfRing(triangles.flatMap(({ ring }) => ring));
  const covers = covering.over(part.positions).flatMap((face) => {
    if (
      dot(normal, face.normal) < 0.9999 ||
      !boxesOverlap(boxOfRing(face.corners.map(toPlane)), box)
    )
      return [];
    // Faces that lean apart by a little overlap only where they are close.
    const near = [1, -1].reduce(
      (points, side) => clipFace(points, (p) => coplanar - side * offset(p)),
      face.corners,
    );
    return near.length < 3 ? [] : [near.map(toPlane)];
  });
  if (covers.length === 0) return part;
  const rest = createMeshBuffer();
  let covered = false;
  const faces = arrange(
    ringSegments([...triangles.map(({ ring }) => ring), ...covers]),
  );
  for (const { sample, triangles: pieces } of faces) {
    const from = triangles.find(({ ring }) => inRing(sample, ring));
    if (from === undefined) continue;
    if (covers.some((ring) => inRing(sample, ring))) {
      covered = true;
      continue;
    }
    const [a, b, c] = from.ring as [Vec2, Vec2, Vec2];
    const twice = ringArea([a, b, c]);
    const texture = from.ids.map((id) => [
      part.uvs[2 * id] as number,
      part.uvs[2 * id + 1] as number,
    ]);
    const colour = vertex(part.colours, from.ids[0] as number);
    for (const tri of pieces) {
      if (Math.abs(ringArea(tri)) < leastArea) continue;
      rest.poly(
        tri.map(fromPlane),
        (corner) => {
          const p = toPlane(corner);
          const weights = [
            ringArea([p, b, c]) / twice,
            ringArea([a, p, c]) / twice,
            ringArea([a, b, p]) / twice,
          ];
          return [0, 1].map((i) =>
            weights.reduce(
              (sum, w, k) => sum + w * (texture[k]?.[i] as number),
              0,
            ),
          ) as Vec2;
        },
        colour,
        normal,
      );
    }
  }
  if (!covered) return part;
  if (rest.indices.length === 0) return undefined;
  const flat = freezeMesh(rest);
  const indices = withoutSlivers(flat, planarIndices(flat, rest.indices));
  if (indices.length === 0) return undefined;
  return slice({ ...rest, indices }, 0, indices.length);
}

function compact(source: Model, layout: Layout, openAir: OpenAir): Model {
  const buffers = new Map<string, MeshBuffer>();
  function buffer(name: string) {
    let b = buffers.get(name);
    if (!b) {
      b = createMeshBuffer();
      buffers.set(name, b);
    }
    return b;
  }
  const pieces: Piece[] = [];
  const volumes = roofVolumes(layout, openAir, roundingOf(source));
  const openings = layout.placements.filter(enclosedOpening);
  const backs = new Set(
    openings.filter((p) => p.kind !== "door").map((p) => p.feature),
  );
  const groups = [...panels(source, backs, volumes)];
  const covering = new Coverings(
    groups.flatMap(({ piece, indices }) =>
      coverings.has(piece.part)
        ? coveringsOf(source.buffers[piece.material] as MeshData, indices)
        : [],
    ),
  );
  for (const { piece, indices, planar } of groups) {
    const data = source.buffers[piece.material] as MeshData;
    const ids = planar
      ? withoutTurned(data, planarIndices(data, indices))
      : indices;
    if (ids.length === 0) continue;
    // Aliases of the same material object share a draw call.
    const material =
      Object.keys(source.materials).find(
        (name) => source.materials[name] === source.materials[piece.material],
      ) ?? piece.material;
    const top =
      layout.lod === "reduced" &&
      piece.part === "wall" &&
      vertex(data.normals, ids[0] as number)[2] === 1
        ? wallTop(
            data,
            ids,
            volumes.plates,
            source.materials[material]?.texture?.metres ?? 1,
          )
        : undefined;
    let part = top ?? slice({ ...data, indices: ids }, 0, ids.length);
    // A cap can span an entire loft after simplification. Only its exposed
    // ledge at the eaves needs to survive in the reduced drawing.
    if (
      layout.lod === "reduced" &&
      (piece.part === "mass" || piece.part === "wall") &&
      part.normals[2] === 1
    ) {
      const kept: number[] = [];
      for (let i = 0; i < part.indices.length; i += 3) {
        const tri = Array.from(part.indices.slice(i, i + 3));
        const corners = tri.map((id) => vertex(part.positions, id));
        if (!volumes.hiddenTop(corners, [0, 0, 1])) kept.push(...tri);
      }
      if (!kept.length) continue;
      part = slice({ ...part, indices: kept }, 0, kept.length);
    }
    if (piece.part === "mass" || piece.part === "wall") {
      const bare = barePart(part, covering);
      if (bare === undefined) continue;
      part = bare;
      // Wall tops of different materials can each be given the lid of the same loft.
      if (layout.lod === "reduced" && part.normals[2] === 1)
        covering.add(coveringsOf(part, part.indices));
    }
    const span = appendMesh(buffer(material), part);
    pieces.push({ ...piece, material, side: "outside", ...span });
  }

  const materials = { ...source.materials };
  if (layout.lod === "full") {
    for (const p of openings) {
      if (!backs.has(p.feature)) continue;
      const backing = createMeshBuffer();
      const back = p.hole.back;
      if (!back) throw new RangeError(`No backing profile for ${p.feature}`);
      backing.poly(
        back.map(([x, z]): Vec3 => [x, p.hole.depth, z]),
        () => [0, 0],
        [1, 1, 1],
        [0, -1, 0],
      );
      const material = "exterior-backing";
      if (source.materials[material])
        throw new RangeError("The exterior backing material name is in use");
      materials[material] = { colour: [0.015, 0.019, 0.023] };
      pieces.push({
        feature: p.feature,
        side: "outside",
        part: "cap",
        material,
        ...appendMesh(buffer(material), backing, p.frame),
      });
    }
  }
  return {
    lod: layout.lod,
    missing: [],
    pieces,
    materials: Object.fromEntries(
      [...buffers.keys()].map((k) => [k, materials[k] as Material]),
    ),
    buffers: Object.fromEntries(
      Array.from(buffers, ([k, b]) => [k, freezeMesh(b)]),
    ),
  };
}

/** The parts of the shell that take the material of a surface kind. */
const surfaceParts = new Set<Piece["part"]>([
  "ground",
  "floor",
  "area",
  "riser",
]);

/**
 * Makes surfaces such as water opaque, since an exterior drawing has nothing beneath them to see.
 * A kind can use an opaque material at the reduced level of detail, as a window does in place of
 * glass, but a look gives a surface one material for both levels. The colour is the one that the
 * surface has over earth, unless a texture is part of either, and the surface glows as brightly as
 * it does when it is blended. A material that anything other than a surface uses is left as it is.
 */
function opaqueSurfaces(model: Model, earth: Material | undefined) {
  for (const [name, material] of Object.entries(model.materials)) {
    const { opacity = 1, alpha, texture, colour, emissive } = material;
    const uniform = alpha === undefined || (alpha === "blend" && !texture);
    if (
      drawsOpaque(material) ||
      !uniform ||
      model.pieces.some((p) => p.material === name && !surfaceParts.has(p.part))
    )
      continue;
    const bed = texture || earth?.texture ? undefined : earth?.colour;
    model.materials[name] = {
      ...material,
      colour: bed
        ? (colour.map(
            (c, i) => c * opacity + (bed[i] as number) * (1 - opacity),
          ) as Rgb)
        : colour,
      ...(emissive && {
        emissive: {
          ...emissive,
          strength: (emissive.strength ?? 1) * opacity,
        },
      }),
      opacity: 1,
      alpha: "opaque",
    };
  }
}

function drawing({ layout, openAir }: ExteriorLayout, look: Look) {
  if (layout.lod === "reduced") {
    layout.placements = layout.placements.map((p) =>
      enclosedOpening(p) ? flatten(p) : p,
    );
  }
  const model = buildLayout(layout, look);
  if (model.missing.length)
    throw new RangeError(model.missing.map(formatMissingKind).join("\n"));
  const exterior = compact(model, layout, openAir);
  opaqueSurfaces(exterior, look.materials.earth);
  const problems = [
    ...checkPieces(exterior),
    ...Object.values(exterior.buffers).flatMap(checkMesh),
  ];
  if (problems.length) throw new RangeError(problems.join("\n"));
  return exterior;
}

// Test each placement, including repeated supports and the gate, independently of
// the wall subdivision. A look can legally omit small fittings in an ordinary build.
function checkFeatures(layout: Layout, model: Model, level: string) {
  const visible = new Set(model.pieces.map((p) => `${p.part}/${p.feature}`));
  for (const p of layout.placements) {
    if (p.side !== "outside" && p.back !== "outside") continue;
    // The shell makes the bay. Its moulding is optional at either distance.
    const part = p.group === "arcade" ? "reveal" : p.group;
    if (!visible.has(`${part}/${p.feature}`))
      throw new RangeError(`Missing ${level} exterior ${p.group} ${p.feature}`);
  }
  const clear = Object.keys(model.materials).filter(
    (name) => !drawsOpaque(model.materials[name] as Material),
  );
  // Name what stops a surface that shares the material from being made opaque.
  const refuse = (name: string | undefined) => {
    const users = model.pieces.filter((p) => p.material === name);
    const user = users.find((p) => !surfaceParts.has(p.part)) ?? users[0];
    if (user)
      throw new RangeError(
        `Non-opaque ${level} exterior material ${user.material} in ${user.part} ${user.feature}`,
      );
  };
  if (level !== "mid") {
    // A kind such as a window can be transparent here, but a surface cannot.
    refuse(
      clear.find((name) =>
        model.pieces.some(
          (p) => p.material === name && surfaceParts.has(p.part),
        ),
      ),
    );
    return;
  }
  // A filling with an enclosed space behind it is drawn on an unbroken wall. One between two
  // outdoor places is not, so a look can glaze it as it does at full detail.
  const between = layout.placements.filter(
    (p) =>
      p.group === "opening" &&
      p.side === "outside" &&
      p.back === "outside" &&
      model.pieces.some(
        ({ feature, material }) =>
          feature === p.feature && clear.includes(material),
      ),
  );
  if (between.length)
    throw new UnbuiltError(
      between.map(({ feature }) => ({
        feature,
        what: "an exterior opening between two outdoor places with a filling that is not opaque",
      })),
    );
  refuse(clear[0]);
}

/** Two exterior models of the same building and grounds. */
export function buildExteriors(
  building: BuildingModel,
  look: Look,
): ExteriorPair {
  return drawExteriors((lod) => exteriorLayout(building, lod, look), look);
}

/** Two exterior models drawn from the layouts that `layoutAt` gives at each level of detail. */
export function drawExteriors(
  layoutAt: (lod: Layout["lod"]) => ExteriorLayout,
  look: Look,
): ExteriorPair {
  const full = layoutAt("full");
  const near = drawing(full, look);
  const mid = drawing(layoutAt("reduced"), look);
  checkFeatures(full.layout, near, "near");
  checkFeatures(full.layout, mid, "mid");
  return { near, mid };
}
