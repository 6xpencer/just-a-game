/**
 * OPERATION SANDSTORM — multiplayer squad server.
 *
 * socket.io relay on port 3003 (reached via the Caddy gateway using
 * `/?XTransformPort=3003`). The server owns:
 *   - squad rooms with 5-character join codes
 *   - lobby membership + host promotion
 *   - relaying host-authoritative enemy snapshots / shots / deaths / pickups
 *   - aggregating player states at ~15 Hz
 *
 * It does NOT simulate the game — the hosting client does.
 */
import { Server } from 'socket.io';

const PORT = 3003;
const MAX_PLAYERS = 4;

interface Player {
  id: string;
  name: string;
  host: boolean;
  state: Record<string, unknown> | null;
}

interface Room {
  code: string;
  players: Map<string, Player>;
  started: boolean;
  /** AI bots enabled (default). When off, the match is PvP. */
  bots: boolean;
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

function playersPayload(room: Room) {
  return {
    players: [...room.players.values()].map((p) => ({
      id: p.id,
      name: p.name,
      host: p.host,
    })),
    bots: room.bots,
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

  socket.on('mp:create', (msg?: { name?: string; bots?: boolean }) => {
    leaveRoom();
    const code = genCode();
    const r: Room = { code, players: new Map(), started: false, bots: msg?.bots !== false };
    rooms.set(code, r);
    r.players.set(socket.id, {
      id: socket.id,
      name: cleanName(msg?.name, 'Commander'),
      host: true,
      state: null,
    });
    socket.join(code);
    room = r;
    socket.emit('mp:joined', {
      ok: true,
      code,
      id: socket.id,
      players: playersPayload(r).players,
      bots: r.bots,
      started: false,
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
    if (r.players.size >= MAX_PLAYERS) {
      socket.emit('mp:joined', { ok: false, error: 'SQUAD IS FULL (MAX 4)' });
      return;
    }
    r.players.set(socket.id, {
      id: socket.id,
      name: cleanName(msg?.name, 'Operator'),
      host: false,
      state: null,
    });
    socket.join(c);
    room = r;
    socket.emit('mp:joined', {
      ok: true,
      code: c,
      id: socket.id,
      players: playersPayload(r).players,
      bots: r.bots,
      started: r.started,
    });
    io.to(c).emit('mp:players', playersPayload(r));
    // late join into a running operation drops straight into the fight
    if (r.started) socket.emit('mp:started');
  });

  socket.on('mp:start', () => {
    const r = inRoom();
    if (!r) return;
    const me = r.players.get(socket.id);
    if (!me?.host) return;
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

  socket.on('mp:leave', () => leaveRoom());
  socket.on('disconnect', () => leaveRoom());

  // ------------------------------------------------------------ relays

  socket.on('p:state', (s: unknown) => {
    const r = inRoom();
    if (!r) return;
    const p = r.players.get(socket.id);
    if (p && s && typeof s === 'object') p.state = s as Record<string, unknown>;
  });

  // host → clients: enemy snapshots / shot fx / deaths / pickups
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
  socket.on('p:died', (m: { killer?: string }) => {
    const r = inRoom();
    if (!r) return;
    const me = r.players.get(socket.id);
    if (me) {
      socket.to(r.code).emit('mp:feed', {
        text: `${me.name} was killed by ${cleanName(m?.killer, 'hostiles')}`,
        head: false,
      });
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

console.log(`[game-server] squad relay listening on :${PORT}`);
