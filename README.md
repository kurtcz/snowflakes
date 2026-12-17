# Snowflakes

**Try it in your browser: [snowflakes-4pl.pages.dev](https://snowflakes-4pl.pages.dev)**

Source: https://github.com/kurtcz/snowflakes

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

Space / N / **New**: next flake · a tap or click on the flake hides or shows the bars (with a mouse they also slide away after 3 still seconds; H hides them until H again) · **Auto**: cycle automatically ·
**Save** (a menu): S, a high-resolution PNG (4096 px long side); V, a video
of the flake growing (MP4, 1920 px long side, 30 fps; 5, 10, 20 or 30 s, the
last length chosen is remembered). The video is drawn off screen from the
finished crystal, whose cells keep the step they froze at, so it is smooth
whatever the GPU; a flake still growing is recorded once it finishes. It
carries the flake's own music (AAC, or Opus where AAC can't be encoded),
rendered offline whether or not Sound is on. Needs
WebCodecs (Chrome/Edge, Safari 16.4+, Firefox 130+) · **Share**: the system
share sheet (with a PNG where supported), otherwise copies the link. The
link carries the light the flake is shown in and the message set under Card
(`#<flake>&l=dark&m=<text>`, the text's UTF-8 in base64url, all in the fragment
so none of it reaches the server). Whoever opens it sees the flake in that light,
and the message fade in under it as it grows, in the same script as on the
pictures. A link with a light or a message opens with the bars down, on every
device, so it reads as a card; once the message is in, a line at the bottom says
a tap brings the controls (on touch screens; with a mouse, moving it does). Both belong to that link: neither is saved as the viewer's own, both
go when they move on to another flake (Back brings them back), picking a light
there keeps the viewer's pick, and resharing sends the light shown and the
viewer's own message, or none. The flake's ID and Album links stay plain ·
← / → / **Back** or browser Back/Forward: walk through the flakes grown so far ·
**Detail** (a menu): lattice size, Auto, Low (384), Medium (512), High (768) or Max
(1024); regrows the current flake at the new size ·
L / **Light** (a menu; L steps through it): how the flake is lit, Photo (the seed's own light) → Dark field
(bright ice on black) → Rheinberg (a coloured stop behind, a coloured ring
light round it) → Frosted (lit through ground glass) → Glacier (clear ice with rounded,
glassy edges against a pale blue sky). A setting, remembered,
not part of the flake; a shared link shows its flake in the sender's light (see Share).

Auto is on for a plain visit, the screensaver use. Picking a flake to look at
turns it off, so that flake stays on screen: opening or pasting a link (in a new tab or
over the open one), Back/Forward, and Grow in the journal. While the journal
is open (also while naming a new pin), Auto waits instead of moving on, and
so it does during a rewind and in Steer.

W / **Steer**: you set the weather instead of the seed. The diagram grows into a
pad; drag on it while the flake grows and the crystal records every move. Growth
is paced to about 10 s, and waits for you rather than guessing ahead. Once the
flake is finished, New (Space) grows the next one from the handle. The path is
recorded against the crystal's radius (48 points), not time, and goes into the
link: `#<seed>~<path>` (the seed still picks the light and lens). The GPU holds
growth at the first point you have not set yet, so a live, steered flake and its
regrowth from the link are identical. Steered flakes grow without noise, so the
pauses cannot change them.

Steered weather maps to shape as in Libbrecht's morphology diagram, on a ladder
of six shapes from one family of parameters: hexagonal plate, sectored plate,
stellar plate, branched star, stellar dendrite, fern dendrite (`SHAPES` in
`src/steer.ts`). Branching rises with humidity at every temperature, fastest
around −15 °C, where dendrites and ferns grow near water saturation; towards
−10 and −20 °C the same humidity gives plates and stellar plates. Between −4 and
−10 °C real crystals grow as columns and needles, which a 2D lattice cannot, so
the lattice grows compact plates there; a steered flake whose path makes a column
is shown as one instead (see Columns below), and so is a random flake whose weather grows one. The
pad marks where each shape grows; its amber dots are the column band's (needle,
hollow column, solid column), and its readout names the column a point grows. The plate rung gets its shape from slow,
faceted growth, so a branched flake that falls into plate weather grows plates
on its tips, as real ones do, rather than filling in between its arms. Random flakes keep their own regimes, so seeds
regrow as before (a random flake drawn from its weather's nearest regimes, none of
them a column, is still shown as the column its weather path grows: about a third
of seeds, whose lattice gives the caps); steered links made before December 2026, when the ladder
replaced a blend of the six random-flake regimes, regrow differently.

The bar under the weather line is the growth so far: it fills as the flake grows
(a percentage of the final radius), and once growth stops its knob appears, to
drag back and **rewind**. The crystal is shown as it was; drag to the right end
(or Esc) to return. With Auto on the bar is hidden, since the next flake
follows. Steer switches Auto off (a steered flake waits for you) and back on
when Steer ends; turning Auto on leaves Steer. Rewinding needs no copies: every
cell keeps the step it attached at, so the renderer hides later ones, and the
lattice is read once on grabbing the bar to map radius to step. On a steered
flake, B / **Branch at …%** (in the readout's place) or a press on the pad grows
on from the rewound point in new weather: move the pad and the crystal takes the
new path from there. The branch is a new link; browser Back returns to the old
one. Branching restores the GPU state from snapshots, kept for steered flakes
every few path points (up to 16, 128 MB at most) and the rest regrown from the
nearest one. A random flake can be rewound but not branched, since its noise
isn't recorded.

**Music** (its own tab, `?music`): a song grows the flake, like an old
media-player visualizer. U / **Source** picks **Microphone** or **Play a
file…** (a local audio file; streaming apps can't be tapped), and **Stop**
ends the listening, leaving the flake as far as it got. The sound is the only
food: the flake grows while it hears sound and stops in silence (an adaptive
noise floor decides which), and louder passages grow it faster. Each bucket of
the weather path is paid for in heard sound and takes the loudness-weighted
weather heard meanwhile: bright, trebly sound is warmer, bassy sound cold
(most songs grow on the cold side), and loudness raises the humidity, so
choruses branch. The path goes into the link, which opens in the Snowflakes tab and
regrows the flake without the audio. While it plays, a spectrum of bars sits
beside the player keys, the camera turns, breathes in and out and drifts, and
kicks on the beat. **Light** defaults to **On the beat**, which changes the
light on a beat every so often without saving it; picking a light keeps that
one. Pictures save the plain view. A grown flake is followed by a new one once
a few more seconds of sound have been heard; N starts one at once, and Space
pauses the song. Auto, Steer, Previous and the flake's own sound are not in
this tab: the song is what you hear, and it picks the flakes.

P / **Pin**: keeps the grown flake in your **journal** (J / **Journal**), and
asks you to name it. An entry is the flake's link (seed, lattice and path), its
name, the date, where it came from (random, steered, or the sky over a place
and day) and the weather it grew in, with a small thumbnail; it lives in
`localStorage`, in this browser only (`src/journal.ts`). Grow (or the
thumbnail) regrows it. **Save card** saves a **specimen card** to disk, a
1500 × 2100 PNG (5 × 7 in at 300 dpi): the photograph, the name, the weather
path on the Nakaya diagram, the weather in words and the link that regrows it.
**Share card** sends it to the share sheet, and is shown only where a browser
can share files (most phones; not desktop Chrome or Firefox) and Save does
something else (the iOS app's Save is the share sheet already). A card for a
flake not on screen grows it first.
Whoever opens the link can pin the flake in their own journal, and remix a
steered one with Rewind and Branch.

M / **Sound**: the flake plays itself (`src/sound.ts`, Web Audio, off until
turned on). The setting is remembered, and the sound starts with the page where
the browser allows autoplay for the site (in Firefox: the icon left of the
address, Autoplay → Allow Audio and Video). Elsewhere browsers hold it until the
first click or key press, and the button reads **Sound: click to start**. The radius
is split into the same 48 buckets as a steered path, and each bucket the crystal
grows through rings one note from a pentatonic scale, so every flake is the
same short piece, whatever the frame rate. The note comes from the weather at
that radius: the register falls from the centre to the rim, colder air lifts
it, humid air (dendrites) gives a bright, music-box tone with an occasional
sparkle an octave up, and dry air (plates) a soft glass bell that rings longer.
A seeded wobble makes the melody, and a note never repeats the one before. The
seed picks the key. Each growth ring strikes a deep chime and the finished flake
a closing chord. Rewinding plays the notes the bar passes, so dragging it
replays the piece, and a steered flake follows your drags.

Work grows roughly with the cube of the lattice size, so **Auto** measures the
GPU first: a short benchmark (a few hundred ms, cached in `localStorage`) gives
the cost per step and per simulated cell, and the largest size up to High whose
median flake grows in about 12 s wins (`src/detail.ts`; the typical flake's
size comes from `snow.profile()` in the console). Choosing Auto again
re-measures. A flake is its seed plus its lattice: `#0e38eee1` grows at 768,
`#0e38eee1/512` at 512, so links regrow the exact flake whatever the viewer's
setting.

**Puzzle** (its own tab, `?puzzle` or `?puzzle=<n>`): a prototype of Reverse the weather (idea A
below), without a score. A target flake grows from a hidden path of two or three
waypoints, each one of five weather regions: five rungs of the steered shape
ladder, from plate to fern (`src/puzzle.ts`). You spell the
path from the centre outwards and grow guesses, holding the target (or C) to
show it in place of your flake. A wrong guess shows a dot per slot, filled for
each slot that holds the right region: filled dots come first, so they say how
many, not which ones. A puzzle ends when it is solved or after 6
guesses, which then shows the answer. Each puzzle's guesses (the path and a
small picture) are kept in the browser's storage, so they survive a restart;
the 60 most recently played puzzles are kept. Without a number puzzle `n` is today's, counted
from 1 January 2026 (puzzle 0); the arrows either side of the
heading step through the numbers. Flakes grow at 384² unless `?n=` is given.

The prototype is parked, not finished: in this model a humid centre decides how
the rim looks, so the slots can't be read one by one (see idea A). `?vapour=1`
is the experiment from that test: steered flakes' vapour follows the path
instead of staying at the first point's (WebGPU only; without it links regrow
as before). A switcher at the top left (`src/nav.ts`) moves between the demo
and the prototypes.

`?sky`: a prototype of Today's flake over your city (idea 4 below,
`src/sky.ts`). It reads the Open-Meteo forecast (no key) for a place: the
temperature and humidity at each pressure level, from the ground to 12 km, over
any day from 24 March 2021 (when its stored height data starts) to two days
ahead, picked with the arrows or a calendar. Days in the last three months come
from the forecast API; older ones from the Historical Forecast API, which can
take several seconds for days nobody asked for lately. Past days are the
forecast as it was run, not observations. For each day it takes the hour with the
deepest layer that is below freezing, humid enough for ice (humidity is given
relative to water, so it is converted to vapour beyond ice saturation), and
reaches −8 °C somewhere for ice to start. That layer, from its top down, becomes
a steered flake's weather path, with each stretch of the fall given radius in
proportion to its humidity: a crystal grows faster the more vapour there is, so
the humid part of the fall makes most of the flake and a dry stretch only a rim. Air colder than −25 °C grows columns in nature,
which the 2D model cannot, so a flake seeded up there starts its plate below
it. Then the flake falls on: through more than 250 m of above-freezing air it
melts and arrives as rain, or as freezing rain if the ground is below freezing
again; through less, as wet snow; through none, as snow. A day with no such
layer has no flake. In summer ice still grows high in the cloud (around 6 to
8 km in Prague) and melts kilometres up, so summer days are rain: a July in
Prague gave 21 flakes, all of them rain. Search for a place by name, or use
your location, which is named by BigDataCloud's keyless reverse lookup (sent
rounded to about a km); the
address (`&lat=…&lon=…&place=…&day=…`) holds the place and day, and the last
place is remembered. The seed (light and lens) comes from the place and the
day, so everyone gets the same flake. Known limit: thunderstorm clouds are
smaller than the forecast's grid, so the tropics rarely get a flake, though
their storms are full of ice.

`?map`: a prototype of the Morphology map (idea 9 below, `src/map.ts`). The
Nakaya diagram drawn with real flakes: a grid of cells, warm air on the left,
humidity up, each cell a steered flake held at that cell's weather all the way
through, with the water-saturation arc dashed across and the column band (−4 to
−10 °C) marked. Its cells there show the needles and columns their weather grows
(`src/column.ts`, ray-marched, tipped to show an end; no lattice needed), named
on hover, and are kept and pregrown like the rest under names of their own (the
crystal's proportions and `COLUMN_LOOK`, which a change to the column's look
bumps). The grid fits the window,
snapped to one of a few preset grids (3×6 to 16×9, `MAP_PRESETS`); the whole
diagram at each preset comes pregrown with the build (`scripts/pregen.mjs`,
`public/pregen/`), and other tiles are kept in Cache Storage once grown. Cells grow one after another on a 256² lattice, coarse to
fine (every fourth cell first, so the whole diagram shows early), not in one
batched dispatch: about half a second each with WebGPU, most of it the
PNG export, and longer for the plates along the bottom, whose faceted growth is
slow. Small lattices branch less than large ones, so a cell grown full
size (768²) shows more side branches than its tile. Drag a box to zoom in and regrow that region, down to 1 °C by
0.05 g/m³ (where the weather path's steps make every cell alike); Back walks
out again. Click a cell to grow it full size, with a link to open it in the
demo. New light picks another seed (light and lens, shared by every cell), and
Save poster saves the grid with its axes. The address
(`&t=<warm>,<cold>&s=<low>,<high>&seed=<hex>`) holds the view.

`?fall`: a prototype of The Fall (idea B below, `src/fall.ts`). You are the
crystal, 3 km up, looking down as you fall through a column of cloud for about
70 s. The sky is drawn flat, not volumetric: layers of air from cold at the top
to (sometimes above freezing) at the ground, each humid or dry, and in them
pockets coming up at you: white mist (humid, grows you), dark holes of dry air
(sublimates the newest ice off your tips), amber updrafts (melt you and slow
your fall), grey droplet clouds (rime you), and other flakes (each hit snaps a
tip off; aggregates are not drawn). Drift with the pointer, a drag or the
arrows (the drift answers in a fraction of a second); hold Space or Tumble to
fall faster, grow less and steer worse. The crystal at the centre is the real
one: the engine grows it live in dark field as you fall, each stretch of growth
committing the air you were in as the next step of its weather path, so what
lands is the same lattice, finished and lit for the photograph. Losses (dry
air, melting, a broken tip) wear it, faded and blurred, until regrown. The
column on the right shows the layers, the 0 °C level and you. Wind rushes past
with your speed, gusts, and pans as you drift; sound is on by default here, and
M mutes it. Melt away completely and you arrive as rain; stay in dry
air and you land as an invisible speck. Each sky is a seed (`?fall=<hex>`, New
sky for another), and every landing goes into a gallery in the panel (kept in
this browser) that regrows it on a click.

`?globe`: a prototype of the Snow globe (idea 7 below, `src/globe.ts`). A glass
globe full of 48 real grown flakes, each from its own seed's weather path, grown
one after another at 256² in dark field (in about 40 s on WebGPU) and dropped
into the water as they finish. The scene is drawn in 3D on a 2D canvas: each
flake is a disc that tumbles, flutters and settles on the snow, blurred by depth
and catching the light. Drag the globe (or press Space or Shake) to stir the
water; Auto shake does it again once the snow has settled; on a phone, tilting
moves the snow and shaking stirs it (Tilt asks for the permission on iOS).
Click a flake for its card and a link that regrows it in the demo. Each globe is
a seed (`?globe=<hex>`, New snow for another).

**Columns.** `src/column.ts` grows the crystals the 2D lattice cannot.
Between −4 and −10 °C real snow grows along its c-axis into columns and needles,
hollow at the ends in humid air; a column that then falls into plate weather
grows a plate on each end, a capped column. The crystal is two models joined,
not a 3D lattice. Its side view comes from two growth rates per weather point,
along the c-axis and the a-axis, whose ratio follows the shape of Libbrecht's
growth data (a fitted curve, `habit()`, not his measured rates), integrated along
the path. The ratio changes sign at −4.0 and −9.7 °C; above water saturation it
sharpens columns into needles and hollows their ends, and in drier air they stay
short and solid. As real columns do, a crystal gets slimmer as it grows (real
widths go about as the square root of the length): a small one is stubby and
only a large one reaches its weather's full ratio. A full fall ends about 2–3:1
in dry column weather, 4:1 at water saturation and about 9:1 at the humid needle
peak near −6 °C. Plate weather caps a column at least 1.3 times as tall as it
is wide; a stubbier one just widens into a thick plate. Its caps and plates are the app's own: the lattice's flake is read
back and turned into a distance field. A fragment shader ray-marches the ice,
refracting the app's own backdrop through it in every light (the photograph, dark
field, Rheinberg, frost and glacier, each with its own surroundings for the rays
the ice bends far off axis), with the same vignette, grain and tone curve, so it
runs wherever WebGL2 does.

In the app, a steered flake (live, or from a link), or a random one, whose path grows a column, a
needle or a capped column is shown as that crystal, drawn on a canvas laid over
the lattice's. The lattice still grows the whole path underneath, and its flake
becomes the plates: a capped column's caps (the part grown in column weather
meets the column's end face, the rest spreads out to the cap's edge; the second
cap is the same plate, a little smaller, as one usually runs ahead) or a short
column's end faces. A path that grows a plate first and then a column keeps a
plain hexagonal column (the plate's arms would make a star-shaped prism), and
one whose column later spreads into a plate wider than it is tall stays the
lattice's plate. A path known in full (a random flake, a link) that ends as a
column is drawn as one from its first moment: one that starts as a plate is a
thin hexagon seen from above, the camera tipping to the side as it thickens, so
the lattice's plate never turns into a block mid-growth. A live path, whose
future is not known, is judged as if its weather held: steering into column
weather changes the plate over to that hexagon at once, before it thickens, and
steering back out changes it back (never in its first 5%, when the seed crystal
is as tall as it is wide). The camera's tilt and framing ease rather than cut,
when the steering changes the crystal's future or the growth bar jumps. The
Music tab keeps its flakes plates: its path advances only as the lattice
widens, which column weather all but stops, so a stretch of bright music made a
column only for a moment, a jump to it and back. Zoom, pan, the growth bar and rewinding
work on it as on a plate. The saved and shared pictures, the album's photos and
cards, and the growth video show the column (the video turning as it grows); the
info line and the album name it (Needle, Hollow column, Capped column · Stellar
dendrite caps). The morphology map's column-band cells are columns too. Today's
flake, the puzzle, The Fall in flight and the gallery thumbnails still show the
lattice's plate. (A separate `?column` page prototyped all this; it is gone, and
its link now opens the demo.)


URL options: `?n=1024` lattice size for new flakes (overrides Detail), `?auto=0` stay on one flake, `?auto=1` cycle even from a link,
`?sigma=0` disable noise (perfect symmetry), `?ringw=0.6` growth-ring height,
`?light=photo|dark|rheinberg|frost|glacier` the lighting for this visit.
After the flake in the hash, `&r=0.5` is its rime, frozen droplets on the ice
(0–1, from The Fall). It is part of that flake: its share links, its copied ID
and its Album entry keep it, the next flake has none (Back brings it back), and
a branch regrows without it. Older `?rime=0.5#<flake>` links still open,
rewritten to the hash form.

## Native apps (Tauri)

The same page runs as a desktop app (macOS, Windows, Linux) and as an iOS and
Android app through [Tauri 2](https://v2.tauri.app). Prerequisites: Rust
(`rustup`), and for the mobile apps Xcode with CocoaPods (`brew install
cocoapods`) or Android Studio with an NDK, plus these variables:

```bash
export ANDROID_HOME=$HOME/Library/Android/sdk
export NDK_HOME=$ANDROID_HOME/ndk/<version>
export JAVA_HOME=$(/usr/libexec/java_home -v 21)
```

```bash
npx tauri dev                                    # desktop, with hot reload
npx tauri build                                  # desktop installer / .app
npx tauri ios dev "iPhone 17 Pro"                # simulator or a connected device
npx tauri ios build                              # needs a development team in tauri.conf.json
npx tauri android dev
npx tauri android build --apk --target aarch64
```

Release builds for every platform, and deploying the web app to Cloudflare
Pages, are in [RELEASING.md](RELEASING.md).

Before publishing, change `identifier` in `src-tauri/tauri.conf.json`
(`com.snowflakes.generator` is a placeholder) and set `VITE_PUBLIC_URL` at
build time to where the web app lives, so **Share** from the native app sends a
link that opens the same flake in a browser (without it, the seed is shared as
text).

Platform notes:

- **Backend**: macOS and iOS 26+ devices run WebGPU; the iOS simulator, Android
  WebView and older systems run WebGL2.
- **Save**: a save dialog on desktop. On iOS the share sheet opens and "Save
  Image" adds it to Photos (`src-tauri/Info.ios.plist` holds the photo library
  usage string). On Android the PNG goes straight to Pictures/Snowflakes.
- **Android** WebView has neither the Web Share API nor downloads: the page
  writes the PNG to the app cache and a small Kotlin bridge in
  `src-tauri/gen/android/.../MainActivity.kt` saves it with MediaStore or opens
  the share sheet. `src-tauri/gen/` is generated by `tauri ios|android init`
  but is committed, because that file is hand-edited.
- **Android emulator**: start it with `-gpu host`. The default (`auto`) may
  pick a CPU renderer (lavapipe/SwiftShader), and growth takes minutes there.
  The debug APK is about 290 MB (unstripped Rust); if the emulator runs out of
  space, `adb uninstall` the app or `adb shell pm trim-caches 4G`.
- Desktop and Android logs include the page's console (`tauri-plugin-log`).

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
- `src/detail.ts` — lattice sizes, the GPU benchmark and the automatic choice
- `src/params.ts` — seed → weather path, growth regimes and photographic look
- `src/steer.ts` — Steer mode: the shape ladder and weather → parameter map, the path table and its link encoding
- `src/hud.ts` — the Nakaya diagram overlay (and the Steer pad)
- `src/puzzle.ts` — the Reverse-the-weather prototype (`?puzzle`): regions, targets, its panel
- `src/sky.ts` — the Today's-flake prototype (`?sky`): forecast to weather path, the fall, its panel
- `src/journal.ts` — the journal of pinned flakes, its panel and the specimen card
- `src/sound.ts` — the flake plays itself: notes from the weather at each radius, ring chimes
- `src/map.ts` — the Morphology-map prototype (`?map`): the grid, zoom, its axes and poster
- `src/built.ts`, `src/pregen.ts`, `scripts/pregen.mjs` — pictures grown at build time (map tiles, puzzle regions) and shipped in `public/pregen/`
- `src/fall.ts` — The Fall prototype (`?fall`): the sky from a seed, the flight, the landing's path, the gallery
- `src/music.ts` — the Music tab's ears (`?music`): the mic or a file into an analyser, the silence gate, levels, beats and the weather they make
- `src/globe.ts` — the Snow-globe prototype (`?globe`): the flakes as sprites, the water and its physics, the 3D drawing
- `src/column.ts` — columns, needles and capped columns: the growth-rate model, the plates' distance field, the ray-marching renderer (`ColumnView`, used by the app for steered columns and by the map's column cells)
- `src/light.ts` — the lighting modes and their setting
- `src/nav.ts` — the switcher between the demo and the prototypes
- `src/main.ts` — loop and UI
- `src/platform.ts` — web vs. native differences: logging, Save, the Android bridge
- `public/` — web app manifest, icons, service worker (`sw.js`)
- `src-tauri/` — the native shell (Rust entry point, config, capabilities, icons,
  generated Xcode and Gradle projects in `gen/`)

## Ideas: from demo to toy or game

Ideas 1 and 6 are built (Steer mode, without tilt and microphone yet; Rewind
and branch, without the time-lapse export), and so are the first half of C (the
journal and specimen cards), both halves of 3 (Music, and the flake plays itself) and
8 (Light). Ideas A, 4, 7, 9 and B
have prototypes (`?puzzle`, parked, `?sky`, `?globe`, `?map` and `?fall`); the rest are not built. The crystal types the 2D model leaves out (columns, needles, capped columns) are in the app for steered flakes and on the map, for C and B. The thread through them: a flake records the weather it fell
through, so hand that weather to the player instead of a random walk.

### Toys

1. **Steer the fall.** *(Built as Steer mode, pointer only.)* The Nakaya diagram becomes a joystick: drag across
   temperature × humidity while the flake grows (~12 s, so it feels live) and
   the crystal records every move. On phones, tilt sets temperature and
   blowing into the microphone adds humidity: you breathe a flake into being.
   Record the steering against crystal radius, not time; the model already
   decides everything from the radius, so the URL hash can carry the path and
   the flake still regrows exactly.
2. **Warm, paint and refreeze.** Hold a finger on the flake to warm it: tips
   round off and sublimate (the model's melting term). Let go and it refreezes,
   leaving a growth ring. Going further, make the conditions local: a texture
   of per-cell parameters the finger paints into, warm here, humid there, so
   one arm grows differently from the others while you watch. Real flakes stay
   six-fold because the air is uniform at their scale, so this is a toy mode
   that breaks the realism on purpose. Slow and tactile.
3. **Sound into flakes.** *(Built: the first half as Music, the second as Sound.)* Audio drives the weather path (bass → temperature,
   loudness → supersaturation): "what does this song look like as a
   snowflake?" Or the reverse: the flake plays itself as it grows. Cells
   freezing on the growth front trigger soft music-box or glass-harp notes
   from a pentatonic scale, pitched by distance from the centre, with a deeper
   chime at each growth ring. Every flake becomes a short ambient piece.
4. **Today's flake over your city.** Take the real vertical temperature and
   humidity profile for the user's location from a forecast API's
   pressure-level data. That is the path a flake would fall through today:
   grow the flake falling outside the window right now. Real science, new
   every day.
5. **Names as seeds.** Type a name, get its flake: Nakaya's "letters sent from
   heaven". Cheap, giftable. Pair with export to laser-cut SVG or printable STL
   (the height map exists) for real ornaments.
6. **Rewind and branch.** *(Built: the growth bar and Branch, for steered flakes.)* Keep a snapshot of the lattice every ~50 steps, so a
   slider scrubs back and forth through the growth. With steering (1) this
   becomes "rewind to here and try different weather": the flake branches
   like a save point. Snapshots also make a growth time-lapse video export
   cheap.
7. **Snow globe.** *(Prototyped as `?globe`: 48 flakes grown one after another
   at 256² on the one lattice, not batched, drawn as sprites in a 3D scene.)* Many small lattices (e.g. 96–128 cells) grown in a single
   dispatch, so every flake falling in a scene is really simulated, not a
   copied sprite, each from its own short weather path. Tilt the phone to
   shake it. Cost grows with the cube of the lattice size, so small lattices
   are cheap enough for dozens at once.
8. **Lighting modes.** *(Built as Light: photo, dark field, Rheinberg, frosted, glacier.)* Let the user pick the light instead of the seed:
   dark-field (bright ice on black, the classic microscope look), coloured
   backlight, frosted glass. Crossed polarisers would show little, because
   plates seen face-on look along the ice's optic axis.
9. **Morphology map.** The Nakaya diagram drawn with real flakes: a grid of
   small lattices, temperature across, supersaturation up, each cell growing
   the flake those conditions make (same batched dispatch as the snow globe).
   Zoom into a region to regrow it at finer steps and find where dendrites
   turn into plates. Tap a cell to grow it full size.
10. **Near twins.** Two flakes side by side whose weather differs by a hair,
    growing in step: the same start, then a visible divergence. "No two alike"
    shown rather than told.

### Games

- **A. Reverse the weather (daily puzzle).** Everyone gets the same target
  flake, grown from a hidden weather path, and steers their own flake to match
  it; a GPU similarity score (radial profile and silhouette overlap) rates the
  match. Instead of freehand steering, the player sets a short weather
  timeline, e.g. three waypoints on the diagram, which keeps the puzzle
  readable and the answers comparable. Scored like golf: each target has a
  par number of waypoints, and matching it with fewer is under par.
  Deterministic growth makes it fair and
  shareable, Wordle-style, and players learn the Nakaya diagram without
  noticing. Caveat, from the `?puzzle` prototype: the slots do not read
  independently. In this model a humid centre leaves vapour round the crystal
  that fills a dry rim out into a hexagon, so the centre decides how the rim
  looks, and guessing a path slot by slot feels like random guessing. Letting
  the vapour follow the path (`?vapour=1`, WebGPU only) made the middle slot
  legible but not the centre.
- **B. The Fall (immersive).** *(Prototyped as `?fall`, flat 2D, not volumetric.)* You are the flake, falling 3 km through a cloud
  column in first person, drifting between layers of air (cold and humid, warm
  and dry) shown as volumetric haze; what you fly through is what you become.
  Hazards: supercooled droplets rime you and blur detail, dry pockets
  sublimate tips, warm updrafts melt them, other flakes collide into
  aggregates. A tumble/stabilise toggle trades control for speed: tumbling
  falls faster and grows less. On landing, the flake
  gets the full macro-photography render. Each sky is a seed (roguelite runs),
  with a gallery of every landing.
- **C. Field guide (collecting).** *(The journal and cards are built.)* Snow crystals have a classification of
  about 80 types (stellar dendrites, sectored plates, fernlike, …); find the
  conditions for each to fill a field guide. Alongside it, a journal: pin
  favourite flakes with a name, date and the weather they grew in (seed and
  path, so each entry regrows exactly). Each entry can be exported as a
  specimen card: the photograph, its type, the weather path on the diagram
  and the seed, as one image to share. Whoever opens the link regrows the
  flake and can remix it, changing its weather to make their own. Caveat: the 2D model only grows
  plates; columns, needles and capped columns need the 3D Gravner–Griffeath
  model, far heavier on the GPU, or the cheaper way the app takes for steered
  flakes (`src/column.ts`): a growth-rate model for the side view, the lattice for the plates.
- **D. Bentley's camera.** A flake lands; you have seconds to pan, zoom and
  pull focus on the tilted focal plane before it sublimates. Scored on
  sharpness and framing. Short, tense, and reuses the existing render.

### Ranking

Ranked by delight for the effort, counting what each one unlocks. Effort: S
is days, M is a week or two, L is a project of its own. Idea C is split, because
its two halves differ a lot in cost.

| # | Idea | Effort | Why here |
|---|------|--------|----------|
| 1 | **Steer the fall** (1) | S–M | The foundation: A, 6, 4 and the remixing in C all need a weather path that a person sets. The breath-into-the-mic moment is the most memorable thing on the list. |
| 2 | **Rewind and branch** (6) | M | Multiplies 1 and A: undo in the puzzle, "what if" in the toy, and time-lapse export. Watch the memory: one 768² snapshot is ~10 MB, so space snapshots by radius and keep them few. |
| 3 | **Today's flake over your city** (4) | S | Unique and scientifically honest, and new every day. Turning a forecast profile into a weather path is easy once 1 exists. Needs location and network, so the offline app falls back to a random sky. |
| 4 | **Journal and specimen cards** (C, first half) *(built)* | S | The sharing loop: name it, pin it, send a card that regrows the flake. Mostly UI on top of seeds and paths that already exist. |
| 5 | **Reverse the weather** (A) | M | The only idea with a daily reason to come back, and it teaches the Nakaya diagram, but the prototype felt like guessing: a humid centre decides how the rim looks, so a path can't be read slot by slot (see A). Needs a fix for that before a similarity score is worth building. |
| 6 | **The flake plays itself** (3, second half) *(built)* | S | Web Audio and the radius the GPU already reports are enough for notes pitched by radius and ring chimes. Turns watching into listening. |
| 7 | **Songs as flakes** (3, first half) *(built)* | S–M after steering | "What does this song look like as a snowflake?" is the most shareable question on the list. Analyse a song the user picks (or listen through the mic) into a weather path over the song's length: bass → temperature, loudness → supersaturation, so choruses grow branches and quiet passages grow plates. The path is plain data, so the link regrows the flake without the audio. Streaming apps can't be tapped, so it takes local files or the mic. |
| 8 | **Morphology map** (9) | M | Makes the diagram tangible, and is beautiful as a poster. Prototyped (`?map`) with cells grown one at a time, which is fast enough for a 16×12 grid; many small lattices in one dispatch would still give 7 and 10. |
| 9 | **Names as seeds** (5) | S | An afternoon's work, giftable. SVG/STL export for ornaments is extra and could come later. |
| 10 | **Near twins** (10) | S after the map | A striking one-off demonstration, but little to come back for. |
| 11 | **Bentley's camera** (D) | M | Reuses the render and the focus plane, but whether it is fun is unproven. Worth a quick prototype before committing. |
| 12 | **Warm, paint and refreeze** (2) | S / M | Global warming and refreezing is cheap and pleasant. Local painting breaks the six-fold symmetry, which works against the app's realism. |
| 13 | **Snow globe** (7) | M–L | Lovely ambience, but on top of the batched lattices it needs a 3D scene. Prototyped (`?globe`) without the batching: the flakes are grown in turn at 256² before they fall, and the scene is a projected 2D canvas. |
| 14 | **Lighting modes** (8) *(built)* | S | Easy, but the seed already varies the light. A setting more than an idea. |
| 15 | **Field guide** (C, second half) | L | Needs a reliable classifier of crystal types, and the 2D model covers only the plate types; steered flakes and the map grow the columns, needles and capped columns without a 3D lattice (`src/column.ts`). |
| 16 | **The Fall** (B) | L | The biggest payoff and the riskiest: a 3D world, flight, volumetric cloud. A separate game, best started once 1, 6 and the batched lattices exist, since it is built from them. Prototyped (`?fall`) as a flat 2D flight that records a steered path, to test whether the loop is fun before building the 3D world. |

## Working titles

Ranked by preference. ♥ marks the owner's favourites; ✦ marks suggestions added to the original list.
The favourites were checked on the app stores, Steam and domains (see below);
nothing has been checked against trademarks yet.

A general caution: in English slang "flake" means an unreliable person, and
"flaky" means unreliable software. Names that put "flake" up front carry a
little of that.

| # | Name | Associations |
|---|------|--------------|
| 1 | **Flakeidoscope** ♥ | Kaleidoscope: six-fold mirrored symmetry, endless patterns that never repeat, colour. Fits the app best. Long, and the spelling is not obvious from hearing it. |
| 2 | **Sixfold** ♥ ✦ | The six-fold symmetry every snow crystal shares; calm, elegant, short. Doesn't say "snow" on its own, so it needs an icon or a subtitle. |
| 3 | **Nakaya** ♥ ✦ | Ukichiro Nakaya, the physicist who first grew snow crystals in a lab and mapped shapes to temperature and humidity. The app's weather diagram is his. He called snow crystals "letters sent from heaven". Quiet and scientific; unknown to most people. |
| 4 | **Flakefinity** ♥ | Infinity: endless generation, no two alike. Clear promise, easy to say. |
| 5 | **Snowflakery** ♥ | Snowflake + "-ery" as in bakery, brewery, pottery: a small workshop where flakes are made by hand, one at a time. Warm and crafty, and it says "snow" up front, so the slang meaning of "flake" doesn't come through. A bit long, and cosier than the scientific realism of the app. |
| 6 | **Snowfinity** ♥ | Snow + infinity: endless generation, no two alike, the same promise as Flakefinity. It says "snow" rather than "flake", so the slang meaning stays away, and it is easy to say and spell. But "snow" is broader than snowflakes: it could be a ski resort, a winter-sports brand or a weather app, and it loses the focus on the single crystal. |
| 7 | **Never Twice** ✦ | "No two snowflakes are alike", the idea behind the app. Works as a title or a tagline. |
| 8 | **Flaketastic** ♥ | Fantastic: playful, upbeat and joyful, which suits the music and sharing side. Easy to say and to spell after hearing it once, and "-tastic" follows "flake" smoothly. Leans cheerful and a little childish against the realism of the growth and the rendering, and the "-tastic" pattern is common. The slang meaning of "flake" is there, but every snow name has some of that. |
| 9 | **Flakeometry** | Geometry: hexagonal lattice, symmetry, the maths behind the beauty. Slightly educational in tone. |
| 10 | **Bentley** ✦ | Wilson "Snowflake" Bentley, who took the first snowflake photomicrographs in 1885; the rendering imitates that kind of macro photography. Also a car brand, which dominates searches. |
| 11 | **Flaffinity** | Flake + infinity, or flake + affinity (a fondness for flakes). Soft and pleasant to say. But "flake" is reduced to "fla", so it no longer says snow; "flaff" sounds like "fluff" or "faff"; it is a weaker twin of Flakefinity, and "Affinity" is also Serif's well-known design suite (Affinity Photo, Designer), which crowds searches. |
| 12 | **Flaktal** | Fractal: branching dendrites, self-similarity. Short and techy, but reads as "Flak" (anti-aircraft fire), and the pronunciation is unclear. |
| 13 | **Hexflake** ♥ ✦ | Hexagonal lattice and the Koch snowflake curve from maths. Simple; a little technical. |
| 14 | **FlakeForge** ♥ | Forging: crafted, made to order; alliteration. Fire and metal sit oddly with ice, and "Forge" is common in developer tools. |
| 15 | **Flaktory** | Factory: endless production line. Industrial, against the delicacy of the subject; also reads as "Flak". |
| 16 | **Flakify** | Verb: turn anything into a flake. Sounds like a photo filter, and close to "flaky". |
| 17 | **Flakeuphoria** | Euphoria: delight, being overwhelmed by beauty. Hard to spell and say. |
| 18 | **Flakemania** | Mania: craze, collecting, a little obsessive. Generic, and sounds like a game. |
| 19 | **Flakelicious** / **Flakalicious** | Delicious: tempting, eye candy. The spelling is ambiguous (the owner has written it both ways), so people will mistype it; the extra syllable trips ("flake-uh-LISH-us"); it sounds like food or sweets, and "Bootylicious" is the nearest echo. |
| 20 | **Flaklet** | Small flake; "-let" suggests something tiny or a code library. Undersells the app. |
| 21 | **Flake-o-Matic** | A retro vending machine that churns out flakes. Kitsch; hyphens are awkward in store listings. |
| 22 | **Flake It!** | "Make it", but also "fake it", the opposite of grown, real flakes. |
| 23 | **Flake-a-Doodle** | Cock-a-doodle-doo, doodling: childish scribbles, against the realism. |

### Favourites on the stores

Searched on 2026-12-08: the App Store (US and CZ, through the iTunes Search
API), Google Play (US) and Steam (US store search). "Free" means no app with that name, or one close to
it, came up. It does not rule out a trademark or an unlisted app.

| Name | App Store | Google Play | Steam | Notes |
|------|-----------|-------------|-------|-------|
| **Flakeidoscope** | free | free | free | |
| **Sixfold** | taken | taken | free¹ | About 8 games: an exact "Sixfold" (Lumen Services), "Sixfold: Daily Puzzles", "Sixfold Klondike", "Sixfold Atelier" and others |
| **Nakaya** | free | free | free | Only developers with that surname. Nakaya is also a well-known Japanese fountain-pen brand. |
| **Flakefinity** | free | free | free | |
| **Snowflakery** | free | free | free | Search falls back to "Snowflake" (the data company's apps, wallpapers) |
| **Snowfinity** | free | free | free | Checked 2026-12-09. The App Store (US) falls back to "Snow" games and ski apps |
| **Flaketastic** | free | free | free | Checked 2026-12-09. Play suggests "Flatastic" (a household-chores app) instead |
| **Hexflake** | free | free | free | "Hexaflake" is also a known fractal (a hexagonal Koch-like snowflake) |
| **FlakeForge** | free | free | free | Searches drift to "Forge" games and FlashForge 3D printers |

¹ Only a Pathfinder adventure DLC subtitled "The Sixfold Trial".

### Favourites' domains

Checked on 2026-12-08 against the registries (whois for .com, .net, .org, .io
and .cz; Google's RDAP for .app). The other favourites are free on the stores;
Sixfold is left out. Free domains may still carry premium pricing at some
registrars.

| Name | .com | .app | .net | .org | .io | .cz |
|------|------|------|------|------|-----|-----|
| **Flakeidoscope** | free | free | free | free | free | free |
| **Flakefinity** | free | free | free | free | free | free |
| **Flaketastic** | free | free | free | free | free | free |
| **Snowfinity** | taken⁵ | free | free | free | free | free |
| **Snowflakery** | taken² | free | free | free | free | free |
| **FlakeForge** | taken | free | free | free | free | free |
| **Hexflake** | taken³ | free | taken | taken | free | free |
| **Nakaya** | taken⁴ | taken | taken | taken | free | free |

² Registered 2026-05-16; serves an empty page.
³ Registered 2025-11-20; a "Coming Soon" page.
⁴ Parked, apparently for sale.
⁵ Registered 2024-03-14 at Squarespace; the site shows "Website Expired". Snowfinity checked on 2026-12-09.

**Flakeidoscope**, **Flakefinity** and **Flaketastic** are free everywhere
checked: both app stores, Steam, and every domain above (Flaketastic checked
on 2026-12-09).

## License

MIT, see [LICENSE](LICENSE).
