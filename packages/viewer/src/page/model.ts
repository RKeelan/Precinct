/**
 * The model the page shows, as GLTFLoader gives it: one mesh for each material, whose `extras`
 * list its pieces. The page draws some of the pieces and not others by rewriting each mesh's
 * indices, cuts away what lies in the regions of hidden walls, and cuts what it draws at a
 * horizontal plane, showing the sections it makes.
 */

import {
  BackSide,
  type BufferAttribute,
  BufferGeometry,
  Float32BufferAttribute,
  type Material,
  Mesh,
  MeshBasicMaterial,
  type Object3D,
  Plane,
  Raycaster,
  Vector3,
} from "three";
import { outsideRegions, type Region, type Vertex } from "./clip.ts";
import { CUT_CLEARANCE, type FloorSupport } from "./cut.ts";

function clipHeight(height: number) {
  return height - CUT_CLEARANCE;
}

interface DrawnFloor {
  piece: LoadedPiece;
  mesh: Mesh;
  start: number;
  end: number;
}

function isFloor(piece: LoadedPiece) {
  return piece.part === "floor" || piece.part === "ground";
}

/** A run of triangles in one of the model's meshes. */
export interface LoadedPiece {
  feature: string;
  part: string;
  /** For a kind the look made, its full name. */
  kind?: string;
  start: number;
  count: number;
  mesh: Mesh;
  /** The height of the piece's highest point in the plot's z. */
  top: number;
  /** The height of the piece's lowest point in the plot's z. */
  bottom: number;
  owner: string | null;
}

type PieceRecord = [
  string,
  string,
  string,
  number,
  number,
  string | null | undefined,
  (true | null)?,
  (string | null)?,
];

/** Gives each owner its own indices and material, sharing the original vertex attributes. */
function partition(
  mesh: Mesh,
  records: PieceRecord[],
  ownerOf: (feature: string) => string | null,
): { mesh: Mesh; records: PieceRecord[]; owner: string | null }[] {
  const groups = new Map<string | null, PieceRecord[]>();
  for (const record of records) {
    const owner = ownerOf(record[7] ?? record[0]);
    const group = groups.get(owner) ?? [];
    group.push(record);
    groups.set(owner, group);
  }
  const source = mesh.geometry.index as BufferAttribute;
  mesh.geometry.setDrawRange(0, 0);
  return [...groups].map(([owner, group]) => {
    const indices: number[] = [];
    const pieces = group.map((record): PieceRecord => {
      const [, , , start, count] = record;
      const at = indices.length;
      for (let i = start; i < start + count; i++) indices.push(source.getX(i));
      const piece: PieceRecord = [...record];
      piece[3] = at;
      return piece;
    });
    const geometry = new BufferGeometry();
    for (const [name, attribute] of Object.entries(mesh.geometry.attributes)) {
      geometry.setAttribute(name, attribute);
    }
    geometry.setIndex(indices);
    const batch = new Mesh(geometry, (mesh.material as Material).clone());
    mesh.add(batch);
    return { mesh: batch, records: pieces, owner };
  });
}

/**
 * A model loaded from Precinct's glTF file, whose pieces can be drawn or left out. Beside each
 * mesh it keeps a remnant: a mesh of the same material holding what is left of the triangles that
 * hidden walls' regions cut. The remnants' geometries are the model's to free, by `dispose`.
 */
export class LoadedModel {
  readonly pieces: LoadedPiece[] = [];
  readonly meshes: Mesh[] = [];
  readonly owners = new Map<Mesh, string | null>();
  /** For each mesh, its remnant. */
  readonly remnants = new Map<Mesh, Mesh>();
  readonly #indices = new Map<Mesh, ArrayLike<number>>();
  /** What regions left of the triangles of picked pieces, by mesh, regions and pieces. */
  readonly #cuts = new Map<string, PieceCuts>();
  /** Terrain cuts follow the camera, so only the current cut for each mesh is kept. */
  readonly #terrainCuts = new Map<Mesh, PieceCuts>();

  constructor(root: Object3D, ownerOf?: (feature: string) => string | null) {
    const sources: { mesh: Mesh; records: PieceRecord[] }[] = [];
    root.traverse((object) => {
      const mesh = object as Mesh;
      const records = mesh.userData?.pieces;
      if (!mesh.isMesh || !Array.isArray(records)) return;
      sources.push({ mesh, records });
    });
    const batches = sources.flatMap(({ mesh, records }) =>
      ownerOf === undefined
        ? [{ mesh, records, owner: null }]
        : partition(mesh, records, ownerOf),
    );
    root.updateMatrixWorld(true);
    for (const { mesh, records, owner } of batches) {
      const index = mesh.geometry.index as BufferAttribute;
      this.meshes.push(mesh);
      this.owners.set(mesh, owner);
      this.#indices.set(mesh, index.array.slice());
      const position = mesh.geometry.getAttribute("position");
      const point = new Vector3();
      for (const [feature, part, , start, count, kind] of records) {
        let top = Number.NEGATIVE_INFINITY;
        let bottom = Number.POSITIVE_INFINITY;
        for (let i = start; i < start + count; i++) {
          point.fromBufferAttribute(position, index.getX(i));
          const height = point.applyMatrix4(mesh.matrixWorld).y;
          top = Math.max(top, height);
          bottom = Math.min(bottom, height);
        }
        this.pieces.push({
          feature,
          part,
          ...(typeof kind === "string" ? { kind } : {}),
          start,
          count,
          mesh,
          top,
          bottom,
          owner,
        });
      }
    }
    for (const mesh of this.meshes) {
      const remnant = new Mesh(new BufferGeometry(), mesh.material);
      remnant.position.copy(mesh.position);
      remnant.quaternion.copy(mesh.quaternion);
      remnant.scale.copy(mesh.scale);
      remnant.visible = false;
      mesh.parent?.add(remnant);
      remnant.updateWorldMatrix(false, false);
      this.remnants.set(mesh, remnant);
    }
  }

  /**
   * Draws the pieces `keep` keeps, and leaves the others out. Of the pieces `cuts` picks, what lies
   * within any of the regions, in the plot's frame, is cut away. What is left of the triangles cut
   * is kept for each set of wall regions and pieces. When `towards` gives the direction to the
   * camera in the plot's frame, the earth and ground surface are cut along sightlines into
   * sunken spaces.
   * The returned probe checks label anchors against the floor triangles drawn by this call.
   */
  show(
    keep: (piece: LoadedPiece) => boolean,
    regions: readonly Region[] = [],
    cuts: (piece: LoadedPiece) => boolean = () => false,
    towards?: readonly [number, number, number],
    heightOf: (owner: string | null) => number | undefined = () => undefined,
  ): FloorSupport {
    const terrain =
      towards === undefined ? [] : this.#sightlines(keep, towards);
    const regionsKey = JSON.stringify(regions);
    const floors = new Map<string, DrawnFloor[]>();
    const recordFloor = (
      piece: LoadedPiece,
      mesh: Mesh,
      start: number,
      end: number,
    ) => {
      if (!isFloor(piece) || start === end) return;
      const patches = floors.get(piece.feature) ?? [];
      patches.push({ piece, mesh, start, end });
      floors.set(piece.feature, patches);
    };
    this.meshes.forEach((mesh, number) => {
      const index = mesh.geometry.index as BufferAttribute;
      const array = index.array as Uint32Array | Uint16Array;
      const source = this.#indices.get(mesh) as ArrayLike<number>;
      const kept = this.pieces.filter((p) => p.mesh === mesh && keep(p));
      const wall = kept.filter((piece) =>
        regions.some((region) => appliesTo(region, piece, cuts)),
      );
      const ground = terrain.length === 0 ? [] : kept.filter(isTerrain);
      const key = `${number}|${regionsKey}|${wall.map((p) => this.pieces.indexOf(p)).join()}`;
      this.#terrainCuts.get(mesh)?.remnant.dispose();
      this.#terrainCuts.delete(mesh);
      let cut = ground.length === 0 ? this.#cuts.get(key) : undefined;
      if (cut === undefined) {
        cut = cutPieces(mesh, source, wall, regions, ground, terrain, cuts);
        if (ground.length === 0) this.#cuts.set(key, cut);
        else this.#terrainCuts.set(mesh, cut);
      }
      let at = 0;
      for (const piece of kept) {
        if (wall.includes(piece) || ground.includes(piece)) continue;
        recordFloor(piece, mesh, at, at + piece.count);
        for (let i = piece.start; i < piece.start + piece.count; i++) {
          array[at++] = source[i] as number;
        }
      }
      const remnant = this.remnants.get(mesh) as Mesh;
      for (const { piece, whole, left } of cut.floors) {
        recordFloor(piece, mesh, at + whole[0], at + whole[1]);
        recordFloor(piece, remnant, left[0], left[1]);
      }
      for (const corner of cut.whole) array[at++] = corner;
      index.needsUpdate = true;
      mesh.geometry.setDrawRange(0, at);
      mesh.visible = at > 0;
      remnant.geometry = cut.remnant;
      remnant.visible = cut.remnant.getAttribute("position").count > 0;
    });
    const ray = new Raycaster(new Vector3(), new Vector3(0, -1, 0), 0, 0.0002);
    return ({ at: [x, y, z], feature, onGround }) => {
      ray.ray.origin.set(x, z + 0.0001, -y);
      return (floors.get(feature) ?? []).some(({ piece, mesh, start, end }) => {
        if (piece.part !== (onGround ? "ground" : "floor")) return false;
        const height = heightOf(piece.owner);
        if (height !== undefined && z >= clipHeight(height)) return false;
        return ray
          .intersectObject(mesh, false)
          .some(
            ({ faceIndex }) =>
              faceIndex != null &&
              start <= faceIndex * 3 &&
              faceIndex * 3 < end,
          );
      });
    };
  }

  /** Frees the geometries of what regions left of the triangles they cut. */
  dispose() {
    for (const { remnant } of this.#cuts.values()) remnant.dispose();
    for (const { remnant } of this.#terrainCuts.values()) remnant.dispose();
    this.#cuts.clear();
    this.#terrainCuts.clear();
  }

  /**
   * The volume above each drawn floor, swept towards the parallel camera. Terrain ends at
   * ground level and the view clips it at the cut plane, so only slices below both matter.
   * At those heights the sweep depends only on the floor and the camera direction.
   */
  #sightlines(
    keep: (piece: LoadedPiece) => boolean,
    towards: readonly [number, number, number],
  ): Region[] {
    if (towards[2] <= 0) return [];
    const regions: Region[] = [];
    for (const [a, b, c] of this.triangles(
      (piece) => piece.part === "floor" && piece.top < 0 && keep(piece),
    )) {
      // In the plot's frame the upward-facing triangles wind anticlockwise.
      const area = (b.z - a.z) * (c.x - a.x) - (b.x - a.x) * (c.z - a.z);
      if (area <= 1e-9) continue;
      regions.push({
        plan: [
          [a.x, -a.z],
          [b.x, -b.z],
          [c.x, -c.z],
        ],
        base: a.y,
        sweep: towards,
      });
    }
    return regions;
  }

  /** The points, in the world, of the triangles of the pieces `keep` keeps. */
  *points(
    keep: (piece: LoadedPiece) => boolean,
    ceiling: (owner: string | null) => number | undefined = () => undefined,
  ): Generator<Vector3> {
    for (const piece of this.pieces) {
      if (!keep(piece)) continue;
      const source = this.#indices.get(piece.mesh) as ArrayLike<number>;
      const position = piece.mesh.geometry.getAttribute("position");
      const top = ceiling(piece.owner);
      for (let i = piece.start; i < piece.start + piece.count; i++) {
        const point = new Vector3()
          .fromBufferAttribute(position, source[i] as number)
          .applyMatrix4(piece.mesh.matrixWorld);
        if (top !== undefined) point.y = Math.min(point.y, top);
        yield point;
      }
    }
  }

  /** The triangles of the pieces `keep` keeps, as their corners in the world. */
  *triangles(
    keep: (piece: LoadedPiece) => boolean,
  ): Generator<[Vector3, Vector3, Vector3]> {
    const corners: Vector3[] = [];
    for (const point of this.points(keep)) {
      corners.push(point);
      if (corners.length === 3) {
        yield corners.splice(0, 3) as [Vector3, Vector3, Vector3];
      }
    }
  }
}

function isTerrain(piece: LoadedPiece): boolean {
  return piece.part === "ground" || piece.part === "earth";
}

function appliesTo(
  region: Region,
  piece: LoadedPiece,
  cuts: (piece: LoadedPiece) => boolean,
): boolean {
  return region.features?.includes(piece.feature) ?? cuts(piece);
}

/** The triangles of some pieces of one mesh, as regions leave them. */
interface PieceCuts {
  /** The corners of the triangles no region reaches. */
  whole: number[];
  /** What is left of the others, as a geometry with the mesh's attributes. */
  remnant: BufferGeometry;
  /** Each floor's index span in `whole` and vertex span in `remnant`. */
  floors: {
    piece: LoadedPiece;
    whole: [number, number];
    left: [number, number];
  }[];
}

/** Cuts the triangles of some pieces of one mesh by regions. */
function cutPieces(
  mesh: Mesh,
  source: ArrayLike<number>,
  pieces: readonly LoadedPiece[],
  regions: readonly Region[],
  terrain: readonly LoadedPiece[],
  sightlines: readonly Region[],
  cuts: (piece: LoadedPiece) => boolean,
): PieceCuts {
  const left = new Remnant(mesh);
  const whole: number[] = [];
  const floors: PieceCuts["floors"] = [];
  for (const [picked, cut] of [
    [pieces, regions],
    [terrain, sightlines],
  ] as const) {
    for (const piece of picked) {
      const start = whole.length;
      const first = left.count;
      const relevant =
        cut === regions
          ? cut.filter((region) => appliesTo(region, piece, cuts))
          : cut;
      for (let i = piece.start; i < piece.start + piece.count; i += 3) {
        const corners = [source[i], source[i + 1], source[i + 2]] as number[];
        if (!left.cut(corners, relevant)) whole.push(...corners);
      }
      if (isFloor(piece))
        floors.push({
          piece,
          whole: [start, whole.length],
          left: [first, left.count],
        });
    }
  }
  return { whole, remnant: left.geometry(), floors };
}

/** What is left of one mesh's triangles where regions cut them, gathered as triangles. */
class Remnant {
  readonly #mesh: Mesh;
  readonly #names: string[];
  readonly #values: number[][];
  count = 0;

  constructor(mesh: Mesh) {
    this.#mesh = mesh;
    this.#names = Object.keys(mesh.geometry.attributes);
    this.#values = this.#names.map(() => []);
  }

  /**
   * Cuts a triangle by the regions, keeping what is left outside them, and returns whether any
   * region reached it.
   */
  cut(corners: number[], regions: readonly Region[]): boolean {
    const triangle = corners.map((corner) => this.#vertex(corner));
    const parts = outsideRegions(triangle, regions);
    if (parts.length === 1 && parts[0] === triangle) return false;
    for (const part of parts) {
      for (let k = 1; k + 1 < part.length; k++) {
        for (const v of [part[0], part[k], part[k + 1]] as Vertex[]) {
          this.#add(v);
        }
      }
    }
    return true;
  }

  /** The triangles gathered, as a geometry with the mesh's attributes. */
  geometry(): BufferGeometry {
    const geometry = new BufferGeometry();
    this.#names.forEach((name, n) => {
      const size = this.#mesh.geometry.getAttribute(name).itemSize;
      geometry.setAttribute(
        name,
        new Float32BufferAttribute(this.#values[n] as number[], size),
      );
    });
    geometry.computeBoundingSphere();
    return geometry;
  }

  #vertex(corner: number): Vertex {
    const { geometry, matrixWorld } = this.#mesh;
    const world = new Vector3()
      .fromBufferAttribute(geometry.getAttribute("position"), corner)
      .applyMatrix4(matrixWorld);
    const values: number[] = [];
    for (const name of this.#names) {
      const attribute = geometry.getAttribute(name);
      for (let c = 0; c < attribute.itemSize; c++) {
        values.push(attribute.getComponent(corner, c));
      }
    }
    return { point: [world.x, -world.z, world.y], values };
  }

  #add(vertex: Vertex) {
    this.count++;
    let k = 0;
    this.#names.forEach((name, n) => {
      const size = this.#mesh.geometry.getAttribute(name).itemSize;
      const values = this.#values[n] as number[];
      for (let c = 0; c < size; c++) values.push(vertex.values[k++] as number);
    });
  }
}

/** The colour of the faces a cut makes through walls, slabs and the earth. */
export const CAP_COLOUR = 0x3b3835;

/**
 * A cut through a model at a horizontal plane. It clips every mesh at the plane, and draws the
 * back of every opaque face in one dark colour, so that where the cut opens a wall, a slab or the
 * earth, the inside of its faces shows as a solid section. Faces seen from behind show nowhere
 * else in a closed shell, so the dark faces are the sections. A view that hides walls opens the
 * shell too, so the backs are drawn whenever a view cuts or hides. The backs of glass and water,
 * which are seen through, are not drawn.
 */
export class Cut {
  readonly plane = new Plane(new Vector3(0, -1, 0), 0);
  readonly #planes = new Map<string | null, Plane>([[null, this.plane]]);
  readonly #backs = new Map<Mesh, string | null>();
  readonly #materials = new Map<Material, string | null>();

  constructor(model: LoadedModel) {
    for (const [original, remnant] of model.remnants) {
      const owner = model.owners.get(original) ?? null;
      for (const mesh of [original, remnant]) this.#add(mesh, owner);
    }
  }

  #add(mesh: Mesh, owner: string | null) {
    const material = mesh.material as Material;
    this.#materials.set(material, owner);
    if (material.transparent) return;
    const back = new Mesh(
      mesh.geometry,
      // The offset lets a front face that lies in the same plane as a back face show over it.
      new MeshBasicMaterial({
        color: CAP_COLOUR,
        side: BackSide,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
      }),
    );
    back.visible = false;
    mesh.add(back);
    this.#backs.set(back, owner);
    this.#materials.set(back.material as Material, owner);
  }

  /**
   * Cuts at a height in the world, or takes the cut away where the height is undefined, and draws
   * the backs of faces where it cuts or `open` says a view has hidden some walls.
   */
  set(
    cut: number | undefined | ((owner: string | null) => number | undefined),
    open: boolean,
  ) {
    const heightOf = typeof cut === "function" ? cut : () => cut;
    for (const [back, owner] of this.#backs) {
      // A remnant's geometry is made anew each time the model is shown.
      back.geometry = (back.parent as Mesh).geometry;
      back.visible = heightOf(owner) !== undefined || open;
    }
    for (const [material, owner] of this.#materials) {
      const height = heightOf(owner);
      const plane = this.#planes.get(owner) ?? this.plane.clone();
      this.#planes.set(owner, plane);
      // Clip away faces lying in the plane whole, despite rounding.
      if (height !== undefined) plane.constant = clipHeight(height);
      material.clippingPlanes = height === undefined ? null : [plane];
      material.needsUpdate = true;
    }
  }

  /** Frees what the cut made. */
  dispose() {
    for (const back of this.#backs.keys()) {
      back.removeFromParent();
      (back.material as Material).dispose();
    }
  }
}
