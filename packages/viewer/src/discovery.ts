/** Finds the building and scene files served by the viewer. */

import { readdirSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { formatFinding, parseScene, type SceneFile } from "precinct";

export const isScene = (path: string) => /\.scene\.json$/i.test(path);
export const isBuilding = (path: string) => /\.building\.json$/i.test(path);
export const isFolder = (path: string) =>
  statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;

/** The text of a file, or, where it cannot be read, the reason in brackets if there is one. */
export type Source = { text: string } | { reason: string };

export async function readSource(path: string): Promise<Source> {
  try {
    return { text: await Bun.file(path).text() };
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    return { reason: typeof code === "string" ? ` (${code})` : "" };
  }
}

export type ReadScene = {
  source: Source;
  file?: SceneFile;
  findings: string[];
};

export async function readScene(path: string): Promise<ReadScene> {
  const source = await readSource(path);
  if ("reason" in source)
    return {
      source,
      findings: [`Cannot read ${basename(path)}${source.reason}`],
    };
  const parsed = parseScene(source.text);
  return parsed.ok
    ? { source, file: parsed.file, findings: [] }
    : {
        source,
        findings: parsed.findings.map(
          (f) => `${basename(path)}: ${formatFinding(f)}`,
        ),
      };
}

export const pathKey = (path: string) =>
  process.platform === "win32" || process.platform === "darwin"
    ? path.toLowerCase()
    : path;

function entries(folder: string): string[] {
  try {
    return readdirSync(folder, { withFileTypes: true })
      .filter((entry) => entry.isFile() || entry.isSymbolicLink())
      .map((entry) => join(folder, entry.name))
      .sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

export interface SceneInput {
  path: string;
  read: ReadScene;
  file?: SceneFile;
}

export async function discover(
  paths: string[],
  folders: Set<string>,
  previousScenes: Map<string, SceneFile>,
  fixed: boolean,
) {
  const buildings = new Map<string, { path: string; scenes: SceneInput[] }>();
  const add = (path: string) => {
    const key = pathKey(path);
    if (!buildings.has(key)) buildings.set(key, { path, scenes: [] });
  };
  for (const path of paths) {
    if (isBuilding(path)) add(path);
  }
  for (const folder of folders) {
    for (const path of entries(folder).filter(isBuilding)) add(path);
  }

  const explicit = new Set(paths.filter(isScene).map(pathKey));
  const scenes = new Map<string, SceneInput>();
  const read = async (path: string) => {
    const key = pathKey(path);
    if (!scenes.has(key)) {
      const result = await readScene(path);
      scenes.set(key, {
        path,
        read: result,
        file: result.file ?? previousScenes.get(key),
      });
    }
    return scenes.get(key) as SceneInput;
  };
  const unresolved: SceneInput[] = [];
  const initial = paths.find(isScene);
  let initialBuilding: string | undefined;
  for (const path of paths.filter(isScene)) {
    const input = await read(path);
    if (input.file === undefined) {
      unresolved.push(input);
      continue;
    }
    const building = join(dirname(path), input.file.building);
    add(building);
    if (path === initial) initialBuilding = pathKey(building);
  }
  const scanned = new Set(folders);
  if (!fixed) {
    for (const { path } of buildings.values()) scanned.add(dirname(path));
    for (const folder of scanned) {
      for (const path of entries(folder).filter(isScene)) await read(path);
    }
  }
  previousScenes.clear();
  for (const [key, input] of scenes) {
    if (input.file === undefined) continue;
    const target = join(dirname(input.path), input.file.building);
    if (
      !explicit.has(key) &&
      pathKey(dirname(target)) !== pathKey(dirname(input.path))
    )
      continue;
    const building = buildings.get(pathKey(target));
    if (building === undefined) continue;
    building.scenes.push(input);
    previousScenes.set(key, input.file);
  }
  return {
    buildings,
    /** Every scene file that was read, whether or not its building is served. */
    scenes: [...scenes.values()],
    initial,
    initialBuilding,
    unresolved,
    scanned,
  };
}
