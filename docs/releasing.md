# Releasing

Precinct is distributed as a package archive attached to a GitHub release, not through a registry.

## Cutting a release

* Set the new version in `package.json` and in `version` in `src/version.ts`; a test checks that they agree.
* Run `bun test src/layout/layout.test.ts`. The GLB generator name includes the version, so the house and church digests change. Check that all per-piece digests still match before updating the two expected GLB digests in that file. Run `bun test` to verify them.
* Merge the change to `main`.
* Tag the merged commit `v<version>` and push the tag:

  ```sh
  git tag v0.2.0
  git push origin v0.2.0
  ```

The `Release` workflow then runs the CI workflow, checks that the tag matches the version in `package.json` and that the tagged commit is on `main`, builds and packs the package, and creates a release for the tag with `precinct-<version>.tgz` attached.

To build and pack locally, run `bun run build`, which writes `dist/`, or `bun pm pack`, which builds and writes the archive.

## Using a release

A project pins a release by the archive's URL:

```json
{
  "dependencies": {
    "precinct": "https://github.com/RKeelan/Precinct/releases/download/v0.2.0/precinct-0.2.0.tgz"
  }
}
```

The package has these entry points:

* `precinct` is `dist/index.js`, the library as one ES module for browsers and workers, with `dist/index.d.ts` for its types. It bundles what it uses, so a page without a bundler can load it directly, or through an import map that maps `precinct` to that file.
* `precinct/looks/plain` is the plain look alone, `dist/looks/plain/index.js`, with its types. The library also exports it as `plainLook`.
* `precinct/schema/building-v1.json`, `precinct/schema/scene-v1.json` and `precinct/schema/landmark-v1.json` are the JSON Schemas.
* The `precinct` command, `dist/cli.js`, runs under Bun: `precinct validate <file>` checks a building file, a scene file or a landmark export request, `precinct build <file> --out <folder>` writes a building as a binary glTF file with the plain look, `precinct check-packed <folder> --near <file> --mid <file>` checks the compressed drawings of a landmark against their export, and `precinct plan <file> --out <folder>` writes an SVG plan of each of its levels. `precinct serve <file>` serves the viewer, which is the package `precinct-viewer`. The viewer runs from the Precinct repository and is not yet released, so `precinct serve` works only there.
