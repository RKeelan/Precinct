import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { inflateSync } from "node:zlib";
import { addressesOf, checkerFor, main } from "./cli.ts";
import { formatFinding } from "./findings.ts";
import { checkPlacement } from "./landmark/index.ts";
import { pack } from "./landmark/test-packed.ts";
import church from "../examples/parish-church.building.json";
import priory from "../examples/priory.building.json";
import testLook from "./test-fixtures/look.ts";
import * as exterior from "./layout/exterior.ts";
import {
  exteriorSteps,
  once,
  testExteriorLayouts,
} from "./layout/test-exteriors.ts";
import { modelOf } from "./layout/test-outdoor.ts";
import { range } from "./layout/test-ranges.ts";
import plain from "./looks/plain/index.ts";

const root = join(import.meta.dir, "..");
const cli = join(import.meta.dir, "cli.ts");
const lookPath = join(import.meta.dir, "test-fixtures", "look.ts");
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

describe("precinct render", () => {
  test("requires an explicit browser path or PRECINCT_BROWSER", async () => {
    const child = Bun.spawn(
      ["bun", cli, "render", "examples/house.scene.json", "--out", scratch],
      { stderr: "pipe", env: { ...process.env, PRECINCT_BROWSER: undefined } },
    );
    expect(await new Response(child.stderr).text()).toContain(
      "Use --browser <path> or set PRECINCT_BROWSER",
    );
    expect(await child.exited).toBe(2);
  });

  test.each([
    [[], "Use --out <folder>"],
    [["--out"], "Invalid option: --out"],
    [["--browser-arg"], "Invalid option: --browser-arg"],
    [["--unknown", "1"], "Invalid option: --unknown"],
    [
      ["--out", scratch, "--browser", "browser", "--width", "0"],
      "--width must be",
    ],
    [
      ["--out", scratch, "--browser", "browser", "--height", "2.5"],
      "--height must be",
    ],
    [
      [
        "--out",
        scratch,
        "--browser",
        "browser",
        "--height",
        "9007199254740992",
      ],
      "--height must be",
    ],
  ] as const)("rejects invalid render arguments %j", async (args, message) => {
    const errors: string[] = [];
    expect(
      await main(
        ["render", "examples/house.scene.json", ...args],
        () => {},
        (line) => errors.push(line),
      ),
    ).toBe(2);
    expect(errors.join("\n")).toContain(message);
  });

  test("requires a scene file", async () => {
    const errors: string[] = [];
    expect(
      await main(
        ["render", "house.building.json"],
        () => {},
        (line) => errors.push(line),
      ),
    ).toBe(2);
    expect(errors).toEqual(["The file name must end in .scene.json"]);
  });

  test("forwards sizes, a browser path, browser arguments and the look to render", async () => {
    const viewerPackage = "precinct-viewer";
    const viewer = await import(viewerPackage);
    const scene = join(root, "examples", "house.scene.json");
    const folder = join(scratch, "forwarded-stills");
    const browser = join(scratch, "browser");
    const lines: string[] = [];
    const log = (line: string) => lines.push(line);
    const expectedOptions = {
      browser,
      browserArgs: ["--no-sandbox", "--disable-gpu-vsync"],
      folder,
      width: 320,
      height: 200,
      textureSize: 64,
      look: testLook,
      log,
    };
    const errors: string[] = [];
    const render = viewer.render;
    const renderSpy = spyOn(viewer, "render").mockImplementation(
      (file: string, options: typeof expectedOptions) =>
        render(file, options, () => {
          throw new Error("Stubbed browser launch");
        }),
    );
    try {
      expect(
        await main(
          [
            "render",
            scene,
            "--width",
            "320",
            "--height",
            "200",
            "--texture-size",
            "64",
            "--browser",
            browser,
            "--browser-arg",
            "--no-sandbox",
            "--browser-arg",
            "--disable-gpu-vsync",
            "--out",
            folder,
            "--look",
            lookPath,
          ],
          log,
          (line) => errors.push(line),
        ),
      ).toBe(1);
      expect(errors).toEqual(["Cannot render: Stubbed browser launch"]);
      expect(renderSpy.mock.calls).toEqual([[scene, expectedOptions]]);
      expect(lines).toContainEqual(expect.stringMatching(/^Missing kind /));
    } finally {
      renderSpy.mockRestore();
    }
  });

  test.skipIf(!process.env.PRECINCT_BROWSER)(
    "renders the floor of a sunken room beside a ground-level room",
    async () => {
      const building = await Bun.file(
        join(import.meta.dir, "test-fixtures", "sunken-room.building.json"),
      ).text();
      scratchFile("sunken-room.building.json", building);
      const scene = scratchFile(
        "sunken-room.scene.json",
        JSON.stringify({
          version: 1,
          id: "sunken-room",
          building: "sunken-room.building.json",
          cameras: {
            store: {
              view: "three-quarters",
              level: "yard",
              facing: 45,
              pitch: -25,
            },
          },
        }),
      );
      const folder = join(scratch, "sunken-room-stills");
      const width = 400;
      const height = 300;
      const { code, stderr, stdout } = await run(
        "render",
        scene,
        "--out",
        folder,
        "--width",
        String(width),
        "--height",
        String(height),
        ...(process.env.PRECINCT_BROWSER_ARGS?.match(/\S+/g) ?? []).flatMap(
          (arg) => ["--browser-arg", arg],
        ),
      );
      expect(code, stdout + stderr).toBe(0);
      const png = Buffer.from(
        await Bun.file(join(folder, "sunken-room.store.png")).arrayBuffer(),
      );
      const pixels = decodePixels(png, width, height);
      let tile = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        const [r = 0, g = 0, b = 0] = pixels.subarray(i, i + 3);
        if (r > g * 1.45 && g > b * 1.2) tile++;
      }
      expect(tile).toBeGreaterThan(100);
    },
    20_000,
  );

  test.skipIf(!process.env.PRECINCT_BROWSER)(
    "renders the house through a browser",
    async () => {
      const folder = join(scratch, "house-stills");
      const width = 320;
      const height = 200;
      // PRECINCT_BROWSER_ARGS supplies whitespace-separated browser flags for this test.
      const browserArgs = (
        process.env.PRECINCT_BROWSER_ARGS?.match(/\S+/g) ?? []
      ).flatMap((arg) => ["--browser-arg", arg]);
      const { code, stderr } = await run(
        "render",
        "examples/house.scene.json",
        "--out",
        folder,
        "--width",
        String(width),
        "--height",
        String(height),
        ...browserArgs,
      );
      expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
      const stills = new Map<string, Buffer>();
      for (const camera of [
        "from-door",
        "ground-plan",
        "ground-floor",
        "kitchen",
        "street",
        "yard",
      ]) {
        const png = Buffer.from(
          await Bun.file(
            join(folder, `afternoon-call.${camera}.png`),
          ).arrayBuffer(),
        );
        expect([...png.subarray(0, 8)]).toEqual([
          137, 80, 78, 71, 13, 10, 26, 10,
        ]);
        expect(png.readUInt32BE(16)).toBe(width);
        expect(png.readUInt32BE(20)).toBe(height);
        const pixels = decodePixels(png, width, height);
        expect(
          pixels.every((value, index) => value === pixels[index % 4]),
        ).toBe(false);
        for (const [otherCamera, otherPixels] of stills) {
          expect(
            pixels.equals(otherPixels),
            `Stills for ${camera} and ${otherCamera} have identical pixels`,
          ).toBe(false);
        }
        stills.set(camera, pixels);
      }
    },
    75_000,
  );
});

/** Decodes Chromium's 8-bit RGB or RGBA canvas PNGs to RGBA pixels. */
function decodePixels(png: Buffer, width: number, height: number) {
  expect(png[24]).toBe(8);
  expect([2, 6]).toContain(png.readUInt8(25));
  expect(png[28]).toBe(0);
  const channels = png[25] === 6 ? 4 : 3;
  const data: Buffer[] = [];
  for (let offset = 8; offset < png.length;) {
    const length = png.readUInt32BE(offset);
    if (png.toString("ascii", offset + 4, offset + 8) === "IDAT") {
      data.push(png.subarray(offset + 8, offset + 8 + length));
    }
    offset += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(data));
  const stride = width * channels + 1;
  expect(raw.length).toBe(height * stride);
  const pixels = Buffer.alloc(width * height * 4, 255);
  for (let y = 0; y < height; y++) {
    const row = y * stride;
    const filter = raw.readUInt8(row);
    for (let x = 0; x < stride - 1; x++) {
      const index = row + x + 1;
      const left = x >= channels ? raw.readUInt8(index - channels) : 0;
      const above = y > 0 ? raw.readUInt8(index - stride) : 0;
      const diagonal =
        y > 0 && x >= channels ? raw.readUInt8(index - stride - channels) : 0;
      const prediction = [
        0,
        left,
        above,
        Math.floor((left + above) / 2),
        paeth(left, above, diagonal),
      ][filter];
      if (prediction === undefined)
        throw new Error(`Unknown PNG filter ${filter}`);
      const value = (raw.readUInt8(index) + prediction) & 255;
      raw[index] = value;
      const pixel = y * width + Math.floor(x / channels);
      pixels[pixel * 4 + (x % channels)] = value;
    }
  }
  return pixels;
}

function paeth(left: number, above: number, diagonal: number) {
  const estimate = left + above - diagonal;
  const a = Math.abs(estimate - left);
  const b = Math.abs(estimate - above);
  const c = Math.abs(estimate - diagonal);
  if (a <= b && a <= c) return left;
  return b <= c ? above : diagonal;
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

  test("prints each warning and exits 0 for a file with only warnings", async () => {
    const house = await Bun.file(
      join(root, "examples/house.building.json"),
    ).json();
    house.buildings.house.stairs.newel = {
      kind: "newel",
      in: "kitchen",
      position: [1.5, 6.5],
      diameter: 1.4,
      exits: [270, 90],
      serves: ["ground", "first"],
    };
    house.buildings.house.shafts["newel-well"] = {
      outline: { circle: [1.5, 6.5, 0.7] },
      from: "ground",
      to: "first",
    };
    const file = scratchFile("shallow.building.json", JSON.stringify(house));
    const { stdout, code } = await run("validate", file);
    expect(stdout).toContain("/buildings/house/stairs/newel/exits: warning: ");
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

  test("checks a scene file as a scene, against the building file it names", async () => {
    scratchFile(
      "house.building.json",
      await Bun.file(join(root, "examples", "house.building.json")).text(),
    );
    const file = scratchFile(
      "house.scene.json",
      await Bun.file(join(root, "examples", "house.scene.json")).text(),
    );
    const { stdout, code } = await run("validate", file);
    expect(stdout).toBe("");
    expect(code).toBe(0);
  });

  test("finds a scene whose building file cannot be read", async () => {
    const file = scratchFile(
      "empty.scene.json",
      JSON.stringify({ version: 1, id: "empty", building: "x.building.json" }),
    );
    const { stdout, code } = await run("validate", file);
    expect(stdout.trim()).toBe(
      '/building: cannot read the building file "x.building.json"',
    );
    expect(code).toBe(1);
  });

  test("checks a landmark export request against the building file it names", async () => {
    const { stdout, code } = await run(
      "validate",
      "examples/priory.landmark.json",
    );
    expect({ stdout, code }).toEqual({ stdout: "", code: 0 });
  });

  test("exits 2 for a file name of no format", async () => {
    const file = scratchFile("plain.json", "{}");
    const { stdout, stderr, code } = await run("validate", file);
    expect(stdout).toBe("");
    expect(stderr.trim()).toBe(
      "The file name must end in .building.json, .scene.json or .landmark.json",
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

  test.each([
    [[]],
    [["build"]],
    [["build", "a.building.json"]],
    [["build", "a.building.json", "--out"]],
    [["build", "a.building.json", "--to", "out"]],
    [["plan", "a.building.json"]],
    [["daylight", "a.building.json", "b"]],
    [["check-packed", "folder"]],
    [["check-packed", "folder", "--near", "a.glb"]],
    [["check-packed", "folder", "--near", "a.glb", "--mid"]],
    [["check-packed", "folder", "--near", "a.glb", "--near", "b.glb"]],
    [["validate"]],
    [["validate", "a", "b"]],
    [["serve"]],
    [["serve", "a.building.json", "--port"]],
  ])("prints usage and exits 2 for %p", async (args) => {
    const { stderr, code } = await run(...args);
    expect(stderr.trim().split("\n")).toEqual([
      "Usage: precinct validate <file>",
      "       precinct build <file> --out <folder> [--look <module>] [--texture-size <pixels>] [--exteriors [--landmark <request>]]",
      "       precinct check-packed <folder> --near <file> --mid <file> [--name <name>]",
      "       precinct plan <file> --out <folder>",
      "       precinct daylight <file>",
      "       precinct serve <path>... [--host <address>] [--port <n>] [--look <module>] [--texture-size <pixels>]",
      "       precinct render <scene> --out <folder> [--browser <path>] [--browser-arg <arg>]... [--width <pixels>] [--height <pixels>] [--look <module>] [--texture-size <pixels>]",
    ]);
    expect(code).toBe(2);
  });
});

test.each([
  ["build", "missing.building.json", ["--out", "unused"]],
  ["serve", "missing.building.json", []],
  ["render", "missing.scene.json", ["--out", "unused", "--browser", "unused"]],
] as const)(
  "rejects an oversized texture size before running %s",
  async (command, file, options) => {
    const { code, stderr } = await run(
      command,
      file,
      ...options,
      "--texture-size",
      "4294967296",
    );
    expect(code).toBe(2);
    expect(stderr).toContain("--texture-size");
    expect(stderr).not.toContain("Cannot read");
  },
);

describe("precinct build", () => {
  test("writes both exteriors and reports their costs", async () => {
    const folder = mkdtempSync(join(scratch, "exteriors-"));
    const { stdout, stderr, code } = await run(
      "build",
      "examples/parish-church.building.json",
      "--exteriors",
      "--out",
      folder,
    );
    expect(stderr).toBe("");
    expect(code).toBe(0);
    for (const level of ["near", "mid"]) {
      const path = join(folder, `parish-church.${level}.glb`);
      expect(stdout).toContain(path);
      expect(await Bun.file(path).slice(0, 4).text()).toBe("glTF");
    }
    // The mid drawing is held to the smaller limits.
    expect(stdout).toMatch(
      /^near drawing: \d+ of 6000 triangles, \d+ of 12 materials$/m,
    );
    expect(stdout).toMatch(
      /^mid drawing: \d+ of 400 triangles, \d+ of 8 materials$/m,
    );
    expect(stdout).toContain("No placement record");
    expect(stdout).toContain('state "storeys"');
    expect(stdout).toContain('state "serves"');
    expect(existsSync(join(folder, "parish-church.placement.json"))).toBe(
      false,
    );
  });

  test("writes the selected look's material and caps its texture size", async () => {
    const folder = join(scratch, "custom-look");
    const { stdout, stderr, code } = await run(
      "build",
      "examples/house.building.json",
      "--look",
      "src/test-fixtures/look.ts",
      "--texture-size",
      "64",
      "--out",
      folder,
    );
    expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
    expect(stdout).toContain("Missing kind ");
    const bytes = Buffer.from(
      await Bun.file(join(folder, "house.glb")).arrayBuffer(),
    );
    const gltf = JSON.parse(
      bytes.toString("utf8", 20, 20 + bytes.readUInt32LE(12)),
    );
    expect(gltf.materials).toContainEqual(
      expect.objectContaining({
        name: "masonry",
        pbrMetallicRoughness: expect.objectContaining({
          baseColorFactor: [0.25, 0.5, 0.75, 1],
        }),
      }),
    );
    const imageView = gltf.bufferViews[gltf.images[0].bufferView];
    const png = 28 + bytes.readUInt32LE(12) + imageView.byteOffset;
    expect(bytes.readUInt32BE(png + 16)).toBe(64);
    expect(bytes.readUInt32BE(png + 20)).toBe(64);
  });

  test.each([
    ["absent", undefined, /Cannot find|Module not found/],
    [
      "throws",
      'throw new Error("Load failed\\nDetails");',
      /Load failed Details/,
    ],
    ["no-default", "export const look = {};", /default export/],
    [
      "missing-interface",
      'export default { name: "Test", materials: {}, kinds: {} };',
      /default export/,
    ],
    [
      "missing-name",
      "export default { interface: 1, materials: {}, kinds: {} };",
      /default export/,
    ],
    [
      "missing-materials",
      'export default { interface: 1, name: "Test", kinds: {} };',
      /default export/,
    ],
    [
      "missing-kinds",
      'export default { interface: 1, name: "Test", materials: {} };',
      /default export/,
    ],
    [
      "version",
      'export default { interface: 2, name: "Test", materials: {}, kinds: {} };',
      /Unsupported look interface/,
    ],
    [
      "missing-masonry",
      'export default { interface: 1, name: "Test", materials: { earth: { colour: [0, 0, 0] } }, kinds: {} };',
      /define masonry and earth/,
    ],
    [
      "missing-earth",
      'export default { interface: 1, name: "Test", materials: { masonry: { colour: [1, 1, 1] } }, kinds: {} };',
      /define masonry and earth/,
    ],
    [
      "malformed-colour",
      'export default { interface: 1, name: "Broken", materials: { masonry: {}, earth: {} }, kinds: {} };',
      /Material masonry must have a colour of three numbers from 0 to 1$/,
    ],
  ] as const)(
    "rejects the %s look with one error line",
    async (name, source, reason) => {
      const filename = `${name}.mjs`;
      const path =
        source === undefined
          ? join(scratch, filename)
          : scratchFile(filename, source);
      const { stdout, stderr, code } = await run(
        "build",
        "examples/house.building.json",
        "--out",
        scratch,
        "--look",
        path,
      );
      expect({ code, stdout }).toEqual({ code: 1, stdout: "" });
      const lines = stderr.trimEnd().split(/\r?\n/);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toStartWith(`Cannot load the look ${path}: `);
      expect(lines[0]).toMatch(reason);
    },
  );

  test("loads a standalone look from outside the repository", async () => {
    const path = scratchFile(
      "standalone look #1.mjs",
      'export default { interface: 1, name: "Test", materials: { masonry: { colour: [1, 1, 1] }, earth: { colour: [0, 0, 0] } }, kinds: {} };',
    );
    const { stdout, stderr, code } = await run(
      "build",
      "examples/house.building.json",
      "--out",
      scratch,
      "--look",
      path,
    );
    expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
    expect(stdout).toContain("Missing kind ");
  });

  test("writes the house as a binary glTF file named for the building file", async () => {
    const folder = join(scratch, "built");
    const { stdout, code } = await run(
      "build",
      "examples/house.building.json",
      "--out",
      folder,
    );
    const path = join(folder, "house.glb");
    expect(stdout.trim()).toBe(`Wrote ${path}`);
    expect(code).toBe(0);
    const bytes = new Uint8Array(await Bun.file(path).arrayBuffer());
    expect(new TextDecoder().decode(bytes.slice(0, 4))).toBe("glTF");
  });

  test("builds the parish church", async () => {
    const { stderr, code } = await run(
      "build",
      "examples/parish-church.building.json",
      "--out",
      join(scratch, "church"),
    );
    expect(stderr).toBe("");
    expect(code).toBe(0);
    expect(
      await Bun.file(join(scratch, "church", "parish-church.glb")).exists(),
    ).toBe(true);
  });

  test("prints the findings of an invalid file and exits 1", async () => {
    const file = scratchFile(
      "invalid.building.json",
      JSON.stringify({ version: 1, id: "bad", extra: true }),
    );
    const { stdout, code } = await run("build", file, "--out", scratch);
    expect(stdout.trim().split("\n")).toEqual([
      '/: missing required member "plot"',
      "/extra: unknown member",
    ]);
    expect(code).toBe(1);
  });

  test("exits 2 for a file that is not a building file", async () => {
    const { stderr, code } = await run(
      "build",
      "a.scene.json",
      "--out",
      scratch,
    );
    expect(stderr.trim()).toBe("The file name must end in .building.json");
    expect(code).toBe(2);
  });

  test("exits 2 for a file it cannot read", async () => {
    const { stderr, code } = await run(
      "build",
      join(scratch, "missing.building.json"),
      "--out",
      scratch,
    );
    expect(stderr).toStartWith("Cannot read ");
    expect(code).toBe(2);
  });
});

describe("precinct build --landmark", () => {
  const name = "distribution-tank";
  const example = join(root, "examples", `${name}.building.json`);

  /** Builds a copy of the example's exteriors, with a request beside it where one is given. */
  async function exportTank(request?: object) {
    const folder = mkdtempSync(join(scratch, "landmark-"));
    const building = join(folder, `${name}.building.json`);
    copyFileSync(example, building);
    const options: string[] = [];
    if (request !== undefined) {
      const path = join(folder, "request.landmark.json");
      writeFileSync(
        path,
        JSON.stringify({
          version: 1,
          building: `${name}.building.json`,
          ...request,
        }),
      );
      options.push("--landmark", path);
    }
    const out = join(folder, "out");
    const lines: string[] = [];
    const errors: string[] = [];
    const again = (...args: string[]) =>
      main(
        ["build", building, "--exteriors", "--out", out, ...args],
        (line) => lines.push(line),
        (line) => errors.push(line),
      );
    const code = await again(...options);
    const files = () => (existsSync(out) ? readdirSync(out).sort() : []);
    return { code, lines, errors, out, building, files, again };
  }

  const drawings = [`${name}.mid.glb`, `${name}.near.glb`];
  const placement = `${name}.placement.json`;
  const report = `${name}.report.json`;

  test("writes the placement record beside the drawings", async () => {
    const { code, errors, lines, out, files } = await exportTank({
      members: { castellum: { storeys: 1 } },
    });
    expect({ code, errors }).toEqual({ code: 0, errors: [] });
    expect(files()).toEqual([...drawings, placement, report]);
    expect(lines).toContain(`Wrote ${join(out, placement)}`);
    const record = await Bun.file(join(out, placement)).json();
    expect(checkPlacement(record)).toEqual([]);
    expect(Object.keys(record.members)).toEqual(["castellum"]);
  });

  test("writes the record without a request where nothing is open", async () => {
    const { code, files } = await exportTank();
    expect(code).toBe(0);
    expect(files()).toEqual([...drawings, placement, report]);
  });

  test("removes a record that no longer belongs to the drawings", async () => {
    const { building, out, lines, files, again } = await exportTank();
    const file = await Bun.file(building).json();
    // A second block, apart from the first, leaves the partition open.
    file.buildings.castellum.masses.block = {
      ...file.buildings.castellum.masses.drum,
      outline: { rect: [11, 11, 0.5, 0.5] },
    };
    writeFileSync(building, JSON.stringify(file));
    expect(await again()).toBe(0);
    expect(files()).toEqual([...drawings, report]);
    expect(lines).toContain(`Removed ${join(out, placement)}`);
    expect(lines.join("\n")).toContain("the member stands in 2 separate parts");
    expect(lines.join("\n")).toContain("Paths are in the request.");
  });

  test("says that no request settles a rule the building breaks", async () => {
    const { building, files, lines, again } = await exportTank();
    const file = await Bun.file(building).json();
    // A pillar of the plot is no part of the record, and rises more than 50 m above the rest of it.
    file.plot.masses = {
      pillar: {
        outline: { rect: [0.5, 10.5, 1, 1] },
        bottom: 0,
        top: 60,
        construction: "masonry.brick",
      },
    };
    writeFileSync(building, JSON.stringify(file));
    lines.length = 0;
    expect(await again()).toBe(0);
    expect(files()).toEqual([...drawings, report]);
    expect(lines[0]).toBe(
      "No placement record: the building breaks the following rules, whatever the request. Paths are in the record.",
    );
    expect(lines.join("\n")).not.toContain("--landmark");
  });

  test("leaves no file of an earlier build beside a new one when it cannot write", async () => {
    const { out, errors, files, again } = await exportTank();
    // A folder in the way of the drawing cannot be removed as a file.
    rmSync(join(out, drawings[1] as string));
    mkdirSync(join(out, drawings[1] as string));
    expect(await again()).toBe(2);
    expect(errors).toEqual([expect.stringMatching(/^Cannot write to /)]);
    expect(files()).toEqual([drawings[1] as string]);
    expect(errors[0]).not.toContain("\n");
  });

  test.each([
    [
      { members: { castellum: { storeys: 2 } } },
      "/members/castellum/storeys: the usable floors are at 1 height, fewer than 2",
    ],
    [{ members: { castellum: { height: 6 } } }, "unknown member"],
    [
      { building: "other.building.json" },
      '/building: "other.building.json" is not the building file being built',
    ],
  ])("writes nothing for the request %j", async (request, message) => {
    const { code, lines, files } = await exportTank(request);
    expect(code).toBe(1);
    expect(lines.join("\n")).toContain(message);
    expect(files()).toEqual([]);
  });

  test.each([
    ["request.json", "The request's file name must end in .landmark.json"],
    ["missing.landmark.json", "Cannot read "],
  ])("exits 2 for the request file %s", async (path, message) => {
    const { again, errors } = await exportTank();
    expect(await again("--landmark", path)).toBe(2);
    expect(errors.join()).toContain(message);
  });

  test("states the class in the report and not in the placement record", async () => {
    const plain = await exportTank();
    const { code, lines, out } = await exportTank({ class: "compound" });
    expect(code).toBe(0);
    expect(lines[0]).toMatch(/ of 13000 triangles, \d+ of 16 materials$/);
    expect(lines[1]).toMatch(/ of 800 triangles, \d+ of 10 materials$/);
    expect((await Bun.file(join(out, report)).json()).class).toBe("compound");
    expect((await Bun.file(join(plain.out, report)).json()).class).toBe(
      "standard",
    );
    expect(await Bun.file(join(out, placement)).text()).toBe(
      await Bun.file(join(plain.out, placement)).text(),
    );
  });

  test("needs --exteriors", async () => {
    const errors: string[] = [];
    const code = await main(
      ["build", example, "--out", scratch, "--landmark", "a.landmark.json"],
      () => {},
      (line) => errors.push(line),
    );
    expect(code).toBe(2);
    expect(errors[0]).toStartWith("Usage: ");
  });
});

describe("a landmark over its limits", () => {
  const building = join(root, "examples", "priory.building.json");

  // Drawing the priory takes a while, so its refusals share one pair of drawings.
  const model = once(() => modelOf(priory));
  const exteriors = exteriorSteps(model);
  testExteriorLayouts(exteriors);

  async function buildPriory(out: string, change: object) {
    const request = await Bun.file(
      join(root, "examples", "priory.landmark.json"),
    ).json();
    // The request names its building relative to its own folder.
    const folder = mkdtempSync(join(scratch, "priory-"));
    const copy = join(folder, "priory.building.json");
    copyFileSync(building, copy);
    const path = join(folder, "priory.landmark.json");
    writeFileSync(path, JSON.stringify({ ...request, ...change }));
    const draw = spyOn(exterior, "buildExteriors").mockImplementation(
      (read, look) => {
        expect(read).toEqual(model());
        expect(look).toBe(plain);
        return exteriors.pair();
      },
    );
    try {
      const outcome = await buildExteriors(copy, out, "--landmark", path);
      expect(draw).toHaveBeenCalledTimes(1);
      return outcome;
    } finally {
      draw.mockRestore();
    }
  }

  async function buildExteriors(path: string, out: string, ...more: string[]) {
    const lines: string[] = [];
    const code = await main(
      ["build", path, "--exteriors", "--out", out, ...more],
      (line) => lines.push(line),
      () => {},
    );
    return {
      code,
      lines,
      files: existsSync(out) ? readdirSync(out).sort() : [],
    };
  }

  test.each([
    ["states no class", undefined],
    ["states too small a class", "standard"],
  ])("is refused if its request %s", async (_, name) => {
    const { code, lines, files } = await buildPriory(
      join(scratch, `priory-${name}`),
      { class: name },
    );
    expect(code).toBe(1);
    expect(files).toEqual([]);
    const text = lines.join("\n");
    expect(text).toMatch(
      /^near drawing: \d+ triangles, over the standard limit of 6000$/m,
    );
    expect(text).toMatch(
      /^mid drawing: \d+ triangles, over the standard limit of 400$/m,
    );
    expect(text).toMatch(
      /^mid drawing: 9 materials, over the standard limit of 8$/m,
    );
    expect(text).toMatch(
      /^Triangles in the near drawing by feature: nave-lancet \d+, .+ and \d+ more$/m,
    );
    expect(text).toMatch(
      /^Triangles in the mid drawing by material: masonry \d+, /m,
    );
    expect(text.includes('"class": "compound"')).toBe(name === undefined);
    expect(lines.at(-1)).toBe(
      "Nothing was written. Use --exteriors without --landmark to write the drawings.",
    );
  });

  test("says that the files of an earlier build are unchanged if it is refused", async () => {
    const folder = join(scratch, "priory-earlier");
    mkdirSync(folder);
    writeFileSync(join(folder, "priory.placement.json"), "earlier");
    const { code, lines, files } = await buildPriory(folder, {
      class: "standard",
    });
    expect(code).toBe(1);
    expect(files).toEqual(["priory.placement.json"]);
    expect(lines.at(-1)).toBe(
      `Nothing was written. The files of an earlier build in ${folder} are unchanged. Use --exteriors without --landmark to write the drawings.`,
    );
  });

  test("is written without a request, with its report", async () => {
    // A range of rooms with enough round columns beside it to go over a limit.
    const file = range();
    Object.assign(file.buildings, {
      stoa: {
        origin: [2, 17],
        levels: { stylobate: 0 },
        masses: Object.fromEntries(
          Array.from({ length: 8 }, (_, i) => [
            `column-${i}`,
            {
              outline: { circle: [2 * i, 0, 0.4] },
              bottom: 0,
              top: 3,
            },
          ]),
        ),
      },
    });
    const path = join(scratch, "columns.building.json");
    writeFileSync(path, JSON.stringify(file));
    const { code, lines, files } = await buildExteriors(
      path,
      join(scratch, "columns"),
    );
    expect(code).toBe(0);
    expect(files).toEqual([
      "columns.mid.glb",
      "columns.near.glb",
      "columns.report.json",
    ]);
    expect(lines.join("\n")).toContain("over the standard limit of 400");
  });
});

describe("precinct check-packed", () => {
  const folder = join(scratch, "check-packed");
  const near = join(folder, "packed", "near.glb");
  const mid = join(folder, "packed", "mid.glb");

  beforeAll(async () => {
    const example = join(root, "examples", "distribution-tank.building.json");
    const code = await main(
      ["build", example, "--exteriors", "--out", folder],
      () => {},
    );
    expect(code).toBe(0);
    mkdirSync(join(folder, "packed"));
    for (const [level, path] of [
      ["near", near],
      ["mid", mid],
    ] as const) {
      const file = Bun.file(join(folder, `distribution-tank.${level}.glb`));
      writeFileSync(path, pack(await file.bytes()));
    }
  });

  async function check(from: string, ...args: string[]) {
    const lines: string[] = [];
    const errors: string[] = [];
    const code = await main(
      ["check-packed", from, ...args],
      (line) => lines.push(line),
      (line) => errors.push(line),
    );
    return { code, lines, errors };
  }

  test("passes a sound pair and reports what it uses", async () => {
    const sound = await check(folder, "--near", near, "--mid", mid);
    expect(sound).toEqual({
      code: 0,
      errors: [],
      lines: [
        expect.stringMatching(
          /^near drawing: \d+ of 6000 triangles, \d+ of 12 materials$/,
        ),
        expect.stringMatching(
          /^mid drawing: \d+ of 400 triangles, \d+ of 8 materials$/,
        ),
        expect.stringMatching(
          /^packed pair: \d+ of 128000 bytes to download, \d+ of 900000 bytes in memory$/,
        ),
      ],
    });
  });

  test("exits 0 for a pair with warnings only", async () => {
    const warned = join(folder, "packed", "warned.glb");
    const file = Bun.file(join(folder, "distribution-tank.near.glb"));
    writeFileSync(
      warned,
      pack(await file.bytes(), (json) => {
        const [{ attributes }] = json.meshes[0].primitives;
        attributes.COLOR_0 = json.accessors.length;
        const normals = json.accessors[attributes.NORMAL];
        json.accessors.push({ ...normals, componentType: 5121 });
      }),
    );
    const { code, lines } = await check(folder, "--near", warned, "--mid", mid);
    expect(code).toBe(0);
    expect(lines.slice(3)).toEqual([
      expect.stringMatching(
        /^warning: near drawing: vertex colours that .+: \S+$/,
      ),
    ]);
  });

  test("exits 1 for a pair that does not match", async () => {
    expect(await check(folder, "--near", mid, "--mid", near)).toEqual({
      code: 1,
      errors: [],
      lines: ["the packed near and mid drawings are the wrong way round"],
    });
  });

  test("exits 2 for a file it cannot read", async () => {
    const missing = join(folder, "missing.glb");
    const { code, errors } = await check(
      folder,
      "--near",
      missing,
      "--mid",
      mid,
    );
    expect(code).toBe(2);
    expect(errors).toEqual([
      expect.stringContaining(`Cannot read ${missing}: `),
    ]);
  });

  test("needs a complete export", async () => {
    const partial = mkdtempSync(join(scratch, "partial-"));
    const pair = ["--near", near, "--mid", mid];
    expect((await check(partial, ...pair)).errors).toEqual([
      expect.stringContaining("has no export report"),
    ]);
    const report = "distribution-tank.report.json";
    copyFileSync(join(folder, report), join(partial, report));
    const { code, errors } = await check(partial, ...pair);
    expect(code).toBe(2);
    expect(errors[0]).toContain("distribution-tank.placement.json");
  });

  test("asks which export to use where there are several", async () => {
    const several = mkdtempSync(join(scratch, "several-"));
    for (const file of readdirSync(folder)) {
      if (!file.startsWith("distribution-tank")) continue;
      for (const name of ["a", "b"])
        copyFileSync(
          join(folder, file),
          join(several, file.replace("distribution-tank", name)),
        );
    }
    const pair = ["--near", near, "--mid", mid];
    const { code, errors } = await check(several, ...pair);
    expect(code).toBe(2);
    expect(errors[0]).toContain("more than one export: a, b.");
    expect((await check(several, ...pair, "--name", "b")).code).toBe(0);
  });
});

describe("precinct daylight", () => {
  test("prints the daylight in each room of a building", async () => {
    const { stdout, code } = await run(
      "daylight",
      "examples/house.building.json",
    );
    const lines = stdout.trim().split("\n");
    expect(lines.slice(0, 3)).toEqual([
      "No daylight:",
      "  cellar",
      "Farthest from daylight:",
    ]);
    expect(lines.at(-1)).toBe(
      "4 of 5 rooms have daylight of their own, 0 borrow it and 1 have none",
    );
    expect(code).toBe(0);
  });

  test("prints the findings of an invalid file and exits 1", async () => {
    const file = scratchFile(
      "invalid-daylight.building.json",
      JSON.stringify({ version: 1, id: "bad", extra: true }),
    );
    const { stdout, code } = await run("daylight", file);
    expect(stdout).toContain("/extra: unknown member");
    expect(code).toBe(1);
  });
});

describe("precinct plan", () => {
  test("writes a plan of each level, named for the file, the holder and the level", async () => {
    const folder = join(scratch, "plans");
    const { stdout, code } = await run(
      "plan",
      "examples/house.building.json",
      "--out",
      folder,
    );
    const names = [
      "town-house.street",
      "house.basement",
      "house.ground",
      "house.first",
      "house.eaves",
    ].map((n) => join(folder, `house.${n}.svg`));
    expect(stdout.trim().split("\n")).toEqual(names.map((n) => `Wrote ${n}`));
    expect(code).toBe(0);
    expect(await Bun.file(names[2] as string).text()).toContain(">hall</text>");
  });

  test("prints the findings of an invalid file and exits 1", async () => {
    const file = scratchFile(
      "invalid-plan.building.json",
      JSON.stringify({ version: 1, id: "bad", extra: true }),
    );
    const { stdout, code } = await run("plan", file, "--out", scratch);
    expect(stdout.trim().split("\n")).toEqual([
      '/: missing required member "plot"',
      "/extra: unknown member",
    ]);
    expect(code).toBe(1);
  });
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

  test("returns 2 for a file name of neither format", async () => {
    const { err, code } = await runMain("validate", "plain.json");
    expect(err).toEqual([
      "The file name must end in .building.json, .scene.json or .landmark.json",
    ]);
    expect(code).toBe(2);
  });

  test("builds the house into a new folder and returns 0", async () => {
    const folder = join(scratch, "main-built", "nested");
    const { out, err, code } = await runMain(
      "build",
      join(root, "examples", "house.building.json"),
      "--out",
      folder,
    );
    const path = join(folder, "house.glb");
    expect(err).toEqual([]);
    expect(out).toEqual([`Wrote ${path}`]);
    expect(code).toBe(0);
    const bytes = new Uint8Array(await Bun.file(path).arrayBuffer());
    expect(new TextDecoder().decode(bytes.slice(0, 4))).toBe("glTF");
  });

  test("names what is not built yet and returns 1", async () => {
    const folder = join(scratch, "main-church");
    const file = structuredClone(church);
    Object.assign(file.buildings.church.roofs["main-roof"], {
      parapet: { kind: "parapet", height: 1 },
    });
    const path = scratchFile(
      "parish-church.building.json",
      JSON.stringify(file),
    );
    const { err, code } = await runMain("build", path, "--out", folder);
    expect(err).toHaveLength(1);
    expect(err[0]).toStartWith("The layout does not build these yet:");
    expect(err[0]).toContain("main-roof: a parapet on a roof");
    expect(code).toBe(1);
    expect(await Bun.file(join(folder, "parish-church.glb")).exists()).toBe(
      false,
    );
  });

  test("writes the findings of an invalid building file instead of building it", async () => {
    const file = scratchFile(
      "main-invalid.building.json",
      JSON.stringify({ version: 1, id: "bad", extra: true }),
    );
    const { out, code } = await runMain("build", file, "--out", scratch);
    expect(out).toEqual([
      '/: missing required member "plot"',
      "/extra: unknown member",
    ]);
    expect(code).toBe(1);
  });

  test("returns 2 for building a file that is not a building file", async () => {
    const { err, code } = await runMain(
      "build",
      "a.scene.json",
      "--out",
      scratch,
    );
    expect(err).toEqual(["The file name must end in .building.json"]);
    expect(code).toBe(2);
  });

  test("returns 2 for building a file it cannot read", async () => {
    const { err, code } = await runMain(
      "build",
      join(scratch, "absent.building.json"),
      "--out",
      scratch,
    );
    expect(err[0]).toStartWith("Cannot read ");
    expect(code).toBe(2);
  });

  test("returns 2 for a build with no output folder", async () => {
    const { err, code } = await runMain(
      "build",
      "a.building.json",
      "--to",
      "x",
    );
    expect(err[0]).toBe("Usage: precinct validate <file>");
    expect(code).toBe(2);
  });

  test("returns 2 for an unknown command", async () => {
    const { err, code } = await runMain("unknown");
    expect(err).toEqual([
      "Usage: precinct validate <file>",
      "       precinct build <file> --out <folder> [--look <module>] [--texture-size <pixels>] [--exteriors [--landmark <request>]]",
      "       precinct check-packed <folder> --near <file> --mid <file> [--name <name>]",
      "       precinct plan <file> --out <folder>",
      "       precinct daylight <file>",
      "       precinct serve <path>... [--host <address>] [--port <n>] [--look <module>] [--texture-size <pixels>]",
      "       precinct render <scene> --out <folder> [--browser <path>] [--browser-arg <arg>]... [--width <pixels>] [--height <pixels>] [--look <module>] [--texture-size <pixels>]",
    ]);
    expect(code).toBe(2);
  });

  for (const options of [
    [],
    ["--port"],
    ["--port", "eighty"],
    ["--port", "65536"],
    ["--port", "1", "--port", "2"],
    ["--host", "a", "--host", "b"],
    ["--out", "x"],
  ]) {
    test(`returns 2 for serve ${options.join(" ")}`.trimEnd(), async () => {
      const args = [
        "serve",
        ...(options.length > 0 ? ["a.building.json"] : []),
      ];
      const { err, code } = await runMain(...args, ...options);
      expect(err[0]).toBe("Usage: precinct validate <file>");
      expect(code).toBe(2);
    });
  }

  test("returns 2 when the viewer cannot listen on its port", async () => {
    const taken = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response(),
    });
    try {
      const { err, code } = await runMain(
        "serve",
        join(root, "examples", "house.building.json"),
        "--host",
        "127.0.0.1",
        "--port",
        String(taken.port),
      );
      expect(err).toHaveLength(1);
      expect(err[0]).toStartWith("Cannot serve: ");
      expect(code).toBe(2);
    } finally {
      await taken.stop(true);
    }
  });

  test("returns 2 for serving a file that is not a building or scene file", async () => {
    const { err, code } = await runMain("serve", "a.json");
    expect(err).toEqual([
      "Expected a folder or a file ending in .building.json or .scene.json",
    ]);
    expect(code).toBe(2);
  });
});

describe("precinct serve", () => {
  test("forwards the look and includes missing kinds in the findings", async () => {
    const viewerPackage = "precinct-viewer";
    const viewer = await import(viewerPackage);
    const serve = viewer.serve;
    const file = join(root, "examples", "house.building.json");
    const host = "127.0.0.1";
    const log = () => {};
    const serveSpy = spyOn(viewer, "serve").mockImplementation(serve);
    try {
      const code = await main(
        [
          "serve",
          file,
          "--look",
          lookPath,
          "--host",
          host,
          "--port",
          "0",
          "--texture-size",
          "64",
        ],
        log,
      );
      const running = await serveSpy.mock.results[0]?.value;
      try {
        expect(code).toBe(0);
        expect(serveSpy.mock.calls).toEqual([
          [[file], { host, port: 0, look: testLook, textureSize: 64, log }],
        ]);
        const findings = running.report.findings;
        expect(findings).toContainEqual(
          expect.stringMatching(/^Missing kind /),
        );
        expect((await running.rebuild()).findings).toEqual(findings);
      } finally {
        await running?.stop();
      }
    } finally {
      serveSpy.mockRestore();
    }
  });

  test("serves the viewer for a building file until it is stopped", async () => {
    const child = Bun.spawn(
      [
        "bun",
        cli,
        "serve",
        "examples/house.building.json",
        "--host",
        "127.0.0.1",
        "--port",
        "0",
      ],
      { cwd: root, stdout: "pipe", stderr: "pipe" },
    );
    try {
      const reader = child.stdout
        .pipeThrough(new TextDecoderStream())
        .getReader();
      let text = "";
      let url: string | undefined;
      while (url === undefined) {
        const { value, done } = await reader.read();
        if (done) throw new Error(`precinct serve stopped: ${text}`);
        text += value;
        url = text.match(/ at (http:\/\/\S+)/)?.[1];
      }
      expect(text).toContain("Built house.building.json");
      expect(text).toContain(
        "Serving examples/house.building.json at http://127.0.0.1:",
      );
      const response = await fetch(new URL("/model.glb", url));
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("model/gltf-binary");
    } finally {
      child.kill();
      await child.exited;
    }
  }, 30_000);
});

test.each(["serve", "render"] as const)(
  "reports a look load failure from %s",
  async (command) => {
    const path = scratchFile(
      `invalid-${command}-look.mjs`,
      "throw Object.create(null);",
    );
    const errors: string[] = [];
    const args =
      command === "serve"
        ? ["examples/house.building.json"]
        : [
            "examples/house.scene.json",
            "--out",
            scratch,
            "--browser",
            "browser",
          ];
    expect(
      await main(
        [command, ...args, "--look", path],
        () => {},
        (line) => errors.push(line),
      ),
    ).toBe(1);
    expect(errors).toEqual([
      `Cannot load the look ${path}: Module loading failed`,
    ]);
  },
);

describe("addressesOf", () => {
  const info = (address: string, family: string, internal = false) => ({
    address,
    family,
    internal,
  });
  const interfaces = {
    loopback: [info("127.0.0.1", "IPv4", true)],
    ethernet: [info("192.168.1.20", "IPv4"), info("fe80::1", "IPv6")],
    wifi: [info("10.0.0.5", "IPv4")],
  };

  test("gives the address of a server on one address", () => {
    expect(addressesOf(new URL("http://localhost:8080/"), interfaces)).toEqual([
      "http://localhost:8080/",
    ]);
  });

  for (const host of ["0.0.0.0", "[::]"]) {
    test(`gives localhost and the network addresses for ${host}`, () => {
      expect(addressesOf(new URL(`http://${host}:8080/`), interfaces)).toEqual([
        "http://localhost:8080/",
        "http://192.168.1.20:8080/",
        "http://10.0.0.5:8080/",
      ]);
    });
  }
});

describe("checkerFor", () => {
  test("checks a building file as a building", async () => {
    expect(await checkerFor("a.building.json")?.("{")).toHaveLength(1);
  });

  test("checks a scene file against its building file", async () => {
    const check = checkerFor(join(root, "examples", "a.scene.json"));
    const scene = (building: string, figure: object) =>
      JSON.stringify({
        version: 1,
        id: "a",
        building,
        figures: { it: figure },
      });
    expect(await check?.(scene("house.building.json", { in: "hall" }))).toEqual(
      [],
    );
    expect(
      (await check?.(scene("house.building.json", { in: "attic" })))?.map(
        (f) => f.message,
      ),
    ).toEqual(['unknown space "attic"']);
    expect(await check?.("{}")).toHaveLength(3);
  });

  test("finds a scene whose building file has errors", async () => {
    const building = scratchFile(
      "faulty.building.json",
      JSON.stringify({ version: 1, id: "faulty" }),
    );
    const check = checkerFor(join(dirname(building), "a.scene.json"));
    const text = JSON.stringify({
      version: 1,
      id: "a",
      building: "faulty.building.json",
    });
    expect((await check?.(text))?.map((f) => f.message)).toEqual([
      'the building file "faulty.building.json" has errors',
    ]);
  });

  test("checks a landmark export request against its building file", async () => {
    const check = checkerFor(join(root, "examples", "a.landmark.json"));
    const messages = async (request: object) =>
      (await check?.(JSON.stringify({ version: 1, ...request })))?.map(
        formatFinding,
      );
    const building = "distribution-tank.building.json";
    expect(await messages({ building })).toEqual([]);
    expect(
      await messages({ building, members: { castellum: { datum: 1 } } }),
    ).toEqual([
      "/members/castellum/datum: floor zero is at 0 m, the lowest usable floor above the ground",
    ]);
    expect(await messages({ building: "x.building.json" })).toEqual([
      '/building: cannot read the building file "x.building.json"',
    ]);
    expect(await messages({})).toEqual([
      '/: missing required member "building"',
    ]);
  });

  test("has no check for a file of no format", () => {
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

  test("marks a warning", () => {
    expect(
      formatFinding({
        category: "consistency",
        message: "the stair's treads are shallow",
        feature: "newel",
        path: "/buildings/house/stairs/newel/exits",
        severity: "warning",
      }),
    ).toBe(
      "/buildings/house/stairs/newel/exits: warning: the stair's treads are shallow (newel)",
    );
  });

  test("gives the message alone where there is no path", () => {
    expect(formatFinding({ category: "schema", message: "Invalid JSON" })).toBe(
      "Invalid JSON",
    );
  });
});
