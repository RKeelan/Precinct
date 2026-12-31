# Look interface

A look supplies materials and kinds by name. The builder lays a building out and makes the shell. A construction can dress the faces of a wall. For each placement the builder calls the look to append faces to mesh buffers, one for each of its materials. The terms of the [building format](building.md) are used here as they are defined there.

## The look

A look is an ECMAScript module whose default export is a `Look`.

```ts
interface Look {
  interface: 1;
  name: string;
  materials: Record<string, Material>;
  constructions?: Record<string, string | Construction>;
  surfaces?: Record<string, string>;
  ceiling?: string;
  fallback?: string;
  kinds: {
    [G in Group]?: Record<string, Kind<Extract<Placement, { group: G }>>>;
  };
}

type Group =
  | "construction"
  | "opening"
  | "arcade"
  | "support"
  | "ceiling"
  | "roof"
  | "course"
  | "stair"
  | "shaft"
  | "fixture";
```

- `interface`: the version of this interface, `1`. A look of another version is not used.
- `name`: a name for display.
- `materials`: the look's materials, keyed by name.
- `constructions`: the materials and optional wall dressings of the construction kinds.
- `surfaces`: the material of each surface kind.
- `ceiling`: the material of flat ceilings and floor slabs. The default is `masonry`.
- `fallback`: the material of fallback blocks and solid railings. The default is `masonry`.
- `kinds`: the kinds the look makes, by group and then by kind name.

### Loading

The builder is given the `Look` object. Whatever calls the builder imports the module: `const { default: look } = await import(url)`.

A look loads in a browser page, in a worker and under Bun, so:

- It imports other modules by relative specifier, and the Precinct library by name. It imports nothing else.
- It uses no file system, no document or window, and nothing that only one runtime has.
- Evaluating the module has no effect beyond creating the `Look`.
- It reaches a data file beside it by `new URL(name, import.meta.url)` and `fetch`, and only inside a texture's `draw`.

## Materials

```ts
type Rgb = [number, number, number];

interface Material {
  colour: Rgb;
  roughness?: number;
  metalness?: number;
  opacity?: number;
  alpha?: "opaque" | "mask" | "blend";
  cutoff?: number;
  emissive?: { colour: Rgb; strength?: number };
  texture?: Texture;
}

interface Texture {
  metres: number;
  size?: number;
  draw(size: number): Uint8ClampedArray | Promise<Uint8ClampedArray>;
}
```

A material's name is kebab-case, as an identifier is. The name is the key of the material's buffer, and the name of the material wherever the model is drawn or written.

- `colour`: the material's colour, in linear RGB, each component from 0 to 1.
- `roughness`: from 0, a mirror, to 1, fully matt. The default is 1.
- `metalness`: 0 or 1. The default is 0.
- `opacity`: from 0 to 1, defaulting to 1. Without an explicit `alpha` mode, opacity below 1 blends the whole material uniformly, and opacity of 1 draws it opaque.
- `alpha`: `opaque` draws an opaque surface. `mask` or `blend` multiplies `opacity` by the texture's alpha, or by 1 for a material with no texture. A mask discards pixels below `cutoff` and draws the rest opaque. Blend draws with partial transparency. The texture's alpha is ignored unless the mode is explicitly `mask` or `blend`.
- `cutoff`: the mask threshold, from 0 to 1, defaulting to 0.5.
- `emissive`: the colour the surface emits, in linear RGB from 0 to 1 per component, multiplied by `strength`, a finite number of 0 or more that defaults to 1. Emission changes how the surface itself appears. Lighting other surfaces is part of the scene lighting.
- `texture`: an image that repeats over the material's faces.
    - `metres`: the length on a surface that one repeat covers, in each direction.
    - `size`: the preferred number of pixels per side, a power of two from 1 to 8192. When omitted, the default is 256. The glTF writer's `textureSize` option, also available as `--texture-size <pixels>` for `precinct build`, `serve` and `render`, sets the size for textures with no preference and caps textures that have one. The option takes the same range of powers of two. The writer rejects a preference outside that range even when the option sets a lower cap.
    - `draw`: returns the image as a square of `size` pixels a side: RGBA, 8 bits a channel, sRGB-encoded colour and linear alpha, in rows from the top. It accepts positive powers of two, including sizes other than the preferred one. The image is the same at any size, apart from its resolution.

Every look has the materials `masonry` and `earth`. The builder uses them wherever the look supplies nothing else.

### Light

A material describes how a surface reflects or emits light. The diffuse reflectance at a point is the material's `colour`, multiplied by its texture's colour there and by the vertex colour. `roughness` and `metalness` describe the specular reflection. A look may paint shading that belongs to the material itself into its colours, such as light and dark arrises, joints, weathering and grain. For example, a tile texture can darken the strip beneath each overlapping course. The viewer and the bake supply lighting that depends on the scene, the sun or a placement, including shadows cast by other geometry and light from fixtures.

### Constructions and surfaces

A construction or a surface is a kind with no bounds. The builder makes its faces. `surfaces` maps a surface kind's name to a material name. A construction can name a material or provide a default material, overrides for particular wall parts, and a function that dresses its wall faces.

```ts
type LookInput<T> = T extends object
  ? { readonly [K in keyof T]: LookInput<T[K]> }
  : T;

interface Construction {
  material: string;
  parts?: Partial<Record<WallPart, string>>;
  dress?: (face: LookInput<WallFace>) => WallDressing | undefined;
}

type WallPart =
  | "reveal"
  | "sill"
  | "head"
  | "recess-back"
  | "end"
  | "foot"
  | "top"
  | "soffit"
  | "cap";
```

The builder looks up the full construction name, such as `masonry.rubble`, and then the base name, such as `masonry`. It takes the first object entry it finds as a whole. A variant inherits no parts from the base construction. A material name is shorthand for `{ material: name }` when it names a material of the look. Otherwise the lookup continues to the base name.

For a surface the builder takes the first of the full name and the base name that maps to a material of the look. Where it finds no material for a construction or surface, it uses the material `masonry` or `earth` respectively, and reports the kind as missing.

- `reveal` supplies the jambs and other sides of an opening.
- `sill` supplies the bottom of the hole, including a sloping sill.
- `head` supplies the flat or curved head from springing to springing, or the whole rim of a circular opening.
- `recess-back` supplies the back of a recess.
- `end` supplies an exposed cut across the wall's thickness, including at a thickness step or a cut-off junction fill.
- `foot` and `top` supply the underside and upper surface of the wall.
- `soffit` supplies the underside of an arcade's head where the builder makes that face.
- `cap` supplies a reduced-detail cap across an unfilled opening where the builder makes that face.

For each part the builder uses its override if it names a material of the look. Otherwise, for `sill`, `head`, `recess-back` and `soffit` it tries `reveal` next. For every part it tries `material` last. The ordinary faces of a wall, masses, podiums and solid shaft barriers use `material` alone.

The construction `railing` is the exception. It is a kind, which the look makes, and the only kind in the `construction` group.

The material of each face of the shell comes from the file's kinds:

- A wall's faces and cuts take the construction at their height. The builder divides a part that crosses a change at the height of the change. A horizontal face at a change takes the construction of the solid it bounds. A sill or a wall's top takes the construction below it, and a head or a wall's foot the construction above it. An arcade with no wall takes `masonry`. Each height of a junction fill takes the construction the building format gives it.
- A mass takes its construction, and a podium its level's.
- A shaft's barrier takes its construction.
- A floor takes its space's surface, and a floor area its own or its space's. The sides of a floor area, and a riser, take the surface of the higher floor.
- The ground takes the plot's surface, as do the banks where a space of the plot lowers or raises it.
- The earth's sides and bottom take the look's `earth`, whatever the plot's surface.
- A flat ceiling, the underside and edge of a floor slab, and the faces cut through a slab for a shaft or an oculus take the look's `ceiling`.

### Dressing a wall face

The builder calls `dress` synchronously for each connected planar region of a wall's visible side with one owner, construction, thickness and pair of marks. A change of either mark divides the face. The result of `dress` depends only on its argument.

A side of a junction fill that continues the plane of a wall is eligible for dressing. Where the owner, construction, thickness and marks agree, it is part of the same face. Otherwise it has a face of its own. The fill keeps the owner and construction the junction rule gives it. An exposed cut across the fill takes `end`.

The builder makes the wall body and cuts its openings once. The two sides can take different dressings independently.

```ts
interface WallFace {
  feature: string;
  building: string;
  buildingSeed: number;
  construction: string;
  frame: { origin: Vec3; rotation: number };
  thickness: number;
  outline: Vec2[];
  holes: WallHole[];
  cuts: Vec2[][];
  side: Side;
  back: Side;
  face: "inside" | "outside" | "left" | "right";
  party: boolean;
  run: WallRun;
  storeys: WallStorey[];
  boundaries: WallBoundary[];
  junctions: WallJunction[];
  lod: "full" | "reduced";
  seed: number;
  projection: number;
  flat: Vec2[][];
}

interface WallHole {
  feature: string;
  kind?: string;
  head: OpeningPlacement["hole"]["head"];
  through: boolean;
  front: boolean;
  profile: Vec2[];
  filling: Vec2[];
  opposite?: Vec2[];
  inset: number;
  depth: number;
}

interface WallRun {
  id: string;
  seed: number;
  length: number;
  start: number;
  direction: 1 | -1;
  scale: number;
}

interface WallStorey {
  space: string;
  side: "near" | "far";
  from: number;
  to: number;
  floor: number;
  underside: Vec2[];
  ceiling?: Vec2[];
  springing?: number;
}

interface WallBoundary {
  kind:
    | "foot"
    | "top"
    | "roof"
    | "storey"
    | "jetty"
    | "band"
    | "end"
    | "step"
    | "seam";
  points: Vec2[];
  neighbour?: string;
  construction?: string;
  offset?: number;
}

interface WallJunction {
  id: string;
  seed: number;
  x: number;
  bottom: number;
  top: number;
  kind: "corner" | "tee" | "cross" | "continuation" | "end";
  walls: AdjoiningWall[];
}

interface AdjoiningWall {
  feature: string;
  construction: string;
  thickness: number;
  direction: Vec2;
  party: boolean;
}
```

#### Frame, sides and openings

- The frame is that of a kind with a front. Its origin is at the start of the face's horizontal extent, at the height of its lowest point. Seen from the face, x runs right, z runs up and y runs into the wall. The face lies at y = 0, with outward normal `[0, -1, 0]`.
- A point of an outline, polygon or profile is `[x, z]` in this frame, in metres. A polygon omits its repeated closing point. `outline` follows the actual foot, top and ends of the face, including slopes, steps and junctions. It runs anticlockwise. `cuts` are its inner rings, which run clockwise. A cut reaching the edge is already a notch in `outline`. The area to dress is `outline` less `cuts`.
- `feature` is the identifier or derived name of the wall that owns the face. `construction` is the full construction name, including its variant. `thickness` is the thickness of the wall body in metres.
- `face` names the geometric side. On an edge, `inside` faces the space whose edge states the wall and `outside` faces away from it. On a path, `left` and `right` are taken looking along the path.
- `side` and `back` are the enclosure marks of this face and the other face under [Inside and outside](#inside-and-outside). A partition can have two `inside` marks and a garden wall two `outside` marks. `party` is true on the far face of a party wall, including its corners.
- `holes` gives the openings that meet the face, including those that make notches in its outline. Each record gives the whole opening, even where only part of it meets the face. A hole crossing a construction boundary has the same `feature` on both sides of the boundary. Holes are ordered by their least x coordinate, then by identifier.
- `kind` is the full name of the filling kind, including its variant. An unfilled hole has no `kind`. `head` gives the shape of the head. `through` is false for a recess, which appears only on the face it cuts.
- `front` is true when this is the opening's front. `profile` gives the hole at this face, `filling` at the filling's reference plane and `opposite` at the other face. A recess has no `opposite`. All three profiles are in this face's frame. Corresponding vertices have the same index. Their order is anticlockwise seen from the opening's front.
- `inset` is the distance from this face to the filling's reference plane. `depth` is the wall's thickness at a through hole or the depth of a recess.

#### Runs, storeys and junctions

- On a straight wall, `run` gives a common horizontal measurement for joined collinear stretches carrying walls of the same thickness. It continues through a tee and across changes of construction, ownership and storey. The walls need not have the same foot and top.
- The positive direction follows the first owning edge in identifier order. `length` is the distance between the ends of the run along its centreline. `start` is the position of the face's origin along it. On a straight wall, `scale` is 1 and the position of a point is `run.start + run.direction * x`. The face can extend beyond the ends of the centreline.
- Both sides, aligned storeys and construction bands on the same straight run share its identifier, length and seed. The identifier depends on the edges, centreline endpoints and thickness.
- A curved wall has a planar face for each facet. Both sides and all facets of the curved edge or path segment share the run's identifier, seed and centreline arc length. The run follows the authored direction. The position of a point is `run.start + run.direction * run.scale * x`. The scale is the centreline arc length spanned by the facet divided by the length of its chord on this side. Corresponding facet ends on the two sides have the same run positions, measured from the start of the arc.
- `seed` is the hash of `feature`. The seeds of a run and a junction are the hashes of their respective identifiers. All use the 32-bit FNV-1a rule under [The placement](#the-placement).
- `building` and `buildingSeed` have the same meanings as on a placement. All faces and placements of a building and its wings share the building seed.
- `storeys` gives the spaces along the run on both sides, over the horizontal extent of the face, including spaces above and below it. `space` is the space's identifier. `near` is on the viewer's side and `far` on the other. `from` and `to` are the limits in local x.
- `floor` is the height of the floor. `underside` gives the underside of its slab along the wall. `ceiling` gives the ceiling's `top` or the roof profile for a space open to its roof. A space open to the sky has no `ceiling`. A vault also gives its `springing`.
- Heights are relative to the face's origin. A height profile is a line of `[x, z]` points in order of increasing x.

`boundaries` gives lines of `[x, z]` points in the face's frame. Several boundaries can coincide. A storey line can cross the interior of the face.

- `foot` and `top` follow the lower and upper edges of the wall. `roof` is an upper edge that follows a roof.
- `band` is a change of construction by height. `construction` names the construction across the boundary.
- `storey` gives a floor, the underside of its slab where that differs from the floor, or the top of a ceiling on the near side. `neighbour` names the space. The corresponding `WallStorey` gives the heights and profiles.
- `step` is a change of wall thickness. `jetty` is a displacement between parallel faces of successive storeys. `neighbour` names the adjoining wall and `construction` its construction. `offset` is the horizontal distance from this face to the adjoining face, positive outwards.
- `end` is a vertical limit of the face. The junction gives the disposition of the walls there. A `seam` continues the same plane or joins successive facets of a curve. It calls for no end post.

- A junction gives the meeting of the centrelines. `x` is its position in the face's frame and can lie beyond the outline. `bottom` and `top` are heights relative to the face's origin. The builder divides the junction wherever an incident wall starts, stops or changes construction.
- An `end` has one incident wall. Two walls form a `continuation` where they run on in a straight line and a `corner` otherwise. Three form a `tee` and four or more a `cross`.
- `walls` lists the incident walls, including this one, in angular order. Each gives its feature, full construction name and thickness. `direction` is a unit vector pointing away from the junction in the face's x and y axes. Here `party` says whether the incident wall is a party wall.
- The junction's identifier depends on the node, incident walls and height range. All incident faces share the identifier and seed for that range.

#### Covering and relief

```ts
interface WallDressing {
  field: WallFinish;
  panels: WallPanel[];
}

interface WallFinish {
  material: string;
  uv?: (point: readonly [...Vec3], normal: readonly [...Vec3]) => Vec2;
  colour?: Rgb | ((point: readonly [...Vec3]) => Rgb);
}

interface WallPanel extends WallFinish {
  outline: Vec2[];
  projection?: number;
  edge?: WallFinish;
}
```

The field covers the face at y = 0. Each panel is a simple polygon in x and z. The builder divides the face along visible panel boundaries, within `outline` and outside `cuts`. A panel can extend beyond the wall or across an opening. Where panels overlap, the last in the list supplies the finish and projection. Each region has one covering. There is no field beneath a panel.

The subdivision treats points within 0.000001 m of one another as coincident. A point within the same distance of a segment lies on it. Leave enough space between details for their coordinates to remain distinct when rounded to single precision in the finished mesh. The builder checks the perimeter against the ordinary wall after rounding. Changes of projection add triangles both on the face and along the return. A `flat` reservation needs a cut only where it suppresses relief.

- Projection is finite and outward, measured from the wall face in metres. The surface of a panel lies at y = −`projection`. The default is zero and the upper limit is `face.projection`, at most 0.06 m at full detail and zero at reduced detail and on the far face of a party wall.
- The builder keeps the finish and sets the projection to zero inside the polygons in `flat`. These reserve space for supports, courses, wall fixtures, roof overhangs, storey lines, steps and ledges, and keep adjoining relief clear. The builder can use conservative reservations based on placement bounds and the maximum sweep of adjacent faces.
- Where regions of unequal projection meet, the builder makes one return from the greater projection to the lesser. It uses the further-projecting panel's `edge`, or the panel's own finish when `edge` is absent. This rule applies across adjoining coplanar faces, including changes of owner and construction. At an edge with the ordinary shell the return goes to zero.
- A dressing leaves the wall's thickness, clear interior, opening depths and filling planes unchanged. A change of construction makes no horizontal face through the body. Only a difference of projection makes a return there.
- At a corner each face can show its share of a post up to the actual corner. The post lies flush where the faces meet, and the shared junction seed lets the look match its finish. At a re-entrant corner the builder reserves enough of both faces to keep the relief clear. At a tee a wall that continues through the junction still has one run. A panel belongs to one face.

  At a junction of different constructions each dresses its own area. A framed wall can end in a post against a masonry wall. A continuing wall at a tee needs no end post merely because another wall meets it.
- Each finish names an opaque material of the look. The builder supplies normals and winding. It calls `uv` and a `colour` function at the final vertices in the face's frame, including vertices on returns. UVs are in repeats. The defaults are the ordinary shell mapping for the selected material and white.
- If `dress` is absent or returns `undefined`, the ordinary face uses the construction's `material`. If it throws, supplies an invalid polygon, projection or finish, or produces invalid mesh data, the builder retains the ordinary face and reports the construction as missing for that wall feature. It checks the replacement before removing any ordinary triangles.

The dressed surfaces and their returns keep the feature, mark and part of the original wall face. Reveals still belong to the opening and take their materials from the construction through which they pass. Each filling is placed once.

## Kinds

```ts
interface Kind<P extends Placement = Placement> {
  make: (
    placement: LookInput<P>,
    context: Context,
    buffers: MeshBuffers,
  ) => void;
}
```

A look declares a kind by having an entry for it. The key is the kind's name, with or without a variant: `kinds.opening["door"]`, `kinds.opening["door.plank"]`, `kinds.roof["pitched.tile"]`. The groups follow the lists under [The kinds](building.md#the-kinds). Dormers and parapets are in `roof`, and the supports and responds of an arcade are in `support`.

For each placement the builder looks in the placement's group for the full name and then for the base name, and calls the first it finds. The placement states the variant that was asked for, so a base kind can tell.

When the look has neither, or `make` throws, or the faces it appends are not valid, the builder discards those faces, makes a fallback, and reports the kind as missing for that feature, with the reason. The fallback is a plain block that fills the kind's bounds, in the material named by `fallback` if it names one of the look's materials, and in `masonry` otherwise, except:

- for a roof surface, its facets as flat faces in `masonry`;
- for an arcade's dressing, a course, and a variant of a `flat` ceiling, nothing.

A railing's bounds are its runs, so its fallback is a solid wall that leaves its gaps. Construction and surface material mappings use the defaults under [Constructions and surfaces](#constructions-and-surfaces).

A build does not fail for a missing kind.

## The builder and the look

The builder gives the look read-only placement and wall face data, including nested objects and arrays. The mesh buffers are writable outputs. A look copies any input array it wants to change, for example before sorting or reversing it.

### What the builder makes

The builder makes the following parts of the shell, using the materials and wall dressings the look supplies.

- the two faces of every wall, its foot and its top, and the fill of every junction;
- the barrier of a shaft, where its construction is not `railing`;
- the hole of every opening: the reveals, sill and head, with any splay to `front` or `back`, and the back and sides of a recess;
- the openings of an arcade and the wall above them;
- floor slabs: the floor, the underside, and the edge wherever one shows;
- a flat ceiling at its `top`;
- floor areas with the faces round them, and the riser on an open edge between two floors;
- masses and podiums, with every space cut from them;
- the ground, lowered, raised and cut as the plot's spaces and the buildings require, and left out where a strip of it is nowhere more than about 2 mm wide, as between a wall and the edge of the plot that it follows;
- the sides of the ground: an upright face wherever a floor or the open air lies beside ground, or a floor that rests on it, at a greater height, including under the foot of masonry that ends above the floor of a yard or pool of the plot, as described under [The sides of the ground](#the-sides-of-the-ground);
- the earth: its sides and its bottom;
- the cuts for shafts and for an oculus;
- at the reduced level of detail, the caps described under [Levels of detail](#levels-of-detail).

The earth is the solid of the ground beneath the plot. Its sides stand on the plot's outline, from its bottom up to the ground, and face out of the plot. Its bottom is flat, faces down, covers the whole outline, and lies 1 m below the lowest of the feet of walls and junction fills, the bottoms of masses, the undersides of floor slabs and the floors that lie below the ground, or 1 m below the ground where nothing lies below it. The earth gives way to the masonry and the spaces in it, and the builder makes no face between the earth and the masonry or floor slabs it touches. A side of the earth runs across a floor slab that reaches the outline, and gives way to masonry that lies on the outline or passes through it. Beyond the outline is the open air, so a face or foot of masonry on the outline or beyond it shows, except across a space's open edge on the outline below the ground. There the earth closes the space, and the side of the earth across the edge has a second face, back to back with it, towards the space. The earth, with the masonry and slabs it touches, is therefore a closed solid.

The builder also fixes every surface that kinds meet. It finds the surface of each roof and cuts it where roofs overlap and at stated wall abutments. It cuts the volume a vault takes up out of whatever lies over the space.

Before a look sees it, the builder turns every curve into straight segments: the outline of a round space, a curved wall, the head of a hole, a cone or a dome. The shell and the placements use the same points, so a kind that follows the points it is given meets the shell without a gap.

#### The sides of the ground

A building's floor takes the ground's place where the underside of its slab is at height 0 or lower. The plot's spaces and their areas stop at the edge of such a floor, so a pool has a side there. Where the slab is clear of the ground, as under a raised deck, the pool runs on beneath it and has no side at its edge.

Ground lies under the foot of masonry only where no floor runs on beneath it. A mass or a wall that passes through the surface of the ground takes away the floor of a space of the plot there, so where it ends above that floor, ground fills the place up to its foot. In a building's room, the floor, and an area sunk in it, run on beneath a mass or a free-standing wall that ends above them, and have no side there. The ground stays under the walls round the room.

An area sunk through a slab that is clear of the ground also takes the ground's place where its floor is at height 0 or lower. Beneath the slab, the area has outer sides down to the ground round it. Where its floor is above height 0 but lower than the slab's underside, the area has only the sides that face into it: it has no outer sides and no underside, so from below the slab its floor and sides show their backs, and the underside of the slab runs on above them.

A side has the surface of the higher floor or ground, with these exceptions:

- Under masonry, a side has the surface of the space it faces.
- Under a building's floor, a side that faces a space of the plot, or a space with no floor of its own, has the surface of that space. The bank under a low bridge therefore matches the yard beside it, and not the bridge's floor. Between two rooms, the side is a riser and has the surface of the higher floor.

A space with no floor of its own has the surface of the plot. The surface of a space of the plot is that of the space itself, not of an area sunk or raised in it.

### What a look makes

A look makes each placed kind: its form and its materials, within its bounds.

- A look does not move, resize or omit anything. The placement's position, dimensions and bounds are fixed.
- Every face lies within the placement's bounds.
- An opening kind fills the hole it is given. A door or a shutter is made closed.
- A roof kind covers every facet it is given, and a vault kind closes the volume it is given. Nothing else makes those faces.
- A kind stops at the shell. It appends no face that lies in a face of the shell, and none that the shell hides.
- `make` is synchronous. Its output depends only on its arguments. It uses the placement's seeds for variation.

The builder clips ceiling faces against additive masonry. Other placed kinds clip their own faces, including roof coverings against walls and penetrations. The builder may check faces against the bounds and report what lies outside. Wall dressings give the builder polygons to clip and subdivide.

## Making a kind

```ts
type Vec2 = [number, number];
type Vec3 = [number, number, number];
type Side = "inside" | "outside";

interface Context {
  exterior?: boolean;
  lod: "full" | "reduced";
  inside: MeshBuffers;
  outside: MeshBuffers;
}

type MeshBuffers = Record<string, MeshBuffer>;
```

`make` is passed the placement, the context, and the buffers for the placement's own side. `context.inside` and `context.outside` are the two sets of buffers, and the third argument is one of them: the one `placement.side` names. Each set has a buffer for every material of the look, keyed by name, and every buffer is empty when `make` is called.

### The placement

```ts
interface PlacementBase {
  group: Group;
  kind: string;
  variant?: string;
  feature: string;
  seed: number;
  building: string;
  buildingSeed: number;
  frame: { origin: Vec3; rotation: number };
  dimensions: Record<string, number>;
  bounds: { min: Vec3; max: Vec3 };
  side: Side;
  back?: Side;
}

type Placement =
  | RailingPlacement
  | OpeningPlacement
  | ArcadePlacement
  | SupportPlacement
  | FlatCeilingPlacement
  | VaultPlacement
  | RoofPlacement
  | DormerPlacement
  | ParapetPlacement
  | CoursePlacement
  | FlightPlacement
  | NewelPlacement
  | ShaftPlacement
  | FixturePlacement;
```

- `group`, `kind`, `variant`: the group, the base name and the variant asked for.
- `feature`: the identifier of the feature the kind is made for. A copy has its own, `aisle-window-2`, and a support of an arcade has its derived name, `nave:0:line-2`.
- `seed`: a whole number from 0 to 2³² − 1: the 32-bit FNV-1a hash of `feature` in UTF-8. It is the same in every build.
- `building`: the identifier of the building that holds the feature, including a feature of one of its wings. For a feature of the plot it is the file's `id`.
- `buildingSeed`: the 32-bit FNV-1a hash of `building` in UTF-8. Every placement of the building and its wings has the same `buildingSeed`.
- `frame`: where the placement's frame lies in the model's frame: its origin, and its rotation about the vertical axis, in degrees anticlockwise seen from above. A look needs it only to vary a kind by where it stands.
- `dimensions`: the dimensions the kind takes, under the names the building format gives them: `width`, `depth`, `height`, `diameter`, `projection`, `span`, `leaves`, `lights`, `length`, `rise`, `overhang`, `oculus`. Lengths are in metres.
- `bounds`: a box in the placement's frame that encloses the kind's bounds. The exact bounds are stated for each group below.
- `side`, `back`: the marks of the faces the kind makes. A kind that stands between two sides has both, and any other has `side` alone. See [Inside and outside](#inside-and-outside).

A placement holds further members that depend on its group. The declarations below use the base kind and head types from the building format. The builder applies the building format's defaults and type references, resolves named heights into metres, and incorporates offsets, rotations and copies into the placement. Optional features such as a wicket, an oculus or vault compartments are supplied where they apply.

### The placement's frame

A look works in the placement's frame and never in the model's. Positions and normals are written in that frame, and the builder moves the faces into the model when `make` returns.

The frame is right-handed, in metres, with z up. A placement's frame is turned only about the vertical axis. There are three frames:

- A kind with a front has a frame of its own. Seen from the front, x runs to the right, y runs away from the viewer, and z runs up. The front faces −y.
- A kind that follows an outline or a path is made in the frame of the plot, building or wing that holds its feature. Plan positions and heights are that frame's.
- The dressing of an arcade's bay has a frame on its edge, described below.

A polygon is a list of points in order, without the first repeated at the end. A polygon in plan runs anticlockwise seen from above, and a profile runs anticlockwise seen from the front.

### Openings

```ts
interface OpeningPlacement extends PlacementBase {
  group: "opening";
  kind: OpeningBaseKind;
  hole: {
    surface?: true;
    front: Vec2[];
    filling: Vec2[];
    back?: Vec2[];
    head: Head;
    inset: number;
    depth: number;
    through: boolean;
  };
  wicket?: { width: number; height: number };
}
```

The origin is on the wall's front face, at the middle of the hole's sill. The wall's front face is the plane y = 0, and the hole runs back through the wall along +y.

- `hole.front`, `hole.filling`, `hole.back`: the hole's profile, as a polygon in x and z, at the front face, at the filling and at the back face. They have the same vertex count and order. Vertices at the same index correspond, so the profile between two planes is their pointwise interpolation. A face with no splay uses the filling's profile. A recess has no `hole.back`.
- `hole.head`: the shape of the head.
- `hole.inset`: the distance from the front face to the filling's reference plane. The filling closes the hole at this plane and may extend in depth to either side as the hole allows. It need not be centred on the plane. For a recess the plane is at its back. For a through hole with no inset written, it is at the unsplayed face when just one face is splayed, and halfway through the wall otherwise.
- `hole.depth`: the wall's thickness at the hole, or the distance from the plane y = 0 to the back of a recess. That distance is the recess's own depth, except in a wall that curves away from the hole, whose face lies farther back in the middle of the recess than at its jambs. The back is behind the whole of that face, so the distance is greater by as much as the face curves, or by less where the wall has no room for that.
- `hole.through`: `false` for a recess.
- `wicket`: the `width` and `height` of a wicket.

The builder resolves an omitted head to `flat`, takes the rise from the head where the head fixes it, and uses zero for an omitted splay drop. `dimensions.leaves` for a door or gate and `dimensions.lights` for a window each default to 1.

The bounds are the hole, from y = 0 to y = `hole.depth`. A hole in a curved wall is cut square to the chord of the arc at the hole's centre, as the building format says. The frame's x axis is parallel to that chord, the frame touches the front face at the middle of the hole, and the filling's plane is flat. Without `front` or `back` the reveals run along y.

A kind that closes a hole makes a face towards each side of the wall, and appends each to the buffers of the side it faces.

### Supports

```ts
interface SupportPlacement extends PlacementBase {
  group: "support";
  kind: SupportBaseKind;
}
```

A free-standing support has its origin at the centre of its footprint, at its foot. Its rotation defaults to 0. A pier's `width` lies along x and its `depth` along y.

An attached support has its origin at its foot, on the wall's face, at the middle of its `width`. The wall is behind it, at y ≥ 0, and it projects towards −y by `projection`, or by `span` for a flying buttress.

The bounds are the footprint from the foot up by `height`.

A support of an arcade is placed as a free-standing one, with its origin on the centreline at the arcade's `sill`, and x along the edge there. A respond is placed as an attached one, against the face of the wall the edge ends at. The `height` of each is the arcade's springing less its `sill`.

### Fixtures

```ts
interface FixturePlacement extends PlacementBase {
  group: "fixture";
  kind: FixtureBaseKind;
  path?: Vec3[];
  roofSurface?: { points: Vec3[]; perimeter: boolean[] }[];
  light: boolean;
}
```

A fixture placed by `position`, or on a wall, has its origin at the centre of its footprint, at its foot. `width` lies along x and `depth` along y, and its front faces −y. A fixture against a wall has the wall behind it. The bounds are the box, or the cylinder of `diameter`, from the foot up by `height`.

A fixture on a path is made in its holder's frame:

- `path`: the centreline at the fixture's foot, as a list of `Vec3`.

Its bounds are the path at `width`, from the foot up by `height`.

The builder resolves an omitted position rotation to 0 and an omitted foot height from the supporting floor or roof. For a fixture standing on a named roof with no explicit `base`, the origin is at the roof height at the centre of the footprint. The top remains `height` above the origin and the bounds extend down to the lowest point of the roof surface under the footprint if it is below the origin.

`roofSurface` gives that surface as planar polygons in the placement's frame, clipped to the footprint. Each polygon's `points` run anticlockwise seen from above. Its `perimeter[i]` is true when the edge from point _i_ to the next point lies on the footprint's boundary. This lets a look run the fixture's sides down to the roof and cross from one slope to another. A circular footprint is represented by an inscribed regular polygon with 16 sides at full detail and 6 at reduced detail, starting on +x. The footprint must lie within the roof's faceted outline at the chosen level of detail. The layout reports and omits a fixture that crosses that outline.

`light` is `true` when the fixture is a source of light. The builder takes it from the fixture, its type or the kind's default, in that order. The default is true for hearths, fires, ovens, braziers and lamps, and false for other kinds.

### Ceilings

```ts
interface FlatCeilingPlacement extends PlacementBase {
  group: "ceiling";
  kind: "flat";
  outline: Vec2[];
  top: number;
  holes: Vec2[][];
  masonry?: RoofPenetration[];
}

interface VaultPlacement extends PlacementBase {
  group: "ceiling";
  kind: VaultBaseKind;
  outline: Vec2[];
  springing: number;
  top: number;
  masonry?: RoofPenetration[];
  axis?: number;
  openSide?: number[];
  compartments?: Vec2[][];
  open: { edge: number; side: Side }[];
  oculus?: Vec2[];
}
```

A ceiling kind is made in its holder's frame.

- `outline`: the space's clear interior, as a polygon in plan. Its edges are numbered from 0, edge _i_ from point _i_.
- `springing`, `top`: the two heights.
- `axis`: for `barrel`, the direction of the axis, in degrees. The builder uses the longest straight edge of the space when the file omits the axis, or 0 if it has none.
- `openSide`: for `half-dome`, the edges of `outline` that make up its open side, by number.
- `compartments`: with a division, one polygon in plan for each compartment.
- `open`: the edges of `outline` with nothing standing on them between `springing` and `top`. Each has `edge`, its number, and `side`, the mark of what lies beyond it.
- `oculus`: the polygon of the hole at the crown.
- `holes`: for `flat`, the outline in plan of each shaft that passes through the ceiling. The builder leaves them out of the ceiling, and the kind keeps out of them.
- `masonry`: additive masses that may meet the ceiling, each with an anticlockwise `outline` in plan and `bottom` and `top` heights in the placement frame. The builder removes the parts of the ceiling kind's mesh within these volumes.

The bounds of a vault are the clear interior from `springing` to `top`. The builder makes the walls round that volume and the slab or mass over it. The kind makes the underside, which meets the walls and spans the whole clear interior, and a face over each edge in `open`, from the underside up to `top`. Together these close the volume above the underside.

The builder makes a flat ceiling, and places a `flat` kind only when the file names a variant. The kind adds what hangs below the ceiling, within the bounds the building format gives a variant of `flat`. Where a wall opening crosses the ceiling on the room side, the full model includes the upper face of the ceiling, visible from the loft. It omits the parts covered by another surface at the same height, such as a floor or a threshold.

### Roofs

```ts
export interface RoofPlacement extends PlacementBase {
  group: "roof";
  kind: RoofBaseKind;
  facets: Facet[];
  /** The roof's outline, in plan. */
  outline: Vec2[];
  /** Wall joints and their guaranteed height of solid backing above the roof surface. */
  abutments?: {
    start: Vec2;
    end: Vec2;
    limitStart: boolean;
    limitEnd: boolean;
    clearance: number;
    /** Endpoints of the exposed joint, excluding ends closed by side walls. */
    flashing: [Vec2, Vec2];
  }[];
  /** Vertical masonry penetrations in the placement frame. */
  penetrations?: RoofPenetration[];
  /** Wall bodies that the covering and its overhang must clear. */
  wallBodies?: RoofWallBody[];
  apex?: Vec3;
}

export interface RoofPenetration {
  /** The anticlockwise perimeter of the masonry in plan. */
  outline: Vec2[];
  bottom: number;
  top: number;
}

export interface RoofWallBody extends RoofPenetration {
  /** The wall's base and head at stations along a straight centreline. */
  run?: {
    start: Vec2;
    direction: Vec2;
    base: { at: number; z: number }[];
    head: { at: number; z: number }[];
  };
}

interface Facet {
  points: Vec3[];
  edges: FacetEdge[];
  below: Side | null;
}

export type FacetEdge =
  | "eaves"
  | "verge"
  | "ridge"
  | "hip"
  | "valley"
  | "seam"
  | "wall"
  | "wall-return"
  | "cut";

interface DormerPlacement extends PlacementBase {
  group: "roof";
  kind: "dormer";
  pitch: number;
}

interface ParapetPlacement extends PlacementBase {
  group: "roof";
  kind: "parapet";
  run: Vec3[];
  thickness: number;
}
```

A roof kind is made in its holder's frame.

- `facets`: the roof's surface as the builder has cut it. Each facet is a planar polygon with no hole:
    - `points`: its corners, as a list of `Vec3`, anticlockwise seen from above.
    - `edges`: what each of its edges is, edge _i_ from point _i_:
        - `eaves`: the foot of a slope, on the outline;
        - `verge`: any other edge on the outline, as at a gable or round a flat roof;
        - `ridge`, `hip`, `valley`: where it meets another facet of this roof or of another;
        - `seam`: where it meets the next facet of one curved surface;
        - `wall`: where it is cut off at the face of a wall. See [Wall abutments](#wall-abutments);
        - `wall-return`: an end of a cut where a wall backs only part of a straight side. The wall closes the return;
        - `cut`: the rim of an oculus or a shaft.
    - `below`: the mark of what its underside faces, or `null` where nothing is open to the underside.
- `outline`: the roof's outline, as a polygon in plan, trimmed to its abutment faces.
- `abutments`: where present, the wall cuts in plan. Looking from `start` to `end`, the roof lies to the left. The cut excludes the right half-plane. When `limitStart` is true the cut stops at the perpendicular through `start`. When `limitEnd` is true it stops at the perpendicular through `end`. For example, a cut from [1, 0] to [4, 0] with both limits excludes the part below y = 0 from x = 1 to x = 4. A return wall can hide part of this joint. `flashing` gives the two endpoints of the exposed joint in the direction of the cut. `clearance` is the guaranteed height of solid wall above the roof surface along that exposed joint, in metres.
- `penetrations` and `wallBodies`: masonry volumes the covering must clear, each with an anticlockwise `outline` in plan and `bottom` and `top` heights. For a wall body with a `run`, project the plan point onto the centreline to get its station in metres from `start` along the unit vector `direction`. Interpolate each of `base` and `head` linearly between stations, continuing the nearest endpoint height beyond either end. Intersect that vertical interval with [`bottom`, `top`]. The roof kind flashes the vertical joints along `penetrations`.
- `apex`: the apex, as a `Vec3`, for a roof that has one.

The height of the eaves is that of the facet's points. The builder uses the roof's eaves height for a slope that has no height of its own. `dimensions.overhang` defaults to 0. The placement's bounds include the extension of the facets along the eaves, including their drop below the eaves.

The kind makes the covering on every facet, and dresses each edge as its type requires. Under a facet whose `below` is not `null`, it makes the underside, and may make the roof's timbers. A facet's upper side is marked `outside`.

The covering and the timbers keep within the bounds the building format gives a roof kind. Beyond the outline, the covering lies only in a strip along an `eaves` edge: within `overhang` of the edge, measured square to it, and ending square where it meets an edge other than an eaves. Where two `eaves` edges meet, of one facet or of two, their strips share an outer corner on the bisector of the two outward normals. The outer corner is where the offset edges would meet, limited to four times `overhang` from the original corner along that bisector.

### Wall abutments

At a `wall` edge, the covering reaches the face. The roof kind flashes the exposed joint between the endpoints in `flashing`, up the wall and back over the covering. Successive segments can lie on different slopes. The covering, overhangs, timbers and flashing stay on the roof side of the face along the cut. The plain look uses lead flashing, with a 0.15 m upstand and a strip extending up to 0.15 m across the covering. The upstand stands 5 mm off the wall and the apron stands at least 5 mm off the covering, measured perpendicular to each surface. The look reports an unsupported joint if the available wall height or the roof covering's 0.5 m height limit cannot accommodate the flashing.

A dormer has a frame of its own, with its origin at the middle of the foot of its front.

- `pitch`: the pitch of the slope it stands on, in degrees.

Its bounds run back from its front, `width` wide and `height` high, to the roof's surface. The roof is not cut for it.

A parapet is made in its holder's frame. Its feature is the roof or the free-standing wall that states it.

- `run`: the line of its outer face, at the height of its foot, as a list of `Vec3`, directed so that the parapet lies on the left. On a roof this is the outer face of the wall under each of the parapet's edges, or the outline where no wall stands under an edge, at the roof's surface. On a wall it is the face the parapet's `side` names, at the wall's top. A parapet on `both` sides is two placements.
- `thickness`: the parapet's thickness, as the file states it or as the building format's default gives it.

Its bounds are the strip `thickness` wide on the left of the run, from the foot up by `height`.

### Arcades

```ts
interface ArcadePlacement extends PlacementBase {
  group: "arcade";
  kind: ArcadeBaseKind;
  profile: Vec2[];
  springing: number;
  thickness: number;
}
```

An arcade's dressing is placed once for each bay. Its feature is the bay, `nave:0:bay-1`. Where a bay meets a wall face, its `holes` record takes the bay's identifier and the arcade's kind. The builder makes the shell of a straight arcade. Below springing, adjacent cuts meet at the column centre so the support can fill the gap. Curved arcades are unsupported.

An omitted sill takes the space's floor height. An omitted head is flat for a colonnade and round otherwise. Where the head fixes the rise, the builder derives it from the widest bay's span.

The origin is on the centreline, at the middle of the bay's opening, at the arcade's `sill`. x runs along the edge, y runs into the space that states the arcade, and on a curved edge the frame touches the centreline at the origin.

- `profile`: the opening, as a polygon in x and z.
- `springing`: the height the arcade's openings spring from, above the origin.
- `thickness`: the arcade's thickness. The opening runs from y = −`thickness` / 2 to y = `thickness` / 2.

The bounds are the opening, through the thickness. `side` is the mark of the face towards +y, and `back` of the other.

### Courses

```ts
interface CoursePlacement extends PlacementBase {
  group: "course";
  kind: CourseBaseKind;
  runs: Vec3[][];
  base?: number;
}
```

A course is made in its holder's frame.

- `runs`: the lines the course follows, each a list of `Vec3` along the wall's face at the course's height. The wall is on the left of a run's direction. A run stops at a hole that crosses the course.
- `base`: for a plinth, the height of the wall's foot.

A course keeps within the bounds the building format gives a course kind: its projection from the face, and the heights it lies between. A plinth's lower height is `base`.

### Stairs

```ts
interface FlightPlacement extends PlacementBase {
  group: "stair";
  kind: "flight" | "ladder";
  path: Vec3[];
}

interface NewelPlacement extends PlacementBase {
  group: "stair";
  kind: "newel";
  stops: { height: number; direction: number; sweep: number; steps: number }[];
  clockwise: boolean;
}
```

A `flight` or a `ladder` is made in its holder's frame.

- `path`: the centreline, as a list of `Vec3`, with the height reached at each point.

A `newel` has its origin at its centre, at its lowest height, with +x towards its first exit.

- `stops`: for each height served, its `height` above the origin, the `direction` of its exit, in degrees, `sweep`, the angle in degrees the stair winds through to it from the stop before, as the building format gives it, and `steps`, the number of steps it takes to it from the stop before, as few as keep each step's rise within 0.22 m, which the building format's check of the depth of the treads assumes. Both are 0 at the first.
- `clockwise`: `true` when the stair turns clockwise as it climbs. The default is `false`.

A newel's kind makes the stair above each tread no more than 0.2 m thick, which leaves the headroom the building format allows for. Where it makes steps, it makes as many as `steps` gives, so that its treads are as deep as the building format's check finds them.

The bounds are those the building format gives.

### Shafts

```ts
interface ShaftPlacement extends PlacementBase {
  group: "shaft";
  kind: ShaftBaseKind;
  outline: Vec2[];
  top: number;
  back: Side;
}
```

The filling of a shaft is made in its holder's frame.

- `outline`: the shaft's outline, as a polygon in plan.
- `top`: the height of the floor it closes.

The bounds are the outline, through the thickness of that floor. `side` is the mark of what lies above the filling, and `back` of what lies below it.

### Railings

```ts
interface RailingPlacement extends PlacementBase {
  group: "construction";
  kind: "railing";
  runs: { foot: Vec3[]; top: Vec3[] }[];
  thickness: number;
}
```

A railing is made in its holder's frame.

- `runs`: the lengths of the wall between its gaps. Each has `foot` and `top`, the centreline at the wall's foot and at its top, as lists of `Vec3` with the same number of points.
- `thickness`: the wall's thickness.

The bounds are the wall's body along its runs. `side` is the mark of the face on the left of the runs' direction, and `back` of the other.

A shaft's barrier whose construction is `railing` is placed in the same way, once for each floor it stands on. Its feature is the shaft, its runs are the barrier's centreline along each of its lengths at that floor, directed so that the shaft is on the right, and `thickness` is the barrier's. The builder makes a barrier of any other construction as it makes a wall.

An omitted shaft barrier thickness defaults to 0.1 m.

## Mesh buffers

A buffer holds the faces of one material as indexed triangles.

```ts
interface MeshBuffer {
  vertexCount(): number;
  positions: number[];
  normals: number[];
  uvs: number[];
  colours: number[];
  indices: number[];

  poly(
    points: Vec3[],
    uvs: Vec2[] | ((point: Vec3, normal: Vec3) => Vec2),
    colour: Rgb | Rgb[] | ((point: Vec3) => Rgb),
    facing?: Vec3,
  ): void;

  grid(
    c00: Vec3,
    c10: Vec3,
    c11: Vec3,
    c01: Vec3,
    nu: number,
    nv: number,
    uv: (a: number, t: number) => Vec2,
    colour: (point: Vec3, a: number, t: number) => Rgb,
    facing?: Vec3,
  ): void;
}
```

A look appends to the arrays directly or through `poly` and `grid`. It may read `vertexCount()` to offset the indices of a new batch by the number of vertices already in the buffer. It leaves the existing array entries unread and unmodified.

### Vertices

Each vertex has four attributes, stored flat, and the four arrays always hold the same number of vertices.

- `positions`: three numbers a vertex, in metres, in the placement's frame.
- `normals`: three numbers a vertex: a unit vector in the placement's frame. A face lit as flat has the same normal at each corner, and two faces that meet at a crease do not share vertices.
- `uvs`: two numbers a vertex, in repeats of the material's texture: one unit is `texture.metres` on the surface. `[0, 0]` is the bottom-left corner of the image, and v runs up it. The values are not limited to the range from 0 to 1. They are not used for a material with no texture.
- `colours`: three numbers a vertex: linear RGB, each from 0 to 1. The vertex colour multiplies the material's colour, so `[1, 1, 1]` leaves it unchanged. The builder clamps a value outside the range.

### Faces

- `indices` holds three numbers a triangle. Each is the number of a vertex in the same buffer, counted from 0.
- A triangle's corners run anticlockwise seen from its front, the side its normals point to. A face has one side. A thin thing seen from both sides, such as a pane or a board, has a face for each.
- A triangle has an area greater than zero.

The builder checks that:

- each vertex attribute and the indices are arrays;
- the position, normal and colour arrays are multiples of 3 and the UV array is a multiple of 2, with the same vertex count in all four;
- all vertex attributes are finite;
- the index array is a multiple of 3 and each index is an integer that names a vertex in the buffer;
- every normal is within 0.005 of unit length;
- every triangle has non-zero area and the cross product of its edges has positive dot product with its first vertex's normal;
- each buffer with triangles belongs to a material of the look.

### The two methods

`poly` appends a convex, planar polygon as triangles with one flat normal. They are a fan from the first point, or another division of the same points where a triangle of the fan would be under 0.05 mm high. Rounding to single precision can turn over a triangle this low. No division avoids one where two corners are closer together than that, or where the whole polygon is narrower, so a look should merge such corners and leave out such a polygon. The normal is the one from which `points` run anticlockwise. `facing` is a direction in the placement's frame, of any length. When it is given and the normal points away from it, the polygon is turned over. `uvs` is one value for each point, or a function of the point and the normal. `colour` is one colour, one for each point, or a function of the point.

`grid` appends the patch between four corners as `nu` by `nv` quadrilaterals with one flat normal. `a` runs from 0 at `c00` to 1 at `c10`, and `t` from 0 at `c00` to 1 at `c01`. The normal is that of the polygon `c00`, `c10`, `c11`, `c01`, found by Newell's method, so the corners need not lie in one plane, and `facing` turns the patch over as it does a polygon. `uv` and `colour` are functions of `a` and `t`.

### Attribution

A look does not say which feature a face belongs to. Every face appended during a call to `make` belongs to `placement.feature`, and takes its mark from the set of buffers it was appended to.

## Inside and outside

Every face is marked `inside` or `outside`.

The open air is everywhere outside every roofed space, with every space whose ceiling is `"none"`. The loft over a space's ceiling, up to the roof, is a place of its own.

Two places are joined, and a place is joined to the open air, wherever a gap lies between them:

- Across the bay of an arcade, from its sill to the crown of its widest opening.
- Across any part of an open edge with no masonry against it. The gap above a low wall, up to the roof, is such a part.
- Between a space and its own loft, over a wall that ends below the `top` of the space's vault. The vault stops at the face of the wall.

A ceiling, a vault, a roof, a floor or a mass between two places closes the gap for its own height. A mass that gives way to the bays of an arcade does not close them. A vault counts as level at its `top`, so a gap beside a dome, or beside a barrel vault along the wall, counts even where the vault comes down over it.

A gap counts only where it is at least 5 mm high and wide. A smaller one can come from the rounding of the file's own numbers. Corners are given to the millimetre, so where two steep roofs are meant to meet, each can lie about 0.7 mm off the line in plan, and their surfaces can miss each other by about 4 mm in height. A strip of the plan narrower than 5 mm, however long it is, never lets the open air down into a room. The open air only goes straight across it, at the heights where it is open on both sides. In an exterior drawing, the inside of a room behind a smaller gap is left out, and the gap shows as a hairline.

The heights are those of the walls and roofs as the level of detail draws them, with each curve as straight segments and flat facets. The chord of a curved wall then meets the edge of the cone or dome over it.

Nothing else joins two places: not a hole in a wall, with or without a filling, nor a shaft, an oculus or a stair.

A space is enclosed when it is roofed and no chain of joined places leads from it to the open air. A porch with an open front and a cloister walk are therefore not enclosed, and a nave reached only through its doors is.

A face is `inside` when it faces the clear interior of an enclosed space, and `outside` otherwise.

The builder marks the shell by that rule:

- A wall's face, a floor, a flat ceiling, a floor area or a riser takes the mark of the space it faces.
- The reveals of a hole in front of the filling take the mark of the wall's front, and those behind it the mark of its back. Without a filling, the reveals are `outside` when either face of the wall is.
- The soffit of an arcade's opening is `outside` when the space on either side is not enclosed.
- The faces cut for a shaft or an oculus are `outside` when what lies at either end is.
- A mass's faces are `outside`, except those of an enclosed space cut from it.
- The ground takes the mark of the space whose floor it is, and is `outside` elsewhere.
- The earth's sides and bottom are `outside`, and the face of the earth towards a space across its open edge takes the space's mark.
- The tops of walls, a cap, and the underside and edge of a slab over the open air are `outside`.

The builder marks a placement from what it faces:

- A fixture, a free-standing support, a stair or a ceiling takes the mark of the space it is in, and `outside` when it is in none. The face a vault makes over an open edge takes that edge's `side`.
- A shaft's filling has `side` for its upper face, the mark of what lies above it, and `back` for its underside, the mark of what lies below it.
- An attached support and a course take the mark of the wall's face they are on.
- An opening has `side` for its front and `back` for its back. A recess has `side` alone.
- The dressing of an arcade's bay and a railing have `side` and `back`, as their sections say.
- A roof, a dormer and a parapet are `outside`. A roof's facets carry `below` for their undersides.

A look appends each face to `context.inside` or `context.outside`. A kind whose faces all face one way uses the third argument and need not look at the mark.

## Levels of detail

`context.lod` is `full` or `reduced`. The builder lays the building out the same way at both. At `reduced` it turns curves into fewer segments, except along the plot's edge in an [exterior drawing](#exterior-drawings), so the points in a placement differ, and the placement is otherwise the same.

At `reduced`, a kind:

- keeps within the same bounds, and still closes what it closes at `full`: a hole stays filled, a roof covered and a vault closed, with the same marks;
- closes a hole or a shaft between an `outside` side and an `inside` one completely, with opaque faces towards the outside, whatever it is made of at `full`;
- has no relief: mouldings, glazing bars, tiles, boards, treads and framing are flat faces or are left out, and a round form has few sides;
- uses no material that it does not use at `full`, except to close a hole;
- may append nothing, when it closes nothing, as a lamp or a finial does.

A look makes its `inside` faces at both levels.

A wall dressing takes its level of detail from `face.lod`. At `reduced` every panel is flush. The look can keep the subdivision it uses at `full` or combine regions to use fewer faces. It uses only materials it uses at `full`.

At `reduced`, the builder caps every hole, shaft and oculus that has no filling and leads from an `outside` side into an enclosed space. A cap is one flat face towards the outside: across a hole at its filling's plane, and across a shaft or an oculus at the surface of the floor or roof it opens through. With the caps and the closed fillings, the `outside` faces alone show no way into the building.

### Exterior drawings

`buildExteriors` produces two drawings of a precinct. Both use `context.exterior` set to `true`. The look must represent each exterior placement at both levels, including finials and courses. The near model retains the reveals and supplies dark backing at the back of windows and vents. Doors need closed leaves. A gate in a free-standing wall retains both faces and its opening through the wall.

In the middle-distance model, a filling between the outside and an enclosed space has `hole.surface` set to `true`. Its wall is continuous. The frame origin sits 35 mm in front of that wall and the filling sits at zero inset. A pointed head has a single chord on each side. A look can draw a painted window and surround here. Every middle-distance material must be opaque.

A look gives a floor or the ground one material for both drawings, and the builder makes it opaque in both, since the earth beneath it is not drawn. Water therefore looks solid. The material keeps its name. If it blends uniformly by its `opacity`, its colour is mixed with that of `earth`, as though the surface were seen over earth, and its emission is multiplied by the opacity. If either material has a texture, the colour stays as it is. A material whose `alpha` is `opaque` is left as it is, whatever its opacity. A material is an error if its `alpha` is `mask`, or `blend` with a texture, or if it blends and a wall or a kind uses it too in the same drawing, even under another name for the same object.

The exterior builder supports enclosed rooms, open-air terraces and outdoor rooms. A room is an outdoor room where any part of an open edge or an arcade bay leads outdoors, such as the space above a low wall or beside a mass. A wall or a mass that rises to the ceiling along the whole edge closes the room, though the loft above can still be open. A room is also an outdoor room where it opens into such a loft over a wall. It can be a porch, a gate passage or a cloister walk, and can have a flat ceiling, a vault or a ceiling of `"roof"`. Both drawings keep everything in it that can be seen from outdoors: the floor, the walls up to the ceiling, vault or roof, and the underside of whichever covers it. Where the room's slab is clear of the ground and no other room is beneath it, they also keep the walls that stand beneath the slab. The middle-distance model leaves out walls and roof undersides that only an enclosed room or a closed loft can see.

A look makes these undersides at both levels. In an exterior drawing, a roof facet has `below` set to `outside` when any part of its underside can be seen from outdoors, even if the rest of the facet covers an enclosed room or a loft. A vault's `open` also includes each edge where an arcade bay or an unfilled opening between two outdoor places rises above the springing. Where a loft can be seen over a lower ceiling or vault, from a room with a higher ceiling or none, the builder adds a `cap` that faces up at the `top` of that ceiling. A vault and its cap stop at the face of a wall that ends below the vault's `top`, so the space over that wall is open to the loft.

Where a roof, a floor or a cap lies on the face of a wall or a mass, and faces the same way, both drawings leave out that part of the wall or mass. The two would flicker if both were drawn.

In the [podium temple](../../examples/podium-temple.building.json), the outdoor stair passes through an altar terrace to a colonnaded porch. In the [priory](../../examples/priory.building.json), the gate passage and the four cloister walks retain their paving, ceilings and walls at both distances. The shell cuts each arcade bay through the wall and lines the opening. The look supplies its supports and can add mouldings. At middle distance the shell uses two chords for an arched head.

What surrounds a plot meets both drawings along one line, so the middle-distance model divides a curved side of the plot into the same segments as the near model. It decides this for each 22.5° of a circle, which is one segment at `reduced` and three at `full`. The segments start at fixed angles, so where only part of a curve is divided finely, the two parts meet at a shared point. These curves are divided finely:

- the plot's outline, and the faces, lying beyond it, of the walls that stand on it;
- a curve that shares any part of those 22.5° with one that is divided finely, such as the face of a wall or a mass along the edge, or that lies within it by less than the depth of the segments at `full`, which is about 2 mm for each metre of its radius;
- a curve whose single segment would cross one that is divided finely, such as that of a wall just inside the edge;
- the other face of a wall with a face that is divided finely, so that the wall keeps its thickness.

Every other curve has the segments of `reduced`, including the far side of a mass that stands on the edge.

Openings into enclosed rooms must be straight, filled and outward-facing. The same rule applies to an opening into a closed loft, which gets the same backing at full detail and the same continuous wall at middle distance. An opening between two outdoor places can be unfilled, or have a filling that is opaque at middle distance, but not glass. Shafts must be internal and filled. Roofs must have no overhangs, dormers, walkable surfaces or oculi. The two drawings include the above-ground plot surfaces. They omit the block of earth below the plot. Ground at height 0 is taken to surround the plot, so a floor below that height has a side that faces it where it reaches the plot's outline. Their wall subdivisions can differ because adjacent coplanar faces can share a single panel.

The [landmark export](landmark.md#exterior-drawings) also requires backing at full detail and checks the same exterior features at both levels. Its requirements for lamps, finials and other visible fittings apply even when a general reduced look may omit them.

## The builder's output

```ts
type ParseResult<T> =
  { ok: true; file: T } | { ok: false; findings: Finding[] };
function parseBuilding(input: unknown): ParseResult<BuildingFile>;

type ResolveResult =
  | { ok: true; building: BuildingModel; findings: Finding[] }
  | { ok: false; building: BuildingModel; findings: Finding[] };
function resolve(file: File.BuildingFile): ResolveResult;

type VisitFloor = (region: FloorRegion) => void;
function layOut(
  building: BuildingModel,
  lod: Lod,
  visitFloor?: VisitFloor,
): Layout;
function build(building: BuildingModel, look: Look, lod: Lod): Model;
function buildExteriors(
  building: BuildingModel,
  look: Look,
): ExteriorPair;

interface ExteriorPair {
  near: Model;
  mid: Model;
}

interface Layout {
  exterior?: boolean;
  lod: "full" | "reduced";
  buffers: Record<string, MeshData>;
  pieces: LayoutPiece[];
  placements: Placement[];
  wallFaces: LayoutWallFace[];
}

interface LayoutWallFace {
  face: WallFace;
  pieces: number[];
  ordinaryPerimeter: [Vec3, Vec3][];
  ordinaryPerimeterSource: string;
}

interface LayoutPiece extends Piece {
  wallPart?: WallPart;
}

interface Model {
  lod: "full" | "reduced";
  materials: Record<string, Material>;
  buffers: Record<string, MeshData>;
  pieces: Piece[];
  missing: MissingKind[];
}

interface MissingKind {
  feature: string;
  kind: string;
  wall?: Pick<WallFace, "face" | "side" | "frame">;
  reason: { type: "absent" } | { type: "threw" | "invalid"; message: string };
}

interface MeshData {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  colours: Float32Array;
  indices: Uint32Array;
}

type ShellPart =
  | "wall"
  | "party"
  | "reveal"
  | "floor"
  | "area"
  | "riser"
  | "ceiling"
  | "slab"
  | "cut"
  | "cap"
  | "mass"
  | "ground"
  | "earth";

interface Piece {
  feature: string;
  facingSpace?: string;
  part: Group | ShellPart;
  kind?: string;
  fallback?: true;
  material: string;
  side: Side;
  start: number;
  count: number;
}
```

On success, `parseBuilding` returns a `BuildingFile` in `file`. `resolve` takes that file and returns a `BuildingModel` in `building`, along with its findings. `layOut` and `build` take that model. `Lod` is `"full" | "reduced"`. `build` lays the building out, applies the look's materials and wall dressings to the shell, and has the look make each placement.

`buffers` holds one buffer for each material that has faces, with the layout of a `MeshBuffer`. Positions and normals are in the model's frame: the plot's frame, or the building's when one building is built alone. `materials` holds the materials that have faces, under the same names.

`missing` gives the kind and feature once for each pair for which the builder falls back. `absent` means the look has no matching kind or material mapping. `threw` carries the error message from `make` or `dress`. `invalid` describes the failure in the faces or dressing supplied by the look, including a failure in a finish's `uv` or `colour` function. A failed dressing leaves the ordinary wall face in place. For a dressing failure, `wall` identifies the first affected face, its visibility mark and its frame.

A piece is a run of triangles in one material's buffer: `count` indices starting at `start` in `indices`. Every triangle is in exactly one piece.

- `feature`: the identifier of the feature the piece belongs to. One feature may have several pieces, in several buffers.
- `facingSpace`: on a wall between buildings, the identifier of the space the face looks into.
- `part`: what the piece is. For a kind the look made, it is the placement's group. For the shell, it is one of the parts listed below.
- `kind`: for a made kind, its full name.
- `fallback`: present on a piece the builder makes in place of a missing placement kind. An ordinary shell face retained after a failed dressing keeps its ordinary attribution.
- `side`: the piece's mark.

The shell's parts belong to these features:

- `wall`: the wall, by its identifier or its derived name, or the shaft whose barrier it is.
- `party`: the party wall whose far face it is.
- `reveal`: the opening whose hole it lines, or the bay of an arcade.
- `floor`: the space, or the floor area, whose floor it is.
- `area`: the floor area whose sides they are.
- `riser`: the space with the higher floor.
- `ceiling`: the space whose flat ceiling it is.
- `slab`: the space whose floor the slab carries, for the slab's edge and for its underside over the open air.
- `cut`: the shaft, or the space or roof whose oculus it is.
- `cap`: the opening or shaft it closes, the space or roof whose oculus it closes, or the space whose ceiling it covers in an exterior drawing.
- `mass`: the mass, or for a podium the space that stands on it.
- `ground`: the file.
- `earth`: the file, for the earth's sides and bottom and the faces of the earth across open edges.

The builder lays the ordinary shell's texture coordinates out in metres: along a wall's face or a side of the earth and up it from height 0, and by plan position on a floor, a ceiling, the ground and the earth's bottom. For a material with a texture it divides them by `texture.metres`. The ordinary shell's vertex colours are `[1, 1, 1]`. A wall dressing can supply its own texture coordinates and vertex colours for each finish.

### The layout

`layOut` uses no look. The optional `visitFloor` callback receives each floor region as the builder lays it out. Each shell buffer is named for what gives its faces their material, as `construction:masonry.rubble`, `surface:earth`, `ceiling` or `earth`. Its texture coordinates are in metres. `placements` holds every placement `build` would pass to a look.

`wallFaces` describes the surfaces eligible for dressing. Each record's `face` describes the surface, and its `pieces` are indices into `Layout.pieces`. The layout includes the ordinary shell in full, including the triangles indexed by those records.

`ordinaryPerimeter` holds the boundary segments of the record's ordinary pieces as `layOut` produced them, in world coordinates at mesh precision, with internal seams removed. `ordinaryPerimeterSource` records the perimeter and the indexed geometry it describes so `buildLayout` can check their consistency. A caller that changes the ordinary pieces or their geometry must recompute the layout rather than reuse the record.

A piece of a wall or its openings gives its `wallPart` where the construction can supply a material for that part. This leaves its `feature`, `part` and `side` unchanged. A sill, for example, has `wallPart` `sill` and `part` `reveal`, and belongs to the opening.
