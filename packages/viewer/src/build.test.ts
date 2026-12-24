import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type BuildingFile,
  build,
  type model as m,
  parseBuilding,
  plainLook,
  resolve,
} from "precinct";
import { aloneFile, buildAlone, buildFile } from "./build.ts";
import * as floorLabels from "./floor-labels.ts";

// The function itself, which the tests that stand in for it still call.
const { layoutWithLabels } = floorLabels;
const examples = join(import.meta.dir, "..", "..", "..", "examples");
const scratch = mkdtempSync(join(tmpdir(), "precinct-viewer-build-"));

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function scratchFile(name: string, text: string): string {
  const path = join(scratch, name);
  writeFileSync(path, text);
  return path;
}

async function churchWithParapet() {
  const file = await fileOf("parish-church.building.json");
  const roof = file.buildings?.church?.roofs?.["main-roof"];
  if (!roof) throw new Error("Missing church roof");
  Object.assign(roof, { parapet: { kind: "parapet", height: 1 } });
  return file;
}

describe("buildFile", () => {
  test("builds the house as a binary glTF file with its record of pieces", async () => {
    const outcome = await buildFile(join(examples, "house.building.json"));
    if (!outcome.built) throw new Error(outcome.findings.join("\n"));
    for (const key of ["", "house"]) {
      const glb = outcome.glbs.get(key) as Uint8Array;
      expect(new TextDecoder().decode(glb.subarray(0, 4))).toBe("glTF");
    }
    expect(outcome.subjects.map((s) => s.id)).toEqual([null, "house"]);
    expect(outcome.subjects.every((s) => s.owners === undefined)).toBe(true);
    expect(outcome.pieces.length).toBeGreaterThan(0);
    expect(outcome.pieces).toContainEqual(
      expect.objectContaining({ feature: "cellar", part: "ceiling" }),
    );
    expect(outcome.findings).toEqual([]);
  });

  describe("with the parish church", () => {
    // Each of its two layouts takes a while, so each is made in a test of its own.
    const layouts: [m.BuildingModel, ReturnType<typeof layoutWithLabels>][] =
      [];

    test.each([
      ["in its churchyard", (file: BuildingFile) => file],
      ["alone", (file: BuildingFile) => aloneFile(file, "church")],
    ])("lays it out %s", async (_, change) => {
      const file = change(await fileOf("parish-church.building.json"));
      const model = resolve(file).building;
      const made = layoutWithLabels(model);
      expect(made.labels.length).toBeGreaterThan(0);
      layouts.push([model, made]);
    });

    test("builds it alone and in its churchyard", async () => {
      const layOut = spyOn(floorLabels, "layoutWithLabels").mockImplementation(
        (model) => {
          const made = layouts.find(([of]) => Bun.deepEquals(of, model));
          return made === undefined ? layoutWithLabels(model) : made[1];
        },
      );
      try {
        const outcome = await buildFile(
          join(examples, "parish-church.building.json"),
        );
        if (!outcome.built) throw new Error(outcome.findings.join("\n"));
        expect(outcome.glbs.has("")).toBe(true);
        expect(outcome.glbs.has("church")).toBe(true);
        expect(outcome.findings).toEqual([]);
        expect(layOut).toHaveBeenCalledTimes(2);
      } finally {
        layOut.mockRestore();
      }
    });
  });

  test("lists what the layout does not build yet", async () => {
    const outcome = await buildFile(
      scratchFile(
        "parapet.building.json",
        JSON.stringify(await churchWithParapet()),
      ),
    );
    expect(outcome.built).toBe(false);
    expect(outcome.findings).toContain(
      "Not built yet: a parapet on a roof (main-roof)",
    );
  });

  test("gives the validator's findings for a file that is not valid", async () => {
    const path = scratchFile(
      "bad.building.json",
      JSON.stringify({ version: 1, id: "bad", extra: true }),
    );
    expect(await buildFile(path)).toEqual({
      built: false,
      findings: ['/: missing required member "plot"', "/extra: unknown member"],
    });
  });

  test("gives the parse error for a file that is not JSON", async () => {
    const path = scratchFile("broken.building.json", "{ ,");
    const outcome = await buildFile(path);
    expect(outcome.built).toBe(false);
    expect(outcome.findings).toHaveLength(1);
    expect(outcome.findings[0]).toStartWith("Invalid JSON");
  });

  test("says when the file cannot be read, naming it by its label", async () => {
    const path = join(scratch, "absent.building.json");
    expect(await buildFile(path)).toEqual({
      built: false,
      findings: ["Cannot read absent.building.json (ENOENT)"],
    });
    expect(
      await buildFile(path, { label: "plans/absent.building.json" }),
    ).toEqual({
      built: false,
      findings: ["Cannot read plans/absent.building.json (ENOENT)"],
    });
  });

  test("lists the kinds the look does not have, and still builds", async () => {
    const look = { ...plainLook, kinds: {} };
    const outcome = await buildFile(join(examples, "house.building.json"), {
      look,
    });
    expect(outcome.built).toBe(true);
    expect(outcome.findings).toContain(
      "Missing kind well (yard-well): the look has no such kind",
    );
  });

  test("says when the builder fails", async () => {
    const kinds = new Proxy(
      {},
      {
        get() {
          throw new Error("no kinds");
        },
      },
    );
    const outcome = await buildFile(join(examples, "house.building.json"), {
      look: { ...plainLook, kinds },
    });
    expect(outcome).toMatchObject({
      built: false,
      findings: ["The builder failed: no kinds"],
    });
    // The file has no errors, so a scene can still be checked against its model.
    expect(outcome.built ? undefined : outcome.model?.id).toBe("town-house");
  });
});

const fileOf = async (name: string) =>
  (await Bun.file(join(examples, name)).json()) as BuildingFile;

/**
 * Two terraced houses on one plot, each with a party wall on the plot's edge and an ordinary wall
 * between them, since a party wall has no space on its far side, and a door to the street in each
 * building that `doors` names.
 */
function terrace(
  doors: readonly string[],
  author?: "west" | "east",
  reversed = false,
  floor = 0,
): string {
  const house = (id: string, x: number, party: number) => {
    const edges: (string | null)[] = [null, null, null, null];
    edges[party] = "party";
    if (id === author) edges[party === 3 ? 1 : 3] = "brick";
    return {
      origin: [x, 1],
      levels: { ground: floor, eaves: floor + 3 },
      spaces: {
        [`${id}-room`]: {
          level: "ground",
          outline: { rect: [0, 0, 4.8, 5] },
          edges,
          ceiling: "roof",
        },
      },
      roofs: {
        [`${id}-roof`]: {
          kind: "flat.lead",
          outline: { rect: [0, 0, 4.8, 5] },
          eaves: "eaves",
        },
      },
      ...(doors.includes(id)
        ? {
            openings: {
              [`${id}-door`]: {
                on: `${id}-room`,
                edge: 0,
                at: 2.4,
                width: 0.9,
                height: 2,
                kind: "door.plank",
                entrance: true,
              },
            },
          }
        : {}),
    };
  };
  return JSON.stringify({
    version: 1,
    id: "terrace",
    types: {
      walls: {
        brick: { construction: "masonry.brick", thickness: 0.4 },
        party: { construction: "masonry.brick", thickness: 0.4, party: true },
      },
    },
    defaults: { wall: "brick", surface: "timber" },
    plot: {
      outline: { rect: [0, 0, 10, 8] },
      frontage: [0],
      surface: "earth",
      levels: { street: 0 },
    },
    buildings: Object.fromEntries(
      (reversed ? ["east", "west"] : ["west", "east"]).map((id) => [
        id,
        id === "west" ? house(id, 0.2, 3) : house(id, 5, 1),
      ]),
    ),
  });
}

describe("buildFile's buildings alone", () => {
  test("shared wall faces identify the space their normals point into in either authoring order", () => {
    for (const author of ["west", "east"] as const) {
      for (const reversed of [false, true]) {
        for (const floor of [0, 3, 6]) {
          const parsed = parseBuilding(
            terrace(["west", "east"], author, reversed, floor),
          );
          if (!parsed.ok) throw new Error("The terrace does not parse");
          const result = build(
            resolve(parsed.file).building,
            plainLook,
            "full",
          );
          const feature = author === "west" ? "west-room:1" : "east-room:3";
          const faced = new Set<string>();
          for (const piece of result.pieces) {
            if (piece.feature !== feature || piece.part !== "wall") continue;
            const buffer = result.buffers[piece.material];
            if (buffer === undefined) throw new Error("Missing wall buffer");
            for (const index of buffer.indices.slice(
              piece.start,
              piece.start + piece.count,
            )) {
              const nx = buffer.normals[index * 3] ?? 0;
              if (Math.abs(nx) < 0.99) continue;
              const space = nx > 0 ? "east-room" : "west-room";
              expect(piece.facingSpace).toBe(space);
              faced.add(space);
            }
          }
          expect(faced).toEqual(new Set(["west-room", "east-room"]));
        }
      }
    }
  });
  test("builds each of two buildings that share a wall alone, with its party wall's far face", async () => {
    const text = terrace(["west", "east"]);
    const outcome = await buildFile(scratchFile("terrace.building.json", text));
    if (!outcome.built) throw new Error(outcome.findings.join("\n"));
    expect(outcome.findings).toEqual([]);
    expect([...outcome.glbs.keys()]).toEqual(["", "west", "east"]);
    expect(outcome.subjects.every((s) => s.owners === undefined)).toBe(true);
    for (const [id, party, shared] of [
      ["west", "west-room:3", "west-room:1"],
      ["east", "east-room:1", "east-room:3"],
    ] as const) {
      const file = JSON.parse(text) as BuildingFile;
      const alone = await buildAlone(file, id, plainLook);
      if ("reason" in alone) throw new Error(alone.reason);
      expect(alone.subject.plot).toBe("terrace");
      const parsed = parseBuilding(JSON.stringify(aloneFile(file, id)));
      if (!parsed.ok) throw new Error("The file does not parse");
      const model = build(resolve(parsed.file).building, plainLook, "full");
      const parts = model.pieces
        .filter((p) => p.feature === party || p.feature === shared)
        .map((p) => `${p.feature} ${p.part} ${p.side}`);
      // The party wall's far face on the plot's edge, and both faces of the wall between the two
      // houses, which nothing stands against without the other.
      expect(parts).toContain(`${party} party outside`);
      expect(parts).toContain(`${shared} wall inside`);
      expect(parts).toContain(`${shared} wall outside`);
    }
  });

  test("draws a building from the whole precinct where it does not build alone", async () => {
    const outcome = await buildFile(
      scratchFile("terrace-one.building.json", terrace(["west"])),
    );
    if (!outcome.built) throw new Error(outcome.findings.join("\n"));
    expect(outcome.findings).toEqual([
      expect.stringMatching(
        /^Showing east from the whole precinct: it does not build alone \(.*no entrance/,
      ),
    ]);
    expect([...outcome.glbs.keys()]).toEqual(["", "west"]);
    const east = outcome.subjects.find((s) => s.id === "east");
    expect(east?.owners?.["east-room:1"]).toBe("east");
    expect(east?.owners?.["west-room:3"]).toBe("west");
    expect(east?.plot).toBeUndefined();
    expect(
      outcome.subjects.find((s) => s.id === "west")?.owners,
    ).toBeUndefined();
  });
});

describe("aloneFile", () => {
  test("keeps the plot's ground and levels and the one building, and nothing else", async () => {
    const file = await fileOf("house.building.json");
    const alone = aloneFile(file, "house");
    expect(alone.plot).toEqual({
      outline: file.plot.outline,
      frontage: file.plot.frontage,
      surface: "earth",
      levels: { street: 0 },
    });
    expect(Object.keys(alone.buildings ?? {})).toEqual(["house"]);
    expect(alone.types).toEqual(file.types);
  });

  test("keeps the plot's name and north, and holds no building it does not have", async () => {
    const file = await fileOf("house.building.json");
    const named = { ...file, plot: { ...file.plot, name: "Lot", north: 10 } };
    expect(aloneFile(named, "house").plot).toMatchObject({
      name: "Lot",
      north: 10,
    });
    expect(aloneFile(file, "shed").buildings).toEqual({});
  });
});

describe("buildAlone", () => {
  test("says why a building does not build alone", async () => {
    const church = await buildAlone(
      await churchWithParapet(),
      "church",
      plainLook,
    );
    expect(church).toEqual({
      reason: expect.stringMatching(/^not built yet: /),
    });
    const house = await fileOf("house.building.json");
    const leaning = {
      ...house,
      buildings: {
        house: {
          ...house.buildings?.house,
          openings: { gate: { on: "yard-wall", width: 1 } },
        },
      },
    } as unknown as BuildingFile;
    expect(await buildAlone(leaning, "house", plainLook)).toEqual({
      reason: expect.any(String),
    });
  });
});
