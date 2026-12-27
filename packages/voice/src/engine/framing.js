// Length-prefixed message framing for the engine child process (stdio pipes).
//
// Frame: 4 bytes little-endian payload length, 1 byte type, payload.
//   type 1: UTF-8 JSON control message
//   type 2: audio, 16 kHz mono s16le samples
//
// This file is plain JavaScript on purpose: the worker runs under Node's type
// stripping straight from source in development, and a .js file with a .d.ts is
// the one form that both Node and tsc resolve through the same `./framing.js` import.

export const FRAME_JSON = 1;
export const FRAME_AUDIO = 2;
export const MAX_FRAME = 16 * 1024 * 1024;

/** @param {number} type @param {Uint8Array} payload */
export function encodeFrame(type, payload) {
  const out = Buffer.allocUnsafe(5 + payload.length);
  out.writeUInt32LE(payload.length, 0);
  out[4] = type;
  out.set(payload, 5);
  return out;
}

/** @param {unknown} message */
export function encodeJson(message) {
  return encodeFrame(FRAME_JSON, Buffer.from(JSON.stringify(message), "utf8"));
}

/** @param {Int16Array} pcm */
export function encodeAudio(pcm) {
  return encodeFrame(FRAME_AUDIO, new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength));
}

/** Incremental decoder: push stream chunks, get whole frames back. */
export class FrameDecoder {
  constructor() {
    /** @type {Buffer} */
    this.buf = Buffer.alloc(0);
  }

  /**
   * @param {Uint8Array} chunk
   * @returns {{ type: number, payload: Buffer }[]}
   */
  push(chunk) {
    this.buf = this.buf.length === 0 ? Buffer.from(chunk) : Buffer.concat([this.buf, chunk]);
    const frames = [];
    for (;;) {
      if (this.buf.length < 5) break;
      const len = this.buf.readUInt32LE(0);
      if (len > MAX_FRAME) throw new Error(`frame too large: ${len}`);
      if (this.buf.length < 5 + len) break;
      const type = this.buf[4];
      if (type !== FRAME_JSON && type !== FRAME_AUDIO) throw new Error(`bad frame type: ${type}`);
      frames.push({ type, payload: this.buf.subarray(5, 5 + len) });
      this.buf = this.buf.subarray(5 + len);
    }
    return frames;
  }
}

/** Audio payload (a Buffer view) as an Int16Array copy, aligned for typed array use. */
export function payloadToInt16(payload) {
  const copy = new Uint8Array(payload.length & ~1);
  copy.set(payload.subarray(0, copy.length));
  return new Int16Array(copy.buffer, 0, copy.length >> 1);
}
