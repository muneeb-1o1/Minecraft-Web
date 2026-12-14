import * as THREE from 'three';
import {
  ATLAS_SIZE,
  TILE_SIZE,
  clamp01,
  clampByte,
  createTilePainterContext
} from './TextureUtils';
import { paintNaturalBlockTextures } from './BlockTexturePainters';
import { paintCraftedBlockTextures } from './CraftedTexturePainters';
import {
  ItemSpriteHost,
  buildExtrudedItemGeometry as buildExtrudedItemVoxelGeometry,
  getItemIconDataUrl as buildItemIconDataUrl
} from './ItemSpriteGenerator';

export class TextureAtlas {
  public static readonly ATLAS_SIZE = ATLAS_SIZE;
  public static readonly TILE_SIZE = TILE_SIZE;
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

    const canMeasurePerf =
      typeof document !== 'undefined' &&
      typeof performance !== 'undefined' &&
      typeof performance.mark === 'function' &&
      typeof performance.measure === 'function';
    const markPerf = (name: string) => {
      if (!canMeasurePerf) return;
      try {
        performance.mark(name);
      } catch {
        // Ignore Performance API errors
      }
    };
    const measurePerf = (name: string, startMark: string, endMark: string) => {
      if (!canMeasurePerf) return;
      try {
        performance.measure(name, startMark, endMark);
      } catch {
        // Ignore Performance API errors
      }
    };

    markPerf('mc:texture-atlas:start');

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

    markPerf('mc:texture-atlas:albedo:start');
    this.generateAllTextures();
    markPerf('mc:texture-atlas:albedo:end');
    measurePerf('mc:texture-atlas:albedo', 'mc:texture-atlas:albedo:start', 'mc:texture-atlas:albedo:end');

    markPerf('mc:texture-atlas:pbr:start');
    this.buildNormalRoughnessEmissiveMaps();
    markPerf('mc:texture-atlas:pbr:end');
    measurePerf('mc:texture-atlas:pbr', 'mc:texture-atlas:pbr:start', 'mc:texture-atlas:pbr:end');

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

    markPerf('mc:texture-atlas:end');
    measurePerf('mc:texture-atlas', 'mc:texture-atlas:start', 'mc:texture-atlas:end');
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
    const painter = createTilePainterContext({
      drawTile: (index, drawFn) => this.drawTile(index, drawFn),
      setTileHeight: (tileIndex, px, py, h) => this.setTileHeight(tileIndex, px, py, h),
      setTileRoughness: (tileIndex, px, py, r) => this.setTileRoughness(tileIndex, px, py, r),
      fillTileRoughness: (tileIndex, r) => this.fillTileRoughness(tileIndex, r),
      setTileMetalness: (tileIndex, px, py, m) => this.setTileMetalness(tileIndex, px, py, m),
      fillTileMetalness: (tileIndex, m) => this.fillTileMetalness(tileIndex, m),
      setTileEmissive: (tileIndex, px, py, r, g, b, a) => this.setTileEmissive(tileIndex, px, py, r, g, b, a),
      fillTileEmissiveFromAlbedo: (tileIndex, intensity) => this.fillTileEmissiveFromAlbedo(tileIndex, intensity)
    });
    paintNaturalBlockTextures(painter);
    paintCraftedBlockTextures(painter);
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

  private getSpriteHost(): ItemSpriteHost {
    return {
      canvas: this.canvas,
      ctx: this.ctx,
      iconCache: this.iconCache,
      itemGridCache: this.itemGridCache
    };
  }

  // Generate a crisp 32x32 icon data URL for inventory / hotbar / creative HUD
  public getItemIconDataUrl(itemId: number): string {
    return buildItemIconDataUrl(this.getSpriteHost(), itemId);
  }

  public getPixelIcon(itemId: number): string {
    return this.getItemIconDataUrl(itemId);
  }

  /**
   * Extrude a 2D item pixel grid into a crisp, centered 3D voxel BufferGeometry
   * with vertex colors for held items and dropped ItemEntities.
   * Returns null for block items (which use textured voxel cubes) or in headless Node without document.
   */
  public buildExtrudedItemGeometry(itemId: number): THREE.BufferGeometry | null {
    return buildExtrudedItemVoxelGeometry(this.itemGridCache, itemId);
  }
}
