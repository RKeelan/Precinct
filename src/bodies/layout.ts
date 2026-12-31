/** What the checks of bodies, junctions and clear interiors work from. */

import type { BuildingModel, Id } from "../model/types.ts";
import type { Box } from "../walls/box.ts";
import { type Extent, ExtentIndex } from "../walls/extent-index.ts";
import type { Plan } from "../walls/plan.ts";
import type { Report } from "../walls/report.ts";
import type { Stretch, Walls } from "../walls/types.ts";
import type { JoinedFill, NodeSlice } from "./junctions.ts";
import type { BodyPiece } from "./outlines.ts";
import type {
  ArcadeBays,
  Body,
  ClearInterior,
  InteriorSlice,
} from "./types.ts";

export interface Layout {
  model: BuildingModel;
  plan: Plan;
  walls: Walls;
  bodies: Body[];
  /** Each body's outlines, by the index of the body. */
  pieces: BodyPiece[][];
  fills: (JoinedFill & { box: Box })[];
  interiors: Map<Id, ClearInterior>;
  arcades: ArcadeBays[];
  slices: NodeSlice[];
  report: Report;
}

export { boxesMeet } from "../walls/box.ts";

/** How far two ranges of heights overlap: positive where they share a range. */
export function shared(a0: number, a1: number, b0: number, b1: number): number {
  return Math.min(a1, b1) - Math.max(a0, b0);
}

/** The top of a slice, unlimited where it states none. */
export function topOf(slice: { top?: number }): number {
  return slice.top ?? Number.POSITIVE_INFINITY;
}

const bodiesByStretch = new WeakMap<readonly Body[], Map<number, Body[]>>();

/** The bodies that stand on a stretch, in order. */
export function bodiesOn(
  { bodies }: Pick<Layout, "bodies">,
  stretch: number,
): readonly Body[] {
  let byStretch = bodiesByStretch.get(bodies);
  if (byStretch === undefined) {
    byStretch = Map.groupBy(bodies, (body) => body.stretch);
    bodiesByStretch.set(bodies, byStretch);
  }
  return byStretch.get(stretch) ?? [];
}

/** A piece of a body, with the index of the body. */
export interface PieceOf {
  body: number;
  piece: BodyPiece;
}

const pieceIndexes = new WeakMap<
  BodyPiece[][],
  { all: PieceOf[]; index: ExtentIndex }
>();

/** The pieces of bodies that meet an extent or come within a few millimetres of it, in order. */
export function piecesNear(
  { pieces }: Pick<Layout, "pieces">,
  extent: Extent,
): PieceOf[] {
  let found = pieceIndexes.get(pieces);
  if (found === undefined) {
    const all = pieces.flatMap((list, body) =>
      list.map((piece) => ({ body, piece })),
    );
    const index = ExtentIndex.of(
      all.map(({ piece: { box, base, top } }) => ({
        ...box,
        low: base,
        high: top,
      })),
    );
    found = { all, index };
    pieceIndexes.set(pieces, found);
  }
  const { all, index } = found;
  return index.meeting(extent).map((i) => all[i] as PieceOf);
}

const fillIndexes = new WeakMap<Layout["fills"], ExtentIndex>();

/**
 * The places in the layout's list of the fills of junctions that meet an extent or come within a
 * few millimetres of it, in order.
 */
export function fillsNear(
  { fills }: Pick<Layout, "fills">,
  extent: Extent,
): number[] {
  let index = fillIndexes.get(fills);
  if (index === undefined) {
    index = ExtentIndex.of(
      fills.map((fill) => ({ ...fill.box, low: fill.base, high: fill.top })),
    );
    fillIndexes.set(fills, index);
  }
  return index.meeting(extent);
}

/** The slice of a clear interior that holds a height. */
export function sliceAt(
  interior: ClearInterior | undefined,
  z: number,
): InteriorSlice | undefined {
  return interior?.slices.find((s) => s.base <= z && z < topOf(s));
}

/**
 * The JSON Pointer of what states a body's wall: its edge entry, the edge of the space whose
 * defaults give it, or the free-standing wall.
 */
export function wallPath(layout: Layout, body: Body): string {
  const stretch = layout.walls.stretches[body.stretch] as Stretch;
  const stands = stretch.bands[body.band]?.stands;
  if (stands === undefined || stands.is === "open") return "";
  const { source } = stands;
  if (source.by === "free-wall") {
    return layout.plan.walls.find((w) => w.id === source.wall)?.wall.path ?? "";
  }
  const space = layout.plan.spaceById.get(source.space)?.space;
  const edge =
    source.by === "entry"
      ? source.edge
      : stretch.edges.find((e) => e.space === source.space)?.edge;
  if (space === undefined || edge === undefined) return "";
  return space.entryPaths[edge] ?? space.path;
}
