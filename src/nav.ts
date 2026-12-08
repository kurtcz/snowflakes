// A switcher between the demo and the prototypes built on it, so each one stays
// a click away. Prototypes are kept for coming back to, not as finished modes.

export type Mode = 'demo' | 'puzzle' | 'sky' | 'map' | 'fall' | 'globe';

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
    mode: 'puzzle',
    label: 'Reverse the weather',
    short: 'Reverse',
    title: 'Prototype (idea A): spell the weather that grew a target flake. Parked: the centre decides how the rim looks',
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
];

export function initNav(current: Mode) {
  const nav = document.createElement('nav');
  nav.id = 'modes';
  nav.setAttribute('aria-label', 'Demo and prototypes');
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
    nav.append(item);
  }
  document.body.append(nav);
}
