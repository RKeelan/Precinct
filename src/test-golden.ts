function sha256(input: string | Uint8Array): string {
  // biome-ignore lint/plugin/no-raw-golden-hash: the golden helpers define what is safe to hash.
  return Bun.CryptoHasher.hash("sha256", input, "hex");
}

/** A fingerprint of JSON data with exact values and a defined member order. */
export function exactJsonDigest(data: unknown): string {
  return sha256(JSON.stringify(data));
}

interface GlbGeometry {
  accessors: {
    bufferView: number;
    byteOffset?: number;
    componentType: number;
    count: number;
    type: string;
    min?: number[];
    max?: number[];
  }[];
  bufferViews: { byteOffset?: number; byteStride?: number }[];
  meshes?: {
    name: string;
    primitives: [{ attributes: Record<string, number>; indices: number }];
    extras: {
      pieces: [string, string, string, number, number, ...unknown[]][];
    };
  }[];
}

export interface PieceDigest {
  feature: string;
  material: string;
  part: string;
  side: string;
  occurrence: number;
  triangles: number;
  digest: string;
}

const widthOf = (type: string) =>
  type === "VEC2" ? 2 : type === "VEC3" ? 3 : 0;

/**
 * Fingerprint a Precinct GLB in its emitted order. Float attributes and bounds are rounded
 * to multiples of 1e-5, or 10 µm for positions. All other JSON and binary data is hashed exactly.
 */
export function glbDigest(bytes: Uint8Array): string {
  return glbGolden(bytes).digest;
}

export function glbGolden(bytes: Uint8Array, includePieces = false) {
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const jsonEnd = 20 + header.getUint32(12, true);
  const gltf: GlbGeometry = JSON.parse(
    new TextDecoder().decode(bytes.subarray(20, jsonEnd)),
  );
  const binary = Uint8Array.from(bytes.subarray(jsonEnd + 8));
  const view = new DataView(binary.buffer);
  const snap = (value: number) => 0 + Math.round(value * 100_000) / 100_000;
  for (const accessor of gltf.accessors ?? []) {
    if (accessor.componentType !== 5126) continue;
    const width = widthOf(accessor.type);
    if (!width) throw new Error(`Unexpected float accessor: ${accessor.type}`);
    const buffer = gltf.bufferViews[accessor.bufferView];
    const start = (buffer?.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
    const stride = buffer?.byteStride ?? width * 4;
    if (accessor.min) accessor.min = accessor.min.map(snap);
    if (accessor.max) accessor.max = accessor.max.map(snap);
    for (let vertex = 0; vertex < accessor.count; vertex++) {
      for (let component = 0; component < width; component++) {
        const offset = start + vertex * stride + component * 4;
        view.setFloat32(offset, snap(view.getFloat32(offset, true)), true);
      }
    }
  }
  return {
    digest: exactJsonDigest([gltf, sha256(binary)]),
    pieces: includePieces ? pieceDigests(gltf, view) : [],
  };
}

function pieceDigests(gltf: GlbGeometry, view: DataView): PieceDigest[] {
  return (gltf.meshes ?? []).flatMap(
    ({ name: material, primitives: [primitive], extras }) => {
      const reader = (index: number, size: number) => {
        const accessor = gltf.accessors[index];
        if (!accessor) throw new Error(`Missing accessor ${index}`);
        const buffer = gltf.bufferViews[accessor.bufferView];
        const start = (buffer?.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
        return [start, buffer?.byteStride ?? size] as const;
      };
      const short = gltf.accessors[primitive.indices]?.componentType === 5123;
      const [indexStart, indexStride] = reader(
        primitive.indices,
        short ? 2 : 4,
      );
      const attributes = Object.entries(primitive.attributes).map(
        ([name, index]) => {
          const width = widthOf(gltf.accessors[index]?.type ?? "");
          const [start, stride] = reader(index, width * 4);
          return [
            name,
            (vertex: number) =>
              Array.from({ length: width }, (_, i) =>
                view.getFloat32(start + vertex * stride + i * 4, true),
              ),
          ] as const;
        },
      );
      const occurrences = new Map<string, number>();
      return extras.pieces.map(
        ([feature, part, side, start, count, ...metadata]) => {
          const key = JSON.stringify([feature, part, side]);
          const occurrence = (occurrences.get(key) ?? 0) + 1;
          occurrences.set(key, occurrence);
          const vertices = new Map<number, number>();
          const indices = Array.from({ length: count }, (_, i) => {
            const offset = indexStart + (start + i) * indexStride;
            const vertex = short
              ? view.getUint16(offset, true)
              : view.getUint32(offset, true);
            const local = vertices.get(vertex) ?? vertices.size;
            vertices.set(vertex, local);
            return local;
          });
          return {
            feature,
            material,
            part,
            side,
            occurrence,
            triangles: count / 3,
            digest: exactJsonDigest([
              metadata,
              indices,
              attributes.map(([name, read]) => [
                name,
                Array.from(vertices.keys(), read),
              ]),
            ]),
          };
        },
      );
    },
  );
}

export function pieceDigestDifferences(
  expected: PieceDigest[],
  actual: PieceDigest[],
): string[] {
  const keyOf = ({ feature, material, part, side, occurrence }: PieceDigest) =>
    JSON.stringify([feature, material, part, side, occurrence]);
  const remaining = new Map(expected.map((piece) => [keyOf(piece), piece]));
  const differences: string[] = [];
  for (const piece of actual) {
    const key = keyOf(piece);
    const before = remaining.get(key);
    remaining.delete(key);
    if (before === undefined)
      differences.push(`Added ${key} (${piece.triangles} triangles)`);
    else if (before.digest !== piece.digest) {
      differences.push(
        `${key}: ${before.triangles} → ${piece.triangles} triangles, ${before.digest} → ${piece.digest}`,
      );
    }
  }
  for (const [key, piece] of remaining)
    differences.push(`Removed ${key} (${piece.triangles} triangles)`);
  return differences;
}
