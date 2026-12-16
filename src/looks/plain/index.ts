/**
 * The plain look: flat colours and simple forms, with a kind for every base kind of the building
 * format, so that the library works with no other look.
 */

import type { Look } from "../../look.ts";
import { course, dressing, railing } from "./bands.ts";
import { ceiling } from "./ceilings.ts";
import { fixtures } from "./fixtures.ts";
import { constructions, materials, surfaces } from "./materials.ts";
import { openings, shafts } from "./openings.ts";
import { roof } from "./roofs.ts";
import { stair } from "./stairs.ts";
import { supports } from "./supports.ts";

/** A record that gives `kind` under each of `names`. */
function each<N extends string, K>(names: readonly N[], kind: K): Record<N, K> {
  return Object.fromEntries(names.map((name) => [name, kind])) as Record<N, K>;
}

const look: Look = {
  interface: 1,
  name: "Plain",
  materials,
  constructions,
  surfaces,
  ceiling: "plaster",
  kinds: {
    construction: { railing },
    opening: openings,
    arcade: { arcade: dressing, colonnade: dressing },
    support: supports,
    ceiling: each(
      ["flat", "barrel", "groin", "rib", "half-dome", "dome"] as const,
      ceiling,
    ),
    roof: each(
      [
        "pitched",
        "flat",
        "pyramid",
        "cone",
        "spire",
        "dome",
        "dormer",
        "parapet",
      ] as const,
      roof,
    ),
    course: { plinth: course, "string-course": course, cornice: course },
    stair: { flight: stair, ladder: stair, newel: stair },
    shaft: shafts,
    fixture: fixtures,
  },
};

export default look;
