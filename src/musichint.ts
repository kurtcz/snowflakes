// The Music tab's first hint: a card above the Source button saying that the tab
// plays nothing by itself; it listens to a sound the player picks (the
// microphone, or a song file) and grows a flake from it. It comes up each time
// the tab opens without a sound, until a sound has been picked once on this
// device; after that the status line's "choose a sound (Source)" is enough.

const KEY = 'snowflakes.music.picked';

export const soundPickedBefore = () => {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
};

/** A sound was picked: the hint has done its job on this device. */
export const rememberSoundPicked = () => {
  try {
    localStorage.setItem(KEY, '1');
  } catch {
    // Private mode: the hint comes back next visit.
  }
};

type Choice = { label: string; title: string; disabled?: boolean; select: () => void };

/** Show the hint above `button`; returns a function that closes it. */
export function musicHint(button: HTMLElement, mic: Choice, file: Choice): () => void {
  const card = document.createElement('div');
  card.className = 'menu music-hint';
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-label', 'Pick a sound');

  const title = document.createElement('strong');
  title.textContent = 'A visualizer, not a player';
  const blurb = document.createElement('p');
  blurb.textContent =
    'This tab plays no music of its own. Pick a sound and a snowflake grows from it: play music near the microphone, or open a song from this device.';
  const more = document.createElement('p');
  more.className = 'music-hint-more';
  more.textContent = 'Treble makes the weather colder, bass warmer, loud passages branch. Source (U) changes it later.';

  const actions = document.createElement('div');
  actions.className = 'message-actions';
  const later = document.createElement('button');
  later.type = 'button';
  later.textContent = 'Not now';
  const make = (c: Choice) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'primary';
    b.textContent = c.label;
    b.title = c.title;
    b.disabled = !!c.disabled;
    b.onclick = () => {
      close();
      c.select();
    };
    return b;
  };
  actions.append(later, make(file), make(mic));
  card.append(title, blurb, more, actions);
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

  const close = () => {
    if (!card.isConnected) return;
    card.remove();
    removeEventListener('pointerdown', onDown, true);
    removeEventListener('keydown', onKey, true);
    removeEventListener('resize', place);
  };
  // A click elsewhere (the Source button included) or Esc puts it away for this visit.
  const onDown = (e: PointerEvent) => {
    if (!card.contains(e.target as Node)) close();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
    } else if (e.key === 'u' && !e.metaKey && !e.ctrlKey) close(); // U opens the Source menu instead
  };
  later.onclick = close;
  card.addEventListener('click', (e) => e.stopPropagation());
  addEventListener('pointerdown', onDown, true);
  addEventListener('keydown', onKey, true);
  addEventListener('resize', place);
  return close;
}
