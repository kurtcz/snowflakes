// Music into flakes: the microphone or a local audio file, analysed every frame
// into what feeds a steered flake and what moves the camera, in the manner of
// the old music players' visualizers. Only the sound itself feeds growth: the
// spectrum between MIN_HZ and MAX_HZ, gated above an adaptive noise floor, so a
// quiet room (or a pause in the song) grows nothing.

import { T_RANGE, type WeatherPoint } from './params';
import { S_RANGE } from './steer';

export type MusicSource = 'mic' | 'file';

/** One frame of analysis. Levels are 0–1 above the noise floor. */
export interface MusicFrame {
  /** Overall loudness above the gate (0 in silence): the growth fuel. */
  energy: number;
  /** True while the sound is above the gate. */
  sounding: boolean;
  bass: number;
  mid: number;
  treble: number;
  /** Spectral centroid, 0 (all bass) to 1 (all treble), on a log-frequency scale. */
  brightness: number;
  /** A kick: 1 on a detected beat, decaying over ~0.3 s. */
  kick: number;
  /** A beat was detected in this frame. */
  beat: boolean;
  /** Band levels for drawing (log-spaced, 0–1). */
  bands: Float32Array;
}

const MIN_HZ = 45; // below: rumble, footsteps, handling noise, DC (a kick drum's weight is 50–100 Hz)
// Skipping the bins under MIN_HZ isn't enough: they are 23 Hz wide, and a loud
// 25 Hz rumble spilled into the next ones and filled the bass and the first bar.
// A 4th-order Butterworth high-pass at MIN_HZ (two biquads) in front of the
// analyser takes it out first. Only the analyser hears it: a file plays
// unfiltered. Web Audio takes a high-pass's Q in dB, not as a ratio: the
// Butterworth Qs 0.5412 and 1.3066 given plain made a 4 dB bump at 60 Hz.
const HIGHPASS_Q = [0.5412, 1.3066].map((q) => 20 * Math.log10(q));
const MAX_HZ = 14000; // above: hiss
const ZERO_S = 3; // seconds of exact zeros before the microphone counts as dead
const GATE_DB = 12; // above the noise floor before the sound counts (9 let breathing count)
// Noise or music: how much the spectrum's shape (each band against the whole)
// changes, in dB, averaged over the bands and over about a second. Measured on
// the analyser's own numbers: songs, compressed or not, 3.4 and up; fans, hum,
// hiss and pink noise 1.7 at most. The overall level can't tell them apart: a
// compressed song holds it as steady as a fan for seconds at a time.
const STEADY_SHIFT = 2.3; // under this, the sound is steady noise...
const STEADY_S = 3; // ...once it has been for this long, and the floor rises to it
const MUSIC_SHIFT = 2.8; // over this, it is music: a floor that rose under it drops back
const RANGE_DB = 30; // below the recent peak, where a level reads 0
const PEAK_FALL_DB = 6; // per second: how fast the gain recovers after a loud knock
const BAND_COUNT = 24;
// The bars lean up 3 dB an octave, pivoting at the middle of the band (about
// 800 Hz): music falls about that fast, so untilted the bass held the top and
// hi-hats and voices barely showed. Only the bars: the levels and the
// brightness that set the weather stay untilted, as musicWeather was tuned.
const TILT = Array.from({ length: BAND_COUNT }, (_, b) => (MAX_HZ / MIN_HZ) ** ((b + 0.5) / BAND_COUNT - 0.5));

const SILENT: MusicFrame = {
  energy: 0,
  sounding: false,
  bass: 0,
  mid: 0,
  treble: 0,
  brightness: 0.5,
  kick: 0,
  beat: false,
  bands: new Float32Array(BAND_COUNT),
};

export class MusicInput {
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private input: BiquadFilterNode | null = null; // the high-pass in front of the analyser, where sources connect
  private spectrum: Float32Array<ArrayBuffer> | null = null;
  private stream: MediaStream | null = null;
  private source: AudioNode | null = null;
  private audio: HTMLAudioElement | null = null;
  private url: string | null = null;
  private floor = -80; // dB: the noise floor, tracked from the quietest frames
  private lastAll = -140; // dB: the latest level of the whole band, for state()
  private shape: Float32Array | null = null; // dB: each band against the whole level, averaged over about a second
  private shift = 3; // dB: how far the bands stray from that shape, averaged too (see STEADY_SHIFT)
  private steadyS = 0; // seconds the shift has been under STEADY_SHIFT
  private quiet = -80; // dB: the floor before it last rose under a steady sound, to drop back to
  private lastSum = NaN; // the previous frame's spectrum, summed: the same again means no new audio
  private stuckS = 0; // seconds the spectrum hasn't changed
  private stuckClock = 0; // s: the audio context's clock when the spectrum stopped changing
  private zeroSince: number | null = null; // ms: since when the microphone has sent nothing but exact zeros
  private wave: Float32Array<ArrayBuffer> | null = null;
  private lastRevive = 0; // ms: when the microphone was last reconnected
  private peak = -40; // dB: the recent loudest band, so levels read the same for quiet and loud music
  private bassAvg = 0;
  private lastBeat = -Infinity;
  private kick = 0;
  private lastT = 0;
  private bandEdges: number[] = [];
  /** What is playing: 'mic', or the file's name. Null when off. */
  kind: MusicSource | null = null;
  title = '';
  /** Called when the input starts, stops or ends. */
  onChange: (() => void) | null = null;

  get active() {
    return this.kind !== null;
  }

  /** The browser holds the sound until the page is clicked (after a reload, say). */
  get blocked() {
    return !!this.kind && this.ctx?.state === 'suspended';
  }

  /**
   * The microphone sends exact zeros: no real microphone does, even in a silent
   * room, so the browser's audio input has died (Firefox, after sleep or a device
   * change), and only restarting the browser brings it back.
   */
  get dead() {
    return this.kind === 'mic' && this.zeroSince !== null && this.lastT - this.zeroSince > ZERO_S * 1000;
  }

  /** A file that is paused (or ended) feeds nothing, like silence. */
  get playing() {
    return this.kind === 'mic' || (!!this.audio && !this.audio.paused && !this.audio.ended);
  }

  private context(): AudioContext {
    if (!this.ctx) {
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      this.ctx = new Ctx();
      const ctx = this.ctx;
      ctx.onstatechange = () => {
        if (ctx.state !== 'running' && ctx.state !== 'closed' && this.kind) void ctx.resume().catch(() => {});
      };
    }
    // Started without a click (the microphone coming back after a reload), the
    // browser may hold the sound until the first click or key.
    if (this.ctx.state === 'suspended') {
      const ctx = this.ctx;
      const go = () => {
        void ctx.resume().catch(() => {});
        removeEventListener('pointerdown', go, true);
        removeEventListener('keydown', go, true);
      };
      addEventListener('pointerdown', go, true);
      addEventListener('keydown', go, true);
    }
    if (this.ctx.state !== 'running') void this.ctx.resume().catch(() => {});
    const a = this.ctx.createAnalyser();
    a.fftSize = 2048;
    a.smoothingTimeConstant = 0.55;
    a.minDecibels = -110;
    a.maxDecibels = -10;
    this.analyser = a;
    const [hp1, hp2] = HIGHPASS_Q.map((q) => {
      const f = this.ctx!.createBiquadFilter();
      f.type = 'highpass';
      f.frequency.value = MIN_HZ;
      f.Q.value = q;
      return f;
    });
    hp1.connect(hp2).connect(a);
    this.input = hp1;
    this.spectrum = new Float32Array(a.frequencyBinCount);
    // Log-spaced band edges, in bins, for the bars and the centroid.
    const binHz = this.ctx.sampleRate / a.fftSize;
    this.bandEdges = Array.from({ length: BAND_COUNT + 1 }, (_, i) =>
      Math.max(1, Math.round((MIN_HZ * (MAX_HZ / MIN_HZ) ** (i / BAND_COUNT)) / binHz)),
    );
    return this.ctx;
  }

  /** Listen through the microphone (asks for permission). Raw: no echo or noise suppression, no gain control. */
  async useMic() {
    this.stop();
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    const ctx = this.context();
    this.attachMic(ctx, stream);
    this.kind = 'mic';
    this.title = 'Microphone';
    this.floor = this.quiet = -80;
    this.shape = null;
    this.shift = 3;
    this.steadyS = 0;
    this.peak = -120; // rises to the first sound at once
    this.onChange?.();
  }

  private attachMic(ctx: AudioContext, stream: MediaStream) {
    this.stream = stream;
    this.source = ctx.createMediaStreamSource(stream);
    this.source.connect(this.input!); // not to the speakers: no feedback
    this.stuckS = 0;
    this.zeroSince = null;
    const track = stream.getAudioTracks()[0];
    if (track) track.onended = () => void this.revive();
  }

  /**
   * The microphone stopped feeding the page (the system took it, the audio
   * device changed, the context was suspended): the spectrum froze until a
   * reload. Resume the context and, if that isn't enough, open the microphone
   * again, keeping the levels it had learned. A context that says it is running
   * while its clock stands still (the audio device changed under it, or the Mac
   * slept) never runs again: it is closed and the microphone joins a new one.
   */
  private async revive() {
    let ctx = this.ctx;
    if (this.kind !== 'mic' || !ctx || performance.now() - this.lastRevive < 4000) return;
    this.lastRevive = performance.now();
    if (ctx.state !== 'running') {
      await ctx.resume().catch(() => {});
      if ((ctx.state as AudioContextState) === 'running' && this.stream?.getAudioTracks()[0]?.readyState === 'live') return;
    }
    const stalled = this.stuckS > 1 && ctx.state === 'running' && ctx.currentTime - this.stuckClock < 0.5;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
      if (this.kind !== 'mic' || this.ctx !== ctx) return stream.getTracks().forEach((t) => t.stop());
      this.stream?.getTracks().forEach((t) => {
        t.onended = null;
        t.stop();
      });
      this.source?.disconnect();
      if (stalled) {
        console.warn(`Snowflakes: the audio clock stopped at ${ctx.currentTime.toFixed(2)} s; starting a new audio context`);
        ctx.onstatechange = null;
        this.input?.disconnect();
        this.analyser?.disconnect();
        void ctx.close().catch(() => {});
        this.ctx = null;
        ctx = this.context(); // a new analyser too, at the new device's sample rate
        this.lastSum = NaN;
      }
      this.attachMic(ctx, stream);
      this.onChange?.();
    } catch {
      /* not allowed any more: it stays silent, and the menu still offers Microphone */
    }
  }

  /** Play a local file through the speakers and listen to it. */
  async useFile(file: File) {
    this.stop();
    const ctx = this.context();
    const audio = new Audio();
    this.url = URL.createObjectURL(file);
    audio.src = this.url;
    audio.crossOrigin = 'anonymous';
    this.audio = audio;
    const src = ctx.createMediaElementSource(audio);
    src.connect(this.input!);
    src.connect(ctx.destination); // heard as it is: the high-pass is only for the analyser
    this.source = src;
    this.kind = 'file';
    this.title = file.name.replace(/\.[^.]+$/, '');
    this.floor = this.quiet = -100; // a file's silence is digital silence
    this.shape = null;
    this.shift = 3;
    this.steadyS = 0;
    this.peak = -120;
    audio.onended = () => this.onChange?.();
    audio.onpause = audio.onplay = () => this.onChange?.();
    await audio.play();
    this.onChange?.();
  }

  /** Pause or resume a file (the mic has nothing to pause). */
  toggle() {
    if (!this.audio) return;
    if (this.audio.paused || this.audio.ended) void this.audio.play();
    else this.audio.pause();
  }

  stop() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    if (this.audio) {
      this.audio.onended = this.audio.onpause = this.audio.onplay = null;
      this.audio.pause();
      this.audio.removeAttribute('src');
      this.audio.load();
    }
    this.audio = null;
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = null;
    this.source?.disconnect();
    this.input?.disconnect(); // the second biquad is left with nothing feeding it
    this.analyser?.disconnect();
    this.source = null;
    this.input = null;
    this.analyser = null;
    const was = this.kind;
    this.kind = null;
    this.title = '';
    this.kick = 0;
    if (was) this.onChange?.();
  }

  /** The microphone's name as the system gives it, if listening to one. */
  get micName() {
    return this.stream?.getAudioTracks()[0]?.label ?? '';
  }

  /** What the input is doing, for finding out why it hears nothing (window.musicIn.state() in the console). */
  state() {
    const t = this.stream?.getAudioTracks()[0];
    const r = (x: number) => Math.round(x * 10) / 10;
    return {
      kind: this.kind,
      context: this.ctx?.state ?? null,
      clockS: this.ctx ? r(this.ctx.currentTime) : null, // standing still while "running": the context has stalled
      stuckS: r(this.stuckS),
      track: t ? { label: t.label, readyState: t.readyState, muted: t.muted, enabled: t.enabled } : null,
      dead: this.dead,
      levelDb: r(this.lastAll),
      shiftDb: r(this.shift), // how much the spectrum's shape changes: under 2.3 noise, over 2.8 music
      steadyS: r(this.steadyS), // over 3: heard as noise, and the floor rises
      floorDb: r(this.floor),
      quietDb: r(this.quiet), // under floorDb: the floor has risen under a steady sound, and drops back here under music
      gateDb: r(this.floor + GATE_DB),
      peakDb: r(this.peak),
    };
  }

  /** Analyse the latest audio. `now` in ms. */
  read(now: number): MusicFrame {
    const a = this.analyser;
    const spec = this.spectrum;
    if (!a || !spec || !this.ctx || !this.playing) {
      this.kick = 0;
      return SILENT;
    }
    const dt = Math.min(0.1, Math.max(0, (now - this.lastT) / 1000));
    this.lastT = now;
    a.getFloatFrequencyData(spec);
    if (this.kind === 'mic') {
      const w = (this.wave ??= new Float32Array(a.fftSize));
      a.getFloatTimeDomainData(w);
      let any = false;
      for (let i = 0; i < w.length; i++) if (w[i] !== 0) { any = true; break; }
      this.zeroSince = any ? null : (this.zeroSince ?? now);
    }
    // A live microphone never gives the same spectrum twice; the same one again
    // means no audio is arriving. Don't show (or grow from) the frozen frame, and
    // after a second and a half reconnect.
    let sum = 0;
    for (let i = 0; i < spec.length; i += 7) sum += spec[i];
    if (sum === this.lastSum && this.stuckS === 0) this.stuckClock = this.ctx.currentTime;
    this.stuckS = sum === this.lastSum ? this.stuckS + dt : 0;
    this.lastSum = sum;
    if (this.kind === 'mic' && this.stuckS > 0.25) {
      if (this.stuckS > 1.5) void this.revive();
      this.kick = 0;
      return SILENT;
    }
    const binHz = this.ctx.sampleRate / a.fftSize;
    const power = (lo: number, hi: number) => {
      const i0 = Math.max(1, Math.round(lo / binHz));
      const i1 = Math.min(spec.length - 1, Math.round(hi / binHz));
      let p = 0;
      for (let i = i0; i <= i1; i++) p += 10 ** (Math.max(-140, spec[i]) / 10);
      return p / Math.max(1, i1 - i0 + 1);
    };
    const db = (p: number) => 10 * Math.log10(p + 1e-14);
    const level = (p: number) => Math.min(1, Math.max(0, (db(p) - this.peak + RANGE_DB) / RANGE_DB));

    // Each band's power (log-spaced), for the spectrum's shape and the bars.
    const bandP = new Float32Array(BAND_COUNT);
    for (let b = 0; b < BAND_COUNT; b++) {
      let p = 0;
      const i0 = this.bandEdges[b];
      const i1 = Math.max(i0, this.bandEdges[b + 1] - 1);
      for (let i = i0; i <= i1 && i < spec.length; i++) p += 10 ** (Math.max(-140, spec[i]) / 10);
      bandP[b] = p / (i1 - i0 + 1);
    }

    // The whole audible band sets the level. The noise floor sinks toward quieter
    // frames over about a second (one quiet frame doesn't drag it down, which made
    // the room's own noise count), and rises only under a sound whose spectrum has
    // held its shape for STEADY_S (a fan, hiss), slowly near the floor and faster
    // above the gate; under music it drops back to where it was before it rose.
    // It used to rise under any steady level, which a compressed song is for
    // seconds at a time, and under any sound just over it, until it reached the
    // music: that then stayed silent until the song stopped (turned up it came
    // back, turned down again it went).
    const all = db(power(MIN_HZ, MAX_HZ));
    this.lastAll = all;
    const k = Math.min(1, dt);
    const shape = (this.shape ??= Float32Array.from(bandP, (p) => db(p) - all));
    let moved = 0;
    for (let b = 0; b < BAND_COUNT; b++) {
      const rel = db(bandP[b]) - all;
      moved += Math.abs(rel - shape[b]);
      shape[b] += (rel - shape[b]) * k;
    }
    this.shift += (moved / BAND_COUNT - this.shift) * k;
    this.steadyS = this.shift < STEADY_SHIFT ? this.steadyS + dt : 0;
    if (all < this.floor) this.floor = Math.max(-120, this.floor + (all - this.floor) * k);
    else if (this.steadyS > STEADY_S) this.floor = Math.min(-45, this.floor + (all <= this.floor + GATE_DB ? 1 : 3) * dt);
    if (this.floor <= this.quiet) this.quiet = this.floor;
    else if (this.shift > MUSIC_SHIFT) this.floor += (this.quiet - this.floor) * k;
    // Sounding: over the gate. How loud: against the recent peak (an automatic
    // gain), which falls back slowly in quiet passages but never into the noise.
    const sounding = all > this.floor + GATE_DB;
    const loudest = Math.max(all, db(power(MIN_HZ, 160)), db(power(400, 2500)), db(power(2500, MAX_HZ)));
    if (sounding && loudest > this.peak) this.peak = loudest;
    else this.peak = Math.max(this.floor + GATE_DB + RANGE_DB / 2, this.peak - PEAK_FALL_DB * dt);
    const energy = sounding ? Math.max(0.05, level(power(MIN_HZ, MAX_HZ))) : 0;
    const bassP = power(MIN_HZ, 160);
    const bass = level(bassP);
    const mid = level(power(400, 2500));
    const treble = level(power(2500, MAX_HZ));

    // The bars (tilted) and the centroid (untilted, by band index, so on a
    // log-frequency scale).
    const bands = new Float32Array(BAND_COUNT);
    let wsum = 0;
    let csum = 0;
    for (let b = 0; b < BAND_COUNT; b++) {
      if (!sounding) continue;
      bands[b] = level(bandP[b] * TILT[b]);
      const v = level(bandP[b]);
      wsum += v;
      csum += v * b;
    }
    const brightness = wsum > 0 ? csum / wsum / (BAND_COUNT - 1) : 0.5;

    // A beat: bass power well over its recent average.
    this.bassAvg = this.bassAvg ? this.bassAvg + (bassP - this.bassAvg) * Math.min(1, dt / 0.8) : bassP;
    const beat = sounding && bass > 0.15 && bassP > 1.6 * this.bassAvg && now - this.lastBeat > 280;
    if (beat) this.lastBeat = now;
    this.kick = beat ? 1 : this.kick < 1e-3 ? 0 : this.kick * Math.exp(-dt / 0.18);
    return { energy, sounding, bass, mid, treble, brightness, kick: this.kick, beat, bands };
  }
}

/**
 * The weather the music sets: brightness picks the temperature (bass-heavy
 * sound grows in cold air, bright sound in warm), loudness the humidity (loud
 * passages branch, quiet ones grow plates). Centred on −15 °C, where the
 * diagram changes most, and kept off its dull warm edge.
 */
export function musicWeather(f: { energy: number; brightness: number; bass: number; treble: number }): WeatherPoint {
  const lo = T_RANGE[0];
  const hi = -6;
  const tone = Math.min(1, Math.max(0, (f.brightness - 0.25) / 0.5 + 0.25 * (f.treble - f.bass)));
  const s = S_RANGE[0] + (S_RANGE[1] - S_RANGE[0]) * Math.min(1, 0.15 + 0.95 * Math.sqrt(f.energy));
  return { t: lo + (hi - lo) * tone, s };
}
