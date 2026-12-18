import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';

import { Block } from '../src/world/BlockTypes';
import {
  ALL_SECTIONS_MASK,
  CHUNK_DEPTH,
  CHUNK_HEIGHT,
  CHUNK_VOLUME,
  CHUNK_WIDTH,
} from '../src/world/WorldConstants';
import {
  MESHER_FACES,
  extractNeighborBoundarySlabs,
  meshChunkData,
  meshChunkSections,
  type MeshGeometryBuffers,
} from '../src/world/ChunkMesher';
import {
  LOCAL_RELIGHT_RADIUS,
  MAX_LOCAL_RELIGHT_BAND_HEIGHT,
  MAX_SKYLIGHT_COL_SPAN,
  computeChunkLighting,
  computeLocalRelight,
  getBlockLightRGB,
  type NeighborChunkLightData,
} from '../src/world/VoxelLighting';
import { resolveWorkerMeshLighting, type ChunkWorkerRequest } from '../src/world/ChunkWorker';
import { World } from '../src/world/World';
import { TextureAtlas } from '../src/textures/TextureAtlas';
import { MenuClickAudio } from '../src/audio/MenuClickAudio';
import { MainMenu, resolveWorldSeedInput, type WorldSaveMetadata } from '../src/ui/MainMenu';
import { MenuWorldPreloader, isVirtualWorldId } from '../src/world/MenuWorldPreloader';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

function idx(x: number, y: number, z: number): number {
  return (y * CHUNK_DEPTH + z) * CHUNK_WIDTH + x;
}

function createMockElement(tag = 'div', id = '') {
  const classes = new Set<string>();
  const listeners = new Map<string, Set<Function>>();
  const children: any[] = [];
  let _textContent = '';

  const el: any = {
    id,
    tagName: tag.toUpperCase(),
    width: 16,
    height: 16,
    children,
    value: '',
    disabled: false,
    title: '',
    innerHTML: '',
    style: {},
    classList: {
      add: (...names: string[]) => names.forEach((n) => classes.add(n)),
      remove: (...names: string[]) => names.forEach((n) => classes.delete(n)),
      toggle: (name: string, force?: boolean) => {
        if (force === undefined) {
          if (classes.has(name)) {
            classes.delete(name);
            return false;
          }
          classes.add(name);
          return true;
        }
        if (force) classes.add(name);
        else classes.delete(name);
        return force;
      },
      contains: (name: string) => classes.has(name),
    },
    addEventListener(type: string, cb: Function) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(cb);
    },
    removeEventListener(type: string, cb: Function) {
      listeners.get(type)?.delete(cb);
    },
    dispatchEvent(ev: any) {
      for (const cb of [...(listeners.get(ev.type) || [])]) cb(ev);
      return true;
    },
    click() {
      el.dispatchEvent({ type: 'click', stopPropagation() {}, preventDefault() {} });
    },
    appendChild(child: any) {
      children.push(child);
      return child;
    },
    querySelectorAll() {
      return [];
    },
    querySelector() {
      return null;
    },
    getContext() {
      const baseCtx: Record<string, any> = {
        imageSmoothingEnabled: true,
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        globalAlpha: 1,
        createImageData(w = 16, h = 16) {
          return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
        },
        getImageData(_x = 0, _y = 0, w = 16, h = 16) {
          return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
        },
      };
      return new Proxy(baseCtx, {
        get(target, prop) {
          if (prop in target) return target[prop as string];
          return () => {};
        },
      });
    },
  };

  Object.defineProperty(el, 'textContent', {
    get: () => _textContent,
    set: (v: string) => {
      _textContent = String(v);
    },
    enumerable: true,
  });

  return el;
}

async function withMockEnv<T>(
  elements: Record<string, any>,
  storage: Record<string, string>,
  fn: (env: { emitWindowKey: (key: string) => void }) => T | Promise<T>
): Promise<T> {
  const prevWin = (globalThis as any).window;
  const prevDoc = (globalThis as any).document;
  const prevStorage = (globalThis as any).localStorage;
  const winListeners = new Map<string, Set<Function>>();

  (globalThis as any).window = {
    addEventListener(type: string, cb: Function) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type)!.add(cb);
    },
    setTimeout,
  };
  (globalThis as any).document = {
    activeElement: null,
    fullscreenElement: null,
    addEventListener() {},
    getElementById: (id: string) => elements[id] ?? null,
    createElement: (tag: string) => createMockElement(tag),
  };
  (globalThis as any).localStorage = {
    getItem: (k: string) => (k in storage ? storage[k] : null),
    setItem: (k: string, v: string) => {
      storage[k] = String(v);
    },
    removeItem: (k: string) => {
      delete storage[k];
    },
  };

  try {
    return await fn({
      emitWindowKey: (key: string) => {
        for (const cb of [...(winListeners.get('keydown') || [])]) {
          cb({ key, preventDefault() {} });
        }
      },
    });
  } finally {
    if (prevWin === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = prevWin;
    if (prevDoc === undefined) delete (globalThis as any).document;
    else (globalThis as any).document = prevDoc;
    if (prevStorage === undefined) delete (globalThis as any).localStorage;
    else (globalThis as any).localStorage = prevStorage;
  }
}

function findBlockFaceQuad(
  buf: MeshGeometryBuffers,
  bx: number,
  by: number,
  bz: number,
  faceIndex: number
): { relativeIndices: number[]; cornerLums: number[] } {
  const face = MESHER_FACES[faceIndex];
  const [fnx, fny, fnz] = face.norm;
  const [dx, dy, dz] = face.dir;
  const expectedPlane =
    dx !== 0 ? bx + (dx > 0 ? 1 : 0) : dy !== 0 ? by + (dy > 0 ? 1 : 0) : bz + (dz > 0 ? 1 : 0);

  const quadCount = buf.positions.length / 12;
  for (let q = 0; q < quadCount; q++) {
    const baseV = q * 4;
    const pOff = baseV * 3;
    if (
      buf.normals[pOff] !== fnx ||
      buf.normals[pOff + 1] !== fny ||
      buf.normals[pOff + 2] !== fnz
    ) {
      continue;
    }
    let matches = true;
    const cornerLums: number[] = [];
    for (let c = 0; c < 4; c++) {
      const vp = (baseV + c) * 3;
      const vx = buf.positions[vp];
      const vy = buf.positions[vp + 1];
      const vz = buf.positions[vp + 2];
      const planeCoord = dx !== 0 ? vx : dy !== 0 ? vy : vz;
      if (
        Math.abs(planeCoord - expectedPlane) > 1e-4 ||
        vx < bx - 1e-4 ||
        vx > bx + 1 + 1e-4 ||
        vy < by - 1e-4 ||
        vy > by + 1 + 1e-4 ||
        vz < bz - 1e-4 ||
        vz > bz + 1 + 1e-4
      ) {
        matches = false;
        break;
      }
      cornerLums.push(buf.colors[vp] + buf.colors[vp + 1] + buf.colors[vp + 2]);
    }
    if (!matches) continue;
    const iOff = q * 6;
    const relativeIndices = Array.from(buf.indices.subarray(iOff, iOff + 6), (vi) => vi - baseV);
    return { relativeIndices, cornerLums };
  }
  throw new Error(`Target face ${faceIndex} quad for (${bx},${by},${bz}) not found`);
}

function summarizeWaterQuads(buf: MeshGeometryBuffers | null) {
  if (!buf) return [];
  const quads: Array<{
    nx: number;
    ny: number;
    nz: number;
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    minZ: number;
    maxZ: number;
    depth: number;
    sky: number;
    blk: number;
    rgb: [number, number, number];
  }> = [];
  const quadCount = buf.positions.length / 12;
  for (let q = 0; q < quadCount; q++) {
    const v0 = q * 4;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let c = 0; c < 4; c++) {
      const p = (v0 + c) * 3;
      minX = Math.min(minX, buf.positions[p]);
      maxX = Math.max(maxX, buf.positions[p]);
      minY = Math.min(minY, buf.positions[p + 1]);
      maxY = Math.max(maxY, buf.positions[p + 1]);
      minZ = Math.min(minZ, buf.positions[p + 2]);
      maxZ = Math.max(maxZ, buf.positions[p + 2]);
    }
    quads.push({
      nx: buf.normals[v0 * 3],
      ny: buf.normals[v0 * 3 + 1],
      nz: buf.normals[v0 * 3 + 2],
      minX,
      maxX,
      minY,
      maxY,
      minZ,
      maxZ,
      depth: Math.round((buf.aWaterDepth?.[v0] ?? 0) * 1000) / 1000,
      sky: Math.round(buf.aLight[v0 * 2] * 15),
      blk: Math.round(buf.aLight[v0 * 2 + 1] * 15),
      rgb: [
        Math.round((buf.aBlockColor?.[v0 * 3] ?? 0) * 100) / 100,
        Math.round((buf.aBlockColor?.[v0 * 3 + 1] ?? 0) * 100) / 100,
        Math.round((buf.aBlockColor?.[v0 * 3 + 2] ?? 0) * 100) / 100,
      ],
    });
  }
  return quads;
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/^\s*\/\/.*$/gm, '');
}

function extractStaticRuntimeImports(source: string): string[] {
  const cleaned = stripComments(source);
  const specifiers: string[] = [];
  for (const match of cleaned.matchAll(/\bimport\s+([\s\S]*?)\s+from\s+['"]([^'"]+)['"]\s*;?/g)) {
    const clause = match[1].trim();
    const spec = match[2];
    if (/^type(?:\s+|\{|\*)/.test(clause)) continue;
    if (clause.startsWith('{') && clause.endsWith('}')) {
      const parts = clause
        .slice(1, -1)
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean);
      if (parts.length > 0 && parts.every((p) => /^type\s+/.test(p))) continue;
    }
    specifiers.push(spec);
  }
  return specifiers;
}

test('N7-1: ChunkMesher flips greedy solid quad diagonal indices consistently across all 6 face normals on single-corner AO', () => {
  const light = new Uint8Array(CHUNK_VOLUME).fill(0xf0);
  const biomes = new Uint8Array(256).fill(0);
  const bx = 8;
  const by = 40;
  const bz = 8;

  for (let f = 0; f < 6; f++) {
    const face = MESHER_FACES[f];
    for (let cIdx = 0; cIdx < 4; cIdx++) {
      const corner = face.corners[cIdx];
      const cx = face.dir[0] !== 0 ? bx + face.dir[0] : bx + (corner[0] === 1 ? 1 : -1);
      const cy = face.dir[1] !== 0 ? by + face.dir[1] : by + (corner[1] === 1 ? 1 : -1);
      const cz = face.dir[2] !== 0 ? bz + face.dir[2] : bz + (corner[2] === 1 ? 1 : -1);

      const data = new Uint8Array(CHUNK_VOLUME);
      data[idx(bx, by, bz)] = Block.STONE;
      data[idx(cx, cy, cz)] = Block.STONE;

      const mesh = meshChunkData(0, 0, data, light, biomes, undefined, { smoothLighting: true });
      assert.ok(mesh.solid, `Solid mesh expected for face ${f} corner ${cIdx}`);

      const { relativeIndices, cornerLums } = findBlockFaceQuad(mesh.solid, bx, by, bz, f);
      const expectedFlip = cIdx === 0 || cIdx === 2;
      assert.deepEqual(
        relativeIndices,
        expectedFlip ? [1, 2, 3, 1, 3, 0] : [0, 1, 2, 0, 2, 3],
        `AO diagonal flip mismatch for face ${f} corner ${cIdx}`
      );

      for (let k = 0; k < 4; k++) {
        if (k !== cIdx) {
          assert.ok(
            cornerLums[cIdx] < cornerLums[k] - 1e-3,
            `Occluded corner ${cIdx} should be darker than corner ${k} on face ${f}`
          );
        }
      }
    }
  }
});

test('N7-1: ChunkMesher greedy-merges horizontal water top/bottom faces with huge vertex reduction while preserving depth, light, RGB, and section parity', () => {
  const biomes = new Uint8Array(256).fill(0);
  const fullWater = new Uint8Array(CHUNK_VOLUME);
  const fullLight = new Uint8Array(CHUNK_VOLUME).fill(0xf0);
  for (let x = 0; x < CHUNK_WIDTH; x++) {
    for (let z = 0; z < CHUNK_DEPTH; z++) {
      for (let y = 50; y <= 62; y++) {
        fullWater[idx(x, y, z)] = Block.WATER;
      }
    }
  }
  const oceanNeighbors = extractNeighborBoundarySlabs({
    nx: fullWater,
    px: fullWater,
    nz: fullWater,
    pz: fullWater,
    nxLight: fullLight,
    pxLight: fullLight,
    nzLight: fullLight,
    pzLight: fullLight,
  });

  // 1. Uniform ocean chunk (solid stone floor at y=50, uniform 12-deep water y=51..62) -> single 4v/2t top surface quad
  const ocean = new Uint8Array(CHUNK_VOLUME);
  for (let x = 0; x < CHUNK_WIDTH; x++) {
    for (let z = 0; z < CHUNK_DEPTH; z++) {
      ocean[idx(x, 50, z)] = Block.STONE;
      for (let y = 51; y <= 62; y++) {
        ocean[idx(x, y, z)] = Block.WATER;
      }
    }
  }
  const oceanMesh = meshChunkData(0, 0, ocean, fullLight, biomes, oceanNeighbors, { seaLevel: 62 });
  assert.ok(oceanMesh.water);
  assert.equal(oceanMesh.water.positions.length / 3, 4, 'Uniform ocean top surface must merge to 4 vertices');
  assert.equal(oceanMesh.water.indices.length / 3, 2, 'Uniform ocean top surface must merge to 2 triangles');
  const oceanQuads = summarizeWaterQuads(oceanMesh.water);
  assert.equal(oceanQuads.length, 1);
  assert.equal(oceanQuads[0].ny, 1);
  assert.ok(Math.abs(oceanQuads[0].minY - 62.88) < 1e-4);
  assert.equal(oceanQuads[0].depth, 1);

  // 2. Floating 16x16 water sheet at y=40 (air below at y=39) merges both top PY and bottom NY into 8 vertices / 4 triangles
  const sheet = new Uint8Array(CHUNK_VOLUME);
  const sheetNb = new Uint8Array(CHUNK_VOLUME);
  for (let x = 0; x < CHUNK_WIDTH; x++) {
    for (let z = 0; z < CHUNK_DEPTH; z++) {
      sheet[idx(x, 40, z)] = Block.WATER;
      sheetNb[idx(x, 40, z)] = Block.WATER;
    }
  }
  const sheetNeighbors = extractNeighborBoundarySlabs({
    nx: sheetNb,
    px: sheetNb,
    nz: sheetNb,
    pz: sheetNb,
    nxLight: fullLight,
    pxLight: fullLight,
    nzLight: fullLight,
    pzLight: fullLight,
  });
  const sheetMesh = meshChunkData(0, 0, sheet, fullLight, biomes, sheetNeighbors, { seaLevel: 62 });
  assert.ok(sheetMesh.water);
  assert.equal(sheetMesh.water.positions.length / 3, 8, 'Floating 16x16 water sheet must emit 4 top + 4 bottom vertices');
  assert.equal(sheetMesh.water.indices.length / 3, 4, 'Floating 16x16 water sheet must emit 4 triangles');

  // 3. Shoreline depth gradient (60x reduction: 240 naive top quads -> 4 greedy strips) + meshChunkSections parity
  const shoreData = new Uint8Array(CHUNK_VOLUME);
  for (let x = 0; x < CHUNK_WIDTH; x++) {
    for (let z = 0; z < CHUNK_DEPTH; z++) {
      shoreData[idx(x, 20, z)] = Block.STONE;
      if (z === 0) {
        shoreData[idx(x, 30, z)] = Block.STONE; // solid shore wall
      } else if (z === 1 || z === 2) {
        shoreData[idx(x, 29, z)] = Block.STONE;
        shoreData[idx(x, 30, z)] = Block.WATER; // depth=1 (0.05 shore vs 0.12 shallow)
      } else if (z === 3) {
        shoreData[idx(x, 28, z)] = Block.STONE;
        shoreData[idx(x, 29, z)] = Block.WATER;
        shoreData[idx(x, 30, z)] = Block.WATER; // depth=2 (0.2)
      } else {
        for (let y = 21; y <= 30; y++) {
          shoreData[idx(x, y, z)] = Block.WATER; // depth=10 (1.0)
        }
      }
    }
  }

  const shoreRgb = new Uint16Array(CHUNK_VOLUME);
  const shoreLight = computeChunkLighting(shoreData, undefined, undefined, true, shoreRgb);
  const shoreFull = meshChunkData(0, 0, shoreData, shoreLight, biomes, undefined, {
    seaLevel: 30,
    rgbLight: shoreRgb,
  });
  const shoreSections = meshChunkSections(
    0,
    0,
    shoreData,
    shoreLight,
    biomes,
    undefined,
    { seaLevel: 30, rgbLight: shoreRgb },
    ALL_SECTIONS_MASK
  );

  assert.ok(shoreFull.water);
  const fullTopQuads = summarizeWaterQuads(shoreFull.water).filter((q) => q.ny === 1);
  assert.equal(fullTopQuads.length, 4, 'Shoreline gradient must greedy-merge into 4 top quads (vs 240 naive)');
  assert.deepEqual(
    fullTopQuads.map((q) => q.depth).sort((a, b) => a - b),
    [0.05, 0.12, 0.2, 1]
  );
  assert.ok(fullTopQuads.every((q) => Math.abs(q.minY - 30.88) < 1e-4));

  const sec1 = shoreSections.sections.find((s) => s.sectionIndex === 1);
  assert.ok(sec1?.water);
  assert.equal(sec1.water.positions.length, shoreFull.water.positions.length);
  assert.equal(sec1.water.indices.length, shoreFull.water.indices.length);
  assert.deepEqual(
    summarizeWaterQuads(sec1.water),
    summarizeWaterQuads(shoreFull.water),
    'meshChunkSections must match meshChunkData water quads exactly'
  );

  // 4. Submerged Sea Lantern preserves cyan RGB/blocklight split without bleeding into unlit zones
  shoreData[idx(8, 28, 13)] = Block.SEA_LANTERN;
  const litRgb = new Uint16Array(CHUNK_VOLUME);
  const litLight = computeChunkLighting(shoreData, undefined, undefined, true, litRgb);
  const litFull = meshChunkData(0, 0, shoreData, litLight, biomes, undefined, {
    seaLevel: 30,
    rgbLight: litRgb,
  });
  const litSections = meshChunkSections(
    0,
    0,
    shoreData,
    litLight,
    biomes,
    undefined,
    { seaLevel: 30, rgbLight: litRgb },
    ALL_SECTIONS_MASK
  );
  const litTopQuads = summarizeWaterQuads(litFull.water).filter((q) => q.ny === 1);
  assert.ok(litTopQuads.length < 240, `Lit shoreline water still reduces quads (${litTopQuads.length} < 240)`);
  assert.ok(
    litTopQuads.some((q) => q.blk > 0 && q.rgb[2] > q.rgb[0]),
    'Water quads above Sea Lantern must preserve cyan RGB blocklight attributes'
  );
  assert.ok(
    litTopQuads.some((q) => q.blk === 0),
    'Water quads outside Sea Lantern radius must remain blk === 0'
  );
  assert.deepEqual(
    summarizeWaterQuads(litSections.sections.find((s) => s.sectionIndex === 1)!.water),
    summarizeWaterQuads(litFull.water)
  );

  // 5. Sub-seaLevel (y < seaLevel - 2) retains 0.35 depth floor on shallow columns
  const deepSeaRes = meshChunkData(0, 0, shoreData, litLight, biomes, undefined, {
    seaLevel: 62,
    rgbLight: litRgb,
  });
  const deepFloorQuads = summarizeWaterQuads(deepSeaRes.water).filter((q) => q.ny === 1);
  assert.ok(deepFloorQuads.every((q) => q.depth >= 0.35));
});

test('N7-2: VoxelLighting 256-height audit, high-altitude cross-chunk propagation, and computeLocalRelight parity + fallback', () => {
  assert.equal(CHUNK_HEIGHT, 256);
  const vlSource = fs.readFileSync(path.join(REPO_ROOT, 'src', 'world', 'VoxelLighting.ts'), 'utf8');
  assert.equal(/\b(128|2048|32768|41472)\b/.test(vlSource), false, 'VoxelLighting.ts must have zero stale 128-height constants/comments');
  assert.equal(LOCAL_RELIGHT_RADIUS, 16);
  assert.equal(MAX_SKYLIGHT_COL_SPAN, 32);
  assert.equal(MAX_LOCAL_RELIGHT_BAND_HEIGHT, 64);

  // 1. High-altitude (y = 210..254) sky + RGB Sea Lantern cross-chunk propagation using 4096-entry edge slabs
  const chunkA = new Uint8Array(CHUNK_VOLUME);
  const chunkB = new Uint8Array(CHUNK_VOLUME);
  for (let x = 0; x < CHUNK_WIDTH; x++) {
    for (let z = 0; z < CHUNK_DEPTH; z++) {
      chunkA[idx(x, 245, z)] = Block.STONE;
      chunkB[idx(x, 245, z)] = Block.STONE;
    }
  }
  chunkA[idx(15, 230, 8)] = Block.SEA_LANTERN;
  const rgbA = new Uint16Array(CHUNK_VOLUME);
  const lightA = computeChunkLighting(chunkA, undefined, undefined, true, rgbA);
  const slabA = extractNeighborBoundarySlabs({
    nx: chunkA,
    nxLight: lightA,
    nxRgbLight: rgbA,
  });
  assert.equal(slabA.nxEdge?.length, 4096);
  assert.equal(slabA.nxEdgeLight?.length, 4096);
  assert.equal(slabA.nxEdgeRgbLight?.length, 4096);

  const rgbB = new Uint16Array(CHUNK_VOLUME);
  const lightB = computeChunkLighting(chunkB, {
    nxEdge: slabA.nxEdge,
    nxEdgeLight: slabA.nxEdgeLight,
    nxEdgeRgbLight: slabA.nxEdgeRgbLight,
  }, undefined, true, rgbB);

  const borderIdx = idx(0, 230, 8);
  assert.equal(lightB[borderIdx] & 0xf, 14, 'Sea Lantern at x=15,y=230 must propagate blocklight 14 across x=0 of neighbor');
  const [slR, slG, slB] = getBlockLightRGB(Block.SEA_LANTERN);
  assert.equal((rgbB[borderIdx] >> 8) & 0xf, slR - 1);
  assert.equal((rgbB[borderIdx] >> 4) & 0xf, slG - 1);
  assert.equal(rgbB[borderIdx] & 0xf, slB - 1);
  assert.equal((lightB[idx(8, 250, 8)] >> 4) & 0xf, 15, 'High sky above y=245 roof must stay full skylight 15');

  // 2. computeLocalRelight parity across opaque, translucent, emissive RGB, Nether, and border-slab edits
  const assertEditParity = (
    label: string,
    setup: (data: Uint8Array, neighborData?: NeighborChunkLightData) => void,
    edit: { x: number; y: number; z: number; newBlock: Block },
    opts?: { hasSkyLight?: boolean; withNeighbor?: boolean; expectFallback?: boolean }
  ) => {
    const data = new Uint8Array(CHUNK_VOLUME);
    const nbFull = opts?.withNeighbor ? new Uint8Array(CHUNK_VOLUME) : undefined;
    const nbRgb = opts?.withNeighbor ? new Uint16Array(CHUNK_VOLUME) : undefined;
    const nbLight = opts?.withNeighbor ? new Uint8Array(CHUNK_VOLUME) : undefined;
    const neighborData: NeighborChunkLightData | undefined = opts?.withNeighbor
      ? { nx: nbFull, nxLight: nbLight, nxRgbLight: nbRgb }
      : undefined;

    setup(data, neighborData);
    if (opts?.withNeighbor && nbFull && nbLight && nbRgb) {
      computeChunkLighting(nbFull, undefined, nbLight, opts?.hasSkyLight ?? true, nbRgb);
    }

    const rgb = new Uint16Array(CHUNK_VOLUME);
    const light = computeChunkLighting(data, neighborData, undefined, opts?.hasSkyLight ?? true, rgb);

    const prevBlock = data[idx(edit.x, edit.y, edit.z)];
    data[idx(edit.x, edit.y, edit.z)] = edit.newBlock;

    const localRes = computeLocalRelight(data, light, rgb, {
      x: edit.x,
      y: edit.y,
      z: edit.z,
      prevBlock,
      newBlock: edit.newBlock,
      neighborData,
      hasSkyLight: opts?.hasSkyLight ?? true,
    });

    const fullRgb = new Uint16Array(CHUNK_VOLUME);
    const fullLight = computeChunkLighting(data, neighborData, undefined, opts?.hasSkyLight ?? true, fullRgb);

    if (opts?.expectFallback !== undefined) {
      assert.equal(localRes.usedFullFallback, opts.expectFallback, `${label}: unexpected fallback flag`);
    }
    assert.deepEqual(localRes.light, fullLight, `${label}: light buffer mismatch vs full computeChunkLighting`);
    assert.deepEqual(localRes.rgbLight, fullRgb, `${label}: rgbLight buffer mismatch vs full computeChunkLighting`);
    return localRes;
  };

  const buildRoofRoom = (d: Uint8Array) => {
    for (let x = 2; x <= 13; x++) {
      for (let z = 2; z <= 13; z++) {
        d[idx(x, 205, z)] = Block.STONE;
        d[idx(x, 220, z)] = Block.STONE;
      }
    }
  };
  const openHoleRes = assertEditParity(
    'Open skylight hole in high roof',
    buildRoofRoom,
    { x: 7, y: 220, z: 7, newBlock: Block.AIR },
    { expectFallback: false }
  );
  assert.ok(openHoleRes.changedSectionsMask !== 0);

  assertEditParity(
    'Close skylight hole in high roof',
    (d) => {
      buildRoofRoom(d);
      d[idx(7, 220, 7)] = Block.AIR;
    },
    { x: 7, y: 220, z: 7, newBlock: Block.STONE },
    { expectFallback: false }
  );

  assertEditParity(
    'Place Sea Lantern near existing Torch at y=212',
    (d) => {
      buildRoofRoom(d);
      d[idx(6, 212, 6)] = Block.TORCH;
    },
    { x: 9, y: 212, z: 6, newBlock: Block.SEA_LANTERN },
    { expectFallback: false }
  );
  assertEditParity(
    'Break Sea Lantern leaving overlapping Torch intact',
    (d) => {
      buildRoofRoom(d);
      d[idx(6, 212, 6)] = Block.TORCH;
      d[idx(9, 212, 6)] = Block.SEA_LANTERN;
    },
    { x: 9, y: 212, z: 6, newBlock: Block.AIR },
    { expectFallback: false }
  );

  assertEditParity(
    'Place Water block under open sky with nearby Redstone Torch',
    (d) => {
      for (let x = 0; x < 16; x++) for (let z = 0; z < 16; z++) d[idx(x, 60, z)] = Block.STONE;
      d[idx(5, 65, 5)] = Block.REDSTONE_TORCH;
    },
    { x: 7, y: 70, z: 7, newBlock: Block.WATER },
    { expectFallback: false }
  );
  assertEditParity(
    'Remove Oak Leaves in skylight column',
    (d) => {
      for (let x = 0; x < 16; x++) for (let z = 0; z < 16; z++) d[idx(x, 60, z)] = Block.STONE;
      d[idx(7, 72, 7)] = Block.OAK_LEAVES;
    },
    { x: 7, y: 72, z: 7, newBlock: Block.AIR },
    { expectFallback: false }
  );

  assertEditParity(
    'Nether Redstone Torch removal near chunk x=0 border',
    (d, nb) => {
      for (let x = 0; x < 16; x++) for (let z = 0; z < 16; z++) d[idx(x, 40, z)] = Block.NETHERRACK;
      d[idx(0, 42, 8)] = Block.REDSTONE_TORCH;
      if (nb?.nx) nb.nx[idx(15, 42, 6)] = Block.GLOWSTONE;
    },
    { x: 0, y: 42, z: 8, newBlock: Block.AIR },
    { hasSkyLight: false, withNeighbor: true, expectFallback: false }
  );

  const noopData = new Uint8Array(CHUNK_VOLUME);
  noopData[idx(4, 80, 4)] = Block.STONE;
  const noopRgb = new Uint16Array(CHUNK_VOLUME);
  const noopLight = computeChunkLighting(noopData, undefined, undefined, true, noopRgb);
  const noopRes = computeLocalRelight(noopData, noopLight, noopRgb, {
    x: 4,
    y: 80,
    z: 4,
    prevBlock: Block.STONE,
    newBlock: Block.STONE,
  });
  assert.equal(noopRes.usedFullFallback, false);
  assert.equal(noopRes.changedSectionsMask, 0);

  assertEditParity(
    'Deep vertical skylight shaft > 32 blocks triggers clean full fallback',
    (d) => {
      for (let x = 0; x < 16; x++) {
        for (let z = 0; z < 16; z++) {
          d[idx(x, 20, z)] = Block.STONE;
          d[idx(x, 80, z)] = Block.STONE;
        }
      }
    },
    { x: 8, y: 80, z: 8, newBlock: Block.AIR },
    { expectFallback: true }
  );

  const missingNbData = new Uint8Array(CHUNK_VOLUME);
  missingNbData[idx(4, 80, 4)] = Block.TORCH;
  const missingNbRes = computeLocalRelight(missingNbData, new Uint8Array(CHUNK_VOLUME), new Uint16Array(CHUNK_VOLUME), {
    x: 4,
    y: 80,
    z: 4,
    prevBlock: Block.AIR,
    newBlock: Block.TORCH,
    neighborData: { nxEdge: new Uint8Array(4096) },
  });
  assert.equal(missingNbRes.usedFullFallback, true);
});

test('N7-2: World.setBlock localized relight fast path, worker IPC metadata, setBlocksBatch fallback, and ChunkWorker.resolveWorkerMeshLighting', async () => {
  await withMockEnv({}, {}, () => {
    const atlas = new TextureAtlas();
    const world = new World(new THREE.Scene(), atlas, 2026, 'flat');
    try {
      world.generateImmediateSpawnArea(0, 0);
      const chunk = world.getChunk(0, 0)!;

      // Single-block high-altitude Sea Lantern edit inside chunk interior (8, 220, 8)
      assert.equal(world.setBlock(8, 220, 8, Block.SEA_LANTERN), true);
      assert.equal(chunk.isLightDirty, false);
      assert.equal(chunk.getBlockLight(8, 220, 8), 15);
      assert.equal(chunk.getBlockLight(9, 220, 8), 14);
      const [slR, slG, slB] = getBlockLightRGB(Block.SEA_LANTERN);
      const expectedRgbWord = ((slR & 0xf) << 8) | ((slG & 0xf) << 4) | (slB & 0xf);
      assert.equal(chunk.getRgbLightWord(8, 220, 8), expectedRgbWord);

      // Breaking back to AIR restores parity with full computeChunkLighting
      assert.equal(world.setBlock(8, 220, 8, Block.AIR), true);
      const expectedData = chunk.copyData();
      const expectedRgb = new Uint16Array(CHUNK_VOLUME);
      const expectedLight = computeChunkLighting(expectedData, undefined, undefined, true, expectedRgb);
      assert.deepEqual(chunk.copyLight(), expectedLight);
      assert.deepEqual(chunk.copyRgbLight(), expectedRgb);

      // ChunkWorker.resolveWorkerMeshLighting localized relight fast path
      const workerData = chunk.copyData();
      const workerLight = chunk.copyLight();
      const workerRgb = chunk.copyRgbLight();
      const prevAtTorch = workerData[idx(5, 190, 5)];
      workerData[idx(5, 190, 5)] = Block.TORCH;
      const workerRes = resolveWorkerMeshLighting({
        dimension: 'overworld',
        computeLight: true,
        data: workerData,
        light: workerLight,
        rgbLight: workerRgb,
        relightYRange: { minY: 190 - LOCAL_RELIGHT_RADIUS, maxY: 190 + LOCAL_RELIGHT_RADIUS },
        localRelight: {
          x: 5,
          y: 190,
          z: 5,
          prevBlock: prevAtTorch,
          newBlock: Block.TORCH,
        },
      });
      assert.ok((workerRes.changedSectionsMask & (1 << (190 >> 4))) !== 0);
      assert.equal(workerRes.light[idx(5, 190, 5)] & 0xf, 14);
      assert.equal(workerRes.light[idx(6, 190, 5)] & 0xf, 13);

      // Batch edit via setBlocksBatch cleanly updates lighting across multiple blocks
      const applied = world.setBlocksBatch([
        { x: 4, y: 12, z: 4, block: Block.GLOWSTONE },
        { x: 6, y: 12, z: 4, block: Block.STONE },
      ]);
      assert.equal(applied, 2);
      assert.equal(chunk.getBlockLight(4, 12, 4), 15);
      assert.equal(chunk.isLightDirty, false);
    } finally {
      world.dispose();
    }

    // Worker-backed World forwards localRelight & relightYRange on single-block edit and drops on batch edit
    const posted: ChunkWorkerRequest[] = [];
    const fakeWorker: any = {
      onmessage: null,
      onerror: null,
      postMessage(msg: ChunkWorkerRequest) {
        posted.push(msg);
      },
      terminate() {},
    };
    const workerWorld = new World(new THREE.Scene(), atlas, 2026, 'flat', {
      existingWorkers: [fakeWorker],
    });
    try {
      workerWorld.generateImmediateSpawnArea(0, 0);
      workerWorld.setBlock(8, 200, 8, Block.TORCH, { deferMesh: true });
      workerWorld.updateAroundPlayer(8, 8, 0.3);
      const localReq = posted.find(
        (m): m is Extract<ChunkWorkerRequest, { type: 'meshSections' }> =>
          m.type === 'meshSections' && m.cx === 0 && m.cz === 0 && Boolean(m.localRelight)
      );
      assert.ok(localReq, 'Single-block setBlock should dispatch localized relight metadata to ChunkWorker');
      assert.deepEqual(localReq.relightYRange, {
        minY: 200 - LOCAL_RELIGHT_RADIUS,
        maxY: 200 + LOCAL_RELIGHT_RADIUS,
      });
      assert.equal(localReq.localRelight?.newBlock, Block.TORCH);
    } finally {
      workerWorld.dispose();
    }
  });
});

test('N7-3: resolveWorldSeedInput, MainMenu __create_preview__ prewarm lifecycle, and MenuWorldPreloader (seed, worldType) handoff', async () => {
  // 1. Pure seed helper
  assert.equal(resolveWorldSeedInput('', 4242), 4242);
  assert.equal(resolveWorldSeedInput('   ', 4242), 4242);
  assert.equal(resolveWorldSeedInput(' 2026 ', 99), 2026);
  assert.equal(resolveWorldSeedInput('-77', 99), -77);
  const strSeedA = resolveWorldSeedInput('Horizon', 99);
  const strSeedB = resolveWorldSeedInput('Horizon', 99);
  assert.equal(strSeedA, strSeedB);
  assert.ok(Number.isInteger(strSeedA) && strSeedA >= 0);

  assert.equal(isVirtualWorldId('__create_preview__'), true);
  assert.equal(isVirtualWorldId('__default_preview__'), true);
  assert.equal(isVirtualWorldId('__bench__'), true);
  assert.equal(isVirtualWorldId('__coop_guest__'), true);
  assert.equal(isVirtualWorldId('__v1_milestone__'), true);
  assert.equal(isVirtualWorldId('world_123456'), false);

  // 2. MainMenu Create-New-World preview hints & blank seed reuse
  const elements: Record<string, any> = {
    'title-screen': createMockElement('div', 'title-screen'),
    'splash-text': createMockElement('div', 'splash-text'),
    'world-select-screen': createMockElement('div', 'world-select-screen'),
    'world-list': createMockElement('div', 'world-list'),
    'create-world-screen': createMockElement('div', 'create-world-screen'),
    'options-screen': createMockElement('div', 'options-screen'),
    'controls-screen': createMockElement('div', 'controls-screen'),
    'create-new-world-btn': createMockElement('button', 'create-new-world-btn'),
    'gamemode-toggle-btn': createMockElement('button', 'gamemode-toggle-btn'),
    'gamemode-hint': createMockElement('div', 'gamemode-hint'),
    'worldtype-toggle-btn': createMockElement('button', 'worldtype-toggle-btn'),
    'cancel-create-world-btn': createMockElement('button', 'cancel-create-world-btn'),
    'confirm-create-world-btn': createMockElement('button', 'confirm-create-world-btn'),
    'new-world-name': createMockElement('input', 'new-world-name'),
    'new-world-seed': createMockElement('input', 'new-world-seed'),
  };
  elements['create-world-screen'].classList.add('hidden');
  elements['world-select-screen'].classList.add('hidden');

  const storage: Record<string, string> = {};
  const hints: WorldSaveMetadata[] = [];
  const launched: WorldSaveMetadata[] = [];

  await withMockEnv(elements, storage, async ({ emitWindowKey }) => {
    const menu = new MainMenu(new MenuClickAudio());
    menu.onPreloadHint = (meta) => hints.push(meta);
    menu.onStartWorld = (meta) => {
      launched.push(meta);
    };

    elements['new-world-seed'].value = '99999';
    elements['create-new-world-btn'].click();
    assert.equal(elements['new-world-seed'].value, '');
    assert.equal(elements['create-world-screen'].classList.contains('hidden'), false);
    assert.equal(hints.length, 1);
    assert.equal(hints[0].id, '__create_preview__');
    assert.equal(hints[0].isNewWorld, true);
    const draftedSeed = hints[0].seed;

    elements['worldtype-toggle-btn'].click(); // default -> flat
    elements['gamemode-toggle-btn'].click(); // survival -> creative
    await new Promise((r) => setTimeout(r, 230));
    assert.equal(hints.length, 2);
    assert.equal(hints[1].id, '__create_preview__');
    assert.equal(hints[1].seed, draftedSeed);
    assert.equal(hints[1].worldType, 'flat');
    assert.equal(hints[1].gameMode, 'creative');

    elements['new-world-seed'].value = 'Horizon';
    elements['new-world-seed'].dispatchEvent({ type: 'input' });
    await new Promise((r) => setTimeout(r, 230));
    assert.equal(hints.length, 3);
    assert.equal(hints[2].id, '__create_preview__');
    assert.equal(hints[2].seed, resolveWorldSeedInput('Horizon', 0));

    elements['new-world-seed'].value = '';
    elements['confirm-create-world-btn'].click();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(launched.length, 1);
    assert.ok(launched[0].id.startsWith('world_'));
    assert.equal(launched[0].isNewWorld, true);
    assert.equal(launched[0].seed, draftedSeed);
    assert.equal(launched[0].worldType, 'flat');
    assert.equal(launched[0].gameMode, 'creative');

    elements['create-new-world-btn'].click();
    elements['new-world-seed'].value = 'CancelSeed';
    elements['new-world-seed'].dispatchEvent({ type: 'input' });
    elements['cancel-create-world-btn'].click();
    const hintsAfterBtnCancel = hints.length;
    await new Promise((r) => setTimeout(r, 230));
    assert.equal(hints.length, hintsAfterBtnCancel, 'Cancel button must clear pending debounced preload hint');

    elements['create-new-world-btn'].click();
    elements['new-world-seed'].value = 'EscSeed';
    elements['new-world-seed'].dispatchEvent({ type: 'input' });
    emitWindowKey('Escape');
    const hintsAfterEsc = hints.length;
    await new Promise((r) => setTimeout(r, 230));
    assert.equal(hints.length, hintsAfterEsc, 'Escape key must clear pending debounced preload hint');
  });

  // 3. MenuWorldPreloader caches '__create_preview__' by (seed, worldType) and hands off to new world_<ts>
  await withMockEnv({}, {}, async () => {
    const atlas = new TextureAtlas();
    const titleWorld = new World(new THREE.Scene(), atlas, 2026, 'default');
    titleWorld.generateImmediateSpawnArea(0, 0);

    const preloader = new MenuWorldPreloader({
      getActiveWorld: () => titleWorld,
      isInGame: () => false,
      isTitleVistaRevealed: () => true,
      isPureTitleWorld: () => true,
      getConfiguredRenderDistance: () => 4,
      getSmoothLighting: () => true,
      loadWorldState: async () => null,
    });

    try {
      const previewMeta: WorldSaveMetadata = {
        id: '__create_preview__',
        name: 'New World',
        seed: 8888,
        gameMode: 'survival',
        worldType: 'flat',
        lastPlayed: 0,
        isNewWorld: true,
      };
      preloader.scheduleCandidate(previewMeta, 0);
      for (let i = 0; i < 60 && preloader.getStats().prewarmedChunkCount < 9; i++) {
        await new Promise((r) => setTimeout(r, 15));
      }
      assert.equal(preloader.getStats().prewarmedChunkCount, 9);

      preloader.scheduleCandidate({ ...previewMeta, gameMode: 'creative' }, 0);
      assert.equal(preloader.getStats().prewarmedChunkCount, 9);

      assert.equal(
        preloader.consumePrewarmedChunks(
          { id: '__bench__', name: 'Bench', seed: 8888, gameMode: 'creative', worldType: 'flat', lastPlayed: 0 },
          null
        ).chunks.length,
        0
      );
      assert.equal(
        preloader.consumePrewarmedChunks(
          { id: 'world_mismatch', name: 'Other', seed: 9999, gameMode: 'creative', worldType: 'flat', lastPlayed: Date.now(), isNewWorld: true },
          null
        ).chunks.length,
        0
      );

      const launchMeta: WorldSaveMetadata = {
        id: 'world_1777777777777',
        name: 'Flat Test',
        seed: 8888,
        gameMode: 'creative',
        worldType: 'flat',
        lastPlayed: Date.now(),
        isNewWorld: true,
      };
      const consumed = preloader.consumePrewarmedChunks(launchMeta, null);
      assert.equal(consumed.chunks.length, 9);

      const destWorld = new World(new THREE.Scene(), atlas, 8888, 'flat');
      assert.equal(destWorld.adoptPrewarmedChunks(consumed.chunks), 9);
      assert.equal(destWorld.countMountedChunksInRadius(0, 0, 1), 9);
      destWorld.dispose();
    } finally {
      preloader.dispose();
      titleWorld.dispose();
    }
  });
});

test('N7-3: MainMenu boot-shell isolation and GameEngine zero dynamic import() remain intact', () => {
  const mainMenuPath = path.join(REPO_ROOT, 'src', 'ui', 'MainMenu.ts');
  const mainMenuImports = extractStaticRuntimeImports(fs.readFileSync(mainMenuPath, 'utf8'));
  assert.equal(
    mainMenuImports.some((s) => s === 'three' || s.startsWith('three/')),
    false,
    'MainMenu.ts must never import three'
  );
  for (const forbidden of [
    '../world/World',
    '../world/TerrainGenerator',
    '../world/ChunkMesher',
    '../world/ChunkWorker',
    '../world/VoxelLighting',
    '../world/BlockTypes',
    '../GameEngine',
  ]) {
    assert.equal(
      mainMenuImports.includes(forbidden),
      false,
      `MainMenu.ts boot shell must not import ${forbidden}`
    );
  }

  const gameEngineSrc = stripComments(
    fs.readFileSync(path.join(REPO_ROOT, 'src', 'GameEngine.ts'), 'utf8')
  );
  assert.equal(/\bimport\s*\(/.test(gameEngineSrc), false, 'GameEngine.ts must keep zero dynamic import() calls');
});
