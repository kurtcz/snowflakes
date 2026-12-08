// A small Nakaya diagram in the corner: the flake's weather path, with a marker
// that follows the crystal's growth from one stage's conditions to the next.

import { ANCHORS, T_RANGE, type FlakeRecipe } from './params';

const W = 150;
const H = 74;
const PAD = { l: 6, r: 6, t: 6, b: 14 };
const SVG = 'http://www.w3.org/2000/svg';
const BLEND = 0.06; // matches Recipe.blend in engine.ts

// Warm air on the left, as in Nakaya's own diagram; humidity rises upwards.
const x = (t: number) => PAD.l + ((T_RANGE[1] - t) / (T_RANGE[1] - T_RANGE[0])) * (W - PAD.l - PAD.r);
const y = (s: number) => H - PAD.b - s * (H - PAD.t - PAD.b);

function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>) {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
}

export class WeatherHud {
  private svg: SVGSVGElement;
  private trail: SVGPolylineElement;
  private done: SVGPolylineElement;
  private dot: SVGCircleElement;
  private recipe: FlakeRecipe | null = null;

  constructor(parent: HTMLElement) {
    this.svg = el('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, id: 'nakaya' });
    this.svg.appendChild(el('rect', {
      x: PAD.l, y: PAD.t, width: W - PAD.l - PAD.r, height: H - PAD.t - PAD.b, class: 'frame',
    }));
    for (const t of [-5, -10, -15, -20]) {
      this.svg.appendChild(el('line', { x1: x(t), x2: x(t), y1: PAD.t, y2: H - PAD.b, class: 'grid' }));
      const label = el('text', { x: x(t), y: H - 3, class: 'tick' });
      label.textContent = `${t}°`.replace('-', '−');
      this.svg.appendChild(label);
    }
    for (const a of Object.values(ANCHORS)) {
      const c = el('circle', { cx: x(a.t), cy: y(a.s), r: 1.6, class: 'anchor' });
      c.appendChild(el('title', {})).textContent = a.label;
      this.svg.appendChild(c);
    }
    this.trail = this.svg.appendChild(el('polyline', { class: 'trail' }));
    this.done = this.svg.appendChild(el('polyline', { class: 'done' }));
    this.dot = this.svg.appendChild(el('circle', { r: 3, class: 'dot' }));
    parent.prepend(this.svg);
  }

  setRecipe(r: FlakeRecipe) {
    this.recipe = r;
    this.trail.setAttribute('points', r.path.map((p) => `${x(p.t)},${y(p.s)}`).join(' '));
    this.update(0);
  }

  /** f: crystal radius as a fraction of its final size. */
  update(f: number) {
    const r = this.recipe;
    if (!r) return;
    // Stage i is in effect from the end of stage i-1, blending in over BLEND.
    let i = 0;
    while (i + 1 < r.stages.length && f > r.stages[i].until) i++;
    const pts = r.path.slice(0, i + 1).map((p) => ({ ...p }));
    if (i > 0) {
      const k = Math.min(1, (f - r.stages[i - 1].until) / BLEND);
      const a = r.path[i - 1];
      const b = r.path[i];
      pts[i] = { t: a.t + (b.t - a.t) * k, s: a.s + (b.s - a.s) * k };
    }
    const cur = pts[pts.length - 1];
    this.done.setAttribute('points', pts.map((p) => `${x(p.t)},${y(p.s)}`).join(' '));
    this.dot.setAttribute('cx', String(x(cur.t)));
    this.dot.setAttribute('cy', String(y(cur.s)));
  }
}
