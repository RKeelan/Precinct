import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "../server.ts";

/** Runs in the browser. Keeps the last frame in the drawing buffer, so that a test can compare images. */
function keepFrames() {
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
}

/** Runs in the browser. The proxy sends this script before the viewer's module. */
async function exercisePage() {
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
      file.parentElement === file.form?.firstElementChild,
      "File must be first",
    );
    check(
      [...file.options].map((item) => item.text).join() ===
        "Garden,park.building.json",
      "Missing files",
    );
    check(
      scene.selectedOptions[0]?.text === "Arrival",
      "CLI scene not selected",
    );
    check(
      camera.labels?.[0]?.textContent?.includes("Saved view") === true,
      "Saved view is not named",
    );
    check(
      [...scene.options].map((item) => item.text).join() ===
        "None,Arrival,departure",
      "Wrong scenes",
    );
    choose(scene, "None");
    check(camera.parentElement?.hidden === true, "None should hide Saved view");
    const free = document.querySelector<HTMLInputElement>(
      '#view-select input[value="free"]',
    );
    if (free === null) throw new Error("Missing Free view");
    free.click();
    check(free.checked, "Free view should be selected");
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
      scene.parentElement?.hidden === true &&
        camera.parentElement?.hidden === true,
      "Another building inherited scenes",
    );
    count = modelRequests();
    choose(file, "Garden");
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
const browserArgs = (profile: string) => [
  "--headless=new",
  "--no-first-run",
  "--disable-background-networking",
  "--use-angle=swiftshader",
  "--enable-unsafe-swiftshader",
  "--window-size=640,480",
  `--user-data-dir=${profile}`,
  ...(process.env.PRECINCT_BROWSER_ARGS?.match(/\S+/g) ?? []),
];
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
        JSON.stringify({ version: 1, id: "garden", title: "Garden", plot }),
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
          return new Response(`(${keepFrames})(); void (${exercisePage})();`, {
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
          ...browserArgs(join(folder, "profile")),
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

/** Opens a page in the browser and drives it over the DevTools protocol, whose input is trusted. */
async function openPage(url: string, folder: string) {
  const profile = join(folder, "profile");
  const child = Bun.spawn(
    [
      browser as string,
      ...browserArgs(profile),
      "--remote-debugging-port=0",
      "about:blank",
    ],
    { stdout: "ignore", stderr: "ignore" },
  );
  const close = async () => {
    child.kill();
    await child.exited;
  };
  try {
    const portFile = Bun.file(join(profile, "DevToolsActivePort"));
    let port: string | undefined;
    for (let i = 0; !port && i < 200; i++) {
      await Bun.sleep(50);
      port = (await portFile.text().catch(() => "")).split("\n")[0];
    }
    const targets = (await (
      await fetch(`http://127.0.0.1:${port}/json/list`)
    ).json()) as { type: string; webSocketDebuggerUrl: string }[];
    const target = targets.find(({ type }) => type === "page");
    const socket = new WebSocket(target?.webSocketDebuggerUrl ?? "");
    await new Promise((opened, failed) => {
      socket.addEventListener("open", opened);
      socket.addEventListener("error", failed);
    });
    let last = 0;
    const waiting = new Map<number, (reply: Reply) => void>();
    interface Reply {
      error?: { message: string };
      result?: {
        result?: { value: unknown };
        exceptionDetails?: { exception?: { description?: string } };
      };
    }
    socket.addEventListener("message", ({ data }) => {
      const reply = JSON.parse(data);
      waiting.get(reply.id)?.(reply);
      waiting.delete(reply.id);
    });
    const send = async (method: string, params: object = {}) => {
      const id = ++last;
      const reply = await new Promise<Reply>((done) => {
        waiting.set(id, done);
        socket.send(JSON.stringify({ id, method, params }));
      });
      if (reply.error !== undefined) throw new Error(reply.error.message);
      return reply.result;
    };
    /** Runs a function in the page and returns its result. */
    const run = async <A extends unknown[], R>(
      body: (...args: A) => R,
      ...args: A
    ): Promise<Awaited<R>> => {
      const reply = await send("Runtime.evaluate", {
        expression: `(${body})(...${JSON.stringify(args)})`,
        awaitPromise: true,
        returnByValue: true,
      });
      if (reply?.exceptionDetails !== undefined)
        throw new Error(reply.exceptionDetails.exception?.description);
      return reply?.result?.value as Awaited<R>;
    };
    const key = (type: "rawKeyDown" | "keyUp", code: string, number: number) =>
      send("Input.dispatchKeyEvent", {
        type,
        code,
        key: code === "Space" ? " " : code,
        windowsVirtualKeyCode: number,
      });
    const click = async (x: number, y: number) => {
      for (const type of ["mousePressed", "mouseReleased"])
        await send("Input.dispatchMouseEvent", {
          type,
          x,
          y,
          button: "left",
          clickCount: 1,
        });
    };
    const tap = async (x: number, y: number) => {
      await send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x, y }],
      });
      await send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });
    };
    await send("Page.enable");
    await send("Page.addScriptToEvaluateOnNewDocument", {
      source: `(${keepFrames})()`,
    });
    await send("Page.navigate", { url });
    return { send, run, key, click, tap, close };
  } catch (error) {
    await close();
    throw error;
  }
}

/** Runs in the browser: waits until a model has been drawn and its image has stopped changing. */
async function settled() {
  const canvas = document.querySelector("canvas") as HTMLCanvasElement;
  let before = "";
  for (let i = 0, same = 0; same < 3; i++) {
    if (i === 200) throw new Error("The view did not settle");
    await new Promise((done) => setTimeout(done, 100));
    const now = canvas.toDataURL();
    const loading = document
      .querySelector("#findings-title")
      ?.textContent?.startsWith("Loading");
    same = now === before && !loading ? same + 1 : 0;
    before = now;
  }
  return before;
}

/** Runs in the browser. */
function choose(selector: string, label: string) {
  const select = document.querySelector(selector) as HTMLSelectElement;
  const option = [...select.options].find(({ text }) => text === label);
  if (option === undefined) throw new Error(`Missing option ${label}`);
  select.value = option.value;
  select.dispatchEvent(new Event("change"));
}

/** Runs in the browser. */
function chooseView(view: string) {
  document.querySelector<HTMLInputElement>(`[value="${view}"]`)?.click();
}

/** Runs in the browser. */
function controls() {
  const bar = document.querySelector(".bar") as HTMLElement;
  const more = document.querySelector("#more") as HTMLElement;
  const visible = [
    ...document.querySelectorAll<HTMLElement>(
      "#controls select, #controls input, #controls button",
    ),
  ].filter((control) => control.checkVisibility());
  const boxes = visible.map((control) => {
    const { left, right, top, bottom, width, height } =
      control.getBoundingClientRect();
    return {
      name: control.id || (control as HTMLInputElement).value,
      inBar: !more.matches(":popover-open") || !more.contains(control),
      left,
      right,
      top,
      bottom,
      width,
      height,
      fontSize: getComputedStyle(control).fontSize,
      // Whether nothing lies over the control's middle.
      clear: control.contains(
        document.elementFromPoint((left + right) / 2, (top + bottom) / 2),
      ),
    };
  });
  return {
    height: bar.offsetHeight,
    overflow: [document.documentElement, bar, bar.querySelector("form")]
      .map((box) => (box?.scrollWidth ?? 0) - (box?.clientWidth ?? 0))
      .filter((over) => over > 0),
    boxes,
    names: boxes.map(({ name }) => name),
    view: document.querySelector<HTMLInputElement>("[name=view]:checked")
      ?.value,
    building:
      document.querySelector<HTMLSelectElement>("#subject-select")
        ?.selectedOptions[0]?.text,
    saved: document.querySelector<HTMLSelectElement>("#camera-select")?.value,
    open: more.matches(":popover-open"),
    expanded: document.querySelector("#more-button")?.ariaExpanded,
    focused: document.activeElement?.id,
  };
}

/** The greatest room for the bar, in CSS pixels, in which the level and cut have their own row. */
const THREE_ROWS = 520;

const LONG =
  "The Hospital of Saint Bartholomew and All Angels beside the Old North Gate";

describe.skipIf(!browser)("the bar", () => {
  let folder: string;
  let viewer: Awaited<ReturnType<typeof serve>>;
  let page: Awaited<ReturnType<typeof openPage>>;

  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), "precinct-bar-"));
    const examples = join(import.meta.dir, "../../../../examples");
    const house = await Bun.file(join(examples, "house.building.json")).json();
    house.title = LONG;
    house.buildings.house.name = LONG;
    house.buildings.house.levels.ground = { name: LONG, height: 0.2 };
    const scene = { version: 1, building: "house.building.json" };
    const files = {
      "house.building.json": house,
      "plain.building.json": { ...house, id: "plain", title: "Plain" },
      "evening.scene.json": {
        ...scene,
        id: "evening",
        name: LONG,
        cameras: {
          parallel: { view: "whole" },
          cut: { view: "three-quarters", level: "ground" },
          free: {
            view: "free",
            position: [-9, -9],
            height: 7,
            target: [3, 8],
            targetHeight: 2,
          },
        },
      },
      "empty.scene.json": { ...scene, id: "empty", name: "Empty" },
      // A small building in the middle of a wide plot.
      "field.building.json": {
        ...house,
        id: "field",
        title: "Field",
        plot: { ...house.plot, outline: { rect: [-40, -40, 86, 96] } },
      },
      // A plot without levels.
      "wide.building.json": {
        version: 1,
        id: "wide",
        title: "Wide",
        plot: {
          outline: { rect: [0, 0, 80, 80] },
          frontage: [0],
          surface: "earth",
          walls: {
            low: {
              path: [
                [38, 40],
                [42, 40],
              ],
              construction: "masonry.brick",
              thickness: 0.3,
              top: 2.5,
            },
          },
          openings: {
            gate: {
              on: "low",
              edge: 0,
              at: 2,
              width: 1,
              height: 2,
              sill: 0,
              entrance: true,
            },
          },
        },
      },
    };
    for (const [name, file] of Object.entries(files))
      await Bun.write(join(folder, name), JSON.stringify(file));
    viewer = await serve([folder], { host: "127.0.0.1", port: 0 });
    expect(viewer.report.findings).toEqual([]);
  }, 60_000);

  beforeEach(async () => {
    page = await openPage(viewer.url.href, await mkdtemp(join(folder, "run-")));
    await page.run(async () => {
      for (let i = 0; i < 200; i++) {
        if (document.querySelector("#subject-select option")) return;
        await new Promise((done) => setTimeout(done, 50));
      }
      throw new Error("The viewer did not load");
    });
    await page.run(choose, "#file-select", LONG);
    await page.run(settled);
  }, 60_000);

  afterEach(async () => page?.close());

  afterAll(async () => {
    await viewer?.stop();
    await removeBrowserFolder(folder);
  });

  const resize = (width: number, height: number) =>
    page.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });

  test.each([
    // Width, height, rows of the bar without a cut and with one.
    [360, 740, 2, 3],
    [390, 844, 2, 3],
    [640, 800, 2, 2],
    [667, 375, 2, 2],
    [740, 360, 1, 1],
    [768, 1024, 1, 1],
    [844, 390, 1, 1],
    [1280, 800, 1, 1],
    [1600, 900, 1, 1],
  ])(
    "fits %i by %i in every view",
    async (width, height, rows, cutRows) => {
      await resize(width, height);
      await page.run(choose, "#scene-select", LONG);
      await page.run(choose, "#subject-select", LONG);
      for (const touch of [false, true]) {
        await (touch ? page.tap(1, 1) : page.click(1, 1));
        for (const view of ["free", "three-quarters", "floor-plan", "walk"]) {
          await page.run(chooseView, view);
          await page.run(settled);
          const bar = await page.run(controls);
          const isCut = view === "three-quarters" || view === "floor-plan";
          const expected = isCut ? cutRows : rows;
          const row = touch ? 44 : 34;
          const state = `${view}, ${touch ? "touch" : "mouse"}`;
          expect(bar.overflow, state).toEqual([]);
          expect(bar.height, state).toBeLessThanOrEqual(
            expected * row + (expected - 1) * 6 + 13,
          );
          expect(bar.names, state).toEqual([
            "file-select",
            "subject-select",
            "free",
            "three-quarters",
            "floor-plan",
            "walk",
            ...(isCut ? ["level-select", "cut-range"] : []),
            "more-button",
          ]);
          for (const box of bar.boxes) {
            const control = `${box.name}, ${state}`;
            expect(box.left, control).toBeGreaterThanOrEqual(0);
            expect(box.right, control).toBeLessThanOrEqual(width);
            expect(box.clear, control).toBe(true);
            expect(box.width, control).toBeGreaterThanOrEqual(43);
            if (touch) expect(box.height, control).toBeGreaterThanOrEqual(44);
            if (touch && box.name.endsWith("select"))
              expect(box.fontSize, control).toBe("16px");
          }
          const tops = (names: string[]) =>
            names.map((name) => {
              const box = bar.boxes.find((box) => box.name === name);
              return box === undefined ? NaN : (box.top + box.bottom) / 2;
            });
          if (rows === 1) {
            const lefts = bar.boxes.map(({ left }) => left);
            expect(lefts, state).toEqual(lefts.toSorted((a, b) => a - b));
            continue;
          }
          const [file, building, more] = tops([
            "file-select",
            "subject-select",
            "more-button",
          ]);
          expect([building, more], state).toEqual([file, file]);
          if (cutRows === 2) continue;
          const views = bar.boxes.slice(2, 6);
          expect(new Set(views.map(({ top }) => top)).size, state).toBe(1);
          for (const { width } of views)
            expect(width, state).toBeCloseTo(views[0]?.width ?? 0, 0);
          expect(
            (views[3]?.right ?? 0) - (views[0]?.left ?? 0),
            state,
          ).toBeCloseTo(width - 16, 0);
        }
      }
    },
    120_000,
  );

  test("takes as few rows as fit, with More always beside the menus", async () => {
    await page.run(choose, "#subject-select", LONG);
    for (const view of ["three-quarters", "free"]) {
      await page.run(chooseView, view);
      await page.run(settled);
      for (const files of ["several", "one"]) {
        await page.run((hidden) => {
          const field = document.querySelector("#file-field") as HTMLElement;
          field.hidden = hidden;
        }, files === "one");
        for (const touch of [false, true]) {
          await (touch ? page.tap(1, 1) : page.click(1, 1));
          // The width of the window at which each layout starts, and those between.
          const widths = [THREE_ROWS + 16, THREE_ROWS + 17, 736, 737];
          for (let width = 320; width <= 1000; width += 17) widths.push(width);
          for (const width of widths) {
            await resize(width, 800);
            const state = `${width}, ${view}, ${files}, ${touch}`;
            const { boxes, height, overflow } = await page.run(controls);
            expect(overflow, state).toEqual([]);
            const middles = boxes.map(({ top, bottom }) =>
              Math.round((top + bottom) / 2),
            );
            const rows = width > 736 ? 1 : width > THREE_ROWS + 16 ? 2 : 3;
            const expected = Math.min(rows, view === "free" ? 2 : 3);
            expect(new Set(middles).size, state).toBe(expected);
            expect(height, state).toBeLessThanOrEqual(
              expected * (touch ? 44 : 34) + (expected - 1) * 6 + 13,
            );
            // More, the last of the controls, is beside the first.
            expect(middles.at(-1), state).toBe(middles[0]);
            const cut = boxes.find(({ name }) => name === "cut-range");
            if (cut !== undefined)
              expect(cut.width, state).toBeGreaterThanOrEqual(60);
          }
        }
      }
    }
    await page.run(chooseView, "three-quarters");
    await page.run(settled);
    // A notch at each side of a phone held sideways takes up room.
    for (const [inset, rows] of [
      [44, 1],
      [80, 2],
      [160, 3],
    ] as const) {
      await resize(812, 375);
      await page.send("Emulation.setSafeAreaInsetsOverride", {
        insets: { left: inset, right: inset },
      });
      const { boxes, overflow } = await page.run(controls);
      expect(overflow).toEqual([]);
      expect(boxes[0]?.left).toBe(inset);
      expect(boxes.at(-1)?.right).toBe(812 - inset);
      expect(
        new Set(boxes.map(({ top, bottom }) => Math.round(top + bottom))).size,
      ).toBe(rows);
    }
  }, 120_000);

  test("starts at the whole precinct in Free, and offers only what the scene has", async () => {
    // The controls offered, those under More included.
    const offered = async () => {
      await page.run(() => {
        const more = document.querySelector("#more");
        if (!more?.matches(":popover-open"))
          document.querySelector<HTMLElement>("#more-button")?.click();
      });
      return (await page.run(controls)).names;
    };
    const start = await page.run(controls);
    expect(start.view).toBe("free");
    expect(start.building).toBe("Whole precinct");
    const names = await offered();
    expect(names).toContain("scene-select");
    expect(names).not.toContain("camera-select");
    expect(names).not.toContain("level-select");
    await page.run(choose, "#scene-select", "Empty");
    expect(await offered()).not.toContain("camera-select");
    await page.run(choose, "#scene-select", LONG);
    expect(await offered()).toContain("camera-select");
    await page.run(choose, "#file-select", "Plain");
    const plain = await offered();
    expect(plain).not.toContain("scene-select");
    expect(plain).not.toContain("camera-select");
    expect(plain).toContain("reset-view");
  }, 60_000);

  test("a saved camera from outside selects Free until reset or another view", async () => {
    const start = await page.run(settled);
    const reset = () =>
      page.run(() =>
        document.querySelector<HTMLElement>("#reset-view")?.click(),
      );
    await page.run(choose, "#scene-select", LONG);
    const images = new Set([start]);
    for (const camera of ["parallel", "free"]) {
      await page.run(choose, "#camera-select", camera);
      images.add(await page.run(settled));
      const taken = await page.run(controls);
      expect([taken.view, taken.saved]).toEqual(["free", camera]);

      await reset();
      expect(await page.run(settled)).toBe(start);
      const after = await page.run(controls);
      expect([after.view, after.saved]).toEqual(["free", ""]);

      await page.run(choose, "#camera-select", camera);
      await page.run(chooseView, "floor-plan");
      await page.run(chooseView, "free");
      expect(await page.run(settled)).toBe(start);
    }
    // The saved `whole` camera looks from the default direction, so only its projection differs.
    expect(images.size).toBe(3);
  }, 60_000);

  test("setting up a view leaves a saved camera altogether", async () => {
    const start = await page.run(settled);
    await page.run(choose, "#subject-select", LONG);
    const building = await page.run(settled);
    await page.run(choose, "#subject-select", "Whole precinct");
    await page.run(choose, "#scene-select", LONG);
    const expectOwn = async (image: string) => {
      expect(await page.run(settled)).toBe(image);
      const { view, saved } = await page.run(controls);
      expect([view, saved]).toEqual(["free", ""]);
    };
    for (const camera of ["parallel", "free"]) {
      const takeUp = async () => {
        await page.run(choose, "#camera-select", camera);
        expect(await page.run(settled)).not.toBe(start);
      };
      await takeUp();
      const { boxes } = await page.run(controls);
      const free = boxes.find(({ name }) => name === "free");
      await page.click((free?.left ?? 0) + 9, (free?.top ?? 0) + 9);
      await expectOwn(start);
      await takeUp();
      await page.run(() =>
        document.querySelector<HTMLElement>("[value=free]")?.focus(),
      );
      await page.key("rawKeyDown", "Space", 32);
      await page.key("keyUp", "Space", 32);
      await expectOwn(start);
      await takeUp();
      await page.run(choose, "#camera-select", "None");
      await expectOwn(start);
      await takeUp();
      await page.run(choose, "#subject-select", LONG);
      await expectOwn(building);
    }
    await page.run(choose, "#camera-select", "cut");
    await page.run(settled);
    await page.run(choose, "#level-select", "All levels");
    expect((await page.run(controls)).saved).toBe("");
    await page.run(choose, "#camera-select", "cut");
    await page.run(settled);
    await page.run(() => {
      const range = document.querySelector("#cut-range") as HTMLInputElement;
      range.value = "1";
      range.dispatchEvent(new Event("input"));
    });
    expect((await page.run(controls)).saved).toBe("");
  }, 60_000);

  test("a building chosen while its file loads has its own view, not the one last left", async () => {
    await page.run(choose, "#file-select", "Field");
    await page.run(settled);
    await page.run(choose, "#subject-select", LONG);
    const building = await page.run(settled);
    await page.run(choose, "#subject-select", "Whole precinct");
    await page.run(settled);
    await page.run(choose, "#file-select", LONG);
    await page.run(settled);
    // Both are chosen before the page can load a model.
    await page.run((name) => {
      const pick = (selector: string, label: string) => {
        const select = document.querySelector(selector) as HTMLSelectElement;
        const option = [...select.options].find(({ text }) => text === label);
        select.value = option?.value ?? "";
        select.dispatchEvent(new Event("change"));
      };
      pick("#file-select", "Field");
      pick("#subject-select", name);
    }, LONG);
    expect(await page.run(settled)).toBe(building);
  }, 60_000);

  test("draws the ground up to the camera around a building", async () => {
    await resize(800, 600);
    await page.run(choose, "#file-select", "Field");
    await page.run(choose, "#subject-select", LONG);
    await page.run(settled);
    const { x, bottom, height } = await page.run(() => {
      const { left, width, bottom, height } = (
        document.querySelector("canvas") as HTMLCanvasElement
      ).getBoundingClientRect();
      return { x: left + width / 2, bottom, height };
    });
    const dragUp = async (button: "left" | "right", by: number) => {
      const mouse = (type: string, y: number) =>
        page.send("Input.dispatchMouseEvent", {
          type,
          x,
          y,
          button,
          buttons: button === "left" ? 1 : 2,
          clickCount: 1,
        });
      await mouse("mousePressed", bottom - 20);
      for (let i = 1; i <= 5; i++)
        await mouse("mouseMoved", bottom - 20 - (by * i) / 5);
      await mouse("mouseReleased", bottom - 20 - by);
    };
    // Turn until the view is level, then pan down to just above the ground.
    await dragUp("left", height / 12);
    await dragUp("right", 85);
    await page.run(settled);
    const [sky, ground] = await page.run(() => {
      const canvas = document.querySelector("canvas") as HTMLCanvasElement;
      const copy = document.createElement("canvas");
      copy.width = canvas.width;
      copy.height = canvas.height;
      const context = copy.getContext("2d") as CanvasRenderingContext2D;
      context.drawImage(canvas, 0, 0);
      return [2, canvas.height - 3].map((y) => [
        ...context.getImageData(canvas.width / 2, y, 1, 1).data,
      ]);
    });
    expect(ground).not.toEqual(sky as number[]);
  }, 60_000);

  test("offers no level or cut for a subject without levels", async () => {
    await page.run(choose, "#file-select", "Wide");
    for (const view of ["three-quarters", "floor-plan"]) {
      await page.run(chooseView, view);
      await page.run(settled);
      const { names } = await page.run(controls);
      expect(names).toContain("subject-select");
      expect(names).not.toContain("level-select");
      expect(names).not.toContain("cut-range");
    }
  }, 60_000);

  test("the panel under More scrolls in a window too short for it", async () => {
    await resize(390, 260);
    await page.tap(1, 1);
    await page.run(choose, "#scene-select", LONG);
    const [bottom, reset] = await page.run(() => {
      document.querySelector<HTMLElement>("#more-button")?.click();
      const more = document.querySelector("#more") as HTMLElement;
      more.scrollTop = more.scrollHeight;
      return [more, document.querySelector("#reset-view") as HTMLElement].map(
        (box) => box.getBoundingClientRect().bottom,
      );
    });
    expect(bottom).toBeLessThanOrEqual(260);
    expect(reset).toBeLessThan(bottom ?? 0);
  }, 60_000);

  test("a click that closes More does not start looking around", async () => {
    await resize(800, 600);
    await page.run(chooseView, "walk");
    await page.run(settled);
    await page.run(() => {
      document.body.dataset.locks = "0";
      HTMLCanvasElement.prototype.requestPointerLock = async () => {
        const { dataset } = document.body;
        dataset.locks = String(Number(dataset.locks) + 1);
      };
      document.querySelector<HTMLElement>("#more-button")?.click();
    });
    const locks = () => page.run(() => document.body.dataset.locks);
    await page.click(200, 300);
    expect((await page.run(controls)).open).toBe(false);
    expect(await locks()).toBe("0");
    await page.click(200, 300);
    expect(await locks()).toBe("1");
  }, 60_000);

  test("More opens over the drawing and closes on Esc, a tap outside or a choice", async () => {
    await resize(390, 844);
    await page.tap(1, 1);
    await page.run(choose, "#scene-select", LONG);
    await page.run(settled);
    const open = async () => {
      const { boxes } = await page.run(controls);
      const button = boxes.find(({ name }) => name === "more-button");
      await page.tap((button?.left ?? 0) + 9, (button?.top ?? 0) + 9);
      const opened = await page.run(controls);
      expect([opened.open, opened.expanded]).toEqual([true, "true"]);
      return opened;
    };
    const expectClosed = async () => {
      const { open, expanded } = await page.run(controls);
      expect([open, expanded]).toEqual([false, "false"]);
    };
    const { boxes, height, overflow } = await open();
    expect(height).toBeLessThanOrEqual(110);
    expect(overflow).toEqual([]);
    const panel = boxes.filter(({ inBar }) => !inBar);
    expect(panel.map(({ name }) => name)).toEqual([
      "scene-select",
      "camera-select",
      "reset-view",
    ]);
    for (const { top, left, right, clear } of panel) {
      expect(top).toBeGreaterThan(height);
      expect(left).toBeGreaterThan(0);
      expect(right).toBeLessThan(390);
      // The findings share this corner of the drawing.
      expect(clear).toBe(true);
    }

    await page.key("rawKeyDown", "Escape", 27);
    await page.key("keyUp", "Escape", 27);
    await expectClosed();
    await open();
    await page.tap(60, 700);
    await expectClosed();
    await open();
    await page.run(choose, "#camera-select", "free");
    await expectClosed();
    await open();
    await page.run(choose, "#scene-select", "Empty");
    await expectClosed();
  }, 60_000);

  test("shortcuts change the view, building and level", async () => {
    await page.run(choose, "#file-select", "Field");
    await page.run(settled);
    const press = async (code: string, number: number) => {
      await page.key("rawKeyDown", code, number);
      await page.key("keyUp", code, number);
      await page.run(settled);
      return page.run(() => {
        const label = (selector: string) =>
          document.querySelector<HTMLSelectElement>(selector)
            ?.selectedOptions[0]?.text;
        return {
          view: document.querySelector<HTMLInputElement>(
            "#view-select :checked",
          )?.value,
          building: label("#subject-select"),
          level: label("#level-select"),
        };
      });
    };
    const start = await press("Digit1", 49);
    expect(start).toMatchObject({ view: "free", building: "Whole precinct" });
    // The levels are offered only where there is a cut.
    expect((await press("PageDown", 34)).level).toBe(start.level);

    const names = await page.run(() =>
      [
        ...(document.querySelector("#subject-select") as HTMLSelectElement)
          .options,
      ].map(({ text }) => text),
    );
    expect(names.length).toBeGreaterThan(1);
    for (const name of [...names.slice(1), "Whole precinct"])
      expect((await press("End", 35)).building).toBe(name);
    expect((await press("Home", 36)).building).toBe(names.at(-1));

    expect((await press("Digit2", 50)).view).toBe("three-quarters");
    // A menu with the focus gives up these keys.
    await page.run(() =>
      document.querySelector<HTMLElement>("#subject-select")?.focus(),
    );
    const levels = await page.run(() =>
      [
        ...(document.querySelector("#level-select") as HTMLSelectElement)
          .options,
      ].map(({ text }) => text),
    );
    const rising = [...levels.slice(1), "All levels"];
    for (let i = 0; i < rising.length; i++) await press("PageDown", 34);
    const found: (string | undefined)[] = [];
    found.push((await press("PageDown", 34)).level);
    for (let i = 0; i < rising.length; i++)
      found.push((await press("PageUp", 33)).level);
    expect(found).toEqual([...rising, "All levels"]);

    expect((await press("Digit3", 51)).view).toBe("floor-plan");
    expect((await press("Digit4", 52)).view).toBe("walk");
    expect((await press("End", 35)).view).toBe("walk");
    // The slider keeps the keys that move it.
    await press("Digit2", 50);
    await press("PageDown", 34);
    const before = await page.run(() => {
      const range = document.querySelector("#cut-range") as HTMLInputElement;
      range.focus();
      return range.value;
    });
    const { level } = await press("Digit2", 50);
    expect((await press("PageDown", 34)).level).toBe(level);
    const { building } = await press("Home", 36);
    expect((await press("End", 35)).building).toBe(building);
    expect(
      await page.run(
        () => (document.querySelector("#cut-range") as HTMLInputElement).value,
      ),
    ).not.toBe(before);
  }, 60_000);

  test("arrow keys turn the view unless a control used from the keyboard has the focus", async () => {
    await page.run(choose, "#file-select", "Field");
    await page.run(chooseView, "free");
    let image = await page.run(settled);
    const hold = async (code: string, number: number) => {
      await page.key("rawKeyDown", code, number);
      await Bun.sleep(200);
      await page.key("keyUp", code, number);
      const before = image;
      image = await page.run(settled);
      const { view } = await page.run(controls);
      return { turned: image !== before, view };
    };
    const arrows = [
      ["ArrowLeft", 37],
      ["ArrowUp", 38],
      ["ArrowRight", 39],
      ["ArrowDown", 40],
    ] as const;
    for (const [code, number] of arrows)
      expect(await hold(code, number)).toEqual({ turned: true, view: "free" });
    // The view stops when the key is let go.
    expect(await page.run(settled)).toBe(image);
    // A key let go in another view is not held on return.
    await page.key("rawKeyDown", "ArrowRight", 39);
    await page.run(chooseView, "walk");
    await page.key("keyUp", "ArrowRight", 39);
    await page.run(chooseView, "free");
    image = await page.run(settled);
    expect((await hold("ArrowLeft", 37)).turned).toBe(true);
    expect(await page.run(settled)).toBe(image);

    // A button pressed with the pointer lets go of the focus, whether or not it was checked.
    const { boxes } = await page.run(controls);
    const button = boxes.find(({ name }) => name === "three-quarters");
    for (let i = 0; i < 2; i++) {
      await page.click((button?.left ?? 0) + 9, (button?.top ?? 0) + 9);
      image = await page.run(settled);
      expect(await hold("ArrowRight", 39)).toEqual({
        turned: true,
        view: "three-quarters",
      });
    }
    await page.run(chooseView, "floor-plan");
    image = await page.run(settled);
    expect(await hold("ArrowRight", 39)).toEqual({
      turned: false,
      view: "floor-plan",
    });
    // From the keyboard, the arrow keys go along the buttons as usual.
    await page.run(chooseView, "free");
    await page.run(() =>
      document.querySelector<HTMLElement>("[value=free]")?.focus(),
    );
    expect((await hold("ArrowRight", 39)).view).toBe("three-quarters");
  }, 60_000);

  test("a control gives up the keys if it has the focus from the pointer, and keeps them from the keyboard", async () => {
    await page.run(choose, "#file-select", "Field");
    await page.run(chooseView, "free");
    let image = await page.run(settled);
    const tap = async (code: string, number: number, hold = 60) => {
      await page.key("rawKeyDown", code, number);
      if (hold > 0) await Bun.sleep(hold);
      await page.key("keyUp", code, number);
      const before = image;
      image = await page.run(settled);
      const state = await page.run(() => ({
        view: document.querySelector<HTMLInputElement>("#view-select :checked")
          ?.value,
        building:
          document.querySelector<HTMLSelectElement>("#subject-select")?.value,
      }));
      return { turned: image !== before, ...state };
    };
    const still = { view: "free", building: "" };
    const middle = (selector: string) =>
      page.run((selector) => {
        const box = document.querySelector(selector)?.getBoundingClientRect();
        if (box === undefined) throw new Error(`Missing ${selector}`);
        return [
          (box.left + box.right) / 2,
          (box.top + box.bottom) / 2,
        ] as const;
      }, selector);
    const point = async (selector: string) =>
      page.click(...(await middle(selector)));
    // The shortest tap turns the view.
    expect(await tap("ArrowUp", 38, 0)).toEqual({ turned: true, ...still });

    // An open menu keeps every key. Left with Esc, it gives them up.
    await point("#subject-select");
    expect(await tap("Digit3", 51)).toEqual({ turned: false, ...still });
    await tap("Escape", 27);
    expect(await tap("ArrowUp", 38)).toEqual({ turned: true, ...still });

    // The findings' title gives up the keys once clicked, and keeps those that scroll otherwise.
    await point("#findings-title");
    expect(await tap("ArrowLeft", 37)).toEqual({ turned: true, ...still });
    await page.run(() =>
      document.querySelector<HTMLElement>("#findings-title")?.focus(),
    );
    for (const [code, number] of [
      ["End", 35],
      ["PageDown", 34],
      ["ArrowLeft", 37],
    ] as const)
      expect(await tap(code, number)).toEqual({ turned: false, ...still });
    expect((await tap("Digit2", 50)).view).toBe("three-quarters");

    // An arrow key held through a view that does not turn leaves the next one free to.
    await page.run(chooseView, "free");
    await page.run(() => (document.activeElement as HTMLElement).blur());
    await page.key("rawKeyDown", "ArrowRight", 39);
    await page.run(chooseView, "floor-plan");
    await page.run(settled);
    await page.run(chooseView, "free");
    image = await page.run(settled);
    expect((await tap("ArrowUp", 38)).turned).toBe(true);
    await page.key("keyUp", "ArrowRight", 39);
    // So does one held as the window loses the focus.
    await page.key("rawKeyDown", "ArrowRight", 39);
    await page.run(() => window.dispatchEvent(new Event("blur")));
    image = await page.run(settled);
    await Bun.sleep(100);
    expect(await page.run(settled)).toBe(image);
    await page.key("keyUp", "ArrowRight", 39);

    // A key held down goes along the buildings once.
    await page.key("rawKeyDown", "End", 35);
    const { building } = await tap("Shift", 16);
    expect(building).not.toBe("");
    for (let i = 0; i < 3; i++)
      await page.send("Input.dispatchKeyEvent", {
        type: "rawKeyDown",
        code: "End",
        key: "End",
        windowsVirtualKeyCode: 35,
        autoRepeat: true,
      });
    await page.key("keyUp", "End", 35);
    expect((await tap("Shift", 16)).building).toBe(building);

    // Chosen by its number from among the buttons, a walk has its keys.
    await page.run(() =>
      document.querySelector<HTMLElement>("[value=free]")?.focus(),
    );
    expect((await tap("Digit4", 52)).view).toBe("walk");
    image = await page.run(settled);
    expect((await tap("KeyE", 69, 300)).turned).toBe(true);
    // As it does when its button is clicked.
    await page.run(chooseView, "free");
    await point("#view-select label:last-child");
    image = await page.run(settled);
    expect((await tap("KeyE", 69, 300)).turned).toBe(true);
  }, 60_000);

  test("More leaves the walk its keys", async () => {
    await page.run(chooseView, "walk");
    await page.run(choose, "#scene-select", LONG);
    await page.run(chooseView, "walk");
    let image = await page.run(settled);
    // Forward goes in by the door, and back returns to it.
    const walks = async (code: "ArrowUp" | "ArrowDown") => {
      const number = code === "ArrowUp" ? 38 : 40;
      await page.key("rawKeyDown", code, number);
      await Bun.sleep(300);
      await page.key("keyUp", code, number);
      const now = await page.run(settled);
      expect(now).not.toBe(image);
      image = now;
    };
    const open = () =>
      page.run(() => {
        const button = document.querySelector<HTMLElement>("#more-button");
        button?.focus();
        button?.click();
      });
    await walks("ArrowUp");
    await open();
    await page.run(() =>
      document.querySelector<HTMLElement>("#scene-select")?.focus(),
    );
    await walks("ArrowDown");
    const during = await page.run(controls);
    expect(during.open).toBe(true);
    expect(during.names).toContain("camera-select");
    await page.key("rawKeyDown", "Escape", 27);
    await page.key("keyUp", "Escape", 27);
    expect((await page.run(controls)).open).toBe(false);
    await walks("ArrowUp");
    await open();
    await page.run(() =>
      document.querySelector<HTMLElement>("#scene-select")?.focus(),
    );
    await page.run(choose, "#scene-select", "Empty");
    // The focus goes back to More, where the arrow keys do nothing of their own.
    const after = await page.run(controls);
    expect([after.open, after.focused]).toEqual([false, "more-button"]);
    await page.run(chooseView, "walk");
    image = await page.run(settled);
    await walks("ArrowUp");
  }, 60_000);
});
