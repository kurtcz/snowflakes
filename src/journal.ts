// The journal: flakes pinned with a name, kept in localStorage. An entry is the
// flake's link (seed, lattice and, if steered, its weather path), so it regrows
// exactly; the thumbnail is only for the list. Each entry can be exported as a
// specimen card: the photograph, its name, the weather path on the Nakaya
// diagram and the link, as one image.

import { S_FULL, T_RANGE, recipeFromSeed, seedFromString, waterSaturation, type WeatherPoint } from './params';
import { DOTS, decodePath, dequantize, padPath } from './steer';

const KEY = 'snowflakes.journal.v1';
/** The size the player dragged the album to: its width beside the flake, its height as a sheet. */
const SIZE_KEY = 'snowflakes.album.size';
/** Phones: the album is a sheet over the lower part of the screen (as in style.css). */
const sheet = matchMedia('(max-width: 760px)');

export interface Entry {
  /** The flake's hash: "0e38eee1", "0e38eee1/512", "0e38eee1~<path>". */
  id: string;
  name: string;
  /** When it was pinned (ISO). */
  pinned: string;
  /** Where it came from, in words: "Random", "Steered", "Sky over Prague, 8 Dec 2026". */
  source: string;
  /** The weather it grew in, in words (the info line's description). */
  weather: string;
  /** A small JPEG, as a data URL. */
  thumb: string;
}

/** What the journal needs from the app. */
export interface JournalHost {
  /** The current flake's hash, or null while it is still growing (nothing to pin yet). */
  current(): string | null;
  /** Show this flake (regrow it from its hash). */
  grow(id: string): void;
  /** The current flake's photograph as a square PNG of at least `side` px. Only for the current, grown flake. */
  photo(side: number): Promise<ImageBitmap>;
  /** A link that regrows the flake, for the card ('' where there is none). */
  link(id: string): string;
  save(blob: Blob, name: string): Promise<void>;
  /** Share a card through the system share sheet; null where files can't be shared (Save is all there is). */
  share: ((blob: Blob, name: string, title: string, text: string) => Promise<void>) | null;
  toast(msg: string): void;
}

function load(): Entry[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((e) => e && typeof e.id === 'string') : [];
  } catch {
    return [];
  }
}

/** The weather path behind a flake's hash: the seed's walk, or the steered path. */
export function pathOf(id: string): WeatherPoint[] {
  const [seedText, pathText] = id.split('/')[0].split('~');
  const seed = seedFromString(seedText) ?? 0;
  const codes = pathText ? decodePath(pathText) : null;
  return codes ? padPath(codes).map(dequantize) : recipeFromSeed(seed).path;
}

const fileName = (e: Entry) =>
  `snowflake-${(e.name.trim() || e.id.split('~')[0]).replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').toLowerCase()}-card.png`;

const dateText = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

export class Journal {
  private entries = load();
  private panel: HTMLDivElement;
  private list: HTMLOListElement;
  private empty: HTMLParagraphElement;
  private shownFor = '';
  onChange?: () => void;

  constructor(private host: JournalHost) {
    this.panel = document.createElement('div');
    this.panel.id = 'journal';
    this.panel.hidden = true;
    this.panel.setAttribute('role', 'dialog');
    this.panel.setAttribute('aria-label', 'Album');
    const head = document.createElement('div');
    head.className = 'j-head';
    const title = document.createElement('div');
    title.className = 'j-title';
    title.textContent = 'Album';
    const close = document.createElement('button');
    close.textContent = 'Close';
    close.title = 'Close the album (A or Esc)';
    close.onclick = () => this.close();
    head.append(title, close);
    this.empty = document.createElement('p');
    this.empty.className = 'j-empty';
    this.empty.textContent =
      'Nothing here yet. Add a flake you like with the star (P) and give it a name; its link regrows it exactly, and a specimen card shares it.';
    this.list = document.createElement('ol');
    this.list.className = 'j-list';
    const note = document.createElement('p');
    note.className = 'j-note';
    note.textContent = 'Kept in this browser only.';
    const grip = this.grip();
    this.panel.append(grip, head, this.empty, this.list, note);
    this.applySize();
    sheet.addEventListener('change', () => this.applySize());
    window.addEventListener('resize', () => this.applySize());
    // Typing a name must not reach the app's keys (Space, B, S…); clicks stay off the canvas.
    this.panel.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.close();
      e.stopPropagation();
    });
    this.panel.addEventListener('click', (e) => e.stopPropagation());
    document.body.append(this.panel);
  }

  private size: { w?: number; h?: number } = (() => {
    try {
      return JSON.parse(localStorage.getItem(SIZE_KEY) ?? '{}') ?? {};
    } catch {
      return {};
    }
  })();

  /** The widest beside the flake, the tallest as a sheet: the flake always keeps some room. */
  private limits() {
    return { w: [260, Math.max(260, Math.min(760, innerWidth * 0.6))], h: [140, Math.max(140, innerHeight - 90)] } as const;
  }

  /** Width on wide screens (the HUD and info line keep clear of it), height cap as a sheet. */
  private applySize() {
    const { w, h } = this.limits();
    const width = this.size.w ? Math.min(w[1], Math.max(w[0], this.size.w)) : 356;
    document.body.style.setProperty('--album-w', `${width}px`);
    if (this.size.h) this.panel.style.setProperty('--album-h', `${Math.min(h[1], Math.max(h[0], this.size.h))}px`);
    else this.panel.style.removeProperty('--album-h');
  }

  /** The handle: its left edge beside the flake, its top edge as a sheet. Drag it, or use the arrow keys. */
  private grip() {
    const grip = document.createElement('div');
    grip.className = 'j-grip';
    grip.tabIndex = 0;
    grip.setAttribute('role', 'separator');
    grip.title = 'Drag to make the album bigger or smaller';
    const set = (px: number) => {
      const { w, h } = this.limits();
      if (sheet.matches) this.size.h = Math.round(Math.min(h[1], Math.max(h[0], px)));
      else this.size.w = Math.round(Math.min(w[1], Math.max(w[0], px)));
      this.applySize();
    };
    const save = () => {
      try {
        localStorage.setItem(SIZE_KEY, JSON.stringify(this.size));
      } catch {
        /* the size is only a convenience */
      }
    };
    const current = () => (sheet.matches ? this.panel.offsetHeight : this.panel.offsetWidth);
    grip.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      grip.setPointerCapture(e.pointerId);
      grip.classList.add('dragging');
      // Keep the panel's edge where it was grabbed, wherever on the handle that was.
      const r = this.panel.getBoundingClientRect();
      const offset = sheet.matches ? e.clientY - r.top : e.clientX - r.left;
      const move = (ev: PointerEvent) =>
        set(sheet.matches ? r.bottom - (ev.clientY - offset) : r.right - (ev.clientX - offset));
      const up = () => {
        grip.classList.remove('dragging');
        grip.removeEventListener('pointermove', move);
        grip.removeEventListener('pointerup', up);
        grip.removeEventListener('pointercancel', up);
        save();
      };
      grip.addEventListener('pointermove', move);
      grip.addEventListener('pointerup', up);
      grip.addEventListener('pointercancel', up);
    });
    grip.addEventListener('keydown', (e) => {
      const grow = sheet.matches ? { ArrowUp: 1, ArrowDown: -1 } : { ArrowLeft: 1, ArrowRight: -1 };
      const d = grow[e.key as keyof typeof grow];
      if (!d) return;
      e.preventDefault();
      set(current() + d * 40);
      save();
    });
    return grip;
  }

  get open() {
    return !this.panel.hidden;
  }

  has(id: string) {
    return this.entries.some((e) => e.id === id);
  }

  toggle() {
    if (this.open) this.close();
    else this.show();
  }

  close() {
    this.panel.hidden = true;
    document.body.classList.remove('journal-open');
  }

  show(focus?: string) {
    this.panel.hidden = false;
    document.body.classList.add('journal-open');
    this.render();
    if (focus) {
      const input = this.list.querySelector<HTMLInputElement>(`li[data-id="${CSS.escape(focus)}"] input`);
      input?.scrollIntoView({ block: 'nearest' });
      input?.focus();
      input?.select();
    }
  }

  /** Pin the current flake (or open it, if already pinned) and let the player name it. */
  async pin(source: string, weather: string, defaultName: string) {
    const id = this.host.current();
    if (!id) return this.host.toast('Add it once it has grown');
    if (this.has(id)) return this.show(id);
    let thumb = '';
    try {
      const photo = await this.host.photo(160);
      const c = document.createElement('canvas');
      c.width = c.height = 160;
      c.getContext('2d')!.drawImage(photo, 0, 0, 160, 160);
      thumb = c.toDataURL('image/jpeg', 0.82);
    } catch (err) {
      console.warn('Journal: no thumbnail', err);
    }
    this.entries.unshift({ id, name: defaultName, pinned: new Date().toISOString(), source, weather, thumb });
    if (!this.store()) {
      this.entries.shift();
      return this.host.toast('The album is full: remove a flake first');
    }
    this.show(id);
  }

  private store(): boolean {
    try {
      localStorage.setItem(KEY, JSON.stringify(this.entries));
      this.onChange?.();
      return true;
    } catch {
      return false;
    }
  }

  /** Called each frame: when the shown flake changes, the list marks it. */
  sync() {
    const cur = this.host.current() ?? '';
    if (!this.open || cur === this.shownFor) return;
    this.render();
  }

  private render() {
    const cur = this.host.current() ?? '';
    this.shownFor = cur;
    this.empty.hidden = this.entries.length > 0;
    // Keep a name field being edited: rebuild only the rows' state, not their inputs.
    const focused = document.activeElement instanceof HTMLInputElement && this.list.contains(document.activeElement);
    if (focused && this.list.children.length === this.entries.length) {
      for (const li of this.list.children) this.mark(li as HTMLLIElement, cur);
      return;
    }
    this.list.replaceChildren(...this.entries.map((e) => this.row(e, cur)));
  }

  private mark(li: HTMLLIElement, cur: string) {
    const here = li.dataset.id === cur;
    li.classList.toggle('here', here);
    const grow = li.querySelector<HTMLButtonElement>('.j-grow')!;
    grow.disabled = here;
    grow.textContent = here ? 'Shown' : 'Grow';
    const card = li.querySelector<HTMLButtonElement>('.j-card')!;
    card.title = here ? 'Save the specimen card as a PNG' : 'Grow it, then save the specimen card as a PNG';
  }

  private row(e: Entry, cur: string): HTMLLIElement {
    const li = document.createElement('li');
    li.dataset.id = e.id;
    const img = document.createElement('img');
    img.alt = '';
    if (e.thumb) img.src = e.thumb;
    img.title = 'Grow this flake';
    img.onclick = () => this.host.grow(e.id);
    const body = document.createElement('div');
    body.className = 'j-body';
    const name = document.createElement('input');
    name.value = e.name;
    name.placeholder = 'Name';
    name.maxLength = 60;
    name.setAttribute('aria-label', 'Name');
    name.onchange = () => {
      e.name = name.value.trim();
      this.store();
    };
    name.onkeydown = (k) => k.key === 'Enter' && name.blur();
    const meta = document.createElement('div');
    meta.className = 'j-meta';
    meta.textContent = `${dateText(e.pinned)} · ${e.source}`;
    meta.title = `#${e.id}\n${e.weather}`;
    const actions = document.createElement('div');
    actions.className = 'j-actions';
    const grow = document.createElement('button');
    grow.className = 'j-grow';
    grow.onclick = () => this.host.grow(e.id);
    const card = document.createElement('button');
    card.className = 'j-card';
    card.textContent = 'Save card';
    card.onclick = () => void this.card(e, card, 'save');
    const share = document.createElement('button');
    share.textContent = 'Share card';
    share.title = 'Share the specimen card';
    share.hidden = !this.host.share;
    share.onclick = () => void this.card(e, share, 'share');
    const remove = document.createElement('button');
    remove.className = 'j-remove';
    remove.textContent = 'Remove';
    remove.onclick = () => {
      const i = this.entries.indexOf(e);
      if (i < 0) return;
      this.entries.splice(i, 1);
      this.store();
      this.render();
      this.host.toast(`Removed ${e.name || 'the flake'}`);
    };
    actions.append(grow, card, share, remove);
    body.append(name, meta, actions);
    li.append(img, body);
    this.mark(li, cur);
    return li;
  }

  private lastCard: { key: string; blob: Blob } | null = null;
  private pendingCard: { id: string; resolve: () => void } | null = null;

  /** The app tells the journal that the shown flake has finished growing. */
  grown() {
    const p = this.pendingCard;
    if (p && this.host.current() === p.id) {
      this.pendingCard = null;
      p.resolve();
    }
  }

  private async card(e: Entry, btn: HTMLButtonElement, how: 'save' | 'share') {
    btn.disabled = true;
    try {
      if (this.host.current() !== e.id) {
        // Grow it first; the card is made when it is done.
        this.host.toast('Growing it for the card…');
        await new Promise<void>((resolve) => {
          this.pendingCard = { id: e.id, resolve };
          this.host.grow(e.id);
        });
      }
      // The last card made is kept: sharing needs a fresh click if making it took too long.
      const key = `${e.id}\n${e.name}`;
      const blob = this.lastCard?.key === key ? this.lastCard.blob : await this.makeCard(e);
      this.lastCard = { key, blob };
      const name = fileName(e);
      if (how === 'save' || !this.host.share) await this.host.save(blob, name);
      else await this.host.share(blob, name, e.name || 'Snowflake', `${e.name || 'A snowflake'} · ${e.weather}`);
    } catch (err) {
      if ((err as DOMException).name === 'NotAllowedError') this.host.toast('The card is ready: press Share card again');
      else this.host.toast(`No card: ${(err as Error).message ?? err}`);
    } finally {
      btn.disabled = false;
    }
  }

  /** The specimen card: 1500 × 2100 (5 × 7 at 300 dpi), the photograph above, the record below. */
  async makeCard(e: Entry): Promise<Blob> {
    const W = 1500;
    const H = 2100;
    const photo = await this.host.photo(W);
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const g = c.getContext('2d')!;
    g.fillStyle = '#060b14';
    g.fillRect(0, 0, W, H);
    g.drawImage(photo, 0, 0, W, W);
    // A soft edge between the photograph and the record.
    const fadeTo = g.createLinearGradient(0, W - 120, 0, W);
    fadeTo.addColorStop(0, 'rgba(6,11,20,0)');
    fadeTo.addColorStop(1, 'rgba(6,11,20,1)');
    g.fillStyle = fadeTo;
    g.fillRect(0, W - 120, W, 120);

    const M = 90; // margin
    const serif = 'Georgia, "Iowan Old Style", "Times New Roman", serif';
    const sans = 'ui-sans-serif, system-ui, -apple-system, sans-serif';
    const mono = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace';
    g.textBaseline = 'alphabetic';
    g.fillStyle = '#eaf4ff';
    g.font = `italic 68px ${serif}`;
    g.fillText(fit(g, e.name || 'Untitled flake', W - 2 * M), M, W + 85);
    g.fillStyle = '#9fb3c8';
    g.font = `30px ${sans}`;
    g.fillText(fit(g, `${dateText(e.pinned)} · ${e.source}`, W - 2 * M), M, W + 135);

    // Left, the weather path on the Nakaya diagram; right, the weather in words
    // and the link, which regrows this exact flake for whoever opens it.
    const box = { x: M - 20, y: W + 170, w: 660, h: 320 };
    drawDiagram(g, pathOf(e.id), box);
    const tx = box.x + box.w + 60;
    const tw = W - M - tx;
    g.fillStyle = '#6f8399';
    g.font = `22px ${sans}`;
    g.fillText('GREW IN', tx, box.y + 26);
    g.fillStyle = '#cfe0f0';
    g.font = `30px ${sans}`;
    let ly = box.y + 70;
    for (const line of wrap(g, e.weather.replace(/^Steered(?: \(live\))?: /, ''), tw).slice(0, 4)) {
      g.fillText(line, tx, ly);
      ly += 40;
    }
    const link = this.host.link(e.id) || `#${e.id}`;
    g.font = `20px ${mono}`;
    const all = breakAll(g, link, tw);
    const lines = all.slice(0, 3);
    if (all.length > 3) lines[2] = fit(g, lines[2] + '…', tw);
    let fy = H - 70 - (lines.length - 1) * 28;
    g.fillStyle = '#6f8399';
    g.font = `22px ${sans}`;
    g.fillText('REGROW IT', tx, fy - 40);
    g.fillStyle = '#9fb3c8';
    g.font = `20px ${mono}`;
    for (const l of lines) {
      g.fillText(l, tx, fy);
      fy += 28;
    }

    return await new Promise<Blob>((resolve, reject) =>
      c.toBlob((b) => (b ? resolve(b) : reject(new Error('the card could not be encoded'))), 'image/png'),
    );
  }
}

/** Shorten text with an ellipsis to fit a width. */
function fit(g: CanvasRenderingContext2D, text: string, w: number): string {
  if (g.measureText(text).width <= w) return text;
  let t = text;
  while (t.length > 1 && g.measureText(t + '…').width > w) t = t.slice(0, -1);
  return t + '…';
}

/** Word-wrap to a width. */
function wrap(g: CanvasRenderingContext2D, text: string, w: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (line && g.measureText(next).width > w) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

/** Wrap anywhere (for links, which have no spaces). */
function breakAll(g: CanvasRenderingContext2D, text: string, w: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const ch of text) {
    if (line && g.measureText(line + ch).width > w) {
      lines.push(line);
      line = '';
    }
    line += ch;
  }
  if (line) lines.push(line);
  return lines;
}

/** The Nakaya diagram with a weather path, as hud.ts draws it, at card size. */
function drawDiagram(g: CanvasRenderingContext2D, path: WeatherPoint[], b: { x: number; y: number; w: number; h: number }) {
  const pad = { l: 56, r: 10, t: 10, b: 46 };
  const x = (t: number) => b.x + pad.l + ((T_RANGE[1] - t) / (T_RANGE[1] - T_RANGE[0])) * (b.w - pad.l - pad.r);
  const y = (s: number) => b.y + b.h - pad.b - s * (b.h - pad.t - pad.b);
  const fx = b.x + pad.l;
  const fy = b.y + pad.t;
  const fw = b.w - pad.l - pad.r;
  const fh = b.h - pad.t - pad.b;
  g.save();
  g.fillStyle = 'rgba(160,190,220,0.05)';
  g.strokeStyle = 'rgba(160,190,220,0.25)';
  g.lineWidth = 1.5;
  g.fillRect(fx, fy, fw, fh);
  g.strokeRect(fx, fy, fw, fh);
  g.strokeStyle = 'rgba(160,190,220,0.12)';
  g.fillStyle = '#9fb3c8';
  g.font = '20px ui-sans-serif, system-ui, sans-serif';
  g.textAlign = 'center';
  for (const t of [-5, -10, -15, -20]) {
    g.beginPath();
    g.moveTo(x(t), fy);
    g.lineTo(x(t), fy + fh);
    g.stroke();
    g.fillText(`${t}°C`.replace('-', '−'), x(t), fy + fh + 30);
  }
  for (const v of [0.1, 0.2, 0.3]) {
    g.beginPath();
    g.moveTo(fx, y(v / S_FULL));
    g.lineTo(fx + fw, y(v / S_FULL));
    g.stroke();
  }
  g.save();
  g.translate(b.x + 22, fy + fh / 2);
  g.rotate(-Math.PI / 2);
  g.fillText('humidity g/m³ →', 0, 0);
  g.restore();
  // Water saturation, dotted.
  g.strokeStyle = 'rgba(140,200,255,0.5)';
  g.setLineDash([2, 6]);
  g.lineCap = 'round';
  g.lineWidth = 2;
  g.beginPath();
  for (let i = 0; i <= 60; i++) {
    const t = T_RANGE[0] + (i / 60) * (T_RANGE[1] - T_RANGE[0]);
    const py = Math.max(fy, y(waterSaturation(t)));
    if (i === 0) g.moveTo(x(t), py);
    else g.lineTo(x(t), py);
  }
  g.stroke();
  g.setLineDash([]);
  // The growth regimes.
  for (const { at: a } of DOTS) {
    g.fillStyle = 'rgba(160,190,220,0.5)';
    g.beginPath();
    g.arc(x(a.t), y(a.s), 4, 0, Math.PI * 2);
    g.fill();
  }
  // The path, from the start (hollow) to the rim (solid).
  g.strokeStyle = '#cfe0f0';
  g.lineWidth = 3.5;
  g.lineJoin = 'round';
  g.beginPath();
  path.forEach((p, i) => (i ? g.lineTo(x(p.t), y(p.s)) : g.moveTo(x(p.t), y(p.s))));
  g.stroke();
  const first = path[0];
  const last = path[path.length - 1];
  g.lineWidth = 3;
  g.fillStyle = '#060b14';
  g.beginPath();
  g.arc(x(first.t), y(first.s), 8, 0, Math.PI * 2);
  g.fill();
  g.stroke();
  g.fillStyle = '#eaf4ff';
  g.shadowColor = 'rgba(180,220,255,0.9)';
  g.shadowBlur = 10;
  g.beginPath();
  g.arc(x(last.t), y(last.s), 8, 0, Math.PI * 2);
  g.fill();
  g.restore();
}
