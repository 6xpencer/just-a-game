/**
 * Procedural sound engine — every sound is synthesized with WebAudio,
 * no external audio assets required.
 * Military FPS style: layered noise bursts for gunfire, tonal blips for UI.
 */

export class SoundEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private windSource: AudioBufferSourceNode | null = null;
  private windGain: GainNode | null = null;
  private muted = false;
  private volume = 0.55;

  /** Must be called from a user gesture (click). */
  init() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    const Ctor: typeof AudioContext =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.ctx = new Ctor();
    this.master = this.ctx.createGain();
    this.master.gain.value = this.muted ? 0 : this.volume;
    this.master.connect(this.ctx.destination);

    // Pre-render 2s of white noise, reused everywhere.
    const len = this.ctx.sampleRate * 2;
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    this.noiseBuffer = buf;

    this.startAmbientWind();
  }

  setMuted(m: boolean) {
    this.muted = m;
    this.applyGain();
  }

  /** Master volume 0..1 (settings slider). */
  setVolume(v: number) {
    this.volume = Math.max(0, Math.min(1, v));
    this.applyGain();
  }

  getVolume(): number {
    return this.volume;
  }

  private applyGain() {
    if (this.master) this.master.gain.value = this.muted ? 0 : this.volume;
  }

  suspend() {
    if (this.ctx && this.ctx.state === 'running') void this.ctx.suspend();
  }

  resume() {
    if (this.ctx && this.ctx.state === 'suspended') void this.ctx.resume();
  }

  dispose() {
    this.stopAmbientWind();
    if (this.ctx) void this.ctx.close();
    this.ctx = null;
    this.master = null;
  }

  // ------------------------------------------------------------------ utils

  private now(): number {
    return this.ctx ? this.ctx.currentTime : 0;
  }

  private noise(opts: {
    t?: number;
    dur: number;
    gain: number;
    attack?: number;
    filter?: BiquadFilterType;
    freq?: number;
    q?: number;
    freqEnd?: number;
    playbackRate?: number;
  }) {
    if (!this.ctx || !this.master || !this.noiseBuffer) return;
    const t = this.now() + (opts.t ?? 0);
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;
    src.playbackRate.value = opts.playbackRate ?? 1;
    const g = this.ctx.createGain();
    const f = this.ctx.createBiquadFilter();
    f.type = opts.filter ?? 'lowpass';
    f.frequency.setValueAtTime(opts.freq ?? 4000, t);
    if (opts.freqEnd !== undefined) {
      f.frequency.exponentialRampToValueAtTime(Math.max(40, opts.freqEnd), t + opts.dur);
    }
    f.Q.value = opts.q ?? 0.8;
    const atk = opts.attack ?? 0.002;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(opts.gain, t + atk);
    g.gain.exponentialRampToValueAtTime(0.0001, t + opts.dur);
    src.connect(f).connect(g).connect(this.master);
    src.start(t);
    src.stop(t + opts.dur + 0.05);
  }

  private tone(opts: {
    t?: number;
    dur: number;
    gain: number;
    freq: number;
    freqEnd?: number;
    type?: OscillatorType;
  }) {
    if (!this.ctx || !this.master) return;
    const t = this.now() + (opts.t ?? 0);
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = opts.type ?? 'sine';
    osc.frequency.setValueAtTime(opts.freq, t);
    if (opts.freqEnd !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(30, opts.freqEnd), t + opts.dur);
    }
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(opts.gain, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + opts.dur);
    osc.connect(g).connect(this.master);
    osc.start(t);
    osc.stop(t + opts.dur + 0.05);
  }

  // ---------------------------------------------------------------- gameplay

  /** Player gunshot — layered crack + body thump + tail, per weapon class. */
  gunshot(kind: 'rifle' | 'shotgun' | 'sniper' | 'pistol' = 'rifle') {
    if (!this.ctx) return;
    if (kind === 'shotgun') {
      // big boom — wide low body + loose high crack
      this.noise({ dur: 0.16, gain: 1.0, freq: 4200, freqEnd: 420, filter: 'lowpass' });
      this.noise({ dur: 0.06, gain: 0.6, freq: 1700, filter: 'highpass', q: 0.4 });
      this.tone({ dur: 0.2, gain: 0.85, freq: 110, freqEnd: 38, type: 'triangle' });
      this.noise({ t: 0.08, dur: 0.42, gain: 0.14, freq: 800, freqEnd: 160 });
      return;
    }
    if (kind === 'sniper') {
      // sharp, loud, long crack
      this.noise({ dur: 0.13, gain: 1.05, freq: 7800, freqEnd: 800, filter: 'lowpass' });
      this.noise({ dur: 0.05, gain: 0.7, freq: 3000, filter: 'highpass', q: 0.5 });
      this.tone({ dur: 0.17, gain: 0.75, freq: 165, freqEnd: 46, type: 'triangle' });
      this.noise({ t: 0.09, dur: 0.6, gain: 0.12, freq: 1400, freqEnd: 240 });
      return;
    }
    if (kind === 'pistol') {
      // snappy short report
      this.noise({ dur: 0.06, gain: 0.8, freq: 5200, freqEnd: 1100, filter: 'lowpass' });
      this.noise({ dur: 0.035, gain: 0.5, freq: 2600, filter: 'highpass', q: 0.6 });
      this.tone({ dur: 0.08, gain: 0.5, freq: 200, freqEnd: 70, type: 'triangle' });
      this.noise({ t: 0.05, dur: 0.16, gain: 0.07, freq: 1500, freqEnd: 400 });
      return;
    }
    // rifle (default)
    this.noise({ dur: 0.09, gain: 0.9, freq: 6500, freqEnd: 900, filter: 'lowpass' });
    this.noise({ dur: 0.05, gain: 0.65, freq: 2400, filter: 'highpass', q: 0.5 });
    this.tone({ dur: 0.12, gain: 0.7, freq: 150, freqEnd: 55, type: 'triangle' });
    this.noise({ t: 0.055, dur: 0.05, gain: 0.18, freq: 3000, filter: 'bandpass', q: 2 });
    this.noise({ t: 0.07, dur: 0.28, gain: 0.1, freq: 1200, freqEnd: 300 });
  }

  /** Knife swing whoosh. */
  meleeSwing() {
    if (!this.ctx) return;
    this.noise({ dur: 0.16, gain: 0.3, freq: 2400, freqEnd: 500, filter: 'bandpass', q: 1.4, attack: 0.02 });
  }

  /** Blade impact — meaty thud. */
  knifeHit() {
    if (!this.ctx) return;
    this.noise({ dur: 0.09, gain: 0.5, freq: 900, freqEnd: 180 });
    this.tone({ dur: 0.1, gain: 0.35, freq: 130, freqEnd: 55, type: 'triangle' });
  }

  /** Explosive detonation (grenade launcher). */
  explosion(dist = 0) {
    if (!this.ctx) return;
    const att = Math.min(1, 30 / Math.max(4, dist));
    this.noise({ dur: 0.5, gain: 0.9 * att, freq: 2400, freqEnd: 90, attack: 0.004 });
    this.tone({ dur: 0.45, gain: 0.7 * att, freq: 95, freqEnd: 30, type: 'sawtooth' });
    this.noise({ t: 0.1, dur: 0.8, gain: 0.2 * att, freq: 700, freqEnd: 120 });
  }

  /** Enemy gunfire heard from `dist` meters. */
  enemyShot(dist: number, heavy = false) {
    if (!this.ctx) return;
    const d = Math.max(4, dist);
    const att = Math.min(1, 22 / d) * (heavy ? 1.25 : 1);
    const lp = Math.max(500, 5200 - d * 90);
    this.noise({ dur: 0.11, gain: 0.55 * att, freq: lp, freqEnd: lp * 0.2 });
    this.tone({ dur: 0.1, gain: 0.35 * att, freq: 120, freqEnd: 50, type: 'triangle' });
    if (d < 60) this.noise({ t: 0.08, dur: 0.3, gain: 0.06 * att, freq: 900, freqEnd: 200 });
  }

  /** Sniper laser charge whine before the shot. */
  sniperCharge(dist: number) {
    if (!this.ctx) return;
    const att = Math.min(1, 30 / Math.max(4, dist));
    this.tone({ dur: 0.7, gain: 0.08 * att, freq: 900, freqEnd: 1750, type: 'sawtooth' });
  }

  dryFire() {
    this.noise({ dur: 0.04, gain: 0.25, freq: 2800, filter: 'bandpass', q: 3 });
    this.tone({ dur: 0.03, gain: 0.12, freq: 2200, type: 'square' });
  }

  magOut() {
    this.noise({ dur: 0.06, gain: 0.3, freq: 1800, filter: 'bandpass', q: 2 });
    this.tone({ dur: 0.05, gain: 0.15, freq: 320, type: 'square' });
  }

  magIn() {
    this.noise({ dur: 0.07, gain: 0.35, freq: 1200, filter: 'bandpass', q: 1.6 });
    this.tone({ t: 0.02, dur: 0.05, gain: 0.2, freq: 240, type: 'square' });
  }

  boltRack() {
    this.noise({ dur: 0.05, gain: 0.3, freq: 2600, filter: 'bandpass', q: 2.5 });
    this.noise({ t: 0.09, dur: 0.06, gain: 0.32, freq: 1700, filter: 'bandpass', q: 2.5 });
  }

  hitmarker(kill = false, head = false) {
    if (kill) {
      this.tone({ dur: 0.05, gain: 0.3, freq: head ? 1500 : 1150, type: 'square' });
      this.tone({ t: 0.06, dur: 0.09, gain: 0.3, freq: head ? 900 : 700, type: 'square' });
    } else {
      this.tone({ dur: 0.035, gain: 0.22, freq: head ? 1600 : 1250, type: 'square' });
    }
  }

  bulletImpactNear() {
    this.noise({ dur: 0.08, gain: 0.3, freq: 3800, freqEnd: 500 });
  }

  playerHurt() {
    this.noise({ dur: 0.15, gain: 0.5, freq: 500, freqEnd: 120 });
    this.tone({ dur: 0.18, gain: 0.4, freq: 90, freqEnd: 45, type: 'sine' });
  }

  heartbeat() {
    this.tone({ dur: 0.12, gain: 0.28, freq: 62, freqEnd: 40 });
    this.tone({ t: 0.22, dur: 0.1, gain: 0.2, freq: 58, freqEnd: 38 });
  }

  pickup(kind: 'ammo' | 'health') {
    if (kind === 'ammo') {
      this.noise({ dur: 0.06, gain: 0.25, freq: 2000, filter: 'bandpass', q: 2 });
      this.tone({ t: 0.07, dur: 0.09, gain: 0.22, freq: 660, type: 'triangle' });
      this.tone({ t: 0.16, dur: 0.12, gain: 0.22, freq: 880, type: 'triangle' });
    } else {
      this.tone({ dur: 0.12, gain: 0.2, freq: 520, type: 'sine' });
      this.tone({ t: 0.1, dur: 0.16, gain: 0.2, freq: 780, type: 'sine' });
    }
  }

  footstep(sprinting: boolean) {
    this.noise({
      dur: sprinting ? 0.09 : 0.12,
      gain: sprinting ? 0.16 : 0.09,
      freq: 700 + Math.random() * 500,
      freqEnd: 180,
      attack: 0.004,
    });
  }

  jumpLand(hard: boolean) {
    this.noise({ dur: 0.12, gain: hard ? 0.3 : 0.16, freq: 600, freqEnd: 150 });
  }

  enemyDeath(dist: number) {
    const att = Math.min(1, 25 / Math.max(4, dist));
    this.noise({ dur: 0.25, gain: 0.2 * att, freq: 800, freqEnd: 150 });
    this.tone({ dur: 0.3, gain: 0.15 * att, freq: 110, freqEnd: 55, type: 'triangle' });
  }

  bossSpawnRoar() {
    if (!this.ctx) return;
    this.tone({ dur: 1.4, gain: 0.5, freq: 70, freqEnd: 38, type: 'sawtooth' });
    this.tone({ dur: 1.2, gain: 0.35, freq: 105, freqEnd: 50, type: 'square' });
    this.noise({ dur: 1.6, gain: 0.28, freq: 400, freqEnd: 90, attack: 0.15 });
  }

  bossDeath() {
    this.tone({ dur: 1.1, gain: 0.45, freq: 160, freqEnd: 30, type: 'sawtooth' });
    this.noise({ t: 0.1, dur: 0.9, gain: 0.4, freq: 2500, freqEnd: 100 });
    this.tone({ t: 0.5, dur: 0.8, gain: 0.3, freq: 60, freqEnd: 28 });
  }

  alertPing() {
    this.tone({ dur: 0.14, gain: 0.16, freq: 980, type: 'square' });
    this.tone({ t: 0.16, dur: 0.14, gain: 0.16, freq: 740, type: 'square' });
  }

  uiClick() {
    this.tone({ dur: 0.05, gain: 0.18, freq: 1400, type: 'square' });
    this.tone({ t: 0.04, dur: 0.06, gain: 0.14, freq: 2100, type: 'square' });
  }

  deploy() {
    this.tone({ dur: 0.3, gain: 0.2, freq: 320, freqEnd: 480, type: 'triangle' });
    this.noise({ t: 0.05, dur: 0.4, gain: 0.12, freq: 1000, freqEnd: 2600, attack: 0.1 });
  }

  // ---------------------------------------------------------------- ambient

  private startAmbientWind() {
    if (!this.ctx || !this.master || !this.noiseBuffer || this.windSource) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;
    src.playbackRate.value = 0.35;
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 420;
    const g = this.ctx.createGain();
    g.gain.value = 0.05;
    // slow LFO on wind volume
    const lfo = this.ctx.createOscillator();
    lfo.frequency.value = 0.13;
    const lfoGain = this.ctx.createGain();
    lfoGain.gain.value = 0.022;
    lfo.connect(lfoGain).connect(g.gain);
    src.connect(lp).connect(g).connect(this.master);
    src.start();
    lfo.start();
    this.windSource = src;
    this.windGain = g;
  }

  private stopAmbientWind() {
    if (this.windSource) {
      try {
        this.windSource.stop();
      } catch {
        /* already stopped */
      }
      this.windSource = null;
    }
    this.windGain = null;
  }

  get isMuted() {
    return this.muted;
  }
}
