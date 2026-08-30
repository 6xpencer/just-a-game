/**
 * OPERATION SANDSTORM — multiplayer team match server.
 *
 * socket.io relay on port 3003 (reached via the Caddy gateway using
 * `/?XTransformPort=3003`). The server owns:
 *   - team rooms (RED vs BLUE) with 5-character join codes
 *   - match size 1v1 .. 10v10 (room capacity = teamSize * 2)
 *   - team choice + READY gating (host can only start when EVERYONE is ready)
 *   - relaying host-authoritative enemy snapshots / shots / deaths / pickups
 *   - aggregating player states at ~15 Hz
 *
 * It does NOT simulate the game — the hosting client does.
 */
import { Server } from 'socket.io';

// Web deploy: fixed 3003 behind the Caddy gateway (XTransformPort=3003).
// Desktop (Electron) build: overridden via GAME_SERVER_PORT so the packaged
// app never collides with common dev ports.
const PORT = Number(process.env.GAME_SERVER_PORT ?? 3003);

type Side = 'red' | 'blue';

interface Player {
  id: string;
  name: string;
  host: boolean;
  team: Side;
  ready: boolean;
  state: Record<string, unknown> | null;
}

interface Room {
  code: string;
  players: Map<string, Player>;
  started: boolean;
  /** AI bots enabled (default). When off, only humans fight. */
  bots: boolean;
  /** Players per side (1..10). */
  teamSize: number;
  /** Match time limit in seconds (default 10 min). */
  timeLimit: number;
}

const rooms = new Map<string, Room>();

const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function genCode(): string {
  for (let tries = 0; tries < 64; tries++) {
    let c = '';
    for (let i = 0; i < 5; i++) {
      c += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
    }
    if (!rooms.has(c)) return c;
  }
  return `S${Date.now() % 100000}`;
}

const cleanName = (n: unknown, fb: string): string => {
  if (typeof n !== 'string') return fb;
  const s = n.replace(/[^\w \-.]/g, '').trim().slice(0, 16);
  return s || fb;
};

const clampTeamSize = (v: unknown): number => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(10, Math.max(1, n)) : 2;
};

const clampTimeLimit = (v: unknown): number => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(3600, Math.max(60, n)) : 600;
};

function playersPayload(room: Room) {
  return {
    players: [...room.players.values()].map((p) => ({
      id: p.id,
      name: p.name,
      host: p.host,
      team: p.team,
      ready: p.ready,
    })),
    bots: room.bots,
    teamSize: room.teamSize,
    timeLimit: room.timeLimit,
    started: room.started,
  };
}

const io = new Server(PORT, { cors: { origin: '*' } });

io.on('connection', (socket) => {
  let room: Room | null = null;

  const inRoom = (): Room | null => (room && room.players.has(socket.id) ? room : null);
  const hostOf = (r: Room): Player | undefined =>
    [...r.players.values()].find((p) => p.host);

  function leaveRoom() {
    if (!room) return;
    const r = room;
    const me = r.players.get(socket.id);
    const wasHost = !!me?.host;
    room = null;
    r.players.delete(socket.id);
    socket.leave(r.code);

    if (r.players.size === 0) {
      rooms.delete(r.code);
      return;
    }

    if (!r.started) {
      // pre-game: migrate host if needed
      if (wasHost) {
        const next = [...r.players.values()][0];
        r.players.forEach((p) => (p.host = p.id === next.id));
        io.to(r.code).emit('mp:host', { id: next.id });
      }
      io.to(r.code).emit('mp:players', playersPayload(r));
    } else if (wasHost) {
      // the host ran the whole simulation — disband the session
      io.to(r.code).emit('mp:hostLeft', {});
    } else {
      io.to(r.code).emit('mp:players', playersPayload(r));
    }
  }

  // ------------------------------------------------------------ lobby

  socket.on('mp:create', (msg?: { name?: string; bots?: boolean; teamSize?: number; timeLimit?: number }) => {
    leaveRoom();
    const code = genCode();
    const r: Room = {
      code,
      players: new Map(),
      started: false,
      bots: msg?.bots !== false,
      teamSize: clampTeamSize(msg?.teamSize),
      timeLimit: clampTimeLimit(msg?.timeLimit),
    };
    rooms.set(code, r);
    r.players.set(socket.id, {
      id: socket.id,
      name: cleanName(msg?.name, 'Commander'),
      host: true,
      team: 'red',
      ready: false,
      state: null,
    });
    socket.join(code);
    room = r;
    socket.emit('mp:joined', {
      ok: true,
      code,
      id: socket.id,
      ...playersPayload(r),
    });
  });

  socket.on('mp:join', (msg?: { code?: string; name?: string }) => {
    leaveRoom();
    const c = typeof msg?.code === 'string' ? msg.code.trim().toUpperCase() : '';
    const r = rooms.get(c);
    if (!r) {
      socket.emit('mp:joined', { ok: false, error: 'SQUAD CODE NOT FOUND' });
      return;
    }
    const cap = r.teamSize * 2;
    if (r.players.size >= cap) {
      socket.emit('mp:joined', { ok: false, error: `MATCH FULL (${r.teamSize}v${r.teamSize})` });
      return;
    }
    // auto-assign the side with fewer players (re-balancing is free in lobby)
    const reds = [...r.players.values()].filter((p) => p.team === 'red').length;
    const blues = r.players.size - reds;
    const team: Side = reds <= blues ? 'red' : 'blue';
    r.players.set(socket.id, {
      id: socket.id,
      name: cleanName(msg?.name, 'Operator'),
      host: false,
      team,
      ready: false,
      state: null,
    });
    socket.join(c);
    room = r;
    socket.emit('mp:joined', {
      ok: true,
      code: c,
      id: socket.id,
      ...playersPayload(r),
    });
    io.to(c).emit('mp:players', playersPayload(r));
    // late join into a running operation drops straight into the fight
    if (r.started) {
      socket.emit('mp:started');
      io.to(c).emit('mp:feed', {
        text: `${cleanName(msg?.name, 'Operator')} joined the match`,
        head: false,
      });
    }
  });

  // lobby: pick a side — free choice, uneven teams are allowed
  socket.on('mp:team', (msg?: { team?: string }) => {
    const r = inRoom();
    if (!r || r.started) return;
    const p = r.players.get(socket.id);
    if (!p) return;
    p.team = msg?.team === 'blue' ? 'blue' : 'red';
    io.to(r.code).emit('mp:players', playersPayload(r));
  });

  // lobby: ready up — start requires EVERY player ready
  socket.on('mp:ready', (msg?: { ready?: boolean }) => {
    const r = inRoom();
    if (!r || r.started) return;
    const p = r.players.get(socket.id);
    if (!p) return;
    p.ready = !!msg?.ready;
    io.to(r.code).emit('mp:players', playersPayload(r));
  });

  socket.on('mp:start', () => {
    const r = inRoom();
    if (!r) return;
    const me = r.players.get(socket.id);
    if (!me?.host) return;
    const notReady = [...r.players.values()].filter((p) => !p.ready).length;
    if (notReady > 0) {
      socket.emit('mp:startError', {
        error: `CANNOT START — ${notReady} OPERATOR${notReady === 1 ? '' : 'S'} NOT READY`,
      });
      return;
    }
    r.started = true;
    socket.to(r.code).emit('mp:started');
  });

  socket.on('mp:restart', () => {
    const r = inRoom();
    if (!r) return;
    const me = r.players.get(socket.id);
    if (me?.host && r.started) socket.to(r.code).emit('mp:restart');
  });

  // host toggles the AI-bots option from the lobby
  socket.on('mp:bots', (msg?: { bots?: boolean }) => {
    const r = inRoom();
    if (!r) return;
    const me = r.players.get(socket.id);
    if (!me?.host || r.started) return;
    r.bots = !!msg?.bots;
    io.to(r.code).emit('mp:bots', { bots: r.bots });
  });

  // host sets the match time limit from the lobby (seconds)
  socket.on('mp:time', (msg?: { timeLimit?: number }) => {
    const r = inRoom();
    if (!r) return;
    const me = r.players.get(socket.id);
    if (!me?.host || r.started) return;
    r.timeLimit = clampTimeLimit(msg?.timeLimit);
    io.to(r.code).emit('mp:players', playersPayload(r));
  });

  // host sends everyone back to the lobby after a match ends
  socket.on('mp:end', () => {
    const r = inRoom();
    if (!r) return;
    const me = r.players.get(socket.id);
    if (!me?.host || !r.started) return;
    r.started = false;
    r.players.forEach((p) => (p.ready = false));
    io.to(r.code).emit('mp:ended', {});
    io.to(r.code).emit('mp:players', playersPayload(r));
  });

  socket.on('mp:leave', () => leaveRoom());
  socket.on('disconnect', () => leaveRoom());

  // ------------------------------------------------------------ relays

  socket.on('p:state', (s: unknown) => {
    const r = inRoom();
    if (!r) return;
    const p = r.players.get(socket.id);
    if (p && s && typeof s === 'object') p.state = s as Record<string, unknown>;
  });

  // host → clients: enemy snapshots / shot fx / deaths / pickups / scores
  const hostRelay = (ev: string) => {
    socket.on(ev, (m: unknown) => {
      const r = inRoom();
      if (!r) return;
      const me = r.players.get(socket.id);
      if (me?.host) socket.to(r.code).emit(ev, m);
    });
  };
  hostRelay('e:snap');
  hostRelay('e:shots');
  hostRelay('e:die');
  hostRelay('e:score');
  hostRelay('pk:spawn');
  hostRelay('pk:gone');
  hostRelay('p:pkdmg');

  // clients → host: hit reports + pickup requests
  socket.on('p:hit', (m: unknown) => {
    const r = inRoom();
    if (!r) return;
    const me = r.players.get(socket.id);
    const host = hostOf(r);
    if (me && host && host.id !== socket.id) {
      io.to(host.id).emit('e:hitReport', { ...(m as object), by: socket.id, byName: me.name });
    }
  });
  socket.on('p:take', (m: unknown) => {
    const r = inRoom();
    if (!r) return;
    const host = hostOf(r);
    if (host && host.id !== socket.id) io.to(host.id).emit('e:takeReq', m);
  });

  // everyone → others
  socket.on('p:shot', (m: unknown) => {
    const r = inRoom();
    if (r) socket.to(r.code).emit('p:shot', m);
  });

  // a player died: kill feed + PvP team scoring (killer credited by id)
  socket.on('p:died', (m: { killer?: string; kid?: string }) => {
    const r = inRoom();
    if (!r) return;
    const me = r.players.get(socket.id);
    if (me) {
      socket.to(r.code).emit('mp:feed', {
        text: `${me.name} [${me.team.toUpperCase()}] was killed by ${cleanName(m?.killer, 'hostiles')}`,
        head: false,
      });
      if (m?.kid) io.to(r.code).emit('mp:pkill', { kid: m.kid, vn: me.name });
    }
  });
});

// aggregated player-state broadcast (~15 Hz)
setInterval(() => {
  for (const r of rooms.values()) {
    if (!r.started || r.players.size < 2) continue;
    const list = [...r.players.values()]
      .filter((p) => p.state)
      .map((p) => ({ id: p.id, n: p.name, host: p.host, ...(p.state as object) }));
    if (list.length) io.to(r.code).emit('mp:ps', { list });
  }
}, 66);

console.log(`[game-server] team match relay listening on :${PORT}`);
