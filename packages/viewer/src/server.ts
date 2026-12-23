/**
 * The viewer's server. It builds the supplied building files, checks their scenes, and rebuilds
 * when the inputs change. It serves:
 *
 * - `/`, the page, bundled with Three.js;
 * - `/events`, a stream of server-sent events, each a `report` event whose data is a `ViewerReport` as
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
  type SceneFile,
  scene,
} from "precinct";
import { buildFile, type Outcome } from "./build.ts";
import {
  discover,
  isBuilding,
  isFolder,
  isScene,
  pathKey,
  readSource,
  type Source,
} from "./discovery.ts";
import type {
  FileReport,
  Report,
  SceneReport,
  Subject,
  ViewerReport,
} from "./report.ts";
import { modelFilename } from "./report.ts";
import { ownerOf, spaceSubjectOf } from "./subjects.ts";

export interface ServeOptions {
  /** The address to listen on. The default is `localhost`. */
  host?: string;
  /** The port to listen on, or 0 for any free port. The default is 8080. */
  port?: number;
  /** A shared look or a function of the absolute building path. Undefined selects the plain look. */
  look?: Look | ((path: string) => Look | undefined);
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
  /** Writes a standalone copy of the current build to an empty directory. */
  writeSite(directory: string): Promise<void>;
  /** Stops watching the files, ends each page's stream and stops the server. */
  stop(): Promise<void>;
}

/** How long the server waits after a change to the file before it builds, in milliseconds. */
const settle = 100;
/** How often the server sends a comment on each stream to keep it open, in milliseconds. */
const heartbeat = 15_000;

const encoder = new TextEncoder();
type Builds = Map<string, { entry: FileReport; glbs: Map<string, Uint8Array> }>;
let pageAssets: Promise<Map<string, Bun.BuildArtifact>> | undefined;

async function bundlePage() {
  const { outputs } = await Bun.build({
    entrypoints: [join(import.meta.dir, "page/index.html")],
    publicPath: "./",
    minify: true,
    target: "browser",
  });
  return new Map(
    outputs.map((asset) => [
      basename(asset.path) === "index.html" ? "/" : `/${basename(asset.path)}`,
      asset,
    ]),
  );
}

/**
 * Serves the viewer for building files, scene files and folders of building and scene files.
 */
export async function serve(
  files: string | readonly string[],
  options: ServeOptions = {},
): Promise<Viewer> {
  const paths = (typeof files === "string" ? [files] : files).map((file) =>
    resolve(file),
  );
  const folders = new Set(paths.filter(isFolder));
  const explicit = paths.filter((path) => !folders.has(path));
  if (
    paths.length === 0 ||
    explicit.some((path) => !isBuilding(path) && !isScene(path))
  ) {
    throw new Error(
      "Expected a folder or a file ending in .building.json or .scene.json",
    );
  }
  const cwd = process.cwd();
  const log = options.log ?? (() => {});
  const streams = new Set<ReadableStreamDefaultController<Uint8Array>>();
  const emptyReport = (file: string, findings: string[] = []): Report => ({
    file,
    built: false,
    model: null,
    pieces: [],
    subjects: null,
    findings,
  });
  let report = emptyReport(basename(paths[0] as string));
  let snapshot: ViewerReport = {
    files: [],
    initialFile: null,
    initialScene: null,
    fallback: report,
  };
  let builds: Builds = new Map();
  const previousScenes = new Map<string, SceneFile>();
  const publicKeys = new Map<string, string>();
  const publicKey = (path: string) => {
    const key = pathKey(path);
    let id = publicKeys.get(key);
    if (id === undefined) {
      id = crypto.randomUUID();
      publicKeys.set(key, id);
    }
    return id;
  };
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
  const event = () => `event: report\ndata: ${JSON.stringify(snapshot)}\n\n`;

  /** Finds the files to build, and watches them unless the build is fixed. */
  const findFiles = async () => {
    const found = await discover(
      explicit,
      folders,
      previousScenes,
      options.stills !== undefined,
    );
    if (options.stills === undefined) {
      watchFiles(
        [
          ...explicit,
          ...[...found.buildings.values()].flatMap(({ path, scenes }) => [
            path,
            ...scenes.map((s) => s.path),
          ]),
        ],
        found.scanned,
      );
    }
    return found;
  };
  /** The names and contents of the files of a build, as one string to compare with another's. */
  const contentsOf = (
    found: Awaited<ReturnType<typeof discover>>,
    sources: Map<string, Source>,
  ) =>
    JSON.stringify([
      found.scenes.map(({ path, read }) => [path, read.source]),
      [...sources],
    ]);
  /** The contents of the files that the latest build was made from. */
  let builtFrom: string | undefined;

  /**
   * Builds the building file once, keeping the last model that built when this build fails, and
   * checks the scene against it.
   */
  const buildOnce = async (): Promise<Report> => {
    canRender = false;
    const found = await findFiles();
    const { buildings, initial, initialBuilding, unresolved } = found;
    const sources = new Map<string, Source>();
    const unresolvedFindings = unresolved.flatMap(
      (input) => input.read.findings,
    );
    for (const line of unresolvedFindings) log(`  ${line}`);
    const next: Builds = new Map();
    const sceneKey = initial === undefined ? null : publicKey(initial);
    for (const [key, { path, scenes }] of buildings) {
      const name = basename(path);
      const source = await readSource(path);
      sources.set(path, source);
      const outcome = await buildFile(path, {
        source,
        label: labelOf(path, cwd),
        look:
          typeof options.look === "function"
            ? options.look(path)
            : options.look,
        textureSize: options.textureSize,
      });
      const count = outcome.findings.length;
      if (outcome.built)
        log(
          count === 0
            ? `Built ${name}`
            : `Built ${name} with ${count} findings`,
        );
      else {
        log(`Build failed for ${name}:`);
        for (const line of outcome.findings) log(`  ${line}`);
      }
      const old = builds.get(key);
      const listed: FileReport["scenes"] = [];
      const findings = [...outcome.findings];
      for (const input of scenes) {
        if (input.file === undefined) continue;
        const sceneName = basename(input.path);
        const id = publicKey(input.path);
        const checked = await checkScene(input.file, outcome, path, sceneName);
        const lines = [...input.read.findings, ...checked.findings];
        findings.push(...lines);
        log(
          lines.length === 0
            ? `Checked ${sceneName}`
            : `Checked ${sceneName} with ${lines.length} findings:`,
        );
        for (const line of lines) log(`  ${line}`);
        const placed =
          checked.scene ?? old?.entry.scenes.find((scene) => scene.key === id);
        if (placed !== undefined) listed.push({ ...placed, key: id });
        if (id === sceneKey)
          canRender = input.read.file !== undefined && checked.valid === true;
      }
      const base = outcome.built
        ? {
            model: crypto.randomUUID(),
            pieces: outcome.pieces,
            subjects: outcome.subjects,
          }
        : (old?.entry.report ?? emptyReport(name));
      const current: Report = {
        file: name,
        ...(outcome.model?.title?.trim() && {
          title: outcome.model.title.trim(),
        }),
        built: outcome.built,
        model: base.model,
        pieces: base.pieces,
        subjects: base.subjects,
        findings,
      };
      next.set(key, {
        entry: {
          key: publicKey(key),
          report: current,
          scenes: listed.sort((a, b) => a.label.localeCompare(b.label)),
        },
        glbs: outcome.built ? outcome.glbs : (old?.glbs ?? new Map()),
      });
    }
    const listed = [...next.values()]
      .map(({ entry }) => entry)
      .sort((a, b) => a.report.file.localeCompare(b.report.file));
    const first =
      initialBuilding === undefined
        ? listed[0]
        : next.get(initialBuilding)?.entry;
    const initialScene = first?.scenes.find((scene) => scene.key === sceneKey);
    const fallback = emptyReport(basename(initial ?? (paths[0] as string)), [
      ...unresolvedFindings,
      ...(unresolvedFindings.length === 0 ? ["No building files found"] : []),
    ]);
    if (first !== undefined) first.report.findings.push(...unresolvedFindings);
    report = first?.report ?? fallback;
    if (initialBuilding !== undefined && initial !== undefined) {
      report = { ...report, file: basename(initial), scene: initialScene };
    }
    builds = next;
    builtFrom = contentsOf(found, sources);
    snapshot = {
      files: listed,
      initialFile: first?.key ?? null,
      initialScene: sceneKey,
      ...(first === undefined ? { fallback } : {}),
    };
    send(event());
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

  /**
   * Builds again if the files are not as they were for the latest build. Systems also report a
   * change to a file that was written before it was watched, or whose contents are the same.
   */
  const rebuildIfChanged = async (): Promise<void> => {
    for (let build = again ?? running; build; build = again ?? running)
      await build;
    if (stopped) return;
    const found = await findFiles();
    const sources = new Map<string, Source>();
    for (const { path } of found.buildings.values())
      sources.set(path, await readSource(path));
    if (contentsOf(found, sources) !== builtFrom) await rebuild();
  };
  let checking: Promise<void> | undefined;

  // The files' folders are watched, not the files, since an editor may save a file by replacing it.
  // Where a file is a link, the folder of the file it points to is watched. Where a folder does not
  // exist, the nearest folder above it that does is watched for the next folder down, and so on as
  // each is made.
  let timer: Timer | undefined;
  const watchers = new Map<string, FSWatcher>();
  let wanted = new Map<string, Watched[]>();
  let scannedFolders = new Set<string>();
  const watchFiles = (files: string[], scanned: Set<string>) => {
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
    for (const file of [
      ...files,
      ...[...scanned].filter((folder) => !existsSync(folder)),
    ]) {
      const real = existsSync(file) ? realpathSync.native(file) : file;
      if (real !== file) add(dirname(file), basename(file));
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
    scannedFolders = new Set(
      [...scanned]
        .filter(existsSync)
        .map((folder) => realpathSync.native(folder)),
    );
    for (const folder of scannedFolders) {
      if (!folders.has(folder)) folders.set(folder, []);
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
        const matches =
          (changed !== null &&
            scannedFolders.has(folder) &&
            (isBuilding(changed) || isScene(changed))) ||
          names.some(
            (n) =>
              changed !== null &&
              sameName(basename(changed), n.name) &&
              (!n.isFolder ||
                existsSync(join(folder, n.name)) !== n.isFolder.existed),
          );
        if (changed !== null && !matches) return;
        clearTimeout(timer);
        timer = setTimeout(() => {
          // One check runs at a time, so that two do not both find the same change.
          checking = Promise.resolve(checking).then(
            rebuildIfChanged,
            rebuildIfChanged,
          );
        }, settle);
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
      "/": async () => {
        pageAssets ??= bundlePage();
        return new Response((await pageAssets).get("/"));
      },
      "/favicon.ico": new Response(null, { status: 204 }),
      "/events": (request, server) => {
        server.timeout(request, 0);
        let controller: ReadableStreamDefaultController<Uint8Array>;
        const body = new ReadableStream<Uint8Array>({
          start(c) {
            controller = c;
            streams.add(c);
            c.enqueue(encoder.encode(event()));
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
        const build = [...builds.values()].find(({ entry }) =>
          id === null
            ? entry.key === snapshot.initialFile
            : entry.report.model === id,
        );
        const glb = build?.glbs.get(query.get("subject") ?? "");
        if (glb === undefined) {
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
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (
        options.stills !== undefined &&
        request.method === "POST" &&
        path === "/stills"
      ) {
        return options.stills(request);
      }
      const asset = (await pageAssets)?.get(path);
      if (asset !== undefined) return new Response(asset);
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
    async writeSite(directory) {
      if (
        !snapshot.files.length ||
        snapshot.files.some(
          ({ report }) => !report.built || report.findings.length,
        )
      ) {
        throw new Error(
          "A static site requires a clean build of every precinct and scene",
        );
      }
      const current = builds;
      const catalog = JSON.stringify(snapshot);
      const { mkdir } = await import("node:fs/promises");
      await mkdir(directory);
      pageAssets ??= bundlePage();
      for (const [path, asset] of await pageAssets) {
        if (path === "/") {
          const html = (await asset.text()).replace(
            "<head>",
            '<head><meta name="precinct-catalog" content="./catalog.json">',
          );
          await Bun.write(join(directory, "index.html"), html);
        } else {
          await Bun.write(join(directory, basename(path)), asset);
        }
      }
      await Bun.write(join(directory, "catalog.json"), catalog);
      await Bun.write(join(directory, ".nojekyll"), "");
      await Bun.write(
        join(directory, "three-LICENSE.txt"),
        Bun.file(
          join(
            dirname(Bun.resolveSync("three", import.meta.dir)),
            "../LICENSE",
          ),
        ),
      );
      for (const { entry, glbs } of current.values()) {
        if (!entry.report.model) throw new Error("Missing model");
        for (const [subject, bytes] of glbs) {
          await Bun.write(
            join(directory, modelFilename(entry.report.model, subject)),
            bytes,
          );
        }
      }
    },
    async stop() {
      stopped = true;
      for (const watcher of watchers.values()) watcher.close();
      watchers.clear();
      clearTimeout(timer);
      clearInterval(beat);
      for (const stream of streams) stream.close();
      streams.clear();
      await Promise.all([running, again, checking]);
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
      spaceSubjectOf(
        outcome.model,
        camera.space,
        outcome.walls,
        key,
        outcome.subjects.find((subject) => subject.id === (key || null))
          ?.spaceLabels,
      ),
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
