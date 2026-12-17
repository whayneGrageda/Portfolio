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

float surfaceHeight(float t) {
  float s = 1.0 - t;
  return pow(1.0 - s * s * s * s, 0.25);
}

void main() {
  vec2 p = vec2(gl_FragCoord.x, uSize.y * uDpr - gl_FragCoord.y) / uDpr;
  vec2 hs = vec2((uHW + uStr) * (1.0 + 0.04 * uSw), uHH * (1.0 + 0.12 * uSw));
  float R = min(hs.x, hs.y);
  vec2 pt = p - vec2(uX, uSize.y * 0.5);
  float sd = sdRR(pt, hs, R);

  vec4 outColor = vec4(0.0);

  if (sd < 1.5) {
    float dist = max(-sd, 0.0);
    float bezel = min(14.0, R - 1.0);
    float t = clamp(dist / bezel, 0.0, 1.0);
    float h = surfaceHeight(t);

    vec2 g = vec2(
      sdRR(pt + vec2(0.5, 0.0), hs, R) - sd,
      sdRR(pt + vec2(0.0, 0.5), hs, R) - sd
    );
    g = normalize(g + 1e-5);

    float rimFall = 1.0 - smoothstep(0.0, bezel * 0.4, dist);
    float spec = pow(abs(dot(g, normalize(vec2(0.5, -0.7)))) * rimFall, 1.5);
    float innerRim = smoothstep(0.0, 2.0, dist) * (1.0 - smoothstep(2.0, 5.0, dist));
    float shade = (1.0 - smoothstep(0.0, bezel * 0.6, dist)) * 0.3;
    float fill = smoothstep(0.0, 1.5, dist);

    vec3 glass = vec3(1.0, 0.94, 0.84);
    glass *= mix(1.0, 0.62, shade);
    glass += vec3(0.06 * h);
    glass += vec3(spec * 0.95);
    glass += vec3(innerRim * 0.30);
    glass += vec3(0.05 * smoothstep(hs.y, -hs.y, pt.y));

    float alpha = fill * (0.12 + 0.08 * uSw) + h * 0.03 + spec * 0.72 + innerRim * 0.26;
    alpha = clamp(alpha, 0.0, 0.92);

    outColor = vec4(glass, alpha);
  }

  gl_FragColor = outColor;
}
`;

type LinkTarget = {
  x: number;
  halfWidth: number;
};

class LiquidGlassTabBar {
  private bar: HTMLElement | null = null;
  private blurEl: HTMLDivElement | null = null;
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

  init(): void {
    const bar = document.querySelector<HTMLElement>('.nav-tabbar');
    if (!bar) return;

    this.bar = bar;
    this.reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.links = Array.from(bar.querySelectorAll<HTMLElement>('.nav-link'));

    const blur = document.createElement('div');
    blur.className = 'nav-glass-blur';
    blur.setAttribute('aria-hidden', 'true');
    bar.insertBefore(blur, bar.firstChild);
    this.blurEl = blur;

    const canvas = document.createElement('canvas');
    canvas.className = 'nav-glass-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    bar.insertBefore(canvas, blur.nextSibling);
    this.canvas = canvas;

    const gl = canvas.getContext('webgl', {
      alpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      powerPreference: 'high-performance',
    });

    if (!gl) {
      canvas.remove();
      blur.remove();
      this.canvas = null;
      this.blurEl = null;
      return;
    }

    this.gl = gl;
    const program = this.createProgram(gl);
    if (!program) {
      canvas.remove();
      blur.remove();
      this.canvas = null;
      this.blurEl = null;
      return;
    }

    this.program = program;
    gl.useProgram(program);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const location = gl.getAttribLocation(program, 'a');
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(location, 2, gl.FLOAT, false, 0, 0);

    this.uniforms = {
      uSize: gl.getUniformLocation(program, 'uSize'),
      uDpr: gl.getUniformLocation(program, 'uDpr'),
      uX: gl.getUniformLocation(program, 'uX'),
      uHW: gl.getUniformLocation(program, 'uHW'),
      uHH: gl.getUniformLocation(program, 'uHH'),
      uSw: gl.getUniformLocation(program, 'uSw'),
      uStr: gl.getUniformLocation(program, 'uStr'),
    };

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

    document.fonts?.ready.then(() => this.resize()).catch(() => undefined);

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

    if (this.canvas) {
      this.canvas.remove();
      this.canvas = null;
    }

    if (this.blurEl) {
      this.blurEl.remove();
      this.blurEl = null;
    }

    this.bar?.classList.remove('is-liquid');
    this.bar = null;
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

    bar.addEventListener('pointerdown', onPointerDown);
    bar.addEventListener('pointerup', onPointerUp);
    bar.addEventListener('pointerleave', onPointerUp);
    bar.addEventListener('pointercancel', onPointerUp);
    bar.addEventListener('click', onClick);

    this.cleanups.push(() => {
      bar.removeEventListener('pointerdown', onPointerDown);
      bar.removeEventListener('pointerup', onPointerUp);
      bar.removeEventListener('pointerleave', onPointerUp);
      bar.removeEventListener('pointercancel', onPointerUp);
      bar.removeEventListener('click', onClick);
    });
  }

  private syncActive(): void {
    const index = this.links.findIndex((link) => link.classList.contains('active'));
    if (index < 0) return;
    if (index !== this.activeIndex) {
      this.activeIndex = index;
      this.pulse = 1;
    }
    this.measure();
  }

  private measure(): void {
    if (!this.bar) return;

    this.links = Array.from(this.bar.querySelectorAll<HTMLElement>('.nav-link'));
    const activeIndex = this.links.findIndex((link) => link.classList.contains('active'));
    if (activeIndex >= 0) this.activeIndex = activeIndex;

    this.targets = this.links.map((link) => ({
      x: link.offsetLeft + link.offsetWidth / 2,
      halfWidth: Math.max(12, link.offsetWidth / 2 + 1),
    }));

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
    const canvas = this.canvas;
    const gl = this.gl;
    if (!bar || !canvas || !gl) return;

    this.width = Math.max(1, bar.scrollWidth);
    this.height = Math.max(1, bar.clientHeight);
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);

    canvas.style.width = `${this.width}px`;
    canvas.style.height = `${this.height}px`;
    canvas.width = Math.round(this.width * this.dpr);
    canvas.height = Math.round(this.height * this.dpr);

    gl.viewport(0, 0, canvas.width, canvas.height);
    this.measure();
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

    this.updateBlur();
    if (!this.bar?.classList.contains('is-visible')) return;
    this.draw();
  };

  private updateBlur(): void {
    const blur = this.blurEl;
    if (!blur) return;

    const halfHeight = Math.max(9, (this.height - 10) / 2);
    const stretch = Math.min(Math.abs(this.velX) * 0.9, 10);
    const width = 2 * (this.halfWidth + stretch) * (1 + 0.04 * this.press);
    const height = 2 * halfHeight * (1 + 0.12 * this.press);
    const left = this.posX - width / 2;
    const top = this.height / 2 - height / 2;

    blur.style.transform = `translate3d(${left.toFixed(2)}px, ${top.toFixed(2)}px, 0)`;
    blur.style.width = `${width.toFixed(2)}px`;
    blur.style.height = `${height.toFixed(2)}px`;
  }

  private draw(): void {
    const gl = this.gl;
    if (!gl) return;

    const halfHeight = Math.max(9, (this.height - 10) / 2);
    const stretch = Math.min(Math.abs(this.velX) * 0.9, 10);

    gl.useProgram(this.program);
    gl.uniform2f(this.uniforms.uSize, this.width, this.height);
    gl.uniform1f(this.uniforms.uDpr, this.dpr);
    gl.uniform1f(this.uniforms.uX, this.posX);
    gl.uniform1f(this.uniforms.uHW, this.halfWidth);
    gl.uniform1f(this.uniforms.uHH, halfHeight);
    gl.uniform1f(this.uniforms.uSw, this.press);
    gl.uniform1f(this.uniforms.uStr, stretch);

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
