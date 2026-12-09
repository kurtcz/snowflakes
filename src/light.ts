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

/** Any light but `not`: Random gives each new flake one of the others. */
export const otherLight = (not: number) => (not + 1 + Math.floor(Math.random() * (LIGHTS.length - 1))) % LIGHTS.length;

/**
 * The mode from ?light=<key>, else the saved one, else the photograph. `random`
 * (?light=random, or saved) starts on a light picked at random.
 */
export function loadLight(query: URLSearchParams): { light: number; random: boolean } {
  const pick = (key: string | null) => LIGHTS.findIndex((l) => l.key === key);
  let key = query.get('light');
  if (key !== 'random' && pick(key) < 0) {
    try {
      key = localStorage.getItem(STORE);
    } catch {
      key = null;
    }
  }
  if (key === 'random') return { light: Math.floor(Math.random() * LIGHTS.length), random: true };
  return { light: Math.max(0, pick(key)), random: false };
}

export function saveLight(i: number | 'random') {
  try {
    localStorage.setItem(STORE, i === 'random' ? 'random' : LIGHTS[i].key);
  } catch {
    // Private mode: the choice lasts for this page only.
  }
}
