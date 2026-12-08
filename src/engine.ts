import simCode from './shaders/sim.wgsl?raw';
import heightCode from './shaders/height.wgsl?raw';
import shadeCode from './shaders/shade.wgsl?raw';
import postCode from './shaders/post.wgsl?raw';
import type { GrowthParams, Look } from './params';

const MAX_STEPS_PER_FRAME = 1024;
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
}

/** GPU snow crystal growth (Gravner–Griffeath) plus the photographic renderer. */
export class Engine {
  readonly n: number;
  step = 0;

  private device: GPUDevice;
  private context: GPUCanvasContext;
  private state: GPUBuffer[];
  private params: GPUBuffer;
  private stepBuf: GPUBuffer;
  private stats: GPUBuffer;
  private statsRead: GPUBuffer;
  private statsPending = false;
  private lastStats: Stats = { radius: 0, cells: 1 };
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
  private activeR = 8;

  private get origin(): number {
    return Math.max(0, Math.floor(this.n / 2) - this.activeR - 2);
  }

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
    this.params = device.createBuffer({ size: 64, usage: S.UNIFORM | S.COPY_DST });
    this.stepBuf = device.createBuffer({
      size: MAX_STEPS_PER_FRAME * STEP_STRIDE,
      usage: S.UNIFORM | S.COPY_DST,
    });
    this.stats = device.createBuffer({ size: 16, usage: S.STORAGE | S.COPY_SRC | S.COPY_DST });
    this.statsRead = device.createBuffer({ size: 16, usage: S.MAP_READ | S.COPY_DST });

    const simModule = device.createShaderModule({ code: simCode });
    const simLayout0 = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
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
          { binding: 0, resource: { buffer: this.params } },
          { binding: 1, resource: { buffer: this.state[a] } },
          { binding: 2, resource: { buffer: this.state[b] } },
          { binding: 3, resource: { buffer: this.stats } },
        ],
      }),
    );
    this.stepBG = device.createBindGroup({
      layout: simLayout1,
      entries: [{ binding: 0, resource: { buffer: this.stepBuf, size: 4 } }],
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
    this.device.queue.writeBuffer(this.stats, 0, new Uint32Array([0, 1, 0, 0]));
    this.step = 0;
    this.lastStats = { radius: 0, cells: 1 };
    this.generation++;
  }

  /** activeR: radius of the simulated window (vapour reservoir beyond it). */
  setParams(p: GrowthParams, seed: number, activeR: number, limitR: number): void {
    this.activeR = Math.max(8, Math.min(this.maxRadius, Math.floor(activeR)));
    const buf = new ArrayBuffer(64);
    new Uint32Array(buf, 0, 4).set([this.n, seed >>> 0, this.origin, this.activeR]);
    new Float32Array(buf, 16, 8).set([p.rho, p.beta, p.alpha, p.theta, p.kappa, p.mu, p.gamma, p.sigma]);
    new Uint32Array(buf, 48, 1).set([Math.min(limitR, this.maxRadius - 2)]);
    this.device.queue.writeBuffer(this.params, 0, buf);
  }

  /** Encode `count` model steps. */
  simulate(encoder: GPUCommandEncoder, count: number): void {
    count = Math.min(count, MAX_STEPS_PER_FRAME);
    if (count <= 0) return;
    const steps = new Uint32Array((count * STEP_STRIDE) / 4);
    for (let i = 0; i < count; i++) steps[(i * STEP_STRIDE) / 4] = this.step + i;
    this.device.queue.writeBuffer(this.stepBuf, 0, steps);

    const wg = Math.ceil(Math.min(this.n - this.origin, 2 * this.activeR + 5) / 16);
    const pass = encoder.beginComputePass();
    for (let i = 0; i < count; i++) {
      pass.setBindGroup(1, this.stepBG, [i * STEP_STRIDE]);
      pass.setPipeline(this.diffusePipe);
      pass.setBindGroup(0, this.simBG[0]);
      pass.dispatchWorkgroups(wg, wg);
      pass.setPipeline(this.attachPipe);
      pass.setBindGroup(0, this.simBG[1]);
      pass.dispatchWorkgroups(wg, wg);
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
      encoder.copyBufferToBuffer(this.stats, 0, this.statsRead, 0, 16);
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
      if (gen === this.generation) this.lastStats = { radius: u[0], cells: u[1] };
      this.statsPending = false;
    });
  }
}
