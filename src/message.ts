// A message on saved pictures and videos: a line or two in a calligraphic
// script under the flake, so a still or a growth video can be sent as a
// Christmas card or a birthday wish. Written in a small card from the Save
// menu, kept between visits, and drawn onto the exported pixels (never on screen).

import '@fontsource/great-vibes';
import { closeMenus } from './menu';

const KEY = 'snowflakes.message';
const FONT = '"Great Vibes", "Snell Roundhand", "Apple Chancery", cursive';
const MAX_LEN = 160;
const MAX_LINES = 3;

export const PRESETS = ['Merry Christmas', 'Happy Birthday', 'Happy New Year', 'Veselé Vánoce'];

let message = '';
try {
  message = localStorage.getItem(KEY) ?? '';
} catch {
  // Private mode: no message kept.
}

export const getMessage = () => message;

/** At most MAX_LINES trimmed lines and MAX_LEN characters, no control characters. */
const tidy = (text: string) =>
  text
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029]/g, ' ')
    .split('\n')
    .map((l) => l.trim())
    .filter((l, i, all) => l || (i > 0 && i < all.length - 1))
    .slice(0, MAX_LINES)
    .join('\n')
    .slice(0, MAX_LEN);

export function setMessage(text: string) {
  message = tidy(text);
  try {
    if (message) localStorage.setItem(KEY, message);
    else localStorage.removeItem(KEY);
  } catch {
    // Private mode.
  }
}

/** The message shortened for a menu label. */
export const messageLabel = () => {
  const one = message.replace(/\n+/g, ' / ');
  return one.length > 22 ? `${one.slice(0, 21)}…` : one;
};

// A message travels in a share link's fragment, after the flake: "#<flake>&m=<text>",
// the text's UTF-8 in base64url. The fragment never reaches the server, and the
// greeting doesn't show in the link (no spoiler in a chat's preview line).

/** The fragment part for a message ('' for none). */
export function messageParam(text = message) {
  if (!text) return '';
  let bin = '';
  for (const b of new TextEncoder().encode(text)) bin += String.fromCharCode(b);
  return '&m=' + btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** The message a link's `m` carried, tidied ('' for none or a broken one). */
export function decodeMessage(code: string | null) {
  if (!code) return '';
  try {
    const bin = atob(code.replace(/-/g, '+').replace(/_/g, '/'));
    return tidy(new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))));
  } catch {
    return '';
  }
}

/**
 * A message that came with a link, written under the flake on screen (in the
 * same script as on pictures) while that flake is shown. It is the sender's:
 * never kept as this device's message. Plain text only.
 */
let shown: HTMLDivElement | null = null;
let hudWatch: ResizeObserver | null = null;
export function showLinkedMessage(text: string) {
  if (shown?.dataset.text === text) return;
  shown?.remove();
  shown = null;
  hudWatch?.disconnect();
  hudWatch = null;
  if (!text) return;
  const el = document.createElement('div');
  el.id = 'linked-message';
  el.setAttribute('role', 'note');
  el.setAttribute('aria-label', 'Message from the sender');
  el.dataset.text = text;
  el.textContent = text;
  document.body.append(el);
  shown = el;
  // Kept clear of the bars, whose height changes with the width and the wrapping.
  const hud = document.querySelector<HTMLElement>('#hud');
  if (hud) {
    hudWatch = new ResizeObserver(() => el.style.setProperty('--hud-h', `${hud.offsetHeight}px`));
    hudWatch.observe(hud);
  }
  void fontReady(text).then(() => el.classList.add('ready'));
}

/** Load the script's glyphs for this text (canvas text does not wait for web fonts). */
async function fontReady(text: string) {
  try {
    await document.fonts.load(`64px ${FONT}`, text);
  } catch {
    // The fallback script will do.
  }
}

/**
 * Draw the message centred near the bottom of a w × h picture: white script
 * with a soft dark glow, so it reads over a pale sky as well as a dark one.
 */
function drawMessage(ctx: CanvasRenderingContext2D, w: number, h: number, text: string) {
  const lines = text.split('\n');
  const short = Math.min(w, h);
  let size = short * (lines.length > 1 ? 0.075 : 0.09);
  ctx.font = `${size}px ${FONT}`;
  const widest = Math.max(...lines.map((l) => ctx.measureText(l).width));
  if (widest > w * 0.86) size *= (w * 0.86) / widest;
  ctx.font = `${size}px ${FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  const lead = size * 1.12;
  const bottom = h - short * 0.06 - size * 0.25; // room for descenders
  ctx.save();
  ctx.fillStyle = '#f7fbff';
  ctx.shadowColor = 'rgba(0, 8, 20, 0.75)';
  ctx.shadowBlur = size * 0.22;
  lines.forEach((l, i) => {
    const y = bottom - (lines.length - 1 - i) * lead;
    ctx.fillText(l, w / 2, y);
    ctx.fillText(l, w / 2, y); // twice: a deeper glow behind thin strokes
  });
  ctx.restore();
}

const canvasOf = (w: number, h: number) => {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
};

/** The PNG with the message written on it (the PNG itself when there is none). */
export async function stampPNG(png: Blob, text = message): Promise<Blob> {
  if (!text) return png;
  await fontReady(text);
  const bmp = await createImageBitmap(png);
  const c = canvasOf(bmp.width, bmp.height);
  const ctx = c.getContext('2d')!;
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  drawMessage(ctx, c.width, c.height, text);
  const out = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/png'));
  c.width = c.height = 0;
  if (!out) throw new Error('could not encode the PNG');
  return out;
}

/**
 * The message for video frames of w × h: drawn once, then blended into each
 * frame's top-down RGBA rows at an opacity (to fade it in). Only the rows the
 * text covers are touched.
 */
export async function messageLayer(w: number, h: number, text = message) {
  if (!text) return null;
  await fontReady(text);
  const c = canvasOf(w, h);
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  drawMessage(ctx, w, h, text);
  const all = ctx.getImageData(0, 0, w, h).data;
  c.width = c.height = 0;
  // The band of rows with any ink in it.
  let first = 3;
  while (first < all.length && !all[first]) first += 4;
  if (first >= all.length) return null;
  const top = Math.floor(first / (w * 4));
  const band = all.slice(top * w * 4);
  const at = top * w * 4;
  return (pixels: Uint8ClampedArray, opacity: number) => {
    if (opacity <= 0) return;
    for (let i = 0; i < band.length; i += 4) {
      const a = band[i + 3];
      if (!a) continue;
      const k = (a / 255) * opacity;
      const j = at + i;
      pixels[j] += (band[i] - pixels[j]) * k;
      pixels[j + 1] += (band[i + 1] - pixels[j + 1]) * k;
      pixels[j + 2] += (band[i + 2] - pixels[j + 2]) * k;
    }
  };
}

/**
 * The message card, written above the Save or Share button. Done, Remove and Esc
 * go `back` (to the menu it came from: the picture is still to be made); a click
 * outside keeps the text and just closes.
 */
export function editMessage(button: HTMLButtonElement, onChange: () => void, back?: () => void) {
  closeMenus();
  const card = document.createElement('div');
  card.className = 'menu message-card';
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-label', 'Message on saved pictures');

  const title = document.createElement('strong');
  title.textContent = 'Message';
  const blurb = document.createElement('p');
  blurb.textContent = 'Written under the flake on saved and shared pictures and videos, and shown with the flake when a shared link is opened.';
  const area = document.createElement('textarea');
  area.rows = 3;
  area.maxLength = MAX_LEN;
  area.placeholder = 'Merry Christmas\nLove, …';
  area.value = message;
  area.spellcheck = true;
  // A preview in the script itself.
  const preview = document.createElement('div');
  preview.className = 'message-preview';
  const showPreview = () => {
    preview.textContent = area.value.trim() || ' ';
  };
  showPreview();
  area.addEventListener('input', showPreview);

  const chips = document.createElement('div');
  chips.className = 'message-presets';
  for (const p of PRESETS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = p;
    b.onclick = () => {
      const rest = area.value.split('\n').slice(1).join('\n');
      area.value = rest ? `${p}\n${rest}` : p;
      showPreview();
      area.focus();
    };
    chips.append(b);
  }

  const actions = document.createElement('div');
  actions.className = 'message-actions';
  const clear = document.createElement('button');
  clear.type = 'button';
  clear.textContent = 'Remove';
  const done = document.createElement('button');
  done.type = 'button';
  done.textContent = 'Done';
  done.className = 'primary';
  actions.append(clear, done);

  card.append(title, blurb, chips, area, preview, actions);
  document.body.append(card);

  const place = () => {
    const r = button.getBoundingClientRect();
    const m = card.getBoundingClientRect();
    const left = Math.min(Math.max(8, r.right - m.width), innerWidth - m.width - 8);
    const above = r.top - m.height - 6;
    card.style.left = `${left}px`;
    card.style.top = `${above >= 8 ? above : Math.max(8, Math.min(r.bottom + 6, innerHeight - m.height - 8))}px`;
  };
  place();
  area.addEventListener('input', place);

  const close = (keep: boolean, toMenu = true) => {
    if (!card.isConnected) return;
    if (keep) setMessage(area.value);
    card.remove();
    removeEventListener('pointerdown', onDown, true);
    button.focus({ preventScroll: true });
    onChange();
    if (toMenu) back?.();
  };
  const onDown = (e: PointerEvent) => {
    if (!card.contains(e.target as Node)) close(true, false);
  };
  // Keys typed here stay here (Space grows a new flake, S saves…).
  card.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') close(false);
    else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) close(true);
  });
  card.addEventListener('keyup', (e) => e.stopPropagation());
  card.addEventListener('click', (e) => e.stopPropagation());
  clear.onclick = () => {
    area.value = '';
    close(true);
  };
  done.onclick = () => close(true);
  addEventListener('pointerdown', onDown, true);
  void fontReady(PRESETS.join('') + area.value);
  area.focus();
  area.setSelectionRange(area.value.length, area.value.length);
}
