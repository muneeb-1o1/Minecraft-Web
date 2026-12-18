import * as THREE from 'three';
import { Block } from './BlockTypes';
import { TerrainGenerator } from './TerrainGenerator';
import { computeChunkLighting, NeighborChunkLightData } from './VoxelLighting';
import {
  CHUNK_WIDTH,
  CHUNK_HEIGHT,
  CHUNK_DEPTH,
  CHUNK_VOLUME,
  CHUNK_COLUMN_AREA,
  SECTION_HEIGHT,
  SECTION_VOLUME,
  SECTIONS_PER_CHUNK,
  ALL_SECTIONS_MASK
} from './WorldConstants';
import {
  meshChunkData,
  meshChunkSections,
  ChunkMeshResult,
  ChunkSectionsMeshResult,
  MeshGeometryBuffers,
  NeighborMeshData
} from './ChunkMesher';

// Face directions: PX=0, NX=1, PY=2, NY=3, PZ=4, NZ=5
export const FACES = [
  { dir: [1, 0, 0], norm: [1, 0, 0], light: 0.78, corners: [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]] }, // PX
  { dir: [-1, 0, 0], norm: [-1, 0, 0], light: 0.78, corners: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]] }, // NX
  { dir: [0, 1, 0], norm: [0, 1, 0], light: 1.0, corners: [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]] }, // PY (Top)
  { dir: [0, -1, 0], norm: [0, -1, 0], light: 0.56, corners: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]] }, // NY (Bottom)
  { dir: [0, 0, 1], norm: [0, 0, 1], light: 0.88, corners: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]] }, // PZ
  { dir: [0, 0, -1], norm: [0, 0, -1], light: 0.88, corners: [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]] } // NZ
] as const;

export {
  CHUNK_WIDTH,
  CHUNK_HEIGHT,
  CHUNK_DEPTH,
  CHUNK_VOLUME,
  CHUNK_COLUMN_AREA,
  SECTION_HEIGHT,
  SECTION_VOLUME,
  SECTIONS_PER_CHUNK,
  ALL_SECTIONS_MASK
} from './WorldConstants';

const lightingDataScratch = new Uint8Array(CHUNK_VOLUME);
const lightingOutScratch = new Uint8Array(CHUNK_VOLUME);
const lightingRgbScratch = new Uint16Array(CHUNK_VOLUME);

export interface ChunkSparseMemoryStats {
  blockSections: number;
  lightSections: number;
  rgbLightSections: number;
  allocatedBytes: number;
  hasMaterializedFallback: boolean;
}

export class Chunk {
  public static readonly SECTION_HEIGHT = SECTION_HEIGHT;
  public static readonly SECTION_VOLUME = SECTION_VOLUME;
  public static readonly SECTIONS_PER_CHUNK = SECTIONS_PER_CHUNK;

  public chunkX: number;
  public chunkZ: number;
  public worldX: number;
  public worldZ: number;
  public biomes: Uint8Array;

  private sectionBlocks: (Uint8Array | null)[] = new Array(SECTIONS_PER_CHUNK).fill(null);
  private sectionLight: (Uint8Array | null)[] = new Array(SECTIONS_PER_CHUNK).fill(null);
  private sectionDefaultLight: Uint8Array = new Uint8Array(SECTIONS_PER_CHUNK).fill(0xf0);
  private sectionRgbLight: (Uint16Array | null)[] = new Array(SECTIONS_PER_CHUNK).fill(null);

  private legacyData: Uint8Array | null = null;
  private legacyLight: Uint8Array | null = null;
  private legacyRgbLight: Uint16Array | null = null;

  public sectionSolidMeshes: (THREE.Mesh | null)[] = new Array(SECTIONS_PER_CHUNK).fill(null);
  public sectionCutoutMeshes: (THREE.Mesh | null)[] = new Array(SECTIONS_PER_CHUNK).fill(null);
  public sectionWaterMeshes: (THREE.Mesh | null)[] = new Array(SECTIONS_PER_CHUNK).fill(null);
  public sectionTorchPositions: THREE.Vector3[][] = Array.from({ length: SECTIONS_PER_CHUNK }, () => []);
  public dirtySectionsMask: number = ALL_SECTIONS_MASK;

  public isDirty: boolean = true;
  public isLightDirty: boolean = true;
  public isModified: boolean = false;
  public isMeshing: boolean = false;
  public meshVersion: number = 0;
  public torchPositions: THREE.Vector3[] = [];
  private spawnerCoords: [number, number, number][] = [];
  private spawnersDirty: boolean = true;

  constructor(
    chunkX: number,
    chunkZ: number,
    data?: Uint8Array,
    biomes?: Uint8Array,
    light?: Uint8Array,
    rgbLight?: Uint16Array
  ) {
    this.chunkX = chunkX;
    this.chunkZ = chunkZ;
    this.worldX = chunkX * CHUNK_WIDTH;
    this.worldZ = chunkZ * CHUNK_DEPTH;
    this.biomes = biomes && biomes.length === CHUNK_COLUMN_AREA ? biomes : new Uint8Array(CHUNK_COLUMN_AREA);
    if (data && data.length === CHUNK_VOLUME) {
      this.loadData(data);
    }
    if (light && light.length === CHUNK_VOLUME) {
      this.loadLight(light);
      this.isLightDirty = false;
    } else {
      this.sectionDefaultLight.fill(0xf0);
      this.isLightDirty = true;
    }
    if (rgbLight && rgbLight.length === CHUNK_VOLUME) {
      this.loadRgbLight(rgbLight);
    }
  }

  /** Lazy flat-array compatibility view for legacy callers/tests; production paths use sparse helpers. */
  public get data(): Uint8Array {
    if (!this.legacyData) {
      this.legacyData = this.copyData();
    }
    return this.legacyData;
  }

  public set data(arr: Uint8Array) {
    if (arr && arr.length === CHUNK_VOLUME) {
      this.loadData(arr);
    }
  }

  public get light(): Uint8Array {
    if (!this.legacyLight) {
      this.legacyLight = this.copyLight();
    }
    return this.legacyLight;
  }

  public set light(arr: Uint8Array) {
    if (arr && arr.length === CHUNK_VOLUME) {
      this.loadLight(arr);
    }
  }

  public get rgbLight(): Uint16Array {
    if (!this.legacyRgbLight) {
      this.legacyRgbLight = this.copyRgbLight();
    }
    return this.legacyRgbLight;
  }

  public set rgbLight(arr: Uint16Array) {
    if (arr && arr.length === CHUNK_VOLUME) {
      this.loadRgbLight(arr);
    }
  }

  public loadData(src: Uint8Array): void {
    if (src.length !== CHUNK_VOLUME) return;
    this.legacyData = null;
    this.spawnersDirty = true;
    for (let s = 0; s < SECTIONS_PER_CHUNK; s++) {
      const start = s * SECTION_VOLUME;
      const end = start + SECTION_VOLUME;
      let nonEmpty = false;
      for (let i = start; i < end; i++) {
        if (src[i] !== 0) {
          nonEmpty = true;
          break;
        }
      }
      this.sectionBlocks[s] = nonEmpty ? src.slice(start, end) : null;
    }
  }

  public loadLight(src: Uint8Array): void {
    if (src.length !== CHUNK_VOLUME) return;
    this.legacyLight = null;
    for (let s = 0; s < SECTIONS_PER_CHUNK; s++) {
      const start = s * SECTION_VOLUME;
      const end = start + SECTION_VOLUME;
      const first = src[start];
      let uniform = true;
      for (let i = start + 1; i < end; i++) {
        if (src[i] !== first) {
          uniform = false;
          break;
        }
      }
      this.sectionDefaultLight[s] = first;
      this.sectionLight[s] = uniform ? null : src.slice(start, end);
    }
  }

  public loadRgbLight(src: Uint16Array): void {
    if (src.length !== CHUNK_VOLUME) return;
    this.legacyRgbLight = null;
    for (let s = 0; s < SECTIONS_PER_CHUNK; s++) {
      const start = s * SECTION_VOLUME;
      const end = start + SECTION_VOLUME;
      let nonZero = false;
      for (let i = start; i < end; i++) {
        if (src[i] !== 0) {
          nonZero = true;
          break;
        }
      }
      this.sectionRgbLight[s] = nonZero ? src.slice(start, end) : null;
    }
  }

  public copyData(dst?: Uint8Array): Uint8Array {
    const hasDst = Boolean(dst && dst.length === CHUNK_VOLUME);
    const out = hasDst ? dst! : new Uint8Array(CHUNK_VOLUME);
    if (this.legacyData) {
      out.set(this.legacyData);
      return out;
    }
    for (let s = 0; s < SECTIONS_PER_CHUNK; s++) {
      const start = s * SECTION_VOLUME;
      const sec = this.sectionBlocks[s];
      if (sec) {
        out.set(sec, start);
      } else if (hasDst) {
        out.fill(0, start, start + SECTION_VOLUME);
      }
    }
    return out;
  }

  public copyLight(dst?: Uint8Array): Uint8Array {
    const out = dst && dst.length === CHUNK_VOLUME ? dst : new Uint8Array(CHUNK_VOLUME);
    if (this.legacyLight) {
      out.set(this.legacyLight);
      return out;
    }
    for (let s = 0; s < SECTIONS_PER_CHUNK; s++) {
      const start = s * SECTION_VOLUME;
      const sec = this.sectionLight[s];
      if (sec) {
        out.set(sec, start);
      } else {
        out.fill(this.sectionDefaultLight[s], start, start + SECTION_VOLUME);
      }
    }
    return out;
  }

  public copyRgbLight(dst?: Uint16Array): Uint16Array {
    const hasDst = Boolean(dst && dst.length === CHUNK_VOLUME);
    const out = hasDst ? dst! : new Uint16Array(CHUNK_VOLUME);
    if (this.legacyRgbLight) {
      out.set(this.legacyRgbLight);
      return out;
    }
    for (let s = 0; s < SECTIONS_PER_CHUNK; s++) {
      const start = s * SECTION_VOLUME;
      const sec = this.sectionRgbLight[s];
      if (sec) {
        out.set(sec, start);
      } else if (hasDst) {
        out.fill(0, start, start + SECTION_VOLUME);
      }
    }
    return out;
  }

  public getBlockAtIndex(idx: number): Block {
    if (idx < 0 || idx >= CHUNK_VOLUME) return Block.AIR;
    if (this.legacyData) return this.legacyData[idx] as Block;
    const sec = this.sectionBlocks[idx >> 12];
    return sec ? (sec[idx & 0xfff] as Block) : Block.AIR;
  }

  public setBlockRawAtIndex(idx: number, block: Block): boolean {
    if (idx < 0 || idx >= CHUNK_VOLUME) return false;
    const prev = this.getBlockAtIndex(idx);
    if (prev === block) return false;
    if (prev === Block.SPAWNER || block === Block.SPAWNER) {
      this.spawnersDirty = true;
    }
    if (this.legacyData) {
      this.legacyData[idx] = block;
    }
    const s = idx >> 12;
    let sec = this.sectionBlocks[s];
    if (!sec) {
      sec = new Uint8Array(SECTION_VOLUME);
      this.sectionBlocks[s] = sec;
    }
    sec[idx & 0xfff] = block;
    return true;
  }

  public isBlockSectionAllocated(sectionIndex: number): boolean {
    if (sectionIndex < 0 || sectionIndex >= SECTIONS_PER_CHUNK) return false;
    return this.legacyData !== null || this.sectionBlocks[sectionIndex] !== null;
  }

  public compactSections(): void {
    if (this.legacyData) {
      this.loadData(this.legacyData);
    } else {
      for (let s = 0; s < SECTIONS_PER_CHUNK; s++) {
        const sec = this.sectionBlocks[s];
        if (!sec) continue;
        let nonZero = false;
        for (let i = 0; i < sec.length; i++) {
          if (sec[i] !== 0) {
            nonZero = true;
            break;
          }
        }
        if (!nonZero) this.sectionBlocks[s] = null;
      }
    }
    if (this.legacyLight) {
      this.loadLight(this.legacyLight);
    } else {
      for (let s = 0; s < SECTIONS_PER_CHUNK; s++) {
        const sec = this.sectionLight[s];
        if (!sec) continue;
        const first = sec[0];
        let uniform = true;
        for (let i = 1; i < sec.length; i++) {
          if (sec[i] !== first) {
            uniform = false;
            break;
          }
        }
        if (uniform) {
          this.sectionDefaultLight[s] = first;
          this.sectionLight[s] = null;
        }
      }
    }
    if (this.legacyRgbLight) {
      this.loadRgbLight(this.legacyRgbLight);
    } else {
      for (let s = 0; s < SECTIONS_PER_CHUNK; s++) {
        const sec = this.sectionRgbLight[s];
        if (!sec) continue;
        let nonZero = false;
        for (let i = 0; i < sec.length; i++) {
          if (sec[i] !== 0) {
            nonZero = true;
            break;
          }
        }
        if (!nonZero) this.sectionRgbLight[s] = null;
      }
    }
  }

  public getSparseMemoryStats(): ChunkSparseMemoryStats {
    let blockSections = 0;
    let lightSections = 0;
    let rgbLightSections = 0;
    for (let s = 0; s < SECTIONS_PER_CHUNK; s++) {
      if (this.sectionBlocks[s]) blockSections++;
      if (this.sectionLight[s]) lightSections++;
      if (this.sectionRgbLight[s]) rgbLightSections++;
    }
    const sparseBytes =
      blockSections * SECTION_VOLUME +
      lightSections * SECTION_VOLUME +
      rgbLightSections * SECTION_VOLUME * 2;
    const legacyBytes =
      (this.legacyData ? CHUNK_VOLUME : 0) +
      (this.legacyLight ? CHUNK_VOLUME : 0) +
      (this.legacyRgbLight ? CHUNK_VOLUME * 2 : 0);
    return {
      blockSections,
      lightSections,
      rgbLightSections,
      allocatedBytes: sparseBytes + legacyBytes,
      hasMaterializedFallback: Boolean(this.legacyData || this.legacyLight || this.legacyRgbLight)
    };
  }

  public extractNeighborEdgeInto(out: NeighborMeshData, dir: 'nx' | 'px' | 'nz' | 'pz'): void {
    const isX = dir === 'nx' || dir === 'px';
    const sliceCoord = dir === 'nx' || dir === 'nz' ? 15 : 0;
    const edgeLen = CHUNK_HEIGHT * (isX ? CHUNK_DEPTH : CHUNK_WIDTH);

    const blocksEdge = new Uint8Array(edgeLen);
    const lightEdge = new Uint8Array(edgeLen);
    const rgbEdge = new Uint16Array(edgeLen);
    const biomeEdge = new Uint8Array(isX ? CHUNK_DEPTH : CHUNK_WIDTH);

    if (isX) {
      for (let z = 0; z < CHUNK_DEPTH; z++) {
        biomeEdge[z] = this.biomes[z * CHUNK_WIDTH + sliceCoord];
      }
      for (let s = 0; s < SECTIONS_PER_CHUNK; s++) {
        const yOff = s * SECTION_HEIGHT;
        const bSec = this.sectionBlocks[s];
        const lSec = this.sectionLight[s];
        const rSec = this.sectionRgbLight[s];
        const defLight = this.sectionDefaultLight[s];

        if (this.legacyData || bSec) {
          const src = this.legacyData ?? bSec!;
          const baseOff = this.legacyData ? yOff * CHUNK_COLUMN_AREA : 0;
          for (let ly = 0; ly < SECTION_HEIGHT; ly++) {
            const y = yOff + ly;
            const rowBase = baseOff + ly * CHUNK_COLUMN_AREA + sliceCoord;
            for (let z = 0; z < CHUNK_DEPTH; z++) {
              blocksEdge[z * CHUNK_HEIGHT + y] = src[rowBase + z * CHUNK_WIDTH];
            }
          }
        }

        if (this.legacyLight || lSec) {
          const src = this.legacyLight ?? lSec!;
          const baseOff = this.legacyLight ? yOff * CHUNK_COLUMN_AREA : 0;
          for (let ly = 0; ly < SECTION_HEIGHT; ly++) {
            const y = yOff + ly;
            const rowBase = baseOff + ly * CHUNK_COLUMN_AREA + sliceCoord;
            for (let z = 0; z < CHUNK_DEPTH; z++) {
              lightEdge[z * CHUNK_HEIGHT + y] = src[rowBase + z * CHUNK_WIDTH];
            }
          }
        } else {
          for (let z = 0; z < CHUNK_DEPTH; z++) {
            lightEdge.fill(defLight, z * CHUNK_HEIGHT + yOff, z * CHUNK_HEIGHT + yOff + SECTION_HEIGHT);
          }
        }

        if (this.legacyRgbLight || rSec) {
          const src = this.legacyRgbLight ?? rSec!;
          const baseOff = this.legacyRgbLight ? yOff * CHUNK_COLUMN_AREA : 0;
          for (let ly = 0; ly < SECTION_HEIGHT; ly++) {
            const y = yOff + ly;
            const rowBase = baseOff + ly * CHUNK_COLUMN_AREA + sliceCoord;
            for (let z = 0; z < CHUNK_DEPTH; z++) {
              rgbEdge[z * CHUNK_HEIGHT + y] = src[rowBase + z * CHUNK_WIDTH];
            }
          }
        }
      }
    } else {
      const rowOffset = sliceCoord * CHUNK_WIDTH;
      for (let x = 0; x < CHUNK_WIDTH; x++) {
        biomeEdge[x] = this.biomes[rowOffset + x];
      }
      for (let s = 0; s < SECTIONS_PER_CHUNK; s++) {
        const yOff = s * SECTION_HEIGHT;
        const bSec = this.sectionBlocks[s];
        const lSec = this.sectionLight[s];
        const rSec = this.sectionRgbLight[s];
        const defLight = this.sectionDefaultLight[s];

        if (this.legacyData || bSec) {
          const src = this.legacyData ?? bSec!;
          const baseOff = this.legacyData ? yOff * CHUNK_COLUMN_AREA : 0;
          for (let ly = 0; ly < SECTION_HEIGHT; ly++) {
            const y = yOff + ly;
            const rowBase = baseOff + ly * CHUNK_COLUMN_AREA + rowOffset;
            for (let x = 0; x < CHUNK_WIDTH; x++) {
              blocksEdge[x * CHUNK_HEIGHT + y] = src[rowBase + x];
            }
          }
        }

        if (this.legacyLight || lSec) {
          const src = this.legacyLight ?? lSec!;
          const baseOff = this.legacyLight ? yOff * CHUNK_COLUMN_AREA : 0;
          for (let ly = 0; ly < SECTION_HEIGHT; ly++) {
            const y = yOff + ly;
            const rowBase = baseOff + ly * CHUNK_COLUMN_AREA + rowOffset;
            for (let x = 0; x < CHUNK_WIDTH; x++) {
              lightEdge[x * CHUNK_HEIGHT + y] = src[rowBase + x];
            }
          }
        } else {
          for (let x = 0; x < CHUNK_WIDTH; x++) {
            lightEdge.fill(defLight, x * CHUNK_HEIGHT + yOff, x * CHUNK_HEIGHT + yOff + SECTION_HEIGHT);
          }
        }

        if (this.legacyRgbLight || rSec) {
          const src = this.legacyRgbLight ?? rSec!;
          const baseOff = this.legacyRgbLight ? yOff * CHUNK_COLUMN_AREA : 0;
          for (let ly = 0; ly < SECTION_HEIGHT; ly++) {
            const y = yOff + ly;
            const rowBase = baseOff + ly * CHUNK_COLUMN_AREA + rowOffset;
            for (let x = 0; x < CHUNK_WIDTH; x++) {
              rgbEdge[x * CHUNK_HEIGHT + y] = src[rowBase + x];
            }
          }
        }
      }
    }

    if (dir === 'nx') {
      out.nxEdge = blocksEdge;
      out.nxEdgeLight = lightEdge;
      out.nxEdgeRgbLight = rgbEdge;
      out.nxEdgeBiomes = biomeEdge;
    } else if (dir === 'px') {
      out.pxEdge = blocksEdge;
      out.pxEdgeLight = lightEdge;
      out.pxEdgeRgbLight = rgbEdge;
      out.pxEdgeBiomes = biomeEdge;
    } else if (dir === 'nz') {
      out.nzEdge = blocksEdge;
      out.nzEdgeLight = lightEdge;
      out.nzEdgeRgbLight = rgbEdge;
      out.nzEdgeBiomes = biomeEdge;
    } else {
      out.pzEdge = blocksEdge;
      out.pzEdgeLight = lightEdge;
      out.pzEdgeRgbLight = rgbEdge;
      out.pzEdgeBiomes = biomeEdge;
    }
  }

  public get mesh(): THREE.Mesh | null {
    for (let s = 0; s < SECTIONS_PER_CHUNK; s++) {
      if (this.sectionSolidMeshes[s]) return this.sectionSolidMeshes[s];
    }
    return null;
  }

  public set mesh(m: THREE.Mesh | null) {
    this.sectionSolidMeshes[0] = m;
  }

  public get cutoutMesh(): THREE.Mesh | null {
    for (let s = 0; s < SECTIONS_PER_CHUNK; s++) {
      if (this.sectionCutoutMeshes[s]) return this.sectionCutoutMeshes[s];
    }
    return null;
  }

  public set cutoutMesh(m: THREE.Mesh | null) {
    this.sectionCutoutMeshes[0] = m;
  }

  public get waterMesh(): THREE.Mesh | null {
    for (let s = 0; s < SECTIONS_PER_CHUNK; s++) {
      if (this.sectionWaterMeshes[s]) return this.sectionWaterMeshes[s];
    }
    return null;
  }

  public set waterMesh(m: THREE.Mesh | null) {
    this.sectionWaterMeshes[0] = m;
  }

  public hasMountedMesh(): boolean {
    for (let s = 0; s < SECTIONS_PER_CHUNK; s++) {
      if (this.sectionSolidMeshes[s] || this.sectionCutoutMeshes[s] || this.sectionWaterMeshes[s]) {
        return true;
      }
    }
    return false;
  }

  public getActiveSectionCount(): number {
    let count = 0;
    for (let s = 0; s < SECTIONS_PER_CHUNK; s++) {
      if (this.sectionSolidMeshes[s] || this.sectionCutoutMeshes[s] || this.sectionWaterMeshes[s]) {
        count++;
      }
    }
    return count;
  }

  public getIndex(x: number, y: number, z: number): number {
    return (y * CHUNK_DEPTH + z) * CHUNK_WIDTH + x;
  }

  public markSectionDirty(y: number) {
    const s = Math.max(0, Math.min(SECTIONS_PER_CHUNK - 1, y >> 4));
    this.dirtySectionsMask |= 1 << s;
    if ((y & 15) === 0 && s > 0) this.dirtySectionsMask |= 1 << (s - 1);
    if ((y & 15) === 15 && s < SECTIONS_PER_CHUNK - 1) this.dirtySectionsMask |= 1 << (s + 1);
    this.isDirty = true;
  }

  public markAllSectionsDirty() {
    this.dirtySectionsMask = ALL_SECTIONS_MASK;
    this.isDirty = true;
  }

  public getSectionBounds(sectionIndex: number): THREE.Box3 {
    const s = Math.max(0, Math.min(SECTIONS_PER_CHUNK - 1, Math.floor(sectionIndex)));
    const minY = s * SECTION_HEIGHT;
    return new THREE.Box3(
      new THREE.Vector3(this.worldX, minY, this.worldZ),
      new THREE.Vector3(
        this.worldX + CHUNK_WIDTH,
        minY + SECTION_HEIGHT,
        this.worldZ + CHUNK_DEPTH
      )
    );
  }

  public getBlock(x: number, y: number, z: number): Block {
    if (
      x < 0 ||
      x >= CHUNK_WIDTH ||
      y < 0 ||
      y >= CHUNK_HEIGHT ||
      z < 0 ||
      z >= CHUNK_DEPTH
    ) {
      return Block.AIR;
    }
    if (this.legacyData) {
      return this.legacyData[this.getIndex(x, y, z)] as Block;
    }
    const sec = this.sectionBlocks[y >> 4];
    if (!sec) return Block.AIR;
    return sec[((y & 15) * CHUNK_DEPTH + z) * CHUNK_WIDTH + x] as Block;
  }

  public setBlock(x: number, y: number, z: number, block: Block) {
    if (
      x < 0 ||
      x >= CHUNK_WIDTH ||
      y < 0 ||
      y >= CHUNK_HEIGHT ||
      z < 0 ||
      z >= CHUNK_DEPTH
    ) {
      return;
    }
    const idx = this.getIndex(x, y, z);
    const prev = this.getBlockAtIndex(idx);
    if (prev === Block.SPAWNER || block === Block.SPAWNER) {
      this.spawnersDirty = true;
    }
    if (this.legacyData) {
      this.legacyData[idx] = block;
    }
    const s = y >> 4;
    let sec = this.sectionBlocks[s];
    if (!sec) {
      if (block !== Block.AIR) {
        sec = new Uint8Array(SECTION_VOLUME);
        sec[idx & 0xfff] = block;
        this.sectionBlocks[s] = sec;
      }
    } else {
      sec[idx & 0xfff] = block;
    }
    this.markSectionDirty(y);
    this.isLightDirty = true;
    this.isModified = true;
    this.meshVersion++;
  }

  public getSpawnerPositions(): [number, number, number][] {
    if (!this.spawnersDirty) return this.spawnerCoords;
    this.spawnerCoords = [];
    const W = CHUNK_WIDTH;
    const D = CHUNK_DEPTH;
    for (let s = 0; s < SECTIONS_PER_CHUNK; s++) {
      const sec = this.legacyData ? null : this.sectionBlocks[s];
      if (!this.legacyData && !sec) continue;
      const yMin = s === 0 ? 1 : 0;
      const yMax = s === SECTIONS_PER_CHUNK - 1 ? SECTION_HEIGHT - 1 : SECTION_HEIGHT;
      const yWorldBase = s * SECTION_HEIGHT;
      for (let ly = yMin; ly < yMax; ly++) {
        const wy = yWorldBase + ly;
        const yBase = this.legacyData ? wy * D * W : ly * D * W;
        const src = this.legacyData ?? sec!;
        for (let z = 0; z < D; z++) {
          const zBase = yBase + z * W;
          for (let x = 0; x < W; x++) {
            if (src[zBase + x] === Block.SPAWNER) {
              this.spawnerCoords.push([this.worldX + x, wy, this.worldZ + z]);
            }
          }
        }
      }
    }
    this.spawnersDirty = false;
    return this.spawnerCoords;
  }

  public getLightByte(x: number, y: number, z: number): number {
    if (y >= CHUNK_HEIGHT) return 0xf0;
    if (y < 0) return 0x00;
    if (x < 0 || x >= CHUNK_WIDTH || z < 0 || z >= CHUNK_DEPTH) {
      return 0xf0;
    }
    if (this.legacyLight) {
      return this.legacyLight[this.getIndex(x, y, z)];
    }
    const s = y >> 4;
    const sec = this.sectionLight[s];
    if (!sec) return this.sectionDefaultLight[s];
    return sec[((y & 15) * CHUNK_DEPTH + z) * CHUNK_WIDTH + x];
  }

  public getSkyLight(x: number, y: number, z: number): number {
    return (this.getLightByte(x, y, z) >> 4) & 0xf;
  }

  public getBlockLight(x: number, y: number, z: number): number {
    return this.getLightByte(x, y, z) & 0xf;
  }

  public getRgbLightWord(x: number, y: number, z: number): number {
    if (
      y < 0 ||
      y >= CHUNK_HEIGHT ||
      x < 0 ||
      x >= CHUNK_WIDTH ||
      z < 0 ||
      z >= CHUNK_DEPTH
    ) {
      return 0;
    }
    if (this.legacyRgbLight) {
      return this.legacyRgbLight[this.getIndex(x, y, z)];
    }
    const sec = this.sectionRgbLight[y >> 4];
    if (!sec) return 0;
    return sec[((y & 15) * CHUNK_DEPTH + z) * CHUNK_WIDTH + x];
  }

  public computeLighting(neighborData?: NeighborChunkLightData, hasSkyLight: boolean = true) {
    this.copyData(lightingDataScratch);
    this.copyLight(lightingOutScratch);
    this.copyRgbLight(lightingRgbScratch);
    computeChunkLighting(lightingDataScratch, neighborData, lightingOutScratch, hasSkyLight, lightingRgbScratch);
    this.loadLight(lightingOutScratch);
    this.loadRgbLight(lightingRgbScratch);
    this.isLightDirty = false;
  }

  private createBufferGeometry(buf: MeshGeometryBuffers, isWater: boolean): THREE.BufferGeometry {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(buf.positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(buf.normals, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(buf.uvs, 2));
    geo.setAttribute('color', new THREE.BufferAttribute(buf.colors, 3));
    geo.setAttribute('aLight', new THREE.BufferAttribute(buf.aLight, 2));
    if (buf.aBlockColor) {
      geo.setAttribute('aBlockColor', new THREE.BufferAttribute(buf.aBlockColor, 3));
    }

    if (isWater) {
      if (buf.aWaterDepth) {
        geo.setAttribute('aWaterDepth', new THREE.BufferAttribute(buf.aWaterDepth, 1));
      }
    } else {
      if (buf.aFoliage) {
        geo.setAttribute('aFoliage', new THREE.BufferAttribute(buf.aFoliage, 1));
      }
      if (buf.aTileRect) {
        geo.setAttribute('aTileRect', new THREE.BufferAttribute(buf.aTileRect, 4));
      }
    }

    geo.setIndex(new THREE.BufferAttribute(buf.indices, 1));
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    return geo;
  }

  private rebuildFlattenedTorchPositions() {
    this.torchPositions = [];
    for (let s = 0; s < SECTIONS_PER_CHUNK; s++) {
      const list = this.sectionTorchPositions[s];
      for (let i = 0; i < list.length; i++) {
        this.torchPositions.push(list[i]);
      }
    }
  }

  public disposeSection(sectionIndex: number, scene?: THREE.Scene | null) {
    if (sectionIndex < 0 || sectionIndex >= SECTIONS_PER_CHUNK) return;
    const solid = this.sectionSolidMeshes[sectionIndex];
    if (solid) {
      scene?.remove(solid);
      solid.geometry.dispose();
      this.sectionSolidMeshes[sectionIndex] = null;
    }
    const cutout = this.sectionCutoutMeshes[sectionIndex];
    if (cutout) {
      scene?.remove(cutout);
      cutout.geometry.dispose();
      this.sectionCutoutMeshes[sectionIndex] = null;
    }
    const water = this.sectionWaterMeshes[sectionIndex];
    if (water) {
      scene?.remove(water);
      water.geometry.dispose();
      this.sectionWaterMeshes[sectionIndex] = null;
    }
  }

  public removeAllMeshesFromScene(scene: THREE.Scene) {
    for (let s = 0; s < SECTIONS_PER_CHUNK; s++) {
      const solid = this.sectionSolidMeshes[s];
      if (solid) scene.remove(solid);
      const cutout = this.sectionCutoutMeshes[s];
      if (cutout) scene.remove(cutout);
      const water = this.sectionWaterMeshes[s];
      if (water) scene.remove(water);
    }
  }

  public addAllMeshesToScene(scene: THREE.Scene) {
    for (let s = 0; s < SECTIONS_PER_CHUNK; s++) {
      const solid = this.sectionSolidMeshes[s];
      if (solid) scene.add(solid);
      const cutout = this.sectionCutoutMeshes[s];
      if (cutout) scene.add(cutout);
      const water = this.sectionWaterMeshes[s];
      if (water) scene.add(water);
    }
  }

  /**
   * Apply localized 16x16x16 section buffers built by ChunkWorker or meshChunkSections.
   * Returns the number of non-empty sections whose BufferGeometry meshes were uploaded.
   */
  public applySectionMeshes(
    result: ChunkSectionsMeshResult,
    solidMaterial: THREE.Material,
    cutoutMaterial: THREE.Material,
    waterMaterial: THREE.Material,
    scene: THREE.Scene | null = null,
    updatedLight?: Uint8Array,
    cutoutShadows: boolean = false,
    updatedRgbLight?: Uint16Array
  ): number {
    if (updatedLight && updatedLight.length === CHUNK_VOLUME) {
      this.loadLight(updatedLight);
      this.isLightDirty = false;
    }
    if (updatedRgbLight && updatedRgbLight.length === CHUNK_VOLUME) {
      this.loadRgbLight(updatedRgbLight);
    }

    let uploadedSections = 0;

    for (const entry of result.sections) {
      const s = entry.sectionIndex;
      if (s < 0 || s >= SECTIONS_PER_CHUNK) continue;

      this.disposeSection(s, scene);

      const sTorches: THREE.Vector3[] = [];
      for (let i = 0; i < entry.torchPositions.length; i += 3) {
        sTorches.push(
          new THREE.Vector3(
            entry.torchPositions[i],
            entry.torchPositions[i + 1],
            entry.torchPositions[i + 2]
          )
        );
      }
      this.sectionTorchPositions[s] = sTorches;

      let uploadedInSection = false;

      if (entry.solid) {
        const geo = this.createBufferGeometry(entry.solid, false);
        const mesh = new THREE.Mesh(geo, solidMaterial);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.frustumCulled = true;
        mesh.matrixAutoUpdate = false;
        mesh.updateMatrix();
        this.sectionSolidMeshes[s] = mesh;
        scene?.add(mesh);
        uploadedInSection = true;
      }

      if (entry.cutout) {
        const cGeo = this.createBufferGeometry(entry.cutout, false);
        const cMesh = new THREE.Mesh(cGeo, cutoutMaterial);
        cMesh.castShadow = cutoutShadows;
        cMesh.receiveShadow = true;
        cMesh.frustumCulled = true;
        const customDepth = (cutoutMaterial as THREE.Material & { customDepthMaterial?: THREE.Material }).customDepthMaterial;
        if (customDepth) {
          cMesh.customDepthMaterial = customDepth;
        }
        cMesh.matrixAutoUpdate = false;
        cMesh.updateMatrix();
        this.sectionCutoutMeshes[s] = cMesh;
        scene?.add(cMesh);
        uploadedInSection = true;
      }

      if (entry.water) {
        const wGeo = this.createBufferGeometry(entry.water, true);
        const wMesh = new THREE.Mesh(wGeo, waterMaterial);
        wMesh.castShadow = false;
        wMesh.receiveShadow = true;
        wMesh.frustumCulled = true;
        wMesh.matrixAutoUpdate = false;
        wMesh.updateMatrix();
        wMesh.layers.set(1);
        this.sectionWaterMeshes[s] = wMesh;
        scene?.add(wMesh);
        uploadedInSection = true;
      }

      if (uploadedInSection) {
        uploadedSections++;
      }
    }

    this.rebuildFlattenedTorchPositions();
    this.dirtySectionsMask &= ~result.sectionMask;
    this.isDirty = this.dirtySectionsMask !== 0;
    this.isMeshing = false;
    return uploadedSections;
  }

  /**
   * Apply full-column legacy geometry buffers into section slot 0.
   */
  public applyMeshedBuffers(
    result: ChunkMeshResult,
    solidMaterial: THREE.Material,
    cutoutMaterial: THREE.Material,
    waterMaterial: THREE.Material,
    updatedLight?: Uint8Array,
    cutoutShadows: boolean = false,
    updatedRgbLight?: Uint16Array
  ): { solid: THREE.Mesh | null; cutout: THREE.Mesh | null; water: THREE.Mesh | null } {
    if (updatedLight && updatedLight.length === CHUNK_VOLUME) {
      this.loadLight(updatedLight);
      this.isLightDirty = false;
    }
    if (updatedRgbLight && updatedRgbLight.length === CHUNK_VOLUME) {
      this.loadRgbLight(updatedRgbLight);
    }

    this.disposeMeshes();

    const s0Torches: THREE.Vector3[] = [];
    for (let i = 0; i < result.torchPositions.length; i += 3) {
      s0Torches.push(
        new THREE.Vector3(
          result.torchPositions[i],
          result.torchPositions[i + 1],
          result.torchPositions[i + 2]
        )
      );
    }
    this.sectionTorchPositions[0] = s0Torches;
    this.rebuildFlattenedTorchPositions();

    if (result.solid) {
      const geo = this.createBufferGeometry(result.solid, false);
      const m = new THREE.Mesh(geo, solidMaterial);
      m.castShadow = true;
      m.receiveShadow = true;
      m.frustumCulled = true;
      m.matrixAutoUpdate = false;
      m.updateMatrix();
      this.sectionSolidMeshes[0] = m;
    }

    if (result.cutout) {
      const cGeo = this.createBufferGeometry(result.cutout, false);
      const cm = new THREE.Mesh(cGeo, cutoutMaterial);
      cm.castShadow = cutoutShadows;
      cm.receiveShadow = true;
      cm.frustumCulled = true;
      const customDepth = (cutoutMaterial as THREE.Material & { customDepthMaterial?: THREE.Material }).customDepthMaterial;
      if (customDepth) {
        cm.customDepthMaterial = customDepth;
      }
      cm.matrixAutoUpdate = false;
      cm.updateMatrix();
      this.sectionCutoutMeshes[0] = cm;
    }

    if (result.water) {
      const wGeo = this.createBufferGeometry(result.water, true);
      const wm = new THREE.Mesh(wGeo, waterMaterial);
      wm.castShadow = false;
      wm.receiveShadow = true;
      wm.frustumCulled = true;
      wm.matrixAutoUpdate = false;
      wm.updateMatrix();
      wm.layers.set(1);
      this.sectionWaterMeshes[0] = wm;
    }

    this.dirtySectionsMask = 0;
    this.isDirty = false;
    this.isMeshing = false;
    return {
      solid: this.sectionSolidMeshes[0],
      cutout: this.sectionCutoutMeshes[0],
      water: this.sectionWaterMeshes[0]
    };
  }

  /**
   * Synchronous fallback mesher supporting both NeighborMeshData objects and legacy callback signature.
   */
  public buildMesh(
    material: THREE.Material,
    waterMaterial: THREE.Material,
    neighborOrGetter?: NeighborMeshData | ((wx: number, wy: number, wz: number) => Block),
    cutoutMaterial?: THREE.Material,
    smoothLighting: boolean = true,
    hasSkyLight: boolean = true,
    cutoutShadows: boolean = false,
    scene: THREE.Scene | null = null,
    sectionMask?: number
  ): { solid: THREE.Mesh | null; cutout: THREE.Mesh | null; water: THREE.Mesh | null } {
    let neighborData: NeighborMeshData | undefined;

    if (typeof neighborOrGetter === 'function') {
      const getter = neighborOrGetter;
      const nx = new Uint8Array(CHUNK_VOLUME);
      const px = new Uint8Array(CHUNK_VOLUME);
      const nz = new Uint8Array(CHUNK_VOLUME);
      const pz = new Uint8Array(CHUNK_VOLUME);
      for (let y = 0; y < CHUNK_HEIGHT; y++) {
        for (let z = 0; z < CHUNK_DEPTH; z++) {
          nx[this.getIndex(15, y, z)] = getter(this.worldX - 1, y, this.worldZ + z);
          px[this.getIndex(0, y, z)] = getter(this.worldX + 16, y, this.worldZ + z);
        }
        for (let x = 0; x < CHUNK_WIDTH; x++) {
          nz[this.getIndex(x, y, 15)] = getter(this.worldX + x, y, this.worldZ - 1);
          pz[this.getIndex(x, y, 0)] = getter(this.worldX + x, y, this.worldZ + 16);
        }
      }
      neighborData = { nx, px, nz, pz };
    } else {
      neighborData = neighborOrGetter;
    }

    if (this.isLightDirty) {
      this.computeLighting(neighborData, hasSkyLight);
    }

    const maskToBuild = sectionMask ?? (this.dirtySectionsMask || ALL_SECTIONS_MASK);
    const dataFlat = this.copyData(lightingDataScratch);
    const lightFlat = this.copyLight(lightingOutScratch);
    const rgbFlat = this.copyRgbLight(lightingRgbScratch);
    if (scene) {
      const secRes = meshChunkSections(
        this.chunkX,
        this.chunkZ,
        dataFlat,
        lightFlat,
        this.biomes,
        neighborData,
        { smoothLighting, seaLevel: TerrainGenerator.SEA_LEVEL, rgbLight: rgbFlat },
        maskToBuild
      );
      this.applySectionMeshes(
        secRes,
        material,
        cutoutMaterial || material,
        waterMaterial,
        scene,
        undefined,
        cutoutShadows
      );
      return { solid: this.mesh, cutout: this.cutoutMesh, water: this.waterMesh };
    }

    const meshed = meshChunkData(
      this.chunkX,
      this.chunkZ,
      dataFlat,
      lightFlat,
      this.biomes,
      neighborData,
      { smoothLighting, seaLevel: TerrainGenerator.SEA_LEVEL, rgbLight: rgbFlat }
    );

    return this.applyMeshedBuffers(
      meshed,
      material,
      cutoutMaterial || material,
      waterMaterial,
      undefined,
      cutoutShadows
    );
  }

  public disposeMeshes(scene?: THREE.Scene | null) {
    for (let s = 0; s < SECTIONS_PER_CHUNK; s++) {
      this.disposeSection(s, scene);
      this.sectionTorchPositions[s] = [];
    }
    this.torchPositions = [];
  }

  public dispose(scene?: THREE.Scene | null) {
    this.disposeMeshes(scene);
    this.sectionBlocks.fill(null);
    this.sectionLight.fill(null);
    this.sectionRgbLight.fill(null);
    this.legacyData = null;
    this.legacyLight = null;
    this.legacyRgbLight = null;
  }
}
