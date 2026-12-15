import { hash2D } from '../world/Noise';

export type RGBA = [number, number, number, number];

export const ATLAS_SIZE = 512;
export const TILE_SIZE = 32;
export const TILES_PER_ROW = ATLAS_SIZE / TILE_SIZE; // 16

export function clampByte(n: number): number {
  return n < 0 ? 0 : n > 255 ? 255 : Math.round(n);
}

export function clamp01(n: number): number {
  return n < 0 ? 0 : n > 1 ? 1 : n;
}

function hexDigit(ch: number): number {
  if (ch >= 48 && ch <= 57) return ch - 48;
  if (ch >= 97 && ch <= 102) return ch - 87;
  if (ch >= 65 && ch <= 70) return ch - 55;
  return 0;
}

export function hexToRgb(hex: string): [number, number, number] {
  const off = hex.charCodeAt(0) === 35 ? 1 : 0;
  const len = hex.length - off;
  if (len >= 6) {
    return [
      (hexDigit(hex.charCodeAt(off)) << 4) | hexDigit(hex.charCodeAt(off + 1)),
      (hexDigit(hex.charCodeAt(off + 2)) << 4) | hexDigit(hex.charCodeAt(off + 3)),
      (hexDigit(hex.charCodeAt(off + 4)) << 4) | hexDigit(hex.charCodeAt(off + 5))
    ];
  }
  if (len === 3 || len === 4) {
    const r = hexDigit(hex.charCodeAt(off));
    const g = hexDigit(hex.charCodeAt(off + 1));
    const b = hexDigit(hex.charCodeAt(off + 2));
    return [(r << 4) | r, (g << 4) | g, (b << 4) | b];
  }
  const clean = off ? hex.slice(1) : hex;
  const num = parseInt(clean, 16) | 0;
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function parseIntArg(str: string, start: number, len: number): [number, number] {
  let i = start;
  while (i < len && (str.charCodeAt(i) === 32 || str.charCodeAt(i) === 9)) i++;
  let val = 0;
  let hasDigit = false;
  while (i < len) {
    const c = str.charCodeAt(i);
    if (c >= 48 && c <= 57) {
      val = val * 10 + (c - 48);
      hasDigit = true;
      i++;
    } else if (c === 46) {
      // Skip fractional decimal digits for integer channels
      i++;
      while (i < len && str.charCodeAt(i) >= 48 && str.charCodeAt(i) <= 57) i++;
      break;
    } else {
      break;
    }
  }
  while (i < len && str.charCodeAt(i) !== 44 && str.charCodeAt(i) !== 41) i++;
  return [hasDigit ? val : 0, i + 1];
}

export function parseColor(col: string): RGBA {
  if (col.charCodeAt(0) === 35) {
    const [r, g, b] = hexToRgb(col);
    return [r, g, b, 255];
  }
  const len = col.length;
  if (len >= 10 && (col.charCodeAt(0) === 114 || col.charCodeAt(0) === 82)) {
    const paren = col.indexOf('(');
    if (paren >= 3) {
      const [r, p1] = parseIntArg(col, paren + 1, len);
      const [g, p2] = parseIntArg(col, p1, len);
      const [b, p3] = parseIntArg(col, p2, len);
      let a = 255;
      if (col.charCodeAt(3) === 97 || col.charCodeAt(3) === 65) {
        const comma = col.indexOf(',', p2);
        if (comma >= 0) {
          const close = col.indexOf(')', comma);
          const end = close >= 0 ? close : len;
          const rawA = parseFloat(col.slice(comma + 1, end));
          if (!Number.isNaN(rawA)) a = clampByte(rawA * 255);
        }
      }
      return [r < 0 ? 0 : r > 255 ? 255 : r, g < 0 ? 0 : g > 255 ? 255 : g, b < 0 ? 0 : b > 255 ? 255 : b, a];
    }
  }
  return [0, 0, 0, 255];
}

export function lerpColor(a: string, b: string, t: number): string {
  const [ar, ag, ab] = hexToRgb(a);
  const [br, bg, bb] = hexToRgb(b);
  const r = clampByte(ar + (br - ar) * t);
  const g = clampByte(ag + (bg - ag) * t);
  const bl = clampByte(ab + (bb - ab) * t);
  return `rgb(${r},${g},${bl})`;
}

const IS_LITTLE_ENDIAN =
  new Uint8Array(new Uint32Array([0x04030201]).buffer)[0] === 0x01;

const packedColorCache = new Map<string, number>();

export function packRgba32(r: number, g: number, b: number, a: number = 255): number {
  const rb = r & 255;
  const gb = g & 255;
  const bb = b & 255;
  const ab = a & 255;
  if (IS_LITTLE_ENDIAN) {
    return ((ab << 24) | (bb << 16) | (gb << 8) | rb) >>> 0;
  }
  return ((rb << 24) | (gb << 16) | (bb << 8) | ab) >>> 0;
}

export function packColor32(color: string): number {
  const cached = packedColorCache.get(color);
  if (cached !== undefined) return cached;
  const [r, g, b, a] = parseColor(color);
  const packed = packRgba32(r, g, b, a);
  if (packedColorCache.size < 1024 && color.charCodeAt(0) === 35) {
    packedColorCache.set(color, packed);
  }
  return packed;
}

export function shadeHex(hex: string, factor: number): string {
  const [r, g, b] = hexToRgb(hex);
  return `rgb(${clampByte(r * factor)},${clampByte(g * factor)},${clampByte(b * factor)})`;
}

interface TilePixelBuffer {
  img: ImageData;
  u32: Uint32Array;
}

const tileBufferCache = new WeakMap<object, TilePixelBuffer>();

function getTilePixelBuffer(ctx: CanvasRenderingContext2D): TilePixelBuffer | null {
  if (typeof ctx !== 'object' || ctx === null) return null;
  const cached = tileBufferCache.get(ctx);
  if (cached) return cached;
  if (
    typeof ctx.createImageData !== 'function' ||
    typeof ctx.putImageData !== 'function'
  ) {
    return null;
  }
  const img = ctx.createImageData(TILE_SIZE, TILE_SIZE);
  if (
    !img ||
    !img.data ||
    img.data.byteLength !== TILE_SIZE * TILE_SIZE * 4
  ) {
    return null;
  }
  const buf: TilePixelBuffer = {
    img,
    u32: new Uint32Array(img.data.buffer, img.data.byteOffset, TILE_SIZE * TILE_SIZE)
  };
  tileBufferCache.set(ctx, buf);
  return buf;
}

export interface NoiseStop {
  threshold: number;
  color: string;
  heightOffset?: number;
}

export interface AtlasPaintTarget {
  drawTile(
    index: number,
    drawFn: (ctx: CanvasRenderingContext2D, x: number, y: number, tileIndex: number) => void
  ): void;
  setTileHeight(tileIndex: number, px: number, py: number, h: number): void;
  setTileRoughness(tileIndex: number, px: number, py: number, r: number): void;
  fillTileRoughness(tileIndex: number, r: number): void;
  setTileMetalness(tileIndex: number, px: number, py: number, m: number): void;
  fillTileMetalness(tileIndex: number, m: number): void;
  setTileEmissive(
    tileIndex: number,
    px: number,
    py: number,
    r: number,
    g: number,
    b: number,
    a?: number
  ): void;
  fillTileEmissiveFromAlbedo(tileIndex: number, intensity?: number): void;
}

export interface TilePainterContext extends AtlasPaintTarget {
  readonly T: number;
  rnd(px: number, py: number, seed: number): number;
  drawNoiseTile(
    tileIndex: number,
    baseHex: string,
    palette: NoiseStop[],
    seed: number,
    roughness: number
  ): void;
  paintDirt(ctx: CanvasRenderingContext2D, x: number, y: number, tileIndex: number): void;
  paintStone(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    tileIndex: number,
    seedOffset?: number,
    darker?: boolean
  ): void;
  paintPlanks(
    tileIndex: number,
    base: string,
    grainDark: string,
    grainLight: string,
    seam: string,
    highlight: string,
    seed: number
  ): void;
  paintLogSide(
    tileIndex: number,
    base: string,
    barkDark: string,
    barkDeep: string,
    barkLight: string,
    seed: number
  ): void;
  paintLogTop(
    tileIndex: number,
    barkCol: string,
    outerWood: string,
    innerRing: string,
    heartwood: string
  ): void;
  paintLeaves(
    tileIndex: number,
    colors: [string, string, string, string],
    seed: number,
    accentPetal?: string
  ): void;
  paintOre(
    tileIndex: number,
    oreBright: string,
    oreMid: string,
    oreDark: string,
    seed: number,
    rough?: number,
    emissiveRGB?: [number, number, number],
    metalness?: number
  ): void;
}

export function createTilePainterContext(target: AtlasPaintTarget): TilePainterContext {
  const T = TILE_SIZE;
  const rnd = (px: number, py: number, seed: number) => hash2D(px, py, seed);

  const drawTile: AtlasPaintTarget['drawTile'] = (index, drawFn) => target.drawTile(index, drawFn);
  const setTileHeight: AtlasPaintTarget['setTileHeight'] = (tileIndex, px, py, h) =>
    target.setTileHeight(tileIndex, px, py, h);
  const setTileRoughness: AtlasPaintTarget['setTileRoughness'] = (tileIndex, px, py, r) =>
    target.setTileRoughness(tileIndex, px, py, r);
  const fillTileRoughness: AtlasPaintTarget['fillTileRoughness'] = (tileIndex, r) =>
    target.fillTileRoughness(tileIndex, r);
  const setTileMetalness: AtlasPaintTarget['setTileMetalness'] = (tileIndex, px, py, m) =>
    target.setTileMetalness(tileIndex, px, py, m);
  const fillTileMetalness: AtlasPaintTarget['fillTileMetalness'] = (tileIndex, m) =>
    target.fillTileMetalness(tileIndex, m);
  const setTileEmissive: AtlasPaintTarget['setTileEmissive'] = (tileIndex, px, py, r, g, b, a = 255) =>
    target.setTileEmissive(tileIndex, px, py, r, g, b, a);
  const fillTileEmissiveFromAlbedo: AtlasPaintTarget['fillTileEmissiveFromAlbedo'] = (tileIndex, intensity = 1.0) =>
    target.fillTileEmissiveFromAlbedo(tileIndex, intensity);

  const drawNoiseTile = (
    tileIndex: number,
    baseHex: string,
    palette: NoiseStop[],
    seed: number,
    roughness: number
  ) => {
    const packedStops = palette.map((stop) => ({
      threshold: stop.threshold,
      packed: packColor32(stop.color),
      color: stop.color,
      heightOffset: stop.heightOffset
    }));
    const basePacked = packColor32(baseHex);

    drawTile(tileIndex, (ctx, x, y) => {
      fillTileRoughness(tileIndex, roughness);
      const buf = getTilePixelBuffer(ctx);
      if (buf) {
        const u32 = buf.u32;
        for (let py = 0; py < T; py++) {
          const row = py * T;
          const my = py >> 1;
          for (let px = 0; px < T; px++) {
            const macro = rnd(px >> 1, my, seed + 17);
            const micro = rnd(px, py, seed);
            const r = macro * 0.42 + micro * 0.58;
            let h = 0.5 + (r - 0.5) * 0.25;
            let pxCol = basePacked;
            for (let i = 0; i < packedStops.length; i++) {
              const stop = packedStops[i];
              if (r >= stop.threshold) {
                pxCol = stop.packed;
                if (stop.heightOffset !== undefined) {
                  h += stop.heightOffset;
                }
                break;
              }
            }
            u32[row + px] = pxCol;
            setTileHeight(tileIndex, px, py, h);
            setTileRoughness(tileIndex, px, py, roughness + (r - 0.5) * 0.06);
          }
        }
        ctx.putImageData(buf.img, x, y);
        return;
      }

      ctx.fillStyle = baseHex;
      ctx.fillRect(x, y, T, T);
      for (let py = 0; py < T; py++) {
        for (let px = 0; px < T; px++) {
          const macro = rnd(px >> 1, py >> 1, seed + 17);
          const micro = rnd(px, py, seed);
          const r = macro * 0.42 + micro * 0.58;
          let h = 0.5 + (r - 0.5) * 0.25;
          for (const stop of packedStops) {
            if (r >= stop.threshold) {
              ctx.fillStyle = stop.color;
              ctx.fillRect(x + px, y + py, 1, 1);
              if (stop.heightOffset !== undefined) {
                h += stop.heightOffset;
              }
              break;
            }
          }
          setTileHeight(tileIndex, px, py, h);
          setTileRoughness(tileIndex, px, py, roughness + (r - 0.5) * 0.06);
        }
      }
    });
  };

  // Helper: draw dirt directly into pixel buffer or fallback canvas at (x, y)
  const fillDirtPixels = (u32: Uint32Array | null, ctx: CanvasRenderingContext2D, x: number, y: number, tileIndex: number) => {
    const pBase = packColor32('#7e593c');
    const pDark2 = packColor32('#4f3521');
    const pDark1 = packColor32('#67462d');
    const pLight1 = packColor32('#996f4d');
    const pLight2 = packColor32('#b0825a');
    const pPebble = packColor32('#7b7874');

    if (!u32) {
      ctx.fillStyle = '#7e593c';
      ctx.fillRect(x, y, T, T);
    }

    for (let py = 0; py < T; py++) {
      const row = py * T;
      const my = py >> 1;
      for (let px = 0; px < T; px++) {
        const macro = rnd(px >> 1, my, 1011);
        const micro = rnd(px, py, 101);
        const r = macro * 0.4 + micro * 0.6;
        let col = '#7e593c';
        let packed = pBase;
        let h = 0.5;
        if (r > 0.84) {
          col = '#4f3521';
          packed = pDark2;
          h = 0.36;
        } else if (r > 0.66) {
          col = '#67462d';
          packed = pDark1;
          h = 0.44;
        } else if (r < 0.14) {
          col = '#996f4d';
          packed = pLight1;
          h = 0.58;
        } else if (r < 0.04) {
          col = '#b0825a';
          packed = pLight2;
          h = 0.64;
        } else if (rnd(px, py, 9911) > 0.96) {
          col = '#7b7874';
          packed = pPebble;
          h = 0.68;
        }
        if (u32) {
          u32[row + px] = packed;
        } else {
          ctx.fillStyle = col;
          ctx.fillRect(x + px, y + py, 1, 1);
        }
        setTileHeight(tileIndex, px, py, h);
        setTileRoughness(tileIndex, px, py, 0.93 + (micro - 0.5) * 0.05);
      }
    }
  };

  const paintDirt = (ctx: CanvasRenderingContext2D, x: number, y: number, tileIndex: number) => {
    const buf = getTilePixelBuffer(ctx);
    fillDirtPixels(buf ? buf.u32 : null, ctx, x, y, tileIndex);
    if (buf) ctx.putImageData(buf.img, x, y);
  };

  // Helper: draw stratified stone directly at (x, y)
  const fillStonePixels = (
    u32: Uint32Array | null,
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
    const pBase = packColor32(base);
    const pDark1 = packColor32(dark1);
    const pDark2 = packColor32(dark2);
    const pLight1 = packColor32(light1);
    const pLight2 = packColor32(light2);

    if (!u32) {
      ctx.fillStyle = base;
      ctx.fillRect(x, y, T, T);
    }

    for (let py = 0; py < T; py++) {
      const row = py * T;
      const strata = Math.sin((py / T) * Math.PI * 4 + seedOffset * 0.3) * 0.09;
      const bedSeam = (py & 7) === 3 ? -0.05 : 0;
      for (let px = 0; px < T; px++) {
        const streak = rnd(px >> 2, py, 303 + seedOffset) * 0.44;
        const micro = rnd(px, py, 607 + seedOffset) * 0.56;
        const v = streak + micro + strata + bedSeam;
        let col = base;
        let packed = pBase;
        let h = 0.52;
        let rough = darker ? 0.77 : 0.81;
        if (v > 0.89) {
          col = dark1;
          packed = pDark1;
          h = 0.32;
          rough = 0.89;
        } else if (v > 0.7) {
          col = dark2;
          packed = pDark2;
          h = 0.43;
          rough = 0.85;
        } else if (v < 0.16) {
          col = light2;
          packed = pLight2;
          h = 0.69;
          rough = 0.72;
        } else if (v < 0.33) {
          col = light1;
          packed = pLight1;
          h = 0.6;
          rough = 0.76;
        }
        if (u32) {
          u32[row + px] = packed;
        } else {
          ctx.fillStyle = col;
          ctx.fillRect(x + px, y + py, 1, 1);
        }
        setTileHeight(tileIndex, px, py, h);
        setTileRoughness(tileIndex, px, py, rough + (micro - 0.5) * 0.06);
      }
    }
  };

  const paintStone = (
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    tileIndex: number,
    seedOffset: number = 0,
    darker: boolean = false
  ) => {
    const buf = getTilePixelBuffer(ctx);
    fillStonePixels(buf ? buf.u32 : null, ctx, x, y, tileIndex, seedOffset, darker);
    if (buf) ctx.putImageData(buf.img, x, y);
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
    const pBase = packColor32(base);
    const pDark = packColor32(grainDark);
    const pLight = packColor32(grainLight);
    const pSeam = packColor32(seam);
    const pHi = packColor32(highlight);

    drawTile(tileIndex, (ctx, x, y) => {
      const buf = getTilePixelBuffer(ctx);
      const u32 = buf ? buf.u32 : null;
      if (!u32) {
        ctx.fillStyle = base;
        ctx.fillRect(x, y, T, T);
      }
      for (let py = 0; py < T; py++) {
        const row = py * T;
        const plankRow = py >> 3;
        const inPlankY = py & 7;
        const boardShift = rnd(plankRow, 0, seed + 17);
        for (let px = 0; px < T; px++) {
          const wave = rnd(px >> 2, py, seed + plankRow * 31);
          const fine = rnd(px, py, seed + 500);
          let col = base;
          let packed = pBase;
          let h = 0.55;
          let rough = 0.74 + (boardShift - 0.5) * 0.06;

          if (inPlankY === 7) {
            col = seam;
            packed = pSeam;
            h = 0.22;
            rough = 0.92;
          } else if (inPlankY === 0) {
            col = highlight;
            packed = pHi;
            h = 0.72;
            rough = 0.68;
          } else if (wave > 0.73 || fine > 0.85) {
            col = grainDark;
            packed = pDark;
            h = 0.45;
            rough = 0.8;
          } else if (wave < 0.24 || (boardShift > 0.62 && wave < 0.36)) {
            col = grainLight;
            packed = pLight;
            h = 0.62;
            rough = 0.7;
          }

          if (u32) {
            u32[row + px] = packed;
          } else {
            ctx.fillStyle = col;
            ctx.fillRect(x + px, y + py, 1, 1);
          }
          setTileHeight(tileIndex, px, py, h);
          setTileRoughness(tileIndex, px, py, rough);
        }
      }
      const joints = [
        { jx: 10, jy: 0 },
        { jx: 24, jy: 8 },
        { jx: 6, jy: 16 },
        { jx: 20, jy: 24 }
      ];
      for (const j of joints) {
        for (let dy = 0; dy < 7; dy++) {
          const py = j.jy + dy;
          if (u32) {
            u32[py * T + j.jx] = pSeam;
          } else {
            ctx.fillStyle = seam;
            ctx.fillRect(x + j.jx, y + py, 1, 1);
          }
          setTileHeight(tileIndex, j.jx, py, 0.26);
          if (j.jx + 1 < T) {
            if (u32) {
              u32[py * T + j.jx + 1] = pHi;
            } else {
              ctx.fillStyle = highlight;
              ctx.fillRect(x + j.jx + 1, y + py, 1, 1);
            }
            setTileHeight(tileIndex, j.jx + 1, py, 0.66);
          }
        }
      }
      if (buf) ctx.putImageData(buf.img, x, y);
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
    const pBase = packColor32(base);
    const pDark = packColor32(barkDark);
    const pDeep = packColor32(barkDeep);
    const pLight = packColor32(barkLight);

    drawTile(tileIndex, (ctx, x, y) => {
      const buf = getTilePixelBuffer(ctx);
      const u32 = buf ? buf.u32 : null;
      if (!u32) {
        ctx.fillStyle = base;
        ctx.fillRect(x, y, T, T);
      }
      for (let px = 0; px < T; px++) {
        const ridge = Math.sin((px / T) * Math.PI * 8) * 0.5 + 0.5;
        for (let py = 0; py < T; py++) {
          const vStreak = rnd(px, py >> 2, seed);
          const micro = rnd(px, py, seed + 91);
          const score = ridge * 0.4 + vStreak * 0.45 + micro * 0.15;
          let col = base;
          let packed = pBase;
          let h = 0.55;
          if (score < 0.28) {
            col = barkDeep;
            packed = pDeep;
            h = 0.28;
          } else if (score < 0.46) {
            col = barkDark;
            packed = pDark;
            h = 0.4;
          } else if (score > 0.76) {
            col = barkLight;
            packed = pLight;
            h = 0.72;
          }
          if (u32) {
            u32[py * T + px] = packed;
          } else {
            ctx.fillStyle = col;
            ctx.fillRect(x + px, y + py, 1, 1);
          }
          setTileHeight(tileIndex, px, py, h);
          setTileRoughness(tileIndex, px, py, 0.88 - (h - 0.5) * 0.1);
        }
      }
      if (buf) ctx.putImageData(buf.img, x, y);
    });
  };

  const paintLogTop = (
    tileIndex: number,
    barkCol: string,
    outerWood: string,
    innerRing: string,
    heartwood: string
  ) => {
    const pBark = packColor32(barkCol);
    const pOuter = packColor32(outerWood);
    const pInner = packColor32(innerRing);
    const pHeart = packColor32(heartwood);

    drawTile(tileIndex, (ctx, x, y) => {
      const buf = getTilePixelBuffer(ctx);
      const u32 = buf ? buf.u32 : null;
      for (let py = 0; py < T; py++) {
        const row = py * T;
        const dy = Math.abs(py - 15.5);
        for (let px = 0; px < T; px++) {
          const dx = Math.abs(px - 15.5);
          const cheb = Math.max(dx, dy);
          const dist = Math.hypot(dx, dy);
          const jitter = (rnd(px, py, 777) - 0.5) * 0.7;
          let col = outerWood;
          let packed = pOuter;
          let h = 0.55;
          if (cheb >= 13.5) {
            col = barkCol;
            packed = pBark;
            h = 0.68;
          } else if (cheb >= 12.2) {
            col = innerRing;
            packed = pInner;
            h = 0.45;
          } else if (Math.abs((dist + jitter) % 3.2 - 1.6) < 0.45 && dist > 2.5) {
            col = innerRing;
            packed = pInner;
            h = 0.47;
          } else if (dist < 3.0) {
            col = heartwood;
            packed = pHeart;
            h = 0.42;
          } else if (rnd(px, py, 778) > 0.82) {
            col = innerRing;
            packed = pInner;
            h = 0.5;
          }
          if (u32) {
            u32[row + px] = packed;
          } else {
            ctx.fillStyle = col;
            ctx.fillRect(x + px, y + py, 1, 1);
          }
          setTileHeight(tileIndex, px, py, h);
          setTileRoughness(tileIndex, px, py, 0.82);
        }
      }
      if (buf) ctx.putImageData(buf.img, x, y);
    });
  };

  // Helper: leaves with crisp overlapping leaf clusters and cutout pores
  const paintLeaves = (
    tileIndex: number,
    colors: [string, string, string, string],
    seed: number,
    accentPetal?: string
  ) => {
    const pC0 = packColor32(colors[0]);
    const pC1 = packColor32(colors[1]);
    const pC2 = packColor32(colors[2]);
    const pC3 = packColor32(colors[3]);
    const pAccent = accentPetal ? packColor32(accentPetal) : 0;

    drawTile(tileIndex, (ctx, x, y) => {
      const buf = getTilePixelBuffer(ctx);
      const u32 = buf ? buf.u32 : null;
      if (!u32) {
        ctx.clearRect(x, y, T, T);
      }
      for (let py = 0; py < T; py++) {
        const row = py * T;
        const my = py >> 1;
        for (let px = 0; px < T; px++) {
          const cluster = rnd(px >> 1, my, seed + 13);
          const fine = rnd(px, py, seed);
          const val = cluster * 0.56 + fine * 0.44;
          if (val <= 0.23) {
            setTileHeight(tileIndex, px, py, 0.16);
            setTileRoughness(tileIndex, px, py, 0.94);
            continue;
          }
          const subBevel = ((px & 1) === 0 && (py & 1) === 0) ? 0.06 : (((px & 1) === 1 && (py & 1) === 1) ? -0.05 : 0);
          const shadeVal = val + subBevel;
          let col = colors[1];
          let packed = pC1;
          let h = 0.56;
          let rough = 0.88;
          if (shadeVal > 0.8) {
            col = colors[3];
            packed = pC3;
            h = 0.78;
            rough = 0.82;
          } else if (shadeVal > 0.58) {
            col = colors[2];
            packed = pC2;
            h = 0.66;
            rough = 0.86;
          } else if (shadeVal < 0.37) {
            col = colors[0];
            packed = pC0;
            h = 0.4;
            rough = 0.92;
          }
          if (accentPetal && rnd(px, py, seed + 99) > 0.9) {
            col = accentPetal;
            packed = pAccent;
            h = 0.82;
            rough = 0.78;
          }
          if (u32) {
            u32[row + px] = packed;
          } else {
            ctx.fillStyle = col;
            ctx.fillRect(x + px, y + py, 1, 1);
          }
          setTileHeight(tileIndex, px, py, h);
          setTileRoughness(tileIndex, px, py, rough);
        }
      }
      if (buf) ctx.putImageData(buf.img, x, y);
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
    const pBright = packColor32(oreBright);
    const pMid = packColor32(oreMid);
    const pDark = packColor32(oreDark);

    drawTile(tileIndex, (ctx, x, y) => {
      const buf = getTilePixelBuffer(ctx);
      const u32 = buf ? buf.u32 : null;
      fillStonePixels(u32, ctx, x, y, tileIndex, seed * 19, false);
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
            let packed = pMid;
            let h = 0.78;
            let facetRough = rough;
            if (dx === 0 || dy === 0 || r > 0.72) {
              col = oreBright;
              packed = pBright;
              h = 0.9;
              facetRough = Math.max(0.06, rough * 0.62);
            } else if (dx === pw - 1 || dy === ph - 1 || r < 0.36) {
              col = oreDark;
              packed = pDark;
              h = 0.6;
              facetRough = Math.min(0.88, rough * 1.3);
            }
            if (u32) {
              u32[py * T + px] = packed;
            } else {
              ctx.fillStyle = col;
              ctx.fillRect(x + px, y + py, 1, 1);
            }
            setTileHeight(tileIndex, px, py, h);
            setTileRoughness(tileIndex, px, py, facetRough);
            if (metalness > 0) {
              setTileMetalness(tileIndex, px, py, metalness);
            }
            if (emissiveRGB && r > 0.45) {
              setTileEmissive(tileIndex, px, py, emissiveRGB[0], emissiveRGB[1], emissiveRGB[2], 255);
            }
          }
        }
      }
      if (buf) ctx.putImageData(buf.img, x, y);
    });
  };

  return {
    T,
    rnd,
    drawTile,
    setTileHeight,
    setTileRoughness,
    fillTileRoughness,
    setTileMetalness,
    fillTileMetalness,
    setTileEmissive,
    fillTileEmissiveFromAlbedo,
    drawNoiseTile,
    paintDirt,
    paintStone,
    paintPlanks,
    paintLogSide,
    paintLogTop,
    paintLeaves,
    paintOre
  };
}
