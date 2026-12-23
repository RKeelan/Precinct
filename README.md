# Precinct

[Explore the French and Roman examples](https://rkeelan.github.io/Precinct/)

[![CI](https://github.com/RKeelan/Precinct/actions/workflows/ci.yml/badge.svg)](https://github.com/RKeelan/Precinct/actions/workflows/ci.yml)

Precinct builds a Three.js model of one particular building or precinct, inside and out, from a file that describes it. A building file places the building's spaces, levels, walls, openings, stairs, roof, fixtures and furniture, with its yard, outbuildings and precinct wall. A look supplies how each named kind of part is made, so the same file can be drawn plainly or in a setting's own style.

See [docs/Design.md](docs/Design.md) for the design.

The [Roman podium temple](examples/podium-temple.building.json) has a split stair, an altar terrace, a colonnaded porch and a vaulted chamber beneath the cella. Run `bun src/cli.ts serve examples/podium-temple.scene.json` for the [saved views and plan](examples/podium-temple.scene.json).

The [Roman public baths](examples/public-baths.building.json) have two bathing suites, a furnace room, a garden with two porticoes and shops opening onto the street. The [saved views](examples/public-baths.scene.json) include the stepped cold plunge, painted dome and roof cistern.

The [water distribution tank](examples/distribution-tank.building.json) has a domed chamber inside a four-sided masonry block. A channel enters at the rear and three pipes pass through the brick front. Run `bun src/cli.ts serve examples/public-baths.scene.json examples/distribution-tank.scene.json` to explore both examples and their plans.

The [priory](examples/priory.building.json) has a vaulted church, a cloister, three ranges and a gatehouse. Run `bun src/cli.ts serve examples/priory.scene.json` for the [saved views](examples/priory.scene.json), including the nave, the cloister walks and the ground floor plan.

## GitHub Pages

The [Pages workflow](.github/workflows/pages.yml) rebuilds the six examples on each push to `main`. It can also run manually on `main`. Only the generated site is deployed.

The `example-looks` environment supplies the look modules. Its two secrets, `EXAMPLE_LOOKS_1` and `EXAMPLE_LOOKS_2`, contain consecutive parts of a single base64-encoded gzip tar archive with `france/precinct.js`, `rome/precinct.js` and their shared modules. Restrict the environment to `main`. Local builds can use the plain look without these inputs.

## Commands

- `bun install`—install dependencies
- `bun run lint` and `bun run lint:pkg`—lint
- `bun fmt`—format; `bun fmt --check` checks without writing
- `bun check`—type check
- `bun test`—run the tests, failing below 75% coverage; `bun test --parallel=4` runs four test files at a time, which is much faster
- `bun run build`—build the package into `dist/`
- `bun src/cli.ts validate <file>`—check a building file, a scene file or a landmark export request, and print what is wrong with it.
- `bun src/cli.ts build <file> --out <folder> [--look <module>]`—write a building as a binary glTF model.
- `bun src/cli.ts build examples/priory.building.json --exteriors --out <folder> [--look <module>]`—write `priory.near.glb`, `priory.mid.glb` and `priory.report.json`, and print the triangles and materials of the whole plot, including the gatehouse and cloister, against the [limits](docs/specs/landmark.md#limits) for a landmark. See [exterior drawings](docs/specs/look.md#exterior-drawings) for supported buildings. Add `--landmark examples/priory.landmark.json` to write `priory.placement.json` as well, the [placement record](docs/specs/landmark.md) shared by both. The request states what the building file leaves open, such as how the ranges round the cloister divide, and which limits apply. A build with a request writes nothing if a drawing is over its limits. Without one, the record is written if nothing is open, and otherwise the command prints what a request must state.
- `bun src/cli.ts check-packed <folder> --near <file> --mid <file>`—check the drawings of a landmark, once a packager such as gltfpack has compressed them, against the export in the folder and its limits. See [packed drawings](docs/specs/landmark.md#packed-drawings).
- `bun src/cli.ts daylight <building file>`—list the rooms with no daylight, those that borrow it from the next room, the openings something stands in front of, and how far each room reaches from daylight. See [Daylight](docs/specs/building.md#daylight) for the rules.
- `bun src/cli.ts serve <path>... [--look <module>]`—serve the viewer at `http://localhost:8080/` for one or more building files, scene files or folders. A folder supplies its building files and the scenes that name them. Use Precinct to choose a building by its `title` or, if missing, its filename, and, under More, Scene to show its figures and Saved view to take up one of the scene's cameras. The first scene file given on the command line is selected at startup. Models rebuild when their files change or a folder gains or loses a building or scene. Restart the server after changing the look or any of its imports. Use `--port <n>` to change the port. With `--host 0.0.0.0`, a phone on the same network can open the viewer at one of the addresses it prints.
- `bun packages/viewer/src/examples-site.ts <new-directory> [<french-look> <roman-look>]` writes a static viewer with the French and Roman examples. Supply both look modules or omit both for the plain look. Serve the directory over HTTP or publish its contents at the root of a GitHub Pages branch. Models and saved views load from relative URLs. Rebuild the site to update the examples.
- `bun src/cli.ts render <scene> --out <folder> [--look <module>] [--browser-arg <arg>]...`—write a PNG of each saved camera in a scene. Give the path to Chromium, Chrome or Edge with `--browser <path>` or `PRECINCT_BROWSER`. Repeat `--browser-arg <arg>` to pass extra arguments to the browser. Set the size with `--width <pixels>` and `--height <pixels>`. It defaults to 1600 by 1000.

These three commands default to the plain look. Pass `--look <module>` with an absolute path or a path relative to the current directory to use an ECMAScript module that exports a [look](docs/specs/look.md#the-look) as its default export.

Use `--texture-size <pixels>` with `build`, `serve` or `render` to set the size for textures without a preference and cap textures that have one. The size is a power of two from 1 to 8192. A texture with no preference defaults to 256 pixels per side when the option is omitted.

The library is the package at the root of the repository. The viewer, which draws a building with Three.js, is the package `precinct-viewer` in `packages/viewer`.

See [docs/releasing.md](docs/releasing.md) for how to cut a release and how to depend on one.
