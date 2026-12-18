import { TerrainGenerator } from './TerrainGenerator';
import { computeChunkLighting, computeLocalRelight } from './VoxelLighting';
import {
  meshChunkData,
  meshChunkSections,
  ChunkMeshResult,
  ChunkSectionsMeshResult,
  MeshGeometryBuffers,
  NeighborMeshData
} from './ChunkMesher';
import { buildLodTileBuffers, LodTileBuffers } from './LodBuilder';
import { buildPbrAtlasMaps } from '../textures/PbrAtlasBuilder';

export type WorkerDimension = 'overworld' | 'nether' | 'end';
export type WorkerWorldType = 'default' | 'flat' | 'amplified';

export interface GenerateChunkRequest {
  type: 'generate';
  requestId: number;
  cx: number;
  cz: number;
  seed: number;
  worldType: WorkerWorldType;
  dimension: WorkerDimension;
}

export interface RelightYRange {
  minY: number;
  maxY: number;
}

export interface LocalRelightEdit {
  x: number;
  y: number;
  z: number;
  prevBlock: number;
  newBlock: number;
  minY?: number;
  maxY?: number;
}

export interface MeshChunkRequest {
  type: 'mesh';
  requestId: number;
  cx: number;
  cz: number;
  meshVersion: number;
  dimension: WorkerDimension;
  smoothLighting: boolean;
  computeLight: boolean;
  data: Uint8Array;
  light: Uint8Array;
  rgbLight?: Uint16Array;
  biomes: Uint8Array;
  neighbors?: NeighborMeshData;
  relightYRange?: RelightYRange;
  localRelight?: LocalRelightEdit;
}

export interface MeshChunkSectionsRequest {
  type: 'meshSections';
  requestId: number;
  cx: number;
  cz: number;
  meshVersion: number;
  sectionMask: number;
  dimension: WorkerDimension;
  smoothLighting: boolean;
  computeLight: boolean;
  data: Uint8Array;
  light: Uint8Array;
  rgbLight?: Uint16Array;
  biomes: Uint8Array;
  neighbors?: NeighborMeshData;
  relightYRange?: RelightYRange;
  localRelight?: LocalRelightEdit;
}

export interface GenerateLodTileRequest {
  type: 'generateLodTile';
  requestId: number;
  tx: number;
  tz: number;
  seed: number;
  worldType: WorkerWorldType;
}

export interface BuildPbrAtlasRequest {
  type: 'buildPbr';
  requestId: number;
  heightBuffer: Float32Array;
  roughnessBuffer: Float32Array;
  metalnessBuffer: Float32Array;
  emissiveBuffer: Uint8ClampedArray;
  dirtyPbrTiles?: Uint8Array;
  atlasSize?: number;
  tileSize?: number;
}

export interface CancelChunkRequests {
  type: 'cancel';
  requestIds: number[];
}

export type ChunkWorkerRequest =
  | GenerateChunkRequest
  | MeshChunkRequest
  | MeshChunkSectionsRequest
  | GenerateLodTileRequest
  | BuildPbrAtlasRequest
  | CancelChunkRequests;

export interface GenerateChunkResponse {
  type: 'generated';
  requestId: number;
  cx: number;
  cz: number;
  data: Uint8Array;
  biomes: Uint8Array;
  light: Uint8Array;
  rgbLight: Uint16Array;
}

export interface MeshChunkResponse {
  type: 'meshed';
  requestId: number;
  cx: number;
  cz: number;
  meshVersion: number;
  light: Uint8Array;
  rgbLight: Uint16Array;
  mesh: ChunkMeshResult;
}

export interface MeshChunkSectionsResponse {
  type: 'meshedSections';
  requestId: number;
  cx: number;
  cz: number;
  meshVersion: number;
  light: Uint8Array;
  rgbLight: Uint16Array;
  sectionsResult: ChunkSectionsMeshResult;
}

export interface LodTileGeneratedResponse {
  type: 'lodTileGenerated';
  requestId: number;
  buffers: LodTileBuffers;
}

export interface PbrAtlasBuiltResponse {
  type: 'pbrBuilt';
  requestId: number;
  normalData: Uint8ClampedArray;
  roughnessData: Uint8ClampedArray;
  emissiveData: Uint8ClampedArray;
  metalnessData: Uint8ClampedArray;
}

export type ChunkWorkerResponse =
  | GenerateChunkResponse
  | MeshChunkResponse
  | MeshChunkSectionsResponse
  | LodTileGeneratedResponse
  | PbrAtlasBuiltResponse;

let cachedGen: TerrainGenerator | null = null;
let cachedSeed = 0;
let cachedWorldType: WorkerWorldType = 'default';

function getGenerator(seed: number, worldType: WorkerWorldType, dimension: WorkerDimension): TerrainGenerator {
  if (!cachedGen || cachedSeed !== seed || cachedWorldType !== worldType) {
    cachedGen = new TerrainGenerator(seed, worldType);
    cachedSeed = seed;
    cachedWorldType = worldType;
  }
  cachedGen.dimension = dimension;
  return cachedGen;
}

function pushUniqueTransfer(transfers: Transferable[], buffer: ArrayBufferLike) {
  const ab = buffer as ArrayBuffer;
  if (!transfers.includes(ab)) {
    transfers.push(ab);
  }
}

function collectBufferTransfers(buf: MeshGeometryBuffers | null, transfers: Transferable[]) {
  if (!buf) return;
  pushUniqueTransfer(transfers, buf.positions.buffer);
  pushUniqueTransfer(transfers, buf.normals.buffer);
  pushUniqueTransfer(transfers, buf.uvs.buffer);
  pushUniqueTransfer(transfers, buf.colors.buffer);
  pushUniqueTransfer(transfers, buf.aLight.buffer);
  pushUniqueTransfer(transfers, buf.indices.buffer);
  if (buf.aBlockColor) pushUniqueTransfer(transfers, buf.aBlockColor.buffer);
  if (buf.aFoliage) pushUniqueTransfer(transfers, buf.aFoliage.buffer);
  if (buf.aWaterDepth) pushUniqueTransfer(transfers, buf.aWaterDepth.buffer);
  if (buf.aTileRect) pushUniqueTransfer(transfers, buf.aTileRect.buffer);
}

const workerSelf = globalThis as unknown as {
  onmessage: ((e: MessageEvent<ChunkWorkerRequest>) => void) | null;
  postMessage: (msg: ChunkWorkerResponse, transfer?: Transferable[]) => void;
};

const cancelledRequestIds = new Set<number>();

export function markWorkerRequestsCancelled(requestIds: ReadonlyArray<number>): void {
  for (let i = 0; i < requestIds.length; i++) {
    const id = requestIds[i];
    if (Number.isFinite(id)) {
      cancelledRequestIds.add(id);
    }
  }
  while (cancelledRequestIds.size > 4096) {
    const oldest = cancelledRequestIds.values().next().value;
    if (oldest === undefined) break;
    cancelledRequestIds.delete(oldest);
  }
}

export function consumeCancelledWorkerRequest(requestId: number): boolean {
  if (!cancelledRequestIds.has(requestId)) return false;
  cancelledRequestIds.delete(requestId);
  return true;
}

export function resolveWorkerMeshLighting(
  req: Pick<MeshChunkRequest, 'dimension' | 'computeLight' | 'data' | 'light' | 'rgbLight' | 'neighbors' | 'relightYRange' | 'localRelight'>
): { light: Uint8Array; rgbLight: Uint16Array; changedSectionsMask: number } {
  const hasSkyLight = req.dimension === 'overworld' || req.dimension === 'end';
  const rgbLight = req.rgbLight && req.rgbLight.length === req.data.length
    ? req.rgbLight
    : new Uint16Array(req.data.length);

  if (!req.computeLight) {
    return { light: req.light, rgbLight, changedSectionsMask: 0 };
  }

  if (req.localRelight) {
    const res = computeLocalRelight(req.data, req.light, rgbLight, {
      x: req.localRelight.x,
      y: req.localRelight.y,
      z: req.localRelight.z,
      prevBlock: req.localRelight.prevBlock,
      newBlock: req.localRelight.newBlock,
      minY: req.relightYRange?.minY ?? req.localRelight.minY,
      maxY: req.relightYRange?.maxY ?? req.localRelight.maxY,
      neighborData: req.neighbors,
      hasSkyLight,
      outLight: req.light,
      outRgbLight: rgbLight
    });
    return { light: res.light, rgbLight, changedSectionsMask: res.changedSectionsMask };
  }

  const light = computeChunkLighting(req.data, req.neighbors, req.light, hasSkyLight, rgbLight);
  return { light, rgbLight, changedSectionsMask: 0 };
}

if (typeof self !== 'undefined' && typeof workerSelf.postMessage === 'function') {
  workerSelf.onmessage = (event: MessageEvent<ChunkWorkerRequest>) => {
    const req = event.data;

    if (req.type === 'cancel') {
      markWorkerRequestsCancelled(req.requestIds);
      return;
    }

    if (consumeCancelledWorkerRequest(req.requestId)) {
      return;
    }

    if (req.type === 'generate') {
      const gen = getGenerator(req.seed, req.worldType, req.dimension);
      const biomes = new Uint8Array(TerrainGenerator.CHUNK_WIDTH * TerrainGenerator.CHUNK_DEPTH);
      const data = gen.generateChunkData(req.cx, req.cz, biomes);
      const hasSkyLight = req.dimension === 'overworld' || req.dimension === 'end';
      const rgbLight = new Uint16Array(data.length);
      const light = computeChunkLighting(data, undefined, undefined, hasSkyLight, rgbLight);

      const response: GenerateChunkResponse = {
        type: 'generated',
        requestId: req.requestId,
        cx: req.cx,
        cz: req.cz,
        data,
        biomes,
        light,
        rgbLight
      };

      workerSelf.postMessage(response, [data.buffer, biomes.buffer, light.buffer, rgbLight.buffer]);
      return;
    }

    if (req.type === 'meshSections') {
      const { light, rgbLight, changedSectionsMask } = resolveWorkerMeshLighting(req);
      const sectionMask = req.sectionMask | changedSectionsMask;

      const sectionsResult = meshChunkSections(
        req.cx,
        req.cz,
        req.data,
        light,
        req.biomes,
        req.neighbors,
        {
          smoothLighting: req.smoothLighting,
          seaLevel: TerrainGenerator.SEA_LEVEL,
          rgbLight
        },
        sectionMask
      );

      const transfers: Transferable[] = [];
      pushUniqueTransfer(transfers, light.buffer);
      pushUniqueTransfer(transfers, rgbLight.buffer);
      for (const sec of sectionsResult.sections) {
        collectBufferTransfers(sec.solid, transfers);
        collectBufferTransfers(sec.cutout, transfers);
        collectBufferTransfers(sec.water, transfers);
      }

      const response: MeshChunkSectionsResponse = {
        type: 'meshedSections',
        requestId: req.requestId,
        cx: req.cx,
        cz: req.cz,
        meshVersion: req.meshVersion,
        light,
        rgbLight,
        sectionsResult
      };

      workerSelf.postMessage(response, transfers);
      return;
    }

    if (req.type === 'mesh') {
      const { light, rgbLight } = resolveWorkerMeshLighting(req);

      const mesh = meshChunkData(
        req.cx,
        req.cz,
        req.data,
        light,
        req.biomes,
        req.neighbors,
        {
          smoothLighting: req.smoothLighting,
          seaLevel: TerrainGenerator.SEA_LEVEL,
          rgbLight
        }
      );

      const transfers: Transferable[] = [];
      pushUniqueTransfer(transfers, light.buffer);
      pushUniqueTransfer(transfers, rgbLight.buffer);
      collectBufferTransfers(mesh.solid, transfers);
      collectBufferTransfers(mesh.cutout, transfers);
      collectBufferTransfers(mesh.water, transfers);

      const response: MeshChunkResponse = {
        type: 'meshed',
        requestId: req.requestId,
        cx: req.cx,
        cz: req.cz,
        meshVersion: req.meshVersion,
        light,
        rgbLight,
        mesh
      };

      workerSelf.postMessage(response, transfers);
      return;
    }

    if (req.type === 'generateLodTile') {
      const gen = getGenerator(req.seed, req.worldType, 'overworld');
      const buffers = buildLodTileBuffers(req.tx, req.tz, gen);
      const transfers: Transferable[] = [
        buffers.positions.buffer,
        buffers.normals.buffer,
        buffers.colors.buffer,
        buffers.isWater.buffer,
        buffers.indices.buffer
      ];
      workerSelf.postMessage(
        {
          type: 'lodTileGenerated',
          requestId: req.requestId,
          buffers
        },
        transfers
      );
      return;
    }

    if (req.type === 'buildPbr') {
      const built = buildPbrAtlasMaps({
        heightBuffer: req.heightBuffer,
        roughnessBuffer: req.roughnessBuffer,
        metalnessBuffer: req.metalnessBuffer,
        emissiveBuffer: req.emissiveBuffer,
        dirtyPbrTiles: req.dirtyPbrTiles,
        atlasSize: req.atlasSize,
        tileSize: req.tileSize
      });
      const transfers: Transferable[] = [
        built.normalData.buffer,
        built.roughnessData.buffer,
        built.emissiveData.buffer,
        built.metalnessData.buffer
      ];
      const response: PbrAtlasBuiltResponse = {
        type: 'pbrBuilt',
        requestId: req.requestId,
        normalData: built.normalData,
        roughnessData: built.roughnessData,
        emissiveData: built.emissiveData,
        metalnessData: built.metalnessData
      };
      workerSelf.postMessage(response, transfers);
    }
  };
}
