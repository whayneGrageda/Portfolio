import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import {
  EngineeringDimensionStage,
  STAGE_CHOREOGRAPHY,
} from '@/infrastructure/engineering-dimension/EngineeringDimensionStage';

gsap.registerPlugin(ScrollTrigger);

/**
 * Pinned intro stage: Engineering Dimension (Blood WASM + WebGL2) → fade to black → hero reveal.
 *
 * Scroll choreography (pinned stage, total length = STAGE_CHOREOGRAPHY.pin):
 *   0.000 → sceneEnd      Blood camera traverses the Engineering Dimension scene
 *   sceneEnd → blackFull  the scene fades to a pure black screen
 *   heroStart → complete  the portfolio hero transitions in from black
 *   complete              navigation tab bar becomes available
 *
 * Hero stop: scrolling past the hero frame (the end of the pin) is held while the
 * hero is still revealing and its assets (portrait, badges, fonts) are loading.
 * Once the reveal has finished and the hero is fully loaded, the stop releases
 * and further scrolling continues into the page. Scrolling back up into the scene
 * always works, and re-arms the stop for the next visit.
 */

export const STAGE_STATE_EVENT = 'portfolio:stage-state';

export type IntroStageState = {
  progress: number;
  revealed: boolean;
  complete: boolean;
};

const HERO_REVEAL_DURATION = 1.05;
const HERO_REVEAL_EASE = 'power3.out';
const HERO_HIDE_DURATION = 0.32;
/** Hard cap on waiting for hero images/fonts before the stop releases anyway. */
const HERO_ASSET_TIMEOUT_MS = 5000;
/** Hard cap on the reveal hold, so a stalled animation can never trap scrolling. */
const HERO_HOLD_TIMEOUT_MS = 5000;

let stageState: IntroStageState = { progress: 0, revealed: false, complete: false };
let scrollTrigger: ScrollTrigger | null = null;
let sectionEl: HTMLElement | null = null;
let heroElement: HTMLElement | null = null;
let heroRevealTimeline: gsap.core.Timeline | null = null;
let stage: EngineeringDimensionStage | null = null;
let prefersReducedMotion = false;
let context: gsap.Context | null = null;
let scrollHintEl: HTMLElement | null = null;
let scrollHintHandler: (() => void) | null = null;
let scrollHintDismissed = false;

// Hero stop state -----------------------------------------------------------------
/** True once the page is allowed to scroll past the hero frame. */
let heroReady = false;
/** False when the page opens already at/after the hero (restored scroll position). */
let heroHoldEligible = true;
let heroRevealDone = false;
let heroAssetsLoaded = false;
let heroAssetsLoading = false;
let heroReleaseTimer: number | null = null;
let heroTouchStartY: number | null = null;

// Hero stop listeners
let heroWheelHandler: ((event: WheelEvent) => void) | null = null;
let heroKeyHandler: ((event: KeyboardEvent) => void) | null = null;
let heroTouchStartHandler: ((event: TouchEvent) => void) | null = null;
let heroTouchMoveHandler: ((event: TouchEvent) => void) | null = null;
let heroGuardHandler: (() => void) | null = null;

function heroContentItems(hero: HTMLElement): HTMLElement[] {
  return Array.from(hero.querySelectorAll<HTMLElement>('.hero-content > *'));
}

/** Instantly place the hero in its hidden (or reduced-motion visible) state. */
function resetHero(): void {
  heroRevealTimeline?.kill();
  heroRevealTimeline = null;
  if (!heroElement) return;
  const items = heroContentItems(heroElement);
  if (prefersReducedMotion) {
    gsap.set(heroElement, { opacity: 1, y: 0, scale: 1, filter: 'blur(0px)' });
    gsap.set(items, { clearProps: 'opacity,transform' });
    return;
  }
  gsap.set(heroElement, { opacity: 0, y: 44, scale: 0.986, filter: 'blur(10px)' });
  gsap.set(items, { opacity: 0, y: 18 });
}

/** Instantly show the finished hero (used when restoring a scroll position at the hero). */
function showHeroStatic(): void {
  heroRevealTimeline?.kill();
  heroRevealTimeline = null;
  if (!heroElement) return;
  gsap.set(heroElement, { opacity: 1, y: 0, scale: 1, filter: 'blur(0px)' });
  gsap.set(heroContentItems(heroElement), { opacity: 1, y: 0 });
}

/* -------------------------------------------------------------------------- */
/* Hero stop: hold scrolling at the hero until it has loaded and animated     */
/* -------------------------------------------------------------------------- */

function clearHeroReleaseTimer(): void {
  if (heroReleaseTimer !== null) {
    window.clearTimeout(heroReleaseTimer);
    heroReleaseTimer = null;
  }
}

/** Open the stop so the page can scroll on past the hero. */
function releaseHeroHold(): void {
  clearHeroReleaseTimer();
  heroReady = true;
}

function maybeReleaseHeroHold(): void {
  if (heroRevealDone && heroAssetsLoaded) releaseHeroHold();
}

/** Re-arm the stop (hero hidden again / left the hero frame). */
function rearmHeroHold(): void {
  clearHeroReleaseTimer();
  heroReady = false;
  heroRevealDone = false;
}

function isHeroScrollLocked(): boolean {
  return !heroReady && heroHoldEligible && !prefersReducedMotion;
}

function heroStopY(): number | null {
  return scrollTrigger ? scrollTrigger.end : null;
}

function jumpToHeroStop(): void {
  const stop = heroStopY();
  if (stop === null) return;
  window.scrollTo({ top: stop, behavior: 'instant' });
}

function loadImage(src: string): Promise<void> {
  return new Promise<void>((resolve) => {
    const img = new Image();
    img.onload = () => resolve();
    img.onerror = () => resolve();
    img.src = src;
    if (img.complete) resolve();
  });
}

/** Preload the hero portrait, badges and fonts before the stop can release. */
function ensureHeroAssets(): void {
  if (heroAssetsLoaded || heroAssetsLoading) return;
  heroAssetsLoading = true;
  const waits: Array<Promise<unknown>> = [];

  if (heroElement) {
    const background = window.getComputedStyle(heroElement).backgroundImage;
    const match = /url\((['"]?)(.*?)\1\)/.exec(background);
    if (match && match[2]) waits.push(loadImage(match[2]));

    heroElement.querySelectorAll<HTMLImageElement>('img').forEach((img) => {
      if (img.complete && img.naturalWidth > 0) return;
      waits.push(
        new Promise<void>((resolve) => {
          img.addEventListener('load', () => resolve(), { once: true });
          img.addEventListener('error', () => resolve(), { once: true });
        }),
      );
    });
  }

  const fonts = (document as Document & { fonts?: FontFaceSet }).fonts;
  if (fonts && fonts.ready && typeof fonts.ready.then === 'function') {
    waits.push(fonts.ready.catch(() => undefined));
  }

  const timeout = new Promise<void>((resolve) => {
    window.setTimeout(resolve, HERO_ASSET_TIMEOUT_MS);
  });

  Promise.race([Promise.all(waits), timeout]).then(() => {
    heroAssetsLoading = false;
    heroAssetsLoaded = true;
    maybeReleaseHeroHold();
  });
}

/** Cinematic reveal from the black screen into the hero. */
function playHeroReveal(): void {
  if (!heroElement || prefersReducedMotion) return;
  clearHeroReleaseTimer();
  heroReady = false;
  heroRevealDone = false;
  ensureHeroAssets();

  const items = heroContentItems(heroElement);
  heroRevealTimeline?.kill();
  heroRevealTimeline = gsap.timeline();
  heroRevealTimeline
    .fromTo(
      heroElement,
      { opacity: 0, y: 44, scale: 0.986, filter: 'blur(10px)' },
      { opacity: 1, y: 0, scale: 1, filter: 'blur(0px)', duration: HERO_REVEAL_DURATION, ease: HERO_REVEAL_EASE },
      0,
    )
    .fromTo(
      items,
      { opacity: 0, y: 18 },
      { opacity: 1, y: 0, duration: 0.8, ease: 'power3.out', stagger: 0.075 },
      0.12,
    )
    .eventCallback('onComplete', () => {
      heroRevealDone = true;
      maybeReleaseHeroHold();
    });

  // Safety net: never keep the page held behind the hero for longer than this.
  heroReleaseTimer = window.setTimeout(() => {
    heroRevealDone = true;
    releaseHeroHold();
  }, HERO_HOLD_TIMEOUT_MS);
}

/** Scroll-back transition: the hero dissolves into the returning black screen. */
function hideHero(): void {
  // Scrolling back into the scene cancels the hold and re-arms it for the next pass.
  rearmHeroHold();
  if (!heroElement || prefersReducedMotion) return;
  heroRevealTimeline?.kill();
  const items = heroContentItems(heroElement);
  heroRevealTimeline = gsap.timeline();
  heroRevealTimeline
    .to(heroElement, { opacity: 0, y: 16, scale: 0.992, filter: 'blur(8px)', duration: HERO_HIDE_DURATION, ease: 'power2.in' }, 0)
    .to(items, { opacity: 0, duration: 0.18, ease: 'power1.in' }, 0);
}

/* ---- Input guards: stop the page at the hero frame while the hold is on ---- */

function onHeroWheel(event: WheelEvent): void {
  if (!isHeroScrollLocked() || event.ctrlKey) return;
  const stop = heroStopY();
  if (stop === null) return;
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? window.innerHeight : 1;
  const delta = event.deltaY * unit;
  if (delta <= 0) return; // scrolling back up is always allowed
  const y = window.scrollY;
  if (y >= stop - 0.5) {
    event.preventDefault();
    return;
  }
  if (y + delta > stop) {
    event.preventDefault();
    jumpToHeroStop();
  }
}

function onHeroKeyDown(event: KeyboardEvent): void {
  if (!isHeroScrollLocked() || event.defaultPrevented) return;
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const target = event.target as HTMLElement | null;
  if (target && (target.isContentEditable || target.closest('input, textarea, select'))) return;

  let step = 0;
  switch (event.key) {
    case ' ':
    case 'PageDown':
      // Space on a focused button/link must activate it instead of being swallowed.
      if (target && target.closest('button, a, [role="button"]')) return;
      if (event.shiftKey) return; // Shift+Space scrolls up
      step = window.innerHeight * 0.9;
      break;
    case 'ArrowDown':
      step = 48;
      break;
    case 'End':
      step = Number.POSITIVE_INFINITY;
      break;
    default:
      return; // ArrowUp / PageUp / Home / anything else stays untouched
  }

  const stop = heroStopY();
  if (stop === null) return;
  const y = window.scrollY;
  if (y >= stop - 0.5 || y + step > stop) {
    event.preventDefault();
    if (y < stop - 0.5) jumpToHeroStop();
  }
}

function onHeroTouchStart(event: TouchEvent): void {
  heroTouchStartY = event.touches.length === 1 ? event.touches[0].clientY : null;
}

function onHeroTouchMove(event: TouchEvent): void {
  if (!isHeroScrollLocked() || heroTouchStartY === null || event.touches.length !== 1) return;
  const stop = heroStopY();
  if (stop === null) return;
  const delta = heroTouchStartY - event.touches[0].clientY; // > 0 while dragging content up (scroll down)
  if (delta > 0 && window.scrollY >= stop - 0.5) {
    event.preventDefault();
  }
}

/** Catches momentum scrolling, scrollbar drags and programmatic overshoot. */
function onHeroScrollGuard(): void {
  if (!isHeroScrollLocked()) return;
  const stop = heroStopY();
  if (stop !== null && window.scrollY > stop + 0.5) {
    jumpToHeroStop();
  }
}

function attachHeroStopGuards(): void {
  heroWheelHandler = onHeroWheel;
  heroKeyHandler = onHeroKeyDown;
  heroTouchStartHandler = onHeroTouchStart;
  heroTouchMoveHandler = onHeroTouchMove;
  heroGuardHandler = onHeroScrollGuard;
  window.addEventListener('wheel', heroWheelHandler, { passive: false });
  window.addEventListener('keydown', heroKeyHandler, true);
  window.addEventListener('touchstart', heroTouchStartHandler, { passive: true });
  window.addEventListener('touchmove', heroTouchMoveHandler, { passive: false });
  window.addEventListener('scroll', heroGuardHandler, { passive: true });
}

function detachHeroStopGuards(): void {
  if (heroWheelHandler) window.removeEventListener('wheel', heroWheelHandler);
  if (heroKeyHandler) window.removeEventListener('keydown', heroKeyHandler, true);
  if (heroTouchStartHandler) window.removeEventListener('touchstart', heroTouchStartHandler);
  if (heroTouchMoveHandler) window.removeEventListener('touchmove', heroTouchMoveHandler);
  if (heroGuardHandler) window.removeEventListener('scroll', heroGuardHandler);
  heroWheelHandler = null;
  heroKeyHandler = null;
  heroTouchStartHandler = null;
  heroTouchMoveHandler = null;
  heroGuardHandler = null;
  heroTouchStartY = null;
}

function dismissScrollHint(): void {
  const hint = scrollHintEl;
  if (!hint || scrollHintDismissed) return;
  scrollHintDismissed = true;
  if (prefersReducedMotion) {
    hint.remove();
    if (scrollHintEl === hint) scrollHintEl = null;
    return;
  }
  gsap.to(hint, {
    opacity: 0,
    y: 8,
    duration: 0.3,
    ease: 'power2.out',
    onComplete: () => {
      hint.remove();
      if (scrollHintEl === hint) scrollHintEl = null;
    },
  });
}

function emitStageState(progress: number): void {
  // A little hysteresis keeps the hero from flickering at the threshold.
  const revealed = stageState.revealed
    ? progress >= STAGE_CHOREOGRAPHY.blackFull - 0.006
    : progress >= STAGE_CHOREOGRAPHY.heroStart;
  const complete = progress >= STAGE_CHOREOGRAPHY.complete;
  const next: IntroStageState = { progress, revealed, complete };

  if (sectionEl) {
    sectionEl.classList.toggle('is-hero-visible', next.revealed);
    sectionEl.classList.toggle('is-black', progress >= STAGE_CHOREOGRAPHY.blackFull);
    sectionEl.classList.toggle('is-complete', next.complete);
  }

  if (next.revealed) dismissScrollHint();

  if (next.revealed !== stageState.revealed) {
    if (next.revealed) playHeroReveal();
    else hideHero();
  }

  if (next.revealed === stageState.revealed && next.complete === stageState.complete) return;
  stageState = next;
  window.dispatchEvent(new CustomEvent<IntroStageState>(STAGE_STATE_EVENT, { detail: next }));
}

/** Jump straight to the hero frame at the end of the pinned intro. */
export function scrollToIntroHero(): void {
  if (!scrollTrigger || prefersReducedMotion) {
    document.getElementById('home')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }
  window.scrollTo({ top: scrollTrigger.end, behavior: 'smooth' });
}

export function renderModelSection(heroMarkup = ''): string {
  return `
    <section class="model-stage" aria-label="Engineering Dimension — interactive architectural visualization">
      <div class="model-canvas" aria-hidden="true"></div>
      <div class="model-veil" aria-hidden="true"></div>
      <div class="model-chrome" aria-hidden="true">
        <div class="model-chrome-brand">
          <span class="model-chrome-line"></span>
          <div>
            <span class="model-chrome-kicker">Architectural Visualization</span>
            <span class="model-chrome-title">Engineering Dimension</span>
          </div>
        </div>
        <div class="model-chrome-rail"><span class="model-rail-fill"></span></div>
        <div class="model-chrome-index">Dimensional Ring Array<br />Sector 07 · Deep Field</div>
      </div>
      ${heroMarkup}
      <div class="model-scroll-hint">
        <span class="model-scroll-hint-inner">
          <span>Scroll to traverse</span>
          <span class="model-scroll-arrow" aria-hidden="true">
            <i class="model-scroll-chevron"></i>
            <i class="model-scroll-chevron"></i>
          </span>
        </span>
      </div>
    </section>
  `;
}

export function destroyModelSection(): void {
  detachHeroStopGuards();
  clearHeroReleaseTimer();

  heroRevealTimeline?.kill();
  heroRevealTimeline = null;
  context?.revert();
  context = null;
  scrollTrigger = null;

  stage?.dispose();
  stage = null;

  stageState = { progress: 0, revealed: false, complete: false };
  prefersReducedMotion = false;

  heroReady = false;
  heroHoldEligible = true;
  heroRevealDone = false;
  heroAssetsLoaded = false;
  heroAssetsLoading = false;
  heroTouchStartY = null;

  if (scrollHintHandler) window.removeEventListener('scroll', scrollHintHandler);
  scrollHintHandler = null;
  if (scrollHintEl) gsap.killTweensOf(scrollHintEl);
  scrollHintEl = null;
  scrollHintDismissed = false;

  sectionEl = null;
  heroElement = null;
}

export function initModelSection(): void {
  destroyModelSection();

  const section = document.querySelector<HTMLElement>('.model-stage');
  const mount = section?.querySelector<HTMLElement>('.model-canvas');
  if (!section || !mount) return;

  sectionEl = section;
  heroElement = section.querySelector<HTMLElement>('.model-hero');
  const veil = section.querySelector<HTMLElement>('.model-veil');
  const chrome = section.querySelector<HTMLElement>('.model-chrome');
  const railFill = section.querySelector<HTMLElement>('.model-rail-fill');
  scrollHintEl = section.querySelector<HTMLElement>('.model-scroll-hint');

  prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Dismiss the hint on the first scroll gesture.
  scrollHintHandler = () => dismissScrollHint();
  window.addEventListener('scroll', scrollHintHandler, { passive: true, once: true });

  if (prefersReducedMotion) {
    // No pinned scene for reduced-motion users: the hero is simply present.
    resetHero();
    section.classList.add('is-hero-visible', 'is-black', 'is-complete');
    if (veil) veil.style.opacity = '0';
    if (chrome) chrome.style.opacity = '0';
    dismissScrollHint();
    heroHoldEligible = false;
    heroReady = true;
    stageState = { progress: 1, revealed: true, complete: true };
    window.dispatchEvent(new CustomEvent<IntroStageState>(STAGE_STATE_EVENT, { detail: stageState }));
    return;
  }

  resetHero();

  stage = new EngineeringDimensionStage({
    container: mount,
    veil,
    chrome,
    railFill,
    pointerTarget: section,
    quality: 'auto',
    onFrame: (progress) => emitStageState(progress),
  });
  void stage.init();

  context = gsap.context(() => {
    scrollTrigger = ScrollTrigger.create({
      trigger: section,
      start: 'top top',
      end: STAGE_CHOREOGRAPHY.pin,
      pin: true,
      pinSpacing: true,
      anticipatePin: 1,
      onUpdate: (self) => stage?.setProgress(self.progress),
      onRefresh: (self) => stage?.setProgress(self.progress),
    });
  });

  const initialProgress = scrollTrigger?.progress ?? 0;
  // Opening at/after the hero (restored scroll position) presents the hero
  // statically and never holds the page back.
  heroHoldEligible = initialProgress < STAGE_CHOREOGRAPHY.heroStart;
  heroReady = false;
  heroRevealDone = false;
  if (heroHoldEligible) {
    ensureHeroAssets();
    attachHeroStopGuards();
  } else {
    heroAssetsLoaded = true;
    heroReady = true;
    showHeroStatic();
    stageState = {
      progress: initialProgress,
      revealed: true,
      complete: initialProgress >= STAGE_CHOREOGRAPHY.complete,
    };
  }

  stage.setProgress(initialProgress, true);
  // Evaluate once synchronously so classes match a restored scroll position.
  emitStageState(initialProgress);

  // Read-only introspection hook for visual tests / debugging.
  (window as unknown as { __introStage?: () => unknown }).__introStage = () => ({
    scrollY: Math.round(window.scrollY),
    trigger: scrollTrigger
      ? { start: Math.round(scrollTrigger.start), end: Math.round(scrollTrigger.end), progress: Number(scrollTrigger.progress.toFixed(4)) }
      : null,
    stage: stage ? stage.getInfo() : null,
    state: { ...stageState },
    heroStop: {
      eligible: heroHoldEligible,
      ready: heroReady,
      revealDone: heroRevealDone,
      assetsLoaded: heroAssetsLoaded,
    },
  });

  if (document.readyState === 'complete') {
    ScrollTrigger.refresh();
  } else {
    window.addEventListener('load', () => ScrollTrigger.refresh(), { once: true });
  }
}
