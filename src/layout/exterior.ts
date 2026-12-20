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
} from "../look.ts";
import type { BuildingModel } from "../model/types.ts";
import {
  appendMesh,
  checkMesh,
  checkPieces,
  freezeMesh,
  turn,
} from "../mesh/data.ts";
import { createMeshBuffer } from "../mesh/buffer.ts";
import { dot } from "../mesh/vec3.ts";
import { planarIndices, vertex } from "../mesh/planar.ts";
import { arrange, inRing, ringSegments } from "./arrangement.ts";
import { facetPlane, roofPointToPlot } from "./roof-geometry.ts";
import { buildLayout, slice, formatMissingKind } from "./build.ts";
import { exteriorLayout } from "./index.ts";
import { simplifiedArch } from "./holes.ts";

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

/** The closed roof volumes bound the hidden lofts above the ceilings. */
function roofVolumes(layout: Layout) {
  const ceilings = layout.pieces.flatMap((p) => {
    if (p.part !== "ceiling" || p.side !== "outside") return [];
    const data = layout.buffers[p.material] as MeshData;
    const triangles = [];
    for (let i = p.start; i < p.start + p.count; i += 3) {
      const points = [0, 1, 2].map((k) =>
        vertex(data.positions, data.indices[i + k] as number),
      );
      triangles.push({
        z: (points[0] as Vec3)[2],
        ring: points.map(([u, v]): Vec2 => [u, v]),
      });
    }
    return triangles;
  });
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
    // Test a vertical face just outside its wall. A sloping wall head
    // coincident with the roof is covered by the roof itself.
    const u = x + (n[2] === 0 ? n[0] * 0.001 : 0),
      v = y + (n[2] === 0 ? n[1] * 0.001 : 0);
    // The walls beneath an outdoor ceiling line an open passage.
    if (ceilings.some((c) => z <= c.z && inRing([u, v], c.ring))) return false;
    return covers.some(
      ({ gradient: g, constant, outline }) =>
        inRing([u, v], outline) &&
        g[0] * u + g[1] * v + constant > z + (n[2] === 0 ? 0.0001 : -0.00001),
    );
  }
  return { plates, belowRoof };
}

type RoofVolumes = ReturnType<typeof roofVolumes>;

// Check the face just beyond the masonry. Contract the corners towards the centre
// so a shared eaves line is tested from the interior of the triangle.
function hidden(points: Vec3[], n: Vec3, belowRoof: RoofVolumes["belowRoof"]) {
  const centre = [0, 1, 2].map((i) =>
    points.reduce((sum, p) => sum + (p[i] as number) / 3, 0),
  ) as Vec3;
  if (!belowRoof(centre, n)) return false;
  return points.every((p) =>
    belowRoof(
      p.map((v, j) => v * 0.995 + (centre[j] as number) * 0.005) as Vec3,
      n,
    ),
  );
}

function enclosedOpening(p: Placement): p is OpeningPlacement {
  return p.group === "opening" && p.side === "outside" && p.back === "inside";
}

function panels(source: Model, backs: Set<string>, { belowRoof }: RoofVolumes) {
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
        (piece.part === "wall" || piece.part === "mass") &&
        n[2] < 0.999
      ) {
        const points = [0, 1, 2].map((k) =>
          vertex(data.positions, data.indices[i + k] as number),
        );
        if (hidden(points, n, belowRoof)) continue;
      }
      // Outdoor rooms have separate ceilings. The roof underside is hidden.
      if (reduced && piece.part === "roof" && n[2] < 0) continue;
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

// A horizontal wall top can span the hidden loft. Use the union only if
// doing so saves triangles and keep the original top around open courts.
function wallTop(
  data: MeshData,
  ids: number[],
  plates: RoofVolumes["plates"],
  metres: number,
) {
  const z = vertex(data.positions, ids[0] as number)[2];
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
        for (const tri of face.triangles) {
          lid.poly(
            tri.map(([x, y]): Vec3 => [x, y, z]),
            ([x, y]) => [x / metres, y / metres],
            [1, 1, 1],
          );
        }
    }
    const reduced = planarIndices(freezeMesh(lid), lid.indices);
    if (reduced.length && reduced.length < ids.length)
      return slice({ ...lid, indices: reduced }, 0, reduced.length);
  }
  return undefined;
}

function compact(source: Model, layout: Layout): Model {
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
  const volumes = roofVolumes(layout);
  const openings = layout.placements.filter(enclosedOpening);
  const backs = new Set(
    openings.filter((p) => p.kind !== "door").map((p) => p.feature),
  );
  for (const { piece, indices, planar } of panels(source, backs, volumes)) {
    const data = source.buffers[piece.material] as MeshData;
    const ids = planar ? planarIndices(data, indices) : indices;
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
        if (
          !hidden(
            tri.map((id) => vertex(part.positions, id)),
            [0, 0, 1],
            volumes.belowRoof,
          )
        )
          kept.push(...tri);
      }
      if (!kept.length) continue;
      part = slice({ ...part, indices: kept }, 0, kept.length);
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

function drawing(layout: Layout, look: Look) {
  if (layout.lod === "reduced") {
    layout.placements = layout.placements.map((p) =>
      enclosedOpening(p) ? flatten(p) : p,
    );
  }
  const model = buildLayout(layout, look);
  if (model.missing.length)
    throw new RangeError(model.missing.map(formatMissingKind).join("\n"));
  const exterior = compact(model, layout);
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
  if (level === "mid")
    for (const [name, material] of Object.entries(model.materials)) {
      if (
        (material.opacity ?? 1) < 1 ||
        (material.alpha ?? "opaque") !== "opaque"
      )
        throw new RangeError(`Non-opaque mid exterior material ${name}`);
    }
}

/** Two exterior models of the same building and grounds. */
export function buildExteriors(
  building: BuildingModel,
  look: Look,
): ExteriorPair {
  const full = exteriorLayout(building, "full");
  const near = drawing(full, look);
  const mid = drawing(exteriorLayout(building, "reduced"), look);
  checkFeatures(full, near, "near");
  checkFeatures(full, mid, "mid");
  return { near, mid };
}
