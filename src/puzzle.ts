// Reverse the weather, a prototype with no score: a target flake grown from a
// hidden path of two or three waypoints, and the player guesses the path from a
// handful of weather regions, comparing their flake with the target by eye.
// The question it answers: is reading a flake from the centre outwards fun on
// its own, before any similarity score is built?

import { builtImage } from './built';
import { S_FULL, mulberry32, type WeatherPoint } from './params';
import { BUCKETS, SHAPES, quantize, steerTable, type Code, type ShapeKey } from './steer';

/** What the puzzle needs from the app: growing steered flakes and pictures of them. */
export interface PuzzleHost {
  /** Grows a flake off screen at full speed and returns a picture of it. */
  growHidden(seed: number, codes: Code[]): Promise<Blob>;
  /** Grows a flake on screen and resolves once it has finished growing. */
  grow(seed: number, codes: Code[]): Promise<void>;
  /** A picture of the flake on screen, framed as the screen shows it. */
  snapshot(longSide?: number): Promise<Blob>;
}

interface Region extends WeatherPoint {
  key: string;
  name: string;
}

// Five points whose constant weather grows clearly different flakes: five rungs
// of the steered shape ladder, at the spots the diagram marks them. The
// alphabet a path is spelled in.
const LETTERS: [string, ShapeKey, string][] = [
  ['H', 'hexPlate', 'Plate'],
  ['S', 'sectoredPlate', 'Sectored'],
  ['P', 'stellarPlate', 'Stellar plate'],
  ['D', 'stellarDendrite', 'Dendrite'],
  ['F', 'fernDendrite', 'Fern'],
];
export const REGIONS: Region[] = LETTERS.map(([key, shape, name]) => ({ key, name, ...SHAPES.find((x) => x.key === shape)!.at }));

/** Waypoints spread evenly over the radius: k waypoints hold BUCKETS / k buckets each. */
export function pathCodes(keys: string[]): Code[] {
  const pts = keys.map((k) => REGIONS.find((r) => r.key === k)!);
  return Array.from({ length: BUCKETS }, (_, i) => quantize(pts[Math.floor((i * pts.length) / BUCKETS)]));
}

// The regions' pictures are grown once, in one fixed light, and kept in the
// browser's Cache Storage under a key made from exactly what grows them (each
// region's GPU parameter table), so they are regrown only when a region or the
// shape ladder changes. The build ships them too (scripts/pregen.mjs, as
// pregen/puzzle/<hash>-<key>.webp), so normally none grows here at all. Bump THUMB_VERSION when the look changes some other way
// (lighting, shaders, picture size).
const THUMB_VERSION = 1;
export const THUMB_SEED = 0x5eed7;
const THUMB_CACHE = 'puzzle-regions';

export function thumbHash(): string {
  let h = 0x811c9dc5 ^ THUMB_VERSION;
  const eat = (x: number) => (h = Math.imul(h ^ x, 0x01000193));
  eat(THUMB_SEED);
  for (const r of REGIONS) {
    for (const ch of r.key) eat(ch.charCodeAt(0));
    for (const vapour of [false, true]) for (const v of new Uint32Array(steerTable(pathCodes([r.key]), vapour).buffer)) eat(v);
  }
  return (h >>> 0).toString(36);
}

/** The five regions' pictures, from the cache when they are there, grown (and cached) when not. */
async function regionThumbs(host: PuzzleHost, onEach: (key: string, blob: Blob) => void): Promise<void> {
  const hash = thumbHash();
  const url = (key: string) => new URL(`/__puzzle-regions/${hash}/${key}.png`, location.origin).href;
  const cache = 'caches' in globalThis ? await caches.open(THUMB_CACHE).catch(() => null) : null;
  if (cache) for (const req of await cache.keys()) if (!req.url.includes(`/${hash}/`)) void cache.delete(req); // stale regions
  for (const r of REGIONS) {
    const built = await builtImage(`puzzle/${hash}-${r.key}.webp`);
    if (built) {
      onEach(r.key, built);
      continue;
    }
    const hit = await cache?.match(url(r.key));
    if (hit) {
      onEach(r.key, await hit.blob());
      continue;
    }
    const blob = await host.growHidden(THUMB_SEED, pathCodes([r.key]));
    await cache?.put(url(r.key), new Response(blob, { headers: { 'content-type': 'image/png' } })).catch(() => {});
    onEach(r.key, blob);
  }
}

/** Puzzle number n: the seed (light and lens) and the hidden path, 2–3 waypoints, no repeats in a row. */
export function puzzle(n: number): { seed: number; keys: string[] } {
  const rand = mulberry32(Math.imul(n, 0x9e3779b1) ^ 0x51a7e);
  const seed = Math.floor(rand() * 2 ** 32) >>> 0;
  const count = rand() < 0.35 ? 2 : 3;
  const keys: string[] = [];
  while (keys.length < count) {
    const k = REGIONS[Math.floor(rand() * REGIONS.length)].key;
    if (k !== keys.at(-1)) keys.push(k);
  }
  return { seed, keys };
}

/** Today's puzzle: days since 2026-01-01, local time. */
export const todaysPuzzle = () => {
  const now = new Date();
  return Math.round((Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) - Date.UTC(2026, 0, 1)) / 86_400_000);
};

// Each puzzle's guesses are kept in localStorage, so they survive a restart: the
// path and a small picture of what it grew (regrowing every guess would take too
// long). Only the most recently played puzzles are kept.
const GUESS_KEY = 'puzzle-guesses';
const KEEP_PUZZLES = 60;
const GUESS_THUMB = 160; // px: the list shows 56 px, sharp on a 3× screen
/** Guesses per puzzle. The puzzle ends when it is solved or these run out. */
export const MAX_GUESSES = 6;
interface SavedGuess {
  keys: string[];
  thumb: string; // a JPEG data URL, '' when the picture couldn't be made
}
interface SavedPuzzle {
  played: number; // when last guessed, ms since 1970: the oldest go first when trimming
  guesses: SavedGuess[]; // oldest first
}
type GuessStore = Record<string, SavedPuzzle>;

function loadGuessStore(): GuessStore {
  try {
    const v = JSON.parse(localStorage.getItem(GUESS_KEY) ?? '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}
function saveGuessStore(store: GuessStore) {
  // Newest first; when storage is full, drop the oldest puzzles until it fits.
  const entries = Object.entries(store).sort((a, b) => b[1].played - a[1].played).slice(0, KEEP_PUZZLES);
  for (let keep = entries.length; keep > 0; keep--) {
    try {
      localStorage.setItem(GUESS_KEY, JSON.stringify(Object.fromEntries(entries.slice(0, keep))));
      return;
    } catch {
      // Full.
    }
  }
}
async function guessThumb(blob: Blob): Promise<string> {
  try {
    const bmp = await createImageBitmap(blob);
    const c = document.createElement('canvas');
    c.width = c.height = GUESS_THUMB;
    c.getContext('2d')!.drawImage(bmp, 0, 0, GUESS_THUMB, GUESS_THUMB);
    bmp.close();
    return c.toDataURL('image/jpeg', 0.82);
  } catch (err) {
    console.warn('Puzzle: no guess picture', err);
    return '';
  }
}

const h = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text = '') => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text) e.textContent = text;
  return e;
};
const regionLabel = (r: Region) => `${r.name}: ${String(r.t).replace('-', '−')} °C, ${(r.s * S_FULL).toFixed(2)} g/m³`;

export function initPuzzle(host: PuzzleHost, first: number) {
  document.body.classList.add('puzzle');
  const panel = h('div', { id: 'puzzle' });
  const compare = h('img', { id: 'compare', alt: '' });
  document.body.append(compare, panel);

  const head = h('div', { class: 'p-head' });
  const title = h('div', { class: 'p-title' });
  const target = h('button', { class: 'p-target', title: 'Hold to show the target in place of your flake (or hold C)' });
  const targetImg = h('img', { alt: 'Target flake' });
  target.append(targetImg, h('span', {}, 'Target · hold'));
  // The arrows step between puzzles, either side of the number they change.
  const prevBtn = h('button', { class: 'p-step', title: 'Previous puzzle', 'aria-label': 'Previous puzzle' }, '‹');
  const nextBtn = h('button', { class: 'p-step', title: 'Next puzzle', 'aria-label': 'Next puzzle' }, '›');
  const nav = h('div', { class: 'p-nav' });
  nav.append(prevBtn, title, nextBtn);
  head.append(target, nav);

  const slots = h('div', { class: 'p-slots' });
  const palette = h('div', { class: 'p-palette' });
  const actions = h('div', { class: 'p-actions' });
  const growBtn = h('button', { class: 'p-grow' }, 'Grow guess');
  const revealBtn = h('button', {}, 'Reveal');
  actions.append(growBtn, revealBtn);
  const status = h('div', { class: 'p-status' });
  const guesses = h('ol', { class: 'p-guesses' });
  panel.append(head, slots, palette, actions, status, guesses);

  let n = first;
  let answer: string[] = [];
  let guess: string[] = [];
  let cursor = 0; // the slot the next region fills
  let solved = false;
  let busy = false;
  const thumbs = new Map<string, string>(); // region key → picture URL, kept across puzzles
  let regionsReady: Promise<void> | null = null;
  const urls: string[] = [];
  const keep = (blob: Blob) => {
    const u = URL.createObjectURL(blob);
    urls.push(u);
    return u;
  };

  /** A guess in the list, newest at the top; clicking it puts its path back in the slots. */
  const addGuess = (keys: string[], pic: string) => {
    const hit = keys.join() === answer.join();
    const li = h('li');
    li.title = 'Load this guess';
    // A wrong guess says how many slots hold the answer's region, not which ones.
    const right = keys.filter((k, i) => answer[i] === k).length;
    const mark = hit
      ? h('span', { class: 'p-mark', title: 'Solved' }, '✓')
      : h('span', {
          class: 'p-mark p-dots',
          role: 'img',
          title: `${right} of ${answer.length} slots right`,
          'aria-label': `${right} of ${answer.length} slots right`,
        });
    // Filled dots first, whichever slots are right: a count, not a position.
    if (!hit) mark.append(...answer.map((_, i) => h('span', { class: i < right ? 'p-dot on' : 'p-dot' })));
    li.append(pic ? h('img', { src: pic, alt: '' }) : h('span', { class: 'p-nopic' }), ...keys.map(chip), mark);
    li.onclick = () => {
      guess = [...keys];
      cursor = Math.min(guess.length, answer.length - 1);
      renderSlots();
    };
    guesses.prepend(li);
    return hit;
  };
  const used = () => guesses.children.length;
  /** Over once solved or out of guesses: no more guesses then. */
  const over = () => solved || used() >= MAX_GUESSES;
  /** The status line after a guess: how it went, or how the puzzle ended. */
  const showProgress = () => {
    const count = used();
    if (solved) status.textContent = `Solved in ${count} ${count === 1 ? 'guess' : 'guesses'}.`;
    else if (count >= MAX_GUESSES) status.replaceChildren(
        document.createTextNode('Out of guesses.'),
        h('span', { class: 'p-break' }),
        document.createTextNode('The answer: '),
        ...answer.map(chip),
      );
    else status.textContent = `Guess ${count} of ${MAX_GUESSES}. Hold the target (or C) to compare.`;
  };

  const chip = (key: string) => {
    const r = REGIONS.find((x) => x.key === key)!;
    const c = h('span', { class: 'p-chip', title: regionLabel(r) });
    const src = thumbs.get(key);
    if (src) c.append(h('img', { src, alt: '' }));
    c.append(document.createTextNode(r.name));
    return c;
  };

  const renderSlots = () => {
    slots.replaceChildren();
    const last = answer.length - 1;
    for (let i = 0; i <= last; i++) {
      const filled = i < guess.length;
      const b = h('button', { class: `p-slot${i === cursor ? ' sel' : ''}${filled ? '' : ' empty'}` });
      b.append(h('small', {}, i === 0 ? 'centre' : i === last ? 'rim' : 'middle'));
      if (filled) b.append(chip(guess[i]));
      else b.append(h('span', { class: 'p-chip' }, i === 0 ? 'pick a region' : '—'));
      b.disabled = busy || i > guess.length;
      b.onclick = () => {
        if (filled && i === cursor) guess = guess.slice(0, i); // a second click empties it and what follows
        cursor = Math.min(i, guess.length);
        renderSlots();
      };
      slots.append(b);
    }
    growBtn.disabled = busy || guess.length === 0 || over();
  };

  const renderPalette = () => {
    palette.replaceChildren();
    for (const r of REGIONS) {
      const b = h('button', { class: 'p-region', title: regionLabel(r) });
      const src = thumbs.get(r.key);
      if (src) b.append(h('img', { src, alt: '' }));
      b.append(h('span', {}, r.name));
      b.disabled = busy;
      b.onclick = () => {
        guess = [...guess.slice(0, cursor), r.key, ...guess.slice(cursor + 1)];
        cursor = Math.min(cursor + 1, answer.length - 1);
        renderSlots();
      };
      palette.append(b);
    }
  };

  const setBusy = (on: boolean, msg = '') => {
    busy = on;
    status.textContent = msg;
    for (const b of [revealBtn, nextBtn]) b.disabled = on;
    prevBtn.disabled = on || n <= 0; // puzzle #0 is 1 January 2026, the first
    renderSlots();
    renderPalette();
  };

  // Comparing: the target's picture covers the canvas, framed exactly as it is.
  const showTarget = (on: boolean) => compare.classList.toggle('show', on && !!compare.getAttribute('src'));
  target.onpointerdown = (e) => {
    target.setPointerCapture(e.pointerId);
    showTarget(true);
  };
  target.onpointerup = target.onpointercancel = () => showTarget(false);
  addEventListener('keydown', (e) => e.key === 'c' && !e.repeat && showTarget(true));
  addEventListener('keyup', (e) => e.key === 'c' && showTarget(false));

  const load = async (num: number) => {
    n = num;
    const p = puzzle(n);
    answer = p.keys;
    guess = [];
    cursor = 0;
    solved = false;
    guesses.replaceChildren();
    for (const u of urls.splice(0)) URL.revokeObjectURL(u);
    title.replaceChildren(h('b', {}, `Puzzle #${n}`), ' ', h('small', {}, `${answer.length} waypoints`));
    const q = new URLSearchParams(location.search);
    q.set('puzzle', String(n));
    history.replaceState(null, '', `${location.pathname}?${q}`);
    setBusy(true, thumbs.size ? '' : 'Loading the regions…');
    regionsReady ??= regionThumbs(host, (key, blob) => {
      thumbs.set(key, URL.createObjectURL(blob));
      renderPalette();
    });
    await regionsReady;
    if (n !== num) return; // another puzzle was asked for meanwhile
    // This puzzle's earlier guesses, from before a restart too.
    const saved = loadGuessStore()[n]?.guesses ?? [];
    for (const g of saved.slice(0, MAX_GUESSES)) {
      if (solved) break; // a solved puzzle ends with the guess that solved it
      solved = addGuess(g.keys, g.thumb);
    }
    const last = saved.at(-1);
    if (last) {
      guess = [...last.keys];
      cursor = Math.min(guess.length, answer.length - 1);
    }
    status.textContent = 'Growing the target…';
    const src = keep(await host.growHidden(p.seed, pathCodes(answer)));
    targetImg.src = src;
    compare.src = src;
    if (n !== num) return;
    setBusy(false, 'This is the target. Spell its weather, centre first, then grow a guess.');
    if (saved.length) showProgress();
  };

  growBtn.onclick = async () => {
    if (busy || guess.length === 0 || over()) return;
    const keys = [...guess];
    const p = puzzle(n);
    setBusy(true, `Growing ${keys.join(' → ')}…`);
    await host.grow(p.seed, pathCodes(keys));
    const thumb = await guessThumb(await host.snapshot(512));
    const hit = addGuess(keys, thumb);
    const store = loadGuessStore();
    const entry = (store[n] ??= { played: 0, guesses: [] });
    entry.played = Date.now();
    entry.guesses.push({ keys, thumb });
    saveGuessStore(store);
    solved = hit;
    setBusy(false);
    showProgress();
  };

  revealBtn.onclick = () => {
    status.replaceChildren(document.createTextNode('Answer: '), ...answer.map(chip));
  };
  prevBtn.onclick = () => n > 0 && load(n - 1);
  nextBtn.onclick = () => load(n + 1);

  renderSlots();
  renderPalette();
  return load(first);
}
