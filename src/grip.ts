// A handle that resizes a panel docked on the right: its width beside the flake on
// wide screens, its height as a sheet at the bottom on phones. Drag it, or focus it
// and use the arrow keys. The size is remembered per panel in localStorage.

/** Phones: docked panels become sheets over the lower part of the screen (as in style.css). */
export const sheet = matchMedia('(max-width: 760px)');

/** The widest a panel docked on the right may be (narrower when the button bar needs the room). */
export const PANEL_MAX = 520;

/**
 * The width the button bar needs beside a docked panel: the left column (the
 * weather pad and the status line) and the buttons beside it. `wrap`: the buttons
 * may wrap into two rows (the album's bar); otherwise they keep to one (Today's
 * flake's). Either way a wide panel
 * never pushes the buttons under the pad, which would lift the pad up.
 */
export function hudNeed(wrap = false): number {
  const hud = document.querySelector<HTMLElement>('#hud');
  if (!hud) return 0;
  const left = hud.querySelector<HTMLElement>('#left');
  const shown = [...(hud.querySelector('#controls')?.children ?? [])].filter((b) => (b as HTMLElement).offsetWidth > 0) as HTMLElement[];
  if (!shown.length) return 0;
  const widths = shown.map((b) => b.offsetWidth);
  const gap = 8; // #controls' gap, in both directions
  const one = widths.reduce((sum, w) => sum + w, 0) + gap * (widths.length - 1);
  const rows = wrap ? 2 : 1;
  // The narrowest width that packs the buttons, in order as the browser wraps them, into `rows` rows.
  const packs = (w: number) => {
    let n = 1;
    let x = -gap;
    for (const b of widths) {
      if (x + gap + b > w && x > 0) {
        n++;
        x = b;
      } else x += gap + b;
    }
    return n <= rows;
  };
  let controls = Math.max(...widths);
  while (controls < one && !packs(controls)) controls += 4;
  const pad = 28 + 12 + 8; // the HUD's side padding, its column gap, the gap to the panel
  return (left?.offsetWidth ?? 0) + Math.min(controls, one) + 2 + pad;
}

export interface PanelSize {
  w?: number;
  h?: number;
}

export interface GripOptions {
  panel: HTMLElement;
  /** localStorage key for the size. */
  key: string;
  /** The allowed width and sheet height, in CSS pixels. */
  limits: () => { w: readonly [number, number]; h: readonly [number, number] };
  /** Lay the panel out at this size (clamped; a missing one means the default). */
  apply: (size: PanelSize) => void;
  /** The handle's own class (default "j-grip", which sits inside the panel). */
  className?: string;
}

export function panelGrip(o: GripOptions) {
  const size: PanelSize = (() => {
    try {
      return JSON.parse(localStorage.getItem(o.key) ?? '{}') ?? {};
    } catch {
      return {};
    }
  })();
  const clamp = (v: number, [lo, hi]: readonly [number, number]) => Math.round(Math.min(hi, Math.max(lo, v)));
  const reapply = () => {
    const { w, h } = o.limits();
    o.apply({ w: size.w ? clamp(size.w, w) : undefined, h: size.h ? clamp(size.h, h) : undefined });
  };
  const set = (px: number) => {
    const { w, h } = o.limits();
    if (sheet.matches) size.h = clamp(px, h);
    else size.w = clamp(px, w);
    reapply();
  };
  const save = () => {
    try {
      localStorage.setItem(o.key, JSON.stringify(size));
    } catch {
      /* the size is only a convenience */
    }
  };

  const grip = document.createElement('div');
  grip.className = o.className ?? 'j-grip';
  grip.tabIndex = 0;
  grip.setAttribute('role', 'separator');
  grip.title = 'Drag to make the panel bigger or smaller';
  const current = () => (sheet.matches ? o.panel.offsetHeight : o.panel.offsetWidth);
  grip.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    grip.setPointerCapture(e.pointerId);
    grip.classList.add('dragging');
    // Keep the panel's edge where it was grabbed, wherever on the handle that was.
    const r = o.panel.getBoundingClientRect();
    const offset = sheet.matches ? e.clientY - r.top : e.clientX - r.left;
    const move = (ev: PointerEvent) =>
      set(sheet.matches ? r.bottom - (ev.clientY - offset) : r.right - (ev.clientX - offset));
    const up = () => {
      grip.classList.remove('dragging');
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('pointerup', up);
      grip.removeEventListener('pointercancel', up);
      save();
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', up);
    grip.addEventListener('pointercancel', up);
  });
  grip.addEventListener('click', (e) => e.stopPropagation());
  grip.addEventListener('keydown', (e) => {
    const grow = sheet.matches ? { ArrowUp: 1, ArrowDown: -1 } : { ArrowLeft: 1, ArrowRight: -1 };
    const d = grow[e.key as keyof typeof grow];
    if (!d) return;
    e.preventDefault();
    e.stopPropagation();
    set(current() + d * 40);
    save();
  });
  sheet.addEventListener('change', reapply);
  window.addEventListener('resize', reapply);
  reapply();
  return { grip, reapply };
}

/**
 * A handle for a panel docked like Today's flake and The Fall: on wide screens its
 * width (--panel-w on the body), on phones where its top edge sits (--panel-top);
 * style.css lays out the panel, the flake and the HUD from those. The panel scrolls,
 * so the handle is its own element on the panel's edge, added to the body here.
 */
export function dockedGrip(panel: HTMLElement, key: string) {
  const body = document.body.style;
  // On phones the sheet ends above the button bar: where, style.css says.
  const bottomEdge = () => innerHeight - (parseFloat(getComputedStyle(panel).bottom) || 0);
  const { grip, reapply } = panelGrip({
    panel,
    key,
    className: 'p-grip',
    limits: () => ({
      w: [300, Math.max(300, Math.min(PANEL_MAX, innerWidth - hudNeed()))],
      h: [160, Math.max(160, bottomEdge() - 0.22 * innerHeight)],
    }),
    apply: ({ w, h }) => {
      if (w) body.setProperty('--panel-w', `${w}px`);
      else body.removeProperty('--panel-w');
      if (h) body.setProperty('--panel-top', `${Math.round(bottomEdge() - h)}px`);
      else body.removeProperty('--panel-top');
    },
  });
  const hud = document.querySelector('#hud');
  if (hud) new ResizeObserver(reapply).observe(hud);
  document.body.append(grip);
  return grip;
}
