# Precinct design

Precinct turns a building file and a look into a model of one building or precinct, inside and out. This document describes the parts of the system, what each is responsible for, what passes between them, and the rules that hold the design together.

Three specifications carry the detail: the building format, the scene format, and the look interface.

## The pipeline

A building file is JSON. It passes through these stages:

* Parsing and validation check the file against the format's JSON Schema, then check that the building it describes is consistent. The result is a building model, with any warnings, or a list of findings.
* The builder takes a building model, a look and a level of detail, and produces geometry: mesh buffers, and a record of what each piece of the geometry is. It works in two steps. It first lays the building out, which needs no look, and then has the look make each kind the layout places.
* The builder's output goes one of three ways. The viewer draws it. The export writes it as glTF, and takes the building model as well, for the data it writes beside the model. The stills command renders a scene's saved cameras to image files.

A scene file is a second input, which the builder and the export do not use. It places figures and saved cameras in a building and may set the time of day, for the viewer and the stills command to draw.

Seven commands run the pipeline:

- `precinct validate` reports a file's findings.
- `precinct build` writes the exported model.
- `precinct plan` writes a plan of each level.
- `precinct daylight` reports the daylight in each room.
- `precinct serve` serves the viewer.
- `precinct render` writes a scene's stills.
- `precinct bake` bakes a building's light.

## The building model

A building file describes a precinct: one or more buildings on a shared plot. Its concepts are:

- the plot, which holds the buildings with their yards, outbuildings and precinct wall;
- levels and spaces;
- walls, and the openings in them;
- stairs, which connect levels;
- roofs;
- named parts;
- fixtures and furniture.

### The file says where, the look says how

The building file says where things are, and a look says how they are made. The file holds positions and dimensions and no meshes, materials or colours. Because of this, the same file can be built at any level of detail, and with any look that has the file's kinds.

### Kinds

A kind is a name with dimensions: a plank door of a given width and height, a buttress of a given height and projection, a barrel vault over a given span. The file places a kind, and the look makes it. Doors, windows, roofs, named parts, fixtures and furniture are all placed this way. Furniture is fixed in the file and fully modelled, so a kind of furniture is made by the look as a building part is.

The format grows by kinds and not by general geometry. A file cannot describe an arbitrary solid; a new form enters the format as a new kind with its own dimensions. This keeps the format a description of buildings and stops it from becoming a modelling language, and it keeps the look's job bounded, since a look supplies a known list of kinds.

The building format specification settles how a kind is named, the list of kinds with the dimensions each takes, and what the builder does with a kind that the look does not have.

### Outlines, levels and named parts

The simplest model of a building is boxes on flat floors: rectangular rooms on one pair of axes, stacked in storeys. Many buildings cannot be described that way:

* Baths have domes and barrel vaults.
* A church has arcades and buttresses, an apse, and a nave open to the roof.
* A temple stands on a podium behind a colonnade.
* A wall that follows the ground changes height along its length.

So the format rests on three things:

* General outlines. A space is an outline, which may be a rectangle, a polygon, a circle or an apse.
* Levels that are not flat storeys. A level is a named height, and a space may span several levels or have a floor at a height of its own, as a nave, a gallery, a crypt and a podium do.
* Named parts. Piers, columns, arcades, buttresses, vaults and domes are kinds that the file places by name.

### Walls and openings

One wall has two faces and one thickness, and an opening is one hole through one wall, filled by a kind of door or window. The two sides of a wall are therefore never described separately, so the inside and the outside of a building cannot disagree about where a window is or how thick a wall is.

Whether walls are authored or derived from the spaces either side of them is settled by the building format specification, and its answer shapes how spaces, shared walls and openings are written. The rule above holds either way.

### Identifiers

Spaces, doors and other features carry identifiers. Three things use them: a validator's finding names the feature it concerns, a scene can place a figure by the space it stands in, and a program that uses the builder can find one feature's geometry.

### What else the building format specification settles

- Units, the grid if there is one, and the axes.
- The building's origin and the plot's frontage, and how the building's facing relates to the frontage.
- The form of identifiers.

## The validator

The validator reports two categories of finding:

* Schema errors are places where the file does not match the schema.
* Consistency errors are found in a file that matches the schema, where the building it describes is inconsistent or a reference is not valid.

Consistency errors include:

- two spaces that occupy the same volume;
- an opening that is off its wall;
- a stair that does not arrive at a level;
- a space that refers to a level that does not exist.

Spaces that overlap in plan at different heights are allowed, since a gallery over an aisle and a room over a cellar both do so. Whether two spaces occupy the same volume depends on each space's vertical extent, which is not obvious for a floor at a height of its own or under a vault. The building format specification defines a space's extent and the overlap rule.

A consistency finding may instead be a warning, which does not stop the file being built, such as a newel whose treads are too shallow to walk comfortably. `precinct validate` prints warnings and exits 0 when they are all it finds.

A finding about a feature names the feature by its identifier. Other findings, such as a malformed file, give the place in the file.

## Looks

A look supplies two things by name: its kinds, and its materials. For a kind placed in the file, the look is told the level of detail and makes that kind, appending faces to the builder's mesh buffers under its named materials. The viewer and the export take the materials from the look.

The builder does the geometry that keeps the building consistent: walls with thickness, cut round their openings, flat floors and ceilings, and how parts meet. Vaults and domes are kinds. A look does not decide where anything is and cannot move a wall or an opening. It decides the form and material of what fills a place the builder has made.

The builder knows which feature a kind is being made for, so it attributes the faces a look appends to that feature.

The look interface specification settles:

- the exact line between what the builder makes and what a look supplies;
- what a look is passed when it makes a kind;
- how a look's faces get their inside or outside mark;
- how a material is represented, and the range of vertex colours;
- how the buffers and the record of pieces are represented.

Precinct includes a plain look, in flat colours and simple forms, that covers every kind in the format. With it the library works with no other look.

## The layout

The builder's first step turns the building model into a layout, and uses no look to do it. The layout has two parts:

* The shell: the geometry the builder makes itself, which is the walls cut round their openings and the flat floors and ceilings.
* The placements: one for each kind the file places, giving the kind's name, its dimensions, its position and orientation, and the identifier of the feature it belongs to.

A placement describes the kind's bounds and the surfaces it meets. The builder's second step passes each placement to the look, which makes the kind's faces. The layout is also an output in its own right, so a program can take the shell and the placements and make each kind by means of its own, without a look written for Precinct.

## The builder's output

With a look, the builder produces two things.

The first is the mesh buffers, one for each named material that has faces. Every face goes to a buffer, so every surface has a named material.

The second is the record of pieces. It says what each piece of geometry is (a wall, a door, a space) and which identified feature it belongs to. A feature's faces may be spread over several material buffers, so the builder keeps the association between faces and features across buffers. A program can then find one door's faces, hide one wall, or make walls solid and doors open.

The record relates each piece to its feature, and the building model relates the feature to its levels and spaces. A program can therefore select the geometry of one level. The builder does not divide a piece that spans several levels; the viewer's cuts clip it at their plane, and remove only the ceilings, floors and roofs that reach the plane whole.

Every face is also marked as inside or outside. The reduced export depends on this mark.

## Levels of detail and export

The builder works at full detail or at a reduced level of detail. The reduced model is the same building, built from the same file: the look is told the level and makes each kind with less relief.

Precinct writes glTF itself, from the mesh buffers and the look's materials. Its writer is what keeps the export free of Three.js. A reduced exterior can discard inside faces once enclosed openings are sealed and outdoor passages retain their lining.

The [landmark export](specs/landmark.md) pairs two exterior drawings with shared placement data, including occupied rings, heights, public thresholds, coverage and crossing anchors. It reports triangle and material counts for each drawing against the limits of the landmark's class, and can check the pair again once a packager has compressed it, from the glTF files' JSON alone. An export request, a file beside the building file, states what the geometry leaves open, such as how the ranges round a court divide.

## Scenes

A scene file places figures and saved cameras in a building, for blocking out a scene, and may set the time of day. A figure is a semi-transparent shade with a name, a height, a position and a facing. Its position is given by a space or by coordinates. A saved camera is either one of the viewer's views or a free position and target.

A scene refers to a building and never changes it. The scene format has a JSON Schema of its own. The scene format specification settles how a scene names its building, how positions are encoded, and where a scene is checked against its building.

## The viewer and the stills command

The viewer is a served web page that draws the builder's output with Three.js, so any device with a browser can open it. It has four views:

- Free, the subject from any side, which is the default;
- 3/4, a three-quarters view with the nearest one or two walls hidden;
- Floor plan, one level, looking straight down;
- Walk, at eye height, through the building.

Until a building is chosen, the subject is the whole precinct. Free draws in perspective and turns about the middle of its subject, from straight above to straight below. It also stands for the saved cameras that look from outside: a `whole` camera, which is drawn in parallel projection, and a `free` camera, which stands where the scene puts it. Resetting the view, or choosing Free, a building or no saved view, returns to Free's own camera.

The controls run from the most general to the least: Precinct (where there are several files), Building, View, Level, Cut, Scene, Saved view and Reset view. Those with nothing to offer are hidden. Scene, Saved view and Reset view are in a panel that More opens over the drawing. Where one row does not hold them, the views take a second with Level and Cut, which on the narrowest screens have a third.

Each view works with a mouse and keyboard or by touch. A walk moves with ESDF or the arrow keys and looks round as the mouse moves, with the pointer locked; on a touch screen it moves with a joystick at the lower left, faster the further it is pushed, and looks round as a finger drags anywhere else, both at once. The other views turn with one finger, or with the mouse, and zoom and pan with two; a floor plan, which does not turn, pans with one. The keys 1 to 4 choose the views in the order of their buttons, Home and End the building before or after, and Page Up and Page Down the level above or below, in the views that have one. The arrow keys move the camera about the subject in Free and 3/4. A control that has the focus from the keyboard keeps the keys it needs, as an open menu does; one that has it from the pointer gives them up. The page takes a pointer as touch from its pointer events, not from the browser's name.

The viewer serves a building file, or a scene file with the building file it names. It draws a scene's figures in every view, each where its foot lies within the subject's bounds and below the plane of the view's cut, as the scene format specification has it, and hides none of them with the walls a three-quarters view hides. Its Saved view menu lists the scene's saved cameras; choosing one takes up its view, subject, level, cut and line of sight, and the view follows the camera as the scene file changes until the camera is moved. A camera at eye height is taken up as a walk, which stands where the camera stands, on a wall walk or a table as on a floor, until it walks; a free camera is taken up in Free. The viewer keeps a scene's time of day but does not yet light the scene by it. It reloads when the building file or the scene file changes, and lists the scene's findings after the building's.

The viewer's server builds the building file with the plain look when it starts and each time the file changes, once for the whole precinct and once for each building built without the rest of the precinct. It sends the page the findings and, for each of these subjects, its model and what the page needs of the building model to cut it and hide its walls: its levels, the walls a three-quarters view may hide, and the entrances a walk starts in front of. The page puts each new model in place of the last without reloading. When the file does not build, the page lists why and keeps the last model that did.

The precinct's Level menu lists the names supplied by the plot, buildings and wings, using each level's `as` value or key. Each name appears once, ordered by its lowest height in the plot's frame, with ties ordered by name. A building and its wings share a cut plane. Their base for the cut is the local height of the chosen name if they have it. Otherwise it is their highest level at or below the chosen name's lowest height, including a differently named level at exactly that height. The plot follows the same rules for its base, using the chosen name's lowest height when it has no qualifying level.

An explicit Cut value is an offset above each base. The default floor plan cut is 1.2 m above each base. In three-quarters views, each cut defaults to the next higher level of its building or plot, leaving that geometry uncut if there is no higher level. When the plot has no qualifying level, its default three-quarters cut uses the next higher precinct height, if any. A building viewed on its own uses its local level names and one cut plane.

The plot and its earth use the lowest finite plane among the plot and building cuts so the earth above a lower building cut is clipped along with it. A building with no qualifying level uses this same plane, so its floor and the ground built around it are cut together. On a wall between buildings, each face takes the plane of the building whose space it faces. A three-quarters view treats the part of a wall above the neighbouring space's cut as exterior.

In a precinct cut, a figure takes the plane of the building whose frame or space places it, or the plot's plane if it is placed in the plot's frame or a plot space. Hovering or tapping picks the nearest drawn figure whose body or head is under the pointer, regardless of intervening geometry. On touch screens, tapping the figure shows its name, and tapping it again or tapping empty space hides it. A touch claimed by a control such as the Walk joystick cannot pick a figure.

Floor plan and 3/4 label spaces, including passages and yards, by name or by identifier. A level's floor plan labels only spaces declared on that level. A double-height space is labelled on its own level's plan, even when its floor is exposed in a higher level's plan. In a precinct cut, a space's declared level must match the base height selected for its owner within 1 mm. A building that uses the fallback plane takes its labels from its lowest level. A three-quarters view of a single space labels that space without a level selection.

Both views derive anchors in plot coordinates from the finished floor, including shaft openings. Each floor patch supplies the point of greatest clearance, within 2 cm, after subtracting the plot-space footprints of fixtures, furniture and supports that meet the floor. A patch falls back to its finished floor when the clear portion has less than 15 cm of clearance. The cut selects a supported anchor, preferring unobstructed patches and then greater clearance. The 3/4 sightline cut updates that choice as the camera turns.

Floor plan draws names over the geometry at a preferred height of 27 CSS pixels for one line. It wraps at word boundaries and scales the box down as needed to keep its corners within the anchor's clearance. Screen-space collision checks run as the camera pans or zooms. Where boxes overlap, the larger space by finished floor area takes precedence, with identifiers breaking ties. 3/4 draws each name on a horizontal plane 2 mm above its floor, turns it to face the reader and depth-tests it against intervening geometry.

`precinct render <scene> --out <folder>` builds and checks the scene and its building as the viewer does. Warnings are printed and rendering continues. If there are errors, the command reports them and exits before opening a browser. A scene without saved cameras writes no files.

The command opens the viewer page in a headless Chromium, Chrome or Edge. The browser's path is required, from `--browser <path>` or `PRECINCT_BROWSER`. The page takes up each saved camera, draws it with the viewer's controls hidden, and sends the PNG back to the server. The server writes one file per camera, named for the scene and the camera, as in `vespers.from-door.png`. The image defaults to 1600 by 1000 pixels, and `--width` and `--height` set its size. The browser and server stop when all stills are written or the render fails or times out.

## Plans

A plan of a level is a horizontal section of the plot at a fixed height above the level, drawn as SVG. It shows the spaces the section passes through, with their names; the walls, junction fills and masses it cuts; the openings it passes through, marked by what fills them; and the stairs that serve the level. A straight wall whose top or base varies along its length, as under a gable, is drawn only where it stands at the section's height.

A plan cuts the opening's reveals at the section height and draws the filling as a straight line where that section crosses the filling profile. On a curved wall the filling inset is measured square to the front chord. A small padlock at the centre of the filling line marks a lock. Hovering over it in a browser shows “Locked” and the opening's name or identifier.

A plan is drawn from the building model and the bodies of its walls, without the layout or a look, so any file that validates can be drawn, including one with features the layout does not build yet. `precinct plan` writes one file for each level of the plot, of each building and of each wing.

## Light

A room is lit mostly by light that has bounced off its walls and floor. Precinct works that light out ahead of time, by baking, and not as each frame is drawn. Baking suits a building because the building and its furniture never move.

A look may paint shading intrinsic to a material, such as its joints, grain and weathering. The viewer and the bake supply light that depends on the scene or the placement, including cast shadows, sunlight and light from fixtures.

* The bake is a stage after the builder. It takes the builder's output and the light sources, and its result is stored beside the geometry it was made from.
* Blender does the baking. `precinct bake` writes the builder's output and the light sources for Blender, runs Blender without a window to bake each layer with its Cycles renderer, and stores the layers it returns.
* Each source is baked as a layer of its own. The sky and a fire each have a fixed position, so each is one layer. The sun moves, so it is baked at several positions.
* Whatever draws the building mixes the layers. Changing the time of day, or lighting or putting out a fire, changes the weights of the layers and needs no new bake.
* Direct light, such as a patch of sun through a window, is drawn as each frame is drawn and is not baked.
* A bake belongs to one build of one building file. When the file changes, the bake is out of date, and the viewer lights the building with a flat fill light until it is baked again.

## Dependencies

The core library holds parsing, validation, the builder, the look interface, the plain look, the plans and the glTF writer. Two rules govern it:

* It has no dependence on Three.js. The builder's output is plain buffers and records, and the glTF writer is Precinct's own.
* It loads in a browser page and in a worker as well as under Bun, so it does not rely on a file system. Reading and writing files is the commands' work.

The viewer uses Three.js and depends on the library. The library does not depend on the viewer. The viewer is a package of its own, which `precinct serve` and `precinct render` load by name when they run, so the library's other commands work without it.

The bake command runs Blender as a separate program. Neither the library nor the viewer needs Blender; without a bake, the viewer uses the flat fill light.
