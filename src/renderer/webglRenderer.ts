import type { ViewTransform } from '../types';
import type { Atlas } from './atlas';
import type { PreviewRenderer, PreviewScene } from './renderer';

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

const FRAGMENT_SHADER = `#version 300 es
precision mediump float;
uniform sampler2D u_atlas;
in vec2 v_uv;
out vec4 outColor;
void main() {
  outColor = texture(u_atlas, v_uv);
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

export class WebGLRenderer implements PreviewRenderer {
  readonly kind = 'webgl2' as const;
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private texture: WebGLTexture;
  private vertexBuffer: WebGLBuffer;
  private vao: WebGLVertexArrayObject;
  private posLoc: number;
  private uvLoc: number;
  private canvasLoc: WebGLUniformLocation | null;
  private atlasLoc: WebGLUniformLocation | null;
  private atlasWidth = 0;
  private atlasHeight = 0;
  private cssWidth = 512;
  private cssHeight = 512;

  constructor(private canvas: HTMLCanvasElement) {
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
    this.posLoc = gl.getAttribLocation(program, 'a_pos');
    this.uvLoc = gl.getAttribLocation(program, 'a_uv');
    this.canvasLoc = gl.getUniformLocation(program, 'u_canvas');
    this.atlasLoc = gl.getUniformLocation(program, 'u_atlas');

    const texture = gl.createTexture();
    if (!texture) throw new Error('创建纹理失败');
    this.texture = texture;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    const vao = gl.createVertexArray();
    const buffer = gl.createBuffer();
    if (!vao || !buffer) throw new Error('创建顶点对象失败');
    this.vao = vao;
    this.vertexBuffer = buffer;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.enableVertexAttribArray(this.posLoc);
    gl.vertexAttribPointer(this.posLoc, 2, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(this.uvLoc);
    gl.vertexAttribPointer(this.uvLoc, 2, gl.FLOAT, false, 16, 8);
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

  private uploadAtlas(atlas: Atlas): void {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    if (atlas.width !== this.atlasWidth || atlas.height !== this.atlasHeight) {
      this.atlasWidth = atlas.width;
      this.atlasHeight = atlas.height;
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, atlas.width, atlas.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, atlas.data);
      return;
    }
    for (const slot of atlas.takeDirtySlots()) {
      const tilePixels = new Uint8ClampedArray(slot.width * slot.height * 4);
      const stride = atlas.width * 4;
      for (let y = 0; y < slot.height; y++) {
        const start = (slot.y + y) * stride + slot.x * 4;
        tilePixels.set(atlas.data.subarray(start, start + slot.width * 4), y * slot.width * 4);
      }
      gl.texSubImage2D(gl.TEXTURE_2D, 0, slot.x, slot.y, slot.width, slot.height, gl.RGBA, gl.UNSIGNED_BYTE, tilePixels);
    }
  }

  render(scene: PreviewScene, view: ViewTransform): void {
    const { atlas } = scene;
    const gl = this.gl;
    const cell = scene.cellSize * view.scale;
    const unit = cell / 32;
    const vertices: number[] = [];
    for (let y = 0; y < scene.gridHeight; y++) {
      for (let x = 0; x < scene.gridWidth; x++) {
        const slot = atlas.slotOf(scene.cells[y * scene.gridWidth + x] ?? null);
        if (!slot) continue;
        const x0 = x * cell + view.offsetX;
        const y0 = y * cell + view.offsetY;
        const x1 = x0 + slot.width * unit;
        const y1 = y0 + slot.height * unit;
        const u0 = slot.x / atlas.width;
        const v0 = slot.y / atlas.height;
        const u1 = (slot.x + slot.width) / atlas.width;
        const v1 = (slot.y + slot.height) / atlas.height;
        vertices.push(
          x0, y0, u0, v0, x1, y0, u1, v0, x1, y1, u1, v1,
          x0, y0, u0, v0, x1, y1, u1, v1, x0, y1, u0, v1,
        );
      }
    }

    this.uploadAtlas(atlas);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (vertices.length === 0) return;

    gl.useProgram(this.program);
    gl.uniform2f(this.canvasLoc, this.cssWidth, this.cssHeight);
    gl.uniform1i(this.atlasLoc, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vertexBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(vertices), gl.DYNAMIC_DRAW);
    gl.drawArrays(gl.TRIANGLES, 0, vertices.length / 4);
    gl.bindVertexArray(null);
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteBuffer(this.vertexBuffer);
    gl.deleteVertexArray(this.vao);
    gl.deleteTexture(this.texture);
    gl.deleteProgram(this.program);
  }
}
