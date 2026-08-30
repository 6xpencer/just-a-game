/**
 * M4A1-style assault rifle viewmodel (CoD Modern Warfare feel).
 * Rendered in a separate overlay scene on top of the world.
 *
 * Controls mapping (per user request):
 *   RIGHT mouse button = FIRE (full auto, 800 RPM)
 *   LEFT  mouse button = AIM DOWN SIGHTS
 */
import * as THREE from 'three';
import { SoundEngine } from './audio';

export interface WeaponCtx {
  adsHeld: boolean;
  fireHeld: boolean;
  moveSpeed: number; // 0..1 normalized horizontal speed
  sprinting: boolean;
  crouching: boolean;
  onGround: boolean;
  lookDX: number; // raw mouse delta this frame (already sensitivity-scaled)
  lookDY: number;
  reloadPressed: boolean; // edge trigger
}

export interface WeaponEvents {
  onFire: (spread: number, adsT: number) => void;
  onDryFire: () => void;
}

const MAG_SIZE = 30;
const RESERVE_MAX = 300;
const RPM = 800;
const RELOAD_DUR = 2.15;
const ADS_TIME = 0.22;

function flashTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(64, 64, 2, 64, 64, 62);
  g.addColorStop(0, 'rgba(255,255,235,1)');
  g.addColorStop(0.25, 'rgba(255,210,120,0.95)');
  g.addColorStop(0.6, 'rgba(255,140,40,0.5)');
  g.addColorStop(1, 'rgba(255,120,20,0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(64, 64, 62, 0, Math.PI * 2);
  ctx.fill();
  // star spikes
  ctx.fillStyle = 'rgba(255,230,160,0.9)';
  ctx.translate(64, 64);
  for (let i = 0; i < 6; i++) {
    ctx.rotate(Math.PI / 3);
    ctx.beginPath();
    ctx.moveTo(0, -3);
    ctx.lineTo(58, 0);
    ctx.lineTo(0, 3);
    ctx.closePath();
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

interface Shell {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  rvel: THREE.Vector3;
  life: number;
}

export class Weapon {
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly group = new THREE.Group();

  ammo = MAG_SIZE;
  reserve = 150;
  readonly magSize = MAG_SIZE;

  adsT = 0; // 0 hip .. 1 ads
  reloading = false;
  reloadT = 0;
  deployT = 0;

  /** current view recoil applied to camera (radians) */
  recoilPitch = 0;
  recoilYaw = 0;
  /** last computed spread (radians) for crosshair UI */
  currentSpread = 0.026;

  private cooldown = 0;
  private heat = 0;
  private triggerWasHeld = false;
  private flashT = 0;
  private time = 0;
  private sprintBlend = 0;
  private lookSX = 0; // smoothed look delta
  private lookSY = 0;
  private bobPhase = 0;
  private kickZ = 0;
  private kickRot = 0;

  private flashGroup!: THREE.Group;
  private flashLight!: THREE.PointLight;
  private magGroup!: THREE.Group;
  private shells: Shell[] = [];
  private shellPool: THREE.Mesh[] = [];

  private matMetal: THREE.MeshStandardMaterial;
  private matPolymer: THREE.MeshStandardMaterial;

  constructor(
    private sfx: SoundEngine,
    private events: WeaponEvents,
    aspect: number
  ) {
    this.camera = new THREE.PerspectiveCamera(50, aspect, 0.01, 6);

    this.matMetal = new THREE.MeshStandardMaterial({ color: 0x34343a, metalness: 0.4, roughness: 0.52 });
    this.matPolymer = new THREE.MeshStandardMaterial({ color: 0x3c3c44, metalness: 0.1, roughness: 0.8 });

    // overlay scene lighting — bright midday key + fill
    const amb = new THREE.AmbientLight(0xffffff, 1.1);
    const key = new THREE.DirectionalLight(0xfff3e0, 2.6);
    key.position.set(0.8, 1.2, 0.5);
    const fill = new THREE.DirectionalLight(0xcfe0ee, 1.0);
    fill.position.set(-1, 0.3, -0.4);
    const rim = new THREE.DirectionalLight(0xffe0b8, 0.9);
    rim.position.set(-0.6, 0.2, 1);
    this.scene.add(amb, key, fill, rim);

    this.buildModel();
    this.flashGroup = this.buildFlash();
    this.flashLight = new THREE.PointLight(0xffc873, 0, 4, 2);
    this.flashLight.position.set(0, 0.01, -0.72);
    this.group.add(this.flashGroup, this.flashLight);

    this.camera.add(this.group);
    this.scene.add(this.camera);

    this.initShellPool();
  }

  // ------------------------------------------------------------------ model

  private buildModel() {
    const g = this.group;
    const M = this.matMetal;
    const P = this.matPolymer;

    const box = (
      w: number, h: number, d: number,
      x: number, y: number, z: number,
      mat: THREE.Material, rx = 0, ry = 0, rz = 0
    ) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
      m.position.set(x, y, z);
      m.rotation.set(rx, ry, rz);
      g.add(m);
      return m;
    };
    const cyl = (
      r: number, len: number,
      x: number, y: number, z: number,
      mat: THREE.Material, axis: 'x' | 'y' | 'z' = 'z', rTop = r
    ) => {
      const geo = new THREE.CylinderGeometry(rTop, r, len, 14);
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      if (axis === 'z') m.rotation.x = Math.PI / 2;
      if (axis === 'x') m.rotation.z = Math.PI / 2;
      g.add(m);
      return m;
    };

    // receivers
    box(0.064, 0.068, 0.24, 0, 0.012, -0.10, M);           // upper
    box(0.058, 0.072, 0.17, 0, -0.043, -0.055, P);          // lower
    box(0.02, 0.02, 0.05, 0.036, 0.02, -0.06, M);           // ejection port lid
    box(0.03, 0.014, 0.05, 0, 0.052, 0.028, M);             // charging handle

    // handguard + rail
    box(0.06, 0.06, 0.31, 0, 0.008, -0.365, P);
    box(0.064, 0.012, 0.31, 0, 0.045, -0.365, M);
    for (let i = 0; i < 7; i++) box(0.05, 0.006, 0.012, 0, 0.052, -0.24 - i * 0.042, M);
    // mlok slots
    for (let i = 0; i < 5; i++) box(0.062, 0.008, 0.024, 0, -0.02, -0.27 - i * 0.05, M);

    // barrel + muzzle device
    cyl(0.011, 0.16, 0, 0.012, -0.585, M);
    cyl(0.017, 0.068, 0, 0.012, -0.665, M);
    cyl(0.019, 0.012, 0, 0.012, -0.695, M);

    // front folded sight
    box(0.016, 0.02, 0.035, 0, 0.062, -0.5, M);

    // red dot sight (HoloStyle)
    box(0.03, 0.022, 0.065, 0, 0.062, -0.075, M);
    const tubeMat = new THREE.MeshStandardMaterial({ color: 0x111114, metalness: 0.7, roughness: 0.35 });
    cyl(0.028, 0.062, 0, 0.088, -0.075, tubeMat);
    const ringMat = new THREE.MeshStandardMaterial({ color: 0x111114, metalness: 0.7, roughness: 0.35, side: THREE.DoubleSide });
    const frontRing = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, 0.014, 16, 1, true), ringMat);
    frontRing.rotation.x = Math.PI / 2;
    frontRing.position.set(0, 0.088, -0.104);
    g.add(frontRing);
    const rearRing = frontRing.clone();
    rearRing.position.set(0, 0.088, -0.046);
    g.add(rearRing);
    const glass = new THREE.Mesh(
      new THREE.CircleGeometry(0.024, 16),
      new THREE.MeshBasicMaterial({ color: 0x223311, transparent: true, opacity: 0.22, side: THREE.DoubleSide })
    );
    glass.position.set(0, 0.088, -0.095);
    g.add(glass);
    const dot = new THREE.Mesh(
      new THREE.CircleGeometry(0.0028, 10),
      new THREE.MeshBasicMaterial({ color: 0xff3b30, transparent: true, opacity: 0.95, depthTest: false })
    );
    dot.renderOrder = 10;
    dot.position.set(0, 0.088, -0.05);
    g.add(dot);

    // magazine (curved 30rd)
    this.magGroup = new THREE.Group();
    const mag1 = new THREE.Mesh(new THREE.BoxGeometry(0.034, 0.1, 0.064), P);
    mag1.position.set(0, -0.045, 0);
    const mag2 = new THREE.Mesh(new THREE.BoxGeometry(0.034, 0.085, 0.064), P);
    mag2.position.set(0, -0.125, 0.012);
    mag2.rotation.x = 0.28;
    const magBase = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.014, 0.07), M);
    magBase.position.set(0, -0.163, 0.026);
    magBase.rotation.x = 0.28;
    this.magGroup.add(mag1, mag2, magBase);
    this.magGroup.position.set(0, -0.08, -0.03);
    this.magGroup.rotation.x = 0.06;
    g.add(this.magGroup);

    // grip + trigger
    box(0.034, 0.095, 0.05, 0, -0.108, 0.038, P, -0.3);
    box(0.03, 0.012, 0.05, 0, -0.082, 0.005, M, 0, 0, 0);

    // buffer tube + stock
    cyl(0.019, 0.1, 0, 0.014, 0.06, M);
    box(0.05, 0.086, 0.13, 0, 0.004, 0.155, P);
    box(0.055, 0.098, 0.022, 0, 0.0, 0.222, P);
    box(0.02, 0.05, 0.1, 0, -0.038, 0.13, P, 0.1);

    // angled foregrip
    box(0.03, 0.085, 0.036, 0, -0.052, -0.44, P, 0.38);
  }

  private buildFlash(): THREE.Group {
    const grp = new THREE.Group();
    const tex = flashTexture();
    const mat = new THREE.MeshBasicMaterial({
      map: tex,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const p1 = new THREE.Mesh(new THREE.PlaneGeometry(0.34, 0.34), mat);
    const p2 = p1.clone();
    p2.rotation.y = Math.PI / 2;
    const p3 = p1.clone();
    p3.rotation.x = Math.PI / 2;
    grp.add(p1, p2, p3);
    grp.position.set(0, 0.012, -0.73);
    grp.visible = false;
    return grp;
  }

  private initShellPool() {
    const mat = new THREE.MeshStandardMaterial({ color: 0xc9a23a, metalness: 0.9, roughness: 0.32 });
    for (let i = 0; i < 18; i++) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.008, 0.026), mat);
      m.visible = false;
      this.scene.add(m);
      this.shellPool.push(m);
    }
  }

  // ------------------------------------------------------------------ public

  reset(fullAmmo: boolean) {
    this.ammo = MAG_SIZE;
    this.reserve = fullAmmo ? 150 : this.reserve;
    this.reloading = false;
    this.adsT = 0;
    this.heat = 0;
    this.recoilPitch = 0;
    this.recoilYaw = 0;
    this.deployT = 0.7;
    this.cooldown = 0;
    this.kickZ = 0;
    this.kickRot = 0;
  }

  addReserve(n: number) {
    this.reserve = Math.min(RESERVE_MAX, this.reserve + n);
  }

  get reloadPct(): number {
    return this.reloading ? Math.min(1, this.reloadT / RELOAD_DUR) : 0;
  }

  get isSprintBlocked(): boolean {
    return this.events ? false : false;
  }

  update(dt: number, ctx: WeaponCtx) {
    this.time += dt;
    this.cooldown -= dt;
    this.heat = Math.max(0, this.heat - dt * 2.4);
    if (this.deployT > 0) this.deployT = Math.max(0, this.deployT - dt);

    // smoothed look for weapon lag/sway
    const k = 1 - Math.exp(-dt * 14);
    this.lookSX += (ctx.lookDX - this.lookSX) * k;
    this.lookSY += (ctx.lookDY - this.lookSY) * k;

    // ADS blend
    const wantAds = ctx.adsHeld && !ctx.sprinting && !this.reloading && this.deployT <= 0;
    const adsSpeed = dt / ADS_TIME;
    this.adsT += THREE.MathUtils.clamp((wantAds ? 1 : -1) * adsSpeed, -adsSpeed * 2, adsSpeed * 2);
    this.adsT = THREE.MathUtils.clamp(this.adsT, 0, 1);

    // sprint pose blend
    const sprintTarget = ctx.sprinting && !wantAds ? 1 : 0;
    this.sprintBlend += (sprintTarget - this.sprintBlend) * (1 - Math.exp(-dt * 9));

    // reload input
    if (ctx.reloadPressed && !this.reloading && this.ammo < MAG_SIZE && this.reserve > 0 && this.deployT <= 0) {
      this.startReload();
    }

    if (this.reloading) {
      this.updateReloadTimeline(dt);
    } else {
      // trigger
      const canFire = ctx.fireHeld && this.cooldown <= 0 && this.deployT <= 0 && !ctx.sprinting;
      if (canFire) {
        if (this.ammo > 0) {
          this.fire(ctx);
        } else {
          this.cooldown = 0.3;
          this.sfx.dryFire();
          this.events.onDryFire();
          if (this.reserve > 0) this.startReload();
        }
      }
    }

    this.updateSpread(ctx);
    this.updateRecoilDecay(dt);
    this.updatePose(dt, ctx);
    this.updateFlash(dt);
    this.updateShells(dt);
  }

  // ------------------------------------------------------------------ firing

  private fire(ctx: WeaponCtx) {
    this.ammo--;
    this.cooldown = 60 / RPM;
    this.events.onFire(this.currentSpread, this.adsT);

    // recoil kick (MW-style: vertical + slight random horizontal)
    const adsMul = 1 - this.adsT * 0.35;
    this.recoilPitch += (0.0135 + Math.random() * 0.004) * adsMul;
    this.recoilYaw += (Math.random() - 0.5) * 0.0075 * adsMul;
    this.heat = Math.min(6, this.heat + 1);
    this.kickZ = Math.min(0.05, this.kickZ + 0.028);
    this.kickRot += (Math.random() - 0.3) * 0.06;

    // muzzle flash
    this.flashT = 0.045;
    this.flashGroup.visible = true;
    this.flashGroup.rotation.z = Math.random() * Math.PI * 2;
    const s = 0.8 + Math.random() * 0.6;
    this.flashGroup.scale.set(s, s, s);
    this.flashLight.intensity = 30;

    this.sfx.gunshot();
    this.ejectShell();
    void ctx;
  }

  private ejectShell() {
    const shell = this.shellPool.find((m) => !m.visible);
    if (!shell) return;
    const origin = new THREE.Vector3(0.045, 0.0, -0.07);
    this.group.updateMatrixWorld();
    origin.applyMatrix4(this.group.matrixWorld);
    shell.position.copy(origin);
    shell.visible = true;
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.camera.quaternion);
    const vel = right
      .clone()
      .multiplyScalar(1.1 + Math.random() * 0.5)
      .add(up.multiplyScalar(1.4 + Math.random() * 0.5));
    this.shells.push({
      mesh: shell,
      vel,
      rvel: new THREE.Vector3(Math.random() * 14 - 7, Math.random() * 14 - 7, Math.random() * 14 - 7),
      life: 0.85,
    });
  }

  startReload() {
    if (this.reloading || this.ammo >= this.magSize || this.reserve <= 0) return;
    this.reloading = true;
    this.reloadT = 0;
    this.sfx.magOut();
  }

  private updateReloadTimeline(dt: number) {
    const prev = this.reloadT;
    this.reloadT += dt;
    if (prev < 0.95 && this.reloadT >= 0.95) this.sfx.magIn();
    if (prev < 1.72 && this.reloadT >= 1.72) this.sfx.boltRack();
    if (this.reloadT >= RELOAD_DUR) {
      this.reloading = false;
      const need = this.magSize - this.ammo;
      const take = Math.min(need, this.reserve);
      this.ammo += take;
      this.reserve -= take;
    }
  }

  private updateSpread(ctx: WeaponCtx) {
    const base = THREE.MathUtils.lerp(0.027, 0.0032, this.adsT);
    const move = ctx.moveSpeed * THREE.MathUtils.lerp(0.016, 0.004, this.adsT);
    const air = ctx.onGround ? 0 : 0.035;
    const crouch = ctx.crouching ? 0.82 : 1;
    const heatAdd = Math.min(0.013, this.heat * 0.0028);
    this.currentSpread = (base + move + air + heatAdd) * crouch;
  }

  private updateRecoilDecay(dt: number) {
    const rec = Math.exp(-dt * 9.5);
    this.recoilPitch *= rec;
    this.recoilYaw *= rec;
    this.kickZ *= Math.exp(-dt * 11);
    this.kickRot *= Math.exp(-dt * 11);
  }

  // -------------------------------------------------------------------- pose

  private updatePose(dt: number, ctx: WeaponCtx) {
    const g = this.group;

    // key poses
    const hipPos = new THREE.Vector3(0.19, -0.175, -0.44);
    const hipRot = new THREE.Euler(0.012, -0.05, 0);
    const adsPos = new THREE.Vector3(0, -0.088, -0.3);
    const adsRot = new THREE.Euler(0, 0, 0);
    const sprintPos = new THREE.Vector3(0.13, -0.22, -0.36);
    const sprintRot = new THREE.Euler(0.42, 0.5, 0.12);

    // blend hip <-> ads
    const t = this.adsT;
    const pos = hipPos.clone().lerp(adsPos, t);
    const rot = new THREE.Euler(
      THREE.MathUtils.lerp(hipRot.x, adsRot.x, t),
      THREE.MathUtils.lerp(hipRot.y, adsRot.y, t),
      THREE.MathUtils.lerp(hipRot.z, adsRot.z, t)
    );

    // sprint overlay
    pos.lerp(sprintPos, this.sprintBlend);
    rot.x = THREE.MathUtils.lerp(rot.x, sprintRot.x, this.sprintBlend);
    rot.y = THREE.MathUtils.lerp(rot.y, sprintRot.y, this.sprintBlend);
    rot.z = THREE.MathUtils.lerp(rot.z, sprintRot.z, this.sprintBlend);

    // reload dip
    if (this.reloading) {
      const p = this.reloadT / RELOAD_DUR;
      const dip = Math.sin(Math.min(1, p * 1.15) * Math.PI) * 0.9;
      rot.x += dip * 0.5;
      rot.z += dip * 0.28;
      pos.y -= dip * 0.045;
      // mag animation: out 0.30-0.75, in 0.95-1.45
      if (p * RELOAD_DUR > 0.3 && p * RELOAD_DUR < 0.95) {
        const mp = THREE.MathUtils.smoothstep(p * RELOAD_DUR, 0.3, 0.75);
        this.magGroup.position.y = -0.08 - mp * 0.16;
        this.magGroup.rotation.x = 0.06 + mp * 0.5;
        this.magGroup.visible = mp < 0.98;
      } else if (p * RELOAD_DUR >= 0.95) {
        const mp = THREE.MathUtils.smoothstep(p * RELOAD_DUR, 0.95, 1.45);
        this.magGroup.visible = true;
        this.magGroup.position.y = -0.24 + mp * 0.16;
        this.magGroup.rotation.x = 0.56 - mp * 0.5;
      } else {
        this.magGroup.visible = true;
        this.magGroup.position.y = -0.08;
        this.magGroup.rotation.x = 0.06;
      }
      // bolt slap
      if (p * RELOAD_DUR > 1.72 && p * RELOAD_DUR < 1.85) {
        pos.z += 0.012;
      }
    } else {
      this.magGroup.visible = true;
      this.magGroup.position.y = -0.08;
      this.magGroup.rotation.x = 0.06;
    }

    // idle breathing sway
    const swayMul = THREE.MathUtils.lerp(1, 0.22, this.adsT);
    const breathe = Math.sin(this.time * 1.6) * 0.0016 + Math.sin(this.time * 0.9) * 0.0009;
    pos.y += breathe * swayMul;
    pos.x += Math.cos(this.time * 1.3) * 0.001 * swayMul;

    // movement bob
    const speedF = ctx.moveSpeed * (ctx.onGround ? 1 : 0.2);
    this.bobPhase += dt * (6.2 + ctx.moveSpeed * 7.5) * (ctx.sprinting ? 1.25 : 1);
    const bobAmp = 0.006 * speedF * swayMul * (ctx.sprinting ? 1.7 : 1);
    pos.y += Math.abs(Math.sin(this.bobPhase)) * -bobAmp;
    pos.x += Math.cos(this.bobPhase) * bobAmp * 0.8;
    rot.z += Math.sin(this.bobPhase) * bobAmp * 0.35;

    // look lag sway (weapon trails behind the camera)
    const lag = THREE.MathUtils.lerp(1, 0.25, this.adsT);
    this.lookSX *= Math.exp(-dt * 10);
    this.lookSY *= Math.exp(-dt * 10);
    pos.x -= this.lookSX * 0.05 * lag;
    pos.y += this.lookSY * 0.04 * lag;
    rot.y -= this.lookSX * 0.5 * lag;
    rot.x -= this.lookSY * 0.4 * lag;

    // fire kick
    pos.z += this.kickZ;
    rot.x += this.kickRot * 0.14;

    // deploy animation
    if (this.deployT > 0) {
      const p = 1 - this.deployT / 0.7;
      const e = 1 - Math.pow(1 - p, 3);
      pos.lerp(new THREE.Vector3(0.26, -0.3, -0.5).lerp(pos, e), 1 - e);
      pos.x += (1 - e) * 0.1;
      pos.y -= (1 - e) * 0.14;
      rot.y += (1 - e) * 0.7;
      rot.x += (1 - e) * 0.35;
    }

    g.position.copy(pos);
    g.rotation.copy(rot);
  }

  private updateFlash(dt: number) {
    if (this.flashT > 0) {
      this.flashT -= dt;
      this.flashLight.intensity = 30 * (this.flashT / 0.045);
      if (this.flashT <= 0) {
        this.flashGroup.visible = false;
        this.flashLight.intensity = 0;
      }
    }
  }

  private updateShells(dt: number) {
    for (let i = this.shells.length - 1; i >= 0; i--) {
      const s = this.shells[i];
      s.life -= dt;
      s.vel.y -= 9.8 * dt;
      s.mesh.position.addScaledVector(s.vel, dt);
      s.mesh.rotation.x += s.rvel.x * dt;
      s.mesh.rotation.y += s.rvel.y * dt;
      s.mesh.rotation.z += s.rvel.z * dt;
      if (s.life <= 0 || s.mesh.position.y < -0.6) {
        s.mesh.visible = false;
        this.shells.splice(i, 1);
      }
    }
  }

  resize(aspect: number) {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  /** Weapon camera FOV stays fixed; the world camera zooms in engine. */
  get isAds(): boolean {
    return this.adsT > 0.6;
  }

  dispose() {
    this.scene.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.geometry.dispose();
        const m = o.material;
        if (Array.isArray(m)) m.forEach((mm) => mm.dispose());
        else m.dispose();
      }
    });
  }
}
