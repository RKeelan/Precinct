import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  copyFileSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { Report } from "./report.ts";
import { labelOf, sameName, serve, type Viewer } from "./server.ts";

const examples = join(import.meta.dir, "..", "..", "..", "examples");
const scratch = mkdtempSync(join(tmpdir(), "precinct-viewer-server-"));
const file = join(scratch, "house.building.json");
const timeout = 30_000;

let viewer: Viewer;
const logged: string[] = [];

beforeAll(async () => {
  copyFileSync(join(examples, "house.building.json"), file);
  viewer = await serve(file, { port: 0, log: (line) => logged.push(line) });
});

afterAll(async () => {
  await viewer.stop();
  rmSync(scratch, { recursive: true, force: true });
});

/** Reads a stream of server-sent events, one `report` event at a time. */
class Events {
  readonly #reader: ReadableStreamDefaultReader<Uint8Array>;
  readonly #decoder = new TextDecoder();
  #buffer = "";

  constructor(body: ReadableStream<Uint8Array>) {
    this.#reader = body.getReader();
  }

  /** The next report on the stream that matches, skipping any before it that do not. */
  async until(
    match: (report: Report) => boolean = () => true,
  ): Promise<Report> {
    for (;;) {
      const end = this.#buffer.indexOf("\n\n");
      if (end >= 0) {
        const block = this.#buffer.slice(0, end);
        this.#buffer = this.#buffer.slice(end + 2);
        const lines = block.split("\n");
        if (!lines.includes("event: report")) continue;
        const data = lines.find((line) => line.startsWith("data: "));
        const report = JSON.parse((data as string).slice(6)) as Report;
        if (match(report)) return report;
        continue;
      }
      const { value, done } = await this.#reader.read();
      if (done) throw new Error("The stream ended");
      this.#buffer += this.#decoder.decode(value, { stream: true });
    }
  }

  cancel(): Promise<void> {
    return this.#reader.cancel();
  }
}

async function connect(to: Viewer): Promise<Events> {
  const response = await fetch(new URL("/events", to.url));
  expect(response.headers.get("content-type")).toBe("text/event-stream");
  return new Events(response.body as ReadableStream<Uint8Array>);
}

async function edit(path: string, change: (text: string) => string) {
  writeFileSync(path, change(await readFile(path, "utf8")));
}

/**
 * Runs a test against a viewer of its own, serving a copy of the house in a folder of its own, so
 * that no build one test sets off can reach another. `serveAs` names the file to serve, given the
 * copy's path, where the test serves it by another name.
 */
async function withViewer(
  test: (copy: string, viewer: Viewer, events: Events) => Promise<void>,
  serveAs: (copy: string) => string = (copy) => copy,
) {
  const folder = mkdtempSync(join(scratch, "case-"));
  const copy = join(folder, "house.building.json");
  copyFileSync(join(examples, "house.building.json"), copy);
  const own = await serve(serveAs(copy), { port: 0 });
  const events = await connect(own);
  try {
    await test(copy, own, events);
  } finally {
    await events.cancel();
    await own.stop();
  }
}

/** Raises the yard wall, and waits for the report of a model built since `before`. */
async function raiseWall(copy: string, events: Events, before: Report) {
  await edit(copy, (text) => text.replace('"top": 2.0', '"top": 4.0'));
  return events.until((r) => r.built && r.model !== before.model);
}

describe("serve", () => {
  test("builds the file when it starts", () => {
    const { report } = viewer;
    expect(report.file).toBe("house.building.json");
    expect(report.built).toBe(true);
    expect(report.model).not.toBeNull();
    expect(report.pieces.length).toBeGreaterThan(0);
    expect(report.findings).toEqual([]);
    expect(logged).toEqual(["Built house.building.json"]);
  });

  test(
    "serves the page, with its script bundled",
    async () => {
      const response = await fetch(viewer.url);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toStartWith("text/html");
      const html = await response.text();
      expect(html).toContain('id="findings"');
      const script = html.match(/<script[^>]*src="([^"]+)"/)?.[1];
      expect(script).toBeDefined();
      const bundle = await fetch(new URL(script as string, viewer.url));
      expect(bundle.status).toBe(200);
      expect(await bundle.text()).toContain("/model.glb?");
    },
    timeout,
  );

  test("serves the model it holds, and only that model", async () => {
    const id = viewer.report.model as string;
    for (const path of ["/model.glb", `/model.glb?id=${id}`]) {
      const response = await fetch(new URL(path, viewer.url));
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("model/gltf-binary");
      const bytes = new Uint8Array(await response.arrayBuffer());
      expect(new TextDecoder().decode(bytes.subarray(0, 4))).toBe("glTF");
    }
    const other = await fetch(new URL("/model.glb?id=other", viewer.url));
    expect(other.status).toBe(404);
    const house = await fetch(
      new URL(`/model.glb?id=${id}&subject=house`, viewer.url),
    );
    expect(house.status).toBe(200);
    const nobody = await fetch(
      new URL(`/model.glb?id=${id}&subject=nobody`, viewer.url),
    );
    expect(nobody.status).toBe(404);
  });

  test("answers 404 for anything else", async () => {
    const response = await fetch(new URL("/nothing", viewer.url));
    expect(response.status).toBe(404);
  });

  test(
    "sends the report when a page connects, and again when the file changes",
    () =>
      withViewer(async (copy, own, events) => {
        const first = await events.until();
        expect(first).toEqual(own.report);
        const changed = await raiseWall(copy, events, first);
        expect(changed.findings).toEqual([]);
      }),
    timeout,
  );

  test(
    "keeps the last model that built when the file breaks, and lists why",
    () =>
      withViewer(async (copy, own, events) => {
        const good = await events.until();
        await edit(copy, (text) =>
          text.replace('"version": 1,', '"version": 1,,'),
        );
        const broken = await events.until((r) => !r.built);
        expect(broken.model).toBe(good.model);
        expect(broken.pieces).toEqual(good.pieces);
        expect(broken.findings[0]).toStartWith("Invalid JSON");

        const response = await fetch(
          new URL(`/model.glb?id=${good.model}`, own.url),
        );
        expect(response.status).toBe(200);

        await edit(copy, (text) =>
          text.replace('"version": 1,,', '"version": 1,'),
        );
        const fixed = await events.until((r) => r.built);
        expect(fixed.findings).toEqual([]);
      }),
    timeout,
  );

  test.if(process.platform === "win32" || process.platform === "darwin")(
    "rebuilds when the file changes, though it was named in another case",
    () =>
      withViewer(
        async (copy, own, events) => {
          const first = await events.until();
          expect(first.built).toBe(true);
          expect(own.report.file).toBe("HOUSE.building.json");
          await raiseWall(copy, events, first);
        },
        (copy) => join(dirname(copy), "HOUSE.building.json"),
      ),
    timeout,
  );

  test.skipIf(process.platform === "win32")(
    "rebuilds when the file a link points to changes",
    () =>
      withViewer(
        async (copy, _, events) => {
          const first = await events.until();
          expect(first.built).toBe(true);
          await raiseWall(copy, events, first);
        },
        (copy) => {
          const link = join(
            mkdtempSync(join(scratch, "link-")),
            "linked.building.json",
          );
          symlinkSync(copy, link);
          return link;
        },
      ),
    timeout,
  );

  test(
    "goes on sending reports to the pages still connected when one leaves",
    () =>
      withViewer(async (_, own, events) => {
        const first = await events.until();
        const leaving = await connect(own);
        await leaving.until();
        await leaving.cancel();
        await Bun.sleep(100);
        const next = await own.rebuild();
        expect(next.model).not.toBe(first.model);
        expect(await events.until((r) => r.model === next.model)).toEqual(next);
      }),
    timeout,
  );

  test("runs builds asked for together one after another", async () => {
    const before = viewer.report.model;
    const builds = await Promise.all([
      viewer.rebuild(),
      viewer.rebuild(),
      viewer.rebuild(),
    ]);
    const ids = new Set(builds.map((report) => report.model));
    expect(ids.has(before)).toBe(false);
    expect(ids.size).toBe(2);
    expect(builds[2]).toBe(builds[1]);
  });
});

test("builds nothing once stopped, even a build that was waiting", async () => {
  const builds: string[] = [];
  const own = await serve(file, { port: 0, log: (line) => builds.push(line) });
  expect(builds).toEqual(["Built house.building.json"]);
  const first = own.rebuild();
  const waiting = own.rebuild();
  await own.stop();
  await Promise.all([first, waiting]);
  await Bun.sleep(200);
  expect(builds).toEqual([
    "Built house.building.json",
    "Built house.building.json",
  ]);
  expect(await own.rebuild()).toBe(own.report);
});

test("serves a page for a file that does not build, with no model", async () => {
  const path = join(scratch, "absent.building.json");
  const other = await serve(path, { port: 0 });
  try {
    expect(other.report.built).toBe(false);
    expect(other.report.model).toBeNull();
    expect(other.report.findings).toEqual([
      "Cannot read absent.building.json (ENOENT)",
    ]);
    const response = await fetch(new URL("/model.glb", other.url));
    expect(response.status).toBe(404);
  } finally {
    await other.stop();
  }
});

test.if(process.platform === "win32" || process.platform === "darwin")(
  "builds a file created after the server starts, though named in another case",
  async () => {
    const folder = mkdtempSync(join(scratch, "late-"));
    const own = await serve(join(folder, "LATE.building.json"), { port: 0 });
    const events = await connect(own);
    try {
      expect((await events.until()).built).toBe(false);
      copyFileSync(
        join(examples, "house.building.json"),
        join(folder, "late.building.json"),
      );
      await events.until((r) => r.built);
    } finally {
      await events.cancel();
      await own.stop();
    }
  },
  timeout,
);

describe("labelOf", () => {
  const cwd = resolve("/work");

  test("names a file within the working folder by its path from there", () => {
    expect(labelOf(resolve("/work/plans/house.building.json"), cwd)).toBe(
      "plans/house.building.json",
    );
  });

  test("names a file outside the working folder by its name alone", () => {
    expect(labelOf(resolve("/elsewhere/house.building.json"), cwd)).toBe(
      "house.building.json",
    );
  });
});

describe("sameName", () => {
  test("ignores case on Windows and macOS, and not elsewhere", () => {
    expect(sameName("House.json", "house.json", "win32")).toBe(true);
    expect(sameName("House.json", "house.json", "darwin")).toBe(true);
    expect(sameName("House.json", "house.json", "linux")).toBe(false);
    expect(sameName("house.json", "house.json", "linux")).toBe(true);
  });
});
