import React, { useRef, useEffect, useState, useCallback } from 'react';
import { GameWrapper } from '../../components/GameWrapper';
import { useGameLoop } from '../shared/hooks/useGameLoop';
import { MultiplayerMatchPanel } from '../shared/components/MultiplayerMatchPanel';
import { useMultiplayerStore } from '../../store/multiplayerStore';
import TableTennisMultiplayerDriver from './TableTennisMultiplayerDriver';
import { TableTennisTimeline } from './remoteTimeline';
import {
  tableTennisShot,
  computeRallyLaunchVz,
  computeServeLaunchVz,
  getEffectiveGravity,
  type TableTennisState,
} from '@gaming-hub/game-engine';
import { TABLE_TENNIS_VISUAL_CONFIG, type CameraState } from './constants/tableTennisVisualConfig';
import { TableTennis3DRenderer } from './utils/tableTennis3DRenderer';
import { tableTennisAudio } from './utils/tableTennisAudio';
import { TableTennisOverlays } from './components/TableTennisOverlays';
import { Timer, Users, X, LogOut, RotateCcw, Volume2, VolumeX } from 'lucide-react';

interface TableTennisProps {
  mode: 'ai' | 'multiplayer';
  stake: number;
  onBack: () => void;
}

type GameState = 'waiting' | 'playing' | 'serving' | 'gameover';

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  color: string;
}

const CANVAS_WIDTH = TABLE_TENNIS_VISUAL_CONFIG.canvasWidth; // 800
const CANVAS_HEIGHT = TABLE_TENNIS_VISUAL_CONFIG.canvasHeight; // 520
const PORTRAIT_CANVAS_WIDTH = 480;
const PORTRAIT_CANVAS_HEIGHT = 800;
const LOGICAL_WIDTH = TABLE_TENNIS_VISUAL_CONFIG.logicalWidth; // 600
const LOGICAL_HEIGHT = TABLE_TENNIS_VISUAL_CONFIG.logicalHeight; // 400
const PADDLE_HEIGHT = TABLE_TENNIS_VISUAL_CONFIG.paddleHeight; // 80

export const TableTennisGame: React.FC<TableTennisProps> = ({ mode, stake, onBack }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [isPortrait, setIsPortrait] = useState(() => {
    if (typeof window === 'undefined') return false;
    return window.innerWidth < 1024 && window.innerHeight > window.innerWidth;
  });

  useEffect(() => {
    const handleResize = () => {
      setIsPortrait(window.innerWidth < 1024 && window.innerHeight > window.innerWidth);
    };
    window.addEventListener('resize', handleResize);
    window.addEventListener('orientationchange', handleResize);
    return () => {
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('orientationchange', handleResize);
    };
  }, []);

  const [gameState, setGameState] = useState<GameState>('serving');
  const [p1Score, setP1Score] = useState(0);
  const [p2Score, setP2Score] = useState(0);
  const [p1Sets, setP1Sets] = useState(0);
  const [p2Sets, setP2Sets] = useState(0);
  const [winner, setWinner] = useState<1 | 2 | null>(null);
  const [currentServer, setCurrentServer] = useState<1 | 2>(1);
  const [isMatchPoint, setIsMatchPoint] = useState(false);
  const [isDeuce, setIsDeuce] = useState(false);
  const [showMobilePanel, setShowMobilePanel] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [pointAnimation, setPointAnimation] = useState<{ winner: number; reason: string } | null>(null);
  const [remainingTime, setRemainingTime] = useState(180);
  const [endReason, setEndReason] = useState<string | null>(null);
  const [rallyCount, setRallyCount] = useState(0);
  const rallyCountRef = useRef(0);
  const [ballSpeed, setBallSpeed] = useState(5.0);
  const remoteTimelineRef = useRef(new TableTennisTimeline());
  const matchStartedAtMsRef = useRef<number | null>(null);
  const ctxCacheRef = useRef<{ canvas: HTMLCanvasElement | null; ctx: CanvasRenderingContext2D | null }>({ canvas: null, ctx: null });
  const hudCacheRef = useRef({
    p1Score: 0,
    p2Score: 0,
    p1Sets: 0,
    p2Sets: 0,
    rallyCount: 0,
    ballSpeedTenths: 50,
    remainingTime: 180,
    server: 1 as 1 | 2,
    gameState: 'serving' as GameState,
  });

  const stateRef = useRef({
    gameState: 'serving' as GameState,
    server: 1 as 1 | 2,
    p1Score: 0,
    p2Score: 0,
    winner: null as 1 | 2 | null,
  });

  const p1Ref = useRef({ y: 160, vy: 0, targetY: 160 });
  const p2Ref = useRef({ y: 160, vy: 0 });
  const p2TargetYRef = useRef(160);
  const ballRef = useRef({
    x: 300,
    y: 200,
    z: 32,
    vx: 0,
    vy: 0,
    vz: 0,
    speed: 5,
    inPlay: false,
    bounceCount: 0,
    lastHitter: null as number | null,
    ballSide: 0 as 0 | 1,
    netCrossed: false,
    bounceCountAfterHit: 0,
    currentRallyState: 'serve' as 'serve' | 'rally' | 'dead',
  });
  const trailRef = useRef<Array<{ x: number; y: number }>>([]);
  const particlesRef = useRef<Particle[]>([]);
  const keysRef = useRef({ w: false, s: false, up: false, down: false, space: false });

  const driverRef = useRef<TableTennisMultiplayerDriver | null>(null);
  const multiplayerInitializedRef = useRef(false);

  const mySeat = useMultiplayerStore((s) => s.mySeat);
  const room = useMultiplayerStore((s) => s.room);
  const roomId = room?.id;
  const matchId = useMultiplayerStore((s) => s.matchId);
  const connectionStatus = useMultiplayerStore((s) => s.status);
  const rematchState = useMultiplayerStore((s) => s.rematchState);
  const pointTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTouchServeAtRef = useRef(0);

  const toggleMute = useCallback(() => {
    setIsMuted((prev) => {
      const next = !prev;
      tableTennisAudio.setMuted(next);
      return next;
    });
  }, []);

  useEffect(() => {
    return () => {
      if (pointTimeoutRef.current) {
        clearTimeout(pointTimeoutRef.current);
        pointTimeoutRef.current = null;
      }
    };
  }, []);

  const myUserId = room?.players?.find((p) => p.seat === mySeat)?.id ?? null;
  const rematchPending = Boolean(rematchState?.active && myUserId && rematchState.requestedBy.includes(myUserId));
  const rematchFromOpponent = Boolean(
    rematchState?.active &&
    rematchState.requestedBy.length > 0 &&
    (!myUserId || !rematchState.requestedBy.includes(myUserId)),
  );

  // Derive player names
  const p1Name = mode === 'multiplayer'
    ? (room?.players?.find((p) => p.seat === 0)?.displayName || 'Player 1')
    : 'You';
  const p2Name = mode === 'multiplayer'
    ? (room?.players?.find((p) => p.seat === 1)?.displayName || 'Player 2')
    : 'AI Master';

  // Initialize match timer for Single Player / AI Mode
  useEffect(() => {
    if (mode !== 'multiplayer' && !matchStartedAtMsRef.current) {
      matchStartedAtMsRef.current = Date.now();
    }
  }, [mode]);

  // Match Timer Countdown
  useEffect(() => {
    if (gameState === 'gameover') return;
    const interval = setInterval(() => {
      if (mode === 'multiplayer') {
        setRemainingTime(remoteTimelineRef.current.secondsRemaining(performance.now()));
        return;
      }
      if (matchStartedAtMsRef.current) {
        const elapsed = Math.max(0, Math.floor((Date.now() - matchStartedAtMsRef.current) / 1000));
        const rem = Math.max(0, 180 - elapsed);
        setRemainingTime(rem);
        if (rem <= 0 && stateRef.current.gameState !== 'gameover') {
          stateRef.current.gameState = 'gameover';
          const p1 = stateRef.current.p1Score;
          const p2 = stateRef.current.p2Score;
          stateRef.current.winner = p1 === p2 ? null : p1 > p2 ? 1 : 2;
          setGameState('gameover');
          setWinner(stateRef.current.winner);
          setEndReason('TIME_EXPIRED');
        }
      }
    }, 500);
    return () => clearInterval(interval);
  }, [gameState, mode]);

  useEffect(() => {
    stateRef.current.gameState = gameState;
  }, [gameState]);

  const spawnParticles = useCallback((x: number, y: number, color: string, count = 12, speedMult = 1) => {
    const isP2 = mode === 'multiplayer' && mySeat === 1;
    const rx = isP2 ? LOGICAL_WIDTH - x : x;
    const ry = isP2 ? LOGICAL_HEIGHT - y : y;
    const proj = TableTennis3DRenderer.project(rx, ry, 10);
    for (let i = 0; i < count; i++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = Math.random() * 4 * speedMult;
      particlesRef.current.push({
        x: proj.x,
        y: proj.y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        life: 0.45,
        maxLife: 0.45,
        color,
      });
    }
  }, [mode, mySeat]);

  // Multiplayer Driver Lifecycle
  useEffect(() => {
    if (mode === 'multiplayer' && room && matchId && !multiplayerInitializedRef.current) {
      const names = room.players
        .filter((p) => !p.isSpectator && p.seat != null)
        .sort((a, b) => (a.seat ?? 0) - (b.seat ?? 0))
        .map((p) => p.displayName || `Player ${(p.seat ?? 0) + 1}`);

      const driver = new TableTennisMultiplayerDriver(mySeat, names, matchId, room.id);
      setWinner(null);
      stateRef.current.winner = null;
      setGameState('waiting');
      stateRef.current.gameState = 'waiting';
      setEndReason(null);
      setPointAnimation(null);
      setP1Score(0);
      setP2Score(0);
      setP1Sets(0);
      setP2Sets(0);
      setRallyCount(0);
      setBallSpeed(5.0);
      setRemainingTime(180);
      hudCacheRef.current = {
        p1Score: 0,
        p2Score: 0,
        p1Sets: 0,
        p2Sets: 0,
        rallyCount: 0,
        ballSpeedTenths: 50,
        remainingTime: 180,
        server: 1,
        gameState: 'waiting',
      };
      trailRef.current = [];
      particlesRef.current = [];
      driverRef.current = driver;
      remoteTimelineRef.current = new TableTennisTimeline();

      driver.setOnStateUpdate((state: TableTennisState, restoreInput: boolean) => {
        if (!state || !state.players) return;

        const p1State = state.players.find((p) => p.seat === 0) ?? state.players[0];
        const p2State = state.players.find((p) => p.seat === 1) ?? state.players[1];

        if (restoreInput && p1State && p2State) {
          p1Ref.current.y = p1Ref.current.targetY = p1State.paddleY;
          p2Ref.current.y = p2TargetYRef.current = p2State.paddleY;
          p1Ref.current.vy = p2Ref.current.vy = 0;
        }
        const hud = hudCacheRef.current;
        if (p1State && p2State) {
          if (p1State.score !== hud.p1Score) { hud.p1Score = p1State.score; setP1Score(p1State.score); }
          if (p2State.score !== hud.p2Score) { hud.p2Score = p2State.score; setP2Score(p2State.score); }
          if (p1State.setsWon !== hud.p1Sets) { hud.p1Sets = p1State.setsWon; setP1Sets(p1State.setsWon); }
          if (p2State.setsWon !== hud.p2Sets) { hud.p2Sets = p2State.setsWon; setP2Sets(p2State.setsWon); }
          stateRef.current.p1Score = p1State.score;
          stateRef.current.p2Score = p2State.score;
        }

        if (typeof state.rallyCount === 'number') {
          if (state.rallyCount > rallyCountRef.current) {
            tableTennisAudio.playPaddleHit(state.ball?.speed ?? 5.0);
          }
          rallyCountRef.current = state.rallyCount;
          if (state.rallyCount !== hud.rallyCount) { hud.rallyCount = state.rallyCount; setRallyCount(state.rallyCount); }
        }
        if (typeof state.ball?.speed === 'number') {
          const tenths = Math.round(state.ball.speed * 10);
          if (tenths !== hud.ballSpeedTenths) { hud.ballSpeedTenths = tenths; setBallSpeed(state.ball.speed); }
        }

        remoteTimelineRef.current.receive(state, performance.now());
        const nextRemaining = remoteTimelineRef.current.secondsRemaining(performance.now());
        if (nextRemaining !== hud.remainingTime) { hud.remainingTime = nextRemaining; setRemainingTime(nextRemaining); }
        if (!state.ball?.inPlay || state.paused || state.finished) {
          ballRef.current.inPlay = false;
          trailRef.current = [];
          if (state.waitingForServe && !state.finished) {
            const servingPlayer = state.players.find((p) => p.seat === state.servingSeat) ?? state.players[state.servingSeat];
            ballRef.current.x = state.servingSeat === 0 ? 43 : LOGICAL_WIDTH - 43;
            ballRef.current.y = (servingPlayer?.paddleY ?? 160) + PADDLE_HEIGHT / 2;
            ballRef.current.z = 32;
            ballRef.current.vx = 0;
            ballRef.current.vy = 0;
            ballRef.current.vz = 0;
          }
        }

        const nextServer: 1 | 2 = state.servingSeat === 0 ? 1 : 2;
        if (nextServer !== hud.server) { hud.server = nextServer; setCurrentServer(nextServer); }
        stateRef.current.server = nextServer;

        let nextGameState: GameState | null = null;
        if (state.phase === 'waiting') nextGameState = 'waiting';
        else if (state.phase === 'serve' && state.waitingForServe) nextGameState = 'serving';
        else if (state.phase === 'rally') nextGameState = 'playing';
        else if (state.phase === 'finished' || state.finished) nextGameState = 'gameover';
        if (nextGameState) {
          stateRef.current.gameState = nextGameState;
          if (nextGameState !== hud.gameState) { hud.gameState = nextGameState; setGameState(nextGameState); }
        }

        if (state.matchStartedAtMs) {
          matchStartedAtMsRef.current = state.matchStartedAtMs;
        }
        setEndReason(state.endReason ?? null);
        const winningSeat = state.winnerSeats?.[0];
        const nextWinner = state.finished && winningSeat !== undefined ? (winningSeat === 0 ? 1 : 2) : null;
        setWinner(nextWinner);
        stateRef.current.winner = nextWinner;

        setIsMatchPoint(state.matchPointSeat !== null);
        setIsDeuce(!!state.deuce);
      });

      driver.setOnPointScored((winnerSeat: number, reason: string) => {
        spawnParticles(ballRef.current.x, ballRef.current.y, winnerSeat === mySeat ? '#10b981' : '#f43f5e', 20, 1.5);
        tableTennisAudio.playPointScored(mySeat !== null && winnerSeat === mySeat);
        setPointAnimation({ winner: winnerSeat, reason });
        if (pointTimeoutRef.current) clearTimeout(pointTimeoutRef.current);
        pointTimeoutRef.current = setTimeout(() => setPointAnimation(null), 1400);
      });

      driver.setOnMatchComplete((winnerSeat: number | null) => {
        const nextWinner = winnerSeat === null ? null : winnerSeat === 0 ? 1 : 2;
        setWinner(nextWinner);
        setGameState('gameover');
        stateRef.current.winner = nextWinner;
        stateRef.current.gameState = 'gameover';
        tableTennisAudio.playMatchEnd(
          winnerSeat === null ? 'draw' : mySeat !== null && winnerSeat === mySeat ? 'win' : 'lose',
        );
      });

      driver.start();
      multiplayerInitializedRef.current = true;
      driver.sendReady();

      return () => {
        driver.stop();
        if (pointTimeoutRef.current) clearTimeout(pointTimeoutRef.current);
        driverRef.current = null;
        multiplayerInitializedRef.current = false;
      };
    }
  }, [mode, roomId, matchId, mySeat, spawnParticles]);

  // Keyboard Handlers (Left/Right & Up/Down support)
  useEffect(() => {
    const isTypingTarget = (target: EventTarget | null) => {
      if (!target || typeof target !== 'object') return false;
      const el = target as { tagName?: string; isContentEditable?: boolean };
      const tag = el.tagName?.toUpperCase();
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(el.isContentEditable);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return;
      if (e.key === ' ' || e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault?.();
      }
      if (mode === 'multiplayer') {
        if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A' || e.key === 'ArrowUp' || e.key === 'w' || e.key === 'W') {
          keysRef.current.up = true;
        }
        if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D' || e.key === 'ArrowDown' || e.key === 's' || e.key === 'S') {
          keysRef.current.down = true;
        }
        if (e.key === ' ') {
          keysRef.current.space = true;
          handleMultiplayerServe();
        }
      } else {
        if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A' || e.key === 'w' || e.key === 'W' || e.key === 'ArrowUp') {
          keysRef.current.w = true;
        }
        if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D' || e.key === 's' || e.key === 'S' || e.key === 'ArrowDown') {
          keysRef.current.s = true;
        }
        if (e.key === ' ') {
          keysRef.current.space = true;
          handleServe();
        }
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (mode === 'multiplayer') {
        if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A' || e.key === 'ArrowUp' || e.key === 'w' || e.key === 'W') {
          keysRef.current.up = false;
        }
        if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D' || e.key === 'ArrowDown' || e.key === 's' || e.key === 'S') {
          keysRef.current.down = false;
        }
        if (e.key === ' ') keysRef.current.space = false;
      } else {
        if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A' || e.key === 'w' || e.key === 'W' || e.key === 'ArrowUp') {
          keysRef.current.w = false;
        }
        if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D' || e.key === 's' || e.key === 'S' || e.key === 'ArrowDown') {
          keysRef.current.s = false;
        }
        if (e.key === ' ') keysRef.current.space = false;
      }
    };

    const clearKeys = () => { keysRef.current = { w: false, s: false, up: false, down: false, space: false }; };
    window.addEventListener('blur', clearKeys);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    return () => {
      window.removeEventListener('blur', clearKeys);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
    };
  }, [mode]);

  const handleServe = useCallback(() => {
    const state = stateRef.current;
    if (state.gameState === 'serving') {
      state.gameState = 'playing';
      setGameState('playing');
      const ball = ballRef.current;
      const direction: 1 | -1 = state.server === 1 ? 1 : -1;
      ball.x = state.server === 1 ? 44 : LOGICAL_WIDTH - 44;
      ball.y = (state.server === 1 ? p1Ref.current.y : p2Ref.current.y) + 40;
      ball.speed = 5.0;
      setBallSpeed(5.0);
      ball.vx = state.server === 1 ? ball.speed : -ball.speed;

      if (state.server === 1) {
        const p1Center = p1Ref.current.y + 40;
        const offsetFromCenter = (p1Center - LOGICAL_HEIGHT / 2) / (LOGICAL_HEIGHT / 2);
        ball.vy = offsetFromCenter * 2.8 + (p1Ref.current.vy * 0.05);
      } else {
        ball.vy = (Math.random() - 0.5) * 3.5;
      }

      const shot = tableTennisShot(ball.x, ball.y, direction, ball.speed, ball.vy / ball.speed);
      ball.vx = shot.vx;
      ball.vy = shot.vy;
      ball.z = 32;
      ball.vz = computeServeLaunchVz(ball.x, ball.vx, direction);
      ball.lastHitter = state.server === 1 ? 0 : 1;
      ball.ballSide = state.server === 1 ? 0 : 1;
      ball.netCrossed = false;
      ball.bounceCountAfterHit = 0;
      ball.bounceCount = 0;
      ball.currentRallyState = 'serve';
      ball.inPlay = true;
      trailRef.current = [];
      rallyCountRef.current = 0;
      setRallyCount(0);
      tableTennisAudio.playPaddleHit(5.0);
    }
  }, []);

  const handleMultiplayerServe = useCallback(() => {
    if (driverRef.current?.canServe()) {
      const angle = (Math.random() - 0.5) * 30;
      driverRef.current.sendServe(angle, 5.5);
    }
  }, []);

  const handleScore = useCallback((player: 1 | 2) => {
    ballRef.current.inPlay = false;
    trailRef.current = [];
    const state = stateRef.current;
    if (player === 1) state.p1Score++;
    else state.p2Score++;

    setP1Score(state.p1Score);
    setP2Score(state.p2Score);
    rallyCountRef.current = 0;
    setRallyCount(0);
    setBallSpeed(5.0);

    setPointAnimation({ winner: player === 1 ? 0 : 1, reason: 'POINT' });
    if (pointTimeoutRef.current) clearTimeout(pointTimeoutRef.current);
    pointTimeoutRef.current = setTimeout(() => {
      setPointAnimation(null);
      pointTimeoutRef.current = null;
    }, 1200);

    spawnParticles(ballRef.current.x, ballRef.current.y, '#facc15', 24, 2);

    if ((state.p1Score >= 11 || state.p2Score >= 11) && Math.abs(state.p1Score - state.p2Score) >= 2) {
      state.gameState = 'gameover';
      state.winner = state.p1Score > state.p2Score ? 1 : 2;
      setGameState('gameover');
      setWinner(state.winner);
      setEndReason('POINTS_REACHED');
      tableTennisAudio.playMatchEnd(state.winner === 1 ? 'win' : 'lose');
    } else {
      tableTennisAudio.playPointScored(player === 1);
      const totalPoints = state.p1Score + state.p2Score;
      const isD = state.p1Score >= 10 && state.p2Score >= 10;
      setIsDeuce(isD);
      setIsMatchPoint(
        (state.p1Score >= 10 && state.p1Score > state.p2Score) ||
        (state.p2Score >= 10 && state.p2Score > state.p1Score)
      );

      const servesPerTurn = isD ? 1 : 2;
      if (totalPoints % servesPerTurn === 0) {
        state.server = state.server === 1 ? 2 : 1;
      }

      state.gameState = 'serving';
      setGameState('serving');
      setCurrentServer(state.server);
      ballRef.current.inPlay = false;
      ballRef.current.z = 32;
    }
  }, [spawnParticles]);

  const resetGame = useCallback(() => {
    if (pointTimeoutRef.current) {
      clearTimeout(pointTimeoutRef.current);
      pointTimeoutRef.current = null;
    }
    const state = stateRef.current;
    state.p1Score = 0;
    state.p2Score = 0;
    state.server = 1;
    state.winner = null;
    state.gameState = 'serving';
    setP1Score(0);
    setP2Score(0);
    setWinner(null);
    setGameState('serving');
    setCurrentServer(1);
    setIsMatchPoint(false);
    setIsDeuce(false);
    setPointAnimation(null);
    setEndReason(null);
    trailRef.current = [];
    particlesRef.current = [];
    ballRef.current.inPlay = false;
    ballRef.current.z = 32;
    rallyCountRef.current = 0;
    setRallyCount(0);
    setBallSpeed(5.0);
    matchStartedAtMsRef.current = Date.now();
    setRemainingTime(180);
  }, []);

  // ─── 60 FPS Game Loop ───────────────────────────────────────────────────────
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

    const state = stateRef.current;
    const ball = ballRef.current;
    const p1 = p1Ref.current;
    const p2 = p2Ref.current;
    const keys = keysRef.current;

    const paddleSpeed = 340 * dt;

    if (mode === 'multiplayer' && driverRef.current) {
      const canMove = connectionStatus === 'connected' && !driverRef.current.getLatestState()?.paused
        && !driverRef.current.getLatestState()?.finished;
      if (canMove && mySeat === 0) {
        if (keys.up || keys.w) p1.targetY -= paddleSpeed;
        if (keys.down || keys.s) p1.targetY += paddleSpeed;
        p1.targetY = Math.max(0, Math.min(LOGICAL_HEIGHT - PADDLE_HEIGHT, p1.targetY));
        p1.vy = (p1.targetY - p1.y);
        p1.y += (p1.targetY - p1.y) * (1 - Math.exp(-dt * 60));
      } else if (canMove && mySeat === 1) {
        // In Player 2's inverted camera, moving left on screen increases targetY
        if (keys.up || keys.w) p2TargetYRef.current += paddleSpeed;
        if (keys.down || keys.s) p2TargetYRef.current -= paddleSpeed;
        p2TargetYRef.current = Math.max(0, Math.min(LOGICAL_HEIGHT - PADDLE_HEIGHT, p2TargetYRef.current));
        p2.vy = (p2TargetYRef.current - p2.y);
        p2.y += (p2TargetYRef.current - p2.y) * (1 - Math.exp(-dt * 60));
      }

      const paddleY = mySeat === 0 ? p1.y : p2.y;
      const velocity = mySeat === 0 ? p1.vy : p2.vy;
      if (canMove) driverRef.current.sendPaddleMove(paddleY, velocity);

      const remoteBall = remoteTimelineRef.current.ball(performance.now());
      if (remoteBall) Object.assign(ball, remoteBall);
      else ball.inPlay = false;
      if (ball.inPlay && canMove) {
        trailRef.current.push({ x: ball.x, y: ball.y });
        if (trailRef.current.length > 8) trailRef.current.shift();
      }
    } else {
      // Single Player / AI Mode
      if (keys.w) p1.targetY -= paddleSpeed;
      if (keys.s) p1.targetY += paddleSpeed;
      p1.vy = (p1.targetY - p1.y);
      p1.y += (p1.targetY - p1.y) * (1 - Math.exp(-dt * 60));

      if (state.gameState === 'playing' && ball.inPlay && ball.vx > 0) {
        const targetY = ball.y - 40;
        const currentSpeedRatio = Math.max(1, (ball.speed || 5.0) / 5.0);
        const aiTrackingSpeed = paddleSpeed * Math.min(1.85, 0.85 * (1 + (currentSpeedRatio - 1) * 0.55));
        if (p2.y < targetY - 10) p2.y += aiTrackingSpeed;
        else if (p2.y > targetY + 10) p2.y -= aiTrackingSpeed;
      } else {
        const centerY = LOGICAL_HEIGHT / 2 - 40;
        if (p2.y < centerY - 10) p2.y += paddleSpeed * 0.5;
        else if (p2.y > centerY + 10) p2.y -= paddleSpeed * 0.5;
      }

      if (state.server === 2 && state.gameState === 'serving' && Math.random() < 0.02) {
        handleServe();
      }
    }

    p1.y = Math.max(0, Math.min(LOGICAL_HEIGHT - PADDLE_HEIGHT, p1.y));
    p1.targetY = Math.max(0, Math.min(LOGICAL_HEIGHT - PADDLE_HEIGHT, p1.targetY));
    p2.y = Math.max(0, Math.min(LOGICAL_HEIGHT - PADDLE_HEIGHT, p2.y));

    if (state.gameState === 'serving' && mode !== 'multiplayer') {
      if (state.server === 1) {
        ball.x = 44;
        ball.y = p1.y + 40;
      } else {
        ball.x = LOGICAL_WIDTH - 44;
        ball.y = p2.y + 40;
      }
    } else if (state.gameState === 'playing' && mode !== 'multiplayer' && ball.inPlay) {
      trailRef.current.push({ x: ball.x, y: ball.y });
      if (trailRef.current.length > 8) trailRef.current.shift();

      const subSteps = Math.max(1, Math.min(4, Math.ceil(dt / (1 / 60))));
      const stepScale = (dt * 60) / subSteps;

      for (let step = 0; step < subSteps && ball.inPlay; step++) {
        const prevX = ball.x;
        const prevY = ball.y;
        const prevZ = ball.z;
        const hitter = ball.lastHitter ?? (state.server === 1 ? 0 : 1);

        ball.x += ball.vx * stepScale;
        ball.y += ball.vy * stepScale;
        const effGravity = ball.currentRallyState === 'rally' ? getEffectiveGravity(ball.speed) : 0.08;
        ball.vz -= effGravity * stepScale;
        ball.z += ball.vz * stepScale;

        // Net crossing & net collision check
        const crossedNet = (prevX < 300 && ball.x >= 300) || (prevX > 300 && ball.x <= 300);
        if (crossedNet) {
          const frac = Math.abs(ball.x - prevX) > 1e-6 ? Math.abs(300 - prevX) / Math.abs(ball.x - prevX) : 0.5;
          const zAtNet = prevZ + (ball.z - prevZ) * frac;
          if (zAtNet <= 34) {
            tableTennisAudio.playNetHit();
            handleScore(hitter === 0 ? 2 : 1);
            break;
          }
          ball.netCrossed = true;
        }
        ball.ballSide = (ball.x < 300 ? 0 : 1) as 0 | 1;

        // Side exits end the rally; a table has no walls to return the ball.
        if (ball.y < 0 || ball.y > LOGICAL_HEIGHT) {
          handleScore(hitter === 0 ? 2 : 1);
          break;
        }

        // Table bounce check (z <= 0)
        if (ball.z <= 0) {
          const frac = Math.abs(ball.z - prevZ) > 1e-6 ? Math.max(0, Math.min(1, (0 - prevZ) / (ball.z - prevZ))) : 1;
          const bounceX = prevX + (ball.x - prevX) * frac;
          const bounceY = prevY + (ball.y - prevY) * frac;
          const bounceSide = (bounceX < 300 ? 0 : 1) as 0 | 1;
          const isOnTable = bounceX >= 0 && bounceX <= LOGICAL_WIDTH && bounceY >= 0 && bounceY <= LOGICAL_HEIGHT;

          if (isOnTable) {
            ball.z = 0;
            tableTennisAudio.playTableBounce();
            if (ball.currentRallyState === 'serve') {
              if (ball.bounceCountAfterHit === 0) {
                if (bounceSide === hitter) {
                  ball.bounceCountAfterHit = 1;
                  ball.bounceCount++;
                  const distToNet = Math.max(1, Math.abs(300 - bounceX));
                  const tNet = distToNet / Math.max(0.1, Math.abs(ball.vx));
                  ball.vz = (50 + 0.5 * 0.08 * tNet * tNet) / tNet;
                } else {
                  handleScore(hitter === 0 ? 2 : 1);
                  break;
                }
              } else if (ball.bounceCountAfterHit === 1) {
                if (ball.netCrossed && bounceSide === (1 - hitter)) {
                  ball.bounceCountAfterHit = 2;
                  ball.bounceCount++;
                  ball.currentRallyState = 'rally';
                  ball.vz = Math.max(2.0, Math.abs(ball.vz) * 0.78);
                } else {
                  handleScore(hitter === 0 ? 2 : 1);
                  break;
                }
              } else {
                handleScore(hitter === 0 ? 1 : 2);
                break;
              }
            } else {
              // Normal rally shot!
              if (!ball.netCrossed || bounceSide === hitter) {
                // Bounced on shooter's side before crossing net!
                handleScore(hitter === 0 ? 2 : 1);
                break;
              }
              if (ball.bounceCountAfterHit === 0) {
                ball.bounceCountAfterHit = 1;
                ball.bounceCount++;
                ball.vz = Math.max(1.8, Math.abs(ball.vz) * 0.78);
              } else {
                handleScore(hitter === 0 ? 1 : 2);
                break;
              }
            }
          } else {
            if (ball.bounceCountAfterHit === 0) {
              handleScore(hitter === 0 ? 2 : 1);
            } else {
              handleScore(hitter === 0 ? 1 : 2);
            }
            break;
          }
        }

        const ballRadius = 6;

        // P1 Paddle Collision (with anti-tunneling margin)
        if (
          ball.inPlay && ball.vx < 0 &&
          ball.x - ballRadius <= 48 &&
          ball.x + ballRadius >= 10 &&
          ball.y >= p1.y - ballRadius - 6 &&
          ball.y <= p1.y + 80 + ballRadius + 6
        ) {
          ball.x = 36 + ballRadius;
          ball.speed = Math.min(ball.speed + 0.80, 15.0);
          setBallSpeed(ball.speed);

          const hitPos = (ball.y - (p1.y + 40)) / 40;
          const shot = tableTennisShot(ball.x, ball.y, 1, ball.speed,
            hitPos * 0.3 + Math.max(-0.06, Math.min(0.06, p1.vy * 0.01)));
          ball.vx = shot.vx;
          ball.vy = shot.vy;
          ball.z = 32;
          ball.vz = computeRallyLaunchVz(ball.x, shot.vx, 1, ball.speed);
          ball.lastHitter = 0;
          ball.ballSide = 0;
          ball.netCrossed = false;
          ball.bounceCountAfterHit = 0;
          ball.bounceCount = 0;
          ball.currentRallyState = 'rally';
          const hitCount = Math.round(12 * Math.min(2, ball.speed / 5.0));
          spawnParticles(ball.x, ball.y, '#f43f5e', hitCount, ball.speed / 5.0);
          tableTennisAudio.playPaddleHit(ball.speed);
          rallyCountRef.current++;
          setRallyCount(rallyCountRef.current);
        }

        // P2 Paddle Collision (with anti-tunneling margin)
        if (
          ball.inPlay && ball.vx > 0 &&
          ball.x + ballRadius >= LOGICAL_WIDTH - 48 &&
          ball.x - ballRadius <= LOGICAL_WIDTH - 10 &&
          ball.y >= p2.y - ballRadius - 6 &&
          ball.y <= p2.y + 80 + ballRadius + 6
        ) {
          ball.x = LOGICAL_WIDTH - 36 - ballRadius;
          ball.speed = Math.min(ball.speed + 0.80, 15.0);
          setBallSpeed(ball.speed);

          const hitPos = (ball.y - (p2.y + 40)) / 40;
          const shot = tableTennisShot(ball.x, ball.y, -1, ball.speed, hitPos * 0.3);
          ball.vx = shot.vx;
          ball.vy = shot.vy;
          ball.z = 32;
          ball.vz = computeRallyLaunchVz(ball.x, shot.vx, -1, ball.speed);
          ball.lastHitter = 1;
          ball.ballSide = 1;
          ball.netCrossed = false;
          ball.bounceCountAfterHit = 0;
          ball.bounceCount = 0;
          ball.currentRallyState = 'rally';
          const hitCount = Math.round(12 * Math.min(2, ball.speed / 5.0));
          spawnParticles(ball.x, ball.y, '#3b82f6', hitCount, ball.speed / 5.0);
          tableTennisAudio.playPaddleHit(ball.speed);
          rallyCountRef.current++;
          setRallyCount(rallyCountRef.current);
        }

        if (ball.inPlay && ball.x < -20) {
          const bouncedOnTargetSide = ball.currentRallyState === 'serve'
            ? ball.bounceCountAfterHit >= 2
            : ball.bounceCountAfterHit >= 1;
          handleScore(!bouncedOnTargetSide ? (hitter === 0 ? 2 : 1) : 2);
          break;
        }
        if (ball.inPlay && ball.x > LOGICAL_WIDTH + 20) {
          const bouncedOnTargetSide = ball.currentRallyState === 'serve'
            ? ball.bounceCountAfterHit >= 2
            : ball.bounceCountAfterHit >= 1;
          handleScore(!bouncedOnTargetSide ? (hitter === 0 ? 2 : 1) : 1);
          break;
        }
      }
    }

    // Particle decay
    for (let i = particlesRef.current.length - 1; i >= 0; i--) {
      const p = particlesRef.current[i]!;
      p.x += p.vx;
      p.y += p.vy;
      p.life -= dt;
      if (p.life <= 0) particlesRef.current.splice(i, 1);
    }

    // Determine Dynamic Camera State
    let cameraState: CameraState = 'RALLY';
    if (state.gameState === 'gameover') {
      cameraState = 'MATCH_END';
    } else if (pointAnimation !== null) {
      cameraState = 'POINT_END';
    } else if (state.gameState === 'serving') {
      cameraState = 'SERVE';
    } else if (ball.inPlay && Math.abs(ball.vx) > 7.5) {
      cameraState = 'BALL_FOLLOW';
    }

    // ── 3D Perspective Render (Flip to Near Side for Player 2) ──
    const isP2View = mode === 'multiplayer' && mySeat === 1;

    const playbackPaddles = mode === 'multiplayer'
      ? remoteTimelineRef.current.paddles(performance.now()) : [p1.y, p2.y];
    // Jitter buffering belongs to the opponent. Keep the local input preview
    // responsive; the server still decides every paddle contact and point.
    if (mode === 'multiplayer' && mySeat === 0) playbackPaddles[0] = p1.y;
    if (mode === 'multiplayer' && mySeat === 1) playbackPaddles[1] = p2.y;
    const nearY = isP2View ? (LOGICAL_HEIGHT - PADDLE_HEIGHT) - playbackPaddles[1] : playbackPaddles[0];
    const nearVy = isP2View ? -p2.vy : p1.vy;
    const farY = isP2View ? (LOGICAL_HEIGHT - PADDLE_HEIGHT) - playbackPaddles[0] : playbackPaddles[1];
    const farVy = isP2View ? -p1.vy : p2.vy;

    const renderBall = isP2View
      ? {
          ...ball,
          x: LOGICAL_WIDTH - ball.x,
          y: LOGICAL_HEIGHT - ball.y,
          vx: -ball.vx,
          vy: -ball.vy,
          z: ball.z,
          vz: ball.vz,
          speed: ball.speed,
          inPlay: ball.inPlay,
        }
      : ball;

    const renderTrail = isP2View
      ? trailRef.current.map((t) => ({ x: LOGICAL_WIDTH - t.x, y: LOGICAL_HEIGHT - t.y }))
      : trailRef.current;

    TableTennis3DRenderer.renderScene(
      ctx,
      nearY,
      nearVy,
      farY,
      farVy,
      renderBall,
      renderTrail,
      particlesRef.current,
      cameraState,
      dt,
      isPortrait,
      isP2View ? 'blue' : 'red',
      isP2View ? 'red' : 'blue'
    );
  }, true);

  // ── Input Coordinates Mapping (Horizontal Paddle Movement across Near Baseline) ──
  const handlePointerMove = (clientX: number) => {
    if (!canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    const canvasW = isPortrait ? PORTRAIT_CANVAS_WIDTH : CANVAS_WIDTH;
    const canvasH = isPortrait ? PORTRAIT_CANVAS_HEIGHT : CANVAS_HEIGHT;
    const baselineLeft = isPortrait ? 45 : 125;
    const baselineRight = isPortrait ? 435 : 675;

    const scale = Math.min(rect.width / canvasW, rect.height / canvasH);
    const renderedW = canvasW * scale;
    const offsetX = (rect.width - renderedW) / 2;
    const canvasX = (clientX - rect.left - offsetX) / scale;

    const u = Math.max(0, Math.min(1, (canvasX - baselineLeft) / (baselineRight - baselineLeft)));
    const targetPaddlePos = u * (LOGICAL_HEIGHT - PADDLE_HEIGHT);
    const clampedY = Math.max(0, Math.min(LOGICAL_HEIGHT - PADDLE_HEIGHT, targetPaddlePos));

    if (mode === 'multiplayer') {
      if (mySeat === 0) {
        p1Ref.current.targetY = clampedY;
      } else if (mySeat === 1) {
        // Player 2's screen left-to-right u maps to (LOGICAL_HEIGHT - PADDLE_HEIGHT) - clampedY in logical coordinates
        p2TargetYRef.current = (LOGICAL_HEIGHT - PADDLE_HEIGHT) - clampedY;
      }
    } else {
      p1Ref.current.targetY = clampedY;
    }
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    handlePointerMove(e.clientX);
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLCanvasElement>) => {
    if (e.touches[0]) {
      handlePointerMove(e.touches[0].clientX);
    }
  };

  const handleCanvasClick = () => {
    if (mode === 'multiplayer') {
      handleMultiplayerServe();
    } else if (gameState === 'serving') {
      handleServe();
    }
  };

  return (
    <GameWrapper
      title="Table Tennis 3D Pro"
      gameId="table-tennis"
      mode={mode}
      stake={stake}
      onBack={onBack}
      isFullscreen
      isGameOver={gameState === 'gameover'}
      readyForMultiplayer={mode !== 'multiplayer' || Boolean(room && matchId)}
      hideFloatingExitOnMobile={true}
      hideFloatingExitOnDesktop={true}
    >
      <div className="flex flex-col lg:flex-row items-center justify-center gap-2 lg:gap-4 w-full h-full p-1 sm:p-3 relative select-none overflow-hidden">
        
        {/* CENTER 3D COURT CONTAINER */}
        <div className={`relative flex flex-col items-center justify-start sm:justify-center w-full h-full flex-1 max-w-[min(98vw,calc((100dvh-5rem)*1.54),1200px)] shrink-0 overflow-hidden ${mode === 'multiplayer' ? 'lg:min-w-0' : ''}`}>
          
          {/* TOP BROADCAST TOURNAMENT SCOREBOARD HUD */}
          <div className="relative w-full z-20 shrink-0 mb-1.5 sm:mb-2.5 bg-slate-950/90 backdrop-blur-xl border border-slate-800/80 rounded-xl sm:rounded-2xl p-1.5 sm:p-2.5 flex items-center justify-between shadow-2xl gap-1.5 sm:gap-3 pointer-events-auto select-none">
            
            {/* Left Card: Always LOCAL PLAYER (Foreground / Near side) */}
            <div className="min-w-0 flex items-center gap-1.5 sm:gap-2.5">
              <div className={`w-7 h-7 sm:w-9 sm:h-9 rounded-lg sm:rounded-xl border flex items-center justify-center font-black text-[11px] sm:text-xs shrink-0 ${
                mySeat === 1
                  ? 'bg-gradient-to-br from-sky-500/20 to-sky-600/30 border-sky-500/50 text-sky-400'
                  : 'bg-gradient-to-br from-rose-500/20 to-rose-600/30 border-rose-500/50 text-rose-400'
              }`}>
                {mySeat === 1 ? 'P2' : 'P1'}
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-1 sm:gap-1.5">
                  <span className="block min-w-0 text-[11px] sm:text-xs md:text-sm font-black text-slate-100 uppercase tracking-wide truncate max-w-[65px] sm:max-w-[120px]">
                    {mySeat === 1 ? p2Name : p1Name}
                  </span>
                  {(mySeat === 1 ? p2Sets : p1Sets) > 0 && (
                    <span className={`px-1 py-0.5 rounded text-[8px] sm:text-[10px] font-black border ${
                      mySeat === 1
                        ? 'bg-sky-500/20 text-sky-400 border-sky-500/30'
                        : 'bg-rose-500/20 text-rose-400 border-rose-500/30'
                    }`}>
                      {(mySeat === 1 ? p2Sets : p1Sets)}S
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1 mt-0.5">
                  <span className={`w-1.5 h-1.5 rounded-full ${
                    (mySeat === 1 ? currentServer === 2 : currentServer === 1)
                      ? (mySeat === 1 ? 'bg-sky-400 animate-pulse' : 'bg-rose-400 animate-pulse')
                      : 'bg-slate-600'
                  }`} />
                  <span className={`text-[8px] sm:text-[10px] font-bold uppercase tracking-wider ${
                    (mySeat === 1 ? currentServer === 2 : currentServer === 1)
                      ? (mySeat === 1 ? 'text-sky-400 font-extrabold' : 'text-rose-400 font-extrabold')
                      : 'text-slate-400'
                  }`}>
                    {(mySeat === 1 ? currentServer === 2 : currentServer === 1) ? 'Serve' : 'Ready'}
                  </span>
                </div>
              </div>
            </div>

            {/* Center: Scores, Large Match Timer & Controls */}
            <div className="flex items-center gap-1.5 sm:gap-3 bg-slate-900/90 px-2 sm:px-4 py-1 rounded-lg sm:rounded-xl border border-slate-800 shadow-inner shrink-0">
              <span className={`text-xl sm:text-3xl font-black font-mono tracking-tight ${
                mySeat === 1 ? 'text-sky-400' : 'text-rose-400'
              }`}>
                {String(mySeat === 1 ? p2Score : p1Score).padStart(2, '0')}
              </span>

              {/* ENLARGED MATCH TIMER BADGE */}
              <div className={`flex items-center gap-1 sm:gap-1.5 px-2 sm:px-3 py-0.5 sm:py-1 rounded-md sm:rounded-lg border shadow-sm transition-all ${
                remainingTime <= 30
                  ? 'bg-rose-950/60 border-rose-500/80 text-rose-300 animate-pulse shadow-rose-500/20'
                  : 'bg-slate-950/80 border-slate-700/80 text-amber-300'
              }`}>
                <Timer className={`w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0 ${
                  remainingTime <= 30 ? 'text-rose-400 animate-spin-slow' : 'text-amber-400'
                }`} />
                <span className="text-xs sm:text-base md:text-lg font-black font-mono tracking-wider tabular-nums leading-none">
                  {Math.floor(remainingTime / 60).toString().padStart(2, '0')}:{(remainingTime % 60).toString().padStart(2, '0')}
                </span>
              </div>

              <span className={`text-xl sm:text-3xl font-black font-mono tracking-tight ${
                mySeat === 1 ? 'text-rose-400' : 'text-sky-400'
              }`}>
                {String(mySeat === 1 ? p1Score : p2Score).padStart(2, '0')}
              </span>

              <button
                type="button"
                onClick={toggleMute}
                className="p-1 sm:p-1.5 rounded-lg bg-slate-800/80 hover:bg-slate-700 border border-slate-700/80 text-slate-300 hover:text-white flex items-center justify-center transition-all active:scale-95 cursor-pointer"
                title={isMuted ? 'Unmute Sound' : 'Mute Sound'}
                aria-label={isMuted ? 'Unmute Sound' : 'Mute Sound'}
              >
                {isMuted ? <VolumeX className="w-3.5 h-3.5 text-rose-400" /> : <Volume2 className="w-3.5 h-3.5" />}
              </button>

              {mode === 'multiplayer' ? (
                <button
                  type="button"
                  onClick={() => setShowMobilePanel(true)}
                  className="xl:hidden p-1 sm:p-1.5 rounded-lg bg-indigo-600/30 hover:bg-indigo-600/50 border border-indigo-500/50 text-indigo-300 flex items-center gap-1 text-[10px] sm:text-xs font-bold shadow-md transition-all active:scale-95 cursor-pointer ml-0.5 sm:ml-1"
                  title="Match Details & Chat"
                >
                  <Users className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Details</span>
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={resetGame}
                    className="p-1 sm:p-1.5 rounded-lg bg-slate-800/80 hover:bg-slate-700 border border-slate-700/80 text-slate-300 hover:text-white flex items-center gap-1 text-[10px] sm:text-xs font-bold transition-all active:scale-95 cursor-pointer"
                    title="Restart Match"
                    aria-label="Restart Match"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={onBack}
                    className="px-1.5 sm:px-2.5 py-1 rounded-lg bg-rose-600/20 hover:bg-rose-600 border border-rose-500/40 text-rose-300 hover:text-white flex items-center gap-1 text-[10px] sm:text-xs font-bold shadow-md transition-all active:scale-95 cursor-pointer ml-0.5 sm:ml-1"
                    title="Exit Game"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Exit</span>
                  </button>
                </>
              )}
            </div>

            {/* Right Card: Always OPPONENT (Background / Far side) */}
            <div className="min-w-0 flex items-center justify-end gap-1.5 sm:gap-2.5 text-right">
              <div className="min-w-0">
                <div className="flex items-center justify-end gap-1 sm:gap-1.5">
                  {(mySeat === 1 ? p1Sets : p2Sets) > 0 && (
                    <span className={`px-1 py-0.5 rounded text-[8px] sm:text-[10px] font-black border ${
                      mySeat === 1
                        ? 'bg-rose-500/20 text-rose-400 border-rose-500/30'
                        : 'bg-sky-500/20 text-sky-400 border-sky-500/30'
                    }`}>
                      {(mySeat === 1 ? p1Sets : p2Sets)}S
                    </span>
                  )}
                  <span className="block min-w-0 text-[11px] sm:text-xs md:text-sm font-black text-slate-100 uppercase tracking-wide truncate max-w-[65px] sm:max-w-[120px]">
                    {mySeat === 1 ? p1Name : p2Name}
                  </span>
                </div>
                <div className="flex items-center justify-end gap-1 mt-0.5">
                  <span className={`text-[8px] sm:text-[10px] font-bold uppercase tracking-wider ${
                    (mySeat === 1 ? currentServer === 1 : currentServer === 2)
                      ? (mySeat === 1 ? 'text-rose-400 font-extrabold' : 'text-sky-400 font-extrabold')
                      : 'text-slate-400'
                  }`}>
                    {(mySeat === 1 ? currentServer === 1 : currentServer === 2) ? 'Serve' : 'Ready'}
                  </span>
                  <span className={`w-1.5 h-1.5 rounded-full ${
                    (mySeat === 1 ? currentServer === 1 : currentServer === 2)
                      ? (mySeat === 1 ? 'bg-rose-400 animate-pulse' : 'bg-sky-400 animate-pulse')
                      : 'bg-slate-600'
                  }`} />
                </div>
              </div>
              <div className={`w-7 h-7 sm:w-9 sm:h-9 rounded-lg sm:rounded-xl border flex items-center justify-center font-black text-[11px] sm:text-xs shrink-0 ${
                mySeat === 1
                  ? 'bg-gradient-to-br from-rose-500/20 to-rose-600/30 border-rose-500/50 text-rose-400'
                  : 'bg-gradient-to-br from-sky-500/20 to-sky-600/30 border-sky-500/50 text-sky-400'
              }`}>
                {mySeat === 1 ? 'P1' : 'P2'}
              </div>
            </div>

          </div>

          {/* MAIN 3D TABLE TENNIS CANVAS */}
          <div className={`relative w-full flex-1 min-h-0 ${isPortrait ? 'aspect-[480/800]' : 'aspect-[800/520]'} max-h-[calc(100dvh-5.5rem)] bg-[#070b14] rounded-xl sm:rounded-3xl overflow-hidden border border-indigo-500/30 shadow-[0_15px_40px_rgba(0,0,0,0.85)] flex justify-center items-center`}>
            <canvas
              ref={canvasRef}
              width={isPortrait ? PORTRAIT_CANVAS_WIDTH : CANVAS_WIDTH}
              height={isPortrait ? PORTRAIT_CANVAS_HEIGHT : CANVAS_HEIGHT}
              onMouseMove={handleMouseMove}
              onMouseDown={(e) => handlePointerMove(e.clientX)}
              onTouchStart={(e) => {
                if (e.touches[0]) handlePointerMove(e.touches[0].clientX);
              }}
              onTouchMove={handleTouchMove}
              onTouchEnd={() => {
                if (gameState === 'serving') {
                  lastTouchServeAtRef.current = Date.now();
                  handleCanvasClick();
                }
              }}
              onClick={() => {
                if (Date.now() - lastTouchServeAtRef.current < 350) return;
                handleCanvasClick();
              }}
              className="w-full h-full object-contain cursor-crosshair touch-none"
            />

            {/* Broadcast Overlays */}
            <TableTennisOverlays
              isGameOver={gameState === 'gameover'}
              winner={winner}
              mySeat={mySeat}
              p1Score={p1Score}
              p2Score={p2Score}
              p1Name={p1Name}
              p2Name={p2Name}
              isMultiplayer={mode === 'multiplayer'}
              endReason={endReason}
              isMatchPoint={isMatchPoint}
              isDeuce={isDeuce}
              pointAnimation={pointAnimation}
              isServing={gameState === 'serving' && (mode !== 'multiplayer' || (connectionStatus === 'connected' && !driverRef.current?.getLatestState()?.paused))}
              currentServer={currentServer}
              rallyCount={rallyCount}
              ballSpeed={ballSpeed}
              rematchPending={rematchPending}
              rematchFromOpponent={rematchFromOpponent}
              onAcceptRematch={mode === 'multiplayer' ? () => void useMultiplayerStore.getState().acceptRematch() : undefined}
              onServe={handleCanvasClick}
              onReplay={mode === 'multiplayer' ? () => void useMultiplayerStore.getState().requestRematch() : resetGame}
              onExit={onBack}
            />
          </div>
        </div>

        {/* MULTIPLAYER PANEL (DESKTOP >= xl) */}
        {mode === 'multiplayer' && (
          <div className="hidden xl:flex flex-col flex-shrink-0 h-full max-h-[calc(100dvh-4.25rem)] justify-center py-1">
            <div className="overflow-y-auto max-h-full pr-1.5 custom-scrollbar">
              <MultiplayerMatchPanel compact />
            </div>
          </div>
        )}

        {/* ═══ MOBILE CENTERED MULTIPLAYER DETAILS MODAL ═══ */}
        {mode === 'multiplayer' && showMobilePanel && (
          <div className="xl:hidden fixed inset-0 z-[120] bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 animate-in fade-in">
            <div
              className="fixed inset-0"
              onClick={() => setShowMobilePanel(false)}
              aria-hidden="true"
            />
            <div className="relative z-10 bg-slate-900/98 border border-slate-700/80 rounded-3xl p-4 max-h-[88vh] w-full max-w-sm overflow-y-auto flex flex-col gap-3 shadow-[0_20px_50px_rgba(0,0,0,0.8)] animate-in zoom-in-95 duration-200 custom-scrollbar">
              <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                <div className="flex items-center gap-2">
                  <div className="w-7 h-7 rounded-lg bg-indigo-500/20 border border-indigo-500/40 flex items-center justify-center text-indigo-400">
                    <Users size={15} />
                  </div>
                  <div>
                    <h3 className="text-sm font-black text-white leading-tight">Match Details & Chat</h3>
                    {room && <p className="text-[10px] text-slate-400 font-mono">Room: <span className="font-bold text-indigo-300">{room.code}</span></p>}
                  </div>
                </div>
                <button
                  onClick={() => setShowMobilePanel(false)}
                  className="p-1.5 rounded-full text-slate-400 hover:text-white bg-slate-800 transition-colors cursor-pointer"
                  aria-label="Close panel"
                >
                  <X size={16} />
                </button>
              </div>

              {/* Match Panel & Chat */}
              <div className="w-full flex justify-center py-1">
                <MultiplayerMatchPanel compact={false} showControls={true} showChat={true} className="w-full max-w-full" />
              </div>
            </div>
          </div>
        )}
      </div>

    </GameWrapper>
  );
};

export default TableTennisGame;
