import * as THREE from 'three';
import { DayNightCycle } from './DayNightCycle';
import { SoundManager } from '../audio/SoundManager';
import { World } from '../world/World';
import { Block } from '../world/BlockTypes';
import { SeededRng } from '../core/Rng';

export type WeatherType = 'clear' | 'rain' | 'thunder';

export class WeatherSystem {
  public scene: THREE.Scene;
  public sounds: SoundManager;
  public currentWeather: WeatherType = 'clear';
  public world?: World;
  public onRainSplash?: (x: number, y: number, z: number, isWater: boolean) => void;
  public rng: SeededRng;

  // Legacy property alias preserved for public API compatibility
  public get weatherType(): WeatherType {
    return this.currentWeather;
  }
  public set weatherType(type: WeatherType) {
    this.setWeather(type);
  }

  // Wind-slanted rain particle system
  private rainParticleCount = 2600;
  private rainGeometry: THREE.BufferGeometry;
  private rainMaterial: THREE.PointsMaterial;
  private rainPoints: THREE.Points;
  private rainVelocities: Float32Array;
  private rainWindOffsets: Float32Array;
  private rainFloorY: Float32Array;

  // High-altitude / cold-biome snow flake particle system
  private snowParticleCount = 900;
  private snowGeometry: THREE.BufferGeometry;
  private snowMaterial: THREE.PointsMaterial;
  private snowPoints: THREE.Points;
  private snowVelocities: Float32Array;
  private snowSeeds: Float32Array;
  private snowFloorY: Float32Array;

  // Weather state & transitions
  public rainIntensity: number = 0.0; // 0 (clear) to 1 (full storm)
  public surfaceWetness: number = 0.0; // 0 (dry) to 1 (saturated puddles)
  public windStrength: number = 1.0; // 1.0 calm breeze up to ~3.2 thunderstorm gusts
  private targetRainIntensity: number = 0.0;
  private sunAttenuation: number = 1.0; // 1.0 clear down to 0.38 storm
  private thunderTimer: number = 10;
  public lightningIntensity: number = 0.0;
  private lightningFlashTimer: number = 0.0;
  private lightningMaxDuration: number = 0.36;
  private elapsedSeconds: number = 0;
  private currentWindX: number = 2.4;
  private currentWindZ: number = 0.9;
  private activeTimeouts: Set<ReturnType<typeof setTimeout>> = new Set();

  constructor(scene: THREE.Scene, sounds: SoundManager, world?: World) {
    this.scene = scene;
    this.sounds = sounds;
    this.world = world;
    const worldSeed = (world as { generator?: { seed?: number } })?.generator?.seed ?? 2026;
    this.rng = new SeededRng((worldSeed | 0) ^ 0x57454154);

    const radius = 24;
    const height = 24;

    // 1. Wind-slanted rain particles around player
    const rainPositions = new Float32Array(this.rainParticleCount * 3);
    this.rainVelocities = new Float32Array(this.rainParticleCount);
    this.rainWindOffsets = new Float32Array(this.rainParticleCount);
    this.rainFloorY = new Float32Array(this.rainParticleCount);
    this.rainFloorY.fill(-999);

    for (let i = 0; i < this.rainParticleCount; i++) {
      rainPositions[i * 3 + 0] = (this.rng.next() - 0.5) * radius * 2;
      rainPositions[i * 3 + 1] = this.rng.next() * height;
      rainPositions[i * 3 + 2] = (this.rng.next() - 0.5) * radius * 2;
      this.rainVelocities[i] = 19.0 + this.rng.next() * 8.0;
      this.rainWindOffsets[i] = 0.8 + this.rng.next() * 0.4;
    }

    this.rainGeometry = new THREE.BufferGeometry();
    this.rainGeometry.setAttribute('position', new THREE.BufferAttribute(rainPositions, 3));

    const rainTexture = this.createRainStreakTexture();
    this.rainMaterial = new THREE.PointsMaterial({
      map: rainTexture,
      size: 0.72,
      transparent: true,
      opacity: 0.0,
      depthWrite: false,
      blending: THREE.NormalBlending
    });

    this.rainPoints = new THREE.Points(this.rainGeometry, this.rainMaterial);
    this.rainPoints.visible = false;
    this.rainPoints.frustumCulled = false;
    this.scene.add(this.rainPoints);

    // 2. Cold-biome / high-altitude snow particles
    const snowPositions = new Float32Array(this.snowParticleCount * 3);
    this.snowVelocities = new Float32Array(this.snowParticleCount);
    this.snowSeeds = new Float32Array(this.snowParticleCount);
    this.snowFloorY = new Float32Array(this.snowParticleCount);
    this.snowFloorY.fill(-999);

    for (let i = 0; i < this.snowParticleCount; i++) {
      snowPositions[i * 3 + 0] = (this.rng.next() - 0.5) * radius * 2;
      snowPositions[i * 3 + 1] = this.rng.next() * height;
      snowPositions[i * 3 + 2] = (this.rng.next() - 0.5) * radius * 2;
      this.snowVelocities[i] = 2.0 + this.rng.next() * 1.4;
      this.snowSeeds[i] = this.rng.next() * Math.PI * 2;
    }

    this.snowGeometry = new THREE.BufferGeometry();
    this.snowGeometry.setAttribute('position', new THREE.BufferAttribute(snowPositions, 3));

    const snowTexture = this.createSnowFlakeTexture();
    this.snowMaterial = new THREE.PointsMaterial({
      map: snowTexture,
      size: 0.44,
      transparent: true,
      opacity: 0.0,
      depthWrite: false,
      blending: THREE.NormalBlending
    });

    this.snowPoints = new THREE.Points(this.snowGeometry, this.snowMaterial);
    this.snowPoints.visible = false;
    this.snowPoints.frustumCulled = false;
    this.scene.add(this.snowPoints);
  }

  private createRainStreakTexture(): THREE.CanvasTexture {
    if (typeof document === 'undefined') {
      return new THREE.CanvasTexture({} as HTMLCanvasElement);
    }
    const canvas = document.createElement('canvas');
    canvas.width = 24;
    canvas.height = 48;
    const ctx = canvas.getContext('2d')!;
    ctx.clearRect(0, 0, 24, 48);

    // Slanted streak to evoke wind shear
    ctx.save();
    ctx.translate(12, 24);
    ctx.rotate(0.18);
    const grad = ctx.createLinearGradient(0, -24, 0, 24);
    grad.addColorStop(0.0, 'rgba(200, 225, 255, 0.0)');
    grad.addColorStop(0.35, 'rgba(180, 215, 255, 0.55)');
    grad.addColorStop(0.85, 'rgba(215, 240, 255, 0.92)');
    grad.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(-1.0, -21, 2, 42);
    ctx.restore();

    const tex = new THREE.CanvasTexture(canvas);
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearFilter;
    return tex;
  }

  private createSnowFlakeTexture(): THREE.CanvasTexture {
    if (typeof document === 'undefined') {
      return new THREE.CanvasTexture({} as HTMLCanvasElement);
    }
    const canvas = document.createElement('canvas');
    canvas.width = 16;
    canvas.height = 16;
    const ctx = canvas.getContext('2d')!;
    const grad = ctx.createRadialGradient(8, 8, 1, 8, 8, 8);
    grad.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
    grad.addColorStop(0.5, 'rgba(235, 246, 255, 0.78)');
    grad.addColorStop(1.0, 'rgba(220, 240, 255, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 16, 16);

    const tex = new THREE.CanvasTexture(canvas);
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearFilter;
    return tex;
  }

  public setSeed(seed: number | string): void {
    this.rng.reset(typeof seed === 'number' ? ((seed | 0) ^ 0x57454154) : `${seed}:weather`);
  }

  public setWeather(type: WeatherType) {
    this.currentWeather = type;
    if (type === 'clear') {
      this.targetRainIntensity = 0.0;
      this.sounds.stopRainSound();
      this.lightningIntensity = 0.0;
      this.lightningFlashTimer = 0.0;
    } else if (type === 'rain') {
      this.targetRainIntensity = 0.75;
      this.sounds.startRainSound(0.75);
      this.lightningIntensity = 0.0;
      this.lightningFlashTimer = 0.0;
    } else if (type === 'thunder') {
      this.targetRainIntensity = 1.0;
      this.sounds.startRainSound(1.0);
      this.thunderTimer = 2.5 + this.rng.next() * 4.0;
      this.triggerLightning(true);
    }
  }

  public triggerLightning(forceImmediateThunder: boolean = false) {
    this.lightningFlashTimer = this.lightningMaxDuration;
    this.lightningIntensity = 1.0;

    const isClose = forceImmediateThunder || this.rng.next() < 0.45;
    const delayMs = isClose ? (25 + this.rng.next() * 60) : (180 + this.rng.next() * 550);

    const timer = setTimeout(() => {
      this.activeTimeouts.delete(timer);
      this.sounds.playThunderSound();
    }, delayMs);
    this.activeTimeouts.add(timer);
  }

  public getLightningIntensity(): number {
    return this.lightningIntensity;
  }

  public isLightningActive(): boolean {
    return this.lightningIntensity > 0.01;
  }

  /**
   * Returns light attenuation factor in [0.38, 1.0] so DayNightCycle modulates
   * sun/ambient illumination smoothly across both daytime and midnight without
   * overwriting sunLight.intensity directly.
   */
  public getSunAttenuation(): number {
    return this.sunAttenuation;
  }

  public getSurfaceWetness(): number {
    return this.surfaceWetness;
  }

  public getWindStrength(): number {
    return this.windStrength;
  }

  public update(
    dt: number,
    playerPos: THREE.Vector3,
    dayNight: DayNightCycle,
    isColdOrHighAltitude: boolean = false
  ) {
    this.elapsedSeconds += dt;

    // Smoothly interpolate rain intensity
    if (Math.abs(this.rainIntensity - this.targetRainIntensity) > 0.004) {
      this.rainIntensity = THREE.MathUtils.lerp(
        this.rainIntensity,
        this.targetRainIntensity,
        Math.min(1.0, dt * 1.6)
      );
    } else {
      this.rainIntensity = this.targetRainIntensity;
    }

    // Store sun attenuation smoothly (1.0 clear -> 0.38 severe thunderstorm)
    this.sunAttenuation = THREE.MathUtils.clamp(1.0 - this.rainIntensity * 0.62, 0.38, 1.0);

    const isPrecipitating = this.rainIntensity > 0.004;
    const showSnowCold = isColdOrHighAltitude || playerPos.y >= 78;

    // Accumulate surface wetness during liquid rain and dry gradually when rain stops (including clear weather)
    if (isPrecipitating && !showSnowCold) {
      this.surfaceWetness = Math.min(1.0, this.surfaceWetness + dt * 0.11 * Math.max(0.35, this.rainIntensity));
    } else {
      this.surfaceWetness = Math.max(0.0, this.surfaceWetness - dt * 0.045);
    }

    // Dynamic breeze -> thunderstorm gusting wind multiplier
    const surgeWave =
      0.5 +
      0.32 * Math.sin(this.elapsedSeconds * 0.62) +
      0.18 * Math.cos(this.elapsedSeconds * 1.43);
    const targetWind = !isPrecipitating
      ? 1.0 + surgeWave * 0.24
      : this.currentWeather === 'thunder'
        ? 1.85 + surgeWave * 1.35 * this.rainIntensity
        : 1.25 + surgeWave * 0.85 * this.rainIntensity;
    const windLerp = Math.min(1.0, dt * 2.5);
    this.windStrength += (THREE.MathUtils.clamp(targetWind, 0.85, 3.2) - this.windStrength) * windLerp;

    // Height-based & storm-intensity rain audio attenuation
    if (!isPrecipitating) {
      this.rainPoints.visible = false;
      this.snowPoints.visible = false;
      this.sounds.setRainIntensity(0.0);
      this.lightningIntensity = 0.0;
      dayNight.setLightningFlash(0.0);
      return;
    }

    if (this.rainIntensity > 0.02) {
      const altitudeMuffle = playerPos.y < 28 ? 0.35 : 1.0;
      const snowMuffle = isColdOrHighAltitude ? 0.35 : 1.0;
      this.sounds.setRainIntensity(this.rainIntensity * altitudeMuffle * snowMuffle);
    } else {
      this.sounds.setRainIntensity(0.0);
    }

    const showSnow = showSnowCold;
    const showRain = !showSnow;

    this.rainPoints.visible = showRain;
    this.snowPoints.visible = showSnow;

    const radius = 24;
    const height = 24;
    const originY = playerPos.y - 4;
    const worldRef = this.world;

    if (isPrecipitating) {
      // Dynamic gusting wind shear
      const windMult = this.currentWeather === 'thunder' ? 1.65 : 1.0;
      this.currentWindX = (2.6 + Math.sin(this.elapsedSeconds * 0.45) * 1.1) * windMult;
      this.currentWindZ = (0.8 + Math.cos(this.elapsedSeconds * 0.32) * 0.6) * windMult;

      if (showRain) {
        this.rainMaterial.opacity = this.rainIntensity * 0.56;
        this.rainPoints.position.set(playerPos.x, originY, playerPos.z);

        const posAttr = this.rainGeometry.attributes.position as THREE.BufferAttribute;
        const positions = posAttr.array as Float32Array;
        let splashBudget = 4;

        for (let i = 0; i < this.rainParticleCount; i++) {
          const idx = i * 3;
          const windScale = this.rainWindOffsets[i];
          positions[idx + 1] -= this.rainVelocities[i] * dt;
          positions[idx + 0] += this.currentWindX * windScale * dt;
          positions[idx + 2] += this.currentWindZ * windScale * dt;

          const worldY = originY + positions[idx + 1];
          const hitRoofOrFloor = worldRef && this.rainFloorY[i] > -900 && worldY <= this.rainFloorY[i];

          if (positions[idx + 1] < -2 || hitRoofOrFloor) {
            if (hitRoofOrFloor && splashBudget > 0 && worldRef && this.onRainSplash && this.rng.next() < 0.25) {
              const wx = playerPos.x + positions[idx + 0];
              const wz = playerPos.z + positions[idx + 2];
              const hitBlock = worldRef.getBlock(Math.floor(wx), Math.floor(this.rainFloorY[i] - 0.1), Math.floor(wz));
              const isWater = hitBlock === Block.WATER;
              if (isWater || this.rng.next() < 0.35) {
                this.onRainSplash(wx, this.rainFloorY[i] + 0.05, wz, isWater);
                splashBudget--;
              }
            }

            const rx = (this.rng.next() - 0.5) * radius * 2;
            const rz = (this.rng.next() - 0.5) * radius * 2;
            positions[idx + 0] = rx;
            positions[idx + 1] = height;
            positions[idx + 2] = rz;
            if (worldRef) {
              const colH = worldRef.getColumnHeight(playerPos.x + rx, playerPos.z + rz);
              const waterCheck = worldRef.getBlock(Math.floor(playerPos.x + rx), 48, Math.floor(playerPos.z + rz)) === Block.WATER ? 48 : colH;
              this.rainFloorY[i] = Math.max(colH, waterCheck) + 1.0;
            }
          } else {
            if (positions[idx + 0] > radius) positions[idx + 0] -= radius * 2;
            else if (positions[idx + 0] < -radius) positions[idx + 0] += radius * 2;
            if (positions[idx + 2] > radius) positions[idx + 2] -= radius * 2;
            else if (positions[idx + 2] < -radius) positions[idx + 2] += radius * 2;
          }
        }
        posAttr.needsUpdate = true;
      }

      if (showSnow) {
        this.snowMaterial.opacity = this.rainIntensity * 0.85;
        this.snowPoints.position.set(playerPos.x, originY, playerPos.z);

        const posAttr = this.snowGeometry.attributes.position as THREE.BufferAttribute;
        const positions = posAttr.array as Float32Array;

        for (let i = 0; i < this.snowParticleCount; i++) {
          const idx = i * 3;
          const phase = this.elapsedSeconds * 1.8 + this.snowSeeds[i];
          positions[idx + 1] -= this.snowVelocities[i] * dt;
          positions[idx + 0] += (this.currentWindX * 0.35 + Math.sin(phase) * 0.9) * dt;
          positions[idx + 2] += (this.currentWindZ * 0.35 + Math.cos(phase * 0.8) * 0.9) * dt;

          const worldY = originY + positions[idx + 1];
          const hitFloor = worldRef && this.snowFloorY[i] > -900 && worldY <= this.snowFloorY[i];

          if (positions[idx + 1] < -2 || hitFloor) {
            const sx = (this.rng.next() - 0.5) * radius * 2;
            const sz = (this.rng.next() - 0.5) * radius * 2;
            positions[idx + 0] = sx;
            positions[idx + 1] = height;
            positions[idx + 2] = sz;
            if (worldRef) {
              this.snowFloorY[i] = worldRef.getColumnHeight(playerPos.x + sx, playerPos.z + sz) + 1.0;
            }
          }
        }
        posAttr.needsUpdate = true;
      }

      // Thunderstorm lightning strikes
      if (this.currentWeather === 'thunder') {
        this.thunderTimer -= dt;
        if (this.thunderTimer <= 0) {
          this.thunderTimer = 6 + this.rng.next() * 12;
          this.triggerLightning();
        }
      }

      // Multi-stroke lightning flash decay simulation
      if (this.lightningFlashTimer > 0) {
        this.lightningFlashTimer -= dt;
        const t = Math.max(0, this.lightningFlashTimer / this.lightningMaxDuration);

        // Triple-flicker realistic leader + return stroke + rebound flash
        let flash = 0;
        if (t > 0.68) {
          flash = Math.pow((t - 0.68) / 0.32, 0.5);
        } else if (t > 0.42) {
          flash = Math.sin(((t - 0.42) / 0.26) * Math.PI) * 0.85;
        } else {
          flash = Math.sin((t / 0.42) * Math.PI) * 0.48;
        }

        this.lightningIntensity = Math.max(0, Math.min(1, flash));
        dayNight.setLightningFlash(this.lightningIntensity);
      } else {
        this.lightningIntensity = 0.0;
        dayNight.setLightningFlash(0.0);
      }
    } else {
      this.lightningIntensity = 0.0;
      dayNight.setLightningFlash(0.0);
    }
  }

  public dispose() {
    for (const timer of this.activeTimeouts) {
      clearTimeout(timer);
    }
    this.activeTimeouts.clear();
    this.sounds.stopRainSound();

    this.scene.remove(this.rainPoints);
    this.rainGeometry.dispose();
    this.rainMaterial.map?.dispose();
    this.rainMaterial.dispose();

    this.scene.remove(this.snowPoints);
    this.snowGeometry.dispose();
    this.snowMaterial.map?.dispose();
    this.snowMaterial.dispose();
  }
}
