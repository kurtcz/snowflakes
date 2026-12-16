// Columns, a prototype: the crystals the 2D lattice cannot grow. Between −4 and
// −9 °C real snow grows along its c-axis into columns and needles, hollow at the
// ends when the air is humid; one that then falls into plate weather grows a
// plate on each end, a capped column.
//
// The flake here is two models, not a 3D lattice:
//  - Its outline seen from the side: a hexagonal core of inradius a and half
//    height c, from two growth rates per weather point (c-axis and a-axis,
//    their ratio after Libbrecht's growth data), integrated along the path.
//    Humid column weather hollows the ends; plate weather after a column grows
//    caps on them, the end edges taking the vapour (the Berg effect).
//  - Its plates' outline seen from above: grown on the app's 2D lattice from
//    the plate part of the path, read back, and turned into a distance field.
// The two are joined in a fragment shader that ray-marches the ice (an SDF),
// refracting the backlight through it, so it runs where WebGL2 does.

import { mulberry32, randomSeed, seedFromString, seedToString, type WeatherPoint } from './params';
import { BUCKETS, quantize, regimeLabel, shapeAt, type Code } from './steer';

export interface ColumnHost {
  /** Grows a steered flake on the lattice at n² and returns its state (attach, b, c, d per cell). */
  grow(codes: Code[], n: number): Promise<{ state: Float32Array; n: number }>;
  backend: string;
}

/** A stretch of the fall: the weather and how long the crystal spent in it. */
export interface Leg extends WeatherPoint {
  len: number;
}

const PRESETS: { key: string; label: string; legs: Leg[] }[] = [
  { key: 'needle', label: 'Needle (−5 °C, humid)', legs: [{ t: -5.5, s: 0.9, len: 1 }] },
  { key: 'column', label: 'Solid column (−7 °C, dry)', legs: [{ t: -7, s: 0.3, len: 1 }] },
  { key: 'hollow', label: 'Hollow column (−7 °C)', legs: [{ t: -7.5, s: 0.6, len: 1 }] },
  { key: 'capped', label: 'Capped column (−6 → −14 °C)', legs: [{ t: -6, s: 0.45, len: 1 }, { t: -14, s: 0.55, len: 0.8 }] },
  { key: 'capped-star', label: 'Capped with stars (−7 → −15 °C)', legs: [{ t: -7, s: 0.55, len: 1 }, { t: -15, s: 0.85, len: 0.9 }] },
  { key: 'thick', label: 'Thick plate (−11 °C, dry)', legs: [{ t: -11, s: 0.25, len: 1 }] },
  { key: 'plate', label: 'Thin plate (−15 °C)', legs: [{ t: -15, s: 0.7, len: 1 }] },
];

// ---------------------------------------------------------------- growth model

const gauss = (x: number, m: number, sd: number) => Math.exp(-(((x - m) / sd) ** 2));

/**
 * ln(c-axis rate / a-axis rate) at a weather point: columns near −6 °C, thin
 * plates near −15 °C, thick plates near −2 and −10 °C (where the habit flips).
 * Humid air sharpens the habit (needles, thin plates); dry air keeps it compact.
 */
export function habit(w: WeatherPoint): number {
  const plates = w.t > -15 ? gauss(w.t, -15, 3.4) : gauss(w.t, -15, 5);
  const base = 1.9 * gauss(w.t, -5.8, 2.1) - 2.6 * plates - 1.1 * gauss(w.t, -1.6, 1.3) + 0.15;
  return base * (0.45 + 0.85 * w.s);
}

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export interface Crystal {
  a: number; // core inradius
  c: number; // core half height
  hollow: number; // depth of the hollow at each end
  capped: boolean;
  capR: number; // cap inradius
  capT: number; // cap thickness
  plateFrom: number; // core inradius when plate weather began (-1: never)
}

const STEPS = 600;

/** The crystal after `progress` (0–1) of its fall along `legs`. */
export function growColumn(legs: Leg[], progress = 1): Crystal {
  const x: Crystal = { a: 0.01, c: 0.01, hollow: 0, capped: false, capR: 0, capT: 0, plateFrom: -1 };
  const total = legs.reduce((s, l) => s + l.len, 0);
  const until = Math.round(STEPS * progress);
  let step = 0;
  for (const leg of legs) {
    const n = Math.round((STEPS * leg.len) / total);
    const L = habit(leg);
    const g = (0.4 + leg.s) / STEPS; // more vapour, faster growth
    const vc = g * Math.exp(L / 2);
    const va = g * Math.exp(-L / 2);
    for (let i = 0; i < n && step < until; i++, step++) {
      if (x.capped || (L < 0 && x.c > 1.6 * x.a)) {
        // A tall column in plate weather: its end edges stick out into the
        // vapour and grow a thin plate each; the shaded middle barely grows.
        if (!x.capped) {
          x.capped = true;
          x.capR = x.a;
          x.capT = 0.06 * x.a;
        }
        x.capR += va * (L < 0 ? 1.6 : 0.5);
        x.capT += vc * (L < 0 ? 0.4 : 1);
        x.a += va * 0.04;
      } else {
        x.a += va;
        // Plates thicken far less than the habit ratio alone says: a real one
        // 2 mm across is 10–20 µm thick, its branches thinner still.
        x.c += vc * (L < 0 ? 0.3 : 1);
        // Fast c-axis growth in humid air outruns the middle of the end faces.
        if (L > 0.4) x.hollow = Math.min(0.85 * x.c, x.hollow + vc * 0.95 * smooth(0.4, 0.85, leg.s));
        if (L < 0 && x.plateFrom < 0) x.plateFrom = x.a;
      }
    }
  }
  return x;
}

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

/** The part of the path that grows plates, as a steered lattice path (null: none). */
function plateCodes(legs: Leg[]): Code[] | null {
  const plates = legs.filter((l) => habit(l) < 0);
  if (!plates.length) return null;
  const total = plates.reduce((s, l) => s + l.len * (0.4 + l.s), 0);
  const codes: Code[] = [];
  let at = 0;
  for (const l of plates) {
    at += (l.len * (0.4 + l.s)) / total;
    while (codes.length < Math.round(at * BUCKETS)) codes.push(quantize(l));
  }
  while (codes.length < BUCKETS) codes.push(quantize(plates[plates.length - 1]));
  return codes;
}

/** A random fall that mostly passes through the column band. */
function randomLegs(seed: number): Leg[] {
  const rand = mulberry32(seed ^ 0xc01);
  const legs: Leg[] = [{ t: -9 + rand() * 5, s: 0.25 + rand() * 0.7, len: 1 }];
  if (rand() < 0.6) legs.push({ t: -12 - rand() * 8, s: 0.3 + rand() * 0.65, len: 0.5 + rand() * 0.6 });
  return legs;
}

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

// ---------------------------------------------------------------- renderer

const VERT = `#version 300 es
in vec2 pos;
out vec2 uv;
void main() { uv = pos; gl_Position = vec4(pos, 0.0, 1.0); }`;

const FRAG = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 color;
uniform vec2 res;
uniform mat3 cam;      // camera to world
uniform float dist;    // camera distance
uniform float bound;   // bounding sphere radius
uniform vec4 core;     // a, c, hollow depth, plate texture on the core (0/1)
uniform vec4 cap;      // on, cap inradius, cap thickness, plate texture on the caps (0/1)
uniform vec4 plate;    // texture's plate inradius (final), core inradius where the plate starts, hue, time
uniform sampler2D sdf;

const float EXT = ${EXTENT.toFixed(3)};

// Hexagon of inradius r, corners on the x axis.
float hex2(vec2 p, float r) {
  const vec3 k = vec3(-0.8660254, 0.5, 0.57735);
  p = abs(p);
  p -= 2.0 * min(dot(k.xy, p), 0.0) * k.xy;
  p -= vec2(clamp(p.x, -k.z * r, k.z * r), r);
  return length(p) * sign(p.y);
}

// The lattice's plate, scaled so its hexagon has inradius plate.x.
float plate2(vec2 p) {
  float circ = plate.x / 0.8660254;
  vec2 t = p / circ / (2.0 * EXT) + 0.5;
  float d = texture(sdf, t).r * circ;
  return max(d, hex2(p, plate.x * 1.02));
}

float map(vec3 p) {
  vec2 q = p.xz;
  float y = abs(p.y);
  float a = core.x, c = core.y;
  float inCore = core.w > 0.5 ? min(hex2(q, plate.y), plate2(q)) : hex2(q, a);
  float d = max(inCore, y - c);
  // Hollow ends: a hexagonal funnel narrowing inwards from each end face.
  float hd = core.z;
  if (hd > 0.0) {
    float f = clamp((y - (c - hd)) / hd, 0.0, 1.0);
    float cav = max(hex2(q, 0.78 * a * f), c - hd - y);
    d = max(d, -cav);
  }
  if (cap.x > 0.5) {
    float half_ = 0.5 * cap.z;
    float slab = abs(y - (c + half_)) - half_;
    float inCap = cap.w > 0.5 ? min(hex2(q, a), plate2(q)) : hex2(q, cap.y);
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

// The backlight: a bright diffuser straight behind the crystal, darker off axis,
// so rays the ice bends away come back dark and draw its edges.
vec3 env(vec3 dWorld) {
  vec3 d = transpose(cam) * dWorld; // to camera space, z forward
  float f = clamp(d.z, -1.0, 1.0);
  float h = plate.z;
  vec3 tintA = 0.5 + 0.5 * cos(h + vec3(3.4, 2.3, 1.2));
  vec3 tintB = 0.5 + 0.5 * cos(h + vec3(2.9, 2.0, 1.0));
  // The view spans f ≈ 0.95–1, so the diffuser fills the frame, brightest in
  // the middle; ice that bends a ray 15° or more sees the dark room around it.
  float glow = smoothstep(0.93, 0.998, f);
  vec3 bg = mix(vec3(0.004, 0.006, 0.014), tintB * 0.22, smoothstep(0.7, 0.95, f));
  bg = mix(bg, mix(tintA, vec3(0.9), 0.25) * 0.95, glow * glow);
  bg *= 1.0 + 0.6 * d.y; // a gradient top to bottom, as on a lamp-lit stage
  return bg;
}

void main() {
  vec2 p = uv * vec2(res.x / res.y, 1.0);
  vec3 ro = cam * vec3(0.0, 0.0, -dist);
  vec3 rd = cam * normalize(vec3(p * 0.32, 1.0));
  vec3 col = env(rd);
  // Bounding sphere.
  float b = dot(ro, rd);
  float disc = b * b - dot(ro, ro) + bound * bound;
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
  // Film: gentle tone map, vignette, grain.
  col = col / (1.0 + col * 0.6);
  col *= 1.0 - 0.35 * dot(uv * 0.7, uv * 0.7);
  float n = fract(sin(dot(gl_FragCoord.xy + plate.w, vec2(12.9898, 78.233))) * 43758.5453);
  col += (n - 0.5) * 0.015;
  color = vec4(pow(max(col, 0.0), vec3(1.0 / 2.2)), 1.0);
}`;

const h = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text = '') => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text) e.textContent = text;
  return e;
};

const fmtT = (t: number) => `${String(Math.round(t)).replace('-', '−')} °C`;

export function initColumn(host: ColumnHost, query: URLSearchParams) {
  document.body.classList.add('column');
  const wrap = h('div', { id: 'column' });
  const canvas = h('canvas', { id: 'column-canvas' });
  const bar = h('div', { id: 'column-bar' });
  const status = h('div', { class: 'c-status' });
  const pick = h('select', { title: 'A weather path to grow' });
  for (const p of PRESETS) pick.append(h('option', { value: p.key }, p.label));
  pick.append(h('option', { value: 'random' }, 'Random fall'));
  const randomBtn = h('button', { title: 'Grow a random fall through the column band (N)' }, 'Random');
  const replayBtn = h('button', { title: 'Watch it grow again (R)' }, 'Replay');
  bar.append(status, pick, randomBtn, replayBtn);
  wrap.append(canvas, bar);
  document.body.append(wrap);

  const gl = canvas.getContext('webgl2', { antialias: false, alpha: false });
  if (!gl) {
    status.textContent = 'This prototype needs WebGL2.';
    return;
  }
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
  const U = (name: string) => gl.getUniformLocation(prog, name);
  const u = { res: U('res'), cam: U('cam'), dist: U('dist'), bound: U('bound'), core: U('core'), cap: U('cap'), plate: U('plate'), sdf: U('sdf') };
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const sdfData = new Float32Array(G * G).fill(1);
  const upload = () => gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, G, G, 0, gl.RED, gl.FLOAT, sdfData);
  upload();
  gl.uniform1i(u.sdf, 0);

  // The view: drag to turn it; it turns slowly on its own.
  let yaw = 0.6;
  let pitch = 0.32;
  let spin = true;
  let drag: { x: number; y: number; yaw: number; pitch: number } | null = null;
  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    drag = { x: e.clientX, y: e.clientY, yaw, pitch };
    spin = false;
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const k = 4 / Math.max(1, Math.min(canvas.clientWidth, canvas.clientHeight));
    yaw = drag.yaw - (e.clientX - drag.x) * k;
    pitch = Math.min(1.5, Math.max(-1.5, drag.pitch + (e.clientY - drag.y) * k));
  });
  const release = () => (drag = null);
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('dblclick', () => (spin = true));

  // The flake being shown.
  let legs: Leg[] = [];
  let final: Crystal = growColumn([{ t: -7, s: 0.3, len: 1 }]);
  let field: PlateField | null = null;
  let hue = 0;
  let born = 0; // when its growth animation started (ms; 0 = waiting for the lattice)
  let lastStep = -1;
  let generation = 0;
  const GROW_MS = 6000;

  const show = async (key: string, seed?: number) => {
    const gen = ++generation;
    const preset = PRESETS.find((p) => p.key === key);
    const s = seed ?? randomSeed();
    legs = preset ? preset.legs : randomLegs(s);
    hue = preset ? 0 : (mulberry32(s)() * 2 - 1) * 0.6;
    pick.value = preset ? key : 'random';
    const q = new URLSearchParams(location.search);
    q.set('column', preset ? key : seedToString(s));
    history.replaceState(null, '', `${location.pathname}?${q.toString()}`);
    final = growColumn(legs);
    // Columns from the side, plates from above, capped columns in between.
    const flat = final.capped ? final.capR / Math.max(final.c, 1e-3) : final.a / final.c;
    pitch = Math.min(1.0, Math.max(0.3, 0.12 * flat));
    field = null;
    born = 0;
    lastStep = -1;
    sdfData.fill(1);
    upload();
    const path = legs.map((l) => `${fmtT(l.t)} ${Math.round(l.s * 100)}%`).join(' → ');
    status.textContent = `${describe(final, legs)} · ${path}`;
    const codes = plateCodes(legs);
    if (codes && (final.capped || final.plateFrom >= 0)) {
      status.textContent += ' · growing its plates on the lattice…';
      const t0 = performance.now();
      const { state, n } = await host.grow(codes, 256);
      if (gen !== generation) return;
      field = plateField(state, n);
      status.textContent = `${describe(final, legs)} · ${path} · plates ${Math.round(performance.now() - t0)} ms (${host.backend})`;
    }
    born = performance.now();
  };

  const init = query.get('column') ?? '';
  const seed = seedFromString(init);
  void show(PRESETS.some((p) => p.key === init) ? init : seed !== null ? 'random' : 'capped', seed ?? undefined);

  pick.addEventListener('change', () => void show(pick.value));
  randomBtn.addEventListener('click', () => void show('random'));
  replayBtn.addEventListener('click', () => {
    if (born) {
      born = performance.now();
      lastStep = -1;
    }
  });
  window.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLSelectElement) return;
    if (e.key === 'n' || e.key === 'N') void show('random');
    if (e.key === 'r' || e.key === 'R') replayBtn.click();
  });

  const frame = (now: number) => {
    requestAnimationFrame(frame);
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const w = Math.round(canvas.clientWidth * dpr);
    const ht = Math.round(canvas.clientHeight * dpr);
    if (canvas.width !== w || canvas.height !== ht) {
      canvas.width = w;
      canvas.height = ht;
    }
    if (spin) yaw += 0.004;
    const progress = born ? Math.min(1, (now - born) / GROW_MS) : 0.02;
    const eased = 1 - (1 - progress) ** 2;
    const x = growColumn(legs, eased);

    // The plate texture: its ice up to the radius the model has reached.
    const usesCap = final.capped && field;
    const usesCore = !final.capped && final.plateFrom >= 0 && field;
    if (field && (usesCap || usesCore)) {
      const frac = usesCap ? x.capR / final.capR : x.a / final.a;
      const d = Math.min(field.rc + 1, Math.max(0, Math.ceil(frac * field.rc)));
      const step = frac >= 0.999 ? Infinity : field.firstAt[d] - 1;
      if (step !== lastStep) {
        lastStep = step;
        plateSDF(field, step, sdfData);
        upload();
      }
    }

    // Frame the finished crystal, so it grows into the view.
    const circ = Math.max(final.a, final.capped ? final.capR : 0) / 0.866;
    const halfH = final.c + (final.capped ? final.capT : 0);
    const bound = Math.hypot(circ, halfH) * 1.05;
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    // The camera matrix's columns: its right, up and forward axes in world space.
    const fwd = [-cp * sy, -sp, -cp * cy];
    const right = [cy, 0, -sy];
    const up = [right[1] * fwd[2] - right[2] * fwd[1], right[2] * fwd[0] - right[0] * fwd[2], right[0] * fwd[1] - right[1] * fwd[0]];
    gl.viewport(0, 0, w, ht);
    gl.uniform2f(u.res, w, ht);
    gl.uniformMatrix3fv(u.cam, false, [...right, ...up, ...fwd]);
    gl.uniform1f(u.dist, bound / 0.25); // the bounding sphere fills ~80% of the height
    gl.uniform1f(u.bound, bound);
    const plateTex = field ? 1 : 0;
    gl.uniform4f(u.core, x.a, x.c, x.hollow, usesCore ? plateTex : 0);
    gl.uniform4f(u.cap, x.capped ? 1 : 0, x.capR, x.capT, usesCap ? plateTex : 0);
    gl.uniform4f(u.plate, usesCap ? final.capR : final.a, Math.max(final.plateFrom, 0.01), hue, (now / 1000) % 100);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
  requestAnimationFrame(frame);
}
