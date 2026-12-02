import * as THREE from 'three';
import { World } from '../world/World';
import { BLOCK_DEFS, Block, resolveStairHighSide, resolveDoorAlignedX } from '../world/BlockTypes';

export interface AABBCollisionResult {
  resolvedVel: THREE.Vector3;
  onGround: boolean;
  hitCeiling: boolean;
  hitWall: boolean;
  steppedUp: boolean;
  stepDeltaY: number;
}

export class AABB {
  public min: THREE.Vector3;
  public max: THREE.Vector3;

  // Pre-allocated scratch pools for zero per-substep allocations
  private static blockPool: AABB[] = Array.from({ length: 128 }, () => new AABB());
  private static stepBlockPool: AABB[] = Array.from({ length: 128 }, () => new AABB());
  private static readonly scratchBaseBox = new AABB();
  private static readonly scratchStepBox = new AABB();
  private static readonly scratchResolvedVel = new THREE.Vector3();
  private static readonly scratchResult: AABBCollisionResult = {
    resolvedVel: AABB.scratchResolvedVel,
    onGround: false,
    hitCeiling: false,
    hitWall: false,
    steppedUp: false,
    stepDeltaY: 0
  };

  constructor(min: THREE.Vector3 = new THREE.Vector3(), max: THREE.Vector3 = new THREE.Vector3()) {
    this.min = min;
    this.max = max;
  }

  public set(minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number) {
    this.min.set(minX, minY, minZ);
    this.max.set(maxX, maxY, maxZ);
  }

  public copy(other: AABB): AABB {
    this.min.copy(other.min);
    this.max.copy(other.max);
    return this;
  }

  public clone(): AABB {
    return new AABB(this.min.clone(), this.max.clone());
  }

  public intersects(other: AABB): boolean {
    return (
      this.min.x < other.max.x && this.max.x > other.min.x &&
      this.min.y < other.max.y && this.max.y > other.min.y &&
      this.min.z < other.max.z && this.max.z > other.min.z
    );
  }

  // Check collision and resolve movement vector against world blocks
  public static moveAndCollide(
    box: AABB,
    velocity: THREE.Vector3,
    world: World,
    isSneaking: boolean = false,
    isOnGround: boolean = false,
    stepHeight: number = 0
  ): AABBCollisionResult {
    let dx = velocity.x;
    let dy = velocity.y;
    let dz = velocity.z;

    // Sneaking edge prevention: clamp horizontal velocity if stepping off ledge
    if (isSneaking && isOnGround) {
      const step = 0.01;
      while (dx !== 0 && !AABB.hasBlockBelow(box, dx, 0, world)) {
        if (dx < step && dx >= -step) dx = 0;
        else if (dx > 0) dx -= step;
        else dx += step;
      }
      while (dz !== 0 && !AABB.hasBlockBelow(box, 0, dz, world)) {
        if (dz < step && dz >= -step) dz = 0;
        else if (dz > 0) dz -= step;
        else dz += step;
      }
      while (dx !== 0 && dz !== 0 && !AABB.hasBlockBelow(box, dx, dz, world)) {
        if (dx < step && dx >= -step) dx = 0;
        else if (dx > 0) dx -= step;
        else dx += step;
        if (dz < step && dz >= -step) dz = 0;
        else if (dz > 0) dz -= step;
        else dz += step;
      }
    }

    const origDx = dx;
    const origDy = dy;
    const origDz = dz;

    // Snapshot initial box in case we evaluate an auto-step candidate
    AABB.scratchBaseBox.copy(box);

    // 1. Standard Y -> X -> Z collision resolution
    let onGround = false;
    let hitCeiling = false;
    let hitWall = false;

    const blockCount = AABB.getSurroundingSolidBlocks(box, dx, dy, dz, world, AABB.blockPool);
    const eps = 1e-5;

    // Resolve Y axis
    for (let i = 0; i < blockCount; i++) {
      const b = AABB.blockPool[i];
      if (box.min.x < b.max.x - eps && box.max.x > b.min.x + eps &&
          box.min.z < b.max.z - eps && box.max.z > b.min.z + eps) {
        if (dy > 0 && box.max.y <= b.min.y + eps && box.max.y + dy > b.min.y) {
          const candidate = b.min.y - box.max.y;
          if (candidate < dy) {
            dy = candidate;
            hitCeiling = true;
          }
        } else if (dy <= 0 && box.min.y >= b.max.y - 0.08 && box.min.y + dy <= b.max.y + eps) {
          const candidate = b.max.y - box.min.y;
          if (candidate >= dy) {
            dy = candidate;
            onGround = true;
          }
        }
      }
    }
    box.min.y += dy;
    box.max.y += dy;

    // Resolve X axis
    for (let i = 0; i < blockCount; i++) {
      const b = AABB.blockPool[i];
      if (box.min.y < b.max.y - eps && box.max.y > b.min.y + eps &&
          box.min.z < b.max.z - eps && box.max.z > b.min.z + eps) {
        if (dx > 0 && box.max.x <= b.min.x + eps && box.max.x + dx > b.min.x) {
          dx = b.min.x - box.max.x;
          hitWall = true;
        } else if (dx < 0 && box.min.x >= b.max.x - eps && box.min.x + dx < b.max.x) {
          dx = b.max.x - box.min.x;
          hitWall = true;
        }
      }
    }
    box.min.x += dx;
    box.max.x += dx;

    // Resolve Z axis
    for (let i = 0; i < blockCount; i++) {
      const b = AABB.blockPool[i];
      if (box.min.y < b.max.y - eps && box.max.y > b.min.y + eps &&
          box.min.x < b.max.x - eps && box.max.x > b.min.x + eps) {
        if (dz > 0 && box.max.z <= b.min.z + eps && box.max.z + dz > b.min.z) {
          dz = b.min.z - box.max.z;
          hitWall = true;
        } else if (dz < 0 && box.min.z >= b.max.z - eps && box.min.z + dz < b.max.z) {
          dz = b.max.z - box.min.z;
          hitWall = true;
        }
      }
    }
    box.min.z += dz;
    box.max.z += dz;

    let steppedUp = false;
    let stepDeltaY = 0;

    // 2. Smooth auto-step evaluation if blocked horizontally while grounded
    if (
      stepHeight > 0 &&
      hitWall &&
      !isSneaking &&
      (isOnGround || onGround) &&
      (origDx !== 0 || origDz !== 0)
    ) {
      const stepBox = AABB.scratchStepBox.copy(AABB.scratchBaseBox);
      const downMove = -(stepHeight + Math.max(0, -origDy));
      const stepBlocks = AABB.getSurroundingSolidBlocks(
        stepBox,
        origDx,
        stepHeight,
        origDz,
        world,
        AABB.stepBlockPool
      );

      // Step A: Raise candidate box by up to stepHeight (clamped by ceiling)
      let upDy = stepHeight;
      for (let i = 0; i < stepBlocks; i++) {
        const b = AABB.stepBlockPool[i];
        if (stepBox.min.x < b.max.x - eps && stepBox.max.x > b.min.x + eps &&
            stepBox.min.z < b.max.z - eps && stepBox.max.z > b.min.z + eps) {
          if (stepBox.max.y <= b.min.y + eps && stepBox.max.y + upDy > b.min.y) {
            upDy = b.min.y - stepBox.max.y;
          }
        }
      }

      if (upDy > 0.05) {
        stepBox.min.y += upDy;
        stepBox.max.y += upDy;

        // Step B: Move horizontally at elevated height
        let sDx = origDx;
        let sDz = origDz;
        let sHitWall = false;

        for (let i = 0; i < stepBlocks; i++) {
          const b = AABB.stepBlockPool[i];
          if (stepBox.min.y < b.max.y - eps && stepBox.max.y > b.min.y + eps &&
              stepBox.min.z < b.max.z - eps && stepBox.max.z > b.min.z + eps) {
            if (sDx > 0 && stepBox.max.x <= b.min.x + eps && stepBox.max.x + sDx > b.min.x) {
              sDx = b.min.x - stepBox.max.x;
              sHitWall = true;
            } else if (sDx < 0 && stepBox.min.x >= b.max.x - eps && stepBox.min.x + sDx < b.max.x) {
              sDx = b.max.x - stepBox.min.x;
              sHitWall = true;
            }
          }
        }
        stepBox.min.x += sDx;
        stepBox.max.x += sDx;

        for (let i = 0; i < stepBlocks; i++) {
          const b = AABB.stepBlockPool[i];
          if (stepBox.min.y < b.max.y - eps && stepBox.max.y > b.min.y + eps &&
              stepBox.min.x < b.max.x - eps && stepBox.max.x > b.min.x + eps) {
            if (sDz > 0 && stepBox.max.z <= b.min.z + eps && stepBox.max.z + sDz > b.min.z) {
              sDz = b.min.z - stepBox.max.z;
              sHitWall = true;
            } else if (sDz < 0 && stepBox.min.z >= b.max.z - eps && stepBox.min.z + sDz < b.max.z) {
              sDz = b.max.z - stepBox.min.z;
              sHitWall = true;
            }
          }
        }
        stepBox.min.z += sDz;
        stepBox.max.z += sDz;

        const distSqNormal = dx * dx + dz * dz;
        const distSqStep = sDx * sDx + sDz * sDz;

        if (distSqStep > distSqNormal + 1e-6) {
          // Step C: Drop candidate box down onto the stepped surface
          let dropDy = downMove;
          let stepOnGround = false;
          for (let i = 0; i < stepBlocks; i++) {
            const b = AABB.stepBlockPool[i];
            if (stepBox.min.x < b.max.x - eps && stepBox.max.x > b.min.x + eps &&
                stepBox.min.z < b.max.z - eps && stepBox.max.z > b.min.z + eps) {
              if (stepBox.min.y >= b.max.y - 0.08 && stepBox.min.y + dropDy <= b.max.y + eps) {
                const candidate = b.max.y - stepBox.min.y;
                if (candidate > dropDy) {
                  dropDy = candidate;
                  stepOnGround = true;
                }
              }
            }
          }
          stepBox.min.y += dropDy;
          stepBox.max.y += dropDy;

          const netDeltaY = stepBox.min.y - AABB.scratchBaseBox.min.y;
          if (stepOnGround && netDeltaY > 0.01 && netDeltaY <= stepHeight + 0.01) {
            box.copy(stepBox);
            dx = sDx;
            dy = netDeltaY;
            dz = sDz;
            onGround = true;
            hitCeiling = false;
            hitWall = sHitWall;
            steppedUp = true;
            stepDeltaY = netDeltaY;
          }
        }
      }
    }

    AABB.scratchResolvedVel.set(dx, dy, dz);
    AABB.scratchResult.onGround = onGround;
    AABB.scratchResult.hitCeiling = hitCeiling;
    AABB.scratchResult.hitWall = hitWall;
    AABB.scratchResult.steppedUp = steppedUp;
    AABB.scratchResult.stepDeltaY = stepDeltaY;
    return AABB.scratchResult;
  }

  // Helper to check if there is ground under shifted player
  public static hasBlockBelow(box: AABB, offsetX: number, offsetZ: number, world: World): boolean {
    const checkMinX = box.min.x + offsetX;
    const checkMaxX = box.max.x + offsetX;
    const checkMinZ = box.min.z + offsetZ;
    const checkMaxZ = box.max.z + offsetZ;
    const checkY = Math.floor(box.min.y - 0.1);

    const bMinX = Math.floor(checkMinX);
    const bMaxX = Math.floor(checkMaxX - 0.0001);
    const bMinZ = Math.floor(checkMinZ);
    const bMaxZ = Math.floor(checkMaxZ - 0.0001);

    for (let x = bMinX; x <= bMaxX; x++) {
      for (let z = bMinZ; z <= bMaxZ; z++) {
        const b = world.getBlock(x, checkY, z);
        if (b === Block.AIR || b === Block.WATER || b === Block.LAVA || !BLOCK_DEFS[b]?.solid) {
          return false;
        }
      }
    }
    return true;
  }

  // Fill pre-allocated scratch pool with bounding boxes of solid blocks in neighborhood
  private static getSurroundingSolidBlocks(
    box: AABB,
    dx: number,
    dy: number,
    dz: number,
    world: World,
    pool: AABB[]
  ): number {
    let count = 0;
    const minX = Math.floor(Math.min(box.min.x, box.min.x + dx) - 0.1);
    const maxX = Math.floor(Math.max(box.max.x, box.max.x + dx) + 0.1);
    const minY = Math.floor(Math.min(box.min.y, box.min.y + dy) - 0.1);
    const maxY = Math.floor(Math.max(box.max.y, box.max.y + dy) + 0.1);
    const minZ = Math.floor(Math.min(box.min.z, box.min.z + dz) - 0.1);
    const maxZ = Math.floor(Math.max(box.max.z, box.max.z + dz) + 0.1);

    for (let x = minX; x <= maxX; x++) {
      for (let y = minY; y <= maxY; y++) {
        for (let z = minZ; z <= maxZ; z++) {
          const block = world.getBlock(x, y, z);
          const def = BLOCK_DEFS[block];
          if (block !== Block.AIR && block !== Block.WATER && block !== Block.LAVA && def?.solid) {
            const shape = def.renderShape ?? 'cube';
            const pushBoxCollider = (bx0: number, by0: number, bz0: number, bx1: number, by1: number, bz1: number) => {
              if (count >= pool.length) pool.push(new AABB());
              pool[count].set(bx0, by0, bz0, bx1, by1, bz1);
              count++;
            };
            if (shape === 'slab') {
              pushBoxCollider(x, y, z, x + 1, y + 0.5, z + 1);
            } else if (shape === 'stair') {
              pushBoxCollider(x, y, z, x + 1, y + 0.5, z + 1);
              const highSide = resolveStairHighSide(
                world.getBlock(x + 1, y, z),
                world.getBlock(x - 1, y, z),
                world.getBlock(x, y, z + 1),
                world.getBlock(x, y, z - 1)
              );
              if (highSide === 0) pushBoxCollider(x + 0.5, y + 0.5, z, x + 1, y + 1, z + 1);
              else if (highSide === 1) pushBoxCollider(x, y + 0.5, z, x + 0.5, y + 1, z + 1);
              else if (highSide === 2) pushBoxCollider(x, y + 0.5, z + 0.5, x + 1, y + 1, z + 1);
              else pushBoxCollider(x, y + 0.5, z, x + 1, y + 1, z + 0.5);
            } else if (shape === 'door') {
              const alignedX = resolveDoorAlignedX(
                world.getBlock(x + 1, y, z),
                world.getBlock(x - 1, y, z),
                world.getBlock(x, y, z + 1),
                world.getBlock(x, y, z - 1)
              );
              if (alignedX) pushBoxCollider(x, y, z + 0.41, x + 1, y + 1, z + 0.59);
              else pushBoxCollider(x + 0.41, y, z, x + 0.59, y + 1, z + 1);
            } else {
              pushBoxCollider(x, y, z, x + 1, y + 1, z + 1);
            }
          }
        }
      }
    }
    return count;
  }
}
