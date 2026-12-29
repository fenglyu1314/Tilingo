import type { ViewTransform } from '../core/types';
import type { Atlas } from './atlas';
import { quadUv, type QuadBatch, type TileRenderer } from './renderer';

const VERTEX_SHADER = `#version 300 es
in vec2 a_pos;
in vec2 a_uv;
uniform vec2 u_canvas;
out vec2 v_uv;
void main() {
  vec2 clip = (a_pos / u_canvas) * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
  v_uv = a_uv;
}`;

// 纹理为非预乘 RGBA；输出预乘（画布 premultipliedAlpha 默认开启），配合 ONE / ONE_MINUS_SRC_ALPHA 混合
const FRAGMENT_SHADER = `#version 300 es
precision mediump float;
uniform sampler2D u_atlas;
uniform float u_opacity;
in vec2 v_uv;
out vec4 outColor;
void main() {
  vec4 c = texture(u_atlas, v_uv);
  float a = c.a * u_opacity;
  outColor = vec4(c.rgb * a, a);
}`;

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('创建 shader 失败');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`编译 shader 失败: ${info}`);
  }
  return shader;
}

interface TextureEntry {
  texture: WebGLTexture;
  width: number;
  height: number;
  generation: number;
}

export class WebGLRenderer implements TileRenderer {
  readonly kind = 'webgl2' as const;
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private vertexBuffer: WebGLBuffer;
  private vao: WebGLVertexArrayObject;
  private canvasLoc: WebGLUniformLocation | null;
  private atlasLoc: WebGLUniformLocation | null;
  private opacityLoc: WebGLUniformLocation | null;
  private textures = new Map<Atlas, TextureEntry>();
  private cssWidth = 512;
  private cssHeight = 512;
  private canvas: HTMLCanvasElement;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', { alpha: true, antialias: false, preserveDrawingBuffer: false });
    if (!gl) throw new Error('WebGL2 不可用');
    this.gl = gl;
    const vertex = compile(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
    const fragment = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
    const program = gl.createProgram();
    if (!program) throw new Error('创建 program 失败');
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.linkProgram(program);
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`链接 program 失败: ${gl.getProgramInfoLog(program)}`);
    }
    this.program = program;
    const posLoc = gl.getAttribLocation(program, 'a_pos');
    const uvLoc = gl.getAttribLocation(program, 'a_uv');
    this.canvasLoc = gl.getUniformLocation(program, 'u_canvas');
    this.atlasLoc = gl.getUniformLocation(program, 'u_atlas');
    this.opacityLoc = gl.getUniformLocation(program, 'u_opacity');

    const vao = gl.createVertexArray();
    const buffer = gl.createBuffer();
    if (!vao || !buffer) throw new Error('创建顶点对象失败');
    this.vao = vao;
    this.vertexBuffer = buffer;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(uvLoc);
    gl.vertexAttribPointer(uvLoc, 2, gl.FLOAT, false, 16, 8);
    gl.bindVertexArray(null);
  }

  resize(cssWidth: number, cssHeight: number, dpr: number): void {
    this.cssWidth = cssWidth;
    this.cssHeight = cssHeight;
    const w = Math.round(cssWidth * dpr);
    const h = Math.round(cssHeight * dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  /** 每个图集一张纹理：整体重排时整张上传，否则只上传版本变化的格位（texSubImage2D） */
  private bindAtlas(atlas: Atlas): void {
    const gl = this.gl;
    let entry = this.textures.get(atlas);
    if (!entry) {
      const texture = gl.createTexture();
      if (!texture) throw new Error('创建纹理失败');
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      entry = { texture, width: 0, height: 0, generation: -1 };
      this.textures.set(atlas, entry);
    }
    gl.bindTexture(gl.TEXTURE_2D, entry.texture);
    if (entry.generation !== atlas.generation || entry.width !== atlas.width || entry.height !== atlas.height) {
      entry.width = atlas.width;
      entry.height = atlas.height;
      entry.generation = atlas.generation;
      atlas.takeDirtySlots();
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, atlas.width, atlas.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, atlas.data);
      return;
    }
    for (const slot of atlas.takeDirtySlots()) {
      const pixels = new Uint8ClampedArray(slot.width * slot.height * 4);
      const stride = atlas.width * 4;
      for (let y = 0; y < slot.height; y++) {
        const start = (slot.y + y) * stride + slot.x * 4;
        pixels.set(atlas.data.subarray(start, start + slot.width * 4), y * slot.width * 4);
      }
      gl.texSubImage2D(gl.TEXTURE_2D, 0, slot.x, slot.y, slot.width, slot.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    }
  }

  render(batches: QuadBatch[], view: ViewTransform): void {
    const gl = this.gl;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(this.program);
    gl.uniform2f(this.canvasLoc, this.cssWidth, this.cssHeight);
    gl.uniform1i(this.atlasLoc, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vertexBuffer);
    const s = view.scale;
    for (const batch of batches) {
      const { atlas } = batch;
      const vertices: number[] = [];
      for (const q of batch.quads) {
        const slot = atlas.slotAt(q.slot);
        if (!slot) continue;
        const x0 = q.x * s + view.offsetX;
        const y0 = q.y * s + view.offsetY;
        const x1 = x0 + q.w * s;
        const y1 = y0 + q.h * s;
        if (x1 < 0 || y1 < 0 || x0 > this.cssWidth || y0 > this.cssHeight) continue;
        const uv = quadUv(q.m).map(([u, v]) => [(slot.x + u * slot.width) / atlas.width, (slot.y + v * slot.height) / atlas.height]);
        const p = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
        for (const i of [0, 1, 2, 0, 2, 3]) vertices.push(p[i][0], p[i][1], uv[i][0], uv[i][1]);
      }
      this.bindAtlas(atlas);
      if (!vertices.length) continue;
      gl.uniform1f(this.opacityLoc, batch.opacity);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(vertices), gl.DYNAMIC_DRAW);
      gl.drawArrays(gl.TRIANGLES, 0, vertices.length / 4);
    }
    gl.bindVertexArray(null);
    // 释放不再使用的图集纹理
    const alive = new Set(batches.map((b) => b.atlas));
    for (const [atlas, entry] of this.textures) {
      if (!alive.has(atlas)) {
        gl.deleteTexture(entry.texture);
        this.textures.delete(atlas);
      }
    }
  }

  dispose(): void {
    const gl = this.gl;
    for (const entry of this.textures.values()) gl.deleteTexture(entry.texture);
    this.textures.clear();
    gl.deleteBuffer(this.vertexBuffer);
    gl.deleteVertexArray(this.vao);
    gl.deleteProgram(this.program);
  }
}
