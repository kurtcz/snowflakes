// The bars get out of the way while the flake is watched, as a video player's
// controls do. A tap or click on the flake hides or shows them, everywhere (a new
// flake is Next's, or N's: a stray tap no longer throws the flake away). With a
// mouse they also slide off the screen after a few still seconds and come back as
// soon as it moves or a key is pressed; phones and tablets, with no mouse to move,
// keep them up until a tap. H hides or shows them for good, for a screenshot or a
// screen recording. Detail ▸ Controls ▸ Always show turns the sliding off on this
// device (remembered); the tap and H still work.
//
// A shared card (a link with a light or a message) opens with the bars down: the
// flake grows and the message fades in on a clear sky; on a touch screen a line at
// the bottom then says a tap brings the controls (a caption, not a button: the tap
// goes through it to the flake). src/main.ts calls land().

import { word, wordLang } from './words';

const IDLE_MS = 3000;
const AUTO_HIDE_KEY = 'snowflakes.autoHide';

// Only mice get the choice: without one the bars stay up anyway.
export const mouse = matchMedia('(hover: hover) and (pointer: fine)');

let autoHide = (() => {
  try {
    return localStorage.getItem(AUTO_HIDE_KEY) !== '0';
  } catch {
    return true;
  }
})();
export const autoHides = () => autoHide;
let onAutoHide = () => {};
let toggle = () => {};
let landing: (ready: Promise<unknown>) => void = () => {};
/** A tap or click on the flake: the bars come up if they are down, and go if they are up. */
export const toggleBars = () => toggle();
/** A shared card opens with the bars down; mouse moves leave them down until `ready`, then a hint shows. */
export const land = (ready: Promise<unknown>) => landing(ready);
export function setAutoHide(on: boolean) {
  autoHide = on;
  try {
    localStorage.setItem(AUTO_HIDE_KEY, on ? '1' : '0');
  } catch {
    // Private mode: the choice lasts for this page only.
  }
  onAutoHide();
}

// While the bars slide, and just after a button or a key is pressed, the
// flake's GPU work waits (main.ts asks here): the slide, or the button's new
// label, gets the GPU and the main thread to itself and shows at once, smoothly.
// The last frame stays on screen; the growth resumes right after.
let yieldEnd = 0;
export const yielding = (now: number) => now < yieldEnd;
const yieldFor = (ms: number) => (yieldEnd = Math.max(yieldEnd, performance.now() + ms));
const PRESS_MS = 200;

// A press on a control (a button, a menu item, the slider) or a key: its answer first.
window.addEventListener(
  'pointerdown',
  (e) => {
    if ((e.target as Element | null)?.closest?.('button, a, input, select, [role="menuitem"], .menu')) yieldFor(PRESS_MS);
  },
  true,
);
window.addEventListener('keydown', (e) => !e.repeat && yieldFor(PRESS_MS), true);

// An open menu or dialog keeps the bars up (the album's stays in the page, hidden, when closed).
const panelOpen = () => [...document.querySelectorAll<HTMLElement>('.menu, [role="dialog"]')].some((e) => e.offsetWidth > 0);

/** `flake`: the canvas, whose taps and clicks toggle the bars (main.ts calls toggleBars) rather than wake them. */
export function initIdle(busy: () => boolean, flake: Element) {
  const body = document.body;
  let held = false; // hidden with H: stays hidden until H again
  let timer = 0;
  let over = false; // the pointer is on a bar, a menu or a panel
  // Hidden by a click: the mouse that clicked is still there, so its next small
  // moves don't bring them straight back; a move of HUSH_PX from the click does.
  let hushAt: [number, number] | null = null;
  const HUSH_PX = 40;
  let lastMouse: [number, number] | null = null; // where the mouse is (null after a touch press)
  let carding = false; // a shared card is playing: mouse moves leave the bars down
  let hint: HTMLDivElement | null = null;
  let pressOpen = false; // a menu or dialog was open when this press began: the tap only closes it

  const dropHint = () => {
    const h = hint;
    hint = null;
    body.classList.remove('hinting');
    if (!h) return;
    h.classList.remove('show');
    setTimeout(() => h.remove(), 400);
  };
  const hide = () => {
    if (body.classList.contains('calm')) return;
    yieldFor(650); // the 0.6 s slide out, and a frame to spare
    body.classList.add('calm');
  };
  const schedule = () => {
    clearTimeout(timer);
    if (!held && autoHide && mouse.matches) timer = window.setTimeout(tryHide, IDLE_MS);
  };
  const tryHide = () => {
    if (over || busy() || panelOpen()) schedule();
    else hide();
  };
  const wake = () => {
    if (held) return;
    carding = false;
    hushAt = null;
    dropHint();
    if (body.classList.contains('calm')) {
      yieldFor(350); // the 0.3 s slide in
      body.classList.remove('calm');
    }
    schedule();
  };
  toggle = () => {
    if (pressOpen) return;
    if (body.classList.contains('calm')) {
      held = false;
      wake();
    } else if (!busy() && !panelOpen()) {
      clearTimeout(timer);
      hide();
      hushAt = lastMouse;
    }
  };
  landing = (ready) => {
    carding = true;
    clearTimeout(timer);
    body.classList.add('calm'); // at once, no slide: the page opens this way
    void ready.then(() => {
      if (!carding || !body.classList.contains('calm')) return;
      carding = false;
      // Only on touch: with a mouse, the move towards the line brings the bars up anyway.
      if (mouse.matches) return;
      hint = document.createElement('div');
      hint.id = 'tap-hint';
      hint.textContent = word('makeYourOwn');
      hint.lang = wordLang;
      body.append(hint);
      body.classList.add('hinting');
      requestAnimationFrame(() => requestAnimationFrame(() => hint?.classList.add('show')));
    });
  };

  window.addEventListener('pointermove', (e) => {
    over = !!(e.target as Element | null)?.closest?.('#hud, #modes, .menu, #journal, [role="dialog"], .p-grip, .j-grip, #skypanel');
    if (e.pointerType !== 'mouse') return;
    // Chrome sends a move at the same spot when the page changes under a still mouse
    // (the hint appearing, a layout shift): only a real move wakes the bars.
    const still = lastMouse?.[0] === e.clientX && lastMouse[1] === e.clientY;
    lastMouse = [e.clientX, e.clientY];
    if (still) return;
    if (carding) return;
    if (hushAt && Math.hypot(e.clientX - hushAt[0], e.clientY - hushAt[1]) < HUSH_PX) return;
    wake();
  });
  window.addEventListener(
    'pointerdown',
    (e) => {
      // Before the menus' own handlers, which close them on a press outside.
      pressOpen = panelOpen();
      lastMouse = e.pointerType === 'mouse' ? [e.clientX, e.clientY] : null;
    },
    true,
  );
  // A press anywhere but the flake brings the bars up (the flake's tap toggles them).
  window.addEventListener('pointerdown', (e) => !flake.contains(e.target as Node) && wake());
  document.addEventListener('mouseleave', () => (over = false));
  window.addEventListener('keydown', (e) => {
    const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
    if (e.key === 'h' && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) {
      held = !held;
      clearTimeout(timer);
      if (held) {
        carding = false;
        dropHint();
        hide();
      }
      else wake();
      return;
    }
    wake();
  });
  mouse.addEventListener('change', wake);
  onAutoHide = wake; // Always show brings them back at once; Hide when idle starts the timer
  schedule();
}
