# Engineering Dimension

A standalone, interactive architectural visualization: a deep-black sci-fi
sanctum built around a monumental champagne-gold dimensional ring, graphite
platforms carried on piers, sweeping spline bridges and cantilevers, impossible
staircases, grounded monolith towers and suspended smoked-glass solids fading
into cool graphite haze with a warm pocket behind the ring.

The scene is **Blood-first**: `src/main.blood` procedurally generates every
vertex, material parameter, light and camera matrix. The browser shell only
draws what Blood returns, using raw WebGL2 (no Three.js or other 3D library).

## Open

Open `web/index.html` directly in a modern browser (it embeds the compiled
WASM module, so `file://` works with no server), or serve the folder:

```powershell
npx serve web
```

### Interaction

| Input | Effect |
| --- | --- |
| Scroll wheel / trackpad | Travelling camera along the curved approach path (reversible) |
| Mouse move | Subtle parallax shift of camera and view target |
| Arrow keys / PageUp / PageDown / Space | Step camera along the path |
| Home / End | Jump to start / end of the path |
| Touch drag (vertical) | Traverse the path; horizontal drag nudges the view |

The HUD shows the title, a scroll-progress rail and a minimal hint; there is no
site chrome, navigation or content beyond the visualization.

## Build

Prerequisites: Blood 0.0.28 (with the `wasm32-unknown-unknown` toolchain) and
Node.js (only for embedding the WASM bytes). The current scene is 387,108
vertices (83,543-byte WASM, 13 floats/vertex).

```powershell
# from this folder, with blood on PATH and BLOOD_CC / BLOOD_CPU configured
blood check
blood build --target wasm32-unknown-unknown --emit cdylib -o web\scene.wasm
node tools\embed-wasm.cjs     # writes web\scene-wasm.js from web\scene.wasm
```

Or run `tools\build.ps1`, which performs all three steps.

`web/scene-wasm.js` is generated: it is the base64 of `web/scene.wasm`, which is
why the prototype runs from `file://` without fetch or a bundler.

## Architecture

```
src/main.blood        Procedural scene, materials, lights, camera (Blood)
web/index.html        Canvas + minimal HUD
web/renderer.js       WebGL2 renderer, shaders and interaction
web/scene.wasm        Compiled Blood cdylib (WASM)
web/scene-wasm.js     Generated base64 embed of scene.wasm
tools/embed-wasm.cjs  WASM -> JS embed step
tools/build.ps1       One-shot check + build + embed
```

### Blood scene (`src/main.blood`)

- **Beveled primitives** — `add_rbox_axes` builds six inset faces, twelve
  quarter-round edge strips and eight spherical corner patches with smooth
  normals (1–3 bevel segments for different levels of detail).
- **Dimensional ring (focal hierarchy)** — one continuous polished-champagne
  rounded-rectangle band (radius 11.62) is the brightest, cleanest form in the
  frame. It is shouldered by a cooler satin-titanium inner liner and outer rim,
  linked by 24 graphite radial clamps and 8 titanium collar clamps, with a
  single fine luminous filament on the inner edge. Three tilted **solid orbital
  bands** (swept rounded sections, not wires) and two restrained luminous
  exo-arcs orbit it; a distant halo sits far behind at z = -86. The cradle seats
  the ring on the dais.
- **Bridges** — swept deep graphite box-girder decks (rounded profile, underside
  keel), inset smoked-glass walking surface, one brushed-gold rim belt, two
  inlaid light lines, a solid low graphite parapet with a brushed-gold cap rail,
  and one slim handrail per side on titanium posts. Four spans form the journey:
  the S-curve approach bridge, the hub→dais bridge, and a symmetric pair of
  **cantilever sweeps** that arc outside the ring plane from the upper platforms
  down onto the dais — framing the ring from every camera position instead of
  crossing its face.
- **Staircases** — smoked-glass treads with rounded nosings and recessed
  graphite carriers, a restrained luminous nosing strip, graphite **stringer
  blades** with a slim gold reveal, and one continuous handrail per side on
  titanium posts. The looping staircase climbs from the approach platform to
  the upper-left platform; the curved staircase links the lower-right platform
  to the hub.
- **Platforms, piers & plinth** — rounded graphite plinths with smoked-glass
  decks, wrap-around brushed-gold and dark-titanium belt tubes, inlaid
  perimeter light lines, quiet underglow and deep ribs. Every platform above the
  base plane stands on **twin tapered piers** with flared capitals, plinth pads
  and slim gold collars. The ring dais is carried by a **stepped monumental
  plinth** with a gold datum line, titanium belt and seven buttress fins.
- **Monoliths, gateways, canopies & solids** — monolith towers sit on their own
  pedestals and carry a recessed front channel with a dim flush light thread,
  an offset gold datum band and a titanium lower reveal. Gateways on the side
  and distant terraces are solid architectural frames (posts, base blocks,
  lintel, gold cap, warm underside inlay), not tube outlines. Canopies are thick
  roof slabs with a deep central spine, gold fascia and four tension rods rising
  into the dark. Smoked-glass octahedra with brushed-gold ribs hang on taut
  cables around the ring. Flush, wide champagne seam strips mark the distant
  towers so they stay continuous at range.
- **Materials** — polished champagne gold (ring), brushed gold (rails, belts,
  reveals), satin titanium (cool hardware, liner, piers), dark titanium,
  graphite and deep graphite (structure), smoked black glass (decks), smoked
  glass solid (suspended solids), monolith and distant stone, plus emissive
  flow/seam materials. All parameters are per-vertex; the base floor keeps the
  exact metal/roughness pair (0.42 / 0.15) the renderer uses to detect it for
  the planar mirror.
- **Camera** — a Catmull-Rom path through seven evenly spaced keys, evaluated
  purely from the scroll position (and the small time term the host cancels):
  an elevated establishing overview of the whole complex, a glide between the
  monoliths over the hub toward the ring, and a close approach that passes
  beside the flanking cantilevers to frame the ring. Mouse parallax is subtle
  (±0.8 lateral, ±0.4 vertical); the time-based drift is only ±0.09. Portrait
  viewports (aspect < 0.95) use a 0.86× path and a wider 1.25 rad lens so the
  full ring still frames at the end of the approach.
- **Lighting** — a warm champagne key directional light (front-left, high) plus
  six local lights (ring core, hub, approach, two upper platforms, far halo).
- **Exports** — `scene_vertex_count`, `fill_scene`, `fill_lights`,
  `update_camera` (the WASM ABI is declared in `package.blood`).

### Renderer (`web/renderer.js`)

- Single interleaved VBO (13 floats/vertex: position, normal, colour,
  metal/rough/emission, flow coordinate); 387k vertices, one draw call per pass.
- **PBR** GGX specular + Lambert diffuse, metallic Fresnel, 16 procedural point
  samples and a hemisphere ambient term.
- **Procedural roughness map + procedural noise** — world-space value noise drives
  albedo patina, a procedural roughness map (gentle patina breakup, directional
  brushed streaks on metals) and low-frequency colour variation; kept smooth so
  nothing sparkles or aliases in the distance.
- **Procedural normal mapping** — a finite-difference gradient of a world-space
  detail-height field is projected onto the tangent plane and applied as a bump
  normal: brushed metals get micro-grooves, polished glass a faint waviness,
  rough surfaces stay calm. No textures are used.
- **Planar reflection** — the polished base floor gets a true mirror pass: the
  architecture above it is rendered from a mirrored camera (half resolution,
  clipped at the floor plane) into a float target, projected in the floor shader,
  softened with a small blur kernel and rippled by the procedural normal, on top
  of the analytic ring reflection used by every other surface.
- **Procedural environment** — a dark studio dome with a neutral-champagne key
  softbox, a stronger cool blue rim softbox (tonal separation for titanium and
  glass), a broad hall fill, ceiling strips for satin surfaces, and an
  **analytic reflection of the dimensional ring** (plane `z = -31`) so glass
  decks and metals pick up the ring's gold band and luminous filament.
- **Volumetric fog** — a ray-marched single-scattering pass in the composite:
  thin ambient haze, a warm ring pocket and low mist, each sample lit by the ring
  core and hall bounce with transmittance and drifting wisp modulation, stopped
  at scene depth so architecture occludes the glow correctly. The scatter tone
  is champagne rather than amber so the aperture keeps a dark, deep centre.
- **Fresnel rim light** — an explicit view-dependent rim term (champagne on
  metals, cool neutral on glass/graphite) lifts silhouettes from the black hall.
- **Not applicable / skipped** — subsurface scattering (no organic or frosted
  translucent materials) and water caustics (no liquid surfaces in this scene).
- **Shadows (PCSS)** — a 4096² shadow map is auto-fitted to the architecture
  bounds and rendered once (static key light). A wide blocker search estimates
  the occluder distance, then a variable-radius disc filter produces the
  penumbra: crisp at contact, broad and soft with distance. Depth is stored in
  a hardware-filtered R32F target when supported, with a depth-texture fallback.
  Normal-offset lookups plus slope-scaled depth bias remove acne/peter-panning.
- **Ambient occlusion** — a half-resolution depth-based pass writes two
  channels: broad cavity occlusion (1.3-unit radius, strength 1.15) and a short
  contact channel (0.34-unit radius, strength 1.35) for creases, intersections
  and grounding. AO modulates diffuse, ambient and indirect/specular separately,
  so it grounds geometry without turning shadows muddy.
- **Anti-aliasing (MSAA 4×)** — deterministic hardware multisampling on the HDR
  main pass, resolved to a sampleable texture (graceful fall-backs: fewer
  samples, single-sample target or 8-bit AOVs). TAA with sub-pixel jitter was
  prototyped and removed: on this thin, high-contrast emissive geometry the
  per-frame sample flips caused edge shimmer, and MSAA is stable and crisper.
- **Atmosphere & post** — exp² depth fog with a cool dark tone and a restrained
  warm pocket around the ring, a darker neutral backdrop glow behind the ring,
  subtle depth of field focused on the ring (near blur relaxed so foreground
  architecture stays legible), two-step soft bloom (threshold 1.05, strength
  0.30), ACES tonemapping at exposure 1.08, a gentle grade (saturation 1.05,
  light 0.10/0.90 contrast curve), vignette and fine grain. Tuned to avoid
  excessive fog, bloom, sharpening or contrast.
- **Camera** — critically damped spring smoothing (no overshoot) on scroll and
  mouse input; Blood evaluates the camera from the eased values each frame.

### Performance

- **Baked 3D noise** — value noise is precomputed into a tileable 64³ R8 3D
  texture; the main shader fetches it (one trilinear sample) instead of hashing
  8 corners per `vnoise`.
- **Distance LOD** — procedural normal mapping and fine noise / brush streaks
  fade out beyond ~30–44 units, removing sub-pixel detail and shimmer.
- **Half-resolution volumetric fog** — ray-marched in its own half-res pass; the
  composite only samples the result with one bilinear fetch.
- **Planar reflection gating** — the mirror pass is skipped when the polished
  floor is off-screen, runs at 0.45× resolution and skips PCSS shadow lookups
  (all non-temporal savings; no frame-lagged reflection reuse).
- **Light & post trims** — point lights beyond 51 units are skipped, DOF uses 8
  taps, SSAO uses 12 + 8 taps, bloom stays at half resolution.
- **60 fps cap** — on high-refresh displays WebGL rendering is throttled to
  about 60 fps.
- **Adaptive resolution** — real frame intervals are sampled once per second;
  the pixel budget scales between 0.72× and 1.0× of 2.4 M (step down 8% below
  ~42 fps, step up 5% above ~52 fps, with a cool-down) and the DPR cap is 1.75.
  Disabled on software rasterisers (SwiftShader / llvmpipe) and with
  `?fixedres` so captures stay full-res.

### Debug hooks

- `?exposure=1.4` overrides the composite exposure (0.2–6) for inspection;
  `?novol` and `?noplanar` disable the volumetric fog / planar floor reflection
  for A/B diagnostics; `?fixedres` disables adaptive resolution.
- `window.__engdim.info()` reports targets, active features (MSAA/AO/DOF/planar
  reflection/volumetric fog/shadow map format/fitted shadow bounds) and camera
  state.
- `window.__engdim.setScroll(value, immediate)` / `setMouse(x, y, immediate)`
  set input deterministically for automated screenshots.

## Visual checks

Captured from the headless SwiftShader pipeline at 1440×900 (file://):

- default view (`scroll = 0.28`)
- establishing overview (`scroll = 0`)
- mid-glide / approach (`scroll = 0.2`, `0.4`, `0.6`)
- ring close-up (`scroll = 0.78`)
- portrait 430×900 layout
- `?exposure=3.0` diagnostic captures used to inspect shadow softness, AO and
  the absence of acne or peter-panning
