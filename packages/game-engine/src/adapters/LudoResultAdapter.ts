import type { JsonObject, StandardMatchResult } from "@gaming-hub/shared";
import type { EngineInstance, GameAction } from "../types";
import {
  HOME_COL_BASE,
  HOME_FINISHED_POSITION,
  START_POSITION,
} from "../ludo/board";
import type { LudoColor } from "../ludo/types";
import type {
  IGameResultAdapter,
  PlayerParticipant,
  TimeLimitResult,
  ValidationOutput,
} from "./IGameResultAdapter";

const LEGACY_START_POSITION: Record<string, number> = {
  red: 0,
  green: 13,
  yellow: 26,
  blue: 39,
};

const LEGACY_HOME_COL_BASE: Record<string, number> = {
  red: 100,
  green: 200,
  yellow: 300,
  blue: 400,
};

function computeTokenProgress(token: any, color: string): { finished: boolean; progress: number } {
  const canonicalBase = HOME_COL_BASE[color as LudoColor] ?? 52;
  const canonicalStart = START_POSITION[color as LudoColor] ?? 0;
  const pos = Number(token?.position);

  // Real authoritative LudoTokenView tokens always carry `state: "yard" | "active" | "finished"`.
  if (typeof token?.state === "string") {
    if (token.state === "finished" || pos >= canonicalBase + HOME_FINISHED_POSITION) {
      return { finished: true, progress: 57 };
    }
    if (token.state === "yard" || !Number.isFinite(pos) || pos < 0) {
      return { finished: false, progress: 0 };
    }
    if (pos >= canonicalBase) {
      return { finished: false, progress: Math.min(56, 52 + Math.max(0, pos - canonicalBase)) };
    }
    return { finished: false, progress: 1 + ((pos - canonicalStart + 52) % 52) };
  }

  // Fallback compatibility for legacy synthetic test fixtures (`isFinished` / `isHome` + 100-based home columns).
  if (token?.isFinished) {
    return { finished: true, progress: 57 };
  }
  if (token?.isHome) {
    const base = pos >= 100 ? (LEGACY_HOME_COL_BASE[color] ?? 100) : canonicalBase;
    return { finished: false, progress: 51 + Math.max(0, pos - base) };
  }
  if (Number.isFinite(pos) && pos >= 0) {
    const startPos = LEGACY_START_POSITION[color] ?? canonicalStart;
    return { finished: false, progress: (pos - startPos + 52) % 52 };
  }
  return { finished: false, progress: 0 };
}

export class LudoResultAdapter implements IGameResultAdapter {
  public readonly gameId = "ludo" as const;

  public getAuthoritativeState(engine: EngineInstance): JsonObject {
    return (engine.serialize ? engine.serialize() : engine.state) as JsonObject;
  }

  public validateAction(state: JsonObject, action: GameAction, seat: number): ValidationOutput {
    if (!action || !action.type) {
      return { valid: false, reason: "Action type is missing" };
    }
    return { valid: true };
  }

  public getCurrentScore(state: JsonObject, seat: number): number {
    const s = state as any;
    if (Array.isArray(s.players)) {
      const p = s.players.find((entry: any) => entry?.seat === seat) ?? s.players[seat];
      if (p) {
        let totalProgress = 0;
        for (const t of p.tokens || []) {
          totalProgress += computeTokenProgress(t, p.color).progress;
        }
        return totalProgress;
      }
    }
    if (s.scores && s.scores[seat] !== undefined) return Number(s.scores[seat]) || 0;
    return 0;
  }

  public getAllScores(state: JsonObject, players: PlayerParticipant[]): Record<string, number> {
    const scores: Record<string, number> = {};
    for (const p of players) {
      scores[p.userId] = this.getCurrentScore(state, p.seat);
    }
    return scores;
  }

  public calculateTimeLimitResult(state: JsonObject, players: PlayerParticipant[]): TimeLimitResult {
    const s = state as any;
    const scores = this.getAllScores(state, players);

    type PlayerRank = { seat: number; finishedCount: number; totalProgress: number; maxProgress: number };
    const ranks: PlayerRank[] = (s.players || []).map((p: any) => {
      let finishedCount = 0;
      let totalProgress = 0;
      let maxProgress = 0;
      for (const t of p.tokens || []) {
        const { finished, progress } = computeTokenProgress(t, p.color);
        if (finished) finishedCount++;
        totalProgress += progress;
        maxProgress = Math.max(maxProgress, progress);
      }
      return { seat: p.seat, finishedCount, totalProgress, maxProgress };
    });

    ranks.sort((a, b) => {
      if (b.finishedCount !== a.finishedCount) return b.finishedCount - a.finishedCount;
      if (b.totalProgress !== a.totalProgress) return b.totalProgress - a.totalProgress;
      return b.maxProgress - a.maxProgress;
    });

    const best = ranks[0];
    let winnerSeats: number[] = [];
    if (best) {
      const topTied = ranks.filter(
        (r) =>
          r.finishedCount === best.finishedCount &&
          r.totalProgress === best.totalProgress &&
          r.maxProgress === best.maxProgress,
      );
      if (topTied.length === 1) {
        winnerSeats = [best.seat];
      } else {
        winnerSeats = []; // Draw across tied leaders
      }
    }

    const isDraw = winnerSeats.length === 0;
    const winnerIds = winnerSeats
      .map((seat) => players.find((p) => p.seat === seat)?.userId)
      .filter((id): id is string => Boolean(id));

    const loserId = isDraw
      ? null
      : players.find((p) => !winnerSeats.includes(p.seat))?.userId ?? null;

    return {
      winnerSeats,
      winnerIds,
      loserId,
      isDraw,
      scores,
      resultReason: "TIME_LIMIT",
    };
  }

  public validateFinalResult(
    state: JsonObject,
    players: PlayerParticipant[],
    proposedResult: StandardMatchResult,
  ): ValidationOutput {
    if (!proposedResult) return { valid: false, reason: "Missing proposed result" };
    const playerIds = new Set(players.map((p) => p.userId));

    if (proposedResult.winner && !playerIds.has(proposedResult.winner)) {
      return { valid: false, reason: `Winner ${proposedResult.winner} is not a valid participant` };
    }
    return { valid: true };
  }
}
