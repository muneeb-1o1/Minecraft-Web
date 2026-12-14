import * as THREE from 'three';
import { Block, BLOCK_DEFS, ItemId, ITEM_DEFS, TextureIndex } from '../world/BlockTypes';
import { FACES } from '../world/Chunk';
import { TextureAtlas } from '../textures/TextureAtlas';
import { World } from '../world/World';
import { ItemStack } from '../gameplay/Inventory';

export interface FirstPersonHandHost {
  camera: THREE.PerspectiveCamera;
  world: World;
  atlas: TextureAtlas;
  readonly position: THREE.Vector3;
  getSelectedItem(): ItemStack | null | undefined;
}

export class FirstPersonHand {
  private readonly host: FirstPersonHandHost;
  public readonly handContainer: THREE.Group;
  public readonly handTorchLight: THREE.PointLight;
  public heldItemMesh: THREE.Object3D | null = null;
  public currentHeldItemId: number = 0;

  public swingProgress: number = 0;
  public isSwinging: boolean = false;
  public swayX: number = 0;
  public swayY: number = 0;
  public isChargingBow: boolean = false;
  public bowCharge: number = 0;
  public dynamicTorchEnabled: boolean = true;

  private equipPopProgress: number = 1.0;
  private handFlickerTimer: number = 0;
  private enchantShimmerTime: number = 0;
  private currentHeldEnchanted: boolean = false;
  private worldManagedHeldLight: boolean = false;

  private readonly heldExtrudedMat: THREE.MeshStandardMaterial;
  private readonly heldEnchantedMat: THREE.MeshStandardMaterial;
  private steveArmTexture: THREE.CanvasTexture | null = null;
  private steveSleeveTexture: THREE.CanvasTexture | null = null;
  private steveArmMat: THREE.MeshStandardMaterial | null = null;
  private steveSleeveMat: THREE.MeshStandardMaterial | null = null;
  private heldTorchStickMat: THREE.MeshStandardMaterial | null = null;
  private heldTorchHeadMat: THREE.MeshStandardMaterial | null = null;
  private materialPatcher: ((mat: THREE.Material) => void) | null = null;

  constructor(host: FirstPersonHandHost) {
    this.host = host;

    // Shared materials for 1st-person extruded held items
    this.heldExtrudedMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.4,
      metalness: 0.15
    });
    this.heldEnchantedMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.3,
      metalness: 0.25,
      emissive: new THREE.Color(0x9b4dff),
      emissiveIntensity: 0.35
    });

    // Held item setup attached to camera
    this.handContainer = new THREE.Group();
    this.handContainer.position.set(0.35, -0.35, -0.55);
    this.host.camera.add(this.handContainer);

    // Dynamic hand-held torch lighting (descriptor kept for standalone tests; World slot 0 owns scene light when managed)
    this.handTorchLight = new THREE.PointLight(0xffaa44, 0, 16);
    this.handTorchLight.layers.enable(1);
    this.handTorchLight.visible = true;
    this.handContainer.add(this.handTorchLight);
  }

  public setWorldManagedHeldLight(managed: boolean): void {
    this.worldManagedHeldLight = managed;
    if (!this.handTorchLight) return;
    if (managed) {
      if (this.handTorchLight.parent === this.handContainer) {
        this.handContainer.remove(this.handTorchLight);
      }
    } else if (this.dynamicTorchEnabled && this.handTorchLight.parent !== this.handContainer) {
      this.handContainer.add(this.handTorchLight);
    }
  }

  public setDynamicTorchEnabled(enabled: boolean): void {
    this.dynamicTorchEnabled = enabled;
    if (!this.handTorchLight) return;
    this.handTorchLight.visible = true;
    if (!enabled || this.worldManagedHeldLight) {
      if (!enabled) this.handTorchLight.intensity = 0;
      if (this.handTorchLight.parent === this.handContainer) {
        this.handContainer.remove(this.handTorchLight);
      }
    } else if (this.handTorchLight.parent !== this.handContainer) {
      this.handContainer.add(this.handTorchLight);
    }
  }

  // Trigger mining/attacking swing animation
  public triggerSwing(): void {
    if (!this.isSwinging) {
      this.isSwinging = true;
      this.swingProgress = 0;
    }
  }

  private isStackEnchanted(stack: ItemStack | null | undefined): boolean {
    if (!stack) return false;
    const s = stack as ItemStack & { enchantments?: { type: string; level: number }[]; enchanted?: boolean; enchantment?: string };
    return Boolean((s.enchantments && s.enchantments.length > 0) || s.enchanted || s.enchantment);
  }

  // Helper to create a miniature 3D voxel block with authentic texture coordinates on each face
  private createVoxelBlockGeometry(blockId: Block): THREE.BufferGeometry {
    const def = BLOCK_DEFS[blockId];
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];
    let vOffset = 0;

    const size = 0.18;
    const half = 0.5;

    for (let f = 0; f < 6; f++) {
      const face = FACES[f];
      const texIndex = def ? def.textures[f] : 0;
      const [u0, v0, u1, v1] = TextureAtlas.getUV(texIndex);

      for (let c = 0; c < 4; c++) {
        const corner = face.corners[c];
        positions.push(
          (corner[0] - half) * size,
          (corner[1] - half) * size,
          (corner[2] - half) * size
        );
        normals.push(face.norm[0], face.norm[1], face.norm[2]);
        colors.push(face.light, face.light, face.light);
      }

      uvs.push(
        u0, v0,
        u1, v0,
        u1, v1,
        u0, v1
      );

      indices.push(
        vOffset + 0, vOffset + 1, vOffset + 2,
        vOffset + 0, vOffset + 2, vOffset + 3
      );
      vOffset += 4;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setIndex(indices);
    return geo;
  }

  private getSteveArmMaterials(): { armMat: THREE.MeshStandardMaterial; sleeveMat: THREE.MeshStandardMaterial } {
    if (this.steveArmMat && this.steveSleeveMat) {
      return { armMat: this.steveArmMat, sleeveMat: this.steveSleeveMat };
    }

    if (typeof document !== 'undefined') {
      // Steve skin forearm texture (16x16 crisp pixel-art shading matching PlayerModel palette)
      const skinCanvas = document.createElement('canvas');
      skinCanvas.width = 16;
      skinCanvas.height = 16;
      const sctx = skinCanvas.getContext('2d');
      if (sctx) {
        sctx.fillStyle = '#c68966';
        sctx.fillRect(0, 0, 16, 16);
        const skinShades = ['#b87956', '#d39775', '#a96c4a', '#be815e'];
        for (let py = 0; py < 16; py++) {
          for (let px = 0; px < 16; px++) {
            const hash = ((px * 37 + py * 17) ^ (px * py)) & 7;
            if (hash === 0 || hash === 3) {
              sctx.fillStyle = skinShades[(px + py) % skinShades.length];
              sctx.fillRect(px, py, 1, 1);
            }
          }
        }
        // Subtle wrist shadow & knuckle highlight
        sctx.fillStyle = '#9e603e';
        sctx.fillRect(0, 14, 16, 2);
        sctx.fillStyle = '#dca280';
        sctx.fillRect(3, 2, 10, 2);
      }
      this.steveArmTexture = new THREE.CanvasTexture(skinCanvas);
      this.steveArmTexture.magFilter = THREE.NearestFilter;
      this.steveArmTexture.minFilter = THREE.NearestFilter;
      this.steveArmTexture.colorSpace = THREE.SRGBColorSpace;
      this.steveArmTexture.needsUpdate = true;

      // Steve cyan shirt sleeve cuff texture (16x16 pixel-art fabric)
      const sleeveCanvas = document.createElement('canvas');
      sleeveCanvas.width = 16;
      sleeveCanvas.height = 16;
      const cctx = sleeveCanvas.getContext('2d');
      if (cctx) {
        cctx.fillStyle = '#009ea0';
        cctx.fillRect(0, 0, 16, 16);
        const fabricShades = ['#00888a', '#12b4b6', '#007476'];
        for (let py = 0; py < 16; py++) {
          for (let px = 0; px < 16; px++) {
            if (((px * 29 + py * 13) & 3) === 0) {
              cctx.fillStyle = fabricShades[(px + py) % fabricShades.length];
              cctx.fillRect(px, py, 1, 1);
            }
          }
        }
        // Crisp cuff trim border
        cctx.fillStyle = '#00686a';
        cctx.fillRect(0, 0, 16, 2);
        cctx.fillStyle = '#1cc2c4';
        cctx.fillRect(0, 2, 16, 1);
      }
      this.steveSleeveTexture = new THREE.CanvasTexture(sleeveCanvas);
      this.steveSleeveTexture.magFilter = THREE.NearestFilter;
      this.steveSleeveTexture.minFilter = THREE.NearestFilter;
      this.steveSleeveTexture.colorSpace = THREE.SRGBColorSpace;
      this.steveSleeveTexture.needsUpdate = true;

      this.steveArmMat = new THREE.MeshStandardMaterial({
        map: this.steveArmTexture,
        roughness: 0.8,
        metalness: 0.02
      });
      this.steveSleeveMat = new THREE.MeshStandardMaterial({
        map: this.steveSleeveTexture,
        roughness: 0.72,
        metalness: 0.02
      });
    } else {
      this.steveArmMat = new THREE.MeshStandardMaterial({ color: 0xc68966, roughness: 0.8 });
      this.steveSleeveMat = new THREE.MeshStandardMaterial({ color: 0x009ea0, roughness: 0.72 });
    }

    this.materialPatcher?.(this.steveArmMat);
    this.materialPatcher?.(this.steveSleeveMat);

    return { armMat: this.steveArmMat, sleeveMat: this.steveSleeveMat };
  }

  private createSubUVBoxGeometry(
    width: number,
    height: number,
    depth: number,
    tileIndex: number,
    uMinFrac: number,
    vMinFrac: number,
    uMaxFrac: number,
    vMaxFrac: number
  ): THREE.BoxGeometry {
    const geo = new THREE.BoxGeometry(width, height, depth);
    const uvAttr = geo.getAttribute('uv');
    if (uvAttr) {
      const [tileU0, tileV0, tileU1, tileV1] = TextureAtlas.getUV(tileIndex);
      const subU0 = tileU0 + (tileU1 - tileU0) * uMinFrac;
      const subU1 = tileU0 + (tileU1 - tileU0) * uMaxFrac;
      const subV0 = tileV0 + (tileV1 - tileV0) * vMinFrac;
      const subV1 = tileV0 + (tileV1 - tileV0) * vMaxFrac;
      for (let i = 0; i < uvAttr.count; i++) {
        const u = uvAttr.getX(i);
        const v = uvAttr.getY(i);
        uvAttr.setXY(i, subU0 + u * (subU1 - subU0), subV0 + v * (subV1 - subV0));
      }
      uvAttr.needsUpdate = true;
    }
    return geo;
  }

  private buildExtrudedBlockTileGeometry(tileIndex: number): THREE.BufferGeometry | null {
    const image = this.host.atlas?.texture?.image as HTMLCanvasElement | undefined;
    if (!image || typeof image.getContext !== 'function') {
      return null;
    }
    const ctx = image.getContext('2d');
    if (!ctx) return null;

    const T = TextureAtlas.TILE_SIZE;
    const ox = (tileIndex % TextureAtlas.TILES_PER_ROW) * T;
    const oy = Math.floor(tileIndex / TextureAtlas.TILES_PER_ROW) * T;
    const imgData = ctx.getImageData(ox, oy, T, T).data;

    const gridSize = 16;
    const grid = new Uint8ClampedArray(gridSize * gridSize * 4);
    for (let gy = 0; gy < gridSize; gy++) {
      for (let gx = 0; gx < gridSize; gx++) {
        // Pick most-opaque texel in the 2x2 block so thin stems/petals remain crisp
        let bestAlpha = -1;
        let bestR = 0;
        let bestG = 0;
        let bestB = 0;
        for (let sy = 0; sy < 2; sy++) {
          for (let sx = 0; sx < 2; sx++) {
            const tx = gx * 2 + sx;
            const ty = gy * 2 + sy;
            const si = (ty * T + tx) * 4;
            const a = imgData[si + 3];
            if (a > bestAlpha) {
              bestAlpha = a;
              bestR = imgData[si];
              bestG = imgData[si + 1];
              bestB = imgData[si + 2];
            }
          }
        }
        const di = (gy * gridSize + gx) * 4;
        grid[di] = bestR;
        grid[di + 1] = bestG;
        grid[di + 2] = bestB;
        grid[di + 3] = Math.max(0, bestAlpha);
      }
    }

    const positions: number[] = [];
    const normals: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];

    const pixelSize = 1.0 / gridSize;
    const depth = pixelSize * 1.1;
    const halfDepth = depth * 0.5;
    let vOffset = 0;

    const isOpaque = (px: number, py: number): boolean => {
      if (px < 0 || px >= gridSize || py < 0 || py >= gridSize) return false;
      return grid[(py * gridSize + px) * 4 + 3] > 20;
    };

    const pushFace = (
      corners: [number, number, number][],
      norm: [number, number, number],
      r: number,
      g: number,
      b: number,
      shade: number
    ) => {
      for (const c of corners) {
        positions.push(c[0], c[1], c[2]);
        normals.push(norm[0], norm[1], norm[2]);
        colors.push(r * shade, g * shade, b * shade);
      }
      indices.push(
        vOffset, vOffset + 1, vOffset + 2,
        vOffset, vOffset + 2, vOffset + 3
      );
      vOffset += 4;
    };

    const tmpCol = new THREE.Color();
    for (let py = 0; py < gridSize; py++) {
      for (let px = 0; px < gridSize; px++) {
        const si = (py * gridSize + px) * 4;
        if (grid[si + 3] <= 20) continue;

        tmpCol.setRGB(grid[si] / 255, grid[si + 1] / 255, grid[si + 2] / 255, THREE.SRGBColorSpace);
        const r = tmpCol.r;
        const g = tmpCol.g;
        const b = tmpCol.b;

        const x0 = (px - gridSize * 0.5) * pixelSize;
        const x1 = x0 + pixelSize;
        const y1 = (gridSize * 0.5 - py) * pixelSize;
        const y0 = y1 - pixelSize;
        const z0 = -halfDepth;
        const z1 = halfDepth;

        pushFace([[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], [0, 0, 1], r, g, b, 1.0);
        pushFace([[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]], [0, 0, -1], r, g, b, 0.92);

        if (!isOpaque(px - 1, py)) {
          pushFace([[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]], [-1, 0, 0], r, g, b, 0.78);
        }
        if (!isOpaque(px + 1, py)) {
          pushFace([[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]], [1, 0, 0], r, g, b, 0.78);
        }
        if (!isOpaque(px, py - 1)) {
          pushFace([[x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]], [0, 1, 0], r, g, b, 0.95);
        }
        if (!isOpaque(px, py + 1)) {
          pushFace([[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]], [0, -1, 0], r, g, b, 0.68);
        }
      }
    }

    if (positions.length === 0) return null;

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setIndex(indices);
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    return geo;
  }

  private disposeHeldMesh(): void {
    if (!this.heldItemMesh) return;
    this.handContainer.remove(this.heldItemMesh);
    const sharedMats = new Set<THREE.Material>([
      this.host.world.terrainMaterial,
      this.heldExtrudedMat,
      this.heldEnchantedMat
    ]);
    if (this.steveArmMat) sharedMats.add(this.steveArmMat);
    if (this.steveSleeveMat) sharedMats.add(this.steveSleeveMat);
    if (this.heldTorchStickMat) sharedMats.add(this.heldTorchStickMat);
    if (this.heldTorchHeadMat) sharedMats.add(this.heldTorchHeadMat);

    this.heldItemMesh.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        const mesh = child as THREE.Mesh;
        mesh.geometry?.dispose();
        if (Array.isArray(mesh.material)) {
          for (const m of mesh.material) {
            if (!sharedMats.has(m)) m.dispose();
          }
        } else if (mesh.material && !sharedMats.has(mesh.material)) {
          mesh.material.dispose();
        }
      }
    });
    this.heldItemMesh = null;
  }

  // Set the currently held item (changes the 3D model in hand)
  public setHeldItem(itemId: number, heldStack?: ItemStack | null): void {
    const stack = heldStack !== undefined ? heldStack : this.host.getSelectedItem();
    const isEnchanted = this.isStackEnchanted(stack);

    if (this.currentHeldItemId === itemId && this.currentHeldEnchanted === isEnchanted && this.heldItemMesh) {
      return;
    }

    const itemChanged = this.currentHeldItemId !== itemId;
    this.currentHeldItemId = itemId;
    this.currentHeldEnchanted = isEnchanted;

    // Trigger crisp equip-pop animation when switching items
    if (itemChanged) {
      this.equipPopProgress = 0;
    }

    // Properly dispose old mesh geometries & non-shared materials
    this.disposeHeldMesh();

    // Modulate dynamic hand-held lighting intensity only (never toggle .visible to prevent GLSL recompile)
    if (this.handTorchLight) {
      this.handTorchLight.visible = true;
      let isGlowing = false;
      if (itemId === Block.TORCH || itemId === Block.LANTERN || itemId === Block.CAMPFIRE) {
        this.handTorchLight.color.setHex(0xffaa44);
        this.handTorchLight.distance = 18;
        isGlowing = true;
      } else if (itemId === Block.GLOWSTONE) {
        this.handTorchLight.color.setHex(0xffea55);
        this.handTorchLight.distance = 20;
        isGlowing = true;
      } else if (itemId === Block.SEA_LANTERN) {
        this.handTorchLight.color.setHex(0x88eeff);
        this.handTorchLight.distance = 20;
        isGlowing = true;
      } else if (itemId === Block.LAVA || itemId === ItemId.LAVA_BUCKET) {
        this.handTorchLight.color.setHex(0xff5511);
        this.handTorchLight.distance = 18;
        isGlowing = true;
      }
      this.handTorchLight.intensity = this.dynamicTorchEnabled && isGlowing ? 1.4 : 0;
    }

    if (itemId === Block.AIR || itemId === 0) {
      // Textured Empty Steve arm with pixel-art skin & sleeve cuff
      const { armMat, sleeveMat } = this.getSteveArmMaterials();
      const armGroup = new THREE.Group();
      const armGeo = new THREE.BoxGeometry(0.12, 0.35, 0.12);
      const arm = new THREE.Mesh(armGeo, armMat);
      arm.position.set(0, -0.05, 0);
      armGroup.add(arm);

      const sleeveGeo = new THREE.BoxGeometry(0.126, 0.12, 0.126);
      const sleeve = new THREE.Mesh(sleeveGeo, sleeveMat);
      sleeve.position.set(0, -0.16, 0);
      armGroup.add(sleeve);

      armGroup.rotation.set(Math.PI / 6, -Math.PI / 8, -Math.PI / 10);
      this.heldItemMesh = armGroup;
      this.handContainer.add(this.heldItemMesh);
      return;
    }

    // Atlas-textured 3D Torch model
    if (itemId === Block.TORCH) {
      const torchGroup = new THREE.Group();
      if (!this.heldTorchStickMat) {
        this.heldTorchStickMat = new THREE.MeshStandardMaterial({
          map: this.host.atlas.texture,
          roughness: 0.78,
          metalness: 0.02
        });
        this.materialPatcher?.(this.heldTorchStickMat);
      }
      if (!this.heldTorchHeadMat) {
        this.heldTorchHeadMat = new THREE.MeshStandardMaterial({
          map: this.host.atlas.texture,
          emissiveMap: this.host.atlas.emissiveTexture,
          emissive: new THREE.Color(0xffaa33),
          emissiveIntensity: 1.5,
          roughness: 0.15
        });
        this.materialPatcher?.(this.heldTorchHeadMat);
      }

      const stickGeo = this.createSubUVBoxGeometry(
        0.034,
        0.26,
        0.034,
        TextureIndex.TORCH,
        14 / 32,
        0 / 32,
        18 / 32,
        20 / 32
      );
      const stick = new THREE.Mesh(stickGeo, this.heldTorchStickMat);
      stick.position.y = -0.02;
      torchGroup.add(stick);

      const headGeo = this.createSubUVBoxGeometry(
        0.042,
        0.065,
        0.042,
        TextureIndex.TORCH,
        14 / 32,
        20 / 32,
        18 / 32,
        28 / 32
      );
      const head = new THREE.Mesh(headGeo, this.heldTorchHeadMat);
      head.position.y = 0.12;
      torchGroup.add(head);

      torchGroup.rotation.set(Math.PI / 5, -Math.PI / 10, -Math.PI / 12);
      this.heldItemMesh = torchGroup;
      this.handContainer.add(this.heldItemMesh);
      return;
    }

    // 3D Pixel-Extruded Non-Block Items (Tools, Swords, Bows, Potions, Buckets, Food, Gems, Armor, Boats, Minecarts)
    // and flat/cross-plant/torch/lantern blocks with valid atlas tiles
    const blockDef = BLOCK_DEFS[itemId];
    const isFlatOrPlantBlock = Boolean(
      blockDef &&
      (blockDef.renderShape === 'cross' ||
        blockDef.renderShape === 'flat' ||
        blockDef.renderShape === 'torch' ||
        blockDef.renderShape === 'lantern' ||
        blockDef.renderShape === 'door')
    );

    let extrudedGeo = this.host.atlas.buildExtrudedItemGeometry(itemId);
    if (!extrudedGeo && isFlatOrPlantBlock && blockDef && blockDef.textures[0] !== undefined) {
      extrudedGeo = this.buildExtrudedBlockTileGeometry(blockDef.textures[0]);
    }

    if (extrudedGeo) {
      const mat = isEnchanted ? this.heldEnchantedMat : this.heldExtrudedMat;
      const mesh = new THREE.Mesh(extrudedGeo, mat);
      const def = ITEM_DEFS[itemId];

      if (itemId === ItemId.BOW) {
        mesh.scale.setScalar(0.46);
        mesh.position.set(-0.02, 0.03, 0.0);
        mesh.rotation.set(-0.15, -Math.PI / 5.0, 0.12);
      } else if (def?.toolType) {
        mesh.scale.setScalar(0.46);
        mesh.position.set(0.01, 0.05, 0.02);
        mesh.rotation.set(-0.22, -Math.PI / 5.5, 0.14);
      } else {
        mesh.scale.setScalar(0.36);
        mesh.position.set(0.0, 0.03, 0.02);
        mesh.rotation.set(-0.12, -Math.PI / 6.0, 0.08);
      }

      this.heldItemMesh = mesh;
      this.handContainer.add(this.heldItemMesh);
      return;
    }

    // Standard 3D Voxel Block (Grass, Stone, Wood, Planks, TNT, etc.)
    if (blockDef) {
      const blockGeo = this.createVoxelBlockGeometry(itemId);
      let mat: THREE.Material = this.host.world.terrainMaterial;
      if (isEnchanted) {
        mat = new THREE.MeshStandardMaterial({
          map: this.host.atlas.texture,
          vertexColors: true,
          roughness: 0.7,
          metalness: 0.2,
          emissive: new THREE.Color(0x9b4dff),
          emissiveIntensity: 0.35
        });
        this.materialPatcher?.(mat);
      }
      this.heldItemMesh = new THREE.Mesh(blockGeo, mat);
      this.heldItemMesh.position.set(0, 0, 0);
      this.heldItemMesh.rotation.set(0.35, 0.75, -0.15);
      this.handContainer.add(this.heldItemMesh);
    } else {
      // Fallback voxel cube
      const itemGeo = new THREE.BoxGeometry(0.12, 0.12, 0.12);
      const itemMat = new THREE.MeshLambertMaterial({ color: 0xcccccc });
      this.materialPatcher?.(itemMat);
      this.heldItemMesh = new THREE.Mesh(itemGeo, itemMat);
      this.heldItemMesh.rotation.set(Math.PI / 6, Math.PI / 4, 0);
      this.handContainer.add(this.heldItemMesh);
    }
  }

  public update(dt: number, bobTimer: number, reducedMotion: boolean): void {
    this.handFlickerTimer += dt;

    // Check if held item's enchantment state changed dynamically (e.g. enchanted on table)
    const selected = this.host.getSelectedItem();
    const isEnch = this.isStackEnchanted(selected);
    if (selected && selected.id === this.currentHeldItemId && isEnch !== this.currentHeldEnchanted) {
      this.setHeldItem(selected.id, selected);
    }

    if (this.handTorchLight && this.handTorchLight.intensity > 0) {
      const isFlame =
        this.currentHeldItemId === Block.TORCH ||
        this.currentHeldItemId === Block.CAMPFIRE ||
        this.currentHeldItemId === Block.LANTERN ||
        this.currentHeldItemId === Block.LAVA ||
        this.currentHeldItemId === ItemId.LAVA_BUCKET;
      const flicker = isFlame
        ? 1.28 + 0.16 * Math.sin(this.handFlickerTimer * 10.5) + 0.06 * Math.cos(this.handFlickerTimer * 17.8)
        : 1.38 + 0.06 * Math.sin(this.handFlickerTimer * 3.2);
      this.handTorchLight.intensity = flicker;
      if (this.heldTorchHeadMat && this.currentHeldItemId === Block.TORCH) {
        this.heldTorchHeadMat.emissiveIntensity =
          1.38 + 0.24 * Math.sin(this.handFlickerTimer * 11.4);
      }
    }

    if (!this.currentHeldEnchanted && this.heldExtrudedMat && this.host.world) {
      const localLight = this.host.world.getLight(
        Math.floor(this.host.position.x),
        Math.floor(this.host.position.y + 1.1),
        Math.floor(this.host.position.z)
      );
      if (localLight.block >= 4) {
        this.heldExtrudedMat.emissive.setHex(0xff9944);
        this.heldExtrudedMat.emissiveIntensity = Math.min(0.24, localLight.block * 0.015);
      } else {
        this.heldExtrudedMat.emissiveIntensity = 0;
      }
    }

    if (this.isSwinging) {
      this.swingProgress += dt * 7.5;
      if (this.swingProgress >= 1.0) {
        this.swingProgress = 0;
        this.isSwinging = false;
      }
    }

    // Frame-rate-independent exponential decay for look-inertia sway
    if (reducedMotion) {
      this.swayX = 0;
      this.swayY = 0;
    } else {
      const swayDecay = 1 - Math.exp(-12.0 * dt);
      this.swayX = THREE.MathUtils.lerp(this.swayX, 0, swayDecay);
      this.swayY = THREE.MathUtils.lerp(this.swayY, 0, swayDecay);
    }

    // Advance equip-pop animation
    if (this.equipPopProgress < 1.0) {
      this.equipPopProgress = Math.min(1.0, this.equipPopProgress + dt * 5.5);
    }
    const popEase = 1 - Math.pow(1 - this.equipPopProgress, 3);
    const equipDropY = (1 - popEase) * -0.22;

    // Animate enchanted purple-magenta shimmer
    if (this.currentHeldEnchanted) {
      this.enchantShimmerTime += dt * 4.2;
      const pulse = 0.5 + 0.5 * Math.sin(this.enchantShimmerTime);
      this.heldEnchantedMat.emissive.setRGB(
        0.55 + pulse * 0.35,
        0.12 + pulse * 0.12,
        0.85 + pulse * 0.15
      );
      this.heldEnchantedMat.emissiveIntensity = 0.25 + pulse * 0.35;
    }

    // Calculate dynamic swing arc (punch / tool slice)
    const swingAngle = Math.sin(this.swingProgress * Math.PI);
    this.handContainer.rotation.x = -swingAngle * 0.85 + this.swayY * 0.8;
    this.handContainer.rotation.y = swingAngle * 0.55 + this.swayX * 0.8;
    this.handContainer.rotation.z = -swingAngle * 0.35;

    if (this.isChargingBow) {
      this.bowCharge = Math.min(1.0, this.bowCharge + dt * 1.5);
      const chargePull = this.bowCharge * 0.15;
      this.handContainer.position.set(
        0.22 - chargePull * 0.08 + this.swayX,
        -0.26 + chargePull * 0.04 + this.swayY + equipDropY,
        -0.45 + chargePull
      );
      this.handContainer.rotation.set(-0.15, -0.45, 0.25);
    } else {
      this.bowCharge = 0;
      const bobX = reducedMotion ? 0 : Math.cos(bobTimer * 0.5) * 0.022;
      const bobY = reducedMotion ? 0 : Math.abs(Math.sin(bobTimer)) * 0.025;
      this.handContainer.position.set(
        0.35 + bobX + this.swayX,
        -0.35 + bobY + this.swayY + equipDropY,
        -0.55
      );
    }
  }

  public patchMaterials(patcher: (mat: THREE.Material) => void): void {
    this.materialPatcher = patcher;
    patcher(this.heldExtrudedMat);
    patcher(this.heldEnchantedMat);
    if (this.steveArmMat) patcher(this.steveArmMat);
    if (this.steveSleeveMat) patcher(this.steveSleeveMat);
    if (this.heldTorchStickMat) patcher(this.heldTorchStickMat);
    if (this.heldTorchHeadMat) patcher(this.heldTorchHeadMat);
    if (this.heldItemMesh) {
      this.heldItemMesh.traverse((child) => {
        if ((child as THREE.Mesh).isMesh) {
          const mesh = child as THREE.Mesh;
          if (Array.isArray(mesh.material)) {
            mesh.material.forEach((m) => patcher(m));
          } else if (mesh.material && mesh.material !== this.host.world.terrainMaterial) {
            patcher(mesh.material);
          }
        }
      });
    }
  }

  public dispose(): void {
    this.disposeHeldMesh();
    this.heldExtrudedMat.dispose();
    this.heldEnchantedMat.dispose();
    this.steveArmMat?.dispose();
    this.steveSleeveMat?.dispose();
    this.steveArmTexture?.dispose();
    this.steveSleeveTexture?.dispose();
    this.heldTorchStickMat?.dispose();
    this.heldTorchHeadMat?.dispose();
  }
}
