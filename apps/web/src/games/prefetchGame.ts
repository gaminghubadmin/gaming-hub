import type { GameId } from "@gaming-hub/shared";

const loaders: Record<GameId, () => Promise<unknown>> = {
  "snake-ladder": () => import("./snake-ladder"),
  ludo: () => import("./ludo/LudoGame"),
  chess: () => import("./chess/ChessGame"),
  carrom: () => import("./carrom/CarromGame"),
  "fruit-ninja": () => import("./fruit-ninja/FruitNinjaGame"),
  "bubble-shooter": () => import("./bubble-shooter/BubbleShooterGame"),
  "table-tennis": () => import("./table-tennis/TableTennisGame"),
  "snake-vs-worms": () => import("./snake-vs-worms/SnakeVsWormsGame"),
  snooker: () => import("./snooker/SnookerGame"),
};

const prefetched = new Set<string>();

/** Warm up a game's lazy bundle while players wait in the lobby so board load acks are instant. */
export function prefetchGame(gameId: string | undefined): void {
  if (!gameId || prefetched.has(gameId) || typeof document === "undefined") return;
  const loader = loaders[gameId as GameId];
  if (!loader) return;
  prefetched.add(gameId);
  void loader().catch(() => {
    prefetched.delete(gameId);
  });
}
