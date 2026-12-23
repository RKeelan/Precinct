/**
 * What the page needs of a building model to show a subject cut and with its nearest walls hidden:
 * the subject's levels, the walls a three-quarters view may hide, the tops of the slabs over
 * ceilings, and the entrances a walk starts at. See "Cameras" in `docs/specs/scene.md`.
 */

import { model as m, type Piece, walls as w } from "precinct";
import type {
  Entrance,
  HideableEdge,
  Level,
  SpaceLabel,
  Subject,
} from "./report.ts";

type Model = m.BuildingModel;
type Point = [number, number];

/**
 * A subject of a model: the whole precinct where `id` is null, or one building with its wings.
 * Where `pieces` is given, the model is the whole precinct, and the page draws the building from
 * it by the owners of the pieces' features; otherwise a building's model is the building built
 * alone, on its plot's ground.
 */
export function subjectOf(
  model: Model,
  id: string | null,
  walls: w.Walls,
  pieces?: readonly Piece[],
  labels: readonly SpaceLabel[] = [],
): Subject {
  const building = id === null ? undefined : model.buildings.get(id);
  const precinct = id === null ? m.precinctLevels(model) : undefined;
  const subject: Subject = {
    id,
    label:
      building === undefined
        ? "Whole precinct"
        : (building.name ?? building.id),
    rotation: building?.frame.rotation ?? 0,
    levels:
      precinct?.map(({ name, height }) => ({
        holder: "",
        name,
        label: name,
        height,
      })) ??
      levelsOf(
        building === undefined
          ? [model.plot]
          : [building, ...building.wings.values()],
      ),
    edges: hideableEdges(model, walls),
    entrances: entrancesOf(model, building),
    slabTops: slabTopsOf(model),
    spaceLabels: labels.filter((label) => id === null || label.owner === id),
  };
  if (building !== undefined && pieces === undefined) subject.plot = model.id;
  if (
    building &&
    subject.levels.length === 1 &&
    building.spaces.size > 0 &&
    [...building.spaces.values()].every((space) =>
      [...building.masses.values()].some(
        (mass) =>
          mass.mode === "subtractive" &&
          mass.bottom <= space.floor &&
          mass.top > space.floor &&
          m.within(space.outline.edges, mass.outline.edges),
      ),
    )
  )
    subject.cavity = true;
  if (pieces !== undefined || precinct !== undefined) {
    const owners: Record<string, string | null> = Object.create(null);
    for (const { feature, facingSpace } of pieces ?? []) {
      for (const id of facingSpace === undefined
        ? [feature]
        : [feature, facingSpace]) {
        if (!Object.hasOwn(owners, id)) owners[id] = ownerOf(model, id);
      }
    }
    if (precinct !== undefined) subject.precinct = { levels: precinct, owners };
    else subject.owners = owners;
  }
  return subject;
}

/**
 * A space as the subject of a three-quarters view: drawn alone from the model with the key
 * `model`, with every wall on its edges hideable. It draws its floor and its floor areas, what
 * stands on its edges, and the stairs, fixtures and supports placed in it.
 */
export function spaceSubjectOf(
  model: Model,
  id: string,
  walls: w.Walls,
  key: string,
  labels: readonly SpaceLabel[] = [],
): Subject {
  const holder = m.holderOf(model, id) as m.Holder;
  const space = holder.spaces.get(id) as m.Space;
  const edges = hideableEdges(model, walls, id);
  const features = new Set([id, ...space.areas.keys()]);
  for (const edge of edges) for (const f of edge.features) features.add(f);
  const placed = [
    ...holder.stairs.values(),
    ...holder.fixtures.values(),
    ...holder.supports.values(),
  ];
  for (const feature of placed) {
    if ("in" in feature && feature.in === id) features.add(feature.id);
  }
  return {
    id,
    label: space.name ?? id,
    rotation: holder.frame.rotation,
    levels: [],
    edges,
    entrances: [],
    slabTops: {},
    spaceLabels: labels.filter((label) => label.id === id),
    space: {
      building: ownerOf(model, id),
      model: key,
      features: [...features],
    },
  };
}

/** The levels of some holders, lowest first, with their heights in the plot's z. */
function levelsOf(holders: m.Holder[]): Level[] {
  const levels: Level[] = [];
  for (const holder of holders) {
    for (const level of holder.levels.values()) {
      const label = level.displayName ?? level.name;
      levels.push({
        holder: holder.id,
        name: level.name,
        label:
          holder.sort === "wing"
            ? `${label} (${holder.name ?? holder.id})`
            : label,
        height: m.heightToPlot(holder, level.height),
      });
    }
  }
  return levels.sort((a, b) => a.height - b.height);
}

/**
 * The entrances of a building and its wings, or for the whole precinct those the plot holds or,
 * where it holds none, those of its buildings. An entrance on a curved edge is taken at its point
 * on the arc, facing along the arc's normal there.
 */
function entrancesOf(
  model: Model,
  building: m.Building | undefined,
): Entrance[] {
  const of = (holders: m.Holder[]) => holders.flatMap(holderEntrances);
  if (building !== undefined) {
    return of([building, ...building.wings.values()]);
  }
  const own = of([model.plot]);
  if (own.length > 0) return own;
  return of(m.allHolders(model).filter((h) => h.sort !== "plot"));
}

/** The entrances a plot, building or wing holds. */
function holderEntrances(holder: m.Holder): Entrance[] {
  const entrances: Entrance[] = [];
  for (const opening of holder.openings.values()) {
    if (!opening.entrance) continue;
    const space = holder.spaces.get(opening.on);
    const wall = holder.walls.get(opening.on);
    const edges =
      space !== undefined
        ? m.outlineToPlot(holder.frame, space.outline).edges
        : wall?.centreline.edges.map((e) => m.edgeToPlot(holder.frame, e));
    const edge = edges?.[opening.edge];
    if (edges === undefined || edge === undefined) continue;
    const { point, tangent } = m.stationAt(edge, opening.at);
    // On a space's edge, the front is outside or inside the space; on a path, left or right of it.
    // Out of an anticlockwise outline is to the right of each edge.
    const turn = space === undefined || m.signedArea(edges) > 0 ? 1 : -1;
    const right: Point = [turn * tangent[1], -turn * tangent[0]];
    const flip = opening.face === "inside" || opening.face === "left" ? -1 : 1;
    entrances.push({
      opening: opening.id,
      at: [point[0], point[1], m.heightToPlot(holder, opening.sill ?? 0)],
      out: [flip * right[0] + 0, flip * right[1] + 0],
    });
  }
  return entrances;
}

/**
 * The building a feature belongs to, or null for the plot. A derived wall is named for the space
 * whose edge it stands on, as `hall:0` or `hall:0:stretch-1`, and belongs where that space does.
 */
export function ownerOf(model: Model, feature: string): string | null {
  const entry =
    model.features.get(feature) ??
    model.features.get(feature.split(":")[0] as string);
  if (entry === undefined) return null;
  if (entry.sort === "building") return entry.id;
  const holder = m.holderById(model, entry.holder);
  if (holder === undefined || holder.sort === "plot") return null;
  return holder.sort === "wing" ? (holder as m.Wing).building : holder.id;
}

/**
 * How far beyond a hidden wall's faces its region reaches, so that the faces of other walls that
 * lie in them, as at the end of a wall that turns a corner, are cut away too.
 */
const MARGIN = 0.001;

/**
 * The stretches of walls on the edges of roofed spaces, one for each side a roofed space lies on,
 * with what stands on each, or where `space` is given, those on the edges of that space, roofed or
 * not, without regard to what lies on their far sides. A free-standing wall and a circle are never
 * hidden.
 */
function hideableEdges(
  model: Model,
  walls: w.Walls,
  space?: string,
): HideableEdge[] {
  const placed = placedOnEdges(model);
  const roofed = (id: string | undefined) => {
    if (id === undefined) return false;
    const space = m.spaceById(model, id);
    return space !== undefined && space.ceiling !== "none";
  };
  const edges: HideableEdge[] = [];
  walls.stretches.forEach((stretch, index) => {
    const openings = walls.openings.filter((o) => o.stretch === index);
    stretch.bands.forEach((band, number) => {
      const { stands } = band;
      if (stands.is === "open") return;
      if (stands.is === "wall" && stands.source.by === "free-wall") return;
      for (const side of ["left", "right"] as const) {
        const near = band[side];
        if (space === undefined ? !roofed(near) : near !== space) continue;
        const along = stretch.edges.find(
          (e) => e.space === near && e.side === side,
        );
        const normal = along && outwardNormal(model, along);
        if (normal === undefined) continue;
        const farSide = side === "left" ? "right" : "left";
        const far = band[farSide];
        const placedOn = stretch.edges
          .filter((e) => e === along || e.side === farSide)
          .flatMap((e) => placed.get(`${e.space}:${e.edge}`) ?? []);
        const features = [
          stands.name,
          ...openings
            .filter((o) => o.band === undefined || o.band === number)
            .map((o) => o.opening),
          ...placedOn,
        ];
        const region = regionOf(walls, index, band);
        const [base, top] = heightsOf(band);
        edges.push({
          features,
          normal,
          owner: space ?? ownerOf(model, near as string),
          ...(space === undefined && roofed(far)
            ? { far: ownerOf(model, far as string) }
            : {}),
          ...(region === undefined
            ? { base, ...(Number.isFinite(top) ? { top } : {}) }
            : region),
        });
      }
    });
  });
  return edges;
}

/**
 * The unit normal in plan pointing out of a space across one of its edges, taking an arc by its
 * chord, or none for a circle. It holds no −0, which JSON would write as 0.
 */
function outwardNormal(model: Model, along: w.StretchEdge): Point | undefined {
  const holder = m.holderOf(model, along.space);
  const space = holder?.spaces.get(along.space);
  if (holder === undefined || space === undefined) return undefined;
  const outline = m.outlineToPlot(holder.frame, space.outline).edges;
  const edge = outline[along.edge];
  if (edge === undefined) return undefined;
  const dx = edge.end[0] - edge.start[0];
  const dy = edge.end[1] - edge.start[1];
  const length = Math.hypot(dx, dy);
  if (length < m.TOLERANCE) return undefined;
  // Out of an anticlockwise outline is to the right of each edge.
  const turn = m.signedArea(outline) > 0 ? 1 : -1;
  return [(turn * dy) / length + 0, (-turn * dx) / length + 0];
}

/** The thickness of what stands through a band. */
function thicknessOf(band: w.Band): number {
  const { stands } = band;
  if (stands.is === "open") return 0;
  if (stands.is === "wall") return stands.wall.thickness;
  const { arcade } = stands;
  if (arcade.wall !== undefined) return arcade.wall.thickness;
  return "diameter" in arcade.support
    ? arcade.support.diameter
    : arcade.support.depth;
}

/** The heights a band stands through, the top absent where nothing limits it. */
function heightsOf(band: w.Band): [number, number] {
  return [
    w.lowest(band.base),
    band.top === undefined ? Number.POSITIVE_INFINITY : w.highest(band.top),
  ];
}

/**
 * The region a straight stretch's wall stands in through one band: in plan, its strip between its
 * faces, run on at each end through the walls that meet it there through the same heights, so
 * that it holds the corner where another wall turns away from it; in height, the band's. An end
 * where a wall carries it straight on through those heights is not run on. Undefined for a curved
 * stretch.
 */
function regionOf(
  walls: w.Walls,
  index: number,
  band: w.Band,
): Pick<HideableEdge, "region" | "base" | "top"> | undefined {
  const stretch = walls.stretches[index] as w.Stretch;
  const { edge } = stretch;
  const thickness = thicknessOf(band);
  if (edge.shape !== "segment" || thickness <= 0) return undefined;
  const ux = (edge.end[0] - edge.start[0]) / edge.length;
  const uy = (edge.end[1] - edge.start[1]) / edge.length;
  const half = thickness / 2 + MARGIN;
  const heights = heightsOf(band);
  const before = runOn(walls, stretch.start, index, [ux, uy], heights);
  const after = runOn(walls, stretch.end, index, [-ux, -uy], heights);
  const at = (from: Point, along: number, across: number): Point => [
    from[0] + ux * along - uy * across,
    from[1] + uy * along + ux * across,
  ];
  const [base, top] = heights;
  return {
    region: [
      at(edge.start, -before, -half),
      at(edge.end, after, -half),
      at(edge.end, after, half),
      at(edge.start, -before, half),
    ],
    base: base - MARGIN,
    ...(Number.isFinite(top) ? { top: top + MARGIN } : {}),
  };
}

/**
 * How far a stretch's region runs on past a node it leaves in direction `out`: half the greatest
 * thickness of the other walls standing there through some of the same heights, or nothing where
 * such a wall carries it straight on.
 */
function runOn(
  walls: w.Walls,
  node: number,
  index: number,
  out: Point,
  [base, top]: [number, number],
): number {
  let reach = 0;
  for (const end of walls.adjacency[node] ?? []) {
    if (end.stretch === index) continue;
    const straight =
      end.tangent[0] * out[0] + end.tangent[1] * out[1] < -1 + 1e-6;
    for (const band of walls.stretches[end.stretch]?.bands ?? []) {
      const thickness = thicknessOf(band);
      const [from, to] = heightsOf(band);
      if (
        thickness <= 0 ||
        to <= base + m.TOLERANCE ||
        from >= top - m.TOLERANCE
      ) {
        continue;
      }
      if (straight) return 0;
      reach = Math.max(reach, thickness / 2 + MARGIN);
    }
  }
  return reach;
}

/**
 * The features placed on each edge of a space, other than openings, keyed `space:edge`: attached
 * supports, courses and fixtures placed by edge.
 */
function placedOnEdges(model: Model): Map<string, string[]> {
  const placed = new Map<string, string[]>();
  const add = (on: string, edge: number, id: string) => {
    const key = `${on}:${edge}`;
    placed.set(key, [...(placed.get(key) ?? []), id]);
  };
  for (const holder of m.allHolders(model)) {
    for (const support of holder.supports.values()) {
      if (support.placing === "attached") {
        add(support.on, support.edge, support.id);
      }
    }
    for (const course of holder.courses.values()) {
      for (const edge of course.edges) add(course.on, edge, course.id);
    }
    for (const fixture of holder.fixtures.values()) {
      if (fixture.placing.by === "edge") {
        add(fixture.placing.on, fixture.placing.edge, fixture.id);
      }
    }
  }
  return placed;
}

/** How far above a ceiling the floor over it may lie and still be the top of the ceiling's slab. */
const SLAB = 1.5;

/**
 * For each space with a ceiling, the top of the floor slab over it: the lowest floor, at or above
 * the ceiling and within a slab's depth of it, of a space that shares area with it in plan.
 */
function slabTopsOf(model: Model): Record<string, number> {
  const spaces = m.allHolders(model).flatMap((holder) =>
    [...holder.spaces.values()].map((space) => ({
      space,
      floor: m.heightToPlot(holder, space.floor),
      outline: m.outlineToPlot(holder.frame, space.outline).edges,
      ceiling:
        typeof space.ceiling === "object"
          ? m.heightToPlot(holder, space.ceiling.top)
          : undefined,
    })),
  );
  const tops: Record<string, number> = {};
  for (const below of spaces) {
    if (below.ceiling === undefined) continue;
    const ceiling = below.ceiling;
    let top = ceiling;
    let over: number | undefined;
    for (const above of spaces) {
      if (above === below || above.floor < ceiling - m.TOLERANCE) continue;
      if (above.floor > ceiling + SLAB) continue;
      if (over !== undefined && above.floor >= over) continue;
      if (shareArea(below.outline, above.outline)) over = above.floor;
    }
    if (over !== undefined) top = Math.max(top, over);
    tops[below.space.id] = top;
  }
  return tops;
}

function shareArea(a: m.Edge[], b: m.Edge[]): boolean {
  return m.within(a, b) || m.within(b, a) || m.partlyOverlap(a, b);
}
