import * as THREE from 'three';
import { World } from '../world/World';
import { AABB } from './AABB';
import { Controls } from './Controls';
import { SoundManager } from '../audio/SoundManager';
import { Block, SoundGroup, BLOCK_DEFS, ItemId, ITEM_DEFS } from '../world/BlockTypes';
import { TextureAtlas } from '../textures/TextureAtlas';
import { FACES } from '../world/Chunk';
import { Inventory, ItemStack } from '../gameplay/Inventory';
import { PlayerModel } from './PlayerModel';
import type { BoatEntity } from '../entities/BoatEntity';
import type { MinecartEntity } from '../entities/MinecartEntity';

export enum CameraPerspective {
  FIRST_PERSON = 0,
  THIRD_PERSON_BACK = 1,
  THIRD_PERSON_FRONT = 2,
  THIRD_PERSON_ISOMETRIC = 3
}

export type MountedVehicle = BoatEntity | MinecartEntity;

export const WORLD_SEA_LEVEL = 48;
export const WORLD_CHUNK_HEIGHT = 128;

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
  public isChargingBow: boolean = false;
  public bowCharge: number = 0;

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

  // Fall damage
  private fallDistance: number = 0;
  private highestFallY: number = 0;

  // Bobbing, look-inertia sway, equip pop & swing animation
  private bobTimer: number = 0;
  public swingProgress: number = 0;
  public isSwinging: boolean = false;
  private swayX: number = 0;
  private swayY: number = 0;
  private equipPopProgress: number = 1.0;

  // First-person held item 3D mesh
  public handContainer: THREE.Group;
  public heldItemMesh: THREE.Object3D | null = null;
  public handTorchLight: THREE.PointLight;
  public currentHeldItemId: number = 0;
  private currentHeldEnchanted: boolean = false;
  private heldExtrudedMat: THREE.MeshStandardMaterial;
  private heldEnchantedMat: THREE.MeshStandardMaterial;
  private enchantShimmerTime: number = 0;

  // Vehicle mounting (boat, minecart)
  public mountedVehicle: MountedVehicle | null = null;

  private lavaTimer: number = 0;

  // Audio footsteps
  private stepDistance: number = 0;

  // Camera FOV Sprint Lerping
  public baseFov: number = 75;
  public targetFov: number = 75;

  // Sprint cloud particles
  public sprintParticleGroup: THREE.Group;
  private sprintParticleTimer: number = 0;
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
  private readonly _camEuler = new THREE.Euler(0, 0, 0, 'YXZ');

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

    this.aabb = new AABB();
    this.updateAABB();

    // Initialize base camera FOV
    if (this.camera) {
      this.baseFov = this.camera.fov;
      this.targetFov = this.camera.fov;
    }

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

    // Sprint cloud particle group added to scene
    this.sprintParticleGroup = new THREE.Group();
    if (this.world?.scene) {
      this.world.scene.add(this.sprintParticleGroup);
    }

    // Held item setup attached to camera
    this.handContainer = new THREE.Group();
    this.handContainer.position.set(0.35, -0.35, -0.55);
    this.camera.add(this.handContainer);

    // Dynamic hand-held torch lighting
    this.handTorchLight = new THREE.PointLight(0xffaa44, 1.4, 16);
    this.handTorchLight.visible = false;
    this.handContainer.add(this.handTorchLight);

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

  public setRespawnPoint(pos: THREE.Vector3) {
    this.respawnPoint = pos.clone();
  }

  public setPosition(x: number, y: number, z: number) {
    this.position.set(x, y, z);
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
    const rawDt = Math.min(deltaTime, 0.1);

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

      this.camera.rotation.order = 'YXZ';
      this.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
    }

    // 2. Fixed-timestep physics sub-stepping loop (60 Hz)
    const FIXED_DT = 1 / 60;
    let accumulator = rawDt;
    let lastMoveDir = this._moveDir;
    while (accumulator >= FIXED_DT) {
      lastMoveDir = this.physicsStep(FIXED_DT);
      accumulator -= FIXED_DT;
    }
    if (accumulator > 0.001) {
      lastMoveDir = this.physicsStep(accumulator);
    }

    // 3. Camera Bobbing, Step Smoothness, Perspectives, and 3D Player Model
    this.updateCamera(rawDt, lastMoveDir);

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
  }

  private physicsStep(dt: number): THREE.Vector3 {
    // Handle mounted vehicle state (Boat / Minecart)
    if (this.mountedVehicle) {
      if (!this.mountedVehicle.isAlive) {
        this.mountedVehicle = null;
      } else {
        const wantsDismount =
          this.controls.isKeyDown('ShiftLeft') ||
          this.controls.isKeyDown('ShiftRight') ||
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

    // Underwater visual effect toggle
    if (typeof document !== 'undefined') {
      const waterOverlay = document.getElementById('water-overlay');
      if (waterOverlay) {
        if (this.isHeadUnderwater) waterOverlay.classList.remove('hidden');
        else waterOverlay.classList.add('hidden');
      }
    }

    // 2. Movement input & sprinting (keyboard + analog virtual joystick)
    const fwdRaw =
      (this.controls.isKeyDown('KeyW') ? 1 : 0) -
      (this.controls.isKeyDown('KeyS') ? 1 : 0) +
      (this.controls.moveAxisY || 0);
    const strafeRaw =
      (this.controls.isKeyDown('KeyD') ? 1 : 0) -
      (this.controls.isKeyDown('KeyA') ? 1 : 0) +
      (this.controls.moveAxisX || 0);
    const fwd = Math.max(-1, Math.min(1, fwdRaw));
    const strafe = Math.max(-1, Math.min(1, strafeRaw));

    const movingForward = fwd > 0.15;
    const horizSpeedSq = this.velocity.x * this.velocity.x + this.velocity.z * this.velocity.z;
    this.isSneaking =
      this.controls.isKeyDown('ShiftLeft') ||
      this.controls.isKeyDown('ShiftRight') ||
      Boolean(this.controls.virtualSneak);

    const keySprint =
      this.controls.isKeyDown('ControlLeft') ||
      this.controls.isKeyDown('ControlRight');
    const virtualSprint = Boolean(this.controls.virtualSprint);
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

    // 3. Handle Flying vs Standard Gravity
    if (this.isFlying) {
      this.velocity.x = moveDir.x * baseSpeed;
      this.velocity.z = moveDir.z * baseSpeed;
      this.velocity.y = 0;

      if (this.controls.isKeyDown('Space')) this.velocity.y = baseSpeed * 0.8;
      if (this.isSneaking) this.velocity.y = -baseSpeed * 0.8;

      this.position.x += this.velocity.x * dt;
      this.position.y = Math.max(-2, Math.min(WORLD_CHUNK_HEIGHT + 32, this.position.y + this.velocity.y * dt));
      this.position.z += this.velocity.z * dt;
      this.updateAABB();
      this.highestFallY = this.position.y;
      this.fallDistance = 0;
    } else {
      const accel = this.onGround ? 12.0 : 3.0;
      this.velocity.x = THREE.MathUtils.lerp(this.velocity.x, moveDir.x * baseSpeed, accel * dt);
      this.velocity.z = THREE.MathUtils.lerp(this.velocity.z, moveDir.z * baseSpeed, accel * dt);

      if (this.isInWater) {
        this.highestFallY = this.position.y;
        this.fallDistance = 0;

        if (this.world.fluidSimulator) {
          const flow = this.world.fluidSimulator.getFlowVector(
            this.position.x,
            this.position.y + 0.4,
            this.position.z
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

        if (this.controls.isKeyDown('Space')) {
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
            this.position.z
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

        if (this.controls.isKeyDown('Space')) {
          this.velocity.y = 2.0;
        } else if (this.isSneaking) {
          this.velocity.y = -2.0;
        } else {
          this.velocity.y = Math.max(-1.0, this.velocity.y - 5.0 * dt);
        }

        this.velocity.x = THREE.MathUtils.lerp(this.velocity.x, moveDir.x * baseSpeed * 0.4, 8.0 * dt);
        this.velocity.z = THREE.MathUtils.lerp(this.velocity.z, moveDir.z * baseSpeed * 0.4, 8.0 * dt);
      } else {
        this.velocity.y -= 28.0 * dt;

        if (this.onGround && this.controls.isKeyDown('Space')) {
          this.velocity.y = 8.6;
          this.onGround = false;
        }
      }

      if (this.velocity.y < 0 && !this.isInWater && !inLava) {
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

      // Landing and Fall damage
      if (col.onGround) {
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

      this.onGround = col.onGround;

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

  private updateCamera(dt: number, moveDir: THREE.Vector3) {
    // Smoothly decay auto-step visual offset back to 0 so climbing 1-block hills feels silky-smooth
    if (Math.abs(this.stepVisualOffset) > 0.001) {
      this.stepVisualOffset = THREE.MathUtils.lerp(this.stepVisualOffset, 0, Math.min(1.0, 18.0 * dt));
    } else {
      this.stepVisualOffset = 0;
    }

    // Smoothly lerp camera FOV (+8 degrees) while sprinting forward
    const activeForward = moveDir.lengthSq() > 0.01 || this.controls.isKeyDown('KeyW');
    this.targetFov = (this.isSprinting && activeForward)
      ? this.baseFov + 8
      : this.baseFov;

    if (this.camera && Math.abs(this.camera.fov - this.targetFov) > 0.01) {
      this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, this.targetFov, Math.min(1.0, 10.0 * dt));
      this.camera.updateProjectionMatrix();
    }

    const eyeOffset = this.isSneaking ? Player.SNEAK_EYE_HEIGHT : Player.EYE_HEIGHT;
    let bobY = 0;
    let bobLateral = 0;

    const right = this._camRight.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw)).normalize();

    if (this.onGround && moveDir.lengthSq() > 0 && !this.isFlying && !this.mountedVehicle) {
      const bobFreq = this.isSprinting ? 14 : 10;
      this.bobTimer += dt * bobFreq;
      bobY = Math.sin(this.bobTimer) * 0.04;
      bobLateral = Math.cos(this.bobTimer * 0.5) * 0.025;
    } else {
      this.bobTimer = 0;
    }

    const eyeBase = this._eyeBase.copy(this.position);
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
      const hit = this.world.raycast(eyeBase, backDir, targetDist + 0.3);
      if (hit.hit) {
        desiredDist = Math.max(0.6, hit.distance - 0.25);
      }

      const lerpSpeed = desiredDist < this.currentBackCamDist ? 22.0 : 8.0;
      this.currentBackCamDist = THREE.MathUtils.lerp(this.currentBackCamDist, desiredDist, Math.min(1.0, lerpSpeed * dt));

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
      const hit = this.world.raycast(eyeBase, frontDir, targetDist + 0.3);
      if (hit.hit) {
        desiredDist = Math.max(0.6, hit.distance - 0.25);
      }

      const lerpSpeed = desiredDist < this.currentFrontCamDist ? 22.0 : 8.0;
      this.currentFrontCamDist = THREE.MathUtils.lerp(this.currentFrontCamDist, desiredDist, Math.min(1.0, lerpSpeed * dt));

      const camPos = this._camPos.copy(eyeBase).addScaledVector(frontDir, this.currentFrontCamDist);
      this.camera.position.copy(camPos);
      this._lookTarget.copy(eyeBase);
      this._lookTarget.y -= 0.1;
      this.camera.lookAt(this._lookTarget);
    } else {
      this.handContainer.visible = false;
      this.playerModel.group.visible = true;

      this.isoDistance = THREE.MathUtils.lerp(this.isoDistance, this.targetIsoDistance, Math.min(1.0, 10.0 * dt));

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

      const hit = this.world.raycast(eyeBase, orbitDir, targetDist + 0.3);
      if (hit.hit) {
        targetDist = Math.max(1.5, hit.distance - 0.3);
      }

      const camPos = this._camPos.copy(eyeBase).addScaledVector(orbitDir, targetDist);
      this.camera.position.copy(camPos);
      this._lookTarget.copy(eyeBase);
      this._lookTarget.y -= 0.2;
      this.camera.lookAt(this._lookTarget);
    }

    // Update 3D player model when in third-person
    if (this.perspective !== CameraPerspective.FIRST_PERSON) {
      this.playerModel.group.position.copy(this.position);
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

  // Check if an ItemStack has enchantments (supports both array format and legacy flags)
  private isStackEnchanted(stack: ItemStack | null | undefined): boolean {
    if (!stack) return false;
    const s = stack as ItemStack & { enchantments?: { type: string; level: number }[]; enchanted?: boolean; enchantment?: string };
    return Boolean((s.enchantments && s.enchantments.length > 0) || s.enchanted || s.enchantment);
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
  public takeDamage(amount: number) {
    if (this.gameMode === 'creative') return;

    const defense = this.inventory?.getArmorDefense() || 0;
    const armorReduction = Math.min(20, defense) * 0.04;
    const protLevel = this.getArmorProtectionLevel();
    const protReduction = Math.min(0.64, protLevel * 0.04);

    let finalDamage = amount * (1 - armorReduction) * (1 - protReduction);
    finalDamage = Math.max(0.5, finalDamage);

    this.health = Math.max(0, this.health - finalDamage);
    this.damageArmorWithUnbreaking();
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
    if (!this.isSwinging) {
      this.isSwinging = true;
      this.swingProgress = 0;
    }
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

  private disposeHeldMesh() {
    if (!this.heldItemMesh) return;
    this.handContainer.remove(this.heldItemMesh);
    const sharedMats = new Set<THREE.Material>([
      this.world.terrainMaterial,
      this.heldExtrudedMat,
      this.heldEnchantedMat
    ]);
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
  public setHeldItem(itemId: number, heldStack?: ItemStack | null) {
    const stack = heldStack !== undefined ? heldStack : this.inventory?.getSelectedItem();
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

    // Toggle dynamic hand-held lighting (Torch, Glowstone, Sea Lantern, Lava, Campfire, Lantern)
    if (this.handTorchLight) {
      if (itemId === Block.TORCH || itemId === Block.LANTERN || itemId === Block.CAMPFIRE) {
        this.handTorchLight.color.setHex(0xffaa44);
        this.handTorchLight.intensity = 1.8;
        this.handTorchLight.distance = 18;
        this.handTorchLight.visible = true;
      } else if (itemId === Block.GLOWSTONE) {
        this.handTorchLight.color.setHex(0xffea55);
        this.handTorchLight.intensity = 2.0;
        this.handTorchLight.distance = 20;
        this.handTorchLight.visible = true;
      } else if (itemId === Block.SEA_LANTERN) {
        this.handTorchLight.color.setHex(0x88eeff);
        this.handTorchLight.intensity = 2.0;
        this.handTorchLight.distance = 20;
        this.handTorchLight.visible = true;
      } else if (itemId === Block.LAVA || itemId === ItemId.LAVA_BUCKET) {
        this.handTorchLight.color.setHex(0xff5511);
        this.handTorchLight.intensity = 2.2;
        this.handTorchLight.distance = 18;
        this.handTorchLight.visible = true;
      } else {
        this.handTorchLight.visible = false;
      }
    }

    if (itemId === Block.AIR || itemId === 0) {
      // Empty Steve arm
      const armGroup = new THREE.Group();
      const armGeo = new THREE.BoxGeometry(0.12, 0.35, 0.12);
      const armMat = new THREE.MeshLambertMaterial({ color: 0xc68642 });
      const arm = new THREE.Mesh(armGeo, armMat);
      arm.position.set(0, -0.05, 0);
      armGroup.add(arm);

      // Sleeve cuff
      const sleeveGeo = new THREE.BoxGeometry(0.125, 0.12, 0.125);
      const sleeveMat = new THREE.MeshLambertMaterial({ color: 0x007f99 });
      const sleeve = new THREE.Mesh(sleeveGeo, sleeveMat);
      sleeve.position.set(0, -0.16, 0);
      armGroup.add(sleeve);

      armGroup.rotation.set(Math.PI / 6, -Math.PI / 8, -Math.PI / 10);
      this.heldItemMesh = armGroup;
      this.handContainer.add(this.heldItemMesh);
      return;
    }

    // Torch 3D model
    if (itemId === Block.TORCH) {
      const torchGroup = new THREE.Group();
      const stickGeo = new THREE.BoxGeometry(0.034, 0.26, 0.034);
      const stickMat = new THREE.MeshLambertMaterial({ color: 0x6e4e2a });
      const stick = new THREE.Mesh(stickGeo, stickMat);
      stick.position.y = -0.02;
      torchGroup.add(stick);

      const headGeo = new THREE.BoxGeometry(0.042, 0.065, 0.042);
      const headMat = new THREE.MeshStandardMaterial({
        color: 0xffcc33,
        emissive: 0xff8800,
        emissiveIntensity: 1.8,
        roughness: 0.1
      });
      const head = new THREE.Mesh(headGeo, headMat);
      head.position.y = 0.12;
      torchGroup.add(head);

      torchGroup.rotation.set(Math.PI / 5, -Math.PI / 10, -Math.PI / 12);
      this.heldItemMesh = torchGroup;
      this.handContainer.add(this.heldItemMesh);
      return;
    }

    // 3D Pixel-Extruded Non-Block Items (Tools, Swords, Bows, Potions, Buckets, Food, Gems, Armor, Boats, Minecarts)
    const extrudedGeo = this.atlas.buildExtrudedItemGeometry(itemId);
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
    const blockDef = BLOCK_DEFS[itemId];
    if (blockDef) {
      const blockGeo = this.createVoxelBlockGeometry(itemId);
      let mat: THREE.Material = this.world.terrainMaterial;
      if (isEnchanted) {
        mat = new THREE.MeshStandardMaterial({
          map: this.atlas.texture,
          vertexColors: true,
          roughness: 0.7,
          metalness: 0.2,
          emissive: new THREE.Color(0x9b4dff),
          emissiveIntensity: 0.35
        });
      }
      this.heldItemMesh = new THREE.Mesh(blockGeo, mat);
      this.heldItemMesh.position.set(0, 0, 0);
      this.heldItemMesh.rotation.set(0.35, 0.75, -0.15);
      this.handContainer.add(this.heldItemMesh);
    } else {
      // Fallback voxel cube
      const itemGeo = new THREE.BoxGeometry(0.12, 0.12, 0.12);
      const itemMat = new THREE.MeshLambertMaterial({ color: 0xcccccc });
      this.heldItemMesh = new THREE.Mesh(itemGeo, itemMat);
      this.heldItemMesh.rotation.set(Math.PI / 6, Math.PI / 4, 0);
      this.handContainer.add(this.heldItemMesh);
    }
  }

  private updateHeldItem(dt: number) {
    // Check if held item's enchantment state changed dynamically (e.g. enchanted on table)
    const selected = this.inventory?.getSelectedItem();
    const isEnch = this.isStackEnchanted(selected);
    if (selected && selected.id === this.currentHeldItemId && isEnch !== this.currentHeldEnchanted) {
      this.setHeldItem(selected.id, selected);
    }

    if (this.isSwinging) {
      this.swingProgress += dt * 7.5;
      if (this.swingProgress >= 1.0) {
        this.swingProgress = 0;
        this.isSwinging = false;
      }
    }

    // Decay look-inertia sway smoothly back to center
    const swayDecay = Math.min(1.0, dt * 12.0);
    this.swayX = THREE.MathUtils.lerp(this.swayX, 0, swayDecay);
    this.swayY = THREE.MathUtils.lerp(this.swayY, 0, swayDecay);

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
      const bobX = Math.cos(this.bobTimer * 0.5) * 0.022;
      const bobY = Math.abs(Math.sin(this.bobTimer)) * 0.025;
      this.handContainer.position.set(
        0.35 + bobX + this.swayX,
        -0.35 + bobY + this.swayY + equipDropY,
        -0.55
      );
    }
  }

  /**
   * Spawns authentic white dust cloud particles at Steve's feet while sprinting
   */
  private spawnSprintDustParticles(moveDir: THREE.Vector3) {
    if (!this.world?.scene || typeof document === 'undefined') return;

    const count = 2;
    for (let i = 0; i < count; i++) {
      const pGeo = new THREE.BoxGeometry(0.07, 0.07, 0.07);
      const pMat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.75,
        depthWrite: false
      });
      const pMesh = new THREE.Mesh(pGeo, pMat);

      const px = this.position.x + (Math.random() - 0.5) * 0.35;
      const py = this.position.y + 0.04 + Math.random() * 0.05;
      const pz = this.position.z + (Math.random() - 0.5) * 0.35;
      pMesh.position.set(px, py, pz);

      this.sprintParticleGroup.add(pMesh);

      const vx = -moveDir.x * 0.7 + (Math.random() - 0.5) * 0.4;
      const vy = 0.35 + Math.random() * 0.45;
      const vz = -moveDir.z * 0.7 + (Math.random() - 0.5) * 0.4;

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
        p.mesh.geometry.dispose();
        if (Array.isArray(p.mesh.material)) {
          p.mesh.material.forEach(m => m.dispose());
        } else {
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

      const mat = p.mesh.material as THREE.MeshBasicMaterial;
      if (mat) {
        mat.opacity = 0.75 * lifeRatio;
      }
    }
  }

  public dispose() {
    this.disposeHeldMesh();
    this.heldExtrudedMat.dispose();
    this.heldEnchantedMat.dispose();
    this.playerModel.dispose();
    this.world.scene.remove(this.playerModel.group);
    this.world.scene.remove(this.sprintParticleGroup);
  }
}
