import * as THREE from 'three';
import { Block, BLOCK_DEFS } from './BlockTypes';
import { TerrainGenerator } from './TerrainGenerator';
import { computeChunkLighting, NeighborChunkLightData } from './VoxelLighting';
import {
  meshChunkData,
  ChunkMeshResult,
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
];

export const CHUNK_VOLUME =
  TerrainGenerator.CHUNK_WIDTH * TerrainGenerator.CHUNK_HEIGHT * TerrainGenerator.CHUNK_DEPTH; // 32768
export const CHUNK_COLUMN_AREA = TerrainGenerator.CHUNK_WIDTH * TerrainGenerator.CHUNK_DEPTH; // 256

export class Chunk {
  public chunkX: number;
  public chunkZ: number;
  public worldX: number;
  public worldZ: number;
  public data: Uint8Array;
  public light: Uint8Array;
  public biomes: Uint8Array;

  public mesh: THREE.Mesh | null = null;
  public cutoutMesh: THREE.Mesh | null = null;
  public waterMesh: THREE.Mesh | null = null;

  public isDirty: boolean = true;
  public isLightDirty: boolean = true;
  public isModified: boolean = false;
  public isMeshing: boolean = false;
  public meshVersion: number = 0;
  public torchPositions: THREE.Vector3[] = [];

  constructor(chunkX: number, chunkZ: number, data?: Uint8Array, biomes?: Uint8Array, light?: Uint8Array) {
    this.chunkX = chunkX;
    this.chunkZ = chunkZ;
    this.worldX = chunkX * TerrainGenerator.CHUNK_WIDTH;
    this.worldZ = chunkZ * TerrainGenerator.CHUNK_DEPTH;
    this.data = data && data.length === CHUNK_VOLUME ? data : new Uint8Array(CHUNK_VOLUME);
    this.biomes = biomes && biomes.length === CHUNK_COLUMN_AREA ? biomes : new Uint8Array(CHUNK_COLUMN_AREA);
    if (light && light.length === CHUNK_VOLUME) {
      this.light = light;
      this.isLightDirty = false;
    } else {
      this.light = new Uint8Array(CHUNK_VOLUME);
      this.light.fill(0xf0);
      this.isLightDirty = true;
    }
  }

  public getIndex(x: number, y: number, z: number): number {
    return (y * TerrainGenerator.CHUNK_DEPTH + z) * TerrainGenerator.CHUNK_WIDTH + x;
  }

  public getBlock(x: number, y: number, z: number): Block {
    if (
      x < 0 ||
      x >= TerrainGenerator.CHUNK_WIDTH ||
      y < 0 ||
      y >= TerrainGenerator.CHUNK_HEIGHT ||
      z < 0 ||
      z >= TerrainGenerator.CHUNK_DEPTH
    ) {
      return Block.AIR;
    }
    return this.data[this.getIndex(x, y, z)] as Block;
  }

  public setBlock(x: number, y: number, z: number, block: Block) {
    if (
      x < 0 ||
      x >= TerrainGenerator.CHUNK_WIDTH ||
      y < 0 ||
      y >= TerrainGenerator.CHUNK_HEIGHT ||
      z < 0 ||
      z >= TerrainGenerator.CHUNK_DEPTH
    ) {
      return;
    }
    this.data[this.getIndex(x, y, z)] = block;
    this.isDirty = true;
    this.isLightDirty = true;
    this.isModified = true;
    this.meshVersion++;
  }

  public getLightByte(x: number, y: number, z: number): number {
    if (y >= TerrainGenerator.CHUNK_HEIGHT) return 0xf0;
    if (y < 0) return 0x00;
    if (x < 0 || x >= TerrainGenerator.CHUNK_WIDTH || z < 0 || z >= TerrainGenerator.CHUNK_DEPTH) {
      return 0xf0;
    }
    return this.light[this.getIndex(x, y, z)];
  }

  public getSkyLight(x: number, y: number, z: number): number {
    return (this.getLightByte(x, y, z) >> 4) & 0xf;
  }

  public getBlockLight(x: number, y: number, z: number): number {
    return this.getLightByte(x, y, z) & 0xf;
  }

  public computeLighting(neighborData?: NeighborChunkLightData, hasSkyLight: boolean = true) {
    computeChunkLighting(this.data, neighborData, this.light, hasSkyLight);
    this.isLightDirty = false;
  }

  private createBufferGeometry(buf: MeshGeometryBuffers, isWater: boolean): THREE.BufferGeometry {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(buf.positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(buf.normals, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(buf.uvs, 2));
    geo.setAttribute('color', new THREE.BufferAttribute(buf.colors, 3));
    geo.setAttribute('aLight', new THREE.BufferAttribute(buf.aLight, 2));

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

  /**
   * Apply pre-built Transferable geometry buffers from ChunkWorker or synchronous ChunkMesher.
   */
  public applyMeshedBuffers(
    result: ChunkMeshResult,
    solidMaterial: THREE.Material,
    cutoutMaterial: THREE.Material,
    waterMaterial: THREE.Material,
    updatedLight?: Uint8Array,
    cutoutShadows: boolean = false
  ): { solid: THREE.Mesh | null; cutout: THREE.Mesh | null; water: THREE.Mesh | null } {
    if (updatedLight && updatedLight.length === CHUNK_VOLUME) {
      this.light.set(updatedLight);
      this.isLightDirty = false;
    }

    this.disposeMeshes();

    this.torchPositions = [];
    for (let i = 0; i < result.torchPositions.length; i += 3) {
      this.torchPositions.push(
        new THREE.Vector3(
          result.torchPositions[i],
          result.torchPositions[i + 1],
          result.torchPositions[i + 2]
        )
      );
    }

    if (result.solid) {
      const geo = this.createBufferGeometry(result.solid, false);
      this.mesh = new THREE.Mesh(geo, solidMaterial);
      this.mesh.castShadow = true;
      this.mesh.receiveShadow = true;
      this.mesh.matrixAutoUpdate = false;
      this.mesh.updateMatrix();
    }

    if (result.cutout) {
      const cGeo = this.createBufferGeometry(result.cutout, false);
      this.cutoutMesh = new THREE.Mesh(cGeo, cutoutMaterial);
      this.cutoutMesh.castShadow = cutoutShadows;
      this.cutoutMesh.receiveShadow = true;
      this.cutoutMesh.matrixAutoUpdate = false;
      this.cutoutMesh.updateMatrix();
    }

    if (result.water) {
      const wGeo = this.createBufferGeometry(result.water, true);
      this.waterMesh = new THREE.Mesh(wGeo, waterMaterial);
      this.waterMesh.castShadow = false;
      this.waterMesh.receiveShadow = true;
      this.waterMesh.matrixAutoUpdate = false;
      this.waterMesh.updateMatrix();
    }

    this.isDirty = false;
    this.isMeshing = false;
    return { solid: this.mesh, cutout: this.cutoutMesh, water: this.waterMesh };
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
    cutoutShadows: boolean = false
  ): { solid: THREE.Mesh | null; cutout: THREE.Mesh | null; water: THREE.Mesh | null } {
    let neighborData: NeighborMeshData | undefined;

    if (typeof neighborOrGetter === 'function') {
      const getter = neighborOrGetter;
      const nx = new Uint8Array(CHUNK_VOLUME);
      const px = new Uint8Array(CHUNK_VOLUME);
      const nz = new Uint8Array(CHUNK_VOLUME);
      const pz = new Uint8Array(CHUNK_VOLUME);
      for (let y = 0; y < TerrainGenerator.CHUNK_HEIGHT; y++) {
        for (let z = 0; z < TerrainGenerator.CHUNK_DEPTH; z++) {
          nx[this.getIndex(15, y, z)] = getter(this.worldX - 1, y, this.worldZ + z);
          px[this.getIndex(0, y, z)] = getter(this.worldX + 16, y, this.worldZ + z);
        }
        for (let x = 0; x < TerrainGenerator.CHUNK_WIDTH; x++) {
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

    const meshed = meshChunkData(
      this.chunkX,
      this.chunkZ,
      this.data,
      this.light,
      this.biomes,
      neighborData,
      { smoothLighting, seaLevel: TerrainGenerator.SEA_LEVEL }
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

  public disposeMeshes() {
    if (this.mesh) {
      this.mesh.geometry.dispose();
      this.mesh = null;
    }
    if (this.cutoutMesh) {
      this.cutoutMesh.geometry.dispose();
      this.cutoutMesh = null;
    }
    if (this.waterMesh) {
      this.waterMesh.geometry.dispose();
      this.waterMesh = null;
    }
  }

  public dispose() {
    this.disposeMeshes();
  }
}
