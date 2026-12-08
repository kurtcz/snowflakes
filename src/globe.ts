// Snow globe, a prototype (idea 7): a glass globe full of real flakes. Every
// flake in it was grown on the lattice from its own seed, so from its own short
// weather path, and lit in dark field; none is a copied sprite. Grab the globe
// and shake it (or tilt and shake the phone) and they swirl, flutter and settle
// on the snow at the bottom. Click a flake to look at it closer and open it in
// the demo, where its link regrows it exactly.
//
// Flakes grow one after another on the app's one lattice, as the map's cells do,
// not in one batched dispatch: at 256² each takes a fraction of a second, and
// the globe fills with snow as they arrive. The scene is drawn with a 2D canvas:
// each flake is a picture of its crystal, turned and foreshortened as a thin disc.

import { describeStage, mulberry32, randomSeed, recipeFromSeed, seedFromString, seedToString } from './params';

export interface GlobeHost {
  /** Grows the flake for `seed` off screen at n², lit in dark field; a square picture, `px` wide. */
  grow(seed: number, n: number, px: number): Promise<ImageBitmap>;
  /** The demo's address for the flake grown from `seed` at n². */
  link(seed: number, n: number): string;
  save(blob: Blob, name: string): Promise<void>;
  backend: string;
}

type V3 = [number, number, number];

const COUNT = 48; // flakes in a globe
const TILE_N = 256; // lattice per flake: the demo's smallest, so a link regrows it exactly
const SPRITE_PX = 160;
const SNOW_EDGE = -0.62; // where the snow meets the glass, as a height in globe radii
const SNOW_PEAK = 0.17; // how much higher the heap is in the middle
const SNOW_RIM = Math.sqrt(1 - SNOW_EDGE * SNOW_EDGE);
const R_IN = 0.97; // the inside of the glass
const CAM = 3.4; // camera distance, in globe radii
const PITCH = 0.42; // rad: the camera looks down onto the snow, so flat-lying flakes show their faces
const DRAG = 3.2; // 1/s: how fast a flake takes up the water's motion
const FALL = 0.075; // globe radii per second: a flat plate settling through the water
const SWIRL_DECAY = 3.2; // s
const MAX_SWIRL = 1.25;
const IDLE_SHAKE_MS = 30_000; // Auto: shake again once everything has settled for this long

const h = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text = '') => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text) e.textContent = text;
  return e;
};

const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: V3) => Math.hypot(a[0], a[1], a[2]);
const norm = (a: V3): V3 => {
  const l = len(a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

/** The snow's surface: a low heap, highest in the middle, with lumps and hollows. */
function snowHeight(x: number, z: number): number {
  const d2 = Math.min(1, (x * x + z * z) / (SNOW_RIM * SNOW_RIM));
  const heap = SNOW_PEAK * (1 - d2) * (0.75 + 0.25 * (1 - d2));
  const lumps =
    0.022 * Math.sin(x * 7.1 + 1.3) * Math.cos(z * 6.3 - 0.4) +
    0.012 * Math.sin(x * 13.7 - z * 11.2 + 2.1) +
    0.007 * Math.cos(x * 23.1 + z * 19.4);
  return SNOW_EDGE + heap + lumps * (0.3 + 0.7 * (1 - d2));
}
function snowNormal(x: number, z: number): V3 {
  const e = 0.01;
  return norm([snowHeight(x - e, z) - snowHeight(x + e, z), 2 * e, snowHeight(x, z - e) - snowHeight(x, z + e)]);
}

/** A flake's picture, sharp and at two blurs (for flakes out of the plane of focus). */
interface Sprite {
  levels: HTMLCanvasElement[];
}

interface Flake {
  seed: number;
  index: number; // in the globe's order of seeds
  sprite: Sprite;
  r: number; // radius, globe radii
  fall: number; // its settling speed
  p: V3;
  v: V3;
  n: V3; // the plate's normal
  w: V3; // angular velocity
  spin: number; // turn about its own normal
  spinRate: number;
  phase: number;
  resting: number; // seconds lying still on the snow or the glass
  born: number; // ms, for fading in
  // Screen position from the last frame, for picking.
  sx: number;
  sy: number;
  sr: number;
  depth: number;
}

/**
 * The dark-field picture to a flake on a transparent ground: brightness becomes
 * opacity (the ice scatters light, the black is nothing), grain under a floor is
 * dropped, and the square's corners fade out.
 */
function makeSprite(bmp: ImageBitmap): Sprite {
  const S = bmp.width;
  const base = h('canvas');
  base.width = base.height = S;
  const g = base.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(bmp, 0, 0);
  const img = g.getImageData(0, 0, S, S);
  const d = img.data;
  const black = 0.06;
  for (let y = 0; y < S; y++)
    for (let x = 0; x < S; x++) {
      const i = (y * S + x) * 4;
      const dx = ((x + 0.5) / S) * 2 - 1;
      const dy = ((y + 0.5) / S) * 2 - 1;
      const edge = clamp01((1 - Math.hypot(dx, dy)) / 0.15);
      const r = Math.max(0, d[i] / 255 - black);
      const gg = Math.max(0, d[i + 1] / 255 - black);
      const b = Math.max(0, d[i + 2] / 255 - black);
      const m = Math.max(r, gg, b);
      const a = clamp01(Math.pow(m, 0.75) * 2.6) * edge;
      // Colour without its opacity, so drawing it over black gives the picture back.
      const k = a > 0 ? Math.min(255 / Math.max(r, gg, b, 1e-3), (255 * edge) / Math.max(a, 1e-3)) : 0;
      d[i] = Math.min(255, r * k);
      d[i + 1] = Math.min(255, gg * k);
      d[i + 2] = Math.min(255, b * k);
      d[i + 3] = Math.round(a * 255);
    }
  g.putImageData(img, 0, 0);
  // Blurred copies by scaling down and up again: cheap, and works without canvas filters.
  const blurred = (div: number) => {
    const small = h('canvas');
    small.width = small.height = Math.max(4, Math.round(S / div));
    const sg = small.getContext('2d')!;
    sg.imageSmoothingQuality = 'high';
    sg.drawImage(base, 0, 0, small.width, small.height);
    const out = h('canvas');
    out.width = out.height = S;
    const og = out.getContext('2d')!;
    og.imageSmoothingQuality = 'high';
    og.drawImage(small, 0, 0, S, S);
    return out;
  };
  return { levels: [base, blurred(3), blurred(7)] };
}

/** The water's motion: a turn of the whole globe plus eddies that die away (divergence-free). */
function water(p: V3, t: number, swirl: number, omega: V3): V3 {
  const rot = cross(omega, p);
  const k = 2.3;
  const ux = Math.sin(k * p[1] + t * 0.7 + 1.3) + Math.sin(1.7 * k * p[2] - t * 0.5);
  const uy = Math.sin(k * p[2] + t * 0.6 + 2.1) + Math.sin(1.7 * k * p[0] + t * 0.4);
  const uz = Math.sin(k * p[0] - t * 0.8 + 0.4) + Math.sin(1.7 * k * p[1] + t * 0.3 + 3.0);
  const a = swirl * 0.55;
  return [rot[0] + a * ux, rot[1] + a * uy, rot[2] + a * uz];
}

export function initGlobe(host: GlobeHost, query: URLSearchParams) {
  document.body.classList.add('globe');
  const wrap = h('div', { id: 'globe' });
  const canvas = h('canvas', { id: 'globe-canvas' });
  const bar = h('div', { id: 'globe-bar' });
  const status = h('div', { class: 'g-status' });
  const shakeBtn = h('button', { title: 'Shake the globe (Space)' }, 'Shake');
  const autoBtn = h('button', { title: 'Shake again on its own once the snow has settled', 'aria-pressed': 'true' }, 'Auto shake');
  const tiltBtn = h('button', { title: 'Tilt and shake the phone to move the snow', hidden: '' }, 'Tilt');
  const newBtn = h('button', { title: 'Grow a new globe of flakes (N)' }, 'New snow');
  const saveBtn = h('button', { title: 'Save the globe as a PNG' }, 'Save');
  bar.append(status, shakeBtn, autoBtn, tiltBtn, newBtn, saveBtn);

  // A closer look at one flake.
  const card = h('div', { id: 'globe-card', hidden: '' });
  const cardPic = h('canvas', { width: String(SPRITE_PX), height: String(SPRITE_PX) });
  const cardText = h('div', { class: 'g-text' });
  const cardTitle = h('div', { class: 'g-title' });
  const cardWeather = h('div', { class: 'g-weather' });
  const cardLink = h('a', { title: 'Grow this flake full screen in the demo, from its link' }, 'Open in Snowflakes');
  const cardClose = h('button', { title: 'Close (Esc)', 'aria-label': 'Close' }, '×');
  cardText.append(cardTitle, cardWeather, cardLink);
  card.append(cardPic, cardText, cardClose);
  wrap.append(canvas, bar, card);
  document.body.append(wrap);
  const ctx = canvas.getContext('2d')!;

  // The globe is a seed; its flakes' seeds follow from it.
  let globeSeed = seedFromString(query.get('globe') ?? '') ?? randomSeed();
  const writeUrl = () => {
    const q = new URLSearchParams(location.search);
    q.set('globe', seedToString(globeSeed));
    history.replaceState(null, '', `${location.pathname}?${q.toString()}`);
  };
  const seedsOf = (s: number) => {
    const rand = mulberry32(s ^ 0x61083);
    return Array.from({ length: COUNT }, () => Math.floor(rand() * 4294967296) >>> 0);
  };

  let flakes: Flake[] = [];
  let generation = 0;
  let grown = 0;
  let t0 = 0;
  let growSecs = 0;

  const addFlake = (seed: number, index: number, sprite: Sprite) => {
    const rand = mulberry32(seed);
    const r = 0.06 + rand() * 0.06;
    // A new flake appears high in the water and drifts down into the scene.
    const a = rand() * Math.PI * 2;
    const rr = Math.sqrt(rand()) * 0.55;
    flakes.push({
      seed,
      index,
      sprite,
      r,
      fall: FALL * (0.8 + rand() * 0.5) * (1 + (r - 0.09) * 3),
      p: [Math.cos(a) * rr, 0.25 + rand() * 0.5, Math.sin(a) * rr],
      v: [(rand() - 0.5) * 0.2, -0.05, (rand() - 0.5) * 0.2],
      n: norm([(rand() - 0.5) * 0.6, 1, (rand() - 0.5) * 0.6]),
      w: [0, 0, 0],
      spin: rand() * Math.PI * 2,
      spinRate: (rand() - 0.5) * 1.6,
      phase: rand() * 10,
      resting: 0,
      born: performance.now(),
      sx: 0,
      sy: 0,
      sr: 0,
      depth: 0,
    });
  };

  const grow = async () => {
    const gen = ++generation;
    flakes = [];
    grown = 0;
    growSecs = 0;
    t0 = performance.now();
    closeCard();
    syncStatus();
    const seeds = seedsOf(globeSeed);
    for (let i = 0; i < seeds.length; i++) {
      const bmp = await host.grow(seeds[i], TILE_N, SPRITE_PX);
      if (gen !== generation) {
        bmp.close();
        return;
      }
      const sprite = makeSprite(bmp);
      bmp.close();
      addFlake(seeds[i], i, sprite);
      grown++;
      if (grown === COUNT) growSecs = (performance.now() - t0) / 1000;
      syncStatus();
    }
  };

  // Gravity, in the globe's frame: down the screen, unless the phone says otherwise.
  let gravity: V3 = [0, -1, 0];
  let gravityTarget: V3 = [0, -1, 0];
  let tilting = false;

  // The water: a turn of the whole and eddies, both fed by shaking and dying away.
  let swirl = 0;
  let omega: V3 = [0, 0, 0];
  let simT = 0;
  let lastShake = 0;
  let settledSince = 0;
  let auto = true;

  /** The container moved with acceleration `a` (globe radii/s², globe frame) for `dt` seconds. */
  const shakeBy = (a: V3, dt: number) => {
    const m = len(a);
    if (m < 2) return;
    lastShake = performance.now();
    swirl = Math.min(MAX_SWIRL, swirl + m * dt * 0.06);
    // The water lags the glass and turns about an axis across the shake.
    const axis = norm(cross(a, [0.3, 0.2, 1]));
    const add = m * dt * 0.035;
    omega = [omega[0] + axis[0] * add, omega[1] + axis[1] * add, omega[2] + axis[2] * add];
    const om = len(omega);
    if (om > 2.2) omega = omega.map((x) => (x * 2.2) / om) as V3;
    for (const f of flakes) {
      const k = dt * 0.3 * (0.7 + ((f.seed >>> 8) & 255) / 512);
      f.v = [f.v[0] - a[0] * k, f.v[1] - a[1] * k, f.v[2] - a[2] * k];
      const kick = m * dt * 0.02;
      f.w = [f.w[0] + (Math.random() - 0.5) * kick * 8, f.w[1] + (Math.random() - 0.5) * kick * 8, f.w[2] + (Math.random() - 0.5) * kick * 8];
      f.resting = 0;
    }
  };

  const step = (dt: number) => {
    simT += dt;
    const g = 1 - Math.exp(-dt * 4);
    gravity = norm([
      gravity[0] + (gravityTarget[0] - gravity[0]) * g,
      gravity[1] + (gravityTarget[1] - gravity[1]) * g,
      gravity[2] + (gravityTarget[2] - gravity[2]) * g,
    ]);
    const up: V3 = [-gravity[0], -gravity[1], -gravity[2]];
    swirl *= Math.exp(-dt / SWIRL_DECAY);
    const od = Math.exp(-dt / (SWIRL_DECAY * 0.8));
    omega = [omega[0] * od, omega[1] * od, omega[2] * od];
    const take = 1 - Math.exp(-dt * DRAG);
    let still = 0;
    for (const f of flakes) {
      // A plate falls slowest flat; tilted, it glides towards its low edge, which makes it flutter.
      const u = water(f.p, simT, swirl, omega);
      const flat = dot(f.n, up);
      const tilt: V3 = [f.n[0] - up[0] * flat, f.n[1] - up[1] * flat, f.n[2] - up[2] * flat];
      const s = Math.sign(flat) || 1;
      const speed = f.fall * (1.35 - 0.35 * Math.abs(flat));
      const target: V3 = [
        u[0] + gravity[0] * speed - tilt[0] * s * f.fall * 1.6,
        u[1] + gravity[1] * speed - tilt[1] * s * f.fall * 1.6,
        u[2] + gravity[2] * speed - tilt[2] * s * f.fall * 1.6,
      ];
      f.v = [f.v[0] + (target[0] - f.v[0]) * take, f.v[1] + (target[1] - f.v[1]) * take, f.v[2] + (target[2] - f.v[2]) * take];
      f.p = [f.p[0] + f.v[0] * dt, f.p[1] + f.v[1] * dt, f.p[2] + f.v[2] * dt];

      // Contact: the snow floor and the glass.
      let contact: V3 | null = null;
      const sn = snowNormal(f.p[0], f.p[2]);
      const side = Math.sqrt(Math.max(0, 1 - dot(f.n, sn) ** 2));
      const floorAt = snowHeight(f.p[0], f.p[2]) + 0.006 + f.r * 0.5 * side;
      if (f.p[1] < floorAt) {
        f.p[1] = floorAt;
        const vn = dot(f.v, sn);
        if (vn < 0) f.v = [f.v[0] - vn * sn[0], f.v[1] - vn * sn[1], f.v[2] - vn * sn[2]];
        contact = sn;
      }
      const rad = len(f.p);
      const lim = R_IN - f.r * 0.6;
      if (rad > lim) {
        const out: V3 = [f.p[0] / rad, f.p[1] / rad, f.p[2] / rad];
        f.p = [out[0] * lim, out[1] * lim, out[2] * lim];
        const vn = dot(f.v, out);
        if (vn > 0) f.v = [f.v[0] - vn * out[0], f.v[1] - vn * out[1], f.v[2] - vn * out[2]];
        contact = [-out[0], -out[1], -out[2]];
      }
      // Lying on something gravity presses it onto: friction, and it lies flat on it.
      const pressed = contact && -dot(gravity, contact) > 0.25;
      let alignTo: V3 = up;
      let alignK = 2.2;
      if (pressed && contact) {
        const fr = Math.exp(-dt * 7);
        f.v = [f.v[0] * fr, f.v[1] * fr, f.v[2] * fr];
        alignTo = contact;
        alignK = 22;
        if (len(f.v) < 0.04 + swirl * 0.05) f.resting += dt;
        else f.resting = 0;
      } else f.resting = 0;
      if (f.resting > 0.5) still++;

      // Turning: a plate rights itself broadside to its fall (either face), and eddies knock it over.
      const sa = Math.sign(dot(f.n, alignTo)) || 1;
      const torque = cross([f.n[0] * sa, f.n[1] * sa, f.n[2] * sa], alignTo);
      f.phase += dt;
      const tk = (pressed ? 0 : 0.9) + swirl * 5;
      const wd = Math.exp(-dt * (pressed ? 6 : 0.9));
      f.w = [
        (f.w[0] + (torque[0] * alignK + tk * Math.sin(f.phase * 1.7 + f.seed)) * dt) * wd,
        (f.w[1] + (torque[1] * alignK + tk * Math.sin(f.phase * 1.3 + f.seed * 0.7)) * dt) * wd,
        (f.w[2] + (torque[2] * alignK + tk * Math.sin(f.phase * 1.1 + f.seed * 1.3)) * dt) * wd,
      ];
      const dn = cross(f.w, f.n);
      f.n = norm([f.n[0] + dn[0] * dt, f.n[1] + dn[1] * dt, f.n[2] + dn[2] * dt]);
      f.spin += f.spinRate * dt * (pressed ? 0.05 : 0.3 + swirl);
    }
    // Auto: once the snow lies still for a while, shake again.
    const now = performance.now();
    if (flakes.length > COUNT / 2 && still > flakes.length * 0.85) {
      if (!settledSince) settledSince = now;
    } else settledSince = 0;
    if (auto && settledSince && now - settledSince > IDLE_SHAKE_MS && now - lastShake > IDLE_SHAKE_MS) {
      settledSince = 0;
      startShake(0.7);
    }
  };

  // The globe on screen: held, it follows the pointer and its acceleration shakes the water.
  let dpr = 1;
  let W = 0;
  let H = 0;
  let cx = 0;
  let cy = 0;
  let Rpx = 100;
  let off: [number, number] = [0, 0]; // px
  let offV: [number, number] = [0, 0];
  let prevOffV: [number, number] = [0, 0];
  let held: { id: number; x: number; y: number; t: number; moved: boolean } | null = null;
  let heldAt: [number, number] = [0, 0];
  let shakeAnim: { t: number; amp: number; dir: number } | null = null;

  const startShake = (amp = 1) => {
    shakeAnim = { t: 0, amp, dir: Math.random() * Math.PI };
  };

  const layout = () => {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = wrap.clientWidth;
    H = wrap.clientHeight - bar.offsetHeight;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    canvas.style.height = `${H}px`;
    // Room for the glass, the base under it, and the switcher above.
    Rpx = Math.max(60, Math.min(W * 0.4, (H - 60) / 2.75));
    cx = W / 2;
    cy = 50 + (H - 50) * 0.43;
  };

  const cosP = Math.cos(PITCH);
  const sinP = Math.sin(PITCH);
  /** Globe coordinates to the screen: x, y (CSS px), scale, and distance towards the camera. */
  const project = (p: V3) => {
    const xv = p[0];
    const yv = p[1] * cosP - p[2] * sinP;
    const zv = p[1] * sinP + p[2] * cosP;
    const s = CAM / (CAM - zv);
    return { x: cx + off[0] + xv * s * Rpx, y: cy + off[1] - yv * s * Rpx, s, z: zv };
  };
  const toView = (n: V3): V3 => [n[0], n[1] * cosP - n[2] * sinP, n[1] * sinP + n[2] * cosP];

  const ellipseOf = (y: number, r = Math.sqrt(Math.max(0, 1 - y * y))) => {
    const pts: { x: number; y: number }[] = [];
    for (let k = 0; k < 64; k++) {
      const a = (k / 64) * Math.PI * 2;
      pts.push(project([Math.cos(a) * r, y, Math.sin(a) * r]));
    }
    return pts;
  };
  const pathOf = (pts: { x: number; y: number }[]) => {
    ctx.beginPath();
    pts.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)));
    ctx.closePath();
  };

  const LIGHT = norm([-0.45, 0.75, 0.55]); // for glints, view space
  const HALF = norm([LIGHT[0], LIGHT[1], LIGHT[2] + 1]);

  // The snow heap, ray-traced once per size into its own canvas (the globe's drag
  // only moves it): smooth light from above through the water, darker in the
  // hollows and towards the glass, with a fine grain.
  let snowCanvas: HTMLCanvasElement | null = null;
  let snowKey = '';
  let snowScale = 1;
  const snowLayer = () => {
    const key = `${W}x${H}:${Rpx}:${cx},${cy}`;
    if (snowCanvas && snowKey === key) return snowCanvas;
    snowKey = key;
    snowScale = Math.min(dpr, 1.5);
    snowCanvas ??= document.createElement('canvas');
    const cw = (snowCanvas.width = Math.round(W * snowScale));
    snowCanvas.height = Math.round(H * snowScale);
    const g = snowCanvas.getContext('2d')!;
    // Only the box around the heap.
    const keep = off;
    off = [0, 0];
    const rim = ellipseOf(SNOW_EDGE);
    const peak = project([0, snowHeight(0, 0) + 0.05, 0]);
    const back = project([0, SNOW_EDGE + SNOW_PEAK, -SNOW_RIM]);
    off = keep;
    const x0 = Math.floor(Math.min(...rim.map((q) => q.x)) * snowScale) - 2;
    const x1 = Math.ceil(Math.max(...rim.map((q) => q.x)) * snowScale) + 2;
    const y0 = Math.floor(Math.min(peak.y, back.y, ...rim.map((q) => q.y)) * snowScale) - 4;
    const y1 = Math.ceil(Math.max(...rim.map((q) => q.y)) * snowScale) + 2;
    const bw = Math.max(1, x1 - x0);
    const bh = Math.max(1, y1 - y0);
    const img = g.createImageData(bw, bh);
    const top = SNOW_EDGE + SNOW_PEAK + 0.06;
    let seed = 99991;
    for (let py = 0; py < bh; py++) {
      for (let px = 0; px < bw; px++) {
        // The ray from the camera through this pixel, in view space, then the globe's.
        const X = ((x0 + px + 0.5) / snowScale - cx) / Rpx;
        const Y = -((y0 + py + 0.5) / snowScale - cy) / Rpx;
        const d: V3 = [X, Y, -CAM];
        const wd: V3 = [d[0], d[1] * cosP + d[2] * sinP, -d[1] * sinP + d[2] * cosP];
        const wo: V3 = [0, CAM * sinP, CAM * cosP];
        // March from where the ray drops below the heap's top.
        if (wd[1] >= 0) continue;
        let t = (top - wo[1]) / wd[1];
        const step = 0.012 / len(wd);
        let hit = -1;
        for (let k = 0; k < 160; k++) {
          const x = wo[0] + wd[0] * t;
          const y = wo[1] + wd[1] * t;
          const z = wo[2] + wd[2] * t;
          if (y < SNOW_EDGE - 0.02) break;
          if (x * x + z * z > SNOW_RIM * SNOW_RIM && z < 0 && y < SNOW_EDGE) break;
          if (y <= snowHeight(x, z)) {
            let lo = t - step;
            let hi = t;
            for (let r = 0; r < 6; r++) {
              const m = (lo + hi) / 2;
              if (wo[1] + wd[1] * m <= snowHeight(wo[0] + wd[0] * m, wo[2] + wd[2] * m)) hi = m;
              else lo = m;
            }
            hit = hi;
            break;
          }
          t += step;
        }
        if (hit < 0) continue;
        const x = wo[0] + wd[0] * hit;
        const z = wo[2] + wd[2] * hit;
        const rr = Math.hypot(x, z) / SNOW_RIM;
        if (rr > 1) continue;
        const n = snowNormal(x, z);
        const nv = toView(n);
        const lit = Math.max(0, dot(nv, LIGHT));
        const sky = 0.5 + 0.5 * n[1]; // light from above through the water
        const cavity = clamp01(0.5 + (snowHeight(x, z) - (snowHeight(x + 0.05, z) + snowHeight(x - 0.05, z) + snowHeight(x, z + 0.05) + snowHeight(x, z - 0.05)) / 4) * 18);
        seed = (seed * 16807) % 2147483647;
        const grain = 0.95 + (seed / 2147483647) * 0.1;
        const zv = (wo[1] + wd[1] * hit) * sinP + z * cosP;
        const shade = (0.2 + 0.44 * lit + 0.26 * sky) * (0.75 + 0.25 * cavity) * (1 - 0.3 * rr ** 4) * (0.88 + 0.12 * zv) * grain;
        const i = (py * bw + px) * 4;
        img.data[i] = Math.min(255, 22 + 168 * shade);
        img.data[i + 1] = Math.min(255, 34 + 176 * shade);
        img.data[i + 2] = Math.min(255, 56 + 180 * shade);
        img.data[i + 3] = 255;
      }
    }
    g.clearRect(0, 0, cw, snowCanvas.height);
    g.putImageData(img, x0, y0);
    return snowCanvas;
  };

  // Ice crystals in the snow that catch the light now and then.
  const glitter = Array.from({ length: 90 }, (_, k) => {
    const a = k * 2.39996;
    const r = SNOW_RIM * 0.95 * Math.sqrt((k + 0.5) / 90);
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    return { p: [x, snowHeight(x, z) + 0.004, z] as V3, phase: (k * 7.31) % (Math.PI * 2), rate: 0.6 + ((k * 3.7) % 1.4) };
  });
  const drawGlitter = () => {
    const t = performance.now() / 1000;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = '#e8f2ff';
    for (const s of glitter) {
      const b = Math.sin(t * s.rate + s.phase);
      if (b < 0.85) continue;
      const q = project(s.p);
      const a = (b - 0.85) / 0.15;
      ctx.globalAlpha = a * 0.8;
      const rr = (0.6 + a) * q.s * Math.max(1, Rpx / 260);
      ctx.beginPath();
      ctx.arc(q.x, q.y, rr, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  };

  const draw = () => {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const bg = ctx.createRadialGradient(cx, cy, Rpx * 0.2, cx, cy, Math.max(W, H) * 0.8);
    bg.addColorStop(0, '#0b1424');
    bg.addColorStop(1, '#02040a');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    const gx = cx + off[0];
    const gy = cy + off[1];
    const Rs = (Rpx * CAM) / Math.sqrt(CAM * CAM - 1);

    // Shadow and base.
    const baseTop = ellipseOf(-0.74, 0.8); // a collar a little wider than the glass there
    const bx0 = Math.min(...baseTop.map((q) => q.x));
    const bx1 = Math.max(...baseTop.map((q) => q.x));
    const byTop = baseTop.reduce((a, q) => a + q.y, 0) / baseTop.length;
    const bh = Rpx * 0.36;
    const flare = Rpx * 0.1;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
    ctx.beginPath();
    ctx.ellipse(gx, byTop + bh + 4, (bx1 - bx0) / 2 + flare * 1.6, Rpx * 0.08, 0, 0, Math.PI * 2);
    ctx.fill();
    const wood = ctx.createLinearGradient(bx0 - flare, 0, bx1 + flare, 0);
    wood.addColorStop(0, '#1d120c');
    wood.addColorStop(0.35, '#5a3a24');
    wood.addColorStop(0.5, '#6e4a2e');
    wood.addColorStop(1, '#1a100a');
    ctx.fillStyle = wood;
    ctx.beginPath();
    ctx.moveTo(bx0, byTop);
    ctx.lineTo(bx1, byTop);
    ctx.lineTo(bx1 + flare, byTop + bh);
    ctx.lineTo(bx0 - flare, byTop + bh);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(gx, byTop + bh, (bx1 - bx0) / 2 + flare, Rpx * 0.07, 0, 0, Math.PI);
    ctx.fill();
    // The collar's top, its back rim showing either side of the glass.
    pathOf(baseTop);
    ctx.fillStyle = '#2a1a10';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 220, 180, 0.22)';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // The water and the glass behind the snow.
    ctx.save();
    ctx.beginPath();
    ctx.arc(gx, gy, Rs, 0, Math.PI * 2);
    ctx.clip();
    const inside = ctx.createRadialGradient(gx - Rs * 0.2, gy - Rs * 0.35, Rs * 0.1, gx, gy, Rs);
    inside.addColorStop(0, 'rgba(46, 70, 104, 0.9)');
    inside.addColorStop(0.7, 'rgba(16, 28, 48, 0.92)');
    inside.addColorStop(1, 'rgba(30, 48, 76, 0.95)');
    ctx.fillStyle = inside;
    ctx.fillRect(gx - Rs, gy - Rs, Rs * 2, Rs * 2);

    // The snow: packed against the glass below its edge, and the heap on top.
    const rimPts = ellipseOf(SNOW_EDGE);
    const fy = rimPts.reduce((a, q) => a + q.y, 0) / rimPts.length;
    const vy = fy - Rs * 0.04;
    const volume = ctx.createLinearGradient(0, vy, 0, gy + Rs);
    volume.addColorStop(0, 'rgba(74, 92, 116, 0)');
    volume.addColorStop(0.12, 'rgba(74, 92, 116, 0.9)');
    volume.addColorStop(0.55, '#34445a');
    volume.addColorStop(1, '#1c2737');
    ctx.fillStyle = volume;
    ctx.fillRect(gx - Rs, vy, Rs * 2, Rs * 2);
    const snow = snowLayer();
    ctx.save();
    ctx.setTransform(dpr / snowScale, 0, 0, dpr / snowScale, 0, 0);
    ctx.drawImage(snow, off[0] * snowScale, off[1] * snowScale);
    ctx.restore();
    drawGlitter();

    // The flakes, back to front.
    const now = performance.now();
    const items = flakes.map((f) => ({ f, q: project(f.p) }));
    items.sort((a, b) => a.q.z - b.q.z);
    for (const { f, q } of items) {
      const size = f.r * q.s * Rpx * 2;
      f.sx = q.x;
      f.sy = q.y;
      f.sr = size / 2;
      f.depth = q.z;
      const nv = toView(f.n);
      const squash = Math.max(0.1, Math.abs(nv[2]));
      const u = Math.atan2(-nv[1], nv[0]);
      // Out of focus away from the middle of the globe, and dimmer at the back.
      const blur = Math.min(1.999, Math.abs(q.z - 0.15) * 1.6);
      const lvl = Math.floor(blur);
      const frac = blur - lvl;
      const fadeIn = clamp01((now - f.born) / 600);
      const alpha = fadeIn * (0.8 + 0.2 * clamp01((q.z + 1) / 2));
      const glint = Math.pow(Math.abs(dot(nv, HALF)), 60) * 0.9;
      ctx.save();
      ctx.translate(q.x, q.y);
      ctx.rotate(u);
      ctx.scale(squash, 1);
      ctx.rotate(-u + f.spin);
      const S = SPRITE_PX;
      const k = size / S;
      ctx.scale(k, k);
      ctx.globalAlpha = alpha * (1 - frac);
      ctx.drawImage(f.sprite.levels[lvl], -S / 2, -S / 2);
      ctx.globalAlpha = alpha * frac;
      ctx.drawImage(f.sprite.levels[lvl + 1], -S / 2, -S / 2);
      if (glint > 0.03) {
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = glint * fadeIn;
        ctx.drawImage(f.sprite.levels[lvl], -S / 2, -S / 2);
      }
      ctx.restore();
    }

    // The glass in front: a rim, a window's reflection, a soft edge.
    const rim = ctx.createRadialGradient(gx, gy, Rs * 0.78, gx, gy, Rs);
    rim.addColorStop(0, 'rgba(180, 210, 240, 0)');
    rim.addColorStop(1, 'rgba(180, 210, 240, 0.22)');
    ctx.fillStyle = rim;
    ctx.fillRect(gx - Rs, gy - Rs, Rs * 2, Rs * 2);
    ctx.restore();

    ctx.save();
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(235, 245, 255, 0.35)';
    ctx.lineWidth = Rs * 0.035;
    ctx.beginPath();
    ctx.arc(gx, gy, Rs * 0.86, Math.PI * 1.08, Math.PI * 1.38);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(235, 245, 255, 0.18)';
    ctx.lineWidth = Rs * 0.018;
    ctx.beginPath();
    ctx.arc(gx, gy, Rs * 0.86, Math.PI * 1.44, Math.PI * 1.52);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(200, 225, 250, 0.12)';
    ctx.lineWidth = Rs * 0.02;
    ctx.beginPath();
    ctx.arc(gx, gy, Rs * 0.9, Math.PI * 0.15, Math.PI * 0.4);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(190, 215, 240, 0.35)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(gx, gy, Rs - 0.5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    // The base's lip, in front of the bottom of the glass.
    const lip = baseTop.filter((q) => q.y >= byTop - 0.5);
    lip.sort((a, b) => a.x - b.x);
    ctx.fillStyle = wood;
    ctx.beginPath();
    ctx.moveTo(bx0, byTop);
    lip.forEach((q) => ctx.lineTo(q.x, q.y));
    ctx.lineTo(bx1, byTop);
    ctx.lineTo(bx1 + flare, byTop + bh);
    ctx.lineTo(bx0 - flare, byTop + bh);
    ctx.closePath();
    ctx.fill();
    ctx.save();
    ctx.clip();
    ctx.strokeStyle = 'rgba(255, 220, 180, 0.14)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(bx0 - flare, byTop + bh * 0.55);
    ctx.lineTo(bx1 + flare, byTop + bh * 0.55);
    ctx.stroke();
    ctx.restore();
    ctx.strokeStyle = 'rgba(255, 220, 180, 0.28)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    lip.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)));
    ctx.stroke();

    if (!flakes.length) {
      ctx.fillStyle = 'rgba(207, 224, 240, 0.6)';
      ctx.font = '13px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Growing the first flakes…', gx, gy - Rs * 0.2);
    }
  };

  // The loop: shake animation and drag → container acceleration → water; physics; draw.
  let last = performance.now();
  const frame = (now: number) => {
    requestAnimationFrame(frame);
    const dt = Math.min(1 / 30, (now - last) / 1000);
    last = now;
    if (dt <= 0 || !W) return;
    const prevOff: [number, number] = [off[0], off[1]];
    if (held) {
      // Follow the pointer, a little stiffly, and not too far from home.
      const lim = Rpx * 0.5;
      const tx = Math.max(-lim, Math.min(lim, heldAt[0]));
      const ty = Math.max(-lim, Math.min(lim, heldAt[1]));
      const k = 1 - Math.exp(-dt * 30);
      off = [off[0] + (tx - off[0]) * k, off[1] + (ty - off[1]) * k];
    } else if (shakeAnim) {
      shakeAnim.t += dt;
      const T = 1.1;
      const e = Math.max(0, 1 - shakeAnim.t / T);
      const a = Math.sin(shakeAnim.t * Math.PI * 2 * 3.2) * e * Rpx * 0.16 * shakeAnim.amp;
      off = [Math.cos(shakeAnim.dir) * a, Math.sin(shakeAnim.dir) * a * 0.6 + Math.sin(shakeAnim.t * 13) * e * Rpx * 0.03 * shakeAnim.amp];
      if (shakeAnim.t > T) shakeAnim = null;
    } else {
      // Let go: spring back home.
      const k = 90;
      const c = 11;
      offV = [offV[0] + (-off[0] * k - offV[0] * c) * dt, offV[1] + (-off[1] * k - offV[1] * c) * dt];
      off = [off[0] + offV[0] * dt, off[1] + offV[1] * dt];
    }
    const vNow: [number, number] = [(off[0] - prevOff[0]) / dt, (off[1] - prevOff[1]) / dt];
    if (held || shakeAnim) offV = vNow;
    const acc: V3 = [(vNow[0] - prevOffV[0]) / dt / Rpx, -(vNow[1] - prevOffV[1]) / dt / Rpx, 0];
    prevOffV = vNow;
    // Screen acceleration is noisy from frame to frame; cap what one frame can do.
    const am = len(acc);
    shakeBy(am > 400 ? (acc.map((x) => (x * 400) / am) as V3) : acc, dt);
    step(dt);
    draw();
  };

  // Pointer: drag to shake; a click (no drag) picks the flake under it.
  const local = (e: PointerEvent) => {
    const b = canvas.getBoundingClientRect();
    return { x: e.clientX - b.left, y: e.clientY - b.top };
  };
  canvas.onpointerdown = (e) => {
    const p = local(e);
    canvas.setPointerCapture(e.pointerId);
    held = { id: e.pointerId, x: p.x, y: p.y, t: performance.now(), moved: false };
    heldAt = [off[0], off[1]];
    shakeAnim = null;
  };
  canvas.onpointermove = (e) => {
    if (!held || e.pointerId !== held.id) {
      const p = local(e);
      canvas.style.cursor = flakeAt(p.x, p.y) ? 'pointer' : 'grab';
      return;
    }
    const p = local(e);
    if (Math.hypot(p.x - held.x, p.y - held.y) > 6) held.moved = true;
    if (held.moved) {
      heldAt = [p.x - held.x, p.y - held.y];
      canvas.style.cursor = 'grabbing';
    }
  };
  const release = (e: PointerEvent) => {
    if (!held || e.pointerId !== held.id) return;
    const was = held;
    held = null;
    canvas.style.cursor = 'grab';
    if (!was.moved) {
      const f = flakeAt(was.x, was.y);
      if (f) openCard(f);
      else closeCard();
    }
  };
  canvas.onpointerup = release;
  canvas.onpointercancel = release;

  const flakeAt = (x: number, y: number) => {
    let best: Flake | null = null;
    for (const f of flakes) {
      const r = Math.max(f.sr, 10);
      if (Math.hypot(x - f.sx, y - f.sy) <= r && (!best || f.depth > best.depth)) best = f;
    }
    return best;
  };

  // The card: the flake's picture, its weather, and its link.
  let carded: Flake | null = null;
  const openCard = (f: Flake) => {
    carded = f;
    const g = cardPic.getContext('2d')!;
    g.fillStyle = '#02040a';
    g.fillRect(0, 0, SPRITE_PX, SPRITE_PX);
    g.drawImage(f.sprite.levels[0], 0, 0);
    const recipe = recipeFromSeed(f.seed);
    cardTitle.textContent = `Flake ${f.index + 1} of ${COUNT} · ${seedToString(f.seed)} · ${TILE_N}²`;
    cardWeather.textContent = recipe.regimes.map((_, i) => describeStage(recipe, i)).join(' → ');
    cardLink.setAttribute('href', host.link(f.seed, TILE_N));
    card.hidden = false;
  };
  function closeCard() {
    carded = null;
    card.hidden = true;
  }
  cardClose.onclick = closeCard;

  // Tilt and shake from the phone's sensors. iOS asks first, from a button.
  type PermissionAPI = { requestPermission?: () => Promise<'granted' | 'denied'> };
  const needsPermission = typeof (DeviceMotionEvent as unknown as PermissionAPI).requestPermission === 'function';
  const touch = matchMedia('(pointer: coarse)').matches;
  const onOrientation = (e: DeviceOrientationEvent) => {
    if (e.beta === null || e.gamma === null) return;
    tilting = true;
    const b = (e.beta * Math.PI) / 180;
    const gm = (e.gamma * Math.PI) / 180;
    // Gravity in the device's frame (x right, y up the screen, z out of it) ...
    const gx = Math.cos(b) * Math.sin(gm);
    const gy = -Math.sin(b);
    const gz = -Math.cos(b) * Math.cos(gm);
    // ... turned with the screen when the phone is held sideways.
    const ang = (((screen.orientation?.angle ?? 0) as number) * Math.PI) / 180;
    gravityTarget = norm([gx * Math.cos(ang) - gy * Math.sin(ang), gx * Math.sin(ang) + gy * Math.cos(ang), gz]);
    syncStatus();
  };
  let lastMotion = 0;
  const onMotion = (e: DeviceMotionEvent) => {
    const a = e.acceleration;
    if (!a || a.x === null || a.y === null || a.z === null) return;
    const now = performance.now();
    const dt = lastMotion ? Math.min(0.1, (now - lastMotion) / 1000) : 1 / 60;
    lastMotion = now;
    const m = Math.hypot(a.x, a.y, a.z);
    if (m < 2.5) return; // hands tremble; a shake is more
    // m/s² to globe radii/s², for a globe a few centimetres across.
    const ang = (((screen.orientation?.angle ?? 0) as number) * Math.PI) / 180;
    const k = 1 / 0.12;
    shakeBy([(a.x * Math.cos(ang) - a.y * Math.sin(ang)) * k, (a.x * Math.sin(ang) + a.y * Math.cos(ang)) * k, a.z * k], dt);
  };
  const listen = () => {
    addEventListener('deviceorientation', onOrientation);
    addEventListener('devicemotion', onMotion);
  };
  if (touch && needsPermission) tiltBtn.hidden = false;
  else listen();
  tiltBtn.onclick = async () => {
    try {
      const m = await (DeviceMotionEvent as unknown as PermissionAPI).requestPermission!();
      const o = await ((DeviceOrientationEvent as unknown as PermissionAPI).requestPermission?.() ?? Promise.resolve('granted'));
      if (m === 'granted' && o === 'granted') {
        listen();
        tiltBtn.hidden = true;
      } else tiltBtn.textContent = 'Tilt: not allowed';
    } catch (err) {
      tiltBtn.textContent = 'Tilt: not available';
      console.warn(err);
    }
  };

  const syncStatus = () => {
    const progress = grown < COUNT ? `Growing ${grown}/${COUNT}` : `${COUNT} flakes grown in ${growSecs.toFixed(1)} s`;
    const how = tilting ? 'tilt or shake the phone, tap a flake' : touch ? 'drag to shake, tap a flake' : 'drag the globe to shake it, click a flake';
    status.textContent = `${progress} · ${TILE_N}² each · ${host.backend} · ${how}`;
  };

  shakeBtn.onclick = () => startShake(1);
  autoBtn.onclick = () => {
    auto = !auto;
    autoBtn.setAttribute('aria-pressed', String(auto));
  };
  newBtn.onclick = () => {
    globeSeed = randomSeed();
    writeUrl();
    void grow();
  };
  saveBtn.onclick = async () => {
    saveBtn.disabled = true;
    try {
      const blob = await new Promise<Blob>((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('no PNG'))), 'image/png'));
      await host.save(blob, `snow-globe-${seedToString(globeSeed)}.png`);
    } finally {
      saveBtn.disabled = false;
    }
  };
  addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === ' ') {
      e.preventDefault();
      startShake(1);
    } else if (e.key === 'n') newBtn.click();
    else if (e.key === 'Escape' && carded) closeCard();
  });

  new ResizeObserver(() => {
    if (!wrap.clientWidth) return;
    layout();
  }).observe(wrap);
  layout();
  writeUrl();
  syncStatus();
  requestAnimationFrame(frame);
  void grow();
}
