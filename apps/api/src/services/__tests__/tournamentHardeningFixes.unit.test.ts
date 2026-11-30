import { describe, it, expect, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { calculatePrizes } from "@gaming-hub/shared";
import { pickTournamentDrawWinner } from "../tournamentEngine";
import { computeSustainableHourlyPrizePool } from "../tournamentSettlementService";
import { broadcastTournamentRoom, resetSocketBridge, socketBridge } from "../socketBridge";

describe("Tournament Hardening Fixes (Unit)", () => {
  describe("pickTournamentDrawWinner", () => {
    it("advances the player with the higher authoritative score on a draw", () => {
      const res = pickTournamentDrawWinner({
        playerAId: "u-a",
        playerBId: "u-b",
        scores: { "u-a": 120, "u-b": 150 },
        seedA: 1,
        seedB: 8,
      });
      expect(res).toEqual({
        winnerId: "u-b",
        loserId: "u-a",
        resultReason: "DRAW_TIEBREAK",
      });
    });

    it("breaks equal-score draws in favor of the higher seed (lower numeric seed)", () => {
      const res = pickTournamentDrawWinner({
        playerAId: "u-a",
        playerBId: "u-b",
        scores: { "u-a": 10, "u-b": 10 },
        seedA: 4,
        seedB: 2,
      });
      expect(res).toEqual({
        winnerId: "u-b",
        loserId: "u-a",
        resultReason: "DRAW_TIEBREAK",
      });
    });

    it("breaks equal-score and equal/missing-seed draws by earlier registration time", () => {
      const res = pickTournamentDrawWinner({
        playerAId: "u-a",
        playerBId: "u-b",
        scores: { "u-a": 0, "u-b": 0 },
        seedA: null,
        seedB: null,
        registeredAtA: new Date("2026-10-01T10:05:00Z"),
        registeredAtB: new Date("2026-10-01T10:01:00Z"),
      });
      expect(res).toEqual({
        winnerId: "u-b",
        loserId: "u-a",
        resultReason: "DRAW_TIEBREAK",
      });
    });

    it("falls back deterministically to playerAId when all criteria are equal", () => {
      const ts = new Date("2026-10-01T10:00:00Z");
      const res = pickTournamentDrawWinner({
        playerAId: "u-a",
        playerBId: "u-b",
        seedA: 3,
        seedB: 3,
        registeredAtA: ts,
        registeredAtB: ts,
      });
      expect(res).toEqual({
        winnerId: "u-a",
        loserId: "u-b",
        resultReason: "DRAW_TIEBREAK",
      });
    });
  });

  describe("computeSustainableHourlyPrizePool", () => {
    const standardDist = [
      { rank: 1, percentage: 50 },
      { rank: 2, percentage: 25 },
      { rank: 3, percentage: 15 },
      { rank: 4, percentage: 10 },
    ];

    it("caps under-filled paid hourly tiers to <= 90% of collected fees with exact integer split", () => {
      // Mini tier: entryFee 5, configured 400, only 8 players joined (40 collected -> 36 max -> aligned 20)
      const miniPool = computeSustainableHourlyPrizePool({
        configuredGrossPool: 400,
        entryFee: 5,
        playerCount: 8,
        distribution: standardDist,
      });
      expect(miniPool).toBeLessThanOrEqual(Math.floor(8 * 5 * 0.9));
      expect(miniPool).toBe(20);
      const miniSum = calculatePrizes(miniPool, standardDist).reduce((s, p) => s + p.amount, 0);
      expect(miniSum).toBe(miniPool);

      // Pro tier: entryFee 100, configured 90000, only 64 players joined (6400 collected -> 5760 max)
      const proPool = computeSustainableHourlyPrizePool({
        configuredGrossPool: 90_000,
        entryFee: 100,
        playerCount: 64,
        distribution: standardDist,
      });
      expect(proPool).toBe(5760);
      const proSum = calculatePrizes(proPool, standardDist).reduce((s, p) => s + p.amount, 0);
      expect(proSum).toBe(proPool);
    });

    it("keeps full configured prize pool when collected fees cover it", () => {
      const fullPool = computeSustainableHourlyPrizePool({
        configuredGrossPool: 400,
        entryFee: 5,
        playerCount: 90,
        distribution: standardDist,
      });
      expect(fullPool).toBe(400);
    });

    it("leaves free promotional tournaments untouched", () => {
      const freePool = computeSustainableHourlyPrizePool({
        configuredGrossPool: 10_000,
        entryFee: 0,
        playerCount: 8,
        distribution: standardDist,
      });
      expect(freePool).toBe(10_000);
    });
  });

  describe("broadcastTournamentRoom", () => {
    beforeEach(() => {
      resetSocketBridge();
    });

    it("records tournament-room broadcasts under tournament:<id> in test mode", async () => {
      await broadcastTournamentRoom("tour-123", "tournament:player-count-updated", {
        tournamentId: "tour-123",
        registeredPlayers: 12,
        maxPlayers: 100,
      });
      expect(socketBridge.calls).toEqual([
        {
          userId: "tournament:tour-123",
          event: "tournament:player-count-updated",
          payload: {
            tournamentId: "tour-123",
            registeredPlayers: 12,
            maxPlayers: 100,
          },
        },
      ]);
    });
  });

  describe("Route registration ordering & pagination guards", () => {
    it("registers /api/tournaments/stats and /api/tournaments/leaderboard before /api/tournaments/:id", () => {
      const src = fs.readFileSync(
        path.resolve(__dirname, "../../routes/tournaments.ts"),
        "utf8",
      );
      const statsIdx = src.indexOf('"/api/tournaments/stats"');
      const lbIdx = src.indexOf('"/api/tournaments/leaderboard"');
      const idIdx = src.indexOf('"/api/tournaments/:id"');
      expect(statsIdx).toBeGreaterThan(-1);
      expect(lbIdx).toBeGreaterThan(-1);
      expect(idIdx).toBeGreaterThan(-1);
      expect(statsIdx).toBeLessThan(idIdx);
      expect(lbIdx).toBeLessThan(idIdx);
    });
  });
});
