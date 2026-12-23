/**
 * The page's views of a subject, without a browser or Three.js: which levels a cut is made above,
 * where its plane lies, which pieces it removes whole, and which walls a three-quarters view hides.
 * See "Cameras" in `docs/specs/scene.md`.
 */

import type { HideableEdge, Level, Subject } from "../report.ts";
import type { Region } from "./clip.ts";

/**
 * A view the page draws. `free` looks at the subject from any side in perspective. A scene's `free`
 * camera is drawn as `saved-free`, and its `whole` camera as `saved-whole`, in parallel projection
 * from above.
 */
export type View =
  | "free"
  | "saved-whole"
  | "saved-free"
  | "three-quarters"
  | "floor-plan"
  | "walk";

/** The view whose button stands for a view: Free, for each view from outside. */
export function buttonOf(view: View): View {
  return view === "saved-whole" || view === "saved-free" ? "free" : view;
}

/** How a view is set up: the view, its subject, and the level and height of its cut. */
export interface Choice {
  view: View;
  /** The building or space shown, or null for the whole precinct. */
  subject: string | null;
  /** The key of the level the cut is made above, or null for no cut. */
  level: string | null;
  /** The height of the cut above the level, or null for the view's default. */
  cut: number | null;
}

/** A floor plan's plane, without `cut`: this far above its level. */
export const FLOOR_PLAN_CUT = 1.2;

/** How close two heights may lie and count as one, in metres: the resolution of the formats. */
const TOLERANCE = 0.001;

/** Draws the cut plane just below coincident surfaces despite rounding, in metres. */
export const CUT_CLEARANCE = 0.002;

/** The key a level is chosen by, unique within its subject. */
export function levelKey(level: Pick<Level, "holder" | "name">): string {
  return `${level.holder}/${level.name}`;
}

/**
 * The level the page chooses for a subject until one is chosen: the lowest at or above the
 * plot's zero, which is the lowest storey above ground, or the lowest where none is.
 */
export function defaultLevel(subject: Subject): Level | undefined {
  return (
    subject.levels.find((level) => level.height >= -TOLERANCE) ??
    subject.levels[0]
  );
}

/** The lowest level higher than this one, among the subject's. */
export function nextLevel(subject: Subject, level: Level): Level | undefined {
  return subject.levels.find((l) => l.height > level.height + TOLERANCE);
}

/**
 * The height of the cut above its level where none is chosen: 1.2 in a floor plan, and in a
 * three-quarters view up to the next level. A single storey inside solid masonry uses the floor plan cut.
 */
export function defaultCut(
  view: View,
  subject: Subject,
  level: Level,
): number | undefined {
  if (view === "floor-plan") return FLOOR_PLAN_CUT;
  if (view !== "three-quarters") return undefined;
  const next = nextLevel(subject, level);
  if (next) return next.height - level.height;
  return subject.cavity ? FLOOR_PLAN_CUT : undefined;
}

/** The height of a view's plane in the plot's z, or undefined where the view is not cut. */
export function planeOf(choice: Choice, subject: Subject): number | undefined {
  if (choice.view !== "floor-plan" && choice.view !== "three-quarters") {
    return undefined;
  }
  if (choice.level === null) return undefined;
  const level = subject.levels.find((l) => levelKey(l) === choice.level);
  if (level === undefined) return undefined;
  const cut = choice.cut ?? defaultCut(choice.view, subject, level);
  return cut === undefined ? undefined : level.height + cut;
}

interface StoreyCut {
  height: number | undefined;
  base: number | undefined;
}

/** The plane and labelled storey for each owner. */
export function storeysOf(choice: Choice, subject: Subject) {
  const { precinct } = subject;
  const selected = subject.levels.find(
    (level) => levelKey(level) === choice.level,
  );
  if (
    precinct === undefined ||
    selected === undefined ||
    (choice.view !== "floor-plan" && choice.view !== "three-quarters")
  ) {
    const height = planeOf(choice, subject);
    return (_owner: string | null): StoreyCut => ({
      height,
      base: selected?.height,
    });
  }
  const exact = precinct.levels.find((level) => level.name === selected.name);
  const bands = new Map<string | null, StoreyCut>();
  const fallbacks = new Map<string | null, number>();
  const own = new Map<string | null, number[]>();
  for (const level of precinct.levels) {
    for (const { owner, height } of level.heights) {
      const levels = own.get(owner) ?? [];
      levels.push(height);
      own.set(owner, levels);
    }
  }
  for (const [owner, levels] of own) {
    levels.sort((a, b) => a - b);
    // Without a name match, use the highest local level at or below the selected height.
    const base =
      exact?.heights.find((entry) => entry.owner === owner)?.height ??
      levels.findLast((height) => height <= selected.height);
    if (base === undefined) {
      const lowest = levels[0];
      if (lowest !== undefined) fallbacks.set(owner, lowest);
      continue;
    }
    const next = levels.find((height) => height > base + TOLERANCE);
    const offset =
      choice.cut ?? (choice.view === "floor-plan" ? FLOOR_PLAN_CUT : undefined);
    bands.set(owner, {
      base,
      height: offset === undefined ? next : base + offset,
    });
  }
  const plotBand = bands.get(null);
  let plot =
    plotBand === undefined ? planeOf(choice, subject) : plotBand.height;
  // Ground and earth cover building footprints and share the lowest applicable plane.
  for (const { height } of bands.values()) {
    if (height !== undefined && (plot === undefined || height < plot))
      plot = height;
  }
  bands.set(null, { height: plot, base: plotBand?.base });
  return (owner: string | null): StoreyCut =>
    bands.get(owner) ?? { height: plot, base: fallbacks.get(owner) };
}

/** The height of each owner's plane, or undefined where uncut. */
export function cutsOf(choice: Choice, subject: Subject) {
  const storey = storeysOf(choice, subject);
  return Object.assign((owner: string | null) => storey(owner).height, {
    storey,
  });
}

export type FloorSupport = (
  anchor: Omit<Subject["spaceLabels"][number]["anchors"][number], "clearance">,
) => boolean;

/** Anchors on the selected local storey whose supporting floor remains in the cut. */
export function labelsFor(
  choice: Choice,
  subject: Subject,
  supports: FloorSupport,
  storey = storeysOf(choice, subject),
) {
  if (choice.view !== "floor-plan" && choice.view !== "three-quarters")
    return [];
  return subject.spaceLabels.flatMap(
    ({ id, text, owner, level: floorLevel, area, anchors }) => {
      const { base } = storey(owner);
      if (
        subject.space === undefined &&
        (base === undefined || Math.abs(base - floorLevel) > TOLERANCE)
      )
        return [];
      const anchor = anchors.find(supports);
      return anchor === undefined
        ? []
        : [{ id, text, area, at: anchor.at, clearance: anchor.clearance }];
    },
  );
}

/**
 * A choice kept to what the subjects offer. Until a subject has been chosen, and where the one
 * chosen is gone, the subject is the whole precinct. A space is the subject only of a
 * three-quarters view; in another, the subject is the building that holds it. Where the level
 * chosen is gone, it is the subject's default; a three-quarters view may also be left without a
 * level.
 */
export function settle(
  choice: Choice,
  subjects: readonly Subject[],
  chosen: boolean,
): Choice {
  let settled = choice;
  if (!chosen || !subjects.some((s) => s.id === settled.subject)) {
    settled = {
      ...settled,
      subject: null,
      level: null,
      cut: null,
    };
    chosen = false;
  }
  const space = subjects.find((s) => s.id === settled.subject)?.space;
  if (space !== undefined && settled.view !== "three-quarters") {
    settled = { ...settled, subject: space.building, level: null, cut: null };
  }
  const subject = subjects.find((s) => s.id === settled.subject);
  if (subject === undefined) return settled;
  const level = subject.levels.find((l) => levelKey(l) === settled.level);
  const none = settled.level === null && settled.view === "three-quarters";
  if (level === undefined && (!none || !chosen)) {
    const first = defaultLevel(subject);
    settled = {
      ...settled,
      level: first === undefined ? null : levelKey(first),
      cut: null,
    };
  }
  return settled;
}

/**
 * The key of the model the server holds for a subject: the building's identifier, or an empty
 * string for the whole precinct, whose model also serves a building that does not build alone.
 * A space is drawn from the model of the building that holds it, or the precinct's.
 */
export function modelKey(subject: Subject): string {
  if (subject.space !== undefined) return subject.space.model;
  return subject.owners === undefined ? (subject.id ?? "") : "";
}

/**
 * Whether a subject's model draws a piece of a feature: in a precinct's model, only its own, and
 * for a space, only the features it draws.
 */
export function drawsFeature(subject: Subject, feature: string): boolean {
  if (subject.space !== undefined) {
    return subject.space.features.includes(feature);
  }
  if (subject.owners === undefined) return true;
  return inSubject(subject.owners[feature] ?? null, subject.id);
}

/** Whether a subject draws a piece: one of a feature it draws, other than a space's own ceiling. */
export function drawsPiece(
  subject: Subject,
  piece: { feature: string; part: string; owner?: string | null },
): boolean {
  if (subject.space !== undefined && piece.feature === subject.id) {
    return piece.part !== "ceiling";
  }
  if (subject.owners !== undefined && piece.owner !== undefined)
    return inSubject(piece.owner, subject.id);
  return drawsFeature(subject, piece.feature);
}

/** The parts a cut removes whole where they reach its plane: ceilings, floors, slabs and roofs. */
const WHOLE = new Set([
  "floor",
  "area",
  "riser",
  "ceiling",
  "slab",
  "cut",
  "cap",
  "roof",
]);

/**
 * Whether a cut at `plane` removes a piece whole: a ceiling, a floor slab or a roof that reaches
 * the plane or lies above it. A ceiling reaches as high as the slab over it. Anything else that
 * stands through the plane is cut off at it, and is not removed.
 */
export function removedByCut(
  piece: { feature: string; part: string },
  top: number,
  plane: number,
  slabTops: Readonly<Record<string, number>>,
): boolean {
  if (!WHOLE.has(piece.part)) return false;
  const reach =
    piece.part === "ceiling"
      ? Math.max(top, slabTops[piece.feature] ?? top)
      : top;
  return reach >= plane - TOLERANCE;
}

/** Whether a subject draws a piece of a feature belonging to `owner`. */
export function inSubject(owner: string | null, subject: string | null) {
  return subject === null || owner === subject;
}

/** What a three-quarters view hides. */
export interface Hidden {
  /** The features standing on the hidden stretches. */
  features: Set<string>;
  /** The regions of the hidden straight stretches, in the plot's frame. */
  regions: Region[];
}

/**
 * What a three-quarters view of a subject hides, given the direction in plan, in the plot's frame,
 * from the subject back towards the camera. A stretch is hidden when it is on the edge of a roofed
 * space of the subject with no roofed space of the subject on its far side, and its outward normal
 * and that direction are less than 90 degrees apart. With per-owner cuts, only the part below
 * the facing space's cut and above any cut through the space on the far side is hidden.
 */
export function hiddenBy(
  edges: readonly HideableEdge[],
  subject: string | null,
  back: readonly [number, number],
  planeOfOwner?: (owner: string | null) => number | undefined,
): Hidden {
  const hidden: Hidden = { features: new Set(), regions: [] };
  for (const edge of edges) {
    if (!inSubject(edge.owner, subject)) continue;
    const along = edge.normal[0] * back[0] + edge.normal[1] * back[1];
    if (along <= 1e-9) continue;
    const { region } = edge;
    let base = edge.base;
    let top = edge.top;
    const near = planeOfOwner?.(edge.owner);
    if (near !== undefined) top = Math.min(top ?? Infinity, near);
    if (edge.far !== undefined && inSubject(edge.far, subject)) {
      const far = planeOfOwner?.(edge.far);
      if (far === undefined) continue;
      base = Math.max(base ?? -Infinity, far);
    }
    if ((top ?? Infinity) <= (base ?? -Infinity) + TOLERANCE) continue;
    const heights = {
      ...(base === undefined ? {} : { base }),
      ...(top === undefined ? {} : { top }),
    };
    if (planeOfOwner === undefined) {
      for (const feature of edge.features) hidden.features.add(feature);
    } else {
      hidden.regions.push({ plan: [], features: edge.features, ...heights });
    }
    if (region === undefined) continue;
    hidden.regions.push({ plan: region, ...heights });
  }
  return hidden;
}

/**
 * A hidden stretch's region cuts away faces of walls and masses. A party wall's
 * far face is left, since it closes the shell at the plot's edge, where the earth has no side.
 */
const WALL_PARTS = new Set(["wall", "reveal", "mass"]);

/** Whether a hidden stretch's region cuts away the faces of a piece within it. */
export function cutByRegions(piece: { part: string; kind?: string }): boolean {
  return piece.kind === undefined && WALL_PARTS.has(piece.part);
}
