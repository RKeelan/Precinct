# Building format

A building file describes a precinct: a plot and the buildings that stand on it. It holds positions, dimensions and the names of kinds, and no meshes, materials or colours. The file is JSON in UTF-8, and its name ends in `.building.json`. Its schema is [`schema/building-v1.json`](../../schema/building-v1.json), in JSON Schema draft 2020-12. An object that has a member twice is an error.

## The file

The top-level object has these members:

- `version` (required): the format version, `1`. A file of another version is not read.
- `id` (required): the file's identifier.
- `name`: a name for display. Every feature may carry a `name`.
- `title` gives the precinct its label in the viewer. If omitted or blank, the viewer uses the filename.
- `plot` (required): the plot.
- `buildings`: the buildings, keyed by identifier.
- `types`: named wall, opening and fixture types.
- `defaults`: what is used where a feature leaves something unstated.
- `$schema`: the schema's address, for editors. It is ignored.

A member the schema does not define is a schema error.

```json
{
  "version": 1,
  "id": "wayside-chapel",
  "name": "Wayside chapel",
  "types": {
    "walls": {
      "rubble": { "construction": "masonry.rubble", "thickness": 0.8 }
    },
    "openings": {
      "door": { "width": 1.2, "height": 2.4, "head": "round", "kind": "door.plank" },
      "lancet": { "width": 0.6, "height": 1.8, "head": "pointed", "kind": "window.glazed" }
    }
  },
  "defaults": { "wall": "rubble" },
  "plot": {
    "outline": { "rect": [-10, 0, 20, 24] },
    "frontage": [0],
    "surface": "grass"
  },
  "buildings": {
    "chapel": {
      "origin": [-3.4, 6],
      "levels": { "floor": 0.15, "eaves": 4.2 },
      "spaces": {
        "chapel-room": {
          "level": "floor",
          "outline": { "rect": [0, 0, 6.8, 9.8] },
          "ceiling": "roof",
          "surface": "stone.flags"
        }
      },
      "openings": {
        "chapel-door": { "on": "chapel-room", "edge": 0, "at": 3.4, "type": "door", "entrance": true },
        "east-window": {
          "on": "chapel-room",
          "edge": 2,
          "at": 3.4,
          "type": "lancet",
          "sill": { "level": "floor", "offset": 1.5 }
        }
      },
      "roofs": {
        "chapel-roof": {
          "kind": "pitched.tile",
          "over": "chapel-room",
          "eaves": "eaves",
          "slopes": [null, 50, null, 50]
        }
      },
      "fixtures": {
        "chapel-altar": {
          "kind": "altar",
          "in": "chapel-room",
          "position": [3.4, 8.4],
          "width": 1.6,
          "depth": 0.8,
          "height": 1.0
        }
      }
    }
  }
}
```

## Conventions

### Units and resolution

- Lengths, coordinates and heights are in metres, and each is a whole number of millimetres. There is no grid.
- A length or a coordinate in plan is at most 10,000 m, and a coordinate at least −10,000 m. A height, or a length measured upward, is at most 1,000 m, and a height at least −1,000 m. A model holds positions in single precision, which rounds a coordinate by up to 0.03 mm within 1 km of the plot's origin and by up to 0.5 mm at 10 km, so fine detail is best kept within 1 km.
- Angles are in degrees, to a thousandth of a degree. An angle in plan is measured anticlockwise from the +x axis, seen from above.
- Positions are compared in plot coordinates. Two points coincide when they lie within 1 mm of each other.
- Two straight segments coincide along the length between two of their four end points when each of those two points lies within 1 mm of the other segment. Two arcs coincide likewise, when their centres and their radii also agree within 1 mm. Segments that only cross, at whatever angle, meet at one point. Where two centrelines coincide, the one that belongs to the feature whose identifier sorts first is the centreline of both.

### Axes and frames

Every frame is right-handed, with x and y horizontal and z up. A plan position is `[x, y]`.

There are three kinds of frame:

- The plot's frame. Its origin is the file's origin, and its zero height is the plot's ground.
- A building's frame, placed in the plot's by the building's `origin`, `rotation` and `datum`.
- A wing's frame, placed in its building's by the wing's `origin` and `rotation`. A wing shares its building's heights.

A feature is written in the frame of the plot, building or wing that holds it. A feature refers only to features held by the same plot, building or wing, except that a feature of a wing may name a level of its building.

`rotation` is an angle, or a direction `[dx, dy]` along which the frame's +x axis lies. The direction form places a frame exactly along a line between two points.

### Identifiers

An identifier is lower-case kebab-case: it matches `^[a-z][a-z0-9]*(-[a-z0-9]+)*$`. Features are held in objects keyed by identifier.

Every identifier in a file is unique in the file, whatever it names: the file, a building, a wing, a space, a floor area, a wall, a mass, an opening, a course, a support, a roof, a dormer, a shaft, a stair, a fixture, a division or a type. Level names are the exception: a level name is unique among the plot's levels, or among the levels of one building and its wings. Level names are a namespace of their own, so a level name may equal the identifier of a feature, as a level `tower-leads` and a roof `tower-leads` do.

`open` is not an identifier.

What the file does not write is named from what it does:

- A derived wall is named by an edge, as the space's identifier, a colon and the edge's number: `nave:0`. The name covers the wall on that edge through the heights its space governs. Where two spaces govern one stretch at one height, the wall takes the name of the edge whose entry stands there, or the edge of the space whose identifier sorts first where both state an entry or neither does. Where an edge runs over several stretches, one stretch of its wall adds its number, counted from the start of the edge: `nave:0:stretch-1`. The fill of a junction belongs to the wall whose construction it takes.
- An arcade is named as the wall on its edge is. Its supports and openings add the number of their division line or bay: `nave:0:line-2`, `nave:0:bay-1`. A respond takes the number of the line it stands on.

### Heights

A height is a position on the z axis of the building, or of the plot for a feature of the plot. It is written in one of three ways:

- a number;
- the name of a level, for that level's height;
- `{ "level": "first", "offset": 0.9 }`, for a height above or below a level.

A height written against a level moves when the level's height is changed.

### Outlines

An outline is a closed shape in plan, written in one of three ways:

- `{ "rect": [x, y, width, depth] }`: a rectangle on the frame's axes with its lowest corner at `[x, y]`.
- `{ "circle": [x, y, radius] }`: a circle about `[x, y]`.
- `{ "points": [[x, y], ...] }`: straight or curved edges through the points in order, the last joined to the first.

An outline runs anticlockwise and does not cross itself. It has no holes.

Edges are numbered from 0:

- In a rectangle, edge 0 runs from `[x, y]` along +x, and edges 1, 2 and 3 follow anticlockwise.
- A circle has one edge, 0, which starts at the point on its +x side.
- In `points`, edge _i_ runs from point _i_ to point _i_ + 1.

A point written `[x, y, bulge]` makes the edge that starts there a circular arc. `bulge` is the distance from the middle of the chord to the middle of the arc. A positive bulge curves the edge to the right of its direction, which is outward on an outline, and a negative bulge curves it inward. The bulge is at most half the chord, which gives a semicircle.

```json
{ "points": [[0, 0], [6.8, 0], [6.8, 8.9, 3.4], [0, 8.9]] }
```

This is a room 6.8 m wide whose far wall is a semicircular apse.

A path is written the same way, as a list of points that is not closed unless it says so. Its segments are numbered as edges are.

Every feature has a footprint in plan: an outline, a path with a width, a place on an edge with a width, or a position with a width and depth or a diameter.

### Sides

A wall has two faces. On an edge of a space, `inside` is the face towards that space and `outside` is the other. On a path, `left` and `right` are taken looking along the path's direction.

## Kinds

A kind is a name for something a look makes. The file places a kind and gives its dimensions.

A kind is named by a base name, optionally followed by a full stop and a variant: `column`, `column.doric`, `window.glazed`. Both halves are kebab-case.

- The base name is one of those listed under [The kinds](#the-kinds), which gives the dimensions each takes. A base name that is not listed for the place it is used is a schema error.
- The variant is any name. It carries no dimensions. It tells the look which form of the base kind to make: an order of column, a filling of a window, a pattern of masonry, a covering of a roof.

When a look does not have a variant, the builder asks it for the base kind. When a look does not have the base kind, the builder makes a fallback in its place, attributes it to the feature, and reports the kind as missing: a plain block that fills the kind's bounds, except where the [look interface](look.md#kinds) gives another. A build does not fail for a missing kind. Constructions and surfaces have no bounds: for a missing one, the builder uses `masonry` or `earth`, which every look supplies.

A kind's bounds are the volume a look keeps within when it makes the kind. They follow from the kind's dimensions and its place, and are given with each group of kinds.

### Types

A type is a kind and its dimensions under a name, defined once in `types` and used by any number of features.

- `types.walls`: wall types. A wall type is `construction`, a construction kind, and `thickness`. It may also state `party`, which makes every [edge entry](#edges) that names it a party wall.
- `types.openings`: opening types. An opening type is a hole and its filling, as described under [Openings](#openings).
- `types.fixtures`: fixture types. A fixture type is a fixture kind and its dimensions.

A feature that names a type states none of the properties the type holds.

### Defaults

`defaults` may appear at the top of the file, in a building and in a wing. The nearest one that states a property is used.

- `wall`: the wall type of an unstated wall with a roofed space on one side.
- `partition`: the wall type of an unstated wall with a roofed space on both sides. Without it, `wall` is used.
- `surface`: the floor surface of a space that states none. Without it, `earth` is used.
- `floor`: the thickness of a [floor slab](#floors) with nothing built beneath it. Without it, 0.3 m is used.

A wall type here, as everywhere, is the identifier of a type or an object with `construction` and `thickness`. Only a type in `types.walls` states `party`, and only an edge entry names such a type.

## The plot

The plot holds the ground, the buildings, and whatever stands in the open: yards, courts, water, precinct walls, wells and outside stairs.

- `outline` (required): the plot's boundary.
- `frontage` (required): the edges of the outline that lie on a street or other public way, by number, the principal one first.
- `north`: the direction of north in the plot's frame. The default is 90, which is +y.
- `surface`: the surface kind of the ground. The default is `earth`.
- `levels`, `spaces`, `walls`, `masses`, `openings`, `courses`, `supports`, `roofs`, `shafts`, `stairs`, `fixtures`, `divisions`: features of the plot, written as a building's are.

The file's origin is the origin of the plot's frame, `[0, 0]` at height 0. The file's facing is the outward normal of the principal frontage edge, which is straight. An export that places the precinct in a larger scene states this origin and this facing. The precinct's entrances are the entrances the plot holds or, where it holds none, those of its buildings. A building's entrance counts among them unless its outward side is a space of the plot with a wall along the whole of its outline, as a back door into a walled yard is. Any wall counts, derived or free-standing, whatever holes it has.

The [landmark placement record](landmark.md#placement-record) gives the occupied ranges and the members each public entrance serves in this frame.

The ground is flat, at height 0, over the whole outline, and solid beneath. A yard, a court or a stretch of water is a space of the plot with `"ceiling": "none"`. A space of the plot has no floor slab: its floor is the surface of the ground, which it lowers or raises within its outline, as a moat, a river or a terrace does.

The ground and the spaces of the plot give way to buildings, so a court surrounds a building, and a river passes under a bridge, without a hole being drawn:

* A building's spaces, floor slabs, walls and masses displace the ground wherever they lie below its surface, as a cellar does.
* The surface of the ground, or the floor of a space of the plot, is absent wherever a building's wall or mass passes through it, wherever it lies within the extent of a building's space that has a floor of its own, and within a shaft that passes through it.
* A building's space whose floor is at the height of the plot's floor beneath it, and which states no `surface`, has no floor of its own, and the plot's floor runs on under it. The space under a bridge's arch is written so.
* A space of the plot is not tested for overlap with a building's spaces or walls.

A precinct wall is a [free-standing wall](#free-standing-walls) of the plot. An outbuilding is a building.

The outline of every space and mass that stands on the ground lies within the plot's outline.

```json
{
  "outline": { "points": [[-14, 0], [14, 0], [16, 40], [-14, 38]] },
  "frontage": [0],
  "north": 72,
  "surface": "grass",
  "levels": { "ground": 0 },
  "spaces": {
    "forecourt": {
      "level": "ground",
      "outline": { "rect": [-14, 0, 28, 8] },
      "ceiling": "none",
      "surface": "stone.cobbles"
    }
  },
  "walls": {
    "yard-wall": {
      "path": [[14, 0], [16, 40], [-14, 38], [-14, 0]],
      "construction": "masonry.rubble",
      "thickness": 0.6,
      "top": 2.8
    }
  },
  "fixtures": {
    "yard-well": { "kind": "well", "position": [8, 5], "diameter": 1.6, "height": 0.9 }
  }
}
```

## Buildings and wings

A building has a frame, levels and features of its own.

- `origin` (required): the position of the building's origin in the plot's frame.
- `rotation`: the rotation of the building's frame in the plot's. The default is 0.
- `datum`: the height of the building's zero above the plot's. The default is 0.
- `facing`: the direction the building faces, in its own frame. The default is 270, which is −y.
- `defaults`: see [Defaults](#defaults).
- `levels`, `divisions`, `spaces`, `walls`, `masses`, `openings`, `courses`, `supports`, `roofs`, `shafts`, `stairs`, `fixtures`: the building's features, each an object keyed by identifier.
- `wings`: the building's wings, keyed by identifier.

A wing is a division of a building with axes and levels of its own: a range built at an angle to the rest, or a tower whose stages are unrelated to the storeys beside it. A wing has `origin` and `rotation`, which place its frame in the building's, `defaults`, and the same feature members as a building. It has no wings and no datum.

A building can be built, exported or placed without the rest of the precinct, with its wings. What describes it then comes from the file:

- Its identifier is its key in `buildings`.
- Its origin is its `origin` at its `datum`, and its facing is its `facing` turned by its `rotation`, both in plot coordinates.
- Its footprint is the area in plan covered by its walls, its masses and its roofed spaces. Its height is the highest point of its walls, masses and roofs above its datum.
- Its entrances are the openings that it or its wings hold with `"entrance": true`. An entrance leads outward through its front, the side its `face` names.
- A wall it shares with another building is built whole, as the entries that stand on it state.

```json
{
  "origin": [0, 12],
  "rotation": [24, 7],
  "datum": 0.4,
  "levels": { "ground": 0, "first": 3.4, "eaves": 6.6 },
  "wings": {
    "stair-tower": {
      "origin": [9.2, 0],
      "rotation": 45,
      "levels": { "tower-foot": 0, "tower-chamber": 7.2, "tower-leads": 11 }
    }
  }
}
```

## Levels

`levels` is an object keyed by level name. A level is a named height: either a number, or an object.

- `height` (required): the level's height.
- `as`: the identifier the level uses in precinct-wide views. It defaults to the level's key. References within a building file still use the key.
- `solid`: when `true`, the level is a podium. See [Masses](#masses).
- `from`: the height a solid level's masonry starts from.
- `construction`: the construction kind of a solid level's masonry.
- `name`: a name for display.

A level is not a storey, and nothing requires a space to stand on one. A building's levels belong to the whole building. A wing's levels belong to the wing, and its features name them or the building's.

```json
{ "ground": 0, "first": 3.4, "podium": { "height": 2.4, "solid": true, "construction": "masonry.ashlar" } }
```

## Spaces

A space is a volume a person can stand in: a room, a nave, a passage, a porch, a walk, a yard.

- `level` (required): the level the space belongs to.
- `floor`: the height of the floor. The default is the level's height. A space whose floor is at no named level states `floor`.
- `outline` (required): the space's outline, on the centrelines of its walls.
- `edges`: what stands on each edge. See [Edges](#edges).
- `ceiling` (required): what closes the space above. See [Ceilings and vaults](#ceilings-and-vaults).
- `surface`: the surface kind of the floor.
- `areas`: parts of the floor with a height or a surface of their own, keyed by identifier.
- `inWall`: when `true`, the space may overlap walls. See [Spaces within walls](#spaces-within-walls).

A space belongs to one level. It is also found from every other level of its building or wing whose height lies above its floor and below its top, so a nave is found from the gallery level and a stair turret from every storey it passes.

### Edges

`edges` is a list with one entry for each edge of the outline, in order, or a single entry that applies to every edge. An entry is one of:

- `null`: this space states nothing about the edge.
- `"open"`: nothing stands on the edge, or the masonry the space is cut from bounds it.
- a wall: the identifier of a wall type, or an object with these members:
    - `wall` (required): a wall type.
    - `base`: the height the wall starts from.
    - `top`: the height the wall stops at.
    - `bands`: changes of construction at stated heights. See [Height](#height).
    - `party`: when `true`, the wall is a party wall: its far face is built against something outside the file, such as a neighbour or a town wall. The builder makes the far face as a part of its own, so that a program showing the building beside its neighbour can leave it out. No space of the file lies on the far side. An entry that names a wall type with `party` is a party wall, and states no `party` of its own.
- an arcade or colonnade: `{ "arcade": { ... } }`. See [Arcades and colonnades](#arcades-and-colonnades).

When `edges` is absent, every entry is `null`. How entries become walls is described under [Walls](#walls).

An open edge between two floors at different heights has a riser, which the builder makes.

### Ceilings and vaults

`ceiling` is one of:

- `"none"`: the space is open to the sky.
- `"roof"`: the space is open to the roofs over it. Every point of its outline lies under a roof.
- an object with a ceiling kind:
    - `kind` (required): `flat`, `barrel`, `groin`, `rib`, `half-dome` or `dome`.
    - `top` (required): the height of the ceiling's highest point.
    - `springing`: the height the vault springs from. Required for every kind but `flat`.
    - `axis`: for `barrel`, the direction of the vault's axis. The default is the direction of the outline's longest straight edge.
    - `division`: a bay division. The vault is made in compartments, one to a bay, over the bays the space covers. Along the division's axis the space begins and ends on division lines. A compartment is made over whatever part of the space lies in its bay, whatever its shape, as over the canted end of an apse.
    - `span`: with `division`, the number of bays each compartment covers, counted from the lowest-numbered bay the space covers. It divides the number of bays covered. The default is 1.
    - `oculus`: for `dome`, the diameter of an opening at its crown.

A space with any ceiling but `"none"` is roofed.

The builder makes a flat ceiling at `top`. For clearance and for cutting, a vault takes up the whole of the space's clear interior from `springing` to `top`. The builder cuts that volume from any mass or floor slab, and the kind makes the vault's underside and closes the volume above it, including the face over an open edge.

An `oculus` runs straight up from the crown, as a round hole of its diameter, through the slab, mass and roof above it to the open air. No space lies over it.

No roof's surface passes between a space's floor and its ceiling's `top` within the space's outline. Between a ceiling and a roof with no floor between them, nothing is built.

### Floor areas

A floor area is a part of a space's floor with a height or a surface of its own: a dais, a chancel step, a tier of seats, a sunk pool, a path across a yard.

- `outline` (required): the area's outline, within the space's.
- `rise` (required): the area's height above the space's floor. A negative rise sinks it, and a rise of 0 leaves it level with the floor.
- `surface`: its surface kind.

The builder makes the faces round an area. Areas of one space do not overlap, except that one may lie wholly within another.

```json
{
  "level": "ground",
  "floor": { "level": "ground", "offset": 0.3 },
  "outline": { "points": [[18.4, 0], [25.2, 0], [25.2, 6.6, 3.3], [18.4, 6.6]] },
  "edges": ["rubble", "rubble", "rubble", null],
  "ceiling": { "kind": "rib", "springing": 8.2, "top": 11.4 },
  "surface": "stone.flags",
  "areas": {
    "altar-step": { "outline": { "rect": [22.4, 2, 2, 2.6] }, "rise": 0.15 }
  }
}
```

### Floors

Under the floor of every space of a building is a floor slab, which the builder makes. Its top is the floor. At each point of the space's outline, its underside is the `top` of the ceiling kind of the space beneath, or the top of the mass beneath. Where neither lies beneath, as over the street or over a space open to its roof, the slab is `defaults.floor` thick, and its underside is no lower than any roof beneath it. A jettied storey's slab therefore takes its underside from the room below over part of its outline and from the default over the rest. A slab that reaches below the ground rests in it.

### Extent and overlap

At each point of its outline, a space's extent runs from its floor to its top there. Its top is:

- for a ceiling kind, the ceiling's `top`;
- for `"roof"`, the surface of the roof over it at that point, as the file fixes it under [Roofs](#roofs): the highest of the roofs that lie above its floor there and below the next floor above;
- for `"none"`, without limit.

Two spaces overlap when, at some point inside both outlines, their extents share a height range. Outlines that only touch along an edge or at a point have no such point, and extents that only meet at one height share no range. No two spaces overlap. A room over a cellar and a gallery over an aisle do not overlap, and neither does an upper room beside the high end of a sloping roof.

A space's clear interior is its outline less half the thickness of whatever stands on each edge, through its extent. A clear interior does not overlap the body of a derived wall or the fill of a junction. A free-standing wall may stand inside a space, as a screen does.

### Spaces within walls

A newel stair, a wall passage or a chamber in a wall is a space with `"inWall": true`. Its clear interior may overlap walls, and is cut out of every wall it overlaps. It is tested for overlap against the clear interiors of other spaces and not their outlines, so a passage may lie in the wall between two rooms.

A space of any kind may overlap a subtractive [mass](#masses), and is cut out of it.

Where masonry bounds such a space, its edges are `"open"`: the wall or mass it is cut from stands round it, and the edge adds no wall of its own. An edge that stands clear of the masonry states a wall in the usual way.

A `circle` outline is one edge, which is open or walled as a whole. The turret round a circular stair that stands partly clear of a wall is a mass, and the stair's edge is `"open"`.

An opening may be placed on an open edge where masonry stands against the edge over the whole of the hole. The edge is the opening's `inside` face. A hole is cut outward, square to the edge, to where the masonry ends: at the clear interior of another space or at the open air. That is its other face, and the distance between the two is the wall's thickness there. A recess is cut to its `depth`, which is less than that distance.

```json
{
  "level": "ground",
  "outline": { "circle": [0.3, 6.9, 1.0] },
  "edges": "open",
  "ceiling": { "kind": "dome", "springing": 14.2, "top": 15.2 },
  "inWall": true
}
```

## Walls

A wall is derived from the edges of spaces, or written as a free-standing wall along a path. Either way it has one centreline, one thickness and two faces.

### Stretches

The centrelines of a file are the edges of every space and the paths of every free-standing wall, whichever building or wing holds them. They are cut at every point where one begins, ends or turns, where two meet or cross, where two begin or cease to coincide, and where one crosses an edge of a roof's outline. Each resulting length is a stretch. Along one stretch, the same spaces have an edge on it.

Two centrelines that do not coincide keep far enough apart, except where they meet or cross, that the bodies of their walls do not overlap.

A space with an edge on a stretch governs the stretch from the underside of its own floor slab up to the lowest of these that lies above its floor:

- the underside of the slab of the next space with an edge on the stretch on the same side;
- the underside of the slab of a space whose outline contains the stretch with no edge on it, as an attic's does over a partition and a jettied storey's over the wall below;
- the highest surface, above the stretch, of the roofs whose outline contains the stretch, or has an edge on it and lies on the space's side of it.

Where none of these lies above it, the space governs without limit.

At each height, what stands on a stretch comes from the entries of the spaces that govern it there, one on each side at most:

* An `"open"` entry of a space that is not roofed counts as `null` where the space on the other side is roofed. A yard may therefore write `"open"` on the edge it shares with a house, and the house's wall stands.
* If one states an entry, that entry stands.
* If both state entries, the two are the same once resolved: the same kind of entry, thickness, base and top in plot coordinates, and the same arcade where applicable. Their constructions agree throughout the heights they share, with changes compared in plot coordinates. Neither is a party wall. A tall space beside two storeys can leave its entry `null` and let each storey state its own.
* If neither states an entry, the stretch is a wall of the `partition` default where both are roofed, a wall of the `wall` default where one is, and open otherwise. The defaults are those of the governing space, or of the one whose identifier sorts first where two govern.

A point added to an outline along a straight edge divides the edge in two, so each part can state its own entry.

One edge may run over several stretches, and another space's entry may stand on some of them. The edge's wall then has one thickness for part of its length and another for the rest, as where a tower's thicker wall takes up part of the side of a choir. The wall's face steps where its thickness changes.

### Height

A wall stands on a stretch through the heights a space governs, wherever the entry that stands there is a wall or an arcade. It is solid except where an opening or an arcade pierces it. Where no space governs, as above a storey that runs across the stretch, no wall stands.

An entry's `base` and `top` replace the foot and the top of the wall within the heights its space governs. A wall that stops short of the ceiling is a screen or a low wall. Where a space governs without limit, as round an open deck or a yard, its wall states `top`, and a wall with no top is a consistency error.

A wall whose foot is above the ground, such as the front of a jettied storey, has nothing beneath it. A wall follows its roof: under an eaves it stops at the eaves, under a gable or the end of a lean-to it rises with the slope, and beside a lower roof it stands above that roof. No gable or wall head is written in the file.

A wall entry can give `bands`, a list of changes of construction. Each has `from`, a height in the frame that holds the entry, and `construction`, a construction kind. The heights increase strictly.

At any height the wall takes the construction of the last band whose `from` is at or below that height, or the wall type's construction where there is none. A plan takes the construction at the height of its section.

Each change lies strictly above the foot and below the top of the wall somewhere along the edge. The builder cuts each band to the wall's foot and top wherever they run, so a band under the slopes of a gable can fill the triangle above the eaves. An entry lists each change once, however many stretches its edge runs over.

The construction changes through the wall's full thickness, on both faces. The change makes no face within the wall. The wall keeps its thickness, centreline, identifier and `party` through every band. An opening can cross any number of changes. It remains one hole, and the builder places its filling, if any, once. A wall of construction `railing` takes no bands, and a band cannot name `railing`.

```json
{
  "wall": { "construction": "masonry.rubble", "thickness": 0.3 },
  "bands": [
    { "from": { "level": "ground", "offset": 0.45 }, "construction": "timber-frame" }
  ]
}
```

### Thickness and junctions

A wall's body is a strip of its thickness, centred on the stretch. The clear floor of a room is its outline less half the thickness of each wall.

Where stretches meet at a point, the walls join by one rule:

* Each wall's body runs to the point.
* Taking the stretches in order round the point, the gap between one wall's face and the next wall's facing face is filled out to where the two faces cross. On a curved wall, the face is continued along its tangent at the point.
* Where the two faces are parallel, as when walls of different thickness run on in one line, nothing is filled, and the change of thickness is a step in each face, along the thicker wall's square end. Walls that leave the point in opposite directions run on in one line when their square ends lie within 1 mm of each other, as those of two arcs of one circle do.
* Where the faces either side of a gap close and cross ahead of both walls' square ends, the walls are mitred: each runs to the divider from the point to where the faces cross, and a wall whose square end reaches past that line is cut back to it.
* Where they cross behind one wall's square end, that wall runs back along its face continued behind it, taking in the ground between the faces as far as the crossing. That ground is the gap's fill, cut off like any other, and reaches no further than the end of the other wall's run.
* A fill is cut off square to the line through the faces' crossing that bisects its corner, where that line is twice the greater thickness from the point, or, where that line comes no nearer the point than that, at the point.
* Where faces that close cross ahead of both walls' square ends but beyond the end of either wall's run, the walls overlap other than at the junction; the divider ends where the other face crosses that wall's square end.
* A straight wall's run continues through each point where a straight stretch carries it on in the same direction with a wall of the same thickness, whatever its construction, that stands at least as low and as high there. The end of a wall is the end of its run.
* The fill is as high as the lower of its two walls. At each height it belongs to the thicker wall and takes its construction. Between equal thicknesses it belongs to the wall whose full construction name sorts first, and between equal constructions to the wall whose identifier sorts first.

The rule is the same for a corner, a change of thickness, a wall that ends against the side of another, and any number of walls at one point, and it applies to free-standing walls as to derived ones. It is applied at each height to the walls that stand there.

### Free-standing walls

A free-standing wall is authored, in `walls`: a precinct or churchyard wall, a curtain wall, a screen across a room, a railing.

- `path` (required): the wall's centreline, as a path.
- `closed`: when `true`, the last point is joined to the first.
- `type`, or `construction` and `thickness` (required): the wall's type.
- `base`: the height of the wall's foot. The default is the ground, or the floor of the space the path starts in.
- `top`: the height of the wall's top.
- `bands`: changes of construction, as for a wall entry. Each change lies strictly above the foot and below the top of the wall somewhere along the path.
- `walk`: when `true`, the top of the wall is a walkway.
- `parapet`: a parapet on the wall's top, with `kind`, `height`, `side`, which is `left`, `right` or `both`, and `thickness`, which defaults to 0.3 m. `side` is required. The parapet stands flush with the face its `side` names.

`base` and `top` are each one height, or a pair `[start, end]` for a wall whose foot or top slopes evenly from one end of the path to the other.

Where a free-standing wall runs along a stretch, it is that stretch's wall, and the entries of the spaces beside it are `null` or `"open"`. A free-standing wall under a roof needs no `top`, and rises to the roof as a derived wall does.

A path that ends within the body of another wall, or on its face, joins that wall as if it ran on to the wall's centreline.

The construction `railing` makes a barrier that can be seen through. No hole is cut in it, and an opening placed on it is a gap that its filling closes.

```json
{
  "path": [[-20, 0], [-4, 0], [-4, -6, -1.5], [4, -6], [4, 0], [20, 0]],
  "type": "curtain",
  "base": 0,
  "top": [9, 10.5],
  "walk": true,
  "parapet": { "kind": "parapet.crenellated", "height": 1.8, "side": "right" }
}
```

## Arcades and colonnades

An arcade or colonnade is an edge on which a row of supports carries arches or a beam, with or without a wall above.

- `kind` (required): `arcade`, for arches, or `colonnade`, for a beam.
- `division` or `pattern` (required): where the supports stand. `division` names a [bay division](#bay-divisions). `pattern` is a division written in place, measured along the edge from its start to its end.
- `support` (required): the support that stands on each division line within the edge: a `column` with `diameter`, or a `pier` with `width` and `depth`. `width` is measured along the edge and `depth` across it.
- `respond`: a `pilaster` with `width` and `projection`, which stands against the wall at an end of the edge where a wall meets it. Without it, the end opening runs to that wall's face. It has no place at a [free end](#free-ends), where no wall as high as the openings meets the edge.
- `sill`: the height the openings start from. The default is the floor of the space that states the arcade. A sill above the floor leaves a dwarf wall.
- `height` (required): the height of the widest opening, from `sill` to the crown of its head.
- `head`, `rise`: the shape of each opening's head, as for an [opening](#the-hole). The default is `round` for an arcade and `flat` for a colonnade.
- `wall`: the type of the wall that stands on the arcade. Without it nothing stands on the arcade, which carries the roof or floor above directly.

Each bay holds an opening with no filling. It spans between the faces of the two things that bound it: a support, a respond, or the face of a wall or another arcade at the end of the edge. Where that wall or arcade meets the edge at a slant, the opening stops where both faces of this arcade are clear of it. Where what stands there is behind only part of the arcade's thickness, as where a thinner wall runs on from its end, a short length of the arcade's wall comes between that wall's face and the opening, so that the whole of the arch rests on masonry. It is half as long as a support is wide, and a respond stands against it. Every opening has a span greater than zero.

All the openings spring from one height, the springing of the widest. A narrower opening has a head of the same shape with its rise in proportion to its span, so its crown is lower. The supports and responds are kinds, which the look makes from `sill` to that springing.

The builder cuts the openings, and makes the wall above them as it makes any wall, up to the wall's top. An opening may be placed on an arcade's edge where it lies wholly in that wall. The thickness of the arcade is the thickness of `wall`, or without it the support's `depth` or `diameter`.

Each end of an arcade's edge lies on a division line.

```json
{
  "arcade": {
    "kind": "arcade",
    "division": "nave-bays",
    "support": { "kind": "column", "diameter": 0.7 },
    "respond": { "kind": "pilaster.respond", "width": 0.7, "projection": 0.35 },
    "height": 6.2,
    "head": "pointed",
    "wall": "ashlar"
  }
}
```

Written on the nave's edge, this is the arcade between a nave and its aisle. The aisle leaves the shared edge `null`. Above the aisle's roof the same entry makes the clerestory wall, which stands on the arches and has no wall beneath it. The clerestory windows are openings on this edge.

### Free ends

At an end of the edge where no wall as high as the openings meets it, a `support` stands on the end line, as at the corner of a colonnade. Arcades that meet there share one support, the largest of theirs. Where piers of different sizes meet in line or at a square corner, the shared pier is as large in each direction as the larger of them.

A pier's sides must not lie in the face of a wall. A pier stands alone, like those between the bays, where nothing else meets the end and at a square corner between two arcades of one space that are alike in height and in the thickness of their walls. Anywhere else, such as beside a lower wall or at a corner that is not square, a short length of the arcade's wall runs from the end line to the opening. The pier stands round it where the pier is thicker than the arcade's wall, and has neither the same thickness as another wall there nor the same height. Otherwise that length of wall takes the pier's place.

## Bay divisions

A bay division divides a length into bays. It is declared once, in `divisions`, and used by every edge, placement and vault that follows it.

- `from`, `to` (required): the two ends of the division's axis, as plan positions.
- `pattern` (required): the bays, in order from `from` to `to`.

Each entry of `pattern` is one of:

- a number: one bay of that length;
- `{ "count": n, "length": l }`: _n_ bays of length _l_ each;
- `{ "count": n }`: _n_ equal bays that share whatever length the other entries leave.

Without an entry that shares, the lengths add up to the length of the axis. With more than one, every shared bay is the same length. Every bay is longer than zero. A `count` is at most 500.

A division of _n_ bays has _n_ + 1 division lines. Bays are numbered from 0 at `from`, and lines likewise, so bay _i_ lies between line _i_ and line _i_ + 1. A division line runs square to the axis, without limit, so a division on a nave's axis also divides the aisle walls, the clerestory and the vault. Piers and buttresses stand on lines, and windows and vault compartments fill bays.

```json
{
  "nave-bays": { "from": [0, 0], "to": [18.4, 0], "pattern": [{ "count": 4 }] },
  "walk-bays": { "from": [0, 0], "to": [20, 0], "pattern": [3.4, { "count": 4, "length": 3.3 }, 3.4] }
}
```

### Positions along an edge

An opening, an attached support, a wall-mounted fixture and a dormer are each placed on an edge: of a space, of a free-standing wall's path, or of a roof's outline. `on` names the space or wall, and `edge` is the edge's number. The position along the edge is given in exactly one of these ways:

- `at`: the distance from the start of the edge to the centre of the thing, along the centreline. On an arc it is measured along the arc.
- `bay`: a bay's number, for the centre of that bay, or `[first, last]`, for one thing centred on a run of bays.
- `bays`: `[first, last]`, for one copy of the thing in each bay of the run.
- `line`: a division line's number. For supports and fixtures only.
- `lines`: `[first, last]`, for one copy on each line of the run. For supports and fixtures only.
- `vertex`: `true`, for the point the edge starts at. The thing stands on the corner and faces along the line that bisects it. For attached supports only.

`division` names the division that `bay`, `bays`, `line` and `lines` count in. Without it, they count in the division of the edge's own arcade. In a run `[first, last]`, `first` is no greater than `last`.

A named division is used only on a straight edge, and each division line that a position uses crosses that edge once. The centre of a bay on an edge is where the line midway between its two division lines crosses the edge. On a curved edge, a position counts in the pattern of the edge's own arcade, or is given by `at`.

`offset` moves the thing along the edge from the position given, towards the edge's end.

Each copy made by `bays` or `lines` is a feature of its own. Its identifier is the written identifier, a hyphen, and the number of its bay or line: `aisle-window-0`, `aisle-window-1`.

## Openings

An opening is one hole through one wall, or part-way into it. It belongs to its wall and to no space or level. Openings are in `openings`.

### The hole

The hole is the file's. It is the same whatever fills it.

- `width` (required): the hole's width.
- `height` (required): the hole's height, from its sill to the crown of its head.
- `head`: the shape of the head. The default is `flat`.
    - `flat`: a rectangle.
    - `round`: a semicircle on the jambs. Its rise is half the width.
    - `segmental`: one arc of less than a semicircle, of the stated `rise`.
    - `pointed`: two arcs that meet at a point, each centred on the springing line. `rise` is the height of the point above the springing. The default is 0.866 of the width, which makes each arc's radius equal to the width.
    - `circle`: the whole hole is a circle. `width` and `height` are both its diameter.
- `rise`: the height of the head, from its springing to its crown. At each face of a splayed opening, the rise scales in proportion to the width. The arch must fit above that face's sill. Where the rise exceeds the available height by at most 1 mm, the arch springs from the sill and keeps its crown at the specified height.
- `front`, `back`: the size of the hole at its front face and at its back face, where either differs from the size above. Each has `width`, `height` and `drop`, the distance its sill lies below the hole's sill, which defaults to 0. It is centred on the hole and has a head of the same shape. With either, `width` and `height` are the size at the filling, and the builder cuts the wall evenly from the filling to each face: a splayed window has a larger `back`, and a portal in stepped orders a larger `front`. With neither, the hole is the same size through the wall, and any splay or orders are part of the kind, made within the hole.
- `inset`: the distance from the front face to the filling's reference plane. The filling closes the hole at this plane and may extend in depth within the hole. The default is 0 with a `back` alone, the wall's thickness with a `front` alone, and half the thickness otherwise. It is greater than 0 with a `front`, and less than the wall's thickness with a `back`.
- `depth`: the depth of a recess. With `depth`, the opening is a recess cut into one face, and does not pass through the wall. A recess is the same size through its depth, and takes no `front`, `back` or `inset`.
- `kind`: the filling. Without `kind` the hole is empty: an open arch, a doorway with no door, a plain niche.
- `leaves`, `wicket`, `lights`: dimensions of the filling. See [Opening kinds](#opening-kinds).

An opening type holds these properties. An opening either names a `type` or states them itself.

### Placing an opening

- `on`, `edge` and a position (required): see [Positions along an edge](#positions-along-an-edge). An opening is placed by `at`, `bay` or `bays`.
- `type`: an opening type.
- `sill`: the height of the bottom of the hole. The default is the floor of the space named by `on`, or the foot of the free-standing wall.
- `face`: the side the opening's front is on. The default is `outside`, or `right` on a path. A recess is cut into this face.
- `entrance`: when `true`, the opening is an entrance to the building that holds it, or to the precinct if the plot holds it. An entrance is not a recess, and its `face` names the outward side. For a building's entrance, the inward side is a space of that building and the outward side is not.
- `lock`: when `true`, the filling has a lock. A plan that cuts the filling marks it with a padlock at the centre of the filling line. The builder ignores it.

`sill` is one height in the building, so an opening that is at floor level in one room and high in the wall of the next is written once.

The whole of what an opening cuts, from face to face or to its depth, lies within one edge and within the wall on it. It is clear of the wall's ends, of every roof and floor that meets the wall, and of what every other opening cuts, from either face. On an arcade's edge it lies in the wall above the heads, clear of them. On an open edge it is placed only where [masonry stands against the edge](#spaces-within-walls).

A hole may reach the top of a free-standing wall. It is then open above, as a gate in a yard wall is.

A hole in a curved wall is cut square to the chord of the arc at the hole's centre: the chord between the two points of the arc either side of the centre, each half the hole's `width` from it, measured along the chord. The filling is flat, and without `front` or `back` the jambs are parallel. The jambs meet both faces of the wall. The back of a recess is flat as well, and lies `depth` behind the farthest point of the face across the hole, or as far behind it as the wall has room for. Where the facets that a very thin wall is drawn with leave no room for a flat back, the back follows them.

```json
{
  "west-door": {
    "on": "nave",
    "edge": 3,
    "at": 3.3,
    "width": 2.0,
    "height": 3.6,
    "head": "pointed",
    "front": { "width": 3.2, "height": 4.4 },
    "kind": "door.plank",
    "leaves": 2,
    "entrance": true,
    "lock": true
  },
  "aisle-window": {
    "on": "south-aisle",
    "edge": 0,
    "division": "nave-bays",
    "bays": [0, 3],
    "type": "lancet",
    "sill": { "level": "ground", "offset": 2.2 }
  },
  "chancel-arch": { "on": "nave", "edge": 1, "at": 3.3, "width": 4.2, "height": 8.5, "head": "pointed" },
  "piscina": {
    "on": "chancel",
    "edge": 0,
    "at": 4.1,
    "width": 0.5,
    "height": 0.7,
    "head": "pointed",
    "depth": 0.35,
    "face": "inside",
    "sill": { "level": "ground", "offset": 1.1 }
  }
}
```

### The two sides

What an opening joins is found from the file and is not written in it. On each side of the wall, at the centre of the hole, lies the clear interior of a space or the outside. A recess has one side. A bay of an arcade, and an open edge with no masonry against it, join the spaces either side of the stretch in the same way. An open edge that masonry stands against joins nothing.

The file does not say who may pass through an opening, or whether a way exists between two spaces.

## Courses

A course is a horizontal band on a wall at a stated height: a plinth, a string course, a cornice. Its position is the file's and its profile is the look's. Courses are in `courses`.

- `kind` (required): `plinth`, `string-course` or `cornice`.
- `on` (required): the space or free-standing wall whose walls carry the course.
- `edges`: the edges it runs along. The default is every edge.
- `face`: the face it is on. The default is `outside`, or `right` on a path.
- `height` (required): the height it runs at: the top of a plinth, and the underside of a string course or a cornice.

```json
{ "kind": "string-course", "on": "tower-foot-room", "height": { "level": "tower-chamber", "offset": -0.2 } }
```

## Masses

A mass is solid masonry that is too thick to be a wall: a podium, the body of a keep, a bridge's pier or abutment, the square of masonry round a circular room. It is an outline between two heights. Masses are in `masses`.

- `outline` (required): the mass's outline. Unlike a space's, it is the face of the masonry.
- `bottom`, `top` (required): the heights it stands between.
- `mode`: `"subtractive"` (the default) or `"additive"`.
- `construction`: the construction kind of its faces. The default is `masonry`.

A space that overlaps a subtractive mass is cut out of it, with its floor, its ceiling or vault, and any openings on its edges. An additive mass stands in the spaces it overlaps, as with a chimney breast or a freestanding pier. Their floors, ceilings and wall faces end at the mass. Openings are cut through masses of either mode.

A mass may overlap the body of a wall. The two are joined as one solid, and no face is made where one lies within the other. An opening in the wall there is cut on through the mass, square to the edge, to where the masonry ends, as [on an open edge](#spaces-within-walls). The distance between the two faces it reaches is the wall's thickness at the opening. The builder requires one parallel masonry face at each end of the cut across the width and height of the opening.

A mass can stand in the bays of an arcade, where its faces show in the openings. A subtractive mass gives way instead to the bays on the edges of a space cut from it.

Where a mass rises through a roof, the roof covering stops at the mass's faces and flashes the joint. The upstand ends at or below the top of the masonry.

A level with `"solid": true` is a podium. Under every space that belongs to the level, the builder makes a subtractive mass from the level's `from`, or from the ground without it, up to the space's floor. The mass's outline is the space's, grown by half the thickness of whatever stands on each edge. A space on a lower level that lies inside the podium is cut from it.

A bridge is a building made of masses and spaces: a mass for its body, from the river bed to the deck; a space under each arch, cut from the body, with a `barrel` vault and open ends; a mass for each pier and cutwater; and a space with no ceiling for the deck, with low walls on its edges for parapets.

```json
{
  "keep-body": {
    "outline": { "rect": [0, 0, 18, 18] },
    "bottom": 0,
    "top": 21,
    "construction": "masonry.ashlar"
  }
}
```

## Roofs

A roof is a feature of its own over an outline, separate from the ceilings of the spaces under it. One roof may cover several spaces, and a space may lie under several roofs. Roofs are in `roofs`.

- `kind` (required): `pitched`, `flat`, `pyramid`, `cone`, `spire` or `dome`.
- `over` or `outline` (required): the roof's outline. `over` names a space or a mass, whose outline the roof takes. Like a space's, the outline runs on wall centrelines, except over a mass, where it is the face of the masonry.
- `eaves` (required): the height of the roof's surface along its outline.
- `slopes`: for `pitched`, one entry for each edge of the outline: a pitch in degrees, `null` for an edge with no slope, or `{ "pitch": 45, "eaves": 5.2 }` for a slope that starts from a height of its own. Only a straight edge slopes, and at least one does. The outline of a pitched roof is convex, so a range that turns a corner has a roof on each arm.
- `abutments`: the zero-based numbers of edges that meet higher walls. Each marked edge runs along a straight wall's centreline or its roof-facing face. Adjacent unmarked edges can continue on the same line. The builder finds a continuous, coplanar face along the exposed joint, which may span several wall stretches and bands. At a roof corner, a solid wall under the adjacent roof edge can close the end of the joint. An opening through the backing face interrupts the run if it intersects the cut. The roof has a convex, straight-edged outline and a surface made of planes. A sloping edge can also be an abutment, including on a hipped roof.
- `rise`: for `pyramid`, `cone`, `spire` and `dome`, the height of the apex above `eaves`.
- `apex`: for `pyramid`, `cone` and `spire`, the plan position of the apex. The default is the centroid of the outline's area.
- `oculus`: for `dome`, the diameter of an opening at its crown.
- `overhang`: how far the roof extends beyond its outline at a sloping edge. The default is 0.
- `walkable`: when `true`, the roof is a floor in the open, such as the leads of a tower.
- `parapet`: a parapet round the roof, with `kind`, `height`, `thickness`, which defaults to 0.3 m, and `edges`, the edges it stands on, which default to every edge. The parapet stands flush with the outer face of the wall under the edge, or with the outline where no wall stands under it.
- `dormers`: the roof's dormers, keyed by identifier.

The roof's surface is fixed by the file, so that walls can rise to it:

- `pitched`: each sloping edge gives a plane that passes through the edge at the eaves height and rises inward at its pitch. The surface at any point is the lowest of those planes. Two opposite slopes on a rectangle make a gabled roof with a ridge, one slope makes a lean-to, a slope on every edge makes a hipped roof, and slopes on the sides of a polygonal apse make its half-pyramid.
- `flat`: a level surface at `eaves`.
- `pyramid`, `spire`: a plane from each edge to the apex.
- `cone`, `spire` on a circle: straight lines from the outline to the apex.
- `dome`: part of a sphere through the outline, which is a circle, rising by `rise`.

These surfaces are whole, and the tops of walls and of spaces are found from them as they are. The builder then cuts them:

- Where two roofs overlap in plan with no floor between their surfaces, the higher surface is the roof and the lower is cut away under it. This gives the valley where two ridges cross and the end of a ridge closed by an apse roof. Where a floor lies between the two, both stand.
- At each stated abutment, a roof is cut off at the face of the higher wall, as a lean-to is against a higher wall. The cut follows the intersection of the roof's planes and the wall face. The covering ends at the cut, and the roof kind flashes the joint between the faces of any side walls that close its ends. The slopes keep their stated pitches and eaves heights.

The kind's covering lies above the surface and the timbers of an open roof below it. Neither moves the surface.

A dormer is a kind placed on a slope:

- `kind` (required): `dormer`.
- `edge` and a position (required): the sloping edge it stands above, and its place along that edge.
- `sill` (required): the height of the foot of its front.
- `width`, `height` (required): the size of its front.

```json
{
  "nave-roof": {
    "kind": "pitched.tile",
    "outline": { "rect": [0, 0, 25.2, 6.6] },
    "eaves": 12.6,
    "slopes": [52, null, 52, null],
    "overhang": 0.3
  },
  "south-aisle-roof": { "kind": "pitched.tile", "over": "south-aisle", "eaves": 5.2, "slopes": [30, null, null, null] },
  "turret-cap": { "kind": "cone.stone", "over": "west-turret", "eaves": 15.4, "rise": 1.8 },
  "tower-leads": {
    "kind": "flat.lead",
    "over": "tower-chamber-room",
    "eaves": "tower-leads",
    "walkable": true,
    "parapet": { "kind": "parapet.crenellated", "height": 1.6 }
  }
}
```

## Shafts

A shaft is an opening through floors: a stairwell, a hatch, a smoke hole. It is one feature however many floors it passes. Shafts are in `shafts`.

- `outline` (required): the shaft's outline.
- `from`, `to` (required): the heights it runs between.
- `kind`: a filling at its top: `hatch` or `grille`.
- `barrier`: what guards the shaft's edge, with `construction`, a construction kind; `height`; and `thickness`, which defaults to 0.1 m.

The builder cuts the shaft from every floor whose height is above `from` and no higher than `to`, with its slab and the flat ceiling under it. It cuts a roof or the ground likewise, by the height of the surface. The floor at `from` is left whole, so a shaft from a cellar's floor to the ground floor opens the ground floor only. A shaft does not pass through a vault.

A barrier is made at every floor the shaft cuts. A floor here is what it is for a [stair](#stairs), so the ground and a walkable roof are included. The barrier runs along each part of the shaft's outline that the floor meets, clear of the face of every wall, and that no stair arrives at. For a barrier, a newel arrives at its lowest and highest heights only over the half of its exit that has treads, since its treads start or end at the middle of the exit, with the open shaft beyond. It stands on the floor, beside the shaft, with one face on the outline, and rises by `height`. Where two lengths of it meet at a corner they join as walls do. A barrier is not a wall: it makes no stretch, and no opening is placed on it.

```json
{
  "cellar-hatch": { "outline": { "rect": [1.2, 1.2, 1, 1.4] }, "from": "cellar", "to": "ground", "kind": "hatch" },
  "stairwell": {
    "outline": { "rect": [0.3, 1, 0.9, 3] },
    "from": "ground",
    "to": "first",
    "barrier": { "construction": "railing", "height": 0.9 }
  }
}
```

## Stairs

A stair is a kind that connects heights. Stairs are in `stairs`.

- `kind` (required): `flight`, `newel` or `ladder`.
- `serves` (required): the heights the stair arrives at, lowest first.
- `in`: the space the stair's foot stands in. A stair in the open has none.

A `flight` runs along a path:

- `path` (required): the centreline of the stair, from its foot to its head. Each segment is a flight, and each turn a level landing.
- `width` (required): the stair's width.

A flight serves two heights. It climbs evenly along the length of its path, from the first height at the start to the second at the end, and the landing at a turn is at the height reached there. A landing is the square of the stair's width centred on the turn. Its footprint is its path at its width, with its landings, and its bounds are its footprint between the two heights.

A `ladder` is written as a flight is, on a path of one segment from its foot to its head, with its `width`.

A `newel` winds round a centre:

- `position` (required): the centre.
- `diameter` (required): the stair's diameter.
- `clockwise`: when `true`, the stair turns clockwise as it climbs, seen from above. The default is `false`.
- `exits` (required): for each height in `serves`, in the same order, the direction from the centre to the middle of the stair's exit at that height.

A newel serves two or more heights, and winds from each exit to the next. Its footprint is a circle of its diameter, and its bounds are that circle from the lowest height to the highest. Its exit at a height is the part of its rim within 30 degrees either side of the direction given.

Between two exits a newel turns, in its direction, through the angle from the first exit's direction to the second's, or through a whole turn where the two are the same, and through as many whole turns more as bring its climb in a whole turn nearest to 2.8 m. It climbs evenly from each exit to the next. It must climb at least 2.2 m in every whole turn, so that each tread has 2.0 m of headroom, the least that England's Approved Document K allows over a stair, under the stair above it, which a kind makes no more than 0.2 m thick; it makes no whole turn more that would bring any whole turn's climb below that.

A stair arrives at floors. A floor here is the clear floor of a space, a floor area, a walkable roof, the top of a wall with a walk, or the ground. The edge of a floor includes an edge a shaft makes in it, so a flight that stands over another in one shaft arrives.

* A flight arrives when each end of its footprint, the line across its width at the end of its path, lies within or along the edge of a floor at the height served there, or against a wall at an opening whose sill is at that height.
* A newel arrives at a height when the whole of its exit there lies within or along the edge of a floor at that height, or the centre of the hole of an opening whose sill is at that height lies on the exit. The hole may be wider than the exit.
* Every floor above the stair's lowest height and no higher than its highest is open over the whole of the stair's footprint: either the floor does not reach there, as in a space of the stair's own that spans the floors, or a shaft removes it.

```json
{
  "forestair": { "kind": "flight", "path": [[2, -4.5], [2, -0.9]], "width": 1.2, "serves": ["ground", "first"] },
  "west-newel": {
    "kind": "newel",
    "in": "west-stair",
    "position": [0.3, 6.9],
    "diameter": 2.0,
    "clockwise": true,
    "exits": [90, 270, 270],
    "serves": ["ground", { "level": "ground", "offset": 9.4 }, 13.2]
  }
}
```

## Supports

A support is a kind that stands free or against a wall. Supports are in `supports`. The supports of an arcade are written with the arcade and not here.

A free-standing support is placed by a position:

- `kind` (required): `column` or `pier`.
- `position` (required): the centre of its footprint.
- `rotation`: for a pier, the direction of its width. The default is 0.
- `in`: the space that contains it.
- `base`: the height of its foot. The default is the floor at its position.

An attached support is placed on a wall's face:

- `kind` (required): `pilaster`, `corbel`, `buttress` or `flying-buttress`.
- `on`, `edge` and a position (required): see [Positions along an edge](#positions-along-an-edge).
- `face`: the face it stands against. The default is `outside`, or `right` on a path.
- `base`: the height of its foot. The default is the floor or the ground on the side of the face it stands against, at its position, or the foot of the wall where that is higher.

A support's bounds are its footprint from `base` up by its `height`.

```json
{
  "south-buttress": {
    "kind": "buttress",
    "on": "south-aisle",
    "edge": 0,
    "division": "nave-bays",
    "lines": [0, 4],
    "width": 0.8,
    "projection": 1.2,
    "height": 4.6
  },
  "apse-buttress": {
    "kind": "buttress",
    "on": "chancel",
    "edge": 2,
    "vertex": true,
    "width": 0.8,
    "projection": 1.2,
    "height": 9.5
  },
  "crypt-column": { "kind": "column.doric", "in": "crypt", "position": [21.8, 3.3], "diameter": 0.5, "height": 2.6 }
}
```

## Fixtures and furniture

A fixture is a kind placed in a space, on a wall or on a roof: an altar, a hearth, a bench, a bed, a lamp, a chimney stack. Furniture is fixed in the file and placed as any fixture is. Fixtures are in `fixtures`.

- `kind`, or `type` (required): a fixture kind with its dimensions, or a fixture type.
- `in`: the space that contains the fixture. A fixture of the plot that stands on open ground has none.
- `light`: whether the fixture is a source of light. The default depends on the kind.

A fixture is placed in one of three ways:

- By `position`, the centre of its footprint, with `rotation`, the direction its front faces, which defaults to 0. It stands on the floor at that position, or on the roof named by `roof`, unless `base` gives the height of its foot.
- By `on`, `edge` and a [position along the edge](#positions-along-an-edge), with `face` and `base`. It stands against the exposed face of the masonry there, or against the back of a recess in that face, with its front away from the wall. `base` defaults to the floor of the space named by `on`.
- By `path`, for a fixture that runs along a line: a channel, a gutter, a barrier. `base` gives the height of its foot.

A fixture's dimensions are `width`, across its front; `depth`, from front to back; and `height`. A round fixture has `diameter` in place of `width` and `depth`. A fixture on a path has `width` and `height`, and no `depth`; any other fixture with a `width` has a `depth`. Its bounds are that box or cylinder, standing on its foot. For a fixture standing on a named roof without an explicit `base`, `height` is measured from the roof at the centre of the footprint, and the bounds extend below that point where the roof slopes down beneath the footprint.

A fixture's footprint lies within the space that contains it, or within a recess of that space's walls. The footprint of a fixture on a roof lies within the roof's outline.

A light source gives its position to anything that works out the building's light. Its light comes from the centre of its bounds.

```json
{
  "high-altar": { "kind": "altar", "in": "chancel", "position": [23.4, 3.3], "width": 2.0, "depth": 1.0, "height": 1.0 },
  "aisle-bench": {
    "kind": "bench.stone",
    "in": "south-aisle",
    "on": "south-aisle",
    "edge": 0,
    "at": 9.2,
    "face": "inside",
    "width": 16,
    "depth": 0.45,
    "height": 0.45
  },
  "sanctuary-lamp": {
    "kind": "lamp.hanging",
    "in": "chancel",
    "position": [21.6, 3.3],
    "diameter": 0.3,
    "height": 0.4,
    "base": { "level": "ground", "offset": 2.6 }
  },
  "vestry-stack": { "type": "stack", "roof": "nave-roof", "position": [18.9, 0.5] },
  "garth-gutter": { "kind": "channel.gutter", "path": [[3, 3], [17, 3], [17, 17]], "width": 0.3, "height": 0.15 }
}
```

## The kinds

Each list gives the base names for one place in the file, with the dimensions each takes.

### Constructions

A construction is the kind of a wall or a mass. It takes no dimensions.

- `masonry`: stone, brick or concrete. Variants name the facing: `masonry.rubble`, `masonry.ashlar`.
- `timber-frame`: a frame with infilled panels.
- `timber`: boards, planks or logs.
- `earth`: cob, clay or turf.
- `railing`: an open barrier of bars or balusters.

### Surfaces

A surface is the kind of a floor or of the ground. It takes no dimensions.

- `earth`, `grass`, `gravel`, `stone`, `tile`, `timber`, `water`. Variants name the finish: `stone.cobbles`, `stone.flags`, `tile.mosaic`.

### Opening kinds

An opening kind fills a hole. It takes its size from the hole, and its bounds are the hole, from one face of the wall to the other, or to the depth of a recess.

- `door`: a door. `leaves` is 1 or 2, and defaults to 1. `wicket` is the `width` and `height` of a small door set in one leaf.
- `gate`: a gate of bars or open framing. `leaves` and `wicket` as for a door.
- `window`: a window. `lights` is the number of lights side by side under the head, at most 100, and defaults to 1. Variants name the filling: `window.glazed`, `window.shuttered`, `window.traceried`.
- `louvre`: fixed slats, as in a belfry opening.
- `grille`: fixed bars.
- `loop`: an arrow loop.
- `portcullis`: a portcullis.
- `drawbridge`: a bridge that closes the opening when raised. `length` is its length when lowered.
- `niche`: the lining of a recess.
- `fireplace`: the surround and hearth of a recess for a fire. The fire is a fixture.

### Arcade kinds

- `arcade`, `colonnade`: the dressing of an arcade's arches or a colonnade's beam. The dimensions are the arcade's own.

### Support kinds

- `column`: a round support. `diameter`, `height`. Variants name the order or form.
- `pier`: a rectangular support, or a compound one within that rectangle. `width`, `depth`, `height`.
- `pilaster`: a flat or half-round support against a wall, such as a respond, an engaged column or a wall shaft. `width`, `projection`, `height`.
- `corbel`: a bracket on a wall. `width`, `projection`, `height`.
- `buttress`: `width`, `projection`, `height`.
- `flying-buttress`: a half-arch from an outer pier to a wall. `width`; `span`, the distance from the wall's face to the pier; and `height`, the height it rises from `base`, at the pier, to where it meets the wall. The pier is a support of its own.

### Ceiling kinds

- `flat`: a flat ceiling. `top`. Variants name its form: `flat.beamed`, `flat.coffered`. A variant's bounds are the space's clear interior from 0.5 m below `top` up to `top`.
- `barrel`: a barrel vault or a boarded barrel ceiling. `springing`, `top`, `axis`. With a `division`, an arch crosses the vault on each division line.
- `groin`: a groin vault. `springing`, `top`.
- `rib`: a rib vault. `springing`, `top`. A sexpartite vault is a variant with a `span` of 2.
- `half-dome`: the vault of an apse. `springing`, `top`. Its open side is the outline's longest straight edge.
- `dome`: a dome over a round space. `springing`, `top`, `oculus`.

A vault's bounds are the space's clear interior from `springing` to `top`.

### Roof kinds

- `pitched`, `flat`, `pyramid`, `cone`, `spire`, `dome`: see [Roofs](#roofs). Variants name the covering: `pitched.tile`, `flat.lead`. The covering and flashing lie on the roof's surface or within 0.5 m above it. Beyond the cut outline the covering lies only in the overhang strips along the eaves, with the mitre limit described in the [look interface](look.md#roofs). Timbers lie below the surface, within the cut outline, and no lower than the lowest eaves.
- `dormer`: a dormer. `width`, `height`. Its bounds run back from its front to the roof's surface.
- `parapet`: a parapet on a roof or a wall. `height`, `thickness`. Its bounds are a strip of its thickness inward from the face it is flush with, from its foot up by `height`.

### Course kinds

- `plinth`, `string-course`, `cornice`: see [Courses](#courses).

A course projects at most 0.3 m from its wall's face. A plinth lies between the foot of the wall and its `height`, and a string course or a cornice between its `height` and 0.5 m above it.

### Stair kinds

- `flight`, `newel`, `ladder`: see [Stairs](#stairs). Variants name the form: `flight.winder`, `flight.stone`.

### Shaft kinds

- `hatch`: a trapdoor.
- `grille`: fixed bars.

### Fixture kinds

Every fixture kind takes `width`, `depth` and `height`, or `diameter` and `height`.

Fire and light, each a light source unless it says otherwise:

- `hearth`: an open hearth on a floor.
- `fire`: the fire in a fireplace.
- `oven`: an oven or a kitchen range.
- `brazier`
- `lamp`: a lamp, a candle, a torch or a lantern.

Fittings of a building:

- `altar`
- `basin`: a font, a stoup, a trough or a basin on a stand.
- `tomb`: a tomb or a tomb slab.
- `monument`: a standing cross, a statue on a pedestal, a sundial on a column.
- `bell`: a bell in its frame.
- `latrine`
- `well`: a well-head or a conduit head.
- `tank`: a tank or a cistern.
- `channel`: a channel, a gutter or a pipe, on a path.
- `stable-stall`
- `barrier`: a rail or a tilt barrier, on a path.
- `target`
- `hanging`: a hanging or a painting on a wall.
- `pulpit`: a pulpit, standing on a floor or corbelled from a wall at its `base`.

Furniture:

- `bench`, `stall`, `seat`, `table`, `bed`, `chest`, `cupboard`, `shelf`, `lectern`, `cask`, `rack`, `mat`

On a roof:

- `chimney`: a chimney stack.
- `smoke-louvre`: a louvre over a hearth.
- `bell-turret`
- `finial`: a cross or a finial on a gable or at an apex.

## Consistency

A file that matches the schema is then checked for consistency. A finding about a feature names it by its identifier, and one about a derived wall or an arcade by its [edge](#identifiers). Each of the following is a consistency error.

Identifiers and references:

- An identifier used twice in the file, counting the identifiers of copies, or a level name used twice among a building and its wings.
- Two levels with the same precinct name in the plot, or among a building and its wings. Each level's precinct name is its `as` value if present, otherwise its key.
- A reference to a level, space, wall, mass, roof, division or type that does not exist, or that is held by another building or wing.
- An edge number that the outline or path does not have: in `frontage`, in `edge`, or in the `edges` of a course or a parapet.
- `inside` or `outside` given for a path, or `left` or `right` for an edge of a space.
- A length, coordinate or height that is not a whole number of millimetres, or an angle finer than a thousandth of a degree.
- A `rotation` written as the direction `[0, 0]`.
- A kind whose dimensions are missing, or that is given a dimension it does not take.

Outlines and divisions:

- An outline that crosses itself, runs clockwise, has an edge of no length, or has a bulge greater than half its chord.
- A path with two successive points that coincide, or the path of a free-standing wall that crosses itself.
- A principal frontage edge that is curved.
- A division whose lengths do not fit its axis, or that has a bay of no length.
- A bay or line number that the division does not have, a run whose `first` is greater than its `last`, or a bay whose centre does not fall on the edge.
- A named division used on a curved edge, or a division line that does not cross the edge it is used on exactly once.
- A vault with a `division` whose space does not begin and end on division lines, or whose `span` does not divide the bays it covers.
- An `edges` list whose length is not the number of the outline's edges.

Spaces and walls:

- Two spaces that overlap, other than a space of the plot and a space of a building.
- A clear interior that overlaps a derived wall, in a space without `"inWall": true`.
- A space with `"inWall": true` whose clear interior overlaps another's.
- Two walls whose bodies overlap, other than at a junction.
- Points joined into one node, directly or through a chain of others each within 1 mm of the next, that lie more than 10 mm apart.
- A space with `"ceiling": "roof"` that is not wholly under roofs.
- A roof that passes between a space's floor and its ceiling's `top`, a floor slab that reaches below a roof beneath it, or a space over an oculus.
- A party wall that has a space of the file on its far side.
- A wall type with `party` named by anything but an edge entry: in `defaults`, by a free-standing wall, or as the `wall` of an arcade.
- An edge entry that names a wall type with `party` and states `party` itself.
- A space whose top is not above its floor, or a vault whose `top` is not above its `springing`.
- A floor area outside its space, or two areas that partly overlap.
- Two entries on one stretch at one height that differ once resolved.
- Construction bands whose `from` heights do not increase strictly.
- A change of construction that lies nowhere strictly above the foot and below the top of the wall along its edge or path.
- A wall of construction `railing` with `bands`, or a band whose construction is `railing`, including a variant of either.
- A stretch that needs a default wall type where none is stated.
- A stretch of wall whose top nothing sets, or whose top is not above its base.
- A wall's parapet whose thickness, or twice it for `both`, is greater than the wall's thickness.
- An arcade whose edge does not end on division lines, or one of whose openings has no span.
- A space or mass on the ground that lies outside the plot's outline.

Openings and placements:

- An opening that is off its wall: beyond the ends of its edge, above the wall's top or below its foot, crossed by a roof or a floor, cutting an arcade's openings, or on an open edge with no masonry behind the whole of it.
- An opening in a curved wall whose jambs miss one of the faces it opens on, or a recess in one that leaves no room for its flat back.
- Two openings whose cuts meet, from the same face or from opposite faces, or an opening that overlaps an attached support.
- An opening whose hole meets a floor area whose floor stands above the hole's sill.
- An `inset` greater than the wall's thickness, of 0 with a `front`, or of the whole thickness with a `back`.
- An entrance that is a recess, or a building's entrance whose inward side is not a space of the building or whose outward side is.
- A lock on an opening without a filling across it, including an empty opening, a niche or a fireplace.
- A precinct with no entrance: the plot holds none, and no entrance of a building counts as one.
- A head whose `rise` exceeds the available height at the filling or either face, including the rise that an arcade takes from its widest opening, a `segmental` head with no `rise`, or a `circle` whose `width` and `height` differ.
- A recess as deep as its wall or deeper, or a `front` or `back` smaller than the hole.
- A course above the top or below the base of its wall.
- A support or fixture whose footprint lies outside the space that contains it.
- A fixture with a `roof` whose footprint is not within that roof's outline.

Roofs, shafts, masses and stairs:

- A slope on a curved edge, a `slopes` list whose length is not the number of the outline's edges, a pitched roof whose outline is not convex, or a `dome` or `cone` on an outline that is not a circle.
- An abutment on a roof without a convex, straight-edged outline and a surface made of planes, or without a unique continuous wall face rising above the roof along the exposed joint.
- A dormer placed on an abutment edge.
- A dormer on an edge with no slope, or beyond the slope.
- A shaft whose `to` is not above its `from`, a shaft that passes through a vault, or a mass whose `top` is not above its `bottom`.
- A stair that does not arrive at each height it serves, a `flight` or `ladder` that serves more or fewer than two heights, a `ladder` whose path has more than one segment, `serves` out of order, or `exits` that do not number the same as `serves`.
- A newel that climbs less than 2.2 m in some whole turn, even with no whole turns more than its exits need.
- A floor that is not open over the whole footprint of a stair that rises through it.

A warning is a finding that does not stop the file being built. Each of the following is a warning:

- A newel whose treads are less than 0.145 m deep at their centre line, the circle midway between its centre and its rim, taking as few steps to each rise as keep each step within 0.22 m. These are the least going and the most rise BS 5395-2 allows for a small private spiral stair. Making the stair wider, or giving it more turn between its exits, deepens its treads.

## Daylight

`precinct daylight` reports the daylight that reaches each room: each space of a building with any ceiling but `"none"`. It is a guide to the layout and not a simulation of light. A room without daylight is not an error, since a strongroom or a cellar may have none.

A room has daylight of its own where one of these opens on the open air:

- an opening with no filling, or filled by a `window`, `louvre`, `grille`, `gate`, `loop` or `portcullis`. Shutters count as open. A door counts as shut;
- an open edge or an arcade;
- a dormer in the roof the room is open to, or an oculus.

The open air is anywhere above the ground, or above the floor of a space of the plot, that is outside every room and is not under a roof above a ceiling. Rooms joined by an open edge or an arcade share their daylight. A room with none of its own borrows it through an opening from a room that has it, and no further. Light through stairwells and other shafts between storeys is not counted.

An opening is blocked, and lets no light through, where something stands within 0.75 m of either face over more than half of it: a wall, a mass, the ground, a support or a fixture. A fixture blocks light with the whole of its bounds, except a `barrier`, which blocks none.

The distance given for a room is the greatest in plan from any point of its floor to the nearest place where daylight enters the room or one joined to it. It does not count borrowed daylight.
