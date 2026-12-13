import { expect, test } from "bun:test";
import packageJson from "../package.json";
import { version } from "./index.ts";

test("version matches package.json", () => {
  expect(version).toBe(packageJson.version);
});
