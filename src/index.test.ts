import { expect, test } from "bun:test";
import packageJson from "../package.json";
import { version } from "./index.ts";

test("version matches package.json", () => {
  expect(version).toBe(packageJson.version);
});

test("the library builds for a browser with nothing that only Node or Bun has", async () => {
  const result = await Bun.build({
    entrypoints: [`${import.meta.dir}/index.ts`],
    target: "browser",
  });
  expect(result.logs.filter((log) => log.level === "error")).toEqual([]);
  expect(result.success).toBe(true);
  const [output] = result.outputs;
  const code = (await output?.text()) ?? "";
  expect(code).not.toBe("");
  expect(code).not.toMatch(/["'](?:node:|bun:?)[^"']*["']/);
});
