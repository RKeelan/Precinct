import { afterAll, expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { encodePng } from "../../../src/gltf/png.ts";
import { render } from "./render.ts";
import { serve } from "./server.ts";

const example = resolve(import.meta.dir, "../../../examples/house.scene.json");
const scratch = mkdtempSync(join(tmpdir(), ".render-test-"));
// One transparent pixel.
const png = Buffer.from(await encodePng(new Uint8Array(4), 1, 1));

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function options(name: string) {
  const lines: string[] = [];
  return {
    browser: "browser",
    folder: join(scratch, name),
    width: 1,
    height: 1,
    lines,
    log: (line: string) => lines.push(line),
  };
}

function stillUrl(page: URL, camera: string) {
  const url = new URL("/stills", page);
  url.searchParams.set("token", page.searchParams.get("render") ?? "");
  url.searchParams.set("camera", camera);
  return url;
}

test.each([false, true])(
  "writes each PNG when profile removal fails: %s",
  async (busy) => {
    const browserArgs = ["--no-sandbox", "--disable-gpu-vsync"];
    const config = {
      ...options(busy ? "busy-profile" : "success"),
      browserArgs,
    };
    const exited = Promise.withResolvers<number>();
    let upload: Promise<void> | undefined;
    let page: URL | undefined;
    let profile: string | undefined;
    let profileExistsAtExit = false;
    let removalAttempts = 0;
    const cameras = [
      "from-door",
      "ground-floor",
      "ground-plan",
      "kitchen",
      "street",
      "yard",
    ];
    async function postStills(url: URL) {
      const post = (url: URL) => fetch(url, { method: "POST", body: png });
      expect((await post(stillUrl(url, "../unknown"))).status).toBe(404);
      const wrongToken = stillUrl(url, "from-door");
      wrongToken.searchParams.set("token", "wrong");
      expect((await post(wrongToken)).status).toBe(404);
      for (const camera of cameras.slice(0, -1)) {
        expect((await post(stillUrl(url, camera))).status).toBe(204);
      }
      // Shutdown may interrupt the final response after the file has been written.
      await post(stillUrl(url, "yard")).catch(() => {});
    }
    const remove = rmSync;
    const mock = busy
      ? spyOn(fs, "rmSync").mockImplementation((path, options) => {
          if (path === profile) {
            removalAttempts++;
            throw new Error("EBUSY: resource busy or locked");
          }
          remove(path, options);
        })
      : undefined;
    try {
      expect(
        await render(example, config, (args) => {
          expect(args[0]).toBe(resolve("browser"));
          expect(args.slice(2, -1)).toEqual([
            expect.stringMatching(/^--user-data-dir=/),
            "--no-first-run",
            "--disable-background-networking",
            "--use-angle=swiftshader",
            "--enable-unsafe-swiftshader",
            ...browserArgs,
          ]);
          expect(args[1]).toBe("--headless=new");
          profile = args
            .find((arg) => arg.startsWith("--user-data-dir="))
            ?.slice(16);
          expect(profile && existsSync(profile)).toBe(true);
          page = new URL(args.at(-1) ?? "");
          expect(page.searchParams.get("width")).toBe("1");
          expect(page.searchParams.get("height")).toBe("1");
          upload = postStills(page).catch((error) => {
            exited.resolve(1);
            throw error;
          });
          void upload.catch(() => {});
          return {
            exited: exited.promise,
            kill: () => {
              setTimeout(() => {
                profileExistsAtExit = existsSync(profile ?? "");
                exited.resolve(0);
              }, 20);
            },
          };
        }),
      ).toBe(true);
      await upload;
      const names = cameras.map((id) => `afternoon-call.${id}.png`);
      expect(readdirSync(config.folder).sort()).toEqual(names);
      for (const name of names) {
        expect(
          Buffer.from(await Bun.file(join(config.folder, name)).arrayBuffer()),
        ).toEqual(png);
      }
      expect(profileExistsAtExit).toBe(true);
      expect(existsSync(profile ?? "")).toBe(busy);
      if (busy) {
        expect(removalAttempts).toBeGreaterThan(1);
        expect(config.lines).toContain(
          `Warning: Cannot remove browser profile ${profile}: Error: EBUSY: resource busy or locked`,
        );
      }
      await expect(exited.promise).resolves.toBe(0);
      await expect(fetch(page as URL)).rejects.toThrow();
    } finally {
      mock?.mockRestore();
      if (profile !== undefined)
        remove(profile, { recursive: true, force: true });
    }
  },
);

test("the interactive viewer has no still upload endpoint", async () => {
  const viewer = await serve(example, { port: 0 });
  try {
    const response = await fetch(stillUrl(viewer.url, "from-door"), {
      method: "POST",
      body: png,
    });
    expect(response.status).toBe(404);
  } finally {
    await viewer.stop();
  }
});

test.each([
  ["bad PNG", false, "Expected a 1 by 1 PNG"],
  ["camera error", true, "The viewer could not take up the camera"],
] as const)("reports a %s by camera id", async (name, pageError, reason) => {
  const exited = Promise.withResolvers<number>();
  await expect(
    render(example, options(name), (args) => {
      const url = stillUrl(new URL(args.at(-1) ?? ""), "from-door");
      if (pageError) url.searchParams.set("error", "");
      void fetch(url, { method: "POST", body: reason }).catch(() => {});
      return { exited: exited.promise, kill: () => exited.resolve(0) };
    }),
  ).rejects.toThrow(`Cannot render camera from-door: ${reason}`);
});

test("reports cameras still pending when the browser exits", async () => {
  await expect(
    render(example, options("exit"), () => ({
      exited: Promise.resolve(9),
      kill() {},
    })),
  ).rejects.toThrow("Browser exited (9) before rendering cameras: from-door");
});

test("times out and kills a stalled browser", async () => {
  const exited = Promise.withResolvers<number>();
  await expect(
    render(
      example,
      options("timeout"),
      () => ({
        exited: exited.promise,
        kill: () => exited.resolve(0),
      }),
      20,
    ),
  ).rejects.toThrow("Timed out waiting for cameras: from-door");
  await expect(exited.promise).resolves.toBe(0);
});

test.each([
  [
    "invalid-scene",
    { cameras: { wrong: { view: "whole", of: "unknown" } } },
    false,
    "unknown",
  ],
  [
    "invalid-building",
    { building: "missing.building.json" },
    false,
    "Cannot read",
  ],
  ["no-cameras", { cameras: {} }, true, "No saved cameras"],
] as const)("%s exits without a browser", async (name, change, ok, message) => {
  const file = join(scratch, `${name}.scene.json`);
  const scene = await Bun.file(example).json();
  await Bun.write(
    join(scratch, "house.building.json"),
    Bun.file(resolve(import.meta.dir, "../../../examples/house.building.json")),
  );
  await Bun.write(file, JSON.stringify({ ...scene, ...change }));
  const config = options(name);
  expect(
    await render(file, config, () => {
      throw new Error("Unexpected browser launch");
    }),
  ).toBe(ok);
  expect(config.lines.join("\n")).toContain(message);
  expect(existsSync(config.folder)).toBe(false);
});
