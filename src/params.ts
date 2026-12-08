// Seed -> growth conditions. A real crystal's shape records the temperature and
// humidity it fell through; here each seed picks a short weather path across the
// Nakaya diagram, and each point on it selects a parameter regime. Regimes are
// blended as a function of the crystal's radius.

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
  /** The weather each stage grew in: one point per stage on the Nakaya diagram. */
  path: WeatherPoint[];
  look: Look;
}

/** A point on the Nakaya diagram: temperature (°C) and supersaturation (0–1). */
export interface WeatherPoint {
  t: number;
  s: number;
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
export const REGIMES: Record<string, GrowthParams> = {
  fernDendrite: { rho: 0.635, beta: 1.6, alpha: 0.4, theta: 0.025, kappa: 0.0025, mu: 0.015, gamma: 0.0005, sigma: 0 },
  stellarDendrite: { rho: 0.65, beta: 1.75, alpha: 0.2, theta: 0.026, kappa: 0.15, mu: 0.015, gamma: 0.0001, sigma: 0 },
  sideBranch: { rho: 0.38, beta: 1.06, alpha: 0.35, theta: 0.112, kappa: 0.001, mu: 0.14, gamma: 0.0006, sigma: 0 },
  sectoredPlate: { rho: 0.8, beta: 2.6, alpha: 0.006, theta: 0.005, kappa: 0.05, mu: 0.015, gamma: 0.0001, sigma: 0 },
  ribbedPlate: { rho: 0.5, beta: 1.3, alpha: 0.08, theta: 0.025, kappa: 0.003, mu: 0.07, gamma: 0.00005, sigma: 0 },
  thinArms: { rho: 0.5, beta: 1.4, alpha: 0.1, theta: 0.005, kappa: 0.001, mu: 0.04, gamma: 0.0001, sigma: 0 },
  warmDendrite: { rho: 0.65, beta: 1.75, alpha: 0.2, theta: 0.026, kappa: 0.15, mu: 0.015, gamma: 0.0001, sigma: 0 },
};

// Where each regime sits on the Nakaya diagram (temperature °C, supersaturation
// 0–1): plates near −2 °C and below −17 °C, dendrites around −15 °C when the air
// is humid, plain plates when it is dry. Near −2 °C, air far above water
// saturation (~0.08 g/m³ there) grows dendrites too, as on Nakaya's diagram.
// That warm dendrite is not picked by distance like the others (nothing else
// sits near −2 °C, so it would win far from home); see warmDendriteChance.
export const ANCHORS: Record<string, WeatherPoint & { label: string }> = {
  ribbedPlate: { t: -3, s: 0.3, label: 'Ribbed plate' },
  sideBranch: { t: -12, s: 0.55, label: 'Branched star' },
  stellarDendrite: { t: -14, s: 0.72, label: 'Stellar dendrite' },
  fernDendrite: { t: -15, s: 0.92, label: 'Fern dendrite' },
  thinArms: { t: -17, s: 0.55, label: 'Thin arms' },
  sectoredPlate: { t: -19, s: 0.35, label: 'Sectored plate' },
  warmDendrite: { t: -2, s: 0.5, label: 'Stellar dendrite' },
};
export const T_RANGE = [-22, -2] as const;

/**
 * Excess vapour (g/m³ beyond ice saturation) at the top of the diagram, s = 1.
 * Picked so the water-saturation arc peaks a little above the middle and the
 * dendrite anchors sit just above it, as in Libbrecht's morphology diagram.
 */
export const S_FULL = 0.35;

// Saturation vapour pressure over liquid water and over ice (hPa), after Buck (1996).
const satWater = (t: number) => 6.1121 * Math.exp((18.678 - t / 234.5) * (t / (257.14 + t)));
const satIce = (t: number) => 6.1115 * Math.exp((23.036 - t / 333.7) * (t / (279.82 + t)));
const density = (hPa: number, t: number) => ((hPa * 100) / (461.5 * (t + 273.15))) * 1000; // g/m³

/**
 * The water-saturation arc: s where air is saturated with respect to liquid
 * water, which is where clouds sit. The gap between the two saturations, as
 * vapour density, peaks near −12 °C.
 */
export function waterSaturation(t: number): number {
  return density(satWater(t) - satIce(t), t) / S_FULL;
}

/**
 * Vapour beyond ice saturation (g/m³; negative when the air is too dry for ice
 * to grow) in air at t °C whose relative humidity, as forecasts give it, is
 * relative to liquid water.
 */
export function iceExcess(t: number, rhWater: number): number {
  return density((rhWater / 100) * satWater(t) - satIce(t), t);
}

/**
 * How likely a random flake is to grow as a warm dendrite at w: zero unless the
 * air near −2 °C is well above water saturation, rising with the excess vapour,
 * as branchiness in steer.ts does for steered flakes.
 */
function warmDendriteChance(w: WeatherPoint): number {
  if (w.t < -4.5) return 0;
  const excess = w.s - waterSaturation(w.t) - 0.05;
  return Math.min(1, Math.max(0, 5 * excess)) * Math.exp(-(((w.t + 2) / 1.5) ** 2));
}

// Picks a regime near a weather point; nearer anchors are much more likely.
function regimeAt(rand: () => number, w: WeatherPoint): string {
  // One draw decides both, so where the warm dendrite cannot grow a seed keeps
  // the regime it had before the warm dendrite existed.
  const u = rand();
  const warm = warmDendriteChance(w);
  if (u < warm) return 'warmDendrite';
  const names = Object.keys(ANCHORS).filter((k) => k !== 'warmDendrite');
  const weights = names.map((k) => {
    const a = ANCHORS[k];
    const d2 = ((a.t - w.t) / 4) ** 2 + ((a.s - w.s) / 0.25) ** 2;
    return Math.exp(-d2 * 1.5);
  });
  let x = ((u - warm) / (1 - warm)) * weights.reduce((a, b) => a + b, 0);
  for (let i = 0; i < names.length; i++) if ((x -= weights[i]) <= 0) return names[i];
  return names[names.length - 1];
}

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
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

  // The flake's journey through the cloud: it starts somewhere cold and drifts,
  // usually towards warmer air as it falls, with humidity wandering.
  const stageCount = 1 + Math.floor(rand() * 3); // 1–3 stages
  const path: WeatherPoint[] = [];
  let w: WeatherPoint = { t: -21 + rand() * 18, s: 0.25 + rand() * 0.75 };
  const regimes: string[] = [];
  const stages: Stage[] = [];
  let at = 0;
  for (let i = 0; i < stageCount; i++) {
    if (i > 0) {
      w = {
        t: clamp(w.t + (rand() * 2 - 0.6) * 4, T_RANGE[0], T_RANGE[1]),
        s: clamp(w.s + (rand() * 2 - 1) * 0.35, 0.15, 1),
      };
    }
    path.push(w);
    const name = regimeAt(rand, w);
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
  // Attachment thresholds near 1 (Branched star, β ≈ 1.06) amplify the noise
  // enormously: full-strength noise there tears arms off and bends them, so it
  // is damped by how close the touchiest stage is to that edge.
  const beta = Math.min(...stages.map((s) => s.params.beta));
  const calm = Math.min(1, Math.max(0, (beta - 1) / 0.5)) ** 2;
  for (const s of stages) s.params.sigma = sigma * calm;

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

  return { seed, stages, hue, rotation, regimes, path, look };
}

// Stages are blended by radius on the GPU (shaders/prepare.wgsl).

export const describeStage = (r: FlakeRecipe, i: number) =>
  `${ANCHORS[r.regimes[i]].label} ${String(Math.round(r.path[i].t)).replace("-", "\u2212")}\u202f°C`;

export function randomSeed(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0];
}

export const seedToString = (s: number) => (s >>> 0).toString(16).padStart(8, '0');
export const seedFromString = (s: string): number | null =>
  /^[0-9a-f]{1,8}$/i.test(s) ? parseInt(s, 16) >>> 0 : null;
