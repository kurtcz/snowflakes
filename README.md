# Snowflakes

Endless, physically grown snowflakes. Every flake is grown on the GPU with the
Gravner–Griffeath snow crystal model (hexagonal lattice: vapour diffusion,
freezing, attachment, melting) and rendered as a thin, back-lit plate of ice.

Each seed picks a weather path: a short walk across the Nakaya diagram
(temperature × supersaturation), drifting mostly towards warmer air as the flake
falls. Each point on it selects the growth regime that fits those conditions
(dendrites near −15 °C in humid air, plates near −2 °C and below −17 °C), and the
regimes blend by crystal radius, the way a real flake records the conditions it
fell through. A small diagram in the corner traces the path as the flake grows.
The seed is in the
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

Runs on WebGPU (Chrome/Edge, Safari 26+, Firefox on Windows) and falls back to
WebGL2 elsewhere (needs `EXT_color_buffer_float`, which practically every WebGL2
device has). The same seed grows the same flake on both; the info line shows
which backend is in use, and `?gl=1` forces WebGL2.

`npm run build` makes an installable web app (PWA) in `dist/`: add it to the
home screen or install it from the browser, and it keeps working offline. The
service worker is only registered in production builds; `npm run preview`
serves the build locally.

Space / click / **New**: next flake · **Auto**: cycle automatically ·
S / **Save**: high-resolution PNG (4096 px long side) · **Share**: the system
share sheet (with a PNG where supported), otherwise copies the link ·
← / → / **Back** or browser Back/Forward: walk through the flakes grown so far.

URL options: `?n=1024` lattice size, `?auto=0` stay on one flake,
`?sigma=0` disable noise (perfect symmetry), `?ringw=0.6` growth-ring height.

## Layout

- `src/backend.ts` — what the app needs from a GPU backend, and the uniform layouts both share
- `src/webgpu.ts` — WebGPU backend (compute shaders, indirect dispatch)
- `src/webgl.ts` — WebGL2 backend: the same passes as fragment shaders in `src/shaders/gl/`,
  with a 2×2 control texture in place of the stats buffer
- `src/shaders/prepare.wgsl` — per-step parameters and dispatch size, from the radius
- `src/shaders/sim.wgsl` — the growth model (two passes per step)
- `src/shaders/height.wgsl` — state → render texture
- `src/shaders/shade.wgsl` — ice + backlight shading to an HDR scene texture
- `src/shaders/post.wgsl` — depth of field, bloom, grain, tone map
- `src/params.ts` — seed → weather path, growth regimes and photographic look
- `src/hud.ts` — the Nakaya diagram overlay
- `src/main.ts` — loop and UI
- `public/` — web app manifest, icons, service worker (`sw.js`)
