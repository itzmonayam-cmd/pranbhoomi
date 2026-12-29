// Procedural Bengali Web Audio Synthesizer — Zero external audio files.
// Routes all voices through a shared DynamicsCompressorNode (threshold = -14 dB, ratio = 6:1, masterGain = 0.72).
// Optimized for Mobile WebView: persistent ambient rain bed, strict onended .disconnect() cleanup,
// simultaneous voice cap, and sample-accurate Web Audio timeline scheduling (zero setTimeout SFX).

export type ElementSoundType =
  | 'Agni'
  | 'Nodi'
  | 'Briksho'
  | 'Bidyut'
  | 'Chhaya'
  | 'Mati'
  | 'Batash'
  | 'Pran';

export type MusicScene = 'none' | 'title' | 'overworld' | 'battle' | 'boss';

const MAX_ACTIVE_VOICES = 14;
const ESSENTIAL_VOICE_HEADROOM = 4;

export class SoundEngine {
  private ctx: AudioContext | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private masterGain: GainNode | null = null;
  private rainSource: AudioBufferSourceNode | null = null;
  private rainGain: GainNode | null = null;
  private rainFilter: BiquadFilterNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  private muted = false;
  private unlocked = false;
  private visibilityBound = false;
  private scene: MusicScene = 'none';
  private motifTimer: number | null = null;
  private motifStep = 0;
  private activeVoices = 0;

  // Bhatiyali / Baul-inspired Bengali folk pentatonic scale frequencies (Sa, Re, Ga, Pa, Dha, high Sa)
  private readonly overworldScale = [196.0, 220.0, 246.94, 293.66, 329.63, 392.0, 440.0];
  // Bhairav / Monsoon minor-inflected tactical battle scale
  private readonly battleScale = [146.83, 155.56, 185.0, 196.0, 220.0, 233.08, 277.18, 293.66];

  public isMuted(): boolean {
    return this.muted;
  }

  public getActiveVoiceCount(): number {
    return this.activeVoices;
  }

  public setMuted(mute: boolean): void {
    this.muted = mute;
    if (this.masterGain && this.ctx) {
      const now = this.ctx.currentTime;
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setTargetAtTime(this.muted ? 0.0001 : 0.72, now, 0.04);
    }
  }

  public toggleMute(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  public unlock(): void {
    if (typeof window === 'undefined') return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    if (!this.ctx) {
      try {
        this.ctx = new AudioCtx({ latencyHint: 'interactive' });
        this.compressor = this.ctx.createDynamicsCompressor();
        this.compressor.threshold.value = -14;
        this.compressor.knee.value = 12;
        this.compressor.ratio.value = 6;
        this.compressor.attack.value = 0.004;
        this.compressor.release.value = 0.18;

        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.value = this.muted ? 0.0001 : 0.72;

        this.compressor.connect(this.masterGain);
        this.masterGain.connect(this.ctx.destination);

        this.noiseBuffer = this.buildNoiseBuffer(this.ctx, 2.0);
        this.startRainBed();
        this.bindVisibilityLifecycle();
      } catch {
        return;
      }
    }

    if (this.ctx.state === 'suspended' && (typeof document === 'undefined' || !document.hidden)) {
      void this.ctx.resume();
    }
    this.unlocked = true;
    this.updateRainLevel();
    this.ensureMotifLoop();
  }

  private bindVisibilityLifecycle(): void {
    if (this.visibilityBound || typeof document === 'undefined') return;
    this.visibilityBound = true;
    document.addEventListener('visibilitychange', () => {
      if (!this.ctx) return;
      if (document.hidden) {
        if (this.ctx.state === 'running') {
          void this.ctx.suspend();
        }
      } else if (this.unlocked && this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
    });
  }

  public setScene(scene: MusicScene): void {
    if (this.scene === scene) return;
    this.scene = scene;
    this.motifStep = 0;
    this.updateRainLevel();
    this.ensureMotifLoop();
  }

  private canSpawnVoice(essential = false): boolean {
    const cap = essential ? MAX_ACTIVE_VOICES + ESSENTIAL_VOICE_HEADROOM : MAX_ACTIVE_VOICES;
    return this.activeVoices < cap;
  }

  private registerVoice(primary: AudioScheduledSourceNode, nodesToDisconnect: AudioNode[]): void {
    this.activeVoices += 1;
    let cleaned = false;
    primary.onended = () => {
      if (cleaned) return;
      cleaned = true;
      this.activeVoices = Math.max(0, this.activeVoices - 1);
      for (let i = 0; i < nodesToDisconnect.length; i++) {
        try {
          nodesToDisconnect[i].disconnect();
        } catch {
          // Ignore already-disconnected nodes
        }
      }
    };
  }

  private buildNoiseBuffer(ctx: AudioContext, seconds: number): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * seconds);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let last = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      // Gently pink-ish weighted noise for natural monsoon rain and elemental textures
      last = (last + 0.08 * white) / 1.08;
      data[i] = white * 0.65 + last * 0.35;
    }
    return buffer;
  }

  private startRainBed(): void {
    if (!this.ctx || !this.compressor || !this.noiseBuffer || this.rainSource) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 950;
    filter.Q.value = 0.75;

    const gain = this.ctx.createGain();
    gain.gain.value = 0.0001;

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.compressor);
    src.start();

    this.rainSource = src;
    this.rainFilter = filter;
    this.rainGain = gain;
  }

  private updateRainLevel(): void {
    if (!this.ctx || !this.rainGain || !this.rainFilter) return;
    const now = this.ctx.currentTime;
    let target = 0.0001;
    let cutoff = 900;
    if (this.scene === 'title') {
      target = 0.028;
      cutoff = 850;
    } else if (this.scene === 'overworld') {
      target = 0.036;
      cutoff = 1050;
    } else if (this.scene === 'battle') {
      target = 0.03;
      cutoff = 1200;
    } else if (this.scene === 'boss') {
      target = 0.055;
      cutoff = 1450;
    }
    this.rainFilter.frequency.cancelScheduledValues(now);
    this.rainGain.gain.cancelScheduledValues(now);
    this.rainFilter.frequency.setTargetAtTime(cutoff, now, 0.25);
    this.rainGain.gain.setTargetAtTime(target, now, 0.3);
  }

  private ensureMotifLoop(): void {
    if (this.motifTimer !== null) {
      window.clearInterval(this.motifTimer);
      this.motifTimer = null;
    }
    if (!this.unlocked || this.scene === 'none') return;

    const intervalMs =
      this.scene === 'boss' ? 420 : this.scene === 'battle' ? 480 : 720;

    this.motifTimer = window.setInterval(() => {
      if (!this.ctx || !this.compressor || this.muted || this.ctx.state !== 'running') return;
      if (typeof document !== 'undefined' && document.hidden) return;
      this.tickMotif();
    }, intervalMs);
  }

  private tickMotif(): void {
    if (!this.ctx || !this.compressor || !this.canSpawnVoice(false)) return;
    const step = this.motifStep++;

    if (this.scene === 'overworld' || this.scene === 'title') {
      // Soft pentatonic Ektara / Dotara folk pluck pattern with rests
      const pattern = [0, 3, -1, 4, 2, -1, 5, 3, 1, -1, 3, 0, -1, -1, 2, 3];
      const idx = pattern[step % pattern.length];
      if (step % 8 === 0) {
        this.playEktaraPluck(this.overworldScale[0] * 0.5, 0.055, 1.3, true);
      }
      if (idx >= 0) {
        const freq = this.overworldScale[idx % this.overworldScale.length];
        this.playEktaraPluck(freq, 0.065, 0.62, step % 3 === 0);
      }
    } else if (this.scene === 'battle' || this.scene === 'boss') {
      // Driving Tabla / Dhol tactical pulse + Bhairav folk pluck
      const isBoss = this.scene === 'boss';
      const beat = step % 8;
      if (beat === 0 || beat === 3 || (isBoss && beat === 6)) {
        this.playDholPulse(isBoss ? 68 : 78, isBoss ? 0.14 : 0.11, 0.22);
      } else if (beat === 2 || beat === 4 || beat === 7) {
        this.playTablaTap(isBoss ? 290 : 320, 0.045);
      }
      const melody = isBoss
        ? [0, 1, 3, -1, 5, 3, 2, 1]
        : [0, -1, 3, 4, -1, 3, 1, -1];
      const mIdx = melody[beat];
      if (mIdx >= 0) {
        const freq = this.battleScale[mIdx];
        this.playEktaraPluck(freq, isBoss ? 0.07 : 0.055, 0.36, true);
      }
    }
  }

  private ready(): boolean {
    if (!this.unlocked) this.unlock();
    return Boolean(this.ctx && this.compressor && !this.muted);
  }

  private playEktaraPluck(freq: number, gainPeak: number, dur: number, pitchBend: boolean): void {
    if (!this.ctx || !this.compressor || !this.canSpawnVoice(false)) return;
    const now = this.ctx.currentTime;

    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    if (pitchBend) {
      // Ektara signature upward string squeeze bend
      osc.frequency.setValueAtTime(freq * 0.96, now);
      osc.frequency.exponentialRampToValueAtTime(freq * 1.015, now + 0.08);
      osc.frequency.exponentialRampToValueAtTime(freq, now + Math.min(0.24, dur));
    } else {
      osc.frequency.setValueAtTime(freq, now);
    }

    const harmonic = this.ctx.createOscillator();
    harmonic.type = 'sine';
    harmonic.frequency.setValueAtTime(freq * 2, now);

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(freq * 4.5, now);
    filter.frequency.exponentialRampToValueAtTime(freq * 1.6, now + dur);

    const env = this.ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(gainPeak, now + 0.014);
    env.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    const harmGain = this.ctx.createGain();
    harmGain.gain.value = 0.28;

    osc.connect(filter);
    harmonic.connect(harmGain);
    harmGain.connect(filter);
    filter.connect(env);
    env.connect(this.compressor);

    this.registerVoice(osc, [osc, harmonic, harmGain, filter, env]);
    osc.start(now);
    harmonic.start(now);
    osc.stop(now + dur + 0.03);
    harmonic.stop(now + dur + 0.03);
  }

  private playDholPulse(baseFreq: number, peak: number, dur: number, offsetSec = 0): void {
    if (!this.ctx || !this.compressor || !this.canSpawnVoice(true)) return;
    const t0 = this.ctx.currentTime + offsetSec;
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(baseFreq * 1.75, t0);
    osc.frequency.exponentialRampToValueAtTime(baseFreq, t0 + 0.055);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.72, t0 + dur);

    const env = this.ctx.createGain();
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.linearRampToValueAtTime(peak, t0 + 0.008);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    osc.connect(env);
    env.connect(this.compressor);
    this.registerVoice(osc, [osc, env]);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  }

  private playTablaTap(freq: number, peak: number): void {
    if (!this.ctx || !this.compressor || !this.canSpawnVoice(false)) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq * 1.25, now);
    osc.frequency.exponentialRampToValueAtTime(freq, now + 0.03);

    const env = this.ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(peak, now + 0.004);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 0.09);

    osc.connect(env);
    env.connect(this.compressor);
    this.registerVoice(osc, [osc, env]);
    osc.start(now);
    osc.stop(now + 0.11);
  }

  // --- UI & Battle Feedback SFX ---

  public playUiHover(): void {
    if (!this.ready() || !this.ctx || !this.compressor || !this.canSpawnVoice(false)) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(660, now);
    osc.frequency.exponentialRampToValueAtTime(880, now + 0.035);

    const env = this.ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(0.045, now + 0.004);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 0.05);

    osc.connect(env);
    env.connect(this.compressor);
    this.registerVoice(osc, [osc, env]);
    osc.start(now);
    osc.stop(now + 0.06);
  }

  public playUiSelect(): void {
    if (!this.ready() || !this.ctx || !this.compressor || !this.canSpawnVoice(true)) return;
    const now = this.ctx.currentTime;
    // Crisp brass bell + wood click
    const carrier = this.ctx.createOscillator();
    const mod = this.ctx.createOscillator();
    const modGain = this.ctx.createGain();
    carrier.type = 'sine';
    carrier.frequency.setValueAtTime(587.33, now);
    carrier.frequency.setValueAtTime(880, now + 0.045);

    mod.type = 'sine';
    mod.frequency.setValueAtTime(587.33 * 2.41, now);
    modGain.gain.setValueAtTime(110, now);
    modGain.gain.exponentialRampToValueAtTime(4, now + 0.14);

    const env = this.ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(0.11, now + 0.005);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 0.18);

    mod.connect(modGain);
    modGain.connect(carrier.frequency);
    carrier.connect(env);
    env.connect(this.compressor);

    this.registerVoice(carrier, [carrier, mod, modGain, env]);
    carrier.start(now);
    mod.start(now);
    carrier.stop(now + 0.2);
    mod.stop(now + 0.2);
  }

  public playBattleStart(isBoss = false): void {
    if (!this.ready() || !this.ctx || !this.compressor) return;
    // Deep resonant Dhol/Tabla low-end pulse + temple brass gong (sample-accurate timeline)
    this.playDholPulse(isBoss ? 58 : 72, 0.28, 0.45, 0);
    this.playDholPulse(isBoss ? 65 : 84, 0.24, 0.4, 0.13);

    if (!this.canSpawnVoice(true)) return;
    const now = this.ctx.currentTime;
    const gong = this.ctx.createOscillator();
    const gongMod = this.ctx.createOscillator();
    const modGain = this.ctx.createGain();
    gong.type = 'sine';
    gong.frequency.setValueAtTime(isBoss ? 146.83 : 220, now);
    gongMod.type = 'triangle';
    gongMod.frequency.setValueAtTime((isBoss ? 146.83 : 220) * 1.414, now);
    modGain.gain.setValueAtTime(180, now);
    modGain.gain.exponentialRampToValueAtTime(10, now + 0.85);

    const env = this.ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(0.2, now + 0.02);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 0.95);

    gongMod.connect(modGain);
    modGain.connect(gong.frequency);
    gong.connect(env);
    env.connect(this.compressor);
    this.registerVoice(gong, [gong, gongMod, modGain, env]);
    gong.start(now);
    gongMod.start(now);
    gong.stop(now + 1.0);
    gongMod.stop(now + 1.0);
  }

  public playSurAwaken(): void {
    if (!this.ready() || !this.ctx || !this.compressor) return;
    // Sacred Alpona awakening: deep Dhol thump + rising golden pentatonic chime cascade
    this.playDholPulse(64, 0.3, 0.5);
    const notes = [293.66, 369.99, 440.0, 587.33, 739.99];
    for (let idx = 0; idx < notes.length; idx++) {
      if (!this.ctx || !this.compressor || !this.canSpawnVoice(true)) break;
      const freq = notes[idx];
      const t = this.ctx.currentTime + idx * 0.055;
      const osc = this.ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, t);

      const shimmer = this.ctx.createOscillator();
      shimmer.type = 'sine';
      shimmer.frequency.setValueAtTime(freq * 2, t);

      const env = this.ctx.createGain();
      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(0.14, t + 0.012);
      env.gain.exponentialRampToValueAtTime(0.0001, t + 0.42);

      osc.connect(env);
      shimmer.connect(env);
      env.connect(this.compressor);
      this.registerVoice(osc, [osc, shimmer, env]);
      osc.start(t);
      shimmer.start(t);
      osc.stop(t + 0.45);
      shimmer.stop(t + 0.45);
    }
  }

  public playPotBreak(): void {
    if (!this.ready() || !this.ctx || !this.compressor || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    this.playDholPulse(115, 0.22, 0.16);
    if (!this.canSpawnVoice(true)) return;

    const noise = this.ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1900, now);
    filter.Q.setValueAtTime(2.4, now);

    const env = this.ctx.createGain();
    env.gain.setValueAtTime(0.22, now);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 0.22);

    noise.connect(filter);
    filter.connect(env);
    env.connect(this.compressor);
    this.registerVoice(noise, [noise, filter, env]);
    noise.start(now);
    noise.stop(now + 0.24);
  }

  public playHealChime(): void {
    if (!this.ready() || !this.ctx || !this.compressor) return;
    const notes = [392.0, 493.88, 587.33, 783.99];
    for (let i = 0; i < notes.length; i++) {
      if (!this.ctx || !this.compressor || !this.canSpawnVoice(true)) break;
      const f = notes[i];
      const t = this.ctx.currentTime + i * 0.07;
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f, t);
      const env = this.ctx.createGain();
      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(0.12, t + 0.015);
      env.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
      osc.connect(env);
      env.connect(this.compressor);
      this.registerVoice(osc, [osc, env]);
      osc.start(t);
      osc.stop(t + 0.38);
    }
  }

  public playPranKoshThrow(): void {
    if (!this.ready() || !this.ctx || !this.compressor || !this.canSpawnVoice(true)) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(320, now);
    osc.frequency.exponentialRampToValueAtTime(760, now + 0.22);
    osc.frequency.exponentialRampToValueAtTime(480, now + 0.38);
    const env = this.ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(0.14, now + 0.03);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 0.4);
    osc.connect(env);
    env.connect(this.compressor);
    this.registerVoice(osc, [osc, env]);
    osc.start(now);
    osc.stop(now + 0.42);
  }

  public playPranKoshShake(shakeIndex: number): void {
    if (!this.ready() || !this.ctx || !this.compressor || !this.canSpawnVoice(true)) return;
    const now = this.ctx.currentTime;
    const base = 420 + shakeIndex * 55;
    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(base, now);
    osc.frequency.setValueAtTime(base * 1.18, now + 0.06);
    const env = this.ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(0.12, now + 0.01);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 0.16);
    osc.connect(env);
    env.connect(this.compressor);
    this.registerVoice(osc, [osc, env]);
    osc.start(now);
    osc.stop(now + 0.18);
  }

  public playPranKoshResult(caught: boolean): void {
    if (!this.ready() || !this.ctx || !this.compressor) return;
    if (caught) {
      this.playHealChime();
    } else if (this.canSpawnVoice(true)) {
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(310, now);
      osc.frequency.exponentialRampToValueAtTime(140, now + 0.25);
      const env = this.ctx.createGain();
      env.gain.setValueAtTime(0.14, now);
      env.gain.exponentialRampToValueAtTime(0.0001, now + 0.28);
      osc.connect(env);
      env.connect(this.compressor);
      this.registerVoice(osc, [osc, env]);
      osc.start(now);
      osc.stop(now + 0.3);
    }
  }

  // --- Elemental Move Synths ---

  public playMoveSynth(
    element: ElementSoundType | string,
    effectiveness: 'super' | 'resist' | 'neutral' = 'neutral'
  ): void {
    if (!this.ready() || !this.ctx || !this.compressor) return;

    switch (element) {
      case 'Agni':
        this.synthAgni();
        break;
      case 'Nodi':
        this.synthNodi();
        break;
      case 'Bidyut':
        this.synthBidyut();
        break;
      case 'Chhaya':
      case 'Pran':
        this.synthChhayaPran(element === 'Pran');
        break;
      case 'Briksho':
      case 'Mati':
      case 'Batash':
      default:
        this.synthOrganicEarthWind(element);
        break;
    }

    // Schedule impact hit directly on the AudioContext clock (+0.14s) — zero setTimeout jitter
    if (effectiveness === 'super') {
      this.playSuperEffectiveHit(0.14);
    } else if (effectiveness === 'resist') {
      this.playDholPulse(95, 0.12, 0.14, 0.14);
    } else {
      this.playDholPulse(82, 0.19, 0.2, 0.14);
    }
  }

  private synthAgni(): void {
    if (!this.ctx || !this.compressor || !this.noiseBuffer || !this.canSpawnVoice(true)) return;
    const now = this.ctx.currentTime;

    // Warm bandpass noise whoosh
    const whoosh = this.ctx.createBufferSource();
    whoosh.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(380, now);
    bp.frequency.exponentialRampToValueAtTime(1350, now + 0.18);
    bp.frequency.exponentialRampToValueAtTime(520, now + 0.42);
    bp.Q.value = 1.6;

    const env = this.ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(0.28, now + 0.05);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 0.45);

    whoosh.connect(bp);
    bp.connect(env);
    env.connect(this.compressor);
    this.registerVoice(whoosh, [whoosh, bp, env]);
    whoosh.start(now);
    whoosh.stop(now + 0.48);

    // Crackling highpass ember pops (single scheduled noise source with envelope bursts instead of 5 separate filter graphs)
    if (!this.canSpawnVoice(false)) return;
    const pop = this.ctx.createBufferSource();
    pop.buffer = this.noiseBuffer;
    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(2800, now + 0.05);
    const pEnv = this.ctx.createGain();
    pEnv.gain.setValueAtTime(0.0001, now);
    for (let i = 0; i < 4; i++) {
      const t = now + 0.05 + i * 0.075;
      pEnv.gain.setValueAtTime(0.14, t);
      pEnv.gain.exponentialRampToValueAtTime(0.0001, t + 0.035);
    }
    pop.connect(hp);
    hp.connect(pEnv);
    pEnv.connect(this.compressor);
    this.registerVoice(pop, [pop, hp, pEnv]);
    pop.start(now + 0.05);
    pop.stop(now + 0.34);
  }

  private synthNodi(): void {
    if (!this.ctx || !this.compressor || !this.noiseBuffer || !this.canSpawnVoice(true)) return;
    const now = this.ctx.currentTime;

    // Sweeping resonant lowpass water surge (300 Hz -> 1400 Hz -> 400 Hz)
    const surge = this.ctx.createBufferSource();
    surge.buffer = this.noiseBuffer;
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.setValueAtTime(5.2, now);
    lp.frequency.setValueAtTime(300, now);
    lp.frequency.exponentialRampToValueAtTime(1400, now + 0.22);
    lp.frequency.exponentialRampToValueAtTime(400, now + 0.5);

    const tone = this.ctx.createOscillator();
    tone.type = 'sine';
    tone.frequency.setValueAtTime(240, now);
    tone.frequency.exponentialRampToValueAtTime(480, now + 0.22);
    tone.frequency.exponentialRampToValueAtTime(290, now + 0.48);

    const env = this.ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(0.24, now + 0.06);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 0.52);

    const toneGain = this.ctx.createGain();
    toneGain.gain.value = 0.35;

    surge.connect(lp);
    lp.connect(env);
    tone.connect(toneGain);
    toneGain.connect(env);
    env.connect(this.compressor);

    this.registerVoice(surge, [surge, lp, tone, toneGain, env]);
    surge.start(now);
    tone.start(now);
    surge.stop(now + 0.55);
    tone.stop(now + 0.55);
  }

  private synthBidyut(): void {
    if (!this.ctx || !this.compressor || !this.noiseBuffer || !this.canSpawnVoice(true)) return;
    const now = this.ctx.currentTime;

    // Sharp 3.2 kHz highpass crack
    const crack = this.ctx.createBufferSource();
    crack.buffer = this.noiseBuffer;
    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(3200, now);

    const cEnv = this.ctx.createGain();
    cEnv.gain.setValueAtTime(0.32, now);
    cEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.14);

    crack.connect(hp);
    hp.connect(cEnv);
    cEnv.connect(this.compressor);
    this.registerVoice(crack, [crack, hp, cEnv]);
    crack.start(now);
    crack.stop(now + 0.16);

    // Stacked inharmonic FM metallic thunder partials
    const ratios = [1.0, 1.59, 2.32];
    for (let i = 0; i < ratios.length; i++) {
      if (!this.ctx || !this.compressor || !this.canSpawnVoice(true)) break;
      const ratio = ratios[i];
      const carrier = this.ctx.createOscillator();
      const mod = this.ctx.createOscillator();
      const modGain = this.ctx.createGain();

      carrier.type = 'sawtooth';
      carrier.frequency.setValueAtTime(190 * ratio, now);
      carrier.frequency.exponentialRampToValueAtTime(85 * ratio, now + 0.38);

      mod.type = 'square';
      mod.frequency.setValueAtTime(190 * ratio * 2.73, now);
      modGain.gain.setValueAtTime(420, now);
      modGain.gain.exponentialRampToValueAtTime(15, now + 0.35);

      const env = this.ctx.createGain();
      env.gain.setValueAtTime(0.09, now);
      env.gain.exponentialRampToValueAtTime(0.0001, now + 0.4);

      mod.connect(modGain);
      modGain.connect(carrier.frequency);
      carrier.connect(env);
      env.connect(this.compressor);

      this.registerVoice(carrier, [carrier, mod, modGain, env]);
      carrier.start(now);
      mod.start(now);
      carrier.stop(now + 0.42);
      mod.stop(now + 0.42);
    }
  }

  private synthChhayaPran(isPran: boolean): void {
    if (!this.ctx || !this.compressor || !this.canSpawnVoice(true)) return;
    const now = this.ctx.currentTime;

    // Dark sub-sine drone + eerie detuned harmonic shimmer
    const sub = this.ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(isPran ? 130.81 : 82.41, now);
    sub.frequency.exponentialRampToValueAtTime(isPran ? 164.81 : 65.41, now + 0.5);

    const shimmerA = this.ctx.createOscillator();
    const shimmerB = this.ctx.createOscillator();
    shimmerA.type = 'triangle';
    shimmerB.type = 'triangle';
    const topFreq = isPran ? 523.25 : 311.13;
    shimmerA.frequency.setValueAtTime(topFreq, now);
    shimmerB.frequency.setValueAtTime(topFreq * 1.018, now);

    const env = this.ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(0.22, now + 0.06);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 0.54);

    const shimGain = this.ctx.createGain();
    shimGain.gain.value = 0.45;

    sub.connect(env);
    shimmerA.connect(shimGain);
    shimmerB.connect(shimGain);
    shimGain.connect(env);
    env.connect(this.compressor);

    this.registerVoice(sub, [sub, shimmerA, shimmerB, shimGain, env]);
    sub.start(now);
    shimmerA.start(now);
    shimmerB.start(now);
    sub.stop(now + 0.56);
    shimmerA.stop(now + 0.56);
    shimmerB.stop(now + 0.56);
  }

  private synthOrganicEarthWind(element: string): void {
    if (!this.ctx || !this.compressor || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;

    if (element === 'Batash') {
      if (!this.canSpawnVoice(true)) return;
      const wind = this.ctx.createBufferSource();
      wind.buffer = this.noiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.Q.value = 3.6;
      bp.frequency.setValueAtTime(650, now);
      bp.frequency.exponentialRampToValueAtTime(2400, now + 0.16);
      bp.frequency.exponentialRampToValueAtTime(900, now + 0.34);

      const env = this.ctx.createGain();
      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(0.25, now + 0.03);
      env.gain.exponentialRampToValueAtTime(0.0001, now + 0.36);

      wind.connect(bp);
      bp.connect(env);
      env.connect(this.compressor);
      this.registerVoice(wind, [wind, bp, env]);
      wind.start(now);
      wind.stop(now + 0.38);
    } else {
      // Snappy organic Briksho wood / Mati earth thump
      this.playDholPulse(element === 'Mati' ? 62 : 108, 0.28, 0.32);
      if (!this.canSpawnVoice(true)) return;
      const crunch = this.ctx.createBufferSource();
      crunch.buffer = this.noiseBuffer;
      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(element === 'Mati' ? 720 : 1450, now);
      const env = this.ctx.createGain();
      env.gain.setValueAtTime(0.2, now);
      env.gain.exponentialRampToValueAtTime(0.0001, now + 0.24);
      crunch.connect(lp);
      lp.connect(env);
      env.connect(this.compressor);
      this.registerVoice(crunch, [crunch, lp, env]);
      crunch.start(now);
      crunch.stop(now + 0.26);
    }
  }

  public playSuperEffectiveHit(offsetSec = 0): void {
    if (!this.ready() || !this.ctx || !this.compressor) return;
    const baseTime = this.ctx.currentTime + offsetSec;

    // Punchy low thump
    this.playDholPulse(68, 0.28, 0.28, offsetSec);

    // Bright fifth-interval bell chime (1.414x FM shimmer)
    const freqs = [587.33, 880.0]; // D5 + A5 fifth interval
    for (let idx = 0; idx < freqs.length; idx++) {
      if (!this.ctx || !this.compressor || !this.canSpawnVoice(true)) break;
      const f = freqs[idx];
      const t = baseTime + idx * 0.035;
      const carrier = this.ctx.createOscillator();
      const mod = this.ctx.createOscillator();
      const modGain = this.ctx.createGain();

      carrier.type = 'sine';
      carrier.frequency.setValueAtTime(f, t);

      mod.type = 'sine';
      mod.frequency.setValueAtTime(f * 1.414, t);
      modGain.gain.setValueAtTime(210, t);
      modGain.gain.exponentialRampToValueAtTime(8, t + 0.32);

      const env = this.ctx.createGain();
      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(0.16, t + 0.006);
      env.gain.exponentialRampToValueAtTime(0.0001, t + 0.42);

      mod.connect(modGain);
      modGain.connect(carrier.frequency);
      carrier.connect(env);
      env.connect(this.compressor);

      this.registerVoice(carrier, [carrier, mod, modGain, env]);
      carrier.start(t);
      mod.start(t);
      carrier.stop(t + 0.45);
      mod.stop(t + 0.45);
    }
  }
}

export const soundEngine = new SoundEngine();
