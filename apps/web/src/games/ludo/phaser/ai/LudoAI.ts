import type { LudoGameState, TokenMove, PlayerColor } from "../types/ludo.types";
import { HOME_COL_BASE, SAFE_TILES, START_POSITION } from "../data/boardLayout";

export class LudoAI {
  /**
   * Choose a move based on difficulty.
   */
  chooseMove(
    state: LudoGameState,
    legalMoves: TokenMove[],
    difficulty: "easy" | "medium" | "hard",
  ): TokenMove | null {
    if (legalMoves.length === 0) return null;
    if (legalMoves.length === 1) return legalMoves[0]!;

    switch (difficulty) {
      case "easy":
        return this.chooseRandomMove(legalMoves);
      case "medium":
        return this.chooseMediumMove(legalMoves);
      case "hard":
        return this.chooseHardMove(state, legalMoves);
    }
  }

  private chooseRandomMove(legalMoves: TokenMove[]): TokenMove {
    const idx = Math.floor(Math.random() * legalMoves.length);
    return legalMoves[idx]!;
  }

  private chooseMediumMove(legalMoves: TokenMove[]): TokenMove {
    // Priority 1: Captures
    const captures = legalMoves.filter((m) => m.isCapture);
    if (captures.length > 0) return this.chooseRandomMove(captures);

    // Priority 2: Unlocking/Entering tokens from the yard
    const enters = legalMoves.filter((m) => m.isEnter);
    if (enters.length > 0) return this.chooseRandomMove(enters);

    // Priority 3: Reaching home/finish
    const finishes = legalMoves.filter((m) => m.isFinish);
    if (finishes.length > 0) return this.chooseRandomMove(finishes);

    // Priority 4: Standard forward movement (prefer token furthest along its color's track)
    return this.chooseFarthestMove(legalMoves);
  }

  private chooseHardMove(state: LudoGameState, legalMoves: TokenMove[]): TokenMove {
    let bestMove = legalMoves[0]!;
    let bestScore = -Infinity;

    for (const move of legalMoves) {
      let score = 0;

      // 1. Capture is highly beneficial
      if (move.isCapture) score += 100;

      // 2. Entering a token onto the board is good early on
      if (move.isEnter) score += 40;

      // 3. Reaching the home destination
      if (move.isFinish) score += 80;

      // 4. Moving to a safe tile (or entering home column)
      if (move.isSafe || move.toPosition >= HOME_COL_BASE[move.token.color]) {
        score += 20;
      }

      // 5. Prefer advancing tokens that are already further along their color-relative path
      const progress = this.tokenProgress(move.token.color, move.fromPosition);
      score += progress * 0.5;

      // 6. Reward escaping immediate danger
      if (move.fromPosition >= 0 && this.isTileThreatened(state, move.fromPosition, move.token.color)) {
        score += 35;
      }

      // 7. Danger avoidance: penalize landing on an unprotected threatened tile
      if (this.isTileThreatened(state, move.toPosition, move.token.color)) {
        score -= 50;
      }

      if (score > bestScore) {
        bestScore = score;
        bestMove = move;
      }
    }

    return bestMove;
  }

  /** Color-relative distance traveled: 0 in yard, 1..51 on main track, 52..57 in home column. */
  tokenProgress(color: PlayerColor, position: number): number {
    if (position < 0) return 0;
    const homeBase = HOME_COL_BASE[color];
    if (position >= homeBase) {
      return 52 + (position - homeBase);
    }
    const startPos = START_POSITION[color];
    return 1 + ((position - startPos + 52) % 52);
  }

  private chooseFarthestMove(legalMoves: TokenMove[]): TokenMove {
    let best = legalMoves[0]!;
    let bestProg = this.tokenProgress(best.token.color, best.fromPosition);
    for (const m of legalMoves) {
      const prog = this.tokenProgress(m.token.color, m.fromPosition);
      if (prog > bestProg) {
        best = m;
        bestProg = prog;
      }
    }
    return best;
  }

  isTileThreatened(state: LudoGameState, pos: number, ownColor: PlayerColor): boolean {
    // Yard, home column, and safe star/start tiles cannot be captured
    if (pos < 0 || pos >= HOME_COL_BASE[ownColor] || SAFE_TILES.has(pos)) {
      return false;
    }

    // Check distance of active opponent tokens on the main track (0..51) behind this tile
    for (const player of state.players) {
      if (player.color === ownColor) continue;
      const oppHomeBase = HOME_COL_BASE[player.color];
      for (const t of player.tokens) {
        if (t.state !== "active") continue;
        if (t.position < 0 || t.position >= oppHomeBase) continue;
        const dist = (pos - t.position + 52) % 52;
        if (dist >= 1 && dist <= 6) return true;
      }
    }
    return false;
  }
}

export default LudoAI;
