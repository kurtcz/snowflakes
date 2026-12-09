// The bars get out of the way while the flake is watched, as a video player's
// controls do: with a mouse, they slide off the screen after a few still seconds and come back
// as soon as it moves or a key is pressed. H hides or shows them for good, for
// a screenshot or a screen recording. Phones and tablets, with no mouse to
// move, keep the bars up (H still works with a keyboard). Detail ▸ Controls ▸
// Always show turns the sliding off on this device (remembered); H still works.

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

export function initIdle(busy: () => boolean) {
  const body = document.body;
  let held = false; // hidden with H: stays hidden until H again
  let timer = 0;
  let over = false; // the pointer is on a bar, a menu or a panel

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
    // An open menu or dialog keeps them up (the album's stays in the page, hidden, when closed).
    const open = [...document.querySelectorAll<HTMLElement>('.menu, [role="dialog"]')].some((e) => e.offsetWidth > 0);
    if (over || busy() || open) schedule();
    else hide();
  };
  const wake = () => {
    if (held) return;
    if (body.classList.contains('calm')) {
      yieldFor(350); // the 0.3 s slide in
      body.classList.remove('calm');
    }
    schedule();
  };

  window.addEventListener('pointermove', (e) => {
    over = !!(e.target as Element | null)?.closest?.('#hud, #modes, .menu, #journal, [role="dialog"], .p-grip, .j-grip, #skypanel');
    if (e.pointerType === 'mouse') wake();
  });
  window.addEventListener('pointerdown', wake);
  document.addEventListener('mouseleave', () => (over = false));
  window.addEventListener('keydown', (e) => {
    const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
    if (e.key === 'h' && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) {
      held = !held;
      clearTimeout(timer);
      if (held) hide();
      else wake();
      return;
    }
    wake();
  });
  mouse.addEventListener('change', wake);
  onAutoHide = wake; // Always show brings them back at once; Hide when idle starts the timer
  schedule();
}
