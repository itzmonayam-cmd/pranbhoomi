export interface Prng {
  next(): number;
  nextInt(minInclusive: number, maxInclusive: number): number;
  chance(probability: number): boolean;
  pick<T>(items: readonly T[]): T;
  getState(): number;
}

export function createMulberry32(seed: number): Prng {
  let state = seed >>> 0;
  if (state === 0) {
    state = 0x6d2b79f5;
  }

  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const nextInt = (minInclusive: number, maxInclusive: number): number => {
    const min = Math.ceil(minInclusive);
    const max = Math.floor(maxInclusive);
    if (max <= min) return min;
    return min + Math.floor(next() * (max - min + 1));
  };

  const chance = (probability: number): boolean => {
    if (probability <= 0) return false;
    if (probability >= 1) return true;
    return next() < probability;
  };

  const pick = <T>(items: readonly T[]): T => {
    if (items.length === 0) {
      throw new Error('Cannot pick from an empty array');
    }
    const idx = Math.floor(next() * items.length);
    return items[Math.min(idx, items.length - 1)];
  };

  const getState = (): number => state >>> 0;

  return {
    next,
    nextInt,
    chance,
    pick,
    getState
  };
}
