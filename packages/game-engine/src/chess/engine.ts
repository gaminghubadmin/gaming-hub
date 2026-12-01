import { Chess, type Move } from "chess.js";
import type { JsonObject } from "@gaming-hub/shared";
import type { ChessTimeControlConfig } from "@gaming-hub/shared";
import { ServerGameEngine } from "../base/ServerGameEngine";
import type { EngineActionResult, EngineEvent, EngineOptions, EnginePlayer, RandomSource } from "../types";

export type ChessColor = "w" | "b";

export interface ChessEngineOptions extends EngineOptions {
  /** Injectable wall clock for deterministic tests. Defaults to Date.now. */
  now?: () => number;
}

export type ChessEndReason =
  | "checkmate"
  | "stalemate"
  | "insufficient"
  | "repetition"
  | "fifty-move"
  | "agreement"
  | "resign"
  | "flag"
  | null;

/** Per-seat clock. `startedAtMs` includes the delay, so the countdown begins after it. */
export type ChessClockSnapshot = {
  remainingMs: number;
  startedAtMs: number | null;
};

export type ChessState = JsonObject & {
  fen: string;
  turn: ChessColor;
  inCheck: boolean;
  checkmate: boolean;
  stalemate: boolean;
  draw: boolean;
  insufficientMaterial: boolean;
  gameOver: boolean;
  winnerSeats: number[];
  currentSeat: number;
  finished: boolean;
  lastMove: { from: string; to: string; promotion?: string; san?: string } | null;
  moveCount: number;
  /** SAN of every played ply, in order. */
  history: string[];
  /** Position identities including the initial board; persisted for repetition recovery. */
  repetitionPositions?: string[];
  players: { userId: string; seat: number; color: ChessColor }[];
  whitePlayerId: string;
  blackPlayerId: string;
  timeControl: ChessTimeControlConfig | null;
  clocks: { [seat: string]: ChessClockSnapshot } | null;
  lastMoveAtMs: number | null;
  drawOfferedBy: number | null;
  result: "1-0" | "0-1" | "1/2-1/2" | "*";
  endReason: ChessEndReason;
  paused?: boolean;
  pausedAtMs?: number | null;
};

export type ChessMoveAction = {
  type: "move";
  from: string;
  to: string;
  promotion?: string;
} & Record<string, unknown>;

export type ChessResignAction = { type: "resign" } & Record<string, unknown>;
export type ChessDrawOfferAction = { type: "draw-offer" } & Record<string, unknown>;
export type ChessDrawAcceptAction = { type: "draw-accept" } & Record<string, unknown>;
export type ChessDrawDeclineAction = { type: "draw-decline" } & Record<string, unknown>;
export type ChessFlagAction = { type: "flag" } & Record<string, unknown>;

export type ChessAction =
  | ChessMoveAction
  | ChessResignAction
  | ChessDrawOfferAction
  | ChessDrawAcceptAction
  | ChessDrawDeclineAction
  | ChessFlagAction;

export class ChessEngine extends ServerGameEngine<ChessState, ChessAction> {
  readonly gameId = "chess" as const;

  private readonly timeControl: ChessTimeControlConfig | null;
  private readonly now: () => number;

  override persistenceOptions(): JsonObject { return { timeControl: this.timeControl }; }

  constructor(players: EnginePlayer[], rng?: RandomSource, options?: ChessEngineOptions) {
    super(players, rng);
    if (players.length !== 2 || !this.players.some((p) => p.seat === 0) || !this.players.some((p) => p.seat === 1)) {
      throw new Error("Chess requires Player 1 in seat 0 and Player 2 in seat 1");
    }
    const tc = options?.timeControl;
    this.timeControl =
      tc && tc.baseSeconds > 0
        ? {
            baseSeconds: tc.baseSeconds,
            incrementSeconds: tc.incrementSeconds,
            delaySeconds: tc.delaySeconds,
          }
        : null;
    this.now = options?.now ?? Date.now;
  }

  /** Wall-clock timestamp at which the current seat's clock hits zero, or null. */
  get currentClockDeadline(): number | null {
    const state = this.state as ChessState;
    if (!state.timeControl || !state.clocks || state.finished || state.paused) return null;
    const clock = state.clocks[state.currentSeat];
    if (!clock || clock.startedAtMs === null) return null;
    return clock.startedAtMs + clock.remainingMs;
  }

  pauseClocks(): void {
    if (this.state.finished || this.state.paused) return;
    this.updateState({ ...this.state, paused: true, pausedAtMs: this.now() });
  }

  resumeClocks(): void {
    if (!this.state.paused || this.state.pausedAtMs == null) return;
    const next = structuredClone(this.state);
    const elapsed = Math.max(0, this.now() - next.pausedAtMs!);
    for (const clock of Object.values(next.clocks ?? {})) if (clock.startedAtMs != null) clock.startedAtMs += elapsed;
    next.paused = false; next.pausedAtMs = null;
    this.updateState(next);
  }

  protected initState(): ChessState {
    const chess = new Chess();
    const state = this.serializeChess(chess);
    state.timeControl = this.timeControl;
    state.clocks = this.timeControl
      ? {
          0: { remainingMs: this.timeControl.baseSeconds * 1000, startedAtMs: null },
          1: { remainingMs: this.timeControl.baseSeconds * 1000, startedAtMs: null },
        }
      : null;
    state.lastMoveAtMs = null;
    state.history = [];
    state.drawOfferedBy = null;
    if (this.timeControl) {
      this.startClock(state, state.currentSeat, this.now());
    }
    return state;
  }

  private serializeChess(chess: Chess): ChessState {
    const finished = chess.isGameOver();
    const checkmate = chess.isCheckmate();
    const stalemate = chess.isStalemate();
    const insufficientMaterial = chess.isInsufficientMaterial();
    const repetition = chess.isThreefoldRepetition();
    const fiftyMove = chess.isDrawByFiftyMoves();
    const draw = chess.isDraw();
    const winnerSeats = checkmate ? [chess.turn() === "w" ? 1 : 0] : [];

    return {
      fen: chess.fen(),
      turn: chess.turn(),
      inCheck: chess.inCheck(),
      checkmate,
      stalemate,
      draw,
      insufficientMaterial,
      gameOver: finished,
      winnerSeats,
      currentSeat: chess.turn() === "w" ? 0 : 1,
      finished,
      lastMove: null,
      moveCount: chess.moveNumber(),
      history: [],
      repetitionPositions: [this.positionKey(chess)],
      players: this.players.map((p) => ({ userId: p.userId, seat: p.seat, color: p.seat === 0 ? "w" : "b" })),
      whitePlayerId: this.players[0]!.userId,
      blackPlayerId: this.players[1]!.userId,
      timeControl: this.timeControl,
      clocks: null,
      lastMoveAtMs: null,
      drawOfferedBy: null,
      result: finished
        ? checkmate
          ? chess.turn() === "w"
            ? "0-1"
            : "1-0"
          : "1/2-1/2"
        : "*",
      endReason: finished
        ? checkmate
          ? "checkmate"
          : stalemate
            ? "stalemate"
            : insufficientMaterial
              ? "insufficient"
              : repetition
                ? "repetition"
              : fiftyMove
                ? "fifty-move"
                : null
        : null,
    };
  }

  private positionKey(chess: Chess): string {
    // Exclude move counters; retain turn, castling and legal en-passant rights.
    return chess.fen().split(" ").slice(0, 4).join(" ");
  }

  private repetitionHistory(state: ChessState): string[] {
    const current = this.positionKey(new Chess(state.fen));
    if (state.repetitionPositions?.at(-1) === current) return state.repetitionPositions;
    // Older snapshots have SAN but no repetition metadata. Recover it only
    // when replay really reproduces this board (custom FENs remain supported).
    const replay = new Chess();
    const positions = [this.positionKey(replay)];
    try {
      for (const san of state.history) {
        replay.move(san);
        positions.push(this.positionKey(replay));
      }
      if (replay.fen() === state.fen) return positions;
    } catch { /* Custom/legacy snapshot without a reproducible initial position. */ }
    return [current];
  }

  private startClock(state: ChessState, seat: number, now: number): void {
    if (!state.clocks) return;
    const clock = state.clocks[seat];
    if (!clock) return;
    const delayMs = state.timeControl ? state.timeControl.delaySeconds * 1000 : 0;
    clock.startedAtMs = now + delayMs;
  }

  private finalizeClock(state: ChessState, seat: number, now: number): number {
    if (!state.clocks) return Infinity;
    const clock = state.clocks[seat];
    if (!clock || clock.startedAtMs === null) return clock?.remainingMs ?? 0;
    const elapsed = Math.max(0, now - clock.startedAtMs);
    clock.remainingMs = Math.max(0, clock.remainingMs - elapsed);
    clock.startedAtMs = null;
    return clock.remainingMs;
  }

  /** Serializes with live clocks so clients always see the running countdown. */
  override serialize(): JsonObject {
    const copy = structuredClone(this.state) as ChessState;
    if (copy.clocks) {
      const now = copy.pausedAtMs ?? this.now();
      for (const seatKey of Object.keys(copy.clocks)) {
        const clock = copy.clocks[seatKey];
        if (clock && clock.startedAtMs !== null && now > clock.startedAtMs) {
          const elapsed = now - clock.startedAtMs;
          clock.remainingMs = Math.max(0, clock.remainingMs - elapsed);
          clock.startedAtMs = now;
        }
      }
    }
    return copy as unknown as JsonObject;
  }

  protected validateAction(action: ChessAction, seat: number): string | null {
    const state = this.state;
    if (state.finished) {
      return "This match has already finished";
    }
    if (state.paused && action.type !== "resign") return "Match is paused while a player reconnects";

    switch (action.type) {
      case "move": {
        if (seat !== state.currentSeat) {
          return "It is not your turn";
        }
        const expectedColor = state.players.find((player) => player.seat === seat)?.color;
        if (state.turn !== expectedColor) {
          return "You are moving the wrong color";
        }
        return null;
      }
      case "resign":
        return null;
      case "draw-offer":
        if (state.drawOfferedBy === seat) {
          return "You already offered a draw";
        }
        return null;
      case "draw-accept":
        if (state.drawOfferedBy === null) {
          return "There is no draw offer to accept";
        }
        if (state.drawOfferedBy === seat) {
          return "You cannot accept your own draw offer";
        }
        return null;
      case "draw-decline":
        if (state.drawOfferedBy === null) {
          return "There is no draw offer to decline";
        }
        return null;
      case "flag":
        if (!state.timeControl || !state.clocks) {
          return "This game has no clock";
        }
        if (seat !== state.currentSeat) {
          return "The clock belongs to the current player";
        }
        return null;
      default:
        return "Unknown action for Chess";
    }
  }

  protected applyValidatedAction(
    action: ChessAction,
    seat: number,
    state: ChessState,
  ): EngineActionResult<ChessState> {
    const now = this.now();
    switch (action.type) {
      case "move":
        return this.applyMove(action, seat, state, now);
      case "resign":
        return this.applyResign(seat, state);
      case "draw-offer":
        return this.applyDrawOffer(seat, state);
      case "draw-accept":
        return this.applyDrawAccept(seat, state);
      case "draw-decline":
        return this.applyDrawDecline(seat, state);
      case "flag":
        return this.applyFlag(seat, state, now);
      default:
        return {
          ok: false,
          error: "Unknown action for Chess",
          state,
          events: [],
          finished: state.finished,
          winnerSeats: state.winnerSeats,
        };
    }
  }

  private stopAllClocks(state: ChessState, now: number): void {
    if (!state.clocks) return;
    if (state.currentSeat != null) {
      this.finalizeClock(state, state.currentSeat, now);
    }
    for (const clock of Object.values(state.clocks)) {
      clock.startedAtMs = null;
    }
  }

  private applyMove(
    action: ChessMoveAction,
    seat: number,
    state: ChessState,
    now: number,
  ): EngineActionResult<ChessState> {
    // Check clock expiry before mutating the board so a flagged move does not pollute FEN/history.
    if (state.clocks && state.timeControl) {
      const activeClock = state.clocks[seat];
      if (activeClock && activeClock.startedAtMs !== null) {
        const remainingBeforeMove = Math.max(0, activeClock.remainingMs - Math.max(0, now - activeClock.startedAtMs));
        if (remainingBeforeMove <= 0) {
          return this.applyFlag(seat, state, now);
        }
      }
    }

    const events: EngineEvent[] = [];
    const chess = new Chess(state.fen);

    let move: Move | null;
    try {
      move = chess.move({ from: action.from, to: action.to, promotion: action.promotion });
    } catch {
      move = null;
    }

    if (!move) {
      return {
        ok: false,
        error: "Illegal move",
        state,
        events,
        finished: state.finished,
        winnerSeats: state.winnerSeats,
      };
    }

    events.push({
      type: "move",
      seat,
      from: action.from,
      to: action.to,
      promotion: action.promotion ?? null,
      san: move.san,
      isCapture: Boolean(move.captured),
      isCheck: chess.inCheck(),
    });

    const next = this.serializeChess(chess);
    next.lastMove = {
      from: move.from,
      to: move.to,
      promotion: move.promotion ?? undefined,
      san: move.san,
    };
    next.moveCount = chess.moveNumber();
    next.history = [...state.history, move.san];
    const position = this.positionKey(chess);
    next.repetitionPositions = [...this.repetitionHistory(state), position];
    if (!next.finished && next.repetitionPositions.filter(key => key === position).length >= 3) {
      next.finished = next.gameOver = next.draw = true;
      next.winnerSeats = [];
      next.result = "1/2-1/2";
      next.endReason = "repetition";
    }
    next.timeControl = state.timeControl;
    next.drawOfferedBy = null;
    next.lastMoveAtMs = now;

    if (state.clocks && state.timeControl) {
      next.clocks = structuredClone(state.clocks);
      const remaining = this.finalizeClock(next, seat, now);
      if (remaining <= 0) {
        return this.applyFlag(seat, state, now);
      }
      next.clocks[seat]!.remainingMs = remaining + state.timeControl.incrementSeconds * 1000;
      if (!next.finished) {
        this.startClock(next, next.currentSeat, now);
      } else {
        this.stopAllClocks(next, now);
      }
    } else {
      next.clocks = null;
    }

    if (next.finished) {
      if (next.endReason === "checkmate") {
        events.push({ type: "checkmate", seat });
      } else if (next.endReason === "stalemate") {
        events.push({ type: "stalemate" });
      } else if (next.endReason !== "flag") {
        events.push({ type: "draw", reason: next.endReason });
      }
    } else if (chess.inCheck()) {
      events.push({ type: "check" });
    }

    return {
      ok: true,
      state: next,
      events,
      finished: next.finished,
      winnerSeats: next.winnerSeats,
    };
  }

  private applyResign(seat: number, state: ChessState): EngineActionResult<ChessState> {
    const next = structuredClone(state);
    this.stopAllClocks(next, this.now());
    next.finished = true;
    next.gameOver = true;
    next.winnerSeats = [seat === 0 ? 1 : 0];
    next.result = seat === 0 ? "0-1" : "1-0";
    next.endReason = "resign";
    return {
      ok: true,
      state: next,
      events: [{ type: "resign", seat }],
      finished: true,
      winnerSeats: next.winnerSeats,
    };
  }

  private applyDrawOffer(seat: number, state: ChessState): EngineActionResult<ChessState> {
    const next = structuredClone(state);
    next.drawOfferedBy = seat;
    return {
      ok: true,
      state: next,
      events: [{ type: "draw-offer", seat }],
      finished: false,
      winnerSeats: [],
    };
  }

  private applyDrawAccept(seat: number, state: ChessState): EngineActionResult<ChessState> {
    const next = structuredClone(state);
    this.stopAllClocks(next, this.now());
    next.drawOfferedBy = null;
    next.finished = true;
    next.gameOver = true;
    next.draw = true;
    next.winnerSeats = [];
    next.result = "1/2-1/2";
    next.endReason = "agreement";
    return {
      ok: true,
      state: next,
      events: [{ type: "draw-accept", seat }],
      finished: true,
      winnerSeats: [],
    };
  }

  private applyDrawDecline(seat: number, state: ChessState): EngineActionResult<ChessState> {
    const next = structuredClone(state);
    next.drawOfferedBy = null;
    return {
      ok: true,
      state: next,
      events: [{ type: "draw-decline", seat }],
      finished: false,
      winnerSeats: [],
    };
  }

  private evaluateMaterial(fen: string): { white: number; black: number } {
    const pieceValues: Record<string, number> = {
      p: 1, n: 3, b: 3, r: 5, q: 9,
      P: 1, N: 3, B: 3, R: 5, Q: 9,
    };
    let white = 0;
    let black = 0;
    const boardPart = fen.split(" ")[0] || "";
    for (const char of boardPart) {
      if (char >= "a" && char <= "z") {
        black += pieceValues[char] || 0;
      } else if (char >= "A" && char <= "Z") {
        white += pieceValues[char] || 0;
      }
    }
    return { white, black };
  }

  /**
   * Resolves a wall-clock deadline expiry (per-turn flag or global match deadline).
   */
  handleTimeout(kind: "turn" | "match", seat?: number): EngineActionResult<ChessState> {
    const state = this.state as ChessState;
    if (state.finished || state.paused) {
      return {
        ok: false,
        error: "Match is not in an active state",
        state,
        events: [],
        finished: state.finished,
        winnerSeats: state.winnerSeats,
      };
    }
    if (kind === "match") {
      const next = structuredClone(state);
      const now = this.now();
      this.stopAllClocks(next, now);
      const mat = this.evaluateMaterial(next.fen);
      const whiteSeat = next.players.find((p) => p.color === "w")?.seat ?? 0;
      const blackSeat = next.players.find((p) => p.color === "b")?.seat ?? 1;
      
      let winnerSeats: number[] = [];
      let resultStr: "1-0" | "0-1" | "1/2-1/2" = "1/2-1/2";
      if (mat.white > mat.black) {
        winnerSeats = [whiteSeat];
        resultStr = "1-0";
      } else if (mat.black > mat.white) {
        winnerSeats = [blackSeat];
        resultStr = "0-1";
      } else {
        // Material is tied: evaluate clock times
        const wClock = next.clocks?.[whiteSeat]?.remainingMs ?? 0;
        const bClock = next.clocks?.[blackSeat]?.remainingMs ?? 0;
        if (wClock > bClock) {
          winnerSeats = [whiteSeat];
          resultStr = "1-0";
        } else if (bClock > wClock) {
          winnerSeats = [blackSeat];
          resultStr = "0-1";
        } else {
          winnerSeats = [whiteSeat, blackSeat];
          resultStr = "1/2-1/2";
          next.draw = true;
        }
      }
      next.finished = true;
      next.gameOver = true;
      next.winnerSeats = winnerSeats;
      next.result = resultStr;
      next.endReason = "flag";
      this.updateState(next);
      return {
        ok: true,
        state: next,
        events: [{ type: "match-timeout", winnerSeats }],
        finished: true,
        winnerSeats,
      };
    }
    if (seat == null || seat !== state.currentSeat) {
      return {
        ok: false,
        error: "Stale clock deadline",
        state,
        events: [],
        finished: state.finished,
        winnerSeats: state.winnerSeats,
      };
    }
    const result = this.applyFlag(seat, state, this.now());
    if (result.ok) {
      this.updateState(result.state);
    }
    return result;
  }

  private applyFlag(seat: number, state: ChessState, now: number): EngineActionResult<ChessState> {
    const next = structuredClone(state);
    if (next.clocks) {
      this.finalizeClock(next, seat, now);
      if (next.clocks[seat]!.remainingMs > 0) {
        return {
          ok: false,
          error: "Not out of time yet",
          state,
          events: [],
          finished: state.finished,
          winnerSeats: state.winnerSeats,
        };
      }
      for (const clock of Object.values(next.clocks)) {
        clock.startedAtMs = null;
      }
    }
    next.finished = true;
    next.gameOver = true;
    next.winnerSeats = [seat === 0 ? 1 : 0];
    next.result = seat === 0 ? "0-1" : "1-0";
    next.endReason = "flag";
    return {
      ok: true,
      state: next,
      events: [{ type: "flag", seat }],
      finished: true,
      winnerSeats: next.winnerSeats,
    };
  }
}

export type ChessActionType = ChessAction["type"];
