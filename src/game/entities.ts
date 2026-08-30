/**
 * Combat entities: enemy infantry (grunt / heavy / sniper), bosses,
 * ammo & health pickups, bullet tracers and impact effects.
 * All models are procedural three.js primitives.
 */
import * as THREE from 'three';
import type { World } from './world';
import type { SoundEngine } from './audio';

export type EnemyKind = 'grunt' | 'heavy' | 'sniper';

/** Battle sides. Solo survival uses RED players vs OPFOR bots. */
export type Team = 'red' | 'blue' | 'opfor';

const botIdPrefix = 'bot:';
export const isBotId = (id: string): boolean => id.startsWith(botIdPrefix);
export const botNetId = (id: string): number => Number(id.slice(botIdPrefix.length));
export const makeBotId = (netId: number): string => `${botIdPrefix}${netId}`;

/** One combatant the AI may engage (local player first, then squad mates). */
export interface CombatTarget {
  id: string;
  name: string;
  pos: THREE.Vector3; // chest height
  alive: boolean;
  team: Team;
}

/** One enemy shot, batched by the host for multiplayer relay. */
export interface NetShot {
  x: number; y: number; z: number; // muzzle
  tx: number; ty: number; tz: number; // end point
  sn: 'normal' | 'sniper';
  t: string | null; // target player id when the shot lands
  d: number; // damage
  k: string; // killer name
  v: number; // bullet velocity m/s (flight-delay on remote clients)
}

export interface CombatCtx {
  targets: CombatTarget[]; // all combatants the AI can engage
  playerPos: THREE.Vector3; // LOCAL player chest (UI hints / SP fallback)
  playerAlive: boolean;
  world: World;
  sfx: SoundEngine;
  spawnTracer: (
    from: THREE.Vector3,
    to: THREE.Vector3,
    variant?: 'normal' | 'sniper',
    speed?: number
  ) => void;
  muzzleFlash: (pos: THREE.Vector3) => void;
  damageTarget: (
    targetId: string,
    dmg: number,
    fromPos: THREE.Vector3,
    killer: string,
    killerId?: string
  ) => void;
  firePing: (angleDeg: number, big: boolean) => void;
  /** Run a callback later (bullet flight time). Processed by the game loop. */
  schedule: (delaySec: number, fn: () => void) => void;
  time: number;
  recordShot?: (shot: NetShot) => void; // host-only: batch shots for relay
}

interface KindStats {
  hp: number;
  speed: number;
  aggroRange: number;
  engageRange: number;
  preferred: number;
  burst: number;
  burstGap: number;
  cooldown: number;
  dmg: number;
  acc: number;
  aimTime: number;
  /** Bullet speed (m/s) — damage lands after distance/velocity delay. */
  bulletVel: number;
  /** How long the bot hides behind cover before peeking (multiplier). */
  holdMul: number;
  scale: number;
  moveWhileFire: boolean;
  score: number;
  ammoDrop: number;
  healthDrop: number;
}

export const KIND_STATS: Record<EnemyKind, KindStats> = {
  grunt: {
    hp: 100, speed: 3.5, aggroRange: 34, engageRange: 46, preferred: 13,
    burst: 3, burstGap: 0.13, cooldown: 1.6, dmg: 9, acc: 0.34, aimTime: 0.55,
    bulletVel: 700, holdMul: 0.8,
    scale: 1, moveWhileFire: true, score: 100, ammoDrop: 0.42, healthDrop: 0.24,
  },
  heavy: {
    hp: 250, speed: 2.3, aggroRange: 30, engageRange: 38, preferred: 10,
    burst: 6, burstGap: 0.09, cooldown: 2.1, dmg: 8, acc: 0.3, aimTime: 0.7,
    bulletVel: 700, holdMul: 1.15,
    scale: 1.16, moveWhileFire: false, score: 200, ammoDrop: 0.55, healthDrop: 0.3,
  },
  sniper: {
    hp: 110, speed: 2.7, aggroRange: 58, engageRange: 95, preferred: 33,
    burst: 1, burstGap: 0, cooldown: 2.6, dmg: 23, acc: 0.62, aimTime: 1.0,
    bulletVel: 950, holdMul: 1.7,
    scale: 1.02, moveWhileFire: false, score: 175, ammoDrop: 0.48, healthDrop: 0.26,
  },
};

const skinMat = new THREE.MeshStandardMaterial({ color: 0xc9a184, roughness: 0.9 });
const gunBlack = new THREE.MeshStandardMaterial({ color: 0x1c1c20, roughness: 0.5, metalness: 0.4 });

function stdMat(color: number, rough = 0.85): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, roughness: rough });
}

export class Enemy {
  readonly kind: EnemyKind;
  readonly group = new THREE.Group();
  hp: number;
  readonly maxHp: number;
  readonly stats: KindStats;
  dead = false;
  removeMe = false;
  /** Battle side. 'opfor' bots fight every player; 'red'/'blue' team bots
   *  only engage the opposite side (team deathmatch). */
  team: Team = 'opfor';

  protected pos = new THREE.Vector3();
  protected yaw = 0;
  protected state: 'wander' | 'combat' = 'wander';
  protected wanderTarget: THREE.Vector3 | null = null;
  protected wanderWait = 0;
  protected strafeDir = 1;
  protected strafeTimer = 1.5;
  protected burstLeft = 0;
  protected shotTimer = 0;
  protected cooldown = 1 + Math.random() * 1.5;
  protected aimT = 0;
  protected deathT = 0;
  protected flinchT = 0;
  protected walkPhase = Math.random() * 6;
  protected alerted = false;
  pinned = false; // QA: immobile target
  protected losProbeT = Math.random() * 0.5; // staggered sight checks

  // cover-and-peek combat behavior (fight like a player: hide, then peek-fire)
  protected coverState: 'open' | 'moving' | 'hold' | 'peek' = 'open';
  protected coverPos: THREE.Vector3 | null = null;
  protected coverRepathT = 0;
  protected holdTimer = 0;
  protected peekDir: THREE.Vector3 | null = null;
  protected peekFireT = 0;
  protected noCoverT = 0;

  // multiplayer / multi-target
  netId = 0;
  /** Stable scoreboard key across respawns (team-deathmatch bots only). */
  statKey = '';
  protected targetIdx = 0;
  protected retargetT = 0;
  protected tgt: CombatTarget | null = null;
  protected lastMoving = false;

  protected legL!: THREE.Group;
  protected legR!: THREE.Group;
  protected armL!: THREE.Group;
  protected armR!: THREE.Group;
  protected headMesh!: THREE.Mesh;
  protected gun!: THREE.Group;
  protected laser: THREE.Line | null = null;
  protected laserT = 0;
  protected mats: THREE.MeshStandardMaterial[] = [];

  constructor(kind: EnemyKind, spawn: THREE.Vector3) {
    this.kind = kind;
    this.stats = KIND_STATS[kind];
    this.hp = this.stats.hp;
    this.maxHp = this.stats.hp;
    this.pos.copy(spawn);
    this.buildModel();
    this.group.position.copy(this.pos);
    this.group.scale.setScalar(this.stats.scale);
  }

  // ------------------------------------------------------------------- model

  private buildModel() {
    const g = this.group;
    const c =
      this.kind === 'grunt'
        ? { shirt: 0x5f6247, pants: 0x6e6650, vest: 0x3c4033, helmet: 0x4c5040 }
        : this.kind === 'heavy'
          ? { shirt: 0x43474d, pants: 0x3c3f45, vest: 0x2b2e33, helmet: 0x232529 }
          : { shirt: 0x8a7c5c, pants: 0x77694c, vest: 0x5d5a42, helmet: 0x6b6748 };

    const shirt = stdMat(c.shirt);
    const pants = stdMat(c.pants);
    const vest = stdMat(c.vest);
    const helmet = stdMat(c.helmet);
    this.mats.push(shirt, pants, vest, helmet);

    const mkLeg = (side: 1 | -1) => {
      const pivot = new THREE.Group();
      pivot.position.set(0.11 * side, 0.88, 0);
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.86, 0.19), pants);
      m.position.y = -0.43;
      m.castShadow = true;
      pivot.add(m);
      const boot = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.12, 0.28), stdMat(0x2a2622));
      boot.position.set(0, -0.82, -0.04);
      boot.castShadow = true;
      pivot.add(boot);
      g.add(pivot);
      return pivot;
    };
    this.legL = mkLeg(-1);
    this.legR = mkLeg(1);

    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.6, 0.26), shirt);
    torso.position.y = 1.18;
    torso.castShadow = true;
    g.add(torso);
    const armor = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.42, 0.31), vest);
    armor.position.y = 1.22;
    armor.castShadow = true;
    g.add(armor);

    // small kind badge (orange for heavy)
    if (this.kind === 'heavy') {
      const badge = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.06, 0.02), stdMat(0xc4581f, 0.6));
      badge.position.set(0, 1.34, -0.165);
      g.add(badge);
    }

    const mkArm = (side: 1 | -1) => {
      const pivot = new THREE.Group();
      pivot.position.set(0.27 * side, 1.42, 0);
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.58, 0.15), shirt);
      m.position.y = -0.28;
      m.castShadow = true;
      pivot.add(m);
      const hand = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.12, 0.12), skinMat);
      hand.position.y = -0.6;
      pivot.add(hand);
      g.add(pivot);
      return pivot;
    };
    this.armL = mkArm(-1);
    this.armR = mkArm(1);

    // head + headgear
    this.headMesh = new THREE.Mesh(new THREE.SphereGeometry(0.165, 12, 10), skinMat);
    this.headMesh.position.y = 1.66;
    this.headMesh.castShadow = true;
    g.add(this.headMesh);
    if (this.kind === 'sniper') {
      const boonie = new THREE.Mesh(new THREE.ConeGeometry(0.3, 0.14, 10), helmet);
      boonie.position.y = 1.76;
      boonie.castShadow = true;
      g.add(boonie);
    } else {
      const helm = new THREE.Mesh(new THREE.SphereGeometry(0.19, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.62), helmet);
      helm.position.y = 1.68;
      helm.castShadow = true;
      g.add(helm);
      if (this.kind === 'heavy') {
        const visor = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.09, 0.06), stdMat(0x101216, 0.3));
        visor.position.set(0, 1.67, -0.16);
        g.add(visor);
      }
    }

    // rifle
    this.gun = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.09, 0.52), gunBlack);
    const mag = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.14, 0.06), gunBlack);
    mag.position.set(0, -0.1, 0.02);
    mag.rotation.x = 0.2;
    const stock = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.07, 0.16), stdMat(0x2c2c30));
    stock.position.set(0, -0.01, 0.32);
    if (this.kind === 'sniper') {
      const scope = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, 0.16, 10), gunBlack);
      scope.rotation.x = Math.PI / 2;
      scope.position.set(0, 0.085, -0.02);
      this.gun.add(scope);
    }
    this.gun.add(body, mag, stock);
    this.gun.position.set(0.24, 1.28, -0.24);
    g.add(this.gun);

    // sniper laser sight
    if (this.kind === 'sniper') {
      const lgeo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(0, 0, 0),
        new THREE.Vector3(0, 0, -1),
      ]);
      const lmat = new THREE.LineBasicMaterial({ color: 0xff4a3d, transparent: true, opacity: 0 });
      this.laser = new THREE.Line(lgeo, lmat);
      this.gun.add(this.laser);
    }
  }

  // -------------------------------------------------------------- properties

  get position(): THREE.Vector3 {
    return this.pos;
  }

  get isAlive(): boolean {
    return !this.dead;
  }

  /** External stimulus (gunfire nearby, damage) makes the enemy hunt the player. */
  alert() {
    this.alerted = true;
  }

  /** Color-coded shoulder patches so team bots read as RED/BLUE in the field. */
  setTeamVisual(team: Team) {
    this.team = team;
    if (team === 'opfor') return;
    const color = team === 'red' ? 0xd8402f : 0x2f7fd8;
    const mk = (side: 1 | -1) => {
      const patch = new THREE.Mesh(
        new THREE.BoxGeometry(0.05, 0.14, 0.2),
        new THREE.MeshStandardMaterial({ color, roughness: 0.6, emissive: color, emissiveIntensity: 0.25 })
      );
      patch.position.set(0.26 * side, 1.32, 0);
      this.group.add(patch);
    };
    mk(1);
    mk(-1);
  }

  /** Ray vs head sphere + body cylinder. Returns hit part & distance. */
  hitTest(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    maxDist: number
  ): { dist: number; head: boolean } | null {
    const s = this.stats.scale;
    // head sphere
    const hc = new THREE.Vector3(this.pos.x, this.pos.y + 1.66 * s, this.pos.z);
    const r = 0.24 * s;
    const oc = new THREE.Vector3().subVectors(origin, hc);
    const b = oc.dot(dir);
    const c = oc.dot(oc) - r * r;
    const disc = b * b - c;
    if (disc > 0) {
      const t = -b - Math.sqrt(disc);
      if (t > 0 && t < maxDist) return { dist: t, head: true };
    }
    // body cylinder (XZ)
    const R = 0.42 * s;
    const ox = origin.x - this.pos.x;
    const oz = origin.z - this.pos.z;
    const a = dir.x * dir.x + dir.z * dir.z;
    if (a < 1e-8) return null;
    const bq = 2 * (ox * dir.x + oz * dir.z);
    const cq = ox * ox + oz * oz - R * R;
    const d2 = bq * bq - 4 * a * cq;
    if (d2 < 0) return null;
    const t = (-bq - Math.sqrt(d2)) / (2 * a);
    if (t <= 0 || t >= maxDist) return null;
    const y = origin.y + dir.y * t - this.pos.y;
    if (y < 0.05 || y > 1.52 * s) return null;
    return { dist: t, head: false };
  }

  // ------------------------------------------------------------------- damage

  /** returns true if this damage killed the enemy */
  takeDamage(dmg: number, head: boolean): boolean {
    if (this.dead) return false;
    this.hp -= dmg;
    this.flinchT = 0.14;
    this.alerted = true;
    if (this.hp <= 0) {
      this.die();
      void head;
      return true;
    }
    return false;
  }

  protected die() {
    this.dead = true;
    this.deathT = 0;
    if (this.laser) {
      (this.laser.material as THREE.LineBasicMaterial).opacity = 0;
    }
  }

  // -------------------------------------------------------------------- logic

  update(dt: number, ctx: CombatCtx) {
    if (this.dead) {
      this.updateDeath(dt);
      return;
    }
    this.flinchT = Math.max(0, this.flinchT - dt);

    // ---- target selection (nearest LIVING OPPOSING combatant, re-evaluated)
    this.retargetT -= dt;
    const cur = ctx.targets[this.targetIdx];
    if (!cur || !cur.alive || cur.team === this.team || this.retargetT <= 0) {
      this.retargetT = 2 + Math.random() * 1.5;
      let best = -1;
      let bestD = Infinity;
      for (let i = 0; i < ctx.targets.length; i++) {
        const t = ctx.targets[i];
        if (!t.alive || t.team === this.team) continue;
        const d = (t.pos.x - this.pos.x) ** 2 + (t.pos.z - this.pos.z) ** 2;
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
      if (best >= 0) this.targetIdx = best;
    }
    this.tgt = ctx.targets[this.targetIdx] && ctx.targets[this.targetIdx].team !== this.team
      ? ctx.targets[this.targetIdx]
      : null;

    const toPlayer = this.tgt ? new THREE.Vector3().subVectors(this.tgt.pos, this.pos) : null;
    toPlayer?.setY(0);
    const dist = toPlayer ? toPlayer.length() : Infinity;

    if (this.tgt && toPlayer && !this.alerted && dist < this.stats.aggroRange) {
      this.alerted = true;
    }
    // sight detection: a bot that SEES an opposing combatant engages — but
    // bullets and aggression stay inside sane weapon range (no 200m laser bots)
    if (this.tgt && toPlayer && !this.alerted && this.losProbeT <= 0 && dist < this.stats.engageRange + 25) {
      this.losProbeT = 0.4 + Math.random() * 0.35;
      const eye = new THREE.Vector3(this.pos.x, this.pos.y + 1.5, this.pos.z);
      if (ctx.world.hasLOS(eye, this.tgt.pos)) this.alerted = true;
    }
    this.losProbeT -= dt;
    this.state = this.alerted && this.tgt && toPlayer ? 'combat' : 'wander';

    if (this.state === 'wander') {
      if (!this.pinned) this.updateWander(dt, ctx);
    } else if (toPlayer) {
      this.updateCombat(dt, ctx, dist, toPlayer.normalize());
    }

    // apply transform + animation
    this.group.position.copy(this.pos);
    this.group.rotation.y = this.yaw;
    this.animate(dt, ctx);
    this.updateLaser(ctx);
  }

  private updateWander(dt: number, ctx: CombatCtx) {
    this.cooldown = Math.max(this.cooldown, 0.6);
    this.coverState = 'open';
    this.coverPos = null;
    if (this.wanderWait > 0) {
      this.wanderWait -= dt;
      // patrol pause: scan the area like a soldier would
      this.yaw += Math.sin(ctx.time * 0.7 + this.walkPhase) * dt * 0.7;
      return;
    }
    if (!this.wanderTarget) {
      // purposeful patrol: hop between cover spots near the current position,
      // only falling back to random wandering when no cover is around
      const patrol = ctx.world.findCoverPoint(this.pos, null, 26);
      if (patrol && Math.random() < 0.75) {
        this.wanderTarget = patrol;
      } else {
        const a = Math.random() * Math.PI * 2;
        const r = 4 + Math.random() * 12;
        this.wanderTarget = new THREE.Vector3(
          this.pos.x + Math.cos(a) * r,
          0,
          this.pos.z + Math.sin(a) * r
        );
      }
    }
    const to = new THREE.Vector3().subVectors(this.wanderTarget, this.pos);
    to.y = 0;
    if (to.length() < 0.6) {
      this.wanderTarget = null;
      this.wanderWait = 1.5 + Math.random() * 3.5;
      return;
    }
    this.moveDir(to.normalize(), this.stats.speed * 0.45, dt, ctx);
  }

  /**
   * Player-style combat: close distance, dive behind cover, hide, then PEEK
   * out to deliver a burst before ducking back. Falls back to strafing when
   * no cover is available.
   */
  private updateCombat(dt: number, ctx: CombatCtx, dist: number, toPlayer: THREE.Vector3) {
    // face player
    const targetYaw = Math.atan2(-toPlayer.x, -toPlayer.z) + Math.PI;
    let dy = targetYaw - this.yaw;
    while (dy > Math.PI) dy -= Math.PI * 2;
    while (dy < -Math.PI) dy += Math.PI * 2;
    this.yaw += dy * Math.min(1, dt * 8);

    const stats = this.stats;
    const aimFrom = new THREE.Vector3(this.pos.x, this.pos.y + 1.4, this.pos.z);
    const los = this.tgt ? ctx.world.hasLOS(aimFrom, this.tgt.pos) : false;
    const tgtEye = this.tgt
      ? new THREE.Vector3(this.tgt.pos.x, this.tgt.pos.y + 0.2, this.tgt.pos.z)
      : null;

    // ---------------- cover state machine ----------------
    this.coverRepathT -= dt;
    this.noCoverT = Math.max(0, this.noCoverT - dt);

    if (this.coverState === 'open') {
      // look for cover when exposed (throttled — finding cover scans the world)
      if (!this.pinned && tgtEye && this.coverRepathT <= 0) {
        this.coverRepathT = 1.2 + Math.random();
        const c = ctx.world.findCoverPoint(this.pos, tgtEye, 17);
        if (c) {
          this.coverPos = c;
          this.coverState = 'moving';
        } else {
          this.noCoverT = 2.5; // open-field fight for a while
        }
      }
    }

    let moving = false;
    const inCoverCycle = this.coverState === 'moving' || this.coverState === 'hold';

    if (this.coverState === 'moving' && this.coverPos) {
      const toCover = new THREE.Vector3().subVectors(this.coverPos, this.pos);
      toCover.y = 0;
      if (toCover.length() < 0.7) {
        this.coverState = 'hold';
        this.holdTimer = (0.7 + Math.random() * 1.4) * stats.holdMul;
      } else {
        this.moveDir(toCover.normalize(), stats.speed * 0.9, dt, ctx);
        moving = true;
      }
    } else if (this.coverState === 'hold') {
      // hidden: hold tight (small stance shifts), then peek out to fire
      this.holdTimer -= dt;
      if (this.holdTimer <= 0) {
        const perp = new THREE.Vector3(-toPlayer.z, 0, toPlayer.x);
        // prefer the peek side that actually restores line of sight
        const probe = (s: number) => {
          if (!this.coverPos || !tgtEye) return false;
          const p = this.coverPos.clone().addScaledVector(perp, s * 1.6);
          return ctx.world.hasLOS(tgtEye, new THREE.Vector3(p.x, 1.4, p.z));
        };
        const side = probe(1) ? 1 : probe(-1) ? -1 : this.strafeDir;
        this.peekDir = perp.multiplyScalar(side).normalize();
        this.coverState = 'peek';
        this.peekFireT = 1.1 + Math.random() * 1.3;
      }
    } else if (this.coverState === 'peek') {
      // step out of cover; fire while the sight line is open, then duck back
      this.peekFireT -= dt;
      if (this.peekDir) {
        this.moveDir(this.peekDir, stats.speed * 0.5, dt, ctx);
        moving = true;
      }
      const done = this.peekFireT <= 0 || (this.burstLeft === 0 && this.cooldown > stats.cooldown * 0.5);
      if (done && this.coverPos) {
        this.coverState = 'moving';
        // refresh the hide spot (target may have flanked)
        if (tgtEye) {
          const c = ctx.world.findCoverPoint(this.pos, tgtEye, 14);
          if (c) this.coverPos = c;
        }
      } else if (done) {
        this.coverState = 'open';
      }
    }

    // classic advance / retreat when not using cover (or no cover found)
    if (!inCoverCycle && this.coverState !== 'peek' && !this.pinned) {
      if (dist > stats.preferred + 3) {
        this.moveDir(toPlayer, stats.speed, dt, ctx);
        moving = true;
      } else if (dist < stats.preferred - 4 || (los && this.noCoverT > 0 && Math.random() < dt * 0.8)) {
        this.moveDir(toPlayer.clone().negate(), stats.speed * 0.7, dt, ctx);
        moving = true;
      } else {
        this.strafeTimer -= dt;
        if (this.strafeTimer <= 0) {
          this.strafeTimer = 1.2 + Math.random() * 1.8;
          this.strafeDir = Math.random() > 0.5 ? 1 : -1;
        }
        const side = new THREE.Vector3(-toPlayer.z, 0, toPlayer.x).multiplyScalar(this.strafeDir);
        this.moveDir(side, stats.speed * 0.55, dt, ctx);
        moving = true;
      }
    }
    this.lastMoving = moving;

    // firing — only while the target is actually visible (peeking or open)
    // and inside real weapon range; aim builds faster when stationary
    const wantShoot = los && dist < stats.engageRange && this.coverState !== 'hold';
    if (wantShoot) {
      this.aimT += dt * (moving ? (stats.moveWhileFire ? 0.7 : 0.25) : 1);
      if (stats.moveWhileFire) this.aimT = Math.max(this.aimT, 0.35);
    } else if (!stats.moveWhileFire) {
      this.aimT = Math.max(0, this.aimT - dt * 0.5);
    } else {
      this.aimT = Math.max(0, this.aimT - dt * 0.35);
    }

    if (this.laser && this.aimT > stats.aimTime * 0.4 && !this.dead) {
      this.laserT = Math.min(1, this.aimT / Math.max(0.01, stats.aimTime));
    }

    this.cooldown -= dt;
    if (this.burstLeft > 0) {
      this.shotTimer -= dt;
      if (this.shotTimer <= 0) {
        this.fireShot(ctx, dist, moving);
        this.burstLeft--;
        this.shotTimer = stats.burstGap;
      }
    } else if (wantShoot && this.aimT >= stats.aimTime && this.cooldown <= 0) {
      this.burstLeft = stats.burst;
      this.shotTimer = 0;
      this.aimT = 0;
      this.cooldown = stats.cooldown + Math.random() * 0.8;
      if (this.kind === 'sniper') ctx.sfx.sniperCharge(dist);
      // after firing from the open, seek cover (hide-and-shoot rhythm)
      if (this.coverState === 'open' && !this.pinned) this.coverRepathT = Math.min(this.coverRepathT, 0.35);
    }
  }

  private moveDir(dir: THREE.Vector3, speed: number, dt: number, ctx: CombatCtx) {
    const target = this.pos.clone().addScaledVector(dir, speed * dt);
    const next = target.clone();
    ctx.world.resolveCircle(next, 0.45, 1.7);
    // small displacement from the intended step => the way is clear
    if (next.distanceToSquared(target) < (speed * dt * 0.25) ** 2) {
      this.pos.copy(next);
    } else {
      // fully blocked: slide at 90°
      const alt = new THREE.Vector3(-dir.z, 0, dir.x).multiplyScalar(this.strafeDir);
      const n2 = this.pos.clone().addScaledVector(alt, speed * dt);
      ctx.world.resolveCircle(n2, 0.45, 1.7);
      this.pos.copy(n2);
      this.strafeTimer = Math.min(this.strafeTimer, 0.4);
    }
    this.pos.y = 0;
  }

  private fireShot(ctx: CombatCtx, dist: number, moving: boolean) {
    const tgt = this.tgt;
    const muzzle = new THREE.Vector3();
    this.gun.getWorldPosition(muzzle);
    ctx.muzzleFlash(muzzle);
    ctx.sfx.enemyShot(dist, this.kind === 'heavy');
    const ang = Math.atan2(ctx.playerPos.x - this.pos.x, ctx.playerPos.z - this.pos.z);
    ctx.firePing((ang * 180) / Math.PI, this.kind === 'heavy');

    // slightly less accurate while firing on the move; distance degrades it further
    const acc = this.stats.acc
      * (moving ? 0.65 : 1)
      * (dist > 80 ? 0.4 : dist > 30 ? 0.6 : 1);
    const hitRoll = Math.random() < acc;
    const target = (tgt ? tgt.pos : ctx.playerPos).clone();
    if (hitRoll) {
      target.x += (Math.random() - 0.5) * 0.2;
      target.y += (Math.random() - 0.5) * 0.2;
    } else {
      const off = 0.6 + Math.random() * 1.6;
      target.x += (Math.random() - 0.5) * 2 * off;
      target.y += (Math.random() - 0.5) * off;
      target.z += (Math.random() - 0.5) * 2 * off;
    }
    const vel = this.stats.bulletVel;
    ctx.spawnTracer(muzzle, target, this.kind === 'sniper' ? 'sniper' : 'normal');
    // realistic bullet flight: the hit lands after distance / muzzle velocity
    if (hitRoll && tgt && tgt.alive) {
      const dmg = this.stats.dmg;
      const from = this.pos.clone();
      const killer = this.kindName();
      const tid = tgt.id;
      ctx.schedule(dist / vel, () => ctx.damageTarget(tid, dmg, from, killer));
    }
    ctx.recordShot?.({
      x: muzzle.x, y: muzzle.y, z: muzzle.z,
      tx: target.x, ty: target.y, tz: target.z,
      sn: this.kind === 'sniper' ? 'sniper' : 'normal',
      t: hitRoll && tgt && tgt.alive ? tgt.id : null,
      d: this.stats.dmg,
      k: this.kindName(),
      v: vel,
    });
  }

  kindName(): string {
    return this.kind === 'grunt' ? 'OpFor Grunt' : this.kind === 'heavy' ? 'Juggernaut Heavy' : 'OpFor Sniper';
  }

  /** Snapshot state for multiplayer relay. */
  aiState(): 'wander' | 'combat' | 'dead' {
    return this.dead ? 'dead' : this.state;
  }

  /** QA probe: internal AI timing state. */
  probe() {
    return {
      alerted: this.alerted,
      state: this.state,
      aimT: +this.aimT.toFixed(2),
      cooldown: +this.cooldown.toFixed(2),
      burst: this.burstLeft,
      moving: this.lastMoving,
      hp: Math.round(this.hp),
    };
  }

  private updateLaser(ctx: CombatCtx) {
    if (!this.laser) return;
    const aimAt = this.tgt ? this.tgt.pos : ctx.playerPos;
    const mat = this.laser.material as THREE.LineBasicMaterial;
    if (this.laserT > 0 && !this.dead) {
      const from = new THREE.Vector3();
      this.gun.getWorldPosition(from);
      const len = aimAt.clone().sub(from);
      this.laser.scale.z = Math.max(0.01, len.length());
      this.laser.lookAt(aimAt);
      const pulse = 0.25 + 0.55 * this.laserT + Math.sin(ctx.time * 30) * 0.08;
      mat.opacity = this.laserT >= 1 ? 0.2 : pulse;
    } else {
      mat.opacity = 0;
      this.laserT = 0;
    }
    if (this.aimT <= 0.01) this.laserT = 0;
  }

  protected animate(dt: number, ctx: CombatCtx) {
    const speed = this.state === 'wander' ? 0.45 : 0.8;
    const amp = this.state === 'combat' ? 0.5 : 0.4;
    this.walkPhase += dt * 7 * speed * 2;
    const s = Math.sin(this.walkPhase);
    this.legL.rotation.x = s * amp;
    this.legR.rotation.x = -s * amp;

    const aiming = this.state === 'combat' && this.aimT > 0.05;
    if (aiming) {
      // raise rifle toward player
      this.armR.rotation.x = THREE.MathUtils.lerp(this.armR.rotation.x, -1.35, dt * 8);
      this.armL.rotation.x = THREE.MathUtils.lerp(this.armL.rotation.x, -1.1, dt * 8);
      const aimY = (this.tgt ? this.tgt.pos.y : ctx.playerPos.y) - (this.pos.y + 1.35);
      this.gun.rotation.x = THREE.MathUtils.lerp(
        this.gun.rotation.x,
        Math.atan2(aimY, 8) * 0.6,
        dt * 8
      );
      this.gun.position.set(0.14, 1.4, -0.3);
    } else {
      this.armR.rotation.x = THREE.MathUtils.lerp(this.armR.rotation.x, -s * 0.4 - 0.25, dt * 6);
      this.armL.rotation.x = THREE.MathUtils.lerp(this.armL.rotation.x, s * 0.4 - 0.25, dt * 6);
      this.gun.position.set(0.24, 1.28, -0.24);
      this.gun.rotation.x = THREE.MathUtils.lerp(this.gun.rotation.x, 0.5, dt * 6);
    }
    if (this.flinchT > 0) {
      this.group.position.y += Math.sin(this.flinchT * 40) * 0.02;
      this.group.rotation.z = Math.sin(this.flinchT * 55) * 0.05;
    } else {
      this.group.rotation.z *= 0.8;
    }
  }

  protected updateDeath(dt: number) {
    this.deathT += dt;
    const p = Math.min(1, this.deathT / 0.5);
    this.group.rotation.x = -(Math.PI / 2) * (1 - Math.pow(1 - p, 2.2));
    if (this.deathT > 2.8) {
      const fade = Math.min(1, (this.deathT - 2.8) / 0.9);
      for (const m of this.mats) {
        m.transparent = true;
        m.opacity = 1 - fade;
      }
      skinMat.opacity = 1;
      if (fade >= 1) this.removeMe = true;
    }
  }

  dispose() {
    this.group.traverse((o) => {
      if (o instanceof THREE.Mesh || o instanceof THREE.Line) {
        o.geometry.dispose();
      }
    });
  }
}

// ------------------------------------------------------------------- Boss

export type BossKind = 'JUGGERNAUT' | 'WARLORD';

interface BossProfile {
  hp: number;
  speed: number;
  engage: number;
  preferred: number;
  burst: number;
  burstGap: number;
  cooldown: number;
  dmg: number;
  acc: number;
  aimTime: number;
  scale: number;
  score: number;
}

const BOSS_PROFILES: Record<BossKind, BossProfile> = {
  JUGGERNAUT: {
    hp: 620, speed: 1.8, engage: 46, preferred: 11, burst: 10, burstGap: 0.085,
    cooldown: 2.4, dmg: 6, acc: 0.24, aimTime: 0.8, scale: 1.55, score: 1500,
  },
  WARLORD: {
    hp: 440, speed: 2.9, engage: 68, preferred: 20, burst: 2, burstGap: 0.3,
    cooldown: 1.8, dmg: 16, acc: 0.5, aimTime: 0.6, scale: 1.3, score: 1500,
  },
};
const BOSS_BULLET_VEL = 800;

export class Boss {
  readonly kind: BossKind;
  readonly level: number;
  readonly group = new THREE.Group();
  hp: number;
  maxHp: number;
  profile: BossProfile;
  dead = false;
  removeMe = false;

  protected pos = new THREE.Vector3();
  protected yaw = 0;
  protected burstLeft = 0;
  protected shotTimer = 0;
  protected cooldown = 2;
  protected aimT = 0;
  protected strafeDir = 1;
  protected strafeTimer = 2;
  protected deathT = 0;
  protected walkPhase = 0;
  protected legL!: THREE.Group;
  protected legR!: THREE.Group;
  protected armL!: THREE.Group;
  protected armR!: THREE.Group;
  protected gun!: THREE.Group;
  protected mats: THREE.MeshStandardMaterial[] = [];

  // multiplayer / multi-target
  netId = 0;
  protected tgt: CombatTarget | null = null;
  protected targetIdx = 0;
  protected retargetT = 0;

  constructor(kind: BossKind, level: number, spawn: THREE.Vector3) {
    this.kind = kind;
    this.level = level;
    this.profile = { ...BOSS_PROFILES[kind] };
    this.profile.hp += (level - 1) * (kind === 'JUGGERNAUT' ? 240 : 170);
    this.profile.dmg += (level - 1) * 1.5;
    this.profile.acc = Math.min(0.5, this.profile.acc + (level - 1) * 0.04);
    this.hp = this.profile.hp;
    this.maxHp = this.profile.hp;
    this.pos.copy(spawn);
    this.buildModel();
    this.group.position.copy(this.pos);
    this.group.scale.setScalar(this.profile.scale);
  }

  private buildModel() {
    const g = this.group;
    const isJug = this.kind === 'JUGGERNAUT';
    const armor = stdMat(isJug ? 0x2c2f35 : 0x33302b, 0.5);
    const dark = stdMat(0x1d1f24, 0.45);
    const accent = stdMat(isJug ? 0x8a3b2e : 0x7a2f2a, 0.55);
    this.mats.push(armor, dark, accent);

    const mkLeg = (side: 1 | -1) => {
      const pivot = new THREE.Group();
      pivot.position.set(0.16 * side, 1.0, 0);
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.98, 0.26), dark);
      m.position.y = -0.49;
      m.castShadow = true;
      pivot.add(m);
      g.add(pivot);
      return pivot;
    };
    this.legL = mkLeg(-1);
    this.legR = mkLeg(1);

    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.72, 0.4), armor);
    torso.position.y = 1.36;
    torso.castShadow = true;
    g.add(torso);
    const plate = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.4, 0.08), accent);
    plate.position.set(0, 1.42, -0.22);
    g.add(plate);

    const mkArm = (side: 1 | -1) => {
      const pivot = new THREE.Group();
      pivot.position.set(0.38 * side, 1.62, 0);
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.68, 0.2), dark);
      m.position.y = -0.33;
      m.castShadow = true;
      pivot.add(m);
      g.add(pivot);
      return pivot;
    };
    this.armL = mkArm(-1);
    this.armR = mkArm(1);

    const head = new THREE.Mesh(new THREE.SphereGeometry(0.2, 12, 10), dark);
    head.position.y = 1.92;
    head.castShadow = true;
    g.add(head);
    const mask = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.16, 0.1), accent);
    mask.position.set(0, 1.9, -0.17);
    g.add(mask);
    const helm = new THREE.Mesh(
      new THREE.SphereGeometry(0.23, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.6),
      armor
    );
    helm.position.y = 1.94;
    g.add(helm);

    // weapon — big minigun for jug, heavy DMR for warlord
    this.gun = new THREE.Group();
    if (isJug) {
      const drums = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.5, 10), dark);
      drums.rotation.x = Math.PI / 2;
      drums.position.z = -0.2;
      const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.5, 8), dark);
      barrel.rotation.x = Math.PI / 2;
      barrel.position.z = -0.55;
      this.gun.add(drums, barrel);
    } else {
      const body = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.12, 0.8), dark);
      const scope = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.2, 8), dark);
      scope.rotation.x = Math.PI / 2;
      scope.position.set(0, 0.1, -0.1);
      this.gun.add(body, scope);
    }
    this.gun.position.set(0.3, 1.5, -0.35);
    g.add(this.gun);
  }

  get position(): THREE.Vector3 {
    return this.pos;
  }

  get isAlive(): boolean {
    return !this.dead;
  }

  /** Snapshot state for multiplayer relay. */
  aiState(): 'wander' | 'combat' | 'dead' {
    return this.dead ? 'dead' : this.aimT > 0.05 || this.burstLeft > 0 ? 'combat' : 'wander';
  }

  hitTest(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    maxDist: number
  ): { dist: number; head: boolean } | null {
    const s = this.profile.scale;
    const hc = new THREE.Vector3(this.pos.x, this.pos.y + 1.92 * s, this.pos.z);
    const oc = new THREE.Vector3().subVectors(origin, hc);
    const b = oc.dot(dir);
    const c = oc.dot(oc) - (0.3 * s) ** 2;
    const disc = b * b - c;
    if (disc > 0) {
      const t = -b - Math.sqrt(disc);
      if (t > 0 && t < maxDist) return { dist: t, head: true };
    }
    const R = 0.62 * s;
    const ox = origin.x - this.pos.x;
    const oz = origin.z - this.pos.z;
    const a = dir.x * dir.x + dir.z * dir.z;
    if (a < 1e-8) return null;
    const bq = 2 * (ox * dir.x + oz * dir.z);
    const cq = ox * ox + oz * oz - R * R;
    const d2 = bq * bq - 4 * a * cq;
    if (d2 < 0) return null;
    const t = (-bq - Math.sqrt(d2)) / (2 * a);
    if (t <= 0 || t >= maxDist) return null;
    const y = origin.y + dir.y * t - this.pos.y;
    if (y < 0.05 || y > 1.85 * s) return null;
    return { dist: t, head: false };
  }

  takeDamage(dmg: number, head: boolean): boolean {
    if (this.dead) return false;
    this.hp -= head ? dmg * 1.5 : dmg;
    if (this.hp <= 0) {
      this.dead = true;
      this.deathT = 0;
      return true;
    }
    return false;
  }

  update(dt: number, ctx: CombatCtx) {
    if (this.dead) {
      this.deathT += dt;
      const p = Math.min(1, this.deathT / 0.8);
      this.group.rotation.x = -(Math.PI / 2) * (1 - Math.pow(1 - p, 2));
      if (this.deathT > 3.4) {
        const fade = Math.min(1, (this.deathT - 3.4) / 1);
        for (const m of this.mats) {
          m.transparent = true;
          m.opacity = 1 - fade;
        }
        if (fade >= 1) this.removeMe = true;
      }
      return;
    }

    // target selection — bosses hunt the nearest living combatant
    this.retargetT -= dt;
    const cur = ctx.targets[this.targetIdx];
    if (!cur || !cur.alive || this.retargetT <= 0) {
      this.retargetT = 2 + Math.random() * 1.5;
      let best = -1;
      let bestD = Infinity;
      for (let i = 0; i < ctx.targets.length; i++) {
        const t = ctx.targets[i];
        if (!t.alive) continue;
        const d = (t.pos.x - this.pos.x) ** 2 + (t.pos.z - this.pos.z) ** 2;
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
      if (best >= 0) this.targetIdx = best;
    }
    this.tgt = ctx.targets[this.targetIdx] ?? ctx.targets[0] ?? null;

    const toTarget = this.tgt ? new THREE.Vector3().subVectors(this.tgt.pos, this.pos) : null;
    toTarget?.setY(0);
    if (!toTarget) return; // nobody alive to hunt
    const dist = toTarget.length();
    const dir = toTarget.clone().normalize();

    const targetYaw = Math.atan2(-dir.x, -dir.z) + Math.PI;
    let dy = targetYaw - this.yaw;
    while (dy > Math.PI) dy -= Math.PI * 2;
    while (dy < -Math.PI) dy += Math.PI * 2;
    this.yaw += dy * Math.min(1, dt * 4.5);

    const los = ctx.world.hasLOS(
      new THREE.Vector3(this.pos.x, this.pos.y + 1.6, this.pos.z),
      this.tgt!.pos
    );
    const wantShoot = los && dist < this.profile.engage && this.tgt!.alive;

    // move: bosses never stop hunting
    if (dist > this.profile.preferred + 3) {
      const next = this.pos.clone().addScaledVector(dir, this.profile.speed * dt);
      ctx.world.resolveCircle(next, 0.55 * this.profile.scale, 2.2);
      this.pos.copy(next);
      this.walkPhase += dt * 5;
    } else if (dist < this.profile.preferred - 5) {
      const next = this.pos.clone().addScaledVector(dir, -this.profile.speed * 0.6 * dt);
      ctx.world.resolveCircle(next, 0.55 * this.profile.scale, 2.2);
      this.pos.copy(next);
    } else {
      this.strafeTimer -= dt;
      if (this.strafeTimer <= 0) {
        this.strafeTimer = 1.5 + Math.random() * 2;
        this.strafeDir = Math.random() > 0.5 ? 1 : -1;
      }
      const side = new THREE.Vector3(-dir.z, 0, dir.x).multiplyScalar(this.strafeDir);
      const next = this.pos.clone().addScaledVector(side, this.profile.speed * 0.5 * dt);
      ctx.world.resolveCircle(next, 0.55 * this.profile.scale, 2.2);
      this.pos.copy(next);
    }
    this.pos.y = 0;

    // shooting
    this.cooldown -= dt;
    if (this.burstLeft > 0) {
      this.shotTimer -= dt;
      if (this.shotTimer <= 0) {
        this.fireShot(ctx, dist);
        this.burstLeft--;
        this.shotTimer = this.profile.burstGap;
      }
    } else if (wantShoot && this.cooldown <= 0) {
      this.aimT += dt;
      if (this.aimT >= this.profile.aimTime) {
        this.burstLeft = this.profile.burst;
        this.shotTimer = 0;
        this.aimT = 0;
        this.cooldown = this.profile.cooldown + Math.random() * 0.7;
      }
    }

    this.group.position.copy(this.pos);
    this.group.rotation.y = this.yaw;

    // anim
    const s = Math.sin(this.walkPhase);
    this.legL.rotation.x = s * 0.42;
    this.legR.rotation.x = -s * 0.42;
    if (wantShoot) {
      this.armR.rotation.x = THREE.MathUtils.lerp(this.armR.rotation.x, -1.3, dt * 5);
      this.armL.rotation.x = THREE.MathUtils.lerp(this.armL.rotation.x, -1.05, dt * 5);
    }
  }

  private fireShot(ctx: CombatCtx, dist: number) {
    const tgt = this.tgt;
    const muzzle = new THREE.Vector3();
    this.gun.getWorldPosition(muzzle);
    ctx.muzzleFlash(muzzle);
    ctx.sfx.enemyShot(dist, true);
    const ang = Math.atan2(ctx.playerPos.x - this.pos.x, ctx.playerPos.z - this.pos.z);
    ctx.firePing((ang * 180) / Math.PI, true);

    const hitRoll = Math.random() < this.profile.acc;
    const target = (tgt ? tgt.pos : ctx.playerPos).clone();
    if (hitRoll) {
      target.x += (Math.random() - 0.5) * 0.2;
      target.y += (Math.random() - 0.5) * 0.2;
    } else {
      const off = 0.8 + Math.random() * 1.8;
      target.x += (Math.random() - 0.5) * 2 * off;
      target.y += (Math.random() - 0.5) * off;
      target.z += (Math.random() - 0.5) * 2 * off;
    }
    ctx.spawnTracer(muzzle, target, 'sniper');
    // bullet flight delay — damage lands when the round arrives
    if (hitRoll && tgt && tgt.alive) {
      const dmg = this.profile.dmg;
      const killer = `${this.kind} (Lv.${this.level})`;
      const from = this.pos.clone();
      const tid = tgt.id;
      ctx.schedule(dist / BOSS_BULLET_VEL, () => ctx.damageTarget(tid, dmg, from, killer));
    }
    ctx.recordShot?.({
      x: muzzle.x, y: muzzle.y, z: muzzle.z,
      tx: target.x, ty: target.y, tz: target.z,
      sn: 'sniper',
      t: hitRoll && tgt && tgt.alive ? tgt.id : null,
      d: this.profile.dmg,
      k: `${this.kind} (Lv.${this.level})`,
      v: BOSS_BULLET_VEL,
    });
  }

  dispose() {
    this.group.traverse((o) => {
      if (o instanceof THREE.Mesh) o.geometry.dispose();
    });
  }
}

// ------------------------------------------------------------------ pickups

export type PickupKind = 'ammo' | 'health';

export class Pickup {
  readonly kind: PickupKind;
  readonly group = new THREE.Group();
  removeMe = false;
  pid = ''; // multiplayer pickup id (host-assigned)
  private t = Math.random() * 6;
  private life = 32;

  constructor(kind: PickupKind, pos: THREE.Vector3) {
    this.kind = kind;
    this.group.position.set(pos.x, 0, pos.z);

    if (kind === 'ammo') {
      const box = new THREE.Mesh(
        new THREE.BoxGeometry(0.56, 0.34, 0.36),
        stdMat(0x55603c, 0.7)
      );
      box.castShadow = true;
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.1, 0.38), stdMat(0xd9c46a, 0.5));
      stripe.position.y = 0.04;
      this.group.add(box, stripe);
    } else {
      const box = new THREE.Mesh(
        new THREE.BoxGeometry(0.42, 0.42, 0.42),
        stdMat(0xe8e4da, 0.5)
      );
      box.castShadow = true;
      const c1 = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.1, 0.02), stdMat(0xc03a2e, 0.5));
      c1.position.z = -0.22;
      const c2 = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.3, 0.02), stdMat(0xc03a2e, 0.5));
      c2.position.z = -0.22;
      this.group.add(box, c1, c2);
    }
    // glow ring so it's visible in the field
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.42, 0.5, 24),
      new THREE.MeshBasicMaterial({
        color: kind === 'ammo' ? 0xd9c46a : 0x5fd07a,
        transparent: true,
        opacity: 0.55,
        side: THREE.DoubleSide,
      })
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.03;
    this.group.add(ring);
  }

  update(dt: number) {
    this.t += dt;
    this.life -= dt;
    this.group.rotation.y += dt * 1.6;
    this.group.position.y = 0.35 + Math.sin(this.t * 2.2) * 0.08;
    if (this.life < 6) {
      const blink = Math.sin(this.t * 10) > 0;
      this.group.visible = blink;
    }
    if (this.life <= 0) this.removeMe = true;
  }

  get pos(): THREE.Vector3 {
    return this.group.position;
  }

  dispose() {
    this.group.traverse((o) => {
      if (o instanceof THREE.Mesh) o.geometry.dispose();
    });
  }
}

// -------------------------------------------------------------- FX systems

export class TracerPool {
  private pool: {
    mesh: THREE.Mesh;
    from: THREE.Vector3;
    to: THREE.Vector3;
    t: number;
    dur: number;
    len: number;
  }[] = [];
  private free: THREE.Mesh[] = [];

  constructor(scene: THREE.Scene, count = 48) {
    const geo = new THREE.BoxGeometry(0.018, 0.018, 1);
    geo.translate(0, 0, -0.5);
    for (let i = 0; i < count; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xffd98a,
        transparent: true,
        opacity: 0.9,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const m = new THREE.Mesh(geo, mat);
      m.visible = false;
      scene.add(m);
      this.free.push(m);
    }
  }

  spawn(from: THREE.Vector3, to: THREE.Vector3, variant: 'normal' | 'sniper' = 'normal', speed = 700) {
    const mesh = this.free.pop();
    if (!mesh) return;
    const dist = from.distanceTo(to);
    if (dist < 0.5) return;
    const len = Math.min(variant === 'sniper' ? 10 : 5.5, dist);
    (mesh.material as THREE.MeshBasicMaterial).color.setHex(variant === 'sniper' ? 0xff6a55 : 0xffd98a);
    (mesh.material as THREE.MeshBasicMaterial).opacity = 0.95;
    mesh.position.copy(from);
    mesh.lookAt(to);
    mesh.scale.set(1, 1, len);
    mesh.visible = true;
    this.pool.push({
      mesh,
      from: from.clone(),
      to: to.clone(),
      t: 0,
      // tracer streak matches the real bullet flight time (distance / speed)
      dur: Math.max(0.03, dist / Math.max(90, speed)),
      len,
    });
  }

  update(dt: number) {
    for (let i = this.pool.length - 1; i >= 0; i--) {
      const tr = this.pool[i];
      tr.t += dt;
      const p = tr.t / tr.dur;
      if (p >= 1.35) {
        tr.mesh.visible = false;
        this.free.push(tr.mesh);
        this.pool.splice(i, 1);
        continue;
      }
      const dir = new THREE.Vector3().subVectors(tr.to, tr.from).normalize();
      const headDist = p * (tr.from.distanceTo(tr.to) + tr.len);
      tr.mesh.position.copy(tr.from).addScaledVector(dir, Math.min(headDist - tr.len, tr.from.distanceTo(tr.to)));
      (tr.mesh.material as THREE.MeshBasicMaterial).opacity = Math.max(0, 0.95 * (1.35 - p));
    }
  }

  reset() {
    for (const tr of this.pool) {
      tr.mesh.visible = false;
      this.free.push(tr.mesh);
    }
    this.pool.length = 0;
  }
}

function radialSpriteTexture(color: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
  g.addColorStop(0, color);
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

interface FxSprite {
  sprite: THREE.Sprite;
  t: number;
  dur: number;
  grow: number;
  baseScale: number;
}

export class ImpactFX {
  private pool: FxSprite[] = [];
  private free: THREE.Sprite[] = [];
  private dustTex = radialSpriteTexture('rgba(190,165,120,0.85)');
  private bloodTex = radialSpriteTexture('rgba(150,20,15,0.9)');
  private sparkTex = radialSpriteTexture('rgba(255,230,170,1)');
  private fireTex = radialSpriteTexture('rgba(255,130,30,0.95)');

  constructor(scene: THREE.Scene, count = 40) {
    for (let i = 0; i < count; i++) {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ transparent: true, depthWrite: false }));
      s.visible = false;
      scene.add(s);
      this.free.push(s);
    }
  }

  private emit(
    pos: THREE.Vector3,
    tex: THREE.Texture,
    baseScale: number,
    dur: number,
    grow: number,
    opacity = 0.9
  ) {
    const s = this.free.pop();
    if (!s) return;
    const mat = s.material as THREE.SpriteMaterial;
    mat.map = tex;
    mat.opacity = opacity;
    mat.needsUpdate = true;
    s.position.copy(pos);
    s.scale.setScalar(baseScale);
    s.visible = true;
    this.pool.push({ sprite: s, t: 0, dur, grow, baseScale });
  }

  dust(pos: THREE.Vector3) {
    this.emit(pos, this.dustTex, 0.3, 0.5, 2.2, 0.75);
  }

  sparks(pos: THREE.Vector3) {
    this.emit(pos, this.sparkTex, 0.22, 0.14, 1.4, 1);
  }

  blood(pos: THREE.Vector3) {
    this.emit(pos, this.bloodTex, 0.26, 0.35, 1.8, 0.85);
  }

  /** Burning target — small flame puff. */
  fire(pos: THREE.Vector3) {
    this.emit(
      pos.clone().add(new THREE.Vector3((Math.random() - 0.5) * 0.5, 0.4 + Math.random() * 0.8, (Math.random() - 0.5) * 0.5)),
      this.fireTex,
      0.42,
      0.45,
      1.6,
      0.9
    );
  }

  /** Grenade detonation — fireball + dust ring. */
  blast(pos: THREE.Vector3) {
    this.emit(pos, this.fireTex, 1.6, 0.4, 2.4, 1);
    this.emit(pos.clone().setY(pos.y + 0.6), this.sparkTex, 0.9, 0.22, 2.6, 1);
    for (let i = 0; i < 3; i++) {
      this.emit(
        pos.clone().add(new THREE.Vector3((Math.random() - 0.5) * 1.6, Math.random() * 0.7, (Math.random() - 0.5) * 1.6)),
        this.dustTex,
        0.7,
        0.7,
        2.6,
        0.7
      );
    }
  }

  bossDust(pos: THREE.Vector3) {
    for (let i = 0; i < 5; i++) {
      this.emit(
        pos.clone().add(new THREE.Vector3((Math.random() - 0.5) * 2, Math.random() * 1.5, (Math.random() - 0.5) * 2)),
        this.dustTex,
        0.8,
        0.9,
        2.8,
        0.8
      );
    }
  }

  update(dt: number) {
    for (let i = this.pool.length - 1; i >= 0; i--) {
      const f = this.pool[i];
      f.t += dt;
      const p = f.t / f.dur;
      if (p >= 1) {
        f.sprite.visible = false;
        this.free.push(f.sprite);
        this.pool.splice(i, 1);
        continue;
      }
      const mat = f.sprite.material as THREE.SpriteMaterial;
      mat.opacity = 0.9 * (1 - p);
      f.sprite.scale.setScalar(f.baseScale * (1 + p * f.grow));
      f.sprite.position.y += dt * 0.4;
    }
  }

  reset() {
    for (const f of this.pool) {
      f.sprite.visible = false;
      this.free.push(f.sprite);
    }
    this.pool.length = 0;
  }
}

/** Pooled point-lights for world-space muzzle flashes. */
export class MuzzleLights {
  private lights: { light: THREE.PointLight; t: number }[] = [];

  constructor(scene: THREE.Scene, count = 6) {
    for (let i = 0; i < count; i++) {
      const l = new THREE.PointLight(0xffc873, 0, 14, 2);
      scene.add(l);
      this.lights.push({ light: l, t: 0 });
    }
  }

  flash(pos: THREE.Vector3, intensity = 26) {
    const slot = this.lights.find((l) => l.t <= 0) ?? this.lights[0];
    slot.light.position.copy(pos);
    slot.light.intensity = intensity;
    slot.t = 0.05;
  }

  update(dt: number) {
    for (const s of this.lights) {
      if (s.t > 0) {
        s.t -= dt;
        s.light.intensity *= Math.exp(-dt * 30);
        if (s.t <= 0) s.light.intensity = 0;
      }
    }
  }
}

// -------------------------------------------------------------- net entities

/** One enemy entry inside a host snapshot. */
export interface NetEnemySnap {
  i: number;
  k: EnemyKind;
  x: number;
  y: number;
  z: number;
  ry: number;
  st: 'wander' | 'combat' | 'dead';
  hp: number;
  tm?: 'r' | 'b'; // team marker (team deathmatch bots)
  boss?: number;
  bk?: string;
  bl?: number;
  hpM?: number;
}

/** One squad member inside the aggregated player-state broadcast. */
export interface NetPlayerState {
  id: string;
  n: string;
  x: number;
  y: number;
  z: number;
  ry: number;
  hp: number;
  alive: boolean;
  kills?: number;
  deaths?: number;
  host?: boolean;
  team?: 'red' | 'blue';
}

/** Client-side mirror of a host-simulated enemy (visuals + hitbox only). */
export class RemoteEnemy extends Enemy {
  private netPos = new THREE.Vector3();
  private netYaw = 0;
  private netState: 'wander' | 'combat' | 'dead' = 'wander';

  constructor(kind: EnemyKind, spawn: THREE.Vector3) {
    super(kind, spawn);
    this.netPos.copy(spawn);
  }

  applySnap(s: NetEnemySnap) {
    this.netId = s.i;
    this.netPos.set(s.x, s.y ?? 0, s.z);
    this.netYaw = s.ry;
    this.hp = s.hp;
    this.netState = s.st;
    if (s.tm && this.team === 'opfor') {
      this.setTeamVisual(s.tm === 'r' ? 'red' : 'blue');
    }
    if (s.st === 'dead' && !this.dead) this.die();
  }

  update(dt: number, ctx: CombatCtx) {
    if (this.dead) {
      this.updateDeath(dt);
      this.group.position.copy(this.pos);
      this.group.rotation.y = this.yaw;
      return;
    }
    const k = 1 - Math.exp(-dt * 11);
    this.pos.lerp(this.netPos, k);
    let dy = this.netYaw - this.yaw;
    while (dy > Math.PI) dy -= Math.PI * 2;
    while (dy < -Math.PI) dy += Math.PI * 2;
    this.yaw += dy * k;
    this.state = this.netState === 'combat' ? 'combat' : 'wander';
    this.group.position.copy(this.pos);
    this.group.rotation.y = this.yaw;
    this.animate(dt, ctx);
  }
}

/** Client-side mirror of a host-simulated boss. */
export class RemoteBoss extends Boss {
  private netPos = new THREE.Vector3();
  private netYaw = 0;
  private netCombat = false;

  constructor(kind: BossKind, level: number, spawn: THREE.Vector3) {
    super(kind, level, spawn);
    this.netPos.copy(spawn);
  }

  applySnap(s: NetEnemySnap) {
    this.netId = s.i;
    this.netPos.set(s.x, s.y ?? 0, s.z);
    this.netYaw = s.ry;
    this.hp = s.hp;
    this.netCombat = s.st === 'combat';
    if (s.st === 'dead' && !this.dead) {
      this.dead = true;
      this.deathT = 0;
    }
  }

  update(dt: number, _ctx: CombatCtx) {
    if (this.dead) {
      this.deathT += dt;
      const p = Math.min(1, this.deathT / 0.8);
      this.group.rotation.x = -(Math.PI / 2) * (1 - Math.pow(1 - p, 2));
      if (this.deathT > 3.4) {
        const fade = Math.min(1, (this.deathT - 3.4) / 1);
        for (const m of this.mats) {
          m.transparent = true;
          m.opacity = 1 - fade;
        }
        if (fade >= 1) this.removeMe = true;
      }
      return;
    }
    const k = 1 - Math.exp(-dt * 11);
    this.pos.lerp(this.netPos, k);
    let dy = this.netYaw - this.yaw;
    while (dy > Math.PI) dy -= Math.PI * 2;
    while (dy < -Math.PI) dy += Math.PI * 2;
    this.yaw += dy * k;
    this.group.position.copy(this.pos);
    this.group.rotation.y = this.yaw;
    const want = this.netCombat;
    this.armR.rotation.x = THREE.MathUtils.lerp(this.armR.rotation.x, want ? -1.3 : -0.2, dt * 5);
    this.armL.rotation.x = THREE.MathUtils.lerp(this.armL.rotation.x, want ? -1.05 : -0.15, dt * 5);
  }
}

/** A squad mate (or PvP opponent) rendered from network state + nameplate. */
export class RemotePlayer {
  readonly id: string;
  name: string;
  isHost: boolean;
  team: 'red' | 'blue' = 'red';
  /** True when this operator is on the OTHER team (nameplate turns hostile). */
  hostile = false;
  alive = true;
  hp = 100;
  kills = 0;
  deaths = 0;
  readonly group = new THREE.Group();
  private netPos = new THREE.Vector3();
  private netYaw = 0;
  private prevPos = new THREE.Vector3();
  private walkPhase = 0;
  private legL!: THREE.Group;
  private legR!: THREE.Group;
  private plate!: THREE.Sprite;
  private plateCanvas!: HTMLCanvasElement;
  private plateTex!: THREE.CanvasTexture;
  private lastHpDrawn = -1;

  constructor(id: string, name: string, isHost: boolean, spawn: THREE.Vector3) {
    this.id = id;
    this.name = name;
    this.isHost = isHost;
    this.netPos.copy(spawn);
    this.group.position.copy(spawn);
    this.buildModel();
    this.drawPlate();
  }

  private buildModel() {
    const g = this.group;
    const shirt = stdMat(0x4a5d3a);
    const pants = stdMat(0x59544a);
    const vest = stdMat(0x2f3a2c);
    const helmet = stdMat(0x3a4132);

    const mkLeg = (side: 1 | -1) => {
      const pivot = new THREE.Group();
      pivot.position.set(0.11 * side, 0.88, 0);
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.86, 0.19), pants);
      m.position.y = -0.43;
      m.castShadow = true;
      pivot.add(m);
      g.add(pivot);
      return pivot;
    };
    this.legL = mkLeg(-1);
    this.legR = mkLeg(1);

    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.6, 0.26), shirt);
    torso.position.y = 1.18;
    torso.castShadow = true;
    g.add(torso);
    const armor = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.42, 0.31), vest);
    armor.position.y = 1.22;
    armor.castShadow = true;
    g.add(armor);

    const mkArm = (side: 1 | -1) => {
      const pivot = new THREE.Group();
      pivot.position.set(0.27 * side, 1.42, 0);
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.58, 0.15), shirt);
      m.position.y = -0.28;
      pivot.add(m);
      g.add(pivot);
      return pivot;
    };
    const armL = mkArm(-1);
    const armR = mkArm(1);
    armL.rotation.x = -0.5;
    armR.rotation.x = -1.2;

    const head = new THREE.Mesh(new THREE.SphereGeometry(0.165, 12, 10), skinMat);
    head.position.y = 1.66;
    head.castShadow = true;
    g.add(head);
    const helm = new THREE.Mesh(
      new THREE.SphereGeometry(0.19, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.62),
      helmet
    );
    helm.position.y = 1.68;
    helm.castShadow = true;
    g.add(helm);
    // headset band (friendly identification)
    const band = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.05, 0.05), stdMat(0x1d1f22, 0.5));
    band.position.y = 1.71;
    g.add(band);

    const gunBody = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.09, 0.52), gunBlack);
    gunBody.position.set(0.22, 1.32, -0.28);
    g.add(gunBody);
  }

  private drawPlate() {
    if (!this.plateCanvas) {
      this.plateCanvas = document.createElement('canvas');
      this.plateCanvas.width = 256;
      this.plateCanvas.height = 64;
      this.plateTex = new THREE.CanvasTexture(this.plateCanvas);
      this.plateTex.colorSpace = THREE.SRGBColorSpace;
      this.plate = new THREE.Sprite(
        new THREE.SpriteMaterial({ map: this.plateTex, transparent: true, depthWrite: false })
      );
      this.plate.scale.set(1.9, 0.48, 1);
      this.plate.position.y = 2.25;
      this.group.add(this.plate);
    }
    const ctx = this.plateCanvas.getContext('2d')!;
    ctx.clearRect(0, 0, 256, 64);
    ctx.font = 'bold 26px monospace';
    ctx.textAlign = 'center';
    // team identity + hostility: enemies read red, teammates wear their color
    const nameColor = this.hostile ? '#ff5a4a' : this.team === 'blue' ? '#6cb8ff' : '#ff9d8a';
    const label = `${this.hostile ? '▾ ' : ''}${this.name}${this.isHost ? ' ★' : ''}`;
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.fillText(label, 129, 29);
    ctx.fillStyle = nameColor;
    ctx.fillText(label, 128, 28);
    // hp bar
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    ctx.fillRect(64, 40, 128, 9);
    if (this.hostile) {
      ctx.fillStyle = '#ff5a4a';
    } else {
      ctx.fillStyle = this.hp > 40 ? '#7df29b' : '#ff5a4a';
    }
    ctx.fillRect(66, 42, Math.max(0, Math.min(1, this.hp / 100)) * 124, 5);
    this.plateTex.needsUpdate = true;
    this.lastHpDrawn = this.hp;
  }

  /** Set this operator's team and flag hostility against my own team. */
  setTeam(team: 'red' | 'blue', myTeam: 'red' | 'blue') {
    const hostile = team !== myTeam;
    const redraw = hostile !== this.hostile || team !== this.team;
    this.team = team;
    this.hostile = hostile;
    if (redraw) this.drawPlate();
  }

  applyState(s: NetPlayerState) {
    this.name = s.n || this.name;
    this.isHost = !!s.host;
    this.netPos.set(s.x, s.y, s.z);
    this.netYaw = s.ry;
    this.hp = s.hp;
    this.alive = s.alive;
    this.kills = s.kills ?? this.kills;
    this.deaths = s.deaths ?? this.deaths;
    if (s.team === 'red' || s.team === 'blue') this.team = s.team;
    this.group.visible = s.alive;
    if (this.hp !== this.lastHpDrawn) this.drawPlate();
  }

  update(dt: number) {
    this.prevPos.copy(this.group.position);
    const k = 1 - Math.exp(-dt * 12);
    this.group.position.lerp(this.netPos, k);
    let dy = this.netYaw - this.group.rotation.y;
    while (dy > Math.PI) dy -= Math.PI * 2;
    while (dy < -Math.PI) dy += Math.PI * 2;
    this.group.rotation.y += dy * k;

    const spd = this.group.position.distanceTo(this.prevPos) / Math.max(dt, 1e-4);
    this.walkPhase += dt * 7 * Math.min(1.2, spd * 0.35);
    const s = Math.sin(this.walkPhase);
    const amp = Math.min(0.5, spd * 0.07);
    this.legL.rotation.x = s * amp;
    this.legR.rotation.x = -s * amp;
  }

  dispose() {
    this.group.traverse((o) => {
      if (o instanceof THREE.Mesh) o.geometry.dispose();
    });
    this.plateTex?.dispose();
  }
}
