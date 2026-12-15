import * as THREE from 'three';
import { World } from '../world/World';
import { Player } from '../player/Player';
import { Block, BLOCK_DEFS, ItemEnchantment, isBlockItem } from '../world/BlockTypes';
import { SoundManager } from '../audio/SoundManager';
import { TerrainGenerator } from '../world/TerrainGenerator';

const _itemShadowCanvasSize = 32;
const _itemFlowScratch = new THREE.Vector3();
let _sharedItemShadowGeo: THREE.CircleGeometry | null = null;
let _sharedItemShadowMat: THREE.MeshBasicMaterial | null = null;

let _sharedBlockItemGeo: THREE.BoxGeometry | null = null;
const _extrudedItemGeoCache = new Map<number, THREE.BufferGeometry>();
const _sharedItemMaterialCache = new Map<string, THREE.MeshStandardMaterial>();
const _cachedItemGeometries = new Set<THREE.BufferGeometry>();
const _cachedItemMaterials = new Set<THREE.Material>();

function getSharedBlockItemGeometry(): THREE.BoxGeometry {
  if (!_sharedBlockItemGeo) {
    _sharedBlockItemGeo = new THREE.BoxGeometry(0.24, 0.24, 0.24);
    _cachedItemGeometries.add(_sharedBlockItemGeo);
  }
  return _sharedBlockItemGeo;
}

function getCachedExtrudedItemGeometry(world: World, itemId: number): THREE.BufferGeometry | null {
  if (isBlockItem(itemId)) return null;
  const cached = _extrudedItemGeoCache.get(itemId);
  if (cached) return cached;
  const built = world.atlas?.buildExtrudedItemGeometry?.(itemId) ?? null;
  if (built) {
    _extrudedItemGeoCache.set(itemId, built);
    _cachedItemGeometries.add(built);
  }
  return built;
}

function getSharedExtrudedItemMaterial(itemId: number, isEnchanted: boolean): THREE.MeshStandardMaterial {
  const key = `extruded:${itemId}:${isEnchanted ? 1 : 0}`;
  let mat = _sharedItemMaterialCache.get(key);
  if (!mat) {
    mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.4,
      metalness: 0.15,
      ...(isEnchanted
        ? {
            emissive: new THREE.Color(0x9b4dff),
            emissiveIntensity: 0.42
          }
        : {})
    });
    _sharedItemMaterialCache.set(key, mat);
    _cachedItemMaterials.add(mat);
  }
  return mat;
}

function getSharedEnchantedBlockMaterial(
  itemId: number,
  atlasTexture: THREE.Texture | undefined
): THREE.MeshStandardMaterial {
  const texKey = atlasTexture?.uuid ?? 'default';
  const key = `block:${itemId}:1:${texKey}`;
  let mat = _sharedItemMaterialCache.get(key);
  if (!mat) {
    mat = new THREE.MeshStandardMaterial({
      map: atlasTexture,
      vertexColors: true,
      roughness: 0.65,
      metalness: 0.2,
      emissive: new THREE.Color(0x9b4dff),
      emissiveIntensity: 0.35
    });
    _sharedItemMaterialCache.set(key, mat);
    _cachedItemMaterials.add(mat);
  }
  return mat;
}

function getSharedItemShadowAssets(): { geo: THREE.CircleGeometry; mat: THREE.MeshBasicMaterial } {
  if (!_sharedItemShadowGeo) {
    _sharedItemShadowGeo = new THREE.CircleGeometry(0.22, 14);
    _sharedItemShadowGeo.rotateX(-Math.PI / 2);
  }
  if (!_sharedItemShadowMat) {
    let tex: THREE.CanvasTexture | undefined;
    if (typeof document !== 'undefined') {
      const c = document.createElement('canvas');
      c.width = _itemShadowCanvasSize;
      c.height = _itemShadowCanvasSize;
      const ctx = c.getContext('2d');
      if (ctx) {
        const g = ctx.createRadialGradient(16, 16, 1, 16, 16, 16);
        g.addColorStop(0.0, 'rgba(0, 0, 0, 0.55)');
        g.addColorStop(0.65, 'rgba(0, 0, 0, 0.22)');
        g.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, 32, 32);
      }
      tex = new THREE.CanvasTexture(c);
    }
    _sharedItemShadowMat = new THREE.MeshBasicMaterial({
      map: tex,
      color: tex ? 0xffffff : 0x000000,
      transparent: true,
      opacity: tex ? 0.85 : 0.35,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2
    });
  }
  return { geo: _sharedItemShadowGeo, mat: _sharedItemShadowMat };
}

export class ItemEntity {
  public uid: string;
  public id: number;
  public count: number;
  public durability?: number;
  public maxDurability?: number;
  public enchantments?: ItemEnchantment[];
  public position: THREE.Vector3;
  public velocity: THREE.Vector3;
  public mesh: THREE.Mesh;
  public isAlive: boolean = true;
  public wasInWater: boolean = false;
  public onWaterSplash?: (pos: THREE.Vector3) => void;
  public age: number = 0;
  private scene: THREE.Scene;
  private ownsMaterial: boolean = false;
  private contactShadow: THREE.Mesh;
  private readonly playerCenterScratch: THREE.Vector3 = new THREE.Vector3();
  private readonly pullDirScratch: THREE.Vector3 = new THREE.Vector3();

  constructor(
    scene: THREE.Scene,
    world: World,
    id: number,
    count: number,
    pos: THREE.Vector3,
    durability?: number,
    maxDurability?: number,
    enchantments?: ItemEnchantment[],
    uid?: string,
    initialVel?: { x: number; y: number; z: number }
  ) {
    this.uid = uid || `it_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    this.scene = scene;
    this.id = id;
    this.count = count;
    this.durability = durability;
    this.maxDurability = maxDurability;
    this.enchantments = enchantments && enchantments.length > 0 ? enchantments.map((e) => ({ ...e })) : undefined;
    this.position = pos.clone();
    this.velocity = initialVel
      ? new THREE.Vector3(initialVel.x, initialVel.y, initialVel.z)
      : new THREE.Vector3(
          (Math.random() - 0.5) * 2,
          2.5 + Math.random() * 1.5,
          (Math.random() - 0.5) * 2
        );

    const isEnchanted = Boolean(this.enchantments && this.enchantments.length > 0);
    const extrudedGeo = getCachedExtrudedItemGeometry(world, id);

    if (extrudedGeo) {
      const mat = getSharedExtrudedItemMaterial(id, isEnchanted);
      this.ownsMaterial = false;
      this.mesh = new THREE.Mesh(extrudedGeo, mat);
      this.mesh.scale.setScalar(0.36);
    } else {
      // Create 3D floating mini block mesh using shared BoxGeometry & material
      const geo = getSharedBlockItemGeometry();
      const mat: THREE.Material = isEnchanted
        ? getSharedEnchantedBlockMaterial(id, world.atlas?.texture)
        : world.terrainMaterial;
      this.ownsMaterial = false;
      this.mesh = new THREE.Mesh(geo, mat);
    }

    this.mesh.position.copy(this.position);
    this.scene.add(this.mesh);

    const shadowAssets = getSharedItemShadowAssets();
    this.contactShadow = new THREE.Mesh(shadowAssets.geo, shadowAssets.mat);
    this.contactShadow.position.set(this.position.x, this.position.y + 0.02, this.position.z);
    this.scene.add(this.contactShadow);
  }

  public update(
    dt: number,
    world: World,
    player: Player,
    sounds: SoundManager,
    onPickup: (
      id: number,
      count: number,
      durability?: number,
      maxDurability?: number,
      enchantments?: ItemEnchantment[]
    ) => boolean
  ) {
    if (!this.isAlive) return;

    this.age += dt;

    if (this.position.y < -16 || this.position.y > TerrainGenerator.CHUNK_HEIGHT + 32) {
      this.dispose();
      return;
    }

    // Fluid buoyancy and current forces
    const bx = Math.floor(this.position.x);
    const by = Math.max(0, Math.min(TerrainGenerator.CHUNK_HEIGHT - 1, Math.floor(this.position.y)));
    const bz = Math.floor(this.position.z);
    const blockAtItem = world.getBlock(bx, by, bz);
    const inFluid = blockAtItem === Block.WATER || blockAtItem === Block.LAVA;

    if (inFluid && !this.wasInWater) {
      this.wasInWater = true;
      if (blockAtItem === Block.WATER) {
        sounds?.playSplash?.();
        this.onWaterSplash?.(this.position);
      }
    } else if (!inFluid) {
      this.wasInWater = false;
    }

    if (inFluid) {
      // Gentle buoyancy: items float to water / lava surface
      if (blockAtItem === Block.WATER) {
        this.velocity.y = Math.min(this.velocity.y + 16.0 * dt, 1.2);
        this.velocity.x *= 0.92;
        this.velocity.z *= 0.92;
      } else {
        // Lava buoyancy and viscous drag
        this.velocity.y = Math.min(this.velocity.y + 12.0 * dt, 0.8);
        this.velocity.x *= 0.85;
        this.velocity.z *= 0.85;
      }

      // Fluid current forces push dropped items down streams and waterfalls
      if (world.fluidSimulator) {
        const flow = world.fluidSimulator.getFlowVector(this.position.x, this.position.y, this.position.z, _itemFlowScratch);
        if (flow.lengthSq() > 0.001) {
          const force = blockAtItem === Block.WATER ? 2.6 : 1.2;
          this.velocity.x += flow.x * force * dt;
          this.velocity.z += flow.z * force * dt;
          if (flow.y < 0) {
            this.velocity.y += flow.y * 2.5 * dt;
          }
        }
      }
    } else {
      // Gravity
      this.velocity.y -= 12.0 * dt;
    }

    // Move
    this.position.x += this.velocity.x * dt;
    this.position.y += this.velocity.y * dt;
    this.position.z += this.velocity.z * dt;

    // Simple block ground collision within CHUNK_HEIGHT = 128
    const gy = Math.floor(this.position.y);
    let isGrounded = false;
    if (gy >= 0 && gy < TerrainGenerator.CHUNK_HEIGHT) {
      const blockBelow = world.getBlock(Math.floor(this.position.x), gy, Math.floor(this.position.z));
      if (blockBelow !== Block.AIR && blockBelow !== Block.WATER && blockBelow !== Block.LAVA && BLOCK_DEFS[blockBelow]?.solid) {
        this.position.y = gy + 1;
        this.velocity.y = 0;
        this.velocity.x *= 0.8;
        this.velocity.z *= 0.8;
        isGrounded = true;
      }
    }

    // Floating bob & rotation
    const bob = Math.sin(this.age * 4) * 0.08;
    this.mesh.position.set(this.position.x, this.position.y + 0.16 + bob, this.position.z);
    this.mesh.rotation.y += dt * 2.5;
    this.contactShadow.visible = isGrounded && !inFluid;
    if (this.contactShadow.visible) {
      this.contactShadow.position.set(this.position.x, this.position.y + 0.02, this.position.z);
      const s = 0.88 - bob * 1.1;
      this.contactShadow.scale.set(s, 1, s);
    }

    // Magnetic pull towards player if closer than 2.5 blocks
    this.playerCenterScratch.set(player.position.x, player.position.y + 0.8, player.position.z);
    const distToPlayer = this.position.distanceTo(this.playerCenterScratch);

    if (distToPlayer < 2.5 && this.age > 0.4) {
      this.pullDirScratch.copy(this.playerCenterScratch).sub(this.position).normalize();
      this.position.addScaledVector(this.pullDirScratch, dt * 7.5);

      // Pickup distance
      if (distToPlayer < 0.9) {
        const pickedUp = onPickup(
          this.id,
          this.count,
          this.durability,
          this.maxDurability,
          this.enchantments
        );
        if (pickedUp) {
          sounds.playPop();
          this.dispose();
        }
      }
    }

    // Despawn after 5 minutes
    if (this.age > 300) {
      this.dispose();
    }
  }

  public dispose() {
    if (!this.isAlive && !this.mesh.parent) return;
    this.isAlive = false;
    this.scene.remove(this.mesh);
    this.scene.remove(this.contactShadow);
    if (this.mesh.geometry && !_cachedItemGeometries.has(this.mesh.geometry)) {
      this.mesh.geometry.dispose();
    }
    if (this.ownsMaterial) {
      if (Array.isArray(this.mesh.material)) {
        for (const m of this.mesh.material) {
          if (!_cachedItemMaterials.has(m)) {
            m.dispose();
          }
        }
      } else if (this.mesh.material && !_cachedItemMaterials.has(this.mesh.material)) {
        this.mesh.material.dispose();
      }
    }
  }
}
