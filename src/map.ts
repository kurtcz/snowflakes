// Morphology map, a prototype (idea 9): the Nakaya diagram drawn with real
// flakes. A grid of small lattices, warm air on the left as in the corner
// diagram, humidity rising upwards; each cell grows the flake its constant
// weather makes (a steered flake whose path never moves). Drag a box to zoom
// into a region and regrow it at finer steps; click a cell to grow it full size.
//
// Cells grow one after another on the app's one lattice, not in one batched
// dispatch: at the map's lattice size a cell takes a fraction of a second, and
// coarse cells come first so the whole diagram shows early.
//
// The whole diagram in its default light comes grown with the build
// (scripts/pregen.mjs, src/built.ts): the grid snaps to one of MAP_PRESETS so
// every window shows cells that were grown there. Other tiles grown here are
// kept in the browser's Cache Storage, so a second visit draws them at once.
// Cells in the column band show the column, needle or hollow column their
// weather grows (src/column.ts, ray-marched; no lattice needed), cached alike.

import { S_FULL, T_RANGE, waterSaturation, seedFromString, seedToString, randomSeed, type WeatherPoint } from './params';
import { builtImage, toWebp } from './built';
import { COLUMN_LOOK, constantColumn, describe as describeColumn } from './column';
import { COLUMN_BAND, S_RANGE, dequantize, quantize, regimeLabel, shapeAt, steerTable, type Code } from './steer';

export interface MapHost {
  /** Grows a constant-weather flake off screen and returns a square picture of it, `px` wide. */
  growTile(seed: number, code: Code, n: number, px: number): Promise<ImageBitmap>;
  /** Grows the flake full size on the canvas, under the map. */
  open(seed: number, code: Code): void;
  /** Back to the map: the canvas stops. */
  close(): void;
  /** The link that regrows the open flake in the demo. */
  link(): string;
  save(blob: Blob, name: string): Promise<void>;
  backend: string;
}

/** The part of the diagram on screen: temperatures warm → cold (left → right), humidity low → high. */
interface Range {
  tWarm: number;
  tCold: number;
  sLo: number;
  sHi: number;
}

const FULL: Range = { tWarm: T_RANGE[1], tCold: T_RANGE[0], sLo: S_RANGE[0], sHi: S_RANGE[1] };
// Below these spans neighbouring cells would share a quantised weather point.
const MIN_T = 1;
const MIN_S = 0.05;
export const TILE_N = 256; // lattice per cell: small enough for ~0.2 s a flake, big enough to branch
const CELL_PX = 104; // target cell size (CSS px)
const MARGIN = { l: 58, r: 18, t: 54, b: 40 };
export const DEFAULT_SEED = 0x2a6f17c3; // light and lens for every cell: a cool blue backlight
/** Pixel width of the tiles grown with the build: sharp enough for a 150 px cell at 2×. */
export const BUILT_PX = 256;
/**
 * The grids (columns × rows) the map may use; the window picks the nearest.
 * Each is grown with the build for the whole diagram, so add one only with
 * its cost in mind (columns × rows flakes, about a second each).
 * Phone portrait and landscape, tablet portrait, small and large laptops, wide screens.
 */
export const MAP_PRESETS: readonly (readonly [number, number])[] = [
  [3, 6],
  [7, 3],
  [7, 8],
  [9, 6],
  [12, 6],
  [14, 7],
  [16, 9],
];
const CACHE_MAX = 600;

// Kept tiles: Cache Storage, one entry per light, weather and lattice, named
// after exactly what grows the cell (its GPU parameters), so a change to the
// shape ladder regrows it. Bump TILE_VERSION when the look changes some other
// way (lighting, shaders, cropping). A kept tile is redrawn at any size; it is
// regrown only when the screen now wants it much sharper than it was kept.
const TILE_VERSION = 1;
const TILE_STORE = 'map-tiles';
const STORE_MAX = 3000; // entries; the oldest go first
const SHARP_ENOUGH = 0.8; // a kept tile this fraction of the wanted size still serves

function paramsHash(code: Code): string {
  let h = 0x811c9dc5 ^ TILE_VERSION;
  for (const v of new Uint32Array(steerTable([code], true).buffer, 0, 8)) h = Math.imul(h ^ v, 0x01000193);
  return (h >>> 0).toString(36);
}

/** A column cell's name part: the crystal's proportions and the column renderer's look (src/column.ts), not the lattice's. */
function columnHash(code: Code): string | null {
  const x = constantColumn(code);
  if (!x) return null;
  let h = 0x811c9dc5 ^ TILE_VERSION ^ (COLUMN_LOOK << 8);
  for (const v of [x.a, x.c, x.hollow]) h = Math.imul(h ^ Math.round(v * 1e4), 0x01000193);
  return `c${(h >>> 0).toString(36)}`;
}

/** A tile's name: its light, weather, lattice and growth parameters (a column's: its crystal). */
export const tileName = (seed: number, code: Code) => `${seed.toString(36)}-${code}-${TILE_N}-${columnHash(code) ?? paramsHash(code)}`;

/** The weather in the middle of cell (i, j) of a cols × rows grid over `r`. */
const gridWeather = (r: Range, cols: number, rows: number, i: number, j: number): WeatherPoint => ({
  t: r.tWarm + ((i + 0.5) / cols) * (r.tCold - r.tWarm),
  s: r.sHi - ((j + 0.5) / rows) * (r.sHi - r.sLo),
});

/** The codes of the whole diagram at a preset grid: what the build grows. */
export const fullViewCodes = (cols: number, rows: number): Code[] =>
  Array.from({ length: cols * rows }, (_, k) => quantize(gridWeather(FULL, cols, rows, k % cols, Math.floor(k / cols))));

/** The preset grid nearest (by ratio) to the one the window would fit. */
const nearestPreset = (cols: number, rows: number) => {
  const d = ([c, r]: readonly [number, number]) => Math.log(c / cols) ** 2 + Math.log(r / rows) ** 2;
  return MAP_PRESETS.reduce((a, b) => (d(b) < d(a) ? b : a));
};

/** The persistent tile store; every call is best effort (no Cache Storage, private mode, quota). */
function tileStore() {
  const open = 'caches' in globalThis ? caches.open(TILE_STORE).catch(() => null) : Promise.resolve(null);
  const url = (seed: number, code: Code) =>
    new URL(`/__map-tiles/v${TILE_VERSION}/${tileName(seed, code)}`, location.origin).href;
  // Old versions, and trimming to STORE_MAX, once per visit and off the critical path.
  void open.then(async (c) => {
    if (!c) return;
    const keys = await c.keys();
    const stale = keys.filter((r) => !r.url.includes(`/__map-tiles/v${TILE_VERSION}/`));
    const fresh = keys.filter((r) => !stale.includes(r));
    for (const r of [...stale, ...fresh.slice(0, Math.max(0, fresh.length - STORE_MAX))]) void c.delete(r);
  }).catch(() => {});
  return {
    /** A kept tile at least `SHARP_ENOUGH` of `px` wide, or null. */
    async get(seed: number, code: Code, px: number): Promise<ImageBitmap | null> {
      try {
        const res = await (await open)?.match(url(seed, code));
        if (!res || Number(res.headers.get('x-px')) < px * SHARP_ENOUGH) return null;
        return await createImageBitmap(await res.blob());
      } catch {
        return null;
      }
    },
    async put(seed: number, code: Code, bmp: ImageBitmap) {
      try {
        const blob = await toWebp(bmp); // copies the bitmap before waiting: the memory cache may close it later
        const c = await open;
        if (!c) return;
        await c.put(url(seed, code), new Response(blob, { headers: { 'content-type': blob.type, 'x-px': String(bmp.width) } }));
      } catch {
        /* a tile that isn't kept is grown again next time */
      }
    },
  };
}

const h = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text = '') => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text) e.textContent = text;
  return e;
};
const minus = (s: string) => s.replace('-', '−');
const degrees = (t: number, digits = 0) => `${minus(t.toFixed(digits))} °C`;
const grams = (s: number, digits = 2) => `${(s * S_FULL).toFixed(digits)} g/m³`;

function parseRange(q: URLSearchParams): Range {
  const pair = (key: string) => (q.get(key) ?? '').split(',').map(Number);
  const [a, b] = pair('t');
  const [c, d] = pair('s');
  const r = { ...FULL };
  if (Number.isFinite(a) && Number.isFinite(b) && q.has('t')) {
    r.tWarm = Math.max(a, b);
    r.tCold = Math.min(a, b);
  }
  if (Number.isFinite(c) && Number.isFinite(d) && q.has('s')) {
    r.sLo = Math.min(c, d);
    r.sHi = Math.max(c, d);
  }
  return clampRange(r);
}

/** Keeps a range inside the diagram and at least the minimum spans. */
function clampRange(r: Range): Range {
  const fit = (lo: number, hi: number, min: number, LO: number, HI: number): [number, number] => {
    let span = Math.min(HI - LO, Math.max(min, hi - lo));
    let mid = (lo + hi) / 2;
    mid = Math.min(HI - span / 2, Math.max(LO + span / 2, mid));
    return [mid - span / 2, mid + span / 2];
  };
  const [tCold, tWarm] = fit(r.tCold, r.tWarm, MIN_T, T_RANGE[0], T_RANGE[1]);
  const [sLo, sHi] = fit(r.sLo, r.sHi, MIN_S, S_RANGE[0], S_RANGE[1]);
  return { tWarm, tCold, sLo, sHi };
}

const isFull = (r: Range) =>
  Math.abs(r.tWarm - FULL.tWarm) < 1e-6 && Math.abs(r.tCold - FULL.tCold) < 1e-6 && Math.abs(r.sLo - FULL.sLo) < 1e-6 && Math.abs(r.sHi - FULL.sHi) < 1e-6;

/** Tick positions: round steps that give about `count` ticks over [lo, hi]. */
function ticks(lo: number, hi: number, count: number): number[] {
  const raw = (hi - lo) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((k) => k * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + 1e-9; v += step) out.push(+v.toFixed(6));
  return out;
}

const decimals = (step: number) => Math.max(0, -Math.floor(Math.log10(step) + 1e-9));

export function initMap(host: MapHost, query: URLSearchParams) {
  document.body.classList.add('map');
  const wrap = h('div', { id: 'map' });
  const canvas = h('canvas', { id: 'map-canvas' });
  const box = h('div', { id: 'map-box' });
  const bar = h('div', { id: 'map-bar' });
  const status = h('div', { class: 'm-status' });
  const outBtn = h('button', { title: 'Zoom out to twice the span (or the browser Back button)' }, 'Zoom out');
  const fullBtn = h('button', { title: 'The whole diagram' }, 'Whole diagram');
  const lightBtn = h('button', { title: 'Another light and lens for every cell (the shapes stay)' }, 'New light');
  const saveBtn = h('button', { title: 'Save the map as a PNG poster' }, 'Save poster');
  bar.append(status, outBtn, fullBtn, lightBtn, saveBtn);
  wrap.append(canvas, box, bar);

  // The full-size flake: the canvas underneath, with a way back.
  const detail = h('div', { id: 'map-detail' });
  const backBtn = h('button', { title: 'Back to the map (Esc)' }, '← Map');
  const openLink = h('a', { title: 'Open this flake in the demo, where it can be steered on from a rewind' }, 'Open in Snowflakes');
  detail.append(backBtn, openLink);
  document.body.append(wrap, detail);

  const ctx = canvas.getContext('2d')!;
  let range = parseRange(query);
  let seed = seedFromString(query.get('seed') ?? '') ?? DEFAULT_SEED;
  const cache = new Map<string, ImageBitmap>(); // seed:code → picture
  const key = (c: Code) => `${seed}:${c}`;
  const store = tileStore();
  const remember = (k: string, bmp: ImageBitmap) => {
    cache.get(k)?.close();
    cache.delete(k);
    cache.set(k, bmp);
    if (cache.size > CACHE_MAX) {
      const [oldest, b] = cache.entries().next().value!;
      b.close();
      cache.delete(oldest);
    }
  };

  // Layout: cells, their count and size, from the window.
  let cols = 8;
  let rows = 6;
  let cell = CELL_PX;
  let gx = 0; // grid origin (CSS px)
  let gy = 0;
  let dpr = 1;
  const layout = () => {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = wrap.clientWidth;
    const H = wrap.clientHeight - bar.offsetHeight;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    canvas.style.height = `${H}px`;
    const aw = W - MARGIN.l - MARGIN.r;
    const ah = H - MARGIN.t - MARGIN.b;
    [cols, rows] = nearestPreset(Math.max(1, aw / CELL_PX), Math.max(1, ah / CELL_PX));
    cell = Math.floor(Math.min(aw / cols, ah / rows));
    gx = MARGIN.l + Math.floor((aw - cell * cols) / 2);
    gy = MARGIN.t + Math.floor((ah - cell * rows) / 2);
  };

  // Diagram coordinates of the grid.
  const tAt = (x: number) => range.tWarm + ((x - gx) / (cell * cols)) * (range.tCold - range.tWarm);
  const sAt = (y: number) => range.sHi - ((y - gy) / (cell * rows)) * (range.sHi - range.sLo);
  const xOf = (t: number) => gx + ((t - range.tWarm) / (range.tCold - range.tWarm)) * cell * cols;
  const yOf = (s: number) => gy + ((range.sHi - s) / (range.sHi - range.sLo)) * cell * rows;
  const cellWeather = (i: number, j: number) => gridWeather(range, cols, rows, i, j);
  const cellCode = (i: number, j: number) => quantize(cellWeather(i, j));

  let growing: [number, number] | null = null;
  let hover: [number, number] | null = null;

  const draw = () => {
    const W = canvas.width / dpr;
    const H = canvas.height / dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#02040a';
    ctx.fillRect(0, 0, W, H);

    // The flakes.
    for (let j = 0; j < rows; j++)
      for (let i = 0; i < cols; i++) {
        const x = gx + i * cell;
        const y = gy + j * cell;
        const bmp = cache.get(key(cellCode(i, j)));
        if (bmp) ctx.drawImage(bmp, x, y, cell, cell);
        else {
          ctx.fillStyle = 'rgba(160, 190, 220, 0.12)';
          ctx.beginPath();
          ctx.arc(x + cell / 2, y + cell / 2, 1.5, 0, Math.PI * 2);
          ctx.fill();
        }
      }

    // Cell borders, faint.
    ctx.strokeStyle = 'rgba(160, 190, 220, 0.07)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i <= cols; i++) {
      ctx.moveTo(gx + i * cell + 0.5, gy);
      ctx.lineTo(gx + i * cell + 0.5, gy + rows * cell);
    }
    for (let j = 0; j <= rows; j++) {
      ctx.moveTo(gx, gy + j * cell + 0.5);
      ctx.lineTo(gx + cols * cell, gy + j * cell + 0.5);
    }
    ctx.stroke();

    // Water saturation: where clouds sit, as on the corner diagram.
    ctx.save();
    ctx.beginPath();
    ctx.rect(gx, gy, cols * cell, rows * cell);
    ctx.clip();
    ctx.strokeStyle = 'rgba(150, 200, 255, 0.45)';
    ctx.setLineDash([5, 4]);
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    for (let k = 0; k <= 80; k++) {
      const t = range.tWarm + (k / 80) * (range.tCold - range.tWarm);
      const p = [xOf(t), yOf(waterSaturation(t))] as const;
      if (k === 0) ctx.moveTo(...p);
      else ctx.lineTo(...p);
    }
    ctx.stroke();

    // The column band: columns and needles, grown by src/column.ts rather than the lattice.
    const [cw, cc] = [xOf(COLUMN_BAND[1]), xOf(COLUMN_BAND[0])];
    if (cc > gx && cw < gx + cols * cell) {
      ctx.setLineDash([2, 4]);
      ctx.strokeStyle = 'rgba(240, 200, 140, 0.5)';
      ctx.beginPath();
      for (const x of [cw, cc]) {
        ctx.moveTo(x + 0.5, gy);
        ctx.lineTo(x + 0.5, gy + rows * cell);
      }
      ctx.stroke();
      ctx.setLineDash([]);
      const label = 'columns & needles';
      ctx.font = '11px system-ui, sans-serif';
      const w = ctx.measureText(label).width + 12;
      const mid = Math.min(Math.max((Math.max(cw, gx) + Math.min(cc, gx + cols * cell)) / 2, gx + w / 2), gx + cols * cell - w / 2);
      ctx.fillStyle = 'rgba(2, 4, 10, 0.75)';
      ctx.fillRect(mid - w / 2, gy + 4, w, 17);
      ctx.fillStyle = 'rgba(240, 210, 160, 0.9)';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, mid, gy + 13);
    }
    ctx.restore();

    // The cell being grown, and the one under the pointer.
    const outline = (c: [number, number] | null, style: string) => {
      if (!c) return;
      ctx.strokeStyle = style;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([]);
      ctx.strokeRect(gx + c[0] * cell + 1, gy + c[1] * cell + 1, cell - 2, cell - 2);
    };
    outline(growing, 'rgba(160, 200, 240, 0.35)');
    outline(hover, 'rgba(220, 235, 255, 0.7)');

    // Axes.
    ctx.fillStyle = '#9fb3c8';
    ctx.font = '11px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const tt = ticks(range.tCold, range.tWarm, Math.max(3, Math.round(cols / 1.5)));
    const td = decimals(tt.length > 1 ? Math.abs(tt[1] - tt[0]) : 1);
    ctx.strokeStyle = 'rgba(160, 190, 220, 0.4)';
    for (const t of tt) {
      const x = xOf(t);
      ctx.beginPath();
      ctx.moveTo(x, gy + rows * cell);
      ctx.lineTo(x, gy + rows * cell + 4);
      ctx.stroke();
      ctx.fillText(degrees(t, td), x, gy + rows * cell + 7);
    }
    ctx.fillText('temperature (warmer ←  → colder)', gx + (cols * cell) / 2, gy + rows * cell + 22);
    const gLo = range.sLo * S_FULL;
    const gHi = range.sHi * S_FULL;
    const st = ticks(gLo, gHi, Math.max(3, Math.round(rows / 1.2)));
    const sd = decimals(st.length > 1 ? st[1] - st[0] : 0.1);
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const g of st) {
      const y = yOf(g / S_FULL);
      ctx.beginPath();
      ctx.moveTo(gx - 4, y);
      ctx.lineTo(gx, y);
      ctx.stroke();
      ctx.fillText((g).toFixed(sd), gx - 7, y);
    }
    ctx.save();
    ctx.translate(14, gy + (rows * cell) / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.fillText('humidity beyond ice saturation, g/m³ →', 0, 0);
    ctx.restore();
  };

  // Growing: one queue per view, coarse cells first so the whole map fills in early.
  let generation = 0;
  let detailOpen = false;
  let resume: (() => void) | null = null;
  let done = 0;
  let total = 0;
  let t0 = 0;
  let hoverText = '';
  // One flake grows at a time on the app's lattice: tiles and the full-size flake take turns.
  let lock: Promise<unknown> = Promise.resolve();
  const growTile = (code: Code, px: number) => {
    const p = lock.then(() => host.growTile(seed, code, TILE_N, px));
    lock = p.catch(() => {});
    return p;
  };

  const syncStatus = () => {
    const progress = done < total ? `Growing ${done}/${total}` : `${total} flakes`;
    const secs = done < total ? '' : ` in ${((performance.now() - t0) / 1000).toFixed(1)} s`;
    status.textContent =
      hoverText ||
      `${progress}${secs} · ${cols}×${rows} · ${degrees(range.tWarm, 1)} to ${degrees(range.tCold, 1)}, ${grams(range.sLo)} to ${grams(range.sHi)} · ${TILE_N}² · ${host.backend} · drag to zoom, click to grow`;
    outBtn.disabled = fullBtn.disabled = isFull(range);
  };

  const order = (): [number, number][] => {
    const seen = new Set<number>();
    const out: [number, number][] = [];
    for (const stride of [4, 2, 1])
      for (let j = Math.floor((stride - 1) / 2) % rows; j < rows; j += stride)
        for (let i = Math.floor((stride - 1) / 2) % cols; i < cols; i += stride) {
          if (seen.has(j * cols + i)) continue;
          seen.add(j * cols + i);
          out.push([i, j]);
        }
    return out;
  };

  const run = async () => {
    const gen = ++generation;
    const cells = order();
    total = cells.length;
    done = cells.filter(([i, j]) => cache.has(key(cellCode(i, j)))).length;
    t0 = performance.now();
    syncStatus();
    draw();
    // Kept tiles first, all at once: the map shows whole before anything grows.
    const px = Math.round(cell * dpr);
    const missing = cells.filter(([i, j]) => !cache.has(key(cellCode(i, j))));
    const seedNow = seed;
    const shipped = seed === DEFAULT_SEED && isFull(range); // grown with the build
    const fromBuild = async (code: Code) => {
      const blob = shipped && BUILT_PX >= px * SHARP_ENOUGH ? await builtImage(`map/${tileName(seedNow, code)}.webp`) : null;
      return blob && createImageBitmap(blob).catch(() => null);
    };
    await Promise.all(
      missing.map(async ([i, j]) => {
        const code = cellCode(i, j);
        const bmp = (await fromBuild(code)) ?? (await store.get(seedNow, code, px));
        if (!bmp) return;
        if (gen !== generation) return bmp.close();
        if (cache.has(key(code))) return bmp.close();
        remember(key(code), bmp);
        done++;
      }),
    );
    if (gen !== generation) return;
    syncStatus();
    draw();
    for (const [i, j] of cells) {
      if (gen !== generation) return;
      if (detailOpen) {
        const away = performance.now();
        await new Promise<void>((r) => (resume = r));
        t0 += performance.now() - away; // time spent on an open cell isn't map time
      }
      if (gen !== generation) return;
      const code = cellCode(i, j);
      const k = key(code);
      if (cache.has(k)) continue;
      growing = [i, j];
      draw();
      const bmp = await growTile(code, px);
      remember(k, bmp);
      void store.put(seedNow, code, bmp);
      if (gen !== generation) return;
      done++;
      syncStatus();
      draw();
    }
    growing = null;
    syncStatus();
    draw();
  };

  // The view lives in the address: ?map&t=…&s=…&seed=…, so Back zooms out again.
  const writeUrl = (push: boolean) => {
    const q = new URLSearchParams(location.search);
    if (isFull(range)) {
      q.delete('t');
      q.delete('s');
    } else {
      q.set('t', `${range.tWarm.toFixed(2)},${range.tCold.toFixed(2)}`);
      q.set('s', `${range.sLo.toFixed(3)},${range.sHi.toFixed(3)}`);
    }
    if (seed === DEFAULT_SEED) q.delete('seed');
    else q.set('seed', seedToString(seed));
    const url = `${location.pathname}?${q.toString().replace(/^map=(&|$)/, 'map$1')}`;
    if (push) history.pushState({ map: 1 }, '', url);
    else history.replaceState({ map: 1 }, '', url);
  };
  const setRange = (r: Range) => {
    range = clampRange(r);
    writeUrl(true);
    void run();
  };

  // Pointer: a drag draws the zoom box, a click opens the cell.
  const inGrid = (x: number, y: number) => x >= gx && y >= gy && x < gx + cols * cell && y < gy + rows * cell;
  const cellAt = (x: number, y: number): [number, number] | null =>
    inGrid(x, y) ? [Math.floor((x - gx) / cell), Math.floor((y - gy) / cell)] : null;
  let drag: { x: number; y: number; id: number } | null = null;
  const local = (e: PointerEvent) => {
    const b = canvas.getBoundingClientRect();
    return { x: e.clientX - b.left, y: e.clientY - b.top };
  };
  const clampToGrid = (p: { x: number; y: number }) => ({
    x: Math.min(gx + cols * cell, Math.max(gx, p.x)),
    y: Math.min(gy + rows * cell, Math.max(gy, p.y)),
  });
  canvas.onpointerdown = (e) => {
    const p = local(e);
    if (!inGrid(p.x, p.y)) return;
    canvas.setPointerCapture(e.pointerId);
    drag = { ...p, id: e.pointerId };
  };
  canvas.onpointermove = (e) => {
    const p = local(e);
    if (drag) {
      const q = clampToGrid(p);
      const big = Math.abs(q.x - drag.x) > 8 || Math.abs(q.y - drag.y) > 8;
      box.style.display = big ? 'block' : 'none';
      if (big) {
        const b = canvas.getBoundingClientRect();
        box.style.left = `${b.left + Math.min(drag.x, q.x)}px`;
        box.style.top = `${b.top + Math.min(drag.y, q.y)}px`;
        box.style.width = `${Math.abs(q.x - drag.x)}px`;
        box.style.height = `${Math.abs(q.y - drag.y)}px`;
        const a = { t: tAt(drag.x), s: sAt(drag.y) };
        const z = { t: tAt(q.x), s: sAt(q.y) };
        hoverText = `Zoom to ${degrees(Math.max(a.t, z.t), 1)} to ${degrees(Math.min(a.t, z.t), 1)}, ${grams(Math.min(a.s, z.s))} to ${grams(Math.max(a.s, z.s))}`;
        syncStatus();
        return;
      }
    }
    const c = cellAt(p.x, p.y);
    if (c?.[0] !== hover?.[0] || c?.[1] !== hover?.[1]) {
      hover = c;
      if (c) {
        const w = dequantize(cellCode(...c));
        const col = constantColumn(cellCode(...c));
        hoverText = `${degrees(w.t, 1)} · ${grams(w.s, 3)} · ${col ? describeColumn(col, [{ ...w, len: 1 }]) : regimeLabel(shapeAt(w))} · click to grow it full size`;
      } else hoverText = '';
      syncStatus();
      draw();
    }
  };
  canvas.onpointerleave = () => {
    if (drag) return;
    hover = null;
    hoverText = '';
    syncStatus();
    draw();
  };
  canvas.onpointerup = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const from = drag;
    drag = null;
    box.style.display = 'none';
    hoverText = '';
    const q = clampToGrid(local(e));
    if (Math.abs(q.x - from.x) > 8 || Math.abs(q.y - from.y) > 8) {
      const ta = tAt(from.x);
      const tb = tAt(q.x);
      const sa = sAt(from.y);
      const sb = sAt(q.y);
      setRange({ tWarm: Math.max(ta, tb), tCold: Math.min(ta, tb), sLo: Math.min(sa, sb), sHi: Math.max(sa, sb) });
      return;
    }
    const c = cellAt(from.x, from.y);
    if (c) void openCell(c);
  };
  canvas.onpointercancel = () => {
    drag = null;
    box.style.display = 'none';
  };

  // The full-size flake.
  const openCell = async ([i, j]: [number, number]) => {
    if (detailOpen) return;
    detailOpen = true;
    document.body.classList.add('map-open');
    const code = cellCode(i, j);
    history.pushState({ map: 1, detail: 1 }, '', location.href);
    await lock; // the tile in growth finishes first
    if (!detailOpen) return;
    host.open(seed, code);
    openLink.setAttribute('href', host.link());
  };
  const closeCell = () => {
    if (!detailOpen) return;
    detailOpen = false;
    document.body.classList.remove('map-open');
    host.close();
    resume?.();
    resume = null;
  };
  backBtn.onclick = () => history.back();
  addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && detailOpen) history.back();
  });
  addEventListener('popstate', () => {
    const st = history.state as { detail?: number } | null;
    if (st?.detail) return;
    if (detailOpen) {
      closeCell();
      return;
    }
    const r = parseRange(new URLSearchParams(location.search));
    const s = seedFromString(new URLSearchParams(location.search).get('seed') ?? '') ?? DEFAULT_SEED;
    if (JSON.stringify(r) !== JSON.stringify(range) || s !== seed) {
      range = r;
      seed = s;
      void run();
    }
  });

  outBtn.onclick = () => {
    const ct = (range.tWarm + range.tCold) / 2;
    const cs = (range.sLo + range.sHi) / 2;
    const ht = range.tWarm - range.tCold;
    const hs = range.sHi - range.sLo;
    setRange({ tWarm: ct + ht, tCold: ct - ht, sLo: cs - hs, sHi: cs + hs });
  };
  fullBtn.onclick = () => setRange({ ...FULL });
  lightBtn.onclick = () => {
    seed = randomSeed();
    writeUrl(true);
    void run();
  };
  saveBtn.onclick = async () => {
    saveBtn.disabled = true;
    try {
      // The poster: the map as drawn, with a title line above the grid.
      const out = document.createElement('canvas');
      out.width = canvas.width;
      out.height = canvas.height;
      const g = out.getContext('2d')!;
      g.drawImage(canvas, 0, 0);
      g.scale(dpr, dpr);
      g.fillStyle = '#02040a';
      g.fillRect(0, 0, out.width / dpr, MARGIN.t - 6);
      g.fillStyle = '#cfe0f0';
      g.font = '600 15px system-ui, sans-serif';
      g.textBaseline = 'middle';
      g.fillText('Snow crystal morphology', gx, MARGIN.t / 2 - 4);
      g.font = '11px system-ui, sans-serif';
      g.fillStyle = '#9fb3c8';
      g.textAlign = 'right';
      g.fillText('Grown with the Gravner–Griffeath model · dashed: water saturation', gx + cols * cell, MARGIN.t / 2 - 4);
      const blob = await new Promise<Blob>((res, rej) => out.toBlob((b) => (b ? res(b) : rej(new Error('no PNG'))), 'image/png'));
      await host.save(blob, `snowflake-map-${seedToString(seed)}.png`);
    } finally {
      saveBtn.disabled = false;
    }
  };

  let resizeTimer = 0;
  let started = false;
  new ResizeObserver(() => {
    if (!wrap.clientWidth) return; // hidden behind an open cell: keep the grid as it was
    const before = `${cols}x${rows}`;
    layout();
    draw();
    syncStatus();
    // A new grid means new cells: regrow once the window settles.
    if (!started) {
      started = true;
      void run();
    } else if (`${cols}x${rows}` !== before) {
      clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => void run(), 250);
    }
  }).observe(wrap);
  writeUrl(false);
}
