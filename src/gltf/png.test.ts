import { describe, expect, test } from "bun:test";
import { inflateSync } from "node:zlib";
import { adler32, crc32, encodePng, zlibStored } from "./png.ts";

const text = (value: string) => new TextEncoder().encode(value);

/** The chunks of a PNG, each with its type, data and stored CRC. */
function chunks(
  png: Uint8Array,
): { type: string; data: Uint8Array; crc: number }[] {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const result = [];
  for (let at = 8; at < png.length;) {
    const length = view.getUint32(at);
    const type = new TextDecoder().decode(png.subarray(at + 4, at + 8));
    const data = png.subarray(at + 8, at + 8 + length);
    const crc = view.getUint32(at + 8 + length);
    expect(crc).toBe(Bun.hash.crc32(png.subarray(at + 4, at + 8 + length)));
    result.push({ type, data, crc });
    at += 12 + length;
  }
  return result;
}

/** An image of 3 by 2 pixels, each a different colour, some partly transparent. */
const pixels = new Uint8ClampedArray([
  255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 10, 20, 30, 128, 40, 50, 60,
  0, 255, 255, 255, 255,
]);

describe("encodePng", () => {
  for (const compress of [false, true]) {
    test(`writes the signature, the header, the image data and the end, ${compress ? "compressed" : "stored"}`, async () => {
      const png = await encodePng(pixels, 3, 2, compress);
      expect([...png.subarray(0, 8)]).toEqual([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      ]);
      const [header, data, end, ...rest] = chunks(png);
      expect(rest).toEqual([]);
      expect(header?.type).toBe("IHDR");
      expect([...(header?.data ?? [])]).toEqual([
        0, 0, 0, 3, 0, 0, 0, 2, 8, 6, 0, 0, 0,
      ]);
      expect(data?.type).toBe("IDAT");
      expect(end?.type).toBe("IEND");
      expect(end?.data.length).toBe(0);

      // Each row starts with filter type 0, then the row's pixels.
      const raw = inflateSync(data?.data ?? new Uint8Array());
      expect([...raw]).toEqual([
        0,
        ...pixels.subarray(0, 12),
        0,
        ...pixels.subarray(12),
      ]);

      const metadata = await new Bun.Image(png).metadata();
      expect(metadata).toMatchObject({ width: 3, height: 2, format: "png" });
    });
  }

  test("compresses where CompressionStream is available", async () => {
    const plain = new Uint8ClampedArray(64 * 64 * 4).fill(200);
    const png = await encodePng(plain, 64, 64);
    expect(png.length).toBeLessThan(plain.length / 10);
  });

  test("rejects pixels of the wrong length", async () => {
    await expect(encodePng(pixels, 2, 2)).rejects.toThrow(
      "an image of 2 by 2 pixels needs 16 bytes, not 24",
    );
  });
});

describe("zlibStored", () => {
  test("stores data in blocks of at most 65535 bytes that inflate to the data", () => {
    const data = new Uint8Array(70_000).map((_, i) => (i * 7) % 251);
    const stored = zlibStored(data);
    expect(stored.length).toBe(2 + 2 * 5 + data.length + 4);
    expect(new Uint8Array(inflateSync(stored))).toEqual(data);
    expect(new Uint8Array(inflateSync(zlibStored(new Uint8Array(0))))).toEqual(
      new Uint8Array(0),
    );
  });
});

describe("checksums", () => {
  test("crc32 and adler32 give the published values", () => {
    expect(crc32(text("123456789"))).toBe(0xcbf43926);
    expect(crc32(text("IEND"))).toBe(0xae426082);
    expect(adler32(text("Wikipedia"))).toBe(0x11e60398);
    expect(adler32(new Uint8Array(0))).toBe(1);
  });

  test("adler32 stays exact over long data", () => {
    const data = new Uint8Array(100_000).fill(255);
    let a = 1;
    let b = 0;
    for (const byte of data) {
      a = (a + byte) % 65521;
      b = (b + a) % 65521;
    }
    expect(adler32(data)).toBe(((b << 16) | a) >>> 0);
  });
});
