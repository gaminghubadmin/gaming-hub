/**
 * Lightweight Web Audio synthesizer for Bubble Shooter sound effects.
 * Gracefully no-ops in headless/SSR/Node environments.
 */
export type BubbleSoundKind = "shoot" | "pop" | "drop" | "bomb" | "combo" | "garbage" | "win" | "lose";

class BubbleAudio {
  private ctx: AudioContext | null = null;
  private muted = false;

  isMuted(): boolean {
    return this.muted;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
  }

  toggleMute(): boolean {
    this.muted = !this.muted;
    return this.muted;
  }

  private ensureContext(): AudioContext | null {
    if (this.muted || typeof window === "undefined") return null;
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    if (!this.ctx) {
      try {
        this.ctx = new AudioCtx();
      } catch {
        return null;
      }
    }
    if (this.ctx.state === "suspended") {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  play(kind: BubbleSoundKind): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    const tone = (
      type: OscillatorType,
      startFreq: number,
      endFreq: number,
      duration: number,
      gainPeak: number,
      delay = 0,
    ) => {
      try {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(startFreq, now + delay);
        if (endFreq !== startFreq) {
          osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), now + delay + duration);
        }
        gain.gain.setValueAtTime(0.0001, now + delay);
        gain.gain.exponentialRampToValueAtTime(gainPeak, now + delay + 0.01);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + delay + duration);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + delay);
        osc.stop(now + delay + duration + 0.02);
      } catch {
        // Ignore audio scheduling errors in restricted browser contexts
      }
    };

    switch (kind) {
      case "shoot":
        tone("sine", 260, 520, 0.09, 0.08);
        break;
      case "pop":
        tone("triangle", 520, 880, 0.11, 0.11);
        break;
      case "drop":
        tone("sine", 680, 320, 0.16, 0.09);
        break;
      case "bomb":
        tone("sawtooth", 140, 42, 0.28, 0.15);
        break;
      case "combo":
        tone("triangle", 523, 659, 0.12, 0.1, 0);
        tone("triangle", 659, 880, 0.14, 0.11, 0.08);
        break;
      case "garbage":
        tone("square", 210, 120, 0.2, 0.08);
        break;
      case "win":
        tone("triangle", 523, 523, 0.14, 0.11, 0);
        tone("triangle", 659, 659, 0.14, 0.11, 0.11);
        tone("triangle", 784, 1046, 0.24, 0.12, 0.22);
        break;
      case "lose":
        tone("sawtooth", 300, 150, 0.28, 0.09);
        break;
    }
  }
}

export const bubbleAudio = new BubbleAudio();
export default bubbleAudio;
