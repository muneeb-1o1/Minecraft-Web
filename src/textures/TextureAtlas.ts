import * as THREE from 'three';
import { TextureIndex, Block, ItemId, BLOCK_DEFS, ITEM_DEFS } from '../world/BlockTypes';
import { hash2D } from '../world/Noise';

type RGBA = [number, number, number, number];

function clampByte(n: number): number {
  return n < 0 ? 0 : n > 255 ? 255 : Math.round(n);
}

function clamp01(n: number): number {
  return n < 0 ? 0 : n > 1 ? 1 : n;
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.startsWith('#') ? hex.slice(1) : hex;
  const num = parseInt(clean, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function parseColor(col: string): RGBA {
  if (col.startsWith('#')) {
    const [r, g, b] = hexToRgb(col);
    return [r, g, b, 255];
  }
  const match = col.match(/rgba?\(([^)]+)\)/i);
  if (match) {
    const parts = match[1].split(',').map((p) => parseFloat(p.trim()));
    return [
      clampByte(parts[0] ?? 0),
      clampByte(parts[1] ?? 0),
      clampByte(parts[2] ?? 0),
      parts[3] !== undefined ? clampByte(parts[3] * 255) : 255
    ];
  }
  return [0, 0, 0, 255];
}

function lerpColor(a: string, b: string, t: number): string {
  const [ar, ag, ab] = hexToRgb(a);
  const [br, bg, bb] = hexToRgb(b);
  const r = clampByte(ar + (br - ar) * t);
  const g = clampByte(ag + (bg - ag) * t);
  const bl = clampByte(ab + (bb - ab) * t);
  return `rgb(${r},${g},${bl})`;
}

function shadeHex(hex: string, factor: number): string {
  const [r, g, b] = hexToRgb(hex);
  return `rgb(${clampByte(r * factor)},${clampByte(g * factor)},${clampByte(b * factor)})`;
}

export class TextureAtlas {
  public static readonly ATLAS_SIZE = 512;
  public static readonly TILE_SIZE = 32;
  public static readonly TILES_PER_ROW = TextureAtlas.ATLAS_SIZE / TextureAtlas.TILE_SIZE; // 16

  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private normalCanvas: HTMLCanvasElement;
  private normalCtx: CanvasRenderingContext2D;
  private roughnessCanvas: HTMLCanvasElement;
  private roughnessCtx: CanvasRenderingContext2D;
  private emissiveCanvas: HTMLCanvasElement;
  private emissiveCtx: CanvasRenderingContext2D;
  private metalnessCanvas: HTMLCanvasElement;
  private metalnessCtx: CanvasRenderingContext2D;

  public texture: THREE.CanvasTexture;
  public normalTexture: THREE.CanvasTexture;
  public roughnessTexture: THREE.CanvasTexture;
  public emissiveTexture: THREE.CanvasTexture;
  public metalnessTexture: THREE.CanvasTexture;
  public crackTexture: THREE.CanvasTexture;

  private iconCache: Map<number, string> = new Map();
  private heightBuffer: Float32Array = new Float32Array(
    TextureAtlas.ATLAS_SIZE * TextureAtlas.ATLAS_SIZE
  );
  private roughnessBuffer: Float32Array = new Float32Array(
    TextureAtlas.ATLAS_SIZE * TextureAtlas.ATLAS_SIZE
  );
  private metalnessBuffer: Float32Array = new Float32Array(
    TextureAtlas.ATLAS_SIZE * TextureAtlas.ATLAS_SIZE
  );
  private emissiveBuffer: Uint8ClampedArray = new Uint8ClampedArray(
    TextureAtlas.ATLAS_SIZE * TextureAtlas.ATLAS_SIZE * 4
  );

  // Cache 16x16 RGBA pixel buffers for standalone items so extruded geometry works consistently
  private itemGridCache: Map<number, Uint8ClampedArray> = new Map();

  constructor() {
    if (typeof document === 'undefined') {
      this.canvas = {} as HTMLCanvasElement;
      this.ctx = {} as CanvasRenderingContext2D;
      this.normalCanvas = {} as HTMLCanvasElement;
      this.normalCtx = {} as CanvasRenderingContext2D;
      this.roughnessCanvas = {} as HTMLCanvasElement;
      this.roughnessCtx = {} as CanvasRenderingContext2D;
      this.emissiveCanvas = {} as HTMLCanvasElement;
      this.emissiveCtx = {} as CanvasRenderingContext2D;
      this.metalnessCanvas = {} as HTMLCanvasElement;
      this.metalnessCtx = {} as CanvasRenderingContext2D;

      this.texture = new THREE.CanvasTexture(this.canvas);
      this.normalTexture = new THREE.CanvasTexture(this.normalCanvas);
      this.roughnessTexture = new THREE.CanvasTexture(this.roughnessCanvas);
      this.emissiveTexture = new THREE.CanvasTexture(this.emissiveCanvas);
      this.metalnessTexture = new THREE.CanvasTexture(this.metalnessCanvas);
      this.crackTexture = new THREE.CanvasTexture(this.canvas);
      return;
    }

    const size = TextureAtlas.ATLAS_SIZE;
    this.canvas = document.createElement('canvas');
    this.canvas.width = size;
    this.canvas.height = size;
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true })!;
    this.ctx.imageSmoothingEnabled = false;

    this.normalCanvas = document.createElement('canvas');
    this.normalCanvas.width = size;
    this.normalCanvas.height = size;
    this.normalCtx = this.normalCanvas.getContext('2d', { willReadFrequently: true })!;
    this.normalCtx.imageSmoothingEnabled = false;

    this.roughnessCanvas = document.createElement('canvas');
    this.roughnessCanvas.width = size;
    this.roughnessCanvas.height = size;
    this.roughnessCtx = this.roughnessCanvas.getContext('2d', { willReadFrequently: true })!;
    this.roughnessCtx.imageSmoothingEnabled = false;

    this.emissiveCanvas = document.createElement('canvas');
    this.emissiveCanvas.width = size;
    this.emissiveCanvas.height = size;
    this.emissiveCtx = this.emissiveCanvas.getContext('2d', { willReadFrequently: true })!;
    this.emissiveCtx.imageSmoothingEnabled = false;

    this.metalnessCanvas = document.createElement('canvas');
    this.metalnessCanvas.width = size;
    this.metalnessCanvas.height = size;
    this.metalnessCtx = this.metalnessCanvas.getContext('2d', { willReadFrequently: true })!;
    this.metalnessCtx.imageSmoothingEnabled = false;

    this.heightBuffer.fill(0.5);
    this.roughnessBuffer.fill(0.85);
    this.metalnessBuffer.fill(0.0);
    this.emissiveBuffer.fill(0);

    this.generateAllTextures();
    this.buildNormalRoughnessEmissiveMaps();

    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.magFilter = THREE.NearestFilter;
    this.texture.minFilter = THREE.NearestMipmapLinearFilter;
    this.texture.generateMipmaps = true;
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.needsUpdate = true;

    this.normalTexture = new THREE.CanvasTexture(this.normalCanvas);
    this.normalTexture.magFilter = THREE.NearestFilter;
    this.normalTexture.minFilter = THREE.NearestMipmapLinearFilter;
    this.normalTexture.generateMipmaps = true;
    this.normalTexture.colorSpace = THREE.NoColorSpace;
    this.normalTexture.needsUpdate = true;

    this.roughnessTexture = new THREE.CanvasTexture(this.roughnessCanvas);
    this.roughnessTexture.magFilter = THREE.NearestFilter;
    this.roughnessTexture.minFilter = THREE.NearestMipmapLinearFilter;
    this.roughnessTexture.generateMipmaps = true;
    this.roughnessTexture.colorSpace = THREE.NoColorSpace;
    this.roughnessTexture.needsUpdate = true;

    this.emissiveTexture = new THREE.CanvasTexture(this.emissiveCanvas);
    this.emissiveTexture.magFilter = THREE.NearestFilter;
    this.emissiveTexture.minFilter = THREE.NearestMipmapLinearFilter;
    this.emissiveTexture.generateMipmaps = true;
    this.emissiveTexture.colorSpace = THREE.SRGBColorSpace;
    this.emissiveTexture.needsUpdate = true;

    this.metalnessTexture = new THREE.CanvasTexture(this.metalnessCanvas);
    this.metalnessTexture.magFilter = THREE.NearestFilter;
    this.metalnessTexture.minFilter = THREE.NearestMipmapLinearFilter;
    this.metalnessTexture.generateMipmaps = true;
    this.metalnessTexture.colorSpace = THREE.NoColorSpace;
    this.metalnessTexture.needsUpdate = true;

    this.crackTexture = this.createCrackTexture();
  }

  public setAnisotropy(anisotropy: number) {
    const level = Math.max(1, Math.min(16, Math.round(anisotropy)));
    for (const tex of [
      this.texture,
      this.normalTexture,
      this.roughnessTexture,
      this.emissiveTexture,
      this.metalnessTexture
    ]) {
      if (tex && tex.anisotropy !== level) {
        tex.anisotropy = level;
      }
    }
  }

  // Water/lava/portal animation is GPU-shader-driven; kept as a fast no-op for API compatibility
  public update(_dt: number, _timeSeconds: number) {
    // Intentionally no-op: no per-frame CPU canvas redraws
  }

  // Analytical water caustics intensity calculator for underwater world points
  public static calculateCaustics(wx: number, wy: number, wz: number, time: number): number {
    if (wy > 30.5) return 0.0;
    const depth = 30.5 - wy;
    const depthFade = Math.max(0.1, Math.min(1.0, 1.0 - depth / 20.0));
    const p1x = wx * 1.2 + time * 0.55;
    const p1z = wz * 1.2 + time * 0.38;
    const p2x = wx * 1.8 - time * 0.45;
    const p2z = wz * 1.8 - time * 0.62;
    const w1 =
      Math.sin(p1x + Math.sin(p1z * 1.4 + time * 0.9)) *
      Math.cos(p1z + Math.cos(p1x * 1.2 - time * 0.8));
    const w2 =
      Math.sin(p2x - Math.cos(p2z * 1.3 - time * 0.95)) *
      Math.cos(p2z + Math.sin(p2x * 1.5 + time * 1.15));
    const caustPattern = Math.pow(Math.max(0, Math.min(1, (w1 + w2) * 0.5 + 0.5)), 2.8);
    return caustPattern * depthFade;
  }

  // Helper to convert index to UV coordinates [uMin, vMin, uMax, vMax]
  public static getUV(index: number): [number, number, number, number] {
    const tileU = (index % TextureAtlas.TILES_PER_ROW) * TextureAtlas.TILE_SIZE;
    const tileV = Math.floor(index / TextureAtlas.TILES_PER_ROW) * TextureAtlas.TILE_SIZE;

    // Slight half-texel inset avoids mipmap bleed across tile edges while keeping exact [0..1] tile orientation
    const uMin = tileU / TextureAtlas.ATLAS_SIZE;
    const uMax = (tileU + TextureAtlas.TILE_SIZE) / TextureAtlas.ATLAS_SIZE;
    const vMax = 1 - tileV / TextureAtlas.ATLAS_SIZE;
    const vMin = 1 - (tileV + TextureAtlas.TILE_SIZE) / TextureAtlas.ATLAS_SIZE;

    return [uMin, vMin, uMax, vMax];
  }

  private setTileHeight(tileIndex: number, px: number, py: number, h: number) {
    if (px < 0 || px >= 32 || py < 0 || py >= 32) return;
    const ox = (tileIndex % TextureAtlas.TILES_PER_ROW) * TextureAtlas.TILE_SIZE;
    const oy = Math.floor(tileIndex / TextureAtlas.TILES_PER_ROW) * TextureAtlas.TILE_SIZE;
    this.heightBuffer[(oy + py) * TextureAtlas.ATLAS_SIZE + (ox + px)] = clamp01(h);
  }

  private setTileRoughness(tileIndex: number, px: number, py: number, r: number) {
    if (px < 0 || px >= 32 || py < 0 || py >= 32) return;
    const ox = (tileIndex % TextureAtlas.TILES_PER_ROW) * TextureAtlas.TILE_SIZE;
    const oy = Math.floor(tileIndex / TextureAtlas.TILES_PER_ROW) * TextureAtlas.TILE_SIZE;
    this.roughnessBuffer[(oy + py) * TextureAtlas.ATLAS_SIZE + (ox + px)] = clamp01(r);
  }

  private fillTileRoughness(tileIndex: number, r: number) {
    const ox = (tileIndex % TextureAtlas.TILES_PER_ROW) * TextureAtlas.TILE_SIZE;
    const oy = Math.floor(tileIndex / TextureAtlas.TILES_PER_ROW) * TextureAtlas.TILE_SIZE;
    const v = clamp01(r);
    for (let py = 0; py < 32; py++) {
      const rowOffset = (oy + py) * TextureAtlas.ATLAS_SIZE + ox;
      for (let px = 0; px < 32; px++) {
        this.roughnessBuffer[rowOffset + px] = v;
      }
    }
  }

  private setTileMetalness(tileIndex: number, px: number, py: number, m: number) {
    if (px < 0 || px >= 32 || py < 0 || py >= 32) return;
    const ox = (tileIndex % TextureAtlas.TILES_PER_ROW) * TextureAtlas.TILE_SIZE;
    const oy = Math.floor(tileIndex / TextureAtlas.TILES_PER_ROW) * TextureAtlas.TILE_SIZE;
    this.metalnessBuffer[(oy + py) * TextureAtlas.ATLAS_SIZE + (ox + px)] = clamp01(m);
  }

  private fillTileMetalness(tileIndex: number, m: number) {
    const ox = (tileIndex % TextureAtlas.TILES_PER_ROW) * TextureAtlas.TILE_SIZE;
    const oy = Math.floor(tileIndex / TextureAtlas.TILES_PER_ROW) * TextureAtlas.TILE_SIZE;
    const v = clamp01(m);
    for (let py = 0; py < 32; py++) {
      const rowOffset = (oy + py) * TextureAtlas.ATLAS_SIZE + ox;
      for (let px = 0; px < 32; px++) {
        this.metalnessBuffer[rowOffset + px] = v;
      }
    }
  }

  private setTileEmissive(tileIndex: number, px: number, py: number, r: number, g: number, b: number, a: number = 255) {
    if (px < 0 || px >= 32 || py < 0 || py >= 32) return;
    const ox = (tileIndex % TextureAtlas.TILES_PER_ROW) * TextureAtlas.TILE_SIZE;
    const oy = Math.floor(tileIndex / TextureAtlas.TILES_PER_ROW) * TextureAtlas.TILE_SIZE;
    const idx = ((oy + py) * TextureAtlas.ATLAS_SIZE + (ox + px)) * 4;
    this.emissiveBuffer[idx] = clampByte(r);
    this.emissiveBuffer[idx + 1] = clampByte(g);
    this.emissiveBuffer[idx + 2] = clampByte(b);
    this.emissiveBuffer[idx + 3] = clampByte(a);
  }

  private fillTileEmissiveFromAlbedo(tileIndex: number, intensity: number = 1.0) {
    const ox = (tileIndex % TextureAtlas.TILES_PER_ROW) * TextureAtlas.TILE_SIZE;
    const oy = Math.floor(tileIndex / TextureAtlas.TILES_PER_ROW) * TextureAtlas.TILE_SIZE;
    const img = this.ctx.getImageData(ox, oy, 32, 32).data;
    for (let py = 0; py < 32; py++) {
      for (let px = 0; px < 32; px++) {
        const si = (py * 32 + px) * 4;
        const a = img[si + 3];
        if (a > 10) {
          this.setTileEmissive(
            tileIndex,
            px,
            py,
            img[si] * intensity,
            img[si + 1] * intensity,
            img[si + 2] * intensity,
            a
          );
        }
      }
    }
  }

  private drawTile(
    index: number,
    drawFn: (ctx: CanvasRenderingContext2D, x: number, y: number, tileIndex: number) => void
  ) {
    const x = (index % TextureAtlas.TILES_PER_ROW) * TextureAtlas.TILE_SIZE;
    const y = Math.floor(index / TextureAtlas.TILES_PER_ROW) * TextureAtlas.TILE_SIZE;
    this.ctx.save();
    this.ctx.beginPath();
    this.ctx.rect(x, y, TextureAtlas.TILE_SIZE, TextureAtlas.TILE_SIZE);
    this.ctx.clip();
    drawFn(this.ctx, x, y, index);
    this.ctx.restore();
  }

  private generateAllTextures() {
    const T = TextureAtlas.TILE_SIZE; // 32
    const rnd = (px: number, py: number, seed: number) => hash2D(px, py, seed);

    const fillPixel = (ctx: CanvasRenderingContext2D, x: number, y: number, px: number, py: number, col: string) => {
      ctx.fillStyle = col;
      ctx.fillRect(x + px, y + py, 1, 1);
    };

    const drawNoiseTile = (
      tileIndex: number,
      baseHex: string,
      palette: { threshold: number; color: string; heightOffset?: number }[],
      seed: number,
      roughness: number
    ) => {
      this.drawTile(tileIndex, (ctx, x, y) => {
        ctx.fillStyle = baseHex;
        ctx.fillRect(x, y, T, T);
        this.fillTileRoughness(tileIndex, roughness);
        for (let py = 0; py < T; py++) {
          for (let px = 0; px < T; px++) {
            // Subtle 2x2 macro + 1x1 micro variation for Complementary-style richness
            const macro = rnd(px >> 1, py >> 1, seed + 17);
            const micro = rnd(px, py, seed);
            const r = macro * 0.42 + micro * 0.58;
            let h = 0.5 + (r - 0.5) * 0.25;
            for (const stop of palette) {
              if (r >= stop.threshold) {
                ctx.fillStyle = stop.color;
                ctx.fillRect(x + px, y + py, 1, 1);
                if (stop.heightOffset !== undefined) {
                  h += stop.heightOffset;
                }
                break;
              }
            }
            this.setTileHeight(tileIndex, px, py, h);
            this.setTileRoughness(tileIndex, px, py, roughness + (r - 0.5) * 0.06);
          }
        }
      });
    };

    // Helper: draw dirt directly at (x, y) on a target tileIndex
    const paintDirt = (ctx: CanvasRenderingContext2D, x: number, y: number, tileIndex: number) => {
      ctx.fillStyle = '#7e593c';
      ctx.fillRect(x, y, T, T);
      for (let py = 0; py < T; py++) {
        for (let px = 0; px < T; px++) {
          const macro = rnd(px >> 1, py >> 1, 1011);
          const micro = rnd(px, py, 101);
          const r = macro * 0.4 + micro * 0.6;
          let col = '#7e593c';
          let h = 0.5;
          if (r > 0.84) {
            col = '#4f3521';
            h = 0.36;
          } else if (r > 0.66) {
            col = '#67462d';
            h = 0.44;
          } else if (r < 0.14) {
            col = '#996f4d';
            h = 0.58;
          } else if (r < 0.04) {
            col = '#b0825a';
            h = 0.64;
          } else if (rnd(px, py, 9911) > 0.96) {
            // Tiny stone pebble embedded in soil
            col = '#7b7874';
            h = 0.68;
          }
          ctx.fillStyle = col;
          ctx.fillRect(x + px, y + py, 1, 1);
          this.setTileHeight(tileIndex, px, py, h);
          this.setTileRoughness(tileIndex, px, py, 0.93 + (micro - 0.5) * 0.05);
        }
      }
    };

    // Helper: draw stratified stone directly at (x, y)
    const paintStone = (
      ctx: CanvasRenderingContext2D,
      x: number,
      y: number,
      tileIndex: number,
      seedOffset: number = 0,
      darker: boolean = false
    ) => {
      const base = darker ? '#43464c' : '#7c7e83';
      const dark1 = darker ? '#2a2c32' : '#53565b';
      const dark2 = darker ? '#35383f' : '#67696f';
      const light1 = darker ? '#565961' : '#91949a';
      const light2 = darker ? '#666a74' : '#a7aaaf';
      ctx.fillStyle = base;
      ctx.fillRect(x, y, T, T);

      for (let py = 0; py < T; py++) {
        // Subtle horizontal sedimentary stratification bands + mineral seam
        const strata = Math.sin((py / T) * Math.PI * 4 + seedOffset * 0.3) * 0.09;
        const bedSeam = (py & 7) === 3 ? -0.05 : 0;
        for (let px = 0; px < T; px++) {
          const streak = rnd(px >> 2, py, 303 + seedOffset) * 0.44;
          const micro = rnd(px, py, 607 + seedOffset) * 0.56;
          const v = streak + micro + strata + bedSeam;
          let col = base;
          let h = 0.52;
          let rough = darker ? 0.77 : 0.81;
          if (v > 0.89) {
            col = dark1;
            h = 0.32;
            rough = 0.89;
          } else if (v > 0.7) {
            col = dark2;
            h = 0.43;
            rough = 0.85;
          } else if (v < 0.16) {
            col = light2;
            h = 0.69;
            rough = 0.72;
          } else if (v < 0.33) {
            col = light1;
            h = 0.6;
            rough = 0.76;
          }
          ctx.fillStyle = col;
          ctx.fillRect(x + px, y + py, 1, 1);
          this.setTileHeight(tileIndex, px, py, h);
          this.setTileRoughness(tileIndex, px, py, rough + (micro - 0.5) * 0.06);
        }
      }
    };

    // Helper: wood planks (32x32 crisp bevelled boards with warm woodgrain)
    const paintPlanks = (
      tileIndex: number,
      base: string,
      grainDark: string,
      grainLight: string,
      seam: string,
      highlight: string,
      seed: number
    ) => {
      this.drawTile(tileIndex, (ctx, x, y) => {
        ctx.fillStyle = base;
        ctx.fillRect(x, y, T, T);
        for (let py = 0; py < T; py++) {
          const plankRow = py >> 3; // 4 planks of height 8px
          const inPlankY = py & 7;
          const boardShift = rnd(plankRow, 0, seed + 17);
          for (let px = 0; px < T; px++) {
            const wave = rnd(px >> 2, py, seed + plankRow * 31);
            const fine = rnd(px, py, seed + 500);
            let col = base;
            let h = 0.55;
            let rough = 0.74 + (boardShift - 0.5) * 0.06;

            if (inPlankY === 7) {
              col = seam;
              h = 0.22;
              rough = 0.92;
            } else if (inPlankY === 0) {
              col = highlight;
              h = 0.72;
              rough = 0.68;
            } else if (wave > 0.73 || fine > 0.85) {
              col = grainDark;
              h = 0.45;
              rough = 0.8;
            } else if (wave < 0.24 || (boardShift > 0.62 && wave < 0.36)) {
              col = grainLight;
              h = 0.62;
              rough = 0.7;
            }

            ctx.fillStyle = col;
            ctx.fillRect(x + px, y + py, 1, 1);
            this.setTileHeight(tileIndex, px, py, h);
            this.setTileRoughness(tileIndex, px, py, rough);
          }
        }
        // Staggered vertical plank joints + peg dots
        const joints = [
          { jx: 10, jy: 0 },
          { jx: 24, jy: 8 },
          { jx: 6, jy: 16 },
          { jx: 20, jy: 24 }
        ];
        for (const j of joints) {
          for (let dy = 0; dy < 7; dy++) {
            ctx.fillStyle = seam;
            ctx.fillRect(x + j.jx, y + j.jy + dy, 1, 1);
            this.setTileHeight(tileIndex, j.jx, j.jy + dy, 0.26);
            if (j.jx + 1 < T) {
              ctx.fillStyle = highlight;
              ctx.fillRect(x + j.jx + 1, y + j.jy + dy, 1, 1);
              this.setTileHeight(tileIndex, j.jx + 1, j.jy + dy, 0.66);
            }
          }
        }
      });
    };

    // Helper: log side & log top
    const paintLogSide = (
      tileIndex: number,
      base: string,
      barkDark: string,
      barkDeep: string,
      barkLight: string,
      seed: number
    ) => {
      this.drawTile(tileIndex, (ctx, x, y) => {
        ctx.fillStyle = base;
        ctx.fillRect(x, y, T, T);
        for (let px = 0; px < T; px++) {
          const ridge = Math.sin((px / T) * Math.PI * 8) * 0.5 + 0.5;
          for (let py = 0; py < T; py++) {
            const vStreak = rnd(px, py >> 2, seed);
            const micro = rnd(px, py, seed + 91);
            const score = ridge * 0.4 + vStreak * 0.45 + micro * 0.15;
            let col = base;
            let h = 0.55;
            if (score < 0.28) {
              col = barkDeep;
              h = 0.28;
            } else if (score < 0.46) {
              col = barkDark;
              h = 0.4;
            } else if (score > 0.76) {
              col = barkLight;
              h = 0.72;
            }
            ctx.fillStyle = col;
            ctx.fillRect(x + px, y + py, 1, 1);
            this.setTileHeight(tileIndex, px, py, h);
            this.setTileRoughness(tileIndex, px, py, 0.88 - (h - 0.5) * 0.1);
          }
        }
      });
    };

    const paintLogTop = (
      tileIndex: number,
      barkCol: string,
      outerWood: string,
      innerRing: string,
      heartwood: string
    ) => {
      this.drawTile(tileIndex, (ctx, x, y) => {
        for (let py = 0; py < T; py++) {
          for (let px = 0; px < T; px++) {
            const dx = Math.abs(px - 15.5);
            const dy = Math.abs(py - 15.5);
            const cheb = Math.max(dx, dy);
            const dist = Math.hypot(dx, dy);
            const jitter = (rnd(px, py, 777) - 0.5) * 0.7;
            let col = outerWood;
            let h = 0.55;
            if (cheb >= 13.5) {
              col = barkCol;
              h = 0.68;
            } else if (cheb >= 12.2) {
              col = innerRing;
              h = 0.45;
            } else if (Math.abs((dist + jitter) % 3.2 - 1.6) < 0.45 && dist > 2.5) {
              col = innerRing;
              h = 0.47;
            } else if (dist < 3.0) {
              col = heartwood;
              h = 0.42;
            } else if (rnd(px, py, 778) > 0.82) {
              col = innerRing;
              h = 0.5;
            }
            ctx.fillStyle = col;
            ctx.fillRect(x + px, y + py, 1, 1);
            this.setTileHeight(tileIndex, px, py, h);
            this.setTileRoughness(tileIndex, px, py, 0.82);
          }
        }
      });
    };

    // Helper: leaves with crisp overlapping leaf clusters and cutout pores
    const paintLeaves = (
      tileIndex: number,
      colors: [string, string, string, string],
      seed: number,
      accentPetal?: string
    ) => {
      this.drawTile(tileIndex, (ctx, x, y) => {
        ctx.clearRect(x, y, T, T);
        for (let py = 0; py < T; py++) {
          for (let px = 0; px < T; px++) {
            const cluster = rnd(px >> 1, py >> 1, seed + 13);
            const fine = rnd(px, py, seed);
            const val = cluster * 0.56 + fine * 0.44;
            if (val <= 0.23) {
              this.setTileHeight(tileIndex, px, py, 0.16);
              this.setTileRoughness(tileIndex, px, py, 0.94);
              continue; // transparent pore
            }
            const subBevel = ((px & 1) === 0 && (py & 1) === 0) ? 0.06 : (((px & 1) === 1 && (py & 1) === 1) ? -0.05 : 0);
            const shadeVal = val + subBevel;
            let col = colors[1];
            let h = 0.56;
            let rough = 0.88;
            if (shadeVal > 0.8) {
              col = colors[3];
              h = 0.78;
              rough = 0.82;
            } else if (shadeVal > 0.58) {
              col = colors[2];
              h = 0.66;
              rough = 0.86;
            } else if (shadeVal < 0.37) {
              col = colors[0];
              h = 0.4;
              rough = 0.92;
            }
            if (accentPetal && rnd(px, py, seed + 99) > 0.9) {
              col = accentPetal;
              h = 0.82;
              rough = 0.78;
            }
            ctx.fillStyle = col;
            ctx.fillRect(x + px, y + py, 1, 1);
            this.setTileHeight(tileIndex, px, py, h);
            this.setTileRoughness(tileIndex, px, py, rough);
          }
        }
      });
    };

    // Helper: ore embedded in stone with crystalline/metallic specular facets
    const paintOre = (
      tileIndex: number,
      oreBright: string,
      oreMid: string,
      oreDark: string,
      seed: number,
      rough: number = 0.28,
      emissiveRGB?: [number, number, number],
      metalness: number = 0.0
    ) => {
      this.drawTile(tileIndex, (ctx, x, y) => {
        paintStone(ctx, x, y, tileIndex, seed * 19, false);
        const pockets = [
          [6, 6, 4, 3],
          [19, 5, 5, 4],
          [12, 14, 5, 5],
          [23, 20, 4, 4],
          [5, 22, 5, 4],
          [15, 25, 4, 3]
        ];
        for (let idx = 0; idx < pockets.length; idx++) {
          const [ox, oy, pw, ph] = pockets[idx];
          for (let dy = 0; dy < ph; dy++) {
            for (let dx = 0; dx < pw; dx++) {
              const r = rnd(ox + dx, oy + dy, seed * 73 + idx);
              if (r < 0.22 && (dx === 0 || dy === 0 || dx === pw - 1 || dy === ph - 1)) continue;
              const px = ox + dx;
              const py = oy + dy;
              let col = oreMid;
              let h = 0.78;
              let facetRough = rough;
              if (dx === 0 || dy === 0 || r > 0.72) {
                col = oreBright;
                h = 0.90;
                facetRough = Math.max(0.06, rough * 0.62);
              } else if (dx === pw - 1 || dy === ph - 1 || r < 0.36) {
                col = oreDark;
                h = 0.60;
                facetRough = Math.min(0.88, rough * 1.3);
              }
              ctx.fillStyle = col;
              ctx.fillRect(x + px, y + py, 1, 1);
              this.setTileHeight(tileIndex, px, py, h);
              this.setTileRoughness(tileIndex, px, py, facetRough);
              if (metalness > 0) {
                this.setTileMetalness(tileIndex, px, py, metalness);
              }
              if (emissiveRGB && r > 0.45) {
                this.setTileEmissive(tileIndex, px, py, emissiveRGB[0], emissiveRGB[1], emissiveRGB[2], 255);
              }
            }
          }
        }
      });
    };

    // --- 0: GRASS_TOP ---
    drawNoiseTile(
      TextureIndex.GRASS_TOP,
      '#5b982d',
      [
        { threshold: 0.85, color: '#3b6a1a', heightOffset: -0.14 },
        { threshold: 0.64, color: '#4d8524', heightOffset: -0.06 },
        { threshold: 0.34, color: '#619f31', heightOffset: 0.05 },
        { threshold: 0.14, color: '#75b83f', heightOffset: 0.12 },
        { threshold: 0.0, color: '#8cd14f', heightOffset: 0.18 }
      ],
      202,
      0.88
    );

    // --- 1: GRASS_SIDE ---
    this.drawTile(TextureIndex.GRASS_SIDE, (ctx, x, y) => {
      paintDirt(ctx, x, y, TextureIndex.GRASS_SIDE);
      for (let px = 0; px < T; px++) {
        const overhang = 4 + Math.floor(rnd(px >> 1, 0, 211) * 5);
        for (let py = 0; py < overhang; py++) {
          const r = rnd(px, py, 215);
          let col = '#5b982d';
          let h = 0.68;
          if (py === overhang - 1) {
            col = '#386219';
            h = 0.56;
          } else if (py <= 1 && r > 0.45) {
            col = '#7cc242';
            h = 0.76;
          } else if (r > 0.72) {
            col = '#4c8224';
            h = 0.62;
          }
          ctx.fillStyle = col;
          ctx.fillRect(x + px, y + py, 1, 1);
          this.setTileHeight(TextureIndex.GRASS_SIDE, px, py, h);
          this.setTileRoughness(TextureIndex.GRASS_SIDE, px, py, 0.88);
        }
      }
    });

    // --- 2: DIRT ---
    this.drawTile(TextureIndex.DIRT, (ctx, x, y) => paintDirt(ctx, x, y, TextureIndex.DIRT));

    // --- 3: STONE ---
    this.drawTile(TextureIndex.STONE, (ctx, x, y) => paintStone(ctx, x, y, TextureIndex.STONE, 0));

    // --- 4: COBBLESTONE ---
    this.drawTile(TextureIndex.COBBLESTONE, (ctx, x, y) => {
      ctx.fillStyle = '#383a3f';
      ctx.fillRect(x, y, T, T);
      this.fillTileRoughness(TextureIndex.COBBLESTONE, 0.88);
      for (let py = 0; py < T; py++) {
        for (let px = 0; px < T; px++) {
          this.setTileHeight(TextureIndex.COBBLESTONE, px, py, 0.22);
        }
      }
      const stones = [
        { sx: 1, sy: 1, w: 12, h: 7, col: '#74767b', hi: '#93969b', sh: '#505257' },
        { sx: 15, sy: 1, w: 16, h: 8, col: '#696b70', hi: '#888b90', sh: '#484a4f' },
        { sx: 1, sy: 10, w: 9, h: 9, col: '#7d8085', hi: '#9ba0a6', sh: '#585a60' },
        { sx: 12, sy: 11, w: 11, h: 8, col: '#63656a', hi: '#81848a', sh: '#45474c' },
        { sx: 25, sy: 11, w: 6, h: 9, col: '#727479', hi: '#909399', sh: '#515358' },
        { sx: 1, sy: 21, w: 14, h: 10, col: '#6d6f74', hi: '#8c8f95', sh: '#4a4c51' },
        { sx: 17, sy: 21, w: 14, h: 10, col: '#7a7d82', hi: '#989ba1', sh: '#55575d' }
      ];
      for (const s of stones) {
        for (let dy = 0; dy < s.h; dy++) {
          for (let dx = 0; dx < s.w; dx++) {
            const px = s.sx + dx;
            const py = s.sy + dy;
            if ((dx === 0 || dx === s.w - 1) && (dy === 0 || dy === s.h - 1)) continue;
            let col = s.col;
            let h = 0.68;
            if (dy === 0 || dx === 0) {
              col = s.hi;
              h = 0.78;
            } else if (dy === s.h - 1 || dx === s.w - 1) {
              col = s.sh;
              h = 0.52;
            } else if (rnd(px, py, 444) > 0.78) {
              col = s.hi;
              h = 0.72;
            } else if (rnd(px, py, 445) < 0.18) {
              col = s.sh;
              h = 0.6;
            }
            ctx.fillStyle = col;
            ctx.fillRect(x + px, y + py, 1, 1);
            this.setTileHeight(TextureIndex.COBBLESTONE, px, py, h);
            this.setTileRoughness(TextureIndex.COBBLESTONE, px, py, 0.8);
          }
        }
      }
    });

    // --- 5: BEDROCK ---
    drawNoiseTile(
      TextureIndex.BEDROCK,
      '#1e1f23',
      [
        { threshold: 0.82, color: '#0c0d0f', heightOffset: -0.2 },
        { threshold: 0.54, color: '#2b2d33', heightOffset: 0.04 },
        { threshold: 0.24, color: '#3b3e46', heightOffset: 0.12 },
        { threshold: 0.0, color: '#555862', heightOffset: 0.2 }
      ],
      404,
      0.92
    );

    // --- 6..9: OAK ---
    paintLogSide(TextureIndex.OAK_LOG_SIDE, '#685031', '#4d3a21', '#382915', '#7f6440', 505);
    paintLogTop(TextureIndex.OAK_LOG_TOP, '#4c381f', '#b2915d', '#8e6f40', '#70552e');
    paintLeaves(TextureIndex.OAK_LEAVES, ['#235413', '#35741d', '#499229', '#62ae3a'], 606);
    paintPlanks(TextureIndex.OAK_PLANKS, '#ab844d', '#8e6b3a', '#be975f', '#593f1d', '#cfa870', 712);

    // --- 10..13: BIRCH ---
    this.drawTile(TextureIndex.BIRCH_LOG_SIDE, (ctx, x, y) => {
      ctx.fillStyle = '#e1dfd8';
      ctx.fillRect(x, y, T, T);
      for (let py = 0; py < T; py++) {
        for (let px = 0; px < T; px++) {
          const r = rnd(px, py, 731);
          let col = '#e1dfd8';
          let h = 0.58;
          if (r > 0.8) {
            col = '#cbc8be';
            h = 0.52;
          } else if (r < 0.18) {
            col = '#efefea';
            h = 0.64;
          }
          ctx.fillStyle = col;
          ctx.fillRect(x + px, y + py, 1, 1);
          this.setTileHeight(TextureIndex.BIRCH_LOG_SIDE, px, py, h);
          this.setTileRoughness(TextureIndex.BIRCH_LOG_SIDE, px, py, 0.82);
        }
      }
      const knots = [
        [3, 4, 7, 2],
        [18, 8, 9, 3],
        [6, 17, 8, 2],
        [20, 23, 7, 3],
        [2, 27, 6, 2]
      ];
      for (const [kx, ky, kw, kh] of knots) {
        for (let dy = 0; dy < kh; dy++) {
          for (let dx = 0; dx < kw; dx++) {
            const col = dx === 0 || dx === kw - 1 ? '#4b4c4e' : '#252628';
            ctx.fillStyle = col;
            ctx.fillRect(x + kx + dx, y + ky + dy, 1, 1);
            this.setTileHeight(TextureIndex.BIRCH_LOG_SIDE, kx + dx, ky + dy, 0.34);
          }
        }
      }
    });
    paintLogTop(TextureIndex.BIRCH_LOG_TOP, '#d5d2c9', '#d2c39c', '#a99972', '#827350');
    paintLeaves(TextureIndex.BIRCH_LEAVES, ['#4c7723', '#679f32', '#82be44', '#9ed65e'], 707);
    paintPlanks(TextureIndex.BIRCH_PLANKS, '#d2c49e', '#b9a880', '#e1d5b3', '#8c7e5a', '#ede2c5', 745);

    // --- 14: SAND ---
    this.drawTile(TextureIndex.SAND, (ctx, x, y) => {
      for (let py = 0; py < T; py++) {
        for (let px = 0; px < T; px++) {
          const ripple = Math.sin((px * 0.35 + py * 0.25)) * 0.14;
          const r = rnd(px, py, 808) * 0.7 + ripple + 0.15;
          let col = '#dfd09c';
          let h = 0.5 + ripple * 0.5;
          if (r > 0.78) {
            col = '#c8b67d';
            h -= 0.08;
          } else if (r < 0.24) {
            col = '#eee2b6';
            h += 0.08;
          }
          ctx.fillStyle = col;
          ctx.fillRect(x + px, y + py, 1, 1);
          this.setTileHeight(TextureIndex.SAND, px, py, h);
          this.setTileRoughness(TextureIndex.SAND, px, py, 0.94);
        }
      }
    });

    // --- 15: SANDSTONE_SIDE ---
    this.drawTile(TextureIndex.SANDSTONE_SIDE, (ctx, x, y) => {
      for (let py = 0; py < T; py++) {
        for (let px = 0; px < T; px++) {
          const r = rnd(px, py, 822);
          let col = '#ded4a4';
          let h = 0.55;
          if (py <= 4) {
            col = r > 0.6 ? '#e9e0b5' : '#ded4a4';
            h = 0.62;
          } else if (py === 5 || py === 21) {
            col = '#b6a773';
            h = 0.35;
          } else if (py >= 10 && py <= 17 && (px % 10 === 2 || px % 10 === 6)) {
            col = '#c5b884';
            h = 0.44;
          } else if (r > 0.72) {
            col = '#cbbe8b';
            h = 0.48;
          }
          ctx.fillStyle = col;
          ctx.fillRect(x + px, y + py, 1, 1);
          this.setTileHeight(TextureIndex.SANDSTONE_SIDE, px, py, h);
          this.setTileRoughness(TextureIndex.SANDSTONE_SIDE, px, py, 0.86);
        }
      }
    });

    // --- 16: SANDSTONE_TOP ---
    this.drawTile(TextureIndex.SANDSTONE_TOP, (ctx, x, y) => {
      for (let py = 0; py < T; py++) {
        for (let px = 0; px < T; px++) {
          const border = px === 0 || py === 0 || px === 31 || py === 31;
          const inner = px === 3 || py === 3 || px === 28 || py === 28;
          const r = rnd(px, py, 828);
          let col = r > 0.65 ? '#cfc290' : r < 0.25 ? '#eae1b7' : '#ded4a4';
          let h = 0.55;
          if (border || inner) {
            col = '#bfb17d';
            h = 0.42;
          }
          ctx.fillStyle = col;
          ctx.fillRect(x + px, y + py, 1, 1);
          this.setTileHeight(TextureIndex.SANDSTONE_TOP, px, py, h);
          this.setTileRoughness(TextureIndex.SANDSTONE_TOP, px, py, 0.85);
        }
      }
    });

    // --- 17: GRAVEL ---
    drawNoiseTile(
      TextureIndex.GRAVEL,
      '#7f7a77',
      [
        { threshold: 0.82, color: '#585351', heightOffset: -0.15 },
        { threshold: 0.6, color: '#6b6663', heightOffset: -0.06 },
        { threshold: 0.26, color: '#948f8b', heightOffset: 0.08 },
        { threshold: 0.0, color: '#aba6a1', heightOffset: 0.16 }
      ],
      909,
      0.92
    );

    // --- 18: GLASS (clear interior, crisp sky-tinted bevel frame + diagonal specular streaks) ---
    this.drawTile(TextureIndex.GLASS, (ctx, x, y) => {
      ctx.clearRect(x, y, T, T);
      this.fillTileRoughness(TextureIndex.GLASS, 0.12);
      for (let py = 0; py < T; py++) {
        for (let px = 0; px < T; px++) {
          const isOuter = px === 0 || py === 0 || px === 31 || py === 31;
          const isInner = px === 1 || py === 1 || px === 30 || py === 30;
          if (isOuter) {
            ctx.fillStyle = '#c8e4f5';
            ctx.fillRect(x + px, y + py, 1, 1);
            this.setTileHeight(TextureIndex.GLASS, px, py, 0.72);
            this.setTileRoughness(TextureIndex.GLASS, px, py, 0.2);
          } else if (isInner) {
            ctx.fillStyle = 'rgba(218, 240, 252, 0.78)';
            ctx.fillRect(x + px, y + py, 1, 1);
            this.setTileHeight(TextureIndex.GLASS, px, py, 0.64);
            this.setTileRoughness(TextureIndex.GLASS, px, py, 0.14);
          } else {
            this.setTileHeight(TextureIndex.GLASS, px, py, 0.5);
          }
        }
      }
      // Crisp specular glint streaks
      const glints = [
        [5, 4], [6, 4], [4, 5], [5, 5], [4, 6],
        [22, 16], [23, 16], [21, 17], [22, 17], [21, 18],
        [7, 24], [8, 23]
      ];
      ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
      for (const [gx, gy] of glints) {
        ctx.fillRect(x + gx, y + gy, 1, 1);
        this.setTileRoughness(TextureIndex.GLASS, gx, gy, 0.06);
      }
    });

    // --- 19: WATER (seamless 32x32 tileable caustic wave base; shader animates UVs/normals) ---
    this.drawTile(TextureIndex.WATER, (ctx, x, y) => {
      this.fillTileRoughness(TextureIndex.WATER, 0.06);
      for (let py = 0; py < T; py++) {
        const fy = (py / T) * Math.PI * 2;
        for (let px = 0; px < T; px++) {
          const fx = (px / T) * Math.PI * 2;
          const w =
            Math.sin(fx + fy) * 0.36 +
            Math.cos(fx * 2 - fy) * 0.28 +
            Math.sin(fx - fy * 2) * 0.24 +
            Math.cos(fx * 3 + fy * 2) * 0.14;
          const crest = Math.max(0, w - 0.32);
          const col =
            w > 0.6
              ? '#78c5ff'
              : w > 0.32
                ? '#4fa0ff'
                : w > 0.02
                  ? '#2e79ed'
                  : w > -0.32
                    ? '#1f5fd6'
                    : '#1447b8';
          ctx.fillStyle = col;
          ctx.fillRect(x + px, y + py, 1, 1);
          this.setTileHeight(TextureIndex.WATER, px, py, 0.5 + w * 0.22);
          this.setTileRoughness(TextureIndex.WATER, px, py, crest > 0.15 ? 0.03 : 0.065);
        }
      }
    });

    // --- 20..24: ORES ---
    paintOre(TextureIndex.COAL_ORE, '#37393f', '#212226', '#111214', 1, 0.75, undefined, 0.08);
    paintOre(TextureIndex.IRON_ORE, '#f0cbb1', '#d8ab8c', '#9c7155', 2, 0.30, undefined, 0.82);
    paintOre(TextureIndex.GOLD_ORE, '#fff773', '#f5d436', '#bd9212', 3, 0.18, undefined, 0.94);
    paintOre(TextureIndex.DIAMOND_ORE, '#9afbff', '#4ae3ea', '#1b9aa4', 4, 0.10, undefined, 0.36);
    paintOre(TextureIndex.REDSTONE_ORE, '#ff5940', '#df1800', '#8b0900', 5, 0.28, [235, 35, 18], 0.22);

    // --- 25..27: CRAFTING TABLE ---
    this.drawTile(TextureIndex.CRAFTING_TABLE_TOP, (ctx, x, y) => {
      ctx.fillStyle = '#a37b45';
      ctx.fillRect(x, y, T, T);
      this.fillTileRoughness(TextureIndex.CRAFTING_TABLE_TOP, 0.78);
      for (let py = 0; py < T; py++) {
        for (let px = 0; px < T; px++) {
          const border = px < 3 || py < 3 || px >= 29 || py >= 29;
          const gridLine =
            !border && (px === 11 || px === 20 || py === 11 || py === 20);
          let col = rnd(px, py, 2501) > 0.65 ? '#916c3a' : '#b28951';
          let h = 0.56;
          if (border) {
            col = px === 0 || py === 0 || px === 31 || py === 31 ? '#4e3418' : '#7b582d';
            h = 0.66;
          } else if (gridLine) {
            col = '#4a3117';
            h = 0.32;
          }
          ctx.fillStyle = col;
          ctx.fillRect(x + px, y + py, 1, 1);
          this.setTileHeight(TextureIndex.CRAFTING_TABLE_TOP, px, py, h);
        }
      }
    });

    this.drawTile(TextureIndex.CRAFTING_TABLE_SIDE, (ctx, x, y) => {
      ctx.fillStyle = '#9c7540';
      ctx.fillRect(x, y, T, T);
      this.fillTileRoughness(TextureIndex.CRAFTING_TABLE_SIDE, 0.8);
      for (let py = 0; py < T; py++) {
        for (let px = 0; px < T; px++) {
          const isFrame = px < 2 || py < 2 || px >= 30 || py >= 30;
          const isPlank = py === 15 || px === 16;
          let col = rnd(px, py, 2601) > 0.7 ? '#8b6634' : '#ab844d';
          let h = 0.54;
          if (isFrame || isPlank) {
            col = '#573c1c';
            h = 0.38;
          }
          ctx.fillStyle = col;
          ctx.fillRect(x + px, y + py, 1, 1);
          this.setTileHeight(TextureIndex.CRAFTING_TABLE_SIDE, px, py, h);
        }
      }
      // Hanging saw silhouette
      ctx.fillStyle = '#d3d7dc';
      ctx.fillRect(x + 10, y + 9, 14, 4);
      ctx.fillStyle = '#5c3416';
      ctx.fillRect(x + 6, y + 8, 4, 6);
      for (let px = 10; px < 24; px++) {
        this.setTileRoughness(TextureIndex.CRAFTING_TABLE_SIDE, px, 10, 0.25);
        this.setTileHeight(TextureIndex.CRAFTING_TABLE_SIDE, px, 10, 0.76);
      }
    });

    this.drawTile(TextureIndex.CRAFTING_TABLE_FRONT, (ctx, x, y) => {
      ctx.fillStyle = '#9c7540';
      ctx.fillRect(x, y, T, T);
      this.fillTileRoughness(TextureIndex.CRAFTING_TABLE_FRONT, 0.8);
      for (let py = 0; py < T; py++) {
        for (let px = 0; px < T; px++) {
          const isFrame = px < 2 || py < 2 || px >= 30 || py >= 30;
          let col = rnd(px, py, 2701) > 0.7 ? '#8b6634' : '#ab844d';
          let h = 0.54;
          if (isFrame) {
            col = '#573c1c';
            h = 0.38;
          }
          ctx.fillStyle = col;
          ctx.fillRect(x + px, y + py, 1, 1);
          this.setTileHeight(TextureIndex.CRAFTING_TABLE_FRONT, px, py, h);
        }
      }
      // Shears / hammer tools hanging on front
      ctx.fillStyle = '#c8cdd4';
      ctx.fillRect(x + 9, y + 8, 4, 15);
      ctx.fillRect(x + 19, y + 8, 4, 15);
      ctx.fillStyle = '#5c3416';
      ctx.fillRect(x + 12, y + 14, 8, 3);
      for (let py = 8; py < 23; py++) {
        this.setTileRoughness(TextureIndex.CRAFTING_TABLE_FRONT, 10, py, 0.25);
        this.setTileRoughness(TextureIndex.CRAFTING_TABLE_FRONT, 20, py, 0.25);
      }
    });

    // --- 28..29: FURNACE ---
    this.drawTile(TextureIndex.FURNACE_SIDE, (ctx, x, y) => {
      paintStone(ctx, x, y, TextureIndex.FURNACE_SIDE, 45);
      ctx.strokeStyle = '#3b3d42';
      ctx.lineWidth = 2;
      ctx.strokeRect(x + 1, y + 1, 30, 30);
      ctx.strokeRect(x + 5, y + 5, 22, 22);
    });

    this.drawTile(TextureIndex.FURNACE_FRONT, (ctx, x, y) => {
      paintStone(ctx, x, y, TextureIndex.FURNACE_FRONT, 46);
      ctx.strokeStyle = '#383a3f';
      ctx.lineWidth = 2;
      ctx.strokeRect(x + 1, y + 1, 30, 30);
      // Top intake slot
      ctx.fillStyle = '#25262a';
      ctx.fillRect(x + 8, y + 5, 16, 6);
      // Bottom firebox mouth
      ctx.fillStyle = '#18191c';
      ctx.fillRect(x + 7, y + 16, 18, 12);
      ctx.fillStyle = '#4e5158';
      ctx.fillRect(x + 6, y + 15, 20, 1);
      for (let py = 16; py < 28; py++) {
        for (let px = 7; px < 25; px++) {
          this.setTileHeight(TextureIndex.FURNACE_FRONT, px, py, 0.14);
        }
      }
    });

    // --- 30..32: CHEST ---
    const paintChestBase = (tileIndex: number, hasRim: boolean, hasLatch: boolean) => {
      this.drawTile(tileIndex, (ctx, x, y) => {
        for (let py = 0; py < T; py++) {
          for (let px = 0; px < T; px++) {
            const border = px < 2 || py < 2 || px >= 30 || py >= 30;
            const rim = hasRim && (py === 9 || py === 10);
            const r = rnd(px, py, 3000 + tileIndex);
            let col = r > 0.65 ? '#875f2e' : r < 0.25 ? '#aa7c42' : '#996d36';
            let h = 0.56;
            if (border || rim) {
              col = '#432b11';
              h = 0.36;
            }
            ctx.fillStyle = col;
            ctx.fillRect(x + px, y + py, 1, 1);
            this.setTileHeight(tileIndex, px, py, h);
            this.setTileRoughness(tileIndex, px, py, 0.74);
          }
        }
        if (hasLatch) {
          ctx.fillStyle = '#e0e3e7';
          ctx.fillRect(x + 13, y + 7, 6, 7);
          ctx.fillStyle = '#5a5f66';
          ctx.fillRect(x + 14, y + 12, 4, 2);
          for (let py = 7; py < 14; py++) {
            for (let px = 13; px < 19; px++) {
              this.setTileHeight(tileIndex, px, py, 0.85);
              this.setTileRoughness(tileIndex, px, py, 0.22);
              this.setTileMetalness(tileIndex, px, py, 0.85);
            }
          }
        }
      });
    };
    paintChestBase(TextureIndex.CHEST_SIDE, true, false);
    paintChestBase(TextureIndex.CHEST_TOP, false, false);
    paintChestBase(TextureIndex.CHEST_FRONT, true, true);

    // --- 33: BRICKS ---
    this.drawTile(TextureIndex.BRICKS, (ctx, x, y) => {
      this.fillTileRoughness(TextureIndex.BRICKS, 0.78);
      for (let py = 0; py < T; py++) {
        const row = py >> 3;
        const inRowY = py & 7;
        const offset = (row & 1) * 8;
        for (let px = 0; px < T; px++) {
          const inBrickX = (px + offset) & 15;
          const brickColIdx = ((px + offset) >> 4) & 1;
          const brickTint = rnd(row, brickColIdx, 3319);
          const isMortar = inRowY === 7 || inBrickX === 0;
          const r = rnd(px, py, 3300);
          let col = brickTint > 0.62 ? '#a64d3d' : brickTint < 0.28 ? '#913f32' : '#9c4839';
          let h = 0.64;
          let rough = 0.7;
          if (isMortar) {
            col = r > 0.5 ? '#d4c9bf' : '#c7bbb0';
            h = 0.22;
            rough = 0.94;
          } else if (inRowY === 0 || inBrickX === 1) {
            col = '#bf6250';
            h = 0.76;
            rough = 0.66;
          } else if (inRowY === 6 || inBrickX === 15) {
            col = '#743125';
            h = 0.48;
            rough = 0.78;
          } else if (r > 0.78) {
            col = '#87392c';
          } else if (r < 0.16) {
            col = '#b25646';
          }
          ctx.fillStyle = col;
          ctx.fillRect(x + px, y + py, 1, 1);
          this.setTileHeight(TextureIndex.BRICKS, px, py, h);
          this.setTileRoughness(TextureIndex.BRICKS, px, py, rough);
        }
      }
    });

    // --- 34: BOOKSHELF ---
    this.drawTile(TextureIndex.BOOKSHELF, (ctx, x, y) => {
      ctx.fillStyle = '#a37b45';
      ctx.fillRect(x, y, T, T);
      this.fillTileRoughness(TextureIndex.BOOKSHELF, 0.8);
      // Top, middle, bottom wood frames
      ctx.fillStyle = '#8b6634';
      ctx.fillRect(x, y, 32, 3);
      ctx.fillRect(x, y + 14, 32, 4);
      ctx.fillRect(x, y + 29, 32, 3);
      // Recessed dark cavities
      ctx.fillStyle = '#24190d';
      ctx.fillRect(x + 1, y + 3, 30, 11);
      ctx.fillRect(x + 1, y + 18, 30, 11);
      const bookCols = ['#a83232', '#2d5ea6', '#2e8b4d', '#b89428', '#7538a6', '#b85228'];
      for (let i = 0; i < 10; i++) {
        const bx = 2 + i * 3;
        const c1 = bookCols[i % bookCols.length];
        const c2 = bookCols[(i + 3) % bookCols.length];
        ctx.fillStyle = c1;
        ctx.fillRect(x + bx, y + 4, 2, 10);
        ctx.fillStyle = '#e8d7a6';
        ctx.fillRect(x + bx, y + 6, 2, 1);
        ctx.fillStyle = c2;
        ctx.fillRect(x + bx, y + 19, 2, 10);
        ctx.fillStyle = '#e8d7a6';
        ctx.fillRect(x + bx, y + 21, 2, 1);
      }
      for (let py = 0; py < T; py++) {
        const isShelf = py < 3 || (py >= 14 && py < 18) || py >= 29;
        for (let px = 0; px < T; px++) {
          this.setTileHeight(TextureIndex.BOOKSHELF, px, py, isShelf ? 0.72 : 0.45);
        }
      }
    });

    // --- 35..37: TNT ---
    this.drawTile(TextureIndex.TNT_SIDE, (ctx, x, y) => {
      this.fillTileRoughness(TextureIndex.TNT_SIDE, 0.82);
      for (let px = 0; px < T; px++) {
        const stripe = px % 4 === 0 ? '#b72d1c' : '#da3c27';
        ctx.fillStyle = stripe;
        ctx.fillRect(x + px, y, 1, T);
        for (let py = 0; py < T; py++) {
          this.setTileHeight(TextureIndex.TNT_SIDE, px, py, px % 4 === 0 ? 0.46 : 0.56);
        }
      }
      ctx.fillStyle = '#f5f5f2';
      ctx.fillRect(x, y + 10, T, 12);
      ctx.fillStyle = '#18181a';
      ctx.font = 'bold 10px monospace';
      ctx.fillText('TNT', x + 5, y + 20);
    });
    this.drawTile(TextureIndex.TNT_TOP, (ctx, x, y) => {
      for (let px = 0; px < T; px++) {
        ctx.fillStyle = px % 4 === 0 ? '#b72d1c' : '#da3c27';
        ctx.fillRect(x + px, y, 1, T);
      }
      ctx.fillStyle = '#edeae0';
      ctx.fillRect(x + 11, y + 11, 10, 10);
      ctx.fillStyle = '#2d2d30';
      ctx.fillRect(x + 14, y + 14, 4, 4);
      this.fillTileRoughness(TextureIndex.TNT_TOP, 0.82);
    });
    this.drawTile(TextureIndex.TNT_BOTTOM, (ctx, x, y) => {
      for (let px = 0; px < T; px++) {
        ctx.fillStyle = px % 4 === 0 ? '#b72d1c' : '#da3c27';
        ctx.fillRect(x + px, y, 1, T);
      }
      ctx.fillStyle = '#2d2d30';
      for (let py = 4; py < 28; py += 6) {
        for (let px = 4; px < 28; px += 6) {
          ctx.fillRect(x + px, y + py, 4, 4);
        }
      }
      this.fillTileRoughness(TextureIndex.TNT_BOTTOM, 0.82);
    });

    // --- 38: TORCH (carefully aligned to Chunk.ts proportions: x 14..18, y 4..32) ---
    this.drawTile(TextureIndex.TORCH, (ctx, x, y) => {
      ctx.clearRect(x, y, T, T);
      this.fillTileRoughness(TextureIndex.TORCH, 0.78);
      // Stick shaft x=14..18, y=12..32
      ctx.fillStyle = '#52381d';
      ctx.fillRect(x + 14, y + 12, 2, 20);
      ctx.fillStyle = '#75532f';
      ctx.fillRect(x + 16, y + 12, 2, 20);
      ctx.fillStyle = '#8f693e';
      ctx.fillRect(x + 16, y + 18, 1, 4);
      // Charcoal collar y=10..12
      ctx.fillStyle = '#2a1a0d';
      ctx.fillRect(x + 14, y + 10, 4, 2);
      // Flame aura y=4..10
      ctx.fillStyle = '#ff6d00';
      ctx.fillRect(x + 12, y + 6, 8, 5);
      ctx.fillRect(x + 14, y + 4, 4, 7);
      ctx.fillStyle = '#ffd020';
      ctx.fillRect(x + 14, y + 5, 4, 5);
      ctx.fillStyle = '#fff9d6';
      ctx.fillRect(x + 15, y + 6, 2, 3);
      for (let py = 4; py <= 11; py++) {
        for (let px = 12; px <= 19; px++) {
          if (py >= 6 || (px >= 14 && px <= 17)) {
            this.setTileEmissive(TextureIndex.TORCH, px, py, 255, 195, 70, 255);
            this.setTileRoughness(TextureIndex.TORCH, px, py, 0.1);
          }
        }
      }
    });

    // --- 39: DANDELION ---
    this.drawTile(TextureIndex.DANDELION, (ctx, x, y) => {
      ctx.clearRect(x, y, T, T);
      this.fillTileRoughness(TextureIndex.DANDELION, 0.9);
      ctx.fillStyle = '#3f7c1b';
      ctx.fillRect(x + 15, y + 13, 2, 19);
      ctx.fillStyle = '#55a028';
      ctx.fillRect(x + 11, y + 21, 4, 3);
      ctx.fillRect(x + 17, y + 18, 4, 3);
      ctx.fillStyle = '#f2b800';
      ctx.fillRect(x + 11, y + 6, 10, 8);
      ctx.fillStyle = '#ffe033';
      ctx.fillRect(x + 12, y + 5, 8, 7);
      ctx.fillStyle = '#fff59d';
      ctx.fillRect(x + 14, y + 6, 4, 3);
    });

    // --- 40: POPPY ---
    this.drawTile(TextureIndex.POPPY, (ctx, x, y) => {
      ctx.clearRect(x, y, T, T);
      this.fillTileRoughness(TextureIndex.POPPY, 0.9);
      ctx.fillStyle = '#3f7c1b';
      ctx.fillRect(x + 15, y + 13, 2, 19);
      ctx.fillStyle = '#55a028';
      ctx.fillRect(x + 12, y + 22, 3, 4);
      ctx.fillStyle = '#ba1414';
      ctx.fillRect(x + 10, y + 5, 12, 9);
      ctx.fillStyle = '#e82525';
      ctx.fillRect(x + 11, y + 4, 10, 7);
      ctx.fillStyle = '#18181b';
      ctx.fillRect(x + 14, y + 8, 4, 3);
    });

    // --- 41: SNOW ---
    drawNoiseTile(
      TextureIndex.SNOW,
      '#edf5fc',
      [
        { threshold: 0.84, color: '#cfe1f2', heightOffset: -0.06 },
        { threshold: 0.56, color: '#e1eef9', heightOffset: 0.0 },
        { threshold: 0.0, color: '#f7fbff', heightOffset: 0.06 }
      ],
      1010,
      0.72
    );

    // --- 42..43: CACTUS ---
    this.drawTile(TextureIndex.CACTUS_SIDE, (ctx, x, y) => {
      this.fillTileRoughness(TextureIndex.CACTUS_SIDE, 0.86);
      for (let px = 0; px < T; px++) {
        const rib = px % 6;
        for (let py = 0; py < T; py++) {
          let col = '#26781f';
          let h = 0.6;
          if (rib === 0 || rib === 5) {
            col = '#155411';
            h = 0.35;
          } else if (rib === 2 || rib === 3) {
            col = '#34932b';
            h = 0.72;
          }
          ctx.fillStyle = col;
          ctx.fillRect(x + px, y + py, 1, 1);
          this.setTileHeight(TextureIndex.CACTUS_SIDE, px, py, h);
        }
      }
      ctx.fillStyle = '#eae8d8';
      const thorns = [[4, 6], [16, 10], [28, 5], [10, 18], [22, 24], [5, 27]];
      for (const [tx, ty] of thorns) {
        ctx.fillRect(x + tx, y + ty, 2, 1);
        this.setTileHeight(TextureIndex.CACTUS_SIDE, tx, ty, 0.9);
      }
    });
    this.drawTile(TextureIndex.CACTUS_TOP, (ctx, x, y) => {
      ctx.fillStyle = '#1a5f15';
      ctx.fillRect(x, y, T, T);
      ctx.fillStyle = '#2d8425';
      ctx.fillRect(x + 4, y + 4, 24, 24);
      ctx.fillStyle = '#13460f';
      ctx.fillRect(x + 13, y + 13, 6, 6);
      this.fillTileRoughness(TextureIndex.CACTUS_TOP, 0.86);
    });

    // --- 44: WHEAT_CROP ---
    this.drawTile(TextureIndex.WHEAT_CROP, (ctx, x, y) => {
      ctx.clearRect(x, y, T, T);
      this.fillTileRoughness(TextureIndex.WHEAT_CROP, 0.88);
      for (let px = 4; px < 29; px += 4) {
        ctx.fillStyle = '#759d1f';
        ctx.fillRect(x + px, y + 12, 2, 20);
        ctx.fillStyle = '#e5b800';
        ctx.fillRect(x + px - 1, y + 4, 3, 9);
        ctx.fillStyle = '#ffe135';
        ctx.fillRect(x + px, y + 3, 2, 6);
      }
    });

    // --- 45..46: BED ---
    this.drawTile(TextureIndex.BED_TOP, (ctx, x, y) => {
      ctx.fillStyle = '#a61b1b';
      ctx.fillRect(x, y, T, T);
      ctx.fillStyle = '#c12a2a';
      ctx.fillRect(x + 2, y + 2, 28, 28);
      ctx.fillStyle = '#eef0f3';
      ctx.fillRect(x + 4, y + 3, 24, 9);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(x + 6, y + 4, 20, 6);
      ctx.fillStyle = '#7c1212';
      ctx.fillRect(x + 2, y + 14, 28, 2);
      this.fillTileRoughness(TextureIndex.BED_TOP, 0.85);
    });
    this.drawTile(TextureIndex.BED_SIDE, (ctx, x, y) => {
      ctx.clearRect(x, y, T, T);
      ctx.fillStyle = '#9c7349';
      ctx.fillRect(x, y + 16, T, 10);
      ctx.fillStyle = '#6e4f30';
      ctx.fillRect(x + 2, y + 22, 4, 10);
      ctx.fillRect(x + 26, y + 22, 4, 10);
      ctx.fillStyle = '#ba2727';
      ctx.fillRect(x, y + 6, T, 11);
      ctx.fillStyle = '#eceef1';
      ctx.fillRect(x + 2, y + 6, 8, 5);
      this.fillTileRoughness(TextureIndex.BED_SIDE, 0.84);
    });

    // --- 47: OBSIDIAN (smooth dark volcanic glass with purple shimmer) ---
    drawNoiseTile(
      TextureIndex.OBSIDIAN,
      '#140e1f',
      [
        { threshold: 0.84, color: '#392252', heightOffset: 0.08 },
        { threshold: 0.68, color: '#241736', heightOffset: 0.02 },
        { threshold: 0.08, color: '#0d0914', heightOffset: -0.06 },
        { threshold: 0.0, color: '#693c94', heightOffset: 0.14 }
      ],
      707,
      0.22
    );

    // --- 48: PORTAL ---
    this.drawTile(TextureIndex.PORTAL, (ctx, x, y) => {
      this.fillTileRoughness(TextureIndex.PORTAL, 0.15);
      for (let py = 0; py < T; py++) {
        for (let px = 0; px < T; px++) {
          const swirl = Math.sin((px - 16) * 0.35 + Math.cos((py - 16) * 0.35) * 2.0);
          const r = rnd(px, py, 808) * 0.35 + (swirl * 0.5 + 0.5) * 0.65;
          const col =
            r > 0.78
              ? '#ca6bff'
              : r > 0.58
                ? '#9534cf'
                : r > 0.3
                  ? '#681c91'
                  : '#340950';
          ctx.fillStyle = col;
          ctx.fillRect(x + px, y + py, 1, 1);
          this.setTileHeight(TextureIndex.PORTAL, px, py, 0.5 + swirl * 0.1);
          const [er, eg, eb] = hexToRgb(col);
          this.setTileEmissive(TextureIndex.PORTAL, px, py, er, eg, eb, 255);
        }
      }
    });

    // --- 49: NETHERRACK ---
    drawNoiseTile(
      TextureIndex.NETHERRACK,
      '#681d1d',
      [
        { threshold: 0.76, color: '#882727', heightOffset: 0.08 },
        { threshold: 0.5, color: '#742121', heightOffset: 0.02 },
        { threshold: 0.2, color: '#471111', heightOffset: -0.1 },
        { threshold: 0.0, color: '#380c0c', heightOffset: -0.16 }
      ],
      909,
      0.9
    );

    // --- 50: SOUL_SAND ---
    this.drawTile(TextureIndex.SOUL_SAND, (ctx, x, y) => {
      this.fillTileRoughness(TextureIndex.SOUL_SAND, 0.95);
      for (let py = 0; py < T; py++) {
        for (let px = 0; px < T; px++) {
          const r = rnd(px, py, 1010);
          let col = r > 0.74 ? '#5f483c' : r < 0.24 ? '#35261e' : '#4a382e';
          let h = 0.5 + (r - 0.5) * 0.2;
          ctx.fillStyle = col;
          ctx.fillRect(x + px, y + py, 1, 1);
          this.setTileHeight(TextureIndex.SOUL_SAND, px, py, h);
        }
      }
      // Subtle ghostly faces
      const faces = [[7, 8], [20, 10], [11, 22]];
      ctx.fillStyle = '#241812';
      for (const [fx, fy] of faces) {
        ctx.fillRect(x + fx, y + fy, 2, 2);
        ctx.fillRect(x + fx + 4, y + fy, 2, 2);
        ctx.fillRect(x + fx + 1, y + fy + 4, 4, 2);
      }
    });

    // --- 51: GLOWSTONE ---
    this.drawTile(TextureIndex.GLOWSTONE, (ctx, x, y) => {
      this.fillTileRoughness(TextureIndex.GLOWSTONE, 0.36);
      for (let py = 0; py < T; py++) {
        for (let px = 0; px < T; px++) {
          const cell = rnd(px >> 2, py >> 2, 1111);
          const fine = rnd(px, py, 1112);
          const v = cell * 0.65 + fine * 0.35;
          let col = '#d49d2a';
          let h = 0.56;
          let emit = 0.78;
          let rough = 0.38;
          if (v > 0.75) {
            col = '#fff5b0';
            h = 0.8;
            emit = 1.0;
            rough = 0.18;
          } else if (v > 0.52) {
            col = '#f7ce4f';
            h = 0.66;
            emit = 0.9;
            rough = 0.28;
          } else if (v < 0.24) {
            col = '#7a4e11';
            h = 0.28;
            emit = 0.22;
            rough = 0.86;
          }
          ctx.fillStyle = col;
          ctx.fillRect(x + px, y + py, 1, 1);
          this.setTileHeight(TextureIndex.GLOWSTONE, px, py, h);
          this.setTileRoughness(TextureIndex.GLOWSTONE, px, py, rough);
          const [er, eg, eb] = hexToRgb(col);
          this.setTileEmissive(TextureIndex.GLOWSTONE, px, py, er * emit, eg * emit, eb * emit, 255);
        }
      }
    });

    // --- 52: NETHER_BRICKS ---
    this.drawTile(TextureIndex.NETHER_BRICKS, (ctx, x, y) => {
      this.fillTileRoughness(TextureIndex.NETHER_BRICKS, 0.72);
      for (let py = 0; py < T; py++) {
        const row = py >> 3;
        const inRowY = py & 7;
        const offset = (row & 1) * 8;
        for (let px = 0; px < T; px++) {
          const inBrickX = (px + offset) & 15;
          const mortar = inRowY === 7 || inBrickX === 0;
          let col = '#2d151b';
          let h = 0.58;
          if (mortar) {
            col = '#16080c';
            h = 0.28;
          } else if (inRowY === 0 || inBrickX === 1) {
            col = '#43212a';
            h = 0.68;
          } else if (rnd(px, py, 1201) > 0.78) {
            col = '#381b23';
          }
          ctx.fillStyle = col;
          ctx.fillRect(x + px, y + py, 1, 1);
          this.setTileHeight(TextureIndex.NETHER_BRICKS, px, py, h);
        }
      }
    });

    // --- 53: NETHER_QUARTZ_ORE ---
    this.drawTile(TextureIndex.NETHER_QUARTZ_ORE, (ctx, x, y) => {
      for (let py = 0; py < T; py++) {
        for (let px = 0; px < T; px++) {
          const r = rnd(px, py, 1212);
          ctx.fillStyle = r > 0.72 ? '#842525' : r < 0.22 ? '#451010' : '#651c1c';
          ctx.fillRect(x + px, y + py, 1, 1);
          this.setTileHeight(TextureIndex.NETHER_QUARTZ_ORE, px, py, 0.48);
          this.setTileRoughness(TextureIndex.NETHER_QUARTZ_ORE, px, py, 0.88);
        }
      }
      const crystals = [[5, 6, 5, 4], [19, 4, 6, 4], [13, 15, 6, 5], [22, 22, 5, 4], [6, 23, 5, 4]];
      for (const [cx, cy, cw, ch] of crystals) {
        for (let dy = 0; dy < ch; dy++) {
          for (let dx = 0; dx < cw; dx++) {
            const col = dx === 0 || dy === 0 ? '#ffffff' : dx === cw - 1 ? '#cbc6b8' : '#edeae0';
            ctx.fillStyle = col;
            ctx.fillRect(x + cx + dx, y + cy + dy, 1, 1);
            this.setTileHeight(TextureIndex.NETHER_QUARTZ_ORE, cx + dx, cy + dy, 0.78);
            this.setTileRoughness(TextureIndex.NETHER_QUARTZ_ORE, cx + dx, cy + dy, 0.22);
          }
        }
      }
    });

    // --- 54: LAVA ---
    this.drawTile(TextureIndex.LAVA, (ctx, x, y) => {
      this.fillTileRoughness(TextureIndex.LAVA, 0.25);
      for (let py = 0; py < T; py++) {
        const fy = (py / T) * Math.PI * 2;
        for (let px = 0; px < T; px++) {
          const fx = (px / T) * Math.PI * 2;
          const blob = Math.sin(fx * 2 + Math.cos(fy * 2)) * 0.5 + 0.5;
          const r = rnd(px, py, 1313) * 0.35 + blob * 0.65;
          const col =
            r > 0.8
              ? '#ffe44d'
              : r > 0.62
                ? '#ff9d00'
                : r > 0.36
                  ? '#df4a08'
                  : '#991b04';
          ctx.fillStyle = col;
          ctx.fillRect(x + px, y + py, 1, 1);
          this.setTileHeight(TextureIndex.LAVA, px, py, 0.4 + r * 0.25);
          const [er, eg, eb] = hexToRgb(col);
          this.setTileEmissive(TextureIndex.LAVA, px, py, er, eg, eb, 255);
        }
      }
    });

    // --- 55..57: ENCHANTING TABLE ---
    this.drawTile(TextureIndex.ENCHANTING_TABLE_TOP, (ctx, x, y) => {
      ctx.fillStyle = '#140e1f';
      ctx.fillRect(x, y, T, T);
      this.fillTileRoughness(TextureIndex.ENCHANTING_TABLE_TOP, 0.3);
      ctx.fillStyle = '#8e1717';
      ctx.fillRect(x + 4, y + 4, 24, 24);
      ctx.fillStyle = '#ba2525';
      ctx.fillRect(x + 7, y + 7, 18, 18);
      // Diamond rune corner inlays (emissive!)
      const corners = [[4, 4], [24, 4], [4, 24], [24, 24]];
      ctx.fillStyle = '#53f3fa';
      for (const [cx, cy] of corners) {
        ctx.fillRect(x + cx, y + cy, 4, 4);
        for (let dy = 0; dy < 4; dy++) {
          for (let dx = 0; dx < 4; dx++) {
            this.setTileEmissive(TextureIndex.ENCHANTING_TABLE_TOP, cx + dx, cy + dy, 83, 243, 250, 255);
            this.setTileRoughness(TextureIndex.ENCHANTING_TABLE_TOP, cx + dx, cy + dy, 0.14);
          }
        }
      }
    });

    this.drawTile(TextureIndex.ENCHANTING_TABLE_SIDE, (ctx, x, y) => {
      ctx.fillStyle = '#140e1f';
      ctx.fillRect(x, y, T, T);
      this.fillTileRoughness(TextureIndex.ENCHANTING_TABLE_SIDE, 0.32);
      ctx.fillStyle = '#991a1a';
      ctx.fillRect(x, y, T, 6);
      ctx.fillStyle = '#c42b2b';
      ctx.fillRect(x, y, T, 2);
      ctx.fillStyle = '#53f3fa';
      ctx.fillRect(x + 14, y + 14, 4, 4);
      for (let dy = 14; dy < 18; dy++) {
        for (let dx = 14; dx < 18; dx++) {
          this.setTileEmissive(TextureIndex.ENCHANTING_TABLE_SIDE, dx, dy, 83, 243, 250, 255);
        }
      }
    });

    this.drawTile(TextureIndex.ENCHANTING_TABLE_BOTTOM, (ctx, x, y) => {
      ctx.fillStyle = '#140e1f';
      ctx.fillRect(x, y, T, T);
      this.fillTileRoughness(TextureIndex.ENCHANTING_TABLE_BOTTOM, 0.28);
    });

    // --- 58..59: BREWING STAND ---
    this.drawTile(TextureIndex.BREWING_STAND_SIDE, (ctx, x, y) => {
      ctx.clearRect(x, y, T, T);
      this.fillTileRoughness(TextureIndex.BREWING_STAND_SIDE, 0.55);
      ctx.fillStyle = '#5c6268';
      ctx.fillRect(x + 4, y + 24, 24, 8);
      ctx.fillStyle = '#e59a18';
      ctx.fillRect(x + 14, y + 4, 4, 20);
      ctx.fillStyle = '#ffd53d';
      ctx.fillRect(x + 15, y + 6, 2, 10);
      for (let py = 6; py < 16; py++) {
        this.setTileEmissive(TextureIndex.BREWING_STAND_SIDE, 15, py, 255, 200, 60, 255);
        this.setTileEmissive(TextureIndex.BREWING_STAND_SIDE, 16, py, 255, 200, 60, 255);
      }
    });

    this.drawTile(TextureIndex.BREWING_STAND_TOP, (ctx, x, y) => {
      ctx.fillStyle = '#4f565c';
      ctx.fillRect(x, y, T, T);
      ctx.fillStyle = '#2b3947';
      ctx.fillRect(x + 5, y + 5, 6, 6);
      ctx.fillRect(x + 21, y + 5, 6, 6);
      ctx.fillRect(x + 13, y + 20, 6, 6);
      ctx.fillStyle = '#ffd53d';
      ctx.fillRect(x + 14, y + 14, 4, 4);
      this.fillTileRoughness(TextureIndex.BREWING_STAND_TOP, 0.55);
    });

    // --- 60: NETHER_WART_BLOCK ---
    drawNoiseTile(
      TextureIndex.NETHER_WART_BLOCK,
      '#781414',
      [
        { threshold: 0.72, color: '#991e1e', heightOffset: 0.1 },
        { threshold: 0.35, color: '#6b1010', heightOffset: 0.0 },
        { threshold: 0.0, color: '#4d0a0a', heightOffset: -0.1 }
      ],
      6000,
      0.88
    );

    // --- 61..65: CORALS ---
    const paintCoral = (tileIndex: number, base: string, light: string, dark: string, vein: string, seed: number) => {
      drawNoiseTile(
        tileIndex,
        base,
        [
          { threshold: 0.72, color: light, heightOffset: 0.12 },
          { threshold: 0.32, color: base, heightOffset: 0.0 },
          { threshold: 0.0, color: dark, heightOffset: -0.12 }
        ],
        seed,
        0.78
      );
      this.drawTile(tileIndex, (ctx, x, y) => {
        ctx.fillStyle = vein;
        ctx.fillRect(x + 5, y + 5, 8, 2);
        ctx.fillRect(x + 11, y + 7, 2, 6);
        ctx.fillRect(x + 17, y + 9, 8, 2);
        ctx.fillRect(x + 7, y + 19, 10, 2);
        ctx.fillRect(x + 15, y + 21, 2, 6);
      });
    };
    paintCoral(TextureIndex.CORAL_BRAIN, '#d95788', '#f08db1', '#a6315e', '#882047', 7101);
    paintCoral(TextureIndex.CORAL_BUBBLE, '#8c2ca8', '#b856d6', '#61177a', '#f3bfff', 7202);
    paintCoral(TextureIndex.CORAL_FIRE, '#d62828', '#f77f00', '#96101c', '#fcbf49', 7303);
    paintCoral(TextureIndex.CORAL_HORN, '#e0ac00', '#ffd646', '#a37500', '#fff296', 7404);
    paintCoral(TextureIndex.CORAL_TUBE, '#2858bb', '#4c84ee', '#153784', '#0d2152', 7505);

    // --- 66..68: SEAGRASS & KELP ---
    this.drawTile(TextureIndex.SEAGRASS, (ctx, x, y) => {
      ctx.clearRect(x, y, T, T);
      this.fillTileRoughness(TextureIndex.SEAGRASS, 0.85);
      ctx.fillStyle = '#2d7a22';
      ctx.fillRect(x + 8, y + 12, 3, 20);
      ctx.fillRect(x + 20, y + 14, 3, 18);
      ctx.fillStyle = '#4ab43a';
      ctx.fillRect(x + 10, y + 6, 3, 16);
      ctx.fillRect(x + 18, y + 8, 3, 15);
      ctx.fillStyle = '#73d85d';
      ctx.fillRect(x + 11, y + 4, 2, 8);
      ctx.fillRect(x + 17, y + 6, 2, 8);
    });

    this.drawTile(TextureIndex.KELP_TOP, (ctx, x, y) => {
      ctx.clearRect(x, y, T, T);
      this.fillTileRoughness(TextureIndex.KELP_TOP, 0.85);
      ctx.fillStyle = '#3f6516';
      ctx.fillRect(x + 14, y + 8, 4, 24);
      ctx.fillStyle = '#65a30d';
      ctx.fillRect(x + 11, y + 3, 10, 7);
      ctx.fillStyle = '#8ad11d';
      ctx.fillRect(x + 13, y + 4, 6, 5);
    });

    this.drawTile(TextureIndex.KELP_STEM, (ctx, x, y) => {
      ctx.clearRect(x, y, T, T);
      this.fillTileRoughness(TextureIndex.KELP_STEM, 0.85);
      ctx.fillStyle = '#3f6516';
      ctx.fillRect(x + 14, y, 4, 32);
      ctx.fillStyle = '#5c9122';
      ctx.fillRect(x + 16, y, 2, 32);
      ctx.fillRect(x + 8, y + 8, 6, 4);
      ctx.fillRect(x + 18, y + 20, 6, 4);
    });

    // --- 69: SEA_LANTERN ---
    this.drawTile(TextureIndex.SEA_LANTERN, (ctx, x, y) => {
      this.fillTileRoughness(TextureIndex.SEA_LANTERN, 0.25);
      for (let py = 0; py < T; py++) {
        for (let px = 0; px < T; px++) {
          const border = px < 2 || py < 2 || px >= 30 || py >= 30;
          const cross = px === 15 || px === 16 || py === 15 || py === 16;
          const dCenter = Math.hypot(px - 15.5, py - 15.5);
          let col = '#b6ecea';
          let emit = 0.85;
          if (border || cross) {
            col = '#4ba4a4';
            emit = 0.45;
          } else if (dCenter < 5) {
            col = '#ffffff';
            emit = 1.0;
          } else if (rnd(px, py, 7606) > 0.62) {
            col = '#dcf9f7';
            emit = 0.95;
          }
          ctx.fillStyle = col;
          ctx.fillRect(x + px, y + py, 1, 1);
          this.setTileHeight(TextureIndex.SEA_LANTERN, px, py, border ? 0.65 : 0.5);
          const [er, eg, eb] = hexToRgb(col);
          this.setTileEmissive(TextureIndex.SEA_LANTERN, px, py, er * emit, eg * emit, eb * emit, 255);
        }
      }
    });

    // --- 70..74: REDSTONE ---
    this.drawTile(TextureIndex.REDSTONE_WIRE, (ctx, x, y) => {
      ctx.clearRect(x, y, T, T);
      ctx.fillStyle = '#b31919';
      ctx.fillRect(x + 10, y + 10, 12, 12);
      ctx.fillRect(x + 14, y, 4, T);
      ctx.fillRect(x, y + 14, T, 4);
      ctx.fillStyle = '#ff3838';
      ctx.fillRect(x + 12, y + 12, 8, 8);
      ctx.fillRect(x + 15, y + 2, 2, 28);
      ctx.fillRect(x + 2, y + 15, 28, 2);
      this.fillTileRoughness(TextureIndex.REDSTONE_WIRE, 0.65);
    });

    this.drawTile(TextureIndex.REDSTONE_TORCH, (ctx, x, y) => {
      ctx.clearRect(x, y, T, T);
      this.fillTileRoughness(TextureIndex.REDSTONE_TORCH, 0.72);
      ctx.fillStyle = '#5c4028';
      ctx.fillRect(x + 14, y + 12, 4, 20);
      ctx.fillStyle = '#7b5839';
      ctx.fillRect(x + 16, y + 12, 2, 20);
      ctx.fillStyle = '#a31111';
      ctx.fillRect(x + 12, y + 4, 8, 8);
      ctx.fillStyle = '#ff2a2a';
      ctx.fillRect(x + 14, y + 5, 4, 5);
      ctx.fillStyle = '#ffb5b5';
      ctx.fillRect(x + 15, y + 6, 2, 2);
      for (let py = 4; py < 12; py++) {
        for (let px = 12; px < 20; px++) {
          this.setTileEmissive(TextureIndex.REDSTONE_TORCH, px, py, 255, 42, 42, 255);
        }
      }
    });

    this.drawTile(TextureIndex.LEVER, (ctx, x, y) => {
      ctx.clearRect(x, y, T, T);
      ctx.fillStyle = '#66686e';
      ctx.fillRect(x + 8, y + 22, 16, 8);
      ctx.fillStyle = '#8b8e96';
      ctx.fillRect(x + 10, y + 22, 12, 2);
      ctx.fillStyle = '#5c4028';
      ctx.fillRect(x + 14, y + 14, 4, 8);
      ctx.fillRect(x + 16, y + 8, 4, 7);
      ctx.fillRect(x + 18, y + 4, 4, 5);
      this.fillTileRoughness(TextureIndex.LEVER, 0.78);
    });

    this.drawTile(TextureIndex.REDSTONE_LAMP, (ctx, x, y) => {
      this.fillTileRoughness(TextureIndex.REDSTONE_LAMP, 0.42);
      for (let py = 0; py < T; py++) {
        for (let px = 0; px < T; px++) {
          const grid = px < 2 || py < 2 || px >= 30 || py >= 30 || px === 15 || px === 16 || py === 15 || py === 16;
          const corner = (px < 4 || px >= 28) && (py < 4 || py >= 28);
          const col = grid
            ? (corner ? '#3b2416' : '#24150c')
            : (rnd(px, py, 7301) > 0.55 ? '#754827' : '#57341c');
          ctx.fillStyle = col;
          ctx.fillRect(x + px, y + py, 1, 1);
          this.setTileHeight(TextureIndex.REDSTONE_LAMP, px, py, grid ? 0.68 : 0.44);
          this.setTileRoughness(TextureIndex.REDSTONE_LAMP, px, py, grid ? 0.34 : 0.48);
        }
      }
    });

    this.drawTile(TextureIndex.REDSTONE_LAMP_LIT, (ctx, x, y) => {
      this.fillTileRoughness(TextureIndex.REDSTONE_LAMP_LIT, 0.24);
      for (let py = 0; py < T; py++) {
        for (let px = 0; px < T; px++) {
          const grid = px < 2 || py < 2 || px >= 30 || py >= 30 || px === 15 || px === 16 || py === 15 || py === 16;
          const d = Math.min(Math.abs(px - 8), Math.abs(px - 23)) + Math.min(Math.abs(py - 8), Math.abs(py - 23));
          let col = '#ea9f35';
          let emit = 0.86;
          if (grid) {
            col = '#3d2211';
            emit = 0.16;
          } else if (d < 4) {
            col = '#fffbe0';
            emit = 1.0;
          } else if (d < 8) {
            col = '#ffe994';
            emit = 0.96;
          }
          ctx.fillStyle = col;
          ctx.fillRect(x + px, y + py, 1, 1);
          this.setTileHeight(TextureIndex.REDSTONE_LAMP_LIT, px, py, grid ? 0.68 : 0.5);
          this.setTileRoughness(TextureIndex.REDSTONE_LAMP_LIT, px, py, grid ? 0.34 : 0.22);
          const [er, eg, eb] = hexToRgb(col);
          this.setTileEmissive(TextureIndex.REDSTONE_LAMP_LIT, px, py, er * emit, eg * emit, eb * emit, 255);
        }
      }
    });

    // --- 75..76: FARMLAND ---
    this.drawTile(TextureIndex.FARMLAND_TOP, (ctx, x, y) => {
      this.fillTileRoughness(TextureIndex.FARMLAND_TOP, 0.92);
      for (let py = 0; py < T; py++) {
        const furrow = py % 6 === 2 || py % 6 === 3;
        for (let px = 0; px < T; px++) {
          const r = rnd(px, py, 8811);
          const col = furrow ? '#2d190a' : r > 0.65 ? '#5d3b21' : '#4a2f1a';
          ctx.fillStyle = col;
          ctx.fillRect(x + px, y + py, 1, 1);
          this.setTileHeight(TextureIndex.FARMLAND_TOP, px, py, furrow ? 0.25 : 0.6);
        }
      }
    });
    this.drawTile(TextureIndex.FARMLAND_SIDE, (ctx, x, y) => {
      paintDirt(ctx, x, y, TextureIndex.FARMLAND_SIDE);
      ctx.fillStyle = '#4a2f1a';
      ctx.fillRect(x, y, T, 5);
      ctx.fillStyle = '#331e0e';
      ctx.fillRect(x, y + 5, T, 2);
    });

    // --- 77: COBWEB ---
    this.drawTile(TextureIndex.COBWEB, (ctx, x, y) => {
      ctx.clearRect(x, y, T, T);
      this.fillTileRoughness(TextureIndex.COBWEB, 0.85);
      ctx.strokeStyle = '#e5e7eb';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(x + 1, y + 1); ctx.lineTo(x + 31, y + 31);
      ctx.moveTo(x + 31, y + 1); ctx.lineTo(x + 1, y + 31);
      ctx.moveTo(x + 16, y + 1); ctx.lineTo(x + 16, y + 31);
      ctx.moveTo(x + 1, y + 16); ctx.lineTo(x + 31, y + 16);
      ctx.stroke();
      ctx.strokeStyle = '#d1d5db';
      ctx.strokeRect(x + 10.5, y + 10.5, 11, 11);
      ctx.strokeRect(x + 5.5, y + 5.5, 21, 21);
    });

    // --- 78: RAIL ---
    this.drawTile(TextureIndex.RAIL, (ctx, x, y) => {
      ctx.clearRect(x, y, T, T);
      this.fillTileRoughness(TextureIndex.RAIL, 0.72);
      // Wooden sleepers
      for (const ty of [4, 14, 24]) {
        ctx.fillStyle = '#7a5229';
        ctx.fillRect(x + 2, y + ty, 28, 4);
        ctx.fillStyle = '#523416';
        ctx.fillRect(x + 2, y + ty + 3, 28, 1);
      }
      // Steel rails
      for (const rx of [6, 22]) {
        ctx.fillStyle = '#adb4bc';
        ctx.fillRect(x + rx, y, 4, T);
        ctx.fillStyle = '#eef2f6';
        ctx.fillRect(x + rx, y, 2, T);
        ctx.fillStyle = '#676d75';
        ctx.fillRect(x + rx + 3, y, 1, T);
        for (let py = 0; py < T; py++) {
          for (let dx = 0; dx < 4; dx++) {
            this.setTileRoughness(TextureIndex.RAIL, rx + dx, py, 0.22);
            this.setTileHeight(TextureIndex.RAIL, rx + dx, py, 0.75);
            this.setTileMetalness(TextureIndex.RAIL, rx + dx, py, 0.88);
          }
        }
      }
    });

    // --- 79..82: FLORA ---
    this.drawTile(TextureIndex.SUGAR_CANE, (ctx, x, y) => {
      ctx.clearRect(x, y, T, T);
      this.fillTileRoughness(TextureIndex.SUGAR_CANE, 0.85);
      for (const sx of [4, 12, 20, 26]) {
        ctx.fillStyle = '#73b329';
        ctx.fillRect(x + sx, y, 4, T);
        ctx.fillStyle = '#9fe642';
        ctx.fillRect(x + sx, y, 2, T);
        ctx.fillStyle = '#4e7e17';
        ctx.fillRect(x + sx, y + 8, 4, 2);
        ctx.fillRect(x + sx, y + 18, 4, 2);
        ctx.fillRect(x + sx, y + 28, 4, 2);
      }
    });

    this.drawTile(TextureIndex.RED_MUSHROOM, (ctx, x, y) => {
      ctx.clearRect(x, y, T, T);
      this.fillTileRoughness(TextureIndex.RED_MUSHROOM, 0.82);
      ctx.fillStyle = '#e5dccb';
      ctx.fillRect(x + 14, y + 16, 4, 16);
      ctx.fillStyle = '#c9beaa';
      ctx.fillRect(x + 16, y + 16, 2, 16);
      ctx.fillStyle = '#d42828';
      ctx.fillRect(x + 8, y + 7, 16, 9);
      ctx.fillRect(x + 6, y + 10, 20, 6);
      ctx.fillStyle = '#9e1a1a';
      ctx.fillRect(x + 6, y + 14, 20, 2);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(x + 10, y + 9, 4, 3);
      ctx.fillRect(x + 18, y + 9, 4, 3);
      ctx.fillRect(x + 14, y + 12, 4, 3);
    });

    this.drawTile(TextureIndex.BROWN_MUSHROOM, (ctx, x, y) => {
      ctx.clearRect(x, y, T, T);
      this.fillTileRoughness(TextureIndex.BROWN_MUSHROOM, 0.82);
      ctx.fillStyle = '#d8cca8';
      ctx.fillRect(x + 14, y + 15, 4, 17);
      ctx.fillStyle = '#87562b';
      ctx.fillRect(x + 6, y + 8, 20, 7);
      ctx.fillRect(x + 9, y + 6, 14, 3);
      ctx.fillStyle = '#5c3818';
      ctx.fillRect(x + 6, y + 13, 20, 2);
      ctx.fillStyle = '#ac7544';
      ctx.fillRect(x + 10, y + 7, 10, 2);
    });

    this.drawTile(TextureIndex.LILY_PAD, (ctx, x, y) => {
      ctx.clearRect(x, y, T, T);
      this.fillTileRoughness(TextureIndex.LILY_PAD, 0.78);
      for (let py = 0; py < T; py++) {
        for (let px = 0; px < T; px++) {
          const dx = px - 15.5;
          const dy = py - 15.5;
          const dist = Math.hypot(dx, dy);
          if (dist > 13) continue;
          // V-notch on top right
          if (dy < 0 && dx > 0 && dx < 6 && Math.abs(dx - 3) < (-dy) * 0.45) continue;
          const col = dist > 11.5 ? '#2b5921' : dist < 5 ? '#4c963d' : '#3c7930';
          ctx.fillStyle = col;
          ctx.fillRect(x + px, y + py, 1, 1);
        }
      }
    });

    // --- 83: DRIPSTONE_BLOCK ---
    drawNoiseTile(
      TextureIndex.DRIPSTONE_BLOCK,
      '#845d4b',
      [
        { threshold: 0.76, color: '#9e705c', heightOffset: 0.08 },
        { threshold: 0.3, color: '#785443', heightOffset: 0.0 },
        { threshold: 0.0, color: '#5b3f32', heightOffset: -0.1 }
      ],
      7123,
      0.86
    );

    // --- 84: ICE ---
    this.drawTile(TextureIndex.ICE, (ctx, x, y) => {
      this.fillTileRoughness(TextureIndex.ICE, 0.14);
      for (let py = 0; py < T; py++) {
        for (let px = 0; px < T; px++) {
          const r = rnd(px, py, 8812);
          ctx.fillStyle = r > 0.76 ? '#bee7fa' : r < 0.24 ? '#72add0' : '#8ec6e6';
          ctx.fillRect(x + px, y + py, 1, 1);
          this.setTileHeight(TextureIndex.ICE, px, py, 0.5 + (r - 0.5) * 0.1);
        }
      }
      ctx.fillStyle = '#e4f6ff';
      ctx.fillRect(x + 4, y + 7, 10, 2);
      ctx.fillRect(x + 10, y + 9, 6, 2);
      ctx.fillRect(x + 17, y + 20, 10, 2);
    });

    // --- 85: SPAWNER ---
    this.drawTile(TextureIndex.SPAWNER, (ctx, x, y) => {
      ctx.fillStyle = '#12181c';
      ctx.fillRect(x, y, T, T);
      this.fillTileRoughness(TextureIndex.SPAWNER, 0.45);
      // Fire core
      ctx.fillStyle = '#e67e22';
      ctx.fillRect(x + 10, y + 10, 12, 12);
      ctx.fillStyle = '#f39c12';
      ctx.fillRect(x + 12, y + 12, 8, 8);
      ctx.fillStyle = '#ffe55c';
      ctx.fillRect(x + 14, y + 14, 4, 4);
      for (let py = 10; py < 22; py++) {
        for (let px = 10; px < 22; px++) {
          this.setTileEmissive(TextureIndex.SPAWNER, px, py, 240, 145, 30, 255);
        }
      }
      // Cage bars
      ctx.fillStyle = '#38434a';
      ctx.fillRect(x, y, T, 3);
      ctx.fillRect(x, y + 29, T, 3);
      ctx.fillRect(x, y, 3, T);
      ctx.fillRect(x + 29, y, 3, T);
      ctx.fillStyle = '#293238';
      ctx.fillRect(x + 10, y, 3, T);
      ctx.fillRect(x + 19, y, 3, T);
      ctx.fillRect(x, y + 10, T, 3);
      ctx.fillRect(x, y + 19, T, 3);
      for (let py = 0; py < T; py++) {
        for (let px = 0; px < T; px++) {
          const isBar = px < 3 || py < 3 || px >= 29 || py >= 29 || (px >= 10 && px < 13) || (px >= 19 && px < 22) || (py >= 10 && py < 13) || (py >= 19 && py < 22);
          if (isBar) {
            this.setTileEmissive(TextureIndex.SPAWNER, px, py, 0, 0, 0, 0);
            this.setTileHeight(TextureIndex.SPAWNER, px, py, 0.78);
            this.setTileRoughness(TextureIndex.SPAWNER, px, py, 0.32);
            this.setTileMetalness(TextureIndex.SPAWNER, px, py, 0.78);
          }
        }
      }
    });

    // --- 86..91: END DIMENSION ---
    drawNoiseTile(
      TextureIndex.END_STONE,
      '#dfdba5',
      [
        { threshold: 0.74, color: '#efecbc', heightOffset: 0.08 },
        { threshold: 0.25, color: '#c7c183', heightOffset: -0.04 },
        { threshold: 0.0, color: '#a8a164', heightOffset: -0.14 }
      ],
      9101,
      0.85
    );

    const paintEndFrameTop = (tileIndex: number, filled: boolean) => {
      this.drawTile(tileIndex, (ctx, x, y) => {
        ctx.fillStyle = '#385941';
        ctx.fillRect(x, y, T, T);
        ctx.fillStyle = '#4c7557';
        ctx.fillRect(x + 2, y + 2, 28, 28);
        ctx.fillStyle = '#dfdba5';
        ctx.fillRect(x + 2, y + 2, 4, 4);
        ctx.fillRect(x + 26, y + 2, 4, 4);
        ctx.fillRect(x + 2, y + 26, 4, 4);
        ctx.fillRect(x + 26, y + 26, 4, 4);
        ctx.fillStyle = '#143326';
        ctx.fillRect(x + 8, y + 8, 16, 16);
        this.fillTileRoughness(tileIndex, 0.62);
        if (filled) {
          ctx.fillStyle = '#11998e';
          ctx.fillRect(x + 10, y + 10, 12, 12);
          ctx.fillStyle = '#38ef7d';
          ctx.fillRect(x + 12, y + 12, 8, 8);
          ctx.fillStyle = '#0a1012';
          ctx.fillRect(x + 15, y + 12, 2, 8);
          for (let py = 10; py < 22; py++) {
            for (let px = 10; px < 22; px++) {
              this.setTileEmissive(tileIndex, px, py, 40, 220, 130, 255);
              this.setTileRoughness(tileIndex, px, py, 0.16);
            }
          }
        }
      });
    };
    paintEndFrameTop(TextureIndex.END_PORTAL_FRAME_TOP, false);
    paintEndFrameTop(TextureIndex.END_PORTAL_FRAME_FILLED_TOP, true);

    this.drawTile(TextureIndex.END_PORTAL_FRAME_SIDE, (ctx, x, y) => {
      for (let py = 8; py < T; py++) {
        for (let px = 0; px < T; px++) {
          const r = rnd(px, py, 9202);
          ctx.fillStyle = r > 0.72 ? '#efecbc' : r < 0.22 ? '#c4be80' : '#dfdba5';
          ctx.fillRect(x + px, y + py, 1, 1);
        }
      }
      ctx.fillStyle = '#2f4c37';
      ctx.fillRect(x, y, T, 8);
      ctx.fillStyle = '#476e52';
      ctx.fillRect(x, y + 2, T, 4);
      this.fillTileRoughness(TextureIndex.END_PORTAL_FRAME_SIDE, 0.68);
    });

    this.drawTile(TextureIndex.END_PORTAL, (ctx, x, y) => {
      ctx.fillStyle = '#050611';
      ctx.fillRect(x, y, T, T);
      this.fillTileRoughness(TextureIndex.END_PORTAL, 0.1);
      for (let py = 0; py < T; py++) {
        for (let px = 0; px < T; px++) {
          const r = rnd(px, py, 9303);
          if (r > 0.94) {
            const col = r > 0.98 ? '#ffffff' : r > 0.96 ? '#6ce9e1' : '#b28cff';
            ctx.fillStyle = col;
            ctx.fillRect(x + px, y + py, 1, 1);
            const [er, eg, eb] = hexToRgb(col);
            this.setTileEmissive(TextureIndex.END_PORTAL, px, py, er, eg, eb, 255);
          } else if (r > 0.75) {
            ctx.fillStyle = '#111433';
            ctx.fillRect(x + px, y + py, 1, 1);
            this.setTileEmissive(TextureIndex.END_PORTAL, px, py, 16, 20, 56, 255);
          }
        }
      }
    });

    this.drawTile(TextureIndex.END_CRYSTAL, (ctx, x, y) => {
      ctx.clearRect(x, y, T, T);
      ctx.strokeStyle = '#b4adff';
      ctx.lineWidth = 2;
      ctx.strokeRect(x + 6, y + 6, 20, 20);
      ctx.fillStyle = '#e84393';
      ctx.fillRect(x + 12, y + 12, 8, 8);
      ctx.fillStyle = '#ff9ff3';
      ctx.fillRect(x + 14, y + 14, 4, 4);
      this.fillTileRoughness(TextureIndex.END_CRYSTAL, 0.14);
      this.fillTileEmissiveFromAlbedo(TextureIndex.END_CRYSTAL, 0.9);
    });

    // --- 92..95: CHERRY WOOD & BLOSSOMS ---
    paintLogSide(TextureIndex.CHERRY_LOG_SIDE, '#3b242c', '#2b1920', '#1d1016', '#563641', 920);
    paintLogTop(TextureIndex.CHERRY_LOG_TOP, '#321e26', '#d8a69d', '#b8837b', '#8d5b56');
    paintLeaves(TextureIndex.CHERRY_LEAVES, ['#c4608b', '#e381aa', '#f5a6c7', '#ffd3e5'], 940, '#fff4f8');
    paintPlanks(TextureIndex.CHERRY_PLANKS, '#df9da0', '#c78185', '#eeb4b7', '#9b595e', '#f8ccce', 950);

    // --- 96..99: SPRUCE WOOD & NEEDLES ---
    paintLogSide(TextureIndex.SPRUCE_LOG_SIDE, '#3d2817', '#2b1a0e', '#1e1209', '#523822', 960);
    paintLogTop(TextureIndex.SPRUCE_LOG_TOP, '#322012', '#8f673c', '#6e4d29', '#533719');
    paintLeaves(TextureIndex.SPRUCE_LEAVES, ['#1f3b1e', '#2d532a', '#3b6a36', '#4d8247'], 980);
    paintPlanks(TextureIndex.SPRUCE_PLANKS, '#73502d', '#5c3e20', '#876039', '#3d2712', '#9c7349', 990);

    // --- 100: DEEPSLATE ---
    this.drawTile(TextureIndex.DEEPSLATE, (ctx, x, y) => paintStone(ctx, x, y, TextureIndex.DEEPSLATE, 210, true));

    // --- 101: TERRACOTTA ---
    drawNoiseTile(
      TextureIndex.TERRACOTTA,
      '#985d44',
      [
        { threshold: 0.78, color: '#844e37', heightOffset: -0.05 },
        { threshold: 0.25, color: '#a5674c', heightOffset: 0.03 },
        { threshold: 0.0, color: '#b47458', heightOffset: 0.06 }
      ],
      1015,
      0.86
    );

    // --- 102: RED_SAND ---
    this.drawTile(TextureIndex.RED_SAND, (ctx, x, y) => {
      for (let py = 0; py < T; py++) {
        for (let px = 0; px < T; px++) {
          const ripple = Math.sin(px * 0.35 + py * 0.25) * 0.14;
          const r = rnd(px, py, 1021) * 0.7 + ripple + 0.15;
          const col = r > 0.78 ? '#9c4b22' : r < 0.24 ? '#d47843' : '#ba5f2d';
          ctx.fillStyle = col;
          ctx.fillRect(x + px, y + py, 1, 1);
          this.setTileHeight(TextureIndex.RED_SAND, px, py, 0.5 + ripple * 0.5);
          this.setTileRoughness(TextureIndex.RED_SAND, px, py, 0.94);
        }
      }
    });

    // --- 103: LANTERN ---
    this.drawTile(TextureIndex.LANTERN, (ctx, x, y) => {
      ctx.clearRect(x, y, T, T);
      this.fillTileRoughness(TextureIndex.LANTERN, 0.35);
      this.fillTileMetalness(TextureIndex.LANTERN, 0.86);
      // Chain link
      ctx.fillStyle = '#4e5864';
      ctx.fillRect(x + 14, y + 1, 4, 6);
      // Iron cap & base
      ctx.fillStyle = '#333b44';
      ctx.fillRect(x + 9, y + 7, 14, 4);
      ctx.fillRect(x + 11, y + 5, 10, 2);
      ctx.fillRect(x + 8, y + 25, 16, 6);
      // Iron vertical struts
      ctx.fillRect(x + 8, y + 11, 2, 14);
      ctx.fillRect(x + 22, y + 11, 2, 14);
      // Warm glowing amber core
      ctx.fillStyle = '#ff981a';
      ctx.fillRect(x + 10, y + 11, 12, 14);
      ctx.fillStyle = '#ffd24d';
      ctx.fillRect(x + 12, y + 13, 8, 10);
      ctx.fillStyle = '#fff9d6';
      ctx.fillRect(x + 14, y + 15, 4, 6);
      for (let py = 11; py < 25; py++) {
        for (let px = 10; px < 22; px++) {
          this.setTileEmissive(TextureIndex.LANTERN, px, py, 255, 195, 75, 255);
          this.setTileRoughness(TextureIndex.LANTERN, px, py, 0.14);
          this.setTileMetalness(TextureIndex.LANTERN, px, py, 0.0);
        }
      }
    });

    // --- 104: TALL_GRASS ---
    this.drawTile(TextureIndex.TALL_GRASS, (ctx, x, y) => {
      ctx.clearRect(x, y, T, T);
      this.fillTileRoughness(TextureIndex.TALL_GRASS, 0.9);
      const blades = [
        [5, 10, 3, '#3b731d', '#58a02d'],
        [10, 5, 3, '#448222', '#6ab838'],
        [15, 3, 2, '#3b731d', '#7ad044'],
        [19, 7, 3, '#448222', '#64b034'],
        [24, 11, 3, '#36681a', '#549a2a']
      ];
      for (const [bx, topY, w, baseC, tipC] of blades) {
        ctx.fillStyle = baseC as string;
        ctx.fillRect(x + (bx as number), y + (topY as number) + 6, w as number, 32 - ((topY as number) + 6));
        ctx.fillStyle = tipC as string;
        ctx.fillRect(x + (bx as number), y + (topY as number), Math.max(1, (w as number) - 1), 8);
      }
    });

    // --- 105: BLUE_ORCHID ---
    this.drawTile(TextureIndex.BLUE_ORCHID, (ctx, x, y) => {
      ctx.clearRect(x, y, T, T);
      this.fillTileRoughness(TextureIndex.BLUE_ORCHID, 0.88);
      ctx.fillStyle = '#367521';
      ctx.fillRect(x + 15, y + 11, 2, 21);
      ctx.fillRect(x + 10, y + 20, 5, 2);
      ctx.fillRect(x + 17, y + 17, 5, 2);
      // Cyan-azure orchid blossoms
      const petals = [[12, 5], [17, 7], [11, 11]];
      for (const [px, py] of petals) {
        ctx.fillStyle = '#1d87c9';
        ctx.fillRect(x + px, y + py, 6, 5);
        ctx.fillStyle = '#53c8ff';
        ctx.fillRect(x + px + 1, y + py + 1, 4, 3);
        ctx.fillStyle = '#e5f8ff';
        ctx.fillRect(x + px + 2, y + py + 2, 2, 1);
      }
    });

    // --- 106: PINK_BLOSSOM ---
    this.drawTile(TextureIndex.PINK_BLOSSOM, (ctx, x, y) => {
      ctx.clearRect(x, y, T, T);
      this.fillTileRoughness(TextureIndex.PINK_BLOSSOM, 0.88);
      ctx.fillStyle = '#3d7c24';
      ctx.fillRect(x + 15, y + 13, 2, 19);
      const blooms = [[9, 7], [17, 5], [14, 12]];
      for (const [bx, by] of blooms) {
        ctx.fillStyle = '#eb75a7';
        ctx.fillRect(x + bx, y + by, 6, 6);
        ctx.fillStyle = '#ffb8d6';
        ctx.fillRect(x + bx + 1, y + by + 1, 4, 4);
        ctx.fillStyle = '#ffe57f';
        ctx.fillRect(x + bx + 2, y + by + 2, 2, 2);
      }
    });

    // --- 107: AMETHYST_CLUSTER ---
    this.drawTile(TextureIndex.AMETHYST_CLUSTER, (ctx, x, y) => {
      ctx.clearRect(x, y, T, T);
      this.fillTileRoughness(TextureIndex.AMETHYST_CLUSTER, 0.14);
      const shards = [
        [7, 13, 5, 19, '#7f3bc9', '#b572ff'],
        [13, 5, 6, 27, '#8e44de', '#d8a6ff'],
        [20, 11, 5, 21, '#7533bd', '#be80ff']
      ];
      for (const [sx, sy, sw, sh, dark, light] of shards) {
        ctx.fillStyle = dark as string;
        ctx.fillRect(x + (sx as number), y + (sy as number), sw as number, sh as number);
        ctx.fillStyle = light as string;
        ctx.fillRect(x + (sx as number), y + (sy as number), Math.ceil((sw as number) * 0.5), (sh as number) - 2);
        ctx.fillStyle = '#f6e8ff';
        ctx.fillRect(x + (sx as number) + 1, y + (sy as number), 2, 3);
        for (let py = sy as number; py < (sy as number) + (sh as number); py++) {
          for (let px = sx as number; px < (sx as number) + (sw as number); px++) {
            this.setTileEmissive(TextureIndex.AMETHYST_CLUSTER, px, py, 165, 95, 235, 255);
            this.setTileHeight(TextureIndex.AMETHYST_CLUSTER, px, py, 0.82);
          }
        }
      }
    });

    // --- 108: AMETHYST_BLOCK ---
    this.drawTile(TextureIndex.AMETHYST_BLOCK, (ctx, x, y) => {
      this.fillTileRoughness(TextureIndex.AMETHYST_BLOCK, 0.16);
      for (let py = 0; py < T; py++) {
        for (let px = 0; px < T; px++) {
          const facet = ((px + py) >> 3) ^ ((px - py + 32) >> 3);
          const edge = (px + py) % 8 === 0 || (px - py + 32) % 8 === 0;
          let col = facet & 1 ? '#874ad1' : '#9c61e3';
          let h = 0.55;
          if (edge) {
            col = '#c69bff';
            h = 0.78;
          } else if (rnd(px, py, 1080) < 0.2) {
            col = '#692fad';
            h = 0.42;
          }
          ctx.fillStyle = col;
          ctx.fillRect(x + px, y + py, 1, 1);
          this.setTileHeight(TextureIndex.AMETHYST_BLOCK, px, py, h);
        }
      }
    });

    // --- 109: MOSS_BLOCK ---
    drawNoiseTile(
      TextureIndex.MOSS_BLOCK,
      '#4f7f27',
      [
        { threshold: 0.8, color: '#355918', heightOffset: -0.14 },
        { threshold: 0.52, color: '#5d9331', heightOffset: 0.05 },
        { threshold: 0.2, color: '#75b040', heightOffset: 0.12 },
        { threshold: 0.0, color: '#94cf55', heightOffset: 0.19 }
      ],
      1090,
      0.93
    );

    // --- 110..111: CAMPFIRE ---
    this.drawTile(TextureIndex.CAMPFIRE_SIDE, (ctx, x, y) => {
      ctx.clearRect(x, y, T, T);
      this.fillTileRoughness(TextureIndex.CAMPFIRE_SIDE, 0.84);
      // Stacked crossed logs at bottom
      ctx.fillStyle = '#5e4124';
      ctx.fillRect(x + 1, y + 22, 30, 8);
      ctx.fillStyle = '#7c5732';
      ctx.fillRect(x + 2, y + 18, 28, 6);
      ctx.fillStyle = '#402a14';
      ctx.fillRect(x + 2, y + 23, 5, 6);
      ctx.fillRect(x + 25, y + 23, 5, 6);
      // Glowing ember bed
      ctx.fillStyle = '#ff5a00';
      ctx.fillRect(x + 6, y + 17, 20, 3);
      ctx.fillStyle = '#ffd000';
      ctx.fillRect(x + 10, y + 16, 12, 3);
      // Fire tongues above logs
      ctx.fillStyle = '#ff6d00';
      ctx.fillRect(x + 8, y + 8, 16, 9);
      ctx.fillStyle = '#ffcc22';
      ctx.fillRect(x + 11, y + 5, 10, 11);
      ctx.fillStyle = '#fff5b5';
      ctx.fillRect(x + 14, y + 9, 4, 7);
      for (let py = 5; py < 20; py++) {
        for (let px = 6; px < 26; px++) {
          if (py >= 16 || (px >= 8 && px < 24 && py >= 8) || (px >= 11 && px < 21)) {
            this.setTileEmissive(TextureIndex.CAMPFIRE_SIDE, px, py, 255, 155, 35, 255);
            this.setTileRoughness(TextureIndex.CAMPFIRE_SIDE, px, py, 0.15);
          }
        }
      }
    });

    this.drawTile(TextureIndex.CAMPFIRE_TOP, (ctx, x, y) => {
      ctx.fillStyle = '#2d1c0d';
      ctx.fillRect(x, y, T, T);
      ctx.fillStyle = '#6c4b2a';
      ctx.fillRect(x + 2, y + 4, 28, 6);
      ctx.fillRect(x + 2, y + 22, 28, 6);
      ctx.fillStyle = '#ff4d00';
      ctx.fillRect(x + 7, y + 10, 18, 12);
      ctx.fillStyle = '#ffc400';
      ctx.fillRect(x + 10, y + 12, 12, 8);
      ctx.fillStyle = '#fff7bd';
      ctx.fillRect(x + 13, y + 14, 6, 4);
      this.fillTileRoughness(TextureIndex.CAMPFIRE_TOP, 0.78);
      for (let py = 10; py < 22; py++) {
        for (let px = 7; px < 25; px++) {
          this.setTileEmissive(TextureIndex.CAMPFIRE_TOP, px, py, 255, 145, 30, 255);
        }
      }
    });

    // --- 112..113: COPPER ---
    paintOre(TextureIndex.COPPER_ORE, '#f0946c', '#d16d45', '#3e9278', 112, 0.30, undefined, 0.88);
    this.drawTile(TextureIndex.COPPER_BLOCK, (ctx, x, y) => {
      this.fillTileRoughness(TextureIndex.COPPER_BLOCK, 0.26);
      this.fillTileMetalness(TextureIndex.COPPER_BLOCK, 0.88);
      for (let py = 0; py < T; py++) {
        for (let px = 0; px < T; px++) {
          const border = px < 2 || py < 2 || px >= 30 || py >= 30;
          const quadSeam = px === 15 || py === 15;
          const inner = px === 5 || py === 5 || px === 26 || py === 26;
          const n = rnd(px, py, 1130);
          let col = n > 0.72 ? '#b65d3c' : n < 0.2 ? '#de805a' : '#d2734e';
          let h = 0.56;
          let rough = 0.28;
          let metal = 0.88;
          if (border) {
            col = px < 2 || py < 2 ? '#f0a07c' : '#853e24';
            h = 0.74;
            rough = px < 2 || py < 2 ? 0.16 : 0.34;
            metal = 0.90;
          } else if (inner) {
            col = '#94472b';
            h = 0.38;
            rough = 0.38;
            metal = 0.75;
          } else if (quadSeam) {
            col = n > 0.7 ? '#4aa387' : '#8c4227';
            h = 0.34;
            rough = n > 0.7 ? 0.56 : 0.42;
            metal = n > 0.7 ? 0.25 : 0.72;
          } else if ((px < 4 || py < 4) && n > 0.88) {
            col = '#57b094';
            rough = 0.52;
            metal = 0.28;
          }
          ctx.fillStyle = col;
          ctx.fillRect(x + px, y + py, 1, 1);
          this.setTileHeight(TextureIndex.COPPER_BLOCK, px, py, h);
          this.setTileRoughness(TextureIndex.COPPER_BLOCK, px, py, rough);
          this.setTileMetalness(TextureIndex.COPPER_BLOCK, px, py, metal);
        }
      }
    });

    // --- 114: PACKED_ICE ---
    drawNoiseTile(
      TextureIndex.PACKED_ICE,
      '#84afe0',
      [
        { threshold: 0.78, color: '#a8ccf2', heightOffset: 0.08 },
        { threshold: 0.3, color: '#7ca7d9', heightOffset: 0.0 },
        { threshold: 0.0, color: '#618ec4', heightOffset: -0.06 }
      ],
      1140,
      0.22
    );

    // --- 115..116: BASALT ---
    paintLogSide(TextureIndex.BASALT_SIDE, '#484a52', '#35373e', '#26282e', '#626570', 1150);
    this.drawTile(TextureIndex.BASALT_TOP, (ctx, x, y) => {
      this.fillTileRoughness(TextureIndex.BASALT_TOP, 0.8);
      for (let py = 0; py < T; py++) {
        for (let px = 0; px < T; px++) {
          const dx = Math.abs(px - 15.5);
          const dy = Math.abs(py - 15.5);
          const ring = Math.max(dx, dy);
          let col = '#4f515a';
          let h = 0.55;
          if (ring >= 13) {
            col = '#32343b';
            h = 0.68;
          } else if (ring >= 8 && ring <= 10) {
            col = '#636670';
            h = 0.48;
          } else if (ring < 4) {
            col = '#3a3c44';
            h = 0.44;
          }
          ctx.fillStyle = col;
          ctx.fillRect(x + px, y + py, 1, 1);
          this.setTileHeight(TextureIndex.BASALT_TOP, px, py, h);
        }
      }
    });

    // --- 117: OAK_DOOR ---
    this.drawTile(TextureIndex.OAK_DOOR, (ctx, x, y) => {
      this.fillTileRoughness(TextureIndex.OAK_DOOR, 0.75);
      for (let py = 0; py < T; py++) {
        for (let px = 0; px < T; px++) {
          const isOuterFrame = px < 3 || px >= T - 3 || py < 3 || py >= T - 3;
          const isMidRail = py >= 15 && py <= 17;
          const isWindowCutout = py >= 5 && py <= 12 && px >= 6 && px <= T - 7;
          const isMullion = isWindowCutout && (px === 15 || px === 16 || py === 8 || py === 9);
          const isBottomPanel = py >= 20 && py <= T - 5 && px >= 6 && px <= T - 7;
          const isHandle = py >= 15 && py <= 18 && px >= T - 7 && px <= T - 5;

          if (isWindowCutout && !isMullion) {
            ctx.fillStyle = 'rgba(182, 224, 240, 0.28)';
            ctx.fillRect(x + px, y + py, 1, 1);
            this.setTileHeight(TextureIndex.OAK_DOOR, px, py, 0.25);
            this.setTileRoughness(TextureIndex.OAK_DOOR, px, py, 0.14);
            continue;
          }

          let col = '#b3834e';
          let h = 0.56;
          let rough = 0.76;
          let metal = 0.0;
          if (isHandle) {
            col = '#383b42';
            h = 0.85;
            rough = 0.25;
            metal = 0.90;
          } else if (isOuterFrame || isMidRail || isMullion) {
            col = (px + py) % 5 === 0 ? '#76502b' : '#855a30';
            h = 0.72;
          } else if (isBottomPanel) {
            col = py % 4 === 0 ? '#916637' : '#9c6e3b';
            h = 0.44;
          } else if (px % 5 === 0 || py % 8 === 0) {
            col = '#9f703c';
            h = 0.52;
          }
          ctx.fillStyle = col;
          ctx.fillRect(x + px, y + py, 1, 1);
          this.setTileHeight(TextureIndex.OAK_DOOR, px, py, h);
          this.setTileRoughness(TextureIndex.OAK_DOOR, px, py, rough);
          if (metal > 0) this.setTileMetalness(TextureIndex.OAK_DOOR, px, py, metal);
        }
      }
    });
  }

  private buildNormalRoughnessEmissiveMaps() {
    const S = TextureAtlas.ATLAS_SIZE;
    const T = TextureAtlas.TILE_SIZE;

    const normalImg = this.normalCtx.createImageData(S, S);
    const roughImg = this.roughnessCtx.createImageData(S, S);
    const emissiveImg = this.emissiveCtx.createImageData(S, S);
    const metalImg = this.metalnessCtx.createImageData(S, S);

    const nd = normalImg.data;
    const rd = roughImg.data;
    const ed = emissiveImg.data;
    const md = metalImg.data;
    const hb = this.heightBuffer;
    const rb = this.roughnessBuffer;
    const mb = this.metalnessBuffer;
    const eb = this.emissiveBuffer;

    // Tile-local clamped Sobel-like derivative avoids normal bleeding across neighbor tiles
    const strength = 3.4;
    for (let ty = 0; ty < TextureAtlas.TILES_PER_ROW; ty++) {
      const oy = ty * T;
      for (let tx = 0; tx < TextureAtlas.TILES_PER_ROW; tx++) {
        const ox = tx * T;
        for (let py = 0; py < T; py++) {
          const gy = oy + py;
          const rowBase = gy * S;
          const ymRow = (oy + (py > 0 ? py - 1 : 0)) * S;
          const ypRow = (oy + (py < T - 1 ? py + 1 : T - 1)) * S;
          for (let px = 0; px < T; px++) {
            const gx = ox + px;
            const xm = ox + (px > 0 ? px - 1 : 0);
            const xp = ox + (px < T - 1 ? px + 1 : T - 1);

            const hL = hb[rowBase + xm];
            const hR = hb[rowBase + xp];
            const hU = hb[ymRow + gx];
            const hD = hb[ypRow + gx];

            const dx = (hL - hR) * strength;
            const dy = (hU - hD) * strength;
            const invLen = 1.0 / Math.sqrt(dx * dx + dy * dy + 1.0);

            const bufIdx = rowBase + gx;
            const idx = bufIdx * 4;

            const nxVal = (dx * invLen * 0.5 + 0.5) * 255;
            const nyVal = (dy * invLen * 0.5 + 0.5) * 255;
            const nzVal = (invLen * 0.5 + 0.5) * 255;
            const hVal = hb[bufIdx] * 255;
            const rVal = rb[bufIdx] * 255;
            const mVal = mb[bufIdx] * 255;

            nd[idx] = nxVal <= 0 ? 0 : nxVal >= 255 ? 255 : (nxVal + 0.5) | 0;
            nd[idx + 1] = nyVal <= 0 ? 0 : nyVal >= 255 ? 255 : (nyVal + 0.5) | 0;
            nd[idx + 2] = nzVal <= 0 ? 0 : nzVal >= 255 ? 255 : (nzVal + 0.5) | 0;
            // Pack height into normalTexture.a so parallax relief + puddle crevice pooling share zero extra samplers
            nd[idx + 3] = hVal <= 0 ? 0 : hVal >= 255 ? 255 : (hVal + 0.5) | 0;

            const rByte = rVal <= 0 ? 0 : rVal >= 255 ? 255 : (rVal + 0.5) | 0;
            rd[idx] = rByte;
            rd[idx + 1] = rByte;
            rd[idx + 2] = rByte;
            rd[idx + 3] = 255;

            const mByte = mVal <= 0 ? 0 : mVal >= 255 ? 255 : (mVal + 0.5) | 0;
            md[idx] = mByte;
            md[idx + 1] = mByte;
            md[idx + 2] = mByte;
            md[idx + 3] = 255;

            ed[idx] = eb[idx];
            ed[idx + 1] = eb[idx + 1];
            ed[idx + 2] = eb[idx + 2];
            ed[idx + 3] = 255;
          }
        }
      }
    }

    this.normalCtx.putImageData(normalImg, 0, 0);
    this.roughnessCtx.putImageData(roughImg, 0, 0);
    this.emissiveCtx.putImageData(emissiveImg, 0, 0);
    this.metalnessCtx.putImageData(metalImg, 0, 0);
  }

  // Create 10 progressive mining crack stages (0-9)
  private createCrackTexture(): THREE.CanvasTexture {
    if (typeof document === 'undefined') {
      return new THREE.CanvasTexture({} as HTMLCanvasElement);
    }

    const crackCanvas = document.createElement('canvas');
    crackCanvas.width = 160; // 10 stages * 16px
    crackCanvas.height = 16;
    const ctx = crackCanvas.getContext('2d')!;
    ctx.imageSmoothingEnabled = false;

    const crackSegments: [number, number, number, number, number][] = [
      [8, 7, 7, 9, 0], [7, 9, 9, 10, 0],
      [8, 7, 9, 5, 1], [9, 10, 11, 11, 1], [7, 9, 5, 9, 1],
      [9, 5, 7, 3, 2], [11, 11, 13, 10, 2], [5, 9, 4, 12, 2], [8, 7, 6, 6, 2],
      [7, 3, 5, 2, 3], [13, 10, 14, 12, 3], [4, 12, 2, 11, 3], [6, 6, 3, 6, 3], [9, 5, 12, 4, 3],
      [5, 2, 3, 1, 4], [12, 4, 14, 3, 4], [14, 12, 15, 14, 4], [2, 11, 1, 13, 4], [9, 10, 8, 13, 4], [8, 13, 9, 15, 4],
      [3, 6, 2, 8, 5], [2, 8, 2, 11, 5], [5, 2, 8, 2, 5], [12, 4, 11, 7, 5], [11, 7, 13, 10, 5], [8, 13, 6, 14, 5],
      [3, 1, 1, 0, 6], [14, 3, 15, 2, 6], [1, 13, 0, 14, 6], [9, 15, 10, 15, 6], [6, 6, 8, 9, 6], [7, 3, 10, 2, 6],
      [10, 2, 12, 1, 7], [12, 1, 14, 0, 7], [3, 6, 4, 4, 7], [4, 4, 5, 2, 7], [6, 14, 4, 15, 7], [4, 15, 3, 15, 7], [13, 10, 15, 8, 7], [15, 8, 15, 7, 7],
      [0, 7, 2, 8, 8], [0, 14, 0, 10, 8], [15, 2, 15, 4, 8], [11, 11, 13, 13, 8], [13, 13, 14, 15, 8], [14, 15, 15, 15, 8], [1, 4, 3, 6, 8], [0, 3, 1, 4, 8], [7, 9, 9, 7, 8],
      [8, 0, 7, 3, 9], [15, 12, 14, 12, 9], [0, 15, 2, 15, 9], [2, 15, 4, 15, 9], [5, 9, 6, 12, 9], [6, 12, 8, 13, 9], [10, 5, 12, 4, 9], [12, 7, 15, 6, 9], [1, 9, 2, 11, 9]
    ];

    for (let stage = 0; stage < 10; stage++) {
      const ox = stage * 16;
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
      for (const seg of crackSegments) {
        if (seg[4] <= stage) {
          ctx.beginPath();
          ctx.moveTo(ox + seg[0] + 1, seg[1] + 1);
          ctx.lineTo(ox + seg[2] + 1, seg[3] + 1);
          ctx.stroke();
        }
      }
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.9)';
      for (const seg of crackSegments) {
        if (seg[4] <= stage) {
          ctx.beginPath();
          ctx.moveTo(ox + seg[0], seg[1]);
          ctx.lineTo(ox + seg[2], seg[3]);
          ctx.stroke();
        }
      }
      if (stage >= 6) {
        ctx.fillStyle = 'rgba(0, 0, 0, 0.85)';
        ctx.fillRect(ox + 7, 8, 2, 2);
        ctx.fillRect(ox + 10, 6, 1, 2);
        ctx.fillRect(ox + 5, 11, 2, 1);
        if (stage >= 8) {
          ctx.fillRect(ox + 13, 11, 2, 2);
          ctx.fillRect(ox + 3, 5, 2, 2);
          ctx.fillRect(ox + 11, 3, 1, 1);
        }
      }
    }

    const tex = new THREE.CanvasTexture(crackCanvas);
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    return tex;
  }

  // Generate a crisp 32x32 icon data URL for inventory / hotbar / creative HUD
  public getItemIconDataUrl(itemId: number): string {
    if (this.iconCache.has(itemId)) {
      return this.iconCache.get(itemId)!;
    }

    if (typeof document === 'undefined') {
      return '';
    }

    const c = document.createElement('canvas');
    c.width = 32;
    c.height = 32;
    const ctx = c.getContext('2d')!;
    ctx.imageSmoothingEnabled = false;

    const blockDef = BLOCK_DEFS[itemId];
    if (blockDef && itemId !== Block.AIR) {
      this.drawBlockIcon(ctx, itemId);
    } else {
      const grid = this.getOrBuildItemPixelGrid(itemId);
      const img = ctx.createImageData(32, 32);
      for (let py = 0; py < 16; py++) {
        for (let px = 0; px < 16; px++) {
          const si = (py * 16 + px) * 4;
          const r = grid[si];
          const g = grid[si + 1];
          const b = grid[si + 2];
          const a = grid[si + 3];
          for (let sy = 0; sy < 2; sy++) {
            for (let sx = 0; sx < 2; sx++) {
              const di = ((py * 2 + sy) * 32 + (px * 2 + sx)) * 4;
              img.data[di] = r;
              img.data[di + 1] = g;
              img.data[di + 2] = b;
              img.data[di + 3] = a;
            }
          }
        }
      }
      ctx.putImageData(img, 0, 0);
    }

    const dataUrl = c.toDataURL();
    this.iconCache.set(itemId, dataUrl);
    return dataUrl;
  }

  public getPixelIcon(itemId: number): string {
    return this.getItemIconDataUrl(itemId);
  }

  private drawTileToRect(ctx: CanvasRenderingContext2D, tileIndex: number, dx: number, dy: number, dw: number, dh: number) {
    const sx = (tileIndex % TextureAtlas.TILES_PER_ROW) * TextureAtlas.TILE_SIZE;
    const sy = Math.floor(tileIndex / TextureAtlas.TILES_PER_ROW) * TextureAtlas.TILE_SIZE;
    ctx.drawImage(this.canvas, sx, sy, TextureAtlas.TILE_SIZE, TextureAtlas.TILE_SIZE, dx, dy, dw, dh);
  }

  private drawBlockIcon(ctx: CanvasRenderingContext2D, blockId: number) {
    const def = BLOCK_DEFS[blockId];
    if (!def) {
      this.drawTileToRect(ctx, TextureIndex.STONE, 0, 0, 32, 32);
      return;
    }

    // Flat/cross/torch/lantern/door sprites render crisp front-on so silhouettes stay super readable
    const shape = def.renderShape ?? 'cube';
    if (
      shape === 'cross' ||
      shape === 'flat' ||
      shape === 'torch' ||
      shape === 'lantern' ||
      shape === 'door'
    ) {
      const idx = blockId === Block.END_PORTAL_FRAME_FILLED ? TextureIndex.END_PORTAL_FRAME_FILLED_TOP : def.textures[0];
      this.drawTileToRect(ctx, idx, 0, 0, 32, 32);
      return;
    }

    // Isometric 3D shaded block icon (top + left + right faces from actual atlas tiles!)
    const topIdx = def.textures[2];
    const leftIdx = def.textures[4]; // Front
    const rightIdx = def.textures[0]; // PX

    const T = TextureAtlas.TILE_SIZE;
    const sampleTile = (tileIdx: number) => {
      const sx = (tileIdx % TextureAtlas.TILES_PER_ROW) * T;
      const sy = Math.floor(tileIdx / TextureAtlas.TILES_PER_ROW) * T;
      return this.ctx.getImageData(sx, sy, T, T).data;
    };

    const topData = sampleTile(topIdx);
    const leftData = sampleTile(leftIdx);
    const rightData = sampleTile(rightIdx);

    const paintQuad = (
      data: Uint8ClampedArray,
      p0: [number, number],
      p1: [number, number],
      p2: [number, number],
      p3: [number, number],
      shade: number
    ) => {
      // Bilinearly sample and fill sub-pixels on 32x32 icon canvas
      const steps = 28;
      for (let iv = 0; iv <= steps; iv++) {
        const v = iv / steps;
        for (let iu = 0; iu <= steps; iu++) {
          const u = iu / steps;
          const x =
            (1 - u) * (1 - v) * p0[0] +
            u * (1 - v) * p1[0] +
            u * v * p2[0] +
            (1 - u) * v * p3[0];
          const y =
            (1 - u) * (1 - v) * p0[1] +
            u * (1 - v) * p1[1] +
            u * v * p2[1] +
            (1 - u) * v * p3[1];

          const tx = Math.min(T - 1, Math.floor(u * T));
          const ty = Math.min(T - 1, Math.floor(v * T));
          const si = (ty * T + tx) * 4;
          const a = data[si + 3];
          if (a < 32) continue;

          const r = clampByte(data[si] * shade);
          const g = clampByte(data[si + 1] * shade);
          const b = clampByte(data[si + 2] * shade);
          ctx.fillStyle = `rgba(${r},${g},${b},${(a / 255).toFixed(2)})`;
          ctx.fillRect(Math.round(x), Math.round(y), 1, 1);
        }
      }
    };

    if (shape === 'slab') {
      // Half-height lower isometric slab prism
      paintQuad(topData, [16, 9], [29, 15.5], [16, 22], [3, 15.5], 1.04);
      paintQuad(leftData, [3, 15.5], [16, 22], [16, 29.5], [3, 23], 0.85);
      paintQuad(rightData, [16, 22], [29, 15.5], [29, 23], [16, 29.5], 0.68);
      return;
    }

    // Isometric hexagon vertices inside 32x32:
    // Top diamond: (16, 2) -> (29, 8.5) -> (16, 15) -> (3, 8.5)
    paintQuad(topData, [16, 2], [29, 8.5], [16, 15], [3, 8.5], 1.04);
    // Left face: (3, 8.5) -> (16, 15) -> (16, 29.5) -> (3, 23)
    paintQuad(leftData, [3, 8.5], [16, 15], [16, 29.5], [3, 23], 0.85);
    // Right face: (16, 15) -> (29, 8.5) -> (29, 23) -> (16, 29.5)
    paintQuad(rightData, [16, 15], [29, 8.5], [29, 23], [16, 29.5], 0.68);
  }

  private getOrBuildItemPixelGrid(itemId: number): Uint8ClampedArray {
    const cached = this.itemGridCache.get(itemId);
    if (cached) return cached;

    const grid = new Uint8ClampedArray(16 * 16 * 4);
    const put = (px: number, py: number, col: string) => {
      if (px < 0 || px >= 16 || py < 0 || py >= 16) return;
      const [r, g, b, a] = parseColor(col);
      const idx = (py * 16 + px) * 4;
      grid[idx] = r;
      grid[idx + 1] = g;
      grid[idx + 2] = b;
      grid[idx + 3] = a;
    };
    const rect = (x: number, y: number, w: number, h: number, col: string) => {
      for (let dy = 0; dy < h; dy++) {
        for (let dx = 0; dx < w; dx++) {
          put(x + dx, y + dy, col);
        }
      }
    };

    const populateGrid = () => {
      if (itemId === ItemId.STICK) {
        for (let i = 3; i <= 12; i++) {
          put(i, 15 - i, '#4c321b');
          put(i + 1, 15 - i, '#7a5534');
        }
        return;
      }

      if (itemId === ItemId.COAL) {
        rect(5, 4, 6, 8, '#262629');
        rect(4, 6, 8, 5, '#19191c');
        rect(6, 5, 3, 2, '#42424a');
        return;
      }

      if (itemId === ItemId.IRON_INGOT || itemId === ItemId.GOLD_INGOT || itemId === ItemId.NETHERITE_INGOT) {
        const isGold = itemId === ItemId.GOLD_INGOT;
        const isNeth = itemId === ItemId.NETHERITE_INGOT;
        const main = isGold ? '#f7d83b' : isNeth ? '#473e44' : '#d8dce0';
        const hi = isGold ? '#fff899' : isNeth ? '#6a5d66' : '#ffffff';
        const sh = isGold ? '#b58a14' : isNeth ? '#292327' : '#858b94';
        rect(3, 5, 10, 6, main);
        rect(4, 4, 8, 1, hi);
        rect(4, 5, 8, 2, hi);
        rect(3, 10, 10, 1, sh);
        rect(12, 6, 1, 4, sh);
        return;
      }

      if (itemId === ItemId.DIAMOND || itemId === ItemId.EMERALD) {
        const isEm = itemId === ItemId.EMERALD;
        const main = isEm ? '#1de068' : '#4beaf3';
        const hi = isEm ? '#8affb6' : '#bdfcff';
        const sh = isEm ? '#0b8c3b' : '#169aa4';
        rect(5, 3, 6, 10, main);
        rect(4, 5, 8, 6, main);
        rect(6, 4, 3, 3, hi);
        rect(8, 9, 3, 3, sh);
        rect(5, 12, 6, 1, sh);
        return;
      }

      if (itemId === ItemId.APPLE) {
        rect(5, 4, 6, 8, '#cf1919');
        rect(4, 5, 8, 6, '#e02424');
        rect(5, 5, 2, 3, '#ff7373');
        rect(7, 2, 2, 2, '#4e8f23');
        rect(8, 3, 2, 1, '#6abf32');
        return;
      }

      if (itemId === ItemId.BREAD) {
        rect(2, 6, 12, 5, '#c9823c');
        rect(3, 5, 10, 1, '#e5a45c');
        rect(3, 10, 10, 1, '#8c511d');
        rect(5, 6, 1, 2, '#8c511d');
        rect(8, 6, 1, 2, '#8c511d');
        rect(11, 6, 1, 2, '#8c511d');
        return;
      }

      if (itemId === ItemId.RAW_BEEF || itemId === ItemId.COOKED_BEEF) {
        const isCooked = itemId === ItemId.COOKED_BEEF;
        rect(3, 5, 10, 7, isCooked ? '#68341b' : '#b82525');
        rect(4, 4, 8, 1, isCooked ? '#8a4a2a' : '#d64040');
        rect(5, 6, 4, 3, isCooked ? '#a66441' : '#f7cccc');
        rect(3, 11, 10, 1, isCooked ? '#3b1b0c' : '#731010');
        return;
      }

      if (itemId === ItemId.PORKCHOP) {
        rect(3, 5, 10, 7, '#f28ca8');
        rect(4, 4, 8, 1, '#f7b2c6');
        rect(9, 6, 3, 2, '#fff0f4');
        rect(3, 11, 10, 1, '#b53a60');
        return;
      }

      if (itemId === ItemId.FEATHER) {
        for (let i = 3; i <= 13; i++) {
          put(i, 15 - i, '#d8dce0');
          put(i - 1, 15 - i, '#ffffff');
          if (i >= 6) put(i + 1, 15 - i, '#b2b8c0');
        }
        return;
      }

      if (itemId === ItemId.RAW_CHICKEN) {
        rect(4, 5, 8, 6, '#f4b5c7');
        rect(5, 4, 6, 1, '#ffd4e0');
        rect(2, 9, 4, 2, '#e6e4de');
        return;
      }

      if (itemId === ItemId.LEATHER) {
        rect(4, 3, 8, 10, '#8d5333');
        rect(3, 4, 10, 7, '#754124');
        rect(5, 5, 6, 5, '#a86945');
        return;
      }

      if (itemId === ItemId.GUNPOWDER) {
        rect(4, 9, 8, 4, '#56595f');
        rect(5, 6, 6, 3, '#6d7078');
        rect(7, 4, 2, 2, '#868a93');
        rect(6, 10, 2, 2, '#34363a');
        return;
      }

      if (itemId === ItemId.ROTTEN_FLESH) {
        rect(3, 5, 10, 6, '#6e4e2d');
        rect(5, 6, 4, 4, '#5a7a34');
        rect(10, 8, 2, 2, '#415824');
        return;
      }

      if (itemId === ItemId.WOOL) {
        rect(3, 3, 10, 10, '#ededed');
        rect(4, 4, 8, 8, '#ffffff');
        rect(5, 11, 6, 1, '#c8c8c8');
        return;
      }

      if (itemId === ItemId.WHEAT) {
        for (let i = 3; i <= 12; i++) {
          put(i, 15 - i, '#c99c18');
          if (i >= 7) {
            put(i - 1, 15 - i, '#ffd72e');
            put(i, 14 - i, '#ffe666');
          }
        }
        return;
      }

      if (itemId === ItemId.BOW) {
        const wood = '#75502c';
        const woodHi = '#9c6f41';
        const str = '#e8ecf0';
        const pts: [number, number, string][] = [
          [4, 3, wood], [5, 2, woodHi], [6, 2, woodHi], [7, 3, wood],
          [9, 5, wood], [10, 6, woodHi], [11, 7, wood], [12, 9, wood],
          [12, 10, wood], [11, 11, wood], [10, 12, wood]
        ];
        for (const [x, y, c] of pts) put(x, y, c);
        for (let i = 0; i <= 7; i++) put(4 + i, 4 + i, str);
        return;
      }

      if (itemId === ItemId.ARROW) {
        for (let i = 4; i <= 11; i++) put(i, 15 - i, '#8b5a2b');
        put(11, 3, '#7b828f'); put(12, 3, '#363b45'); put(12, 4, '#7b828f');
        put(3, 12, '#f0f3f7'); put(4, 12, '#cfd6df'); put(3, 11, '#cfd6df');
        return;
      }

      if (itemId === ItemId.BONE) {
        for (let i = 5; i <= 10; i++) put(i, 15 - i, '#e6ebf0');
        rect(3, 10, 2, 2, '#f7f9fc');
        rect(4, 11, 2, 2, '#cfd6df');
        rect(10, 3, 2, 2, '#f7f9fc');
        rect(11, 4, 2, 2, '#cfd6df');
        return;
      }

      if (itemId === ItemId.SHEARS) {
        // Metallic crossed blades
        for (let i = 7; i <= 12; i++) {
          put(i, 14 - i, '#eef3f8');
          put(i + 1, 15 - i, '#aab3bf');
        }
        rect(6, 7, 3, 3, '#c8d0da');
        put(7, 8, '#5a616d');
        // Red-iron finger handles
        rect(3, 10, 3, 3, '#b82c2c');
        put(4, 11, '#262b33');
        rect(7, 11, 3, 3, '#b82c2c');
        put(8, 12, '#262b33');
        return;
      }

      if (itemId === ItemId.FLINT) {
        rect(5, 4, 6, 8, '#2b303a');
        rect(6, 5, 4, 5, '#4c5463');
        put(7, 4, '#7b8496');
        return;
      }

      if (itemId === ItemId.QUARTZ) {
        rect(6, 4, 4, 7, '#f7f4ea');
        rect(5, 6, 6, 3, '#e3dfd3');
        put(7, 4, '#ffffff');
        return;
      }

      if (itemId === ItemId.GLOWSTONE_DUST || itemId === ItemId.REDSTONE_DUST || itemId === ItemId.BLAZE_POWDER) {
        const isRed = itemId === ItemId.REDSTONE_DUST;
        const isBlaze = itemId === ItemId.BLAZE_POWDER;
        const c1 = isRed ? '#ff2a2a' : isBlaze ? '#ff9900' : '#ffe647';
        const c2 = isRed ? '#a80f0f' : isBlaze ? '#cf4306' : '#d49818';
        rect(4, 9, 8, 3, c2);
        rect(5, 7, 6, 3, c1);
        rect(7, 5, 2, 2, '#ffffff');
        return;
      }

      if (itemId === ItemId.BOOK) {
        rect(4, 3, 8, 10, '#8d4716');
        rect(4, 3, 2, 10, '#572a0b');
        rect(6, 11, 6, 2, '#f7efe0');
        rect(11, 4, 1, 8, '#f7efe0');
        put(7, 5, '#f2c938');
        put(8, 6, '#f2c938');
        return;
      }

      if (itemId === ItemId.GOLD_NUGGET) {
        rect(6, 6, 4, 4, '#f5cc27');
        put(7, 6, '#fff68f');
        put(9, 9, '#b58410');
        return;
      }

      if (itemId === ItemId.GHAST_TEAR) {
        rect(6, 5, 4, 5, '#cfeff4');
        rect(7, 3, 2, 2, '#ffffff');
        put(8, 9, '#7bd0de');
        return;
      }

      if (itemId === ItemId.BLAZE_ROD) {
        for (let i = 3; i <= 12; i++) {
          put(i, 15 - i, '#fff233');
          put(i + 1, 15 - i, '#f59c18');
        }
        return;
      }

      if (itemId === ItemId.NETHER_WART) {
        rect(6, 6, 4, 4, '#c7332a');
        rect(7, 5, 2, 2, '#eb4c42');
        rect(6, 10, 4, 2, '#5c2649');
        return;
      }

      if (
        itemId === ItemId.GLASS_BOTTLE ||
        itemId === ItemId.WATER_BOTTLE ||
        itemId === ItemId.AWKWARD_POTION ||
        itemId === ItemId.POTION_HEALING ||
        itemId === ItemId.POTION_SPEED ||
        itemId === ItemId.POTION_FIRE_RESISTANCE ||
        itemId === ItemId.POTION_NIGHT_VISION ||
        itemId === ItemId.POTION_STRENGTH
      ) {
        let liq = '';
        let hi = '';
        if (itemId === ItemId.WATER_BOTTLE) { liq = '#3b82f6'; hi = '#93c5fd'; }
        else if (itemId === ItemId.AWKWARD_POTION) { liq = '#4f5de8'; hi = '#93a2ff'; }
        else if (itemId === ItemId.POTION_HEALING) { liq = '#ff3838'; hi = '#ff8585'; }
        else if (itemId === ItemId.POTION_SPEED) { liq = '#1ecbe1'; hi = '#88efff'; }
        else if (itemId === ItemId.POTION_FIRE_RESISTANCE) { liq = '#ff9933'; hi = '#ffd17a'; }
        else if (itemId === ItemId.POTION_NIGHT_VISION) { liq = '#17c296'; hi = '#6ef2ce'; }
        else if (itemId === ItemId.POTION_STRENGTH) { liq = '#b82525'; hi = '#e85b5b'; }

        rect(7, 3, 2, 2, '#8b4513');
        rect(7, 5, 2, 1, '#dce3e8');
        rect(5, 7, 6, 5, '#b6c2c9');
        rect(6, 12, 4, 1, '#98a4ab');
        if (liq) {
          rect(6, 8, 4, 4, liq);
          rect(6, 8, 1, 3, hi);
        } else {
          rect(6, 7, 4, 5, '#e8f4fa');
          rect(6, 8, 1, 3, '#ffffff');
        }
        return;
      }

      if (itemId === ItemId.STRING) {
        rect(4, 10, 2, 2, '#cbd5e1');
        rect(6, 8, 2, 2, '#f8fafc');
        rect(8, 6, 2, 2, '#e2e8f0');
        rect(10, 4, 2, 2, '#f8fafc');
        put(5, 9, '#94a3b8'); put(7, 7, '#cbd5e1'); put(9, 5, '#cbd5e1');
        return;
      }

      if (itemId === ItemId.SPIDER_EYE) {
        rect(5, 4, 6, 8, '#7f1d1d');
        rect(4, 5, 8, 6, '#991b1b');
        rect(6, 6, 4, 4, '#dc2626');
        rect(7, 6, 2, 2, '#a3e635');
        put(6, 5, '#fca5a5');
        return;
      }

      if (itemId === ItemId.SUGAR) {
        rect(4, 10, 8, 2, '#cbd5e1');
        rect(5, 8, 6, 2, '#e2e8f0');
        rect(6, 6, 4, 2, '#f8fafc');
        rect(7, 5, 2, 1, '#ffffff');
        put(6, 10, '#ffffff'); put(9, 9, '#ffffff');
        return;
      }

      if (itemId === ItemId.DRAGON_EGG) {
        rect(5, 4, 6, 9, '#09090b');
        rect(4, 6, 8, 6, '#18181b');
        rect(6, 3, 4, 1, '#27272a');
        rect(6, 13, 4, 1, '#09090b');
        put(6, 5, '#c026d3'); put(9, 7, '#a21caf');
        put(5, 9, '#e879f9'); put(8, 10, '#c026d3');
        put(7, 6, '#581c87'); put(6, 11, '#701a75');
        return;
      }

      if (itemId === ItemId.RAW_FISH || itemId === ItemId.COOKED_FISH) {
        const isCooked = itemId === ItemId.COOKED_FISH;
        const body = isCooked ? '#c4823f' : '#6c929c';
        const belly = isCooked ? '#8a5021' : '#a3bac0';
        put(3, 6, belly); put(3, 9, belly); put(4, 7, belly); put(4, 8, belly);
        rect(5, 6, 7, 2, body);
        rect(5, 8, 7, 2, belly);
        put(7, 5, belly); put(8, 5, belly);
        put(10, 7, isCooked ? '#4f2809' : '#ffffff');
        put(11, 7, isCooked ? '#4f2809' : '#111111');
        return;
      }

      if (itemId === ItemId.LAPIS_LAZULI) {
        rect(5, 4, 6, 8, '#1e3799');
        rect(6, 5, 4, 5, '#4a69bd');
        put(7, 6, '#f6b93b');
        return;
      }

      if (
        itemId === ItemId.BUCKET ||
        itemId === ItemId.WATER_BUCKET ||
        itemId === ItemId.LAVA_BUCKET ||
        itemId === ItemId.MILK_BUCKET
      ) {
        rect(5, 3, 6, 1, '#6d7785');
        put(4, 4, '#6d7785'); put(11, 4, '#6d7785');
        rect(4, 5, 1, 6, '#ced4da');
        rect(11, 5, 1, 6, '#848c96');
        rect(5, 11, 6, 2, '#848c96');
        const fillCol =
          itemId === ItemId.WATER_BUCKET
            ? '#3395eb'
            : itemId === ItemId.LAVA_BUCKET
              ? '#eb6d15'
              : itemId === ItemId.MILK_BUCKET
                ? '#ffffff'
                : '#2d3742';
        rect(5, 6, 6, 5, fillCol);
        if (itemId === ItemId.LAVA_BUCKET) rect(6, 7, 2, 2, '#ffd026');
        if (itemId === ItemId.WATER_BUCKET) rect(6, 7, 2, 1, '#9cd4ff');
        return;
      }

      if (itemId === ItemId.WHEAT_SEEDS) {
        put(5, 9, '#b5924c'); put(6, 8, '#876830');
        put(8, 10, '#c9a65b'); put(9, 8, '#7a5d29');
        put(10, 6, '#d9b566'); put(7, 11, '#9c7c3b');
        return;
      }

      if (itemId === ItemId.BOAT) {
        rect(3, 8, 10, 4, '#9b7440');
        rect(4, 12, 8, 1, '#664722');
        rect(4, 7, 8, 2, '#5c3f1d');
        rect(5, 8, 6, 2, '#c29960');
        return;
      }

      if (itemId === ItemId.MINECART) {
        rect(3, 6, 10, 5, '#7c828c');
        rect(4, 7, 8, 3, '#3c4047');
        rect(3, 11, 10, 1, '#4c5159');
        rect(4, 12, 2, 2, '#222428');
        rect(10, 12, 2, 2, '#222428');
        return;
      }

      if (itemId === ItemId.ENDER_PEARL || itemId === ItemId.EYE_OF_ENDER) {
        const isEye = itemId === ItemId.EYE_OF_ENDER;
        for (let py = 3; py <= 12; py++) {
          for (let px = 3; px <= 12; px++) {
            const d2 = (px - 7.5) ** 2 + (py - 7.5) ** 2;
            if (d2 <= 21) {
              put(px, py, d2 > 14 ? '#0a3a35' : '#18756a');
            }
          }
        }
        if (isEye) {
          rect(6, 6, 4, 4, '#55efc4');
          rect(7, 6, 2, 4, '#081012');
          put(6, 5, '#fdcb6e');
          put(9, 5, '#fdcb6e');
        } else {
          put(6, 5, '#68f2cb');
          put(7, 5, '#34c9a4');
          put(6, 6, '#34c9a4');
        }
        return;
      }

      // Armor sets: Leather, Golden, Iron, Diamond, Netherite
      const armorColor = (): [string, string] | null => {
        if (itemId >= ItemId.LEATHER_HELMET && itemId <= ItemId.LEATHER_BOOTS) return ['#9a5b38', '#63371e'];
        if (itemId >= ItemId.GOLDEN_HELMET && itemId <= ItemId.GOLDEN_BOOTS) return ['#f5cf36', '#b88a12'];
        if (itemId >= ItemId.IRON_HELMET && itemId <= ItemId.IRON_BOOTS) return ['#dfe3e8', '#8c949e'];
        if (itemId >= ItemId.DIAMOND_HELMET && itemId <= ItemId.DIAMOND_BOOTS) return ['#43e8ed', '#139ba1'];
        if (itemId >= ItemId.NETHERITE_HELMET && itemId <= ItemId.NETHERITE_BOOTS) return ['#52484f', '#2b252a'];
        return null;
      };

      const aCol = armorColor();
      if (aCol) {
        const [col, dark] = aCol;
        const def = ITEM_DEFS[itemId];
        if (def?.armorSlot === 'helmet') {
          rect(4, 3, 8, 4, col);
          rect(4, 7, 2, 3, col);
          rect(10, 7, 2, 3, dark);
          rect(7, 7, 2, 1, dark);
        } else if (def?.armorSlot === 'chestplate') {
          rect(4, 4, 8, 9, col);
          rect(2, 4, 2, 5, col);
          rect(12, 4, 2, 5, dark);
          rect(7, 4, 2, 2, '#1a1c20');
        } else if (def?.armorSlot === 'leggings') {
          rect(4, 3, 8, 3, col);
          rect(4, 6, 3, 7, col);
          rect(9, 6, 3, 7, dark);
        } else if (def?.armorSlot === 'boots') {
          rect(3, 7, 3, 5, col);
          rect(2, 11, 4, 2, dark);
          rect(10, 7, 3, 5, col);
          rect(9, 11, 4, 2, dark);
        }
        return;
      }

      // Tools (Pickaxe, Sword, Axe, Shovel, Hoe)
      const def = ITEM_DEFS[itemId];
      if (def?.toolType) {
        const tierCols: Record<number, [string, string, string]> = {
          1: ['#9e7c47', '#c29b5e', '#694d25'],
          2: ['#85878c', '#afb2b8', '#525459'],
          3: ['#dee2e6', '#ffffff', '#8c929c'],
          4: ['#45e9ef', '#a8fbff', '#169ba1']
        };
        const [mat, hi, sh] = tierCols[def.toolTier || 1] || tierCols[1];

        if (def.toolType === 'sword') {
          for (let i = 2; i <= 4; i++) put(i, 15 - i, '#5c4028');
          put(4, 10, '#3e2b18'); put(5, 11, '#3e2b18'); put(3, 9, '#3e2b18');
          for (let i = 5; i <= 13; i++) {
            put(i, 15 - i, mat);
            put(i + 1, 15 - i, hi);
          }
          put(13, 2, hi);
          return;
        }

        // Stick handle for pick/axe/shovel/hoe
        for (let i = 2; i <= 10; i++) {
          put(i, 15 - i, '#5c4028');
        }

        if (def.toolType === 'pickaxe') {
          rect(7, 3, 5, 2, mat);
          put(6, 4, sh); put(12, 4, mat); put(13, 5, mat); put(13, 6, sh);
          put(8, 3, hi); put(9, 3, hi); put(10, 3, hi);
        } else if (def.toolType === 'axe') {
          rect(9, 3, 4, 4, mat);
          put(8, 4, hi); put(12, 7, sh); put(9, 7, sh);
        } else if (def.toolType === 'shovel') {
          rect(10, 3, 3, 3, mat);
          put(11, 2, hi); put(12, 3, hi); put(10, 6, sh);
        } else if (def.toolType === 'hoe') {
          rect(8, 3, 5, 2, mat);
          put(12, 5, sh);
          put(9, 3, hi);
        }
        return;
      }

      // Fallback gem icon for any unexpected id
      rect(5, 5, 6, 6, '#9ca3af');
    };

    populateGrid();
    this.itemGridCache.set(itemId, grid);
    return grid;
  }

  /**
   * Extrude a 2D item pixel grid into a crisp, centered 3D voxel BufferGeometry
   * with vertex colors for held items and dropped ItemEntities.
   * Returns null for block items (which use textured voxel cubes) or in headless Node without document.
   */
  public buildExtrudedItemGeometry(itemId: number): THREE.BufferGeometry | null {
    if (BLOCK_DEFS[itemId] && itemId !== Block.AIR) {
      return null;
    }

    const grid = this.getOrBuildItemPixelGrid(itemId);
    const positions: number[] = [];
    const normals: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];

    const size = 16;
    const pixelSize = 1.0 / size;
    const depth = pixelSize * 1.1;
    const halfDepth = depth * 0.5;
    let vOffset = 0;

    const isOpaque = (px: number, py: number): boolean => {
      if (px < 0 || px >= size || py < 0 || py >= size) return false;
      return grid[(py * size + px) * 4 + 3] > 20;
    };

    const pushFace = (
      corners: [number, number, number][],
      norm: [number, number, number],
      r: number,
      g: number,
      b: number,
      shade: number
    ) => {
      for (const c of corners) {
        positions.push(c[0], c[1], c[2]);
        normals.push(norm[0], norm[1], norm[2]);
        colors.push(r * shade, g * shade, b * shade);
      }
      indices.push(
        vOffset, vOffset + 1, vOffset + 2,
        vOffset, vOffset + 2, vOffset + 3
      );
      vOffset += 4;
    };

    const tmpCol = new THREE.Color();

    for (let py = 0; py < size; py++) {
      for (let px = 0; px < size; px++) {
        const si = (py * size + px) * 4;
        if (grid[si + 3] <= 20) continue;

        tmpCol.setRGB(grid[si] / 255, grid[si + 1] / 255, grid[si + 2] / 255, THREE.SRGBColorSpace);
        const r = tmpCol.r;
        const g = tmpCol.g;
        const b = tmpCol.b;

        const x0 = (px - size * 0.5) * pixelSize;
        const x1 = x0 + pixelSize;
        const y1 = (size * 0.5 - py) * pixelSize;
        const y0 = y1 - pixelSize;
        const z0 = -halfDepth;
        const z1 = halfDepth;

        // Front (+Z) & Back (-Z)
        pushFace(
          [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]],
          [0, 0, 1],
          r, g, b, 1.0
        );
        pushFace(
          [[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]],
          [0, 0, -1],
          r, g, b, 0.92
        );

        // Exposed perimeter side faces only (no internal z-fighting or waste)
        if (!isOpaque(px - 1, py)) {
          pushFace(
            [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]],
            [-1, 0, 0],
            r, g, b, 0.78
          );
        }
        if (!isOpaque(px + 1, py)) {
          pushFace(
            [[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]],
            [1, 0, 0],
            r, g, b, 0.78
          );
        }
        if (!isOpaque(px, py - 1)) {
          pushFace(
            [[x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]],
            [0, 1, 0],
            r, g, b, 0.95
          );
        }
        if (!isOpaque(px, py + 1)) {
          pushFace(
            [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]],
            [0, -1, 0],
            r, g, b, 0.68
          );
        }
      }
    }

    if (positions.length === 0) return null;

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setIndex(indices);
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    return geo;
  }
}
