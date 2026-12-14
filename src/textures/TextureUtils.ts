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

export function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.startsWith('#') ? hex.slice(1) : hex;
  const num = parseInt(clean, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

export function parseColor(col: string): RGBA {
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

export function lerpColor(a: string, b: string, t: number): string {
  const [ar, ag, ab] = hexToRgb(a);
  const [br, bg, bb] = hexToRgb(b);
  const r = clampByte(ar + (br - ar) * t);
  const g = clampByte(ag + (bg - ag) * t);
  const bl = clampByte(ab + (bb - ab) * t);
  return `rgb(${r},${g},${bl})`;
}

export function shadeHex(hex: string, factor: number): string {
  const [r, g, b] = hexToRgb(hex);
  return `rgb(${clampByte(r * factor)},${clampByte(g * factor)},${clampByte(b * factor)})`;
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
    drawTile(tileIndex, (ctx, x, y) => {
      ctx.fillStyle = baseHex;
      ctx.fillRect(x, y, T, T);
      fillTileRoughness(tileIndex, roughness);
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
          setTileHeight(tileIndex, px, py, h);
          setTileRoughness(tileIndex, px, py, roughness + (r - 0.5) * 0.06);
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
        setTileHeight(tileIndex, px, py, h);
        setTileRoughness(tileIndex, px, py, 0.93 + (micro - 0.5) * 0.05);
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
        setTileHeight(tileIndex, px, py, h);
        setTileRoughness(tileIndex, px, py, rough + (micro - 0.5) * 0.06);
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
    drawTile(tileIndex, (ctx, x, y) => {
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
          setTileHeight(tileIndex, px, py, h);
          setTileRoughness(tileIndex, px, py, rough);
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
          setTileHeight(tileIndex, j.jx, j.jy + dy, 0.26);
          if (j.jx + 1 < T) {
            ctx.fillStyle = highlight;
            ctx.fillRect(x + j.jx + 1, y + j.jy + dy, 1, 1);
            setTileHeight(tileIndex, j.jx + 1, j.jy + dy, 0.66);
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
    drawTile(tileIndex, (ctx, x, y) => {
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
          setTileHeight(tileIndex, px, py, h);
          setTileRoughness(tileIndex, px, py, 0.88 - (h - 0.5) * 0.1);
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
    drawTile(tileIndex, (ctx, x, y) => {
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
          setTileHeight(tileIndex, px, py, h);
          setTileRoughness(tileIndex, px, py, 0.82);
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
    drawTile(tileIndex, (ctx, x, y) => {
      ctx.clearRect(x, y, T, T);
      for (let py = 0; py < T; py++) {
        for (let px = 0; px < T; px++) {
          const cluster = rnd(px >> 1, py >> 1, seed + 13);
          const fine = rnd(px, py, seed);
          const val = cluster * 0.56 + fine * 0.44;
          if (val <= 0.23) {
            setTileHeight(tileIndex, px, py, 0.16);
            setTileRoughness(tileIndex, px, py, 0.94);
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
          setTileHeight(tileIndex, px, py, h);
          setTileRoughness(tileIndex, px, py, rough);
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
    drawTile(tileIndex, (ctx, x, y) => {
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
              h = 0.9;
              facetRough = Math.max(0.06, rough * 0.62);
            } else if (dx === pw - 1 || dy === ph - 1 || r < 0.36) {
              col = oreDark;
              h = 0.6;
              facetRough = Math.min(0.88, rough * 1.3);
            }
            ctx.fillStyle = col;
            ctx.fillRect(x + px, y + py, 1, 1);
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
