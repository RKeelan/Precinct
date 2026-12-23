/**
 * A check of an exterior drawing from the places that a person can look from. Sightlines start in
 * each outdoor room, and in the open air around it, and run until they meet a face. The spaces,
 * walls, roofs and holes of the building say what each sightline should meet, so a face that is
 * missing from the drawing is found even if the full model lacks it too.
 */

import type { Model, Placement, Vec3 } from "../look.ts";
import { turn } from "../mesh/data.ts";
import { dot, sub } from "../mesh/vec3.ts";
import type { BuildingModel } from "../model/types.ts";
import { type Box, boxOf, holds } from "../walls/box.ts";
import { arcadeName } from "../bodies/arcades.ts";
import type { PlanMass, PlanSpace } from "../walls/plan.ts";
import {
  arrange,
  inRing,
  type RegionSample,
  type Ring,
  ringArea,
  ringSegments,
} from "./arrangement.ts";
import {
  beyond,
  type Context,
  clearedSolidAt,
  contextOf,
  facetedRoofs,
} from "./context.ts";
import type { Point } from "../model/vector.ts";
import { givesWay } from "./bays.ts";
import { type Detail, type Lod, outlinePoints } from "./facet.ts";
import { planShafts } from "./floors.ts";
import { type HoleFrame, holeFrame, simplifiedArch } from "./holes.ts";
import { makePlacements } from "./placements.ts";
import { randomOf } from "./test-coverage.ts";
import { at, caster, type Hit, reach } from "./test-rays.ts";

export type Fault =
  /** The sightline runs into masonry, a floor, a loft or an enclosed room. */
  | "leak"
  /** The sightline runs through a ceiling or a roof. */
  | "missing"
  /** The sightline meets the back of a face. */
  | "back"
  /** The sightline meets a face where nothing stands. */
  | "blocked";

export interface SightlineProblem {
  fault: Fault;
  room: string;
  /** The feature and part met, or what the sightline ran into. */
  what: string;
  from: Vec3;
  at: Vec3;
}

/** Parts whose place the layout does not fix, other than by the bounds of the placement. */
const fittings = new Set([
  "arcade",
  "course",
  "fixture",
  "opening",
  "stair",
  "support",
]);

const step = 0.12;

/**
 * What a point lies in, if anything, of the holes that stay open in an exterior drawing. Below its
 * springing an arcade's bay runs on beside its opening, where the support stands. A hole counts as
 * running on by `margin` beyond each face of its wall.
 */
export function openHoles(
  context: Context,
  frames: HoleFrame[],
  placements: Placement[],
  margin = 0.02,
) {
  const hole = (
    origin: Vec3,
    [c, s]: readonly [number, number],
    profile: Ring,
    [front, back]: [number, number],
    springing = -Infinity,
    masses: PlanMass[] = [],
  ) => {
    const half = Math.max(...profile.map(([x]) => x));
    return { origin, c, s, profile, front, back, springing, half, masses };
  };
  // A mass can stand in the bays of an arcade, unless it gives way to a room beside them.
  const { plan, walls } = context.bodies;
  const standing = new Map(
    walls.stretches
      .flatMap((s) => s.bands)
      .flatMap(({ stands }) =>
        stands.is === "arcade"
          ? [
              [
                arcadeName(stands),
                plan.masses.filter((m) => !givesWay(plan, walls, stands, m)),
              ] as const,
            ]
          : [],
      ),
  );
  const holes = [
    ...placements.flatMap((p) =>
      p.group === "arcade"
        ? [
            hole(
              p.frame.origin,
              turn(p.frame.rotation),
              // The middle-distance drawing has two chords for an arched head.
              context.lod.level === "full"
                ? p.profile
                : simplifiedArch(p.profile),
              [-p.thickness / 2, p.thickness / 2],
              p.springing,
              standing.get(p.feature.replace(/:bay-\d+$/, "")),
            ),
          ]
        : [],
    ),
    ...frames.flatMap((cut) => {
      if (cut.frontMark !== "outside") return [];
      if (!cut.through || cut.backMark === "outside")
        return [hole(cut.origin, cut.x, cut.front, [0, cut.depth])];
      // The recess in front of a filling. The reduced drawing keeps the wall whole.
      return context.lod.level === "full"
        ? [hole(cut.origin, cut.x, cut.front, [0, cut.inset])]
        : [];
    }),
  ];
  return ([x, y, z]: Vec3): "hole" | "support" | undefined => {
    let found: "support" | undefined;
    for (const hole of holes) {
      const { c, s, origin } = hole;
      const [u, v] = [x - origin[0], y - origin[1]];
      const across = v * c - u * s;
      if (across < hole.front - margin || across > hole.back + margin) continue;
      const along = u * c + v * s;
      const height = z - origin[2];
      if (
        hole.masses.some(
          (m) => m.bottom < z && z < m.top && holds(m.outline, m.box, [x, y]),
        )
      )
        continue;
      if (inRing([along, height], hole.profile)) return "hole";
      if (height < hole.springing + 0.02 && Math.abs(along) < hole.half + 0.6)
        found = "support";
    }
    return found;
  };
}

/** Keeps what a function says of each point, as many sightlines start from one. */
function remembered<T>(tell: (p: Vec3) => T): (p: Vec3) => T {
  const told = new WeakMap<Vec3, { is: T }>();
  return (p) => {
    let found = told.get(p);
    if (found === undefined) {
      found = { is: tell(p) };
      told.set(p, found);
    }
    return found.is;
  };
}

/** The regions of the plot that the drawing should show, told from the building alone. */
function regionsOf(building: BuildingModel, lod: Lod) {
  const context = contextOf(building, lod, true);
  const frames = context.placed.map((placed) => holeFrame(context, placed));
  const placements = makePlacements(context, frames, planShafts(context));
  const { plan } = context.bodies;
  context.cavityPlan = {
    ...plan,
    roofs: facetedRoofs(context, plan.roofs, true),
  };
  const inHole = openHoles(context, frames, placements);
  /** The roofs as the drawing makes them, with flat facets. */
  const roofs = plan.roofs.map((surface) => {
    const facets = facetedRoofs(context, [surface], true);
    const heightAt = (p: Point) =>
      (
        facets.find((facet) => holds(facet.outline, facet.box, p)) ?? surface
      ).heightAt(p);
    return {
      ...surface,
      ring: outlinePoints(surface.outline, context.lod),
      heightAt,
    };
  });
  /** The heights of the roofs over a point. */
  const roofsOver = (x: number, y: number) =>
    roofs.flatMap((roof) =>
      inRing([x, y], roof.ring) ? [roof.heightAt([x, y])] : [],
    );
  /** Whether a point is beside a vault, over a wall that ends between its springing and its top. */
  const vaults = new Map(
    placements.flatMap((p) => {
      if (p.group !== "ceiling" || p.kind === "flat") return [];
      const [c, s] = turn(p.frame.rotation);
      const [u, v, w] = p.frame.origin;
      const ring = p.outline.map(([x, y]): [number, number] => [
        u + x * c - y * s,
        v + x * s + y * c,
      ]);
      return [[p.feature, { ring, springing: w + p.springing }] as const];
    }),
  );
  const besideVault = (space: string, [x, y, z]: Vec3) => {
    const vault = vaults.get(space);
    const top = plan.spaceById.get(space)?.ceilingTop ?? Infinity;
    return (
      vault !== undefined &&
      z > vault.springing &&
      !inRing([x, y], vault.ring) &&
      !clearedSolidAt(context, [x, y]).some(
        ([low, high]) => low < z && high >= top,
      )
    );
  };
  /** The point, or where it is inside a low wall, one just above the wall. */
  const aboveWall = (point: Vec3): Vec3 => {
    const [x, y, z] = point;
    const wall = clearedSolidAt(context, [x, y]).find(
      ([low, high]) => low < z && z < high,
    );
    const low = wall && roofsOver(x, y).every((roof) => roof > wall[1] + 0.3);
    return low ? [x, y, wall[1] + 0.03] : point;
  };
  /** Whether a point is between a mass and a roof, which can be closed all round. */
  const overMass = ([x, y, z]: Vec3) =>
    plan.masses.some((m) => m.top <= z && holds(m.outline, m.box, [x, y])) &&
    roofsOver(x, y).some((roof) => roof > z);
  /** How far each roof is above a point, or 0 where it is not over or under the point. */
  const roofsFrom = remembered(([x, y, z]) =>
    roofs.map((roof) =>
      inRing([x, y], roof.ring) ? roof.heightAt([x, y]) - z : 0,
    ),
  );
  /** Whether two points under or over the same roof are on opposite sides of it. */
  const crossesRoof = (a: Vec3, b: Vec3) => {
    const to = roofsFrom(b);
    return roofsFrom(a).some((from, i) => from * (to[i] as number) < 0);
  };
  // Far from everything that is built, or above it, there is only air.
  const built = [
    ...plan.spaces.flatMap((s) =>
      s.ofPlot ? [] : [{ box: s.box, top: s.ceilingTop ?? s.floor }],
    ),
    ...plan.masses,
    ...context.bodies.pieces
      .flat()
      .map(({ outline, top }) => ({ box: boxOf(outline), top })),
  ];
  const beside = ({ min, max }: Box, [x, y]: Vec3) =>
    x > min[0] - 1 && x < max[0] + 1 && y > min[1] - 1 && y < max[1] + 1;
  const near = (p: Vec3) =>
    built.some(({ box, top }) => p[2] < top + 0.5 && beside(box, p)) ||
    roofs.some(
      (roof) => beside(roof.box, p) && p[2] < roof.heightAt([p[0], p[1]]) + 0.5,
    );
  const classify = remembered((p): string => {
    const [x, y, z] = p;
    if (z > 0 && !near(p)) return "air";
    const hole = inHole(p);
    if (hole !== undefined) return hole;
    if (
      clearedSolidAt(context, [x, y]).some(([low, high]) => low < z && z < high)
    )
      return "masonry or a floor";
    const found = beyond(context, [x, y] as unknown as RegionSample, z);
    if (found.is === "hidden") return "masonry or a floor";
    if (found.is === "space")
      return found.side === "inside"
        ? `the enclosed ${found.space.id}`
        : besideVault(found.space.id, p)
          ? "air"
          : found.space.id;
    if (!roofsOver(x, y).some((roof) => roof > z)) return "air";
    const below = plan.spaces
      .filter(
        (s) =>
          !s.ofPlot &&
          s.floor < z &&
          s.roofed &&
          holds(s.outline, s.box, [x, y]),
      )
      .sort((a, b) => b.floor - a.floor)[0];
    if (below !== undefined && context.enclosed.has(below.id))
      return `loft:${below.id}`;
    return below?.ceilingTop === undefined || besideVault(below.id, p)
      ? "air"
      : `loft:${below.id}`;
  });
  const roofed = plan.spaces.filter((s) => !s.ofPlot && s.roofed);
  const rooms = roofed.filter((s) => !context.enclosed.has(s.id));
  const enclosed = roofed.filter((s) => context.enclosed.has(s.id));
  return {
    context,
    placements,
    rooms,
    enclosed,
    roofsOver,
    crossesRoof,
    overMass,
    aboveWall,
    classify,
  };
}

const closed = (region: string) =>
  region === "masonry or a floor" || region.startsWith("the enclosed ");

/** Directions spread evenly over a sphere. */
function directions(count: number): Vec3[] {
  return Array.from({ length: count }, (_, i): Vec3 => {
    const z = 1 - (2 * i + 1) / count;
    const angle = i * Math.PI * (3 - Math.sqrt(5));
    const r = Math.sqrt(1 - z * z);
    return [r * Math.cos(angle), r * Math.sin(angle), z];
  });
}

/**
 * Casts sightlines through every outdoor room of an exterior drawing, and from outside at every
 * enclosed one, and lists what is wrong with what they meet. `also` adds places in the open air to look from.
 */
export function sightlineProblems(
  building: BuildingModel,
  model: Model,
  { also = [], rays = 100 }: { also?: Vec3[]; rays?: number } = {},
): SightlineProblem[] {
  const { lod } = model;
  const {
    context,
    placements,
    rooms,
    enclosed,
    roofsOver,
    crossesRoof,
    overMass,
    aboveWall,
    classify,
  } = regionsOf(building, lod);
  const cast = caster(model);
  const vaults = new Map(
    placements.flatMap((p) =>
      p.group === "ceiling" && p.kind !== "flat"
        ? [[p.feature, p.springing + p.frame.origin[2]] as const]
        : [],
    ),
  );
  const enclosedOpenings = new Set(
    placements.flatMap((p) =>
      p.group === "opening" && p.back === "inside" ? [p.feature] : [],
    ),
  );
  const problems: SightlineProblem[] = [];

  /** Whether the layout accounts for a face at a point. */
  const expected = (p: Vec3, { piece, normal }: Hit): boolean => {
    if (fittings.has(piece.part)) return true;
    const [x, y, z] = p;
    if (piece.part === "roof")
      return roofsOver(x, y).length === 0
        ? true
        : roofsOver(x, y).some((roof) => Math.abs(roof - z) < 0.6);
    if (piece.part === "ceiling" || piece.part === "cap") {
      const space = context.bodies.plan.spaceById.get(piece.feature);
      if (space?.ceilingTop === undefined) return piece.part === "cap";
      return (
        z < space.ceilingTop + 0.01 &&
        z > (vaults.get(space.id) ?? space.ceilingTop) - 0.01
      );
    }
    const length = Math.hypot(...normal);
    const inward = normal.map((n) => -n / length) as Vec3;
    // A mass is thin where the roof beneath it nearly reaches its top.
    return [0.002, 0.01, 0.05].some((depth) => {
      const behind = classify(at(p, inward, depth));
      return (
        closed(behind) ||
        behind === "support" ||
        // The recess in front of a filling can narrow in steps.
        (behind === "hole" && enclosedOpenings.has(piece.feature))
      );
    });
  };

  const follow = (room: string, from: Vec3, direction: Vec3) => {
    const problem = trace(room, from, direction);
    // A sightline that runs along an edge can pass between two faces that meet there.
    const beside = at(from, [0.61, 0.52, 0.6], 0.004);
    if (problem && trace(room, beside, direction)) problems.push(problem);
  };
  const trace = (
    room: string,
    from: Vec3,
    direction: Vec3,
  ): SightlineProblem | undefined => {
    const hit = cast(from, direction);
    const end = (hit?.distance ?? reach) - 0.02;
    const report = (fault: Fault, what: string, distance: number) => ({
      fault,
      room,
      what,
      from,
      at: at(from, direction, distance),
    });
    let before = classify(from);
    let previous = from;
    for (let d = step; d < end; d += step) {
      const p = at(from, direction, d);
      const region = classify(p);
      // The far side of a sightline that has left the building is open sky.
      if (closed(region)) {
        // Masonry is felt a millimetre before its face, which is further along a glancing sightline.
        const facing = hit
          ? Math.abs(dot(hit.normal, direction)) / Math.hypot(...hit.normal)
          : 1;
        if (((hit?.distance ?? reach) - d) * facing < 0.002) break;
        // A sample can graze a corner within the tolerance of a faceted curve.
        const next = at(from, direction, Math.min(d + step, end));
        if (closed(classify(next))) return report("leak", region, d);
      }
      if (crossesRoof(previous, p)) {
        // The reduced drawing has flat facets, which a sightline meets a little later than a cone.
        if (lod === "full" || end - d > 0.3)
          return report("missing", "roof", d);
      }
      if (region === `loft:${before}` || before === `loft:${region}`)
        return report("missing", `ceiling of ${before}`, d);
      before = region;
      previous = p;
    }
    if (hit === undefined) return undefined;
    const what = `${hit.piece.part}/${hit.piece.feature}`;
    if (dot(hit.normal, direction) > 0) {
      if (!fittings.has(hit.piece.part))
        return report("back", what, hit.distance);
    } else if (!expected(at(from, direction, hit.distance), hit))
      return report("blocked", what, hit.distance);
    return undefined;
  };

  for (const from of also)
    for (const direction of directions(rays)) follow("air", from, direction);
  const random = randomOf(6101);
  /** Looks from outside at points in a room, and in the loft over its ceiling. */
  const lookInto = (room: PlanSpace, points: Vec3[], count: number) => {
    const { ceilingTop } = room;
    const lofts = points.flatMap(([x, y]): Vec3[] => {
      if (ceilingTop === undefined) return [];
      const floors = context.bodies.plan.spaces.flatMap((s) =>
        holds(s.outline, s.box, [x, y]) ? [s.floor] : [],
      );
      const above = [...roofsOver(x, y), ...floors].filter(
        (z) => z > ceilingTop,
      );
      return above.length === 0
        ? []
        : [[x, y, (ceilingTop + Math.min(...above)) / 2]];
    });
    const targets = [...points, ...lofts];
    for (let i = 0; i < count; i++) {
      const target = targets[i % targets.length] as Vec3;
      const angle = 2 * Math.PI * random();
      const distance = 2 + 12 * random();
      const from: Vec3 = [
        target[0] + distance * Math.cos(angle),
        target[1] + distance * Math.sin(angle),
        // Above any plinth, since nobody looks from beneath a raised floor.
        1 + 4.5 * random(),
      ];
      if (overMass(from)) continue;
      const region = classify(from);
      if (closed(region) || /^(hole|support|loft:.*)$/.test(region)) continue;
      if (from[2] > (vaults.get(region) ?? Infinity)) continue;
      // The covering stands a little above the surface of a roof.
      if (roofsOver(from[0], from[1]).some((z) => Math.abs(z - from[2]) < 0.6))
        continue;
      // A point against a face can be on the wrong side of it.
      const sides: Vec3[] = [
        [1, 0, 0],
        [-1, 0, 0],
        [0, 1, 0],
        [0, -1, 0],
      ];
      if (
        roofsOver(from[0], from[1]).length > 0 &&
        sides.some((side) => (cast(from, side)?.distance ?? 1) < 0.02)
      )
        continue;
      const jitter = [0, 1, 2].map(() => random() - 0.5) as Vec3;
      const aim = sub(at(target, jitter, 1), from);
      const length = Math.hypot(...aim);
      follow(room.id, from, aim.map((x) => x / length) as Vec3);
    }
  };
  for (const room of rooms) {
    const points = standpoints(room, context.lod, vaults.get(room.id)).filter(
      (p) => classify(p) === room.id,
    );
    if (points.length === 0)
      throw new Error(`No standpoint in ${room.id} at ${lod}`);
    for (const from of points)
      for (const direction of directions(Math.ceil(rays / points.length)))
        follow(room.id, from, direction);
    // Look up at whatever stands over the room's edges, from each side of them.
    for (const point of beside(room, context.lod)) {
      const from = aboveWall(point);
      if (classify(from) !== room.id && classify(from) !== "air") continue;
      if (from !== point)
        for (const direction of directions(10))
          follow(room.id, from, direction);
      for (const lean of [-0.213, 0, 0.187]) {
        const length = Math.hypot(1, lean);
        follow(room.id, from, [lean / length, 0, 1 / length]);
        follow(room.id, from, [0, lean / length, 1 / length]);
      }
    }
    lookInto(room, points, rays);
  }
  // No sightline from outside reaches the air of an enclosed room.
  for (const room of enclosed)
    lookInto(room, standpoints(room, context.lod), 24);
  return problems;
}

/** Points at eye level and higher, beneath any vault, spread over the room. */
function standpoints(
  room: PlanSpace,
  lod: Detail,
  highest = room.ceilingTop ?? Infinity,
): Vec3[] {
  const ring = outlinePoints(room.outline, lod);
  const triangles = arrange(ringSegments([ring]))
    .flatMap((face) => face.triangles)
    .sort((a, b) => Math.abs(ringArea(b)) - Math.abs(ringArea(a)))
    .slice(0, 3);
  return triangles.flatMap((t) =>
    // Off the round heights that walls and floors end at.
    [1.63, 2.97].map((height): Vec3 => [
      t.reduce((sum, p) => sum + p[0] / 3, 0),
      t.reduce((sum, p) => sum + p[1] / 3, 0),
      Math.min(room.floor + height, highest - 0.1),
    ]),
  );
}

/**
 * Points at eye level on both sides of the room's edges, near enough to be beneath their walls. They
 * keep off the middle of an edge, where the crown of a vault only touches the top of its bounds.
 */
function beside(room: PlanSpace, lod: Detail): Vec3[] {
  const ring = outlinePoints(room.outline, lod);
  return ring.flatMap((a, i) => {
    const b = ring[(i + 1) % ring.length] as (typeof ring)[number];
    const [x, y] = [b[0] - a[0], b[1] - a[1]];
    const length = Math.hypot(x, y);
    return [0.21, 0.47, 0.83].flatMap((t) =>
      [-0.15, 0.15].map((off): Vec3 => [
        a[0] + t * x - (off * y) / length,
        a[1] + t * y + (off * x) / length,
        room.floor + 1.6,
      ]),
    );
  });
}

/** One line for each kind of problem, with an example of it. */
export function describeProblems(problems: SightlineProblem[]): string[] {
  const groups = new Map<string, SightlineProblem[]>();
  for (const problem of problems) {
    const key = `${problem.fault} in ${problem.room}: ${problem.what}`;
    groups.set(key, [...(groups.get(key) ?? []), problem]);
  }
  const show = (p: Vec3 | undefined) =>
    `[${p?.map((x) => x.toFixed(2)).join(", ")}]`;
  return Array.from(
    groups,
    ([key, list]) =>
      `${key} (${list.length}, such as ${show(list[0]?.from)} to ${show(list[0]?.at)})`,
  );
}

/** The parts that change shape between the levels of detail, other than by the curve of an arch. */
const reducedParts = new Set([...fittings, "reveal"]);

/**
 * Compares what is first seen in a drawing with what is first seen in the full model, along each
 * sightline. It knows nothing of the building's layout, so an error there that the drawing and
 * `sightlineProblems` share still shows here.
 */
function differencesAlong(
  full: Model,
  drawing: Model,
  lines: [Vec3, Vec3][],
  exact = false,
): string[] {
  const reduced = drawing.lod === "reduced";
  const [real, drawn] = [caster(full), caster(drawing)];
  const agree = (from: Vec3, direction: Vec3): boolean => {
    const [x, y] = [real(from, direction), drawn(from, direction)];
    const front = (hit: Hit) => dot(hit.normal, direction) < 0;
    const parts = [x, y].flatMap((hit) => (hit ? [hit.piece.part] : []));
    if (reduced && parts.some((part) => reducedParts.has(part))) return true;
    if (y === undefined) return x === undefined || !front(x);
    if (!front(y)) return false;
    // The exterior drawing closes the back of a vault or a ceiling, which the full model leaves out.
    if (y.piece.part === "cap" || y.piece.part === "ceiling")
      return x === undefined || y.distance < x.distance + (reduced ? 1 : 0.12);
    if (x === undefined) return false;
    if (!front(x)) return true;
    if (reduced && x.piece.part === "ceiling") return true;
    const slope = Math.abs(dot(x.normal, direction)) / Math.hypot(...x.normal);
    // Only the full model gives a roof the thickness of its covering.
    const covering = reduced && parts.every((part) => part === "roof");
    return Math.abs(x.distance - y.distance) * slope < (covering ? 0.2 : 0.12);
  };
  return lines.flatMap(([from, direction]) => {
    // A sightline that only grazes an edge, or the thickness of a roof's covering, agrees nearby.
    // The two chords of a reduced arch are further inside its curve.
    if (
      (exact ? [0] : [0, 0.12, -0.12, ...(reduced ? [0.35, -0.35] : [])]).some(
        (rise) =>
          agree(
            [from[0] + rise / 5, from[1] + rise / 7, from[2] + rise],
            direction,
          ),
      )
    )
      return [];
    const name = (hit?: Hit) =>
      hit
        ? `${hit.piece.part}/${hit.piece.feature} at ${hit.distance.toFixed(2)}`
        : "nothing";
    return [
      `${drawing.lod}: ${name(drawn(from, direction))} instead of ${name(real(from, direction))}, from [${from.map((x) => x.toFixed(2)).join(", ")}] towards [${direction.map((x) => x.toFixed(3)).join(", ")}]`,
    ];
  });
}

/**
 * Compares a drawing with the full model along sightlines that spread from each of `eyes`, and that
 * cross `bounds` from the open ground round it.
 */
export function viewDifferences(
  full: Model,
  drawing: Model,
  {
    eyes,
    bounds: [low, high],
    rays,
  }: { eyes: Vec3[]; bounds: [Vec3, Vec3]; rays: number },
): string[] {
  const random = randomOf(4703);
  const within = (i: number) =>
    (low[i] as number) + random() * ((high[i] as number) - (low[i] as number));
  const lines = eyes.flatMap((eye) =>
    directions(Math.ceil(rays / eyes.length)).map((d): [Vec3, Vec3] => [
      eye,
      d,
    ]),
  );
  const radius = Math.hypot(high[0] - low[0], high[1] - low[1]) / 2;
  for (let i = 0; i < rays; i++) {
    const angle = 2 * Math.PI * random();
    const distance = radius + 1 + 8 * random();
    const from: Vec3 = [
      (low[0] + high[0]) / 2 + distance * Math.cos(angle),
      (low[1] + high[1]) / 2 + distance * Math.sin(angle),
      0.3 + (i % 4 ? 4 : 12) * random(),
    ];
    const aim = sub([within(0), within(1), within(2)], from);
    const length = Math.hypot(...aim);
    lines.push([from, aim.map((x) => x / length) as Vec3]);
  }
  return differencesAlong(full, drawing, lines);
}

/**
 * Compares a drawing with the full model along sightlines from each of `eyes` through a small gap,
 * where a sightline nearby would not pass through it.
 */
export function sightlinesThrough(
  full: Model,
  drawing: Model,
  eyes: Vec3[],
  [low, high]: [Vec3, Vec3],
): string[] {
  const steps = [0.1, 0.3, 0.5, 0.7, 0.9];
  const lines = eyes.flatMap((eye) =>
    steps.flatMap((u) =>
      steps.map((v): [Vec3, Vec3] => {
        const across = [u, u, v].map(
          (t, i) =>
            (low[i] as number) + t * ((high[i] as number) - (low[i] as number)),
        ) as Vec3;
        const aim = sub(across, eye);
        const length = Math.hypot(...aim);
        return [eye, aim.map((x) => x / length) as Vec3];
      }),
    ),
  );
  return differencesAlong(full, drawing, lines, true);
}
