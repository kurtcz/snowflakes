// The flake plays itself: growth becomes a short ambient piece. The radius is
// split into BUCKETS, as the steered path is; each bucket the shown crystal
// passes rings one note, so a flake is always the same 48 notes whatever the
// frame rate, and a rewind plays them back. The note comes from the weather at
// that radius: the register falls as the crystal spreads out, colder air
// lifts it, humid air (dendrites) brightens the tone and adds a sparkle an
// octave up, dry air (plates) gives a soft glass bell. Each growth ring
// strikes a deep chime, and the finished flake a closing chord.

import { T_RANGE, mulberry32, type WeatherPoint } from './params';
import { mobile } from './platform';
import { BUCKETS } from './steer';

const PENTATONIC = [0, 2, 4, 7, 9];
const ROOTS = [57, 60, 62, 64, 55]; // A, C, D, E, G (MIDI) — one per seed
const STORAGE = 'snowflakes.sound';

const midiHz = (m: number) => 440 * 2 ** ((m - 69) / 12);

/** Where voices play: the live speakers, or an offline render for a video. */
interface Graph {
  ctx: BaseAudioContext;
  out: GainNode;
  wet: GainNode;
}

/**
 * The mixer: a gentle compressor, and a cold, long room (noise with an
 * exponential tail). `tail` cuts the room short (seconds) where the CPU is
 * tight: the same decay, only its last, faint part dropped.
 */
function buildGraph(ctx: BaseAudioContext, gain: number, tail = 3.2): Graph {
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -18;
  comp.ratio.value = 4;
  comp.connect(ctx.destination);
  const out = ctx.createGain();
  out.gain.value = gain;
  out.connect(comp);
  const verb = ctx.createConvolver();
  const full = Math.floor(ctx.sampleRate * 3.2);
  const len = Math.min(full, Math.floor(ctx.sampleRate * tail));
  const ir = ctx.createBuffer(2, len, ctx.sampleRate);
  const rand = mulberry32(0x5eed);
  for (let ch = 0; ch < 2; ch++) {
    const d = ir.getChannelData(ch);
    for (let i = 0; i < len; i++) d[i] = (rand() * 2 - 1) * Math.exp((-i / full) * 7);
  }
  verb.buffer = ir;
  const wet = ctx.createGain();
  wet.gain.value = 0.45;
  wet.connect(verb).connect(out);
  return { ctx, out, wet };
}

export class FlakeSound {
  private ctx: AudioContext | null = null;
  private graph: Graph | null = null;
  private on = localStorage.getItem(STORAGE) === '1';
  private gust: { low: BiquadFilterNode; high: BiquadFilterNode; lowGain: GainNode; highGain: GainNode; pan: StereoPannerNode } | null = null;
  private bucket = 0; // buckets of the shown radius already played
  private shownF = 0;
  private finished = false;
  private seed = 0;
  private root = 60;
  private wokeAt = -Infinity; // when a gesture last found the audio blocked
  // In a browser, a stored "on" that autoplay refused waits for the speaker itself:
  // a click elsewhere on the page doesn't start it.
  private waiting = false;
  private readonly gestureWakes: boolean;
  /** Silences the notes without changing the setting (Music: the song plays instead). */
  quiet = false;
  /** Called when the setting or the audio's state changes (to sync a button). */
  onChange: ((on: boolean, blocked: boolean) => void) | null = null;

  private readonly playback: boolean;

  /**
   * opts.defaultOn: on when the player has never set it (The Fall, the native apps).
   * opts.playback (default true): ask iOS to play through the silent switch.
   */
  constructor(opts: { defaultOn?: boolean; playback?: boolean } = {}) {
    this.playback = opts.playback ?? true;
    if (opts.defaultOn && localStorage.getItem(STORAGE) === null) this.on = true;
    // The Fall and the native apps start the sound on the first gesture anywhere;
    // the browser's flake page only from the speaker.
    this.gestureWakes = !!opts.defaultOn;
    // A stored "on" tries to start at once: it plays where the browser allows
    // autoplay for the site, and otherwise waits, shown off, for a gesture.
    if (this.on) {
      this.ensure();
      if (!this.gestureWakes && this.ctx && this.ctx.state !== 'running') this.waiting = true;
    }
    const wake = () => {
      if (!this.on || !this.gestureWakes) return;
      if (this.blocked) this.wokeAt = performance.now();
      this.ensure();
    };
    // Browsers differ in which events count as a gesture (Safari: not pointerdown).
    for (const type of ['pointerdown', 'pointerup', 'click', 'keydown', 'touchend'])
      addEventListener(type, wake, { capture: true });
    // A running context keeps the reverb working even in silence: let it sleep
    // while the page is out of sight, and wake it when the page is back.
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.sleep();
      else if (this.on) this.ensure();
    });
  }

  /** Suspend the audio (it is out of sight, or switched off). */
  private sleep() {
    if (this.ctx?.state === 'running') this.ctx.suspend().catch(() => {});
  }

  get enabled() {
    return this.on;
  }

  /** On, but not playing yet: the browser's autoplay rules, or waiting for the speaker. */
  get blocked() {
    return this.on && (this.waiting || this.ctx?.state !== 'running');
  }

  /**
   * The speaker (and M): while the sound is on but not playing yet, a press
   * starts it rather than turning it off (the gesture's earlier events may
   * already have started resuming it).
   */
  press() {
    if (this.waiting) {
      this.waiting = false;
      this.ensure();
    } else if (this.on && (this.blocked || performance.now() - this.wokeAt < 1000)) {
      this.wokeAt = -Infinity;
      this.ensure();
    } else this.set(!this.on);
  }

  /**
   * Whether the sound is on but the browser holds it until a gesture: tries to
   * start it and waits briefly (Chrome leaves a refused resume pending, Safari
   * rejects it). False where it plays already (the apps, a site allowed to
   * autoplay) and where it is off (nothing to wait for).
   */
  async needsGesture(): Promise<boolean> {
    if (!this.on || this.quiet) return false;
    this.ensure();
    const ctx = this.ctx;
    if (!ctx || ctx.state === 'running') return false;
    await Promise.race([ctx.resume().catch(() => {}), new Promise((done) => setTimeout(done, 300))]);
    return (ctx.state as AudioContextState) !== 'running'; // changed while awaiting
  }

  private changed() {
    this.onChange?.(this.on, this.blocked);
  }

  /** Turned on outside a gesture, the audio may stay blocked until one (browsers' autoplay rules). */
  set(on: boolean) {
    this.on = on;
    localStorage.setItem(STORAGE, on ? '1' : '0');
    if (on) this.ensure();
    if (this.graph && this.ctx) {
      const t = this.ctx.currentTime;
      this.graph.out.gain.cancelScheduledValues(t);
      this.graph.out.gain.setTargetAtTime(on ? 0.5 : 0, t, 0.08);
    }
    // Off: once the fade and the room's tail are done, stop the audio thread too.
    if (!on) setTimeout(() => !this.on && this.sleep(), 4000);
    this.changed();
  }

  /** A new flake: forget what was played. */
  reset(seed: number) {
    this.seed = seed;
    this.root = ROOTS[seed % ROOTS.length];
    this.bucket = 0;
    this.shownF = 0;
    this.finished = false;
  }

  /**
   * The crystal shown now reaches radius fraction f (growing, or scrubbed back
   * and forth). Plays the notes of the buckets passed since the last call,
   * and a chime for each ring crossed. `weather(f)` gives the air at f.
   */
  update(f: number, rings: number[], weather: (f: number) => WeatherPoint, done: boolean) {
    const ctx = this.live();
    this.advance(f, rings, weather, done, ctx && this.graph, ctx ? ctx.currentTime + 0.02 : 0);
  }

  /** Moves the shown radius to f, playing what it passed into g (if any) from time `now`. */
  private advance(
    f: number,
    rings: number[],
    weather: (f: number) => WeatherPoint,
    done: boolean,
    g: Graph | null,
    now: number,
  ) {
    const target = Math.min(BUCKETS, Math.floor(Math.min(1, f) * BUCKETS + 1e-6));
    const from = this.shownF;
    this.shownF = f;
    if (target === this.bucket && done === this.finished) return;
    const step = target > this.bucket ? 1 : -1;
    // Buckets passed this frame, oldest first; a big jump (a fast scrub) keeps the last few.
    const passed: number[] = [];
    for (let b = this.bucket; b !== target; b += step) passed.push(step > 0 ? b : b - 1);
    this.bucket = target;
    const chimes = rings.filter((r) => (r > from && r <= f) || (r <= from && r > f));
    const wasDone = this.finished;
    this.finished = done;
    if (!g) return;
    const play = passed.slice(-4);
    const gap = Math.min(0.09, 0.3 / play.length);
    play.forEach((b, i) => this.note(g, b, weather, now + i * gap));
    chimes.forEach((_, i) => this.chime(g, now + 0.05 + i * 0.3));
    if (done && !wasDone && step >= 0) this.chord(g, now + play.length * gap + 0.25);
  }

  /**
   * The flake's piece for a video, rendered offline (whether or not sound is on):
   * at(t) gives the radius fraction shown t seconds in and whether it is finished.
   * Fades out over the last half second.
   */
  async render(
    seconds: number,
    at: (t: number) => { f: number; done: boolean },
    rings: number[],
    weather: (f: number) => WeatherPoint,
    sampleRate = 48000,
  ): Promise<AudioBuffer | null> {
    const Ctx = window.OfflineAudioContext ?? (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext }).webkitOfflineAudioContext;
    if (!Ctx) return null;
    const ctx = new Ctx(2, Math.ceil(seconds * sampleRate), sampleRate);
    const g = buildGraph(ctx, 0.5);
    g.out.gain.setValueAtTime(0.5, Math.max(0, seconds - 0.5));
    g.out.gain.linearRampToValueAtTime(0, seconds);
    const saved = { bucket: this.bucket, shownF: this.shownF, finished: this.finished };
    this.bucket = 0;
    this.shownF = 0;
    this.finished = false;
    try {
      const fps = 30;
      for (let i = 0; i <= seconds * fps; i++) {
        const t = i / fps;
        const { f, done } = at(t);
        this.advance(f, rings, weather, done, g, t + 0.02);
      }
    } finally {
      Object.assign(this, saved);
    }
    return ctx.startRendering();
  }

  private ensure() {
    if (!this.ctx) {
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return;
      // iOS Safari mutes Web Audio under the silent switch, as it does a ringtone;
      // a 'playback' session plays through it, as a video does (Safari 16.4+).
      // Not on the Music tab, whose microphone needs a recording session.
      const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
      if (session && this.playback) {
        try {
          session.type = 'playback';
        } catch {
          // An older or stricter WebKit: the switch decides.
        }
      }
      // 'playback' asks for larger buffers than the default: on phones the small
      // ones run dry while the GPU is busy growing the flake, and the audio crackles.
      let ctx: AudioContext;
      try {
        ctx = new Ctx({ latencyHint: 'playback' });
      } catch {
        ctx = new Ctx(); // old WebKit takes no options
      }
      // Phones: a shorter room (−42 dB where it is cut) halves the reverb's work.
      this.graph = buildGraph(ctx, this.on ? 0.5 : 0, mobile ? 2.2 : 3.2);
      ctx.onstatechange = () => {
        if (ctx.state === 'running' && this.waiting) {
          // Running before any gesture: the site may autoplay, so it is simply on.
          // Running after one (a click elsewhere let the load's resume through):
          // back to sleep until the speaker is pressed.
          if (navigator.userActivation?.hasBeenActive ?? true) {
            ctx.suspend().catch(() => {});
            return;
          }
          this.waiting = false;
        }
        this.changed();
      };
      this.ctx = ctx;
    }
    if (this.ctx.state !== 'running') this.ctx.resume().catch(() => {}); // refused without a gesture
  }

  private live(): AudioContext | null {
    return this.on && !this.quiet && this.ctx && this.ctx.state === 'running' ? this.ctx : null;
  }

  /** One voice: a few partials with exponential decays, dry and into the room. */
  private voice(g: Graph, hz: number, at: number, opts: { gain: number; decay: number; partials: [number, number][]; pan: number }) {
    const ctx = g.ctx;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, at);
    env.gain.linearRampToValueAtTime(opts.gain, at + 0.004);
    env.gain.exponentialRampToValueAtTime(0.0001, at + opts.decay);
    const pan = ctx.createStereoPanner();
    pan.pan.value = opts.pan;
    env.connect(pan);
    pan.connect(g.out);
    pan.connect(g.wet);
    for (const [ratio, amp] of opts.partials) {
      const f = hz * ratio;
      if (f > 16000 || amp < 0.02) continue; // inaudible: spare the oscillator
      const osc = ctx.createOscillator();
      osc.frequency.value = f;
      const partial = ctx.createGain();
      // Higher partials die away sooner, as in a struck bar.
      partial.gain.setValueAtTime(amp, at);
      partial.gain.exponentialRampToValueAtTime(0.0001, at + opts.decay / Math.sqrt(ratio));
      osc.connect(partial).connect(env);
      osc.start(at);
      osc.stop(at + opts.decay + 0.05);
    }
  }

  // A bucket's seeded wobble, in scale degrees (−2 … 2).
  private wobble(b: number) {
    return Math.floor(mulberry32((this.seed ^ Math.imul(b + 7, 0x85ebca6b)) >>> 0)() * 5) - 2;
  }

  // Scale degree: falls two octaves from centre to rim, colder air lifts it, plus the wobble.
  private degree(b: number, w: WeatherPoint) {
    const f = (b + 0.5) / BUCKETS;
    const cold = (T_RANGE[1] - w.t) / (T_RANGE[1] - T_RANGE[0]); // 0 warm … 1 cold
    return Math.round(12 - f * 9 + (cold - 0.5) * 4) + this.wobble(b);
  }

  // The degree played at bucket b: a note that would repeat the one before steps
  // aside. Worked out from the centre each time, so a rewind plays the same notes.
  private melody(b: number, weather: (f: number) => WeatherPoint) {
    let prev = NaN;
    let d = 0;
    for (let i = 0; i <= b; i++) {
      d = this.degree(i, weather((i + 0.5) / BUCKETS));
      if (d === prev) d += this.wobble(i) >= 0 ? 1 : -1;
      prev = d;
    }
    return d;
  }

  private note(g: Graph, b: number, weather: (f: number) => WeatherPoint, at: number) {
    const w = weather((b + 0.5) / BUCKETS);
    const rand = mulberry32((this.seed ^ Math.imul(b + 1, 0x9e3779b1)) >>> 0);
    const s = Math.min(1, Math.max(0, w.s));
    const degree = this.melody(b, weather);
    const midi = this.root + 12 * Math.floor(degree / 5) + PENTATONIC[((degree % 5) + 5) % 5];
    const hz = midiHz(midi);
    const pan = Math.sin(b * 2.39996) * 0.45; // golden angle: notes spread round the stereo field
    // Humid: a music-box comb (bright, inharmonic). Dry: a glass bell (pure, slow).
    const partials: [number, number][] = [
      [1, 1],
      [2.76, 0.15 + 0.35 * s],
      [5.4, 0.25 * s * s],
      [8.93, 0.12 * s * s * s],
    ];
    this.voice(g, hz, at, { gain: 0.16, decay: 1.2 + (1 - s) * 1.8, partials, pan });
    if (s > 0.7 && rand() < (s - 0.7) * 2.5) {
      this.voice(g, hz * 2, at + 0.06, { gain: 0.05, decay: 0.6, partials: [[1, 1], [2.76, 0.3]], pan: -pan });
    }
  }

  /**
   * Wind past a falling flake (The Fall): a rumble and a whistle of filtered
   * noise. speed 0–1 sets loudness and pitch, flutter 0–1 shakes it (tumbling),
   * pan −1…1 leans it with the drift. null fades it out.
   */
  wind(w: { speed: number; flutter: number; pan: number } | null) {
    const ctx = this.live();
    if (!ctx) return;
    if (!w) {
      if (this.gust) {
        this.gust.lowGain.gain.setTargetAtTime(0, ctx.currentTime, 0.3);
        this.gust.highGain.gain.setTargetAtTime(0, ctx.currentTime, 0.3);
      }
      return;
    }
    if (!this.gust) {
      const len = ctx.sampleRate * 4;
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const d = buf.getChannelData(0);
      const rand = mulberry32(0x3d1d);
      let brown = 0;
      for (let i = 0; i < len; i++) {
        // Half white, half brown noise: air has more low end than hiss.
        brown = (brown + 0.02 * (rand() * 2 - 1)) / 1.02;
        d[i] = (rand() * 2 - 1) * 0.5 + brown * 6;
      }
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const low = ctx.createBiquadFilter();
      low.type = 'lowpass';
      low.frequency.value = 400;
      const high = ctx.createBiquadFilter();
      high.type = 'bandpass';
      high.Q.value = 4;
      high.frequency.value = 900;
      const lowGain = ctx.createGain();
      const highGain = ctx.createGain();
      lowGain.gain.value = 0;
      highGain.gain.value = 0;
      const pan = ctx.createStereoPanner();
      src.connect(low).connect(lowGain).connect(pan);
      src.connect(high).connect(highGain).connect(pan);
      pan.connect(this.graph!.out);
      src.start();
      this.gust = { low, high, lowGain, highGain, pan };
    }
    const t = ctx.currentTime;
    const g = this.gust;
    // Slow gusts, and a fast shake while tumbling.
    const gust = 0.8 + 0.2 * Math.sin(t * 0.7) * Math.sin(t * 1.9 + 1);
    const shake = 1 - w.flutter * 0.5 * Math.random();
    const v = Math.min(1, Math.max(0, w.speed));
    g.lowGain.gain.setTargetAtTime((0.25 + 0.55 * v) * gust * shake, t, 0.08);
    g.highGain.gain.setTargetAtTime(0.12 * v * v * gust * shake, t, 0.08);
    g.low.frequency.setTargetAtTime(250 + 450 * v, t, 0.2);
    g.high.frequency.setTargetAtTime(600 + 900 * v + 200 * Math.sin(t * 1.3), t, 0.15);
    g.pan.pan.setTargetAtTime(Math.max(-1, Math.min(1, w.pan)) * 0.6, t, 0.15);
  }

  private chime(g: Graph, at: number) {
    const hz = midiHz(this.root - 12);
    this.voice(g, hz, at, { gain: 0.22, decay: 5, partials: [[1, 1], [2.0, 0.35], [3.01, 0.2], [4.17, 0.12]], pan: 0 });
  }

  private chord(g: Graph, at: number) {
    // Root, fifth below, octave and the scale's third: an open, unresolved close.
    for (const [i, semis] of [-12, -5, 0, 4].entries()) {
      this.voice(g, midiHz(this.root + semis), at + i * 0.12, {
        gain: 0.1,
        decay: 6,
        partials: [[1, 1], [2, 0.2], [3, 0.08]],
        pan: (i - 1.5) * 0.25,
      });
    }
  }
}
