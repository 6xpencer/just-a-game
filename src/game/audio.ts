/**
 * Procedural sound engine — every sound is synthesized with WebAudio,
 * no external audio assets required.
 * Military FPS style: layered noise bursts for gunfire, tonal blips for UI.
 *
 * Background ambience comes in two DISTINCT beds, crossfaded by game state:
 *   menu — eerie thriller drone (beating sub-bass, dissonant shimmer, moaning
 *          wind, random ghostly wails / metal creaks / heart-thumps / tolls)
 *   game — battlefield bed (desert wind, gusts, distant booms + far gunfire)
 */

/** Which background bed is active (crossfaded by game state). */
export type AmbienceMode = 'off' | 'menu' | 'game';

export class SoundEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private muted = false;
  private volume = 0.55;

  // ambience system — two distinct background beds
  private ambBus: GainNode | null = null;
  private menuGain: GainNode | null = null;
  private gameGain: GainNode | null = null;
  private revSend: GainNode | null = null;
  private ambMode: AmbienceMode = 'off';
  private ambVol = 0.85;
  private ambTimer: number | null = null;
  private nextMenuEv = 0;
  private nextGameEv = 0;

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

    this.buildAmbience();
    this.applyAmbience(true);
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

  /** Switch the background bed — 'menu' eerie drone | 'game' battlefield | 'off'. */
  setAmbience(mode: AmbienceMode) {
    this.ambMode = mode;
    this.applyAmbience(false);
  }

  /** Ambience bed volume 0..1 (settings slider). */
  setAmbVolume(v: number) {
    this.ambVol = Math.max(0, Math.min(1, v));
    if (this.ambBus) this.ambBus.gain.setTargetAtTime(this.ambVol, this.now(), 0.2);
  }

  /** Debug/verify snapshot of the ambience state. */
  ambSnapshot() {
    return {
      mode: this.ambMode,
      state: this.ctx ? this.ctx.state : 'no-ctx',
      menu: this.menuGain ? Number(this.menuGain.gain.value.toFixed(3)) : 0,
      game: this.gameGain ? Number(this.gameGain.gain.value.toFixed(3)) : 0,
    };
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
    if (this.ambTimer !== null) {
      window.clearInterval(this.ambTimer);
      this.ambTimer = null;
    }
    if (this.ctx) void this.ctx.close();
    this.ctx = null;
    this.master = null;
    this.ambBus = null;
    this.menuGain = null;
    this.gameGain = null;
    this.revSend = null;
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
    to?: AudioNode;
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
    src.connect(f).connect(g).connect(opts.to ?? this.master);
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
    to?: AudioNode;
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
    osc.connect(g).connect(opts.to ?? this.master);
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

  // ---------------------------------------------------------------- ambience
  //
  // Two distinct background beds, crossfaded by game state:
  //   menu — eerie thriller drone: beating sub-bass, dissonant shimmer,
  //          hollow moaning wind, random wails / creaks / thumps / tolls
  //   game — battlefield bed: desert wind, gusts, distant booms + far gunfire
  //

  private buildAmbience() {
    if (!this.ctx || !this.master || !this.noiseBuffer || this.ambBus) return;
    const ctx = this.ctx;

    // ambience bus (user "ambience volume") + a dark reverb for spooky events
    this.ambBus = ctx.createGain();
    this.ambBus.gain.value = this.ambVol;
    this.ambBus.connect(this.master);
    const conv = ctx.createConvolver();
    conv.buffer = this.makeImpulse(2.6, 2.2);
    conv.connect(this.ambBus);
    this.revSend = ctx.createGain();
    this.revSend.gain.value = 1;
    this.revSend.connect(conv);

    // bed master fades (crossfade targets are set by applyAmbience)
    this.menuGain = ctx.createGain();
    this.menuGain.gain.value = 0;
    this.menuGain.connect(this.ambBus);
    this.gameGain = ctx.createGain();
    this.gameGain.gain.value = 0;
    this.gameGain.connect(this.ambBus);

    // ---------------- MENU BED — eerie thriller drone ----------------
    const mg = this.menuGain;
    // beating sub-bass (two slightly detuned sines = slow dread pulse)
    this.droneOsc('sine', 48, 0.15, mg);
    this.droneOsc('sine', 48.7, 0.12, mg);
    // dark mid drone, slowly breathing
    const mid = this.droneOsc('triangle', 96, 0.05, mg, 300);
    if (mid) {
      const midLfo = ctx.createOscillator();
      midLfo.frequency.value = 0.05;
      const midLfoG = ctx.createGain();
      midLfoG.gain.value = 0.022;
      midLfo.connect(midLfoG).connect(mid.gain);
      midLfo.start();
    }
    // dissonant shimmer — a minor second rubbing in the highs
    const shimLP = ctx.createBiquadFilter();
    shimLP.type = 'lowpass';
    shimLP.frequency.value = 900;
    shimLP.connect(mg);
    this.droneOsc('sine', 196, 0.012, shimLP);
    this.droneOsc('sine', 207.5, 0.011, shimLP);
    // hollow moaning wind — bandpassed noise, drifting
    const moan = ctx.createBufferSource();
    moan.buffer = this.noiseBuffer;
    moan.loop = true;
    moan.playbackRate.value = 0.5;
    const moanBP = ctx.createBiquadFilter();
    moanBP.type = 'bandpass';
    moanBP.frequency.value = 520;
    moanBP.Q.value = 2.4;
    const moanG = ctx.createGain();
    moanG.gain.value = 0.03;
    const moanLfo = ctx.createOscillator();
    moanLfo.frequency.value = 0.07;
    const moanLfoG = ctx.createGain();
    moanLfoG.gain.value = 0.017;
    moanLfo.connect(moanLfoG).connect(moanG.gain);
    const moanFzLfo = ctx.createOscillator();
    moanFzLfo.frequency.value = 0.045;
    const moanFzG = ctx.createGain();
    moanFzG.gain.value = 210;
    moanFzLfo.connect(moanFzG).connect(moanBP.frequency);
    moan.connect(moanBP).connect(moanG).connect(mg);
    moan.start();
    moanLfo.start();
    moanFzLfo.start();

    // ---------------- GAME BED — battlefield ambience ----------------
    const gg = this.gameGain;
    // low desert wind (the old ambient wind, now game-only)
    const wind = ctx.createBufferSource();
    wind.buffer = this.noiseBuffer;
    wind.loop = true;
    wind.playbackRate.value = 0.35;
    const windLP = ctx.createBiquadFilter();
    windLP.type = 'lowpass';
    windLP.frequency.value = 420;
    const windG = ctx.createGain();
    windG.gain.value = 0.05;
    const windLfo = ctx.createOscillator();
    windLfo.frequency.value = 0.13;
    const windLfoG = ctx.createGain();
    windLfoG.gain.value = 0.022;
    windLfo.connect(windLfoG).connect(windG.gain);
    wind.connect(windLP).connect(windG).connect(gg);
    wind.start();
    windLfo.start();
    // higher gust layer
    const gust = ctx.createBufferSource();
    gust.buffer = this.noiseBuffer;
    gust.loop = true;
    gust.playbackRate.value = 0.8;
    const gustBP = ctx.createBiquadFilter();
    gustBP.type = 'bandpass';
    gustBP.frequency.value = 950;
    gustBP.Q.value = 0.9;
    const gustG = ctx.createGain();
    gustG.gain.value = 0.016;
    const gustLfo = ctx.createOscillator();
    gustLfo.frequency.value = 0.09;
    const gustLfoG = ctx.createGain();
    gustLfoG.gain.value = 0.011;
    gustLfo.connect(gustLfoG).connect(gustG.gain);
    gust.connect(gustBP).connect(gustG).connect(gg);
    gust.start();
    gustLfo.start();

    // one shared event scheduler for both beds
    this.nextMenuEv = ctx.currentTime + 1.2;
    this.nextGameEv = ctx.currentTime + 0.8;
    this.ambTimer = window.setInterval(() => this.ambTick(), 900);
  }

  /** Droning helper — returns the gain node so callers can attach LFOs. */
  private droneOsc(
    type: OscillatorType,
    freq: number,
    gain: number,
    dest: AudioNode,
    lp?: number
  ): GainNode | null {
    if (!this.ctx) return null;
    const osc = this.ctx.createOscillator();
    osc.type = type;
    osc.frequency.value = freq;
    const g = this.ctx.createGain();
    g.gain.value = gain;
    if (lp) {
      const f = this.ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = lp;
      osc.connect(g).connect(f).connect(dest);
    } else {
      osc.connect(g).connect(dest);
    }
    osc.start();
    return g;
  }

  /** Procedural impulse response — exponentially decaying noise (dark hall). */
  private makeImpulse(seconds: number, decay: number): AudioBuffer | null {
    if (!this.ctx) return null;
    const len = Math.floor(this.ctx.sampleRate * seconds);
    const buf = this.ctx.createBuffer(2, len, this.ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c);
      for (let i = 0; i < len; i++) {
        d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
      }
    }
    return buf;
  }

  private applyAmbience(immediate: boolean) {
    if (!this.ctx) return;
    const t = this.now();
    const set = (g: GainNode | null, target: number) => {
      if (!g) return;
      if (immediate) g.gain.setValueAtTime(target, t);
      else g.gain.setTargetAtTime(target, t, 1.1);
    };
    set(this.menuGain, this.ambMode === 'menu' ? 1 : 0);
    set(this.gameGain, this.ambMode === 'game' ? 1 : 0);
  }

  /** Background-bed event scheduler (eerie menu events / distant war). */
  private ambTick() {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    if (
      this.ambMode === 'menu' &&
      this.menuGain &&
      this.menuGain.gain.value > 0.08 &&
      t >= this.nextMenuEv
    ) {
      this.eerieEvent();
      this.nextMenuEv = t + 4.5 + Math.random() * 8;
    }
    if (
      this.ambMode === 'game' &&
      this.gameGain &&
      this.gameGain.gain.value > 0.08 &&
      t >= this.nextGameEv
    ) {
      this.warEvent();
      this.nextGameEv = t + 2.8 + Math.random() * 6;
    }
  }

  // ------------------------------------------- menu bed: eerie thriller events

  /** Ghostly descending wail with vibrato, drenched in reverb. */
  private eerieWail() {
    if (!this.ctx || !this.menuGain || !this.revSend) return;
    const t = this.now();
    const dur = 2.2 + Math.random() * 1.4;
    const f0 = 640 + Math.random() * 360;
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(f0, t);
    osc.frequency.exponentialRampToValueAtTime(f0 * (0.5 + Math.random() * 0.15), t + dur);
    const vib = this.ctx.createOscillator();
    vib.frequency.value = 4.5 + Math.random() * 1.5;
    const vibG = this.ctx.createGain();
    vibG.gain.value = 8 + Math.random() * 7;
    vib.connect(vibG).connect(osc.frequency);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.022 + Math.random() * 0.014, t + dur * 0.4);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    const send = this.ctx.createGain();
    send.gain.value = 0.9;
    osc.connect(g);
    g.connect(this.menuGain);
    g.connect(send).connect(this.revSend);
    osc.start(t);
    vib.start(t);
    osc.stop(t + dur + 0.1);
    vib.stop(t + dur + 0.1);
  }

  /** Rusty metal creak — a few descending bandpass blips. */
  private eerieCreak() {
    if (!this.menuGain) return;
    const n = 2 + Math.floor(Math.random() * 3);
    let f = 300 + Math.random() * 500;
    for (let i = 0; i < n; i++) {
      this.noise({
        t: i * (0.09 + Math.random() * 0.07),
        dur: 0.05 + Math.random() * 0.04,
        gain: 0.045,
        freq: f,
        filter: 'bandpass',
        q: 5,
        attack: 0.01,
        to: this.menuGain,
      });
      f *= 0.82;
    }
  }

  /** Dread heartbeat — two muffled sub thumps. */
  private eerieThump() {
    if (!this.menuGain) return;
    this.tone({ dur: 0.32, gain: 0.17, freq: 54, freqEnd: 30, type: 'sine', to: this.menuGain });
    this.tone({ t: 0.34, dur: 0.26, gain: 0.11, freq: 50, freqEnd: 28, type: 'sine', to: this.menuGain });
  }

  /** Cold whisper — breathy filtered noise. */
  private eerieWhisper() {
    if (!this.menuGain) return;
    this.noise({
      dur: 0.5 + Math.random() * 0.5,
      gain: 0.013,
      freq: 3200,
      freqEnd: 1400,
      filter: 'bandpass',
      q: 1.1,
      attack: 0.12,
      to: this.menuGain,
    });
  }

  /** Ominous dissonant toll, deep in reverb. */
  private eerieToll() {
    if (!this.ctx || !this.menuGain || !this.revSend) return;
    const t = this.now();
    const parts: Array<[number, number]> = [
      [109, 0.05],
      [164.8, 0.028],
    ];
    for (const [f, gv] of parts) {
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = f;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(gv, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 2.4);
      const send = this.ctx.createGain();
      send.gain.value = 0.8;
      osc.connect(g);
      g.connect(this.menuGain);
      g.connect(send).connect(this.revSend);
      osc.start(t);
      osc.stop(t + 2.5);
    }
  }

  private eerieEvent() {
    const pick = Math.random();
    if (pick < 0.26) this.eerieWail();
    else if (pick < 0.5) this.eerieCreak();
    else if (pick < 0.72) this.eerieThump();
    else if (pick < 0.88) this.eerieWhisper();
    else this.eerieToll();
  }

  // ------------------------------------------- game bed: distant war events

  /** Far-off explosion rumble. */
  private warBoom() {
    if (!this.gameGain) return;
    const att = 0.4 + Math.random() * 0.5;
    this.noise({
      dur: 1.2 + Math.random() * 0.7,
      gain: 0.085 * att,
      freq: 170,
      freqEnd: 55,
      attack: 0.09,
      to: this.gameGain,
    });
    this.tone({ dur: 1.3, gain: 0.07 * att, freq: 58, freqEnd: 26, type: 'sine', to: this.gameGain });
  }

  /** Distant firefight — a crackle burst of far gunfire. */
  private warGunfire() {
    if (!this.gameGain) return;
    const shots = 4 + Math.floor(Math.random() * 5);
    for (let i = 0; i < shots; i++) {
      this.noise({
        t: i * (0.07 + Math.random() * 0.07),
        dur: 0.035,
        gain: 0.02 + Math.random() * 0.02,
        freq: 1500 + Math.random() * 900,
        filter: 'bandpass',
        q: 1.6,
        to: this.gameGain,
      });
    }
    this.noise({ t: shots * 0.09, dur: 0.5, gain: 0.02, freq: 520, freqEnd: 140, to: this.gameGain });
  }

  /** Long low rumble swell. */
  private warRumble() {
    if (!this.gameGain) return;
    this.noise({ dur: 2.6, gain: 0.032, freq: 95, attack: 1.0, to: this.gameGain });
  }

  private warEvent() {
    const pick = Math.random();
    if (pick < 0.42) this.warBoom();
    else if (pick < 0.8) this.warGunfire();
    else this.warRumble();
  }

  get isMuted() {
    return this.muted;
  }
}
