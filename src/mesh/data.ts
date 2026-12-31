/** Checking, freezing and moving the faces held in mesh buffers. */

import type { MeshData, Piece, Vec3 } from "../look.ts";
import { cross, dot, sub } from "./vec3.ts";

/** The four vertex arrays and the indices of a mesh, as a `MeshBuffer` or a `MeshData` holds them. */
export interface MeshArrays {
  positions: ArrayLike<number>;
  normals: ArrayLike<number>;
  uvs: ArrayLike<number>;
  colours: ArrayLike<number>;
  indices: ArrayLike<number>;
}

/** A mesh that can be appended to, as a `MeshBuffer` can. */
export interface GrowableMesh {
  positions: number[];
  normals: number[];
  uvs: number[];
  colours: number[];
  indices: number[];
}

/** A placement's frame: its origin, and its rotation about z in degrees anticlockwise from above. */
export interface Frame {
  origin: Vec3;
  rotation: number;
}

const attributes = [
  ["positions", 3],
  ["normals", 3],
  ["uvs", 2],
  ["colours", 3],
] as const;

/**
 * How far a normal's length may be from 1. The Khronos glTF validator accepts a little more, so a
 * mesh that passes this check passes its check of unit normals too.
 */
const unitTolerance = 0.005;

/**
 * Checks that a mesh's faces are valid: the four vertex arrays hold the same number of vertices,
 * every index names a vertex, every component stays finite in float32, every normal is a unit vector to within
 * `unitTolerance`, and every triangle has an area greater than zero and runs anticlockwise seen
 * from the side its first corner's normal points to. Returns a description of each kind of fault
 * found, or nothing when the faces are valid.
 */
export function checkMesh(mesh: MeshArrays): string[] {
  const problems: string[] = [];
  const counts: number[] = [];
  for (const [name, size] of attributes) {
    const length = mesh[name].length;
    if (length % size !== 0) {
      problems.push(
        `${name} holds ${length} numbers, which is not a multiple of ${size}`,
      );
    }
    counts.push(Math.floor(length / size));
  }
  if (counts.some((count) => count !== counts[0])) {
    const [positions, normals, uvs, colours] = counts;
    problems.push(
      `the vertex arrays disagree in length: ${positions} positions, ${normals} normals, ${uvs} uvs and ${colours} colours`,
    );
  }
  const { indices } = mesh;
  if (indices.length % 3 !== 0) {
    problems.push(
      `indices holds ${indices.length} numbers, which is not a multiple of 3`,
    );
  }

  for (const [name] of attributes) {
    const fault = scan(mesh[name], (value) => !Number.isFinite(value));
    if (fault) problems.push(`${name} ${fault} not finite`);
    const overflow = scan(
      mesh[name],
      (value) => Number.isFinite(value) && !Number.isFinite(Math.fround(value)),
    );
    if (overflow) problems.push(`${name} ${overflow} outside float32 range`);
  }
  const vertices = Math.min(...counts);
  const names = (index: number) =>
    Number.isInteger(index) && index >= 0 && index < vertices;
  const fault = scan(indices, (index) => !names(index));
  if (fault) problems.push(`indices ${fault} not the number of a vertex`);

  const { normals } = mesh;
  let skewed = 0;
  let firstSkewed = -1;
  for (let i = 0; i + 2 < normals.length; i += 3) {
    const length = Math.hypot(
      normals[i] as number,
      normals[i + 1] as number,
      normals[i + 2] as number,
    );
    if (Math.abs(length - 1) > unitTolerance) {
      skewed++;
      if (firstSkewed < 0) firstSkewed = i / 3;
    }
  }
  if (skewed > 0) {
    problems.push(
      `${skewed} ${skewed === 1 ? "normal is" : "normals are"} not of unit length, the first at vertex ${firstSkewed}`,
    );
  }

  const { positions } = mesh;
  const flat = { count: 0, first: -1 };
  const clockwise = { count: 0, first: -1 };
  const tally = (fault: { count: number; first: number }, at: number) => {
    fault.count++;
    if (fault.first < 0) fault.first = at;
  };
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const corners = [indices[i], indices[i + 1], indices[i + 2]] as number[];
    if (!corners.every(names)) continue;
    const geometric = triangleNormal(positions, corners);
    if (!(Math.hypot(...geometric) > 0)) {
      tally(flat, i);
      continue;
    }
    const normal = vector(normals, corners[0] as number);
    if (normal.every(Number.isFinite) && !(dot(geometric, normal) > 0)) {
      tally(clockwise, i);
    }
  }
  if (flat.count > 0) {
    problems.push(
      `${flat.count} ${flat.count === 1 ? "triangle has" : "triangles have"} no area, the first at index ${flat.first}`,
    );
  }
  if (clockwise.count > 0) {
    problems.push(
      `${clockwise.count} ${clockwise.count === 1 ? "triangle does" : "triangles do"} not run anticlockwise seen from the normal's side, the first at index ${clockwise.first}`,
    );
  }
  return problems;
}

function vector(array: ArrayLike<number>, v: number): Vec3 {
  return [
    array[3 * v] as number,
    array[3 * v + 1] as number,
    array[3 * v + 2] as number,
  ];
}

function triangleNormal(positions: ArrayLike<number>, corners: number[]): Vec3 {
  const [a, b, c] = corners.map((v) => vector(positions, v)) as [
    Vec3,
    Vec3,
    Vec3,
  ];
  return cross(sub(b, a), sub(c, a));
}

/**
 * Checks that each buffer's pieces divide its triangles among them: every piece names a buffer of
 * the model, starts on a triangle and holds whole triangles within the buffer, no two pieces of a
 * buffer overlap, and together they take in every index. Returns a description of each bad piece,
 * naming it by its place in `pieces`, or nothing when the pieces are valid.
 */
export function checkPieces(model: {
  buffers: Record<string, { indices: ArrayLike<number> }>;
  pieces: readonly Piece[];
}): string[] {
  const problems: string[] = [];
  const name = (i: number, piece: Piece) =>
    `piece ${i} (${piece.part} of ${piece.feature})`;
  const byBuffer = new Map<string, number[]>();
  model.pieces.forEach((piece, i) => {
    const buffer = model.buffers[piece.material];
    const { start, count } = piece;
    if (buffer === undefined) {
      problems.push(
        `${name(i, piece)} is in ${piece.material}, which has no buffer`,
      );
    } else if (
      !Number.isInteger(start) ||
      !Number.isInteger(count) ||
      start % 3 !== 0 ||
      count % 3 !== 0 ||
      start < 0 ||
      count < 0
    ) {
      problems.push(
        `${name(i, piece)} starts at ${start} with ${count} indices, which is not a whole number of triangles`,
      );
    } else if (start + count > buffer.indices.length) {
      problems.push(
        `${name(i, piece)} ends at ${start + count}, past the ${buffer.indices.length} indices of ${piece.material}`,
      );
    } else {
      const places = byBuffer.get(piece.material);
      if (places === undefined) byBuffer.set(piece.material, [i]);
      else places.push(i);
    }
  });
  for (const [material, buffer] of Object.entries(model.buffers)) {
    const order = (byBuffer.get(material) ?? []).sort(
      (a, b) =>
        (model.pieces[a] as Piece).start - (model.pieces[b] as Piece).start,
    );
    let end = 0;
    for (const i of order) {
      const piece = model.pieces[i] as Piece;
      if (piece.count === 0) continue;
      if (piece.start < end) {
        problems.push(
          `${name(i, piece)} overlaps another piece of ${material}`,
        );
      } else if (piece.start > end) {
        problems.push(
          `indices ${end} to ${piece.start - 1} of ${material} are in no piece`,
        );
      }
      end = Math.max(end, piece.start + piece.count);
    }
    if (end < buffer.indices.length) {
      problems.push(
        `indices ${end} to ${buffer.indices.length - 1} of ${material} are in no piece`,
      );
    }
  }
  return problems;
}

/**
 * Describes the numbers in `values` for which `bad` holds, as the start of a sentence for the
 * caller to finish: "has 2 numbers, the first at 5, that are".
 */
function scan(
  values: ArrayLike<number>,
  bad: (value: number) => boolean,
): string | undefined {
  let count = 0;
  let first = -1;
  for (let i = 0; i < values.length; i++) {
    if (bad(values[i] as number)) {
      count++;
      if (first < 0) first = i;
    }
  }
  if (count === 0) return undefined;
  return count === 1
    ? `has 1 number, at ${first}, that is`
    : `has ${count} numbers, the first at ${first}, that are`;
}

/** Copies a mesh into typed arrays, clamping each colour component to the range from 0 to 1. */
export function freezeMesh(mesh: MeshArrays): MeshData {
  const colours = new Float32Array(mesh.colours.length);
  for (let i = 0; i < colours.length; i++) {
    colours[i] = Math.min(Math.max(mesh.colours[i] as number, 0), 1);
  }
  return {
    positions: Float32Array.from(mesh.positions),
    normals: Float32Array.from(mesh.normals),
    uvs: Float32Array.from(mesh.uvs),
    colours,
    indices: Uint32Array.from(mesh.indices),
  };
}

/**
 * Appends the faces of `source` to `target`, moving them from `frame` into the frame that holds
 * it: each position is turned about z by the frame's rotation and moved by its origin, and each
 * normal is turned. Without a frame the faces are appended as they are. Returns the range of
 * `target.indices` that the source's triangles take up.
 */
export function appendMesh(
  target: GrowableMesh,
  source: MeshArrays,
  frame?: Frame,
): { start: number; count: number } {
  const [cos, sin] = frame ? turn(frame.rotation) : [1, 0];
  const [ox, oy, oz] = frame ? frame.origin : [0, 0, 0];
  const base = target.positions.length / 3;
  const start = target.indices.length;
  const { positions, normals } = source;
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const x = positions[i] as number;
    const y = positions[i + 1] as number;
    target.positions.push(
      ox + cos * x - sin * y,
      oy + sin * x + cos * y,
      oz + (positions[i + 2] as number),
    );
  }
  for (let i = 0; i + 2 < normals.length; i += 3) {
    const x = normals[i] as number;
    const y = normals[i + 1] as number;
    target.normals.push(
      cos * x - sin * y,
      sin * x + cos * y,
      normals[i + 2] as number,
    );
  }
  for (let i = 0; i < source.uvs.length; i++)
    target.uvs.push(source.uvs[i] as number);
  for (let i = 0; i < source.colours.length; i++) {
    target.colours.push(source.colours[i] as number);
  }
  for (let i = 0; i < source.indices.length; i++) {
    target.indices.push(base + (source.indices[i] as number));
  }
  return { start, count: source.indices.length };
}

/**
 * The cosine and sine of a turn of `degrees`. A whole number of quarter turns gives exact values,
 * without the rounding of `Math.cos` and `Math.sin`.
 */
export function turn(degrees: number): [number, number] {
  const angle = ((degrees % 360) + 360) % 360;
  if (angle === 0) return [1, 0];
  if (angle === 90) return [0, 1];
  if (angle === 180) return [-1, 0];
  if (angle === 270) return [0, -1];
  const radians = (angle * Math.PI) / 180;
  return [Math.cos(radians), Math.sin(radians)];
}
