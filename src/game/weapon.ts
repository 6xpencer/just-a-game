/**
 * Weapon system — CoD Modern Warfare style viewmodels.
 * Rendered in a separate overlay scene on top of the world.
 *
 * Loadout: slot 1 = primary (chosen pre-deploy), slot 2 = sidearm, slot 3 = knife.
 * Switch with 1 / 2 / 3 (or mouse wheel). Each weapon has its own damage,
 * fire mode, handling and special effect (burn / explosive / pierce).
 *
 * Controls mapping (per user request):
 *   LEFT  mouse button = FIRE
 *   RIGHT mouse button = AIM DOWN SIGHTS
 */
import * as THREE from 'three';
import { SoundEngine } from './audio';

export type FireMode = 'auto' | 'semi' | 'bolt';
export type WeaponEffect = 'none' | 'burn' | 'explosive' | 'pierce';
export type ShotSound = 'rifle' | 'shotgun' | 'sniper' | 'pistol';

export interface WeaponSpec {
  id: string;
  name: string;
  cls: string;
  caliber: string;
  mode: FireMode;
  rpm: number;
  /** Muzzle velocity (m/s) — drives bullet flight delay over distance. */
  muzzleVel: number;
  damage: number;
  headMult: number;
  pellets: number;
  splash?: { dmg: number; radius: number };
  burn?: { dps: number; dur: number };
  pierce?: number; // extra targets the bullet passes through
  magSize: number;
  reserveMax: number;
  reloadDur: number;
  adsTime: number;
  zoom: number; // world-FOV reduction at full ADS (deg)
  spreadHip: number;
  spreadAds: number;
  recoilPitch: number;
  recoilYaw: number;
  effect: WeaponEffect;
  effectDesc: string;
  moveMul: number;
  melee?: boolean;
  scope?: boolean;
  sfx: ShotSound;
  model: {
    kind: 'rifle' | 'pistol' | 'knife';
    barrelLen?: number;
    body?: number;
    accent?: number;
    foregrip?: boolean;
    bigScope?: boolean;
    drum?: boolean;
    wide?: boolean;
    blade?: number;
  };
}

// ------------------------------------------------------------------ catalog

export const WEAPON_SPECS: WeaponSpec[] = [
  {
    id: 'm4a1', name: 'M4A1 CARBINE', cls: 'ASSAULT RIFLE', caliber: '5.56', mode: 'auto',
    rpm: 800, muzzleVel: 880, damage: 34, headMult: 2, pellets: 1, magSize: 30, reserveMax: 300,
    reloadDur: 2.15, adsTime: 0.22, zoom: 18, spreadHip: 0.027, spreadAds: 0.0032,
    recoilPitch: 0.0135, recoilYaw: 0.0075, effect: 'none', effectDesc: 'Balanced full-auto workhorse — reliable at any range',
    moveMul: 1, sfx: 'rifle',
    model: { kind: 'rifle', barrelLen: 0.16, body: 0x34343a, accent: 0x3c3c44, foregrip: true },
  },
  {
    id: 'ak47', name: 'AK-47', cls: 'ASSAULT RIFLE', caliber: '7.62', mode: 'auto',
    rpm: 580, muzzleVel: 760, damage: 48, headMult: 2, pellets: 1, magSize: 30, reserveMax: 240,
    reloadDur: 2.4, adsTime: 0.26, zoom: 18, spreadHip: 0.032, spreadAds: 0.0042,
    recoilPitch: 0.02, recoilYaw: 0.011, effect: 'none', effectDesc: 'Heavy hitter — brutal damage, wild recoil',
    moveMul: 0.98, sfx: 'rifle',
    model: { kind: 'rifle', barrelLen: 0.2, body: 0x4a3826, accent: 0x2e2a24, foregrip: false },
  },
  {
    id: 'mp5', name: 'MP5 SMG', cls: 'SUBMACHINE GUN', caliber: '9MM', mode: 'auto',
    rpm: 920, muzzleVel: 720, damage: 25, headMult: 1.9, pellets: 1, magSize: 30, reserveMax: 330,
    reloadDur: 1.9, adsTime: 0.15, zoom: 14, spreadHip: 0.024, spreadAds: 0.005,
    recoilPitch: 0.009, recoilYaw: 0.006, effect: 'none', effectDesc: 'Blistering fire rate + fastest handling — shred up close',
    moveMul: 1.08, sfx: 'pistol',
    model: { kind: 'rifle', barrelLen: 0.07, body: 0x23252a, accent: 0x303338, foregrip: false },
  },
  {
    id: 'scar', name: 'SCAR-H MARKSMAN', cls: 'MARKSMAN RIFLE', caliber: '7.62', mode: 'semi',
    rpm: 270, muzzleVel: 840, damage: 74, headMult: 2.2, pellets: 1, magSize: 20, reserveMax: 140,
    reloadDur: 2.5, adsTime: 0.24, zoom: 26, spreadHip: 0.026, spreadAds: 0.0022,
    recoilPitch: 0.019, recoilYaw: 0.007, effect: 'pierce', pierce: 2,
    effectDesc: 'AP rounds punch through 2 extra targets in a line',
    moveMul: 0.98, sfx: 'sniper',
    model: { kind: 'rifle', barrelLen: 0.19, body: 0x5a5348, accent: 0x3a362e, foregrip: true },
  },
  {
    id: 'm24', name: 'M24 SNIPER', cls: 'SNIPER RIFLE', caliber: '.308', mode: 'bolt',
    rpm: 42, muzzleVel: 960, damage: 130, headMult: 2.5, pellets: 1, magSize: 5, reserveMax: 50,
    reloadDur: 3.1, adsTime: 0.34, zoom: 58, spreadHip: 0.05, spreadAds: 0.0006,
    recoilPitch: 0.038, recoilYaw: 0.008, effect: 'none', scope: true,
    effectDesc: 'One shot, one kill — 4x scope with spotter reticle',
    moveMul: 0.92, sfx: 'sniper',
    model: { kind: 'rifle', barrelLen: 0.26, body: 0x2c2f26, accent: 0x3d4034, bigScope: true, foregrip: false },
  },
  {
    id: 'aa12', name: 'AA-12 SHOTGUN', cls: 'COMBAT SHOTGUN', caliber: '12GA', mode: 'auto',
    rpm: 300, muzzleVel: 400, damage: 13, headMult: 1.5, pellets: 8, magSize: 8, reserveMax: 64,
    reloadDur: 2.8, adsTime: 0.2, zoom: 12, spreadHip: 0.03, spreadAds: 0.02,
    recoilPitch: 0.026, recoilYaw: 0.012, effect: 'none',
    effectDesc: '8-pellet auto-shotgun — deletes anything inside 15m',
    moveMul: 0.96, sfx: 'shotgun',
    model: { kind: 'rifle', barrelLen: 0.14, body: 0x26282c, accent: 0x1c1d20, wide: true, drum: true, foregrip: false },
  },
  {
    id: 'dragon', name: 'VX-9 DRAGON', cls: 'INCENDIARY RIFLE', caliber: '5.56-IX', mode: 'auto',
    rpm: 640, muzzleVel: 880, damage: 30, headMult: 2, pellets: 1, magSize: 30, reserveMax: 210,
    reloadDur: 2.3, adsTime: 0.22, zoom: 18, spreadHip: 0.028, spreadAds: 0.0036,
    recoilPitch: 0.015, recoilYaw: 0.008, effect: 'burn', burn: { dps: 9, dur: 3 },
    effectDesc: 'Incendiary rounds — targets burn for 9 dmg/s over 3s',
    moveMul: 1, sfx: 'rifle',
    model: { kind: 'rifle', barrelLen: 0.16, body: 0x3a2620, accent: 0x8a3b1e, foregrip: true },
  },
  {
    id: 'gl6', name: 'GL-6 THUMPER', cls: 'GRENADE LAUNCHER', caliber: '40MM', mode: 'semi',
    rpm: 90, muzzleVel: 130, damage: 35, headMult: 1, pellets: 1, splash: { dmg: 55, radius: 3.4 }, magSize: 6, reserveMax: 36,
    reloadDur: 3.2, adsTime: 0.26, zoom: 14, spreadHip: 0.02, spreadAds: 0.004,
    recoilPitch: 0.03, recoilYaw: 0.01, effect: 'explosive',
    effectDesc: 'Grenades detonate on impact — 55 AoE splash damage',
    moveMul: 0.94, sfx: 'shotgun',
    model: { kind: 'rifle', barrelLen: 0.18, body: 0x35392f, accent: 0x585c3a, wide: true, foregrip: false },
  },
];

export const SIDEARM_SPEC: WeaponSpec = {
  id: 'm1911', name: 'M1911 SIDEARM', cls: 'PISTOL', caliber: '.45', mode: 'semi',
  rpm: 320, muzzleVel: 380, damage: 40, headMult: 2, pellets: 1, magSize: 8, reserveMax: 96,
  reloadDur: 1.55, adsTime: 0.13, zoom: 12, spreadHip: 0.022, spreadAds: 0.004,
  recoilPitch: 0.017, recoilYaw: 0.006, effect: 'none',
  effectDesc: 'Reliable fallback — hard-hitting semi-auto',
  moveMul: 1.1, sfx: 'pistol',
  model: { kind: 'pistol', body: 0x2c2c30, accent: 0x3a3a40 },
};

export const KNIFE_SPEC: WeaponSpec = {
  id: 'knife', name: 'COMBAT KNIFE', cls: 'MELEE', caliber: 'STEEL', mode: 'semi',
  rpm: 110, muzzleVel: 0, damage: 160, headMult: 1.5, pellets: 1, magSize: 0, reserveMax: 0,
  reloadDur: 0, adsTime: 0.1, zoom: 0, spreadHip: 0, spreadAds: 0,
  recoilPitch: 0, recoilYaw: 0, effect: 'none', melee: true,
  effectDesc: 'One-shot grunts in silence — instant swap',
  moveMul: 1.14, sfx: 'pistol',
  model: { kind: 'knife', body: 0x2a2c30, accent: 0xc9ccd4, blade: 0.3 },
};

export function getSpecById(id: string): WeaponSpec {
  return (
    WEAPON_SPECS.find((w) => w.id === id) ??
    (id === SIDEARM_SPEC.id ? SIDEARM_SPEC : id === KNIFE_SPEC.id ? KNIFE_SPEC : WEAPON_SPECS[0])
  );
}

// ------------------------------------------------------------------- ctx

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
  onMelee: () => void;
}

const ADS_TIME_MULT = 1; // spec.adsTime drives it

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

interface SlotState {
  spec: WeaponSpec;
  group: THREE.Group | null;
  magGroup: THREE.Group | null;
  flashGroup: THREE.Group | null;
  muzzleZ: number;
  sightY: number;
  ammo: number;
  reserve: number;
}

export class Weapon {
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly group = new THREE.Group();

  adsT = 0; // 0 hip .. 1 ads
  reloading = false;
  reloadT = 0;
  deployT = 0;

  /** current view recoil applied to camera (radians) */
  recoilPitch = 0;
  recoilYaw = 0;
  /** last computed spread (radians) for crosshair UI */
  currentSpread = 0.026;

  private slots: SlotState[] = [];
  private activeSlot = 0;
  private switchT = 0; // holster/raise transition
  private switchTarget = -1;

  private cooldown = 0;
  private heat = 0;
  private triggerLatched = false;
  private flashT = 0;
  private time = 0;
  private sprintBlend = 0;
  private lookSX = 0; // smoothed look delta
  private lookSY = 0;
  private bobPhase = 0;
  private kickZ = 0;
  private kickRot = 0;
  private swingT = 0;

  private flashLight!: THREE.PointLight;
  private flashTex = flashTexture();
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

    this.camera.add(this.group);
    this.scene.add(this.camera);

    this.flashLight = new THREE.PointLight(0xffc873, 0, 4, 2);
    this.group.add(this.flashLight);

    // default loadout slots (primary replaced by engine via equipLoadout)
    this.setSlotSpec(0, WEAPON_SPECS[0].id);
    this.setSlotSpec(1, SIDEARM_SPEC.id);
    this.setSlotSpec(2, KNIFE_SPEC.id);
    this.applySlot(0);

    this.initShellPool();
  }

  // ------------------------------------------------------------- slots

  /** Build (or rebuild) a slot around a weapon spec. */
  setSlotSpec(slot: number, specId: string) {
    const spec = getSpecById(specId);
    const prev = this.slots[slot];
    if (prev?.group) {
      this.group.remove(prev.group);
      this.disposeGroup(prev.group);
      prev.group = null;
    }
    const st: SlotState = {
      spec,
      group: null,
      magGroup: null,
      flashGroup: null,
      muzzleZ: -0.72,
      sightY: 0.088,
      ammo: spec.magSize,
      reserve: Math.min(spec.reserveMax, Math.ceil(spec.reserveMax * 0.6)),
    };
    if (prev) {
      st.ammo = prev.ammo < prev.spec.magSize ? prev.ammo : spec.magSize;
      st.reserve = prev.reserve;
      if (prev.spec.id !== spec.id) {
        st.ammo = spec.magSize;
        st.reserve = Math.min(spec.reserveMax, Math.max(st.reserve, Math.ceil(spec.reserveMax * 0.6)));
      }
    }
    this.slots[slot] = st;
    this.buildSlotModel(slot);
    if (slot === this.activeSlot) this.applySlot(slot);
  }

  /** Select the loadout's primary weapon (slot 1) with a fresh magazine. */
  equipPrimary(specId: string) {
    const cur = this.slots[0];
    const fresh = !cur || cur.spec.id !== specId;
    this.setSlotSpec(0, specId);
    if (fresh) {
      this.slots[0].ammo = this.slots[0].spec.magSize;
      this.slots[0].reserve = Math.min(this.slots[0].spec.reserveMax, Math.ceil(this.slots[0].spec.reserveMax * 0.6));
    }
    if (this.activeSlot === 0) this.applySlot(0);
  }

  /** Full loadout (re)build — used on every run start. */
  equipLoadout(primaryId: string) {
    this.setSlotSpec(0, primaryId);
    this.slots[0].ammo = this.slots[0].spec.magSize;
    this.slots[0].reserve = Math.min(this.slots[0].spec.reserveMax, Math.ceil(this.slots[0].spec.reserveMax * 0.6));
    this.slots[1].ammo = SIDEARM_SPEC.magSize;
    this.slots[1].reserve = SIDEARM_SPEC.reserveMax;
    this.activeSlot = 0;
    this.applySlot(0);
    this.reset(true);
  }

  switchTo(slot: number) {
    if (slot === this.activeSlot || slot < 0 || slot > 2) return;
    if (!this.slots[slot]) return;
    if (this.switchT > 0) return;
    this.reloading = false;
    this.switchT = 0.42;
    this.switchTarget = slot;
    this.sfx.dryFire();
  }

  cycleSlot(dir: number) {
    const next = (this.activeSlot + (dir > 0 ? 1 : 2)) % 3;
    this.switchTo(next);
  }

  get activeSpec(): WeaponSpec {
    return this.slots[this.activeSlot].spec;
  }

  get slotIndex(): number {
    return this.activeSlot;
  }

  get switching(): boolean {
    return this.switchT > 0;
  }

  getSlotInfo(): { name: string; key: string; active: boolean }[] {
    return this.slots.map((s, i) => ({
      name: s.spec.melee ? 'KNIFE' : s.spec.name.split(' ')[0],
      key: String(i + 1),
      active: i === this.activeSlot,
    }));
  }

  private applySlot(slot: number) {
    for (let i = 0; i < this.slots.length; i++) {
      const st = this.slots[i];
      if (st.group) st.group.visible = i === slot;
    }
    const st = this.slots[slot];
    if (st.group) {
      st.group.add(this.flashLight);
      this.flashLight.position.set(0, 0.01, st.muzzleZ - 0.01);
    }
    this.heat = 0;
    this.cooldown = 0;
  }

  // ------------------------------------------------------------------ model

  private buildSlotModel(slot: number) {
    const st = this.slots[slot];
    const spec = st.spec;
    const g = new THREE.Group();

    const M = new THREE.MeshStandardMaterial({
      color: spec.model.body ?? 0x34343a,
      metalness: 0.4,
      roughness: 0.52,
    });
    const P = new THREE.MeshStandardMaterial({
      color: spec.model.accent ?? 0x3c3c44,
      metalness: 0.1,
      roughness: 0.8,
    });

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
    const tube = (
      r: number, len: number,
      x: number, y: number, z: number,
      mat: THREE.Material, open = false
    ) => {
      const geo = new THREE.CylinderGeometry(r, r, len, 14, 1, open);
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.rotation.x = Math.PI / 2;
      g.add(m);
      return m;
    };

    if (spec.model.kind === 'knife') {
      // ---- combat knife
      const bladeLen = spec.model.blade ?? 0.3;
      const blade = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.045, bladeLen), new THREE.MeshStandardMaterial({ color: 0xc9ccd4, metalness: 0.9, roughness: 0.22 }));
      blade.position.set(0, 0.02, -0.12 - bladeLen / 2);
      const tip = new THREE.Mesh(new THREE.ConeGeometry(0.024, 0.09, 4), blade.material);
      tip.rotation.x = -Math.PI / 2;
      tip.rotation.z = Math.PI / 4;
      tip.position.set(0, 0.02, -0.12 - bladeLen - 0.035);
      const guard = box(0.07, 0.014, 0.02, 0, 0.01, -0.115, M);
      void guard;
      box(0.03, 0.05, 0.14, 0, 0, -0.04, P); // grip
      box(0.034, 0.056, 0.02, 0, 0, 0.03, M); // pommel
      g.add(blade, tip);
      st.group = g;
      st.muzzleZ = 0;
      st.flashGroup = null;
      st.magGroup = null;
      st.sightY = 0;
      this.group.add(g);
      return;
    }

    if (spec.model.kind === 'pistol') {
      // ---- sidearm
      box(0.036, 0.05, 0.2, 0, 0.03, -0.06, M); // slide
      box(0.034, 0.014, 0.19, 0, 0.062, -0.06, M); // top rib
      box(0.034, 0.085, 0.055, 0, -0.03, 0.02, P, -0.25); // grip
      box(0.008, 0.02, 0.008, 0, 0.068, -0.145, M); // front sight post
      box(0.026, 0.016, 0.014, 0, 0.066, 0.02, M); // rear sight
      const trigger = box(0.008, 0.03, 0.012, 0, -0.005, -0.015, M);
      void trigger;
      // mag (for reload anim)
      const magGroup = new THREE.Group();
      const mag = new THREE.Mesh(new THREE.BoxGeometry(0.026, 0.09, 0.045), P);
      mag.position.set(0, -0.05, 0);
      magGroup.add(mag);
      magGroup.position.set(0, -0.055, 0.02);
      g.add(magGroup);
      st.magGroup = magGroup;

      const flash = this.makeFlash(0.22);
      flash.position.set(0, 0.035, -0.18);
      g.add(flash);
      st.flashGroup = flash;
      st.muzzleZ = -0.18;
      st.sightY = 0.062;
      st.group = g;
      this.group.add(g);
      return;
    }

    // ---- rifle family (all primaries)
    const barrelLen = spec.model.barrelLen ?? 0.16;
    const wide = !!spec.model.wide;
    const hgLen = 0.31 - (0.16 - barrelLen) * 0.5;
    const hgZ = -0.21 - hgLen / 2;

    box(0.064, 0.068, 0.24, 0, 0.012, -0.10, M);           // upper
    box(0.058, 0.072, 0.17, 0, -0.043, -0.055, P);          // lower
    box(0.02, 0.02, 0.05, 0.036, 0.02, -0.06, M);           // ejection port lid
    box(0.03, 0.014, 0.05, 0, 0.052, 0.028, M);             // charging handle

    // handguard + rail
    box(0.06, 0.06, hgLen, 0, 0.008, hgZ, P);
    box(0.064, 0.012, hgLen, 0, 0.045, hgZ, M);
    for (let i = 0; i < 5; i++) box(0.05, 0.006, 0.012, 0, 0.052, hgZ - hgLen / 2 + 0.03 + i * (hgLen / 6), M);

    // barrel + muzzle device
    const barrelZ = hgZ - hgLen / 2 - barrelLen / 2;
    tube(wide ? 0.019 : 0.011, barrelLen, 0, 0.012, barrelZ, M);
    tube(wide ? 0.026 : 0.017, 0.068, 0, 0.012, barrelZ - barrelLen / 2 - 0.03, M);
    if (spec.id === 'gl6') tube(0.026, barrelLen, 0, 0.012, barrelZ, M); // fat tube

    // front folded sight
    box(0.016, 0.02, 0.035, 0, 0.062, hgZ - hgLen / 2 + 0.05, M);

    // optics
    if (spec.model.bigScope) {
      // sniper scope — tall tube, OPEN so you can see through it
      const scopeMat = new THREE.MeshStandardMaterial({ color: 0x131518, metalness: 0.7, roughness: 0.35 });
      tube(0.034, 0.24, 0, 0.105, -0.09, scopeMat, true);
      const front = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.03, 16, 1, true), scopeMat);
      front.rotation.x = Math.PI / 2;
      front.position.set(0, 0.105, -0.225);
      g.add(front);
      const rear = front.clone();
      rear.position.set(0, 0.105, 0.03);
      g.add(rear);
      const lens = new THREE.Mesh(
        new THREE.CircleGeometry(0.033, 16),
        new THREE.MeshBasicMaterial({ color: 0x0a1a2a, transparent: true, opacity: 0.18, side: THREE.DoubleSide, depthWrite: false })
      );
      lens.position.set(0, 0.105, 0.012);
      g.add(lens);
      box(0.014, 0.03, 0.03, 0, 0.075, -0.09, M); // mount
      st.sightY = 0.105;
    } else {
      // red dot sight — hollow tube + glass + emissive dot (never blocks the view)
      box(0.03, 0.022, 0.065, 0, 0.062, -0.075, M);
      const tubeMat = new THREE.MeshStandardMaterial({ color: 0x111114, metalness: 0.7, roughness: 0.35 });
      tube(0.028, 0.062, 0, 0.088, -0.075, tubeMat, true); // OPEN-ENDED: see-through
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
        new THREE.MeshBasicMaterial({ color: 0x223311, transparent: true, opacity: 0.13, side: THREE.DoubleSide, depthWrite: false })
      );
      glass.position.set(0, 0.088, -0.095);
      g.add(glass);
      const dot = new THREE.Mesh(
        new THREE.CircleGeometry(0.0032, 10),
        new THREE.MeshBasicMaterial({ color: 0xff3b30, transparent: true, opacity: 0.95, depthTest: false })
      );
      dot.renderOrder = 10;
      dot.position.set(0, 0.088, -0.05);
      g.add(dot);
      st.sightY = 0.088;
    }

    // magazine (visual varies: AK curved / drum for AA-12 / straight)
    const magGroup = new THREE.Group();
    if (spec.model.drum) {
      const drum = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.05, 14), P);
      drum.rotation.x = Math.PI / 2;
      drum.position.set(0, -0.07, 0.01);
      magGroup.add(drum);
    } else {
      const mag1 = new THREE.Mesh(new THREE.BoxGeometry(0.034, 0.1, 0.064), P);
      mag1.position.set(0, -0.045, 0);
      const mag2 = new THREE.Mesh(new THREE.BoxGeometry(0.034, 0.085, 0.064), P);
      mag2.position.set(0, -0.125, 0.012);
      mag2.rotation.x = 0.28;
      const magBase = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.014, 0.07), M);
      magBase.position.set(0, -0.163, 0.026);
      magBase.rotation.x = 0.28;
      magGroup.add(mag1, mag2, magBase);
    }
    magGroup.position.set(0, -0.08, -0.03);
    magGroup.rotation.x = 0.06;
    g.add(magGroup);
    st.magGroup = magGroup;

    // grip + trigger
    box(0.034, 0.095, 0.05, 0, -0.108, 0.038, P, -0.3);
    box(0.03, 0.012, 0.05, 0, -0.082, 0.005, M);

    // buffer tube + stock
    tube(0.019, 0.1, 0, 0.014, 0.06, M);
    box(0.05, 0.086, 0.13, 0, 0.004, 0.155, P);
    box(0.055, 0.098, 0.022, 0, 0.0, 0.222, P);
    box(0.02, 0.05, 0.1, 0, -0.038, 0.13, P, 0.1);

    // angled foregrip
    if (spec.model.foregrip) box(0.03, 0.085, 0.036, 0, -0.052, hgZ + hgLen / 2 - 0.06, P, 0.38);

    const flash = this.makeFlash(wide ? 0.44 : 0.34);
    flash.position.set(0, 0.012, barrelZ - barrelLen / 2 - 0.05);
    g.add(flash);
    st.flashGroup = flash;
    st.muzzleZ = flash.position.z;
    st.group = g;
    this.group.add(g);
  }

  private makeFlash(size: number): THREE.Group {
    const grp = new THREE.Group();
    const mat = new THREE.MeshBasicMaterial({
      map: this.flashTex,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const p1 = new THREE.Mesh(new THREE.PlaneGeometry(size, size), mat);
    const p2 = p1.clone();
    p2.rotation.y = Math.PI / 2;
    const p3 = p1.clone();
    p3.rotation.x = Math.PI / 2;
    grp.add(p1, p2, p3);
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

  get ammo(): number {
    return this.slots[this.activeSlot].ammo;
  }

  get reserve(): number {
    return this.slots[this.activeSlot].reserve;
  }

  get magSize(): number {
    return this.slots[this.activeSlot].spec.magSize;
  }

  /** Total rounds across all carried guns (pity-drop check). */
  get totalGunAmmo(): number {
    return this.slots.reduce((n, s) => (s.spec.melee ? n : n + s.ammo + s.reserve), 0);
  }

  /** Ammo refill from pickups — applies to every gun (not the knife). */
  addReserve(n: number) {
    for (const s of this.slots) {
      if (s.spec.melee) continue;
      s.reserve = Math.min(s.spec.reserveMax, s.reserve + n);
    }
  }

  reset(fullAmmo: boolean) {
    const st = this.slots[this.activeSlot];
    st.ammo = fullAmmo ? st.spec.magSize : st.ammo;
    if (fullAmmo) st.reserve = st.spec.reserveMax;
    this.reloading = false;
    this.adsT = 0;
    this.heat = 0;
    this.recoilPitch = 0;
    this.recoilYaw = 0;
    this.deployT = 0.7;
    this.switchT = 0;
    this.switchTarget = -1;
    this.cooldown = 0;
    this.kickZ = 0;
    this.kickRot = 0;
    this.swingT = 0;
  }

  get reloadPct(): number {
    const spec = this.activeSpec;
    return this.reloading && spec.reloadDur > 0 ? Math.min(1, this.reloadT / spec.reloadDur) : 0;
  }

  update(dt: number, ctx: WeaponCtx) {
    const spec = this.activeSpec;
    this.time += dt;
    this.cooldown -= dt;
    this.heat = Math.max(0, this.heat - dt * 2.4);
    if (this.deployT > 0) this.deployT = Math.max(0, this.deployT - dt);
    if (this.swingT > 0) this.swingT = Math.max(0, this.swingT - dt);

    // weapon switch timeline
    if (this.switchT > 0) {
      this.switchT -= dt;
      if (this.switchTarget >= 0 && this.switchT <= 0.21) {
        // mid-transition: the new weapon comes up
        this.activeSlot = this.switchTarget;
        this.applySlot(this.activeSlot);
        this.switchTarget = -1;
        this.deployT = Math.max(this.deployT, 0.32);
      }
    }

    // smoothed look for weapon lag/sway
    const k = 1 - Math.exp(-dt * 14);
    this.lookSX += (ctx.lookDX - this.lookSX) * k;
    this.lookSY += (ctx.lookDY - this.lookSY) * k;

    // ADS blend
    const wantAds = ctx.adsHeld && !ctx.sprinting && !this.reloading && !spec.melee && this.deployT <= 0 && this.switchT <= 0;
    const adsSpeed = dt / (spec.adsTime * ADS_TIME_MULT);
    this.adsT += THREE.MathUtils.clamp((wantAds ? 1 : -1) * adsSpeed, -adsSpeed * 2, adsSpeed * 2);
    this.adsT = THREE.MathUtils.clamp(this.adsT, 0, 1);

    // sprint pose blend
    const sprintTarget = ctx.sprinting && !wantAds ? 1 : 0;
    this.sprintBlend += (sprintTarget - this.sprintBlend) * (1 - Math.exp(-dt * 9));

    // reload input
    if (
      ctx.reloadPressed && !this.reloading && !spec.melee &&
      this.ammo < spec.magSize && this.reserve > 0 && this.deployT <= 0 && this.switchT <= 0
    ) {
      this.startReload();
    }

    if (this.reloading) {
      this.updateReloadTimeline(dt);
    } else if (this.switchT <= 0) {
      // trigger — semi/bolt need a fresh click; auto keeps firing while held
      const trig = ctx.fireHeld && this.deployT <= 0 && !ctx.sprinting;
      let wantFire = false;
      if (spec.mode === 'auto') wantFire = trig;
      else wantFire = trig && !this.triggerLatched;
      if (trig && !this.triggerLatched && spec.mode !== 'auto') this.triggerLatched = true;
      if (!ctx.fireHeld) this.triggerLatched = false;

      if (wantFire && this.cooldown <= 0) {
        if (spec.melee) {
          this.cooldown = 60 / spec.rpm;
          this.swingT = 0.34;
          this.sfx.meleeSwing();
          this.events.onMelee();
        } else if (this.ammo > 0) {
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
    const spec = this.activeSpec;
    const st = this.slots[this.activeSlot];
    st.ammo--;
    this.cooldown = 60 / spec.rpm;
    this.events.onFire(this.currentSpread, this.adsT);

    // recoil kick (MW-style: vertical + slight random horizontal)
    const adsMul = 1 - this.adsT * 0.35;
    this.recoilPitch += (spec.recoilPitch + Math.random() * spec.recoilPitch * 0.3) * adsMul;
    this.recoilYaw += (Math.random() - 0.5) * spec.recoilYaw * adsMul;
    this.heat = Math.min(6, this.heat + 1);
    this.kickZ = Math.min(0.05, this.kickZ + 0.028);
    this.kickRot += (Math.random() - 0.3) * 0.06;

    // muzzle flash
    this.flashT = 0.045;
    if (st.flashGroup) {
      st.flashGroup.visible = true;
      st.flashGroup.rotation.z = Math.random() * Math.PI * 2;
      const s = 0.8 + Math.random() * 0.6;
      st.flashGroup.scale.set(s, s, s);
    }
    this.flashLight.intensity = 30;

    this.sfx.gunshot(spec.sfx);
    if (!spec.melee) this.ejectShell();
    if (spec.mode === 'bolt') {
      window.setTimeout(() => this.sfx.boltRack(), 400);
    }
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
    const spec = this.activeSpec;
    if (this.reloading || spec.melee) return;
    if (this.ammo >= spec.magSize || this.reserve <= 0) return;
    this.reloading = true;
    this.reloadT = 0;
    this.sfx.magOut();
  }

  private updateReloadTimeline(dt: number) {
    const spec = this.activeSpec;
    const dur = Math.max(0.4, spec.reloadDur);
    const prev = this.reloadT;
    this.reloadT += dt;
    const magInAt = dur * 0.44;
    const boltAt = dur * 0.8;
    if (prev < magInAt && this.reloadT >= magInAt) this.sfx.magIn();
    if (prev < boltAt && this.reloadT >= boltAt && spec.mode !== 'auto') this.sfx.boltRack();
    if (this.reloadT >= dur) {
      this.reloading = false;
      const st = this.slots[this.activeSlot];
      const need = st.spec.magSize - st.ammo;
      const take = Math.min(need, st.reserve);
      st.ammo += take;
      st.reserve -= take;
    }
  }

  private updateSpread(ctx: WeaponCtx) {
    const spec = this.activeSpec;
    if (spec.melee) {
      this.currentSpread = 0.01;
      return;
    }
    const base = THREE.MathUtils.lerp(spec.spreadHip, spec.spreadAds, this.adsT);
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
    const spec = this.activeSpec;
    const st = this.slots[this.activeSlot];

    // key poses — sight height decides the ADS position so the reticle
    // lands exactly on screen center and never covers the view
    const hipPos = spec.model.kind === 'pistol'
      ? new THREE.Vector3(0.17, -0.16, -0.4)
      : spec.model.kind === 'knife'
        ? new THREE.Vector3(0.22, -0.2, -0.42)
        : new THREE.Vector3(0.19, -0.175, -0.44);
    const hipRot = new THREE.Euler(0.012, -0.05, 0);
    const adsPos = new THREE.Vector3(0, -st.sightY, spec.model.kind === 'pistol' ? -0.34 : -0.3);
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

    // knife swing arc
    if (spec.melee && this.swingT > 0) {
      const p = 1 - this.swingT / 0.34; // 0..1
      const arc = Math.sin(p * Math.PI);
      rot.x -= arc * 1.25;
      rot.z += arc * 0.5;
      pos.z -= arc * 0.18;
      pos.x -= arc * 0.1;
    }

    // reload dip
    if (this.reloading && st.magGroup) {
      const dur = Math.max(0.4, spec.reloadDur);
      const p = this.reloadT / dur;
      const dip = Math.sin(Math.min(1, p * 1.15) * Math.PI) * 0.9;
      rot.x += dip * 0.5;
      rot.z += dip * 0.28;
      pos.y -= dip * 0.045;
      // mag animation: out 30%-75%, in from 44%
      if (p * dur > 0.3 && p * dur < magInPhase(dur)) {
        const mp = THREE.MathUtils.smoothstep(p * dur, 0.3, dur * 0.7);
        st.magGroup.position.y = -0.08 - mp * 0.16;
        st.magGroup.rotation.x = 0.06 + mp * 0.5;
        st.magGroup.visible = mp < 0.98;
      } else if (p * dur >= magInPhase(dur)) {
        const mp = THREE.MathUtils.smoothstep(p * dur, dur * 0.44, dur * 0.95);
        st.magGroup.visible = true;
        st.magGroup.position.y = -0.24 + mp * 0.16;
        st.magGroup.rotation.x = 0.56 - mp * 0.5;
      } else {
        st.magGroup.visible = true;
        st.magGroup.position.y = -0.08;
        st.magGroup.rotation.x = 0.06;
      }
    } else if (st.magGroup) {
      st.magGroup.visible = true;
      st.magGroup.position.y = -0.08;
      st.magGroup.rotation.x = 0.06;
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

    // switch animation — lower the old, raise the new
    if (this.switchT > 0) {
      const p = this.switchT / 0.42;
      const lower = p > 0.5 ? (1 - p) * 2 : p * 2; // 0→1→0
      pos.y -= lower * 0.28;
      rot.x += lower * 0.7;
    }

    // scoped weapons: hide the viewmodel at full ADS (scope overlay takes over)
    g.visible = !(spec.scope && this.adsT > 0.82);

    g.position.copy(pos);
    g.rotation.copy(rot);
  }

  private updateFlash(dt: number) {
    if (this.flashT > 0) {
      this.flashT -= dt;
      this.flashLight.intensity = 30 * (this.flashT / 0.045);
      if (this.flashT <= 0) {
        for (const s of this.slots) if (s.flashGroup) s.flashGroup.visible = false;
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

  private disposeGroup(g: THREE.Group) {
    g.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.geometry.dispose();
        const m = o.material;
        if (Array.isArray(m)) m.forEach((mm) => mm.dispose());
        else m.dispose();
      }
    });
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

function magInPhase(dur: number): number {
  return dur * 0.44;
}
