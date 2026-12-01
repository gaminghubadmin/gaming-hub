import type { EngineActionResult, EngineEvent, EnginePlayer, RandomSource } from "../types";
import { MultiplayerGameEngine } from "../base/MultiplayerGameEngine";
import type { BaseState, PlayerAction } from "../base/MultiplayerGameEngine";
import {
  COUNTDOWN_MS,
  COMBO_THRESHOLD,
  COMBO_WINDOW_MS,
  FIELD_HEIGHT,
  FIELD_WIDTH,
  GRAVITY,
  MATCH_DURATION_MS,
  MAX_LIVES,
  SLICE_TIME_TOLERANCE_MS,
  SLICE_TOLERANCE_PX,
} from "./types";
import type {
  BladeSweep,
  FruitNinjaAction,
  FruitNinjaEngineOptions,
  FruitNinjaPlayer,
  FruitNinjaState,
  SpawnEntry,
  Target,
  TargetType,
} from "./types";

const FRUIT_POINTS: Record<TargetType, number> = {
  apple: 10,
  banana: 10,
  orange: 10,
  pear: 10,
  bomb: 0,
  life: 0,
};

const FRUIT_TYPES: readonly TargetType[] = ["apple", "banana", "orange", "pear"];

/**
 * Server-authoritative Fruit Ninja engine.
 *
 * All gameplay lives here: the 3s countdown, the 60s match clock, target
 * spawning and ballistic physics, blade-sweep slice validation, per-player
 * scores/lives/combos, miss handling and elimination. Clients only send blade
 * input (`slice-begin` / `slice-move` / `slice-end` with server-clock stamps);
 * the engine never trusts client scores or fruit coordinates.
 */
export class FruitNinjaEngine extends MultiplayerGameEngine<FruitNinjaState, FruitNinjaAction> {
  readonly gameId = "fruit-ninja" as const;

  constructor(players: EnginePlayer[], rng?: RandomSource, options?: FruitNinjaEngineOptions) {
    super(players, rng, {
      turnTimer: undefined, // Realtime game: no per-turn flag.
      matchTimer: options?.matchTimer ?? { matchDurationMs: MATCH_DURATION_MS, warningThresholdMs: 10000 },
      enableResign: options?.enableResign ?? true,
      enableDraw: false,
      enablePause: false,
      enableRematch: options?.enableRematch ?? true,
      now: options?.now,
    });
  }

  protected getInitialSeat(): number {
    return 0;
  }

  protected initBaseState(): Omit<FruitNinjaState, keyof BaseState> {
    const players: FruitNinjaPlayer[] = this.players.map((p) => ({
      seat: p.seat,
      name: `Player ${p.seat + 1}`,
      score: 0,
      lives: MAX_LIVES,
      combos: 0,
      longestCombo: 0,
      slicedCount: 0,
      missedCount: 0,
      bombsHit: 0,
      connected: true,
      eliminated: false,
    }));

    const matchDurationMs = this.matchTimerConfig?.matchDurationMs ?? MATCH_DURATION_MS;

    return {
      players,
      phase: "waiting",
      serverTimeMs: this.now(),
      matchRemainingMs: matchDurationMs,
      countdownEndsAtMs: null,
      targets: [],
      spawnQueue: [],
      nextTargetId: 1,
      lastWaveAtMs: null,
      blades: {},
      nextBladeId: 1,
      scores: players.map(() => 0),
      lastSliceAtMs: players.map(() => 0),
      winnerSeat: null,
    };
  }

  // ─── Clock ─────────────────────────────────────────────────────────────────

  /**
   * Do not start the play clock before the 3-second countdown completes;
   * `tick()` anchors `matchStartedAtMs` when transitioning into `"playing"`.
   */
  override startMatchClock(): void {
    const state = this.state;
    if (!state.finished && state.phase === "playing" && state.matchStartedAtMs === null) {
      this.startMatchTimer(state);
    }
  }

  override resumeClocks(): void {
    const pausedAt = this.state.pausedAtMs;
    if (!this.state.paused || pausedAt == null) return;
    const now = this.now();
    const elapsed = Math.max(0, now - pausedAt);
    super.resumeClocks();
    this.state.serverTimeMs = now;
    if (this.state.countdownEndsAtMs != null) this.state.countdownEndsAtMs += elapsed;
    if (this.state.lastWaveAtMs != null) this.state.lastWaveAtMs += elapsed;
    for (const tg of this.state.targets) {
      tg.spawnTime += elapsed;
      tg.expiresAt += elapsed;
    }
    for (const q of this.state.spawnQueue) {
      q.spawnTime += elapsed;
    }
  }

  /**
   * Deadline accounts for the countdown phase so MatchManager's clock check
   * never ends the match 3 seconds early while the HUD still has time left.
   */
  override get currentMatchDeadline(): number | null {
    const state = this.state;
    if (!state.matchTimerConfig || state.finished || state.paused) return null;
    if (state.phase === "playing") {
      if (state.matchStartedAtMs === null) state.matchStartedAtMs = this.now();
      return state.matchStartedAtMs + state.matchTimerConfig.matchDurationMs;
    }
    const playStart = state.countdownEndsAtMs ?? (this.now() + COUNTDOWN_MS);
    return playStart + state.matchTimerConfig.matchDurationMs;
  }

  override serialize(): import("@gaming-hub/shared").JsonObject {
    const copy = this.serializeWithLiveTimers(this.state) as unknown as FruitNinjaState;
    copy.serverTimeMs = this.now();
    if (copy.phase !== "playing" && !copy.finished) {
      copy.matchRemainingMs = copy.matchTimerConfig?.matchDurationMs ?? MATCH_DURATION_MS;
    }
    return copy as unknown as import("@gaming-hub/shared").JsonObject;
  }

  /** Resolve the match when the clock expires: higher score wins, tie = draw. */
  protected override onMatchTimerExpired(state: FruitNinjaState): EngineActionResult<FruitNinjaState> {
    return this.resolveByTimer(this.cloneState(state));
  }

  private resolveByTimer(state: FruitNinjaState): EngineActionResult<FruitNinjaState> {
    const winnerSeats = this.resolveTimeoutWinner(state);

    state.finished = true;
    state.gameOver = true;
    state.phase = "finished";
    state.endReason = "timer_expired";
    state.winnerSeat = winnerSeats[0] ?? null;
    state.winnerSeats = winnerSeats;
    state.turnStartedAtMs = null;
    state.matchStartedAtMs = null;

    return {
      ok: true,
      state,
      events: [{ type: "match-timeout", winnerSeats, endReason: "timer_expired" }],
      finished: true,
      winnerSeats,
    };
  }

  // ─── Physics tick (driven by the MatchManager loop, ~60Hz) ─────────────────

  tick(): EngineActionResult<FruitNinjaState> {
    const now = this.now();
    const state = this.state as FruitNinjaState;

    if (state.finished || state.paused) {
      return { ok: true, state, events: [], finished: state.finished, winnerSeats: state.winnerSeats ?? [] };
    }

    const events: EngineEvent[] = [];
    let next: FruitNinjaState;

    if (state.phase === "waiting") {
      next = this.cloneState(state);
      next.phase = "countdown";
      next.countdownEndsAtMs = now + COUNTDOWN_MS;
      events.push({ type: "countdown-start", durationMs: COUNTDOWN_MS, countdownEndsAtMs: next.countdownEndsAtMs });
    } else if (state.phase === "countdown") {
      if (now < (state.countdownEndsAtMs ?? Infinity)) {
        next = state;
      } else {
        const durationMs = state.matchTimerConfig?.matchDurationMs ?? MATCH_DURATION_MS;
        next = this.cloneState(state);
        next.phase = "playing";
        next.countdownEndsAtMs = null;
        next.matchStartedAtMs = now;
        next.matchRemainingMs = durationMs;
        events.push({ type: "match-start", matchDurationMs: durationMs, matchStartedAtMs: now });
      }
    } else {
      next = this.cloneState(state);
      const durationMs = next.matchTimerConfig?.matchDurationMs ?? MATCH_DURATION_MS;
      const startMs = next.matchStartedAtMs ?? now;
      const deadline = startMs + durationMs;
      next.matchRemainingMs = Math.max(0, deadline - now);
      if (now >= deadline) {
        const result = this.resolveByTimer(next);
        this.writeState(result.state);
        return { ok: true, state: result.state, events: result.events, finished: true, winnerSeats: result.winnerSeats };
      }

      this.processSpawns(next, now, events);
      this.spawnDueTargets(next, now, events);
      this.integrateTargets(next, now);

      const finished = this.processExpiry(next, now, events);
      if (finished) {
        this.writeState(next);
        return { ok: true, state: next, events, finished: true, winnerSeats: next.winnerSeats ?? [] };
      }
    }

    this.writeState(next);
    return { ok: true, state: next, events, finished: next.finished ?? false, winnerSeats: next.winnerSeats ?? [] };
  }

  private writeState(next: FruitNinjaState): void {
    (this as unknown as { _state: FruitNinjaState })._state = next;
  }

  // ─── Spawning ──────────────────────────────────────────────────────────────

  private processSpawns(state: FruitNinjaState, now: number, events: EngineEvent[]): void {
    const leading = Math.max(state.scores[0] ?? 0, state.scores[1] ?? 0);

    // Dynamic difficulty driven by the leading score (controlled curve).
    const delay = Math.max(950, 1600 - leading * 2.2);
    if (state.lastWaveAtMs !== null && now - state.lastWaveAtMs < delay) return;
    state.lastWaveAtMs = now;

    // Enforce max active targets limit of 5 (only targets still live for at least one seat)
    const activeTargets = state.targets.filter((t) =>
      this.players.some((p) => !t.slicedBy.includes(p.seat) && !t.missedBy.includes(p.seat)),
    ).length;
    const maxActive = 5;
    // Also guard total tracked targets so simultaneous slices never exceed the cap
    const currentActive = Math.max(activeTargets, state.targets.length) + state.spawnQueue.length;
    if (currentActive >= maxActive) return;

    let maxWaveFruits = 1;
    if (leading >= 150) {
      maxWaveFruits = 3;
    } else if (leading >= 60) {
      maxWaveFruits = 2;
    }
    const minWaveFruits = Math.max(1, maxWaveFruits - 1);
    const availableSlots = Math.max(0, maxActive - currentActive);
    const count = Math.min(availableSlots, this.randomInt(minWaveFruits, maxWaveFruits));

    for (let i = 0; i < count; i++) {
      state.spawnQueue.push({ type: this.pickTargetType(), spawnTime: now + i * 220 });
    }
  }

  private pickTargetType(): TargetType {
    const roll = this.random();
    if (roll < 0.15) return "bomb";
    if (roll < 0.2) return "life";
    return FRUIT_TYPES[this.randomInt(0, FRUIT_TYPES.length - 1)] as TargetType;
  }

  private spawnDueTargets(state: FruitNinjaState, now: number, events: EngineEvent[]): void {
    const due: SpawnEntry[] = [];
    const pending: SpawnEntry[] = [];
    for (const entry of state.spawnQueue) {
      if (entry.spawnTime <= now) due.push(entry);
      else pending.push(entry);
    }
    state.spawnQueue = pending;
    for (const entry of due) {
      this.createTarget(state, entry, events);
    }
  }

  private createTarget(state: FruitNinjaState, entry: SpawnEntry, events: EngineEvent[]): void {
    const leading = Math.max(state.scores[0] ?? 0, state.scores[1] ?? 0);
    // Higher leading scores launch slightly flatter, faster arcs while still peaking visibly inside the arena
    const heightTighten = Math.min(45, Math.floor(leading / 10));

    const x = this.randomInt(100, FIELD_WIDTH - 100);
    const y = FIELD_HEIGHT + 40;
    const targetX = FIELD_WIDTH / 2 + this.randomInt(-160, 160);
    const minApexY = 95 + Math.floor(heightTighten * 0.5);
    const maxApexY = 195 + heightTighten;
    const targetApexY = this.randomInt(minApexY, maxApexY);
    const riseDistance = y - targetApexY;

    // Exact upward velocity to peak at targetApexY under GRAVITY
    const vy = -Math.sqrt(2 * GRAVITY * riseDistance);
    const timeToApexS = Math.abs(vy) / GRAVITY;
    const fullArcS = timeToApexS * 2;
    const vx = (targetX - x) / fullArcS;

    // Expire only after the target has fallen cleanly past the bottom edge (y > FIELD_HEIGHT + 100)
    const fallPastBottomS = fullArcS + 0.14;

    const target: Target = {
      id: state.nextTargetId++,
      type: entry.type,
      x,
      y,
      vx,
      vy,
      rotation: 0,
      spin: this.randomInt(-160, 160),
      spawnTime: entry.spawnTime,
      expiresAt: entry.spawnTime + Math.round(fallPastBottomS * 1000),
      slicedBy: [],
      missedBy: [],
      points: FRUIT_POINTS[entry.type],
      originX: x,
      originY: y,
      originVy: vy,
    };

    state.targets.push(target);
    events.push({ type: "target-spawn", targetId: target.id, target });
  }

  // ─── Ballistics & expiry ───────────────────────────────────────────────────

  private integrateTargets(state: FruitNinjaState, now: number): void {
    for (const tg of state.targets) {
      tg.originX ??= tg.x;
      tg.originY ??= tg.y;
      tg.originVy ??= tg.vy;
      const pos = this.positionAt(tg, now);
      tg.x = pos.x;
      tg.y = pos.y;
      tg.vy = tg.originVy + GRAVITY * Math.max(0, now - tg.spawnTime) / 1000;
      tg.rotation = tg.spin * Math.max(0, now - tg.spawnTime) / 1000;
    }
  }

  /** Immutable launch coordinates also validate delayed blade samples. */
  private positionAt(tg: Target, tMs: number): { x: number; y: number } {
    const dt = Math.max(0, tMs - tg.spawnTime) / 1000;
    return {
      x: (tg.originX ?? tg.x) + tg.vx * dt,
      y: (tg.originY ?? tg.y) + (tg.originVy ?? tg.vy) * dt + 0.5 * GRAVITY * dt * dt,
    };
  }

  /** Expire out-of-reach targets; returns true when a player was eliminated. */
  private processExpiry(state: FruitNinjaState, now: number, events: EngineEvent[]): boolean {
    const remaining: Target[] = [];

    for (const tg of state.targets) {
      // Once every seat has already sliced or missed this target, remove it on the next tick
      // so it frees up active spawn slots (clients already received the slice broadcast).
      const allResolved = this.players.every(
        (p) => tg.slicedBy.includes(p.seat) || tg.missedBy.includes(p.seat),
      );
      if (allResolved) {
        events.push({ type: "target-expired", targetId: tg.id });
        continue;
      }

      const expired = now >= tg.expiresAt || tg.y > FIELD_HEIGHT + 100;
      if (!expired) {
        remaining.push(tg);
        continue;
      }

      const penalize = tg.type !== "bomb" && tg.type !== "life";
      for (const player of this.players) {
        const seat = player.seat;
        if (tg.slicedBy.includes(seat) || tg.missedBy.includes(seat)) continue;
        tg.missedBy.push(seat);

        if (!penalize) continue;

        const p = state.players.find((pl) => pl.seat === seat);
        if (!p) continue;
        p.lives = Math.max(0, p.lives - 1);
        p.missedCount = (p.missedCount ?? 0) + 1;
        p.combos = 0;
        events.push({ type: "target-missed", targetId: tg.id, seat, livesRemaining: p.lives });

        if (p.lives === 0) {
          p.eliminated = true;
          events.push({ type: "player-eliminated", seat });
        }
      }

      events.push({ type: "target-expired", targetId: tg.id });
    }

    state.targets = remaining;
    if (state.players.some(p => p.eliminated)) {
      const survivors = state.players.filter(p => !p.eliminated);
      const winnerSeats = survivors.length === 1 ? [survivors[0]!.seat] : [];
      state.finished = true;
      state.gameOver = true;
      state.phase = "finished";
      state.endReason = "player_eliminated";
      state.winnerSeat = winnerSeats[0] ?? null;
      state.winnerSeats = winnerSeats;
      state.turnStartedAtMs = null;
      state.matchStartedAtMs = null;
      return true;
    }
    return false;
  }

  // ─── Actions (blade input) ─────────────────────────────────────────────────

  protected override applyBaseAction(
    action: PlayerAction,
    seat: number,
    state: FruitNinjaState,
  ): EngineActionResult<FruitNinjaState> | null {
    if (action.type === "resign") {
      const next = this.cloneState(state);
      const winnerSeat = this.players.find((p) => p.seat !== seat)?.seat ?? (seat === 0 ? 1 : 0);
      next.finished = true;
      next.gameOver = true;
      next.phase = "finished";
      next.endReason = "resignation";
      next.winnerSeat = winnerSeat;
      next.winnerSeats = [winnerSeat];
      next.turnStartedAtMs = null;
      next.matchStartedAtMs = null;
      return {
        ok: true,
        state: next,
        events: [{ type: "resign", seat, winner: winnerSeat, winnerSeats: [winnerSeat] }],
        finished: true,
        winnerSeats: [winnerSeat],
      };
    }
    return super.applyBaseAction(action, seat, state);
  }

  protected validateGameAction(action: FruitNinjaAction, seat: number, state: FruitNinjaState): string | null {
    if (state.finished) return "The match is finished";
    switch (action.type) {
      case "slice-fruit":
      case "miss-fruit":
      case "bomb-hit":
        return "Client outcomes are not accepted; send blade input";

      case "slice-begin":
      case "slice-move":
      case "slice-end": {
        if (state.phase !== "playing") return "The match is not in progress";
        if (!Number.isFinite(action.x) || !Number.isFinite(action.y) || !Number.isFinite(action.time)) {
          return "Malformed slice input";
        }
        if (Math.abs(action.x) > FIELD_WIDTH * 2 || Math.abs(action.y) > FIELD_HEIGHT * 2) {
          return "Slice is out of bounds";
        }
        const t = action.time;
        const now = this.now();
        if (t < now - SLICE_TIME_TOLERANCE_MS || t > now + 2000) {
          return "Slice timestamp is out of range";
        }
        return null;
      }
      default:
        return "Unknown action";
    }
  }

  protected applyGameAction(action: FruitNinjaAction, seat: number, state: FruitNinjaState): EngineActionResult<FruitNinjaState> {
    const now = this.now();
    const next = this.cloneState(state);
    const events: EngineEvent[] = [];

    const reject = (error: string): EngineActionResult<FruitNinjaState> => ({
      ok: false,
      error,
      state: next,
      events: [],
      finished: next.finished,
      winnerSeats: next.winnerSeats ?? [],
    });

    switch (action.type) {
      case "slice-begin": {
        // A previous un-ended sweep is finalized (safety net for dropped ends).
        if (next.blades[seat]) {
          this.finalizeBlade(next, seat, events, now);
          delete next.blades[seat];
          if (next.finished) break;
        }
        next.blades[seat] = {
          id: next.nextBladeId++,
          seat,
          points: [{ x: action.x, y: action.y, t: action.time }],
        };
        break;
      }

      case "slice-move": {
        const blade = next.blades[seat];
        if (!blade) return reject("No active slice");
        const last = blade.points[blade.points.length - 1];
        if (action.time < last.t) return reject("Slice timestamp out of order");
        if (blade.points.length >= 512) break;
        const dx = action.x - last.x;
        const dy = action.y - last.y;
        if (dx * dx + dy * dy >= 4) {
          blade.points.push({ x: action.x, y: action.y, t: action.time });
          this.finalizeBlade(next, seat, events, now);
          // Completed segments are already checked. Retain the endpoint for
          // the next segment instead of broadcasting an ever-growing trail.
          blade.points = [blade.points[blade.points.length - 1]!];
        }
        break;
      }

      case "slice-end": {
        const blade = next.blades[seat];
        if (!blade) return reject("No active slice");
        const last = blade.points[blade.points.length - 1];
        if (action.time < last.t) return reject("Slice timestamp out of order");
        blade.points.push({ x: action.x, y: action.y, t: action.time });
        this.finalizeBlade(next, seat, events, now);
        delete next.blades[seat];
        break;
      }

      default:
        return reject("Unknown action");
    }

    return { ok: true, state: next, events, finished: next.finished, winnerSeats: next.winnerSeats ?? [] };
  }

  /**
   * Score a completed blade sweep against every candidate target using the
   * target's deterministic trajectory. A bomb ends the match instantly.
   */
  private finalizeBlade(state: FruitNinjaState, seat: number, events: EngineEvent[], now: number): void {
    const blade: BladeSweep | undefined = state.blades[seat];
    if (!blade || blade.points.length === 0) return;
    const endT = blade.points[blade.points.length - 1].t;

    for (const tg of state.targets) {
      if (tg.slicedBy.includes(seat) || tg.missedBy.includes(seat)) continue;
      if (tg.spawnTime > endT) continue;

      let hit = false;
      for (let i = 0; i < blade.points.length; i++) {
        const p = blade.points[i]!;
        const previous = blade.points[Math.max(0, i - 1)]!;
        // Sample the swept segment so a quick swipe cannot jump over a fruit.
        const steps = Math.min(128, Math.max(1, Math.ceil(Math.hypot(p.x - previous.x, p.y - previous.y) / 12)));
        for (let step = 0; step <= steps; step++) {
          const u = step / steps;
          const t = previous.t + (p.t - previous.t) * u;
          if (t < tg.spawnTime || t > tg.expiresAt) continue;
          const pos = this.positionAt(tg, t);
          const dx = previous.x + (p.x - previous.x) * u - pos.x;
          const dy = previous.y + (p.y - previous.y) * u - pos.y;
          const rr = this.targetRadius(tg.type) + SLICE_TOLERANCE_PX;
          if (dx * dx + dy * dy <= rr * rr) { hit = true; break; }
        }
        if (hit) break;
      }
      if (!hit) continue;

      if (tg.type === "bomb") {
        tg.slicedBy.push(seat);
        const bombed = state.players.find((p) => p.seat === seat);
        if (bombed) {
          bombed.bombsHit = (bombed.bombsHit ?? 0) + 1;
          bombed.eliminated = true;
        }
        const winnerSeat = this.players.find((p) => p.seat !== seat)?.seat ?? (seat === 0 ? 1 : 0);
        state.finished = true;
        state.gameOver = true;
        state.phase = "finished";
        state.endReason = "bomb_elimination";
        state.winnerSeat = winnerSeat;
        state.winnerSeats = [winnerSeat];
        state.turnStartedAtMs = null;
        state.matchStartedAtMs = null;
        events.push({ type: "bomb-hit", targetId: tg.id, seat, winnerSeat });
        events.push({ type: "target-expired", targetId: tg.id });
        return;
      }

      tg.slicedBy.push(seat);

      const player = state.players.find((p) => p.seat === seat);
      if (!player) continue;

      if (tg.type === "life") {
        player.lives = Math.min(MAX_LIVES, player.lives + 1);
        events.push({ type: "life-gained", targetId: tg.id, seat, livesRemaining: player.lives });
        continue;
      }

      state.scores[seat] = (state.scores[seat] ?? 0) + tg.points;
      player.score = state.scores[seat];
      player.slicedCount = (player.slicedCount ?? 0) + 1;

      const prev = state.lastSliceAtMs[seat] ?? 0;
      player.combos = endT - prev <= COMBO_WINDOW_MS ? (player.combos ?? 0) + 1 : 1;
      player.longestCombo = Math.max(player.longestCombo, player.combos);
      state.lastSliceAtMs[seat] = endT;

      events.push({
        type: "fruit-sliced",
        targetId: tg.id,
        seat,
        points: tg.points,
        score: state.scores[seat],
        combo: player.combos,
      });

      if (player.combos >= COMBO_THRESHOLD) {
        const bonus = player.combos * 10;
        state.scores[seat] += bonus;
        player.score = state.scores[seat];
        events.push({ type: "combo-bonus", seat, comboCount: player.combos, bonus, score: state.scores[seat] });
        player.combos = 0;
      }
    }
  }

  private targetRadius(type: TargetType): number {
    switch (type) {
      case "apple":
        return 32;
      case "banana":
        return 30;
      case "orange":
        return 34;
      case "pear":
        return 32;
      case "bomb":
        return 32;
      case "life":
        return 30;
    }
  }

  /**
   * Deterministic timeout winner resolution for Fruit Ninja:
   * 1. Player with highest authoritative score.
   * 2. If tied, draw ([]).
   */
  protected override resolveTimeoutWinner(state: FruitNinjaState): number[] {
    const s0 = state.scores?.[0] ?? state.players?.[0]?.score ?? 0;
    const s1 = state.scores?.[1] ?? state.players?.[1]?.score ?? 0;
    if (s0 > s1) return [0];
    if (s1 > s0) return [1];
    return [];
  }
}
