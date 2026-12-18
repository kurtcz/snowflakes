# Every snowflake here was grown, not drawn

Snowflakes is now playable in your browser on itch.io. Here is what it is, how it works, and what's in it.

## Grown from the weather it falls through

No two snowflakes are alike because no two fall through the same air. A crystal starts as a tiny hexagon high in a cloud. As it drifts down, the temperature and humidity around it change, and every change leaves its mark: plates when it's dry, fern-like branches when it's humid near −15 °C, ridges where conditions shifted.

Snowflakes does exactly that, on your graphics card. Each flake grows on a hexagonal lattice using a physical model of snow crystal growth (Gravner and Griffeath's): water vapour diffuses, freezes onto the edges, attaches and melts back. Nothing is drawn by hand and nothing is a stored picture.

Every flake gets its own weather: a short path across the Nakaya diagram, the classic chart of which crystal shapes grow at which temperature and humidity. As the flake grows, the path moves, and the crystal records it ring by ring, the way a real one does. A small diagram in the corner shows the path as it happens.

## Lit like a macro photograph

The finished flake is rendered as a thin, back-lit plate of ice, after the style of snowflake macro photography: light refracting through the ice, relief along the ridges, a tilted plane of focus, soft bokeh and a little grain. Under **Light** you can switch between the flake's own photographic light, dark field, Rheinberg colour lighting, frosted glass and clear glacier ice.

## Columns, too

Not every snowflake is a star. Between about −4 and −10 °C, real snow grows along its length instead, into columns and needles, and a column that falls into colder air can grow a plate on each end: a capped column.

A flat lattice can't grow those, so Snowflakes has a second model for them. It grows the column from how fast real ice grows along and across its axis in that weather, and ray-marches it as solid, glassy ice. Random flakes, the morphology map and the steering pad all show columns now wherever the weather would grow one, and plates that turn into columns blend smoothly.

## Things to try

- **Steer**: take over the weather. Drag on the pad while the flake grows and it records every move. You can rewind, then branch off in new weather from any point.
- **Music**: play a song or use the microphone, and the sound grows the flake. Treble is warmer air, bass is colder, and loud choruses branch.
- **Puzzle**: a flake grew from hidden weather. Guess the path that made it.
- **Today's flake**: the flake your city's sky would grow today, from a real weather forecast.
- **Morphology map**: the Nakaya diagram, drawn with real grown flakes.
- **The Fall**: be the crystal. Fall 3 km through cloud, steering into humid air and away from dry pockets and other flakes.
- **Snow globe**: 48 grown flakes in a glass globe. Drag it to shake them up.

## Share a flake

Every flake comes from a seed, and the same seed always grows the same flake. **Share** sends a link that regrows yours exactly, and you can add a short message that fades in under it, like a card. **Save** gives you a 4096-pixel picture or a video of it growing, with its own music.

## Runs best on

A recent Chrome, Edge or Safari, which use WebGPU. Other browsers fall back to WebGL2. Press the fullscreen button in the corner of the game frame, and H hides the controls if you just want to watch it snow.

Thanks for playing. I'd love to see the flakes you grow: post a link in the comments.
