/**
 * The viewer's server. It serves a building file, or a scene file with the building file it names.
 * It builds the building file when it starts and again each time either file changes, checks the
 * scene against the building, and serves:
 *
 * - `/`, the page, which Bun bundles with Three.js when it is first asked for;
 * - `/events`, a stream of server-sent events, each a `report` event whose data is a `Report` as
 *   JSON, sent when a page connects and after each build;
 * - `/model.glb`, the model the server holds of a subject, as a binary glTF file: of the building
 *   `?subject=` names, built alone, or of the whole precinct without it. Asked for with `?id=`, it
 *   answers 404 unless that is the identifier of the model it holds, so that a page never pairs a
 *   model with another model's report.
 */

import { existsSync, type FSWatcher, realpathSync, watch } from "node:fs";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";
import {
  formatFinding,
  isError,
  type Look,
  type model as m,
  parseScene,
  type SceneFile,
  scene,
} from "precinct";
import { buildFile, type Outcome } from "./build.ts";
import page from "./page/index.html";
import type { Report, SceneReport, Subject } from "./report.ts";
import { ownerOf, spaceSubjectOf } from "./subjects.ts";

export interface ServeOptions {
  /** The address to listen on. The default is `localhost`. */
  host?: string;
  /** The port to listen on, or 0 for any free port. The default is 8080. */
  port?: number;
  /** The look the building is made with. The default is the plain look. */
  look?: Look;
  textureSize?: number;
  /** Where the server writes a line after each build. The default writes nowhere. */
  log?: (line: string) => void;
  /** Receives stills for a fixed build, without watching the input files. */
  stills?: (request: Request) => Response | Promise<Response>;
}

/** A running viewer. */
export interface Viewer {
  /** The address of the page. */
  readonly url: URL;
  /** The latest report. */
  readonly report: Report;
  /** Whether the building built and its scene has no errors. */
  readonly canRender: boolean;
  /**
   * Builds the files again now, and resolves when the build and its report are done. Once the viewer
   * is stopped, it builds nothing and resolves to the latest report.
   */
  rebuild(): Promise<Report>;
  /** Stops watching the files, ends each page's stream and stops the server. */
  stop(): Promise<void>;
}

/** How long the server waits after a change to the file before it builds, in milliseconds. */
const settle = 100;
/** How often the server sends a comment on each stream to keep it open, in milliseconds. */
const heartbeat = 15_000;

const encoder = new TextEncoder();

/**
 * Serves the viewer for a building file, or for a scene file and the building file it names,
 * building the building file again when either changes.
 */
export async function serve(
  file: string,
  options: ServeOptions = {},
): Promise<Viewer> {
  const path = resolve(file);
  const name = basename(path);
  const isScene = name.toLowerCase().endsWith(".scene.json");
  const cwd = process.cwd();
  const log = options.log ?? (() => {});
  const streams = new Set<ReadableStreamDefaultController<Uint8Array>>();
  let glbs = new Map<string, Uint8Array>();
  let report: Report = {
    file: name,
    built: false,
    model: null,
    pieces: [],
    subjects: null,
    findings: [],
  };
  /** The building file built: the file served, or the one its scene last named. */
  let building: string | undefined = isScene ? undefined : path;
  let canRender = false;

  const send = (chunk: string) => {
    const bytes = encoder.encode(chunk);
    // A stream leaves the set when its page cancels it and when the server stops. A stream that
    // closed some other way is dropped here, so that it cannot keep the other pages from the report.
    for (const stream of streams) {
      try {
        stream.enqueue(bytes);
      } catch {
        streams.delete(stream);
      }
    }
  };
  const event = (r: Report) => `event: report\ndata: ${JSON.stringify(r)}\n\n`;

  /**
   * Builds the building file once, keeping the last model that built when this build fails, and
   * checks the scene against it.
   */
  const buildOnce = async (): Promise<Report> => {
    canRender = false;
    const read = isScene
      ? await readScene(path, labelOf(path, cwd))
      : undefined;
    if (read?.file !== undefined) {
      building = join(dirname(path), read.file.building);
    }
    if (options.stills === undefined) watchFiles();
    if (building === undefined) {
      report = { ...report, built: false, findings: read?.findings ?? [] };
      for (const line of report.findings) log(`  ${line}`);
      send(event(report));
      return report;
    }
    const buildingName = basename(building);
    const outcome = await buildFile(building, {
      label: labelOf(building, cwd),
      look: options.look,
      textureSize: options.textureSize,
    });
    const checked =
      read?.file === undefined
        ? undefined
        : await checkScene(read.file, outcome, building, name);
    const sceneLines = [
      ...(read?.findings ?? []),
      ...(checked?.findings ?? []),
    ];
    if (outcome.built) {
      canRender = checked?.valid === true;
      glbs = outcome.glbs;
      report = {
        file: name,
        built: true,
        model: crypto.randomUUID(),
        pieces: outcome.pieces,
        subjects: outcome.subjects,
        findings: [...outcome.findings, ...sceneLines],
        // While the scene file cannot be read or parsed, the last scene that could is kept.
        ...(checked === undefined
          ? report.scene === undefined
            ? {}
            : { scene: report.scene }
          : { scene: checked.scene }),
      };
      const count = outcome.findings.length;
      log(
        count === 0
          ? `Built ${buildingName}`
          : `Built ${buildingName} with ${count} findings`,
      );
    } else {
      report = {
        ...report,
        built: false,
        findings: [...outcome.findings, ...sceneLines],
      };
      log(`Build failed for ${buildingName}:`);
      for (const line of outcome.findings) log(`  ${line}`);
    }
    if (isScene) {
      const count = sceneLines.length;
      log(
        count === 0
          ? `Checked ${name}`
          : `Checked ${name} with ${count} findings:`,
      );
      for (const line of sceneLines) log(`  ${line}`);
    }
    send(event(report));
    return report;
  };

  // Builds run one at a time. A request for a build while one runs is met by one more build after
  // it, so the last build always sees the files as they last changed.
  let running: Promise<Report> | undefined;
  let again: Promise<Report> | undefined;
  let stopped = false;
  const rebuild = (): Promise<Report> => {
    if (stopped) return Promise.resolve(report);
    if (running === undefined) {
      running = buildOnce().finally(() => {
        running = undefined;
      });
      return running;
    }
    again ??= running.then(() => {
      again = undefined;
      return rebuild();
    });
    return again;
  };

  // The files' folders are watched, not the files, since an editor may save a file by replacing it.
  // Where a file is a link, the folder of the file it points to is watched. Where a folder does not
  // exist, the nearest folder above it that does is watched for the next folder down, and so on as
  // each is made.
  let timer: Timer | undefined;
  const watchers = new Map<string, FSWatcher>();
  let wanted = new Map<string, Watched[]>();
  const watchFiles = () => {
    if (stopped) return;
    const folders = new Map<string, Watched[]>();
    const add = (
      folder: string,
      name: string,
      isFolder?: { existed: boolean },
    ) =>
      folders.set(folder, [
        ...(folders.get(folder) ?? []),
        { name, ...(isFolder === undefined ? {} : { isFolder }) },
      ]);
    for (const file of [path, building]) {
      if (file === undefined) continue;
      const real = existsSync(file) ? realpathSync.native(file) : file;
      let child = real;
      let folder = dirname(child);
      while (!existsSync(folder) && dirname(folder) !== folder) {
        child = folder;
        folder = dirname(folder);
      }
      // Where the file's folder does not exist, the nearest folder above it is watched for the
      // next folder down.
      add(
        folder,
        basename(child),
        child === real ? undefined : { existed: false },
      );
    }
    // Each folder's parent is watched for the folder's name too, since a watcher follows its folder
    // when it is renamed, and says nothing of the rename.
    for (const folder of [...folders.keys()]) {
      const parent = dirname(folder);
      if (parent !== folder) add(parent, basename(folder), { existed: true });
    }
    wanted = folders;
    for (const [folder, watcher] of watchers) {
      if (folders.has(folder)) continue;
      watcher.close();
      watchers.delete(folder);
    }
    for (const folder of folders.keys()) {
      if (watchers.has(folder) || !existsSync(folder)) continue;
      const watcher = watch(folder, (_, changed) => {
        // A folder is watched for being made, or removed or renamed away: for whether it exists,
        // and not for changes within it, which some systems also report against its name.
        const names = wanted.get(folder) ?? [];
        const matches = names.some(
          (n) =>
            changed !== null &&
            sameName(basename(changed), n.name) &&
            (!n.isFolder ||
              existsSync(join(folder, n.name)) !== n.isFolder.existed),
        );
        if (changed !== null && !matches) return;
        clearTimeout(timer);
        timer = setTimeout(() => void rebuild(), settle);
      });
      watchers.set(folder, watcher);
    }
  };

  await rebuild();

  const server = Bun.serve({
    hostname: options.host ?? "localhost",
    port: options.port ?? 8080,
    development: false,
    routes: {
      "/": page,
      "/events": (request, server) => {
        server.timeout(request, 0);
        let controller: ReadableStreamDefaultController<Uint8Array>;
        const body = new ReadableStream<Uint8Array>({
          start(c) {
            controller = c;
            streams.add(c);
            c.enqueue(encoder.encode(event(report)));
          },
          cancel() {
            streams.delete(controller);
          },
        });
        return new Response(body, {
          headers: {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-store",
          },
        });
      },
      "/model.glb": (request) => {
        const query = new URL(request.url).searchParams;
        const id = query.get("id");
        const glb = glbs.get(query.get("subject") ?? "");
        if (glb === undefined || (id !== null && id !== report.model)) {
          return new Response("Not found", { status: 404 });
        }
        return new Response(glb as Uint8Array<ArrayBuffer>, {
          headers: {
            "Content-Type": "model/gltf-binary",
            "Cache-Control": "no-store",
          },
        });
      },
    },
    fetch(request) {
      if (
        options.stills !== undefined &&
        request.method === "POST" &&
        new URL(request.url).pathname === "/stills"
      ) {
        return options.stills(request);
      }
      return new Response("Not found", { status: 404 });
    },
  });

  const beat = setInterval(() => send(": keep-alive\n\n"), heartbeat);

  return {
    url: server.url,
    get report() {
      return report;
    },
    get canRender() {
      return canRender;
    },
    rebuild,
    async stop() {
      stopped = true;
      for (const watcher of watchers.values()) watcher.close();
      watchers.clear();
      clearTimeout(timer);
      clearInterval(beat);
      for (const stream of streams) stream.close();
      streams.clear();
      await Promise.all([running, again]);
      await server.stop(true);
    },
  };
}

/**
 * How the page names the file: by its path from the working folder where it lies within it, and
 * otherwise by its name alone, so that the page is never sent a full path.
 */
export function labelOf(path: string, cwd: string): string {
  const fromCwd = relative(cwd, path);
  if (fromCwd === "" || fromCwd.startsWith("..") || isAbsolute(fromCwd)) {
    return basename(path);
  }
  return fromCwd.replaceAll("\\", "/");
}

/**
 * Whether two file names name the same file. On Windows and macOS file names are compared without
 * regard to case, as their file systems do by default, since the name given may differ in case
 * from the file on disk, which may not exist yet when the server starts.
 */
export function sameName(
  a: string,
  b: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform === "win32" || platform === "darwin") {
    return a.toLowerCase() === b.toLowerCase();
  }
  return a === b;
}

/** A name a folder is watched for: a file's, or a folder's within it. */
interface Watched {
  name: string;
  /** For a folder, whether it existed when the watch began. */
  isFolder?: { existed: boolean };
}

/** A scene file as it was read: the file, where it matches its schema, and its findings. */
interface ReadScene {
  file?: SceneFile;
  findings: string[];
}

/** Reads and parses a scene file, never throwing. Its findings are given after its name. */
async function readScene(path: string, label: string): Promise<ReadScene> {
  const name = basename(path);
  let text: string;
  try {
    text = await Bun.file(path).text();
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    return {
      findings: [
        `Cannot read ${label}${typeof code === "string" ? ` (${code})` : ""}`,
      ],
    };
  }
  const parsed = parseScene(text);
  if (!parsed.ok) {
    return {
      findings: parsed.findings.map((f) => `${name}: ${formatFinding(f)}`),
    };
  }
  return { file: parsed.file, findings: [] };
}

/**
 * Checks a scene against the building model of a build, or where the building did not build, notes
 * that its building file cannot be read or has errors. Its findings are given after its name.
 */
async function checkScene(
  file: SceneFile,
  outcome: Outcome,
  building: string,
  name: string,
): Promise<{ scene?: SceneReport; findings: string[]; valid?: boolean }> {
  let model: m.BuildingModel | string;
  if (outcome.built) model = outcome.model;
  else if (outcome.model !== undefined) model = outcome.model;
  else if (await Bun.file(building).exists())
    model = scene.faultyBuilding(file.building);
  else model = scene.unreadBuilding(file.building);
  const result = scene.resolveScene(file, model);
  const findings = result.findings.map((f) => `${name}: ${formatFinding(f)}`);
  if (!outcome.built) return { findings };
  const spaces: Subject[] = [];
  for (const camera of result.scene.cameras) {
    if (camera.view !== "three-quarters" || camera.space === undefined)
      continue;
    if (spaces.some((s) => s.id === camera.space)) continue;
    const owner = ownerOf(outcome.model, camera.space) ?? "";
    const key = outcome.glbs.has(owner) ? owner : "";
    spaces.push(
      spaceSubjectOf(outcome.model, camera.space, outcome.walls, key),
    );
  }
  const { figures, cameras, time } = result.scene;
  return {
    scene: {
      id: file.id,
      label: file.name ?? file.id,
      figures,
      cameras,
      ...(time === undefined ? {} : { time }),
      spaces,
    },
    findings,
    valid: !result.findings.some(isError),
  };
}
