import { packCarromTrajectory } from "@gaming-hub/shared";
import type { EngineActionResult, EngineEvent, EnginePlayer, RandomSource } from "../types";
import { MultiplayerGameEngine } from "../base/MultiplayerGameEngine";
import {
  BASE_LINE_Y,
  CARROM_MAX_SHOT_SPEED,
  type CarromState,
  type CarromAction,
  type CarromEngineOptions,
  type CarromEvent,
  type CarromCoin,
  type CarromPlayer,
  type CarromStriker,
  type CoinType,
} from "./types";
import {
  createInitialCoins,
  createInitialStriker,
  isValidStrikerPlacement,
  simulatePhysics,
  checkWinCondition,
  returnOneOwnCoin,
  placeCoinSafelyNearCenter,
} from "./physics";

export class CarromEngine extends MultiplayerGameEngine<CarromState, CarromAction> {
  readonly gameId = "carrom" as const;

  override resumeClocks(): void {
    const pausedAt = this.state.pausedAtMs;
    if (!this.state.paused || pausedAt == null) return;
    const elapsed = Math.max(0, this.now() - pausedAt);
    super.resumeClocks();
    if (this.state.turnStartedAt != null) this.state.turnStartedAt += elapsed;
    if (this.state.turnExpiresAt != null) this.state.turnExpiresAt += elapsed;
  }

  protected override applyBaseAction(
    action: import("../base/MultiplayerGameEngine").PlayerAction,
    seat: number,
    state: CarromState,
  ) {
    const result = super.applyBaseAction(action, seat, state);
    if (result?.ok && action.type === "resume") {
      const now = this.now();
      const turnDurationMs = this.turnTimerConfig?.turnDurationMs ?? 30_000;
      result.state.turnStartedAt = now;
      result.state.turnExpiresAt = now + turnDurationMs;
    }
    return result;
  }

  override serialize(): import("@gaming-hub/shared").JsonObject {
    return { ...super.serialize(), serverTimestamp: this.now() };
  }

  serializeForSync(includeTrajectory: boolean): import("@gaming-hub/shared").JsonObject {
    if (includeTrajectory && this.state.lastTrajectory) {
      return { ...this.serializeWithLiveTimers({ ...this.state, lastTrajectory: null }),
        serverTimestamp: this.now(), packedCarromTrajectory: packCarromTrajectory(this.state.lastTrajectory) } as unknown as import("@gaming-hub/shared").JsonObject;
    }
    if (includeTrajectory) return this.serialize();
    // Exclude the settled trajectory before cloning a metadata update, while
    // retaining it in engine state, recovery snapshots and historical replays.
    return {
      ...this.serializeWithLiveTimers({ ...this.state, lastTrajectory: null }),
      serverTimestamp: this.now(), trajectoryOmitted: true,
    } as unknown as import("@gaming-hub/shared").JsonObject;
  }

  private readonly turnDurationMs: number;

  constructor(players: EnginePlayer[], rng?: RandomSource, options?: CarromEngineOptions) {
    const turnTimer = options?.turnTimer ?? { turnDurationMs: 30000, warningThresholdMs: 10000 };
    const matchTimer = options?.matchTimer ?? { matchDurationMs: 600000, warningThresholdMs: 30000 };
    super(players, rng, {
      turnTimer,
      matchTimer,
      enableResign: options?.enableResign ?? true,
      enableDraw: options?.enableDraw ?? true,
      enablePause: options?.enablePause ?? true,
      enableRematch: options?.enableRematch ?? true,
      now: options?.now,
    });
    this.turnDurationMs = turnTimer.turnDurationMs;
    if (this.state.turnStartedAt != null) {
      this.state.turnExpiresAt = this.state.turnStartedAt + this.turnDurationMs;
    }
  }

  private getTurnDurationMs(state?: CarromState): number {
    return state?.turnTimerConfig?.turnDurationMs ?? this.turnDurationMs ?? 30000;
  }

  /**
   * Deterministic timeout winner resolution for Carrom:
   * 1. Player with highest authoritative score.
   * 2. If tied on score, player with more assigned coins pocketed.
   * 3. If tied, draw across leaders.
   */
  protected override resolveTimeoutWinner(state: CarromState): number[] {
    if (!state.players || state.players.length === 0) return [state.currentSeat];

    type PlayerScore = { seat: number; score: number; pocketedCoins: number };
    const ranks: PlayerScore[] = state.players.map((p) => {
      const myColor = p.color;
      const pocketedCoins = (state.coins || []).filter((c) => c.type === myColor && c.pocketed).length;
      return { seat: p.seat, score: p.score, pocketedCoins };
    });

    ranks.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return b.pocketedCoins - a.pocketedCoins;
    });

    const best = ranks[0];
    if (!best) return [0];
    const topTied = ranks.filter((r) => r.score === best.score && r.pocketedCoins === best.pocketedCoins);
    return topTied.map((r) => r.seat);
  }

  protected onTurnTimerExpired(seat: number, state: CarromState): EngineActionResult<CarromState> {
    const next = this.cloneState(state);
    const player = next.players.find(p => p.seat === seat);
    if (player) {
      player.fouls++;
      player.consecutiveFouls++;
    }

    const events: EngineEvent[] = [];

    // If player had a pending queen cover attempt and timed out, cover fails and queen returns
    if (next.queenState === "PENDING_COVER" && next.pendingQueenOwner === seat) {
      next.queenState = "ON_BOARD";
      next.pendingQueenOwner = null;
      if (player) {
        player.queenPocketed = false;
        player.queenCovered = false;
      }
      const queenCoin = next.coins.find((c) => c.type === "queen");
      if (queenCoin) {
        queenCoin.pocketed = false;
        queenCoin.pocketedBy = null;
        queenCoin.pocketedAtTurn = null;
        placeCoinSafelyNearCenter(queenCoin, next.coins);
      }
      events.push({ type: "queen-returned", seat, reason: "cover-timeout" });
    }

    // Turn timeout: cancel positioning, reset striker for next player, start turn timer.
    // Carrom matches never auto-forfeit; the turn simply passes to the opponent.
    const now = this.now();
    const nextSeat = seat === 0 ? 1 : 0;
    const nextPlayerId = this.players.find(p => p.seat === nextSeat)?.userId ?? `seat-${nextSeat}`;
    next.turnNumber++;
    next.currentSeat = nextSeat;
    next.currentTurnPlayerId = nextPlayerId;
    next.turnStartedAt = now;
    next.turnStartedAtMs = now;
    next.turnExpiresAt = now + this.getTurnDurationMs(next);
    next.isShotInProgress = false;
    next.strikerPlacementPhase = true;
    next.strikerPlacementSeat = nextSeat;
    next.striker = createInitialStriker(nextSeat);
    next.lastTrajectory = null;
    next.strikerAtShotStart = null;
    next.queenOnBoard = next.queenState === "ON_BOARD" && next.coins.some(c => !c.pocketed && c.type === "queen");

    events.push({ type: "turn-timeout", seat, nextSeat, turnNumber: next.turnNumber });

    return {
      ok: true,
      state: next,
      events,
      finished: false,
      winnerSeats: [],
    };
  }

  protected override initState(): CarromState {
    const state = super.initState();
    // Arm the server clock before the first shot, just like the displayed clock.
    state.turnStartedAtMs = state.turnStartedAt;
    state.matchStartedAtMs = state.turnStartedAt;
    return state;
  }

  protected getInitialSeat(): number {
    return 0;
  }

  protected initBaseState(): Omit<CarromState, keyof import("../base/MultiplayerGameEngine").BaseState> {
    const coins = createInitialCoins();
    const striker = createInitialStriker(0);
    const carromPlayers: CarromPlayer[] = this.players.map((p) => ({
      seat: p.seat,
      color: p.seat === 0 ? "white" : "black",
      score: 0,
      queenPocketed: false,
      queenCovered: false,
      fouls: 0,
      consecutiveFouls: 0,
    }));

    const now = this.now();
    const currentTurnPlayerId = this.players.find(p => p.seat === 0)?.userId ?? "seat-0";
    const turnStartedAt = now;
    const turnExpiresAt = now + this.getTurnDurationMs();

    return {
      coins,
      striker,
      players: carromPlayers,
      currentTurnPlayerId,
      turnStartedAt,
      turnExpiresAt,
      isShotInProgress: false,
      lastAction: null,
      lastActionSeat: null,
      lastActionAtMs: null,
      strikerAtShotStart: null,
      lastTrajectory: null,
      strikerPlacementPhase: true,
      strikerPlacementSeat: 0,
      foulThisTurn: false,
      queenOnBoard: true,
      queenState: "ON_BOARD",
      pendingQueenOwner: null,
    };
  }

  protected validateGameAction(action: CarromAction, seat: number, state: CarromState): string | null {
    if (state.finished) return "Game is finished";
    if (state.paused) return "Game is paused";

    switch (action.type) {
      case "place-striker": {
        if (state.currentSeat !== seat) return "Not your turn";
        if (state.isShotInProgress) return "Shot in progress";
        const now = this.now();
        if (state.turnExpiresAt && now > state.turnExpiresAt + 1000) return "Turn expired";
        if (typeof action.x !== "number" || !Number.isFinite(action.x)) return "Invalid x coordinate";
        if (!isValidStrikerPlacement(action.x, seat, state.coins)) return "Invalid striker placement position";
        return null;
      }

      case "strike": {
        if (state.currentSeat !== seat) return "Not your turn";
        if (state.isShotInProgress) return "Shot in progress";
        const now = this.now();
        if (state.turnExpiresAt && now > state.turnExpiresAt + 1000) return "Turn expired";
        if (state.striker.pocketed) return "Striker was pocketed, place again";
        if (!state.striker.placed && action.x === undefined) return "Place the striker first";
        if (
          typeof action.angle !== "number" ||
          !Number.isFinite(action.angle) ||
          typeof action.power !== "number" ||
          !Number.isFinite(action.power)
        ) {
          return "Invalid strike parameters";
        }
        if (action.power < 0 || action.power > 1) return "Power must be between 0 and 1";
        // Math.atan2 returns [-π, π]; after seat-1 flip it can reach [-2π, 2π]
        if (Math.abs(action.angle) > Math.PI * 2) return "Angle must be between -2π and 2π";
        if (action.x !== undefined && !isValidStrikerPlacement(action.x, seat, state.coins)) {
          return "Invalid striker placement position";
        }
        return null;
      }

      default:
        return "Unknown action for Carrom";
    }
  }

  protected applyGameAction(action: CarromAction, seat: number, state: CarromState): EngineActionResult<CarromState> {
    const now = this.now();
    const events: EngineEvent[] = [];

    switch (action.type) {
      case "place-striker":
        return this.applyPlaceStriker(action, seat, state, now, events);

      case "strike":
        return this.applyStrike(action, seat, state, now, events);

      default:
        return {
          ok: false,
          error: "Unknown action for Carrom",
          state,
          events: [],
          finished: state.finished,
          winnerSeats: state.winnerSeats,
        };
    }
  }

  private applyPlaceStriker(
    action: CarromAction & { type: "place-striker"; x: number },
    seat: number,
    state: CarromState,
    now: number,
    events: EngineEvent[],
  ): EngineActionResult<CarromState> {
    const next = this.cloneState(state);
    next.striker.x = action.x;
    // Player 0 places at bottom (y=507), Player 1 places at top (y=93)
    next.striker.y = seat === 0 ? BASE_LINE_Y : 93;
    next.striker.placed = true;
    next.striker.placedBy = seat;
    next.strikerPlacementPhase = false;
    next.lastAction = action;
    next.lastActionSeat = seat;
    next.lastActionAtMs = now;

    const player = next.players.find((p) => p.seat === seat);
    if (player) {
      player.consecutiveFouls = 0;
    }

    if (next.matchStartedAtMs === null) {
      next.matchStartedAtMs = now;
    }

    events.push({
      type: "striker-placed",
      seat,
      x: action.x,
      y: next.striker.y,
    });

    return {
      ok: true,
      state: next,
      events,
      finished: false,
      winnerSeats: [],
    };
  }

  private applyStrike(
    action: CarromAction & { type: "strike"; angle: number; power: number; x?: number },
    seat: number,
    state: CarromState,
    now: number,
    events: EngineEvent[],
  ): EngineActionResult<CarromState> {
    const next = this.cloneState(state);
    const player = next.players.find((p) => p.seat === seat)!;

    next.isShotInProgress = true;

    if (action.x !== undefined) {
      next.striker.x = action.x;
    }
    next.striker.y = seat === 0 ? BASE_LINE_Y : 93;
    next.strikerAtShotStart = { ...next.striker };

    const speed = action.power * CARROM_MAX_SHOT_SPEED;
    const initialVx = Math.cos(action.angle) * speed;
    const initialVy = Math.sin(action.angle) * speed;
    next.striker.vx = initialVx;
    next.striker.vy = initialVy;
    next.striker.placed = true;
    next.strikerPlacementPhase = false;

    // 600 steps = 10 s of simulated physics — fully settles all realistic shots
    const { pocketedCoins, pocketedStriker, events: physicsEvents, keyframes } = simulatePhysics(
      next.coins,
      next.striker,
      1 / 60,
      600,
    );

    next.lastTrajectory = keyframes;

    events.push({
      type: "carrom:shot-start",
      shotId: now,
      shooterId: `seat-${seat}`,
      shooterSeat: seat,
      serverTimestamp: now,
      strikerStartWorld: next.strikerAtShotStart,
      strikerVelocityWorld: { vx: initialVx, vy: initialVy },
      shotPower: action.power,
      shotDirectionWorld: action.angle,
    });

    events.push({
      type: "shot-trajectory",
      shotId: now,
      shooterSeat: seat,
      keyframes,
      pocketEvents: physicsEvents.filter((e) => e.type === "coin-pocketed" || e.type === "striker-pocketed"),
    });

    for (const physicsEvent of physicsEvents) {
      events.push({ ...physicsEvent, seat });
    }

    if (player) {
      player.consecutiveFouls = 0;
    }

    if (next.matchStartedAtMs === null) {
      next.matchStartedAtMs = now;
    }

    let foul = pocketedStriker;
    let earnedExtraTurn = false;
    let queenPocketed = false;
    let queenCovered = false;
    let queenReturned = false;

    // Reset striker after shot
    next.striker.placed = false;
    next.striker.pocketed = false;
    next.striker.vx = 0;
    next.striker.vy = 0;

    const playerColor: CoinType = seat === 0 ? "white" : "black";

    const queenPocketedThisShot = pocketedCoins.some((c) => c.type === "queen");
    const ownCoinPocketedThisShot = pocketedCoins.some((c) => c.type === playerColor);

    if (foul) {
      player.fouls++;
      events.push({ type: "foul", seat, reason: "striker-pocketed" });
      const returned = returnOneOwnCoin(next.coins, seat);
      if (returned) {
        events.push({ type: "coin-returned", seat, coinId: returned.id, coinType: returned.type });
      }

      // If queen was in pending cover or pocketed this shot, foul cancels it and queen returns to center
      if (next.queenState === "PENDING_COVER" || queenPocketedThisShot) {
        next.queenState = "ON_BOARD";
        next.pendingQueenOwner = null;
        player.queenPocketed = false;
        player.queenCovered = false;
        const qc = next.coins.find((c) => c.type === "queen");
        if (qc) {
          qc.pocketed = false;
          qc.pocketedBy = null;
          qc.pocketedAtTurn = null;
          placeCoinSafelyNearCenter(qc, next.coins);
          queenReturned = true;
          events.push({ type: "queen-returned", seat, reason: "foul" });
        }
      }
      earnedExtraTurn = false;
    } else if (queenPocketedThisShot && ownCoinPocketedThisShot) {
      // 1. Immediate cover: Queen + own coin in the same shot
      next.queenState = "COVERED";
      next.pendingQueenOwner = null;
      player.queenPocketed = true;
      player.queenCovered = true;
      queenPocketed = true;
      queenCovered = true;
      const queenCoin = next.coins.find((c) => c.type === "queen");
      if (queenCoin) {
        queenCoin.pocketed = true;
        queenCoin.pocketedBy = seat;
        queenCoin.pocketedAtTurn = next.turnNumber;
      }
      events.push({ type: "queen-pocketed", seat });
      events.push({ type: "queen-covered", seat });
      earnedExtraTurn = true;
    } else if (queenPocketedThisShot && !ownCoinPocketedThisShot) {
      // 2. Queen captured alone: enters PENDING_COVER (remains off-board, same player gets follow-up cover shot)
      next.queenState = "PENDING_COVER";
      next.pendingQueenOwner = seat;
      player.queenPocketed = true;
      player.queenCovered = false;
      queenPocketed = true;
      queenCovered = false;
      const queenCoin = next.coins.find((c) => c.type === "queen");
      if (queenCoin) {
        queenCoin.pocketed = true;
        queenCoin.pocketedBy = seat;
        queenCoin.pocketedAtTurn = next.turnNumber;
      }
      events.push({ type: "queen-pocketed", seat });
      events.push({ type: "queen-pending-cover", seat });
      earnedExtraTurn = true;
    } else if (
      next.queenState === "PENDING_COVER" &&
      next.pendingQueenOwner === seat &&
      ownCoinPocketedThisShot
    ) {
      // 3. Cover completed on follow-up shot
      next.queenState = "COVERED";
      next.pendingQueenOwner = null;
      player.queenPocketed = true;
      player.queenCovered = true;
      queenPocketed = true;
      queenCovered = true;
      const queenCoin = next.coins.find((c) => c.type === "queen");
      if (queenCoin) {
        queenCoin.pocketed = true;
        queenCoin.pocketedBy = seat;
        queenCoin.pocketedAtTurn = next.turnNumber;
      }
      events.push({ type: "queen-covered", seat });
      earnedExtraTurn = true;
    } else if (
      next.queenState === "PENDING_COVER" &&
      next.pendingQueenOwner === seat
    ) {
      // 4. Cover attempt failed on follow-up shot (no own coin pocketed)
      next.queenState = "ON_BOARD";
      next.pendingQueenOwner = null;
      player.queenPocketed = false;
      player.queenCovered = false;
      queenReturned = true;
      const queenCoin = next.coins.find((c) => c.type === "queen");
      if (queenCoin) {
        queenCoin.pocketed = false;
        queenCoin.pocketedBy = null;
        queenCoin.pocketedAtTurn = null;
        placeCoinSafelyNearCenter(queenCoin, next.coins);
      }
      events.push({ type: "queen-returned", seat, reason: "cover-failed" });
      earnedExtraTurn = false;
    } else if (ownCoinPocketedThisShot) {
      // 5. Normal own coin pocketed
      earnedExtraTurn = true;
    } else {
      // 6. Normal miss / opponent coin only
      earnedExtraTurn = false;
    }

    // Prevent clearing the last own coin while the Queen is still uncovered on the board:
    // return 1 own coin to center so the player still has a coin available to cover the Queen.
    if (next.queenState === "ON_BOARD") {
      for (const p of next.players) {
        const remaining = next.coins.filter((c) => !c.pocketed && c.type === p.color).length;
        if (remaining === 0) {
          const returned = returnOneOwnCoin(next.coins, p.seat);
          if (returned) {
            events.push({
              type: "coin-returned",
              seat: p.seat,
              coinId: returned.id,
              coinType: returned.type,
              reason: "queen-must-be-covered",
            });
            if (p.seat === seat) earnedExtraTurn = false;
          }
        }
      }
    }

    // Reconcile scores strictly from authoritative pocketed coins on the board so
    // striker fouls + multi-coin shots can never desync player.score from the table.
    for (const p of next.players) {
      p.score = Math.min(9, next.coins.filter((c) => c.type === p.color && c.pocketed).length);
    }

    for (const coin of pocketedCoins) {
      if (coin.type === "queen") continue;
      coin.pocketedBy = seat;
      coin.pocketedAtTurn = next.turnNumber;
      events.push({
        type: "coin-scored",
        seat,
        coinId: coin.id,
        coinType: coin.type,
        points: coin.type === playerColor ? 1 : 0,
      });
    }

    next.turnNumber++;
    next.foulThisTurn = foul;
    next.queenOnBoard = next.queenState === "ON_BOARD" && next.coins.some((c) => !c.pocketed && c.type === "queen");
    next.lastAction = action;
    next.lastActionSeat = seat;
    next.lastActionAtMs = now;

    const winCheck = checkWinCondition(next.coins, next.players);
    if (winCheck.winner !== null) {
      next.finished = true;
      next.gameOver = true;
      next.winnerSeats = [winCheck.winner];
      next.endReason = "win";
      next.turnStartedAt = null;
      next.turnExpiresAt = null;
      next.turnStartedAtMs = null;
      next.isShotInProgress = false;
      events.push({ type: "win", seat: winCheck.winner, score: next.players[winCheck.winner].score });
    } else if (winCheck.isDraw) {
      next.finished = true;
      next.gameOver = true;
      next.winnerSeats = [];
      next.endReason = "draw";
      next.turnStartedAt = null;
      next.turnExpiresAt = null;
      next.turnStartedAtMs = null;
      next.isShotInProgress = false;
      events.push({ type: "draw", reason: "all-coins-pocketed" });
    } else {
      const opponentSeat = seat === 0 ? 1 : 0;
      const nextSeat = (earnedExtraTurn && !foul) ? seat : opponentSeat;
      const playerColor = seat === 0 ? "white" : "black";
      const ownCoinPocketed = pocketedCoins.some((c) => c.type === playerColor);
      const queenPocketedThisShot = pocketedCoins.some((c) => c.type === "queen");

      const turnReason = foul
        ? "STRIKER_FOUL"
        : (queenPocketedThisShot && ownCoinPocketedThisShot) || (queenCovered)
          ? "QUEEN_COVERED"
          : (queenPocketedThisShot && !ownCoinPocketedThisShot)
            ? "QUEEN_PENDING_COVER"
            : (queenReturned)
              ? "QUEEN_COVER_FAILED"
              : earnedExtraTurn
                ? "OWN_COIN"
                : pocketedCoins.some((c) => c.type !== playerColor && c.type !== "queen")
                  ? "OPPONENT_COIN"
                  : "NOTHING_POCKETED";

      const nextPlayerId = this.players.find((p) => p.seat === nextSeat)?.userId ?? `seat-${nextSeat}`;

      next.currentSeat = nextSeat;
      next.currentTurnPlayerId = nextPlayerId;
      next.turnStartedAt = now;
      next.turnStartedAtMs = now;
      next.turnExpiresAt = now + this.getTurnDurationMs(next);
      next.isShotInProgress = false;
      next.strikerPlacementPhase = true;
      next.strikerPlacementSeat = nextSeat;
      next.striker = createInitialStriker(nextSeat);

      events.push({
        type: "turn-change",
        shotId: now,
        stateVersion: next.turnNumber,
        previousSeat: seat,
        currentSeat: nextSeat,
        currentTurnPlayerId: nextPlayerId,
        turnNumber: next.turnNumber,
        turnStartedAt: next.turnStartedAt,
        turnExpiresAt: next.turnExpiresAt,
        earnedExtraTurn,
        reason: turnReason,
        foul,
        queenState: next.queenState,
        queenCovered: !!player.queenCovered,
      });

      if (foul) {
        events.push({ type: "foul-turn-end", seat, nextSeat, turnNumber: next.turnNumber, earnedExtraTurn: false });
      } else {
        events.push({ type: "turn-end", seat, nextSeat, turnNumber: next.turnNumber, earnedExtraTurn });
      }
    }

    events.push({
      type: "carrom:shot-result",
      shotId: now,
      stateVersion: next.turnNumber,
      finalStrikerWorld: { ...next.striker },
      finalCoinsWorld: next.coins.map((c) => ({ ...c })),
      pocketedCoinIds: pocketedCoins.map((c) => c.id),
      pocketEvents: physicsEvents.filter((e) => e.type === "coin-pocketed" || e.type === "striker-pocketed"),
      turnPlayerId: `seat-${next.currentSeat}`,
      currentTurnPlayerId: next.currentTurnPlayerId,
      turnNumber: next.turnNumber,
      turnStartedAt: next.turnStartedAt,
      turnExpiresAt: next.turnExpiresAt,
    });

    return {
      ok: true,
      state: next,
      events,
      finished: next.finished,
      winnerSeats: next.winnerSeats,
    };
  }
}

export type CarromActionType = CarromAction["type"];
