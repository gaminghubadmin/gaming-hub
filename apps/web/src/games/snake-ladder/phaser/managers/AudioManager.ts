import Phaser from "phaser";

type SfxKey = "roll" | "move" | "snake" | "ladder" | "win" | "click";

export class AudioManager {
  private scene: Phaser.Scene;
  private muted = false;
  private volume = 0.6;
  private sounds = new Map<SfxKey, Phaser.Sound.BaseSound>();
  private audioCtx: AudioContext | null = null;

  constructor(scene: Phaser.Scene) {
    this.scene = scene;
  }

  /** Try to load cached Phaser SFX and wire clean teardown; procedural Web Audio handles all keys without external files. */
  init(): void {
    const keys: SfxKey[] = ["roll", "move", "snake", "ladder", "win", "click"];
    for (const key of keys) {
      try {
        if (this.scene.cache?.audio?.exists(key)) {
          const sound = this.scene.sound.add(key, { volume: this.volume });
          this.sounds.set(key, sound);
        }
      } catch {
        // Fall back to procedural Web Audio synthesis
      }
    }

    this.scene.events?.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.destroy();
    });
  }

  private getAudioContext(): AudioContext | null {
    if (typeof window === "undefined") return null;
    if (this.audioCtx) {
      if (this.audioCtx.state === "suspended") {
        void this.audioCtx.resume().catch(() => {});
      }
      return this.audioCtx;
    }
    const Ctor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    try {
      this.audioCtx = new Ctor();
      if (this.audioCtx.state === "suspended") {
        void this.audioCtx.resume().catch(() => {});
      }
      return this.audioCtx;
    } catch {
      return null;
    }
  }

  play(key: SfxKey): void {
    if (this.muted) return;

    const cached = this.sounds.get(key);
    if (cached) {
      try {
        cached.play();
        return;
      } catch {
        // Fall through to procedural synthesis
      }
    }

    this.playProcedural(key);
  }

  private playProcedural(key: SfxKey): void {
    const ctx = this.getAudioContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const gainScale = Math.max(0.001, this.volume * 0.28);

    try {
      switch (key) {
        case "roll": {
          // Crisp 4-tap wooden dice rattle
          const offsets = [0, 0.055, 0.115, 0.185];
          const freqs = [320, 440, 380, 520];
          offsets.forEach((off, idx) => {
            this.playTone(ctx, now + off, freqs[idx]!, freqs[idx]! * 0.72, 0.045, "triangle", gainScale * 0.85);
          });
          break;
        }
        case "move": {
          // Soft wooden pawn hop pop
          this.playTone(ctx, now, 420, 620, 0.065, "sine", gainScale * 0.7);
          break;
        }
        case "ladder": {
          // Ascending bright major arpeggio chime
          const notes = [523.25, 659.25, 783.99, 1046.5];
          notes.forEach((freq, idx) => {
            this.playTone(ctx, now + idx * 0.075, freq, freq * 1.02, 0.18, "triangle", gainScale * 0.9);
          });
          break;
        }
        case "snake": {
          // Playful descending slide sweep
          this.playTone(ctx, now, 620, 170, 0.36, "sawtooth", gainScale * 0.55);
          this.playTone(ctx, now + 0.06, 480, 140, 0.32, "sine", gainScale * 0.45);
          break;
        }
        case "win": {
          // Celebratory arcade fanfare arpeggio
          const fanfare = [523.25, 659.25, 783.99, 1046.5, 1318.5];
          fanfare.forEach((freq, idx) => {
            const start = now + idx * 0.09;
            const dur = idx === fanfare.length - 1 ? 0.42 : 0.16;
            this.playTone(ctx, start, freq, freq, dur, "triangle", gainScale);
          });
          break;
        }
        case "click": {
          this.playTone(ctx, now, 680, 520, 0.035, "sine", gainScale * 0.6);
          break;
        }
      }
    } catch {
      // Ignore Web Audio errors when autoplay is blocked before interaction
    }
  }

  private playTone(
    ctx: AudioContext,
    startTime: number,
    startFreq: number,
    endFreq: number,
    duration: number,
    type: OscillatorType,
    peakGain: number,
  ): void {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(startFreq, startTime);
    if (endFreq !== startFreq) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), startTime + duration);
    }

    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(peakGain, startTime + Math.min(0.012, duration * 0.25));
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(startTime);
    osc.stop(startTime + duration + 0.01);
  }

  mute(): void {
    this.muted = true;
  }

  unmute(): void {
    this.muted = false;
  }

  toggleMute(): boolean {
    this.muted = !this.muted;
    return this.muted;
  }

  setVolume(vol: number): void {
    this.volume = Math.max(0, Math.min(1, vol));
    for (const sound of this.sounds.values()) {
      (sound as Phaser.Sound.WebAudioSound).setVolume?.(this.volume);
    }
  }

  isMuted(): boolean {
    return this.muted;
  }

  destroy(): void {
    this.sounds.clear();
    if (this.audioCtx && this.audioCtx.state !== "closed") {
      void this.audioCtx.close().catch(() => {});
    }
    this.audioCtx = null;
  }
}

export default AudioManager;
