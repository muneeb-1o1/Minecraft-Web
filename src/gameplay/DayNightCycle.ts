import * as THREE from 'three';
import { SkyDome, SkyDimension } from '../shaders/SkyDome';

export type CloudQuality = 'fancy' | 'fast' | 'off';

export const MOON_PHASE_NAMES = [
  'New Moon',
  'Waxing Crescent',
  'First Quarter',
  'Waxing Gibbous',
  'Full Moon',
  'Waning Gibbous',
  'Third Quarter',
  'Waning Crescent'
] as const;

export type MoonPhaseName = typeof MOON_PHASE_NAMES[number];

const CELESTIAL_RADIUS = 560;
const SUN_LIGHT_DISTANCE = 150;

export class DayNightCycle {
  public scene: THREE.Scene;
  public sunLight: THREE.DirectionalLight;
  public ambientLight: THREE.AmbientLight;
  public hemisphereLight: THREE.HemisphereLight;

  // Custom atmospheric scattering SkyDome
  public skyDome: SkyDome | null = null;

  // Sun and Moon visual meshes
  public sunMesh: THREE.Mesh;
  public sunGlowMesh: THREE.Mesh;
  public moonMesh: THREE.Mesh;
  public moonGlowMesh: THREE.Mesh;
  public celestialGroup: THREE.Group;

  // Moon phase management (8 authentic lunar phases)
  public dayCount: number = 0;
  public accumulatedTicks: number = 6000;
  public currentMoonPhase: number = 4; // Default Full Moon
  public moonTextures: THREE.CanvasTexture[] = [];
  public lightningFlashFactor: number = 0;

  // Stars fallback (SkyDome renders GPU stars + Milky Way; kept for API compatibility)
  public stars: THREE.Points;

  // Multi-layered Lit 3D Clouds & SkyDome Realistic Cloud Toggle
  public cloudsGroup: THREE.Group;
  public volumetricCloudMesh: THREE.Mesh | null = null;
  public volumetricCloudUpperMesh: THREE.Mesh | null = null;
  public flatCloudMesh: THREE.Mesh | null = null;
  public cloudQuality: CloudQuality = 'fancy';
  public cloudSteps: number = 6;
  public realisticSkyClouds: boolean = true;
  public cloudBaseY: number = 104;
  private cloudsMeshDirty: boolean = true;
  private cloudOffset: THREE.Vector2 = new THREE.Vector2(0, 0);
  private cloudMaterials: THREE.Material[] = [];
  private cloudShaderUniforms = {
    uSunDir: { value: new THREE.Vector3(0, 1, 0) },
    uSunColor: { value: new THREE.Color(0xfffaea) },
    uCloudTint: { value: new THREE.Color(0xffffff) },
    uNightFactor: { value: 0.0 },
    uRainFactor: { value: 0.0 }
  };

  // Time of day: 0 to 24000 ticks
  // 0 = sunrise, 6000 = noon, 12000 = sunset, 18000 = midnight
  public time: number = 6000;
  public dayDurationSeconds: number = 1200; // 20 minutes default full day
  public fastNights: boolean = true; // Night passes ~4x faster than daytime
  public isTimeAdvancing: boolean = true;
  public currentSkyColor: THREE.Color = new THREE.Color(0x71a5f5);
  public isNightVisionActive: boolean = false;

  // RTX and Lighting settings
  public shadowResolution: number = 2048;
  public shadowFrustumHalf: number = 44;
  public csmEnabled: boolean = false;
  public farShadowCamera: THREE.OrthographicCamera = new THREE.OrthographicCamera(-88, 88, 88, -88, 10, 340);
  public farShadowTarget: THREE.WebGLRenderTarget | null = null;
  public farShadowMatrix: THREE.Matrix4 = new THREE.Matrix4();
  private farDepthMaterial: THREE.MeshBasicMaterial | null = null;
  private lastFarCascadePos: THREE.Vector3 = new THREE.Vector3(1e9, 1e9, 1e9);
  private lastFarCascadeTicks: number = -999;
  private farCascadeDirty: boolean = true;

  // Internal reusable math state (zero per-frame allocations)
  private sunDir: THREE.Vector3 = new THREE.Vector3(0, 1, 0);
  private moonDir: THREE.Vector3 = new THREE.Vector3(0, -1, 0);
  private sunWorldPos: THREE.Vector3 = new THREE.Vector3(0, CELESTIAL_RADIUS, 0);
  private sunColor: THREE.Color = new THREE.Color(0xfffaea);
  private zenithColor: THREE.Color = new THREE.Color(0x3a7be0);
  private horizonColor: THREE.Color = new THREE.Color(0x9bc8ff);
  private tempSkyColor: THREE.Color = new THREE.Color(0x71a5f5);
  private tempCloudTint: THREE.Color = new THREE.Color(0xffffff);
  private tempColorA: THREE.Color = new THREE.Color();
  private tempColorB: THREE.Color = new THREE.Color();
  private sunPosOut: THREE.Vector3 = new THREE.Vector3();
  private sunDirOut: THREE.Vector3 = new THREE.Vector3();
  private sunColorOut: THREE.Color = new THREE.Color();
  private horizonColorOut: THREE.Color = new THREE.Color();
  private zenithColorOut: THREE.Color = new THREE.Color();
  private rayleighColorOut: THREE.Color = new THREE.Color();
  private cloudOffsetOut: THREE.Vector2 = new THREE.Vector2();
  private tempVecA: THREE.Vector3 = new THREE.Vector3();
  private tempVecB: THREE.Vector3 = new THREE.Vector3();
  private tempRight: THREE.Vector3 = new THREE.Vector3();
  private tempUp: THREE.Vector3 = new THREE.Vector3();
  private elapsedSeconds: number = 0;
  private rainAttenuation: number = 1.0;

  public getSkyColor(): THREE.Color {
    return this.currentSkyColor;
  }

  public getTime(): number {
    return this.time;
  }

  public setTime(t: number) {
    this.time = ((t % 24000) + 24000) % 24000;
    this.accumulatedTicks = this.dayCount * 24000 + this.time;
    this.computeSunDirection(this.time, this.sunDir);
    this.moonDir.copy(this.sunDir).negate();
    this.farCascadeDirty = true;
  }

  constructor(scene: THREE.Scene) {
    this.scene = scene;

    // 1. Atmospheric SkyDome (skip cleanly in headless Node test environments without DOM/WebGL)
    if (typeof document !== 'undefined') {
      try {
        this.skyDome = new SkyDome(720);
        this.scene.add(this.skyDome.mesh);
      } catch {
        this.skyDome = null;
      }
    }

    // 2. Single Shadow-Casting Directional & Ambient lights (sunLight flips cleanly to moon at night)
    this.sunLight = new THREE.DirectionalLight(0xfffaea, 1.35);
    this.sunLight.layers.enable(1);
    this.sunLight.castShadow = true;
    this.setupShadowCamera();
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    this.ambientLight = new THREE.AmbientLight(0xffffff, 0.58);
    this.ambientLight.layers.enable(1);
    this.scene.add(this.ambientLight);

    // Natural sky-to-ground hemisphere ambient bounce
    this.hemisphereLight = new THREE.HemisphereLight(0xd0e8ff, 0x759850, 0.48);
    this.hemisphereLight.layers.enable(1);
    this.scene.add(this.hemisphereLight);

    // 3. Celestial group (tracks world coordinates directly via shared sunDir)
    this.celestialGroup = new THREE.Group();
    this.scene.add(this.celestialGroup);

    const celestialScale = CELESTIAL_RADIUS / 190;

    // Sun Texture & Mesh
    const sunTex = this.createSunTexture();
    const sunGeo = new THREE.PlaneGeometry(46 * celestialScale, 46 * celestialScale);
    const sunMat = new THREE.MeshBasicMaterial({
      map: sunTex,
      color: new THREE.Color(2.4, 2.25, 1.95),
      transparent: true,
      fog: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false
    });
    this.sunMesh = new THREE.Mesh(sunGeo, sunMat);
    this.sunMesh.position.set(0, CELESTIAL_RADIUS, 0);
    this.sunMesh.lookAt(0, 0, 0);
    this.sunMesh.renderOrder = -9;
    this.celestialGroup.add(this.sunMesh);

    // Sun Atmospheric Glow Flare
    const glowTex = this.createSunGlowTexture();
    const glowGeo = new THREE.PlaneGeometry(128 * celestialScale, 128 * celestialScale);
    const glowMat = new THREE.MeshBasicMaterial({
      map: glowTex,
      transparent: true,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      fog: false,
      depthWrite: false,
      toneMapped: false
    });
    this.sunGlowMesh = new THREE.Mesh(glowGeo, glowMat);
    this.sunGlowMesh.position.set(0, CELESTIAL_RADIUS + 4, 0);
    this.sunGlowMesh.lookAt(0, 0, 0);
    this.sunGlowMesh.renderOrder = -10;
    this.celestialGroup.add(this.sunGlowMesh);

    // Moon Phase Textures (8 authentic lunar phases rotating through cycles; only active phase painted eagerly)
    this.moonTextures = this.createMoonPhaseTextures();
    const initialMoonTex = this.ensureMoonPhaseTexture(this.currentMoonPhase);
    const moonGeo = new THREE.PlaneGeometry(40 * celestialScale, 40 * celestialScale);
    const moonMat = new THREE.MeshBasicMaterial({
      map: initialMoonTex,
      transparent: true,
      fog: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false
    });
    this.moonMesh = new THREE.Mesh(moonGeo, moonMat);
    this.moonMesh.position.set(0, -CELESTIAL_RADIUS, 0);
    this.moonMesh.lookAt(0, 0, 0);
    this.moonMesh.renderOrder = -9;
    this.celestialGroup.add(this.moonMesh);

    // Moon Atmospheric Glow Flare
    const moonGlowTex = this.createMoonGlowTexture();
    const moonGlowGeo = new THREE.PlaneGeometry(96 * celestialScale, 96 * celestialScale);
    const moonGlowMat = new THREE.MeshBasicMaterial({
      map: moonGlowTex,
      transparent: true,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      fog: false,
      depthWrite: false,
      toneMapped: false
    });
    this.moonGlowMesh = new THREE.Mesh(moonGlowGeo, moonGlowMat);
    this.moonGlowMesh.position.set(0, -(CELESTIAL_RADIUS + 4), 0);
    this.moonGlowMesh.lookAt(0, 0, 0);
    this.moonGlowMesh.renderOrder = -10;
    this.celestialGroup.add(this.moonGlowMesh);

    // 4. Starry sky points (hidden when SkyDome GPU stars are active, kept for fallback/API)
    this.stars = this.createStars();
    this.stars.renderOrder = -11;
    this.stars.visible = !this.skyDome;
    this.celestialGroup.add(this.stars);

    // 5. Multi-layered Lit 3D Cloud system at y = 104 (built lazily when voxel clouds are active)
    this.cloudsGroup = new THREE.Group();
    this.scene.add(this.cloudsGroup);
    if (!this.realisticSkyClouds) {
      this.buildClouds();
    } else {
      this.cloudsGroup.visible = false;
      this.cloudsMeshDirty = true;
    }

    // Initialize orbital vectors cleanly at construction time
    this.computeSunDirection(this.time, this.sunDir);
    this.moonDir.copy(this.sunDir).negate();
    this.sunWorldPos.copy(this.sunDir).multiplyScalar(CELESTIAL_RADIUS);
  }

  public setupShadowCamera() {
    const res = Math.max(1, this.shadowResolution || 2048);
    const effectiveHalf = this.csmEnabled && this.shadowResolution > 0 ? 22 : this.shadowFrustumHalf;
    this.sunLight.shadow.mapSize.width = res;
    this.sunLight.shadow.mapSize.height = res;
    this.sunLight.shadow.camera.near = 10;
    this.sunLight.shadow.camera.far = 340;
    this.sunLight.shadow.camera.left = -effectiveHalf;
    this.sunLight.shadow.camera.right = effectiveHalf;
    this.sunLight.shadow.camera.top = effectiveHalf;
    this.sunLight.shadow.camera.bottom = -effectiveHalf;
    this.sunLight.shadow.bias = -0.0005;
    this.sunLight.shadow.normalBias = 0.035;
    this.sunLight.shadow.camera.updateProjectionMatrix();

    this.farShadowCamera.left = -88;
    this.farShadowCamera.right = 88;
    this.farShadowCamera.top = 88;
    this.farShadowCamera.bottom = -88;
    this.farShadowCamera.near = 10;
    this.farShadowCamera.far = 340;
    this.farShadowCamera.layers.set(0);
    this.farShadowCamera.updateProjectionMatrix();
  }

  public setCsmEnabled(enabled: boolean) {
    if (this.csmEnabled === enabled) return;
    this.csmEnabled = enabled;
    this.farCascadeDirty = true;
    this.setupShadowCamera();
    if (!enabled) {
      this.farShadowTarget?.dispose();
      this.farShadowTarget = null;
    }
  }

  public invalidateFarCascade() {
    this.farCascadeDirty = true;
  }

  private ensureFarShadowTarget() {
    if (this.farShadowTarget) return;
    const depthTex = new THREE.DepthTexture(1024, 1024);
    depthTex.format = THREE.DepthFormat;
    depthTex.type = THREE.UnsignedIntType;
    depthTex.minFilter = THREE.NearestFilter;
    depthTex.magFilter = THREE.NearestFilter;
    depthTex.generateMipmaps = false;

    this.farShadowTarget = new THREE.WebGLRenderTarget(1024, 1024, {
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      format: THREE.RGBAFormat,
      depthBuffer: true,
      stencilBuffer: false,
      depthTexture: depthTex
    });
    if (!this.farDepthMaterial) {
      this.farDepthMaterial = new THREE.MeshBasicMaterial({
        colorWrite: false,
        side: THREE.FrontSide
      });
    }
    this.farCascadeDirty = true;
  }

  public renderFarCascade(renderer: THREE.WebGLRenderer, scene: THREE.Scene, force: boolean = false): THREE.Texture | null {
    if (!this.csmEnabled || this.shadowResolution <= 0 || !this.sunLight.shadow.autoUpdate) {
      return null;
    }
    this.ensureFarShadowTarget();
    if (!this.farShadowTarget?.depthTexture) return null;

    const movedFarEnough = this.sunLight.target.position.distanceToSquared(this.lastFarCascadePos) >= 4.0;
    const timeMoved = Math.abs(this.time - this.lastFarCascadeTicks) >= 12;
    if (!force && !this.farCascadeDirty && !movedFarEnough && !timeMoved) {
      return this.farShadowTarget.depthTexture;
    }

    const prevTarget = renderer.getRenderTarget();
    const prevOverride = scene.overrideMaterial;
    const prevFog = scene.fog;
    const prevBg = scene.background;
    const prevAutoClear = renderer.autoClear;
    const prevShadowAuto = renderer.shadowMap.autoUpdate;
    const prevCloudsVis = this.cloudsGroup.visible;
    const prevCelestialVis = this.celestialGroup.visible;
    const prevSkyVis = this.skyDome?.mesh.visible ?? false;

    try {
      this.cloudsGroup.visible = false;
      this.celestialGroup.visible = false;
      if (this.skyDome) this.skyDome.mesh.visible = false;

      renderer.shadowMap.autoUpdate = false;
      scene.overrideMaterial = this.farDepthMaterial;
      scene.fog = null;
      scene.background = null;
      renderer.autoClear = false;
      renderer.setRenderTarget(this.farShadowTarget);
      renderer.clearDepth();
      this.farShadowCamera.updateMatrixWorld();
      this.farShadowMatrix.multiplyMatrices(
        this.farShadowCamera.projectionMatrix,
        this.farShadowCamera.matrixWorldInverse
      );
      renderer.render(scene, this.farShadowCamera);

      this.farCascadeDirty = false;
      this.lastFarCascadePos.copy(this.sunLight.target.position);
      this.lastFarCascadeTicks = this.time;
    } finally {
      this.cloudsGroup.visible = prevCloudsVis;
      this.celestialGroup.visible = prevCelestialVis;
      if (this.skyDome) this.skyDome.mesh.visible = prevSkyVis;
      renderer.shadowMap.autoUpdate = prevShadowAuto;
      renderer.autoClear = prevAutoClear;
      scene.overrideMaterial = prevOverride;
      scene.fog = prevFog;
      scene.background = prevBg;
      renderer.setRenderTarget(prevTarget);
    }
    return this.farShadowTarget.depthTexture;
  }

  public setShadowFrustum(halfSize: number) {
    this.shadowFrustumHalf = Math.max(8, halfSize);
    const effectiveHalf = this.csmEnabled && this.shadowResolution > 0 ? 22 : this.shadowFrustumHalf;
    this.sunLight.shadow.camera.left = -effectiveHalf;
    this.sunLight.shadow.camera.right = effectiveHalf;
    this.sunLight.shadow.camera.top = effectiveHalf;
    this.sunLight.shadow.camera.bottom = -effectiveHalf;
    this.sunLight.shadow.camera.updateProjectionMatrix();
  }

  public setShadowResolution(res: number) {
    if (
      this.shadowResolution === res &&
      (res <= 0
        ? !this.sunLight.shadow.autoUpdate
        : this.sunLight.castShadow && this.sunLight.shadow.mapSize.width === res && this.sunLight.shadow.mapSize.height === res)
    ) {
      return;
    }
    this.shadowResolution = res;
    if (res <= 0) {
      this.sunLight.shadow.autoUpdate = false;
    } else {
      this.sunLight.castShadow = true;
      this.sunLight.shadow.autoUpdate = true;
      if (
        this.sunLight.shadow.map &&
        (this.sunLight.shadow.map.width !== res || this.sunLight.shadow.map.height !== res)
      ) {
        this.sunLight.shadow.map.dispose();
        this.sunLight.shadow.map = null as unknown as THREE.WebGLRenderTarget;
      }
      this.sunLight.shadow.mapSize.width = res;
      this.sunLight.shadow.mapSize.height = res;
      this.setupShadowCamera();
    }
  }

  private computeSunDirection(ticks: number, out: THREE.Vector3): THREE.Vector3 {
    // 0 = sunrise (horizon east), 6000 = noon (zenith), 12000 = sunset (horizon west), 18000 = midnight
    const orbitAngle = (ticks / 24000) * Math.PI * 2;
    const x = Math.cos(orbitAngle);
    const y = Math.sin(orbitAngle);
    const z = 0.22;
    return out.set(x, y, z).normalize();
  }

  private snapShadowToTexelGrid(playerPos: THREE.Vector3) {
    const res = Math.max(256, this.shadowResolution || 2048);
    const nearHalf = this.csmEnabled && this.shadowResolution > 0 ? 22 : this.shadowFrustumHalf;
    const texelWorldSize = (nearHalf * 2) / res;

    // Quantize shadow light direction slightly (12-tick steps) & follow moon at midnight for seamless 24h shadows
    const quantizedTicks = Math.round(this.time / 12) * 12;
    const lightForward = this.computeSunDirection(quantizedTicks, this.tempVecA);
    if (lightForward.y < -0.10) {
      lightForward.negate();
    }
    if (lightForward.y < 0.16) {
      lightForward.y = 0.16;
      lightForward.normalize();
    }

    const worldUp = Math.abs(lightForward.y) > 0.98
      ? this.tempVecB.set(0, 0, 1)
      : this.tempVecB.set(0, 1, 0);
    const right = this.tempRight.crossVectors(worldUp, lightForward).normalize();
    const up = this.tempUp.crossVectors(lightForward, right).normalize();

    const projX = playerPos.dot(right);
    const projY = playerPos.dot(up);
    const projZ = playerPos.dot(lightForward);

    const snappedX = Math.floor(projX / texelWorldSize) * texelWorldSize;
    const snappedY = Math.floor(projY / texelWorldSize) * texelWorldSize;
    const snappedZ = Math.floor(projZ / texelWorldSize) * texelWorldSize;

    this.sunLight.target.position
      .set(0, 0, 0)
      .addScaledVector(right, snappedX)
      .addScaledVector(up, snappedY)
      .addScaledVector(lightForward, snappedZ);
    this.sunLight.target.updateMatrixWorld();

    this.sunLight.position
      .copy(this.sunLight.target.position)
      .addScaledVector(lightForward, SUN_LIGHT_DISTANCE);
    this.sunLight.updateMatrixWorld();

    if (this.csmEnabled && this.shadowResolution > 0) {
      const farTexel = (88 * 2) / 1024;
      const fx = Math.floor(projX / farTexel) * farTexel;
      const fy = Math.floor(projY / farTexel) * farTexel;
      const fz = Math.floor(projZ / farTexel) * farTexel;

      this.tempVecB
        .set(0, 0, 0)
        .addScaledVector(right, fx)
        .addScaledVector(up, fy)
        .addScaledVector(lightForward, fz);
      this.farShadowCamera.up.copy(up);
      this.farShadowCamera.position.copy(this.tempVecB).addScaledVector(lightForward, SUN_LIGHT_DISTANCE);
      this.farShadowCamera.lookAt(this.tempVecB);
      this.farShadowCamera.updateMatrixWorld();
      if (!this.farShadowTarget || this.farCascadeDirty) {
        this.farShadowMatrix.multiplyMatrices(
          this.farShadowCamera.projectionMatrix,
          this.farShadowCamera.matrixWorldInverse
        );
      }
    }
  }

  private createSunTexture(): THREE.CanvasTexture {
    if (typeof document === 'undefined') {
      return new THREE.CanvasTexture({} as HTMLCanvasElement);
    }
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    const cx = size / 2;
    const cy = size / 2;
    ctx.clearRect(0, 0, size, size);

    // Smooth blazing solar disc with limb darkening + warm golden atmospheric rim
    const grad = ctx.createRadialGradient(cx, cy, 4, cx, cy, cx);
    grad.addColorStop(0.00, 'rgba(255, 255, 255, 1.00)');
    grad.addColorStop(0.24, 'rgba(255, 253, 238, 1.00)');
    grad.addColorStop(0.36, 'rgba(255, 232, 165, 0.96)');
    grad.addColorStop(0.52, 'rgba(255, 188, 78, 0.56)');
    grad.addColorStop(0.76, 'rgba(255, 138, 42, 0.16)');
    grad.addColorStop(1.00, 'rgba(255, 95, 20, 0.00)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    const tex = new THREE.CanvasTexture(canvas);
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearFilter;
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  private createSunGlowTexture(): THREE.CanvasTexture {
    if (typeof document === 'undefined') {
      return new THREE.CanvasTexture({} as HTMLCanvasElement);
    }
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 256;
    const ctx = canvas.getContext('2d')!;
    const cx = 128;
    const cy = 128;

    const grad = ctx.createRadialGradient(cx, cy, 6, cx, cy, 128);
    grad.addColorStop(0.00, 'rgba(255, 255, 248, 0.96)');
    grad.addColorStop(0.16, 'rgba(255, 240, 175, 0.70)');
    grad.addColorStop(0.38, 'rgba(255, 195, 85, 0.34)');
    grad.addColorStop(0.68, 'rgba(255, 135, 38, 0.10)');
    grad.addColorStop(0.90, 'rgba(255, 90, 20, 0.025)');
    grad.addColorStop(1.00, 'rgba(255, 50, 10, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 256, 256);

    // Subtle optical camera diffraction streaks (horizontal/vertical + faint diagonal)
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const [ang, len, thickness, alpha] of [
      [0, 124, 3.2, 0.22],
      [Math.PI / 2, 118, 2.8, 0.16],
      [0.65, 96, 1.8, 0.10],
      [-0.65, 96, 1.8, 0.10]
    ]) {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(ang);
      const rg = ctx.createLinearGradient(-len, 0, len, 0);
      rg.addColorStop(0.0, 'rgba(255, 220, 140, 0.0)');
      rg.addColorStop(0.42, `rgba(255, 245, 200, ${alpha})`);
      rg.addColorStop(0.50, `rgba(255, 255, 245, ${alpha * 1.4})`);
      rg.addColorStop(0.58, `rgba(255, 245, 200, ${alpha})`);
      rg.addColorStop(1.0, 'rgba(255, 220, 140, 0.0)');
      ctx.fillStyle = rg;
      ctx.fillRect(-len, -thickness, len * 2, thickness * 2);
      ctx.restore();
    }
    ctx.restore();

    const tex = new THREE.CanvasTexture(canvas);
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearFilter;
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  private normalizeMoonPhase(phase: number): number {
    return ((Math.floor(phase) % 8) + 8) % 8;
  }

  public ensureMoonPhaseTexture(phase: number): THREE.CanvasTexture {
    const normalized = this.normalizeMoonPhase(phase);
    const existing = this.moonTextures[normalized];
    if (existing) return existing;
    const texture = this.createMoonTexture(normalized);
    this.moonTextures[normalized] = texture;
    return texture;
  }

  private createMoonPhaseTextures(): THREE.CanvasTexture[] {
    const textures = new Array<THREE.CanvasTexture>(8);
    const activePhase = this.normalizeMoonPhase(this.currentMoonPhase);
    textures[activePhase] = this.createMoonTexture(activePhase);
    return textures;
  }

  public createMoonTexture(phaseIndex: number = 4): THREE.CanvasTexture {
    if (typeof document === 'undefined') {
      return new THREE.CanvasTexture({} as HTMLCanvasElement);
    }
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    const cx = size / 2;
    const cy = size / 2;
    const R = 92;

    const img = ctx.createImageData(size, size);
    const data = img.data;
    const lightTheta = ((phaseIndex - 4) / 4) * Math.PI;
    const lx = Math.sin(lightTheta);
    const lz = Math.cos(lightTheta);

    const hash2 = (x: number, y: number) => {
      const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
      return s - Math.floor(s);
    };
    const smoothNoise = (x: number, y: number) => {
      const ix = Math.floor(x);
      const iy = Math.floor(y);
      const fx = x - ix;
      const fy = y - iy;
      const ux = fx * fx * (3 - 2 * fx);
      const uy = fy * fy * (3 - 2 * fy);
      const a = hash2(ix, iy);
      const b = hash2(ix + 1, iy);
      const c = hash2(ix, iy + 1);
      const d = hash2(ix + 1, iy + 1);
      return (a * (1 - ux) + b * ux) * (1 - uy) + (c * (1 - ux) + d * ux) * uy;
    };

    const craters: Array<[number, number, number]> = [
      [-0.28, -0.18, 0.24],
      [0.32, 0.22, 0.20],
      [-0.12, 0.36, 0.16],
      [0.14, -0.34, 0.14],
      [-0.48, 0.14, 0.13],
      [0.44, -0.10, 0.12],
      [0.02, 0.06, 0.10]
    ];

    for (let py = 0; py < size; py++) {
      for (let px = 0; px < size; px++) {
        const dx = (px - cx) / R;
        const dy = (py - cy) / R;
        const r2 = dx * dx + dy * dy;
        const idx = (py * size + px) * 4;

        if (r2 > 1.0) {
          const dist = Math.sqrt(r2);
          const haloA = Math.max(0, Math.exp(-(dist - 1.0) * 6.5) * 0.28);
          data[idx + 0] = 200;
          data[idx + 1] = 225;
          data[idx + 2] = 255;
          data[idx + 3] = Math.round(haloA * 255);
          continue;
        }

        const nz = Math.sqrt(Math.max(0, 1.0 - r2));
        const m1 = smoothNoise(dx * 3.1 + 4.2, dy * 3.1 - 2.7);
        const m2 = smoothNoise(dx * 7.4 - 1.5, dy * 7.4 + 5.1);
        const detail = smoothNoise(dx * 22.0 + 3.0, dy * 22.0 - 1.0);
        const mariaFactor = Math.max(0, Math.min(1, (m1 * 0.68 + m2 * 0.32 - 0.38) * 2.2));
        let albedo = 0.88 - mariaFactor * 0.30 + (detail - 0.5) * 0.08;

        for (const [cxr, cyr, cr] of craters) {
          const cdx = dx - cxr;
          const cdy = dy - cyr;
          const cd = Math.hypot(cdx, cdy) / cr;
          if (cd < 1.35) {
            if (cd < 0.85) {
              albedo -= (1.0 - cd / 0.85) * 0.12;
            } else {
              const rim = 1.0 - Math.abs(cd - 0.95) / 0.25;
              albedo += Math.max(0, rim) * 0.10;
            }
          }
        }

        const nDotL = dx * lx + nz * lz;
        const sunLit = phaseIndex === 0 ? 0.0 : Math.max(0, Math.min(1, (nDotL + 0.06) * 2.6));
        const earthshine = 0.06 + (1.0 - nz) * 0.03;
        const limbDark = Math.pow(nz, 0.28);
        const light = (earthshine + sunLit * 0.96) * limbDark;

        const aa = Math.max(0, Math.min(1, (1.0 - r2) * 14.0));
        data[idx + 0] = Math.min(255, Math.round(albedo * light * 242));
        data[idx + 1] = Math.min(255, Math.round(albedo * light * 247));
        data[idx + 2] = Math.min(255, Math.round(albedo * light * 255));
        data[idx + 3] = Math.round(aa * 255);
      }
    }
    ctx.putImageData(img, 0, 0);

    const tex = new THREE.CanvasTexture(canvas);
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearFilter;
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  private createMoonGlowTexture(): THREE.CanvasTexture {
    if (typeof document === 'undefined') {
      return new THREE.CanvasTexture({} as HTMLCanvasElement);
    }
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 256;
    const ctx = canvas.getContext('2d')!;
    const grad = ctx.createRadialGradient(128, 128, 10, 128, 128, 128);
    grad.addColorStop(0, 'rgba(225, 242, 255, 0.72)');
    grad.addColorStop(0.28, 'rgba(165, 208, 255, 0.34)');
    grad.addColorStop(0.60, 'rgba(105, 160, 245, 0.12)');
    grad.addColorStop(0.88, 'rgba(60, 110, 220, 0.025)');
    grad.addColorStop(1, 'rgba(30, 70, 200, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 256, 256);

    const tex = new THREE.CanvasTexture(canvas);
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearFilter;
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  private createStars(): THREE.Points {
    const starCount = 650;
    const positions = new Float32Array(starCount * 3);

    for (let i = 0; i < starCount; i++) {
      const u = Math.random();
      const v = Math.random();
      const theta = u * 2.0 * Math.PI;
      const phi = Math.acos(2.0 * v - 1.0);
      const r = 620;

      positions[i * 3 + 0] = r * Math.sin(phi) * Math.cos(theta);
      positions[i * 3 + 1] = r * Math.sin(phi) * Math.sin(theta);
      positions[i * 3 + 2] = r * Math.cos(phi);
    }

    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));

    const starMat = new THREE.PointsMaterial({
      color: 0xffffff,
      size: 2.2,
      transparent: true,
      fog: false,
      opacity: 0
    });

    return new THREE.Points(starGeo, starMat);
  }

  public setCloudQuality(quality: CloudQuality) {
    if (this.cloudQuality === quality) return;
    this.cloudQuality = quality;
    this.cloudsMeshDirty = true;
    if (!this.realisticSkyClouds) {
      this.buildClouds();
    }
  }

  public setCloudSteps(steps: number) {
    this.cloudSteps = Math.max(0, Math.round(steps));
  }

  public setRealisticClouds(enabled: boolean) {
    if (this.realisticSkyClouds === enabled) return;
    this.realisticSkyClouds = enabled;
    if (!enabled && this.cloudsMeshDirty) {
      this.buildClouds();
    }
  }

  private createCloudMaterial(opacity: number, isFlat: boolean, map?: THREE.Texture): THREE.ShaderMaterial {
    const hasVertexColor = !isFlat;
    const hasMap = Boolean(map);
    const repeat = map ? map.repeat : new THREE.Vector2(1, 1);

    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uSunDir: this.cloudShaderUniforms.uSunDir,
        uSunColor: this.cloudShaderUniforms.uSunColor,
        uCloudTint: this.cloudShaderUniforms.uCloudTint,
        uNightFactor: this.cloudShaderUniforms.uNightFactor,
        uRainFactor: this.cloudShaderUniforms.uRainFactor,
        uOpacity: { value: opacity },
        uMap: { value: map ?? null },
        uMapRepeat: { value: repeat }
      },
      vertexShader: /* glsl */ `
        ${hasVertexColor ? 'attribute vec3 color;' : ''}
        varying vec3 vCloudLocalPos;
        varying vec3 vCloudWorldPos;
        varying vec3 vCloudNormal;
        varying vec3 vCloudColor;
        varying vec2 vCloudUv;

        void main() {
          vCloudLocalPos = position;
          vec4 worldPos = modelMatrix * vec4(position, 1.0);
          vCloudWorldPos = worldPos.xyz;
          vCloudNormal = normalize(mat3(modelMatrix) * normal);
          vCloudColor = ${hasVertexColor ? 'color' : 'vec3(1.0)'};
          vCloudUv = uv;
          gl_Position = projectionMatrix * viewMatrix * worldPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform vec3 uCloudTint;
        uniform float uNightFactor;
        uniform float uRainFactor;
        uniform float uOpacity;
        ${hasMap ? 'uniform sampler2D uMap;\nuniform vec2 uMapRepeat;' : ''}

        varying vec3 vCloudLocalPos;
        varying vec3 vCloudWorldPos;
        varying vec3 vCloudNormal;
        varying vec3 vCloudColor;
        varying vec2 vCloudUv;

        void main() {
          float texAlpha = 1.0;
          vec3 baseCol = vCloudColor;
          ${hasMap ? `
            vec4 texel = texture2D(uMap, vCloudUv * uMapRepeat);
            if (texel.a < 0.15) discard;
            baseCol *= texel.rgb;
            texAlpha = texel.a;
          ` : ''}

          vec3 N = normalize(vCloudNormal);
          vec3 S = normalize(uSunDir);
          vec3 V = normalize(cameraPosition - vCloudWorldPos);

          // Directional sun illumination + cool sky underside shading
          float NdotL = dot(N, S);
          float sunWrap = smoothstep(-0.45, 0.85, NdotL);
          float topBoost = smoothstep(-0.3, 0.9, N.y) * 0.14;

          // Warm golden-hour rim & Mie forward-scatter silver lining facing the sun
          float goldenWindow = smoothstep(-0.18, 0.03, S.y) * (1.0 - smoothstep(0.06, 0.36, S.y));
          float forwardScatter = pow(max(dot(-V, S), 0.0), 3.2);
          float sunRim = (0.35 + 0.65 * sunWrap) * forwardScatter;

          vec3 dayLit = uCloudTint * mix(0.82, 1.08, sunWrap + topBoost);
          vec3 goldenRim = mix(vec3(1.0, 0.34, 0.07), uSunColor, 0.45) * goldenWindow * (0.30 + 0.75 * sunRim) * (1.0 - uRainFactor * 0.7);
          vec3 nightShade = vec3(0.03, 0.05, 0.11) * mix(0.75, 1.15, max(N.y, 0.0));

          vec3 finalCol = baseCol * mix(dayLit, nightShade, uNightFactor * 0.85);
          finalCol += baseCol * goldenRim * 0.58;

          // Overcast storm flattening
          finalCol = mix(finalCol, uCloudTint * 0.65, uRainFactor * 0.45);

          // Soft radial horizon fade so cloud sheets drape smoothly over distant mountains
          float cloudDist = length(vCloudLocalPos.xz);
          float edgeFade = 1.0 - smoothstep(195.0, 312.0, cloudDist);

          gl_FragColor = vec4(finalCol, uOpacity * texAlpha * edgeFade);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
      transparent: true,
      side: isFlat ? THREE.DoubleSide : THREE.FrontSide,
      depthWrite: !isFlat,
      fog: false,
      toneMapped: true
    });

    this.cloudMaterials.push(mat);
    return mat;
  }

  private buildClouds() {
    this.cloudsMeshDirty = false;
    if (this.volumetricCloudMesh) {
      this.cloudsGroup.remove(this.volumetricCloudMesh);
      this.volumetricCloudMesh.geometry.dispose();
      (this.volumetricCloudMesh.material as THREE.Material).dispose();
      this.volumetricCloudMesh = null;
    }
    if (this.volumetricCloudUpperMesh) {
      this.cloudsGroup.remove(this.volumetricCloudUpperMesh);
      this.volumetricCloudUpperMesh.geometry.dispose();
      (this.volumetricCloudUpperMesh.material as THREE.Material).dispose();
      this.volumetricCloudUpperMesh = null;
    }
    if (this.flatCloudMesh) {
      this.cloudsGroup.remove(this.flatCloudMesh);
      this.flatCloudMesh.geometry.dispose();
      (this.flatCloudMesh.material as THREE.Material).dispose();
      this.flatCloudMesh = null;
    }
    this.cloudMaterials = [];

    if (this.cloudQuality === 'off') {
      this.cloudsGroup.visible = false;
      return;
    }

    this.cloudsGroup.visible = true;

    if (this.cloudQuality === 'fancy') {
      // Multi-layered Lit 3D Volumetric Clouds spanning 640x640 across distant horizon ridges
      this.volumetricCloudMesh = this.create3DVolumetricClouds(80, 8, 4.5, 0.14, 0.86, 0);
      this.volumetricCloudUpperMesh = this.create3DVolumetricClouds(64, 10, 2.2, 0.34, 0.56, 16);
      this.volumetricCloudUpperMesh.position.y = 14;
      this.cloudsGroup.add(this.volumetricCloudMesh);
      this.cloudsGroup.add(this.volumetricCloudUpperMesh);
    } else {
      this.flatCloudMesh = this.createFlatClouds();
      this.cloudsGroup.add(this.flatCloudMesh);
    }
  }

  private create3DVolumetricClouds(
    gridSize: number,
    blockScale: number,
    cloudHeight: number,
    threshold: number,
    opacity: number,
    seedOffset: number
  ): THREE.Mesh {
    const positions: number[] = [];
    const normals: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];

    const cloudMap: boolean[][] = [];
    for (let x = 0; x < gridSize; x++) {
      cloudMap[x] = [];
      for (let z = 0; z < gridSize; z++) {
        // Strictly even harmonic frequencies repeat identically every gridSize/2 (320 blocks) for seamless overhead wrapping
        const u = (x / gridSize) * Math.PI * 2;
        const v = (z / gridSize) * Math.PI * 2;
        const d =
          Math.sin(u * 2 + seedOffset * 0.3) * Math.cos(v * 2 - seedOffset * 0.2) * 0.52 +
          Math.sin(u * 4 + v * 2 + 1.1) * 0.28 +
          Math.cos(v * 6 - u * 4 + 0.7) * 0.20;
        cloudMap[x][z] = d > threshold;
      }
    }

    let vertexOffset = 0;

    const addQuad = (
      p0: [number, number, number],
      p1: [number, number, number],
      p2: [number, number, number],
      p3: [number, number, number],
      normal: [number, number, number],
      shade: number
    ) => {
      positions.push(
        p0[0], p0[1], p0[2],
        p1[0], p1[1], p1[2],
        p2[0], p2[1], p2[2],
        p3[0], p3[1], p3[2]
      );
      for (let i = 0; i < 4; i++) {
        normals.push(normal[0], normal[1], normal[2]);
        colors.push(shade, shade, Math.min(1.0, shade * 1.03));
      }
      indices.push(
        vertexOffset + 0, vertexOffset + 1, vertexOffset + 2,
        vertexOffset + 0, vertexOffset + 2, vertexOffset + 3
      );
      vertexOffset += 4;
    };

    const half = (gridSize * blockScale) / 2;

    for (let x = 0; x < gridSize; x++) {
      for (let z = 0; z < gridSize; z++) {
        if (!cloudMap[x][z]) continue;

        const x0 = x * blockScale - half;
        const x1 = x0 + blockScale;
        const z0 = z * blockScale - half;
        const z1 = z0 + blockScale;
        const y0 = 0;
        const y1 = cloudHeight;

        addQuad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], [0, 1, 0], 1.0);
        addQuad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0], 0.68);

        if (z === 0 || !cloudMap[x][z - 1]) {
          addQuad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [0, 0, -1], 0.86);
        }
        if (z === gridSize - 1 || !cloudMap[x][z + 1]) {
          addQuad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1], 0.86);
        }
        if (x === 0 || !cloudMap[x - 1][z]) {
          addQuad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [-1, 0, 0], 0.80);
        }
        if (x === gridSize - 1 || !cloudMap[x + 1][z]) {
          addQuad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [1, 0, 0], 0.80);
        }
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setIndex(indices);

    const mat = this.createCloudMaterial(opacity, false);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.y = 0;
    return mesh;
  }

  private createFlatClouds(): THREE.Mesh {
    const cloudGeo = new THREE.PlaneGeometry(640, 640, 8, 8);
    cloudGeo.rotateX(-Math.PI / 2);

    let tex: THREE.CanvasTexture;
    if (typeof document !== 'undefined') {
      const canvas = document.createElement('canvas');
      canvas.width = 128;
      canvas.height = 128;
      const ctx = canvas.getContext('2d')!;
      ctx.clearRect(0, 0, 128, 128);
      ctx.fillStyle = '#ffffff';

      // Deterministic well-spaced classic voxel cloud formations (~26% coverage, zero inverted sky sheet)
      const formations: readonly [number, number, number, number][] = [
        [8, 10, 20, 8], [14, 6, 12, 14],
        [52, 14, 24, 8], [58, 10, 10, 12],
        [96, 8, 18, 10], [100, 16, 12, 6],
        [20, 44, 22, 8], [24, 40, 12, 14],
        [68, 48, 20, 10], [74, 44, 10, 6],
        [104, 52, 16, 8],
        [10, 84, 24, 10], [16, 80, 14, 14],
        [56, 88, 18, 8], [60, 84, 10, 12],
        [92, 92, 22, 10], [98, 88, 12, 6],
        [36, 110, 18, 8]
      ];
      for (const [cx, cy, cw, ch] of formations) {
        ctx.fillRect(cx, cy, cw, ch);
      }

      tex = new THREE.CanvasTexture(canvas);
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.repeat.set(4, 4);
      tex.magFilter = THREE.NearestFilter;
      tex.minFilter = THREE.NearestFilter;
    } else {
      tex = new THREE.CanvasTexture({} as HTMLCanvasElement);
    }

    const mat = this.createCloudMaterial(0.82, true, tex);
    const mesh = new THREE.Mesh(cloudGeo, mat);
    mesh.position.y = 0;
    return mesh;
  }

  public update(
    dt: number,
    playerPos: THREE.Vector3,
    weatherAttenuation: number = 1.0,
    dimension: SkyDimension = 'overworld',
    auroraStrength: number = 0.78
  ) {
    this.elapsedSeconds += dt;
    this.rainAttenuation = THREE.MathUtils.clamp(weatherAttenuation, 0.1, 1.0);
    const rainFactor = THREE.MathUtils.clamp((1.0 - this.rainAttenuation) / 0.62, 0.0, 1.0);

    if (this.isTimeAdvancing) {
      let speedMultiplier = 1.0;
      if (this.fastNights && this.time >= 13800 && this.time < 22200) {
        speedMultiplier = 4.0;
      }

      const baseTicksPerSecond = 24000 / this.dayDurationSeconds;
      const deltaTicks = dt * baseTicksPerSecond * speedMultiplier;
      this.time = (this.time + deltaTicks) % 24000;
      this.accumulatedTicks += deltaTicks;

      const calculatedDay = Math.floor(this.accumulatedTicks / 24000);
      if (calculatedDay !== this.dayCount) {
        this.dayCount = calculatedDay;
        const targetPhase = ((this.dayCount + 4) % 8 + 8) % 8;
        if (targetPhase !== this.currentMoonPhase) {
          this.setMoonPhase(targetPhase);
        }
      }
    }

    // Unified orbital sun/moon direction vector
    this.computeSunDirection(this.time, this.sunDir);
    this.moonDir.copy(this.sunDir).negate();
    const sunElevation = this.sunDir.y;

    // Position sun/moon meshes using exact same sunDir and continuous lookAt(playerPos)
    this.celestialGroup.position.set(0, 0, 0);
    this.celestialGroup.rotation.set(0, 0, 0);

    this.sunWorldPos.copy(playerPos).addScaledVector(this.sunDir, CELESTIAL_RADIUS);
    this.sunMesh.position.copy(this.sunWorldPos);
    this.sunMesh.lookAt(playerPos);

    this.sunGlowMesh.position.copy(playerPos).addScaledVector(this.sunDir, CELESTIAL_RADIUS + 3);
    this.sunGlowMesh.lookAt(playerPos);

    this.moonMesh.position.copy(playerPos).addScaledVector(this.moonDir, CELESTIAL_RADIUS);
    this.moonMesh.lookAt(playerPos);

    this.moonGlowMesh.position.copy(playerPos).addScaledVector(this.moonDir, CELESTIAL_RADIUS + 3);
    this.moonGlowMesh.lookAt(playerPos);

    this.stars.position.copy(playerPos);

    // Texel-snapped PCF Shadows (zero shadow shimmer/crawl on camera motion)
    this.snapShadowToTexelGrid(playerPos);

    // Multi-layered drifting clouds at y = 104 (voxel clouds active in Vanilla+ or manual override; SkyDome handles volumetric clouds)
    const isOverworld = dimension === 'overworld';
    const cloudsActive = isOverworld && this.cloudQuality !== 'off';
    if (cloudsActive) {
      this.cloudOffset.x += dt * 0.9;
      this.cloudOffset.y += dt * 0.35;
    }
    const showVoxelClouds = cloudsActive && !this.realisticSkyClouds;
    if (showVoxelClouds && this.cloudsMeshDirty) {
      this.buildClouds();
    }
    this.cloudsGroup.visible = showVoxelClouds;
    if (this.cloudsGroup.visible) {
      const cloudHalfPeriod = 320;
      const cx = (((playerPos.x + this.cloudOffset.x) % cloudHalfPeriod) + cloudHalfPeriod) % cloudHalfPeriod;
      const cz = (((playerPos.z + this.cloudOffset.y) % cloudHalfPeriod) + cloudHalfPeriod) % cloudHalfPeriod;
      this.cloudsGroup.position.set(
        playerPos.x - cx + cloudHalfPeriod * 0.5,
        this.cloudBaseY,
        playerPos.z - cz + cloudHalfPeriod * 0.5
      );
      if (this.volumetricCloudUpperMesh) {
        this.volumetricCloudUpperMesh.position.x = Math.sin(this.elapsedSeconds * 0.02) * 14;
      }
    }

    // Keep castShadow permanently enabled to avoid shader recompilation stalls; toggle shadow map autoUpdate instead
    this.sunLight.shadow.autoUpdate = isOverworld && this.shadowResolution > 0 && Math.abs(sunElevation + 0.02) > 0.04;

    // GPU SkyDome renders analytical sun & moon behind volumetric clouds; keep billboards hidden when active
    const showFallbackBillboards = !this.skyDome;
    this.sunMesh.visible = showFallbackBillboards && isOverworld && sunElevation > -0.20;
    this.moonMesh.visible = showFallbackBillboards && isOverworld && sunElevation < 0.20;

    const skyColor = this.tempSkyColor;
    const cloudTint = this.tempCloudTint;
    let starOpacity = 0;
    let nightFactor = 0;

    if (dimension === 'nether') {
      skyColor.setHex(0x350808);
      this.zenithColor.setHex(0x1f0404);
      this.horizonColor.setHex(0x55120a);
      this.sunColor.setHex(0xff5522);
      this.ambientLight.intensity = 0.45;
      this.ambientLight.color.setHex(0x9e4332);
      this.hemisphereLight.intensity = 0.34;
      this.hemisphereLight.color.setHex(0x8c3124);
      this.hemisphereLight.groundColor.setHex(0x2e0b0b);
      this.sunLight.intensity = 0.0;
      this.sunGlowMesh.visible = false;
      this.moonGlowMesh.visible = false;
    } else if (dimension === 'end') {
      skyColor.setHex(0x0c0818);
      this.zenithColor.setHex(0x05030c);
      this.horizonColor.setHex(0x1a0e2c);
      this.sunColor.setHex(0xbb88ff);
      this.ambientLight.intensity = 0.48;
      this.ambientLight.color.setHex(0x8874b4);
      this.hemisphereLight.intensity = 0.34;
      this.hemisphereLight.color.setHex(0x7862aa);
      this.hemisphereLight.groundColor.setHex(0x251b35);
      this.sunLight.intensity = 0.0;
      this.sunGlowMesh.visible = false;
      this.moonGlowMesh.visible = false;
    } else if (sunElevation > 0.20) {
      // 1. Broad Sunny Daylight — crisp optical cerulean zenith & airy Horizon pale-blue mist
      const t = Math.min(1, (sunElevation - 0.20) / 0.55);
      skyColor.setHex(0x88bfff).lerp(this.tempColorB.setHex(0x63a3f8), t);
      this.zenithColor.setHex(0x2867d8).lerp(this.tempColorB.setHex(0x1a50c4), t);
      this.horizonColor.setHex(0xadd8ff).lerp(this.tempColorB.setHex(0x96ccff), t);
      this.sunColor.setHex(0xfff4d4).lerp(this.tempColorB.setHex(0xfffaea), t);

      this.ambientLight.intensity = THREE.MathUtils.lerp(0.34, 0.38, t) * (0.68 + 0.32 * this.rainAttenuation);
      this.ambientLight.color.setHex(0xeef5ff);
      this.hemisphereLight.intensity = THREE.MathUtils.lerp(0.36, 0.42, t) * (0.70 + 0.30 * this.rainAttenuation);
      this.hemisphereLight.color.setHex(0xc4e2ff);
      this.hemisphereLight.groundColor.setHex(0x648e48);

      this.sunLight.intensity = THREE.MathUtils.lerp(1.05, 1.52, t) * this.rainAttenuation;
      this.sunLight.color.copy(this.sunColor);

      this.sunGlowMesh.visible = showFallbackBillboards && rainFactor < 0.85;
      this.moonGlowMesh.visible = false;
      if (this.sunGlowMesh.material instanceof THREE.MeshBasicMaterial) {
        this.sunGlowMesh.material.color.setHex(0xffffff);
        this.sunGlowMesh.material.opacity = 1.0 - rainFactor * 0.78;
      }
      cloudTint.setHex(0xffffff).lerp(this.tempColorB.setHex(0x7d8a9c), rainFactor * 0.75);
      nightFactor = 0.0;
    } else if (sunElevation > -0.15) {
      // 2. Sunset / Sunrise — cool Rayleigh sky fill in shadows paired with warm golden sunlight
      const t = (sunElevation + 0.15) / 0.35; // 0 = dusk/night, 1 = daytime
      skyColor.copy(this.getRayleighScatteringColor(sunElevation));
      this.zenithColor.setHex(0x0c1638).lerp(this.tempColorB.setHex(0x4b77c4), t);
      this.horizonColor.copy(this.getAtmosphericHorizonColor());
      this.sunColor.setHex(0xff7236).lerp(this.tempColorB.setHex(0xffd784), t);

      if (t > 0.5) {
        const subT = (t - 0.5) * 2;
        cloudTint.setHex(0xffb478).lerp(this.tempColorB.setHex(0xffffff), subT);
      } else {
        const subT = t * 2;
        cloudTint.setHex(0x9a6d8e).lerp(this.tempColorB.setHex(0xffb478), subT);
      }
      cloudTint.lerp(this.tempColorB.setHex(0x5d6675), rainFactor * 0.72);

      // Keep indirect sky fill cool azure-lavender rather than muddy red so dirt cliffs/trunks & hand tools stay crisp
      this.ambientLight.intensity = THREE.MathUtils.lerp(0.50, 0.58, t) * (0.72 + 0.28 * this.rainAttenuation);
      this.ambientLight.color.setHex(0x88a4de).lerp(this.tempColorB.setHex(0xcfe0fc), t);
      this.hemisphereLight.intensity = THREE.MathUtils.lerp(0.36, 0.48, t) * (0.74 + 0.26 * this.rainAttenuation);
      this.hemisphereLight.color.setHex(0x7a9ce0).lerp(this.tempColorB.setHex(0xcbe2ff), t);
      this.hemisphereLight.groundColor.setHex(0x4d6048).lerp(this.tempColorB.setHex(0x688848), t);

      if (sunElevation < -0.06) {
        const moonFade = Math.min(1, (-0.06 - sunElevation) / 0.09);
        this.sunLight.intensity = moonFade * 0.34 * (0.6 + 0.4 * this.rainAttenuation);
        this.sunLight.color.setHex(0x88b4ff);
      } else {
        const sunFade = Math.max(0, (sunElevation + 0.06) / 0.26);
        this.sunLight.intensity = THREE.MathUtils.lerp(0.0, 0.72, sunFade) * this.rainAttenuation;
        this.sunLight.color.setHex(0xff944d).lerp(this.tempColorB.setHex(0xffcf82), sunFade);
      }

      this.sunGlowMesh.visible = showFallbackBillboards && t > 0.12 && rainFactor < 0.85;
      this.moonGlowMesh.visible = showFallbackBillboards && t < 0.45 && rainFactor < 0.85;
      starOpacity = (1 - t) * 0.85;
      nightFactor = Math.max(0, Math.min(1, 1.0 - t * 1.15));

      if (this.sunGlowMesh.material instanceof THREE.MeshBasicMaterial) {
        const goldenFactor = THREE.MathUtils.clamp(1.0 - Math.abs(sunElevation - 0.04) / 0.16, 0.0, 1.0);
        this.sunGlowMesh.material.color.setHex(0xffffff).lerp(this.tempColorB.setHex(0xffb244), goldenFactor * 0.82);
        this.sunGlowMesh.material.opacity = (1.0 - rainFactor * 0.8) * Math.min(1, t * 1.6);
      }
    } else {
      // 3. Nighttime (Deep Starlit Indigo Shadows + Crisp Silver Moonlight Reflections)
      skyColor.setHex(0x060b18);
      this.zenithColor.setHex(0x04091a);
      this.horizonColor.setHex(0x0f1a34);
      this.sunColor.setHex(0xff7744);

      const moonIllum = this.getMoonPhaseIllumination();
      this.ambientLight.intensity = (0.24 + 0.14 * moonIllum) * (0.72 + 0.28 * this.rainAttenuation);
      this.ambientLight.color.setHex(0x425e94);
      this.hemisphereLight.intensity = (0.18 + 0.14 * moonIllum) * (0.72 + 0.28 * this.rainAttenuation);
      this.hemisphereLight.color.setHex(0x325088);
      this.hemisphereLight.groundColor.setHex(0x16221b);

      // Cast real moonlight shadows using texel-snapped directional light
      this.sunLight.intensity = (0.38 + 0.44 * moonIllum) * (0.55 + 0.45 * this.rainAttenuation);
      this.sunLight.color.setHex(0x9ac4ff);

      this.sunGlowMesh.visible = false;
      this.moonGlowMesh.visible = showFallbackBillboards && rainFactor < 0.85;
      if (this.moonGlowMesh.material instanceof THREE.MeshBasicMaterial) {
        this.moonGlowMesh.material.opacity = (0.28 + 0.72 * moonIllum) * (1.0 - rainFactor * 0.85);
      }
      starOpacity = 1.0 * (1.0 - rainFactor * 0.85);
      nightFactor = 1.0;
      cloudTint.setHex(0x344868).lerp(this.tempColorB.setHex(0x1c2330), rainFactor * 0.65);
    }

    // Dynamic lightning flash illumination
    if (this.lightningFlashFactor > 0.005) {
      this.tempColorA.setHex(0xf2f7ff);
      skyColor.lerp(this.tempColorA, this.lightningFlashFactor * 0.95);
      this.zenithColor.lerp(this.tempColorB.setHex(0xdbeaff), this.lightningFlashFactor * 0.85);
      this.horizonColor.lerp(this.tempColorA, this.lightningFlashFactor * 0.95);
      this.ambientLight.intensity = THREE.MathUtils.lerp(this.ambientLight.intensity, 3.2, this.lightningFlashFactor);
      this.ambientLight.color.lerp(this.tempColorB.setHex(0xf5f8ff), this.lightningFlashFactor);
      this.hemisphereLight.intensity = THREE.MathUtils.lerp(this.hemisphereLight.intensity, 2.6, this.lightningFlashFactor);
      this.hemisphereLight.color.lerp(this.tempColorB.setHex(0xeef6ff), this.lightningFlashFactor);
      this.sunLight.intensity = THREE.MathUtils.lerp(this.sunLight.intensity, 4.2, this.lightningFlashFactor);
      this.sunLight.color.lerp(this.tempColorB.setHex(0xffffff), this.lightningFlashFactor);
      cloudTint.lerp(this.tempColorB.setHex(0xeef6ff), this.lightningFlashFactor * 0.92);
    }

    if (this.isNightVisionActive) {
      this.ambientLight.intensity = Math.max(1.25, this.ambientLight.intensity * 1.85);
      this.ambientLight.color.setHex(0xf0f8ff);
      this.hemisphereLight.intensity = 1.0;
    }

    this.currentSkyColor.copy(skyColor);
    this.scene.background = this.currentSkyColor;
    if (this.scene.fog && !(this.scene.fog as { userData?: { isUnderwater?: boolean } }).userData?.isUnderwater) {
      this.scene.fog.color.copy(this.currentSkyColor);
    }

    if (this.stars.material instanceof THREE.PointsMaterial) {
      this.stars.material.opacity = starOpacity;
    }

    // Update shared sun-lit cloud shader uniforms
    this.cloudShaderUniforms.uSunDir.value.copy(this.sunDir);
    this.cloudShaderUniforms.uSunColor.value.copy(this.sunColor);
    this.cloudShaderUniforms.uCloudTint.value.copy(cloudTint);
    this.cloudShaderUniforms.uNightFactor.value = nightFactor;
    this.cloudShaderUniforms.uRainFactor.value = rainFactor;

    // Update GPU SkyDome shader uniforms
    if (this.skyDome) {
      this.skyDome.update({
        center: playerPos,
        sunDir: this.sunDir,
        sunColor: this.sunColor,
        zenithColor: this.zenithColor,
        horizonColor: this.horizonColor,
        nightFactor,
        rainFactor,
        lightning: this.lightningFlashFactor,
        timeSeconds: this.elapsedSeconds,
        dimension,
        auroraStrength,
        realisticClouds: isOverworld && this.cloudQuality !== 'off' && this.realisticSkyClouds ? 1.0 : 0.0,
        cloudOffset: this.cloudOffset,
        moonPhase: this.currentMoonPhase,
        cloudSteps: this.cloudSteps
      });
    }
  }

  public setDayDuration(minutes: number) {
    this.dayDurationSeconds = Math.max(60, minutes * 60);
  }

  public setTimeOfDay(timeString: 'day' | 'night' | 'noon' | 'sunset') {
    if (timeString === 'day') this.setTime(1000);
    else if (timeString === 'noon') this.setTime(6000);
    else if (timeString === 'sunset') this.setTime(12000);
    else if (timeString === 'night') this.setTime(18000);
  }

  public get isDay(): boolean {
    return this.time >= 0 && this.time < 12000;
  }

  public get isNight(): boolean {
    return this.time >= 12000 && this.time < 24000;
  }

  public getSunPosition(): THREE.Vector3 {
    return this.sunPosOut.copy(this.sunWorldPos);
  }

  public getSunDirection(): THREE.Vector3 {
    return this.sunDirOut.copy(this.sunDir);
  }

  public getSunColor(): THREE.Color {
    return this.sunColorOut.copy(this.sunColor);
  }

  public getZenithColor(): THREE.Color {
    return this.zenithColorOut.copy(this.zenithColor);
  }

  public getCloudOffset(): THREE.Vector2 {
    return this.cloudOffsetOut.copy(this.cloudOffset);
  }

  public getSunElevation(): number {
    return this.computeSunDirection(this.time, this.tempVecA).y;
  }

  public getMoonPhase(): number {
    return this.currentMoonPhase;
  }

  public getMoonPhaseName(): MoonPhaseName {
    return MOON_PHASE_NAMES[this.currentMoonPhase];
  }

  public getMoonPhaseIllumination(): number {
    return 0.5 * (1.0 - Math.cos((this.currentMoonPhase * Math.PI) / 4));
  }

  public setMoonPhase(phase: number) {
    this.currentMoonPhase = this.normalizeMoonPhase(phase);
    const texture = this.ensureMoonPhaseTexture(this.currentMoonPhase);
    if (this.moonMesh) {
      (this.moonMesh.material as THREE.MeshBasicMaterial).map = texture;
      (this.moonMesh.material as THREE.MeshBasicMaterial).needsUpdate = true;
    }
  }

  public setDayCount(day: number) {
    this.dayCount = Math.max(0, Math.floor(day));
    this.accumulatedTicks = this.dayCount * 24000 + this.time;
    const targetPhase = ((this.dayCount + 4) % 8 + 8) % 8;
    this.setMoonPhase(targetPhase);
  }

  public setLightningFlash(factor: number) {
    this.lightningFlashFactor = Math.max(0, Math.min(1, factor));
  }

  public getRayleighScatteringColor(sunElevation?: number): THREE.Color {
    const elevation = sunElevation !== undefined ? sunElevation : this.getSunElevation();

    if (elevation > 0.20) {
      const t = Math.min(1.0, (elevation - 0.20) / 0.5);
      return this.rayleighColorOut.setHex(0x9bc2ff).lerp(this.tempColorA.setHex(0x71a5f5), t);
    } else if (elevation < -0.15) {
      return this.rayleighColorOut.setHex(0x060a14);
    }

    const t = (elevation + 0.15) / 0.35;

    if (t > 0.55) {
      const subT = (t - 0.55) / 0.45;
      return this.rayleighColorOut.setHex(0xff9a2b).lerp(this.tempColorA.setHex(0x8cb4ff), subT);
    } else if (t > 0.25) {
      const subT = (t - 0.25) / 0.30;
      return this.rayleighColorOut.setHex(0xeb481e).lerp(this.tempColorA.setHex(0xff9a2b), subT);
    } else {
      const subT = t / 0.25;
      return this.rayleighColorOut.setHex(0x18102e).lerp(this.tempColorA.setHex(0xeb481e), subT);
    }
  }

  public getAtmosphericHorizonColor(): THREE.Color {
    const elev = this.getSunElevation();
    if (elev > -0.12 && elev < 0.22) {
      const goldenIntensity = 1.0 - Math.abs(elev - 0.05) / 0.17;
      return this.horizonColorOut.setHex(0xf05020).lerp(this.tempColorA.setHex(0xffb238), Math.max(0, Math.min(1, goldenIntensity)));
    }
    return this.horizonColorOut.copy(this.horizonColor);
  }

  public dispose() {
    this.farShadowTarget?.dispose();
    this.farShadowTarget = null;
    this.farDepthMaterial?.dispose();
    this.farDepthMaterial = null;
  }
}
