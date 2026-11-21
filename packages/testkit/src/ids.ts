const CROCKFORD_CHARS = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/**
 * Seeded pseudo-random number generator (Mulberry32) for deterministic tests
 */
export function createSeededRandom(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Creates deterministic ID generator where output is fully reproducible from seed
 */
export function createDeterministicIdGenerator(seed = 42, baseTimestamp = 1700000000000) {
  const rng = createSeededRandom(seed);
  let counter = 0;

  function nextUlid(): string {
    counter++;
    const timestamp = baseTimestamp + counter * 1000;
    let timeStr = "";
    let temp = timestamp;
    for (let i = 9; i >= 0; i--) {
      const mod = temp % 32;
      timeStr = CROCKFORD_CHARS.charAt(mod) + timeStr;
      temp = Math.floor(temp / 32);
    }

    let randStr = "";
    for (let i = 0; i < 16; i++) {
      const idx = Math.floor(rng() * 32);
      randStr += CROCKFORD_CHARS.charAt(idx);
    }

    return timeStr + randStr;
  }

  return {
    nextEventId: () => `evt_${nextUlid()}`,
    nextSessionId: () => `ses_${nextUlid()}`,
    nextAgentId: () => `agt_${nextUlid()}`,
    nextArtifactId: () => `art_${nextUlid()}`,
    nextId: (prefix: string) => `${prefix}_${nextUlid()}`,
  };
}
