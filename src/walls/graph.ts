/**
 * The centrelines of a file cut into stretches, as building.md's Stretches section cuts them: at
 * every point where a centreline begins, ends or turns, where two meet or cross, where two begin
 * or cease to coincide, and where one crosses an edge of a roof's outline. A centreline is also cut
 * where it crosses an edge of a mass's outline, so that a mass beneath part of a stretch sets the
 * slab underside of that part alone.
 *
 * The result is a graph. Its nodes are points, and points within 1 mm of each other, directly or
 * through a chain of others, are one node, so stretches that meet share a node. Each stretch runs
 * between two nodes, or from a node round to itself for a circle that nothing cuts, and lengths of
 * centreline that coincide are one stretch.
 */

import type { Arc, Edge } from "../model/edges.ts";
import { bulgedArc, segment, stationAt } from "../model/edges.ts";
import { distanceAlong } from "../model/region.ts";
import { meetings } from "../model/shape.ts";
import { coincide, TOLERANCE } from "../model/tolerance.ts";
import type { Id } from "../model/types.ts";
import { distance, dot, type Point, scale } from "../model/vector.ts";
import { boxesMeet, boxOf } from "./box.ts";
import type { NodeEnd } from "./types.ts";

/** The edge of a space's outline, or the segment of a free-standing wall's path, a centreline is. */
export interface Owner {
  sort: "space" | "wall";
  id: Id;
  edge: number;
  /**
   * How far the centreline starts before the start of the owner's edge, where a free-standing
   * wall's path is continued back to the centreline of a wall it starts in.
   */
  lead?: number;
}

export interface Centreline {
  owner: Owner;
  /** The edge in the plot's frame. */
  edge: Edge;
}

/** The part of one centreline that lies along a stretch. */
export interface Piece {
  owner: Owner;
  /** The distances along the owner's edge at which the piece starts and ends, `from` < `to`. */
  from: number;
  to: number;
  /** Whether the owner's edge runs from the stretch's end to its start. */
  reversed: boolean;
}

export interface GraphStretch {
  start: number;
  end: number;
  /** The stretch's centreline, from its start node to its end node. */
  edge: Edge;
  pieces: Piece[];
}

export interface Graph {
  nodes: Point[];
  /** How far apart the points joined into each node lie: the greatest distance between two. */
  spans: number[];
  stretches: GraphStretch[];
}

/**
 * Points joined into nodes. Points within the tolerance of each other, directly or through a chain
 * of others, are one node, at the first of them added, whatever order they are added in.
 */
export class Nodes {
  private readonly points: Point[] = [];
  private readonly parent: number[] = [];
  /** The points added, by the cell of a grid of the tolerance's size that each lies in. */
  private readonly cells = new Map<string, number[]>();

  /** Adds a point, returning its index. */
  add(p: Point): number {
    const index = this.points.length;
    this.points.push(p);
    this.parent.push(index);
    const cx = Math.floor(p[0] / TOLERANCE);
    const cy = Math.floor(p[1] / TOLERANCE);
    // Points within the tolerance lie in the same cell or a neighbouring one.
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const other of this.cells.get(`${cx + dx}:${cy + dy}`) ?? []) {
          if (coincide(p, this.points[other] as Point)) this.join(other, index);
        }
      }
    }
    const key = `${cx}:${cy}`;
    const cell = this.cells.get(key);
    if (cell === undefined) this.cells.set(key, [index]);
    else cell.push(index);
    return index;
  }

  private root(i: number): number {
    let r = i;
    while (this.parent[r] !== r) r = this.parent[r] as number;
    this.parent[i] = r;
    return r;
  }

  /** Makes the points at indices `a` and `b` one node. */
  join(a: number, b: number): void {
    const ra = this.root(a);
    const rb = this.root(b);
    if (ra < rb) this.parent[rb] = ra;
    else if (rb < ra) this.parent[ra] = rb;
  }

  /**
   * The nodes' points, the node each added point belongs to, and how far apart each node's points
   * lie: the greatest distance between two of them.
   */
  resolve(): { points: Point[]; nodeOf: number[]; spans: number[] } {
    const numbers = new Map<number, number>();
    const points: Point[] = [];
    const groups: Point[][] = [];
    const nodeOf = this.points.map((p, i) => {
      const r = this.root(i);
      let n = numbers.get(r);
      if (n === undefined) {
        n = points.length;
        numbers.set(r, n);
        points.push(this.points[r] ?? p);
        groups.push([]);
      }
      (groups[n] as Point[]).push(p);
      return n;
    });
    const spans = groups.map((group) => {
      let span = 0;
      for (const [k, p] of group.entries()) {
        for (const q of group.slice(k + 1))
          span = Math.max(span, distance(p, q));
      }
      return span;
    });
    return { points, nodeOf, spans };
  }
}

/** A point where a centreline is cut, at a distance along it. */
interface Cut {
  at: number;
  /** The index of the cut's point among the points joined into nodes. */
  point: number;
  /** Whether the cut is at one of the centreline's ends. */
  end: boolean;
}

/** Whether an edge is a whole circle. */
function isWhole(edge: Edge): boolean {
  return (
    edge.shape === "arc" && Math.abs(Math.abs(edge.sweep) - 2 * Math.PI) < 1e-9
  );
}

/** The distance along an edge to a point on it, within the edge's length. */
function along(edge: Edge, p: Point): number {
  return Math.max(0, Math.min(edge.length, distanceAlong(edge, p)));
}

/**
 * The part of an edge between distances `from` and `to`, running from `start` to `end`, which are
 * the nodes the cuts there were taken as. An arc keeps its centre and radius where both nodes lie
 * on its circle. Where a node was snapped off the circle, the arc is refitted through the two
 * nodes with the same sweep, so its ends lie on it and it turns through the same angle.
 */
export function partOf(
  edge: Edge,
  from: number,
  to: number,
  start: Point,
  end: Point,
): Edge {
  if (edge.shape === "segment") return segment(start, end);
  const direction = Math.sign(edge.sweep);
  const sweep = (direction * (to - from)) / edge.radius;
  const offCircle = (p: Point) =>
    Math.abs(distance(p, edge.centre) - edge.radius) > 1e-9;
  if (
    (offCircle(start) || offCircle(end)) &&
    Math.abs(sweep) < 2 * Math.PI - 1e-9 &&
    distance(start, end) > 0
  ) {
    const half = distance(start, end) / 2;
    return bulgedArc(
      start,
      end,
      Math.sign(sweep) * half * Math.tan(Math.abs(sweep) / 4),
    );
  }
  const arc: Arc = {
    shape: "arc",
    start,
    end,
    centre: edge.centre,
    radius: edge.radius,
    startAngle: Math.atan2(
      start[1] - edge.centre[1],
      start[0] - edge.centre[0],
    ),
    sweep,
    length: edge.radius * Math.abs(sweep),
  };
  return arc;
}

/** The order owners are taken in: by identifier, then by edge number. */
function compareOwners(a: Owner, b: Owner): number {
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  return a.edge - b.edge;
}

/**
 * Cuts the centrelines into stretches. `cutters` are the edges of roofs' and masses' outlines,
 * which cut the centrelines they cross but are not centrelines themselves.
 */
export function buildGraph(
  centrelines: Centreline[],
  cutters: Edge[],
  cutsAt: (cutter: Edge, point: Point, centreline: Edge) => boolean = () =>
    true,
): Graph {
  const nodes = new Nodes();
  const cuts: Cut[][] = centrelines.map(({ edge }) => [
    { at: 0, point: nodes.add(edge.start), end: true },
    { at: edge.length, point: nodes.add(edge.end), end: true },
  ]);
  const cutAt = (i: number, p: Point, point: number) => {
    const line = centrelines[i];
    if (line === undefined) return;
    cuts[i]?.push({ at: along(line.edge, p), point, end: false });
  };
  // Edges whose boxes lie apart cannot meet.
  const lineBoxes = centrelines.map(({ edge }) => boxOf([edge]));
  const cutterBoxes = cutters.map((edge) => boxOf([edge]));
  for (let i = 0; i < centrelines.length; i++) {
    const a = centrelines[i];
    const box = lineBoxes[i];
    if (a === undefined || box === undefined) continue;
    for (let j = i + 1; j < centrelines.length; j++) {
      const b = centrelines[j];
      if (b === undefined || !boxesMeet(box, lineBoxes[j] ?? box)) continue;
      for (const p of meetings(a.edge, b.edge)) {
        const point = nodes.add(p);
        cutAt(i, p, point);
        cutAt(j, p, point);
      }
    }
    for (const [k, cutter] of cutters.entries()) {
      if (!boxesMeet(box, cutterBoxes[k] ?? box)) continue;
      for (const p of meetings(a.edge, cutter))
        if (cutsAt(cutter, p, a.edge)) cutAt(i, p, nodes.add(p));
    }
  }
  const kept = centrelines.map((_, i) => keptCuts(cuts[i] ?? [], nodes));
  const { points, nodeOf, spans } = nodes.resolve();

  const pieces: { piece: Piece; start: number; end: number; edge: Edge }[] = [];
  for (const [i, line] of centrelines.entries()) {
    const lineCuts = kept[i] ?? [];
    for (let k = 1; k < lineCuts.length; k++) {
      const a = lineCuts[k - 1];
      const b = lineCuts[k];
      if (a === undefined || b === undefined) continue;
      const start = nodeOf[a.point] as number;
      const end = nodeOf[b.point] as number;
      const whole = isWhole(line.edge) && lineCuts.length === 2;
      if (start === end && !whole) continue;
      const startPoint = points[start] as Point;
      const endPoint = points[end] as Point;
      pieces.push({
        piece: { owner: line.owner, from: a.at, to: b.at, reversed: false },
        start,
        end,
        edge: partOf(line.edge, a.at, b.at, startPoint, endPoint),
      });
    }
  }
  return { nodes: points, spans, stretches: groupPieces(pieces) };
}

/**
 * A centreline's cuts in order along it, with each cut within the tolerance of the one before
 * dropped. The cuts at the centreline's ends are always kept. A dropped cut's point is joined to
 * the node of the cut kept in its place, so every centreline cut there meets at one node.
 */
function keptCuts(cuts: Cut[], nodes: Nodes): Cut[] {
  const sorted = [...cuts].sort(
    (a, b) => a.at - b.at || Number(b.end) - Number(a.end),
  );
  const kept: Cut[] = [];
  for (const cut of sorted) {
    const last = kept[kept.length - 1];
    if (last === undefined || cut.at - last.at > TOLERANCE) {
      kept.push(cut);
      continue;
    }
    nodes.join(last.point, cut.point);
    if (cut.end && !last.end) kept[kept.length - 1] = cut;
  }
  return kept;
}

/**
 * Pieces that join the same two nodes along the same course are one stretch. The stretch takes the
 * course and direction of the piece whose owner sorts first.
 */
function groupPieces(
  pieces: { piece: Piece; start: number; end: number; edge: Edge }[],
): GraphStretch[] {
  const groups = new Map<string, (typeof pieces)[]>();
  for (const p of pieces) {
    const key = `${Math.min(p.start, p.end)}:${Math.max(p.start, p.end)}`;
    const middle = stationAt(p.edge, p.edge.length / 2).point;
    const list = groups.get(key) ?? [];
    const same = list.find((group) => {
      const first = group[0];
      if (first === undefined) return false;
      const other = stationAt(first.edge, first.edge.length / 2).point;
      return distance(middle, other) <= 2 * TOLERANCE;
    });
    if (same !== undefined) same.push(p);
    else list.push([p]);
    groups.set(key, list);
  }
  const stretches: GraphStretch[] = [];
  for (const list of groups.values()) {
    for (const group of list) {
      group.sort(
        (a, b) =>
          compareOwners(a.piece.owner, b.piece.owner) ||
          a.piece.from - b.piece.from,
      );
      const lead = group[0];
      if (lead === undefined) continue;
      const tangent = stationAt(lead.edge, lead.edge.length / 2).tangent;
      stretches.push({
        start: lead.start,
        end: lead.end,
        edge: lead.edge,
        pieces: group.map((p) => ({
          ...p.piece,
          reversed:
            dot(stationAt(p.edge, p.edge.length / 2).tangent, tangent) < 0,
        })),
      });
    }
  }
  return stretches.sort(
    (a, b) =>
      compareOwners(
        (a.pieces[0] as Piece).owner,
        (b.pieces[0] as Piece).owner,
      ) || (a.pieces[0] as Piece).from - (b.pieces[0] as Piece).from,
  );
}

/** For each node, the ends of the stretches there, in anticlockwise order of their tangents. */
export function adjacency(graph: Graph): NodeEnd[][] {
  const ends: NodeEnd[][] = graph.nodes.map(() => []);
  for (const [stretch, s] of graph.stretches.entries()) {
    ends[s.start]?.push({
      stretch,
      outgoing: true,
      tangent: stationAt(s.edge, 0).tangent,
    });
    ends[s.end]?.push({
      stretch,
      outgoing: false,
      tangent: scale(stationAt(s.edge, s.edge.length).tangent, -1),
    });
  }
  // Directions just below the x axis are taken as at it, so that they tie with it.
  const angle = (end: NodeEnd) => {
    const a = Math.atan2(end.tangent[1], end.tangent[0]);
    return a < -1e-9 ? a + 2 * Math.PI : Math.max(0, a);
  };
  // Of stretches that leave in one direction, the one that turns further right comes first.
  const turning = (end: NodeEnd) => {
    const edge = graph.stretches[end.stretch]?.edge;
    if (edge?.shape !== "arc") return 0;
    return (Math.sign(edge.sweep) * (end.outgoing ? 1 : -1)) / edge.radius;
  };
  for (const list of ends) {
    list.sort((a, b) => {
      const by = angle(a) - angle(b);
      return Math.abs(by) > 1e-9 ? by : turning(a) - turning(b);
    });
  }
  return ends;
}
