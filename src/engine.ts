import commonCode from './shaders/common.wgsl?raw';
import prepareCode from './shaders/prepare.wgsl?raw';
import simCode from './shaders/sim.wgsl?raw';
import heightCode from './shaders/height.wgsl?raw';
import shadeCode from './shaders/shade.wgsl?raw';
import postCode from './shaders/post.wgsl?raw';
import type { FlakeRecipe, Look } from './params';

const MAX_STEPS_PER_FRAME = 1024;
const STATS_BYTES = 64; // ST_COUNT u32s, see common.wgsl

/** Growth limits that are part of a flake's definition (evaluated on the GPU). */
export interface GrowthLimits {
  limitR: number; // stop once the crystal reaches this hex radius ...
  grace: number; // ... plus this many steps, so the tips can fill in
  maxSteps: number;
  stall: number; // stop after this many steps without radius growth
  sigma?: number; // noise override
}
const STEP_STRIDE = 256; // minUniformBufferOffsetAlignment

const SCENE_FORMAT: GPUTextureFormat = 'rgba16float';

export interface ViewParams {
  viewRadius: number;
  massRef: number;
  relief: number;
  hue: number;
  fade: number;
  rotation: number;
  time: number;
  seed: number;
  look: Look;
  rings: number[]; // attach steps of the growth rings formed so far
}

interface Target {
  view: GPUTextureView;
  width: number;
  height: number;
  format: GPUTextureFormat;
}

interface SceneTarget {
  tex: GPUTexture;
  width: number;
  height: number;
  postBG: GPUBindGroup;
}

export interface Stats {
  radius: number;
  cells: number;
  done: boolean;
  doneStep: number;
  rings: number[]; // step at which each ring radius was reached (0 = not yet)
}

const EMPTY_STATS: Stats = { radius: 0, cells: 1, done: false, doneStep: 0, rings: [0, 0, 0, 0] };

/** GPU snow crystal growth (Gravner–Griffeath) plus the photographic renderer. */
export class Engine {
  readonly n: number;
  step = 0;

  private device: GPUDevice;
  private context: GPUCanvasContext;
  private state: GPUBuffer[];
  private recipeBuf: GPUBuffer;
  private curBuf: GPUBuffer;
  private argsBuf: GPUBuffer;
  private preparePipe: GPUComputePipeline;
  private prepareBG: GPUBindGroup;
  private stepBuf: GPUBuffer;
  private stats: GPUBuffer;
  private statsRead: GPUBuffer;
  private statsPending = false;
  private lastStats: Stats = EMPTY_STATS;
  private diffusePipe: GPUComputePipeline;
  private attachPipe: GPUComputePipeline;
  private simBG: GPUBindGroup[];
  private stepBG: GPUBindGroup;
  private heightPipe: GPUComputePipeline;
  private heightParams: GPUBuffer;
  private heightBG: GPUBindGroup;
  private shadePipe: GPURenderPipeline;
  private shadeBuf: GPUBuffer;
  private shadeBG: GPUBindGroup;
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
    const cells = n * n;
    const S = GPUBufferUsage;

    this.state = [0, 1].map(() =>
      device.createBuffer({ size: cells * 16, usage: S.STORAGE | S.COPY_DST | S.COPY_SRC }),
    );
    this.recipeBuf = device.createBuffer({ size: 160, usage: S.UNIFORM | S.COPY_DST });
    this.curBuf = device.createBuffer({ size: 48, usage: S.STORAGE });
    this.argsBuf = device.createBuffer({ size: 12, usage: S.STORAGE | S.INDIRECT });
    this.stepBuf = device.createBuffer({
      size: MAX_STEPS_PER_FRAME * STEP_STRIDE,
      usage: S.UNIFORM | S.COPY_DST,
    });
    this.stats = device.createBuffer({ size: STATS_BYTES, usage: S.STORAGE | S.COPY_SRC | S.COPY_DST });
    this.statsRead = device.createBuffer({ size: STATS_BYTES, usage: S.MAP_READ | S.COPY_DST });

    const simModule = device.createShaderModule({ code: commonCode + simCode });
    const simLayout0 = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      ],
    });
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
    this.simBG = [
      [0, 1],
      [1, 0],
    ].map(([a, b]) =>
      device.createBindGroup({
        layout: simLayout0,
        entries: [
          { binding: 0, resource: { buffer: this.recipeBuf } },
          { binding: 1, resource: { buffer: this.state[a] } },
          { binding: 2, resource: { buffer: this.state[b] } },
          { binding: 3, resource: { buffer: this.stats } },
          { binding: 4, resource: { buffer: this.curBuf } },
        ],
      }),
    );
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

    // Height texture.
    const heightTex = device.createTexture({
      size: [n, n],
      format: 'rgba32float',
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.heightParams = device.createBuffer({ size: 16, usage: S.UNIFORM | S.COPY_DST });
    this.heightPipe = device.createComputePipeline({
      layout: 'auto',
      compute: { module: device.createShaderModule({ code: heightCode }), entryPoint: 'main' },
    });
    this.heightBG = device.createBindGroup({
      layout: this.heightPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.heightParams } },
        { binding: 1, resource: { buffer: this.state[0] } },
        { binding: 2, resource: heightTex.createView() },
      ],
    });

    // Shading pass: crystal + backlight to an HDR scene texture.
    const shadeModule = device.createShaderModule({ code: shadeCode });
    this.shadePipe = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module: shadeModule, entryPoint: 'vs' },
      fragment: { module: shadeModule, entryPoint: 'fs', targets: [{ format: SCENE_FORMAT }] },
      primitive: { topology: 'triangle-list' },
    });
    this.shadeBuf = device.createBuffer({ size: 64, usage: S.UNIFORM | S.COPY_DST });
    this.shadeBG = device.createBindGroup({
      layout: this.shadePipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.shadeBuf } },
        { binding: 1, resource: heightTex.createView() },
      ],
    });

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
    st[1] = 1;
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
  setRecipe(recipe: FlakeRecipe, ringRadii: number[], lim: GrowthLimits): void {
    const st = recipe.stages;
    if (st.length > 3) throw new Error('at most 3 stages');
    const buf = new ArrayBuffer(160);
    const u = new Uint32Array(buf);
    const f = new Float32Array(buf);
    const limitR = Math.min(Math.floor(lim.limitR), this.maxRadius - 2);
    u.set([this.n, recipe.seed >>> 0, limitR, this.maxRadius, st.length, lim.maxSteps, lim.stall, lim.grace]);
    f.set([st[0].params.rho, lim.sigma ?? st[0].params.sigma, 0.06, 0], 8);
    f.set([0, 1, 2, 3].map((i) => ringRadii[i] ?? 1e9), 12);
    st.forEach(({ params: p, until }, i) => {
      f.set([p.beta, p.alpha, p.theta, p.kappa], 16 + i * 4);
      f.set([p.mu, p.gamma, until, 0], 28 + i * 4);
    });
    this.device.queue.writeBuffer(this.recipeBuf, 0, buf);
  }

  /** Encode `count` model steps. */
  simulate(encoder: GPUCommandEncoder, count: number): void {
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
  render(encoder: GPUCommandEncoder, v: ViewParams): void {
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
    new Float32Array(hp, 8, 1).set([this.rho]);
    this.device.queue.writeBuffer(this.heightParams, 0, hp);

    const L = v.look;
    const rings = [0, 1, 2, 3].map((i) => v.rings[i] ?? 0);
    this.device.queue.writeBuffer(
      this.shadeBuf,
      0,
      new Float32Array([
        width, height, this.n, v.viewRadius,
        v.massRef, v.relief, v.hue, v.rotation,
        v.seed % 65536, L.film, L.bokeh, L.ringW,
        ...rings,
      ]),
    );
    this.device.queue.writeBuffer(
      this.postBuf,
      0,
      new Float32Array([
        width, height, L.dof, v.fade,
        Math.cos(L.tilt), Math.sin(L.tilt), L.focus, v.time,
        0.012, 0.35, 0, 0,
      ]),
    );

    const wg = Math.ceil(this.n / 16);
    const cp = encoder.beginComputePass();
    cp.setPipeline(this.heightPipe);
    cp.setBindGroup(0, this.heightBG);
    cp.dispatchWorkgroups(wg, wg);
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
    const canvas = this.context.canvas as HTMLCanvasElement;
    const aspect = canvas.width / Math.max(1, canvas.height);
    const maxDim = this.device.limits.maxTextureDimension2D;
    const long = Math.min(longSide, maxDim);
    const width = Math.round(aspect >= 1 ? long : long * aspect);
    const height = Math.round(aspect >= 1 ? long / aspect : long);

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
    buf.destroy();
    out.destroy();
    scene.tex.destroy();

    const oc = new OffscreenCanvas(width, height);
    oc.getContext('2d')!.putImageData(new ImageData(pixels, width, height), 0, 0);
    return oc.convertToBlob({ type: 'image/png' });
  }

  /** Debug: read the current state buffer (attach, b, c, d per cell). */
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
  pollStats(encoder: GPUCommandEncoder): Stats {
    if (!this.statsPending) {
      encoder.copyBufferToBuffer(this.stats, 0, this.statsRead, 0, STATS_BYTES);
    }
    return this.lastStats;
  }

  afterSubmit(): void {
    if (this.statsPending) return;
    this.statsPending = true;
    const gen = this.generation;
    this.statsRead.mapAsync(GPUMapMode.READ).then(() => {
      const u = new Uint32Array(this.statsRead.getMappedRange().slice(0));
      this.statsRead.unmap();
      if (gen === this.generation) {
        this.lastStats = { radius: u[0], cells: u[1], done: u[2] !== 0, doneStep: u[4], rings: [...u.slice(5, 9)] };
      }
      this.statsPending = false;
    });
  }
}
