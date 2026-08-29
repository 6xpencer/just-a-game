'use client';

/**
 * OPERATION SANDSTORM — React shell.
 * Mounts the three.js engine and renders a CoD MW-style HUD:
 * compass strip, minimap, kill feed, boss bar, damage indicators,
 * start / pause / death screens.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Game,
  type DeathStats,
  type GamePhase,
  type HudSnapshot,
  type RadarDot,
} from '@/game/engine';

interface FeedItem {
  id: number;
  text: string;
  head: boolean;
}
interface DmgMark {
  id: number;
  angle: number;
}
interface Pip {
  id: number;
  angle: number;
  big: boolean;
}
interface Msg {
  id: number;
  text: string;
  sub: string;
}

const COMPASS_PX = 3;
const RADAR_RANGE = 50;

let uid = 1;
const nextId = () => uid++;

function fmtTime(t: number): string {
  const m = Math.floor(t / 60);
  const s = Math.floor(t % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

const COMPASS_LABELS: Record<number, string> = {
  0: 'N', 45: 'NE', 90: 'E', 135: 'SE', 180: 'S', 225: 'SW', 270: 'W', 315: 'NW',
};

// ------------------------------------------------------------------ compass

function Compass({ hud, pips }: { hud: HudSnapshot; pips: Pip[] }) {
  const yaw = hud.yawDeg;
  const ticks: { deg: number; label?: string; major: boolean }[] = [];
  for (let d = 0; d < 360; d += 15) {
    ticks.push({ deg: d, label: COMPASS_LABELS[d], major: d % 45 === 0 });
  }
  return (
    <div className="relative h-12 w-[420px] max-w-[80vw] overflow-hidden">
      <div className="absolute inset-0 bg-gradient-to-r from-transparent via-black/45 to-transparent [mask-image:none]" />
      {ticks.map((t) => {
        const diff = ((t.deg - yaw + 540) % 360) - 180;
        if (Math.abs(diff) > 64) return null;
        const x = 210 + diff * COMPASS_PX;
        return (
          <div
            key={t.deg}
            className="absolute top-0 flex flex-col items-center"
            style={{ left: x, transform: 'translateX(-50%)', opacity: 1 - Math.abs(diff) / 80 }}
          >
            {t.label ? (
              <span className="text-[13px] font-bold tracking-widest text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.9)]">
                {t.label}
              </span>
            ) : (
              <div className={`w-px ${t.major ? 'h-3 bg-white/80' : 'h-2 bg-white/40'}`} />
            )}
            {t.major && !t.label ? <div className="mt-0.5 h-1 w-1 rounded-full bg-white/50" /> : null}
          </div>
        );
      })}
      {pips.map((p) => {
        const diff = ((p.angle - yaw + 540) % 360) - 180;
        if (Math.abs(diff) > 64) return null;
        const x = 210 + diff * COMPASS_PX;
        return (
          <div
            key={p.id}
            className="absolute bottom-1 h-2 w-2 rounded-full"
            style={{
              left: x,
              transform: 'translateX(-50%)',
              background: p.big ? '#ff5a3c' : '#ffb03a',
              boxShadow: '0 0 6px rgba(255,90,60,0.9)',
            }}
          />
        );
      })}
      {/* center marker */}
      <div className="absolute left-1/2 top-0 h-5 w-0.5 -translate-x-1/2 bg-white shadow-[0_0_4px_rgba(0,0,0,0.8)]" />
      <div className="absolute left-1/2 top-5 h-2 w-2 -translate-x-1/2 rotate-45 border-b-2 border-r-2 border-white" />
    </div>
  );
}

// ------------------------------------------------------------------ minimap

function Minimap({ hud }: { hud: HudSnapshot }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv) return;
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    const S = 150;
    const c = S / 2;
    const scale = (S / 2 - 8) / RADAR_RANGE;
    ctx.clearRect(0, 0, S, S);

    // background
    ctx.save();
    ctx.beginPath();
    ctx.arc(c, c, c - 2, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(10,14,8,0.72)';
    ctx.fill();
    ctx.clip();

    // grid
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.lineWidth = 1;
    for (let g = -2; g <= 2; g++) {
      const off = g * 20 * scale;
      ctx.beginPath();
      ctx.moveTo(c + off, 0);
      ctx.lineTo(c + off, S);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, c + off);
      ctx.lineTo(S, c + off);
      ctx.stroke();
    }

    const dotColor: Record<RadarDot['kind'], string> = {
      grunt: '#ff4d3d',
      heavy: '#ff8c1a',
      sniper: '#ff2d78',
      boss: '#ff3b1f',
      ammo: '#e8c74a',
      health: '#4fd06a',
    };

    for (const d of hud.radar) {
      const x = c + d.dx * scale;
      const y = c + d.dz * scale;
      const isBoss = d.kind === 'boss';
      const isItem = d.kind === 'ammo' || d.kind === 'health';
      const clampedX = Math.max(6, Math.min(S - 6, x));
      const clampedY = Math.max(6, Math.min(S - 6, y));
      ctx.beginPath();
      if (isBoss) {
        ctx.arc(clampedX, clampedY, 6, 0, Math.PI * 2);
        ctx.fillStyle = dotColor[d.kind];
        ctx.fill();
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      } else if (isItem) {
        ctx.rect(clampedX - 3, clampedY - 3, 6, 6);
        ctx.fillStyle = dotColor[d.kind];
        ctx.fill();
      } else {
        ctx.arc(clampedX, clampedY, 3.2, 0, Math.PI * 2);
        ctx.fillStyle = dotColor[d.kind];
        ctx.fill();
      }
    }

    // player arrow
    ctx.translate(c, c);
    ctx.rotate((hud.yawDeg * Math.PI) / 180);
    ctx.beginPath();
    ctx.moveTo(0, -7);
    ctx.lineTo(5, 6);
    ctx.lineTo(0, 3);
    ctx.lineTo(-5, 6);
    ctx.closePath();
    ctx.fillStyle = '#eaf6ff';
    ctx.fill();
    ctx.restore();

    // rim
    ctx.beginPath();
    ctx.arc(c, c, c - 2, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // N marker
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.font = 'bold 10px monospace';
    ctx.textAlign = 'center';
    ctx.fillText('N', c, 10);
  }, [hud]);

  return <canvas ref={canvasRef} width={150} height={150} className="drop-shadow-[0_2px_8px_rgba(0,0,0,0.6)]" />;
}

// ---------------------------------------------------------------- crosshair

function Crosshair({ hud }: { hud: HudSnapshot }) {
  if (hud.ads || hud.sprint) return null;
  const gap = Math.max(3, Math.min(40, hud.crosshairGap));
  const line = 'absolute bg-white/90 shadow-[0_0_2px_rgba(0,0,0,0.9)]';
  return (
    <div className="pointer-events-none absolute left-1/2 top-1/2 h-10 w-10 -translate-x-1/2 -translate-y-1/2">
      <div className={line} style={{ left: '50%', top: `${10 - gap}px`, width: 2, height: 8, transform: 'translateX(-50%)' }} />
      <div className={line} style={{ left: '50%', top: `${18 + gap}px`, width: 2, height: 8, transform: 'translateX(-50%)' }} />
      <div className={line} style={{ top: '50%', left: `${10 - gap}px`, height: 2, width: 8, transform: 'translateY(-50%)' }} />
      <div className={line} style={{ top: '50%', left: `${18 + gap}px`, height: 2, width: 8, transform: 'translateY(-50%)' }} />
      <div className="absolute left-1/2 top-1/2 h-[3px] w-[3px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/95 shadow-[0_0_2px_rgba(0,0,0,0.9)]" />
    </div>
  );
}

function Hitmarker({ marker }: { marker: { id: number; head: boolean; kill: boolean } | null }) {
  if (!marker) return null;
  const color = marker.kill ? '#ff4a3d' : '#ffffff';
  const arm = (rot: number) => (
    <div
      className="absolute left-1/2 top-1/2 h-[2px] w-3.5 origin-left"
      style={{ background: color, transform: `rotate(${rot}deg) translate(6px, -1px)` }}
    />
  );
  return (
    <div key={marker.id} className="hitmarker-anim pointer-events-none absolute left-1/2 top-1/2 h-10 w-10 -translate-x-1/2 -translate-y-1/2">
      {arm(45)}
      {arm(135)}
      {arm(225)}
      {arm(315)}
    </div>
  );
}

// ------------------------------------------------------------------- shell

export default function GameShell() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const gameRef = useRef<Game | null>(null);
  const mountedRef = useRef(true);

  const [phase, setPhase] = useState<GamePhase>('menu');
  const [hud, setHud] = useState<HudSnapshot | null>(null);
  const [feed, setFeed] = useState<FeedItem[]>([]);
  const [marker, setMarker] = useState<{ id: number; head: boolean; kill: boolean } | null>(null);
  const [dmgMarks, setDmgMarks] = useState<DmgMark[]>([]);
  const [pips, setPips] = useState<Pip[]>([]);
  const [msg, setMsg] = useState<Msg | null>(null);
  const [deathStats, setDeathStats] = useState<DeathStats | null>(null);
  const [best, setBest] = useState(0);
  const [sens, setSens] = useState(1);
  const [muted, setMuted] = useState(false);

  useEffect(() => {
    mountedRef.current = true;
    const el = containerRef.current;
    if (!el) return;

    const game = new Game(el, {
      onHud: (h) => {
        if (mountedRef.current) setHud(h);
      },
      onPhase: (p) => {
        if (mountedRef.current) setPhase(p);
      },
      onHitmarker: (head, kill) => {
        if (!mountedRef.current) return;
        const m = { id: nextId(), head, kill };
        setMarker(m);
        window.setTimeout(() => {
          if (mountedRef.current) setMarker((cur) => (cur && cur.id === m.id ? null : cur));
        }, 240);
      },
      onKillFeed: (text, head) => {
        if (!mountedRef.current) return;
        const item = { id: nextId(), text, head };
        setFeed((f) => [item, ...f].slice(0, 5));
        window.setTimeout(() => {
          if (mountedRef.current) setFeed((f) => f.filter((x) => x.id !== item.id));
        }, 5200);
      },
      onDamageFrom: (angleDeg) => {
        if (!mountedRef.current) return;
        const m = { id: nextId(), angle: angleDeg };
        setDmgMarks((cur) => [...cur.slice(-5), m]);
        window.setTimeout(() => {
          if (mountedRef.current) setDmgMarks((cur) => cur.filter((x) => x.id !== m.id));
        }, 1100);
      },
      onFirePing: (angleDeg, big) => {
        if (!mountedRef.current) return;
        const p = { id: nextId(), angle: angleDeg, big };
        setPips((cur) => [...cur.slice(-10), p]);
        window.setTimeout(() => {
          if (mountedRef.current) setPips((cur) => cur.filter((x) => x.id !== p.id));
        }, 1600);
      },
      onCenterMsg: (text, sub) => {
        if (!mountedRef.current) return;
        const m = { id: nextId(), text, sub };
        setMsg(m);
        window.setTimeout(() => {
          if (mountedRef.current) setMsg((cur) => (cur && cur.id === m.id ? null : cur));
        }, 3000);
      },
      onDeathStats: (s) => {
        if (mountedRef.current) {
          setDeathStats(s);
          setBest(s.best);
        }
      },
    });
    gameRef.current = game;
    (window as unknown as { __sandstorm?: Game }).__sandstorm = game;
    const bestTimer = window.setTimeout(() => {
      if (!mountedRef.current) return;
      try {
        setBest(Number(localStorage.getItem('sandstorm_best') ?? '0') || 0);
      } catch {
        /* ignore */
      }
    }, 0);

    return () => {
      mountedRef.current = false;
      window.clearTimeout(bestTimer);
      delete (window as unknown as { __sandstorm?: Game }).__sandstorm;
      game.dispose();
      gameRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (gameRef.current) gameRef.current.sensitivity = sens;
  }, [sens]);

  const handleDeploy = useCallback(() => {
    setDeathStats(null);
    gameRef.current?.startGame();
  }, []);

  const handleResume = useCallback(() => gameRef.current?.resume(), []);
  const handleRestart = useCallback(() => {
    setDeathStats(null);
    gameRef.current?.restart();
  }, []);

  const toggleMute = useCallback(() => {
    if (gameRef.current) setMuted(gameRef.current.toggleMute());
  }, []);

  // prune stale pips periodically
  useEffect(() => {
    const iv = window.setInterval(() => setPips((cur) => cur.slice(-6)), 2000);
    return () => window.clearInterval(iv);
  }, []);

  const playing = phase === 'playing';
  const hp = hud?.hp ?? 100;

  return (
    <div className="fixed inset-0 select-none overflow-hidden bg-black font-mono">
      <div ref={containerRef} className="absolute inset-0" />

      {/* ================================ HUD ================================ */}
      {playing && hud && (
        <div className="pointer-events-none absolute inset-0 text-white">
          {/* compass */}
          <div className="absolute left-1/2 top-3 -translate-x-1/2">
            <Compass hud={hud} pips={pips} />
            {hud.bossActive && (
              <div className="mx-auto mt-1 w-[340px] max-w-[70vw]">
                <div className="mb-0.5 flex items-center justify-between text-[10px] tracking-[0.25em] text-red-300">
                  <span>{hud.bossName}</span>
                  <span>{Math.ceil((hud.bossHp / hud.bossMaxHp) * 100)}%</span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-sm border border-red-500/50 bg-black/60">
                  <div
                    className="h-full bg-gradient-to-r from-red-700 to-red-400 transition-[width] duration-150"
                    style={{ width: `${(hud.bossHp / hud.bossMaxHp) * 100}%` }}
                  />
                </div>
              </div>
            )}
          </div>

          {/* score panel top-left */}
          <div className="absolute left-4 top-4 rounded-sm border border-white/10 bg-black/40 px-3 py-2 backdrop-blur-[2px]">
            <div className="text-[10px] tracking-[0.3em] text-white/60">SCORE</div>
            <div className="text-2xl font-bold leading-none tracking-wider">{hud.score.toLocaleString()}</div>
            <div className="mt-1 flex gap-3 text-[11px] text-white/75">
              <span>KILLS {hud.kills}</span>
              <span>TIME {fmtTime(hud.timeAlive)}</span>
            </div>
            <div className="mt-0.5 text-[10px] tracking-[0.2em] text-amber-300/90">
              THREAT LV.{hud.threatLevel} · HOSTILES {hud.enemiesAlive}
            </div>
          </div>

          {/* kill feed top-right */}
          <div className="absolute right-4 top-4 flex w-[300px] flex-col items-end gap-1">
            {feed.map((f) => (
              <div
                key={f.id}
                className={`rounded-sm border px-2 py-1 text-[11px] tracking-wide backdrop-blur-[2px] ${
                  f.head
                    ? 'border-amber-400/40 bg-amber-950/50 text-amber-200'
                    : 'border-white/10 bg-black/40 text-white/85'
                }`}
              >
                {f.head ? <span className="mr-1 font-bold">[HS]</span> : null}
                {f.text}
              </div>
            ))}
          </div>

          {/* minimap + health bottom-left */}
          <div className="absolute bottom-4 left-4 flex flex-col gap-2">
            <Minimap hud={hud} />
            <div className="w-[150px]">
              <div className="mb-1 flex justify-between text-[10px] tracking-[0.25em] text-white/70">
                <span>HEALTH</span>
                <span className={hp < 35 ? 'text-red-400' : ''}>{hp}</span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-sm border border-white/20 bg-black/50">
                <div
                  className={`h-full transition-[width] duration-200 ${
                    hp < 35 ? 'bg-red-500' : 'bg-white/90'
                  }`}
                  style={{ width: `${hp}%` }}
                />
              </div>
            </div>
          </div>

          {/* ammo bottom-right */}
          <div className="absolute bottom-4 right-5 text-right">
            <div className="text-[11px] tracking-[0.3em] text-white/60">M4A1 · AUTO · 5.56</div>
            <div className="flex items-end justify-end gap-2 leading-none">
              <span
                className={`text-5xl font-bold tabular-nums ${
                  hud.ammo === 0 ? 'text-red-500' : hud.lowAmmo ? 'text-amber-300' : 'text-white'
                }`}
              >
                {hud.ammo}
              </span>
              <span className="pb-1 text-2xl font-light text-white/50">|</span>
              <span className={`pb-1 text-2xl tabular-nums ${hud.reserve === 0 ? 'text-red-400' : 'text-white/80'}`}>
                {hud.reserve}
              </span>
            </div>
            {hud.reloading ? (
              <div className="ml-auto mt-1 h-1 w-36 overflow-hidden rounded-sm bg-white/20">
                <div className="h-full bg-amber-300" style={{ width: `${hud.reloadPct * 100}%` }} />
              </div>
            ) : (
              <div className="mt-1 text-[10px] tracking-[0.2em] text-white/40">
                {hud.ammo === 0 ? 'PRESS R TO RELOAD' : 'RMB FIRE · LMB AIM'}
              </div>
            )}
          </div>

          {/* crosshair + hitmarker */}
          <Crosshair hud={hud} />
          <Hitmarker marker={marker} />

          {/* damage vignette */}
          <div
            className="absolute inset-0 transition-opacity duration-150"
            style={{
              opacity: Math.max(hud.hurtFlash * 0.75, hud.lowHp ? 0.35 : 0),
              background:
                'radial-gradient(ellipse at center, rgba(255,0,0,0) 45%, rgba(180,0,0,0.55) 100%)',
            }}
          />

          {/* directional damage indicators */}
          {dmgMarks.map((d) => (
            <div
              key={d.id}
              className="absolute left-1/2 top-1/2 h-[220px] w-[220px] -translate-x-1/2 -translate-y-1/2"
              style={{ transform: `translate(-50%,-50%) rotate(${d.angle}deg)` }}
            >
              <div
                className="absolute left-1/2 top-0 h-5 w-16 -translate-x-1/2 dmg-fade"
                style={{
                  background:
                    'radial-gradient(ellipse at 50% 100%, rgba(255,60,40,0.95), rgba(255,60,40,0) 70%)',
                  clipPath: 'polygon(15% 100%, 50% 0, 85% 100%)',
                }}
              />
            </div>
          ))}

          {/* center messages */}
          {msg && (msg.text || msg.sub) && (
            <div key={msg.id} className="msg-anim absolute left-1/2 top-[24%] -translate-x-1/2 text-center">
              <div className="text-xl font-bold tracking-[0.35em] text-white drop-shadow-[0_2px_6px_rgba(0,0,0,0.9)]">
                {msg.text}
              </div>
              {msg.sub ? (
                <div className="mt-1 text-xs tracking-[0.2em] text-amber-200/90">{msg.sub}</div>
              ) : null}
            </div>
          )}

          {muted && (
            <div className="absolute bottom-4 left-1/2 -translate-x-1/2 text-[10px] tracking-[0.3em] text-white/40">
              AUDIO MUTED (M)
            </div>
          )}
        </div>
      )}

      {/* ============================ START MENU ============================ */}
      {phase === 'menu' && (
        <div className="absolute inset-0 flex items-center justify-center bg-[radial-gradient(ellipse_at_center,rgba(60,50,30,0.88),rgba(8,8,6,0.97))]">
          <div className="w-[560px] max-w-[92vw] rounded-lg border border-white/10 bg-black/55 p-8 text-white shadow-2xl backdrop-blur">
            <div className="text-[11px] tracking-[0.5em] text-amber-300/90">TASK FORCE 141 // TRAINING SERVER</div>
            <h1 className="mt-2 text-4xl font-black tracking-[0.12em] drop-shadow-lg">
              OPERATION <span className="text-amber-300">SANDSTORM</span>
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-white/70">
              Open-world desert survival. Permanent daylight. Hostile patrols respawn — sometimes.
              Random ammo drops from kills. Bosses escalate the fight, and every death introduces
              a new enemy variant. How long can you hold the zone?
            </p>

            <div className="mt-5 grid grid-cols-2 gap-x-6 gap-y-1.5 rounded-md border border-white/10 bg-white/[0.04] p-4 text-[12px]">
              <span className="text-white/50">MOVE</span><span className="font-bold">W A S D</span>
              <span className="text-white/50">JUMP</span><span className="font-bold">SPACE</span>
              <span className="text-white/50">SPRINT / CROUCH</span><span className="font-bold">SHIFT / C</span>
              <span className="text-white/50">FIRE (FULL-AUTO)</span><span className="font-bold text-amber-300">RIGHT MOUSE</span>
              <span className="text-white/50">AIM DOWN SIGHTS</span><span className="font-bold text-amber-300">LEFT MOUSE</span>
              <span className="text-white/50">RELOAD</span><span className="font-bold">R</span>
              <span className="text-white/50">PAUSE / MUTE</span><span className="font-bold">ESC / M</span>
            </div>

            <div className="mt-6 flex items-center justify-between">
              <div className="text-xs text-white/50">
                BEST SCORE <span className="ml-1 text-base font-bold text-white">{best.toLocaleString()}</span>
              </div>
              <Button
                onClick={handleDeploy}
                className="h-12 min-h-[44px] cursor-pointer bg-amber-400 px-10 text-base font-bold tracking-[0.25em] text-black hover:bg-amber-300"
              >
                DEPLOY
              </Button>
            </div>
            <div className="mt-3 text-[10px] tracking-widest text-white/35">
              DESKTOP + MOUSE REQUIRED · CLICK DEPLOY TO LOCK CURSOR
            </div>
          </div>
        </div>
      )}

      {/* ============================= PAUSED ============================= */}
      {phase === 'paused' && (
        <div className="absolute inset-0 flex items-center justify-center bg-black/70 backdrop-blur-sm">
          <div className="w-[420px] max-w-[92vw] rounded-lg border border-white/10 bg-black/70 p-7 text-white shadow-2xl">
            <h2 className="text-center text-2xl font-bold tracking-[0.4em]">PAUSED</h2>
            {hud && (
              <div className="mt-4 grid grid-cols-3 gap-2 text-center text-xs text-white/70">
                <div><div className="text-lg font-bold text-white">{hud.score}</div>SCORE</div>
                <div><div className="text-lg font-bold text-white">{hud.kills}</div>KILLS</div>
                <div><div className="text-lg font-bold text-white">{fmtTime(hud.timeAlive)}</div>TIME</div>
              </div>
            )}
            <div className="mt-5">
              <div className="mb-1 flex justify-between text-[11px] tracking-[0.2em] text-white/60">
                <span>MOUSE SENSITIVITY</span>
                <span>{sens.toFixed(2)}</span>
              </div>
              <input
                type="range"
                min={0.3}
                max={2}
                step={0.05}
                value={sens}
                onChange={(e) => setSens(Number(e.target.value))}
                className="h-2 w-full cursor-pointer accent-amber-400"
                aria-label="Mouse sensitivity"
              />
            </div>
            <div className="mt-6 flex flex-col gap-3">
              <Button
                onClick={handleResume}
                className="h-11 min-h-[44px] cursor-pointer bg-amber-400 font-bold tracking-[0.25em] text-black hover:bg-amber-300"
              >
                RESUME
              </Button>
              <div className="flex gap-3">
                <Button
                  variant="outline"
                  onClick={handleRestart}
                  className="h-11 min-h-[44px] flex-1 cursor-pointer border-white/20 bg-transparent font-bold tracking-widest text-white hover:bg-white/10"
                >
                  RESTART
                </Button>
                <Button
                  variant="outline"
                  onClick={toggleMute}
                  className="h-11 min-h-[44px] flex-1 cursor-pointer border-white/20 bg-transparent font-bold tracking-widest text-white hover:bg-white/10"
                >
                  {muted ? 'UNMUTE' : 'MUTE'}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ============================== DEAD ============================== */}
      {phase === 'dead' && (
        <div className="absolute inset-0 flex items-center justify-center bg-[radial-gradient(ellipse_at_center,rgba(90,0,0,0.6),rgba(5,0,0,0.95))]">
          <div className="w-[520px] max-w-[92vw] rounded-lg border border-red-500/20 bg-black/70 p-8 text-center text-white shadow-2xl">
            <div className="text-[11px] tracking-[0.5em] text-red-400/90">K.I.A.</div>
            <h2 className="mt-2 text-4xl font-black tracking-[0.15em] text-red-100 drop-shadow-lg">
              YOU WERE KILLED
            </h2>
            <div className="mt-1 text-sm text-white/60">
              Eliminated by <span className="font-bold text-red-300">{deathStats?.killedBy ?? 'OpFor'}</span>
            </div>

            <div className="mt-6 grid grid-cols-2 gap-3 text-left sm:grid-cols-4">
              <div className="rounded border border-white/10 bg-white/[0.04] p-3">
                <div className="text-xl font-bold">{deathStats?.score.toLocaleString() ?? '—'}</div>
                <div className="text-[10px] tracking-[0.2em] text-white/50">SCORE</div>
              </div>
              <div className="rounded border border-white/10 bg-white/[0.04] p-3">
                <div className="text-xl font-bold">{deathStats?.kills ?? '—'}</div>
                <div className="text-[10px] tracking-[0.2em] text-white/50">KILLS</div>
              </div>
              <div className="rounded border border-white/10 bg-white/[0.04] p-3">
                <div className="text-xl font-bold">{deathStats ? fmtTime(deathStats.timeAlive) : '—'}</div>
                <div className="text-[10px] tracking-[0.2em] text-white/50">SURVIVED</div>
              </div>
              <div className="rounded border border-white/10 bg-white/[0.04] p-3">
                <div className="text-xl font-bold">{deathStats?.bossKills ?? '—'}</div>
                <div className="text-[10px] tracking-[0.2em] text-white/50">BOSSES</div>
              </div>
            </div>

            <div className="mt-3 text-xs text-amber-300/80">
              NEW HOSTILE VARIANTS HAVE BREACHED THE ZONE. BEST: {best.toLocaleString()}
            </div>

            <Button
              onClick={handleRestart}
              className="mt-6 h-12 min-h-[44px] w-full cursor-pointer bg-red-600 px-10 text-base font-bold tracking-[0.3em] text-white hover:bg-red-500"
            >
              REDEPLOY
            </Button>
          </div>
        </div>
      )}

      <style jsx global>{`
        .hitmarker-anim {
          animation: hm-pop 0.22s ease-out forwards;
        }
        @keyframes hm-pop {
          0% { transform: translate(-50%, -50%) scale(1.5); opacity: 0; }
          30% { opacity: 1; }
          100% { transform: translate(-50%, -50%) scale(0.9); opacity: 0; }
        }
        .msg-anim {
          animation: msg-in 0.35s ease-out;
        }
        @keyframes msg-in {
          from { transform: translate(-50%, 8px); opacity: 0; }
          to { transform: translate(-50%, 0); opacity: 1; }
        }
        .dmg-fade {
          animation: dmg-out 1.1s ease-out forwards;
        }
        @keyframes dmg-out {
          from { opacity: 0.95; }
          to { opacity: 0; }
        }
      `}</style>
    </div>
  );
}
