import * as THREE from 'three';
import { Block } from '../world/BlockTypes';
import { World } from '../world/World';
import { SoundManager } from '../audio/SoundManager';
import { AdvancementManager } from './Advancements';

export interface PortalWorldEdit {
  x: number;
  y: number;
  z: number;
  block: Block;
}

export interface PortalHost {
  world: World;
  sounds: SoundManager;
  advancements?: AdvancementManager;
  applyWorldBatch(edits: PortalWorldEdit[]): void;
}

export function tryActivateEndPortal(host: PortalHost, centerPos: THREE.Vector3): boolean {
  const fx = Math.floor(centerPos.x);
  const fy = Math.floor(centerPos.y);
  const fz = Math.floor(centerPos.z);

  // Search for a 3x3 interior framed by END_PORTAL_FRAME_FILLED around the filled frame block
  for (let ox = fx - 4; ox <= fx + 1; ox++) {
    for (let oz = fz - 4; oz <= fz + 1; oz++) {
      let allFilled = true;
      for (let i = 0; i < 3 && allFilled; i++) {
        if (host.world.getBlock(ox + i, fy, oz - 1) !== Block.END_PORTAL_FRAME_FILLED) allFilled = false;
        if (host.world.getBlock(ox + i, fy, oz + 3) !== Block.END_PORTAL_FRAME_FILLED) allFilled = false;
        if (host.world.getBlock(ox - 1, fy, oz + i) !== Block.END_PORTAL_FRAME_FILLED) allFilled = false;
        if (host.world.getBlock(ox + 3, fy, oz + i) !== Block.END_PORTAL_FRAME_FILLED) allFilled = false;
      }
      if (allFilled) {
        const portalEdits: PortalWorldEdit[] = [];
        for (let dx = 0; dx < 3; dx++) {
          for (let dz = 0; dz < 3; dz++) {
            const cur = host.world.getBlock(ox + dx, fy, oz + dz);
            if (cur === Block.AIR || cur === Block.END_PORTAL) {
              portalEdits.push({ x: ox + dx, y: fy, z: oz + dz, block: Block.END_PORTAL });
            }
          }
        }
        if (portalEdits.length > 0) {
          host.applyWorldBatch(portalEdits);
        }
        host.sounds.playPortalWarp();
        return true;
      }
    }
  }

  // Fallback: if 12+ filled frames exist nearby within 3 blocks, activate adjacent air cavity up to 3x3
  let filledCount = 0;
  for (let dx = -3; dx <= 3; dx++) {
    for (let dz = -3; dz <= 3; dz++) {
      if (host.world.getBlock(fx + dx, fy, fz + dz) === Block.END_PORTAL_FRAME_FILLED) {
        filledCount++;
      }
    }
  }
  if (filledCount >= 12) {
    const portalEdits: PortalWorldEdit[] = [];
    for (let dx = -2; dx <= 2; dx++) {
      for (let dz = -2; dz <= 2; dz++) {
        if (host.world.getBlock(fx + dx, fy, fz + dz) === Block.AIR) {
          portalEdits.push({ x: fx + dx, y: fy, z: fz + dz, block: Block.END_PORTAL });
        }
      }
    }
    if (portalEdits.length > 0) {
      host.applyWorldBatch(portalEdits);
    }
    host.sounds.playPortalWarp();
    return true;
  }

  return false;
}

// Check if an obsidian portal frame exists around clicked block and fill interior with portal blocks
export function tryIgniteNetherPortal(host: PortalHost, pos: THREE.Vector3): boolean {
  const x = Math.floor(pos.x);
  const y = Math.floor(pos.y);
  const z = Math.floor(pos.z);

  const checkFrameX = (ox: number, oy: number, oz: number) => {
    for (let dx = 0; dx < 2; dx++) {
      for (let dy = 1; dy <= 3; dy++) {
        const b = host.world.getBlock(ox + dx, oy + dy, oz);
        if (b !== Block.AIR && b !== Block.PORTAL) return false;
      }
    }
    if (host.world.getBlock(ox, oy, oz) !== Block.OBSIDIAN || host.world.getBlock(ox + 1, oy, oz) !== Block.OBSIDIAN) return false;
    if (host.world.getBlock(ox, oy + 4, oz) !== Block.OBSIDIAN || host.world.getBlock(ox + 1, oy + 4, oz) !== Block.OBSIDIAN) return false;
    for (let dy = 1; dy <= 3; dy++) {
      if (host.world.getBlock(ox - 1, oy + dy, oz) !== Block.OBSIDIAN) return false;
      if (host.world.getBlock(ox + 2, oy + dy, oz) !== Block.OBSIDIAN) return false;
    }
    return true;
  };

  const checkFrameZ = (ox: number, oy: number, oz: number) => {
    for (let dz = 0; dz < 2; dz++) {
      for (let dy = 1; dy <= 3; dy++) {
        const b = host.world.getBlock(ox, oy + dy, oz + dz);
        if (b !== Block.AIR && b !== Block.PORTAL) return false;
      }
    }
    if (host.world.getBlock(ox, oy, oz) !== Block.OBSIDIAN || host.world.getBlock(ox, oy, oz + 1) !== Block.OBSIDIAN) return false;
    if (host.world.getBlock(ox, oy + 4, oz) !== Block.OBSIDIAN || host.world.getBlock(ox, oy + 4, oz + 1) !== Block.OBSIDIAN) return false;
    for (let dy = 1; dy <= 3; dy++) {
      if (host.world.getBlock(ox, oy + dy, oz - 1) !== Block.OBSIDIAN) return false;
      if (host.world.getBlock(ox, oy + dy, oz + 2) !== Block.OBSIDIAN) return false;
    }
    return true;
  };

  for (let testX = x - 2; testX <= x + 1; testX++) {
    for (let testY = y - 4; testY <= y; testY++) {
      if (checkFrameX(testX, testY, z)) {
        const portalEdits: PortalWorldEdit[] = [];
        for (let dx = 0; dx < 2; dx++) {
          for (let dy = 1; dy <= 3; dy++) {
            portalEdits.push({ x: testX + dx, y: testY + dy, z, block: Block.PORTAL });
          }
        }
        host.applyWorldBatch(portalEdits);
        host.advancements?.award('into_the_nether');
        return true;
      }
    }
  }

  for (let testZ = z - 2; testZ <= z + 1; testZ++) {
    for (let testY = y - 4; testY <= y; testY++) {
      if (checkFrameZ(x, testY, testZ)) {
        const portalEdits: PortalWorldEdit[] = [];
        for (let dz = 0; dz < 2; dz++) {
          for (let dy = 1; dy <= 3; dy++) {
            portalEdits.push({ x, y: testY + dy, z: testZ + dz, block: Block.PORTAL });
          }
        }
        host.applyWorldBatch(portalEdits);
        host.advancements?.award('into_the_nether');
        return true;
      }
    }
  }

  return false;
}
