import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { FruitNinjaState } from "@gaming-hub/game-engine";

const mockStore = vi.hoisted(() => ({
  mySeat: 0 as number | null,
  matchId: "match-1" as string | null,
  winner: null as any,
  gameState: null as any,
  lastEvents: [] as any[],
  room: null as any,
  rematchState: null as any,
  sendGameAction: vi.fn().mockResolvedValue({ ok: true }),
  requestRematch: vi.fn(),
  acceptRematch: vi.fn(),
}));

vi.mock("phaser", () => ({
  default: {
    Scene: class {},
    Math: { Between: (a: number) => a },
  },
}));

vi.mock("../../store/multiplayerStore", () => ({
  useMultiplayerStore: Object.assign(
    (selector: (s: typeof mockStore) => unknown) => selector(mockStore),
    {
      getState: () => mockStore,
      subscribe: vi.fn(() => vi.fn()),
    },
  ),
}));

import HUDManager from "./phaser/managers/HUDManager";
import SliceManager from "./phaser/managers/SliceManager";
import Driver from "./phaser/managers/FruitNinjaMultiplayerDriver";
import { FruitNinjaScene } from "./phaser/scenes/FruitNinjaScene";
import { FruitNinjaOverlays } from "./components/FruitNinjaOverlays";

function makeHudMockScene() {
  const tweenAdd = vi.fn((cfg: any) => {
    cfg.onComplete?.();
    return { stop: vi.fn() };
  });
  const killTweensOf = vi.fn();

  const makeText = (initial: string) => {
    const obj: any = {
      text: initial,
      active: true,
      alpha: 1,
      angle: 0,
      scaleX: 1,
      scaleY: 1,
      color: "#ffffff",
      setOrigin: vi.fn().mockReturnThis(),
      setDepth: vi.fn().mockReturnThis(),
      setText: vi.fn(function (this: any, v: string) { this.text = v; return this; }),
      setColor: vi.fn(function (this: any, c: string) { this.color = c; return this; }),
      setFontSize: vi.fn().mockReturnThis(),
      setAlpha: vi.fn(function (this: any, a: number) { this.alpha = a; return this; }),
      setAngle: vi.fn(function (this: any, a: number) { this.angle = a; return this; }),
      setScale: vi.fn(function (this: any, s: number) { this.scaleX = s; this.scaleY = s; return this; }),
      destroy: vi.fn(),
    };
    return obj;
  };

  const makeGfx = () => ({
    clear: vi.fn().mockReturnThis(),
    fillStyle: vi.fn().mockReturnThis(),
    fillRoundedRect: vi.fn().mockReturnThis(),
    lineStyle: vi.fn().mockReturnThis(),
    strokeRoundedRect: vi.fn().mockReturnThis(),
    setDepth: vi.fn().mockReturnThis(),
  });

  const makeContainer = () => ({
    setDepth: vi.fn().mockReturnThis(),
    setAlpha: vi.fn().mockReturnThis(),
    setScale: vi.fn().mockReturnThis(),
    setAngle: vi.fn().mockReturnThis(),
    setVisible: vi.fn().mockReturnThis(),
    add: vi.fn().mockReturnThis(),
  });

  const scene: any = {
    scale: { width: 800, height: 500 },
    add: {
      container: vi.fn(() => makeContainer()),
      graphics: vi.fn(() => makeGfx()),
      text: vi.fn((_x: number, _y: number, txt: string) => makeText(txt)),
      rectangle: vi.fn(() => ({ setDepth: vi.fn().mockReturnThis(), destroy: vi.fn() })),
    },
    tweens: {
      add: tweenAdd,
      killTweensOf,
    },
    time: {
      delayedCall: vi.fn(),
    },
  };

  return { scene, tweenAdd, killTweensOf };
}

describe("Fruit Ninja client remediation tests", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockStore.mySeat = 0;
    mockStore.matchId = "match-1";
    mockStore.winner = null;
    mockStore.gameState = null;
    mockStore.lastEvents = [];
    mockStore.room = null;
    mockStore.rematchState = null;
  });

  it("HUDManager deduplicates unchanged 31Hz updates, restores hearts on life gain/rematch, and resets timer styling", () => {
    const { scene, tweenAdd } = makeHudMockScene();
    const hud = new HUDManager(scene);
    hud.create("classic", true);
    tweenAdd.mockClear();

    // Repeated unchanged values must NOT spawn any tweens
    for (let i = 0; i < 30; i++) {
      hud.updateScore(0);
      hud.updateOpponentScore(0);
      hud.updateLives(3);
      hud.updateTimer(60);
    }
    expect(tweenAdd).not.toHaveBeenCalled();

    // Lose a life, then regain it via extra-life target / rematch
    hud.updateLives(2);
    const hearts = (hud as any).livesHearts;
    expect(hearts[2].text).toBe("💔");

    hud.updateLives(3);
    expect(hearts[2].text).toBe("❤️");
    expect(hearts[2].alpha).toBe(1);

    // Timer enters critical red at 4s, then resets cleanly to emerald/white at 60s
    hud.updateTimer(4);
    expect((hud as any).timerText.color).toBe("#f87171");
    hud.updateTimer(60);
    expect((hud as any).timerText.color).toBe("#ffffff");
  });

  it("SliceManager blocks blade input when disabled after game over", () => {
    const send = vi.fn();
    const mgr = new SliceManager({ time: { now: 100 } } as any, { getActiveFruitsList: vi.fn() } as any);
    mgr.setAuthoritativeInput(send);
    mgr.setEnabled(false);

    mgr.startSlicePoint(10, 10);
    mgr.addSlicePoint(50, 50);
    mgr.endSlicePoint();
    expect(send).not.toHaveBeenCalled();
  });

  it("Driver forwards server events to scene and scene handles spectator HUD + combo-bonus feedback", () => {
    const driver = new Driver(0, ["Alice", "Bob"]);
    const onState = vi.fn();
    driver.setOnStateUpdate(onState);

    const state = {
      phase: "playing",
      finished: false,
      serverTimeMs: Date.now(),
      matchRemainingMs: 50000,
      targets: [],
      players: [
        { seat: 1, score: 40, lives: 3, combos: 0, longestCombo: 0, slicedCount: 4, missedCount: 0, bombsHit: 0, connected: true, eliminated: false, name: "Bob" },
        { seat: 0, score: 90, lives: 2, combos: 0, longestCombo: 3, slicedCount: 6, missedCount: 1, bombsHit: 0, connected: true, eliminated: false, name: "Alice" },
      ],
    } as unknown as FruitNinjaState;

    const events = [{ type: "combo-bonus", seat: 0, comboCount: 3, bonus: 30 }];
    driver.applyState(state, null, events);
    expect(onState).toHaveBeenCalledWith(state, events);

    // Scene consumes combo-bonus for local seat and resolves reversed players by seat
    const scene = new FruitNinjaScene() as any;
    scene.activeMatchId = "match-1";
    scene.mySeat = 0;
    scene.fruitManager = { syncAuthoritativeTargets: vi.fn() };
    scene.scoreManager = { applyAuthoritativePlayer: vi.fn() };
    scene.hud = {
      updateScore: vi.fn(),
      updateOpponentScore: vi.fn(),
      updateLives: vi.fn(),
      updateTimer: vi.fn(),
      showCombo: vi.fn(),
      setSpectatorMode: vi.fn(),
      updateServerCountdown: vi.fn(),
    };
    scene.audio = { play: vi.fn() };
    scene.cameras = { main: { shake: vi.fn() } };

    scene.applyMultiplayerState(state, events);
    expect(scene.hud.updateScore).toHaveBeenCalledWith(90);
    expect(scene.hud.updateOpponentScore).toHaveBeenCalledWith(40);
    expect(scene.hud.showCombo).toHaveBeenCalledWith(3, 30);
    expect(scene.audio.play).toHaveBeenCalledWith("ladder");
    expect(scene.cameras.main.shake).toHaveBeenCalled();

    // Spectator mode (mySeat === null) displays P1 and P2 scores cleanly
    mockStore.mySeat = null;
    scene.mySeat = null;
    scene.applyMultiplayerState(state);
    expect(scene.hud.setSpectatorMode).toHaveBeenCalledWith(true);
    expect(scene.hud.updateScore).toHaveBeenLastCalledWith(90);
    expect(scene.hud.updateOpponentScore).toHaveBeenLastCalledWith(40);
  });

  it("FruitNinjaOverlays shows spectator winner without DEFEAT or Rematch button, and handles both resign endReasons", () => {
    mockStore.mySeat = null;
    mockStore.matchId = "match-99";
    mockStore.room = {
      players: [
        { id: "u0", seat: 0, displayName: "Alice" },
        { id: "u1", seat: 1, displayName: "Bob" },
      ],
    };
    mockStore.gameState = {
      finished: true,
      endReason: "resign",
      winnerSeats: [0],
      scores: [120, 40],
      players: [
        { seat: 0, score: 120, name: "Alice" },
        { seat: 1, score: 40, name: "Bob" },
      ],
    };

    const html = renderToStaticMarkup(
      React.createElement(FruitNinjaOverlays, {
        game: null,
        isMultiplayer: true,
        onReplay: vi.fn(),
        onClose: vi.fn(),
      }),
    );

    expect(html).toContain("Alice WINS!");
    expect(html).toContain("Bob Resigned!");
    expect(html).not.toContain("DEFEAT");
    expect(html).not.toContain("Request Rematch");
    expect(html).not.toContain("+50 Coins");

    // Player seat 0 sees VICTORY! and Opponent Resigned! for "resignation" too
    mockStore.mySeat = 0;
    mockStore.gameState = { ...mockStore.gameState, endReason: "resignation" };
    const playerHtml = renderToStaticMarkup(
      React.createElement(FruitNinjaOverlays, {
        game: null,
        isMultiplayer: true,
        onReplay: vi.fn(),
        onClose: vi.fn(),
      }),
    );
    expect(playerHtml).toContain("VICTORY!");
    expect(playerHtml).toContain("Opponent Resigned!");
    expect(playerHtml).toContain("Request Rematch");
  });
});
