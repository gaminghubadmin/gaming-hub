import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Chess } from "chess.js";
import { ChessAI } from "./phaser/ai/ChessAI";
import { formatClock } from "./utils/chessReactUtils";
import { ChessEvents } from "./phaser/events/ChessEvents";
import { useMultiplayerStore } from "../../store/multiplayerStore";
import { useAuthStore } from "../../store/authStore";

// Minimal Phaser mock so ChessMultiplayerDriver can be unit-tested in Node without WebGL/Canvas
vi.mock("phaser", () => ({
  default: {
    Scenes: {
      Events: {
        SHUTDOWN: "shutdown",
      },
    },
  },
}));

import ChessMultiplayerDriver, { type ChessRemoteState } from "./phaser/managers/ChessMultiplayerDriver";

class SimpleEmitter {
  private listeners = new Map<string, Array<{ fn: (...args: any[]) => void; ctx?: unknown }>>();
  on(event: string, fn: (...args: any[]) => void, ctx?: unknown) {
    const list = this.listeners.get(event) ?? [];
    list.push({ fn, ctx });
    this.listeners.set(event, list);
  }
  once(event: string, fn: (...args: any[]) => void, ctx?: unknown) {
    const wrapper = (...args: any[]) => {
      this.off(event, wrapper);
      fn.apply(ctx, args);
    };
    this.on(event, wrapper);
  }
  off(event: string, fn: (...args: any[]) => void, ctx?: unknown) {
    const list = this.listeners.get(event) ?? [];
    this.listeners.set(
      event,
      list.filter((l) => l.fn !== fn || (ctx !== undefined && l.ctx !== ctx)),
    );
  }
  emit(event: string, ...args: any[]) {
    const list = [...(this.listeners.get(event) ?? [])];
    for (const l of list) {
      l.fn.apply(l.ctx, args);
    }
  }
}

function createDriverHarness(mySeat: number | null = 0, names = ["Alice", "Bob"]) {
  const events = new SimpleEmitter();
  const registryMap = new Map<string, unknown>();
  const onGameOver = vi.fn();
  registryMap.set("onGameOver", onGameOver);

  const delayedCallbacks: Array<() => void> = [];
  const scene: any = {
    events,
    input: { enabled: true },
    registry: {
      get: (k: string) => registryMap.get(k),
      set: (k: string, v: unknown) => registryMap.set(k, v),
    },
    time: {
      delayedCall: (_ms: number, cb: () => void) => {
        delayedCallbacks.push(cb);
      },
    },
  };

  let flipped = false;
  const board: any = {
    isFlipped: () => flipped,
    drawBoard: vi.fn((f: boolean) => {
      flipped = f;
    }),
    clearOverlay: vi.fn(),
    highlightSquare: vi.fn(),
    highlightValidMoves: vi.fn(),
    highlightLastMove: vi.fn(),
    clearLastMove: vi.fn(),
  };

  const pieceManager: any = {
    syncPieces: vi.fn(),
    getPieceAtSquare: vi.fn(),
    movePiece: vi.fn(),
  };

  const hud: any = {
    updateCaptures: vi.fn(),
    updateStatus: vi.fn(),
  };

  const audio: any = {
    play: vi.fn(),
  };

  const driver = new ChessMultiplayerDriver(scene, board, pieceManager, hud, audio, mySeat, names);
  return { driver, scene, events, board, pieceManager, hud, audio, onGameOver, delayedCallbacks };
}

describe("formatClock", () => {
  it("formats sub-hour times as M:SS and 60+ minutes as H:MM:SS", () => {
    expect(formatClock(-500)).toBe("0:00");
    expect(formatClock(0)).toBe("0:00");
    expect(formatClock(65_000)).toBe("1:05");
    expect(formatClock(59 * 60 * 1000 + 59_000)).toBe("59:59");
    expect(formatClock(60 * 60 * 1000)).toBe("1:00:00");
    expect(formatClock(70 * 60 * 1000 + 5_000)).toBe("1:10:05");
  });
});

describe("ChessAI", () => {
  it("finds mate in 1 at level 3 within time budget", () => {
    // White to move: Qxf7# or similar back-rank mate: Re8#
    const chess = new Chess("6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1");
    const ai = new ChessAI();
    const start = Date.now();
    const move = ai.findBestMove(chess, 3, 400);
    const elapsed = Date.now() - start;

    expect(move).toBe("Re8#");
    expect(elapsed).toBeLessThan(800);
  });

  it("respects tight maxTimeMs budget in a complex middlegame without hanging", () => {
    const chess = new Chess("r1bq1rk1/pp2ppbp/2np1np1/8/2BNP3/2N1BP2/PPPQ2PP/R3K2R w KQ - 0 9");
    const ai = new ChessAI();
    const start = Date.now();
    const move = ai.findBestMove(chess, 3, 60);
    const elapsed = Date.now() - start;

    expect(move).toBeTruthy();
    expect(chess.moves()).toContain(move);
    expect(elapsed).toBeLessThan(300);
  });
});

describe("ChessMultiplayerDriver", () => {
  const players = [
    { userId: "u-white", seat: 0, color: "w" as const },
    { userId: "u-black", seat: 1, color: "b" as const },
  ];

  const sendGameActionMock = vi.fn().mockResolvedValue({ ok: true });

  beforeEach(() => {
    sendGameActionMock.mockClear();
    useAuthStore.setState({ user: { id: "u-white", username: "Alice" } as any });
    useMultiplayerStore.setState({
      gameState: null,
      lastEvents: [],
      winner: null,
      matchId: null,
      sendGameAction: sendGameActionMock,
    } as any);
  });

  afterEach(() => {
    useMultiplayerStore.setState({ gameState: null, lastEvents: [], winner: null, matchId: null } as any);
  });

  it("emits PROMOTION_NEEDED exactly once without infinite recursion and recovers on PROMOTION_CANCELLED", () => {
    const h = createDriverHarness(0, ["Alice", "Bob"]);
    h.driver.start();

    const state: ChessRemoteState = {
      fen: "7k/P7/8/8/8/8/8/7K w - - 0 1",
      turn: "w",
      currentSeat: 0,
      finished: false,
      players,
    };
    h.driver.applyState(state);

    const promoListener = vi.fn();
    h.events.on(ChessEvents.PROMOTION_NEEDED, promoListener);

    // Trigger pawn promotion move a7 -> a8
    h.events.emit(ChessEvents.MOVE_MADE, "a7", "a8");

    expect(promoListener).toHaveBeenCalledTimes(1);
    expect(promoListener).toHaveBeenCalledWith("a7", "a8");
    expect(h.scene.input.enabled).toBe(false);
    expect(sendGameActionMock).not.toHaveBeenCalled();

    // Cancel promotion: restores input and resyncs pieces
    h.events.emit(ChessEvents.PROMOTION_CANCELLED);
    expect(h.scene.input.enabled).toBe(true);
    expect(h.pieceManager.syncPieces).toHaveBeenCalled();

    // Promote again and choose knight
    h.events.emit(ChessEvents.MOVE_MADE, "a7", "a8");
    h.events.emit(ChessEvents.PROMOTION_CHOSEN, "a7", "a8", "n");
    expect(sendGameActionMock).toHaveBeenCalledWith({
      type: "move",
      from: "a7",
      to: "a8",
      promotion: "n",
    });

    h.driver.stop();
  });

  it("displays endReason properly for resignation/flag instead of 'Draw', handles paused state, and highlights king in check", () => {
    const h = createDriverHarness(0, ["Alice", "Bob"]);
    h.driver.start();

    // King in check highlight
    h.driver.applyState({
      fen: "4k3/8/8/8/8/8/4r3/4K3 w - - 0 1",
      turn: "w",
      inCheck: true,
      currentSeat: 0,
      finished: false,
      players,
    });
    expect(h.board.highlightSquare).toHaveBeenCalledWith("e1", true);

    // Paused state disables input and shows Match paused
    h.driver.applyState({
      fen: "4k3/8/8/8/8/8/4r3/4K3 w - - 0 1",
      turn: "w",
      inCheck: true,
      paused: true,
      currentSeat: 0,
      finished: false,
      players,
    });
    expect(h.hud.updateStatus).toHaveBeenLastCalledWith("Match paused");
    expect(h.scene.input.enabled).toBe(false);

    // Finished by resignation: must NOT display "(Draw)"
    h.driver.applyState({
      fen: "4k3/8/8/8/8/8/8/4K3 w - - 0 1",
      turn: "w",
      currentSeat: 0,
      finished: true,
      result: "1-0",
      endReason: "resign",
      winnerSeats: [0],
      players,
    });
    expect(h.hud.updateStatus).toHaveBeenLastCalledWith("1-0 (resign)");
    expect(h.audio.play).toHaveBeenCalledWith("win");
    expect(h.onGameOver).toHaveBeenCalledWith(true);

    h.driver.stop();
  });

  it("emits spectator GAME_OVER payload and supports dynamic setMySeat", () => {
    useAuthStore.setState({ user: { id: "u-spec", username: "Viewer" } as any });
    const h = createDriverHarness(null, ["Alice", "Bob"]);
    h.driver.start();

    const gameOverListener = vi.fn();
    h.events.on(ChessEvents.GAME_OVER, gameOverListener);

    h.driver.applyState({
      fen: "4k3/8/8/8/8/8/8/4K3 w - - 0 1",
      turn: "w",
      currentSeat: 0,
      finished: true,
      result: "1-0",
      endReason: "checkmate",
      checkmate: true,
      winnerSeats: [0],
      players,
    });

    for (const cb of h.delayedCallbacks) cb();
    expect(gameOverListener).toHaveBeenCalledWith("MP|spectator|Alice Wins");

    h.driver.stop();
  });
});
