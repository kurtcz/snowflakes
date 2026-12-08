// Seed -> growth conditions. A real crystal's shape records the temperature and
// humidity it fell through; here each seed picks a short "weather path": a few
// parameter regimes blended as a function of the crystal's radius.

export interface GrowthParams {
  rho: number; // vapour density
  beta: number; // attachment threshold, tips/edges (1–2 crystal neighbours)
  alpha: number; // attachment threshold, concave sites (3 neighbours) in low vapour
  theta: number; // vapour threshold for the alpha rule
  kappa: number; // fraction freezing into quasi-liquid
  mu: number; // boundary mass melting rate
  gamma: number; // quasi-liquid melting rate
  sigma: number; // noise amplitude
}

export interface Stage {
  until: number; // radius fraction where this stage ends (last = 1)
  params: GrowthParams;
}

export interface FlakeRecipe {
  seed: number;
  stages: Stage[];
  hue: number;
  rotation: number;
  regimes: string[];
  look: Look;
}

/** Photographic choices that vary per flake (do not affect growth). */
export interface Look {
  film: number; // thin-film tint strength
  dof: number; // depth-of-field blur per unit distance from focus (0 = all sharp)
  tilt: number; // angle of the focal-plane tilt
  focus: number; // offset of the sharp band
  bokeh: number; // strength of defocused background highlights
  ringW: number; // height of growth-ring ridges
  ringsAt: number[]; // radius fractions where a growth ring forms (max 4)
}

// Regimes after Gravner & Griffeath (2008) and common re-implementations.
const REGIMES: Record<string, GrowthParams> = {
  fernDendrite: { rho: 0.635, beta: 1.6, alpha: 0.4, theta: 0.025, kappa: 0.0025, mu: 0.015, gamma: 0.0005, sigma: 0 },
  stellarDendrite: { rho: 0.65, beta: 1.75, alpha: 0.2, theta: 0.026, kappa: 0.15, mu: 0.015, gamma: 0.0001, sigma: 0 },
  sideBranch: { rho: 0.38, beta: 1.06, alpha: 0.35, theta: 0.112, kappa: 0.001, mu: 0.14, gamma: 0.0006, sigma: 0 },
  sectoredPlate: { rho: 0.8, beta: 2.6, alpha: 0.006, theta: 0.005, kappa: 0.05, mu: 0.015, gamma: 0.0001, sigma: 0 },
  ribbedPlate: { rho: 0.5, beta: 1.3, alpha: 0.08, theta: 0.025, kappa: 0.003, mu: 0.07, gamma: 0.00005, sigma: 0 },
  thinArms: { rho: 0.5, beta: 1.4, alpha: 0.1, theta: 0.005, kappa: 0.001, mu: 0.04, gamma: 0.0001, sigma: 0 },
};

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function jitter(rand: () => number, p: GrowthParams, amount: number): GrowthParams {
  // Log-normal-ish jitter keeps each parameter within its natural scale.
  const j = (v: number, k = 1) => v * Math.exp((rand() * 2 - 1) * amount * k);
  return {
    rho: j(p.rho, 0.25),
    beta: Math.max(1.02, j(p.beta, 0.35)),
    alpha: j(p.alpha),
    theta: j(p.theta),
    kappa: j(p.kappa),
    mu: j(p.mu),
    gamma: j(p.gamma),
    sigma: 0,
  };
}

export function recipeFromSeed(seed: number): FlakeRecipe {
  const rand = mulberry32(seed);
  const names = Object.keys(REGIMES);
  const pick = () => names[Math.floor(rand() * names.length)];

  const stageCount = 1 + Math.floor(rand() * 3); // 1–3 regimes
  const regimes: string[] = [];
  const stages: Stage[] = [];
  let at = 0;
  for (let i = 0; i < stageCount; i++) {
    const name = pick();
    regimes.push(name);
    const last = i === stageCount - 1;
    at = last ? 1 : at + (1 - at) * (0.25 + rand() * 0.4);
    stages.push({ until: at, params: jitter(rand, REGIMES[name], 0.12) });
  }
  // Vapour density is set once by the environment the flake starts in.
  const rho = stages[0].params.rho;
  for (const s of stages) s.params.rho = rho;
  // A whisper of noise breaks perfect symmetry like real flakes.
  const sigma = rand() < 0.4 ? 0 : Math.exp(Math.log(1e-6) + rand() * Math.log(30)); // 1e-6 … 3e-5
  for (const s of stages) s.params.sigma = sigma;

  // Mostly cool blue backlight; sometimes the warm amber of darkfield photos.
  const hue = rand() < 0.25 ? Math.PI + (rand() * 2 - 1) * 0.25 : (rand() * 2 - 1) * 0.35;
  const rotation = rand() * Math.PI * 2;

  // Drawn after the growth parameters so adding looks never changes a seed's shape.
  const ringsAt = stages.slice(0, -1).map((s) => s.until);
  const extra = Math.floor(rand() * 3); // brief humidity pulses
  for (let i = 0; i < extra; i++) ringsAt.push(0.15 + rand() * 0.75);
  const look: Look = {
    film: rand() < 0.3 ? 0 : 0.03 + rand() * 0.1,
    dof: rand() < 0.35 ? 0 : 0.001 + rand() * 0.003,
    tilt: rand() * Math.PI * 2,
    focus: (rand() * 2 - 1) * 0.25,
    bokeh: rand() < 0.3 ? 0 : 0.4 + rand() * 1.2,
    ringW: 0.3 + rand() * 0.6,
    ringsAt: ringsAt.sort((a, b) => a - b).slice(0, 4),
  };

  return { seed, stages, hue, rotation, regimes, look };
}

const KEYS: (keyof GrowthParams)[] = ['rho', 'beta', 'alpha', 'theta', 'kappa', 'mu', 'gamma', 'sigma'];

/** Parameters at a given radius fraction, with smooth blends between stages. */
export function paramsAt(recipe: FlakeRecipe, f: number): GrowthParams {
  const st = recipe.stages;
  let i = 0;
  while (i < st.length - 1 && f > st[i].until) i++;
  const cur = st[i].params;
  if (i === 0) return cur;
  const prev = st[i - 1].params;
  const blend = 0.06;
  const t = Math.min(1, (f - st[i - 1].until) / blend);
  const s = t * t * (3 - 2 * t);
  const out = { ...cur };
  for (const k of KEYS) {
    // Blend in log space: parameters span orders of magnitude.
    const a = prev[k];
    const b = cur[k];
    out[k] = a > 0 && b > 0 ? Math.exp(Math.log(a) * (1 - s) + Math.log(b) * s) : a * (1 - s) + b * s;
  }
  return out;
}

export function randomSeed(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0];
}

export const seedToString = (s: number) => (s >>> 0).toString(16).padStart(8, '0');
export const seedFromString = (s: string): number | null =>
  /^[0-9a-f]{1,8}$/i.test(s) ? parseInt(s, 16) >>> 0 : null;
