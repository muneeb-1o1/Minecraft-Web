import * as THREE from 'three';
import { World } from '../world/World';
import { Player } from '../player/Player';
import { DayNightCycle } from '../gameplay/DayNightCycle';
import { WeatherSystem } from '../gameplay/WeatherSystem';

export interface AtmosphereUpdateContext {
  scene: THREE.Scene;
  fogEnabled: boolean;
  world: World;
  player: Player;
  dayNight: DayNightCycle;
  weatherSystem: WeatherSystem;
  lookDir: THREE.Vector3;
}

export class AtmosphereController {
  private readonly fogSkyScratch: THREE.Color = new THREE.Color();
  private readonly fogTargetScratch: THREE.Color = new THREE.Color();
  private lastAtmosPx: number = Number.NaN;
  private lastAtmosPz: number = Number.NaN;
  private cachedSurfaceY: number = 62;
  public currentUndergroundFactor: number = 0;

  public resetUnderground(): void {
    this.currentUndergroundFactor = 0;
  }

  public resetColumnCache(): void {
    this.lastAtmosPx = Number.NaN;
    this.lastAtmosPz = Number.NaN;
  }

  public update(ctx: AtmosphereUpdateContext): void {
    const { scene, fogEnabled, world, player, dayNight, weatherSystem, lookDir } = ctx;

    if (!fogEnabled) {
      scene.fog = null;
      this.currentUndergroundFactor = 0;
      return;
    }

    if (!(scene.fog instanceof THREE.FogExp2)) {
      scene.fog = new THREE.FogExp2(0x78a7ff, 0.0065);
    }

    const fog = scene.fog as THREE.FogExp2;
    if (world.currentDimension === 'nether') {
      (fog as unknown as { userData: { isUnderwater: boolean } }).userData = { isUnderwater: false };
      fog.color.setHex(0x350808);
      fog.density = 0.022;
      this.currentUndergroundFactor = 0;
      return;
    }
    if (world.currentDimension === 'end') {
      (fog as unknown as { userData: { isUnderwater: boolean } }).userData = { isUnderwater: false };
      fog.color.setHex(0x0b0614);
      fog.density = 0.012;
      this.currentUndergroundFactor = 0;
      return;
    }
    if (player.isHeadUnderwater) {
      (fog as unknown as { userData: { isUnderwater: boolean } }).userData = { isUnderwater: true };
      fog.color.setHex(0x0a2e58);
      fog.density = 0.042;
      this.currentUndergroundFactor = 0;
      return;
    }

    (fog as unknown as { userData: { isUnderwater: boolean } }).userData = { isUnderwater: false };
    this.fogSkyScratch.copy(dayNight.getSkyColor());
    const horizonRayleigh = dayNight.getAtmosphericHorizonColor();
    const sunElev = dayNight.getSunElevation();
    if (sunElev > -0.18 && sunElev < 0.28) {
      const sunDir = dayNight.getSunDirection();
      const horizLen = Math.hypot(sunDir.x, sunDir.z);
      const lookHorizLen = Math.hypot(lookDir.x, lookDir.z);
      let azimuthFactor = 0.42;
      if (horizLen > 0.001 && lookHorizLen > 0.001) {
        const dot =
          (sunDir.x * lookDir.x + sunDir.z * lookDir.z) /
          (horizLen * lookHorizLen);
        const facingSun = Math.max(0, dot);
        azimuthFactor = 0.28 + facingSun * 0.48;
      }
      this.fogSkyScratch.lerp(horizonRayleigh, azimuthFactor);
    }
    if (weatherSystem.rainIntensity > 0.01) {
      this.fogTargetScratch.setHex(0x465160);
      this.fogSkyScratch.lerp(this.fogTargetScratch, weatherSystem.rainIntensity * 0.72);
    }

    // Subterranean cave fog blend (cached by block column coordinate)
    const px = Math.floor(player.position.x);
    const pz = Math.floor(player.position.z);
    if (px !== this.lastAtmosPx || pz !== this.lastAtmosPz) {
      this.lastAtmosPx = px;
      this.lastAtmosPz = pz;
      this.cachedSurfaceY = world.getColumnHeight(px, pz);
    }
    const depthUnderground = (this.cachedSurfaceY - 3.0) - player.position.y;
    const undergroundFactor = THREE.MathUtils.clamp(depthUnderground / 7.0, 0.0, 1.0);
    this.currentUndergroundFactor = undergroundFactor;

    if (undergroundFactor > 0.01) {
      this.fogTargetScratch.setHex(0x090b10);
      this.fogSkyScratch.lerp(this.fogTargetScratch, undergroundFactor * 0.94);
    }

    const targetFogDist = Math.max(80, world.renderDistance * 16.0);
    const horizonDensity = 1.65 / targetFogDist;
    const lightningFactor = weatherSystem.getLightningIntensity();
    const baseDensity = THREE.MathUtils.lerp(
      horizonDensity + weatherSystem.rainIntensity * 0.009,
      0.032,
      undergroundFactor
    );

    if (lightningFactor > 0.005) {
      this.fogTargetScratch.setHex(0xf2f7ff);
      this.fogSkyScratch.lerp(this.fogTargetScratch, lightningFactor * (1.0 - undergroundFactor * 0.7) * 0.92);
      fog.color.copy(this.fogSkyScratch);
      fog.density = baseDensity * (1.0 - lightningFactor * 0.45);
    } else {
      fog.color.copy(this.fogSkyScratch);
      fog.density = baseDensity;
    }

    if (undergroundFactor > 0.5) {
      scene.background = fog.color;
    } else {
      scene.background = null; // Let SkyDome render crisp sky
    }
  }
}
