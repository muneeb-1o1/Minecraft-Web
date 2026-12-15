import * as THREE from 'three';
import { World } from '../world/World';
import { AABB } from './AABB';
import { Controls } from './Controls';
import { SoundManager } from '../audio/SoundManager';
import { Block, SoundGroup, BLOCK_DEFS, ItemId } from '../world/BlockTypes';
import { TerrainGenerator } from '../world/TerrainGenerator';
import { TextureAtlas } from '../textures/TextureAtlas';
import { Inventory, ItemStack } from '../gameplay/Inventory';
import { PlayerModel } from './PlayerModel';
import { FirstPersonHand } from './FirstPersonHand';
import type { BoatEntity } from '../entities/BoatEntity';
import type { MinecartEntity } from '../entities/MinecartEntity';

export enum CameraPerspective {
  FIRST_PERSON = 0,
  THIRD_PERSON_BACK = 1,
  THIRD_PERSON_FRONT = 2,
  THIRD_PERSON_ISOMETRIC = 3
}

export type MountedVehicle = BoatEntity | MinecartEntity;

export const WORLD_SEA_LEVEL = TerrainGenerator.SEA_LEVEL;
export const WORLD_CHUNK_HEIGHT = TerrainGenerator.CHUNK_HEIGHT;

export class Player {
  public camera: THREE.PerspectiveCamera;
  public controls: Controls;
  public world: World;
  public sounds: SoundManager;
  public atlas: TextureAtlas;
  public perspective: CameraPerspective = CameraPerspective.FIRST_PERSON;
  public playerModel: PlayerModel;

  public position: THREE.Vector3 = new THREE.Vector3(0, 64, 0);
  public velocity: THREE.Vector3 = new THREE.Vector3(0, 0, 0);
  public yaw: number = 0;
  public pitch: number = 0;

  // 3D Isometric Orbital Camera & 360° Control State
  public isoOrbitYaw: number = 0.785; // 45° default diagonal
  public isoOrbitPitch: number = 0.65; // ~37° classic isometric pitch
  public isoDistance: number = 7.0; // Distance of orbital camera
  public targetIsoDistance: number = 7.0; // Target distance for smooth zoom lerping
  public currentBackCamDist: number = 3.4; // Smoothed distance for 3rd person back camera
  public currentFrontCamDist: number = 3.0; // Smoothed distance for 3rd person front camera
  public modelFacingYaw: number = 0; // Steve's actual facing direction in isometric mode

  // Dimensions
  public static readonly WIDTH = 0.6;
  public static readonly HEIGHT = 1.8;
  public static readonly EYE_HEIGHT = 1.62;
  public static readonly SNEAK_EYE_HEIGHT = 1.45;

  public aabb: AABB;

  // States
  public onGround: boolean = false;
  public isSprinting: boolean = false;
  public isSneaking: boolean = false;
  public isFlying: boolean = false;
  public isInWater: boolean = false;
  public isHeadUnderwater: boolean = false;
  public autoStep: boolean = true;
  public reducedMotion: boolean = false;
  public gameMode: 'survival' | 'creative' = 'survival';

  // Smooth auto-step visual offset for camera
  private stepVisualOffset: number = 0;

  // Respawn point set by beds (falls back to safe spawn near 0,0)
  public respawnPoint: THREE.Vector3 | null = null;

  // Death state and callback
  public isDead: boolean = false;
  public deathRoll: number = 0;
  public onDeath?: () => void;
  public onWaterSplash?: (pos: THREE.Vector3, count?: number) => void;
  public onUnderwaterBubble?: (x: number, y: number, z: number) => void;
  public onSpawnSprintParticle?: (x: number, y: number, z: number, vx: number, vy: number, vz: number) => void;

  // Stats
  public health: number = 20; // 10 hearts
  public maxHealth: number = 20;
  public hunger: number = 20; // 10 drumsticks
  public saturation: number = 5.0;
  public exhaustion: number = 0.0;
  public air: number = 300; // 10 bubbles (300 ticks)
  public maxAir: number = 300;
  public xp: number = 0;
  public level: number = 0;

  public inventory?: Inventory;
  private regenTimer: number = 0;
  private starveTimer: number = 0;

  // Potion status effect modifiers
  public potionSpeedMultiplier: number = 1.0;
  public hasFireResistance: boolean = false;
  public potionStrengthMultiplier: number = 1.0;
  public hasNightVision: boolean = false;

  // Drowning and aquatic timers
  private drownTimer: number = 0;
  private wasHeadUnderwater: boolean = false;
  private wasInWater: boolean = false;
  private swimSoundTimer: number = 0;
  private bubbleSpawnTimer: number = 0;
  private lastOverlayUnderwater: boolean | null = null;
  private waterOverlayEl: HTMLElement | null = null;

  // Fall damage
  private fallDistance: number = 0;
  private highestFallY: number = 0;

  // Bobbing, look-inertia sway, equip pop & swing animation
  private bobTimer: number = 0;

  // Fixed-timestep accumulator & render interpolation state
  private physicsAccumulator: number = 0;
  private readonly prevPosition = new THREE.Vector3();
  private readonly renderPosition = new THREE.Vector3();
  private readonly firstPersonHand: FirstPersonHand;
  public readonly handContainer: THREE.Group;
  public readonly handTorchLight: THREE.PointLight;

  public get heldItemMesh(): THREE.Object3D | null {
    return this.firstPersonHand.heldItemMesh;
  }
  public get currentHeldItemId(): number {
    return this.firstPersonHand.currentHeldItemId;
  }
  public get swingProgress(): number {
    return this.firstPersonHand.swingProgress;
  }
  public set swingProgress(v: number) {
    this.firstPersonHand.swingProgress = v;
  }
  public get isSwinging(): boolean {
    return this.firstPersonHand.isSwinging;
  }
  public set isSwinging(v: boolean) {
    this.firstPersonHand.isSwinging = v;
  }
  public get isChargingBow(): boolean {
    return this.firstPersonHand.isChargingBow;
  }
  public set isChargingBow(v: boolean) {
    this.firstPersonHand.isChargingBow = v;
  }
  public get bowCharge(): number {
    return this.firstPersonHand.bowCharge;
  }
  public set bowCharge(v: number) {
    this.firstPersonHand.bowCharge = v;
  }
  public get dynamicTorchEnabled(): boolean {
    return this.firstPersonHand.dynamicTorchEnabled;
  }
  public set dynamicTorchEnabled(v: boolean) {
    this.firstPersonHand.dynamicTorchEnabled = v;
  }
  private get swayX(): number {
    return this.firstPersonHand.swayX;
  }
  private set swayX(v: number) {
    this.firstPersonHand.swayX = v;
  }
  private get swayY(): number {
    return this.firstPersonHand.swayY;
  }
  private set swayY(v: number) {
    this.firstPersonHand.swayY = v;
  }
  // Vehicle mounting (boat, minecart)
  public mountedVehicle: MountedVehicle | null = null;

  private lavaTimer: number = 0;
  private voidDamageTimer: number = 0;
  private lastSyncedFlightUi: boolean = false;

  // Audio footsteps
  private stepDistance: number = 0;

  // Camera FOV Sprint Lerping
  public baseFov: number = 75;
  public targetFov: number = 75;

  // Sprint cloud particles (shared fallback geometry/material when onSpawnSprintParticle isn't wired)
  public sprintParticleGroup: THREE.Group;
  private sprintParticleTimer: number = 0;
  private sharedSprintParticleGeo: THREE.BoxGeometry | null = null;
  private sharedSprintParticleMat: THREE.MeshBasicMaterial | null = null;
  private sprintParticles: {
    mesh: THREE.Mesh;
    velocity: THREE.Vector3;
    age: number;
    maxAge: number;
    initialScale: number;
  }[] = [];

  // Reusable scratch vectors to avoid per-frame allocations
  private readonly _moveDir = new THREE.Vector3();
  private readonly _camForward = new THREE.Vector3();
  private readonly _camRight = new THREE.Vector3();
  private readonly _proposedMove = new THREE.Vector3();
  private readonly _eyeBase = new THREE.Vector3();
  private readonly _camPos = new THREE.Vector3();
  private readonly _lookTarget = new THREE.Vector3();
  private readonly _camDir = new THREE.Vector3();
  private readonly _fluidFlow = new THREE.Vector3();
  private readonly _camEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly _camRayHit: {
    hit: boolean;
    block: Block;
    pos: THREE.Vector3;
    normal: THREE.Vector3;
    distance: number;
  } = {
    hit: false,
    block: Block.AIR,
    pos: new THREE.Vector3(),
    normal: new THREE.Vector3(),
    distance: 0
  };

  constructor(
    camera: THREE.PerspectiveCamera,
    controls: Controls,
    world: World,
    sounds: SoundManager,
    atlas: TextureAtlas
  ) {
    this.camera = camera;
    this.controls = controls;
    this.world = world;
    this.sounds = sounds;
    this.atlas = atlas;

    this.prevPosition.copy(this.position);
    this.renderPosition.copy(this.position);

    this.aabb = new AABB();
    this.updateAABB();

    // Initialize base camera FOV
    if (this.camera) {
      this.baseFov = this.camera.fov;
      this.targetFov = this.camera.fov;
    }

    // Sprint cloud particle group added to scene
    this.sprintParticleGroup = new THREE.Group();
    if (this.world?.scene) {
      this.world.scene.add(this.sprintParticleGroup);
    }

    this.firstPersonHand = new FirstPersonHand({
      camera: this.camera,
      world: this.world,
      atlas: this.atlas,
      position: this.position,
      getSelectedItem: () => this.inventory?.getSelectedItem()
    });
    this.handContainer = this.firstPersonHand.handContainer;
    this.handTorchLight = this.firstPersonHand.handTorchLight;

    // 3D Steve Humanoid model for 3rd person views
    this.playerModel = new PlayerModel(this.atlas);
    this.playerModel.group.visible = false;
    this.world.scene.add(this.playerModel.group);

    // Register F5 / C perspective toggling
    this.controls.onTogglePerspective = () => {
      this.togglePerspective();
    };

    // Register camera zoom (mouse wheel or -/= keys in isometric mode)
    this.controls.onZoom = (delta: number) => {
      if (this.perspective === CameraPerspective.THIRD_PERSON_ISOMETRIC) {
        this.targetIsoDistance = THREE.MathUtils.clamp(this.targetIsoDistance + delta * 0.85, 2.5, 16.0);
        this.showToast(`Isometric Zoom: ${this.targetIsoDistance.toFixed(1)}m`);
        return true;
      }
      return false;
    };
  }

  public setWorldManagedHeldLight(managed: boolean) {
    this.firstPersonHand.setWorldManagedHeldLight(managed);
  }

  public togglePerspective() {
    this.perspective = (this.perspective + 1) % 4;
    if (this.perspective === CameraPerspective.THIRD_PERSON_ISOMETRIC) {
      this.isoOrbitYaw = this.yaw + 0.35;
      this.isoOrbitPitch = 0.65;
    }
    const names = [
      'First-Person (Normal)',
      'Third-Person Back (Trailing Camera)',
      'Third-Person Front (Selfie Camera)',
      'Isometric Orbital (360° Free View - Scroll Wheel to Zoom)'
    ];
    this.showToast(`Perspective: ${names[this.perspective]}`);
  }

  public showToast(msg: string) {
    if (typeof document === 'undefined') return;
    let el = document.getElementById('camera-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'camera-toast';
      el.style.cssText = 'position:fixed;top:14%;left:50%;transform:translateX(-50%);background:rgba(0,0,0,0.75);color:#fff;padding:8px 18px;border-radius:4px;font-family:sans-serif;font-size:14px;font-weight:bold;z-index:9999;pointer-events:none;transition:opacity 0.25s ease;';
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.style.opacity = '1';
    clearTimeout((el as any)._timeout);
    (el as any)._timeout = setTimeout(() => {
      if (el) el.style.opacity = '0';
    }, 1400);
  }

  public setDynamicTorchEnabled(enabled: boolean) {
    this.firstPersonHand.setDynamicTorchEnabled(enabled);
  }

  public setRespawnPoint(pos: THREE.Vector3) {
    this.respawnPoint = pos.clone();
  }

  public setPosition(x: number, y: number, z: number) {
    this.position.set(x, y, z);
    this.prevPosition.set(x, y, z);
    this.renderPosition.set(x, y, z);
    this.physicsAccumulator = 0;
    this.velocity.set(0, 0, 0);
    this.stepVisualOffset = 0;
    this.updateAABB();
    this.highestFallY = y;
    this.fallDistance = 0;
  }

  public updateAABB() {
    const halfW = Player.WIDTH / 2;
    this.aabb.set(
      this.position.x - halfW,
      this.position.y,
      this.position.z - halfW,
      this.position.x + halfW,
      this.position.y + Player.HEIGHT,
      this.position.z + halfW
    );
  }

  public update(deltaTime: number) {
    const rawDt = Math.min(Math.max(deltaTime, 0), 0.05);

    if (this.isDead) {
      this.camera.rotation.order = 'YXZ';
      this.camera.rotation.set(this.pitch, this.yaw, this.deathRoll, 'YXZ');
      return;
    }

    // 1. Mouse rotation & look-inertia sway
    const { dx, dy } = this.controls.consumeMouseLook();
    const sensitivity = 0.0022;

    if (rawDt > 0) {
      this.swayX = THREE.MathUtils.clamp(this.swayX - dx * 0.00045, -0.04, 0.04);
      this.swayY = THREE.MathUtils.clamp(this.swayY + dy * 0.00045, -0.04, 0.04);
    }

    if (this.perspective === CameraPerspective.THIRD_PERSON_ISOMETRIC) {
      this.isoOrbitYaw -= dx * sensitivity;
      this.isoOrbitPitch += dy * sensitivity;
      this.isoOrbitPitch = THREE.MathUtils.clamp(this.isoOrbitPitch, -0.35, 1.46);
    } else {
      this.yaw -= dx * sensitivity;
      this.pitch -= dy * sensitivity;
      const maxPitch = (Math.PI / 2) - 0.01;
      this.pitch = Math.max(-maxPitch, Math.min(maxPitch, this.pitch));
    }

    // 2. Fixed-timestep physics sub-stepping loop (60 Hz) with persistent accumulator & render interpolation
    const FIXED_DT = 1 / 60;
    this.physicsAccumulator = Math.min(this.physicsAccumulator + rawDt, FIXED_DT * 3);
    let lastMoveDir = this._moveDir;
    while (this.physicsAccumulator >= FIXED_DT) {
      this.prevPosition.copy(this.position);
      lastMoveDir = this.physicsStep(FIXED_DT);
      this.physicsAccumulator -= FIXED_DT;
    }
    const alpha = this.physicsAccumulator / FIXED_DT;
    this.renderPosition.lerpVectors(this.prevPosition, this.position, alpha);

    // Toggle underwater DOM overlay only on state transition (once per frame)
    if (this.isHeadUnderwater !== this.lastOverlayUnderwater) {
      this.lastOverlayUnderwater = this.isHeadUnderwater;
      if (typeof document !== 'undefined') {
        if (!this.waterOverlayEl) {
          this.waterOverlayEl = document.getElementById('water-overlay');
        }
        if (this.waterOverlayEl) {
          this.waterOverlayEl.classList.toggle('hidden', !this.isHeadUnderwater);
        }
      }
    }

    // 3. Camera Bobbing, Step Smoothness, Perspectives, and 3D Player Model (using interpolated renderPosition)
    this.updateCamera(rawDt, lastMoveDir, this.renderPosition);

    const dt = rawDt;
    const moveDir = lastMoveDir;

    // 4. Oxygen and Drowning in Survival
    if (this.gameMode === 'survival') {
      if (this.isHeadUnderwater) {
        this.air -= dt * 20;
        if (this.air <= 0) {
          this.air = 0;
          this.drownTimer += dt;
          if (this.drownTimer >= 1.0) {
            this.drownTimer = 0;
            this.takeDamage(2); // 1 heart of drowning damage
            this.sounds.playDrown();
          }
        }
      } else {
        this.air = Math.min(this.maxAir, this.air + dt * 60);
        this.drownTimer = 0;
      }

      // Hunger Exhaustion & Natural Regeneration
      if (this.isSprinting && moveDir.lengthSq() > 0) {
        this.addExhaustion(0.12 * dt);
      }

      if (this.hunger >= 18 && this.health < 20) {
        this.regenTimer += dt;
        if (this.regenTimer >= 4.0) {
          this.regenTimer = 0;
          this.health = Math.min(20, this.health + 1);
          this.addExhaustion(1.5);
        }
      } else {
        this.regenTimer = 0;
      }

      if (this.hunger <= 0) {
        this.starveTimer += dt;
        if (this.starveTimer >= 4.0) {
          this.starveTimer = 0;
          this.takeDamage(1);
        }
      } else {
        this.starveTimer = 0;
      }
    }

    // 5. Update held item animation (swinging, sway, equip pop, enchant shimmer)
    this.updateHeldItem(dt);

    // 6. Update active sprint dust cloud particles
    this.updateSprintParticles(rawDt);

    // 7. Keep touch flight buttons synchronized when flight state changes via physics/commands
    if (this.isFlying !== this.lastSyncedFlightUi) {
      this.lastSyncedFlightUi = this.isFlying;
      this.controls.setFlightUiState?.(this.isFlying);
    }
  }

  private physicsStep(dt: number): THREE.Vector3 {
    // Handle mounted vehicle state (Boat / Minecart)
    if (this.mountedVehicle) {
      if (!this.mountedVehicle.isAlive) {
        this.mountedVehicle = null;
      } else {
        const wantsDismount =
          this.controls.isActionDown('sneak') ||
          Boolean(this.controls.virtualSneak);
        if (wantsDismount) {
          this.mountedVehicle.dismount();
          this.isSneaking = false;
          this.isSprinting = false;
          this._moveDir.set(0, 0, 0);
          return this._moveDir;
        }

        this.mountedVehicle.handleInput(dt, this.controls);
        this.mountedVehicle.update(dt, this.world);

        if (this.mountedVehicle) {
          const pPos = this.mountedVehicle.passengerPosition;
          this.position.copy(pPos);
          this.velocity.copy(this.mountedVehicle.velocity);
          this.updateAABB();
          this.onGround = true;
          this.isFlying = false;
          this.isSprinting = false;
          this.isSneaking = false;
          this.highestFallY = this.position.y;
          this.fallDistance = 0;
        }

        const blockAtEyes = this.world.getBlock(
          Math.floor(this.position.x),
          Math.floor(this.position.y + Player.EYE_HEIGHT),
          Math.floor(this.position.z)
        );
        this.isInWater = !!(this.mountedVehicle && 'inWater' in this.mountedVehicle && this.mountedVehicle.inWater);
        this.isHeadUnderwater = blockAtEyes === Block.WATER;

        this._moveDir.set(0, 0, 0);
        return this._moveDir;
      }
    }

    // 1. Check water & lava state
    const blockAtFeet = this.world.getBlock(
      Math.floor(this.position.x),
      Math.floor(this.position.y + 0.2),
      Math.floor(this.position.z)
    );
    const blockAtTorso = this.world.getBlock(
      Math.floor(this.position.x),
      Math.floor(this.position.y + 0.8),
      Math.floor(this.position.z)
    );
    const blockAtEyes = this.world.getBlock(
      Math.floor(this.position.x),
      Math.floor(this.position.y + Player.EYE_HEIGHT),
      Math.floor(this.position.z)
    );
    this.isInWater = blockAtFeet === Block.WATER || blockAtTorso === Block.WATER;
    this.isHeadUnderwater = blockAtEyes === Block.WATER;

    // 2. Movement input & sprinting (keyboard + gamepad + analog virtual joystick)
    const fwdRaw =
      (this.controls.isActionDown('moveForward') ? 1 : 0) -
      (this.controls.isActionDown('moveBack') ? 1 : 0) +
      (this.controls.moveAxisY || 0);
    const strafeRaw =
      (this.controls.isActionDown('moveRight') ? 1 : 0) -
      (this.controls.isActionDown('moveLeft') ? 1 : 0) +
      (this.controls.moveAxisX || 0);
    const fwd = Math.max(-1, Math.min(1, fwdRaw));
    const strafe = Math.max(-1, Math.min(1, strafeRaw));

    const movingForward = fwd > 0.15;
    const horizSpeedSq = this.velocity.x * this.velocity.x + this.velocity.z * this.velocity.z;
    this.isSneaking =
      this.controls.isActionDown('sneak') ||
      Boolean(this.controls.virtualSneak);

    const keySprint = this.controls.isActionDown('sprint');
    const virtualSprint = Boolean(this.controls.virtualSprint || this.controls.virtualSprintLock);
    const wantsSprint = keySprint || virtualSprint || this.isSprinting;
    this.isSprinting =
      !this.isSneaking &&
      wantsSprint &&
      movingForward &&
      (keySprint || virtualSprint || horizSpeedSq > 0.01);

    let baseSpeed = 4.3; // Walk speed
    if (this.isSprinting) baseSpeed = 5.6;
    if (this.isSneaking) baseSpeed = 1.3;
    if (this.isInWater) baseSpeed = this.isSprinting ? 3.8 : 2.2;
    if (this.isFlying) baseSpeed = 11.0;

    if (this.potionSpeedMultiplier !== 1.0) {
      baseSpeed *= this.potionSpeedMultiplier;
    }

    // Soul sand & cobweb slowing
    const blockBelowFeet = this.world.getBlock(
      Math.floor(this.position.x),
      Math.floor(this.position.y - 0.1),
      Math.floor(this.position.z)
    );
    if (blockBelowFeet === Block.SOUL_SAND && !this.isFlying) {
      baseSpeed *= 0.45;
    }
    if ((blockAtFeet === Block.COBWEB || blockAtTorso === Block.COBWEB) && !this.isFlying) {
      baseSpeed *= 0.25;
    }

    // Molten Lava burning damage (immune if Fire Resistance potion active)
    const inLava = blockAtFeet === Block.LAVA || blockAtTorso === Block.LAVA || blockAtEyes === Block.LAVA;
    if (inLava && this.gameMode === 'survival' && !this.hasFireResistance) {
      this.lavaTimer += dt;
      if (this.lavaTimer >= 0.5) {
        this.lavaTimer = 0;
        this.takeDamage(4);
      }
    } else {
      this.lavaTimer = 0;
    }

    // Movement direction vectors (allocation-free)
    const moveDir = this._moveDir.set(0, 0, 0);

    if (this.perspective === CameraPerspective.THIRD_PERSON_ISOMETRIC) {
      const camForward = this._camForward.set(-Math.sin(this.isoOrbitYaw), 0, -Math.cos(this.isoOrbitYaw)).normalize();
      const camRight = this._camRight.set(Math.cos(this.isoOrbitYaw), 0, -Math.sin(this.isoOrbitYaw)).normalize();

      if (fwd !== 0) moveDir.addScaledVector(camForward, fwd);
      if (strafe !== 0) moveDir.addScaledVector(camRight, strafe);

      const moveLenSq = moveDir.lengthSq();
      if (moveLenSq > 1) {
        moveDir.normalize();
      }
      if (moveLenSq > 0) {
        const targetFacing = Math.atan2(-moveDir.x, -moveDir.z);
        let diff = targetFacing - this.modelFacingYaw;
        while (diff < -Math.PI) diff += Math.PI * 2;
        while (diff > Math.PI) diff -= Math.PI * 2;
        this.modelFacingYaw += diff * Math.min(1.0, 18.0 * dt);
        this.yaw = this.modelFacingYaw;
      }
    } else {
      const forward = this._camForward.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw)).normalize();
      const right = this._camRight.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw)).normalize();

      if (fwd !== 0) moveDir.addScaledVector(forward, fwd);
      if (strafe !== 0) moveDir.addScaledVector(right, strafe);

      if (moveDir.lengthSq() > 1) {
        moveDir.normalize();
      }
      this.modelFacingYaw = this.yaw;
    }

    // 3. Handle Collision-Safe Flying vs Standard Gravity
    if (this.isFlying) {
      const flySpeed = (this.isSprinting ? 14.5 : 10.5) * this.potionSpeedMultiplier;
      const horizBlend = Math.min(1.0, 9.5 * dt);
      this.velocity.x = THREE.MathUtils.lerp(this.velocity.x, moveDir.x * flySpeed, horizBlend);
      this.velocity.z = THREE.MathUtils.lerp(this.velocity.z, moveDir.z * flySpeed, horizBlend);

      let targetVy = 0;
      if (this.controls.isActionDown('jump')) targetVy += 7.4;
      if (this.isSneaking) targetVy -= 7.4;
      const vertBlend = Math.min(1.0, 11.0 * dt);
      this.velocity.y = THREE.MathUtils.lerp(this.velocity.y, targetVy, vertBlend);
      if (targetVy === 0 && Math.abs(this.velocity.y) < 0.05) {
        this.velocity.y = 0;
      }

      this.updateAABB();
      this._proposedMove.set(
        this.velocity.x * dt,
        this.velocity.y * dt,
        this.velocity.z * dt
      );

      const minFlyY = this.world.currentDimension === 'end' ? 0.0 : 1.0;
      const maxFlyY = WORLD_CHUNK_HEIGHT + 32;
      let hitFloorClamp = false;
      if (this.aabb.min.y + this._proposedMove.y <= minFlyY) {
        this._proposedMove.y = minFlyY - this.aabb.min.y;
        hitFloorClamp = targetVy < 0 || this.aabb.min.y < minFlyY;
      } else if (this.aabb.min.y + this._proposedMove.y > maxFlyY) {
        this._proposedMove.y = maxFlyY - this.aabb.min.y;
      }

      const col = AABB.moveAndCollide(this.aabb, this._proposedMove, this.world, false, false, 0);
      this.position.set(
        (this.aabb.min.x + this.aabb.max.x) / 2,
        this.aabb.min.y,
        (this.aabb.min.z + this.aabb.max.z) / 2
      );

      if (Math.abs(col.resolvedVel.x - this._proposedMove.x) > 1e-4) this.velocity.x = 0;
      if (Math.abs(col.resolvedVel.z - this._proposedMove.z) > 1e-4) this.velocity.z = 0;
      if (col.hitCeiling && this.velocity.y > 0) this.velocity.y = 0;

      // Hard bedrock/world-floor safety clamp: never cross bedrock layer (y=0 top at y=1.0)
      if (this.position.y < minFlyY) {
        this.position.y = minFlyY;
        this.velocity.y = Math.max(0, this.velocity.y);
        hitFloorClamp = true;
      } else if (this.position.y > maxFlyY) {
        this.position.y = maxFlyY;
        this.velocity.y = Math.min(0, this.velocity.y);
      }
      this.updateAABB();

      // Natural touchdown: descending onto solid blocks or Overworld/Nether bedrock floor exits flight cleanly
      const landedOnSolid = col.onGround || (hitFloorClamp && this.world.currentDimension !== 'end');
      if (landedOnSolid && (this.isSneaking || targetVy < 0)) {
        this.isFlying = false;
        this.onGround = true;
        this.velocity.y = 0;
        this.controls.clearSneak?.();
        this.controls.setFlightUiState?.(false);
      } else {
        this.onGround = col.onGround;
        if (col.onGround && this.velocity.y < 0) {
          this.velocity.y = 0;
        }
      }
      this.highestFallY = this.position.y;
      this.fallDistance = 0;
      this.voidDamageTimer = 0;
    } else {
      const accel = this.onGround ? 12.0 : 3.0;
      this.velocity.x = THREE.MathUtils.lerp(this.velocity.x, moveDir.x * baseSpeed, accel * dt);
      this.velocity.z = THREE.MathUtils.lerp(this.velocity.z, moveDir.z * baseSpeed, accel * dt);

      const playerCX = Math.floor(this.position.x) >> 4;
      const playerCZ = Math.floor(this.position.z) >> 4;
      const chunkLoaded = !this.world.chunks || Boolean(this.world.getChunk(playerCX, playerCZ));

      if (this.isInWater) {
        this.highestFallY = this.position.y;
        this.fallDistance = 0;

        if (this.world.fluidSimulator) {
          const flow = this.world.fluidSimulator.getFlowVector(
            this.position.x,
            this.position.y + 0.4,
            this.position.z,
            this._fluidFlow
          );
          if (flow.lengthSq() > 0.001) {
            const currentForce = 2.4;
            this.velocity.x += flow.x * currentForce * dt;
            this.velocity.z += flow.z * currentForce * dt;
            if (flow.y < 0) {
              this.velocity.y += flow.y * 3.2 * dt;
            }
          }
        }

        if (this.controls.isActionDown('jump')) {
          this.velocity.y = 3.4;
        } else if (this.isSneaking) {
          this.velocity.y = -3.2;
        } else {
          this.velocity.y = Math.max(-1.5, this.velocity.y - 4.5 * dt);
        }

        this.velocity.x = THREE.MathUtils.lerp(this.velocity.x, moveDir.x * baseSpeed, 6.0 * dt);
        this.velocity.z = THREE.MathUtils.lerp(this.velocity.z, moveDir.z * baseSpeed, 6.0 * dt);
      } else if (inLava) {
        this.highestFallY = this.position.y;
        this.fallDistance = 0;

        if (this.world.fluidSimulator) {
          const flow = this.world.fluidSimulator.getFlowVector(
            this.position.x,
            this.position.y + 0.4,
            this.position.z,
            this._fluidFlow
          );
          if (flow.lengthSq() > 0.001) {
            const currentForce = 1.0;
            this.velocity.x += flow.x * currentForce * dt;
            this.velocity.z += flow.z * currentForce * dt;
            if (flow.y < 0) {
              this.velocity.y += flow.y * 1.6 * dt;
            }
          }
        }

        if (this.controls.isActionDown('jump')) {
          this.velocity.y = 2.0;
        } else if (this.isSneaking) {
          this.velocity.y = -2.0;
        } else {
          this.velocity.y = Math.max(-1.0, this.velocity.y - 5.0 * dt);
        }

        this.velocity.x = THREE.MathUtils.lerp(this.velocity.x, moveDir.x * baseSpeed * 0.4, 8.0 * dt);
        this.velocity.z = THREE.MathUtils.lerp(this.velocity.z, moveDir.z * baseSpeed * 0.4, 8.0 * dt);
      } else if (!chunkLoaded) {
        // Suspend downward falling until the standing chunk has streamed in
        this.velocity.y = Math.max(0, this.velocity.y);
      } else {
        this.velocity.y -= 28.0 * dt;

        if (this.onGround && this.controls.isActionDown('jump')) {
          this.velocity.y = 8.6;
          this.onGround = false;
        }
      }

      if (this.velocity.y < 0 && !this.isInWater && !inLava && chunkLoaded) {
        if (this.position.y > this.highestFallY) {
          this.highestFallY = this.position.y;
        }
        this.fallDistance = Math.max(0, this.highestFallY - this.position.y);
      }

      // Resolve AABB Collisions (with single-pass sneak clamping & optional smooth auto-step)
      this._proposedMove.copy(this.velocity).multiplyScalar(dt);
      const canSneakClamp = this.isSneaking && this.onGround && !this.isInWater && !inLava;
      const stepHeight = this.autoStep && !this.isInWater && !inLava ? 1.05 : 0;

      const col = AABB.moveAndCollide(
        this.aabb,
        this._proposedMove,
        this.world,
        canSneakClamp,
        this.onGround,
        stepHeight
      );

      // Zero horizontal velocity if clamped by sneaking ledge or wall
      if (canSneakClamp) {
        if (this._proposedMove.x !== 0 && col.resolvedVel.x === 0) this.velocity.x = 0;
        if (this._proposedMove.z !== 0 && col.resolvedVel.z === 0) this.velocity.z = 0;
      }

      if (col.steppedUp && col.stepDeltaY > 0) {
        this.stepVisualOffset -= col.stepDeltaY;
      }

      // Apply resolved position
      this.position.set(
        (this.aabb.min.x + this.aabb.max.x) / 2,
        this.aabb.min.y,
        (this.aabb.min.z + this.aabb.max.z) / 2
      );

      if (col.hitCeiling && this.velocity.y > 0) {
        this.velocity.y = 0;
      }

      let resolvedOnGround = col.onGround;

      // Bedrock floor protection in Overworld/Nether & void safety
      if (this.world.currentDimension !== 'end' && this.position.y < 1.0) {
        const b0 = this.world.getBlock(Math.floor(this.position.x), 0, Math.floor(this.position.z));
        if ((BLOCK_DEFS[b0]?.solid && this.position.y >= -0.6) || this.gameMode === 'creative') {
          this.position.y = 1.0;
          this.velocity.y = Math.max(0, this.velocity.y);
          this.highestFallY = 1.0;
          this.fallDistance = 0;
          resolvedOnGround = true;
          this.updateAABB();
        }
      } else if (this.gameMode === 'creative' && this.world.currentDimension === 'end' && this.position.y < -4) {
        this.isFlying = true;
        this.position.y = 0;
        this.velocity.y = 0;
        this.highestFallY = 0;
        this.fallDistance = 0;
        resolvedOnGround = false;
        this.updateAABB();
      }

      // Survival void damage below y < -12
      if (this.gameMode === 'survival' && this.position.y < -12) {
        this.voidDamageTimer += dt;
        if (this.voidDamageTimer >= 0.5) {
          this.voidDamageTimer = 0;
          this.takeDamage(4, true);
        }
      } else {
        this.voidDamageTimer = 0;
      }

      // Landing and Fall damage
      if (resolvedOnGround) {
        if (!this.onGround && this.gameMode === 'survival') {
          const fallDist = this.highestFallY - this.position.y;
          if (fallDist > 3.5) {
            const damage = Math.floor(fallDist - 3);
            this.takeDamage(damage);
          }
        }
        this.highestFallY = this.position.y;
        this.fallDistance = 0;
        this.velocity.y = 0;
      }

      this.onGround = resolvedOnGround;

      // Emit white dust cloud particles at Steve's feet when sprinting on solid ground
      if (this.isSprinting && this.onGround && moveDir.lengthSq() > 0.01 && !this.isInWater && !this.isFlying) {
        this.sprintParticleTimer += dt;
        if (this.sprintParticleTimer >= 0.08) {
          this.sprintParticleTimer = 0;
          this.spawnSprintDustParticles(moveDir);
        }
      } else {
        this.sprintParticleTimer = 0.08;
      }

      // Footstep sound triggering
      if (this.onGround && moveDir.lengthSq() > 0) {
        const distMoved = Math.sqrt(col.resolvedVel.x * col.resolvedVel.x + col.resolvedVel.z * col.resolvedVel.z);
        this.stepDistance += distMoved;
        const stepInterval = this.isSprinting ? 1.8 : 2.4;
        if (this.stepDistance > stepInterval) {
          this.stepDistance = 0;
          const blockUnder = this.world.getBlock(
            Math.floor(this.position.x),
            Math.floor(this.position.y - 0.5),
            Math.floor(this.position.z)
          );
          const soundType: SoundGroup = BLOCK_DEFS[blockUnder]?.soundType ?? 'grass';
          this.sounds.playFootstep(soundType);
        }
      }
    }

    return moveDir;
  }

  private updateCamera(dt: number, moveDir: THREE.Vector3, renderPos: THREE.Vector3 = this.renderPosition) {
    // Smoothly decay auto-step visual offset back to 0 using frame-rate-independent exponential smoothing
    if (Math.abs(this.stepVisualOffset) > 0.0005) {
      const stepSmooth = 1 - Math.exp(-18.0 * dt);
      this.stepVisualOffset = THREE.MathUtils.lerp(this.stepVisualOffset, 0, stepSmooth);
    } else {
      this.stepVisualOffset = 0;
    }

    // Smoothly lerp camera FOV (+8 degrees) while sprinting forward unless reduced motion is enabled
    const activeForward = moveDir.lengthSq() > 0.01 || this.controls.isActionDown('moveForward');
    this.targetFov = (!this.reducedMotion && this.isSprinting && activeForward)
      ? this.baseFov + 8
      : this.baseFov;

    if (this.camera && Math.abs(this.camera.fov - this.targetFov) > 0.01) {
      const fovSmooth = 1 - Math.exp(-10.0 * dt);
      this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, this.targetFov, fovSmooth);
      this.camera.updateProjectionMatrix();
    }

    const eyeOffset = this.isSneaking ? Player.SNEAK_EYE_HEIGHT : Player.EYE_HEIGHT;
    let bobY = 0;
    let bobLateral = 0;

    const right = this._camRight.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw)).normalize();

    if (!this.reducedMotion && this.onGround && moveDir.lengthSq() > 0 && !this.isFlying && !this.mountedVehicle) {
      const bobFreq = this.isSprinting ? 14 : 10;
      this.bobTimer += dt * bobFreq;
      bobY = Math.sin(this.bobTimer) * 0.04;
      bobLateral = Math.cos(this.bobTimer * 0.5) * 0.025;
    } else {
      this.bobTimer = 0;
    }

    const eyeBase = this._eyeBase.copy(renderPos);
    eyeBase.y += eyeOffset + this.stepVisualOffset;

    if (this.perspective === CameraPerspective.FIRST_PERSON) {
      this.handContainer.visible = true;
      this.playerModel.group.visible = false;

      const camPos = this._camPos.copy(eyeBase);
      camPos.y += bobY;
      camPos.addScaledVector(right, bobLateral);
      this.camera.position.copy(camPos);
      this.camera.rotation.order = 'YXZ';
      this.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
    } else if (this.perspective === CameraPerspective.THIRD_PERSON_BACK) {
      this.handContainer.visible = false;
      this.playerModel.group.visible = true;

      this._camEuler.set(this.pitch, this.yaw, 0, 'YXZ');
      const backDir = this._camDir.set(0, 0, 1).applyEuler(this._camEuler);
      const targetDist = 3.5;

      let desiredDist = targetDist;
      const hit = this.world.raycast(eyeBase, backDir, targetDist + 0.3, false, this._camRayHit);
      if (hit.hit) {
        desiredDist = Math.max(0.6, hit.distance - 0.25);
      }

      const lerpSpeed = desiredDist < this.currentBackCamDist ? 22.0 : 8.0;
      this.currentBackCamDist = THREE.MathUtils.lerp(
        this.currentBackCamDist,
        desiredDist,
        1 - Math.exp(-lerpSpeed * dt)
      );

      const camPos = this._camPos.copy(eyeBase).addScaledVector(backDir, this.currentBackCamDist);
      this.camera.position.copy(camPos);
      this.camera.rotation.order = 'YXZ';
      this.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
    } else if (this.perspective === CameraPerspective.THIRD_PERSON_FRONT) {
      this.handContainer.visible = false;
      this.playerModel.group.visible = true;

      this._camEuler.set(-this.pitch, this.yaw, 0, 'YXZ');
      const frontDir = this._camDir.set(0, 0, -1).applyEuler(this._camEuler);
      const targetDist = 3.0;

      let desiredDist = targetDist;
      const hit = this.world.raycast(eyeBase, frontDir, targetDist + 0.3, false, this._camRayHit);
      if (hit.hit) {
        desiredDist = Math.max(0.6, hit.distance - 0.25);
      }

      const lerpSpeed = desiredDist < this.currentFrontCamDist ? 22.0 : 8.0;
      this.currentFrontCamDist = THREE.MathUtils.lerp(
        this.currentFrontCamDist,
        desiredDist,
        1 - Math.exp(-lerpSpeed * dt)
      );

      const camPos = this._camPos.copy(eyeBase).addScaledVector(frontDir, this.currentFrontCamDist);
      this.camera.position.copy(camPos);
      this._lookTarget.copy(eyeBase);
      this._lookTarget.y -= 0.1;
      this.camera.lookAt(this._lookTarget);
    } else {
      this.handContainer.visible = false;
      this.playerModel.group.visible = true;

      this.isoDistance = THREE.MathUtils.lerp(
        this.isoDistance,
        this.targetIsoDistance,
        1 - Math.exp(-10.0 * dt)
      );

      const cosP = Math.cos(this.isoOrbitPitch);
      const sinP = Math.sin(this.isoOrbitPitch);
      const sinY = Math.sin(this.isoOrbitYaw);
      const cosY = Math.cos(this.isoOrbitYaw);

      const orbitDir = this._camDir.set(
        sinY * cosP,
        sinP,
        cosY * cosP
      ).normalize();

      let targetDist = this.isoDistance;

      const hit = this.world.raycast(eyeBase, orbitDir, targetDist + 0.3, false, this._camRayHit);
      if (hit.hit) {
        targetDist = Math.max(1.5, hit.distance - 0.3);
      }

      const camPos = this._camPos.copy(eyeBase).addScaledVector(orbitDir, targetDist);
      this.camera.position.copy(camPos);
      this._lookTarget.copy(eyeBase);
      this._lookTarget.y -= 0.2;
      this.camera.lookAt(this._lookTarget);
    }

    // Update 3D player model when in third-person (using interpolated renderPos)
    if (this.perspective !== CameraPerspective.FIRST_PERSON) {
      this.playerModel.group.position.copy(renderPos);
      this.playerModel.group.rotation.y = this.modelFacingYaw;

      let headYaw = 0;
      if (this.perspective === CameraPerspective.THIRD_PERSON_BACK) {
        headYaw = this.yaw - this.modelFacingYaw;
      }

      const headPitch = this.perspective === CameraPerspective.THIRD_PERSON_ISOMETRIC
        ? -this.isoOrbitPitch * 0.75
        : this.pitch;

      this.playerModel.update(
        dt,
        headPitch,
        headYaw,
        moveDir.lengthSq() > 0,
        this.isSprinting,
        this.isSneaking,
        this.isSwinging,
        this.swingProgress,
        this.isChargingBow,
        this.bowCharge
      );
      this.playerModel.updateArmor(this.inventory);
      const held = this.inventory?.getSelectedItem();
      this.playerModel.updateHeldItem(held?.id || 0);
    }

    // Water splash sounds on entering / exiting water & underwater audio filter
    if (this.isInWater && !this.wasInWater) {
      this.sounds.playSplash();
      this.onWaterSplash?.(this.position, 12);
    } else if (!this.isInWater && this.wasInWater && this.velocity.y > 1.0) {
      this.sounds.playSplash();
      this.onWaterSplash?.(this.position, 8);
    }
    this.wasInWater = this.isInWater;

    if (this.isHeadUnderwater && !this.wasHeadUnderwater) {
      this.sounds.setUnderwater(true);
    } else if (!this.isHeadUnderwater && this.wasHeadUnderwater) {
      this.sounds.setUnderwater(false);
    }
    this.wasHeadUnderwater = this.isHeadUnderwater;

    // Swimming strokes sound and wake bubbles
    if (this.isInWater && moveDir.lengthSq() > 0) {
      this.swimSoundTimer += dt;
      if (this.swimSoundTimer >= 0.65) {
        this.swimSoundTimer = 0;
        this.sounds.playSwim();
        this.onWaterSplash?.(this.position, 3);
      }
    } else {
      this.swimSoundTimer = 0;
    }

    // Underwater rising micro-bubbles while submerged
    if (this.isHeadUnderwater && this.onUnderwaterBubble) {
      this.bubbleSpawnTimer += dt;
      if (this.bubbleSpawnTimer >= 0.16) {
        this.bubbleSpawnTimer = 0;
        this.onUnderwaterBubble(this.position.x, this.position.y + 1.15, this.position.z);
      }
    } else {
      this.bubbleSpawnTimer = 0;
    }
  }

  // Add experience points and trigger level up fanfare if threshold reached
  public addXp(amount: number): boolean {
    this.xp += amount;
    const xpNeeded = 7 + (this.level * 7);
    if (this.xp >= xpNeeded) {
      this.xp -= xpNeeded;
      this.level++;
      this.sounds.playLevelUp();
      return true;
    }
    return false;
  }

  // Read total protection enchantment level across equipped armor
  private getArmorProtectionLevel(): number {
    if (!this.inventory) return 0;
    let totalProt = 0;
    for (let i = 0; i < 4; i++) {
      const piece = this.inventory.getArmorSlot(i) as (ItemStack & { enchantments?: { type: string; level: number }[]; enchantment?: string }) | null;
      if (!piece) continue;
      if (piece.enchantments) {
        for (const ench of piece.enchantments) {
          if (ench.type === 'protection') totalProt += ench.level;
        }
      } else if (piece.enchantment && piece.enchantment.startsWith('Protection')) {
        if (piece.enchantment.includes('III')) totalProt += 3;
        else if (piece.enchantment.includes('II')) totalProt += 2;
        else totalProt += 1;
      }
    }
    return totalProt;
  }

  // Check whether armor piece survives durability damage via Unbreaking enchantment
  private damageArmorWithUnbreaking() {
    if (!this.inventory) return;
    let changed = false;
    for (let i = 0; i < 4; i++) {
      const piece = this.inventory.getArmorSlot(i) as (ItemStack & { enchantments?: { type: string; level: number }[]; enchantment?: string }) | null;
      if (!piece || piece.durability === undefined) continue;

      let unbreakingLvl = 0;
      if (piece.enchantments) {
        for (const ench of piece.enchantments) {
          if (ench.type === 'unbreaking') unbreakingLvl = Math.max(unbreakingLvl, ench.level);
        }
      } else if (piece.enchantment && piece.enchantment.startsWith('Unbreaking')) {
        if (piece.enchantment.includes('III')) unbreakingLvl = 3;
        else if (piece.enchantment.includes('II')) unbreakingLvl = 2;
        else unbreakingLvl = 1;
      }

      // Vanilla armor Unbreaking formula: (60 + 40 / (level + 1))% chance to consume durability
      const consumeChance = unbreakingLvl > 0 ? (0.6 + 0.4 / (unbreakingLvl + 1)) : 1.0;
      if (Math.random() <= consumeChance) {
        piece.durability -= 1;
        changed = true;
        if (piece.durability <= 0) {
          this.inventory.setArmorSlot(i, null);
        }
      }
    }
    if (changed) {
      this.inventory.onChange?.();
    }
  }

  // Damage handling & visual hurt flash with armor + Protection enchantment reduction
  public takeDamage(amount: number, bypassArmor: boolean = false) {
    if (this.gameMode === 'creative') return;

    let finalDamage = amount;
    if (!bypassArmor) {
      const defense = this.inventory?.getArmorDefense() || 0;
      const armorReduction = Math.min(20, defense) * 0.04;
      const protLevel = this.getArmorProtectionLevel();
      const protReduction = Math.min(0.64, protLevel * 0.04);

      finalDamage = amount * (1 - armorReduction) * (1 - protReduction);
      finalDamage = Math.max(0.5, finalDamage);
      this.damageArmorWithUnbreaking();
    } else {
      finalDamage = Math.max(0.5, amount);
    }

    this.health = Math.max(0, this.health - finalDamage);
    this.sounds.playHurt();

    if (typeof document !== 'undefined') {
      const hurtOverlay = document.getElementById('hurt-overlay');
      if (hurtOverlay) {
        hurtOverlay.classList.add('flash');
        setTimeout(() => hurtOverlay.classList.remove('flash'), 180);
      }
    }

    if (this.health <= 0) {
      this.health = 0;
      this.isDead = true;
      this.deathRoll = Math.PI / 3;
      this.camera.rotation.order = 'YXZ';
      this.camera.rotation.set(this.pitch, this.yaw, this.deathRoll, 'YXZ');
      this.onDeath?.();
      return;
    }
  }

  public addExhaustion(amount: number) {
    if (this.gameMode === 'creative') return;
    this.exhaustion += amount;
    while (this.exhaustion >= 4.0) {
      this.exhaustion -= 4.0;
      if (this.saturation > 0) {
        this.saturation = Math.max(0, this.saturation - 1);
      } else {
        this.hunger = Math.max(0, this.hunger - 1);
      }
    }
  }

  // Respawn safely at Bed respawnPoint if valid, otherwise safe world spawn near (0, 0)
  public respawn() {
    this.isDead = false;
    this.deathRoll = 0;
    this.health = this.maxHealth;
    this.hunger = 20;
    this.saturation = 5.0;
    this.exhaustion = 0;
    this.air = this.maxAir;
    this.camera.rotation.order = 'YXZ';
    this.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');

    if (this.respawnPoint) {
      const rx = Math.floor(this.respawnPoint.x);
      const ry = Math.floor(this.respawnPoint.y);
      const rz = Math.floor(this.respawnPoint.z);
      const bedBlock = this.world.getBlock(rx, ry, rz);
      const bedBelow = this.world.getBlock(rx, ry - 1, rz);
      if (bedBlock === Block.BED || bedBelow === Block.BED || BLOCK_DEFS[bedBelow]?.solid) {
        this.setPosition(this.respawnPoint.x, this.respawnPoint.y, this.respawnPoint.z);
        return;
      }
    }

    const safeLoc = this.world.getSafeSpawnLocation(0, 0);
    this.setPosition(safeLoc.x + 0.5, safeLoc.y + 1, safeLoc.z + 0.5);
  }

  // Trigger mining/attacking swing animation
  public triggerSwing() {
    this.firstPersonHand.triggerSwing();
  }

  // Set the currently held item (changes the 3D model in hand)
  public setHeldItem(itemId: number, heldStack?: ItemStack | null) {
    this.firstPersonHand.setHeldItem(itemId, heldStack);
  }

  private updateHeldItem(dt: number) {
    this.firstPersonHand.update(dt, this.bobTimer, this.reducedMotion);
  }

  /**
   * Spawns authentic white dust cloud particles at Steve's feet while sprinting
   */
  private spawnSprintDustParticles(moveDir: THREE.Vector3) {
    const count = 2;
    for (let i = 0; i < count; i++) {
      const px = this.position.x + (Math.random() - 0.5) * 0.35;
      const py = this.position.y + 0.04 + Math.random() * 0.05;
      const pz = this.position.z + (Math.random() - 0.5) * 0.35;
      const vx = -moveDir.x * 0.7 + (Math.random() - 0.5) * 0.4;
      const vy = 0.35 + Math.random() * 0.45;
      const vz = -moveDir.z * 0.7 + (Math.random() - 0.5) * 0.4;

      if (this.onSpawnSprintParticle) {
        this.onSpawnSprintParticle(px, py, pz, vx, vy, vz);
        continue;
      }

      if (!this.world?.scene || typeof document === 'undefined') continue;

      if (!this.sharedSprintParticleGeo) {
        this.sharedSprintParticleGeo = new THREE.BoxGeometry(0.07, 0.07, 0.07);
      }
      if (!this.sharedSprintParticleMat) {
        this.sharedSprintParticleMat = new THREE.MeshBasicMaterial({
          color: 0xffffff,
          transparent: true,
          opacity: 0.65,
          depthWrite: false
        });
      }

      const pMesh = new THREE.Mesh(this.sharedSprintParticleGeo, this.sharedSprintParticleMat);
      pMesh.position.set(px, py, pz);
      this.sprintParticleGroup.add(pMesh);

      this.sprintParticles.push({
        mesh: pMesh,
        velocity: new THREE.Vector3(vx, vy, vz),
        age: 0,
        maxAge: 0.35 + Math.random() * 0.15,
        initialScale: 0.8 + Math.random() * 0.4
      });
    }
  }

  /**
   * Updates and decays active sprint dust cloud particles
   */
  public updateSprintParticles(dt: number) {
    if (this.sprintParticles.length === 0) return;

    for (let i = this.sprintParticles.length - 1; i >= 0; i--) {
      const p = this.sprintParticles[i];
      p.age += dt;

      if (p.age >= p.maxAge) {
        this.sprintParticleGroup.remove(p.mesh);
        if (p.mesh.geometry && p.mesh.geometry !== this.sharedSprintParticleGeo) {
          p.mesh.geometry.dispose();
        }
        if (Array.isArray(p.mesh.material)) {
          p.mesh.material.forEach(m => {
            if (m !== this.sharedSprintParticleMat) m.dispose();
          });
        } else if (p.mesh.material && p.mesh.material !== this.sharedSprintParticleMat) {
          p.mesh.material.dispose();
        }
        this.sprintParticles.splice(i, 1);
        continue;
      }

      p.mesh.position.addScaledVector(p.velocity, dt);
      p.velocity.y -= 1.4 * dt;
      p.velocity.x *= 0.95;
      p.velocity.z *= 0.95;

      const progress = p.age / p.maxAge;
      const lifeRatio = 1 - progress;
      const scale = p.initialScale * (0.3 + 0.7 * lifeRatio);
      p.mesh.scale.set(scale, scale, scale);
    }
  }

  public patchMaterials(patcher: (mat: THREE.Material) => void) {
    this.firstPersonHand.patchMaterials(patcher);
  }

  public dispose() {
    this.firstPersonHand.dispose();
    this.sharedSprintParticleGeo?.dispose();
    this.sharedSprintParticleMat?.dispose();
    this.playerModel.dispose();
    this.world.scene.remove(this.playerModel.group);
    this.world.scene.remove(this.sprintParticleGroup);
  }
}
