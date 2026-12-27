export const SAMPLE_RATE: 16000;
export function groupSegments(
  segs: Array<[number, number]>,
  total: number,
  maxSec?: number,
  padSec?: number,
): Array<[number, number]>;
export function rms(pcm: ArrayLike<number>): number;
