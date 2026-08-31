/**
 * OPERATION SANDSTORM — main game engine.
 * FPS survival: open desert combat zone, permanent daylight,
 * wave-style enemies with occasional respawns, escalating bosses,
 * random ammo/health drops, death => restart with new enemy variants.
 *
 * Input: WASD move / Space jump / Shift sprint / C crouch / R reload
 *        LEFT mouse = fire, RIGHT mouse = aim (standard mapping)
 */
import * as THREE from 'three';
import { World } from './world';
import { Weapon, getSpecById, type WeaponSpec } from './weapon';
import {
  Boss,
  CombatCtx,
  Enemy,
  EnemyKind,
  ImpactFX,
  MuzzleLights,
  Pickup,
  RemoteBoss,
  RemoteEnemy,
  RemotePlayer,
  TracerPool,
  botNetId,
  isBotId,
  makeBotId,
  type BossKind,
  type CombatTarget,
  type NetEnemySnap,
  type NetShot,
  type NetPlayerState,
  type PickupKind,
  type Team,
} from './entities';
import { NetClient, type LobbyPlayer, type NetDieMsg, type NetHitReport, type NetPkDmgMsg, type NetScoreMsg, type NetShotMsg, type ScoreRow } from './net';
import { SoundEngine } from './audio';

export type GamePhase = 'menu' | 'playing' | 'paused' | 'dead' | 'ended';

export type { ScoreRow } from './net';

export interface MatchResult {
  winner: 'red' | 'blue' | 'draw';
  red: number;
  blue: number;
  board: ScoreRow[];
}

export interface RadarDot {
  dx: number; // east offset meters
  dz: number; // south offset meters (z+)
  kind: EnemyKind | 'boss' | 'ammo' | 'health' | 'ally';
}

export interface SquadMember {
  name: string;
  hp: number;
  kills: number;
  host: boolean;
  team: 'red' | 'blue' | '';
}

export type TeamSide = 'red' | 'blue';

export type QualityPreset = 'low' | 'medium' | 'high' | 'ultra';

export type PadPos = { x: number; y: number }; // percent of screen (0-100)

/** User-adjustable settings (settings menu, persisted in localStorage). */
export interface GameSettings {
  sensitivity: number; // 0.2 .. 3 (mouse)
  touchSens: number; // 0.3 .. 2.5 (touch drag look)
  invertY: boolean;
  fov: number; // 60 .. 110
  volume: number; // 0 .. 1
  amb: number; // 0 .. 1 — ambience bed volume (eerie menu drone / battlefield)
  quality: QualityPreset;
  shadows: boolean;
  renderDistance: number; // meters (fog curtain + camera far)
  showFps: boolean;
  hudScale: number; // 0.7 .. 1.4 — HUD / display size (UI layer)
  btnScale: number; // 0.7 .. 1.6 — touch button size (UI layer)
  btnOpacity: number; // 0.3 .. 1 — touch button opacity (UI layer)
  layout: Record<string, PadPos>; // touch pad layout, percent anchors (UI layer)
}

export const DEFAULT_SETTINGS: GameSettings = {
  sensitivity: 1,
  touchSens: 1,
  invertY: false,
  fov: 74,
  volume: 0.55,
  amb: 0.85,
  quality: 'high',
  shadows: true,
  renderDistance: 235,
  showFps: false,
  hudScale: 1,
  btnScale: 1,
  btnOpacity: 0.9,
  layout: {},
};

const QUALITY_PRESETS: Record<QualityPreset, { pixelRatio: number; shadowSize: number }> = {
  low: { pixelRatio: 0.65, shadowSize: 512 },
  medium: { pixelRatio: 0.9, shadowSize: 1024 },
  high: { pixelRatio: Math.min(1.5, 1.35), shadowSize: 2048 },
  ultra: { pixelRatio: 2, shadowSize: 2048 },
};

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
  // multiplayer
  mpMode: boolean;
  squadCode: string;
  squad: SquadMember[];
  respawnIn: number; // seconds until redeploy (-1 = off)
  locked: boolean; // pointer lock captured
  killedBy: string;
  fps: number;
  // team deathmatch
  teamMode: boolean;
  myTeam: TeamSide;
  teamRed: number;
  teamBlue: number;
  matchTime: number; // seconds left (-1 = no limit)
  scoreboardOpen: boolean;
  board: ScoreRow[];
  // loadout / weapons
  weaponName: string;
  weaponMode: string;
  weaponCaliber: string;
  weaponSlot: number;
  slots: { key: string; name: string; active: boolean }[];
  adsT: number;
  scoped: boolean;
  melee: boolean;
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
  onKillConfirm(info: { name: string; points: number; head: boolean; boss: boolean }): void;
  onKillFeed(text: string, head: boolean): void;
  onDamageFrom(angleDeg: number): void;
  onCenterMsg(text: string, sub: string): void;
  onPhase(p: GamePhase): void;
  onDeathStats(s: DeathStats): void;
  onFirePing(angleDeg: number, big: boolean): void;
  onMatchEnd(r: MatchResult): void;
}

const EYE_STAND = 1.66;
const EYE_CROUCH = 1.12;
const GRAVITY = 21;
const JUMP_V = 7.4;
const WALK_SPEED = 5.2;
const SPRINT_SPEED = 8.3;
const CROUCH_SPEED = 2.4;
const PLAYER_RADIUS = 0.42;
const DEFAULT_FOV = 74;

/** Callsigns for AI team bots (stable across their respawns). */
const BOT_NAMES: Record<TeamSide, string[]> = {
  red: ['VIPER', 'HAVOC', 'DAGGER', 'FALCON', 'SABER', 'JACKAL', 'MAMBA', 'ONYX', 'TITAN', 'RICO'],
  blue: ['GHOST', 'REAPER', 'WOLF', 'COBRA', 'BLITZ', 'NOMAD', 'FROST', 'ECHO', 'PYRO', 'RAVEN'],
};

interface SpawnQueueItem {
  t: number;
  kind: EnemyKind;
  /** Team deathmatch bot respawn side. */
  team?: TeamSide;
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
  private regenAcc = 0;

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

  // multiplayer (host-authoritative team deathmatch / co-op)
  private net: NetClient | null = null;
  private netMode: 'off' | 'host' | 'client' = 'off';
  private meId = 'self';
  private squadCode = '';
  private netIdSeq = 1;
  private pickupSeq = 1;
  private pendingShots: NetShot[] = [];
  private netAccum = 0;
  private stateAccum = 0;
  private remotePlayers = new Map<string, RemotePlayer>();
  private remoteEnemyMap = new Map<number, RemoteEnemy>();
  private respawnT = -1;
  // team deathmatch state
  private myTeam: TeamSide = 'red';
  private teamSize = 2;
  private teamScores = { red: 0, blue: 0 };
  private killedById = '';
  /** Match clock: limit in seconds (0 = none) + seconds left. */
  private timeLimit = 0;
  private timeLeft = 0;
  private matchOver = false;
  private scoreAccum = 0;
  /** TAB scoreboard. */
  private scoreboardOpen = false;
  private lastBoard: ScoreRow[] = [];
  /** Team-bot scoreboard stats, keyed by stable statKey (survives respawns). */
  private botStats = new Map<string, { name: string; team: TeamSide; kills: number; deaths: number }>();
  private botSeq: Record<TeamSide, number> = { red: 0, blue: 0 };
  /** Delayed actions (bullet flight time), processed by the game loop. */
  private scheduled: { t: number; fn: () => void }[] = [];

  // input
  private keys = new Set<string>();
  private fireHeld = false;
  private adsHeld = false;
  private reloadQueued = false;
  private lookDX = 0;
  private lookDY = 0;
  sensitivity = 1;
  private touchSens = 1;
  private invertY = false;
  private baseFov = DEFAULT_FOV;

  // multiplayer options
  private botsEnabled = true; // AI hostiles in MP (false => PvP)
  private fpsSmooth = 60;

  // loadout + weapon effects
  private primaryId = 'm4a1';
  private burns = new Map<Enemy, { left: number; dps: number; tick: number }>();
  private killsSinceDrop = 0;

  // loop
  private raf = 0;
  private clock = new THREE.Clock();
  private hudAccum = 0;
  private disposed = false;

  // immersive mode: fullscreen + keyboard lock (Ctrl+W can't close the tab mid-fight)
  private immersive = false;

  // touch / mobile control surface
  private touchMode = false;
  private touchMoveX = 0;
  private touchMoveZ = 0;
  private jumpQueued = false;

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
    this.camera = new THREE.PerspectiveCamera(this.baseFov, this.aspect(), 0.08, 400);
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
        onMelee: () => this.onMeleeSwing(),
      },
      this.aspect()
    );
    this.weapon.equipLoadout(this.primaryId);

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
    if (e.code === 'Tab') {
      e.preventDefault();
      this.scoreboardOpen = true; // hold TAB for the team scoreboard
    }
    if (e.code === 'Escape') {
      if (this.phase === 'playing') {
        // ESC = "minimize": leave immersive fullscreen, pause the fight.
        // While keyboard-locked ESC never reaches the browser, so this is
        // the ONLY way out of a live match (accidental Ctrl+W is captured).
        this.setPhase('paused');
        this.dropImmersive();
        return;
      }
      // death / pause / result screens: ESC just drops fullscreen if armed
      if (this.immersive) this.dropImmersive();
    }
    this.keys.add(e.code);
    if (e.code === 'KeyR') this.reloadQueued = true;
    if (e.code === 'Digit1' && this.phase === 'playing') this.weapon.switchTo(0);
    if (e.code === 'Digit2' && this.phase === 'playing') this.weapon.switchTo(1);
    if (e.code === 'Digit3' && this.phase === 'playing') this.weapon.switchTo(2);
    if (e.code === 'KeyM' && this.phase !== 'menu') {
      this.sfx.setMuted(!this.sfx.isMuted);
      this.events.onCenterMsg(this.sfx.isMuted ? 'AUDIO MUTED' : 'AUDIO ON', '');
    }
    if (e.code === 'Space' && this.phase === 'playing') e.preventDefault();
  };

  private onKeyUp = (e: KeyboardEvent) => {
    if (e.code === 'Tab') this.scoreboardOpen = false;
    this.keys.delete(e.code);
  };

  private onMouseDown = (e: MouseEvent) => {
    // touch devices never pointer-lock — firing/aiming is driven by HUD buttons
    if (this.touchMode) return;
    // click-to-recapture the mouse (e.g. right after an MP deploy)
    if (this.phase === 'playing' && !this.isLocked()) {
      this.requestLock();
      return;
    }
    if (this.phase !== 'playing' || !this.isLocked()) return;
    if (e.button === 0) this.fireHeld = true; // LEFT = fire
    if (e.button === 2) this.adsHeld = true; // RIGHT = aim
  };

  private onMouseUp = (e: MouseEvent) => {
    if (e.button === 0) this.fireHeld = false;
    if (e.button === 2) this.adsHeld = false;
  };

  private onMouseMove = (e: MouseEvent) => {
    if (!this.isLocked() || this.phase !== 'playing') return;
    const adsMul = THREE.MathUtils.lerp(1, 0.55, this.weapon.adsT);
    const s = 0.0021 * this.sensitivity * adsMul;
    this.yaw -= e.movementX * s;
    this.pitch -= e.movementY * s * (this.invertY ? -1 : 1);
    this.pitch = THREE.MathUtils.clamp(this.pitch, -1.45, 1.45);
    this.lookDX += e.movementX * s;
    this.lookDY += e.movementY * s;
  };

  private onWheel = (e: WheelEvent) => {
    if (this.phase !== 'playing') return;
    this.weapon.cycleSlot(e.deltaY > 0 ? 1 : -1);
  };

  private onContext = (e: Event) => e.preventDefault();

  private onPointerLockChange = () => {
    // the MP host must keep simulating the world for every squad member,
    // so only solo players / clients hard-pause on pointer-lock loss
    if (!this.isLocked() && this.phase === 'playing' && this.netMode !== 'host') {
      this.setPhase('paused');
    }
  };

  private onWindowBlur = () => {
    if (this.phase === 'playing' && this.netMode !== 'host') this.setPhase('paused');
  };

  private onResizeEvt = () => this.onResize();

  private bindInput() {
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('mousedown', this.onMouseDown);
    window.addEventListener('mouseup', this.onMouseUp);
    window.addEventListener('mousemove', this.onMouseMove);
    window.addEventListener('wheel', this.onWheel, { passive: true });
    window.addEventListener('contextmenu', this.onContext);
    document.addEventListener('pointerlockchange', this.onPointerLockChange);
    document.addEventListener('fullscreenchange', this.onFullscreenChange);
    window.addEventListener('blur', this.onWindowBlur);
    window.addEventListener('resize', this.onResizeEvt);
  }

  private onFullscreenChange = () => {
    // user force-exited fullscreen (held ESC / F11) — treat like ESC: pause
    if (!document.fullscreenElement && this.immersive) {
      this.immersive = false;
      this.unlockKeyboard();
      if (this.phase === 'playing') this.setPhase('paused');
    }
  };

  // --------------------------------------------------- immersive fullscreen

  private keyboardApi(): { lock?: (keys?: string[]) => Promise<void>; unlock?: () => void } | null {
    const kb = (navigator as Navigator & { keyboard?: { lock?: (keys?: string[]) => Promise<void>; unlock?: () => void } }).keyboard;
    return kb ?? null;
  }

  private unlockKeyboard() {
    try {
      this.keyboardApi()?.unlock?.();
    } catch {
      /* not locked / unsupported */
    }
  }

  /**
   * Go fullscreen + lock the keyboard. While active the browser reserves NO
   * shortcuts — Ctrl+W / Ctrl+T etc. are delivered to the game as plain
   * keydown/keyup (W runs, Ctrl still works) and can no longer close or
   * navigate the tab. Only ESC (handled above) or holding ESC force-exits.
   * Needs a user gesture (deploy / resume / click-to-engage); silently no-ops
   * when already immersive or when the browser refuses.
   */
  private async enterImmersive(): Promise<void> {
    if (this.immersive && document.fullscreenElement) return;
    try {
      // fullscreen the WHOLE PAGE (documentElement) — never the canvas
      // container alone, otherwise every HUD overlay outside it vanishes
      const target = document.documentElement;
      if (!document.fullscreenElement && target.requestFullscreen) {
        await target.requestFullscreen();
      }
    } catch {
      /* denied — windowed play is still fine */
    }
    try {
      await this.keyboardApi()?.lock?.(); // Chromium only; others stay windowed-safe
    } catch {
      /* keyboard lock unsupported (Firefox / Safari) */
    }
    this.immersive = true;
  }

  /** Leave fullscreen + release the keyboard back to the browser (ESC / menu). */
  private dropImmersive() {
    this.immersive = false;
    this.unlockKeyboard();
    if (this.isLocked() && document.pointerLockElement) document.exitPointerLock();
    try {
      if (document.fullscreenElement) void document.exitFullscreen();
    } catch {
      /* already leaving */
    }
  }

  private isLocked(): boolean {
    return document.pointerLockElement === this.renderer.domElement;
  }

  // ------------------------------------------------------------ public API

  /** First user gesture on a menu screen — boot audio + the eerie menu bed. */
  primeMenuAudio() {
    this.sfx.init();
    this.sfx.setAmbience(this.phase === 'menu' ? 'menu' : 'game');
  }

  /** Sound engine access (UI sfx, ambience priming, debug handle). */
  get sound(): SoundEngine {
    return this.sfx;
  }

  startGame() {
    this.sfx.init();
    this.sfx.setAmbience('game');
    this.sfx.deploy();
    this.resetRun();
    this.requestLock();
    this.setPhase('playing');
  }

  /** Join a team operation. Called when the room host starts the match. */
  startMultiplayer(
    net: NetClient,
    role: 'host' | 'client',
    opts: { bots: boolean; teamSize: number; team: TeamSide; timeLimit: number; roster: LobbyPlayer[] }
  ) {
    this.net = net;
    this.netMode = role;
    this.meId = net.id;
    this.squadCode = net.code;
    this.botsEnabled = opts.bots;
    this.teamSize = THREE.MathUtils.clamp(Math.round(opts.teamSize), 1, 10);
    this.myTeam = opts.team;
    this.timeLimit = Math.min(3600, Math.max(0, Math.round(opts.timeLimit)));
    this.timeLeft = this.timeLimit;
    this.matchOver = false;
    this.lastBoard = [];
    this.botStats.clear();
    this.botSeq = { red: 0, blue: 0 };
    net.bindEngine({
      onPlayersState: (l) => this.onNetPlayersState(l),
      onSnap: (l) => this.onNetSnap(l),
      onShots: (l) => this.onNetShots(l),
      onDie: (m) => this.onNetDie(m),
      onPkSpawn: (m) => this.onNetPkSpawn(m),
      onPkGone: (pid) => this.onNetPkGone(pid),
      onHitReport: (m) => this.onNetHitReport(m),
      onTakeReq: (m) => this.onNetTakeReq(m),
      onFeed: (text, head) => this.events.onKillFeed(text, head),
      onPlayerShot: (m) => this.onNetPlayerShot(m),
      onHostLeft: () => this.onNetHostLeft(),
      onPkDmg: (m) => this.onNetPkDmg(m),
      onPkill: (m) => this.onNetPkill(m),
      onScore: (m) => this.onNetScore(m),
      onEnded: () => this.onNetEnded(),
      onRestart: () => {
        if (this.phase !== 'menu') this.restart();
      },
    });
    this.sfx.init();
    this.sfx.setAmbience('game');
    this.sfx.deploy();
    // pre-place squad operators at their team bases BEFORE resetRun so the
    // bot fill counts every human (real positions stream in afterwards)
    for (const r of opts.roster) {
      if (r.id === this.meId || this.remotePlayers.has(r.id)) continue;
      const rp = new RemotePlayer(r.id, r.name, r.host, this.teamSpawnPos(r.team));
      rp.setTeam(r.team, this.myTeam);
      this.remotePlayers.set(r.id, rp);
      this.world.scene.add(rp.group);
    }
    this.resetRun();
    this.requestLock();
    this.setPhase('playing');
    this.events.onCenterMsg(
      `${this.myTeam === 'red' ? 'RED' : 'BLUE'} TEAM DEPLOYED`,
      `Squad ${net.code} — ${this.teamSize}v${this.teamSize} · eliminate the ${this.myTeam === 'red' ? 'BLUE' : 'RED'} team`
    );
  }

  /** Leave the squad and fall back to the main menu. */
  leaveToMenu() {
    this.dropImmersive();
    if (this.net) {
      this.net.disconnect();
      this.net = null;
    }
    this.netMode = 'off';
    this.meId = 'self';
    this.squadCode = '';
    this.respawnT = -1;
    this.pendingShots.length = 0;
    this.scheduled.length = 0;
    this.teamScores = { red: 0, blue: 0 };
    this.myTeam = 'red';
    this.teamSize = 2;
    this.timeLimit = 0;
    this.timeLeft = 0;
    this.matchOver = false;
    this.lastBoard = [];
    this.botStats.clear();
    this.botSeq = { red: 0, blue: 0 };
    for (const rp of this.remotePlayers.values()) {
      this.world.scene.remove(rp.group);
      rp.dispose();
    }
    this.remotePlayers.clear();
    this.clearEntities();
    this.hp = 100;
    this.pos.set(0, 0, 96);
    this.vel.set(0, 0, 0);
    if (document.pointerLockElement) document.exitPointerLock();
    this.sfx.setAmbience('menu');
    this.setPhase('menu');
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
    // every deploy / resume / re-engage funnels through here, so this is the
    // single point where immersive fullscreen + keyboard lock gets armed
    void this.enterImmersive();
    if (this.touchMode) return; // touch devices: no pointer lock, HUD buttons drive input
    if (!this.isLocked()) {
      const el = this.renderer.domElement;
      const p = el.requestPointerLock() as unknown as Promise<void> | undefined;
      if (p && typeof p.catch === 'function') p.catch(() => undefined);
    }
  }

  // --------------------------------------------------------- touch controls

  /** Coarse-pointer devices: skip pointer lock, look via addLook, HUD buttons. */
  enableTouchMode() {
    this.touchMode = true;
  }

  get isTouchMode() {
    return this.touchMode;
  }

  /** Analog joystick (-1..1). z = forward(+)/back, x = right(+)/left. */
  setMoveAxis(x: number, z: number) {
    this.touchMoveX = THREE.MathUtils.clamp(x, -1, 1);
    this.touchMoveZ = THREE.MathUtils.clamp(z, -1, 1);
  }

  setFireHeld(v: boolean) {
    this.fireHeld = v;
  }

  setAdsHeld(v: boolean) {
    this.adsHeld = v;
  }

  /** Camera look from a touch drag (pixel deltas). Uses the touch-sens setting. */
  addLook(dxPx: number, dyPx: number) {
    if (this.phase !== 'playing') return;
    const adsMul = THREE.MathUtils.lerp(1, 0.55, this.weapon.adsT);
    const s = 0.0021 * this.touchSens * adsMul * 1.45; // touch needs a touch more
    this.yaw -= dxPx * s;
    this.pitch -= dyPx * s * (this.invertY ? -1 : 1);
    this.pitch = THREE.MathUtils.clamp(this.pitch, -1.45, 1.45);
  }

  setSprint(v: boolean) {
    if (v) this.keys.add('ShiftLeft');
    else this.keys.delete('ShiftLeft');
  }

  setCrouch(v: boolean) {
    if (v) this.keys.add('KeyC');
    else this.keys.delete('KeyC');
  }

  /** Buffered jump — consumed on the next grounded frame (jump buffering). */
  queueJump() {
    this.jumpQueued = true;
  }

  queueReload() {
    this.reloadQueued = true;
  }

  selectSlot(i: number) {
    if (this.phase === 'playing') this.weapon.switchTo(i);
  }

  /** Hold-to-show team scoreboard (TAB equivalent). */
  setScoreboard(v: boolean) {
    this.scoreboardOpen = v;
  }

  /** Mobile pause button (no ESC on touch). */
  pauseGame() {
    if (this.phase !== 'playing') return;
    this.setPhase('paused');
    this.dropImmersive();
  }

  /** Live-apply the settings menu (called on every change). */
  applySettings(s: GameSettings) {
    this.sensitivity = Math.max(0.1, s.sensitivity);
    this.touchSens = THREE.MathUtils.clamp(s.touchSens || 1, 0.1, 4);
    this.invertY = s.invertY;
    this.baseFov = THREE.MathUtils.clamp(Math.round(s.fov), 55, 120);
    this.sfx.setVolume(s.volume);
    this.sfx.setAmbVolume(Math.max(0, Math.min(1, s.amb ?? 0.85)));

    const preset = QUALITY_PRESETS[s.quality] ?? QUALITY_PRESETS.high;
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const px = s.quality === 'ultra' ? Math.min(2, dpr) : s.quality === 'high' ? Math.min(1.5, dpr) : preset.pixelRatio;
    this.renderer.setPixelRatio(px);
    this.onResize();
    this.world.applyGraphics({
      shadows: s.shadows,
      shadowSize: preset.shadowSize,
      fogFar: s.renderDistance,
    });
    this.camera.far = s.renderDistance + 90;
    this.camera.updateProjectionMatrix();
  }

  get botsActive(): boolean {
    // solo always fights AI; multiplayer honors the room option
    return this.netMode === 'off' ? true : this.botsEnabled;
  }

  /** True in any multiplayer match — opposing operators are valid targets. */
  get pvpActive(): boolean {
    return this.netMode !== 'off';
  }

  get teamMode(): boolean {
    return this.netMode !== 'off';
  }

  /** Schedule a delayed action (bullet flight time). Cleared on restarts. */
  private schedule(delay: number, fn: () => void) {
    if (this.scheduled.length < 320) {
      this.scheduled.push({ t: Math.max(0, delay), fn });
    }
  }

  private tickScheduled(dt: number) {
    for (let i = this.scheduled.length - 1; i >= 0; i--) {
      const s = this.scheduled[i];
      s.t -= dt;
      if (s.t <= 0) {
        this.scheduled.splice(i, 1);
        s.fn();
      }
    }
  }

  /** Base spawn point of a team: RED holds the south yard, BLUE the north. */
  private teamBase(team: TeamSide): THREE.Vector3 {
    return team === 'red' ? new THREE.Vector3(0, 0, 96) : new THREE.Vector3(0, 0, -96);
  }

  private teamSpawnPos(team: TeamSide): THREE.Vector3 {
    const base = this.teamBase(team);
    const p = base.clone().add(new THREE.Vector3((Math.random() - 0.5) * 14, 0, (Math.random() - 0.5) * 10));
    this.world.resolveCircle(p, 0.6, 1.8);
    return p;
  }

  /** Resolve which side a combatant id fights for (scoring). */
  private teamOfId(id: string): TeamSide | null {
    if (id === this.meId) return this.myTeam;
    if (isBotId(id)) {
      const e = this.enemies.find((x) => x.netId === botNetId(id));
      return e && (e.team === 'red' || e.team === 'blue') ? e.team : null;
    }
    return this.remotePlayers.get(id)?.team ?? null;
  }

  private bumpTeamScore(side: TeamSide) {
    if (this.matchOver) return; // the clock ran out — the result is final
    this.teamScores[side]++;
    if (this.netMode === 'host') {
      this.net?.sendScore({
        red: this.teamScores.red,
        blue: this.teamScores.blue,
        t: this.timeLimit > 0 ? Math.ceil(this.timeLeft) : undefined,
        board: this.buildBoard(),
      });
    }
  }

  /** Select the primary weapon for the next deploy (loadout screen / death screen). */
  setPrimary(id: string) {
    const spec = getSpecById(id);
    if (spec.melee) return;
    const changed = this.primaryId !== spec.id;
    this.primaryId = spec.id;
    this.weapon.equipPrimary(spec.id);
    if (changed && this.phase === 'playing') {
      this.events.onCenterMsg(`${spec.name} EQUIPPED`, spec.effectDesc);
    }
  }

  get primaryWeaponId(): string {
    return this.primaryId;
  }

  toggleMute(): boolean {
    this.sfx.setMuted(!this.sfx.isMuted);
    return this.sfx.isMuted;
  }

  /** QA: force the match clock (seconds) — used to verify the time limit. */
  debugSetTime(seconds: number) {
    if (this.netMode !== 'off') this.timeLeft = Math.max(0, seconds);
  }

  /** QA: host-only — end the match right now (win/defeat by score). */
  debugForceEnd() {
    if (this.netMode === 'host') this.finishMatch();
  }

  /** Debug/verification probe. */
  debug() {
    const out: Record<string, unknown> = {
      pos: [Number(this.pos.x.toFixed(2)), Number(this.pos.y.toFixed(2)), Number(this.pos.z.toFixed(2))],
      yawDeg: Math.round((((-this.yaw * 180) / Math.PI) % 360 + 360) % 360),
      hp: Math.round(this.hp),
      phase: this.phase,
      netMode: this.netMode,
      squad: this.squadCode,
      enemies: this.enemies.filter((e) => e.isAlive).length,
      boss: this.boss?.kind ?? null,
      score: this.score,
      kills: this.kills,
      ammo: this.weapon.ammo,
      reserve: this.weapon.reserve,
    };
    const nearest = this.enemies
      .filter((e) => e.isAlive)
      .sort((a, b) => a.position.distanceToSquared(this.pos) - b.position.distanceToSquared(this.pos))[0];
    out.nearestEnemy = nearest
      ? {
          dist: Number(nearest.position.distanceTo(this.pos).toFixed(1)),
          pos: [Number(nearest.position.x.toFixed(1)), Number(nearest.position.z.toFixed(1))],
          ...nearest.probe(),
        }
      : null;
    return out;
  }

  /** QA helper: spawn a pinned, alerted grunt directly ahead for combat verification. */
  debugSpawnAhead(): number[] {
    this.camera.getWorldQuaternion(this.tmpQ);
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.tmpQ);
    const flat = new THREE.Vector3(fwd.x, 0, fwd.z).normalize();
    const p = this.pos.clone().addScaledVector(flat, 9);
    const e = new Enemy('grunt', p); // exact placement, no spawn jitter
    e.netId = this.netIdSeq++;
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

  /** Remove all world entities (enemies, boss, pickups, queues, fx). */
  private clearEntities() {
    for (const e of this.enemies) {
      this.world.scene.remove(e.group);
      e.dispose();
    }
    this.enemies.length = 0;
    this.remoteEnemyMap.clear();
    this.burns.clear();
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
    this.scheduled.length = 0; // bullets in flight die with the round
    this.tracers.reset();
    this.impacts.reset();
  }

  private resetRun() {
    this.clearEntities();

    // player — team matches spawn at the team base (RED south / BLUE north)
    const spawn = this.netMode !== 'off' ? this.teamSpawnPos(this.myTeam) : this.pos.clone().set(0, 0, 96);
    this.pos.copy(spawn);
    this.yaw = this.netMode !== 'off' && this.myTeam === 'blue' ? Math.PI : 0;
    this.vel.set(0, 0, 0);
    this.pitch = 0;
    this.hp = 100;
    this.crouching = false;
    this.sprinting = false;
    this.deathT = 0;
    this.fireHeld = false;
    this.adsHeld = false;
    this.lastDamageT = -99;
    this.regenAcc = 0;

    // run state
    this.timeAlive = 0;
    this.score = 0;
    this.kills = 0;
    this.bossKills = 0;
    this.bossTimer = 70;
    this.bossBanner = false;
    this.pityDrop = false;
    this.pendingShots.length = 0;
    this.respawnT = -1;
    if (this.netMode === 'off') {
      this.teamScores = { red: 0, blue: 0 };
    } else {
      // fresh team match: reset the scoreboard, the clock and the bot K/D table
      this.teamScores = { red: 0, blue: 0 };
      this.timeLeft = this.timeLimit;
      this.matchOver = false;
      this.lastBoard = [];
      this.botStats.clear();
      this.botSeq = { red: 0, blue: 0 };
      this.scoreAccum = 0;
    }

    this.weapon.equipLoadout(this.primaryId);
    if (this.netMode === 'off') {
      // solo survival: classic AI waves
      if (this.botsActive) this.spawnInitialEnemies();
    } else if (this.netMode === 'host' && this.botsEnabled) {
      // team deathmatch: host fills both sides with bots (uneven humans OK)
      this.spawnTeamBots();
    }
    if (this.netMode === 'off') {
      this.events.onCenterMsg('OPERATION SANDSTORM', 'Eliminate all hostiles. Boss inbound soon.');
    }
  }

  /** Fill each side up to the match size with team bots (host only). */
  private spawnTeamBots() {
    const counts: Record<TeamSide, number> = { red: 0, blue: 0 };
    if (this.net) counts[this.myTeam]++;
    for (const rp of this.remotePlayers.values()) counts[rp.team]++;
    for (const side of ['red', 'blue'] as TeamSide[]) {
      const fill = Math.max(0, this.teamSize - counts[side]);
      for (let i = 0; i < fill; i++) this.spawnTeamBot(side);
    }
  }

  private spawnTeamBot(side: TeamSide): Enemy {
    const r = Math.random();
    const kind: EnemyKind = r < 0.2 ? 'heavy' : r < 0.45 ? 'sniper' : 'grunt';
    const e = new Enemy(kind, this.teamSpawnPos(side));
    e.netId = this.netIdSeq++;
    e.setTeamVisual(side);
    // stable scoreboard identity across respawns
    const seq = ++this.botSeq[side];
    const statKey = `${side[0]}b${seq}`;
    e.statKey = statKey;
    if (!this.botStats.has(statKey)) {
      this.botStats.set(statKey, {
        name: BOT_NAMES[side][(seq - 1) % BOT_NAMES[side].length],
        team: side,
        kills: 0,
        deaths: 0,
      });
    }
    this.enemies.push(e);
    this.world.scene.add(e.group);
    return e;
  }

  /** A human just took a bot's slot — quietly retire one bot of that side. */
  private freeBotSlot(side: TeamSide) {
    const idx = this.enemies.findIndex((e) => e.team === side && e.isAlive && !!e.statKey);
    if (idx < 0) return;
    const e = this.enemies[idx];
    this.world.scene.remove(e.group);
    e.dispose();
    this.enemies.splice(idx, 1);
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
    e.netId = this.netIdSeq++;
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
    this.boss.netId = this.netIdSeq++;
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
    const spec = this.weapon.activeSpec;
    this.muzzleWorldPos(adsT, this.tmpV1);
    const muzzle = this.tmpV1.clone();
    this.muzzles.flash(muzzle, 30);

    // direction with spread
    this.camera.getWorldQuaternion(this.tmpQ);
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.tmpQ);
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.tmpQ);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.tmpQ);
    const g = () => (Math.random() + Math.random() - 1) * 0.5;

    const origin = new THREE.Vector3();
    this.camera.getWorldPosition(origin);
    if (this.netMode !== 'off') this.net?.sendFire(origin.x, origin.y, origin.z);

    // shotgun-style weapons fire a cone of pellets; pierce adds follow-on traces
    const pellets = Math.max(1, spec.pellets);
    for (let p = 0; p < pellets; p++) {
      const extra = pellets > 1 ? 0.028 : 0;
      const dir = fwd
        .clone()
        .addScaledVector(right, g() * 2 * (spread + extra))
        .addScaledVector(up, g() * 2 * (spread + extra))
        .normalize();
      this.traceShot(origin, dir, muzzle, spec);
    }

    // gunfire alerts nearby OPPOSING combatants (host / solo only — clients own no AI)
    if (this.netMode !== 'client') {
      for (const e of this.enemies) {
        if (e.isAlive && e.team !== this.myTeam && e.position.distanceTo(this.pos) < 42) e.alert();
      }
    }
  }

  /** One hitscan trace with the weapon's damage / pierce / effect profile.
   *  Impacts are delayed by distance / muzzle velocity (realistic bullet flight). */
  private traceShot(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    muzzle: THREE.Vector3,
    spec: WeaponSpec
  ) {
    const MAXD = 220;
    const vel = Math.max(90, spec.muzzleVel || 700);
    const flight = (dist: number) => dist / vel;
    let cursor = 0;
    const pierced = new Set<Enemy>();
    const maxHits = 1 + (spec.pierce ?? 0);
    let splashAt: THREE.Vector3 | null = null;

    for (let hitN = 0; hitN < maxHits; hitN++) {
      const rayOrigin = origin.clone().addScaledVector(dir, cursor);
      let bestDist = MAXD - cursor;
      let hitEnemy: Enemy | null = null;
      let hitBoss = false;
      let hitHead = false;

      const wh = this.world.raycast(rayOrigin, dir, bestDist);
      if (wh) bestDist = wh.dist;

      for (const e of this.enemies) {
        if (!e.isAlive || pierced.has(e)) continue;
        if (e.team === this.myTeam) continue; // teammates are safe (team matches)
        const h = e.hitTest(rayOrigin, dir, bestDist);
        if (h) {
          bestDist = h.dist;
          hitEnemy = e;
          hitBoss = false;
          hitHead = h.head;
        }
      }
      if (this.boss && this.boss.isAlive) {
        const h = this.boss.hitTest(rayOrigin, dir, bestDist);
        if (h) {
          bestDist = h.dist;
          hitEnemy = null;
          hitBoss = true;
          hitHead = h.head;
        }
      }

      // team deathmatch: opposing operators are valid targets
      if (this.pvpActive) {
        let pvpD: number | null = null;
        let pvpHead = false;
        let pvpId = '';
        for (const rp of this.remotePlayers.values()) {
          if (!rp.alive || rp.team === this.myTeam) continue;
          const base = rp.group.position;
          const ray = new THREE.Ray(rayOrigin, dir);
          const pt = new THREE.Vector3();
          let d: number | null = null;
          let head = false;
          const zones: Array<[THREE.Sphere, boolean]> = [
            [new THREE.Sphere(new THREE.Vector3(base.x, base.y + 1.62, base.z), 0.3), true],
            [new THREE.Sphere(new THREE.Vector3(base.x, base.y + 1.1, base.z), 0.52), false],
            [new THREE.Sphere(new THREE.Vector3(base.x, base.y + 0.5, base.z), 0.46), false],
          ];
          for (const [zone, isHead] of zones) {
            const hitP = ray.intersectSphere(zone, pt);
            if (hitP) {
              const dd = rayOrigin.distanceTo(hitP);
              if (d === null || dd < d) {
                d = dd;
                head = isHead;
              }
            }
          }
          if (d !== null && d < bestDist) {
            bestDist = d;
            pvpD = d;
            pvpHead = head;
            pvpId = rp.id;
            hitEnemy = null;
            hitBoss = false;
          }
        }
        if (pvpD !== null) {
          const endPoint = rayOrigin.clone().addScaledVector(dir, pvpD);
          const dmg = Math.round(pvpHead ? spec.damage * 1.5 : spec.damage);
          const myName = this.net?.name || 'OPERATOR';
          const sx = +origin.x.toFixed(2);
          const sy = +origin.y.toFixed(2);
          const sz = +origin.z.toFixed(2);
          // blood + damage land when the round arrives
          this.schedule(flight(pvpD), () => {
            this.impacts.blood(endPoint);
            this.sfx.hitmarker(false, pvpHead);
            this.events.onHitmarker(pvpHead, false);
            if (this.netMode === 'host') {
              this.net?.sendPkDmg({ tid: pvpId, d: dmg, kn: myName, ki: this.meId, sx, sy, sz });
            } else {
              this.net?.sendPlayerHit(pvpId, dmg, pvpHead, sx, sy, sz);
            }
          });
          return; // no pierce through players
        }
      }

      const endPoint = rayOrigin.clone().addScaledVector(dir, bestDist);
      if (hitN === 0) this.tracers.spawn(muzzle, endPoint, 'normal', vel);

      if (wh && bestDist === wh.dist && !hitEnemy && !hitBoss) {
        // world impact — dust kicks up when the bullet arrives
        this.schedule(flight(bestDist), () => {
          this.impacts.dust(endPoint.clone().addScaledVector(dir, -0.05));
          this.impacts.sparks(endPoint.clone().addScaledVector(dir, -0.08));
        });
        if (spec.splash) splashAt ??= endPoint.clone();
        break;
      }

      if (!hitEnemy && !hitBoss) break;

      if (hitEnemy) pierced.add(hitEnemy);
      const falloff = Math.pow(0.7, hitN); // each pierce loses 30%
      const dmg = Math.round((hitHead ? spec.damage * spec.headMult : spec.damage) * falloff);
      const fx = spec.effect === 'none' ? undefined : spec.effect;
      const ex = +endPoint.x.toFixed(2);
      const ey = +endPoint.y.toFixed(2);
      const ez = +endPoint.z.toFixed(2);
      if (spec.splash) splashAt ??= endPoint.clone();

      if (this.netMode === 'client') {
        // authority lives on the host — report the hit (host honors flight time)
        const id = hitEnemy ? hitEnemy.netId : this.boss?.netId ?? 0;
        this.schedule(flight(bestDist), () => {
          this.sfx.hitmarker(false, hitHead);
          this.events.onHitmarker(hitHead, false);
          this.net?.sendHit(
            id, dmg, hitHead, !hitEnemy,
            fx, ex, ey, ez,
            +origin.x.toFixed(2), +origin.y.toFixed(2), +origin.z.toFixed(2), vel
          );
        });
      } else {
        const target = hitEnemy;
        const wasBoss = hitBoss;
        const head = hitHead;
        this.schedule(flight(bestDist), () => {
          if (target) this.impacts.blood(endPoint);
          let killed = false;
          if (target) {
            killed = target.takeDamage(dmg, head);
            if (spec.burn) this.igniteEnemy(target, spec.burn.dps, spec.burn.dur);
          } else if (wasBoss && this.boss) {
            killed = this.boss.takeDamage(dmg, head);
          }
          this.sfx.hitmarker(killed, head);
          this.events.onHitmarker(head, killed);
          if (killed) {
            if (target) this.onEnemyKilled(target, head);
            else if (wasBoss) this.onBossKilled();
          }
        });
      }

      if (!spec.pierce) break; // normal rounds stop at the first target
      cursor += bestDist + 0.1;
    }

    // explosive splash applies once per trigger pull
    if (spec.splash && splashAt) {
      if (this.netMode === 'client') {
        // local visuals only — the host applies damage from the impact report
        this.schedule(flight(splashAt.distanceTo(origin)), () => {
          this.impacts.blast(splashAt!);
          this.sfx.explosion(splashAt!.distanceTo(this.pos));
        });
      } else {
        this.schedule(flight(splashAt.distanceTo(origin)), () => {
          this.explodeAt(splashAt!, spec.splash!.dmg, spec.splash!.radius);
        });
      }
    }
  }

  /** AoE explosion — hurts every hostile (and the boss) in radius with falloff. */
  private explodeAt(at: THREE.Vector3, dmg: number, radius: number) {
    this.impacts.blast(at);
    this.sfx.explosion(at.distanceTo(this.pos));
    if (this.netMode === 'client') return;
    for (const e of this.enemies) {
      if (!e.isAlive || e.team === this.myTeam) continue;
      const d = e.position.clone().setY(1).distanceTo(at);
      if (d > radius) continue;
      const f = 1 - (d / radius) * 0.7;
      const killed = e.takeDamage(Math.round(dmg * f), false);
      if (killed) this.onEnemyKilled(e, false);
    }
    if (this.boss && this.boss.isAlive) {
      const d = this.boss.position.clone().setY(1).distanceTo(at);
      if (d <= radius) {
        const f = 1 - (d / radius) * 0.7;
        const killed = this.boss.takeDamage(Math.round(dmg * f), false);
        if (killed) this.onBossKilled();
      }
    }
    // grenades also catch opposing operators in the blast (host relays)
    if (this.pvpActive) {
      for (const rp of this.remotePlayers.values()) {
        if (!rp.alive || rp.team === this.myTeam) continue;
        const d = rp.group.position.clone().setY(1).distanceTo(at);
        if (d > radius) continue;
        const f = 1 - (d / radius) * 0.7;
        this.net?.sendPkDmg({
          tid: rp.id,
          d: Math.round(dmg * f),
          kn: this.net?.name || 'OPERATOR',
          ki: this.meId,
          sx: +at.x.toFixed(2), sy: +at.y.toFixed(2), sz: +at.z.toFixed(2),
        });
      }
    }
  }

  /** Set a target alight (incendiary rounds). Host/solo authority only. */
  private igniteEnemy(e: Enemy, dps: number, dur: number) {
    if (this.netMode === 'client') return;
    const cur = this.burns.get(e);
    if (cur) {
      cur.left = Math.max(cur.left, dur);
      cur.dps = Math.max(cur.dps, dps);
    } else {
      this.burns.set(e, { left: dur, dps, tick: 0 });
    }
  }

  private tickBurns(dt: number) {
    if (this.burns.size === 0) return;
    for (const [e, b] of this.burns) {
      if (!e.isAlive) {
        this.burns.delete(e);
        continue;
      }
      b.left -= dt;
      b.tick -= dt;
      if (b.tick <= 0) {
        b.tick = 0.4;
        this.impacts.fire(e.position);
        const killed = e.takeDamage(b.dps * 0.4, false);
        if (killed) this.onEnemyKilled(e, false);
      }
      if (b.left <= 0) this.burns.delete(e);
    }
  }

  /** Knife swing — short-range cone hit. */
  private onMeleeSwing() {
    const spec = this.weapon.activeSpec;
    this.camera.getWorldQuaternion(this.tmpQ);
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.tmpQ);
    const origin = new THREE.Vector3();
    this.camera.getWorldPosition(origin);
    const range = 2.5;
    type MeleeHit = { pos: THREE.Vector3; d: number; kind: 'enemy' | 'boss' | 'player'; enemy?: Enemy; id?: string };
    const bestRef: { v: MeleeHit | null } = { v: null };

    const consider = (pos: THREE.Vector3, kind: 'enemy' | 'boss' | 'player', enemy?: Enemy, id?: string) => {
      const to = pos.clone().sub(origin);
      const dist = to.length();
      if (dist > range) return;
      to.normalize();
      if (to.dot(fwd) < 0.45) return; // ~60° cone
      if (!bestRef.v || dist < bestRef.v.d) {
        bestRef.v = { pos, d: dist, kind, enemy, id };
      }
    };

    for (const e of this.enemies) {
      if (!e.isAlive || e.team === this.myTeam) continue;
      consider(e.position.clone().setY(1.1), 'enemy', e);
    }
    if (this.boss && this.boss.isAlive) {
      consider(this.boss.position.clone().setY(1.4), 'boss');
    }
    if (this.pvpActive) {
      for (const rp of this.remotePlayers.values()) {
        if (!rp.alive || rp.team === this.myTeam) continue;
        consider(rp.group.position.clone().setY(1.1), 'player', undefined, rp.id);
      }
    }

    const hit = bestRef.v;
    if (!hit) return;
    this.impacts.blood(hit.pos);
    this.sfx.knifeHit();
    const dmg = spec.damage;
    if (hit.kind === 'player' && hit.id) {
      const myName = this.net?.name || 'OPERATOR';
      if (this.netMode === 'host') {
        this.net?.sendPkDmg({ tid: hit.id, d: dmg, kn: myName, ki: this.meId, sx: +origin.x.toFixed(2), sy: +origin.y.toFixed(2), sz: +origin.z.toFixed(2) });
      } else {
        this.net?.sendPlayerHit(hit.id, dmg, false, +origin.x.toFixed(2), +origin.y.toFixed(2), +origin.z.toFixed(2));
      }
      this.events.onHitmarker(false, false);
      return;
    }
    if (this.netMode === 'client') {
      const id = hit.enemy ? hit.enemy.netId : this.boss?.netId ?? 0;
      this.net?.sendHit(id, dmg, false, hit.kind === 'boss');
      this.events.onHitmarker(false, false);
      return;
    }
    let killed = false;
    if (hit.kind === 'enemy' && hit.enemy) {
      killed = hit.enemy.takeDamage(dmg, false);
    } else if (hit.kind === 'boss' && this.boss) {
      killed = this.boss.takeDamage(dmg, false);
    }
    this.sfx.hitmarker(killed, false);
    this.events.onHitmarker(false, killed);
    if (killed) {
      if (hit.kind === 'enemy' && hit.enemy) this.onEnemyKilled(hit.enemy, false);
      else this.onBossKilled();
    }
  }

  private onEnemyKilled(e: Enemy, head: boolean, killerId?: string, killerName?: string) {
    const kid = killerId ?? this.meId;
    const kname = killerName ?? 'YOU';
    if (kid === this.meId) {
      this.kills++;
      this.score += e.stats.score + (head ? 50 : 0);
      this.sfx.enemyDeath(e.position.distanceTo(this.pos));
      this.events.onKillConfirm({
        name: e.kindName(),
        points: e.stats.score + (head ? 50 : 0),
        head,
        boss: false,
      });
      this.events.onKillFeed(`${e.kindName()} eliminated${head ? ' — HEADSHOT' : ''}`, head);
    } else {
      this.events.onKillFeed(`${kname} eliminated ${e.kindName()}`, head);
    }

    // scoreboard: victim bot death + killer-bot credit
    if ((e.team === 'red' || e.team === 'blue') && e.statKey) {
      const rec = this.botStats.get(e.statKey);
      if (rec) rec.deaths++;
    }
    if (isBotId(kid)) {
      const ke = this.enemies.find((x) => x.netId === botNetId(kid));
      const krec = ke?.statKey ? this.botStats.get(ke.statKey) : undefined;
      if (krec) krec.kills++;
    }

    // the host owns drops, respawn scheduling and relays
    if (this.netMode !== 'client') {
      if (this.netMode === 'host') {
        this.net?.sendDie({
          i: e.netId,
          k: kid,
          kn: kname,
          h: head,
          sc: e.stats.score,
          n: e.kindName(),
          boss: false,
        });
      }
      const dropped = this.rollDrops(e.position, e.stats.ammoDrop, e.stats.healthDrop);
      // guaranteed relief: never let the player go 5 kills without supplies
      if (!dropped) {
        this.killsSinceDrop++;
        if (this.killsSinceDrop >= 5) {
          this.killsSinceDrop = 0;
          this.spawnPickup(Math.random() < 0.7 ? 'ammo' : 'health', e.position);
        }
      } else {
        this.killsSinceDrop = 0;
      }

      if (this.netMode !== 'off' && (e.team === 'red' || e.team === 'blue')) {
        // team deathmatch: team score + the bot redeploys after 5s
        const killerTeam = this.teamOfId(kid);
        if (killerTeam) this.bumpTeamScore(killerTeam);
        this.respawnQueue.push({ t: 5, kind: e.kind, team: e.team });
      } else if (this.netMode === 'off') {
        // solo survival respawn — but NOT always (55% chance)
        const aliveCount = this.enemies.filter((x) => x.isAlive).length;
        if (Math.random() < 0.55 && aliveCount - 1 + this.respawnQueue.length < this.enemyCap) {
          this.respawnQueue.push({ t: 4 + Math.random() * 4, kind: this.pickKind() });
        }
      }
    }
  }

  private onBossKilled(killerId?: string, killerName?: string) {
    if (!this.boss) return;
    const boss = this.boss;
    const kid = killerId ?? this.meId;
    const kname = killerName ?? 'YOU';
    const pts = boss.profile.score + (boss.level - 1) * 250;
    if (kid === this.meId) {
      this.kills++;
      this.score += pts;
      this.events.onKillConfirm({ name: `${boss.kind} LV.${boss.level}`, points: pts, head: false, boss: true });
    }
    this.bossKills++;
    this.sfx.bossDeath();
    this.impacts.bossDust(boss.position);
    this.events.onKillFeed(`${boss.kind} (Lv.${boss.level}) ELIMINATED`, false);
    this.events.onCenterMsg('BOSS ELIMINATED', `+${pts} PTS`);

    if (this.netMode !== 'client') {
      if (this.netMode === 'host') {
        this.net?.sendDie({
          i: boss.netId,
          k: kid,
          kn: kname,
          h: false,
          sc: pts,
          n: `${boss.kind} LV.${boss.level}`,
          boss: true,
        });
      }
      // boss always drops supplies
      this.rollDrops(boss.position, 1, 1);

      // boss death => another kind of enemy joins the fight
      const unlocked = this.unlockNextThreat();
      if (unlocked) {
        const name = unlocked === 'heavy' ? 'JUGGERNAUT HEAVIES' : 'OPFOR MARKSMEN';
        this.events.onCenterMsg('NEW HOSTILE VARIANT DETECTED', `${name} are joining the battlefield`);
        for (let i = 0; i < 2; i++) this.spawnEnemy(unlocked);
      }
      this.bossTimer = 34;
      this.bossBanner = false;
    }
    // this.boss stays referenced so the death animation plays;
    // the update loop clears it once removeMe flips.
  }

  /** Returns true when at least one pickup spawned. */
  private rollDrops(pos: THREE.Vector3, ammoChance: number, healthChance: number): boolean {
    const ammoC = this.pityDrop ? Math.min(0.9, ammoChance * 2.2) : ammoChance;
    let any = false;
    if (Math.random() < ammoC) {
      this.spawnPickup('ammo', pos);
      any = true;
    }
    if (Math.random() < healthChance) {
      this.spawnPickup('health', pos);
      any = true;
    }
    return any;
  }

  private spawnPickup(kind: PickupKind, at: THREE.Vector3) {
    const p = new Pickup(
      kind,
      at.clone().add(new THREE.Vector3((Math.random() - 0.5) * 1.2, 0, (Math.random() - 0.5) * 1.2))
    );
    p.pid = `pk${this.pickupSeq++}`;
    this.pickups.push(p);
    this.world.scene.add(p.group);
    if (this.netMode === 'host') {
      this.net?.sendPkSpawn({ pid: p.pid, kind, x: p.group.position.x, z: p.group.position.z });
    }
  }

  // ------------------------------------------------------------ player logic

  private applyDamage(dmg: number, fromPos: THREE.Vector3, killer: string, killerId = '') {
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
      this.killedById = killerId;
      this.die();
    }
  }

  private die() {
    this.deathCount++;
    this.fireHeld = false;
    this.adsHeld = false;
    this.sfx.bossDeath();
    this.setPhase('dead');
    this.deathT = 0;
    if (document.pointerLockElement) document.exitPointerLock();

    if (this.netMode === 'off') {
      // dying unlocks the next variant too — new kind of enemy after each death
      this.unlockNextThreat();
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
      // 5s window to swap the loadout before auto-redeploy
      this.respawnT = 5;
    } else {
      // team match: auto redeploy, the operation continues
      this.net?.sendDied(this.killedBy, this.killedById);
      this.respawnT = 5;
    }
  }

  /** Solo redeploy: fresh run (score reset), same unlock progression. */
  private soloRespawn() {
    this.resetRun();
    this.setPhase('playing');
    this.requestLock();
    this.events.onCenterMsg('REDEPLOYED', 'New hostiles detected — swap your loadout anytime you fall');
  }

  private mpRespawn() {
    this.respawnT = -1;
    this.hp = 100;
    this.pos.copy(this.teamSpawnPos(this.myTeam));
    this.yaw = this.myTeam === 'blue' ? Math.PI : 0;
    this.pitch = 0;
    this.vel.set(0, 0, 0);
    this.lastDamageT = -99;
    this.regenAcc = 0;
    this.weapon.reset(false);
    this.net?.sendRespawn(this.pos.x, this.pos.z);
    this.setPhase('playing');
    this.requestLock();
    this.events.onCenterMsg('REDEPLOYED', 'Back in the fight');
  }

  // ------------------------------------------------------------- match flow

  /** Build the TAB scoreboard (host authority; mirrors players + team bots). */
  private buildBoard(): ScoreRow[] {
    const rows: ScoreRow[] = [
      {
        id: this.meId,
        name: this.net?.name || 'YOU',
        team: this.myTeam,
        kills: this.kills,
        deaths: this.deathCount,
        bot: false,
        host: this.netMode === 'host',
        alive: this.hp > 0,
      },
    ];
    for (const rp of this.remotePlayers.values()) {
      rows.push({
        id: rp.id,
        name: rp.name,
        team: rp.team,
        kills: rp.kills,
        deaths: rp.deaths,
        bot: false,
        host: rp.isHost,
        alive: rp.alive,
      });
    }
    for (const [key, rec] of this.botStats) {
      const alive = this.enemies.some((e) => e.isAlive && e.statKey === key);
      rows.push({ id: key, name: rec.name, team: rec.team, kills: rec.kills, deaths: rec.deaths, bot: true, host: false, alive });
    }
    return rows;
  }

  /** Time limit reached — crown the winner by total team kills. */
  private finishMatch() {
    if (this.matchOver) return;
    const winner: 'red' | 'blue' | 'draw' =
      this.teamScores.red > this.teamScores.blue
        ? 'red'
        : this.teamScores.blue > this.teamScores.red
          ? 'blue'
          : 'draw';
    const board = this.buildBoard();
    this.endMatch(winner, board);
    this.net?.sendScore({
      red: this.teamScores.red,
      blue: this.teamScores.blue,
      t: 0,
      end: true,
      winner,
      board,
    });
  }

  /** Freeze the battlefield and show VICTORY / DEFEAT. */
  private endMatch(winner: 'red' | 'blue' | 'draw', board: ScoreRow[]) {
    if (this.phase === 'ended') return;
    this.matchOver = true;
    this.timeLeft = 0;
    this.fireHeld = false;
    this.adsHeld = false;
    this.respawnT = -1;
    this.scoreboardOpen = false;
    if (document.pointerLockElement) document.exitPointerLock();
    this.setPhase('ended');
    this.events.onMatchEnd({ winner, red: this.teamScores.red, blue: this.teamScores.blue, board });
  }

  /** Match over — tear down the battlefield but keep the squad connected. */
  returnToLobby() {
    this.matchOver = false;
    this.respawnT = -1;
    this.pendingShots.length = 0;
    this.scheduled.length = 0;
    this.clearEntities();
    this.hp = 100;
    this.fireHeld = false;
    this.adsHeld = false;
    if (document.pointerLockElement) document.exitPointerLock();
    this.sfx.setAmbience('menu');
    this.setPhase('menu');
  }

  // ------------------------------------------------- multiplayer internals

  /** Route AI/bot damage to the right combatant (players, operators, bots). */
  private damageTarget(id: string, dmg: number, fromPos: THREE.Vector3, killer: string, killerId = '') {
    if (id === this.meId) {
      this.applyDamage(dmg, fromPos, killer, killerId);
      return;
    }
    if (isBotId(id)) {
      // bot-vs-bot combat (host/solo authority)
      if (this.netMode === 'client') return;
      const e = this.enemies.find((x) => x.netId === botNetId(id) && x.isAlive);
      if (e) {
        const killed = e.takeDamage(dmg, false);
        if (killed) this.onEnemyKilled(e, false, killerId || this.meId, killer);
      }
      return;
    }
    // remote operator — host relays the validated damage to the victim
    if (this.netMode === 'host') {
      this.net?.sendPkDmg({
        tid: id,
        d: dmg,
        kn: killer,
        ki: killerId,
        sx: +fromPos.x.toFixed(2),
        sy: +fromPos.y.toFixed(2),
        sz: +fromPos.z.toFixed(2),
      });
    }
  }

  private buildTargets(): CombatTarget[] {
    const myTeam: Team = this.netMode !== 'off' ? this.myTeam : 'red';
    const chest = new THREE.Vector3(this.pos.x, this.pos.y + this.eyeH - 0.25, this.pos.z);
    const targets: CombatTarget[] = [
      { id: this.meId, name: 'YOU', pos: chest, alive: this.hp > 0, team: myTeam },
    ];
    for (const rp of this.remotePlayers.values()) {
      if (!rp.alive) continue;
      targets.push({
        id: rp.id,
        name: rp.name,
        pos: rp.group.position.clone().setY(rp.group.position.y + 1.2),
        alive: true,
        team: rp.team,
      });
    }
    // team bots also fight (and can be fought) — host/solo authority only
    if (this.netMode !== 'client') {
      for (const e of this.enemies) {
        if (!e.isAlive) continue;
        if (e.team !== 'red' && e.team !== 'blue') continue;
        targets.push({
          id: makeBotId(e.netId),
          name: e.kindName(),
          pos: e.position.clone().setY(1.2),
          alive: true,
          team: e.team,
        });
      }
    }
    return targets;
  }

  private sendNetState() {
    if (!this.net) return;
    this.net.sendState({
      x: +this.pos.x.toFixed(2),
      y: +this.pos.y.toFixed(2),
      z: +this.pos.z.toFixed(2),
      ry: +this.yaw.toFixed(3),
      hp: Math.round(Math.max(0, this.hp)),
      alive: this.hp > 0,
      kills: this.kills,
      deaths: this.deathCount,
      team: this.myTeam,
    });
  }

  private sendNetSnap() {
    if (this.netMode !== 'host' || !this.net) return;
    const list: NetEnemySnap[] = this.enemies.map((e) => ({
      i: e.netId,
      k: e.kind,
      x: +e.position.x.toFixed(2),
      y: 0,
      z: +e.position.z.toFixed(2),
      ry: +e.group.rotation.y.toFixed(3),
      st: e.aiState(),
      hp: Math.max(0, Math.round(e.hp)),
      tm: e.team === 'red' ? 'r' : e.team === 'blue' ? 'b' : undefined,
    }));
    if (this.boss) {
      list.push({
        i: this.boss.netId,
        k: 'grunt',
        boss: 1,
        bk: this.boss.kind,
        bl: this.boss.level,
        x: +this.boss.position.x.toFixed(2),
        y: 0,
        z: +this.boss.position.z.toFixed(2),
        ry: +this.boss.group.rotation.y.toFixed(3),
        st: this.boss.aiState(),
        hp: Math.max(0, Math.round(this.boss.hp)),
        hpM: this.boss.maxHp,
      });
    }
    this.net.sendSnap(list);
    if (this.pendingShots.length) {
      this.net.sendShots(this.pendingShots);
      this.pendingShots.length = 0;
    }
  }

  private onNetPlayersState(list: NetPlayerState[]) {
    if (this.netMode === 'off') return;
    const seen = new Set<string>();
    for (const s of list) {
      if (!s || s.id === this.meId) continue;
      seen.add(s.id);
      let rp = this.remotePlayers.get(s.id);
      if (!rp) {
        rp = new RemotePlayer(s.id, s.n || 'Operator', !!s.host, new THREE.Vector3(s.x, s.y, s.z));
        this.remotePlayers.set(s.id, rp);
        this.world.scene.add(rp.group);
        // a human slid into a running match — retire one of that side's bots
        if (this.netMode === 'host' && this.botsEnabled) {
          this.freeBotSlot(s.team === 'blue' ? 'blue' : 'red');
        }
      }
      rp.applyState(s);
      rp.setTeam(s.team ?? 'red', this.myTeam);
    }
    for (const [id, rp] of this.remotePlayers) {
      if (!seen.has(id)) {
        this.world.scene.remove(rp.group);
        rp.dispose();
        this.remotePlayers.delete(id);
      }
    }
  }

  private onNetSnap(list: NetEnemySnap[]) {
    if (this.netMode !== 'client') return;
    const seen = new Set<number>();
    let bossSeen = false;
    for (const s of list) {
      if (!s) continue;
      if (s.boss) {
        bossSeen = true;
        if (!this.boss || !(this.boss instanceof RemoteBoss)) {
          if (this.boss) {
            this.world.scene.remove(this.boss.group);
            this.boss.dispose();
          }
          this.boss = new RemoteBoss(
            (s.bk as BossKind) ?? 'JUGGERNAUT',
            s.bl ?? 1,
            new THREE.Vector3(s.x, 0, s.z)
          );
          this.world.scene.add(this.boss.group);
        }
        (this.boss as RemoteBoss).applySnap(s);
        continue;
      }
      seen.add(s.i);
      let re = this.remoteEnemyMap.get(s.i);
      if (!re) {
        re = new RemoteEnemy(s.k, new THREE.Vector3(s.x, s.y ?? 0, s.z));
        this.remoteEnemyMap.set(s.i, re);
        this.enemies.push(re);
        this.world.scene.add(re.group);
      }
      re.applySnap(s);
    }
    for (let i = this.enemies.length - 1; i >= 0; i--) {
      const e = this.enemies[i];
      if (!(e instanceof RemoteEnemy)) continue;
      if (e.netId !== 0 && !seen.has(e.netId)) {
        this.remoteEnemyMap.delete(e.netId);
        this.world.scene.remove(e.group);
        e.dispose();
        this.enemies.splice(i, 1);
      }
    }
    if (!bossSeen && this.boss instanceof RemoteBoss) {
      this.world.scene.remove(this.boss.group);
      this.boss.dispose();
      this.boss = null;
    }
  }

  private onNetShots(list: NetShotMsg[]) {
    if (this.netMode !== 'client') return;
    for (const s of list) {
      if (!s) continue;
      const from = new THREE.Vector3(s.x, s.y, s.z);
      const to = new THREE.Vector3(s.tx, s.ty, s.tz);
      this.tracers.spawn(from, to, s.sn, s.v || 700);
      this.muzzles.flash(from, 18);
      const dist = from.distanceTo(this.pos);
      this.sfx.enemyShot(dist, s.sn === 'sniper');
      if (s.t === this.meId) {
        const ang = (Math.atan2(this.pos.x - from.x, this.pos.z - from.z) * 180) / Math.PI;
        this.events.onFirePing(ang, s.sn === 'sniper');
        // the round is in flight — damage lands after distance / velocity
        const delay = dist / Math.max(120, s.v || 700);
        this.schedule(delay, () => {
          if (this.phase === 'playing') this.applyDamage(s.d, from.clone(), s.k);
        });
      }
    }
  }

  private onNetDie(m: NetDieMsg) {
    if (this.netMode !== 'client') return;
    if (m.boss) {
      this.bossKills++;
      if (m.k === this.meId) {
        this.kills++;
        this.score += m.sc;
        this.events.onKillConfirm({ name: m.n, points: m.sc, head: false, boss: true });
      }
      this.events.onKillFeed(`${m.kn} eliminated ${m.n}`, false);
      this.events.onCenterMsg('BOSS ELIMINATED', `+${m.sc} PTS`);
      this.sfx.bossDeath();
      if (this.boss instanceof RemoteBoss && this.boss.netId === m.i) {
        this.boss.applySnap({
          i: m.i,
          k: 'grunt',
          x: this.boss.position.x,
          y: 0,
          z: this.boss.position.z,
          ry: 0,
          st: 'dead',
          hp: 0,
        });
      }
      return;
    }
    const re = this.remoteEnemyMap.get(m.i);
    if (re && !re.dead) {
      re.applySnap({
        i: m.i,
        k: re.kind,
        x: re.position.x,
        y: 0,
        z: re.position.z,
        ry: 0,
        st: 'dead',
        hp: 0,
      });
    }
    if (m.k === this.meId) {
      this.kills++;
      this.score += m.sc + (m.h ? 50 : 0);
      this.events.onKillConfirm({ name: m.n, points: m.sc + (m.h ? 50 : 0), head: m.h, boss: false });
      this.events.onKillFeed(`${m.n} eliminated${m.h ? ' — HEADSHOT' : ''}`, m.h);
      if (re) this.sfx.enemyDeath(re.position.distanceTo(this.pos));
    } else {
      this.events.onKillFeed(`${m.kn} eliminated ${m.n}`, m.h);
    }
  }

  private onNetPkSpawn(m: { pid: string; kind: PickupKind; x: number; z: number }) {
    if (this.netMode !== 'client') return;
    if (this.pickups.some((p) => p.pid === m.pid)) return;
    const p = new Pickup(m.kind, new THREE.Vector3(m.x, 0, m.z));
    p.pid = m.pid;
    this.pickups.push(p);
    this.world.scene.add(p.group);
  }

  private onNetPkGone(pid: string) {
    if (this.netMode !== 'client') return;
    const idx = this.pickups.findIndex((p) => p.pid === pid);
    if (idx >= 0) {
      const p = this.pickups[idx];
      this.world.scene.remove(p.group);
      p.dispose();
      this.pickups.splice(idx, 1);
    }
  }

  private onNetHitReport(m: NetHitReport) {
    if (this.netMode !== 'host') return;
    // team deathmatch: the target is another operator, not an AI hostile
    if (m.tid) {
      const from = new THREE.Vector3(m.sx ?? this.pos.x, m.sy ?? 1.6, m.sz ?? this.pos.z);
      const delay = m.ox !== undefined && m.v ? from.distanceTo(this.pos) / Math.max(120, m.v) : 0;
      this.schedule(delay, () => {
        if (m.tid === this.meId) {
          this.applyDamage(m.d, from, m.byName || 'OpFor', m.by);
        } else {
          this.net?.sendPkDmg({
            tid: m.tid!,
            d: m.d,
            kn: m.byName || 'OpFor',
            ki: m.by,
            sx: m.sx ?? 0,
            sy: m.sy ?? 1.6,
            sz: m.sz ?? 0,
          });
        }
      });
      return;
    }
    const e = this.enemies.find((x) => x.netId === m.i && x.isAlive);
    if (e) {
      // honor bullet flight time reported by the shooter
      const dist = m.ox !== undefined
        ? Math.hypot(m.ox - e.position.x, (m.oy ?? 1.5) - 1.2, (m.oz ?? 0) - e.position.z)
        : 0;
      const delay = m.ox !== undefined && m.v ? dist / Math.max(120, m.v) : 0;
      this.schedule(delay, () => {
        const tgt = this.enemies.find((x) => x.netId === m.i && x.isAlive);
        if (tgt) {
          const killed = tgt.takeDamage(m.d, m.h);
          if (m.fx === 'burn') this.igniteEnemy(tgt, 9, 3);
          if (killed) this.onEnemyKilled(tgt, m.h, m.by, m.byName);
        }
        if (m.fx === 'explosive' && m.ix !== undefined) {
          this.explodeAt(new THREE.Vector3(m.ix, m.iy ?? 1, m.iz ?? 1), 55, 3.4);
        }
      });
      return;
    }
    if (this.boss && this.boss.isAlive && this.boss.netId === m.i) {
      this.schedule(0.02, () => {
        if (!this.boss || !this.boss.isAlive) return;
        const killed = this.boss.takeDamage(m.d, m.h);
        if (m.fx === 'explosive' && m.ix !== undefined) {
          this.explodeAt(new THREE.Vector3(m.ix, m.iy ?? 1, m.iz ?? 1), 55, 3.4);
        }
        if (killed) this.onBossKilled(m.by, m.byName);
      });
    }
  }

  private onNetTakeReq(m: { pid: string; by: string }) {
    if (this.netMode !== 'host') return;
    const p = this.pickups.find((x) => x.pid === m.pid);
    if (p) {
      p.removeMe = true; // the removal block broadcasts pk:gone to everyone
    }
  }

  private onNetPlayerShot(m: { x: number; y: number; z: number }) {
    if (this.netMode === 'off' || this.phase !== 'playing') return;
    const d = Math.hypot(m.x - this.pos.x, m.z - this.pos.z);
    if (d < 70) this.sfx.enemyShot(d, false);
  }

  /** PvP kill broadcast — credit the killer (personal + team + kill banner). */
  private onNetPkill(m: { kid?: string; vn?: string }) {
    if (m?.kid === this.meId) {
      this.kills++;
      this.score += 100;
      this.events.onKillConfirm({ name: m.vn ?? 'HOSTILE OPERATOR', points: 100, head: false, boss: false });
    }
    if (this.netMode !== 'host' || !m?.kid) return;
    const team = this.teamOfId(m.kid);
    if (team) this.bumpTeamScore(team);
  }

  /** Clients: the host broadcasts the authoritative score + match clock. */
  private onNetScore(m: NetScoreMsg) {
    if (this.netMode !== 'client') return;
    this.teamScores = { red: m.red | 0, blue: m.blue | 0 };
    if (typeof m.t === 'number') this.timeLeft = Math.max(0, m.t);
    if (m.board) this.lastBoard = m.board;
    if (m.end) this.endMatch(m.winner ?? 'draw', m.board ?? this.lastBoard);
  }

  /** The host sent everyone back to the lobby after a match. */
  private onNetEnded() {
    if (this.netMode === 'off') return;
    this.returnToLobby();
  }

  /** PvP damage validated by the host, applied by the victim's own client. */
  private onNetPkDmg(m: NetPkDmgMsg) {
    if (this.netMode !== 'client' || m.tid !== this.meId) return;
    this.applyDamage(m.d, new THREE.Vector3(m.sx, m.sy, m.sz), m.kn || 'OpFor', m.ki || '');
  }

  private onNetHostLeft() {
    if (this.disposed) return;
    this.events.onCenterMsg('SQUAD DISBANDED', 'The host has left the operation');
    this.leaveToMenu();
  }

  private updatePlayer(dt: number) {
    // --- desired direction (keyboard keys OR analog touch stick)
    const kz = (this.keys.has('KeyW') ? 1 : 0) - (this.keys.has('KeyS') ? 1 : 0);
    const kx = (this.keys.has('KeyD') ? 1 : 0) - (this.keys.has('KeyA') ? 1 : 0);
    const stickZ = Math.abs(this.touchMoveZ) > 0.14 ? this.touchMoveZ : 0;
    const stickX = Math.abs(this.touchMoveX) > 0.14 ? this.touchMoveX : 0;
    const moveZ = stickZ !== 0 ? stickZ : kz;
    const moveX = stickX !== 0 ? stickX : kx;
    // analog magnitude: from the touch stick when it's in use, otherwise from
    // the keyboard — never from the stick alone (that zeroed desktop walking!)
    const stickMag =
      stickX !== 0 || stickZ !== 0
        ? Math.min(1, Math.hypot(stickX, stickZ))
        : Math.min(1, Math.hypot(kx, kz));
    const moving = moveZ !== 0 || moveX !== 0;

    const wantCrouch = this.keys.has('KeyC') || this.keys.has('ControlLeft');
    this.crouching = wantCrouch && this.onGround;
    const wantSprint =
      this.keys.has('ShiftLeft') &&
      moveZ > 0.4 &&
      !this.crouching &&
      !this.adsHeld &&
      !this.fireHeld &&
      this.onGround;
    this.sprinting = wantSprint && moving && stickMag > 0.55;

    const speed = (this.crouching
      ? CROUCH_SPEED
      : this.sprinting
        ? SPRINT_SPEED
        : this.weapon.adsT > 0.5
          ? WALK_SPEED * 0.62
          : WALK_SPEED) * this.weapon.activeSpec.moveMul;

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

    // acceleration / friction (analog stick scales the speed)
    const accel = this.onGround ? 46 : 12;
    const targetVx = dx * speed * stickMag;
    const targetVz = dz * speed * stickMag;
    this.vel.x += (targetVx - this.vel.x) * Math.min(1, accel * dt * 0.24);
    this.vel.z += (targetVz - this.vel.z) * Math.min(1, accel * dt * 0.24);
    if (!moving && this.onGround) {
      const fr = Math.exp(-dt * 11);
      this.vel.x *= fr;
      this.vel.z *= fr;
    }

    // jump & gravity (keyboard Space or buffered touch jump)
    if ((this.keys.has('Space') || this.jumpQueued) && this.onGround) {
      this.jumpQueued = false;
      this.vel.y = JUMP_V;
      this.onGround = false;
    } else if (this.onGround) {
      this.jumpQueued = false;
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

    // health regen — exactly 1 HP per second after a short grace period
    if (this.time - this.lastDamageT > 4.5 && this.hp < 100) {
      this.hp = Math.min(100, this.hp + 1 * dt);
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

    // FOV — spec.zoom drives the ADS magnification (snipers zoom hard)
    const targetFov = this.weapon.adsT > 0.01
      ? THREE.MathUtils.lerp(this.baseFov, this.baseFov - this.weapon.activeSpec.zoom, this.weapon.adsT)
      : this.sprinting
        ? this.baseFov + 6
        : this.baseFov;
    if (Math.abs(this.camera.fov - targetFov) > 0.05) {
      this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, dt * 12);
      this.camera.updateProjectionMatrix();
    }
  }

  // ------------------------------------------------------------- main update

  private update(dt: number) {
    this.time += dt;
    // in co-op the host keeps simulating enemies while dead (until redeploy)
    const simActive =
      this.phase === 'playing' || (this.phase === 'dead' && this.netMode !== 'off');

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
    } else if (this.phase === 'dead') {
      // death cam: slump to the ground
      this.deathT += dt;
      const p = Math.min(1, this.deathT / 1.1);
      const e = 1 - Math.pow(1 - p, 3);
      this.yawObj.position.set(this.pos.x, this.pos.y + THREE.MathUtils.lerp(this.eyeH, 0.5, e), this.pos.z);
      this.yawObj.rotation.y = this.yaw;
      this.pitchObj.rotation.x = this.pitch + e * 0.35;
      this.camera.rotation.z = e * 0.5;

      // redeploy countdown (solo + co-op): 5s loadout window
      if (this.respawnT > 0) {
        this.respawnT -= dt;
        if (this.respawnT <= 0) {
          if (this.netMode === 'off') this.soloRespawn();
          else this.mpRespawn();
        }
      }
    }

    if (simActive) {
      this.tickScheduled(dt);
      const targets = this.buildTargets();
      const ctx: CombatCtx = {
        targets,
        playerPos: targets[0].pos,
        playerAlive: this.hp > 0,
        world: this.world,
        sfx: this.sfx,
        spawnTracer: (from, to, variant, speed) => this.tracers.spawn(from, to, variant, speed),
        muzzleFlash: (p) => this.muzzles.flash(p, 22),
        damageTarget: (id, dmg, fromPos, killer, killerId) =>
          this.damageTarget(id, dmg, fromPos, killer, killerId),
        firePing: (ang, big) => this.events.onFirePing(ang, big),
        schedule: (delay, fn) => this.schedule(delay, fn),
        recordShot:
          this.netMode === 'host' ? (s) => this.pendingShots.push(s) : undefined,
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

      // squad mate models
      for (const rp of this.remotePlayers.values()) rp.update(dt);

      // incendiary burn ticks (host/solo authority)
      this.tickBurns(dt);

      // pickups
      for (let i = this.pickups.length - 1; i >= 0; i--) {
        const p = this.pickups[i];
        p.update(dt);
        const dxz = Math.hypot(p.pos.x - this.pos.x, p.pos.z - this.pos.z);
        if (dxz < 1.7 && this.onGroundish() && this.phase === 'playing' && this.hp > 0) {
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
          if (this.netMode === 'client') this.net?.sendTake(p.pid);
        }
        if (p.removeMe) {
          if (this.netMode === 'host') this.net?.sendPkGone(p.pid);
          this.world.scene.remove(p.group);
          p.dispose();
          this.pickups.splice(i, 1);
        }
      }

      // host/solo own the wave logic
      if (this.netMode !== 'client') {
        // respawn queue — team bots redeploy to keep the match size constant;
        // solo respawns are occasional (55%)
        for (let i = this.respawnQueue.length - 1; i >= 0; i--) {
          const q = this.respawnQueue[i];
          q.t -= dt;
          if (q.t <= 0) {
            this.respawnQueue.splice(i, 1);
            if (q.team && this.netMode === 'host') {
              this.spawnTeamBot(q.team);
            } else if (!q.team && this.netMode === 'off') {
              const alive = this.enemies.filter((x) => x.isAlive).length;
              if (alive < this.enemyCap) this.spawnEnemy(q.kind);
            }
          }
        }

        // boss scheduling — solo survival only
        if (this.netMode === 'off' && this.botsActive && !this.boss) {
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
      }

      // network ticks
      if (this.netMode !== 'off' && this.net) {
        // match clock — host authoritative, mirrored (and smoothed) on clients
        if (!this.matchOver && this.timeLimit > 0) {
          this.timeLeft = Math.max(0, this.timeLeft - dt);
          if (this.netMode === 'host') {
            if (this.timeLeft <= 0) {
              this.finishMatch();
            } else {
              this.scoreAccum += dt;
              if (this.scoreAccum >= 2) {
                this.scoreAccum = 0;
                this.net.sendScore({
                  red: this.teamScores.red,
                  blue: this.teamScores.blue,
                  t: Math.ceil(this.timeLeft),
                  board: this.buildBoard(),
                });
              }
            }
          }
        }
        this.stateAccum += dt;
        if (this.stateAccum >= 1 / 15) {
          this.stateAccum = 0;
          this.sendNetState();
        }
        if (this.netMode === 'host') {
          this.netAccum += dt;
          if (this.netAccum >= 0.08) {
            this.netAccum = 0;
            this.sendNetSnap();
          }
        }
      }

      // ammo pity: nearly dry => better drop odds
      if (this.weapon.totalGunAmmo < 18) this.pityDrop = true;

      this.world.update(dt);
      this.world.trackSun(this.pos);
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
      // friendly team bots read as allies, hostiles keep their kind color
      const friendly = (e.team === 'red' || e.team === 'blue') && e.team === this.myTeam;
      radar.push({ dx: e.position.x - this.pos.x, dz: e.position.z - this.pos.z, kind: friendly ? 'ally' : e.kind });
    }
    if (this.boss && this.boss.isAlive) {
      radar.push({ dx: this.boss.position.x - this.pos.x, dz: this.boss.position.z - this.pos.z, kind: 'boss' });
    }
    for (const p of this.pickups) {
      if (Math.abs(p.pos.x - this.pos.x) > 52 || Math.abs(p.pos.z - this.pos.z) > 52) continue;
      radar.push({ dx: p.pos.x - this.pos.x, dz: p.pos.z - this.pos.z, kind: p.kind });
    }
    for (const rp of this.remotePlayers.values()) {
      if (!rp.alive) continue;
      radar.push({
        dx: rp.group.position.x - this.pos.x,
        dz: rp.group.position.z - this.pos.z,
        kind: 'ally',
      });
    }

    const squad: SquadMember[] = [
      {
        name: 'YOU',
        hp: Math.round(Math.max(0, this.hp)),
        kills: this.kills,
        host: this.netMode === 'host',
        team: this.netMode !== 'off' ? this.myTeam : '',
      },
    ];
    for (const rp of this.remotePlayers.values()) {
      squad.push({ name: rp.name, hp: Math.round(rp.hp), kills: rp.kills, host: rp.isHost, team: rp.team });
    }

    const yawDeg = ((-this.yaw * 180) / Math.PI % 360 + 360) % 360;
    const hurt = Math.max(0, 1 - (this.time - this.lastDamageT) / 0.8);
    const spec = this.weapon.activeSpec;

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
      lowAmmo: this.weapon.ammo + this.weapon.reserve < 45 && !spec.melee,
      hurtFlash: hurt,
      lowHp: this.hp < 35,
      muted: this.sfx.isMuted,
      mpMode: this.netMode !== 'off',
      squadCode: this.squadCode,
      squad,
      respawnIn: this.respawnT > 0 ? this.respawnT : -1,
      locked: this.isLocked() || this.touchMode,
      killedBy: this.killedBy,
      fps: Math.round(this.fpsSmooth),
      teamMode: this.netMode !== 'off',
      myTeam: this.myTeam,
      teamRed: this.teamScores.red,
      teamBlue: this.teamScores.blue,
      matchTime: this.netMode !== 'off' && this.timeLimit > 0 ? Math.ceil(this.timeLeft) : -1,
      scoreboardOpen: this.scoreboardOpen,
      board: this.netMode !== 'off' ? (this.netMode === 'host' ? this.buildBoard() : this.lastBoard) : [],
      weaponName: spec.name,
      weaponMode: spec.melee ? 'MELEE' : spec.mode.toUpperCase(),
      weaponCaliber: spec.caliber,
      weaponSlot: this.weapon.slotIndex,
      slots: this.weapon.getSlotInfo(),
      adsT: this.weapon.adsT,
      scoped: !!spec.scope && this.weapon.adsT > 0.6,
      melee: !!spec.melee,
    });
  }

  // ------------------------------------------------------------------- loop

  private loop = () => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.loop);
    const dt = Math.min(0.05, this.clock.getDelta());
    if (dt > 0) this.fpsSmooth += (1 / dt - this.fpsSmooth) * 0.08;
    if (this.phase === 'paused' || this.phase === 'ended') {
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
    this.dropImmersive(); // never leave the player stuck in locked fullscreen
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('mousedown', this.onMouseDown);
    window.removeEventListener('mouseup', this.onMouseUp);
    window.removeEventListener('mousemove', this.onMouseMove);
    window.removeEventListener('wheel', this.onWheel);
    window.removeEventListener('contextmenu', this.onContext);
    document.removeEventListener('pointerlockchange', this.onPointerLockChange);
    document.removeEventListener('fullscreenchange', this.onFullscreenChange);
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
