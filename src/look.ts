/** The types of the look interface. See `docs/specs/look.md`. */

import type {
  ArcadeBaseKind,
  CourseBaseKind,
  FixtureBaseKind,
  Head,
  OpeningBaseKind,
  RoofBaseKind,
  ShaftBaseKind,
  SupportBaseKind,
  VaultBaseKind,
} from "./format/building.ts";

export type Vec2 = [number, number];
export type Vec3 = [number, number, number];

/** A colour in linear RGB, each component from 0 to 1. */
export type Rgb = [number, number, number];

/** The data supplied to a look is observational. */
export type LookInput<T> = T extends object
  ? { readonly [K in keyof T]: LookInput<T[K]> }
  : T;

/** The mark of a face. */
export type Side = "inside" | "outside";

export type Group =
  | "construction"
  | "opening"
  | "arcade"
  | "support"
  | "ceiling"
  | "roof"
  | "course"
  | "stair"
  | "shaft"
  | "fixture";

export interface Look {
  interface: 1;
  name: string;
  materials: Record<string, Material>;
  /** The material's name for each construction kind. */
  constructions?: Record<string, string | Construction>;
  /** The material's name for each surface kind. */
  surfaces?: Record<string, string>;
  /** The material of flat ceilings and floor slabs. */
  ceiling?: string;
  /** The material of fallback blocks. */
  fallback?: string;
  kinds: {
    [G in Group]?: Record<string, Kind<Extract<Placement, { group: G }>>>;
  };
}

export type WallPart =
  | "reveal"
  | "sill"
  | "head"
  | "recess-back"
  | "end"
  | "foot"
  | "top"
  | "soffit"
  | "cap";

export interface Construction {
  material: string;
  parts?: Partial<Record<WallPart, string>>;
  dress?: (face: LookInput<WallFace>) => WallDressing | undefined;
}

export interface WallFace {
  feature: string;
  building: string;
  buildingSeed: number;
  construction: string;
  frame: { origin: Vec3; rotation: number };
  thickness: number;
  outline: Vec2[];
  holes: WallHole[];
  cuts: Vec2[][];
  side: Side;
  back: Side;
  face: "inside" | "outside" | "left" | "right";
  party: boolean;
  run: WallRun;
  storeys: WallStorey[];
  boundaries: WallBoundary[];
  junctions: WallJunction[];
  lod: "full" | "reduced";
  seed: number;
  projection: number;
  flat: Vec2[][];
}

export interface WallHole {
  feature: string;
  kind?: string;
  head: OpeningPlacement["hole"]["head"];
  through: boolean;
  front: boolean;
  profile: Vec2[];
  filling: Vec2[];
  opposite?: Vec2[];
  inset: number;
  depth: number;
}

export interface WallRun {
  id: string;
  seed: number;
  length: number;
  start: number;
  direction: 1 | -1;
  /** Metres along the centreline per metre of local x. */
  scale: number;
}

export interface WallStorey {
  space: string;
  side: "near" | "far";
  from: number;
  to: number;
  floor: number;
  underside: Vec2[];
  ceiling?: Vec2[];
  springing?: number;
}

export interface WallBoundary {
  kind:
    | "foot"
    | "top"
    | "roof"
    | "storey"
    | "jetty"
    | "band"
    | "end"
    | "step"
    | "seam";
  points: Vec2[];
  neighbour?: string;
  construction?: string;
  offset?: number;
}

export interface WallJunction {
  id: string;
  seed: number;
  x: number;
  bottom: number;
  top: number;
  kind: "corner" | "tee" | "cross" | "continuation" | "end";
  walls: AdjoiningWall[];
}

export interface AdjoiningWall {
  feature: string;
  construction: string;
  thickness: number;
  direction: Vec2;
  party: boolean;
}

export interface WallDressing {
  field: WallFinish;
  panels: WallPanel[];
}

export interface WallFinish {
  material: string;
  uv?: (point: readonly [...Vec3], normal: readonly [...Vec3]) => Vec2;
  colour?: Rgb | ((point: readonly [...Vec3]) => Rgb);
}

export interface WallPanel extends WallFinish {
  outline: Vec2[];
  projection?: number;
  edge?: WallFinish;
}

export interface Material {
  colour: Rgb;
  roughness?: number;
  metalness?: number;
  opacity?: number;
  alpha?: "opaque" | "mask" | "blend";
  cutoff?: number;
  emissive?: { colour: Rgb; strength?: number };
  texture?: Texture;
}

export interface Texture {
  /** The length on a surface that one repeat covers. */
  metres: number;
  /** The preferred power-of-two image size in pixels per side, from 1 to 8192. */
  size?: number;
  /** Returns the image as a square of `size` pixels a side, in sRGB-encoded RGBA. */
  draw(size: number): Uint8ClampedArray | Promise<Uint8ClampedArray>;
}

export interface Kind<P extends Placement = Placement> {
  make: (
    placement: LookInput<P>,
    context: Context,
    buffers: MeshBuffers,
  ) => void;
}

export interface Context {
  /** A drawing of the exterior. Keep small visible features at both levels. */
  exterior?: boolean;
  lod: "full" | "reduced";
  inside: MeshBuffers;
  outside: MeshBuffers;
}

/** One buffer for each material of the look, keyed by the material's name. */
export type MeshBuffers = Record<string, MeshBuffer>;

/** The members every placement has. */
export interface PlacementBase {
  group: Group;
  /** The kind's base name. */
  kind: string;
  variant?: string;
  /** The identifier of the feature the kind is made for. */
  feature: string;
  /** The 32-bit FNV-1a hash of `feature`. */
  seed: number;
  /** The holding building's identifier, or the file's identifier for a plot feature. */
  building: string;
  /** The 32-bit FNV-1a hash of `building`, shared by placements in the building and its wings. */
  buildingSeed: number;
  /** Where the placement's frame lies in the model's frame, with its rotation in degrees. */
  frame: { origin: Vec3; rotation: number };
  dimensions: Record<string, number>;
  bounds: { min: Vec3; max: Vec3 };
  side: Side;
  back?: Side;
}

export type Placement =
  | RailingPlacement
  | OpeningPlacement
  | ArcadePlacement
  | SupportPlacement
  | FlatCeilingPlacement
  | VaultPlacement
  | RoofPlacement
  | DormerPlacement
  | ParapetPlacement
  | CoursePlacement
  | FlightPlacement
  | NewelPlacement
  | ShaftPlacement
  | FixturePlacement;

export interface RailingPlacement extends PlacementBase {
  group: "construction";
  kind: "railing";
  /** The centreline at the foot and at the top of each length of the wall between its gaps. */
  runs: { foot: Vec3[]; top: Vec3[] }[];
  thickness: number;
}

export interface OpeningPlacement extends PlacementBase {
  group: "opening";
  kind: OpeningBaseKind;
  hole: {
    /** A surface representation on a solid wall in a reduced exterior. */
    surface?: true;
    /** The hole's profile at the front face, in x and z. */
    front: Vec2[];
    /** The hole's profile at the filling, in x and z. */
    filling: Vec2[];
    /** The hole's profile at the back face, in x and z. A recess has none. */
    back?: Vec2[];
    head: Head;
    /** The distance from the front face to the filling. */
    inset: number;
    /** The wall's thickness at the hole, or the depth of a recess. */
    depth: number;
    /** `false` for a recess. */
    through: boolean;
  };
  wicket?: { width: number; height: number };
}

export interface ArcadePlacement extends PlacementBase {
  group: "arcade";
  kind: ArcadeBaseKind;
  /** The bay's opening, in x and z. */
  profile: Vec2[];
  /** The height the arcade's openings spring from, above the origin. */
  springing: number;
  thickness: number;
}

export interface SupportPlacement extends PlacementBase {
  group: "support";
  kind: SupportBaseKind;
}

/** A variant of a flat ceiling, which adds what hangs below the ceiling the builder makes. */
export interface FlatCeilingPlacement extends PlacementBase {
  group: "ceiling";
  kind: "flat";
  /** The space's clear interior, in plan. */
  outline: Vec2[];
  top: number;
  /** The outlines in plan of the shafts that pass through the ceiling. */
  holes: Vec2[][];
  /** Additive masonry volumes in the placement frame. */
  masonry?: RoofPenetration[];
}

export interface VaultPlacement extends PlacementBase {
  group: "ceiling";
  kind: VaultBaseKind;
  /** The space's clear interior, in plan. */
  outline: Vec2[];
  springing: number;
  top: number;
  /** Additive masonry volumes in the placement frame. */
  masonry?: RoofPenetration[];
  /** The direction of a barrel vault's axis, in degrees. */
  axis?: number;
  /** The edges of `outline` that make up a half-dome's open side. */
  openSide?: number[];
  /** With a division, one polygon in plan for each compartment. */
  compartments?: Vec2[][];
  /** The edges of `outline` with nothing standing on them between `springing` and `top`. */
  open: { edge: number; side: Side }[];
  /** The hole at the crown, in plan. */
  oculus?: Vec2[];
}

export interface RoofPlacement extends PlacementBase {
  group: "roof";
  kind: RoofBaseKind;
  facets: Facet[];
  /** The roof's outline, in plan. */
  outline: Vec2[];
  /** Wall joints and their guaranteed height of solid backing above the roof surface. */
  abutments?: {
    start: Vec2;
    end: Vec2;
    limitStart: boolean;
    limitEnd: boolean;
    clearance: number;
    /** Endpoints of the exposed joint, excluding ends closed by side walls. */
    flashing: [Vec2, Vec2];
  }[];
  /** Vertical masonry penetrations in the placement frame. */
  penetrations?: RoofPenetration[];
  /** Wall bodies that the covering and its overhang must clear. */
  wallBodies?: RoofWallBody[];
  apex?: Vec3;
}

export interface RoofPenetration {
  /** The anticlockwise perimeter of the masonry in plan. */
  outline: Vec2[];
  bottom: number;
  top: number;
}

export interface RoofWallBody extends RoofPenetration {
  /** The wall's base and head at stations along a straight centreline. */
  run?: {
    start: Vec2;
    direction: Vec2;
    base: { at: number; z: number }[];
    head: { at: number; z: number }[];
  };
}

/** One planar polygon of a roof's surface. */
export interface Facet {
  /** The facet's corners, anticlockwise seen from above. */
  points: Vec3[];
  /** What each edge is, edge i from point i. */
  edges: FacetEdge[];
  /** The mark of what the underside faces, or `null` where nothing is open to it. */
  below: Side | null;
}

export type FacetEdge =
  | "eaves"
  | "verge"
  | "ridge"
  | "hip"
  | "valley"
  | "seam"
  | "wall"
  | "wall-return"
  | "cut";

export interface DormerPlacement extends PlacementBase {
  group: "roof";
  kind: "dormer";
  /** The pitch of the slope the dormer stands on, in degrees. */
  pitch: number;
}

export interface ParapetPlacement extends PlacementBase {
  group: "roof";
  kind: "parapet";
  /** The line of the parapet's outer face at its foot, directed so that the parapet lies on the left. */
  run: Vec3[];
  thickness: number;
}

export interface CoursePlacement extends PlacementBase {
  group: "course";
  kind: CourseBaseKind;
  /** The lines the course follows along the wall's face, with the wall on the left. */
  runs: Vec3[][];
  /** For a plinth, the height of the wall's foot. */
  base?: number;
}

export interface FlightPlacement extends PlacementBase {
  group: "stair";
  kind: "flight" | "ladder";
  /** The centreline, with the height reached at each point. */
  path: Vec3[];
}

export interface NewelPlacement extends PlacementBase {
  group: "stair";
  kind: "newel";
  /**
   * For each height served, its height above the origin, its exit's direction in degrees, the
   * angle in degrees the stair winds through to it from the stop before, and the number of steps
   * it takes from the stop before; the last two are 0 at the first.
   */
  stops: { height: number; direction: number; sweep: number; steps: number }[];
  clockwise: boolean;
}

export interface ShaftPlacement extends PlacementBase {
  group: "shaft";
  kind: ShaftBaseKind;
  /** The shaft's outline, in plan. */
  outline: Vec2[];
  /** The height of the floor the filling closes. */
  top: number;
  /** The mark of what lies below the filling. `side` is the mark of what lies above it. */
  back: Side;
}

export interface FixturePlacement extends PlacementBase {
  group: "fixture";
  kind: FixtureBaseKind;
  /** For a fixture on a path, the centreline at its foot. */
  path?: Vec3[];
  /** The roof surface within the footprint, in the placement's frame. */
  roofSurface?: { points: Vec3[]; perimeter: boolean[] }[];
  light: boolean;
}

/** The faces of one material, as indexed triangles. */
export interface MeshBuffer {
  vertexCount(): number;
  positions: number[];
  normals: number[];
  uvs: number[];
  colours: number[];
  indices: number[];

  /**
   * Appends a convex, planar polygon as triangles with one flat normal: a fan from its first point,
   * or another division where a triangle of the fan would be a sliver.
   */
  poly(
    points: Vec3[],
    uvs: Vec2[] | ((point: Vec3, normal: Vec3) => Vec2),
    colour: Rgb | Rgb[] | ((point: Vec3) => Rgb),
    facing?: Vec3,
  ): void;

  /** Appends the patch between four corners as `nu` by `nv` quadrilaterals with one flat normal. */
  grid(
    c00: Vec3,
    c10: Vec3,
    c11: Vec3,
    c01: Vec3,
    nu: number,
    nv: number,
    uv: (a: number, t: number) => Vec2,
    colour: (point: Vec3, a: number, t: number) => Rgb,
    facing?: Vec3,
  ): void;
}

/** The shell and the placements of a building, made without a look. */
export interface Layout {
  exterior?: boolean;
  lod: "full" | "reduced";
  buffers: Record<string, MeshData>;
  pieces: LayoutPiece[];
  placements: Placement[];
  wallFaces: LayoutWallFace[];
}

export interface LayoutWallFace {
  face: WallFace;
  /** Indices of the ordinary face's pieces in the layout. */
  pieces: number[];
  /** Boundary of the ordinary mesh at float32 precision, with source seams removed. */
  ordinaryPerimeter: [Vec3, Vec3][];
  /** Snapshot tying the perimeter to its ordinary pieces. */
  ordinaryPerimeterSource: string;
}

export interface LayoutPiece extends Piece {
  /** The cut or exposed surface that supplies this construction piece's material. */
  wallPart?: WallPart;
}

export interface ExteriorPair {
  near: Model;
  mid: Model;
}

export interface Model {
  lod: "full" | "reduced";
  materials: Record<string, Material>;
  buffers: Record<string, MeshData>;
  pieces: Piece[];
  /** The kinds for which the builder used a fallback. */
  missing: MissingKind[];
}

export interface MissingKind {
  feature: string;
  kind: string;
  wall?: Pick<WallFace, "face" | "side" | "frame">;
  reason: { type: "absent" } | { type: "threw" | "invalid"; message: string };
}

export interface MeshData {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  colours: Float32Array;
  indices: Uint32Array;
}

/** A part of the shell, which the builder makes itself. */
export type ShellPart =
  | "wall"
  | "party"
  | "reveal"
  | "floor"
  | "area"
  | "riser"
  | "ceiling"
  | "slab"
  | "cut"
  | "cap"
  | "mass"
  | "ground"
  | "earth";

/** A run of triangles in one material's buffer. */
export interface Piece {
  feature: string;
  /** The space a wall face looks into on a boundary between different cut owners. */
  facingSpace?: string;
  /** What the piece is: a placement's group, or a part of the shell. */
  part: Group | ShellPart;
  /** For a made kind, its full name. */
  kind?: string;
  /** Present when the builder made the piece in place of a missing kind. */
  fallback?: true;
  material: string;
  side: Side;
  /** The piece's first index in `indices`. */
  start: number;
  /** The number of indices. */
  count: number;
}
