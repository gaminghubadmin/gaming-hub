import Phaser from "phaser";
import type { LudoHistoryEntry } from "../managers/GameManager";
import type ParticleManager from "../../../snake-ladder/phaser/managers/ParticleManager";
import { ANIM, animDuration, prefersReducedMotion } from "../constants";

export interface LudoWinnerPopupOptions {
  multiplayer?: boolean;
  won?: boolean;
  isDraw?: boolean;
  isSpectator?: boolean;
}

export interface LudoWinnerPopupActionOptions {
  hidePlayAgain?: boolean;
}

export default class WinnerPopup {
  private scene: Phaser.Scene;
  private container!: Phaser.GameObjects.Container;
  private titleText!: Phaser.GameObjects.Text;
  private trophyText!: Phaser.GameObjects.Text;
  private statsText!: Phaser.GameObjects.Text;
  private playBtnGfx!: Phaser.GameObjects.Graphics;
  private playBtnHit!: Phaser.GameObjects.Rectangle;
  private playBtnLabel!: Phaser.GameObjects.Text;
  private closeBtnGfx!: Phaser.GameObjects.Graphics;
  private closeBtnHit!: Phaser.GameObjects.Rectangle;
  private closeBtnLabel!: Phaser.GameObjects.Text;
  private closeCentered = false;
  private particles: ParticleManager | null;
  private onPlayAgain: (() => void) | null = null;
  private onCloseAction: (() => void) | null = null;
  private trophyTween?: Phaser.Tweens.Tween;

  constructor(scene: Phaser.Scene, particles: ParticleManager | null = null) {
    this.scene = scene;
    this.particles = particles;
  }

  create(): void {
    const w = this.scene.scale.width;
    const h = this.scene.scale.height;
    const cx = w / 2;
    const cy = h / 2;

    // 1. Dark Backdrop Overlay
    const overlay = this.scene.add.rectangle(0, 0, w, h, 0x000000, 0.85);

    // 2. Modern 3D Rounded Victory Card
    const card = this.scene.add.graphics();
    card.fillStyle(0x000000, 0.4);
    card.fillRoundedRect(-216, -156, 432, 312, 24);

    card.fillStyle(0x0f172a, 0.98);
    card.fillRoundedRect(-210, -150, 420, 300, 20);

    card.fillStyle(0xf59e0b, 0.04);
    card.fillRoundedRect(-210, -150, 420, 300, 20);

    card.lineStyle(2.5, 0xf59e0b, 0.9);
    card.strokeRoundedRect(-210, -150, 420, 300, 20);

    card.fillStyle(0xffffff, 0.1);
    card.fillRoundedRect(-210, -150, 420, 8, { tl: 20, tr: 20, bl: 0, br: 0 });

    this.trophyText = this.scene.add.text(0, -100, "🏆", {
      fontSize: "56px",
    }).setOrigin(0.5);

    this.titleText = this.scene.add.text(0, -38, "", {
      fontSize: "24px",
      color: "#f59e0b",
      fontFamily: "Outfit, sans-serif",
      fontStyle: "bold",
      align: "center",
      shadow: {
        offsetX: 0,
        offsetY: 2,
        color: "#000000",
        blur: 4,
        fill: true,
      },
    }).setOrigin(0.5);

    this.statsText = this.scene.add.text(0, 18, "", {
      fontSize: "13px",
      color: "#94a3b8",
      fontFamily: "Outfit, sans-serif",
      align: "center",
      lineSpacing: 6,
    }).setOrigin(0.5);

    // Divider
    const divider = this.scene.add.graphics();
    divider.lineStyle(1, 0x334155, 0.8);
    divider.lineBetween(-170, 58, 170, 58);

    // Play Again / Rematch Button (left)
    this.playBtnGfx = this.scene.add.graphics();
    this.drawPlayButton("normal");

    this.playBtnHit = this.scene.add.rectangle(-92, 95, 162, 44, 0xffffff, 0);
    this.playBtnHit.setInteractive({ useHandCursor: true });
    this.playBtnHit.on("pointerover", () => this.drawPlayButton("hover"));
    this.playBtnHit.on("pointerout", () => this.drawPlayButton("normal"));
    this.playBtnHit.on("pointerdown", () => {
      this.drawPlayButton("pressed");
      this.handlePlayAgain();
    });

    this.playBtnLabel = this.scene.add.text(-92, 95, "PLAY AGAIN", {
      fontSize: "13px",
      color: "#ffffff",
      fontFamily: "Outfit, sans-serif",
      fontStyle: "bold",
      shadow: {
        offsetX: 0,
        offsetY: 1,
        color: "#00000088",
        blur: 2,
        fill: true,
      },
    }).setOrigin(0.5);

    // Exit / Close Button (right)
    this.closeBtnGfx = this.scene.add.graphics();
    this.drawCloseButton("normal");

    this.closeBtnHit = this.scene.add.rectangle(92, 95, 162, 44, 0xffffff, 0);
    this.closeBtnHit.setInteractive({ useHandCursor: true });
    this.closeBtnHit.on("pointerover", () => this.drawCloseButton("hover"));
    this.closeBtnHit.on("pointerout", () => this.drawCloseButton("normal"));
    this.closeBtnHit.on("pointerdown", () => {
      this.drawCloseButton("pressed");
      this.handleClose();
    });

    this.closeBtnLabel = this.scene.add.text(92, 95, "EXIT", {
      fontSize: "13px",
      color: "#ffffff",
      fontFamily: "Outfit, sans-serif",
      fontStyle: "bold",
      shadow: {
        offsetX: 0,
        offsetY: 1,
        color: "#00000088",
        blur: 2,
        fill: true,
      },
    }).setOrigin(0.5);

    this.container = this.scene.add.container(cx, cy, [
      overlay,
      card as unknown as Phaser.GameObjects.GameObject,
      this.trophyText,
      this.titleText,
      this.statsText,
      divider as unknown as Phaser.GameObjects.GameObject,
      this.playBtnGfx as unknown as Phaser.GameObjects.GameObject,
      this.playBtnHit,
      this.playBtnLabel,
      this.closeBtnGfx as unknown as Phaser.GameObjects.GameObject,
      this.closeBtnHit,
      this.closeBtnLabel,
    ]);

    this.container.setDepth(200);
    this.container.setVisible(false);
    this.container.setScale(0);
  }

  private drawPlayButton(state: "normal" | "hover" | "pressed"): void {
    const g = this.playBtnGfx;
    g.clear();
    const cx = -92;
    const w = 162;
    const h = 44;
    const y = 95;
    const r = 22;

    const baseColor = state === "hover" ? 0x15803d : state === "pressed" ? 0x14532d : 0x16a34a;
    g.fillStyle(0x000000, 0.25);
    g.fillRoundedRect(cx - w / 2 + 2, y - h / 2 + 3, w, h, r);
    g.fillStyle(baseColor, 1.0);
    g.fillRoundedRect(cx - w / 2, y - h / 2, w, h, r);
    g.fillStyle(0xffffff, 0.2);
    g.fillRoundedRect(cx - w / 2, y - h / 2, w, h * 0.45, { tl: r, tr: r, bl: 0, br: 0 });
    g.lineStyle(2, 0x4ade80, 0.9);
    g.strokeRoundedRect(cx - w / 2, y - h / 2, w, h, r);
  }

  private drawCloseButton(state: "normal" | "hover" | "pressed"): void {
    const g = this.closeBtnGfx;
    g.clear();
    const cx = this.closeCentered ? 0 : 92;
    const w = 162;
    const h = 44;
    const y = 95;
    const r = 22;

    const baseColor = state === "hover" ? 0xb91c1c : state === "pressed" ? 0x991b1b : 0xef4444;
    g.fillStyle(0x000000, 0.25);
    g.fillRoundedRect(cx - w / 2 + 2, y - h / 2 + 3, w, h, r);
    g.fillStyle(baseColor, 1.0);
    g.fillRoundedRect(cx - w / 2, y - h / 2, w, h, r);
    g.fillStyle(0xffffff, 0.16);
    g.fillRoundedRect(cx - w / 2, y - h / 2, w, h * 0.45, { tl: r, tr: r, bl: 0, br: 0 });
    g.lineStyle(2, 0xf87171, 0.9);
    g.strokeRoundedRect(cx - w / 2, y - h / 2, w, h, r);
  }

  setActions(
    onPlayAgain?: (() => void) | null,
    onClose?: (() => void) | null,
    options: LudoWinnerPopupActionOptions = {},
  ): void {
    this.onPlayAgain = onPlayAgain ?? null;
    this.onCloseAction = onClose ?? null;
    const hidePlay = Boolean(options.hidePlayAgain);

    if (this.playBtnGfx && this.playBtnHit && this.playBtnLabel) {
      this.playBtnGfx.setVisible(!hidePlay);
      this.playBtnHit.setVisible(!hidePlay);
      this.playBtnLabel.setVisible(!hidePlay);
      if (hidePlay) {
        this.playBtnHit.disableInteractive();
      } else {
        this.playBtnHit.setInteractive({ useHandCursor: true });
      }
      this.playBtnLabel.setText(onPlayAgain ? "REMATCH" : "PLAY AGAIN");
    }

    if (this.closeBtnGfx && this.closeBtnHit && this.closeBtnLabel) {
      this.closeCentered = hidePlay;
      const closeX = hidePlay ? 0 : 92;
      this.drawCloseButton("normal");
      this.closeBtnHit.setX(closeX);
      this.closeBtnLabel.setX(closeX);
      this.closeBtnLabel.setText(onClose ? "EXIT LOBBY" : "EXIT");
    }
  }

  show(
    playerName: string,
    history: LudoHistoryEntry[] = [],
    opts?: LudoWinnerPopupOptions,
  ): void {
    const reduced = prefersReducedMotion();
    let celebrate = false;

    if (opts?.multiplayer) {
      if (opts.isDraw) {
        this.trophyText.setText("🤝");
        this.titleText.setText("MATCH DRAW");
        this.titleText.setColor("#fbbf24");
      } else if (opts.isSpectator) {
        this.trophyText.setText("🏆");
        this.titleText.setText(`${playerName.toUpperCase()} WON!`);
        this.titleText.setColor("#fbbf24");
        celebrate = true;
      } else if (opts.won) {
        this.trophyText.setText("🏆");
        this.titleText.setText("VICTORY!\n1st PLACE");
        this.titleText.setColor("#4ade80");
        celebrate = true;
      } else {
        this.trophyText.setText("💔");
        this.titleText.setText(`GAME OVER\n(${playerName} Won)`);
        this.titleText.setColor("#f87171");
      }
    } else {
      const isHumanWin = opts?.won ?? playerName.toLowerCase().includes("player 1");
      if (isHumanWin) {
        this.trophyText.setText("🏆");
        this.titleText.setText("VICTORY!\n1st PLACE");
        this.titleText.setColor("#4ade80");
        celebrate = true;
      } else {
        this.trophyText.setText("🏆");
        this.titleText.setText(`${playerName.toUpperCase()} WINS!`);
        this.titleText.setColor("#f59e0b");
      }
    }

    const totalRolls = history.length;
    const captures = history.filter((h) => h.message.includes("Captured")).length;
    this.statsText.setText(`🎲 Total Rolls: ${totalRolls}    ⚔️ Captures: ${captures}`);

    this.container.setVisible(true);

    this.scene.tweens.add({
      targets: this.container,
      scaleX: 1,
      scaleY: 1,
      duration: animDuration(450),
      ease: "Back.Out",
    });

    // Trophy pulse animation
    this.trophyTween?.stop();
    if (!reduced) {
      this.trophyTween = this.scene.tweens.add({
        targets: this.trophyText,
        scaleX: ANIM.winTrophyPulseScale,
        scaleY: ANIM.winTrophyPulseScale,
        duration: animDuration(ANIM.winTrophyPulseDuration),
        ease: "Sine.InOut",
        yoyo: true,
        repeat: -1,
      });
    }

    if (celebrate) {
      this.particles?.winFireworks();
    }
  }

  hide(): void {
    if (!this.container) return;
    this.trophyTween?.stop();
    this.scene.tweens.add({
      targets: this.container,
      scaleX: 0,
      scaleY: 0,
      duration: animDuration(250),
      ease: "Back.In",
      onComplete: () => this.container.setVisible(false),
    });
  }

  private handlePlayAgain(): void {
    if (this.onPlayAgain) {
      this.onPlayAgain();
      return;
    }
    this.scene.scene.restart();
  }

  private handleClose(): void {
    if (this.onCloseAction) {
      this.onCloseAction();
      return;
    }
    const requestExit = this.scene.registry.get("onExit");
    if (typeof requestExit === "function") requestExit();
  }
}

export { WinnerPopup };
