import fs from "node:fs";

export interface Wav {
  sampleRate: number;
  channels: number;
  /** Interleaved s16 samples as stored. */
  samples: Int16Array;
}

/** Reads a PCM 16-bit WAV. Tolerates truncated data chunks (streamed files). */
export function parseWav(buf: Buffer): Wav {
  if (
    buf.length < 12 ||
    buf.toString("ascii", 0, 4) !== "RIFF" ||
    buf.toString("ascii", 8, 12) !== "WAVE"
  ) {
    throw new Error("not a WAV file");
  }
  let o = 12;
  let fmt: { channels: number; sampleRate: number; bits: number; format: number } | undefined;
  while (o + 8 <= buf.length) {
    const id = buf.toString("ascii", o, o + 4);
    let size = buf.readUInt32LE(o + 4);
    if (id === "fmt ") {
      fmt = {
        format: buf.readUInt16LE(o + 8),
        channels: buf.readUInt16LE(o + 10),
        sampleRate: buf.readUInt32LE(o + 12),
        bits: buf.readUInt16LE(o + 22),
      };
    } else if (id === "data") {
      if (!fmt) throw new Error("WAV data before fmt chunk");
      if (fmt.format !== 1 || fmt.bits !== 16) throw new Error("only 16-bit PCM WAV is supported");
      if (o + 8 + size > buf.length) size = buf.length - o - 8;
      const n = size >> 1;
      const samples = new Int16Array(n);
      for (let i = 0; i < n; i++) samples[i] = buf.readInt16LE(o + 8 + i * 2);
      return { sampleRate: fmt.sampleRate, channels: fmt.channels, samples };
    }
    o += 8 + size + (size & 1);
  }
  throw new Error("WAV has no data chunk");
}

export function readWavFile(file: string): Wav {
  return parseWav(fs.readFileSync(file));
}

export function encodeWav(samples: Int16Array, sampleRate = 16000): Buffer {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0);
  h.writeUInt32LE(36 + samples.length * 2, 4);
  h.write("WAVEfmt ", 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(sampleRate, 24);
  h.writeUInt32LE(sampleRate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36);
  h.writeUInt32LE(samples.length * 2, 40);
  return Buffer.concat([h, Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength)]);
}

/** Mono 16 kHz s16 from any PCM16 WAV (average channels, linear resample). */
export function toMono16k(w: Wav): Int16Array {
  const frames = Math.floor(w.samples.length / w.channels);
  const mono = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let s = 0;
    for (let c = 0; c < w.channels; c++) s += w.samples[i * w.channels + c] as number;
    mono[i] = s / w.channels;
  }
  if (w.sampleRate === 16000) return Int16Array.from(mono, (v) => Math.round(v));
  const ratio = w.sampleRate / 16000;
  const n = Math.floor(frames / ratio);
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const f = pos - i0;
    const a = mono[i0] as number;
    const b = mono[Math.min(i0 + 1, frames - 1)] as number;
    out[i] = Math.round(a + (b - a) * f);
  }
  return out;
}
