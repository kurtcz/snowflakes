// Lighting modes (idea 8): the player picks the light instead of the seed. The
// seed still picks hue, lens and bokeh; the mode picks how the ice is lit.
// Shading only, so a flake's shape and link stay the same in every light.

export const LIGHTS = [
  { key: 'photo', label: 'Photo', title: "The seed's own backlight, as in snowflake macro photographs" },
  { key: 'dark', label: 'Dark field', title: 'Bright ice on black: only edges, ridges and steps scatter light into the lens' },
  { key: 'rheinberg', label: 'Rheinberg', title: 'A coloured stop behind the flake and a ring of the opposite colour, caught by its slopes' },
  { key: 'frost', label: 'Frosted', title: 'The flake on a bright frosted pane: its slopes bend the light away and show as grey lines' },
  { key: 'glacier', label: 'Glacier', title: 'Clear ice against a pale blue sky: rounded edges catch a low light on one side and shade on the other' },
] as const;

const STORE = 'snowflakes.light';

/** The mode from ?light=<key>, else the saved one, else the photograph. */
export function loadLight(query: URLSearchParams): number {
  const pick = (key: string | null) => LIGHTS.findIndex((l) => l.key === key);
  const fromQuery = pick(query.get('light'));
  if (fromQuery >= 0) return fromQuery;
  try {
    return Math.max(0, pick(localStorage.getItem(STORE)));
  } catch {
    return 0;
  }
}

export function saveLight(i: number) {
  try {
    localStorage.setItem(STORE, LIGHTS[i].key);
  } catch {
    // Private mode: the choice lasts for this page only.
  }
}
