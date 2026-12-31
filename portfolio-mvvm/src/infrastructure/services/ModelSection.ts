import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import {
  EngineeringDimensionStage,
  STAGE_CHOREOGRAPHY,
} from '@/infrastructure/engineering-dimension/EngineeringDimensionStage';

gsap.registerPlugin(ScrollTrigger);

/**
 * Pinned intro stage: Engineering Dimension (Blood WASM + WebGL2) ? fade to black ? hero reveal.
 *
 * Scroll choreography (pinned stage, total length = STAGE_CHOREOGRAPHY.pin):
 *   0.000 → sceneEnd    Blood camera traverses the Engineering Dimension scene
 *   sceneEnd → blackFull  the scene fades to a pure black screen
 *   heroStart → complete  the portfolio hero transitions in from black
 *   complete            navigation tab bar becomes available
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

/** Cinematic reveal from the black screen into the hero. */
function playHeroReveal(): void {
  if (!heroElement || prefersReducedMotion) return;
  heroRevealTimeline?.kill();
  const items = heroContentItems(heroElement);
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
    );
}

/** Scroll-back transition: the hero dissolves into the returning black screen. */
function hideHero(): void {
  if (!heroElement || prefersReducedMotion) return;
  heroRevealTimeline?.kill();
  const items = heroContentItems(heroElement);
  heroRevealTimeline = gsap.timeline();
  heroRevealTimeline
    .to(heroElement, { opacity: 0, y: 16, scale: 0.992, filter: 'blur(8px)', duration: HERO_HIDE_DURATION, ease: 'power2.in' }, 0)
    .to(items, { opacity: 0, duration: 0.18, ease: 'power1.in' }, 0);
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
  heroRevealTimeline?.kill();
  heroRevealTimeline = null;
  context?.revert();
  context = null;
  scrollTrigger = null;

  stage?.dispose();
  stage = null;

  stageState = { progress: 0, revealed: false, complete: false };
  prefersReducedMotion = false;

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
  });

  if (document.readyState === 'complete') {
    ScrollTrigger.refresh();
  } else {
    window.addEventListener('load', () => ScrollTrigger.refresh(), { once: true });
  }
}
