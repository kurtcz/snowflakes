// The Fall (idea B), a prototype: you are the flake, falling 3 km through a
// cloud column, looking down. What you fly through is what you become: the
// real crystal grows at the centre as you fall, a steered flake whose weather
// path is committed one bucket at a time, each time you have gained enough
// growth, in the air you are in then. On landing the same lattice grows out to
// full size. Humid air grows you; dry air sublimates you and warm updrafts melt
// you (lifting you too), and lost ice has to be regrown before the crystal
// spreads further; supercooled droplets rime you; other flakes knock tips off.
// Tumbling falls faster and grows less. Each sky is a seed, so a sky can be
// flown again; every landing goes into a gallery.

import { mulberry32, randomSeed, seedFromString, seedToString, waterSaturation, type WeatherPoint } from './params';
import { BUCKETS, padPath, quantize, regimeLabel, shapeAt, summary, type Code } from './steer';
import { dockedGrip } from './grip';

/** What the prototype needs from the app. */
export interface FallHost {
  /** Nothing to show (a flight abandoned, or ended as rain). */
  clear(): void;
  /** A flight starts: a live steered flake from its first bucket, drawn as you at the centre. */
  begin(seed: number, first: Code): void;
  /** The buckets committed so far (the GPU holds growth at the next). */
  commit(codes: Code[]): void;
  /** Rime caught so far, 0–1. */
  rime(r: number): void;
  /** Landed: the live flake is done at the `size` buckets it grew; resolves once it has stopped. */
  land(codes: Code[], rime: number, size: number): Promise<void>;
  /** Regrows a past landing from the gallery, to its size; resolves once it has grown. */
  show(seed: number, codes: Code[], rime: number, size?: number): Promise<void>;
  /** The wind past the flake, or null for none. */
  wind(w: { speed: number; flutter: number; pan: number } | null): void;
  /** A square picture of the grown flake, px wide. */
  picture(px: number): Promise<ImageBitmap>;
  /** The demo's address for this flake. */
  link(seed: number, codes: Code[], rime: number, size?: number): string;
}

const TOP = 3000; // m: the flake starts here
const WRAP = 1400; // m: the sky repeats sideways, so there is always weather around
const BASE_FALL = 42; // m/s: about 70 s from top to ground
const TUMBLE_FALL = 80;
const MAX_DRIFT = 65; // m/s sideways
const RESPONSE = 9; // 1/s: how fast your drift follows the controls
const VIEW_DEPTH = 750; // m: how far below you can see
const GROW_RATE = 0.036; // growth per second per unit of humidity above the threshold
const PER_BUCKET = 0.025; // growth that commits one more bucket of the path (48 of them: a full flake at 1.2)
const S_GROW = 0.12; // below this the air is too dry for ice: it sublimates
const MELT_RATE = 0.03; // growth lost per second per °C above freezing
const STORE = 'snowflakes.fall';
const MAX_GALLERY = 40;

type Kind = 'mist' | 'dry' | 'warm' | 'droplets' | 'flake';
interface Pocket {
  kind: Kind;
  x: number;
  y: number;
  top: number; // m
  thick: number; // m
  r: number; // m
  hit?: boolean;
}
interface Layer {
  from: number; // m, bottom of the layer
  s: number;
  dt: number; // °C offset from the lapse line
}
interface Sky {
  seed: number;
  tTop: number;
  tGround: number;
  layers: Layer[]; // from the top down
  pockets: Pocket[];
}

/** A sky from its seed: the lapse line, layers of air, and pockets in them. */
function makeSky(seed: number): Sky {
  const rand = mulberry32(seed ^ 0xfa11);
  const tTop = -22 + rand() * 6;
  const tGround = -8 + rand() * 11; // up to +3 °C: some skies melt you near the ground
  const count = 5 + Math.floor(rand() * 4);
  const cuts = Array.from({ length: count - 1 }, () => 150 + rand() * (TOP - 300)).sort((a, b) => b - a);
  const layers: Layer[] = [];
  let humid = rand() < 0.6;
  for (let i = 0; i < count; i++) {
    layers.push({ from: cuts[i] ?? 0, s: humid ? 0.45 + rand() * 0.5 : 0.08 + rand() * 0.3, dt: (rand() * 2 - 1) * 1.5 });
    humid = rand() < (humid ? 0.45 : 0.75);
  }
  const sky: Sky = { seed, tTop, tGround, layers, pockets: [] };
  const pick = (z: number): Kind => {
    const t = tempAt(sky, z);
    const u = rand();
    if (u < 0.36) return 'mist';
    if (u < 0.6) return 'dry';
    if (u < 0.76) return z < 2000 ? 'warm' : 'mist';
    if (u < 0.88) return t > -20 ? 'droplets' : 'dry';
    return 'flake';
  };
  for (let i = 0; i < 560; i++) {
    const top = 60 + rand() * (TOP - 120);
    const kind = pick(top);
    const size = {
      mist: [60, 170, 80, 220],
      dry: [50, 140, 70, 180],
      warm: [30, 70, 160, 320],
      droplets: [50, 130, 60, 160],
      flake: [10, 14, 10, 14],
    }[kind];
    sky.pockets.push({
      kind,
      x: rand() * WRAP,
      y: rand() * WRAP,
      top,
      r: size[0] + rand() * (size[1] - size[0]),
      thick: size[2] + rand() * (size[3] - size[2]),
    });
  }
  return sky;
}

const layerAt = (sky: Sky, z: number) => sky.layers.find((l) => z >= l.from) ?? sky.layers[sky.layers.length - 1];
function tempAt(sky: Sky, z: number): number {
  const lapse = sky.tGround + (sky.tTop - sky.tGround) * (z / TOP);
  return lapse + (sky.layers.length ? layerAt(sky, z).dt : 0);
}
/** The height where the air reaches 0 °C, or null if it is below freezing all the way down. */
function freezingLevel(sky: Sky): number | null {
  for (let z = 0; z < TOP; z += 10) if (tempAt(sky, z) < 0) return z > 0 ? z : null;
  return null;
}

/** Wrapped sideways offset from a to b, in −WRAP/2 … WRAP/2. */
const wrap = (d: number) => ((((d + WRAP / 2) % WRAP) + WRAP) % WRAP) - WRAP / 2;

export interface Landing {
  sky: number;
  codes: Code[];
  size?: number; // buckets grown before landing (older landings: all of them)
  rime: number;
  breaks: number;
  seconds: number;
  date: string;
  thumb?: string; // data URL
}
type Outcome = { kind: 'snow'; landing: Landing } | { kind: 'rain'; at: number } | { kind: 'speck' };

const h = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text = '') => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text) e.textContent = text;
  return e;
};
const degrees = (t: number) => `${t < 0 ? '−' : ''}${Math.abs(t).toFixed(0)} °C`;
const mix = (a: number[], b: number[], f: number) => a.map((v, i) => v + (b[i] - v) * f);
const rgb = (c: number[], a = 1) => `rgba(${c.map((v) => Math.round(v)).join(',')},${a})`;

// Colours of the air: cold is deep blue, warm a dull amber, humid air whitens it.
function airColour(w: WeatherPoint): number[] {
  const warm = Math.min(1, Math.max(0, (w.t + 20) / 22));
  const base = mix([8, 20, 48], [52, 38, 30], warm);
  return mix(base, [120, 140, 165], Math.min(1, Math.max(0, w.s)) * 0.45);
}
const POCKET_COLOUR: Record<Kind, number[]> = {
  mist: [225, 236, 250],
  dry: [2, 4, 10],
  warm: [255, 150, 70],
  droplets: [150, 160, 172],
  flake: [240, 248, 255],
};

function loadGallery(): Landing[] {
  try {
    const g = JSON.parse(localStorage.getItem(STORE) ?? '[]') as Landing[];
    return Array.isArray(g) ? g : [];
  } catch {
    return [];
  }
}
function saveGallery(g: Landing[]) {
  for (let keep = g.length; keep > 0; keep--) {
    try {
      localStorage.setItem(STORE, JSON.stringify(g.slice(0, keep)));
      return;
    } catch {
      // Full: drop the oldest landings until it fits.
    }
  }
}

export function initFall(host: FallHost, query: URLSearchParams) {
  document.body.classList.add('fall');
  const canvas = h('canvas', { id: 'fallview' });
  const ctx = canvas.getContext('2d')!;
  const readout = h('div', { id: 'fallhud' });
  const hint = h('div', { id: 'fallhint' });
  const tumbleBtn = h('button', { id: 'tumble', 'aria-pressed': 'false', title: 'Tumble: fall faster, grow less (hold Space)' }, 'Tumble');
  document.body.append(canvas, readout, hint, tumbleBtn);

  const panel = h('div', { id: 'fallpanel' });
  const title = h('div', { class: 'f-title' }, 'The Fall');
  const intro = h(
    'p',
    { class: 'f-intro' },
    'You are a snow crystal, 3 km up. What you fall through is what you become: humid air grows you, dry air wears your tips away, warm updrafts melt them, cloud droplets freeze on as rime, other flakes knock arms off.',
  );
  const keys = h('ul', { class: 'f-keys' });
  keys.innerHTML =
    '<li><b>Drift</b>: move the pointer, drag, or arrow keys</li><li><b>Tumble</b>: hold Space (or the button) to fall faster and grow less</li><li><span class="k mist"></span>humid <span class="k dry"></span>dry <span class="k warm"></span>warm updraft <span class="k droplets"></span>droplets</li>';
  const skyRow = h('div', { class: 'f-sky' });
  const skyLabel = h('span');
  const newSky = h('button', { type: 'button', title: 'Another sky' }, 'New sky');
  skyRow.append(skyLabel, newSky);
  const result = h('div', { class: 'f-result' });
  const go = h('button', { type: 'button', class: 'f-go' }, 'Fall');
  const galleryTitle = h('div', { class: 'f-sub' }, 'Landings');
  const gallery = h('ul', { class: 'f-gallery' });
  panel.append(title, intro, keys, skyRow, go, result, galleryTitle, gallery);
  document.body.append(panel);
  dockedGrip(panel, 'snowflakes.fall.size');

  let sky = makeSky(seedFromString(query.get('fall') ?? '') ?? randomSeed());
  const setSky = (s: Sky) => {
    sky = s;
    const id = seedToString(s.seed);
    const fl = freezingLevel(s);
    skyLabel.textContent = `Sky ${id} · top ${degrees(s.tTop)} · ground ${degrees(s.tGround)}${fl ? ` · melts below ${Math.round(fl)} m` : ''}`;
    history.replaceState(history.state, '', `${location.pathname}?fall=${id}${location.hash}`);
  };
  setSky(sky);
  newSky.onclick = () => {
    setSky(makeSky(randomSeed()));
    result.textContent = '';
  };

  let landings = loadGallery();
  const showGallery = () => {
    gallery.replaceChildren();
    galleryTitle.hidden = landings.length === 0;
    for (const l of landings) {
      const li = h('li', { title: `${summary(l.codes).map((r) => regimeLabel(r.regime)).join(' → ')}` });
      if (l.thumb) li.append(h('img', { src: l.thumb, alt: '' }));
      const cap = h('span', {}, `${seedToString(l.sky)} · ${l.seconds.toFixed(0)} s${l.rime > 0.05 ? ` · rime ${Math.round(l.rime * 100)}%` : ''}`);
      li.append(cap);
      li.onclick = () => {
        if (state.flying) return;
        void host.show(l.sky, l.codes, l.rime, l.size);
        describe({ kind: 'snow', landing: l });
      };
      gallery.append(li);
    }
  };
  showGallery();

  // Input: the pointer (or a drag) sets where you drift; arrows too; Space tumbles.
  const input = { px: 0, py: 0, pointer: false, keys: new Set<string>(), tumble: false, tumbleBtn: false };
  canvas.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch' && e.buttons === 0) return;
    input.pointer = true;
    input.px = e.clientX;
    input.py = e.clientY;
  });
  canvas.addEventListener('pointerdown', (e) => {
    input.pointer = true;
    input.px = e.clientX;
    input.py = e.clientY;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointerup', (e) => {
    if (e.pointerType === 'touch') input.pointer = false;
  });
  canvas.addEventListener('pointerleave', () => (input.pointer = false));
  window.addEventListener('keydown', (e) => {
    if (!state.flying) return;
    if (e.key === ' ') {
      input.tumble = true;
      e.preventDefault();
    } else if (/^Arrow|^[wasd]$/.test(e.key)) {
      input.keys.add(e.key);
      e.preventDefault();
    } else if (e.key === 'Escape') abort();
  });
  window.addEventListener('keyup', (e) => {
    if (e.key === ' ') input.tumble = false;
    input.keys.delete(e.key);
  });
  const holdTumble = (on: boolean) => (e: Event) => {
    e.preventDefault();
    input.tumbleBtn = on;
  };
  tumbleBtn.addEventListener('pointerdown', holdTumble(true));
  tumbleBtn.addEventListener('pointerup', holdTumble(false));
  tumbleBtn.addEventListener('pointerleave', holdTumble(false));

  // Motes: specks in the air around you that stream past as you fall.
  const motes = Array.from({ length: 220 }, () => ({ x: (Math.random() - 0.5) * 140, y: (Math.random() - 0.5) * 140, d: 2 + Math.random() * 260 }));

  const state = {
    flying: false,
    x: WRAP / 2,
    y: WRAP / 2,
    z: TOP,
    vx: 0,
    vy: 0,
    growth: 0,
    peak: 0,
    rime: 0,
    breaks: 0,
    spin: 0,
    flash: 0,
    seconds: 0,
    codes: [] as Code[],
    worn: 0, // 0–1: ice lost and not yet regrown, shown as a fading crystal
    w: { t: 0, s: 0 } as WeatherPoint,
    tumbling: false,
    inside: new Set<Kind>(),
  };

  const start = () => {
    host.clear();
    Object.assign(state, {
      flying: true,
      x: WRAP / 2,
      y: WRAP / 2,
      z: TOP,
      vx: 0,
      vy: 0,
      growth: 0.02,
      peak: 0.02,
      rime: 0,
      breaks: 0,
      flash: 0,
      seconds: 0,
      codes: [],
      worn: 0,
      tumbling: false,
    });
    for (const p of sky.pockets) p.hit = false;
    // The crystal nucleates in the air at the top: its first ice.
    state.codes.push(quantize({ t: tempAt(sky, TOP), s: Math.max(S_GROW + 0.1, layerAt(sky, TOP).s) }));
    document.body.classList.add('falling');
    host.begin(sky.seed, state.codes[0]); // the sky also picks the photograph (light, lens)
    last = performance.now();
    requestAnimationFrame(tick);
  };
  go.onclick = start;
  const abort = () => {
    state.flying = false;
    document.body.classList.remove('falling');
    host.wind(null);
    host.clear();
    result.textContent = 'Fall abandoned.';
  };

  // The air at your position: the layer's, changed by the pockets you are in.
  const weather = () => {
    let t = tempAt(sky, state.z);
    let s = layerAt(sky, state.z).s;
    let lift = 0;
    let rimeRate = 0;
    state.inside.clear();
    for (const p of sky.pockets) {
      if (state.z > p.top || state.z < p.top - p.thick) continue;
      const d = Math.hypot(wrap(p.x - state.x), wrap(p.y - state.y));
      if (d > p.r) continue;
      const w = Math.min(1, (p.r - d) / (p.r * 0.3));
      state.inside.add(p.kind);
      if (p.kind === 'mist') s += (Math.min(1, s + 0.45) - s) * w;
      else if (p.kind === 'dry') s += (0.03 - s) * w;
      else if (p.kind === 'warm') {
        t += 7 * w;
        lift += 38 * w;
      } else if (p.kind === 'droplets') {
        rimeRate += 0.14 * w;
        s += (Math.min(1, waterSaturation(t)) - s) * w * 0.5;
      } else if (p.kind === 'flake' && !p.hit) {
        p.hit = true;
        state.breaks++;
        state.flash = 1;
        lose(state.growth * 0.12); // an arm tip snaps off
      }
    }
    return { w: { t, s }, lift, rimeRate };
  };

  // Lost ice: the lattice cannot shrink, so the loss is a debt, regrown before
  // the crystal spreads further (and all of it lost is a raindrop).
  const lose = (amt: number) => {
    state.growth = Math.max(0, state.growth - amt);
  };
  // Gained ice: each PER_BUCKET of new growth commits the next bucket in this air.
  const gain = (w: WeatherPoint, amt: number) => {
    state.growth += amt;
    state.peak = Math.max(state.peak, state.growth);
    let added = false;
    while (state.codes.length < BUCKETS && state.growth >= state.codes.length * PER_BUCKET) {
      state.codes.push(quantize(w));
      added = true;
    }
    if (added) host.commit(state.codes);
  };

  let last = 0;
  const tick = (now: number) => {
    if (!state.flying) return;
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    step(dt);
    draw();
    if (state.flying) requestAnimationFrame(tick);
  };

  const step = (dt: number) => {
    state.seconds += dt;
    state.tumbling = input.tumble || input.tumbleBtn;
    tumbleBtn.setAttribute('aria-pressed', String(state.tumbling));
    // Where you want to drift: from the pointer's offset, or the arrow keys.
    let ax = 0;
    let ay = 0;
    const W = canvas.clientWidth;
    const H = canvas.clientHeight;
    if (input.pointer) {
      const k = Math.min(W, H) * 0.28;
      ax = (input.px - W / 2) / k;
      ay = (input.py - H / 2) / k;
    }
    const key = (a: string, b: string) => (input.keys.has(a) || input.keys.has(b) ? 1 : 0);
    ax += key('ArrowRight', 'd') - key('ArrowLeft', 'a');
    ay += key('ArrowDown', 's') - key('ArrowUp', 'w');
    const len = Math.hypot(ax, ay);
    if (len > 1) {
      ax /= len;
      ay /= len;
    }
    // Tumbling loosens your control and shakes you about.
    const grip = state.tumbling ? 0.35 : 1;
    const jx = state.tumbling ? (Math.random() - 0.5) * 2 : 0;
    const jy = state.tumbling ? (Math.random() - 0.5) * 2 : 0;
    const f = Math.min(1, dt * RESPONSE);
    state.vx += ((ax * grip + jx * 0.6) * MAX_DRIFT - state.vx) * f;
    state.vy += ((ay * grip + jy * 0.6) * MAX_DRIFT - state.vy) * f;
    state.x = (state.x + state.vx * dt + WRAP) % WRAP;
    state.y = (state.y + state.vy * dt + WRAP) % WRAP;

    const { w, lift, rimeRate } = weather();
    state.w = w;
    const vz = (state.tumbling ? TUMBLE_FALL : BASE_FALL) - lift;
    state.z = Math.min(TOP, state.z - vz * dt);
    if (rimeRate > 0) {
      state.rime = Math.min(1, state.rime + rimeRate * dt);
      host.rime(state.rime);
    }
    state.spin += dt * (state.tumbling ? 6 : 0.3);
    state.flash = Math.max(0, state.flash - dt * 2.5);

    if (w.t >= 0) lose(MELT_RATE * (w.t + 0.5) * dt);
    else if (w.s < S_GROW) lose(0.05 * ((S_GROW - w.s) / S_GROW) * dt);
    else gain(w, GROW_RATE * (w.s - S_GROW) * (state.tumbling ? 0.45 : 1) * dt);
    // How much of the committed crystal is currently lost: it fades and blurs.
    const built = Math.max(PER_BUCKET, (state.codes.length - 1) * PER_BUCKET);
    state.worn = Math.max(0, Math.min(1, 1 - state.growth / built));
    const css = document.body.style;
    css.setProperty('--spin', `${state.spin.toFixed(3)}rad`);
    css.setProperty('--worn', state.worn.toFixed(3));
    css.setProperty('--melt', w.t >= 0 ? '1' : '0');
    host.wind({ speed: Math.hypot(vz, state.vx, state.vy) / 95, flutter: state.tumbling ? 1 : 0, pan: state.vx / MAX_DRIFT });

    for (const m of motes) {
      m.d -= vz * dt;
      m.x -= state.vx * dt;
      m.y -= state.vy * dt;
      if (m.d < 2 || Math.abs(m.x) > 90 || Math.abs(m.y) > 90) {
        m.d = 150 + Math.random() * 110;
        m.x = (Math.random() - 0.5) * 140;
        m.y = (Math.random() - 0.5) * 140;
      }
    }

    if (state.growth <= 0 && state.peak > 0.05) return finish({ kind: 'rain', at: state.z });
    if (state.z <= 0) {
      if (state.growth < 0.04) return finish({ kind: 'speck' });
      const landing: Landing = {
        sky: sky.seed,
        codes: padPath(state.codes),
        size: state.codes.length,
        rime: Math.round(state.rime * 100) / 100,
        breaks: state.breaks,
        seconds: state.seconds,
        date: new Date().toISOString().slice(0, 10),
      };
      finish({ kind: 'snow', landing });
    }
  };

  const finish = (o: Outcome) => {
    state.flying = false;
    document.body.classList.remove('falling');
    host.wind(null);
    go.textContent = 'Fall again';
    describe(o);
    if (o.kind !== 'snow') return host.clear();
    const l = o.landing;
    void host.land(l.codes, l.rime, l.size ?? BUCKETS).then(async () => {
      try {
        const bmp = await host.picture(96);
        const oc = new OffscreenCanvas(bmp.width, bmp.height);
        oc.getContext('2d')!.drawImage(bmp, 0, 0);
        bmp.close();
        const blob = await oc.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
        l.thumb = await new Promise<string>((resolve) => {
          const r = new FileReader();
          r.onload = () => resolve(r.result as string);
          r.readAsDataURL(blob);
        });
      } catch {
        // No picture: the landing is kept without one.
      }
      landings = [l, ...landings].slice(0, MAX_GALLERY);
      saveGallery(landings);
      showGallery();
    });
  };

  function describe(o: Outcome) {
    result.replaceChildren();
    if (o.kind === 'rain') {
      result.append(h('p', {}, `Melted away ${Math.round(o.at)} m above the ground: you arrived as a raindrop. Tumble through warm air to cross it faster.`));
      return;
    }
    if (o.kind === 'speck') {
      result.append(h('p', {}, 'Landed as a speck of ice, too small to see: the air was too dry. Look for the white mist of humid air.'));
      return;
    }
    const l = o.landing;
    const path = summary(l.codes).map((r) => regimeLabel(r.regime)).join(' → ');
    result.append(h('p', { class: 'f-landed' }, `Landed as snow after ${l.seconds.toFixed(0)} s.`), h('p', {}, path));
    const notes: string[] = [];
    if (l.rime > 0.05) notes.push(`rimed ${Math.round(l.rime * 100)}% by cloud droplets`);
    if (l.breaks) notes.push(`${l.breaks} collision${l.breaks > 1 ? 's' : ''} with other flakes (each snapped a tip off; aggregates are not drawn)`);
    if (notes.length) result.append(h('p', { class: 'f-note' }, `${notes.join(', ')}.`));
    const a = h('a', { href: host.link(l.sky, l.codes, l.rime, l.size) }, 'Open in Snowflakes');
    result.append(a);
  }

  // Drawing: looking straight down; what is below comes up at you.
  const resize = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(canvas.clientWidth * dpr);
    canvas.height = Math.round(canvas.clientHeight * dpr);
  };
  new ResizeObserver(resize).observe(canvas);

  const draw = () => {
    const dpr = canvas.width / Math.max(1, canvas.clientWidth);
    const W = canvas.clientWidth;
    const H = canvas.clientHeight;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const cx = W / 2;
    const cy = H / 2;
    const F = Math.min(W, H) * 0.6; // focal length in px
    const shake = state.tumbling ? 3 : 0;
    const ox = cx + (Math.random() - 0.5) * shake;
    const oy = cy + (Math.random() - 0.5) * shake;

    // The air you are in, and a glow from the air below.
    const here = airColour(state.w);
    const below = airColour({ t: tempAt(sky, state.z - 300), s: layerAt(sky, Math.max(0, state.z - 300)).s });
    const bg = ctx.createRadialGradient(ox, oy, 0, ox, oy, Math.hypot(W, H) / 2);
    bg.addColorStop(0, rgb(below));
    bg.addColorStop(1, rgb(here));
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // The next layer below: a sheet of its colour rising to meet you.
    const next = sky.layers.find((l) => l.from < state.z - 1);
    if (next && state.z - next.from < 400) {
      const d = state.z - next.from;
      ctx.fillStyle = rgb(airColour({ t: tempAt(sky, next.from - 1), s: layerAt(sky, next.from - 1).s }), 0.35 * (1 - d / 400));
      ctx.fillRect(0, 0, W, H);
    }
    // The ground, in the last few hundred metres.
    if (state.z < 400) {
      ctx.fillStyle = rgb([200, 210, 222], 0.5 * (1 - state.z / 400) ** 2);
      ctx.fillRect(0, 0, W, H);
    }

    // Pockets, far to near.
    const vis: { p: Pocket; d: number; dx: number; dy: number }[] = [];
    for (const p of sky.pockets) {
      const d = state.z - p.top;
      if (d > VIEW_DEPTH || state.z < p.top - p.thick) continue;
      vis.push({ p, d: Math.max(d, 6), dx: wrap(p.x - state.x), dy: wrap(p.y - state.y) });
    }
    vis.sort((a, b) => b.d - a.d);
    for (const { p, d, dx, dy } of vis) {
      const sx = ox + (dx * F) / d;
      const sy = oy + (dy * F) / d;
      const sr = (p.r * F) / d;
      if (sx + sr < 0 || sx - sr > W || sy + sr < 0 || sy - sr > H) continue;
      const near = 1 - Math.min(1, d / VIEW_DEPTH); // far pockets fade into the haze
      const c = POCKET_COLOUR[p.kind];
      if (p.kind === 'flake') {
        if (p.hit) continue;
        drawStar(ctx, sx, sy, Math.max(1.5, sr), 0.4 + 0.6 * near, p.x);
        continue;
      }
      const a = { mist: 0.5, dry: 0.75, warm: 0.45, droplets: 0.5 }[p.kind] * near;
      const g = ctx.createRadialGradient(sx, sy, 0, sx, sy, sr);
      g.addColorStop(0, rgb(c, a));
      g.addColorStop(0.65, rgb(c, a * 0.7));
      g.addColorStop(1, rgb(c, 0));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(sx, sy, sr, 0, Math.PI * 2);
      ctx.fill();
      if (p.kind === 'dry') {
        // A dry hole: clear air, its edge catching a little light.
        ctx.strokeStyle = rgb([160, 190, 220], 0.25 * near);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(sx, sy, sr * 0.8, 0, Math.PI * 2);
        ctx.stroke();
      } else if (p.kind === 'droplets' && sr > 6) {
        const r = mulberry32((p.x * 1000) | 0);
        ctx.fillStyle = rgb([220, 230, 240], 0.6 * near);
        for (let i = 0; i < 14; i++) {
          const ang = r() * Math.PI * 2;
          const rr = Math.sqrt(r()) * sr * 0.75;
          ctx.fillRect(sx + Math.cos(ang) * rr, sy + Math.sin(ang) * rr, 1.5, 1.5);
        }
      }
    }

    // Motes streaming past.
    const vz = state.tumbling ? TUMBLE_FALL : BASE_FALL;
    ctx.strokeStyle = state.inside.has('droplets') ? 'rgba(200,210,225,0.55)' : 'rgba(230,240,255,0.4)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const m of motes) {
      const x1 = ox + (m.x * F) / m.d;
      const y1 = oy + (m.y * F) / m.d;
      const d0 = m.d + vz * 0.04;
      const x0 = ox + (m.x * F) / d0;
      const y0 = oy + (m.y * F) / d0;
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
    }
    ctx.stroke();

    // You are the real crystal, drawn over this canvas by the app (#view, in the middle).
    if (state.flash > 0) {
      ctx.fillStyle = `rgba(255,255,255,${0.35 * state.flash})`;
      ctx.fillRect(0, 0, W, H);
    }
    if (state.w.t >= 0 && state.growth > 0) {
      ctx.fillStyle = 'rgba(255,120,40,0.12)';
      ctx.fillRect(0, 0, W, H);
    }

    drawAltimeter(W, H);
    const where = [...state.inside].filter((k) => k !== 'flake');
    const doing =
      state.w.t >= 0
        ? 'melting'
        : state.w.s < S_GROW
          ? 'sublimating'
          : `growing: ${regimeLabel(shapeAt(state.w))}`;
    readout.textContent = `${Math.round(state.z)} m · ${degrees(state.w.t)} · humidity ${state.w.s.toFixed(2)} · ${doing}${where.length ? ` · in ${where.map((k) => (k === 'warm' ? 'an updraft' : k === 'dry' ? 'dry air' : k)).join(', ')}` : ''} · size ${Math.round(state.growth * 100)}${state.rime > 0.01 ? ` · rime ${Math.round(state.rime * 100)}%` : ''}`;
    hint.textContent = state.seconds < 6 ? 'Drift with the pointer or arrows · hold Space to tumble · Esc to stop' : '';
  };

  // The column on the right: layers by colour, the freezing level, and you.
  const drawAltimeter = (W: number, H: number) => {
    const x = W - 34;
    const top = 70;
    const bottom = H - 90;
    const y = (z: number) => bottom - (z / TOP) * (bottom - top);
    for (let z = 0; z < TOP; z += 25) {
      ctx.fillStyle = rgb(airColour({ t: tempAt(sky, z), s: layerAt(sky, z).s }), 0.9);
      ctx.fillRect(x, y(z + 25), 12, y(z) - y(z + 25) + 0.5);
    }
    ctx.strokeStyle = 'rgba(160,190,220,0.4)';
    ctx.strokeRect(x - 0.5, top - 0.5, 13, bottom - top + 1);
    ctx.font = '10px ui-sans-serif, system-ui, sans-serif';
    ctx.fillStyle = 'rgba(207,224,240,0.8)';
    ctx.textAlign = 'right';
    ctx.fillText(degrees(sky.tTop), x - 4, top + 8);
    ctx.fillText(degrees(sky.tGround), x - 4, bottom);
    const fl = freezingLevel(sky);
    if (fl) {
      ctx.strokeStyle = 'rgba(255,150,70,0.9)';
      ctx.beginPath();
      ctx.moveTo(x - 3, y(fl));
      ctx.lineTo(x + 15, y(fl));
      ctx.stroke();
      ctx.fillStyle = 'rgba(255,170,100,0.9)';
      ctx.fillText('0 °C', x - 4, y(fl) + 3);
    }
    ctx.fillStyle = '#eaf4ff';
    ctx.beginPath();
    ctx.moveTo(x + 16, y(state.z));
    ctx.lineTo(x + 24, y(state.z) - 5);
    ctx.lineTo(x + 24, y(state.z) + 5);
    ctx.fill();
  };
}

function drawStar(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, a: number, phase: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(phase);
  ctx.strokeStyle = `rgba(240,248,255,${a})`;
  ctx.lineWidth = Math.max(1, r * 0.12);
  ctx.beginPath();
  for (let i = 0; i < 3; i++) {
    const ang = (i * Math.PI) / 3;
    ctx.moveTo(-Math.cos(ang) * r, -Math.sin(ang) * r);
    ctx.lineTo(Math.cos(ang) * r, Math.sin(ang) * r);
  }
  ctx.stroke();
  ctx.restore();
}
