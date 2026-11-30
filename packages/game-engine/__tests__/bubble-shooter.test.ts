import { describe, expect, it, vi } from "vitest";
import { BubbleShooterEngine } from "../src/bubble-shooter/engine";
import { BubbleShooterResultAdapter } from "../src/adapters/BubbleShooterResultAdapter";
import { BubbleShooterValidator } from "../src/validators";
import { BUBBLE_SHOOTER_GEOMETRY, bubbleGridX, bubbleGridY, traceBubbleShot } from "../src/bubble-shooter/geometry";

describe("BubbleShooterEngine", () => {
  const p0 = { userId: "user-1", seat: 0 };
  const p1 = { userId: "user-2", seat: 1 };

  it("initializes a 2-player multiplayer match", () => {
    const eng = new BubbleShooterEngine([p0, p1]);
    const state = eng.state;

    expect(state.finished).toBe(false);
    expect(state.players).toHaveLength(2);
    expect(state.players[0].seat).toBe(0);
    expect(state.players[1].seat).toBe(1);
    expect(state.players[0].grid.length).toBeGreaterThan(0);
    expect(state.players[1].grid.length).toBeGreaterThan(0);
  });

  it("processes a valid upward shot", () => {
    const eng = new BubbleShooterEngine([p0, p1]);
    const res = eng.apply({ type: "shoot", angle: -Math.PI / 2 }, 0);

    expect(res.ok).toBe(true);
    expect(res.state.players[0].lastShot).not.toBeNull();
    expect(res.state.players[0].shotsFired).toBe(1);
  });

  it("rejects invalid downward shots", () => {
    const eng = new BubbleShooterEngine([p0, p1]);
    const res = eng.apply({ type: "shoot", angle: Math.PI / 4 }, 0);

    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/aim upward/i);
  });

  it("resets combo on a missed shot", () => {
    const eng = new BubbleShooterEngine([p0, p1]);
    eng.state.players[0].combo = 3;

    // Force next bubble to be non-matching normal bubble
    eng.state.players[0].nextBubble = { color: "#ffffff", type: "normal" };

    const res = eng.apply({ type: "shoot", angle: -Math.PI / 2 }, 0);
    expect(res.ok).toBe(true);
    expect(res.state.players[0].combo).toBe(0);
  });

  it("declares highest score player as winner on match timeout", () => {
    const eng = new BubbleShooterEngine([p0, p1]);
    eng.state.players[0].score = 500;
    eng.state.players[1].score = 200;

    const res = eng.handleTimeout("match");
    expect(res.ok).toBe(true);
    expect(res.finished).toBe(true);
    expect(res.winnerSeats).toEqual([0]);
  });

  it("matches the solo playfield geometry and keeps every bubble inside it", () => {
    const state = new BubbleShooterEngine([p0, p1]).state;
    expect(BUBBLE_SHOOTER_GEOMETRY).toMatchObject({ radius: 16, cols: 12, canvasWidth: 384, canvasHeight: 580, shooterY: 544 });
    for (const player of state.players) {
      expect(player.grid.filter(b => b.row === 0)).toHaveLength(12);
      for (const b of player.grid) expect(bubbleGridX(b.row, b.col) + 16).toBeLessThanOrEqual(384);
    }
  });

  it("does not create a turn deadline or eliminate idle players after ten seconds", () => {
    let now = 0;
    const eng = new BubbleShooterEngine([p0, p1], undefined, { now: () => now });
    eng.apply({ type: 'shoot', angle: -Math.PI / 2 }, 1);
    now = 11_000;
    expect(eng.currentClockDeadline).toBeNull();
    expect(eng.state.turnTimerConfig).toBeNull();
    expect(eng.state.finished).toBe(false);
    expect(eng.apply({ type: 'shoot', angle: -Math.PI / 2 }, 0).ok).toBe(true);
  });

  it("cycles the displayed preview into the cannon and records a unique shot sequence", () => {
    const eng = new BubbleShooterEngine([p0, p1]);
    const preview = structuredClone(eng.state.players[0].queuedBubble);
    eng.apply({ type: 'shoot', angle: -Math.PI / 2 }, 0);
    expect(eng.state.players[0].nextBubble).toEqual(preview);
    expect(eng.state.players[0].lastShot!.sequence).toBe(1);
    eng.apply({ type: 'shoot', angle: -Math.PI / 2 }, 1);
    expect(eng.state.players[1].lastShot!.sequence).toBe(2);
    expect(eng.state.players[0].lastShot!.sequence).toBe(1);
  });

  it("keeps a ceiling shot at its impact x instead of snapping it into the left corner", () => {
    const path = traceBubbleShot([], 0, -Math.PI / 2);
    expect(path.x).toBeCloseTo(BUBBLE_SHOOTER_GEOMETRY.shooterX);
    expect(path.y).toBe(BUBBLE_SHOOTER_GEOMETRY.radius);
    const eng = new BubbleShooterEngine([p0, p1]);
    eng.state.players[0].grid = [];
    eng.state.players[0].nextBubble = { color: '#fff', type: 'normal' };
    const result = eng.apply({ type: 'shoot', angle: -Math.PI / 2 }, 0);
    expect(result.ok).toBe(true);
    expect(result.state.players[0].lastShot!.col).toBeGreaterThan(0);
  });

  it("removes detached bubbles from the authoritative grid after popping their support", () => {
    const eng = new BubbleShooterEngine([p0, p1]);
    const red = '#fb7185';
    const blue = '#818cf8';
    eng.state.players[0].grid = [
      { row: 0, col: 4, color: red, type: 'normal' },
      { row: 0, col: 5, color: red, type: 'normal' },
      { row: 1, col: 4, color: red, type: 'normal' },
      { row: 2, col: 4, color: blue, type: 'normal' },
      { row: 3, col: 3, color: blue, type: 'normal' },
      { row: 3, col: 4, color: blue, type: 'normal' },
      { row: 0, col: 11, color: '#34d399', type: 'normal' },
    ];
    eng.state.players[0].nextBubble = { color: red, type: 'normal' };
    vi.spyOn(eng as any, 'simulateShot').mockReturnValue({ x: bubbleGridX(1, 5), y: bubbleGridY(1, 0) });
    const result = eng.apply({ type: 'shoot', angle: -Math.PI / 2 }, 0);
    expect(result.ok).toBe(true);
    expect(result.state.players[0].lastShot).toMatchObject({ matchedCount: 4, droppedCount: 3 });
    expect(result.state.players[0].grid).toEqual([{ row: 0, col: 11, color: '#34d399', type: 'normal' }]);
  });

  it("wins immediately when clearing the last bubble on an even-numbered drop shot (shotsFired === 1 -> 2)", () => {
    const eng = new BubbleShooterEngine([p0, p1]);
    const red = "#fb7185";
    eng.state.players[0].shotsFired = 1; // Next shot would normally drop a new ceiling row
    eng.state.players[0].grid = [
      { row: 0, col: 5, color: red, type: "normal" },
      { row: 0, col: 6, color: red, type: "normal" },
    ];
    eng.state.players[0].nextBubble = { color: red, type: "normal" };
    vi.spyOn(eng as any, "simulateShot").mockReturnValue({ x: bubbleGridX(1, 5), y: bubbleGridY(1, 0) });

    const res = eng.apply({ type: "shoot", angle: -Math.PI / 2 }, 0);
    expect(res.ok).toBe(true);
    expect(res.finished).toBe(true);
    expect(res.winnerSeats).toEqual([0]);
    expect(res.state.gameOver).toBe(true);
    expect(res.state.endReason).toBe("board-cleared");
    expect(res.state.result).toBe("win");
    expect(res.state.players[0].grid).toEqual([]);
    expect(res.state.players[0].lastShot?.result).toBe("win");
    expect(res.state.matchStartedAtMs).toBeNull();
  });

  it("breaks match-timeout score ties by fewest remaining bubbles, ignores eliminated leaders, and clears clocks", () => {
    const eng = new BubbleShooterEngine([p0, p1]);
    expect(eng.state.matchTimerConfig?.matchDurationMs).toBe(180_000);
    eng.state.players[0].score = 300;
    eng.state.players[1].score = 300;
    eng.state.players[0].grid = [{ row: 0, col: 0, color: "#fb7185", type: "normal" }];
    eng.state.players[1].grid = [
      { row: 0, col: 0, color: "#fb7185", type: "normal" },
      { row: 0, col: 1, color: "#fb7185", type: "normal" },
    ];

    const res = eng.handleTimeout("match");
    expect(res.ok).toBe(true);
    expect(res.finished).toBe(true);
    expect(res.winnerSeats).toEqual([0]);
    expect(res.state.result).toBe("win");
    expect(res.state.matchStartedAtMs).toBeNull();

    // Eliminated player with higher score does not beat surviving player on timeout
    const eng2 = new BubbleShooterEngine([p0, p1]);
    eng2.state.players[0].score = 999;
    eng2.state.players[0].status = "eliminated";
    eng2.state.players[1].score = 10;
    const res2 = eng2.handleTimeout("match");
    expect(res2.winnerSeats).toEqual([1]);
  });

  it("updates result and player statuses on resign and draw-accept", () => {
    const engResign = new BubbleShooterEngine([p0, p1]);
    const r1 = engResign.apply({ type: "resign" }, 0);
    expect(r1.ok).toBe(true);
    expect(r1.finished).toBe(true);
    expect(r1.state.result).toBe("win");
    expect(r1.state.players[0].status).toBe("eliminated");
    expect(r1.state.players[1].status).toBe("won");

    const engDraw = new BubbleShooterEngine([p0, p1]);
    expect(engDraw.apply({ type: "draw-offer" }, 0).ok).toBe(true);
    const r2 = engDraw.apply({ type: "draw-accept" }, 1);
    expect(r2.ok).toBe(true);
    expect(r2.finished).toBe(true);
    expect(r2.state.result).toBe("draw");
  });

  it("BubbleShooterResultAdapter matches players by seat and validates loser", () => {
    const adapter = new BubbleShooterResultAdapter();
    const state = {
      players: [
        { seat: 1, score: 250 },
        { seat: 0, score: 120 },
      ],
    };
    expect(adapter.getCurrentScore(state as any, 0)).toBe(120);
    expect(adapter.getCurrentScore(state as any, 1)).toBe(250);
    expect(
      adapter.validateFinalResult(state as any, [p0, p1], { winner: "user-2", loser: "intruder" } as any).valid,
    ).toBe(false);
  });

  it("BubbleShooterValidator accepts real upward radian angles and legacy degrees while rejecting invalid angles", () => {
    const validator = new BubbleShooterValidator();
    const now = Date.now();
    expect(validator.validateAction({}, { type: "shoot", angle: -Math.PI / 2 }, "u1", now).valid).toBe(true);
    expect(validator.validateAction({}, { type: "shoot", angle: -0.4 }, "u1", now).valid).toBe(true);
    expect(validator.validateAction({}, { type: "shoot", angle: 45, bubbleColor: "red" }, "u1", now).valid).toBe(true);
    expect(validator.validateAction({}, { type: "shoot", angle: -0.001 }, "u1", now).valid).toBe(false);
    expect(validator.validateAction({}, { type: "shoot", angle: -4 }, "u1", now).valid).toBe(false);
    expect(validator.validateAction({}, { type: "shoot", angle: 270 }, "u1", now).valid).toBe(false);
    expect(validator.validateAction({}, { type: "shoot", angle: Number.NaN }, "u1", now).valid).toBe(false);
  });
});
