import { expect, test } from "bun:test";
import buildingSchema from "../../schema/building-v1.json";
import landmarkSchema from "../../schema/landmark-v1.json";
import sceneSchema from "../../schema/scene-v1.json";
import { building, landmark, scene } from "./validators.generated.js";

/** Draft 2020-12's keywords whose value is a subschema. */
const single = new Set([
  "additionalProperties",
  "propertyNames",
  "items",
  "contains",
  "not",
  "if",
  "then",
  "else",
  "unevaluatedItems",
  "unevaluatedProperties",
]);
/** Its keywords whose value is a list of subschemas. */
const lists = new Set(["allOf", "anyOf", "oneOf", "prefixItems"]);
/** Its keywords whose value maps names to subschemas. */
const maps = new Set([
  "properties",
  "patternProperties",
  "dependentSchemas",
  "$defs",
]);

/** The pointer of every branch of a `oneOf` or `anyOf` and every subschema of a `contains`. */
function branchPointers(schema: unknown, pointer = ""): string[] {
  if (typeof schema !== "object" || schema === null) return [];
  const found: string[] = [];
  for (const [keyword, value] of Object.entries(schema)) {
    const at = `${pointer}/${keyword}`;
    if (single.has(keyword)) {
      if (keyword === "contains") found.push(at);
      found.push(...branchPointers(value, at));
    } else if (lists.has(keyword) && Array.isArray(value)) {
      value.forEach((item, i) => {
        if (keyword === "oneOf" || keyword === "anyOf")
          found.push(`${at}/${i}`);
        found.push(...branchPointers(item, `${at}/${i}`));
      });
    } else if (maps.has(keyword) && typeof value === "object" && value) {
      for (const [name, item] of Object.entries(value)) {
        const segment = name.replaceAll("~", "~0").replaceAll("/", "~1");
        found.push(...branchPointers(item, `${at}/${segment}`));
      }
    }
  }
  return found;
}

test.each([
  ["building", buildingSchema, building],
  ["scene", sceneSchema, scene],
  ["landmark", landmarkSchema, landmark],
])(
  "the %s validators explain exactly the schema's choices and contains",
  (_, schema, validators) => {
    expect(Object.keys(validators.branches).sort()).toEqual(
      branchPointers(schema).sort(),
    );
  },
);
