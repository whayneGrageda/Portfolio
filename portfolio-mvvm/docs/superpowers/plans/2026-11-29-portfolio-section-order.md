# Portfolio Section Order Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the galaxy the opening pinned scroll scene, reveal the existing profile hero next, remove the kinetic section and git graph, and add a one-shot scroll hint plus a compact tab bar after scroll stops.

**Architecture:** Keep the existing raw Three.js + GSAP ScrollTrigger modules. Reorder section calls in `HomeView`, simplify `ModelSection` in place, and reuse existing nav link handling for a small secondary tab bar. No new dependencies or frameworks.

**Tech Stack:** TypeScript, Vite, Three.js, GSAP ScrollTrigger, vanilla CSS.

**Spec:** `docs/superpowers/specs/2026-11-29-portfolio-section-order-design.md`

## Global Constraints

- No git commands. No commit, push, PR, or merge.
- Local build only. Verify with `npm run build`.
- Page ground stays `#0E0E0E`; galaxy stage stays transparent with no painted surface.
- Galaxy canvas remains full viewport width via `width: 100vw; margin-left: calc(50% - 50vw);`.
- No `.glb`, React, R3F, MotionService, marquee, counters, card shine, or section wipes.
- Preserve hero copy verbatim, including `FULL STACK DEVELOPER`, both paragraphs, and both buttons.
- Respect `prefers-reduced-motion`.
- Do not modify `main.css` except for the compact tab bar rules.

## Review Focus

- Cold load at 1920px: galaxy stage must start at x=0 and cover the full viewport width; test with browser `getBoundingClientRect()`.
- First scroll anywhere: galaxy scroll hint must fade out and never return; test with one `wheel`/scroll then inspect class removal or element removal.
- Scroll stop: compact tab bar must appear only after about 180 ms idle and `scrollY > 40`; test by scrolling, checking immediately, then after 250 ms.
- Pin release: hero must be the next visible section after the galaxy fade; test by scrolling past `+=300%` and checking the hero is in view.
- Reduced motion: galaxy must show final visible state with no graph and no camera motion; test with browser emulated `prefers-reduced-motion: reduce`.

---

### Task 1: Reorder sections and remove kinetic wiring

**Files:**
- Modify: `src/presentation/views/HomeView.ts:1-14`, `116-139`
- Modify: `src/main.ts:6-8`
- Delete: `src/infrastructure/services/KineticSection.ts`
- Delete: `src/styles/kinetic.css`

**Interfaces:**
- Consumes: `renderModelSection` / `initModelSection` / `destroyModelSection` from `ModelSection.ts`.
- Produces: page order with `renderModelSection()` before `renderHeroSection()`; no kinetic exports referenced.

- [ ] **Step 1: Remove kinetic imports and calls**

In `HomeView.ts`, delete the KineticSection import block, `destroyKineticSection()`, `${renderKineticSection()}`, and `initKineticSection()`. In `main.ts`, delete `import './styles/kinetic.css';`.

- [ ] **Step 2: Reorder sections**

Change the `<main class="portfolio-main">` body to start with `${renderModelSection()}` followed by `${renderHeroSection()}`, then the remaining sections in their existing order.

- [ ] **Step 3: Delete kinetic files**

Delete `src/infrastructure/services/KineticSection.ts` and `src/styles/kinetic.css`. Leave `EnduranceSection.ts` and `endurance.css` untouched because they are already unwired.

- [ ] **Step 4: Verify build and no stale references**

Run: `npm run build`
Expected: PASS. Then grep for `KineticSection` and `kinetic.css`; expected: no matches.

### Task 2: Strip galaxy scene to pure galaxy

**Files:**
- Modify: `src/infrastructure/services/ModelSection.ts:70-85`, `136-152`, `443-658`, `664-871`
- Modify: `src/styles/model.css:33-42`, `99-109`

**Interfaces:**
- Consumes: existing `renderModelSection` export and `destroyModelSection` teardown vars.
- Produces: `renderModelSection()` markup with only `.model-stage > .model-canvas` plus `.model-scroll-hint`; no `.model-inner`, `.model-kicker`, `.model-title`, `.model-line`, or git graph objects.

- [ ] **Step 1: Remove model copy from markup**

Replace `renderModelSection()` body with a section containing only `<div class="model-canvas" aria-hidden="true"></div>` and the scroll hint markup from Task 3. Do not render `.model-inner`.

- [ ] **Step 2: Delete graph code**

Remove `createGitMerge`, `createLabelTexture`, `labelTextures`, and every use of `git`, including scene add, layout positioning, reduced-motion setup, timeline tweens, edge draws, node materials, glow materials, and label materials.

- [ ] **Step 3: Delete copy animation code**

Remove `kicker` and `lines` queries, `gsap.set(kicker/lines)`, and their timeline tweens. Remove related `model.css` rules for `.model-inner`, `.model-kicker`, `.model-title`, and `.model-line`, including responsive overrides.

- [ ] **Step 4: End the galaxy timeline with a fade**

After the camera push-in tweens, add a fade of `fade.value` to `0` finishing by the last 8% of the timeline. Keep a short empty tail so the pin settles on the hidden galaxy.

- [ ] **Step 5: Verify build and DOM**

Run: `npm run build`
Expected: PASS. Browser check: `.model-inner`, `.model-kicker`, `.model-title`, `.kinetic-stage` all absent; `.model-stage` background `rgba(0,0,0,0)`; WebGL still active.

### Task 3: Add scroll hint and compact tab bar

**Files:**
- Modify: `src/infrastructure/services/ModelSection.ts:52-68`, `664-909`
- Modify: `src/styles/model.css:20-31`
- Modify: `src/presentation/views/HomeView.ts:141-168`, `559-609`
- Modify: `src/styles/main.css:73-317`

**Interfaces:**
- Consumes: existing `[data-section]` click handler and `.nav-link` scroll spy.
- Produces: `.model-scroll-hint` removed after first scroll; `.nav-tabbar` with `.nav-link` items; debounced scroll-idle class toggling.

- [ ] **Step 1: Add one-shot galaxy scroll hint**

Add module vars for the hint element and its scroll handler. In `initModelSection`, query `.model-scroll-hint`; on first passive `window` `scroll`, animate it to `opacity: 0, y: 8` over `0.3` with `power2.out`, then remove it. Under reduced motion, hide it immediately with opacity only. Remove the listener and element reference in `destroyModelSection()`.

- [ ] **Step 2: Style the hint**

Add `.model-scroll-hint` in `model.css`: bottom-centered, small uppercase caption, subtle warm color, letter spacing, `z-index: 2`, `pointer-events: none`, and an arrow span. No background panel.

- [ ] **Step 3: Add compact tab bar markup**

In `renderNavigation()`, add `<div class="nav-tabbar">` with a small logo and three `.nav-link` anchors: Home → `#home`, Projects → `#projects`, Contact → `#contact`. Keep existing full nav unchanged. Reuse `data-section` values and `.nav-link` classes.

- [ ] **Step 4: Add scroll-idle tab bar behavior**

In `attachEventListeners()`, add a passive scroll handler with a 180 ms debounce. When `window.scrollY > 40` and no scroll for 180 ms, add `.is-visible` to `.nav-tabbar` and `.is-hidden` to `.portfolio-nav`; on a new scroll event, remove both classes and restart the timer. Store timer/handler references and clean them up in `dispose()`.

- [ ] **Step 5: Style the tab bar**

In `main.css`, position `.nav-tabbar` fixed, top centered, rounded pill, translucent dark surface, blur, and small caption text. Animate only `opacity` and `transform` with `cubic-bezier(0.22, 1, 0.36, 1)` at `500ms`. Hide it at `max-width: 768px`. `.portfolio-nav.is-hidden` fades and lifts slightly; it must not be `display: none` during the transition.

- [ ] **Step 6: Verify build and interactions**

Run: `npm run build`
Expected: PASS. Browser checks: hint disappears after one scroll; tab bar appears after scroll stop; clicking a tab bar link scrolls to its target; no horizontal overflow at 390px.

### Task 4: Final verification

**Files:** None.

**Interfaces:**
- Consumes: completed build from Tasks 1-3.

- [ ] **Step 1: Full build**

Run: `npm run build`
Expected: PASS with only pre-existing Vite CJS and chunk-size warnings.

- [ ] **Step 2: Browser verification**

At `http://127.0.0.1:5174/`, verify in order: galaxy first, scroll hint visible then gone after one scroll, galaxy fades, hero visible with portrait and exact copy, kinetic section absent, graph absent, tab bar appears after scroll stops, no console errors beyond the known duplicate Three.js warning from the spline CDN.

- [ ] **Step 3: Reduced motion check**

Emulate reduced motion and reload. Verify galaxy final state is visible without graph or camera motion and the hero is reachable without animation.
