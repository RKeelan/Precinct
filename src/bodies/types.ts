/**
 * The bodies of a file's walls, the fills of their junctions, the clear interiors of its spaces and
 * the bays of its arcades. Plan positions are in the plot's frame and heights in the plot's z, as
 * the derived walls' are.
 */

import type { Edge } from "../model/edges.ts";
import type { ConstructionBand, Id } from "../model/types.ts";
import type { Point } from "../model/vector.ts";
import type { Profile } from "../walls/profiles.ts";

export interface Bodies {
  /** One body for each band of each stretch on which a wall or an arcade stands. */
  bodies: Body[];
  fills: Fill[];
  interiors: ClearInterior[];
  arcades: ArcadeBays[];
  /** Where each opening on a stretch cuts its wall. */
  openings: OpeningCut[];
}

/**
 * Where an opening cuts its wall, taken as a box: the widest of its sizes at its filling and its
 * faces, from the lowest of its sills to the highest of its heads, through the depths it is cut.
 */
export interface OpeningCut {
  opening: Id;
  stretch: number;
  /** The distance along the stretch to the opening's centre. */
  at: number;
  /** Half the widest of its sizes. */
  half: number;
  low: number;
  high: number;
  /** The side of the stretch its front is on. */
  front: "left" | "right";
  /** The depths it is cut between, measured across the wall from the wall's left face. */
  depths: [number, number];
  /** The thickness of the wall, or of the masonry behind an open edge, it is cut through. */
  thickness: number;
  /** Whether it is cut into the masonry behind an open edge, rather than through a wall on its edge. */
  masonry: boolean;
}

/**
 * The body of a wall or an arcade on one stretch through one band: a strip of its thickness,
 * centred on the stretch, between the band's base and top.
 */
export interface Body {
  /** The index of the stretch in `Walls.stretches`. */
  stretch: number;
  /** The index of the band among the stretch's bands. */
  band: number;
  /** The wall's name: a derived wall's or an arcade's, such as `nave:0`, or a free-standing wall's identifier. */
  name: string;
  /** What stands: a wall, or an arcade with or without a wall on it. */
  is: "wall" | "arcade";
  /** Whether the wall is derived from the edges of spaces, rather than free-standing. */
  derived: boolean;
  construction: string;
  bands?: ConstructionBand[];
  thickness: number;
  base: Profile;
  /** Absent where nothing limits the body from above. */
  top?: Profile;
  /**
   * The faces in plan, each the stretch moved sideways by half the thickness and running from the
   * stretch's start to its end: to the left and to the right of the stretch's direction. A curved
   * stretch has curved faces.
   */
  left: Edge;
  right: Edge;
  /**
   * How the body ends at its start node and at its end node, for each range of heights through
   * which the junction there is the same, from the lowest up.
   */
  start: BodyEnd[];
  end: BodyEnd[];
  /**
   * Lines the body does not reach past, through ranges of heights, where a straight wall runs on
   * through a node into another stretch and a junction at one end of the run shapes the body of a
   * stretch further along it.
   */
  cuts?: BodyCut[];
  /**
   * Ground beyond the body's own strip that it takes in, through ranges of heights, where another
   * wall's end at a junction reaches past the stretch that wall starts on, outside the wall's run,
   * into this body's strip.
   */
  extras?: BodyExtra[];
}

/** Ground a body takes in beyond its own strip, through a range of heights. */
export interface BodyExtra {
  base: number;
  /** Absent where nothing limits the range from above. */
  top?: number;
  /** The ground's outline, anticlockwise. */
  outline: Point[];
}

/**
 * A line a body does not reach past through a range of heights: the body lies where
 * `dot(p - at, away) <= 0`, or, where `or` is present, on the near side of either line.
 */
export interface BodyCut {
  base: number;
  /** Absent where nothing limits the range from above. */
  top?: number;
  at: Point;
  away: Point;
  /** A second line, where the body lies on the near side of either. */
  or?: { at: Point; away: Point };
}

/**
 * How a body ends at a node through a range of heights. The end runs from the corner on its left
 * face, through the node, to the corner on its right face, along the dividers of the junction:
 * square across the stretch where both corners lie at the node's end of the faces, and mitred
 * where a corner lies further along or behind.
 */
export interface BodyEnd {
  base: number;
  /** Absent where nothing limits the range from above. */
  top?: number;
  left: FaceEnd;
  right: FaceEnd;
  /**
   * The points the end passes through from its left corner to its right, in the direction away
   * from the node, among them the node. There are more where the end takes in ground beyond its
   * own square end, as where a thicker wall's square end reaches past this wall's far face.
   * Absent, the end runs from each corner straight to the node.
   */
  via?: Point[];
}

/** The shape of a body's end: where it cuts each face, and the points it passes through. */
export type EndShape = Pick<BodyEnd, "left" | "right" | "via">;

/** Where one face of a body ends at a junction. */
export interface FaceEnd {
  /** The corner of the body's end on this face, as a distance along the face from its start. */
  corner: number;
  point: Point;
  /**
   * The distance along the face from its start at which the face shows. Between `corner` and here
   * a fill is built against the face.
   */
  face: number;
  /**
   * How much of the end between the node and the corner, measured from the node, has another body
   * or a fill built against it. The rest of it is a face of the body.
   */
  covered: number;
}

/**
 * The fill of a junction: the gap between one wall's face and the next wall's facing face, filled
 * out to where the faces cross, through a range of heights.
 */
export interface Fill {
  /** The index of the node in `Walls.nodes`. */
  node: number;
  base: number;
  top?: number;
  /** The fill in plan, anticlockwise. */
  outline: Edge[];
  /** The construction of the thicker of the two walls, or of the one whose construction sorts first. */
  construction: string;
  /** The wall the fill belongs to: the one whose construction it takes. */
  name: string;
  /** The two walls it joins. */
  walls: [string, string];
  /** Whether both walls are derived from the edges of spaces. */
  derived: boolean;
}

/** A space's outline less half the thickness of whatever stands on each edge, through its extent. */
export interface ClearInterior {
  space: Id;
  /** One outline for each range of heights through which the thickness on every edge is the same, from the floor up. */
  slices: InteriorSlice[];
}

export interface InteriorSlice {
  base: number;
  /** Absent for the open sky above a space with no ceiling. */
  top?: number;
  /** The clear interior in plan, anticlockwise. */
  outline: Edge[];
}

/** The bays of the arcade on one edge, and the openings in them. */
export interface ArcadeBays {
  /** The arcade's name: its edge's, such as `nave:0`. */
  name: string;
  /** The space that states the arcade, and its edge. */
  space: Id;
  edge: number;
  start: ArcadeEnd;
  end: ArcadeEnd;
  /** The height the openings spring from, in the plot's z. */
  springing: number;
  bays: Bay[];
}

/**
 * What stands at an end of an arcade, below the springing:
 * - `wall`: a wall as high as the openings, whose face the end opening runs to, or a short length of
 *   the arcade's own wall against a thinner one.
 * - `post`: a short length of the arcade's own wall, from the end line to the opening. A support
 *   can stand round it.
 * - `support`: a support alone, as on the lines between. The arcade's wall is cut away to its end.
 * - `corner`: a support alone, at a square corner between two arcades. Both walls are cut away.
 */
export interface ArcadeEnd {
  is: "wall" | "post" | "support" | "corner";
  /** Whether a pier hides the side of the opening. */
  hidden: boolean;
  /** The support on the end line. Where arcades meet, only one of them has it. */
  support?: EndSupport;
}

export interface EndSupport {
  /** The support's `diameter`, or its `width` along the edge and `depth` across it. */
  size: { diameter: number } | { width: number; depth: number };
  base: number;
  top: number;
}

/** One bay of an arcade, with the opening it holds. */
export interface Bay {
  /** The bay's number in the arcade's division. */
  number: number;
  /** The bay's name: `nave:0:bay-1`. */
  name: string;
  /** Where the opening's span starts and ends, as distances along the edge from its start. */
  from: number;
  to: number;
  /** The height of the opening's crown, in the plot's z. */
  crown: number;
}
