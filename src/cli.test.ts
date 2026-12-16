import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkerFor, formatFinding, main } from "./cli.ts";

const root = join(import.meta.dir, "..");
const cli = join(import.meta.dir, "cli.ts");
const scratch = mkdtempSync(join(tmpdir(), "precinct-cli-"));

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

async function run(...args: string[]) {
  const child = Bun.spawn(["bun", cli, ...args], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { stdout, stderr, code };
}

function scratchFile(name: string, text: string): string {
  const path = join(scratch, name);
  writeFileSync(path, text);
  return path;
}

describe("precinct validate", () => {
  test("exits 0 with no output for a valid file", async () => {
    const { stdout, code } = await run(
      "validate",
      "examples/house.building.json",
    );
    expect(stdout).toBe("");
    expect(code).toBe(0);
  });

  test("prints each finding and exits 1 for an invalid file", async () => {
    const file = scratchFile(
      "bad.building.json",
      JSON.stringify({ version: 1, id: "bad", extra: true }),
    );
    const { stdout, code } = await run("validate", file);
    expect(stdout.trim().split("\n")).toEqual([
      '/: missing required member "plot"',
      "/extra: unknown member",
    ]);
    expect(code).toBe(1);
  });

  test("reports consistency findings once a building file matches its schema", async () => {
    const file = scratchFile(
      "inconsistent.building.json",
      JSON.stringify({
        version: 1,
        id: "inconsistent",
        plot: {
          outline: { rect: [0, 0, 10, 10] },
          frontage: [4],
          spaces: {
            yard: {
              level: "ground",
              outline: { rect: [0, 0, 5, 5] },
              ceiling: "none",
            },
          },
        },
      }),
    );
    const { stdout, code } = await run("validate", file);
    expect(stdout.trim().split("\n")).toEqual([
      "/plot/frontage/0: edge 4 does not exist: the outline has 4 edges (inconsistent)",
      '/plot/spaces/yard/level: unknown level "ground" (yard)',
    ]);
    expect(code).toBe(1);
  });

  test("reports the walls' findings once a building file resolves", async () => {
    const file = scratchFile(
      "roofless.building.json",
      JSON.stringify({
        version: 1,
        id: "roofless",
        defaults: { wall: { construction: "masonry", thickness: 0.5 } },
        plot: { outline: { rect: [0, 0, 10, 10] }, frontage: [0] },
        buildings: {
          hut: {
            origin: [2, 2],
            levels: { ground: 0 },
            spaces: {
              room: {
                level: "ground",
                outline: { rect: [0, 0, 4, 4] },
                ceiling: "roof",
              },
            },
          },
        },
      }),
    );
    const { stdout, code } = await run("validate", file);
    expect(stdout.trim().split("\n")).toEqual([
      "/buildings/hut/spaces/room: nothing sets the top of the wall (room)",
      '/buildings/hut/spaces/room/ceiling: the ceiling is "roof", but part of the space is not under a roof (room)',
    ]);
    expect(code).toBe(1);
  });

  test("reports the bodies' findings once the walls have none", async () => {
    const file = scratchFile(
      "closed.building.json",
      JSON.stringify({
        version: 1,
        id: "closed",
        defaults: { wall: { construction: "masonry", thickness: 0.5 } },
        plot: { outline: { rect: [0, 0, 10, 10] }, frontage: [0] },
        buildings: {
          hut: {
            origin: [2, 2],
            levels: { ground: 0 },
            spaces: {
              room: {
                level: "ground",
                outline: { rect: [0, 0, 4, 4] },
                ceiling: { kind: "flat", top: 3 },
              },
            },
            roofs: { roof: { kind: "flat", over: "room", eaves: 3.5 } },
          },
        },
      }),
    );
    const { stdout, code } = await run("validate", file);
    expect(stdout.trim()).toBe("/plot: the precinct has no entrance (closed)");
    expect(code).toBe(1);
  });

  test("checks a scene file as a scene", async () => {
    const file = scratchFile(
      "empty.scene.json",
      JSON.stringify({ version: 1, id: "empty", building: "x.building.json" }),
    );
    const { code } = await run("validate", file);
    expect(code).toBe(0);
  });

  test("exits 2 for a file name of neither format", async () => {
    const file = scratchFile("plain.json", "{}");
    const { stdout, stderr, code } = await run("validate", file);
    expect(stdout).toBe("");
    expect(stderr.trim()).toBe(
      "The file name must end in .building.json or .scene.json",
    );
    expect(code).toBe(2);
  });

  test("exits 2 for a file it cannot read", async () => {
    const { stderr, code } = await run(
      "validate",
      join(scratch, "missing.building.json"),
    );
    expect(stderr).toStartWith("Cannot read ");
    expect(code).toBe(2);
  });

  test.each([[[]], [["build"]], [["validate"]], [["validate", "a", "b"]]])(
    "prints usage and exits 2 for %p",
    async (args) => {
      const { stderr, code } = await run(...args);
      expect(stderr.trim()).toBe("Usage: precinct validate <file>");
      expect(code).toBe(2);
    },
  );
});

describe("main", () => {
  async function runMain(...args: string[]) {
    const out: string[] = [];
    const err: string[] = [];
    const code = await main(
      args,
      (line) => out.push(line),
      (line) => err.push(line),
    );
    return { out, err, code };
  }

  test("returns 0 for a valid file", async () => {
    const { out, code } = await runMain(
      "validate",
      join(root, "examples", "parish-church.building.json"),
    );
    expect(out).toEqual([]);
    expect(code).toBe(0);
  });

  test("writes each finding and returns 1 for an invalid file", async () => {
    const file = scratchFile(
      "invalid.scene.json",
      JSON.stringify({ version: 1, id: "Bad", building: "x.building.json" }),
    );
    const { out, code } = await runMain("validate", file);
    expect(out).toEqual([
      '/id: must be an identifier: lower-case kebab-case, and not the word "open"',
    ]);
    expect(code).toBe(1);
  });

  test("returns 2 for a file it cannot read", async () => {
    const { err, code } = await runMain(
      "validate",
      join(scratch, "absent.scene.json"),
    );
    expect(err[0]).toStartWith("Cannot read ");
    expect(code).toBe(2);
  });

  test("returns 2 for an unknown command", async () => {
    const { err, code } = await runMain("serve");
    expect(err).toEqual(["Usage: precinct validate <file>"]);
    expect(code).toBe(2);
  });
});

describe("checkerFor", () => {
  test("checks a building file as a building", () => {
    expect(checkerFor("a.building.json")?.("{")).toHaveLength(1);
  });

  test("has no check for a file of neither format", () => {
    expect(checkerFor("a.json")).toBeUndefined();
  });
});

describe("formatFinding", () => {
  test("gives the path, the message and the feature", () => {
    expect(
      formatFinding({
        category: "schema",
        message: "unknown member",
        feature: "hall",
        path: "/buildings/house/spaces/hall/colour",
      }),
    ).toBe("/buildings/house/spaces/hall/colour: unknown member (hall)");
  });

  test("gives the message alone where there is no path", () => {
    expect(formatFinding({ category: "schema", message: "Invalid JSON" })).toBe(
      "Invalid JSON",
    );
  });
});
