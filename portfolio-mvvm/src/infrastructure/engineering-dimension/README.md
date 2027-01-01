# Engineering Dimension (intro stage)

The portfolio's opening pinned scene is **Engineering Dimension** — a Blood-first
architectural visualization rendered with raw WebGL2. It replaces the former
Three.js galaxy.

## Files

```
blood/main.blood          Blood source: procedural geometry, materials, lights, camera
blood/package.blood       Blood package + WASM FFI symbol list
blood/scene.wasm          Compiled Blood cdylib (wasm32-unknown-unknown)
blood/ENGINEERING_DIMENSION.md  Standalone prototype notes for the scene
scene.ts                  GENERATED: base64 embed of blood/scene.wasm
EngineeringDimensionStage.ts  WebGL2 renderer core + scroll/pointer controller
```

`scripts/embed-scene.mjs` (in the project root) regenerates `scene.ts` from
`blood/scene.wasm`, so the scene ships inside the JS bundle and needs no fetch.

## Rebuilding the Blood scene

The authoring project lives at `Documents/engineering-dimension` (Blood 0.0.28):

```powershell
# inside Documents/engineering-dimension, with Blood + toolchain configured
blood check
blood build --target wasm32-unknown-unknown --emit cdylib -o web\scene.wasm
```

Then copy the results into the portfolio and re-embed:

```powershell
$dest = "src/infrastructure/engineering-dimension/blood"
Copy-Item "..\..\engineering-dimension\src\main.blood" "$dest\main.blood" -Force
Copy-Item "..\..\engineering-dimension\web\scene.wasm" "$dest\scene.wasm" -Force
node scripts/embed-scene.mjs
```

## How it is wired into the page

- `src/infrastructure/services/ModelSection.ts` owns the pinned `.model-stage`:
  ScrollTrigger maps scroll progress to the stage controller, drives the fade
  to black and triggers the hero reveal.
- Scroll choreography (fractions of the pinned timeline, `STAGE_CHOREOGRAPHY`):

  | Progress | What happens |
  | --- | --- |
  | `0 → 0.80` | Full camera traversal through the scene (scroll-driven, reversible) |
  | `0.80 → 0.885` | Scene fades to a pure black screen (`.model-veil`) |
  | `0.888 → 0.975` | Hero transitions in from black (GSAP reveal, staggered content) |
  | `0.975 → 1.0` | Intro complete; navigation tab bar becomes visible |

  **Hero stop:** reaching the end of the pin (the hero frame) does not roll
  straight into the page. Scrolling past the hero is held — wheel, touch,
  scroll keys and scroll overshoot are clamped at the hero — until the reveal
  animation has completed **and** the hero portrait, badges and fonts are
  loaded (5 s safety cap). The stop then releases and scrolling continues into
  the next section. Scrolling back up into the scene always works and re-arms
  the stop for the next pass.

  Scrolling back reverses everything: the hero dissolves, the screen returns to
  black, then the scene fades back in at the reversed camera position.

- `prefers-reduced-motion`: the WebGL stage and pin are skipped entirely; the
  hero is rendered statically with navigation available.

## Scene (Blood)

All geometry, materials, lights and the camera path come from
`blood/main.blood` (387k vertices, ~83.5 KB WASM):

- **Ring first** — the polished champagne-gold band is unobstructed from every
  camera position, shouldered by a cool satin-titanium liner and rim, radial
  clamps, eight titanium collars and a single luminous inner filament. Three
  solid brushed-gold/titanium orbital bands and two restrained luminous
  exo-arcs orbit it; a distant halo sits far behind.
- **Connected, grounded architecture** — bridges are deep box-girder sweeps with
  a smoked-glass deck, an underside keel, solid graphite parapets with gold cap
  rails and one handrail per side; every platform stands on twin tapered piers
  (flared capitals, plinth pads, slim gold collars); the ring dais is carried by
  a stepped plinth with gold datum, titanium belt and buttress fins; monoliths
  sit on pedestals and gateways are solid post-and-lintel frames. The two upper
  platforms connect to the dais by symmetric cantilever sweeps that arc around
  the ring plane, framing it rather than crossing it.
- **Materials** — distinct polished gold, brushed gold, satin titanium, dark
  titanium, graphite, smoked black glass, smoked glass solids, monolith and
  distant stone, plus emissive flow/seam materials. Key and point lights are a
  warmer champagne rather than amber.
- **Camera** — a seven-key Catmull-Rom path evaluated purely from scroll: an
  elevated establishing overview, a glide between the monoliths over the hub,
  then a close approach passing the cantilevers to frame the ring. Mouse
  parallax is subtle (±0.8 / ±0.4); scroll remains reversible and deterministic.
  Portrait viewports use a 0.86× path and a wider lens so the full ring still
  frames at the end of the approach.

## Controls

- Scroll / trackpad / touch drag: traverse the scene (reversible).
- Mouse move: subtle camera parallax.
- Reduced motion: no pin, no animation.

## Renderer summary

Raw WebGL2, no Three.js:

- **PBR** (GGX): procedural roughness map (patina + directional brush streaks),
  procedural **normal mapping** from a world-space detail height field, metallic
  Fresnel, 6 point lights + key light, hemisphere ambient.
- **Planar reflection** pass for the polished base floor (mirrored camera, half
  resolution, clipped at the floor plane, blurred/rippled with the procedural
  normal), layered over the analytic environment reflection of the ring.
- **Volumetric fog**: ray-marched single scattering (10 steps) with drifting
  wisps, a champagne-toned ring pocket and low mist, stopped at scene depth.
- **Fresnel rim light** for silhouette separation (champagne metals, cool glass
  and graphite).
- **Environment**: dark studio dome with a neutral-champagne key softbox, a
  stronger cool blue rim softbox for titanium/glass separation, a broad hall
  fill, ceiling strips for satin metals and the analytic reflection of the ring.
- **PCSS soft shadows** from a 4096² auto-fitted shadow map, **dual-radius AO**
  (broad 1.3 / contact 0.34, strengths 1.15 / 1.35, 12 + 8 taps), **MSAA 4×**
  (deterministic hardware anti-aliasing; a TAA prototype was removed because
  thin high-contrast emissive rails shimmered under per-frame jitter), **DOF**
  (8 taps, relaxed near blur), **emissive bloom** (threshold 1.05, strength
  0.30), **ACES tonemap** at exposure 1.08, exp² depth fog, darker neutral
  backdrop glow, gentle grade, vignette and grain.
- Not applicable to this scene and intentionally skipped: subsurface scattering
  (no translucent organic materials) and water caustics (no liquid surfaces).

Quality tiers (`high` / `medium` / `low`) scale render pixels (2.4M / 1.7M /
1.0M) and DPR caps (1.75 / 1.5 / 1.0), MSAA samples (4 / 2 / 0), shadow-map
size, DOF, planar-reflection resolution (0.45 / 0.35 / off) and volumetric
strength. Rendering pauses while the hero is revealed or the stage is off-screen.

**Performance:** value noise is baked into a 64³ 3D texture (one fetch instead
of 8 hashes per vnoise); normal mapping and fine streaks use a distance LOD;
volumetric fog is ray-marched at half resolution in its own pass; the planar
mirror pass is skipped when the floor is off-screen, runs at 0.45×/0.35× and
does no shadow lookups; point lights past 51 units and DOF taps beyond 8 are
skipped; SSAO runs 12 + 8 taps; WebGL rendering is capped at ~60 fps; adaptive
resolution samples frame intervals once per second and scales the pixel budget
between 0.72× and 1.0× (step down only below ~42 fps; disabled on software GL /
capture tooling so screenshots stay full resolution). The unused Three.js
service was removed, cutting the JS bundle from ~774 KB to ~330 KB.

## Debug hook

`window.__introStage()` returns the current scroll trigger progress, the
smoothed stage progress, quality tier, canvas size, `renderScale` / `adaptive`
state and active WebGL features (MSAA / HDR / AO / DOF / planar / volumetric /
shadow format), plus the hero‑stop state
(`heroStop.eligible / ready / revealDone / assetsLoaded`). Read-only; used by
the screenshot checks.
