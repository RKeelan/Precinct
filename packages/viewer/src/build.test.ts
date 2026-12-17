import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { plainLook } from "precinct";
import { buildFile } from "./build.ts";

const examples = join(import.meta.dir, "..", "..", "..", "examples");
const scratch = mkdtempSync(join(tmpdir(), "precinct-viewer-build-"));

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function scratchFile(name: string, text: string): string {
  const path = join(scratch, name);
  writeFileSync(path, text);
  return path;
}

describe("buildFile", () => {
  test("builds the house as a binary glTF file with its record of pieces", async () => {
    const outcome = await buildFile(join(examples, "house.building.json"));
    if (!outcome.built) throw new Error(outcome.findings.join("\n"));
    expect(new TextDecoder().decode(outcome.glb.subarray(0, 4))).toBe("glTF");
    expect(outcome.pieces.length).toBeGreaterThan(0);
    expect(outcome.pieces).toContainEqual(
      expect.objectContaining({ feature: "cellar", part: "ceiling" }),
    );
    expect(outcome.findings).toEqual([]);
  });

  test("lists what the layout does not build yet", async () => {
    const outcome = await buildFile(
      join(examples, "parish-church.building.json"),
    );
    expect(outcome.built).toBe(false);
    expect(outcome.findings).toContain("Not built yet: a mass (stair-turret)");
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
    expect(outcome.findings).toContain("Missing kind well (yard-well)");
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
    expect(outcome).toEqual({
      built: false,
      findings: ["The builder failed: no kinds"],
    });
  });
});
