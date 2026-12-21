/**
 * The report the server sends the page after each build, and what the page's findings panel shows
 * for it. The server and the page share this module, so it imports only types.
 */

import type { Piece, scene } from "precinct";

/** Static sites store the whole model and its individual buildings beside the catalogue. */
export function modelFilename(id: string, subject: string) {
  return subject ? `${id}.${subject}.glb` : `${id}.glb`;
}

/** What the server knows of the file it serves after its latest build. */
export interface Report {
  /** The name of the file served, a building file or a scene file, without its folder. */
  file: string;
  title?: string;
  /** Whether the building file as it stands built. */
  built: boolean;
  /**
   * The identifier of the model the server holds, which is the latest that built, or null when
   * none has. Each build that succeeds makes a new identifier, and the page fetches the model
   * from `/model.glb?id=<identifier>`.
   */
  model: string | null;
  /** The record of pieces of the model the server holds. */
  pieces: Piece[];
  /** The subjects of the model the server holds: the whole precinct first, then each building. */
  subjects: Subject[] | null;
  /**
   * The findings of the file as it stands, one line each: the validator's findings, what the
   * layout does not build, the kinds the look does not have, or why the file could not be read or
   * built. A scene's findings follow its building's, each after the scene file's name.
   */
  findings: string[];
  /** The scene served, where the file is a scene file, as it last read. */
  scene?: SceneReport;
}

/** All the building files available to the page after a rebuild. */
export interface ViewerReport {
  files: FileReport[];
  initialFile: string | null;
  initialScene: string | null;
  fallback?: Report;
}

export interface FileReport {
  key: string;
  report: Report;
  scenes: (SceneReport & { key: string })[];
}

/** A scene's figures and cameras, placed in the model the server holds. */
export interface SceneReport {
  id: string;
  /** The scene's name, or its identifier where it has none. */
  label: string;
  figures: scene.Figure[];
  cameras: scene.Camera[];
  /** The time of day in local solar time, `HH:MM`, where the scene states one. */
  time?: string;
  /** The subjects of the scene's three-quarters cameras of spaces. */
  spaces: Subject[];
}

/**
 * The whole precinct, or one building with its wings, and what the page needs to cut it and hide
 * its walls. The page fetches the subject's model from `/model.glb?id=<model>&subject=<id>`.
 */
export interface Subject {
  /** A single storey cut out of solid masonry needs a cut even without a higher level. */
  cavity?: boolean;
  /** The building's identifier, or the space's, or null for the whole precinct. */
  id: string | null;
  label: string;
  /** The angle of the subject's +x axis in the plot's frame, in degrees. */
  rotation: number;
  /** The levels a cut may be made above, lowest first. */
  levels: Level[];
  /** The finished floors on which the subject's space names can be drawn. */
  spaceLabels: SpaceLabel[];
  /** The walls a three-quarters view may hide. */
  edges: HideableEdge[];
  /** The entrances a walk starts at: the building's and its wings', or the precinct's. */
  entrances: Entrance[];
  /**
   * For each space with a ceiling, the height in the plot's z of the top of the floor slab over
   * it, where a floor lies over it, or of its ceiling, where none does. A cut at or below that
   * height removes the ceiling with its slab.
   */
  slabTops: Record<string, number>;
  /**
   * Where the building could not be built alone, so that its model is the whole precinct's, the
   * building each feature of that model belongs to, or null for the plot. A wing's features
   * belong to its building. The page draws the features that belong to the subject.
   */
  owners?: Record<string, string | null>;
  /** The precinct's named heights, and the owner of each of its model's features. */
  precinct?: {
    levels: {
      name: string;
      heights: { owner: string | null; height: number }[];
    }[];
    owners: Record<string, string | null>;
  };
  /**
   * Where the building is built alone, the feature its plot's ground and earth are recorded
   * under. They are drawn, closing the shell beneath the building, but the subject's bounds are
   * the building's own.
   */
  plot?: string;
  /** Where the subject is a space, drawn alone from a building's model or the precinct's. */
  space?: SpaceSubject;
}

export interface SpaceLabel {
  id: string;
  text: string;
  owner: string | null;
  /** The height of the space's declared level in the plot's frame. */
  level: number;
  /** Total finished floor area in square metres. */
  area: number;
  /** Candidate anchors in preference order, on the space's floor or the shared ground. */
  anchors: {
    at: [number, number, number];
    onGround: boolean;
    feature: string;
    clearance: number;
  }[];
}

/** What a space drawn alone needs beyond what every subject has. */
export interface SpaceSubject {
  /** The building that holds the space, or null for the plot. */
  building: string | null;
  /** The key of the model the space is drawn from. */
  model: string;
  /** The features the subject draws. Of the space's own pieces, its ceiling is not drawn. */
  features: string[];
}

/** An entrance, where a walk starts in front of it, looking in. */
export interface Entrance {
  /** The opening's identifier. */
  opening: string;
  /** The centre of the hole at its sill, in the plot's frame. */
  at: [number, number, number];
  /** The unit direction in plan, in the plot's frame, out through the entrance's front. */
  out: [number, number];
}

export interface Level {
  /** The identifier of the holder, or an empty string for a precinct level. */
  holder: string;
  name: string;
  label: string;
  /** The level's height in the plot's z. */
  height: number;
}

/**
 * The stretch of a wall on the edge of a roofed space, with what stands on it, which a
 * three-quarters view hides when the camera is on its outer side.
 */
export interface HideableEdge {
  /** The features whose pieces stand on the stretch: its wall, and the openings and such on it. */
  features: string[];
  /** The unit normal in plan, in the plot's frame, pointing away from the roofed space. */
  normal: [number, number];
  /** The building the roofed space belongs to, or null for the plot. */
  owner: string | null;
  /**
   * The building the roofed space on the far side belongs to, or null for the plot. Absent where
   * no roofed space lies on the far side.
   */
  far?: string | null;
  /**
   * The region in plan, in the plot's frame and anticlockwise, that a straight stretch's wall
   * stands in through the band's heights, with the corners where other walls turn away from it.
   * Whatever else of the walls lies within it, between `base` and `top`, is not drawn while the
   * stretch is hidden. Absent for a curved stretch.
   */
  region?: [number, number][];
  /** The height in the plot's z from which the region stands, where it has one. */
  base?: number;
  /** The height in the plot's z to which the region stands, absent where nothing limits it. */
  top?: number;
}

/** What the findings panel shows. */
export interface Panel {
  title: string;
  /** A note under the title, or an empty string. */
  note: string;
  lines: string[];
}

/**
 * The findings panel for a report, or for no report yet, given whether the page is connected and
 * the identifier of the latest model it failed to load, if any.
 */
export function panelFor(
  report: Report | undefined,
  connected: boolean,
  failedModel: string | null = null,
): Panel {
  if (!connected) {
    return { title: "Reconnecting…", note: "", lines: report?.findings ?? [] };
  }
  if (report === undefined) return { title: "Loading…", note: "", lines: [] };
  const { built, model, findings } = report;
  if (!built) {
    return {
      title: "Build failed",
      note: model === null ? "" : "Showing the last successful build.",
      lines: findings,
    };
  }
  if (model !== null && model === failedModel) {
    return { title: "Failed to load model", note: "", lines: findings };
  }
  if (findings.length === 0) {
    return { title: "No findings", note: "", lines: [] };
  }
  return { title: `Findings (${findings.length})`, note: "", lines: findings };
}
