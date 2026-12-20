import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "../server.ts";

/** Runs in the browser. The proxy sends this script before the viewer's module. */
async function exercisePage() {
  // Keep the last frame in the drawing buffer so the test can compare rendered pixels.
  const getContext = HTMLCanvasElement.prototype.getContext;
  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    value(this: HTMLCanvasElement, type: string, options: object) {
      return Reflect.apply(getContext, this, [
        type,
        type.startsWith("webgl")
          ? { ...options, preserveDrawingBuffer: true }
          : options,
      ]);
    },
  });
  const check = (ok: boolean, message: string) => {
    if (!ok) throw new Error(message);
  };
  const menu = (id: string) =>
    document.querySelector<HTMLSelectElement>(id) as HTMLSelectElement;
  const choose = (select: HTMLSelectElement, label: string) => {
    const option = [...select.options].find((item) => item.text === label);
    if (option === undefined) throw new Error(`Missing option ${label}`);
    select.value = option.value;
    select.dispatchEvent(new Event("change"));
  };
  const frames = async () => {
    for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
  };
  let result = "ok";
  try {
    const file = menu("#file-select");
    const scene = menu("#scene-select");
    const camera = menu("#camera-select");
    const canvas = document.querySelector("canvas") as HTMLCanvasElement;
    const image = () => canvas.toDataURL();
    for (let i = 0; camera.options.length === 0 && i < 200; i++) await frames();
    const modelRequests = () =>
      performance
        .getEntriesByType("resource")
        .filter((entry) => new URL(entry.name).pathname.endsWith("/model.glb"))
        .length;
    const loaded = async (count: number) => {
      for (let i = 0; i < 200; i++) {
        await frames();
        if (modelRequests() > count) return;
      }
      throw new Error("Model did not load");
    };
    await loaded(0);
    check(
      file.labels?.[0] === file.form?.firstElementChild,
      "File must be first",
    );
    check(
      [...file.options].map((item) => item.text).join() ===
        "garden.building.json,park.building.json",
      "Missing files",
    );
    check(
      scene.selectedOptions[0]?.text === "Arrival",
      "CLI scene not selected",
    );
    check(
      camera.labels?.[0]?.textContent?.includes("Saved view") === true,
      "Missing Saved view label",
    );
    check(
      [...scene.options].map((item) => item.text).join() ===
        "None,Arrival,departure",
      "Wrong scenes",
    );
    choose(scene, "None");
    check(
      camera.disabled && camera.getClientRects().length > 0,
      "None should disable the visible Saved view",
    );
    const whole = document.querySelector<HTMLInputElement>(
      '#view-select input[value="whole"]',
    );
    if (whole === null) throw new Error("Missing Whole view");
    whole.click();
    check(whole.checked, "Whole view should be selected");
    await frames();
    const empty = image();
    choose(scene, "Arrival");
    choose(camera, "Across");
    await frames();
    const arrival = image();
    check(arrival !== empty, "Arrival figure did not draw");
    canvas.dispatchEvent(
      new WheelEvent("wheel", {
        deltaY: -120,
        clientX: 260,
        clientY: 230,
        cancelable: true,
      }),
    );
    await frames();
    const moved = image();
    check(moved !== arrival, "The camera did not move");
    choose(scene, "departure");
    choose(camera, "Across");
    await frames();
    check(
      image() !== arrival && image() !== empty,
      "Departure should draw its own figure",
    );
    choose(camera, "side");
    choose(scene, "Arrival");
    await frames();
    check(camera.value === "across", "Arrival did not remember its saved view");
    check(image() === moved, "Arrival did not restore the moved camera");
    choose(scene, "departure");
    check(
      camera.value === "side",
      "Departure did not remember its own saved view",
    );
    choose(scene, "None");
    await frames();
    check(image() === empty, "None left figures visible");
    let count = modelRequests();
    choose(file, "park.building.json");
    await loaded(count);
    check(
      scene.options.length === 1 && camera.disabled,
      "Another building inherited scenes",
    );
    count = modelRequests();
    choose(file, "garden.building.json");
    await loaded(count);
    check(
      scene.options.length === 3 && scene.value === "",
      "File did not restore its scene choice",
    );
  } catch (error) {
    result = String(error);
  }
  await fetch("./test-result", { method: "POST", body: result });
}

// Chromium's subprocesses can still hold the profile open on Windows.
async function removeBrowserFolder(folder: string) {
  for (let retries = 5; ; retries--) {
    try {
      await rm(folder, { recursive: true, force: true });
      return;
    } catch (error) {
      if (retries === 0 || (error as NodeJS.ErrnoException).code !== "EBUSY")
        throw error;
      await Bun.sleep(100);
    }
  }
}

const browser = process.env.PRECINCT_BROWSER;
test.skipIf(!browser)(
  "loads the viewer and switches files and scenes under a stripped path prefix",
  async () => {
    const folder = await mkdtemp(join(tmpdir(), "precinct-page-"));
    const building = "garden.building.json";
    const arrival = join(folder, "arrival.scene.json");
    const plot = {
      outline: { rect: [0, 0, 10, 10] },
      frontage: [0],
      surface: "earth",
      levels: { ground: 0 },
      walls: {
        entry: {
          path: [
            [1, 1],
            [9, 1],
          ],
          construction: "masonry.brick",
          thickness: 0.3,
          top: 2.5,
        },
      },
      openings: {
        gate: {
          on: "entry",
          edge: 0,
          at: 4,
          width: 1,
          height: 2,
          sill: 0,
          entrance: true,
        },
      },
      spaces: {
        lawn: {
          level: "ground",
          outline: { rect: [1, 1, 8, 8] },
          ceiling: "none",
          surface: "earth",
        },
      },
    };
    await Promise.all([
      Bun.write(
        join(folder, building),
        JSON.stringify({ version: 1, id: "garden", plot }),
      ),
      Bun.write(
        join(folder, "park.building.json"),
        JSON.stringify({ version: 1, id: "park", plot }),
      ),
      ...(["arrival", "departure"] as const).map((id) =>
        Bun.write(
          join(folder, `${id}.scene.json`),
          JSON.stringify({
            version: 1,
            id,
            building,
            ...(id === "arrival" ? { name: "Arrival" } : {}),
            figures: {
              guest: {
                in: "lawn",
                position: id === "arrival" ? [4, 4] : [6, 6],
              },
            },
            cameras: {
              across: { name: "Across", view: "whole" },
              side: { view: "whole", facing: 90 },
            },
          }),
        ),
      ),
    ]);
    const viewer = await serve([folder, arrival], {
      host: "127.0.0.1",
      port: 0,
    });
    const prefix = "/test/precinct/";
    const requests: string[] = [];
    const { promise, resolve } = Promise.withResolvers<string>();
    const proxy = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request, server) {
        const url = new URL(request.url);
        requests.push(url.pathname);
        if (!url.pathname.startsWith(prefix))
          return new Response(null, { status: 404 });
        const path = url.pathname.slice(prefix.length);
        if (path === "test-result" && request.method === "POST") {
          resolve(await request.text());
          return new Response(null, { status: 204 });
        }
        if (path === "test.js") {
          return new Response(`void (${exercisePage.toString()})();`, {
            headers: { "Content-Type": "text/javascript" },
          });
        }
        server.timeout(request, 0);
        const response = await fetch(
          new URL(`./${path}${url.search}`, viewer.url),
        );
        if (path !== "") return response;
        const html = (await response.text()).replace(
          "<head>",
          '<head><script src="./test.js" defer></script>',
        );
        return new Response(html, { headers: { "Content-Type": "text/html" } });
      },
    });
    let child: ReturnType<typeof Bun.spawn> | undefined;
    let timer: Timer | undefined;
    try {
      expect(viewer.report.findings).toEqual([]);
      child = Bun.spawn(
        [
          browser as string,
          "--headless=new",
          "--no-first-run",
          "--disable-background-networking",
          "--use-angle=swiftshader",
          "--enable-unsafe-swiftshader",
          "--window-size=640,480",
          `--user-data-dir=${join(folder, "profile")}`,
          ...(process.env.PRECINCT_BROWSER_ARGS?.match(/\S+/g) ?? []),
          new URL(prefix, proxy.url).href,
        ],
        { stdout: "ignore", stderr: "ignore" },
      );
      const result = await Promise.race([
        promise,
        child.exited.then((code) => `Browser exited with code ${code}`),
        new Promise<string>((done) => {
          timer = setTimeout(
            () => done(`Page timed out. Requests: ${requests.join(", ")}`),
            30_000,
          );
        }),
      ]);
      expect(result).toBe("ok");
      expect(requests.every((path) => path.startsWith(prefix))).toBe(true);
      expect(requests).toContain(`${prefix}events`);
      expect(requests).toContain(`${prefix}model.glb`);
    } finally {
      clearTimeout(timer);
      child?.kill();
      await Promise.all([child?.exited, proxy.stop(true), viewer.stop()]);
      await removeBrowserFolder(folder);
    }
  },
  45_000,
);
