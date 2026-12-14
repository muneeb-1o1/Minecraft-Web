import * as THREE from 'three';
import { Block, BLOCK_DEFS, ITEM_DEFS, ItemId, TextureIndex } from '../world/BlockTypes';
import { TILE_SIZE, TILES_PER_ROW, clampByte, parseColor } from './TextureUtils';

export interface ItemSpriteHost {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  iconCache: Map<number, string>;
  itemGridCache: Map<number, Uint8ClampedArray>;
}

export function getItemIconDataUrl(host: ItemSpriteHost, itemId: number): string {
  if (host.iconCache.has(itemId)) {
    return host.iconCache.get(itemId)!;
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
    drawBlockIcon(host, ctx, itemId);
  } else {
    const grid = getOrBuildItemPixelGrid(host.itemGridCache, itemId);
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
  host.iconCache.set(itemId, dataUrl);
  return dataUrl;
}

export function drawTileToRect(
  atlasCanvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  tileIndex: number,
  dx: number,
  dy: number,
  dw: number,
  dh: number
) {
  const sx = (tileIndex % TILES_PER_ROW) * TILE_SIZE;
  const sy = Math.floor(tileIndex / TILES_PER_ROW) * TILE_SIZE;
  ctx.drawImage(atlasCanvas, sx, sy, TILE_SIZE, TILE_SIZE, dx, dy, dw, dh);
}

export function drawBlockIcon(host: ItemSpriteHost, ctx: CanvasRenderingContext2D, blockId: number) {
  const def = BLOCK_DEFS[blockId];
  if (!def) {
    drawTileToRect(host.canvas, ctx, TextureIndex.STONE, 0, 0, 32, 32);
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
    drawTileToRect(host.canvas, ctx, idx, 0, 0, 32, 32);
    return;
  }

  // Isometric 3D shaded block icon (top + left + right faces from actual atlas tiles!)
  const topIdx = def.textures[2];
  const leftIdx = def.textures[4]; // Front
  const rightIdx = def.textures[0]; // PX

  const T = TILE_SIZE;
  const sampleTile = (tileIdx: number) => {
    const sx = (tileIdx % TILES_PER_ROW) * T;
    const sy = Math.floor(tileIdx / TILES_PER_ROW) * T;
    return host.ctx.getImageData(sx, sy, T, T).data;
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

export function getOrBuildItemPixelGrid(
  itemGridCache: Map<number, Uint8ClampedArray>,
  itemId: number
): Uint8ClampedArray {
  const cached = itemGridCache.get(itemId);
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
  itemGridCache.set(itemId, grid);
  return grid;
}

/**
 * Extrude a 2D item pixel grid into a crisp, centered 3D voxel BufferGeometry
 * with vertex colors for held items and dropped ItemEntities.
 * Returns null for block items (which use textured voxel cubes) or in headless Node without document.
 */
export function buildExtrudedItemGeometry(
  itemGridCache: Map<number, Uint8ClampedArray>,
  itemId: number
): THREE.BufferGeometry | null {
  if (BLOCK_DEFS[itemId] && itemId !== Block.AIR) {
    return null;
  }

  const grid = getOrBuildItemPixelGrid(itemGridCache, itemId);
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
