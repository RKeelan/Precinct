/**
 * Walking through a model at eye height, without a browser: what the walker collides with, where a
 * walk starts, and how the walker moves, falls and climbs stairs. The walker is a capsule that
 * collides with an octree of the model's triangles, as in three.js's games_fps example, and stands
 * on floors it finds by looking down at the octree. The page's world is glTF's frame, y up.
 */

import { Ray, Triangle, Vector3 } from "three";
import { Capsule } from "three/addons/math/Capsule.js";
import { Octree } from "three/addons/math/Octree.js";
import type { Entrance } from "../report.ts";
import { toWorld } from "./stage.ts";

/** The height of the eye above the floor stood on. */
export const EYE = 1.6;
/** The capsule's radius: narrow enough to pass a door 0.8 m wide. */
export const RADIUS = 0.25;
/** The capsule's height, from the foot to the top of the head. */
export const HEIGHT = 1.75;
/** The highest step the walker climbs by walking into it. */
export const STEP = 0.35;
/** The walker's speed on a floor, in metres a second. */
export const SPEED = 2;
/** The fall of the walker, in metres a second squared. */
export const GRAVITY = 9.81;
/** How far in front of an entrance a walk starts. */
export const START = 3;
/** How far above the foot a face may lie and still count as level with it, in metres. */
const RISE = 0.001;
/** The longest step of time the walker is moved through at once, in seconds. */
const TICK = 1 / 120;

/**
 * The base names of the opening kinds a walker passes through: their leaves are drawn closed, but
 * a door or a gate is a way in.
 */
const PASSABLE = new Set(["door", "gate"]);

/**
 * Whether a piece goes into the octree the walker collides with: every piece but the fillings of
 * doors and gates. Windows and their glass, grilles, louvres and portcullises block the way.
 */
export function collides(piece: { part: string; kind?: string }): boolean {
  if (piece.part !== "opening" || piece.kind === undefined) return true;
  return !PASSABLE.has(baseOf(piece) as string);
}

/** The base name of a piece's kind, or none. */
const baseOf = (piece: { kind?: string }) => piece.kind?.split(".")[0];

/** Whether a piece is a stair's that a walker climbs: any stair's but a ladder's. */
export function climbs(piece: { part: string; kind?: string }): boolean {
  return piece.part === "stair" && baseOf(piece) !== "ladder";
}

/** Whether a piece is a ladder's, which stops a walker but which it does not climb or stand on. */
export function isLadder(piece: { part: string; kind?: string }): boolean {
  return piece.part === "stair" && baseOf(piece) === "ladder";
}

type Corners = [Vector3, Vector3, Vector3];

/**
 * Builds what a walker collides with from triangles given by their corners in the world: those of
 * `stairs`, whose treads the walker climbs however steep the stair, those of `ladders`, which only
 * stop it, and the rest, `triangles`.
 */
export function octreeOf(
  triangles: Iterable<Corners>,
  stairs: Iterable<Corners> = [],
  ladders: Iterable<Corners> = [],
): World {
  const solid = new Octree();
  const rungs = new Octree();
  const climbable = new Set<Triangle>();
  const add = (octree: Octree, list: Iterable<Corners>, stair: boolean) => {
    for (const [a, b, c] of list) {
      const triangle = new Triangle(a.clone(), b.clone(), c.clone());
      if (stair) climbable.add(triangle);
      octree.addTriangle(triangle);
    }
  };
  add(solid, triangles, false);
  add(solid, stairs, true);
  add(rungs, ladders, false);
  solid.build();
  rungs.build();
  return {
    capsuleIntersect: (capsule) =>
      solid.capsuleIntersect(capsule) || rungs.capsuleIntersect(capsule),
    rayIntersect: (ray) => solid.rayIntersect(ray),
    climbs: (triangle) => climbable.has(triangle),
  };
}

/**
 * What a walker collides with. A ray meets no ladder, so a walker never stands on one, while the
 * capsule meets ladders as it meets walls.
 */
export interface World {
  capsuleIntersect(
    capsule: Capsule,
  ): { normal: Vector3; depth: number } | false;
  /** The nearest face a ray meets that faces it, or none. */
  rayIntersect(ray: Ray): { distance: number; triangle: Triangle } | false;
  /** Whether a face is a stair's. */
  climbs(triangle: Triangle): boolean;
}

/**
 * Where a walk starts: the foot in the world, the heading in plan, in radians from +x of the plot,
 * and whether the walker can stand there.
 */
export interface Start {
  foot: Vector3;
  heading: number;
  stands: boolean;
}

/** How far in front of an entrance a walk may start, nearest last; a negative distance is inside. */
const STARTS = [START, START / 2, 1, 0, -1];
/** The spacing of the places `startOf` tries round a point where the walker cannot stand. */
const SEARCH = 0.25;

/**
 * Where a walk starts: in front of the first entrance, facing it, `START` out from its sill.
 * Where the walker cannot stand there, as where the entrance is on the plot's edge and nothing
 * lies beyond it, it starts nearer: in the doorway, or else just inside. Without an entrance, it
 * starts at the centre of the bounds in plan, on `floor`, facing +y of the subject's frame,
 * turned `rotation` degrees in the plot's. Where the walker cannot stand at any of these, as in a
 * wall, it starts at the nearest place within `reach` of the entrance's sill or the centre where
 * it can. Where there is none, it starts at the first place tried, and `stands` is false.
 */
export function startOf(
  entrances: readonly Entrance[],
  world: World | undefined,
  fallback: {
    centre: [number, number];
    floor: number;
    rotation: number;
    reach: number;
  },
): Start {
  const [entrance] = entrances;
  const [x, y, z] = entrance?.at ?? [...fallback.centre, fallback.floor];
  const [ox, oy] = entrance?.out ?? [0, 0];
  const heading =
    entrance === undefined
      ? ((fallback.rotation + 90) * Math.PI) / 180
      : Math.atan2(-oy, -ox);
  const tries =
    entrance === undefined
      ? [toWorld(x, y, z)]
      : STARTS.map((d) => toWorld(x + ox * d, y + oy * d, z));
  const first = tries[0] as Vector3;
  if (world === undefined) return { foot: first, heading, stands: false };
  const tried = tries.find((at) => canStand(world, at, DROP));
  if (tried !== undefined) tried.y = groundUnder(world, tried) ?? tried.y;
  const foot = tried ?? nearest(world, x, y, z, fallback.reach);
  return foot === undefined
    ? { foot: first, heading, stands: false }
    : { foot, heading, stands: true };
}

/**
 * The nearest place to `x`, `y` at height `z`, in the plot's frame, within `reach` in plan, where
 * a walker can stand, at the height of the floor there, or none.
 */
function nearest(
  world: World,
  x: number,
  y: number,
  z: number,
  reach: number,
): Vector3 | undefined {
  for (let r = SEARCH; r <= reach; r += SEARCH) {
    const count = Math.ceil((2 * Math.PI * r) / SEARCH);
    for (let k = 0; k < count; k++) {
      const angle = (2 * Math.PI * k) / count;
      const at = toWorld(x + r * Math.cos(angle), y + r * Math.sin(angle), z);
      const ground = lookDown(world, at.x, at.z, z + STEP)?.height;
      if (ground === undefined || ground < z - DROP) continue;
      at.y = ground;
      if (standsClear(world, at)) return at;
    }
  }
  return undefined;
}

/** How far below an entrance's sill the ground in front of it may lie for a walk to start there. */
const DROP = 1.5;

/** The heights above the foot at which `standsClear` looks in at the walker from round it. */
const BODY = [STEP + 0.1, 1, HEIGHT - 0.1];

/**
 * Whether a walker standing at `foot` lies clear of everything above the height of a step. The
 * capsule meets no face whose back its axis lies behind, as where the walker stands in a wall
 * thinner than it, so it also looks in at the axis from round the edge of its footprint, at the
 * height of its knee, its waist and its head, for a face between.
 */
export function standsClear(world: World, foot: Vector3): boolean {
  if (world.capsuleIntersect(capsuleAt(foot))) return false;
  for (const lift of BODY) {
    for (const [cx, cz] of AROUND as [number, number][]) {
      const from = new Vector3(
        foot.x + cx * RADIUS,
        foot.y + lift,
        foot.z + cz * RADIUS,
      );
      const hit = world.rayIntersect(new Ray(from, new Vector3(-cx, 0, -cz)));
      if (hit !== false && hit.distance <= RADIUS) return false;
    }
  }
  return true;
}

/** Whether a walker can stand at `foot`: clear of everything, with a floor within `below` under it. */
export function canStand(world: World, foot: Vector3, below = 1): boolean {
  if (!standsClear(world, foot)) return false;
  const ground = lookDown(world, foot.x, foot.z, foot.y + STEP)?.height;
  return ground !== undefined && ground >= foot.y - below;
}

/** The directions across the walker's footprint along which `groundUnder` looks down. */
const AROUND = Array.from({ length: 8 }, (_, k) => [
  Math.cos((k * Math.PI) / 4),
  Math.sin((k * Math.PI) / 4),
]);
/** How many times `groundUnder` looks down along each direction, out to the footprint's edge. */
const SAMPLES = 12;

/**
 * The steepest face a walker stands on, as the cosine of its slope: 20 degrees. Stair treads are
 * level and ramps and paths are made far gentler, while a pitched roof is seldom pitched lower.
 */
const LEVEL = Math.cos((20 * Math.PI) / 180);

/**
 * How far a stair's treads may rise under the walker's footprint for each metre out from its
 * centre: 3.7, a pitch of 75 degrees, above the steepest stairs made to be walked up, which are
 * pitched at about 70.
 */
const CLIMB = 3.7;

/**
 * The height of the floor under a walker standing at `foot`: the highest tread its footprint, a
 * circle of `RADIUS`, reaches. It looks down at the centre from `STEP` above the foot, then out
 * along each of eight directions to the footprint's edge, each time from `STEP` above the highest
 * face found so far along that direction. A stair's level treads are climbed so up to `CLIMB`:
 * no tread under the footprint is then higher than the floor the walker stands on, so the
 * capsule, which starts a step above it, meets none of them. A face ends the search along its
 * direction where it is too steep to stand on, or higher above the foot than a step, or than a
 * step and `CLIMB` for a stair's.
 */
export function groundUnder(world: World, foot: Vector3): number | undefined {
  const centre = lookDown(world, foot.x, foot.z, foot.y + STEP)?.height;
  if (centre === undefined) return undefined;
  let ground = centre;
  for (const [cx, cz] of AROUND as [number, number][]) {
    let reached = centre;
    for (let k = 1; k <= SAMPLES; k++) {
      const out = (RADIUS * k) / SAMPLES;
      const hit = lookDown(
        world,
        foot.x + cx * out,
        foot.z + cz * out,
        reached + STEP,
      );
      if (hit === undefined || hit.height <= reached) continue;
      const bound = foot.y + STEP + (hit.stair ? out * CLIMB : 0);
      if (!hit.level || hit.height > bound) break;
      reached = hit.height;
    }
    ground = Math.max(ground, reached);
  }
  return ground;
}

/** A face that faces up: its height, whether it is level enough to stand on, and whether it is a stair's. */
interface Face {
  height: number;
  level: boolean;
  stair: boolean;
  /** Its normal in the world. */
  normal: Vector3;
}

/** The highest face that faces up below `top` at `x`, `z`, or none. */
function lookDown(
  world: World,
  x: number,
  z: number,
  top: number,
): Face | undefined {
  const hit = world.rayIntersect(
    new Ray(new Vector3(x, top, z), new Vector3(0, -1, 0)),
  );
  if (hit === false) return undefined;
  const normal = hit.triangle.getNormal(new Vector3());
  return {
    height: top - hit.distance,
    level: normal.y >= LEVEL,
    stair: world.climbs(hit.triangle),
    normal,
  };
}

/**
 * The capsule that collides for a walker standing at `foot`: from the height of a step to the top
 * of the head, so that it passes over what a step up climbs.
 */
function capsuleAt(foot: Vector3): Capsule {
  return new Capsule(
    new Vector3(foot.x, foot.y + STEP + RADIUS, foot.z),
    new Vector3(foot.x, foot.y + HEIGHT - RADIUS, foot.z),
    RADIUS,
  );
}

/**
 * A walker. It stands on the floor `groundUnder` finds under its footprint, which it steps up
 * onto and steps down onto where that is no more than `STEP` below its foot; further below, it
 * falls. Across, it moves as a capsule from the height of a step to the
 * top of its head, which slides along walls.
 */
export class Walker {
  readonly foot: Vector3;
  readonly velocity = new Vector3();
  onFloor = false;
  /** The height of the eye above the foot. */
  eyeHeight = EYE;
  /**
   * Whether the walker is held where it was put, as a saved camera stands on a wall walk or a
   * table, until it is first asked to walk.
   */
  held = false;

  constructor(foot: Vector3) {
    this.foot = foot.clone();
  }

  /** The eye, `eyeHeight` above the foot. */
  get eye(): Vector3 {
    return this.foot.clone().setY(this.foot.y + this.eyeHeight);
  }

  /** Puts the walker at `foot`, standing still, and held there where `hold` is set. */
  placeAt(foot: Vector3, hold = false) {
    this.foot.copy(foot);
    this.velocity.set(0, 0, 0);
    this.onFloor = false;
    this.held = hold;
  }

  /**
   * Moves the walker through `seconds`, walking at `wish`, a velocity in the world's horizontal
   * plane, while it stands on a floor. In the air it keeps the way it was going. A held walker
   * stays put until it is asked to walk, and then walks, stands or falls from where it was put.
   */
  update(world: World, wish: Vector3, seconds: number) {
    if (this.held) {
      if (wish.lengthSq() === 0) return;
      this.held = false;
      this.onFloor = true;
    }
    let left = Math.min(seconds, 0.1);
    while (left > 1e-9) {
      const dt = Math.min(left, TICK);
      this.#tick(world, wish, dt);
      left -= dt;
    }
  }

  #tick(world: World, wish: Vector3, dt: number) {
    if (this.onFloor) {
      this.velocity.x = wish.x;
      this.velocity.z = wish.z;
    }
    this.#across(world, this.velocity.x * dt, this.velocity.z * dt);
    const ground = groundUnder(world, this.foot);
    const wasOnFloor = this.onFloor;
    this.velocity.y -= GRAVITY * dt;
    const next = this.foot.y + this.velocity.y * dt;
    // A falling walker lands on what it falls onto, and on nothing above it.
    const lands =
      ground !== undefined && ground >= next && ground <= this.foot.y + RISE;
    // A walker on a floor keeps to it down a step, rather than falling a little at each one.
    const keeps =
      wasOnFloor && ground !== undefined && ground >= this.foot.y - STEP;
    if (lands || keeps) {
      this.foot.y = ground as number;
      this.velocity.y = 0;
      this.onFloor = true;
    } else {
      this.foot.y = next;
      this.onFloor = false;
    }
  }

  /**
   * Moves the walker across by `dx` and `dz`, sliding along what it meets. Besides the walls the
   * capsule meets, the walker is stopped by what rises under its centre that it cannot step onto:
   * a face too steep to stand on, or, while it falls, any face above its foot.
   */
  #across(world: World, dx: number, dz: number) {
    if (dx === 0 && dz === 0) return;
    const from = this.foot.clone();
    let move = new Vector3(dx, 0, dz);
    for (let attempt = 0; attempt < 2; attempt++) {
      this.foot.copy(from).add(move);
      this.#pushOut(world);
      const under = lookDown(
        world,
        this.foot.x,
        this.foot.z,
        this.foot.y + STEP,
      );
      if (
        under === undefined ||
        under.height <= from.y + RISE ||
        (under.level && this.onFloor)
      ) {
        return;
      }
      // Slide along a slope: keep only the part of the move across its fall.
      const fall = new Vector3(under.normal.x, 0, under.normal.z);
      const into = fall.lengthSq() > 1e-12 ? move.dot(fall.normalize()) : 0;
      this.velocity.x = 0;
      this.velocity.z = 0;
      if (into >= 0) break;
      move = move.addScaledVector(fall, -into);
    }
    this.foot.copy(from);
  }

  /** Pushes the walker's capsule out of the walls it meets, across only. */
  #pushOut(world: World) {
    for (let i = 0; i < 3; i++) {
      const hit = world.capsuleIntersect(capsuleAt(this.foot));
      if (!hit) return;
      // Pushed back across only: the walker's height is the floor's to set.
      const push = new Vector3(hit.normal.x, 0, hit.normal.z);
      const share = push.length();
      if (share < 1e-6) return;
      push.divideScalar(share);
      this.foot.addScaledVector(push, hit.depth * share);
      const into = push.dot(this.velocity);
      if (into < 0) this.velocity.addScaledVector(push, -into);
    }
  }
}

/** The keys a walker is moved with, by what they do. */
export interface Held {
  forward: boolean;
  back: boolean;
  left: boolean;
  right: boolean;
}

/** Walk directions for the physical ESDF and arrow keys, by `KeyboardEvent.code`. */
const KEYS: Record<string, keyof Held> = {
  KeyE: "forward",
  ArrowUp: "forward",
  KeyD: "back",
  ArrowDown: "back",
  KeyS: "left",
  ArrowLeft: "left",
  KeyF: "right",
  ArrowRight: "right",
};

/**
 * Notes a key `code` going down or up in `held`, and returns whether the walk takes the key, so
 * that nothing else should. A key goes down only in a walk, and not while a field for typing has
 * the focus, which keeps its keys; a menu with the focus does not, so the arrow keys move the
 * walker rather than choosing another view or building. A key goes up wherever it is, so that no
 * key stays held after the view changes.
 */
export function press(
  held: Held,
  code: string,
  down: boolean,
  walking: boolean,
  inField: boolean,
): boolean {
  const key = KEYS[code];
  if (key === undefined) return false;
  if (!down) held[key] = false;
  if (!walking || inField) return false;
  held[key] = down;
  return true;
}

/** Lets go of every key in `held`. */
export function letGo(held: Held) {
  for (const key of Object.keys(held) as (keyof Held)[]) held[key] = false;
}

/** The velocity in the world of a walker heading `heading` radians from +x of the plot, given keys held. */
export function wishOf(keys: Held, heading: number): Vector3 {
  const ahead = (keys.forward ? 1 : 0) - (keys.back ? 1 : 0);
  const aside = (keys.right ? 1 : 0) - (keys.left ? 1 : 0);
  if (ahead === 0 && aside === 0) return new Vector3();
  // In the plot's frame: ahead along the heading, and to the right a quarter-turn clockwise.
  const fx = Math.cos(heading);
  const fy = Math.sin(heading);
  const x = ahead * fx + aside * fy;
  const y = ahead * fy - aside * fx;
  const length = Math.hypot(x, y);
  return toWorld((x / length) * SPEED, (y / length) * SPEED, 0);
}
