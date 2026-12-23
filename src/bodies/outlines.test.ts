/** The outlines of bodies, whose edges carry the faces of walls. */

import { describe, expect, test } from "bun:test";
import { randomOf } from "../layout/test-coverage.ts";
import { distance } from "../model/vector.ts";
import { bodyPieces } from "./outlines.ts";
import { bodiesFrom, wall, wallsFile } from "./test-bodies.ts";

const millimetres = (v: number) => Math.round(v * 1000) / 1000;

/** The places where one edge of a body's outline does not start where the one before it ends. */
function breaks(file: ReturnType<typeof wallsFile>): string[] {
  const { walls, bodies } = bodiesFrom(file);
  return bodies.bodies.flatMap((body) =>
    bodyPieces(walls, body).flatMap(({ outline }) =>
      outline.flatMap(({ start }, i) => {
        const before = outline.at(i - 1);
        const gap = before ? distance(before.end, start) : 0;
        return gap > 1e-9 ? [`${body.name}: ${gap} m at ${start}`] : [];
      }),
    ),
  );
}

/** Two walls that meet at the origin, 4 m long, the second at an angle in degrees to the first. */
function corner(angle: number, thicknesses: [number, number]) {
  const turn = (angle * Math.PI) / 180;
  const end: [number, number] = [
    millimetres(4 * Math.cos(turn)),
    millimetres(4 * Math.sin(turn)),
  ];
  const [a, b] = thicknesses;
  return wallsFile(
    {
      a: wall(
        [
          [4, 0],
          [0, 0],
        ],
        a,
        2,
      ),
      b: wall([[0, 0], end], b, 2),
    },
    0.5,
  );
}

/** The names of the bodies that have a piece with no area. */
function flat(file: ReturnType<typeof wallsFile>): string[] {
  const { walls, bodies } = bodiesFrom(file);
  return bodies.bodies
    .filter((body) =>
      bodyPieces(walls, body).some(({ outline }) => outline.length < 3),
    )
    .map(({ name }) => name);
}

test("a body has no piece for ground too narrow to have an area", () => {
  for (const angle of [67.7007, 67.7114])
    expect(flat(corner(angle, [0.4, 0.15])), `${angle} degrees`).toEqual([]);
});

describe("a body's outline is closed, so its straight faces keep to their lines", () => {
  test("at random corners between walls of two thicknesses", () => {
    const random = randomOf(1);
    const pick = () =>
      [0.15, 0.25, 0.4, 0.6, 0.9][Math.floor(random() * 5)] as number;
    for (let i = 0; i < 700; i++) {
      const angle = 60 + 60 * random();
      const thicknesses: [number, number] = [pick(), pick()];
      expect(
        breaks(corner(angle, thicknesses)),
        `${angle} degrees, ${thicknesses}`,
      ).toEqual([]);
    }
  });

  test.each<[number, [number, number]]>([
    [63.5409, [0.9, 0.4]],
    [75.4307, [0.15, 0.6]],
  ])(
    "where two corners nearly coincide, at %d degrees",
    (angle, thicknesses) => {
      expect(breaks(corner(angle, thicknesses))).toEqual([]);
    },
  );
});
