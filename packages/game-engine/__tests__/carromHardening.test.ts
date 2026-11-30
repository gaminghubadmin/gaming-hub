import { describe, it, expect } from "vitest";
import { CarromEngine } from "../src/carrom/engine";
import { checkCircleCollision, checkWinCondition } from "../src/carrom/physics";

const players = [
  { seat: 0, id: "p0", userId: "p0", name: "White" },
  { seat: 1, id: "p1", userId: "p1", name: "Black" },
];

describe("Carrom Hardening Regression Tests", () => {
  it("rejects NaN and Infinity coordinates/angles/power", () => {
    const eng = new CarromEngine(players, () => 0.5);

    expect(eng.apply({ type: "place-striker", x: Number.NaN }, 0).ok).toBe(false);
    expect(eng.apply({ type: "place-striker", x: Number.POSITIVE_INFINITY }, 0).ok).toBe(false);

    expect(eng.apply({ type: "place-striker", x: 300 }, 0).ok).toBe(true);
    expect(eng.apply({ type: "strike", angle: Number.NaN, power: 0.5 }, 0).ok).toBe(false);
    expect(eng.apply({ type: "strike", angle: 0, power: Number.NaN }, 0).ok).toBe(false);
    expect(eng.apply({ type: "strike", angle: Number.POSITIVE_INFINITY, power: 0.5 }, 0).ok).toBe(false);
    expect(eng.apply({ type: "strike", angle: 0, power: Number.POSITIVE_INFINITY }, 0).ok).toBe(false);
  });

  it("keeps player.score synced with board coins when a striker foul pockets multiple own coins", () => {
    const eng = new CarromEngine(players, () => 0.5);
    const whiteCoins = eng.state.coins.filter((c) => c.type === "white");
    // Pre-pocket 3 white coins
    for (let i = 0; i < 3; i++) {
      whiteCoins[i]!.pocketed = true;
    }
    eng.state.players[0]!.score = 3;

    // Position 2 more white coins to enter pockets on this shot
    whiteCoins[3]!.x = 48; whiteCoins[3]!.y = 48; whiteCoins[3]!.vx = -2; whiteCoins[3]!.vy = -2;
    whiteCoins[4]!.x = 552; whiteCoins[4]!.y = 48; whiteCoins[4]!.vx = 2; whiteCoins[4]!.vy = -2;

    // Place striker and aim straight into bottom-left pocket (45, 555) so striker fouls too
    expect(eng.apply({ type: "place-striker", x: 129 }, 0).ok).toBe(true);
    const angleToBL = Math.atan2(555 - 507, 45 - 129);
    const res = eng.apply({ type: "strike", angle: angleToBL, power: 0.8 }, 0);

    expect(res.ok).toBe(true);
    expect(res.state.foulThisTurn).toBe(true);
    const pocketedWhiteOnBoard = res.state.coins.filter((c) => c.type === "white" && c.pocketed).length;
    // 3 prior + 2 pocketed - 1 returned for foul = 4
    expect(pocketedWhiteOnBoard).toBe(4);
    expect(res.state.players[0]!.score).toBe(4);
  });

  it("resolves win condition without deadlocks when opponent covered Queen or all coins are cleared", () => {
    const allCoins = Array.from({ length: 19 }).map((_, i) => ({
      id: `coin-${i}`,
      type: i === 0 ? "queen" : i <= 9 ? "white" : "black",
      pocketed: false,
    })) as any;

    // White clears all 9 white coins after Black already covered the Queen -> White wins (no zombie board)
    for (let i = 1; i <= 9; i++) allCoins[i].pocketed = true;
    allCoins[0].pocketed = true;
    const res1 = checkWinCondition(allCoins, [
      { seat: 0, color: "white", score: 9, queenPocketed: false, queenCovered: false },
      { seat: 1, color: "black", score: 4, queenPocketed: true, queenCovered: true },
    ]);
    expect(res1).toEqual({ winner: 0, isDraw: false });

    // Both players clear all 9 coins while Queen is still uncovered -> clean draw (no permanent lock)
    for (let i = 1; i <= 18; i++) allCoins[i].pocketed = true;
    allCoins[0].pocketed = false;
    const res2 = checkWinCondition(allCoins, [
      { seat: 0, color: "white", score: 9, queenPocketed: false, queenCovered: false },
      { seat: 1, color: "black", score: 9, queenPocketed: false, queenCovered: false },
    ]);
    expect(res2).toEqual({ winner: null, isDraw: true });
  });

  it("returns 1 own coin if a player clears their 9th coin while Queen is still ON_BOARD", () => {
    const eng = new CarromEngine(players, () => 0.5);
    const whiteCoins = eng.state.coins.filter((c) => c.type === "white");
    for (let i = 0; i < 8; i++) whiteCoins[i]!.pocketed = true;
    eng.state.players[0]!.score = 8;

    // 9th white coin rolls into top-left pocket while Queen stays untouched on board
    whiteCoins[8]!.x = 48; whiteCoins[8]!.y = 48; whiteCoins[8]!.vx = -2; whiteCoins[8]!.vy = -2;

    expect(eng.apply({ type: "place-striker", x: 300 }, 0).ok).toBe(true);
    const res = eng.apply({ type: "strike", angle: 0, power: 0.05 }, 0);

    expect(res.ok).toBe(true);
    expect(res.finished).toBe(false);
    // 1 white coin was returned so White can still cover the Queen
    expect(res.state.coins.filter((c) => c.type === "white" && !c.pocketed).length).toBe(1);
    expect(res.state.players[0]!.score).toBe(8);
    expect(res.events.some((e) => e.type === "coin-returned" && e.reason === "queen-must-be-covered")).toBe(true);
    expect(res.state.currentSeat).toBe(1);
  });

  it("honors configured turnTimer.turnDurationMs across init, strikes, and turn timeouts", () => {
    let clock = 10_000;
    const eng = new CarromEngine(players, () => 0.5, {
      turnTimer: { turnDurationMs: 45_000, warningThresholdMs: 10_000 },
      now: () => clock,
    });
    expect(eng.state.turnExpiresAt).toBe(55_000);

    clock = 15_000;
    eng.apply({ type: "place-striker", x: 300 }, 0);
    const strikeRes = eng.apply({ type: "strike", angle: Math.PI, power: 0.2 }, 0);
    expect(strikeRes.ok).toBe(true);
    expect(strikeRes.state.turnExpiresAt).toBe(60_000);

    clock = 65_000;
    const timeoutRes = eng.handleTimeout("turn", 1);
    expect(timeoutRes.ok).toBe(true);
    expect(timeoutRes.state.turnExpiresAt).toBe(110_000);
  });

  it("uses exact (1 + e) restitution impulse for head-on equal-mass coin collision", () => {
    // Two equal-mass coins (m=1, r=15) colliding head-on with v1=10, v2=0, e=0.82
    // Exact post-collision velocities: v1' = (1 - e)/2 * 10 = 0.9, v2' = (1 + e)/2 * 10 = 9.1
    const res = checkCircleCollision(100, 100, 10, 0, 15, 1, 129, 100, 0, 0, 15, 1);
    expect(res).not.toBeNull();
    expect(res!.vx1).toBeCloseTo(0.9, 5);
    expect(res!.vx2).toBeCloseTo(9.1, 5);
  });
});
