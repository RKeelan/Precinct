import { expect, test } from "bun:test";
import { SyntaxKind } from "typescript/ast";
import { createScanner } from "typescript/ast/scanner";

function tokens(declaration: string): string {
  const scanner = createScanner(true, undefined, declaration);
  const result: string[] = [];
  while (scanner.scan() !== SyntaxKind.EndOfFile) {
    result.push(scanner.getTokenText());
  }
  return result.join(" ");
}

// Declarations start at the left margin in both the spec and the source.
const declarationStart = /^(?:export )?(?:interface|type|function) \w+/m;
const requiredDeclarations = [
  "Look",
  "Kind",
  "Construction",
  "RoofPlacement",
  "FacetEdge",
];

function declarations(text: string): [string, string][] {
  return text
    .split(new RegExp(`(?=${declarationStart.source})`, "m"))
    .flatMap((declaration): [string, string][] => {
      const header = declaration.match(declarationStart)?.[0];
      if (!header) return [];
      const name = header.slice(header.lastIndexOf(" ") + 1);
      return [[name, tokens(declaration.replace(/^export /, ""))]];
    });
}

function functionDeclaration(source: string, name: string): string {
  const signature = source.match(
    new RegExp(`^export (function ${name}\\([\\s\\S]*?\\): [^\n{]+) \\{`, "m"),
  )?.[1];
  if (!signature) throw new Error(`Missing source signature for ${name}`);
  return `${signature};`;
}

function declarationMap(entries: [string, string][], label: string) {
  const result = new Map<string, string>();
  for (const [name, declaration] of entries) {
    if (result.has(name))
      throw new Error(`${label}: duplicate declaration ${name}`);
    result.set(name, declaration);
  }
  for (const name of requiredDeclarations) {
    if (!result.has(name))
      throw new Error(`${label}: missing declaration ${name}`);
  }
  return result;
}

const read = (path: string) => Bun.file(new URL(path, import.meta.url)).text();
const readSpec = () => read("../docs/specs/look.md");

test("the declaration comparison rejects an empty extraction", () => {
  expect(() =>
    declarationMap(declarations("// No declarations"), "fixture"),
  ).toThrow("fixture: missing declaration Look");
});

test("the declaration comparison rejects interface merging", () => {
  const fixture = declarations(`
interface RoofPlacement { extra: boolean }
export interface RoofPlacement { height: number }
`);
  expect(() => declarationMap(fixture, "fixture")).toThrow(
    "fixture: duplicate declaration RoofPlacement",
  );
});

test("the look specification matches the implemented declarations", async () => {
  const [spec, look, layout, build, exterior, floors, parse, resolve] =
    await Promise.all([
      readSpec(),
      read("./look.ts"),
      read("./layout/index.ts"),
      read("./layout/build.ts"),
      read("./layout/exterior.ts"),
      read("./layout/floors.ts"),
      read("./format/parse.ts"),
      read("./model/resolve.ts"),
    ]);
  const documented = Array.from(
    spec.matchAll(/^```ts\r?\n([\s\S]*?)^```$/gm),
  ).flatMap(([, block]) => declarations(block ?? ""));
  const implemented = [
    ...declarations(look),
    ...declarations(functionDeclaration(layout, "layOut")),
    ...declarations(functionDeclaration(build, "build")),
    ...declarations(functionDeclaration(exterior, "buildExteriors")),
    ...declarations(floors).filter(([name]) => name === "VisitFloor"),
    ...declarations(parse).filter(([name]) => name === "ParseResult"),
    ...declarations(functionDeclaration(parse, "parseBuilding")),
    ...declarations(resolve).filter(([name]) => name === "ResolveResult"),
    ...declarations(functionDeclaration(resolve, "resolve")),
  ];
  const specDeclarations = declarationMap(documented, "look.md");
  const sourceDeclarations = declarationMap(implemented, "source");

  expect([...specDeclarations.keys()].sort()).toEqual(
    [...sourceDeclarations.keys()].sort(),
  );
  for (const [name, declaration] of specDeclarations) {
    expect<string | undefined>(declaration, name).toBe(
      sourceDeclarations.get(name),
    );
  }
});

test("the wall edge refers to the abutment flashing rule", async () => {
  const spec = await readSpec();
  expect(spec).toMatch(
    /^\s*- `wall`: where it is cut off at the face of a wall\. See \[Wall abutments\]\(#wall-abutments\);\r?$/m,
  );
  const abutments = spec.match(
    /^### Wall abutments\r?\n([\s\S]*?)(?=^#|(?![\s\S]))/m,
  )?.[1];
  expect(abutments).toContain(
    "flashes the exposed joint between the endpoints in `flashing`",
  );
});
