/**
 * WebGL2 全景渲染器：把等距柱状全景作为纹理绘制，
 * 在 GPU 上实现自然/绿通道/增强/伪彩四种视图，支持平移缩放。
 */
import type { RasterImage, ViewMode } from '../core/types.ts';

const VERT = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
uniform vec2 u_translate;
uniform float u_scale;
uniform vec2 u_viewport;
void main() {
  vec2 p = a_pos * u_scale + u_translate;
  v_uv = vec2((a_pos.x + 1.0) * 0.5, 1.0 - (a_pos.y + 1.0) * 0.5);
  gl_Position = vec4(p, 0.0, 1.0);
}`;

const FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;
uniform sampler2D u_tex;
uniform int u_mode;
uniform float u_contrast;
void main() {
  vec4 c = texture(u_tex, v_uv);
  if (c.a < 0.04) { outColor = vec4(0.0); return; }
  vec3 col;
  if (u_mode == 0) {
    // 自然
    col = c.rgb;
  } else if (u_mode == 1) {
    // 绿通道灰度
    float g = c.g;
    col = vec3(g);
  } else if (u_mode == 2) {
    // 增强：绿通道 + 对比度拉伸
    float g = clamp((c.g - 0.5) * u_contrast + 0.5, 0.0, 1.0);
    col = vec3(g);
  } else {
    // 伪彩：热度色带
    float t = c.g;
    vec3 deep = vec3(0.05, 0.09, 0.38);
    vec3 cyan = vec3(0.09, 0.63, 0.75);
    vec3 yellow = vec3(0.91, 0.88, 0.38);
    vec3 red = vec3(0.88, 0.25, 0.19);
    vec3 pc;
    if (t < 0.33) pc = mix(deep, cyan, t / 0.33);
    else if (t < 0.66) pc = mix(cyan, yellow, (t - 0.33) / 0.33);
    else pc = mix(yellow, red, (t - 0.66) / 0.34);
    col = pc;
  }
  outColor = vec4(col, c.a);
}`;

function compile(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type)!;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    throw new Error('shader 编译失败: ' + gl.getShaderInfoLog(sh));
  }
  return sh;
}

export class PanoRenderer {
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private texture: WebGLTexture | null = null;
  private vao: WebGLVertexArrayObject;
  private loc: { translate: WebGLUniformLocation; scale: WebGLUniformLocation; mode: WebGLUniformLocation; contrast: WebGLUniformLocation };
  private mode: ViewMode = 'natural';
  private translate: [number, number] = [0, 0];
  private scale = 1;

  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { premultipliedAlpha: false });
    if (!gl) throw new Error('当前浏览器不支持 WebGL2');
    this.gl = gl;
    const vs = compile(gl, gl.VERTEX_SHADER, VERT);
    const fs = compile(gl, gl.FRAGMENT_SHADER, FRAG);
    const program = gl.createProgram()!;
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error('program 链接失败: ' + gl.getProgramInfoLog(program));
    }
    this.program = program;
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
    const posLoc = gl.getAttribLocation(program, 'a_pos');
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);
    this.vao = vao;
    this.loc = {
      translate: gl.getUniformLocation(program, 'u_translate')!,
      scale: gl.getUniformLocation(program, 'u_scale')!,
      mode: gl.getUniformLocation(program, 'u_mode')!,
      contrast: gl.getUniformLocation(program, 'u_contrast')!,
    };
    gl.clearColor(0.02, 0.02, 0.03, 1);
  }

  setImage(img: RasterImage) {
    const gl = this.gl;
    if (this.texture) gl.deleteTexture(this.texture);
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, img.width, img.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, img.data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.texture = tex;
  }

  setMode(mode: ViewMode) {
    this.mode = mode;
    this.draw();
  }

  setPan(dx: number, dy: number) {
    this.translate[0] += dx;
    this.translate[1] += dy;
    this.draw();
  }

  setScale(s: number) {
    this.scale = Math.max(0.2, Math.min(8, s));
    this.draw();
  }

  getScale() {
    return this.scale;
  }

  resetView() {
    this.translate = [0, 0];
    this.scale = 1;
    this.draw();
  }

  private modeIndex(): number {
    const map: Record<ViewMode, number> = { natural: 0, green: 1, enhanced: 2, pseudocolor: 3 };
    return map[this.mode];
  }

  draw() {
    const gl = this.gl;
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (!this.texture) return;
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.uniform2f(this.loc.translate, this.translate[0], this.translate[1]);
    gl.uniform1f(this.loc.scale, this.scale);
    gl.uniform1i(this.loc.mode, this.modeIndex());
    gl.uniform1f(this.loc.contrast, 1.6);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }
}
