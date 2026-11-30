import Phaser from "phaser";
import { FRUIT_NINJA_VISUAL_CONFIG, prefersReducedMotion } from "../constants/fruitNinjaVisualConfig";

export default class HUDManager {
  private scene: Phaser.Scene;
  private scoreCard!: Phaser.GameObjects.Container;
  private scoreLabelText!: Phaser.GameObjects.Text;
  private scoreText!: Phaser.GameObjects.Text;
  private scoreBgGfx!: Phaser.GameObjects.Graphics;
  private timerText!: Phaser.GameObjects.Text;
  private timerBox!: Phaser.GameObjects.Container;
  private timerBgGfx!: Phaser.GameObjects.Graphics;
  private comboContainer!: Phaser.GameObjects.Container;
  private comboText!: Phaser.GameObjects.Text;
  private comboBonusText!: Phaser.GameObjects.Text;
  private livesBox?: Phaser.GameObjects.Container;
  private livesHearts: Phaser.GameObjects.Text[] = [];
  private oppLabelText?: Phaser.GameObjects.Text;
  private oppScoreText?: Phaser.GameObjects.Text;
  private oppCard?: Phaser.GameObjects.Container;
  private serverCountdownText?: Phaser.GameObjects.Text;
  private lastServerCountdownLabel: string | null = null;

  private currentScore = 0;
  private displayedScore = 0;
  private lastOppScore = 0;
  private lastLives = 3;
  private lastTimerSeconds = 60;
  private lastTimerBand: "normal" | "warning" | "critical" = "normal";
  private scoreTween?: Phaser.Tweens.Tween;
  private heartBeatTweens: Phaser.Tweens.Tween[] = [];

  constructor(scene: Phaser.Scene) {
    this.scene = scene;
  }

  create(mode: string, isMultiplayer = false): void {
    const depth = 50;
    const w = this.scene.scale.width;
    const reduced = prefersReducedMotion();

    // ── 1. Modern High-Gloss Pill Score Card (Top-Left) ──
    this.scoreCard = this.scene.add.container(20, -70).setDepth(depth);
    this.scoreBgGfx = this.scene.add.graphics();
    this.drawPillBg(this.scoreBgGfx, 0, 0, 148, 48, 0x0f172a, 0xf59e0b);

    this.scoreLabelText = this.scene.add.text(14, 6, "★ SCORE", {
      fontSize: "10px",
      fontFamily: "Outfit, sans-serif",
      fontStyle: "bold",
      color: "#f59e0b",
      stroke: "#000000",
      strokeThickness: 2,
    });

    this.scoreText = this.scene.add.text(14, 18, "0", {
      fontSize: "22px",
      fontFamily: "Outfit, monospace",
      fontStyle: "bold",
      color: "#ffffff",
      stroke: "#090d16",
      strokeThickness: 3,
    });

    this.scoreCard.add([this.scoreBgGfx, this.scoreLabelText, this.scoreText]);

    // ── 2. Multiplayer Opponent Score Card ──
    if (isMultiplayer) {
      this.oppCard = this.scene.add.container(20, -70).setDepth(depth);
      const oppBgGfx = this.scene.add.graphics();
      this.drawPillBg(oppBgGfx, 0, 0, 148, 38, 0x0f172a, 0x38bdf8);

      this.oppLabelText = this.scene.add.text(12, 4, "⚡ OPPONENT", {
        fontSize: "8px",
        fontFamily: "Outfit, sans-serif",
        fontStyle: "bold",
        color: "#38bdf8",
      });

      this.oppScoreText = this.scene.add.text(12, 14, "0", {
        fontSize: "16px",
        fontFamily: "Outfit, monospace",
        fontStyle: "bold",
        color: "#ffffff",
      });

      this.oppCard.add([oppBgGfx, this.oppLabelText, this.oppScoreText]);
    }

    // ── 3. Digital Arcade Timer Pill (Top-Center) ──
    this.timerBox = this.scene.add.container(w / 2, -70).setDepth(depth);
    this.timerBgGfx = this.scene.add.graphics();
    this.drawPillBg(this.timerBgGfx, -50, 0, 100, 48, 0x0f172a, 0x10b981);

    const timerLabel = this.scene.add.text(0, 6, "⏱ TIME", {
      fontSize: "10px",
      fontFamily: "Outfit, sans-serif",
      fontStyle: "bold",
      color: "#10b981",
      stroke: "#000000",
      strokeThickness: 2,
    }).setOrigin(0.5, 0);

    this.timerText = this.scene.add.text(0, 18, "60", {
      fontSize: "22px",
      fontFamily: "Outfit, monospace",
      fontStyle: "bold",
      color: "#ffffff",
      stroke: "#090d16",
      strokeThickness: 3,
    }).setOrigin(0.5, 0);

    this.timerBox.add([this.timerBgGfx, timerLabel, this.timerText]);

    // ── 4. Stylized 3D Heart Lives (Top-Right) ──
    if (mode !== "zen") {
      this.livesBox = this.scene.add.container(w - 148, -70).setDepth(depth);
      const livesBgGfx = this.scene.add.graphics();
      this.drawPillBg(livesBgGfx, 0, 0, 128, 48, 0x0f172a, 0xef4444);

      const livesLabel = this.scene.add.text(14, 6, "♥ LIVES", {
        fontSize: "10px",
        fontFamily: "Outfit, sans-serif",
        fontStyle: "bold",
        color: "#ef4444",
        stroke: "#000000",
        strokeThickness: 2,
      });

      this.livesBox.add([livesBgGfx, livesLabel]);

      this.livesHearts = [];
      for (let i = 0; i < 3; i++) {
        const heart = this.scene.add.text(18 + i * 34, 18, "❤️", {
          fontSize: "18px",
        });
        this.livesBox.add(heart);
        this.livesHearts.push(heart);

        // Idle gentle heartbeat pulse
        if (!reduced) {
          const t = this.scene.tweens.add({
            targets: heart,
            scaleX: 1.12,
            scaleY: 1.12,
            duration: 700,
            yoyo: true,
            repeat: -1,
            delay: i * 180,
            ease: "Sine.InOut",
          });
          this.heartBeatTweens.push(t);
        }
      }
    }

    // ── 5. Dynamic Combo Banner Container (Center Screen) ──
    this.comboContainer = this.scene.add.container(w / 2, 130).setDepth(depth).setAlpha(0);
    const comboGfx = this.scene.add.graphics();
    comboGfx.fillStyle(0x0f172a, 0.95);
    comboGfx.fillRoundedRect(-130, -32, 260, 64, 20);
    comboGfx.lineStyle(2.5, 0xf59e0b, 0.95);
    comboGfx.strokeRoundedRect(-130, -32, 260, 64, 20);

    this.comboText = this.scene.add.text(0, -12, "3x COMBO!", {
      fontSize: "24px",
      fontFamily: "Outfit, sans-serif",
      fontStyle: "black",
      color: "#facc15",
      stroke: "#0f172a",
      strokeThickness: 6,
    }).setOrigin(0.5);

    this.comboBonusText = this.scene.add.text(0, 14, "+30 BONUS POINTS", {
      fontSize: "12px",
      fontFamily: "Outfit, sans-serif",
      fontStyle: "bold",
      color: "#4ade80",
    }).setOrigin(0.5);

    this.comboContainer.add([comboGfx, this.comboText, this.comboBonusText]);

    // ── 6. Staggered Entrance Slide-Down Animation ──
    this.animateHUDEntrance();
  }

  /**
   * Draws a beveled, high-gloss glassmorphic pill background with glowing border
   */
  private drawPillBg(
    g: Phaser.GameObjects.Graphics,
    x: number,
    y: number,
    w: number,
    h: number,
    bgColor: number,
    accentColor: number
  ): void {
    g.clear();

    // 1. Drop shadow
    g.fillStyle(0x000000, 0.45);
    g.fillRoundedRect(x + 2, y + 4, w, h, 16);

    // 2. Base dark glass fill
    g.fillStyle(bgColor, 0.92);
    g.fillRoundedRect(x, y, w, h, 16);

    // 3. Top-edge gloss specular highlight
    g.fillStyle(0xffffff, 0.12);
    g.fillRoundedRect(x + 3, y + 2, w - 6, h * 0.4, 12);

    // 4. Accent border with ambient glow
    g.lineStyle(2.2, accentColor, 0.85);
    g.strokeRoundedRect(x, y, w, h, 16);

    // 5. Hairline inner glow
    g.lineStyle(1.0, 0xffffff, 0.35);
    g.strokeRoundedRect(x + 1.5, y + 1.5, w - 3, h - 3, 14);
  }

  // ─── Staggered Entrance Animation ──────────────────────────────────────────

  private animateHUDEntrance(): void {
    const targets = [
      { obj: this.scoreCard, targetY: 18, delay: 0 },
      { obj: this.timerBox,  targetY: 18, delay: 100 },
      ...(this.livesBox ? [{ obj: this.livesBox, targetY: 18, delay: 200 }] : []),
      ...(this.oppCard ? [{ obj: this.oppCard, targetY: 72, delay: 150 }] : []),
    ];

    targets.forEach(({ obj, targetY, delay }) => {
      this.scene.tweens.add({
        targets: obj,
        y: targetY,
        duration: 500,
        delay,
        ease: "Back.Out",
      });
    });
  }

  // ─── Spectator Labels & Server-Synced Countdown ────────────────────────────

  setSpectatorMode(isSpectator: boolean): void {
    if (this.scoreLabelText) {
      this.scoreLabelText.setText(isSpectator ? "★ PLAYER 1" : "★ SCORE");
    }
    if (this.oppLabelText) {
      this.oppLabelText.setText(isSpectator ? "⚡ PLAYER 2" : "⚡ OPPONENT");
    }
    if (this.livesBox) {
      this.livesBox.setVisible(!isSpectator);
    }
  }

  updateServerCountdown(
    phase: string,
    countdownEndsAtMs: number | null | undefined,
    serverTimeMs: number | undefined,
  ): void {
    if (phase === "countdown" && typeof countdownEndsAtMs === "number") {
      const nowMs = typeof serverTimeMs === "number" ? serverTimeMs : Date.now();
      const remainingSec = Math.max(1, Math.min(3, Math.ceil((countdownEndsAtMs - nowMs) / 1000)));
      const label = String(remainingSec);
      if (this.lastServerCountdownLabel !== label) {
        this.lastServerCountdownLabel = label;
        this.showCountdownBanner(label, "#facc15", 76);
      }
      return;
    }

    if (phase === "playing" && this.lastServerCountdownLabel !== null && this.lastServerCountdownLabel !== "SLICE!") {
      this.lastServerCountdownLabel = "SLICE!";
      this.showCountdownBanner("SLICE!", "#ef4444", 84, true);
      return;
    }

    if (phase === "finished" || phase === "waiting") {
      this.clearServerCountdown();
    }
  }

  private clearServerCountdown(): void {
    this.lastServerCountdownLabel = null;
    if (this.serverCountdownText) {
      this.scene.tweens.killTweensOf(this.serverCountdownText);
      this.serverCountdownText.destroy();
      this.serverCountdownText = undefined;
    }
  }

  private showCountdownBanner(text: string, color: string, fontSize: number, autoFade = false): void {
    const w = this.scene.scale.width;
    const h = this.scene.scale.height;

    if (!this.serverCountdownText || !this.serverCountdownText.active) {
      this.serverCountdownText = this.scene.add.text(w / 2, h / 2, text, {
        fontSize: `${fontSize}px`,
        fontFamily: "Outfit, sans-serif",
        fontStyle: "black",
        color,
        stroke: "#0f172a",
        strokeThickness: 9,
      }).setOrigin(0.5).setDepth(100);
    } else {
      this.scene.tweens.killTweensOf(this.serverCountdownText);
      this.serverCountdownText.setText(text);
      this.serverCountdownText.setColor(color);
      this.serverCountdownText.setFontSize(fontSize);
    }

    const banner = this.serverCountdownText;
    banner.setScale(0.35).setAlpha(1);
    this.scene.tweens.add({
      targets: banner,
      scaleX: 1.15,
      scaleY: 1.15,
      duration: 240,
      ease: "Back.Out",
      onComplete: () => {
        if (autoFade && banner.active) {
          this.scene.tweens.add({
            targets: banner,
            alpha: 0,
            scaleX: 1.35,
            scaleY: 1.35,
            duration: 360,
            delay: 180,
            ease: "Quad.In",
            onComplete: () => {
              if (this.serverCountdownText === banner) {
                this.serverCountdownText = undefined;
              }
              banner.destroy();
            },
          });
        }
      },
    });
  }

  // ─── Score Animation with Number Roll & Pop ────────────────────────────────

  updateScore(score: number): void {
    if (score === this.currentScore) return;
    const previous = this.currentScore;
    this.currentScore = score;

    if (this.scoreTween) this.scoreTween.stop();

    // Resetting score to 0 on rematch should snap cleanly without a pop tween
    if (score === 0 && previous > 0) {
      this.displayedScore = 0;
      this.scoreText.setText("0");
      this.scoreText.setColor("#ffffff");
      this.scene.tweens.killTweensOf(this.scoreCard);
      this.scoreCard.setScale(1);
      return;
    }

    // Number Roll-Up Animation
    const startScore = this.displayedScore;
    const diff = Math.abs(score - startScore);

    const scoreProxy = { val: startScore };
    this.scoreTween = this.scene.tweens.add({
      targets: scoreProxy,
      val: score,
      duration: Math.min(400, Math.max(120, diff * 12)),
      ease: "Quad.Out",
      onUpdate: () => {
        this.displayedScore = Math.floor(scoreProxy.val);
        this.scoreText.setText(this.displayedScore.toLocaleString());
      },
      onComplete: () => {
        this.displayedScore = score;
        this.scoreText.setText(score.toLocaleString());
      },
    });

    // Score Card Bouncy Elastic Punch (kill prior scale tween first so scale never drifts)
    this.scene.tweens.killTweensOf(this.scoreCard);
    this.scoreCard.setScale(1);
    this.scene.tweens.add({
      targets: this.scoreCard,
      scaleX: 1.12,
      scaleY: 1.12,
      duration: 110,
      yoyo: true,
      ease: "Back.Out",
    });

    // Golden Text Flash
    this.scoreText.setColor("#fef08a");
    this.scene.time.delayedCall(160, () => {
      if (this.scoreText?.active) this.scoreText.setColor("#ffffff");
    });
  }

  updateOpponentScore(score: number): void {
    if (score === this.lastOppScore) return;
    const increased = score > this.lastOppScore;
    this.lastOppScore = score;

    if (this.oppScoreText) {
      this.oppScoreText.setText(score.toLocaleString());
      if (this.oppCard && increased) {
        this.scene.tweens.killTweensOf(this.oppCard);
        this.oppCard.setScale(1);
        this.scene.tweens.add({
          targets: this.oppCard,
          scaleX: 1.08,
          scaleY: 1.08,
          duration: 100,
          yoyo: true,
        });
      }
    }
  }

  // ─── Lives Animation with Slash, Break & Restore ───────────────────────────

  updateLives(lives: number): void {
    const clamped = Math.max(0, Math.min(3, lives));
    if (clamped === this.lastLives) return;
    const lost = clamped < this.lastLives;
    this.lastLives = clamped;

    this.livesHearts.forEach((heart, idx) => {
      if (idx >= clamped && heart.text === "❤️") {
        // Dramatic Heart Slash & Shatter Animation
        heart.setText("💔");
        this.scene.tweens.killTweensOf(heart);

        this.scene.tweens.add({
          targets: heart,
          scaleX: 1.5,
          scaleY: 1.5,
          angle: Phaser.Math.Between(-25, 25),
          duration: 200,
          ease: "Back.Out",
          onComplete: () => {
            if (!heart.active) return;
            this.scene.tweens.add({
              targets: heart,
              alpha: 0.25,
              scaleX: 0.9,
              scaleY: 0.9,
              duration: 350,
              ease: "Quad.In",
            });
          },
        });
      } else if (idx < clamped && heart.text !== "❤️") {
        // Restore heart cleanly (extra-life target or rematch reset)
        this.scene.tweens.killTweensOf(heart);
        heart.setText("❤️").setAlpha(1).setAngle(0).setScale(1);
        if (!lost) {
          this.scene.tweens.add({
            targets: heart,
            scaleX: 1.3,
            scaleY: 1.3,
            duration: 180,
            yoyo: true,
            ease: "Back.Out",
          });
        }
      }
    });

    if (lost) {
      // Single red vignette flash per life loss
      const redFlash = this.scene.add.rectangle(
        this.scene.scale.width / 2,
        this.scene.scale.height / 2,
        this.scene.scale.width,
        this.scene.scale.height,
        0xef4444,
        0.22
      ).setDepth(45);

      this.scene.tweens.add({
        targets: redFlash,
        alpha: 0,
        duration: 300,
        onComplete: () => redFlash.destroy(),
      });
    }
  }

  // ─── Digital Timer Animation with Heartbeat Pulse ──────────────────────────

  updateTimer(timeLeft: number): void {
    if (!this.timerText) return;

    const seconds = Math.max(0, Math.ceil(timeLeft));
    if (seconds === this.lastTimerSeconds) return;
    this.lastTimerSeconds = seconds;

    this.timerText.setText(seconds.toString());

    const band: "normal" | "warning" | "critical" =
      seconds <= 5 ? "critical" : seconds <= 10 ? "warning" : "normal";

    if (band !== this.lastTimerBand) {
      this.lastTimerBand = band;
      if (band === "critical") {
        this.drawPillBg(this.timerBgGfx, -50, 0, 100, 48, 0x450a0a, 0xef4444);
        this.timerText.setColor("#f87171");
      } else if (band === "warning") {
        this.drawPillBg(this.timerBgGfx, -50, 0, 100, 48, 0x3b1c06, 0xf59e0b);
        this.timerText.setColor("#fbbf24");
      } else {
        this.drawPillBg(this.timerBgGfx, -50, 0, 100, 48, 0x0f172a, 0x10b981);
        this.timerText.setColor("#ffffff");
        this.scene.tweens.killTweensOf(this.timerBox);
        this.timerBox.setScale(1);
      }
    }

    if (band === "critical") {
      this.scene.tweens.killTweensOf(this.timerBox);
      this.timerBox.setScale(1);
      this.scene.tweens.add({
        targets: this.timerBox,
        scaleX: 1.14,
        scaleY: 1.14,
        duration: 160,
        yoyo: true,
        ease: "Sine.InOut",
      });
    } else if (band === "warning") {
      this.scene.tweens.killTweensOf(this.timerBox);
      this.timerBox.setScale(1);
      this.scene.tweens.add({
        targets: this.timerBox,
        scaleX: 1.07,
        scaleY: 1.07,
        duration: 220,
        yoyo: true,
        ease: "Sine.InOut",
      });
    }
  }

  // ─── Dynamic Combo Banner Animation ────────────────────────────────────────

  showCombo(comboCount: number, bonus: number): void {
    const tier = FRUIT_NINJA_VISUAL_CONFIG.combos.tiers.find((t) => t.count === comboCount) || {
      label: `${comboCount}x COMBO!`,
      color: "#f59e0b",
      scale: 1.3,
    };

    this.comboText.setText(tier.label);
    this.comboText.setColor(tier.color);
    this.comboBonusText.setText(`+${bonus} BONUS POINTS!`);

    this.comboContainer.setAlpha(1);
    this.comboContainer.setScale(0.3);
    this.comboContainer.setAngle(-6);

    // Pop in with spring bounce
    this.scene.tweens.add({
      targets: this.comboContainer,
      scaleX: tier.scale,
      scaleY: tier.scale,
      angle: 0,
      duration: 240,
      ease: "Back.Out",
      onComplete: () => {
        this.scene.tweens.add({
          targets: this.comboContainer,
          alpha: 0,
          y: this.comboContainer.y - 25,
          scaleX: tier.scale * 0.85,
          scaleY: tier.scale * 0.85,
          duration: 400,
          delay: 450,
          ease: "Quad.In",
          onComplete: () => {
            this.comboContainer.y = 130;
          },
        });
      },
    });
  }

  // ─── Cinematic Match Start 3-2-1 SLICE Intro ───────────────────────────────

  playStartIntro(onComplete: () => void): void {
    const w = this.scene.scale.width;
    const h = this.scene.scale.height;

    const countText = this.scene.add.text(w / 2, h / 2, "3", {
      fontSize: "76px",
      fontFamily: "Outfit, sans-serif",
      fontStyle: "black",
      color: "#facc15",
      stroke: "#0f172a",
      strokeThickness: 9,
    }).setOrigin(0.5).setDepth(100);

    const steps = ["3", "2", "1", "SLICE!"];
    let stepIdx = 0;

    const nextStep = () => {
      if (stepIdx >= steps.length) {
        countText.destroy();
        onComplete();
        return;
      }

      countText.setText(steps[stepIdx]!);
      countText.setScale(0.3);
      countText.setAlpha(1);

      if (steps[stepIdx] === "SLICE!") {
        countText.setColor("#ef4444");
        countText.setFontSize(84);
      }

      this.scene.tweens.add({
        targets: countText,
        scaleX: 1.2,
        scaleY: 1.2,
        duration: 320,
        ease: "Back.Out",
        onComplete: () => {
          this.scene.tweens.add({
            targets: countText,
            alpha: 0,
            duration: 130,
            onComplete: () => {
              stepIdx++;
              nextStep();
            },
          });
        },
      });
    };

    nextStep();
  }
}
