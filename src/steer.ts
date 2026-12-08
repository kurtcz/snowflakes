// Steer the fall: the player sets the weather instead of the seed. The path is
// recorded against the crystal's radius, not time: BUCKETS points spread over
// the radius, each a quantised (temperature, supersaturation) pair. The GPU
// interpolates between them by radius and holds growth at the first point not
// yet committed, so a live, steered flake and its regrowth from the link go
// through exactly the same parameters at exactly the same radii.

import { ANCHORS, REGIMES, T_RANGE, mulberry32, recipeFromSeed, type FlakeRecipe, type GrowthParams, type WeatherPoint } from './params';

export const BUCKETS = 48;
/** Buckets committed beyond the one the GPU is known to be in (hides readback lag). */
export const LOOKAHEAD = 2;
export const S_RANGE = [0.1, 1] as const;

/** A quantised weather point: temperature byte << 8 | supersaturation byte. */
export type Code = number;

export function quantize(w: WeatherPoint): Code {
  const q = (v: number, lo: number, hi: number) => Math.round(Math.min(1, Math.max(0, (v - lo) / (hi - lo))) * 255);
  return (q(w.t, T_RANGE[0], T_RANGE[1]) << 8) | q(w.s, S_RANGE[0], S_RANGE[1]);
}

export function dequantize(c: Code): WeatherPoint {
  return {
    t: T_RANGE[0] + ((c >> 8) / 255) * (T_RANGE[1] - T_RANGE[0]),
    s: S_RANGE[0] + ((c & 255) / 255) * (S_RANGE[1] - S_RANGE[0]),
  };
}

// Distance on the diagram in the units regimes vary over.
const dist2 = (a: WeatherPoint, b: WeatherPoint) => ((a.t - b.t) / 4) ** 2 + ((a.s - b.s) / 0.25) ** 2;

/**
 * Growth parameters for a point on the diagram: a weighted geometric mean of
 * the regimes, weighted by closeness to each regime's anchor, so the parameters
 * change smoothly as the player drags.
 */
function weatherParams(w: WeatherPoint): GrowthParams {
  const names = Object.keys(ANCHORS);
  const weights = names.map((k) => Math.exp(-dist2(ANCHORS[k], w) * 2) + 1e-9);
  const total = weights.reduce((a, b) => a + b, 0);
  const mean = (key: keyof GrowthParams) =>
    Math.exp(names.reduce((acc, k, i) => acc + Math.log(REGIMES[k][key]) * weights[i], 0) / total);
  return {
    rho: mean('rho'),
    beta: Math.max(1.02, mean('beta')),
    alpha: mean('alpha'),
    theta: mean('theta'),
    kappa: mean('kappa'),
    mu: mean('mu'),
    gamma: mean('gamma'),
    sigma: 0, // no noise: steered flakes regrow exactly whatever the pauses
  };
}

export const nearestRegime = (w: WeatherPoint) =>
  Object.keys(ANCHORS).reduce((best, k) => (dist2(ANCHORS[k], w) < dist2(ANCHORS[best], w) ? k : best));

/**
 * The table the GPU reads: per bucket (beta, alpha, theta, kappa), (mu, gamma, rho, 0).
 * Without `vapour` rho is 0 and the reservoir keeps the first point's vapour, as
 * links made before vapour could follow the path expect (experiment: ?vapour=1).
 */
export function steerTable(codes: Code[], vapour = false): Float32Array {
  const t = new Float32Array(BUCKETS * 8);
  codes.slice(0, BUCKETS).forEach((c, i) => {
    const p = weatherParams(dequantize(c));
    t.set([p.beta, p.alpha, p.theta, p.kappa, p.mu, p.gamma, vapour ? p.rho : 0, 0], i * 8);
  });
  return t;
}

/**
 * The bucket the GPU reads last at radius fraction f (same arithmetic as
 * prepare.wgsl): it holds growth while this is not committed yet.
 */
export function bucketAhead(f: number): number {
  const x = Math.min(BUCKETS - 1, Math.max(0, Math.min(1, f) * BUCKETS - 0.5));
  return Math.min(Math.floor(x) + 1, BUCKETS - 1);
}

/**
 * Growth rings where the weather has moved far enough since the last ring (at
 * most 4), as radius fractions. Decided bucket by bucket, so committing more of
 * the path never moves a ring already placed.
 */
export function steerRings(codes: Code[]): number[] {
  const rings: number[] = [];
  let from = dequantize(codes[0]);
  for (let i = 1; i < codes.length && rings.length < 4; i++) {
    const w = dequantize(codes[i]);
    if (dist2(w, from) > 0.8) {
      rings.push(i / BUCKETS);
      from = w;
    }
  }
  return rings;
}

/** A steered flake: the seed still picks the photograph (light, lens, rotation). */
export function steeredRecipe(seed: number, codes: Code[]): FlakeRecipe {
  const base = recipeFromSeed(seed);
  const first = dequantize(codes[0]);
  const params = weatherParams(first);
  const regimes = summary(codes);
  return {
    ...base,
    stages: [{ until: 1, params }],
    regimes: regimes.map((r) => r.regime),
    path: regimes.map((r) => r.w),
    look: { ...base.look, ringsAt: [] },
  };
}

/** The path as runs of the nearest regime (for the info line and share text). */
export function summary(codes: Code[]): { regime: string; w: WeatherPoint }[] {
  const out: { regime: string; w: WeatherPoint }[] = [];
  for (const c of codes) {
    const w = dequantize(c);
    const regime = nearestRegime(w);
    if (out.at(-1)?.regime !== regime) out.push({ regime, w });
  }
  return out.slice(0, 6);
}

/** Pads a partial path with its last point: the flake you get if steering stops now. */
export const padPath = (codes: Code[]): Code[] =>
  [...codes, ...Array(BUCKETS - codes.length).fill(codes.at(-1))].slice(0, BUCKETS);

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

export function encodePath(codes: Code[]): string {
  const bytes = padPath(codes).flatMap((c) => [c >> 8, c & 255]);
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const v = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += B64[(v >> 18) & 63] + B64[(v >> 12) & 63] + B64[(v >> 6) & 63] + B64[v & 63];
  }
  return out; // 96 bytes: a multiple of 3, so no padding
}

export function decodePath(text: string): Code[] | null {
  if (text.length !== (BUCKETS * 2 * 4) / 3) return null;
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i += 4) {
    let v = 0;
    for (let j = 0; j < 4; j++) {
      const k = B64.indexOf(text[i + j]);
      if (k < 0) return null;
      v = (v << 6) | k;
    }
    bytes.push((v >> 16) & 255, (v >> 8) & 255, v & 255);
  }
  const codes: Code[] = [];
  for (let i = 0; i < BUCKETS; i++) codes.push((bytes[i * 2] << 8) | bytes[i * 2 + 1]);
  return codes;
}

/** A random but pleasant starting point for the handle. */
export function startPoint(seed: number): WeatherPoint {
  const rand = mulberry32(seed ^ 0x5eed);
  return { t: -20 + rand() * 16, s: 0.4 + rand() * 0.5 };
}
