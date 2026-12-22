/**
 * Parsing of building, scene and landmark files against their JSON Schemas, with Ajv's errors turned into
 * findings a person can act on. The validators are generated from the schemas ahead of time, by
 * `scripts/generate-validators.ts`.
 */

import type { ErrorObject, ValidateFunction } from "ajv/dist/2020.js";
import {
  type ParseError,
  parse as parseJsonc,
  printParseErrorCode,
  visit,
} from "jsonc-parser";
import buildingSchema from "../../schema/building-v1.json" with { type: "json" };
import landmarkSchema from "../../schema/landmark-v1.json" with { type: "json" };
import sceneSchema from "../../schema/scene-v1.json" with { type: "json" };
import type { Finding } from "../findings.ts";
import type { BuildingFile } from "./building.ts";
import type { LandmarkFile } from "./landmark.ts";
import type { SceneFile } from "./scene.ts";
import {
  building as buildingValidators,
  landmark as landmarkValidators,
  scene as sceneValidators,
  type Validators,
} from "./validators.generated.js";

/** The typed file, or the findings that stop it being read. */
export type ParseResult<T> =
  { ok: true; file: T } | { ok: false; findings: Finding[] };

/** Parses a building file. A string is read as JSON text; anything else as the parsed value. */
export function parseBuilding(input: unknown): ParseResult<BuildingFile> {
  return parse(building, input);
}

/** Parses a scene file. A string is read as JSON text; anything else as the parsed value. */
export function parseScene(input: unknown): ParseResult<SceneFile> {
  return parse(scene, input);
}

/** Parses a landmark export request. A string is read as JSON text; anything else as the parsed value. */
export function parseLandmark(input: unknown): ParseResult<LandmarkFile> {
  return parse(landmark, input);
}

interface Format<T> {
  /** The members whose values are objects keyed by a feature's identifier. */
  keyed: ReadonlySet<string>;
  /**
   * The JSON Pointer of every object in the schema. The generated validators' errors refer to
   * these same objects.
   */
  pointers: WeakMap<object, string>;
  /** The validator that decides whether a file is valid. */
  root: ValidateFunction<T>;
  /** The validators for the subschemas used to explain the errors of a choice, by pointer. */
  branches: Validators["branches"];
}

function format<T>(
  schema: object,
  validators: Validators,
  keyed: string[],
): Format<T> {
  const pointers = new WeakMap<object, string>();
  const index = (node: unknown, pointer: string): void => {
    if (typeof node !== "object" || node === null) return;
    pointers.set(node, pointer);
    for (const [key, value] of Object.entries(node)) {
      index(value, `${pointer}/${escapeSegment(key)}`);
    }
  };
  index(schema, "");
  return {
    keyed: new Set(keyed),
    pointers,
    root: validators.root as ValidateFunction<T>,
    branches: validators.branches,
  };
}

const building = format<BuildingFile>(buildingSchema, buildingValidators, [
  "buildings",
  "wings",
  "divisions",
  "spaces",
  "areas",
  "walls",
  "masses",
  "openings",
  "courses",
  "supports",
  "roofs",
  "dormers",
  "shafts",
  "stairs",
  "fixtures",
]);

const scene = format<SceneFile>(sceneSchema, sceneValidators, [
  "figures",
  "cameras",
]);

const landmark = format<LandmarkFile>(landmarkSchema, landmarkValidators, [
  "members",
  "thresholds",
]);

/** The validator for the subschema at `pointer`, used to explain the errors of a choice. */
function branchValidator<T>(fmt: Format<T>, pointer: string): ValidateFunction {
  const validate = fmt.branches[pointer];
  if (validate === undefined) throw new Error(`No subschema at ${pointer}`);
  return validate;
}

function parse<T>(fmt: Format<T>, input: unknown): ParseResult<T> {
  let data = input;
  if (typeof input === "string") {
    const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
    try {
      data = JSON.parse(text);
    } catch {
      return {
        ok: false,
        findings: [{ category: "schema", message: invalidJson(text) }],
      };
    }
    const repeated = repeatedMembers(text);
    if (repeated.length > 0) {
      return {
        ok: false,
        findings: repeated.map((path) => {
          const feature = featureOf(fmt, path);
          return {
            category: "schema",
            message: "repeated member",
            ...(feature === undefined ? {} : { feature }),
            path,
          };
        }),
      };
    }
  }
  const validate = fmt.root;
  if (validate(data)) return { ok: true, file: data };
  const problems = collapse(fmt, [...(validate.errors ?? [])], data, "");
  return {
    ok: false,
    findings: problems.map(({ path, message }) => {
      const feature = featureOf(fmt, path);
      return feature === undefined
        ? { category: "schema", message, path }
        : { category: "schema", message, feature, path };
    }),
  };
}

const syntaxMessages: Record<string, string> = {
  InvalidSymbol: "unexpected character",
  InvalidNumberFormat: "invalid number",
  PropertyNameExpected: "expected a member name",
  ValueExpected: "expected a value",
  ColonExpected: "expected a colon",
  CommaExpected: "expected a comma",
  CloseBraceExpected: "expected }",
  CloseBracketExpected: "expected ]",
  EndOfFileExpected: "expected the end of the file",
  InvalidCommentToken: "comments are not allowed",
  UnexpectedEndOfComment: "comments are not allowed",
  UnexpectedEndOfString: "unterminated string",
  UnexpectedEndOfNumber: "invalid number",
  InvalidUnicode: "invalid Unicode escape",
  InvalidEscapeCharacter: "invalid escape",
  InvalidCharacter: "invalid character in a string",
};

/** The message for text that `JSON.parse` rejects, with the place of the first error in it. */
function invalidJson(text: string): string {
  const errors: ParseError[] = [];
  parseJsonc(text, errors, {
    disallowComments: true,
    allowTrailingComma: false,
  });
  const [first] = errors;
  if (first === undefined) return "Invalid JSON";
  const before = text.slice(0, first.offset);
  const line = before.split("\n").length;
  const column = first.offset - before.lastIndexOf("\n");
  const reason =
    syntaxMessages[printParseErrorCode(first.error)] ?? "invalid syntax";
  return `Invalid JSON at line ${line}, column ${column}: ${reason}`;
}

/**
 * The place of each member that an object of valid JSON has more than once. `JSON.parse` keeps only
 * the last.
 */
function repeatedMembers(text: string): string[] {
  const repeated = new Set<string>();
  const objects: Set<string>[] = [];
  visit(text, {
    onObjectBegin: () => {
      objects.push(new Set());
    },
    onObjectEnd: () => {
      objects.pop();
    },
    onObjectProperty: (key, _offset, _length, _line, _column, path) => {
      const keys = objects.at(-1);
      if (keys?.has(key))
        repeated.add(
          [...path(), key].map((s) => `/${escapeSegment(String(s))}`).join(""),
        );
      keys?.add(key);
    },
  });
  return [...repeated];
}

interface Problem {
  path: string;
  message: string;
}

const isChoice = (error: ErrorObject) =>
  error.keyword === "oneOf" || error.keyword === "anyOf";

interface Branch {
  schema: unknown;
  errors: ErrorObject[];
}

/** Validates the value at a failed `oneOf` or `anyOf` against each of its branches alone. */
function branchesOf<T>(
  fmt: Format<T>,
  choice: ErrorObject,
  data: unknown,
): Branch[] {
  const pointer = `${fmt.pointers.get(choice.parentSchema ?? {}) ?? ""}/${choice.keyword}`;
  const schemas: unknown[] = Array.isArray(choice.schema) ? choice.schema : [];
  const value = resolve(data, choice.instancePath);
  return schemas.map((schema, i) => {
    const validate = branchValidator(fmt, `${pointer}/${i}`);
    return {
      schema,
      errors: validate(value) ? [] : [...(validate.errors ?? [])],
    };
  });
}

interface Entry {
  error: ErrorObject;
  /** For a failed `oneOf` or `anyOf`, each branch validated alone. */
  branches?: Branch[];
}

/**
 * The errors of one validation of `data`, without those of the subschemas of a failed `oneOf`,
 * `anyOf` or `contains`, and with each choice paired with its branches validated alone. Ajv
 * reports the errors of such a keyword's subschemas just before the error for the keyword itself,
 * so the list is read from the end, and the number that belong to it is found by validating its
 * subschemas alone. The error for a failed `if` adds nothing to the errors of its `then`, and is
 * left out.
 */
function topLevel<T>(
  fmt: Format<T>,
  errors: ErrorObject[],
  data: unknown,
): Entry[] {
  const result: Entry[] = [];
  for (let k = errors.length - 1; k >= 0; k--) {
    const error = errors[k];
    if (
      error === undefined ||
      error.propertyName !== undefined ||
      error.keyword === "if"
    ) {
      continue;
    }
    const entry: Entry = { error };
    let count = 0;
    if (isChoice(error)) {
      entry.branches = branchesOf(fmt, error, data);
      count = entry.branches.reduce((n, b) => n + b.errors.length, 0);
    } else if (error.keyword === "contains") {
      const value = resolve(data, error.instancePath);
      const validate = branchValidator(
        fmt,
        `${fmt.pointers.get(error.parentSchema ?? {}) ?? ""}/contains`,
      );
      for (const item of Array.isArray(value) ? value : []) {
        if (!validate(item)) count += validate.errors?.length ?? 0;
      }
    }
    while (
      count > 0 &&
      k > 0 &&
      errors[k - 1]?.instancePath.startsWith(error.instancePath)
    ) {
      k--;
      count--;
    }
    result.push(entry);
  }
  return result.reverse();
}

/** Turns the errors of one validation of `data` into problems, one for each real problem. */
function collapse<T>(
  fmt: Format<T>,
  errors: ErrorObject[],
  data: unknown,
  base: string,
): Problem[] {
  const entries = topLevel(fmt, errors, data);
  // A failed keyword can leave members unevaluated that are not unknown, so an unknown member is
  // reported only on an object with no other problem.
  const kept = entries.filter(
    ({ error }) =>
      error.keyword !== "unevaluatedProperties" ||
      !entries.some(
        ({ error: other }) =>
          other.keyword !== "unevaluatedProperties" &&
          `${other.instancePath}/`.startsWith(`${error.instancePath}/`),
      ),
  );
  const problems = kept.flatMap(({ error, branches }) =>
    branches === undefined
      ? [describe(fmt, error, base)]
      : explainChoice(fmt, error, branches, data, base),
  );
  const seen = new Set<string>();
  return problems.filter(({ path, message }) => {
    const key = `${path}\n${message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Errors that show a branch was not the form the author meant. */
const decisive = new Set(["type", "const", "enum"]);

/**
 * Whether a branch was not the form the author meant: it requires members of which the value has
 * none, or the value has the wrong type or value for it.
 */
function rejected<T>(fmt: Format<T>, branch: Branch, value: unknown): boolean {
  const required = requiredOf(branch.schema);
  if (isObject(value) && required?.every((k) => !Object.hasOwn(value, k))) {
    return true;
  }
  return wrongType(fmt, branch, value);
}

/**
 * Whether the value has the wrong type or value for a branch: it fails a `type`, `const` or
 * `enum` there, or a choice there each of whose branches it has the wrong type for. A choice
 * whose branches lack only required members does not count, since the value may be meant for one
 * of them.
 */
function wrongType<T>(fmt: Format<T>, branch: Branch, value: unknown): boolean {
  return topLevel(fmt, branch.errors, value).some(
    ({ error, branches }) =>
      error.instancePath === "" &&
      (decisive.has(error.keyword) ||
        (branches !== undefined &&
          !Array.isArray(error.params.passingSchemas) &&
          branches.every((b) => wrongType(fmt, b, value)))),
  );
}

/**
 * Explains a failed `oneOf` or `anyOf`. A branch is set aside when the value has the wrong type
 * for it, or when it requires members of which the value has none. When one branch is left, its
 * problems are the choice's. Otherwise the choice gives one problem that lists the forms allowed.
 */
function explainChoice<T>(
  fmt: Format<T>,
  error: ErrorObject,
  branches: Branch[],
  data: unknown,
  base: string,
): Problem[] {
  const pointer = `${fmt.pointers.get(error.parentSchema ?? {}) ?? ""}/${error.keyword}`;
  const value = resolve(data, error.instancePath);
  const path = base + error.instancePath;

  const required = branches.map((b) => requiredOf(b.schema));
  const requiredShaped = required.every((r) => r !== undefined);
  const alternatives = () =>
    orList(
      required.map((r) => andList((r ?? []).map(quote))),
      required.some((r) => (r?.length ?? 0) > 1),
    );

  if (Array.isArray(error.params.passingSchemas)) {
    const message = requiredShaped
      ? `must have only one of ${alternatives()}`
      : (messages[pointer] ?? "matches more than one of the allowed forms");
    return [{ path, message }];
  }

  const summary = messages[pointer];
  if (
    typeof value === "string" &&
    summary !== undefined &&
    summarisedForStrings.has(pointer)
  ) {
    return [{ path, message: summary }];
  }

  const remaining = branches.filter((b) => !rejected(fmt, b, value));
  const [only] = remaining;
  if (only !== undefined && remaining.length === 1) {
    return collapse(fmt, only.errors, value, path);
  }
  if (remaining.length > 1 && requiredShaped && isObject(value)) {
    return [{ path, message: `must have only one of ${alternatives()}` }];
  }
  const message =
    messages[pointer] ??
    (requiredShaped
      ? `must have ${alternatives()}`
      : "does not match any of the allowed forms");
  return [{ path, message }];
}

/** Messages for keywords whose own message would not tell a person what to write. */
const messages: Record<string, string> = {
  "/$defs/rotation/oneOf": "must be an angle, or a direction [dx, dy]",
  "/$defs/height/oneOf":
    "must be a number, a level's name, or a level and an offset",
  "/$defs/heightOrPair/oneOf": "must be a height, or a pair of heights",
  "/$defs/wallType/oneOf":
    "must be a wall type's identifier, or a construction and a thickness",
  "/$defs/level/oneOf": "must be a number, or an object with a height",
  "/$defs/pattern/items/oneOf":
    "must be a length, or a count with an optional length",
  "/$defs/space/properties/edges/oneOf":
    "must be a list with an entry for each edge, or one entry for every edge",
  "/$defs/space/properties/edges/oneOf/0/items/oneOf":
    "must be null or an edge entry",
  "/$defs/edge/oneOf":
    'must be "open", a wall type\'s identifier, a wall or an arcade',
  "/$defs/ceiling/oneOf": 'must be "none", "roof" or a ceiling kind',
  "/$defs/roof/properties/slopes/items/oneOf":
    "must be null, a pitch, or a pitch and eaves",
  "/$defs/roof/properties/slopes/contains":
    "must have at least one slope that is not null",
  "/$defs/edgePosition/properties/bay/oneOf":
    "must be a bay's number, or a run [first, last]",
  "/properties/building/pattern":
    "must be a relative path with / between its parts, ending in .building.json",
  "/$defs/light/properties/time/pattern":
    "must be a time of day, HH:MM on a 24-hour clock",
};

/**
 * Choices that give their own message for a wrong string, where a string may be one of several
 * branches and the message of the one it comes closest to would mislead: an edge entry of `"Open"`
 * is not a bad identifier.
 */
const summarisedForStrings = new Set(["/$defs/edge/oneOf"]);

const identifier =
  'must be an identifier: lower-case kebab-case, and not the word "open"';

/** A kind's pattern, such as `^(column|pier)(\.[a-z]…)?$`, gives the base names it allows. */
const kindPattern = /^\^\(?([a-z|-]+)\)?\(\\\./;

function describe<T>(
  fmt: Format<T>,
  error: ErrorObject,
  base: string,
): Problem {
  const path = base + error.instancePath;
  const at = fmt.pointers.get(error.parentSchema ?? {}) ?? "";
  const params = error.params;
  const known = messages[`${at}/${error.keyword}`];
  if (known !== undefined) return { path, message: known };

  switch (error.keyword) {
    case "required":
      return {
        path,
        message: `missing required member ${quote(params.missingProperty)}`,
      };
    case "dependentRequired":
      return {
        path,
        message: `missing member ${quote(params.missingProperty)}, which ${quote(params.property)} needs`,
      };
    case "additionalProperties":
      return {
        path: `${path}/${escapeSegment(params.additionalProperty)}`,
        message: "unknown member",
      };
    case "unevaluatedProperties":
      return {
        path: `${path}/${escapeSegment(params.unevaluatedProperty)}`,
        message: "unknown member",
      };
    case "propertyNames":
      return {
        path: `${path}/${escapeSegment(params.propertyName)}`,
        message: identifier,
      };
    case "false schema":
      return { path, message: "is not allowed here" };
    case "type":
      return { path, message: `must be ${typeName(params.type)}` };
    case "const":
      return {
        path,
        message: `must be ${JSON.stringify(params.allowedValue)}`,
      };
    case "enum":
      return {
        path,
        message: `must be ${orList(params.allowedValues.map((v: unknown) => JSON.stringify(v)))}`,
      };
    case "pattern":
    case "not": {
      if (at === "/$defs/id") return { path, message: identifier };
      const kinds =
        error.keyword === "pattern" ? kindPattern.exec(params.pattern) : null;
      if (kinds?.[1] !== undefined) {
        const names = kinds[1].split("|");
        return {
          path,
          message: `must be ${orList(names)}, or one of ${names.length > 1 ? "those" : "that"} with a variant`,
        };
      }
      if (error.keyword === "not" && isObject(error.schema)) {
        if ("const" in error.schema) {
          return {
            path,
            message: `must not be ${JSON.stringify(error.schema.const)}`,
          };
        }
      }
      return {
        path,
        message:
          error.keyword === "pattern"
            ? `must match the pattern ${params.pattern}`
            : "is not allowed",
      };
    }
    case "minimum":
      return { path, message: `must be at least ${params.limit}` };
    case "exclusiveMinimum":
      return { path, message: `must be greater than ${params.limit}` };
    case "maximum":
      return { path, message: `must be at most ${params.limit}` };
    case "exclusiveMaximum":
      return { path, message: `must be less than ${params.limit}` };
    case "minItems":
      return {
        path,
        message: `must have at least ${params.limit} ${params.limit === 1 ? "item" : "items"}`,
      };
    case "maxItems":
    case "items":
      return {
        path,
        message: `must have at most ${params.limit} ${params.limit === 1 ? "item" : "items"}`,
      };
    case "uniqueItems":
      return { path, message: "must not have duplicate items" };
    default:
      return { path, message: error.message ?? "is not valid" };
  }
}

function typeName(type: string): string {
  switch (type) {
    case "integer":
      return "a whole number";
    case "boolean":
      return "true or false";
    case "null":
      return "null";
    case "array":
    case "object":
      return `an ${type}`;
    default:
      return `a ${type}`;
  }
}

/** The identifier of the innermost keyed feature that `path` passes through. */
function featureOf<T>(fmt: Format<T>, path: string): string | undefined {
  const segments = path.split("/").slice(1).map(unescapeSegment);
  let feature: string | undefined;
  for (let i = 0; i < segments.length - 1; i++) {
    const segment = segments[i];
    if (segment !== undefined && fmt.keyed.has(segment)) {
      feature = segments[i + 1];
      i++;
    }
  }
  return feature;
}

function requiredOf(schema: unknown): string[] | undefined {
  if (!isObject(schema) || !Array.isArray(schema.required)) return undefined;
  return schema.required.filter((r): r is string => typeof r === "string");
}

function resolve(data: unknown, pointer: string): unknown {
  let value = data;
  for (const segment of pointer.split("/").slice(1).map(unescapeSegment)) {
    if (!isObject(value) && !Array.isArray(value)) return undefined;
    value = (value as Record<string, unknown>)[segment];
  }
  return value;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function escapeSegment(segment: string): string {
  return segment.replaceAll("~", "~0").replaceAll("/", "~1");
}

function unescapeSegment(segment: string): string {
  return segment.replaceAll("~1", "/").replaceAll("~0", "~");
}

function quote(name: string): string {
  return `"${name}"`;
}

function andList(items: string[]): string {
  return items.length < 2
    ? (items[0] ?? "")
    : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/** Joins items with commas and a final "or", with a comma before it when `serial` is set. */
function orList(items: string[], serial = false): string {
  if (items.length < 2) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")}${serial ? "," : ""} or ${items.at(-1)}`;
}
