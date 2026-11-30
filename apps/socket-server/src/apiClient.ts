import { env } from "./env";
import type { MatchFundingRequest } from "@gaming-hub/shared";
import type { RoomRuntime } from "@gaming-hub/multiplayer";

interface ApiResponse<T> {
  ok: boolean;
  data?: T;
  error?: { code: string; message: string };
}

async function internalRequest<T>(
  method: "POST",
  path: string,
  data: Record<string, unknown> = {},
): Promise<T> {
  const response = await fetch(`${env.API_URL}${path}`, {
    method,
    headers: {
      "x-internal-key": env.INTERNAL_API_KEY,
      "content-type": "application/json",
    },
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(10_000),
  });

  const body = (await response.json().catch(() => ({}))) as ApiResponse<T>;

  if (!response.ok || !body.ok) {
    const message = body.error?.message ?? `Internal API error ${response.status}`;
    throw new Error(message);
  }

  return (body.data ?? body) as T;
}

/** Atomically creates the match record, player entries, and debits entry stakes. */
export function createAndFundMatch(params: MatchFundingRequest) {
  return internalRequest<{ ok: true; status: string; matchId: string }>(
    "POST",
    "/internal/matches/create-and-fund",
    { ...params },
  );
}

/** Include the framework's in-memory room so the API can persist its FK. */
export function createAndFundRoomMatch(room: RoomRuntime, matchId: string) {
  const participants = [...room.players.values()].filter(p => !p.isSpectator && p.seat !== null);
  return createAndFundMatch({
    matchId,
    roomId: room.id,
    gameId: room.config.gameId,
    stake: room.config.stake,
    players: participants.map(p => ({ userId: p.userId || p.id, seat: p.seat! })),
    room: {
      code: room.code,
      hostId: room.hostId,
      isPrivate: room.config.isPrivate,
      minPlayers: room.config.minPlayers,
      maxPlayers: room.config.maxPlayers,
      settings: JSON.parse(JSON.stringify({ ...room.config.settings, ...(room.lifecyclePhase ? { requiresGameStartValidation: true } : {}) })),
    },
  });
}

/** Debits every participant's entry stake and marks the match ACTIVE. */
export function holdWagers(matchId: string) {
  return internalRequest<{ ok: true; status: string }>(
    "POST",
    `/internal/matches/${matchId}/hold-wagers`,
  );
}

/** Credits winners, updates stats/achievements and marks the match FINISHED. */
export function settleMatch(
  matchId: string,
  options: {
    winnerIds?: string[];
    scores?: Record<string, number>;
    resultType?: "WIN" | "LOSS" | "DRAW" | "FORFEIT";
    rated?: boolean;
    reason?: string;
  } = {},
) {
  return internalRequest<{
    ok: true;
    result: {
      matchId: string;
      winners: string[];
      pot: number;
      payouts: { userId: string; amount: number }[];
      newlyUnlocked: { code: string; title: string; icon: string }[];
    };
  }>("POST", `/internal/matches/${matchId}/settle`, options);
}

/** Cancels a match and refunds entry wagers safely. */
export function cancelMatch(matchId: string, reason?: string) {
  return internalRequest<{ ok: true; status: string }>(
    "POST",
    `/internal/matches/${matchId}/cancel`,
    { reason },
  );
}

/**
 * Reports the result of a tournament match to the API, which drives
 * automatic bracket advancement, round completion, and settlement.
 * Retries up to 3 times on failure before giving up (scheduler will
 * independently recover the result).
 */
export async function reportTournamentMatchResult(params: {
  matchId: string;
  tournamentId: string;
  roundId: string;
  winnerId?: string;
  loserId?: string;
  scores?: Record<string, number>;
  isDraw?: boolean;
}): Promise<void> {
  const MAX_RETRIES = 3;
  const RETRY_DELAY_MS = 1_000;

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      await internalRequest<{ ok: true }>(
        "POST",
        "/internal/tournament/match-result",
        params as Record<string, unknown>,
      );
      return; // Success
    } catch (error) {
      console.error("TOURNAMENT_RESULT_DELIVERY_RETRY");
      if (attempt < MAX_RETRIES) {
        await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS * attempt));
      }
    }
  }

  throw new Error("TOURNAMENT_RESULT_DELIVERY_PENDING");
}

