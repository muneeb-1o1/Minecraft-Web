/**
 * Deterministic 32-bit Mulberry32 pseudo-random number generator.
 * Allows world-seeded mob spawning, weather cadence, and reproducible tests.
 */
export function hashRngSeed(seed: number | string): number {
  if (typeof seed === 'number') {
    if (!Number.isFinite(seed)) return 0x7bc3a9f1;
    return (Math.floor(seed) >>> 0) || 0x9e3779b9;
  }
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) || 0x9e3779b9;
}

export class SeededRng {
  private state: number;

  constructor(seed: number | string = 2026) {
    this.state = hashRngSeed(seed);
  }

  public getState(): number {
    return this.state >>> 0;
  }

  public setState(state: number): void {
    this.state = (Math.floor(state) >>> 0);
  }

  public reset(seed: number | string): void {
    this.state = hashRngSeed(seed);
  }

  /** Returns a float in [0, 1). */
  public next(): number {
    let t = (this.state = (this.state + 0x6d2b79f5) | 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Returns an integer in [minInclusive, maxExclusive). */
  public int(minInclusive: number, maxExclusive: number): number {
    const lo = Math.ceil(minInclusive);
    const hi = Math.floor(maxExclusive);
    if (hi <= lo) return lo;
    return lo + Math.floor(this.next() * (hi - lo));
  }

  /** Returns a float in [min, max). */
  public range(min: number, max: number): number {
    if (max <= min) return min;
    return min + this.next() * (max - min);
  }

  public chance(probability: number): boolean {
    if (probability <= 0) return false;
    if (probability >= 1) return true;
    return this.next() < probability;
  }

  public pick<T>(items: readonly T[]): T | undefined {
    if (items.length === 0) return undefined;
    return items[this.int(0, items.length)];
  }

  public fork(salt: number | string): SeededRng {
    const saltHash = hashRngSeed(salt);
    let mixed = (this.state ^ saltHash) | 0;
    mixed = Math.imul(mixed ^ (mixed >>> 16), 0x45d9f3b);
    mixed = Math.imul(mixed ^ (mixed >>> 16), 0x45d9f3b);
    mixed ^= mixed >>> 16;
    return new SeededRng((mixed >>> 0) || 1);
  }
}
