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
}

export interface NetPkDmgMsg {
  tid: string;
  d: number;
  kn: string;
  sx: number;
  sy: number;
  sz: number;
}

export interface LobbyPlayer {
  id: string;
  name: string;
  host: boolean;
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
}

interface JoinAck {
  ok: boolean;
  error?: string;
  code?: string;
  id?: string;
  players?: LobbyPlayer[];
  started?: boolean;
  bots?: boolean;
}

export class NetClient {
  private socket: Socket;
  id = '';
  code = '';
  name = '';
  isHost = false;
  connected = false;

  // lobby-level callbacks (React)
  onLobby: (players: LobbyPlayer[], bots?: boolean) => void = () => undefined;
  onBots: (bots: boolean) => void = () => undefined;
  onPromoted: (isHost: boolean) => void = () => undefined;
  onStart: () => void = () => undefined;
  onDisbanded: () => void = () => undefined;

  private engine: NetEngineHandlers | null = null;
  private pendingJoin: ((ack: JoinAck) => void) | null = null;

  constructor() {
    this.socket = io('/?XTransformPort=3003', {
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
    this.socket.on('mp:players', (m: { players: LobbyPlayer[]; bots?: boolean }) => {
      this.onLobby(m.players, m.bots);
      if (typeof m.bots === 'boolean') this.onBots(m.bots);
    });
    this.socket.on('mp:bots', (m: { bots: boolean }) => this.onBots(!!m.bots));
    this.socket.on('mp:host', (m: { id: string }) => {
      this.isHost = m.id === this.id;
      this.onPromoted(this.isHost);
    });
    this.socket.on('mp:started', () => this.onStart());
    this.socket.on('mp:hostLeft', () => {
      this.onDisbanded();
      this.engine?.onHostLeft();
    });
    this.socket.on('mp:restart', () => this.engine?.onRestart());
    this.socket.on('mp:feed', (m: { text: string; head: boolean }) => {
      this.engine?.onFeed(m.text, m.head);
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

  create(name: string, bots = true): Promise<JoinAck> {
    return this.joinOp('mp:create', name, '', bots);
  }

  join(code: string, name: string): Promise<JoinAck> {
    return this.joinOp('mp:join', name, code);
  }

  private joinOp(ev: string, name: string, code: string, bots = true): Promise<JoinAck> {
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
      this.socket.emit(ev, { name, code, bots });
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
    iz?: number
  ) {
    this.socket.emit('p:hit', { i, d, h, boss, fx, ix, iy, iz });
  }

  /** PvP: report a hit on another PLAYER (host validates & applies). */
  sendPlayerHit(tid: string, d: number, h: boolean, sx: number, sy: number, sz: number) {
    this.socket.emit('p:hit', { tid, d, h, sx, sy, sz });
  }

  /** Host → victim: apply validated PvP damage. */
  sendPkDmg(m: NetPkDmgMsg) {
    this.socket.emit('p:pkdmg', m);
  }

  sendTake(pid: string) {
    this.socket.emit('p:take', { pid });
  }

  sendFire(x: number, y: number, z: number) {
    this.socket.emit('p:shot', { x, y, z });
  }

  sendDied(killer: string) {
    this.socket.emit('p:died', { killer });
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
