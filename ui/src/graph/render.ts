// Draws the graph with WebGL 2: one instanced quad per node (a disc cut out
// in the fragment shader) and one line per link, both reading the same
// position buffer, so a frame costs two draw calls whatever the size.

import type { Camera } from "./camera";

export type Rgba = [number, number, number, number];

/** Per-node state (attribute): how to draw it. */
export const NodeState = { Normal: 0, Dim: 1, Lit: 2, Focus: 3, Current: 4 } as const;

/** What the graph view needs from a renderer (WebGL 2, or the 2D canvas fallback). */
export interface Renderer {
  readonly kind: "webgl2" | "canvas2d";
  setGraph(radius: Float32Array, colors: Uint8Array, edges: Uint32Array): void;
  setColors(colors: Uint8Array): void;
  setRadius(radius: Float32Array): void;
  setPositions(pos: Float32Array): void;
  setHighlight(states: Uint8Array, lit: Uint32Array): void;
  draw(cam: Camera, w: number, h: number, dpr: number, style: DrawStyle): void;
  finish(): void;
  destroy(): void;
  /** How the links were drawn so far: moved picture, coarse, exact (benchmarks). */
  counters?(): { moved: number; coarse: number; exact: number };
}

export interface DrawStyle {
  line: Rgba;
  lineLit: Rgba;
  focus: Rgba;
  /** Opacity of dimmed nodes and links while something is highlighted. */
  dim: number;
  highlighting: boolean;
  /**
   * Resolution of the links relative to the canvas (1, or less while the view moves
   * on a slow GPU): links are drawn into a smaller texture and stretched, which
   * divides their filling cost by 1/scale².
   */
  lineScale: number;
  /**
   * The frame is part of a movement. When only the camera moved since the links were
   * last drawn, the renderer may move the picture of the links instead of drawing
   * them again; a frame with `moving` false is always exact.
   */
  moving: boolean;
  /**
   * Most links drawn when the links are coarse (an even sample of them, chosen once
   * per graph), so that very large graphs keep moving on a slow GPU.
   */
  maxLinks: number;
}

const NODE_VS = `#version 300 es
in vec2 a_corner;
in vec2 a_pos;
in float a_r;
in vec4 a_color;
in float a_state;
uniform vec4 u_view;   // centre x, y; scale x, y (world -> clip)
uniform float u_zoom;  // CSS px per world unit
uniform vec2 u_px;     // clip units per CSS px
out vec2 v_uv;
out vec4 v_color;
out float v_rpx;
out float v_state;
void main() {
  float rpx = max(a_r * u_zoom, 1.25) + (a_state > 2.5 ? 3.0 : 0.0);
  vec2 c = (a_pos - u_view.xy) * u_view.zw;
  gl_Position = vec4(c + a_corner * rpx * u_px, 0.0, 1.0);
  v_uv = a_corner;
  v_color = a_color;
  v_rpx = rpx;
  v_state = a_state;
}`;

const NODE_FS = `#version 300 es
precision mediump float;
in vec2 v_uv;
in vec4 v_color;
in float v_rpx;
in float v_state;
uniform vec4 u_focus;
uniform float u_dim;
out vec4 o;
void main() {
  float d = length(v_uv) * v_rpx;
  float a = clamp(v_rpx - d + 0.5, 0.0, 1.0);
  if (a <= 0.0) discard;
  vec4 c = v_color;
  if (v_state > 3.5) c = vec4(u_focus.rgb, 1.0);
  if (v_state > 2.5 && d > v_rpx - 2.5) c = u_focus;
  if (v_state > 0.5 && v_state < 1.5) c.a *= u_dim;
  o = vec4(c.rgb * c.a * a, c.a * a);
}`;

// Places a picture of the links: the texture covers the world rectangle u_area
// (centre x, y; half width, half height) and is drawn with the current view.
const BLIT_VS = `#version 300 es
uniform vec4 u_area;
uniform vec4 u_view;
out vec2 v_uv;
void main() {
  vec2 uv = vec2(gl_VertexID == 1 || gl_VertexID == 3 ? 1.0 : 0.0, gl_VertexID >= 2 ? 1.0 : 0.0);
  vec2 world = u_area.xy + vec2(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0) * u_area.zw;
  v_uv = uv;
  gl_Position = vec4((world - u_view.xy) * u_view.zw, 0.0, 1.0);
}`;

const BLIT_FS = `#version 300 es
precision mediump float;
in vec2 v_uv;
uniform sampler2D u_tex;
out vec4 o;
void main() {
  o = texture(u_tex, v_uv);
}`;

const LINE_VS = `#version 300 es
in vec2 a_pos;
uniform vec4 u_view;
void main() {
  gl_Position = vec4((a_pos - u_view.xy) * u_view.zw, 0.0, 1.0);
}`;

const LINE_FS = `#version 300 es
precision mediump float;
uniform vec4 u_color;
out vec4 o;
void main() { o = vec4(u_color.rgb * u_color.a, u_color.a); }`;

function compile(gl: WebGL2RenderingContext, vs: string, fs: string): WebGLProgram {
  const p = gl.createProgram();
  for (const [type, src] of [
    [gl.VERTEX_SHADER, vs],
    [gl.FRAGMENT_SHADER, fs],
  ] as const) {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`shader: ${gl.getShaderInfoLog(s) ?? "?"}`);
    gl.attachShader(p, s);
  }
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`program: ${gl.getProgramInfoLog(p) ?? "?"}`);
  return p;
}

/**
 * The links in a fixed pseudo-random order, so that any prefix is an even sample
 * of the graph (used to draw part of the links while a huge graph moves).
 */
export function shuffledPairs(edges: Uint32Array): Uint32Array {
  const out = edges.slice(0, edges.length - (edges.length % 2));
  let seed = 0x9e3779b9;
  for (let i = out.length / 2 - 1; i > 0; i--) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const j = seed % (i + 1);
    const a0 = out[2 * i]!;
    const a1 = out[2 * i + 1]!;
    out[2 * i] = out[2 * j]!;
    out[2 * i + 1] = out[2 * j + 1]!;
    out[2 * j] = a0;
    out[2 * j + 1] = a1;
  }
  return out;
}

/** A picture of the links in a texture, and the world area it covers. */
interface LineLayer {
  tex: WebGLTexture;
  fbo: WebGLFramebuffer;
  w: number;
  h: number;
  cam: Camera;
  hw: number;
  hh: number;
  key: string;
}

export class GraphRenderer implements Renderer {
  readonly kind = "webgl2";
  private gl: WebGL2RenderingContext;
  private nodeProg: WebGLProgram;
  private lineProg: WebGLProgram;
  private blitProg: WebGLProgram;
  /** Links drawn at reduced resolution while the nodes move. */
  private coarse: LineLayer | null = null;
  /** Links at full resolution, with a margin, reused while only the camera moves. */
  private still: LineLayer | null = null;
  private posVersion = 0;
  private count = { moved: 0, coarse: 0, exact: 0 };
  private graphVersion = 0;
  private nodeVao: WebGLVertexArrayObject;
  private lineVao: WebGLVertexArrayObject;
  private litVao: WebGLVertexArrayObject;
  private posBuf: WebGLBuffer;
  private radiusBuf: WebGLBuffer;
  private colorBuf: WebGLBuffer;
  private stateBuf: WebGLBuffer;
  private edgeBuf: WebGLBuffer;
  private litBuf: WebGLBuffer;
  private n = 0;
  private edgeCount = 0;
  private litCount = 0;
  private u: Record<string, WebGLUniformLocation | null> = {};

  constructor(readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", { antialias: false, premultipliedAlpha: true, alpha: true, preserveDrawingBuffer: false });
    if (!gl) throw new Error("WebGL 2 is not available");
    this.gl = gl;
    this.nodeProg = compile(gl, NODE_VS, NODE_FS);
    this.lineProg = compile(gl, LINE_VS, LINE_FS);
    this.blitProg = compile(gl, BLIT_VS, BLIT_FS);
    for (const name of ["u_view", "u_zoom", "u_px", "u_focus", "u_dim"]) this.u[`n${name}`] = gl.getUniformLocation(this.nodeProg, name);
    for (const name of ["u_view", "u_color"]) this.u[`l${name}`] = gl.getUniformLocation(this.lineProg, name);
    for (const name of ["u_view", "u_area"]) this.u[`b${name}`] = gl.getUniformLocation(this.blitProg, name);
    const buf = () => gl.createBuffer();
    this.posBuf = buf();
    this.radiusBuf = buf();
    this.colorBuf = buf();
    this.stateBuf = buf();
    this.edgeBuf = buf();
    this.litBuf = buf();
    const corners = buf();
    gl.bindBuffer(gl.ARRAY_BUFFER, corners);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

    // Nodes.
    this.nodeVao = gl.createVertexArray();
    gl.bindVertexArray(this.nodeVao);
    const attr = (prog: WebGLProgram, name: string, b: WebGLBuffer, size: number, type: number, normalized: boolean, divisor: number) => {
      const loc = gl.getAttribLocation(prog, name);
      if (loc < 0) return;
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, type, normalized, 0, 0);
      gl.vertexAttribDivisor(loc, divisor);
    };
    attr(this.nodeProg, "a_corner", corners, 2, gl.FLOAT, false, 0);
    attr(this.nodeProg, "a_pos", this.posBuf, 2, gl.FLOAT, false, 1);
    attr(this.nodeProg, "a_r", this.radiusBuf, 1, gl.FLOAT, false, 1);
    attr(this.nodeProg, "a_color", this.colorBuf, 4, gl.UNSIGNED_BYTE, true, 1);
    attr(this.nodeProg, "a_state", this.stateBuf, 1, gl.UNSIGNED_BYTE, false, 1);
    // Links, and the highlighted links, share the positions.
    this.lineVao = gl.createVertexArray();
    gl.bindVertexArray(this.lineVao);
    attr(this.lineProg, "a_pos", this.posBuf, 2, gl.FLOAT, false, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.edgeBuf);
    this.litVao = gl.createVertexArray();
    gl.bindVertexArray(this.litVao);
    attr(this.lineProg, "a_pos", this.posBuf, 2, gl.FLOAT, false, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.litBuf);
    gl.bindVertexArray(null);
  }

  /** New graph: sizes in world units, colours as RGBA bytes, links as index pairs. */
  setGraph(radius: Float32Array, colors: Uint8Array, edges: Uint32Array): void {
    const gl = this.gl;
    this.n = radius.length;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.radiusBuf);
    gl.bufferData(gl.ARRAY_BUFFER, radius, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.colorBuf);
    gl.bufferData(gl.ARRAY_BUFFER, colors, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.stateBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Uint8Array(this.n), gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.posBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(this.n * 2), gl.DYNAMIC_DRAW);
    gl.bindVertexArray(this.lineVao);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, shuffledPairs(edges), gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    this.edgeCount = edges.length;
    this.litCount = 0;
    this.graphVersion++;
  }

  setColors(colors: Uint8Array): void {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.colorBuf);
    gl.bufferData(gl.ARRAY_BUFFER, colors, gl.STATIC_DRAW);
  }

  setRadius(radius: Float32Array): void {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.radiusBuf);
    gl.bufferData(gl.ARRAY_BUFFER, radius, gl.STATIC_DRAW);
  }

  setPositions(pos: Float32Array): void {
    const gl = this.gl;
    this.posVersion++;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.posBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, pos.subarray(0, this.n * 2));
  }

  /** Per-node state (see NodeState) and the links to draw highlighted. */
  setHighlight(states: Uint8Array, lit: Uint32Array): void {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.stateBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, states.subarray(0, this.n));
    gl.bindVertexArray(this.litVao);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, lit, gl.DYNAMIC_DRAW);
    gl.bindVertexArray(null);
    this.litCount = lit.length;
  }

  /** Draws a frame. `w`, `h` in CSS pixels; the canvas is sized w·dpr × h·dpr. */
  draw(cam: Camera, w: number, h: number, dpr: number, style: DrawStyle): void {
    const gl = this.gl;
    const pw = Math.max(1, Math.round(w * dpr));
    const ph = Math.max(1, Math.round(h * dpr));
    if (this.canvas.width !== pw || this.canvas.height !== ph) {
      this.canvas.width = pw;
      this.canvas.height = ph;
    }
    gl.viewport(0, 0, pw, ph);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    const sx = (cam.zoom * 2) / w;
    const sy = (-cam.zoom * 2) / h;

    gl.useProgram(this.lineProg);
    gl.uniform4f(this.u.lu_view!, cam.x, cam.y, sx, sy);
    if (this.edgeCount) {
      const c = style.line;
      const alpha = style.highlighting ? c[3] * style.dim : c[3];
      const key = `${this.graphVersion}:${this.posVersion}:${c[0]},${c[1]},${c[2]},${alpha}:${pw}x${ph}`;
      const still = this.still;
      const ratio = still ? cam.zoom / still.cam.zoom : 0;
      if (style.moving && still && still.key === key && ratio > 0.5 && ratio < 2) {
        // Only the camera moved: move the picture of the links.
        this.placeLayer(still, cam, sx, sy);
        this.count.moved++;
      } else {
        gl.uniform4f(this.u.lu_color!, c[0], c[1], c[2], alpha);
        const scale = Math.min(1, Math.max(0.25, style.lineScale));
        // Coarse links only while the nodes move; when only the camera moved too
        // far from the picture, a new exact picture is cheaper in the long run.
        const nodesMoved = !still || still.key !== key;
        if (scale < 1 && style.moving && nodesMoved) {
          const count = Math.min(this.edgeCount, 2 * Math.max(1, Math.floor(style.maxLinks)));
          this.coarse = this.drawLayer(this.coarse, cam, w, h, Math.max(1, Math.round(pw * scale)), Math.max(1, Math.round(ph * scale)), 1, key, count);
          this.placeLayer(this.coarse, cam, sx, sy);
          this.count.coarse++;
        } else {
          // Sharp: keep a picture of the links, with a margin around the view so
          // that panning does not show its edges at once.
          const margin = pw * ph * 2.25 <= 9_000_000 ? 1.5 : pw * ph * 1.44 <= 9_000_000 ? 1.2 : 1;
          this.still = this.drawLayer(this.still, cam, w, h, Math.round(pw * margin), Math.round(ph * margin), margin, key);
          this.placeLayer(this.still, cam, sx, sy);
          this.count.exact++;
        }
      }
      gl.useProgram(this.lineProg);
    }
    if (this.litCount) {
      // Highlighted links stay sharp: there are few of them.
      const c = style.lineLit;
      gl.uniform4f(this.u.lu_color!, c[0], c[1], c[2], c[3]);
      gl.bindVertexArray(this.litVao);
      gl.drawElements(gl.LINES, this.litCount, gl.UNSIGNED_INT, 0);
    }

    if (this.n) {
      gl.useProgram(this.nodeProg);
      gl.uniform4f(this.u.nu_view!, cam.x, cam.y, sx, sy);
      gl.uniform1f(this.u.nu_zoom!, cam.zoom);
      gl.uniform2f(this.u.nu_px!, 2 / w, 2 / h);
      const f = style.focus;
      gl.uniform4f(this.u.nu_focus!, f[0], f[1], f[2], f[3]);
      gl.uniform1f(this.u.nu_dim!, style.highlighting ? style.dim : 1);
      gl.bindVertexArray(this.nodeVao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.n);
    }
    gl.bindVertexArray(null);
  }

  /**
   * Draws every link into a texture of `tw`×`th` pixels covering `margin` times the
   * view (`w`×`h` CSS pixels) around the camera. The line program and its colour
   * must be set.
   */
  private drawLayer(layer: LineLayer | null, cam: Camera, w: number, h: number, tw: number, th: number, margin: number, key: string, count = this.edgeCount): LineLayer {
    const gl = this.gl;
    if (!layer) {
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      layer = { tex, fbo: gl.createFramebuffer(), w: 0, h: 0, cam, hw: 0, hh: 0, key: "" };
    }
    if (layer.w !== tw || layer.h !== th) {
      gl.bindTexture(gl.TEXTURE_2D, layer.tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, tw, th, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, layer.fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, layer.tex, 0);
      layer.w = tw;
      layer.h = th;
    }
    layer.cam = { ...cam };
    layer.hw = (w * margin) / 2 / cam.zoom;
    layer.hh = (h * margin) / 2 / cam.zoom;
    layer.key = key;
    gl.bindFramebuffer(gl.FRAMEBUFFER, layer.fbo);
    gl.viewport(0, 0, tw, th);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform4f(this.u.lu_view!, cam.x, cam.y, 1 / layer.hw, -1 / layer.hh);
    gl.bindVertexArray(this.lineVao);
    gl.drawElements(gl.LINES, count, gl.UNSIGNED_INT, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    return layer;
  }

  /** Draws a picture of the links where its area is under the current camera. */
  private placeLayer(layer: LineLayer, cam: Camera, sx: number, sy: number): void {
    const gl = this.gl;
    gl.useProgram(this.blitProg);
    gl.uniform4f(this.u.bu_view!, cam.x, cam.y, sx, sy);
    gl.uniform4f(this.u.bu_area!, layer.cam.x, layer.cam.y, layer.hw, layer.hh);
    gl.bindVertexArray(null);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, layer.tex);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.useProgram(this.lineProg);
    gl.uniform4f(this.u.lu_view!, cam.x, cam.y, sx, sy);
  }

  counters(): { moved: number; coarse: number; exact: number } {
    return { ...this.count };
  }

  /** Waits for the GPU (benchmarks only). */
  finish(): void {
    this.gl.finish();
  }

  destroy(): void {
    for (const l of [this.coarse, this.still]) {
      if (!l) continue;
      this.gl.deleteTexture(l.tex);
      this.gl.deleteFramebuffer(l.fbo);
    }
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}

/**
 * The same picture with the 2D canvas, for systems without WebGL 2. Slower
 * (each node is a path), but the graph stays usable on a few thousand nodes.
 */
export class Canvas2DRenderer implements Renderer {
  readonly kind = "canvas2d";
  private ctx: CanvasRenderingContext2D;
  private radius: Float32Array = new Float32Array(0);
  private colors: Uint8Array = new Uint8Array(0);
  private edges: Uint32Array = new Uint32Array(0);
  private pos: Float32Array = new Float32Array(0);
  private states: Uint8Array = new Uint8Array(0);
  private lit: Uint32Array = new Uint32Array(0);

  constructor(readonly canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("no 2D canvas");
    this.ctx = ctx;
  }
  setGraph(radius: Float32Array, colors: Uint8Array, edges: Uint32Array): void {
    this.radius = radius;
    this.colors = colors;
    this.edges = edges;
    this.states = new Uint8Array(radius.length);
    this.lit = new Uint32Array(0);
  }
  setColors(colors: Uint8Array): void {
    this.colors = colors;
  }
  setRadius(radius: Float32Array): void {
    this.radius = radius;
  }
  setPositions(pos: Float32Array): void {
    this.pos = pos;
  }
  setHighlight(states: Uint8Array, lit: Uint32Array): void {
    this.states = states;
    this.lit = lit;
  }
  draw(cam: Camera, w: number, h: number, dpr: number, style: DrawStyle): void {
    const { ctx, pos } = this;
    const pw = Math.max(1, Math.round(w * dpr));
    const ph = Math.max(1, Math.round(h * dpr));
    if (this.canvas.width !== pw || this.canvas.height !== ph) {
      this.canvas.width = pw;
      this.canvas.height = ph;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, pw, ph);
    ctx.setTransform(dpr * cam.zoom, 0, 0, dpr * cam.zoom, dpr * (w / 2 - cam.x * cam.zoom), dpr * (h / 2 - cam.y * cam.zoom));
    const rgba = (c: Rgba, a = c[3]) => `rgba(${Math.round(c[0] * 255)},${Math.round(c[1] * 255)},${Math.round(c[2] * 255)},${a})`;
    const lines = (idx: Uint32Array, color: string) => {
      ctx.beginPath();
      for (let e = 0; e + 1 < idx.length; e += 2) {
        const a = idx[e]!;
        const b = idx[e + 1]!;
        ctx.moveTo(pos[2 * a]!, pos[2 * a + 1]!);
        ctx.lineTo(pos[2 * b]!, pos[2 * b + 1]!);
      }
      ctx.strokeStyle = color;
      ctx.lineWidth = 1 / cam.zoom;
      ctx.stroke();
    };
    lines(this.edges, rgba(style.line, style.highlighting ? style.line[3] * style.dim : style.line[3]));
    if (this.lit.length) lines(this.lit, rgba(style.lineLit));
    const n = this.radius.length;
    for (let i = 0; i < n; i++) {
      const s = this.states[i] ?? 0;
      const r = Math.max(this.radius[i]!, 1.25 / cam.zoom);
      let a = this.colors[4 * i + 3]! / 255;
      if (style.highlighting && s === NodeState.Dim) a *= style.dim;
      ctx.beginPath();
      ctx.arc(pos[2 * i]!, pos[2 * i + 1]!, r, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${this.colors[4 * i]},${this.colors[4 * i + 1]},${this.colors[4 * i + 2]},${a})`;
      ctx.fill();
      if (s === NodeState.Current) {
        ctx.fillStyle = rgba(style.focus, 1);
        ctx.fill();
      }
      if (s === NodeState.Focus || s === NodeState.Current) {
        ctx.lineWidth = 2.5 / cam.zoom;
        ctx.strokeStyle = rgba(style.focus);
        ctx.stroke();
      }
    }
  }
  finish(): void {
    // Nothing is queued: 2D drawing is synchronous.
  }
  destroy(): void {
    this.pos = new Float32Array(0);
  }
}

/** WebGL 2 where available, else the 2D canvas. */
export function makeRenderer(canvas: HTMLCanvasElement): Renderer {
  try {
    return new GraphRenderer(canvas);
  } catch {
    return new Canvas2DRenderer(canvas);
  }
}
