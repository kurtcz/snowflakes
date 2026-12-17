// Columns: the crystals the 2D lattice cannot grow. Between −4 and −10 °C real
// snow grows along its c-axis into columns and needles, hollow at the ends when
// the air is above water saturation; one that then falls into plate weather
// grows a plate on each end, a capped column.
//
// The flake here is two models, not a 3D lattice:
//  - Its outline seen from the side: a hexagonal core of inradius a and half
//    height c, from two growth rates per weather point (c-axis and a-axis,
//    their ratio a curve fitted after Libbrecht's morphology diagram),
//    integrated along the path. Humid column weather hollows the ends; plate
//    weather after a column grows caps on them, the end edges taking the vapour
//    (the Berg effect), one cap usually ahead of the other.
//  - Its plates' outline seen from above: the lattice's own flake, read back and
//    turned into a distance field. In the main app that is the flake grown from
//    the whole path (its centre, grown in column weather, is the column's end
//    face; the rest is the cap).
// The two are joined in a fragment shader that ray-marches the ice (an SDF),
// refracting the app's own backdrop through it, so it runs where WebGL2 does.
// Used by the main app for steered paths that grow columns (src/main.ts) and by
// the morphology map for its column-band cells (src/map.ts).

import { mulberry32, waterSaturation, type WeatherPoint } from './params';
import { BUCKETS, dequantize, padPath, regimeLabel, shapeAt, type Code } from './steer';

/** A stretch of the fall: the weather and how long the crystal spent in it. */
export interface Leg extends WeatherPoint {
  len: number;
}

// ---------------------------------------------------------------- growth model

const gauss = (x: number, m: number, sd: number) => Math.exp(-(((x - m) / sd) ** 2));

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Vapour beyond water saturation, on the pad's scale: where clouds hold droplets, needles and hollow ends grow. */
const aboveWater = (w: WeatherPoint) => w.s - waterSaturation(w.t);

/**
 * ln(c-axis rate / a-axis rate) at a weather point: columns between −4 and
 * −10 °C, strongest near −6 °C; thin plates near −15 °C; thick plates near
 * −2 °C and around the two edges, where the habit flips. Fitted so it changes
 * sign at −4.0 and −9.7 °C, after the Nakaya diagram as Libbrecht draws it.
 * Air above water saturation sharpens columns into needles; drier air keeps
 * them short and solid. Humid air thins plates too. Tuned so a full-grown
 * crystal ends about 2–3:1 long in dry column weather, about 4:1 at water
 * saturation and about 9:1 at the humid needle peak (−6 °C), as real columns and needles
 * run (see `elongation` for how that ratio builds up with size).
 */
export function habit(w: WeatherPoint): number {
  const plates = w.t > -15 ? gauss(w.t, -15, 3.4) : gauss(w.t, -15, 5);
  const base = 1.9 * gauss(w.t, -6.2, 2.0) - 2.6 * plates - 2.0 * gauss(w.t, -2.4, 1.6) + 0.15;
  return base > 0 ? base * (COL_DRY + COL_WET * smooth(-0.25, 0.3, aboveWater(w))) : base * (0.45 + 0.85 * w.s);
}

/** The share of the column habit dry column weather keeps, and how much air above water saturation adds. */
const COL_DRY = 0.55, COL_WET = 0.8;
/** A column's c-axis lead starts at STUB of its habit and reaches all of it at size GROWN. */
const STUB = 0.42, GROWN = 2;
/** How much taller than wide a column must be for plate weather to cap it (a shorter one just widens). */
const CAP_FROM = 1.3;

/**
 * The share of the habit a column has reached at a size (core half height +
 * inradius). Real columns grow slimmer as they grow (their width goes about as
 * the square root of their length), so a small one is stubby and only a large
 * one reaches its weather's full ratio: here the c-axis lead starts at STUB of
 * the habit and reaches all of it at GROWN, about the size a full fall through
 * humid column weather grows.
 */
const elongation = (size: number) => STUB + (1 - STUB) * smooth(0, GROWN, size);

export interface Crystal {
  a: number; // core inradius
  c: number; // core half height
  hollow: number; // depth of the hollow at each end
  capped: boolean;
  capR: number; // the larger cap's inradius
  capT: number; // cap thickness
  plateFrom: number; // core inradius when plate weather began (-1: never)
  capAt: number; // progress (0–1) when the caps began (-1: never)
  plateAt: number; // progress (0–1) when plate weather began on an uncapped crystal (-1: never)
}

const STEPS = 960; // 20 per bucket of a steered path
/** The share of the fall before the crystal's shape counts: the seed crystal is as tall as it is wide. */
export const SETTLED = 0.05;

/** The crystal after `progress` (0–1) of its fall along `legs`. */
export function growColumn(legs: Leg[], progress = 1): Crystal {
  const x: Crystal = { a: 0.01, c: 0.01, hollow: 0, capped: false, capR: 0, capT: 0, plateFrom: -1, capAt: -1, plateAt: -1 };
  const total = legs.reduce((s, l) => s + l.len, 0);
  const until = Math.round(STEPS * Math.min(1, Math.max(0, progress)));
  let step = 0;
  let along = 0;
  for (const leg of legs) {
    along += leg.len;
    const end = Math.round((STEPS * along) / total);
    const L0 = habit(leg);
    const g = (0.4 + leg.s) / STEPS; // more vapour, faster growth
    const hollowing = smooth(-0.1, 0.2, aboveWater(leg));
    for (; step < end && step < until; step++) {
      // Column weather lengthens a crystal more the larger it is; plate weather as it says.
      const L = L0 > 0 ? L0 * elongation(x.c + x.a) : L0;
      const vc = g * Math.exp(L / 2);
      const va = g * Math.exp(-L / 2);
      if (x.capped || (L < 0 && x.c > CAP_FROM * x.a)) {
        // A tall column in plate weather: its end edges stick out into the
        // vapour and grow a thin plate each; the shaded middle barely grows.
        if (!x.capped) {
          x.capped = true;
          x.capR = x.a;
          x.capT = 0.06 * x.a;
          x.capAt = step / STEPS;
        }
        x.capR += va * (L < 0 ? 1.6 : 0.5);
        x.capT += vc * (L < 0 ? 0.4 : 1);
        x.a += va * 0.04;
      } else {
        x.a += va;
        // Plates thicken far less than the habit ratio alone says: a real one
        // 2 mm across is 10–20 µm thick, its branches thinner still.
        x.c += vc * (L < 0 ? 0.3 : 1);
        // Fast c-axis growth in air above water saturation outruns the middle of the end faces.
        if (L > 0.4) x.hollow = Math.min(0.85 * x.c, x.hollow + vc * 0.95 * hollowing);
        // End faces textured by the lattice only where a column met plate
        // weather: a plate that later thickened into a column keeps a plain
        // hexagonal section (its arms would make a star-shaped prism).
        if (L < 0 && x.plateFrom < 0 && step >= SETTLED * STEPS && x.c > 0.8 * x.a) {
          x.plateFrom = x.a;
          x.plateAt = step / STEPS;
        }
      }
    }
  }
  return x;
}

/** Whether a crystal is drawn as a column (or capped column) rather than as the lattice's plate. */
export const columnar = (x: Crystal) => x.capped || x.c > 0.8 * x.a;

/** The name a field guide would give it. */
export function describe(x: Crystal, legs: Leg[]): string {
  if (x.capped) return x.capR > 3 * x.a ? 'Capped column' : 'Capped column (small caps)';
  const ratio = x.c / x.a;
  if (ratio > 4.5) return 'Needle';
  if (ratio > 1.4) return x.hollow > 0.3 * x.c ? 'Hollow column' : 'Solid column';
  if (ratio > 0.8) return 'Short column';
  if (ratio > 0.18) return 'Thick plate';
  const last = legs[legs.length - 1];
  return regimeLabel(shapeAt(last));
}

/**
 * The column a constant weather grows (a morphology-map cell), or null where
 * it grows a plate. Constant weather never caps a column or spreads a plate on
 * one, so the crystal needs nothing from the lattice.
 */
export function constantColumn(code: Code): Crystal | null {
  const x = growColumn([{ ...dequantize(code), len: 1 }]);
  return columnar(x) ? x : null;
}

/** A steered path as legs, one bucket each: the first `size` buckets (a landing), else all, the rest of a live path held at its last point. */
export const legsFromCodes = (codes: Code[], size?: number): Leg[] =>
  padPath(codes)
    .slice(0, size && size < BUCKETS ? size : BUCKETS)
    .map((c) => ({ ...dequantize(c), len: 1 }));

// ---------------------------------------------------------------- plate field

const G = 256; // distance-field texture side
const EXTENT = 1.15; // texture half-width, in plate circumradii

/** The lattice's plate, resampled to a square grid: each pixel's attach step (Infinity: no ice). */
interface PlateField {
  attach: Float32Array;
  /** firstAt[d]: the first step a cell at hex radius ≥ d attached. */
  firstAt: Float32Array;
  rc: number; // plate circumradius, cells
}

function plateField(st: Float32Array, n: number): PlateField {
  const c = n >> 1;
  const hexDist = (q: number, r: number) => Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r));
  let rc = 1;
  const ringMin = new Float32Array(n).fill(Infinity);
  for (let r = 0; r < n; r++)
    for (let q = 0; q < n; q++) {
      const a = st[(r * n + q) * 4];
      if (a <= 0) continue;
      const d = hexDist(q - c, r - c);
      rc = Math.max(rc, d);
      ringMin[d] = Math.min(ringMin[d], a);
    }
  const firstAt = new Float32Array(rc + 2).fill(Infinity);
  for (let d = rc; d >= 0; d--) firstAt[d] = Math.min(firstAt[d + 1], ringMin[d]);
  const attach = new Float32Array(G * G).fill(Infinity);
  const k = (2 * EXTENT * rc) / G;
  for (let j = 0; j < G; j++)
    for (let i = 0; i < G; i++) {
      const x = (i + 0.5 - G / 2) * k;
      const y = (j + 0.5 - G / 2) * k;
      // Cartesian -> axial (x = q + r/2, y = r·√3/2), rounded in cube coordinates.
      const rf = (y * 2) / Math.sqrt(3);
      const qf = x - rf / 2;
      const sf = -qf - rf;
      let q = Math.round(qf), r = Math.round(rf);
      const s = Math.round(sf);
      const dq = Math.abs(q - qf), dr = Math.abs(r - rf), ds = Math.abs(s - sf);
      if (dq > dr && dq > ds) q = -r - s;
      else if (dr > ds) r = -q - s;
      const qq = q + c, rr = r + c;
      if (qq < 0 || rr < 0 || qq >= n || rr >= n) continue;
      const a = st[(rr * n + qq) * 4];
      if (a > 0) attach[j * G + i] = a;
    }
  return { attach, firstAt, rc };
}

// Felzenszwalb & Huttenlocher's exact squared distance transform.
function edt(grid: Float32Array) {
  const f = new Float32Array(G), d = new Float32Array(G), v = new Int32Array(G), z = new Float32Array(G + 1);
  const pass = (get: (i: number) => number, set: (i: number, x: number) => void) => {
    for (let i = 0; i < G; i++) f[i] = get(i);
    let k = 0;
    v[0] = 0;
    z[0] = -Infinity;
    z[1] = Infinity;
    for (let q = 1; q < G; q++) {
      let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (s <= z[k]) {
        k--;
        s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      }
      k++;
      v[k] = q;
      z[k] = s;
      z[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < G; q++) {
      while (z[k + 1] < q) k++;
      d[q] = (q - v[k]) ** 2 + f[v[k]];
    }
    for (let i = 0; i < G; i++) set(i, d[i]);
  };
  for (let x = 0; x < G; x++) pass((i) => grid[i * G + x], (i, val) => (grid[i * G + x] = val));
  for (let y = 0; y < G; y++) pass((i) => grid[y * G + i], (i, val) => (grid[y * G + i] = val));
}

const BIG = 1e10;
/** Signed distance (in plate circumradii, negative inside) to the ice that attached by `step`. */
function plateSDF(p: PlateField, step: number, out: Float32Array) {
  const inside = new Float32Array(G * G);
  const outside = new Float32Array(G * G);
  let any = false;
  for (let i = 0; i < G * G; i++) {
    const ice = p.attach[i] <= step && p.attach[i] < Infinity; // Infinity: no ice, even at step Infinity
    any ||= ice;
    outside[i] = ice ? 0 : BIG;
    inside[i] = ice ? BIG : 0;
  }
  if (!any) return out.fill(1);
  edt(outside);
  edt(inside);
  const px = (2 * EXTENT) / G;
  for (let i = 0; i < G * G; i++)
    out[i] = (outside[i] > 0 ? Math.sqrt(outside[i]) - 0.5 : 0.5 - Math.sqrt(inside[i])) * px;
  // A light blur rounds the lattice's single-cell twigs, which ray-march as noise.
  blur(out, inside, 2);
  return out;
}

/** Separable box blur of radius r, in place (tmp: scratch of the same size). */
function blur(a: Float32Array, tmp: Float32Array, r: number) {
  const w = 1 / (2 * r + 1);
  for (let y = 0; y < G; y++)
    for (let x = 0; x < G; x++) {
      let sum = 0;
      for (let k = -r; k <= r; k++) sum += a[y * G + Math.min(G - 1, Math.max(0, x + k))];
      tmp[y * G + x] = sum * w;
    }
  for (let y = 0; y < G; y++)
    for (let x = 0; x < G; x++) {
      let sum = 0;
      for (let k = -r; k <= r; k++) sum += tmp[Math.min(G - 1, Math.max(0, y + k)) * G + x];
      a[y * G + x] = sum * w;
    }
}


/** The hex radius (cells) the lattice had reached by `step` (Infinity: all of it). */
function reachedAt(p: PlateField, step: number): number {
  if (!Number.isFinite(step)) return p.rc;
  let d = 0;
  while (d + 1 <= p.rc && p.firstAt[d + 1] <= step) d++;
  return Math.max(1, d);
}

// ---------------------------------------------------------------- renderer

const VERT = `#version 300 es
in vec2 pos;
void main() { gl_Position = vec4(pos, 0.0, 1.0); }`;

// The backdrop is the app's own (shade.glsl's background(), in every light), so
// a column sits in the same picture a plate would. Straight-through rays see the
// backdrop behind them; rays the ice bends far off axis see the room around it,
// which each light makes different: dark in the photograph, a bright ring in
// dark field, the ring's colour in Rheinberg, grey under the frosted pane, sun
// on one side under the glacier sky. The film after it is post.glsl's.
const FRAG = `#version 300 es
precision highp float;
out vec4 color;
uniform vec2 res;
uniform mat3 cam;      // camera to world
uniform float dist;    // camera distance
uniform float bound;   // the framed crystal's bounding radius (the scale of everything)
uniform float reach;   // the crystal as grown so far: the sphere the rays march in
uniform vec4 core;     // a, c, hollow depth, plate texture on the core (0/1)
uniform vec4 cap;      // on, cap inradius, cap thickness, plate texture on the caps (0/1)
uniform vec4 pmap;     // the plate's outer and inner inradius (world), the same two on the lattice (cells)
uniform vec4 look;     // hue, seed, bokeh, light
uniform vec4 film;     // time, fade, grain, the texture's lattice circumradius (cells)
uniform vec4 frame;    // centre (screen units), zoom, the smaller cap's scale
uniform sampler2D sdf;

const float EXT = ${EXTENT.toFixed(3)};
#define HUE look.x
#define SEED look.y
#define BOKEH look.z

int lightMode() { return int(look.w + 0.5); }

vec3 hueRot(vec3 c, float a) {
  vec3 k = vec3(0.57735);
  float ca = cos(a);
  return c * ca + cross(k, c) * sin(a) + k * dot(k, c) * (1.0 - ca);
}
float hash1(float x) { return fract(sin(x * 12.9898 + SEED * 0.0137) * 43758.5453); }
float hash2(vec2 c) { return fract(sin(dot(c, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash2(i), hash2(i + vec2(1.0, 0.0)), u.x), mix(hash2(i + vec2(0.0, 1.0)), hash2(i + vec2(1.0, 1.0)), u.x), u.y);
}
vec3 bokeh(vec2 q) {
  vec3 c = vec3(0.0);
  for (int i = 0; i < 12; i++) {
    float fi = float(i);
    vec2 centre = vec2(hash1(fi * 3.1) * 3.6 - 1.8, hash1(fi * 5.7 + 1.0) * 2.4 - 1.2);
    float rad = 0.06 + 0.16 * hash1(fi * 7.3 + 2.0);
    float d = length(q - centre) / rad;
    float disc = 1.0 - smoothstep(0.88, 1.0, d);
    float rim = smoothstep(0.6, 0.97, d) * disc;
    vec3 tint = mix(vec3(0.35, 0.6, 1.0), vec3(1.0, 0.75, 0.45), hash1(fi * 11.1 + 3.0));
    float lum = 0.02 + 0.05 * hash1(fi * 13.7 + 4.0);
    c += tint * lum * (disc * 0.7 + rim * 0.6);
  }
  return c;
}
vec3 glacierSkyD(vec2 q) {
  float t = clamp(0.5 + 0.2 * (q.x + q.y), 0.0, 1.0);
  return mix(hueRot(vec3(0.25, 0.44, 0.54), HUE * 0.08), hueRot(vec3(0.64, 0.83, 0.89), HUE * 0.08), t);
}
vec3 toScene(vec3 d) {
  vec3 t = pow(clamp(d, vec3(0.0), vec3(0.97)), vec3(1.1));
  return t / (1.0 - 0.6 * t);
}
vec3 stopColour() { return hueRot(vec3(0.02, 0.08, 0.26), HUE * 0.5); }
vec3 ringColour() { return hueRot(vec3(1.0, 0.58, 0.16), HUE * 0.5); }

vec3 backdrop(vec2 q) {
  int mode = lightMode();
  if (mode == 4) return toScene(glacierSkyD(q));
  if (mode == 1) return vec3(0.0015, 0.002, 0.004) + bokeh(q) * BOKEH * 0.12;
  if (mode == 2) return stopColour() * (0.35 + 0.65 * exp(-dot(q, q) * 0.4)) + bokeh(q) * BOKEH * 0.25;
  if (mode == 3) {
    float frost = 0.6 * noise(q * 9.0) + 0.3 * noise(q * 23.0 + 5.0) + 0.1 * noise(q * 61.0 + 9.0);
    vec2 g = q - vec2(-0.3, 0.35);
    return vec3(0.78, 0.82, 0.87) * (0.75 + 0.45 * exp(-dot(g, g) * 0.45)) * (0.9 + 0.2 * frost);
  }
  vec2 a = q - vec2(-0.18, 0.22);
  vec2 b = q - vec2(0.95, -0.85);
  vec2 d = q - vec2(-1.0, -0.7);
  vec3 c = vec3(0.004, 0.010, 0.025);
  c += vec3(0.06, 0.20, 0.42) * exp(-dot(a, a) * 1.1);
  c += vec3(0.55, 0.26, 0.08) * exp(-dot(b, b) * 1.6) * 0.55;
  c += vec3(0.05, 0.32, 0.30) * exp(-dot(d, d) * 2.0) * 0.45;
  c += bokeh(q) * BOKEH;
  return max(hueRot(c, HUE), vec3(0.0));
}

// The light from world direction d.
vec3 env(vec3 dWorld) {
  vec3 d = transpose(cam) * dWorld; // camera space, z forward
  int mode = lightMode();
  float k = 0.32 * frame.z;
  vec3 bg = vec3(0.0);
  float o = 1.0;
  if (d.z > 0.05) {
    vec2 tau = d.xy / d.z;
    o = smoothstep(0.42, 0.8, length(tau));
    bg = backdrop(tau / k);
  }
  vec3 room;
  if (mode == 1) room = vec3(0.80, 0.88, 1.0) * 0.8;
  else if (mode == 2) room = ringColour() * 0.85;
  else if (mode == 3) room = vec3(0.33, 0.43, 0.57) * 0.75;
  else if (mode == 4) {
    float sun = smoothstep(-0.2, 0.8, dot(normalize(d.xy + 1e-5), normalize(vec2(-0.5, 0.87))));
    room = mix(toScene(glacierSkyD(vec2(-1.0))) * 0.45, vec3(1.05), sun);
  } else room = hueRot(vec3(0.09, 0.15, 0.26), HUE);
  // A key light up on the left, in front: glints on the faces turned to it.
  room += vec3(1.0) * pow(max(dot(d, normalize(vec3(-0.45, 0.55, -0.7))), 0.0), 60.0) * 2.5;
  return mix(bg, room, o);
}

// Hexagon of inradius r, corners on the x axis.
float hex2(vec2 p, float r) {
  const vec3 k = vec3(-0.8660254, 0.5, 0.57735);
  p = abs(p);
  p -= 2.0 * min(dot(k.xy, p), 0.0) * k.xy;
  p -= vec2(clamp(p.x, -k.z * r, k.z * r), r);
  return length(p) * sign(p.y);
}
// The inradius of the hexagon through p.
float hexIn(vec2 p) {
  p = abs(p);
  return max(p.y, 0.8660254 * p.x + 0.5 * p.y);
}

// The lattice's plate, laid on the crystal: its ring at the inner inradius
// meets the column's end face, its edge the outer one (a uniform scale when the
// lattice has no inner ring, as in the prototype).
float plate2(vec2 q) {
  float Wo = pmap.x, Wi = pmap.y, To = pmap.z, Ti = pmap.w;
  float h = max(hexIn(q), 1e-6);
  float c, rad;
  if (Ti <= 0.0 || Wi <= 0.0) {
    rad = To / max(Wo, 1e-6);
    c = h * rad;
  } else if (h < Wi) {
    rad = Ti / Wi;
    c = h * rad;
  } else {
    rad = (To - Ti) / max(Wo - Wi, 1e-6);
    c = Ti + (h - Wi) * rad;
  }
  float s = c / h; // cells per world unit, across
  float rc = film.w;
  vec2 t = q * s / (rc * 2.0 * EXT) + 0.5;
  float d = texture(sdf, t).r * rc / max(max(s, rad), 1e-6);
  return max(d, hex2(q, Wo * 1.02));
}

float map(vec3 p) {
  vec2 q = p.xz;
  float y = abs(p.y);
  float a = core.x, c = core.y;
  float inCore = core.w > 0.5 ? min(hex2(q, pmap.y), plate2(q)) : hex2(q, a);
  float d = max(inCore, y - c);
  // Hollow ends: a hexagonal funnel narrowing inwards from each end face.
  float hd = core.z;
  if (hd > 0.0) {
    float f = clamp((y - (c - hd)) / hd, 0.0, 1.0);
    float cav = max(hex2(q, 0.78 * a * f), c - hd - y);
    d = max(d, -cav);
  }
  if (cap.x > 0.5) {
    // One cap usually runs ahead of the other: the smaller one is the same plate, scaled.
    float sc = p.y >= 0.0 ? 1.0 : frame.w;
    float half_ = 0.5 * cap.z;
    float slab = abs(y - (c + half_)) - half_;
    float inCap = cap.w > 0.5 ? min(hex2(q, a), plate2(q / sc) * sc) : hex2(q, cap.y * sc);
    d = min(d, max(inCap, slab));
  }
  return d;
}

vec3 normalAt(vec3 p) {
  const vec2 e = vec2(1.0, -1.0) * 0.0007;
  float s = bound;
  return normalize(e.xyy * map(p + e.xyy * s) + e.yyx * map(p + e.yyx * s) + e.yxy * map(p + e.yxy * s) + e.xxx * map(p + e.xxx * s));
}

// Marches from ro along rd until the surface; sgn = 1 outside the ice, -1 inside.
bool march(vec3 ro, vec3 rd, float sgn, float tmax, out float t) {
  t = 0.0;
  float eps = 0.0006 * bound;
  for (int i = 0; i < 96; i++) {
    float d = sgn * map(ro + rd * t);
    if (d < eps) return true;
    t += max(d * 0.8, eps);
    if (t > tmax) return false;
  }
  return false;
}

void main() {
  float minRes = min(res.x, res.y);
  vec2 sq = (gl_FragCoord.xy - 0.5 * res) / (0.5 * minRes);
  vec2 q = sq - frame.xy;
  vec3 ro = cam * vec3(0.0, 0.0, -dist);
  vec3 rd = cam * normalize(vec3(q * 0.32 * frame.z, 1.0));
  vec3 col = backdrop(q);
  // Bounding sphere.
  float b = dot(ro, rd);
  float disc = b * b - dot(ro, ro) + reach * reach;
  if (disc > 0.0) {
    float t0 = max(0.0, -b - sqrt(disc));
    float t1 = -b + sqrt(disc);
    vec3 o = ro + rd * t0;
    vec3 dir = rd;
    vec3 acc = vec3(0.0);
    vec3 thru = vec3(1.0);
    float inside = 1.0; // 1 outside the ice, -1 inside
    bool hitAny = false;
    float span = t1 - t0;
    for (int bounce = 0; bounce < 5; bounce++) {
      float t;
      if (!march(o, dir, inside, span * 1.5, t)) break;
      hitAny = true;
      vec3 hp = o + dir * t;
      vec3 n = normalAt(hp) * inside; // facing the ray's side
      if (inside < 0.0) thru *= exp(-t / bound * vec3(0.35, 0.18, 0.08)); // a little blue in thick ice
      float eta = inside > 0.0 ? 1.0 / 1.31 : 1.31;
      float cosi = clamp(-dot(dir, n), 0.0, 1.0);
      float F = 0.02 + 0.98 * pow(1.0 - cosi, 5.0);
      vec3 rf = refract(dir, n, eta);
      vec3 rl = reflect(dir, n);
      if (dot(rf, rf) < 0.5) { // total internal reflection
        dir = rl;
        o = hp + n * 0.002 * bound;
        continue;
      }
      acc += thru * F * env(rl);
      thru *= 1.0 - F;
      dir = rf;
      inside = -inside;
      o = hp - n * 0.002 * bound;
    }
    if (hitAny) col = acc + thru * env(dir);
  }
  // The app's film (post.glsl): vignette, fade, grain, tone map.
  col *= 1.0 - 0.35 * smoothstep(0.7, 1.9, length(sq));
  col *= film.y;
  float g = hash2(gl_FragCoord.xy + film.x) - 0.5;
  col += g * film.z * (0.4 + sqrt(max(dot(col, vec3(0.333)), 0.0)));
  col = col / (1.0 + col * 0.6);
  color = vec4(pow(max(col, vec3(0.0)), vec3(1.0 / 1.1)), 1.0);
}`;

/** What one picture of the column shows. */
export interface ColumnFrame {
  /** How far along its legs the crystal has grown, 0–1. */
  progress: number;
  /** The lattice step its plates show (Infinity: all of it); absent: as far as the model's caps have grown. */
  step?: number;
  hue: number;
  seed: number;
  bokeh: number;
  /** Lighting mode (src/light.ts). */
  light: number;
  /** Seconds, for the grain. */
  time: number;
  fade: number;
  /** Where the crystal sits, in screen units (half the short side), y up. */
  centre?: [number, number];
  /** Below 1: magnified. */
  zoom?: number;
  /** The turn about its axis (radians); absent: the view's own, turning slowly. */
  yaw?: number;
}

const GLACIER = 4;
/** Bump when the column's look changes (shader, lighting, framing, proportions): the map regrows its column tiles. */
export const COLUMN_LOOK = 3;
const boundOf = (f: Crystal) => Math.hypot(Math.max(f.a, f.capped ? f.capR : 0) / 0.866, f.c + (f.capped ? f.capT : 0)) * 1.05;
/** Columns from the side, plates from above, capped columns in between (framed for the final crystal, tipped further while it is still a plate). */
const pitchOf = (f: Crystal) => Math.min(1.0, Math.max(0.3, 0.12 * (f.capped ? f.capR / Math.max(f.c, 1e-3) : f.a / f.c)));
/**
 * The view of a crystal still growing from a plate into a column: from above
 * while it is thin, tipping to the side as it thickens, evenly in the log of
 * its proportions (a thin plate doubles its thickness fast) so the camera turns
 * over the whole thickening, not at its start. 0 for a capped one.
 */
const tiltOf = (x: Crystal) =>
  x.capped ? 0 : 1.0 - 0.7 * smooth(Math.log(0.08), Math.log(0.9), Math.log(Math.max(1e-3, x.c / x.a)));

/** A column crystal drawn on its own WebGL2 canvas (whatever the lattice runs on), and off screen for pictures. */
export class ColumnView {
  legs: Leg[] = [{ t: -7, s: 0.3, len: 1 }];
  final: Crystal = growColumn(this.legs);
  /** The lattice radius (cells) at a progress along the legs, where the main app's lattice grows the whole path. */
  cellsAt: ((progress: number) => number) | null = null;
  yaw = 0.6;
  pitch = 0.32;
  spin = true;
  private capScale = 1;
  private bound = 1;
  private targetBound = 1;
  private targetPitch = 0.32;
  /** The plate-to-column tilt shown on screen, eased (NaN: not yet shown). */
  private tilt = NaN;
  /** Its easing this frame (0: off screen pictures, which take the crystal's own). */
  private tiltK = 0;
  private lastTurn = 0;
  private field: PlateField | null = null;
  private sdfStep = NaN;
  private readonly sdfData = new Float32Array(G * G).fill(1);
  private readonly tex: WebGLTexture;
  private readonly u: Record<string, WebGLUniformLocation | null>;

  private constructor(
    readonly canvas: HTMLCanvasElement,
    private readonly gl: WebGL2RenderingContext,
  ) {
    const shader = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
      return s;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, shader(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) ?? 'link');
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'pos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    this.u = Object.fromEntries(
      ['res', 'cam', 'dist', 'bound', 'reach', 'core', 'cap', 'pmap', 'look', 'film', 'frame', 'sdf'].map((k) => [k, gl.getUniformLocation(prog, k)]),
    );
    this.tex = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.upload();
    gl.uniform1i(this.u.sdf, 0);
  }

  /** A view on the canvas, or null where WebGL2 is missing or the shader fails. */
  static create(canvas: HTMLCanvasElement): ColumnView | null {
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, depth: false });
    if (!gl) return null;
    try {
      return new ColumnView(canvas, gl);
    } catch (err) {
      console.warn('Columns: no renderer', err);
      return null;
    }
  }

  private upload() {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, G, G, 0, gl.RED, gl.FLOAT, this.sdfData);
  }

  /**
   * The crystal to show. A new flake (`fresh`) takes its turn and its smaller
   * cap from the seed and is framed at once; a live path changing under the
   * player eases to its new framing.
   */
  setLegs(legs: Leg[], seed: number, fresh = true) {
    this.legs = legs;
    this.final = growColumn(legs);
    this.targetBound = boundOf(this.final);
    this.targetPitch = pitchOf(this.final);
    if (fresh) {
      const rand = mulberry32(seed ^ 0xca95);
      this.yaw = rand() * Math.PI * 2;
      this.capScale = 0.6 + 0.4 * rand();
      this.bound = this.targetBound;
      this.pitch = this.targetPitch;
      this.tilt = NaN;
      this.spin = true;
    }
  }

  /** The lattice's flake for the plates (attach, b, c, d per cell at n²), or null for none yet. */
  setLattice(state: Float32Array | null, n: number) {
    this.field = state ? plateField(state, n) : null;
    this.sdfStep = NaN;
    if (!state) {
      this.sdfData.fill(1);
      this.upload();
    }
  }

  /** The largest picture side it can render. */
  get maxSize(): number {
    const gl = this.gl;
    return Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE) as number, ...(gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array));
  }

  /** Whether the crystal at `progress` shows any of the lattice's plates yet. */
  platesAt(progress: number): boolean {
    if (!this.usesLattice) return false;
    const at = this.final.capped ? this.final.capAt : this.final.plateAt;
    return at >= 0 && progress >= at;
  }

  /** Whether the crystal's plates come from the lattice (so it needs reading back). */
  get usesLattice(): boolean {
    return this.final.capped || this.final.plateFrom >= 0;
  }

  private sdfFor(step: number) {
    if (!this.field || step === this.sdfStep) return;
    plateSDF(this.field, step, this.sdfData);
    this.upload();
    this.sdfStep = step;
  }

  /** Sets the uniforms for a picture w × h px. */
  private setup(f: ColumnFrame, w: number, h: number) {
    const { gl, u } = this;
    const x = growColumn(this.legs, f.progress);
    const fin = this.final;
    const field = this.field;
    const texCap = !!field && fin.capped && x.capped;
    const texCore = !!field && !fin.capped && fin.plateFrom >= 0 && x.plateFrom >= 0;
    let pmap = [0, 0, 0, 0];
    if (field && (texCap || texCore)) {
      let step = f.step;
      if (step === undefined) {
        const frac = texCap ? x.capR / fin.capR : x.a / fin.a;
        const d = Math.min(field.rc + 1, Math.max(0, Math.ceil(frac * field.rc)));
        step = frac >= 0.999 ? Infinity : field.firstAt[d] - 1;
      }
      this.sdfFor(step);
      const To = reachedAt(field, step) * 0.866;
      const at = texCap ? fin.capAt : fin.plateAt;
      const Ti = this.cellsAt && at >= 0 ? Math.min(0.9 * To, this.cellsAt(at) * 0.866) : 0;
      pmap = [texCap ? x.capR : x.a, texCap ? x.a : x.plateFrom, To, Ti];
    }
    const yaw = f.yaw ?? this.yaw;
    // A crystal that is still a plate (one that thickens into a column later)
    // is seen from above, the camera tipping to the side as it thickens; on
    // screen the tip eases, so a jump along the timeline turns rather than cuts.
    const tilt = tiltOf(x);
    if (this.tiltK > 0) this.tilt = Number.isNaN(this.tilt) ? tilt : this.tilt + (tilt - this.tilt) * this.tiltK;
    const pitch = Math.max(this.pitch, this.tiltK > 0 ? this.tilt : tilt);
    const bound = this.bound;
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    // The camera matrix's columns: its right, up and forward axes in world space.
    const fwd = [-cp * sy, -sp, -cp * cy];
    const right = [cy, 0, -sy];
    const up = [right[1] * fwd[2] - right[2] * fwd[1], right[2] * fwd[0] - right[0] * fwd[2], right[0] * fwd[1] - right[1] * fwd[0]];
    gl.uniform2f(u.res, w, h);
    gl.uniformMatrix3fv(u.cam, false, [...right, ...up, ...fwd]);
    gl.uniform1f(u.dist, bound / 0.25); // the bounding sphere fills ~80% of the short side
    gl.uniform1f(u.bound, bound);
    gl.uniform1f(u.reach, Math.min(bound, boundOf(x) * 1.03 * (x.capped ? Math.max(1, 1 / this.capScale) : 1)));
    gl.uniform4f(u.core, x.a, x.c, x.hollow, texCore ? 1 : 0);
    gl.uniform4f(u.cap, x.capped ? 1 : 0, x.capR, x.capT, texCap ? 1 : 0);
    gl.uniform4f(u.pmap, pmap[0], pmap[1], pmap[2], pmap[3]);
    gl.uniform4f(u.look, f.hue, f.seed % 65536, f.bokeh, f.light);
    gl.uniform4f(u.film, f.time, f.fade, f.light === GLACIER ? 0.003 : 0.012, field?.rc ?? 1);
    gl.uniform4f(u.frame, f.centre?.[0] ?? 0, f.centre?.[1] ?? 0, f.zoom ?? 1, this.capScale);
  }

  /**
   * Draws on its canvas, sized to the page within `budget` pixels (a ray-march
   * is dear: while the lattice grows under it, it takes less), turning slowly,
   * easing to a new framing.
   */
  draw(f: ColumnFrame, now = performance.now(), budget = 1.5e6) {
    const { gl, canvas } = this;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    let w = Math.max(1, Math.round(canvas.clientWidth * dpr));
    let h = Math.max(1, Math.round(canvas.clientHeight * dpr));
    const over = Math.sqrt((w * h) / budget);
    if (over > 1) {
      w = Math.max(1, Math.round(w / over));
      h = Math.max(1, Math.round(h / over));
    }
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const dt = this.lastTurn ? Math.min(0.1, Math.max(0, (now - this.lastTurn) / 1000)) : 0;
    this.lastTurn = now;
    if (this.spin) this.yaw += dt * 0.25;
    const k = Math.min(1, dt * 3);
    this.bound += (this.targetBound - this.bound) * k;
    this.pitch += (this.targetPitch - this.pitch) * k;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    this.tiltK = k;
    this.setup(f, w, h);
    this.tiltK = 0;
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** Renders w × h px off screen, in tiles (a long ray-march in one go can trip the GPU's watchdog); top-down RGBA rows. */
  pixels(f: ColumnFrame, w: number, h: number): Uint8ClampedArray<ArrayBuffer> {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE1);
    const target = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, target);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h);
    gl.activeTexture(gl.TEXTURE0);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0);
    gl.viewport(0, 0, w, h);
    this.setup(f, w, h);
    const TILE = 512;
    gl.enable(gl.SCISSOR_TEST);
    for (let y = 0; y < h; y += TILE)
      for (let x = 0; x < w; x += TILE) {
        gl.scissor(x, y, TILE, TILE);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.flush();
      }
    gl.disable(gl.SCISSOR_TEST);
    const raw = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, raw);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(fb);
    gl.deleteTexture(target);
    const out = new Uint8ClampedArray(w * h * 4);
    const row = w * 4;
    for (let y = 0; y < h; y++) out.set(raw.subarray((h - 1 - y) * row, (h - y) * row), y * row);
    return out;
  }

}
