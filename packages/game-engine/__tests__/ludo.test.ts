import { describe, expect, it } from "vitest";
import { LudoEngine } from "../src/ludo/engine";
import { LudoResultAdapter } from "../src/adapters/LudoResultAdapter";
import type { RandomSource } from "../src/types";

function mockRng(sequence: number[]): RandomSource {
  let idx = 0;
  return () => {
    const val = sequence[idx % sequence.length];
    idx++;
    return val;
  };
}

function rollOf(face: 1 | 2 | 3 | 4 | 5 | 6): number {
  return (face - 0.5) / 6;
}

describe("LudoEngine", () => {
  const p0 = { userId: "user-1", seat: 0 };
  const p1 = { userId: "user-2", seat: 1 };
  const p2 = { userId: "user-3", seat: 2 };
  const p3 = { userId: "user-4", seat: 3 };

  it("initializes 2 players with green and blue tokens in yard", () => {
    const eng = new LudoEngine([p0, p1]);
    const state = eng.state;
    expect(state.phase).toBe("rolling");
    expect(state.currentSeat).toBe(0);
    expect(state.players).toHaveLength(2);
    expect(state.players[0].color).toBe("green");
    expect(state.players[1].color).toBe("blue");
    expect(state.players[0].tokens.every((t) => t.state === "yard")).toBe(true);
  });

  it("rejects action from player out of turn", () => {
    const eng = new LudoEngine([p0, p1]);
    const res = eng.apply({ type: "roll" }, 1);
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/not your turn/i);
  });

  it("auto-enters yard token on a 6 when all yard choices lead to start tile", () => {
    const rng = mockRng([0.99]);
    const eng = new LudoEngine([p0, p1], rng);
    const rollRes = eng.apply({ type: "roll" }, 0);
    expect(rollRes.ok).toBe(true);
    expect(rollRes.state.phase).toBe("rolling");
    expect(rollRes.state.currentSeat).toBe(0);
    expect(rollRes.state.players[0].tokens[0].position).toBe(0);
    expect(rollRes.state.players[0].tokens[0].state).toBe("active");
  });

  it("triggers selection phase when multiple distinct move destinations exist", () => {
    const rng = mockRng([0.0]); // roll 1
    const eng = new LudoEngine([p0, p1], rng);

    (eng.state as any).players[0].tokens[0].state = "active";
    (eng.state as any).players[0].tokens[0].position = 2;
    (eng.state as any).players[0].tokens[1].state = "active";
    (eng.state as any).players[0].tokens[1].position = 10;

    const rollRes = eng.apply({ type: "roll" }, 0);
    expect(rollRes.ok).toBe(true);
    expect(rollRes.state.dice).toBe(1);
    expect(rollRes.state.phase).toBe("selecting");
    expect(rollRes.state.legalMoves).toHaveLength(2);

    const moveRes = eng.apply({ type: "move", tokenId: "green-1" }, 0);
    expect(moveRes.ok).toBe(true);
    expect(moveRes.state.players[0].tokens[1].position).toBe(11);
  });

  it("passes turn when rolling a non-6 with all tokens in yard", () => {
    const rng = mockRng([0.1]);
    const eng = new LudoEngine([p0, p1], rng);
    const rollRes = eng.apply({ type: "roll" }, 0);
    expect(rollRes.ok).toBe(true);
    expect(rollRes.state.dice).toBe(1);
    expect(rollRes.state.currentSeat).toBe(1);
  });

  it("captures a single opponent token on a non-safe tile and emits capture", () => {
    const rng = mockRng([rollOf(3)]);
    const eng = new LudoEngine([p0, p1], rng);
    (eng.state as any).players[0].tokens[0] = { id: "green-0", color: "green", index: 0, position: 2, state: "active" };
    (eng.state as any).players[1].tokens[0] = { id: "blue-0", color: "blue", index: 0, position: 5, state: "active" };

    const res = eng.apply({ type: "roll" }, 0);
    expect(res.ok).toBe(true);
    expect(res.state.players[0].tokens[0].position).toBe(5);
    expect(res.state.players[1].tokens[0].state).toBe("yard");
    expect(res.state.players[1].tokens[0].position).toBe(-1);
    expect(res.events.some((e) => e.type === "capture" && e.capturedTokenId === "blue-0")).toBe(true);
  });

  it("does NOT capture an opponent token on a safe tile", () => {
    const rng = mockRng([rollOf(3)]);
    const eng = new LudoEngine([p0, p1], rng);
    (eng.state as any).players[0].tokens[0] = { id: "green-0", color: "green", index: 0, position: 5, state: "active" };
    // Tile 8 is a safe tile
    (eng.state as any).players[1].tokens[0] = { id: "blue-0", color: "blue", index: 0, position: 8, state: "active" };

    const res = eng.apply({ type: "roll" }, 0);
    expect(res.ok).toBe(true);
    expect(res.state.players[0].tokens[0].position).toBe(8);
    expect(res.state.players[1].tokens[0].state).toBe("active");
    expect(res.state.players[1].tokens[0].position).toBe(8);
    expect(res.events.some((e) => e.type === "capture")).toBe(false);
  });

  it("blocks landing on an opponent blockade (2+ stacked tokens on a non-safe tile)", () => {
    const rng = mockRng([rollOf(3)]);
    const eng = new LudoEngine([p0, p1], rng);
    (eng.state as any).players[0].tokens[0] = { id: "green-0", color: "green", index: 0, position: 2, state: "active" };
    (eng.state as any).players[1].tokens[0] = { id: "blue-0", color: "blue", index: 0, position: 5, state: "active" };
    (eng.state as any).players[1].tokens[1] = { id: "blue-1", color: "blue", index: 1, position: 5, state: "active" };

    const res = eng.apply({ type: "roll" }, 0);
    expect(res.ok).toBe(true);
    expect(res.state.players[0].tokens[0].position).toBe(2); // blocked -> no-move
    expect(res.state.currentSeat).toBe(1);
    expect(res.events.some((e) => e.type === "no-move")).toBe(true);
  });

  it("forfeits turn immediately on three consecutive sixes", () => {
    const rng = mockRng([rollOf(6), rollOf(6), rollOf(6)]);
    const eng = new LudoEngine([p0, p1], rng);

    const r1 = eng.apply({ type: "roll" }, 0); // auto-enters green-0 to 0
    expect(r1.state.currentSeat).toBe(0);
    expect(r1.state.consecutiveSixes).toBe(1);

    const r2 = eng.apply({ type: "roll" }, 0); // selecting: enter yard token vs advance green-0
    expect(r2.state.phase).toBe("selecting");
    const m2 = eng.apply({ type: "move", tokenId: "green-0" }, 0);
    expect(m2.state.currentSeat).toBe(0);
    expect(m2.state.consecutiveSixes).toBe(2);

    const r3 = eng.apply({ type: "roll" }, 0); // 3rd consecutive 6 -> forfeit
    expect(r3.ok).toBe(true);
    expect(r3.state.currentSeat).toBe(1);
    expect(r3.state.consecutiveSixes).toBe(0);
    expect(r3.events.some((e) => e.type === "three-sixes")).toBe(true);
  });

  it("prevents overshooting home finish in home column", () => {
    const rng = mockRng([rollOf(4)]);
    const eng = new LudoEngine([p0, p1], rng);
    // Green home col is 52..57; position 55 needs <= 2 to finish
    (eng.state as any).players[0].tokens[0] = { id: "green-0", color: "green", index: 0, position: 55, state: "active" };

    const res = eng.apply({ type: "roll" }, 0);
    expect(res.ok).toBe(true);
    expect(res.state.players[0].tokens[0].position).toBe(55);
    expect(res.state.currentSeat).toBe(1);
    expect(res.events.some((e) => e.type === "no-move")).toBe(true);
  });

  it("auto-executes single legal move and declares winner with complete end-state hygiene", () => {
    const rng = mockRng([0.0]); // roll = 1
    const eng = new LudoEngine([p0, p1], rng);
    const p0Tokens = (eng.state as any).players[0].tokens;
    p0Tokens[1].state = "finished";
    p0Tokens[1].position = 57;
    p0Tokens[2].state = "finished";
    p0Tokens[2].position = 57;
    p0Tokens[3].state = "finished";
    p0Tokens[3].position = 57;
    p0Tokens[0].state = "active";
    p0Tokens[0].position = 56;

    const rollRes = eng.apply({ type: "roll" }, 0);
    expect(rollRes.ok).toBe(true);
    expect(rollRes.finished).toBe(true);
    expect(rollRes.winnerSeats).toEqual([0]);
    expect(rollRes.state.phase).toBe("finished");
    expect(rollRes.state.gameOver).toBe(true);
    expect(rollRes.state.endReason).toBe("win");
    expect(rollRes.state.turnStartedAtMs).toBeNull();
  });

  it("resolves match timeout accurately on real LudoTokenView finished & home-column states", () => {
    const eng = new LudoEngine([p0, p1]);
    // Seat 0 (green): 1 finished token (state: "finished", position: 57) -> must beat Seat 1!
    (eng.state as any).players[0].tokens[0] = { id: "green-0", color: "green", index: 0, position: 57, state: "finished" };
    (eng.state as any).players[0].tokensDone = 1;
    // Seat 1 (blue): 1 active token at position 46 (20 steps from blue start 26)
    (eng.state as any).players[1].tokens[0] = { id: "blue-0", color: "blue", index: 0, position: 46, state: "active" };

    const res = eng.handleTimeout("match");
    expect(res.ok).toBe(true);
    expect(res.finished).toBe(true);
    expect(res.state.phase).toBe("finished");
    expect(res.winnerSeats).toEqual([0]);
  });

  it("LudoResultAdapter scores real LudoTokenView states accurately across canonical colors and unsorted seats", () => {
    const adapter = new LudoResultAdapter();
    const state = {
      players: [
        {
          seat: 1,
          color: "blue",
          tokens: [
            { id: "blue-0", color: "blue", index: 0, position: 69, state: "finished" }, // 57
            { id: "blue-1", color: "blue", index: 1, position: 66, state: "active" },   // home col offset 2 -> 54
            { id: "blue-2", color: "blue", index: 2, position: -1, state: "yard" },     // 0
            { id: "blue-3", color: "blue", index: 3, position: -1, state: "yard" },     // 0
          ],
        },
        {
          seat: 0,
          color: "green",
          tokens: [
            { id: "green-0", color: "green", index: 0, position: 20, state: "active" }, // 1 + 20 = 21
            { id: "green-1", color: "green", index: 1, position: -1, state: "yard" },
            { id: "green-2", color: "green", index: 2, position: -1, state: "yard" },
            { id: "green-3", color: "green", index: 3, position: -1, state: "yard" },
          ],
        },
      ],
    };

    expect(adapter.getCurrentScore(state, 0)).toBe(21);
    expect(adapter.getCurrentScore(state, 1)).toBe(111);
    const tl = adapter.calculateTimeLimitResult(state, [p0, p1]);
    expect(tl.winnerSeats).toEqual([1]);
    expect(tl.isDraw).toBe(false);
  });

  it("rotates turns across all 4 players in canonical color order", () => {
    const rng = mockRng([rollOf(1), rollOf(2), rollOf(3), rollOf(4)]);
    const eng = new LudoEngine([p0, p1, p2, p3], rng);
    expect(eng.state.players.map((p) => p.color)).toEqual(["green", "yellow", "blue", "red"]);

    expect(eng.apply({ type: "roll" }, 0).state.currentSeat).toBe(1);
    expect(eng.apply({ type: "roll" }, 1).state.currentSeat).toBe(2);
    expect(eng.apply({ type: "roll" }, 2).state.currentSeat).toBe(3);
    expect(eng.apply({ type: "roll" }, 3).state.currentSeat).toBe(0);
  });
});
