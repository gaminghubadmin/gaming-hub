import Phaser from "phaser";
import { Chess } from "chess.js";
import { useMultiplayerStore } from "../../../../store/multiplayerStore";
import { useAuthStore } from "../../../../store/authStore";
import type { WinnerInfo } from "../../../../store/multiplayerStore";
import { ChessEvents } from "../events/ChessEvents";
import { fenToPieces, computeCaptures } from "../utils/chessUtils";
import { orientationForChessColor, resolveChessParticipants, type ChessParticipant } from "../../utils/chessState";
import type BoardManager from "./BoardManager";
import type PieceManager from "./PieceManager";
import type HUDManager from "./HUDManager";
import type AudioManager from "../../../snake-ladder/phaser/managers/AudioManager";

export interface ChessRemoteState {
  fen?: string;
  turn?: "w" | "b";
  inCheck?: boolean;
  checkmate?: boolean;
  stalemate?: boolean;
  draw?: boolean;
  insufficientMaterial?: boolean;
  gameOver?: boolean;
  winnerSeats?: number[];
  currentSeat?: number;
  finished?: boolean;
  lastMove?: { from: string; to: string; promotion?: string; san?: string } | null;
  moveCount?: number;
  history?: string[];
  timeControl?: {
    baseSeconds: number;
    incrementSeconds: number;
    delaySeconds: number;
  } | null;
  clocks?: {
    [seat: string]: { remainingMs: number; startedAtMs: number | null };
  } | null;
  lastMoveAtMs?: number | null;
  paused?: boolean;
  drawOfferedBy?: number | null;
  result?: "1-0" | "0-1" | "1/2-1/2" | "*";
  endReason?:
    | "checkmate"
    | "stalemate"
    | "insufficient"
    | "repetition"
    | "fifty-move"
    | "agreement"
    | "resign"
    | "flag"
    | null
    | string;
  players?: ChessParticipant[];
  whitePlayerId?: string;
  blackPlayerId?: string;
}

interface ChessRemoteEvent {
  type: string;
  isCapture?: boolean;
  isCheck?: boolean;
}

/**
 * Renders a server-authoritative Chess match. All game state comes from the
 * multiplayer store (fed by `game:state` / `game:over` socket events); the
 * local chess.js instance is used only to compute legal moves for highlighting
 * and to catch obviously illegal drags before they reach the server.
 * Input is enabled only when it is the local player's turn.
 */
export default class ChessMultiplayerDriver {
  private scene: Phaser.Scene;
  private board: BoardManager;
  private pieceManager: PieceManager;
  private hud: HUDManager;
  private audio: AudioManager;
  private mySeat: number | null;
  private myColor: "w" | "b" | null = null;
  private names: string[];

  private mirror = new Chess();
  private lastState: ChessRemoteState | null = null;
  private activeSquare: string | null = null;
  private waitingForServer = false;
  private winnerShown = false;
  private destroyed = false;
  private unsubscribe: (() => void) | null = null;
  private isInReplay = false;

  constructor(
    scene: Phaser.Scene,
    board: BoardManager,
    pieceManager: PieceManager,
    hud: HUDManager,
    audio: AudioManager,
    mySeat: number | null,
    names: string[],
  ) {
    this.scene = scene;
    this.board = board;
    this.pieceManager = pieceManager;
    this.hud = hud;
    this.audio = audio;
    this.mySeat = mySeat;
    this.names = [...names];
  }

  /** Update local seat dynamically when room state hydrates after scene mount. */
  setMySeat(seat: number | null): void {
    if (this.mySeat === seat || this.destroyed) return;
    this.mySeat = seat;
    if (this.lastState) {
      this.syncParticipantAssignment(this.lastState);
      this.render(this.lastState);
    }
  }

  /** Update player display names dynamically without destroying the scene. */
  setNames(names: string[]): void {
    if (!names || names.length === 0) return;
    this.names = [...names];
    if (this.lastState && !this.destroyed) {
      this.updateStatus(this.lastState);
    }
  }

  start(): void {
    this.scene.events.on(ChessEvents.PIECE_SELECTED, this.onPieceSelected, this);
    this.scene.events.on(ChessEvents.MOVE_MADE, this.onMoveMade, this);
    this.scene.events.on(ChessEvents.SQUARE_CLICKED, this.onSquareClicked, this);
    this.scene.events.on(ChessEvents.REPLAY_FEN, this.handleReplayFen, this);
    this.scene.events.on(ChessEvents.REPLAY_EXIT, this.handleReplayExit, this);
    this.scene.events.on(ChessEvents.PROMOTION_CHOSEN, this.onPromotionChosen, this);
    this.scene.events.on(ChessEvents.PROMOTION_CANCELLED, this.onPromotionCancelled, this);
    this.scene.events.once(Phaser.Scenes.Events.SHUTDOWN, () => this.stop());

    this.unsubscribe = useMultiplayerStore.subscribe((state, prev) => {
      if (this.destroyed) return;
      if (
        state.gameState !== prev.gameState ||
        state.renderKey !== prev.renderKey ||
        state.winner !== prev.winner ||
        state.matchId !== prev.matchId
      ) {
        this.applyState(state.gameState, state.lastEvents, state.winner);
      }
    });

    // Apply a snapshot that arrived before this driver mounted (reconnect).
    const current = useMultiplayerStore.getState();
    this.applyState(current.gameState, current.lastEvents, current.winner);
  }

  stop(): void {
    this.destroyed = true;
    this.unsubscribe?.();
    this.unsubscribe = null;

    this.scene.events.off(ChessEvents.PIECE_SELECTED, this.onPieceSelected, this);
    this.scene.events.off(ChessEvents.MOVE_MADE, this.onMoveMade, this);
    this.scene.events.off(ChessEvents.SQUARE_CLICKED, this.onSquareClicked, this);
    this.scene.events.off(ChessEvents.REPLAY_FEN, this.handleReplayFen, this);
    this.scene.events.off(ChessEvents.REPLAY_EXIT, this.handleReplayExit, this);
    this.scene.events.off(ChessEvents.PROMOTION_CHOSEN, this.onPromotionChosen, this);
    this.scene.events.off(ChessEvents.PROMOTION_CANCELLED, this.onPromotionCancelled, this);
  }

  private notifyGameOver(isOver: boolean): void {
    const cb = this.scene.registry?.get("onGameOver");
    if (typeof cb === "function") cb(isOver);
  }

  private syncParticipantAssignment(s: ChessRemoteState): void {
    const assignment = resolveChessParticipants(s.players, useAuthStore.getState().user?.id);
    this.myColor = assignment && assignment.local.seat === this.mySeat ? assignment.local.color : null;
    const shouldFlip = assignment ? orientationForChessColor(assignment.local.color) === "black" : false;
    if (this.board.isFlipped() !== shouldFlip) {
      this.board.drawBoard(shouldFlip);
    }
  }

  // ─── Input routing ──────────────────────────────────────────────────────────

  private canInteract(): boolean {
    if (this.destroyed || this.waitingForServer || this.mySeat == null) return false;
    const s = this.lastState;
    if (!s || s.finished || s.paused || s.currentSeat !== this.mySeat) return false;
    return s.turn === this.myColor;
  }

  private onPieceSelected(square: string): void {
    if (!this.canInteract()) return;

    const piece = this.mirror.get(square as never);
    if (!piece || piece.color !== this.myColor) {
      if (this.activeSquare && piece && piece.color !== this.myColor) {
        this.onSquareClicked(square);
        return;
      }
      this.activeSquare = null;
      this.board.clearOverlay();
      this.highlightKingIfInCheck(this.lastState);
      return;
    }

    this.activeSquare = square;
    this.board.clearOverlay();
    this.highlightKingIfInCheck(this.lastState);
    this.board.highlightSquare(square);

    const moves = this.mirror.moves({ square: square as never, verbose: true });
    this.board.highlightValidMoves(
      moves.map((m) => ({
        square: m.to,
        isCapture: m.captured !== undefined || m.flags.includes("e"),
      })),
    );
  }

  private onSquareClicked(square: string): void {
    if (!this.canInteract()) return;

    const piece = this.mirror.get(square as never);
    if (piece && piece.color === this.myColor) {
      this.onPieceSelected(square);
      return;
    }

    if (this.activeSquare) {
      const from = this.activeSquare;
      this.activeSquare = null;
      this.onMoveMade(from, square);
    }
  }

  private onMoveMade(from: string, to: string): void {
    if (!this.canInteract()) return;

    // Allow castling by dropping the King on the Rook.
    let actualTo = to;
    const piece = this.mirror.get(from as never);
    if (piece?.type === "k") {
      if (from === "e1") { if (to === "h1") actualTo = "g1"; else if (to === "a1") actualTo = "c1"; }
      else if (from === "e8") { if (to === "h8") actualTo = "g8"; else if (to === "a8") actualTo = "c8"; }
    }

    const moves = this.mirror.moves({ square: from as never, verbose: true });
    const match = moves.find((m) => m.to === actualTo);
    if (!match) {
      this.activeSquare = null;
      this.board.clearOverlay();
      this.highlightKingIfInCheck(this.lastState);
      // Snap dragged piece back smoothly if invalid drop
      const dragged = this.pieceManager.getPieceAtSquare(from);
      if (dragged) this.pieceManager.movePiece(dragged.id, from);
      return;
    }

    // Pawn promotion: disable board input and emit PROMOTION_NEEDED once for ChessOverlays.
    if (match.flags.includes("p")) {
      this.waitingForServer = true;
      this.activeSquare = null;
      this.scene.input.enabled = false;
      this.board.clearOverlay();
      this.scene.events.emit(ChessEvents.PROMOTION_NEEDED, from, actualTo);
      return;
    }
    this.sendMove(from, actualTo);
  }

  private sendMove(from: string, to: string, promotion?: string): void {
    this.waitingForServer = true;
    this.activeSquare = null;
    this.scene.input.enabled = false;
    this.board.clearOverlay();

    void useMultiplayerStore.getState().sendGameAction({
      type: "move",
      from,
      to,
      ...(promotion ? { promotion } : {}),
    }).then((res) => {
      if (this.destroyed) return;
      this.waitingForServer = false;
      if (res.ok) return;
      if (res.error) this.hud.updateStatus(res.error);
      // The server never broadcast a state for a rejected move — snap back cleanly.
      if (this.lastState) {
        if (this.lastState.fen) {
          this.pieceManager.syncPieces(fenToPieces(this.lastState.fen), null);
        }
        this.render(this.lastState);
      }
    });
  }

  public getLatestState(): ChessRemoteState | null {
    return this.lastState;
  }

  // ─── State application ──────────────────────────────────────────────────────

  public applyState(
    state: unknown,
    events: { type: string }[] | undefined = [],
    _winner: WinnerInfo | null = null,
  ): void {
    if (!state || this.destroyed) return;
    this.waitingForServer = false;
    const s = state as ChessRemoteState;
    if (!s.fen) return;

    // A fresh match means a rematch happened — clear the previous result.
    if (this.winnerShown && !s.finished) {
      this.winnerShown = false;
      this.notifyGameOver(false);
      this.scene.events.emit(ChessEvents.GAME_OVER, "MP|reset");
    }

    this.lastState = s;
    this.syncParticipantAssignment(s);
    this.mirror.load(s.fen);

    const lastMove =
      s.lastMove && s.lastMove.from && s.lastMove.to
        ? { from: s.lastMove.from, to: s.lastMove.to }
        : null;

    this.pieceManager.syncPieces(fenToPieces(s.fen), lastMove);

    const moveEvent = (events ?? []).find((e): e is ChessRemoteEvent => e.type === "move");
    if (moveEvent) {
      if (moveEvent.isCapture) this.audio.play("snake");
      else this.audio.play("move");
    } else if ((events ?? []).some((e) => e.type === "check")) {
      this.audio.play("roll");
    }

    if (s.finished) this.isInReplay = false;
    this.board.clearOverlay();
    if (!this.isInReplay && lastMove) {
      this.board.highlightLastMove(lastMove.from, lastMove.to);
    } else if (!lastMove) {
      this.board.clearLastMove();
    }
    this.highlightKingIfInCheck(s);
    this.render(s);

    if (s.finished && !this.winnerShown) {
      this.winnerShown = true;
      this.notifyGameOver(true);
      this.scheduleResult(s);
    }
  }

  private highlightKingIfInCheck(s: ChessRemoteState | null): void {
    if (!s || !s.inCheck || s.finished) return;
    const turn = this.mirror.turn();
    const boardState = this.mirror.board();
    const files = ["a", "b", "c", "d", "e", "f", "g", "h"];
    const ranks = ["8", "7", "6", "5", "4", "3", "2", "1"];

    for (let r = 0; r < 8; r++) {
      const row = boardState[r];
      if (!row) continue;
      for (let c = 0; c < 8; c++) {
        const item = row[c];
        if (item && item.type === "k" && item.color === turn) {
          this.board.highlightSquare(`${files[c] ?? ""}${ranks[r] ?? ""}`, true);
          return;
        }
      }
    }
  }

  private render(s: ChessRemoteState): void {
    this.hud.updateCaptures(computeCaptures(this.mirror));
    this.updateStatus(s);
    this.updateInput(s);
  }

  private seatName(seat: number): string {
    return this.names[seat] ?? `Player ${seat + 1}`;
  }

  private updateStatus(s: ChessRemoteState): void {
    if (s.paused && !s.finished) {
      this.hud.updateStatus("Match paused");
      return;
    }

    if (this.mySeat == null) {
      this.hud.updateStatus(s.finished ? "Match ended" : "Spectating");
      return;
    }

    if (s.drawOfferedBy != null && !s.finished) {
      const offerer = this.seatName(s.drawOfferedBy);
      const status = s.drawOfferedBy === this.mySeat
        ? "You offered a draw"
        : `${offerer} offered a draw`;
      this.hud.updateStatus(status);
      return;
    }

    let status: string;
    if (s.checkmate) {
      const winner = s.turn === "w" ? this.seatName(1) : this.seatName(0);
      status = `Checkmate! ${winner} wins`;
    } else if (s.stalemate) {
      status = "Draw by stalemate";
    } else if (s.insufficientMaterial) {
      status = "Draw by insufficient material";
    } else if (s.draw) {
      status = s.endReason ? `Draw (${s.endReason})` : "Draw";
    } else if (s.finished) {
      const reason = s.endReason || (s.result === "1/2-1/2" ? "Draw" : "Game over");
      status = `${s.result === "*" ? "Game over" : s.result} (${reason})`;
    } else if (s.inCheck) {
      status = s.currentSeat === this.mySeat ? "Check! Your turn" : "Check! Opponent's turn";
    } else {
      status = s.currentSeat === this.mySeat ? "Your turn" : `${this.seatName(s.currentSeat ?? 0)}'s turn`;
    }

    this.hud.updateStatus(status);
  }

  private updateInput(s: ChessRemoteState): void {
    if (this.mySeat == null) {
      this.scene.input.enabled = false;
      return;
    }
    const myTurn = !s.finished && !s.paused && s.currentSeat === this.mySeat && s.turn === this.myColor;
    this.scene.input.enabled = myTurn;
    if (!myTurn) {
      this.activeSquare = null;
      this.board.clearOverlay();
      this.highlightKingIfInCheck(s);
    }
  }

  private scheduleResult(s: ChessRemoteState): void {
    const seats = s.winnerSeats ?? [];
    const isDraw = Boolean(s.draw) || seats.length === 0 || seats.length > 1;
    const winnerSeat = !isDraw ? seats[0] : undefined;

    this.audio.play("win");

    this.scene.time.delayedCall(700, () => {
      if (this.destroyed) return;
      if (winnerSeat != null) {
        if (this.mySeat == null) {
          this.scene.events.emit(
            ChessEvents.GAME_OVER,
            `MP|spectator|${this.seatName(winnerSeat)} Wins`,
          );
          return;
        }
        const won = winnerSeat === this.mySeat;
        this.scene.events.emit(
          ChessEvents.GAME_OVER,
          `MP|${won ? "win" : "lose"}|${this.seatName(winnerSeat)}`,
        );
      } else {
        this.scene.events.emit(ChessEvents.GAME_OVER, "MP|draw|Draw");
      }
    });
  }

  private onPromotionChosen(from: string, to: string, pieceType: "q" | "r" | "b" | "n"): void {
    this.sendMove(from, to, pieceType);
  }

  private onPromotionCancelled(): void {
    this.waitingForServer = false;
    if (this.lastState && !this.destroyed) {
      if (this.lastState.fen) {
        this.pieceManager.syncPieces(fenToPieces(this.lastState.fen), null);
      }
      this.render(this.lastState);
    }
  }

  private handleReplayFen(fen: string): void {
    this.isInReplay = true;
    this.pieceManager.syncPieces(fenToPieces(fen), null);
    this.board.clearLastMove();
    this.hud.updateStatus("Replay mode");
    this.scene.input.enabled = false;
  }

  private handleReplayExit(): void {
    this.isInReplay = false;
    if (this.lastState && this.lastState.fen) {
      this.board.clearLastMove();
      this.pieceManager.syncPieces(fenToPieces(this.lastState.fen), this.lastState.lastMove);
      this.render(this.lastState);
    }
  }
}
