import { SnakeWormTimeline } from './remoteTimeline';
import React, { useRef, useEffect, useState, useCallback } from 'react';
import { GameWrapper } from '../../components/GameWrapper';
import { useGameLoop } from '../shared/hooks/useGameLoop';
import { isInViewport } from '../shared/rendering/viewport';
import { MultiplayerMatchPanel } from '../shared/components/MultiplayerMatchPanel';
import { useMultiplayerStore } from '../../store/multiplayerStore';
import { SnakeVsWormsMultiplayerDriver } from './SnakeVsWormsMultiplayerDriver';
import type { SnakeVsWormsState, SnakeWormDirection } from '@gaming-hub/game-engine';
import { SNAKE_WORMS_VISUAL_CONFIG } from './constants/snakeVsWormsVisualConfig';
import { SnakeVsWorms3DRenderer, type Point2D } from './utils/snakeVsWorms3DRenderer';
import { snakeVsWormsAudio } from './utils/snakeVsWormsAudio';
import { SnakeVsWormsOverlays } from './components/SnakeVsWormsOverlays';
import { Trophy, Flame, Swords, Zap, MessageSquare, Users, X, Volume2, VolumeX } from 'lucide-react';

interface SnakeVsWormsProps {
  mode: 'ai' | 'multiplayer';
  stake: number;
  onBack: () => void;
}

interface Snake {
  id: string;
  head: Point2D;
  segments: Point2D[];
  angle: number;
  targetAngle: number;
  skinKey: string;
  speed: number;
  isPlayer: boolean;
  dead: boolean;
  isBoosting: boolean;
  lengthFloat: number;
  name: string;
  respawnTime?: number;
}

interface Orb {
  id: number;
  x: number;
  y: number;
  type: 'normal' | 'golden' | 'boost';
  value: number;
  isLoot: boolean;
}

const CANVAS_WIDTH = SNAKE_WORMS_VISUAL_CONFIG.canvasWidth; // 900
const CANVAS_HEIGHT = SNAKE_WORMS_VISUAL_CONFIG.canvasHeight; // 600
const MAP_WIDTH = SNAKE_WORMS_VISUAL_CONFIG.mapWidth; // 2000
const MAP_HEIGHT = SNAKE_WORMS_VISUAL_CONFIG.mapHeight; // 2000
const BASE_SPEED = 220;
const SEG_DISTANCE = 11;
const GAME_ZOOM = 0.90; // 10% zoom out

const DIR_ANGLES: Record<SnakeWormDirection, number> = {
  right: 0,
  down: Math.PI / 2,
  left: Math.PI,
  up: -Math.PI / 2,
};

export const SnakeVsWormsGame: React.FC<SnakeVsWormsProps> = ({ mode, stake, onBack }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const ctxCacheRef = useRef<{ canvas: HTMLCanvasElement | null; ctx: CanvasRenderingContext2D | null }>({ canvas: null, ctx: null });
  const boostEnergyRef = useRef(100);
  const boostBarRef = useRef<HTMLDivElement | null>(null);
  const boostTextRef = useRef<HTMLSpanElement | null>(null);
  const hudCacheRef = useRef({ score: 0, length: 15, kills: 0, boost: 100, timeLeft: 180 });
  const [length, setLength] = useState(15);
  const [kills, setKills] = useState(0);
  const [score, setScore] = useState(0);
  const [boostEnergy, setBoostEnergy] = useState(100);
  const [gameOver, setGameOver] = useState(false);
  const [isWin, setIsWin] = useState(false);

  // Multiplayer state
  const multiplayerStateRef = useRef<SnakeVsWormsState | null>(null);
  const [timeLeft, setTimeLeft] = useState(180);
  const matchClockRef = useRef({ deadline: Date.now() + 180000, pausedRemaining: null as number | null });
  const [isDraw, setIsDraw] = useState(false);
  const [mpWinner, setMpWinner] = useState<number | null>(null);
  const driverRef = useRef<SnakeVsWormsMultiplayerDriver | null>(null);

  const remoteTimelineRef = useRef(new SnakeWormTimeline());
  const mySeat = useMultiplayerStore((s) => s.mySeat);
  const room = useMultiplayerStore((s) => s.room);
  const matchId = useMultiplayerStore(s => s.matchId);
  const rematchState = useMultiplayerStore((s) => s.rematchState);
  const roomId = room?.id;
  const [renderedMatchId, setRenderedMatchId] = useState<string | null>(null);
  const renderedMatchRef = useRef<string | null>(null);
  const [showMobilePanel, setShowMobilePanel] = useState(false);
  const [isMuted, setIsMuted] = useState(false);

  const toggleMute = useCallback(() => {
    setIsMuted((prev) => {
      const next = !prev;
      snakeVsWormsAudio.setMuted(next);
      return next;
    });
  }, []);

  const myUserId = room?.players?.find((p) => p.seat === mySeat)?.id ?? null;
  const rematchPending = Boolean(rematchState?.active && myUserId && rematchState.requestedBy.includes(myUserId));
  const rematchFromOpponent = Boolean(
    rematchState?.active &&
    rematchState.requestedBy.length > 0 &&
    (!myUserId || !rematchState.requestedBy.includes(myUserId)),
  );

  const inputRef = useRef({
    mouseX: CANVAS_WIDTH / 2 + 100,
    mouseY: CANVAS_HEIGHT / 2,
    hasPointer: false,
    isBoosting: false,
  });

  const gameStateRef = useRef({
    snakes: [] as Snake[],
    orbs: [] as Orb[],
    camera: { x: MAP_WIDTH / 2 - CANVAS_WIDTH / 2, y: MAP_HEIGHT / 2 - CANVAS_HEIGHT / 2 },
    orbIdCounter: 1,
  });

  const mpRenderStateRef = useRef<Map<number, { body: Point2D[]; angle: number }>>(new Map());
  const animTimeRef = useRef(0);

  // Single-player AI Init
  const initGame = useCallback(() => {
    if (mode === 'multiplayer') return;

    const state = gameStateRef.current;
    const startX = MAP_WIDTH / 2;
    const startY = MAP_HEIGHT / 2;

    const player: Snake = {
      id: 'player',
      head: { x: startX, y: startY },
      segments: Array.from({ length: 15 }, (_, i) => ({ x: startX - i * SEG_DISTANCE, y: startY })),
      angle: 0,
      targetAngle: 0,
      skinKey: 'player',
      speed: BASE_SPEED,
      isPlayer: true,
      dead: false,
      isBoosting: false,
      lengthFloat: 15,
      name: 'You (Dragon)',
    };

    const skinKeys = ['ruby', 'amethyst', 'p2', 'gold', 'cyan'];
    const enemies: Snake[] = Array(12).fill(null).map((_, i) => {
      let x = startX;
      let y = startY;
      while (Math.hypot(x - startX, y - startY) < 350) {
        x = 180 + Math.random() * (MAP_WIDTH - 360);
        y = 180 + Math.random() * (MAP_HEIGHT - 360);
      }
      const initialSegCount = 12 + Math.floor(Math.random() * 16);
      const angle = Math.random() * Math.PI * 2;
      return {
        id: `ai-${i}`,
        head: { x, y },
        segments: Array.from({ length: initialSegCount }, (_, segIdx) => ({
          x: x - Math.cos(angle) * segIdx * SEG_DISTANCE,
          y: y - Math.sin(angle) * segIdx * SEG_DISTANCE,
        })),
        angle,
        targetAngle: angle,
        skinKey: skinKeys[i % skinKeys.length]!,
        speed: BASE_SPEED,
        isPlayer: false,
        dead: false,
        isBoosting: false,
        lengthFloat: initialSegCount,
        name: `Worm Bot ${i + 1}`,
      };
    });

    const orbs: Orb[] = Array(320).fill(null).map((_, i) => {
      const rand = Math.random();
      const type: 'normal' | 'golden' | 'boost' = rand < 0.12 ? 'golden' : rand < 0.22 ? 'boost' : 'normal';
      return {
        id: i,
        x: 50 + Math.random() * (MAP_WIDTH - 100),
        y: 50 + Math.random() * (MAP_HEIGHT - 100),
        type,
        value: type === 'golden' ? 5 : type === 'boost' ? 2 : 1,
        isLoot: false,
      };
    });

    state.snakes = [player, ...enemies];
    state.orbs = orbs;
    state.camera = { x: startX - CANVAS_WIDTH / 2, y: startY - CANVAS_HEIGHT / 2 };
    state.orbIdCounter = 1000;

    inputRef.current.mouseX = CANVAS_WIDTH / 2 + 100;
    inputRef.current.mouseY = CANVAS_HEIGHT / 2;

    setLength(15);
    setKills(0);
    setScore(0);
    boostEnergyRef.current = 100;
    hudCacheRef.current = { score: 0, length: 15, kills: 0, boost: 100, timeLeft: 180 };
    setBoostEnergy(100);
    if (boostBarRef.current) boostBarRef.current.style.width = '100%';
    if (boostTextRef.current) boostTextRef.current.textContent = '100%';
    setGameOver(false);
    setIsWin(false);
  }, [mode]);

  useEffect(() => {
    initGame();
  }, [initGame]);

  // Multiplayer Driver Lifecycle
  useEffect(() => {
    setGameOver(false);
    setIsWin(false);
    setMpWinner(null);
    setIsDraw(false);
    setScore(0);
    setLength(15);
    setKills(0);
    setBoostEnergy(100);
    setTimeLeft(180);
    boostEnergyRef.current = 100;
    hudCacheRef.current = { score: 0, length: 15, kills: 0, boost: 100, timeLeft: 180 };
    if (boostBarRef.current) boostBarRef.current.style.width = '100%';
    if (boostTextRef.current) boostTextRef.current.textContent = '100%';
    multiplayerStateRef.current = null;
    mpRenderStateRef.current.clear();
    remoteTimelineRef.current = new SnakeWormTimeline();
    inputRef.current.hasPointer = false; inputRef.current.isBoosting = false;

    if (mode === 'multiplayer' && roomId && matchId) {
      const names = [...useMultiplayerStore.getState().room!.players]
        .sort((a, b) => (a.seat ?? 0) - (b.seat ?? 0))
        .map((p) => p.displayName || `Player ${(p.seat ?? 0) + 1}`);
      const driver = new SnakeVsWormsMultiplayerDriver(mySeat, names);
      driverRef.current = driver;

      driver.setOnStateUpdate((state: SnakeVsWormsState, restored?: boolean) => {
        remoteTimelineRef.current.receive(state, performance.now(), restored);
        const first = multiplayerStateRef.current === null;
        multiplayerStateRef.current = state;
        const me = state.players.find(p => p.seat === mySeat);
        const nextScore = me?.score ?? 0;
        const nextLength = me?.body.length ?? 0;
        const nextKills = me?.kills ?? 0;
        const nextBoost = Math.round(me?.boostEnergy ?? 0);
        const hud = hudCacheRef.current;
        if (nextScore > hud.score && !first) {
          snakeVsWormsAudio.playEat(nextScore - hud.score >= 50 ? 'golden' : 'normal');
        }
        if (nextKills > hud.kills && !first) {
          snakeVsWormsAudio.playKill();
        }
        if (nextScore !== hud.score) { hud.score = nextScore; setScore(nextScore); }
        if (nextLength !== hud.length) { hud.length = nextLength; setLength(nextLength); }
        if (nextKills !== hud.kills) { hud.kills = nextKills; setKills(nextKills); }
        if (nextBoost !== hud.boost) {
          hud.boost = nextBoost;
          boostEnergyRef.current = nextBoost;
          if (boostBarRef.current) boostBarRef.current.style.width = `${nextBoost}%`;
          if (boostTextRef.current) boostTextRef.current.textContent = `${nextBoost}%`;
          else setBoostEnergy(nextBoost);
        }
        const remaining = state.matchRemainingMs ?? 180000;
        matchClockRef.current = { deadline: Date.now() + remaining, pausedRemaining: state.paused ? remaining : null };
        const nextTime = Math.ceil(remaining / 1000);
        if (nextTime !== hud.timeLeft) { hud.timeLeft = nextTime; setTimeLeft(nextTime); }
        if (first) {
          const head = (me ?? state.players.find(p => p.status === 'active') ?? state.players[0])?.body[0];
          if (head) gameStateRef.current.camera = { x: head.x - CANVAS_WIDTH / 2, y: head.y - CANVAS_HEIGHT / 2 };
        }
        if (state.finished) {
          setGameOver(true);
          const winSeat = state.winnerSeats.length === 1 ? state.winnerSeats[0] : null;
          setMpWinner(winSeat);
          setIsWin(mySeat != null && winSeat === mySeat);
          setIsDraw(state.winnerSeats.length !== 1);
        }
      });

      driver.setOnMatchComplete((winSeat: number | null) => {
        setMpWinner(winSeat);
        setIsWin(mySeat != null && winSeat === mySeat);
        setIsDraw(winSeat === null);
        setGameOver(true);
        snakeVsWormsAudio.playMatchEnd(
          winSeat === null ? 'draw' : mySeat != null && winSeat === mySeat ? 'win' : 'lose',
        );
      });

      driver.start();

      return () => {
        driver.stop();
        driverRef.current = null;
        multiplayerStateRef.current = null;
      };
    }
  }, [mode, roomId, matchId, mySeat]);

  useEffect(() => {
    if (mode !== 'multiplayer' || gameOver) return;
    const timer = setInterval(() => {
      const remaining = matchClockRef.current.pausedRemaining ?? Math.max(0, matchClockRef.current.deadline - Date.now());
      const nextTime = Math.ceil(remaining / 1000);
      if (nextTime !== hudCacheRef.current.timeLeft) {
        hudCacheRef.current.timeLeft = nextTime;
        setTimeLeft(nextTime);
      }
    }, 250);
    return () => clearInterval(timer);
  }, [mode, gameOver]);

  // Keyboard Steering & Boost
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target?.tagName ?? '')) return;
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
      if (e.code === 'Space') {
        inputRef.current.isBoosting = true;
        if (mode === 'multiplayer' && driverRef.current) {
          driverRef.current.sendBoostStart();
        }
      }

      if (mode === 'multiplayer' && driverRef.current) {
        let dir: SnakeWormDirection | null = null;
        if (e.key === 'ArrowUp' || e.key === 'w' || e.key === 'W') dir = 'up';
        if (e.key === 'ArrowDown' || e.key === 's' || e.key === 'S') dir = 'down';
        if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A') dir = 'left';
        if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D') dir = 'right';
        if (dir) {
          inputRef.current.hasPointer = false;
          driverRef.current.sendDirection(dir);
        }
      } else {
        // Single player keyboard steering
        const player = gameStateRef.current.snakes.find((s) => s.isPlayer);
        if (player) {
          let steered = false;
          if (e.key === 'ArrowUp' || e.key === 'w' || e.key === 'W') { player.targetAngle = -Math.PI / 2; steered = true; }
          if (e.key === 'ArrowDown' || e.key === 's' || e.key === 'S') { player.targetAngle = Math.PI / 2; steered = true; }
          if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A') { player.targetAngle = Math.PI; steered = true; }
          if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D') { player.targetAngle = 0; steered = true; }
          if (steered) inputRef.current.hasPointer = false;
        }
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        inputRef.current.isBoosting = false;
        if (mode === 'multiplayer' && driverRef.current) {
          driverRef.current.sendBoostStop();
        }
      }
    };
    const releaseBoost = () => {
      inputRef.current.isBoosting = false;
      driverRef.current?.sendBoostStop();
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', releaseBoost);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', releaseBoost);
    };
  }, [mode]);

  // Pointer Coordinates
  const updatePointer = (clientX: number, clientY: number) => {
    if (!canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const s = Math.max(rect.width / CANVAS_WIDTH, rect.height / CANVAS_HEIGHT);
    const renderedW = CANVAS_WIDTH * s;
    const renderedH = CANVAS_HEIGHT * s;
    const offsetX = (rect.width - renderedW) / 2;
    const offsetY = (rect.height - renderedH) / 2;
    inputRef.current.mouseX = (clientX - rect.left - offsetX) / s;
    inputRef.current.mouseY = (clientY - rect.top - offsetY) / s;
    inputRef.current.hasPointer = true;
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    updatePointer(e.clientX, e.clientY);
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLCanvasElement>) => {
    if (e.touches[0]) updatePointer(e.touches[0].clientX, e.touches[0].clientY);
  };

  // ─── 60 FPS Main Loop ───────────────────────────────────────────────────────
  useGameLoop((dt) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (ctxCacheRef.current.canvas !== canvas) {
      ctxCacheRef.current = {
        canvas,
        ctx: canvas.getContext('2d', { alpha: false, desynchronized: true }) ?? canvas.getContext('2d'),
      };
    }
    const ctx = ctxCacheRef.current.ctx;
    if (!ctx) return;

    animTimeRef.current += dt;
    const animTime = animTimeRef.current;

    const rect = canvas.getBoundingClientRect();
    const isPortrait = rect.width > 0 && rect.height > 0 && rect.width < rect.height;
    // Mobile portrait view: zoom out (0.50) so field is spacious and snakes are normal sized
    const currentZoom = isPortrait ? 0.50 : GAME_ZOOM;

    // ──────────────────────────────────────────────────────────────────────────
    // 1. MULTIPLAYER RENDERING MODE
    // ──────────────────────────────────────────────────────────────────────────
    if (mode === 'multiplayer') {
      const mpState = multiplayerStateRef.current;
      if (!mpState || !mpState.players.length) return;
      const myPlayer = mySeat != null ? mpState.players.find((p) => p.seat === mySeat) : undefined;
      const me =
        myPlayer ||
        mpState.players.find((p) => !p.playerId.startsWith('ai-') && p.status === 'active') ||
        mpState.players.find((p) => p.status === 'active') ||
        mpState.players[0]!;
      const meHeadTarget = me.body[0] || { x: 1000, y: 1000 };

      // ── Process Mouse / Touch Steering in Multiplayer ──
      if (driverRef.current && myPlayer && myPlayer.status === 'active' && myPlayer.body[0] && inputRef.current.hasPointer) {
        const screenHeadX = CANVAS_WIDTH / 2 + (me.body[0].x - (gameStateRef.current.camera.x + CANVAS_WIDTH / 2)) * currentZoom;
        const screenHeadY = CANVAS_HEIGHT / 2 + (me.body[0].y - (gameStateRef.current.camera.y + CANVAS_HEIGHT / 2)) * currentZoom;
        const dx = inputRef.current.mouseX - screenHeadX;
        const dy = inputRef.current.mouseY - screenHeadY;

        if (Math.hypot(dx, dy) > 20) {
          let desiredDir: SnakeWormDirection;
          if (Math.abs(dx) > Math.abs(dy)) {
            desiredDir = dx > 0 ? 'right' : 'left';
          } else {
            desiredDir = dy > 0 ? 'down' : 'up';
          }

          // Handle 180-degree turn avoidance (steer into orthogonal axis first)
          if (
            (me.direction === 'left' && desiredDir === 'right') ||
            (me.direction === 'right' && desiredDir === 'left')
          ) {
            desiredDir = dy >= 0 ? 'down' : 'up';
          } else if (
            (me.direction === 'up' && desiredDir === 'down') ||
            (me.direction === 'down' && desiredDir === 'up')
          ) {
            desiredDir = dx >= 0 ? 'right' : 'left';
          }

          driverRef.current.sendDirection(desiredDir);
        }
      }

      // ── Smooth Player Interpolation ──
      const renderMap = mpRenderStateRef.current;
      const presentedBodies = remoteTimelineRef.current.bodies(performance.now(), mySeat);
      for (const p of mpState.players) {
        if (!p.body || p.body.length === 0) continue;
        let pState = renderMap.get(p.seat);
        if (!pState || Math.hypot(pState.body[0].x - p.body[0].x, pState.body[0].y - p.body[0].y) > 250) {
          pState = {
            body: p.body.map((pt) => ({ x: pt.x, y: pt.y })),
            angle: DIR_ANGLES[p.direction] ?? 0,
          };
          renderMap.set(p.seat, pState);
        }
        while (pState.body.length < p.body.length) pState.body.push({ ...(pState.body.at(-1) ?? p.body[pState.body.length]) });
        pState.body.length = p.body.length;

        const presented = presentedBodies.get(p.seat) ?? p.body;
        for (let i = 0; i < p.body.length; i++) {
          const targetPt = presented[i] ?? p.body[i]!;
          const currPt = pState.body[i] || { x: targetPt.x, y: targetPt.y };
          currPt.x = targetPt.x;
          currPt.y = targetPt.y;
          pState.body[i] = currPt;
        }

        // Rotate Head towards authoritative p.direction
        const targetAngle = DIR_ANGLES[p.direction] ?? 0;
        let angleDiff = targetAngle - pState.angle;
        while (angleDiff < -Math.PI) angleDiff += Math.PI * 2;
        while (angleDiff > Math.PI) angleDiff -= Math.PI * 2;
        pState.angle += angleDiff * (1 - Math.exp(-16 * dt));
      }

      const myRenderState = renderMap.get(me.seat);
      const head = (myRenderState && myRenderState.body[0]) || meHeadTarget;

      // Smooth Camera Follow
      const targetCamX = Math.max(0, Math.min(mpState.gridWidth - CANVAS_WIDTH, head.x - CANVAS_WIDTH / 2));
      const targetCamY = Math.max(0, Math.min(mpState.gridHeight - CANVAS_HEIGHT, head.y - CANVAS_HEIGHT / 2));
      const cam = gameStateRef.current.camera;
      cam.x += (targetCamX - cam.x) * (1 - Math.exp(-6.5 * dt));
      cam.y += (targetCamY - cam.y) * (1 - Math.exp(-6.5 * dt));

      ctx.fillStyle = '#05070e';
      ctx.fillRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);

      ctx.save();
      ctx.translate(CANVAS_WIDTH / 2, CANVAS_HEIGHT / 2);
      ctx.scale(currentZoom, currentZoom);
      ctx.translate(-CANVAS_WIDTH / 2, -CANVAS_HEIGHT / 2);
      ctx.translate(-cam.x, -cam.y);

      // Draw 3D Arena
      SnakeVsWorms3DRenderer.drawArena(ctx, cam.x, cam.y, animTime);

      // Draw 3D Food
      for (const food of mpState.food) {
        if (!isInViewport(food.x, food.y, cam, CANVAS_WIDTH, CANVAS_HEIGHT, currentZoom)) continue;
        SnakeVsWorms3DRenderer.drawFood(ctx, food.x, food.y, food.type, animTime);
      }

      // Draw 3D Players
      for (const p of mpState.players) {
        const isMe = p.seat === mySeat;
        const botSkins = ['ruby', 'amethyst', 'gold', 'cyan', 'p2'];
        const skinKey = p.playerId.startsWith('ai-') ? botSkins[p.seat % botSkins.length]!
          : p.seat === 0 ? 'player' : 'p2';
        const renderState = renderMap.get(p.seat);
        const pBody = renderState ? renderState.body : p.body;
        const pAngle = renderState ? renderState.angle : DIR_ANGLES[p.direction] ?? 0;

        SnakeVsWorms3DRenderer.drawCreature(
          ctx,
          pBody,
          pAngle,
          skinKey,
          isMe,
          p.isBoosting,
          room?.players.find(player => player.seat === p.seat)?.displayName || p.name,
          animTime,
          p.status === 'eliminated'
        );
      }

      ctx.restore();

      // Draw Radar Minimap
      const radarPlayers = mpState.players.map((p) => ({
        x: p.body[0]?.x || 0,
        y: p.body[0]?.y || 0,
        isMe: p.seat === mySeat,
        color: p.playerId.startsWith('ai-') ? ['#f43f5e', '#a855f7', '#f59e0b', '#06b6d4'][p.seat % 4]
          : p.seat === 0 ? '#10b981' : '#3b82f6',
        dead: p.status === 'eliminated',
      }));
      SnakeVsWorms3DRenderer.drawRadar(ctx, CANVAS_WIDTH, CANVAS_HEIGHT, radarPlayers, mpState.gridWidth, mpState.gridHeight, isPortrait);
      const hasReadyBody = mySeat != null
        ? mpState.players.some(p => p.seat === mySeat && p.body.length > 0)
        : mpState.players.some(p => p.body.length > 0);
      if (matchId && renderedMatchRef.current !== matchId && hasReadyBody) {
        renderedMatchRef.current = matchId;
        setRenderedMatchId(matchId);
      }
      return;
    }

    // ──────────────────────────────────────────────────────────────────────────
    // 2. SINGLE PLAYER AI ARENA MODE
    // ──────────────────────────────────────────────────────────────────────────
    const state = gameStateRef.current;
    const player = state.snakes.find((s) => s.isPlayer);

    // 1. Player Steering
    if (player && !player.dead && !gameOver) {
      if (inputRef.current.hasPointer) {
        const screenHeadX = CANVAS_WIDTH / 2 + (player.head.x - (state.camera.x + CANVAS_WIDTH / 2)) * currentZoom;
        const screenHeadY = CANVAS_HEIGHT / 2 + (player.head.y - (state.camera.y + CANVAS_HEIGHT / 2)) * currentZoom;
        const dx = inputRef.current.mouseX - screenHeadX;
        const dy = inputRef.current.mouseY - screenHeadY;

        if (Math.hypot(dx, dy) > 16) {
          player.targetAngle = Math.atan2(dy, dx);
        }
      }

      // Smooth Angle Interpolation
      let angleDiff = player.targetAngle - player.angle;
      while (angleDiff < -Math.PI) angleDiff += Math.PI * 2;
      while (angleDiff > Math.PI) angleDiff -= Math.PI * 2;
      player.angle += angleDiff * Math.min(1, 10 * dt);

      // Boost mechanics — update DOM via refs at 60 FPS to avoid per-frame React re-renders.
      player.isBoosting = inputRef.current.isBoosting && boostEnergyRef.current > 5;
      if (player.isBoosting) {
        boostEnergyRef.current = Math.max(0, boostEnergyRef.current - dt * 25);
        player.speed = BASE_SPEED * 1.75;
      } else {
        boostEnergyRef.current = Math.min(100, boostEnergyRef.current + dt * 10);
        player.speed = BASE_SPEED;
      }
      const roundedBoost = Math.round(boostEnergyRef.current);
      if (roundedBoost !== hudCacheRef.current.boost) {
        hudCacheRef.current.boost = roundedBoost;
        if (boostBarRef.current) boostBarRef.current.style.width = `${boostEnergyRef.current}%`;
        if (boostTextRef.current) boostTextRef.current.textContent = `${roundedBoost}%`;
      }
    }

    // 2. Dead AI Respawn Handler (safe distance from player)
    const skinKeys = ['ruby', 'amethyst', 'p2', 'gold', 'cyan'];
    state.snakes.forEach((snake, idx) => {
      if (snake.dead && !snake.isPlayer) {
        if (!snake.respawnTime) snake.respawnTime = Date.now() + 2500;
        if (Date.now() >= snake.respawnTime) {
          let rx = 180 + Math.random() * (MAP_WIDTH - 360);
          let ry = 180 + Math.random() * (MAP_HEIGHT - 360);
          if (player && !player.dead) {
            for (let attempt = 0; attempt < 25; attempt++) {
              if (Math.hypot(rx - player.head.x, ry - player.head.y) >= 320) break;
              rx = 180 + Math.random() * (MAP_WIDTH - 360);
              ry = 180 + Math.random() * (MAP_HEIGHT - 360);
            }
          }
          const segCount = 12 + Math.floor(Math.random() * 16);
          const angle = Math.random() * Math.PI * 2;

          snake.head = { x: rx, y: ry };
          snake.segments = Array.from({ length: segCount }, (_, sIdx) => ({
            x: rx - Math.cos(angle) * sIdx * SEG_DISTANCE,
            y: ry - Math.sin(angle) * sIdx * SEG_DISTANCE,
          }));
          snake.angle = angle;
          snake.targetAngle = angle;
          snake.skinKey = skinKeys[idx % skinKeys.length]!;
          snake.speed = BASE_SPEED;
          snake.dead = false;
          snake.lengthFloat = segCount;
          snake.respawnTime = undefined;
        }
      }
    });

    const dropLootOrbs = (deadSnake: Snake, jitter: number) => {
      const MAX_ORBS = 480;
      for (let sIdx = 0; sIdx < deadSnake.segments.length && state.orbs.length < MAX_ORBS; sIdx += 2) {
        const seg = deadSnake.segments[sIdx]!;
        state.orbs.push({
          id: state.orbIdCounter++,
          x: seg.x + (Math.random() - 0.5) * jitter,
          y: seg.y + (Math.random() - 0.5) * jitter,
          type: 'golden',
          value: 3,
          isLoot: true,
        });
      }
    };

    // 3. Move All Snakes & Segment IK Following
    state.snakes.forEach((snake) => {
      if (snake.dead) return;

      if (!snake.isPlayer) {
        // AI wall avoidance + wandering
        const margin = 160;
        if (
          snake.head.x < margin ||
          snake.head.x > MAP_WIDTH - margin ||
          snake.head.y < margin ||
          snake.head.y > MAP_HEIGHT - margin
        ) {
          snake.targetAngle = Math.atan2(MAP_HEIGHT / 2 - snake.head.y, MAP_WIDTH / 2 - snake.head.x);
        } else if (Math.random() < 0.035) {
          snake.targetAngle += (Math.random() - 0.5) * 1.4;
        }
        let diff = snake.targetAngle - snake.angle;
        while (diff < -Math.PI) diff += Math.PI * 2;
        while (diff > Math.PI) diff -= Math.PI * 2;
        snake.angle += diff * Math.min(1, 5.5 * dt);
      }

      // Move Head
      snake.head.x += Math.cos(snake.angle) * snake.speed * dt;
      snake.head.y += Math.sin(snake.angle) * snake.speed * dt;

      // Arena Wall Collisions
      if (snake.head.x < 18 || snake.head.x > MAP_WIDTH - 18 || snake.head.y < 18 || snake.head.y > MAP_HEIGHT - 18) {
        snake.dead = true;
        dropLootOrbs(snake, 10);
        if (snake.isPlayer) {
          snakeVsWormsAudio.playDeath();
          setGameOver(true);
        }
        return;
      }

      // Inverse Kinematics Body Following
      snake.segments[0] = { x: snake.head.x, y: snake.head.y };
      for (let i = 1; i < snake.segments.length; i++) {
        const prev = snake.segments[i - 1]!;
        const curr = snake.segments[i]!;
        const angle = Math.atan2(prev.y - curr.y, prev.x - curr.x);
        curr.x = prev.x - Math.cos(angle) * SEG_DISTANCE;
        curr.y = prev.y - Math.sin(angle) * SEG_DISTANCE;
      }

      // Food Collection (in-place swap-remove + squared distance avoids per-frame allocations & sqrt)
      const orbs = state.orbs;
      for (let oi = orbs.length - 1; oi >= 0; oi--) {
        const orb = orbs[oi]!;
        const dx = snake.head.x - orb.x;
        const dy = snake.head.y - orb.y;
        if (dx * dx + dy * dy < 484) {
          snake.lengthFloat += orb.value * 0.35;
          if (snake.isPlayer) {
            setScore((s) => s + orb.value * 10);
            snakeVsWormsAudio.playEat(orb.type);
            if (orb.type === 'boost') {
              boostEnergyRef.current = Math.min(100, boostEnergyRef.current + 30);
            }
            const nextLen = Math.floor(snake.lengthFloat);
            if (nextLen !== hudCacheRef.current.length) {
              hudCacheRef.current.length = nextLen;
              setLength(nextLen);
            }
          }
          if (Math.floor(snake.lengthFloat) > snake.segments.length) {
            const last = snake.segments[snake.segments.length - 1]!;
            snake.segments.push({ x: last.x, y: last.y });
          }
          const lastOrb = orbs.pop()!;
          if (oi < orbs.length) orbs[oi] = lastOrb;
        }
      }

      // Head-to-Head & Body-to-Body Collisions
      for (const other of state.snakes) {
        if (other.id === snake.id || other.dead || snake.dead) continue;
        // Head-to-head check (longer wins; tie kills both)
        const hdx = snake.head.x - other.head.x;
        const hdy = snake.head.y - other.head.y;
        if (hdx * hdx + hdy * hdy < 256) {
          if (snake.segments.length > other.segments.length) {
            other.dead = true;
            dropLootOrbs(other, 8);
            if (snake.isPlayer) {
              setKills((k) => k + 1);
              setScore((s) => s + 100);
              snakeVsWormsAudio.playKill();
            }
            if (other.isPlayer) {
              snakeVsWormsAudio.playDeath();
              setGameOver(true);
            }
            continue;
          } else if (other.segments.length > snake.segments.length) {
            snake.dead = true;
            dropLootOrbs(snake, 8);
            if (other.isPlayer) {
              setKills((k) => k + 1);
              setScore((s) => s + 100);
              snakeVsWormsAudio.playKill();
            }
            if (snake.isPlayer) {
              snakeVsWormsAudio.playDeath();
              setGameOver(true);
            }
            break;
          } else {
            snake.dead = true;
            other.dead = true;
            dropLootOrbs(snake, 8);
            dropLootOrbs(other, 8);
            if (snake.isPlayer || other.isPlayer) {
              snakeVsWormsAudio.playDeath();
              setGameOver(true);
            }
            break;
          }
        }

        for (let i = 1; i < other.segments.length; i++) {
          const seg = other.segments[i]!;
          const cdx = snake.head.x - seg.x;
          const cdy = snake.head.y - seg.y;
          if (cdx * cdx + cdy * cdy < 196) {
            snake.dead = true;
            dropLootOrbs(snake, 8);
            if (other.isPlayer) {
              setKills((k) => k + 1);
              setScore((s) => s + 100);
              snakeVsWormsAudio.playKill();
            }
            if (snake.isPlayer) {
              snakeVsWormsAudio.playDeath();
              setGameOver(true);
            }
            break;
          }
        }
      }
    });

    // 4. Replenish Food Orbs
    while (state.orbs.length < 320) {
      const rand = Math.random();
      const type: 'normal' | 'golden' | 'boost' = rand < 0.12 ? 'golden' : rand < 0.22 ? 'boost' : 'normal';
      state.orbs.push({
        id: state.orbIdCounter++,
        x: 50 + Math.random() * (MAP_WIDTH - 100),
        y: 50 + Math.random() * (MAP_HEIGHT - 100),
        type,
        value: type === 'golden' ? 5 : type === 'boost' ? 2 : 1,
        isLoot: false,
      });
    }

    // 5. Camera Following Player (framerate-independent smoothing)
    if (player) {
      const targetCamX = Math.max(0, Math.min(MAP_WIDTH - CANVAS_WIDTH, player.head.x - CANVAS_WIDTH / 2));
      const targetCamY = Math.max(0, Math.min(MAP_HEIGHT - CANVAS_HEIGHT, player.head.y - CANVAS_HEIGHT / 2));
      const camFactor = 1 - Math.exp(-7.5 * dt);
      state.camera.x += (targetCamX - state.camera.x) * camFactor;
      state.camera.y += (targetCamY - state.camera.y) * camFactor;
    }

    ctx.fillStyle = '#05070e';
    ctx.fillRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);

    ctx.save();
    ctx.translate(CANVAS_WIDTH / 2, CANVAS_HEIGHT / 2);
    ctx.scale(currentZoom, currentZoom);
    ctx.translate(-CANVAS_WIDTH / 2, -CANVAS_HEIGHT / 2);
    ctx.translate(-state.camera.x, -state.camera.y);

    // Draw 3D Arena
    SnakeVsWorms3DRenderer.drawArena(ctx, state.camera.x, state.camera.y, animTime);

    // Draw 3D Food Orbs
    state.orbs.forEach((orb) => {
      if (!isInViewport(orb.x, orb.y, state.camera, CANVAS_WIDTH, CANVAS_HEIGHT, currentZoom)) return;
      SnakeVsWorms3DRenderer.drawFood(ctx, orb.x, orb.y, orb.type, animTime);
    });

    // Draw 3D Creatures
    state.snakes.forEach((snake) => {
      SnakeVsWorms3DRenderer.drawCreature(
        ctx,
        snake.segments,
        snake.angle,
        snake.skinKey,
        snake.isPlayer,
        snake.isBoosting,
        snake.name,
        animTime,
        snake.dead
      );
    });

    ctx.restore();

    // Draw Radar Minimap
    const radarSnakes = state.snakes.map((s) => ({
      x: s.head.x,
      y: s.head.y,
      isMe: s.isPlayer,
      color: s.isPlayer ? '#10b981' : '#ef4444',
      dead: s.dead,
    }));
    SnakeVsWorms3DRenderer.drawRadar(ctx, CANVAS_WIDTH, CANVAS_HEIGHT, radarSnakes, MAP_WIDTH, MAP_HEIGHT, isPortrait);
  }, true);

  return (
    <GameWrapper readyForMultiplayer={renderedMatchId === matchId && matchId !== null} title="Snake vs Worms 3D" gameId="snake-vs-worms" mode={mode} stake={stake} onBack={onBack} isFullscreen isGameOver={gameOver}>
      <div className="flex flex-col lg:flex-row items-center justify-center gap-2 lg:gap-6 w-full h-full p-0 lg:p-4 relative select-none overflow-hidden">
        
        {/* CENTER 3D ARENA CONTAINER */}
        <div className="relative flex flex-col items-center justify-center w-full h-full lg:h-auto flex-1 lg:flex-initial lg:max-w-[min(96vw,calc((100dvh-7rem)*1.5),1280px)] shrink-0 overflow-hidden">
          
          {/* TOP MODERN ARCADE HUD */}
          <div className="absolute top-2 left-2 right-2 z-20 pointer-events-none lg:pointer-events-auto lg:relative lg:top-auto lg:left-auto lg:right-auto w-auto lg:w-full grid grid-cols-2 sm:grid-cols-4 lg:flex items-center justify-between gap-1.5 sm:gap-2 lg:gap-3 lg:mb-2.5 px-1">
            
            {mode === 'multiplayer' && <div className="p-2 bg-slate-900/80 border border-indigo-500/40 rounded-xl text-white font-mono text-xs" aria-label="Match time remaining">
              {Math.floor(timeLeft / 60)}:{String(timeLeft % 60).padStart(2, '0')}
            </div>}
            {/* Score & Length Pill */}
            <div className="p-1.5 sm:p-2.5 bg-slate-900/90 border border-emerald-500/40 rounded-xl sm:rounded-2xl flex items-center justify-between shadow-lg pointer-events-auto">
              <div className="flex items-center gap-1 sm:gap-2">
                <Trophy className="w-3 h-3 sm:w-4 sm:h-4 text-emerald-400 shrink-0" />
                <span className="text-[8px] sm:text-[10px] font-bold text-slate-400 uppercase">Mass</span>
              </div>
              <span className="text-[11px] sm:text-base font-black font-mono text-white ml-1">{score.toLocaleString()}</span>
            </div>

            {/* Length Pill */}
            <div className="p-1.5 sm:p-2.5 px-2 sm:px-3 bg-slate-900/90 border border-indigo-500/40 rounded-xl sm:rounded-2xl flex items-center justify-between sm:justify-center gap-1.5 shadow-lg pointer-events-auto">
              <Zap className="w-3 h-3 sm:w-4 sm:h-4 text-indigo-400 shrink-0" />
              <div className="text-right sm:text-center">
                <span className="text-[7px] sm:text-[9px] font-bold text-slate-400 uppercase block">Length</span>
                <span className="text-[9px] sm:text-xs font-black text-indigo-400">{length} Segs</span>
              </div>
            </div>

            {/* Kills Pill */}
            <div className="p-1.5 sm:p-2.5 px-2 sm:px-3 bg-slate-900/90 border border-rose-500/40 rounded-xl sm:rounded-2xl flex items-center justify-between sm:justify-center gap-1.5 shadow-lg pointer-events-auto">
              <Swords className="w-3 h-3 sm:w-4 sm:h-4 text-rose-400 shrink-0" />
              <div className="text-right sm:text-center">
                <span className="text-[7px] sm:text-[9px] font-bold text-slate-400 uppercase block">Kills</span>
                <span className="text-[9px] sm:text-xs font-black text-rose-400">{kills} Slain</span>
              </div>
            </div>

            {/* Boost Energy Bar */}
            <div className="p-1.5 sm:p-2.5 bg-slate-900/90 border border-amber-500/40 rounded-xl sm:rounded-2xl flex flex-col justify-center shadow-lg pointer-events-auto">
              <div className="flex items-center justify-between mb-0.5 sm:mb-1">
                <div className="flex items-center gap-1">
                  <Flame className="w-3 h-3 sm:w-3.5 sm:h-3.5 text-amber-400 shrink-0" />
                  <span className="text-[7px] sm:text-[9px] font-bold text-slate-400 uppercase">Boost</span>
                </div>
                <span ref={boostTextRef} className="text-[8px] sm:text-[10px] font-black font-mono text-amber-400">{Math.round(boostEnergy)}%</span>
              </div>
              <div className="w-full h-1 sm:h-1.5 bg-slate-800 rounded-full overflow-hidden">
                <div
                  ref={boostBarRef}
                  className="h-full bg-gradient-to-r from-amber-500 to-rose-500 rounded-full"
                  style={{ width: `${boostEnergy}%` }}
                />
              </div>
            </div>

            {/* Sound Mute Toggle */}
            <button
              type="button"
              onClick={toggleMute}
              className="p-2 bg-slate-900/90 hover:bg-slate-800 border border-slate-700/80 rounded-xl text-slate-300 hover:text-white flex items-center justify-center shadow-lg pointer-events-auto cursor-pointer active:scale-95 transition-all"
              title={isMuted ? 'Unmute Sound' : 'Mute Sound'}
              aria-label={isMuted ? 'Unmute Sound' : 'Mute Sound'}
            >
              {isMuted ? <VolumeX className="w-4 h-4 text-rose-400" /> : <Volume2 className="w-4 h-4" />}
            </button>

          </div>

          {/* MAIN 3D CANVAS ARENA */}
          <div className="relative w-full h-full flex-1 lg:flex-initial lg:h-auto lg:aspect-[900/600] bg-[#070b14] rounded-none lg:rounded-3xl overflow-hidden border-0 lg:border-2 lg:border-indigo-500/30 shadow-none lg:shadow-[0_20px_50px_rgba(0,0,0,0.85)] flex justify-center items-center">
            <canvas
              ref={canvasRef}
              width={CANVAS_WIDTH}
              height={CANVAS_HEIGHT}
              onMouseMove={handleMouseMove}
              onMouseDown={(e) => updatePointer(e.clientX, e.clientY)}
              onTouchStart={(e) => {
                if (e.touches[0]) updatePointer(e.touches[0].clientX, e.touches[0].clientY);
              }}
              onTouchMove={handleTouchMove}
              className="w-full h-full object-cover lg:object-contain cursor-crosshair touch-none"
            />

            {/* Mobile Boost Touch Button */}
            <button
              type="button"
              onPointerDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
                inputRef.current.isBoosting = true;
                if (mode === 'multiplayer' && driverRef.current) {
                  driverRef.current.sendBoostStart();
                }
              }}
              onPointerUp={(e) => {
                e.preventDefault();
                e.stopPropagation();
                inputRef.current.isBoosting = false;
                if (mode === 'multiplayer' && driverRef.current) {
                  driverRef.current.sendBoostStop();
                }
              }}
              onPointerLeave={() => {
                inputRef.current.isBoosting = false;
                if (mode === 'multiplayer' && driverRef.current) {
                  driverRef.current.sendBoostStop();
                }
              }}
              onPointerCancel={() => { inputRef.current.isBoosting = false; driverRef.current?.sendBoostStop(); }}
              className="lg:hidden absolute bottom-6 right-6 z-20 w-16 h-16 rounded-full bg-gradient-to-tr from-amber-500/80 to-rose-500/80 active:from-amber-600 active:to-rose-600 border-2 border-white/40 shadow-2xl backdrop-blur-md flex flex-col items-center justify-center text-white active:scale-95 transition-transform select-none touch-none"
            >
              <Flame className="w-6 h-6 text-amber-200 animate-pulse" />
              <span className="text-[9px] font-black tracking-widest uppercase">Boost</span>
            </button>

            {/* Glassmorphic Overlays */}
            <SnakeVsWormsOverlays
              isGameOver={gameOver}
              isWin={isWin}
              isDraw={isDraw}
              isSpectator={mode === 'multiplayer' && mySeat == null}
              score={score}
              length={length}
              kills={kills}
              isMultiplayer={mode === 'multiplayer'}
              winnerName={mpWinner !== null ? room?.players.find(p => p.seat === mpWinner)?.displayName || `Player ${mpWinner + 1}` : null}
              rematchPending={rematchPending}
              rematchFromOpponent={rematchFromOpponent}
              onAcceptRematch={mode === 'multiplayer' ? () => void useMultiplayerStore.getState().acceptRematch() : undefined}
              onReplay={mode === 'multiplayer' ? () => void useMultiplayerStore.getState().requestRematch() : initGame}
              onExit={onBack}
            />
          </div>
        </div>

        {/* MULTIPLAYER PANEL */}
        {mode === 'multiplayer' && (
          <div className="hidden xl:flex flex-col flex-shrink-0 h-full max-h-[calc(100dvh-4.25rem)] justify-center py-1">
            <div className="overflow-y-auto max-h-full pr-1.5 custom-scrollbar">
              <MultiplayerMatchPanel compact />
            </div>
          </div>
        )}

        {/* Mobile / Tablet Multiplayer Floating Toggle Button (< xl) */}
        {mode === 'multiplayer' && room && (
          <button
            type="button"
            onClick={() => setShowMobilePanel(true)}
            className="xl:hidden fixed bottom-5 left-4 z-[70] flex items-center gap-2 px-3.5 py-2 rounded-full bg-slate-900/95 text-white font-bold text-xs border border-indigo-500/50 shadow-2xl backdrop-blur-md hover:bg-indigo-950 transition-all cursor-pointer group active:scale-95"
            aria-label="Open Match Details & Chat"
          >
            <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
            <Swords size={14} className="text-amber-400" />
            <span>Match Details</span>
            <MessageSquare size={13} className="text-indigo-300 ml-0.5" />
          </button>
        )}

        {/* Mobile / Tablet Multiplayer Modal (< xl) */}
        {mode === 'multiplayer' && room && showMobilePanel && (
          <div className="xl:hidden fixed inset-0 z-[120] bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4">
            <div
              className="fixed inset-0"
              onClick={() => setShowMobilePanel(false)}
              aria-hidden="true"
            />
            <div className="relative z-10 bg-slate-900/98 border border-slate-700/80 rounded-3xl p-4 max-h-[88vh] w-full max-w-sm overflow-y-auto flex flex-col gap-3 shadow-[0_20px_50px_rgba(0,0,0,0.8)] animate-in fade-in zoom-in-95 duration-200">
              <div className="flex items-center justify-between pb-3 border-b border-slate-800">
                <div className="flex items-center gap-2.5">
                  <div className="w-7 h-7 rounded-lg bg-indigo-500/20 border border-indigo-500/40 flex items-center justify-center text-indigo-400">
                    <Users size={15} />
                  </div>
                  <div>
                    <h3 className="text-sm font-black text-white leading-tight">Multiplayer Match Panel</h3>
                    <p className="text-[10px] text-slate-400">Room: <span className="font-mono font-bold text-indigo-300">{room.code}</span></p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowMobilePanel(false)}
                  className="p-1.5 rounded-full bg-slate-800 text-slate-400 hover:text-white transition-colors cursor-pointer"
                  aria-label="Close panel"
                >
                  <X size={18} />
                </button>
              </div>

              <div className="py-1 flex justify-center">
                <MultiplayerMatchPanel compact={false} showControls={true} showChat={true} />
              </div>
            </div>
          </div>
        )}
      </div>
    </GameWrapper>
  );
};

export default SnakeVsWormsGame;
