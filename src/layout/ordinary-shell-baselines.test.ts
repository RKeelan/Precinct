import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import house from "../../examples/house.building.json";
import { parseBuilding } from "../format/parse.ts";
import { exactJsonDigest } from "../test-golden.ts";
import {
  baselineUpdateHint,
  formatShellBaselines,
  ordinaryShellCases,
  shellBaseline,
} from "./test-shell-baselines.ts";

const script = fileURLToPath(
  new URL("../../scripts/update-shell-baselines.ts", import.meta.url),
);

test.each(["house", "parish-church"])(
  "%s shell keys are independent of source line endings",
  async (name) => {
    const path = new URL(
      `../../examples/${name}.building.json`,
      import.meta.url,
    );
    const lf = (await Bun.file(path).text()).replaceAll("\r\n", "\n");
    const digestOf = (text: string) => {
      const parsed = parseBuilding(text);
      if (!parsed.ok) throw new Error(`${name} did not parse`);
      return exactJsonDigest(parsed.file);
    };
    const key = digestOf(lf);
    expect(digestOf(lf.replaceAll("\n", "\r\n"))).toBe(key);
    const baseline = await Bun.file(
      new URL("./ordinary-shell-baselines.txt", import.meta.url),
    ).text();
    expect(baseline).toContain(`\n${key} full `);
  },
);

test("the ordinary shell baseline file matches the regeneration script", async () => {
  const result = Bun.spawnSync([process.execPath, script, "--stdout"]);
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  const file = Bun.file(
    new URL("./ordinary-shell-baselines.txt", import.meta.url),
  );
  const expected = formatShellBaselines(await ordinaryShellCases());
  expect(await file.text(), baselineUpdateHint).toBe(expected);
  expect(result.stdout.toString()).toBe(expected);
}, 120_000);

test("baseline regeneration follows a widened house with stale GLB expectations", async () => {
  const preload = fileURLToPath(
    new URL("../test-fixtures/widen-house.ts", import.meta.url),
  );
  const result = Bun.spawnSync([
    process.execPath,
    "--preload",
    preload,
    script,
    "--stdout",
  ]);
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  const [input, , shell] = shellBaseline(["full", house]).split(" ");
  const rows = result.stdout
    .toString()
    .split("\n")
    .filter((line) => line && !line.startsWith("#"));
  expect(rows).toHaveLength((await ordinaryShellCases()).length);
  expect(
    rows.some(
      (row) => row.startsWith(`${input} `) || row.endsWith(` ${shell}`),
    ),
  ).toBe(false);
}, 120_000);
