function sha256(input: string | Uint8Array): string {
  // biome-ignore lint/plugin/no-raw-golden-hash: the golden helpers define what is safe to hash.
  return Bun.CryptoHasher.hash("sha256", input, "hex");
}

/** A fingerprint of JSON data with exact values and a defined member order. */
export function exactJsonDigest(data: unknown): string {
  return sha256(JSON.stringify(data));
}

interface GlbGeometry {
  meshes: { primitives: { attributes: { NORMAL: number } }[] }[];
  accessors: { bufferView: number; componentType: number; count: number }[];
  bufferViews: { byteOffset?: number; byteStride?: number }[];
}

/** Fingerprint a Precinct GLB, ignoring only round-off in nominally zero normal components. */
export function glbDigest(bytes: Uint8Array): string {
  const normalised = Uint8Array.from(bytes);
  const view = new DataView(normalised.buffer);
  const jsonEnd = 20 + view.getUint32(12, true);
  const gltf: GlbGeometry = JSON.parse(
    new TextDecoder().decode(normalised.subarray(20, jsonEnd)),
  );
  for (const { primitives } of gltf.meshes ?? []) {
    for (const { attributes } of primitives) {
      const accessor = gltf.accessors[attributes.NORMAL];
      if (accessor?.componentType !== 5126)
        throw new Error("Expected a float32 normal accessor");
      const buffer = gltf.bufferViews[accessor.bufferView];
      const start = jsonEnd + 8 + (buffer?.byteOffset ?? 0);
      const stride = buffer?.byteStride ?? 12;
      for (let vertex = 0; vertex < accessor.count; vertex++) {
        for (let component = 0; component < 3; component++) {
          const offset = start + vertex * stride + component * 4;
          if (Math.abs(view.getFloat32(offset, true)) < 1e-12)
            view.setFloat32(offset, 0, true);
        }
      }
    }
  }
  return sha256(normalised);
}
