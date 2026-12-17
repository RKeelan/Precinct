/**
 * The viewer's server. It builds the building file when it starts and again each time the file
 * changes, and serves:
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
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";
import { buildFile } from "./build.ts";
import page from "./page/index.html";
import type { Report } from "./report.ts";

export interface ServeOptions {
  /** The address to listen on. The default is `localhost`. */
  host?: string;
  /** The port to listen on, or 0 for any free port. The default is 8080. */
  port?: number;
  /** Where the server writes a line after each build. The default writes nowhere. */
  log?: (line: string) => void;
}

/** A running viewer. */
export interface Viewer {
  /** The address of the page. */
  readonly url: URL;
  /** The latest report. */
  readonly report: Report;
  /**
   * Builds the file again now, and resolves when the build and its report are done. Once the viewer
   * is stopped, it builds nothing and resolves to the latest report.
   */
  rebuild(): Promise<Report>;
  /** Stops watching the file, ends each page's stream and stops the server. */
  stop(): Promise<void>;
}

/** How long the server waits after a change to the file before it builds, in milliseconds. */
const settle = 100;
/** How often the server sends a comment on each stream to keep it open, in milliseconds. */
const heartbeat = 15_000;

const encoder = new TextEncoder();

/** Builds a building file and serves the viewer for it, rebuilding when the file changes. */
export async function serve(
  file: string,
  options: ServeOptions = {},
): Promise<Viewer> {
  const path = resolve(file);
  const name = basename(path);
  const label = labelOf(path, process.cwd());
  // Where the file is a link, the folder of the file it points to is watched.
  const real = existsSync(path) ? realpathSync.native(path) : path;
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

  /** Builds the file once, keeping the last model that built when this build fails. */
  const buildOnce = async (): Promise<Report> => {
    const outcome = await buildFile(path, { label });
    if (outcome.built) {
      glbs = outcome.glbs;
      report = {
        file: name,
        built: true,
        model: crypto.randomUUID(),
        pieces: outcome.pieces,
        subjects: outcome.subjects,
        findings: outcome.findings,
      };
      const count = outcome.findings.length;
      log(
        count === 0 ? `Built ${name}` : `Built ${name} with ${count} findings`,
      );
    } else {
      report = { ...report, built: false, findings: outcome.findings };
      log(`Build failed for ${name}:`);
      for (const line of outcome.findings) log(`  ${line}`);
    }
    send(event(report));
    return report;
  };

  // Builds run one at a time. A request for a build while one runs is met by one more build after
  // it, so the last build always sees the file as it last changed.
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
    fetch: () => new Response("Not found", { status: 404 }),
  });

  // The file's folder is watched, not the file, since an editor may save a file by replacing it.
  let timer: Timer | undefined;
  const watcher: FSWatcher = watch(dirname(real), (_, changed) => {
    if (changed !== null && !sameName(basename(changed), basename(real))) {
      return;
    }
    clearTimeout(timer);
    timer = setTimeout(() => void rebuild(), settle);
  });
  const beat = setInterval(() => send(": keep-alive\n\n"), heartbeat);

  return {
    url: server.url,
    get report() {
      return report;
    },
    rebuild,
    async stop() {
      stopped = true;
      watcher.close();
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
