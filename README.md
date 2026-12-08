# Snowflakes

Endless, physically grown snowflakes. Every flake is grown on the GPU with the
Gravner–Griffeath snow crystal model (hexagonal lattice: vapour diffusion,
freezing, attachment, melting) and rendered as a thin, back-lit plate of ice.

Each seed picks a "weather path" — 1–3 growth regimes blended by crystal radius —
the way a real flake records the conditions it fell through. The seed is in the
URL hash, so any flake can be shared and regrown exactly: stage blending, the
simulation window, growth rings and stopping are all decided on the GPU from the
crystal's own radius, so the result does not depend on frame rate (bit-identical
on the same GPU).

The rendering imitates snowflake macro photography: refraction of a coloured
backlight, relief, rim and specular light, thin-film tints, growth-ring ridges
where the conditions changed, a tilted plane of focus, bokeh, bloom and grain —
all varied per seed.

## Run

```bash
npm install
npm run dev
```

Needs WebGPU (Chrome/Edge, Safari 26+, Firefox on Windows).

Space / click / **New**: next flake · **Auto**: cycle automatically ·
S / **Save**: high-resolution PNG (4096 px long side).

URL options: `?n=1024` lattice size, `?auto=0` stay on one flake,
`?sigma=0` disable noise (perfect symmetry), `?ringw=0.6` growth-ring height.

## Layout

- `src/shaders/prepare.wgsl` — per-step parameters and dispatch size, from the radius
- `src/shaders/sim.wgsl` — the growth model (two passes per step)
- `src/shaders/height.wgsl` — state → render texture
- `src/shaders/shade.wgsl` — ice + backlight shading to an HDR scene texture
- `src/shaders/post.wgsl` — depth of field, bloom, grain, tone map
- `src/params.ts` — seed → growth regimes and photographic look
- `src/engine.ts` — WebGPU plumbing; `src/main.ts` — loop and UI
