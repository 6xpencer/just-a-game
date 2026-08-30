/**
 * Multiplayer transport — socket.io client routed through the Caddy gateway
 * (XTransformPort=3003 → game-server mini service).
 *
 * Topology: host-authoritative co-op.
 *  - The hosting client simulates enemies/bosses and broadcasts snapshots.
 *  - Other clients render the snapshots, report their hits, and own their
 *    own health/movement.
 *  - The server only manages rooms/codes and relays messages.
 */
import { io, type Socket } from 'socket.io-client';
import type {
  NetEnemySnap,
  NetPlayerState,
} from './entities';

export interface NetShotMsg {
  x: number; y: number; z: number;
  tx: number; ty: number; tz: number;
  sn: 'normal' | 'sniper';
  t: string | null;
  d: number;
  k: string;
  v?: number; // bullet velocity (flight delay on clients)
}

export interface NetDieMsg {
  i: number;
  k: string; // killer player id
  kn: string; // killer name
  h: boolean; // headshot
  sc: number; // score value
  n: string; // victim kind name
  boss: boolean;
}

export interface NetHitReport {
  i: number;
  d: number;
  h: boolean;
  by: string;
  byName: string;
  /** PvP: target is a PLAYER id (not an enemy netId). */
  tid?: string;
  /** PvP: shooter position (for the victim's damage direction indicator). */
  sx?: number;
  sy?: number;
  sz?: number;
  /** Weapon effect to apply host-side ('burn' | 'explosive'). */
  fx?: string;
  /** Impact point for host-side splash damage. */
  ix?: number;
  iy?: number;
  iz?: number;
  /** Shooter origin + bullet velocity — the host honors the flight delay. */
  ox?: number;
  oy?: number;
  oz?: number;
  v?: number;
}

export interface NetPkDmgMsg {
  tid: string;
  d: number;
  kn: string;
  /** Killer id (player socket id or bot id) for team scoring. */
  ki?: string;
  sx: number;
  sy: number;
  sz: number;
}

export interface LobbyPlayer {
  id: string;
  name: string;
  host: boolean;
  team: 'red' | 'blue';
  ready: boolean;
}

export type TeamSize = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10;

/** One operator/bot row on the TAB scoreboard (host-authoritative). */
export interface ScoreRow {
  id: string; // player socket id or bot stat key
  name: string;
  team: 'red' | 'blue';
  kills: number;
  deaths: number;
  bot: boolean;
  host: boolean;
  alive: boolean;
}

/** Authoritative match-state broadcast (host → clients, ~every 2s + on kills). */
export interface NetScoreMsg {
  red: number;
  blue: number;
  /** Seconds left on the match clock. */
  t?: number;
  /** True when the time limit expired — the match is over. */
  end?: boolean;
  winner?: 'red' | 'blue' | 'draw';
  board?: ScoreRow[];
}

export interface NetEngineHandlers {
  onPlayersState(list: NetPlayerState[]): void;
  onSnap(list: NetEnemySnap[]): void;
  onShots(list: NetShotMsg[]): void;
  onDie(m: NetDieMsg): void;
  onPkSpawn(m: { pid: string; kind: 'ammo' | 'health'; x: number; z: number }): void;
  onPkGone(pid: string): void;
  onHitReport(m: NetHitReport): void;
  onTakeReq(m: { pid: string; by: string }): void;
  onFeed(text: string, head: boolean): void;
  onPlayerShot(m: { x: number; y: number; z: number }): void;
  onHostLeft(): void;
  onRestart(): void;
  /** Host relays a PvP damage application to the victim. */
  onPkDmg(m: NetPkDmgMsg): void;
  /** Host: relayed player-vs-player kill (team scoring). */
  onPkill(m: { kid?: string; vn?: string }): void;
  /** Clients: authoritative team score / match clock from the host. */
  onScore(m: NetScoreMsg): void;
  /** Match ended — the host sent everyone back to the lobby. */
  onEnded(): void;
}

interface JoinAck {
  ok: boolean;
  error?: string;
  code?: string;
  id?: string;
  players?: LobbyPlayer[];
  started?: boolean;
  bots?: boolean;
  teamSize?: number;
  timeLimit?: number;
}

export class NetClient {
  private socket: Socket;
  id = '';
  code = '';
  name = '';
  isHost = false;
  connected = false;

  // lobby-level callbacks (React)
  onLobby: (players: LobbyPlayer[], bots?: boolean, teamSize?: number, timeLimit?: number) => void = () => undefined;
  onBots: (bots: boolean) => void = () => undefined;
  onPromoted: (isHost: boolean) => void = () => undefined;
  onStart: () => void = () => undefined;
  onStartError: (error: string) => void = () => undefined;
  onDisbanded: () => void = () => undefined;
  /** Match ended — host sent everyone back to the lobby. */
  onEnded: () => void = () => undefined;

  private engine: NetEngineHandlers | null = null;
  private pendingJoin: ((ack: JoinAck) => void) | null = null;

  constructor() {
    // Desktop (Electron) build: the preload script exposes the bundled local
    // relay at http://127.0.0.1:<port>; the web build falls back to the
    // Caddy gateway route below.
    const desktopBase =
      typeof window !== 'undefined'
        ? (window as unknown as { __MP_BASE__?: string }).__MP_BASE__
        : undefined;
    this.socket = io(desktopBase || '/?XTransformPort=3003', {
      // polling first (most proxy-friendly), then upgrade to websocket
      transports: ['polling', 'websocket'],
      upgrade: true,
      forceNew: true,
      reconnection: true,
      reconnectionAttempts: 5,
      reconnectionDelay: 1000,
      timeout: 10000,
    });

    this.socket.on('connect', () => {
      this.connected = true;
      this.id = this.socket.id ?? '';
    });
    this.socket.on('disconnect', () => {
      this.connected = false;
    });

    this.socket.on('mp:joined', (ack: JoinAck) => {
      if (this.pendingJoin) {
        this.pendingJoin(ack);
        this.pendingJoin = null;
      }
    });
    this.socket.on('mp:players', (m: { players: LobbyPlayer[]; bots?: boolean; teamSize?: number; timeLimit?: number }) => {
      this.onLobby(m.players, m.bots, m.teamSize, m.timeLimit);
      if (typeof m.bots === 'boolean') this.onBots(m.bots);
    });
    this.socket.on('mp:bots', (m: { bots: boolean }) => this.onBots(!!m.bots));
    this.socket.on('mp:host', (m: { id: string }) => {
      this.isHost = m.id === this.id;
      this.onPromoted(this.isHost);
    });
    this.socket.on('mp:started', () => this.onStart());
    this.socket.on('mp:startError', (m: { error?: string }) =>
      this.onStartError(m?.error ?? 'CANNOT START YET')
    );
    this.socket.on('mp:hostLeft', () => {
      this.onDisbanded();
      this.engine?.onHostLeft();
    });
    this.socket.on('mp:restart', () => this.engine?.onRestart());
    this.socket.on('mp:feed', (m: { text: string; head: boolean }) => {
      this.engine?.onFeed(m.text, m.head);
    });
    this.socket.on('mp:pkill', (m: { kid?: string; vn?: string }) => this.engine?.onPkill(m));
    this.socket.on('e:score', (m: NetScoreMsg) => this.engine?.onScore(m));
    this.socket.on('mp:ended', () => {
      this.onEnded();
      this.engine?.onEnded();
    });

    // in-game relays
    this.socket.on('mp:ps', (m: { list: NetPlayerState[] }) => this.engine?.onPlayersState(m.list));
    this.socket.on('e:snap', (m: { list: NetEnemySnap[] }) => this.engine?.onSnap(m.list));
    this.socket.on('e:shots', (m: { list: NetShotMsg[] }) => this.engine?.onShots(m.list));
    this.socket.on('e:die', (m: NetDieMsg) => this.engine?.onDie(m));
    this.socket.on('pk:spawn', (m: { pid: string; kind: 'ammo' | 'health'; x: number; z: number }) =>
      this.engine?.onPkSpawn(m)
    );
    this.socket.on('pk:gone', (m: { pid: string }) => this.engine?.onPkGone(m.pid));
    this.socket.on('e:hitReport', (m: NetHitReport) => this.engine?.onHitReport(m));
    this.socket.on('e:takeReq', (m: { pid: string; by: string }) => this.engine?.onTakeReq(m));
    this.socket.on('p:shot', (m: { x: number; y: number; z: number }) =>
      this.engine?.onPlayerShot(m)
    );
    this.socket.on('p:pkdmg', (m: NetPkDmgMsg) => this.engine?.onPkDmg(m));
  }

  /** Wait until the gateway socket is connected (with timeout). */
  async waitReady(timeoutMs = 8000): Promise<void> {
    if (this.connected) return;
    await new Promise<void>((resolve, reject) => {
      const t = window.setTimeout(() => {
        cleanup();
        reject(new Error('SERVER UNREACHABLE'));
      }, timeoutMs);
      const onConn = () => {
        cleanup();
        resolve();
      };
      const cleanup = () => {
        window.clearTimeout(t);
        this.socket.off('connect', onConn);
      };
      this.socket.once('connect', onConn);
    });
  }

  create(name: string, bots = true, teamSize: TeamSize = 2, timeLimit = 600): Promise<JoinAck> {
    return this.joinOp('mp:create', name, '', bots, teamSize, timeLimit);
  }

  join(code: string, name: string): Promise<JoinAck> {
    return this.joinOp('mp:join', name, code);
  }

  private joinOp(ev: string, name: string, code: string, bots = true, teamSize: TeamSize = 2, timeLimit = 600): Promise<JoinAck> {
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        if (this.pendingJoin) {
          this.pendingJoin = null;
          resolve({ ok: false, error: 'SERVER TIMEOUT' });
        }
      }, 8000);
      this.pendingJoin = (ack) => {
        window.clearTimeout(timer);
        if (ack.ok) {
          this.code = ack.code ?? this.code;
          this.id = ack.id ?? this.id;
          this.name = name;
          this.isHost = ev === 'mp:create';
        }
        resolve(ack);
      };
      this.socket.emit(ev, { name, code, bots, teamSize, timeLimit });
    });
  }

  bindEngine(h: NetEngineHandlers) {
    this.engine = h;
  }

  // ------------------------------------------------------------ sends

  start() {
    // the host starts locally right away; the server relays mp:started
    // to every other squad member
    this.socket.emit('mp:start');
    this.onStart();
  }

  requestRestart() {
    this.socket.emit('mp:restart');
  }

  /** Host toggles the AI-bots room option (lobby only). */
  setBots(bots: boolean) {
    this.socket.emit('mp:bots', { bots });
  }

  /** Host picks the match time limit (lobby only, seconds). */
  setTimeLimit(seconds: number) {
    this.socket.emit('mp:time', { timeLimit: seconds });
  }

  /** Host: the match is over — send every operator back to the lobby. */
  sendEnd() {
    this.socket.emit('mp:end', {});
  }

  /** Lobby: pick a side (RED / BLUE) — free choice, teams may be uneven. */
  setTeam(team: 'red' | 'blue') {
    this.socket.emit('mp:team', { team });
  }

  /** Lobby: ready up. The host can only start when EVERY player is ready. */
  setReady(ready: boolean) {
    this.socket.emit('mp:ready', { ready });
  }

  leave() {
    this.socket.emit('mp:leave');
  }

  sendState(s: Omit<NetPlayerState, 'id' | 'n' | 'host'>) {
    this.socket.emit('p:state', s);
  }

  sendSnap(list: NetEnemySnap[]) {
    this.socket.emit('e:snap', { list });
  }

  sendShots(list: NetShotMsg[]) {
    this.socket.emit('e:shots', { list });
  }

  sendDie(m: NetDieMsg) {
    this.socket.emit('e:die', m);
  }

  sendPkSpawn(m: { pid: string; kind: 'ammo' | 'health'; x: number; z: number }) {
    this.socket.emit('pk:spawn', m);
  }

  sendPkGone(pid: string) {
    this.socket.emit('pk:gone', { pid });
  }

  sendHit(
    i: number,
    d: number,
    h: boolean,
    boss: boolean,
    fx?: string,
    ix?: number,
    iy?: number,
    iz?: number,
    ox?: number,
    oy?: number,
    oz?: number,
    v?: number
  ) {
    this.socket.emit('p:hit', { i, d, h, boss, fx, ix, iy, iz, ox, oy, oz, v });
  }

  /** PvP: report a hit on another PLAYER (host validates & applies). */
  sendPlayerHit(tid: string, d: number, h: boolean, sx: number, sy: number, sz: number) {
    this.socket.emit('p:hit', { tid, d, h, sx, sy, sz });
  }

  /** Host → victim: apply validated PvP damage. */
  sendPkDmg(m: NetPkDmgMsg) {
    this.socket.emit('p:pkdmg', m);
  }

  /** Host → everyone: authoritative team score + match clock + scoreboard. */
  sendScore(m: NetScoreMsg) {
    this.socket.emit('e:score', m);
  }

  sendTake(pid: string) {
    this.socket.emit('p:take', { pid });
  }

  sendFire(x: number, y: number, z: number) {
    this.socket.emit('p:shot', { x, y, z });
  }

  sendDied(killer: string, killerId = '') {
    this.socket.emit('p:died', { killer, kid: killerId });
  }

  sendRespawn(x: number, z: number) {
    this.socket.emit('p:respawn', { x, z });
  }

  disconnect() {
    this.leave();
    this.engine = null;
    this.socket.disconnect();
  }
}
