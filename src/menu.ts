// Drop-down menus for the control bar: a button that opens a short list of
// choices just above it (the bar sits at the bottom of the screen), so any
// option is one pick away instead of a click through all the others.

export type MenuItem =
  | {
      label: string;
      /** Small text after the label (a size, a shortcut). */
      hint?: string;
      /** A keyboard shortcut, drawn as a key cap. */
      key?: string;
      title?: string;
      /** A choice (radio): marked when it is the current one. Leave out for an action. */
      checked?: boolean;
      disabled?: boolean;
      select: () => void;
    }
  | { heading: string };

let openMenu: { close: () => void } | null = null;

/**
 * Make `button` open a menu of `items()` (read each time it opens, so the marks
 * are current). The button keeps its own label; update it as the choice changes.
 * Returns a function that opens the menu.
 */
export function dropdown(button: HTMLButtonElement, items: () => MenuItem[]): () => void {
  button.classList.add('has-menu');
  button.setAttribute('aria-haspopup', 'menu');
  button.setAttribute('aria-expanded', 'false');

  const open = () => {
    openMenu?.close();
    const menu = document.createElement('div');
    menu.className = 'menu';
    menu.setAttribute('role', 'menu');
    const entries: HTMLButtonElement[] = [];
    const shortcuts = new Map<string, HTMLButtonElement>(); // a key cap's letter: its item
    for (const it of items()) {
      if ('heading' in it) {
        const h = document.createElement('div');
        h.className = 'menu-heading';
        h.textContent = it.heading;
        menu.append(h);
        continue;
      }
      const b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('role', it.checked === undefined ? 'menuitem' : 'menuitemradio');
      if (it.checked !== undefined) b.setAttribute('aria-checked', String(it.checked));
      b.disabled = !!it.disabled;
      if (it.title || it.key) b.title = [it.title, it.key && `Keyboard shortcut: ${it.key}`].filter(Boolean).join('. ');
      const label = document.createElement('span');
      label.textContent = it.label;
      b.append(label);
      if (it.hint) {
        const hint = document.createElement('small');
        hint.textContent = it.hint;
        b.append(hint);
      }
      if (it.key) {
        const key = document.createElement('kbd');
        key.textContent = it.key;
        key.setAttribute('aria-label', `shortcut ${it.key}`);
        b.append(key);
        shortcuts.set(it.key.toLowerCase(), b);
      }
      b.onclick = (e) => {
        e.stopPropagation();
        close();
        button.focus({ preventScroll: true });
        it.select();
      };
      entries.push(b);
      menu.append(b);
    }
    document.body.append(menu);

    // Above the button, its right edge under the button's, kept on screen.
    const place = () => {
      const r = button.getBoundingClientRect();
      const m = menu.getBoundingClientRect();
      const left = Math.min(Math.max(8, r.right - m.width), innerWidth - m.width - 8);
      const above = r.top - m.height - 6;
      menu.style.left = `${left}px`;
      menu.style.top = `${above >= 8 ? above : Math.min(r.bottom + 6, innerHeight - m.height - 8)}px`;
    };
    place();

    const onDown = (e: PointerEvent) => {
      if (!menu.contains(e.target as Node) && !button.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      // Keys in the menu stay there (Space would grow a new flake, L change the light).
      e.stopPropagation();
      const live = entries.filter((b) => !b.disabled);
      const i = live.indexOf(document.activeElement as HTMLButtonElement);
      const shortcut = !e.metaKey && !e.ctrlKey && !e.altKey ? shortcuts.get(e.key.toLowerCase()) : undefined;
      if (shortcut) {
        // The key cap shown on an item works while the menu is open too.
        e.preventDefault();
        if (!shortcut.disabled) shortcut.click();
      } else if (e.key === 'Escape') {
        close();
        button.focus({ preventScroll: true });
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const step = e.key === 'ArrowDown' ? 1 : -1;
        live[(i + step + live.length) % live.length]?.focus();
      } else if (e.key === 'Home' || e.key === 'End') {
        e.preventDefault();
        (e.key === 'Home' ? live[0] : live.at(-1))?.focus();
      } else if (e.key === 'Tab') close();
    };
    const close = () => {
      if (!menu.isConnected) return;
      menu.remove();
      button.setAttribute('aria-expanded', 'false');
      removeEventListener('pointerdown', onDown, true);
      removeEventListener('resize', place);
      if (openMenu === handle) openMenu = null;
    };
    const handle = { close, button };
    menu.addEventListener('keydown', onKey);
    menu.addEventListener('click', (e) => e.stopPropagation());
    addEventListener('pointerdown', onDown, true);
    // A resize moves it rather than closing it: on phones the keyboard going away
    // (after the message card's Done) resizes the window just as the menu reopens.
    addEventListener('resize', place);
    button.setAttribute('aria-expanded', 'true');
    openMenu = handle;
    (entries.find((b) => b.getAttribute('aria-checked') === 'true' && !b.disabled) ?? entries.find((b) => !b.disabled))?.focus({
      preventScroll: true,
    });
  };

  button.addEventListener('click', (e) => {
    e.stopPropagation();
    if (button.getAttribute('aria-expanded') === 'true') openMenu?.close();
    else open();
  });
  button.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      e.stopPropagation();
      open();
    }
  });
  return open;
}

/** Close whichever menu is open (a shortcut key changed the choice meanwhile). */
export function closeMenus() {
  openMenu?.close();
}
