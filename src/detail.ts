// Lattice size ("detail"): finer lattices give more intricate flakes but the work
// grows roughly with n³ (steps ∝ n, window area ∝ n²). The default is measured:
// a short benchmark gives this GPU's per-step overhead and per-cell cost, and the
// largest size whose typical flake grows within TARGET_S wins.

import type { Backend } from './backend';
import { recipeFromSeed } from './params';

export const DETAILS = [
  { name: 'Low', n: 384 },
  { name: 'Medium', n: 512 },
  { name: 'High', n: 768 },
  { name: 'Max', n: 1024 },
] as const;
export type DetailSetting = 'auto' | number;

/** Links without a size grow at this lattice (the size every flake used before detail levels). */
export const REFERENCE_N = 768;
const AUTO_MAX_N = 768; // Max is a manual choice
// The median flake should be grown in about this long. Growth varies a lot by
// seed (slow plate regimes take up to ~8× the median), so this is kept modest.
const TARGET_S = 12;

// The median flake at REFERENCE_N (7 random seeds, from snow.profile(), 2026-12):
// model steps, and cells simulated summed over those steps.
const TYPICAL_STEPS = 11_000;
const TYPICAL_CELL_STEPS = 2.5e9;
// The live loop also renders and waits on the display: share of raw GPU throughput it gets.
const LOOP_EFFICIENCY = 0.7;

export interface GpuSpeed {
  backend: string;
  stepMs: number; // per-step overhead (prepare pass, dispatch/draw calls)
  cellNs: number; // per simulated cell
}

const SETTING_KEY = 'snowflakes.detail';
const SPEED_KEY = 'snowflakes.gpu.v1';

export function loadSetting(): DetailSetting {
  const v = localStorage.getItem(SETTING_KEY);
  const n = Number(v);
  return DETAILS.some((d) => d.n === n) ? n : 'auto';
}

export function saveSetting(s: DetailSetting) {
  localStorage.setItem(SETTING_KEY, String(s));
}

export function cachedSpeed(backend: string): GpuSpeed | null {
  try {
    const s = JSON.parse(localStorage.getItem(SPEED_KEY) ?? 'null') as GpuSpeed | null;
    return s && s.backend === backend ? s : null;
  } catch {
    return null;
  }
}

export const detailName = (n: number) => DETAILS.find((d) => d.n === n)?.name ?? `${n}`;

/** Cells simulated per step for a crystal of `radius` (the active window in prepare.wgsl). */
export function windowArea(n: number, maxR: number, radius: number): number {
  const activeR = Math.min(maxR, Math.floor(radius * 1.4) + 40);
  const origin = Math.max(0, (n >> 1) - activeR - 2);
  return Math.min(n - origin, 2 * activeR + 5) ** 2;
}

/** Expected seconds to grow a typical flake on an n×n lattice. */
export function estimateSeconds(speed: GpuSpeed, n: number): number {
  const k = n / REFERENCE_N;
  const ms = TYPICAL_STEPS * k * speed.stepMs + TYPICAL_CELL_STEPS * k ** 3 * speed.cellNs * 1e-6;
  return ms / 1000 / LOOP_EFFICIENCY;
}

/** The finest automatic size that grows a typical flake in time. */
export function pickLattice(speed: GpuSpeed): number {
  let best: number = DETAILS[0].n;
  for (const d of DETAILS) if (d.n <= AUTO_MAX_N && estimateSeconds(speed, d.n) <= TARGET_S) best = d.n;
  return best;
}

/**
 * Time model steps with a tiny and a full simulation window and solve for the
 * per-step and per-cell cost. Takes a few hundred ms; leaves the engine reset to
 * an empty lattice with no recipe worth growing (call start() after).
 */
export async function measureGpu(engine: Backend): Promise<GpuSpeed> {
  const recipe = recipeFromSeed(1);
  const n = engine.n;
  const maxR = engine.maxRadius;
  engine.reset(recipe.stages[0].params.rho);
  engine.setRecipe(recipe, [], { limitR: maxR - 2, grace: 0, maxSteps: 1e9, stall: 1e9 });

  // Steps for about `ms` milliseconds (doubling from a short warm-up run).
  const time = async (radius: number) => {
    await engine.benchmark(8, radius); // warm-up: pipelines, caches
    let steps = 16;
    for (;;) {
      const t = await engine.benchmark(steps, radius);
      if (t >= 120 || steps >= 4096) return t / steps;
      steps *= Math.min(8, Math.max(2, Math.ceil(120 / Math.max(t, 1))));
    }
  };
  const window = (radius: number) => windowArea(n, maxR, radius);
  const small = await time(0);
  const bigR = maxR - 3; // full window, still short of limitR (which would stop the run)
  const big = await time(bigR);
  const cellMs = Math.max(0, (big - small) / (window(bigR) - window(0)));
  const speed: GpuSpeed = {
    backend: engine.name,
    stepMs: Math.max(0, small - cellMs * window(0)),
    cellNs: cellMs * 1e6,
  };
  engine.reset(recipe.stages[0].params.rho);
  localStorage.setItem(SPEED_KEY, JSON.stringify(speed));
  return speed;
}

// Time limit: some seeds (slow plate regimes) take minutes to reach the stop
// radius. With a limit, growth stops after that many seconds of growing and the
// flake stays at the size it reached. A viewing setting: links still regrow in full.
export const TIME_LIMITS = [0, 10, 20, 30, 60] as const; // seconds; 0 = no limit
// Until the player picks one: slow seeds would otherwise grow for minutes.
const DEFAULT_TIME_LIMIT = 30;
const TIME_KEY = 'snowflakes.timeLimit';

export const timeLimitName = (s: number) => (s === 0 ? 'None' : s < 60 ? `${s} s` : `${s / 60} min`);

export function loadTimeLimit(): number {
  try {
    const v = localStorage.getItem(TIME_KEY);
    const s = Number(v);
    return v !== null && (TIME_LIMITS as readonly number[]).includes(s) ? s : DEFAULT_TIME_LIMIT;
  } catch {
    return DEFAULT_TIME_LIMIT;
  }
}

export function saveTimeLimit(s: number) {
  try {
    localStorage.setItem(TIME_KEY, String(s));
  } catch {
    // Private mode: the choice lasts for this page only.
  }
}

// Battery saver: the GPU grows the flake in short bursts (a few ms of work in each
// 30 fps frame) instead of as fast as it can, so phones and laptops stay cool.
// Flakes take longer; with a time limit they stop smaller.
const SAVER_KEY = 'snowflakes.batterySaver';

export function loadSaver(): boolean {
  try {
    return localStorage.getItem(SAVER_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveSaver(on: boolean) {
  try {
    localStorage.setItem(SAVER_KEY, on ? '1' : '0');
  } catch {
    // Private mode: the choice lasts for this page only.
  }
}
