# Engineering Dimension

A standalone, interactive architectural visualization: a deep-black sci-fi
sanctum built around a monumental champagne-gold dimensional ring, floating
graphite platforms, sweeping spline bridges, impossible staircases and
suspended geometric monoliths fading into warm haze.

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
Node.js (only for embedding the WASM bytes).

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
- **Swept profiles** — the dimensional ring is a continuous rounded-rectangle
  band swept around the circle (plus brushed liner, satin-titanium rim, radial
  connectors, eight clamp collars and a luminous inner filament). Bridges are
  swept rounded deck profiles with inlaid glass tops and light lines; the
  cradle seats the ring on the dais.
- **Spline paths** — bridges follow Bezier curves with parallel frames; tube
  rails, posts, stair stringers, handrails and a continuous luminous thread are
  swept along those frames. Stair treads follow curved, looping paths.
- **Platforms** — rounded graphite plinths, smoked-glass decks, continuous
  wrap-around gold/titanium belt tubes, inlaid perimeter light lines, soft
  underglow and deep ribs.
- **Tied suspended elements** — canopies, octahedra and portal frames are
  anchored by cables, masts or platforms so nothing reads as randomly floating.
- **Materials** — polished champagne gold, brushed gold, satin titanium,
  graphite, smoked black glass, obsidian, plus dedicated emissive materials.
  All parameters are per-vertex.
- **Exports** — `scene_vertex_count`, `fill_scene`, `fill_lights`,
  `update_camera` (the WASM ABI is declared in `package.blood`).

### Renderer (`web/renderer.js`)

- Single interleaved VBO (13 floats/vertex: position, normal, colour,
  metal/rough/emission, flow coordinate); 280k vertices, one draw call per pass.
- **PBR** GGX specular + Lambert diffuse, metallic Fresnel, 16 procedural point
  samples and a hemisphere ambient term.
- **Procedural roughness map + procedural noise** — world-space value noise drives
  albedo patina, a procedural roughness map (patina breakup + directional brushed
  streaks on metals) and low-frequency colour variation; kept smooth so nothing
  sparkles or aliases in the distance.
- **Procedural normal mapping** — a finite-difference gradient of a world-space
  detail-height field is projected onto the tangent plane and applied as a bump
  normal: brushed metals get micro-grooves, polished glass a faint waviness,
  rough surfaces stay calm. No textures are used.
- **Planar reflection** — the polished base floor gets a true mirror pass: the
  architecture above it is rendered from a mirrored camera (half resolution,
  clipped at the floor plane) into a float target, projected in the floor shader,
  softened with a small blur kernel and rippled by the procedural normal, on top
  of the analytic ring reflection used by every other surface.
- **Procedural environment** — a dark studio dome with warm/cool softboxes, a
  broad warm hall fill, ceiling strips for satin surfaces, and an **analytic
  reflection of the dimensional ring** (plane `z = -31`) so glass decks and
  metals pick up the ring's gold band and luminous filament.
- **Volumetric fog** — a ray-marched single-scattering pass in the composite:
  thin ambient haze, a warm ring pocket and low mist, each sample lit by the ring
  core and warm hall bounce with transmittance and drifting wisp modulation,
  stopped at scene depth so architecture occludes the glow correctly.
- **Fresnel rim light** — an explicit view-dependent rim term (warm champagne on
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
  channels: broad cavity occlusion (1.3-unit radius) and a short contact channel
  (0.3-unit radius) for creases, intersections and grounding. AO modulates
  diffuse, ambient and indirect/specular separately, so it grounds geometry
  without turning shadows muddy.
- **Anti-aliasing (TAA)** — temporal anti-aliasing replaces MSAA: the projection
  is jittered by a sub-pixel Halton sequence each frame, the previous frame is
  reprojected through depth + previous VP (static scene → no motion vectors),
  clamped to a 3×3 neighbourhood and blended (0.11 new / 0.89 history). The
  main pass renders single-sample HDR, which removes 4× MSAA bandwidth cost.
- **Temporal planar reflection** — the floor mirror pass is re-rendered every
  other frame; on reuse frames the previous mirror image is sampled with the VP
  it was rendered with (the blur hides the one-frame lag).
- **Atmosphere & post** — exp² depth fog with a warm haze pocket around the
  ring, an atmospheric backdrop glow behind the ring, subtle depth of field
  focused on the ring, two-step soft bloom with a bright-pass threshold,
  ACES tonemapping, gentle warm grade, vignette and fine grain.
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
- **Planar reflection gating + temporal reuse** — the mirror pass is skipped
  when the polished floor is off-screen, is re-rendered only every other frame,
  runs at 0.45× resolution and skips PCSS shadow lookups.
- **Light & post trims** — point lights beyond 51 units are skipped, DOF uses 8
  taps, SSAO uses 12 + 8 taps, bloom stays at half resolution.
- **60 fps cap** — on high-refresh displays WebGL rendering is throttled to
  about 60 fps.
- **Sharpen** — a contrast-adaptive 4-tap unsharp mask in the composite restores
  edge crispness after TAA and at reduced internal resolution (strength 0.30,
  applied in HDR before DOF/bloom).
- **Adaptive resolution** — real frame intervals are sampled once per second;
  the pixel budget scales between 0.72× and 1.0× of 2.8 M (step down 8% below
  ~42 fps, step up 5% above ~52 fps, with a cool-down). Disabled on software
  rasterisers (SwiftShader / llvmpipe) and with `?fixedres` so captures stay
  full-res.

### Debug hooks

- `?exposure=1.4` overrides the composite exposure (0.2–6) for inspection;
  `?novol` and `?noplanar` disable the volumetric fog / planar floor reflection
  for A/B diagnostics; `?fixedres` disables adaptive resolution.
- `window.__engdim.info()` reports targets, active features (TAA/AO/DOF/planar
  reflection/volumetric fog/shadow map format/fitted shadow bounds) and camera
  state.
- `window.__engdim.setScroll(value, immediate)` / `setMouse(x, y, immediate)`
  set input deterministically for automated screenshots.

## Visual checks

Captured from the headless SwiftShader pipeline at 1440×900 (file://):

- default view (`scroll = 0.28`)
- approach overview (`scroll = 0`)
- ring pass-by (`scroll = 0.45`, `0.70`, `0.85`)
- portrait 430×900 layout
- `?exposure=3.0` diagnostic captures used to inspect shadow softness, AO and
  the absence of acne or peter-panning
