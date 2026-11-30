import Phaser from "phaser";
import { useMultiplayerStore } from "../../../../store/multiplayerStore";
import { GameEvents } from "../events/GameEvents";
import type BoardManager from "./BoardManager";
import type PlayerManager from "./PlayerManager";
import type DiceManager from "./DiceManager";
import type { HUDManager } from "./HUDManager";
import type { SnakeManager } from "./SnakeManager";
import type { LadderManager } from "./LadderManager";
import type { MoveHistoryEntry } from "./GameManager";
import type FeedbackText from "../ui/FeedbackText";
import type WinnerPopup from "../ui/WinnerPopup";
import type { WinnerInfo } from "../../../../store/multiplayerStore";
import { ANIM, animDuration, prefersReducedMotion } from "../constants";

interface RemotePlayerState {
  seat: number;
  position: number;
  finished: boolean;
}

interface RemoteTurnTimerConfig {
  turnDurationMs?: number;
  warningThresholdMs?: number;
}

interface RemoteState {
  phase?: string;
  currentSeat?: number;
  dice?: number | null;
  players?: RemotePlayerState[];
  logs?: string[];
  winnerSeats?: number[];
  finished?: boolean;
  paused?: boolean;
  turnNumber?: number;
  turnRemainingMs?: number;
  turnStartedAtMs?: number | null;
  turnTimerConfig?: RemoteTurnTimerConfig | null;
}

interface RemoteEvent {
  type: string;
  seat?: number;
  from?: number;
  to?: number;
  bumpedSeat?: number;
  dice?: number;
}

interface QueuedSnapshot {
  state: unknown;
  events: { type: string }[] | undefined;
  winner: WinnerInfo | null;
}

/**
 * Renders a server-authoritative Snake & Ladder match.
 * All game state comes from the multiplayer store; this class only
 * animates the result and forwards dice clicks as `{ type: "roll" }` actions.
 */
export default class MultiplayerDriver {
  private scene: Phaser.Scene;
  private board: BoardManager;
  private players: PlayerManager;
  private dice: DiceManager;
  private hud: HUDManager;
  private snakeManager: SnakeManager;
  private ladderManager: LadderManager;
  private feedback: FeedbackText;
  private winnerPopup: WinnerPopup;
  private mySeat: number | null;

  private lastState: RemoteState | null = null;
  private pendingWin = false;
  private winShown = false;
  private destroyed = false;
  private isAnimating = false;
  private queuedSnapshot: QueuedSnapshot | null = null;
  private moveHistory: MoveHistoryEntry[] = [];
  private unsubscribe: (() => void) | null = null;

  constructor(
    scene: Phaser.Scene,
    board: BoardManager,
    players: PlayerManager,
    dice: DiceManager,
    hud: HUDManager,
    snakeManager: SnakeManager,
    ladderManager: LadderManager,
    feedback: FeedbackText,
    winnerPopup: WinnerPopup,
    mySeat: number | null,
  ) {
    this.scene = scene;
    this.board = board;
    this.players = players;
    this.dice = dice;
    this.hud = hud;
    this.snakeManager = snakeManager;
    this.ladderManager = ladderManager;
    this.feedback = feedback;
    this.winnerPopup = winnerPopup;
    this.mySeat = mySeat;
  }

  /** Update local seat dynamically when room state finishes hydrating after mount. */
  setMySeat(seat: number | null): void {
    if (this.mySeat === seat || this.destroyed) return;
    this.mySeat = seat;
    if (this.lastState && !this.isAnimating) {
      this.updateDice(this.lastState);
    }
  }

  start(): void {
    this.dice.setOnRoll(() => this.onRoll());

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
  }

  private seatName(seat: number): string {
    return this.players.getPlayer(seat + 1)?.name ?? `Player ${seat + 1}`;
  }

  private notifyGameOver(isOver: boolean): void {
    const cb = this.scene.registry?.get("onGameOver");
    if (typeof cb === "function") cb(isOver);
  }

  private onRoll(): void {
    this.dice.disable();
    void useMultiplayerStore.getState().sendGameAction({ type: "roll" }).then((res) => {
      if (this.destroyed) return;
      if (!res.ok) {
        if (res.error) this.hud.addLog(res.error);
        // Re-sync dice state so transient rejections never permanently lock the turn.
        if (this.lastState && !this.isAnimating) {
          this.updateDice(this.lastState);
        }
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

    const freshStart =
      (s.players ?? []).length > 0 &&
      (s.players ?? []).every((p) => p.position === 1) &&
      s.dice == null &&
      !s.finished;
    if (freshStart) {
      this.winShown = false;
      this.pendingWin = false;
      this.moveHistory = [];
      this.notifyGameOver(false);
      this.winnerPopup.hide();
      // Kill any stale tweens from a previous game
      this.scene.tweens.killAll();
      for (const p of s.players ?? []) {
        this.players.placeAt(p.seat + 1, 1);
        this.hud.updatePlayerTile(p.seat + 1, 1);
      }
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

    if (s.dice != null) {
      if (evs.some((e) => e.type === "roll")) this.dice.rollTo(s.dice);
      else this.dice.setValue(s.dice);
    }

    const moveEvent = evs.find((e) => e.type === "move");
    const threeSixesEvent = evs.find((e) => e.type === "three-sixes");
    const moveBlockedEvent = evs.find((e) => e.type === "move-blocked");

    if (threeSixesEvent && threeSixesEvent.seat != null) {
      const actor = threeSixesEvent.seat;
      const actorReady = this.players.getPlayer(actor + 1) !== undefined;
      this.recordHistory(actor, s.dice ?? 6, threeSixesEvent.from ?? 1, threeSixesEvent.to ?? 1, "no-move");
      if (actorReady) {
        this.isAnimating = true;
        const fromPos = this.board.getTilePosition(threeSixesEvent.from ?? 1);
        this.feedback.threeSixes(fromPos.x, fromPos.y);
        const destTile = threeSixesEvent.to ?? 1;
        this.scene.time.delayedCall(animDuration(350), () => {
          if (this.destroyed) return;
          this.players.snapToTile(actor + 1, destTile, () => {
            if (this.destroyed) return;
            this.finalize(this.lastState as RemoteState);
          });
        });
        return;
      }
    }

    if (moveBlockedEvent && moveBlockedEvent.seat != null) {
      const actor = moveBlockedEvent.seat;
      const fromTile = moveBlockedEvent.from ?? 1;
      this.recordHistory(actor, moveBlockedEvent.dice ?? s.dice ?? 0, fromTile, fromTile, "no-move");
      const pos = this.board.getTilePosition(fromTile);
      this.feedback.overshoot(pos.x, pos.y);
      this.isAnimating = true;
      this.scene.time.delayedCall(animDuration(450), () => {
        if (this.destroyed) return;
        this.finalize(this.lastState as RemoteState);
      });
      return;
    }

    const actor = moveEvent?.seat ?? -1;
    const actorReady = this.players.getPlayer(actor + 1) !== undefined;

    if (moveEvent && actorReady) {
      this.isAnimating = true;
      const from = moveEvent.from ?? prev?.players?.find((p) => p.seat === actor)?.position ?? 1;
      const to = moveEvent.to ?? from;
      const steps = Math.max(0, to - from);

      const ladderEv = evs.find((e) => e.type === "ladder");
      const snakeEv = evs.find((e) => e.type === "snake");
      this.recordHistory(
        actor,
        moveEvent.dice ?? s.dice ?? steps,
        from,
        ladderEv?.to ?? snakeEv?.to ?? to,
        ladderEv ? "ladder" : snakeEv ? "snake" : "normal",
      );

      this.players.placeAt(actor + 1, from);
      if (steps > 0) {
        this.players.movePlayer(actor + 1, steps, () => {
          if (this.destroyed) return;
          this.resolveMove(actor, evs);
        });
      } else {
        this.resolveMove(actor, evs);
      }
      return;
    }

    // No animated move (initial sync, reconnect, rematch, resign, timeout): place tokens directly.
    this.finalize(s);
  }

  private recordHistory(
    seat: number,
    rolled: number,
    from: number,
    to: number,
    event: MoveHistoryEntry["event"],
  ): void {
    this.moveHistory.push({
      playerName: this.seatName(seat),
      rolled,
      from,
      to,
      event,
    });
  }

  private resolveMove(seat: number, evs: RemoteEvent[]): void {
    if (this.destroyed) return;
    const playerId = seat + 1;
    const reduced = prefersReducedMotion();
    const ladder = evs.find((e) => e.type === "ladder");
    const snake = evs.find((e) => e.type === "snake");

    if (ladder && ladder.to != null) {
      this.hud.addLog(`🪜 ${this.seatName(seat)} climbs a ladder to ${ladder.to}`);
      this.scene.events.emit(GameEvents.LADDER_CLIMB, playerId, ladder.from ?? 0, ladder.to);

      const botPos = this.board.getTilePosition(ladder.from ?? 0);
      this.feedback.ladderClimb(botPos.x, botPos.y);
      this.ladderManager.highlightLadder(ladder.from ?? 0, this.scene);

      if (!reduced) {
        const path = this.ladderManager.getLadderPath(ladder.from ?? 0, this.board);
        this.scene.time.delayedCall(animDuration(ANIM.ladderPause), () => {
          if (this.destroyed) return;
          if (path.length > 0) {
            this.players.animateAlongPath(playerId, path, () => {
              if (this.destroyed) return;
              this.ladderManager.unhighlightAll(this.scene);
              this.afterMovement(evs);
            });
          } else {
            this.players.snapToTile(playerId, ladder.to!, () => {
              if (this.destroyed) return;
              this.ladderManager.unhighlightAll(this.scene);
              this.afterMovement(evs);
            });
          }
        });
        return;
      }

      this.players.snapToTile(playerId, ladder.to, () => {
        if (this.destroyed) return;
        this.ladderManager.unhighlightAll(this.scene);
        this.afterMovement(evs);
      });
      return;
    }

    if (snake && snake.to != null) {
      this.hud.addLog(`🐍 ${this.seatName(seat)} slides down a snake to ${snake.to}`);
      this.scene.events.emit(GameEvents.SNAKE_HIT, playerId, snake.from ?? 0, snake.to);

      const headPos = this.board.getTilePosition(snake.from ?? 0);
      this.feedback.snakeHit(headPos.x, headPos.y);
      this.snakeManager.triggerSnakeReaction(snake.from ?? 0, this.scene);

      if (!reduced) {
        const path = this.snakeManager.getSnakePath(snake.from ?? 0, this.board);
        this.scene.time.delayedCall(animDuration(ANIM.snakePause), () => {
          if (this.destroyed) return;
          if (path.length > 0) {
            this.players.animateAlongPath(playerId, path, () => {
              if (this.destroyed) return;
              this.snakeManager.animateHighlightOut(this.scene);
              this.afterMovement(evs);
            });
          } else {
            this.players.snapToTile(playerId, snake.to!, () => {
              if (this.destroyed) return;
              this.snakeManager.animateHighlightOut(this.scene);
              this.afterMovement(evs);
            });
          }
        });
        return;
      }

      this.players.snapToTile(playerId, snake.to, () => {
        if (this.destroyed) return;
        this.snakeManager.animateHighlightOut(this.scene);
        this.afterMovement(evs);
      });
      return;
    }

    this.afterMovement(evs);
  }

  private afterMovement(evs: RemoteEvent[]): void {
    if (this.destroyed) return;
    const bumps = evs.filter((e) => e.type === "bump" && e.bumpedSeat != null);
    const complete = () => {
      if (this.destroyed) return;
      this.finalize(this.lastState as RemoteState);
    };

    if (bumps.length > 0) {
      let remaining = bumps.length;
      for (const bump of bumps) {
        const bumpedSeat = bump.bumpedSeat!;
        this.hud.addLog(`⚔️ ${this.seatName(bump.seat ?? 0)} bumped ${this.seatName(bumpedSeat)} back to start!`);
        this.players.snapToTile(bumpedSeat + 1, 1, () => {
          remaining--;
          if (remaining <= 0) complete();
        });
      }
      return;
    }

    complete();
  }

  private finalize(s: RemoteState): void {
    this.isAnimating = false;
    if (!s || this.destroyed) return;

    // Correct any drift against the authoritative positions and keep HUD tiles exact.
    for (const p of s.players ?? []) {
      const player = this.players.getPlayer(p.seat + 1);
      if (player && player.tile !== p.position) {
        this.players.snapToTile(p.seat + 1, p.position);
      }
      this.hud.updatePlayerTile(p.seat + 1, p.position);
    }

    this.hud.updateTurn((s.currentSeat ?? 0) + 1);
    this.players.setActivePlayer((s.currentSeat ?? 0) + 1);
    if (s.logs) this.hud.setLogs(s.logs);

    this.syncTurnTimer(s);
    this.updateDice(s);
    this.scheduleWin(s);

    // Drain any snapshot that arrived while animations were playing.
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

    if (this.mySeat == null) {
      this.dice.disable();
      this.dice.setPrompt("Spectating...");
      return;
    }

    if (finished) {
      this.dice.disable();
      return;
    }

    if (s.paused) {
      this.dice.disable();
      this.dice.setPrompt("Match Paused");
      return;
    }

    if (s.currentSeat === this.mySeat) {
      this.dice.enable();
      this.dice.setPrompt("ROLL DICE");
    } else {
      this.dice.disable();
      this.dice.setPrompt(`${this.seatName(s.currentSeat ?? 0)}'s turn...`);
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
    const isDraw =
      seats.length === 0 ||
      (seats.length > 1 && seats.length >= playerCount);
    const isSpectator = this.mySeat == null;
    const winnerSeat = seats[0] ?? 0;
    const won = !isDraw && !isSpectator && seats.includes(this.mySeat!);
    const name = this.seatName(winnerSeat);

    this.scene.events.emit(GameEvents.PLAYER_WIN, { winnerSeat, won, isDraw, isSpectator });

    this.scene.time.delayedCall(animDuration(700), () => {
      if (this.destroyed) return;
      this.winnerPopup.show(name, this.moveHistory, {
        mode: "multiplayer",
        won,
        isDraw,
        isSpectator,
      });
      this.winnerPopup.setActions(
        isSpectator ? null : () => this.rematch(),
        () => this.close(),
        { hidePlayAgain: isSpectator },
      );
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
}

export { MultiplayerDriver };
