#!/usr/bin/env bun
/** The `precinct` command. */

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { networkInterfaces } from "node:os";
import { basename, dirname, join, resolve as resolvePath } from "node:path";
import { pathToFileURL } from "node:url";
import { checkBuilding } from "./check.ts";
import { daylightReport, formatDaylight } from "./daylight.ts";
import { type Finding, formatFinding, isError } from "./findings.ts";
import type { LandmarkFile } from "./format/landmark.ts";
import { parseBuilding, parseLandmark, parseScene } from "./format/parse.ts";
import { isTextureSize, MAX_TEXTURE_SIZE, writeGltf } from "./gltf/write.ts";
import type { BuildingModel } from "./model/types.ts";
import { drawPlans } from "./plan/index.ts";
import { build, formatMissingKind } from "./layout/build.ts";
import { buildExteriors } from "./layout/exterior.ts";
import { UnbuiltError } from "./layout/index.ts";
import {
  checkAssignments,
  checkLimits,
  checkPacked,
  type DrawingLimits,
  landmarkLimits,
  type LandmarkReport,
  landmarkReport,
  placementRecord,
} from "./landmark/index.ts";
import type { ExteriorPair, Look } from "./look.ts";
import plain from "./looks/plain/index.ts";
import { resolve } from "./model/resolve.ts";
import * as scene from "./scene/index.ts";

const usage = [
  "Usage: precinct validate <file>",
  "       precinct build <file> --out <folder> [--look <module>] [--texture-size <pixels>] [--exteriors [--landmark <request>]]",
  "       precinct check-packed <folder> --near <file> --mid <file> [--name <name>]",
  "       precinct plan <file> --out <folder>",
  "       precinct daylight <file>",
  "       precinct serve <path>... [--host <address>] [--port <n>] [--look <module>] [--texture-size <pixels>]",
  "       precinct render <scene> --out <folder> [--browser <path>] [--browser-arg <arg>]... [--width <pixels>] [--height <pixels>] [--look <module>] [--texture-size <pixels>]",
];

/** Runs the command with the given arguments and returns its exit code. */
export async function main(
  args: string[],
  out: (line: string) => void = console.log,
  err: (line: string) => void = console.error,
): Promise<number> {
  const [command, file, ...rest] = args;
  if (command === "render" && file !== undefined) {
    return renderFile(file, rest, out, err);
  }
  if (command === "build" && file !== undefined) {
    const options = buildOptions(rest);
    if (options !== undefined) {
      const look = await loadLook(options.look, err);
      if (look === null) return 1;
      return buildFile(file, { ...options, look: look ?? plain }, out, err);
    }
  }
  if (command === "check-packed" && file !== undefined) {
    const options = packedOptions(rest);
    if (options !== undefined) return checkPackedFiles(file, options, out, err);
  }
  if (command === "plan" && file !== undefined) {
    const [flag, folder, ...extra] = rest;
    if (flag === "--out" && folder !== undefined && extra.length === 0) {
      return planFile(file, folder, out, err);
    }
  }
  if (command === "daylight" && file !== undefined && rest.length === 0) {
    const building = await readModel(file, out, err);
    if (typeof building === "number") return building;
    for (const line of formatDaylight(daylightReport(building))) out(line);
    return 0;
  }
  if (command === "serve" && file !== undefined) {
    const inputs = args.slice(1);
    const firstFlag = inputs.findIndex((arg) => arg.startsWith("--"));
    const paths = firstFlag < 0 ? inputs : inputs.slice(0, firstFlag);
    const options = serveOptions(firstFlag < 0 ? [] : inputs.slice(firstFlag));
    if (paths.length > 0 && options !== undefined)
      return serveFiles(paths, options, out, err);
  }
  if (command !== "validate" || file === undefined || rest.length > 0) {
    for (const line of usage) err(line);
    return 2;
  }
  const check = checkerFor(file);
  if (check === undefined) {
    err(
      "The file name must end in .building.json, .scene.json or .landmark.json",
    );
    return 2;
  }
  let text: string;
  try {
    text = await Bun.file(file).text();
  } catch (error) {
    err(
      `Cannot read ${file}: ${error instanceof Error ? error.message : error}`,
    );
    return 2;
  }
  const findings = await check(text);
  for (const finding of findings) out(formatFinding(finding));
  return findings.some(isError) ? 1 : 0;
}

interface BuildOptions<L> {
  out: string;
  look: L;
  textureSize?: number;
  exteriors: boolean;
  /** The path of the landmark export request. */
  landmark?: string;
}

function buildOptions(
  args: string[],
): BuildOptions<string | undefined> | undefined {
  let exteriors = false;
  let out: string | undefined;
  let look: string | undefined;
  let textureSize: number | undefined;
  let landmark: string | undefined;
  for (let i = 0; i < args.length;) {
    const flag = args[i++];
    if (flag === "--exteriors" && !exteriors) {
      exteriors = true;
      continue;
    }
    const value = args[i++];
    if (!value || value.startsWith("--")) return undefined;
    if (flag === "--out" && out === undefined) out = value;
    else if (flag === "--look" && look === undefined) look = value;
    else if (flag === "--landmark" && landmark === undefined) landmark = value;
    else if (
      flag === "--texture-size" &&
      textureSize === undefined &&
      validTextureSize(value)
    )
      textureSize = Number(value);
    else return undefined;
  }
  if (out === undefined || (landmark !== undefined && !exteriors))
    return undefined;
  return { out, look, textureSize, exteriors, landmark };
}

function validTextureSize(value: string): boolean {
  return /^\d+$/.test(value) && isTextureSize(Number(value));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Loads a requested look, returning null after reporting a failure. */
async function loadLook(
  path: string | undefined,
  err: (line: string) => void,
): Promise<Look | null | undefined> {
  if (path === undefined) return undefined;
  try {
    const { default: look }: { default?: unknown } = await import(
      pathToFileURL(resolvePath(path)).href
    );
    if (
      !isRecord(look) ||
      !Object.hasOwn(look, "interface") ||
      typeof look.name !== "string" ||
      !isRecord(look.materials) ||
      !isRecord(look.kinds)
    ) {
      throw new Error(
        "The default export must be a look with interface, name, materials and kinds",
      );
    }
    if (look.interface !== 1) {
      throw new Error("Unsupported look interface version (expected 1)");
    }
    for (const [name, material] of Object.entries(look.materials)) {
      if (!isRecord(material)) {
        throw new Error(`Material ${name} must be an object`);
      }
      const { colour } = material;
      if (
        !Array.isArray(colour) ||
        colour.length !== 3 ||
        ![...colour].every(
          (value) => Number.isFinite(value) && value >= 0 && value <= 1,
        )
      ) {
        throw new Error(
          `Material ${name} must have a colour of three numbers from 0 to 1`,
        );
      }
    }
    if (
      !Object.hasOwn(look.materials, "masonry") ||
      !Object.hasOwn(look.materials, "earth")
    ) {
      throw new Error("The look must define masonry and earth materials");
    }
    for (const [name, kind] of Object.entries(look.kinds)) {
      if (!isRecord(kind)) {
        throw new Error(`Kind ${name} must be an object`);
      }
    }
    return look as unknown as Look;
  } catch (error) {
    const reason =
      error instanceof Error
        ? error.message
        : typeof error === "string"
          ? error
          : "Module loading failed";
    err(
      `Cannot load the look ${path}: ${reason}`.replace(
        /\s*[\r\n\u2028\u2029]+\s*/g,
        " ",
      ),
    );
    return null;
  }
}

/**
 * Reads a building file and resolves it, or prints why it cannot be and returns the exit code: 2
 * where the file cannot be read or is not named as a building file, and 1, with its findings,
 * where it is not consistent. It prints any warnings either way.
 */
async function readModel(
  file: string,
  out: (line: string) => void,
  err: (line: string) => void,
): Promise<BuildingModel | number> {
  if (!file.endsWith(".building.json")) {
    err("The file name must end in .building.json");
    return 2;
  }
  let text: string;
  try {
    text = await Bun.file(file).text();
  } catch (error) {
    err(
      `Cannot read ${file}: ${error instanceof Error ? error.message : error}`,
    );
    return 2;
  }
  const findings = checkBuilding(text);
  for (const finding of findings) out(formatFinding(finding));
  if (findings.some(isError)) return 1;
  const parsed = parseBuilding(text);
  if (!parsed.ok) return 1;
  return resolve(parsed.file).building;
}

/**
 * Builds a building file with a look at full detail and writes it to the output folder as a binary
 * glTF file named for the building file, or, for exteriors, as the files of a landmark. Returns 1,
 * with the findings or what is not built, when the file cannot be built.
 */
async function buildFile(
  file: string,
  options: BuildOptions<Look>,
  out: (line: string) => void,
  err: (line: string) => void,
): Promise<number> {
  const building = await readModel(file, out, err);
  if (typeof building === "number") return building;
  const { look, textureSize } = options;
  const name = basename(file, ".building.json");
  let request: LandmarkFile | undefined;
  if (options.landmark !== undefined) {
    const read = await readLandmark(options.landmark, file, out, err);
    if (typeof read === "number") return read;
    request = read;
  }
  let outputs: Output[];
  try {
    if (options.exteriors) {
      const made = await landmarkOutputs(
        name,
        building,
        buildExteriors(building, look),
        request,
        { folder: options.out, textureSize, out },
      );
      if (made === undefined) return 1;
      outputs = made;
    } else {
      const model = build(building, look, "full");
      for (const missing of model.missing) out(formatMissingKind(missing));
      outputs = [
        { name: `${name}.glb`, data: await writeGltf(model, { textureSize }) },
      ];
    }
  } catch (error) {
    if (!(error instanceof UnbuiltError || error instanceof RangeError))
      throw error;
    err(error.message);
    return 1;
  }
  try {
    await writeOutputs(options.out, outputs, out);
  } catch (error) {
    err(
      `Cannot write to ${options.out}: ${error instanceof Error ? error.message : error}`,
    );
    return 2;
  }
  return 0;
}

/**
 * Writes the files of one build. Each is written in full under a temporary name first, and the
 * files an earlier build left are removed, the last first, before any new one takes its name. So a
 * failure never leaves files of two builds together.
 */
async function writeOutputs(
  folder: string,
  outputs: Output[],
  out: (line: string) => void,
): Promise<void> {
  if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory())
    mkdirSync(resolvePath(folder), { recursive: true });
  const files = outputs.map((output) => {
    const path = join(folder, output.name);
    return { ...output, path, draft: `${path}.tmp` };
  });
  try {
    for (const { data, draft } of files)
      if (data !== undefined) await Bun.write(draft, data);
    const removed: string[] = [];
    for (const { path, data } of files.toReversed()) {
      if (statSync(path, { throwIfNoEntry: false }) === undefined) continue;
      rmSync(path);
      if (data === undefined) removed.push(path);
    }
    for (const { path, data, draft } of files) {
      if (data === undefined) continue;
      renameSync(draft, path);
      out(`Wrote ${path}`);
    }
    for (const path of removed) out(`Removed ${path}`);
  } finally {
    for (const { draft } of files) rmSync(draft, { force: true });
  }
}

/** A file of the output folder. One without data is removed if an earlier build left it there. */
interface Output {
  name: string;
  data?: string | Uint8Array;
}

/**
 * The files of a landmark: its two exterior drawings, the report of what they use and their
 * placement record. Where a request is given, and the record cannot be made or the drawings are
 * over the limits of the landmark's class, prints why and returns undefined. Without a request,
 * prints the same but returns the drawings, with the record left out if it cannot be made.
 */
async function landmarkOutputs(
  name: string,
  building: BuildingModel,
  pair: ExteriorPair,
  request: LandmarkFile | undefined,
  options: {
    folder: string;
    textureSize?: number;
    out: (line: string) => void;
  },
): Promise<Output[] | undefined> {
  const { folder, textureSize, out } = options;
  const placement = placementRecord(building, pair, request);
  if (!placement.ok) {
    if (placement.about === "record")
      out(
        "No placement record: the building breaks the following rules, whatever the request. Paths are in the record.",
      );
    else if (request === undefined)
      out(
        `No placement record: use --landmark <request> with a ${name}.landmark.json that settles the following. Paths are in the request.`,
      );
    else
      out("The request does not match the building. Paths are in the request.");
    for (const finding of placement.findings) out(formatFinding(finding));
  }
  const report = landmarkReport(building, pair, request?.class);
  const within = printReport(report, request, out);
  if (request !== undefined && !(placement.ok && within)) {
    const earlier = ["near.glb", "mid.glb", "report.json", "placement.json"]
      .map((ending) => join(folder, `${name}.${ending}`))
      .some((path) => existsSync(path));
    out(
      `Nothing was written.${earlier ? ` The files of an earlier build in ${folder} are unchanged.` : ""} Use --exteriors without --landmark to write the drawings.`,
    );
    return undefined;
  }
  const outputs: Output[] = [];
  for (const level of ["near", "mid"] as const) {
    outputs.push({
      name: `${name}.${level}.glb`,
      data: await writeGltf(pair[level], { textureSize }),
    });
  }
  outputs.push({
    name: `${name}.report.json`,
    data: `${JSON.stringify(report, null, 2)}\n`,
  });
  const record: Output = { name: `${name}.placement.json` };
  if (placement.ok)
    record.data = `${JSON.stringify(placement.record, null, 2)}\n`;
  return [...outputs, record];
}

/** The most features listed for a drawing that is over its limits. */
const MOST_FEATURES = 8;

/**
 * Prints what the drawings use of their limits and, for one that is over, what uses the most.
 * Returns whether both are within them.
 */
function printReport(
  report: LandmarkReport,
  request: LandmarkFile | undefined,
  out: (line: string) => void,
): boolean {
  for (const level of ["near", "mid"] as const)
    out(usageLine(level, report[level], report[level].limits));
  const findings = checkLimits(report);
  if (findings.length === 0) return true;
  for (const finding of findings) out(formatFinding(finding));
  for (const level of ["near", "mid"] as const) {
    const { triangles, materials, limits, byFeature, byMaterial } =
      report[level];
    if (triangles <= limits.triangles && materials <= limits.materials)
      continue;
    const features = Object.entries(byFeature);
    const most = features.slice(0, MOST_FEATURES);
    const more = features.length - most.length;
    out(
      `Triangles in the ${level} drawing by feature: ${listCounts(most)}${more > 0 ? ` and ${more} more` : ""}`,
    );
    out(
      `Triangles in the ${level} drawing by material: ${listCounts(Object.entries(byMaterial))}`,
    );
  }
  if (request?.class === undefined)
    out(
      'These are the limits of a standard landmark. A request can state "class": "compound" for a larger one.',
    );
  return false;
}

function usageLine(
  level: string,
  used: DrawingLimits,
  limits: DrawingLimits,
): string {
  return `${level} drawing: ${used.triangles} of ${limits.triangles} triangles, ${used.materials} of ${limits.materials} materials`;
}

function listCounts(counts: [string, number][]): string {
  return counts.map(([name, count]) => `${name} ${count}`).join(", ");
}

interface PackedOptions {
  near: string;
  mid: string;
  /** The name of the export, where the folder holds several. */
  name?: string;
}

function packedOptions(args: string[]): PackedOptions | undefined {
  const given = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) {
    const [flag, value] = [args[i] as string, args[i + 1]];
    if (
      !["--near", "--mid", "--name"].includes(flag) ||
      given.has(flag) ||
      !value ||
      value.startsWith("--")
    )
      return undefined;
    given.set(flag, value);
  }
  const [near, mid] = [given.get("--near"), given.get("--mid")];
  if (near === undefined || mid === undefined) return undefined;
  return { near, mid, name: given.get("--name") };
}

/**
 * Checks a packed pair of drawings against the export in a folder. Returns 1 where they do not
 * match it or are over its limits, and 2 where a file cannot be read.
 */
async function checkPackedFiles(
  folder: string,
  options: PackedOptions,
  out: (line: string) => void,
  err: (line: string) => void,
): Promise<number> {
  let reading = folder;
  const read = (path: string) => {
    reading = path;
    return readFileSync(path);
  };
  let files: Parameters<typeof checkPacked>;
  try {
    const ending = ".report.json";
    const names = readdirSync(folder)
      .filter((file) => file.endsWith(ending))
      .map((file) => basename(file, ending))
      .sort();
    const [only, ...others] = names;
    const name = options.name ?? only;
    if (name === undefined) {
      err(
        `${folder} has no export report. Use precinct build --exteriors to write one.`,
      );
      return 2;
    }
    if (options.name === undefined && others.length > 0) {
      err(
        `${folder} has more than one export: ${names.join(", ")}. Use --name <name> to choose one.`,
      );
      return 2;
    }
    const part = (ending: string) => read(join(folder, `${name}.${ending}`));
    const json = (ending: string): unknown =>
      JSON.parse(part(ending).toString("utf8"));
    files = [
      {
        report: json("report.json"),
        placement: json("placement.json"),
        near: part("near.glb"),
        mid: part("mid.glb"),
      },
      { near: read(options.near), mid: read(options.mid) },
    ];
  } catch (error) {
    err(
      `Cannot read ${reading}: ${error instanceof Error ? error.message : error}`,
    );
    return 2;
  }
  const { packed, findings } = checkPacked(...files);
  if (packed !== undefined) {
    const limits = landmarkLimits[packed.class];
    for (const level of ["near", "mid"] as const)
      out(usageLine(level, packed[level], limits[level]));
    out(
      `packed pair: ${packed.download} of ${limits.download} bytes to download, ${packed.resident} of ${limits.resident} bytes in memory`,
    );
  }
  for (const finding of findings) out(formatFinding(finding));
  return findings.some(isError) ? 1 : 0;
}

/**
 * Reads the landmark export request for a building file, or prints why it cannot be used and
 * returns the exit code.
 */
async function readLandmark(
  path: string,
  buildingFile: string,
  out: (line: string) => void,
  err: (line: string) => void,
): Promise<LandmarkFile | number> {
  if (!path.endsWith(".landmark.json")) {
    err("The request's file name must end in .landmark.json");
    return 2;
  }
  let text: string;
  try {
    text = await Bun.file(path).text();
  } catch (error) {
    err(
      `Cannot read ${path}: ${error instanceof Error ? error.message : error}`,
    );
    return 2;
  }
  const parsed = parseLandmark(text);
  if (!parsed.ok) {
    for (const finding of parsed.findings) out(formatFinding(finding));
    return 1;
  }
  const { building } = parsed.file;
  if (!isSameFile(join(dirname(path), building), buildingFile)) {
    out(
      formatFinding({
        category: "consistency",
        path: "/building",
        message: `"${building}" is not the building file being built`,
      }),
    );
    return 1;
  }
  return parsed.file;
}

function isSameFile(a: string, b: string): boolean {
  try {
    return realpathSync.native(a) === realpathSync.native(b);
  } catch {
    return false;
  }
}

/**
 * Draws the plan of each level of a building file and writes each to `folder` as an SVG file
 * named for the building file, the plot, building or wing, and the level.
 */
async function planFile(
  file: string,
  folder: string,
  out: (line: string) => void,
  err: (line: string) => void,
): Promise<number> {
  const building = await readModel(file, out, err);
  if (typeof building === "number") return building;
  const name = basename(file, ".building.json");
  const plans = drawPlans(building);
  if (plans.length === 0) {
    out("No level's section passes through a space, wall or mass");
    return 0;
  }
  mkdirSync(folder, { recursive: true });
  for (const plan of plans) {
    const path = join(folder, `${name}.${plan.holder}.${plan.level}.svg`);
    await Bun.write(path, plan.svg);
    out(`Wrote ${path}`);
  }
  return 0;
}

interface ServeOptions {
  host?: string;
  port?: number;
  look?: string;
  textureSize?: number;
}

/** The options of `precinct serve`, or undefined when they are not valid. */
function serveOptions(args: string[]): ServeOptions | undefined {
  const options: ServeOptions = {};
  for (let i = 0; i < args.length; i += 2) {
    const [flag, value] = [args[i], args[i + 1]];
    if (value === undefined) return undefined;
    if (flag === "--host" && options.host === undefined) {
      options.host = value;
    } else if (flag === "--port" && options.port === undefined) {
      const port = Number(value);
      if (!/^\d+$/.test(value) || port > 65535) return undefined;
      options.port = port;
    } else if (
      flag === "--texture-size" &&
      options.textureSize === undefined &&
      validTextureSize(value)
    ) {
      options.textureSize = Number(value);
    } else if (
      flag === "--look" &&
      options.look === undefined &&
      value &&
      !value.startsWith("--")
    ) {
      options.look = value;
    } else {
      return undefined;
    }
  }
  return options;
}

interface RenderOptions {
  browser: string;
  browserArgs: string[];
  folder: string;
  width: number;
  height: number;
  textureSize?: number;
}

/** The viewer's module, which the viewer commands load only when they run. */
interface ViewerModule {
  serve(
    file: string | readonly string[],
    options: Omit<ServeOptions, "look"> & {
      look?: Look;
      log?: (line: string) => void;
    },
  ): Promise<{ url: URL }>;
  render(
    file: string,
    options: RenderOptions & { look?: Look; log: (line: string) => void },
  ): Promise<boolean>;
}

/** The viewer's package. The library does not depend on it, so it is loaded by name. */
const viewerPackage = "precinct-viewer";

async function loadViewer(
  command: "serve" | "render",
  err: (line: string) => void,
): Promise<ViewerModule | undefined> {
  try {
    Bun.resolveSync(viewerPackage, import.meta.dir);
  } catch {
    err(
      `precinct ${command} needs the ${viewerPackage} package, which runs from the Precinct repository and is not yet released`,
    );
    return undefined;
  }
  return import(viewerPackage);
}

async function renderFile(
  file: string,
  args: string[],
  out: (line: string) => void,
  err: (line: string) => void,
): Promise<number> {
  if (!file.endsWith(".scene.json")) {
    err("The file name must end in .scene.json");
    return 2;
  }
  const options = new Map<string, string>();
  const browserArgs: string[] = [];
  for (let i = 0; i < args.length; i += 2) {
    const [flag, value] = [args[i], args[i + 1]];
    if (flag === "--browser-arg" && value) {
      browserArgs.push(value);
      continue;
    }
    if (
      flag === undefined ||
      ![
        "--out",
        "--browser",
        "--width",
        "--height",
        "--look",
        "--texture-size",
      ].includes(flag) ||
      options.has(flag) ||
      !value ||
      value.startsWith("--")
    ) {
      err(`Invalid option: ${flag}`);
      return 2;
    }
    options.set(flag, value);
  }
  const folder = options.get("--out");
  if (folder === undefined) {
    err("An output folder is required. Use --out <folder>.");
    return 2;
  }
  const browser = options.get("--browser") ?? process.env.PRECINCT_BROWSER;
  if (!browser) {
    err(
      "A browser path is required. Use --browser <path> or set PRECINCT_BROWSER.",
    );
    return 2;
  }
  const width = options.get("--width") ?? "1600";
  const height = options.get("--height") ?? "1000";
  for (const [flag, size] of [
    ["--width", width],
    ["--height", height],
  ] as const) {
    if (
      !/^\d+$/.test(size) ||
      !Number.isSafeInteger(Number(size)) ||
      Number(size) < 1
    ) {
      err(`${flag} must be a positive integer in pixels`);
      return 2;
    }
  }
  const textureSize = options.get("--texture-size");
  if (textureSize !== undefined && !validTextureSize(textureSize)) {
    err(
      `--texture-size must be a power of two from 1 to ${MAX_TEXTURE_SIZE} pixels`,
    );
    return 2;
  }
  const look = await loadLook(options.get("--look"), err);
  if (look === null) return 1;
  try {
    const viewer = await loadViewer("render", err);
    if (viewer === undefined) return 2;
    return (await viewer.render(file, {
      browser,
      browserArgs,
      folder,
      width: Number(width),
      height: Number(height),
      textureSize: textureSize === undefined ? undefined : Number(textureSize),
      look,
      log: out,
    }))
      ? 0
      : 1;
  } catch (error) {
    err(`Cannot render: ${error instanceof Error ? error.message : error}`);
    return 1;
  }
}

/**
 * Serves the viewer for a building file, or for a scene file and the building file it names, which
 * rebuilds the model each time either file changes. The server runs until the process ends.
 * Returns 2 when the viewer's package cannot be found or the server cannot start.
 */
async function serveFiles(
  paths: string[],
  { look: lookPath, ...options }: ServeOptions,
  out: (line: string) => void,
  err: (line: string) => void,
): Promise<number> {
  const look = await loadLook(lookPath, err);
  if (look === null) return 1;
  let url: URL;
  try {
    if (
      paths.some(
        (path) =>
          !/\.(?:building|scene)\.json$/i.test(path) &&
          !statSync(path, { throwIfNoEntry: false })?.isDirectory(),
      )
    ) {
      err(
        "Expected a folder or a file ending in .building.json or .scene.json",
      );
      return 2;
    }
    const viewer = await loadViewer("serve", err);
    if (viewer === undefined) return 2;
    ({ url } = await viewer.serve(paths, { ...options, look, log: out }));
  } catch (error) {
    err(`Cannot serve: ${error instanceof Error ? error.message : error}`);
    return 2;
  }
  out(
    `Serving ${paths.join(", ")} at ${addressesOf(url, networkInterfaces()).join(", ")}`,
  );
  return 0;
}

/**
 * The addresses at which a server listening at `url` can be opened. Where it listens on every
 * address, these are `localhost` and the machine's IPv4 addresses on its networks, since a browser
 * cannot open the wildcard address itself.
 */
export function addressesOf(
  url: URL,
  interfaces: Record<
    string,
    { address: string; family: string; internal: boolean }[] | undefined
  >,
): string[] {
  if (url.hostname !== "0.0.0.0" && url.hostname !== "[::]") return [url.href];
  const at = (host: string) => {
    const address = new URL(url);
    address.hostname = host;
    return address.href;
  };
  const lan = Object.values(interfaces)
    .flatMap((infos) => infos ?? [])
    .filter((info) => info.family === "IPv4" && !info.internal)
    .map((info) => at(info.address));
  return [at("localhost"), ...lan];
}

/**
 * The check for a file, chosen by the end of its name: a building file, or a scene file or landmark
 * export request, which is checked against the building file it names, read from the folder that
 * holds it.
 */
export function checkerFor(
  path: string,
): ((text: string) => Promise<Finding[]>) | undefined {
  if (path.endsWith(".building.json")) {
    return (text) => Promise.resolve(checkBuilding(text));
  }
  if (path.endsWith(".scene.json")) {
    return async (text) => {
      const parsed = parseScene(text);
      if (!parsed.ok) return parsed.findings;
      const building = await namedBuilding(path, parsed.file.building);
      return scene.resolveScene(parsed.file, building).findings;
    };
  }
  if (path.endsWith(".landmark.json")) {
    return async (text) => {
      const parsed = parseLandmark(text);
      if (!parsed.ok) return parsed.findings;
      const building = await namedBuilding(path, parsed.file.building);
      if (typeof building !== "string")
        return checkAssignments(building, parsed.file);
      return [
        { category: "consistency", message: building, path: "/building" },
      ];
    };
  }
  return undefined;
}

/** The model of the building file that the file at `path` names, or why there is none. */
async function namedBuilding(
  path: string,
  building: string,
): Promise<BuildingModel | string> {
  let text: string;
  try {
    text = await Bun.file(join(dirname(path), building)).text();
  } catch {
    return scene.unreadBuilding(building);
  }
  const parsed = checkBuilding(text).some(isError)
    ? undefined
    : parseBuilding(text);
  return parsed?.ok
    ? resolve(parsed.file).building
    : scene.faultyBuilding(building);
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2));
}
