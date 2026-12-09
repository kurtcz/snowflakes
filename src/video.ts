// Video of a flake growing: frames are drawn off screen from the finished
// crystal (every cell keeps the step it froze at, so any moment of its growth
// can be redrawn exactly) and encoded with WebCodecs into an MP4. Not tied to
// the display's frame rate: a slow GPU only takes longer to export.

import { ArrayBufferTarget, Muxer } from 'mp4-muxer';
import type { OffscreenRenderer, ViewParams } from './backend';
import { type AacTrack, recordAac } from './audiorec';

export const VIDEO_DURATIONS = [5, 10, 20, 30] as const;
export const VIDEO_FPS = 30;
export const VIDEO_LONG_SIDE = 1920;

/** H.264 first (plays everywhere, saves to photo libraries), then VP9 and AV1 in MP4. */
const CODECS: { codec: string; mux: 'avc' | 'vp9' | 'av1' }[] = [
  { codec: 'avc1.640033', mux: 'avc' }, // High 5.1: up to 4K
  { codec: 'avc1.4d0033', mux: 'avc' }, // Main 5.1
  { codec: 'avc1.42003e', mux: 'avc' }, // Baseline 6.2
  { codec: 'vp09.00.51.08', mux: 'vp9' },
  { codec: 'av01.0.08M.08', mux: 'av1' },
];

/** AAC first (plays everywhere), then Opus (Firefox has no AAC encoder). */
const AUDIO_CODECS: { codec: string; mux: 'aac' | 'opus' }[] = [
  { codec: 'mp4a.40.2', mux: 'aac' },
  { codec: 'opus', mux: 'opus' },
];

async function pickAudioCodec(audio: AudioBuffer) {
  if (typeof AudioEncoder === 'undefined' || typeof AudioData === 'undefined') return null;
  for (const c of AUDIO_CODECS) {
    const config: AudioEncoderConfig = {
      codec: c.codec,
      sampleRate: audio.sampleRate,
      numberOfChannels: audio.numberOfChannels,
      bitrate: 192_000,
    };
    try {
      if ((await AudioEncoder.isConfigSupported(config)).supported) return { config, mux: c.mux };
    } catch {
      // Unknown codec string: try the next.
    }
  }
  return null;
}

/** Encodes the whole sound track (it is short) in blocks of 1024 samples. */
async function encodeAudio(
  audio: AudioBuffer,
  config: AudioEncoderConfig,
  output: (chunk: EncodedAudioChunk, meta?: EncodedAudioChunkMetadata) => void,
) {
  let failure: unknown = null;
  const encoder = new AudioEncoder({
    output,
    error: (e) => (failure = e),
  });
  encoder.configure(config);
  const channels = audio.numberOfChannels;
  const planes = Array.from({ length: channels }, (_, c) => audio.getChannelData(c));
  const block = 1024;
  try {
    for (let at = 0; at < audio.length; at += block) {
      if (failure) throw failure;
      const n = Math.min(block, audio.length - at);
      const data = new Float32Array(n * channels);
      for (let c = 0; c < channels; c++) data.set(planes[c].subarray(at, at + n), c * n);
      const frame = new AudioData({
        format: 'f32-planar',
        sampleRate: audio.sampleRate,
        numberOfFrames: n,
        numberOfChannels: channels,
        timestamp: Math.round((at / audio.sampleRate) * 1e6),
        data,
      });
      encoder.encode(frame);
      frame.close();
    }
    await encoder.flush();
    if (failure) throw failure;
  } finally {
    if (encoder.state !== 'closed') encoder.close();
  }
}

export const videoSupported = () => typeof VideoEncoder !== 'undefined' && typeof VideoFrame !== 'undefined';

async function pickCodec(width: number, height: number, bitrate: number) {
  for (const c of CODECS) {
    const config: VideoEncoderConfig = { codec: c.codec, width, height, bitrate, framerate: VIDEO_FPS };
    if (c.mux === 'avc') config.avc = { format: 'avc' };
    try {
      if ((await VideoEncoder.isConfigSupported(config)).supported) return { config, mux: c.mux };
    } catch {
      // An unknown codec string throws in some browsers: try the next.
    }
  }
  return null;
}

export interface VideoJob {
  renderer: OffscreenRenderer;
  seconds: number;
  /** The view for frame i of `count`. */
  frameView: (i: number, count: number) => ViewParams;
  /** The sound track, if any: left out where the browser cannot encode audio. */
  audio?: AudioBuffer | null;
  /** Where AudioEncoder is missing: a started context to record the sound through (see audiorec). */
  capture?: AudioContext | null;
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
}

export interface VideoResult {
  blob: Blob;
  /** Whether the video has its sound track. */
  sound: boolean;
}

export async function encodeVideo({ renderer, seconds, frameView, audio, capture, onProgress, signal }: VideoJob): Promise<VideoResult> {
  if (!videoSupported()) throw new Error('This browser cannot encode video (no WebCodecs)');
  const { width, height } = renderer;
  // Film grain changes every frame, so give it room: about 0.2 bits per pixel.
  const bitrate = Math.round(width * height * VIDEO_FPS * 0.2);
  const picked = await pickCodec(width, height, bitrate);
  if (!picked) throw new Error(`This browser cannot encode ${width}×${height} video`);

  const sound = audio ? await pickAudioCodec(audio) : null;
  // No audio encoder: record the sound in real time while the frames are drawn.
  const recording: Promise<AacTrack | null> | null =
    !sound && audio && capture ? recordAac(capture, audio, seconds, signal).catch(() => null) : null;
  // The muxer is made at the end, once a recorded track's format is known.
  const videoChunks: [EncodedVideoChunk, EncodedVideoChunkMetadata | undefined][] = [];
  const audioChunks: [EncodedAudioChunk, EncodedAudioChunkMetadata | undefined][] = [];
  if (sound && audio) await encodeAudio(audio, sound.config, (c, m) => audioChunks.push([c, m]));
  let failure: unknown = null;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => videoChunks.push([chunk, meta]),
    error: (e) => (failure = e),
  });
  encoder.configure(picked.config);

  const count = Math.max(2, Math.round(seconds * VIDEO_FPS));
  const frameUs = 1e6 / VIDEO_FPS;
  try {
    for (let i = 0; i < count; i++) {
      if (signal?.aborted) throw new DOMException('Video cancelled', 'AbortError');
      if (failure) throw failure;
      const pixels = await renderer.render(frameView(i, count));
      const frame = new VideoFrame(pixels, {
        format: 'RGBA',
        codedWidth: width,
        codedHeight: height,
        timestamp: Math.round(i * frameUs),
        duration: Math.round(frameUs),
      });
      encoder.encode(frame, { keyFrame: i % (VIDEO_FPS * 2) === 0 });
      frame.close();
      // Keep the encoder's queue short: frames are large.
      while (encoder.encodeQueueSize > 4) await new Promise((r) => setTimeout(r, 2));
      onProgress?.((i + 1) / count);
    }
    await encoder.flush();
    if (failure) throw failure;
  } finally {
    if (encoder.state !== 'closed') encoder.close();
  }
  if (recording) onProgress?.(1);
  const recorded = recording ? await recording : null;
  if (signal?.aborted) throw new DOMException('Video cancelled', 'AbortError');

  const audioTrack = sound && audio
    ? { codec: sound.mux, sampleRate: audio.sampleRate, numberOfChannels: audio.numberOfChannels }
    : recorded
      ? { codec: 'aac' as const, sampleRate: recorded.sampleRate, numberOfChannels: recorded.numberOfChannels }
      : undefined;
  const muxer = new Muxer({
    target: new ArrayBufferTarget(),
    video: { codec: picked.mux, width, height, frameRate: VIDEO_FPS },
    audio: audioTrack,
    fastStart: 'in-memory', // takes the tracks in any order
  });
  for (const [c, m] of audioChunks) muxer.addAudioChunk(c, m);
  if (recorded) {
    const decoderConfig = {
      codec: 'mp4a.40.2',
      sampleRate: recorded.sampleRate,
      numberOfChannels: recorded.numberOfChannels,
      description: recorded.description,
    };
    recorded.packets.forEach((p, i) =>
      muxer.addAudioChunkRaw(p.data, 'key', p.timestamp, p.duration, i === 0 ? { decoderConfig } : undefined),
    );
  }
  for (const [c, m] of videoChunks) muxer.addVideoChunk(c, m);
  muxer.finalize();
  return { blob: new Blob([muxer.target.buffer], { type: 'video/mp4' }), sound: !!audioTrack };
}
