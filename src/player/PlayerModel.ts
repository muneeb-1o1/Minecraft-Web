import * as THREE from 'three';
import { Block, ItemId, ITEM_DEFS, BLOCK_DEFS } from '../world/BlockTypes';
import { Inventory } from '../gameplay/Inventory';
import { TextureAtlas } from '../textures/TextureAtlas';
import { getAtlasUV } from '../world/ChunkMesher';

export class PlayerModel {
  public group: THREE.Group;
  public atlas: TextureAtlas;

  // Body parts
  public headGroup: THREE.Group;
  public headMesh: THREE.Mesh;
  public torsoGroup: THREE.Group;
  public torsoMesh: THREE.Mesh;
  public leftArmGroup: THREE.Group;
  public leftArmMesh: THREE.Mesh;
  public rightArmGroup: THREE.Group;
  public rightArmMesh: THREE.Mesh;
  public leftLegGroup: THREE.Group;
  public leftLegMesh: THREE.Mesh;
  public rightLegGroup: THREE.Group;
  public rightLegMesh: THREE.Mesh;

  // Hand attachment for held item in 3rd person
  public handAttachment: THREE.Group;
  public heldItemMesh: THREE.Object3D | null = null;
  private currentHeldId: number = 0;

  // 3D Armor meshes
  public helmetMesh: THREE.Mesh;
  public chestplateMesh: THREE.Mesh;
  public leftPauldronMesh: THREE.Mesh;
  public rightPauldronMesh: THREE.Mesh;
  public leftLeggingMesh: THREE.Mesh;
  public rightLeggingMesh: THREE.Mesh;
  public leftBootMesh: THREE.Mesh;
  public rightBootMesh: THREE.Mesh;

  // Materials
  private skinMaterial: THREE.MeshStandardMaterial;
  private hairMaterial: THREE.MeshStandardMaterial;
  private shirtMaterial: THREE.MeshStandardMaterial;
  private pantsMaterial: THREE.MeshStandardMaterial;
  private shoesMaterial: THREE.MeshStandardMaterial;
  private leatherArmorMaterial: THREE.MeshStandardMaterial;
  private goldenArmorMaterial: THREE.MeshStandardMaterial;
  private ironArmorMaterial: THREE.MeshStandardMaterial;
  private diamondArmorMaterial: THREE.MeshStandardMaterial;
  private netheriteArmorMaterial: THREE.MeshStandardMaterial;
  private extrudedItemMaterial: THREE.MeshStandardMaterial;
  private faceMaterial: THREE.MeshStandardMaterial | null = null;
  private faceTexture: THREE.CanvasTexture | null = null;
  private materialPatcher: ((mat: THREE.Material) => void) | null = null;

  // Animation state
  private walkTimer: number = 0;

  constructor(atlas: TextureAtlas) {
    this.atlas = atlas;
    this.group = new THREE.Group();
    this.group.name = 'Steve3DModel';

    // Base humanoid materials
    this.skinMaterial = new THREE.MeshStandardMaterial({ color: 0xc68966, roughness: 0.8 });
    this.hairMaterial = new THREE.MeshStandardMaterial({ color: 0x4a2a18, roughness: 0.9 });
    this.shirtMaterial = new THREE.MeshStandardMaterial({ color: 0x009ea0, roughness: 0.7 }); // Steve cyan t-shirt
    this.pantsMaterial = new THREE.MeshStandardMaterial({ color: 0x2b3f75, roughness: 0.7 }); // Blue jeans
    this.shoesMaterial = new THREE.MeshStandardMaterial({ color: 0x4f4f4f, roughness: 0.8 }); // Gray shoes

    // Authentic Armor materials for all 5 tiers
    this.leatherArmorMaterial = new THREE.MeshStandardMaterial({
      color: 0x9a5b38,
      roughness: 0.85,
      metalness: 0.05
    });
    this.goldenArmorMaterial = new THREE.MeshStandardMaterial({
      color: 0xf5cf36,
      roughness: 0.22,
      metalness: 0.85
    });
    this.ironArmorMaterial = new THREE.MeshStandardMaterial({
      color: 0xdcdde1,
      roughness: 0.25,
      metalness: 0.85
    });
    this.diamondArmorMaterial = new THREE.MeshStandardMaterial({
      color: 0x00d2d3,
      roughness: 0.15,
      metalness: 0.65,
      emissive: 0x004444,
      emissiveIntensity: 0.25
    });
    this.netheriteArmorMaterial = new THREE.MeshStandardMaterial({
      color: 0x473e44,
      roughness: 0.35,
      metalness: 0.75
    });

    this.extrudedItemMaterial = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.4,
      metalness: 0.15
    });

    // 1. Torso (8x12x4 px -> 0.5 x 0.75 x 0.25)
    this.torsoGroup = new THREE.Group();
    this.torsoGroup.position.set(0, 0.75, 0); // Center of torso
    const torsoGeo = new THREE.BoxGeometry(0.5, 0.75, 0.25);
    this.torsoMesh = new THREE.Mesh(torsoGeo, this.shirtMaterial);
    this.torsoMesh.position.set(0, 0.375, 0);
    this.torsoGroup.add(this.torsoMesh);
    this.group.add(this.torsoGroup);

    // Armor Chestplate
    const chestGeo = new THREE.BoxGeometry(0.54, 0.79, 0.29);
    this.chestplateMesh = new THREE.Mesh(chestGeo, this.ironArmorMaterial);
    this.chestplateMesh.position.set(0, 0.375, 0);
    this.chestplateMesh.visible = false;
    this.torsoGroup.add(this.chestplateMesh);

    // 2. Head (8x8x8 px -> 0.5 x 0.5 x 0.5) with pivot at neck (y = 0.75 from torso base)
    this.headGroup = new THREE.Group();
    this.headGroup.position.set(0, 0.75, 0); // At top of torso
    const headGeo = new THREE.BoxGeometry(0.5, 0.5, 0.5);

    // Multi-material face: front face has Steve eyes, nose, mouth
    const headMaterials = this.createHeadMaterials();
    this.headMesh = new THREE.Mesh(headGeo, headMaterials);
    this.headMesh.position.set(0, 0.25, 0);
    this.headGroup.add(this.headMesh);
    this.torsoGroup.add(this.headGroup);

    // Armor Helmet
    const helmetGeo = new THREE.BoxGeometry(0.56, 0.56, 0.56);
    this.helmetMesh = new THREE.Mesh(helmetGeo, this.ironArmorMaterial);
    this.helmetMesh.position.set(0, 0.27, 0);
    this.helmetMesh.visible = false;
    this.headGroup.add(this.helmetMesh);

    // 3. Right Arm (4x12x4 px -> 0.25 x 0.75 x 0.25) pivot at shoulder
    this.rightArmGroup = new THREE.Group();
    this.rightArmGroup.position.set(0.375, 0.75, 0);
    const armGeo = new THREE.BoxGeometry(0.25, 0.75, 0.25);
    this.rightArmMesh = new THREE.Mesh(armGeo, this.skinMaterial);
    this.rightArmMesh.position.set(0, -0.375, 0);
    this.rightArmGroup.add(this.rightArmMesh);

    // Right sleeve
    const sleeveGeo = new THREE.BoxGeometry(0.27, 0.28, 0.27);
    const rightSleeve = new THREE.Mesh(sleeveGeo, this.shirtMaterial);
    rightSleeve.position.set(0, -0.14, 0);
    this.rightArmGroup.add(rightSleeve);

    // Right Armor Pauldron
    const pauldronGeo = new THREE.BoxGeometry(0.29, 0.32, 0.29);
    this.rightPauldronMesh = new THREE.Mesh(pauldronGeo, this.ironArmorMaterial);
    this.rightPauldronMesh.position.set(0, -0.14, 0);
    this.rightPauldronMesh.visible = false;
    this.rightArmGroup.add(this.rightPauldronMesh);

    // Hand item attachment point at lower hand
    this.handAttachment = new THREE.Group();
    this.handAttachment.position.set(0, -0.65, -0.05);
    this.rightArmGroup.add(this.handAttachment);

    this.torsoGroup.add(this.rightArmGroup);

    // 4. Left Arm
    this.leftArmGroup = new THREE.Group();
    this.leftArmGroup.position.set(-0.375, 0.75, 0);
    this.leftArmMesh = new THREE.Mesh(armGeo, this.skinMaterial);
    this.leftArmMesh.position.set(0, -0.375, 0);
    this.leftArmGroup.add(this.leftArmMesh);

    // Left sleeve
    const leftSleeve = new THREE.Mesh(sleeveGeo, this.shirtMaterial);
    leftSleeve.position.set(0, -0.14, 0);
    this.leftArmGroup.add(leftSleeve);

    // Left Armor Pauldron
    this.leftPauldronMesh = new THREE.Mesh(pauldronGeo, this.ironArmorMaterial);
    this.leftPauldronMesh.position.set(0, -0.14, 0);
    this.leftPauldronMesh.visible = false;
    this.leftArmGroup.add(this.leftPauldronMesh);

    this.torsoGroup.add(this.leftArmGroup);

    // 5. Right Leg (4x12x4 px -> 0.25 x 0.75 x 0.25) pivot at hip
    this.rightLegGroup = new THREE.Group();
    this.rightLegGroup.position.set(0.125, 0.75, 0);
    const legGeo = new THREE.BoxGeometry(0.25, 0.75, 0.25);
    this.rightLegMesh = new THREE.Mesh(legGeo, this.pantsMaterial);
    this.rightLegMesh.position.set(0, -0.375, 0);
    this.rightLegGroup.add(this.rightLegMesh);

    // Right Shoe
    const shoeGeo = new THREE.BoxGeometry(0.26, 0.2, 0.26);
    const rightShoe = new THREE.Mesh(shoeGeo, this.shoesMaterial);
    rightShoe.position.set(0, -0.65, 0);
    this.rightLegGroup.add(rightShoe);

    // Right Legging armor
    const leggingGeo = new THREE.BoxGeometry(0.28, 0.5, 0.28);
    this.rightLeggingMesh = new THREE.Mesh(leggingGeo, this.ironArmorMaterial);
    this.rightLeggingMesh.position.set(0, -0.25, 0);
    this.rightLeggingMesh.visible = false;
    this.rightLegGroup.add(this.rightLeggingMesh);

    // Right Boot armor
    const bootGeo = new THREE.BoxGeometry(0.29, 0.26, 0.29);
    this.rightBootMesh = new THREE.Mesh(bootGeo, this.ironArmorMaterial);
    this.rightBootMesh.position.set(0, -0.62, 0);
    this.rightBootMesh.visible = false;
    this.rightLegGroup.add(this.rightBootMesh);

    this.group.add(this.rightLegGroup);

    // 6. Left Leg
    this.leftLegGroup = new THREE.Group();
    this.leftLegGroup.position.set(-0.125, 0.75, 0);
    this.leftLegMesh = new THREE.Mesh(legGeo, this.pantsMaterial);
    this.leftLegMesh.position.set(0, -0.375, 0);
    this.leftLegGroup.add(this.leftLegMesh);

    // Left Shoe
    const leftShoe = new THREE.Mesh(shoeGeo, this.shoesMaterial);
    leftShoe.position.set(0, -0.65, 0);
    this.leftLegGroup.add(leftShoe);

    // Left Legging armor
    this.leftLeggingMesh = new THREE.Mesh(leggingGeo, this.ironArmorMaterial);
    this.leftLeggingMesh.position.set(0, -0.25, 0);
    this.leftLeggingMesh.visible = false;
    this.leftLegGroup.add(this.leftLeggingMesh);

    // Left Boot armor
    this.leftBootMesh = new THREE.Mesh(bootGeo, this.ironArmorMaterial);
    this.leftBootMesh.position.set(0, -0.62, 0);
    this.leftBootMesh.visible = false;
    this.leftLegGroup.add(this.leftBootMesh);

    this.group.add(this.leftLegGroup);

    this.group.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        child.castShadow = true;
        child.receiveShadow = true;
      }
    });
  }

  // Create pixel-art canvas materials for Steve's face and hair
  private createHeadMaterials(): THREE.Material[] {
    const canvas = document.createElement('canvas');
    canvas.width = 16;
    canvas.height = 16;
    const ctx = canvas.getContext('2d')!;
    ctx.imageSmoothingEnabled = false;

    // Skin base
    ctx.fillStyle = '#c68966';
    ctx.fillRect(0, 0, 16, 16);

    // Hair top & bangs
    ctx.fillStyle = '#4a2a18';
    ctx.fillRect(0, 0, 16, 5);
    ctx.fillRect(0, 5, 3, 3);
    ctx.fillRect(13, 5, 3, 3);

    // Eyes: white sclera + cyan blue pupils
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(3, 7, 3, 2);
    ctx.fillRect(10, 7, 3, 2);

    ctx.fillStyle = '#3c63ac'; // Steve blue eyes
    ctx.fillRect(4, 7, 2, 2);
    ctx.fillRect(10, 7, 2, 2);

    // Nose
    ctx.fillStyle = '#a66a49';
    ctx.fillRect(7, 9, 2, 2);

    // Mouth
    ctx.fillStyle = '#6b3c22';
    ctx.fillRect(5, 12, 6, 2);

    const faceTexture = new THREE.CanvasTexture(canvas);
    faceTexture.magFilter = THREE.NearestFilter;
    faceTexture.minFilter = THREE.NearestFilter;
    this.faceTexture = faceTexture;

    const faceMat = new THREE.MeshStandardMaterial({ map: faceTexture, roughness: 0.8 });
    this.faceMaterial = faceMat;
    this.materialPatcher?.(faceMat);
    const hairMat = this.hairMaterial;
    const skinMat = this.skinMaterial;

    // Box faces: [PX, NX, PY, NY, PZ, NZ] -> [Right, Left, Top, Bottom, Back, Front]
    return [skinMat, skinMat, hairMat, skinMat, hairMat, faceMat];
  }

  // Update animations, limb swings, head pitch/yaw, and postures
  public update(
    dt: number,
    pitch: number,
    yaw: number,
    isMoving: boolean,
    isSprinting: boolean,
    isSneaking: boolean,
    isSwinging: boolean,
    swingProgress: number,
    isChargingBow: boolean,
    bowCharge: number
  ) {
    // 1. Head tracks pitch and yaw relative to torso body orientation
    this.headGroup.rotation.x = pitch;
    // Steve turns his head to look in camera/look direction up to ~65 degrees
    let headYawOffset = yaw;
    while (headYawOffset < -Math.PI) headYawOffset += Math.PI * 2;
    while (headYawOffset > Math.PI) headYawOffset -= Math.PI * 2;
    this.headGroup.rotation.y = THREE.MathUtils.clamp(headYawOffset, -1.15, 1.15);

    // 2. Walk cycle
    const walkSpeed = isSprinting ? 14 : (isSneaking ? 5 : 9);
    if (isMoving) {
      this.walkTimer += dt * walkSpeed;
    } else {
      // Return smoothly to idle
      this.walkTimer = THREE.MathUtils.lerp(this.walkTimer, 0, 8 * dt);
    }

    const walkAmp = isMoving ? (isSprinting ? 0.85 : 0.6) : 0;
    const legSwing = Math.sin(this.walkTimer) * walkAmp;

    // Legs alternate swing
    this.leftLegGroup.rotation.x = -legSwing;
    this.rightLegGroup.rotation.x = legSwing;

    // Arms alternate swing in opposition to legs
    this.leftArmGroup.rotation.x = legSwing;
    this.rightArmGroup.rotation.x = -legSwing;
    this.leftArmGroup.rotation.z = -0.05;
    this.rightArmGroup.rotation.z = 0.05;
    this.rightArmGroup.rotation.y = 0;
    this.leftArmGroup.rotation.y = 0;

    // 3. Sneaking posture
    if (isSneaking) {
      this.torsoGroup.position.y = 0.62; // Lower body
      this.torsoGroup.rotation.x = 0.35; // Tilt forward
      this.headGroup.rotation.x = pitch - 0.35; // Compensate head look
      this.rightLegGroup.position.y = 0.62;
      this.leftLegGroup.position.y = 0.62;
    } else {
      this.torsoGroup.position.y = 0.75;
      this.torsoGroup.rotation.x = 0;
      this.rightLegGroup.position.y = 0.75;
      this.leftLegGroup.position.y = 0.75;
    }

    // 4. Bow charging posture
    if (isChargingBow) {
      // Left arm points forward aiming
      this.leftArmGroup.rotation.x = -1.4 + pitch * 0.7;
      this.leftArmGroup.rotation.y = 0.25;
      this.leftArmGroup.rotation.z = 0.1;

      // Right arm draws bowstring back to chest
      const drawBack = Math.min(1.0, bowCharge);
      this.rightArmGroup.rotation.x = -1.25 + pitch * 0.7;
      this.rightArmGroup.rotation.y = -0.45 * drawBack;
      this.rightArmGroup.rotation.z = -0.15;
    }
    // 5. Mining/Attacking swing animation
    else if (isSwinging) {
      const swingAngle = Math.sin(swingProgress * Math.PI);
      this.rightArmGroup.rotation.x = -swingAngle * 1.6 - 0.15;
      this.rightArmGroup.rotation.y = -swingAngle * 0.4;
      this.rightArmGroup.rotation.z = swingAngle * 0.25;
    }
  }

  private getArmorMaterialForItem(itemId: number): THREE.MeshStandardMaterial {
    if (itemId >= ItemId.LEATHER_HELMET && itemId <= ItemId.LEATHER_BOOTS) return this.leatherArmorMaterial;
    if (itemId >= ItemId.GOLDEN_HELMET && itemId <= ItemId.GOLDEN_BOOTS) return this.goldenArmorMaterial;
    if (itemId >= ItemId.DIAMOND_HELMET && itemId <= ItemId.DIAMOND_BOOTS) return this.diamondArmorMaterial;
    if (itemId >= ItemId.NETHERITE_HELMET && itemId <= ItemId.NETHERITE_BOOTS) return this.netheriteArmorMaterial;
    return this.ironArmorMaterial;
  }

  // Update equipped armor pieces
  public updateArmor(inventory?: Inventory) {
    if (!inventory) {
      this.setArmorVisible(false, false, false, false);
      return;
    }

    const helmet = inventory.getArmorSlot(0);
    const chestplate = inventory.getArmorSlot(1);
    const leggings = inventory.getArmorSlot(2);
    const boots = inventory.getArmorSlot(3);

    // Helmet
    if (helmet) {
      this.helmetMesh.visible = true;
      this.helmetMesh.material = this.getArmorMaterialForItem(helmet.id);
    } else {
      this.helmetMesh.visible = false;
    }

    // Chestplate & Pauldrons
    if (chestplate) {
      const mat = this.getArmorMaterialForItem(chestplate.id);
      this.chestplateMesh.visible = true;
      this.chestplateMesh.material = mat;
      this.leftPauldronMesh.visible = true;
      this.leftPauldronMesh.material = mat;
      this.rightPauldronMesh.visible = true;
      this.rightPauldronMesh.material = mat;
    } else {
      this.chestplateMesh.visible = false;
      this.leftPauldronMesh.visible = false;
      this.rightPauldronMesh.visible = false;
    }

    // Leggings
    if (leggings) {
      const mat = this.getArmorMaterialForItem(leggings.id);
      this.leftLeggingMesh.visible = true;
      this.leftLeggingMesh.material = mat;
      this.rightLeggingMesh.visible = true;
      this.rightLeggingMesh.material = mat;
    } else {
      this.leftLeggingMesh.visible = false;
      this.rightLeggingMesh.visible = false;
    }

    // Boots
    if (boots) {
      const mat = this.getArmorMaterialForItem(boots.id);
      this.leftBootMesh.visible = true;
      this.leftBootMesh.material = mat;
      this.rightBootMesh.visible = true;
      this.rightBootMesh.material = mat;
    } else {
      this.leftBootMesh.visible = false;
      this.rightBootMesh.visible = false;
    }
  }

  private setArmorVisible(h: boolean, c: boolean, l: boolean, b: boolean) {
    this.helmetMesh.visible = h;
    this.chestplateMesh.visible = c;
    this.leftPauldronMesh.visible = c;
    this.rightPauldronMesh.visible = c;
    this.leftLeggingMesh.visible = l;
    this.rightLeggingMesh.visible = l;
    this.leftBootMesh.visible = b;
    this.rightBootMesh.visible = b;
  }

  private disposeHeldItemMesh() {
    if (!this.heldItemMesh) return;
    this.handAttachment.remove(this.heldItemMesh);
    this.heldItemMesh.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        const mesh = child as THREE.Mesh;
        mesh.geometry?.dispose();
        if (Array.isArray(mesh.material)) {
          for (const m of mesh.material) {
            if (m !== this.extrudedItemMaterial) m.dispose();
          }
        } else if (mesh.material && mesh.material !== this.extrudedItemMaterial) {
          mesh.material.dispose();
        }
      }
    });
    this.heldItemMesh = null;
  }

  // Update held item in hand (extruded 3D sprites for items/tools/weapons, textured voxel cube for blocks)
  public updateHeldItem(heldItemId: number) {
    if (this.currentHeldId === heldItemId && (this.heldItemMesh || heldItemId === 0)) return;
    this.currentHeldId = heldItemId;

    this.disposeHeldItemMesh();

    if (heldItemId === 0 || heldItemId === Block.AIR) return;

    const extrudedGeo = this.atlas.buildExtrudedItemGeometry(heldItemId);
    if (extrudedGeo) {
      const mesh = new THREE.Mesh(extrudedGeo, this.extrudedItemMaterial);
      mesh.castShadow = true;
      mesh.scale.setScalar(0.55);
      if (heldItemId === ItemId.BOW) {
        mesh.position.set(0, -0.05, -0.18);
        mesh.rotation.set(Math.PI / 5, Math.PI / 2, 0);
      } else if (ITEM_DEFS[heldItemId]?.toolType) {
        mesh.position.set(0, -0.08, -0.22);
        mesh.rotation.set(Math.PI / 4, Math.PI / 2, -Math.PI / 8);
      } else {
        mesh.position.set(0, -0.06, -0.15);
        mesh.rotation.set(0.2, Math.PI / 2, 0);
      }
      this.handAttachment.add(mesh);
      this.heldItemMesh = mesh;
      return;
    }

    if (BLOCK_DEFS[heldItemId]) {
      // Mini voxel block mapped per-face to crisp atlas tile UVs
      const blockDef = BLOCK_DEFS[heldItemId];
      const blockGeo = new THREE.BoxGeometry(0.22, 0.22, 0.22);
      const uvAttr = blockGeo.getAttribute('uv');
      if (uvAttr && blockDef.textures) {
        const pad = 0.25 / 512;
        for (let f = 0; f < 6; f++) {
          const tileIdx = blockDef.textures[f] ?? blockDef.textures[0] ?? 0;
          const [uMinRaw, vMinRaw, uMaxRaw, vMaxRaw] = getAtlasUV(tileIdx);
          const uMin = uMinRaw + pad;
          const vMin = vMinRaw + pad;
          const uMax = uMaxRaw - pad;
          const vMax = vMaxRaw - pad;
          const base = f * 4;
          for (let c = 0; c < 4; c++) {
            const u = uvAttr.getX(base + c);
            const v = uvAttr.getY(base + c);
            uvAttr.setXY(base + c, uMin + u * (uMax - uMin), vMin + v * (vMax - vMin));
          }
        }
        uvAttr.needsUpdate = true;
      }
      const blockMat = new THREE.MeshStandardMaterial({ map: this.atlas.texture, roughness: 0.85 });
      this.materialPatcher?.(blockMat);
      const blockMesh = new THREE.Mesh(blockGeo, blockMat);
      blockMesh.castShadow = true;
      blockMesh.position.set(0, -0.1, -0.15);
      blockMesh.rotation.set(0.3, 0.5, 0);
      this.handAttachment.add(blockMesh);
      this.heldItemMesh = blockMesh;
    }
  }

  public setShirtColor(color: THREE.ColorRepresentation) {
    this.shirtMaterial.color.set(color);
  }

  public setHurtFlash(active: boolean) {
    const tint = active ? 0xaa1111 : 0x000000;
    const inten = active ? 0.55 : 0.0;
    this.skinMaterial.emissive.setHex(tint);
    this.skinMaterial.emissiveIntensity = inten;
    this.shirtMaterial.emissive.setHex(tint);
    this.shirtMaterial.emissiveIntensity = inten;
  }

  public updateArmorIds(helmetId: number, chestplateId: number, leggingsId: number, bootsId: number) {
    const ids = [helmetId, chestplateId, leggingsId, bootsId];
    this.updateArmor({
      getArmorSlot: (slot: number) => {
        const id = ids[slot] ?? -1;
        return id > 0 ? { id, count: 1 } : null;
      }
    } as unknown as Inventory);
  }

  public patchMaterials(patcher: (mat: THREE.Material) => void) {
    this.materialPatcher = patcher;
    const mats: THREE.Material[] = [
      this.skinMaterial,
      this.hairMaterial,
      this.shirtMaterial,
      this.pantsMaterial,
      this.shoesMaterial,
      this.leatherArmorMaterial,
      this.goldenArmorMaterial,
      this.ironArmorMaterial,
      this.diamondArmorMaterial,
      this.netheriteArmorMaterial,
      this.extrudedItemMaterial
    ];
    if (this.faceMaterial) mats.push(this.faceMaterial);
    for (const mat of mats) {
      patcher(mat);
    }
    if (this.heldItemMesh) {
      this.heldItemMesh.traverse((child) => {
        if ((child as THREE.Mesh).isMesh) {
          const mesh = child as THREE.Mesh;
          if (Array.isArray(mesh.material)) {
            mesh.material.forEach((m) => patcher(m));
          } else if (mesh.material) {
            patcher(mesh.material);
          }
        }
      });
    }
  }

  public dispose() {
    this.disposeHeldItemMesh();
    const sharedMats = new Set<THREE.Material>([
      this.skinMaterial,
      this.hairMaterial,
      this.shirtMaterial,
      this.pantsMaterial,
      this.shoesMaterial,
      this.leatherArmorMaterial,
      this.goldenArmorMaterial,
      this.ironArmorMaterial,
      this.diamondArmorMaterial,
      this.netheriteArmorMaterial,
      this.extrudedItemMaterial
    ]);
    if (this.faceMaterial) sharedMats.add(this.faceMaterial);

    const disposedGeos = new Set<THREE.BufferGeometry>();
    this.group.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        const mesh = child as THREE.Mesh;
        if (mesh.geometry && !disposedGeos.has(mesh.geometry)) {
          disposedGeos.add(mesh.geometry);
          mesh.geometry.dispose();
        }
      }
    });

    for (const mat of sharedMats) {
      mat.dispose();
    }
    this.faceTexture?.dispose();
  }
}
