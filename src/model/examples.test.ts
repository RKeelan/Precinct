import { describe, expect, test } from "bun:test";
import church from "../../examples/parish-church.building.json";
import house from "../../examples/house.building.json";
import { parseBuilding } from "../format/parse.ts";
import { resolve } from "./resolve.ts";

describe("the examples", () => {
  test.each([
    ["house", house],
    ["parish church", church],
  ])("the %s resolves with no findings", (_, json) => {
    const parsed = parseBuilding(json);
    if (!parsed.ok) throw new Error("the example does not parse");
    const result = resolve(parsed.file);
    expect(result.ok ? [] : result.findings).toEqual([]);
  });
});
