// Today's flake over a place, a prototype: the forecast's temperature and
// humidity at each height say where ice can grow in the cloud above, which
// becomes a steered flake's weather path, from the top of that layer down. Then
// the flake falls on through the air below: it reaches the ground as snow, or it
// melts on the way and arrives as rain. Forecasts from Open-Meteo (no key).

import { S_FULL, T_RANGE, iceExcess, mulberry32 } from './params';
import { BUCKETS, S_RANGE, quantize, type Code } from './steer';
import { dockedGrip } from './grip';

/** What the prototype needs from the app. */
export interface SkyHost {
  /** Fades to this steered flake and grows it. */
  show(seed: number, codes: Code[]): void;
  /** Fades the flake out and leaves the sky empty. */
  clear(): void;
}

export interface Place {
  name: string;
  lat: number;
  lon: number;
}

const LEVELS = [1000, 975, 950, 925, 900, 850, 800, 700, 600, 500, 400, 300, 250, 200]; // hPa
const NUCLEATE = -8; // °C: ice must start somewhere at least this cold
// °C: colder air grows columns and needles, which the 2D model cannot; a flake
// seeded up there starts its plate where the air first reaches this.
const PLATES_FROM = -25;
const WET_SNOW_DEPTH = 250; // m of above-freezing air a flake survives, partly melted

/** One forecast hour's air column, from the ground up. */
interface Layer {
  z: number; // m above sea level
  t: number; // °C
  excess: number; // g/m³ beyond ice saturation (negative: too dry for ice)
}
interface Hour {
  time: string; // local, "2026-12-08T14:00"
  column: Layer[];
}
interface Sounding {
  place: Place;
  elevation: number;
  today: string; // local date
  hours: Hour[];
}

export type Fate =
  | { kind: 'snow' }
  | { kind: 'wet'; depth: number }
  | { kind: 'rain'; meltAt: number }
  | { kind: 'freezing'; meltAt: number };

export interface Reading {
  hour: Hour;
  /** Where the flake grew as a plate, top and bottom, and the top of the ice cloud it fell from: indexes into hour.column. */
  top: number;
  bottom: number;
  cloudTop: number;
  codes: Code[];
  fate: Fate;
}

// Recent days and the days ahead come from the forecast API, which keeps about
// three months back. Older days come from the Historical Forecast API: the same
// forecasts as they were run, kept since its height data starts, but slower to
// read (several seconds for days nobody asked for lately).
const API = 'https://api.open-meteo.com/v1/forecast';
const ARCHIVE = 'https://historical-forecast-api.open-meteo.com/v1/forecast';
/** Days back the forecast API serves (it allows 92; a margin for time zones). */
const RECENT = 88;
export const isArchived = (from: string, today: string) => from < addDays(today, -RECENT);
/** The first full day with the heights this needs (earlier days lack them). */
export const FIRST_DAY = '2021-03-24';
/** How far ahead the picker goes: forecasts further out say little about one hour's cloud. */
const AHEAD = 2;
/** Days fetched around the one asked for, so stepping by a day rarely waits. */
const WINDOW = 3;

export const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T12:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const clampDay = (d: string, lo: string, hi: string) => (d < lo ? lo : d > hi ? hi : d);

/** The air columns over a place, hourly, from `from` to `to` (local dates). */
export async function fetchSounding(place: Place, from: string, to: string, archived: boolean): Promise<Sounding> {
  const vars = LEVELS.flatMap((l) => [`temperature_${l}hPa`, `relative_humidity_${l}hPa`, `geopotential_height_${l}hPa`]);
  const url =
    `${archived ? ARCHIVE : API}?latitude=${place.lat.toFixed(3)}&longitude=${place.lon.toFixed(3)}` +
    `&hourly=temperature_2m,${vars.join(',')}&start_date=${from}&end_date=${to}&timezone=auto`;
  const r = await fetch(url);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.reason ?? `forecast: HTTP ${r.status}`);
  const H = j.hourly as Record<string, (number | null)[]> & { time: string[] };
  const elevation = j.elevation as number;
  const hours: Hour[] = H.time.map((time, i) => {
    const column: Layer[] = [];
    const t2 = H.temperature_2m[i];
    if (t2 !== null) column.push({ z: elevation + 2, t: t2, excess: -1 });
    for (const l of LEVELS) {
      const z = H[`geopotential_height_${l}hPa`][i];
      const t = H[`temperature_${l}hPa`][i];
      const rh = H[`relative_humidity_${l}hPa`][i];
      // Levels below the ground (high pressure over mountains) are extrapolated: skip them.
      if (z === null || t === null || rh === null || z <= elevation + 2) continue;
      column.push({ z, t, excess: iceExcess(t, rh) });
    }
    return { time, column };
  });
  const today = new Date(Date.now() + (j.utc_offset_seconds as number) * 1000).toISOString().slice(0, 10);
  return { place, elevation, today, hours };
}

/**
 * Where ice grows in one hour's column: the deepest run of levels below
 * freezing and above ice saturation that reaches cold enough for ice to start.
 */
type Growth = { top: number; bottom: number; cloudTop: number; depth: number };
function growthLayer(col: Layer[]): Growth | null {
  let best: Growth | null = null;
  // Each level stands for the air halfway to its neighbours.
  const span = (i: number) => ((col[i + 1]?.z ?? col[i].z) - (col[i - 1]?.z ?? col[i].z)) / 2;
  for (let i = 1; i < col.length; i++) {
    if (!(col[i].t < 0 && col[i].excess > 0)) continue;
    let j = i;
    while (j + 1 < col.length && col[j + 1].t < 0 && col[j + 1].excess > 0) j++;
    let depth = 0;
    let cold = false;
    let top = -1; // the highest level warm enough for plates
    for (let k = i; k <= j; k++) {
      cold ||= col[k].t <= NUCLEATE;
      if (col[k].t >= PLATES_FROM) {
        depth += span(k);
        top = k;
      }
    }
    if (cold && top >= 0 && (!best || depth > best.depth)) best = { top, bottom: i, cloudTop: j, depth };
    i = j;
  }
  return best;
}

/** The flake's fall from the growth layer to the ground. */
function fall(col: Layer[], bottom: number): Fate {
  let warm = 0;
  let meltAt: number | null = null;
  for (let k = bottom; k > 0; k--) {
    const [a, b] = [col[k], col[k - 1]]; // a above b
    if (a.t <= 0 && b.t <= 0) continue;
    // The part of this slab above freezing, with the temperature linear in height.
    const zero = a.t === b.t ? b.z : a.z + ((b.z - a.z) * (0 - a.t)) / (b.t - a.t);
    const from = a.t > 0 ? a.z : zero;
    const to = b.t > 0 ? b.z : zero;
    warm += from - to;
    meltAt ??= from;
  }
  if (meltAt === null) return { kind: 'snow' };
  if (warm < WET_SNOW_DEPTH) return { kind: 'wet', depth: warm };
  return col[0].t <= 0 ? { kind: 'freezing', meltAt } : { kind: 'rain', meltAt };
}

/** The growth layer as a weather path, from its top (the flake's centre) down. */
function pathFor(col: Layer[], top: number, bottom: number): Code[] {
  const zTop = col[top].z;
  const zBot = col[bottom].z;
  const at = (z: number) => {
    let k = bottom;
    while (k < top && col[k + 1].z < z) k++;
    const [a, b] = [col[k], col[Math.min(k + 1, top)]];
    const f = b.z === a.z ? 0 : (z - a.z) / (b.z - a.z);
    return { t: a.t + (b.t - a.t) * f, excess: a.excess + (b.excess - a.excess) * f };
  };
  const point = (z: number) => {
    const w = at(z);
    // Colder than the model's range grows columns in nature; here, the coldest plates.
    const t = Math.min(T_RANGE[1], Math.max(T_RANGE[0], w.t));
    const s = Math.min(S_RANGE[1], Math.max(S_RANGE[0], w.excess / S_FULL));
    return { t, s };
  };
  // The path is kept against radius, and a crystal falling at a steady speed
  // grows faster the more vapour there is: roughly in proportion to it. So the
  // humid part of the fall makes most of the flake and a dry stretch only a rim.
  const STEPS = 400;
  const fine = Array.from({ length: STEPS + 1 }, (_, i) => point(zTop + ((zBot - zTop) * i) / STEPS));
  const grown = [0];
  for (let i = 1; i <= STEPS; i++) grown.push(grown[i - 1] + (fine[i - 1].s + fine[i].s) / 2);
  const total = grown[STEPS];
  let k = 0;
  return Array.from({ length: BUCKETS }, (_, i) => {
    const want = (total * i) / (BUCKETS - 1);
    while (k < STEPS - 1 && grown[k + 1] < want) k++;
    const f = (want - grown[k]) / (grown[k + 1] - grown[k] || 1);
    const [a, b] = [fine[k], fine[k + 1]];
    return quantize({ t: a.t + (b.t - a.t) * f, s: a.s + (b.s - a.s) * f });
  });
}

/** A day's flake: the hour whose growth layer is deepest. Null: no ice grew all day. */
export function readDay(hours: Hour[]): Reading | null {
  let best: (Reading & { depth: number }) | null = null;
  for (const hour of hours) {
    const g = growthLayer(hour.column);
    if (!g || (best && g.depth <= best.depth)) continue;
    best = { hour, ...g, codes: pathFor(hour.column, g.top, g.bottom), fate: fall(hour.column, g.bottom) };
  }
  return best;
}

/** The seed (light and lens) for a place and day: the same for everyone. */
export function skySeed(place: Place, day: string): number {
  let h = 0x811c9dc5;
  for (const c of `${day}|${place.lat.toFixed(2)},${place.lon.toFixed(2)}`) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193);
  return Math.floor(mulberry32(h)() * 2 ** 32) >>> 0;
}

async function geocode(name: string): Promise<Place | null> {
  const r = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=1&format=json`);
  if (!r.ok) throw new Error(`place search: HTTP ${r.status}`);
  const hit = (await r.json()).results?.[0];
  if (!hit) return null;
  return { name: [hit.name, hit.country].filter(Boolean).join(', '), lat: hit.latitude, lon: hit.longitude };
}

/**
 * The device's place, named by a reverse lookup (BigDataCloud's keyless browser
 * endpoint; Open-Meteo has none). Coordinates are rounded to 0.01° (about a km)
 * before they leave the browser. If the lookup fails it is just "My location".
 */
async function here(): Promise<Place> {
  const pos = await new Promise<GeolocationPosition>((resolve, reject) =>
    navigator.geolocation.getCurrentPosition(resolve, (e) => reject(new Error(e.message || 'location unavailable')), {
      timeout: 15000,
      maximumAge: 3_600_000,
    }),
  );
  const lat = Math.round(pos.coords.latitude * 100) / 100;
  const lon = Math.round(pos.coords.longitude * 100) / 100;
  let name = 'My location';
  try {
    const r = await fetch(`https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lon}&localityLanguage=en`);
    const j = await r.json();
    const town = j.city || j.locality || j.principalSubdivision;
    if (town) name = [town, j.countryName].filter(Boolean).join(', ');
  } catch {
    /* keep the plain name */
  }
  return { name, lat, lon };
}

const PRAGUE: Place = { name: 'Prague, Czechia', lat: 50.088, lon: 14.421 };
const STORE = 'sky-place';

const h = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text = '') => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text) e.textContent = text;
  return e;
};
const km = (z: number) => `${(z / 1000).toFixed(1)} km`;
const deg = (t: number) => `${String(Math.round(t)).replace('-', '−')} °C`;
const SVG = 'http://www.w3.org/2000/svg';

/** The air column as a small chart: temperature against height. */
function drawSounding(svg: SVGSVGElement, hour: Hour | null, r: Reading | null, elevation: number) {
  const W = 300, H = 190, L = 30, B = 16, T = 6, R = 6;
  const zMax = 12000;
  const x = (t: number) => L + ((t + 60) / 90) * (W - L - R);
  const y = (z: number) => H - B - (z / zMax) * (H - B - T);
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  const parts: string[] = [];
  const line = (x1: number, y1: number, x2: number, y2: number, cls: string) =>
    parts.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" class="${cls}"/>`);
  const text = (tx: number, ty: number, s: string, cls = 'ax') => parts.push(`<text x="${tx}" y="${ty}" class="${cls}">${s}</text>`);
  for (let t = -60; t <= 30; t += 20) {
    line(x(t), T, x(t), H - B, t === 0 ? 'zero' : 'grid');
    text(x(t), H - 4, deg(t).replace(' °C', '°'));
  }
  for (let z = 0; z <= zMax; z += 3000) {
    line(L, y(z), W - R, y(z), 'grid');
    text(L - 14, y(z) + 3, `${z / 1000} km`);
  }
  if (r) {
    const c = r.hour.column;
    parts.push(`<rect x="${L}" y="${y(c[r.top].z)}" width="${W - L - R}" height="${Math.max(2, y(c[r.bottom].z) - y(c[r.top].z))}" class="grow"/>`);
    if (r.fate.kind === 'rain' || r.fate.kind === 'freezing') {
      line(L, y(r.fate.meltAt), W - R, y(r.fate.meltAt), 'melt');
      text(W - R - 2, y(r.fate.meltAt) - 3, 'melts', 'ax end');
    }
  }
  if (hour) {
    const pts = hour.column.filter((l) => l.z <= zMax).map((l) => `${x(l.t).toFixed(1)},${y(l.z).toFixed(1)}`);
    parts.push(`<polyline points="${pts.join(' ')}" class="temp"/>`);
    for (const l of hour.column.slice(1)) {
      if (l.z <= zMax) parts.push(`<circle cx="${x(l.t)}" cy="${y(l.z)}" r="2.2" class="${l.excess > 0 ? 'ice' : 'dry'}"/>`);
    }
  }
  parts.push(`<rect x="${L}" y="${y(elevation)}" width="${W - L - R}" height="${H - B - y(elevation)}" class="ground"/>`);
  svg.innerHTML = parts.join('');
}

/**
 * A month calendar in the panel's style (the browser's own date popup can't be
 * styled): ‹ › step months, « » years, and days outside the range are disabled.
 */
function calendar(pick: (d: string) => void) {
  const el = h('div', { class: 's-cal', role: 'dialog', 'aria-label': 'Pick a day' });
  el.hidden = true;
  let month = ''; // "YYYY-MM"
  let range = { lo: '', hi: '', chosen: '', today: '' };
  const shift = (m: string, n: number) => {
    const [y, mo] = m.split('-').map(Number);
    const k = y * 12 + mo - 1 + n;
    return `${Math.floor(k / 12)}-${String((k % 12) + 1).padStart(2, '0')}`;
  };
  const draw = () => {
    const [y, mo] = month.split('-').map(Number);
    const first = new Date(Date.UTC(y, mo - 1, 1));
    const len = new Date(Date.UTC(y, mo, 0)).getUTCDate();
    const lead = (first.getUTCDay() + 6) % 7; // weeks start on Monday
    el.textContent = '';
    const head = h('div', { class: 'c-head' });
    const nav = (label: string, n: number, name: string) => {
      const b = h('button', { type: 'button', 'aria-label': name }, label);
      const to = shift(month, n);
      b.disabled = to > range.hi.slice(0, 7) || to < range.lo.slice(0, 7);
      b.onclick = () => {
        month = to;
        draw();
      };
      return b;
    };
    const title = h('span', { class: 'c-title' }, first.toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' }));
    head.append(nav('«', -12, 'Previous year'), nav('‹', -1, 'Previous month'), title, nav('›', 1, 'Next month'), nav('»', 12, 'Next year'));
    const grid = h('div', { class: 'c-grid' });
    for (let i = 0; i < 7; i++) {
      const wd = new Date(Date.UTC(2024, 0, 1 + i)).toLocaleDateString(undefined, { weekday: 'narrow', timeZone: 'UTC' });
      grid.append(h('span', { class: 'c-wd' }, wd));
    }
    for (let i = 0; i < lead; i++) grid.append(h('span'));
    for (let n = 1; n <= len; n++) {
      const d = `${month}-${String(n).padStart(2, '0')}`;
      const b = h('button', { type: 'button' }, String(n));
      b.disabled = d < range.lo || d > range.hi;
      if (d === range.chosen) b.classList.add('on');
      if (d === range.today) b.classList.add('today');
      b.onclick = () => pick(d);
      grid.append(b);
    }
    const foot = h('div', { class: 'c-foot' });
    const todayBtn = h('button', { type: 'button' }, 'Today');
    todayBtn.onclick = () => pick(range.today);
    foot.append(todayBtn);
    el.append(head, grid, foot);
  };
  return {
    el,
    open(chosen: string, lo: string, hi: string, today: string) {
      range = { lo, hi, chosen, today };
      month = chosen.slice(0, 7);
      draw();
      (el.querySelector('.on') as HTMLElement | null)?.focus();
    },
  };
}

export function initSky(host: SkyHost, query: URLSearchParams) {
  document.body.classList.add('sky');
  const panel = h('div', { id: 'skypanel' });
  document.body.append(panel);
  dockedGrip(panel, 'snowflakes.sky.size');

  const form = h('form', { class: 's-place' });
  const input = h('input', { type: 'search', placeholder: 'City or place', 'aria-label': 'Place', enterkeyhint: 'search' });
  const findBtn = h('button', { type: 'submit' }, 'Find');
  const hereBtn = h('button', { type: 'button', title: 'Use my location' }, 'Here');
  form.append(input, findBtn, hereBtn);
  const placeEl = h('div', { class: 's-title' });
  const days = h('div', { class: 's-days' });
  const prev = h('button', { 'aria-label': 'Previous day' }, '‹');
  const dayEl = h('button', { class: 's-day', type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', title: 'Pick a day' });
  const cal = calendar((d) => {
    closeCal();
    go(place, d);
  });
  const nextBtn = h('button', { 'aria-label': 'Next day' }, '›');
  days.append(prev, dayEl, nextBtn);
  const closeCal = () => {
    cal.el.hidden = true;
    dayEl.setAttribute('aria-expanded', 'false');
  };
  dayEl.onclick = () => {
    if (!cal.el.hidden) return closeCal();
    cal.open(day, FIRST_DAY, lastDay(), today());
    cal.el.hidden = false;
    dayEl.setAttribute('aria-expanded', 'true');
  };
  cal.el.onkeydown = (e) => {
    if (e.key === 'Escape') {
      closeCal();
      dayEl.focus();
    }
  };
  document.addEventListener('pointerdown', (e) => {
    if (!cal.el.hidden && !cal.el.contains(e.target as Node) && !dayEl.contains(e.target as Node)) closeCal();
  });
  const svg = document.createElementNS(SVG, 'svg') as SVGSVGElement;
  svg.classList.add('s-sounding');
  const legend = h('div', { class: 's-legend' });
  legend.innerHTML =
    '<span class="k-ice"></span>humid enough for ice <span class="k-dry"></span>too dry <span class="k-grow"></span>where it grew';
  const story = h('div', { class: 's-story' });
  const note = h('div', { class: 's-note' }, `Forecast: Open-Meteo, from ${FIRST_DAY.slice(0, 4)}. Past days are the forecast as it was run, not observations.`);
  panel.append(form, placeEl, days, cal.el, svg, legend, story, note);

  let place: Place = PRAGUE;
  const lat = Number(query.get('lat'));
  const lon = Number(query.get('lon'));
  if (query.has('lat') && Number.isFinite(lat) && Number.isFinite(lon)) place = { name: query.get('place') || `${lat.toFixed(2)}, ${lon.toFixed(2)}`, lat, lon };
  else {
    try {
      const saved = JSON.parse(localStorage.getItem(STORE) ?? 'null') as Place | null;
      if (saved && Number.isFinite(saved.lat)) place = saved;
    } catch {
      /* no saved place */
    }
  }
  let sounding: Sounding | null = null;
  let day = query.get('day') ?? '';
  let token = 0; // the latest request wins

  // The place's today before any forecast has said its time zone: the browser's.
  const localToday = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
  const today = () => sounding?.today ?? localToday();
  const lastDay = () => addDays(today(), AHEAD);
  const dayLabel = (d: string) => {
    const off = Math.round((Date.parse(d) - Date.parse(today())) / 86_400_000);
    const at = new Date(`${d}T12:00Z`);
    const word = off === 0 ? 'Today' : off === -1 ? 'Yesterday' : off === 1 ? 'Tomorrow' : at.toLocaleDateString(undefined, { weekday: 'short', timeZone: 'UTC' });
    const sameYear = d.slice(0, 4) === today().slice(0, 4);
    return `${word} · ${at.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }), timeZone: 'UTC' })}`;
  };

  const syncUrl = () => {
    const q = new URLSearchParams(location.search);
    q.set('sky', '');
    q.set('lat', place.lat.toFixed(3));
    q.set('lon', place.lon.toFixed(3));
    q.set('place', place.name);
    if (day && day !== today()) q.set('day', day);
    else q.delete('day');
    history.replaceState(history.state, '', `${location.pathname}?${q.toString().replace('sky=&', 'sky&')}${location.hash}`);
  };

  const render = () => {
    if (!sounding) return;
    prev.disabled = day <= FIRST_DAY;
    nextBtn.disabled = day >= lastDay();
    dayEl.textContent = dayLabel(day);
    syncUrl();
    const hours = sounding.hours.filter((x) => x.time.startsWith(day));
    const r = readDay(hours);
    if (hours.length && hours.every((x) => x.column.length < 2)) {
      document.body.classList.add('sky-empty');
      drawSounding(svg, null, null, sounding.elevation);
      story.textContent = 'No heights stored for this day.';
      host.clear();
      return;
    }
    document.body.classList.toggle('sky-empty', !r); // nothing on the canvas to describe, save or share
    const where = place.name.split(',')[0];
    if (!r) {
      drawSounding(svg, hours[12] ?? hours[0] ?? null, null, sounding.elevation);
      story.textContent = `No flake: all day, no cloud over ${where} was both cold and humid enough for ice to grow.`;
      host.clear();
      return;
    }
    drawSounding(svg, r.hour, r, sounding.elevation);
    const c = r.hour.column;
    const seeded =
      r.cloudTop > r.top ? `Ice fell from cloud tops at ${km(c[r.cloudTop].z)} (${deg(c[r.cloudTop].t)}). This flake grew` : 'Grew';
    const grew =
      r.top === r.bottom
        ? `${seeded} at ${km(c[r.top].z)}, ${deg(c[r.top].t)}`
        : `${seeded} from ${km(c[r.top].z)} (${deg(c[r.top].t)}) down to ${km(c[r.bottom].z)} (${deg(c[r.bottom].t)})`;
    const fell = {
      snow: `and reached ${where} as snow.`,
      wet: `and reached ${where} as wet snow, half melted in a thin warm layer.`,
      rain: `then melted at ${r.fate.kind === 'rain' ? km(r.fate.meltAt) : ''} and reached ${where} as rain.`,
      freezing: `then melted at ${r.fate.kind === 'freezing' ? km(r.fate.meltAt) : ''} and refroze near the ground: freezing rain or sleet in ${where}.`,
    }[r.fate.kind];
    story.textContent = `${grew}, at ${r.hour.time.slice(11, 16)}, ${fell}`;
    host.show(skySeed(place, day), r.codes);
  };

  /** Shows `d` at place `p`, fetching the days around it unless they are already here. */
  const go = async (p: Place, d: string) => {
    const mine = ++token;
    const moved = p !== place || !sounding;
    place = p;
    placeEl.textContent = p.name;
    day = clampDay(d || today(), FIRST_DAY, lastDay());
    if (!moved && sounding!.hours.some((x) => x.time.startsWith(day))) return render();
    dayEl.textContent = dayLabel(day);
    try {
      // The browser's today can be a day off the place's: fetch a day either side of the window.
      const from = clampDay(addDays(day, -WINDOW), FIRST_DAY, day);
      const archived = isArchived(from, today());
      story.textContent = archived ? 'Reading the forecast archive… (a few seconds)' : 'Reading the forecast…';
      const s = await fetchSounding(p, from, addDays(day, d ? WINDOW : AHEAD + 1), archived);
      if (mine !== token) return;
      sounding = s;
      if (!d) day = s.today;
      day = clampDay(day, FIRST_DAY, lastDay());
      localStorage.setItem(STORE, JSON.stringify(p));
      render();
    } catch (err) {
      if (mine === token) story.textContent = `Could not read the forecast (${(err as Error).message}).`;
    }
  };
  /** Another place, same day: today stays today in the new place's time zone. */
  const load = (p: Place) => go(p, day === today() ? '' : day);

  form.onsubmit = async (e) => {
    e.preventDefault();
    const name = input.value.trim();
    if (!name) return;
    story.textContent = 'Finding the place…';
    try {
      const p = await geocode(name);
      if (p) {
        input.value = '';
        await load(p);
      } else story.textContent = `No place called “${name}”.`;
    } catch (err) {
      story.textContent = `Could not search (${(err as Error).message}).`;
    }
  };
  hereBtn.onclick = async () => {
    story.textContent = 'Finding where you are…';
    try {
      await load(await here());
    } catch (err) {
      story.textContent = `No location (${(err as Error).message}).`;
    }
  };
  prev.onclick = () => go(place, addDays(day, -1));
  nextBtn.onclick = () => go(place, addDays(day, 1));

  return go(place, day);
}
