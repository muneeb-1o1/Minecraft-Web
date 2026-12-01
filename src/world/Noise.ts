// Seedable Perlin Noise Generator and deterministic spatial hashes for 2D/3D terrain & structures

export function hash2DInt(ix: number, iz: number, seed: number = 0): number {
  let h = (seed | 0) ^ 0x9e3779b9;
  h = Math.imul(h ^ (ix | 0), 0x85ebca6b);
  h = Math.imul(h ^ (iz | 0), 0xc2b2ae35);
  h ^= h >>> 16;
  h = Math.imul(h, 0x27d4eb2f);
  h ^= h >>> 15;
  return h >>> 0;
}

export function hash3DInt(ix: number, iy: number, iz: number, seed: number = 0): number {
  let h = (seed | 0) ^ 0x9e3779b9;
  h = Math.imul(h ^ (ix | 0), 0x85ebca6b);
  h = Math.imul(h ^ (iy | 0), 0xc2b2ae35);
  h = Math.imul(h ^ (iz | 0), 0x27d4eb2f);
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  return h >>> 0;
}

// Fast deterministic [0, 1) float hashes for structure & feature placement
export function hash2D(ix: number, iz: number, seed: number = 0): number {
  return hash2DInt(ix, iz, seed) / 4294967296;
}

export function hash3D(ix: number, iy: number, iz: number, seed: number = 0): number {
  return hash3DInt(ix, iy, iz, seed) / 4294967296;
}

export class PerlinNoise {
  private p: Uint8Array = new Uint8Array(512);

  constructor(seed: number = 1337) {
    this.init(seed);
  }

  public init(seed: number) {
    for (let i = 0; i < 256; i++) {
      this.p[i] = i;
    }

    // Shuffle using deterministic Park-Miller LCG (zero GC allocations)
    let s = Math.floor(Math.abs(seed)) % 2147483647;
    if (s <= 0) s = 1337;

    for (let i = 255; i > 0; i--) {
      s = (s * 16807) % 2147483647;
      const j = s % (i + 1);
      const tmp = this.p[i];
      this.p[i] = this.p[j];
      this.p[j] = tmp;
    }

    for (let i = 0; i < 256; i++) {
      this.p[i + 256] = this.p[i];
    }
  }

  public static hash2D(ix: number, iz: number, seed: number = 0): number {
    return hash2D(ix, iz, seed);
  }

  public static hash3D(ix: number, iy: number, iz: number, seed: number = 0): number {
    return hash3D(ix, iy, iz, seed);
  }

  private fade(t: number): number {
    return t * t * t * (t * (t * 6 - 15) + 10);
  }

  private lerp(t: number, a: number, b: number): number {
    return a + t * (b - a);
  }

  private grad2D(hash: number, x: number, y: number): number {
    const h = hash & 7;
    const u = h < 4 ? x : y;
    const v = h < 4 ? y : x;
    return ((h & 1) === 0 ? u : -u) + ((h & 2) === 0 ? v : -v);
  }

  private grad3D(hash: number, x: number, y: number, z: number): number {
    const h = hash & 15;
    const u = h < 8 ? x : y;
    const v = h < 4 ? y : (h === 12 || h === 14 ? x : z);
    return ((h & 1) === 0 ? u : -u) + ((h & 2) === 0 ? v : -v);
  }

  public noise2D(x: number, y: number): number {
    const fx = Math.floor(x);
    const fy = Math.floor(y);
    const X = fx & 255;
    const Y = fy & 255;

    const xf = x - fx;
    const yf = y - fy;

    const u = this.fade(xf);
    const v = this.fade(yf);

    const A = this.p[X] + Y;
    const B = this.p[X + 1] + Y;

    return this.lerp(
      v,
      this.lerp(u, this.grad2D(this.p[A], xf, yf), this.grad2D(this.p[B], xf - 1, yf)),
      this.lerp(u, this.grad2D(this.p[A + 1], xf, yf - 1), this.grad2D(this.p[B + 1], xf - 1, yf - 1))
    );
  }

  public noise3D(x: number, y: number, z: number): number {
    const fx = Math.floor(x);
    const fy = Math.floor(y);
    const fz = Math.floor(z);
    const X = fx & 255;
    const Y = fy & 255;
    const Z = fz & 255;

    const xf = x - fx;
    const yf = y - fy;
    const zf = z - fz;

    const u = this.fade(xf);
    const v = this.fade(yf);
    const w = this.fade(zf);

    const A = this.p[X] + Y;
    const AA = this.p[A] + Z;
    const AB = this.p[A + 1] + Z;
    const B = this.p[X + 1] + Y;
    const BA = this.p[B] + Z;
    const BB = this.p[B + 1] + Z;

    return this.lerp(
      w,
      this.lerp(
        v,
        this.lerp(u, this.grad3D(this.p[AA], xf, yf, zf), this.grad3D(this.p[BA], xf - 1, yf, zf)),
        this.lerp(u, this.grad3D(this.p[AB], xf, yf - 1, zf), this.grad3D(this.p[BB], xf - 1, yf - 1, zf))
      ),
      this.lerp(
        v,
        this.lerp(u, this.grad3D(this.p[AA + 1], xf, yf, zf - 1), this.grad3D(this.p[BA + 1], xf - 1, yf, zf - 1)),
        this.lerp(u, this.grad3D(this.p[AB + 1], xf, yf - 1, zf - 1), this.grad3D(this.p[BB + 1], xf - 1, yf - 1, zf - 1))
      )
    );
  }

  // Fractal Brownian Motion for rich multi-scale landscapes
  public fbm2D(x: number, y: number, octaves: number = 4, persistence: number = 0.5, lacunarity: number = 2.0): number {
    let total = 0;
    let frequency = 1;
    let amplitude = 1;
    let maxValue = 0;

    for (let i = 0; i < octaves; i++) {
      total += this.noise2D(x * frequency, y * frequency) * amplitude;
      maxValue += amplitude;
      amplitude *= persistence;
      frequency *= lacunarity;
    }

    return maxValue > 0 ? total / maxValue : 0;
  }

  public fbm3D(x: number, y: number, z: number, octaves: number = 3, persistence: number = 0.5, lacunarity: number = 2.0): number {
    let total = 0;
    let frequency = 1;
    let amplitude = 1;
    let maxValue = 0;

    for (let i = 0; i < octaves; i++) {
      total += this.noise3D(x * frequency, y * frequency, z * frequency) * amplitude;
      maxValue += amplitude;
      amplitude *= persistence;
      frequency *= lacunarity;
    }

    return maxValue > 0 ? total / maxValue : 0;
  }

  // Ridged multifractal 2D noise in [0, 1] for mountain crests and deep canyons
  public ridged2D(
    x: number,
    y: number,
    octaves: number = 4,
    persistence: number = 0.5,
    lacunarity: number = 2.0
  ): number {
    let total = 0;
    let frequency = 1;
    let amplitude = 1;
    let maxValue = 0;
    let weight = 1;

    for (let i = 0; i < octaves; i++) {
      let signal = 1.0 - Math.abs(this.noise2D(x * frequency, y * frequency));
      if (signal < 0) signal = 0;
      signal = signal * signal * weight;
      weight = Math.max(0, Math.min(1, signal * 2.0));

      total += signal * amplitude;
      maxValue += amplitude;
      amplitude *= persistence;
      frequency *= lacunarity;
    }

    return maxValue > 0 ? total / maxValue : 0;
  }
}
