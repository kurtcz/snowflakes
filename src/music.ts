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

const MIN_HZ = 30; // below: rumble, handling noise, DC
const MAX_HZ = 14000; // above: hiss
const GATE_DB = 9; // above the noise floor before the sound counts
const RANGE_DB = 30; // below the recent peak, where a level reads 0
const BAND_COUNT = 24;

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
  private spectrum: Float32Array<ArrayBuffer> | null = null;
  private stream: MediaStream | null = null;
  private source: AudioNode | null = null;
  private audio: HTMLAudioElement | null = null;
  private url: string | null = null;
  private floor = -80; // dB: the noise floor, tracked from the quietest frames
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

  /** A file that is paused (or ended) feeds nothing, like silence. */
  get playing() {
    return this.kind === 'mic' || (!!this.audio && !this.audio.paused && !this.audio.ended);
  }

  private context(): AudioContext {
    if (!this.ctx) {
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      this.ctx = new Ctx();
    }
    if (this.ctx.state !== 'running') void this.ctx.resume().catch(() => {});
    const a = this.ctx.createAnalyser();
    a.fftSize = 2048;
    a.smoothingTimeConstant = 0.55;
    a.minDecibels = -110;
    a.maxDecibels = -10;
    this.analyser = a;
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
    this.stream = stream;
    this.source = ctx.createMediaStreamSource(stream);
    this.source.connect(this.analyser!); // not to the speakers: no feedback
    this.kind = 'mic';
    this.title = 'Microphone';
    this.floor = -80;
    this.peak = -120; // rises to the first sound at once
    this.onChange?.();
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
    src.connect(this.analyser!);
    this.analyser!.connect(ctx.destination);
    this.source = src;
    this.kind = 'file';
    this.title = file.name.replace(/\.[^.]+$/, '');
    this.floor = -100; // a file's silence is digital silence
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
    this.analyser?.disconnect();
    this.source = null;
    this.analyser = null;
    const was = this.kind;
    this.kind = null;
    this.title = '';
    this.kick = 0;
    if (was) this.onChange?.();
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

    // The whole audible band sets the level; the noise floor follows the quietest
    // frames at once and creeps up slowly, so steady room noise stops counting
    // while a song's loud passages never become the floor.
    const all = db(power(MIN_HZ, MAX_HZ));
    if (all < this.floor) this.floor = Math.max(-120, all);
    else this.floor = Math.min(-45, this.floor + 0.4 * dt);
    // Sounding: over the gate. How loud: against the recent peak (an automatic
    // gain), which falls back slowly in quiet passages but never into the noise.
    const sounding = all > this.floor + GATE_DB;
    const loudest = Math.max(all, db(power(MIN_HZ, 160)), db(power(400, 2500)), db(power(2500, MAX_HZ)));
    if (sounding && loudest > this.peak) this.peak = loudest;
    else this.peak = Math.max(this.floor + GATE_DB + RANGE_DB / 2, this.peak - 2 * dt);
    const energy = sounding ? Math.max(0.05, level(power(MIN_HZ, MAX_HZ))) : 0;
    const bassP = power(MIN_HZ, 160);
    const bass = level(bassP);
    const mid = level(power(400, 2500));
    const treble = level(power(2500, MAX_HZ));

    // Bands and the centroid (by band index, so on a log-frequency scale).
    const bands = new Float32Array(BAND_COUNT);
    let wsum = 0;
    let csum = 0;
    for (let b = 0; b < BAND_COUNT; b++) {
      let p = 0;
      const i0 = this.bandEdges[b];
      const i1 = Math.max(i0, this.bandEdges[b + 1] - 1);
      for (let i = i0; i <= i1 && i < spec.length; i++) p += 10 ** (Math.max(-140, spec[i]) / 10);
      p /= i1 - i0 + 1;
      bands[b] = sounding ? level(p) : 0;
      wsum += bands[b];
      csum += bands[b] * b;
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
