import { Block, BLOCK_DEFS } from '../world/BlockTypes';
import { TerrainGenerator } from '../world/TerrainGenerator';

export interface PathBlockAccessor {
  getBlock(x: number, y: number, z: number): Block;
}

export interface PathWaypoint {
  x: number;
  y: number;
  z: number;
}

export interface PathfindBudget {
  remainingNodes: number;
}

export interface PathfindOptions {
  entityHeightBlocks?: number;
  maxDropHeight?: number;
  canStepUp?: boolean;
  avoidWater?: boolean;
  waterCost?: number;
  maxRange?: number;
  maxNodes?: number;
  budget?: PathfindBudget;
}

export interface PathfindResult {
  path: PathWaypoint[];
  reached: boolean;
  nodesExpanded: number;
  exhaustedBudget: boolean;
}

interface HeapNode {
  f: number;
  g: number;
  key: number;
  x: number;
  y: number;
  z: number;
}

interface GridNodeRecord {
  x: number;
  y: number;
  z: number;
  parentKey: number;
}

function isFenceLike(b: Block): boolean {
  return b === Block.OAK_FENCE || b === Block.NETHER_BRICK_FENCE;
}

function isSolidSupport(b: Block): boolean {
  return (
    b !== Block.AIR &&
    b !== Block.WATER &&
    b !== Block.LAVA &&
    b !== Block.CACTUS &&
    Boolean(BLOCK_DEFS[b]?.solid)
  );
}

function isDangerous(b: Block, avoidWater: boolean): boolean {
  return b === Block.LAVA || b === Block.CACTUS || (avoidWater && b === Block.WATER);
}

function isPassableBody(b: Block, avoidWater: boolean): boolean {
  if (isDangerous(b, avoidWater)) return false;
  if (b === Block.AIR || b === Block.WATER) return true;
  return !BLOCK_DEFS[b]?.solid;
}

function hasPassableColumn(
  world: PathBlockAccessor,
  bx: number,
  by: number,
  bz: number,
  heightBlocks: number,
  avoidWater: boolean
): boolean {
  if (by < 1 || by + heightBlocks >= TerrainGenerator.CHUNK_HEIGHT) return false;
  for (let h = 0; h < heightBlocks; h++) {
    if (!isPassableBody(world.getBlock(bx, by + h, bz), avoidWater)) {
      return false;
    }
  }
  return true;
}

export function canStandAt(
  world: PathBlockAccessor,
  bx: number,
  by: number,
  bz: number,
  heightBlocks: number = 2,
  avoidWater: boolean = false
): boolean {
  if (!hasPassableColumn(world, bx, by, bz, heightBlocks, avoidWater)) {
    return false;
  }
  const floor = world.getBlock(bx, by - 1, bz);
  if (isDangerous(floor, avoidWater)) return false;
  if (isSolidSupport(floor) && !isFenceLike(floor)) {
    return true;
  }
  const feet = world.getBlock(bx, by, bz);
  return !avoidWater && feet === Block.WATER;
}

function snapCellY(
  world: PathBlockAccessor,
  bx: number,
  baseY: number,
  bz: number,
  offsets: readonly number[],
  heightBlocks: number,
  avoidWater: boolean
): number | null {
  for (let i = 0; i < offsets.length; i++) {
    const cy = baseY + offsets[i];
    if (canStandAt(world, bx, cy, bz, heightBlocks, avoidWater)) {
      return cy;
    }
  }
  return null;
}

function computeHeuristic(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number
): number {
  const dx = Math.abs(bx - ax);
  const dz = Math.abs(bz - az);
  const maxXZ = dx > dz ? dx : dz;
  const minXZ = dx > dz ? dz : dx;
  return (maxXZ - minXZ) + 1.41421356 * minXZ + 0.5 * Math.abs(by - ay);
}

function pushHeap(heap: HeapNode[], node: HeapNode): void {
  heap.push(node);
  let i = heap.length - 1;
  while (i > 0) {
    const p = (i - 1) >> 1;
    if (heap[p].f <= heap[i].f) break;
    const tmp = heap[p];
    heap[p] = heap[i];
    heap[i] = tmp;
    i = p;
  }
}

function popHeap(heap: HeapNode[]): HeapNode | undefined {
  if (heap.length === 0) return undefined;
  const top = heap[0];
  const last = heap.pop()!;
  if (heap.length > 0) {
    heap[0] = last;
    let i = 0;
    const n = heap.length;
    while (true) {
      let smallest = i;
      const left = (i << 1) + 1;
      const right = left + 1;
      if (left < n && heap[left].f < heap[smallest].f) smallest = left;
      if (right < n && heap[right].f < heap[smallest].f) smallest = right;
      if (smallest === i) break;
      const tmp = heap[i];
      heap[i] = heap[smallest];
      heap[smallest] = tmp;
      i = smallest;
    }
  }
  return top;
}

const NEIGHBOR_DIRS: readonly { dx: number; dz: number; cost: number; diagonal: boolean }[] = [
  { dx: 1, dz: 0, cost: 1.0, diagonal: false },
  { dx: -1, dz: 0, cost: 1.0, diagonal: false },
  { dx: 0, dz: 1, cost: 1.0, diagonal: false },
  { dx: 0, dz: -1, cost: 1.0, diagonal: false },
  { dx: 1, dz: 1, cost: 1.41421356, diagonal: true },
  { dx: 1, dz: -1, cost: 1.41421356, diagonal: true },
  { dx: -1, dz: 1, cost: 1.41421356, diagonal: true },
  { dx: -1, dz: -1, cost: 1.41421356, diagonal: true }
];

const START_SNAP_OFFSETS = [0, -1, 1] as const;
const GOAL_SNAP_OFFSETS = [0, -1, 1, -2] as const;

export function findBlockPath(
  world: PathBlockAccessor,
  start: { x: number; y: number; z: number },
  goal: { x: number; y: number; z: number },
  options: PathfindOptions = {}
): PathfindResult {
  const entityHeightBlocks = Math.max(1, Math.floor(options.entityHeightBlocks ?? 2));
  const maxDropHeight = Math.max(0, Math.floor(options.maxDropHeight ?? 3));
  const canStepUp = options.canStepUp ?? true;
  const avoidWater = options.avoidWater ?? false;
  const waterCost = options.waterCost ?? 2.5;
  const maxRange = Math.max(1, Math.min(60, Math.floor(options.maxRange ?? 22)));
  const maxNodes = Math.max(1, Math.floor(options.maxNodes ?? 128));
  const budget = options.budget;

  if (budget && budget.remainingNodes <= 0) {
    return { path: [], reached: false, nodesExpanded: 0, exhaustedBudget: true };
  }

  const effectiveMaxNodes = budget ? Math.min(maxNodes, Math.floor(budget.remainingNodes)) : maxNodes;
  if (effectiveMaxNodes <= 0) {
    return { path: [], reached: false, nodesExpanded: 0, exhaustedBudget: true };
  }

  const sx = Math.floor(start.x);
  const sz = Math.floor(start.z);
  const sy = snapCellY(world, sx, Math.floor(start.y), sz, START_SNAP_OFFSETS, entityHeightBlocks, avoidWater);
  if (sy === null) {
    return { path: [], reached: false, nodesExpanded: 0, exhaustedBudget: false };
  }

  const gx = Math.floor(goal.x);
  const gz = Math.floor(goal.z);
  const gy = snapCellY(world, gx, Math.floor(goal.y), gz, GOAL_SNAP_OFFSETS, entityHeightBlocks, avoidWater);
  if (gy === null) {
    return { path: [], reached: false, nodesExpanded: 0, exhaustedBudget: false };
  }

  if (sx === gx && sy === gy && sz === gz) {
    return { path: [], reached: true, nodesExpanded: 0, exhaustedBudget: false };
  }

  const encodeKey = (bx: number, by: number, bz: number): number =>
    ((bx - sx + 64) & 0xff) | (((bz - sz + 64) & 0xff) << 8) | (by << 16);

  const startKey = encodeKey(sx, sy, sz);
  const goalKey = encodeKey(gx, gy, gz);

  const openHeap: HeapNode[] = [];
  const gScore = new Map<number, number>();
  const closed = new Set<number>();
  const records = new Map<number, GridNodeRecord>();

  const startH = computeHeuristic(sx, sy, sz, gx, gy, gz);
  gScore.set(startKey, 0);
  records.set(startKey, { x: sx, y: sy, z: sz, parentKey: -1 });
  pushHeap(openHeap, { f: startH, g: 0, key: startKey, x: sx, y: sy, z: sz });

  let nodesExpanded = 0;
  let reached = false;
  let bestKey = startKey;
  let bestH = startH;
  let finalKey = -1;

  while (openHeap.length > 0 && nodesExpanded < effectiveMaxNodes) {
    const curr = popHeap(openHeap)!;
    if (closed.has(curr.key)) continue;

    const recordedG = gScore.get(curr.key);
    if (recordedG !== undefined && curr.g > recordedG + 1e-6) continue;

    if (curr.key === goalKey) {
      reached = true;
      finalKey = curr.key;
      break;
    }

    closed.add(curr.key);
    nodesExpanded++;

    const hCurr = computeHeuristic(curr.x, curr.y, curr.z, gx, gy, gz);
    if (hCurr < bestH) {
      bestH = hCurr;
      bestKey = curr.key;
    }

    const canStepCeilingClear = canStepUp && isPassableBody(
      world.getBlock(curr.x, curr.y + entityHeightBlocks, curr.z),
      avoidWater
    );

    for (let dIdx = 0; dIdx < NEIGHBOR_DIRS.length; dIdx++) {
      const dir = NEIGHBOR_DIRS[dIdx];
      const nx = curr.x + dir.dx;
      const nz = curr.z + dir.dz;

      if (Math.abs(nx - sx) > maxRange || Math.abs(nz - sz) > maxRange) {
        continue;
      }

      let flank1Passable = true;
      let flank2Passable = true;
      if (dir.diagonal) {
        flank1Passable =
          hasPassableColumn(world, curr.x + dir.dx, curr.y, curr.z, entityHeightBlocks, avoidWater) &&
          !isDangerous(world.getBlock(curr.x + dir.dx, curr.y - 1, curr.z), avoidWater);
        flank2Passable =
          hasPassableColumn(world, curr.x, curr.y, curr.z + dir.dz, entityHeightBlocks, avoidWater) &&
          !isDangerous(world.getBlock(curr.x, curr.y - 1, curr.z + dir.dz), avoidWater);
        if (!flank1Passable || !flank2Passable) {
          continue;
        }
      }

      let ny = -1;
      let extraCost = 0;

      // 1. Same elevation
      if (canStandAt(world, nx, curr.y, nz, entityHeightBlocks, avoidWater)) {
        ny = curr.y;
      } else if (
        // 2. Step-up by 1 block
        canStepCeilingClear &&
        !isFenceLike(world.getBlock(nx, curr.y, nz)) &&
        canStandAt(world, nx, curr.y + 1, nz, entityHeightBlocks, avoidWater) &&
        (!dir.diagonal ||
          (hasPassableColumn(world, curr.x + dir.dx, curr.y + 1, curr.z, entityHeightBlocks, avoidWater) &&
           hasPassableColumn(world, curr.x, curr.y + 1, curr.z + dir.dz, entityHeightBlocks, avoidWater)))
      ) {
        ny = curr.y + 1;
        extraCost = 0.25;
      } else if (
        // 3. Safe drop up to maxDropHeight (must be able to enter neighbor column at curr.y first)
        maxDropHeight > 0 &&
        hasPassableColumn(world, nx, curr.y, nz, entityHeightBlocks, avoidWater)
      ) {
        for (let drop = 1; drop <= maxDropHeight; drop++) {
          const candY = curr.y - drop;
          if (candY < 1) break;
          const enterCell = world.getBlock(nx, candY, nz);
          if (isDangerous(enterCell, avoidWater)) break;
          if (canStandAt(world, nx, candY, nz, entityHeightBlocks, avoidWater)) {
            ny = candY;
            extraCost = 0.15 * drop;
            break;
          }
          // Stop dropping if there is a solid block blocking fall before reaching a standable ledge
          if (enterCell !== Block.AIR && enterCell !== Block.WATER && BLOCK_DEFS[enterCell]?.solid) {
            break;
          }
        }
      }

      if (ny < 0) continue;

      const nKey = encodeKey(nx, ny, nz);
      if (closed.has(nKey)) continue;

      const destFeet = world.getBlock(nx, ny, nz);
      const terrainPenalty = !avoidWater && destFeet === Block.WATER ? waterCost : 0;
      const tentativeG = curr.g + dir.cost + extraCost + terrainPenalty;

      const prevG = gScore.get(nKey);
      if (prevG !== undefined && tentativeG >= prevG) continue;

      gScore.set(nKey, tentativeG);
      records.set(nKey, { x: nx, y: ny, z: nz, parentKey: curr.key });
      const f = tentativeG + computeHeuristic(nx, ny, nz, gx, gy, gz);
      pushHeap(openHeap, { f, g: tentativeG, key: nKey, x: nx, y: ny, z: nz });
    }
  }

  if (budget) {
    budget.remainingNodes = Math.max(0, budget.remainingNodes - nodesExpanded);
  }

  const exhaustedBudget =
    !reached &&
    openHeap.length > 0 &&
    nodesExpanded >= effectiveMaxNodes &&
    (budget ? budget.remainingNodes <= 0 || nodesExpanded >= effectiveMaxNodes : true);

  const traceKey = reached ? finalKey : bestKey;
  if (traceKey === -1 || traceKey === startKey) {
    return { path: [], reached, nodesExpanded, exhaustedBudget };
  }

  // Reconstruct chain from start -> target
  const chain: GridNodeRecord[] = [];
  let walkKey = traceKey;
  while (walkKey !== -1) {
    const rec = records.get(walkKey);
    if (!rec) break;
    chain.push(rec);
    if (walkKey === startKey) break;
    walkKey = rec.parentKey;
  }
  chain.reverse();

  if (chain.length <= 1) {
    return { path: [], reached, nodesExpanded, exhaustedBudget };
  }

  // Simplify strictly collinear flat segments while preserving turns and elevation transitions
  const path: PathWaypoint[] = [];
  for (let i = 1; i < chain.length; i++) {
    const curr = chain[i];
    if (i < chain.length - 1) {
      const prev = chain[i - 1];
      const next = chain[i + 1];
      if (prev.y === curr.y && curr.y === next.y) {
        const d1x = curr.x - prev.x;
        const d1z = curr.z - prev.z;
        const d2x = next.x - curr.x;
        const d2z = next.z - curr.z;
        if (d1x === d2x && d1z === d2z) {
          continue;
        }
      }
    }
    path.push({
      x: curr.x + 0.5,
      y: curr.y,
      z: curr.z + 0.5
    });
  }

  return { path, reached, nodesExpanded, exhaustedBudget };
}
