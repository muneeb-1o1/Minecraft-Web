import * as THREE from 'three';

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
      headless: !hasDom,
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

export function getSharedContactShadowResources(): {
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
export function createMobTexture(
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
export const MobTextures = {
  // --- COW ---
  cowHead: () => createMobTexture(32, 32, (ctx, w, h) => {
    for (let y = 0; y < h; y += 4) {
      for (let x = 0; x < w; x += 4) {
        ctx.fillStyle = (x + y) % 8 === 0 ? '#482e1b' : ((x * y) % 7 === 0 ? '#5a3b23' : '#51331e');
        ctx.fillRect(x, y, 4, 4);
      }
    }
    ctx.fillStyle = '#dedcd4';
    ctx.fillRect(10, 4, 12, 10);
    ctx.fillStyle = '#c8c6be';
    ctx.fillRect(12, 6, 8, 6);

    ctx.fillStyle = '#b8b4a4';
    ctx.fillRect(2, 0, 6, 6);
    ctx.fillRect(24, 0, 6, 6);
    ctx.fillStyle = '#7a7668';
    ctx.fillRect(4, 0, 2, 4);
    ctx.fillRect(26, 0, 2, 4);

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(4, 12, 6, 6);
    ctx.fillRect(22, 12, 6, 6);
    ctx.fillStyle = '#1e1008';
    ctx.fillRect(6, 14, 4, 4);
    ctx.fillRect(22, 14, 4, 4);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(6, 14, 2, 2);
    ctx.fillRect(22, 14, 2, 2);

    ctx.fillStyle = '#d3988e';
    ctx.fillRect(6, 20, 20, 12);
    ctx.fillStyle = '#b87c72';
    ctx.fillRect(6, 20, 20, 2);
    ctx.fillStyle = '#3a1a12';
    ctx.fillRect(9, 24, 4, 4);
    ctx.fillRect(19, 24, 4, 4);
  }),

  cowBody: () => createMobTexture(32, 32, (ctx, w, h) => {
    for (let y = 0; y < h; y += 4) {
      for (let x = 0; x < w; x += 4) {
        ctx.fillStyle = (x + y) % 8 === 0 ? '#482e1b' : '#543621';
        ctx.fillRect(x, y, 4, 4);
      }
    }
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
    for (let y = 0; y < h; y += 4) {
      for (let x = 0; x < w; x += 4) {
        ctx.fillStyle = (x + y) % 8 === 0 ? '#ea8b7e' : '#f09689';
        ctx.fillRect(x, y, 4, 4);
      }
    }
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(2, 10, 6, 6);
    ctx.fillRect(24, 10, 6, 6);
    ctx.fillStyle = '#111111';
    ctx.fillRect(4, 12, 4, 4);
    ctx.fillRect(24, 12, 4, 4);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(4, 12, 2, 2);
    ctx.fillRect(24, 12, 2, 2);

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
  sheepHead: () => createMobTexture(32, 32, (ctx, w, _h) => {
    ctx.fillStyle = '#e4e1d6';
    ctx.fillRect(0, 0, w, 12);
    ctx.fillStyle = '#cfccc0';
    ctx.fillRect(0, 8, w, 4);

    ctx.fillStyle = '#c7ab8e';
    ctx.fillRect(0, 12, w, 20);
    ctx.fillStyle = '#b4987a';
    ctx.fillRect(0, 28, w, 4);

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(2, 14, 6, 4);
    ctx.fillRect(24, 14, 6, 4);
    ctx.fillStyle = '#26160c';
    ctx.fillRect(4, 14, 4, 4);
    ctx.fillRect(24, 14, 4, 4);

    ctx.fillStyle = '#9e795c';
    ctx.fillRect(12, 24, 8, 4);
  }),

  sheepFleece: () => createMobTexture(32, 32, (ctx, w, h) => {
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
    ctx.fillStyle = '#111111';
    ctx.fillRect(1, 4, 3, 3);
    ctx.fillRect(12, 4, 3, 3);
    ctx.fillStyle = '#c52424';
    ctx.fillRect(5, 0, 6, 3);
    ctx.fillStyle = '#e69a23';
    ctx.fillRect(5, 7, 6, 4);
    ctx.fillStyle = '#c52424';
    ctx.fillRect(6, 11, 4, 4);
  }),

  // --- VILLAGER ---
  villagerHead: () => createMobTexture(32, 32, (ctx, w, h) => {
    for (let y = 0; y < h; y += 4) {
      for (let x = 0; x < w; x += 4) {
        ctx.fillStyle = (x + y) % 8 === 0 ? '#b67e52' : '#be885d';
        ctx.fillRect(x, y, 4, 4);
      }
    }
    ctx.fillStyle = '#4c301c';
    ctx.fillRect(0, 0, w, 6);

    ctx.fillStyle = '#3c2211';
    ctx.fillRect(4, 10, 24, 4);

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(4, 14, 6, 4);
    ctx.fillRect(22, 14, 6, 4);
    ctx.fillStyle = '#267b32';
    ctx.fillRect(6, 14, 4, 4);
    ctx.fillRect(22, 14, 4, 4);
    ctx.fillStyle = '#174f1f';
    ctx.fillRect(6, 16, 2, 2);
    ctx.fillRect(22, 16, 2, 2);

    ctx.fillStyle = '#552f16';
    ctx.fillRect(10, 26, 12, 3);
  }),
  villagerRobe: () => createMobTexture(32, 32, (ctx, w, h) => {
    for (let y = 0; y < h; y += 4) {
      for (let x = 0; x < w; x += 4) {
        ctx.fillStyle = (x + y) % 8 === 0 ? '#482d1a' : '#563620';
        ctx.fillRect(x, y, 4, 4);
      }
    }
    ctx.fillStyle = '#22772c';
    ctx.fillRect(0, 16, w, 4);
    ctx.fillStyle = '#14521c';
    ctx.fillRect(12, 16, 8, 4);
  }),

  // --- ZOMBIE ---
  zombieHead: () => createMobTexture(32, 32, (ctx, w, h) => {
    for (let y = 0; y < h; y += 4) {
      for (let x = 0; x < w; x += 4) {
        ctx.fillStyle = (x + y) % 8 === 0 ? '#386328' : ((x * y) % 5 === 0 ? '#2c4e1f' : '#447532');
        ctx.fillRect(x, y, 4, 4);
      }
    }
    ctx.fillStyle = '#223e17';
    ctx.fillRect(0, 0, w, 8);
    ctx.fillRect(0, 6, 4, 4);
    ctx.fillRect(28, 6, 4, 4);

    ctx.fillStyle = '#0f1f0a';
    ctx.fillRect(4, 12, 6, 6);
    ctx.fillRect(22, 12, 6, 6);
    ctx.fillStyle = '#060d04';
    ctx.fillRect(6, 14, 3, 3);
    ctx.fillRect(23, 14, 3, 3);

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
    const greens = ['#3d8a2d', '#4ba537', '#5db747', '#327224', '#55af3f'];
    for (let y = 0; y < h; y += 4) {
      for (let x = 0; x < w; x += 4) {
        ctx.fillStyle = greens[(x * 7 + y * 13) % greens.length];
        ctx.fillRect(x, y, 4, 4);
      }
    }
    ctx.fillStyle = '#0b1609';
    ctx.fillRect(4, 8, 6, 6);
    ctx.fillRect(22, 8, 6, 6);
    ctx.fillRect(12, 14, 8, 8);
    ctx.fillRect(8, 18, 4, 10);
    ctx.fillRect(20, 18, 4, 10);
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
    for (let y = 0; y < h; y += 4) {
      for (let x = 0; x < w / 2; x += 4) {
        ctx.fillStyle = (x + y) % 8 === 0 ? '#f78fb3' : '#f8a5c2';
        ctx.fillRect(x, y, 4, 4);
      }
    }
    for (let y = 0; y < h; y += 4) {
      for (let x = w / 2; x < w; x += 4) {
        ctx.fillStyle = (x + y) % 8 === 0 ? '#2c4e1f' : '#386328';
        ctx.fillRect(x, y, 4, 4);
      }
    }
    ctx.fillStyle = '#e77f98';
    ctx.fillRect(4, 18, 8, 6);
    ctx.fillStyle = '#000000';
    ctx.fillRect(4, 12, 4, 4);
    ctx.fillStyle = '#1e272e';
    ctx.fillRect(18, 10, 8, 8);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(20, 12, 4, 4);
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
    ctx.fillStyle = '#ecf0f1';
    ctx.fillRect(6, 10, 20, 3);
    ctx.fillRect(6, 16, 20, 3);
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
    for (let y = 0; y < h; y += 4) {
      for (let x = 0; x < w; x += 4) {
        ctx.fillStyle = (x + y) % 8 === 0 ? '#ebeff2' : '#f5f6fa';
        ctx.fillRect(x, y, 4, 4);
      }
    }
    if (isCharging) {
      ctx.fillStyle = '#e84118';
      ctx.fillRect(12, 16, 12, 12);
      ctx.fillRect(40, 16, 12, 12);
      ctx.fillStyle = '#c23616';
      ctx.fillRect(14, 18, 8, 8);
      ctx.fillRect(42, 18, 8, 8);
      ctx.fillStyle = '#8b0000';
      ctx.fillRect(22, 36, 20, 20);
      ctx.fillStyle = '#c23616';
      ctx.fillRect(26, 40, 12, 12);
    } else {
      ctx.fillStyle = '#718093';
      ctx.fillRect(12, 22, 12, 4);
      ctx.fillRect(40, 22, 12, 4);
      ctx.fillStyle = '#a4b0be';
      ctx.fillRect(16, 26, 4, 12);
      ctx.fillRect(44, 26, 4, 12);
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
  fishBody: () => createMobTexture(16, 16, (ctx) => {
    ctx.fillStyle = '#6b8994';
    ctx.fillRect(0, 0, 16, 16);
    ctx.fillStyle = '#4c646e';
    ctx.fillRect(0, 0, 16, 4);
    ctx.fillStyle = '#9cb6bf';
    ctx.fillRect(0, 10, 16, 6);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(2, 4, 3, 3);
    ctx.fillStyle = '#1a1a1a';
    ctx.fillRect(3, 5, 2, 2);
    for (let y = 4; y < 10; y += 2) {
      for (let x = 4; x < 14; x += 3) {
        ctx.fillStyle = '#59747d';
        ctx.fillRect(x, y, 2, 1);
      }
    }
  }),
  fishTail: () => createMobTexture(16, 16, (ctx) => {
    ctx.clearRect(0, 0, 16, 16);
    ctx.fillStyle = '#4c646e';
    ctx.fillRect(4, 2, 4, 12);
    ctx.fillStyle = '#6b8994';
    ctx.fillRect(8, 0, 6, 16);
    ctx.fillStyle = '#9cb6bf';
    ctx.fillRect(10, 4, 4, 8);
  }),
  salmonBody: () => createMobTexture(16, 16, (ctx) => {
    ctx.fillStyle = '#c0392b';
    ctx.fillRect(0, 0, 16, 16);
    ctx.fillStyle = '#27ae60';
    ctx.fillRect(0, 0, 5, 16);
    ctx.fillStyle = '#e74c3c';
    ctx.fillRect(5, 10, 11, 6);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(2, 4, 3, 3);
    ctx.fillStyle = '#111111';
    ctx.fillRect(2, 5, 2, 2);
  }),
  salmonTail: () => createMobTexture(16, 16, (ctx) => {
    ctx.clearRect(0, 0, 16, 16);
    ctx.fillStyle = '#1e824c';
    ctx.fillRect(4, 2, 4, 12);
    ctx.fillStyle = '#27ae60';
    ctx.fillRect(8, 0, 6, 16);
  }),
  tropicalFishBody: () => createMobTexture(16, 16, (ctx) => {
    ctx.fillStyle = '#e67e22';
    ctx.fillRect(0, 0, 16, 16);
    ctx.fillStyle = '#111111';
    ctx.fillRect(4, 0, 4, 16);
    ctx.fillRect(10, 0, 4, 16);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(5, 0, 2, 16);
    ctx.fillRect(11, 0, 2, 16);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(1, 4, 3, 3);
    ctx.fillStyle = '#000000';
    ctx.fillRect(2, 5, 2, 2);
  }),
  tropicalFishTail: () => createMobTexture(16, 16, (ctx) => {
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
    for (let y = 0; y < h; y += 4) {
      for (let x = 0; x < w; x += 4) {
        ctx.fillStyle = (x + y) % 8 === 0 ? '#d2cec5' : ((x * y) % 6 === 0 ? '#b8b2a7' : '#c8c2b7');
        ctx.fillRect(x, y, 4, 4);
      }
    }
    ctx.fillStyle = '#8e887d';
    ctx.fillRect(4, 8, 24, 4);
    ctx.fillStyle = '#111111';
    ctx.fillRect(6, 12, 6, 4);
    ctx.fillRect(20, 12, 6, 4);
    ctx.fillStyle = '#d62424';
    ctx.fillRect(8, 12, 2, 4);
    ctx.fillRect(22, 12, 2, 4);
    ctx.fillStyle = '#6e685f';
    ctx.fillRect(10, 24, 12, 2);
  }),
  ironGolemBody: () => createMobTexture(32, 32, (ctx, w, h) => {
    for (let y = 0; y < h; y += 4) {
      for (let x = 0; x < w; x += 4) {
        ctx.fillStyle = (x + y) % 8 === 0 ? '#ccc8bf' : '#bcb6ab';
        ctx.fillRect(x, y, 4, 4);
      }
    }
    ctx.fillStyle = '#3f722a';
    ctx.fillRect(4, 0, 4, 16);
    ctx.fillRect(8, 8, 4, 8);
    ctx.fillRect(20, 4, 4, 20);
    ctx.fillRect(24, 12, 4, 12);
    ctx.fillStyle = '#5c963e';
    ctx.fillRect(4, 4, 2, 8);
    ctx.fillRect(20, 8, 2, 10);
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
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(4, 14, 6, 4);
    ctx.fillRect(22, 14, 6, 4);
    ctx.fillStyle = '#18181a';
    ctx.fillRect(6, 14, 4, 4);
    ctx.fillRect(22, 14, 4, 4);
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
    ctx.fillStyle = '#7c8ca3';
    ctx.fillRect(8, 6, 4, 4);
    ctx.fillRect(20, 18, 4, 4);
    ctx.fillStyle = '#f2efe4';
    ctx.fillRect(4, 22, 6, 6);
    ctx.fillRect(22, 22, 6, 6);
    ctx.fillStyle = '#141720';
    ctx.fillRect(6, 24, 3, 3);
    ctx.fillRect(23, 24, 3, 3);
  }),
};
