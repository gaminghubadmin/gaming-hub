import Phaser from "phaser";
import TextureManager from "../managers/TextureManager";
import FruitManager from "../managers/FruitManager";
import SliceManager from "../managers/SliceManager";
import ScoreManager from "../managers/ScoreManager";
import ParticleManager from "../managers/ParticleManager";
import HUDManager from "../managers/HUDManager";
import AudioManager from "../../../snake-ladder/phaser/managers/AudioManager";
import { FruitEvents } from "../events/FruitEvents";
import type { FruitDef } from "../types/fruit.types";
import FruitNinjaMultiplayerDriver, {
  type FruitNinjaRemoteEvent,
} from "../managers/FruitNinjaMultiplayerDriver";
import { useMultiplayerStore, type WinnerInfo } from "../../../../store/multiplayerStore";
import { FIELD_WIDTH, FIELD_HEIGHT, type FruitNinjaState } from "@gaming-hub/game-engine";
import { FRUIT_NINJA_VISUAL_CONFIG } from "../constants/fruitNinjaVisualConfig";

export default class FruitNinjaScene extends Phaser.Scene {
  private texturesMgr!: TextureManager;
  private fruitManager!: FruitManager;
  private sliceManager!: SliceManager;
  private scoreManager!: ScoreManager;
  private particles!: ParticleManager;
  private hud!: HUDManager;
  private audio!: AudioManager;

  private multiplayerDriver?: FruitNinjaMultiplayerDriver;
  private isMultiplayer = false;
  private mySeat: number | null = null;
  private activeMatchId: string | null = null;

  private mode!: string;
  private lives = 3;
  private spawnEvent?: Phaser.Time.TimerEvent;
  private pendingBurstTimers: Phaser.Time.TimerEvent[] = [];
  private matchTimerEvent?: Phaser.Time.TimerEvent;
  private matchTimeLeft = 60;
  private gameOver = false;
  private isStarted = false;

  private clearAllSpawnTimers(): void {
    if (this.spawnEvent) {
      this.spawnEvent.destroy();
      this.spawnEvent = undefined;
    }
    for (const t of this.pendingBurstTimers) {
      t.destroy();
    }
    this.pendingBurstTimers = [];
  }

  // Combo tracking
  private lastSliceTime = 0;
  private comboCount = 0;

  constructor() {
    super("FruitNinjaScene");
  }

  create(): void {
    this.mode = this.registry.get("mode") || "classic";
    this.isMultiplayer = !!this.registry.get("isMultiplayer");
    this.gameOver = false;
    this.isStarted = false;
    this.lives = 3;
    this.matchTimeLeft = 60;
    this.comboCount = 0;
    this.lastSliceTime = 0;

    // 0. Render Authentic Dojo Wooden Board Arena Background (Depth 0)
    this.drawDojoBackground();

    // 1. Generate 3D Textures & Particles
    this.texturesMgr = new TextureManager(this);
    this.texturesMgr.generateTextures();

    // 2. Audio & Particle Manager
    this.audio = new AudioManager(this);
    this.audio.init();

    this.particles = new ParticleManager(this);

    // 3. Spawns & Physics
    this.fruitManager = new FruitManager(this, this.particles, this.mode);
    this.fruitManager.create();

    // 4. Trail & Slices
    this.sliceManager = new SliceManager(this, this.fruitManager);
    this.sliceManager.create();

    // 5. HUD & Scoring
    this.scoreManager = new ScoreManager(this);
    this.hud = new HUDManager(this);
    this.hud.create(this.mode, this.isMultiplayer);

    // 6. Multiplayer Driver Initialization
    if (this.isMultiplayer) {
      const currentStore = useMultiplayerStore.getState();
      this.mySeat = currentStore.mySeat;
      this.activeMatchId = currentStore.matchId;
      const names = currentStore.room?.players.map((p) => p.displayName) ?? [];

      this.multiplayerDriver = new FruitNinjaMultiplayerDriver(this.mySeat, names);

      this.multiplayerDriver.setOnStateUpdate((state: FruitNinjaState, events?: FruitNinjaRemoteEvent[]) => {
        this.applyMultiplayerState(state, events);
      });

      this.multiplayerDriver.setOnGameOver((winner, state) => {
        this.triggerGameOver(winner, state);
      });

      this.sliceManager.setAuthoritativeInput((type, x, y) => {
        this.multiplayerDriver?.sendSlice(type, x * FIELD_WIDTH / this.scale.width,
          y * FIELD_HEIGHT / this.scale.height);
      });
      this.hud.setSpectatorMode(this.mySeat === null);
      this.multiplayerDriver.start();
    }

    this.events.once("shutdown", () => {
      this.multiplayerDriver?.stop();
      this.clearAllSpawnTimers();
      if (this.matchTimerEvent) {
        this.matchTimerEvent.destroy();
        this.matchTimerEvent = undefined;
      }
      this.events.off(FruitEvents.FRUIT_SLICED);
      this.events.off(FruitEvents.BOMB_EXPLODED);
      this.events.off(FruitEvents.LIFE_LOST);
    });

    // 7. Event Bindings
    this.events.off(FruitEvents.FRUIT_SLICED);
    this.events.off(FruitEvents.BOMB_EXPLODED);
    this.events.off(FruitEvents.LIFE_LOST);

    this.events.on(FruitEvents.FRUIT_SLICED, (def: FruitDef) => {
      if (this.gameOver) return;
      this.audio.play("move");
      if (this.isMultiplayer) return;
      this.scoreManager.registerSlice(def);

      // Combo Tracking — matches ScoreManager's windowMs (300ms)
      const now = this.time.now;
      const comboWindow = FRUIT_NINJA_VISUAL_CONFIG.combos.windowMs;
      if (this.lastSliceTime > 0 && now - this.lastSliceTime <= comboWindow) {
        this.comboCount++;
        this.sliceManager.setComboActive(true, this.comboCount);
      } else {
        if (this.comboCount >= 3) {
          const bonus = this.comboCount * 10;
          this.scoreManager.addPoints(bonus);
          this.hud.showCombo(this.comboCount, bonus);
          this.audio.play("ladder");
          this.cameras.main.shake(120, 0.006 * Math.min(this.comboCount, 5));
        }
        this.comboCount = 1;
        this.sliceManager.setComboActive(false);
      }
      this.lastSliceTime = now;

      this.hud.updateScore(this.scoreManager.getScore());
    });

    this.events.on(FruitEvents.BOMB_EXPLODED, () => {
      if (this.gameOver) return;
      this.audio.play("snake");
      if (this.isMultiplayer) return;
      this.scoreManager.registerBomb();
      this.comboCount = 0;
      this.sliceManager.setComboActive(false);

      this.triggerGameOver(null, undefined, "bomb_hit");
    });

    this.events.on(FruitEvents.LIFE_LOST, () => {
      if (this.isMultiplayer || this.mode === "zen" || this.gameOver) return;

      this.audio.play("roll");
      this.scoreManager.registerMiss();
      this.comboCount = 0;
      this.sliceManager.setComboActive(false);
      this.lives--;
      this.hud.updateLives(this.lives);

      if (this.lives <= 0) {
        this.triggerGameOver(null, undefined, "out_of_lives");
      }
    });

    // Notify React wrapper that the scene is ready (avoids 100ms polling)
    const onSceneReady = this.registry.get("onSceneReady");
    if (typeof onSceneReady === "function") {
      onSceneReady(this);
    }

    // 8. Start with Cinematic 3-2-1 SLICE intro in single-player;
    // multiplayer uses the server-authoritative countdown state instead.
    if (!this.isMultiplayer) {
      this.hud.playStartIntro(() => {
        if (this.gameOver) return;
        this.isStarted = true;
        this.fruitManager.spawnFruit(1);
        this.scheduleNextSpawn();
        this.startTimer();
      });
    }
  }

  public toggleAudioMute(): boolean {
    if (!this.audio) return false;
    this.audio.toggleMute();
    return this.audio.isMuted();
  }

  public isAudioMuted(): boolean {
    return this.audio ? this.audio.isMuted() : false;
  }

  /**
   * Renders a warm wooden dojo board background with natural wood grain,
   * subtle plank seams, and a warm central spotlight that makes every fruit pop!
   */
  private drawDojoBackground(): void {
    const w = this.scale.width;
    const h = this.scale.height;
    const g = this.add.graphics().setDepth(0);

    // 1. Base dark walnut dojo tone
    g.fillStyle(0x23140a, 1.0);
    g.fillRect(0, 0, w, h);

    // 2. Horizontal wooden planks
    const plankHeight = 70;
    const plankColors = [0x2e1a0e, 0x361f11, 0x29160a, 0x331c0e, 0x2b170c, 0x3a2113, 0x281509];

    for (let y = 0; y < h; y += plankHeight) {
      const idx = Math.floor(y / plankHeight) % plankColors.length;
      g.fillStyle(plankColors[idx]!, 1.0);
      g.fillRect(0, y, w, plankHeight);

      // Plank top highlight line
      g.fillStyle(0xffffff, 0.04);
      g.fillRect(0, y, w, 1.5);

      // Plank bottom shadow seam
      g.fillStyle(0x0f0703, 0.85);
      g.fillRect(0, y + plankHeight - 2, w, 2);

      // Subtle horizontal wood grain lines
      g.lineStyle(0.6, 0x4a2d18, 0.12);
      for (let gy = y + 8; gy < y + plankHeight - 8; gy += 10) {
        g.beginPath();
        g.moveTo(0, gy);
        for (let gx = 0; gx <= w; gx += 30) {
          const wave = Math.sin(gx * 0.02 + gy * 0.1) * 1.5;
          g.lineTo(gx, gy + wave);
        }
        g.strokePath();
      }
    }

    // 3. Vertical dojo floorboards
    const plankCount = Math.max(6, Math.round(w / 80));
    const plankWidth = w / plankCount;
    g.lineStyle(1.5, 0x0f0703, 0.45);
    for (let i = 1; i < plankCount; i++) {
      g.beginPath();
      g.moveTo(i * plankWidth, 0);
      g.lineTo(i * plankWidth, h);
      g.strokePath();
    }

    // Dojo center spotlight / subtle dojo crest ring
    const centerX = w / 2;
    const centerY = h / 2;
    g.fillStyle(0xd97706, 0.04);
    g.fillCircle(centerX, centerY, Math.min(w, h) * 0.42);
    g.fillStyle(0xd97706, 0.025);
    g.fillCircle(centerX, centerY, Math.min(w, h) * 0.65);
  }

  private startTimer(): void {
    if (this.matchTimerEvent) {
      this.matchTimerEvent.destroy();
    }
    this.matchTimerEvent = this.time.addEvent({
      delay: 1000,
      callback: () => {
        if (this.gameOver || !this.isStarted) return;
        this.matchTimeLeft--;
        this.hud.updateTimer(this.matchTimeLeft);

        if (this.matchTimeLeft <= 0) {
          this.triggerGameOver(null, undefined, "time_up");
        }
      },
      loop: true,
    });
  }

  private scheduleNextSpawn(): void {
    if (this.gameOver || !this.isStarted) return;

    if (this.spawnEvent) {
      this.spawnEvent.destroy();
      this.spawnEvent = undefined;
    }

    const score = this.scoreManager.getScore();
    const { spawning } = FRUIT_NINJA_VISUAL_CONFIG;

    // Controlled interval: starts at 1600ms, gradually scales to min 950ms based on score
    const delay = Math.max(spawning.minSpawnDelayMs, spawning.baseSpawnDelayMs - score * 2.2);

    // Difficulty curve for burst count:
    // Score 0 - 59: 1 fruit per wave
    // Score 60 - 149: 1 to 2 fruits per wave
    // Score 150+: 2 to 3 fruits per wave (capped at 3)
    let maxWaveFruits = 1;
    if (score >= 150) {
      maxWaveFruits = 3;
    } else if (score >= 60) {
      maxWaveFruits = 2;
    }
    const minWaveFruits = Math.max(1, maxWaveFruits - 1);
    const waveCount = Phaser.Math.Between(minWaveFruits, maxWaveFruits);
    const velMult = Math.min(1.25, 1 + score / 800);

    this.spawnEvent = this.time.delayedCall(delay, () => {
      if (this.gameOver || !this.isStarted) return;

      const currentActive = this.fruitManager.getActiveFruitCount();
      const availableSlots = Math.max(0, spawning.maxActiveFruits - currentActive);
      const actualSpawnCount = Math.min(waveCount, availableSlots);

      if (actualSpawnCount > 0) {
        const spawnPositions = this.fruitManager.getSpacedSpawnPositions(
          actualSpawnCount,
          spawning.minSpawnSpacingX
        );

        // First fruit spawns immediately
        this.fruitManager.spawnFruitAt(spawnPositions[0], velMult);

        // Stagger remaining fruits in the wave
        for (let i = 1; i < actualSpawnCount; i++) {
          const posX = spawnPositions[i];
          const timer = this.time.delayedCall(i * spawning.burstDelayMs, () => {
            const idx = this.pendingBurstTimers.indexOf(timer);
            if (idx !== -1) this.pendingBurstTimers.splice(idx, 1);
            if (!this.gameOver && this.isStarted) {
              if (this.fruitManager.getActiveFruitCount() < spawning.maxActiveFruits) {
                this.fruitManager.spawnFruitAt(posX, velMult);
              }
            }
          });
          this.pendingBurstTimers.push(timer);
        }
      }

      this.scheduleNextSpawn();
    });
  }

  update(): void {
    if (this.gameOver) return;
    if (this.isMultiplayer) { this.sliceManager.update(); return; }

    const now = this.time.now;
    const comboWindow = FRUIT_NINJA_VISUAL_CONFIG.combos.windowMs;
    if (this.comboCount >= 3 && now - this.lastSliceTime > comboWindow) {
      const bonus = this.comboCount * 10;
      this.scoreManager.addPoints(bonus);
      this.hud.showCombo(this.comboCount, bonus);
      this.audio.play("ladder");
      this.cameras.main.shake(120, 0.006 * Math.min(this.comboCount, 5));
      this.comboCount = 0;
      this.sliceManager.setComboActive(false);
      this.hud.updateScore(this.scoreManager.getScore());
    } else if (now - this.lastSliceTime > comboWindow) {
      this.comboCount = 0;
      this.sliceManager.setComboActive(false);
    }

    this.fruitManager.update();
    this.sliceManager.update();
  }

  private applyMultiplayerState(state: FruitNinjaState, events?: FruitNinjaRemoteEvent[]): void {
    const current = useMultiplayerStore.getState();
    if (current.mySeat !== undefined && current.mySeat !== null && this.mySeat !== current.mySeat) {
      this.mySeat = current.mySeat;
    }
    const newMatch = Boolean(current.matchId && current.matchId !== this.activeMatchId);
    if (current.matchId) this.activeMatchId = current.matchId;
    // Only a new authoritative match may restart a completed scene.
    if (newMatch && !state.finished && !current.winner) {
      this.restartGameForRematch();
    }
    if (this.gameOver) return;
    this.isStarted = state.phase === "playing";
    this.hud.updateServerCountdown?.(state.phase, state.countdownEndsAtMs, state.serverTimeMs);
    this.fruitManager.syncAuthoritativeTargets(state, this.mySeat);

    const isSpectator = this.mySeat === null;
    this.hud.setSpectatorMode?.(isSpectator);

    if (isSpectator) {
      const p0 = state.players.find((p) => p.seat === 0);
      const p1 = state.players.find((p) => p.seat === 1);
      if (p0) this.hud.updateScore(p0.score);
      if (p1) this.hud.updateOpponentScore(p1.score);
    } else {
      const player = state.players.find((p) => p.seat === this.mySeat);
      if (player) {
        this.scoreManager.applyAuthoritativePlayer(player);
        this.hud.updateScore(player.score);
        this.lives = player.lives;
        this.hud.updateLives(this.lives);
      }
      const oppSeat = this.mySeat === 0 ? 1 : 0;
      const oppPlayer = state.players.find((p) => p.seat === oppSeat);
      if (oppPlayer) this.hud.updateOpponentScore(oppPlayer.score);
    }

    this.matchTimeLeft = Math.ceil((state.matchRemainingMs ?? 60000) / 1000);
    this.hud.updateTimer(this.matchTimeLeft);

    // Apply server-authoritative feedback events for the local seat
    if (events && events.length > 0 && this.mySeat !== null) {
      for (const ev of events) {
        if (ev.seat !== this.mySeat) continue;
        if (ev.type === "combo-bonus") {
          const count = Number(ev.comboCount ?? 3);
          const bonus = Number(ev.bonus ?? count * 10);
          this.hud.showCombo?.(count, bonus);
          this.audio?.play("ladder");
          this.cameras?.main?.shake(120, 0.006 * Math.min(count, 5));
        } else if (ev.type === "life-gained") {
          this.audio?.play("ladder");
        } else if (ev.type === "target-missed") {
          this.audio?.play("roll");
        }
      }
    }
  }

  private restartGameForRematch(): void {
    this.gameOver = false;
    this.isStarted = false;
    this.matchTimeLeft = 60;
    this.lives = 3;
    this.comboCount = 0;
    this.lastSliceTime = 0;

    this.notifyGameOver(false);
    this.clearAllSpawnTimers();
    if (this.matchTimerEvent) {
      this.matchTimerEvent.destroy();
      this.matchTimerEvent = undefined;
    }

    this.scoreManager.reset();
    this.fruitManager.clearAll();
    this.sliceManager.clear();
    this.sliceManager.setEnabled(true);
    this.hud.updateScore(0);
    this.hud.updateOpponentScore(0);
    this.hud.updateLives(3);
    this.hud.updateTimer(60);

    if (!this.isMultiplayer) {
      this.hud.playStartIntro(() => {
        if (this.gameOver) return;
        this.isStarted = true;
        this.fruitManager.spawnFruit(1);
        this.scheduleNextSpawn();
        this.startTimer();
      });
    }
  }

  private notifyGameOver(isOver: boolean): void {
    const cb = this.registry?.get("onGameOver");
    if (typeof cb === "function") cb(isOver);
  }

  private triggerGameOver(
    winner?: WinnerInfo | null,
    finalState?: FruitNinjaState,
    localReason?: string,
  ): void {
    if (this.gameOver) {
      return;
    }
    this.gameOver = true;
    this.notifyGameOver(true);

    this.clearAllSpawnTimers();
    if (this.matchTimerEvent) {
      this.matchTimerEvent.destroy();
      this.matchTimerEvent = undefined;
    }

    this.sliceManager.setEnabled(false);
    this.sliceManager.clear();
    this.fruitManager.clearAll();

    const resolvedWinner = winner ?? useMultiplayerStore.getState().winner;
    const endReason =
      localReason ??
      finalState?.endReason ??
      (useMultiplayerStore.getState().gameState as unknown as FruitNinjaState)?.endReason;

    if (this.isMultiplayer) {
      const winnerSeats = resolvedWinner?.winnerSeats ?? finalState?.winnerSeats ?? [];
      if (this.mySeat !== null && winnerSeats.includes(this.mySeat)) {
        this.audio?.play("win");
      }
    } else if (localReason === "time_up" && this.scoreManager.getScore() > 0) {
      this.audio?.play("win");
    }

    // Emit event with rich stats to FruitNinjaOverlays.tsx
    this.events.emit(FruitEvents.GAME_OVER, {
      stats: this.scoreManager.getStats(),
      winner: resolvedWinner,
      endReason,
    });
  }

  public startCustomSlice(x: number, y: number): void {
    if (this.gameOver) return;
    this.sliceManager.startSlicePoint(x, y);
  }

  public endCustomSlice(): void {
    if (!this.gameOver) this.sliceManager.endSlicePoint();
  }

  public handleCustomSlice(x: number, y: number): void {
    if (this.gameOver) return;
    this.sliceManager.addSlicePoint(x, y);
  }
}
export { FruitNinjaScene };
