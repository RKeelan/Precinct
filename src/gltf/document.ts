/**
 * The JSON of a binary glTF file, checked and typed in one step before anything uses it.
 *
 * It is strict. It holds the members that `read.ts` needs and no others, each found to be of its
 * type. Members and extensions that would change what is drawn in a way that `read.ts` does not
 * follow, such as skins, are refused rather than ignored.
 */

/** Why a file cannot be read as a drawing. The message follows the name of the file. */
export class GlbError extends Error {}

/** The extensions that `read.ts` follows. A file that uses any other is refused. */
const supported: ReadonlySet<string> = new Set([
  "EXT_meshopt_compression",
  "KHR_meshopt_compression",
  "KHR_mesh_quantization",
  "KHR_texture_transform",
  "KHR_materials_emissive_strength",
  "KHR_texture_basisu",
  "EXT_texture_webp",
  "EXT_texture_avif",
]);

/** Turns a value of the JSON into one of a known type, or throws a GlbError that names its place. */
type Read<T> = (value: unknown, place: string) => T;

export function invalid(problem: string): GlbError {
  return new GlbError(`is not valid: ${problem}`);
}

function typed<T>(what: string, is: (value: unknown) => value is T): Read<T> {
  return (value, place) => {
    if (is(value)) return value;
    throw invalid(
      `${place} is ${value === undefined ? "missing" : `not ${what}`}`,
    );
  };
}

const isNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const text = typed("a string", (v): v is string => typeof v === "string");
const flag = typed(
  "true or false",
  (v): v is boolean => typeof v === "boolean",
);
const number = typed("a number", isNumber);
const whole = typed(
  "a whole number",
  (v): v is number => Number.isSafeInteger(v) && (v as number) >= 0,
);
const positive = typed(
  "a whole number over 0",
  (v): v is number => Number.isSafeInteger(v) && (v as number) > 0,
);
const numbers = (length: number) =>
  typed(
    `${length} numbers`,
    (v): v is number[] =>
      Array.isArray(v) && v.length === length && v.every(isNumber),
  );
const oneOf = <T extends string | number>(...values: T[]) =>
  typed(values.join(" or "), (v): v is T => values.includes(v as T));

/** A member that the reader does not follow, so its presence is a fault. */
const refused: Read<undefined> = (value, place) => {
  if (value !== undefined)
    throw new GlbError(`cannot be read: ${place} is not supported`);
  return undefined;
};

/** A property of which the reader follows only glTF's default. */
const only =
  <T>(value: T): Read<T> =>
  (given, place) => {
    if (given === undefined || given === value) return value;
    throw new GlbError(`cannot be read: ${place} is not ${value}`);
  };

function optional<T>(read: Read<T>): Read<T | undefined>;
function optional<T>(read: Read<T>, absent: T): Read<T>;
function optional<T>(read: Read<T>, absent?: T): Read<T | undefined> {
  return (value, place) => (value === undefined ? absent : read(value, place));
}

function list<T>(read: Read<T>): Read<T[]> {
  const array = typed("an array", (v): v is unknown[] => Array.isArray(v));
  return (value, place) =>
    array(value, place).map((item, i) => read(item, `${place}[${i}]`));
}

/** An object with the members given. Any others are left out of the result. */
function record<T>(members: { [K in keyof T]: Read<T[K]> }): Read<T> {
  const object = typed("an object", isObject);
  const entries = Object.entries(members) as [string, Read<unknown>][];
  return (value, place) => {
    const given = object(value, place || "its JSON");
    return Object.fromEntries(
      entries.map(([key, read]) => [
        key,
        read(
          Object.hasOwn(given, key) ? given[key] : undefined,
          place === "" ? key : `${place}.${key}`,
        ),
      ]),
    ) as T;
  };
}

const many = <T>(read: Read<T>) => optional(list(read), []);

/** The extensions of an object, of which the reader needs those given. */
const extensions = <T>(members: { [K in keyof T]: Read<T[K]> }) => {
  const read = record(members);
  return (value: unknown, place: string) => read(value ?? {}, place);
};

/** The extras of an object, which can be of any type. */
const extras = <T>(members: { [K in keyof T]: Read<T[K]> }) => {
  const read = record(members);
  return (value: unknown, place: string) =>
    read(isObject(value) ? value : {}, place);
};

const meshopt = optional(
  record({
    buffer: whole,
    byteOffset: optional(whole, 0),
    byteLength: positive,
    byteStride: positive,
    count: positive,
    mode: oneOf("ATTRIBUTES", "TRIANGLES", "INDICES"),
  }),
);
const fallback = optional(record({ fallback: optional(flag, false) }));
const image = optional(record({ source: whole }));

const read = record({
  asset: record({
    version: oneOf("2.0"),
    minVersion: optional(oneOf("2.0")),
  }),
  extensionsUsed: many(text),
  extensionsRequired: many(text),
  animations: refused,
  skins: refused,
  scene: whole,
  scenes: many(
    record({ nodes: many(whole), extras: extras({ lod: optional(text) }) }),
  ),
  nodes: many(
    record({
      children: many(whole),
      mesh: optional(whole),
      skin: refused,
      weights: refused,
      matrix: optional(numbers(16)),
      rotation: optional(numbers(4), [0, 0, 0, 1]),
      scale: optional(numbers(3), [1, 1, 1]),
      translation: optional(numbers(3), [0, 0, 0]),
    }),
  ),
  meshes: many(
    record({
      weights: refused,
      primitives: list(
        record({
          targets: refused,
          mode: only(4),
          material: whole,
          indices: optional(whole),
          attributes: record({
            POSITION: whole,
            NORMAL: whole,
            TEXCOORD_0: optional(whole),
            COLOR_0: optional(whole),
          }),
        }),
      ),
    }),
  ),
  materials: many(
    record({
      name: optional(text, "(unnamed)"),
      alphaMode: optional(oneOf("OPAQUE", "MASK", "BLEND"), "OPAQUE"),
      alphaCutoff: optional(number, 0.5),
      doubleSided: optional(flag, false),
      emissiveFactor: optional(numbers(3), [0, 0, 0]),
      emissiveTexture: refused,
      normalTexture: refused,
      occlusionTexture: refused,
      extensions: extensions({
        KHR_materials_emissive_strength: optional(
          record({ emissiveStrength: optional(number, 1) }),
        ),
      }),
      pbrMetallicRoughness: (value, place) =>
        record({
          baseColorFactor: optional(numbers(4), [1, 1, 1, 1]),
          metallicFactor: optional(number, 1),
          roughnessFactor: optional(number, 1),
          metallicRoughnessTexture: refused,
          baseColorTexture: optional(
            record({
              index: whole,
              texCoord: only(0),
              extensions: extensions({
                KHR_texture_transform: optional(
                  record({
                    offset: optional(numbers(2), [0, 0]),
                    scale: optional(numbers(2), [1, 1]),
                    rotation: only(0),
                    texCoord: only(0),
                  }),
                ),
              }),
            }),
          ),
        })(value ?? {}, place),
    }),
  ),
  textures: many(
    record({
      sampler: optional(whole),
      source: optional(whole),
      extensions: extensions({
        KHR_texture_basisu: image,
        EXT_texture_webp: image,
        EXT_texture_avif: image,
      }),
    }),
  ),
  samplers: many(
    record({
      wrapS: optional(number, 10497),
      wrapT: optional(number, 10497),
      magFilter: optional(number),
      minFilter: optional(number),
    }),
  ),
  images: many(
    record({
      uri: optional(text),
      bufferView: optional(whole),
      mimeType: optional(text),
    }),
  ),
  accessors: many(
    record({
      bufferView: whole,
      byteOffset: optional(whole, 0),
      componentType: oneOf(5120, 5121, 5122, 5123, 5125, 5126),
      normalized: optional(flag, false),
      count: positive,
      type: text,
      min: optional(list(number)),
      max: optional(list(number)),
      sparse: refused,
    }),
  ),
  bufferViews: many(
    record({
      buffer: whole,
      byteOffset: optional(whole, 0),
      byteLength: positive,
      byteStride: optional(positive),
      extensions: extensions({
        EXT_meshopt_compression: meshopt,
        KHR_meshopt_compression: meshopt,
      }),
    }),
  ),
  buffers: many(
    record({
      byteLength: whole,
      uri: optional(text),
      extensions: extensions({
        EXT_meshopt_compression: fallback,
        KHR_meshopt_compression: fallback,
      }),
    }),
  ),
});

export type GltfDocument = ReturnType<typeof read>;

export function readDocument(json: unknown): GltfDocument {
  const document = read(json, "");
  const used = new Set(document.extensionsUsed);
  for (const name of [...used, ...document.extensionsRequired])
    if (!supported.has(name))
      throw new GlbError(`cannot be read: it uses ${name}`);
  // A loader ignores an extension that the file does not declare.
  for (const name of extensionNames(json))
    if (!used.has(name))
      throw invalid(`it uses ${name}, which extensionsUsed leaves out`);
  return document;
}

/** The names of the extensions on every object of the JSON, leaving out what is in extras. */
function extensionNames(json: unknown): Set<string> {
  const names = new Set<string>();
  const waiting = [json];
  while (waiting.length > 0) {
    const value = waiting.pop();
    if (typeof value !== "object" || value === null) continue;
    for (const [key, member] of Object.entries(value)) {
      if (key === "extras") continue;
      if (key === "extensions" && isObject(member))
        for (const name of Object.keys(member)) names.add(name);
      waiting.push(member);
    }
  }
  return names;
}
