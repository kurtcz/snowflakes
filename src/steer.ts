// Steer the fall: the player sets the weather instead of the seed. The path is
// recorded against the crystal's radius, not time: BUCKETS points spread over
// the radius, each a quantised (temperature, supersaturation) pair. The GPU
// interpolates between them by radius and holds growth at the first point not
// yet committed, so a live, steered flake and its regrowth from the link go
// through exactly the same parameters at exactly the same radii.

import { ANCHORS, S_FULL, T_RANGE, mulberry32, recipeFromSeed, waterSaturation, type FlakeRecipe, type GrowthParams, type WeatherPoint } from './params';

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

// Steered flakes climb a ladder of shapes, from a solid plate to a fern. One
// family of parameters (Gravner & Griffeath's sectored plate) covers it: beta is
// how hard a flat facet is to grow on. A high beta keeps the plate rung's growth
// faceted, so it grows a hexagon from a seed and hexagonal plates on the tips of
// arms already grown, as real crystals do (not by filling the notches between
// the arms, which lie in the arms' vapour shadow). A lower beta lets the tips run
// ahead of the facets, first as broad arms, then as branches. The fern rung
// adds a little more vapour and a little less friction. Rungs blend in log space,
// so every point between two rungs is a shape between them.
const PLATE: GrowthParams = { rho: 0.8, beta: 2.6, alpha: 0.006, theta: 0.005, kappa: 0.05, mu: 0.015, gamma: 0.0001, sigma: 0 };
export const SHAPES = [
  { key: 'hexPlate', label: 'Hexagonal plate', at: { t: -20, s: 0.2 }, params: { ...PLATE, beta: 3.2 } },
  { key: 'sectoredPlate', label: 'Sectored plate', at: { t: -11, s: 0.45 }, params: PLATE },
  { key: 'stellarPlate', label: 'Stellar plate', at: { t: -19, s: 0.7 }, params: { ...PLATE, rho: 0.7, beta: 2.3 } },
  { key: 'branchedStar', label: 'Branched star', at: { t: -13, s: 0.55 }, params: { ...PLATE, rho: 0.7, beta: 2.0 } },
  { key: 'stellarDendrite', label: 'Stellar dendrite', at: { t: -15, s: 0.6 }, params: { ...PLATE, rho: 0.6, beta: 1.6 } },
  {
    key: 'fernDendrite',
    label: 'Fern dendrite',
    at: { t: -15, s: 0.9 },
    params: { rho: 0.65, beta: 1.3, alpha: 0.08, theta: 0.025, kappa: 0.003, mu: 0.07, gamma: 0.00005, sigma: 0 },
  },
] as const;
export type ShapeKey = (typeof SHAPES)[number]['key'];
const TOP = SHAPES.length - 1;

/**
 * The dots on the pad and the journal card: each shape where it typically
 * grows, plus the warm plate region near −2 °C, which grows plates when the air
 * is near water saturation and dendrites well above it, and the column band's
 * crystals (src/column.ts grows them, not the lattice; a capped column is a
 * path, column weather then plate weather, so it has no dot). Kept apart from
 * SHAPES, whose points also place Today's flake letters.
 */
export const DOTS: readonly { label: string; at: WeatherPoint; column?: boolean }[] = [
  ...SHAPES,
  { label: 'Hexagonal plate', at: { t: -2, s: 0.06 / S_FULL } },
  { label: 'Stellar dendrite', at: { t: -2, s: 0.16 / S_FULL } },
  { label: 'Needle', at: { t: -6, s: 0.85 }, column: true },
  { label: 'Hollow column', at: { t: -8, s: 0.7 }, column: true },
  { label: 'Solid column', at: { t: -6.5, s: 0.3 }, column: true },
];

/** The warm band where crystals grow as columns and needles (src/column.ts, not the lattice): its habit turns at −4.0 and −9.7 °C. */
export const COLUMN_BAND = [-10, -4] as const;

/**
 * How far up the ladder the weather puts a flake (0 = hexagonal plate, 5 = fern),
 * after the Nakaya diagram as Libbrecht draws it: branching rises with humidity
 * at every temperature, fastest around −15 °C, where stellar dendrites and ferns
 * grow near water saturation; towards −10 and −20 °C the same humidity gives
 * plates and stellar plates; in the column band (about −4 to −9 °C) a flake
 * stays a compact plate whatever the humidity. Near −2 °C, air far above water
 * saturation grows dendrites again, as on Nakaya's diagram.
 */
export function branchiness(w: WeatherPoint): number {
  const warm = Math.min(1, Math.max(0, (w.t + 10) / 8)); // 0 at −10 °C, 1 at −2 °C
  const dendrite = 0.35 - 0.13 * warm + 0.65 * Math.exp(-(((w.t + 15) / 3.2) ** 2));
  const columns = 1 - 0.75 * Math.exp(-(((w.t + 6.5) / 1.8) ** 2));
  // Nakaya's warm plate region near −2 °C turns dendritic too once the air is
  // well above water saturation (which sits low here, ~0.08 g/m³): 0.16 g/m³
  // grows stellar dendrites, more grows ferns; near saturation it stays a plate.
  const warmDendrite = 20 * Math.max(0, w.s - waterSaturation(w.t) - 0.05) * Math.exp(-(((w.t + 2) / 1.5) ** 2));
  return Math.min(TOP, Math.max(0, 9 * (w.s - 0.18) * dendrite * columns + warmDendrite));
}

/** Growth parameters for a point on the diagram: its place on the ladder, blended between rungs. */
function weatherParams(w: WeatherPoint): GrowthParams {
  const b = branchiness(w);
  const i = Math.min(TOP - 1, Math.floor(b));
  const f = b - i;
  const lo: GrowthParams = SHAPES[i].params;
  const hi: GrowthParams = SHAPES[i + 1].params;
  const mix = (key: keyof GrowthParams) => Math.exp(Math.log(lo[key]) * (1 - f) + Math.log(hi[key]) * f);
  return {
    rho: mix('rho'),
    beta: Math.max(1.02, mix('beta')),
    alpha: mix('alpha'),
    theta: mix('theta'),
    kappa: mix('kappa'),
    mu: mix('mu'),
    gamma: mix('gamma'),
    sigma: 0, // no noise: steered flakes regrow exactly whatever the pauses
  };
}

/** The shape the weather grows (by the rung it is nearest). */
export const shapeAt = (w: WeatherPoint): ShapeKey => SHAPES[Math.round(branchiness(w))].key;

/** A regime's name: a steered shape, or one of the random flakes' regimes. */
export const regimeLabel = (key: string): string =>
  SHAPES.find((s) => s.key === key)?.label ?? ANCHORS[key]?.label ?? key;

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
// Distance on the diagram, in the units the weather changes a flake over.
const dist2 = (a: WeatherPoint, b: WeatherPoint) => ((a.t - b.t) / 4) ** 2 + ((a.s - b.s) / 0.25) ** 2;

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
    const regime = shapeAt(w);
    if (out.at(-1)?.regime !== regime) out.push({ regime, w });
  }
  return out.slice(0, 6);
}

/** Pads a partial path with its last point: the flake you get if steering stops now. */
export const padPath = (codes: Code[]): Code[] =>
  [...codes, ...Array(BUCKETS - codes.length).fill(codes.at(-1))].slice(0, BUCKETS);

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** Bytes as unpadded base64url. */
function toB64(bytes: number[]): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const v = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += B64[(v >> 18) & 63] + B64[(v >> 12) & 63];
    if (i + 1 < bytes.length) out += B64[(v >> 6) & 63];
    if (i + 2 < bytes.length) out += B64[v & 63];
  }
  return out;
}

/** Unpadded base64url as bytes, or null. */
function fromB64(text: string): number[] | null {
  if (text.length % 4 === 1) return null;
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i += 4) {
    const chunk = text.slice(i, i + 4);
    let v = 0;
    for (let j = 0; j < 4; j++) {
      const k = j < chunk.length ? B64.indexOf(chunk[j]) : 0;
      if (k < 0) return null;
      v = (v << 6) | k;
    }
    bytes.push((v >> 16) & 255);
    if (chunk.length > 2) bytes.push((v >> 8) & 255);
    if (chunk.length > 3) bytes.push(v & 255);
  }
  return bytes;
}

// A path in a link, two forms. The full form: every point's two bytes (temperature,
// humidity), always FULL_LEN letters. The short form, used whenever it is shorter
// (so never FULL_LEN letters long: the length tells them apart): the first point's
// two bytes, then for each next point one token:
//   0x80 | (n - 1)   the point before, n more times (1–128)
//   0x7f, t, s       a jump to (t, s)
//   0–120            a small step: 11 · (dt + 5) + (ds + 5), dt and ds in −5…5
// The points left at the end repeat the last one (as a path that stopped short does).
const FULL_LEN = (BUCKETS * 2 * 4) / 3;
const STEP = 5;
const SPAN = 2 * STEP + 1;
const JUMP = 0x7f;

function encodeShort(codes: Code[]): number[] {
  let last = codes.length;
  while (last > 1 && codes[last - 1] === codes[last - 2]) last--; // the repeats at the end are implied
  const bytes = [codes[0] >> 8, codes[0] & 255];
  for (let i = 1; i < last; ) {
    let n = 0;
    while (i + n < last && n < 128 && codes[i + n] === codes[i - 1]) n++;
    if (n) {
      bytes.push(0x80 | (n - 1));
      i += n;
      continue;
    }
    const dt = (codes[i] >> 8) - (codes[i - 1] >> 8);
    const ds = (codes[i] & 255) - (codes[i - 1] & 255);
    if (Math.abs(dt) <= STEP && Math.abs(ds) <= STEP) bytes.push(SPAN * (dt + STEP) + ds + STEP);
    else bytes.push(JUMP, codes[i] >> 8, codes[i] & 255);
    i++;
  }
  return bytes;
}

function decodeShort(bytes: number[]): Code[] | null {
  if (bytes.length < 2) return null;
  const codes: Code[] = [(bytes[0] << 8) | bytes[1]];
  for (let i = 2; i < bytes.length; ) {
    const b = bytes[i++];
    const prev = codes[codes.length - 1];
    if (b & 0x80) {
      for (let n = (b & 0x7f) + 1; n > 0; n--) codes.push(prev);
    } else if (b === JUMP) {
      if (i + 2 > bytes.length) return null;
      codes.push((bytes[i] << 8) | bytes[i + 1]);
      i += 2;
    } else if (b < SPAN * SPAN) {
      const t = (prev >> 8) + Math.floor(b / SPAN) - STEP;
      const s = (prev & 255) + (b % SPAN) - STEP;
      if (t < 0 || t > 255 || s < 0 || s > 255) return null;
      codes.push((t << 8) | s);
    } else return null;
    if (codes.length > BUCKETS) return null;
  }
  return padPath(codes);
}

/** The path for a link: the short form, or the full one where that is no longer. */
export function encodePath(codes: Code[]): string {
  const full = padPath(codes);
  const short = toB64(encodeShort(full));
  return short.length < FULL_LEN ? short : toB64(full.flatMap((c) => [c >> 8, c & 255]));
}

/** A link's path, in either form, or null. */
export function decodePath(text: string): Code[] | null {
  const bytes = fromB64(text);
  if (!bytes) return null;
  if (text.length !== FULL_LEN) return decodeShort(bytes);
  const codes: Code[] = [];
  for (let i = 0; i < BUCKETS; i++) codes.push((bytes[i * 2] << 8) | bytes[i * 2 + 1]);
  return codes;
}

/** A random but pleasant starting point for the handle. */
export function startPoint(seed: number): WeatherPoint {
  const rand = mulberry32(seed ^ 0x5eed);
  return { t: -20 + rand() * 16, s: 0.4 + rand() * 0.5 };
}
