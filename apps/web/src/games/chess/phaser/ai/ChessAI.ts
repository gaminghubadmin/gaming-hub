import type { Chess } from "chess.js";

// Simplified piece-square values for positional weights
const PAWN_VALS = [
  [0.0,  0.0,  0.0,  0.0,  0.0,  0.0,  0.0,  0.0],
  [5.0,  5.0,  5.0,  5.0,  5.0,  5.0,  5.0,  5.0],
  [1.0,  1.0,  2.0,  3.0,  3.0,  2.0,  1.0,  1.0],
  [0.5,  0.5,  1.0,  2.5,  2.5,  1.0,  0.5,  0.5],
  [0.0,  0.0,  0.0,  2.0,  2.0,  0.0,  0.0,  0.0],
  [0.5, -0.5, -1.0,  0.0,  0.0, -1.0, -0.5,  0.5],
  [0.5,  1.0, 1.0,  -2.0, -2.0,  1.0,  1.0,  0.5],
  [0.0,  0.0,  0.0,  0.0,  0.0,  0.0,  0.0,  0.0]
];

const KNIGHT_VALS = [
  [-5.0, -4.0, -3.0, -3.0, -3.0, -3.0, -4.0, -5.0],
  [-4.0, -2.0,  0.0,  0.0,  0.0,  0.0, -2.0, -4.0],
  [-3.0,  0.0,  1.0,  1.5,  1.5,  1.0,  0.0, -3.0],
  [-3.0,  0.5,  1.5,  2.0,  2.0,  1.5,  0.5, -3.0],
  [-3.0,  0.0,  1.5,  2.0,  2.0,  1.5,  0.0, -3.0],
  [-3.0,  0.5,  1.0,  1.5,  1.5,  1.0,  0.5, -3.0],
  [-4.0, -2.0,  0.0,  0.5,  0.5,  0.0, -2.0, -4.0],
  [-5.0, -4.0, -3.0, -3.0, -3.0, -3.0, -4.0, -5.0]
];

const BISHOP_VALS = [
  [-2.0, -1.0, -1.0, -1.0, -1.0, -1.0, -1.0, -2.0],
  [-1.0,  0.0,  0.0,  0.0,  0.0,  0.0,  0.0, -1.0],
  [-1.0,  0.0,  0.5,  1.0,  1.0,  0.5,  0.0, -1.0],
  [-1.0,  0.5,  0.5,  1.0,  1.0,  0.5,  0.5, -1.0],
  [-1.0,  0.0,  1.0,  1.0,  1.0,  1.0,  0.0, -1.0],
  [-1.0,  1.0,  1.0,  1.0,  1.0,  1.0,  1.0, -1.0],
  [-1.0,  0.5,  0.0,  0.0,  0.0,  0.0,  0.5, -1.0],
  [-2.0, -1.0, -1.0, -1.0, -1.0, -1.0, -1.0, -2.0]
];

const ROOK_VALS = [
  [0.0,  0.0,  0.0,  0.0,  0.0,  0.0,  0.0,  0.0],
  [0.5,  1.0,  1.0,  1.0,  1.0,  1.0,  1.0,  0.5],
  [-0.5, 0.0,  0.0,  0.0,  0.0,  0.0,  0.0, -0.5],
  [-0.5, 0.0,  0.0,  0.0,  0.0,  0.0,  0.0, -0.5],
  [-0.5, 0.0,  0.0,  0.0,  0.0,  0.0,  0.0, -0.5],
  [-0.5, 0.0,  0.0,  0.0,  0.0,  0.0,  0.0, -0.5],
  [-0.5, 0.0,  0.0,  0.0,  0.0,  0.0,  0.0, -0.5],
  [0.0,  0.0,  0.0,  0.5,  0.5,  0.0,  0.0,  0.0]
];

const QUEEN_VALS = [
  [-2.0, -1.0, -1.0, -0.5, -0.5, -1.0, -1.0, -2.0],
  [-1.0,  0.0,  0.0,  0.0,  0.0,  0.0,  0.0, -1.0],
  [-1.0,  0.0,  0.5,  0.5,  0.5,  0.5,  0.0, -1.0],
  [-0.5,  0.0,  0.5,  0.5,  0.5,  0.5,  0.0, -0.5],
  [0.0,   0.0,  0.5,  0.5,  0.5,  0.5,  0.0, -0.5],
  [-1.0,  0.5,  0.5,  0.5,  0.5,  0.5,  0.0, -1.0],
  [-1.0,  0.0,  0.5,  0.0,  0.0,  0.5,  0.0, -1.0],
  [-2.0, -1.0, -1.0, -0.5, -0.5, -1.0, -1.0, -2.0]
];

const KING_VALS_MIDDLE = [
  [-3.0, -4.0, -4.0, -5.0, -5.0, -4.0, -4.0, -3.0],
  [-3.0, -4.0, -4.0, -5.0, -5.0, -4.0, -4.0, -3.0],
  [-3.0, -4.0, -4.0, -5.0, -5.0, -4.0, -4.0, -3.0],
  [-3.0, -4.0, -4.0, -5.0, -5.0, -4.0, -4.0, -3.0],
  [-2.0, -3.0, -3.0, -4.0, -4.0, -3.0, -3.0, -2.0],
  [-1.0, -2.0, -2.0, -2.0, -2.0, -2.0, -2.0, -1.0],
  [2.0,  2.0,  0.0,  0.0,  0.0,  0.0,  2.0,  2.0],
  [2.0,  3.0,  1.0,  0.0,  0.0,  1.0,  3.0,  2.0]
];

const VALUE_MAP = { p: 10, r: 50, n: 30, b: 30, q: 90, k: 9000 };

export class ChessAI {
  private deadlineMs = Infinity;
  private aborted = false;

  /**
   * Find the best move for the active turn player using iterative-deepening
   * alpha-beta search with a strict time budget so the main UI thread never freezes.
   * level: 1 (easy), 2 (medium), 3 (hard)
   */
  findBestMove(chess: Chess, level: number, maxTimeMs?: number): string | null {
    const moves = chess.moves({ verbose: true });
    if (moves.length === 0) return null;
    if (moves.length === 1) return moves[0]!.san;

    if (level === 1) {
      const randomMove = moves[Math.floor(Math.random() * moves.length)];
      return randomMove ? randomMove.san : null;
    }

    // Order root moves (captures & promotions first) for dramatically faster alpha-beta pruning
    moves.sort((a, b) => {
      const scoreA = (a.captured ? 10 : 0) + (a.promotion ? 5 : 0);
      const scoreB = (b.captured ? 10 : 0) + (b.promotion ? 5 : 0);
      return scoreB - scoreA;
    });

    const maxDepth = level === 2 ? 3 : 4;
    const budgetMs = maxTimeMs ?? (level === 2 ? 250 : 500);
    this.deadlineMs = Date.now() + budgetMs;

    let bestOverall = moves[0]!;
    const isWhite = chess.turn() === "w";

    for (let depth = 1; depth <= maxDepth; depth++) {
      this.aborted = false;
      let depthBest = moves[0]!;
      let bestVal = isWhite ? -Infinity : Infinity;
      let alpha = -Infinity;
      let beta = Infinity;

      for (const move of moves) {
        if (Date.now() > this.deadlineMs) {
          this.aborted = true;
          break;
        }
        chess.move(move);
        const val = this.minimax(chess, depth - 1, alpha, beta, !isWhite);
        chess.undo();

        if (this.aborted) break;

        if (isWhite) {
          if (val > bestVal) {
            bestVal = val;
            depthBest = move;
          }
          alpha = Math.max(alpha, bestVal);
        } else {
          if (val < bestVal) {
            bestVal = val;
            depthBest = move;
          }
          beta = Math.min(beta, bestVal);
        }
      }

      if (!this.aborted) {
        bestOverall = depthBest;
        // Promote previous iteration's best move to the front for next depth
        const idx = moves.indexOf(depthBest);
        if (idx > 0) {
          moves.splice(idx, 1);
          moves.unshift(depthBest);
        }
      } else {
        break;
      }
    }

    return bestOverall.san;
  }

  private minimax(
    chess: Chess,
    depth: number,
    alpha: number,
    beta: number,
    isMaximizing: boolean,
  ): number {
    if (Date.now() > this.deadlineMs) {
      this.aborted = true;
      return 0;
    }

    if (chess.isGameOver()) {
      if (chess.isCheckmate()) {
        return chess.turn() === "w" ? -9999 - depth : 9999 + depth;
      }
      return 0;
    }

    if (depth === 0) {
      return this.evaluateBoard(chess);
    }

    const moves = chess.moves({ verbose: true });

    moves.sort((a, b) => {
      const scoreA = (a.captured ? 10 : 0) + (a.promotion ? 5 : 0);
      const scoreB = (b.captured ? 10 : 0) + (b.promotion ? 5 : 0);
      return scoreB - scoreA;
    });

    if (isMaximizing) {
      let maxEval = -Infinity;
      for (const move of moves) {
        chess.move(move);
        const score = this.minimax(chess, depth - 1, alpha, beta, false);
        chess.undo();
        if (this.aborted) return 0;
        maxEval = Math.max(maxEval, score);
        alpha = Math.max(alpha, score);
        if (beta <= alpha) break;
      }
      return maxEval;
    } else {
      let minEval = Infinity;
      for (const move of moves) {
        chess.move(move);
        const score = this.minimax(chess, depth - 1, alpha, beta, true);
        chess.undo();
        if (this.aborted) return 0;
        minEval = Math.min(minEval, score);
        beta = Math.min(beta, score);
        if (beta <= alpha) break;
      }
      return minEval;
    }
  }

  private evaluateBoard(chess: Chess): number {
    let score = 0;
    const board = chess.board();

    for (let r = 0; r < 8; r++) {
      const row = board[r];
      if (!row) continue;
      for (let c = 0; c < 8; c++) {
        const item = row[c];
        if (!item) continue;

        const pieceVal = VALUE_MAP[item.type];
        const positionWeight = this.getPosWeight(item.type, item.color, r, c);
        const sign = item.color === "w" ? 1 : -1;

        score += sign * (pieceVal + positionWeight);
      }
    }

    return score;
  }

  private getPosWeight(type: string, color: string, row: number, col: number): number {
    // Invert row index for black pieces positional weights
    const r = color === "w" ? row : 7 - row;

    switch (type) {
      case "p": return PAWN_VALS[r]?.[col] ?? 0;
      case "n": return KNIGHT_VALS[r]?.[col] ?? 0;
      case "b": return BISHOP_VALS[r]?.[col] ?? 0;
      case "r": return ROOK_VALS[r]?.[col] ?? 0;
      case "q": return QUEEN_VALS[r]?.[col] ?? 0;
      case "k": return KING_VALS_MIDDLE[r]?.[col] ?? 0;
      default: return 0;
    }
  }
}

export default ChessAI;
