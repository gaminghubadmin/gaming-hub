import Phaser from "phaser";
import BoardManager from "../managers/BoardManager";
import PlayerManager, { PLAYER_COLORS } from "../managers/PlayerManager";
import DiceManager from "../managers/DiceManager";
import GameManager from "../managers/GameManager";
import MultiplayerDriver from "../managers/MultiplayerDriver";
import { SnakeManager } from "../managers/SnakeManager";
import { LadderManager } from "../managers/LadderManager";
import { HUDManager } from "../managers/HUDManager";
import { AudioManager } from "../managers/AudioManager";
import { ParticleManager } from "../managers/ParticleManager";
import WinnerPopup from "../ui/WinnerPopup";
import { FeedbackText } from "../ui/FeedbackText";
import { CountdownOverlay } from "../ui/CountdownOverlay";
import { GameEvents } from "../events/GameEvents";
import { ANIM, animDuration, prefersReducedMotion } from "../constants";
import type { MoveHistoryEntry } from "../managers/GameManager";

export default class SnakeLadderScene extends Phaser.Scene {
  private board!: BoardManager;
  private playerManager!: PlayerManager;
  private dice!: DiceManager;
  private gameManager!: GameManager;
  private multiplayerDriver!: MultiplayerDriver;
  private hud!: HUDManager;
  private snakeManager!: SnakeManager;
  private ladderManager!: LadderManager;
  private audio!: AudioManager;
  private particles!: ParticleManager;
  private winnerPopup!: WinnerPopup;
  private feedback!: FeedbackText;
  private countdown!: CountdownOverlay;
  private activeMode: "ai" | "pvp" = "ai";
  private activePlayerCount = 2;

  constructor() {
    super("SnakeLadderScene");
  }

  create(): void {
    const isPortrait = (this.registry.get("isPortrait") as boolean) ?? false;
    const mode = (this.registry.get("mode") as "ai" | "pvp") ?? "ai";
    const count = (this.registry.get("players") as number) ?? 2;
    const mySeat = (this.registry.get("seat") as number | null | undefined) ?? null;
    const names = (this.registry.get("names") as string[] | undefined) ?? [];
    const reduced = prefersReducedMotion();

    this.activeMode = mode;
    this.activePlayerCount = count;

    const canvasW = isPortrait ? 720 : 1360;
    const canvasH = isPortrait ? 1080 : 800;

    // ── 0. Atmospheric Ambient Backdrop & Vignette (depth -1) ───────────
    const bgG = this.add.graphics();
    bgG.setDepth(-1);

    // Deep gradient fill
    bgG.fillGradientStyle(0x0b1120, 0x0b1120, 0x030712, 0x030712, 1);
    bgG.fillRect(0, 0, canvasW, canvasH);

    // Ambient radial lighting behind board
    bgG.fillStyle(0x1e3a8a, 0.25);
    bgG.fillCircle(isPortrait ? 360 : 400, isPortrait ? 470 : 400, isPortrait ? 330 : 360);
    bgG.fillStyle(0x3b82f6, 0.08);
    bgG.fillCircle(isPortrait ? 360 : 400, isPortrait ? 470 : 400, isPortrait ? 220 : 240);
    if (!isPortrait) {
      bgG.fillStyle(0x312e81, 0.15);
      bgG.fillCircle(1080, 400, 360);
    }

    // ── 1. Board (depth 0–3) ─────────────────────────────────────────────
    const boardSize = isPortrait ? 660 : 680;
    const boardOffsetX = isPortrait ? 30 : 60;
    const boardOffsetY = isPortrait ? 140 : 60;
    this.board = new BoardManager(this, boardSize, boardOffsetX, boardOffsetY);
    this.board.drawBoard();


    // ── 2. Snakes & Ladders (depth 4–5) ─────────────────────────────────
    this.snakeManager = new SnakeManager();
    this.ladderManager = new LadderManager();
    this.snakeManager.drawSnakes(this, this.board);
    this.ladderManager.drawLadders(this, this.board);

    // ── 3. Particles (depth 6, 150) ──────────────────────────────────────
    this.particles = new ParticleManager(this);

    // ── 4. Players (depth 50) ────────────────────────────────────────────
    this.playerManager = new PlayerManager(this, this.board);
    this.playerManager.createPlayers(count);
    if (names.length > 0) this.playerManager.setNames(names);

    // ── 5. HUD sidebar / mobile header & deck (depth 10) ─────────────────
    this.hud = new HUDManager(this);
    this.hud.create(count, isPortrait);
    if (names.length > 0) this.hud.setNames(names);

    // ── 6. Dice (depth 100) ─────────────────────────────────────────────
    this.dice = new DiceManager(this);
    this.dice.create(isPortrait ? 182 : 1080, isPortrait ? 945 : 198, isPortrait);

    // ── 7. Feedback text ─────────────────────────────────────────────────
    this.feedback = new FeedbackText(this);

    // ── 8. Winner popup (depth 200) ──────────────────────────────────────
    this.winnerPopup = new WinnerPopup(this, this.particles);
    this.winnerPopup.create();

    // ── 9. Countdown overlay ─────────────────────────────────────────────
    this.countdown = new CountdownOverlay(this);

    // ── 10. Audio ────────────────────────────────────────────────────────
    this.audio = new AudioManager(this);
    this.audio.init();
    this.hud.onSoundToggle(() => this.audio.toggleMute());

    // ── 11. Board entry animation ────────────────────────────────────────
    if (!reduced) {
      this.cameras.main.fadeIn(animDuration(ANIM.boardEntryDuration), 0, 0, 0);
    }

    // ── 12. Start game logic ─────────────────────────────────────────────
    const startGame = () => {
      if (mode === "pvp") {
        this.multiplayerDriver = new MultiplayerDriver(
          this,
          this.board,
          this.playerManager,
          this.dice,
          this.hud,
          this.snakeManager,
          this.ladderManager,
          this.feedback,
          this.winnerPopup,
          mySeat,
        );
        this.multiplayerDriver.start();
      } else {
        this.gameManager = new GameManager(
          this,
          this.board,
          this.playerManager,
          this.dice,
          this.snakeManager,
          this.ladderManager,
          this.hud,
          this.feedback,
        );
        this.gameManager.init(mode, count);
      }
    };

    // Multiplayer rooms synchronize readiness via the lobby load-ack handshake,
    // so start immediately in PvP (for both seated players and spectators) to
    // avoid missing early server turns during a local countdown overlay.
    if (mode === "pvp") {
      startGame();
    } else {
      // Show countdown, then start AI match
      this.countdown.show(names, count, startGame);
    }

    // ── 13. Event bindings (cleaned up on SHUTDOWN to prevent duplicate listeners after restart) ──
    const onDiceRollStarted = () => { this.audio.play("roll"); };
    const onTileReached = () => { this.audio.play("move"); };
    const onSnakeHit = (_playerId: number, from: number, _to: number) => {
      this.audio.play("snake");
      const fromPos = this.board.getTilePosition(from);
      this.particles.burstAt(fromPos.x, fromPos.y, reduced ? 10 : 20);
    };
    const onLadderClimb = (_playerId: number, from: number, _to: number) => {
      this.audio.play("ladder");
      const fromPos = this.board.getTilePosition(from);
      this.particles.tileSparkle(fromPos.x, fromPos.y, 0x10b981);
    };
    const onGameOver = (payload: { name: string; history: MoveHistoryEntry[] }) => {
      this.audio.play("win");
      this.time.delayedCall(animDuration(600), () => {
        this.winnerPopup.show(payload.name, payload.history);
      });
    };
    const onPlayerWin = (payload?: { won?: boolean; isDraw?: boolean; isSpectator?: boolean }) => {
      if (!payload || payload.won) {
        this.audio.play("win");
      }
    };
    const onMovementFinished = (playerId: number, tile: number) => {
      const color = PLAYER_COLORS[(playerId - 1) % PLAYER_COLORS.length] ?? 0xffffff;
      this.board.highlightTile(tile, color);
    };

    this.events.on(GameEvents.DICE_ROLL_STARTED, onDiceRollStarted);
    this.events.on(GameEvents.TILE_REACHED, onTileReached);
    this.events.on(GameEvents.SNAKE_HIT, onSnakeHit);
    this.events.on(GameEvents.LADDER_CLIMB, onLadderClimb);
    this.events.on(GameEvents.GAME_OVER, onGameOver);
    this.events.on(GameEvents.PLAYER_WIN, onPlayerWin);
    this.events.on(GameEvents.MOVEMENT_FINISHED, onMovementFinished);

    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.events.off(GameEvents.DICE_ROLL_STARTED, onDiceRollStarted);
      this.events.off(GameEvents.TILE_REACHED, onTileReached);
      this.events.off(GameEvents.SNAKE_HIT, onSnakeHit);
      this.events.off(GameEvents.LADDER_CLIMB, onLadderClimb);
      this.events.off(GameEvents.GAME_OVER, onGameOver);
      this.events.off(GameEvents.PLAYER_WIN, onPlayerWin);
      this.events.off(GameEvents.MOVEMENT_FINISHED, onMovementFinished);
    });

    const onSceneReady = this.registry.get("onSceneReady");
    if (typeof onSceneReady === "function") onSceneReady();
  }

  public syncRoomProps(props: { players: number; seat: number | null; names: string[] }): void {
    if (this.activeMode === "pvp" && props.players !== this.activePlayerCount && props.players >= 2) {
      this.scene.restart();
      return;
    }
    if (this.multiplayerDriver) {
      this.multiplayerDriver.setMySeat(props.seat);
    }
    this.updateNames(props.names);
  }

  public updateNames(names: string[]): void {
    if (!names || names.length === 0) return;
    if (this.playerManager) {
      this.playerManager.setNames(names);
    }
    if (this.hud) {
      this.hud.setNames(names);
    }
  }
}
