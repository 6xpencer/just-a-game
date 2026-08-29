/**
 * OPERATION SANDSTORM — main game engine.
 * FPS survival: open desert combat zone, permanent daylight,
 * wave-style enemies with occasional respawns, escalating bosses,
 * random ammo/health drops, death => restart with new enemy variants.
 *
 * Input: WASD move / Space jump / Shift sprint / C crouch / R reload
 *        RIGHT mouse = fire, LEFT mouse = aim (per design spec)
 */
import * as THREE from 'three';
import { World } from './world';
import { Weapon } from './weapon';
import {
  Boss,
  CombatCtx,
  Enemy,
  EnemyKind,
  ImpactFX,
  MuzzleLights,
  Pickup,
  TracerPool,
  type BossKind,
  type PickupKind,
} from './entities';
import { SoundEngine } from './audio';

export type GamePhase = 'menu' | 'playing' | 'paused' | 'dead';

export interface RadarDot {
  dx: number; // east offset meters
  dz: number; // south offset meters (z+)
  kind: EnemyKind | 'boss' | 'ammo' | 'health';
}

export interface HudSnapshot {
  hp: number;
  ammo: number;
  reserve: number;
  reloading: boolean;
  reloadPct: number;
  score: number;
  kills: number;
  timeAlive: number;
  bossActive: boolean;
  bossName: string;
  bossHp: number;
  bossMaxHp: number;
  crosshairGap: number;
  ads: boolean;
  sprint: boolean;
  radar: RadarDot[];
  yawDeg: number;
  enemiesAlive: number;
  threatLevel: number;
  lowAmmo: boolean;
  hurtFlash: number; // 0..1 recent damage vignette
  lowHp: boolean;
  muted: boolean;
}

export interface DeathStats {
  score: number;
  kills: number;
  timeAlive: number;
  best: number;
  killedBy: string;
  bossKills: number;
}

export interface EngineEvents {
  onHud(h: HudSnapshot): void;
  onHitmarker(head: boolean, kill: boolean): void;
  onKillFeed(text: string, head: boolean): void;
  onDamageFrom(angleDeg: number): void;
  onCenterMsg(text: string, sub: string): void;
  onPhase(p: GamePhase): void;
  onDeathStats(s: DeathStats): void;
  onFirePing(angleDeg: number, big: boolean): void;
}

const EYE_STAND = 1.66;
const EYE_CROUCH = 1.12;
const GRAVITY = 21;
const JUMP_V = 7.4;
const WALK_SPEED = 5.2;
const SPRINT_SPEED = 8.3;
const CROUCH_SPEED = 2.4;
const PLAYER_RADIUS = 0.42;
const BASE_FOV = 74;
const ADS_FOV = 56;
const SPRINT_FOV = 80;

interface SpawnQueueItem {
  t: number;
  kind: EnemyKind;
}

export class Game {
  private renderer: THREE.WebGLRenderer;
  private camera: THREE.PerspectiveCamera;
  private yawObj = new THREE.Object3D();
  private pitchObj = new THREE.Object3D();
  private world: World;
  private weapon: Weapon;
  private sfx = new SoundEngine();

  private enemies: Enemy[] = [];
  private boss: Boss | null = null;
  private pickups: Pickup[] = [];
  private tracers: TracerPool;
  private impacts: ImpactFX;
  private muzzles: MuzzleLights;

  // player state
  private pos = new THREE.Vector3(0, 0, 96);
  private vel = new THREE.Vector3();
  private onGround = true;
  private crouching = false;
  private sprinting = false;
  private hp = 100;
  private lastDamageT = -99;
  private yaw = 0;
  private pitch = 0;
  private eyeH = EYE_STAND;
  private bobPhase = 0;
  private stepDist = 0;
  private heartT = 0;
  private deathT = 0;

  // game state
  private phase: GamePhase = 'menu';
  private time = 0;
  private timeAlive = 0;
  private score = 0;
  private kills = 0;
  private bossKills = 0;
  private deathCount = 0;
  private heavyUnlocked = false;
  private sniperUnlocked = false;
  private pityDrop = false;
  private bossTimer = 70;
  private bossBanner = false;
  private respawnQueue: SpawnQueueItem[] = [];
  private killedBy = 'OpFor';
  private best = 0;

  // input
  private keys = new Set<string>();
  private fireHeld = false;
  private adsHeld = false;
  private reloadQueued = false;
  private lookDX = 0;
  private lookDY = 0;
  sensitivity = 1;

  // loop
  private raf = 0;
  private clock = new THREE.Clock();
  private hudAccum = 0;
  private disposed = false;

  private tmpV1 = new THREE.Vector3();
  private tmpV2 = new THREE.Vector3();
  private tmpQ = new THREE.Quaternion();

  constructor(
    private container: HTMLElement,
    private events: EngineEvents
  ) {
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(container.clientWidth, container.clientHeight);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.autoClear = false;
    container.appendChild(this.renderer.domElement);
    this.renderer.domElement.style.display = 'block';

    // camera rig
    this.camera = new THREE.PerspectiveCamera(BASE_FOV, this.aspect(), 0.08, 400);
    this.pitchObj.add(this.camera);
    this.yawObj.add(this.pitchObj);
    this.yawObj.position.set(this.pos.x, EYE_STAND, this.pos.z);

    const scene = new THREE.Scene();
    scene.add(this.yawObj);
    this.world = new World(scene);
    this.tracers = new TracerPool(scene);
    this.impacts = new ImpactFX(scene);
    this.muzzles = new MuzzleLights(scene);

    this.weapon = new Weapon(
      this.sfx,
      {
        onFire: (spread, adsT) => this.onPlayerFire(spread, adsT),
        onDryFire: () => undefined,
      },
      this.aspect()
    );

    try {
      this.best = Number(localStorage.getItem('sandstorm_best') ?? '0') || 0;
    } catch {
      this.best = 0;
    }

    this.bindInput();
    this.onResize();
    this.clock.start();
    this.loop();
  }

  private aspect(): number {
    return Math.max(0.2, this.container.clientWidth / Math.max(1, this.container.clientHeight));
  }

  // ------------------------------------------------------------------- input

  private onKeyDown = (e: KeyboardEvent) => {
    if (e.code === 'Tab') e.preventDefault();
    this.keys.add(e.code);
    if (e.code === 'KeyR') this.reloadQueued = true;
    if (e.code === 'KeyM' && this.phase !== 'menu') {
      this.sfx.setMuted(!this.sfx.isMuted);
      this.events.onCenterMsg(this.sfx.isMuted ? 'AUDIO MUTED' : 'AUDIO ON', '');
    }
    if (e.code === 'Space' && this.phase === 'playing') e.preventDefault();
  };

  private onKeyUp = (e: KeyboardEvent) => {
    this.keys.delete(e.code);
  };

  private onMouseDown = (e: MouseEvent) => {
    if (this.phase !== 'playing' || !this.isLocked()) return;
    if (e.button === 0) this.adsHeld = true; // LEFT = aim
    if (e.button === 2) this.fireHeld = true; // RIGHT = fire
  };

  private onMouseUp = (e: MouseEvent) => {
    if (e.button === 0) this.adsHeld = false;
    if (e.button === 2) this.fireHeld = false;
  };

  private onMouseMove = (e: MouseEvent) => {
    if (!this.isLocked() || this.phase !== 'playing') return;
    const adsMul = THREE.MathUtils.lerp(1, 0.55, this.weapon.adsT);
    const s = 0.0021 * this.sensitivity * adsMul;
    this.yaw -= e.movementX * s;
    this.pitch -= e.movementY * s;
    this.pitch = THREE.MathUtils.clamp(this.pitch, -1.45, 1.45);
    this.lookDX += e.movementX * s;
    this.lookDY += e.movementY * s;
  };

  private onContext = (e: Event) => e.preventDefault();

  private onPointerLockChange = () => {
    if (!this.isLocked() && this.phase === 'playing') {
      this.setPhase('paused');
    }
  };

  private onWindowBlur = () => {
    if (this.phase === 'playing') this.setPhase('paused');
  };

  private onResizeEvt = () => this.onResize();

  private bindInput() {
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('mousedown', this.onMouseDown);
    window.addEventListener('mouseup', this.onMouseUp);
    window.addEventListener('mousemove', this.onMouseMove);
    window.addEventListener('contextmenu', this.onContext);
    document.addEventListener('pointerlockchange', this.onPointerLockChange);
    window.addEventListener('blur', this.onWindowBlur);
    window.addEventListener('resize', this.onResizeEvt);
  }

  private isLocked(): boolean {
    return document.pointerLockElement === this.renderer.domElement;
  }

  // ------------------------------------------------------------ public API

  startGame() {
    this.sfx.init();
    this.sfx.deploy();
    this.resetRun();
    this.requestLock();
    this.setPhase('playing');
  }

  resume() {
    if (this.phase !== 'paused') return;
    this.sfx.resume();
    this.requestLock();
    this.setPhase('playing');
  }

  restart() {
    this.sfx.resume();
    this.resetRun();
    this.requestLock();
    this.setPhase('playing');
  }

  requestLock() {
    if (!this.isLocked()) {
      const el = this.renderer.domElement;
      const p = el.requestPointerLock() as unknown as Promise<void> | undefined;
      if (p && typeof p.catch === 'function') p.catch(() => undefined);
    }
  }

  toggleMute(): boolean {
    this.sfx.setMuted(!this.sfx.isMuted);
    return this.sfx.isMuted;
  }

  /** Debug/verification probe. */
  debug() {
    return {
      pos: [Number(this.pos.x.toFixed(2)), Number(this.pos.y.toFixed(2)), Number(this.pos.z.toFixed(2))],
      yawDeg: Math.round((((-this.yaw * 180) / Math.PI) % 360 + 360) % 360),
      hp: Math.round(this.hp),
      phase: this.phase,
      enemies: this.enemies.filter((e) => e.isAlive).length,
      boss: this.boss?.kind ?? null,
      score: this.score,
      kills: this.kills,
      ammo: this.weapon.ammo,
      reserve: this.weapon.reserve,
    };
  }

  /** QA helper: spawn a pinned, alerted grunt directly ahead for combat verification. */
  debugSpawnAhead(): number[] {
    this.camera.getWorldQuaternion(this.tmpQ);
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.tmpQ);
    const flat = new THREE.Vector3(fwd.x, 0, fwd.z).normalize();
    const p = this.pos.clone().addScaledVector(flat, 9);
    const e = new Enemy('grunt', p); // exact placement, no spawn jitter
    this.enemies.push(e);
    this.world.scene.add(e.group);
    e.pinned = true;
    e.alert();
    return [Math.round(p.x * 10) / 10, Math.round(p.z * 10) / 10];
  }

  private setPhase(p: GamePhase) {
    this.phase = p;
    this.events.onPhase(p);
  }

  private resetRun() {
    // clear entities
    for (const e of this.enemies) {
      this.world.scene.remove(e.group);
      e.dispose();
    }
    this.enemies.length = 0;
    if (this.boss) {
      this.world.scene.remove(this.boss.group);
      this.boss.dispose();
      this.boss = null;
    }
    for (const p of this.pickups) {
      this.world.scene.remove(p.group);
      p.dispose();
    }
    this.pickups.length = 0;
    this.respawnQueue.length = 0;
    this.tracers.reset();
    this.impacts.reset();

    // player
    this.pos.set(0, 0, 96);
    this.vel.set(0, 0, 0);
    this.yaw = 0;
    this.pitch = 0;
    this.hp = 100;
    this.crouching = false;
    this.sprinting = false;
    this.deathT = 0;
    this.fireHeld = false;
    this.adsHeld = false;
    this.lastDamageT = -99;

    // run state
    this.timeAlive = 0;
    this.score = 0;
    this.kills = 0;
    this.bossKills = 0;
    this.bossTimer = 70;
    this.bossBanner = false;
    this.pityDrop = false;

    this.weapon.reset(true);
    this.spawnInitialEnemies();
    this.events.onCenterMsg('OPERATION SANDSTORM', 'Eliminate all hostiles. Boss inbound soon.');
  }

  private spawnInitialEnemies() {
    const pts = this.world.spawnPoints.filter(
      (p) => p.distanceTo(this.pos) > 32
    );
    for (let i = 0; i < 6; i++) {
      const p = pts[Math.floor(Math.random() * pts.length)] ?? this.world.spawnPoints[0];
      this.spawnEnemy('grunt', p);
    }
  }

  // ------------------------------------------------------------------ spawns

  private pickKind(): EnemyKind {
    const r = Math.random();
    if (this.sniperUnlocked && r < 0.16) return 'sniper';
    if (this.heavyUnlocked && r < 0.42) return 'heavy';
    return 'grunt';
  }

  private get enemyCap(): number {
    return Math.min(13, 7 + this.bossKills * 2);
  }

  private spawnEnemy(kind: EnemyKind, at?: THREE.Vector3): Enemy {
    let p = at;
    if (!p) {
      const far = this.world.spawnPoints.filter((s) => s.distanceTo(this.pos) > 26);
      p = far[Math.floor(Math.random() * far.length)] ?? this.world.spawnPoints[0];
    }
    const e = new Enemy(kind, p.clone().add(new THREE.Vector3((Math.random() - 0.5) * 6, 0, (Math.random() - 0.5) * 6)));
    this.enemies.push(e);
    this.world.scene.add(e.group);
    return e;
  }

  private spawnBoss() {
    const level = this.bossKills + 1;
    const kind: BossKind = this.bossKills % 2 === 0 ? 'JUGGERNAUT' : 'WARLORD';
    const far = this.world.spawnPoints.filter((s) => s.distanceTo(this.pos) > 45);
    const p = far[Math.floor(Math.random() * far.length)] ?? this.world.spawnPoints[0];
    this.boss = new Boss(kind, level, p);
    this.world.scene.add(this.boss.group);
    this.impacts.bossDust(p);
    this.sfx.bossSpawnRoar();
    this.events.onCenterMsg(`WARNING: ${kind} INBOUND`, `Threat Level ${level} — ${kind}`);
  }

  private unlockNextThreat(): EnemyKind | null {
    if (!this.heavyUnlocked) {
      this.heavyUnlocked = true;
      return 'heavy';
    }
    if (!this.sniperUnlocked) {
      this.sniperUnlocked = true;
      return 'sniper';
    }
    return null;
  }

  // ------------------------------------------------------------------ combat

  private muzzleWorldPos(adsT: number, out: THREE.Vector3): THREE.Vector3 {
    const hip = this.tmpV1.set(0.16, -0.12, -0.6);
    const ads = this.tmpV2.set(0.0, -0.05, -0.62);
    const off = hip.lerp(ads, adsT);
    this.camera.updateMatrixWorld();
    return out.copy(off).applyMatrix4(this.camera.matrixWorld);
  }

  private onPlayerFire(spread: number, adsT: number) {
    this.muzzleWorldPos(adsT, this.tmpV1);
    const muzzle = this.tmpV1.clone();
    this.muzzles.flash(muzzle, 30);

    // direction with spread
    this.camera.getWorldQuaternion(this.tmpQ);
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.tmpQ);
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.tmpQ);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.tmpQ);
    const g = () => (Math.random() + Math.random() - 1) * 0.5;
    const dir = fwd
      .clone()
      .addScaledVector(right, g() * 2 * spread)
      .addScaledVector(up, g() * 2 * spread)
      .normalize();

    const origin = new THREE.Vector3();
    this.camera.getWorldPosition(origin);
    const MAXD = 220;

    // find nearest hit: world / enemies / boss
    let bestDist = MAXD;
    let hitEnemy: Enemy | null = null;
    let hitBoss = false;
    let hitHead = false;

    const wh = this.world.raycast(origin, dir, MAXD);
    if (wh) bestDist = wh.dist;

    for (const e of this.enemies) {
      if (!e.isAlive) continue;
      const h = e.hitTest(origin, dir, bestDist);
      if (h) {
        bestDist = h.dist;
        hitEnemy = e;
        hitBoss = false;
        hitHead = h.head;
      }
    }
    if (this.boss && this.boss.isAlive) {
      const h = this.boss.hitTest(origin, dir, bestDist);
      if (h) {
        bestDist = h.dist;
        hitEnemy = null;
        hitBoss = true;
        hitHead = h.head;
      }
    }

    const endPoint = origin.clone().addScaledVector(dir, bestDist);
    this.tracers.spawn(muzzle, endPoint);

    if (wh && bestDist === wh.dist && !hitEnemy && !hitBoss) {
      this.impacts.dust(wh.point.clone().addScaledVector(dir, -0.05));
      this.impacts.sparks(wh.point.clone().addScaledVector(dir, -0.08));
    } else if (hitEnemy || hitBoss) {
      this.impacts.blood(endPoint);
      const baseDmg = 34;
      const dmg = hitHead ? baseDmg * 2 : baseDmg;
      if (hitEnemy) {
        const killed = hitEnemy.takeDamage(dmg, hitHead);
        this.sfx.hitmarker(killed, hitHead);
        this.events.onHitmarker(hitHead, killed);
        if (killed) this.onEnemyKilled(hitEnemy, hitHead);
      } else if (this.boss) {
        const killed = this.boss.takeDamage(dmg, hitHead);
        this.sfx.hitmarker(killed, hitHead);
        this.events.onHitmarker(hitHead, killed);
        if (killed) this.onBossKilled();
      }
    }

    // gunfire alerts nearby enemies
    for (const e of this.enemies) {
      if (e.isAlive && e.position.distanceTo(this.pos) < 42) e.alert();
    }
  }

  private onEnemyKilled(e: Enemy, head: boolean) {
    this.kills++;
    this.score += e.stats.score + (head ? 50 : 0);
    const dist = e.position.distanceTo(this.pos);
    this.sfx.enemyDeath(dist);
    this.events.onKillFeed(`${e.kindName()} eliminated${head ? ' — HEADSHOT' : ''}`, head);
    this.rollDrops(e.position, e.stats.ammoDrop, e.stats.healthDrop);

    // respawn — but NOT always (55% chance)
    const aliveCount = this.enemies.filter((x) => x.isAlive).length;
    if (Math.random() < 0.55 && aliveCount - 1 + this.respawnQueue.length < this.enemyCap) {
      this.respawnQueue.push({ t: 4 + Math.random() * 4, kind: this.pickKind() });
    }
  }

  private onBossKilled() {
    if (!this.boss) return;
    const boss = this.boss;
    this.kills++;
    this.bossKills++;
    this.score += boss.profile.score + (boss.level - 1) * 250;
    this.sfx.bossDeath();
    this.impacts.bossDust(boss.position);
    this.events.onKillFeed(`${boss.kind} (Lv.${boss.level}) ELIMINATED`, false);
    this.events.onCenterMsg('BOSS ELIMINATED', `+${boss.profile.score + (boss.level - 1) * 250} PTS`);

    // boss always drops supplies
    this.rollDrops(boss.position, 1, 1);

    // boss death => another kind of enemy joins the fight
    const unlocked = this.unlockNextThreat();
    if (unlocked) {
      const name = unlocked === 'heavy' ? 'JUGGERNAUT HEAVIES' : 'OPFOR MARKSMEN';
      this.events.onCenterMsg('NEW HOSTILE VARIANT DETECTED', `${name} are joining the battlefield`);
      for (let i = 0; i < 2; i++) this.spawnEnemy(unlocked);
    }
    this.boss = null;
    this.bossTimer = 34;
    this.bossBanner = false;
    void boss;
  }

  private rollDrops(pos: THREE.Vector3, ammoChance: number, healthChance: number) {
    const ammoC = this.pityDrop ? Math.min(0.9, ammoChance * 2.2) : ammoChance;
    if (Math.random() < ammoC) {
      this.spawnPickup('ammo', pos);
    }
    if (Math.random() < healthChance) {
      this.spawnPickup('health', pos);
    }
  }

  private spawnPickup(kind: PickupKind, at: THREE.Vector3) {
    const p = new Pickup(
      kind,
      at.clone().add(new THREE.Vector3((Math.random() - 0.5) * 1.2, 0, (Math.random() - 0.5) * 1.2))
    );
    this.pickups.push(p);
    this.world.scene.add(p.group);
  }

  // ------------------------------------------------------------ player logic

  private applyDamage(dmg: number, fromPos: THREE.Vector3, killer: string) {
    if (this.phase !== 'playing' || this.hp <= 0) return;
    this.hp -= dmg;
    this.lastDamageT = this.time;
    this.sfx.playerHurt();
    // direction of attacker relative to view
    const dx = fromPos.x - this.pos.x;
    const dz = fromPos.z - this.pos.z;
    const worldAng = Math.atan2(dx, -dz);
    let rel = ((worldAng - -this.yaw) * 180) / Math.PI;
    rel = ((rel % 360) + 360) % 360;
    this.events.onDamageFrom(rel);
    if (this.hp <= 0) {
      this.hp = 0;
      this.killedBy = killer;
      this.die();
    }
  }

  private die() {
    this.deathCount++;
    // dying unlocks the next variant too — new kind of enemy after each death
    this.unlockNextThreat();
    this.sfx.bossDeath();
    this.setPhase('dead');
    this.deathT = 0;
    if (document.pointerLockElement) document.exitPointerLock();
    if (this.score > this.best) {
      this.best = this.score;
      try {
        localStorage.setItem('sandstorm_best', String(this.best));
      } catch {
        /* ignore */
      }
    }
    const stats: DeathStats = {
      score: this.score,
      kills: this.kills,
      timeAlive: this.timeAlive,
      best: this.best,
      killedBy: this.killedBy,
      bossKills: this.bossKills,
    };
    window.setTimeout(() => {
      if (!this.disposed) this.events.onDeathStats(stats);
    }, 1100);
  }

  private updatePlayer(dt: number) {
    // --- desired direction
    const fwdKey = this.keys.has('KeyW') ? 1 : 0;
    const backKey = this.keys.has('KeyS') ? 1 : 0;
    const leftKey = this.keys.has('KeyA') ? 1 : 0;
    const rightKey = this.keys.has('KeyD') ? 1 : 0;
    const moveZ = fwdKey - backKey;
    const moveX = rightKey - leftKey;
    const moving = moveZ !== 0 || moveX !== 0;

    const wantCrouch = this.keys.has('KeyC') || this.keys.has('ControlLeft');
    this.crouching = wantCrouch && this.onGround;
    const wantSprint =
      this.keys.has('ShiftLeft') &&
      moveZ > 0 &&
      !this.crouching &&
      !this.adsHeld &&
      !this.fireHeld &&
      this.onGround;
    this.sprinting = wantSprint && moving;

    const speed = this.crouching
      ? CROUCH_SPEED
      : this.sprinting
        ? SPRINT_SPEED
        : this.weapon.adsT > 0.5
          ? WALK_SPEED * 0.62
          : WALK_SPEED;

    // direction in world space
    const sinY = Math.sin(this.yaw);
    const cosY = Math.cos(this.yaw);
    let dx = moveX * cosY - moveZ * sinY;
    let dz = -moveX * sinY - moveZ * cosY;
    const len = Math.hypot(dx, dz);
    if (len > 0) {
      dx /= len;
      dz /= len;
    }

    // acceleration / friction
    const accel = this.onGround ? 46 : 12;
    const targetVx = dx * speed;
    const targetVz = dz * speed;
    this.vel.x += (targetVx - this.vel.x) * Math.min(1, accel * dt * 0.24);
    this.vel.z += (targetVz - this.vel.z) * Math.min(1, accel * dt * 0.24);
    if (!moving && this.onGround) {
      const fr = Math.exp(-dt * 11);
      this.vel.x *= fr;
      this.vel.z *= fr;
    }

    // jump & gravity
    if (this.keys.has('Space') && this.onGround) {
      this.vel.y = JUMP_V;
      this.onGround = false;
    }
    this.vel.y -= GRAVITY * dt;

    // integrate + collide
    const next = this.tmpV1.set(this.pos.x + this.vel.x * dt, this.pos.y, this.pos.z + this.vel.z * dt);
    this.world.resolveCircle(next, PLAYER_RADIUS, 1.75);
    this.pos.x = next.x;
    this.pos.z = next.z;
    this.pos.y += this.vel.y * dt;

    const ground = this.world.groundHeightAt(this.pos.x, this.pos.z, this.pos.y);
    if (this.pos.y <= ground + 0.001) {
      if (!this.onGround && this.vel.y < -3) this.sfx.jumpLand(this.vel.y < -9);
      this.pos.y = ground;
      this.vel.y = 0;
      this.onGround = true;
    } else if (this.pos.y > ground + 0.05) {
      this.onGround = false;
    }

    // footsteps
    const hSpeed = Math.hypot(this.vel.x, this.vel.z);
    if (this.onGround && hSpeed > 0.8) {
      this.stepDist += hSpeed * dt;
      const stride = this.sprinting ? 2.6 : 2.0;
      if (this.stepDist > stride) {
        this.stepDist = 0;
        this.sfx.footstep(this.sprinting);
      }
    }

    // health regen (CoD style)
    if (this.time - this.lastDamageT > 4.5 && this.hp < 100) {
      this.hp = Math.min(100, this.hp + 24 * dt);
    }
    if (this.hp < 35) {
      this.heartT -= dt;
      if (this.heartT <= 0) {
        this.heartT = 0.95;
        this.sfx.heartbeat();
      }
    }

    // camera compose
    const targetEye = this.crouching ? EYE_CROUCH : EYE_STAND;
    this.eyeH += (targetEye - this.eyeH) * Math.min(1, dt * 10);
    this.bobPhase += dt * hSpeed * 1.6;
    const bobAmp = Math.min(0.045, hSpeed * 0.006) * (1 - this.weapon.adsT * 0.8);
    const bobY = Math.abs(Math.sin(this.bobPhase * 3.1)) * bobAmp;
    const bobX = Math.cos(this.bobPhase * 3.1) * bobAmp * 0.6;

    this.yawObj.position.set(this.pos.x + bobX * cosY, this.pos.y + this.eyeH + bobY, this.pos.z - bobX * sinY);
    this.yawObj.rotation.y = this.yaw;
    this.pitchObj.rotation.x = this.pitch + this.weapon.recoilPitch;
    this.camera.rotation.z = this.weapon.recoilYaw * 0.35;

    // FOV
    const targetFov = this.weapon.adsT > 0.01
      ? THREE.MathUtils.lerp(BASE_FOV, ADS_FOV, this.weapon.adsT)
      : this.sprinting
        ? SPRINT_FOV
        : BASE_FOV;
    if (Math.abs(this.camera.fov - targetFov) > 0.05) {
      this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, dt * 12);
      this.camera.updateProjectionMatrix();
    }
  }

  // ------------------------------------------------------------- main update

  private update(dt: number) {
    this.time += dt;

    if (this.phase === 'playing') {
      this.timeAlive += dt;
      this.updatePlayer(dt);

      // weapon
      const hSpeed = Math.hypot(this.vel.x, this.vel.z);
      this.weapon.update(dt, {
        adsHeld: this.adsHeld,
        fireHeld: this.fireHeld,
        moveSpeed: Math.min(1, hSpeed / WALK_SPEED),
        sprinting: this.sprinting,
        crouching: this.crouching,
        onGround: this.onGround,
        lookDX: this.lookDX,
        lookDY: this.lookDY,
        reloadPressed: this.reloadQueued,
      });
      this.reloadQueued = false;
      this.lookDX = 0;
      this.lookDY = 0;

      // entities
      const ctx: CombatCtx = {
        playerPos: this.tmpV2.set(this.pos.x, this.pos.y + this.eyeH - 0.25, this.pos.z),
        playerAlive: true,
        world: this.world,
        sfx: this.sfx,
        spawnTracer: (from, to, variant) => this.tracers.spawn(from, to, variant),
        muzzleFlash: (p) => this.muzzles.flash(p, 22),
        damagePlayer: (dmg, fromPos, killer) => this.applyDamage(dmg, fromPos, killer),
        firePing: (ang, big) => this.events.onFirePing(ang, big),
        time: this.time,
      };

      for (let i = this.enemies.length - 1; i >= 0; i--) {
        const e = this.enemies[i];
        e.update(dt, ctx);
        // separation so they don't stack
        for (let j = i - 1; j >= 0; j--) {
          const o = this.enemies[j];
          if (!o.isAlive || !e.isAlive) continue;
          const ddx = e.position.x - o.position.x;
          const ddz = e.position.z - o.position.z;
          const dd = Math.hypot(ddx, ddz);
          if (dd < 0.9 && dd > 0.001) {
            const push = ((0.9 - dd) / 2) * dt * 6;
            e.position.x += (ddx / dd) * push;
            e.position.z += (ddz / dd) * push;
            o.position.x -= (ddx / dd) * push;
            o.position.z -= (ddz / dd) * push;
          }
        }
        if (e.removeMe) {
          this.world.scene.remove(e.group);
          e.dispose();
          this.enemies.splice(i, 1);
        }
      }

      if (this.boss) {
        this.boss.update(dt, ctx);
        if (this.boss.removeMe) {
          this.world.scene.remove(this.boss.group);
          this.boss.dispose();
          this.boss = null;
        }
      }

      // pickups
      for (let i = this.pickups.length - 1; i >= 0; i--) {
        const p = this.pickups[i];
        p.update(dt);
        const dxz = Math.hypot(p.pos.x - this.pos.x, p.pos.z - this.pos.z);
        if (dxz < 1.7 && this.onGroundish()) {
          if (p.kind === 'ammo') {
            this.weapon.addReserve(90);
            this.sfx.pickup('ammo');
            this.events.onCenterMsg('AMMO RESUPPLY', '+90 reserve 5.56mm');
            this.pityDrop = false;
          } else {
            this.hp = Math.min(100, this.hp + 35);
            this.sfx.pickup('health');
            this.events.onCenterMsg('MEDKIT', '+35 health');
          }
          p.removeMe = true;
        }
        if (p.removeMe) {
          this.world.scene.remove(p.group);
          p.dispose();
          this.pickups.splice(i, 1);
        }
      }

      // respawn queue
      for (let i = this.respawnQueue.length - 1; i >= 0; i--) {
        const q = this.respawnQueue[i];
        q.t -= dt;
        if (q.t <= 0) {
          this.respawnQueue.splice(i, 1);
          const alive = this.enemies.filter((x) => x.isAlive).length;
          if (alive < this.enemyCap) this.spawnEnemy(q.kind);
        }
      }

      // boss scheduling
      if (!this.boss) {
        this.bossTimer -= dt;
        if (this.bossTimer <= 5 && !this.bossBanner) {
          this.bossBanner = true;
          this.sfx.alertPing();
          this.events.onCenterMsg('WARNING', 'A high-value target is approaching...');
        }
        if (this.bossTimer <= 0) {
          this.bossTimer = 9999;
          this.spawnBoss();
        }
      }

      // ammo pity: nearly dry => better drop odds
      if (this.weapon.ammo + this.weapon.reserve < 18) this.pityDrop = true;

      this.world.update(dt);
      this.world.trackSun(this.pos);
    } else if (this.phase === 'dead') {
      // death cam: slump to the ground
      this.deathT += dt;
      const p = Math.min(1, this.deathT / 1.1);
      const e = 1 - Math.pow(1 - p, 3);
      this.yawObj.position.set(this.pos.x, this.pos.y + THREE.MathUtils.lerp(this.eyeH, 0.5, e), this.pos.z);
      this.yawObj.rotation.y = this.yaw;
      this.pitchObj.rotation.x = this.pitch + e * 0.35;
      this.camera.rotation.z = e * 0.5;
    }

    // fx always tick (so death tracers finish)
    this.tracers.update(dt);
    this.impacts.update(dt);
    this.muzzles.update(dt);
  }

  private onGroundish(): boolean {
    return this.pos.y < 0.6;
  }

  // -------------------------------------------------------------------- HUD

  private emitHud() {
    const radar: RadarDot[] = [];
    for (const e of this.enemies) {
      if (!e.isAlive) continue;
      if (Math.abs(e.position.x - this.pos.x) > 52 || Math.abs(e.position.z - this.pos.z) > 52) continue;
      radar.push({ dx: e.position.x - this.pos.x, dz: e.position.z - this.pos.z, kind: e.kind });
    }
    if (this.boss && this.boss.isAlive) {
      radar.push({ dx: this.boss.position.x - this.pos.x, dz: this.boss.position.z - this.pos.z, kind: 'boss' });
    }
    for (const p of this.pickups) {
      if (Math.abs(p.pos.x - this.pos.x) > 52 || Math.abs(p.pos.z - this.pos.z) > 52) continue;
      radar.push({ dx: p.pos.x - this.pos.x, dz: p.pos.z - this.pos.z, kind: p.kind });
    }

    const yawDeg = ((-this.yaw * 180) / Math.PI % 360 + 360) % 360;
    const hurt = Math.max(0, 1 - (this.time - this.lastDamageT) / 0.8);

    this.events.onHud({
      hp: Math.round(this.hp),
      ammo: this.weapon.ammo,
      reserve: this.weapon.reserve,
      reloading: this.weapon.reloading,
      reloadPct: this.weapon.reloadPct,
      score: this.score,
      kills: this.kills,
      timeAlive: this.timeAlive,
      bossActive: !!this.boss && this.boss.isAlive,
      bossName: this.boss ? `${this.boss.kind}  LV.${this.boss.level}` : '',
      bossHp: this.boss ? Math.max(0, this.boss.hp) : 0,
      bossMaxHp: this.boss ? this.boss.maxHp : 1,
      crosshairGap: THREE.MathUtils.lerp(5, 0, this.weapon.adsT) + this.weapon.currentSpread * 620,
      ads: this.weapon.adsT > 0.6,
      sprint: this.sprinting,
      radar,
      yawDeg,
      enemiesAlive: this.enemies.filter((e) => e.isAlive).length + (this.boss ? 1 : 0),
      threatLevel: this.bossKills + 1,
      lowAmmo: this.weapon.ammo + this.weapon.reserve < 45,
      hurtFlash: hurt,
      lowHp: this.hp < 35,
      muted: this.sfx.isMuted,
    });
  }

  // ------------------------------------------------------------------- loop

  private loop = () => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.loop);
    const dt = Math.min(0.05, this.clock.getDelta());
    if (this.phase === 'paused') {
      this.render();
      return;
    }
    this.update(dt);
    this.hudAccum += dt;
    if (this.hudAccum > 0.1) {
      this.hudAccum = 0;
      this.emitHud();
    }
    this.render();
  };

  private render() {
    this.renderer.clear();
    this.renderer.render(this.world.scene, this.camera);
    this.renderer.clearDepth();
    this.renderer.render(this.weapon.scene, this.weapon.camera);
  }

  private onResize() {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    this.renderer.setSize(w, h);
    this.camera.aspect = this.aspect();
    this.camera.updateProjectionMatrix();
    this.weapon.resize(this.aspect());
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('mousedown', this.onMouseDown);
    window.removeEventListener('mouseup', this.onMouseUp);
    window.removeEventListener('mousemove', this.onMouseMove);
    window.removeEventListener('contextmenu', this.onContext);
    document.removeEventListener('pointerlockchange', this.onPointerLockChange);
    window.removeEventListener('blur', this.onWindowBlur);
    window.removeEventListener('resize', this.onResizeEvt);
    this.sfx.dispose();
    this.weapon.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentElement === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
