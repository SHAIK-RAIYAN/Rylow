export const FRAME_JSON: 1;
export const FRAME_AUDIO: 2;
export const MAX_FRAME: number;
export function encodeFrame(type: number, payload: Uint8Array): Buffer;
export function encodeJson(message: unknown): Buffer;
export function encodeAudio(pcm: Int16Array): Buffer;
export function payloadToInt16(payload: Uint8Array): Int16Array;
export interface Frame {
  type: number;
  payload: Buffer;
}
export class FrameDecoder {
  buf: Buffer;
  push(chunk: Uint8Array): Frame[];
}
