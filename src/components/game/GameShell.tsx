'use client';

/**
 * OPERATION SANDSTORM — React shell.
 * Mounts the three.js engine and renders a CoD MW-style HUD:
 * compass strip, minimap, kill feed, boss bar, damage indicators,
 * start / pause / death screens.
 */
import { useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Game,
  DEFAULT_SETTINGS,
  type DeathStats,
  type GamePhase,
  type GameSettings,
  type HudSnapshot,
  type MatchResult,
  type PadPos,
  type QualityPreset,
  type RadarDot,
  type TeamSide,
} from '@/game/engine';
import { WEAPON_SPECS, type WeaponSpec } from '@/game/weapon';
import type { SoundEngine } from '@/game/audio';
import { NetClient, type LobbyPlayer, type ScoreRow, type TeamSize } from '@/game/net';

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

const MATCH_LENGTHS = [
  { s: 300, label: '5 MIN' },
  { s: 600, label: '10 MIN' },
  { s: 900, label: '15 MIN' },
];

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
      ally: '#57d977',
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
  // color-coded: white = body hit · amber = headshot · red = kill
  const color = marker.kill ? '#ff4a3d' : marker.head ? '#ffc83d' : '#ffffff';
  const arm = (rot: number) => (
    <div
      className="absolute left-1/2 top-1/2 origin-left"
      style={{
        background: color,
        height: marker.kill ? 3 : 2.5,
        width: marker.kill ? 26 : 20,
        boxShadow: `0 0 6px ${color}`,
        transform: `rotate(${rot}deg) translate(${marker.kill ? 8 : 7}px, -50%)`,
      }}
    />
  );
  return (
    <div
      key={marker.id}
      className="hitmarker-anim pointer-events-none absolute left-1/2 top-1/2 h-16 w-16 -translate-x-1/2 -translate-y-1/2"
    >
      {arm(45)}
      {arm(135)}
      {arm(225)}
      {arm(315)}
      {marker.kill && (
        <div
          className="kill-ring absolute left-1/2 top-1/2 h-14 w-14 rounded-full border-2"
          style={{ borderColor: color, boxShadow: `0 0 12px ${color}` }}
        />
      )}
    </div>
  );
}

/** CoD-style center-screen kill confirmation below the crosshair:
 *  "+150 ELIMINATED — OPFOR GRUNT" (+ headshot / boss variants). */
function KillConfirm({
  kc,
}: {
  kc: { id: number; name: string; points: number; head: boolean; boss: boolean } | null;
}) {
  if (!kc) return null;
  const border = kc.boss
    ? 'border-red-400/60 bg-red-950/55'
    : kc.head
      ? 'border-amber-400/60 bg-amber-950/50'
      : 'border-white/25 bg-black/55';
  const label = kc.boss ? 'HIGH-VALUE TARGET ELIMINATED' : 'ELIMINATED';
  return (
    <div
      key={kc.id}
      className="killconfirm-anim pointer-events-none absolute left-1/2 top-[59%] flex -translate-x-1/2 flex-col items-center gap-1.5"
    >
      <div className={`flex items-center gap-3 rounded-md border px-5 py-2 backdrop-blur-[2px] ${border}`}>
        <span className="text-2xl font-black tabular-nums text-amber-300 drop-shadow-[0_0_8px_rgba(255,180,40,0.5)]">
          +{kc.points}
        </span>
        <span className="text-sm font-bold tracking-[0.3em] text-white">{label}</span>
        <span className="max-w-[220px] truncate text-sm font-bold tracking-wider text-red-300">
          {kc.name}
        </span>
      </div>
      {kc.head && (
        <div className="text-[11px] font-bold tracking-[0.4em] text-amber-300 drop-shadow-[0_0_6px_rgba(255,180,40,0.6)]">
          HEADSHOT BONUS
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------- touch controls

/** Round hold/tap button for coarse-pointer play (CoD Mobile style). */
function TouchBtn({
  label,
  size,
  onDown,
  onUp,
  tone = 'default',
  className = '',
  style,
  inert = false,
}: {
  label: ReactNode;
  size: number;
  onDown?: () => void;
  onUp?: () => void;
  tone?: 'default' | 'fire' | 'ads' | 'active';
  className?: string;
  style?: CSSProperties;
  /** layout-editor mode: purely visual — never captures pointers */
  inert?: boolean;
}) {
  const [held, setHeld] = useState(false);
  const toneCls =
    tone === 'fire'
      ? held
        ? 'border-red-400 bg-red-500/45 text-white'
        : 'border-red-400/60 bg-black/45 text-red-200'
      : tone === 'ads'
        ? held
          ? 'border-amber-300 bg-amber-400/40 text-white'
          : 'border-amber-300/60 bg-black/45 text-amber-200'
        : held || tone === 'active'
          ? 'border-white/70 bg-white/25 text-white'
          : 'border-white/35 bg-black/45 text-white/85';
  return (
    <button
      type="button"
      style={{ width: size, height: size, touchAction: 'none', ...style }}
      className={`flex select-none items-center justify-center rounded-full border-2 font-bold tracking-widest backdrop-blur-[2px] transition-colors ${
        inert ? 'pointer-events-none' : 'pointer-events-auto'
      } ${toneCls} ${className}`}
      {...(inert
        ? {}
        : {
            onPointerDown: (e: ReactPointerEvent) => {
              e.preventDefault();
              try {
                e.currentTarget.setPointerCapture(e.pointerId);
              } catch {
                /* ignore */
              }
              setHeld(true);
              onDown?.();
            },
            onPointerUp: () => {
              if (!held) return;
              setHeld(false);
              onUp?.();
            },
            onPointerCancel: () => {
              if (!held) return;
              setHeld(false);
              onUp?.();
            },
          })}
      onContextMenu={(e) => e.preventDefault()}
    >
      {label}
    </button>
  );
}

/** Analog movement stick (left thumb). Percent-anchored, scalable base, floating knob. */
function TouchStick({
  game,
  size = 128,
  opacity = 1,
  style,
}: {
  game?: Game;
  size?: number;
  opacity?: number;
  style?: CSSProperties;
}) {
  const baseRef = useRef<HTMLDivElement | null>(null);
  const pidRef = useRef<number | null>(null);
  const [knob, setKnob] = useState({ x: 0, y: 0 });
  const knobW = Math.round(54 * (size / 128));

  const apply = (e: ReactPointerEvent) => {
    const el = baseRef.current;
    if (!el || !game) return;
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    let dx = e.clientX - cx;
    let dy = e.clientY - cy;
    const max = r.width / 2;
    const d = Math.hypot(dx, dy);
    if (d > max) {
      dx = (dx / d) * max;
      dy = (dy / d) * max;
    }
    setKnob({ x: dx, y: dy });
    game.setMoveAxis(dx / max, -dy / max); // screen-down = backward
  };

  const end = (e: ReactPointerEvent) => {
    if (pidRef.current !== e.pointerId) return;
    pidRef.current = null;
    setKnob({ x: 0, y: 0 });
    game?.setMoveAxis(0, 0);
  };

  return (
    <div
      ref={baseRef}
      className="pointer-events-auto absolute select-none rounded-full border-2 border-white/25 bg-black/30 backdrop-blur-[1px]"
      style={{ width: size, height: size, opacity, touchAction: 'none', ...style }}
      onPointerDown={(e) => {
        e.preventDefault();
        pidRef.current = e.pointerId;
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          /* ignore */
        }
        apply(e);
      }}
      onPointerMove={(e) => {
        if (pidRef.current === e.pointerId) apply(e);
      }}
      onPointerUp={end}
      onPointerCancel={end}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div
        className="absolute rounded-full border-2 border-white/70 bg-white/25"
        style={{
          width: knobW,
          height: knobW,
          left: size / 2 - knobW / 2 + knob.x,
          top: size / 2 - knobW / 2 + knob.y,
        }}
      />
      <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-[9px] tracking-[0.3em] text-white/35">
        MOVE
      </div>
    </div>
  );
}

/** Right-half drag surface for camera look (right thumb). */
function TouchLook({ game }: { game: Game }) {
  const pidRef = useRef<number | null>(null);
  const last = useRef({ x: 0, y: 0 });
  return (
    <div
      className="pointer-events-auto absolute bottom-0 right-0 top-0 w-[58%] select-none"
      style={{ touchAction: 'none' }}
      onPointerDown={(e) => {
        e.preventDefault();
        pidRef.current = e.pointerId;
        last.current = { x: e.clientX, y: e.clientY };
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          /* ignore */
        }
      }}
      onPointerMove={(e) => {
        if (pidRef.current !== e.pointerId) return;
        const dx = e.clientX - last.current.x;
        const dy = e.clientY - last.current.y;
        last.current = { x: e.clientX, y: e.clientY };
        game.addLook(dx, dy);
      }}
      onPointerUp={(e) => {
        if (pidRef.current === e.pointerId) pidRef.current = null;
      }}
      onPointerCancel={(e) => {
        if (pidRef.current === e.pointerId) pidRef.current = null;
      }}
      onContextMenu={(e) => e.preventDefault()}
    />
  );
}

// ------------------------------------------------------------ pad layout

/** Every draggable control on the touch pad. */
type ControlId =
  | 'stick'
  | 'fire'
  | 'ads'
  | 'jump'
  | 'crouch'
  | 'reload'
  | 'slots'
  | 'sprint'
  | 'fireLeft'
  | 'pause'
  | 'scoreboard';

/** Default pad layout — percent anchors of each control's CENTER
 *  (tuned on an 844x390 landscape phone reference). */
const PAD_DEFAULTS: Record<ControlId, PadPos> = {
  stick: { x: 9.7, y: 79 },
  fire: { x: 93, y: 83.3 },
  ads: { x: 82.8, y: 84.4 },
  jump: { x: 94.1, y: 61 },
  crouch: { x: 86, y: 65.1 },
  reload: { x: 78.3, y: 69 },
  slots: { x: 89, y: 44.4 },
  sprint: { x: 5.6, y: 52.6 },
  fireLeft: { x: 5.9, y: 34.4 },
  pause: { x: 96.4, y: 7.7 },
  scoreboard: { x: 90.8, y: 7.7 },
};

/** Base button diameters before btnScale is applied. */
const PAD_SIZES: Record<ControlId, number> = {
  stick: 128,
  fire: 86,
  ads: 62,
  jump: 56,
  crouch: 56,
  reload: 50,
  slots: 42,
  sprint: 54,
  fireLeft: 60,
  pause: 40,
  scoreboard: 40,
};

const clampPct = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));

/** Layout-editor drag wrapper — percent-anchored, captures the pointer and
 *  reports the new percent position while dragging (CoD Mobile style). */
function DragAnchor({
  pos,
  onMove,
  children,
}: {
  pos: PadPos;
  onMove: (x: number, y: number) => void;
  children: ReactNode;
}) {
  const drag = useRef<{ pid: number; sx: number; sy: number; ox: number; oy: number } | null>(null);
  const down = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    drag.current = { pid: e.pointerId, sx: e.clientX, sy: e.clientY, ox: pos.x, oy: pos.y };
  };
  const move = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.pid !== e.pointerId) return;
    const nx = d.ox + ((e.clientX - d.sx) / window.innerWidth) * 100;
    const ny = d.oy + ((e.clientY - d.sy) / window.innerHeight) * 100;
    onMove(clampPct(nx, 4, 96), clampPct(ny, 5, 95));
  };
  const up = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (drag.current?.pid === e.pointerId) drag.current = null;
  };
  return (
    <div
      className="pointer-events-auto absolute cursor-move rounded-2xl outline-2 outline-dashed outline-amber-300/70"
      style={{ left: `${pos.x}%`, top: `${pos.y}%`, transform: 'translate(-50%, -50%)', touchAction: 'none' }}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onContextMenu={(e) => e.preventDefault()}
    >
      {children}
    </div>
  );
}

const SLOT_DEFS: Array<{ i: number; label: string }> = [
  { i: 0, label: '1' },
  { i: 1, label: '2' },
  { i: 2, label: '3' },
];

/** Full touch control pad: stick, look area, fire/aim/move buttons.
 *  Every control is percent-anchored (movable via the layout editor),
 *  scalable via btnScale and translucent via btnOpacity. */
function TouchControls({
  game,
  hud,
  layout = {},
  btnScale = 1,
  btnOpacity = 0.9,
  editing = false,
  onMove,
}: {
  game?: Game;
  hud?: HudSnapshot;
  layout?: Record<string, PadPos>;
  btnScale?: number;
  btnOpacity?: number;
  editing?: boolean;
  onMove?: (id: ControlId, x: number, y: number) => void;
}) {
  const [crouched, setCrouched] = useState(false);
  const pos = (id: ControlId): PadPos => layout[id] ?? PAD_DEFAULTS[id];
  const sz = (id: ControlId) => Math.round(PAD_SIZES[id] * btnScale);
  const place = (id: ControlId): CSSProperties => {
    const p = pos(id);
    return { left: `${p.x}%`, top: `${p.y}%`, transform: 'translate(-50%, -50%)' };
  };

  // gameplay actions per control (edit mode never calls these)
  const actions: Partial<Record<ControlId, { onDown?: () => void; onUp?: () => void }>> = {
    fire: { onDown: () => game?.setFireHeld(true), onUp: () => game?.setFireHeld(false) },
    fireLeft: { onDown: () => game?.setFireHeld(true), onUp: () => game?.setFireHeld(false) },
    ads: { onDown: () => game?.setAdsHeld(true), onUp: () => game?.setAdsHeld(false) },
    jump: { onDown: () => game?.queueJump() },
    crouch: {
      onDown: () => {
        const next = !crouched;
        setCrouched(next);
        game?.setCrouch(next);
      },
    },
    reload: { onDown: () => game?.queueReload() },
    sprint: { onDown: () => game?.setSprint(true), onUp: () => game?.setSprint(false) },
    pause: { onDown: () => game?.pauseGame() },
    scoreboard: { onDown: () => game?.setScoreboard(true), onUp: () => game?.setScoreboard(false) },
  };

  const btnMeta: Array<{
    id: ControlId;
    label: ReactNode;
    tone: 'default' | 'fire' | 'ads' | 'active';
    cls?: string;
  }> = [
    { id: 'fire', label: <span className="text-sm">FIRE</span>, tone: 'fire' },
    { id: 'ads', label: <span className="text-xs">ADS</span>, tone: 'ads' },
    { id: 'jump', label: <span className="text-xs">JUMP</span>, tone: 'default' },
    { id: 'crouch', label: <span className="text-xs">CROUCH</span>, tone: crouched ? 'active' : 'default', cls: '!text-[9px]' },
    { id: 'reload', label: <span className="text-xs">R</span>, tone: 'default' },
    { id: 'sprint', label: <span className="text-[10px]">SPRINT</span>, tone: 'default', cls: '!text-[8px]' },
    { id: 'fireLeft', label: <span className="text-[10px]">FIRE</span>, tone: 'fire' },
    { id: 'pause', label: <span className="text-[10px]">II</span>, tone: 'default' },
    { id: 'scoreboard', label: <span className="text-[9px]">TAB</span>, tone: 'default', cls: '!text-[8px]' },
  ];

  // ------------------------------------------------------- layout editor
  if (editing) {
    const knobW = Math.round(54 * (sz('stick') / 128));
    return (
      <div className="absolute inset-0" style={{ touchAction: 'none' }}>
        {btnMeta.map((m) => (
          <DragAnchor
            key={m.id}
            pos={pos(m.id)}
            onMove={(x, y) => onMove?.(m.id, x, y)}
          >
            <TouchBtn inert size={sz(m.id)} tone={m.tone} label={m.label} className={m.cls ?? ''} />
          </DragAnchor>
        ))}
        {/* movement stick (editor lookalike, whole base is draggable) */}
        <DragAnchor pos={pos('stick')} onMove={(x, y) => onMove?.('stick', x, y)}>
          <div
            className="pointer-events-none relative flex items-center justify-center rounded-full border-2 border-white/25 bg-black/30"
            style={{ width: sz('stick'), height: sz('stick'), opacity: btnOpacity }}
          >
            <div
              className="absolute left-1/2 top-1/2 rounded-full border-2 border-white/70 bg-white/25"
              style={{ width: knobW, height: knobW, transform: 'translate(-50%, -50%)' }}
            />
            <span className="text-[9px] tracking-[0.3em] text-white/35">MOVE</span>
          </div>
        </DragAnchor>
        {/* weapon slots — one draggable group */}
        <DragAnchor pos={pos('slots')} onMove={(x, y) => onMove?.('slots', x, y)}>
          <div className="pointer-events-none flex gap-2" style={{ opacity: btnOpacity }}>
            {SLOT_DEFS.map((sl) => (
              <TouchBtn
                key={sl.i}
                inert
                size={sz('slots')}
                label={<span className="text-[11px]">{sl.label}</span>}
              />
            ))}
          </div>
        </DragAnchor>
      </div>
    );
  }

  // ---------------------------------------------------------- play mode
  return (
    <div className="absolute inset-0" style={{ touchAction: 'none' }}>
      <TouchLook game={game!} />
      <TouchStick game={game} size={sz('stick')} opacity={btnOpacity} style={place('stick')} />

      {btnMeta.map((m) => (
        <TouchBtn
          key={m.id}
          label={m.label}
          size={sz(m.id)}
          tone={m.tone}
          className={`absolute ${m.cls ?? ''}`}
          style={{ ...place(m.id), opacity: btnOpacity }}
          onDown={actions[m.id]?.onDown}
          onUp={actions[m.id]?.onUp}
        />
      ))}

      {/* weapon slots (moved as one group) */}
      <div className="pointer-events-auto absolute flex gap-2" style={{ ...place('slots'), opacity: btnOpacity }}>
        {SLOT_DEFS.map((sl) => (
          <TouchBtn
            key={sl.i}
            size={sz('slots')}
            tone={hud?.weaponSlot === sl.i ? 'active' : 'default'}
            label={<span className="text-[11px]">{sl.label}</span>}
            onDown={() => game?.selectSlot(sl.i)}
          />
        ))}
      </div>
    </div>
  );
}

// ------------------------------------------------------------- ADS reticle

/** Clean red-dot reticle drawn over the world while aiming (the 3D sight
 *  tube is see-through — this guarantees a visible aiming point). */
function AdsReticle({ hud }: { hud: HudSnapshot }) {
  if (hud.scoped || hud.adsT <= 0.3 || hud.melee) return null;
  const opacity = Math.min(1, (hud.adsT - 0.3) / 0.35);
  return (
    <div
      className="pointer-events-none absolute left-1/2 top-1/2 h-20 w-20 -translate-x-1/2 -translate-y-1/2"
      style={{ opacity }}
    >
      <div className="absolute inset-0 rounded-full border border-red-400/30" />
      <div className="absolute left-1/2 top-1/2 h-[3px] w-[3px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-red-500 shadow-[0_0_7px_rgba(255,60,40,0.95)]" />
      <div className="absolute left-0 top-1/2 h-px w-3 -translate-y-1/2 bg-red-400/60" />
      <div className="absolute right-0 top-1/2 h-px w-3 -translate-y-1/2 bg-red-400/60" />
      <div className="absolute left-1/2 top-0 h-3 w-px -translate-x-1/2 bg-red-400/60" />
      <div className="absolute bottom-0 left-1/2 h-3 w-px -translate-x-1/2 bg-red-400/60" />
    </div>
  );
}

/** Full-screen sniper scope: circular mask + crosshair + mil dots. */
function ScopeOverlay({ hud }: { hud: HudSnapshot }) {
  if (!hud.scoped) return null;
  const opacity = Math.min(1, (hud.adsT - 0.6) / 0.25);
  return (
    <div className="pointer-events-none absolute inset-0" style={{ opacity }}>
      <div
        className="absolute inset-0"
        style={{
          background:
            'radial-gradient(circle at 50% 50%, rgba(0,0,0,0) 0px, rgba(0,0,0,0) 36vh, rgba(2,3,2,0.98) 37vh)',
        }}
      />
      {/* ring edge */}
      <div
        className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-black/90"
        style={{ width: '74vh', height: '74vh' }}
      />
      {/* crosshair */}
      <div className="absolute left-0 top-1/2 h-px w-full bg-black/70" />
      <div className="absolute left-1/2 top-0 h-full w-px bg-black/70" />
      {/* mil dots */}
      {[-120, -80, -40, 40, 80, 120].map((o) => (
        <div key={`v${o}`} className="absolute left-1/2 top-1/2 h-[3px] w-[3px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-black/80" style={{ transform: `translate(-50%, calc(-50% + ${o}px))` }} />
      ))}
      {[-120, -80, -40, 40, 80, 120].map((o) => (
        <div key={`h${o}`} className="absolute left-1/2 top-1/2 h-[3px] w-[3px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-black/80" style={{ transform: `translate(calc(-50% + ${o}px), -50%)` }} />
      ))}
      {/* center chevron */}
      <div className="absolute left-1/2 top-1/2 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rotate-45 border-t-2 border-r-2 border-red-600/90" />
    </div>
  );
}

// --------------------------------------------------------------- loadout UI

function StatBar({ label, value, max, unit }: { label: string; value: number; max: number; unit?: string }) {
  const pct = Math.max(4, Math.min(100, (value / max) * 100));
  return (
    <div>
      <div className="flex justify-between text-[9px] tracking-[0.2em] text-white/45">
        <span>{label}</span>
        <span className="text-white/75">
          {value}
          {unit ?? ''}
        </span>
      </div>
      <div className="mt-0.5 h-1 w-full overflow-hidden rounded-sm bg-white/10">
        <div className="h-full bg-amber-400/80" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

function WeaponCard({
  spec,
  selected,
  onPick,
}: {
  spec: WeaponSpec;
  selected: boolean;
  onPick: () => void;
}) {
  const effectColor =
    spec.effect === 'burn'
      ? 'text-orange-300 border-orange-400/40 bg-orange-950/40'
      : spec.effect === 'explosive'
        ? 'text-red-300 border-red-400/40 bg-red-950/40'
        : spec.effect === 'pierce'
          ? 'text-sky-300 border-sky-400/40 bg-sky-950/40'
          : 'text-white/50 border-white/10 bg-white/[0.04]';
  return (
    <button
      type="button"
      onClick={onPick}
      className={`cursor-pointer rounded-md border p-3 text-left transition-colors ${
        selected
          ? 'border-amber-400 bg-amber-400/10 shadow-[0_0_18px_rgba(251,191,36,0.15)]'
          : 'border-white/10 bg-white/[0.03] hover:border-white/30 hover:bg-white/[0.06]'
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className={`text-[13px] font-black tracking-wider ${selected ? 'text-amber-200' : 'text-white'}`}>
            {spec.name}
          </div>
          <div className="text-[9px] tracking-[0.25em] text-white/40">{spec.cls}</div>
        </div>
        <span className={`rounded border px-1.5 py-0.5 text-[9px] font-bold tracking-widest ${effectColor}`}>
          {spec.mode.toUpperCase()}
        </span>
      </div>
      <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1">
        <StatBar label="DAMAGE" value={spec.damage} max={130} />
        <StatBar label="RPM" value={spec.rpm} max={950} />
        <StatBar label="MAG" value={spec.magSize} max={100} />
        <StatBar label="RANGE" value={Math.round(spec.zoom * 3)} max={180} />
      </div>
      <div className="mt-2 text-[10px] leading-snug text-white/55">{spec.effectDesc}</div>
    </button>
  );
}

function LoadoutPicker({
  selectedId,
  onPick,
  compact,
}: {
  selectedId: string;
  onPick: (id: string) => void;
  compact?: boolean;
}) {
  if (compact) {
    return (
      <div className="grid grid-cols-4 gap-1.5">
        {WEAPON_SPECS.map((w) => (
          <button
            key={w.id}
            type="button"
            onClick={() => onPick(w.id)}
            className={`cursor-pointer rounded border px-1 py-1.5 text-[9px] font-bold tracking-wider transition-colors ${
              selectedId === w.id
                ? 'border-amber-400 bg-amber-400/15 text-amber-200'
                : 'border-white/10 bg-black/40 text-white/55 hover:border-white/30 hover:text-white'
            }`}
            title={`${w.cls} — ${w.effectDesc}`}
          >
            {w.name.split(' ')[0]}
          </button>
        ))}
      </div>
    );
  }
  return (
    <div className="grid gap-2.5 sm:grid-cols-2">
      {WEAPON_SPECS.map((w) => (
        <WeaponCard key={w.id} spec={w} selected={selectedId === w.id} onPick={() => onPick(w.id)} />
      ))}
    </div>
  );
}

// --------------------------------------------------------------- scoreboard

/** One team column of the kill scoreboard (TAB overlay + match results). */
function ScoreTeamColumn({
  side,
  rows,
  myId,
}: {
  side: TeamSide;
  rows: ScoreRow[];
  myId?: string;
}) {
  const sorted = rows
    .filter((r) => r.team === side)
    .sort((a, b) => b.kills - a.kills || a.deaths - b.deaths || a.name.localeCompare(b.name));
  const accent = side === 'red' ? 'text-red-300' : 'text-sky-300';
  const bar = side === 'red' ? 'border-red-500/40' : 'border-sky-500/40';
  return (
    <div className={`flex-1 rounded-md border ${bar} bg-black/45 p-3`}>
      <div className={`mb-2 flex items-center justify-between text-[11px] font-black tracking-[0.3em] ${accent}`}>
        <span>{side.toUpperCase()} TEAM</span>
        <span className="tabular-nums text-white/60">{rows.filter((r) => r.team === side).reduce((s, r) => s + r.kills, 0)} KILLS</span>
      </div>
      <div className="mb-1 flex justify-between text-[9px] tracking-[0.25em] text-white/35">
        <span>OPERATOR</span>
        <span>
          <span className="mr-2 inline-block w-5 text-center">K</span>
          <span className="inline-block w-5 text-center">D</span>
        </span>
      </div>
      {sorted.length === 0 && (
        <div className="py-2 text-center text-[10px] tracking-widest text-white/30">NO OPERATORS</div>
      )}
      {sorted.map((r) => (
        <div
          key={r.id}
          className={`flex items-center justify-between border-b border-white/5 py-1 text-[12px] last:border-0 ${
            r.alive ? '' : 'opacity-40'
          }`}
        >
          <span className="truncate pr-2 font-bold tracking-wider text-white/90">
            {r.host ? <span className="mr-1 text-amber-300">★</span> : null}
            {r.name}
            {!r.alive ? <span className="ml-1.5 text-[8px] tracking-widest text-red-400/80">K.I.A.</span> : null}
            {r.bot ? <span className="ml-1.5 text-[8px] tracking-widest text-white/40">[BOT]</span> : null}
            {r.id === myId ? <span className="ml-1.5 text-[9px] tracking-widest text-emerald-300">(YOU)</span> : null}
          </span>
          <span className="tabular-nums text-white/80">
            <span className="mr-2 inline-block w-5 text-center font-bold">{r.kills}</span>
            <span className="inline-block w-5 text-center text-white/50">{r.deaths}</span>
          </span>
        </div>
      ))}
    </div>
  );
}

/** Hold-TAB team scoreboard (like every arena shooter). */
function TabScoreboard({ hud, myId }: { hud: HudSnapshot; myId?: string }) {
  if (!hud.teamMode || !hud.scoreboardOpen) return null;
  return (
    <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-black/60 backdrop-blur-[2px]">
      <div className="w-[780px] max-w-[94vw] rounded-lg border border-white/15 bg-black/70 p-5 text-white shadow-2xl">
        <div className="flex items-center justify-between">
          <div>
            <div className="text-[10px] tracking-[0.4em] text-amber-300/90">TEAM DEATHMATCH</div>
            <div className="text-lg font-black tracking-[0.25em]">SQUAD {hud.squadCode}</div>
          </div>
          <div className="flex items-center gap-4">
            <div className="text-right">
              <div className="text-[9px] tracking-[0.3em] text-white/40">TIME LEFT</div>
              <div
                className={`text-xl font-black tabular-nums leading-none ${
                  hud.matchTime >= 0 && hud.matchTime <= 30 ? 'text-red-400' : 'text-white'
                }`}
              >
                {hud.matchTime >= 0 ? fmtTime(hud.matchTime) : '—'}
              </div>
            </div>
            <div className="text-center">
              <div className="text-[9px] tracking-[0.3em] text-white/40">SCORE</div>
              <div className="text-xl font-black tabular-nums leading-none">
                <span className="text-red-300">{hud.teamRed}</span>
                <span className="mx-1.5 text-white/40">:</span>
                <span className="text-sky-300">{hud.teamBlue}</span>
              </div>
            </div>
          </div>
        </div>
        <div className="mt-4 flex gap-3">
          <ScoreTeamColumn side="red" rows={hud.board} myId={myId} />
          <ScoreTeamColumn side="blue" rows={hud.board} myId={myId} />
        </div>
        <div className="mt-3 text-center text-[9px] tracking-[0.3em] text-white/35">
          RELEASE TAB TO RETURN TO THE FIGHT
        </div>
      </div>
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
  const [killConf, setKillConf] = useState<{
    id: number;
    name: string;
    points: number;
    head: boolean;
    boss: boolean;
  } | null>(null);
  const [dmgMarks, setDmgMarks] = useState<DmgMark[]>([]);
  const [pips, setPips] = useState<Pip[]>([]);
  const [msg, setMsg] = useState<Msg | null>(null);
  const [deathStats, setDeathStats] = useState<DeathStats | null>(null);
  const [best, setBest] = useState(0);
  const [muted, setMuted] = useState(false);
  const [isTouchDevice, setIsTouchDevice] = useState(false);
  /** True inside the packaged Electron desktop app (preload injects the flag). */
  const [isDesktopApp, setIsDesktopApp] = useState(false);
  const [portrait, setPortrait] = useState(false);
  const [matchEnd, setMatchEnd] = useState<MatchResult | null>(null);

  // settings (persisted + live-applied to the engine)
  const [settings, setSettings] = useState<GameSettings>(DEFAULT_SETTINGS);
  const [settingsOpen, setSettingsOpen] = useState(false);

  // pause → quit-to-menu confirmation
  const [quitAsk, setQuitAsk] = useState(false);

  // control-layout editor (CoD Mobile style drag & drop)
  const [layoutEdit, setLayoutEdit] = useState(false);
  const [draftLayout, setDraftLayout] = useState<Record<string, PadPos>>({});
  const [draftScale, setDraftScale] = useState(1);
  const [draftOpacity, setDraftOpacity] = useState(0.9);

  // loadout selection (persisted)
  const [loadoutId, setLoadoutId] = useState('m4a1');

  // multiplayer lobby state
  const netRef = useRef<NetClient | null>(null);
  const isHostRef = useRef(false);
  const [screen, setScreen] = useState<'menu' | 'mp' | 'lobby' | 'loadout'>('menu');
  const [callsign, setCallsign] = useState(() => {
    try {
      const saved = localStorage.getItem('sandstorm_callsign');
      if (saved && saved.trim()) return saved;
    } catch {
      /* ssr / storage unavailable */
    }
    return `Operator-${Math.floor(100 + Math.random() * 900)}`;
  });
  const [joinCode, setJoinCode] = useState('');
  const [roomCode, setRoomCode] = useState('');
  const [lobbyPlayers, setLobbyPlayers] = useState<LobbyPlayer[]>([]);
  const [isHost, setIsHost] = useState(false);
  const [mpError, setMpError] = useState('');
  const [mpBusy, setMpBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [bots, setBots] = useState(true);
  const botsRef = useRef(true);
  const [teamSize, setTeamSize] = useState<TeamSize>(2);
  const teamSizeRef = useRef<TeamSize>(2);
  const [matchLen, setMatchLen] = useState(600); // match time limit (seconds)
  const matchLenRef = useRef(600);

  useEffect(() => {
    mountedRef.current = true;
    const el = containerRef.current;
    if (!el) return;

    const game = new Game(el, {
      onHud: (h) => {
        if (mountedRef.current) setHud(h);
      },
      onPhase: (p) => {
        if (!mountedRef.current) return;
        setPhase(p);
        if (p === 'playing') setMatchEnd(null);
      },
      onMatchEnd: (r) => {
        if (mountedRef.current) setMatchEnd(r);
      },
      onHitmarker: (head, kill) => {
        if (!mountedRef.current) return;
        const m = { id: nextId(), head, kill };
        setMarker(m);
        window.setTimeout(() => {
          if (mountedRef.current) setMarker((cur) => (cur && cur.id === m.id ? null : cur));
        }, 430);
      },
      onKillConfirm: (info) => {
        if (!mountedRef.current) return;
        const k = { id: nextId(), ...info };
        setKillConf(k);
        window.setTimeout(() => {
          if (mountedRef.current) setKillConf((cur) => (cur && cur.id === k.id ? null : cur));
        }, 1800);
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
    (window as unknown as { __sandstormSnd?: SoundEngine }).__sandstormSnd = game.sound;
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
      delete (window as unknown as { __sandstormSnd?: SoundEngine }).__sandstormSnd;
      netRef.current?.disconnect();
      netRef.current = null;
      game.dispose();
      gameRef.current = null;
    };
  }, []);

  useEffect(() => {
    // load persisted settings + callsign + loadout once on mount
    try {
      const raw = localStorage.getItem('sandstorm_settings_v1');
      if (raw) setSettings({ ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<GameSettings>) });
      const cs = localStorage.getItem('sandstorm_callsign');
      if (cs && cs.trim()) setCallsign(cs);
      const lo = localStorage.getItem('sandstorm_loadout');
      if (lo && WEAPON_SPECS.some((w) => w.id === lo)) setLoadoutId(lo);
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    // browsers only allow audio after a user gesture — the FIRST click/keypress
    // anywhere boots the AudioContext and starts the eerie menu ambience bed
    // (deploying later swaps it for the battlefield bed)
    const prime = () => gameRef.current?.primeMenuAudio();
    window.addEventListener('pointerdown', prime, { capture: true, once: true });
    window.addEventListener('keydown', prime, { capture: true, once: true });
    return () => {
      window.removeEventListener('pointerdown', prime, { capture: true });
      window.removeEventListener('keydown', prime, { capture: true });
    };
  }, []);

  useEffect(() => {
    // touch / mobile detection → enable the on-screen control pad + lighter graphics
    const coarse =
      typeof window !== 'undefined' &&
      (window.matchMedia('(pointer: coarse)').matches ||
        /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent));
    setIsTouchDevice(coarse);
    // Electron preload injects __DESKTOP__ before any page script runs
    setIsDesktopApp(typeof window !== 'undefined' && '__DESKTOP__' in window);
    if (coarse) {
      gameRef.current?.enableTouchMode();
      try {
        if (!localStorage.getItem('sandstorm_settings_v1')) {
          // first run on a phone/tablet: lighter default graphics for smooth FPS
          setSettings((s) => ({ ...s, quality: 'low', renderDistance: Math.min(s.renderDistance, 150) }));
        }
      } catch {
        /* ignore */
      }
    }
    const pq = window.matchMedia('(orientation: portrait)');
    const upd = () => setPortrait(pq.matches);
    upd();
    pq.addEventListener('change', upd);
    return () => pq.removeEventListener('change', upd);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem('sandstorm_settings_v1', JSON.stringify(settings));
    } catch {
      /* ignore */
    }
    gameRef.current?.applySettings(settings);
  }, [settings]);

  useEffect(() => {
    try {
      localStorage.setItem('sandstorm_callsign', callsign.trim());
    } catch {
      /* ignore */
    }
  }, [callsign]);

  const updateSetting = useCallback(<K extends keyof GameSettings>(k: K, v: GameSettings[K]) => {
    setSettings((s) => ({ ...s, [k]: v }));
  }, []);

  // ------------------------------------------- control layout editor fns

  const openLayoutEditor = useCallback(() => {
    setDraftLayout({ ...settings.layout });
    setDraftScale(settings.btnScale);
    setDraftOpacity(settings.btnOpacity);
    setSettingsOpen(false);
    setLayoutEdit(true);
  }, [settings]);

  const moveDraft = useCallback((id: string, x: number, y: number) => {
    setDraftLayout((d) => ({ ...d, [id]: { x, y } }));
  }, []);

  const saveLayout = useCallback(() => {
    setSettings((s) => ({ ...s, layout: draftLayout, btnScale: draftScale, btnOpacity: draftOpacity }));
    setLayoutEdit(false);
  }, [draftLayout, draftScale, draftOpacity]);

  const resetLayout = useCallback(() => {
    setDraftLayout({});
    setDraftScale(1);
    setDraftOpacity(0.9);
  }, []);

  const applyBots = useCallback((b: boolean) => {
    botsRef.current = b;
    setBots(b);
  }, []);

  const applyTeamSize = useCallback((n: TeamSize) => {
    teamSizeRef.current = n;
    setTeamSize(n);
  }, []);

  const applyMatchLen = useCallback((s: number) => {
    matchLenRef.current = s;
    setMatchLen(s);
  }, []);

  const pickLoadout = useCallback((id: string) => {
    setLoadoutId(id);
    try {
      localStorage.setItem('sandstorm_loadout', id);
    } catch {
      /* ignore */
    }
    gameRef.current?.setPrimary(id);
  }, []);

  const handleDeploy = useCallback(() => {
    setDeathStats(null);
    setScreen('loadout'); // every deploy starts at the gun rack
  }, []);

  const handleArmUp = useCallback(() => {
    setDeathStats(null);
    gameRef.current?.setPrimary(loadoutId);
    gameRef.current?.startGame();
  }, [loadoutId]);

  const handleResume = useCallback(() => gameRef.current?.resume(), []);

  /** Pause → "QUIT TO MENU" confirmed — end the run, back to the main menu. */
  const handleQuitToMenu = useCallback(() => {
    setQuitAsk(false);
    setDeathStats(null);
    netRef.current?.disconnect();
    netRef.current = null;
    gameRef.current?.leaveToMenu();
    setScreen('menu');
  }, []);

  const handleRestart = useCallback(() => {
    setDeathStats(null);
    gameRef.current?.setPrimary(loadoutId);
    gameRef.current?.restart();
    if (isHostRef.current) netRef.current?.requestRestart();
  }, [loadoutId]);

  const toggleMute = useCallback(() => {
    if (gameRef.current) setMuted(gameRef.current.toggleMute());
  }, []);

  // ------------------------------------------------------- multiplayer UI

  // live refs + derived lobby values (used by net callbacks and the lobby UI)
  const lobbyPlayersRef = useRef<LobbyPlayer[]>([]);
  useEffect(() => {
    lobbyPlayersRef.current = lobbyPlayers;
  }, [lobbyPlayers]);
  const me: LobbyPlayer | null =
    lobbyPlayers.find((p) => p.id === netRef.current?.id) ?? null;
  const meTeam: TeamSide = me?.team ?? 'red';
  const iAmReady = !!me?.ready;
  // the host may start only when EVERY operator in the room is ready
  const allReady = lobbyPlayers.length > 0 && lobbyPlayers.every((p) => p.ready);
  const notReadyCount = lobbyPlayers.filter((p) => !p.ready).length;
  const redPlayers = lobbyPlayers.filter((p) => p.team === 'red');
  const bluePlayers = lobbyPlayers.filter((p) => p.team === 'blue');
  const roomCapacity = teamSize * 2;

  const attachNetHandlers = useCallback(
    (net: NetClient) => {
      net.onLobby = (players, botsFlag, ts, tl) => {
        if (mountedRef.current) {
          setLobbyPlayers(players);
          if (typeof ts === 'number') applyTeamSize(Math.min(10, Math.max(1, ts)) as TeamSize);
          if (typeof tl === 'number') applyMatchLen(tl);
        }
        if (typeof botsFlag === 'boolean') applyBots(botsFlag);
      };
      net.onBots = (b) => {
        if (mountedRef.current) applyBots(b);
      };
      net.onPromoted = (h) => {
        isHostRef.current = h;
        if (mountedRef.current) setIsHost(h);
      };
      net.onStart = () => {
        const g = gameRef.current;
        const n = netRef.current;
        if (g && n) {
          const roster = lobbyPlayersRef.current;
          g.startMultiplayer(n, isHostRef.current ? 'host' : 'client', {
            bots: botsRef.current,
            teamSize: teamSizeRef.current,
            team: roster.find((p) => p.id === n.id)?.team ?? 'red',
            timeLimit: matchLenRef.current,
            roster,
          });
        }
      };
      net.onStartError = (error) => {
        if (mountedRef.current) setMpError(error);
      };
      net.onDisbanded = () => {
        if (!mountedRef.current) return;
        setScreen('menu');
        setMpError('HOST DISCONNECTED — SQUAD DISBANDED');
        setLobbyPlayers([]);
        setRoomCode('');
      };
      net.onEnded = () => {
        // the host sent everyone back to the lobby after a match
        if (!mountedRef.current) return;
        gameRef.current?.returnToLobby();
        setMatchEnd(null);
        setScreen('lobby');
      };
    },
    [applyBots, applyTeamSize]
  );

  const handleCreateSquad = useCallback(async () => {
    if (mpBusy) return;
    const name = callsign.trim();
    if (!name) {
      setMpError('ENTER A CALLSIGN BEFORE CREATING A SERVER');
      return;
    }
    setMpBusy(true);
    setMpError('');
    const net = new NetClient();
    netRef.current = net;
    attachNetHandlers(net);
    try {
      await net.waitReady();
      const ack = await net.create(name, botsRef.current, teamSizeRef.current, matchLenRef.current);
      if (!ack.ok) {
        setMpError(ack.error ?? 'FAILED TO CREATE SQUAD');
        net.disconnect();
        netRef.current = null;
        return;
      }
      isHostRef.current = true;
      setIsHost(true);
      setRoomCode(ack.code ?? '');
      setLobbyPlayers(ack.players ?? []);
      if (typeof ack.teamSize === 'number') {
        applyTeamSize(Math.min(10, Math.max(1, Math.round(ack.teamSize))) as TeamSize);
      }
      if (typeof ack.bots === 'boolean') applyBots(ack.bots);
      if (typeof ack.timeLimit === 'number') applyMatchLen(ack.timeLimit);
      (window as unknown as { __net?: NetClient }).__net = net;
      setScreen('lobby');
    } catch (e) {
      setMpError(e instanceof Error ? e.message : 'CONNECTION FAILED');
      net.disconnect();
      netRef.current = null;
    } finally {
      setMpBusy(false);
    }
  }, [callsign, attachNetHandlers, mpBusy, applyBots, applyTeamSize]);

  const handleJoinSquad = useCallback(async () => {
    if (mpBusy) return;
    const name = callsign.trim();
    if (!name) {
      setMpError('ENTER A CALLSIGN BEFORE JOINING');
      return;
    }
    const code = joinCode.trim().toUpperCase();
    if (code.length < 4) {
      setMpError('ENTER A VALID SQUAD CODE');
      return;
    }
    setMpBusy(true);
    setMpError('');
    const net = new NetClient();
    netRef.current = net;
    attachNetHandlers(net);
    try {
      await net.waitReady();
      const ack = await net.join(code, name);
      if (!ack.ok) {
        setMpError(ack.error ?? 'SQUAD NOT FOUND');
        net.disconnect();
        netRef.current = null;
        return;
      }
      isHostRef.current = false;
      setIsHost(false);
      setRoomCode(ack.code ?? code);
      setLobbyPlayers(ack.players ?? []);
      if (typeof ack.teamSize === 'number') {
        applyTeamSize(Math.min(10, Math.max(1, Math.round(ack.teamSize))) as TeamSize);
      }
      if (typeof ack.bots === 'boolean') applyBots(ack.bots);
      if (typeof ack.timeLimit === 'number') applyMatchLen(ack.timeLimit);
      (window as unknown as { __net?: NetClient }).__net = net;
      setScreen('lobby');
    } catch (e) {
      setMpError(e instanceof Error ? e.message : 'CONNECTION FAILED');
      net.disconnect();
      netRef.current = null;
    } finally {
      setMpBusy(false);
    }
  }, [callsign, joinCode, attachNetHandlers, mpBusy, applyBots, applyTeamSize]);

  const handleLobbyDeploy = useCallback(() => {
    // server double-checks: start only fires when every operator is ready
    netRef.current?.start();
  }, []);

  const handleTeamSwitch = useCallback((team: TeamSide) => {
    if (me?.team === team) return;
    netRef.current?.setTeam(team);
  }, [me]);

  const handleToggleReady = useCallback(() => {
    netRef.current?.setReady(!iAmReady);
  }, [iAmReady]);

  const handleLeaveSquad = useCallback(() => {
    netRef.current?.disconnect();
    netRef.current = null;
    gameRef.current?.leaveToMenu();
    setScreen('menu');
    setLobbyPlayers([]);
    setRoomCode('');
    setMpError('');
  }, []);

  const copyCode = useCallback(() => {
    try {
      void navigator.clipboard.writeText(roomCode);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable */
    }
  }, [roomCode]);

  /** Host-only: flip the AI-bots room option (lobby, pre-start). */
  const toggleBots = useCallback(() => {
    if (!isHostRef.current) return;
    const next = !botsRef.current;
    applyBots(next);
    netRef.current?.setBots(next);
  }, [applyBots]);

  /** Host-only: change the match time limit (lobby, pre-start). */
  const setMatchLength = useCallback(
    (seconds: number) => {
      if (!isHostRef.current) return;
      applyMatchLen(seconds);
      netRef.current?.setTimeLimit(seconds);
    },
    [applyMatchLen]
  );

  /** Host: final whistle — reset scores/bots and redeploy everyone. */
  const handlePlayAgain = useCallback(() => {
    setDeathStats(null);
    gameRef.current?.setPrimary(loadoutId);
    gameRef.current?.restart();
    if (isHostRef.current) netRef.current?.requestRestart();
  }, [loadoutId]);

  /** Host: take the squad back to the lobby (server resets the room). */
  const handleEndToLobby = useCallback(() => {
    netRef.current?.sendEnd(); // server answers with mp:ended → lobby for ALL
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
          {/* click-to-capture overlay (multiplayer deploy) */}
          {!hud.locked && (
            <div
              className="pointer-events-auto absolute inset-0 flex items-center justify-center bg-black/55"
              onClick={() => gameRef.current?.requestLock()}
            >
              <div className="rounded-md border border-amber-400/40 bg-black/70 px-8 py-6 text-center">
                <div className="text-lg font-bold tracking-[0.3em] text-amber-300">CLICK TO ENGAGE</div>
                <div className="mt-1 text-[11px] tracking-[0.2em] text-white/60">
                  CAPTURE MOUSE TO CONTROL YOUR OPERATOR
                </div>
              </div>
            </div>
          )}

          {/* display-size wrapper — HUD SCALE setting scales the whole in-game display */}
          <div
            className="absolute inset-0"
            style={settings.hudScale !== 1 ? { zoom: settings.hudScale } : undefined}
          >
          {/* compass */}
          <div
            className="absolute left-1/2 top-3 -translate-x-1/2"
            style={isTouchDevice ? { transform: 'translateX(-50%) scale(0.78)', transformOrigin: 'top center' } : undefined}
          >
            <Compass hud={hud} pips={pips} />
            {hud.teamMode && (
              <div className="mx-auto mt-1.5">
                {/* match header: RED kills vs BLUE kills around the match clock */}
                <div className="flex w-[430px] max-w-[82vw] items-stretch justify-center overflow-hidden rounded-sm border border-white/15 bg-black/60 shadow-[0_2px_10px_rgba(0,0,0,0.5)] backdrop-blur-[2px]">
                  <div className="flex flex-1 items-center justify-end gap-2.5 bg-red-950/50 px-3.5 py-1.5">
                    <span className="text-[10px] font-bold tracking-[0.3em] text-red-300/80">RED</span>
                    <span className="text-2xl font-black tabular-nums leading-none text-red-200 drop-shadow-[0_1px_2px_rgba(0,0,0,0.8)]">
                      {hud.teamRed}
                    </span>
                  </div>
                  <div className="flex min-w-[92px] flex-col items-center justify-center border-x border-white/10 px-3 py-1">
                    <span className="text-[8px] tracking-[0.3em] text-white/40">TIME LEFT</span>
                    <span
                      className={`text-lg font-black tabular-nums leading-none ${
                        hud.matchTime >= 0 && hud.matchTime <= 30 ? 'animate-pulse text-red-400' : 'text-white'
                      }`}
                    >
                      {hud.matchTime >= 0 ? fmtTime(hud.matchTime) : '∞'}
                    </span>
                  </div>
                  <div className="flex flex-1 items-center justify-start gap-2.5 bg-sky-950/50 px-3.5 py-1.5">
                    <span className="text-2xl font-black tabular-nums leading-none text-sky-200 drop-shadow-[0_1px_2px_rgba(0,0,0,0.8)]">
                      {hud.teamBlue}
                    </span>
                    <span className="text-[10px] font-bold tracking-[0.3em] text-sky-300/80">BLUE</span>
                  </div>
                </div>
                <div className="mt-0.5 text-center text-[9px] tracking-[0.3em] text-white/40">
                  YOU: {hud.myTeam.toUpperCase()} · KILLS SCORE · TAB = SCOREBOARD
                </div>
              </div>
            )}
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

          {/* score panel + squad, top-left */}
          <div
            className="absolute left-4 top-4 flex flex-col items-start gap-2"
            style={isTouchDevice ? { transform: 'scale(0.85)', transformOrigin: 'top left' } : undefined}
          >
            <div className="rounded-sm border border-white/10 bg-black/40 px-3 py-2 backdrop-blur-[2px]">
              <div className="text-[10px] tracking-[0.3em] text-white/60">SCORE</div>
              <div className="text-2xl font-bold leading-none tracking-wider">{hud.score.toLocaleString()}</div>
              <div className="mt-1 flex gap-3 text-[11px] text-white/75">
                <span>KILLS {hud.kills}</span>
                <span>TIME {fmtTime(hud.timeAlive)}</span>
              </div>
              <div className="mt-0.5 text-[10px] tracking-[0.2em] text-amber-300/90">
                THREAT LV.{hud.threatLevel} · HOSTILES {hud.enemiesAlive}
              </div>
              {hud.mpMode && (
                <div className="mt-1 text-[10px] tracking-[0.25em] text-emerald-300/90">
                  SQUAD {hud.squadCode}
                </div>
              )}
            </div>

            {hud.mpMode && hud.squad.length > 1 && (
              <div className="w-[190px] rounded-sm border border-white/10 bg-black/40 px-3 py-2 backdrop-blur-[2px]">
                <div className="mb-1 text-[10px] tracking-[0.3em] text-emerald-300/80">OPERATORS</div>
                {hud.squad.map((m, i) => (
                  <div key={`${m.name}-${i}`} className="mb-1.5 last:mb-0">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="truncate text-white/85">
                        {m.host ? <span className="mr-1 text-amber-300">★</span> : null}
                        <span
                          className={
                            m.team === 'red' ? 'text-red-300' : m.team === 'blue' ? 'text-sky-300' : 'text-white/85'
                          }
                        >
                          {m.name}
                        </span>
                      </span>
                      <span className="text-white/50">{m.kills}K</span>
                    </div>
                    <div className="mt-0.5 h-[3px] w-full overflow-hidden rounded-sm bg-white/15">
                      <div
                        className={`h-full ${m.hp > 40 ? 'bg-emerald-400/80' : 'bg-red-500'}`}
                        style={{ width: `${Math.max(0, Math.min(100, m.hp))}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* kill feed top-right */}
          <div
            className={`absolute flex flex-col items-end gap-1 ${
              isTouchDevice ? 'right-3 top-[58px] w-[240px]' : 'right-4 top-4 w-[300px]'
            }`}
            style={isTouchDevice ? { transform: 'scale(0.85)', transformOrigin: 'top right' } : undefined}
          >
            {settings.showFps && (
              <div className="rounded-sm border border-white/10 bg-black/40 px-2 py-1 text-[11px] font-bold tracking-widest text-emerald-300 backdrop-blur-[2px]">
                {hud.fps} FPS
              </div>
            )}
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

          {/* minimap + health bottom-left (raised under the score panel on touch) */}
          <div
            className={`absolute flex w-[150px] flex-col gap-2 ${
              isTouchDevice ? 'left-2 top-[128px]' : 'bottom-4 left-4'
            }`}
            style={isTouchDevice ? { transform: 'scale(0.76)', transformOrigin: 'top left' } : undefined}
          >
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

          {/* ammo bottom-right (bottom-center on touch, clear of the buttons) */}
          <div
            className={`text-right ${
              isTouchDevice
                ? 'absolute bottom-3 left-1/2 -translate-x-1/2 text-center'
                : 'absolute bottom-4 right-5'
            }`}
            style={isTouchDevice ? { transform: 'translateX(-50%) scale(0.85)', transformOrigin: 'bottom center' } : undefined}
          >
            <div className="text-[11px] tracking-[0.3em] text-white/60">
              {hud.weaponName} · {hud.weaponMode} · {hud.weaponCaliber}
            </div>
            {hud.melee ? (
              <div className="flex items-end justify-end gap-2 leading-none">
                <span className="text-4xl font-black tracking-widest text-white">KNIFE</span>
              </div>
            ) : (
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
            )}
            {/* weapon slot chips */}
            <div className="mt-1.5 flex justify-end gap-1">
              {hud.slots.map((s) => (
                <span
                  key={s.key}
                  className={`rounded-sm border px-1.5 py-0.5 text-[9px] font-bold tracking-widest ${
                    s.active
                      ? 'border-amber-300/80 bg-amber-400/15 text-amber-200'
                      : 'border-white/10 bg-black/30 text-white/35'
                  }`}
                >
                  {s.key} {s.name}
                </span>
              ))}
            </div>
            {hud.reloading ? (
              <div className="ml-auto mt-1 h-1 w-36 overflow-hidden rounded-sm bg-white/20">
                <div className="h-full bg-amber-300" style={{ width: `${hud.reloadPct * 100}%` }} />
              </div>
            ) : (
              <div className="mt-1 text-[10px] tracking-[0.2em] text-white/40">
                {hud.melee
                  ? 'LMB SLASH · 1 / 2 / 3 SWAP WEAPON'
                  : hud.ammo === 0
                    ? 'PRESS R TO RELOAD'
                    : 'LMB FIRE · RMB AIM · 1/2/3 SWAP'}
              </div>
            )}
          </div>

          {/* crosshair + ADS reticle + hitmarker + kill confirm */}
          <Crosshair hud={hud} />
          <AdsReticle hud={hud} />
          <ScopeOverlay hud={hud} />
          <Hitmarker marker={marker} />
          <KillConfirm kc={killConf} />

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

          {/* hold-TAB team scoreboard */}
          <TabScoreboard hud={hud} myId={netRef.current?.id} />

          {muted && (
            <div className="absolute bottom-4 left-1/2 -translate-x-1/2 text-[10px] tracking-[0.3em] text-white/40">
              AUDIO MUTED (M)
            </div>
          )}
          </div>{/* /display-size wrapper */}

          {/* touch control pad (phones / tablets) — sits above all HUD visuals,
              movable/resizable via the layout editor */}
          {isTouchDevice && gameRef.current && (
            <TouchControls
              game={gameRef.current}
              hud={hud}
              layout={settings.layout}
              btnScale={settings.btnScale}
              btnOpacity={settings.btnOpacity}
            />
          )}
        </div>
      )}

      {/* rotate-device notice (portrait phones mid-match) */}
      {isTouchDevice && portrait && (phase === 'playing' || phase === 'dead') && (
        <div className="absolute inset-0 z-40 flex flex-col items-center justify-center gap-3 bg-black/90 text-white">
          <div className="text-5xl">📱</div>
          <div className="text-lg font-bold tracking-[0.35em] text-amber-300">ROTATE YOUR DEVICE</div>
          <div className="text-[11px] tracking-[0.25em] text-white/60">SANDSTORM IS PLAYED IN LANDSCAPE</div>
        </div>
      )}

      {/* ============================ START MENU ============================ */}
      {phase === 'menu' && screen === 'menu' && (
        <div className="absolute inset-0 flex items-center justify-center overflow-hidden bg-[radial-gradient(ellipse_at_center,rgba(60,50,30,0.88),rgba(8,8,6,0.97))] p-3">
          {/* wide horizontal card — two columns so it never scrolls */}
          <div className="grid max-h-[96vh] w-[980px] max-w-[97vw] grid-cols-1 overflow-y-auto rounded-lg border border-white/10 bg-black/55 text-white shadow-2xl backdrop-blur lg:grid-cols-[1.12fr_0.88fr] lg:overflow-hidden">
            {/* left: branding + actions */}
            <div className="flex flex-col justify-between p-7">
              <div>
                <div className="text-[11px] tracking-[0.5em] text-amber-300/90">TASK FORCE 141 // TRAINING SERVER</div>
                <h1 className="mt-2 text-4xl font-black tracking-[0.12em] drop-shadow-lg">
                  OPERATION <span className="text-amber-300">SANDSTORM</span>
                </h1>
                <p className="mt-2 text-[13px] leading-relaxed text-white/70">
                  Open-world desert combat, permanent daylight. Bots take cover and peek-fire,
                  bullets fly with real travel time, health regens a slow 1 HP/s. Fly solo against
                  AI waves — or squad up: RED vs BLUE team deathmatch, 1v1 to 10v10, joinable
                  anytime (even mid-match) until the room is full. Most kills when the clock hits
                  zero wins.
                </p>
              </div>

              <div className="mt-5">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-white/10 bg-white/[0.03] px-4 py-2.5">
                  <div className="text-xs text-white/50">
                    BEST SCORE <span className="ml-1 text-base font-bold text-white">{best.toLocaleString()}</span>
                  </div>
                  <div className="text-[10px] tracking-widest text-white/35">
                    {isTouchDevice ? 'TOUCH CONTROLS READY' : 'DESKTOP + MOUSE'}
                  </div>
                </div>
                <div className="mt-3 grid grid-cols-2 gap-3">
                  <Button
                    onClick={() => setSettingsOpen(true)}
                    variant="outline"
                    className="h-12 min-h-[44px] cursor-pointer border-white/20 bg-transparent px-3 text-sm font-bold tracking-[0.2em] text-white hover:bg-white/10"
                  >
                    SETTINGS
                  </Button>
                  <Button
                    onClick={() => setScreen('loadout')}
                    variant="outline"
                    className="h-12 min-h-[44px] cursor-pointer border-amber-400/40 bg-transparent px-3 text-sm font-bold tracking-[0.2em] text-amber-300 hover:bg-amber-400/10"
                  >
                    LOADOUT
                  </Button>
                  <Button
                    onClick={() => setScreen('mp')}
                    variant="outline"
                    className="h-12 min-h-[44px] cursor-pointer border-emerald-400/40 bg-transparent px-3 text-sm font-bold tracking-[0.15em] text-emerald-300 hover:bg-emerald-400/10"
                  >
                    MULTIPLAYER
                  </Button>
                  <Button
                    onClick={handleDeploy}
                    className="h-12 min-h-[44px] cursor-pointer bg-amber-400 px-6 text-base font-bold tracking-[0.25em] text-black hover:bg-amber-300"
                  >
                    DEPLOY SOLO
                  </Button>
                </div>
                {!isDesktopApp && (
                  <a
                    href="/downloads/OperationSandstorm-win64.zip"
                    download
                    className="mt-3 flex items-center justify-center gap-2 rounded-md border border-white/15 bg-white/[0.03] px-4 py-2.5 text-[11px] font-bold tracking-[0.18em] text-white/70 transition-colors hover:border-amber-400/50 hover:bg-amber-400/10 hover:text-amber-200"
                  >
                    ⤓ DOWNLOAD DESKTOP APP — WINDOWS .EXE (OFFLINE PLAY)
                  </a>
                )}
                <div className="mt-2.5 text-center text-[10px] tracking-[0.25em] text-white/35">
                  {isTouchDevice
                    ? 'TOUCH PAD ENABLES FIRE · ADS · JUMP · CROUCH · SPRINT · SLOTS · DRAG RIGHT SIDE TO LOOK'
                    : 'EERIE AMBIENCE STARTS ON FIRST CLICK · DEPLOY GOES FULLSCREEN — CTRL+W LOCKED OUT · ESC = PAUSE · M MUTES'}
                </div>
              </div>
            </div>

            {/* right: controls — compact single column */}
            <div className="border-t border-white/10 bg-white/[0.03] p-6 lg:border-l lg:border-t-0">
              <div className="text-[10px] font-bold tracking-[0.4em] text-white/45">FIELD MANUAL</div>
              <div className="mt-3 space-y-[5px] text-[12px]">
                <div className="flex justify-between gap-4"><span className="text-white/50">MOVE</span><span className="font-bold">W A S D</span></div>
                <div className="flex justify-between gap-4"><span className="text-white/50">JUMP</span><span className="font-bold">SPACE</span></div>
                <div className="flex justify-between gap-4"><span className="text-white/50">SPRINT / CROUCH</span><span className="font-bold">SHIFT / C</span></div>
                <div className="flex justify-between gap-4"><span className="text-white/50">FIRE (FULL-AUTO)</span><span className="font-bold text-amber-300">LEFT MOUSE</span></div>
                <div className="flex justify-between gap-4"><span className="text-white/50">AIM DOWN SIGHTS</span><span className="font-bold text-amber-300">RIGHT MOUSE</span></div>
                <div className="flex justify-between gap-4"><span className="text-white/50">RELOAD</span><span className="font-bold">R</span></div>
                <div className="flex justify-between gap-4"><span className="text-white/50">SWAP WEAPON</span><span className="font-bold">1 · 2 · 3 / WHEEL</span></div>
                <div className="flex justify-between gap-4"><span className="text-white/50">KNIFE (SLOT 3)</span><span className="font-bold">ONE-HIT GRUNTS</span></div>
                <div className="flex justify-between gap-4"><span className="text-white/50">TEAM SCOREBOARD</span><span className="font-bold text-amber-300">HOLD TAB</span></div>
                <div className="flex justify-between gap-4"><span className="text-white/50">PAUSE / MUTE</span><span className="font-bold">ESC / M</span></div>
              </div>
              <div className="mt-4 rounded-md border border-white/10 bg-black/30 p-3 text-[11px] leading-relaxed text-white/55">
                <div className="font-bold tracking-[0.25em] text-white/75">MATCH RULES</div>
                <div className="mt-1">• Team score = total kills · highest wins at 0:00</div>
                <div>• Match lengths 5 / 10 / 15 min — set by the host</div>
                <div>• Ready up to start · uneven teams allowed</div>
                <div>• Room codes stay joinable until the match is full</div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ============================ LOADOUT ============================ */}
      {phase === 'menu' && screen === 'loadout' && (
        <div className="absolute inset-0 flex items-center justify-center bg-[radial-gradient(ellipse_at_center,rgba(70,50,20,0.9),rgba(8,7,5,0.97))]">
          <div className="max-h-[94vh] w-[880px] max-w-[95vw] overflow-y-auto rounded-lg border border-amber-400/20 bg-black/65 p-7 text-white shadow-2xl backdrop-blur">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <div className="text-[11px] tracking-[0.5em] text-amber-300/90">TASK FORCE 141 // GUN RACK</div>
                <h1 className="mt-1 text-3xl font-black tracking-[0.12em] drop-shadow-lg">
                  CHOOSE YOUR <span className="text-amber-300">LOADOUT</span>
                </h1>
                <p className="mt-1 text-[12px] text-white/60">
                  Slot 1 = primary · Slot 2 = M1911 sidearm · Slot 3 = combat knife. Swap with 1 / 2 / 3.
                </p>
              </div>
              <div className="rounded border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-right">
                <div className="text-[9px] tracking-[0.3em] text-amber-300/70">SELECTED</div>
                <div className="text-sm font-black tracking-wider text-amber-200">
                  {WEAPON_SPECS.find((w) => w.id === loadoutId)?.name ?? 'M4A1 CARBINE'}
                </div>
              </div>
            </div>

            <div className="mt-5">
              <LoadoutPicker selectedId={loadoutId} onPick={pickLoadout} />
            </div>

            <div className="mt-4 grid gap-2 rounded-md border border-white/10 bg-white/[0.03] p-3 text-[11px] sm:grid-cols-3">
              <div>
                <span className="font-bold text-amber-200">2 · M1911 SIDEARM</span>
                <div className="text-white/50">Semi-auto .45 — 40 dmg, fast swap</div>
              </div>
              <div>
                <span className="font-bold text-amber-200">3 · COMBAT KNIFE</span>
                <div className="text-white/50">160 dmg slash — one-shots grunts</div>
              </div>
              <div>
                <span className="font-bold text-white/80">EFFECTS</span>
                <div className="text-white/50">INCENDIARY burns · GL-6 splashes · SCAR-H pierces</div>
              </div>
            </div>

            <div className="mt-5 flex gap-3">
              <Button
                variant="outline"
                onClick={() => setScreen('menu')}
                className="h-12 min-h-[44px] cursor-pointer border-white/20 bg-transparent font-bold tracking-[0.25em] text-white hover:bg-white/10"
              >
                BACK
              </Button>
              <Button
                onClick={handleArmUp}
                className="h-12 min-h-[44px] flex-1 cursor-pointer bg-amber-400 text-base font-bold tracking-[0.3em] text-black hover:bg-amber-300"
              >
                ARM UP &amp; DEPLOY SOLO
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* ====================== MULTIPLAYER PANEL ====================== */}
      {phase === 'menu' && screen === 'mp' && (
        <div className="absolute inset-0 flex items-center justify-center bg-[radial-gradient(ellipse_at_center,rgba(20,50,35,0.9),rgba(5,8,6,0.97))] p-3">
          <div className="max-h-[96vh] w-[620px] max-w-[94vw] overflow-y-auto rounded-lg border border-emerald-400/20 bg-black/60 p-6 text-white shadow-2xl backdrop-blur">
            <div className="text-[11px] tracking-[0.5em] text-emerald-300/90">TASK FORCE 141 // SQUAD UPLINK</div>
            <h1 className="mt-2 text-3xl font-black tracking-[0.12em] drop-shadow-lg">
              MULTIPLAYER <span className="text-emerald-300">DEPLOY</span>
            </h1>
            <p className="mt-2 text-[13px] leading-relaxed text-white/70">
              Squad up on the same network. Create a server and share the room code, or enter a
              code to join. Rooms live in memory on the match host — no accounts, no database.
              If you reload the page, just re-enter your callsign and join again.
            </p>

            <div className="mt-5">
              <div className="mb-1 text-[10px] tracking-[0.3em] text-white/50">CALLSIGN</div>
              <Input
                value={callsign}
                maxLength={16}
                onChange={(e) => setCallsign(e.target.value)}
                placeholder="Operator-001"
                className="h-11 border-white/15 bg-white/[0.06] font-bold tracking-widest text-white"
                aria-label="Callsign"
              />
            </div>

            <div className="mt-5 grid gap-5 sm:grid-cols-2">
              <div className="rounded-md border border-white/10 bg-white/[0.04] p-4">
                <div className="text-[11px] font-bold tracking-[0.25em] text-emerald-300">CREATE SERVER</div>
                <p className="mt-1 text-[11px] leading-relaxed text-white/55">
                  Generate a room code and lead your team. RED vs BLUE team deathmatch.
                </p>
                <div className="mt-3 text-[10px] tracking-[0.25em] text-white/50">TEAM SIZE</div>
                <div className="mt-1 grid grid-cols-5 gap-1.5">
                  {([1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as TeamSize[]).map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => applyTeamSize(n)}
                      className={`h-9 min-h-[36px] cursor-pointer rounded border text-[11px] font-bold tracking-wider transition-colors ${
                        teamSize === n
                          ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200'
                          : 'border-white/15 bg-transparent text-white/60 hover:bg-white/10'
                      }`}
                    >
                      {n}v{n}
                    </button>
                  ))}
                </div>
                <div className="mt-1 text-[10px] tracking-widest text-white/40">
                  ROOM CAPACITY {teamSize * 2} OPERATORS
                </div>
                <div className="mt-3 text-[10px] tracking-[0.25em] text-white/50">BOTS</div>
                <div className="mt-1 flex gap-2">
                  <button
                    type="button"
                    onClick={() => applyBots(true)}
                    className={`h-9 min-h-[36px] flex-1 cursor-pointer rounded border text-[11px] font-bold tracking-widest transition-colors ${
                      bots
                        ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200'
                        : 'border-white/15 bg-transparent text-white/60 hover:bg-white/10'
                    }`}
                  >
                    WITH BOTS
                  </button>
                  <button
                    type="button"
                    onClick={() => applyBots(false)}
                    className={`h-9 min-h-[36px] flex-1 cursor-pointer rounded border text-[11px] font-bold tracking-widest transition-colors ${
                      !bots
                        ? 'border-red-400 bg-red-500/20 text-red-200'
                        : 'border-white/15 bg-transparent text-white/60 hover:bg-white/10'
                    }`}
                  >
                    NO BOTS
                  </button>
                </div>
                <div className={`mt-1 text-[10px] tracking-widest ${bots ? 'text-white/40' : 'text-red-300/90'}`}>
                  {bots ? 'AI FILLS BOTH TEAMS' : 'HUMANS ONLY — UNEVEN TEAMS OK'}
                </div>
                <div className="mt-3 text-[10px] tracking-[0.25em] text-white/50">MATCH LENGTH</div>
                <div className="mt-1 grid grid-cols-3 gap-1.5">
                  {MATCH_LENGTHS.map((m) => (
                    <button
                      key={m.s}
                      type="button"
                      onClick={() => applyMatchLen(m.s)}
                      className={`h-9 min-h-[36px] cursor-pointer rounded border text-[11px] font-bold tracking-wider transition-colors ${
                        matchLen === m.s
                          ? 'border-amber-400 bg-amber-400/20 text-amber-200'
                          : 'border-white/15 bg-transparent text-white/60 hover:bg-white/10'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
                <div className="mt-1 text-[10px] tracking-widest text-white/40">
                  MOST KILLS AT 0:00 WINS · HOST CAN CHANGE IT IN THE LOBBY
                </div>
                <Button
                  onClick={handleCreateSquad}
                  disabled={mpBusy}
                  className="mt-3 h-11 min-h-[44px] w-full cursor-pointer bg-emerald-500 font-bold tracking-[0.2em] text-black hover:bg-emerald-400 disabled:opacity-50"
                >
                  {mpBusy ? 'CONNECTING…' : 'CREATE'}
                </Button>
              </div>
              <div className="rounded-md border border-white/10 bg-white/[0.04] p-4">
                <div className="text-[11px] font-bold tracking-[0.25em] text-amber-300">JOIN SERVER</div>
                <p className="mt-1 text-[11px] leading-relaxed text-white/55">
                  Enter the 5-character room code. Codes stay joinable even after the match
                  starts — you deploy straight into the fight (unless the room is full).
                </p>
                <Input
                  value={joinCode}
                  maxLength={5}
                  onChange={(e) => setJoinCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleJoinSquad();
                  }}
                  placeholder="ABC12"
                  className="mt-3 h-11 border-white/15 bg-white/[0.06] text-center text-xl font-black tracking-[0.4em] text-amber-200"
                  aria-label="Squad code"
                />
                <Button
                  onClick={handleJoinSquad}
                  disabled={mpBusy}
                  className="mt-2 h-11 min-h-[44px] w-full cursor-pointer bg-amber-400 font-bold tracking-[0.2em] text-black hover:bg-amber-300 disabled:opacity-50"
                >
                  {mpBusy ? 'CONNECTING…' : 'JOIN'}
                </Button>
              </div>
            </div>

            {mpError && (
              <div className="mt-4 rounded border border-red-500/40 bg-red-950/50 px-3 py-2 text-center text-[12px] font-bold tracking-widest text-red-300">
                {mpError}
              </div>
            )}

            <button
              onClick={() => {
                setScreen('menu');
                setMpError('');
              }}
              className="mt-5 cursor-pointer text-[11px] tracking-[0.3em] text-white/45 hover:text-white/80"
            >
              ← BACK TO MENU
            </button>
          </div>
        </div>
      )}

      {/* ============================ SQUAD LOBBY ============================ */}
      {phase === 'menu' && screen === 'lobby' && (
        <div className="absolute inset-0 flex items-center justify-center overflow-y-auto bg-[radial-gradient(ellipse_at_center,rgba(20,50,35,0.9),rgba(5,8,6,0.97))]">
          <div className="my-auto w-[560px] max-w-[94vw] rounded-lg border border-emerald-400/20 bg-black/60 p-6 text-white shadow-2xl backdrop-blur">
            <div className="text-center">
              <div className="text-[11px] tracking-[0.5em] text-emerald-300/90">TEAM LOBBY</div>
              <div className="mt-2 text-4xl font-black tracking-[0.35em] text-amber-300 drop-shadow-lg sm:text-5xl">
                {roomCode}
              </div>
              <button
                onClick={copyCode}
                className="mt-1 cursor-pointer text-[10px] tracking-[0.3em] text-white/50 hover:text-white"
              >
                {copied ? '✓ COPIED' : 'CLICK TO COPY CODE'}
              </button>
              <div className="mt-2 text-[11px] tracking-[0.25em] text-white/60">
                {teamSize}v{teamSize} TEAM DEATHMATCH ·{' '}
                <span className="text-amber-200">{matchLen / 60} MIN MATCH</span> ·{' '}
                <span className={bots ? 'text-emerald-300' : 'text-red-300'}>
                  {bots ? 'AI BOTS FILL BOTH TEAMS' : 'HUMANS ONLY'}
                </span>
                {!isHost && ' · SET BY HOST'}
              </div>
              {isHost && (
                <div className="mt-2 flex items-center justify-center gap-2">
                  <span className="text-[10px] tracking-[0.3em] text-white/40">HOST:</span>
                  {MATCH_LENGTHS.map((m) => (
                    <button
                      key={m.s}
                      type="button"
                      onClick={() => setMatchLength(m.s)}
                      className={`h-7 min-h-[28px] cursor-pointer rounded border px-2.5 text-[10px] font-bold tracking-widest transition-colors ${
                        matchLen === m.s
                          ? 'border-amber-400 bg-amber-400/20 text-amber-200'
                          : 'border-white/15 bg-transparent text-white/50 hover:bg-white/10'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={toggleBots}
                    className="ml-2 cursor-pointer text-[10px] tracking-[0.3em] text-white/40 hover:text-white/80"
                  >
                    TOGGLE BOTS
                  </button>
                </div>
              )}
            </div>

            {/* team columns */}
            <div className="mt-4 grid grid-cols-2 gap-3">
              {([
                { side: 'red' as TeamSide, list: redPlayers, border: 'border-red-500/40', head: 'text-red-300', bg: 'bg-red-950/30' },
                { side: 'blue' as TeamSide, list: bluePlayers, border: 'border-sky-500/40', head: 'text-sky-300', bg: 'bg-sky-950/30' },
              ]).map((col) => (
                <div key={col.side} className={`rounded-md border ${col.border} ${col.bg} p-3`}>
                  <div className={`mb-2 flex items-center justify-between text-[11px] font-bold tracking-[0.3em] ${col.head}`}>
                    <span>{col.side.toUpperCase()} TEAM</span>
                    <span className="text-white/40">{col.list.length}</span>
                  </div>
                  {col.list.length === 0 && (
                    <div className="py-3 text-center text-[10px] tracking-widest text-white/30">
                      NO OPERATORS
                    </div>
                  )}
                  {col.list.map((p) => (
                    <div key={p.id} className="border-b border-white/5 py-1.5 last:border-0">
                      <div className="flex items-center justify-between text-[12px]">
                        <span className="truncate font-bold tracking-wider text-white/90">
                          {p.host ? <span className="mr-1 text-amber-300">★</span> : null}
                          {p.name}
                          {p.id === netRef.current?.id ? (
                            <span className="ml-1.5 text-[9px] tracking-widest text-emerald-300">(YOU)</span>
                          ) : null}
                        </span>
                        <span
                          className={`ml-2 shrink-0 text-[9px] font-bold tracking-widest ${
                            p.ready ? 'text-emerald-300' : 'text-white/30'
                          }`}
                        >
                          {p.ready ? '✓ READY' : 'NOT READY'}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              ))}
            </div>

            {/* my operator controls: pick a side + ready up */}
            <div className="mt-4 rounded-md border border-white/10 bg-white/[0.04] p-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-[10px] tracking-[0.25em] text-white/50">YOUR TEAM</div>
                  <div className="mt-1 flex gap-2">
                    <button
                      type="button"
                      onClick={() => handleTeamSwitch('red')}
                      className={`h-9 min-h-[36px] cursor-pointer rounded border px-4 text-[11px] font-bold tracking-widest transition-colors ${
                        meTeam === 'red'
                          ? 'border-red-400 bg-red-500/25 text-red-200'
                          : 'border-white/15 bg-transparent text-white/55 hover:bg-white/10'
                      }`}
                    >
                      RED
                    </button>
                    <button
                      type="button"
                      onClick={() => handleTeamSwitch('blue')}
                      className={`h-9 min-h-[36px] cursor-pointer rounded border px-4 text-[11px] font-bold tracking-widest transition-colors ${
                        meTeam === 'blue'
                          ? 'border-sky-400 bg-sky-500/25 text-sky-200'
                          : 'border-white/15 bg-transparent text-white/55 hover:bg-white/10'
                      }`}
                    >
                      BLUE
                    </button>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleToggleReady}
                  className={`h-11 min-h-[44px] flex-1 cursor-pointer rounded border px-6 text-[13px] font-black tracking-[0.25em] transition-colors sm:flex-none ${
                    iAmReady
                      ? 'border-emerald-300 bg-emerald-500/30 text-emerald-100'
                      : 'border-white/25 bg-white/[0.06] text-white hover:bg-white/15'
                  }`}
                >
                  {iAmReady ? '✓ READY' : 'READY UP'}
                </button>
              </div>
              <div className="mt-2 text-[10px] tracking-widest text-white/40">
                ROOM {lobbyPlayers.length}/{roomCapacity} · PICK ANY SIDE — UNEVEN TEAMS CAN START
              </div>
            </div>

            {mpError && (
              <div className="mt-3 rounded border border-red-500/40 bg-red-950/50 px-3 py-2 text-center text-[12px] font-bold tracking-widest text-red-300">
                {mpError}
              </div>
            )}

            {isHost ? (
              <Button
                onClick={handleLobbyDeploy}
                disabled={!allReady}
                className="mt-4 h-12 min-h-[44px] w-full cursor-pointer bg-emerald-500 text-base font-bold tracking-[0.3em] text-black hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {allReady ? 'START OPERATION' : `WAITING — ${notReadyCount} NOT READY`}
              </Button>
            ) : (
              <div className="mt-4 flex flex-col items-center gap-1.5">
                <div className="flex items-center justify-center gap-2 text-[12px] tracking-[0.25em] text-emerald-300/90">
                  <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-emerald-400" />
                  {iAmReady ? 'READY — WAITING FOR HOST TO START…' : 'READY UP TO HELP START THE MATCH'}
                </div>
              </div>
            )}
            {!allReady && (
              <div className="mt-2 text-center text-[10px] tracking-widest text-amber-300/70">
                THE MATCH STARTS ONLY WHEN EVERY OPERATOR IS READY
              </div>
            )}

            <button
              onClick={handleLeaveSquad}
              className="mt-4 block w-full cursor-pointer text-center text-[11px] tracking-[0.3em] text-white/45 hover:text-white/80"
            >
              ← LEAVE SQUAD
            </button>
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
                <span>{settings.sensitivity.toFixed(2)}</span>
              </div>
              <input
                type="range"
                min={0.2}
                max={3}
                step={0.05}
                value={settings.sensitivity}
                onChange={(e) => updateSetting('sensitivity', Number(e.target.value))}
                className="h-2 w-full cursor-pointer accent-amber-400"
                aria-label="Mouse sensitivity"
              />
              <button
                type="button"
                onClick={() => setSettingsOpen(true)}
                className="mt-3 w-full cursor-pointer rounded border border-amber-400/50 bg-amber-400/10 py-2.5 text-[12px] font-bold tracking-[0.22em] text-amber-300 transition-colors hover:bg-amber-400/20"
              >
                ⚙ SETTINGS — GRAPHICS · AUDIO · DISPLAY · CONTROL LAYOUT
              </button>
            </div>
            <div className="mt-6 flex flex-col gap-3">
              {hud?.mpMode && (
                <div className="text-center text-[11px] tracking-[0.3em] text-emerald-300/80">
                  SQUAD {hud.squadCode} · {hud.squad.length} OPERATOR{hud.squad.length === 1 ? '' : 'S'}
                </div>
              )}
              <Button
                onClick={handleResume}
                className="h-11 min-h-[44px] cursor-pointer bg-amber-400 font-bold tracking-[0.25em] text-black hover:bg-amber-300"
              >
                RESUME
              </Button>
              <div className="flex gap-3">
                {!hud?.mpMode || isHostRef.current ? (
                  <Button
                    variant="outline"
                    onClick={handleRestart}
                    className="h-11 min-h-[44px] flex-1 cursor-pointer border-white/20 bg-transparent font-bold tracking-widest text-white hover:bg-white/10"
                  >
                    RESTART
                  </Button>
                ) : null}
                {hud?.mpMode ? (
                  <Button
                    variant="outline"
                    onClick={handleLeaveSquad}
                    className="h-11 min-h-[44px] flex-1 cursor-pointer border-red-400/30 bg-transparent font-bold tracking-widest text-red-300 hover:bg-red-500/10"
                  >
                    LEAVE SQUAD
                  </Button>
                ) : null}
                <Button
                  variant="outline"
                  onClick={toggleMute}
                  className="h-11 min-h-[44px] flex-1 cursor-pointer border-white/20 bg-transparent font-bold tracking-widest text-white hover:bg-white/10"
                >
                  {muted ? 'UNMUTE' : 'MUTE'}
                </Button>
              </div>
              {!hud?.mpMode && (
                <Button
                  variant="outline"
                  onClick={() => setQuitAsk(true)}
                  className="h-11 min-h-[44px] w-full cursor-pointer border-red-400/40 bg-transparent font-bold tracking-[0.25em] text-red-300 hover:bg-red-500/10"
                >
                  QUIT TO MENU
                </Button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ======================= QUIT CONFIRMATION ======================= */}
      {phase === 'paused' && quitAsk && (
        <div
          className="absolute inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm"
          onClick={() => setQuitAsk(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Confirm quit to menu"
            className="w-[420px] max-w-[92vw] rounded-lg border border-red-500/30 bg-black/85 p-7 text-center text-white shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="text-[11px] tracking-[0.5em] text-red-400/90">CONFIRM</div>
            <h3 className="mt-2 text-2xl font-black tracking-[0.12em]">ABANDON OPERATION?</h3>
            <p className="mt-2 text-[13px] leading-relaxed text-white/60">
              Your run ends now — score and progress for this match are lost.
            </p>
            <div className="mt-6 flex gap-3">
              <Button
                variant="outline"
                onClick={() => setQuitAsk(false)}
                className="h-11 min-h-[44px] flex-1 cursor-pointer border-white/20 bg-transparent font-bold tracking-widest text-white hover:bg-white/10"
              >
                NO — KEEP FIGHTING
              </Button>
              <Button
                onClick={handleQuitToMenu}
                className="h-11 min-h-[44px] flex-1 cursor-pointer bg-red-500 font-bold tracking-widest text-white hover:bg-red-400"
              >
                YES — QUIT
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* ============================== DEAD ============================== */}
      {phase === 'dead' && hud?.mpMode && (
        <div className="absolute inset-0 flex items-center justify-center bg-[radial-gradient(ellipse_at_center,rgba(90,0,0,0.55),rgba(5,0,0,0.92))]">
          <div className="w-[460px] max-w-[92vw] rounded-lg border border-red-500/20 bg-black/70 p-8 text-center text-white shadow-2xl">
            <div className="text-[11px] tracking-[0.5em] text-red-400/90">K.I.A.</div>
            <h2 className="mt-2 text-3xl font-black tracking-[0.15em] text-red-100 drop-shadow-lg">
              YOU WERE KILLED
            </h2>
            <div className="mt-1 text-sm text-white/60">
              Eliminated by <span className="font-bold text-red-300">{hud.killedBy || 'OpFor'}</span>
            </div>
            <div className="mt-5 flex items-center justify-center gap-3">
              <span className="inline-block h-2.5 w-2.5 animate-pulse rounded-full bg-red-400" />
              <span className="text-lg font-bold tracking-[0.3em] text-amber-300">
                REDEPLOY IN {Math.max(1, Math.ceil(hud.respawnIn))}s
              </span>
            </div>
            <div className="mt-4 rounded-md border border-white/10 bg-white/[0.04] p-3">
              <div className="mb-1.5 text-[10px] tracking-[0.3em] text-white/50">SWAP LOADOUT — SLOT 1 PRIMARY</div>
              <LoadoutPicker compact selectedId={loadoutId} onPick={pickLoadout} />
              <div className="mt-1.5 text-[9px] tracking-widest text-white/40">
                APPLIES ON YOUR NEXT REDEPLOY · SCORE {hud.score.toLocaleString()} · KILLS {hud.kills}
              </div>
            </div>
          </div>
        </div>
      )}

      {phase === 'dead' && !(hud?.mpMode ?? false) && (
        <div className="absolute inset-0 flex items-center justify-center bg-[radial-gradient(ellipse_at_center,rgba(90,0,0,0.6),rgba(5,0,0,0.95))]">
          <div className="w-[520px] max-w-[92vw] rounded-lg border border-red-500/20 bg-black/70 p-8 text-center text-white shadow-2xl">
            <div className="text-[11px] tracking-[0.5em] text-red-400/90">K.I.A.</div>
            <h2 className="mt-2 text-4xl font-black tracking-[0.15em] text-red-100 drop-shadow-lg">
              YOU WERE KILLED
            </h2>
            <div className="mt-1 text-sm text-white/60">
              Eliminated by <span className="font-bold text-red-300">{deathStats?.killedBy ?? hud?.killedBy ?? 'OpFor'}</span>
            </div>

            {deathStats && (
              <div className="mt-6 grid grid-cols-2 gap-3 text-left sm:grid-cols-4">
                <div className="rounded border border-white/10 bg-white/[0.04] p-3">
                  <div className="text-xl font-bold">{deathStats.score.toLocaleString()}</div>
                  <div className="text-[10px] tracking-[0.2em] text-white/50">SCORE</div>
                </div>
                <div className="rounded border border-white/10 bg-white/[0.04] p-3">
                  <div className="text-xl font-bold">{deathStats.kills}</div>
                  <div className="text-[10px] tracking-[0.2em] text-white/50">KILLS</div>
                </div>
                <div className="rounded border border-white/10 bg-white/[0.04] p-3">
                  <div className="text-xl font-bold">{fmtTime(deathStats.timeAlive)}</div>
                  <div className="text-[10px] tracking-[0.2em] text-white/50">SURVIVED</div>
                </div>
                <div className="rounded border border-white/10 bg-white/[0.04] p-3">
                  <div className="text-xl font-bold">{deathStats.bossKills}</div>
                  <div className="text-[10px] tracking-[0.2em] text-white/50">BOSSES</div>
                </div>
              </div>
            )}

            {/* 5-second loadout-change window */}
            <div className="mt-5 flex items-center justify-center gap-3">
              <span className="inline-block h-2.5 w-2.5 animate-pulse rounded-full bg-red-400" />
              <span className="text-lg font-bold tracking-[0.3em] text-amber-300">
                CHANGE LOADOUT — {Math.max(1, Math.ceil(hud?.respawnIn ?? 1))}s
              </span>
            </div>
            <div className="mt-3 rounded-md border border-white/10 bg-white/[0.04] p-3">
              <LoadoutPicker compact selectedId={loadoutId} onPick={pickLoadout} />
              <div className="mt-1.5 text-[9px] tracking-widest text-white/40">
                SLOT 1 PRIMARY · SIDEARM + KNIFE ALWAYS CARRIED
              </div>
            </div>

            <div className="mt-3 text-xs text-amber-300/80">
              NEW HOSTILE VARIANTS HAVE BREACHED THE ZONE. BEST: {best.toLocaleString()}
            </div>

            <Button
              onClick={handleRestart}
              className="mt-5 h-12 min-h-[44px] w-full cursor-pointer bg-red-600 px-10 text-base font-bold tracking-[0.3em] text-white hover:bg-red-500"
            >
              REDEPLOY NOW
            </Button>
          </div>
        </div>
      )}

      {/* ========================== MATCH RESULT ========================== */}
      {phase === 'ended' && matchEnd && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-[radial-gradient(ellipse_at_center,rgba(16,34,24,0.82),rgba(3,5,4,0.96))]">
          <div className="max-h-[94vh] w-[800px] max-w-[94vw] overflow-y-auto rounded-lg border border-white/15 bg-black/75 p-6 text-white shadow-2xl backdrop-blur">
            <div className="text-center">
              <div className="text-[11px] tracking-[0.5em] text-amber-300/90">
                SQUAD {hud?.squadCode ?? ''} · TIME LIMIT REACHED
              </div>
              <h2
                className={`mt-2 text-5xl font-black tracking-[0.18em] drop-shadow-lg ${
                  matchEnd.winner === 'draw'
                    ? 'text-white/85'
                    : matchEnd.winner === (hud?.myTeam ?? 'red')
                      ? 'text-emerald-300'
                      : 'text-red-400'
                }`}
              >
                {matchEnd.winner === 'draw'
                  ? 'MATCH DRAW'
                  : matchEnd.winner === (hud?.myTeam ?? 'red')
                    ? 'VICTORY'
                    : 'DEFEAT'}
              </h2>
              <div className="mt-1 text-sm tracking-[0.2em] text-white/60">
                {matchEnd.winner === 'draw'
                  ? 'Neither side broke the tie'
                  : `${matchEnd.winner.toUpperCase()} TEAM TAKES THE SECTOR`}
              </div>

              {/* final team scores */}
              <div className="mx-auto mt-4 flex w-[430px] max-w-[85vw] items-stretch overflow-hidden rounded-sm border border-white/15">
                <div className={`flex flex-1 items-center justify-end gap-2.5 px-4 py-2 ${matchEnd.winner === 'red' ? 'bg-red-900/60' : 'bg-red-950/40'}`}>
                  <span className="text-[10px] font-bold tracking-[0.3em] text-red-300/80">RED</span>
                  <span className="text-3xl font-black tabular-nums leading-none text-red-200">{matchEnd.red}</span>
                </div>
                <div className="flex items-center px-3 text-[10px] tracking-[0.3em] text-white/40">FINAL</div>
                <div className={`flex flex-1 items-center justify-start gap-2.5 px-4 py-2 ${matchEnd.winner === 'blue' ? 'bg-sky-900/60' : 'bg-sky-950/40'}`}>
                  <span className="text-3xl font-black tabular-nums leading-none text-sky-200">{matchEnd.blue}</span>
                  <span className="text-[10px] font-bold tracking-[0.3em] text-sky-300/80">BLUE</span>
                </div>
              </div>
            </div>

            {/* final scoreboard */}
            <div className="mt-5 flex gap-3">
              <ScoreTeamColumn side="red" rows={matchEnd.board} myId={netRef.current?.id} />
              <ScoreTeamColumn side="blue" rows={matchEnd.board} myId={netRef.current?.id} />
            </div>

            <div className="mt-5 flex flex-col gap-3 sm:flex-row">
              {isHost ? (
                <>
                  <Button
                    onClick={handlePlayAgain}
                    className="h-12 min-h-[44px] flex-1 cursor-pointer bg-emerald-500 text-base font-bold tracking-[0.3em] text-black hover:bg-emerald-400"
                  >
                    PLAY AGAIN
                  </Button>
                  <Button
                    onClick={handleEndToLobby}
                    variant="outline"
                    className="h-12 min-h-[44px] flex-1 cursor-pointer border-white/20 bg-transparent font-bold tracking-[0.25em] text-white hover:bg-white/10"
                  >
                    BACK TO LOBBY
                  </Button>
                </>
              ) : (
                <>
                  <div className="flex flex-1 items-center justify-center text-[11px] tracking-[0.25em] text-white/50">
                    WAITING FOR THE HOST — PLAY AGAIN OR LOBBY
                  </div>
                  <Button
                    onClick={handleLeaveSquad}
                    variant="outline"
                    className="h-12 min-h-[44px] cursor-pointer border-red-400/30 bg-transparent px-6 font-bold tracking-[0.25em] text-red-300 hover:bg-red-500/10"
                  >
                    LEAVE MATCH
                  </Button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ============================ SETTINGS ============================ */}
      {settingsOpen && (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/80 backdrop-blur-sm">
          <div className="max-h-[92vh] w-[540px] max-w-[94vw] overflow-y-auto rounded-lg border border-white/10 bg-black/85 p-7 text-white shadow-2xl">
            <div className="text-[11px] tracking-[0.5em] text-amber-300/90">TASK FORCE 141 // LOADOUT CONFIG</div>
            <h2 className="mt-1 text-2xl font-black tracking-[0.25em]">SETTINGS</h2>

            {/* CONTROLS */}
            <div className="mt-5 text-[10px] tracking-[0.3em] text-white/40">CONTROLS</div>
            <div className="mt-2">
              <div className="mb-1 flex justify-between text-[11px] tracking-[0.2em] text-white/60">
                <span>MOUSE SENSITIVITY</span>
                <span>{settings.sensitivity.toFixed(2)}</span>
              </div>
              <input
                type="range"
                min={0.2}
                max={3}
                step={0.05}
                value={settings.sensitivity}
                onChange={(e) => updateSetting('sensitivity', Number(e.target.value))}
                className="h-2 w-full cursor-pointer accent-amber-400"
                aria-label="Mouse sensitivity"
              />
            </div>
            <label className="mt-3 flex cursor-pointer items-center gap-3 text-[12px] tracking-[0.15em] text-white/80">
              <input
                type="checkbox"
                checked={settings.invertY}
                onChange={(e) => updateSetting('invertY', e.target.checked)}
                className="h-4 w-4 cursor-pointer accent-amber-400"
              />
              INVERT Y-AXIS
            </label>
            {isTouchDevice && (
              <div className="mt-3">
                <div className="mb-1 flex justify-between text-[11px] tracking-[0.2em] text-white/60">
                  <span>TOUCH LOOK SENSITIVITY</span>
                  <span>{settings.touchSens.toFixed(2)}</span>
                </div>
                <input
                  type="range"
                  min={0.3}
                  max={2.5}
                  step={0.05}
                  value={settings.touchSens}
                  onChange={(e) => updateSetting('touchSens', Number(e.target.value))}
                  className="h-2 w-full cursor-pointer accent-amber-400"
                  aria-label="Touch look sensitivity"
                />
              </div>
            )}

            {/* DISPLAY — whole-HUD size (desktop + mobile) */}
            <div className="mt-5 text-[10px] tracking-[0.3em] text-white/40">DISPLAY</div>
            <div className="mt-2">
              <div className="mb-1 flex justify-between text-[11px] tracking-[0.2em] text-white/60">
                <span>HUD / DISPLAY SIZE</span>
                <span>{Math.round(settings.hudScale * 100)}%</span>
              </div>
              <input
                type="range"
                min={0.7}
                max={1.4}
                step={0.05}
                value={settings.hudScale}
                onChange={(e) => updateSetting('hudScale', Number(e.target.value))}
                className="h-2 w-full cursor-pointer accent-amber-400"
                aria-label="HUD display size"
              />
              <div className="mt-1 text-[10px] tracking-widest text-white/35">
                SCALES THE WHOLE IN-GAME DISPLAY — COMPASS · MAP · AMMO · FEED
              </div>
            </div>

            {/* TOUCH PAD — button size / opacity / drag & drop layout (touch devices) */}
            {isTouchDevice && (
              <>
                <div className="mt-5 text-[10px] tracking-[0.3em] text-white/40">TOUCH PAD</div>
                <div className="mt-2">
                  <div className="mb-1 flex justify-between text-[11px] tracking-[0.2em] text-white/60">
                    <span>BUTTON SIZE</span>
                    <span>{Math.round(settings.btnScale * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0.7}
                    max={1.6}
                    step={0.05}
                    value={settings.btnScale}
                    onChange={(e) => updateSetting('btnScale', Number(e.target.value))}
                    className="h-2 w-full cursor-pointer accent-amber-400"
                    aria-label="Touch button size"
                  />
                </div>
                <div className="mt-3">
                  <div className="mb-1 flex justify-between text-[11px] tracking-[0.2em] text-white/60">
                    <span>BUTTON OPACITY</span>
                    <span>{Math.round(settings.btnOpacity * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0.3}
                    max={1}
                    step={0.05}
                    value={settings.btnOpacity}
                    onChange={(e) => updateSetting('btnOpacity', Number(e.target.value))}
                    className="h-2 w-full cursor-pointer accent-amber-400"
                    aria-label="Touch button opacity"
                  />
                </div>
                <button
                  type="button"
                  onClick={openLayoutEditor}
                  className="mt-3 w-full cursor-pointer rounded border border-amber-400/50 bg-amber-400/10 py-2.5 text-[12px] font-bold tracking-[0.22em] text-amber-300 transition-colors hover:bg-amber-400/20"
                >
                  ✥ CUSTOMIZE BUTTON LAYOUT — DRAG &amp; DROP
                </button>
                <div className="mt-1 text-center text-[10px] tracking-widest text-white/35">
                  MOVE ANY BUTTON ANYWHERE — SAVE KEEPS IT ON THIS DEVICE
                </div>
              </>
            )}

            {/* VIEW & AUDIO */}
            <div className="mt-5 text-[10px] tracking-[0.3em] text-white/40">VIEW &amp; AUDIO</div>
            <div className="mt-2">
              <div className="mb-1 flex justify-between text-[11px] tracking-[0.2em] text-white/60">
                <span>FIELD OF VIEW</span>
                <span>{settings.fov}&deg;</span>
              </div>
              <input
                type="range"
                min={60}
                max={110}
                step={1}
                value={settings.fov}
                onChange={(e) => updateSetting('fov', Number(e.target.value))}
                className="h-2 w-full cursor-pointer accent-amber-400"
                aria-label="Field of view"
              />
            </div>
            <div className="mt-3">
              <div className="mb-1 flex justify-between text-[11px] tracking-[0.2em] text-white/60">
                <span>MASTER VOLUME</span>
                <span>{Math.round(settings.volume * 100)}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={settings.volume}
                onChange={(e) => updateSetting('volume', Number(e.target.value))}
                className="h-2 w-full cursor-pointer accent-amber-400"
                aria-label="Master volume"
              />
            </div>

            <div className="mt-3">
              <div className="mb-1 flex justify-between text-[11px] tracking-[0.2em] text-white/60">
                <span>AMBIENCE VOLUME</span>
                <span>{Math.round(settings.amb * 100)}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={settings.amb}
                onChange={(e) => updateSetting('amb', Number(e.target.value))}
                className="h-2 w-full cursor-pointer accent-amber-400"
                aria-label="Ambience volume"
              />
              <div className="mt-1 text-[10px] tracking-[0.15em] text-white/35">
                EERIE MENU DRONE &amp; BATTLEFIELD AMBIENCE
              </div>
            </div>

            {/* GRAPHICS */}
            <div className="mt-5 text-[10px] tracking-[0.3em] text-white/40">GRAPHICS</div>
            <div className="mt-2 grid grid-cols-4 gap-2">
              {(['low', 'medium', 'high', 'ultra'] as QualityPreset[]).map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => updateSetting('quality', q)}
                  className={`h-9 min-h-[36px] cursor-pointer rounded border text-[11px] font-bold tracking-widest transition-colors ${
                    settings.quality === q
                      ? 'border-amber-400 bg-amber-400 text-black'
                      : 'border-white/15 bg-transparent text-white/70 hover:bg-white/10'
                  }`}
                >
                  {q.toUpperCase()}
                </button>
              ))}
            </div>
            <label className="mt-3 flex cursor-pointer items-center gap-3 text-[12px] tracking-[0.15em] text-white/80">
              <input
                type="checkbox"
                checked={settings.shadows}
                onChange={(e) => updateSetting('shadows', e.target.checked)}
                className="h-4 w-4 cursor-pointer accent-amber-400"
              />
              SUN SHADOWS
            </label>
            <div className="mt-3">
              <div className="mb-1 flex justify-between text-[11px] tracking-[0.2em] text-white/60">
                <span>RENDER DISTANCE</span>
                <span>{settings.renderDistance} M</span>
              </div>
              <input
                type="range"
                min={120}
                max={380}
                step={5}
                value={settings.renderDistance}
                onChange={(e) => updateSetting('renderDistance', Number(e.target.value))}
                className="h-2 w-full cursor-pointer accent-amber-400"
                aria-label="Render distance"
              />
            </div>
            <label className="mt-3 flex cursor-pointer items-center gap-3 text-[12px] tracking-[0.15em] text-white/80">
              <input
                type="checkbox"
                checked={settings.showFps}
                onChange={(e) => updateSetting('showFps', e.target.checked)}
                className="h-4 w-4 cursor-pointer accent-amber-400"
              />
              SHOW FPS COUNTER
            </label>

            {/* DEVELOPER credit */}
            <div className="mt-6 text-[10px] tracking-[0.3em] text-white/40">DEVELOPER</div>
            <div className="mt-2 rounded-md border border-amber-400/25 bg-amber-400/[0.06] px-4 py-3 text-center">
              <div className="text-[10px] tracking-[0.35em] text-white/45">DEVELOPED BY</div>
              <div className="mt-1 text-[15px] font-black tracking-[0.22em] text-amber-200">
                ROBERTH NAMOC
              </div>
            </div>

            <div className="mt-6 flex gap-3">
              <Button
                variant="outline"
                onClick={() => setSettings(DEFAULT_SETTINGS)}
                className="h-11 min-h-[44px] flex-1 cursor-pointer border-white/20 bg-transparent font-bold tracking-widest text-white hover:bg-white/10"
              >
                RESET DEFAULTS
              </Button>
              <Button
                onClick={() => setSettingsOpen(false)}
                className="h-11 min-h-[44px] flex-1 cursor-pointer bg-amber-400 font-bold tracking-[0.25em] text-black hover:bg-amber-300"
              >
                BACK
              </Button>
            </div>
            <div className="mt-3 text-center text-[10px] tracking-widest text-white/35">
              SETTINGS APPLY INSTANTLY AND ARE SAVED ON THIS DEVICE
            </div>
          </div>
        </div>
      )}

      {/* ====================== CONTROL LAYOUT EDITOR ====================== */}
      {layoutEdit && (
        <div className="absolute inset-0 z-40 bg-[radial-gradient(ellipse_at_center,rgba(38,32,18,0.94),rgba(5,5,4,0.98))] text-white">
          {/* draggable pad preview */}
          <TouchControls
            editing
            layout={draftLayout}
            btnScale={draftScale}
            btnOpacity={draftOpacity}
            onMove={moveDraft}
          />

          {/* instruction pill */}
          <div className="pointer-events-none absolute left-1/2 top-2.5 -translate-x-1/2 rounded-full border border-amber-400/40 bg-black/80 px-4 py-1.5 text-center text-[10px] font-bold tracking-[0.3em] text-amber-300">
            ✥ CUSTOMIZE LAYOUT — DRAG ANY CONTROL TO MOVE IT
          </div>

          {/* editor toolbar: size / opacity sliders + save & reset */}
          <div className="absolute bottom-2 left-1/2 flex w-[min(96vw,720px)] -translate-x-1/2 flex-wrap items-center justify-center gap-x-4 gap-y-1.5 rounded-lg border border-white/15 bg-black/85 px-4 py-2">
            <label className="flex items-center gap-2 text-[10px] tracking-[0.2em] text-white/70">
              <span className="whitespace-nowrap">SIZE {Math.round(draftScale * 100)}%</span>
              <input
                type="range"
                min={0.7}
                max={1.6}
                step={0.05}
                value={draftScale}
                onChange={(e) => setDraftScale(Number(e.target.value))}
                className="h-2 w-28 cursor-pointer accent-amber-400"
                aria-label="Editor button size"
              />
            </label>
            <label className="flex items-center gap-2 text-[10px] tracking-[0.2em] text-white/70">
              <span className="whitespace-nowrap">OPACITY {Math.round(draftOpacity * 100)}%</span>
              <input
                type="range"
                min={0.3}
                max={1}
                step={0.05}
                value={draftOpacity}
                onChange={(e) => setDraftOpacity(Number(e.target.value))}
                className="h-2 w-28 cursor-pointer accent-amber-400"
                aria-label="Editor button opacity"
              />
            </label>
            <button
              type="button"
              onClick={resetLayout}
              className="cursor-pointer rounded border border-white/25 px-3 py-1.5 text-[10px] font-bold tracking-[0.2em] text-white/80 hover:bg-white/10"
            >
              RESET
            </button>
            <button
              type="button"
              onClick={() => setLayoutEdit(false)}
              className="cursor-pointer rounded border border-white/25 px-3 py-1.5 text-[10px] font-bold tracking-[0.2em] text-white/80 hover:bg-white/10"
            >
              CANCEL
            </button>
            <button
              type="button"
              onClick={saveLayout}
              className="cursor-pointer rounded bg-amber-400 px-4 py-1.5 text-[10px] font-bold tracking-[0.2em] text-black hover:bg-amber-300"
            >
              SAVE LAYOUT
            </button>
          </div>
        </div>
      )}

      <style jsx global>{`
        .hitmarker-anim {
          animation: hm-pop 0.42s ease-out forwards;
        }
        @keyframes hm-pop {
          /* centering comes from the Tailwind translate property — animate scale only,
             otherwise transform + translate would double-shift the marker */
          0% { transform: scale(1.7); opacity: 0; }
          18% { opacity: 1; }
          55% { transform: scale(1); opacity: 1; }
          100% { transform: scale(0.9); opacity: 0; }
        }
        .kill-ring {
          animation: hm-ring 0.5s ease-out forwards;
        }
        @keyframes hm-ring {
          0% { transform: translate(-50%, -50%) scale(0.35); opacity: 0.95; }
          100% { transform: translate(-50%, -50%) scale(1.7); opacity: 0; }
        }
        .killconfirm-anim {
          animation: kc-pop 1.8s cubic-bezier(0.2, 0.9, 0.3, 1) forwards;
        }
        @keyframes kc-pop {
          0% { transform: scale(0.7); opacity: 0; }
          7% { transform: scale(1.1); opacity: 1; }
          13% { transform: scale(1); }
          76% { transform: scale(1); opacity: 1; }
          100% { transform: translateY(-12px) scale(0.98); opacity: 0; }
        }
        .msg-anim {
          animation: msg-in 0.35s ease-out;
        }
        @keyframes msg-in {
          from { transform: translateY(8px); opacity: 0; }
          to { transform: translateY(0); opacity: 1; }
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
