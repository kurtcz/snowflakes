import commonCode from './shaders/common.wgsl?raw';
import prepareCode from './shaders/prepare.wgsl?raw';
import simCode from './shaders/sim.wgsl?raw';
import heightCode from './shaders/height.wgsl?raw';
import distCode from './shaders/dist.wgsl?raw';
import shadeCode from './shaders/shade.wgsl?raw';
import postCode from './shaders/post.wgsl?raw';
import type { FlakeRecipe } from './params';

import {
  EMPTY_STATS,
  DIST_STRIDES,
  GLACIER_LIGHT,
  exportSize,
  pixelsToPNG,
  postUniforms,
  recipeUniforms,
  shadeUniforms,
  type Backend,
  type OffscreenRenderer,
  type Snapshot,
  STEER_MAX,
  type GrowthLimits,
  type RecipeUniforms,
  type SteerState,
  type Stats,
  type ViewParams,
} from './backend';

const MAX_STEPS_PER_FRAME = 1024;
const STATS_TIMEOUT_MS = 2000;
const STATS_BYTES = 64; // ST_COUNT u32s, see common.wgsl
const RECIPE_BYTES = 176 + STEER_MAX * 32; // the Recipe struct of common.wgsl
const STEP_STRIDE = 256; // minUniformBufferOffsetAlignment
const SCENE_FORMAT: GPUTextureFormat = 'rgba16float';

interface Target {
  view: GPUTextureView;
  width: number;
  height: number;
  format: GPUTextureFormat;
}

interface GPUSnapshot extends Snapshot {
  stateBuf: GPUBuffer;
  statsBuf: GPUBuffer;
  n: number;
}

interface SceneTarget {
  tex: GPUTexture;
  width: number;
  height: number;
  postBG: GPUBindGroup;
}

/** Creates the WebGPU backend, or returns null where WebGPU is unavailable. */
export async function createWebGPU(canvas: HTMLCanvasElement, n: number): Promise<WebGPUBackend | null> {
  if (!navigator.gpu) return null;
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) return null;
  const device = await adapter.requestDevice();
  const context = canvas.getContext('webgpu');
  if (!context) return null;
  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format, alphaMode: 'opaque' });
  const backend = new WebGPUBackend(device, context, format, n);
  device.lost.then((e) => backend.onLost?.(e.message));
  return backend;
}

/** GPU snow crystal growth (Gravner–Griffeath) plus the photographic renderer. */
export class WebGPUBackend implements Backend {
  readonly name = 'WebGPU';
  n: number;
  onLost?: (reason: string) => void;
  step = 0;

  private device: GPUDevice;
  private context: GPUCanvasContext;
  private state!: GPUBuffer[];
  private recipeBuf: GPUBuffer;
  private curBuf: GPUBuffer;
  private argsBuf: GPUBuffer;
  private preparePipe: GPUComputePipeline;
  private prepareBG: GPUBindGroup;
  private stepBuf: GPUBuffer;
  private stats: GPUBuffer;
  private statsRead: GPUBuffer;
  private statsPending = false;
  private statsStep = 0; // this.step when the pending stats copy was encoded
  private statsReads = 0; // bumps on each read, so a read given up on is ignored
  private lastStatsAt = performance.now();
  private lastStats: Stats = EMPTY_STATS;
  private diffusePipe: GPUComputePipeline;
  private attachPipe: GPUComputePipeline;
  private simBG!: GPUBindGroup[];
  private simLayout0: GPUBindGroupLayout;
  private heightTex!: GPUTexture;
  private stepBG: GPUBindGroup;
  private heightPipe: GPUComputePipeline;
  private heightParams: GPUBuffer;
  private heightBG!: GPUBindGroup;
  // Glacier light: distance to the crystal's edge by jump flood (dist.wgsl), ping-ponged.
  private distTex!: GPUTexture[];
  private distSeedPipe: GPUComputePipeline;
  private distJumpPipe: GPUComputePipeline;
  private distJumpBufs: GPUBuffer[];
  private distSeedBG!: GPUBindGroup;
  private distJumpBG!: GPUBindGroup[];
  private shadePipe: GPURenderPipeline;
  private shadeBuf: GPUBuffer;
  private shadeBG!: GPUBindGroup;
  private postModule: GPUShaderModule;
  private postPipes = new Map<GPUTextureFormat, GPURenderPipeline>();
  private postLayout: GPUBindGroupLayout;
  private postBuf: GPUBuffer;
  private sampler: GPUSampler;
  private screenScene: SceneTarget | null = null;
  private format: GPUTextureFormat;
  private rho = 0.6;
  private generation = 0;

  constructor(device: GPUDevice, context: GPUCanvasContext, format: GPUTextureFormat, n: number) {
    this.device = device;
    this.context = context;
    this.format = format;
    this.n = n;
    const S = GPUBufferUsage;
    this.recipeBuf = device.createBuffer({ size: RECIPE_BYTES, usage: S.UNIFORM | S.COPY_DST });
    this.curBuf = device.createBuffer({ size: 48, usage: S.STORAGE });
    this.argsBuf = device.createBuffer({ size: 12, usage: S.STORAGE | S.INDIRECT });
    this.stepBuf = device.createBuffer({
      size: MAX_STEPS_PER_FRAME * STEP_STRIDE,
      usage: S.UNIFORM | S.COPY_DST,
    });
    this.stats = device.createBuffer({ size: STATS_BYTES, usage: S.STORAGE | S.COPY_SRC | S.COPY_DST });
    this.statsRead = device.createBuffer({ size: STATS_BYTES, usage: S.MAP_READ | S.COPY_DST });

    const simModule = device.createShaderModule({ code: commonCode + simCode });
    const simLayout0 = (this.simLayout0 = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      ],
    }));
    const simLayout1 = device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.COMPUTE,
          buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: 4 },
        },
      ],
    });
    const simPL = device.createPipelineLayout({ bindGroupLayouts: [simLayout0, simLayout1] });
    this.diffusePipe = device.createComputePipeline({
      layout: simPL,
      compute: { module: simModule, entryPoint: 'diffuseFreeze' },
    });
    this.attachPipe = device.createComputePipeline({
      layout: simPL,
      compute: { module: simModule, entryPoint: 'attachMelt' },
    });
    this.stepBG = device.createBindGroup({
      layout: simLayout1,
      entries: [{ binding: 0, resource: { buffer: this.stepBuf, size: 4 } }],
    });

    const prepLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      ],
    });
    this.preparePipe = device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [prepLayout, simLayout1] }),
      compute: { module: device.createShaderModule({ code: commonCode + prepareCode }), entryPoint: 'main' },
    });
    this.prepareBG = device.createBindGroup({
      layout: prepLayout,
      entries: [
        { binding: 0, resource: { buffer: this.recipeBuf } },
        { binding: 1, resource: { buffer: this.stats } },
        { binding: 2, resource: { buffer: this.curBuf } },
        { binding: 3, resource: { buffer: this.argsBuf } },
      ],
    });

    this.heightParams = device.createBuffer({ size: 16, usage: S.UNIFORM | S.COPY_DST });
    this.heightPipe = device.createComputePipeline({
      layout: 'auto',
      compute: { module: device.createShaderModule({ code: heightCode }), entryPoint: 'main' },
    });

    const distModule = device.createShaderModule({ code: distCode });
    this.distSeedPipe = device.createComputePipeline({ layout: 'auto', compute: { module: distModule, entryPoint: 'seed' } });
    this.distJumpPipe = device.createComputePipeline({ layout: 'auto', compute: { module: distModule, entryPoint: 'jump' } });
    this.distJumpBufs = DIST_STRIDES.map(() => device.createBuffer({ size: 16, usage: S.UNIFORM | S.COPY_DST }));

    // Shading pass: crystal + backlight to an HDR scene texture.
    const shadeModule = device.createShaderModule({ code: shadeCode });
    this.shadePipe = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module: shadeModule, entryPoint: 'vs' },
      fragment: { module: shadeModule, entryPoint: 'fs', targets: [{ format: SCENE_FORMAT }] },
      primitive: { topology: 'triangle-list' },
    });
    this.shadeBuf = device.createBuffer({ size: 80, usage: S.UNIFORM | S.COPY_DST });

    // Post pass: lens + film to the output format.
    this.postModule = device.createShaderModule({ code: postCode });
    this.postLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });
    this.postBuf = device.createBuffer({ size: 48, usage: S.UNIFORM | S.COPY_DST });
    this.sampler = device.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });
    this.allocLattice(n);
  }

  /** The lattice-sized resources: state buffers, height texture and what binds them. */
  private allocLattice(n: number) {
    const { device } = this;
    this.state?.forEach((b) => b.destroy());
    this.heightTex?.destroy();
    this.distTex?.forEach((t) => t.destroy());
    this.n = n;
    this.state = [0, 1].map(() =>
      device.createBuffer({ size: n * n * 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC }),
    );
    this.simBG = [
      [0, 1],
      [1, 0],
    ].map(([a, b]) =>
      device.createBindGroup({
        layout: this.simLayout0,
        entries: [
          { binding: 0, resource: { buffer: this.recipeBuf } },
          { binding: 1, resource: { buffer: this.state[a] } },
          { binding: 2, resource: { buffer: this.state[b] } },
          { binding: 3, resource: { buffer: this.stats } },
          { binding: 4, resource: { buffer: this.curBuf } },
        ],
      }),
    );
    this.heightTex = device.createTexture({
      size: [n, n],
      format: 'rgba32float',
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.heightBG = device.createBindGroup({
      layout: this.heightPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.heightParams } },
        { binding: 1, resource: { buffer: this.state[0] } },
        { binding: 2, resource: this.heightTex.createView() },
      ],
    });
    this.distTex = [0, 1].map(() =>
      device.createTexture({
        size: [n, n],
        format: 'rgba32float',
        usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
      }),
    );
    this.distSeedBG = device.createBindGroup({
      layout: this.distSeedPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.heightParams } },
        { binding: 1, resource: { buffer: this.state[0] } },
        { binding: 2, resource: this.distTex[0].createView() },
      ],
    });
    // Pass i reads distTex[i % 2] and writes the other; an even count ends in distTex[0].
    this.distJumpBG = DIST_STRIDES.map((stride, i) => {
      device.queue.writeBuffer(this.distJumpBufs[i], 0, new Int32Array([n, stride, 0, 0]));
      return device.createBindGroup({
        layout: this.distJumpPipe.getBindGroupLayout(0),
        entries: [
          { binding: 2, resource: this.distTex[(i + 1) % 2].createView() },
          { binding: 3, resource: { buffer: this.distJumpBufs[i] } },
          { binding: 4, resource: this.distTex[i % 2].createView() },
        ],
      });
    });
    this.shadeBG = device.createBindGroup({
      layout: this.shadePipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.shadeBuf } },
        { binding: 1, resource: this.heightTex.createView() },
        { binding: 2, resource: this.distTex[0].createView() },
      ],
    });
  }

  resize(n: number): void {
    if (n === this.n) return;
    this.allocLattice(n);
    this.reset(this.rho);
  }

  async benchmark(steps: number, radius: number): Promise<number> {
    // Pretend the crystal already has this radius: prepare sizes the window from it.
    const st = new Uint32Array(STATS_BYTES / 4);
    st[0] = radius; // ST_RADIUS
    st[9] = radius; // ST_LAST_R
    this.device.queue.writeBuffer(this.stats, 0, st);
    await this.device.queue.onSubmittedWorkDone();
    const t0 = performance.now();
    for (let done = 0; done < steps; done += MAX_STEPS_PER_FRAME) {
      const enc = this.device.createCommandEncoder();
      this.simulate(enc, Math.min(MAX_STEPS_PER_FRAME, steps - done));
      this.device.queue.submit([enc.finish()]);
    }
    await this.device.queue.onSubmittedWorkDone();
    return performance.now() - t0;
  }

  private postPipe(format: GPUTextureFormat): GPURenderPipeline {
    let pipe = this.postPipes.get(format);
    if (!pipe) {
      pipe = this.device.createRenderPipeline({
        layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.postLayout] }),
        vertex: { module: this.postModule, entryPoint: 'vs' },
        fragment: { module: this.postModule, entryPoint: 'fs', targets: [{ format }] },
        primitive: { topology: 'triangle-list' },
      });
      this.postPipes.set(format, pipe);
    }
    return pipe;
  }

  private makeScene(width: number, height: number): SceneTarget {
    const tex = this.device.createTexture({
      size: [width, height],
      format: SCENE_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    const postBG = this.device.createBindGroup({
      layout: this.postLayout,
      entries: [
        { binding: 0, resource: { buffer: this.postBuf } },
        { binding: 1, resource: tex.createView() },
        { binding: 2, resource: this.sampler },
      ],
    });
    return { tex, width, height, postBG };
  }

  /** Radius (in cells) at which the vapour reservoir starts. */
  get maxRadius(): number {
    return Math.floor(this.n / 2) - 2;
  }

  reset(rho: number): void {
    const { n } = this;
    this.rho = rho;
    const data = new Float32Array(n * n * 4);
    for (let i = 0; i < n * n; i++) data[i * 4 + 3] = rho;
    const c = Math.floor(n / 2);
    const k = (c * n + c) * 4;
    data.set([1, 1, 0, 0], k);
    this.device.queue.writeBuffer(this.state[0], 0, data);
    const st = new Uint32Array(STATS_BYTES / 4);
    this.device.queue.writeBuffer(this.stats, 0, st);
    this.step = 0;
    this.lastStats = EMPTY_STATS;
    this.generation++;
  }

  /**
   * Upload a flake's growth definition. Stage blending, the simulation window,
   * ring steps and stopping are all evaluated on the GPU (prepare.wgsl), so the
   * same recipe grows the same crystal however the steps are batched.
   */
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

  private recipe: RecipeUniforms | null = null;

  private uploadRecipe(): void {
    const r = this.recipe!;
    const buf = new ArrayBuffer(RECIPE_BYTES);
    const u = new Uint32Array(buf);
    const f = new Float32Array(buf);
    u.set([r.n, r.seed, r.limitR, r.maxR, r.stageCount, r.maxSteps, r.stall, r.grace]);
    f.set([r.rho, r.sigma, r.blend, 0], 8);
    f.set(r.rings, 12);
    for (let i = 0; i < 3; i++) {
      f.set(r.stageA.subarray(i * 4, i * 4 + 4), 16 + i * 4);
      f.set(r.stageB.subarray(i * 4, i * 4 + 4), 28 + i * 4);
    }
    u.set([r.steerCount, r.steerCommitted, r.steerFinal], 40);
    f.set(r.steer, 44);
    this.device.queue.writeBuffer(this.recipeBuf, 0, buf);
  }

  async frame(steps: number, v: ViewParams): Promise<void> {
    const enc = this.device.createCommandEncoder();
    if (steps > 0) this.simulate(enc, steps);
    this.pollStats(enc);
    this.render(enc, v);
    this.device.queue.submit([enc.finish()]);
    this.afterSubmit();
    await this.device.queue.onSubmittedWorkDone();
  }

  /** Encode `count` model steps. */
  private simulate(encoder: GPUCommandEncoder, count: number): void {
    count = Math.min(count, MAX_STEPS_PER_FRAME);
    if (count <= 0) return;
    const steps = new Uint32Array((count * STEP_STRIDE) / 4);
    for (let i = 0; i < count; i++) steps[(i * STEP_STRIDE) / 4] = this.step + i;
    this.device.queue.writeBuffer(this.stepBuf, 0, steps);

    // prepare picks this step's parameters and window size, then the two model
    // passes dispatch indirectly over that window (zero workgroups once done).
    const pass = encoder.beginComputePass();
    for (let i = 0; i < count; i++) {
      pass.setBindGroup(1, this.stepBG, [i * STEP_STRIDE]);
      pass.setPipeline(this.preparePipe);
      pass.setBindGroup(0, this.prepareBG);
      pass.dispatchWorkgroups(1);
      pass.setPipeline(this.diffusePipe);
      pass.setBindGroup(0, this.simBG[0]);
      pass.dispatchWorkgroupsIndirect(this.argsBuf, 0);
      pass.setPipeline(this.attachPipe);
      pass.setBindGroup(0, this.simBG[1]);
      pass.dispatchWorkgroupsIndirect(this.argsBuf, 0);
    }
    pass.end();
    this.step += count;
  }

  /** Draw the current crystal to the canvas. */
  private render(encoder: GPUCommandEncoder, v: ViewParams): void {
    const canvas = this.context.canvas as HTMLCanvasElement;
    const { width, height } = canvas;
    let scene = this.screenScene;
    if (!scene || scene.width !== width || scene.height !== height) {
      scene?.tex.destroy();
      scene = this.screenScene = this.makeScene(width, height);
    }
    const target = { view: this.context.getCurrentTexture().createView(), width, height, format: this.format };
    this.encodeFrame(encoder, v, scene, target);
  }

  private encodeFrame(encoder: GPUCommandEncoder, v: ViewParams, scene: SceneTarget, target: Target): void {
    const { width, height } = target;
    const hp = new ArrayBuffer(16);
    new Uint32Array(hp, 0, 2).set([this.n, this.step]);
    new Float32Array(hp, 8, 2).set([this.rho, v.until ?? 0]);
    this.device.queue.writeBuffer(this.heightParams, 0, hp);

    this.device.queue.writeBuffer(this.shadeBuf, 0, shadeUniforms(width, height, this.n, v));
    this.device.queue.writeBuffer(this.postBuf, 0, postUniforms(width, height, v));

    const wg = Math.ceil(this.n / 16);
    const cp = encoder.beginComputePass();
    cp.setPipeline(this.heightPipe);
    cp.setBindGroup(0, this.heightBG);
    cp.dispatchWorkgroups(wg, wg);
    if (v.light === GLACIER_LIGHT) {
      cp.setPipeline(this.distSeedPipe);
      cp.setBindGroup(0, this.distSeedBG);
      cp.dispatchWorkgroups(wg, wg);
      cp.setPipeline(this.distJumpPipe);
      for (const bg of this.distJumpBG) {
        cp.setBindGroup(0, bg);
        cp.dispatchWorkgroups(wg, wg);
      }
    }
    cp.end();

    const sp = encoder.beginRenderPass({
      colorAttachments: [
        { view: scene.tex.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] },
      ],
    });
    sp.setPipeline(this.shadePipe);
    sp.setBindGroup(0, this.shadeBG);
    sp.draw(3);
    sp.end();

    const pp = encoder.beginRenderPass({
      colorAttachments: [{ view: target.view, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }],
    });
    pp.setPipeline(this.postPipe(target.format));
    pp.setBindGroup(0, scene.postBG);
    pp.draw(3);
    pp.end();
  }

  /** Render the current crystal off-screen at high resolution and encode a PNG. */
  async exportPNG(v: ViewParams, longSide = 4096): Promise<Blob> {
    const r = this.offscreen(longSide);
    try {
      return await pixelsToPNG(await r.render(v), r.width, r.height);
    } finally {
      r.dispose();
    }
  }

  offscreen(longSide: number, align = 1): OffscreenRenderer {
    const canvas = this.context.canvas as HTMLCanvasElement;
    const aspect = canvas.width / Math.max(1, canvas.height);
    const { width, height } = exportSize(aspect, longSide, this.device.limits.maxTextureDimension2D, align);
    const scene = this.makeScene(width, height);
    const format: GPUTextureFormat = 'rgba8unorm';
    const out = this.device.createTexture({
      size: [width, height],
      format,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const bytesPerRow = Math.ceil((width * 4) / 256) * 256;
    const buf = this.device.createBuffer({
      size: bytesPerRow * height,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    return {
      width,
      height,
      render: async (v) => {
        const enc = this.device.createCommandEncoder();
        this.encodeFrame(enc, v, scene, { view: out.createView(), width, height, format });
        enc.copyTextureToBuffer({ texture: out }, { buffer: buf, bytesPerRow }, [width, height]);
        this.device.queue.submit([enc.finish()]);
        await buf.mapAsync(GPUMapMode.READ);
        const src = new Uint8Array(buf.getMappedRange());
        const pixels = new Uint8ClampedArray(width * height * 4);
        for (let y = 0; y < height; y++) {
          pixels.set(src.subarray(y * bytesPerRow, y * bytesPerRow + width * 4), y * width * 4);
        }
        buf.unmap();
        return pixels;
      },
      dispose: () => {
        buf.destroy();
        out.destroy();
        scene.tex.destroy();
      },
    };
  }

  async snapshot(): Promise<Snapshot> {
    const { device, n } = this;
    const bytes = n * n * 16;
    const S = GPUBufferUsage;
    const state = device.createBuffer({ size: bytes, usage: S.COPY_SRC | S.COPY_DST });
    const stats = device.createBuffer({ size: STATS_BYTES, usage: S.COPY_SRC | S.COPY_DST });
    const read = device.createBuffer({ size: STATS_BYTES, usage: S.MAP_READ | S.COPY_DST });
    const step = this.step;
    // Queue order puts this after every frame submitted so far: the state at `step`.
    const enc = device.createCommandEncoder();
    enc.copyBufferToBuffer(this.state[0], 0, state, 0, bytes);
    enc.copyBufferToBuffer(this.stats, 0, stats, 0, STATS_BYTES);
    enc.copyBufferToBuffer(this.stats, 0, read, 0, STATS_BYTES);
    device.queue.submit([enc.finish()]);
    await read.mapAsync(GPUMapMode.READ);
    const u = new Uint32Array(read.getMappedRange().slice(0));
    read.destroy();
    const done = u[2] !== 0;
    const snap: GPUSnapshot = {
      step,
      stats: { radius: u[0], done, doneStep: u[4], grown: done ? u[4] : step - u[10], rings: [...u.slice(5, 9)] },
      bytes,
      stateBuf: state,
      statsBuf: stats,
      n,
    };
    return snap;
  }

  restore(s: Snapshot): void {
    const snap = s as GPUSnapshot;
    if (snap.n !== this.n) throw new Error('snapshot from another lattice size');
    const enc = this.device.createCommandEncoder();
    enc.copyBufferToBuffer(snap.stateBuf, 0, this.state[0], 0, snap.bytes);
    enc.copyBufferToBuffer(snap.statsBuf, 0, this.stats, 0, STATS_BYTES);
    this.device.queue.submit([enc.finish()]);
    this.step = snap.step;
    this.lastStats = snap.stats;
    this.generation++; // a stats read in flight is from the abandoned future
  }

  drop(s: Snapshot): void {
    const snap = s as GPUSnapshot;
    snap.stateBuf.destroy();
    snap.statsBuf.destroy();
  }

  /** Read the current state buffer (attach, b, c, d per cell). */
  async readState(): Promise<Float32Array> {
    const size = this.n * this.n * 16;
    const tmp = this.device.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const enc = this.device.createCommandEncoder();
    enc.copyBufferToBuffer(this.state[0], 0, tmp, 0, size);
    this.device.queue.submit([enc.finish()]);
    await tmp.mapAsync(GPUMapMode.READ);
    const out = new Float32Array(tmp.getMappedRange().slice(0));
    tmp.destroy();
    return out;
  }

  get latestStats(): Stats {
    return this.lastStats;
  }

  /** Queue an async read of growth stats; returns the latest known values. */
  private pollStats(encoder: GPUCommandEncoder): Stats {
    if (!this.statsPending) {
      encoder.copyBufferToBuffer(this.stats, 0, this.statsRead, 0, STATS_BYTES);
      this.statsStep = this.step;
    }
    return this.lastStats;
  }

  private afterSubmit(): void {
    if (this.statsPending) return;
    this.statsPending = true;
    const gen = this.generation;
    const step = this.statsStep;
    const buf = this.statsRead;
    const read = ++this.statsReads;
    // Firefox's WebGPU can leave a map unanswered (or fail it): without the stats
    // the flake's size never moves on and music steering waits for good. After a
    // while, give that buffer up and read through a fresh one.
    const giveUp = (why: string) => {
      if (read !== this.statsReads || !this.statsPending) return;
      console.warn(`Snowflakes: growth stats read ${why}; reading through a new buffer`);
      this.statsReads++;
      buf.destroy();
      this.statsRead = this.device.createBuffer({ size: STATS_BYTES, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      this.statsPending = false;
    };
    const timer = setTimeout(() => giveUp('never answered'), STATS_TIMEOUT_MS);
    buf.mapAsync(GPUMapMode.READ).then(
      () => {
        clearTimeout(timer);
        if (read !== this.statsReads) return; // given up on: the buffer is gone
        const u = new Uint32Array(buf.getMappedRange().slice(0));
        buf.unmap();
        if (gen === this.generation) {
          const done = u[2] !== 0;
          const grown = done ? u[4] : step - u[10]; // u[10] = ST_HELD
          this.lastStats = { radius: u[0], done, doneStep: u[4], grown, rings: [...u.slice(5, 9)] };
        }
        this.lastStatsAt = performance.now();
        this.statsPending = false;
      },
      (err) => {
        clearTimeout(timer);
        giveUp(`failed (${err?.message ?? err})`);
      },
    );
  }

  /** For the console's snowflakes.state(): how the stats readback is doing. */
  get statsHealth() {
    return { pending: this.statsPending, reads: this.statsReads, ageMs: Math.round(performance.now() - this.lastStatsAt) };
  }
}
