// A switcher between the demo and the prototypes built on it, so each one stays
// a click away. Prototypes are kept for coming back to, not as finished modes.

export type Mode = 'demo' | 'puzzle' | 'sky' | 'map';

interface Entry {
  mode: Mode;
  label: string;
  title: string;
  query: string; // what selects it, after "?"
}

const ENTRIES: Entry[] = [
  { mode: 'demo', label: 'Snowflakes', title: 'The original demo: endless grown flakes, and Steer', query: '' },
  {
    mode: 'puzzle',
    label: 'Reverse the weather',
    title: 'Prototype (idea A): spell the weather that grew a target flake. Parked: the centre decides how the rim looks',
    query: 'puzzle',
  },
  {
    mode: 'sky',
    label: "Today's flake",
    title: 'Prototype (idea 4): the flake growing in the cloud over a place today, from the forecast, and whether it reaches the ground',
    query: 'sky',
  },
  {
    mode: 'map',
    label: 'Morphology map',
    title: 'Prototype (idea 9): the Nakaya diagram drawn with real flakes. Drag to zoom, click a cell to grow it full size',
    query: 'map',
  },
];

export function initNav(current: Mode) {
  const nav = document.createElement('nav');
  nav.id = 'modes';
  nav.setAttribute('aria-label', 'Demo and prototypes');
  for (const e of ENTRIES) {
    const here = e.mode === current;
    const item = document.createElement(here ? 'span' : 'a');
    item.textContent = e.label;
    item.title = e.title;
    if (here) item.setAttribute('aria-current', 'page');
    else (item as HTMLAnchorElement).href = location.pathname + (e.query ? `?${e.query}` : '');
    nav.append(item);
  }
  document.body.append(nav);
}
