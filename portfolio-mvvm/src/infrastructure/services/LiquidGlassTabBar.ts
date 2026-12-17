const VERTEX_SHADER = `
attribute vec2 a;
void main() {
  gl_Position = vec4(a, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER = `
precision highp float;

uniform vec2 uSize;
uniform float uDpr;
uniform float uX;
uniform float uHW;
uniform float uHH;
uniform float uSw;
uniform float uStr;

float sdRR(vec2 p, vec2 hs, float r) {
  vec2 q = abs(p) - hs + r;
  return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
}

vec4 over(vec4 dst, vec4 src) {
  float a = src.a + dst.a * (1.0 - src.a);
  vec3 c = (src.rgb * src.a + dst.rgb * dst.a * (1.0 - src.a)) / max(a, 1e-5);
  return vec4(c, a);
}

void main() {
  vec2 p = vec2(gl_FragCoord.x, uSize.y * uDpr - gl_FragCoord.y) / uDpr;
  vec2 hs = vec2((uHW + uStr) * (1.0 + 0.04 * uSw), uHH * (1.0 + 0.12 * uSw));
  float R = hs.y;
  vec2 pt = p - vec2(uX, uSize.y * 0.5);
  float sd = sdRR(pt, hs, R);

  if (sd > 2.5) {
    gl_FragColor = vec4(0.0);
    return;
  }

  float dist = max(-sd, 0.0);
  float aa = 1.0 - smoothstep(-0.75, 1.25, sd);
  float bezel = min(22.0, R - 1.0);

  vec2 g = vec2(
    sdRR(pt + vec2(0.5, 0.0), hs, R) - sd,
    sdRR(pt + vec2(0.0, 0.5), hs, R) - sd
  );
  g = normalize(g + vec2(1e-5));

  // Bezel lighting ported from the sidebar/toggle references:
  // rim falloff, specular key light, inner shade, rim line and top sheen.
  vec2 L = normalize(vec2(0.5, -0.7));
  float rimFall = 1.0 - smoothstep(0.0, bezel * 0.4, dist);
  float spec = pow(abs(dot(g, L)) * rimFall, 1.5);
  float rim = smoothstep(0.0, 2.0, dist) * (1.0 - smoothstep(2.0, 5.0, dist));
  float topSheen = smoothstep(hs.y, -hs.y, pt.y);
  float innerShade = (1.0 - smoothstep(0.0, bezel * 0.6, dist)) * 0.28;

  // A faint outer bloom makes the lifted edge read against a black page.
  float bloom = exp(-max(sd, 0.0) / 4.5) * (1.0 - smoothstep(0.0, 2.2, sd)) * 0.3;

  float whiteAdd = spec * 0.95 + rim * 0.2 + topSheen * 0.07;
  float whiteAlpha = 1.0 - 1.0 / (1.0 + whiteAdd);

  vec4 col = vec4(0.0);
  col = over(col, vec4(0.02, 0.015, 0.01, innerShade * aa));
  col = over(col, vec4(1.0, 0.975, 0.935, clamp(whiteAlpha, 0.0, 0.94) * aa));
  col = over(col, vec4(1.0, 0.97, 0.92, bloom * aa));

  gl_FragColor = col;
}
`;

const SVG_NS = 'http://www.w3.org/2000/svg';
const FILTER_ID = 'liquid-glass-lens-filter';

const PILL_EXTRA = 16;
const PILL_INSET_Y = 4;

/*
 * Refraction model from the liquid-glass references:
 * - rounded-rect SDF gradient
 * - convex quartic bezel profile
 * - Snell refraction at ior 2.0 with a 28px glass thickness, clamped at 40px
 * The displacement map bends everything behind the pill (page content) while
 * the nav labels stay crisp above the lens, as in the references.
 */
const LENS_BEZEL_MAX = 22;
const LENS_THICKNESS = 28;
const LENS_IOR = 2.0;
const LENS_MAX_DISPLACEMENT = 40;
// >= 2 * max displacement so the full +/-40px range encodes without clipping.
const LENS_MAP_SCALE = 96;
const LENS_MAP_RESOLUTION = 2;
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

function sdRoundedRect(px: number, py: number, hx: number, hy: number, r: number): number {
  const qx = Math.abs(px) - hx + r;
  const qy = Math.abs(py) - hy + r;
  return Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - r;
}

function surfaceHeight(t: number): number {
  const s = 1 - t;
  return Math.pow(1 - Math.pow(s, 4), 0.25);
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
  private lensUsesSvgFilter = false;

  private canvas: HTMLCanvasElement | null = null;
  private gl: WebGLRenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private uniforms: Record<string, WebGLUniformLocation | null> = {};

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
  private dpr = 1;

  private rafId: number | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private mutationObserver: MutationObserver | null = null;
  private reduceMotion = false;
  private initialized = false;
  private cleanups: Array<() => void> = [];

  private lastPillKey = '';
  private lastMapKey = '';
  private mapCache = new Map<string, string>();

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

    const canvas = document.createElement('canvas');
    canvas.className = 'nav-glass-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    bar.appendChild(canvas);
    if (this.setupWebGL(canvas)) {
      this.canvas = canvas;
    } else {
      canvas.remove();
    }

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

    if (this.gl && this.program) {
      this.gl.deleteProgram(this.program);
    }
    this.gl = null;
    this.program = null;
    this.uniforms = {};

    this.canvas?.remove();
    this.canvas = null;
    this.lens?.remove();
    this.lens = null;
    this.slab?.remove();
    this.slab = null;
    this.lensDefs?.remove();
    this.lensDefs = null;
    this.lensMapImage = null;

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
    filter.setAttribute('x', '0');
    filter.setAttribute('y', '0');
    filter.setAttribute('width', '100%');
    filter.setAttribute('height', '100%');
    filter.setAttribute('color-interpolation-filters', 'sRGB');
    filter.setAttribute('filterUnits', 'objectBoundingBox');
    filter.setAttribute('primitiveUnits', 'userSpaceOnUse');

    const image = document.createElementNS(SVG_NS, 'feImage');
    image.setAttribute('x', '0');
    image.setAttribute('y', '0');
    // Explicit user-space dimensions are required: percentages resolve against
    // the zero-sized <svg> viewport, which would mis-scale the displacement map.
    image.setAttribute('width', '0');
    image.setAttribute('height', '0');
    image.setAttribute('preserveAspectRatio', 'none');
    image.setAttribute('result', 'map');

    const displace = document.createElementNS(SVG_NS, 'feDisplacementMap');
    displace.setAttribute('in', 'SourceGraphic');
    displace.setAttribute('in2', 'map');
    displace.setAttribute('scale', String(LENS_MAP_SCALE));
    displace.setAttribute('xChannelSelector', 'R');
    displace.setAttribute('yChannelSelector', 'G');

    filter.appendChild(image);

    // Reference-style chromatic fringe: red and blue channels refract
    // slightly less/more than green, visible only along the steep bezel edges.
    const channels = [
      { name: 'r', scale: 0.99, matrix: '1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0' },
      { name: 'g', scale: 1.0, matrix: '0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0' },
      { name: 'b', scale: 1.01, matrix: '0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0' },
    ];
    for (const channel of channels) {
      const isolate = document.createElementNS(SVG_NS, 'feColorMatrix');
      isolate.setAttribute('in', 'SourceGraphic');
      isolate.setAttribute('type', 'matrix');
      isolate.setAttribute('values', channel.matrix);
      isolate.setAttribute('result', `${channel.name}Source`);
      filter.appendChild(isolate);

      const shift = document.createElementNS(SVG_NS, 'feDisplacementMap');
      shift.setAttribute('in', `${channel.name}Source`);
      shift.setAttribute('in2', 'map');
      shift.setAttribute('scale', String(LENS_MAP_SCALE * channel.scale));
      shift.setAttribute('xChannelSelector', 'R');
      shift.setAttribute('yChannelSelector', 'G');
      shift.setAttribute('result', `${channel.name}Disp`);
      filter.appendChild(shift);
    }

    // Channels are disjoint, so screen blending recombines them additively.
    const blendRg = document.createElementNS(SVG_NS, 'feBlend');
    blendRg.setAttribute('in', 'rDisp');
    blendRg.setAttribute('in2', 'gDisp');
    blendRg.setAttribute('mode', 'screen');
    blendRg.setAttribute('result', 'rgDisp');
    filter.appendChild(blendRg);

    const blendRgb = document.createElementNS(SVG_NS, 'feBlend');
    blendRgb.setAttribute('in', 'rgDisp');
    blendRgb.setAttribute('in2', 'bDisp');
    blendRgb.setAttribute('mode', 'screen');
    blendRgb.setAttribute('result', 'rgbDisp');
    filter.appendChild(blendRgb);

    const clip = document.createElementNS(SVG_NS, 'feComposite');
    clip.setAttribute('in', 'rgbDisp');
    clip.setAttribute('in2', 'SourceGraphic');
    clip.setAttribute('operator', 'in');
    filter.appendChild(clip);

    svg.appendChild(filter);
    document.body.appendChild(svg);

    this.lensDefs = svg;
    this.lensMapImage = image;
  }

  private setupWebGL(canvas: HTMLCanvasElement): boolean {
    const gl = canvas.getContext('webgl', {
      alpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      powerPreference: 'high-performance',
    });
    if (!gl) return false;

    const program = this.createProgram(gl);
    if (!program) return false;

    gl.useProgram(program);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const location = gl.getAttribLocation(program, 'a');
    if (location < 0) return false;
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(location, 2, gl.FLOAT, false, 0, 0);

    this.gl = gl;
    this.program = program;
    this.uniforms = {
      uSize: gl.getUniformLocation(program, 'uSize'),
      uDpr: gl.getUniformLocation(program, 'uDpr'),
      uX: gl.getUniformLocation(program, 'uX'),
      uHW: gl.getUniformLocation(program, 'uHW'),
      uHH: gl.getUniformLocation(program, 'uHH'),
      uSw: gl.getUniformLocation(program, 'uSw'),
      uStr: gl.getUniformLocation(program, 'uStr'),
    };
    return true;
  }

  private createProgram(gl: WebGLRenderingContext): WebGLProgram | null {
    const vertex = this.compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
    const fragment = this.compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
    if (!vertex || !fragment) return null;

    const program = gl.createProgram();
    if (!program) return null;
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.linkProgram(program);
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      console.error(gl.getProgramInfoLog(program));
      gl.deleteProgram(program);
      return null;
    }
    return program;
  }

  private compileShader(gl: WebGLRenderingContext, type: number, source: string): WebGLShader | null {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      console.error(gl.getShaderInfoLog(shader));
      gl.deleteShader(shader);
      return null;
    }
    return shader;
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
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);

    const canvas = this.canvas;
    const gl = this.gl;
    if (canvas && gl) {
      canvas.style.width = `${this.width}px`;
      canvas.style.height = `${this.height}px`;
      canvas.width = Math.max(1, Math.round(this.width * this.dpr));
      canvas.height = Math.max(1, Math.round(this.height * this.dpr));
      gl.viewport(0, 0, canvas.width, canvas.height);
    }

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
    if (!mapImage) return;

    // Quantize size so the displacement map is rebuilt in small steps while the
    // pill stretches, then lands on the exact rest dimensions.
    const qw = Math.max(32, Math.round(width / 2) * 2);
    const qh = Math.max(16, Math.round(height / 2) * 2);
    const key = `${qw}x${qh}`;
    if (key === this.lastMapKey) return;

    this.lastMapKey = key;
    const url = this.buildLensMap(qw, qh);
    if (!url) return;
    mapImage.setAttribute('href', url);
    mapImage.setAttribute('x', '0');
    mapImage.setAttribute('y', '0');
    mapImage.setAttribute('width', String(qw));
    mapImage.setAttribute('height', String(qh));
  }

  private buildLensMap(cssWidth: number, cssHeight: number): string {
    const key = `${cssWidth}x${cssHeight}`;
    const cached = this.mapCache.get(key);
    if (cached) return cached;

    const resolution = LENS_MAP_RESOLUTION;
    const bw = Math.max(8, Math.round(cssWidth * resolution));
    const bh = Math.max(8, Math.round(cssHeight * resolution));
    const canvas = document.createElement('canvas');
    canvas.width = bw;
    canvas.height = bh;

    const ctx = canvas.getContext('2d');
    if (!ctx) return '';

    const image = ctx.createImageData(bw, bh);
    const data = image.data;
    const halfW = cssWidth / 2;
    const halfH = cssHeight / 2;
    const radius = Math.min(halfW, halfH);
    const bezel = Math.max(1, Math.min(LENS_BEZEL_MAX, radius - 1));

    for (let j = 0; j < bh; j++) {
      const py = ((j + 0.5) / bh - 0.5) * cssHeight;
      for (let i = 0; i < bw; i++) {
        const px = ((i + 0.5) / bw - 0.5) * cssWidth;
        const sd = sdRoundedRect(px, py, halfW, halfH, radius);
        const dist = Math.max(-sd, 0);
        const t = Math.min(Math.max(dist / bezel, 0), 1);
        const h = surfaceHeight(t);
        const dt = 0.001;
        const dh = (surfaceHeight(Math.min(t + dt, 1)) - h) / dt;
        const slope = Math.atan(dh * (LENS_THICKNESS / bezel));
        const thetaR = Math.asin(Math.min(Math.max(Math.sin(slope) / LENS_IOR, -1), 1));
        const displacement = Math.min(
          h * LENS_THICKNESS * (Math.tan(slope) - Math.tan(thetaR)),
          LENS_MAX_DISPLACEMENT
        );

        const gx = sdRoundedRect(px + 0.5, py, halfW, halfH, radius) - sd;
        const gy = sdRoundedRect(px, py + 0.5, halfW, halfH, radius) - sd;
        const gl = Math.hypot(gx, gy) + 1e-5;
        const dx = -(gx / gl) * displacement;
        const dy = -(gy / gl) * displacement;

        const k = (j * bw + i) * 4;
        data[k] = Math.max(0, Math.min(255, Math.round((0.5 + dx / LENS_MAP_SCALE) * 255)));
        data[k + 1] = Math.max(0, Math.min(255, Math.round((0.5 + dy / LENS_MAP_SCALE) * 255)));
        data[k + 2] = 128;
        data[k + 3] = 255;
      }
    }

    ctx.putImageData(image, 0, 0);
    const url = canvas.toDataURL('image/png');
    this.mapCache.set(key, url);
    if (this.mapCache.size > MAX_MAP_ENTRIES) {
      const oldest = this.mapCache.keys().next().value;
      if (oldest !== undefined) this.mapCache.delete(oldest);
    }
    return url;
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

    const geometry = this.updatePill();
    if (!this.bar?.classList.contains('is-visible')) return;
    this.draw(geometry);
  };

  private draw(geometry: PillGeometry): void {
    const gl = this.gl;
    const canvas = this.canvas;
    if (!gl || !canvas) return;

    gl.useProgram(this.program);
    gl.uniform2f(this.uniforms.uSize, this.width, this.height);
    gl.uniform1f(this.uniforms.uDpr, this.dpr);
    gl.uniform1f(this.uniforms.uX, this.posX);
    gl.uniform1f(this.uniforms.uHW, this.halfWidth);
    gl.uniform1f(this.uniforms.uHH, geometry.halfHeight);
    gl.uniform1f(this.uniforms.uSw, this.press);
    gl.uniform1f(this.uniforms.uStr, geometry.stretch);

    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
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
