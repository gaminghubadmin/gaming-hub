import { describe, expect, it } from "vitest";
import { SnakeLadderEngine } from "../src/snake-ladder/engine";
import { LADDERS, SNAKES } from "../src/snake-ladder/board";
import { SnakeLadderResultAdapter } from "../src/adapters/SnakeLadderResultAdapter";
import type { RandomSource } from "../src/types";

function mockRng(sequence: number[]): RandomSource {
  let idx = 0;
  return () => {
    const val = sequence[idx % sequence.length];
    idx++;
    return val;
  };
}

/** Helper: convert desired die face (1..6) into an RNG float in [0, 1). */
function rollOf(face: 1 | 2 | 3 | 4 | 5 | 6): number {
  return (face - 0.5) / 6;
}

describe("SnakeLadderEngine", () => {
  const p0 = { userId: "user-1", seat: 0 };
  const p1 = { userId: "user-2", seat: 1 };
  const p2 = { userId: "user-3", seat: 2 };
  const p3 = { userId: "user-4", seat: 3 };

  it("initializes with players at tile 1 and waiting-for-roll phase", () => {
    const eng = new SnakeLadderEngine([p0, p1]);
    const state = eng.state;
    expect(state.phase).toBe("waiting-for-roll");
    expect(state.currentSeat).toBe(0);
    expect(state.players).toHaveLength(2);
    expect(state.players[0].position).toBe(1);
    expect(state.players[1].position).toBe(1);
    expect(state.finished).toBe(false);
  });

  it("rejects roll from player whose turn it is not", () => {
    const eng = new SnakeLadderEngine([p0, p1]);
    const res = eng.apply({ type: "roll" }, 1);
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/not your turn/i);
  });

  it("advances player token on a normal dice roll", () => {
    const rng = mockRng([0.5]); // roll = 4
    const eng = new SnakeLadderEngine([p0, p1], rng);
    const res = eng.apply({ type: "roll" }, 0);
    expect(res.ok).toBe(true);
    expect(res.state.players[0].position).toBe(5);
    expect(res.state.currentSeat).toBe(1);
  });

  it("climbs a ladder when landing on a ladder base", () => {
    const rng = mockRng([0.49]); // roll = 3 -> 1 + 3 = 4 -> ladder 4->14
    const eng = new SnakeLadderEngine([p0, p1], rng);
    const res = eng.apply({ type: "roll" }, 0);
    expect(res.ok).toBe(true);
    expect(res.state.players[0].position).toBe(14);
    expect(res.events.some((e) => e.type === "ladder")).toBe(true);
  });

  it("slides down a snake when landing on a snake head", () => {
    const rng = mockRng([rollOf(3)]);
    const eng = new SnakeLadderEngine([p0, p1], rng);
    (eng.state as any).players[0].position = 13; // 13 + 3 = 16 -> snake 16->6
    const res = eng.apply({ type: "roll" }, 0);
    expect(res.ok).toBe(true);
    expect(res.state.players[0].position).toBe(6);
    expect(res.events.some((e) => e.type === "snake" && e.from === 16 && e.to === 6)).toBe(true);
  });

  it("grants extra turn on rolling a 6", () => {
    const rng = mockRng([0.99]);
    const eng = new SnakeLadderEngine([p0, p1], rng);
    const res = eng.apply({ type: "roll" }, 0);
    expect(res.ok).toBe(true);
    expect(res.state.currentSeat).toBe(0);
    expect(res.state.extraTurn).toBe(true);
  });

  it("respects extraTurnOnSix: false when a 6 overshoots tile 100", () => {
    const rng = mockRng([rollOf(6)]);
    const eng = new SnakeLadderEngine([p0, p1], rng, {
      settings: { extraTurnOnSix: false },
    });
    (eng.state as any).players[0].position = 97; // 97 + 6 = 103 > 100
    const res = eng.apply({ type: "roll" }, 0);
    expect(res.ok).toBe(true);
    expect(res.state.players[0].position).toBe(97);
    expect(res.events.some((e) => e.type === "move-blocked")).toBe(true);
    expect(res.state.currentSeat).toBe(1);
    expect(res.state.extraTurn).toBe(false);
  });

  it("blocks movement on exact-100 overshoot and emits move-blocked", () => {
    const rng = mockRng([rollOf(5)]);
    const eng = new SnakeLadderEngine([p0, p1], rng);
    (eng.state as any).players[0].position = 98;
    const res = eng.apply({ type: "roll" }, 0);
    expect(res.ok).toBe(true);
    expect(res.state.players[0].position).toBe(98);
    expect(res.state.currentSeat).toBe(1);
    expect(res.events.some((e) => e.type === "move-blocked")).toBe(true);
  });

  it("cancels turn and rolls back to turnStartTile on three consecutive sixes", () => {
    const rng = mockRng([rollOf(6), rollOf(6), rollOf(6)]);
    const eng = new SnakeLadderEngine([p0, p1], rng);
    (eng.state as any).players[0].position = 2;

    const r1 = eng.apply({ type: "roll" }, 0);
    expect(r1.state.players[0].position).toBe(8);
    expect(r1.state.currentSeat).toBe(0);

    const r2 = eng.apply({ type: "roll" }, 0);
    expect(r2.state.players[0].position).toBe(14);
    expect(r2.state.currentSeat).toBe(0);

    const r3 = eng.apply({ type: "roll" }, 0);
    expect(r3.ok).toBe(true);
    expect(r3.state.players[0].position).toBe(2);
    expect(r3.state.currentSeat).toBe(1);
    expect(r3.state.consecutiveSixes).toBe(0);
    expect(r3.state.turnStartTile).toBeNull();
    expect(r3.events.some((e) => e.type === "three-sixes" && e.to === 2)).toBe(true);
  });

  it("bumps ALL opponents sharing a tile in a 4-player game", () => {
    const rng = mockRng([rollOf(4)]);
    const eng = new SnakeLadderEngine([p0, p1, p2, p3], rng);
    (eng.state as any).players[0].position = 1; // 1 + 4 = 5
    (eng.state as any).players[1].position = 5;
    (eng.state as any).players[2].position = 5;
    (eng.state as any).players[3].position = 12;

    const res = eng.apply({ type: "roll" }, 0);
    expect(res.ok).toBe(true);
    expect(res.state.players[0].position).toBe(5);
    expect(res.state.players[1].position).toBe(1);
    expect(res.state.players[2].position).toBe(1);
    expect(res.state.players[3].position).toBe(12);
    const bumpEvents = res.events.filter((e) => e.type === "bump");
    expect(bumpEvents).toHaveLength(2);
    expect(bumpEvents.map((e) => e.bumpedSeat).sort()).toEqual([1, 2]);
  });

  it("declares winner when a player reaches tile 100", () => {
    const rng = mockRng([0.99]);
    const eng = new SnakeLadderEngine([p0, p1], rng);
    (eng.state as any).players[0].position = 94;
    const res = eng.apply({ type: "roll" }, 0);
    expect(res.ok).toBe(true);
    expect(res.finished).toBe(true);
    expect(res.winnerSeats).toEqual([0]);
    expect(res.state.players[0].position).toBe(100);
    expect(res.state.players[0].finished).toBe(true);
  });

  it("excludes timed-out player and picks highest remaining leader in 4-player turn timeout", () => {
    const eng = new SnakeLadderEngine([p0, p1, p2, p3]);
    (eng.state as any).players[0].position = 20;
    (eng.state as any).players[1].position = 65;
    (eng.state as any).players[2].position = 90; // seat 2 times out!
    (eng.state as any).players[3].position = 40;
    (eng.state as any).currentSeat = 2;

    const res = eng.handleTimeout("turn", 2);
    expect(res.ok).toBe(true);
    expect(res.finished).toBe(true);
    expect(res.state.phase).toBe("finished");
    expect(res.winnerSeats).toEqual([1]); // seat 1 leads among remaining players
  });

  it("sets phase to finished on match timeout and handles ties", () => {
    const eng = new SnakeLadderEngine([p0, p1]);
    (eng.state as any).players[0].position = 50;
    (eng.state as any).players[1].position = 50;

    const res = eng.handleTimeout("match");
    expect(res.ok).toBe(true);
    expect(res.finished).toBe(true);
    expect(res.state.phase).toBe("finished");
    expect(res.winnerSeats).toEqual([0, 1]);
  });

  it("maintains valid, non-overlapping board snakes and ladders", () => {
    const snakeHeads = Object.keys(SNAKES).map(Number);
    const ladderStarts = Object.keys(LADDERS).map(Number);
    expect(snakeHeads).toHaveLength(9);
    expect(ladderStarts).toHaveLength(9);

    for (const [head, tail] of Object.entries(SNAKES)) {
      expect(Number(head)).toBeGreaterThan(tail);
      expect(Number(head)).toBeLessThan(100);
      expect(tail).toBeGreaterThanOrEqual(1);
    }
    for (const [start, end] of Object.entries(LADDERS)) {
      expect(end).toBeGreaterThan(Number(start));
      expect(Number(start)).toBeGreaterThan(1);
      expect(end).toBeLessThanOrEqual(100);
    }
    const overlap = snakeHeads.filter((h) => ladderStarts.includes(h));
    expect(overlap).toEqual([]);
  });

  it("SnakeLadderResultAdapter resolves score by seat even if players array is unsorted", () => {
    const adapter = new SnakeLadderResultAdapter();
    const state = {
      players: [
        { seat: 1, position: 77, finished: false },
        { seat: 0, position: 33, finished: false },
      ],
    };
    expect(adapter.getCurrentScore(state, 0)).toBe(33);
    expect(adapter.getCurrentScore(state, 1)).toBe(77);
  });
});
