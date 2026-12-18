/** Renders saved cameras through a headless instance of the viewer page. */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Look } from "precinct";
import { serve } from "./server.ts";

export interface RenderOptions {
  browser: string;
  browserArgs?: readonly string[];
  folder: string;
  width: number;
  height: number;
  look?: Look;
  textureSize?: number;
  log: (line: string) => void;
}

interface Browser {
  exited: Promise<number>;
  kill(): void;
}

function launchBrowser(args: string[]): Browser {
  return Bun.spawn(args, { stdout: "ignore", stderr: "ignore" });
}

async function stopBrowser(child: Browser): Promise<void> {
  child.kill();
  let timer: Timer | undefined;
  try {
    await Promise.race([
      child.exited,
      new Promise<void>((done) => {
        timer = setTimeout(done, 3_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function removeProfile(
  profile: string,
  log: RenderOptions["log"],
): Promise<void> {
  for (let retries = 5; ; retries--) {
    try {
      rmSync(profile, { recursive: true, force: true });
      return;
    } catch (error) {
      if (retries === 0) {
        log(`Warning: Cannot remove browser profile ${profile}: ${error}`);
        return;
      }
      await Bun.sleep(100);
    }
  }
}

const signature = [137, 80, 78, 71, 13, 10, 26, 10];

function fitsPng(data: ArrayBuffer, width: number, height: number): boolean {
  if (data.byteLength < 33) return false;
  const bytes = new DataView(data);
  return (
    signature.every((byte, index) => bytes.getUint8(index) === byte) &&
    bytes.getUint32(8) === 13 &&
    bytes.getUint32(12) === 0x49484452 && // IHDR
    bytes.getUint32(16) === width &&
    bytes.getUint32(20) === height
  );
}

/** Writes the scene's stills, returning false if the scene or its building has errors. */
export async function render(
  file: string,
  {
    browser,
    browserArgs = [],
    folder,
    width,
    height,
    look,
    textureSize,
    log,
  }: RenderOptions,
  launch = launchBrowser,
  timeout = 60_000,
): Promise<boolean> {
  const token = crypto.randomUUID();
  const pending = new Set<string>();
  const complete = Promise.withResolvers<string | null>();
  let sceneId: string;
  let closed = false;

  function fail(camera: string, reason: string): Response {
    closed = true;
    complete.resolve(`Cannot render camera ${camera}: ${reason}`);
    return new Response(reason, { status: 422 });
  }

  async function stills(request: Request): Promise<Response> {
    const query = new URL(request.url).searchParams;
    const camera = query.get("camera") ?? "";
    if (closed || query.get("token") !== token || !pending.has(camera)) {
      return new Response("Not found", { status: 404 });
    }
    try {
      if (query.has("error")) return fail(camera, await request.text());
      const bytes = await request.arrayBuffer();
      if (closed || !pending.has(camera)) {
        return new Response("Not found", { status: 404 });
      }
      if (!fitsPng(bytes, width, height)) {
        return fail(camera, `Expected a ${width} by ${height} PNG`);
      }
      const path = join(folder, `${sceneId}.${camera}.png`);
      writeFileSync(path, new Uint8Array(bytes));
      pending.delete(camera);
      log(`Wrote ${path}`);
      if (pending.size === 0) complete.resolve(null);
      return new Response(null, { status: 204 });
    } catch (error) {
      return fail(
        camera,
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  const viewer = await serve(file, {
    host: "127.0.0.1",
    port: 0,
    look,
    textureSize,
    stills,
  });
  let profile: string | undefined;
  let child: Browser | undefined;
  let timer: Timer | undefined;
  try {
    for (const line of viewer.report.findings) log(line);
    const scene = viewer.report.scene;
    if (!viewer.canRender || scene === undefined) return false;
    if (scene.cameras.length === 0) {
      log("No saved cameras");
      return true;
    }
    sceneId = scene.id;
    for (const camera of scene.cameras) pending.add(camera.id);
    mkdirSync(folder, { recursive: true });
    profile = mkdtempSync(join(tmpdir(), "precinct-render-"));
    const url = new URL(viewer.url);
    url.search = new URLSearchParams({
      render: token,
      width: String(width),
      height: String(height),
    }).toString();
    child = launch([
      resolve(browser),
      "--headless=new",
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--disable-background-networking",
      "--use-angle=swiftshader",
      "--enable-unsafe-swiftshader",
      ...browserArgs,
      url.href,
    ]);
    const expired = new Promise<string>((done) => {
      timer = setTimeout(
        () => done(`Timed out waiting for cameras: ${[...pending].join(", ")}`),
        timeout,
      );
    });
    const failure = await Promise.race([
      complete.promise,
      expired,
      child.exited.then(
        (code) =>
          `Browser exited (${code}) before rendering cameras: ${[...pending].join(", ")}`,
      ),
    ]);
    if (failure !== null) throw new Error(failure);
    return true;
  } finally {
    closed = true;
    clearTimeout(timer);
    try {
      if (child !== undefined) await stopBrowser(child);
    } finally {
      await viewer.stop();
      if (profile !== undefined) await removeProfile(profile, log);
    }
  }
}
