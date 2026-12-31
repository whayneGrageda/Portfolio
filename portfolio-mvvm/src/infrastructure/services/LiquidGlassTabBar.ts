const SVG_NS = 'http://www.w3.org/2000/svg';
const FILTER_ID = 'liquid-glass-lens-filter';

const PILL_EXTRA = 10;
const PILL_INSET_Y = 6;

/*
 * Glass values from archisvaze/liquid-glass (MIT), the reference SVG
 * implementation of iOS 26 liquid glass:
 * - convex quartic bezel profile
 * - physical Snell refraction of the bezel slope
 * - displacement depth = surface height * bezel + glass thickness
 * The reference defaults (thickness 80, bezel 60, IOR 3.0) are tuned for a
 * 300x200 draggable pane over photos; at 40px pill height that thickness
 * produces a ~226px displacement, so thickness is scaled to the pill.
 */
const GLASS_THICKNESS = 4;
const GLASS_BEZEL = 60;
const GLASS_IOR = 3.0;
const GLASS_BLUR = 0.3;
const GLASS_SCALE_RATIO = 1.0;
const SPECULAR_OPACITY = 0.5;
const SPECULAR_SATURATION = 4;
const GLASS_PROFILE_SAMPLES = 128;
const MAX_MAP_ENTRIES = 120;

type LinkTarget = {
  x: number;
  halfWidth: number;
};

type PillGeometry = {
  x: number;
  y: number;
  width: number;
  height: number;
  halfHeight: number;
  stretch: number;
  radius: number;
};

type LensMaps = {
  disp: string;
  spec: string;
};

function surfaceHeight(t: number): number {
  const s = 1 - t;
  return Math.pow(1 - Math.pow(s, 4), 0.25);
}

/*
 * Refraction profile from the reference implementation: for each point along
 * the bezel (t = 0 at the edge), refract the surface normal through the glass
 * and store the horizontal offset of the exiting ray.
 */
function refractionProfile(
  thickness: number,
  bezel: number,
  ior: number,
  samples: number
): Float64Array {
  const eta = 1 / ior;
  const refract = (nx: number, ny: number): [number, number] | null => {
    const dot = ny;
    const k = 1 - eta * eta * (1 - dot * dot);
    if (k < 0) return null;
    const sq = Math.sqrt(k);
    return [-(eta * dot + sq) * nx, eta - (eta * dot + sq) * ny];
  };

  const profile = new Float64Array(samples);
  for (let i = 0; i < samples; i++) {
    const x = i / samples;
    const y = surfaceHeight(x);
    const dx = 0.0001;
    const y2 = surfaceHeight(Math.min(x + dx, 1));
    const deriv = (y2 - y) / dx;
    const mag = Math.hypot(deriv, 1);
    const ref = refract(-deriv / mag, -1 / mag);
    if (!ref) {
      profile[i] = 0;
      continue;
    }
    profile[i] = ref[0] * ((y * bezel + thickness) / ref[1]);
  }
  return profile;
}

/*
 * Displacement map, ported from the reference. Neutral pixels are
 * (128, 128), the bezel ring encodes the normalized refraction offset and
 * feDisplacementMap rescales it by its `scale`.
 */
function generateDisplacementMap(
  width: number,
  height: number,
  radius: number,
  bezel: number,
  profile: Float64Array,
  maxDisp: number
): string {
  const w = Math.max(8, Math.round(width));
  const h = Math.max(8, Math.round(height));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;

  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  const img = ctx.createImageData(w, h);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    d[i] = 128;
    d[i + 1] = 128;
    d[i + 2] = 0;
    d[i + 3] = 255;
  }

  const r = Math.min(radius, w / 2, h / 2);
  const rSq = r * r;
  const r1Sq = (r + 1) * (r + 1);
  const rBSq = Math.max(r - bezel, 0) ** 2;
  const wB = w - r * 2;
  const hB = h - r * 2;
  const samples = profile.length;

  for (let y1 = 0; y1 < h; y1++) {
    for (let x1 = 0; x1 < w; x1++) {
      const x = x1 < r ? x1 - r : x1 >= w - r ? x1 - r - wB : 0;
      const y = y1 < r ? y1 - r : y1 >= h - r ? y1 - r - hB : 0;
      const dSq = x * x + y * y;
      if (dSq > r1Sq || dSq < rBSq) continue;

      const dist = Math.sqrt(dSq);
      const fromSide = r - dist;
      const op = dSq < rSq ? 1 : 1 - (dist - Math.sqrt(rSq)) / (Math.sqrt(r1Sq) - Math.sqrt(rSq));
      if (op <= 0 || dist === 0) continue;

      const cos = x / dist;
      const sin = y / dist;
      const bi = Math.min(((fromSide / bezel) * samples) | 0, samples - 1);
      const disp = profile[bi] || 0;
      const dX = (-cos * disp) / maxDisp;
      const dY = (-sin * disp) / maxDisp;
      const idx = (y1 * w + x1) * 4;
      d[idx] = (128 + dX * 127 * op + 0.5) | 0;
      d[idx + 1] = (128 + dY * 127 * op + 0.5) | 0;
    }
  }

  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL();
}

/*
 * Specular highlight mask, ported from the reference: a soft directional
 * light along the bezel that gets blended over the refracted content.
 */
function generateSpecularMap(
  width: number,
  height: number,
  radius: number,
  bezel: number,
  angle: number = Math.PI / 3
): string {
  const w = Math.max(8, Math.round(width));
  const h = Math.max(8, Math.round(height));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;

  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  const img = ctx.createImageData(w, h);
  const d = img.data;
  d.fill(0);

  const r = Math.min(radius, w / 2, h / 2);
  const rSq = r * r;
  const r1Sq = (r + 1) * (r + 1);
  const rBSq = Math.max(r - bezel, 0) ** 2;
  const wB = w - r * 2;
  const hB = h - r * 2;
  const sv = [Math.cos(angle), Math.sin(angle)];

  for (let y1 = 0; y1 < h; y1++) {
    for (let x1 = 0; x1 < w; x1++) {
      const x = x1 < r ? x1 - r : x1 >= w - r ? x1 - r - wB : 0;
      const y = y1 < r ? y1 - r : y1 >= h - r ? y1 - r - hB : 0;
      const dSq = x * x + y * y;
      if (dSq > r1Sq || dSq < rBSq) continue;

      const dist = Math.sqrt(dSq);
      const fromSide = r - dist;
      const op = dSq < rSq ? 1 : 1 - (dist - Math.sqrt(rSq)) / (Math.sqrt(r1Sq) - Math.sqrt(rSq));
      if (op <= 0 || dist === 0) continue;

      const cos = x / dist;
      const sin = -y / dist;
      const dot = Math.abs(cos * sv[0] + sin * sv[1]);
      const edge = Math.sqrt(Math.max(0, 1 - (1 - fromSide) ** 2));
      const coeff = dot * edge;
      const col = (255 * coeff) | 0;
      const alpha = (col * coeff * op) | 0;
      const idx = (y1 * w + x1) * 4;
      d[idx] = col;
      d[idx + 1] = col;
      d[idx + 2] = col;
      d[idx + 3] = alpha;
    }
  }

  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL();
}

function supportsSvgBackdropFilter(): boolean {
  if (typeof CSS === 'undefined' || typeof CSS.supports !== 'function') return false;
  return (
    CSS.supports('backdrop-filter', 'url(#liquid-glass)') ||
    CSS.supports('-webkit-backdrop-filter', 'url(#liquid-glass)')
  );
}

class LiquidGlassTabBar {
  private bar: HTMLElement | null = null;
  private scroller: HTMLElement | null = null;
  private slab: HTMLDivElement | null = null;
  private lens: HTMLDivElement | null = null;
  private lensDefs: SVGSVGElement | null = null;
  private lensMapImage: SVGFEImageElement | null = null;
  private lensSpecImage: SVGFEImageElement | null = null;
  private lensDisplace: SVGFEDisplacementMapElement | null = null;
  private lensUsesSvgFilter = false;

  private links: HTMLElement[] = [];
  private targets: LinkTarget[] = [];
  private activeIndex = 0;
  private posX = 0;
  private velX = 0;
  private halfWidth = 0;
  private velWidth = 0;
  private press = 0;
  private pressTarget = 0;
  private pulse = 0;
  private width = 1;
  private height = 1;

  private rafId: number | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private mutationObserver: MutationObserver | null = null;
  private reduceMotion = false;
  private initialized = false;
  private cleanups: Array<() => void> = [];

  private lastPillKey = '';
  private lastMapKey = '';
  private mapCache = new Map<string, LensMaps>();

  init(): void {
    const bar = document.querySelector<HTMLElement>('.nav-tabbar');
    if (!bar) return;

    this.bar = bar;
    this.scroller = bar.querySelector<HTMLElement>('.nav-links-scroll');
    this.reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.links = Array.from(bar.querySelectorAll<HTMLElement>('.nav-link'));

    // The frosted slab sits behind everything and is clipped around the active pill,
    // so the refraction lens samples the raw page instead of the blurred slab.
    const slab = document.createElement('div');
    slab.className = 'nav-glass-slab';
    slab.setAttribute('aria-hidden', 'true');
    bar.insertBefore(slab, bar.firstChild);
    this.slab = slab;

    this.lensUsesSvgFilter = supportsSvgBackdropFilter();
    if (this.lensUsesSvgFilter) this.createLensFilter();

    const lens = document.createElement('div');
    lens.className = 'nav-glass-lens';
    lens.setAttribute('aria-hidden', 'true');
    if (!this.lensUsesSvgFilter) lens.classList.add('is-fallback');
    bar.appendChild(lens);
    this.lens = lens;

    bar.classList.add('is-liquid');
    this.attachListeners();
    this.resize();

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(bar);

    this.mutationObserver = new MutationObserver(() => this.syncActive());
    this.mutationObserver.observe(bar, {
      subtree: true,
      attributes: true,
      attributeFilter: ['class'],
    });

    document.fonts?.ready.then(() => {
      if (this.bar) this.resize();
    }).catch(() => undefined);

    this.rafId = requestAnimationFrame(this.frame);
  }

  destroy(): void {
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    this.rafId = null;

    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.mutationObserver?.disconnect();
    this.mutationObserver = null;

    this.cleanups.forEach((cleanup) => cleanup());
    this.cleanups = [];

    this.lens?.remove();
    this.lens = null;
    this.slab?.remove();
    this.slab = null;
    this.lensDefs?.remove();
    this.lensDefs = null;
    this.lensMapImage = null;
    this.lensSpecImage = null;
    this.lensDisplace = null;

    this.mapCache.clear();
    this.lastMapKey = '';
    this.lastPillKey = '';

    this.bar?.classList.remove('is-liquid');
    this.bar = null;
    this.scroller = null;
    this.links = [];
    this.targets = [];
    this.initialized = false;
    this.activeIndex = 0;
    this.posX = 0;
    this.velX = 0;
    this.halfWidth = 0;
    this.velWidth = 0;
    this.press = 0;
    this.pressTarget = 0;
    this.pulse = 0;
  }

  private createLensFilter(): void {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.classList.add('nav-glass-defs');
    svg.setAttribute('width', '0');
    svg.setAttribute('height', '0');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');

    const filter = document.createElementNS(SVG_NS, 'filter');
    filter.setAttribute('id', FILTER_ID);
    filter.setAttribute('x', '0%');
    filter.setAttribute('y', '0%');
    filter.setAttribute('width', '100%');
    filter.setAttribute('height', '100%');
    filter.setAttribute('color-interpolation-filters', 'sRGB');

    const blur = document.createElementNS(SVG_NS, 'feGaussianBlur');
    blur.setAttribute('in', 'SourceGraphic');
    blur.setAttribute('stdDeviation', String(GLASS_BLUR));
    blur.setAttribute('result', 'blurred_source');

    const image = document.createElementNS(SVG_NS, 'feImage');
    image.setAttribute('x', '0');
    image.setAttribute('y', '0');
    // Explicit user-space dimensions are required: percentages resolve against
    // the zero-sized <svg> viewport, which would mis-scale the displacement map.
    image.setAttribute('width', '0');
    image.setAttribute('height', '0');
    image.setAttribute('preserveAspectRatio', 'none');
    image.setAttribute('result', 'disp_map');

    const displace = document.createElementNS(SVG_NS, 'feDisplacementMap');
    displace.setAttribute('in', 'blurred_source');
    displace.setAttribute('in2', 'disp_map');
    displace.setAttribute('scale', '1');
    displace.setAttribute('xChannelSelector', 'R');
    displace.setAttribute('yChannelSelector', 'G');
    displace.setAttribute('result', 'displaced');

    const saturate = document.createElementNS(SVG_NS, 'feColorMatrix');
    saturate.setAttribute('in', 'displaced');
    saturate.setAttribute('type', 'saturate');
    saturate.setAttribute('values', String(SPECULAR_SATURATION));
    saturate.setAttribute('result', 'displaced_sat');

    const specImage = document.createElementNS(SVG_NS, 'feImage');
    specImage.setAttribute('x', '0');
    specImage.setAttribute('y', '0');
    specImage.setAttribute('width', '0');
    specImage.setAttribute('height', '0');
    specImage.setAttribute('preserveAspectRatio', 'none');
    specImage.setAttribute('result', 'spec_layer');

    const specMask = document.createElementNS(SVG_NS, 'feComposite');
    specMask.setAttribute('in', 'displaced_sat');
    specMask.setAttribute('in2', 'spec_layer');
    specMask.setAttribute('operator', 'in');
    specMask.setAttribute('result', 'spec_masked');

    const specFade = document.createElementNS(SVG_NS, 'feComponentTransfer');
    specFade.setAttribute('in', 'spec_layer');
    specFade.setAttribute('result', 'spec_faded');
    const func = document.createElementNS(SVG_NS, 'feFuncA');
    func.setAttribute('type', 'linear');
    func.setAttribute('slope', String(SPECULAR_OPACITY));
    specFade.appendChild(func);

    const blendSat = document.createElementNS(SVG_NS, 'feBlend');
    blendSat.setAttribute('in', 'spec_masked');
    blendSat.setAttribute('in2', 'displaced');
    blendSat.setAttribute('mode', 'normal');
    blendSat.setAttribute('result', 'with_sat');

    const blendSpec = document.createElementNS(SVG_NS, 'feBlend');
    blendSpec.setAttribute('in', 'spec_faded');
    blendSpec.setAttribute('in2', 'with_sat');
    blendSpec.setAttribute('mode', 'normal');

    filter.append(blur, image, displace, saturate, specImage, specMask, specFade, blendSat, blendSpec);
    svg.appendChild(filter);
    document.body.appendChild(svg);

    this.lensDefs = svg;
    this.lensMapImage = image;
    this.lensSpecImage = specImage;
    this.lensDisplace = displace;
  }

  private attachListeners(): void {
    const bar = this.bar;
    if (!bar) return;

    const onPointerDown = (event: Event) => {
      if ((event.target as HTMLElement).closest('.nav-link')) this.pressTarget = 1;
    };
    const onPointerUp = () => {
      this.pressTarget = 0;
    };
    const onClick = () => {
      this.pulse = 1;
    };
    const onScroll = () => this.measure();

    bar.addEventListener('pointerdown', onPointerDown);
    bar.addEventListener('pointerup', onPointerUp);
    bar.addEventListener('pointerleave', onPointerUp);
    bar.addEventListener('pointercancel', onPointerUp);
    bar.addEventListener('click', onClick);

    const scroller = this.scroller;
    scroller?.addEventListener('scroll', onScroll, { passive: true });

    this.cleanups.push(() => {
      bar.removeEventListener('pointerdown', onPointerDown);
      bar.removeEventListener('pointerup', onPointerUp);
      bar.removeEventListener('pointerleave', onPointerUp);
      bar.removeEventListener('pointercancel', onPointerUp);
      bar.removeEventListener('click', onClick);
      scroller?.removeEventListener('scroll', onScroll);
    });
  }

  private syncActive(): void {
    const index = this.links.findIndex((link) => link.classList.contains('active'));
    const changed = index >= 0 && index !== this.activeIndex;
    if (changed) {
      this.activeIndex = index;
      this.pulse = 1;
    }
    this.measure();
    if (changed) this.ensureActiveVisible(index);
  }

  private ensureActiveVisible(index: number): void {
    const scroller = this.scroller;
    const link = this.links[index];
    if (!scroller || !link) return;
    if (scroller.scrollWidth <= scroller.clientWidth + 1) return;

    const scrollerRect = scroller.getBoundingClientRect();
    const linkRect = link.getBoundingClientRect();
    const inset = 18;
    if (linkRect.left >= scrollerRect.left + inset && linkRect.right <= scrollerRect.right - inset) return;

    const delta = linkRect.left + linkRect.width / 2 - (scrollerRect.left + scrollerRect.width / 2);
    const maxScroll = Math.max(0, scroller.scrollWidth - scroller.clientWidth);
    const nextLeft = Math.min(maxScroll, Math.max(0, scroller.scrollLeft + delta));
    if (Math.abs(nextLeft - scroller.scrollLeft) <= 1) return;

    scroller.scrollTo({
      left: nextLeft,
      behavior: this.reduceMotion ? 'auto' : 'smooth',
    });
  }

  private measure(): void {
    const bar = this.bar;
    if (!bar) return;

    this.links = Array.from(bar.querySelectorAll<HTMLElement>('.nav-link'));
    const activeIndex = this.links.findIndex((link) => link.classList.contains('active'));
    if (activeIndex >= 0) this.activeIndex = activeIndex;

    const base = bar.getBoundingClientRect();
    this.targets = this.links.map((link) => {
      const rect = link.getBoundingClientRect();
      return {
        x: rect.left + rect.width / 2 - base.left,
        halfWidth: rect.width / 2 + PILL_EXTRA,
      };
    });

    const target = this.targets[this.activeIndex];
    if (!target) return;

    if (!this.initialized || this.reduceMotion) {
      this.posX = target.x;
      this.halfWidth = target.halfWidth;
      this.velX = 0;
      this.velWidth = 0;
      this.initialized = true;
    }
  }

  private resize(): void {
    const bar = this.bar;
    if (!bar) return;

    const rect = bar.getBoundingClientRect();
    this.width = Math.max(1, rect.width);
    this.height = Math.max(1, rect.height);

    this.measure();
    this.updatePill();
  }

  private getPillGeometry(): PillGeometry {
    const halfHeight = Math.max(12, (this.height - PILL_INSET_Y * 2) / 2);
    const rawStretch = Math.min(Math.abs(this.velX) * 0.55, 8);
    const roomLeft = this.posX - this.halfWidth - 4;
    const roomRight = this.width - this.posX - this.halfWidth - 4;
    const stretch = Math.max(0, Math.min(rawStretch, roomLeft, roomRight));
    const width = 2 * (this.halfWidth + stretch) * (1 + 0.04 * this.press);
    const height = 2 * halfHeight * (1 + 0.12 * this.press);
    const radius = Math.min(width, height) / 2;

    return {
      x: this.posX - width / 2,
      y: this.height / 2 - height / 2,
      width,
      height,
      halfHeight,
      stretch,
      radius,
    };
  }

  private updatePill(): PillGeometry {
    const geometry = this.getPillGeometry();
    const key = [
      geometry.x.toFixed(2),
      geometry.y.toFixed(2),
      geometry.width.toFixed(2),
      geometry.height.toFixed(2),
      this.width.toFixed(2),
      this.height.toFixed(2),
    ].join('|');

    if (key !== this.lastPillKey) {
      this.lastPillKey = key;

      const lens = this.lens;
      if (lens) {
        lens.style.transform = `translate3d(${geometry.x.toFixed(2)}px, ${geometry.y.toFixed(2)}px, 0)`;
        lens.style.width = `${geometry.width.toFixed(2)}px`;
        lens.style.height = `${geometry.height.toFixed(2)}px`;
        lens.style.borderRadius = `${geometry.radius.toFixed(2)}px`;
      }

      const slab = this.slab;
      if (slab) {
        const x = geometry.x;
        const y = geometry.y;
        const w = geometry.width;
        const h = geometry.height;
        const r = geometry.radius;
        const hole =
          `M${(x + r).toFixed(2)} ${y.toFixed(2)} ` +
          `H${(x + w - r).toFixed(2)} ` +
          `A${r.toFixed(2)} ${r.toFixed(2)} 0 0 1 ${(x + w - r).toFixed(2)} ${(y + h).toFixed(2)} ` +
          `H${(x + r).toFixed(2)} ` +
          `A${r.toFixed(2)} ${r.toFixed(2)} 0 0 1 ${(x + r).toFixed(2)} ${y.toFixed(2)} Z`;
        slab.style.clipPath =
          `path(evenodd, "M0 0 H${this.width.toFixed(2)} V${this.height.toFixed(2)} H0 Z ${hole}")`;
      }

      if (this.lensUsesSvgFilter) this.updateLensMap(geometry.width, geometry.height);
    }

    return geometry;
  }

  private updateLensMap(width: number, height: number): void {
    const mapImage = this.lensMapImage;
    const specImage = this.lensSpecImage;
    const displace = this.lensDisplace;
    if (!mapImage || !specImage || !displace) return;

    // Quantize size so the maps are rebuilt in small steps while the pill
    // stretches, then land on the exact rest dimensions.
    const qw = Math.max(32, Math.round(width));
    const qh = Math.max(16, Math.round(height));
    const key = `${qw}x${qh}`;
    if (key === this.lastMapKey) return;

    this.lastMapKey = key;
    const maps = this.buildLensMaps(qw, qh);
    if (!maps) return;

    const layers: Array<[SVGFEImageElement, string]> = [
      [mapImage, maps.disp],
      [specImage, maps.spec],
    ];
    for (const [image, href] of layers) {
      image.setAttribute('href', href);
      image.setAttribute('x', '0');
      image.setAttribute('y', '0');
      image.setAttribute('width', String(qw));
      image.setAttribute('height', String(qh));
    }

    const { maxDisp } = this.lensProfile(qw, qh);
    displace.setAttribute('scale', (maxDisp * GLASS_SCALE_RATIO).toFixed(3));
  }

  private lensProfile(
    cssWidth: number,
    cssHeight: number
  ): { bezel: number; profile: Float64Array; maxDisp: number } {
    const radius = Math.min(cssWidth, cssHeight) / 2;
    const bezel = Math.max(1, Math.min(GLASS_BEZEL, radius - 1, Math.min(cssWidth, cssHeight) / 2 - 1));
    const profile = refractionProfile(GLASS_THICKNESS, bezel, GLASS_IOR, GLASS_PROFILE_SAMPLES);
    let maxDisp = 1;
    for (const value of profile) {
      maxDisp = Math.max(maxDisp, Math.abs(value));
    }
    return { bezel, profile, maxDisp };
  }

  private buildLensMaps(cssWidth: number, cssHeight: number): LensMaps | null {
    const key = `${cssWidth}x${cssHeight}`;
    const cached = this.mapCache.get(key);
    if (cached) return cached;

    const { bezel, profile, maxDisp } = this.lensProfile(cssWidth, cssHeight);
    const radius = Math.min(cssWidth, cssHeight) / 2;
    const disp = generateDisplacementMap(cssWidth, cssHeight, radius, bezel, profile, maxDisp);
    const spec = generateSpecularMap(cssWidth, cssHeight, radius, bezel * 2.5);
    if (!disp || !spec) return null;

    const entry: LensMaps = { disp, spec };
    this.mapCache.set(key, entry);
    if (this.mapCache.size > MAX_MAP_ENTRIES) {
      const oldest = this.mapCache.keys().next().value;
      if (oldest !== undefined) this.mapCache.delete(oldest);
    }
    return entry;
  }

  private frame = (): void => {
    this.rafId = requestAnimationFrame(this.frame);

    const target = this.targets[this.activeIndex];
    if (target) {
      if (this.reduceMotion) {
        this.posX = target.x;
        this.halfWidth = target.halfWidth;
        this.velX = 0;
        this.velWidth = 0;
      } else {
        this.velX += (target.x - this.posX) * 0.012;
        this.velX *= 0.86;
        this.posX += this.velX;

        this.velWidth += (target.halfWidth - this.halfWidth) * 0.012;
        this.velWidth *= 0.86;
        this.halfWidth += this.velWidth;
      }
    }

    const swell = Math.max(this.pressTarget, Math.min(1, this.pulse * 1.5));
    this.pulse = Math.max(0, this.pulse - 0.013);
    this.press += (swell - this.press) * (swell > this.press ? 0.1 : 0.25);

    this.updatePill();
  };
}

let instance: LiquidGlassTabBar | null = null;

export function initLiquidGlassTabBar(): void {
  destroyLiquidGlassTabBar();
  instance = new LiquidGlassTabBar();
  instance.init();
}

export function destroyLiquidGlassTabBar(): void {
  instance?.destroy();
  instance = null;
}
