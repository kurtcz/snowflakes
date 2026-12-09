// The bars get out of the way while the flake is watched, as a video player's
// controls do: with a mouse, they slide off the screen after a few still seconds and come back
// as soon as it moves or a key is pressed. H hides or shows them for good, for
// a screenshot or a screen recording. Phones and tablets, with no mouse to
// move, keep the bars up (H still works with a keyboard).

const IDLE_MS = 3000;

export function initIdle(busy: () => boolean) {
  const body = document.body;
  const mouse = matchMedia('(hover: hover) and (pointer: fine)');
  let held = false; // hidden with H: stays hidden until H again
  let timer = 0;
  let over = false; // the pointer is on a bar, a menu or a panel

  const hide = () => body.classList.add('calm');
  const schedule = () => {
    clearTimeout(timer);
    if (!held && mouse.matches) timer = window.setTimeout(tryHide, IDLE_MS);
  };
  const tryHide = () => {
    // An open menu or dialog keeps them up (the album's stays in the page, hidden, when closed).
    const open = [...document.querySelectorAll<HTMLElement>('.menu, [role="dialog"]')].some((e) => e.offsetWidth > 0);
    if (over || busy() || open) schedule();
    else hide();
  };
  const wake = () => {
    if (held) return;
    body.classList.remove('calm');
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
  schedule();
}
