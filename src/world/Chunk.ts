import * as THREE from 'three';
import { Block } from './BlockTypes';
import { TerrainGenerator } from './TerrainGenerator';
import { computeChunkLighting, NeighborChunkLightData } from './VoxelLighting';
import {
  meshChunkData,
  meshChunkSections,
  ChunkMeshResult,
  ChunkSectionsMeshResult,
  MeshGeometryBuffers,
  NeighborMeshData,
  SECTION_HEIGHT,
  SECTIONS_PER_CHUNK,
  ALL_SECTIONS_MASK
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

export { SECTION_HEIGHT, SECTIONS_PER_CHUNK, ALL_SECTIONS_MASK };

export const CHUNK_VOLUME =
  TerrainGenerator.CHUNK_WIDTH * TerrainGenerator.CHUNK_HEIGHT * TerrainGenerator.CHUNK_DEPTH; // 65536
export const CHUNK_COLUMN_AREA = TerrainGenerator.CHUNK_WIDTH * TerrainGenerator.CHUNK_DEPTH; // 256

export class Chunk {
  public static readonly SECTION_HEIGHT = SECTION_HEIGHT;
  public static readonly SECTIONS_PER_CHUNK = SECTIONS_PER_CHUNK;

  public chunkX: number;
  public chunkZ: number;
  public worldX: number;
  public worldZ: number;
  public data: Uint8Array;
  public light: Uint8Array;
  public rgbLight: Uint16Array;
  public biomes: Uint8Array;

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
    this.rgbLight = rgbLight && rgbLight.length === CHUNK_VOLUME ? rgbLight : new Uint16Array(CHUNK_VOLUME);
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
    return (y * TerrainGenerator.CHUNK_DEPTH + z) * TerrainGenerator.CHUNK_WIDTH + x;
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
        this.worldX + TerrainGenerator.CHUNK_WIDTH,
        minY + SECTION_HEIGHT,
        this.worldZ + TerrainGenerator.CHUNK_DEPTH
      )
    );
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
    const idx = this.getIndex(x, y, z);
    const prev = this.data[idx];
    if (prev === Block.SPAWNER || block === Block.SPAWNER) {
      this.spawnersDirty = true;
    }
    this.data[idx] = block;
    this.markSectionDirty(y);
    this.isLightDirty = true;
    this.isModified = true;
    this.meshVersion++;
  }

  public getSpawnerPositions(): [number, number, number][] {
    if (!this.spawnersDirty) return this.spawnerCoords;
    this.spawnerCoords = [];
    const W = TerrainGenerator.CHUNK_WIDTH;
    const D = TerrainGenerator.CHUNK_DEPTH;
    const H = TerrainGenerator.CHUNK_HEIGHT;
    for (let y = 1; y < H - 1; y++) {
      const yBase = y * D * W;
      for (let z = 0; z < D; z++) {
        const zBase = yBase + z * W;
        for (let x = 0; x < W; x++) {
          if (this.data[zBase + x] === Block.SPAWNER) {
            this.spawnerCoords.push([this.worldX + x, y, this.worldZ + z]);
          }
        }
      }
    }
    this.spawnersDirty = false;
    return this.spawnerCoords;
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

  public getRgbLightWord(x: number, y: number, z: number): number {
    if (
      y < 0 ||
      y >= TerrainGenerator.CHUNK_HEIGHT ||
      x < 0 ||
      x >= TerrainGenerator.CHUNK_WIDTH ||
      z < 0 ||
      z >= TerrainGenerator.CHUNK_DEPTH
    ) {
      return 0;
    }
    return this.rgbLight[this.getIndex(x, y, z)];
  }

  public computeLighting(neighborData?: NeighborChunkLightData, hasSkyLight: boolean = true) {
    computeChunkLighting(this.data, neighborData, this.light, hasSkyLight, this.rgbLight);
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
  ) {
    if (updatedLight && updatedLight.length === CHUNK_VOLUME) {
      this.light.set(updatedLight);
      this.isLightDirty = false;
    }
    if (updatedRgbLight && updatedRgbLight.length === CHUNK_VOLUME) {
      this.rgbLight.set(updatedRgbLight);
    }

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
      }
    }

    this.rebuildFlattenedTorchPositions();
    this.dirtySectionsMask &= ~result.sectionMask;
    this.isDirty = this.dirtySectionsMask !== 0;
    this.isMeshing = false;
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
      this.light.set(updatedLight);
      this.isLightDirty = false;
    }
    if (updatedRgbLight && updatedRgbLight.length === CHUNK_VOLUME) {
      this.rgbLight.set(updatedRgbLight);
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

    const maskToBuild = sectionMask ?? (this.dirtySectionsMask || ALL_SECTIONS_MASK);
    if (scene) {
      const secRes = meshChunkSections(
        this.chunkX,
        this.chunkZ,
        this.data,
        this.light,
        this.biomes,
        neighborData,
        { smoothLighting, seaLevel: TerrainGenerator.SEA_LEVEL, rgbLight: this.rgbLight },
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
      this.data,
      this.light,
      this.biomes,
      neighborData,
      { smoothLighting, seaLevel: TerrainGenerator.SEA_LEVEL, rgbLight: this.rgbLight }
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

  public dispose() {
    this.disposeMeshes();
  }
}
