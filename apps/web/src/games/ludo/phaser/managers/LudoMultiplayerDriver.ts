import Phaser from "phaser";
import { useMultiplayerStore, type WinnerInfo } from "../../../../store/multiplayerStore";
import { LudoEvents } from "../events/LudoEvents";
import type TokenManager from "./TokenManager";
import type DiceManager from "./DiceManager";
import type HUDManager from "./HUDManager";
import type WinnerPopup from "../ui/WinnerPopup";
import type FeedbackText from "../ui/FeedbackText";
import type MovePathOverlay from "../ui/MovePathOverlay";
import type { LudoHistoryEntry } from "./GameManager";
import { LudoRuleEngine } from "../engine/LudoRuleEngine";
import { DEFAULT_SETTINGS, type PlayerColor } from "../types/ludo.types";
import {
  mainPathPixel,
  homeColPixel,
  HOME_COL_BASE,
  HOME_FINISHED_POSITION,
  START_POSITION,
} from "../data/boardLayout";

interface RemoteToken {
  id: string;
  color: PlayerColor;
  index: number;
  position: number;
  state: "yard" | "active" | "finished";
}

interface RemotePlayer {
  seat: number;
  color: PlayerColor;
  name: string;
  tokensDone: number;
  tokens: RemoteToken[];
}

interface RemoteTurnTimerConfig {
  turnDurationMs?: number;
  warningThresholdMs?: number;
}

interface RemoteState {
  players?: RemotePlayer[];
  currentSeat?: number;
  dice?: number | null;
  phase?: string;
  winnerSeats?: number[];
  finished?: boolean;
  paused?: boolean;
  turnCount?: number;
  legalMoves?: string[];
  logs?: string[];
  turnRemainingMs?: number;
  turnStartedAtMs?: number | null;
  turnTimerConfig?: RemoteTurnTimerConfig | null;
}

interface RemoteEvent {
  type: string;
  seat?: number;
  tokenId?: string;
  color?: PlayerColor;
  from?: number;
  to?: number;
  dice?: number;
  capturedTokenId?: string;
  isEnter?: boolean;
  isFinish?: boolean;
  isCapture?: boolean;
  isSafe?: boolean;
}

interface QueuedSnapshot {
  state: unknown;
  events: { type: string }[] | undefined;
  winner: WinnerInfo | null;
}

/**
 * Renders a server-authoritative Ludo match. All game state comes from the
 * multiplayer store. Animates dice rolls and token moves, forwards local input.
 * Input is enabled only when it is the local player's turn.
 */
export default class LudoMultiplayerDriver {
  private scene: Phaser.Scene;
  private tokenManager: TokenManager;
  private dice: DiceManager;
  private hud: HUDManager;
  private winnerPopup: WinnerPopup;
  private feedback: FeedbackText | null;
  private pathOverlay: MovePathOverlay | null;
  private mySeat: number | null;
  private names: string[];
  private ruleEngine: LudoRuleEngine;

  private lastState: RemoteState | null = null;
  private pendingWin = false;
  private winShown = false;
  private busy = false;
  private isAnimating = false;
  private queuedSnapshot: QueuedSnapshot | null = null;
  private history: LudoHistoryEntry[] = [];
  private destroyed = false;
  private unsubscribe: (() => void) | null = null;

  constructor(
    scene: Phaser.Scene,
    tokenManager: TokenManager,
    dice: DiceManager,
    hud: HUDManager,
    winnerPopup: WinnerPopup,
    mySeat: number | null,
    names: string[],
    feedback: FeedbackText | null = null,
    pathOverlay: MovePathOverlay | null = null,
    playerCount: 2 | 4 = 2,
  ) {
    this.scene = scene;
    this.tokenManager = tokenManager;
    this.dice = dice;
    this.hud = hud;
    this.winnerPopup = winnerPopup;
    this.feedback = feedback;
    this.pathOverlay = pathOverlay;
    this.mySeat = mySeat;
    this.names = [...names];
    const count: 2 | 4 = playerCount === 4 || names.length > 2 ? 4 : 2;
    this.ruleEngine = new LudoRuleEngine({ ...DEFAULT_SETTINGS, mode: "multiplayer", playerCount: count });
  }

  /** Update local seat dynamically when room state finishes hydrating after mount. */
  setMySeat(seat: number | null): void {
    if (this.mySeat === seat || this.destroyed) return;
    this.mySeat = seat;
    this.hud.setMySeat(seat);
    if (this.lastState && !this.isAnimating) {
      this.updateDice(this.lastState);
    }
  }

  /** Update display names dynamically without tearing down the scene. */
  setNames(names: string[]): void {
    if (names.length === 0) return;
    this.names = [...names];
  }

  start(): void {
    if (this.pathOverlay) {
      this.tokenManager.setPathOverlay(this.pathOverlay, (tokenId: string) => {
        if (!this.lastState?.dice) return [];
        const mySeat = this.effectiveMySeat;
        if (mySeat == null) return [];
        const player = this.lastState.players?.find((p) => p.seat === mySeat);
        const token = player?.tokens.find((t) => t.id === tokenId);
        if (!token) return [];
        return this.ruleEngine.buildMovePath(token, this.lastState.dice);
      });
    }

    this.dice.setOnRoll(() => this.onRoll());
    this.scene.events.on(LudoEvents.TOKEN_SELECTED, this.onTokenSelected, this);

    this.unsubscribe = useMultiplayerStore.subscribe((state, prev) => {
      if (this.destroyed) return;
      if (
        state.gameState !== prev.gameState ||
        state.winner !== prev.winner ||
        state.matchId !== prev.matchId ||
        state.renderKey !== prev.renderKey
      ) {
        this.applySnapshot(state.gameState, state.lastEvents, state.winner);
      }
    });

    this.scene.events.once(Phaser.Scenes.Events.SHUTDOWN, () => this.stop());

    // Apply a snapshot that arrived before this driver mounted (reconnect).
    const current = useMultiplayerStore.getState();
    this.applySnapshot(current.gameState, current.lastEvents, current.winner);
  }

  stop(): void {
    this.destroyed = true;
    this.isAnimating = false;
    this.queuedSnapshot = null;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.dice.setOnRoll(null);
    this.scene.events.off(LudoEvents.TOKEN_SELECTED, this.onTokenSelected, this);
    // Kill all running tweens for reconnect safety
    this.tokenManager.killAllTweens();
  }

  private get effectiveMySeat(): number | null {
    const storeState = useMultiplayerStore.getState();
    if (storeState.isSpectator) return null;
    if (storeState.mySeat !== null && storeState.mySeat !== undefined) return storeState.mySeat;
    return this.mySeat;
  }

  private seatName(seat: number): string {
    return this.names[seat] ?? `Player ${seat + 1}`;
  }

  private notifyGameOver(isOver: boolean): void {
    const cb = this.scene.registry?.get("onGameOver");
    if (typeof cb === "function") cb(isOver);
  }

  private onRoll(): void {
    this.dice.disable();
    this.dice.setPrompt("Rolling...");
    void useMultiplayerStore.getState().sendGameAction({ type: "roll" }).then((res) => {
      if (this.destroyed) return;
      if (!res.ok) {
        if (res.error) this.hud.addLog(res.error);
        if (this.lastState && !this.isAnimating) this.updateDice(this.lastState);
      }
    });
  }

  private onTokenSelected(tokenId: string): void {
    if (this.busy || this.destroyed) return;
    const s = this.lastState;
    const mySeat = this.effectiveMySeat;
    if (!s || mySeat == null || s.phase !== "selecting" || s.currentSeat !== mySeat) return;
    if (!s.legalMoves?.includes(tokenId)) return;

    this.busy = true;
    this.hud.hideSelectionBanner();
    this.tokenManager.clearAllGlows();
    void useMultiplayerStore.getState().sendGameAction({ type: "move", tokenId }).then((res) => {
      if (this.destroyed) return;
      if (!res.ok) {
        if (res.error) this.hud.addLog(res.error);
        this.busy = false;
        // Restore token highlights and selection banner so the player can retry.
        if (this.lastState && !this.isAnimating) this.updateDice(this.lastState);
      }
    });
  }

  private applySnapshot(
    state: unknown,
    events: { type: string }[] | undefined,
    winner: WinnerInfo | null,
  ): void {
    if (!state || this.destroyed) return;

    // Serialize incoming snapshots so overlapping turns never launch competing tweens.
    if (this.isAnimating) {
      this.queuedSnapshot = { state, events, winner };
      return;
    }

    const s = state as RemoteState;
    const evs = (events ?? []) as RemoteEvent[];
    const prev = this.lastState;
    this.lastState = s;
    this.busy = false;

    const freshStart =
      !s.finished && s.dice == null && (s.turnCount ?? 0) === 0 && evs.length === 0;
    if (freshStart) {
      this.winShown = false;
      this.pendingWin = false;
      this.history = [];
      this.notifyGameOver(false);
      this.winnerPopup.hide();
    }

    const hasWin =
      evs.some((e) =>
        e.type === "win" ||
        e.type === "resign" ||
        e.type === "turn-timeout" ||
        e.type === "match-timeout" ||
        e.type === "draw-accept",
      ) ||
      Boolean(s.finished) ||
      winner != null;
    this.pendingWin = hasWin;

    const rollEvent = evs.find((e) => e.type === "roll");
    const hasRoll = Boolean(rollEvent);
    if (hasRoll && s.dice != null) {
      const rollerSeat = rollEvent?.seat ?? s.currentSeat ?? 0;
      this.history.push({
        playerName: this.seatName(rollerSeat),
        rolled: s.dice,
        message: `${this.seatName(rollerSeat)} rolled ${s.dice}`,
      });
    }

    const processMoveAndFinalize = () => {
      if (this.destroyed) return;

      const isPortrait = this.scene.scale.height > this.scene.scale.width;
      const fx = isPortrait ? 182 : 1080;
      const fy = isPortrait ? 900 : 195;

      if (evs.some((e) => e.type === "three-sixes")) {
        this.feedback?.threeSixes(fx, fy + 40);
      } else if (evs.some((e) => e.type === "no-move")) {
        this.feedback?.noMove(fx, fy + 40);
      }

      const moveEvent = evs.find((e) => e.type === "move");
      if (moveEvent?.tokenId && s.dice != null) {
        const actorSeat = moveEvent.seat ?? -1;
        const prevPlayer = prev?.players?.find((p) => p.seat === actorSeat);
        const prevToken = prevPlayer?.tokens?.find((t) => t.id === moveEvent.tokenId) ?? {
          id: moveEvent.tokenId,
          color: moveEvent.color ?? "green",
          index: parseInt(moveEvent.tokenId.split("-")[1] ?? "0", 10),
          position: moveEvent.from ?? -1,
          state: (moveEvent.from ?? -1) === -1 ? "yard" : "active",
        };
        this.animateMove(prevToken, moveEvent, prev, s, evs);
        return;
      }
      this.finalize(s);
    };

    if (s.dice != null && hasRoll) {
      this.isAnimating = true;
      this.dice.rollTo(s.dice, processMoveAndFinalize);
    } else {
      if (s.dice != null) this.dice.setValue(s.dice);
      processMoveAndFinalize();
    }
  }

  private animateMove(
    prevToken: RemoteToken,
    moveEvent: RemoteEvent,
    prev: RemoteState | null,
    s: RemoteState,
    evs: RemoteEvent[],
  ): void {
    this.isAnimating = true;
    const dice = moveEvent.dice ?? s.dice ?? 0;
    const path = this.ruleEngine.buildMovePath(prevToken, dice);
    const color = moveEvent.color ?? prevToken.color;

    if (this.feedback && dice > 0) {
      const pos = prevToken.position === -1
        ? this.getTokenPixel(color, { position: START_POSITION[color] })
        : this.getTokenPixel(color, prevToken);
      this.feedback.diceResult(dice, pos.x, pos.y - 30);
    }

    this.tokenManager.moveAlongPath(prevToken.id, path, color, () => {
      if (this.destroyed) return;

      // Server emits "token-finished" (also tolerate "finish" for compatibility)
      const finish = evs.find((e) => e.type === "token-finished" || e.type === "finish");
      if (finish) {
        this.hud.addLog(`${color.toUpperCase()} token reached Home!`);
        this.scene.events.emit(LudoEvents.TOKEN_FINISHED);
        if (this.feedback) {
          const homePos = HOME_COL_BASE[color] + HOME_FINISHED_POSITION;
          const pos = this.getTokenPixel(color, { position: homePos });
          this.feedback.home(pos.x, pos.y);
        }
        this.tokenManager.animateHomeEntry(prevToken.id);
      }

      const capture = evs.find((e) => e.type === "capture");
      if (capture?.capturedTokenId) {
        const victimAfter = s.players
          ?.flatMap((p) => p.tokens)
          .find((t) => t.id === capture.capturedTokenId);
        const victimBefore = prev?.players
          ?.flatMap((p) => p.tokens)
          .find((t) => t.id === capture.capturedTokenId);
        const victimColor = victimAfter?.color ?? victimBefore?.color ?? color;
        const captureMsg = `Captured ${victimColor.toUpperCase()} token!`;

        this.history.push({
          playerName: this.seatName(moveEvent.seat ?? 0),
          rolled: dice,
          message: captureMsg,
        });
        this.hud.addLog(captureMsg);
        this.scene.events.emit(LudoEvents.TOKEN_CAPTURED);

        if (this.feedback) {
          const captureTilePos = moveEvent.to ?? victimBefore?.position ?? -1;
          const pos = this.getTokenPixel(color, { position: captureTilePos });
          this.feedback.capture(pos.x, pos.y);
        }

        if (victimAfter) {
          this.tokenManager.sendToYard(
            victimAfter.id,
            victimAfter.color,
            victimAfter.index,
            () => this.finalize(this.lastState ?? s),
          );
          return;
        }
      }

      this.finalize(this.lastState ?? s);
    });
  }

  private finalize(s: RemoteState): void {
    this.isAnimating = false;
    if (this.destroyed) return;

    if (s.players) {
      s.players.forEach((p) => {
        this.tokenManager.updateTokens(p.tokens);
        this.hud.updateProgress(p.seat, p.tokensDone);
        const activeCount = p.tokens.filter((t) => t.state !== "finished").length;
        this.hud.updateTokenCount(p.seat, activeCount);
      });
    }

    this.hud.updateTurn(s.currentSeat ?? 0);
    if (s.logs) this.hud.setLogs(s.logs);

    this.syncTurnTimer(s);
    this.updateDice(s);
    this.scheduleWin(s);

    // Drain any queued snapshot that arrived while animations were playing.
    if (this.queuedSnapshot) {
      const next = this.queuedSnapshot;
      this.queuedSnapshot = null;
      this.applySnapshot(next.state, next.events, next.winner);
    }
  }

  private syncTurnTimer(s: RemoteState): void {
    const finished = Boolean(s.finished) || (s.winnerSeats?.length ?? 0) > 0;
    if (finished) {
      this.hud.setTurnTimer(null);
      return;
    }
    if (s.paused) {
      this.hud.setTurnTimer(null, 5000, true);
      return;
    }
    const warningMs = s.turnTimerConfig?.warningThresholdMs ?? 5000;
    if (typeof s.turnRemainingMs === "number") {
      this.hud.setTurnTimer(s.turnRemainingMs, warningMs, false);
    } else if (s.turnTimerConfig?.turnDurationMs && s.turnStartedAtMs != null) {
      const rem = Math.max(0, s.turnStartedAtMs + s.turnTimerConfig.turnDurationMs - Date.now());
      this.hud.setTurnTimer(rem, warningMs, false);
    } else {
      this.hud.setTurnTimer(null);
    }
  }

  private updateDice(s: RemoteState): void {
    const finished = Boolean(s.finished) || (s.winnerSeats?.length ?? 0) > 0;
    const mySeat = this.effectiveMySeat;

    if (mySeat == null) {
      this.hud.hideSelectionBanner();
      this.dice.setWaiting("Spectating...");
      this.tokenManager.clearAllGlows();
      return;
    }

    if (finished) {
      this.hud.hideSelectionBanner();
      this.dice.disable();
      this.tokenManager.clearAllGlows();
      return;
    }

    if (s.paused) {
      this.hud.hideSelectionBanner();
      this.dice.setWaiting("Match Paused");
      this.tokenManager.clearAllGlows();
      return;
    }

    if (s.currentSeat !== mySeat) {
      this.hud.hideSelectionBanner();
      this.dice.setWaiting(`${this.seatName(s.currentSeat ?? 0)}'s turn...`);
      this.tokenManager.clearAllGlows();
      return;
    }

    if (s.phase === "selecting") {
      this.dice.setSelectMode();
      this.tokenManager.highlightClickable(s.legalMoves ?? []);
      this.hud.showSelectionBanner("TAP A HIGHLIGHTED TOKEN TO MOVE!");
    } else {
      this.hud.hideSelectionBanner();
      this.dice.enable("ROLL DICE");
      this.tokenManager.clearAllGlows();
    }
  }

  private scheduleWin(s: RemoteState): void {
    if (!this.pendingWin || this.winShown) return;
    const storeWinner = useMultiplayerStore.getState().winner;
    const seats = (s.winnerSeats && s.winnerSeats.length > 0)
      ? s.winnerSeats
      : (storeWinner?.winnerSeats && storeWinner.winnerSeats.length > 0)
      ? storeWinner.winnerSeats
      : [];

    if (seats.length === 0 && !s.finished && !storeWinner) return;

    this.winShown = true;
    this.notifyGameOver(true);

    const playerCount = s.players?.length ?? 2;
    const isDraw = seats.length === 0 || (seats.length > 1 && seats.length >= playerCount);
    const mySeat = this.effectiveMySeat;
    const isSpectator = mySeat == null;
    const winnerSeat = seats[0] ?? 0;
    const won = !isDraw && !isSpectator && seats.includes(mySeat);
    const name = this.seatName(winnerSeat);

    this.scene.events.emit(LudoEvents.PLAYER_WIN, { winnerSeat, won, isDraw, isSpectator });

    this.scene.time.delayedCall(700, () => {
      if (this.destroyed) return;
      this.winnerPopup.setActions(
        isSpectator ? null : () => this.rematch(),
        () => this.close(),
        { hidePlayAgain: isSpectator },
      );
      this.winnerPopup.show(name, this.history, {
        multiplayer: true,
        won,
        isDraw,
        isSpectator,
      });
    });
  }

  private rematch(): void {
    this.lastState = null;
    this.winShown = false;
    this.pendingWin = false;
    const store = useMultiplayerStore.getState();
    if (typeof store.requestRematch === "function") {
      void store.requestRematch();
    } else if (typeof store.rematch === "function") {
      void store.rematch();
    }
  }

  private close(): void {
    const requestExit = this.scene.registry.get("onExit");
    if (typeof requestExit === "function") requestExit();
  }

  /** Get pixel position for feedback text placement. */
  private getTokenPixel(color: PlayerColor, token: { position: number }): { x: number; y: number } {
    if (token.position === -1) return { x: 400, y: 400 };
    const homeBase = HOME_COL_BASE[color];
    if (token.position >= homeBase) {
      return homeColPixel(color, token.position - homeBase);
    }
    return mainPathPixel(token.position);
  }
}

export { LudoMultiplayerDriver };
