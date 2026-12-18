import './style.css';
import { exportSize, pixelsToPNG, type Backend, type GrowthLimits, type OffscreenRenderer, type Snapshot, type Stats, type ViewParams } from './backend';
import { createWebGPU } from './webgpu';
import { createWebGL2 } from './webgl';
import { WeatherHud } from './hud';
import { initPlatform, mobile, native, nativeShare, saveFile } from './platform';
import {
  DETAILS,
  REFERENCE_N,
  TIME_LIMITS,
  cachedSpeed,
  detailName,
  estimateSeconds,
  loadSetting,
  loadSaver,
  loadTimeLimit,
  measureGpu,
  pickLattice,
  saveSetting,
  saveSaver,
  saveTimeLimit,
  timeLimitName,
  windowArea,
  type DetailSetting,
} from './detail';
import {
  describeStage,
  randomSeed,
  recipeFromSeed,
  seedFromString,
  seedToString,
  type FlakeRecipe,
  type WeatherPoint,
} from './params';
import {
  BUCKETS,
  LOOKAHEAD,
  bucketAhead,
  decodePath,
  dequantize,
  encodePath,
  padPath,
  quantize,
  startPoint,
  steerRings,
  steerTable,
  steeredRecipe,
  summary,
  regimeLabel,
  type Code,
} from './steer';
import { initNav } from './nav';
import { initPuzzle, todaysPuzzle } from './puzzle';
import { initSky } from './sky';
import { initMap } from './map';
import { initFall } from './fall';
import { initGlobe } from './globe';
import { ColumnView, SETTLED, columnar, constantColumn, describe as describeColumn, growColumn, legsFromCodes, type ColumnFrame, type Crystal, type Leg } from './column';
import { Journal } from './journal';
import { FlakeSound } from './sound';
import { word, wordLang } from './words';
import { LIGHTS, loadLight, otherLight, saveLight } from './light';
import { closeMenus, dropdown, type MenuItem } from './menu';
import { balanceRows } from './rows';
import { about } from './about';
import { autoHides, initIdle, land, mouse, setAutoHide, toggleBars, yielding } from './idle';
import { VIDEO_DURATIONS, VIDEO_LONG_SIDE, encodeVideo, videoSupported } from './video';
import { prepareSoundCapture } from './audiorec';
import {
  editMessage,
  getMessage,
  messageLabel,
  messageLayer,
  decodeMessage,
  messageParam,
  showLinkedMessage,
  stampPNG,
} from './message';
import { MusicInput, musicWeather, type MusicFrame } from './music';
import { musicHint, rememberSoundPicked, soundPickedBefore } from './musichint';

const HOLD_MS = 7000;
const FADE_MS = 900;
const MAX_IN_FLIGHT = 3;
// Power: no more than ~60 draws a second (120 Hz screens would shade every flake
// twice as often for nothing), and none at all while nothing on screen changes.
const MIN_FRAME_MS = 1000 / 66;
const MIC_KEY = 'snowflakes.mic'; // '1' while the Music tab listens to the microphone
const SETTLE_FRAMES = MAX_IN_FLIGHT + 3;
// Battery saver (detail.ts): ~30 draws a second, one frame in flight, and about
// this much GPU time per frame (a quarter of it) spent growing the flake.
const SAVER_FRAME_MS = 1000 / 33;
const SAVER_GPU_MS = 8; // draws after a change, for late stats to arrive
const STEER_PACE_MS = 220; // fastest a steered flake's path advances, per bucket
const HASH_MS = 2000; // the address bar follows a live, steered flake at most this often
// Music: sound (energy × seconds, energy 0–1 above the gate) spent per bucket of
// the path; at a typical loudness a flake takes most of a minute.
const MUSIC_BUCKET_FUEL = 0.45;
const MUSIC_HOLD_MS = 5000; // of sound, on a finished music flake, before the next one
const MUSIC_LIGHT_MS = [12_000, 32_000] as const; // the light changes on a beat after the first, at the second regardless
// Part of a flake's definition: changing these changes every seed's shape.
const MAX_STEPS = 120_000;
const STALL_STEPS = 12_000;
const GRACE_STEPS = 800;
// Rewind and branch: GPU memory for a steered flake's snapshots (full lattice copies).
const SNAP_BUDGET = 128 * 1024 * 1024;
const MAX_SNAPS = 16;

type Phase = 'growing' | 'holding' | 'fadeOut' | 'fadeIn';

// Public address of the web app, for share links from the native apps (whose own
// URL is tauri://… or similar) and from a web build served elsewhere, such as in
// itch.io's frame. Set VITE_PUBLIC_URL at build time; without it the web app
// links to wherever it is served.
const PUBLIC_URL: string | undefined = import.meta.env.VITE_PUBLIC_URL;

async function main() {
  await initPlatform();
  const canvas = document.querySelector<HTMLCanvasElement>('#view')!;
  const infoFlake = document.querySelector<HTMLDivElement>('#info-flake')!;
  const infoId = document.querySelector<HTMLButtonElement>('#info-id')!;
  const infoStats = document.querySelector<HTMLSpanElement>('#info-stats')!;
  const fail = (msg: string) => {
    document.querySelector<HTMLDivElement>('#error')!.textContent = msg;
  };

  const query = new URLSearchParams(location.search);
  // ?puzzle (or ?puzzle=<n>): the Reverse-the-weather prototype (src/puzzle.ts).
  const puzzleMode = query.has('puzzle');
  // ?sky (with lat, lon, place, day): today's flake over a place (src/sky.ts).
  const skyMode = !puzzleMode && query.has('sky');
  // ?map (with t, s, seed): the morphology map, a grid of flakes over the diagram (src/map.ts).
  const mapMode = !puzzleMode && !skyMode && query.has('map');
  // ?fall (or ?fall=<sky>): The Fall, flying a flake down through a cloud column (src/fall.ts).
  const fallMode = !puzzleMode && !skyMode && !mapMode && query.has('fall');
  // ?globe (or ?globe=<hex>): the snow globe, a glass globe full of grown flakes (src/globe.ts).
  const globeMode = !puzzleMode && !skyMode && !mapMode && !fallMode && query.has('globe');
  const prototype = puzzleMode || skyMode || mapMode || fallMode || globeMode; // the forecast, the puzzle, the map, the flight or the globe picks the flakes, not the player
  // ?music: the visualizer, a flake grown from a song heard through the mic or played from a file.
  const musicMode = !prototype && query.has('music');
  initNav(
    puzzleMode ? 'puzzle' : skyMode ? 'sky' : mapMode ? 'map' : fallMode ? 'fall' : globeMode ? 'globe' : musicMode ? 'music' : 'demo',
  );
  if (musicMode) document.body.classList.add('music');
  const clampN = (v: number) => Math.min(2048, Math.max(256, Math.round(v / 16) * 16));
  // A flake is its seed plus its lattice size: "#0e38eee1" grows at REFERENCE_N,
  // "#0e38eee1/512" at 512. A steered flake adds its weather path: "#0e38eee1~<path>",
  // and one that stopped short (a landing from The Fall) the buckets it grew: "~<path>.<k>".
  // After the flake a link may add its rime (frozen droplets from The Fall, 0–1: part of
  // the flake, so its own links keep it), then a shared link's light and message
  // (src/message.ts), which belong to that link: "#<flake>&r=0.42&l=dark&m=<text>".
  type FlakeRef = { seed: number; n: number; path?: Code[]; size?: number; rime?: number; light?: number; message?: string };
  const clampRime = (r: number) => (Number.isFinite(r) && r > 0 ? Math.min(1, Math.round(r * 100) / 100) : undefined);
  const parseHash = (hash = location.hash.slice(1)): FlakeRef | null => {
    const [flakeText, ...extras] = hash.split('&');
    const extra = new URLSearchParams(extras.join('&'));
    const message = decodeMessage(extra.get('m'));
    const lightAt = LIGHTS.findIndex((l) => l.key === extra.get('l'));
    const rime = clampRime(Number(extra.get('r')));
    const [idText, nText] = flakeText.split('/');
    const [seedText, pathText] = (idText ?? '').split('~');
    const seed = seedFromString(seedText ?? '');
    if (seed === null) return null;
    const [codeText, sizeText] = (pathText ?? '').split('.');
    const path = codeText ? decodePath(codeText) : undefined;
    if (path === null) return null;
    const n = Number(nText);
    const k = Number(sizeText);
    const size = path && Number.isInteger(k) && k >= 1 && k < BUCKETS ? k : undefined;
    return {
      seed,
      n: nText && n > 0 ? clampN(n) : REFERENCE_N,
      path,
      size,
      rime,
      light: lightAt < 0 ? undefined : lightAt,
      message: message || undefined,
    };
  };
  const linked = prototype || musicMode ? null : parseHash(); // the music tab always grows a new flake
  // Links from before rime moved into the fragment said "?rime=0.42#<flake>": the rime is that
  // flake's, so it moves to the hash (the query would put it on every later flake of the visit).
  if (query.has('rime') && !prototype) {
    if (linked && linked.rime === undefined) linked.rime = clampRime(Number(query.get('rime')));
    query.delete('rime');
    const rest = query.toString();
    history.replaceState(history.state, '', `${location.pathname}${rest ? `?${rest}` : ''}${location.hash}`);
  }

  // Lattice for new flakes: ?n= overrides the Detail setting; "auto" is measured.
  const queryN = query.has('n') ? clampN(Number(query.get('n')) || REFERENCE_N) : null;
  let setting: DetailSetting = loadSetting();
  let autoN: number | null = null;
  // Puzzle flakes grow at 384² unless ?n= says otherwise: a guess should take seconds.
  const newFlakeN = () => queryN ?? (puzzleMode ? 384 : setting === 'auto' ? (autoN ?? REFERENCE_N) : setting);

  // WebGPU where available; WebGL2 elsewhere (or with ?gl=1). Start small when a
  // benchmark comes first: it measures per cell, at any size.
  const firstN = linked?.n ?? queryN ?? (setting === 'auto' ? DETAILS[0].n : setting);
  let picked: Backend | null = null;
  try {
    if (query.get('gl') !== '1') picked = await createWebGPU(canvas, firstN);
    picked ??= createWebGL2(canvas, firstN);
  } catch (err) {
    return fail(`${err instanceof Error ? err.message : err}`);
  }
  if (!picked) return fail('This browser supports neither WebGPU nor WebGL2 with float render targets.');
  const engine: Backend = picked;
  engine.onLost = (reason) => fail(`GPU context lost: ${reason}`);

  let gpuSpeed = cachedSpeed(engine.name); // the battery saver's budget comes from it
  const measure = async (fresh: boolean) => {
    const speed = (!fresh && cachedSpeed(engine.name)) || (await measureGpu(engine));
    gpuSpeed = speed;
    autoN = pickLattice(speed);
    const est = DETAILS.map((d) => `${d.n}: ${estimateSeconds(speed, d.n).toFixed(1)} s`).join(', ');
    console.info(
      `Snowflakes: ${speed.stepMs.toFixed(3)} ms/step + ${speed.cellNs.toFixed(3)} ns/cell; typical flake ${est}; auto → ${autoN}`,
    );
  };
  if (setting === 'auto') await measure(false);
  let stopRadius = 0;
  console.info(`Snowflakes: ${engine.name} backend, ${newFlakeN()}×${newFlakeN()} lattice for new flakes`);

  let recipe: FlakeRecipe;
  let phase: Phase = 'fadeIn';
  let phaseStart = performance.now();
  // Auto cycles flakes when nobody picked one: a plain visit. A link means someone
  // chose this flake, so it stays (?auto=1 cycles anyway, ?auto=0 never does).
  let auto = !prototype && !musicMode && (query.get('auto') === '1' || (query.get('auto') !== '0' && !linked));
  const sigmaOverride = query.has('sigma') ? Number(query.get('sigma')) : null;
  const ringOverride = query.has('ringw') ? Number(query.get('ringw')) : null;
  // Lighting mode (src/light.ts): a setting, not part of the flake. Rime comes from The Fall.
  let { light, random: randomLight } = loadLight(query);
  let rime = 0; // the shown flake's: from its link, or The Fall's droplets
  let flying = false; // The Fall: the live flake is drawn as you, dark field over the sky
  let stepsPerFrame = 64;
  // Time limit (detail.ts): seconds of growing before the flake is stopped where it is.
  // Live steering too (growth stops where it is, and the pad with it; branching from a
  // rewind grows on). Not the prototypes, which need theirs whole, nor a flake opened
  // from a link, which grows as it was sent.
  let timeLimit = loadTimeLimit();
  let saver = loadSaver();
  // Battery saver: model steps that fit SAVER_GPU_MS at the crystal's radius, from
  // the measured GPU speed (detail.ts); a modest fixed budget if it was never measured.
  const saverSteps = (radius: number) => {
    const speed = gpuSpeed;
    if (!speed) return 64;
    const ms = speed.stepMs + windowArea(engine.n, engine.maxRadius, radius) * speed.cellNs * 1e-6;
    return Math.max(8, Math.floor(SAVER_GPU_MS / Math.max(ms, 1e-4)));
  };
  let growMs = 0; // time spent growing this flake
  let timedOut = false; // stopped by the time limit
  let fullGrowth = false; // opened from a link: no time limit
  let lastFrame = 0;
  let lastDraw = 0;
  // Idle frames: when no steps are run, a frame is drawn only if what it would show
  // changed (drawnKey), or for a few frames after growth or a new flake (settle).
  let drawnKey = '';
  let settle = SETTLE_FRAMES;
  // Frames submitted whose GPU work has not been confirmed finished. Fence results
  // can arrive a frame or two late (Android, emulators) even on an idle GPU, so a
  // few may be in flight; the budget only shrinks when that queue is full.
  let inFlight = 0;
  let lastDone = 0; // ms: when a frame last finished (or the queue was last given up on)
  let frameEpoch = 0; // counts give-ups: a frame from before one doesn't count down again
  // While benchmarking, or growing off screen; a puzzle starts that way, and the sky until its forecast is read.
  let paused = prototype;
  // Pause on the player keys: growth stops where it is until resumed or a new flake starts.
  let hold = false;
  let songPaused = () => false; // set once the music is wired up
  let songFromFile = () => false; // likewise: the player keys play and pause a file
  const holdBtn = document.querySelector<HTMLButtonElement>('#hold')!;
  const syncHold = (growing: boolean) => {
    const pressed = String(hold || songPaused());
    const title = songFromFile()
      ? songPaused()
        ? 'Play the song (Space): the flake grows on with it'
        : 'Pause the song (Space): the flake pauses with it'
      : hold
        ? musicMode
          ? 'Play (Space): the show goes on with the sound'
          : 'Resume growth (Space)'
        : musicMode
          ? 'Pause (Space): the flake, the camera and the light hold still, and no new flake follows; the spectrum still listens'
          : 'Pause growth (Space)';
    if (holdBtn.getAttribute('aria-pressed') !== pressed || holdBtn.title !== title) {
      holdBtn.setAttribute('aria-pressed', pressed);
      holdBtn.setAttribute('aria-label', musicMode ? (hold ? 'Play' : 'Pause') : hold ? 'Resume growth' : 'Pause growth');
      holdBtn.title = title;
    }
    if (holdBtn.disabled !== !growing) holdBtn.disabled = !growing;
  };
  syncHold(true);
  let parked = false; // faded out with nothing to show (a sky in which no ice grew)
  let onGrown: (() => void) | null = null; // a puzzle guess waiting for its flake
  let skipped = 0;
  let fade = 0;
  let time = 0;

  const hud = new WeatherHud(document.querySelector<HTMLDivElement>('#left')!);
  hud.plates = musicMode; // Music's flakes stay plates (columnNow)
  const backBtn = document.querySelector<HTMLButtonElement>('#back')!;
  // Our position in this tab's history of grown flakes (browser Back/Forward walks it).
  const historyIndex = () => (history.state as { i?: number } | null)?.i ?? 0;
  const syncBack = () => (backBtn.disabled = historyIndex() === 0);
  let pending: FlakeRef | null = null;
  let revisited = false; // Music: the flake on show came back through Back/Forward

  // Steer mode: new flakes grow in the weather the player sets on the pad.
  let steering = false;
  let handle: WeatherPoint = startPoint(randomSeed());
  // The current flake's path if it is steered; `live` while the player still sets it;
  // `size` the buckets it grows before it stops, if fewer than all (a landing).
  let steer: { codes: Code[]; live: boolean; size?: number } | null = null;
  const vapourFollows = query.get('vapour') === '1'; // experiment: the path sets the reservoir's vapour too
  // A sized flake (a landing) stops at the end of its last bucket; a live one holds there.
  const steerState = (codes: Code[], size?: number) => ({
    table: steerTable(padPath(codes), vapourFollows),
    committed: size && size < BUCKETS ? size : codes.length,
    final: !!size && size < BUCKETS,
  });
  const steerRingRadii = (codes: Code[]) => steerRings(codes).map((f) => f * stopRadius);

  // Music (src/music.ts): new flakes grow as steered flakes whose weather is the
  // sound from the microphone or a file. Only sound feeds them: each bucket of the
  // path costs MUSIC_BUCKET_FUEL of it, and the GPU steps scale with the loudness,
  // so in silence the flake stops where it is. The path is an ordinary steered
  // path, so the link regrows the flake without the music.
  const musicIn = new MusicInput();
  const music = musicMode;
  let mf: MusicFrame = musicIn.read(0);
  let fuel = 0;
  let acc = { t: 0, s: 0, w: 0 }; // the weather heard since the last bucket, weighted by loudness
  let heardMs = 0; // sound heard since the flake finished
  // The visualizer's camera and light, on screen only (saved pictures stay as grown).
  const cam = { rot: 0, spin: 0, zoom: 1, fill: 1, t: 0, pan: [0, 0] as [number, number], hue: 0, kick: 0, go: 0 };
  // Snowflakes and Today's flake tabs: the player's own pan and zoom (gestures, wheel, drag), on screen only.
  // zoom scales the view radius (below 1 is closer); pan moves the flake, in screen units, y up.
  const look = { zoom: 1, pan: [0, 0] as [number, number], home: false, frame: 0 };
  let resetLook = () => {}; // set once Auto's holds exist
  let lookBase = 1; // the view radius before fit and zoom, as last drawn
  let lookTouched = -1e9; // when a gesture last moved the view
  let lightChanged = 0;
  let beatLight = true; // the music tab's light follows the beat until one is picked
  // Pulse: on a beat the flake snaps back to how it looked at a smaller radius
  // (deeper with more bass) and glides forward to now as the kick fades, as if the
  // timeline were scrubbed to the rhythm. On screen only: growth goes on, and
  // pictures, videos and links show the flake as grown. Remembered (Music menu).
  const PULSE_KEY = 'snowflakes.beatPulse';
  let beatPulse = (() => {
    try {
      return localStorage.getItem(PULSE_KEY) !== '0';
    } catch {
      return true;
    }
  })();
  // Its own envelope, not the kick's: a short ease back (an instant jump reads as
  // a glitch under the spinning camera), then a longer, smooth glide forward.
  const PULSE_IN_S = 0.07;
  const PULSE_OUT_S = 0.3;
  let pulseDepth = 0; // the fraction of the radius the latest beat goes back
  let pulseEnv = 0; // 0..1: how far back the pulse is now
  let pulseIn = false; // easing back (else gliding forward)
  let pulseR = 0; // > 0: the radius shown this frame
  let pulseStep = 0; // and the growth step that shows it
  // The step at which each radius was first reached, from the stats of each frame.
  let trail: { step: number; r: number }[] = [];
  const heardWeather = (): WeatherPoint =>
    acc.w > 0 ? { t: acc.t / acc.w, s: acc.s / acc.w } : musicWeather(mf);

  // The flake plays itself (src/sound.ts): the weather at a radius fraction picks each note.
  // On by default in The Fall (the wind is half the feel), in the apps, and on a shared
  // card (a light or a message came with it), where the first tap anywhere starts it;
  // the web page otherwise stays quiet until asked, as browsers would hold the sound
  // until a click anyway.
  const sharedCard = !!linked && (!!linked.message || linked.light !== undefined);
  const sound = new FlakeSound({ defaultOn: fallMode || native || sharedCard, playback: !musicMode });
  sound.quiet = musicMode; // the flake's own notes would clash with the song (and feed back into a mic)
  const weatherAt = (f: number): WeatherPoint => {
    if (steer) return dequantize(padPath(steer.codes)[Math.min(BUCKETS - 1, Math.floor(f * BUCKETS))]);
    const i = recipe.stages.findIndex((st) => f < st.until);
    return recipe.path[i < 0 ? recipe.path.length - 1 : i];
  };

  // Rewind and branch. Scrubbing needs no copies: every crystal cell keeps the
  // step it attached at, so the renderer hides later cells (view().until). The
  // same steps give the radius over time, read from the lattice when the bar is
  // grabbed (stats come once a frame, hundreds of steps apart: too coarse).
  // Branching needs the full state, so steered flakes keep a few snapshots.
  let until = 0; // 0: live; otherwise the growth step shown
  let untilR = 0; // and the radius it shows
  let reach: Float32Array | null = null; // reach[r]: the step the crystal first reached hex radius r
  let reaching = false;
  let snaps: Snapshot[] = [];
  let snapping = false;
  let snapEvery = 4; // buckets between snapshots
  let nextSnap = 0; // bucket at which the next snapshot is due
  let lineage = 0; // bumped on every new flake or branch; late snapshots of an older one are dropped
  let limits: GrowthLimits;

  const clearRewind = () => {
    snaps.forEach((sn) => engine.drop(sn));
    snaps = [];
    reach = null;
    lineage++;
    const count = Math.min(MAX_SNAPS, Math.max(2, Math.floor(SNAP_BUDGET / (engine.n * engine.n * 16))));
    snapEvery = Math.max(2, Math.ceil(BUCKETS / (count + 1)));
    nextSnap = snapEvery;
    setUntil(0);
  };

  // The light and the message a link brought with the flake shown; any other flake
  // has neither, and gets the viewer's own light back (kept in ownLight meanwhile).
  let linkedMessage = '';
  let linkedLight: number | null = null;
  let ownLight = light;
  const applyLink = (f?: Pick<FlakeRef, 'light' | 'message'>) => {
    linkedMessage = prototype ? '' : (f?.message ?? '');
    showLinkedMessage(linkedMessage);
    const l = prototype || music ? undefined : f?.light;
    if (l !== undefined) {
      if (linkedLight === null) ownLight = light;
      light = linkedLight = l;
      syncLight();
    } else if (linkedLight !== null) {
      light = ownLight;
      linkedLight = null;
      syncLight();
    }
  };
  /** What the hash adds after the flake while a link's light or message is shown. */
  const linkExtras = () => (linkedLight === null ? '' : `&l=${LIGHTS[linkedLight].key}`) + messageParam(linkedMessage);
  const start = (seed: number, push: boolean, n = newFlakeN(), path?: Code[], size?: number, link?: Pick<FlakeRef, 'rime' | 'light' | 'message'>) => {
    flushHash();
    rime = link?.rime ?? 0;
    applyLink(link);
    if (n !== engine.n) engine.resize(n);
    settle = SETTLE_FRAMES;
    clearRewind();
    resetLook();
    growMs = 0;
    timedOut = false;
    fullGrowth = false;
    hold = false;
    // Light: Random lights each new flake differently (the music's beat has its own changes).
    if (randomLight && linkedLight === null && !prototype && !(music && beatLight)) {
      light = otherLight(light);
      syncLight();
    }
    stopRadius = Math.floor(engine.maxRadius * 0.84);
    limits = {
      limitR: stopRadius,
      grace: GRACE_STEPS,
      maxSteps: MAX_STEPS,
      stall: STALL_STEPS,
      sigma: sigmaOverride ?? undefined,
    };
    // Music: a flake brought back with Back or Forward is a replay of its recorded
    // weather; it stays until Next (or Forward) instead of giving way to the song.
    revisited = music && !!path;
    // A link's path regrows as it was; in Steer mode a new path starts at the handle.
    steer = path
      ? { codes: path, live: false, size }
      : music
        ? { codes: [quantize(heardWeather())], live: true }
        : steering
          ? { codes: [quantize(handle)], live: true }
          : null;
    fuel = 0;
    acc = { t: 0, s: 0, w: 0 };
    heardMs = 0;
    trail = [];
    pulseR = pulseStep = pulseEnv = 0;
    if (steer) {
      recipe = steeredRecipe(seed, steer.codes);
      engine.reset(recipe.stages[0].params.rho);
      engine.setRecipe(recipe, steerRingRadii(steer.codes), limits, steerState(steer.codes, steer.size));
      hud.setSteered(steer.codes);
    } else {
      recipe = recipeFromSeed(seed);
      engine.reset(recipe.stages[0].params.rho);
      engine.setRecipe(recipe, recipe.look.ringsAt.map((f) => f * stopRadius), limits);
      hud.setRecipe(recipe);
    }
    sound.reset(seed);
    if (puzzleMode || mapMode || globeMode) return; // the hash would give the answer away; the map and the globe keep their view there
    const url = `${location.pathname}${location.search}#${flakeRef()}${linkExtras()}`;
    if (push) history.pushState({ i: historyIndex() + 1 }, '', url);
    else history.replaceState({ i: historyIndex() }, '', url);
    syncBack();
  };

  // The hash form of the current flake: seed, the weather path if steered (a
  // live one padded with the current weather), and the lattice if not the reference.
  const flakeId = () =>
    seedToString(recipe.seed) +
    (steer ? `~${encodePath(steer.codes)}${steer.size && steer.size < BUCKETS ? `.${steer.size}` : ''}` : '') +
    (engine.n === REFERENCE_N ? '' : `/${engine.n}`);
  // The flake with its rime: what its links, the hash and the album keep (not file names).
  const rimeParam = () => (rime > 0 && !flying ? `&r=${clampRime(rime)}` : '');
  const flakeRef = () => flakeId() + rimeParam();

  // The address bar follows a live, steered flake at most every HASH_MS: each
  // committed bucket marks the hash due, and the frame loop writes it. It is
  // written at once when the path is final, and flushed before anything reads
  // location or adds a history entry (share, Back and Forward, a new flake) and
  // when the page is hidden, so a reload or bookmark gets the latest path.
  let hashDue = 0; // ms: when the pending write is due; 0: none pending
  let hashWritten = -Infinity;
  const writeHash = () => {
    hashDue = 0;
    hashWritten = performance.now();
    history.replaceState(history.state, '', `${location.pathname}${location.search}#${flakeRef()}${linkExtras()}`);
  };
  const markHash = () => {
    if (!steer?.live) return writeHash();
    hashDue ||= Math.max(performance.now(), hashWritten + HASH_MS);
  };
  const flushHash = () => {
    if (hashDue) writeHash();
  };
  addEventListener('pagehide', flushHash);
  document.addEventListener('visibilitychange', () => document.hidden && flushHash());

  // The timeline is a growth bar: it fills to the radius grown so far (of the
  // stop radius) and can be dragged back over it; position → radius → the first
  // growth step that reached it. Past the grown part it snaps back to live.
  const timeline = document.querySelector<HTMLInputElement>('#timeline')!;
  const when = document.querySelector<HTMLSpanElement>('#when')!;
  const branchBtn = document.querySelector<HTMLButtonElement>('#branch')!;
  // Read the lattice and note, for each radius, the first step a cell attached
  // at or beyond it. Then apply the bar's position, which may have moved meanwhile.
  const readReach = () => {
    if (reach || reaching) return;
    reaching = true;
    const of = lineage;
    void engine.readState().then((st) => {
      reaching = false;
      if (of !== lineage) return;
      reach = reachFrom(st, stopRadius);
      if (until > 0) scrub();
    });
  };
  // For each hex radius up to maxR + 1, the first step a cell attached at or beyond it.
  const reachFrom = (st: Float32Array, maxR: number) => {
    const n = engine.n;
    const c = n >> 1;
    const first = new Float32Array(maxR + 2).fill(Infinity);
    for (let y = 0; y < n; y++)
      for (let x = 0; x < n; x++) {
        const a = st[(y * n + x) * 4];
        if (a <= 0) continue;
        const dq = x - c;
        const dr = y - c;
        const d = Math.max(Math.abs(dq), Math.abs(dr), Math.abs(dq + dr));
        if (d < first.length && a < first[d]) first[d] = a;
      }
    for (let r = first.length - 2; r >= 0; r--) first[r] = Math.min(first[r], first[r + 1]);
    return first;
  };
  function setUntil(step: number, r = 0) {
    // Back to live on a grown flake: Auto gives it its full hold again from here.
    if (until > 0 && step === 0 && phase === 'holding') phaseStart = performance.now();
    until = step;
    untilR = step > 0 ? r : 0;
    timeline.classList.toggle('rewound', until > 0);
    branchBtn.hidden = !(until > 0 && steer && !music);
  }
  // The bar's position → radius → the first step that reached it. Past what has
  // grown, or before the lattice is read, it is live (a read is then on its way).
  const scrub = () => {
    if (music) return;
    const r = Math.round((Number(timeline.value) / Number(timeline.max)) * stopRadius);
    const stats = engine.latestStats;
    if (r >= stats.radius) return setUntil(0);
    readReach();
    const step = reach?.[r] ?? Infinity;
    // Before the read lands, hold growth at the current step; scrub() runs again then.
    setUntil(Number.isFinite(step) ? Math.max(1, step) : Math.max(1, stats.grown), r);
  };
  // The bar and its readout, each frame. It is progress while the flake grows and
  // a knob to drag once it stops. Under Auto too: a rewound flake holds Auto until
  // it is back at the end, as the pause key holds its growth.
  // The Music tab's status: what the sound is doing, without a percentage (the bar shows how far).
  const musicStatus = () =>
    hold || songPaused()
      ? 'paused'
      : !steer?.live
        ? 'growing'
        : !musicIn.active
          ? 'choose a sound (Source)'
          : musicIn.dead
            ? 'the microphone sends nothing · restart the browser'
            : musicIn.blocked
              ? 'click to listen'
              : !mf.sounding
                ? 'waiting for sound'
                : 'listening';
  const showTimeline = (stats: Stats) => {
    const growing = !stats.done && until === 0;
    // Music's Pause freezes the whole show, so it still means something once the flake has grown.
    syncHold(growing || (music && !songFromFile() && until === 0));
    // On the Music tab the bar is only progress: the music moves it, never a drag.
    timeline.classList.toggle('growing', growing || music);
    if ((growing || music) && document.activeElement === timeline) timeline.blur();
    const r = until ? untilR : pulseR || stats.radius;
    if (until === 0) timeline.value = String(Math.round((1000 * r) / stopRadius));
    timeline.style.setProperty('--fill', `${Number(timeline.value) / 10}%`);
    const pct = `${Math.round((100 * r) / stopRadius)}%`;
    when.hidden = !branchBtn.hidden;
    const label = `Branch at ${pct}`;
    if (!branchBtn.hidden && branchBtn.textContent !== label) branchBtn.textContent = label;
    const text = until
      ? `rewound to ${pct}`
      : stats.done
        ? music
          ? revisited || hold
            ? 'grown'
            : 'grown · next soon'
          : auto && !steering && !autoHeld()
          ? 'grown · next soon, or drag back to stay'
          : timedOut
          ? 'time limit · drag back to rewind'
          : 'drag back to rewind'
        : r >= stopRadius
          ? 'finishing…'
          : music
            ? musicStatus()
            : hold || songPaused()
              ? `paused · ${pct}`
              : `growing · ${pct}`;
    if (when.textContent !== text) when.textContent = text;
    when.title = until && !steer ? 'Only steered flakes (W) can branch' : '';
  };
  timeline.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    readReach();
  });
  timeline.addEventListener('focus', readReach);
  timeline.addEventListener('click', (e) => e.stopPropagation());
  timeline.addEventListener('input', scrub);
  if (music) {
    timeline.tabIndex = -1;
    timeline.title = 'Growth so far, moved by the music';
  }

  // Branch: go back to the rewound point and grow on in weather set now. The path
  // keeps the buckets the crystal had already read there; the GPU then holds at
  // the first one dropped, exactly as a regrowth of the new link would.
  const branch = () => {
    if (!steer || until === 0 || phase === 'fadeOut' || music) return;
    const old = steer.codes;
    const k = Math.max(1, Math.min(old.length, bucketAhead(untilR / stopRadius)));
    const codes = old.slice(0, k);
    // The newest snapshot that never read bucket k; the rest belong to the old future.
    const keep = snaps.filter((sn) => bucketAhead(sn.stats.radius / stopRadius) < k);
    snaps.filter((sn) => !keep.includes(sn)).forEach((sn) => engine.drop(sn));
    snaps = keep;
    lineage++;
    nextSnap = (Math.floor(bucketAhead((keep.at(-1)?.stats.radius ?? 0) / stopRadius) / snapEvery) + 1) * snapEvery;
    steer = { codes, live: true };
    recipe = steeredRecipe(recipe.seed, codes);
    const from = keep.at(-1);
    if (from) {
      engine.restore(from);
      engine.setSteer(steerState(codes), steerRingRadii(codes));
      engine.setMaxSteps(limits.maxSteps); // a flake stopped by the time limit grows on
    } else {
      engine.reset(recipe.stages[0].params.rho);
      engine.setRecipe(recipe, steerRingRadii(codes), limits, steerState(codes));
    }
    reach = null;
    growMs = 0;
    timedOut = false;
    hold = false;
    settle = SETTLE_FRAMES;
    hud.setSteered(codes);
    // The pad starts where the old path went next, for the player to move.
    handle = dequantize(old[k] ?? old[k - 1]);
    lastCommit = performance.now();
    setSteering(true);
    setUntil(0);
    phase = 'growing';
    phaseStart = performance.now();
    // The old branch stays one Back away; the new one grows in its own weather, without the old one's rime.
    flushHash();
    rime = 0;
    history.pushState({ i: historyIndex() + 1 }, '', `${location.pathname}${location.search}#${flakeId()}`);
    syncBack();
  };
  branchBtn.onclick = (e) => {
    e.stopPropagation();
    branch();
  };

  // Commit the weather ahead of the crystal: the GPU holds growth at the first
  // bucket not committed, so it never grows past what the player has set.
  // Commits are also paced, one bucket per STEER_PACE_MS at most, so even fast
  // (dendritic) weather leaves time to steer: the radius grows evenly over ~10 s.
  let lastCommit = 0;
  const commitSteering = (radius: number, now: number) => {
    if (!steer?.live || fallMode) return; // The Fall commits its own buckets
    if (music) return commitMusic(radius);
    const want = Math.min(BUCKETS, bucketAhead(radius / stopRadius) + 1 + LOOKAHEAD);
    // One bucket per STEER_PACE_MS; a slow frame commits every bucket due since
    // the last one, so a low frame rate does not hold growth back.
    const due = Math.min(want - steer.codes.length, Math.floor((now - lastCommit) / STEER_PACE_MS));
    if (due <= 0) return;
    lastCommit = Math.max(lastCommit + due * STEER_PACE_MS, now - STEER_PACE_MS);
    for (let i = 0; i < due; i++) steer.codes.push(quantize(handle));
    if (steer.codes.length === BUCKETS) steer.live = false;
    engine.setSteer(steerState(steer.codes), steerRingRadii(steer.codes));
    hud.setSteered(steer.codes);
    markHash();
  };

  // Music: each bucket the sound has paid for, in the weather heard since the last.
  const commitMusic = (radius: number) => {
    if (!steer?.live) return;
    const want = Math.min(BUCKETS, bucketAhead(radius / stopRadius) + 1 + LOOKAHEAD);
    let pushed = false;
    while (steer.codes.length < want && fuel >= MUSIC_BUCKET_FUEL) {
      fuel -= MUSIC_BUCKET_FUEL;
      steer.codes.push(quantize(heardWeather()));
      acc = { t: 0, s: 0, w: 0 };
      pushed = true;
    }
    if (!pushed) return;
    if (steer.codes.length === BUCKETS) steer.live = false;
    engine.setSteer(steerState(steer.codes), steerRingRadii(steer.codes));
    hud.setSteered(steer.codes);
    markHash();
  };

  const next = () => {
    if (phase === 'fadeOut') return;
    phase = 'fadeOut';
    phaseStart = performance.now();
  };

  const resize = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(canvas.clientWidth * dpr);
    canvas.height = Math.round(canvas.clientHeight * dpr);
  };
  new ResizeObserver(resize).observe(canvas);
  resize();

  // On a phone (and any portrait screen) the controls stack up under the flake and the
  // mode bar sits over it, while the middle of the screen is free: draw the flake in
  // the band between them, smaller if the band is short. Only the
  // main page, and only on screen: saved stills and videos stay centred.
  let fit = { centre: [0, 0] as [number, number], scale: 1 };
  const layoutModes = ['puzzle', 'sky', 'fall', 'map', 'globe'];
  const measureFit = () => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const body = document.body.classList;
    if ((h <= w && !mobile) || layoutModes.some((m) => body.contains(m))) {
      fit = { centre: [0, 0], scale: 1 };
      return;
    }
    // The Steer pad and the journal reshape the HUD for a while: keep the flake still.
    if (body.contains('journal-open') || document.querySelector('#nakaya.steer')) return;
    const top = (document.querySelector('#modes')?.getBoundingClientRect().bottom ?? 0) + 4;
    const bottom = document.querySelector('#hud')!.getBoundingClientRect().top + 8; // the HUD's own padding
    const band = Math.max(80, bottom - top);
    const half = 0.5 * Math.min(w, h); // one screen unit, in CSS pixels
    const flakeHalf = half / 1.08; // the view leaves 8% around the grown flake
    fit = {
      centre: [0, (0.5 * h - 0.5 * (top + bottom)) / half],
      scale: Math.max(1, flakeHalf / (0.5 * band)),
    };
  };
  // Phones: the Today and Fall panels and the album sheet sit just above the button
  // bar (style.css), so they need its height.
  const hudEl = document.querySelector<HTMLElement>('#hud')!;
  new ResizeObserver(() => document.body.style.setProperty('--hud-h', `${hudEl.offsetHeight}px`)).observe(hudEl);
  const fitObserver = new ResizeObserver(measureFit);
  fitObserver.observe(document.querySelector('#hud')!);
  fitObserver.observe(canvas);
  requestAnimationFrame(() => {
    const modes = document.querySelector('#modes');
    if (modes) fitObserver.observe(modes);
    measureFit();
  });
  const screenView = (): ViewParams => {
    const v = view();
    if (!music) {
      easeLookHome();
      lookBase = v.viewRadius;
      return {
        ...v,
        viewRadius: v.viewRadius * fit.scale * look.zoom,
        centre: [fit.centre[0] + look.pan[0], fit.centre[1] + look.pan[1]],
      };
    }
    const s = { ...v, viewRadius: v.viewRadius * fit.scale, centre: fit.centre };
    const pulsed = pulseStep > 0 && until === 0;
    return {
      ...s,
      ...(pulsed ? { until: pulseStep, rings: v.rings.filter((st) => st <= pulseStep) } : {}),
      viewRadius: s.viewRadius * cam.zoom,
      centre: [fit.centre[0] + cam.pan[0], fit.centre[1] + cam.pan[1]],
      rotation: v.rotation + cam.rot,
      hue: v.hue + cam.hue,
      relief: v.relief * (1 + 0.7 * cam.kick),
    };
  };

  // Controls.
  // A setting's button reads "Light: Rheinberg"; on phones only "Light", so the bar
  // takes fewer rows (style.css hides .label-value; the menu shows the choice).
  balanceRows(document.getElementById('controls')!);
  const setLabel = (b: HTMLButtonElement, key: string, value: string) => {
    const v = document.createElement('span');
    v.className = 'label-value';
    v.textContent = value;
    b.replaceChildren(key, v);
  };
  // Steer: the diagram becomes a pad; the next flake grows in the weather set there.
  const steerBtn = document.querySelector<HTMLButtonElement>('#steer')!;
  const autoBtn = document.querySelector<HTMLButtonElement>('#auto')!;
  // Auto pauses (and shows off) while something needs the flake to stay: a Save
  // or Share menu or the message card is open, a picture or video is being made,
  // or a share sheet is up. When the last of them ends it comes back, and the
  // flake gets its full hold again before the next one.
  const holds = new Map<string, number>();
  const autoHeld = () => holds.size > 0;
  const holdAuto = (why: string, d: 1 | -1 | 0, on?: boolean) => {
    const was = autoHeld();
    const n = d ? (holds.get(why) ?? 0) + d : on ? 1 : 0;
    if (n > 0) holds.set(why, n);
    else holds.delete(why);
    if (was && !autoHeld() && phase === 'holding') phaseStart = performance.now();
    if (was !== autoHeld()) syncAuto();
  };
  const syncAuto = () => {
    const paused = auto && autoHeld();
    const why = holds.size === 1 && holds.has('look') ? ': paused while zoomed in' : ': paused while saving or sharing';
    setLabel(autoBtn, 'Auto', paused ? why : auto ? ': on' : ': off');
    autoBtn.setAttribute('aria-pressed', String(auto && !paused));
  };
  syncAuto();

  // Pan and zoom on the Snowflakes and Today's flake tabs. Gestures first: pinch and two-finger drag on a
  // touch screen; on a trackpad pinch zooms and a two-finger swipe pans (Safari's own
  // gesture events as well, for the Mac app). A mouse wheel zooms, a drag pans. Zooming
  // in holds Auto on this flake; a click while zoomed glides back instead of starting
  // the next one, and so does a new flake or 0. Today's flake is picked by the forecast,
  // but the player may still look closer at it.
  const lookable = (!prototype || skyMode) && !musicMode;
  const MAX_MAG = 8;
  const zoomedIn = () => look.zoom < 0.999 || Math.hypot(look.pan[0], look.pan[1]) > 0.01;
  const syncLookHold = () => holdAuto('look', 0, zoomedIn() && !look.home);
  resetLook = () => {
    look.zoom = 1;
    look.pan = [0, 0];
    look.home = false;
    syncLookHold();
  };
  function easeLookHome() {
    const now = performance.now();
    const dt = Math.min(0.1, (now - look.frame) / 1000);
    look.frame = now;
    if (!look.home) return;
    const k = 1 - Math.exp(-dt / 0.12);
    look.zoom += (1 - look.zoom) * k;
    look.pan = [look.pan[0] * (1 - k), look.pan[1] * (1 - k)];
    if (Math.abs(1 - look.zoom) < 0.002 && Math.hypot(look.pan[0], look.pan[1]) < 0.002) resetLook();
  }
  // Backbuffer: the canvas keeps the last frame the GPU finished, and between frames
  // the compositor moves and scales it to where the gesture is now. Pan and zoom then
  // follow the fingers at the display's rate however long growing keeps the GPU busy;
  // each new frame, drawn at the gesture's latest view, takes the stretch back out.
  // A flake point shows at centre + w / radius, so going from the view drawn (a) to
  // the view wanted (b) is a scale of a.r / b.r about the middle and a shift.
  let shown: { c: [number, number]; r: number } | null = null;
  const shift = [0, 0]; // the shift applied now, in px, so the canvas can be found under it
  const syncBackbuffer = () => {
    if (!lookable || !shown || music) {
      shift[0] = shift[1] = 0;
      if (canvas.style.transform) canvas.style.transform = '';
      return;
    }
    const r = lookBase * fit.scale * look.zoom;
    const k = shown.r / r;
    const tx = fit.centre[0] + look.pan[0] - k * shown.c[0];
    const ty = fit.centre[1] + look.pan[1] - k * shown.c[1];
    const half = 0.5 * Math.min(canvas.clientWidth, canvas.clientHeight);
    const still = Math.abs(k - 1) < 1e-4 && Math.abs(tx) * half < 0.05 && Math.abs(ty) * half < 0.05;
    shift[0] = still ? 0 : tx * half;
    shift[1] = still ? 0 : -ty * half;
    const t = still ? '' : `translate(${shift[0]}px, ${shift[1]}px) scale(${k})`;
    if (canvas.style.transform !== t) canvas.style.transform = t;
  };
  /** The canvas's own box, as laid out, without the backbuffer's shift and scale. */
  const canvasBox = () => {
    const r = canvas.getBoundingClientRect();
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    return { cx: r.left + r.width / 2 - shift[0], cy: r.top + r.height / 2 - shift[1], half: 0.5 * Math.min(w, h) };
  };
  // A point on the canvas, in screen units from its middle, y up.
  const toUnits = (x: number, y: number): [number, number] => {
    const b = canvasBox();
    return [(x - b.cx) / b.half, -(y - b.cy) / b.half];
  };
  const unitsPerPx = () => 1 / canvasBox().half;
  // The flake may go off to the side, but never out of reach.
  const clampPan = () => {
    const lim = 1 / look.zoom - 1 + 0.3;
    look.pan = [Math.max(-lim, Math.min(lim, look.pan[0])), Math.max(-lim, Math.min(lim, look.pan[1]))];
  };
  /** Magnify by factor about point c (screen units): what is under c stays there. */
  const zoomAt = (factor: number, c: [number, number]) => {
    look.home = false;
    const before = look.zoom;
    look.zoom = Math.min(1, Math.max(1 / MAX_MAG, look.zoom / factor));
    const k = before / look.zoom;
    const total = [fit.centre[0] + look.pan[0], fit.centre[1] + look.pan[1]];
    look.pan = [c[0] + (total[0] - c[0]) * k - fit.centre[0], c[1] + (total[1] - c[1]) * k - fit.centre[1]];
    clampPan();
    // All the way out: glide back to the middle.
    if (look.zoom >= 1) look.home = true;
    syncLookHold();
    syncBackbuffer();
    lookTouched = performance.now();
  };
  const panBy = (dxPx: number, dyPx: number) => {
    look.home = false;
    const u = unitsPerPx();
    look.pan = [look.pan[0] + dxPx * u, look.pan[1] - dyPx * u];
    clampPan();
    syncLookHold();
    syncBackbuffer();
    lookTouched = performance.now();
  };
  let dragged = false; // the click that ends a drag or pinch doesn't toggle the bars
  if (lookable) {
    canvas.style.touchAction = 'none';
    canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const px = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
        const dx = e.deltaX * px;
        const dy = e.deltaY * px;
        // A trackpad pinch arrives as a wheel with ctrlKey (Chrome, Firefox, Edge).
        if (e.ctrlKey) return zoomAt(Math.exp(-dy * 0.01), toUnits(e.clientX, e.clientY));
        // A mouse wheel: whole notches, up and down only. Anything else is a two-finger swipe.
        const notch = e.deltaMode !== 0 || (dx === 0 && Math.abs(dy) >= 40 && Number.isInteger(dy));
        if (notch) zoomAt(Math.exp(-dy * 0.0015), toUnits(e.clientX, e.clientY));
        else panBy(-dx, -dy);
      },
      { passive: false },
    );
    // Safari's trackpad pinch (and the Mac app's web view): gesture events with a scale.
    let gestureScale = 1;
    type GestureEvent = UIEvent & { scale: number; clientX: number; clientY: number };
    canvas.addEventListener('gesturestart', (e) => {
      e.preventDefault();
      gestureScale = 1;
    });
    canvas.addEventListener('gesturechange', (e) => {
      e.preventDefault();
      const g = e as GestureEvent;
      zoomAt(g.scale / gestureScale, toUnits(g.clientX, g.clientY));
      gestureScale = g.scale;
    });
    canvas.addEventListener('gestureend', (e) => e.preventDefault());
    // Pointers: one drags, two pinch and drag together.
    const pointers = new Map<number, [number, number]>();
    let moved = 0;
    const spanMid = () => {
      const [a, b] = [...pointers.values()];
      return { d: Math.hypot(a[0] - b[0], a[1] - b[1]), mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] as [number, number] };
    };
    canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      pointers.set(e.pointerId, [e.clientX, e.clientY]);
      try {
        canvas.setPointerCapture(e.pointerId); // keep the drag when it leaves the canvas
      } catch {
        /* a pointer that is already gone */
      }
      if (pointers.size === 1) {
        moved = 0;
        dragged = false;
      }
    });
    canvas.addEventListener('pointermove', (e) => {
      const was = pointers.get(e.pointerId);
      if (!was) return;
      if (pointers.size === 2) {
        const before = spanMid();
        pointers.set(e.pointerId, [e.clientX, e.clientY]);
        const after = spanMid();
        dragged = true;
        if (before.d > 0) zoomAt(after.d / before.d, toUnits(after.mid[0], after.mid[1]));
        panBy(after.mid[0] - before.mid[0], after.mid[1] - before.mid[1]);
        return;
      }
      pointers.set(e.pointerId, [e.clientX, e.clientY]);
      const dx = e.clientX - was[0];
      const dy = e.clientY - was[1];
      moved += Math.hypot(dx, dy);
      // A few pixels of wobble is still a click.
      if (moved > 6) {
        dragged = true;
        panBy(dx, dy);
      }
    });
    const lift = (e: PointerEvent) => pointers.delete(e.pointerId);
    canvas.addEventListener('pointerup', lift);
    canvas.addEventListener('pointercancel', lift);
    window.addEventListener('keydown', (e) => {
      if (e.key === '0' && !(e.target instanceof HTMLInputElement)) look.home = zoomedIn();
    });
  }
  /** A click on the flake: back to the whole flake if zoomed or moved; false if there was nothing to undo (it toggles the bars). */
  const lookClick = () => {
    if (dragged) {
      dragged = false;
      return true;
    }
    if (!zoomedIn()) return false;
    look.home = true;
    syncLookHold();
    return true;
  };
  // Picking a flake to look at (history, the journal) stops Auto, and Steer won't turn it back on.
  const stopAuto = () => {
    auto = false;
    autoBeforeSteer = false;
    syncAuto();
  };
  // Steer and Auto exclude each other: a steered flake waits for the player. Steer
  // switches Auto off, and back on when it ends if it was on before.
  let autoBeforeSteer = false;
  const setSteering = (on: boolean) => {
    if (on && music) return;
    if (on !== steering && !prototype) {
      if (on) {
        autoBeforeSteer = auto;
        auto = false;
      } else {
        auto = auto || autoBeforeSteer;
        autoBeforeSteer = false;
      }
      syncAuto();
    }
    steering = on;
    steerBtn.setAttribute('aria-pressed', String(on));
    hud.setInteractive(on);
    hud.setHandle(on ? handle : null);
    if (on && !steer?.live) {
      pending = null;
      next();
    }
  };
  steerBtn.onclick = (e) => {
    e.stopPropagation();
    setSteering(!steering);
  };
  // Music tab: the Source menu picks the microphone or a file (U opens it). A
  // finished flake moves on after MUSIC_HOLD_MS of sound; stopping the sound
  // leaves the live flake where it got to (a sized path, like a landing).
  const musicBtn = document.querySelector<HTMLButtonElement>('#music')!;
  musicBtn.hidden = !musicMode;
  const spectrum = document.createElement('canvas');
  spectrum.id = 'spectrum';
  spectrum.hidden = !musicMode;
  spectrum.setAttribute('aria-hidden', 'true');
  spectrum.title = 'The sound heard now, bass on the left, treble on the right';
  const fileInput = document.createElement('input');
  fileInput.type = 'file';
  fileInput.accept = 'audio/*';
  fileInput.hidden = true;
  document.body.append(fileInput);
  const syncMusic = () => {
    const t = musicIn.title.length > 18 ? `${musicIn.title.slice(0, 17)}…` : musicIn.title;
    const state = !musicIn.active ? 'none' : musicIn.kind === 'file' && !musicIn.playing ? `${t} (paused)` : t;
    setLabel(musicBtn, 'Source', `: ${state}`);
    musicBtn.setAttribute('aria-pressed', String(musicIn.active));
    musicBtn.title =
      (musicIn.active
        ? 'Growing from the sound: silence stops the flake, louder grows it faster (U).'
        : 'Pick the sound: the microphone or a song file from this device (U).') +
      ' Treble makes the weather warmer, bass colder, loudness more humid, so loud passages branch';
  };
  // The flake listening so far stops where the sound left it.
  const endListening = () => {
    if (!steer?.live) return;
    steer.live = false;
    if (steer.codes.length < BUCKETS) steer.size = steer.codes.length;
    engine.setSteer(steerState(steer.codes, steer.size), steerRingRadii(steer.codes));
    writeHash();
    hud.setHandle(null);
  };
  const stopMusic = () => {
    rememberMic(false);
    musicIn.stop();
    endListening();
    syncMusic();
  };
  musicIn.onChange = syncMusic;
  (window as unknown as { musicIn: typeof musicIn }).musicIn = musicIn; // musicIn.state() in the console
  songPaused = () => music && musicIn.kind === 'file' && !musicIn.playing;
  songFromFile = () => music && musicIn.kind === 'file';
  const rememberMic = (on: boolean) => {
    try {
      if (on) localStorage.setItem(MIC_KEY, '1');
      else localStorage.removeItem(MIC_KEY);
    } catch {
      /* storage off: nothing remembered */
    }
  };
  const listen = async (how: () => Promise<void>) => {
    if (!musicMode) return;
    try {
      endListening();
      await how();
      rememberSoundPicked();
      closeHint();
      // A new sound grows a new flake.
      Object.assign(cam, { rot: 0, spin: 0, zoom: 1, fill: 1, t: 0, pan: [0, 0], hue: 0, kick: 0, go: 0 });
      lightChanged = performance.now();
      setUntil(0);
      pending = null;
      next();
    } catch (err) {
      const name = (err as DOMException).name;
      if (name === 'NotAllowedError' || name === 'NotFoundError') rememberMic(false); // not tried again on the next reload
      toast(
        name === 'NotAllowedError'
          ? 'The microphone was not allowed'
          : name === 'NotFoundError'
            ? 'No microphone found'
            : `Can't play that: ${(err as Error).message ?? err}`,
        3500,
      );
    }
    syncMusic();
  };
  fileInput.onchange = () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) return;
    rememberMic(false);
    void listen(() => musicIn.useFile(file));
  };
  const micOk = !!navigator.mediaDevices?.getUserMedia;
  let closeHint = () => {};
  const openMusic = dropdown(musicBtn, () => [
    {
      label: 'Microphone',
      hint: musicIn.kind === 'mic' ? musicIn.micName || undefined : undefined,
      title: micOk ? 'Listen to the room: play music near the device' : 'This browser gives no microphone here',
      checked: musicIn.kind === 'mic',
      disabled: !micOk,
      select: () => {
        rememberMic(true);
        void listen(() => musicIn.useMic());
      },
    },
    {
      label: 'Play a file…',
      hint: musicIn.kind === 'file' ? musicIn.title : undefined,
      title: 'Play a song from this device and grow it',
      checked: musicIn.kind === 'file',
      select: () => fileInput.click(),
    },
    ...(musicIn.kind === 'file'
      ? [{ label: musicIn.playing ? 'Pause the song' : 'Play the song', title: 'Space', select: () => musicIn.toggle() }]
      : []),
    ...(musicIn.active ? [{ label: 'Stop', title: 'Stop listening: the flake keeps what it grew', select: stopMusic }] : []),
    { heading: 'On the beat' },
    {
      label: 'Pulse',
      title: 'On each beat the flake jumps back to a smaller shape and grows back, as if the timeline were scrubbed to the rhythm',
      checked: beatPulse,
      select: () => {
        beatPulse = !beatPulse;
        try {
          localStorage.setItem(PULSE_KEY, beatPulse ? '1' : '0');
        } catch {
          // Private mode: the choice lasts for this page only.
        }
      },
    },
  ]);
  syncMusic();
  // The microphone comes back after a reload if it was on and is still allowed (a
  // file can't: the page can't reopen it). If the permission is unknown it asks.
  const restoringMic = musicMode && micOk && localStorage.getItem(MIC_KEY) === '1';
  if (restoringMic) {
    void (async () => {
      const allowed = await navigator.permissions
        ?.query({ name: 'microphone' as PermissionName })
        .then((p) => p.state !== 'denied')
        .catch(() => true);
      if (allowed !== false && !musicIn.active) void listen(() => musicIn.useMic());
    })();
  }
  // The tab plays nothing by itself: until a sound has been picked once on this
  // device, each visit opens with a card saying so, with the two sources at hand.
  if (musicMode && !restoringMic && !soundPickedBefore()) {
    setTimeout(() => {
      if (musicIn.active || musicBtn.hidden) return;
      closeHint = musicHint(
        musicBtn,
        {
          label: 'Microphone',
          title: micOk ? 'Listen to the room: play music near the device' : 'This browser gives no microphone here',
          disabled: !micOk,
          select: () => {
            rememberMic(true);
            void listen(() => musicIn.useMic());
          },
        },
        { label: 'Play a file…', title: 'Play a song from this device and grow it', select: () => fileInput.click() },
      );
    }, 600); // after the first frames, so it reads as the page's question, not a flash
  }
  window.addEventListener('keydown', (e) => {
    if (e.key === 'u' && !(e.target instanceof HTMLInputElement) && !e.metaKey && !e.ctrlKey && musicMode) openMusic();
  });

  hud.onSteer = (w) => {
    handle = w;
    hud.setHandle(w);
  };
  // Pressing the pad of a rewound flake branches there, in the weather pressed
  // (onSteer follows). On a finished flake it only moves the handle: New grows
  // the next steered flake from it.
  hud.onPress = () => {
    if (steering && until > 0) branch();
  };

  const soundBtn = document.querySelector<HTMLButtonElement>('#sound')!;
  // The speaker shows what you hear: a stored "on" the browser hasn't let play
  // yet shows off, and pressing it starts the sound.
  sound.onChange = (on, blocked) => {
    const playing = on && !blocked;
    soundBtn.setAttribute('aria-pressed', String(playing));
    soundBtn.setAttribute('aria-label', 'Sound');
    soundBtn.title = playing
      ? 'Sound on: the flake plays itself as it grows (M)'
      : 'Sound off: the flake plays itself as it grows (M)';
  };
  sound.onChange(sound.enabled, sound.blocked);
  soundBtn.onclick = (e) => {
    e.stopPropagation();
    sound.press();
  };
  window.addEventListener('keydown', (e) => {
    if (e.key === 'm' && !(e.target instanceof HTMLInputElement) && !musicMode) sound.press();
  });

  autoBtn.onclick = () => {
    auto = !auto;
    autoBeforeSteer = false;
    syncAuto();
    if (auto && steering) setSteering(false);
  };
  // Detail: a menu of Auto, Low, Medium, High, Max. Regrows this flake at the new size.
  const detailBtn = document.querySelector<HTMLButtonElement>('#detail')!;
  const syncDetail = () => {
    const n = newFlakeN();
    setLabel(detailBtn, 'Detail', `: ${setting === 'auto' && queryN === null ? 'Auto' : detailName(n)}`);
    detailBtn.title =
      `Lattice ${n}×${n}${setting === 'auto' ? ' (measured for this GPU)' : ''}; finer is slower` +
      (timeLimit ? `. Growth stops after ${timeLimitName(timeLimit)}` : '') +
      (saver ? '. Battery saver: grows slower, keeps the device cool' : '');
  };
  syncDetail();
  const setDetail = async (to: DetailSetting) => {
    if (to === setting && to !== 'auto') return;
    setting = to;
    saveSetting(setting);
    if (setting === 'auto') {
      paused = true;
      detailBtn.disabled = true;
      await measure(true);
      detailBtn.disabled = false;
      paused = false;
    }
    syncDetail();
    if (newFlakeN() === engine.n) return; // same lattice: nothing to regrow
    pending = { seed: recipe.seed, n: newFlakeN() };
    if (paused || phase === 'fadeOut') return;
    next();
  };
  dropdown(detailBtn, () => [
    {
      label: 'Auto',
      hint: autoN ? `${detailName(autoN)}, ${autoN}²` : undefined,
      title: 'Measured for this GPU (choosing it measures again)',
      checked: setting === 'auto',
      select: () => void setDetail('auto'),
    },
    ...DETAILS.map((d) => ({
      label: d.name,
      hint: `${d.n}²`,
      checked: setting === d.n,
      select: () => void setDetail(d.n),
    })),
    { heading: 'Time limit' },
    ...TIME_LIMITS.map((sec) => ({
      label: timeLimitName(sec),
      title: sec ? `Stop growing after ${timeLimitName(sec)}, at whatever size the flake has reached` : 'Grow every flake to full size',
      checked: timeLimit === sec,
      select: () => {
        timeLimit = sec;
        saveTimeLimit(sec);
        syncDetail();
      },
    })),
    { heading: 'Power' },
    ...[false, true].map((on) => ({
      label: on ? 'Battery saver' : 'Full speed',
      title: on
        ? 'Grow in short bursts at 30 fps: slower, but the phone or laptop stays cool'
        : 'Grow as fast as the GPU allows',
      checked: saver === on,
      select: () => {
        saver = on;
        saveSaver(on);
        syncDetail();
      },
    })),
    // The bars slide away after a few still seconds with a mouse (idle.ts); without one they stay until a tap.
    ...(mouse.matches && !prototype
      ? [
          { heading: 'Controls' },
          ...[true, false].map((on) => ({
            label: on ? 'Hide when idle' : 'Always show',
            title: on
              ? 'Slide the bars away after 3 still seconds; they come back when the mouse moves (a click on the flake hides or shows them, H hides them for good)'
              : 'Keep the bars on screen (a click on the flake or H still hides them)',
            checked: autoHides() === on,
            select: () => setAutoHide(on),
          })),
        ]
      : []),
  ]);
  // Light: Photo, Dark field, Rheinberg, Frosted, Glacier (L steps through them), or Random for
  // a different one on each new flake. Only the shading changes.
  const lightBtn = document.querySelector<HTMLButtonElement>('#light')!;
  const syncLight = () => {
    const beat = music && beatLight;
    setLabel(lightBtn, 'Light', `: ${beat ? 'On the beat' : randomLight && linkedLight === null ? 'Random' : LIGHTS[light].label}`);
    lightBtn.title = linkedLight !== null
      ? `${LIGHTS[light].label}, the light of the link: ${LIGHTS[light].title}. Your own light comes back with the next flake (L)`
      : beat
      ? 'On the beat: the light changes on a beat every so often, and is not saved. Pick a light to keep one (L)'
      : `${randomLight ? `Random: a different light for each new flake, now ${LIGHTS[light].label}. ` : ''}${LIGHTS[light].title} (L)${music ? '. Pick On the beat to follow the music again' : ''}`;
    document.body.classList.toggle('bright', LIGHTS[light].key === 'frost' || LIGHTS[light].key === 'glacier');
  };
  syncLight();
  // The viewer's own pick ends a link's light: it holds from here, is saved, and leaves the hash.
  const dropLinkedLight = () => {
    if (linkedLight === null) return;
    linkedLight = null;
    writeHash();
  };
  const setLight = (i: number) => {
    dropLinkedLight();
    light = i;
    randomLight = false;
    beatLight = false;
    saveLight(light);
    syncLight();
  };
  const setRandomLight = () => {
    dropLinkedLight();
    if (!randomLight || (music && beatLight)) light = otherLight(light); // picking it shows it at once
    randomLight = true;
    beatLight = false;
    saveLight('random');
    syncLight();
  };
  const cycleLight = () => {
    closeMenus();
    setLight((light + 1) % LIGHTS.length);
  };
  dropdown(lightBtn, () => [
    ...(music
      ? [
          {
            label: 'On the beat',
            title: 'Change the light on a beat every so often, as the old visualizers changed presets',
            checked: beatLight,
            select: () => {
              beatLight = true;
              lightChanged = performance.now();
              syncLight();
            },
          },
        ]
      : []),
    ...LIGHTS.map((l, i) => ({
      label: l.label,
      title: l.title,
      checked: i === light && !randomLight && !(music && beatLight),
      select: () => setLight(i),
    })),
    {
      label: 'Random',
      hint: randomLight && !(music && beatLight) ? LIGHTS[light].label : undefined,
      title: 'A different light for each new flake',
      checked: randomLight && !(music && beatLight),
      select: setRandomLight,
    },
  ]);
  window.addEventListener('keydown', (e) => {
    if (e.key === 'l' && !(e.target instanceof HTMLInputElement) && !e.metaKey && !e.ctrlKey) cycleLight();
  });
  about(document.querySelector<HTMLButtonElement>('#about')!);
  const nextBtn = document.querySelector<HTMLButtonElement>('#next')!;
  nextBtn.onclick = next;
  if (musicMode) nextBtn.title = 'New snowflake now (N). Otherwise one follows once a few more seconds of sound are heard after this one has grown';
  // With a song playing the player keys pause the song, which pauses the growth with it.
  const playPause = () => {
    flushHash();
    if (music && musicIn.kind === 'file') musicIn.toggle();
    else hold = !hold;
  };
  holdBtn.onclick = (e) => {
    e.stopPropagation();
    playPause();
  };
  // The player keys sit beside the weather diagram, in the room to its right.
  const nowRow = document.createElement('div');
  nowRow.id = 'now';
  const diagram = document.querySelector('#nakaya')!;
  diagram.before(nowRow);
  nowRow.append(diagram, spectrum, document.querySelector('#transport')!);
  // A tap or click on the flake hides or shows the bars (src/idle.ts); a new flake is Next's or N's.
  canvas.addEventListener('click', () => !lookClick() && !prototype && toggleBars());
  backBtn.onclick = (e) => {
    e.stopPropagation();
    flushHash();
    if (historyIndex() > 0) history.back();
  };
  window.addEventListener('keydown', (e) => {
    if (prototype) return;
    // On the timeline its arrow keys scrub; B and Esc still work there.
    if (e.key === 'b') branch();
    else if (e.key === 'Escape') setUntil(0);
    if (e.target instanceof HTMLInputElement) return;
    // Space plays and pauses, as in a player; once the flake is grown it starts
    // the next one. N always starts the next.
    if (e.key === ' ' || e.key === 'k') {
      e.preventDefault();
      if (holdBtn.disabled) next();
      else playPause();
    } else if (e.key === 'n') next();
    else if (e.key === 'w' && !musicMode) setSteering(!steering);
    else if (e.key === 'ArrowLeft' && historyIndex() > 0) {
      flushHash();
      history.back();
    } else if (e.key === 'ArrowRight') {
      flushHash();
      history.forward();
    }
  });
  // While a flake is watched, the bars slide away (with a mouse), with a tap on the
  // flake or with H. Not in the prototypes, whose panels and controls are what they are for.
  if (!prototype) initIdle(() => steering || document.body.classList.contains('journal-open'), canvas);
  // Back/Forward, or a hand-edited hash: regrow that seed (exactly the same flake).
  // Music too: Back replays an earlier flake from the weather the song gave it.
  window.addEventListener('popstate', () => {
    hashDue = 0; // the browser is on another entry now: the pending write would land on it
    if (prototype) return;
    const f = parseHash();
    const samePath = (f?.path ? encodePath(f.path) : '') === (steer ? encodePath(steer.codes) : '');
    if (f === null) return;
    if (f.seed === recipe.seed && f.n === engine.n && samePath && phase !== 'fadeOut') {
      rime = f.rime ?? 0; // the same flake, its rime, light or message edited by hand
      applyLink(f);
      writeHash();
      return;
    }
    if (history.state === null) history.replaceState({ i: 0 }, '');
    syncBack();
    stopAuto();
    pending = f;
    if (phase === 'fadeOut') return;
    next();
  });


  // A flake stopped short (a landing from The Fall) is framed at the size it reached,
  // not left as a speck in the middle of a full-size view.
  const framedRadius = () =>
    !flying && steer?.size && steer.size < BUCKETS ? stopRadius * Math.max(0.25, steer.size / BUCKETS) : stopRadius;
  const view = (): ViewParams => ({
    viewRadius: framedRadius() * 1.08,
    massRef: 2.2,
    relief: 2.0,
    hue: recipe.hue,
    fade: fade * fade * (3 - 2 * fade),
    rotation: recipe.rotation,
    time,
    seed: recipe.seed,
    look: {
      ...recipe.look,
      ...(ringOverride === null ? {} : { ringW: ringOverride }),
      ...(flying ? { dof: 0, bokeh: 0 } : {}), // The Fall: a sharp, cheap crystal over the sky
    },
    rings: engine.latestStats.rings.filter((s) => s > 0 && (until === 0 || s <= until)),
    until,
    light: flying ? 1 : light,
    rime,
  });

  // Columns: a steered path through the column band (−4 to −10 °C) grows a
  // column, a needle or a capped column, which the 2D lattice cannot: such a
  // flake is shown as the crystal src/column.ts models, ray-marched on its own
  // canvas laid over the lattice's (which keeps growing underneath and gives the
  // column its plates: a capped column's caps, a column's end faces). The
  // gestures stay the lattice canvas's: the column follows its zoom and pan.
  const columnCanvas = document.createElement('canvas');
  columnCanvas.id = 'column-view';
  canvas.after(columnCanvas);
  let columns: ColumnView | null | undefined; // undefined: not made yet; null: no WebGL2 here
  type ColumnFlake = { key: string; seed: number; legs: Leg[]; final: Crystal; size: number };
  let colFlake: ColumnFlake | null = null;
  let colSet = ''; // the key the view was last given
  let colSeed = NaN; // the seed it was framed for (a live path's turns keep the turn)
  let colRead = { lineage: -1, grown: -1, at: -Infinity }; // the lattice it holds
  let colReading: Promise<void> | null = null;
  let colShown = false;
  let mapDetail = false; // the morphology map has a cell open full size
  let colHidAt = -Infinity;
  let colDrawn = -Infinity;
  /** The legs' share grown by a radius (cells): buckets are even in radius, a landing's path is its first `size`. */
  const columnProgress = (r: number) => Math.min(1, Math.max(0, (r / Math.max(1, stopRadius)) * (BUCKETS / (colFlake?.size ?? BUCKETS))));
  /** The column the current flake is (or is growing into), or null where it is a plate. */
  const columnNow = (): ColumnFlake | null => {
    if (flying || (prototype && !mapDetail)) return null; // the map's open cell shows its column too
    // Music's flakes stay plates: its path advances only as the lattice widens,
    // which column weather all but stops, so a column there was a brief jump to
    // the 3D view and back.
    if (music) return null;
    // A random flake is a column where its weather grows one, as a steered one is:
    // its stages are the legs, each as long as the share of the radius it grew.
    const key = steer ? `${recipe.seed}|${encodePath(steer.codes)}|${steer.size ?? ''}` : `${recipe.seed}|random`;
    if (colFlake?.key !== key) {
      const legs = steer
        ? legsFromCodes(steer.codes, steer.size)
        : recipe.path.map((w, i) => ({ ...w, len: (recipe.stages[i].until - (recipe.stages[i - 1]?.until ?? 0)) * BUCKETS }));
      colFlake = { key, seed: recipe.seed, legs, final: growColumn(legs), size: steer ? legs.length : BUCKETS };
    }
    // A path that ends as a column is drawn as one from its first moment, a
    // plate that thickens into it included (seen from above while it is one),
    // so the lattice's plate never turns into a block mid-growth; one whose
    // column later spreads into a plate stays the lattice's plate. A live
    // path's end is its last point held (its legs are grown so), so steering
    // into column weather changes over at once, while the crystal is still the
    // plate it was, and steering back out changes back. Only its first 5%
    // stays the lattice's, when the seed crystal is as tall as it is wide.
    if (!columnar(colFlake.final)) return null;
    if (!steer?.live) return colFlake;
    return columnProgress(until ? untilR : engine.latestStats.radius) >= SETTLED ? colFlake : null;
  };
  /** The renderer, made on first use (null without WebGL2). */
  const columnRenderer = (): ColumnView | null => {
    if (columns === undefined) {
      columns = ColumnView.create(columnCanvas);
      if (columns) columns.cellsAt = (p) => p * ((colFlake?.size ?? BUCKETS) / BUCKETS) * stopRadius;
    }
    return columns;
  };
  /** The renderer, given the flake (null without WebGL2). */
  const columnFor = (c: ColumnFlake): ColumnView | null => {
    if (!columnRenderer() || !columns) return null;
    if (colSet !== c.key) {
      columns.setLegs(c.legs, c.seed, c.seed !== colSeed);
      colSet = c.key;
      colSeed = c.seed;
    }
    if (colRead.lineage !== lineage) {
      columns.setLattice(null, 0);
      colRead = { lineage, grown: -1, at: -Infinity };
    }
    return columns;
  };
  /** Reads the lattice for the column's plates (a whole-lattice readback). */
  const readColumnLattice = (cv: ColumnView) => {
    if (colReading) return colReading;
    const of = lineage;
    const grown = engine.latestStats.grown;
    const n = engine.n;
    colReading = engine
      .readState()
      .then((st) => {
        if (of !== lineage) return;
        cv.setLattice(st, n);
        colRead = { lineage: of, grown, at: performance.now() };
      })
      .catch((err) => console.warn('Columns: no lattice', err))
      .finally(() => (colReading = null));
    return colReading;
  };
  const latticeStale = (cv: ColumnView) =>
    cv.usesLattice && (colRead.lineage !== lineage || colRead.grown !== engine.latestStats.grown);
  /** One picture of the column, from the lattice view's parameters; r: the radius shown (cells). */
  const columnFrame = (v: ViewParams, r = v.until ? untilR : engine.latestStats.radius): ColumnFrame => ({
    progress: columnProgress(r),
    step: v.until || Infinity,
    hue: v.hue,
    seed: v.seed,
    bokeh: v.look.bokeh,
    light: v.light ?? 0,
    time: v.time,
    fade: v.fade,
    centre: v.centre,
    zoom: v.viewRadius / (framedRadius() * 1.08),
  });
  /** Each frame: show the column (or the plate), draw it, and keep its plates read. */
  const syncColumn = (now: number, v: ViewParams) => {
    const c = columnNow();
    const cv = c && columnFor(c);
    const on = !!cv;
    if (on !== colShown) {
      colShown = on;
      document.body.classList.toggle('as-column', on);
      if (!on) colHidAt = now;
    }
    if (!columns || (!on && now - colHidAt > 800)) return; // drawn on through its fade out
    // The lattice under it keeps the GPU: while it grows, the column is drawn
    // smaller and less often, and its plates read only once it has some.
    const growing = !engine.latestStats.done && !until;
    if (growing && now - colDrawn < 45) return;
    colDrawn = now;
    const f = columnFrame(v);
    if (cv && latticeStale(cv) && (!growing || (now - colRead.at > 1000 && cv.platesAt(f.progress)))) void readColumnLattice(cv);
    columns.draw(f, now, growing ? 4e5 : 1.2e6);
  };
  /** The current flake as a PNG: the column where it is one, else the lattice's picture. */
  const picture = async (v: ViewParams, longSide = 4096): Promise<Blob> => {
    const c = columnNow();
    const cv = c && columnFor(c);
    if (!cv) return engine.exportPNG(v, longSide);
    if (latticeStale(cv)) await readColumnLattice(cv);
    const { width, height } = exportSize(canvas.width / Math.max(1, canvas.height), longSide, cv.maxSize);
    return pixelsToPNG(cv.pixels(columnFrame(v), width, height), width, height);
  };
  /** The column for a video: at(): the radius shown and the turn, for the frame being made. */
  const columnOffscreen = (cv: ColumnView, longSide: number, align: number, at: () => { r: number; yaw: number }): OffscreenRenderer => {
    const { width, height } = exportSize(canvas.width / Math.max(1, canvas.height), longSide, cv.maxSize, align);
    return {
      width,
      height,
      render: async (v) => {
        const { r, yaw } = at();
        return cv.pixels({ ...columnFrame(v, r), yaw }, width, height);
      },
      dispose: () => {},
    };
  };
  /** A column's field-guide name (a live one's as grown so far), or null where the flake is a plate. */
  const columnName = () => {
    const c = columnNow();
    if (!c) return null;
    return describeColumn(steer?.live ? growColumn(c.legs, columnProgress(until ? untilR : engine.latestStats.radius)) : c.final, c.legs);
  };

  // Save and Share: the same menu of the still (PNG), a video of the growth at a
  // chosen length and the card's message; Save keeps it, Share sends it with the link.
  type Via = 'save' | 'share';
  const saveBtn = document.querySelector<HTMLButtonElement>('#save')!;
  const shareBtn = document.querySelector<HTMLButtonElement>('#share')!;
  const exportName = (ext: string) => `snowflake-${flakeId().replace('/', '-')}${ext}`;
  const exportFailed = (err: unknown) => {
    if (native && mobile) toast((err as Error).message);
    else fail(`Export failed: ${err}`);
  };
  /** Saving or sharing holds Auto: the flake stays while it is being made and the dialog is up. */
  const held =
    <A extends unknown[], R>(f: (...a: A) => Promise<R>) =>
    async (...a: A): Promise<R> => {
      holdAuto('export', 1);
      try {
        return await f(...a);
      } finally {
        holdAuto('export', -1);
      }
    };
  const saveImage = held(async () => {
    if (exporting) return;
    saveBtn.disabled = true;
    try {
      const blob = await stampPNG(await picture({ ...view(), fade: 1 }));
      const done = await saveFile(blob, exportName('.png'));
      if (done) toast(done);
    } catch (err) {
      exportFailed(err);
    } finally {
      saveBtn.disabled = false;
    }
  });

  // Video: the whole loop stops while frames are drawn off screen (the GPU and the
  // lattice are shared); a flake still growing is recorded once it has finished.
  const VIDEO_KEY = 'snowflakes.video';
  let videoSeconds: number = VIDEO_DURATIONS[1];
  try {
    const saved = Number(localStorage.getItem(VIDEO_KEY));
    if ((VIDEO_DURATIONS as readonly number[]).includes(saved)) videoSeconds = saved;
  } catch {
    // Private mode: the default length.
  }
  let exporting = false;
  let videoJob: AbortController | null = null;
  let videoVia: Via = 'save'; // the button the video being made belongs to
  // A video whose save or share needs a fresh tap (a share sheet after a long export).
  type Ready = { blob: Blob; name: string; note?: string; via: Via };
  let readyVideo: Ready | null = null;
  const syncSave = (progress?: string) => {
    const busy = videoJob ? videoVia : null;
    saveBtn.textContent = (busy === 'save' && progress) || (readyVideo?.via === 'save' ? 'Save: video ready' : 'Save');
    shareBtn.textContent = (busy === 'share' && progress) || (readyVideo?.via === 'share' ? 'Share: video ready' : 'Share');
    saveBtn.title = busy
      ? 'Making the growth video: open to stop'
      : 'Save a high-resolution PNG (S) or a video of the growth (V)';
    shareBtn.title = busy
      ? 'Making the growth video: open to stop'
      : 'Send a link to this flake, with its picture or a video of its growth';
  };
  syncSave();
  // A video takes a while and the app stands still meanwhile, so a card in the
  // middle of the screen says what is happening, how far it is, and can stop it.
  const exportBox = document.createElement('div');
  exportBox.id = 'export-status';
  exportBox.hidden = true;
  exportBox.setAttribute('role', 'status');
  const exportTitle = document.createElement('strong');
  const exportBar = document.createElement('div');
  exportBar.className = 'bar';
  const exportFill = document.createElement('i');
  exportBar.append(exportFill);
  const exportDetail = document.createElement('small');
  const exportStop = document.createElement('button');
  exportStop.type = 'button';
  exportStop.textContent = 'Stop';
  exportStop.onclick = () => videoJob?.abort();
  exportBox.append(exportTitle, exportBar, exportDetail, exportStop);
  exportBox.addEventListener('click', (e) => e.stopPropagation());
  exportBox.addEventListener('pointerdown', (e) => e.stopPropagation());
  document.body.append(exportBox);
  /** Show the card: `f` is the progress (0–1), or undefined while there is none to show. */
  const showExport = (title: string, detail: string, f?: number, stoppable = true) => {
    exportBox.hidden = false;
    exportTitle.textContent = title;
    exportDetail.textContent = detail;
    exportBar.classList.toggle('waiting', f === undefined);
    exportFill.style.width = `${Math.round((f ?? 0) * 100)}%`;
    exportStop.hidden = !stoppable;
  };
  const hideExport = () => {
    exportBox.hidden = true;
  };
  const keepVideo = held(async (video: Ready) => {
    const { blob, name, note, via } = video;
    try {
      const done = via === 'save' ? await saveFile(blob, name) : await shareExport(blob, name);
      readyVideo = null;
      if (done && note) toast(`${done} · ${note}`, 4000);
      else if (done || note) toast((done || note)!, note ? 4000 : undefined);
    } catch (err) {
      // Share sheets need a recent tap, and the export took a while: ask for one.
      if ((err as DOMException).name === 'NotAllowedError') {
        readyVideo = video;
        toast(via === 'save' ? 'Video ready: tap Save to keep it' : 'Video ready: tap Share to send it');
      } else exportFailed(err);
    }
    syncSave();
  });
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const saveVideo = held(async (seconds: number, via: Via = 'save') => {
    if (videoJob || exporting) return;
    if (!videoSupported()) {
      toast('This browser cannot record video (needs WebCodecs)');
      return;
    }
    videoSeconds = seconds;
    try {
      localStorage.setItem(VIDEO_KEY, String(seconds));
    } catch {
      // Private mode.
    }
    const job = (videoJob = new AbortController());
    videoVia = via;
    readyVideo = null;
    // Browsers without AudioEncoder record the sound instead, which needs audio
    // started by this tap (iOS): made now, before any await.
    const capture = prepareSoundCapture();
    const of = lineage;
    const name = exportName('.mp4');
    syncSave();
    try {
      // Wait for this flake to finish; a new flake (or a branch) cancels.
      while (!engine.latestStats.done || phase === 'fadeIn') {
        syncSave('Video: waiting…');
        showExport('Waiting for the flake to grow', 'The video starts once it has finished');
        await sleep(100);
        if (job.signal.aborted || of !== lineage || phase === 'fadeOut') throw new DOMException('cancelled', 'AbortError');
      }
      exporting = true;
      syncSave('Video 0%');
      const about = `${seconds} s · ${via === 'save' ? 'saved when ready' : 'the share sheet opens when ready'}`;
      showExport('Exporting the video', about, 0);
      await new Promise((r) => requestAnimationFrame(r)); // let the label show
      const stats = engine.latestStats;
      const finalR = Math.max(2, stats.radius);
      const state = await engine.readState();
      const first = reachFrom(state, finalR);
      const colFlake = columnNow();
      const col = colFlake && columnFor(colFlake);
      if (col?.usesLattice) col.setLattice(state, engine.n);
      const base = { ...view(), until: 0, fade: 1 };
      const allRings = stats.rings.filter((s) => s > 0);
      const t0 = time;
      // Radius grows evenly, then the finished flake holds for a moment.
      const hold = Math.min(1.5, seconds * 0.15);
      const stepAt = (r: number) => {
        const r0 = Math.min(finalR, Math.floor(r));
        const s0 = first[r0];
        const s1 = first[Math.min(finalR, r0 + 1)];
        return Number.isFinite(s1) ? s0 + (s1 - s0) * (r - r0) : s0;
      };
      // The flake's piece, played along: the radius shown at each moment of the video.
      const shownR = (t: number) => 1 + Math.min(1, t / (seconds - hold)) * (finalR - 1);
      const audio = await sound
        .render(
          seconds,
          (t) => ({ f: shownR(t) / stopRadius, done: t >= seconds - hold }),
          steer ? steerRings(steer.codes) : recipe.look.ringsAt,
          weatherAt,
        )
        .catch(() => null); // a silent video rather than none
      // A column turns as it grows.
      let frameR = finalR;
      const yaw0 = col?.yaw ?? 0;
      const offscreen = col
        ? columnOffscreen(col, VIDEO_LONG_SIDE, 16, () => ({ r: frameR, yaw: yaw0 + frameT * 0.25 }))
        : engine.offscreen(VIDEO_LONG_SIDE, 16);
      // The message (if any) fades in over the first second and stays.
      const stamp = await messageLayer(offscreen.width, offscreen.height);
      let frameT = 0;
      const renderer = stamp
        ? {
            ...offscreen,
            render: async (v: Parameters<typeof offscreen.render>[0]) => {
              const pixels = await offscreen.render(v);
              stamp(pixels, Math.min(1, Math.max(0, frameT - 0.3)));
              return pixels;
            },
          }
        : offscreen;
      try {
        const { blob, sound: withSound } = await encodeVideo({
          renderer,
          seconds,
          signal: job.signal,
          audio,
          capture,
          onProgress: (f) => {
            syncSave(`Video ${Math.floor(f * 100)}%`);
            showExport(`Exporting the video · ${Math.floor(f * 100)}%`, about, f);
          },
          frameView: (i, count) => {
            const t = (i / (count - 1)) * seconds;
            frameT = t;
            const g = Math.min(1, t / (seconds - hold));
            frameR = 1 + g * (finalR - 1);
            const fview = { ...base, time: (t0 + t) % 10 };
            if (g >= 1) return { ...fview, rings: allRings };
            const step = stepAt(1 + g * (finalR - 1));
            const until = Number.isFinite(step) ? Math.max(1, step) : 0;
            return { ...fview, until, rings: until ? allRings.filter((s) => s <= until) : allRings };
          },
        });
        exporting = false;
        showExport(via === 'save' ? 'Saving the video…' : 'Opening the share sheet…', '', 1, false);
        await keepVideo({ blob, name, via, note: withSound ? undefined : 'no sound: this browser cannot encode audio' });
      } finally {
        offscreen.dispose();
      }
    } catch (err) {
      if ((err as DOMException).name === 'AbortError') toast('Video stopped');
      else exportFailed(err);
    } finally {
      exporting = false;
      videoJob = null;
      hideExport();
      capture?.close().catch(() => {});
      phaseStart = performance.now(); // Auto shows the flake its full hold again
      syncSave();
    }
  });
  const openMenu: Partial<Record<Via, () => void>> = {};
  const exportMenu =
    (via: Via) =>
    (): MenuItem[] => {
      const btn = via === 'save' ? saveBtn : shareBtn;
      if (videoJob) return [{ label: 'Stop the video', select: () => videoJob?.abort() }];
      const ready = readyVideo?.via === via ? readyVideo : null;
      return [
        ...(ready ? [{ label: via === 'save' ? 'Keep the video' : 'Send the video', hint: 'ready', select: () => void keepVideo(ready) }] : []),
        ...(via === 'save'
          ? [{ label: 'Image', hint: 'PNG', key: 'S', title: 'High-resolution still, 4096 px on the long side', select: () => void saveImage() }]
          : [
              {
                label: 'Image',
                hint: 'and link',
                title: `The picture, with a link that regrows this exact flake in this light${getMessage() ? ' and shows your message under it' : ''}`,
                select: () => void sharePicture(true),
              },
              {
                label: 'Link only',
                hint: getMessage() ? 'with message' : undefined,
                title: `A link that regrows this exact flake in this light${getMessage() ? ', your message written under it' : ''}`,
                select: () => void sharePicture(false),
              },
            ]),
        { heading: videoSupported() ? `Video of the growth (MP4${via === 'share' ? ', with the link' : ''})` : 'Video: not supported in this browser' },
        ...VIDEO_DURATIONS.map((d) => ({
          label: `${d} seconds`,
          key: via === 'save' && d === videoSeconds ? 'V' : undefined,
          title: `${VIDEO_LONG_SIDE} px, ${d} s: the flake grows from a seed crystal, then holds`,
          disabled: !videoSupported(),
          select: () => void saveVideo(d, via),
        })),
        { heading: 'Card' },
        {
          label: getMessage() ? `“${messageLabel()}”` : 'Add a message…',
          hint: getMessage() ? 'edit' : undefined,
          title: 'A greeting written under the flake on saved and shared pictures and videos, and under it when a shared link is opened',
          // Done brings the menu back: the message is a step on the way to the picture.
          select: () => editMessage(btn, syncSave, () => openMenu[via]?.()),
        },
      ];
    };
  openMenu.save = dropdown(saveBtn, exportMenu('save'));
  openMenu.share = dropdown(shareBtn, exportMenu('share'));
  const watchMenus = () =>
    holdAuto(
      'menu',
      0,
      saveBtn.getAttribute('aria-expanded') === 'true' ||
        shareBtn.getAttribute('aria-expanded') === 'true' ||
        !!document.querySelector('.message-card'),
    );
  new MutationObserver(watchMenus).observe(document.body, { childList: true });
  for (const b of [saveBtn, shareBtn]) new MutationObserver(watchMenus).observe(b, { attributeFilter: ['aria-expanded'] });
  window.addEventListener('keydown', (e) => {
    if ((mapMode && !document.body.classList.contains('map-open')) || globeMode) return; // the map and the globe save their own pictures
    if (musicMode) return; // the Music tab has no Save: a picture or video would leave the music out
    if (e.target instanceof HTMLInputElement || e.metaKey || e.ctrlKey) return;
    if (e.key === 's') void saveImage();
    else if (e.key === 'v') {
      if (videoJob) videoJob.abort();
      else void saveVideo(videoSeconds);
    }
  });

  const toastEl = document.querySelector<HTMLDivElement>('#toast')!;
  let toastTimer = 0;
  const toast = (msg: string, ms = 1800) => {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toastEl.classList.remove('show'), ms);
  };

  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Webviews and insecure origins may refuse the async clipboard.
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      if (!ok) throw new Error('copy failed');
    }
  };

  // Share the link (it regrows this exact flake); where the platform accepts files,
  // the picture (or the video) goes with it.
  /** A share link with the light shown and this device's message (not the ones a link brought). */
  const withLinkExtras = (url: string) => {
    const at = url.indexOf('#');
    if (at < 0) return url;
    return `${url.slice(0, at)}#${flakeRef()}&l=${LIGHTS[light].key}${messageParam()}`;
  };
  const shareInfo = () => {
    flushHash();
    // The link carries this device's message (not one a link brought: that was someone else's).
    const url = withLinkExtras(
      PUBLIC_URL || native || mapMode ? shareLink(flakeRef()) : location.href,
    );
    // No text beside the link: its preview shows the flake, the sender adds their own
    // words, and a message stays a surprise until the card writes it in.
    return { url, title: `Snowflake ${flakeId()}` };
  };
  /** What a share sheet gets as text: the link, or the seed where there is none. */
  const linkOrSeed = (url: string) => url || `#${flakeId()}`;
  /**
   * The Android app's share returns as soon as the sheet is up: wait until the page
   * is shown and focused again (the sheet closed), so Auto keeps the flake meanwhile.
   * If it never went away (no sheet came up), go on after a moment.
   */
  const sheetClosed = () =>
    new Promise<void>((done) => {
      let away = !document.hasFocus();
      const blur = () => (away = true);
      const back = () => {
        // Android's sheet hides the page rather than taking the focus.
        if (document.hidden) away = true;
        if (!away || !document.hasFocus() || document.hidden) return;
        removeEventListener('blur', blur);
        removeEventListener('focus', back);
        document.removeEventListener('visibilitychange', back);
        done();
      };
      addEventListener('blur', blur);
      addEventListener('focus', back);
      document.addEventListener('visibilitychange', back);
      setTimeout(() => {
        if (!away) {
          away = true;
          back();
        }
      }, 1500);
    });
  /** Send an export with the link; where files can't be shared, keep it and copy the link. */
  const shareExport = async (blob: Blob, name: string): Promise<string | null> => {
    const { url, title } = shareInfo();
    if (nativeShare) {
      await nativeShare(title, linkOrSeed(url), { blob, name });
      await sheetClosed();
      return null;
    }
    const file = new File([blob], name, { type: blob.type || (name.endsWith('.mp4') ? 'video/mp4' : 'image/png') });
    const data: ShareData = url ? { title, url, files: [file] } : { title, text: linkOrSeed(''), files: [file] };
    if (navigator.share && navigator.canShare?.(data)) {
      try {
        await navigator.share(data);
      } catch (err) {
        if ((err as DOMException).name !== 'AbortError') throw err;
      }
      return null;
    }
    const saved = await saveFile(blob, name);
    try {
      await copyText(url || `#${flakeId()}`);
      return `${saved || 'Saved'} · link copied (this browser cannot share files)`;
    } catch {
      return saved;
    }
  };
  const sharePicture = held(async (withPicture: boolean) => {
    const { url, title } = shareInfo();
    shareBtn.disabled = true;
    try {
      if (nativeShare && !withPicture) {
        await nativeShare(title, linkOrSeed(url));
        await sheetClosed();
      } else if (nativeShare) {
        const blob = await stampPNG(await picture({ ...view(), fade: 1 }, 2048));
        await nativeShare(title, linkOrSeed(url), {
          blob,
          name: `snowflake-${flakeId().replace('/', '-')}.png`,
        });
        await sheetClosed();
      } else if (withPicture) {
        const blob = await stampPNG(await picture({ ...view(), fade: 1 }, 2048));
        try {
          const done = await shareExport(blob, `snowflake-${flakeId().replace('/', '-')}.png`);
          if (done) toast(done, 4000);
        } catch (err) {
          // The PNG render can outlast the click's user activation: send the link alone.
          if ((err as DOMException).name === 'NotAllowedError' && navigator.share)
            await navigator.share(url ? { title, url } : { title, text: linkOrSeed('') });
          else throw err;
        }
      } else if (navigator.share) {
        try {
          await navigator.share(url ? { title, url } : { title, text: linkOrSeed('') });
        } catch (err) {
          if ((err as DOMException).name !== 'AbortError') throw err;
        }
      } else {
        await copyText(url || `#${flakeId()}`);
        toast(url ? 'Link copied' : 'Seed copied');
      }
    } catch {
      toast(native ? 'Sharing is not available here' : 'Copy the link from the address bar');
    } finally {
      shareBtn.disabled = false;
    }
  });

  const describeFlake = () => {
    if (!steer) {
      // A random column is named as one, its caps by the lattice's last regime.
      const col = columnName();
      if (col) return col.startsWith('Capped') ? `${col} · ${regimeLabel(recipe.regimes.at(-1)!)} caps` : col;
      return recipe.regimes.map((_, i) => describeStage(recipe, i)).join(' → ');
    }
    const how = `${music && steer.live ? 'Music' : 'Steered'}${steer.live ? ' (live)' : ''}`;
    const regimes = summary(steer.codes).map((r) => regimeLabel(r.regime));
    // A column is named as one (the lattice's names are for plates): a capped one with its caps.
    const name = columnName();
    if (name) return `${how}: ${name}${name.startsWith('Capped') ? ` · ${regimes.at(-1)} caps` : ''}`;
    return `${how}: ${regimes.join(' → ')}`;
  };
  // The info line leaves out a steered flake's path (the line above it names the weather).
  const shortId = () => flakeId().replace(/~[\w-]+/, '');

  // The ID on the info line copies the flake's link (which regrows it).
  infoId.onclick = async (e) => {
    e.stopPropagation();
    const url = shareLink(flakeRef());
    try {
      await copyText(url || `#${flakeRef()}`);
      toast(url ? 'Link copied' : 'Flake ID copied');
    } catch {
      toast(native ? 'Copying is not available here' : 'Copy the link from the address bar');
    }
  };

  // The journal: pinned flakes with names, and their specimen cards (src/journal.ts).
  // The whole flake, whatever the growth bar shows.
  const fullView = (): ViewParams => ({ ...view(), fade: 1, until: 0, rings: engine.latestStats.rings.filter((s) => s > 0) });
  // The grown flake, cropped square, side px wide.
  const squarePicture = async (side: number) => {
    const aspect = canvas.width / Math.max(1, canvas.height);
    const long = Math.min(4096, Math.ceil(side * Math.max(aspect, 1 / aspect)));
    const bmp = await createImageBitmap(await picture(fullView(), long));
    const s = Math.min(bmp.width, bmp.height);
    const sq = await createImageBitmap(bmp, (bmp.width - s) >> 1, (bmp.height - s) >> 1, s, s, {
      resizeWidth: side,
      resizeHeight: side,
      resizeQuality: 'high',
    });
    bmp.close();
    return sq;
  };
  const shareLink = (id: string) =>
    PUBLIC_URL ? `${PUBLIC_URL.replace(/\/?$/, '/')}#${id}` : native ? '' : `${location.origin}${location.pathname}#${id}`;
  // The pinnable flake: shown, grown and no longer being steered.
  const currentFlake = () =>
    !parked && (phase === 'growing' || phase === 'holding') && engine.latestStats.done && !steer?.live ? flakeRef() : null;
  const journal = new Journal({
    current: currentFlake,
    grow(id) {
      if (skyMode || mapMode || fallMode || musicMode) {
        location.href = `${location.pathname}#${id}`; // the demo regrows it; the sky panel or the map would not match
        return;
      }
      const f = parseHash(id);
      if (!f || id === currentFlake()) return;
      if (steering) setSteering(false);
      stopAuto();
      history.pushState({ i: historyIndex() + 1 }, '', `${location.pathname}${location.search}#${id}`);
      syncBack();
      pending = f;
      next();
    },
    photo: (side) => squarePicture(side),
    link: shareLink,
    async save(blob, name) {
      const done = await saveFile(blob, name);
      if (done) toast(done);
    },
    // Only where the card can go to a share sheet as a file, and Save does something
    // else (in the iOS app Save is that share sheet already).
    share: nativeShare
      ? (blob, name, title, text) => nativeShare!(title, text, { blob, name })
      : !native && navigator.canShare?.({ files: [new File([], 'x.png', { type: 'image/png' })] })
        ? async (blob, name, title, text) => {
            try {
              await navigator.share({ title, text, files: [new File([blob], name, { type: 'image/png' })] });
            } catch (err) {
              if ((err as DOMException).name !== 'AbortError') throw err;
            }
          }
        : null,
    toast,
  });
  const pinBtn = document.querySelector<HTMLButtonElement>('#pin')!;
  const journalBtn = document.querySelector<HTMLButtonElement>('#journal-btn')!;
  const pin = () => {
    // The sky prototype keeps its place and day in the address.
    const q = new URLSearchParams(location.search);
    const place = (skyMode && q.get('place')) || '';
    const day = place ? (q.get('day') ?? new Date().toISOString().slice(0, 10)) : '';
    const dayText = day && new Date(`${day}T12:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
    const rim = steer ? summary(steer.codes).at(-1)?.regime : recipe.regimes.at(-1);
    void journal.pin(
      place ? `Sky over ${place}, ${dayText}` : fallMode ? 'The Fall' : steer ? 'Steered' : 'Random',
      describeFlake(),
      place ? `${place}, ${dayText}` : (columnName() ?? (rim ? regimeLabel(rim) : 'Snowflake')),
    );
  };
  pinBtn.onclick = (e) => {
    e.stopPropagation();
    pin();
  };
  journalBtn.onclick = (e) => {
    e.stopPropagation();
    journal.toggle();
  };
  const syncJournal = () => {
    const cur = currentFlake();
    const pinned = cur !== null && journal.has(cur);
    pinBtn.disabled = cur === null;
    pinBtn.setAttribute('aria-pressed', String(pinned));
    pinBtn.setAttribute('aria-label', pinned ? 'In your album' : 'Add to album');
    pinBtn.title = cur === null ? 'Add it to your album once it has grown (P)' : pinned ? 'In your album: open it there (P)' : 'Add this flake to your album (P)';
    journalBtn.setAttribute('aria-pressed', String(journal.open));
    journal.sync();
  };
  window.addEventListener('keydown', (e) => {
    if (puzzleMode || musicMode || e.target instanceof HTMLInputElement || e.metaKey || e.ctrlKey) return;
    if ((mapMode && !document.body.classList.contains('map-open')) || globeMode) return; // nothing to pin on the map or the globe itself
    if (e.key === 'p') pin();
    else if (e.key === 'a' || e.key === 'j') journal.toggle();
    else if (e.key === 'Escape' && journal.open) journal.close();
  });

  // Debug hook: fast-forward growth independent of the display refresh.
  (window as unknown as { snow: unknown }).snow = {
    engine,
    /** snow.state() in the console: why the flake might not be moving. */
    state() {
      const now = performance.now();
      const st = engine.latestStats;
      return {
        backend: engine.name,
        phase,
        paused,
        hold,
        exporting,
        yielding: yielding(now),
        inFlight,
        sinceFrameDoneMs: Math.round(now - lastDone),
        sinceDrawMs: Math.round(now - lastDraw),
        stepsPerFrame,
        fps: Math.round(fps * 10) / 10,
        stats: { radius: st.radius, grown: st.grown, done: st.done },
        statsRead: (engine as { statsHealth?: unknown }).statsHealth,
        until,
        music: music ? { sounding: mf.sounding, energy: Math.round(mf.energy * 100) / 100, pulseStep, codes: steer?.codes.length, live: steer?.live } : null,
      };
    },
    /** Move the Steer handle (as dragging on the pad would). */
    steerTo(t: number, s: number) {
      hud.onSteer?.({ t, s });
    },
    exportPNG: (longSide?: number) => picture({ ...view(), fade: 1 }, longSide),
    async fastForward(ms: number, chunk = 300) {
      const t0 = performance.now();
      while (performance.now() - t0 < ms && !engine.latestStats.done) {
        await engine.frame(chunk, view());
        await new Promise((r) => setTimeout(r, 0));
      }
      await engine.frame(0, view());
      await new Promise((r) => setTimeout(r, 50));
      await engine.frame(0, view());
      return engine.latestStats;
    },
    // Calibration for detail.ts: grow flakes at the reference size, counting model
    // steps and cells simulated (window area summed per step).
    async profile(seeds = 5, chunk = 256) {
      paused = true;
      const runs: { seed: string; steps: number; cellSteps: number; s: number }[] = [];
      try {
        for (let i = 0; i < seeds; i++) {
          start(randomSeed(), false, REFERENCE_N);
          const t0 = performance.now();
          let cellSteps = 0;
          let last = 0;
          while (!engine.latestStats.done) {
            const r = engine.latestStats.radius;
            await engine.frame(chunk, view());
            cellSteps += windowArea(engine.n, engine.maxRadius, r) * (engine.step - last);
            last = engine.step;
          }
          const steps = engine.latestStats.doneStep;
          runs.push({ seed: seedToString(recipe.seed), steps, cellSteps, s: (performance.now() - t0) / 1000 });
        }
      } finally {
        paused = false;
      }
      const median = (k: 'steps' | 'cellSteps') => runs.map((r) => r[k]).sort((a, b) => a - b)[runs.length >> 1];
      return { runs, steps: median('steps'), cellSteps: median('cellSteps') };
    },
  };

  if (puzzleMode) {
    // The info line and the diagram name the weather: out of the page, not just hidden.
    document.querySelector('#left')?.remove();
    document.querySelector('#info')?.remove();
    const num = Number(query.get('puzzle'));
    void initPuzzle(
      {
        async growHidden(seed, codes) {
          paused = true;
          try {
            start(seed, false, newFlakeN(), codes);
            while (!engine.latestStats.done) await engine.frame(512, { ...view(), fade: 0 });
            return await engine.exportPNG({ ...view(), fade: 1 }, 1024);
          } finally {
            phase = 'holding';
            phaseStart = performance.now();
            paused = false;
          }
        },
        grow: (seed, codes) =>
          new Promise<void>((resolve) => {
            onGrown = resolve;
            pending = { seed, n: newFlakeN(), path: codes };
            next();
          }),
        snapshot: (longSide) => engine.exportPNG({ ...view(), fade: 1 }, longSide),
      },
      query.get('puzzle') !== '' && Number.isInteger(num) && num >= 0 ? num : todaysPuzzle(),
    );
  } else if (skyMode) {
    void initSky(
      {
        show(seed, codes) {
          parked = false;
          pending = { seed, n: newFlakeN(), path: codes };
          if (!paused) return next(); // a parked sky is already faded out: the next frame starts it
          start(seed, false, pending.n, codes);
          pending = null;
          paused = false;
          phase = 'fadeIn';
          phaseStart = performance.now();
        },
        clear() {
          if (paused) return; // nothing shown yet
          pending = null;
          parked = true;
          next();
        },
      },
      query,
    );
  } else if (mapMode) {
    const MAP_COLUMN_PITCH = 0.55;
    const mapHost: Parameters<typeof initMap>[0] = {
        backend: engine.name,
        async growTile(seed, code, n, px) {
          paused = true;
          start(seed, false, n, Array(BUCKETS).fill(code));
          // A column cell: the crystal alone, ray-marched (the lattice would grow a compact plate).
          const cv = constantColumn(code) && columnRenderer();
          if (cv) {
            cv.setLegs(legsFromCodes([code]), seed);
            cv.setLattice(null, 0);
            cv.pitch = MAP_COLUMN_PITCH; // tipped towards the viewer, so its hexagonal end shows beside the plates
            colSet = '';
            const v = fullView();
            const f: ColumnFrame = { progress: 1, hue: v.hue, seed: v.seed, bokeh: 0, light: v.light ?? 0, time: 0, fade: 1, zoom: 0.8 };
            const sq = await createImageBitmap(new ImageData(cv.pixels(f, px, px), px, px));
            colRead = { lineage: -1, grown: -1, at: -Infinity };
            return sq;
          }
          while (!engine.latestStats.done) await engine.frame(1024, { ...view(), fade: 0 });
          // Sharp and plain: no tilted focus or bokeh, so neighbouring cells compare.
          const look = { ...recipe.look, dof: 0, bokeh: 0 };
          const aspect = canvas.width / Math.max(1, canvas.height);
          const long = Math.ceil(px * Math.max(aspect, 1 / aspect));
          const bmp = await createImageBitmap(await engine.exportPNG({ ...fullView(), look }, long));
          const s = Math.min(bmp.width, bmp.height);
          const sq = await createImageBitmap(bmp, (bmp.width - s) >> 1, (bmp.height - s) >> 1, s, s, {
            resizeWidth: px,
            resizeHeight: px,
            resizeQuality: 'high',
          });
          bmp.close();
          return sq;
        },
        open(seed, code) {
          mapDetail = true;
          start(seed, false, newFlakeN(), Array(BUCKETS).fill(code));
          paused = false;
          phase = 'fadeIn';
          phaseStart = performance.now();
        },
        close() {
          mapDetail = false;
          paused = true;
          setUntil(0);
        },
        link: () => `${location.pathname}#${flakeId()}`,
        async save(blob, name) {
          const done = await saveFile(blob, name);
          if (done) toast(done);
        },
      };
    if (query.has('pregen') && import.meta.env.DEV) {
      // The build's pictures (scripts/pregen.mjs): map tiles, then the puzzle's regions.
      const { runPregen } = await import('./pregen');
      void runPregen({
        growTile: mapHost.growTile,
        async growHidden(seed, codes) {
          // As the puzzle grows them: its lattice and its framing.
          paused = true;
          start(seed, false, queryN ?? 384, codes);
          while (!engine.latestStats.done) await engine.frame(512, { ...view(), fade: 0 });
          return await engine.exportPNG({ ...view(), fade: 1 }, 1024);
        },
      });
    } else initMap(mapHost, query);
  } else if (globeMode) {
    initGlobe(
      {
        backend: engine.name,
        async grow(seed, n, px) {
          paused = true;
          start(seed, false, n);
          while (!engine.latestStats.done) await engine.frame(1024, { ...view(), fade: 0 });
          // Dark field, sharp: bright ice on black becomes the flake on clear water.
          const look = { ...recipe.look, dof: 0, bokeh: 0 };
          const aspect = canvas.width / Math.max(1, canvas.height);
          const long = Math.ceil(px * Math.max(aspect, 1 / aspect));
          const bmp = await createImageBitmap(await engine.exportPNG({ ...fullView(), look, light: 1, rime: 0 }, long));
          const s = Math.min(bmp.width, bmp.height);
          const sq = await createImageBitmap(bmp, (bmp.width - s) >> 1, (bmp.height - s) >> 1, s, s, {
            resizeWidth: px,
            resizeHeight: px,
            resizeQuality: 'high',
          });
          bmp.close();
          return sq;
        },
        link: (seed, n) => `${location.pathname}#${seedToString(seed)}/${n}`,
        async save(blob, name) {
          const done = await saveFile(blob, name);
          if (done) toast(done);
        },
      },
      query,
    );
  } else if (fallMode) {
    initFall(
      {
        clear() {
          flying = false;
          paused = true;
          parked = true;
        },
        begin(seed, first) {
          flying = true;
          rime = 0;
          parked = false;
          pending = null;
          start(seed, false, newFlakeN(), [first]);
          steer!.live = true; // committed bucket by bucket as the fall gains growth
          paused = false;
          phase = 'fadeIn';
          phaseStart = performance.now();
        },
        commit(codes) {
          if (!steer?.live) return;
          steer.codes = codes.slice(0, BUCKETS);
          engine.setSteer(steerState(steer.codes), steerRingRadii(steer.codes));
        },
        rime(r) {
          rime = r;
        },
        land: (codes, r, size) =>
          new Promise<void>((resolve) => {
            flying = false;
            rime = r;
            if (!steer) return resolve();
            // Landed: the crystal is done at the size it reached, not grown on to full size.
            steer = { codes: padPath(codes), live: false, size };
            recipe = steeredRecipe(recipe.seed, steer.codes);
            engine.setSteer(steerState(steer.codes, size), steerRingRadii(steer.codes));
            hud.setSteered(steer.codes);
            history.replaceState(history.state, '', `${location.pathname}${location.search}#${flakeRef()}`);
            if (engine.latestStats.done && phase === 'holding') return resolve();
            onGrown = resolve;
          }),
        show: (seed, codes, r, size) =>
          new Promise<void>((resolve) => {
            rime = r;
            onGrown = resolve;
            parked = false;
            pending = { seed, n: newFlakeN(), path: codes, size, rime: clampRime(r) };
            if (!paused && phase !== 'fadeOut') return next();
            start(seed, false, pending.n, codes, size, pending);
            pending = null;
            paused = false;
            phase = 'fadeIn';
            phaseStart = performance.now();
          }),
        wind: (w) => sound.wind(w),
        picture: squarePicture,
        link: (seed, codes, r, size) =>
          `${location.pathname}#${seedToString(seed)}~${encodePath(codes)}${size && size < BUCKETS ? `.${size}` : ''}${r > 0 ? `&r=${clampRime(r)}` : ''}`,
      },
      query,
    );
  } else if (linked) {
    start(linked.seed, false, linked.n, linked.path, linked.size, linked);
    fullGrowth = true;
    // A shared card (a light or a message came with it) opens with the bars down, on
    // every device; once the message has faded in (or a few seconds, for a light
    // alone) a line says a tap brings the controls. A bare flake link opens as usual.
    if (sharedCard) {
      // Browsers hold a page's sound until it is tapped, so a card that grew at once
      // would play its first notes to nobody. Where the sound waits for a gesture the
      // card opens sealed on the sky, "Tap to open": that tap starts the sound, the
      // growth and the message together. Where it plays already, or is off, it opens as is.
      paused = true;
      document.body.classList.add('sealed');
      const opened = (async () => {
        if (await sound.needsGesture()) {
          const cover = document.createElement('button');
          cover.id = 'card-cover';
          cover.type = 'button';
          cover.innerHTML = '<span aria-hidden="true">❄</span>';
          cover.append(word('open'));
          cover.lang = wordLang;
          cover.setAttribute('aria-label', word('openLabel'));
          // The bars stay down: the tap is the card's (the sound's capture listeners still hear it).
          cover.addEventListener('pointerdown', (e) => e.stopPropagation());
          cover.addEventListener('keydown', (e) => e.stopPropagation());
          document.body.append(cover);
          requestAnimationFrame(() => requestAnimationFrame(() => cover.classList.add('show')));
          cover.focus({ preventScroll: true });
          await new Promise((done) => cover.addEventListener('click', done, { once: true }));
          cover.classList.remove('show');
          setTimeout(() => cover.remove(), 500);
        }
        document.body.classList.remove('sealed');
        phase = 'fadeIn';
        phaseStart = lastFrame = performance.now();
        paused = false;
      })();
      const note = document.querySelector('#linked-message');
      land(
        opened.then(() =>
          Promise.race([
            new Promise((done) => setTimeout(done, note ? 8000 : 3500)),
            ...(note ? [new Promise((done) => note.addEventListener('animationend', done, { once: true }))] : []),
          ]),
        ),
      );
    }
  } else start(randomSeed(), false);

  // One frame of the visualizer: hear, pay for the path, move the camera and the light.
  const listenFrame = (now: number, dt: number, stats: Stats) => {
    mf = musicIn.read(now);
    const growing = (phase === 'growing' || phase === 'fadeIn') && steer?.live && !hold && until === 0;
    if (mf.sounding && growing) {
      fuel = Math.min(fuel + mf.energy * dt, 3 * MUSIC_BUCKET_FUEL);
      const w = musicWeather(mf);
      const k = mf.energy * dt;
      acc = { t: acc.t + w.t * k, s: acc.s + w.s * k, w: acc.w + k };
    }
    if (mf.sounding && phase === 'holding' && !hold) heardMs += dt * 1000;
    hud.setHandle(mf.sounding ? musicWeather(mf) : null);
    drawSpectrum();
    // Paused: the camera and the light hold still where they are (the spectrum
    // above still shows what the mic hears).
    if (hold) {
      cam.kick = 0;
      pulseR = pulseStep = pulseEnv = 0;
      return;
    }

    // The pulse: back on the beat, forward again before the next one.
    if (mf.beat) {
      pulseDepth = 0.12 + 0.18 * mf.bass;
      pulseIn = true;
    }
    if (pulseIn) {
      pulseEnv += dt / PULSE_IN_S;
      if (pulseEnv >= 1) [pulseEnv, pulseIn] = [1, false];
    } else pulseEnv = pulseEnv < 1e-3 ? 0 : pulseEnv * Math.exp(-dt / PULSE_OUT_S);
    const shape = pulseEnv * pulseEnv * (3 - 2 * pulseEnv); // smoothstep: no corners at either end
    const back = beatPulse && until === 0 && phase !== 'fadeOut' ? pulseDepth * shape : 0;
    const target = stats.radius * (1 - back); // fractional: the step in between is interpolated
    pulseR = pulseStep = 0;
    if (back > 0.002 && target >= 3 && trail.length > 1) {
      let lo = 0;
      let hi = trail.length; // the first entry that reached target
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (trail[mid].r >= target) hi = mid;
        else lo = mid + 1;
      }
      if (lo > 0 && lo < trail.length) {
        const a = trail[lo - 1];
        const b = trail[lo];
        pulseR = Math.round(target);
        pulseStep = Math.max(1, a.step + ((b.step - a.step) * (target - a.r)) / (b.r - a.r));
      }
    }

    // The camera: spins with the loudness and lurches on a beat, breathes in and out
    // (panning over the arms when close), and starts close on a small crystal.
    // In silence (or with nothing to hear) its drift glides to a stop and every
    // eased value settles exactly, so the view stops changing and the frame loop
    // stops drawing, as it does for a grown flake in the other tabs.
    const e = mf.energy;
    const ease = (from: number, to: number, k: number) => (Math.abs(to - from) < 1e-3 ? to : from + (to - from) * Math.min(1, k));
    cam.go = ease(cam.go, mf.sounding ? 1 : 0, dt / (mf.sounding ? 0.3 : 0.5));
    if (cam.go < 0.01 && !mf.sounding) cam.go = 0;
    cam.t += dt * cam.go * (0.08 + 0.9 * e);
    cam.kick = mf.kick;
    if (mf.beat) cam.spin += (Math.random() < 0.5 ? -1 : 1) * 0.5 * mf.bass;
    cam.spin = Math.abs(cam.spin) < 1e-3 ? 0 : cam.spin * Math.exp(-dt / 0.6);
    cam.rot += dt * (cam.go * (0.03 + 0.35 * e) + cam.spin);
    const grown = Math.max(0.12, stats.radius / Math.max(1, framedRadius()));
    const fill = Math.min(1, Math.max(0.3, grown * 1.5));
    cam.fill = ease(cam.fill, fill, dt / 1.5);
    const breathe = 0.5 + 0.5 * Math.sin(cam.t * 0.37);
    const close = 0.3 * breathe * cam.fill; // only once the flake is big enough to look into
    const zoom = cam.fill * (1 - close) * (1 - 0.06 * cam.kick);
    cam.zoom = ease(cam.zoom, zoom, dt / 0.25);
    const reach = 1.4 * close; // screen units, more the closer in
    cam.pan = [reach * Math.sin(cam.t * 0.23), reach * Math.cos(cam.t * 0.31)];
    cam.hue += dt * cam.go * (0.01 + 0.25 * mf.treble);

    // The light changes on a beat, as the old visualizers changed their presets.
    const since = now - lightChanged;
    if (beatLight && mf.sounding && ((mf.beat && since > MUSIC_LIGHT_MS[0]) || since > MUSIC_LIGHT_MS[1])) {
      light = (light + 1 + Math.floor(Math.random() * (LIGHTS.length - 1))) % LIGHTS.length;
      lightChanged = now;
      syncLight();
    }
  };
  // The spectrum, as bars with falling peaks.
  const peaks = new Float32Array(mf.bands.length);
  let spectrumFlat = false; // drawn with every bar and peak at rest: nothing to redraw until a sound
  const drawSpectrum = () => {
    if (spectrum.hidden) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(spectrum.clientWidth * dpr);
    const h = Math.round(spectrum.clientHeight * dpr);
    if (!w || !h) return;
    const resized = spectrum.width !== w || spectrum.height !== h;
    const flat = mf.bands.every((v) => v === 0) && peaks.every((v) => v === 0);
    if (flat && spectrumFlat && !resized) return;
    spectrumFlat = flat;
    if (resized) Object.assign(spectrum, { width: w, height: h });
    const g = spectrum.getContext('2d')!;
    g.clearRect(0, 0, w, h);
    const n = mf.bands.length;
    const bw = w / n;
    for (let i = 0; i < n; i++) {
      const v = mf.bands[i];
      peaks[i] = Math.max(v, peaks[i] - 0.012, 0);
      const bh = Math.max(1 * dpr, v * h);
      g.fillStyle = `hsla(${200 - 170 * v}, 80%, ${60 + 20 * v}%, ${0.35 + 0.6 * v})`;
      g.fillRect(i * bw + dpr, h - bh, bw - 2 * dpr, bh);
      g.fillStyle = 'rgba(230, 240, 255, 0.8)';
      g.fillRect(i * bw + dpr, h - peaks[i] * h - 2 * dpr, bw - 2 * dpr, 1.5 * dpr);
    }
  };

  let fps = 0;
  let fpsFrames = 0;
  let fpsStart = performance.now();
  const frame = (now: number) => {
    requestAnimationFrame(frame);
    if (hashDue && performance.now() >= hashDue) writeHash();
    if (paused || exporting) {
      settle = SETTLE_FRAMES; // an export draws into the canvas too: draw again after
      return;
    }
    if (now - lastDraw < (saver ? SAVER_FRAME_MS : MIN_FRAME_MS)) return;
    // The bars are sliding, or a button or key was just pressed: the page gets the
    // frame to itself, so the slide or the new label shows at once (src/idle.ts).
    // The pause isn't growing time, so it doesn't count toward the time limit.
    if (yielding(now)) {
      lastFrame = now;
      return;
    }
    if (inFlight >= (saver ? 1 : MAX_IN_FLIGHT)) {
      // Firefox's WebGPU can leave a frame's "work done" unanswered for good:
      // after 3 s with nothing finished, stop waiting for those frames, or the
      // flake and the spectrum stay frozen until a reload.
      if (now - lastDone > 3000) {
        console.warn(`Snowflakes: ${inFlight} frame(s) never finished; going on without them`);
        inFlight = 0;
        frameEpoch++;
        lastDone = now;
      } else {
        skipped++;
        return;
      }
    }
    // Frames actually rendered per second, refreshed twice a second.
    if (now - fpsStart >= 500) {
      fps = (fpsFrames * 1000) / (now - fpsStart);
      fpsFrames = 0;
      fpsStart = now;
    }

    const stats = engine.latestStats;
    if (music && stats.radius > (trail.at(-1)?.r ?? 0)) trail.push({ step: stats.grown, r: stats.radius });
    const dt = Math.min(0.1, Math.max(0, (now - lastFrame) / 1000));
    if (music) listenFrame(now, dt, stats);

    fade = 1;
    if (!(music && hold)) time = (now % 10000) / 1000; // Music's Pause stills the shimmer too
    const t = now - phaseStart;
    if (phase === 'growing') {
      if (stats.done) {
        phase = 'holding';
        phaseStart = now;
        onGrown?.();
        onGrown = null;
        journal.grown();
      }
    } else if (phase === 'holding') {
      // The journal open (browsing, or naming a new pin) holds the flake too.
      if (auto && !autoHeld() && !steering && until === 0 && !journal.open && t > HOLD_MS) next();
      // A finished music flake gives way to the next once enough sound has been heard.
      if (music && !revisited && !hold && !autoHeld() && until === 0 && !journal.open && heardMs > MUSIC_HOLD_MS) next();
    } else if (phase === 'fadeOut') {
      fade = 1 - Math.min(1, t / FADE_MS);
      if (t >= FADE_MS && !parked) {
        if (pending !== null) start(pending.seed, false, pending.n, pending.path, pending.size, pending);
        else start(randomSeed(), true);
        pending = null;
        phase = 'fadeIn';
        phaseStart = now;
        fade = 0;
      }
    } else if (phase === 'fadeIn') {
      fade = Math.min(1, t / FADE_MS);
      if (t >= FADE_MS) {
        phase = 'growing';
        phaseStart = now;
      }
    }

    // Adapt the simulation budget: grow while the GPU keeps up with the display,
    // back off when the previous frame's work spilled into the next refresh.
    // During a gesture the budget holds still and only half of it runs: the GPU
    // also has to move the backbuffer on screen, and it needs room to do that.
    const gesturing = now - lookTouched < 250;
    if (skipped > 0) stepsPerFrame = Math.max(8, Math.floor(stepsPerFrame * 0.8));
    else if (!gesturing) stepsPerFrame = Math.min(1024, Math.ceil(stepsPerFrame * 1.06));
    skipped = 0;
    if (saver) stepsPerFrame = Math.min(stepsPerFrame, saverSteps(stats.radius));

    const grow = (phase === 'growing' || phase === 'fadeIn') && !stats.done && until === 0 && !hold;
    if (grow) commitSteering(stats.radius, now);
    if (grow) reach = null; // the lattice moved on: read it again at the next grab
    // A steered flake keeps a snapshot every few buckets, for branching.
    if (grow && steer && !snapping && bucketAhead(stats.radius / stopRadius) >= nextSnap) {
      snapping = true;
      const of = lineage;
      nextSnap += snapEvery;
      void engine.snapshot().then((sn) => {
        snapping = false;
        if (of === lineage) snaps.push(sn);
        else engine.drop(sn);
      });
    }
    // In The Fall the 2D flight shares the GPU, so the crystal is drawn only a few
    // times a second (its spin and fading are CSS), with no steps while growth
    // waits for the next committed bucket: the flight keeps its frame rate on slow GPUs.
    // Music holds the same way: the GPU would idle at the first bucket the sound has
    // not paid for yet, so no steps are sent until it has.
    const held = (flying || music) && steer?.live && bucketAhead(stats.radius / stopRadius) >= steer.codes.length;
    // Time limit: count time spent growing, frames skipped for a busy GPU included
    // (a background tab's gap is not growth), then stop at the steps grown so far;
    // the GPU freezes the flake at its next step.
    if (grow) growMs += Math.min(1000, now - lastFrame);
    if (grow && !prototype && !music && !fullGrowth && !timedOut && timeLimit && growMs > timeLimit * 1000) {
      timedOut = true;
      engine.setMaxSteps(stats.grown);
    }
    lastFrame = now;
    // Music: only sound grows the flake, faster the louder; silence, nothing.
    const loud = music && steer?.live ? (mf.sounding ? 0.2 + 0.8 * mf.energy : 0) : 1;
    const steps = !grow || held ? 0 : Math.round(stepsPerFrame * loud * (gesturing ? 0.5 : 1));
    const v = screenView();
    // The film grain moves with time; a still picture keeps the grain it has.
    const key = JSON.stringify({ ...v, time: 0, w: canvas.width, h: canvas.height, n: engine.n, s: stats.grown, r: stats.radius }, (_, x) =>
      typeof x === 'bigint' ? x.toString() : x,
    );
    if (steps > 0 || key !== drawnKey) settle = SETTLE_FRAMES;
    if (settle > 0) {
      settle--;
      drawnKey = key;
      if (now - lastDraw > 250) {
        fpsStart = now; // after an idle spell: count afresh
        fpsFrames = 0;
      }
      lastDraw = now;
      fpsFrames++;
      if (inFlight === 0) lastDone = now; // the wait for this frame starts now
      inFlight++;
      const epoch = frameEpoch;
      const drawn = { c: v.centre as [number, number], r: v.viewRadius };
      // A frame that fails still leaves the queue: else a few failures fill it and
      // every frame after is skipped, the flake and the spectrum frozen until a reload.
      engine
        .frame(steps, v)
        .then(() => {
          shown = drawn;
          syncBackbuffer();
        })
        .catch((err) => console.warn('Snowflakes: a frame failed', err))
        .finally(() => {
          if (epoch !== frameEpoch) return; // given up on (see above)
          inFlight--;
          lastDone = performance.now();
        });
    }

    syncColumn(now, v);

    hud.update((until ? untilR : stats.radius) / stopRadius);
    if (phase !== 'fadeOut')
      sound.update(
        (until ? untilR : stats.radius) / stopRadius,
        steer ? steerRings(steer.codes) : recipe.look.ringsAt,
        weatherAt,
        stats.done,
      );
    showTimeline(stats);
    syncJournal();
    infoFlake.textContent = describeFlake();
    const id = `#${shortId()}`;
    if (infoId.textContent !== id) infoId.textContent = id;
    const statsText =
      ' · ' +
      (until
        ? `rewound to step ${until.toLocaleString()} of ${stats.grown.toLocaleString()} · r ${untilR}/${stopRadius} · `
        : `step ${stats.grown.toLocaleString()} · r ${stats.radius}/${stopRadius} · `) +
      `${stepsPerFrame}/frame · ` +
      `${fps < 10 ? fps.toFixed(1) : Math.round(fps)} fps · ${engine.n}² · ${engine.name}`;
    if (infoStats.textContent !== statsText) infoStats.textContent = statsText;
  };
  requestAnimationFrame(frame);
}

main();

// Offline support for the installed web app (production builds only: in dev it
// would cache Vite's unhashed modules).
if (import.meta.env.PROD && !native && 'serviceWorker' in navigator) {
  addEventListener('load', () => navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(console.warn));
}
