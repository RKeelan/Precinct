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
- `coverage` lists only surfaces the model replaces, by `ground`, `paving` or `water`. Give a simple anticlockwise outside boundary and clockwise cutouts with elevation at each vertex and break of slope. Use linear interpolation on each edge. No overlapping interiors on one layer. Supply identical seams at both levels. Empty coverage replaces nothing. A shadow or a deck above water claims no water. Inside an entry on any layer, the receiver leaves out its own ground as well as that layer, so that no ground shows through a pond or a sunken court. A model with a `crossing` is the exception: its entries replace only the layers they name, since its deck stands above land and water that stay in view.
- A bridge supplies `crossing` with `anchors`, two ordered deck centre points `[x,y,z]` at the abutments, `out`, the corresponding outward horizontal unit approach directions, and `width`, the usable deck width. Require distinct plan points and positive width. A bridge alone may have empty members and thresholds. Its anchors govern placement in place of the frontage. Require explicit anchors in the export request where the source does not identify them.

For a placement check, rotate the example 90° anticlockwise and move its frontage midpoint to east 100 m, north 100 m at elevation 10 m. The transform in metres is `[100-y, 92+x, 10+z]`. The gate faces east at `[100,100,10]`. The two roofs reach elevations 17 m and 15.4 m. Removing the west range leaves the east floor at 10.4 m.

## Export request

An export request states what the building file leaves open. It is JSON in UTF-8, and its name ends in `.landmark.json`. Its schema is [`schema/landmark-v1.json`](../../schema/landmark-v1.json), in JSON Schema draft 2020-12. An object that has a member twice is an error. Everything it leaves out is worked out from the building. An assignment that contradicts the building is an error, and so is one the building leaves open and the request does not state.

This is the request for the [parish church](../../examples/parish-church.landmark.json). It leaves out the floors of the bell tower, and names the member the churchyard gate serves.

```json
{
  "version": 1,
  "building": "parish-church.building.json",
  "class": "standard",
  "members": {
    "church": { "floors": ["nave", "choir", "north-aisle", "south-aisle", "sacristy"] }
  },
  "thresholds": {
    "churchyard-gate": { "serves": ["church"] }
  }
}
```

The request for the [priory](../../examples/priory.landmark.json) divides the ranges round a cloister and uses a passage as the gate.

- `version` (required): the format version, `1`.
- `building` (required): the path of the building file, relative to the folder that holds the request, as in a [scene](scene.md#the-building).
- `class`: which [limits](#limits) the drawings are held to, `standard` or `compound`. The default is `standard`. The placement record does not hold it.
- `members`: the members that need an assignment, by key. See [Members](#members).
- `thresholds`: the members each public entrance serves, by key. See [Thresholds](#thresholds).
- `crossing`: the deck of a bridge. See [Crossings](#crossings).
- `$schema`: the schema's address, for editors. It is ignored.

Plan positions are in the plot's frame and heights in the plot's z, in metres.

### Members

The occupied plan is what the plot's buildings cover above the ground: their walls, arcades and masses, and their spaces with a ceiling. It leaves out supports, buttresses and stairs outside the walls, spaces open to the sky, and anything wholly below the ground. The plot's own walls and spaces are grounds, not members.

Each building is a member under its own identifier unless a member with a `region` holds part of it. A member's ring runs along the outside faces of its masonry, and between two members along the boundary of their regions. A building whose plan encloses an open court, or stands in separate parts, needs regions.

- `region`: a polygon, as a list of three or more points `[x, y]` in either direction. The member is the part of the occupied plan within it, so its outside edges can run anywhere beyond the walls, and curves need not be traced. Regions do not hold the same part of the plan, and those of a building between them leave none of it out. A point within 1 mm of a corner or face of the plan is moved onto it. Without a region, the key is the identifier of a building.
- `floors`: the identifiers of the spaces whose floors are usable, each lying within the member. The areas of a space are part of its floor, except for water. The default is every space with a ceiling. State it if one of those is open to the air, such as a porch or a cloister walk, or has its floor below the ground.
- `datum`: the height of floor zero, which is the lowest usable floor of the storeys above the ground. A storey is above the ground if more than half of its height is, so its floor may be a little below. State it if the member has no such floor. Otherwise it can be left out, and a different height is an error.
- `storeys`: the number of usable storeys above the ground. By default it is counted from the usable floors that stand over one another. A cellar is not counted, though its floor is part of the floor area. State it if the count differs from place to place, if floors side by side are more than 1.5 m apart in height, or if the member has no usable floor. It is at least the greatest number of usable floors that stand over one another from the datum up, and at most the number of different heights they are at.

This divides two ranges that share the wall from x = 9.75 to 10.25 along its middle. The edges of the regions that are not shared run outside the walls.

```json
{
  "members": {
    "hall": { "region": [[0, 0], [10, 0], [10, 20], [0, 20]] },
    "tower": { "region": [[10, 0], [20, 0], [20, 20], [10, 20]], "storeys": 3 }
  }
}
```

The height of a member is not stated. It is the highest point, over the member's ring in the near drawing, of the roofs that cover its own spaces and masses, including the thickness of the look's covering. A roof that covers the spaces or masses of several members counts for each. A roof that only reaches over a shared wall counts for the neighbour alone, so the height is the same wherever the boundary runs within the wall. A mass is a member's own if the member holds a quarter of it or more. A member with no roof is as high as its masonry, and a wall it shares counts up to the top of its own spaces. Finials, crosses and other fixtures do not count.

### Thresholds

A plot gate needs an entry with `serves`. A building's entrance needs one only if it does not serve just the member whose wall it is in. Every member is served by at least one entrance.

- The key is the identifier of an opening with `entrance` set. For an unfilled passage, which has no opening, it is the identifier of the space the passage leads from.
- `serves` (required): the keys of one or more members.
- `edge`: for a passage, the edge of the space it crosses, counting from zero. The edge is open there, or has the bay of an arcade, and leads out of the building. It does not lead into a space of the plot that is walled all round, and the line straight out from it reaches the plot's outline without meeting a member. A passage that faces a member across a street or yard within the plot can't be a threshold, whatever the request states. Put an opening with `entrance` set in the plot's wall or in a building instead.
- `at`: for a passage, the distance of its middle from the start of the edge. The default is the middle of the edge.

A passage counts as a gate of the plot, so the entrances of buildings are left out if the request states one. The position and outward direction of every threshold come from the building. A passage's threshold is on the outward face of its member, which may be that of a wall over the passage.

```json
{ "gate-passage": { "edge": 3, "serves": ["west", "east"] } }
```

### Crossings

- `anchors` (required): the middle of the deck at each of the two abutments, `[x, y, z]`.
- `width` (required): the usable width of the deck, square to the line between the anchors.
- `out`: the direction of the approach at each anchor, `[dx, dy]` of any length, pointing away from the bridge. The default is along the line between the anchors.

The deck is made of the floors, and the tops of the masonry, of the buildings at the two anchors:

- It is the uppermost surface: a floor or masonry less than 2 m above another surface covers it.
- It runs unbroken from one anchor to the other, with no step higher than 0.3 m. Masonry of the same buildings that stands across it with less than 2 m clear beneath interrupts it, whatever openings it has, so a gateway over a bridge is a building of its own.
- It has the stated width all the way, with half to each side of the line between the anchors. An end may be up to 45° askew: one side of the deck, but not both, may then stop short of the anchor.
- It ends within 0.1 m of each anchor. An abutment whose masonry or floor carries on level with the deck is part of the deck, so the anchor is at the abutment's far end. The ground of the plot is not part of the deck, even where the two are level.

The building that carries the deck is the bridge: it is not a member, its entrances are not thresholds, and its floors are not coverage. Houses on a bridge that are to be members are buildings of their own.

```json
{ "crossing": { "anchors": [[0, 5, 2], [20, 5, 2]], "width": 4 } }
```

## Coverage from the building

`coverage` has the ground of the plot, the floors of its spaces, and the floors of the buildings' spaces that are open to the air and no higher than the ground. A raised porch or terrace is part of its building and claims nothing. The base kind of the surface decides the layer: `water` is water, `stone`, `tile` and `timber` are paving, and `earth`, `grass` and `gravel` are ground. Adjoining surfaces of one layer at one height are one entry. Both drawings close everything inside each entry, so no view from above the ground passes under it there, whether from straight above or at a slant. Where two entries at different heights adjoin, a side joins them, and it faces the lower one. A surface that is lower or higher than the ground also has a side where it reaches the outline of the plot. The side of a lower one faces into the plot, and the ground beyond the outline is taken to be at height 0.

The reduced drawing divides the model's own curves more coarsely, so its ground can differ from the coverage beside a curved wall by the depth of a chord. Along the plot's outline the two drawings have the same points, on curved sides as well, and so does the record. [Exterior drawings](look.md#exterior-drawings) says which curves the reduced drawing divides finely.

## Limits

The limits are for a whole plot, summed over all its members and its grounds, and counted after culling and closure. They depend on the landmark's class:

- A `standard` landmark has at most 6,000 triangles and 12 materials near, and 400 and 8 at middle distance. Its two compressed files take at most 128 kB to download and 0.90 MB in memory together.
- A `compound` landmark has at most 13,000 triangles and 16 materials near, and 800 and 10 at middle distance. Its two compressed files take at most 256 kB to download and 1.80 MB in memory together.

A kilobyte is 1,000 bytes and a megabyte 1,000,000. A drawing exactly at a limit is within it.

- Materials are counted by name, textured or not, if any triangle is drawn in them. Two names count as two even if their values are equal, because a receiver binds each name separately. In a look, two names for the same material object are drawn as one material, so they count once.
- The download is the length of the two files, less any textures embedded in them.
- The memory is an estimate: 48 bytes for each vertex the two files store, plus their indices at 1, 2 or 4 bytes each, as stored. Data that several primitives share counts once. Textures are left out.

The class is what the author states. It is not worked out from the building, so a drawing that is over the limits of a standard landmark needs a request that states `compound`.

### Export report

`<name>.report.json` says what the two drawings use before compression. Its members are `class`, and `near` and `mid`, which each have:

- `triangles` and `materials`: the counts.
- `limits`: the most `triangles` and `materials` for the class.
- `byMaterial`: the triangles in each material, the most first.
- `byFeature`: the triangles of each feature of the building file, the most first. A feature's walls, bays and supports count towards it, and copies count towards the feature they are copies of.

## Packed drawings

A packager compresses each drawing into one binary glTF file. It can merge and divide meshes, rename and move nodes, weld and reorder vertices, and quantize attributes. It keeps every triangle and every named material. With gltfpack, `-cc -km` does so. `-km` matters because gltfpack otherwise merges materials whose values are equal, and one of the names is lost.

The check compares the packed pair with the export it was made from. It reads the files' JSON, and values that are stored without compression, but decodes no compressed data. It applies the transforms of the scene's nodes, and turns an integer marked `normalized` into a fraction as glTF defines it. The following are faults:

- File: a file that is not glTF 2.0 in binary form, is truncated, has a value of the wrong type, refers to data it does not have, states no `scene`, or keeps geometry in another file. A fallback buffer for `EXT_meshopt_compression` or `KHR_meshopt_compression` may be in another file. Buffer views cannot overlap, and an image cannot share its view with geometry. An index that is stored without compression must be of a vertex that exists.
- Features: anything that can change what is drawn and that the check does not follow. This covers skins, morph targets, animations, instanced meshes, sparse accessors, primitives other than lists of triangles, textures other than the base colour's, the use of a second set of texture coordinates, and every extension other than the two for compression, `KHR_mesh_quantization`, `KHR_texture_transform`, `KHR_materials_emissive_strength` and the texture formats `KHR_texture_basisu`, `EXT_texture_webp` and `EXT_texture_avif`. An extension that is used but not declared is a fault too.
- Export: exported drawings that are compressed, an export report whose counts are not those of the exported drawings, or a placement record whose bounds are more than 1 mm from theirs.
- Pair: near and mid the wrong way round.
- Materials: a name that is missing, or that is not in the export, or triangles with no material. A material can be divided into several of the same name and values, which count as one.
- Triangles: a different number of triangles in any material. Only what the scene draws counts, and a mesh drawn by two nodes counts twice.
- Bounds: a side of the box round the triangles of any material that has moved by more than 1 cm. Positions of 14 bits, gltfpack's default, are close enough for a plot up to 300 m long. A node can be turned by quarter turns only, since the box is not known exactly at other angles.
- Values: for each material, a colour, opacity, metalness, roughness or alpha cutoff that differs by more than 0.0001, a different alpha mode or `doubleSided`, or a texture that the export does not have. A property that is left out has glTF's default. Emission is the emissive factor times the emissive strength, and it can differ by 0.0001 of itself where it is over 1.
- Texture coordinates: for a material with a texture in the export, coordinates that are lost, and different wrap modes or filters. Integers need a `KHR_texture_transform`, since their scale is lost without one. A transform cannot rotate. The range that the coordinates state, or else the range that their integers can stand for, must be that of the export, to within 0.1% of its length, or 0.001 if that is more. The range that integers can stand for may also contain it. Steps between integers are at most twice that.
- Vertex colours: colours that are lost, or that are not all from 0 to 1. Store them as normalized unsigned integers, or as floating-point numbers with `min` and `max`. The export's colours have a scale of one, so a packager does not divide them by a scale of its own.
- Normals: normals that are lost, or that are integers not marked `normalized`.
- Level of detail: if a scene keeps the `extras.lod` that the export has, it must be `full` near and `reduced` at middle distance.
- Limits: a packed pair that is over any of the [limits](#limits).

The check warns, without failing, of what is left to the receiver. Each warning lists the materials of one drawing that it is about:

- A material that has a texture in the export and none in the packed file. The receiver supplies the texture by the material's name. Keep the coordinates, as floating-point numbers, since there is no texture to carry a transform. With gltfpack, `-kv -vtf` does so. gltfpack also makes a material without a texture opaque, so the packager has to restore the alpha mode, and the alpha cutoff if there is one, of a material that is blended or masked in the export. An alpha mode that is not restored is a fault.
- Texture coordinates that are compressed floating-point numbers without `min` and `max`, as `-vtf` writes them. Their range is unknown, so nothing shows whether they are right. If some of a material's coordinates can be read, those are still checked.
- Compressed vertex colours in a material that has none in the export. They must all be white.

### What the check cannot show

- Whether the compressed data can be decoded, and whether compressed indices are all of vertices that exist. Decode a packed file with the receiver's own decoder before release.
- The shape inside the box of each material: vertices that have moved, triangles that no longer have an area, normals, and the direction that faces turn.
- Whether the `min` and `max` that the file states for compressed data are right. The bounds of each material rest on them.
- The vertex colours and texture coordinates themselves, rather than the range they can have. Where they are compressed integers without `min` and `max`, that is only the range that the integers can stand for, so a texture transform with too large a scale can pass, and texture coordinates that are compressed floating-point numbers without them are not checked at all. An alpha channel that a packer adds to the vertex colours must be 1 throughout.
- Which feature each triangle belongs to. The check ignores `extras.pieces`, and a receiver should not rely on it in a packed file, since a packer reorders triangles.
- The contents of the textures, whether each material has the right one, and whether a texture in another file exists.
- A scale for the vertex colours that a packager keeps outside the glTF file.

## Commands

`precinct build <file> --exteriors --out <folder> --landmark <request>` writes `<name>.near.glb`, `<name>.mid.glb`, `<name>.report.json`, the [export report](#export-report), and `<name>.placement.json`, the placement record. It prints the triangles and materials of each drawing against the limits. If the request is wrong or leaves something open, or a drawing is over its limits, it prints the findings, writes nothing and exits with 1. The files of an earlier build stay in the folder, and the command says so. For a drawing over its limits it lists the features and materials with the most triangles.

Without `--landmark`, the drawings are held to the limits of a standard landmark, and the command writes them even if they are over. It writes the record if the building leaves nothing open. Otherwise it writes the two drawings and the report, prints why there is no record, removes a placement record left in the folder by an earlier build, and exits with 0. It prints whether a request can settle the matter, and whether the paths in the findings point into the request or the record. If a file cannot be written, the command removes what it can of the earlier build, says why and exits with 2, so the folder does not hold files of two builds.

`precinct check-packed <folder> --near <file> --mid <file>` checks a [packed pair](#packed-drawings) against the export in the folder, which needs all four files. If the folder has several exports, `--name <name>` chooses one. The command prints what the pair uses of its limits, then what is wrong with it. It exits with 0 if nothing is, though it may print warnings, with 1 if there is a fault, and with 2 if a file cannot be read.

`precinct validate <request>` checks a request against the building file it names, without drawing it. A record is also checked against its drawings and the rules above as it is made, so a request that passes can still be refused by `precinct build`.

In the library, `landmarkReport` makes an export report from a building model, its exterior pair and a class, `checkLimits` compares one with the limits, which are in `landmarkLimits`, and `checkPacked` checks a packed pair from the files' contents. `placementRecord` makes a record from a building model, its exterior pair and a request, `checkAssignments` checks a request against a building model, and `checkPlacement` checks a finished record. A record alone doesn't show everything, so `checkPlacement` is loose in three places: a threshold at no member is taken for a plot gate, and must be on the plot and within 1.5 m of the height of the plot's ground or of something covered; a floor area may include up to three floors below the ground; and the bounds may reach 10 m past the rest of the record in plan and 50 m in height.

## Exterior drawings

Build `full` and `reduced` from one resolved source and look. For each give the glTF asset, triangle count, distinct material count and named material bindings. Retain the look's linear vertex RGB in [0, 1], with scale one, and the effective material values including opacity, masks, emission, texture coordinates and sampling. Report counts after culling and closure, against the [limits](#limits). The packager verifies them again after [compression](#packed-drawings).

Derive a common list of visible features before reduction. Key each by source identifier, role and instance within the source. Include ranges, roof breaks, openings and fillings, structural bays, attached galleries, visible framing patterns, steps, fixtures, lamps and finials. Check both drawings against the list for presence, placement, outline, attachment and colour. Fewer facets, flat representations and painted relief are allowed. A lamp or finial that a general [reduced look](look.md#levels-of-detail) can omit needs a representation here. Report a missing feature by key and level. Reject a pair that loses one.

At full detail retain every surface visible from outdoors through glass, an open door, a shaft or an unfilled opening, or provide opaque backing behind it. At reduced detail require opaque fillings and caps on every opening into enclosed space, including shafts and oculi. Check closure before stripping inside faces. Keep both ends and the visible lining of outdoor passages, arcades and courts at both levels. An inside mark alone is insufficient evidence for culling at full detail. Reject missing backing, leaks and blocked passages. A successful ordinary build alone does not certify an exterior pair.
