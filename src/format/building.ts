/**
 * The types of a building file as it is written, following `schema/building-v1.json`.
 * See `docs/specs/building.md`.
 */

/** A lower-case kebab-case identifier. */
export type Id = string;

/** A kind's name: a base name, with or without a full stop and a variant. */
export type KindName<Base extends string> = Base | `${Base}.${string}`;

/** A plan position, `[x, y]`. */
export type Point = [x: number, y: number];

/** A plan position whose optional third number makes the edge that starts there an arc. */
export type PathPoint = Point | [x: number, y: number, bulge: number];

export type Path = PathPoint[];

/** An angle in degrees, or a direction `[dx, dy]` for the frame's +x axis. */
export type Rotation = number | Point;

/** A number, a level's name, or a level and an offset. */
export type Height = number | Id | LevelOffset;

export interface LevelOffset {
  level: Id;
  offset?: number;
}

/** One height, or a pair for the start and the end of a path. */
export type HeightOrPair = Height | [start: Height, end: Height];

export type Outline = RectOutline | CircleOutline | PointsOutline;

export interface RectOutline {
  rect: [x: number, y: number, width: number, depth: number];
}

export interface CircleOutline {
  circle: [x: number, y: number, radius: number];
}

export interface PointsOutline {
  points: PathPoint[];
}

/** A face of a wall: `inside` and `outside` on an edge of a space, `left` and `right` on a path. */
export type Face = "inside" | "outside" | "left" | "right";

export type Head = "flat" | "round" | "segmental" | "pointed" | "circle";

/** A pair of numbers, `[first, last]`. */
export type IndexRange = [first: number, last: number];

export type ConstructionBaseKind =
  "masonry" | "timber-frame" | "timber" | "earth" | "railing";
export type ConstructionKind = KindName<ConstructionBaseKind>;

export type SurfaceBaseKind =
  "earth" | "grass" | "gravel" | "stone" | "tile" | "timber" | "water";
export type SurfaceKind = KindName<SurfaceBaseKind>;

export type OpeningBaseKind =
  | "door"
  | "gate"
  | "window"
  | "louvre"
  | "grille"
  | "loop"
  | "portcullis"
  | "drawbridge"
  | "niche"
  | "fireplace";
export type OpeningKind = KindName<OpeningBaseKind>;

export type ArcadeBaseKind = "arcade" | "colonnade";
export type ArcadeKind = KindName<ArcadeBaseKind>;

export type SupportBaseKind =
  "column" | "pier" | "pilaster" | "corbel" | "buttress" | "flying-buttress";
export type SupportKind = KindName<SupportBaseKind>;

export type VaultBaseKind = "barrel" | "groin" | "rib" | "half-dome" | "dome";
export type CeilingBaseKind = "flat" | VaultBaseKind;
export type CeilingKind = KindName<CeilingBaseKind>;

export type RoofBaseKind =
  "pitched" | "flat" | "pyramid" | "cone" | "spire" | "dome";
export type RoofKind = KindName<RoofBaseKind>;

export type DormerKind = KindName<"dormer">;

export type ParapetKind = KindName<"parapet">;

export type CourseBaseKind = "plinth" | "string-course" | "cornice";
export type CourseKind = KindName<CourseBaseKind>;

export type StairBaseKind = "flight" | "newel" | "ladder";
export type StairKind = KindName<StairBaseKind>;

export type ShaftBaseKind = "hatch" | "grille";
export type ShaftKind = KindName<ShaftBaseKind>;

export type FixtureKind = KindName<FixtureBaseKind>;

export type FixtureBaseKind =
  | "hearth"
  | "fire"
  | "oven"
  | "brazier"
  | "lamp"
  | "altar"
  | "basin"
  | "tomb"
  | "monument"
  | "bell"
  | "latrine"
  | "well"
  | "tank"
  | "channel"
  | "stable-stall"
  | "barrier"
  | "target"
  | "hanging"
  | "pulpit"
  | "bench"
  | "stall"
  | "seat"
  | "table"
  | "bed"
  | "chest"
  | "cupboard"
  | "shelf"
  | "lectern"
  | "cask"
  | "rack"
  | "mat"
  | "chimney"
  | "smoke-louvre"
  | "bell-turret"
  | "finial";

export interface BuildingFile {
  $schema?: string;
  version: 1;
  id: Id;
  name?: string;
  title?: string;
  types?: Types;
  defaults?: Defaults;
  plot: Plot;
  buildings?: Record<Id, BuildingEntry>;
}

export interface Types {
  walls?: Record<Id, NamedWallType>;
  openings?: Record<Id, OpeningType>;
  fixtures?: Record<Id, FixtureType>;
}

export interface WallSpec {
  name?: string;
  construction: ConstructionKind;
  thickness: number;
}

/** A wall type defined in `types.walls`. */
export interface NamedWallType extends WallSpec {
  /** When `true`, every edge entry that names the type is a party wall. */
  party?: boolean;
}

/** The identifier of a wall type, or a construction and a thickness. */
export type WallType = Id | WallSpec;

export interface Defaults {
  wall?: WallType;
  partition?: WallType;
  surface?: SurfaceKind;
  /** The thickness of a floor slab with nothing built beneath it. */
  floor?: number;
}

/** The feature members shared by the plot, a building and a wing. */
export interface Features {
  levels?: Record<Id, Level>;
  divisions?: Record<Id, Division>;
  spaces?: Record<Id, Space>;
  walls?: Record<Id, FreeWall>;
  masses?: Record<Id, Mass>;
  openings?: Record<Id, Opening>;
  courses?: Record<Id, Course>;
  supports?: Record<Id, Support>;
  roofs?: Record<Id, Roof>;
  shafts?: Record<Id, Shaft>;
  stairs?: Record<Id, Stair>;
  fixtures?: Record<Id, Fixture>;
}

export interface Plot extends Features {
  name?: string;
  outline: Outline;
  /** The edges of the outline on a public way, the principal one first. */
  frontage: number[];
  north?: number;
  surface?: SurfaceKind;
}

export interface BuildingEntry extends Features {
  name?: string;
  origin: Point;
  rotation?: Rotation;
  /** The height of the building's zero above the plot's. */
  datum?: number;
  facing?: number;
  defaults?: Defaults;
  wings?: Record<Id, WingEntry>;
}

export interface WingEntry extends Features {
  name?: string;
  origin?: Point;
  rotation?: Rotation;
  defaults?: Defaults;
}

/** A level's height, or an object that states it. */
export type Level = number | LevelSpec;

export interface LevelSpec {
  as?: string;
  name?: string;
  height: number;
  /** When `true`, the level is a podium. */
  solid?: boolean;
  from?: Height;
  construction?: ConstructionKind;
}

export interface Division {
  name?: string;
  from: Point;
  to: Point;
  pattern: Pattern;
}

export type Pattern = PatternEntry[];

/** One bay's length, or a number of bays that are each `length` long or share what is left. */
export type PatternEntry = number | { count: number; length?: number };

export interface AtPosition {
  /** The distance from the start of the edge to the centre of the thing. */
  at: number;
}

export interface BayPosition {
  /** A bay, or a run of bays, that one thing is centred on. */
  bay: number | IndexRange;
}

export interface BaysPosition {
  /** A run of bays, with one copy of the thing in each. */
  bays: IndexRange;
}

export interface LinePosition {
  line: number;
}

export interface LinesPosition {
  /** A run of division lines, with one copy of the thing on each. */
  lines: IndexRange;
}

export interface VertexPosition {
  vertex: true;
}

export interface PositionOptions {
  /** The division that bays and lines count in. */
  division?: Id;
  /** A distance along the edge from the position given. */
  offset?: number;
}

/** A position along an edge by distance or by bay. */
export type BayEdgePosition = (AtPosition | BayPosition | BaysPosition) &
  PositionOptions;

/** A position along an edge by distance, by bay or by division line. */
export type LineEdgePosition = (
  AtPosition | BayPosition | BaysPosition | LinePosition | LinesPosition
) &
  PositionOptions;

export interface Space {
  name?: string;
  level: Id;
  floor?: Height;
  outline: Outline;
  /** One entry for each edge of the outline, or one entry for every edge. */
  edges?: (Edge | null)[] | Edge;
  ceiling: Ceiling;
  surface?: SurfaceKind;
  areas?: Record<Id, Area>;
  inWall?: boolean;
}

/** The word `open`, a wall type's identifier, a wall, or an arcade. */
export type Edge = string | WallEdge | ArcadeEdge;

export interface WallEdge {
  bands?: ConstructionBand[];
  wall: WallType;
  base?: Height;
  top?: Height;
  /** When `true`, the wall's far face is built against something outside the file. */
  party?: boolean;
}

export interface ConstructionBand {
  from: Height;
  construction: ConstructionKind;
}

export interface ArcadeEdge {
  arcade: Arcade;
}

export type Arcade = {
  kind: ArcadeKind;
  support: ArcadeSupport;
  respond?: ArcadeRespond;
  sill?: Height;
  height: number;
  head?: Exclude<Head, "circle">;
  rise?: number;
  wall?: WallType;
} & ({ division: Id } | { pattern: Pattern });

export type ArcadeSupport =
  | { kind: KindName<"column">; diameter: number }
  | { kind: KindName<"pier">; width: number; depth: number };

export interface ArcadeRespond {
  kind: KindName<"pilaster">;
  width: number;
  projection: number;
}

export type Ceiling = "none" | "roof" | FlatCeiling | Vault;

export interface FlatCeiling {
  kind: KindName<"flat">;
  top: Height;
}

export interface Vault {
  kind: KindName<VaultBaseKind>;
  top: Height;
  springing: Height;
  axis?: number;
  division?: Id;
  /** The number of the division's bays each compartment covers. */
  span?: number;
  oculus?: number;
}

export interface Area {
  name?: string;
  outline: Outline;
  /** The area's height above the space's floor. */
  rise: number;
  surface?: SurfaceKind;
}

export type FreeWall = {
  bands?: ConstructionBand[];
  name?: string;
  path: Path;
  closed?: boolean;
  base?: HeightOrPair;
  top?: HeightOrPair;
  /** When `true`, the top of the wall is a walkway. */
  walk?: boolean;
  parapet?: WallParapet;
} & (
  | { type: Id; construction?: never; thickness?: never }
  | { type?: never; construction: ConstructionKind; thickness: number }
);

export interface WallParapet {
  kind: ParapetKind;
  height: number;
  /** The default is 0.3 m. */
  thickness?: number;
  side: "left" | "right" | "both";
}

export type MassMode = "subtractive" | "additive";

export interface Mass {
  name?: string;
  outline: Outline;
  bottom: Height;
  top: Height;
  mode?: MassMode;
  construction?: ConstructionKind;
}

/** The size of a hole at one face of its wall. */
export interface FaceSize {
  width: number;
  height: number;
  /** The distance the sill lies below the hole's sill. */
  drop?: number;
}

/** A hole and its filling. */
export interface Hole {
  width: number;
  height: number;
  head?: Head;
  rise?: number;
  front?: FaceSize;
  back?: FaceSize;
  /** The distance of the filling from the front face. */
  inset?: number;
  /** The depth of a recess, which takes no `front`, `back` or `inset`. */
  depth?: number;
  kind?: OpeningKind;
  leaves?: 1 | 2;
  wicket?: { width: number; height: number };
  lights?: number;
  length?: number;
}

export interface OpeningType extends Hole {
  name?: string;
}

export type Opening = {
  name?: string;
  on: Id;
  edge: number;
  sill?: Height;
  face?: Face;
  entrance?: boolean;
  lock?: boolean;
} & BayEdgePosition &
  (({ type: Id } & { [K in keyof Hole]?: never }) | (Hole & { type?: never }));

export interface Course {
  name?: string;
  kind: CourseKind;
  on: Id;
  edges?: number[];
  face?: Face;
  height: Height;
}

export type Support = FreeSupport | AttachedSupport;

export type FreeSupport = {
  name?: string;
  position: Point;
  in?: Id;
  base?: Height;
  height: number;
} & (
  | { kind: KindName<"column">; diameter: number }
  | { kind: KindName<"pier">; width: number; depth: number; rotation?: number }
);

export type AttachedSupport = {
  name?: string;
  on: Id;
  edge: number;
  face?: Face;
  base?: Height;
  width: number;
  height: number;
} & (LineEdgePosition | (VertexPosition & PositionOptions)) &
  (
    | { kind: KindName<"pilaster" | "corbel" | "buttress">; projection: number }
    | { kind: KindName<"flying-buttress">; span: number }
  );

export type Roof = {
  name?: string;
  eaves: Height;
  abutments?: number[];
  /** When `true`, the roof is a floor in the open. */
  walkable?: boolean;
  parapet?: RoofParapet;
} & (
  | {
      /** The space or mass whose outline the roof takes. */
      over: Id;
    }
  | { outline: Outline }
) &
  (
    | {
        kind: KindName<"pitched">;
        slopes: Slope[];
        overhang?: number;
        dormers?: Record<Id, Dormer>;
      }
    | { kind: KindName<"flat"> }
    | {
        kind: KindName<"pyramid" | "cone" | "spire">;
        rise: number;
        apex?: Point;
        overhang?: number;
      }
    | {
        kind: KindName<"dome">;
        rise: number;
        oculus?: number;
        overhang?: number;
      }
  );

/** A pitch in degrees, `null` for an edge with no slope, or a slope with eaves of its own. */
export type Slope = number | null | { pitch: number; eaves?: Height };

export interface RoofParapet {
  kind: ParapetKind;
  height: number;
  /** The default is 0.3 m. */
  thickness?: number;
  edges?: number[];
}

export type Dormer = {
  name?: string;
  kind: DormerKind;
  edge: number;
  sill: Height;
  width: number;
  height: number;
} & BayEdgePosition;

/** What guards the edge of a shaft at each floor it cuts. */
export interface ShaftBarrier {
  construction: ConstructionKind;
  height: number;
  /** The default is 0.1 m. */
  thickness?: number;
}

export interface Shaft {
  name?: string;
  outline: Outline;
  from: Height;
  to: Height;
  kind?: ShaftKind;
  barrier?: ShaftBarrier;
}

export type Stair = FlightStair | NewelStair;

export interface FlightStair {
  name?: string;
  kind: KindName<"flight" | "ladder">;
  serves: [lower: Height, upper: Height];
  in?: Id;
  path: Path;
  width: number;
}

export interface NewelStair {
  name?: string;
  kind: KindName<"newel">;
  serves: Height[];
  in?: Id;
  position: Point;
  diameter: number;
  clockwise?: boolean;
  /** For each height served, the direction from the centre to the exit. */
  exits: number[];
}

/** A fixture's kind and its dimensions. */
export type FixtureForm = {
  kind: FixtureKind;
  height: number;
} & ({ diameter: number } | { width: number; depth?: number });

export type FixtureType = { name?: string; light?: boolean } & FixtureForm;

export type Fixture = {
  name?: string;
  in?: Id;
  base?: Height;
  light?: boolean;
} & (
  | ((FixtureAtPosition | FixtureOnEdge) & ({ type: Id } | FixtureForm))
  | (FixtureOnPath &
      ({ type: Id } | { kind: FixtureKind; width: number; height: number }))
);

export interface FixtureAtPosition {
  position: Point;
  rotation?: number;
  roof?: Id;
}

export type FixtureOnEdge = {
  on: Id;
  edge: number;
  face?: Face;
} & LineEdgePosition;

export interface FixtureOnPath {
  path: Path;
}
