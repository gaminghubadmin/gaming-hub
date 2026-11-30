import Phaser from "phaser";
import BoardManager from "../managers/BoardManager";
import TokenManager from "../managers/TokenManager";
import DiceManager from "../managers/DiceManager";
import GameManager from "../managers/GameManager";
import HUDManager from "../managers/HUDManager";
import LudoMultiplayerDriver from "../managers/LudoMultiplayerDriver";
import { LudoRuleEngine } from "../engine/LudoRuleEngine";
import { LudoAI } from "../ai/LudoAI";
import { DEFAULT_SETTINGS, type LudoSettings, type PlayerColor } from "../types/ludo.types";
import { LudoEvents } from "../events/LudoEvents";
import { PLAYER_COLORS_ORDER } from "../data/boardLayout";
import WinnerPopup from "../ui/WinnerPopup";
import FeedbackText from "../ui/FeedbackText";
import CountdownOverlay from "../ui/CountdownOverlay";
import MovePathOverlay from "../ui/MovePathOverlay";
import ParticleManager from "../../../snake-ladder/phaser/managers/ParticleManager";
import AudioManager from "../../../snake-ladder/phaser/managers/AudioManager";

export default class LudoScene extends Phaser.Scene {
  private board!: BoardManager;
  private tokenManager!: TokenManager;
  private dice!: DiceManager;
  private gameManager!: GameManager;
  private multiplayerDriver!: LudoMultiplayerDriver;
  private hud!: HUDManager;
  private ruleEngine!: LudoRuleEngine;
  private ai!: LudoAI;
  private particles!: ParticleManager;
  private audio!: AudioManager;
  private winnerPopup!: WinnerPopup;
  private feedback!: FeedbackText;
  private countdown!: CountdownOverlay;
  private pathOverlay!: MovePathOverlay;
  private activeOnline = false;
  private activePlayerCount = 2;

  constructor() {
    super("LudoScene");
  }

  create(): void {
    const isPortrait  = (this.registry.get("isPortrait") as boolean) ?? false;
    const mode        = (this.registry.get("mode") as "ai" | "pvp") ?? "ai";
    const playerCount = (this.registry.get("players") as number) ?? 4;
    const mySeat      = (this.registry.get("seat") as number | null | undefined) ?? null;
    const names       = (this.registry.get("names") as string[] | undefined) ?? [];
    const online      = (this.registry.get("online") as boolean | undefined) ?? false;
    const isReconnect = (this.registry.get("reconnect") as boolean | undefined) ?? false;

    this.activeOnline = online;
    this.activePlayerCount = playerCount;

    const settings: LudoSettings = {
      ...DEFAULT_SETTINGS,
      playerCount: playerCount === 2 ? 2 : 4,
      mode,
    };

    const canvasW = isPortrait ? 720 : 1360;
    const canvasH = isPortrait ? 1080 : 800;

    // 0. Ambient backdrop lighting
    const bgG = this.add.graphics();
    bgG.setDepth(-1);
    bgG.fillGradientStyle(0x0a0f1d, 0x0a0f1d, 0x030712, 0x030712, 1);
    bgG.fillRect(0, 0, canvasW, canvasH);
    bgG.fillStyle(0x1e3a8a, 0.2);
    bgG.fillCircle(isPortrait ? 360 : 400, isPortrait ? 470 : 400, isPortrait ? 330 : 380);
    if (!isPortrait) {
      bgG.fillStyle(0x312e81, 0.15);
      bgG.fillCircle(1080, 400, 360);
    }

    // 1. Audio & Particles
    this.audio = new AudioManager(this);
    this.audio.init();
    this.particles = new ParticleManager(this);

    // 2. Board
    const boardOffsetX = isPortrait ? 20 : 0;
    const boardOffsetY = isPortrait ? 140 : 0;
    const boardPx = isPortrait ? 680 : 800;
    this.board = new BoardManager(this, boardOffsetX, boardOffsetY, boardPx);
    this.board.drawBoard();

    // 3. Move Path Overlay (Behind tokens, above board)
    this.pathOverlay = new MovePathOverlay(this);

    // 4. Rule engine & AI
    this.ruleEngine = new LudoRuleEngine(settings);
    this.ai = new LudoAI();

    // 5. Token Manager
    this.tokenManager = new TokenManager(this);
    const activeColors: PlayerColor[] =
      playerCount === 2 ? ["green", "blue"] : PLAYER_COLORS_ORDER.slice(0, playerCount);
    const initialTokens = activeColors.flatMap((color) =>
      Array.from({ length: 4 }, (_, ti) => ({
        id: `${color}-${ti}`,
        color,
        index: ti,
        position: -1,
        state: "yard" as const,
      })),
    );
    this.tokenManager.createTokens(initialTokens);

    // 6. HUD & UI
    this.hud = new HUDManager(this);
    this.hud.create(playerCount, isPortrait, activeColors);
    this.hud.setMySeat(online ? mySeat : 0);
    if (names.length > 0) this.hud.setNames(names);
    this.hud.applyColors(activeColors);

    // Sound toggle actually mutes/unmutes AudioManager
    this.hud.setSoundToggleCallback(() => {
      this.audio.toggleMute();
    });

    // 7. Dice
    this.dice = new DiceManager(this);
    this.dice.create(isPortrait ? 182 : 1080, isPortrait ? 945 : 198, isPortrait, activeColors);

    // 8. Feedback Text
    this.feedback = new FeedbackText(this);

    // 9. Winner Popup
    this.winnerPopup = new WinnerPopup(this, this.particles);
    this.winnerPopup.create();

    // 10. Countdown Overlay
    this.countdown = new CountdownOverlay(this);

    // 11. Game logic
    const startGame = () => {
      if (online) {
        this.multiplayerDriver = new LudoMultiplayerDriver(
          this,
          this.tokenManager,
          this.dice,
          this.hud,
          this.winnerPopup,
          mySeat,
          names,
          this.feedback,
          this.pathOverlay,
          playerCount === 4 ? 4 : 2,
        );
        this.multiplayerDriver.start();
      } else {
        this.gameManager = new GameManager(
          this,
          this.board,
          this.tokenManager,
          this.dice,
          this.hud,
          this.ruleEngine,
          this.ai,
          this.feedback,
          this.pathOverlay,
        );
        this.gameManager.init(mode, playerCount === 2 ? 2 : 4);
      }
    };

    // Board entry animation, then countdown (for fresh games only)
    if (!isReconnect && !online) {
      this.board.animateBoardEntry(() => {
        this.countdown.show(
          names.length > 0 ? names : ["Player 1", "Player 2", "Player 3", "Player 4"],
          playerCount,
          () => startGame(),
        );
      });
    } else {
      // Online/reconnect: skip countdown, just animate board
      this.board.animateBoardEntry(() => startGame());
    }

    // ─── Event Bindings ───────────────────────────────────────────────────────

    this.events.on(LudoEvents.DICE_ROLL_STARTED, () => {
      this.audio.play("roll");
    });

    this.events.on(LudoEvents.TOKEN_CAPTURED, () => {
      this.audio.play("snake");
      if (this.gameManager) {
        const current = this.gameManager.getState();
        current.players.forEach((p, idx) => {
          this.hud.updateProgress(idx, p.tokensDone);
        });
      }
    });

    this.events.on(LudoEvents.TOKEN_FINISHED, () => {
      this.audio.play("win");
      if (this.gameManager) {
        const current = this.gameManager.getState();
        current.players.forEach((p, idx) => {
          this.hud.updateProgress(idx, p.tokensDone);
        });
      }
    });

    this.events.on(LudoEvents.TOKEN_SAFE, () => {
      this.audio.play("ladder");
    });

    this.events.on(LudoEvents.GAME_OVER, (payload: { winner: string; playerName: string }) => {
      this.audio.play("win");
      const history = this.gameManager?.getHistory() ?? [];
      this.winnerPopup.show(payload.playerName, history);
    });

    this.events.on(LudoEvents.PLAYER_WIN, () => {
      this.audio.play("win");
    });

    const onSceneReady = this.registry.get("onSceneReady");
    if (typeof onSceneReady === "function") onSceneReady();
  }

  public syncRoomProps(props: { players: number; seat: number | null; names: string[] }): void {
    if (this.activeOnline && props.players !== this.activePlayerCount && props.players >= 2) {
      this.scene.restart();
      return;
    }
    if (this.hud) {
      if (this.activeOnline) this.hud.setMySeat(props.seat);
      if (props.names.length > 0) this.hud.setNames(props.names);
    }
    if (this.multiplayerDriver) {
      this.multiplayerDriver.setMySeat(props.seat);
      if (props.names.length > 0) this.multiplayerDriver.setNames(props.names);
    }
  }
}

export { LudoScene };
