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
  public moonLight: THREE.DirectionalLight;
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

  // Multi-layered Lit 3D Clouds
  public cloudsGroup: THREE.Group;
  public volumetricCloudMesh: THREE.Mesh | null = null;
  public volumetricCloudUpperMesh: THREE.Mesh | null = null;
  public flatCloudMesh: THREE.Mesh | null = null;
  public cloudQuality: CloudQuality = 'fancy';
  public cloudBaseY: number = 104;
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

    // 2. Directional & Ambient lights
    this.sunLight = new THREE.DirectionalLight(0xfffaea, 1.35);
    this.sunLight.castShadow = true;
    this.setupShadowCamera();
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    this.moonLight = new THREE.DirectionalLight(0x4477bb, 0.28);
    this.scene.add(this.moonLight);
    this.scene.add(this.moonLight.target);

    this.ambientLight = new THREE.AmbientLight(0xffffff, 0.58);
    this.scene.add(this.ambientLight);

    // Natural sky-to-ground hemisphere ambient bounce
    this.hemisphereLight = new THREE.HemisphereLight(0xd0e8ff, 0x759850, 0.48);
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

    // Moon Phase Textures (8 authentic lunar phases rotating through cycles)
    this.moonTextures = this.createMoonPhaseTextures();
    const initialMoonTex = this.moonTextures[this.currentMoonPhase] || this.createMoonTexture(this.currentMoonPhase);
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

    // 5. Multi-layered Lit 3D Cloud system at y = 104
    this.cloudsGroup = new THREE.Group();
    this.scene.add(this.cloudsGroup);
    this.buildClouds();

    // Initialize orbital vectors cleanly at construction time
    this.computeSunDirection(this.time, this.sunDir);
    this.moonDir.copy(this.sunDir).negate();
    this.sunWorldPos.copy(this.sunDir).multiplyScalar(CELESTIAL_RADIUS);
  }

  public setupShadowCamera() {
    this.sunLight.shadow.mapSize.width = Math.max(1, this.shadowResolution || 2048);
    this.sunLight.shadow.mapSize.height = Math.max(1, this.shadowResolution || 2048);
    this.sunLight.shadow.camera.near = 10;
    this.sunLight.shadow.camera.far = 340;
    this.sunLight.shadow.camera.left = -this.shadowFrustumHalf;
    this.sunLight.shadow.camera.right = this.shadowFrustumHalf;
    this.sunLight.shadow.camera.top = this.shadowFrustumHalf;
    this.sunLight.shadow.camera.bottom = -this.shadowFrustumHalf;
    this.sunLight.shadow.bias = -0.0005;
    this.sunLight.shadow.normalBias = 0.035;
    this.sunLight.shadow.camera.updateProjectionMatrix();
  }

  public setShadowFrustum(halfSize: number) {
    this.shadowFrustumHalf = Math.max(8, halfSize);
    this.sunLight.shadow.camera.left = -this.shadowFrustumHalf;
    this.sunLight.shadow.camera.right = this.shadowFrustumHalf;
    this.sunLight.shadow.camera.top = this.shadowFrustumHalf;
    this.sunLight.shadow.camera.bottom = -this.shadowFrustumHalf;
    this.sunLight.shadow.camera.updateProjectionMatrix();
  }

  public setShadowResolution(res: number) {
    this.shadowResolution = res;
    if (res <= 0) {
      this.sunLight.shadow.autoUpdate = false;
    } else {
      this.sunLight.castShadow = true;
      this.sunLight.shadow.autoUpdate = true;
      this.sunLight.shadow.mapSize.width = res;
      this.sunLight.shadow.mapSize.height = res;
      if (this.sunLight.shadow.map) {
        this.sunLight.shadow.map.dispose();
        this.sunLight.shadow.map = null as unknown as THREE.WebGLRenderTarget;
      }
      this.sunLight.shadow.camera.updateProjectionMatrix();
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
    const texelWorldSize = (this.shadowFrustumHalf * 2) / res;

    // Quantize shadow light direction slightly (12-tick steps) & clamp minimum elevation
    // so shadow edges remain rock-solid without per-frame rotation shimmer
    const quantizedTicks = Math.round(this.time / 12) * 12;
    const lightForward = this.computeSunDirection(quantizedTicks, this.tempVecA);
    if (lightForward.y < 0.14) {
      lightForward.y = 0.14;
      lightForward.normalize();
    }

    const worldUp = Math.abs(lightForward.y) > 0.98
      ? this.tempVecB.set(0, 0, 1)
      : this.tempVecB.set(0, 1, 0);
    const right = this.tempRight.crossVectors(worldUp, lightForward).normalize();
    const up = this.tempUp.crossVectors(lightForward, right).normalize();

    // Project playerPos onto the light's XY plane and snap to discrete texel increments
    const projX = playerPos.dot(right);
    const projY = playerPos.dot(up);
    const projZ = playerPos.dot(lightForward);

    const snappedX = Math.floor(projX / texelWorldSize) * texelWorldSize;
    const snappedY = Math.floor(projY / texelWorldSize) * texelWorldSize;
    const snappedZ = Math.floor(projZ / texelWorldSize) * texelWorldSize;

    // Reconstruct snapped target position in world space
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
  }

  private createSunTexture(): THREE.CanvasTexture {
    if (typeof document === 'undefined') {
      return new THREE.CanvasTexture({} as HTMLCanvasElement);
    }
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext('2d')!;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, 64, 64);

    // Subtle soft outer voxel aura (main bloom handled by sunGlowMesh + SkyDome Mie)
    const aura = ctx.createRadialGradient(32, 32, 12, 32, 32, 31);
    aura.addColorStop(0.0, 'rgba(255, 224, 110, 0.55)');
    aura.addColorStop(0.55, 'rgba(255, 168, 48, 0.16)');
    aura.addColorStop(1.0, 'rgba(255, 110, 20, 0.0)');
    ctx.fillStyle = aura;
    ctx.fillRect(0, 0, 64, 64);

    // Tack-sharp iconic stepped voxel Sun core (pixel-crisp layered golden square)
    ctx.fillStyle = '#f5a623';
    ctx.fillRect(16, 16, 32, 32);

    ctx.fillStyle = '#ffd24c';
    ctx.fillRect(18, 18, 28, 28);

    ctx.fillStyle = '#ffef8a';
    ctx.fillRect(21, 21, 22, 22);

    ctx.fillStyle = '#fffbe0';
    ctx.fillRect(24, 24, 16, 16);

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(27, 27, 10, 10);

    const tex = new THREE.CanvasTexture(canvas);
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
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

    const grad = ctx.createRadialGradient(cx, cy, 14, cx, cy, 128);
    grad.addColorStop(0.00, 'rgba(255, 255, 245, 0.95)');
    grad.addColorStop(0.18, 'rgba(255, 235, 145, 0.68)');
    grad.addColorStop(0.42, 'rgba(255, 180, 55, 0.32)');
    grad.addColorStop(0.70, 'rgba(255, 125, 20, 0.10)');
    grad.addColorStop(0.90, 'rgba(255, 80, 10, 0.03)');
    grad.addColorStop(1.00, 'rgba(255, 50, 5, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 256, 256);

    ctx.save();
    for (let i = 0; i < 8; i++) {
      const angle = (i * Math.PI) / 4;
      const gradRay = ctx.createRadialGradient(cx, cy, 10, cx, cy, 126);
      gradRay.addColorStop(0, 'rgba(255, 250, 210, 0.35)');
      gradRay.addColorStop(0.5, 'rgba(255, 190, 80, 0.12)');
      gradRay.addColorStop(1, 'rgba(255, 120, 20, 0.0)');
      ctx.fillStyle = gradRay;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, 126, angle - 0.05, angle + 0.05);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();

    const tex = new THREE.CanvasTexture(canvas);
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearFilter;
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  private createMoonPhaseTextures(): THREE.CanvasTexture[] {
    if (typeof document === 'undefined') {
      return [new THREE.CanvasTexture({} as HTMLCanvasElement)];
    }
    const textures: THREE.CanvasTexture[] = [];
    for (let p = 0; p < 8; p++) {
      textures.push(this.createMoonTexture(p));
    }
    return textures;
  }

  public createMoonTexture(phaseIndex: number = 4): THREE.CanvasTexture {
    if (typeof document === 'undefined') {
      return new THREE.CanvasTexture({} as HTMLCanvasElement);
    }
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext('2d')!;
    ctx.imageSmoothingEnabled = true;

    const cx = 64;
    const cy = 64;
    const R = 44;

    const halo = ctx.createRadialGradient(cx, cy, R - 6, cx, cy, 64);
    halo.addColorStop(0.0, 'rgba(215, 235, 255, 0.65)');
    halo.addColorStop(0.6, 'rgba(165, 205, 255, 0.22)');
    halo.addColorStop(1.0, 'rgba(120, 170, 255, 0.0)');
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(cx, cy, 64, 0, Math.PI * 2);
    ctx.fill();

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.clip();

    ctx.fillStyle = '#f0f4fc';
    ctx.fillRect(cx - R, cy - R, R * 2, R * 2);

    const maria = [
      { x: cx - 30, y: cy - 28, w: 26, h: 18, c: '#9bb0ca' },
      { x: cx - 24, y: cy - 22, w: 18, h: 12, c: '#7b92b3' },
      { x: cx - 18, y: cy - 18, w: 8, h: 6, c: '#617999' },
      { x: cx + 4, y: cy - 20, w: 28, h: 22, c: '#9bb0ca' },
      { x: cx + 10, y: cy - 16, w: 18, h: 14, c: '#788fae' },
      { x: cx + 16, y: cy - 12, w: 8, h: 6, c: '#617999' },
      { x: cx - 22, y: cy + 8, w: 24, h: 24, c: '#93a9c7' },
      { x: cx - 16, y: cy + 14, w: 14, h: 14, c: '#6b83a2' },
      { x: cx - 12, y: cy + 18, w: 6, h: 6, c: '#546b8b' },
      { x: cx + 12, y: cy + 12, w: 20, h: 18, c: '#9bb0ca' },
      { x: cx + 18, y: cy + 16, w: 10, h: 10, c: '#7187a4' },
      { x: cx - R + 4, y: cy - R + 4, w: R * 2 - 8, h: 3, c: '#ffffff' },
      { x: cx - R + 4, y: cy - R + 4, w: 3, h: R * 2 - 8, c: '#ffffff' }
    ];

    for (const m of maria) {
      ctx.fillStyle = m.c;
      ctx.beginPath();
      ctx.arc(m.x + m.w / 2, m.y + m.h / 2, Math.min(m.w, m.h) / 2, 0, Math.PI * 2);
      ctx.fill();
    }

    if (phaseIndex === 0) {
      ctx.fillStyle = 'rgba(7, 11, 20, 0.95)';
      ctx.fillRect(cx - R, cy - R, R * 2, R * 2);

      ctx.strokeStyle = 'rgba(160, 200, 255, 0.18)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(cx, cy, R - 1, 0, Math.PI * 2);
      ctx.stroke();
    } else if (phaseIndex !== 4) {
      const isWaxing = phaseIndex >= 1 && phaseIndex <= 3;
      const isWaning = phaseIndex >= 5 && phaseIndex <= 7;

      ctx.fillStyle = 'rgba(6, 10, 18, 0.94)';

      for (let y = cy - R; y <= cy + R; y++) {
        const dy = y - cy;
        const rSq = R * R - dy * dy;
        if (rSq < 0) continue;
        const w = Math.sqrt(rSq);
        const xLeft = cx - w;
        const xRight = cx + w;

        if (isWaxing) {
          const xTerm = cx + w * Math.cos((phaseIndex * Math.PI) / 4);
          ctx.fillRect(xLeft, y, Math.max(0, xTerm - xLeft), 1);
        } else if (isWaning) {
          const xTerm = cx - w * Math.cos(((8 - phaseIndex) * Math.PI) / 4);
          ctx.fillRect(xTerm, y, Math.max(0, xRight - xTerm), 1);
        }
      }

      const pAngle = (phaseIndex * Math.PI) / 4;
      ctx.strokeStyle = 'rgba(10, 16, 28, 0.50)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      const termXOffset = isWaxing ? Math.cos(pAngle) : -Math.cos(((8 - phaseIndex) * Math.PI) / 4);
      ctx.ellipse(cx + termXOffset * R * 0.5, cy, Math.max(1, Math.abs(termXOffset) * R * 0.5), R, 0, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.restore();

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
    const grad = ctx.createRadialGradient(128, 128, 14, 128, 128, 128);
    grad.addColorStop(0, 'rgba(225, 242, 255, 0.88)');
    grad.addColorStop(0.24, 'rgba(170, 215, 255, 0.48)');
    grad.addColorStop(0.55, 'rgba(105, 165, 255, 0.18)');
    grad.addColorStop(0.85, 'rgba(60, 110, 240, 0.04)');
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
    this.cloudQuality = quality;
    this.buildClouds();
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

          vec3 dayLit = uCloudTint * mix(0.62, 1.04, sunWrap + topBoost);
          vec3 goldenRim = mix(vec3(1.0, 0.34, 0.07), uSunColor, 0.45) * goldenWindow * (0.30 + 0.75 * sunRim) * (1.0 - uRainFactor * 0.7);
          vec3 nightShade = vec3(0.025, 0.045, 0.12) * mix(0.75, 1.15, max(N.y, 0.0));

          vec3 finalCol = baseCol * mix(dayLit, nightShade, uNightFactor * 0.82);
          finalCol += baseCol * goldenRim * 0.58;

          // Overcast storm flattening
          finalCol = mix(finalCol, uCloudTint * 0.65, uRainFactor * 0.45);

          // Soft radial horizon fade so cloud sheets drape smoothly over distant mountains
          float cloudDist = length(vCloudLocalPos.xz);
          float edgeFade = 1.0 - smoothstep(195.0, 312.0, cloudDist);

          gl_FragColor = vec4(finalCol, uOpacity * texAlpha * edgeFade);
          #include <colorspace_fragment>
        }
      `,
      transparent: true,
      side: isFlat ? THREE.DoubleSide : THREE.FrontSide,
      depthWrite: !isFlat,
      fog: false
    });

    this.cloudMaterials.push(mat);
    return mat;
  }

  private buildClouds() {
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
        // Periodic tiling pattern across the grid so scrolling wraps cleanly
        const u = (x / gridSize) * Math.PI * 2;
        const v = (z / gridSize) * Math.PI * 2;
        const d =
          Math.sin(u * 2 + seedOffset * 0.3) * Math.cos(v * 2 - seedOffset * 0.2) * 0.55 +
          Math.sin(u * 4 + v * 2 + 1.1) * 0.28 +
          Math.cos(v * 5 - u * 3 + 0.7) * 0.22;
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
      canvas.width = 64;
      canvas.height = 64;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#ffffff';

      for (let i = 0; i < 20; i++) {
        const cx = Math.floor(Math.random() * 8) * 8;
        const cy = Math.floor(Math.random() * 8) * 8;
        const cw = (2 + Math.floor(Math.random() * 4)) * 8;
        const ch = (1 + Math.floor(Math.random() * 3)) * 8;
        ctx.fillRect(cx, cy, cw, ch);
      }

      tex = new THREE.CanvasTexture(canvas);
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.repeat.set(6, 6);
      tex.magFilter = THREE.NearestFilter;
      tex.minFilter = THREE.NearestFilter;
    } else {
      tex = new THREE.CanvasTexture({} as HTMLCanvasElement);
    }

    const mat = this.createCloudMaterial(0.70, true, tex);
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

    this.moonLight.position.copy(playerPos).addScaledVector(this.moonDir, SUN_LIGHT_DISTANCE);
    this.moonLight.target.position.copy(playerPos);
    this.moonLight.target.updateMatrixWorld();

    // Multi-layered drifting clouds at y = 104
    const isOverworld = dimension === 'overworld';
    this.cloudsGroup.visible = isOverworld && this.cloudQuality !== 'off';
    if (this.cloudsGroup.visible) {
      this.cloudOffset.x += dt * 0.9;
      this.cloudOffset.y += dt * 0.35;
      const cloudPeriod = 640;
      const cx = (((playerPos.x + this.cloudOffset.x) % cloudPeriod) + cloudPeriod) % cloudPeriod;
      const cz = (((playerPos.z + this.cloudOffset.y) % cloudPeriod) + cloudPeriod) % cloudPeriod;
      this.cloudsGroup.position.set(
        playerPos.x - cx + cloudPeriod / 2,
        this.cloudBaseY,
        playerPos.z - cz + cloudPeriod / 2
      );
      if (this.volumetricCloudUpperMesh) {
        this.volumetricCloudUpperMesh.position.x = Math.sin(this.elapsedSeconds * 0.02) * 14;
      }
    }

    // Keep castShadow permanently enabled to avoid shader recompilation stalls; toggle shadow map autoUpdate instead
    this.sunLight.shadow.autoUpdate = isOverworld && this.shadowResolution > 0 && sunElevation > -0.10;

    // Hide sun/moon discs in Nether & End
    this.sunMesh.visible = isOverworld && sunElevation > -0.20;
    this.moonMesh.visible = isOverworld && sunElevation < 0.20;

    const skyColor = this.tempSkyColor;
    const cloudTint = this.tempCloudTint;
    let starOpacity = 0;
    let nightFactor = 0;

    if (dimension === 'nether') {
      skyColor.setHex(0x350808);
      this.zenithColor.setHex(0x1f0404);
      this.horizonColor.setHex(0x55120a);
      this.sunColor.setHex(0xff5522);
      this.ambientLight.intensity = 0.42;
      this.ambientLight.color.setHex(0x9a3a2a);
      this.hemisphereLight.intensity = 0.32;
      this.hemisphereLight.color.setHex(0x882a1e);
      this.hemisphereLight.groundColor.setHex(0x2a0808);
      this.sunLight.intensity = 0.0;
      this.moonLight.intensity = 0.0;
      this.sunGlowMesh.visible = false;
      this.moonGlowMesh.visible = false;
    } else if (dimension === 'end') {
      skyColor.setHex(0x0c0818);
      this.zenithColor.setHex(0x05030c);
      this.horizonColor.setHex(0x1a0e2c);
      this.sunColor.setHex(0xbb88ff);
      this.ambientLight.intensity = 0.45;
      this.ambientLight.color.setHex(0x7c68a6);
      this.hemisphereLight.intensity = 0.30;
      this.hemisphereLight.color.setHex(0x6c5599);
      this.hemisphereLight.groundColor.setHex(0x20182e);
      this.sunLight.intensity = 0.0;
      this.moonLight.intensity = 0.0;
      this.sunGlowMesh.visible = false;
      this.moonGlowMesh.visible = false;
    } else if (sunElevation > 0.20) {
      // 1. Broad Sunny Daylight — crisp optical cerulean zenith & airy Horizon pale-blue mist
      const t = Math.min(1, (sunElevation - 0.20) / 0.55);
      skyColor.setHex(0xa8ceff).lerp(this.tempColorB.setHex(0x84b8fa), t);
      this.zenithColor.setHex(0x5292eb).lerp(this.tempColorB.setHex(0x4688e8), t);
      this.horizonColor.setHex(0xc8e3ff).lerp(this.tempColorB.setHex(0xb6dcff), t);
      this.sunColor.setHex(0xfff4d4).lerp(this.tempColorB.setHex(0xfffaea), t);

      this.ambientLight.intensity = THREE.MathUtils.lerp(0.48, 0.54, t) * (0.65 + 0.35 * this.rainAttenuation);
      this.ambientLight.color.setHex(0xf2f7ff);
      this.hemisphereLight.intensity = THREE.MathUtils.lerp(0.42, 0.50, t) * (0.68 + 0.32 * this.rainAttenuation);
      this.hemisphereLight.color.setHex(0xc8e4ff);
      this.hemisphereLight.groundColor.setHex(0x6e984e);

      this.sunLight.intensity = THREE.MathUtils.lerp(0.72, 1.12, t) * this.rainAttenuation;
      this.sunLight.color.copy(this.sunColor);
      this.moonLight.intensity = 0.0;

      this.sunGlowMesh.visible = rainFactor < 0.85;
      this.moonGlowMesh.visible = false;
      if (this.sunGlowMesh.material instanceof THREE.MeshBasicMaterial) {
        this.sunGlowMesh.material.color.setHex(0xffffff);
        this.sunGlowMesh.material.opacity = 1.0 - rainFactor * 0.78;
      }
      cloudTint.setHex(0xffffff).lerp(this.tempColorB.setHex(0x7d8a9c), rainFactor * 0.75);
      nightFactor = 0.0;
    } else if (sunElevation > -0.15) {
      // 2. Sunset / Sunrise (Golden Hour & Vivid Rayleigh Twilight)
      const t = (sunElevation + 0.15) / 0.35; // 0 = dusk/night, 1 = daytime
      skyColor.copy(this.getRayleighScatteringColor(sunElevation));
      this.zenithColor.setHex(0x0c1330).lerp(this.tempColorB.setHex(0x4b77c4), t);
      this.horizonColor.copy(this.getAtmosphericHorizonColor());
      this.sunColor.setHex(0xff5b24).lerp(this.tempColorB.setHex(0xffd27d), t);

      if (t > 0.5) {
        const subT = (t - 0.5) * 2;
        cloudTint.setHex(0xffa866).lerp(this.tempColorB.setHex(0xffffff), subT);
      } else {
        const subT = t * 2;
        cloudTint.setHex(0x9a5c7e).lerp(this.tempColorB.setHex(0xffa866), subT);
      }
      cloudTint.lerp(this.tempColorB.setHex(0x5d6675), rainFactor * 0.72);

      this.ambientLight.intensity = THREE.MathUtils.lerp(0.36, 0.52, t) * (0.65 + 0.35 * this.rainAttenuation);
      this.ambientLight.color.setHex(0x8899cc).lerp(this.tempColorB.setHex(0xffbd88), t);
      this.hemisphereLight.intensity = THREE.MathUtils.lerp(0.24, 0.40, t) * (0.68 + 0.32 * this.rainAttenuation);
      this.hemisphereLight.color.setHex(0x5566aa).lerp(this.tempColorB.setHex(0xffc694), t);
      this.hemisphereLight.groundColor.setHex(0x6b4a32);

      this.sunLight.intensity = THREE.MathUtils.lerp(0.0, 0.68, t) * this.rainAttenuation;
      this.sunLight.color.setHex(0xff8a3c).lerp(this.tempColorB.setHex(0xffca7a), t);
      this.moonLight.intensity = THREE.MathUtils.lerp(0.25, 0.0, t) * (0.6 + 0.4 * this.rainAttenuation);

      this.sunGlowMesh.visible = t > 0.12 && rainFactor < 0.85;
      this.moonGlowMesh.visible = t < 0.45 && rainFactor < 0.85;
      starOpacity = (1 - t) * 0.85;
      nightFactor = Math.max(0, Math.min(1, 1.0 - t * 1.15));

      if (this.sunGlowMesh.material instanceof THREE.MeshBasicMaterial) {
        const goldenFactor = THREE.MathUtils.clamp(1.0 - Math.abs(sunElevation - 0.04) / 0.16, 0.0, 1.0);
        this.sunGlowMesh.material.color.setHex(0xffffff).lerp(this.tempColorB.setHex(0xffb244), goldenFactor * 0.82);
        this.sunGlowMesh.material.opacity = (1.0 - rainFactor * 0.8) * Math.min(1, t * 1.6);
      }
    } else {
      // 3. Nighttime (Moonlit Indigo Vault + Milky Way + Twinkling Stars)
      skyColor.setHex(0x060a14);
      this.zenithColor.setHex(0x050918);
      this.horizonColor.setHex(0x0e1830);
      this.sunColor.setHex(0xff6633);

      const moonIllum = this.getMoonPhaseIllumination();
      this.ambientLight.intensity = (0.24 + 0.18 * moonIllum) * (0.7 + 0.3 * this.rainAttenuation);
      this.ambientLight.color.setHex(0x3a4c6e);
      this.hemisphereLight.intensity = (0.14 + 0.14 * moonIllum) * (0.7 + 0.3 * this.rainAttenuation);
      this.hemisphereLight.color.setHex(0x283858);
      this.hemisphereLight.groundColor.setHex(0x182014);
      this.sunLight.intensity = 0.0;
      this.moonLight.intensity = (0.14 + 0.44 * moonIllum) * (0.55 + 0.45 * this.rainAttenuation);
      this.moonLight.color.setHex(0x77aaff);

      this.sunGlowMesh.visible = false;
      this.moonGlowMesh.visible = rainFactor < 0.85;
      if (this.moonGlowMesh.material instanceof THREE.MeshBasicMaterial) {
        this.moonGlowMesh.material.opacity = (0.18 + 0.82 * moonIllum) * (1.0 - rainFactor * 0.85);
      }
      starOpacity = 1.0 * (1.0 - rainFactor * 0.85);
      nightFactor = 1.0;
      cloudTint.setHex(0x384a66).lerp(this.tempColorB.setHex(0x202836), rainFactor * 0.65);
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
        auroraStrength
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
    this.currentMoonPhase = ((Math.floor(phase) % 8) + 8) % 8;
    if (this.moonMesh && this.moonTextures[this.currentMoonPhase]) {
      (this.moonMesh.material as THREE.MeshBasicMaterial).map = this.moonTextures[this.currentMoonPhase];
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
    return this.horizonColorOut.copy(this.currentSkyColor);
  }
}
