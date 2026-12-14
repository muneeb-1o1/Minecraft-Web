import { TextureIndex } from '../world/BlockTypes';
import { TilePainterContext, hexToRgb } from './TextureUtils';

export function paintCraftedBlockTextures(p: TilePainterContext): void {
  const {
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
    paintStone
  } = p;

  // --- 25..27: CRAFTING TABLE ---
  drawTile(TextureIndex.CRAFTING_TABLE_TOP, (ctx, x, y) => {
    ctx.fillStyle = '#a37b45';
    ctx.fillRect(x, y, T, T);
    fillTileRoughness(TextureIndex.CRAFTING_TABLE_TOP, 0.78);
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
        setTileHeight(TextureIndex.CRAFTING_TABLE_TOP, px, py, h);
      }
    }
  });

  drawTile(TextureIndex.CRAFTING_TABLE_SIDE, (ctx, x, y) => {
    ctx.fillStyle = '#9c7540';
    ctx.fillRect(x, y, T, T);
    fillTileRoughness(TextureIndex.CRAFTING_TABLE_SIDE, 0.8);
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
        setTileHeight(TextureIndex.CRAFTING_TABLE_SIDE, px, py, h);
      }
    }
    // Hanging saw silhouette
    ctx.fillStyle = '#d3d7dc';
    ctx.fillRect(x + 10, y + 9, 14, 4);
    ctx.fillStyle = '#5c3416';
    ctx.fillRect(x + 6, y + 8, 4, 6);
    for (let px = 10; px < 24; px++) {
      setTileRoughness(TextureIndex.CRAFTING_TABLE_SIDE, px, 10, 0.25);
      setTileHeight(TextureIndex.CRAFTING_TABLE_SIDE, px, 10, 0.76);
    }
  });

  drawTile(TextureIndex.CRAFTING_TABLE_FRONT, (ctx, x, y) => {
    ctx.fillStyle = '#9c7540';
    ctx.fillRect(x, y, T, T);
    fillTileRoughness(TextureIndex.CRAFTING_TABLE_FRONT, 0.8);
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
        setTileHeight(TextureIndex.CRAFTING_TABLE_FRONT, px, py, h);
      }
    }
    // Shears / hammer tools hanging on front
    ctx.fillStyle = '#c8cdd4';
    ctx.fillRect(x + 9, y + 8, 4, 15);
    ctx.fillRect(x + 19, y + 8, 4, 15);
    ctx.fillStyle = '#5c3416';
    ctx.fillRect(x + 12, y + 14, 8, 3);
    for (let py = 8; py < 23; py++) {
      setTileRoughness(TextureIndex.CRAFTING_TABLE_FRONT, 10, py, 0.25);
      setTileRoughness(TextureIndex.CRAFTING_TABLE_FRONT, 20, py, 0.25);
    }
  });

  // --- 28..29: FURNACE ---
  drawTile(TextureIndex.FURNACE_SIDE, (ctx, x, y) => {
    paintStone(ctx, x, y, TextureIndex.FURNACE_SIDE, 45);
    ctx.strokeStyle = '#3b3d42';
    ctx.lineWidth = 2;
    ctx.strokeRect(x + 1, y + 1, 30, 30);
    ctx.strokeRect(x + 5, y + 5, 22, 22);
  });

  drawTile(TextureIndex.FURNACE_FRONT, (ctx, x, y) => {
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
        setTileHeight(TextureIndex.FURNACE_FRONT, px, py, 0.14);
      }
    }
  });

  // --- 30..32: CHEST ---
  const paintChestBase = (tileIndex: number, hasRim: boolean, hasLatch: boolean) => {
    drawTile(tileIndex, (ctx, x, y) => {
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
          setTileHeight(tileIndex, px, py, h);
          setTileRoughness(tileIndex, px, py, 0.74);
        }
      }
      if (hasLatch) {
        ctx.fillStyle = '#e0e3e7';
        ctx.fillRect(x + 13, y + 7, 6, 7);
        ctx.fillStyle = '#5a5f66';
        ctx.fillRect(x + 14, y + 12, 4, 2);
        for (let py = 7; py < 14; py++) {
          for (let px = 13; px < 19; px++) {
            setTileHeight(tileIndex, px, py, 0.85);
            setTileRoughness(tileIndex, px, py, 0.22);
            setTileMetalness(tileIndex, px, py, 0.85);
          }
        }
      }
    });
  };
  paintChestBase(TextureIndex.CHEST_SIDE, true, false);
  paintChestBase(TextureIndex.CHEST_TOP, false, false);
  paintChestBase(TextureIndex.CHEST_FRONT, true, true);

  // --- 33: BRICKS ---
  drawTile(TextureIndex.BRICKS, (ctx, x, y) => {
    fillTileRoughness(TextureIndex.BRICKS, 0.78);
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
        setTileHeight(TextureIndex.BRICKS, px, py, h);
        setTileRoughness(TextureIndex.BRICKS, px, py, rough);
      }
    }
  });

  // --- 34: BOOKSHELF ---
  drawTile(TextureIndex.BOOKSHELF, (ctx, x, y) => {
    ctx.fillStyle = '#a37b45';
    ctx.fillRect(x, y, T, T);
    fillTileRoughness(TextureIndex.BOOKSHELF, 0.8);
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
        setTileHeight(TextureIndex.BOOKSHELF, px, py, isShelf ? 0.72 : 0.45);
      }
    }
  });

  // --- 35..37: TNT ---
  drawTile(TextureIndex.TNT_SIDE, (ctx, x, y) => {
    fillTileRoughness(TextureIndex.TNT_SIDE, 0.82);
    for (let px = 0; px < T; px++) {
      const stripe = px % 4 === 0 ? '#b72d1c' : '#da3c27';
      ctx.fillStyle = stripe;
      ctx.fillRect(x + px, y, 1, T);
      for (let py = 0; py < T; py++) {
        setTileHeight(TextureIndex.TNT_SIDE, px, py, px % 4 === 0 ? 0.46 : 0.56);
      }
    }
    ctx.fillStyle = '#f5f5f2';
    ctx.fillRect(x, y + 10, T, 12);
    ctx.fillStyle = '#18181a';
    ctx.font = 'bold 10px monospace';
    ctx.fillText('TNT', x + 5, y + 20);
  });
  drawTile(TextureIndex.TNT_TOP, (ctx, x, y) => {
    for (let px = 0; px < T; px++) {
      ctx.fillStyle = px % 4 === 0 ? '#b72d1c' : '#da3c27';
      ctx.fillRect(x + px, y, 1, T);
    }
    ctx.fillStyle = '#edeae0';
    ctx.fillRect(x + 11, y + 11, 10, 10);
    ctx.fillStyle = '#2d2d30';
    ctx.fillRect(x + 14, y + 14, 4, 4);
    fillTileRoughness(TextureIndex.TNT_TOP, 0.82);
  });
  drawTile(TextureIndex.TNT_BOTTOM, (ctx, x, y) => {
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
    fillTileRoughness(TextureIndex.TNT_BOTTOM, 0.82);
  });

  // --- 38: TORCH (carefully aligned to Chunk.ts proportions: x 14..18, y 4..32) ---
  drawTile(TextureIndex.TORCH, (ctx, x, y) => {
    ctx.clearRect(x, y, T, T);
    fillTileRoughness(TextureIndex.TORCH, 0.78);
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
          setTileEmissive(TextureIndex.TORCH, px, py, 255, 195, 70, 255);
          setTileRoughness(TextureIndex.TORCH, px, py, 0.1);
        }
      }
    }
  });

  // --- 45..46: BED ---
  drawTile(TextureIndex.BED_TOP, (ctx, x, y) => {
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
    fillTileRoughness(TextureIndex.BED_TOP, 0.85);
  });
  drawTile(TextureIndex.BED_SIDE, (ctx, x, y) => {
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
    fillTileRoughness(TextureIndex.BED_SIDE, 0.84);
  });

  // --- 48: PORTAL ---
  drawTile(TextureIndex.PORTAL, (ctx, x, y) => {
    fillTileRoughness(TextureIndex.PORTAL, 0.15);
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
        setTileHeight(TextureIndex.PORTAL, px, py, 0.5 + swirl * 0.1);
        const [er, eg, eb] = hexToRgb(col);
        setTileEmissive(TextureIndex.PORTAL, px, py, er, eg, eb, 255);
      }
    }
  });

  // --- 52: NETHER_BRICKS ---
  drawTile(TextureIndex.NETHER_BRICKS, (ctx, x, y) => {
    fillTileRoughness(TextureIndex.NETHER_BRICKS, 0.72);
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
        setTileHeight(TextureIndex.NETHER_BRICKS, px, py, h);
      }
    }
  });

  // --- 55..57: ENCHANTING TABLE ---
  drawTile(TextureIndex.ENCHANTING_TABLE_TOP, (ctx, x, y) => {
    ctx.fillStyle = '#140e1f';
    ctx.fillRect(x, y, T, T);
    fillTileRoughness(TextureIndex.ENCHANTING_TABLE_TOP, 0.3);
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
          setTileEmissive(TextureIndex.ENCHANTING_TABLE_TOP, cx + dx, cy + dy, 83, 243, 250, 255);
          setTileRoughness(TextureIndex.ENCHANTING_TABLE_TOP, cx + dx, cy + dy, 0.14);
        }
      }
    }
  });

  drawTile(TextureIndex.ENCHANTING_TABLE_SIDE, (ctx, x, y) => {
    ctx.fillStyle = '#140e1f';
    ctx.fillRect(x, y, T, T);
    fillTileRoughness(TextureIndex.ENCHANTING_TABLE_SIDE, 0.32);
    ctx.fillStyle = '#991a1a';
    ctx.fillRect(x, y, T, 6);
    ctx.fillStyle = '#c42b2b';
    ctx.fillRect(x, y, T, 2);
    ctx.fillStyle = '#53f3fa';
    ctx.fillRect(x + 14, y + 14, 4, 4);
    for (let dy = 14; dy < 18; dy++) {
      for (let dx = 14; dx < 18; dx++) {
        setTileEmissive(TextureIndex.ENCHANTING_TABLE_SIDE, dx, dy, 83, 243, 250, 255);
      }
    }
  });

  drawTile(TextureIndex.ENCHANTING_TABLE_BOTTOM, (ctx, x, y) => {
    ctx.fillStyle = '#140e1f';
    ctx.fillRect(x, y, T, T);
    fillTileRoughness(TextureIndex.ENCHANTING_TABLE_BOTTOM, 0.28);
  });

  // --- 58..59: BREWING STAND ---
  drawTile(TextureIndex.BREWING_STAND_SIDE, (ctx, x, y) => {
    ctx.clearRect(x, y, T, T);
    fillTileRoughness(TextureIndex.BREWING_STAND_SIDE, 0.55);
    ctx.fillStyle = '#5c6268';
    ctx.fillRect(x + 4, y + 24, 24, 8);
    ctx.fillStyle = '#e59a18';
    ctx.fillRect(x + 14, y + 4, 4, 20);
    ctx.fillStyle = '#ffd53d';
    ctx.fillRect(x + 15, y + 6, 2, 10);
    for (let py = 6; py < 16; py++) {
      setTileEmissive(TextureIndex.BREWING_STAND_SIDE, 15, py, 255, 200, 60, 255);
      setTileEmissive(TextureIndex.BREWING_STAND_SIDE, 16, py, 255, 200, 60, 255);
    }
  });

  drawTile(TextureIndex.BREWING_STAND_TOP, (ctx, x, y) => {
    ctx.fillStyle = '#4f565c';
    ctx.fillRect(x, y, T, T);
    ctx.fillStyle = '#2b3947';
    ctx.fillRect(x + 5, y + 5, 6, 6);
    ctx.fillRect(x + 21, y + 5, 6, 6);
    ctx.fillRect(x + 13, y + 20, 6, 6);
    ctx.fillStyle = '#ffd53d';
    ctx.fillRect(x + 14, y + 14, 4, 4);
    fillTileRoughness(TextureIndex.BREWING_STAND_TOP, 0.55);
  });

  // --- 69: SEA_LANTERN ---
  drawTile(TextureIndex.SEA_LANTERN, (ctx, x, y) => {
    fillTileRoughness(TextureIndex.SEA_LANTERN, 0.25);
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
        setTileHeight(TextureIndex.SEA_LANTERN, px, py, border ? 0.65 : 0.5);
        const [er, eg, eb] = hexToRgb(col);
        setTileEmissive(TextureIndex.SEA_LANTERN, px, py, er * emit, eg * emit, eb * emit, 255);
      }
    }
  });

  // --- 70..74: REDSTONE ---
  drawTile(TextureIndex.REDSTONE_WIRE, (ctx, x, y) => {
    ctx.clearRect(x, y, T, T);
    ctx.fillStyle = '#b31919';
    ctx.fillRect(x + 10, y + 10, 12, 12);
    ctx.fillRect(x + 14, y, 4, T);
    ctx.fillRect(x, y + 14, T, 4);
    ctx.fillStyle = '#ff3838';
    ctx.fillRect(x + 12, y + 12, 8, 8);
    ctx.fillRect(x + 15, y + 2, 2, 28);
    ctx.fillRect(x + 2, y + 15, 28, 2);
    fillTileRoughness(TextureIndex.REDSTONE_WIRE, 0.65);
  });

  drawTile(TextureIndex.REDSTONE_TORCH, (ctx, x, y) => {
    ctx.clearRect(x, y, T, T);
    fillTileRoughness(TextureIndex.REDSTONE_TORCH, 0.72);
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
        setTileEmissive(TextureIndex.REDSTONE_TORCH, px, py, 255, 42, 42, 255);
      }
    }
  });

  drawTile(TextureIndex.LEVER, (ctx, x, y) => {
    ctx.clearRect(x, y, T, T);
    ctx.fillStyle = '#66686e';
    ctx.fillRect(x + 8, y + 22, 16, 8);
    ctx.fillStyle = '#8b8e96';
    ctx.fillRect(x + 10, y + 22, 12, 2);
    ctx.fillStyle = '#5c4028';
    ctx.fillRect(x + 14, y + 14, 4, 8);
    ctx.fillRect(x + 16, y + 8, 4, 7);
    ctx.fillRect(x + 18, y + 4, 4, 5);
    fillTileRoughness(TextureIndex.LEVER, 0.78);
  });

  drawTile(TextureIndex.REDSTONE_LAMP, (ctx, x, y) => {
    fillTileRoughness(TextureIndex.REDSTONE_LAMP, 0.42);
    for (let py = 0; py < T; py++) {
      for (let px = 0; px < T; px++) {
        const grid = px < 2 || py < 2 || px >= 30 || py >= 30 || px === 15 || px === 16 || py === 15 || py === 16;
        const corner = (px < 4 || px >= 28) && (py < 4 || py >= 28);
        const col = grid
          ? (corner ? '#3b2416' : '#24150c')
          : (rnd(px, py, 7301) > 0.55 ? '#754827' : '#57341c');
        ctx.fillStyle = col;
        ctx.fillRect(x + px, y + py, 1, 1);
        setTileHeight(TextureIndex.REDSTONE_LAMP, px, py, grid ? 0.68 : 0.44);
        setTileRoughness(TextureIndex.REDSTONE_LAMP, px, py, grid ? 0.34 : 0.48);
      }
    }
  });

  drawTile(TextureIndex.REDSTONE_LAMP_LIT, (ctx, x, y) => {
    fillTileRoughness(TextureIndex.REDSTONE_LAMP_LIT, 0.24);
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
        setTileHeight(TextureIndex.REDSTONE_LAMP_LIT, px, py, grid ? 0.68 : 0.5);
        setTileRoughness(TextureIndex.REDSTONE_LAMP_LIT, px, py, grid ? 0.34 : 0.22);
        const [er, eg, eb] = hexToRgb(col);
        setTileEmissive(TextureIndex.REDSTONE_LAMP_LIT, px, py, er * emit, eg * emit, eb * emit, 255);
      }
    }
  });

  // --- 77: COBWEB ---
  drawTile(TextureIndex.COBWEB, (ctx, x, y) => {
    ctx.clearRect(x, y, T, T);
    fillTileRoughness(TextureIndex.COBWEB, 0.85);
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
  drawTile(TextureIndex.RAIL, (ctx, x, y) => {
    ctx.clearRect(x, y, T, T);
    fillTileRoughness(TextureIndex.RAIL, 0.72);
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
          setTileRoughness(TextureIndex.RAIL, rx + dx, py, 0.22);
          setTileHeight(TextureIndex.RAIL, rx + dx, py, 0.75);
          setTileMetalness(TextureIndex.RAIL, rx + dx, py, 0.88);
        }
      }
    }
  });

  // --- 85: SPAWNER ---
  drawTile(TextureIndex.SPAWNER, (ctx, x, y) => {
    ctx.fillStyle = '#12181c';
    ctx.fillRect(x, y, T, T);
    fillTileRoughness(TextureIndex.SPAWNER, 0.45);
    // Fire core
    ctx.fillStyle = '#e67e22';
    ctx.fillRect(x + 10, y + 10, 12, 12);
    ctx.fillStyle = '#f39c12';
    ctx.fillRect(x + 12, y + 12, 8, 8);
    ctx.fillStyle = '#ffe55c';
    ctx.fillRect(x + 14, y + 14, 4, 4);
    for (let py = 10; py < 22; py++) {
      for (let px = 10; px < 22; px++) {
        setTileEmissive(TextureIndex.SPAWNER, px, py, 240, 145, 30, 255);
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
          setTileEmissive(TextureIndex.SPAWNER, px, py, 0, 0, 0, 0);
          setTileHeight(TextureIndex.SPAWNER, px, py, 0.78);
          setTileRoughness(TextureIndex.SPAWNER, px, py, 0.32);
          setTileMetalness(TextureIndex.SPAWNER, px, py, 0.78);
        }
      }
    }
  });

  // --- 87..91: END PORTAL & CRYSTAL ---
  const paintEndFrameTop = (tileIndex: number, filled: boolean) => {
    drawTile(tileIndex, (ctx, x, y) => {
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
      fillTileRoughness(tileIndex, 0.62);
      if (filled) {
        ctx.fillStyle = '#11998e';
        ctx.fillRect(x + 10, y + 10, 12, 12);
        ctx.fillStyle = '#38ef7d';
        ctx.fillRect(x + 12, y + 12, 8, 8);
        ctx.fillStyle = '#0a1012';
        ctx.fillRect(x + 15, y + 12, 2, 8);
        for (let py = 10; py < 22; py++) {
          for (let px = 10; px < 22; px++) {
            setTileEmissive(tileIndex, px, py, 40, 220, 130, 255);
            setTileRoughness(tileIndex, px, py, 0.16);
          }
        }
      }
    });
  };
  paintEndFrameTop(TextureIndex.END_PORTAL_FRAME_TOP, false);
  paintEndFrameTop(TextureIndex.END_PORTAL_FRAME_FILLED_TOP, true);

  drawTile(TextureIndex.END_PORTAL_FRAME_SIDE, (ctx, x, y) => {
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
    fillTileRoughness(TextureIndex.END_PORTAL_FRAME_SIDE, 0.68);
  });

  drawTile(TextureIndex.END_PORTAL, (ctx, x, y) => {
    ctx.fillStyle = '#050611';
    ctx.fillRect(x, y, T, T);
    fillTileRoughness(TextureIndex.END_PORTAL, 0.1);
    for (let py = 0; py < T; py++) {
      for (let px = 0; px < T; px++) {
        const r = rnd(px, py, 9303);
        if (r > 0.94) {
          const col = r > 0.98 ? '#ffffff' : r > 0.96 ? '#6ce9e1' : '#b28cff';
          ctx.fillStyle = col;
          ctx.fillRect(x + px, y + py, 1, 1);
          const [er, eg, eb] = hexToRgb(col);
          setTileEmissive(TextureIndex.END_PORTAL, px, py, er, eg, eb, 255);
        } else if (r > 0.75) {
          ctx.fillStyle = '#111433';
          ctx.fillRect(x + px, y + py, 1, 1);
          setTileEmissive(TextureIndex.END_PORTAL, px, py, 16, 20, 56, 255);
        }
      }
    }
  });

  drawTile(TextureIndex.END_CRYSTAL, (ctx, x, y) => {
    ctx.clearRect(x, y, T, T);
    ctx.strokeStyle = '#b4adff';
    ctx.lineWidth = 2;
    ctx.strokeRect(x + 6, y + 6, 20, 20);
    ctx.fillStyle = '#e84393';
    ctx.fillRect(x + 12, y + 12, 8, 8);
    ctx.fillStyle = '#ff9ff3';
    ctx.fillRect(x + 14, y + 14, 4, 4);
    fillTileRoughness(TextureIndex.END_CRYSTAL, 0.14);
    fillTileEmissiveFromAlbedo(TextureIndex.END_CRYSTAL, 0.9);
  });

  // --- 103: LANTERN ---
  drawTile(TextureIndex.LANTERN, (ctx, x, y) => {
    ctx.clearRect(x, y, T, T);
    fillTileRoughness(TextureIndex.LANTERN, 0.35);
    fillTileMetalness(TextureIndex.LANTERN, 0.86);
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
        setTileEmissive(TextureIndex.LANTERN, px, py, 255, 195, 75, 255);
        setTileRoughness(TextureIndex.LANTERN, px, py, 0.14);
        setTileMetalness(TextureIndex.LANTERN, px, py, 0.0);
      }
    }
  });

  // --- 110..111: CAMPFIRE ---
  drawTile(TextureIndex.CAMPFIRE_SIDE, (ctx, x, y) => {
    ctx.clearRect(x, y, T, T);
    fillTileRoughness(TextureIndex.CAMPFIRE_SIDE, 0.84);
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
          setTileEmissive(TextureIndex.CAMPFIRE_SIDE, px, py, 255, 155, 35, 255);
          setTileRoughness(TextureIndex.CAMPFIRE_SIDE, px, py, 0.15);
        }
      }
    }
  });

  drawTile(TextureIndex.CAMPFIRE_TOP, (ctx, x, y) => {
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
    fillTileRoughness(TextureIndex.CAMPFIRE_TOP, 0.78);
    for (let py = 10; py < 22; py++) {
      for (let px = 7; px < 25; px++) {
        setTileEmissive(TextureIndex.CAMPFIRE_TOP, px, py, 255, 145, 30, 255);
      }
    }
  });

  // --- 113: COPPER_BLOCK ---
  drawTile(TextureIndex.COPPER_BLOCK, (ctx, x, y) => {
    fillTileRoughness(TextureIndex.COPPER_BLOCK, 0.26);
    fillTileMetalness(TextureIndex.COPPER_BLOCK, 0.88);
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
        setTileHeight(TextureIndex.COPPER_BLOCK, px, py, h);
        setTileRoughness(TextureIndex.COPPER_BLOCK, px, py, rough);
        setTileMetalness(TextureIndex.COPPER_BLOCK, px, py, metal);
      }
    }
  });

  // --- 117: OAK_DOOR ---
  drawTile(TextureIndex.OAK_DOOR, (ctx, x, y) => {
    fillTileRoughness(TextureIndex.OAK_DOOR, 0.75);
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
          setTileHeight(TextureIndex.OAK_DOOR, px, py, 0.25);
          setTileRoughness(TextureIndex.OAK_DOOR, px, py, 0.14);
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
        setTileHeight(TextureIndex.OAK_DOOR, px, py, h);
        setTileRoughness(TextureIndex.OAK_DOOR, px, py, rough);
        if (metal > 0) setTileMetalness(TextureIndex.OAK_DOOR, px, py, metal);
      }
    }
  });
}
