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
