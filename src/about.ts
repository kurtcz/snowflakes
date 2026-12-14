// About: a small card above its button, styled like the drop-down menus,
// naming the app, its version, its author and where its source is. Closes on a
// click outside, Esc or resize.

import { closeMenus } from './menu';
import { native } from './platform';
// The app's version, as the native builds carry it (bump it in tauri.conf.json).
import { version } from '../src-tauri/tauri.conf.json';

const REPO = 'https://github.com/kurtcz/snowflakes';

export function about(button: HTMLButtonElement) {
  button.setAttribute('aria-haspopup', 'dialog');
  button.setAttribute('aria-expanded', 'false');
  let card: HTMLDivElement | null = null;

  const close = () => {
    if (!card) return;
    card.remove();
    card = null;
    button.setAttribute('aria-expanded', 'false');
    removeEventListener('pointerdown', onDown, true);
    removeEventListener('keydown', onKey, true);
    removeEventListener('resize', close);
  };
  const onDown = (e: PointerEvent) => {
    if (!card?.contains(e.target as Node) && !button.contains(e.target as Node)) close();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    close();
    button.focus({ preventScroll: true });
  };

  const open = () => {
    closeMenus();
    card = document.createElement('div');
    card.className = 'menu about';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', 'About Snowflakes');
    const title = document.createElement('strong');
    title.textContent = 'Snowflakes';
    const ver = document.createElement('p');
    ver.className = 'version';
    ver.textContent = `Version ${version}`;
    const blurb = document.createElement('p');
    blurb.textContent = 'Endless, physically grown snowflakes: no two alike.';
    const by = document.createElement('p');
    by.textContent = '© 2026 Tomáš Němec · MIT licence';
    const source = document.createElement('p');
    const link = document.createElement('a');
    link.href = REPO;
    link.target = '_blank';
    link.rel = 'noopener';
    link.textContent = 'Source on GitHub';
    // A webview opens no new windows: the native builds hand the link to the
    // system browser.
    if (native) {
      link.addEventListener('click', (e) => {
        e.preventDefault();
        void import('@tauri-apps/plugin-opener').then(({ openUrl }) => openUrl(REPO));
      });
    }
    source.append(link);
    card.append(title, ver, blurb, by, source);
    card.addEventListener('click', (e) => e.stopPropagation());
    document.body.append(card);

    // Above the button, its right edge under the button's, kept on screen.
    const r = button.getBoundingClientRect();
    const m = card.getBoundingClientRect();
    const left = Math.min(Math.max(8, r.right - m.width), innerWidth - m.width - 8);
    const above = r.top - m.height - 6;
    card.style.left = `${left}px`;
    card.style.top = `${above >= 8 ? above : Math.min(r.bottom + 6, innerHeight - m.height - 8)}px`;

    button.setAttribute('aria-expanded', 'true');
    addEventListener('pointerdown', onDown, true);
    addEventListener('keydown', onKey, true);
    addEventListener('resize', close);
  };

  button.addEventListener('click', (e) => {
    e.stopPropagation();
    if (card) close();
    else open();
  });
}
