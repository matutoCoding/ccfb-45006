// WebGL2 眼底全景阅片器：
//  - 单张全景纹理渲染，四种看法（原色 / 对比度增强 / 绿通道 / 伪彩）
//  - 平移 / 滚轮缩放 / 点击取世界坐标
//  - 可选第二张对齐全景（随访对比）：滑动 wipe 或 50% 混合
//  - 上层 2D canvas 绘制标注 / 分区 / 关键点（由页面注入 renderer）

export type ViewMode = 'natural' | 'contrast' | 'green' | 'pseudo';
export type CompareMode = 'off' | 'wipe' | 'blend';

export interface ViewTransform {
  cssW: number;
  cssH: number;
  dpr: number;
  scale: number; // CSS 像素 / 全景像素
  cx: number;
  cy: number;
  toScreen: (wx: number, wy: number) => [number, number];
  toWorld: (sx: number, sy: number) => [number, number];
}

export interface ViewerCallbacks {
  onWorldClick?: (wx: number, wy: number, ev: PointerEvent) => void;
  onPointerMove?: (wx: number, wy: number, ev: PointerEvent) => void;
  onWipeChange?: (wipe: number) => void;
  onViewChange?: (v: ViewTransform) => void;
}

const VERT = `#version 300 es
precision highp float;
in vec2 aPos;
uniform vec2 uWorldSize;
uniform vec2 uCamCenter;
uniform float uScale;
uniform vec2 uCssSize;
out vec2 vWorld;
void main() {
  vWorld = aPos * uWorldSize;
  vec2 screen = (vWorld - uCamCenter) * uScale + uCssSize * 0.5;
  vec2 clip = vec2(screen.x / uCssSize.x * 2.0 - 1.0, 1.0 - screen.y / uCssSize.y * 2.0);
  gl_Position = vec4(clip, 0.0, 1.0);
}`;

const FRAG = `#version 300 es
precision highp float;
in vec2 vWorld;
uniform sampler2D uTexA;
uniform sampler2D uTexB;
uniform int uMode;
uniform int uHasB;
uniform int uCompareMode;
uniform float uWipe;
uniform vec2 uViewport;
uniform vec2 uSizeA;
uniform vec2 uSizeB;
uniform float uH[9];
out vec4 frag;

vec3 pseudoPalette(float t) {
  t = clamp(t, 0.0, 1.0);
  vec3 c;
  if (t < 0.25) c = mix(vec3(0.02,0.0,0.16), vec3(0.10,0.25,0.75), t/0.25);
  else if (t < 0.5) c = mix(vec3(0.10,0.25,0.75), vec3(0.0,0.85,0.95), (t-0.25)/0.25);
  else if (t < 0.75) c = mix(vec3(0.0,0.85,0.95), vec3(0.25,0.85,0.20), (t-0.5)/0.25);
  else c = mix(vec3(0.25,0.85,0.20), vec3(1.0,0.85,0.12), (t-0.75)/0.25);
  return c;
}

vec3 applyMode(vec3 c) {
  if (uMode == 1) {
    c = (c - 0.5) * 1.42 + 0.5;
    c = pow(clamp(c, 0.0, 1.0), vec3(0.93));
  } else if (uMode == 2) {
    float g = clamp((c.g - 0.30) * 1.75 + 0.36, 0.0, 1.0);
    c = vec3(g * 0.30, g * 1.06, g * 0.28);
  } else if (uMode == 3) {
    float l = dot(c, vec3(0.299, 0.587, 0.114));
    l = clamp((l - 0.22) * 1.55 + 0.38, 0.0, 1.0);
    c = pseudoPalette(l);
  }
  return clamp(c, 0.0, 1.0);
}

void main() {
  vec2 uvA = vec2(vWorld.x / uSizeA.x, vWorld.y / uSizeA.y);
  vec3 col = texture(uTexA, uvA).rgb;

  if (uHasB == 1) {
    float d = uH[6] * vWorld.x + uH[7] * vWorld.y + uH[8];
    vec2 pb = vec2(
      (uH[0]*vWorld.x + uH[1]*vWorld.y + uH[2]) / d,
      (uH[3]*vWorld.x + uH[4]*vWorld.y + uH[5]) / d
    );
    bool inB = pb.x >= 0.0 && pb.y >= 0.0 && pb.x <= uSizeB.x && pb.y <= uSizeB.y;
    vec3 bcol = inB ? texture(uTexB, vec2(pb.x/uSizeB.x, pb.y/uSizeB.y)).rgb : vec3(0.0);
    float screenFrac = gl_FragCoord.x / uViewport.x;
    if (uCompareMode == 1) {
      col = screenFrac < uWipe ? col : bcol;
    } else if (uCompareMode == 2) {
      col = mix(col, bcol, 0.5);
    }
  }
  frag = vec4(applyMode(col), 1.0);
}`;

function compile(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type)!;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    throw new Error('Shader 编译失败: ' + gl.getShaderInfoLog(sh));
  }
  return sh;
}

export class FundusViewer {
  readonly container: HTMLDivElement;
  private glCanvas: HTMLCanvasElement;
  private overlay: HTMLCanvasElement;
  private ctx2d: CanvasRenderingContext2D;
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private vao: WebGLVertexArrayObject;
  private texA: WebGLTexture | null = null;
  private texB: WebGLTexture | null = null;
  private uniform: Record<string, WebGLUniformLocation | null> = {};
  private ro: ResizeObserver;
  private raf = 0;

  worldW = 1;
  worldH = 1;
  cam = { cx: 0.5, cy: 0.5, scale: 1 };
  mode: ViewMode = 'natural';
  compareMode: CompareMode = 'off';
  wipe = 0.5;
  hAtoB: number[] | null = null;
  sizeB = { w: 1, h: 1 };
  overlayRenderer: ((ctx: CanvasRenderingContext2D, view: ViewTransform) => void) | null = null;
  callbacks: ViewerCallbacks = {};

  private dragging = false;
  private wipeDragging = false;
  private downX = 0;
  private downY = 0;
  private lastX = 0;
  private lastY = 0;
  private moved = false;
  private cssW = 1;
  private cssH = 1;
  private dpr = 1;
  private fitScale = 1;

  constructor(container: HTMLElement) {
    this.container = document.createElement('div');
    this.container.className = 'viewer-shell';
    container.appendChild(this.container);
    this.glCanvas = document.createElement('canvas');
    this.glCanvas.className = 'viewer-gl';
    this.overlay = document.createElement('canvas');
    this.overlay.className = 'viewer-overlay';
    this.container.appendChild(this.glCanvas);
    this.container.appendChild(this.overlay);
    const ctx2d = this.overlay.getContext('2d');
    if (!ctx2d) throw new Error('2D context 不可用');
    this.ctx2d = ctx2d;
    const gl = this.glCanvas.getContext('webgl2', { antialias: true, preserveDrawingBuffer: false });
    if (!gl) throw new Error('当前浏览器不支持 WebGL2');
    this.gl = gl;

    const vs = compile(gl, gl.VERTEX_SHADER, VERT);
    const fs = compile(gl, gl.FRAGMENT_SHADER, FRAG);
    const prog = gl.createProgram()!;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error('Program 链接失败: ' + gl.getProgramInfoLog(prog));
    }
    this.program = prog;
    gl.useProgram(prog);
    for (const name of ['uWorldSize', 'uCamCenter', 'uScale', 'uCssSize', 'uTexA', 'uTexB', 'uMode', 'uHasB', 'uCompareMode', 'uWipe', 'uViewport', 'uSizeA', 'uSizeB', 'uH']) {
      this.uniform[name] = gl.getUniformLocation(prog, name);
    }
    // 全屏四边形（aPos 为 0..1 世界归一化坐标）
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'aPos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    gl.uniform1i(this.uniform.uTexA, 0);
    gl.uniform1i(this.uniform.uTexB, 1);

    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(this.container);
    this.bindEvents();
    this.resize();
  }

  private bindEvents(): void {
    const c = this.container;
    c.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    c.addEventListener('pointermove', (e) => this.onPointerMove(e));
    window.addEventListener('pointerup', (e) => this.onPointerUp(e));
    c.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    c.addEventListener('dblclick', () => this.fit());
  }

  private eventPos(e: PointerEvent | WheelEvent): [number, number] {
    const r = this.glCanvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  private dividerX(): number {
    return this.wipe * this.cssW;
  }

  private onPointerDown(e: PointerEvent): void {
    const [x, y] = this.eventPos(e);
    this.downX = x;
    this.downY = y;
    this.lastX = x;
    this.lastY = y;
    this.moved = false;
    // wipe 分割条拖拽优先
    if (this.compareMode === 'wipe' && Math.abs(x - this.dividerX()) < 14) {
      this.wipeDragging = true;
      this.container.setPointerCapture?.(e.pointerId);
      return;
    }
    this.dragging = true;
    this.container.setPointerCapture?.(e.pointerId);
    this.container.classList.add('is-panning');
  }

  private onPointerMove(e: PointerEvent): void {
    const [x, y] = this.eventPos(e);
    const [wx, wy] = this.toWorld(x, y);
    this.callbacks.onPointerMove?.(wx, wy, e);
    if (this.wipeDragging) {
      this.wipe = Math.max(0.02, Math.min(0.98, x / this.cssW));
      this.callbacks.onWipeChange?.(this.wipe);
      this.scheduleRender();
      return;
    }
    if (!this.dragging) return;
    const dx = x - this.lastX;
    const dy = y - this.lastY;
    if (Math.abs(x - this.downX) + Math.abs(y - this.downY) > 5) this.moved = true;
    this.lastX = x;
    this.lastY = y;
    this.cam.cx -= dx / this.cam.scale;
    this.cam.cy -= dy / this.cam.scale;
    this.scheduleRender();
    this.emitView();
  }

  private onPointerUp(e: PointerEvent): void {
    const wasWipe = this.wipeDragging;
    this.wipeDragging = false;
    if (this.dragging) {
      this.dragging = false;
      this.container.classList.remove('is-panning');
    }
    if (!wasWipe && !this.moved) {
      const [x, y] = this.eventPos(e);
      const [wx, wy] = this.toWorld(x, y);
      this.callbacks.onWorldClick?.(wx, wy, e);
    }
  }

  private onWheel(e: WheelEvent): void {
    e.preventDefault();
    const [x, y] = this.eventPos(e);
    const factor = Math.exp(-e.deltaY * 0.0012);
    const newScale = Math.max(this.fitScale * 0.4, Math.min(this.fitScale * 16, this.cam.scale * factor));
    const [wx, wy] = this.toWorld(x, y);
    this.cam.scale = newScale;
    this.cam.cx = wx - (x - this.cssW / 2) / newScale;
    this.cam.cy = wy - (y - this.cssH / 2) / newScale;
    this.scheduleRender();
    this.emitView();
  }

  resize(): void {
    const r = this.container.getBoundingClientRect();
    this.cssW = Math.max(50, r.width);
    this.cssH = Math.max(50, r.height);
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    for (const cv of [this.glCanvas, this.overlay]) {
      cv.width = Math.round(this.cssW * this.dpr);
      cv.height = Math.round(this.cssH * this.dpr);
      cv.style.width = `${this.cssW}px`;
      cv.style.height = `${this.cssH}px`;
    }
    this.gl.viewport(0, 0, this.glCanvas.width, this.glCanvas.height);
    this.fitScale = Math.min(this.cssW / this.worldW, this.cssH / this.worldH);
    if (this.cam.scale === 1 || this.cam.scale < this.fitScale * 0.5) {
      this.fit();
    } else {
      this.scheduleRender();
    }
  }

  fit(): void {
    this.cam.scale = Math.min(this.cssW / this.worldW, this.cssH / this.worldH) * 0.98;
    this.cam.cx = this.worldW / 2;
    this.cam.cy = this.worldH / 2;
    this.scheduleRender();
    this.emitView();
  }

  zoomBy(factor: number): void {
    const ns = Math.max(this.fitScale * 0.4, Math.min(this.fitScale * 16, this.cam.scale * factor));
    this.cam.scale = ns;
    this.scheduleRender();
    this.emitView();
  }

  centerOn(wx: number, wy: number, zoom?: number): void {
    if (zoom) this.cam.scale = zoom;
    this.cam.cx = wx;
    this.cam.cy = wy;
    this.scheduleRender();
    this.emitView();
  }

  toScreen(wx: number, wy: number): [number, number] {
    return [
      (wx - this.cam.cx) * this.cam.scale + this.cssW / 2,
      (wy - this.cam.cy) * this.cam.scale + this.cssH / 2,
    ];
  }

  toWorld(sx: number, sy: number): [number, number] {
    return [
      this.cam.cx + (sx - this.cssW / 2) / this.cam.scale,
      this.cam.cy + (sy - this.cssH / 2) / this.cam.scale,
    ];
  }

  getView(): ViewTransform {
    return {
      cssW: this.cssW,
      cssH: this.cssH,
      dpr: this.dpr,
      scale: this.cam.scale,
      cx: this.cam.cx,
      cy: this.cam.cy,
      toScreen: (x, y) => this.toScreen(x, y),
      toWorld: (x, y) => this.toWorld(x, y),
    };
  }

  private emitView(): void {
    this.callbacks.onViewChange?.(this.getView());
  }

  /** 设置主全景纹理（ImageData / canvas / ImageBitmap） */
  setPanorama(source: ImageData | HTMLCanvasElement | ImageBitmap, w?: number, h?: number): void {
    const width = w ?? ('width' in source ? (source as { width: number }).width : 0);
    const height = h ?? ('height' in source ? (source as { height: number }).height : 0);
    this.worldW = width;
    this.worldH = height;
    const gl = this.gl;
    if (!this.texA) this.texA = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.texA);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source as TexImageSource);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.resize();
    this.fit();
  }

  setCompare(sourceB: ImageData | HTMLCanvasElement | ImageBitmap | null, hAtoB: number[] | null, mode: CompareMode, wipe = this.wipe): void {
    this.compareMode = mode;
    this.hAtoB = hAtoB;
    this.wipe = wipe;
    const gl = this.gl;
    if (sourceB && hAtoB) {
      const w = ('width' in sourceB ? (sourceB as { width: number }).width : 1);
      const h = ('height' in sourceB ? (sourceB as { height: number }).height : 1);
      this.sizeB = { w, h };
      if (!this.texB) this.texB = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.texB);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sourceB as TexImageSource);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    } else {
      this.texB = null;
    }
    this.scheduleRender();
  }

  setMode(mode: ViewMode): void {
    this.mode = mode;
    this.scheduleRender();
  }

  /** 仅切换对比显示模式 / 滑杆位置（不重新上传纹理） */
  setCompareMode(mode: CompareMode, wipe?: number): void {
    this.compareMode = mode;
    if (wipe !== undefined) this.wipe = Math.max(0.02, Math.min(0.98, wipe));
    this.scheduleRender();
  }

  setWipe(w: number): void {
    this.wipe = Math.max(0.02, Math.min(0.98, w));
    this.scheduleRender();
  }

  scheduleRender(): void {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.renderGl();
      this.renderOverlay();
    });
  }

  private renderGl(): void {
    const gl = this.gl;
    gl.viewport(0, 0, this.glCanvas.width, this.glCanvas.height);
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texA);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.texB);
    gl.uniform2f(this.uniform.uWorldSize, this.worldW, this.worldH);
    gl.uniform2f(this.uniform.uCamCenter, this.cam.cx, this.cam.cy);
    gl.uniform1f(this.uniform.uScale, this.cam.scale);
    gl.uniform2f(this.uniform.uCssSize, this.cssW, this.cssH);
    gl.uniform2f(this.uniform.uViewport, this.glCanvas.width, this.glCanvas.height);
    gl.uniform2f(this.uniform.uSizeA, this.worldW, this.worldH);
    gl.uniform2f(this.uniform.uSizeB, this.sizeB.w, this.sizeB.h);
    gl.uniform1i(this.uniform.uMode, ['natural', 'contrast', 'green', 'pseudo'].indexOf(this.mode));
    gl.uniform1i(this.uniform.uHasB, this.texB && this.hAtoB ? 1 : 0);
    gl.uniform1i(this.uniform.uCompareMode, this.compareMode === 'wipe' ? 1 : this.compareMode === 'blend' ? 2 : 0);
    gl.uniform1f(this.uniform.uWipe, this.wipe);
    if (this.hAtoB) gl.uniform1fv(this.uniform.uH, new Float32Array(this.hAtoB));
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  private renderOverlay(): void {
    const ctx = this.ctx2d;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.cssW, this.cssH);
    const view = this.getView();
    this.overlayRenderer?.(ctx, view);
    // wipe 分割条
    if (this.compareMode === 'wipe' && this.texB) {
      const x = this.dividerX();
      ctx.save();
      ctx.strokeStyle = 'rgba(255,255,255,0.95)';
      ctx.lineWidth = 2;
      ctx.shadowColor = 'rgba(0,0,0,0.6)';
      ctx.shadowBlur = 6;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, this.cssH);
      ctx.stroke();
      ctx.restore();
      // 手柄
      ctx.save();
      ctx.fillStyle = '#2563eb';
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 2;
      const hy = this.cssH / 2;
      ctx.beginPath();
      ctx.roundRect(x - 22, hy - 16, 44, 32, 8);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#fff';
      ctx.font = '14px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('⇔', x, hy + 1);
      ctx.restore();
      // 两侧标签
      ctx.font = '12px sans-serif';
      ctx.textAlign = 'left';
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      ctx.shadowColor = 'rgba(0,0,0,0.8)';
      ctx.shadowBlur = 4;
      ctx.fillText('基线检查 A', 12, 22);
      ctx.textAlign = 'right';
      ctx.fillText('随访检查 B', this.cssW - 12, 22);
      ctx.shadowBlur = 0;
    }
  }

  redrawOverlay(): void {
    this.scheduleRender();
  }

  destroy(): void {
    this.ro.disconnect();
    if (this.raf) cancelAnimationFrame(this.raf);
    this.container.remove();
  }
}
