/**
 * The derived walls of a file: the stretches its centrelines are cut into, and what stands on each
 * stretch at each height. Plan positions are in the plot's frame and heights in the plot's z.
 */

import type { Edge } from "../model/edges.ts";
import type { Arcade, ConstructionBand, Id, WallType } from "../model/types.ts";
import type { Point } from "../model/vector.ts";
import type { Profile } from "./profiles.ts";

/** A side of a stretch, looking along it from its start to its end. */
export type Side = "left" | "right";

export interface Walls {
  /**
   * The points where stretches start and end. Points within 1 mm of each other, directly or
   * through a chain of others, are one node, so stretches that meet at a point share its node.
   */
  nodes: Point[];
  /** For each node, the stretches that start or end there, by the direction they leave it. */
  adjacency: NodeEnd[][];
  stretches: Stretch[];
  /** Where each opening on a wall or arcade lies. */
  openings: OpeningPlace[];
}

/**
 * One end of a stretch at a node. A node's ends are in anticlockwise order of their tangents'
 * angles, from the positive x axis.
 */
export interface NodeEnd {
  /** The index of the stretch in `Walls.stretches`. */
  stretch: number;
  /** Whether the stretch starts at the node, rather than ending there. */
  outgoing: boolean;
  /** The unit direction in which the stretch leaves the node. */
  tangent: Point;
}

/** Where an opening lies on the walls. */
export interface OpeningPlace {
  opening: Id;
  /** The index of the stretch its centre lies on, in `Walls.stretches`. */
  stretch: number;
  /** The distance along the stretch to its centre. */
  at: number;
  /**
   * The index of the band, among the stretch's bands, that holds its sill. Absent where no wall
   * or arcade of its own stands at its sill.
   */
  band?: number;
}

/** A roof over a stretch, on one side of it or on both. */
export interface StretchRoof {
  roof: Id;
  on: Side | "both";
  /** The roof's surface along the stretch. */
  surface: Profile;
}

export interface Stretch {
  /** The nodes the stretch runs from and to: the same node for a circle that nothing cuts. */
  start: number;
  end: number;
  /**
   * The stretch's centreline, from `start` to `end`. An arc stays on its circle, so it can end
   * beside a node that lies off the circle. Where centrelines coincide it is the course of the one
   * whose feature's identifier sorts first, and runs in that one's direction.
   */
  edge: Edge;
  /** The edges of spaces that lie along the stretch. */
  edges: StretchEdge[];
  /** The slab profiles used to set the bases of the spaces' walls. */
  slabs: Map<Id, Profile>;
  /** The free-standing wall that runs along the stretch, which is then the stretch's wall. */
  freeWall?: StretchWall;
  /** The roofs over the stretch, or over one side of it, in order of their identifiers. */
  roofs: StretchRoof[];
  /**
   * What stands on the stretch, from the lowest band up. The bands cover the heights the spaces
   * govern, and those of the free-standing wall, and do not overlap.
   */
  bands: Band[];
}

/** One space's edge, along one stretch. */
export interface StretchEdge {
  space: Id;
  edge: number;
  /** The side of the stretch the space lies on. */
  side: Side;
  /** Whether the space's edge runs from the stretch's end to its start. */
  reversed: boolean;
  /** Where the stretch lies along the space's edge, as distances from the edge's start. */
  from: number;
  to: number;
  /** The stretch's number along the edge, counted from 0 at the edge's start. */
  number: number;
  /** The number of stretches the edge runs over. */
  count: number;
  /** The name of the edge's wall over this stretch: `nave:0`, or `nave:0:stretch-1`. */
  name: string;
}

/** A free-standing wall's path, along one stretch. */
export interface StretchWall {
  wall: Id;
  /** The segment of the path. */
  edge: number;
  reversed: boolean;
  /** Where the stretch lies along the segment, as distances from the segment's start. */
  /**
   * Where a path is continued to the centreline of a wall it ends in, the stretch may run before
   * the segment's start or past its end: `from` is then negative, or `to` past its length.
   */
  from: number;
  to: number;
}

/**
 * A range of heights on a stretch through which one thing stands. Its base and top vary along the
 * stretch, as under a gable, so each is a profile from the stretch's start.
 *
 * A band's top may come down to its base along part of the stretch, as where a lean-to's roof meets
 * the slab beneath it. The band has no height there, and nothing of it is made there, but the
 * stretch is not cut: the band runs the stretch's whole length.
 */
export interface Band {
  base: Profile;
  /** Absent where nothing limits the band from above. */
  top?: Profile;
  /** The space that governs the stretch through the band on each side, where one does. */
  left?: Id;
  right?: Id;
  stands: Standing;
}

export type Standing = OpenStanding | WallStanding | ArcadeStanding;

/** Nothing stands: the edges are open, or an entry's base or top leaves the heights open. */
export interface OpenStanding {
  is: "open";
}

export interface WallStanding {
  is: "wall";
  /** The derived wall's name, such as `nave:0`, or the free-standing wall's identifier. */
  name: string;
  wall: WallType;
  bands?: ConstructionBand[];
  /** For a party wall, the side of the stretch its far face is on, where the builder makes none. */
  party?: Side;
  source: Source;
}

export interface ArcadeStanding {
  is: "arcade";
  name: string;
  /**
   * The arcade as its edge entry states it. Its division lines are measured along that edge, which
   * `source` names, and its heights are in the z of the holder of the space that states it.
   */
  arcade: Arcade;
  /** The height the openings start from, in the plot's z. */
  sill: number;
  /** The height of the crown of the widest opening, in the plot's z. */
  crown: number;
  /**
   * The height the openings spring from, in the plot's z, where the arcade states its rise. The
   * openings and their supports stand from `sill` to the springing. Without a rise, the springing
   * follows from the span of the widest opening, which the layout fixes.
   */
  springing?: number;
  /** The division lines that lie on the stretch, as distances along it from its start, in order. */
  lines: { number: number; at: number }[];
  source: EntrySource;
}

/** Where what stands comes from. */
export type Source = EntrySource | DefaultSource | FreeWallSource;

export interface EntrySource {
  by: "entry";
  space: Id;
  edge: number;
}

export interface DefaultSource {
  by: "default";
  default: "wall" | "partition";
  /** The space whose defaults give the wall type. */
  space: Id;
}

export interface FreeWallSource {
  by: "free-wall";
  wall: Id;
}
