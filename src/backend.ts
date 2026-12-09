// What the app needs from a GPU backend (WebGPU or the WebGL2 fallback), and the
// pieces both share: recipe packing and the shading/post uniform layouts.

import type { FlakeRecipe, Look } from './params';

/** Growth limits that are part of a flake's definition (evaluated on the GPU). */
export interface GrowthLimits {
  limitR: number; // stop once the crystal reaches this hex radius ...
  grace: number; // ... plus this many steps, so the tips can fill in
  maxSteps: number;
  stall: number; // stop after this many steps without radius growth
  sigma?: number; // noise override
}

/** A steered flake's weather table (steer.ts) and how much of it is committed. */
export interface SteerState {
  table: Float32Array; // STEER_MAX × 2 vec4
  committed: number; // buckets the GPU may use; growth holds at the first one beyond
  final?: boolean; // no more are coming (a landing): stop there instead of holding
}

export const STEER_MAX = 48; // matches steer.ts BUCKETS and the shaders' table size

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
  /** Rewound view: draw the crystal as it was at this growth step (0 or absent: as it is). */
  until?: number;
  /** Lighting mode (light.ts): 0 the seed's photograph, 1 dark field, 2 Rheinberg, 3 frosted glass, 4 glacier. */
  light?: number;
  /** Rime, 0–1: frozen droplets on the ice (The Fall). */
  rime?: number;
  /** Where the flake sits on screen, in screen units (half the short side), y up;
   *  absent: the middle. On screen only, so the flake clears the controls. */
  centre?: [number, number];
}

export interface Stats {
  radius: number;
  done: boolean;
  doneStep: number;
  /** Growth steps so far, without steps held for a steered flake's player. */
  grown: number;
  rings: number[]; // step at which each ring radius was reached (0 = not yet)
}

/**
 * A copy of the lattice and the growth counters at one step (rewind and branch).
 * Its stats are read back from the copy itself, so they are exact, not a frame behind.
 */
export interface Snapshot {
  readonly step: number;
  readonly stats: Stats;
  readonly bytes: number;
}

export const EMPTY_STATS: Stats = { radius: 0, done: false, doneStep: 0, grown: 0, rings: [0, 0, 0, 0] };

export interface Backend {
  readonly name: 'WebGPU' | 'WebGL2';
  /** Lattice size (n×n cells). */
  readonly n: number;
  /** Reallocate the lattice at n×n (then reset; setRecipe again before growing). */
  resize(n: number): void;
  /**
   * Time `steps` model steps (ms) with the simulation window sized for a crystal
   * of `radius` cells. Needs a recipe; leaves the lattice dirty, so reset after.
   */
  benchmark(steps: number, radius: number): Promise<number>;
  /** Radius (in cells) at which the vapour reservoir starts. */
  readonly maxRadius: number;
  /** Model steps issued so far for this flake. */
  readonly step: number;
  /** Latest growth stats read back from the GPU (a frame or two behind). */
  readonly latestStats: Stats;
  reset(rho: number): void;
  setRecipe(recipe: FlakeRecipe, ringRadii: number[], lim: GrowthLimits, steer?: SteerState): void;
  /** Commit more of a steered flake's path (and the rings it decided) while it grows. */
  setSteer(steer: SteerState, ringRadii: number[]): void;
  /** Change the step limit while it grows (the time limit stops a flake with it). */
  setMaxSteps(steps: number): void;
  /** Run `steps` model steps, then draw; resolves once the GPU has finished. */
  frame(steps: number, v: ViewParams): Promise<void>;
  /** Copy the state after every step issued so far; resolves once its stats are read back. */
  snapshot(): Promise<Snapshot>;
  /** Put a snapshot's state back (same flake and lattice); growth continues from there. */
  /** The state lattice (attach step, mass, liquid, vapour per cell, rows of n). */
  readState(): Promise<Float32Array>;
  restore(s: Snapshot): void;
  /** Free a snapshot's GPU memory. */
  drop(s: Snapshot): void;
  /** Render off-screen at high resolution and encode a PNG. */
  exportPNG(v: ViewParams, longSide?: number): Promise<Blob>;
  /**
   * An off-screen target with the screen's aspect ratio (sides a multiple of
   * `align`), for drawing many frames of the current crystal (video export).
   */
  offscreen(longSide: number, align?: number): OffscreenRenderer;
  /** Called if the GPU context is lost. */
  onLost?: (reason: string) => void;
}

/** Draws the current crystal off screen; render() resolves with top-down RGBA rows. */
export interface OffscreenRenderer {
  readonly width: number;
  readonly height: number;
  render(v: ViewParams): Promise<Uint8ClampedArray<ArrayBuffer>>;
  dispose(): void;
}

export const STAGE_BLEND = 0.06; // radius fraction over which stages blend

/** The flake's growth definition, as both backends upload it. */
export function recipeUniforms(
  recipe: FlakeRecipe,
  ringRadii: number[],
  lim: GrowthLimits,
  n: number,
  maxR: number,
  steer?: SteerState,
) {
  const st = recipe.stages;
  if (st.length > 3) throw new Error('at most 3 stages');
  const stageA = new Float32Array(12);
  const stageB = new Float32Array(12);
  st.forEach(({ params: p, until }, i) => {
    stageA.set([p.beta, p.alpha, p.theta, p.kappa], i * 4);
    stageB.set([p.mu, p.gamma, until, 0], i * 4);
  });
  return {
    n,
    seed: recipe.seed >>> 0,
    limitR: Math.min(Math.floor(lim.limitR), maxR - 2),
    maxR,
    stageCount: st.length,
    maxSteps: lim.maxSteps,
    stall: lim.stall,
    grace: lim.grace,
    rho: st[0].params.rho,
    sigma: lim.sigma ?? st[0].params.sigma,
    blend: STAGE_BLEND,
    rings: new Float32Array([0, 1, 2, 3].map((i) => ringRadii[i] ?? 1e9)),
    stageA,
    stageB,
    steerCount: steer ? STEER_MAX : 0,
    steerCommitted: steer?.committed ?? 0,
    steerFinal: steer?.final ? 1 : 0,
    steer: steer?.table ?? new Float32Array(STEER_MAX * 8),
  };
}
export type RecipeUniforms = ReturnType<typeof recipeUniforms>;

/** Shading uniforms: the View struct of shade.wgsl (5 × vec4). */
export function shadeUniforms(width: number, height: number, n: number, v: ViewParams): Float32Array {
  const L = v.look;
  const rings = [0, 1, 2, 3].map((i) => v.rings[i] ?? 0);
  return new Float32Array([
    width, height, n, v.viewRadius,
    v.massRef, v.relief, v.hue, v.rotation,
    v.seed % 65536, L.film, L.bokeh, L.ringW,
    ...rings,
    v.light ?? 0, v.rime ?? 0, v.centre?.[0] ?? 0, v.centre?.[1] ?? 0,
  ]);
}

/** The Glacier light (light.ts), the one that needs the distance-to-edge field. */
export const GLACIER_LIGHT = 4;

/** Jump-flood strides of the distance field (dist.wgsl), exact to ~30 cells, beyond the
 *  Glacier light's bevel at every lattice size; 0 is a smoothing pass. Keep the count
 *  even: the passes ping-pong and must end in the first texture. */
export const DIST_STRIDES = [16, 8, 4, 2, 1, 0, 0, 0];

/** Lens/film uniforms: the Post struct of post.wgsl (3 × vec4). */
export function postUniforms(width: number, height: number, v: ViewParams): Float32Array {
  const L = v.look;
  return new Float32Array([
    width, height, v.light === GLACIER_LIGHT ? 0 : L.dof, v.fade,
    Math.cos(L.tilt), Math.sin(L.tilt), L.focus, v.time,
    v.light === GLACIER_LIGHT ? 0.003 : 0.012, v.light === GLACIER_LIGHT ? 0 : 0.35, v.centre?.[0] ?? 0, v.centre?.[1] ?? 0,
  ]);
}

/** Export size with the screen's aspect ratio and the given long side (sides a multiple of `align`). */
export function exportSize(aspect: number, longSide: number, maxDim: number, align = 1) {
  const long = Math.floor(Math.min(longSide, maxDim) / align) * align;
  const fit = (x: number) => Math.max(align, Math.round(x / align) * align);
  return {
    width: aspect >= 1 ? long : fit(long * aspect),
    height: aspect >= 1 ? fit(long / aspect) : long,
  };
}

export async function pixelsToPNG(pixels: Uint8ClampedArray<ArrayBuffer>, width: number, height: number): Promise<Blob> {
  const oc = new OffscreenCanvas(width, height);
  oc.getContext('2d')!.putImageData(new ImageData(pixels, width, height), 0, 0);
  return oc.convertToBlob({ type: 'image/png' });
}
