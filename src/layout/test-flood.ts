/**
 * Finds what is open to the outdoors by flooding the faces of a model, for the tests to compare
 * with what the layout works out from the plan. Nothing here knows of ceilings, walls or lofts.
 */

import type { Look, Model, Vec3 } from "../look.ts";
import plain from "../looks/plain/index.ts";
import { into, material } from "../looks/plain/geometry.ts";
import type { BodyPiece } from "../bodies/outlines.ts";
import type { Point } from "../model/vector.ts";
import type { PlanMass } from "../walls/plan.ts";
import { triangulate } from "./arrangement.ts";
import { givesWay } from "./bays.ts";
import { clearedSolidAt, type Context, holdsAt } from "./context.ts";
import { trianglesOf } from "./test-closure.ts";

type RoofKind = NonNullable<NonNullable<Look["kinds"]["roof"]>[string]>;
const bareRoof: RoofKind = {
  make(placement, { outside }) {
    if (!("facets" in placement)) return;
    const sink = into(material(outside, "timber"));
    for (const { points } of placement.facets)
      sink(
        points.map(([x, y, z]): Vec3 => [x, y, z]),
        [0, 0, 1],
      );
  },
};

type CeilingKind = NonNullable<NonNullable<Look["kinds"]["ceiling"]>[string]>;
const plainVault = plain.kinds.ceiling?.groin as CeilingKind;
const closedVault: CeilingKind = {
  make(placement, context, buffers) {
    const { side } = placement;
    const open =
      placement.kind === "flat"
        ? []
        : placement.outline.map((_, edge) => ({ edge, side }));
    plainVault.make(
      { ...placement, open } as typeof placement,
      context,
      buffers,
    );
  },
};

/** A vault that is level at its top, up to the walls. */
const levelVault: CeilingKind = {
  make(placement, context, buffers) {
    if (placement.kind === "flat")
      return plain.kinds.ceiling?.flat?.make(placement, context, buffers);
    const sink = into(material(buffers, "plaster"));
    const { outline, top } = placement;
    const triangles = triangulate(outline.map(([x, y]): Point => [x, y]));
    for (let i = 0; i < triangles.length; i += 3)
      sink(
        triangles.slice(i, i + 3).map((k): Vec3 => {
          const [x, y] = outline[k] as Point;
          return [x, y, top];
        }),
        [0, 0, -1],
      );
  },
};

const lookWith = (vault: CeilingKind): Look => ({
  ...plain,
  kinds: {
    ...plain.kinds,
    ceiling: Object.fromEntries(
      Object.keys(plain.kinds.ceiling ?? {}).map((kind) => [kind, vault]),
    ),
    roof: {
      ...plain.kinds.roof,
      pitched: bareRoof,
      flat: bareRoof,
      cone: bareRoof,
      spire: bareRoof,
      dome: bareRoof,
    },
  },
});

/**
 * The plain look, made so that what is open to the flood is open in an exterior drawing.
 *
 * - Each roof is a bare surface. A covering has a thickness, and no underside where a wall hides
 *   it, so the flood could run along inside it over the heads of the walls.
 * - Each vault is closed up to its top along all its edges, as an exterior drawing closes it where
 *   an arch rises above its edge.
 */
export const floodLook = lookWith(closedVault);

/**
 * The same with each vault level at its top, as the layout counts it. A dome or a barrel vault can
 * come down over a gap beside it, and an arch narrows towards its crown until the grid misses what
 * is open there.
 */
export const levelVaultLook = lookWith(levelVault);

/** A frame that lines the grid up with a building, and the part of it to flood. */
export interface FloodBounds {
  origin: Vec3;
  /** Anticlockwise, in degrees. */
  rotation: number;
  low: Vec3;
  /** The top must be higher than anything in the model, as the flood starts there. */
  high: Vec3;
}

/**
 * The distance between the points of the grid. A gap is found if a point falls in it, so any gap
 * at least this high and wide is.
 */
const step: Vec3 = [0.08, 0.08, 0.05];

/**
 * How far above and below a level surface the grid has more points, to find the narrow gaps there.
 * The least is more than the 5 mm that a gap needs to count.
 */
const near = [0.0055, 0.0107, 0.0293];

/** The heights of the grid's points, closer together beside the level faces and the eaves. */
function heightsOf(model: Model, from: number, to: number): number[] {
  const surfaces = new Set<number>();
  for (const { corners, piece } of trianglesOf(model.buffers, model.pieces)) {
    const heights = corners.map((p) => p[2]);
    const low = Math.min(...heights);
    if (Math.max(...heights) - low < 1e-6 || piece.part === "roof")
      surfaces.add(Math.round(low * 1e4) / 1e4);
  }
  const count = Math.ceil((to - from) / step[2]) + 1;
  const all = [
    ...Array.from({ length: count }, (_, i) => from + i * step[2]),
    ...[...surfaces].flatMap((z) => near.flatMap((d) => [z - d, z + d])),
  ];
  return all
    .filter((z) => z >= from && z <= from + (count - 1) * step[2])
    .sort((a, b) => a - b)
    .filter((z, i, list) => i === 0 || z - (list[i - 1] as number) > 1e-4);
}

/**
 * Whether points in the plot's frame can be reached from outdoors without crossing a face. A wall
 * has no face where another hides it, so the flood also keeps out of the bodies of walls and masses.
 */
export function floodOf(
  model: Model,
  { origin, rotation, low, high }: FloodBounds,
  context: Context,
): (point: Vec3) => boolean {
  const angle = (rotation * Math.PI) / 180;
  const [c, s] = [Math.cos(angle), Math.sin(angle)];
  const heights = heightsOf(model, origin[2] + low[2], origin[2] + high[2]);
  /** The number of the highest point of the grid that is no higher than `z`, or -1. */
  const below = (z: number): number => {
    let [from, to] = [0, heights.length];
    while (from < to) {
      const middle = (from + to) >> 1;
      if ((heights[middle] as number) <= z) from = middle + 1;
      else to = middle;
    }
    return from - 1;
  };
  /** Where a point lies on the grid. Its points have whole coordinates in plan, and heights. */
  const toGrid = (p: Vec3): Vec3 => {
    const [x, y] = [p[0] - origin[0], p[1] - origin[1]];
    return [
      (x * c + y * s - low[0]) / step[0],
      (y * c - x * s - low[1]) / step[1],
      p[2],
    ];
  };
  const size: Vec3 = [
    Math.ceil((high[0] - low[0]) / step[0]) + 1,
    Math.ceil((high[1] - low[1]) / step[1]) + 1,
    heights.length,
  ];
  /** The coordinate of a point of the grid along an axis, and the last point at or before one. */
  const coordinate = (axis: 0 | 1 | 2, i: number) =>
    axis === 2 ? (heights[i] as number) : i;
  const before = (axis: 0 | 1 | 2, v: number) =>
    axis === 2 ? below(v) : Math.floor(v);
  // Each point has a bit in each of these lists, and a word holds 32 points along x. The bits past
  // the end of a row count as masonry.
  const row = Math.ceil(size[0] / 32);
  const layer = row * size[1];
  const words = layer * size[2];
  const mark = (list: Uint32Array, x: number, y: number, z: number) => {
    const word = (x >> 5) + y * row + z * layer;
    list[word] = (list[word] as number) | (1 << (x & 31));
  };
  const marked = (list: Uint32Array, x: number, y: number, z: number) =>
    (((list[(x >> 5) + y * row + z * layer] as number) >>> (x & 31)) & 1) === 1;
  /** For each axis, the points with a face between them and the next point along it. */
  const shut = [
    new Uint32Array(words),
    new Uint32Array(words),
    new Uint32Array(words),
  ] as const;
  /** The points in the bodies of walls and masses, which the flood does not reach. */
  const masonry = new Uint32Array(words);
  const reached = new Uint32Array(words);
  for (const { corners } of trianglesOf(model.buffers, model.pieces)) {
    const triangle = corners.map(toGrid) as [Vec3, Vec3, Vec3];
    for (const axis of [0, 1, 2] as const) block(triangle, axis);
  }

  function block([a, b, d]: [Vec3, Vec3, Vec3], axis: 0 | 1 | 2): void {
    const [u, v] = [(axis + 1) % 3, (axis + 2) % 3] as [0 | 1 | 2, 0 | 1 | 2];
    const area = (b[u] - a[u]) * (d[v] - a[v]) - (b[v] - a[v]) * (d[u] - a[u]);
    if (Math.abs(area) < 1e-9) return;
    const range = (k: 0 | 1 | 2) => [
      Math.max(0, before(k, Math.min(a[k], b[k], d[k]) - 1e-6) + 1),
      Math.min(size[k] - 1, before(k, Math.max(a[k], b[k], d[k]) + 1e-6)),
    ];
    const [fromU, toU] = range(u) as [number, number];
    const [fromV, toV] = range(v) as [number, number];
    for (let i = fromU; i <= toU; i++)
      for (let j = fromV; j <= toV; j++) {
        const [p, q] = [coordinate(u, i) - a[u], coordinate(v, j) - a[v]];
        const s = (p * (d[v] - a[v]) - q * (d[u] - a[u])) / area;
        const t = ((b[u] - a[u]) * q - (b[v] - a[v]) * p) / area;
        if (s < -1e-5 || t < -1e-5 || s + t > 1 + 1e-5) continue;
        const at = before(
          axis,
          a[axis] + s * (b[axis] - a[axis]) + t * (d[axis] - a[axis]),
        );
        if (at < 0 || at >= size[axis] - 1) continue;
        const cell: Vec3 = [0, 0, 0];
        cell[axis] = at;
        cell[u] = i;
        cell[v] = j;
        mark(shut[axis], ...cell);
      }
  }

  const { bodies } = context;
  const isArcade = ({ body }: BodyPiece) => body.is === "arcade";
  const arcades = bodies.pieces.flat().filter(isArcade);
  const without = (masses: PlanMass[]): Context => ({
    ...context,
    bodies: {
      ...bodies,
      plan: { ...bodies.plan, masses },
      // An arcade's body is the whole wall, without its bays.
      pieces: bodies.pieces.map((list) => list.filter((p) => !isArcade(p))),
    },
  });
  const { masses } = bodies.plan;
  const everything = without(masses);
  // A room cut from a mass takes the bays of its arcades with it.
  const beside = arcades.map(({ body, outline }) => {
    const stands =
      bodies.walls.stretches[body.stretch]?.bands[body.band]?.stands;
    const standing = masses.filter(
      (mass) =>
        stands?.is !== "arcade" ||
        !givesWay(bodies.plan, bodies.walls, stands, mass),
    );
    return { outline, solids: without(standing) };
  });
  const solid = (p: Point) =>
    clearedSolidAt(
      beside.find(({ outline }) => holdsAt(context, outline, p))?.solids ??
        everything,
      p,
    );
  for (let word = row - 1; word < words; word += row)
    for (let x = size[0] % 32; x > 0 && x < 32; x++)
      masonry[word] = (masonry[word] as number) | (1 << x);
  for (let x = 0; x < size[0]; x++)
    for (let y = 0; y < size[1]; y++) {
      const [u, v] = [low[0] + x * step[0], low[1] + y * step[1]];
      for (const [from, to] of solid([
        origin[0] + u * c - v * s,
        origin[1] + u * s + v * c,
      ])) {
        const first = below(from + 5e-4) + 1;
        const last = below(to - 5e-4);
        for (let z = first; z <= last; z++) mark(masonry, x, y, z);
      }
    }
  flood(words - 1, (size[0] - 1) % 32);

  /** Reaches every point that is open to a bit of a word, 32 points of a row at a time. */
  function flood(start: number, bit: number): void {
    const [shutX, shutY, shutZ] = shut;
    // The points of each word that are reached but have not yet spread, and the words that have some.
    const waiting = new Uint32Array(words);
    const queue = new Int32Array(words);
    let [first, length] = [0, 0];
    const offer = (word: number, bits: number) => {
      const fresh =
        bits &
        ~(
          (masonry[word] as number) |
          (reached[word] as number) |
          (waiting[word] as number)
        );
      if (fresh === 0) return;
      if (waiting[word] === 0) queue[(first + length++) % words] = word;
      waiting[word] = (waiting[word] as number) | fresh;
    };
    offer(start, 1 << bit);
    while (length > 0) {
      const word = queue[first] as number;
      first = (first + 1) % words;
      length--;
      const open = ~(masonry[word] as number);
      const pass = ~(shutX[word] as number);
      let bits = waiting[word] as number;
      waiting[word] = 0;
      // Along the row, up and then down, doubling the distance each time.
      let up = open & (pass << 1);
      let down = open & pass;
      for (let by = 1; by < 32; by *= 2) {
        bits |= up & (bits << by);
        up &= up << by;
      }
      for (let by = 1; by < 32; by *= 2) {
        bits |= down & (bits >>> by);
        down &= down >>> by;
      }
      bits &= ~(reached[word] as number);
      reached[word] = (reached[word] as number) | bits;
      const across = word % row;
      if (across + 1 < row) offer(word + 1, (bits & pass) >>> 31);
      if (across > 0 && (shutX[word - 1] as number) >>> 31 === 0)
        offer(word - 1, bits << 31);
      const y = Math.trunc((word % layer) / row);
      if (y + 1 < size[1]) offer(word + row, bits & ~(shutY[word] as number));
      if (y > 0) offer(word - row, bits & ~(shutY[word - row] as number));
      if (word + layer < words)
        offer(word + layer, bits & ~(shutZ[word] as number));
      if (word >= layer)
        offer(word - layer, bits & ~(shutZ[word - layer] as number));
    }
  }

  return (point) => {
    const [x, y, z] = toGrid(point);
    const [i, j] = [Math.round(x), Math.round(y)];
    return marked(reached, i, j, below(z));
  };
}
