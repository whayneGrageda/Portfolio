# Portfolio section order and galaxy simplification

Date: 2026-11-29

## Intent

Make the galaxy the opening scroll moment, then reveal the existing profile hero. Remove the engineering-philosophy section and strip the galaxy scene down to pure galaxy motion. Add two small interaction cues: a one-shot scroll hint in the galaxy and a compact header tab bar that appears once scrolling stops.

## Goals

- Page order becomes: nav → galaxy → hero/profile → about → experience → projects → skills → education → contact → footer.
- Galaxy stage stays full viewport width and transparent; page background remains `#0E0E0E`.
- Galaxy contains only galaxy particles, deep field, anchored stars, camera push-in, pointer parallax, and a fade at the end. No git graph, nodes, tubes, labels, kicker, or title.
- The existing hero keeps the portrait background (`bgkoto.png`), `FULL STACK DEVELOPER`, the supplied copy, and `View Projects` / `Contact Me`.
- A bottom-centered `Scroll down` hint in the galaxy disappears on the first scroll.
- After scrolling stops, the full-width header gives way to a compact centered tab bar.

## Non-goals

- No new 3D assets, `.glb`, React, or R3F.
- No global motion service, marquee, counters, card shine, or section wipes.
- No git operations, commit, push, PR, or merge.
- No changes to `main.css` unless a tiny supporting rule is unavoidable; portrait and hero copy stay as they are.

## Constraints

- Existing stack: TypeScript, Vite, raw Three.js, GSAP ScrollTrigger.
- Local build only. Verification is `npm run build` plus browser check at `http://127.0.0.1:5174/`.
- Respect `prefers-reduced-motion`: no parallax or scroll-driven camera motion; show final visible state without animation.
- Kinetic section and its CSS are no longer referenced after this change.

## Approaches considered

1. **In-place reorder and simplify (chosen).** Move the existing `renderModelSection()` call above the hero, remove the kinetic wiring, and delete the graph/text code from `ModelSection.ts`. This reuses all working galaxy and hero code, keeps the diff small, and preserves the pinned ScrollTrigger behavior.
2. **Rewrite the galaxy scene as a new module.** Would clean the file but risks losing tuned particle, camera, and fade values. Rejected because the current galaxy already matches the accepted direction.
3. **Keep KineticSection mounted but hidden.** Rejected because the user asked for the section to be removed; dead DOM and ScrollTriggers would remain.

## Decided implementation

- `HomeView.ts`
  - Remove all KineticSection imports, render, init, and destroy calls.
  - Render `renderModelSection()` immediately inside `<main>` before `renderHeroSection()`.
  - Add a compact tab bar to `renderNavigation()` with Home, Projects, and Contact links. Reuse `.nav-link` and `data-section` so existing click and scroll-spy logic works.
  - Add a debounced scroll handler: when `scrollY > 40` and scrolling has been idle for about 180 ms, show `.nav-tabbar` and hide `.portfolio-nav`; on fresh scroll, reverse. Clean up on dispose.

- `ModelSection.ts`
  - `renderModelSection()` returns only `section.model-stage > div.model-canvas` plus the scroll hint.
  - Delete `createGitMerge`, `createLabelTexture`, `labelTextures`, all git graph arrays/materials/tweens, and reduced-motion graph setup.
  - Remove `.model-kicker` and `.model-line` queries and their timeline tweens.
  - Keep galaxy, deep field, anchored stars, textures, camera poses, resize/layout, pointer parallax, visibility loop, and teardown.
  - End the timeline with the galaxy fading to zero so the hero appears as the pin releases.
  - Add a one-time passive `scroll` listener that fades and removes the hint after the first scroll; clean it up in `destroyModelSection()`.

- `model.css`
  - Keep stage/canvas rules and the existing full-bleed `100vw` / `calc(50% - 50vw)` fix.
  - Remove unused `.model-inner`, `.model-kicker`, `.model-title`, `.model-line`, and their responsive overrides.
  - Add styles for `.model-scroll-hint` and its arrow.

- `main.ts`
  - Remove the `kinetic.css` import.

- Deleted files
  - `src/infrastructure/services/KineticSection.ts`
  - `src/styles/kinetic.css`

## Builder notes

- Preserve the existing hero copy verbatim.
- Preserve the eight commit-hash strings only if the graph returns in a later request; for now they are intentionally removed with the graph.
- Verify no horizontal overflow at 390px and that the scroll hint does not block pointer input.
- Verify the tab bar appears only after scroll stops and that nav links still scroll to their sections.
