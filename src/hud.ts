// A small Nakaya diagram in the corner: the flake's weather path, with a marker
// that follows the crystal's growth from one stage's conditions to the next.
// In Steer mode it grows into a pad: dragging sets the weather the flake grows in.

import { S_FULL, T_RANGE, waterSaturation, type FlakeRecipe, type WeatherPoint } from './params';
import { BUCKETS, S_RANGE, DOTS, dequantize, padPath, quantize, regimeLabel, shapeAt, type Code } from './steer';
import { constantColumn, describe as describeColumn } from './column';

const W = 150;
const H = 74;
const PAD = { l: 14, r: 6, t: 4, b: 14 };
const SVG = 'http://www.w3.org/2000/svg';
const BLEND = 0.06; // matches STAGE_BLEND in backend.ts

// Warm air on the left, as in Nakaya's own diagram; humidity rises upwards.
const x = (t: number) => PAD.l + ((T_RANGE[1] - t) / (T_RANGE[1] - T_RANGE[0])) * (W - PAD.l - PAD.r);
const y = (s: number) => H - PAD.b - s * (H - PAD.t - PAD.b);
const xy = (p: WeatherPoint) => `${x(p.t)},${y(p.s)}`;

function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>) {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
}

const degrees = (t: number) => `${String(Math.round(t)).replace('-', '\u2212')}\u202f°C`;
// Vapour beyond ice saturation, in g/m³ (the diagram's own units).
const humidity = (s: number) => `${(s * S_FULL).toFixed(2)}\u202fg/m³`;

// A random flake names its stage's regime; a steered one, the shape its weather
// grows. In the column band both name the column (src/column.ts), except
// where the flakes stay plates (the Music tab).
const describeWeather = (w: WeatherPoint, regime?: string, plates = false) => {
  const col = plates ? null : constantColumn(quantize(w));
  const name = col ? describeColumn(col, [{ ...w, len: 1 }]) : regimeLabel(regime ?? shapeAt(w));
  return `${name} · ${degrees(w.t)} · humidity ${humidity(w.s)}`;
};

export class WeatherHud {
  /** The flakes stay plates (the Music tab): the column band names its plate. */
  plates = false;
  /** Called while the player drags on the pad (Steer mode only). */
  onSteer?: (w: WeatherPoint) => void;
  /** Called when the player presses the pad (Steer mode only). */
  onPress?: () => void;

  private svg: SVGSVGElement;
  private trail: SVGPolylineElement;
  private done: SVGPolylineElement;
  private dot: SVGCircleElement;
  private handle: SVGCircleElement;
  private readout: HTMLDivElement;
  private shown = '';
  private dragging = false;
  private recipe: FlakeRecipe | null = null;
  private steered: Code[] | null = null;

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
    // Vertical axis: vapour beyond ice saturation, in g/m³ as on Nakaya's and
    // Libbrecht's charts (not a weather report's relative humidity).
    for (const g of [0.1, 0.2, 0.3]) {
      this.svg.appendChild(el('line', { x1: PAD.l, x2: W - PAD.r, y1: y(g / S_FULL), y2: y(g / S_FULL), class: 'grid' }));
    }
    const mid = (PAD.t + H - PAD.b) / 2;
    const axis = el('text', { x: 0, y: 0, class: 'axis', transform: `translate(${PAD.l - 4} ${mid}) rotate(-90)` });
    axis.textContent = 'humidity g/m³ →';
    axis.appendChild(el('title', {})).textContent =
      `Water vapour in the air beyond ice saturation, from none to ${S_FULL} g/m³ at the top; grid lines every 0.1 g/m³`;
    this.svg.appendChild(axis);
    // Water saturation: where clouds sit. Above it the air holds more vapour
    // than liquid water would allow, which happens in the lab, rarely in a sky.
    const arc: string[] = [];
    for (let i = 0; i <= 40; i++) {
      const t = T_RANGE[0] + (i / 40) * (T_RANGE[1] - T_RANGE[0]);
      arc.push(xy({ t, s: waterSaturation(t) }));
    }
    this.svg.appendChild(el('polyline', { points: arc.join(' '), class: 'saturation' }));
    const hit = this.svg.appendChild(el('polyline', { points: arc.join(' '), class: 'saturation-hit' }));
    hit.appendChild(el('title', {})).textContent =
      'Water saturation: clouds sit near this line. Above it, only in the lab.';
    for (const { at: a, label, column } of DOTS) {
      const c = el('circle', { cx: x(a.t), cy: y(a.s), r: 1.6, class: column ? 'anchor column' : 'anchor' });
      c.appendChild(el('title', {})).textContent = label;
      this.svg.appendChild(c);
    }
    this.trail = this.svg.appendChild(el('polyline', { class: 'trail' }));
    this.done = this.svg.appendChild(el('polyline', { class: 'done' }));
    this.handle = this.svg.appendChild(el('circle', { r: 5, class: 'handle' }));
    this.dot = this.svg.appendChild(el('circle', { r: 3, class: 'dot' }));
    parent.prepend(this.svg);
    // The conditions at the growing tips, in words, under the diagram.
    this.readout = document.createElement('div');
    this.readout.id = 'conditions';
    this.svg.after(this.readout);

    // Steering: drag anywhere on the pad. Pointer capture keeps the drag alive
    // when the finger leaves the diagram.
    const toWeather = (e: PointerEvent): WeatherPoint => {
      const m = this.svg.getScreenCTM()!.inverse();
      const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m);
      const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
      return {
        t: clamp(T_RANGE[1] - ((p.x - PAD.l) / (W - PAD.l - PAD.r)) * (T_RANGE[1] - T_RANGE[0]), T_RANGE[0], T_RANGE[1]),
        s: clamp((H - PAD.b - p.y) / (H - PAD.t - PAD.b), S_RANGE[0], S_RANGE[1]),
      };
    };
    this.svg.addEventListener('pointerdown', (e) => {
      if (!this.svg.classList.contains('steer')) return;
      e.stopPropagation();
      this.svg.setPointerCapture(e.pointerId);
      this.dragging = true;
      this.onPress?.();
      this.onSteer?.(toWeather(e));
    });
    this.svg.addEventListener('pointermove', (e) => {
      if (this.svg.hasPointerCapture(e.pointerId)) this.onSteer?.(toWeather(e));
    });
    const release = () => (this.dragging = false);
    this.svg.addEventListener('pointerup', release);
    this.svg.addEventListener('pointercancel', release);
    this.svg.addEventListener('click', (e) => e.stopPropagation());
  }

  /** Steer mode: the diagram becomes a large pad that takes input. */
  setInteractive(on: boolean) {
    this.svg.classList.toggle('steer', on);
  }

  /** The live handle position (Steer mode). */
  setHandle(w: WeatherPoint | null) {
    this.handle.style.display = w ? '' : 'none';
    if (!w) return;
    this.handle.setAttribute('cx', String(x(w.t)));
    this.handle.setAttribute('cy', String(y(w.s)));
    // While dragging, show what is being set; otherwise update() shows the tips.
    if (this.dragging) this.show(w);
  }

  private show(w: WeatherPoint, regime?: string) {
    const text = describeWeather(w, regime, this.plates);
    if (text !== this.shown) this.readout.textContent = this.shown = text;
  }

  setRecipe(r: FlakeRecipe) {
    this.recipe = r;
    this.steered = null;
    this.trail.setAttribute('points', r.path.map(xy).join(' '));
    this.update(0);
  }

  /** A steered flake: the path set so far (padded with its last point ahead). */
  setSteered(codes: Code[]) {
    this.steered = codes;
    this.trail.setAttribute('points', padPath(codes).map((c) => xy(dequantize(c))).join(' '));
  }

  /** f: crystal radius as a fraction of its final size. */
  update(f: number) {
    const pts = this.steered ? this.steeredPoints(f) : this.stagePoints(f);
    if (!pts) return;
    const cur = pts[pts.length - 1];
    this.done.setAttribute('points', pts.map(xy).join(' '));
    this.dot.setAttribute('cx', String(x(cur.t)));
    this.dot.setAttribute('cy', String(y(cur.s)));
    if (!this.dragging) this.show(cur, this.steered ? undefined : this.recipe?.regimes[pts.length - 1]);
  }

  // Same interpolation as the GPU (prepare.wgsl): bucket centres spread over the radius.
  private steeredPoints(f: number): WeatherPoint[] {
    const path = padPath(this.steered!).map(dequantize);
    const k = Math.min(BUCKETS - 1, Math.max(0, f * BUCKETS - 0.5));
    const i = Math.floor(k);
    const a = path[i];
    const b = path[Math.min(i + 1, BUCKETS - 1)];
    const w = k - i;
    return [...path.slice(0, i + 1), { t: a.t + (b.t - a.t) * w, s: a.s + (b.s - a.s) * w }];
  }

  private stagePoints(f: number): WeatherPoint[] | null {
    const r = this.recipe;
    if (!r) return null;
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
    return pts;
  }
}
