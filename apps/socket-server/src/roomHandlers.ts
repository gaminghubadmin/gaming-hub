import type { Socket } from "socket.io";
import type { MultiplayerFramework } from "@gaming-hub/multiplayer";
import { AppError, isGameId, type GameId } from "@gaming-hub/shared";
import type { ClientToServerEvents, ServerToClientEvents, InterServerEvents, SocketErrorPayload } from "@gaming-hub/socket";

type RoomSocket = Socket<ClientToServerEvents, ServerToClientEvents, InterServerEvents>;
type ErrorAck = (response: { ok: false; error: SocketErrorPayload }) => void;

/** Register the authenticated connection's room lifecycle with the shared guards. */
export function registerRoomLifecycleHandlers(
  socket: RoomSocket,
  framework: MultiplayerFramework,
  userId: string,
  guard: (ack: ErrorAck | undefined, task: () => Promise<void>) => Promise<void>,
  assertFeatureEnabled: (flag: string, label: string) => Promise<void>,
  onJoin?: (roomId: string) => void,
  assertGameEnabledFn?: (gameId: GameId, stake: number) => Promise<unknown>,
): void {
  socket.on("room:create", (payload, ack) =>
    void guard(ack, async () => {
      await assertFeatureEnabled("games.enabled", "Games");
      const stake = Number(payload.stake ?? 0);
      if (typeof payload.gameId !== "string" || !isGameId(payload.gameId) || !Number.isSafeInteger(stake) || stake < 0) {
        throw new AppError("VALIDATION_ERROR", "Invalid room game or stake", 400);
      }
      if (stake > 0) {
        await assertFeatureEnabled("games.realMoney", "Real-money play");
      } else {
        await assertFeatureEnabled("games.practice", "Practice mode");
      }
      if (assertGameEnabledFn) {
        await assertGameEnabledFn(payload.gameId, stake);
      }
      if (
        payload.settings &&
        typeof payload.settings === "object" &&
        Object.keys(payload.settings).some(
          (k) => k.startsWith("tournament") || ["configSnapshot", "pendingMatchId", "engineVersion", "requiresGameStartValidation"].includes(k),
        )
      ) {
        throw new AppError("VALIDATION_ERROR", "Reserved room settings cannot be supplied by clients", 400);
      }

      // Remove from matchmaking if in queue
      framework.matchmakingManager.removeFromQueue(userId);

      const room = await framework.roomManager.createRoom({
        gameId: payload.gameId,
        hostId: userId,
        hostSocket: socket,
        isPrivate: payload.isPrivate,
        stake,
        maxPlayers: payload.maxPlayers ?? 4,
        settings: payload.settings,
      });

      ack?.({ ok: true, data: framework.syncManager.serializeRoom(room) });
    }),
  );

  socket.on("room:join", (payload, ack) =>
    void guard(ack, async () => {
      await assertFeatureEnabled("games.enabled", "Games");
      if (payload.asSpectator) {
        await assertFeatureEnabled("games.spectator", "Spectator mode");
      }

      // Remove from matchmaking if in queue
      framework.matchmakingManager.removeFromQueue(userId);

      const room = await framework.roomManager.joinRoom({
        roomId: payload.roomId,
        code: payload.code,
        playerId: userId,
        socket,
        asSpectator: payload.asSpectator,
        password: typeof (payload as { password?: unknown }).password === "string" ? (payload as { password?: string }).password : undefined,
      });

      onJoin?.(room.id);

      ack?.({ ok: true, data: framework.syncManager.serializeRoom(room) });
    }),
  );

  socket.on("room:ready", (payload, ack) =>
    void guard(ack, async () => {
      await framework.roomManager.setPlayerReady(payload.roomId, userId, payload.ready);
      const room = framework.roomManager.getRoom(payload.roomId);
      if (!room) throw new AppError("ROOM_NOT_FOUND", "Room not found");
      ack?.({ ok: true, data: framework.syncManager.serializeRoom(room) });
    }),
  );

  socket.on("room:start", (payload, ack) =>
    void guard(ack, async () => {
      await assertFeatureEnabled("games.enabled", "Games");
      await framework.matchManager.startMatch({
        roomId: payload.roomId,
        startedBy: userId,
      });
      const room = framework.roomManager.getRoom(payload.roomId);
      if (!room) throw new AppError("ROOM_NOT_FOUND", "Room not found");
      ack?.({ ok: true, data: framework.syncManager.serializeRoom(room) });
    }),
  );
}
