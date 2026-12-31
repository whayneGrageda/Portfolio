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

  Scrolling back reverses everything: the hero dissolves, the screen returns to
  black, then the scene fades back in at the reversed camera position.

- `prefers-reduced-motion`: the WebGL stage and pin are skipped entirely; the
  hero is rendered statically with navigation available.

## Controls

- Scroll / trackpad / touch drag: traverse the scene (reversible).
- Mouse move: subtle camera parallax.
- Reduced motion: no pin, no animation.

## Renderer summary

Raw WebGL2, no Three.js: PBR (GGX) with procedural material variation,
procedural environment with an analytic reflection of the ring, 4096²
auto-fitted PCSS soft shadows, dual-radius screen-space AO (broad + contact),
4× MSAA HDR pass, DOF, soft bloom, ACES tonemap, atmosphere and warm backdrop
glow. Quality tiers (`high` / `medium` / `low`) scale render pixels, MSAA
samples, shadow-map size and DOF. Rendering pauses while the hero is revealed
or the stage is off-screen.

## Debug hook

`window.__introStage()` returns the current scroll trigger progress, the
smoothed stage progress, quality tier, canvas size and active WebGL features
(MSAA / HDR / AO / DOF / shadow format). Read-only; used by the screenshot
checks.
