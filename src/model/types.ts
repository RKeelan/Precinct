/**
 * The building model: a building file with everything worked out that needs no wall geometry.
 * Heights are numbers, types and defaults are expanded, outlines and paths are edges, divisions
 * are bays and lines, and copies are features of their own.
 *
 * Plan positions are in the frame of the plot, building or wing that holds the feature, as the
 * file writes them; `Holder.frame` moves them into the plot's. Heights are in the z of the plot
 * for a feature of the plot, and of the building for a feature of a building or of its wings.
 * Members the file leaves unstated, whose defaults need the layout to work out, stay absent.
 */

import type * as File from "../format/building.ts";
import type { Edge } from "./edges.ts";
import type { Frame } from "./frames.ts";
import type { Point } from "./vector.ts";

export type Id = File.Id;

/** The building model of one file. */
export interface BuildingModel {
  /** The file's identifier, which is also the identifier of its plot. */
  id: Id;
  name?: string;
  title?: string;
  plot: Plot;
  buildings: Map<Id, Building>;
  types: Types;
  /** Every feature in the file by identifier, copies included. */
  features: Map<Id, FeatureEntry>;
}

/** What a feature is. */
export type Sort =
  | "file"
  | "building"
  | "wing"
  | "space"
  | "area"
  | "wall"
  | "mass"
  | "opening"
  | "course"
  | "support"
  | "roof"
  | "dormer"
  | "shaft"
  | "stair"
  | "fixture"
  | "division"
  | "wall-type"
  | "opening-type"
  | "fixture-type";

/** One entry of the index of features. */
export interface FeatureEntry {
  id: Id;
  sort: Sort;
  /**
   * The identifier of the plot, building or wing that holds the feature. The file, its
   * buildings and its types are held by the plot, whose identifier is the file's.
   */
  holder: Id;
  /** For an area, the space it belongs to; for a dormer, its roof. */
  parent?: Id;
  /** The JSON Pointer of the feature in the file. A copy has the pointer of what it copies. */
  path: string;
  /** For a copy made by `bays` or `lines`, the written feature and the number of its bay or line. */
  copyOf?: { id: Id; number: number };
  /** For a feature written with `bays` or `lines`, the identifiers of its copies. */
  copies?: Id[];
  /**
   * Whether the feature is in the model. A feature whose finding leaves it without a meaning, or
   * that depends on such a feature, is not. A feature written with copies is in the model when
   * any of its copies is.
   */
  resolved: boolean;
}

export interface Types {
  walls: Map<Id, WallType>;
  openings: Map<Id, Hole>;
  fixtures: Map<Id, FixtureForm>;
}

/** A construction and a thickness, from a wall type or written in place. */
export interface WallType {
  /** The identifier of the type in `types.walls`, where the wall names one. */
  type?: Id;
  construction: File.ConstructionKind;
  thickness: number;
  /** Whether the type makes every edge entry that names it a party wall. */
  party: boolean;
}

/** The defaults that apply in a holder: for each property, the nearest that states it. */
export interface Defaults {
  /** The wall type of an unstated wall with a roofed space on one side. */
  wall?: WallType;
  /** The wall type of an unstated wall with a roofed space on both sides: `wall` where none states it. */
  partition?: WallType;
  surface: File.SurfaceKind;
  /** The thickness of a floor slab with nothing built beneath it. */
  floor: number;
}

export interface Level {
  as?: string;
  name: string;
  /** The identifier of the plot, building or wing that holds the level. */
  holder: Id;
  /** A name for display. */
  displayName?: string;
  height: number;
  solid: boolean;
  /** For a solid level, the height its masonry starts from. */
  from?: number;
  construction?: File.ConstructionKind;
}

/** What the plot, a building and a wing have in common: a frame, levels and features. */
export interface Holder {
  sort: "plot" | "building" | "wing";
  id: Id;
  name?: string;
  /** The holder's frame in the plot's. */
  frame: Frame;
  /** The holder's own levels. A wing's features may also name its building's. */
  levels: Map<string, Level>;
  defaults: Defaults;
  divisions: Map<Id, Division>;
  spaces: Map<Id, Space>;
  walls: Map<Id, FreeWall>;
  masses: Map<Id, Mass>;
  openings: Map<Id, Opening>;
  courses: Map<Id, Course>;
  supports: Map<Id, Support>;
  roofs: Map<Id, Roof>;
  shafts: Map<Id, Shaft>;
  stairs: Map<Id, Stair>;
  fixtures: Map<Id, Fixture>;
}

export interface Plot extends Holder {
  sort: "plot";
  outline: Outline;
  /** The edges of the outline on a public way, the principal one first. */
  frontage: number[];
  /** The direction of north, in degrees. */
  north: number;
  surface: File.SurfaceKind;
}

export interface Building extends Holder {
  sort: "building";
  /** The building's frame in the plot's, which is also `frame`. */
  placement: Frame;
  /** The direction the building faces in its own frame, in degrees. */
  facing: number;
  /** The direction the building faces in the plot's frame, in degrees. */
  plotFacing: number;
  wings: Map<Id, Wing>;
}

export interface Wing extends Holder {
  sort: "wing";
  /** The building the wing belongs to. */
  building: Id;
  /** The wing's frame in its building's. Its `frame` is in the plot's. */
  placement: Frame;
}

/** A closed outline's edges, anticlockwise. */
export interface Outline {
  edges: Edge[];
}

/** A path's edges, with a last edge back to the start when `closed`. */
export interface Path {
  edges: Edge[];
  closed: boolean;
}

/** What every feature has: where it is held and where it is written. */
export interface Feature {
  id: Id;
  holder: Id;
  /** The JSON Pointer of the feature in the file. */
  path: string;
  name?: string;
}

export interface Division extends Feature {
  from: Point;
  to: Point;
  /** The unit vector from `from` to `to`. */
  axis: Point;
  length: number;
  /** The length of each bay, numbered from `from`. */
  bays: number[];
  /** The distance of each division line from `from` along the axis. */
  lines: number[];
}

export interface Space extends Feature {
  /** The level the space belongs to. */
  level: string;
  /** The plot, building or wing that holds that level: a wing's space may name its building's. */
  levelHolder: Id;
  floor: number;
  outline: Outline;
  /** One entry for each edge of the outline. */
  edges: EdgeEntry[];
  /**
   * The JSON Pointer of each edge's entry: its place in `edges`, or `edges` itself where one entry
   * applies to every edge, or the space where the file writes no `edges`.
   */
  entryPaths: string[];
  ceiling: Ceiling;
  surface?: File.SurfaceKind;
  areas: Map<Id, Area>;
  inWall: boolean;
}

/**
 * What a space states about one edge: `null` for nothing. An entry the file writes but that does
 * not resolve, such as one naming a wall type that does not exist, is `"unresolved"`; its finding
 * has been made.
 */
export type EdgeEntry = null | "open" | "unresolved" | WallEntry | ArcadeEntry;

export interface WallEntry {
  entry: "wall";
  wall: WallType;
  bands?: ConstructionBand[];
  base?: number;
  top?: number;
  party: boolean;
}

/** A change of construction at a height in the plot's frame. */
export interface ConstructionBand {
  from: number;
  construction: File.ConstructionKind;
}

export interface ArcadeEntry {
  entry: "arcade";
  arcade: Arcade;
}

export interface Arcade {
  kind: File.ArcadeKind;
  /** The division lines along the edge. */
  division: EdgeDivision;
  support: File.ArcadeSupport;
  respond?: File.ArcadeRespond;
  /** The height the openings start from. */
  sill: number;
  height: number;
  head: Exclude<File.Head, "circle">;
  /**
   * The rise as written. Unlike a hole's, it is not worked out here where unstated: a round or
   * pointed head's rise follows from the span of the widest opening, which needs the supports,
   * responds and walls the layout places.
   */
  rise?: number;
  wall?: WallType;
}

/** The division lines that lie along one edge, as distances from the edge's start. */
export interface EdgeDivision {
  /** The named division, or none for a pattern written in place. */
  division?: Id;
  lines: { number: number; at: number }[];
}

/** What closes a space above. `"unresolved"` is a ceiling whose heights do not resolve. */
export type Ceiling = "none" | "roof" | "unresolved" | FlatCeiling | Vault;

export interface FlatCeiling {
  kind: File.CeilingKind;
  vault: false;
  top: number;
}

export interface Vault {
  kind: File.CeilingKind;
  vault: true;
  springing: number;
  top: number;
  /** For a barrel, the direction of its axis in degrees. */
  axis?: number;
  division?: Id;
  /** The first and last bay the space covers, with a division. */
  bays?: [first: number, last: number];
  /** The number of bays each compartment covers. */
  span: number;
  oculus?: number;
}

export interface Area extends Feature {
  space: Id;
  outline: Outline;
  rise: number;
  /** The height of the area's floor: its space's floor and its rise. */
  floor: number;
  surface?: File.SurfaceKind;
}

/** A height, or one that runs evenly from the start of a path to its end. */
export interface Span {
  start: number;
  end: number;
}

export interface FreeWall extends Feature {
  centreline: Path;
  wall: WallType;
  bands?: ConstructionBand[];
  base?: Span;
  top?: Span;
  walk: boolean;
  parapet?: File.WallParapet & { thickness: number };
}

export interface Mass extends Feature {
  outline: Outline;
  bottom: number;
  top: number;
  mode: File.MassMode;
  construction: File.ConstructionKind;
}

/** A hole and its filling, with its head's rise worked out where the head fixes it. */
export interface Hole {
  width: number;
  height: number;
  head: File.Head;
  rise?: number;
  front?: Required<File.FaceSize>;
  back?: Required<File.FaceSize>;
  inset?: number;
  depth?: number;
  kind?: File.OpeningKind;
  leaves?: 1 | 2;
  wicket?: { width: number; height: number };
  lights?: number;
  length?: number;
}

/** Where a thing stands along an edge. */
export interface EdgePlace {
  /** The space or free-standing wall, or for a dormer the roof, whose edge it is on. */
  on: Id;
  edge: number;
  /** The distance from the start of the edge to the thing's centre, along the edge. */
  at: number;
}

export interface Opening extends Feature, EdgePlace, Hole {
  type?: Id;
  /** The height of the hole's sill: as written, or the floor of its space or the foot of its free-standing wall. */
  sill?: number;
  /** Whether the file writes `sill`. */
  sillWritten: boolean;
  face: File.Face;
  entrance: boolean;
  lock: boolean;
  copyOf?: Id;
}

export interface Course extends Feature {
  kind: File.CourseKind;
  on: Id;
  edges: number[];
  face: File.Face;
  height: number;
}

export type Support = FreeSupport | AttachedSupport;

export interface FreeSupport extends Feature {
  placing: "free";
  kind: File.SupportKind;
  position: Point;
  /** For a pier, the direction of its width in degrees. */
  rotation: number;
  in?: Id;
  base?: number;
  height: number;
  diameter?: number;
  width?: number;
  depth?: number;
}

export interface AttachedSupport extends Feature, EdgePlace {
  placing: "attached";
  kind: File.SupportKind;
  /** Whether it stands on the corner at the start of the edge. */
  vertex: boolean;
  face: File.Face;
  base?: number;
  width: number;
  height: number;
  projection?: number;
  span?: number;
  copyOf?: Id;
}

export interface Roof extends Feature {
  kind: File.RoofKind;
  /** The space or mass whose outline the roof takes. */
  over?: Id;
  outline: Outline;
  eaves: number;
  abutments?: number[];
  /** For `pitched`, one entry for each edge. */
  slopes?: (Slope | null)[];
  rise?: number;
  /** For `pyramid`, `cone` and `spire`: the apex, the centroid of the outline where unstated. */
  apex?: Point;
  oculus?: number;
  overhang: number;
  walkable: boolean;
  parapet?: Required<File.RoofParapet>;
  dormers: Map<Id, Dormer>;
}

export interface Slope {
  pitch: number;
  eaves: number;
}

export interface Dormer extends Feature, EdgePlace {
  kind: File.DormerKind;
  roof: Id;
  sill: number;
  width: number;
  height: number;
  copyOf?: Id;
}

export interface Shaft extends Feature {
  outline: Outline;
  from: number;
  to: number;
  kind?: File.ShaftKind;
  barrier?: Required<File.ShaftBarrier>;
}

export type Stair = FlightStair | NewelStair;

export interface FlightStair extends Feature {
  kind: File.FlightStair["kind"];
  serves: number[];
  in?: Id;
  centreline: Path;
  width: number;
}

export interface NewelStair extends Feature {
  kind: File.NewelStair["kind"];
  serves: number[];
  in?: Id;
  position: Point;
  diameter: number;
  clockwise: boolean;
  exits: number[];
}

/** A fixture kind and its dimensions. */
export interface FixtureForm {
  kind: File.FixtureKind;
  height: number;
  width?: number;
  depth?: number;
  diameter?: number;
  light: boolean;
}

export interface Fixture extends Feature, FixtureForm {
  type?: Id;
  in?: Id;
  base?: number;
  placing: FixturePlacing;
  copyOf?: Id;
}

export type FixturePlacing =
  | { by: "position"; position: Point; rotation: number; roof?: Id }
  | ({ by: "edge"; face: File.Face } & EdgePlace)
  | { by: "path"; path: Path };
