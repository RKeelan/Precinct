import type { Layout, LayoutWallFace, Vec3, WallFace } from "../look.ts";
import { cross, distanceFromLine, dot, sub } from "../mesh/vec3.ts";
import { cross as cross2, sub as sub2, type Point } from "../model/vector.ts";
import { type Face, SNAP, triangulationPoint } from "./arrangement.ts";

export type Edge = [Vec3, Vec3];
type Interval = [number, number];
type ShellMesh = Pick<Layout, "pieces" | "buffers">;

/** Capture the indexed geometry and perimeter by value so cloned layouts can be checked. */
function perimeterSource(
  mesh: ShellMesh,
  record: Omit<LayoutWallFace, "ordinaryPerimeterSource">,
): string {
  const { pieces, ordinaryPerimeter } = record;
  const geometry = pieces.map((index) => {
    const piece = mesh.pieces[index];
    const buffer =
      piece === undefined ? undefined : mesh.buffers[piece.material];
    if (piece === undefined || buffer === undefined) return null;
    const triangles = [];
    for (const vertex of buffer.indices.subarray(
      piece.start,
      piece.start + piece.count,
    )) {
      const at = 3 * vertex;
      triangles.push(
        vertex,
        buffer.positions[at],
        buffer.positions[at + 1],
        buffer.positions[at + 2],
      );
    }
    return [index, piece, triangles];
  });
  return JSON.stringify([ordinaryPerimeter, geometry]);
}

export function wallFaceRecord(
  mesh: ShellMesh,
  face: WallFace,
  pieces: number[],
  ordinaryPerimeter: Edge[],
): LayoutWallFace {
  const record = { face, pieces, ordinaryPerimeter };
  return { ...record, ordinaryPerimeterSource: perimeterSource(mesh, record) };
}

export function checkOrdinaryPerimeter(
  mesh: ShellMesh,
  record: LayoutWallFace,
): void {
  if (
    !Array.isArray(record.ordinaryPerimeter) ||
    record.ordinaryPerimeterSource !== perimeterSource(mesh, record)
  )
    throw new Error(
      `Wall face ${record.face.feature} (${record.face.face}): ordinary perimeter is missing or inconsistent with its pieces`,
    );
}

function unit(axis: Vec3, length: number): Vec3 {
  return [axis[0] / length, axis[1] / length, axis[2] / length];
}

/** Stations in metres along a segment. */
function segment([a, b]: Edge) {
  const axis = sub(b, a);
  const length = Math.hypot(...axis);
  const direction = length === 0 ? ([1, 0, 0] as Vec3) : unit(axis, length);
  const station = (p: Vec3) => dot(sub(p, a), direction);
  return { length, direction, station };
}

/** A directed portion of an identified source seam, on a rounded mesh edge. */
export interface SeamSpan {
  seam: string | symbol;
  /** Stations in the source edge's coordinates, shared by both incident faces. */
  from: number;
  to: number;
  edge: Edge;
}

export function interpolate([a, b]: Edge, t: number): Vec3 {
  if (t === 0) return a;
  if (t === 1) return b;
  if (t > 0.5) return interpolate([b, a], 1 - t);
  return a.map((v, i) => v + t * ((b[i] as number) - v)) as Vec3;
}

/** The signed incidence on each open interval of a source seam. */
export function ordinaryPerimeter(spans: SeamSpan[]): Edge[] {
  const seams = new Map<SeamSpan["seam"], SeamSpan[]>();
  for (const span of spans) {
    if (span.from === span.to) continue;
    const list = seams.get(span.seam) ?? [];
    list.push({ ...span });
    seams.set(span.seam, list);
  }
  const boundary: Edge[] = [];
  for (const list of seams.values()) {
    // If several rounded copies remain on one side, choose them in a stable order.
    if (list.length > 2)
      list.sort((a, b) => {
        const first = a.edge.toString();
        const second = b.edge.toString();
        return first < second ? -1 : first > second ? 1 : 0;
      });
    const events = list.flatMap((span) => [
      { at: Math.min(span.from, span.to), span, starts: true },
      { at: Math.max(span.from, span.to), span, starts: false },
    ]);
    events.sort((a, b) => a.at - b.at);
    const forward = new Set<SeamSpan>();
    const backward = new Set<SeamSpan>();
    let last = events[0]?.at ?? 0;
    for (const { at, span, starts } of events) {
      if (at > last && forward.size !== backward.size) {
        const positive = forward.size > backward.size;
        const active = positive ? forward : backward;
        let count = Math.abs(forward.size - backward.size);
        for (const { edge, from, to } of active) {
          const point = (s: number) =>
            interpolate(edge, (s - from) / (to - from));
          boundary.push(
            positive ? [point(last), point(at)] : [point(at), point(last)],
          );
          if (--count === 0) break;
        }
      }
      const active = span.from < span.to ? forward : backward;
      if (starts) active.add(span);
      else active.delete(span);
      last = at;
    }
  }
  return boundary;
}

/** An end that a point is linked to, its place on the triangulation grid and the angle to it. */
interface Spoke {
  end: Point;
  at: Point;
  angle: number;
}

/** The spokes, sorted by angle, that lie within `slack` of an angle from −π to π. */
function spokesToward(spokes: Spoke[], angle: number, slack: number): Spoke[] {
  const from = (least: number) => {
    let [low, high] = [0, spokes.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((spokes[middle] as Spoke).angle >= least) high = middle;
      else low = middle + 1;
    }
    return low;
  };
  // The angles −π and π are the same way.
  return [angle - 2 * Math.PI, angle, angle + 2 * Math.PI].flatMap((at) =>
    spokes.slice(from(at - slack), from(at + slack)),
  );
}

/** Directed atomic edges of the arrangement, before triangulation drops vertices. */
export function sourceBoundary(
  face: Pick<Face, "outer" | "holes"> & Partial<Pick<Face, "triangles">>,
): (a: Point, b: Point) => Point[] {
  const next = new Map<Point, Set<Point>>();
  const link = (a: Point, b: Point) => {
    const ends = next.get(a) ?? new Set<Point>();
    ends.add(b);
    next.set(a, ends);
  };
  for (const ring of [face.outer, ...face.holes, ...(face.triangles ?? [])]) {
    for (const [i, a] of ring.entries()) {
      const b = ring[(i + 1) % ring.length] as Point;
      link(a, b);
      link(b, a);
    }
  }
  // The ends that each point is linked to, on the triangulation grid and in order of the angle to
  // them, since a point at the hub of a fan of triangles is linked to very many.
  const around = new Map<Point, Spoke[]>();
  const spokesOf = (point: Point): Spoke[] => {
    let spokes = around.get(point);
    if (spokes === undefined) {
      const hub = triangulationPoint(point);
      spokes = Array.from(next.get(point) ?? [], (end): Spoke => {
        const at = triangulationPoint(end);
        const [x, y] = sub2(at, hub);
        return { end, at, angle: Math.atan2(y, x) };
      }).sort((p, q) => p.angle - q.angle);
      around.set(point, spokes);
    }
    return spokes;
  };
  return (a, b) => {
    const origin = triangulationPoint(a);
    const axis = sub2(triangulationPoint(b), origin);
    const heading = Math.atan2(axis[1], axis[0]);
    // Points on the chord stand at least `SNAP` apart, so rounding turns the way from one to the
    // next by no more than this.
    const slack = 1e-9 + 1e-18 * Math.hypot(...axis);
    const dimension = Math.abs(axis[0]) >= Math.abs(axis[1]) ? 0 : 1;
    const chain = [a];
    const visited = new Set<Point>();
    // An earcut chord can skip vertices or bridge multiple rings. Recover
    // its shortest constituent edges along the connected triangulation grid.
    const walk = (point: Point, station: number): boolean => {
      if (point === b) return true;
      if (visited.has(point)) return false;
      visited.add(point);
      const ends = spokesToward(spokesOf(point), heading, slack)
        .flatMap(({ end, at: place }) => {
          if (end === b) return [{ end, at: 1 }];
          const offset = sub2(place, origin);
          const at = offset[dimension] / axis[dimension];
          return at > station && at < 1 && cross2(axis, offset) === 0
            ? [{ end, at }]
            : [];
        })
        .sort((p, q) => p.at - q.at);
      for (const { end, at } of ends) {
        chain.push(end);
        if (walk(end, at)) return true;
        chain.pop();
      }
      return false;
    };
    return walk(a, 0) ? chain : [a, b];
  };
}

const rounded = (p: Vec3) => p.map(Math.fround) as Vec3;

/** Tracks each clipped polygon edge back to its triangle side or its band cut. */
export function triangleSeams(
  triangle: [Vec3, Vec3, Vec3],
  planar: [Point, Point, Point],
  boundary: ReturnType<typeof sourceBoundary>,
) {
  const parameters = new Map<Vec3, (number | undefined)[]>(
    triangle.map((point, i) => [
      point,
      [0, 1, 2].map((side) =>
        side === i ? 0 : (side + 1) % 3 === i ? 1 : undefined,
      ),
    ]),
  );
  const chains = planar.map((p, i) =>
    boundary(p, planar[(i + 1) % 3] as Point),
  );
  const bandSeams = new Map<number, symbol>();
  const cut = (p: Vec3, q: Vec3, r: Vec3, t: number) => {
    parameters.set(
      r,
      parameters.get(p)?.map((a, i) => {
        const b = parameters.get(q)?.[i];
        return a === undefined || b === undefined ? undefined : a + t * (b - a);
      }) ?? [],
    );
  };
  const spans = (polygon: Vec3[]): SeamSpan[] =>
    polygon.flatMap((p, i) => {
      const q = polygon[(i + 1) % polygon.length] as Vec3;
      const edge: Edge = [rounded(p), rounded(q)];
      for (const [side, from] of (parameters.get(p) ?? []).entries()) {
        const to = parameters.get(q)?.[side];
        if (from === undefined || to === undefined || to <= from) continue;
        const chain = chains[side] as Point[];
        const start = chain[0] as Point;
        const end = chain[chain.length - 1] as Point;
        const axis =
          Math.abs(end[0] - start[0]) >= Math.abs(end[1] - start[1]) ? 0 : 1;
        const at = (v: Point) =>
          (v[axis] - start[axis]) / (end[axis] - start[axis]);
        const result: SeamSpan[] = [];
        for (let j = 1; j < chain.length; j++) {
          const a = chain[j - 1] as Point;
          const b = chain[j] as Point;
          const first = at(a);
          const last = at(b);
          const lo = Math.max(from, first);
          const hi = Math.min(to, last);
          if (hi <= lo) continue;
          const station = a[1] === b[1] ? 0 : 1;
          result.push({
            seam: [a.join(","), b.join(",")].sort().join("/"),
            from: lo === first ? a[station] : p[2],
            to: hi === last ? b[station] : q[2],
            edge: [
              interpolate(edge, (lo - from) / (to - from)),
              interpolate(edge, (hi - from) / (to - from)),
            ],
          });
        }
        return result;
      }
      // A cut belongs to this triangle and band. Both clipped polygons
      // contribute the same cut in opposite directions.
      const height = p[2];
      if (height !== q[2]) throw new Error("Wall edge has no source seam");
      let seam = bandSeams.get(height);
      if (seam === undefined) {
        seam = Symbol();
        bandSeams.set(height, seam);
      }
      const axis = Math.abs(p[0] - q[0]) >= Math.abs(p[1] - q[1]) ? 0 : 1;
      return [{ seam, from: p[axis], to: q[axis], edge }];
    });
  return { cut, spans };
}

/** The open interval where a moving offset has length less than SNAP. */
function within(offset: Vec3, velocity: Vec3): Interval | undefined {
  const speed = Math.hypot(...velocity);
  if (speed === 0)
    return Math.hypot(...offset) < SNAP ? [-Infinity, Infinity] : undefined;
  const direction = unit(velocity, speed);
  const distance = distanceFromLine(offset, direction);
  if (distance >= SNAP) return undefined;
  const centre = -dot(offset, direction) / speed;
  const radius = Math.sqrt((SNAP - distance) * (SNAP + distance)) / speed;
  return [centre - radius, centre + radius];
}

/** The stations within SNAP of a finite segment form one interval. */
function nearSegment(a: Vec3, direction: Vec3, edge: Edge): Interval[] {
  const [p, q] = edge;
  const offset = sub(a, p);
  const { length, direction: axis } = segment(edge);
  const intervals: Interval[] = [];
  const start = within(offset, direction);
  if (start !== undefined) intervals.push(start);
  if (length === 0) return intervals;
  const end = within(sub(a, q), direction);
  if (end !== undefined) intervals.push(end);

  // The perpendicular strip covers the interior. The two endpoint balls
  // cover the ends, including stations beyond the projected segment.
  const strip = within(cross(offset, axis), cross(direction, axis));
  if (strip !== undefined) {
    const at = dot(offset, axis);
    const speed = dot(direction, axis);
    if (speed !== 0) {
      const first = -at / speed;
      const last = (length - at) / speed;
      intervals.push([
        Math.max(strip[0], Math.min(first, last)),
        Math.min(strip[1], Math.max(first, last)),
      ]);
    } else if (at >= 0 && at <= length) {
      intervals.push(strip);
    }
  }
  return intervals.filter(([lo, hi]) => lo < hi);
}

function vertexNear(vertex: Vec3, edge: Edge): boolean {
  const { length, direction, station } = segment(edge);
  const at = station(vertex);
  if (at <= 0) return Math.hypot(...sub(vertex, edge[0])) < SNAP;
  if (at >= length) return Math.hypot(...sub(vertex, edge[1])) < SNAP;
  return distanceFromLine(sub(vertex, edge[0]), direction) < SNAP;
}

function covered(edge: Edge, opposite: Edge[]): boolean {
  const [a, b] = edge;
  if (![a, b].every((p) => opposite.some((other) => vertexNear(p, other))))
    return false;
  const { length, direction } = segment(edge);
  if (length === 0) return true;
  const intervals = opposite.flatMap((other) =>
    nearSegment(a, direction, other),
  );
  let end = 0;
  for (const [lo, hi] of intervals.sort(([p], [q]) => p - q)) {
    if (lo >= end) return false;
    end = Math.max(end, hi);
    if (end > length) return true;
  }
  return false;
}

interface Box {
  min: Vec3;
  max: Vec3;
}

function bounds(edges: Edge[]): Box {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const edge of edges)
    for (const p of edge)
      for (const axis of [0, 1, 2] as const) {
        min[axis] = Math.min(min[axis], p[axis]);
        max[axis] = Math.max(max[axis], p[axis]);
      }
  return { min, max };
}

/** A bounding-volume tree prunes entire groups of edges outside the query box. */
function edgeIndex(edges: Edge[]): (box: Box, found: Edge[]) => void {
  const { min, max } = bounds(edges);
  function overlaps(box: Box): boolean {
    return ([0, 1, 2] as const).every(
      (i) => min[i] <= box.max[i] + SNAP && max[i] >= box.min[i] - SNAP,
    );
  }
  if (edges.length <= 1)
    return (box, found) => {
      if (overlaps(box)) found.push(...edges);
    };
  const axis = ([0, 1, 2] as const).reduce((a, b) =>
    max[a] - min[a] >= max[b] - min[b] ? a : b,
  );
  const sorted = edges.toSorted(
    ([a, b], [p, q]) => a[axis] + b[axis] - p[axis] - q[axis],
  );
  const middle = sorted.length >> 1;
  const left = edgeIndex(sorted.slice(0, middle));
  const right = edgeIndex(sorted.slice(middle));
  return (box, found) => {
    if (!overlaps(box)) return;
    left(box, found);
    right(box, found);
  };
}

function covers(edges: Edge[], opposite: Edge[]): boolean {
  const search = edgeIndex(opposite);
  return edges.every((edge) => {
    const candidates: Edge[] = [];
    search(bounds([edge]), candidates);
    return covered(edge, candidates);
  });
}

export function samePerimeter(ordinary: Edge[], replacement: Edge[]): boolean {
  return (
    ordinary.length > 0 &&
    covers(ordinary, replacement) &&
    covers(replacement, ordinary)
  );
}
