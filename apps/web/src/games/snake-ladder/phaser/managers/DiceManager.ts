import Phaser from "phaser";
import { GameEvents } from "../events/GameEvents";
import { ANIM, animDuration, prefersReducedMotion } from "../constants";

/** Dot positions for each die face (relative to center, within -22..+22 range) */
const DOT_PATTERNS: Array<Array<[number, number]>> = [
  /* 1 */ [[0, 0]],
  /* 2 */ [[-13, -13], [13, 13]],
  /* 3 */ [[-13, -13], [0, 0], [13, 13]],
  /* 4 */ [[-13, -13], [13, -13], [-13, 13], [13, 13]],
  /* 5 */ [[-13, -13], [13, -13], [0, 0], [-13, 13], [13, 13]],
  /* 6 */ [[-13, -15], [13, -15], [-13, 0], [13, 0], [-13, 15], [13, 15]],
];

const DICE_SIZE = 36; // half-size → 72×72 3D dice
const DICE_CORNER_RADIUS = 12;

export default class DiceManager {
  private scene: Phaser.Scene;
  private container!: Phaser.GameObjects.Container;
  private diceContainer!: Phaser.GameObjects.Container;
  private diceGraphics!: Phaser.GameObjects.Graphics;
  private pedestalGfx!: Phaser.GameObjects.Graphics;
  private pedestalColor = 0x38bdf8;
  private valueText!: Phaser.GameObjects.Text;
  private rollBtn!: Phaser.GameObjects.Graphics;
  private rollBtnLabel!: Phaser.GameObjects.Text;
  private isPortrait = false;
  private value = 1;
  private rolling = false;
  private enabled = true;
  private onRollOverride: (() => void) | null = null;

  constructor(scene: Phaser.Scene) {
    this.scene = scene;
  }

  create(x = 1080, y = 198, isPortrait = false): void {
    this.isPortrait = isPortrait;
    const reduced = prefersReducedMotion();

    // ── Glowing Floor Dais / Pedestal (Stationary behind the dice) ────
    this.pedestalGfx = this.scene.add.graphics();
    this.drawPedestal(this.pedestalColor);

    // Listen to TURN_CHANGED so the dice dais pulses with that player's neon color
    const onTurnChanged = (playerId: number) => {
      const colors = [0x38bdf8, 0xf43f5e, 0x10b981, 0xfbbf24];
      const c = colors[(playerId - 1) % 4] ?? 0x38bdf8;
      this.setPedestalColor(c);
    };
    this.scene.events.on(GameEvents.TURN_CHANGED, onTurnChanged);
    this.scene.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.scene.events.off(GameEvents.TURN_CHANGED, onTurnChanged);
    });

    // ── 3D Dice Face Graphics & Dedicated Tumbling Container ────
    this.diceGraphics = this.scene.add.graphics();
    this.draw3DDiceFace(this.value);

    // Hit area for clicking directly on the 3D dice
    const s = this.isPortrait ? 36 : 40;
    const cubeCy = this.isPortrait ? -24 : -30;
    const diceHitArea = this.scene.add.rectangle(0, 0, s * 2 + 16, s * 2 + 16, 0xffffff, 0);
    diceHitArea.setInteractive({ useHandCursor: true });
    diceHitArea.on("pointerdown", () => this.roll());
    diceHitArea.on("pointerover", () => {
      if (this.enabled && !reduced) {
        this.scene.tweens.add({ targets: this.diceContainer, scale: 1.05, duration: 100 });
      }
    });
    diceHitArea.on("pointerout", () => {
      if (!reduced) {
        this.scene.tweens.add({ targets: this.diceContainer, scale: 1.0, duration: 100 });
      }
    });

    // Hidden value text
    this.valueText = this.scene.add.text(0, 0, "", {
      fontSize: "0px",
      color: "#000000",
    }).setOrigin(0.5).setDepth(0);

    // Dedicated dice cube container that tumbles and rotates without affecting the roll button
    this.diceContainer = this.scene.add.container(0, cubeCy, [
      this.diceGraphics,
      diceHitArea,
      this.valueText,
    ]);

    // ── Physical 3D Push Button (Stationary) ─────────────────────────
    this.rollBtn = this.scene.add.graphics();
    this.draw3DRollButton(false, false);

    const btnW = this.isPortrait ? 240 : 490;
    const btnH = this.isPortrait ? 46 : 50;
    const btnCenterY = this.isPortrait ? 54 : 56;
    const btnHitArea = this.scene.add.rectangle(0, btnCenterY, btnW, btnH, 0xffffff, 0);
    btnHitArea.setInteractive({ useHandCursor: true });
    btnHitArea.on("pointerdown", () => {
      this.draw3DRollButton(true, true);
      this.roll();
    });
    btnHitArea.on("pointerup", () => {
      if (this.enabled) this.draw3DRollButton(true, false);
    });
    btnHitArea.on("pointerover", () => {
      if (this.enabled) this.draw3DRollButton(true, false);
    });
    btnHitArea.on("pointerout", () => {
      if (this.enabled) this.draw3DRollButton(false, false);
    });

    this.rollBtnLabel = this.scene.add.text(0, btnCenterY, "ROLL DICE", {
      fontSize: this.isPortrait ? "15px" : "20px",
      color: "#ffffff",
      fontFamily: "Outfit, sans-serif",
      fontStyle: "bold",
      letterSpacing: this.isPortrait ? 0.5 : 2,
      shadow: {
        offsetX: 0,
        offsetY: 2,
        color: "#1e1b4b",
        blur: 3,
        fill: true,
      },
    }).setOrigin(0.5);

    this.container = this.scene.add.container(x, y, [
      this.pedestalGfx,
      this.diceContainer,
      this.rollBtn,
      btnHitArea,
      this.rollBtnLabel,
    ]);

    this.container.setDepth(100);
  }

  private drawPedestal(color: number): void {
    this.pedestalGfx.clear();
    const cubeCy = this.isPortrait ? -24 : -30;
    const r = this.isPortrait ? 38 : 46;
    const daisY = cubeCy + 24;

    // Ambient radial floor glow
    this.pedestalGfx.fillStyle(color, 0.16);
    this.pedestalGfx.fillEllipse(0, daisY, r * 2.3, r * 1.15);

    // Outer concentric sci-fi dais ring
    this.pedestalGfx.lineStyle(1.6, color, 0.5);
    this.pedestalGfx.strokeEllipse(0, daisY, r * 2.0, r * 0.96);

    // Inner floor platform disk
    this.pedestalGfx.fillStyle(0x0a1022, 0.92);
    this.pedestalGfx.fillEllipse(0, daisY, r * 1.6, r * 0.76);

    this.pedestalGfx.lineStyle(1.2, 0x1e2d4d, 0.85);
    this.pedestalGfx.strokeEllipse(0, daisY, r * 1.6, r * 0.76);
  }

  setPedestalColor(color: number): void {
    this.pedestalColor = color;
    this.drawPedestal(color);
  }

  private getButtonDims(pressed = false) {
    const btnW = this.isPortrait ? 240 : 490;
    const btnH = this.isPortrait ? 46 : 50;
    const bx = -btnW / 2;
    const by = 31 + (pressed ? 3 : 0);
    const r = this.isPortrait ? 10 : 14;
    const depth = pressed ? 2 : (this.isPortrait ? 4 : 5);
    return { btnW, btnH, bx, by, r, depth };
  }

  private draw3DRollButton(hover: boolean, pressed: boolean): void {
    this.rollBtn.clear();
    const { btnW, btnH, bx, by, r, depth } = this.getButtonDims(pressed);

    // Ambient purple/indigo drop glow aura
    this.rollBtn.fillStyle(0x6366f1, hover ? 0.28 : 0.18);
    this.rollBtn.fillRoundedRect(bx - 3, by - 2, btnW + 6, btnH + 6, r + 2);

    // Button drop shadow
    this.rollBtn.fillStyle(0x000000, 0.45);
    this.rollBtn.fillRoundedRect(bx, by + depth + 3, btnW, btnH, r);

    // Button 3D bottom extrusion edge
    this.rollBtn.fillStyle(0x2e1065, 1); // Dark royal violet extrusion
    this.rollBtn.fillRoundedRect(bx, by + depth, btnW, btnH, r);

    // Main 3D button face
    const btnColor = hover ? 0x7c3aed : 0x6366f1;
    this.rollBtn.fillStyle(btnColor, 1);
    this.rollBtn.fillRoundedRect(bx, by, btnW, btnH, r);

    // Upper gradient highlight
    this.rollBtn.fillStyle(0x8b5cf6, hover ? 0.45 : 0.35);
    this.rollBtn.fillRoundedRect(bx, by, btnW, btnH * 0.55, { tl: r, tr: r, bl: 0, br: 0 });

    // Top specular bevel highlight
    this.rollBtn.fillStyle(0xffffff, hover ? 0.42 : 0.28);
    this.rollBtn.fillRoundedRect(bx + 1, by + 1, btnW - 2, 6, { tl: r - 1, tr: r - 1, bl: 0, br: 0 });

    // Metallic luminous border outline
    this.rollBtn.lineStyle(1.8, hover ? 0xc084fc : 0x818cf8, 0.95);
    this.rollBtn.strokeRoundedRect(bx, by, btnW, btnH, r);
  }

  private drawDisabledButton(): void {
    this.rollBtn.clear();
    const { btnW, btnH, bx, by, r } = this.getButtonDims(false);

    // Disabled shadow
    this.rollBtn.fillStyle(0x000000, 0.2);
    this.rollBtn.fillRoundedRect(bx, by + 3, btnW, btnH, r);

    // Disabled slab
    this.rollBtn.fillStyle(0x0f172a, 1);
    this.rollBtn.fillRoundedRect(bx, by + 2, btnW, btnH, r);

    // Disabled face
    this.rollBtn.fillStyle(0x1e293b, 1);
    this.rollBtn.fillRoundedRect(bx, by, btnW, btnH, r);

    this.rollBtn.lineStyle(1, 0x334155, 0.4);
    this.rollBtn.strokeRoundedRect(bx, by, btnW, btnH, r);
  }

  /** Draw 3D physical cube dice with inset pips and bevel highlights */
  private draw3DDiceFace(face: number): void {
    this.diceGraphics.clear();
    const s = this.isPortrait ? 36 : 40;
    const r = this.isPortrait ? 11 : 12;
    const cy = 0;
    const depth = this.isPortrait ? 6 : 7;
    const dotSpacingRatio = this.isPortrait ? 1.0 : (15 / 13);

    // ── 1. Soft Ambient Ground Shadow ──
    this.diceGraphics.fillStyle(0x000000, 0.2);
    this.diceGraphics.fillRoundedRect(-s - 4, cy - s + depth + 4, (s + 4) * 2, (s + 4) * 2, r + 2);
    this.diceGraphics.fillStyle(0x000000, 0.35);
    this.diceGraphics.fillRoundedRect(-s, cy - s + depth + 2, s * 2, s * 2, r);

    // ── 2. Extruded 3D Bottom Slab Edge ──
    this.diceGraphics.fillStyle(0x94a3b8, 1); // Darker slate edge
    this.diceGraphics.fillRoundedRect(-s, cy - s + depth, s * 2, s * 2, r);
    this.diceGraphics.fillStyle(0xcfd8dc, 1);
    this.diceGraphics.fillRoundedRect(-s, cy - s + depth - 2, s * 2, s * 2, r);

    // ── 3. Main Ivory Top Surface ──
    this.diceGraphics.fillStyle(0xffffff, 1);
    this.diceGraphics.fillRoundedRect(-s, cy - s, s * 2, s * 2, r);

    // ── 4. 3D Bevel Highlights & Rim ──
    // Top specular highlight
    this.diceGraphics.fillStyle(0xffffff, 0.7);
    this.diceGraphics.fillRoundedRect(-s + 2, cy - s + 2, s * 2 - 4, 6, { tl: r - 2, tr: r - 2, bl: 0, br: 0 });

    // Left specular highlight
    this.diceGraphics.fillStyle(0xffffff, 0.4);
    this.diceGraphics.fillRoundedRect(-s + 2, cy - s + 6, 4, s * 2 - 12, { tl: 0, tr: 0, bl: 0, br: 0 });

    // Outer subtle contour
    this.diceGraphics.lineStyle(2, 0x475569, 0.6);
    this.diceGraphics.strokeRoundedRect(-s, cy - s, s * 2, s * 2, r);

    // ── 5. Inset 3D Pips / Dots ──
    const clampedFace = Math.max(1, Math.min(face, 6));
    const dots = DOT_PATTERNS[clampedFace - 1] ?? DOT_PATTERNS[0];
    const isOneOrSix = clampedFace === 1;

    for (const [dx, dy] of dots) {
      const pipX = dx * dotSpacingRatio;
      const pipY = dy * dotSpacingRatio + cy;
      const pipRadius = clampedFace === 1 ? (this.isPortrait ? 8 : 10.5) : (this.isPortrait ? 5.5 : 7.2);

      // Inset drop shadow (simulates carved recess)
      this.diceGraphics.fillStyle(0x000000, 0.25);
      this.diceGraphics.fillCircle(pipX + 1, pipY + 1.2, pipRadius + 0.5);

      // Deep pip body (Crimson for 1, Obsidian Navy for others)
      const pipColor = isOneOrSix ? 0xdc2626 : 0x0f172a;
      this.diceGraphics.fillStyle(pipColor, 1);
      this.diceGraphics.fillCircle(pipX, pipY, pipRadius);

      // Pip inner bevel shadow
      this.diceGraphics.fillStyle(0x000000, 0.35);
      this.diceGraphics.fillCircle(pipX + 0.5, pipY + 0.8, pipRadius - 1.5);

      // Pip specular glint
      this.diceGraphics.fillStyle(0xffffff, 0.7);
      this.diceGraphics.fillCircle(pipX - pipRadius * 0.35, pipY - pipRadius * 0.35, pipRadius * 0.35);
    }
  }

  enable(): void {
    this.enabled = true;
    this.draw3DRollButton(false, false);
    this.rollBtnLabel.setAlpha(1);
    this.rollBtnLabel.setText("ROLL DICE");
    this.container.setAlpha(1);
  }

  disable(): void {
    this.enabled = false;
    this.drawDisabledButton();
    this.rollBtnLabel.setAlpha(0.4);
    this.rollBtnLabel.setText("ROLL DICE");
    this.container.setAlpha(0.7);
  }

  /** Visually show 'waiting' state without blocking programmatic rolls */
  setWaiting(playerName: string): void {
    this.drawDisabledButton();
    this.rollBtnLabel.setAlpha(0.6);
    this.rollBtnLabel.setText(`${playerName}'s turn...`);
    this.container.setAlpha(0.7);
  }

  getValue(): number {
    return this.value;
  }

  /** Human player click — requires enabled state */
  roll(): void {
    if (this.rolling || !this.enabled) return;
    if (this.onRollOverride) {
      this.onRollOverride();
      return;
    }
    this.startRoll();
  }

  /** AI-triggered roll — bypasses the enabled guard */
  rollForAI(): void {
    this.rolling = false;
    this.startRoll();
  }

  /** Route human clicks to an external handler (multiplayer driver). */
  setOnRoll(handler: (() => void) | null): void {
    this.onRollOverride = handler;
  }

  /** Set the dice face instantly from an authoritative value. */
  setValue(value: number): void {
    this.value = Phaser.Math.Clamp(Math.round(value), 1, 6);
    this.draw3DDiceFace(this.value);
  }

  /** Animate a shuffle that lands on an authoritative value. */
  rollTo(value: number): void {
    this.rolling = false;
    this.startRoll(Phaser.Math.Clamp(Math.round(value), 1, 6));
  }

  /** Override the roll button label. */
  setPrompt(text: string): void {
    this.rollBtnLabel.setText(text);
    this.rollBtnLabel.setAlpha(1);
  }

  private startRoll(forced?: number): void {
    this.rolling = true;
    this.disable();
    this.scene.events.emit(GameEvents.DICE_ROLL_STARTED);

    const reduced = prefersReducedMotion();
    if (!reduced && this.pedestalGfx) {
      this.scene.tweens.add({
        targets: this.pedestalGfx,
        scaleX: 1.1,
        scaleY: 1.1,
        duration: animDuration(150),
        yoyo: true,
        ease: "Sine.InOut",
      });
    }
    if (reduced) {
      // Skip animation, go straight to result
      const value = forced ?? Phaser.Math.Between(1, 6);
      this.value = value;
      this.draw3DDiceFace(value);
      this.rolling = false;
      this.scene.events.emit(GameEvents.DICE_ROLLED, value);
      return;
    }

    let count = 0;
    const totalFrames = ANIM.diceRollFrames;

    const tick = () => {
      count++;
      const temp = Phaser.Math.Between(1, 6);
      this.draw3DDiceFace(temp);

      // 3D Tumbling rotation & lift on dice cube only
      this.scene.tweens.add({
        targets: this.diceContainer,
        scale: count % 2 === 0 ? 1.12 : 0.94,
        angle: Phaser.Math.Between(-16, 16),
        duration: animDuration(45),
        ease: "Sine.InOut",
      });

      if (count < totalFrames) {
        this.scene.time.delayedCall(animDuration(ANIM.diceFrameDelay), tick);
      } else {
        this.finishRoll(forced);
      }
    };

    tick();
  }

  private finishRoll(forced?: number): void {
    const value = forced !== undefined ? forced : Phaser.Math.Between(1, 6);
    this.value = value;
    this.draw3DDiceFace(this.value);

    const reduced = prefersReducedMotion();
    if (reduced) {
      this.diceContainer.setScale(1);
      this.diceContainer.setAngle(0);
      this.rolling = false;
      this.scene.events.emit(GameEvents.DICE_ROLLED, this.value);
      return;
    }

    // 3D Landing bounce with rotation reset on dice cube only
    this.scene.tweens.add({
      targets: this.diceContainer,
      scale: ANIM.diceLandingScale,
      angle: 0,
      duration: animDuration(ANIM.diceLandingDuration),
      ease: "Back.Out",
      yoyo: true,
      onComplete: () => {
        this.diceContainer.setScale(1);
        this.diceContainer.setAngle(0);
        this.rolling = false;
        this.scene.events.emit(GameEvents.DICE_ROLLED, this.value);
      },
    });
  }

  unlock(): void {
    this.enable();
  }

  reset(): void {
    this.rolling = false;
    this.value = 1;
    this.draw3DDiceFace(1);
    this.diceContainer.setScale(1);
    this.diceContainer.setAngle(0);
    this.enable();
  }
}

export { DiceManager };

