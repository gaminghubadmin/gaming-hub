import { describe, it, expect } from "vitest";
import {
  FruitNinjaEngine,
  FruitNinjaResultAdapter,
  FruitNinjaValidator,
  COUNTDOWN_MS,
  FIELD_HEIGHT,
  GRAVITY,
  MATCH_DURATION_MS,
  MAX_LIVES,
} from "..";
import type { FruitNinjaAction, FruitNinjaState, Target } from "..";

const players = [
  { seat: 0, userId: "p0" },
  { seat: 1, userId: "p1" },
];

interface TestClock {
  now: () => number;
  set: (v: number) => void;
  advance: (ms: number) => void;
}

function makeClock(initial = 0): TestClock {
  let t = initial;
  return {
    now: () => t,
    set: (v: number) => {
      t = v;
    },
    advance: (ms: number) => {
      t += ms;
    },
  };
}

/** Deterministic RNG: consumes the given values, then repeats the last one. */
function rngOf(...values: number[]): () => number {
  let i = 0;
  return () => {
    const v = values[Math.min(i, values.length - 1)];
    i++;
    return v ?? 0.5;
  };
}

function setup(rng?: () => number, clock?: TestClock) {
  const c = clock ?? makeClock();
  const eng = new FruitNinjaEngine(players, rng ?? (() => 0.5), { now: c.now });
  return { eng, clock: c };
}

/** Advance the clock through the countdown and return the playing engine. */
function startPlaying(eng: FruitNinjaEngine, clock: TestClock): void {
  eng.tick(); // waiting -> countdown
  clock.set(COUNTDOWN_MS);
  eng.tick(); // countdown -> playing
  eng.tick(); // first playing tick (spawns the first wave)
}

/** Remove auto-spawned targets/queues so tests only see manually pushed targets. */
function silenceSpawns(eng: FruitNinjaEngine): void {
  eng.state.targets = [];
  eng.state.spawnQueue = [];
  eng.state.lastWaveAtMs = Number.MAX_SAFE_INTEGER;
}

/** Manual target with a trivial trajectory so slices are fully deterministic. */
function manualTarget(
  id: number,
  spawnTime: number,
  type: Target["type"] = "apple",
  x = 400,
  y = 400,
): Target {
  return {
    id,
    type,
    x,
    y,
    vx: 0,
    vy: 0,
    originX: x,
    originY: y,
    originVy: 0,
    rotation: 0,
    spin: 0,
    spawnTime,
    expiresAt: spawnTime + 5000,
    slicedBy: [],
    missedBy: [],
    points: type === "apple" ? 10 : 0,
  };
}

function sliceAt(eng: FruitNinjaEngine, seat: number, t: number, pts: [number, number][]): ReturnType<typeof eng.apply> {
  const first = pts[0]!;
  const events = [...eng.apply({ type: "slice-begin", x: first[0], y: first[1], time: t }, seat).events];
  for (const [x, y] of pts.slice(1, -1)) {
    events.push(...eng.apply({ type: "slice-move", x, y, time: t }, seat).events);
  }
  const last = pts[pts.length - 1]!;
  const result = eng.apply({ type: "slice-end", x: last[0], y: last[1], time: t }, seat);
  return { ...result, events: [...events, ...result.events] };
}

describe("FruitNinjaEngine lifecycle", () => {
  it("starts waiting with 3 lives and zero scores", () => {
    const { eng } = setup();
    const s = eng.state;
    expect(s.phase).toBe("waiting");
    expect(s.finished).toBe(false);
    expect(s.players.map((p) => p.lives)).toEqual([3, 3]);
    expect(s.scores).toEqual([0, 0]);
    expect(s.players[0].combos).toBe(0);
  });

  it("runs a 3s server-authoritative countdown before play starts", () => {
    const { eng, clock } = setup();
    const r1 = eng.tick();
    expect(r1.events.map((e) => e.type)).toContain("countdown-start");
    expect(eng.state.phase).toBe("countdown");
    expect(eng.state.matchStartedAtMs).toBeNull();

    clock.advance(COUNTDOWN_MS - 1);
    const r2 = eng.tick();
    expect(eng.state.phase).toBe("countdown");
    expect(r2.events).toEqual([]);

    clock.advance(1);
    const r3 = eng.tick();
    expect(eng.state.phase).toBe("playing");
    expect(eng.state.matchStartedAtMs).toBe(COUNTDOWN_MS);
    expect(r3.events.map((e) => e.type)).toContain("match-start");
  });

  it("rejects blade input outside the playing phase", () => {
    const { eng } = setup();
    const res = eng.apply({ type: "slice-begin", x: 400, y: 400, time: 0 }, 0);
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/not in progress/i);
  });

  it("rejects malformed and out-of-range slice timestamps", () => {
    const { eng, clock } = setup();
    startPlaying(eng, clock);
    const t = clock.now();
    expect(eng.apply({ type: "slice-begin", x: Number.NaN, y: 400, time: t }, 0).ok).toBe(false);
    expect(eng.apply({ type: "slice-begin", x: 400, y: 400, time: t - 99999 }, 0).ok).toBe(false);
    expect(eng.apply({ type: "slice-begin", x: 400, y: 400, time: t }, 0).ok).toBe(true);
  });

  it("serializes a server clock reference and live match time", () => {
    const { eng, clock } = setup();
    startPlaying(eng, clock);
    const out = eng.serialize();
    expect(out.serverTimeMs).toBe(clock.now());
    expect(typeof out.matchRemainingMs).toBe("number");
  });
});

describe("FruitNinjaEngine slicing", () => {
  it("scores +10 when a sweep hits a fruit trajectory", () => {
    const { eng, clock } = setup();
    startPlaying(eng, clock);
    silenceSpawns(eng);
    const t = clock.now();
    eng.state.targets.push(manualTarget(1, t));

    const res = sliceAt(eng, 0, t + 100, [[400, 410], [400, 390]]);
    expect(res.ok).toBe(true);
    expect(res.events.map((e) => e.type)).toContain("fruit-sliced");
    expect(eng.state.players[0].score).toBe(10);
    expect(eng.state.scores).toEqual([10, 0]);
    expect(eng.state.targets[0]!.slicedBy).toEqual([0]);
  });

  it("rejects a sweep that never crossed the fruit", () => {
    const { eng, clock } = setup();
    startPlaying(eng, clock);
    silenceSpawns(eng);
    const t = clock.now();
    eng.state.targets.push(manualTarget(1, t));

    const res = sliceAt(eng, 0, t + 100, [[100, 100], [120, 120]]);
    expect(res.ok).toBe(true);
    expect(res.events).toEqual([]);
    expect(eng.state.players[0].score).toBe(0);
  });

  it("cannot slice a fruit that already expired", () => {
    const { eng, clock } = setup();
    startPlaying(eng, clock);
    silenceSpawns(eng);
    const t = clock.now();
    const tg = manualTarget(1, t);
    tg.expiresAt = t + 1000;
    eng.state.targets.push(tg);

    clock.set(t + 2000);
    const res = sliceAt(eng, 0, t + 1500, [[400, 400]]);
    expect(res.ok).toBe(true);
    expect(res.events.map((e) => e.type)).not.toContain("fruit-sliced");
    expect(eng.state.players[0].score).toBe(0);
  });

  it("requires an open sweep before slice-move / slice-end", () => {
    const { eng, clock } = setup();
    startPlaying(eng, clock);
    const t = clock.now();
    expect(eng.apply({ type: "slice-move", x: 400, y: 400, time: t }, 0).ok).toBe(false);
    expect(eng.apply({ type: "slice-end", x: 400, y: 400, time: t }, 0).ok).toBe(false);
  });

  it("awards combo bonuses and tracks the longest combo", () => {
    const { eng, clock } = setup();
    startPlaying(eng, clock);
    silenceSpawns(eng);
    const t = clock.now();
    eng.state.targets.push(manualTarget(1, t, "apple", 400, 400));
    eng.state.targets.push(manualTarget(2, t, "apple", 400, 300));
    eng.state.targets.push(manualTarget(3, t, "apple", 400, 150));

    // First sweep slices two fruits within the combo window (combo 1 -> 2).
    const r1 = sliceAt(eng, 0, t + 100, [[400, 410], [400, 350], [400, 290]]);
    expect(r1.events.filter((e) => e.type === "fruit-sliced")).toHaveLength(2);

    // Second sweep completes a 3-chain: combo-bonus of 30 is awarded.
    const r2 = sliceAt(eng, 0, t + 250, [[400, 210]]);
    expect(r2.events.map((e) => e.type)).toContain("combo-bonus");
    const bonus = r2.events.find((e) => e.type === "combo-bonus") as { bonus?: number };
    expect(bonus.bonus).toBe(30);

    expect(eng.state.players[0].score).toBe(60); // 3 * 10 + 30
    expect(eng.state.players[0].longestCombo).toBe(3);
    expect(eng.state.players[0].combos).toBe(0); // reset after bonus
  });
});

describe("Fruit Ninja client authority regressions", () => {
  it.each([
    { type: "slice-fruit", points: 1_000_000 },
    { type: "miss-fruit" },
    { type: "bomb-hit" },
  ] as FruitNinjaAction[])("rejects forged $type outcomes without changing state", action => {
    const { eng, clock } = setup();
    startPlaying(eng, clock);
    const before = structuredClone(eng.state);
    expect(eng.apply(action, 0).ok).toBe(false);
    expect(eng.state).toEqual(before);
  });

  it("scores a swipe crossing between sparse samples before release, once per target", () => {
    const { eng, clock } = setup();
    startPlaying(eng, clock);
    silenceSpawns(eng);
    const t = clock.now();
    eng.state.targets.push(manualTarget(1, t));
    eng.apply({ type: "slice-begin", x: 200, y: 400, time: t }, 0);
    eng.apply({ type: "slice-move", x: 600, y: 400, time: t }, 0);
    expect(eng.state.players[0].score).toBe(10);
    eng.apply({ type: "slice-end", x: 600, y: 400, time: t }, 0);
    expect(eng.state.players[0].score).toBe(10);
  });

  it("keeps long continuous sweeps bounded and still hits newly spawned fruit", () => {
    const { eng, clock } = setup();
    startPlaying(eng, clock);
    silenceSpawns(eng);
    eng.state.targets.push(manualTarget(1, clock.now()));
    eng.apply({ type: "slice-begin", x: 200, y: 400, time: clock.now() }, 0);
    for (let i = 0; i < 600; i++) {
      clock.advance(40);
      expect(eng.apply({ type: "slice-move", x: i % 2 === 0 ? 600 : 200, y: 400, time: clock.now() }, 0).ok).toBe(true);
      expect(eng.state.blades[0]!.points.length).toBeLessThanOrEqual(2);
    }
    eng.state.targets.push(manualTarget(2, clock.now()));
    eng.apply({ type: "slice-move", x: 600, y: 400, time: clock.now() }, 0);
    expect(eng.state.players[0].score).toBe(20);
  });

  it("uses the rendered moving target position rather than integrating its age twice", () => {
    const { eng, clock } = setup();
    startPlaying(eng, clock);
    const target = eng.state.targets[0]!;
    clock.advance(500);
    eng.tick();
    const displayed = eng.state.targets.find(t => t.id === target.id)!;
    const result = sliceAt(eng, 0, clock.now(), [[displayed.x, displayed.y]]);
    expect(result.events.some(e => e.type === "fruit-sliced" && e.targetId === target.id)).toBe(true);
  });
});

describe("FruitNinjaEngine misses and lives", () => {
  it.each([0, 1])("a server-validated bomb slice by seat %s ends the match and rejects subsequent slices", seat => {
    const { eng, clock } = setup();
    startPlaying(eng, clock);
    silenceSpawns(eng);
    eng.state.targets.push(manualTarget(1, clock.now(), "bomb"));
    const res = sliceAt(eng, seat, clock.now(), [[400, 400]]);
    expect(res.ok).toBe(true);
    expect(res.finished).toBe(true);
    expect(res.winnerSeats).toEqual([1 - seat]);
    expect(eng.state).toMatchObject({ finished: true, phase: "finished", endReason: "bomb_elimination" });
    expect(eng.apply({ type: "slice-fruit", points: 10 }, seat).ok).toBe(false);
    expect(eng.state.scores).toEqual([0, 0]);
  });

  it("charges a miss to each seat exactly once when a fruit expires", () => {
    const { eng, clock } = setup();
    startPlaying(eng, clock);
    silenceSpawns(eng);
    const t = clock.now();
    eng.state.targets.push(manualTarget(1, t));

    clock.set(t + 6000);
    const events = eng.tick().events;
    expect(events.map((e) => e.type)).toContain("target-expired");
    const misses = events.filter((e) => e.type === "target-missed");
    expect(misses).toHaveLength(2); // both seats
    expect(eng.state.players[0].lives).toBe(MAX_LIVES - 1);
    expect(eng.state.players[1].lives).toBe(MAX_LIVES - 1);

    // The same target is never charged again.
    const again = eng.tick().events;
    expect(again.filter((e) => e.type === "target-missed")).toHaveLength(0);
  });

  it("draws when both players lose their final life on the same expiry tick", () => {
    const { eng, clock } = setup();
    startPlaying(eng, clock);
    silenceSpawns(eng);

    // The same missed targets cost both seats all lives simultaneously.
    // Iteration order must not choose a winner.
    for (let wave = 0; wave < 3; wave++) {
      const t = clock.now();
      eng.state.targets.push(manualTarget(100 + wave, t));
      clock.set(t + 6000);
      eng.tick();
    }

    expect(eng.state.finished).toBe(true);
    expect(eng.state.endReason).toBe("player_eliminated");
    expect(eng.state.winnerSeats).toEqual([]);
    expect(eng.state.players.every(p => p.eliminated)).toBe(true);
  });

  it("bomb hit eliminates instantly without touching lives or score", () => {
    const { eng, clock } = setup(rngOf(0.5, 0.05, 0.5, 0.5, 0.5, 0.5, 0.5));
    startPlaying(eng, clock);
    const t = clock.now();
    const bomb = eng.state.targets[0];
    expect(bomb).toBeDefined();
    expect(bomb.type).toBe("bomb");

    // Slice the bomb exactly on its (continuous) trajectory midpoint.
    const mid = (bomb.spawnTime + bomb.expiresAt) / 2;
    const dt = (mid - bomb.spawnTime) / 1000;
    const cx = bomb.x + bomb.vx * dt;
    const cy = bomb.y + bomb.vy * dt + 0.5 * 350 * dt * dt;

    const res = sliceAt(eng, 0, mid, [[cx, cy]]);
    expect(res.events.map((e) => e.type)).toContain("bomb-hit");
    expect(eng.state.finished).toBe(true);
    expect(eng.state.endReason).toBe("bomb_elimination");
    expect(eng.state.winnerSeats).toEqual([1]);
    expect(eng.state.players[0].lives).toBe(MAX_LIVES); // unaffected
    expect(eng.state.players[0].score).toBe(0);
  });

  it("slicing a life target restores a life up to the cap", () => {
    const { eng, clock } = setup(rngOf(0.5, 0.17, 0.5, 0.5, 0.5, 0.5, 0.5));
    startPlaying(eng, clock);
    const life = eng.state.targets[0];
    expect(life.type).toBe("life");

    // Both seats already lost one life.
    eng.state.players[0].lives = 2;
    eng.state.players[1].lives = 2;

    const mid = (life.spawnTime + life.expiresAt) / 2;
    const dt = (mid - life.spawnTime) / 1000;
    const cx = life.x + life.vx * dt;
    const cy = life.y + life.vy * dt + 0.5 * 350 * dt * dt;

    const res = sliceAt(eng, 0, mid, [[cx, cy]]);
    expect(res.events.map((e) => e.type)).toContain("life-gained");
    expect(eng.state.players[0].lives).toBe(3);
  });
});

describe("FruitNinjaEngine match resolution", () => {
  it("declares a draw when the timer expires with equal scores", () => {
    const { eng, clock } = setup();
    startPlaying(eng, clock);
    clock.set(clock.now() + MATCH_DURATION_MS + 100);
    const res = eng.tick();
    expect(res.finished).toBe(true);
    expect(eng.state.endReason).toBe("timer_expired");
    expect(eng.state.winnerSeats).toEqual([]);
    expect(res.winnerSeats).toEqual([]);
  });

  it("awards the higher score on timer expiry", () => {
    const { eng, clock } = setup();
    startPlaying(eng, clock);
    eng.state.scores[1] = 50;
    eng.state.players[1].score = 50;
    clock.set(clock.now() + MATCH_DURATION_MS + 100);
    const res = eng.tick();
    expect(res.finished).toBe(true);
    expect(eng.state.winnerSeats).toEqual([1]);
  });

  it("handles an explicit match timeout the same way", () => {
    const { eng, clock } = setup();
    startPlaying(eng, clock);
    eng.state.scores[0] = 20;
    const res = eng.handleTimeout("match");
    expect(res.ok).toBe(true);
    expect(res.state.winnerSeats).toEqual([0]);
    expect(res.state.endReason).toBe("timer_expired");
  });

  it("resign ends the match with the opponent winning", () => {
    const { eng, clock } = setup();
    startPlaying(eng, clock);
    const res = eng.apply({ type: "resign" }, 1);
    expect(res.ok).toBe(true);
    expect(res.state.finished).toBe(true);
    expect(res.state.phase).toBe("finished");
    expect(res.state.endReason).toBe("resignation");
    expect(res.state.winnerSeat).toBe(0);
    expect(res.state.winnerSeats).toEqual([0]);
    expect(res.state.matchStartedAtMs).toBeNull();
  });

  it("launches targets in a full visible arc and does not expire them mid-air", () => {
    const { eng, clock } = setup();
    startPlaying(eng, clock);
    const tg = eng.state.targets[0]!;
    expect(tg).toBeDefined();

    // Apex occurs at t = |vy| / GRAVITY; must peak cleanly in the upper playfield
    const tApex = Math.abs(tg.vy) / GRAVITY;
    const apexY = (tg.originY ?? tg.y) + tg.vy * tApex + 0.5 * GRAVITY * tApex * tApex;
    expect(apexY).toBeGreaterThanOrEqual(80);
    expect(apexY).toBeLessThanOrEqual(250);

    // At expiresAt, target must have fallen back below the bottom of the playfield
    const dtExpire = (tg.expiresAt - tg.spawnTime) / 1000;
    const expireY = (tg.originY ?? tg.y) + tg.vy * dtExpire + 0.5 * GRAVITY * dtExpire * dtExpire;
    expect(expireY).toBeGreaterThan(FIELD_HEIGHT + 40);
  });

  it("holds match clock during countdown, accounts for countdown in deadline, and respects custom matchTimer", () => {
    const clock = makeClock(10_000);
    const eng = new FruitNinjaEngine(players, () => 0.5, {
      now: clock.now,
      matchTimer: { matchDurationMs: 45_000, warningThresholdMs: 10_000 },
    });

    // MatchManager calls startMatchClock() before countdown finishes — must not prematurely start clock
    eng.startMatchClock();
    expect(eng.state.matchStartedAtMs).toBeNull();
    expect(eng.currentMatchDeadline).toBe(10_000 + COUNTDOWN_MS + 45_000);

    eng.tick(); // waiting -> countdown (ends at 13_000)
    clock.advance(2_000); // now = 12_000 (still in countdown)
    const duringCountdown = eng.serialize();
    expect(duringCountdown.matchRemainingMs).toBe(45_000);

    clock.advance(1_000); // now = 13_000 -> playing
    eng.tick();
    expect(eng.state.phase).toBe("playing");
    expect(eng.state.matchStartedAtMs).toBe(13_000);
    expect(eng.currentMatchDeadline).toBe(13_000 + 45_000);

    clock.advance(45_000); // custom 45s duration ends cleanly
    const finished = eng.tick();
    expect(finished.finished).toBe(true);
    expect(finished.state.endReason).toBe("timer_expired");
  });

  it("prunes targets resolved by all seats on next tick without charging misses", () => {
    const { eng, clock } = setup();
    startPlaying(eng, clock);
    silenceSpawns(eng);
    const t = clock.now();
    eng.state.targets.push(manualTarget(99, t, "apple", 400, 300));

    sliceAt(eng, 0, t + 50, [[400, 300]]);
    sliceAt(eng, 1, t + 60, [[400, 300]]);
    expect(eng.state.targets[0]?.slicedBy).toEqual([0, 1]);

    clock.advance(100);
    const tickRes = eng.tick();
    expect(eng.state.targets).toHaveLength(0);
    expect(tickRes.events.some((e) => e.type === "target-missed")).toBe(false);
    expect(eng.state.players.map((p) => p.lives)).toEqual([MAX_LIVES, MAX_LIVES]);
  });

  it("FruitNinjaResultAdapter resolves reversed players by seat and validates loser", () => {
    const adapter = new FruitNinjaResultAdapter();
    const state = {
      players: [
        { seat: 1, score: 80 },
        { seat: 0, score: 30 },
      ],
    };
    expect(adapter.getCurrentScore(state as any, 0)).toBe(30);
    expect(adapter.getCurrentScore(state as any, 1)).toBe(80);

    const participants = [
      { userId: "u0", seat: 0 },
      { userId: "u1", seat: 1 },
    ];
    expect(
      adapter.validateFinalResult(state as any, participants, {
        winner: "u1",
        loser: "stranger",
      } as any).valid,
    ).toBe(false);
  });

  it("FruitNinjaValidator accepts valid blade samples and rejects forged outcome actions or OOB coords", () => {
    const validator = new FruitNinjaValidator();
    const now = Date.now();
    expect(validator.validateAction({}, { type: "slice-begin", x: 400, y: 250, time: now }, "u0", now).valid).toBe(true);
    expect(validator.validateAction({}, { type: "slice-move", x: 9999, y: 250, time: now }, "u0", now).valid).toBe(false);
    expect(validator.validateAction({}, { type: "slice-end", x: Number.NaN, y: 250, time: now }, "u0", now).valid).toBe(false);
    expect(validator.validateAction({}, { type: "slice-fruit", points: 500 }, "u0", now).valid).toBe(false);
    expect(validator.validateAction({}, { type: "bomb-hit" }, "u0", now).valid).toBe(false);
  });
});
