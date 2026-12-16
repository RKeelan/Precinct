import { describe, expect, test } from "bun:test";
import church from "../../examples/parish-church.building.json";
import house from "../../examples/house.building.json";
import { parseBuilding } from "../format/parse.ts";
import { resolve } from "../model/resolve.ts";
import { deriveBodies } from "./derive.ts";

function bodiesOf(json: unknown) {
  const parsed = parseBuilding(json);
  if (!parsed.ok) throw new Error("the example does not parse");
  const resolved = resolve(parsed.file);
  if (!resolved.ok) throw new Error("the example does not resolve");
  return deriveBodies(resolved.building);
}

describe("the examples' bodies", () => {
  test.each([
    ["house", house],
    ["parish church", church],
  ])("the %s has no findings", (_, json) => {
    const result = bodiesOf(json);
    expect(result.findings).toEqual([]);
  });
});
