# Landmark export

A landmark is a pair of exterior drawings of one plot and a placement record shared by both. This is the export contract. The [building file](building.md) supplies the geometry, the [look](look.md) supplies surfaces and parts, and the export request supplies any assignments the geometry cannot express. A packager binds local names to building types and construction materials. The receiving city assigns feature identifiers and street connections.

## Placement record

All dimensions are finite metres in the [plot frame](building.md#axes-and-frames). Apply wing and building transforms, including the building's datum, exactly once. Retain the origin even outside the model. Both glTF files use `[x,z,-y]` for a plot point `[x,y,z]`, with the same conversion for directions. Leave placement data in plot axes at source precision. The receiver applies one translation and rotation about the vertical. No per-member adjustment or scaling is allowed.

The following example is the placement data for two ranges served by one plot gate. The two floor elevations differ by 40 cm.

```json
{
  "origin": [0, 0, 0],
  "bounds": [[0, 0, 0], [16, 12, 7]],
  "plot": [[0, 0], [16, 0], [16, 12], [0, 12]],
  "frontage": 0,
  "facing": [0, -1],
  "members": {
    "west": {
      "ring": [[0, 2], [6, 2], [6, 12], [0, 12]],
      "datum": 0, "height": 7, "storeys": 2, "floorArea": 100
    },
    "east": {
      "ring": [[10, 2], [16, 2], [16, 12], [10, 12]],
      "datum": 0.4, "height": 5, "storeys": 1, "floorArea": 50
    }
  },
  "thresholds": {
    "gate": { "at": [8, 0, 0], "out": [0, -1], "serves": ["west", "east"] }
  },
  "coverage": [
    { "layer": "paving", "outer": [[6,0,0],[10,0,0],[10,2,0],[6,2,0]], "holes": [] }
  ]
}
```

- `plot` is the ordered outline. `frontage` indexes the start of its straight principal edge in that outline, counting from zero. `facing` is its outward unit normal. Preserve the principal edge when subdividing curves.
- `members` keys identify occupied ranges within the export. Use the resolved footprints of walls, masses and roofed spaces. Partition disjoint parts and rings enclosing open courts into named members, one simple anticlockwise ring per member, without repeated closure. Share boundary vertices exactly. Their union must equal the occupied plan without overlaps or filled courts. Use a single full-detail tessellation of curved boundaries for placement at both levels. An export request must identify the parts when the partition is ambiguous.
- `datum` is floor zero relative to plot ground. `height` measures from that datum to the highest finished roof surface of the member, excluding fittings, or to the structural top for an unroofed member. Keep the [building's overall height](building.md) and mesh bounds distinct from this design height. Give `bounds` as opposite minimum and maximum plot corners of the box enclosing both meshes, including overhangs and fittings. `storeys` counts usable above-ground storeys regardless of occupancy, including the ground floor. `floorArea` sums usable floor plates in square metres excluding voids. Require an explicit assignment where level names or geometry leave the count or use ambiguous.
- Key `thresholds` by the public openings selected by the [plot](building.md). Use plot entrances if any, otherwise building entrances excluding those into fully walled plot spaces. Give the sill midpoint at the outward wall face and the horizontal outward unit normal. A building entrance serves its containing member by default. Require an explicit nonempty list for a plot gate or ambiguous member. Reject missing, duplicate or unknown assignments. A gate may serve several members. Keep the approach through a court clear.
- `coverage` lists only surfaces the model replaces, by `ground`, `paving` or `water`. Give a simple anticlockwise outside boundary and clockwise cutouts with elevation at each vertex and break of slope. Use linear interpolation on each edge. No overlapping interiors on one layer. Supply identical seams at both levels. Empty coverage replaces nothing. A shadow or a deck above water claims no water.
- A bridge supplies `crossing` with `anchors`, two ordered deck centre points `[x,y,z]` at the abutments, `out`, the corresponding outward horizontal unit approach directions, and `width`, the usable deck width. Require distinct plan points and positive width. A bridge alone may have empty members and thresholds. Its anchors govern placement in place of the frontage. Require explicit anchors in the export request where the source does not identify them.

For a placement check, rotate the example 90° anticlockwise and move its frontage midpoint to east 100 m, north 100 m at elevation 10 m. The transform in metres is `[100-y, 92+x, 10+z]`. The gate faces east at `[100,100,10]`. The two roofs reach elevations 17 m and 15.4 m. Removing the west range leaves the east floor at 10.4 m.

## Exterior drawings

Build `full` and `reduced` from one resolved source and look. For each give the glTF asset, triangle count, distinct material count and named material bindings. Retain the look's linear vertex RGB in [0, 1], with scale one, and the effective material values including opacity, masks, emission, texture coordinates and sampling. Report counts after culling and closure. The packager verifies them again after compression.

Derive a common list of visible features before reduction. Key each by source identifier, role and instance within the source. Include ranges, roof breaks, openings and fillings, structural bays, attached galleries, visible framing patterns, steps, fixtures, lamps and finials. Check both drawings against the list for presence, placement, outline, attachment and colour. Fewer facets, flat representations and painted relief are allowed. A lamp or finial that a general [reduced look](look.md#levels-of-detail) can omit needs a representation here. Report a missing feature by key and level. Reject a pair that loses one.

At full detail retain every surface visible from outdoors through glass, an open door, a shaft or an unfilled opening, or provide opaque backing behind it. At reduced detail require opaque fillings and caps on every opening into enclosed space, including shafts and oculi. Check closure before stripping inside faces. Keep both ends and the visible lining of outdoor passages, arcades and courts at both levels. An inside mark alone is insufficient evidence for culling at full detail. Reject missing backing, leaks and blocked passages. A successful ordinary build alone does not certify an exterior pair.
