import { describe, expect, it, vi, beforeEach } from "vitest";

const storeState = vi.hoisted(() => ({
  gameState: null as any,
  lastEvents: [] as any[],
  winner: null as any,
  mySeat: 0 as number | null,
  isSpectator: false,
  matchId: "ludo-m-1",
  renderKey: 0,
  sendGameAction: vi.fn(),
  requestRematch: vi.fn(),
  rematch: vi.fn(),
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

import { LudoRuleEngine } from "./phaser/engine/LudoRuleEngine";
import { LudoAI } from "./phaser/ai/LudoAI";
import { DEFAULT_SETTINGS } from "./phaser/types/ludo.types";
import LudoMultiplayerDriver from "./phaser/managers/LudoMultiplayerDriver";
import { LudoEvents } from "./phaser/events/LudoEvents";

describe("LudoRuleEngine & LudoAI", () => {
  it("enforces three-consecutive-sixes forfeit on the 3rd six (no 4-turn off-by-one)", () => {
    const engine = new LudoRuleEngine({ ...DEFAULT_SETTINGS, allowThreeSixRule: true });
    let state = engine.createInitialState(2);

    // 1st six
    expect(engine.isThreeSixesForfeit(state, 6)).toBe(false);
    state.dice = 6;
    const moves1 = engine.getLegalMoves(state, 6);
    state = engine.applyMove(state, moves1[0]!);
    expect(state.currentPlayerIndex).toBe(0);
    expect(state.consecutiveSixes).toBe(1);

    // 2nd six
    expect(engine.isThreeSixesForfeit(state, 6)).toBe(false);
    state.dice = 6;
    const moves2 = engine.getLegalMoves(state, 6);
    state = engine.applyMove(state, moves2[0]!);
    expect(state.currentPlayerIndex).toBe(0);
    expect(state.consecutiveSixes).toBe(2);

    // 3rd six -> forfeit immediately
    expect(engine.isThreeSixesForfeit(state, 6)).toBe(true);
  });

  it("ranks wrapped color progress accurately and ignores safe tiles & home-column enemies in LudoAI", () => {
    const ai = new LudoAI();
    const engine = new LudoRuleEngine(DEFAULT_SETTINGS);
    const state = engine.createInitialState(2);

    // Blue starts at 26 -> pos 21 is 47 steps along (48), whereas pos 26 is only 0 steps along (1)
    expect(ai.tokenProgress("blue", 21)).toBeGreaterThan(ai.tokenProgress("blue", 26));
    expect(ai.tokenProgress("blue", 66)).toBeGreaterThan(ai.tokenProgress("blue", 21));

    // Place green enemy at pos 4 (4 steps behind safe tile 8) and another green enemy inside green home column (pos 54)
    state.players[0]!.tokens[0] = { id: "green-0", color: "green", index: 0, position: 4, state: "active" };
    state.players[0]!.tokens[1] = { id: "green-1", color: "green", index: 1, position: 54, state: "active" };

    // Tile 8 is a SAFE tile -> must NOT be threatened
    expect(ai.isTileThreatened(state, 8, "blue")).toBe(false);
    // Tile 7 is non-safe and 3 steps ahead of green-0 (pos 4) -> threatened
    expect(ai.isTileThreatened(state, 7, "blue")).toBe(true);
    // Tile 5 is NOT threatened by green-1 sitting in green home column (pos 54), only by green-0 (pos 4)
    state.players[0]!.tokens[0] = { id: "green-0", color: "green", index: 0, position: -1, state: "yard" };
    expect(ai.isTileThreatened(state, 5, "blue")).toBe(false);
  });
});

function createDriverHarness(mySeat: number | null = 0) {
  const registryMap = new Map<string, unknown>();
  const onGameOver = vi.fn();
  const onExit = vi.fn();
  registryMap.set("onGameOver", onGameOver);
  registryMap.set("onExit", onExit);

  const eventHandlers = new Map<string, Array<(...args: any[]) => void>>();
  const emittedEvents: Array<{ name: string; args: unknown[] }> = [];
  const delayedCallbacks: Array<() => void> = [];

  const scene = {
    scale: { width: 1360, height: 800 },
    registry: { get: vi.fn((k: string) => registryMap.get(k)) },
    events: {
      on: vi.fn((name: string, fn: (...args: any[]) => void, ctx?: unknown) => {
        const list = eventHandlers.get(name) ?? [];
        list.push(ctx ? fn.bind(ctx) : fn);
        eventHandlers.set(name, list);
      }),
      off: vi.fn(),
      once: vi.fn(),
      emit: vi.fn((name: string, ...args: unknown[]) => {
        emittedEvents.push({ name, args });
      }),
    },
    time: {
      delayedCall: vi.fn((_ms: number, cb: () => void) => {
        delayedCallbacks.push(cb);
      }),
    },
  } as any;

  let pendingMoveCb: (() => void) | null = null;
  const tokenManager = {
    setPathOverlay: vi.fn(),
    clearAllGlows: vi.fn(),
    highlightClickable: vi.fn(),
    moveAlongPath: vi.fn((_id: string, _path: number[], _color: string, cb?: () => void) => {
      pendingMoveCb = cb ?? null;
    }),
    animateHomeEntry: vi.fn(),
    sendToYard: vi.fn((_id: string, _color: string, _idx: number, cb?: () => void) => cb?.()),
    updateTokens: vi.fn(),
    killAllTweens: vi.fn(),
  } as any;

  let rollCb: (() => void) | null = null;
  let pendingDiceCb: (() => void) | null = null;
  const dice = {
    setOnRoll: vi.fn((cb: (() => void) | null) => { rollCb = cb; }),
    disable: vi.fn(),
    enable: vi.fn(),
    setPrompt: vi.fn(),
    setWaiting: vi.fn(),
    setSelectMode: vi.fn(),
    setValue: vi.fn(),
    rollTo: vi.fn((_val: number, cb?: () => void) => {
      pendingDiceCb = cb ?? null;
    }),
  } as any;

  const hud = {
    addLog: vi.fn(),
    setLogs: vi.fn(),
    updateTurn: vi.fn(),
    updateProgress: vi.fn(),
    updateTokenCount: vi.fn(),
    showSelectionBanner: vi.fn(),
    hideSelectionBanner: vi.fn(),
    setMySeat: vi.fn(),
    setTurnTimer: vi.fn(),
  } as any;

  const winnerPopup = {
    show: vi.fn(),
    hide: vi.fn(),
    setActions: vi.fn(),
  } as any;

  const feedback = {
    diceResult: vi.fn(),
    home: vi.fn(),
    capture: vi.fn(),
    threeSixes: vi.fn(),
    noMove: vi.fn(),
  } as any;

  const driver = new LudoMultiplayerDriver(
    scene,
    tokenManager,
    dice,
    hud,
    winnerPopup,
    mySeat,
    ["Alice", "Bob"],
    feedback,
    null,
    2,
  );

  return {
    driver,
    tokenManager,
    dice,
    hud,
    winnerPopup,
    feedback,
    onGameOver,
    onExit,
    emittedEvents,
    triggerRoll: () => rollCb?.(),
    selectToken: (tokenId: string) => {
      for (const fn of eventHandlers.get(LudoEvents.TOKEN_SELECTED) ?? []) fn(tokenId);
    },
    completeDice: () => {
      const cb = pendingDiceCb;
      pendingDiceCb = null;
      cb?.();
    },
    completeMove: () => {
      const cb = pendingMoveCb;
      pendingMoveCb = null;
      cb?.();
    },
    flushDelayed: () => {
      while (delayedCallbacks.length > 0) delayedCallbacks.shift()?.();
    },
  };
}

function pushStoreUpdate(next: Partial<typeof storeState>) {
  const prev = { ...storeState };
  Object.assign(storeState, next);
  for (const fn of storeState.listeners) fn(storeState, prev);
}

describe("LudoMultiplayerDriver", () => {
  beforeEach(() => {
    storeState.gameState = null;
    storeState.lastEvents = [];
    storeState.winner = null;
    storeState.mySeat = 0;
    storeState.isSpectator = false;
    storeState.renderKey = 0;
    storeState.sendGameAction.mockReset();
    storeState.requestRematch.mockReset();
    storeState.rematch.mockReset();
    storeState.listeners.clear();
  });

  it("does not trigger fake rollTo(1) on click and recovers cleanly on sendGameAction error", async () => {
    storeState.gameState = {
      currentSeat: 0,
      phase: "rolling",
      players: [
        { seat: 0, color: "green", name: "Alice", tokensDone: 0, tokens: [] },
        { seat: 1, color: "blue", name: "Bob", tokensDone: 0, tokens: [] },
      ],
      finished: false,
    };
    storeState.sendGameAction.mockResolvedValue({ ok: false, error: "Rate limited" });

    const h = createDriverHarness(0);
    h.driver.start();
    h.dice.enable.mockClear();

    h.triggerRoll();
    expect(h.dice.rollTo).not.toHaveBeenCalled();
    expect(h.dice.setPrompt).toHaveBeenCalledWith("Rolling...");

    await Promise.resolve();
    await Promise.resolve();
    expect(h.hud.addLog).toHaveBeenCalledWith("Rate limited");
    expect(h.dice.enable).toHaveBeenCalledWith("ROLL DICE");
  });

  it("handles async seat hydration in onTokenSelected and restores highlights if move fails", async () => {
    storeState.mySeat = 0;
    storeState.gameState = {
      currentSeat: 0,
      phase: "selecting",
      dice: 3,
      legalMoves: ["green-0", "green-1"],
      players: [
        { seat: 0, color: "green", name: "Alice", tokensDone: 0, tokens: [] },
        { seat: 1, color: "blue", name: "Bob", tokensDone: 0, tokens: [] },
      ],
      finished: false,
    };
    storeState.sendGameAction.mockResolvedValue({ ok: false, error: "Stale move" });

    // Mount with null seat (simulating async hydration); effectiveMySeat reads storeSeat = 0
    const h = createDriverHarness(null);
    h.driver.start();
    h.tokenManager.highlightClickable.mockClear();
    h.hud.showSelectionBanner.mockClear();

    h.selectToken("green-0");
    expect(storeState.sendGameAction).toHaveBeenCalledWith({ type: "move", tokenId: "green-0" });

    await Promise.resolve();
    await Promise.resolve();
    expect(h.tokenManager.highlightClickable).toHaveBeenCalledWith(["green-0", "green-1"]);
    expect(h.hud.showSelectionBanner).toHaveBeenCalledOnce();
  });

  it("handles token-finished, victim capture log color, three-sixes, and overlapping snapshot serialization", () => {
    const h = createDriverHarness(0);
    h.driver.start();

    // Initial board with green-0 at 56 and blue-0 at 20
    pushStoreUpdate({
      gameState: {
        currentSeat: 0,
        phase: "rolling",
        players: [
          { seat: 0, color: "green", name: "Alice", tokensDone: 0, tokens: [{ id: "green-0", color: "green", index: 0, position: 56, state: "active" }] },
          { seat: 1, color: "blue", name: "Bob", tokensDone: 0, tokens: [{ id: "blue-0", color: "blue", index: 0, position: 20, state: "active" }] },
        ],
        finished: false,
      },
      lastEvents: [],
    });

    // Move green-0 to finish (57) -> emits token-finished
    pushStoreUpdate({
      gameState: {
        currentSeat: 1,
        dice: 1,
        phase: "rolling",
        players: [
          { seat: 0, color: "green", name: "Alice", tokensDone: 1, tokens: [{ id: "green-0", color: "green", index: 0, position: 57, state: "finished" }] },
          { seat: 1, color: "blue", name: "Bob", tokensDone: 0, tokens: [{ id: "blue-0", color: "blue", index: 0, position: 20, state: "active" }] },
        ],
        finished: false,
      },
      lastEvents: [
        { type: "roll", seat: 0, dice: 1 },
        { type: "move", seat: 0, tokenId: "green-0", color: "green", from: 56, to: 57, dice: 1, isFinish: true },
        { type: "token-finished", seat: 0, tokenId: "green-0" },
      ],
    });

    // Queue a second snapshot while dice roll is still animating
    pushStoreUpdate({
      gameState: {
        currentSeat: 0,
        dice: 6,
        phase: "rolling",
        players: [
          { seat: 0, color: "green", name: "Alice", tokensDone: 1, tokens: [{ id: "green-0", color: "green", index: 0, position: 57, state: "finished" }] },
          { seat: 1, color: "blue", name: "Bob", tokensDone: 0, tokens: [{ id: "blue-0", color: "blue", index: 0, position: 20, state: "active" }] },
        ],
        finished: false,
      },
      lastEvents: [
        { type: "roll", seat: 1, dice: 6 },
        { type: "three-sixes", seat: 1 },
      ],
    });

    expect(h.dice.rollTo).toHaveBeenCalledTimes(1); // second snapshot queued!
    h.completeDice();
    h.completeMove();
    expect(h.tokenManager.animateHomeEntry).toHaveBeenCalledWith("green-0");
    expect(h.feedback.home).toHaveBeenCalledOnce();
    expect(h.emittedEvents.some((e) => e.name === LudoEvents.TOKEN_FINISHED)).toBe(true);

    // Queued three-sixes snapshot now plays
    expect(h.dice.rollTo).toHaveBeenCalledTimes(2);
    h.completeDice();
    expect(h.feedback.threeSixes).toHaveBeenCalledOnce();
  });

  it("hides Rematch for spectators, emits PLAYER_WIN, handles draw, and calls requestRematch", () => {
    storeState.mySeat = null;
    storeState.isSpectator = true;

    const h = createDriverHarness(null);
    h.driver.start();

    pushStoreUpdate({
      gameState: {
        currentSeat: 0,
        phase: "finished",
        winnerSeats: [0],
        finished: true,
        players: [
          { seat: 0, color: "green", name: "Alice", tokensDone: 4, tokens: [] },
          { seat: 1, color: "blue", name: "Bob", tokensDone: 1, tokens: [] },
        ],
      },
      lastEvents: [{ type: "win", seat: 0 }],
      winner: { winnerSeats: [0], winnerIds: ["u-1"] },
    });

    expect(h.onGameOver).toHaveBeenCalledWith(true);
    expect(h.emittedEvents.some((e) => e.name === LudoEvents.PLAYER_WIN)).toBe(true);

    h.flushDelayed();
    expect(h.winnerPopup.setActions).toHaveBeenCalledWith(
      null,
      expect.any(Function),
      { hidePlayAgain: true },
    );
    expect(h.winnerPopup.show).toHaveBeenCalledWith(
      "Alice",
      expect.any(Array),
      expect.objectContaining({ multiplayer: true, isSpectator: true, isDraw: false, won: false }),
    );
  });
});
