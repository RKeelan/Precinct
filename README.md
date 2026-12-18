# Precinct

[![CI](https://github.com/RKeelan/Precinct/actions/workflows/ci.yml/badge.svg)](https://github.com/RKeelan/Precinct/actions/workflows/ci.yml)

Precinct builds a Three.js model of one particular building or precinct, inside and out, from a file that describes it. A building file places the building's spaces, levels, walls, openings, stairs, roof, fixtures and furniture, with its yard, outbuildings and precinct wall. A look supplies how each named kind of part is made, so the same file can be drawn plainly or in a setting's own style.

See [docs/Design.md](docs/Design.md) for the design.

## Commands

- `bun install`—install dependencies
- `bun run lint` and `bun run lint:pkg`—lint
- `bun fmt`—format; `bun fmt --check` checks without writing
- `bun check`—type check
- `bun test`—run the tests, failing below 75% coverage
- `bun run build`—build the package into `dist/`
- `bun src/cli.ts serve <file>`—serve the viewer for a building file, or a scene file with the building file it names, at `http://localhost:8080/`, rebuilding the model each time either file changes; `--port <n>` changes the port, and `--host 0.0.0.0` lets a phone on the same network open it at one of the addresses it prints
- `bun src/cli.ts render <scene> --out <folder> [--browser-arg <arg>]...`—write a PNG of each saved camera in a scene. Give the path to Chromium, Chrome or Edge with `--browser <path>` or `PRECINCT_BROWSER`. Repeat `--browser-arg <arg>` to pass extra arguments to the browser. Set the size with `--width <pixels>` and `--height <pixels>`. It defaults to 1600 by 1000.

The library is the package at the root of the repository. The viewer, which draws a building with Three.js, is the package `precinct-viewer` in `packages/viewer`.

See [docs/releasing.md](docs/releasing.md) for how to cut a release and how to depend on one.
