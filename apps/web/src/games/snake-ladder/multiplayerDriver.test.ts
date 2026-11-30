import { describe, expect, it, vi, beforeEach } from "vitest";

const storeState = vi.hoisted(() => ({
  gameState: null as any,
  lastEvents: [] as any[],
  winner: null as any,
  matchId: "m-1",
  renderKey: 0,
  sendGameAction: vi.fn(),
  requestRematch: vi.fn(),
  rematch: vi.fn(),
  leaveRoom: vi.fn(),
  listeners: new Set<(state: any, prev: any) => void>(),
}));

vi.mock("phaser", () => ({
  default: {
    Scenes: { Events: { SHUTDOWN: "shutdown" } },
  },
}));

vi.mock("../../store/multiplayerStore", () => ({
  useMultiplayerStore: {
    getState: () => storeState,
    subscribe: (fn: (state: any, prev: any) => void) => {
      storeState.listeners.add(fn);
      return () => storeState.listeners.delete(fn);
    },
  },
}));

import MultiplayerDriver from "./phaser/managers/MultiplayerDriver";
import { GameEvents } from "./phaser/events/GameEvents";

function createHarness(mySeat: number | null = 0) {
  const registryMap = new Map<string, unknown>();
  const onGameOver = vi.fn();
  const onExit = vi.fn();
  registryMap.set("onGameOver", onGameOver);
  registryMap.set("onExit", onExit);

  const delayedCallbacks: Array<() => void> = [];
  const emittedEvents: Array<{ name: string; args: unknown[] }> = [];

  const scene = {
    registry: { get: vi.fn((k: string) => registryMap.get(k)) },
    events: {
      once: vi.fn(),
      emit: vi.fn((name: string, ...args: unknown[]) => {
        emittedEvents.push({ name, args });
      }),
    },
    tweens: { killAll: vi.fn() },
    time: {
      delayedCall: vi.fn((_ms: number, cb: () => void) => {
        delayedCallbacks.push(cb);
      }),
    },
  } as any;

  const board = {
    getTilePosition: vi.fn((tile: number) => ({ x: tile * 10, y: tile * 5 })),
  } as any;

  const playerRecords = new Map<number, { id: number; name: string; tile: number }>([
    [1, { id: 1, name: "Alice", tile: 1 }],
    [2, { id: 2, name: "Bob", tile: 1 }],
    [3, { id: 3, name: "Cara", tile: 1 }],
  ]);

  let pendingMoveComplete: (() => void) | null = null;
  const players = {
    getPlayer: vi.fn((id: number) => playerRecords.get(id)),
    placeAt: vi.fn((id: number, tile: number) => {
      const p = playerRecords.get(id);
      if (p) p.tile = tile;
    }),
    movePlayer: vi.fn((id: number, steps: number, cb?: () => void) => {
      const p = playerRecords.get(id);
      if (p) p.tile += steps;
      pendingMoveComplete = cb ?? null;
    }),
    snapToTile: vi.fn((id: number, tile: number, cb?: () => void) => {
      const p = playerRecords.get(id);
      if (p) p.tile = tile;
      cb?.();
    }),
    animateAlongPath: vi.fn((_id: number, _path: unknown[], cb?: () => void) => cb?.()),
    setActivePlayer: vi.fn(),
  } as any;

  let rollCallback: (() => void) | null = null;
  const dice = {
    setOnRoll: vi.fn((cb: (() => void) | null) => {
      rollCallback = cb;
    }),
    disable: vi.fn(),
    enable: vi.fn(),
    setPrompt: vi.fn(),
    rollTo: vi.fn(),
    setValue: vi.fn(),
  } as any;

  const hud = {
    addLog: vi.fn(),
    setLogs: vi.fn(),
    updateTurn: vi.fn(),
    updatePlayerTile: vi.fn(),
    setTurnTimer: vi.fn(),
  } as any;

  const snakeManager = {
    triggerSnakeReaction: vi.fn(),
    getSnakePath: vi.fn(() => []),
    animateHighlightOut: vi.fn(),
  } as any;

  const ladderManager = {
    highlightLadder: vi.fn(),
    getLadderPath: vi.fn(() => []),
    unhighlightAll: vi.fn(),
  } as any;

  const feedback = {
    overshoot: vi.fn(),
    threeSixes: vi.fn(),
    snakeHit: vi.fn(),
    ladderClimb: vi.fn(),
  } as any;

  const winnerPopup = {
    show: vi.fn(),
    hide: vi.fn(),
    setActions: vi.fn(),
  } as any;

  const driver = new MultiplayerDriver(
    scene,
    board,
    players,
    dice,
    hud,
    snakeManager,
    ladderManager,
    feedback,
    winnerPopup,
    mySeat,
  );

  return {
    driver,
    scene,
    board,
    players,
    dice,
    hud,
    feedback,
    winnerPopup,
    onGameOver,
    emittedEvents,
    triggerRoll: () => rollCallback?.(),
    flushDelayed: () => {
      while (delayedCallbacks.length > 0) {
        delayedCallbacks.shift()?.();
      }
    },
    completeMove: () => {
      const cb = pendingMoveComplete;
      pendingMoveComplete = null;
      cb?.();
    },
  };
}

function pushStoreUpdate(next: Partial<typeof storeState>) {
  const prev = { ...storeState };
  Object.assign(storeState, next);
  for (const fn of storeState.listeners) {
    fn(storeState, prev);
  }
}

describe("MultiplayerDriver", () => {
  beforeEach(() => {
    storeState.gameState = null;
    storeState.lastEvents = [];
    storeState.winner = null;
    storeState.renderKey = 0;
    storeState.sendGameAction.mockReset();
    storeState.requestRematch.mockReset();
    storeState.rematch.mockReset();
    storeState.listeners.clear();
  });

  it("unlocks dice dynamically when seat hydrates asynchronously via setMySeat", () => {
    storeState.gameState = {
      currentSeat: 0,
      players: [
        { seat: 0, position: 1, finished: false },
        { seat: 1, position: 1, finished: false },
      ],
      finished: false,
    };

    const h = createHarness(null); // Initially null before room hydrates
    h.driver.start();
    expect(h.dice.setPrompt).toHaveBeenLastCalledWith("Spectating...");
    expect(h.dice.enable).not.toHaveBeenCalled();

    h.driver.setMySeat(0);
    expect(h.dice.enable).toHaveBeenCalledOnce();
    expect(h.dice.setPrompt).toHaveBeenLastCalledWith("ROLL DICE");
  });

  it("re-enables dice if sendGameAction rejects transiently", async () => {
    storeState.gameState = {
      currentSeat: 0,
      players: [
        { seat: 0, position: 1, finished: false },
        { seat: 1, position: 1, finished: false },
      ],
      finished: false,
    };
    storeState.sendGameAction.mockResolvedValue({ ok: false, error: "Action too frequent" });

    const h = createHarness(0);
    h.driver.start();
    h.dice.enable.mockClear();

    h.triggerRoll();
    await Promise.resolve();
    await Promise.resolve();

    expect(h.hud.addLog).toHaveBeenCalledWith("Action too frequent");
    expect(h.dice.enable).toHaveBeenCalledOnce();
  });

  it("shows overshoot feedback on move-blocked and rollback on three-sixes", () => {
    const h = createHarness(0);
    h.driver.start();

    pushStoreUpdate({
      gameState: {
        currentSeat: 1,
        dice: 5,
        players: [
          { seat: 0, position: 98, finished: false },
          { seat: 1, position: 1, finished: false },
        ],
        finished: false,
      },
      lastEvents: [
        { type: "roll", seat: 0, dice: 5 },
        { type: "move-blocked", seat: 0, from: 98, to: 98, dice: 5 },
      ],
    });
    expect(h.feedback.overshoot).toHaveBeenCalledOnce();
    h.flushDelayed();

    pushStoreUpdate({
      gameState: {
        currentSeat: 1,
        dice: 6,
        players: [
          { seat: 0, position: 10, finished: false },
          { seat: 1, position: 1, finished: false },
        ],
        finished: false,
      },
      lastEvents: [
        { type: "roll", seat: 0, dice: 6 },
        { type: "three-sixes", seat: 0, from: 22, to: 10 },
      ],
    });
    expect(h.feedback.threeSixes).toHaveBeenCalledOnce();
    h.flushDelayed();
    expect(h.players.snapToTile).toHaveBeenCalledWith(1, 10, expect.any(Function));
  });

  it("serializes overlapping snapshots while an animation is running", () => {
    const h = createHarness(0);
    h.driver.start();

    pushStoreUpdate({
      gameState: {
        currentSeat: 1,
        dice: 4,
        players: [
          { seat: 0, position: 5, finished: false },
          { seat: 1, position: 1, finished: false },
        ],
        finished: false,
      },
      lastEvents: [
        { type: "roll", seat: 0, dice: 4 },
        { type: "move", seat: 0, from: 1, to: 5, dice: 4 },
      ],
    });

    // Second snapshot arrives before first animation completes
    pushStoreUpdate({
      gameState: {
        currentSeat: 0,
        dice: 3,
        players: [
          { seat: 0, position: 5, finished: false },
          { seat: 1, position: 4, finished: false },
        ],
        finished: false,
      },
      lastEvents: [
        { type: "roll", seat: 1, dice: 3 },
        { type: "move", seat: 1, from: 1, to: 4, dice: 3 },
      ],
    });

    // Only the first movePlayer should have started so far
    expect(h.players.movePlayer).toHaveBeenCalledTimes(1);

    // Finish first animation -> queued snapshot starts cleanly
    h.completeMove();
    expect(h.players.movePlayer).toHaveBeenCalledTimes(2);
    h.completeMove();
    expect(h.hud.updatePlayerTile).toHaveBeenCalledWith(2, 4);
  });

  it("renders draw and spectator popups properly, emits PLAYER_WIN, and hides Rematch for spectators", () => {
    const h = createHarness(null); // spectator
    h.driver.start();

    pushStoreUpdate({
      gameState: {
        currentSeat: 0,
        players: [
          { seat: 0, position: 100, finished: true },
          { seat: 1, position: 40, finished: false },
        ],
        winnerSeats: [0],
        finished: true,
      },
      lastEvents: [{ type: "win", seat: 0 }],
      winner: { winnerSeats: [0], winnerIds: ["u-1"] },
    });

    expect(h.onGameOver).toHaveBeenCalledWith(true);
    expect(h.emittedEvents.some((e) => e.name === GameEvents.PLAYER_WIN)).toBe(true);

    h.flushDelayed();
    expect(h.winnerPopup.show).toHaveBeenCalledWith(
      "Alice",
      expect.any(Array),
      expect.objectContaining({ mode: "multiplayer", isSpectator: true, isDraw: false, won: false }),
    );
    expect(h.winnerPopup.setActions).toHaveBeenCalledWith(
      null,
      expect.any(Function),
      { hidePlayAgain: true },
    );
  });

  it("renders MATCH DRAW when match ends with empty winnerSeats and calls requestRematch on rematch", () => {
    const h = createHarness(0);
    h.driver.start();

    pushStoreUpdate({
      gameState: {
        currentSeat: 0,
        players: [
          { seat: 0, position: 50, finished: false },
          { seat: 1, position: 50, finished: false },
        ],
        winnerSeats: [],
        finished: true,
      },
      lastEvents: [{ type: "draw-accept", seat: 1 }],
      winner: { winnerSeats: [], winnerIds: [] },
    });

    h.flushDelayed();
    expect(h.winnerPopup.show).toHaveBeenCalledWith(
      "Alice",
      expect.any(Array),
      expect.objectContaining({ mode: "multiplayer", isDraw: true, won: false, isSpectator: false }),
    );
    const onRematch = h.winnerPopup.setActions.mock.calls.at(-1)?.[0] as (() => void);
    expect(typeof onRematch).toBe("function");
    onRematch();
    expect(storeState.requestRematch).toHaveBeenCalledOnce();
  });

  it("shows paused prompt & turn timer state and resets HUD tiles on fresh rematch", () => {
    const h = createHarness(0);
    h.driver.start();

    pushStoreUpdate({
      gameState: {
        currentSeat: 0,
        paused: true,
        players: [
          { seat: 0, position: 50, finished: false },
          { seat: 1, position: 25, finished: false },
        ],
        finished: false,
      },
      lastEvents: [],
    });

    expect(h.dice.setPrompt).toHaveBeenLastCalledWith("Match Paused");
    expect(h.hud.setTurnTimer).toHaveBeenLastCalledWith(null, 5000, true);

    // Fresh rematch snapshot
    pushStoreUpdate({
      gameState: {
        currentSeat: 0,
        dice: null,
        paused: false,
        turnRemainingMs: 28000,
        turnTimerConfig: { turnDurationMs: 30000, warningThresholdMs: 5000 },
        players: [
          { seat: 0, position: 1, finished: false },
          { seat: 1, position: 1, finished: false },
        ],
        finished: false,
      },
      lastEvents: [],
    });

    expect(h.hud.updatePlayerTile).toHaveBeenCalledWith(1, 1);
    expect(h.hud.updatePlayerTile).toHaveBeenCalledWith(2, 1);
    expect(h.hud.setTurnTimer).toHaveBeenLastCalledWith(28000, 5000, false);
  });
});
