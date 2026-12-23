# Scene format

A scene file places figures and saved cameras in the precinct that a building file describes, and may set the time of day. It refers to its building file and changes nothing in it. The file is JSON in UTF-8, and its name ends in `.scene.json`. Its schema is [`schema/scene-v1.json`](../../schema/scene-v1.json), in JSON Schema draft 2020-12. An object that has a member twice is an error.

## The file

The top-level object has these members:

- `version` (required): the format version, `1`. A file of another version is not read.
- `id` (required): the scene's identifier.
- `name`: a name for display. Every figure and camera may carry a `name`.
- `building` (required): the building file the scene is set in.
- `figures`: the figures, keyed by identifier.
- `cameras`: the saved cameras, keyed by identifier.
- `light`: the scene's light.
- `$schema`: the schema's address, for editors. It is ignored.

A member the schema does not define is a schema error.

```json
{
  "version": 1,
  "id": "vespers",
  "name": "Vespers",
  "building": "wayside-chapel.building.json",
  "light": { "time": "17:30" },
  "figures": {
    "priest": { "name": "The priest", "height": 1.75, "in": "chapel-room", "position": [3.4, 7.2], "facing": 270 },
    "traveller": { "height": 1.6, "in": "chapel-room", "position": [2.6, 1.4], "facing": 80 },
    "carter": { "frame": "chapel", "position": [3.4, -2.5], "facing": 90 }
  },
  "cameras": {
    "from-door": { "view": "eye", "in": "chapel-room", "position": [3.4, 0.8], "facing": 90 },
    "plan": { "view": "floor-plan", "of": "chapel", "level": "floor" },
    "interior": { "view": "three-quarters", "of": "chapel-room", "facing": 45 },
    "outside": { "view": "whole", "facing": 60, "pitch": -20 },
    "over-altar": {
      "view": "free",
      "frame": "chapel",
      "position": [3.4, 9.2],
      "height": { "level": "floor", "offset": 3 },
      "target": [3.4, 1],
      "targetHeight": { "level": "floor", "offset": 1.5 },
      "fov": 60
    }
  }
}
```

## Conventions

### Units and resolution

Units and resolution are the [building format's](building.md#units-and-resolution):

- Lengths, coordinates and heights are in metres, and each is a whole number of millimetres.
- Angles are in degrees, to a thousandth of a degree. An angle in plan is measured anticlockwise from the +x axis, seen from above.

### Identifiers

An identifier has the [building format's form](building.md#identifiers): lower-case kebab-case, matching `^[a-z][a-z0-9]*(-[a-z0-9]+)*$`, and not `open`.

Every identifier in a scene file is unique in the file, whatever it names: the scene, a figure or a camera. The identifiers of a scene are separate from those of its building file, and one may be used in both.

A scene refers to a building, a wing or a space by the identifier it has in the building file, and to a level by its name.

### Frames

A position is a plan position `[x, y]` in one of the [building file's frames](building.md#axes-and-frames): the plot's, a building's or a wing's. `frame` is the identifier of a building or a wing. Without it, the frame is the plot's.

A direction in plan, such as `facing`, is an angle in the frame its thing is placed in: the frame its position is written in, or for a thing placed by `in` alone the frame of the plot, building or wing that holds the space.

### Heights

A height is [written as the building format writes one](building.md#heights): a number, the name of a level, or a level and an offset.

- In a building's frame or a wing's, a height is a position on the z axis of the building. In the plot's frame it is one on the z axis of the plot.
- A level is named as a feature in that frame names one: a level of the plot, of the building, or of the wing or its building.

## The building

`building` is the path of the building file, relative to the folder that holds the scene file. Its parts are separated by `/`, whatever the system, and it ends in `.building.json`. It is not an absolute path or an address.

```json
{ "building": "../buildings/wayside-chapel.building.json" }
```

Any number of scenes may name one building file. A scene adds nothing to the building model, and nothing a scene holds is built, exported or checked as part of the building.

## Places

A figure and a camera at eye height each stand at a place. A place is written with these members:

- `in`: the space the thing stands in.
- `position`: its plan position.
- `frame`: the frame `position` is written in.
- `base`: the height of its foot.

A place is given in one of three ways:

- By `in` alone. The thing stands at the centre of the space, which is the centroid of the space's outline.
- By `in` and `position`. The position is written in the frame of the plot, building or wing that holds the space, as the space's own outline is, and lies within the space's clear interior.
- By `position` without `in`, with `frame` where the position is not in the plot's frame. The position lies within the plot's outline.

`frame` is not written with `in`.

Without `base`, a thing placed with `in` stands on the floor of the space at its position, which is the floor of a floor area where the position lies in one, and of the innermost where it lies in several. A thing placed without `in` stands on the ground at its position: on the floor of the space of the plot it lies in, or at height 0. Its position is one where [the ground has a surface](building.md#the-plot), so it is not inside a building.

`base` puts the foot at a height of its own, as for a figure on a wall walk, on a stair or on a table. With `in`, the height lies within the space's [extent](building.md#extent-and-overlap) at that position. Without `in`, a thing with a `base` may stand anywhere within the plot's outline, as on a roof or on the top of a wall.

```json
{ "in": "chapel-room" }
```

```json
{ "in": "chapel-room", "position": [3.4, 7.2] }
```

```json
{ "frame": "chapel", "position": [3.4, -2.5], "base": { "level": "floor", "offset": 0.4 } }
```

## Figures

A figure stands for a person. It is drawn as an upright, semi-transparent shade of its height, labelled with its `name`, or with its identifier where it has none. The shade's form and colour are the viewer's. Figures are in `figures`.

- a place (required): see [Places](#places).
- `height`: the figure's height. The default is 1.7.
- `facing`: the direction the figure faces. The default is 0.

```json
{
  "priest": { "name": "The priest", "height": 1.75, "in": "chapel-room", "position": [3.4, 7.2], "facing": 270 },
  "sexton": { "in": "chapel-room" }
}
```

## Cameras

A saved camera is one of the viewer's four views with what that view needs, or a free camera, which the viewer shows under Whole. Cameras are in `cameras`.

- `view` (required): `eye`, `floor-plan`, `three-quarters`, `whole` or `free`.

The viewer lists a scene's cameras and takes one up when asked. The stills command renders each camera to one image file, which it names from the scene's identifier and the camera's, joined by a full stop, with the extension of the image format: `vespers.from-door.png`.

A camera has no roll: the top of its image is up. The size of the image is not the scene's.

`pitch` is the angle of the camera's line of sight above the horizontal. A camera that looks down has a negative pitch.

The `eye` and `free` views are in perspective and draw the whole precinct. `fov` is their vertical field of view, and its default is 50.

### Subjects

The `floor-plan`, `three-quarters` and `whole` views each show a subject, in parallel projection.

- `of` names the subject: a building, or for a `three-quarters` view a space. Without `of`, the subject is the whole precinct.
- A building is drawn alone, with its wings, as it is [built without the rest of the precinct](building.md#buildings-and-wings). The plot and the other buildings are not drawn.
- A space is drawn alone: its floor, whatever stands on its edges through its extent, and the features that are placed in it or on its edges. Its ceiling, and the roofs and floors over it, are not drawn.
- The whole precinct is the plot and every building.
- `facing` and `pitch` are written in the subject's frame: the frame of the building that `of` names, the frame that holds the space it names, or the plot's frame without `of`.

The subject's bounds are the smallest upright box, on the axes of the subject's frame, that holds everything the view draws of the building file, before any wall is hidden. A figure is drawn where its foot lies within the bounds.

The camera's line of sight passes through the centre of the bounds. The image is as large in scale as it can be with every corner of the bounds inside it, clear of each side by 5% of the image's shorter side.

### Cuts

A cut removes the upper part of a subject at a horizontal plane. Walls, and whatever else stands through the plane, are cut off at it. A ceiling, a floor slab or a roof that reaches the plane or lies above it is removed whole, so a floor whose top is at the plane is not drawn. A figure whose foot is below the plane is drawn whole.

- `level`: the level the cut is made above. With `of`, use a level key of the building or one of its wings. Without `of`, use a precinct level name. A plot level key with an alias also works if no precinct level has that key as its name.
- `cut`: the height of the plane above the level.

Without `cut`, the plane depends on the view:

- In a `floor-plan`, it is 1.2 above the level.
- In a `three-quarters` view, each plane is at the next level above its base. The walls of the storey are then drawn to their full height, without the floor over them. Where no level is higher, that part of the subject is uncut. See [The viewer and the stills command](../Design.md#the-viewer-and-the-stills-command) for how a precinct cut chooses its bases.

The cut determines which geometry remains. Space labels in the viewer follow the selected storey and its visible finished floors. See [The viewer and the stills command](../Design.md#the-viewer-and-the-stills-command).

### Eye height

An `eye` camera stands in the building as a person does.

- a place (required): see [Places](#places). The place is where the person stands.
- `eyeHeight`: the height of the eye above the foot. The default is 1.6.
- `facing`: the direction the camera looks in plan. The default is 0.
- `pitch`: the default is 0. It is greater than −90 and less than 90.
- `fov`

```json
{ "view": "eye", "in": "chapel-room", "position": [3.4, 0.8], "facing": 90, "pitch": 10, "fov": 65 }
```

### Floor plan

A `floor-plan` camera looks straight down at its subject, [cut](#cuts) above one level.

- `of`: a building. See [Subjects](#subjects).
- `level` (required), `cut`: the cut.
- `facing`: the direction in plan that lies towards the top of the image. The default is 90, which is +y.

```json
{ "view": "floor-plan", "of": "chapel", "level": "floor", "cut": 1.5 }
```

### Three-quarters

A `three-quarters` camera looks down at its subject from one side, with the walls nearest the camera hidden.

- `of`: a building or a space. See [Subjects](#subjects).
- `level`, `cut`: a [cut](#cuts). Without `level`, the subject is not cut, and `cut` is not written. A space takes neither.
- `facing`: the direction the camera looks in plan. The default is 45.
- `pitch`: the default is −45. It is greater than −90 and less than 0.

The walls that may be hidden stand on the edges of spaces:

- For a space, every edge of its outline.
- For a building or the precinct, the part of each stretch of an edge of a roofed space where there is no roofed space of the subject on its far side. In a precinct cut this includes the part above the far side's cut plane. Free-standing walls stay visible.

An edge is hidden when the camera is on its outer side: when its outward normal and the direction in plan from the subject back towards the camera, which is `facing` turned by 180, are less than 90 degrees apart. A curved edge is taken by the normal of its chord, and a circle's edge is never hidden. On a rectangle this hides one wall when the camera looks square at it and two otherwise.

Nothing that stands on a hidden edge is drawn, through the whole height that is drawn: not its wall or arcade, nor the openings, supports, courses and fixtures placed on it.

In a floor plan or cut three-quarters view, each drawn floor below ground defines a volume over its footprint, from the floor up to the lower of the ground surface and the cut plane. That volume is swept towards the camera along its sightlines. The earth and ground surface inside the sweep are removed. Outside the sweep the usual cut plane still applies. Walls, slabs and other floors still cover whatever lies behind them.

```json
{ "view": "three-quarters", "of": "chapel", "level": "floor", "cut": 2.8, "facing": 135, "pitch": -40 }
```

### Whole

A `whole` camera looks at a building, or the precinct, from outside. It is in parallel projection, where the viewer's own Whole view is in perspective.

- `of`: a building. See [Subjects](#subjects).
- `facing`: the direction the camera looks in plan. The default is 45.
- `pitch`: the default is −30. It is greater than −90 and less than 0.

```json
{ "view": "whole", "of": "chapel", "facing": 60, "pitch": -20 }
```

### Free

A `free` camera is a position and a target.

- `position` (required): the camera's plan position.
- `height` (required): the camera's height.
- `target` (required): the plan position of the point the camera looks at.
- `targetHeight` (required): the height of that point.
- `frame`: the frame both positions and both heights are written in.
- `fov`

The plan positions of the camera and of its target are more than 1 mm apart, so the two do not lie on one vertical line.

```json
{
  "view": "free",
  "frame": "chapel",
  "position": [3.4, 9.2],
  "height": { "level": "floor", "offset": 3 },
  "target": [3.4, 1],
  "targetHeight": { "level": "floor", "offset": 1.5 },
  "fov": 60
}
```

## Light

`light` sets the light the scene is drawn in.

- `time`: the time of day, written `"HH:MM"` on a 24-hour clock. It is local solar time, so the sun is at its highest at `"12:00"`. The sky and the sun are drawn as they are at that time.

The sun's direction in plan is taken against the plot's `north`. A scene states no latitude and no date: the path the sun takes through the day belongs to whatever draws the scene, as does the light of a scene that states no `time`.

The fixtures that give light are the building file's. A scene adds no light source.

```json
{ "light": { "time": "06:45" } }
```

## Checking

A scene file is checked in two steps, as a building file is. It is first checked against the schema, which needs no building. A file that matches the schema is then checked against its building.

The check against the building takes the scene and the building model. Reading the building file that `building` names is the work of the command that runs the check. `precinct validate` tells the two formats apart by the end of the file's name: it checks a file whose name ends in `.scene.json` as a scene and one whose name ends in `.building.json` as a building. For a file whose name ends in neither, it reports one schema error, which says so, and checks nothing. The viewer and the stills command also check a scene before they draw it.

A scene is checked against a building file that has no errors of its own; a warning does not stop the check. Where the building file cannot be read, or has errors, the scene has one consistency error, which says so and gives the place of `building` in the file, and no more of the scene is checked.

A finding about a figure or a camera names it by its identifier. Other findings give the place in the file. Each of the following is a consistency error.

Identifiers and references:

- An identifier used twice in the scene file.
- An `in` that names no space of the building file.
- A `frame` that names no building or wing.
- An `of` that names nothing its view takes: no building for a `floor-plan` or a `whole`, and no building or space for a `three-quarters`.
- A level that the frame or the subject it is named in does not have: in a height, or in a camera's `level`.
- A `three-quarters` camera with a `level` whose `of` is a space.
- A length, coordinate or height that is not a whole number of millimetres, or an angle finer than a thousandth of a degree.

Places:

- A place given by `in` alone, in a space whose centre lies outside its clear interior.
- A `position` with `in` that lies outside the space's clear interior.
- A `position` without `in` that lies outside the plot's outline.
- A `position` with neither `in` nor `base` where the ground has no surface.
- A `base` with `in` that lies outside the space's extent at that position.

Cameras:

- A `free` camera whose position and target lie within 1 mm of each other in plan.
