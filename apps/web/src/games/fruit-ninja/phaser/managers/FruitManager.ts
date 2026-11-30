import Phaser from "phaser";
import { FIELD_WIDTH, FIELD_HEIGHT, type FruitNinjaState } from "@gaming-hub/game-engine";
import type { FruitType, FruitDef } from "../types/fruit.types";
import { FRUIT_DEFS } from "../types/fruit.types";
import { FruitEvents } from "../events/FruitEvents";
import type ParticleManager from "./ParticleManager";
import { FRUIT_NINJA_VISUAL_CONFIG } from "../constants/fruitNinjaVisualConfig";

export interface ActiveFruit {
  id: string;
  type: FruitType;
  sprite: Phaser.Physics.Arcade.Sprite;
  def: FruitDef;
  sliced: boolean;
  spawnTime: number;
}

export class FruitManager {
  private scene: Phaser.Scene;
  private particles: ParticleManager;
  private fruitsGroup!: Phaser.Physics.Arcade.Group;
  private halvesGroup!: Phaser.Physics.Arcade.Group;
  private activeFruits = new Map<string, ActiveFruit>();
  private idCounter = 0;
  private mode: string;

  constructor(scene: Phaser.Scene, particles: ParticleManager, mode: string) {
    this.scene = scene;
    this.particles = particles;
    this.mode = mode;
  }

  create(): void {
    this.fruitsGroup = this.scene.physics.add.group();
    this.halvesGroup = this.scene.physics.add.group();
  }

  getActiveFruitCount(): number {
    return this.activeFruits.size;
  }

  /**
   * Generates horizontally spaced spawn X coordinates for simultaneous bursts.
   */
  getSpacedSpawnPositions(count: number, minSpacing: number): number[] {
    const w = this.scene.scale.width;
    const minX = 90;
    const maxX = w - 90;
    const availableWidth = maxX - minX;

    if (count <= 1) {
      return [Phaser.Math.Between(minX, maxX)];
    }

    const segment = availableWidth / count;
    const positions: number[] = [];

    for (let i = 0; i < count; i++) {
      const segMin = minX + i * segment + 15;
      const segMax = minX + (i + 1) * segment - 15;
      const posX = Phaser.Math.Between(Math.round(segMin), Math.round(segMax));
      positions.push(posX);
    }

    return positions;
  }

  /**
   * Spawns a random fruit or bomb and launches it upward in a natural parabolic arc.
   */
  spawnFruit(velocityMultiplier = 1): void {
    this.spawnFruitAt(undefined, velocityMultiplier);
  }

  /**
   * Spawns a fruit or bomb at an explicit horizontal coordinate with velocity scaling.
   */
  spawnFruitAt(posX?: number, velocityMultiplier = 1): void {
    // Hard guard: never exceed maxActiveFruits
    if (this.activeFruits.size >= FRUIT_NINJA_VISUAL_CONFIG.spawning.maxActiveFruits) {
      return;
    }

    const w = this.scene.scale.width;
    const h = this.scene.scale.height;

    const types: FruitType[] = ["watermelon", "apple", "orange", "banana", "coconut", "kiwi"];
    let type: FruitType = types[Math.floor(Math.random() * types.length)]!;

    // Spawn bomb probability in classic mode
    const rand = Math.random();
    if (this.mode === "classic" && rand < 0.16) {
      type = "bomb";
    }

    const def = FRUIT_DEFS[type];
    const x = posX !== undefined ? Math.max(80, Math.min(w - 80, posX)) : Phaser.Math.Between(80, w - 80);
    const y = h + 45;

    // Create interactive physics sprite
    const sprite = this.fruitsGroup.create(x, y, `fn-${type}`) as Phaser.Physics.Arcade.Sprite;
    sprite.setCircle(def.radius, (140 - def.radius * 2) / 2, (140 - def.radius * 2) / 2);
    sprite.setDepth(20);

    // Parabolic trajectory calculations with bounded apex safely below top edge.
    // Higher velocityMultiplier gently tightens flight arcs as difficulty ramps up.
    const speedFactor = Math.max(1, Math.min(1.25, velocityMultiplier));
    const apexShift = Math.round((speedFactor - 1) * 140);
    const minApexY = Math.max(110, Math.round(h * 0.20) + apexShift); // At least 110px below top HUD
    const maxApexY = Math.max(minApexY + 30, Math.round(h * 0.42) + Math.round(apexShift * 0.5));
    const targetApexY = Phaser.Math.Between(minApexY, maxApexY);
    const riseDistance = y - targetApexY;
    const gravity = FRUIT_NINJA_VISUAL_CONFIG.gravity;

    // Exact vertical velocity needed to peak at targetApexY without overshooting
    const vy = -Math.sqrt(2 * gravity * riseDistance);

    // Time to reach peak and full natural flight duration
    const timeToApex = Math.abs(vy) / gravity;
    const totalFlightTime = timeToApex * 2;

    const targetX = w / 2 + Phaser.Math.Between(-180, 180);
    const vx = ((targetX - x) / totalFlightTime) * Math.min(1.15, speedFactor);

    sprite.setVelocity(vx, vy);
    sprite.setAngularVelocity(Phaser.Math.Between(
      FRUIT_NINJA_VISUAL_CONFIG.minAngularVelocity,
      FRUIT_NINJA_VISUAL_CONFIG.maxAngularVelocity
    ));

    const id = `fruit-${this.idCounter++}`;
    sprite.setData("id", id);

    this.activeFruits.set(id, {
      id,
      type,
      sprite,
      def,
      sliced: false,
      spawnTime: this.scene.time.now,
    });
  }

  // ─── Slicing split physics ──────────────────────────────────────────────────

  /**
   * Splits a fruit in two separate falling halves with physical outward impulses
   * perpendicular to the slice cut line.
   */
  splitFruit(id: string, sliceAngle = 0): void {
    const item = this.activeFruits.get(id);
    if (!item || item.sliced) return;

    const { x, y } = item.sprite;
    const type = item.type;
    const currentAngle = item.sprite.angle;

    item.sliced = true;
    const velocity = { x: item.sprite.body?.velocity.x ?? 0, y: item.sprite.body?.velocity.y ?? 0 };

    // Disable and hide original whole fruit
    item.sprite.disableBody(true, true);
    this.activeFruits.delete(id);
    item.sprite.destroy();

    if (type === "bomb") {
      this.particles.bombExplosion(x, y);
      this.scene.events.emit(FruitEvents.BOMB_EXPLODED, x, y);
      return;
    }

    this.scene.events.emit(FruitEvents.FRUIT_SLICED, item.def);

    // Spawn multi-layer juice and mist particles
    this.particles.fruitJuice(x, y, item.def.color, item.def.mistColor);

    // Compute outward perpendicular impulse vector
    const perpAngle = sliceAngle + Math.PI / 2;
    const impulse = FRUIT_NINJA_VISUAL_CONFIG.splitImpulseX;
    const impX = Math.cos(perpAngle) * impulse;
    const impY = Math.sin(perpAngle) * impulse * 0.5;

    // Spawn left half with rotation and impulse
    const leftHalf = this.halvesGroup.create(x, y, `fn-${type}-left`) as Phaser.Physics.Arcade.Sprite;
    leftHalf.setAngle(currentAngle);
    leftHalf.setVelocity(velocity.x - Math.abs(impX) - 40, velocity.y + impY + 20);
    leftHalf.setAngularVelocity(-FRUIT_NINJA_VISUAL_CONFIG.splitAngularSpeed);
    leftHalf.setDepth(15);

    // Spawn right half with rotation and impulse
    const rightHalf = this.halvesGroup.create(x, y, `fn-${type}-right`) as Phaser.Physics.Arcade.Sprite;
    rightHalf.setAngle(currentAngle);
    rightHalf.setVelocity(velocity.x + Math.abs(impX) + 40, velocity.y - impY + 20);
    rightHalf.setAngularVelocity(FRUIT_NINJA_VISUAL_CONFIG.splitAngularSpeed);
    rightHalf.setDepth(15);

    // Fade out and destroy halves smoothly
    this.scene.tweens.add({
      targets: [leftHalf, rightHalf],
      alpha: 0,
      delay: 550,
      duration: 350,
      ease: "Sine.In",
      onComplete: () => {
        leftHalf.destroy();
        rightHalf.destroy();
      },
    });
  }

  // ─── Boundaries update check ───────────────────────────────────────────────

  /** Multiplayer targets and hit flags come exclusively from the engine. */
  syncAuthoritativeTargets(state: FruitNinjaState, seat: number | null): void {
    const retained = new Set<string>();
    for (const target of state.targets) {
      const id = `server-${target.id}`;
      if (seat !== null && (target.slicedBy.includes(seat) || target.missedBy.includes(seat))) {
        if (target.slicedBy.includes(seat)) {
          const existing = this.activeFruits.get(id);
          const pos = existing ? { x: existing.sprite.x, y: existing.sprite.y, type: existing.type, points: existing.def.points } : null;
          this.splitFruit(id);
          if (pos && pos.type !== "bomb") {
            const label = pos.type === "life" ? "+1 ♥" : `+${pos.points}`;
            const color = pos.type === "life" ? "#4ade80" : "#facc15";
            this.spawnFloatingPopup(pos.x, pos.y, label, color);
          }
        }
        continue;
      }
      retained.add(id);
      let item = this.activeFruits.get(id);
      if (!item) {
        const def = FRUIT_DEFS[target.type];
        const sprite = this.fruitsGroup.create(0, 0, `fn-${target.type}`) as Phaser.Physics.Arcade.Sprite;
        sprite.setDepth(20);
        // Texture padding must not enlarge the visible fruit beyond engine geometry.
        const radius = target.type === "banana" || target.type === "life" ? 30 : target.type === "orange" ? 34 : 32;
        sprite.setDisplaySize(140 * radius / 53 * this.scene.scale.width / FIELD_WIDTH,
          140 * radius / 53 * this.scene.scale.height / FIELD_HEIGHT);
        if (sprite.body) sprite.body.enable = false;
        item = { id, type: target.type, sprite, def, sliced: false, spawnTime: this.scene.time.now };
        this.activeFruits.set(id, item);
      }
      item.sprite.setPosition(target.x * this.scene.scale.width / FIELD_WIDTH,
        target.y * this.scene.scale.height / FIELD_HEIGHT);
      item.sprite.setAngle(target.rotation);
    }
    for (const [id, item] of this.activeFruits) {
      if (!retained.has(id)) {
        item.sprite.destroy();
        this.activeFruits.delete(id);
      }
    }
  }

  private spawnFloatingPopup(x: number, y: number, label: string, color: string): void {
    if (!this.scene.add?.text || !this.scene.tweens?.add) return;
    const txt = this.scene.add.text(x, y - 10, label, {
      fontSize: "18px",
      fontFamily: "Outfit, sans-serif",
      fontStyle: "bold",
      color,
      stroke: "#0f172a",
      strokeThickness: 4,
    }).setOrigin(0.5).setDepth(50);

    this.scene.tweens.add({
      targets: txt,
      y: y - 40,
      alpha: 0,
      scaleX: 1.3,
      scaleY: 1.3,
      duration: 500,
      ease: "Cubic.Out",
      onComplete: () => txt.destroy(),
    });
  }

  update(): void {
    const h = this.scene.scale.height;

    // Check falling active fruits
    for (const [id, item] of this.activeFruits.entries()) {
      const y = item.sprite.y;

      // Clean up fallen fruits past screen bottom
      if (y > h + 100) {
        item.sprite.destroy();
        this.activeFruits.delete(id);

        // Missed normal fruit in classic mode incurs life lost
        if (item.type !== "bomb" && this.mode === "classic") {
          this.scene.events.emit(FruitEvents.LIFE_LOST);
        }
      }
    }
  }

  clearAll(): void {
    for (const item of this.activeFruits.values()) {
      item.sprite.destroy();
    }
    this.activeFruits.clear();
    this.fruitsGroup.clear(true, true);
    this.halvesGroup.clear(true, true);
  }

  getActiveFruitsList(): ActiveFruit[] {
    return Array.from(this.activeFruits.values());
  }
}

export default FruitManager;
