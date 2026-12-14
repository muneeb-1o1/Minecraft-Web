import * as THREE from 'three';
import { World } from '../world/World';
import { SoundManager } from '../audio/SoundManager';
import { Block, BLOCK_DEFS, ItemId } from '../world/BlockTypes';
import { TerrainGenerator } from '../world/TerrainGenerator';
import { findBlockPath, PathfindBudget, PathWaypoint } from './MobPathfinder';

export enum MobType {
  COW = 'cow',
  PIG = 'pig',
  SHEEP = 'sheep',
  CHICKEN = 'chicken',
  VILLAGER = 'villager',
  ZOMBIE = 'zombie',
  CREEPER = 'creeper',
  ZOMBIE_PIGMAN = 'zombie_pigman',
  GHAST = 'ghast',
  BLAZE = 'blaze',
  FISH = 'fish',
  COD = 'cod',
  SALMON = 'salmon',
  IRON_GOLEM = 'iron_golem',
  SKELETON = 'skeleton',
  SPIDER = 'spider',
  ENDERMAN = 'enderman',
  ENDER_DRAGON = 'ender_dragon',
  WOLF = 'wolf',
  RABBIT = 'rabbit',
  BEE = 'bee',
  SQUID = 'squid'
}

export interface MobDrop {
  id: number;
  count: number;
}

const _avgSchoolDirScratch = new THREE.Vector3();
const _centerSchoolPosScratch = new THREE.Vector3();
const _separateDirScratch = new THREE.Vector3();
const _diffScratch = new THREE.Vector3();
const _zeroKnockbackScratch = new THREE.Vector3(0, 0, 0);

export interface MobSpeciesAssets {
  textures: Record<string, THREE.CanvasTexture>;
  geometries: Record<string, THREE.BufferGeometry>;
  materials: Record<string, THREE.MeshLambertMaterial>;
  headless: boolean;
}

class MobResourceCacheImpl {
  private speciesCache: Map<string, MobSpeciesAssets> = new Map();
  private cachedTextures: Set<THREE.Texture> = new Set();
  private cachedGeometries: Set<THREE.BufferGeometry> = new Set();
  private cachedMaterials: Set<THREE.Material> = new Set();
  public onMaterialCreated: ((mat: THREE.Material) => void) | null = null;

  public getOrCreate(
    speciesKey: string,
    builder: () => Omit<MobSpeciesAssets, 'headless'>
  ): MobSpeciesAssets {
    const hasDom = typeof document !== 'undefined';
    const existing = this.speciesCache.get(speciesKey);
    if (existing && (!existing.headless || !hasDom)) {
      return existing;
    }

    const built = builder();
    const entry: MobSpeciesAssets = {
      ...built,
      headless: !hasDom
    };

    for (const tex of Object.values(entry.textures)) {
      this.cachedTextures.add(tex);
    }
    for (const geo of Object.values(entry.geometries)) {
      this.cachedGeometries.add(geo);
    }
    for (const mat of Object.values(entry.materials)) {
      this.cachedMaterials.add(mat);
      this.onMaterialCreated?.(mat);
    }

    this.speciesCache.set(speciesKey, entry);
    return entry;
  }

  public get(speciesKey: string): MobSpeciesAssets | undefined {
    return this.speciesCache.get(speciesKey);
  }

  public hasTexture(tex: THREE.Texture | null | undefined): boolean {
    return !!tex && this.cachedTextures.has(tex);
  }

  public hasGeometry(geo: THREE.BufferGeometry | null | undefined): boolean {
    return !!geo && this.cachedGeometries.has(geo);
  }

  public hasMaterial(mat: THREE.Material | null | undefined): boolean {
    return !!mat && this.cachedMaterials.has(mat);
  }

  public forEachMaterial(cb: (mat: THREE.Material) => void): void {
    for (const mat of this.cachedMaterials) {
      cb(mat);
    }
  }

  public get size(): number {
    return this.speciesCache.size;
  }
}

export const MobResourceCache = new MobResourceCacheImpl();

let _sharedContactShadowGeo: THREE.CircleGeometry | null = null;
let _sharedContactShadowMat: THREE.MeshBasicMaterial | null = null;

function getSharedContactShadowResources(): {
  geo: THREE.CircleGeometry;
  mat: THREE.MeshBasicMaterial;
} {
  if (!_sharedContactShadowGeo) {
    _sharedContactShadowGeo = new THREE.CircleGeometry(0.5, 16);
    _sharedContactShadowGeo.rotateX(-Math.PI / 2);
  }
  if (!_sharedContactShadowMat) {
    let shadowMap: THREE.CanvasTexture | null = null;
    if (typeof document !== 'undefined') {
      const canvas = document.createElement('canvas');
      canvas.width = 64;
      canvas.height = 64;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        const grad = ctx.createRadialGradient(32, 32, 4, 32, 32, 31);
        grad.addColorStop(0, 'rgba(0, 0, 0, 0.42)');
        grad.addColorStop(0.55, 'rgba(0, 0, 0, 0.18)');
        grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, 64, 64);
      }
      shadowMap = new THREE.CanvasTexture(canvas);
    }
    _sharedContactShadowMat = new THREE.MeshBasicMaterial({
      map: shadowMap,
      color: 0xffffff,
      transparent: true,
      opacity: shadowMap ? 0.92 : 0.28,
      depthWrite: false,
    });
  }
  return { geo: _sharedContactShadowGeo, mat: _sharedContactShadowMat };
}

// Helper to create pixel-perfect procedural canvas textures for mob body parts
function createMobTexture(
  width: number,
  height: number,
  drawFn: (ctx: CanvasRenderingContext2D, w: number, h: number) => void
): THREE.CanvasTexture {
  if (typeof document === 'undefined') {
    return new THREE.CanvasTexture({} as HTMLCanvasElement);
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingEnabled = false;
  drawFn(ctx, width, height);
  const tex = new THREE.CanvasTexture(canvas);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// Texture generators for each mob type with authentic Minecraft pixel art shading
const MobTextures = {
  // --- COW ---
  cowHead: () => createMobTexture(32, 32, (ctx, w, h) => {
    // Rich brown base with pixel shading
    for (let y = 0; y < h; y += 4) {
      for (let x = 0; x < w; x += 4) {
        ctx.fillStyle = (x + y) % 8 === 0 ? '#482e1b' : ((x * y) % 7 === 0 ? '#5a3b23' : '#51331e');
        ctx.fillRect(x, y, 4, 4);
      }
    }
    // White forehead patch
    ctx.fillStyle = '#dedcd4';
    ctx.fillRect(10, 4, 12, 10);
    ctx.fillStyle = '#c8c6be';
    ctx.fillRect(12, 6, 8, 6);

    // Horns on top corners
    ctx.fillStyle = '#b8b4a4';
    ctx.fillRect(2, 0, 6, 6);
    ctx.fillRect(24, 0, 6, 6);
    ctx.fillStyle = '#7a7668';
    ctx.fillRect(4, 0, 2, 4);
    ctx.fillRect(26, 0, 2, 4);

    // Large dark cow eyes with white reflection
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(4, 12, 6, 6);
    ctx.fillRect(22, 12, 6, 6);
    ctx.fillStyle = '#1e1008';
    ctx.fillRect(6, 14, 4, 4);
    ctx.fillRect(22, 14, 4, 4);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(6, 14, 2, 2);
    ctx.fillRect(22, 14, 2, 2);

    // Pink muzzle with dark nostrils
    ctx.fillStyle = '#d3988e';
    ctx.fillRect(6, 20, 20, 12);
    ctx.fillStyle = '#b87c72';
    ctx.fillRect(6, 20, 20, 2);
    ctx.fillStyle = '#3a1a12';
    ctx.fillRect(9, 24, 4, 4);
    ctx.fillRect(19, 24, 4, 4);
  }),

  cowBody: () => createMobTexture(32, 32, (ctx, w, h) => {
    // Base brown hide with shading
    for (let y = 0; y < h; y += 4) {
      for (let x = 0; x < w; x += 4) {
        ctx.fillStyle = (x + y) % 8 === 0 ? '#482e1b' : '#543621';
        ctx.fillRect(x, y, 4, 4);
      }
    }
    // Distinct white hide patches
    ctx.fillStyle = '#dedcd4';
    ctx.fillRect(4, 4, 12, 12);
    ctx.fillRect(16, 16, 12, 12);
    ctx.fillRect(2, 22, 8, 8);
    ctx.fillStyle = '#c5c3ba';
    ctx.fillRect(6, 6, 8, 8);
    ctx.fillRect(18, 18, 8, 8);
  }),

  // --- PIG ---
  pigHead: () => createMobTexture(32, 32, (ctx, w, h) => {
    // Multi-shade pink skin
    for (let y = 0; y < h; y += 4) {
      for (let x = 0; x < w; x += 4) {
        ctx.fillStyle = (x + y) % 8 === 0 ? '#ea8b7e' : '#f09689';
        ctx.fillRect(x, y, 4, 4);
      }
    }
    // Eyes with white sclera and pupil
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(2, 10, 6, 6);
    ctx.fillRect(24, 10, 6, 6);
    ctx.fillStyle = '#111111';
    ctx.fillRect(4, 12, 4, 4);
    ctx.fillRect(24, 12, 4, 4);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(4, 12, 2, 2);
    ctx.fillRect(24, 12, 2, 2);

    // Snout with nostrils
    ctx.fillStyle = '#d9776b';
    ctx.fillRect(8, 18, 16, 10);
    ctx.fillStyle = '#b8584c';
    ctx.fillRect(8, 18, 16, 2);
    ctx.fillStyle = '#4c1812';
    ctx.fillRect(11, 21, 3, 4);
    ctx.fillRect(18, 21, 3, 4);
  }),

  pigBody: () => createMobTexture(32, 32, (ctx, w, h) => {
    for (let y = 0; y < h; y += 4) {
      for (let x = 0; x < w; x += 4) {
        ctx.fillStyle = (x + y) % 8 === 0 ? '#ea8b7e' : ((x * y) % 7 === 0 ? '#df7c6e' : '#f09689');
        ctx.fillRect(x, y, 4, 4);
      }
    }
  }),

  // --- SHEEP ---
  sheepHead: () => createMobTexture(32, 32, (ctx, w, h) => {
    // Wool cap on top
    ctx.fillStyle = '#e4e1d6';
    ctx.fillRect(0, 0, w, 12);
    ctx.fillStyle = '#cfccc0';
    ctx.fillRect(0, 8, w, 4);

    // Tan skin face
    ctx.fillStyle = '#c7ab8e';
    ctx.fillRect(0, 12, w, 20);
    ctx.fillStyle = '#b4987a';
    ctx.fillRect(0, 28, w, 4);

    // Eyes
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(2, 14, 6, 4);
    ctx.fillRect(24, 14, 6, 4);
    ctx.fillStyle = '#26160c';
    ctx.fillRect(4, 14, 4, 4);
    ctx.fillRect(24, 14, 4, 4);

    // Shaded nose
    ctx.fillStyle = '#9e795c';
    ctx.fillRect(12, 24, 8, 4);
  }),

  sheepFleece: () => createMobTexture(32, 32, (ctx, w, h) => {
    // Rich textured fluffy wool with crevice shading
    ctx.fillStyle = '#e6e3d7';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#d2cfc2';
    for (let y = 0; y < h; y += 4) {
      for (let x = 0; x < w; x += 4) {
        if ((x + y) % 8 === 0) {
          ctx.fillRect(x, y, 4, 4);
        }
      }
    }
    ctx.fillStyle = '#bfbbb0';
    for (let y = 2; y < h; y += 8) {
      for (let x = 2; x < w; x += 8) {
        ctx.fillRect(x, y, 2, 2);
      }
    }
  }),

  // --- CHICKEN ---
  chickenHead: () => createMobTexture(16, 16, (ctx, w, h) => {
    ctx.fillStyle = '#f8f8f8';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#e5e5e5';
    ctx.fillRect(0, 12, w, 4);
    // Dark eyes
    ctx.fillStyle = '#111111';
    ctx.fillRect(1, 4, 3, 3);
    ctx.fillRect(12, 4, 3, 3);
    // Red comb
    ctx.fillStyle = '#c52424';
    ctx.fillRect(5, 0, 6, 3);
    // Yellow beak
    ctx.fillStyle = '#e69a23';
    ctx.fillRect(5, 7, 6, 4);
    // Red wattle
    ctx.fillStyle = '#c52424';
    ctx.fillRect(6, 11, 4, 4);
  }),

  // --- VILLAGER ---
  villagerHead: () => createMobTexture(32, 32, (ctx, w, h) => {
    // Shaded tan skin
    for (let y = 0; y < h; y += 4) {
      for (let x = 0; x < w; x += 4) {
        ctx.fillStyle = (x + y) % 8 === 0 ? '#b67e52' : '#be885d';
        ctx.fillRect(x, y, 4, 4);
      }
    }
    // Brown villager hood band at top
    ctx.fillStyle = '#4c301c';
    ctx.fillRect(0, 0, w, 6);

    // Thick unibrow
    ctx.fillStyle = '#3c2211';
    ctx.fillRect(4, 10, 24, 4);

    // Green emerald eyes with white sclera
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(4, 14, 6, 4);
    ctx.fillRect(22, 14, 6, 4);
    ctx.fillStyle = '#267b32';
    ctx.fillRect(6, 14, 4, 4);
    ctx.fillRect(22, 14, 4, 4);
    ctx.fillStyle = '#174f1f';
    ctx.fillRect(6, 16, 2, 2);
    ctx.fillRect(22, 16, 2, 2);

    // Mouth
    ctx.fillStyle = '#552f16';
    ctx.fillRect(10, 26, 12, 3);
  }),
  villagerRobe: () => createMobTexture(32, 32, (ctx, w, h) => {
    // Rich textured brown robe
    for (let y = 0; y < h; y += 4) {
      for (let x = 0; x < w; x += 4) {
        ctx.fillStyle = (x + y) % 8 === 0 ? '#482d1a' : '#563620';
        ctx.fillRect(x, y, 4, 4);
      }
    }
    // Emerald green belt trim
    ctx.fillStyle = '#22772c';
    ctx.fillRect(0, 16, w, 4);
    ctx.fillStyle = '#14521c';
    ctx.fillRect(12, 16, 8, 4);
  }),

  // --- ZOMBIE ---
  zombieHead: () => createMobTexture(32, 32, (ctx, w, h) => {
    // Rotting decayed skin noise
    for (let y = 0; y < h; y += 4) {
      for (let x = 0; x < w; x += 4) {
        ctx.fillStyle = (x + y) % 8 === 0 ? '#386328' : ((x * y) % 5 === 0 ? '#2c4e1f' : '#447532');
        ctx.fillRect(x, y, 4, 4);
      }
    }
    // Dark mossy hair
    ctx.fillStyle = '#223e17';
    ctx.fillRect(0, 0, w, 8);
    ctx.fillRect(0, 6, 4, 4);
    ctx.fillRect(28, 6, 4, 4);

    // Hollow dark sunken eyes
    ctx.fillStyle = '#0f1f0a';
    ctx.fillRect(4, 12, 6, 6);
    ctx.fillRect(22, 12, 6, 6);
    ctx.fillStyle = '#060d04';
    ctx.fillRect(6, 14, 3, 3);
    ctx.fillRect(23, 14, 3, 3);

    // Mouth
    ctx.fillStyle = '#16290f';
    ctx.fillRect(10, 22, 12, 4);
  }),
  zombieShirt: () => createMobTexture(32, 32, (ctx, w, h) => {
    for (let y = 0; y < h; y += 4) {
      for (let x = 0; x < w; x += 4) {
        ctx.fillStyle = (x + y) % 8 === 0 ? '#1f707d' : '#278b9b';
        ctx.fillRect(x, y, 4, 4);
      }
    }
    // Collar & torn hem
    ctx.fillStyle = '#16555f';
    ctx.fillRect(10, 0, 12, 8);
    ctx.fillRect(0, 28, w, 4);
  }),
  zombiePants: () => createMobTexture(16, 16, (ctx, w, h) => {
    ctx.fillStyle = '#252c54';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#1a1f3c';
    ctx.fillRect(0, 10, w, 6);
  }),

  // --- CREEPER ---
  creeperHead: () => createMobTexture(32, 32, (ctx, w, h) => {
    // 4-shade green camouflage noise grid
    const greens = ['#3d8a2d', '#4ba537', '#5db747', '#327224', '#55af3f'];
    for (let y = 0; y < h; y += 4) {
      for (let x = 0; x < w; x += 4) {
        ctx.fillStyle = greens[(x * 7 + y * 13) % greens.length];
        ctx.fillRect(x, y, 4, 4);
      }
    }
    // Iconic pixel-perfect Creeper Face (pure black)
    ctx.fillStyle = '#0b1609';
    // Eyes (6x6 each)
    ctx.fillRect(4, 8, 6, 6);
    ctx.fillRect(22, 8, 6, 6);
    // Center nose block (8x8)
    ctx.fillRect(12, 14, 8, 8);
    // Mouth sides dropping down (4x10 each)
    ctx.fillRect(8, 18, 4, 10);
    ctx.fillRect(20, 18, 4, 10);
    // Mouth bottom horizontal bars
    ctx.fillRect(8, 24, 6, 4);
    ctx.fillRect(18, 24, 6, 4);
  }),
  creeperBody: () => createMobTexture(32, 32, (ctx, w, h) => {
    const greens = ['#3d8a2d', '#4ba537', '#5db747', '#327224', '#55af3f'];
    for (let y = 0; y < h; y += 4) {
      for (let x = 0; x < w; x += 4) {
        ctx.fillStyle = greens[(x * 11 + y * 5) % greens.length];
        ctx.fillRect(x, y, 4, 4);
      }
    }
  }),

  // --- ZOMBIE PIGMAN ---
  pigmanHead: () => createMobTexture(32, 32, (ctx, w, h) => {
    // Left half: Pink pig skin (#f8a5c2)
    for (let y = 0; y < h; y += 4) {
      for (let x = 0; x < w / 2; x += 4) {
        ctx.fillStyle = (x + y) % 8 === 0 ? '#f78fb3' : '#f8a5c2';
        ctx.fillRect(x, y, 4, 4);
      }
    }
    // Right half: Rotting decayed green flesh (#386328)
    for (let y = 0; y < h; y += 4) {
      for (let x = w / 2; x < w; x += 4) {
        ctx.fillStyle = (x + y) % 8 === 0 ? '#2c4e1f' : '#386328';
        ctx.fillRect(x, y, 4, 4);
      }
    }
    // Pig snout
    ctx.fillStyle = '#e77f98';
    ctx.fillRect(4, 18, 8, 6);
    ctx.fillStyle = '#000000';
    ctx.fillRect(4, 12, 4, 4); // Eye left
    // Right rotting eye socket & bone
    ctx.fillStyle = '#1e272e';
    ctx.fillRect(18, 10, 8, 8);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(20, 12, 4, 4);
    // Exposed skull bone teeth
    ctx.fillStyle = '#f5f6fa';
    ctx.fillRect(18, 20, 10, 6);
  }),
  pigmanBody: () => createMobTexture(32, 32, (ctx, w, h) => {
    for (let y = 0; y < h; y += 4) {
      for (let x = 0; x < w; x += 4) {
        ctx.fillStyle = x < 16 ? '#386328' : '#f8a5c2';
        ctx.fillRect(x, y, 4, 4);
      }
    }
    // Exposed ribs
    ctx.fillStyle = '#ecf0f1';
    ctx.fillRect(6, 10, 20, 3);
    ctx.fillRect(6, 16, 20, 3);
    // Golden waist belt
    ctx.fillStyle = '#f1c40f';
    ctx.fillRect(0, 26, w, 4);
  }),
  pigmanLimb: () => createMobTexture(16, 32, (ctx, w, h) => {
    for (let y = 0; y < h; y += 4) {
      for (let x = 0; x < w; x += 4) {
        ctx.fillStyle = y < 16 ? '#386328' : '#f8a5c2';
        ctx.fillRect(x, y, 4, 4);
      }
    }
  }),

  // --- GHAST ---
  ghastBody: (isCharging: boolean) => createMobTexture(64, 64, (ctx, w, h) => {
    // Pale ghostly white with soft noise
    for (let y = 0; y < h; y += 4) {
      for (let x = 0; x < w; x += 4) {
        ctx.fillStyle = (x + y) % 8 === 0 ? '#ebeff2' : '#f5f6fa';
        ctx.fillRect(x, y, 4, 4);
      }
    }
    if (isCharging) {
      // Blazing furious glowing red eyes
      ctx.fillStyle = '#e84118';
      ctx.fillRect(12, 16, 12, 12);
      ctx.fillRect(40, 16, 12, 12);
      ctx.fillStyle = '#c23616';
      ctx.fillRect(14, 18, 8, 8);
      ctx.fillRect(42, 18, 8, 8);
      // Gaping round red mouth shooting fire
      ctx.fillStyle = '#8b0000';
      ctx.fillRect(22, 36, 20, 20);
      ctx.fillStyle = '#c23616';
      ctx.fillRect(26, 40, 12, 12);
    } else {
      // Sad closed sorrowful weeping eyes
      ctx.fillStyle = '#718093';
      ctx.fillRect(12, 22, 12, 4);
      ctx.fillRect(40, 22, 12, 4);
      // Tear trails
      ctx.fillStyle = '#a4b0be';
      ctx.fillRect(16, 26, 4, 12);
      ctx.fillRect(44, 26, 4, 12);
      // Small sad mouth
      ctx.fillStyle = '#718093';
      ctx.fillRect(28, 44, 8, 4);
    }
  }),
  ghastTentacle: () => createMobTexture(16, 32, (ctx, w, h) => {
    for (let y = 0; y < h; y += 4) {
      for (let x = 0; x < w; x += 4) {
        ctx.fillStyle = (x * y) % 6 === 0 ? '#dcdde1' : '#f5f6fa';
        ctx.fillRect(x, y, 4, 4);
      }
    }
  }),

  // --- BLAZE ---
  blazeCore: () => createMobTexture(32, 32, (ctx, w, h) => {
    const fires = ['#f1c40f', '#e67e22', '#d35400', '#f39c12'];
    for (let y = 0; y < h; y += 4) {
      for (let x = 0; x < w; x += 4) {
        ctx.fillStyle = fires[(x * 7 + y * 13) % fires.length];
        ctx.fillRect(x, y, 4, 4);
      }
    }
    // Intense glowing eyes
    ctx.fillStyle = '#fff200';
    ctx.fillRect(6, 12, 6, 6);
    ctx.fillRect(20, 12, 6, 6);
    ctx.fillStyle = '#1e272e';
    ctx.fillRect(8, 14, 2, 2);
    ctx.fillRect(22, 14, 2, 2);
  }),
  blazeRod: () => createMobTexture(16, 32, (ctx, w, h) => {
    const rodColors = ['#f1c40f', '#f39c12', '#e67e22', '#d35400'];
    for (let y = 0; y < h; y += 4) {
      for (let x = 0; x < w; x += 4) {
        ctx.fillStyle = rodColors[(x + y * 3) % rodColors.length];
        ctx.fillRect(x, y, 4, 4);
      }
    }
    ctx.fillStyle = '#fff200';
    ctx.fillRect(4, 4, 4, 24);
  }),
  // --- FISH (COD / SALMON / TROPICAL FISH) ---
  fishBody: () => createMobTexture(16, 16, (ctx, w, h) => {
    // Silvery cyan-gray cod body with gradient and scales
    ctx.fillStyle = '#6b8994';
    ctx.fillRect(0, 0, 16, 16);
    // Darker dorsal back
    ctx.fillStyle = '#4c646e';
    ctx.fillRect(0, 0, 16, 4);
    // Lighter belly
    ctx.fillStyle = '#9cb6bf';
    ctx.fillRect(0, 10, 16, 6);
    // Fish eyes
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(2, 4, 3, 3);
    ctx.fillStyle = '#1a1a1a';
    ctx.fillRect(3, 5, 2, 2);
    // Scale shading
    for (let y = 4; y < 10; y += 2) {
      for (let x = 4; x < 14; x += 3) {
        ctx.fillStyle = '#59747d';
        ctx.fillRect(x, y, 2, 1);
      }
    }
  }),
  fishTail: () => createMobTexture(16, 16, (ctx, w, h) => {
    ctx.clearRect(0, 0, 16, 16);
    ctx.fillStyle = '#4c646e';
    ctx.fillRect(4, 2, 4, 12);
    ctx.fillStyle = '#6b8994';
    ctx.fillRect(8, 0, 6, 16);
    ctx.fillStyle = '#9cb6bf';
    ctx.fillRect(10, 4, 4, 8);
  }),
  salmonBody: () => createMobTexture(16, 16, (ctx, w, h) => {
    // Red-pink salmon with dark olive head
    ctx.fillStyle = '#c0392b';
    ctx.fillRect(0, 0, 16, 16);
    // Olive green head
    ctx.fillStyle = '#27ae60';
    ctx.fillRect(0, 0, 5, 16);
    // Pale salmon belly
    ctx.fillStyle = '#e74c3c';
    ctx.fillRect(5, 10, 11, 6);
    // Black eyes
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(2, 4, 3, 3);
    ctx.fillStyle = '#111111';
    ctx.fillRect(2, 5, 2, 2);
  }),
  salmonTail: () => createMobTexture(16, 16, (ctx, w, h) => {
    ctx.clearRect(0, 0, 16, 16);
    ctx.fillStyle = '#1e824c';
    ctx.fillRect(4, 2, 4, 12);
    ctx.fillStyle = '#27ae60';
    ctx.fillRect(8, 0, 6, 16);
  }),
  tropicalFishBody: () => createMobTexture(16, 16, (ctx, w, h) => {
    // Vibrant orange clownfish with bold white stripes
    ctx.fillStyle = '#e67e22';
    ctx.fillRect(0, 0, 16, 16);
    // White vertical stripes with dark outlines
    ctx.fillStyle = '#111111';
    ctx.fillRect(4, 0, 4, 16);
    ctx.fillRect(10, 0, 4, 16);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(5, 0, 2, 16);
    ctx.fillRect(11, 0, 2, 16);
    // Eye
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(1, 4, 3, 3);
    ctx.fillStyle = '#000000';
    ctx.fillRect(2, 5, 2, 2);
  }),
  tropicalFishTail: () => createMobTexture(16, 16, (ctx, w, h) => {
    ctx.clearRect(0, 0, 16, 16);
    ctx.fillStyle = '#d35400';
    ctx.fillRect(4, 2, 4, 12);
    ctx.fillStyle = '#e67e22';
    ctx.fillRect(8, 0, 6, 16);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(8, 4, 4, 8);
  }),

  // --- IRON GOLEM ---
  ironGolemHead: () => createMobTexture(32, 32, (ctx, w, h) => {
    // Pale weathered iron/stone
    for (let y = 0; y < h; y += 4) {
      for (let x = 0; x < w; x += 4) {
        ctx.fillStyle = (x + y) % 8 === 0 ? '#d2cec5' : ((x * y) % 6 === 0 ? '#b8b2a7' : '#c8c2b7');
        ctx.fillRect(x, y, 4, 4);
      }
    }
    // Heavy villager-style stone brow
    ctx.fillStyle = '#8e887d';
    ctx.fillRect(4, 8, 24, 4);
    // Red glowing irises with black pupils
    ctx.fillStyle = '#111111';
    ctx.fillRect(6, 12, 6, 4);
    ctx.fillRect(20, 12, 6, 4);
    ctx.fillStyle = '#d62424';
    ctx.fillRect(8, 12, 2, 4);
    ctx.fillRect(22, 12, 2, 4);
    // Stone mouth
    ctx.fillStyle = '#6e685f';
    ctx.fillRect(10, 24, 12, 2);
  }),
  ironGolemBody: () => createMobTexture(32, 32, (ctx, w, h) => {
    // Heavy layered iron armor plates
    for (let y = 0; y < h; y += 4) {
      for (let x = 0; x < w; x += 4) {
        ctx.fillStyle = (x + y) % 8 === 0 ? '#ccc8bf' : '#bcb6ab';
        ctx.fillRect(x, y, 4, 4);
      }
    }
    // Trailing vine / moss tendrils on torso and shoulders
    ctx.fillStyle = '#3f722a';
    ctx.fillRect(4, 0, 4, 16);
    ctx.fillRect(8, 8, 4, 8);
    ctx.fillRect(20, 4, 4, 20);
    ctx.fillRect(24, 12, 4, 12);
    ctx.fillStyle = '#5c963e';
    ctx.fillRect(4, 4, 2, 8);
    ctx.fillRect(20, 8, 2, 10);
    // Metallic rivet bolts
    ctx.fillStyle = '#7a746a';
    ctx.fillRect(2, 2, 2, 2);
    ctx.fillRect(28, 2, 2, 2);
    ctx.fillRect(2, 28, 2, 2);
    ctx.fillRect(28, 28, 2, 2);
  }),
  ironGolemArm: () => createMobTexture(16, 32, (ctx, w, h) => {
    for (let y = 0; y < h; y += 4) {
      for (let x = 0; x < w; x += 4) {
        ctx.fillStyle = (x + y) % 6 === 0 ? '#c5bfb4' : '#b2aba0';
        ctx.fillRect(x, y, 4, 4);
      }
    }
    // Moss patch on shoulder
    ctx.fillStyle = '#3f722a';
    ctx.fillRect(0, 0, 8, 8);
    ctx.fillRect(4, 8, 4, 6);
  }),
  ironGolemLeg: () => createMobTexture(16, 32, (ctx, w, h) => {
    for (let y = 0; y < h; y += 4) {
      for (let x = 0; x < w; x += 4) {
        ctx.fillStyle = (x + y) % 6 === 0 ? '#b8b2a6' : '#a7a195';
        ctx.fillRect(x, y, 4, 4);
      }
    }
    // Anvil base
    ctx.fillStyle = '#6f695e';
    ctx.fillRect(0, 24, w, 8);
  }),

  // --- WOLF ---
  wolfHead: () => createMobTexture(32, 32, (ctx, w, h) => {
    for (let y = 0; y < h; y += 4) {
      for (let x = 0; x < w; x += 4) {
        ctx.fillStyle = (x + y) % 8 === 0 ? '#d8d5ce' : '#c9c6be';
        ctx.fillRect(x, y, 4, 4);
      }
    }
    ctx.fillStyle = '#9e9b93';
    ctx.fillRect(0, 0, w, 6);
    // Crisp dark eyes
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(4, 14, 6, 4);
    ctx.fillRect(22, 14, 6, 4);
    ctx.fillStyle = '#18181a';
    ctx.fillRect(6, 14, 4, 4);
    ctx.fillRect(22, 14, 4, 4);
    // Muzzle pale band
    ctx.fillStyle = '#ebe8e0';
    ctx.fillRect(8, 20, 16, 12);
    ctx.fillStyle = '#242222';
    ctx.fillRect(12, 22, 8, 4);
  }),
  wolfBody: () => createMobTexture(32, 32, (ctx, w, h) => {
    for (let y = 0; y < h; y += 4) {
      for (let x = 0; x < w; x += 4) {
        ctx.fillStyle = (x + y) % 8 === 0 ? '#d6d2c9' : ((x * y) % 7 === 0 ? '#bcb8ae' : '#cbc7be');
        ctx.fillRect(x, y, 4, 4);
      }
    }
    // Lighter ruff & belly shading
    ctx.fillStyle = '#e5e2d9';
    ctx.fillRect(0, 0, w, 8);
  }),

  // --- RABBIT ---
  rabbitHead: () => createMobTexture(16, 16, (ctx, w, h) => {
    for (let y = 0; y < h; y += 2) {
      for (let x = 0; x < w; x += 2) {
        ctx.fillStyle = (x + y) % 4 === 0 ? '#b78b62' : '#c69a70';
        ctx.fillRect(x, y, 2, 2);
      }
    }
    ctx.fillStyle = '#1d140e';
    ctx.fillRect(2, 6, 3, 3);
    ctx.fillRect(11, 6, 3, 3);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(2, 6, 1, 1);
    ctx.fillRect(11, 6, 1, 1);
    // Pink bunny nose
    ctx.fillStyle = '#e8969e';
    ctx.fillRect(6, 10, 4, 2);
  }),
  rabbitBody: () => createMobTexture(16, 16, (ctx, w, h) => {
    for (let y = 0; y < h; y += 2) {
      for (let x = 0; x < w; x += 2) {
        ctx.fillStyle = (x + y) % 4 === 0 ? '#b3865c' : '#c89e74';
        ctx.fillRect(x, y, 2, 2);
      }
    }
    ctx.fillStyle = '#e8d8c6';
    ctx.fillRect(4, 10, 8, 6);
  }),

  // --- BEE ---
  beeHead: () => createMobTexture(16, 16, (ctx, w, h) => {
    ctx.fillStyle = '#ebb424';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#332418';
    ctx.fillRect(0, 0, w, 4);
    // Bright pixel azure eyes
    ctx.fillStyle = '#18181c';
    ctx.fillRect(1, 5, 4, 6);
    ctx.fillRect(11, 5, 4, 6);
    ctx.fillStyle = '#9be8ff';
    ctx.fillRect(2, 6, 2, 2);
    ctx.fillRect(12, 6, 2, 2);
  }),
  beeBody: () => createMobTexture(16, 16, (ctx, w, h) => {
    ctx.fillStyle = '#ebb424';
    ctx.fillRect(0, 0, w, h);
    // Characteristic alternating bumblebee charcoal bands
    ctx.fillStyle = '#2d2015';
    ctx.fillRect(0, 3, w, 3);
    ctx.fillRect(0, 9, w, 3);
    ctx.fillRect(0, 14, w, 2);
    ctx.fillStyle = '#ffd54f';
    ctx.fillRect(2, 0, 12, 2);
  }),

  // --- SQUID ---
  squidBody: () => createMobTexture(32, 32, (ctx, w, h) => {
    for (let y = 0; y < h; y += 4) {
      for (let x = 0; x < w; x += 4) {
        ctx.fillStyle = (x + y) % 8 === 0 ? '#2b3e5a' : ((x * y) % 5 === 0 ? '#1e2c44' : '#354b6b');
        ctx.fillRect(x, y, 4, 4);
      }
    }
    // Native squid eyes & mottled suckers
    ctx.fillStyle = '#7c8ca3';
    ctx.fillRect(8, 6, 4, 4);
    ctx.fillRect(20, 18, 4, 4);
    ctx.fillStyle = '#f2efe4';
    ctx.fillRect(4, 22, 6, 6);
    ctx.fillRect(22, 22, 6, 6);
    ctx.fillStyle = '#141720';
    ctx.fillRect(6, 24, 3, 3);
    ctx.fillRect(23, 24, 3, 3);
  })
};

export class Mob {
  public id: number;
  public type: MobType;
  public position: THREE.Vector3;
  public prevPosition: THREE.Vector3;
  public velocity: THREE.Vector3;
  public rotationY: number = 0;
  public prevRotationY: number = 0;
  public health: number;
  public maxHealth: number;
  public daylightBurnTimer: number = 0;
  private dragonOrbitTime: number = 0;
  private navPath: PathWaypoint[] = [];
  private navIndex: number = 0;
  private navRepathTimer: number = 0;
  private navLastGoalX: number = NaN;
  private navLastGoalY: number = NaN;
  private navLastGoalZ: number = NaN;
  private navStuckTimer: number = 0;
  private navLastCheckX: number = 0;
  private navLastCheckZ: number = 0;

  private static dampFactor(base60Hz: number, dt: number): number {
    return Math.pow(base60Hz, Math.max(0, dt) * 60);
  }

  public width: number;
  public height: number;
  public depth: number;

  public group: THREE.Group;
  public headGroup: THREE.Group;
  public bodyMesh!: THREE.Mesh;
  public legMeshes: THREE.Mesh[] = [];
  public armMeshes: THREE.Mesh[] = [];
  public materials: THREE.MeshLambertMaterial[] = [];
  private materialBaseColors: Map<THREE.MeshLambertMaterial, THREE.Color> = new Map();
  private mobTextures: THREE.Texture[] = [];
  private partBindings: { mesh: THREE.Mesh; idleMaterial: THREE.MeshLambertMaterial }[] = [];
  private hurtMaterials: Map<THREE.MeshLambertMaterial, THREE.MeshLambertMaterial> | null = null;
  private shadowCasterMeshes: Set<THREE.Mesh> = new Set();
  private creeperFuseFlashing: boolean = false;

  public isAlive: boolean = true;
  public onGround: boolean = false;
  public inWater: boolean = false;

  public hurtTimer: number = 0;
  private soundTimer: number = 2 + Math.random() * 5;
  private aiTimer: number = 0;
  private walkCycle: number = 0;
  private moveSpeed: number = 2.2;
  private isMoving: boolean = false;
  public wanderDir: THREE.Vector3 = new THREE.Vector3();
  public panicTimer: number = 0;

  // Hostile mob specifics
  public isHostile: boolean = false;
  public attackCooldown: number = 0;
  public creeperFuseTimer: number = 0;
  public isHissing: boolean = false;

  // Nether & Phase 3 Boss/Hostile mob specific state
  public isAngry: boolean = false;
  public isBoss: boolean = false;
  public onPigmanAggro?: (pos: THREE.Vector3) => void;
  public onSpawnFireball?: (pos: THREE.Vector3, dir: THREE.Vector3) => void;
  public onSpawnArrow?: (pos: THREE.Vector3, dir: THREE.Vector3) => void;
  public onTeleport?: (from: THREE.Vector3, to: THREE.Vector3) => void;
  public tentacleMeshes: THREE.Mesh[] = [];
  public blazeRods: THREE.Mesh[] = [];
  public wingMeshes: THREE.Mesh[] = [];
  public tailMeshes: THREE.Mesh[] = [];
  public ghastAttackTimer: number = 0;
  public ghastCharging: boolean = false;
  public ghastBodyMesh?: THREE.Mesh;
  public ghastCalmMat?: THREE.MeshLambertMaterial;
  public ghastChargeMat?: THREE.MeshLambertMaterial;
  public swordMesh?: THREE.Group;
  public fishTailMesh?: THREE.Mesh;
  public fishFinMeshL?: THREE.Mesh;
  public fishFinMeshR?: THREE.Mesh;
  public fishVariant: 'cod' | 'salmon' = 'cod';
  public activeEndCrystals: number = 0;
  public crystalHealTimer: number = 0;
  public dragonOrbitAngle: number = 0;
  public teleportCooldown: number = 0;
  public pounceCooldown: number = 0;
  public isTamed: boolean = false;
  public isSitting: boolean = false;
  public isSheared: boolean = false;
  public shearRegrowTimer: number = 0;
  public sheepCoatVariant: 'white' | 'light_grey' | 'brown' | 'pink' = 'white';
  public wolfCollarMesh?: THREE.Mesh;
  public hoverPhase: number = Math.random() * Math.PI * 2;
  private cachedWorld?: World;
  public get isFish(): boolean {
    return this.type === MobType.FISH || this.type === MobType.COD || this.type === MobType.SALMON;
  }
  public get isAquatic(): boolean {
    return this.isFish || this.type === MobType.SQUID;
  }
  public get isAerial(): boolean {
    return this.type === MobType.BEE;
  }

  // Food Luring & Breeding
  public isLured: boolean = false;
  public inLove: number = 0;
  public isBaby: boolean = false;
  public growUpTimer: number = 0;
  public onSpawnHearts?: (pos: THREE.Vector3) => void;

  private scene: THREE.Scene;
  private sounds: SoundManager;
  private contactShadow?: THREE.Mesh;

  constructor(id: number, type: MobType, pos: THREE.Vector3, scene: THREE.Scene, sounds: SoundManager) {
    this.id = id;
    this.type = type;
    this.position = pos.clone();
    this.prevPosition = pos.clone();
    this.navLastCheckX = pos.x;
    this.navLastCheckZ = pos.z;
    this.velocity = new THREE.Vector3();
    this.scene = scene;
    this.sounds = sounds;

    this.group = new THREE.Group();
    this.headGroup = new THREE.Group();
    this.group.add(this.headGroup);

    // Default dimensions and health
    switch (type) {
      case MobType.COW:
        this.width = 0.9;
        this.height = 1.3;
        this.depth = 1.2;
        this.health = this.maxHealth = 10;
        this.buildCow();
        break;
      case MobType.PIG:
        this.width = 0.85;
        this.height = 0.9;
        this.depth = 1.1;
        this.health = this.maxHealth = 10;
        this.buildPig();
        break;
      case MobType.SHEEP: {
        this.width = 0.9;
        this.height = 1.3;
        this.depth = 1.2;
        this.health = this.maxHealth = 8;
        const roll = (Math.abs(id * 37) % 100);
        this.sheepCoatVariant = roll < 2 ? 'pink' : roll < 12 ? 'brown' : roll < 28 ? 'light_grey' : 'white';
        this.buildSheep();
        break;
      }
      case MobType.CHICKEN:
        this.width = 0.5;
        this.height = 0.7;
        this.depth = 0.5;
        this.health = this.maxHealth = 4;
        this.moveSpeed = 1.8;
        this.buildChicken();
        break;
      case MobType.VILLAGER:
        this.width = 0.6;
        this.height = 1.95;
        this.depth = 0.6;
        this.health = this.maxHealth = 20;
        this.buildVillager();
        break;
      case MobType.ZOMBIE:
        this.width = 0.6;
        this.height = 1.95;
        this.depth = 0.6;
        this.health = this.maxHealth = 20;
        this.isHostile = true;
        this.moveSpeed = 3.0;
        this.buildZombie();
        break;
      case MobType.CREEPER:
        this.width = 0.6;
        this.height = 1.7;
        this.depth = 0.6;
        this.health = this.maxHealth = 20;
        this.isHostile = true;
        this.moveSpeed = 2.8;
        this.buildCreeper();
        break;
      case MobType.ZOMBIE_PIGMAN:
        this.width = 0.6;
        this.height = 1.95;
        this.depth = 0.6;
        this.health = this.maxHealth = 20;
        this.isHostile = false; // Neutral until attacked!
        this.moveSpeed = 2.4;
        this.buildZombiePigman();
        break;
      case MobType.GHAST:
        this.width = 2.4;
        this.height = 2.4;
        this.depth = 2.4;
        this.health = this.maxHealth = 10;
        this.isHostile = true;
        this.moveSpeed = 3.2;
        this.buildGhast();
        break;
      case MobType.BLAZE:
        this.width = 0.8;
        this.height = 1.8;
        this.depth = 0.8;
        this.health = this.maxHealth = 20;
        this.isHostile = true;
        this.moveSpeed = 2.5;
        this.buildBlaze();
        break;
      case MobType.FISH:
      case MobType.COD:
      case MobType.SALMON:
        this.width = 0.35;
        this.height = 0.3;
        this.depth = 0.55;
        this.health = this.maxHealth = 6;
        this.isHostile = false;
        this.moveSpeed = 2.4;
        if (type === MobType.SALMON) {
          this.fishVariant = 'salmon';
        } else if (type === MobType.COD) {
          this.fishVariant = 'cod';
        } else {
          this.fishVariant = Math.random() < 0.5 ? 'cod' : 'salmon';
        }
        this.buildFish(this.fishVariant);
        break;
      case MobType.IRON_GOLEM:
        this.width = 1.4;
        this.height = 2.7;
        this.depth = 1.0;
        this.health = this.maxHealth = 50;
        this.isHostile = false;
        this.moveSpeed = 2.2;
        this.buildIronGolem();
        break;
      case MobType.SKELETON:
        this.width = 0.6;
        this.height = 1.95;
        this.depth = 0.6;
        this.health = this.maxHealth = 20;
        this.isHostile = true;
        this.moveSpeed = 2.6;
        this.buildSkeleton();
        break;
      case MobType.SPIDER:
        this.width = 1.35;
        this.height = 0.9;
        this.depth = 1.35;
        this.health = this.maxHealth = 16;
        this.isHostile = true;
        this.moveSpeed = 3.5;
        this.buildSpider();
        break;
      case MobType.ENDERMAN:
        this.width = 0.65;
        this.height = 2.9;
        this.depth = 0.65;
        this.health = this.maxHealth = 40;
        this.isHostile = false;
        this.moveSpeed = 3.9;
        this.buildEnderman();
        break;
      case MobType.ENDER_DRAGON:
        this.width = 4.6;
        this.height = 2.8;
        this.depth = 4.6;
        this.health = this.maxHealth = 200;
        this.isHostile = true;
        this.isBoss = true;
        this.moveSpeed = 9.0;
        this.buildEnderDragon();
        break;
      case MobType.WOLF:
        this.width = 0.6;
        this.height = 0.85;
        this.depth = 0.95;
        this.health = this.maxHealth = 8;
        this.isHostile = false;
        this.moveSpeed = 3.1;
        this.buildWolf();
        break;
      case MobType.RABBIT:
        this.width = 0.4;
        this.height = 0.5;
        this.depth = 0.55;
        this.health = this.maxHealth = 4;
        this.isHostile = false;
        this.moveSpeed = 2.9;
        this.buildRabbit();
        break;
      case MobType.BEE:
        this.width = 0.5;
        this.height = 0.5;
        this.depth = 0.6;
        this.health = this.maxHealth = 6;
        this.isHostile = false;
        this.moveSpeed = 2.6;
        this.buildBee();
        break;
      case MobType.SQUID:
        this.width = 0.8;
        this.height = 0.95;
        this.depth = 0.8;
        this.health = this.maxHealth = 10;
        this.isHostile = false;
        this.moveSpeed = 1.65;
        this.buildSquid();
        break;
    }

    // Cast shadows only from primary body/head torso meshes; keep small limbs/fins/tails shadow-cast free
    this.group.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        const mesh = child as THREE.Mesh;
        mesh.castShadow = this.shadowCasterMeshes.has(mesh);
        mesh.receiveShadow = true;
      }
    });
    if (!this.isAquatic && type !== MobType.GHAST && type !== MobType.ENDER_DRAGON) {
      const { geo, mat } = getSharedContactShadowResources();
      const shadowMesh = new THREE.Mesh(geo, mat);
      shadowMesh.scale.set(this.width * 1.15, 1, this.depth * 1.15);
      shadowMesh.position.set(0, 0.018, 0);
      shadowMesh.userData.sharedContactShadow = true;
      shadowMesh.castShadow = false;
      shadowMesh.receiveShadow = false;
      this.contactShadow = shadowMesh;
      this.group.add(shadowMesh);
    }
    this.group.position.copy(this.position);
    this.scene.add(this.group);
  }

  private registerPartMesh(
    mesh: THREE.Mesh,
    idleMaterial: THREE.MeshLambertMaterial,
    castShadow: boolean
  ): THREE.Mesh {
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;
    mesh.userData.sharedMobAsset = true;
    if (castShadow) {
      this.shadowCasterMeshes.add(mesh);
    }
    this.partBindings.push({ mesh, idleMaterial });
    this.addMaterial(idleMaterial);
    return mesh;
  }

  private setPartIdleMaterial(mesh: THREE.Mesh | undefined, idleMaterial: THREE.MeshLambertMaterial | undefined) {
    if (!mesh || !idleMaterial) return;
    for (let i = 0; i < this.partBindings.length; i++) {
      if (this.partBindings[i].mesh === mesh) {
        this.partBindings[i].idleMaterial = idleMaterial;
        break;
      }
    }
    if (this.hurtTimer <= 0 && !this.creeperFuseFlashing) {
      mesh.material = idleMaterial;
    }
  }

  // --- MOB 3D VOXEL MODEL BUILDERS ---

  private buildCow() {
    const assets = MobResourceCache.getOrCreate(MobType.COW, () => {
      const headTex = MobTextures.cowHead();
      const bodyTex = MobTextures.cowBody();
      return {
        textures: { head: headTex, body: bodyTex },
        materials: {
          head: new THREE.MeshLambertMaterial({ map: headTex }),
          body: new THREE.MeshLambertMaterial({ map: bodyTex }),
          leg: new THREE.MeshLambertMaterial({ color: 0x583b23 }),
          horn: new THREE.MeshLambertMaterial({ color: 0xd9d5c5 }),
          udder: new THREE.MeshLambertMaterial({ color: 0xdda096 })
        },
        geometries: {
          body: new THREE.BoxGeometry(0.85, 0.8, 1.2),
          udder: new THREE.BoxGeometry(0.3, 0.15, 0.35),
          head: new THREE.BoxGeometry(0.55, 0.55, 0.55),
          horn: new THREE.BoxGeometry(0.1, 0.2, 0.1),
          leg: new THREE.BoxGeometry(0.25, 0.65, 0.25)
        }
      };
    });

    // Body: horizontal box (w: 0.9, h: 0.85, d: 1.2)
    this.bodyMesh = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.body, assets.materials.body),
      assets.materials.body,
      true
    );
    this.bodyMesh.position.set(0, 0.85, 0);
    this.group.add(this.bodyMesh);

    // Udder
    const udder = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.udder, assets.materials.udder),
      assets.materials.udder,
      false
    );
    udder.position.set(0, -0.4, 0.2);
    this.bodyMesh.add(udder);

    // Head
    const head = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.head, assets.materials.head),
      assets.materials.head,
      true
    );
    head.position.set(0, 0, 0);
    this.headGroup.position.set(0, 1.25, -0.65);
    this.headGroup.add(head);

    // Horns
    const hornL = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.horn, assets.materials.horn),
      assets.materials.horn,
      false
    );
    hornL.position.set(-0.3, 0.3, 0);
    const hornR = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.horn, assets.materials.horn),
      assets.materials.horn,
      false
    );
    hornR.position.set(0.3, 0.3, 0);
    this.headGroup.add(hornL, hornR);

    // 4 Legs
    const legPositions = [
      [-0.28, 0.32, -0.38], // Front-Left
      [0.28, 0.32, -0.38],  // Front-Right
      [-0.28, 0.32, 0.38],  // Back-Left
      [0.28, 0.32, 0.38]    // Back-Right
    ];
    for (const pos of legPositions) {
      const leg = this.registerPartMesh(
        new THREE.Mesh(assets.geometries.leg, assets.materials.leg),
        assets.materials.leg,
        false
      );
      leg.position.set(pos[0], pos[1], pos[2]);
      this.group.add(leg);
      this.legMeshes.push(leg);
    }
  }

  private buildPig() {
    const assets = MobResourceCache.getOrCreate(MobType.PIG, () => {
      const headTex = MobTextures.pigHead();
      const bodyTex = MobTextures.pigBody();
      return {
        textures: { head: headTex, body: bodyTex },
        materials: {
          head: new THREE.MeshLambertMaterial({ map: headTex }),
          body: new THREE.MeshLambertMaterial({ map: bodyTex }),
          leg: new THREE.MeshLambertMaterial({ color: 0xe8978b }),
          snout: new THREE.MeshLambertMaterial({ color: 0xd97567 })
        },
        geometries: {
          body: new THREE.BoxGeometry(0.8, 0.7, 1.05),
          head: new THREE.BoxGeometry(0.5, 0.5, 0.5),
          snout: new THREE.BoxGeometry(0.26, 0.16, 0.12),
          leg: new THREE.BoxGeometry(0.22, 0.45, 0.22)
        }
      };
    });

    // Body
    this.bodyMesh = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.body, assets.materials.body),
      assets.materials.body,
      true
    );
    this.bodyMesh.position.set(0, 0.65, 0);
    this.group.add(this.bodyMesh);

    // Head
    const head = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.head, assets.materials.head),
      assets.materials.head,
      true
    );
    this.headGroup.position.set(0, 0.85, -0.6);
    this.headGroup.add(head);

    // 3D Snout
    const snout = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.snout, assets.materials.snout),
      assets.materials.snout,
      false
    );
    snout.position.set(0, -0.1, -0.3);
    this.headGroup.add(snout);

    // 4 Legs
    const legPositions = [
      [-0.25, 0.22, -0.35],
      [0.25, 0.22, -0.35],
      [-0.25, 0.22, 0.35],
      [0.25, 0.22, 0.35]
    ];
    for (const pos of legPositions) {
      const leg = this.registerPartMesh(
        new THREE.Mesh(assets.geometries.leg, assets.materials.leg),
        assets.materials.leg,
        false
      );
      leg.position.set(pos[0], pos[1], pos[2]);
      this.group.add(leg);
      this.legMeshes.push(leg);
    }
  }

  private getSheepFleeceMaterial(assets: MobSpeciesAssets): THREE.MeshLambertMaterial {
    if (this.sheepCoatVariant === 'pink' && assets.materials.fleecePink) return assets.materials.fleecePink;
    if (this.sheepCoatVariant === 'brown' && assets.materials.fleeceBrown) return assets.materials.fleeceBrown;
    if (this.sheepCoatVariant === 'light_grey' && assets.materials.fleeceLightGrey) return assets.materials.fleeceLightGrey;
    return assets.materials.fleece;
  }

  private buildSheep() {
    const assets = MobResourceCache.getOrCreate(MobType.SHEEP, () => {
      const headTex = MobTextures.sheepHead();
      const fleeceTex = MobTextures.sheepFleece();
      return {
        textures: { head: headTex, fleece: fleeceTex },
        materials: {
          head: new THREE.MeshLambertMaterial({ map: headTex }),
          fleece: new THREE.MeshLambertMaterial({ map: fleeceTex }),
          fleeceLightGrey: new THREE.MeshLambertMaterial({ map: fleeceTex, color: 0xb6b8be }),
          fleeceBrown: new THREE.MeshLambertMaterial({ map: fleeceTex, color: 0x7b563a }),
          fleecePink: new THREE.MeshLambertMaterial({ map: fleeceTex, color: 0xf4a6c6 }),
          shearedSkin: new THREE.MeshLambertMaterial({ color: 0xcab094 }),
          leg: new THREE.MeshLambertMaterial({ color: 0xcdb195 })
        },
        geometries: {
          body: new THREE.BoxGeometry(0.9, 0.85, 1.2),
          shearedBody: new THREE.BoxGeometry(0.72, 0.68, 1.08),
          head: new THREE.BoxGeometry(0.48, 0.48, 0.5),
          leg: new THREE.BoxGeometry(0.22, 0.65, 0.22)
        }
      };
    });

    const woolMat = this.getSheepFleeceMaterial(assets);
    // Wool Body
    this.bodyMesh = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.body, woolMat),
      woolMat,
      true
    );
    this.bodyMesh.position.set(0, 0.85, 0);
    this.group.add(this.bodyMesh);

    // Head
    const head = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.head, assets.materials.head),
      assets.materials.head,
      true
    );
    this.headGroup.position.set(0, 1.25, -0.65);
    this.headGroup.add(head);

    // 4 Legs
    const legPositions = [
      [-0.28, 0.32, -0.38],
      [0.28, 0.32, -0.38],
      [-0.28, 0.32, 0.38],
      [0.28, 0.32, 0.38]
    ];
    for (const pos of legPositions) {
      const leg = this.registerPartMesh(
        new THREE.Mesh(assets.geometries.leg, assets.materials.leg),
        assets.materials.leg,
        false
      );
      leg.position.set(pos[0], pos[1], pos[2]);
      this.group.add(leg);
      this.legMeshes.push(leg);
    }
  }

  private buildChicken() {
    const assets = MobResourceCache.getOrCreate(MobType.CHICKEN, () => {
      const headTex = MobTextures.chickenHead();
      return {
        textures: { head: headTex },
        materials: {
          head: new THREE.MeshLambertMaterial({ map: headTex }),
          body: new THREE.MeshLambertMaterial({ color: 0xffffff }),
          beak: new THREE.MeshLambertMaterial({ color: 0xdf9420 }),
          wattle: new THREE.MeshLambertMaterial({ color: 0xc42020 }),
          leg: new THREE.MeshLambertMaterial({ color: 0xdf9420 })
        },
        geometries: {
          body: new THREE.BoxGeometry(0.4, 0.35, 0.45),
          wing: new THREE.BoxGeometry(0.06, 0.25, 0.35),
          head: new THREE.BoxGeometry(0.25, 0.35, 0.25),
          beak: new THREE.BoxGeometry(0.14, 0.09, 0.12),
          wattle: new THREE.BoxGeometry(0.08, 0.12, 0.08),
          leg: new THREE.BoxGeometry(0.08, 0.28, 0.08)
        }
      };
    });

    // Body
    this.bodyMesh = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.body, assets.materials.body),
      assets.materials.body,
      true
    );
    this.bodyMesh.position.set(0, 0.4, 0);
    this.group.add(this.bodyMesh);

    // Wings
    const wingL = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.wing, assets.materials.body),
      assets.materials.body,
      false
    );
    wingL.position.set(-0.23, 0.4, 0);
    const wingR = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.wing, assets.materials.body),
      assets.materials.body,
      false
    );
    wingR.position.set(0.23, 0.4, 0);
    this.group.add(wingL, wingR);
    this.armMeshes.push(wingL, wingR);

    // Head
    const head = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.head, assets.materials.head),
      assets.materials.head,
      true
    );
    this.headGroup.position.set(0, 0.65, -0.22);
    this.headGroup.add(head);

    // Beak & Wattle
    const beak = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.beak, assets.materials.beak),
      assets.materials.beak,
      false
    );
    beak.position.set(0, -0.05, -0.18);
    const wattle = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.wattle, assets.materials.wattle),
      assets.materials.wattle,
      false
    );
    wattle.position.set(0, -0.14, -0.12);
    this.headGroup.add(beak, wattle);

    // 2 Legs
    const legL = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.leg, assets.materials.leg),
      assets.materials.leg,
      false
    );
    legL.position.set(-0.1, 0.14, 0);
    const legR = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.leg, assets.materials.leg),
      assets.materials.leg,
      false
    );
    legR.position.set(0.1, 0.14, 0);
    this.group.add(legL, legR);
    this.legMeshes.push(legL, legR);
  }

  private buildVillager() {
    const assets = MobResourceCache.getOrCreate(MobType.VILLAGER, () => {
      const headTex = MobTextures.villagerHead();
      const robeTex = MobTextures.villagerRobe();
      return {
        textures: { head: headTex, robe: robeTex },
        materials: {
          head: new THREE.MeshLambertMaterial({ map: headTex }),
          robe: new THREE.MeshLambertMaterial({ map: robeTex }),
          nose: new THREE.MeshLambertMaterial({ color: 0xb57e53 }),
          skin: new THREE.MeshLambertMaterial({ color: 0xbd875b }),
          leg: new THREE.MeshLambertMaterial({ color: 0x482d1b })
        },
        geometries: {
          body: new THREE.BoxGeometry(0.55, 0.9, 0.38),
          arms: new THREE.BoxGeometry(0.68, 0.3, 0.3),
          hand: new THREE.BoxGeometry(0.2, 0.18, 0.1),
          head: new THREE.BoxGeometry(0.46, 0.58, 0.46),
          nose: new THREE.BoxGeometry(0.12, 0.22, 0.14),
          leg: new THREE.BoxGeometry(0.22, 0.65, 0.22)
        }
      };
    });

    // Torso / Robe
    this.bodyMesh = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.body, assets.materials.robe),
      assets.materials.robe,
      true
    );
    this.bodyMesh.position.set(0, 1.05, 0);
    this.group.add(this.bodyMesh);

    // Folded arms sleeve across chest
    const armsMesh = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.arms, assets.materials.robe),
      assets.materials.robe,
      false
    );
    armsMesh.position.set(0, 1.0, -0.16);
    this.group.add(armsMesh);

    // Hands tucked inside sleeve
    const handMesh = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.hand, assets.materials.skin),
      assets.materials.skin,
      false
    );
    handMesh.position.set(0, 0.95, -0.28);
    this.group.add(handMesh);

    // Head
    const head = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.head, assets.materials.head),
      assets.materials.head,
      true
    );
    this.headGroup.position.set(0, 1.7, 0);
    this.headGroup.add(head);

    // Prominent Long Nose
    const nose = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.nose, assets.materials.nose),
      assets.materials.nose,
      false
    );
    nose.position.set(0, -0.1, -0.28);
    this.headGroup.add(nose);

    // 2 Legs
    const legL = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.leg, assets.materials.leg),
      assets.materials.leg,
      false
    );
    legL.position.set(-0.14, 0.32, 0);
    const legR = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.leg, assets.materials.leg),
      assets.materials.leg,
      false
    );
    legR.position.set(0.14, 0.32, 0);
    this.group.add(legL, legR);
    this.legMeshes.push(legL, legR);
  }

  private buildZombie() {
    const assets = MobResourceCache.getOrCreate(MobType.ZOMBIE, () => {
      const headTex = MobTextures.zombieHead();
      const shirtTex = MobTextures.zombieShirt();
      const pantsTex = MobTextures.zombiePants();
      return {
        textures: { head: headTex, shirt: shirtTex, pants: pantsTex },
        materials: {
          head: new THREE.MeshLambertMaterial({ map: headTex }),
          shirt: new THREE.MeshLambertMaterial({ map: shirtTex }),
          pants: new THREE.MeshLambertMaterial({ map: pantsTex }),
          skin: new THREE.MeshLambertMaterial({ color: 0x477c38 })
        },
        geometries: {
          body: new THREE.BoxGeometry(0.55, 0.8, 0.35),
          head: new THREE.BoxGeometry(0.48, 0.48, 0.48),
          arm: new THREE.BoxGeometry(0.18, 0.65, 0.18),
          leg: new THREE.BoxGeometry(0.22, 0.68, 0.22)
        }
      };
    });

    // Torso
    this.bodyMesh = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.body, assets.materials.shirt),
      assets.materials.shirt,
      true
    );
    this.bodyMesh.position.set(0, 1.05, 0);
    this.group.add(this.bodyMesh);

    // Head
    const head = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.head, assets.materials.head),
      assets.materials.head,
      true
    );
    this.headGroup.position.set(0, 1.68, 0);
    this.headGroup.add(head);

    // Outstretched forward arms (classic zombie posture!)
    const armL = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.arm, assets.materials.skin),
      assets.materials.skin,
      false
    );
    armL.position.set(-0.36, 1.25, -0.3);
    armL.rotation.x = -Math.PI / 2; // Point straight forward
    const armR = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.arm, assets.materials.skin),
      assets.materials.skin,
      false
    );
    armR.position.set(0.36, 1.25, -0.3);
    armR.rotation.x = -Math.PI / 2;
    this.group.add(armL, armR);
    this.armMeshes.push(armL, armR);

    // 2 Legs
    const legL = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.leg, assets.materials.pants),
      assets.materials.pants,
      false
    );
    legL.position.set(-0.14, 0.34, 0);
    const legR = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.leg, assets.materials.pants),
      assets.materials.pants,
      false
    );
    legR.position.set(0.14, 0.34, 0);
    this.group.add(legL, legR);
    this.legMeshes.push(legL, legR);
  }

  private buildCreeper() {
    const assets = MobResourceCache.getOrCreate(MobType.CREEPER, () => {
      const headTex = MobTextures.creeperHead();
      const bodyTex = MobTextures.creeperBody();
      return {
        textures: { head: headTex, body: bodyTex },
        materials: {
          head: new THREE.MeshLambertMaterial({ map: headTex }),
          body: new THREE.MeshLambertMaterial({ map: bodyTex }),
          leg: new THREE.MeshLambertMaterial({ color: 0x479438 })
        },
        geometries: {
          body: new THREE.BoxGeometry(0.5, 0.8, 0.32),
          head: new THREE.BoxGeometry(0.48, 0.48, 0.48),
          leg: new THREE.BoxGeometry(0.2, 0.4, 0.2)
        }
      };
    });

    // Torso
    this.bodyMesh = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.body, assets.materials.body),
      assets.materials.body,
      true
    );
    this.bodyMesh.position.set(0, 0.8, 0);
    this.group.add(this.bodyMesh);

    // Head
    const head = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.head, assets.materials.head),
      assets.materials.head,
      true
    );
    this.headGroup.position.set(0, 1.44, 0);
    this.headGroup.add(head);

    // 4 Stubby Legs
    const legPositions = [
      [-0.18, 0.2, -0.16],
      [0.18, 0.2, -0.16],
      [-0.18, 0.2, 0.16],
      [0.18, 0.2, 0.16]
    ];
    for (const pos of legPositions) {
      const leg = this.registerPartMesh(
        new THREE.Mesh(assets.geometries.leg, assets.materials.leg),
        assets.materials.leg,
        false
      );
      leg.position.set(pos[0], pos[1], pos[2]);
      this.group.add(leg);
      this.legMeshes.push(leg);
    }
  }

  private buildZombiePigman() {
    const assets = MobResourceCache.getOrCreate(MobType.ZOMBIE_PIGMAN, () => {
      const headTex = MobTextures.pigmanHead();
      const bodyTex = MobTextures.pigmanBody();
      const limbTex = MobTextures.pigmanLimb();
      return {
        textures: { head: headTex, body: bodyTex, limb: limbTex },
        materials: {
          head: new THREE.MeshLambertMaterial({ map: headTex }),
          body: new THREE.MeshLambertMaterial({ map: bodyTex }),
          limb: new THREE.MeshLambertMaterial({ map: limbTex }),
          gold: new THREE.MeshLambertMaterial({ color: 0xf1c40f }),
          handle: new THREE.MeshLambertMaterial({ color: 0x5a3b23 })
        },
        geometries: {
          body: new THREE.BoxGeometry(0.5, 0.72, 0.3),
          head: new THREE.BoxGeometry(0.48, 0.48, 0.48),
          arm: new THREE.BoxGeometry(0.18, 0.65, 0.18),
          blade: new THREE.BoxGeometry(0.06, 0.55, 0.04),
          hilt: new THREE.BoxGeometry(0.16, 0.04, 0.06),
          handle: new THREE.BoxGeometry(0.04, 0.14, 0.04),
          leg: new THREE.BoxGeometry(0.22, 0.68, 0.22)
        }
      };
    });

    // Torso
    this.bodyMesh = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.body, assets.materials.body),
      assets.materials.body,
      true
    );
    this.bodyMesh.position.set(0, 1.04, 0);
    this.group.add(this.bodyMesh);

    // Head
    const head = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.head, assets.materials.head),
      assets.materials.head,
      true
    );
    this.headGroup.position.set(0, 1.68, 0);
    this.headGroup.add(head);

    // Left Arm
    const armL = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.arm, assets.materials.limb),
      assets.materials.limb,
      false
    );
    armL.position.set(-0.36, 1.05, 0);
    this.group.add(armL);
    this.armMeshes.push(armL);

    // Right Arm holding Golden Sword
    const armRGroup = new THREE.Group();
    armRGroup.position.set(0.36, 1.35, 0);
    const armR = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.arm, assets.materials.limb),
      assets.materials.limb,
      false
    );
    armR.position.set(0, -0.3, 0);
    armRGroup.add(armR);

    // Golden Sword
    const sword = new THREE.Group();
    const blade = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.blade, assets.materials.gold),
      assets.materials.gold,
      false
    );
    blade.position.set(0, 0.28, 0.15);
    const hilt = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.hilt, assets.materials.gold),
      assets.materials.gold,
      false
    );
    hilt.position.set(0, 0.02, 0.15);
    const handle = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.handle, assets.materials.handle),
      assets.materials.handle,
      false
    );
    handle.position.set(0, -0.06, 0.15);
    sword.add(blade, hilt, handle);
    sword.position.set(0, -0.55, 0);
    armRGroup.add(sword);
    this.swordMesh = sword;

    this.group.add(armRGroup);
    this.armMeshes.push(armR);

    // Legs
    const legL = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.leg, assets.materials.limb),
      assets.materials.limb,
      false
    );
    legL.position.set(-0.14, 0.34, 0);
    const legR = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.leg, assets.materials.limb),
      assets.materials.limb,
      false
    );
    legR.position.set(0.14, 0.34, 0);
    this.group.add(legL, legR);
    this.legMeshes.push(legL, legR);
  }

  private buildGhast() {
    const assets = MobResourceCache.getOrCreate(MobType.GHAST, () => {
      const calmTex = MobTextures.ghastBody(false);
      const chargeTex = MobTextures.ghastBody(true);
      const tentacleTex = MobTextures.ghastTentacle();
      return {
        textures: { calm: calmTex, charge: chargeTex, tentacle: tentacleTex },
        materials: {
          calm: new THREE.MeshLambertMaterial({ map: calmTex }),
          charge: new THREE.MeshLambertMaterial({ map: chargeTex }),
          tentacle: new THREE.MeshLambertMaterial({ map: tentacleTex })
        },
        geometries: {
          body: new THREE.BoxGeometry(2.4, 2.4, 2.4),
          tentacle: new THREE.BoxGeometry(0.22, 1.1, 0.22)
        }
      };
    });

    this.ghastCalmMat = assets.materials.calm;
    this.ghastChargeMat = assets.materials.charge;
    this.addMaterial(this.ghastChargeMat);

    // Giant 2.4m White Cube Body
    this.ghastBodyMesh = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.body, this.ghastCalmMat),
      this.ghastCalmMat,
      true
    );
    this.ghastBodyMesh.position.set(0, 1.6, 0);
    this.group.add(this.ghastBodyMesh);
    this.bodyMesh = this.ghastBodyMesh;

    // 9 Dangling Tentacles
    for (let row = -1; row <= 1; row++) {
      for (let col = -1; col <= 1; col++) {
        const tentacle = this.registerPartMesh(
          new THREE.Mesh(assets.geometries.tentacle, assets.materials.tentacle),
          assets.materials.tentacle,
          false
        );
        tentacle.position.set(col * 0.65, 0.4, row * 0.65);
        this.group.add(tentacle);
        this.tentacleMeshes.push(tentacle);
      }
    }
  }

  private buildBlaze() {
    const assets = MobResourceCache.getOrCreate(MobType.BLAZE, () => {
      const coreTex = MobTextures.blazeCore();
      const rodTex = MobTextures.blazeRod();
      return {
        textures: { core: coreTex, rod: rodTex },
        materials: {
          core: new THREE.MeshLambertMaterial({ map: coreTex }),
          rod: new THREE.MeshLambertMaterial({ map: rodTex })
        },
        geometries: {
          head: new THREE.BoxGeometry(0.46, 0.46, 0.46),
          rod: new THREE.BoxGeometry(0.12, 0.44, 0.12)
        }
      };
    });

    // Central Floating Fiery Core
    const head = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.head, assets.materials.core),
      assets.materials.core,
      true
    );
    this.bodyMesh = head;
    this.headGroup.position.set(0, 1.2, 0);
    this.headGroup.add(head);

    // Warm Orange Flame Light
    const light = new THREE.PointLight(0xff9900, 2.0, 8);
    light.layers.enable(1);
    this.headGroup.add(light);

    // 12 Orbiting Fire Rods in 3 Tiers
    for (let i = 0; i < 12; i++) {
      const rod = this.registerPartMesh(
        new THREE.Mesh(assets.geometries.rod, assets.materials.rod),
        assets.materials.rod,
        false
      );
      this.group.add(rod);
      this.blazeRods.push(rod);
    }
  }

  private buildFish(variant: 'cod' | 'salmon' = this.fishVariant) {
    const speciesKey = `${MobType.FISH}:${variant}`;
    const assets = MobResourceCache.getOrCreate(speciesKey, () => {
      const isSalmon = variant === 'salmon';
      const bodyTex = isSalmon ? MobTextures.salmonBody() : MobTextures.fishBody();
      const tailTex = isSalmon ? MobTextures.salmonTail() : MobTextures.fishTail();
      const finColor = isSalmon ? 0x27ae60 : 0x5a7680;
      return {
        textures: { body: bodyTex, tail: tailTex },
        materials: {
          body: new THREE.MeshLambertMaterial({ map: bodyTex }),
          tail: new THREE.MeshLambertMaterial({ map: tailTex, transparent: true, side: THREE.DoubleSide }),
          fin: new THREE.MeshLambertMaterial({ color: finColor, side: THREE.DoubleSide })
        },
        geometries: {
          body: isSalmon ? new THREE.BoxGeometry(0.22, 0.28, 0.62) : new THREE.BoxGeometry(0.2, 0.26, 0.52),
          tail: isSalmon ? new THREE.PlaneGeometry(0.26, 0.32) : new THREE.PlaneGeometry(0.24, 0.28),
          dorsal: new THREE.PlaneGeometry(0.28, 0.14),
          fin: new THREE.PlaneGeometry(0.12, 0.09)
        }
      };
    });

    const tailZ = variant === 'salmon' ? 0.38 : 0.32;

    // Tapered fish body
    this.bodyMesh = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.body, assets.materials.body),
      assets.materials.body,
      true
    );
    this.bodyMesh.position.set(0, 0.15, 0);
    this.group.add(this.bodyMesh);

    // Wagging tail fin
    this.fishTailMesh = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.tail, assets.materials.tail),
      assets.materials.tail,
      false
    );
    this.fishTailMesh.position.set(0, 0, tailZ);
    this.bodyMesh.add(this.fishTailMesh);

    // Dorsal top fin
    const dorsal = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.dorsal, assets.materials.fin),
      assets.materials.fin,
      false
    );
    dorsal.position.set(0, 0.18, 0.05);
    this.bodyMesh.add(dorsal);

    // Pectoral side fins
    this.fishFinMeshL = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.fin, assets.materials.fin),
      assets.materials.fin,
      false
    );
    this.fishFinMeshL.position.set(-0.11, -0.04, -0.06);
    this.fishFinMeshL.rotation.y = -Math.PI / 4;
    this.bodyMesh.add(this.fishFinMeshL);

    this.fishFinMeshR = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.fin, assets.materials.fin),
      assets.materials.fin,
      false
    );
    this.fishFinMeshR.position.set(0.11, -0.04, -0.06);
    this.fishFinMeshR.rotation.y = Math.PI / 4;
    this.bodyMesh.add(this.fishFinMeshR);
  }

  private buildIronGolem() {
    const assets = MobResourceCache.getOrCreate(MobType.IRON_GOLEM, () => {
      const headTex = MobTextures.ironGolemHead();
      const bodyTex = MobTextures.ironGolemBody();
      const armTex = MobTextures.ironGolemArm();
      const legTex = MobTextures.ironGolemLeg();
      return {
        textures: { head: headTex, body: bodyTex, arm: armTex, leg: legTex },
        materials: {
          head: new THREE.MeshLambertMaterial({ map: headTex }),
          body: new THREE.MeshLambertMaterial({ map: bodyTex }),
          arm: new THREE.MeshLambertMaterial({ map: armTex }),
          leg: new THREE.MeshLambertMaterial({ map: legTex }),
          stone: new THREE.MeshLambertMaterial({ color: 0x9c968c }),
          nose: new THREE.MeshLambertMaterial({ color: 0x8e887d })
        },
        geometries: {
          body: new THREE.BoxGeometry(0.9, 0.9, 0.6),
          waist: new THREE.BoxGeometry(0.55, 0.35, 0.42),
          head: new THREE.BoxGeometry(0.5, 0.65, 0.5),
          nose: new THREE.BoxGeometry(0.12, 0.22, 0.14),
          arm: new THREE.BoxGeometry(0.24, 1.35, 0.24),
          leg: new THREE.BoxGeometry(0.28, 0.85, 0.28)
        }
      };
    });

    // Heavy Upper Torso
    this.bodyMesh = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.body, assets.materials.body),
      assets.materials.body,
      true
    );
    this.bodyMesh.position.set(0, 1.7, 0);
    this.group.add(this.bodyMesh);

    // Lower Waist (torso)
    const waist = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.waist, assets.materials.stone),
      assets.materials.stone,
      true
    );
    waist.position.set(0, 1.08, 0);
    this.group.add(waist);

    // Head
    const head = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.head, assets.materials.head),
      assets.materials.head,
      true
    );
    this.headGroup.position.set(0, 2.38, 0);
    this.headGroup.add(head);

    // Long Stone Nose
    const nose = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.nose, assets.materials.nose),
      assets.materials.nose,
      false
    );
    nose.position.set(0, -0.12, -0.3);
    this.headGroup.add(nose);

    // 2 Heavy Hanging Arms (swing when walking & strike upward)
    const armL = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.arm, assets.materials.arm),
      assets.materials.arm,
      false
    );
    armL.position.set(-0.64, 1.48, 0);
    const armR = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.arm, assets.materials.arm),
      assets.materials.arm,
      false
    );
    armR.position.set(0.64, 1.48, 0);
    this.group.add(armL, armR);
    this.armMeshes.push(armL, armR);

    // 2 Thick Legs
    const legL = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.leg, assets.materials.leg),
      assets.materials.leg,
      false
    );
    legL.position.set(-0.22, 0.42, 0);
    const legR = this.registerPartMesh(
      new THREE.Mesh(assets.geometries.leg, assets.materials.leg),
      assets.materials.leg,
      false
    );
    legR.position.set(0.22, 0.42, 0);
    this.group.add(legL, legR);
    this.legMeshes.push(legL, legR);
  }

  private buildSkeleton() {
    const assets = MobResourceCache.getOrCreate(MobType.SKELETON, () => {
      const boneTex = createMobTexture(32, 32, (ctx) => {
        ctx.fillStyle = '#dcdcdc';
        ctx.fillRect(0, 0, 32, 32);
        ctx.fillStyle = '#b4b4b4';
        for (let y = 0; y < 32; y += 8) ctx.fillRect(4, y + 4, 24, 2);
      });
      const skullTex = createMobTexture(32, 32, (ctx) => {
        ctx.fillStyle = '#e5e5e5';
        ctx.fillRect(0, 0, 32, 32);
        ctx.fillStyle = '#222222';
        ctx.fillRect(4, 12, 8, 6);
        ctx.fillRect(20, 12, 8, 6);
        ctx.fillRect(14, 18, 4, 4);
        ctx.fillStyle = '#555555';
        ctx.fillRect(6, 24, 20, 4);
      });
      const boneMat = new THREE.MeshLambertMaterial({ map: boneTex });
      const skullMat = new THREE.MeshLambertMaterial({ map: skullTex });
      const bowMat = new THREE.MeshLambertMaterial({ color: 0x6b4423 });
      return {
        geometries: {
          body: new THREE.BoxGeometry(0.46, 0.72, 0.24),
          head: new THREE.BoxGeometry(0.44, 0.44, 0.44),
          arm: new THREE.BoxGeometry(0.14, 0.68, 0.14),
          leg: new THREE.BoxGeometry(0.15, 0.72, 0.15),
          bowStaff: new THREE.BoxGeometry(0.06, 0.54, 0.06),
          bowString: new THREE.BoxGeometry(0.02, 0.5, 0.02)
        },
        materials: { body: boneMat, skull: skullMat, bow: bowMat },
        textures: { bone: boneTex, skull: skullTex }
      };
    });

    const body = this.registerPartMesh(new THREE.Mesh(assets.geometries.body, assets.materials.body), assets.materials.body, true);
    body.position.set(0, 1.08, 0);
    this.group.add(body);

    const head = this.registerPartMesh(new THREE.Mesh(assets.geometries.head, assets.materials.skull), assets.materials.skull, true);
    this.headGroup.position.set(0, 1.66, 0);
    this.headGroup.add(head);

    const armL = this.registerPartMesh(new THREE.Mesh(assets.geometries.arm, assets.materials.body), assets.materials.body, false);
    armL.position.set(-0.34, 1.12, -0.18);
    armL.rotation.x = -Math.PI * 0.42;
    const armR = this.registerPartMesh(new THREE.Mesh(assets.geometries.arm, assets.materials.body), assets.materials.body, false);
    armR.position.set(0.34, 1.12, -0.2);
    armR.rotation.x = -Math.PI * 0.46;

    const bowGroup = new THREE.Group();
    const staff = this.registerPartMesh(new THREE.Mesh(assets.geometries.bowStaff, assets.materials.bow), assets.materials.bow, false);
    staff.position.set(0, -0.28, -0.14);
    const stringMesh = this.registerPartMesh(new THREE.Mesh(assets.geometries.bowString, assets.materials.body), assets.materials.body, false);
    stringMesh.position.set(0, -0.28, -0.04);
    bowGroup.add(staff, stringMesh);
    armR.add(bowGroup);

    this.group.add(armL, armR);
    this.armMeshes.push(armL, armR);

    const legL = this.registerPartMesh(new THREE.Mesh(assets.geometries.leg, assets.materials.body), assets.materials.body, false);
    legL.position.set(-0.14, 0.36, 0);
    const legR = this.registerPartMesh(new THREE.Mesh(assets.geometries.leg, assets.materials.body), assets.materials.body, false);
    legR.position.set(0.14, 0.36, 0);
    this.group.add(legL, legR);
    this.legMeshes.push(legL, legR);
  }

  private buildSpider() {
    const assets = MobResourceCache.getOrCreate(MobType.SPIDER, () => {
      const chitinTex = createMobTexture(32, 32, (ctx) => {
        ctx.fillStyle = '#241f22';
        ctx.fillRect(0, 0, 32, 32);
        ctx.fillStyle = '#362d32';
        for (let y = 0; y < 32; y += 6) ctx.fillRect(0, y, 32, 2);
      });
      const bodyMat = new THREE.MeshLambertMaterial({ map: chitinTex });
      const eyeMat = new THREE.MeshLambertMaterial({ color: 0xcc1122, emissive: new THREE.Color(0x991111) });
      return {
        geometries: {
          abdomen: new THREE.BoxGeometry(0.75, 0.48, 0.72),
          thorax: new THREE.BoxGeometry(0.52, 0.36, 0.42),
          head: new THREE.BoxGeometry(0.46, 0.38, 0.44),
          eye: new THREE.BoxGeometry(0.08, 0.08, 0.06),
          leg: new THREE.BoxGeometry(0.68, 0.1, 0.1)
        },
        materials: { body: bodyMat, eye: eyeMat },
        textures: { chitin: chitinTex }
      };
    });

    const abdomen = this.registerPartMesh(new THREE.Mesh(assets.geometries.abdomen, assets.materials.body), assets.materials.body, true);
    abdomen.position.set(0, 0.36, 0.44);
    const thorax = this.registerPartMesh(new THREE.Mesh(assets.geometries.thorax, assets.materials.body), assets.materials.body, true);
    thorax.position.set(0, 0.32, -0.06);
    this.group.add(abdomen, thorax);

    const head = this.registerPartMesh(new THREE.Mesh(assets.geometries.head, assets.materials.body), assets.materials.body, true);
    this.headGroup.position.set(0, 0.36, -0.44);
    const eyeOffsets = [
      [-0.14, 0.04, -0.22], [0.14, 0.04, -0.22],
      [-0.06, 0.08, -0.22], [0.06, 0.08, -0.22]
    ];
    for (const [ex, ey, ez] of eyeOffsets) {
      const eMesh = this.registerPartMesh(new THREE.Mesh(assets.geometries.eye, assets.materials.eye), assets.materials.eye, false);
      eMesh.position.set(ex, ey, ez);
      this.headGroup.add(eMesh);
    }
    this.headGroup.add(head);

    // 8 Spider legs (4 left, 4 right)
    for (let i = 0; i < 4; i++) {
      const zPos = 0.22 - i * 0.22;
      const yawSpread = 0.45 - i * 0.3;
      const legL = this.registerPartMesh(new THREE.Mesh(assets.geometries.leg, assets.materials.body), assets.materials.body, false);
      legL.position.set(-0.5, 0.24, zPos);
      legL.rotation.set(0, yawSpread, 0.36);

      const legR = this.registerPartMesh(new THREE.Mesh(assets.geometries.leg, assets.materials.body), assets.materials.body, false);
      legR.position.set(0.5, 0.24, zPos);
      legR.rotation.set(0, -yawSpread, -0.36);

      this.group.add(legL, legR);
      this.legMeshes.push(legL, legR);
    }
  }

  private buildEnderman() {
    const assets = MobResourceCache.getOrCreate(MobType.ENDERMAN, () => {
      const skinTex = createMobTexture(16, 16, (ctx) => {
        ctx.fillStyle = '#0e0e12';
        ctx.fillRect(0, 0, 16, 16);
        ctx.fillStyle = '#18181f';
        ctx.fillRect(2, 2, 4, 4);
        ctx.fillRect(10, 8, 4, 4);
      });
      const bodyMat = new THREE.MeshLambertMaterial({ map: skinTex });
      const eyeMat = new THREE.MeshLambertMaterial({ color: 0xe879f9, emissive: new THREE.Color(0xc026d3) });
      return {
        geometries: {
          body: new THREE.BoxGeometry(0.46, 0.72, 0.24),
          head: new THREE.BoxGeometry(0.46, 0.46, 0.46),
          eye: new THREE.BoxGeometry(0.12, 0.06, 0.04),
          limb: new THREE.BoxGeometry(0.12, 1.48, 0.12)
        },
        materials: { body: bodyMat, eye: eyeMat },
        textures: { skin: skinTex }
      };
    });

    const body = this.registerPartMesh(new THREE.Mesh(assets.geometries.body, assets.materials.body), assets.materials.body, true);
    body.position.set(0, 1.82, 0);
    this.group.add(body);

    const head = this.registerPartMesh(new THREE.Mesh(assets.geometries.head, assets.materials.body), assets.materials.body, true);
    this.headGroup.position.set(0, 2.42, 0);
    const eyeL = this.registerPartMesh(new THREE.Mesh(assets.geometries.eye, assets.materials.eye), assets.materials.eye, false);
    eyeL.position.set(-0.12, 0.02, -0.23);
    const eyeR = this.registerPartMesh(new THREE.Mesh(assets.geometries.eye, assets.materials.eye), assets.materials.eye, false);
    eyeR.position.set(0.12, 0.02, -0.23);
    this.headGroup.add(head, eyeL, eyeR);

    const armL = this.registerPartMesh(new THREE.Mesh(assets.geometries.limb, assets.materials.body), assets.materials.body, false);
    armL.position.set(-0.34, 1.46, 0);
    const armR = this.registerPartMesh(new THREE.Mesh(assets.geometries.limb, assets.materials.body), assets.materials.body, false);
    armR.position.set(0.34, 1.46, 0);
    this.group.add(armL, armR);
    this.armMeshes.push(armL, armR);

    const legL = this.registerPartMesh(new THREE.Mesh(assets.geometries.limb, assets.materials.body), assets.materials.body, false);
    legL.position.set(-0.13, 0.74, 0);
    const legR = this.registerPartMesh(new THREE.Mesh(assets.geometries.limb, assets.materials.body), assets.materials.body, false);
    legR.position.set(0.13, 0.74, 0);
    this.group.add(legL, legR);
    this.legMeshes.push(legL, legR);
  }

  private buildEnderDragon() {
    const assets = MobResourceCache.getOrCreate(MobType.ENDER_DRAGON, () => {
      const scaleTex = createMobTexture(32, 32, (ctx) => {
        ctx.fillStyle = '#0c0c10';
        ctx.fillRect(0, 0, 32, 32);
        ctx.fillStyle = '#1b1b24';
        for (let y = 0; y < 32; y += 8) {
          for (let x = 0; x < 32; x += 8) {
            ctx.fillRect(x + ((y / 8) % 2) * 4, y, 4, 6);
          }
        }
      });
      const membraneTex = createMobTexture(32, 32, (ctx) => {
        ctx.fillStyle = '#191421';
        ctx.fillRect(0, 0, 32, 32);
        ctx.fillStyle = '#2d1c3d';
        ctx.fillRect(0, 0, 32, 4);
      });
      const dragonMat = new THREE.MeshLambertMaterial({ map: scaleTex });
      const hornMat = new THREE.MeshLambertMaterial({ color: 0x3f3f46 });
      const eyeMat = new THREE.MeshLambertMaterial({ color: 0xf0abfc, emissive: new THREE.Color(0xc026d3) });
      const membraneMat = new THREE.MeshLambertMaterial({ map: membraneTex, side: THREE.DoubleSide });
      return {
        geometries: {
          torso: new THREE.BoxGeometry(1.4, 1.2, 3.0),
          neck: new THREE.BoxGeometry(0.65, 0.65, 1.4),
          head: new THREE.BoxGeometry(0.95, 0.85, 1.15),
          snout: new THREE.BoxGeometry(0.65, 0.46, 0.75),
          eye: new THREE.BoxGeometry(0.18, 0.12, 0.08),
          horn: new THREE.BoxGeometry(0.16, 0.24, 0.5),
          tailSeg: new THREE.BoxGeometry(0.45, 0.45, 0.85),
          wingBone: new THREE.BoxGeometry(3.6, 0.16, 0.26),
          wingMembrane: new THREE.BoxGeometry(3.6, 0.05, 1.8)
        },
        materials: { dragon: dragonMat, horn: hornMat, eye: eyeMat, membrane: membraneMat },
        textures: { scale: scaleTex, membrane: membraneTex }
      };
    });

    const torso = this.registerPartMesh(new THREE.Mesh(assets.geometries.torso, assets.materials.dragon), assets.materials.dragon, true);
    torso.position.set(0, 1.1, 0);
    this.group.add(torso);

    // Neck + Jawed Head
    const neck = this.registerPartMesh(new THREE.Mesh(assets.geometries.neck, assets.materials.dragon), assets.materials.dragon, false);
    neck.position.set(0, 1.25, -2.0);
    this.group.add(neck);

    this.headGroup.position.set(0, 1.35, -3.0);
    const head = this.registerPartMesh(new THREE.Mesh(assets.geometries.head, assets.materials.dragon), assets.materials.dragon, true);
    const snout = this.registerPartMesh(new THREE.Mesh(assets.geometries.snout, assets.materials.dragon), assets.materials.dragon, false);
    snout.position.set(0, -0.1, -0.82);
    const eyeL = this.registerPartMesh(new THREE.Mesh(assets.geometries.eye, assets.materials.eye), assets.materials.eye, false);
    eyeL.position.set(-0.34, 0.16, -0.58);
    const eyeR = this.registerPartMesh(new THREE.Mesh(assets.geometries.eye, assets.materials.eye), assets.materials.eye, false);
    eyeR.position.set(0.34, 0.16, -0.58);
    const hornL = this.registerPartMesh(new THREE.Mesh(assets.geometries.horn, assets.materials.horn), assets.materials.horn, false);
    hornL.position.set(-0.3, 0.48, 0.2);
    const hornR = this.registerPartMesh(new THREE.Mesh(assets.geometries.horn, assets.materials.horn), assets.materials.horn, false);
    hornR.position.set(0.3, 0.48, 0.2);
    this.headGroup.add(head, snout, eyeL, eyeR, hornL, hornR);

    // 4-segment articulated Tail
    for (let t = 0; t < 4; t++) {
      const seg = this.registerPartMesh(new THREE.Mesh(assets.geometries.tailSeg, assets.materials.dragon), assets.materials.dragon, false);
      seg.position.set(0, 1.05, 1.8 + t * 0.9);
      this.group.add(seg);
      this.tailMeshes.push(seg);
    }

    // 2 Broad Wings (~9 blocks total span)
    const wingL = this.registerPartMesh(new THREE.Mesh(assets.geometries.wingBone, assets.materials.dragon), assets.materials.dragon, true);
    wingL.position.set(-2.4, 1.55, -0.35);
    const memL = this.registerPartMesh(new THREE.Mesh(assets.geometries.wingMembrane, assets.materials.membrane), assets.materials.membrane, false);
    memL.position.set(0, -0.02, 0.95);
    wingL.add(memL);

    const wingR = this.registerPartMesh(new THREE.Mesh(assets.geometries.wingBone, assets.materials.dragon), assets.materials.dragon, true);
    wingR.position.set(2.4, 1.55, -0.35);
    const memR = this.registerPartMesh(new THREE.Mesh(assets.geometries.wingMembrane, assets.materials.membrane), assets.materials.membrane, false);
    memR.position.set(0, -0.02, 0.95);
    wingR.add(memR);

    this.group.add(wingL, wingR);
    this.wingMeshes.push(wingL, wingR);
  }

  private buildWolf() {
    const assets = MobResourceCache.getOrCreate(MobType.WOLF, () => {
      const headTex = MobTextures.wolfHead();
      const bodyTex = MobTextures.wolfBody();
      return {
        textures: { head: headTex, body: bodyTex },
        materials: {
          head: new THREE.MeshLambertMaterial({ map: headTex }),
          body: new THREE.MeshLambertMaterial({ map: bodyTex }),
          fur: new THREE.MeshLambertMaterial({ color: 0xcbc7be }),
          snout: new THREE.MeshLambertMaterial({ color: 0xe3dfd6 }),
          collar: new THREE.MeshLambertMaterial({ color: 0xd63232 })
        },
        geometries: {
          body: new THREE.BoxGeometry(0.46, 0.44, 0.72),
          ruff: new THREE.BoxGeometry(0.52, 0.48, 0.34),
          collar: new THREE.BoxGeometry(0.50, 0.46, 0.08),
          head: new THREE.BoxGeometry(0.42, 0.40, 0.42),
          snout: new THREE.BoxGeometry(0.22, 0.16, 0.18),
          ear: new THREE.BoxGeometry(0.11, 0.14, 0.08),
          tail: new THREE.BoxGeometry(0.14, 0.14, 0.48),
          leg: new THREE.BoxGeometry(0.14, 0.46, 0.14)
        }
      };
    });

    this.bodyMesh = this.registerPartMesh(new THREE.Mesh(assets.geometries.body, assets.materials.body), assets.materials.body, true);
    this.bodyMesh.position.set(0, 0.56, 0.06);
    this.group.add(this.bodyMesh);

    const ruff = this.registerPartMesh(new THREE.Mesh(assets.geometries.ruff, assets.materials.fur), assets.materials.fur, true);
    ruff.position.set(0, 0.02, -0.24);
    this.bodyMesh.add(ruff);

    const collar = this.registerPartMesh(new THREE.Mesh(assets.geometries.collar, assets.materials.collar), assets.materials.collar, false);
    collar.position.set(0, 0.03, -0.34);
    collar.visible = this.isTamed;
    this.wolfCollarMesh = collar;
    this.bodyMesh.add(collar);

    const head = this.registerPartMesh(new THREE.Mesh(assets.geometries.head, assets.materials.head), assets.materials.head, true);
    this.headGroup.position.set(0, 0.64, -0.44);
    this.headGroup.add(head);

    const snout = this.registerPartMesh(new THREE.Mesh(assets.geometries.snout, assets.materials.snout), assets.materials.snout, false);
    snout.position.set(0, -0.08, -0.25);
    const earL = this.registerPartMesh(new THREE.Mesh(assets.geometries.ear, assets.materials.fur), assets.materials.fur, false);
    earL.position.set(-0.14, 0.25, 0.05);
    const earR = this.registerPartMesh(new THREE.Mesh(assets.geometries.ear, assets.materials.fur), assets.materials.fur, false);
    earR.position.set(0.14, 0.25, 0.05);
    this.headGroup.add(snout, earL, earR);

    const tail = this.registerPartMesh(new THREE.Mesh(assets.geometries.tail, assets.materials.fur), assets.materials.fur, false);
    tail.position.set(0, 0.08, 0.48);
    tail.rotation.x = 0.28;
    this.bodyMesh.add(tail);
    this.tailMeshes.push(tail);

    const legPositions = [[-0.15, 0.23, -0.22], [0.15, 0.23, -0.22], [-0.15, 0.23, 0.24], [0.15, 0.23, 0.24]];
    for (const pos of legPositions) {
      const leg = this.registerPartMesh(new THREE.Mesh(assets.geometries.leg, assets.materials.fur), assets.materials.fur, false);
      leg.position.set(pos[0], pos[1], pos[2]);
      this.group.add(leg);
      this.legMeshes.push(leg);
    }
  }

  private buildRabbit() {
    const assets = MobResourceCache.getOrCreate(MobType.RABBIT, () => {
      const headTex = MobTextures.rabbitHead();
      const bodyTex = MobTextures.rabbitBody();
      return {
        textures: { head: headTex, body: bodyTex },
        materials: {
          head: new THREE.MeshLambertMaterial({ map: headTex }),
          body: new THREE.MeshLambertMaterial({ map: bodyTex }),
          fur: new THREE.MeshLambertMaterial({ color: 0xc2976e }),
          snowFur: new THREE.MeshLambertMaterial({ color: 0xf4f5f7 }),
          tail: new THREE.MeshLambertMaterial({ color: 0xf7efe4 }),
          nose: new THREE.MeshLambertMaterial({ color: 0xec929a })
        },
        geometries: {
          body: new THREE.BoxGeometry(0.32, 0.28, 0.44),
          head: new THREE.BoxGeometry(0.28, 0.24, 0.28),
          ear: new THREE.BoxGeometry(0.08, 0.24, 0.06),
          nose: new THREE.BoxGeometry(0.08, 0.05, 0.04),
          tail: new THREE.BoxGeometry(0.12, 0.12, 0.10),
          leg: new THREE.BoxGeometry(0.10, 0.18, 0.14)
        }
      };
    });

    const isSnow = Math.abs(this.id % 5) === 0;
    const coatMat = isSnow ? assets.materials.snowFur : assets.materials.body;
    const limbMat = isSnow ? assets.materials.snowFur : assets.materials.fur;

    this.bodyMesh = this.registerPartMesh(new THREE.Mesh(assets.geometries.body, coatMat), coatMat, true);
    this.bodyMesh.position.set(0, 0.24, 0);
    this.group.add(this.bodyMesh);

    const head = this.registerPartMesh(new THREE.Mesh(assets.geometries.head, isSnow ? assets.materials.snowFur : assets.materials.head), isSnow ? assets.materials.snowFur : assets.materials.head, true);
    this.headGroup.position.set(0, 0.39, -0.23);
    const nose = this.registerPartMesh(new THREE.Mesh(assets.geometries.nose, assets.materials.nose), assets.materials.nose, false);
    nose.position.set(0, -0.02, -0.15);
    const earL = this.registerPartMesh(new THREE.Mesh(assets.geometries.ear, limbMat), limbMat, false);
    earL.position.set(-0.07, 0.21, 0.04);
    const earR = this.registerPartMesh(new THREE.Mesh(assets.geometries.ear, limbMat), limbMat, false);
    earR.position.set(0.07, 0.21, 0.04);
    this.headGroup.add(head, nose, earL, earR);

    const tail = this.registerPartMesh(new THREE.Mesh(assets.geometries.tail, assets.materials.tail), assets.materials.tail, false);
    tail.position.set(0, 0.04, 0.24);
    this.bodyMesh.add(tail);

    const legPositions = [[-0.10, 0.09, -0.13], [0.10, 0.09, -0.13], [-0.11, 0.09, 0.14], [0.11, 0.09, 0.14]];
    for (const pos of legPositions) {
      const leg = this.registerPartMesh(new THREE.Mesh(assets.geometries.leg, limbMat), limbMat, false);
      leg.position.set(pos[0], pos[1], pos[2]);
      this.group.add(leg);
      this.legMeshes.push(leg);
    }
  }

  private buildBee() {
    const assets = MobResourceCache.getOrCreate(MobType.BEE, () => {
      const headTex = MobTextures.beeHead();
      const bodyTex = MobTextures.beeBody();
      return {
        textures: { head: headTex, body: bodyTex },
        materials: {
          head: new THREE.MeshLambertMaterial({ map: headTex }),
          body: new THREE.MeshLambertMaterial({ map: bodyTex }),
          wing: new THREE.MeshLambertMaterial({ color: 0xeef9ff, transparent: true, opacity: 0.78, side: THREE.DoubleSide }),
          antenna: new THREE.MeshLambertMaterial({ color: 0x261d14 })
        },
        geometries: {
          body: new THREE.BoxGeometry(0.42, 0.36, 0.56),
          face: new THREE.BoxGeometry(0.40, 0.34, 0.06),
          wing: new THREE.BoxGeometry(0.32, 0.02, 0.22),
          antenna: new THREE.BoxGeometry(0.03, 0.03, 0.12),
          leg: new THREE.BoxGeometry(0.04, 0.12, 0.04)
        }
      };
    });

    this.bodyMesh = this.registerPartMesh(new THREE.Mesh(assets.geometries.body, assets.materials.body), assets.materials.body, true);
    this.bodyMesh.position.set(0, 0.34, 0);
    this.group.add(this.bodyMesh);

    const face = this.registerPartMesh(new THREE.Mesh(assets.geometries.face, assets.materials.head), assets.materials.head, false);
    this.headGroup.position.set(0, 0.34, -0.29);
    const antL = this.registerPartMesh(new THREE.Mesh(assets.geometries.antenna, assets.materials.antenna), assets.materials.antenna, false);
    antL.position.set(-0.08, 0.08, -0.06);
    const antR = this.registerPartMesh(new THREE.Mesh(assets.geometries.antenna, assets.materials.antenna), assets.materials.antenna, false);
    antR.position.set(0.08, 0.08, -0.06);
    this.headGroup.add(face, antL, antR);

    const wingL = this.registerPartMesh(new THREE.Mesh(assets.geometries.wing, assets.materials.wing), assets.materials.wing, false);
    wingL.position.set(-0.26, 0.52, -0.02);
    const wingR = this.registerPartMesh(new THREE.Mesh(assets.geometries.wing, assets.materials.wing), assets.materials.wing, false);
    wingR.position.set(0.26, 0.52, -0.02);
    this.group.add(wingL, wingR);
    this.wingMeshes.push(wingL, wingR);

    for (let i = -1; i <= 1; i++) {
      const l = this.registerPartMesh(new THREE.Mesh(assets.geometries.leg, assets.materials.antenna), assets.materials.antenna, false);
      l.position.set(-0.10, 0.12, i * 0.13);
      const r = this.registerPartMesh(new THREE.Mesh(assets.geometries.leg, assets.materials.antenna), assets.materials.antenna, false);
      r.position.set(0.10, 0.12, i * 0.13);
      this.group.add(l, r);
    }
  }

  private buildSquid() {
    const assets = MobResourceCache.getOrCreate(MobType.SQUID, () => {
      const bodyTex = MobTextures.squidBody();
      return {
        textures: { body: bodyTex },
        materials: {
          body: new THREE.MeshLambertMaterial({ map: bodyTex }),
          tentacle: new THREE.MeshLambertMaterial({ color: 0x263751 })
        },
        geometries: {
          body: new THREE.BoxGeometry(0.68, 0.85, 0.68),
          tentacle: new THREE.BoxGeometry(0.11, 0.72, 0.11)
        }
      };
    });

    this.bodyMesh = this.registerPartMesh(new THREE.Mesh(assets.geometries.body, assets.materials.body), assets.materials.body, false);
    this.bodyMesh.position.set(0, 0.72, 0);
    this.group.add(this.bodyMesh);

    for (let i = 0; i < 8; i++) {
      const angle = (i / 8) * Math.PI * 2;
      const tMesh = this.registerPartMesh(new THREE.Mesh(assets.geometries.tentacle, assets.materials.tentacle), assets.materials.tentacle, false);
      tMesh.position.set(Math.cos(angle) * 0.24, 0.15, Math.sin(angle) * 0.24);
      this.group.add(tMesh);
      this.tentacleMeshes.push(tMesh);
    }
  }

  private addMaterial(mat: THREE.MeshLambertMaterial): THREE.MeshLambertMaterial {
    if (!this.materialBaseColors.has(mat)) {
      this.materials.push(mat);
      this.materialBaseColors.set(mat, mat.color.clone());
      if (mat.map && !this.mobTextures.includes(mat.map)) {
        this.mobTextures.push(mat.map);
      }
    }
    return mat;
  }

  private syncFlashMaterials() {
    const isHurt = this.hurtTimer > 0;
    const isCreeperFlash = !isHurt && this.type === MobType.CREEPER && this.isHissing && this.creeperFuseFlashing;

    if (!isHurt && !isCreeperFlash) {
      if (this.hurtMaterials) {
        for (const binding of this.partBindings) {
          if (binding.mesh.material !== binding.idleMaterial) {
            binding.mesh.material = binding.idleMaterial;
          }
        }
        for (const transientMat of this.hurtMaterials.values()) {
          if (!MobResourceCache.hasMaterial(transientMat)) {
            transientMat.dispose();
          }
        }
        this.hurtMaterials.clear();
        this.hurtMaterials = null;
      }
      return;
    }

    if (!this.hurtMaterials) {
      this.hurtMaterials = new Map();
    }

    const pulse = isHurt ? 0.65 + 0.35 * Math.sin(this.hurtTimer * 30) : 0;

    for (const binding of this.partBindings) {
      const idleMat = binding.idleMaterial;
      let transientMat = this.hurtMaterials.get(idleMat);
      if (!transientMat) {
        transientMat = idleMat.clone();
        this.hurtMaterials.set(idleMat, transientMat);
      }

      if (isHurt) {
        const base = this.materialBaseColors.get(idleMat) || idleMat.color;
        transientMat.color.setRGB(
          Math.min(1, base.r * 1.15 + 0.35 * pulse),
          base.g * (1 - 0.6 * pulse),
          base.b * (1 - 0.6 * pulse)
        );
        transientMat.emissive.setRGB(0.55 * pulse, 0.04, 0.04);
      } else {
        transientMat.color.setRGB(1.4, 1.4, 1.4);
        transientMat.emissive.setRGB(0.65, 0.65, 0.65);
      }

      if (binding.mesh.material !== transientMat) {
        binding.mesh.material = transientMat;
      }
    }
  }

  public onFireTimer: number = 0;

  public setOnFire(durationSeconds: number) {
    this.onFireTimer = Math.max(this.onFireTimer, durationSeconds);
  }

  // --- DAMAGE, AUDIO & HURT FLASH ---

  public takeDamage(amount: number, knockbackDir: THREE.Vector3) {
    if (!this.isAlive) return;

    this.health = Math.max(0, this.health - amount);
    this.hurtTimer = 0.25;
    if (!this.isHostile && this.type !== MobType.SPIDER && this.type !== MobType.ENDERMAN) {
      this.panicTimer = 4.0; // Passive mobs panic and sprint away
    }
    this.syncFlashMaterials();

    // Knockback (heavy bosses resist knockback)
    const kbScale = this.isBoss ? 0.12 : 1.0;
    this.velocity.x += knockbackDir.x * 5.5 * kbScale;
    if (!this.isBoss) {
      this.velocity.y = 3.5;
    }
    this.velocity.z += knockbackDir.z * 5.5 * kbScale;

    // Audio
    if (this.type === MobType.IRON_GOLEM) {
      this.sounds.playIronGolemHit();
    } else {
      this.sounds.playMobHit();
      this.playAmbientSound();
    }

    if (this.health <= 0) {
      this.die();
      return;
    }

    // Provoke neutral / conditional hostiles and Zombie Pigman horde aggro
    if (this.type === MobType.ZOMBIE_PIGMAN && !this.isAngry) {
      this.isAngry = true;
      this.isHostile = true;
      this.moveSpeed = 4.2; // Sprints furiously towards player!
      this.sounds.playPigmanAngry();
      this.onPigmanAggro?.(this.position);
    } else if ((this.type === MobType.SPIDER || this.type === MobType.ENDERMAN) && !this.isAngry) {
      this.isAngry = true;
      this.isHostile = true;
    } else if (this.type === MobType.WOLF && !this.isTamed && !this.isAngry) {
      this.isAngry = true;
      this.isHostile = true;
      this.moveSpeed = 3.8;
      this.sounds.playWolfGrowl();
    }

    if (this.type === MobType.ENDERMAN && this.cachedWorld && this.teleportCooldown <= 0) {
      this.teleportSafe(this.cachedWorld);
    }
  }

  public playAmbientSound() {
    switch (this.type) {
      case MobType.COW: this.sounds.playCow(); break;
      case MobType.PIG: this.sounds.playPig(); break;
      case MobType.SHEEP: this.sounds.playSheep(); break;
      case MobType.CHICKEN: this.sounds.playChicken(); break;
      case MobType.VILLAGER: this.sounds.playVillager(); break;
      case MobType.ZOMBIE: this.sounds.playZombie(); break;
      case MobType.CREEPER: this.sounds.playCreeperHiss(); break;
      case MobType.ZOMBIE_PIGMAN:
        if (this.isAngry) this.sounds.playPigmanAngry();
        else this.sounds.playPigmanGrunt();
        break;
      case MobType.GHAST: this.sounds.playGhastWeep(); break;
      case MobType.BLAZE: this.sounds.playBlazeBreathe(); break;
      case MobType.SKELETON: this.sounds.playSkeletonRattle(); break;
      case MobType.SPIDER: this.sounds.playMobHit(); break;
      case MobType.ENDERMAN: this.sounds.playPortalHum(); break;
      case MobType.ENDER_DRAGON: this.sounds.playGhastWeep(); break;
      case MobType.WOLF:
        if (this.isAngry) this.sounds.playWolfGrowl();
        else this.sounds.playWolfBark();
        break;
      case MobType.RABBIT: this.sounds.playRabbitHop(); break;
      case MobType.BEE: this.sounds.playBeeBuzz(); break;
      case MobType.SQUID: this.sounds.playSquidSplash(); break;
    }
  }

  public getDeathDrops(): MobDrop[] {
    const drops: MobDrop[] = [];
    const pushDrop = (id: number, count: number) => {
      if (count > 0) drops.push({ id, count });
    };

    switch (this.type) {
      case MobType.COW:
        pushDrop(ItemId.RAW_BEEF, 1 + Math.floor(Math.random() * 3));
        pushDrop(ItemId.LEATHER, Math.floor(Math.random() * 2));
        break;
      case MobType.PIG:
        pushDrop(ItemId.PORKCHOP, 1 + Math.floor(Math.random() * 2));
        break;
      case MobType.SHEEP:
        if (!this.isSheared) {
          pushDrop(ItemId.WOOL, 1 + Math.floor(Math.random() * 2));
        }
        pushDrop(ItemId.RAW_BEEF, 1);
        break;
      case MobType.CHICKEN:
        pushDrop(ItemId.FEATHER, 1 + Math.floor(Math.random() * 2));
        pushDrop(ItemId.RAW_CHICKEN, 1);
        break;
      case MobType.VILLAGER:
        if (Math.random() < 0.5) pushDrop(ItemId.EMERALD, 1);
        break;
      case MobType.ZOMBIE:
        pushDrop(ItemId.ROTTEN_FLESH, 1 + Math.floor(Math.random() * 2));
        break;
      case MobType.CREEPER:
        pushDrop(ItemId.GUNPOWDER, 1 + Math.floor(Math.random() * 2));
        break;
      case MobType.ZOMBIE_PIGMAN:
        pushDrop(ItemId.GOLD_NUGGET, 1 + Math.floor(Math.random() * 3));
        pushDrop(ItemId.ROTTEN_FLESH, 1 + Math.floor(Math.random() * 2));
        if (Math.random() < 0.2) pushDrop(ItemId.GOLD_INGOT, 1);
        break;
      case MobType.GHAST:
        pushDrop(ItemId.GHAST_TEAR, 1);
        pushDrop(ItemId.GUNPOWDER, 1 + Math.floor(Math.random() * 2));
        break;
      case MobType.BLAZE:
        pushDrop(ItemId.BLAZE_ROD, 1 + Math.floor(Math.random() * 2));
        break;
      case MobType.SKELETON:
        pushDrop(ItemId.BONE, 1 + Math.floor(Math.random() * 2));
        pushDrop(ItemId.ARROW, 1 + Math.floor(Math.random() * 3));
        break;
      case MobType.SPIDER:
        pushDrop(ItemId.STRING, 1 + Math.floor(Math.random() * 2));
        if (Math.random() < 0.35) pushDrop(ItemId.SPIDER_EYE, 1);
        break;
      case MobType.ENDERMAN:
        pushDrop(ItemId.ENDER_PEARL, 1 + (Math.random() < 0.35 ? 1 : 0));
        break;
      case MobType.ENDER_DRAGON:
        pushDrop(ItemId.DRAGON_EGG, 1);
        break;
      case MobType.FISH:
      case MobType.COD:
      case MobType.SALMON:
        pushDrop(ItemId.RAW_FISH, 1 + (Math.random() < 0.3 ? 1 : 0));
        break;
      case MobType.IRON_GOLEM:
        pushDrop(ItemId.IRON_INGOT, 3 + Math.floor(Math.random() * 3));
        break;
      case MobType.WOLF:
        break;
      case MobType.RABBIT:
        if (Math.random() < 0.65) pushDrop(ItemId.LEATHER, 1);
        break;
      case MobType.BEE:
        break;
      case MobType.SQUID:
        pushDrop(ItemId.COAL, 1 + Math.floor(Math.random() * 2));
        break;
    }

    return drops;
  }

  // --- FOOD LURING, BREEDING, TAMING & SHEARING HELPERS ---

  public getFavoredFoods(): number[] {
    switch (this.type) {
      case MobType.COW:
      case MobType.SHEEP:
        return [ItemId.WHEAT];
      case MobType.CHICKEN:
        return [ItemId.WHEAT_SEEDS];
      case MobType.PIG:
        return [ItemId.APPLE, ItemId.BREAD, (ItemId as any).CARROT || 174];
      case MobType.WOLF:
        return [ItemId.BONE, ItemId.RAW_BEEF, ItemId.PORKCHOP];
      case MobType.RABBIT:
        return [ItemId.WHEAT, ItemId.APPLE, Block.DANDELION];
      case MobType.BEE:
        return [Block.POPPY, Block.DANDELION, Block.BLUE_ORCHID, Block.PINK_BLOSSOM];
      default:
        return [];
    }
  }

  public isFavoredFood(itemId: number): boolean {
    if (!itemId) return false;
    return this.getFavoredFoods().includes(itemId);
  }

  public feed() {
    if (this.type === MobType.WOLF && this.isTamed) {
      this.health = Math.min(this.maxHealth, this.health + 4);
      this.sounds.playWolfBark();
      this.onSpawnHearts?.(this.position);
      return;
    }
    if (this.isBaby || this.inLove > 0) return;
    this.inLove = 30.0;
    this.onSpawnHearts?.(this.position);
  }

  public tameWithBone(): boolean {
    if (this.type !== MobType.WOLF || this.isTamed) return false;
    this.isTamed = true;
    this.isAngry = false;
    this.isHostile = false;
    this.maxHealth = 20;
    this.health = 20;
    this.moveSpeed = 3.6;
    if (this.wolfCollarMesh) {
      this.wolfCollarMesh.visible = true;
    }
    this.sounds.playWolfBark();
    this.onSpawnHearts?.(this.position);
    return true;
  }

  public toggleSitting(): boolean {
    if (this.type !== MobType.WOLF || !this.isTamed) return false;
    this.isSitting = !this.isSitting;
    this.velocity.x = 0;
    this.velocity.z = 0;
    this.isMoving = false;
    this.sounds.playWolfBark();
    return true;
  }

  public shear(): number {
    if (this.type !== MobType.SHEEP || this.isSheared || this.isBaby) return 0;
    this.isSheared = true;
    this.shearRegrowTimer = 24.0;
    const assets = MobResourceCache.get(MobType.SHEEP);
    if (assets && this.bodyMesh) {
      if (assets.geometries.shearedBody) this.bodyMesh.geometry = assets.geometries.shearedBody;
      if (assets.materials.shearedSkin) this.setPartIdleMaterial(this.bodyMesh, assets.materials.shearedSkin);
    }
    this.sounds.playShear();
    return 1 + Math.floor(Math.random() * 3);
  }

  public die() {
    this.isAlive = false;
    this.scene.remove(this.group);
  }

  // --- UPDATE & AI LOOP ---

  private clearNavPath(): void {
    if (this.navPath.length === 0 && Number.isNaN(this.navLastGoalX)) return;
    this.navPath = [];
    this.navIndex = 0;
    this.navRepathTimer = 0;
    this.navLastGoalX = NaN;
    this.navLastGoalY = NaN;
    this.navLastGoalZ = NaN;
    this.navStuckTimer = 0;
  }

  private getPathfindHeightBlocks(): number {
    if (
      this.type === MobType.SPIDER ||
      this.type === MobType.WOLF ||
      this.type === MobType.RABBIT ||
      this.type === MobType.CHICKEN ||
      this.isBaby
    ) {
      return 1;
    }
    if (this.type === MobType.IRON_GOLEM || this.type === MobType.ENDERMAN) {
      return 3;
    }
    return 2;
  }

  private steerTowardTarget(
    targetPos: THREE.Vector3,
    speed: number,
    dt: number,
    pathBudget?: PathfindBudget
  ): void {
    const directDx = targetPos.x - this.position.x;
    const directDz = targetPos.z - this.position.z;
    const horizDist = Math.hypot(directDx, directDz);
    const vertDist = Math.abs(targetPos.y - this.position.y);

    if (this.navRepathTimer > 0) {
      this.navRepathTimer -= dt;
    }

    if (!this.cachedWorld || (horizDist < 2.4 && vertDist <= 1.2)) {
      this.clearNavPath();
      if (horizDist > 0.001) {
        const angle = Math.atan2(directDx, directDz);
        this.rotationY = angle + Math.PI;
        this.wanderDir.set(directDx / horizDist, 0, directDz / horizDist);
        this.isMoving = true;
        this.velocity.x = this.wanderDir.x * speed;
        this.velocity.z = this.wanderDir.z * speed;
      }
      return;
    }

    while (this.navIndex < this.navPath.length) {
      const wp = this.navPath[this.navIndex];
      const wpDx = wp.x - this.position.x;
      const wpDz = wp.z - this.position.z;
      if (Math.hypot(wpDx, wpDz) <= 0.55 && Math.abs(wp.y - this.position.y) <= 1.3) {
        this.navIndex++;
      } else {
        break;
      }
    }

    const movedDist = Math.hypot(this.position.x - this.navLastCheckX, this.position.z - this.navLastCheckZ);
    if (movedDist < 0.15) {
      this.navStuckTimer += dt;
    } else {
      this.navStuckTimer = 0;
      this.navLastCheckX = this.position.x;
      this.navLastCheckZ = this.position.z;
    }

    const goalMoved =
      Number.isNaN(this.navLastGoalX) ||
      Math.hypot(targetPos.x - this.navLastGoalX, targetPos.z - this.navLastGoalZ) > 1.5 ||
      Math.abs(targetPos.y - this.navLastGoalY) > 1.2;

    const needRepath =
      this.navIndex >= this.navPath.length ||
      this.navRepathTimer <= 0 ||
      goalMoved ||
      this.navStuckTimer > 0.6;

    if (needRepath) {
      this.navStuckTimer = 0;
      this.navLastCheckX = this.position.x;
      this.navLastCheckZ = this.position.z;
      const res = findBlockPath(this.cachedWorld, this.position, targetPos, {
        entityHeightBlocks: this.getPathfindHeightBlocks(),
        avoidWater: this.type === MobType.ENDERMAN,
        maxRange: 22,
        maxNodes: 96,
        budget: pathBudget
      });
      if (!res.exhaustedBudget || res.path.length > 0) {
        this.navPath = res.path;
        this.navIndex = 0;
        this.navLastGoalX = targetPos.x;
        this.navLastGoalY = targetPos.y;
        this.navLastGoalZ = targetPos.z;
      }
      this.navRepathTimer = 0.5 + Math.random() * 0.25;
    }

    const aimTarget = this.navIndex < this.navPath.length ? this.navPath[this.navIndex] : targetPos;
    const dx = aimTarget.x - this.position.x;
    const dz = aimTarget.z - this.position.z;
    const d = Math.hypot(dx, dz);
    if (d > 0.001) {
      const angle = Math.atan2(dx, dz);
      this.rotationY = angle + Math.PI;
      this.wanderDir.set(dx / d, 0, dz / d);
      this.isMoving = true;
      this.velocity.x = this.wanderDir.x * speed;
      this.velocity.z = this.wanderDir.z * speed;
    }
  }

  public syncVisuals(alpha: number, visualDt: number, animate: boolean = true): void {
    if (!this.isAlive) return;
    const a = THREE.MathUtils.clamp(alpha, 0, 1);
    if (this.prevPosition.distanceToSquared(this.position) > 16) {
      this.group.position.copy(this.position);
    } else {
      this.group.position.lerpVectors(this.prevPosition, this.position, a);
    }

    let rotDiff = this.rotationY - this.prevRotationY;
    while (rotDiff > Math.PI) rotDiff -= Math.PI * 2;
    while (rotDiff < -Math.PI) rotDiff += Math.PI * 2;
    this.group.rotation.y = this.prevRotationY + rotDiff * a;

    if (animate) {
      this.updateAnimations(visualDt);
    }
  }

  public update(
    dt: number,
    world: World,
    playerPos: THREE.Vector3,
    onPlayerDamage: (amt: number) => void,
    onExplosion: (pos: THREE.Vector3, radius: number) => void,
    allMobs?: Mob[],
    playerHeldItemId: number = 0,
    pathBudget?: PathfindBudget,
    runAnimations: boolean = true
  ) {
    if (!this.isAlive) return;
    this.prevPosition.copy(this.position);
    this.prevRotationY = this.rotationY;
    this.cachedWorld = world;
    if (this.teleportCooldown > 0) this.teleportCooldown = Math.max(0, this.teleportCooldown - dt);
    if (this.pounceCooldown > 0) this.pounceCooldown = Math.max(0, this.pounceCooldown - dt);

    // Sheep wool regrowth while grazing grass
    if (this.type === MobType.SHEEP && this.isSheared) {
      this.shearRegrowTimer -= dt;
      if (this.shearRegrowTimer <= 0) {
        this.isSheared = false;
        const assets = MobResourceCache.get(MobType.SHEEP);
        if (assets && this.bodyMesh) {
          this.bodyMesh.geometry = assets.geometries.body;
          this.setPartIdleMaterial(this.bodyMesh, this.getSheepFleeceMaterial(assets));
        }
      }
    }

    // Enderman takes rapid water damage and teleports away
    if (this.type === MobType.ENDERMAN && this.inWater) {
      if (this.hurtTimer <= 0) {
        this.takeDamage(2, _zeroKnockbackScratch);
        if (!this.isAlive) return;
      }
      if (this.teleportCooldown <= 0) {
        this.teleportSafe(world);
      }
    }

    // Burning tick (e.g. Flame arrows / Fire Aspect)
    if (this.onFireTimer > 0) {
      const prevFloor = Math.floor(this.onFireTimer);
      this.onFireTimer = Math.max(0, this.onFireTimer - dt);
      if (Math.floor(this.onFireTimer) < prevFloor) {
        this.takeDamage(1, _zeroKnockbackScratch);
        if (!this.isAlive) return;
      }
    }

    // Love timer and breeding hearts
    if (this.inLove > 0) {
      this.inLove -= dt;
      if (Math.random() < dt * 0.8) {
        this.onSpawnHearts?.(this.position);
      }
    }

    // Baby growth
    if (this.isBaby) {
      this.growUpTimer -= dt;
      if (this.growUpTimer <= 0) {
        this.isBaby = false;
        this.group.scale.set(1, 1, 1);
        this.health = this.maxHealth;
      }
    }

    // 1. Hurt flash timer (strictly per-mob transient material swap)
    if (this.hurtTimer > 0) {
      this.hurtTimer = Math.max(0, this.hurtTimer - dt);
    }

    // 2. Ambient sound timer
    this.soundTimer -= dt;
    if (this.soundTimer <= 0) {
      const distSq = this.position.distanceToSquared(playerPos);
      if (distSq < 22 * 22) {
        this.playAmbientSound();
      }
      this.soundTimer = 5 + Math.random() * 12;
    }

    // 3. AI & Behavior
    const distToPlayer = this.position.distanceTo(playerPos);
    this.isMoving = false;
    this.creeperFuseFlashing = false;

    if (this.type === MobType.IRON_GOLEM) {
      this.updateIronGolemAI(dt, allMobs, pathBudget);
    } else if (this.isHostile) {
      this.updateHostileAI(dt, distToPlayer, playerPos, onPlayerDamage, onExplosion, pathBudget);
    } else {
      this.updatePassiveAI(dt, distToPlayer, playerPos, allMobs, playerHeldItemId, pathBudget);
    }

    this.syncFlashMaterials();

    // 4. Physics & Ground/Water Movement
    this.updatePhysics(dt, world);

    // 5. Walking and limb animation
    if (runAnimations) {
      this.updateAnimations(dt);
    }

    // 6. Update mesh position and rotation
    this.group.position.copy(this.position);
    this.group.rotation.y = this.rotationY;

    // 7. Head tracking player if nearby
    if (distToPlayer < 10) {
      const dx = playerPos.x - this.position.x;
      const dz = playerPos.z - this.position.z;
      const targetAngle = Math.atan2(dx, dz) + Math.PI;
      const relativeAngle = THREE.MathUtils.euclideanModulo(targetAngle - this.rotationY + Math.PI, Math.PI * 2) - Math.PI;
      this.headGroup.rotation.y = THREE.MathUtils.clamp(relativeAngle, -Math.PI / 3, Math.PI / 3);
    } else {
      this.headGroup.rotation.y *= Mob.dampFactor(0.9, dt);
    }
  }

  private updateIronGolemAI(dt: number, allMobs?: Mob[], pathBudget?: PathfindBudget) {
    if (this.attackCooldown > 0) {
      this.attackCooldown -= dt;
    }

    let nearestMonster: Mob | null = null;
    let nearestDist = 16.0;

    if (allMobs) {
      for (const m of allMobs) {
        if (!m.isAlive || m === this) continue;
        if (
          m.type === MobType.ZOMBIE ||
          m.type === MobType.CREEPER ||
          m.type === MobType.SKELETON ||
          (m.type === MobType.SPIDER && m.isHostile) ||
          (m.type === MobType.ENDERMAN && m.isAngry) ||
          (m.type === MobType.ZOMBIE_PIGMAN && m.isAngry)
        ) {
          const d = this.position.distanceTo(m.position);
          if (d < nearestDist) {
            nearestDist = d;
            nearestMonster = m;
          }
        }
      }
    }

    if (nearestMonster) {
      // March toward threatening monster
      this.steerTowardTarget(nearestMonster.position, 3.0, dt, pathBudget);

      // Strike target monster if within melee reach
      if (nearestDist < 2.4 && this.attackCooldown <= 0) {
        this.attackCooldown = 1.2;
        this.sounds.playIronGolemAttack();
        const knockback = this.wanderDir.clone().setY(0.7).normalize();
        nearestMonster.takeDamage(12, knockback);
        nearestMonster.velocity.y = 8.0; // Mighty uppercut launch into sky!
        for (const arm of this.armMeshes) {
          arm.rotation.x = -Math.PI / 1.5;
        }
      }
    } else {
      this.clearNavPath();
      // Peaceful village patrol
      this.aiTimer -= dt;
      if (this.aiTimer <= 0) {
        this.aiTimer = 4 + Math.random() * 6;
        if (Math.random() < 0.6) {
          const angle = Math.random() * Math.PI * 2;
          this.wanderDir.set(Math.sin(angle), 0, Math.cos(angle));
          this.rotationY = angle + Math.PI;
        } else {
          this.wanderDir.set(0, 0, 0);
        }
      }
      if (this.wanderDir.lengthSq() > 0.01) {
        this.isMoving = true;
        this.velocity.x = this.wanderDir.x * 1.8;
        this.velocity.z = this.wanderDir.z * 1.8;
      } else {
        const damp = Mob.dampFactor(0.85, dt);
        this.velocity.x *= damp;
        this.velocity.z *= damp;
      }
    }
  }

  private updatePassiveAI(
    dt: number,
    distToPlayer: number,
    playerPos: THREE.Vector3,
    allMobs?: Mob[],
    playerHeldItemId: number = 0,
    pathBudget?: PathfindBudget
  ) {
    if (this.isFish) {
      this.isMoving = true;
      this.aiTimer -= dt;

      // 1. Fleeing players when approached (within 5.5 blocks)
      if (distToPlayer < 5.5) {
        this.panicTimer = 3.0;
        const awayX = this.position.x - playerPos.x;
        const awayZ = this.position.z - playerPos.z;
        const distXZ = Math.hypot(awayX, awayZ) || 1;
        this.wanderDir.set(awayX / distXZ, 0, awayZ / distXZ).normalize();
        this.rotationY = Math.atan2(awayX, awayZ) + Math.PI;
        const sprintSpeed = this.moveSpeed * 2.0;
        this.velocity.x = this.wanderDir.x * sprintSpeed;
        this.velocity.z = this.wanderDir.z * sprintSpeed;
        this.walkCycle += dt * 5.0;
        return;
      }

      if (this.panicTimer > 0) {
        this.panicTimer -= dt;
        const sprintSpeed = this.moveSpeed * 1.8;
        this.velocity.x = this.wanderDir.x * sprintSpeed;
        this.velocity.z = this.wanderDir.z * sprintSpeed;
        this.walkCycle += dt * 4.5;
        return;
      }

      this.walkCycle += dt * 2.5;

      // 2. Schooling in small groups (Boids: alignment, cohesion, separation)
      if (this.aiTimer <= 0) {
        this.aiTimer = 2.5 + Math.random() * 3.5;

        let schoolCount = 0;
        const avgSchoolDir = _avgSchoolDirScratch.set(0, 0, 0);
        const centerSchoolPos = _centerSchoolPosScratch.set(0, 0, 0);
        const separateDir = _separateDirScratch.set(0, 0, 0);

        if (allMobs) {
          for (const other of allMobs) {
            if (other === this || !other.isAlive || !other.isFish) continue;
            const d = this.position.distanceTo(other.position);
            if (d < 6.5) {
              schoolCount++;
              avgSchoolDir.add(other.wanderDir);
              centerSchoolPos.add(other.position);
              if (d < 1.4 && d > 0.01) {
                _diffScratch.subVectors(this.position, other.position).divideScalar(d);
                separateDir.add(_diffScratch);
              }
            }
          }
        }

        if (schoolCount > 0 && Math.random() < 0.75) {
          centerSchoolPos.divideScalar(schoolCount);
          const toCenter = centerSchoolPos.sub(this.position).setY(0).normalize();
          avgSchoolDir.divideScalar(schoolCount).setY(0).normalize();

          this.wanderDir.copy(avgSchoolDir).multiplyScalar(0.45)
            .addScaledVector(toCenter, 0.4);
          if (separateDir.lengthSq() > 0.01) {
            this.wanderDir.addScaledVector(separateDir.normalize(), 0.35);
          }
          this.wanderDir.normalize();
        } else {
          // Smooth swim wander
          const angle = Math.random() * Math.PI * 2;
          this.wanderDir.set(Math.sin(angle), 0, Math.cos(angle)).normalize();
        }
        this.rotationY = Math.atan2(this.wanderDir.x, this.wanderDir.z) + Math.PI;
      }

      this.velocity.x = this.wanderDir.x * this.moveSpeed;
      this.velocity.z = this.wanderDir.z * this.moveSpeed;
      return;
    }

    this.aiTimer -= dt;

    // 1b. Squid serene deep-water roam
    if (this.type === MobType.SQUID) {
      this.isMoving = true;
      this.walkCycle += dt * 2.0;
      if (this.aiTimer <= 0) {
        this.aiTimer = 3.0 + Math.random() * 4.0;
        const angle = Math.random() * Math.PI * 2;
        this.wanderDir.set(Math.sin(angle), 0, Math.cos(angle)).normalize();
        this.rotationY = angle + Math.PI;
      }
      this.velocity.x = this.wanderDir.x * this.moveSpeed;
      this.velocity.z = this.wanderDir.z * this.moveSpeed;
      return;
    }

    // 1c. Bee aerial hover & flower attraction
    if (this.type === MobType.BEE) {
      this.walkCycle += dt * 4.0;
      this.hoverPhase += dt * 3.2;
      const isHoldingFlower = playerHeldItemId ? this.isFavoredFood(playerHeldItemId) : false;
      if (isHoldingFlower && distToPlayer <= 8.5) {
        this.isLured = true;
        const dx = playerPos.x - this.position.x;
        const dz = playerPos.z - this.position.z;
        const angle = Math.atan2(dx, dz);
        this.rotationY = angle + Math.PI;
        if (distToPlayer > 1.8) {
          this.wanderDir.set(Math.sin(angle), 0, Math.cos(angle)).normalize();
          this.isMoving = true;
          this.velocity.x = this.wanderDir.x * this.moveSpeed;
          this.velocity.z = this.wanderDir.z * this.moveSpeed;
        } else {
          const damp = Mob.dampFactor(0.7, dt);
          this.velocity.x *= damp;
          this.velocity.z *= damp;
        }
        return;
      }
      this.isLured = false;
      if (this.aiTimer <= 0) {
        this.aiTimer = 2.5 + Math.random() * 4.0;
        const angle = Math.random() * Math.PI * 2;
        this.wanderDir.set(Math.sin(angle), 0, Math.cos(angle)).normalize();
        this.rotationY = angle + Math.PI;
      }
      this.isMoving = true;
      this.velocity.x = this.wanderDir.x * this.moveSpeed * 0.75;
      this.velocity.z = this.wanderDir.z * this.moveSpeed * 0.75;
      return;
    }

    // 1d. Tamed Wolf Guard, Follow & Sit AI
    if (this.type === MobType.WOLF && this.isTamed) {
      if (this.attackCooldown > 0) this.attackCooldown -= dt;
      if (this.isSitting) {
        this.clearNavPath();
        this.wanderDir.set(0, 0, 0);
        const damp = Mob.dampFactor(0.6, dt);
        this.velocity.x *= damp;
        this.velocity.z *= damp;
        this.isMoving = false;
        return;
      }

      // Guard owner against nearby skeletons/zombies/spiders
      let guardTarget: Mob | null = null;
      let guardDist = 10.5;
      if (allMobs) {
        for (const m of allMobs) {
          if (!m.isAlive || m === this) continue;
          if (m.type === MobType.SKELETON || m.type === MobType.ZOMBIE || (m.type === MobType.SPIDER && m.isHostile)) {
            const d = this.position.distanceTo(m.position);
            if (d < guardDist) {
              guardDist = d;
              guardTarget = m;
            }
          }
        }
      }

      if (guardTarget) {
        this.steerTowardTarget(guardTarget.position, this.moveSpeed * 1.25, dt, pathBudget);
        if (guardDist < 1.8 && this.attackCooldown <= 0) {
          this.attackCooldown = 0.85;
          this.sounds.playWolfBark();
          guardTarget.takeDamage(4, this.wanderDir);
        }
        return;
      }

      if (distToPlayer > 4.2 && distToPlayer < 28) {
        const speedMult = distToPlayer > 10 ? 1.35 : 1.0;
        this.steerTowardTarget(playerPos, this.moveSpeed * speedMult, dt, pathBudget);
        return;
      }
    }

    if (this.panicTimer > 0) {
      this.clearNavPath();
      this.panicTimer -= dt;
      // Sprint away in panic
      this.isMoving = true;
      this.isLured = false;
      const dx = this.position.x - playerPos.x;
      const dz = this.position.z - playerPos.z;
      const angle = Math.atan2(dx, dz);
      this.wanderDir.set(Math.sin(angle), 0, Math.cos(angle)).normalize();
      this.rotationY = angle + Math.PI;
      const speed = this.moveSpeed * 2.2;
      this.velocity.x = this.wanderDir.x * speed;
      this.velocity.z = this.wanderDir.z * speed;
      return;
    }

    // Shy Rabbit scatter when player approaches closely without favored food
    if (this.type === MobType.RABBIT && distToPlayer < 3.4 && !(playerHeldItemId && this.isFavoredFood(playerHeldItemId))) {
      this.clearNavPath();
      this.panicTimer = 1.6;
      const dx = this.position.x - playerPos.x;
      const dz = this.position.z - playerPos.z;
      const angle = Math.atan2(dx, dz);
      this.wanderDir.set(Math.sin(angle), 0, Math.cos(angle)).normalize();
      this.rotationY = angle + Math.PI;
      this.isMoving = true;
      if (this.onGround) {
        this.velocity.y = 3.8;
        this.onGround = false;
      }
      this.velocity.x = this.wanderDir.x * this.moveSpeed * 1.9;
      this.velocity.z = this.wanderDir.z * this.moveSpeed * 1.9;
      return;
    }

    // Mob Food Luring: Cows follow Wheat, Chickens follow Wheat Seeds, Pigs follow Apples/Bread, Wolves Bone
    const isHoldingFood = playerHeldItemId ? this.isFavoredFood(playerHeldItemId) : false;
    if (isHoldingFood && distToPlayer <= 8.0) {
      this.isLured = true;
      const dx = playerPos.x - this.position.x;
      const dz = playerPos.z - this.position.z;
      const angle = Math.atan2(dx, dz);
      this.rotationY = angle + Math.PI;

      if (distToPlayer > 1.9) {
        // Follow player holding favored food
        this.steerTowardTarget(playerPos, this.moveSpeed * 1.25, dt, pathBudget);
      } else {
        // Close enough: stop and look up attentively at player
        this.clearNavPath();
        this.wanderDir.set(0, 0, 0);
        const damp = Mob.dampFactor(0.6, dt);
        this.velocity.x *= damp;
        this.velocity.z *= damp;
        this.isMoving = false;
      }
      return;
    }
    this.isLured = false;
    this.clearNavPath();

    if (this.aiTimer <= 0) {
      this.aiTimer = this.type === MobType.RABBIT ? 1.4 + Math.random() * 2.4 : 3 + Math.random() * 5;
      // Ambient vocal sounds when near player
      if (distToPlayer < 16 && Math.random() < 0.22) {
        if (this.type === MobType.COW) this.sounds.playCowMoo();
        else if (this.type === MobType.PIG) this.sounds.playPigOink();
        else if (this.type === MobType.SHEEP) this.sounds.playSheepBaa();
        else if (this.type === MobType.WOLF) this.sounds.playWolfBark();
      }

      if (Math.random() < 0.6) {
        // Pick new wandering direction
        const angle = Math.random() * Math.PI * 2;
        this.wanderDir.set(Math.sin(angle), 0, Math.cos(angle));
        this.rotationY = angle + Math.PI;
      } else {
        // Stand still and graze
        this.wanderDir.set(0, 0, 0);
      }
    }

    if (this.wanderDir.lengthSq() > 0.01) {
      this.isMoving = true;
      if (this.type === MobType.RABBIT && this.onGround && !this.inWater && Math.random() < dt * 4.5) {
        this.velocity.y = 3.2;
        this.onGround = false;
      }
      this.velocity.x = this.wanderDir.x * this.moveSpeed;
      this.velocity.z = this.wanderDir.z * this.moveSpeed;
    } else {
      const damp = Mob.dampFactor(0.8, dt);
      this.velocity.x *= damp;
      this.velocity.z *= damp;
    }
  }

  private updateHostileAI(
    dt: number,
    distToPlayer: number,
    playerPos: THREE.Vector3,
    onPlayerDamage: (amt: number) => void,
    onExplosion: (pos: THREE.Vector3, radius: number) => void,
    pathBudget?: PathfindBudget
  ) {
    if (this.attackCooldown > 0) {
      this.attackCooldown -= dt;
    }

    if (this.type === MobType.ZOMBIE) {
      // Occasional groaning when near player
      if (distToPlayer < 15 && Math.random() < dt * 0.48) {
        this.sounds.playZombieGroan();
      }

      // Zombie chases player if within 18 blocks
      if (distToPlayer < 18) {
        this.steerTowardTarget(playerPos, this.moveSpeed, dt, pathBudget);

        // Melee attack player
        if (distToPlayer < 1.3 && this.attackCooldown <= 0) {
          this.attackCooldown = 1.2;
          onPlayerDamage(3);
        }
      } else {
        // Idle wander
        this.updatePassiveAI(dt, distToPlayer, playerPos, undefined, 0, pathBudget);
      }
    } else if (this.type === MobType.CREEPER) {
      // Creeper stalks player, hisses, and detonates!
      if (distToPlayer < 16) {
        const dx = playerPos.x - this.position.x;
        const dz = playerPos.z - this.position.z;
        const angle = Math.atan2(dx, dz);

        if (distToPlayer < 3.2) {
          this.clearNavPath();
          this.rotationY = angle + Math.PI;
          // In fuse range! Stop and hiss
          this.velocity.x = 0;
          this.velocity.z = 0;
          this.isMoving = false;

          if (!this.isHissing) {
            this.isHissing = true;
            this.sounds.playCreeperHiss();
          }

          this.creeperFuseTimer += dt;

          // Inflate & flash white during fuse (strictly per-mob via syncFlashMaterials)
          const fuseRatio = this.creeperFuseTimer / 1.5;
          this.creeperFuseFlashing = Math.floor(fuseRatio * 16) % 2 === 0;
          const scaleVal = 1 + fuseRatio * 0.2;
          this.group.scale.set(scaleVal, scaleVal, scaleVal);

          // Detonate!
          if (this.creeperFuseTimer >= 1.5) {
            this.sounds.playExplosion();
            onExplosion(this.position.clone(), 3.5);
            if (distToPlayer < 5.0) {
              const damage = Math.round(18 * (1 - distToPlayer / 5.0));
              onPlayerDamage(damage);
            }
            this.die();
            return;
          }
        } else {
          // Out of detonation range, pursue
          if (this.isHissing) {
            // Player escaped, reset fuse
            this.isHissing = false;
            this.creeperFuseTimer = 0;
            this.creeperFuseFlashing = false;
            this.group.scale.set(1, 1, 1);
          }

          this.steerTowardTarget(playerPos, this.moveSpeed, dt, pathBudget);
        }
      } else {
        this.updatePassiveAI(dt, distToPlayer, playerPos, undefined, 0, pathBudget);
      }
    } else if (this.type === MobType.ZOMBIE_PIGMAN) {
      if (this.isAngry) {
        if (distToPlayer < 24) {
          this.steerTowardTarget(playerPos, this.moveSpeed, dt, pathBudget);

          // Melee strike with golden sword
          if (distToPlayer < 1.4 && this.attackCooldown <= 0) {
            this.attackCooldown = 0.9;
            this.sounds.playMobHit();
            onPlayerDamage(5);
          }
        } else {
          this.updatePassiveAI(dt, distToPlayer, playerPos, undefined, 0, pathBudget);
        }
      } else {
        this.updatePassiveAI(dt, distToPlayer, playerPos, undefined, 0, pathBudget);
      }
    } else if (this.type === MobType.GHAST) {
      // Ghast flight & artillery AI
      const dx = playerPos.x - this.position.x;
      const dz = playerPos.z - this.position.z;
      const dy = (playerPos.y + 7.5) - this.position.y;
      const angle = Math.atan2(dx, dz);
      this.rotationY = angle + Math.PI;

      // Hover spacing (14 - 28 blocks)
      if (distToPlayer < 14) {
        this.velocity.x = -Math.sin(angle) * 3.2;
        this.velocity.z = -Math.cos(angle) * 3.2;
      } else if (distToPlayer > 26) {
        this.velocity.x = Math.sin(angle) * 3.2;
        this.velocity.z = Math.cos(angle) * 3.2;
      } else {
        const damp = Mob.dampFactor(0.92, dt);
        this.velocity.x *= damp;
        this.velocity.z *= damp;
      }
      this.velocity.y = THREE.MathUtils.clamp(dy * 0.4, -2.2, 2.2);

      // Charge attack
      if (distToPlayer < 36) {
        this.ghastAttackTimer += dt;
        if (this.ghastAttackTimer > 1.8 && !this.ghastCharging) {
          this.ghastCharging = true;
          this.setPartIdleMaterial(this.ghastBodyMesh, this.ghastChargeMat);
          this.sounds.playGhastShoot();
        }

        if (this.ghastAttackTimer >= 3.0) {
          this.ghastAttackTimer = 0;
          this.ghastCharging = false;
          this.setPartIdleMaterial(this.ghastBodyMesh, this.ghastCalmMat);
          const startPos = this.position.clone().add(new THREE.Vector3(0, 0.4, 0));
          const aimDir = playerPos.clone().add(new THREE.Vector3(0, 1.0, 0)).sub(startPos).normalize();
          this.onSpawnFireball?.(startPos, aimDir);
        }
      } else {
        this.ghastAttackTimer = 0;
        if (this.ghastCharging) {
          this.ghastCharging = false;
          this.setPartIdleMaterial(this.ghastBodyMesh, this.ghastCalmMat);
        }
      }
    } else if (this.type === MobType.BLAZE) {
      // Blaze hovering AI
      const dx = playerPos.x - this.position.x;
      const dz = playerPos.z - this.position.z;
      const angle = Math.atan2(dx, dz);
      this.rotationY = angle + Math.PI;

      if (distToPlayer < 20) {
        this.isMoving = true;
        this.wanderDir.set(Math.sin(angle), 0, Math.cos(angle)).normalize();
        this.velocity.x = this.wanderDir.x * this.moveSpeed;
        this.velocity.z = this.wanderDir.z * this.moveSpeed;

        this.attackCooldown -= dt;
        if (this.attackCooldown <= 0) {
          this.attackCooldown = 2.4;
          this.sounds.playBlazeShoot();
          const startPos = this.position.clone().add(new THREE.Vector3(0, 1.2, 0));
          const aimDir = playerPos.clone().add(new THREE.Vector3(0, 0.9, 0)).sub(startPos).normalize();
          this.onSpawnFireball?.(startPos, aimDir);
        }
      } else {
        this.updatePassiveAI(dt, distToPlayer, playerPos, undefined, 0, pathBudget);
      }
    } else if (this.type === MobType.SKELETON) {
      // Skeleton kiting ranged archer
      const dx = playerPos.x - this.position.x;
      const dz = playerPos.z - this.position.z;
      const angle = Math.atan2(dx, dz);
      if (distToPlayer < 22) {
        if (distToPlayer > 11.5) {
          this.steerTowardTarget(playerPos, this.moveSpeed, dt, pathBudget);
        } else if (distToPlayer < 5.2) {
          this.clearNavPath();
          this.rotationY = angle + Math.PI;
          // Backpedal / strafe to maintain bow range
          this.isMoving = true;
          const backAngle = angle + Math.PI + (Math.sin(this.walkCycle * 0.5) > 0 ? 0.5 : -0.5);
          this.wanderDir.set(Math.sin(backAngle), 0, Math.cos(backAngle)).normalize();
          this.velocity.x = this.wanderDir.x * (this.moveSpeed * 0.85);
          this.velocity.z = this.wanderDir.z * (this.moveSpeed * 0.85);
        } else {
          this.clearNavPath();
          this.rotationY = angle + Math.PI;
          // Strafe slowly while lining up shot
          this.isMoving = true;
          const strafeAngle = angle + Math.PI / 2;
          this.wanderDir.set(Math.sin(strafeAngle), 0, Math.cos(strafeAngle)).normalize();
          this.velocity.x = this.wanderDir.x * (this.moveSpeed * 0.45);
          this.velocity.z = this.wanderDir.z * (this.moveSpeed * 0.45);
        }

        if (this.attackCooldown <= 0 && distToPlayer < 18) {
          this.attackCooldown = 2.2;
          this.sounds.playBowShoot();
          const startPos = this.position.clone().add(new THREE.Vector3(0, 1.45, 0));
          const aimTarget = playerPos.clone().add(new THREE.Vector3(0, 1.05 + distToPlayer * 0.045, 0));
          const aimDir = aimTarget.sub(startPos).normalize();
          this.onSpawnArrow?.(startPos, aimDir);
        }
      } else {
        this.updatePassiveAI(dt, distToPlayer, playerPos, undefined, 0, pathBudget);
      }
    } else if (this.type === MobType.SPIDER) {
      // Spider melee + leaping pounce + ledge climbing
      if (distToPlayer < 18) {
        const chaseSpeed = this.moveSpeed * (distToPlayer < 6 ? 1.25 : 1.0);
        this.steerTowardTarget(playerPos, chaseSpeed, dt, pathBudget);

        // Leap pounce toward player from mid-close distance
        if (this.onGround && distToPlayer > 2.2 && distToPlayer < 5.5 && this.pounceCooldown <= 0) {
          this.pounceCooldown = 2.4;
          this.velocity.y = 5.4;
          this.velocity.x = this.wanderDir.x * (this.moveSpeed * 2.1);
          this.velocity.z = this.wanderDir.z * (this.moveSpeed * 2.1);
        }

        if (distToPlayer < 1.5 && this.attackCooldown <= 0) {
          this.attackCooldown = 1.0;
          onPlayerDamage(2);
          this.sounds.playMobHit();
        }
      } else {
        this.updatePassiveAI(dt, distToPlayer, playerPos, undefined, 0, pathBudget);
      }
    } else if (this.type === MobType.ENDERMAN) {
      // Enderman: neutral until angry or approached closely; agile teleport flanking
      if (!this.isAngry && distToPlayer < 6.5) {
        this.isAngry = true;
      }

      if (this.isAngry && distToPlayer < 28) {
        this.steerTowardTarget(playerPos, this.moveSpeed * 1.45, dt, pathBudget);

        if (distToPlayer > 9.0 && this.teleportCooldown <= 0 && this.cachedWorld) {
          this.teleportSafe(this.cachedWorld, playerPos);
        }

        if (distToPlayer < 1.8 && this.attackCooldown <= 0) {
          this.attackCooldown = 1.1;
          onPlayerDamage(5);
          this.sounds.playPortalHum();
        }
      } else {
        this.updatePassiveAI(dt, distToPlayer, playerPos, undefined, 0, pathBudget);
      }
    } else if (this.type === MobType.ENDER_DRAGON) {
      // Ender Dragon: orbital boss flight around (0, 74, 0), crystal heal, swoop & dragon fireballs
      this.dragonOrbitTime += dt * 0.45;
      const orbitTime = this.dragonOrbitTime;
      const swooping = distToPlayer < 38 && Math.sin(orbitTime * 2.3) > 0.35;
      const targetX = swooping ? playerPos.x : Math.cos(orbitTime) * 26;
      const targetZ = swooping ? playerPos.z : Math.sin(orbitTime) * 26;
      const targetY = swooping ? Math.max(58, playerPos.y + 5.5) : 73 + Math.sin(orbitTime * 2.0) * 5.0;

      const dx = targetX - this.position.x;
      const dy = targetY - this.position.y;
      const dz = targetZ - this.position.z;
      const horizDist = Math.hypot(dx, dz) || 1;
      const angle = Math.atan2(dx, dz);
      this.rotationY = angle + Math.PI;
      this.isMoving = true;

      this.velocity.x = (dx / horizDist) * this.moveSpeed;
      this.velocity.z = (dz / horizDist) * this.moveSpeed;
      this.velocity.y = THREE.MathUtils.clamp(dy * 0.9, -6.5, 6.5);

      // End Crystal healing aura when hovering over obsidian pillars
      if (this.cachedWorld && this.health < this.maxHealth) {
        const px = Math.floor(this.position.x);
        const pz = Math.floor(this.position.z);
        for (let oy = 56; oy <= 86; oy += 2) {
          if (this.cachedWorld.getBlock(px, oy, pz) === Block.END_CRYSTAL) {
            this.health = Math.min(this.maxHealth, this.health + 2.5 * dt);
            break;
          }
        }
      }

      // Swoop contact wing-buffet damage
      if (distToPlayer < 4.5 && this.attackCooldown <= 0) {
        this.attackCooldown = 1.6;
        onPlayerDamage(6);
        this.sounds.playGhastWeep();
      }

      // Dragon fireball breath attack
      this.ghastAttackTimer += dt;
      if (distToPlayer < 52 && this.ghastAttackTimer >= 3.2) {
        this.ghastAttackTimer = 0;
        this.sounds.playGhastShoot();
        const startPos = this.position.clone().add(new THREE.Vector3(Math.sin(angle) * 2.6, 0.2, Math.cos(angle) * 2.6));
        const aimDir = playerPos.clone().add(new THREE.Vector3(0, 1.0, 0)).sub(startPos).normalize();
        this.onSpawnFireball?.(startPos, aimDir);
      }
    }
  }

  public teleportSafe(world: World, focusPos?: THREE.Vector3): boolean {
    if (this.teleportCooldown > 0) return false;
    const from = this.position.clone();
    const base = focusPos ?? this.position;

    for (let attempt = 0; attempt < 10; attempt++) {
      const angle = Math.random() * Math.PI * 2;
      const dist = focusPos ? 3.5 + Math.random() * 4.5 : 5.0 + Math.random() * 7.0;
      const tx = Math.floor(base.x + Math.sin(angle) * dist) + 0.5;
      const tz = Math.floor(base.z + Math.cos(angle) * dist) + 0.5;
      const baseY = Math.floor(base.y);

      for (let dy = 4; dy >= -4; dy--) {
        const ty = baseY + dy;
        if (ty < 2 || ty >= TerrainGenerator.CHUNK_HEIGHT - 6) continue;
        const floor = world.getBlock(Math.floor(tx), ty - 1, Math.floor(tz));
        const body1 = world.getBlock(Math.floor(tx), ty, Math.floor(tz));
        const body2 = world.getBlock(Math.floor(tx), ty + 1, Math.floor(tz));
        const body3 = world.getBlock(Math.floor(tx), ty + 2, Math.floor(tz));
        if (
          floor !== Block.AIR &&
          floor !== Block.WATER &&
          floor !== Block.LAVA &&
          BLOCK_DEFS[floor]?.solid &&
          body1 === Block.AIR &&
          body2 === Block.AIR &&
          body3 === Block.AIR
        ) {
          this.position.set(tx, ty, tz);
          this.prevPosition.copy(this.position);
          this.clearNavPath();
          this.velocity.set(0, 0, 0);
          this.teleportCooldown = 2.0;
          this.inWater = false;
          this.sounds.playPortalWarp();
          this.onTeleport?.(from, this.position.clone());
          return true;
        }
      }
    }
    return false;
  }

  private isHazardAt(world: World, wx: number, wy: number, wz: number): boolean {
    const bx = Math.floor(wx);
    const by = Math.floor(wy);
    const bz = Math.floor(wz);
    for (let yOff = -1; yOff <= 1; yOff++) {
      const b = world.getBlock(bx, by + yOff, bz);
      if (b === Block.LAVA || b === Block.CACTUS) return true;
      if (this.type === MobType.ENDERMAN && b === Block.WATER) return true;
    }
    // Check steep drop (> 3 blocks) unless flying/boss
    if (this.onGround && !this.isBoss && this.type !== MobType.GHAST) {
      let hasSupport = false;
      for (let d = 1; d <= 3; d++) {
        const below = world.getBlock(bx, by - d, bz);
        if (below !== Block.AIR && below !== Block.WATER) {
          hasSupport = below !== Block.LAVA;
          break;
        }
      }
      if (!hasSupport) return true;
    }
    return false;
  }

  private steerAroundHazard(world: World, dt: number) {
    if (!this.isMoving || this.isFish || this.isBoss || this.type === MobType.GHAST || this.type === MobType.BLAZE) {
      return;
    }
    const speed = Math.hypot(this.velocity.x, this.velocity.z);
    if (speed < 0.05) return;
    const probeDist = Math.max(0.85, speed * dt * 2.5);
    const nx = this.velocity.x / speed;
    const nz = this.velocity.z / speed;
    const lookX = this.position.x + nx * probeDist;
    const lookZ = this.position.z + nz * probeDist;

    if (!this.isHazardAt(world, lookX, this.position.y, lookZ)) return;

    // Try 90-degree left, 90-degree right, then reverse
    const candidates: [number, number][] = [
      [-nz, nx],
      [nz, -nx],
      [-nx, -nz]
    ];
    for (const [cx, cz] of candidates) {
      if (!this.isHazardAt(world, this.position.x + cx * probeDist, this.position.y, this.position.z + cz * probeDist)) {
        this.velocity.x = cx * speed * 0.7;
        this.velocity.z = cz * speed * 0.7;
        return;
      }
    }
    this.velocity.x = 0;
    this.velocity.z = 0;
    this.isMoving = false;
  }

  private hasSolidCollisionAt(world: World, x: number, y: number, z: number): boolean {
    const halfW = Math.min(0.45, this.width * 0.45);
    const halfD = Math.min(0.45, this.depth * 0.45);
    const minX = Math.floor(x - halfW);
    const maxX = Math.floor(x + halfW);
    const minZ = Math.floor(z - halfD);
    const maxZ = Math.floor(z + halfD);
    const minY = Math.floor(y + 0.15);
    const maxY = Math.floor(y + Math.max(0.5, this.height - 0.15));

    for (let bx = minX; bx <= maxX; bx++) {
      for (let by = minY; by <= maxY; by++) {
        for (let bz = minZ; bz <= maxZ; bz++) {
          const b = world.getBlock(bx, by, bz);
          if (b !== Block.AIR && b !== Block.WATER && b !== Block.LAVA && BLOCK_DEFS[b]?.solid) {
            return true;
          }
        }
      }
    }
    return false;
  }

  private updatePhysics(dt: number, world: World) {
    if (this.type === MobType.ENDER_DRAGON) {
      this.position.x += this.velocity.x * dt;
      this.position.y = Math.max(54, Math.min(108, this.position.y + this.velocity.y * dt));
      this.position.z += this.velocity.z * dt;
      this.onGround = false;
      this.inWater = false;
      return;
    }
    if (this.type === MobType.GHAST) {
      this.position.x += this.velocity.x * dt;
      this.position.y += this.velocity.y * dt;
      this.position.z += this.velocity.z * dt;
      return;
    }
    if (this.type === MobType.BLAZE) {
      const nextX = this.position.x + this.velocity.x * dt;
      if (!this.hasSolidCollisionAt(world, nextX, this.position.y, this.position.z)) {
        this.position.x = nextX;
      } else {
        this.velocity.x = 0;
      }
      const nextZ = this.position.z + this.velocity.z * dt;
      if (!this.hasSolidCollisionAt(world, this.position.x, this.position.y, nextZ)) {
        this.position.z = nextZ;
      } else {
        this.velocity.z = 0;
      }
      this.position.y += this.velocity.y * dt;
      const footY = Math.floor(this.position.y);
      if (world.getBlock(Math.floor(this.position.x), footY, Math.floor(this.position.z)) !== Block.AIR) {
        this.position.y = footY + 1.6;
      }
      return;
    }

    // Bee buoyant flower-hover aerial physics
    if (this.isAerial) {
      const bx = Math.floor(this.position.x);
      const bz = Math.floor(this.position.z);
      const groundH = typeof world.getLoadedOrEstimatedHeight === 'function' ? world.getLoadedOrEstimatedHeight(bx, bz) : 48;
      const targetHoverY = Math.max(groundH, 48) + 1.35 + Math.sin(this.hoverPhase) * 0.38;
      this.velocity.y = THREE.MathUtils.clamp((targetHoverY - this.position.y) * 2.2, -1.6, 1.6);

      const nextX = this.position.x + this.velocity.x * dt;
      if (!this.hasSolidCollisionAt(world, nextX, this.position.y, this.position.z)) {
        this.position.x = nextX;
      } else {
        this.wanderDir.x = -this.wanderDir.x;
        this.velocity.x = -this.velocity.x;
        this.rotationY = Math.atan2(this.wanderDir.x, this.wanderDir.z) + Math.PI;
      }
      const nextZ = this.position.z + this.velocity.z * dt;
      if (!this.hasSolidCollisionAt(world, this.position.x, this.position.y, nextZ)) {
        this.position.z = nextZ;
      } else {
        this.wanderDir.z = -this.wanderDir.z;
        this.velocity.z = -this.velocity.z;
        this.rotationY = Math.atan2(this.wanderDir.x, this.wanderDir.z) + Math.PI;
      }
      this.position.y += this.velocity.y * dt;
      this.onGround = false;
      this.inWater = false;
      return;
    }

    // Fish & Squid specialized aquatic swimming physics
    if (this.isAquatic) {
      const bx = Math.floor(this.position.x);
      const by = Math.floor(this.position.y);
      const bz = Math.floor(this.position.z);
      const inWater = world.getBlock(bx, by, bz) === Block.WATER || world.getBlock(bx, by + 1, bz) === Block.WATER;
      this.inWater = inWater;

      if (inWater) {
        this.group.rotation.z = 0;
        this.velocity.y = Math.sin(this.walkCycle * (this.type === MobType.SQUID ? 1.2 : 2.0)) * 0.22;
        const nextX = this.position.x + this.velocity.x * dt;
        const nextZ = this.position.z + this.velocity.z * dt;

        const blockNextX = world.getBlock(Math.floor(nextX), by, bz);
        if (blockNextX === Block.WATER || blockNextX === Block.AIR) {
          this.position.x = nextX;
        } else {
          this.wanderDir.x = -this.wanderDir.x;
          this.velocity.x = -this.velocity.x;
          this.rotationY = Math.atan2(this.wanderDir.x, this.wanderDir.z) + Math.PI;
        }

        const blockNextZ = world.getBlock(Math.floor(this.position.x), by, Math.floor(nextZ));
        if (blockNextZ === Block.WATER || blockNextZ === Block.AIR) {
          this.position.z = nextZ;
        } else {
          this.wanderDir.z = -this.wanderDir.z;
          this.velocity.z = -this.velocity.z;
          this.rotationY = Math.atan2(this.wanderDir.x, this.wanderDir.z) + Math.PI;
        }

        this.position.y += this.velocity.y * dt;

        // Steer away from solid obstacles
        const lookAheadX = Math.floor(this.position.x + (this.velocity.x > 0 ? 0.6 : -0.6));
        const lookAheadZ = Math.floor(this.position.z + (this.velocity.z > 0 ? 0.6 : -0.6));
        const forwardBlock = world.getBlock(lookAheadX, by, lookAheadZ);
        if (forwardBlock !== Block.WATER && forwardBlock !== Block.AIR) {
          this.wanderDir.negate();
          this.rotationY += Math.PI;
        }
        // Avoid jumping above surface
        if (world.getBlock(bx, by + 1, bz) === Block.AIR && this.position.y > by + 0.55) {
          this.velocity.y = -0.5;
        }
      } else {
        // Flop / settle on dry land
        this.velocity.y -= 18.0 * dt;
        this.position.y += this.velocity.y * dt;
        const groundY = typeof world.getSafeSpawnHeight === 'function' ? world.getSafeSpawnHeight(bx, bz) : 4;
        if (this.position.y <= groundY) {
          this.position.y = groundY;
          this.velocity.y = this.isFish ? 2.2 * Math.random() : 0;
          if (this.isFish) this.group.rotation.z = Math.PI / 2;
        }
      }
      return;
    }

    // Water check
    const blockAtPos = world.getBlock(
      Math.floor(this.position.x),
      Math.floor(this.position.y),
      Math.floor(this.position.z)
    );
    this.inWater = blockAtPos === Block.WATER;

    if (this.inWater) {
      // Buoyancy in water
      this.velocity.y = Math.min(this.velocity.y + 14.0 * dt, 1.8);
      const waterDrag = Mob.dampFactor(0.85, dt);
      this.velocity.x *= waterDrag;
      this.velocity.z *= waterDrag;

      // Water current flow push on mobs
      if (world.fluidSimulator) {
        const flow = world.fluidSimulator.getFlowVector(this.position.x, this.position.y + 0.3, this.position.z);
        if (flow.lengthSq() > 0.001) {
          this.velocity.x += flow.x * 2.2 * dt;
          this.velocity.z += flow.z * 2.2 * dt;
          if (flow.y < 0) {
            this.velocity.y += flow.y * 2.8 * dt;
          }
        }
      }
    } else {
      // Normal Gravity (+ slow-fall feather glide for Chickens!)
      this.velocity.y -= 18.0 * dt;
      if (this.type === MobType.CHICKEN && this.velocity.y < -2.2) {
        this.velocity.y = -2.2;
      }
    }

    // Auto step-climbing (jump up 1-block steps smoothly like Minecraft mobs, blocked by fences/2-high walls)
    if (this.isMoving && this.onGround && !this.inWater) {
      const stepX = this.position.x + (this.velocity.x > 0 ? 0.45 : (this.velocity.x < 0 ? -0.45 : 0));
      const stepZ = this.position.z + (this.velocity.z > 0 ? 0.45 : (this.velocity.z < 0 ? -0.45 : 0));
      const obstacleBlock = world.getBlock(Math.floor(stepX), Math.floor(this.position.y), Math.floor(stepZ));
      const overheadBlock = world.getBlock(Math.floor(stepX), Math.floor(this.position.y + 1.2), Math.floor(stepZ));
      const isFence = obstacleBlock === Block.OAK_FENCE || obstacleBlock === Block.NETHER_BRICK_FENCE;

      if (!isFence && obstacleBlock !== Block.AIR && obstacleBlock !== Block.WATER && BLOCK_DEFS[obstacleBlock]?.solid) {
        if (overheadBlock === Block.AIR || overheadBlock === Block.WATER || !BLOCK_DEFS[overheadBlock]?.solid) {
          this.velocity.y = 5.2; // Jump step!
          this.onGround = false;
        }
      }
    }

    // Steer around lava, cactus, water (Enderman), and cliff drops before horizontal integration
    this.steerAroundHazard(world, dt);

    // Horizontal solid-block collision resolution (prevents clipping through walls/fences)
    let hitWall = false;
    const nextX = this.position.x + this.velocity.x * dt;
    if (!this.hasSolidCollisionAt(world, nextX, this.position.y, this.position.z)) {
      this.position.x = nextX;
    } else {
      hitWall = true;
      this.velocity.x = 0;
      if (!this.isHostile) {
        this.wanderDir.x = -this.wanderDir.x;
        this.rotationY = Math.atan2(this.wanderDir.x, this.wanderDir.z) + Math.PI;
      }
    }

    const nextZ = this.position.z + this.velocity.z * dt;
    if (!this.hasSolidCollisionAt(world, this.position.x, this.position.y, nextZ)) {
      this.position.z = nextZ;
    } else {
      hitWall = true;
      this.velocity.z = 0;
      if (!this.isHostile) {
        this.wanderDir.z = -this.wanderDir.z;
        this.rotationY = Math.atan2(this.wanderDir.x, this.wanderDir.z) + Math.PI;
      }
    }

    if (hitWall && this.type === MobType.SPIDER && this.isHostile && this.isMoving) {
      this.velocity.y = 4.6;
      this.onGround = false;
    }

    // Vertical movement & ground/ceiling collision
    this.position.y += this.velocity.y * dt;

    // Ground block collision
    const footY = Math.floor(this.position.y);
    const groundBlock = world.getBlock(
      Math.floor(this.position.x),
      footY,
      Math.floor(this.position.z)
    );

    if (groundBlock !== Block.AIR && groundBlock !== Block.WATER && groundBlock !== Block.LAVA && BLOCK_DEFS[groundBlock]?.solid) {
      this.position.y = footY + 1;
      this.velocity.y = 0;
      this.onGround = true;
    } else {
      this.onGround = false;
    }

    // Drag
    if (this.onGround) {
      const groundDrag = Mob.dampFactor(0.85, dt);
      this.velocity.x *= groundDrag;
      this.velocity.z *= groundDrag;
    }
  }

  private updateAnimations(dt: number) {
    if (this.contactShadow) {
      this.contactShadow.visible = !this.inWater && !this.isAerial;
    }
    if (this.isMoving || (!this.onGround && !this.inWater)) {
      this.walkCycle += dt * 8.0;
    } else {
      this.walkCycle = 0;
    }

    const swing = Math.sin(this.walkCycle) * 0.55;

    // Four-legged mobs (Cow, Pig, Sheep, Wolf, Rabbit, Creeper)
    if (this.legMeshes.length === 8) {
      // Spider alternating arachnid gait
      for (let i = 0; i < 8; i++) {
        const sideSign = i % 2 === 0 ? 1 : -1;
        const pairPhase = (i >> 1) % 2 === 0 ? 1 : -1;
        this.legMeshes[i].rotation.y = sideSign * pairPhase * swing * 0.65;
      }
    } else if (this.legMeshes.length === 4) {
      if (this.type === MobType.RABBIT) {
        const hopTilt = !this.onGround ? THREE.MathUtils.clamp(-this.velocity.y * 0.16, -0.45, 0.45) : 0;
        this.group.rotation.x = hopTilt;
        this.legMeshes[0].rotation.x = hopTilt * 0.8;
        this.legMeshes[1].rotation.x = hopTilt * 0.8;
        this.legMeshes[2].rotation.x = -hopTilt * 1.1;
        this.legMeshes[3].rotation.x = -hopTilt * 1.1;
      } else if (this.type === MobType.WOLF && this.isSitting) {
        if (this.bodyMesh) {
          this.bodyMesh.position.y = 0.40;
          this.bodyMesh.rotation.x = -0.35;
        }
        this.headGroup.position.y = 0.56;
        this.legMeshes[0].rotation.x = 0;
        this.legMeshes[1].rotation.x = 0;
        this.legMeshes[2].rotation.x = -1.1;
        this.legMeshes[3].rotation.x = -1.1;
      } else {
        if (this.type === MobType.WOLF && this.bodyMesh) {
          this.bodyMesh.position.y = 0.56;
          this.bodyMesh.rotation.x = 0;
          this.headGroup.position.y = 0.64;
        }
        this.legMeshes[0].rotation.x = swing;
        this.legMeshes[1].rotation.x = -swing;
        this.legMeshes[2].rotation.x = -swing;
        this.legMeshes[3].rotation.x = swing;
      }
    } else if (this.legMeshes.length === 2) {
      // Two-legged mobs (Villager, Zombie, Skeleton, Enderman, Chicken)
      this.legMeshes[0].rotation.x = swing;
      this.legMeshes[1].rotation.x = -swing;
    }

    // Wolf tail angle indicates health & joy
    if (this.type === MobType.WOLF && this.tailMeshes.length > 0) {
      const hpRatio = THREE.MathUtils.clamp(this.health / Math.max(1, this.maxHealth), 0, 1);
      this.tailMeshes[0].rotation.x = 0.25 + (1 - hpRatio) * 0.75;
      this.tailMeshes[0].rotation.y = this.isTamed ? Math.sin(performance.now() * 0.011) * 0.28 : 0;
    }

    // Bee rapid iridescent wing flutter
    if (this.type === MobType.BEE && this.wingMeshes.length === 2) {
      const flutter = Math.sin(performance.now() * 0.045 + this.hoverPhase) * 0.58;
      this.wingMeshes[0].rotation.z = flutter;
      this.wingMeshes[1].rotation.z = -flutter;
      this.group.rotation.x = THREE.MathUtils.clamp(-this.velocity.y * 0.14, -0.25, 0.25);
    }

    // Squid rhythmic tentacle pulse flare
    if (this.type === MobType.SQUID && this.tentacleMeshes.length === 8) {
      const pulse = 0.25 + 0.35 * (0.5 + 0.5 * Math.sin(this.walkCycle * 2.2));
      for (let i = 0; i < 8; i++) {
        const angle = (i / 8) * Math.PI * 2;
        this.tentacleMeshes[i].rotation.x = Math.sin(angle) * pulse;
        this.tentacleMeshes[i].rotation.z = -Math.cos(angle) * pulse;
      }
    }

    // Skeleton raised bow-aim arms
    if (this.type === MobType.SKELETON && this.armMeshes.length === 2) {
      this.armMeshes[0].rotation.x = -Math.PI / 2 + 0.15 + Math.sin(this.walkCycle * 0.4) * 0.08;
      this.armMeshes[1].rotation.x = -Math.PI / 2 + 0.1;
    }

    // Ender Dragon wing flapping & tail wave
    if (this.type === MobType.ENDER_DRAGON) {
      const t = performance.now() * 0.006;
      if (this.wingMeshes.length === 2) {
        const flapAngle = Math.sin(t) * 0.48;
        this.wingMeshes[0].rotation.z = flapAngle;
        this.wingMeshes[1].rotation.z = -flapAngle;
      }
      for (let i = 0; i < this.tailMeshes.length; i++) {
        this.tailMeshes[i].position.y = -0.15 + Math.sin(t - i * 0.55) * 0.18;
      }
    }

    // Chicken wing flap
    if (this.type === MobType.CHICKEN && this.armMeshes.length === 2) {
      const flap = Math.sin(this.walkCycle * 2) * 0.45;
      this.armMeshes[0].rotation.z = -flap;
      this.armMeshes[1].rotation.z = flap;
    }

    // Iron Golem heavy arm swinging
    if (this.type === MobType.IRON_GOLEM && this.armMeshes.length === 2 && this.attackCooldown <= 0.6) {
      this.armMeshes[0].rotation.x = -swing * 0.7;
      this.armMeshes[1].rotation.x = swing * 0.7;
    }

    // Ghast tentacles swaying in sine waves
    if (this.type === MobType.GHAST && this.tentacleMeshes.length > 0) {
      const time = performance.now() * 0.0025;
      for (let i = 0; i < this.tentacleMeshes.length; i++) {
        this.tentacleMeshes[i].rotation.x = Math.sin(time + i * 0.7) * 0.35;
        this.tentacleMeshes[i].rotation.z = Math.cos(time + i * 0.5) * 0.25;
      }
    }

    // Fish tail fin and pectoral fin swimming oscillation
    if (this.isFish) {
      const swimRate = this.panicTimer > 0 ? 14 : 7;
      const amp = this.panicTimer > 0 ? 0.6 : 0.42;
      if (this.fishTailMesh) {
        this.fishTailMesh.rotation.y = Math.sin(this.walkCycle * swimRate) * amp;
      }
      if (this.fishFinMeshL && this.fishFinMeshR) {
        this.fishFinMeshL.rotation.z = Math.sin(this.walkCycle * 6) * 0.3;
        this.fishFinMeshR.rotation.z = -Math.sin(this.walkCycle * 6) * 0.3;
      }
      this.group.rotation.x = THREE.MathUtils.clamp(-this.velocity.y * 0.6, -0.4, 0.4);
    }

    // Blaze orbiting fire rods in 3 tiers
    if (this.type === MobType.BLAZE && this.blazeRods.length === 12) {
      const time = performance.now() * 0.003;
      for (let i = 0; i < 4; i++) {
        const theta = time * 2.2 + (i * Math.PI) / 2;
        this.blazeRods[i].position.set(Math.cos(theta) * 0.48, 0.45 + Math.sin(time * 3 + i) * 0.06, Math.sin(theta) * 0.48);
        this.blazeRods[i].rotation.y = -theta;
      }
      for (let i = 4; i < 8; i++) {
        const theta = -time * 1.8 + ((i - 4) * Math.PI) / 2;
        this.blazeRods[i].position.set(Math.cos(theta) * 0.58, 0.0 + Math.sin(time * 3 + i) * 0.06, Math.sin(theta) * 0.58);
        this.blazeRods[i].rotation.y = -theta;
      }
      for (let i = 8; i < 12; i++) {
        const theta = time * 2.0 + ((i - 8) * Math.PI) / 2;
        this.blazeRods[i].position.set(Math.cos(theta) * 0.46, -0.45 + Math.sin(time * 3 + i) * 0.06, Math.sin(theta) * 0.46);
        this.blazeRods[i].rotation.y = -theta;
      }
    }
  }

  public dispose() {
    this.isAlive = false;
    this.scene.remove(this.group);

    const disposedGeos = new Set<THREE.BufferGeometry>();
    const disposedMats = new Set<THREE.Material>();

    if (this.hurtMaterials) {
      for (const transientMat of this.hurtMaterials.values()) {
        if (!disposedMats.has(transientMat) && !MobResourceCache.hasMaterial(transientMat)) {
          disposedMats.add(transientMat);
          transientMat.dispose();
        }
      }
      this.hurtMaterials.clear();
      this.hurtMaterials = null;
    }

    this.group.traverse((child) => {
      if ((child as THREE.Light).isLight) {
        (child as THREE.Light).dispose?.();
        return;
      }
      if ((child as THREE.Mesh).isMesh) {
        if (child === this.contactShadow || child.userData?.sharedContactShadow) return;
        const mesh = child as THREE.Mesh;
        if (
          mesh.geometry &&
          !disposedGeos.has(mesh.geometry) &&
          !MobResourceCache.hasGeometry(mesh.geometry)
        ) {
          disposedGeos.add(mesh.geometry);
          mesh.geometry.dispose();
        }
        if (Array.isArray(mesh.material)) {
          for (const m of mesh.material) {
            if (!disposedMats.has(m) && !MobResourceCache.hasMaterial(m)) {
              disposedMats.add(m);
              m.dispose();
            }
          }
        } else if (
          mesh.material &&
          !disposedMats.has(mesh.material) &&
          !MobResourceCache.hasMaterial(mesh.material)
        ) {
          disposedMats.add(mesh.material);
          mesh.material.dispose();
        }
      }
    });
    this.contactShadow = undefined;

    for (const mat of this.materials) {
      if (!disposedMats.has(mat) && !MobResourceCache.hasMaterial(mat)) {
        disposedMats.add(mat);
        mat.dispose();
      }
    }
    this.materials = [];
    this.materialBaseColors.clear();
    this.partBindings = [];
    this.shadowCasterMeshes.clear();

    for (const tex of this.mobTextures) {
      if (!MobResourceCache.hasTexture(tex)) {
        tex.dispose();
      }
    }
    this.mobTextures = [];
  }
}
