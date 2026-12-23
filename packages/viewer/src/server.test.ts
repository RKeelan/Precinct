import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { Report, ViewerReport } from "./report.ts";
import { labelOf, sameName, serve, type Viewer } from "./server.ts";

const examples = join(import.meta.dir, "..", "..", "..", "examples");
const scratch = mkdtempSync(join(tmpdir(), "precinct-viewer-server-"));
const file = join(scratch, "house.building.json");
const timeout = 30_000;

test("the page uses relative URLs", async () => {
  const page = join(import.meta.dir, "page");
  for await (const name of new Bun.Glob("**/*.ts").scan(page)) {
    if (name.endsWith(".test.ts")) continue;
    const script = await Bun.file(join(page, name)).text();
    expect(script, name).not.toMatch(
      /(?:\b(?:fetch|EventSource)\s*\(\s*|\b(?:src|href)\s*=\s*)["'`][\\/]/,
    );
  }
  const html = await Bun.file(join(page, "index.html")).text();
  expect(html).not.toMatch(/\b(?:src|href)\s*=\s*["']?[\\/]/i);
});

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

test("exports a static catalogue and the whole and individual models", async () => {
  const dir = join(scratch, "site");
  await viewer.writeSite(dir);
  const page = await Bun.file(join(dir, "index.html")).text();
  expect(page).toContain('name="precinct-catalog"');
  const catalog: ViewerReport = await Bun.file(
    join(dir, "catalog.json"),
  ).json();
  const report = catalog.files[0]?.report;
  expect(report?.title).toBe("Town house");
  expect(await Bun.file(join(dir, `${report?.model}.glb`)).exists()).toBe(true);
  expect(await Bun.file(join(dir, `${report?.model}.house.glb`)).exists()).toBe(
    true,
  );
  await expect(viewer.writeSite(dir)).rejects.toThrow();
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
    const snapshot = await this.snapshot((current) => match(primary(current)));
    return primary(snapshot);
  }

  async snapshot(
    match: (report: ViewerReport) => boolean = () => true,
  ): Promise<ViewerReport> {
    for (;;) {
      const end = this.#buffer.indexOf("\n\n");
      if (end >= 0) {
        const block = this.#buffer.slice(0, end);
        this.#buffer = this.#buffer.slice(end + 2);
        const lines = block.split("\n");
        if (!lines.includes("event: report")) continue;
        const data = lines.find((line) => line.startsWith("data: "));
        const report = JSON.parse((data as string).slice(6)) as ViewerReport;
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

function primary(snapshot: ViewerReport): Report {
  const file = snapshot.files.find((file) => file.key === snapshot.initialFile);
  if (file === undefined) return snapshot.fallback as Report;
  const scene = file.scenes.find(
    (scene) => scene.key === snapshot.initialScene,
  );
  return scene === undefined ? file.report : { ...file.report, scene };
}

test(
  "discovers sibling scenes and follows files added to and removed from a folder",
  async () => {
    const folder = mkdtempSync(join(scratch, "discovery-"));
    const house = join(folder, "house.building.json");
    const other = join(folder, "other.building.json");
    const sceneFile = join(folder, "arrival.scene.json");
    copyFileSync(join(examples, "house.building.json"), house);
    mkdirSync(join(folder, "nested"));
    copyFileSync(house, join(folder, "nested", "hidden.building.json"));
    const writeScene = (path: string, id: string, building: string) =>
      writeFileSync(path, JSON.stringify({ version: 1, id, building }));
    writeScene(sceneFile, "arrival", "house.building.json");
    writeScene(
      join(folder, "other.scene.json"),
      "other",
      "other.building.json",
    );
    writeScene(
      join(folder, "external.scene.json"),
      "external",
      "nested/hidden.building.json",
    );
    const selected = new Set<string>();
    const own = await serve([folder, house], {
      port: 0,
      look(path) {
        selected.add(path);
        return undefined;
      },
    });
    const events = await connect(own);
    try {
      const first = await events.snapshot();
      expect(first.files.map(({ report }) => report.file)).toEqual([
        "house.building.json",
      ]);
      expect(first.files[0]?.scenes.map((scene) => scene.id)).toEqual([
        "arrival",
      ]);
      expect(first.initialScene).toBeNull();
      copyFileSync(house, other);
      const added = await events.snapshot((r) => r.files.length === 2);
      expect(selected).toEqual(new Set([house, other]));
      const second = added.files.find(
        ({ report }) => report.file === "other.building.json",
      );
      expect(second?.scenes.map((scene) => scene.id)).toEqual(["other"]);
      expect(
        (await fetch(new URL(`model.glb?id=${second?.report.model}`, own.url)))
          .ok,
      ).toBe(true);
      const extra = join(folder, "departure.scene.json");
      writeScene(extra, "departure", "house.building.json");
      await events.snapshot((r) => r.files.some((f) => f.scenes.length === 2));
      rmSync(sceneFile);
      rmSync(other);
      const removed = await events.snapshot(
        (r) =>
          r.files.length === 1 &&
          r.files[0]?.scenes.length === 1 &&
          r.files[0].scenes[0]?.id === "departure",
      );
      expect(removed.files[0]?.report.model).not.toBe(
        first.files[0]?.report.model,
      );
    } finally {
      await events.cancel();
      await own.stop();
    }
  },
  timeout,
);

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
      expect(html).not.toMatch(/\b(?:src|href)\s*=\s*["']?[\\/]/i);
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

test(
  "builds once when a file is reported as changed and its contents are the same",
  async () => {
    const folder = mkdtempSync(join(scratch, "same-"));
    const copy = join(folder, "house.building.json");
    copyFileSync(join(examples, "house.building.json"), copy);
    const text = await readFile(copy, "utf8");
    const builds: string[] = [];
    const own = await serve(copy, {
      port: 0,
      log: (line) => builds.push(line),
      look() {
        // The folder is watched by now, and the build has not finished.
        writeFileSync(copy, text);
        return undefined;
      },
    });
    const events = await connect(own);
    try {
      await Bun.sleep(1000);
      expect(builds).toEqual(["Built house.building.json"]);
      writeFileSync(copy, text);
      await Bun.sleep(1000);
      expect(builds).toEqual(["Built house.building.json"]);
      // A change is still built, though the look writes the old text back while it is.
      const first = own.report;
      await edit(copy, (old) => old.replace('"top": 2.0', '"top": 4.0'));
      const changed = await events.until((r) => r.model !== first.model);
      await events.until((r) => r.model !== changed.model && r.built);
      await Bun.sleep(1000);
      expect(await readFile(copy, "utf8")).toBe(text);
      expect(own.report.pieces).toEqual(first.pieces);
    } finally {
      await events.cancel();
      await own.stop();
    }
  },
  timeout,
);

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

/**
 * Runs a test against a viewer of a copy of the house's scene, in a folder beside a copy of the
 * house, which the scene names.
 */
async function withScene(
  test: (scene: string, building: string, events: Events) => Promise<void>,
) {
  const folder = mkdtempSync(join(scratch, "scene-"));
  const building = join(folder, "house.building.json");
  copyFileSync(join(examples, "house.building.json"), building);
  mkdirSync(join(folder, "scenes"));
  const scene = join(folder, "scenes", "house.scene.json");
  const text = await readFile(join(examples, "house.scene.json"), "utf8");
  writeFileSync(
    scene,
    text.replace('"house.building.json"', '"../house.building.json"'),
  );
  const own = await serve(scene, { port: 0 });
  const events = await connect(own);
  try {
    await test(scene, building, events);
  } finally {
    await events.cancel();
    await own.stop();
  }
}

describe("serve with a scene", () => {
  test(
    "builds the building the scene names and sends the scene, placed in its model",
    () =>
      withScene(async (_, __, events) => {
        const report = await events.until();
        expect(report.file).toBe("house.building.json");
        expect(report.built).toBe(true);
        expect(report.findings).toEqual([]);
        const scene = report.scene;
        expect(scene?.label).toBe("Afternoon call");
        expect(scene?.time).toBe("16:30");
        expect(scene?.figures.map((f) => f.id)).toEqual(["visitor", "cook"]);
        expect(scene?.cameras).toHaveLength(6);
        expect(scene?.spaces.map((s) => s.id)).toEqual(["kitchen"]);
        expect(scene?.spaces[0]?.space).toMatchObject({
          building: "house",
          model: "house",
        });
      }),
    timeout,
  );

  test(
    "checks the scene again when it changes, listing its findings after its name",
    () =>
      withScene(async (scene, _, events) => {
        const first = await events.until();
        await edit(scene, (text) =>
          text.replace('"in": "kitchen"', '"in": "attic"'),
        );
        const changed = await events.until((r) => r.model !== first.model);
        expect(changed.findings).toEqual([
          'house.scene.json: /figures/cook/in: unknown space "attic" (cook)',
        ]);
        expect(changed.scene?.figures.map((f) => f.id)).toEqual(["visitor"]);
        await edit(scene, (text) => text.replace('"version": 1,', "["));
        const broken = await events.until((r) =>
          r.findings.some((line) => line.includes("Invalid JSON")),
        );
        expect(broken.built).toBe(true);
        expect(broken.findings[0]).toStartWith("house.scene.json: ");
        // The last scene that could be read is kept until the file reads again.
        expect(broken.scene).toEqual(changed.scene);
      }),
    timeout,
  );

  test(
    "builds again when the building changes",
    () =>
      withScene(async (_, building, events) => {
        const first = await events.until();
        const changed = await raiseWall(building, events, first);
        expect(changed.scene?.figures).toHaveLength(2);
      }),
    timeout,
  );
});

test("serves a scene whose building cannot be read, with no model", async () => {
  const folder = mkdtempSync(join(scratch, "unread-"));
  const path = join(folder, "lost.scene.json");
  writeFileSync(
    path,
    JSON.stringify({ version: 1, id: "lost", building: "gone.building.json" }),
  );
  const other = await serve(path, { port: 0 });
  try {
    expect(other.report.built).toBe(false);
    expect(other.report.findings).toEqual([
      "Cannot read gone.building.json (ENOENT)",
      'lost.scene.json: /building: cannot read the building file "gone.building.json"',
    ]);
  } finally {
    await other.stop();
  }
});

test(
  "builds a building file in a folder made after the server starts",
  async () => {
    const folder = mkdtempSync(join(scratch, "later-"));
    const path = join(folder, "late.scene.json");
    writeFileSync(
      path,
      JSON.stringify({
        version: 1,
        id: "late",
        building: "plans/old/house.building.json",
      }),
    );
    const own = await serve(path, { port: 0 });
    const events = await connect(own);
    try {
      expect((await events.until()).built).toBe(false);
      mkdirSync(join(folder, "plans"));
      await Bun.sleep(300);
      mkdirSync(join(folder, "plans", "old"));
      await Bun.sleep(300);
      copyFileSync(
        join(examples, "house.building.json"),
        join(folder, "plans", "old", "house.building.json"),
      );
      const built = await events.until((r) => r.built);
      expect(built.findings).toEqual([]);
    } finally {
      await events.cancel();
      await own.stop();
    }
  },
  timeout,
);

test(
  "builds again when the building file's folder is renamed away and back",
  async () => {
    const folder = mkdtempSync(join(scratch, "renamed-"));
    mkdirSync(join(folder, "sub"));
    copyFileSync(
      join(examples, "house.building.json"),
      join(folder, "sub", "house.building.json"),
    );
    const path = join(folder, "moved.scene.json");
    writeFileSync(
      path,
      JSON.stringify({
        version: 1,
        id: "moved",
        building: "sub/house.building.json",
      }),
    );
    const own = await serve(path, { port: 0 });
    const events = await connect(own);
    try {
      expect((await events.until()).built).toBe(true);
      renameSync(join(folder, "sub"), join(folder, "sub-old"));
      const lost = await events.until((r) => !r.built);
      expect(lost.findings[0]).toStartWith("Cannot read ");
      renameSync(join(folder, "sub-old"), join(folder, "sub"));
      await events.until((r) => r.built);
    } finally {
      await events.cancel();
      await own.stop();
    }
  },
  timeout,
);

test("serves a page for a scene file it cannot read", async () => {
  const other = await serve(join(scratch, "absent.scene.json"), { port: 0 });
  try {
    expect(other.report.built).toBe(false);
    expect(other.report.findings).toEqual([
      "Cannot read absent.scene.json (ENOENT)",
    ]);
  } finally {
    await other.stop();
  }
});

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
