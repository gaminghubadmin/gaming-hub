import Phaser from "phaser";
import { Chess } from "chess.js";
import type { ChessMove, PieceType, ChessSettings } from "../types/chess.types";
import { ChessEvents } from "../events/ChessEvents";
import { fenToPieces, computeCaptures } from "../utils/chessUtils";
import type BoardManager from "./BoardManager";
import type PieceManager from "./PieceManager";
import type HUDManager from "./HUDManager";
import type AudioManager from "../../../snake-ladder/phaser/managers/AudioManager";
import { ChessAI } from "../ai/ChessAI";

export default class GameManager {
  private scene: Phaser.Scene;
  private board: BoardManager;
  private pieceManager: PieceManager;
  private hud: HUDManager;
  private audio: AudioManager;
  private settings: ChessSettings;

  private chessEngine!: Chess;
  private activePieceSquare: string | null = null;
  private isProcessingMove = false;
  private destroyed = false;
  private liveEngine: Chess | null = null;

  constructor(
    scene: Phaser.Scene,
    board: BoardManager,
    pieceManager: PieceManager,
    hud: HUDManager,
    audio: AudioManager,
    settings: ChessSettings,
  ) {
    this.scene = scene;
    this.board = board;
    this.pieceManager = pieceManager;
    this.hud = hud;
    this.audio = audio;
    this.settings = settings;
  }

  init(): void {
    this.chessEngine = new Chess();
    this.activePieceSquare = null;
    this.isProcessingMove = false;
    this.destroyed = false;

    const onGameOver = this.scene.registry.get("onGameOver");
    if (typeof onGameOver === "function") onGameOver(false);

    this.detachEvents();
    this.scene.events.on(ChessEvents.PIECE_SELECTED, this.onPieceSelected, this);
    this.scene.events.on(ChessEvents.MOVE_MADE, this.onMoveMade, this);
    this.scene.events.on(ChessEvents.PROMOTION_CHOSEN, this.onPromotionChosen, this);
    this.scene.events.on(ChessEvents.PROMOTION_CANCELLED, this.onPromotionCancelled, this);
    this.scene.events.on(ChessEvents.SQUARE_CLICKED, this.onSquareClicked, this);
    this.scene.events.on(ChessEvents.REPLAY_FEN, this.handleReplayFen, this);
    this.scene.events.on(ChessEvents.REPLAY_EXIT, this.handleReplayExit, this);
    this.scene.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.destroyed = true;
      this.detachEvents();
    });

    this.syncBoardState();
  }

  private detachEvents(): void {
    this.scene.events.off(ChessEvents.PIECE_SELECTED, this.onPieceSelected, this);
    this.scene.events.off(ChessEvents.MOVE_MADE, this.onMoveMade, this);
    this.scene.events.off(ChessEvents.PROMOTION_CHOSEN, this.onPromotionChosen, this);
    this.scene.events.off(ChessEvents.PROMOTION_CANCELLED, this.onPromotionCancelled, this);
    this.scene.events.off(ChessEvents.SQUARE_CLICKED, this.onSquareClicked, this);
    this.scene.events.off(ChessEvents.REPLAY_FEN, this.handleReplayFen, this);
    this.scene.events.off(ChessEvents.REPLAY_EXIT, this.handleReplayExit, this);
  }

  // ─── Event handlers ─────────────────────────────────────────────────────────

  private onPieceSelected(square: string): void {
    if (this.isProcessingMove || this.destroyed || this.chessEngine.isGameOver()) return;

    const piece = this.chessEngine.get(square as any);
    if (!piece || piece.color !== this.chessEngine.turn()) {
      if (this.activePieceSquare && piece && piece.color !== this.chessEngine.turn()) {
        this.onSquareClicked(square);
        return;
      }
      return;
    }

    this.activePieceSquare = square;
    this.board.clearOverlay();
    if (this.chessEngine.inCheck()) this.highlightKingInCheck();
    this.board.highlightSquare(square);

    const moves = this.chessEngine.moves({ square: square as any, verbose: true });
    const destinations = moves.map((m) => ({
      square: m.to,
      isCapture: m.captured !== undefined || m.flags.includes("e"),
    }));
    this.board.highlightValidMoves(destinations);
  }

  private onMoveMade(from: string, to: string): void {
    if (this.isProcessingMove || this.destroyed || this.chessEngine.isGameOver()) return;

    let actualTo = to;

    // Allow castling by dropping King on Rook
    const piece = this.pieceManager.getPieceAtSquare(from);
    if (piece && piece.type === "k") {
      if (from === "e1") { if (to === "h1") actualTo = "g1"; else if (to === "a1") actualTo = "c1"; }
      else if (from === "e8") { if (to === "h8") actualTo = "g8"; else if (to === "a8") actualTo = "c8"; }
    }

    const moves = this.chessEngine.moves({ square: from as any, verbose: true });
    const match = moves.find((m) => m.to === actualTo);

    if (!match) {
      if (piece) {
        this.pieceManager.movePiece(piece.id, from);
      } else {
        this.syncBoardState();
      }
      return;
    }

    // Human pawn promotion: open the promotion chooser modal for Queen/Rook/Bishop/Knight
    if (match.flags.includes("p")) {
      this.isProcessingMove = true;
      this.activePieceSquare = null;
      this.board.clearOverlay();
      this.scene.events.emit(ChessEvents.PROMOTION_NEEDED, from, actualTo);
      return;
    }

    this.executeEngineMove({ from, to: actualTo });
  }

  private onPromotionChosen(from: string, to: string, promotion: PieceType): void {
    if (this.destroyed) return;
    this.isProcessingMove = false;
    this.executeEngineMove({ from, to, promotion });
  }

  private onPromotionCancelled(): void {
    if (this.destroyed) return;
    this.isProcessingMove = false;
    this.syncBoardState();
  }

  private onSquareClicked(square: string): void {
    if (this.isProcessingMove || this.destroyed || this.chessEngine.isGameOver()) return;

    const piece = this.chessEngine.get(square as any);
    if (piece && piece.color === this.chessEngine.turn()) {
      this.onPieceSelected(square);
      return;
    }

    if (this.activePieceSquare) {
      const from = this.activePieceSquare;
      this.activePieceSquare = null;
      this.onMoveMade(from, square);
    }
  }

  // ─── Engine Execution & Synchronization ─────────────────────────────────────

  private executeEngineMove(move: ChessMove): void {
    this.isProcessingMove = true;
    this.board.clearOverlay();

    const fromPiece = this.pieceManager.getPieceAtSquare(move.from);
    if (!fromPiece) {
      this.isProcessingMove = false;
      this.syncBoardState();
      return;
    }

    try {
      const res = this.chessEngine.move({
        from: move.from,
        to: move.to,
        promotion: move.promotion,
      } as any);

      if (res.captured) {
        this.audio.play("snake");
        // For en passant, the captured pawn sits on the destination file + origin rank.
        const capturedSquare = res.flags.includes("e")
          ? `${move.to[0]}${move.from[1]}`
          : move.to;
        const capturedPiece = this.pieceManager.getPieceAtSquare(capturedSquare);
        if (capturedPiece) {
          this.pieceManager.capturePiece(capturedPiece.id);
        }
      } else if (res.flags.includes("k") || res.flags.includes("q")) {
        this.audio.play("ladder");
        this.animateCastlingRook(res);
      } else {
        this.audio.play("move");
      }
      this.board.highlightLastMove(res.from, res.to);

      this.pieceManager.movePiece(fromPiece.id, move.to, () => {
        if (this.destroyed) return;
        this.syncBoardState();
        this.isProcessingMove = false;

        if (this.chessEngine.isGameOver()) {
          this.handleGameOver();
        } else if (this.chessEngine.inCheck()) {
          this.audio.play("roll");
          this.scene.events.emit(ChessEvents.CHECK);
          this.highlightKingInCheck();
        }
      });
    } catch {
      this.isProcessingMove = false;
      this.syncBoardState();
    }
  }

  private syncBoardState(): void {
    this.board.clearOverlay();

    const fen = this.chessEngine.fen();
    this.pieceManager.createPieces(fenToPieces(fen));
    this.hud.updateStatus(
      this.chessEngine.turn() === "w" ? "White's Turn" : "Black's Turn",
    );
    this.scene.events.emit(ChessEvents.HISTORY_UPDATED, this.chessEngine.history());
    this.scene.events.emit(ChessEvents.FEN_UPDATED, fen);

    this.hud.updateCaptures(computeCaptures(this.chessEngine));

    if (this.chessEngine.inCheck()) {
      this.highlightKingInCheck();
    }

    // AI Turn Trigger
    if (
      this.settings.mode === "ai" &&
      this.chessEngine.turn() === "b" &&
      !this.chessEngine.isGameOver()
    ) {
      this.isProcessingMove = true;
      this.scene.time.delayedCall(600, () => {
        if (this.destroyed || this.chessEngine.isGameOver()) {
          this.isProcessingMove = false;
          return;
        }
        const solver = new ChessAI();
        const best = solver.findBestMove(this.chessEngine, this.settings.aiLevel);
        if (best) {
          try {
            const match = this.chessEngine.moves({ verbose: true }).find((m) => m.san === best);
            if (match) {
              this.executeEngineMove({
                from: match.from,
                to: match.to,
                promotion: match.promotion,
              });
            } else {
              this.isProcessingMove = false;
            }
          } catch {
            this.isProcessingMove = false;
          }
        } else {
          this.isProcessingMove = false;
        }
      });
    }
  }

  private highlightKingInCheck(): void {
    const turn = this.chessEngine.turn();
    const boardState = this.chessEngine.board();
    const files = ["a", "b", "c", "d", "e", "f", "g", "h"];
    const ranks = ["8", "7", "6", "5", "4", "3", "2", "1"];

    for (let r = 0; r < 8; r++) {
      const row = boardState[r];
      if (!row) continue;
      for (let c = 0; c < 8; c++) {
        const item = row[c];
        if (item && item.type === "k" && item.color === turn) {
          const square = (files[c] || "") + (ranks[r] || "");
          this.board.highlightSquare(square, true);
          return;
        }
      }
    }
  }

  private handleGameOver(): void {
    let msg = "Game Over";
    if (this.chessEngine.isCheckmate()) {
      const winner = this.chessEngine.turn() === "w" ? "Black" : "White";
      msg = `Checkmate! ${winner} Wins!`;
    } else if (this.chessEngine.isDraw()) {
      if (this.chessEngine.isStalemate()) msg = "Draw by Stalemate";
      else if (this.chessEngine.isThreefoldRepetition()) msg = "Draw by Repetition";
      else if (this.chessEngine.isInsufficientMaterial()) msg = "Draw by Insufficient Material";
      else msg = "Draw by Fifty-Move Rule";
    }

    this.audio.play("win");
    const onGameOver = this.scene.registry.get("onGameOver");
    if (typeof onGameOver === "function") onGameOver(true);

    this.hud.updateStatus(msg);
    this.scene.events.emit(ChessEvents.GAME_OVER, msg);
  }

  // ─── Undo & Replay Helpers ──────────────────────────────────────────────────

  undo(): void {
    if (this.isProcessingMove) return;
    this.chessEngine.undo();
    this.syncBoardState();
  }

  getEngine(): Chess {
    return this.chessEngine;
  }

  private animateCastlingRook(move: { from: string; to: string; flags: string }): void {
    if (!move.flags.includes("k") && !move.flags.includes("q")) return;

    const rank = move.from[1];
    const rookFrom = move.flags.includes("k") ? `h${rank}` : `a${rank}`;
    const rookTo = move.flags.includes("k") ? `f${rank}` : `d${rank}`;

    const rook = this.pieceManager.getPieceAtSquare(rookFrom);
    if (rook) {
      this.pieceManager.movePiece(rook.id, rookTo);
    }
  }

  private handleReplayFen(fen: string): void {
    if (!this.liveEngine) {
      this.liveEngine = this.chessEngine;
    }
    this.activePieceSquare = null;
    this.board.clearOverlay();
    this.board.clearLastMove();
    const engine = new Chess(fen);
    this.chessEngine = engine;
    this.pieceManager.createPieces(fenToPieces(fen));
  }

  private handleReplayExit(): void {
    if (this.liveEngine) {
      this.chessEngine = this.liveEngine;
      this.liveEngine = null;
      this.syncBoardState();
    }
  }
}
export { GameManager };
