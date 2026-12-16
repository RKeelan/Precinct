/** The plain look's materials: flat colours with no textures. */

import type { Material, Rgb } from "../../look.ts";

/** A colour written as an sRGB hex value, such as `0xb3a996`, converted to linear RGB. */
function srgb(hex: number): Rgb {
  const linear = (c: number) =>
    c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  return [hex >> 16, (hex >> 8) & 0xff, hex & 0xff].map((c) =>
    linear(c / 255),
  ) as Rgb;
}

export const materials: Record<string, Material> = {
  // Constructions.
  masonry: { colour: srgb(0xb3a996) },
  "timber-frame": { colour: srgb(0xe4dac2) },
  timber: { colour: srgb(0x8b6a47) },
  cob: { colour: srgb(0xb8946f) },
  iron: { colour: srgb(0x3e3f43), roughness: 0.6 },
  // Surfaces.
  earth: { colour: srgb(0x8a7357) },
  grass: { colour: srgb(0x6e8e4d) },
  gravel: { colour: srgb(0xaaa296) },
  paving: { colour: srgb(0x979791) },
  "floor-tile": { colour: srgb(0xa35a3f) },
  floorboards: { colour: srgb(0xa0805a) },
  water: { colour: srgb(0x456f8a), roughness: 0.15, opacity: 0.7 },
  // Ceilings, vaults and linings.
  plaster: { colour: srgb(0xebe5d8) },
  soot: { colour: srgb(0x3a3532) },
  // Dressed stone: supports, courses, stairs, arcade mouldings and stone fixtures.
  "dressed-stone": { colour: srgb(0xcdc4ae) },
  // Openings.
  door: { colour: srgb(0x5c4430) },
  "window-frame": { colour: srgb(0x6e5c48) },
  glass: { colour: srgb(0xb4cccc), roughness: 0.05, opacity: 0.3 },
  glazing: { colour: srgb(0x3a464e), roughness: 0.3 },
  // Roof coverings.
  "roof-tile": { colour: srgb(0x9c4f37) },
  slate: { colour: srgb(0x59606a) },
  lead: { colour: srgb(0x8b9298) },
  thatch: { colour: srgb(0xb09a5f) },
  // Fixtures.
  furniture: { colour: srgb(0x7b5a3b) },
  fabric: { colour: srgb(0x7d3030) },
  fire: { colour: srgb(0xd9782b) },
};

export const constructions: Record<string, string> = {
  masonry: "masonry",
  "timber-frame": "timber-frame",
  timber: "timber",
  earth: "cob",
  railing: "iron",
};

export const surfaces: Record<string, string> = {
  earth: "earth",
  grass: "grass",
  gravel: "gravel",
  stone: "paving",
  tile: "floor-tile",
  timber: "floorboards",
  water: "water",
};
