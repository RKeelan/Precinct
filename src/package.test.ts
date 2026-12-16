import { afterAll, beforeAll, expect, test } from "bun:test";
import { cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { $ } from "bun";
import house from "../examples/house.building.json";
import packageJson from "../package.json";

const root = join(import.meta.dir, "..");
const timeout = 120_000;
let temp: string;
let consumer: string;

/**
 * Builds and packs a copy of the package, so that the repository's own `dist/` is left alone, and
 * installs the archive into a new project.
 */
beforeAll(async () => {
  temp = await mkdtemp(join(tmpdir(), "precinct-package-"));
  const stage = join(temp, "package");
  consumer = join(temp, "consumer");
  await mkdir(consumer, { recursive: true });
  for (const entry of ["package.json", "README.md", "LICENSE", "schema"]) {
    await cp(join(root, entry), join(stage, entry), { recursive: true });
  }
  await $`bun ${join(root, "scripts", "build.ts")} ${join(stage, "dist")}`.quiet();
  await $`bun pm pack --ignore-scripts --quiet --destination ${consumer}`
    .cwd(stage)
    .quiet();
  await Bun.write(
    join(consumer, "package.json"),
    JSON.stringify({ name: "consumer", private: true, type: "module" }),
  );
  await $`bun add ./precinct-${packageJson.version}.tgz`.cwd(consumer).quiet();
}, timeout);

afterAll(async () => {
  await rm(temp, { recursive: true, force: true });
});

test(
  "the packed library imports and parses under Bun, with its declarations",
  async () => {
    await Bun.write(
      join(consumer, "consumer.ts"),
      `import { type BuildingFile, type ParseResult, parseBuilding, version } from "precinct";
import plain from "precinct/looks/plain";
const house: unknown = ${JSON.stringify(house)};
const valid: ParseResult<BuildingFile> = parseBuilding(house);
const invalid = parseBuilding("{}");
const look: { name: string; interface: number } = plain;
console.log(JSON.stringify({
  version,
  id: valid.ok ? valid.file.id : undefined,
  findings: invalid.ok ? [] : invalid.findings.map((f) => f.message),
  look: [look.name, look.interface],
}));
`,
    );
    await Bun.write(
      join(consumer, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          lib: ["ESNext", "DOM"],
          target: "ESNext",
          module: "Preserve",
          moduleResolution: "bundler",
          types: [],
          strict: true,
          noEmit: true,
        },
        include: ["consumer.ts"],
      }),
    );

    const checked = await $`bun check --no-pretty`
      .cwd(consumer)
      .nothrow()
      .quiet();
    expect({
      exitCode: checked.exitCode,
      output: checked.stdout.toString() + checked.stderr.toString(),
    }).toEqual({
      exitCode: 0,
      output: expect.stringContaining("No type errors"),
    });

    const output = await $`bun consumer.ts`.cwd(consumer).text();
    expect(JSON.parse(output)).toEqual({
      version: packageJson.version,
      id: house.id,
      findings: [
        'missing required member "version"',
        'missing required member "id"',
        'missing required member "plot"',
      ],
      look: ["Plain", 1],
    });
  },
  timeout,
);

test(
  "the packed library has nothing that a browser or worker lacks, and compiles no code",
  async () => {
    for (const module of ["index.js", "looks/plain/index.js"]) {
      const code = await Bun.file(
        join(consumer, "node_modules", "precinct", "dist", module),
      ).text();
      expect(new Bun.Transpiler({ loader: "js" }).scanImports(code)).toEqual(
        [],
      );
      expect(code).not.toMatch(/["'](?:node:|bun:?)[^"']*["']/);
      // A Content-Security-Policy without 'unsafe-eval' blocks code compiled at run time.
      expect(code).not.toMatch(/\bnew Function\b/);
      expect(code).not.toMatch(/\beval\(/);
      // A page or worker that loads ES modules has no `require`.
      expect(code).not.toMatch(/\brequire\(/);
      expect(code).not.toContain("__require");
    }
  },
  timeout,
);

test(
  "the installed command validates a file under Bun",
  async () => {
    const file = join(root, "examples", "house.building.json");
    const result = await $`bun run precinct validate ${file}`
      .cwd(consumer)
      .nothrow()
      .quiet();
    expect({
      exitCode: result.exitCode,
      stderr: result.stderr.toString(),
    }).toEqual({ exitCode: 0, stderr: "" });

    await Bun.write(join(consumer, "empty.building.json"), "{}");
    const invalid = await $`bun run precinct validate empty.building.json`
      .cwd(consumer)
      .nothrow()
      .quiet();
    expect(invalid.exitCode).toBe(1);
    expect(invalid.stdout.toString()).toContain(
      '/: missing required member "plot"',
    );
  },
  timeout,
);
