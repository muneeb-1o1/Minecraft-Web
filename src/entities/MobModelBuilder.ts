import * as THREE from 'three';
import { MobType } from './MobLoot';
import {
  MobResourceCache,
  MobSpeciesAssets,
  MobTextures,
  createMobTexture,
} from './MobTextures';

export interface MobModelHost {
  id: number;
  type: MobType;
  group: THREE.Group;
  headGroup: THREE.Group;
  bodyMesh: THREE.Mesh;
  legMeshes: THREE.Mesh[];
  armMeshes: THREE.Mesh[];
  tentacleMeshes: THREE.Mesh[];
  blazeRods: THREE.Mesh[];
  wingMeshes: THREE.Mesh[];
  tailMeshes: THREE.Mesh[];
  ghastBodyMesh?: THREE.Mesh;
  ghastCalmMat?: THREE.MeshLambertMaterial;
  ghastChargeMat?: THREE.MeshLambertMaterial;
  swordMesh?: THREE.Group;
  fishTailMesh?: THREE.Mesh;
  fishFinMeshL?: THREE.Mesh;
  fishFinMeshR?: THREE.Mesh;
  fishVariant: 'cod' | 'salmon';
  isTamed: boolean;
  sheepCoatVariant: 'white' | 'light_grey' | 'brown' | 'pink';
  wolfCollarMesh?: THREE.Mesh;
  registerPartMesh(
    mesh: THREE.Mesh,
    idleMaterial: THREE.MeshLambertMaterial,
    castShadow: boolean
  ): THREE.Mesh;
  addMaterial(mat: THREE.MeshLambertMaterial): THREE.MeshLambertMaterial;
}

export function getSheepFleeceMaterial(
  host: MobModelHost,
  assets: MobSpeciesAssets
): THREE.MeshLambertMaterial {
  if (host.sheepCoatVariant === 'pink' && assets.materials.fleecePink) return assets.materials.fleecePink;
  if (host.sheepCoatVariant === 'brown' && assets.materials.fleeceBrown) return assets.materials.fleeceBrown;
  if (host.sheepCoatVariant === 'light_grey' && assets.materials.fleeceLightGrey) {
    return assets.materials.fleeceLightGrey;
  }
  return assets.materials.fleece;
}

function buildCow(host: MobModelHost) {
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
        udder: new THREE.MeshLambertMaterial({ color: 0xdda096 }),
      },
      geometries: {
        body: new THREE.BoxGeometry(0.85, 0.8, 1.2),
        udder: new THREE.BoxGeometry(0.3, 0.15, 0.35),
        head: new THREE.BoxGeometry(0.55, 0.55, 0.55),
        horn: new THREE.BoxGeometry(0.1, 0.2, 0.1),
        leg: new THREE.BoxGeometry(0.25, 0.65, 0.25),
      },
    };
  });

  host.bodyMesh = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.body, assets.materials.body),
    assets.materials.body,
    true
  );
  host.bodyMesh.position.set(0, 0.85, 0);
  host.group.add(host.bodyMesh);

  const udder = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.udder, assets.materials.udder),
    assets.materials.udder,
    false
  );
  udder.position.set(0, -0.4, 0.2);
  host.bodyMesh.add(udder);

  const head = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.head, assets.materials.head),
    assets.materials.head,
    true
  );
  head.position.set(0, 0, 0);
  host.headGroup.position.set(0, 1.25, -0.65);
  host.headGroup.add(head);

  const hornL = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.horn, assets.materials.horn),
    assets.materials.horn,
    false
  );
  hornL.position.set(-0.3, 0.3, 0);
  const hornR = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.horn, assets.materials.horn),
    assets.materials.horn,
    false
  );
  hornR.position.set(0.3, 0.3, 0);
  host.headGroup.add(hornL, hornR);

  const legPositions = [
    [-0.28, 0.32, -0.38],
    [0.28, 0.32, -0.38],
    [-0.28, 0.32, 0.38],
    [0.28, 0.32, 0.38],
  ];
  for (const pos of legPositions) {
    const leg = host.registerPartMesh(
      new THREE.Mesh(assets.geometries.leg, assets.materials.leg),
      assets.materials.leg,
      false
    );
    leg.position.set(pos[0], pos[1], pos[2]);
    host.group.add(leg);
    host.legMeshes.push(leg);
  }
}

function buildPig(host: MobModelHost) {
  const assets = MobResourceCache.getOrCreate(MobType.PIG, () => {
    const headTex = MobTextures.pigHead();
    const bodyTex = MobTextures.pigBody();
    return {
      textures: { head: headTex, body: bodyTex },
      materials: {
        head: new THREE.MeshLambertMaterial({ map: headTex }),
        body: new THREE.MeshLambertMaterial({ map: bodyTex }),
        leg: new THREE.MeshLambertMaterial({ color: 0xe8978b }),
        snout: new THREE.MeshLambertMaterial({ color: 0xd97567 }),
      },
      geometries: {
        body: new THREE.BoxGeometry(0.8, 0.7, 1.05),
        head: new THREE.BoxGeometry(0.5, 0.5, 0.5),
        snout: new THREE.BoxGeometry(0.26, 0.16, 0.12),
        leg: new THREE.BoxGeometry(0.22, 0.45, 0.22),
      },
    };
  });

  host.bodyMesh = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.body, assets.materials.body),
    assets.materials.body,
    true
  );
  host.bodyMesh.position.set(0, 0.65, 0);
  host.group.add(host.bodyMesh);

  const head = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.head, assets.materials.head),
    assets.materials.head,
    true
  );
  host.headGroup.position.set(0, 0.85, -0.6);
  host.headGroup.add(head);

  const snout = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.snout, assets.materials.snout),
    assets.materials.snout,
    false
  );
  snout.position.set(0, -0.1, -0.3);
  host.headGroup.add(snout);

  const legPositions = [
    [-0.25, 0.22, -0.35],
    [0.25, 0.22, -0.35],
    [-0.25, 0.22, 0.35],
    [0.25, 0.22, 0.35],
  ];
  for (const pos of legPositions) {
    const leg = host.registerPartMesh(
      new THREE.Mesh(assets.geometries.leg, assets.materials.leg),
      assets.materials.leg,
      false
    );
    leg.position.set(pos[0], pos[1], pos[2]);
    host.group.add(leg);
    host.legMeshes.push(leg);
  }
}

function buildSheep(host: MobModelHost) {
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
        leg: new THREE.MeshLambertMaterial({ color: 0xcdb195 }),
      },
      geometries: {
        body: new THREE.BoxGeometry(0.9, 0.85, 1.2),
        shearedBody: new THREE.BoxGeometry(0.72, 0.68, 1.08),
        head: new THREE.BoxGeometry(0.48, 0.48, 0.5),
        leg: new THREE.BoxGeometry(0.22, 0.65, 0.22),
      },
    };
  });

  const woolMat = getSheepFleeceMaterial(host, assets);
  host.bodyMesh = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.body, woolMat),
    woolMat,
    true
  );
  host.bodyMesh.position.set(0, 0.85, 0);
  host.group.add(host.bodyMesh);

  const head = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.head, assets.materials.head),
    assets.materials.head,
    true
  );
  host.headGroup.position.set(0, 1.25, -0.65);
  host.headGroup.add(head);

  const legPositions = [
    [-0.28, 0.32, -0.38],
    [0.28, 0.32, -0.38],
    [-0.28, 0.32, 0.38],
    [0.28, 0.32, 0.38],
  ];
  for (const pos of legPositions) {
    const leg = host.registerPartMesh(
      new THREE.Mesh(assets.geometries.leg, assets.materials.leg),
      assets.materials.leg,
      false
    );
    leg.position.set(pos[0], pos[1], pos[2]);
    host.group.add(leg);
    host.legMeshes.push(leg);
  }
}

function buildChicken(host: MobModelHost) {
  const assets = MobResourceCache.getOrCreate(MobType.CHICKEN, () => {
    const headTex = MobTextures.chickenHead();
    return {
      textures: { head: headTex },
      materials: {
        head: new THREE.MeshLambertMaterial({ map: headTex }),
        body: new THREE.MeshLambertMaterial({ color: 0xffffff }),
        beak: new THREE.MeshLambertMaterial({ color: 0xdf9420 }),
        wattle: new THREE.MeshLambertMaterial({ color: 0xc42020 }),
        leg: new THREE.MeshLambertMaterial({ color: 0xdf9420 }),
      },
      geometries: {
        body: new THREE.BoxGeometry(0.4, 0.35, 0.45),
        wing: new THREE.BoxGeometry(0.06, 0.25, 0.35),
        head: new THREE.BoxGeometry(0.25, 0.35, 0.25),
        beak: new THREE.BoxGeometry(0.14, 0.09, 0.12),
        wattle: new THREE.BoxGeometry(0.08, 0.12, 0.08),
        leg: new THREE.BoxGeometry(0.08, 0.28, 0.08),
      },
    };
  });

  host.bodyMesh = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.body, assets.materials.body),
    assets.materials.body,
    true
  );
  host.bodyMesh.position.set(0, 0.4, 0);
  host.group.add(host.bodyMesh);

  const wingL = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.wing, assets.materials.body),
    assets.materials.body,
    false
  );
  wingL.position.set(-0.23, 0.4, 0);
  const wingR = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.wing, assets.materials.body),
    assets.materials.body,
    false
  );
  wingR.position.set(0.23, 0.4, 0);
  host.group.add(wingL, wingR);
  host.armMeshes.push(wingL, wingR);

  const head = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.head, assets.materials.head),
    assets.materials.head,
    true
  );
  host.headGroup.position.set(0, 0.65, -0.22);
  host.headGroup.add(head);

  const beak = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.beak, assets.materials.beak),
    assets.materials.beak,
    false
  );
  beak.position.set(0, -0.05, -0.18);
  const wattle = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.wattle, assets.materials.wattle),
    assets.materials.wattle,
    false
  );
  wattle.position.set(0, -0.14, -0.12);
  host.headGroup.add(beak, wattle);

  const legL = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.leg, assets.materials.leg),
    assets.materials.leg,
    false
  );
  legL.position.set(-0.1, 0.14, 0);
  const legR = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.leg, assets.materials.leg),
    assets.materials.leg,
    false
  );
  legR.position.set(0.1, 0.14, 0);
  host.group.add(legL, legR);
  host.legMeshes.push(legL, legR);
}

function buildVillager(host: MobModelHost) {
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
        leg: new THREE.MeshLambertMaterial({ color: 0x482d1b }),
      },
      geometries: {
        body: new THREE.BoxGeometry(0.55, 0.9, 0.38),
        arms: new THREE.BoxGeometry(0.68, 0.3, 0.3),
        hand: new THREE.BoxGeometry(0.2, 0.18, 0.1),
        head: new THREE.BoxGeometry(0.46, 0.58, 0.46),
        nose: new THREE.BoxGeometry(0.12, 0.22, 0.14),
        leg: new THREE.BoxGeometry(0.22, 0.65, 0.22),
      },
    };
  });

  host.bodyMesh = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.body, assets.materials.robe),
    assets.materials.robe,
    true
  );
  host.bodyMesh.position.set(0, 1.05, 0);
  host.group.add(host.bodyMesh);

  const armsMesh = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.arms, assets.materials.robe),
    assets.materials.robe,
    false
  );
  armsMesh.position.set(0, 1.0, -0.16);
  host.group.add(armsMesh);

  const handMesh = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.hand, assets.materials.skin),
    assets.materials.skin,
    false
  );
  handMesh.position.set(0, 0.95, -0.28);
  host.group.add(handMesh);

  const head = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.head, assets.materials.head),
    assets.materials.head,
    true
  );
  host.headGroup.position.set(0, 1.7, 0);
  host.headGroup.add(head);

  const nose = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.nose, assets.materials.nose),
    assets.materials.nose,
    false
  );
  nose.position.set(0, -0.1, -0.28);
  host.headGroup.add(nose);

  const legL = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.leg, assets.materials.leg),
    assets.materials.leg,
    false
  );
  legL.position.set(-0.14, 0.32, 0);
  const legR = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.leg, assets.materials.leg),
    assets.materials.leg,
    false
  );
  legR.position.set(0.14, 0.32, 0);
  host.group.add(legL, legR);
  host.legMeshes.push(legL, legR);
}

function buildZombie(host: MobModelHost) {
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
        skin: new THREE.MeshLambertMaterial({ color: 0x477c38 }),
      },
      geometries: {
        body: new THREE.BoxGeometry(0.55, 0.8, 0.35),
        head: new THREE.BoxGeometry(0.48, 0.48, 0.48),
        arm: new THREE.BoxGeometry(0.18, 0.65, 0.18),
        leg: new THREE.BoxGeometry(0.22, 0.68, 0.22),
      },
    };
  });

  host.bodyMesh = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.body, assets.materials.shirt),
    assets.materials.shirt,
    true
  );
  host.bodyMesh.position.set(0, 1.05, 0);
  host.group.add(host.bodyMesh);

  const head = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.head, assets.materials.head),
    assets.materials.head,
    true
  );
  host.headGroup.position.set(0, 1.68, 0);
  host.headGroup.add(head);

  const armL = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.arm, assets.materials.skin),
    assets.materials.skin,
    false
  );
  armL.position.set(-0.36, 1.25, -0.3);
  armL.rotation.x = -Math.PI / 2;
  const armR = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.arm, assets.materials.skin),
    assets.materials.skin,
    false
  );
  armR.position.set(0.36, 1.25, -0.3);
  armR.rotation.x = -Math.PI / 2;
  host.group.add(armL, armR);
  host.armMeshes.push(armL, armR);

  const legL = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.leg, assets.materials.pants),
    assets.materials.pants,
    false
  );
  legL.position.set(-0.14, 0.34, 0);
  const legR = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.leg, assets.materials.pants),
    assets.materials.pants,
    false
  );
  legR.position.set(0.14, 0.34, 0);
  host.group.add(legL, legR);
  host.legMeshes.push(legL, legR);
}

function buildCreeper(host: MobModelHost) {
  const assets = MobResourceCache.getOrCreate(MobType.CREEPER, () => {
    const headTex = MobTextures.creeperHead();
    const bodyTex = MobTextures.creeperBody();
    return {
      textures: { head: headTex, body: bodyTex },
      materials: {
        head: new THREE.MeshLambertMaterial({ map: headTex }),
        body: new THREE.MeshLambertMaterial({ map: bodyTex }),
        leg: new THREE.MeshLambertMaterial({ color: 0x479438 }),
      },
      geometries: {
        body: new THREE.BoxGeometry(0.5, 0.8, 0.32),
        head: new THREE.BoxGeometry(0.48, 0.48, 0.48),
        leg: new THREE.BoxGeometry(0.2, 0.4, 0.2),
      },
    };
  });

  host.bodyMesh = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.body, assets.materials.body),
    assets.materials.body,
    true
  );
  host.bodyMesh.position.set(0, 0.8, 0);
  host.group.add(host.bodyMesh);

  const head = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.head, assets.materials.head),
    assets.materials.head,
    true
  );
  host.headGroup.position.set(0, 1.44, 0);
  host.headGroup.add(head);

  const legPositions = [
    [-0.18, 0.2, -0.16],
    [0.18, 0.2, -0.16],
    [-0.18, 0.2, 0.16],
    [0.18, 0.2, 0.16],
  ];
  for (const pos of legPositions) {
    const leg = host.registerPartMesh(
      new THREE.Mesh(assets.geometries.leg, assets.materials.leg),
      assets.materials.leg,
      false
    );
    leg.position.set(pos[0], pos[1], pos[2]);
    host.group.add(leg);
    host.legMeshes.push(leg);
  }
}

function buildZombiePigman(host: MobModelHost) {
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
        handle: new THREE.MeshLambertMaterial({ color: 0x5a3b23 }),
      },
      geometries: {
        body: new THREE.BoxGeometry(0.5, 0.72, 0.3),
        head: new THREE.BoxGeometry(0.48, 0.48, 0.48),
        arm: new THREE.BoxGeometry(0.18, 0.65, 0.18),
        blade: new THREE.BoxGeometry(0.06, 0.55, 0.04),
        hilt: new THREE.BoxGeometry(0.16, 0.04, 0.06),
        handle: new THREE.BoxGeometry(0.04, 0.14, 0.04),
        leg: new THREE.BoxGeometry(0.22, 0.68, 0.22),
      },
    };
  });

  host.bodyMesh = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.body, assets.materials.body),
    assets.materials.body,
    true
  );
  host.bodyMesh.position.set(0, 1.04, 0);
  host.group.add(host.bodyMesh);

  const head = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.head, assets.materials.head),
    assets.materials.head,
    true
  );
  host.headGroup.position.set(0, 1.68, 0);
  host.headGroup.add(head);

  const armL = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.arm, assets.materials.limb),
    assets.materials.limb,
    false
  );
  armL.position.set(-0.36, 1.05, 0);
  host.group.add(armL);
  host.armMeshes.push(armL);

  const armRGroup = new THREE.Group();
  armRGroup.position.set(0.36, 1.35, 0);
  const armR = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.arm, assets.materials.limb),
    assets.materials.limb,
    false
  );
  armR.position.set(0, -0.3, 0);
  armRGroup.add(armR);

  const sword = new THREE.Group();
  const blade = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.blade, assets.materials.gold),
    assets.materials.gold,
    false
  );
  blade.position.set(0, 0.28, 0.15);
  const hilt = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.hilt, assets.materials.gold),
    assets.materials.gold,
    false
  );
  hilt.position.set(0, 0.02, 0.15);
  const handle = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.handle, assets.materials.handle),
    assets.materials.handle,
    false
  );
  handle.position.set(0, -0.06, 0.15);
  sword.add(blade, hilt, handle);
  sword.position.set(0, -0.55, 0);
  armRGroup.add(sword);
  host.swordMesh = sword;

  host.group.add(armRGroup);
  host.armMeshes.push(armR);

  const legL = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.leg, assets.materials.limb),
    assets.materials.limb,
    false
  );
  legL.position.set(-0.14, 0.34, 0);
  const legR = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.leg, assets.materials.limb),
    assets.materials.limb,
    false
  );
  legR.position.set(0.14, 0.34, 0);
  host.group.add(legL, legR);
  host.legMeshes.push(legL, legR);
}

function buildGhast(host: MobModelHost) {
  const assets = MobResourceCache.getOrCreate(MobType.GHAST, () => {
    const calmTex = MobTextures.ghastBody(false);
    const chargeTex = MobTextures.ghastBody(true);
    const tentacleTex = MobTextures.ghastTentacle();
    return {
      textures: { calm: calmTex, charge: chargeTex, tentacle: tentacleTex },
      materials: {
        calm: new THREE.MeshLambertMaterial({ map: calmTex }),
        charge: new THREE.MeshLambertMaterial({ map: chargeTex }),
        tentacle: new THREE.MeshLambertMaterial({ map: tentacleTex }),
      },
      geometries: {
        body: new THREE.BoxGeometry(2.4, 2.4, 2.4),
        tentacle: new THREE.BoxGeometry(0.22, 1.1, 0.22),
      },
    };
  });

  host.ghastCalmMat = assets.materials.calm;
  host.ghastChargeMat = assets.materials.charge;
  host.addMaterial(host.ghastChargeMat);

  host.ghastBodyMesh = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.body, host.ghastCalmMat),
    host.ghastCalmMat,
    true
  );
  host.ghastBodyMesh.position.set(0, 1.6, 0);
  host.group.add(host.ghastBodyMesh);
  host.bodyMesh = host.ghastBodyMesh;

  for (let row = -1; row <= 1; row++) {
    for (let col = -1; col <= 1; col++) {
      const tentacle = host.registerPartMesh(
        new THREE.Mesh(assets.geometries.tentacle, assets.materials.tentacle),
        assets.materials.tentacle,
        false
      );
      tentacle.position.set(col * 0.65, 0.4, row * 0.65);
      host.group.add(tentacle);
      host.tentacleMeshes.push(tentacle);
    }
  }
}

function buildBlaze(host: MobModelHost) {
  const assets = MobResourceCache.getOrCreate(MobType.BLAZE, () => {
    const coreTex = MobTextures.blazeCore();
    const rodTex = MobTextures.blazeRod();
    return {
      textures: { core: coreTex, rod: rodTex },
      materials: {
        core: new THREE.MeshLambertMaterial({ map: coreTex }),
        rod: new THREE.MeshLambertMaterial({ map: rodTex }),
      },
      geometries: {
        head: new THREE.BoxGeometry(0.46, 0.46, 0.46),
        rod: new THREE.BoxGeometry(0.12, 0.44, 0.12),
      },
    };
  });

  const head = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.head, assets.materials.core),
    assets.materials.core,
    true
  );
  host.bodyMesh = head;
  host.headGroup.position.set(0, 1.2, 0);
  host.headGroup.add(head);

  const light = new THREE.PointLight(0xff9900, 2.0, 8);
  light.layers.enable(1);
  host.headGroup.add(light);

  for (let i = 0; i < 12; i++) {
    const rod = host.registerPartMesh(
      new THREE.Mesh(assets.geometries.rod, assets.materials.rod),
      assets.materials.rod,
      false
    );
    host.group.add(rod);
    host.blazeRods.push(rod);
  }
}

function buildFish(host: MobModelHost, variant: 'cod' | 'salmon' = host.fishVariant) {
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
        fin: new THREE.MeshLambertMaterial({ color: finColor, side: THREE.DoubleSide }),
      },
      geometries: {
        body: isSalmon ? new THREE.BoxGeometry(0.22, 0.28, 0.62) : new THREE.BoxGeometry(0.2, 0.26, 0.52),
        tail: isSalmon ? new THREE.PlaneGeometry(0.26, 0.32) : new THREE.PlaneGeometry(0.24, 0.28),
        dorsal: new THREE.PlaneGeometry(0.28, 0.14),
        fin: new THREE.PlaneGeometry(0.12, 0.09),
      },
    };
  });

  const tailZ = variant === 'salmon' ? 0.38 : 0.32;

  host.bodyMesh = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.body, assets.materials.body),
    assets.materials.body,
    true
  );
  host.bodyMesh.position.set(0, 0.15, 0);
  host.group.add(host.bodyMesh);

  host.fishTailMesh = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.tail, assets.materials.tail),
    assets.materials.tail,
    false
  );
  host.fishTailMesh.position.set(0, 0, tailZ);
  host.bodyMesh.add(host.fishTailMesh);

  const dorsal = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.dorsal, assets.materials.fin),
    assets.materials.fin,
    false
  );
  dorsal.position.set(0, 0.18, 0.05);
  host.bodyMesh.add(dorsal);

  host.fishFinMeshL = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.fin, assets.materials.fin),
    assets.materials.fin,
    false
  );
  host.fishFinMeshL.position.set(-0.11, -0.04, -0.06);
  host.fishFinMeshL.rotation.y = -Math.PI / 4;
  host.bodyMesh.add(host.fishFinMeshL);

  host.fishFinMeshR = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.fin, assets.materials.fin),
    assets.materials.fin,
    false
  );
  host.fishFinMeshR.position.set(0.11, -0.04, -0.06);
  host.fishFinMeshR.rotation.y = Math.PI / 4;
  host.bodyMesh.add(host.fishFinMeshR);
}

function buildIronGolem(host: MobModelHost) {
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
        nose: new THREE.MeshLambertMaterial({ color: 0x8e887d }),
      },
      geometries: {
        body: new THREE.BoxGeometry(0.9, 0.9, 0.6),
        waist: new THREE.BoxGeometry(0.55, 0.35, 0.42),
        head: new THREE.BoxGeometry(0.5, 0.65, 0.5),
        nose: new THREE.BoxGeometry(0.12, 0.22, 0.14),
        arm: new THREE.BoxGeometry(0.24, 1.35, 0.24),
        leg: new THREE.BoxGeometry(0.28, 0.85, 0.28),
      },
    };
  });

  host.bodyMesh = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.body, assets.materials.body),
    assets.materials.body,
    true
  );
  host.bodyMesh.position.set(0, 1.7, 0);
  host.group.add(host.bodyMesh);

  const waist = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.waist, assets.materials.stone),
    assets.materials.stone,
    true
  );
  waist.position.set(0, 1.08, 0);
  host.group.add(waist);

  const head = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.head, assets.materials.head),
    assets.materials.head,
    true
  );
  host.headGroup.position.set(0, 2.38, 0);
  host.headGroup.add(head);

  const nose = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.nose, assets.materials.nose),
    assets.materials.nose,
    false
  );
  nose.position.set(0, -0.12, -0.3);
  host.headGroup.add(nose);

  const armL = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.arm, assets.materials.arm),
    assets.materials.arm,
    false
  );
  armL.position.set(-0.64, 1.48, 0);
  const armR = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.arm, assets.materials.arm),
    assets.materials.arm,
    false
  );
  armR.position.set(0.64, 1.48, 0);
  host.group.add(armL, armR);
  host.armMeshes.push(armL, armR);

  const legL = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.leg, assets.materials.leg),
    assets.materials.leg,
    false
  );
  legL.position.set(-0.22, 0.42, 0);
  const legR = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.leg, assets.materials.leg),
    assets.materials.leg,
    false
  );
  legR.position.set(0.22, 0.42, 0);
  host.group.add(legL, legR);
  host.legMeshes.push(legL, legR);
}

function buildSkeleton(host: MobModelHost) {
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
        bowString: new THREE.BoxGeometry(0.02, 0.5, 0.02),
      },
      materials: { body: boneMat, skull: skullMat, bow: bowMat },
      textures: { bone: boneTex, skull: skullTex },
    };
  });

  const body = host.registerPartMesh(new THREE.Mesh(assets.geometries.body, assets.materials.body), assets.materials.body, true);
  body.position.set(0, 1.08, 0);
  host.group.add(body);

  const head = host.registerPartMesh(new THREE.Mesh(assets.geometries.head, assets.materials.skull), assets.materials.skull, true);
  host.headGroup.position.set(0, 1.66, 0);
  host.headGroup.add(head);

  const armL = host.registerPartMesh(new THREE.Mesh(assets.geometries.arm, assets.materials.body), assets.materials.body, false);
  armL.position.set(-0.34, 1.12, -0.18);
  armL.rotation.x = -Math.PI * 0.42;
  const armR = host.registerPartMesh(new THREE.Mesh(assets.geometries.arm, assets.materials.body), assets.materials.body, false);
  armR.position.set(0.34, 1.12, -0.2);
  armR.rotation.x = -Math.PI * 0.46;

  const bowGroup = new THREE.Group();
  const staff = host.registerPartMesh(new THREE.Mesh(assets.geometries.bowStaff, assets.materials.bow), assets.materials.bow, false);
  staff.position.set(0, -0.28, -0.14);
  const stringMesh = host.registerPartMesh(new THREE.Mesh(assets.geometries.bowString, assets.materials.body), assets.materials.body, false);
  stringMesh.position.set(0, -0.28, -0.04);
  bowGroup.add(staff, stringMesh);
  armR.add(bowGroup);

  host.group.add(armL, armR);
  host.armMeshes.push(armL, armR);

  const legL = host.registerPartMesh(new THREE.Mesh(assets.geometries.leg, assets.materials.body), assets.materials.body, false);
  legL.position.set(-0.14, 0.36, 0);
  const legR = host.registerPartMesh(new THREE.Mesh(assets.geometries.leg, assets.materials.body), assets.materials.body, false);
  legR.position.set(0.14, 0.36, 0);
  host.group.add(legL, legR);
  host.legMeshes.push(legL, legR);
}

function buildSpider(host: MobModelHost) {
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
        leg: new THREE.BoxGeometry(0.68, 0.1, 0.1),
      },
      materials: { body: bodyMat, eye: eyeMat },
      textures: { chitin: chitinTex },
    };
  });

  const abdomen = host.registerPartMesh(new THREE.Mesh(assets.geometries.abdomen, assets.materials.body), assets.materials.body, true);
  abdomen.position.set(0, 0.36, 0.44);
  const thorax = host.registerPartMesh(new THREE.Mesh(assets.geometries.thorax, assets.materials.body), assets.materials.body, true);
  thorax.position.set(0, 0.32, -0.06);
  host.group.add(abdomen, thorax);

  const head = host.registerPartMesh(new THREE.Mesh(assets.geometries.head, assets.materials.body), assets.materials.body, true);
  host.headGroup.position.set(0, 0.36, -0.44);
  const eyeOffsets = [
    [-0.14, 0.04, -0.22],
    [0.14, 0.04, -0.22],
    [-0.06, 0.08, -0.22],
    [0.06, 0.08, -0.22],
  ];
  for (const [ex, ey, ez] of eyeOffsets) {
    const eMesh = host.registerPartMesh(new THREE.Mesh(assets.geometries.eye, assets.materials.eye), assets.materials.eye, false);
    eMesh.position.set(ex, ey, ez);
    host.headGroup.add(eMesh);
  }
  host.headGroup.add(head);

  for (let i = 0; i < 4; i++) {
    const zPos = 0.22 - i * 0.22;
    const yawSpread = 0.45 - i * 0.3;
    const legL = host.registerPartMesh(new THREE.Mesh(assets.geometries.leg, assets.materials.body), assets.materials.body, false);
    legL.position.set(-0.5, 0.24, zPos);
    legL.rotation.set(0, yawSpread, 0.36);

    const legR = host.registerPartMesh(new THREE.Mesh(assets.geometries.leg, assets.materials.body), assets.materials.body, false);
    legR.position.set(0.5, 0.24, zPos);
    legR.rotation.set(0, -yawSpread, -0.36);

    host.group.add(legL, legR);
    host.legMeshes.push(legL, legR);
  }
}

function buildEnderman(host: MobModelHost) {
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
        limb: new THREE.BoxGeometry(0.12, 1.48, 0.12),
      },
      materials: { body: bodyMat, eye: eyeMat },
      textures: { skin: skinTex },
    };
  });

  const body = host.registerPartMesh(new THREE.Mesh(assets.geometries.body, assets.materials.body), assets.materials.body, true);
  body.position.set(0, 1.82, 0);
  host.group.add(body);

  const head = host.registerPartMesh(new THREE.Mesh(assets.geometries.head, assets.materials.body), assets.materials.body, true);
  host.headGroup.position.set(0, 2.42, 0);
  const eyeL = host.registerPartMesh(new THREE.Mesh(assets.geometries.eye, assets.materials.eye), assets.materials.eye, false);
  eyeL.position.set(-0.12, 0.02, -0.23);
  const eyeR = host.registerPartMesh(new THREE.Mesh(assets.geometries.eye, assets.materials.eye), assets.materials.eye, false);
  eyeR.position.set(0.12, 0.02, -0.23);
  host.headGroup.add(head, eyeL, eyeR);

  const armL = host.registerPartMesh(new THREE.Mesh(assets.geometries.limb, assets.materials.body), assets.materials.body, false);
  armL.position.set(-0.34, 1.46, 0);
  const armR = host.registerPartMesh(new THREE.Mesh(assets.geometries.limb, assets.materials.body), assets.materials.body, false);
  armR.position.set(0.34, 1.46, 0);
  host.group.add(armL, armR);
  host.armMeshes.push(armL, armR);

  const legL = host.registerPartMesh(new THREE.Mesh(assets.geometries.limb, assets.materials.body), assets.materials.body, false);
  legL.position.set(-0.13, 0.74, 0);
  const legR = host.registerPartMesh(new THREE.Mesh(assets.geometries.limb, assets.materials.body), assets.materials.body, false);
  legR.position.set(0.13, 0.74, 0);
  host.group.add(legL, legR);
  host.legMeshes.push(legL, legR);
}

function buildEnderDragon(host: MobModelHost) {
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
        wingMembrane: new THREE.BoxGeometry(3.6, 0.05, 1.8),
      },
      materials: { dragon: dragonMat, horn: hornMat, eye: eyeMat, membrane: membraneMat },
      textures: { scale: scaleTex, membrane: membraneTex },
    };
  });

  const torso = host.registerPartMesh(new THREE.Mesh(assets.geometries.torso, assets.materials.dragon), assets.materials.dragon, true);
  torso.position.set(0, 1.1, 0);
  host.group.add(torso);

  const neck = host.registerPartMesh(new THREE.Mesh(assets.geometries.neck, assets.materials.dragon), assets.materials.dragon, false);
  neck.position.set(0, 1.25, -2.0);
  host.group.add(neck);

  host.headGroup.position.set(0, 1.35, -3.0);
  const head = host.registerPartMesh(new THREE.Mesh(assets.geometries.head, assets.materials.dragon), assets.materials.dragon, true);
  const snout = host.registerPartMesh(new THREE.Mesh(assets.geometries.snout, assets.materials.dragon), assets.materials.dragon, false);
  snout.position.set(0, -0.1, -0.82);
  const eyeL = host.registerPartMesh(new THREE.Mesh(assets.geometries.eye, assets.materials.eye), assets.materials.eye, false);
  eyeL.position.set(-0.34, 0.16, -0.58);
  const eyeR = host.registerPartMesh(new THREE.Mesh(assets.geometries.eye, assets.materials.eye), assets.materials.eye, false);
  eyeR.position.set(0.34, 0.16, -0.58);
  const hornL = host.registerPartMesh(new THREE.Mesh(assets.geometries.horn, assets.materials.horn), assets.materials.horn, false);
  hornL.position.set(-0.3, 0.48, 0.2);
  const hornR = host.registerPartMesh(new THREE.Mesh(assets.geometries.horn, assets.materials.horn), assets.materials.horn, false);
  hornR.position.set(0.3, 0.48, 0.2);
  host.headGroup.add(head, snout, eyeL, eyeR, hornL, hornR);

  for (let t = 0; t < 4; t++) {
    const seg = host.registerPartMesh(new THREE.Mesh(assets.geometries.tailSeg, assets.materials.dragon), assets.materials.dragon, false);
    seg.position.set(0, 1.05, 1.8 + t * 0.9);
    host.group.add(seg);
    host.tailMeshes.push(seg);
  }

  const wingL = host.registerPartMesh(new THREE.Mesh(assets.geometries.wingBone, assets.materials.dragon), assets.materials.dragon, true);
  wingL.position.set(-2.4, 1.55, -0.35);
  const memL = host.registerPartMesh(new THREE.Mesh(assets.geometries.wingMembrane, assets.materials.membrane), assets.materials.membrane, false);
  memL.position.set(0, -0.02, 0.95);
  wingL.add(memL);

  const wingR = host.registerPartMesh(new THREE.Mesh(assets.geometries.wingBone, assets.materials.dragon), assets.materials.dragon, true);
  wingR.position.set(2.4, 1.55, -0.35);
  const memR = host.registerPartMesh(new THREE.Mesh(assets.geometries.wingMembrane, assets.materials.membrane), assets.materials.membrane, false);
  memR.position.set(0, -0.02, 0.95);
  wingR.add(memR);

  host.group.add(wingL, wingR);
  host.wingMeshes.push(wingL, wingR);
}

function buildWolf(host: MobModelHost) {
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
        collar: new THREE.MeshLambertMaterial({ color: 0xd63232 }),
      },
      geometries: {
        body: new THREE.BoxGeometry(0.46, 0.44, 0.72),
        ruff: new THREE.BoxGeometry(0.52, 0.48, 0.34),
        collar: new THREE.BoxGeometry(0.50, 0.46, 0.08),
        head: new THREE.BoxGeometry(0.42, 0.40, 0.42),
        snout: new THREE.BoxGeometry(0.22, 0.16, 0.18),
        ear: new THREE.BoxGeometry(0.11, 0.14, 0.08),
        tail: new THREE.BoxGeometry(0.14, 0.14, 0.48),
        leg: new THREE.BoxGeometry(0.14, 0.46, 0.14),
      },
    };
  });

  host.bodyMesh = host.registerPartMesh(new THREE.Mesh(assets.geometries.body, assets.materials.body), assets.materials.body, true);
  host.bodyMesh.position.set(0, 0.56, 0.06);
  host.group.add(host.bodyMesh);

  const ruff = host.registerPartMesh(new THREE.Mesh(assets.geometries.ruff, assets.materials.fur), assets.materials.fur, true);
  ruff.position.set(0, 0.02, -0.24);
  host.bodyMesh.add(ruff);

  const collar = host.registerPartMesh(new THREE.Mesh(assets.geometries.collar, assets.materials.collar), assets.materials.collar, false);
  collar.position.set(0, 0.03, -0.34);
  collar.visible = host.isTamed;
  host.wolfCollarMesh = collar;
  host.bodyMesh.add(collar);

  const head = host.registerPartMesh(new THREE.Mesh(assets.geometries.head, assets.materials.head), assets.materials.head, true);
  host.headGroup.position.set(0, 0.64, -0.44);
  host.headGroup.add(head);

  const snout = host.registerPartMesh(new THREE.Mesh(assets.geometries.snout, assets.materials.snout), assets.materials.snout, false);
  snout.position.set(0, -0.08, -0.25);
  const earL = host.registerPartMesh(new THREE.Mesh(assets.geometries.ear, assets.materials.fur), assets.materials.fur, false);
  earL.position.set(-0.14, 0.25, 0.05);
  const earR = host.registerPartMesh(new THREE.Mesh(assets.geometries.ear, assets.materials.fur), assets.materials.fur, false);
  earR.position.set(0.14, 0.25, 0.05);
  host.headGroup.add(snout, earL, earR);

  const tail = host.registerPartMesh(new THREE.Mesh(assets.geometries.tail, assets.materials.fur), assets.materials.fur, false);
  tail.position.set(0, 0.08, 0.48);
  tail.rotation.x = 0.28;
  host.bodyMesh.add(tail);
  host.tailMeshes.push(tail);

  const legPositions = [[-0.15, 0.23, -0.22], [0.15, 0.23, -0.22], [-0.15, 0.23, 0.24], [0.15, 0.23, 0.24]];
  for (const pos of legPositions) {
    const leg = host.registerPartMesh(new THREE.Mesh(assets.geometries.leg, assets.materials.fur), assets.materials.fur, false);
    leg.position.set(pos[0], pos[1], pos[2]);
    host.group.add(leg);
    host.legMeshes.push(leg);
  }
}

function buildRabbit(host: MobModelHost) {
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
        nose: new THREE.MeshLambertMaterial({ color: 0xec929a }),
      },
      geometries: {
        body: new THREE.BoxGeometry(0.32, 0.28, 0.44),
        head: new THREE.BoxGeometry(0.28, 0.24, 0.28),
        ear: new THREE.BoxGeometry(0.08, 0.24, 0.06),
        nose: new THREE.BoxGeometry(0.08, 0.05, 0.04),
        tail: new THREE.BoxGeometry(0.12, 0.12, 0.10),
        leg: new THREE.BoxGeometry(0.10, 0.18, 0.14),
      },
    };
  });

  const isSnow = Math.abs(host.id % 5) === 0;
  const coatMat = isSnow ? assets.materials.snowFur : assets.materials.body;
  const limbMat = isSnow ? assets.materials.snowFur : assets.materials.fur;

  host.bodyMesh = host.registerPartMesh(new THREE.Mesh(assets.geometries.body, coatMat), coatMat, true);
  host.bodyMesh.position.set(0, 0.24, 0);
  host.group.add(host.bodyMesh);

  const head = host.registerPartMesh(
    new THREE.Mesh(assets.geometries.head, isSnow ? assets.materials.snowFur : assets.materials.head),
    isSnow ? assets.materials.snowFur : assets.materials.head,
    true
  );
  host.headGroup.position.set(0, 0.39, -0.23);
  const nose = host.registerPartMesh(new THREE.Mesh(assets.geometries.nose, assets.materials.nose), assets.materials.nose, false);
  nose.position.set(0, -0.02, -0.15);
  const earL = host.registerPartMesh(new THREE.Mesh(assets.geometries.ear, limbMat), limbMat, false);
  earL.position.set(-0.07, 0.21, 0.04);
  const earR = host.registerPartMesh(new THREE.Mesh(assets.geometries.ear, limbMat), limbMat, false);
  earR.position.set(0.07, 0.21, 0.04);
  host.headGroup.add(head, nose, earL, earR);

  const tail = host.registerPartMesh(new THREE.Mesh(assets.geometries.tail, assets.materials.tail), assets.materials.tail, false);
  tail.position.set(0, 0.04, 0.24);
  host.bodyMesh.add(tail);

  const legPositions = [[-0.10, 0.09, -0.13], [0.10, 0.09, -0.13], [-0.11, 0.09, 0.14], [0.11, 0.09, 0.14]];
  for (const pos of legPositions) {
    const leg = host.registerPartMesh(new THREE.Mesh(assets.geometries.leg, limbMat), limbMat, false);
    leg.position.set(pos[0], pos[1], pos[2]);
    host.group.add(leg);
    host.legMeshes.push(leg);
  }
}

function buildBee(host: MobModelHost) {
  const assets = MobResourceCache.getOrCreate(MobType.BEE, () => {
    const headTex = MobTextures.beeHead();
    const bodyTex = MobTextures.beeBody();
    return {
      textures: { head: headTex, body: bodyTex },
      materials: {
        head: new THREE.MeshLambertMaterial({ map: headTex }),
        body: new THREE.MeshLambertMaterial({ map: bodyTex }),
        wing: new THREE.MeshLambertMaterial({ color: 0xeef9ff, transparent: true, opacity: 0.78, side: THREE.DoubleSide }),
        antenna: new THREE.MeshLambertMaterial({ color: 0x261d14 }),
      },
      geometries: {
        body: new THREE.BoxGeometry(0.42, 0.36, 0.56),
        face: new THREE.BoxGeometry(0.40, 0.34, 0.06),
        wing: new THREE.BoxGeometry(0.32, 0.02, 0.22),
        antenna: new THREE.BoxGeometry(0.03, 0.03, 0.12),
        leg: new THREE.BoxGeometry(0.04, 0.12, 0.04),
      },
    };
  });

  host.bodyMesh = host.registerPartMesh(new THREE.Mesh(assets.geometries.body, assets.materials.body), assets.materials.body, true);
  host.bodyMesh.position.set(0, 0.34, 0);
  host.group.add(host.bodyMesh);

  const face = host.registerPartMesh(new THREE.Mesh(assets.geometries.face, assets.materials.head), assets.materials.head, false);
  host.headGroup.position.set(0, 0.34, -0.29);
  const antL = host.registerPartMesh(new THREE.Mesh(assets.geometries.antenna, assets.materials.antenna), assets.materials.antenna, false);
  antL.position.set(-0.08, 0.08, -0.06);
  const antR = host.registerPartMesh(new THREE.Mesh(assets.geometries.antenna, assets.materials.antenna), assets.materials.antenna, false);
  antR.position.set(0.08, 0.08, -0.06);
  host.headGroup.add(face, antL, antR);

  const wingL = host.registerPartMesh(new THREE.Mesh(assets.geometries.wing, assets.materials.wing), assets.materials.wing, false);
  wingL.position.set(-0.26, 0.52, -0.02);
  const wingR = host.registerPartMesh(new THREE.Mesh(assets.geometries.wing, assets.materials.wing), assets.materials.wing, false);
  wingR.position.set(0.26, 0.52, -0.02);
  host.group.add(wingL, wingR);
  host.wingMeshes.push(wingL, wingR);

  for (let i = -1; i <= 1; i++) {
    const l = host.registerPartMesh(new THREE.Mesh(assets.geometries.leg, assets.materials.antenna), assets.materials.antenna, false);
    l.position.set(-0.10, 0.12, i * 0.13);
    const r = host.registerPartMesh(new THREE.Mesh(assets.geometries.leg, assets.materials.antenna), assets.materials.antenna, false);
    r.position.set(0.10, 0.12, i * 0.13);
    host.group.add(l, r);
  }
}

function buildSquid(host: MobModelHost) {
  const assets = MobResourceCache.getOrCreate(MobType.SQUID, () => {
    const bodyTex = MobTextures.squidBody();
    return {
      textures: { body: bodyTex },
      materials: {
        body: new THREE.MeshLambertMaterial({ map: bodyTex }),
        tentacle: new THREE.MeshLambertMaterial({ color: 0x263751 }),
      },
      geometries: {
        body: new THREE.BoxGeometry(0.68, 0.85, 0.68),
        tentacle: new THREE.BoxGeometry(0.11, 0.72, 0.11),
      },
    };
  });

  host.bodyMesh = host.registerPartMesh(new THREE.Mesh(assets.geometries.body, assets.materials.body), assets.materials.body, false);
  host.bodyMesh.position.set(0, 0.72, 0);
  host.group.add(host.bodyMesh);

  for (let i = 0; i < 8; i++) {
    const angle = (i / 8) * Math.PI * 2;
    const tMesh = host.registerPartMesh(new THREE.Mesh(assets.geometries.tentacle, assets.materials.tentacle), assets.materials.tentacle, false);
    tMesh.position.set(Math.cos(angle) * 0.24, 0.15, Math.sin(angle) * 0.24);
    host.group.add(tMesh);
    host.tentacleMeshes.push(tMesh);
  }
}

export function buildMobModel(host: MobModelHost): void {
  switch (host.type) {
    case MobType.COW: buildCow(host); break;
    case MobType.PIG: buildPig(host); break;
    case MobType.SHEEP: buildSheep(host); break;
    case MobType.CHICKEN: buildChicken(host); break;
    case MobType.VILLAGER: buildVillager(host); break;
    case MobType.ZOMBIE: buildZombie(host); break;
    case MobType.CREEPER: buildCreeper(host); break;
    case MobType.ZOMBIE_PIGMAN: buildZombiePigman(host); break;
    case MobType.GHAST: buildGhast(host); break;
    case MobType.BLAZE: buildBlaze(host); break;
    case MobType.FISH:
    case MobType.COD:
    case MobType.SALMON:
      buildFish(host, host.fishVariant);
      break;
    case MobType.IRON_GOLEM: buildIronGolem(host); break;
    case MobType.SKELETON: buildSkeleton(host); break;
    case MobType.SPIDER: buildSpider(host); break;
    case MobType.ENDERMAN: buildEnderman(host); break;
    case MobType.ENDER_DRAGON: buildEnderDragon(host); break;
    case MobType.WOLF: buildWolf(host); break;
    case MobType.RABBIT: buildRabbit(host); break;
    case MobType.BEE: buildBee(host); break;
    case MobType.SQUID: buildSquid(host); break;
  }
}
