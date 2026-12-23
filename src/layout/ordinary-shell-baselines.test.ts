import { describe, expect, test } from "bun:test";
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

/** Runs the regeneration script, and gives what it writes, its errors and its exit code. */
async function regenerate(...options: string[]) {
  const child = Bun.spawn([process.execPath, ...options, script, "--stdout"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  return Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
}

// The script runs beside the tests that need neither run of it, one run at a time to save memory.
const regenerated = regenerate();
const widened = regenerated.then(() =>
  regenerate(
    "--preload",
    fileURLToPath(new URL("../test-fixtures/widen-house.ts", import.meta.url)),
  ),
);
const recorded = await Bun.file(
  new URL("./ordinary-shell-baselines.txt", import.meta.url),
).text();
const cases = await ordinaryShellCases();

describe("the ordinary shell baseline file", () => {
  const known = new Map<unknown, string>();
  const baselineOf: typeof shellBaseline = (entry) => {
    const baseline = known.get(entry) ?? shellBaseline(entry);
    known.set(entry, baseline);
    return baseline;
  };

  test.each(cases.map((entry, i) => [i + 1, entry] as const))(
    "has the baseline of case %i",
    (_, entry) => {
      const lines = recorded.split("\n");
      expect(lines, baselineUpdateHint).toContain(baselineOf(entry));
    },
  );

  test("matches the regeneration script", async () => {
    const expected = formatShellBaselines(cases, baselineOf);
    expect(recorded, baselineUpdateHint).toBe(expected);
    const [text, errors, code] = await regenerated;
    expect(code, errors).toBe(0);
    expect(text).toBe(expected);
  }, 120_000);
});

test("baseline regeneration follows a widened house with stale GLB expectations", async () => {
  const [text, errors, code] = await widened;
  expect(code, errors).toBe(0);
  const [input, , shell] = shellBaseline(["full", house]).split(" ");
  const rows = text.split("\n").filter((line) => line && !line.startsWith("#"));
  expect(rows).toHaveLength(cases.length);
  expect(
    rows.some(
      (row) => row.startsWith(`${input} `) || row.endsWith(` ${shell}`),
    ),
  ).toBe(false);
}, 120_000);
