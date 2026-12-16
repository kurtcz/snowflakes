// A switcher between the demo and the prototypes built on it, so each one stays
// a click away. Prototypes are kept for coming back to, not as finished modes.

export type Mode = 'demo' | 'music' | 'puzzle' | 'sky' | 'map' | 'fall' | 'globe' | 'column';

interface Entry {
  mode: Mode;
  label: string;
  short: string; // the label on a phone, where the full ones don't fit in a row
  title: string;
  query: string; // what selects it, after "?"
}

const ENTRIES: Entry[] = [
  { mode: 'demo', label: 'Snowflakes', short: 'Flakes', title: 'The original demo: endless grown flakes, and Steer', query: '' },
  {
    mode: 'music',
    label: 'Music',
    short: 'Music',
    title: 'A song grows the flake, like an old media-player visualizer: play a file or use the microphone. Silence stops the growth',
    query: 'music',
  },
  {
    mode: 'puzzle',
    label: 'Puzzle',
    short: 'Puzzle',
    title: 'Prototype (idea A, Reverse the weather): spell the weather that grew a target flake. Parked: the centre decides how the rim looks',
    query: 'puzzle',
  },
  {
    mode: 'sky',
    label: "Today's flake",
    short: 'Today',
    title: 'Prototype (idea 4): the flake growing in the cloud over a place today, from the forecast, and whether it reaches the ground',
    query: 'sky',
  },
  {
    mode: 'map',
    label: 'Morphology map',
    short: 'Map',
    title: 'Prototype (idea 9): the Nakaya diagram drawn with real flakes. Drag to zoom, click a cell to grow it full size',
    query: 'map',
  },
  {
    mode: 'fall',
    label: 'The Fall',
    short: 'Fall',
    title: 'Prototype (idea B): fall 3 km through the cloud as the flake. What you fly through is what you become',
    query: 'fall',
  },
  {
    mode: 'globe',
    label: 'Snow globe',
    short: 'Globe',
    title: 'Prototype (idea 7): a glass globe full of real grown flakes. Drag it (or tilt the phone) to shake the snow',
    query: 'globe',
  },
  {
    mode: 'column',
    label: 'Columns',
    short: 'Columns',
    title: 'Prototype: the columns, needles and capped columns a 2D lattice cannot grow, from two growth rates and the lattice\'s plates, ray-marched. Drag to turn it',
    query: 'column',
  },
];

export function initNav(current: Mode) {
  const nav = document.createElement('nav');
  nav.id = 'modes';
  nav.setAttribute('aria-label', 'Demo and prototypes');
  // The tabs scroll inside the pill when they don't fit (phones); the pill itself stays put.
  const track = document.createElement('div');
  track.className = 'track';
  for (const e of ENTRIES) {
    const here = e.mode === current;
    const item = document.createElement(here ? 'span' : 'a');
    const full = document.createElement('span');
    full.className = 'full';
    full.textContent = e.label;
    const short = document.createElement('span');
    short.className = 'short';
    short.textContent = e.short;
    short.setAttribute('aria-hidden', 'true');
    item.append(full, short);
    item.title = e.title;
    if (here) item.setAttribute('aria-current', 'page');
    else (item as HTMLAnchorElement).href = location.pathname + (e.query ? `?${e.query}` : '');
    track.append(item);
  }
  // A cut-off edge fades out and carries an arrow that pages the row that way.
  const arrow = (dir: -1 | 1) => {
    const b = document.createElement('button');
    b.className = dir < 0 ? 'more more-prev' : 'more more-next';
    b.type = 'button';
    b.tabIndex = -1; // the links themselves are reachable by keyboard
    b.setAttribute('aria-hidden', 'true');
    b.textContent = dir < 0 ? '‹' : '›';
    b.addEventListener('click', () => track.scrollBy({ left: dir * track.clientWidth * 0.7, behavior: 'smooth' }));
    return b;
  };
  nav.append(track, arrow(-1), arrow(1));
  document.body.append(nav);

  const sync = () => {
    const max = track.scrollWidth - track.clientWidth;
    nav.classList.toggle('more-left', track.scrollLeft > 2);
    nav.classList.toggle('more-right', track.scrollLeft < max - 2);
  };
  track.addEventListener('scroll', sync, { passive: true });
  new ResizeObserver(sync).observe(track);
  // Open with the current tab in view (the last prototypes start off-screen on a phone).
  const here = track.querySelector<HTMLElement>('[aria-current]');
  if (here && here.offsetLeft + here.offsetWidth > track.clientWidth)
    track.scrollLeft = here.offsetLeft - (track.clientWidth - here.offsetWidth) / 2;
  sync();
}
