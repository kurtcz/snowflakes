// WebGL2 fallback for browsers without WebGPU. The same model and look as the
// WebGPU backend, with fragment shaders instead of compute:
//   - lattice state ping-pongs between two RGBA32F textures,
//   - prepare.wgsl's per-step decisions live in a 2×2 RGBA32UI control texture,
//   - the radius comes from a ring scan (no atomics), and instead of an indirect
//     dispatch the CPU scissors to a conservative bound while the shader masks to
//     the exact window, so growth still never depends on the frame rate.

import growthCode from './shaders/gl/growth.glsl?raw';
import prepareCode from './shaders/gl/prepare.glsl?raw';
import simCode from './shaders/gl/sim.glsl?raw';
import heightCode from './shaders/gl/height.glsl?raw';
import shadeCode from './shaders/gl/shade.glsl?raw';
import postCode from './shaders/gl/post.glsl?raw';
import distCode from './shaders/gl/dist.glsl?raw';
import {
  DIST_STRIDES,
  EMPTY_STATS,
  GLACIER_LIGHT,
  exportSize,
  pixelsToPNG,
  postUniforms,
  recipeUniforms,
  shadeUniforms,
  type Backend,
  type OffscreenRenderer,
  type GrowthLimits,
  type RecipeUniforms,
  type SteerState,
  type Snapshot,
  type Stats,
  type ViewParams,
} from './backend';
import type { FlakeRecipe } from './params';

const HEADER = `#version 300 es
precision highp float;
precision highp int;
`;
const VERTEX = `${HEADER}
void main() {
  vec2 xy = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)) * 2.0 - 1.0;
  gl_Position = vec4(xy, 0.0, 1.0);
}`;

type Uniforms = Map<string, WebGLUniformLocation>;

interface Program {
  prog: WebGLProgram;
  u: Uniforms;
}

interface Target {
  tex: WebGLTexture;
  fb: WebGLFramebuffer;
  width: number;
  height: number;
}

/** Creates the WebGL2 backend, or returns null where WebGL2 float rendering is unavailable. */
export function createWebGL2(canvas: HTMLCanvasElement, n: number): WebGL2Backend | null {
  const gl = canvas.getContext('webgl2', {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    powerPreference: 'high-performance',
  });
  if (!gl || !gl.getExtension('EXT_color_buffer_float')) return null;
  return new WebGL2Backend(gl, n);
}

interface GLSnapshot extends Snapshot {
  state: Target;
  ctrl: Target;
  n: number;
}

export class WebGL2Backend implements Backend {
  readonly name = 'WebGL2';
  n: number;
  step = 0;
  onLost?: (reason: string) => void;

  private gl: WebGL2RenderingContext;
  private state: Target[];
  private ctrl: Target[];
  private ctrlCur = 0;
  private height: Target;
  private dist: Target[]; // Glacier light: distance to the edge, ping-ponged (dist.glsl)
  private screenScene: Target | null = null;
  private prepare: Program;
  private diffuse: Program;
  private attach: Program;
  private heightProg: Program;
  private distSeed: Program;
  private distJump: Program;
  private shade: Program;
  private post: Program;
  private vao: WebGLVertexArrayObject;
  private recipe: RecipeUniforms | null = null;
  private rho = 0.6;
  private generation = 0;
  private lastStats: Stats = EMPTY_STATS;
  // Last radius read back, and the step it was read at (bounds the scissor).
  private known = { radius: 0, step: 0 };
  private pbo: WebGLBuffer;
  private pending: { sync: WebGLSync; gen: number; step: number } | null = null;

  constructor(gl: WebGL2RenderingContext, n: number) {
    this.gl = gl;
    this.n = n;
    gl.canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.onLost?.('WebGL context lost');
    });

    this.state = [0, 1].map(() => this.target(n, n, gl.RGBA32F, gl.RGBA, gl.FLOAT, gl.NEAREST));
    this.ctrl = [0, 1].map(() => this.target(2, 2, gl.RGBA32UI, gl.RGBA_INTEGER, gl.UNSIGNED_INT, gl.NEAREST));
    this.height = this.target(n, n, gl.RGBA32F, gl.RGBA, gl.FLOAT, gl.NEAREST);
    this.dist = [0, 1].map(() => this.target(n, n, gl.RGBA32F, gl.RGBA, gl.FLOAT, gl.NEAREST));

    const growth = HEADER + 'precision highp usampler2D;\n' + growthCode;
    this.prepare = this.program(growth + prepareCode);
    this.diffuse = this.program(growth + '#define DIFFUSE\n' + simCode);
    this.attach = this.program(growth + '#define ATTACH\n' + simCode);
    this.heightProg = this.program(HEADER + heightCode);
    this.distSeed = this.program(HEADER + '#define SEED\n' + distCode);
    this.distJump = this.program(HEADER + distCode);
    this.shade = this.program(HEADER + shadeCode);
    this.post = this.program(HEADER + postCode);
    for (const p of [this.prepare, this.diffuse, this.attach]) {
      gl.useProgram(p.prog);
      gl.uniform1i(p.u.get('uState')!, 0);
      gl.uniform1i(p.u.get('uCtrl')!, 1);
    }

    this.vao = gl.createVertexArray()!;
    this.pbo = gl.createBuffer()!;
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pbo);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, 64, gl.STREAM_READ);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
  }

  get maxRadius(): number {
    return Math.floor(this.n / 2) - 2;
  }

  get latestStats(): Stats {
    return this.lastStats;
  }

  private target(w: number, h: number, internal: number, format: number, type: number, filter: number): Target {
    const { gl } = this;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fb = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (status !== gl.FRAMEBUFFER_COMPLETE) throw new Error(`WebGL2 framebuffer incomplete (0x${status.toString(16)})`);
    return { tex, fb, width: w, height: h };
  }

  private freeTarget(t: Target) {
    this.gl.deleteTexture(t.tex);
    this.gl.deleteFramebuffer(t.fb);
  }

  private program(fragment: string): Program {
    const { gl } = this;
    const compile = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`WebGL2 shader: ${gl.getShaderInfoLog(s)}`);
      return s;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fragment));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(`WebGL2 link: ${gl.getProgramInfoLog(prog)}`);
    const u: Uniforms = new Map();
    const count = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS) as number;
    for (let i = 0; i < count; i++) {
      const info = gl.getActiveUniform(prog, i)!;
      u.set(info.name.replace(/\[0\]$/, ''), gl.getUniformLocation(prog, info.name)!);
    }
    return { prog, u };
  }

  resize(n: number): void {
    if (n === this.n) return;
    const { gl } = this;
    for (const t of [...this.state, this.height, ...this.dist]) this.freeTarget(t);
    this.n = n;
    this.state = [0, 1].map(() => this.target(n, n, gl.RGBA32F, gl.RGBA, gl.FLOAT, gl.NEAREST));
    this.height = this.target(n, n, gl.RGBA32F, gl.RGBA, gl.FLOAT, gl.NEAREST);
    this.dist = [0, 1].map(() => this.target(n, n, gl.RGBA32F, gl.RGBA, gl.FLOAT, gl.NEAREST));
    this.recipe = null;
    this.reset(this.rho);
  }

  async benchmark(steps: number, radius: number): Promise<number> {
    const { gl } = this;
    if (!this.recipe) throw new Error('benchmark needs a recipe');
    // Pretend the crystal already has this radius: prepare sizes the window from it.
    const ctrl = new Uint32Array(16);
    ctrl[0] = radius;
    gl.bindTexture(gl.TEXTURE_2D, this.ctrl[this.ctrlCur].tex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 2, 2, gl.RGBA_INTEGER, gl.UNSIGNED_INT, ctrl);
    // Scissor bound: the crystal stays at `radius` (nothing grows in this window).
    this.known = { radius, step: this.step + steps };
    this.lastStats = EMPTY_STATS;
    await this.finish();
    const t0 = performance.now();
    this.simulate(steps);
    await this.finish();
    return performance.now() - t0;
  }

  reset(rho: number): void {
    const { gl, n } = this;
    this.rho = rho;
    const data = new Float32Array(n * n * 4);
    for (let i = 0; i < n * n; i++) data[i * 4 + 3] = rho;
    const c = Math.floor(n / 2);
    data.set([1, 1, 0, 0], (c * n + c) * 4);
    gl.bindTexture(gl.TEXTURE_2D, this.state[0].tex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, n, n, gl.RGBA, gl.FLOAT, data);
    this.ctrlCur = 0;
    gl.bindTexture(gl.TEXTURE_2D, this.ctrl[0].tex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 2, 2, gl.RGBA_INTEGER, gl.UNSIGNED_INT, new Uint32Array(16));
    this.step = 0;
    this.known = { radius: 0, step: 0 };
    this.lastStats = EMPTY_STATS;
    this.generation++;
  }

  setRecipe(recipe: FlakeRecipe, ringRadii: number[], lim: GrowthLimits, steer?: SteerState): void {
    this.recipe = recipeUniforms(recipe, ringRadii, lim, this.n, this.maxRadius, steer);
    this.uploadRecipe();
  }

  setSteer(steer: SteerState, ringRadii: number[]): void {
    const r = this.recipe;
    if (!r) return;
    r.steerCommitted = steer.committed;
    r.steerFinal = steer.final ? 1 : 0;
    r.steer = steer.table;
    r.rings = new Float32Array([0, 1, 2, 3].map((i) => ringRadii[i] ?? 1e9));
    this.uploadRecipe();
  }

  setMaxSteps(steps: number): void {
    if (!this.recipe) return;
    this.recipe.maxSteps = Math.max(1, Math.floor(steps));
    this.uploadRecipe();
  }

  private uploadRecipe(): void {
    const { gl } = this;
    const r = this.recipe!;
    for (const p of [this.prepare, this.diffuse, this.attach]) {
      gl.useProgram(p.prog);
      const ui = (name: string, v: number) => p.u.has(name) && gl.uniform1ui(p.u.get(name)!, v);
      const f1 = (name: string, v: number) => p.u.has(name) && gl.uniform1f(p.u.get(name)!, v);
      const f4 = (name: string, v: Float32Array) => p.u.has(name) && gl.uniform4fv(p.u.get(name)!, v);
      ui('uN', r.n);
      ui('uSeed', r.seed);
      ui('uLimitR', r.limitR);
      ui('uMaxR', r.maxR);
      ui('uStageCount', r.stageCount);
      ui('uMaxSteps', r.maxSteps);
      ui('uStall', r.stall);
      ui('uGrace', r.grace);
      f1('uRho', r.rho);
      f1('uSigma', r.sigma);
      f1('uBlend', r.blend);
      f4('uRings', r.rings);
      f4('uStageA', r.stageA);
      f4('uStageB', r.stageB);
      ui('uSteerCount', r.steerCount);
      ui('uSteerCommitted', r.steerCommitted);
      ui('uSteerFinal', r.steerFinal);
      f4('uSteer', r.steer);
    }
  }

  private draw(p: Program, target: Target | null, width: number, height: number) {
    const { gl } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fb : null);
    gl.viewport(0, 0, width, height);
    gl.useProgram(p.prog);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  private bindTex(unit: number, tex: WebGLTexture) {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
  }

  private simulate(count: number) {
    const { gl, n } = this;
    const r = this.recipe;
    if (!r || count <= 0 || this.lastStats.done) return;

    // A window certain to contain the GPU's: the radius grows at most one cell per step.
    const rMax = Math.min(r.limitR, this.known.radius + (this.step + count - this.known.step) + 1);
    const activeR = Math.min(r.maxR, Math.floor(rMax * 1.4) + 41);
    const origin = Math.max(0, (n >> 1) - activeR - 2);
    const size = Math.min(n - origin, 2 * activeR + 5);

    gl.bindVertexArray(this.vao);
    for (let i = 0; i < count; i++) {
      const s = this.step + i;
      // prepare: control[cur] -> control[next], reading the lattice for the radius.
      gl.disable(gl.SCISSOR_TEST);
      this.bindTex(0, this.state[0].tex);
      this.bindTex(1, this.ctrl[this.ctrlCur].tex);
      gl.useProgram(this.prepare.prog);
      gl.uniform1ui(this.prepare.u.get('uStep')!, s);
      this.draw(this.prepare, this.ctrl[1 - this.ctrlCur], 2, 2);
      this.ctrlCur = 1 - this.ctrlCur;

      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(origin, origin, size, size);
      this.bindTex(1, this.ctrl[this.ctrlCur].tex);
      // diffuse/freeze: A -> B
      this.bindTex(0, this.state[0].tex);
      this.draw(this.diffuse, this.state[1], n, n);
      // attach/melt: B -> A
      this.bindTex(0, this.state[1].tex);
      gl.useProgram(this.attach.prog);
      gl.uniform1ui(this.attach.u.get('uStep')!, s);
      this.draw(this.attach, this.state[0], n, n);
    }
    gl.disable(gl.SCISSOR_TEST);
    this.step += count;
  }

  /** Start an async read of the control texture, or collect a finished one. */
  private pollStats() {
    const { gl } = this;
    if (this.pending) {
      const status = gl.getSyncParameter(this.pending.sync, gl.SYNC_STATUS);
      if (status !== gl.SIGNALED) return;
      gl.deleteSync(this.pending.sync);
      const u = new Uint32Array(16);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pbo);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, u);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      if (this.pending.gen === this.generation) {
        const done = u[2] === 1;
        const grown = done ? u[4] : this.pending.step - u[15]; // u[15] = SL_HELD
        this.lastStats = { radius: u[0], done, doneStep: u[4], grown, rings: [...u.slice(5, 9)] };
        this.known = { radius: u[0], step: this.pending.step };
      }
      this.pending = null;
    }
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.ctrl[this.ctrlCur].fb);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pbo);
    gl.readPixels(0, 0, 2, 2, gl.RGBA_INTEGER, gl.UNSIGNED_INT, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    this.pending = { sync: gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)!, gen: this.generation, step: this.step };
  }

  private renderTo(v: ViewParams, scene: Target, out: Target | null, width: number, height: number) {
    const { gl, n } = this;
    gl.bindVertexArray(this.vao);
    gl.disable(gl.SCISSOR_TEST);

    this.bindTex(0, this.state[0].tex);
    gl.useProgram(this.heightProg.prog);
    gl.uniform1i(this.heightProg.u.get('uState')!, 0);
    gl.uniform1i(this.heightProg.u.get('uN')!, n);
    gl.uniform1f(this.heightProg.u.get('uRho')!, this.rho);
    gl.uniform1f(this.heightProg.u.get('uUntil')!, v.until ?? 0);
    this.draw(this.heightProg, this.height, n, n);

    if (v.light === GLACIER_LIGHT) {
      gl.useProgram(this.distSeed.prog);
      gl.uniform1i(this.distSeed.u.get('uState')!, 0);
      gl.uniform1i(this.distSeed.u.get('uN')!, n);
      gl.uniform1f(this.distSeed.u.get('uUntil')!, v.until ?? 0);
      this.draw(this.distSeed, this.dist[0], n, n);
      // Pass i reads dist[i % 2] and writes the other; an even count ends in dist[0].
      gl.useProgram(this.distJump.prog);
      gl.uniform1i(this.distJump.u.get('uSrc')!, 0);
      gl.uniform1i(this.distJump.u.get('uN')!, n);
      DIST_STRIDES.forEach((stride, i) => {
        this.bindTex(0, this.dist[i % 2].tex);
        gl.uniform1i(this.distJump.u.get('uStride')!, stride);
        this.draw(this.distJump, this.dist[(i + 1) % 2], n, n);
      });
    }

    this.bindTex(0, this.height.tex);
    gl.useProgram(this.shade.prog);
    gl.uniform1i(this.shade.u.get('uHeight')!, 0);
    this.bindTex(1, this.dist[0].tex);
    gl.uniform1i(this.shade.u.get('uDist')!, 1);
    gl.uniform4fv(this.shade.u.get('uV')!, shadeUniforms(width, height, n, v));
    this.draw(this.shade, scene, width, height);

    this.bindTex(0, scene.tex);
    gl.useProgram(this.post.prog);
    gl.uniform1i(this.post.u.get('uScene')!, 0);
    gl.uniform4fv(this.post.u.get('uP')!, postUniforms(width, height, v));
    this.draw(this.post, out, width, height);
  }

  async frame(steps: number, v: ViewParams): Promise<void> {
    const { gl } = this;
    this.simulate(steps);
    this.pollStats();
    const canvas = gl.canvas as HTMLCanvasElement;
    const { width, height } = canvas;
    if (!this.screenScene || this.screenScene.width !== width || this.screenScene.height !== height) {
      if (this.screenScene) this.freeTarget(this.screenScene);
      this.screenScene = this.target(width, height, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR);
    }
    this.renderTo(v, this.screenScene, null, width, height);
    await this.finish();
  }

  /** Read the current state (attach, b, c, d per cell), as WebGPU's readState. */
  async readState(): Promise<Float32Array> {
    const { gl, n } = this;
    await this.finish();
    const out = new Float32Array(n * n * 4);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.state[0].fb);
    gl.readPixels(0, 0, n, n, gl.RGBA, gl.FLOAT, out);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    return out;
  }

  /** Copy one target into another of the same size and format. */
  private blit(from: Target, to: Target) {
    const { gl } = this;
    gl.disable(gl.SCISSOR_TEST);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, from.fb);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, to.fb);
    const { width: w, height: h } = from;
    gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
  }

  async snapshot(): Promise<Snapshot> {
    const { gl, n } = this;
    const state = this.target(n, n, gl.RGBA32F, gl.RGBA, gl.FLOAT, gl.NEAREST);
    const ctrl = this.target(2, 2, gl.RGBA32UI, gl.RGBA_INTEGER, gl.UNSIGNED_INT, gl.NEAREST);
    const step = this.step;
    this.blit(this.state[0], state);
    this.blit(this.ctrl[this.ctrlCur], ctrl);
    // Read the copy's counters back without stalling the pipeline.
    const pbo = gl.createBuffer()!;
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, 64, gl.STREAM_READ);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, ctrl.fb);
    gl.readPixels(0, 0, 2, 2, gl.RGBA_INTEGER, gl.UNSIGNED_INT, 0);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    await this.finish();
    const u = new Uint32Array(16);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo);
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, u);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    gl.deleteBuffer(pbo);
    const done = u[2] === 1;
    const snap: GLSnapshot = {
      step,
      stats: { radius: u[0], done, doneStep: u[4], grown: done ? u[4] : step - u[15], rings: [...u.slice(5, 9)] },
      bytes: n * n * 16,
      state,
      ctrl,
      n,
    };
    return snap;
  }

  restore(s: Snapshot): void {
    const snap = s as GLSnapshot;
    if (snap.n !== this.n) throw new Error('snapshot from another lattice size');
    this.blit(snap.state, this.state[0]);
    this.blit(snap.ctrl, this.ctrl[this.ctrlCur]);
    this.step = snap.step;
    this.lastStats = snap.stats;
    this.known = { radius: snap.stats.radius, step: snap.step };
    this.generation++; // a stats read in flight is from the abandoned future
  }

  drop(s: Snapshot): void {
    const snap = s as GLSnapshot;
    this.freeTarget(snap.state);
    this.freeTarget(snap.ctrl);
  }

  /** Resolves once the GPU has executed everything submitted so far. */
  private finish(): Promise<void> {
    const { gl } = this;
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)!;
    gl.flush();
    return new Promise((resolve) => {
      const check = () => {
        const status = gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (status === gl.SIGNALED || gl.isContextLost()) {
          gl.deleteSync(sync);
          resolve();
        } else setTimeout(check, 1);
      };
      check();
    });
  }

  async exportPNG(v: ViewParams, longSide = 4096): Promise<Blob> {
    const r = this.offscreen(longSide);
    try {
      return await pixelsToPNG(await r.render(v), r.width, r.height);
    } finally {
      r.dispose();
    }
  }

  offscreen(longSide: number, align = 1): OffscreenRenderer {
    const { gl } = this;
    const canvas = gl.canvas as HTMLCanvasElement;
    const maxDim = Math.min(
      gl.getParameter(gl.MAX_TEXTURE_SIZE) as number,
      ...(gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array),
    );
    const { width, height } = exportSize(canvas.width / Math.max(1, canvas.height), longSide, maxDim, align);
    const scene = this.target(width, height, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR);
    const out = this.target(width, height, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.NEAREST);
    const raw = new Uint8Array(width * height * 4);
    return {
      width,
      height,
      render: async (v) => {
        this.renderTo(v, scene, out, width, height);
        await this.finish();
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, out.fb);
        gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, raw);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
        // GL rows run bottom-up.
        const pixels = new Uint8ClampedArray(width * height * 4);
        const row = width * 4;
        for (let y = 0; y < height; y++) pixels.set(raw.subarray(y * row, y * row + row), (height - 1 - y) * row);
        return pixels;
      },
      dispose: () => {
        this.freeTarget(scene);
        this.freeTarget(out);
      },
    };
  }
}
