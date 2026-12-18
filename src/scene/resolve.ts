/**
 * The check of a scene file against its building, which places its figures and cameras in the
 * plot's frame and z. See "Checking" in `docs/specs/scene.md`.
 */

import { deriveBodies } from "../bodies/derive.ts";
import type { ClearInterior } from "../bodies/types.ts";
import type { Finding } from "../findings.ts";
import type { Height, Id } from "../format/building.ts";
import type * as File from "../format/scene.ts";
import { pointOut } from "../model/frames.ts";
import { pointer } from "../model/pointer.ts";
import {
  allHolders,
  holderById,
  holderOf,
  precinctLevels,
} from "../model/queries.ts";
import { distanceTo, placePoint } from "../model/region.ts";
import { centroid, signedArea } from "../model/shape.ts";
import { TOLERANCE } from "../model/tolerance.ts";
import type {
  Building,
  BuildingModel,
  Holder,
  Level,
  Space,
  Wing,
} from "../model/types.ts";
import type { Point } from "../model/vector.ts";
import { highest, lowest } from "../walls/profiles.ts";
import { highestAt, type RoofSurface, roofSurfaces } from "../walls/roofs.ts";
import type {
  Camera,
  CutLevel,
  FloorPlanCamera,
  Figure,
  Position,
  Scene,
  ThreeQuartersCamera,
} from "./types.ts";

/** A scene checked against its building, with the figures and cameras that could be placed. */
export interface SceneResult {
  /** Whether the scene has no errors. */
  ok: boolean;
  scene: Scene;
  findings: Finding[];
}

/** The defaults of scene.md. */
const FIGURE_HEIGHT = 1.7;
const EYE_HEIGHT = 1.6;
const FOV = 50;

/**
 * Checks a scene file that matches its schema against the model of its building file, and places
 * its figures and cameras. `building` is the model, or, where the building file cannot be read or
 * has errors, why: the scene then has that one finding, and no figure or camera is placed.
 */
export function resolveScene(
  file: File.SceneFile,
  building: BuildingModel | string,
): SceneResult {
  const scene: Scene = {
    id: file.id,
    ...(file.name === undefined ? {} : { name: file.name }),
    figures: [],
    cameras: [],
    ...(file.light?.time === undefined ? {} : { time: file.light.time }),
  };
  if (typeof building === "string") {
    const finding: Finding = {
      category: "consistency",
      message: building,
      path: "/building",
    };
    return { ok: false, scene, findings: [finding] };
  }
  const placer = new Placer(building);
  const findings = placer.findings;
  checkIdentifiers(file, findings);
  checkResolution(file, findings);
  for (const [id, figure] of Object.entries(file.figures ?? {})) {
    const placed = placer.figure(id, figure, pointer("/figures", id));
    if (placed !== undefined) scene.figures.push(placed);
  }
  for (const [id, camera] of Object.entries(file.cameras ?? {})) {
    const placed = placer.camera(id, camera, pointer("/cameras", id));
    if (placed !== undefined) scene.cameras.push(placed);
  }
  return { ok: findings.length === 0, scene, findings };
}

/** The finding of a scene whose building file cannot be read. */
export function unreadBuilding(path: string): string {
  return `cannot read the building file "${path}"`;
}

/** The finding of a scene whose building file has errors. */
export function faultyBuilding(path: string): string {
  return `the building file "${path}" has errors`;
}

/**
 * An identifier used twice in the file: the scene's, a figure's or a camera's. JSON keeps one
 * member of each name in an object, so a figure or camera can repeat only another's identifier.
 */
function checkIdentifiers(file: File.SceneFile, findings: Finding[]) {
  const seen = new Map<Id, string>([[file.id, "/id"]]);
  const members = [
    ["/figures", file.figures ?? {}],
    ["/cameras", file.cameras ?? {}],
  ] as const;
  for (const [base, entries] of members) {
    for (const id of Object.keys(entries)) {
      const path = pointer(base, id);
      const earlier = seen.get(id);
      if (earlier !== undefined) {
        findings.push({
          category: "consistency",
          message: `identifier "${id}" is already used at ${earlier}`,
          feature: id,
          path,
        });
      } else {
        seen.set(id, path);
      }
    }
  }
}

/** Members whose numbers are angles in degrees, and those that are counts. */
const ANGLES = new Set(["facing", "pitch", "fov"]);
const COUNTS = new Set(["version"]);

/** Reports each number finer than its resolution: a millimetre, or a thousandth of a degree. */
function checkResolution(file: File.SceneFile, findings: Finding[]) {
  const visit = (value: unknown, path: string, key: string, id?: Id) => {
    if (typeof value === "number") {
      if (COUNTS.has(key)) return;
      if (Math.abs(value * 1000 - Math.round(value * 1000)) < 1e-6) return;
      findings.push({
        category: "consistency",
        message: ANGLES.has(key)
          ? "must be a whole number of thousandths of a degree"
          : "must be a whole number of millimetres",
        ...(id === undefined ? {} : { feature: id }),
        path,
      });
      return;
    }
    if (typeof value !== "object" || value === null) return;
    for (const [k, item] of Object.entries(value)) {
      const here = pointer(path, k);
      if (path === "" && (k === "figures" || k === "cameras")) {
        for (const [child, entry] of Object.entries(item as object)) {
          visit(entry, pointer(here, child), child, child);
        }
        continue;
      }
      // A position's coordinates and a height's offset are lengths, whatever holds them.
      visit(item, here, Array.isArray(value) ? key : k, id);
    }
  };
  visit(file, "", "");
}

/** Where a place puts a thing, and the frame its directions are written in. */
interface Placed {
  foot: Position;
  holder: Holder;
}

/** Places figures and cameras in a building model, noting what it cannot place. */
class Placer {
  readonly findings: Finding[] = [];
  readonly #model: BuildingModel;
  #derived?: ReturnType<typeof deriveBodies>;
  #roofs?: RoofSurface[];

  constructor(model: BuildingModel) {
    this.#model = model;
  }

  /** The clear interiors of the spaces and the bodies of the walls, worked out when first needed. */
  get #bodies() {
    this.#derived ??= deriveBodies(this.#model);
    return this.#derived;
  }

  #fail(id: Id, path: string, message: string): undefined {
    this.findings.push({ category: "consistency", message, feature: id, path });
    return undefined;
  }

  figure(id: Id, figure: File.Figure, path: string): Figure | undefined {
    const placed = this.#place(id, figure, path);
    if (placed === undefined) return undefined;
    const owner = buildingOf(placed.holder);
    return {
      id,
      label: figure.name ?? id,
      foot: placed.foot,
      height: figure.height ?? FIGURE_HEIGHT,
      facing: turned(figure.facing ?? 0, placed.holder),
      ...(owner === null ? {} : { owner }),
    };
  }

  camera(id: Id, camera: File.Camera, path: string): Camera | undefined {
    const label = camera.name ?? id;
    switch (camera.view) {
      case "eye": {
        const placed = this.#place(id, camera, path);
        if (placed === undefined) return undefined;
        return {
          id,
          label,
          view: "eye",
          foot: placed.foot,
          eyeHeight: camera.eyeHeight ?? EYE_HEIGHT,
          facing: turned(camera.facing ?? 0, placed.holder),
          pitch: camera.pitch ?? 0,
          fov: camera.fov ?? FOV,
        };
      }
      case "floor-plan":
        return this.#floorPlan(id, label, camera, path);
      case "three-quarters":
        return this.#threeQuarters(id, label, camera, path);
      case "whole": {
        const of = this.#building(id, camera.of, path);
        if (of === null) return undefined;
        return {
          id,
          label,
          view: "whole",
          of: of?.id ?? null,
          facing: turned(camera.facing ?? 45, of ?? this.#model.plot),
          pitch: camera.pitch ?? -30,
        };
      }
      case "free":
        return this.#free(id, label, camera, path);
    }
  }

  #floorPlan(
    id: Id,
    label: string,
    camera: File.FloorPlanCamera,
    path: string,
  ): FloorPlanCamera | undefined {
    const of = this.#building(id, camera.of, path);
    if (of === null) return undefined;
    const level = this.#cutLevel(id, of, camera.level, path);
    if (level === undefined) return undefined;
    return {
      id,
      label,
      view: "floor-plan",
      of: of?.id ?? null,
      level,
      ...(camera.cut === undefined ? {} : { cut: camera.cut }),
      facing: turned(camera.facing ?? 90, of ?? this.#model.plot),
    };
  }

  #threeQuarters(
    id: Id,
    label: string,
    camera: File.ThreeQuartersCamera,
    path: string,
  ): ThreeQuartersCamera | undefined {
    const facing = camera.facing ?? 45;
    const pitch = camera.pitch ?? -45;
    const entry =
      camera.of === undefined ? undefined : this.#model.features.get(camera.of);
    if (camera.of !== undefined && entry?.sort === "space") {
      if (camera.level !== undefined) {
        return this.#fail(
          id,
          pointer(path, "level"),
          `a three-quarters camera of space "${camera.of}" takes no level`,
        );
      }
      const holder = holderOf(this.#model, camera.of) as Holder;
      return {
        id,
        label,
        view: "three-quarters",
        of: buildingOf(holder),
        space: camera.of,
        facing: turned(facing, holder),
        pitch,
      };
    }
    const of = this.#building(id, camera.of, path, "building or space");
    if (of === null) return undefined;
    let level: CutLevel | undefined;
    if (camera.level !== undefined) {
      level = this.#cutLevel(id, of, camera.level, path);
      if (level === undefined) return undefined;
    }
    return {
      id,
      label,
      view: "three-quarters",
      of: of?.id ?? null,
      ...(level === undefined ? {} : { level }),
      ...(camera.cut === undefined ? {} : { cut: camera.cut }),
      facing: turned(facing, of ?? this.#model.plot),
      pitch,
    };
  }

  #free(id: Id, label: string, camera: File.FreeCamera, path: string) {
    const holder = this.#frame(id, camera.frame, path);
    if (holder === undefined) return undefined;
    const height = this.#height(
      id,
      holder,
      camera.height,
      pointer(path, "height"),
    );
    const targetHeight = this.#height(
      id,
      holder,
      camera.targetHeight,
      pointer(path, "targetHeight"),
    );
    if (height === undefined || targetHeight === undefined) return undefined;
    const [x, y] = pointOut(holder.frame, camera.position);
    const [tx, ty] = pointOut(holder.frame, camera.target);
    if (Math.hypot(tx - x, ty - y) <= TOLERANCE + 1e-9) {
      return this.#fail(
        id,
        pointer(path, "target"),
        "the camera's position and its target lie within 1 mm of each other in plan",
      );
    }
    return {
      id,
      label,
      view: "free" as const,
      position: [x, y, height] as Position,
      target: [tx, ty, targetHeight] as Position,
      fov: camera.fov ?? FOV,
    };
  }

  /**
   * The building `of` names, undefined where there is no `of`, or null after a finding where it
   * names no building.
   */
  #building(
    id: Id,
    of: Id | undefined,
    path: string,
    takes = "building",
  ): Building | undefined | null {
    if (of === undefined) return undefined;
    const building = this.#model.buildings.get(of);
    if (building !== undefined) return building;
    const entry = this.#model.features.get(of);
    this.#fail(
      id,
      pointer(path, "of"),
      entry === undefined
        ? `unknown ${takes} "${of}"`
        : `"${of}" is a ${entry.sort}, not a ${takes}`,
    );
    return null;
  }

  /** The level a cut is made above: of the building or its wings, or of the precinct. */
  #cutLevel(
    id: Id,
    of: Building | undefined,
    name: string,
    path: string,
  ): CutLevel | undefined {
    if (of === undefined) {
      const local = this.#model.plot.levels.get(name);
      const precinct = precinctLevels(this.#model);
      const level =
        precinct.find((level) => level.name === name) ??
        precinct.find((level) => level.name === local?.as);
      if (level !== undefined)
        return { holder: "", name: level.name, height: level.height };
    }
    const holders = of === undefined ? [] : [of, ...of.wings.values()];
    for (const holder of holders) {
      const level = holder.levels.get(name);
      if (level !== undefined) {
        return {
          holder: holder.id,
          name,
          height: level.height + holder.frame.datum,
        };
      }
    }
    const subject = of === undefined ? "the precinct" : `building "${of.id}"`;
    return this.#fail(
      id,
      pointer(path, "level"),
      `unknown level "${name}" of ${subject}`,
    );
  }

  /** The plot, building or wing a `frame` names: the plot where there is none. */
  #frame(id: Id, frame: Id | undefined, path: string): Holder | undefined {
    if (frame === undefined) return this.#model.plot;
    const holder = holderById(this.#model, frame);
    if (holder !== undefined && holder.sort !== "plot") return holder;
    return this.#fail(
      id,
      pointer(path, "frame"),
      `unknown building or wing "${frame}"`,
    );
  }

  /** A height written in a holder's frame, in the plot's z. */
  #height(
    id: Id,
    holder: Holder,
    height: Height,
    path: string,
  ): number | undefined {
    if (typeof height === "number") return height + holder.frame.datum;
    const name = typeof height === "string" ? height : height.level;
    const offset = typeof height === "string" ? 0 : (height.offset ?? 0);
    const level = this.#level(holder, name);
    if (level === undefined) {
      return this.#fail(
        id,
        typeof height === "string" ? path : pointer(path, "level"),
        `unknown level "${name}"`,
      );
    }
    return level.height + offset + holder.frame.datum;
  }

  /** A level named in a holder's frame: the holder's, or for a wing its building's. */
  #level(holder: Holder, name: string): Level | undefined {
    const own = holder.levels.get(name);
    if (own !== undefined || holder.sort !== "wing") return own;
    const building = holderById(this.#model, (holder as Wing).building);
    return building?.levels.get(name);
  }

  /** Places a figure or an eye camera. */
  #place(id: Id, place: File.Place, path: string): Placed | undefined {
    if ("in" in place && place.in !== undefined) {
      return this.#inSpace(id, place.in, place.position, place.base, path);
    }
    const { position, base } = place;
    const frame = "frame" in place ? place.frame : undefined;
    const holder = this.#frame(id, frame, path);
    if (holder === undefined || position === undefined) return undefined;
    const plan = pointOut(holder.frame, position);
    const plot = this.#model.plot;
    if (placePoint(plan, plot.outline.edges) === "outside") {
      return this.#fail(
        id,
        pointer(path, "position"),
        "the position lies outside the plot's outline",
      );
    }
    if (base !== undefined) {
      const z = this.#height(id, holder, base, pointer(path, "base"));
      return z === undefined ? undefined : { foot: [...plan, z], holder };
    }
    if (!this.#groundAt(plan)) {
      return this.#fail(
        id,
        pointer(path, "position"),
        "the ground has no surface at the position",
      );
    }
    return { foot: [...plan, this.#groundHeight(plan)], holder };
  }

  #inSpace(
    id: Id,
    spaceId: Id,
    position: Point | undefined,
    base: Height | undefined,
    path: string,
  ): Placed | undefined {
    const entry = this.#model.features.get(spaceId);
    const holder =
      entry?.sort === "space" ? holderOf(this.#model, spaceId) : undefined;
    const space = holder?.spaces.get(spaceId);
    if (holder === undefined || space === undefined) {
      return this.#fail(id, pointer(path, "in"), `unknown space "${spaceId}"`);
    }
    const local = position ?? centroid(space.outline.edges);
    const plan = pointOut(holder.frame, local);
    const interior = this.#interior(spaceId);
    const lowest = interior?.slices[0];
    if (
      lowest !== undefined &&
      placePoint(plan, lowest.outline) === "outside"
    ) {
      return this.#fail(
        id,
        pointer(path, position === undefined ? "in" : "position"),
        position === undefined
          ? `the centre of space "${spaceId}" lies outside its clear interior`
          : `the position lies outside the clear interior of space "${spaceId}"`,
      );
    }
    if (base === undefined) {
      return {
        foot: [...plan, floorAt(space, local) + holder.frame.datum],
        holder,
      };
    }
    const z = this.#height(id, holder, base, pointer(path, "base"));
    if (z === undefined) return undefined;
    const [bottom, top] = this.#extentAt({ space, holder }, plan);
    if (z < bottom - TOLERANCE || z > top + TOLERANCE) {
      return this.#fail(
        id,
        pointer(path, "base"),
        `the base lies outside the extent of space "${spaceId}"`,
      );
    }
    return { foot: [...plan, z], holder };
  }

  #interior(space: Id): ClearInterior | undefined {
    return this.#bodies.bodies.interiors.find((i) => i.space === space);
  }

  /** The spaces whose outlines hold a position in the plot's frame, on their edges or inside. */
  #spacesAt(plan: Point): Held[] {
    const held: Held[] = [];
    for (const holder of allHolders(this.#model)) {
      const local = toLocal(holder, plan);
      for (const space of holder.spaces.values()) {
        if (placePoint(local, space.outline.edges) !== "outside") {
          held.push({ space, holder });
        }
      }
    }
    return held;
  }

  /**
   * A space's extent at a position in the plot's frame, in the plot's z: from its floor there to
   * its top there. The top of a space open to its roofs is the highest roof surface above its
   * floor there and below the next floor above, or without limit where no roof lies there.
   */
  #extentAt({ space, holder }: Held, plan: Point): [number, number] {
    const datum = holder.frame.datum;
    const floor = floorAt(space, toLocal(holder, plan)) + datum;
    const { ceiling } = space;
    if (typeof ceiling === "object") return [floor, ceiling.top + datum];
    if (ceiling !== "roof") return [floor, Number.POSITIVE_INFINITY];
    let next = Number.POSITIVE_INFINITY;
    for (const other of this.#spacesAt(plan)) {
      const height = other.space.floor + other.holder.frame.datum;
      if (other.space !== space && height > floor + TOLERANCE) {
        next = Math.min(next, height);
      }
    }
    this.#roofs ??= roofSurfaces(this.#model);
    const roof = highestAt(this.#roofs, plan, next);
    return [
      floor,
      roof !== undefined && roof > floor ? roof : Number.POSITIVE_INFINITY,
    ];
  }

  /**
   * Whether the ground has a surface at a position in the plot's frame. It has none where a
   * building's wall or mass passes through it, within the extent of a building's space that has a
   * floor of its own or of the floor slab under that floor, and within a shaft that passes through
   * it (building.md, The plot).
   */
  #groundAt(plan: Point): boolean {
    const ground = this.#groundHeight(plan);
    const through = (base: number, top: number) =>
      base <= ground + TOLERANCE && top > ground + TOLERANCE;
    const at = this.#spacesAt(plan);
    for (const held of at) {
      if (held.holder.sort === "plot") continue;
      const [floor, top] = this.#extentAt(held, plan);
      // A space whose floor is the plot's floor beneath it, and states no surface, has no floor
      // of its own: the ground runs on under it.
      if (
        Math.abs(floor - ground) <= TOLERANCE &&
        held.space.surface === undefined
      ) {
        continue;
      }
      // The slab under the floor reaches down to the ceiling of a space beneath, or by the
      // default thickness of a floor where none lies beneath.
      let underside = floor - held.holder.defaults.floor;
      for (const below of at) {
        const { ceiling } = below.space;
        if (below.space === held.space || typeof ceiling !== "object") continue;
        const height = ceiling.top + below.holder.frame.datum;
        if (height <= floor + TOLERANCE)
          underside = Math.max(underside, height);
      }
      if (underside <= ground + TOLERANCE && top >= ground - TOLERANCE)
        return false;
    }
    for (const holder of allHolders(this.#model)) {
      const local = toLocal(holder, plan);
      const datum = holder.frame.datum;
      for (const mass of holder.masses.values()) {
        if (holder.sort === "plot") break;
        if (placePoint(local, mass.outline.edges) !== "inside") continue;
        if (through(mass.bottom + datum, mass.top + datum)) return false;
      }
      for (const shaft of holder.shafts.values()) {
        if (placePoint(local, shaft.outline.edges) !== "inside") continue;
        // A shaft that reaches the ground from below, as a well does, leaves it open.
        const base = shaft.from + datum;
        if (
          base <= ground + TOLERANCE &&
          shaft.to + datum >= ground - TOLERANCE
        ) {
          return false;
        }
      }
    }
    const { walls, bodies } = this.#bodies;
    for (const body of bodies.bodies) {
      const owner = body.derived
        ? holderOf(this.#model, body.name.split(":")[0] as Id)
        : holderOf(this.#model, body.name);
      if (owner === undefined || owner.sort === "plot") continue;
      const edge = walls.stretches[body.stretch]?.edge;
      if (edge === undefined) continue;
      if (distanceTo(edge, plan) >= body.thickness / 2 - TOLERANCE) continue;
      const top =
        body.top === undefined ? Number.POSITIVE_INFINITY : highest(body.top);
      if (through(lowest(body.base), top)) return false;
    }
    return true;
  }

  /** The height of the ground at a position in the plot's frame: a space of the plot's floor, or 0. */
  #groundHeight(plan: Point): number {
    const spaces = [...this.#model.plot.spaces.values()].filter(
      (space) => placePoint(plan, space.outline.edges) !== "outside",
    );
    return innermost(spaces, (s) => s.outline.edges)?.floor ?? 0;
  }
}

/** A space with the plot, building or wing that holds it. */
interface Held {
  space: Space;
  holder: Holder;
}

/** A position in the plot's frame in a holder's. */
function toLocal(holder: Holder, plan: Point): Point {
  const { origin, axis } = holder.frame;
  const dx = plan[0] - origin[0];
  const dy = plan[1] - origin[1];
  return [dx * axis[0] + dy * axis[1], -dx * axis[1] + dy * axis[0]];
}

/**
 * The floor of a space at a position in its holder's frame: of the innermost floor area the
 * position lies in, or of the space, in its holder's z.
 */
function floorAt(space: Space, local: Point): number {
  const areas = [...space.areas.values()].filter(
    (area) => placePoint(local, area.outline.edges) !== "outside",
  );
  return innermost(areas, (a) => a.outline.edges)?.floor ?? space.floor;
}

/** Of outlines that hold one point, the innermost: the one of least area. */
function innermost<T>(
  items: T[],
  edges: (item: T) => Parameters<typeof signedArea>[0],
): T | undefined {
  let best: T | undefined;
  let least = Number.POSITIVE_INFINITY;
  for (const item of items) {
    const area = Math.abs(signedArea(edges(item)));
    if (area < least) [best, least] = [item, area];
  }
  return best;
}

/** A direction written in a holder's frame, in degrees in the plot's. */
function turned(degrees: number, holder: Holder): number {
  return degrees + holder.frame.rotation;
}

/** The building a holder belongs to, or null for the plot. */
function buildingOf(holder: Holder): Id | null {
  if (holder.sort === "plot") return null;
  return holder.sort === "wing" ? (holder as Wing).building : holder.id;
}
