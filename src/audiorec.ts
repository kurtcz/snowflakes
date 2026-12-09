// A second way to an AAC sound track, for browsers with VideoEncoder but no
// AudioEncoder (WebKit on iPhones before Safari 26): the rendered sound is
// played, silently, into a MediaRecorder that writes AAC in MP4, and the AAC
// packets are taken back out of that file for the video's muxer. It runs in
// real time, alongside the video's frames.

const MIME_TYPES = ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4'];

function recorderMime(): string | null {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') return null;
  return MIME_TYPES.find((m) => MediaRecorder.isTypeSupported(m)) ?? null;
}

/** Whether the sound would need recording: no AudioEncoder, but a recorder for AAC. */
export const needsRecordedSound = () => typeof AudioEncoder === 'undefined' && recorderMime() !== null;

/**
 * An audio context for the recording, made and started now: call it straight
 * from the tap that starts the video, as iOS starts audio only on a gesture.
 */
export function prepareSoundCapture(): AudioContext | null {
  if (!needsRecordedSound()) return null;
  const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  try {
    const ctx = new Ctx();
    ctx.resume().catch(() => {});
    return ctx;
  } catch {
    return null;
  }
}

export interface AacTrack {
  sampleRate: number;
  numberOfChannels: number;
  /** The AudioSpecificConfig, for the muxer's esds box. */
  description: Uint8Array;
  packets: { data: Uint8Array; timestamp: number; duration: number }[]; // microseconds
}

/** Plays `audio` into a MediaRecorder and returns its AAC packets, cut at `seconds`. */
export async function recordAac(ctx: AudioContext, audio: AudioBuffer, seconds: number, signal?: AbortSignal): Promise<AacTrack> {
  const mime = recorderMime();
  if (!mime) throw new Error('No AAC recorder');
  if (ctx.state !== 'running') await ctx.resume();
  if (ctx.state !== 'running') throw new Error('Audio is not running');
  const dest = ctx.createMediaStreamDestination();
  const source = ctx.createBufferSource();
  source.buffer = audio;
  source.connect(dest);
  const recorder = new MediaRecorder(dest.stream, { mimeType: mime, audioBitsPerSecond: 192_000 });
  const parts: Blob[] = [];
  recorder.ondataavailable = (e) => e.data.size && parts.push(e.data);
  const stopped = new Promise<void>((resolve, reject) => {
    recorder.onstop = () => resolve();
    recorder.onerror = (e) => reject((e as unknown as { error?: Error }).error ?? new Error('Recording failed'));
  });
  const stop = () => recorder.state !== 'inactive' && recorder.stop();
  const onAbort = () => stop();
  signal?.addEventListener('abort', onAbort);
  try {
    recorder.start(1000);
    source.onended = () => setTimeout(stop, 250); // a moment more, for the encoder's tail
    source.start();
    await stopped;
    if (signal?.aborted) throw new DOMException('Video cancelled', 'AbortError');
  } finally {
    signal?.removeEventListener('abort', onAbort);
    source.disconnect();
    dest.stream.getTracks().forEach((t) => t.stop());
  }
  const track = demuxAac(new Uint8Array(await new Blob(parts, { type: mime }).arrayBuffer()));
  const end = seconds * 1e6;
  track.packets = track.packets.filter((p) => p.timestamp < end);
  if (!track.packets.length) throw new Error('The recording is empty');
  return track;
}

// --- A small MP4 reader: the first sound track's AAC packets, from a plain or a fragmented file.

interface Box {
  type: string;
  start: number; // of the header
  body: number; // of the contents
  end: number;
}

function boxes(d: DataView, from: number, to: number): Box[] {
  const out: Box[] = [];
  let at = from;
  while (at + 8 <= to) {
    let size = d.getUint32(at);
    const type = String.fromCharCode(d.getUint8(at + 4), d.getUint8(at + 5), d.getUint8(at + 6), d.getUint8(at + 7));
    let body = at + 8;
    if (size === 1) {
      size = Number(d.getBigUint64(at + 8));
      body += 8;
    } else if (size === 0) size = to - at;
    if (size < 8 || at + size > to) {
      // A box cut short (the recorder's last write): keep what is whole.
      if (type === 'mdat') out.push({ type, start: at, body, end: to });
      break;
    }
    out.push({ type, start: at, body, end: at + size });
    at += size;
  }
  return out;
}

const child = (d: DataView, b: Box | undefined, type: string, skip = 0) =>
  b ? boxes(d, b.body + skip, b.end).find((c) => c.type === type) : undefined;
const path = (d: DataView, b: Box | undefined, ...types: string[]) => types.reduce((at, t) => child(d, at, t), b);

/** An MPEG-4 descriptor's length: up to four bytes of seven bits. */
function descriptor(d: DataView, at: number) {
  const tag = d.getUint8(at++);
  let len = 0;
  for (let i = 0; i < 4; i++) {
    const b = d.getUint8(at++);
    len = (len << 7) | (b & 0x7f);
    if (!(b & 0x80)) break;
  }
  return { tag, len, body: at };
}

function audioSpecificConfig(bytes: Uint8Array, d: DataView, esds: Box): Uint8Array {
  let at = esds.body + 4; // version and flags
  const es = descriptor(d, at);
  if (es.tag !== 0x03) throw new Error('Bad esds');
  at = es.body + 2;
  const flags = d.getUint8(at++);
  if (flags & 0x80) at += 2;
  if (flags & 0x40) at += 1 + d.getUint8(at);
  if (flags & 0x20) at += 2;
  const dc = descriptor(d, at);
  if (dc.tag !== 0x04) throw new Error('Bad esds');
  const ds = descriptor(d, dc.body + 13);
  if (ds.tag !== 0x05) throw new Error('No AudioSpecificConfig');
  return bytes.slice(ds.body, ds.body + ds.len);
}

const AAC_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];

function readAsc(asc: Uint8Array) {
  let bit = 0;
  const read = (n: number) => {
    let v = 0;
    for (let i = 0; i < n; i++, bit++) v = (v << 1) | ((asc[bit >> 3] >> (7 - (bit & 7))) & 1);
    return v;
  };
  if (read(5) === 31) read(6);
  const fi = read(4);
  const sampleRate = fi === 15 ? read(24) : AAC_RATES[fi];
  return { sampleRate, numberOfChannels: read(4) };
}

export function demuxAac(bytes: Uint8Array): AacTrack {
  const d = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const top = boxes(d, 0, bytes.length);
  const moov = top.find((b) => b.type === 'moov');
  if (!moov) throw new Error('No moov');
  const trak = boxes(d, moov.body, moov.end).find((t) => {
    const hdlr = path(d, t, 'mdia', 'hdlr');
    return hdlr && d.getUint32(hdlr.body + 8) === 0x736f756e; // 'soun'
  });
  if (!trak) throw new Error('No sound track');
  const trackId = (() => {
    const tkhd = child(d, trak, 'tkhd')!;
    return d.getUint32(tkhd.body + (d.getUint8(tkhd.body) === 1 ? 20 : 12));
  })();
  const mdhd = path(d, trak, 'mdia', 'mdhd')!;
  const timescale = d.getUint32(mdhd.body + (d.getUint8(mdhd.body) === 1 ? 20 : 12));
  const stbl = path(d, trak, 'mdia', 'minf', 'stbl')!;
  const stsd = child(d, stbl, 'stsd')!;
  const entry = boxes(d, stsd.body + 8, stsd.end)[0];
  if (!entry || (entry.type !== 'mp4a' && entry.type !== 'enca')) throw new Error(`Not AAC (${entry?.type})`);
  const version = d.getUint16(entry.body + 8);
  const esds = child(d, entry, 'esds', 28 + (version === 1 ? 16 : version === 2 ? 36 : 0));
  if (!esds) throw new Error('No esds');
  const description = audioSpecificConfig(bytes, d, esds);

  const us = (t: number) => (t / timescale) * 1e6;
  const raw: { offset: number; size: number; time: number; duration: number }[] = [];

  // Samples listed in the moov (a file written all at once).
  const stsz = child(d, stbl, 'stsz');
  const count = stsz ? d.getUint32(stsz.body + 8) : 0;
  if (stsz && count) {
    const fixed = d.getUint32(stsz.body + 4);
    const sizes = Array.from({ length: count }, (_, i) => fixed || d.getUint32(stsz.body + 12 + i * 4));
    const stts = child(d, stbl, 'stts')!;
    const durations: number[] = [];
    for (let i = 0, n = d.getUint32(stts.body + 4); i < n; i++) {
      const c = d.getUint32(stts.body + 8 + i * 8);
      const delta = d.getUint32(stts.body + 12 + i * 8);
      for (let k = 0; k < c; k++) durations.push(delta);
    }
    const stco = child(d, stbl, 'stco');
    const co64 = child(d, stbl, 'co64');
    const chunks = stco ?? co64!;
    const chunkCount = d.getUint32(chunks.body + 4);
    const chunkOffset = (i: number) =>
      stco ? d.getUint32(stco.body + 8 + i * 4) : Number(d.getBigUint64(co64!.body + 8 + i * 8));
    const stsc = child(d, stbl, 'stsc')!;
    const runs = Array.from({ length: d.getUint32(stsc.body + 4) }, (_, i) => ({
      first: d.getUint32(stsc.body + 8 + i * 12) - 1,
      per: d.getUint32(stsc.body + 12 + i * 12),
    }));
    let s = 0;
    let time = 0;
    for (let c = 0; c < chunkCount && s < count; c++) {
      const per = [...runs].reverse().find((r) => r.first <= c)?.per ?? 1;
      let offset = chunkOffset(c);
      for (let k = 0; k < per && s < count; k++, s++) {
        const duration = durations[s] ?? durations[durations.length - 1] ?? 1024;
        raw.push({ offset, size: sizes[s], time, duration });
        offset += sizes[s];
        time += duration;
      }
    }
  }

  // Samples in fragments (a file written as it records).
  const trex = (() => {
    const mvex = child(d, moov, 'mvex');
    const t = mvex && boxes(d, mvex.body, mvex.end).find((b) => b.type === 'trex' && d.getUint32(b.body + 4) === trackId);
    return t ? { duration: d.getUint32(t.body + 12), size: d.getUint32(t.body + 16) } : { duration: 1024, size: 0 };
  })();
  let fragTime = 0;
  for (const moof of top.filter((b) => b.type === 'moof')) {
    for (const traf of boxes(d, moof.body, moof.end).filter((b) => b.type === 'traf')) {
      const tfhd = child(d, traf, 'tfhd');
      if (!tfhd || d.getUint32(tfhd.body + 4) !== trackId) continue;
      const hf = d.getUint32(tfhd.body) & 0xffffff;
      let at = tfhd.body + 8;
      let base = moof.start;
      if (hf & 0x1) {
        base = Number(d.getBigUint64(at));
        at += 8;
      }
      if (hf & 0x2) at += 4;
      let defDuration = trex.duration;
      let defSize = trex.size;
      if (hf & 0x8) {
        defDuration = d.getUint32(at);
        at += 4;
      }
      if (hf & 0x10) defSize = d.getUint32(at);
      const tfdt = child(d, traf, 'tfdt');
      if (tfdt) fragTime = d.getUint8(tfdt.body) === 1 ? Number(d.getBigUint64(tfdt.body + 4)) : d.getUint32(tfdt.body + 4);
      for (const trun of boxes(d, traf.body, traf.end).filter((b) => b.type === 'trun')) {
        const rf = d.getUint32(trun.body) & 0xffffff;
        const n = d.getUint32(trun.body + 4);
        let p = trun.body + 8;
        let offset = base;
        if (rf & 0x1) {
          offset = base + d.getInt32(p);
          p += 4;
        }
        if (rf & 0x4) p += 4;
        for (let i = 0; i < n; i++) {
          let duration = defDuration;
          let size = defSize;
          if (rf & 0x100) {
            duration = d.getUint32(p);
            p += 4;
          }
          if (rf & 0x200) {
            size = d.getUint32(p);
            p += 4;
          }
          if (rf & 0x400) p += 4;
          if (rf & 0x800) p += 4;
          raw.push({ offset, size, time: fragTime, duration });
          offset += size;
          fragTime += duration;
        }
      }
    }
  }

  const valid = raw.filter((r) => r.size > 0 && r.offset + r.size <= bytes.length);
  const t0 = valid.length ? valid[0].time : 0;
  return {
    ...readAsc(description),
    description,
    packets: valid.map((r) => ({
      data: bytes.subarray(r.offset, r.offset + r.size),
      timestamp: Math.round(us(r.time - t0)),
      duration: Math.round(us(r.duration)),
    })),
  };
}
