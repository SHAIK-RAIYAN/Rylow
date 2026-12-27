// Pure audio helpers shared by the engine worker and its tests (plain JS, see framing.js).

export const SAMPLE_RATE = 16000;

/**
 * Joins VAD speech segments into decode groups of at most `maxSec` seconds, each padded
 * by `padSec` on both sides. Gaps between segments inside one group are kept so the
 * model hears natural pauses.
 * @param {Array<[number, number]>} segs sample ranges [start, end)
 * @param {number} total number of samples in the clip
 * @returns {Array<[number, number]>}
 */
export function groupSegments(segs, total, maxSec = 28, padSec = 0.25) {
  const pad = Math.round(padSec * SAMPLE_RATE);
  const max = maxSec * SAMPLE_RATE;
  /** @type {Array<[number, number]>} */
  const groups = [];
  for (const [s, e] of segs) {
    const last = groups[groups.length - 1];
    if (last && e - last[0] <= max) last[1] = e;
    else groups.push([s, e]);
  }
  return groups.map(([s, e]) => [Math.max(0, s - pad), Math.min(total, e + pad)]);
}

/** Root-mean-square of s16 samples scaled to 0..1 (for the mic meter). */
export function rms(pcm) {
  if (pcm.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < pcm.length; i++) {
    const v = pcm[i] / 32768;
    sum += v * v;
  }
  return Math.sqrt(sum / pcm.length);
}
