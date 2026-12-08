# Snowflakes

Endless, physically grown snowflakes. Every flake is grown on the GPU with the
Gravner–Griffeath snow crystal model (hexagonal lattice: vapour diffusion,
freezing, attachment, melting) and rendered as a thin, back-lit plate of ice.

Each seed picks a "weather path" — 1–3 growth regimes blended by crystal radius —
the way a real flake records the conditions it fell through. The seed is in the
URL hash, so any flake can be shared and regrown exactly.

## Run

```bash
npm install
npm run dev
```

Needs WebGPU (Chrome/Edge, Safari 26+, Firefox on Windows).

Space / click / **New**: next flake · **Auto**: cycle automatically.

URL options: `?n=1024` lattice size, `?auto=0` stay on one flake,
`?sigma=0` disable noise (perfect symmetry).

## Layout

- `src/shaders/sim.wgsl` — the growth model (two passes per step)
- `src/shaders/height.wgsl` — state → render texture
- `src/shaders/render.wgsl` — ice + backlight rendering
- `src/params.ts` — seed → growth regimes
- `src/engine.ts` — WebGPU plumbing; `src/main.ts` — loop and UI
