import { TextureIndex } from '../world/BlockTypes';
import { TilePainterContext, hexToRgb } from './TextureUtils';

export function paintNaturalBlockTextures(p: TilePainterContext): void {
  const {
    T,
    rnd,
    drawTile,
    setTileHeight,
    setTileRoughness,
    fillTileRoughness,
    setTileMetalness,
    setTileEmissive,
    drawNoiseTile,
    paintDirt,
    paintStone,
    paintPlanks,
    paintLogSide,
    paintLogTop,
    paintLeaves,
    paintOre
  } = p;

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
  drawTile(TextureIndex.GRASS_SIDE, (ctx, x, y) => {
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
        setTileHeight(TextureIndex.GRASS_SIDE, px, py, h);
        setTileRoughness(TextureIndex.GRASS_SIDE, px, py, 0.88);
      }
    }
  });

  // --- 2: DIRT ---
  drawTile(TextureIndex.DIRT, (ctx, x, y) => paintDirt(ctx, x, y, TextureIndex.DIRT));

  // --- 3: STONE ---
  drawTile(TextureIndex.STONE, (ctx, x, y) => paintStone(ctx, x, y, TextureIndex.STONE, 0));

  // --- 4: COBBLESTONE ---
  drawTile(TextureIndex.COBBLESTONE, (ctx, x, y) => {
    ctx.fillStyle = '#383a3f';
    ctx.fillRect(x, y, T, T);
    fillTileRoughness(TextureIndex.COBBLESTONE, 0.88);
    for (let py = 0; py < T; py++) {
      for (let px = 0; px < T; px++) {
        setTileHeight(TextureIndex.COBBLESTONE, px, py, 0.22);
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
          setTileHeight(TextureIndex.COBBLESTONE, px, py, h);
          setTileRoughness(TextureIndex.COBBLESTONE, px, py, 0.8);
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
  drawTile(TextureIndex.BIRCH_LOG_SIDE, (ctx, x, y) => {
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
        setTileHeight(TextureIndex.BIRCH_LOG_SIDE, px, py, h);
        setTileRoughness(TextureIndex.BIRCH_LOG_SIDE, px, py, 0.82);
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
          setTileHeight(TextureIndex.BIRCH_LOG_SIDE, kx + dx, ky + dy, 0.34);
        }
      }
    }
  });
  paintLogTop(TextureIndex.BIRCH_LOG_TOP, '#d5d2c9', '#d2c39c', '#a99972', '#827350');
  paintLeaves(TextureIndex.BIRCH_LEAVES, ['#4c7723', '#679f32', '#82be44', '#9ed65e'], 707);
  paintPlanks(TextureIndex.BIRCH_PLANKS, '#d2c49e', '#b9a880', '#e1d5b3', '#8c7e5a', '#ede2c5', 745);

  // --- 14: SAND ---
  drawTile(TextureIndex.SAND, (ctx, x, y) => {
    for (let py = 0; py < T; py++) {
      for (let px = 0; px < T; px++) {
        const ripple = Math.sin(px * 0.35 + py * 0.25) * 0.14;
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
        setTileHeight(TextureIndex.SAND, px, py, h);
        setTileRoughness(TextureIndex.SAND, px, py, 0.94);
      }
    }
  });

  // --- 15: SANDSTONE_SIDE ---
  drawTile(TextureIndex.SANDSTONE_SIDE, (ctx, x, y) => {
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
        setTileHeight(TextureIndex.SANDSTONE_SIDE, px, py, h);
        setTileRoughness(TextureIndex.SANDSTONE_SIDE, px, py, 0.86);
      }
    }
  });

  // --- 16: SANDSTONE_TOP ---
  drawTile(TextureIndex.SANDSTONE_TOP, (ctx, x, y) => {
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
        setTileHeight(TextureIndex.SANDSTONE_TOP, px, py, h);
        setTileRoughness(TextureIndex.SANDSTONE_TOP, px, py, 0.85);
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
  drawTile(TextureIndex.GLASS, (ctx, x, y) => {
    ctx.clearRect(x, y, T, T);
    fillTileRoughness(TextureIndex.GLASS, 0.12);
    for (let py = 0; py < T; py++) {
      for (let px = 0; px < T; px++) {
        const isOuter = px === 0 || py === 0 || px === 31 || py === 31;
        const isInner = px === 1 || py === 1 || px === 30 || py === 30;
        if (isOuter) {
          ctx.fillStyle = '#c8e4f5';
          ctx.fillRect(x + px, y + py, 1, 1);
          setTileHeight(TextureIndex.GLASS, px, py, 0.72);
          setTileRoughness(TextureIndex.GLASS, px, py, 0.2);
        } else if (isInner) {
          ctx.fillStyle = 'rgba(218, 240, 252, 0.78)';
          ctx.fillRect(x + px, y + py, 1, 1);
          setTileHeight(TextureIndex.GLASS, px, py, 0.64);
          setTileRoughness(TextureIndex.GLASS, px, py, 0.14);
        } else {
          setTileHeight(TextureIndex.GLASS, px, py, 0.5);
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
      setTileRoughness(TextureIndex.GLASS, gx, gy, 0.06);
    }
  });

  // --- 19: WATER (seamless 32x32 tileable caustic wave base; shader animates UVs/normals) ---
  drawTile(TextureIndex.WATER, (ctx, x, y) => {
    fillTileRoughness(TextureIndex.WATER, 0.06);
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
        setTileHeight(TextureIndex.WATER, px, py, 0.5 + w * 0.22);
        setTileRoughness(TextureIndex.WATER, px, py, crest > 0.15 ? 0.03 : 0.065);
      }
    }
  });

  // --- 20..24: ORES ---
  paintOre(TextureIndex.COAL_ORE, '#37393f', '#212226', '#111214', 1, 0.75, undefined, 0.08);
  paintOre(TextureIndex.IRON_ORE, '#f0cbb1', '#d8ab8c', '#9c7155', 2, 0.30, undefined, 0.82);
  paintOre(TextureIndex.GOLD_ORE, '#fff773', '#f5d436', '#bd9212', 3, 0.18, undefined, 0.94);
  paintOre(TextureIndex.DIAMOND_ORE, '#9afbff', '#4ae3ea', '#1b9aa4', 4, 0.10, undefined, 0.36);
  paintOre(TextureIndex.REDSTONE_ORE, '#ff5940', '#df1800', '#8b0900', 5, 0.28, [235, 35, 18], 0.22);

  // --- 39: DANDELION ---
  drawTile(TextureIndex.DANDELION, (ctx, x, y) => {
    ctx.clearRect(x, y, T, T);
    fillTileRoughness(TextureIndex.DANDELION, 0.9);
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
  drawTile(TextureIndex.POPPY, (ctx, x, y) => {
    ctx.clearRect(x, y, T, T);
    fillTileRoughness(TextureIndex.POPPY, 0.9);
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
  drawTile(TextureIndex.CACTUS_SIDE, (ctx, x, y) => {
    fillTileRoughness(TextureIndex.CACTUS_SIDE, 0.86);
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
        setTileHeight(TextureIndex.CACTUS_SIDE, px, py, h);
      }
    }
    ctx.fillStyle = '#eae8d8';
    const thorns = [[4, 6], [16, 10], [28, 5], [10, 18], [22, 24], [5, 27]];
    for (const [tx, ty] of thorns) {
      ctx.fillRect(x + tx, y + ty, 2, 1);
      setTileHeight(TextureIndex.CACTUS_SIDE, tx, ty, 0.9);
    }
  });
  drawTile(TextureIndex.CACTUS_TOP, (ctx, x, y) => {
    ctx.fillStyle = '#1a5f15';
    ctx.fillRect(x, y, T, T);
    ctx.fillStyle = '#2d8425';
    ctx.fillRect(x + 4, y + 4, 24, 24);
    ctx.fillStyle = '#13460f';
    ctx.fillRect(x + 13, y + 13, 6, 6);
    fillTileRoughness(TextureIndex.CACTUS_TOP, 0.86);
  });

  // --- 44: WHEAT_CROP ---
  drawTile(TextureIndex.WHEAT_CROP, (ctx, x, y) => {
    ctx.clearRect(x, y, T, T);
    fillTileRoughness(TextureIndex.WHEAT_CROP, 0.88);
    for (let px = 4; px < 29; px += 4) {
      ctx.fillStyle = '#759d1f';
      ctx.fillRect(x + px, y + 12, 2, 20);
      ctx.fillStyle = '#e5b800';
      ctx.fillRect(x + px - 1, y + 4, 3, 9);
      ctx.fillStyle = '#ffe135';
      ctx.fillRect(x + px, y + 3, 2, 6);
    }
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
  drawTile(TextureIndex.SOUL_SAND, (ctx, x, y) => {
    fillTileRoughness(TextureIndex.SOUL_SAND, 0.95);
    for (let py = 0; py < T; py++) {
      for (let px = 0; px < T; px++) {
        const r = rnd(px, py, 1010);
        const col = r > 0.74 ? '#5f483c' : r < 0.24 ? '#35261e' : '#4a382e';
        const h = 0.5 + (r - 0.5) * 0.2;
        ctx.fillStyle = col;
        ctx.fillRect(x + px, y + py, 1, 1);
        setTileHeight(TextureIndex.SOUL_SAND, px, py, h);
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
  drawTile(TextureIndex.GLOWSTONE, (ctx, x, y) => {
    fillTileRoughness(TextureIndex.GLOWSTONE, 0.36);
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
        setTileHeight(TextureIndex.GLOWSTONE, px, py, h);
        setTileRoughness(TextureIndex.GLOWSTONE, px, py, rough);
        const [er, eg, eb] = hexToRgb(col);
        setTileEmissive(TextureIndex.GLOWSTONE, px, py, er * emit, eg * emit, eb * emit, 255);
      }
    }
  });

  // --- 53: NETHER_QUARTZ_ORE ---
  drawTile(TextureIndex.NETHER_QUARTZ_ORE, (ctx, x, y) => {
    for (let py = 0; py < T; py++) {
      for (let px = 0; px < T; px++) {
        const r = rnd(px, py, 1212);
        ctx.fillStyle = r > 0.72 ? '#842525' : r < 0.22 ? '#451010' : '#651c1c';
        ctx.fillRect(x + px, y + py, 1, 1);
        setTileHeight(TextureIndex.NETHER_QUARTZ_ORE, px, py, 0.48);
        setTileRoughness(TextureIndex.NETHER_QUARTZ_ORE, px, py, 0.88);
      }
    }
    const crystals = [[5, 6, 5, 4], [19, 4, 6, 4], [13, 15, 6, 5], [22, 22, 5, 4], [6, 23, 5, 4]];
    for (const [cx, cy, cw, ch] of crystals) {
      for (let dy = 0; dy < ch; dy++) {
        for (let dx = 0; dx < cw; dx++) {
          const col = dx === 0 || dy === 0 ? '#ffffff' : dx === cw - 1 ? '#cbc6b8' : '#edeae0';
          ctx.fillStyle = col;
          ctx.fillRect(x + cx + dx, y + cy + dy, 1, 1);
          setTileHeight(TextureIndex.NETHER_QUARTZ_ORE, cx + dx, cy + dy, 0.78);
          setTileRoughness(TextureIndex.NETHER_QUARTZ_ORE, cx + dx, cy + dy, 0.22);
        }
      }
    }
  });

  // --- 54: LAVA ---
  drawTile(TextureIndex.LAVA, (ctx, x, y) => {
    fillTileRoughness(TextureIndex.LAVA, 0.25);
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
        setTileHeight(TextureIndex.LAVA, px, py, 0.4 + r * 0.25);
        const [er, eg, eb] = hexToRgb(col);
        setTileEmissive(TextureIndex.LAVA, px, py, er, eg, eb, 255);
      }
    }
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
    drawTile(tileIndex, (ctx, x, y) => {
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
  drawTile(TextureIndex.SEAGRASS, (ctx, x, y) => {
    ctx.clearRect(x, y, T, T);
    fillTileRoughness(TextureIndex.SEAGRASS, 0.85);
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

  drawTile(TextureIndex.KELP_TOP, (ctx, x, y) => {
    ctx.clearRect(x, y, T, T);
    fillTileRoughness(TextureIndex.KELP_TOP, 0.85);
    ctx.fillStyle = '#3f6516';
    ctx.fillRect(x + 14, y + 8, 4, 24);
    ctx.fillStyle = '#65a30d';
    ctx.fillRect(x + 11, y + 3, 10, 7);
    ctx.fillStyle = '#8ad11d';
    ctx.fillRect(x + 13, y + 4, 6, 5);
  });

  drawTile(TextureIndex.KELP_STEM, (ctx, x, y) => {
    ctx.clearRect(x, y, T, T);
    fillTileRoughness(TextureIndex.KELP_STEM, 0.85);
    ctx.fillStyle = '#3f6516';
    ctx.fillRect(x + 14, y, 4, 32);
    ctx.fillStyle = '#5c9122';
    ctx.fillRect(x + 16, y, 2, 32);
    ctx.fillRect(x + 8, y + 8, 6, 4);
    ctx.fillRect(x + 18, y + 20, 6, 4);
  });

  // --- 75..76: FARMLAND ---
  drawTile(TextureIndex.FARMLAND_TOP, (ctx, x, y) => {
    fillTileRoughness(TextureIndex.FARMLAND_TOP, 0.92);
    for (let py = 0; py < T; py++) {
      const furrow = py % 6 === 2 || py % 6 === 3;
      for (let px = 0; px < T; px++) {
        const r = rnd(px, py, 8811);
        const col = furrow ? '#2d190a' : r > 0.65 ? '#5d3b21' : '#4a2f1a';
        ctx.fillStyle = col;
        ctx.fillRect(x + px, y + py, 1, 1);
        setTileHeight(TextureIndex.FARMLAND_TOP, px, py, furrow ? 0.25 : 0.6);
      }
    }
  });
  drawTile(TextureIndex.FARMLAND_SIDE, (ctx, x, y) => {
    paintDirt(ctx, x, y, TextureIndex.FARMLAND_SIDE);
    ctx.fillStyle = '#4a2f1a';
    ctx.fillRect(x, y, T, 5);
    ctx.fillStyle = '#331e0e';
    ctx.fillRect(x, y + 5, T, 2);
  });

  // --- 79..82: FLORA ---
  drawTile(TextureIndex.SUGAR_CANE, (ctx, x, y) => {
    ctx.clearRect(x, y, T, T);
    fillTileRoughness(TextureIndex.SUGAR_CANE, 0.85);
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

  drawTile(TextureIndex.RED_MUSHROOM, (ctx, x, y) => {
    ctx.clearRect(x, y, T, T);
    fillTileRoughness(TextureIndex.RED_MUSHROOM, 0.82);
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

  drawTile(TextureIndex.BROWN_MUSHROOM, (ctx, x, y) => {
    ctx.clearRect(x, y, T, T);
    fillTileRoughness(TextureIndex.BROWN_MUSHROOM, 0.82);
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

  drawTile(TextureIndex.LILY_PAD, (ctx, x, y) => {
    ctx.clearRect(x, y, T, T);
    fillTileRoughness(TextureIndex.LILY_PAD, 0.78);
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
  drawTile(TextureIndex.ICE, (ctx, x, y) => {
    fillTileRoughness(TextureIndex.ICE, 0.14);
    for (let py = 0; py < T; py++) {
      for (let px = 0; px < T; px++) {
        const r = rnd(px, py, 8812);
        ctx.fillStyle = r > 0.76 ? '#bee7fa' : r < 0.24 ? '#72add0' : '#8ec6e6';
        ctx.fillRect(x + px, y + py, 1, 1);
        setTileHeight(TextureIndex.ICE, px, py, 0.5 + (r - 0.5) * 0.1);
      }
    }
    ctx.fillStyle = '#e4f6ff';
    ctx.fillRect(x + 4, y + 7, 10, 2);
    ctx.fillRect(x + 10, y + 9, 6, 2);
    ctx.fillRect(x + 17, y + 20, 10, 2);
  });

  // --- 86: END_STONE ---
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
  drawTile(TextureIndex.DEEPSLATE, (ctx, x, y) => paintStone(ctx, x, y, TextureIndex.DEEPSLATE, 210, true));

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
  drawTile(TextureIndex.RED_SAND, (ctx, x, y) => {
    for (let py = 0; py < T; py++) {
      for (let px = 0; px < T; px++) {
        const ripple = Math.sin(px * 0.35 + py * 0.25) * 0.14;
        const r = rnd(px, py, 1021) * 0.7 + ripple + 0.15;
        const col = r > 0.78 ? '#9c4b22' : r < 0.24 ? '#d47843' : '#ba5f2d';
        ctx.fillStyle = col;
        ctx.fillRect(x + px, y + py, 1, 1);
        setTileHeight(TextureIndex.RED_SAND, px, py, 0.5 + ripple * 0.5);
        setTileRoughness(TextureIndex.RED_SAND, px, py, 0.94);
      }
    }
  });

  // --- 104: TALL_GRASS ---
  drawTile(TextureIndex.TALL_GRASS, (ctx, x, y) => {
    ctx.clearRect(x, y, T, T);
    fillTileRoughness(TextureIndex.TALL_GRASS, 0.9);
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
  drawTile(TextureIndex.BLUE_ORCHID, (ctx, x, y) => {
    ctx.clearRect(x, y, T, T);
    fillTileRoughness(TextureIndex.BLUE_ORCHID, 0.88);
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
  drawTile(TextureIndex.PINK_BLOSSOM, (ctx, x, y) => {
    ctx.clearRect(x, y, T, T);
    fillTileRoughness(TextureIndex.PINK_BLOSSOM, 0.88);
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
  drawTile(TextureIndex.AMETHYST_CLUSTER, (ctx, x, y) => {
    ctx.clearRect(x, y, T, T);
    fillTileRoughness(TextureIndex.AMETHYST_CLUSTER, 0.14);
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
          setTileEmissive(TextureIndex.AMETHYST_CLUSTER, px, py, 165, 95, 235, 255);
          setTileHeight(TextureIndex.AMETHYST_CLUSTER, px, py, 0.82);
        }
      }
    }
  });

  // --- 108: AMETHYST_BLOCK ---
  drawTile(TextureIndex.AMETHYST_BLOCK, (ctx, x, y) => {
    fillTileRoughness(TextureIndex.AMETHYST_BLOCK, 0.16);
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
        setTileHeight(TextureIndex.AMETHYST_BLOCK, px, py, h);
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

  // --- 112: COPPER_ORE ---
  paintOre(TextureIndex.COPPER_ORE, '#f0946c', '#d16d45', '#3e9278', 112, 0.30, undefined, 0.88);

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
  drawTile(TextureIndex.BASALT_TOP, (ctx, x, y) => {
    fillTileRoughness(TextureIndex.BASALT_TOP, 0.8);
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
        setTileHeight(TextureIndex.BASALT_TOP, px, py, h);
      }
    }
  });
}
