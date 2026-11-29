# SDD ledger — plan: docs/superpowers/plans/2026-11-29-portfolio-section-order.md

Pre-flight: Task 2 produces `.model-scroll-hint` markup; Task 3 consumes and styles it. No conflict: Task 2 adds the element, Task 3 wires behavior.

Ruling: No git worktree, commits, or task-start/task-done scripts — user explicitly forbade git commands. Work happens in the existing directory; verification is `npm run build` plus browser checks. Cost if wrong: no commit history to recover from, but this matches the user's hard constraint.

Ruling: No automated test runner exists (`package.json` has no `test` script and no test dependency). Adding one would violate the local-only, minimal-change intent. Per-task checks are compiler build plus targeted browser assertions. Cost if wrong: no repeatable unit suite; catches regressions through build and live DOM checks only.

Ruling: Task 2 adds the `.model-scroll-hint` element in markup; Task 3 adds its style and one-shot behavior. Cost if wrong: brief intermediate build could show an unstyled hint, but no task ships until final verification.

Task 1: complete (no git commits per ruling; tests: `npm run build` → PASS, stale-reference grep → no matches).

Task 2: complete (no git commits per ruling; tests: `npm run build` → PASS, graph/copy identifier grep → no matches).

Task 3: complete (no git commits per ruling; tests: `npm run build` → PASS). Browser interaction checks deferred to Task 4.

Task 4: complete (no git commits per ruling; tests: fresh `npm run build` → PASS; stale-reference grep → no matches). Browser checks passed: galaxy first inside pin-spacer, stage and canvas both 1117px wide with transparent background, hint gone after one scroll, tab bar visible only after 180ms idle, full nav returns while scrolling, hero visible after pin release with exact copy and portrait, compact Projects link scrolls to #projects, zero console errors. Known pre-existing warning remains: multiple Three.js instances from spline CDN. Reduced-motion path and 390px CSS rules verified in source only; browser emulation tool unavailable.

Follow-up correction: full header and 180ms-idle tab logic removed. Tab bar now has seven links and appears only when galaxy pin progress reaches 0.999. Hero is a layer inside `.model-stage`; once scroll progress reaches 0.8, a standalone GSAP timeline plays opacity/translate/scale/blur over 0.9s, so the reveal is not scroll-dependent. Home tab calls `scrollToGalaxyHero()` to land on the pin end (hero frame); scrolling back below 0.8 resets the hero and restores galaxy. Verified fresh build PASS, stale-reference grep clean, browser: header traces 0, hero parent is stage, hero opacity 0 → 1 with motion, tab bar hidden until pin end, Home/Projects/Contact and hero buttons all navigate correctly, zero console errors.

Follow-up polish (corrected): galaxy opens with an intro: 72 anchored flare stars reveal one by one in random order (22ms stagger, 320ms each), then the spiral/glow/haze fades in from 750ms over 1.1s. Scroll sequence remains galaxy scroll → fade out at 72–78% → black hold at 78–80% → hero plays its own 0.9s reveal from 80% onward, independent of further scrolling. Scroll hint bounces on a 1.4s loop with two small stacked chevrons and a 12px gap from the text; reduced motion disables bounce and shows the finished galaxy immediately. Hero content shifted right with `margin-left: clamp(0px, 5vw, 72px)`. Verified fresh build PASS; browser intro brightness 14 → 15.9 → 18.7 with bright pixels 4 → 170 → 478, scroll brightness 123.6 at fade start, 14 during black hold, hero opacity 0 through black hold then 1; chevrons 6px each, text-to-arrow gap 12px, zero console errors.

Follow-up timing fix: hero reveal removed from the ScrollTrigger timeline. A standalone 0.9s GSAP timeline now starts only when progress crosses 0.8; scrolling back below 0.8 kills it and restores the hidden state. Reduced motion still shows the hero immediately. Verified fresh build PASS; browser: one galaxy-state transition at progress 0.8198, hero opacity rose 0 → 0.3 → 1 while scroll position stayed fixed, scroll-back reset opacity to 0, tab bar still became visible only at pin completion, zero console errors.
