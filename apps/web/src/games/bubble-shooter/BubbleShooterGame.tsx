import React, { useRef, useEffect, useState, useCallback } from 'react';
import { GameWrapper } from '../../components/GameWrapper';
import { useGameLoop } from '../shared/hooks/useGameLoop';
import { useMultiplayerStore } from '../../store/multiplayerStore';
import { MultiplayerMatchPanel } from '../shared/components/MultiplayerMatchPanel';
import { BUBBLE_SHOOTER_VISUAL_CONFIG, prefersReducedMotion } from './constants/bubbleShooterVisualConfig';
import { Bubble3DRenderer } from './utils/bubble3DRenderer';
import { BubbleShooterOverlays } from './components/BubbleShooterOverlays';
import { BUBBLE_SHOOTER_GEOMETRY, bubbleGridX as getGridX, bubbleGridY as getGridY, traceBubbleShot } from '@gaming-hub/game-engine';
import type { BubbleShooterPlayerState, BubbleShooterServerState } from '@gaming-hub/game-engine';
import { BubbleMultiplayerPresentation, createBubbleFlight, advanceBubbleFlight, bubbleShotEffects } from './utils/multiplayerPresentation';
import { bubbleAudio } from './utils/bubbleAudio';
import { Trophy, Flame, RefreshCcw, HelpCircle, Users, X, Volume2, VolumeX, Clock } from 'lucide-react';

interface BubbleShooterProps {
  mode: 'ai' | 'multiplayer';
  stake: number;
  onBack: () => void;
}

type RemotePlayer = BubbleShooterPlayerState;
type RemoteState = BubbleShooterServerState & { matchRemainingMs?: number };

const COLORS = ['#fb7185', '#818cf8', '#34d399', '#fbbf24', '#c084fc'];
const RADIUS = BUBBLE_SHOOTER_VISUAL_CONFIG.radius; // 16
const DIAMETER = RADIUS * 2; // 32
const COLS = BUBBLE_SHOOTER_VISUAL_CONFIG.cols;
const ROW_HEIGHT = RADIUS * Math.sqrt(3); // ~27.7
const CANVAS_WIDTH = BUBBLE_SHOOTER_VISUAL_CONFIG.canvasWidth; // 384
const CANVAS_HEIGHT = BUBBLE_SHOOTER_VISUAL_CONFIG.canvasHeight; // 580
const SHOOTER_X = BUBBLE_SHOOTER_GEOMETRY.shooterX;
const SHOOTER_Y = BUBBLE_SHOOTER_GEOMETRY.shooterY;
const SPEED = BUBBLE_SHOOTER_VISUAL_CONFIG.speed; // 1200

function formatMatchTimer(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${min}:${String(sec).padStart(2, '0')}`;
}

type GridBubble = {
  row: number;
  col: number;
  x: number;
  y: number;
  color: string;
  type: 'normal' | 'bomb' | 'rainbow';
  popScale?: number;
};

type MovingBubble = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  color: string;
  type: 'normal' | 'bomb' | 'rainbow';
};

type FallingBubble = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  rotation: number;
  vRot: number;
  color: string;
  type: 'normal' | 'bomb' | 'rainbow';
};

type Particle = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  color: string;
  size: number;
};

type FloatingText = {
  x: number;
  y: number;
  text: string;
  life: number;
  maxLife: number;
  color: string;
  scale: number;
};

// ─── Multiplayer Opponent Mini-Board Preview ─────────────────────────────────
const OpponentMiniBoard: React.FC<{ player: RemotePlayer; name: string }> = ({ player, name }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const scale = Math.min(canvas.width / CANVAS_WIDTH, canvas.height / CANVAS_HEIGHT);
    ctx.save();
    ctx.scale(scale, scale);

    // Dark arena background
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);

    // Danger line
    ctx.strokeStyle = 'rgba(239, 68, 68, 0.35)';
    ctx.lineWidth = 2;
    ctx.setLineDash([8, 6]);
    ctx.beginPath();
    ctx.moveTo(0, SHOOTER_Y - 10);
    ctx.lineTo(CANVAS_WIDTH, SHOOTER_Y - 10);
    ctx.stroke();
    ctx.setLineDash([]);

    player.grid.forEach((b) => {
      const x = getGridX(b.row, b.col);
      const y = getGridY(b.row, player.topOffset);
      Bubble3DRenderer.drawBubble(ctx, x, y, b.color, b.type, RADIUS * 0.9);
    });

    ctx.restore();
  }, [player]);

  return (
    <div className="flex flex-col items-center bg-slate-900/90 border border-slate-800 p-3 rounded-2xl shadow-xl w-full">
      <div className="flex items-center justify-between gap-1.5 w-full mb-1.5 px-1">
        <span className="text-xs font-bold text-slate-300 truncate">⚔️ {name}</span>
        <div className="flex items-center gap-1.5 shrink-0">
          {player.status !== 'playing' && (
            <span className={`text-[9px] font-black uppercase px-1.5 py-0.5 rounded border ${
              player.status === 'won'
                ? 'text-emerald-400 bg-emerald-950/50 border-emerald-500/40'
                : 'text-rose-400 bg-rose-950/50 border-rose-500/40'
            }`}>
              {player.status === 'won' ? 'Won' : 'Out'}
            </span>
          )}
          <span className="text-xs font-black text-amber-400">{player.score} pts</span>
        </div>
      </div>
      <canvas
        ref={canvasRef}
        width={160}
        height={242}
        className="rounded-xl border border-slate-800 bg-[#070b14] shadow-inner"
      />
    </div>
  );
};

export const BubbleShooterGame: React.FC<BubbleShooterProps> = ({ mode, stake, onBack }) => {
  const isMultiplayer = mode === 'multiplayer';
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const gameState = useMultiplayerStore((s) => s.gameState);
  const winner = useMultiplayerStore((s) => s.winner);
  const mySeat = useMultiplayerStore((s) => s.mySeat);
  const isSpectator = useMultiplayerStore((s) => s.isSpectator);
  const room = useMultiplayerStore((s) => s.room);
  const matchId = useMultiplayerStore((s) => s.matchId);
  const rematchState = useMultiplayerStore((s) => s.rematchState);
  const roomPlayers = room?.players ?? [];
  const spectatorMode = isMultiplayer && (Boolean(isSpectator) || mySeat == null);
  const watchedSeat = spectatorMode ? 0 : mySeat;

  const [score, setScore] = useState(0);
  const [shotsUntilDrop, setShotsUntilDrop] = useState(2);
  const [bestCombo, setBestCombo] = useState(0);
  const [poppedCount, setPoppedCount] = useState(0);
  const [gameOver, setGameOver] = useState(false);
  const [win, setWin] = useState(false);
  const [lose, setLose] = useState(false);
  const [isDraw, setIsDraw] = useState(false);
  const [showRules, setShowRules] = useState(false);
  const [showMobileMatchModal, setShowMobileMatchModal] = useState(false);
  const [isMuted, setIsMuted] = useState(() => bubbleAudio.isMuted());
  const [clockNow, setClockNow] = useState(() => Date.now());

  // Game State Refs
  const gridRef = useRef<GridBubble[]>([]);
  const shotsFiredRef = useRef(0);
  const nextBubbleRef = useRef<{ color: string; type: 'normal' | 'bomb' | 'rainbow' }>({ color: COLORS[0]!, type: 'normal' });
  const loadedBubbleRef = useRef<{ color: string; type: 'normal' | 'bomb' | 'rainbow' }>({ color: COLORS[1]!, type: 'normal' });
  const movingBubbleRef = useRef<MovingBubble | null>(null);
  const fallingBubblesRef = useRef<FallingBubble[]>([]);
  const particlesRef = useRef<Particle[]>([]);
  const floatingTextsRef = useRef<FloatingText[]>([]);
  const mousePosRef = useRef<{ x: number; y: number }>({ x: SHOOTER_X, y: 0 });
  const lastTouchShotAtRef = useRef(-Infinity);
  const topOffsetRef = useRef(0);
  const screenShakeRef = useRef(0);
  const multiplayerPresentationRef = useRef(new BubbleMultiplayerPresentation());
  const remoteFlightRef = useRef<ReturnType<typeof createBubbleFlight> | null>(null);
  const shotTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const presentedSequenceRef = useRef(0);
  const hasPresentedStateRef = useRef(false);
  const finishedSoundPlayedRef = useRef(false);
  const [shotError, setShotError] = useState<string | null>(null);
  const trajectoryCacheRef = useRef<{ grid: GridBubble[]; topOffset: number; angle: number; points: { x: number; y: number }[] } | null>(null);
  const comboStreakRef = useRef(0);

  const getNextBubble = useCallback((): { color: string; type: 'normal' | 'bomb' | 'rainbow' } => {
    const rand = Math.random();
    if (rand < 0.03) return { color: '#000000', type: 'bomb' };
    if (rand < 0.06) return { color: '#ffffff', type: 'rainbow' };

    if (gridRef.current.length > 0) {
      const activeColors = Array.from(new Set(gridRef.current.filter((b) => b.type === 'normal').map((b) => b.color)));
      if (activeColors.length > 0) {
        return { color: activeColors[Math.floor(Math.random() * activeColors.length)]!, type: 'normal' };
      }
    }
    return { color: COLORS[Math.floor(Math.random() * COLORS.length)]!, type: 'normal' };
  }, []);

  const initGrid = useCallback(() => {
    topOffsetRef.current = 0;
    shotsFiredRef.current = 0;
    screenShakeRef.current = 0;
    comboStreakRef.current = 0;
    setShotsUntilDrop(2);

    const initialRows = 5;
    const grid: GridBubble[] = [];
    for (let r = 0; r < initialRows; r++) {
      const cols = Math.abs(r % 2) === 0 ? COLS : COLS - 1;
      for (let c = 0; c < cols; c++) {
        grid.push({
          row: r,
          col: c,
          x: getGridX(r, c),
          y: getGridY(r, 0),
          color: COLORS[Math.floor(Math.random() * COLORS.length)]!,
          type: 'normal',
        });
      }
    }
    gridRef.current = grid;
    loadedBubbleRef.current = getNextBubble();
    nextBubbleRef.current = getNextBubble();
  }, [getNextBubble]);

  useEffect(() => {
    if (!isMultiplayer) {
      initGrid();
    }
  }, [initGrid, isMultiplayer]);

  const applyMultiplayerSnapshot = useCallback((s: RemoteState) => {
    const me = s.players.find(p => p.seat === watchedSeat) ?? s.players[0];
    if (!me) return;
    const prevTopOffset = topOffsetRef.current;
    const prevSeq = presentedSequenceRef.current;
    const shot = me.lastShot;
    const isNewShot = Boolean(shot && hasPresentedStateRef.current && shot.sequence > prevSeq);

    if (isNewShot && shot) {
      presentedSequenceRef.current = shot.sequence;
      const effects = bubbleShotEffects(gridRef.current, me);
      if (shot.result !== 'miss' && shot.matchedCount > 0) {
        effects.popped.forEach(b => {
          for (let i = 0; i < 8; i++) particlesRef.current.push({
            x: getGridX(b.row, b.col), y: getGridY(b.row, prevTopOffset), vx: (Math.random() - 0.5) * 550,
            vy: (Math.random() - 0.5) * 550 - 80, life: 0.6, maxLife: 0.6,
            color: b.color, size: 3,
          });
        });
        effects.dropped.forEach(b => fallingBubblesRef.current.push({
          x: getGridX(b.row, b.col), y: getGridY(b.row, prevTopOffset),
          vx: (Math.random() - 0.5) * 160, vy: -Math.random() * 120,
          rotation: 0, vRot: (Math.random() - 0.5) * 8, color: b.color, type: b.type,
        }));
        floatingTextsRef.current.push({
          x: getGridX(shot.row, shot.col), y: getGridY(shot.row, prevTopOffset),
          text: `+${shot.points}${me.combo > 1 ? ` · ${me.combo}x COMBO` : ''}`,
          life: 1.2, maxLife: 1.2, color: '#34d399', scale: 1.3,
        });
        setPoppedCount(p => p + shot.matchedCount + shot.droppedCount);
        setBestCombo(previous => Math.max(previous, me.combo));
        if (!prefersReducedMotion()) screenShakeRef.current = shot.type === 'bomb' ? 14 : 5;
        if (shot.type === 'bomb') bubbleAudio.play('bomb');
        else if (me.combo > 1) bubbleAudio.play('combo');
        else bubbleAudio.play('pop');
        if (shot.droppedCount > 0) bubbleAudio.play('drop');
      }
    }

    // Warn player when opponent's combo/bomb sends a garbage penalty row onto their board
    if (hasPresentedStateRef.current && me.topOffset > prevTopOffset && !isNewShot) {
      floatingTextsRef.current.push({
        x: CANVAS_WIDTH / 2,
        y: 120,
        text: '⚠️ INCOMING ROW!',
        life: 1.3,
        maxLife: 1.3,
        color: '#f43f5e',
        scale: 1.4,
      });
      if (!prefersReducedMotion()) screenShakeRef.current = Math.max(screenShakeRef.current, 8);
      bubbleAudio.play('garbage');
    }

    if (!hasPresentedStateRef.current) presentedSequenceRef.current = shot?.sequence ?? 0;
    hasPresentedStateRef.current = true;
    gridRef.current = me.grid.map(b => ({ ...b, x: getGridX(b.row, b.col), y: getGridY(b.row, me.topOffset) }));
    topOffsetRef.current = me.topOffset;
    shotsFiredRef.current = me.shotsFired;
    setShotsUntilDrop(2 - (me.shotsFired % 2));
    // The server's nextBubble is the cannon's loaded bubble; queuedBubble is its preview.
    loadedBubbleRef.current = me.nextBubble;
    nextBubbleRef.current = me.queuedBubble ?? me.nextBubble;
    movingBubbleRef.current = null;
    remoteFlightRef.current = null;
    if (shotTimeoutRef.current !== null) clearTimeout(shotTimeoutRef.current);
    shotTimeoutRef.current = null;
    setScore(me.score);

    const drawOutcome = Boolean(
      s.finished && (s.result === 'draw' || s.winnerSeats.length === 0 || s.winnerSeats.length > 1),
    );
    if (spectatorMode) {
      setWin(false);
      setLose(false);
      setIsDraw(drawOutcome);
      setGameOver(Boolean(s.finished && !drawOutcome));
    } else {
      const won = !drawOutcome && (me.status === 'won' || (mySeat != null && s.winnerSeats.includes(mySeat)));
      setWin(won);
      setIsDraw(drawOutcome);
      setGameOver(!won && !drawOutcome && me.status === 'eliminated' && !s.finished);
      setLose(!won && !drawOutcome && s.finished);
      if (s.finished && !finishedSoundPlayedRef.current) {
        finishedSoundPlayedRef.current = true;
        if (won) bubbleAudio.play('win');
        else if (!drawOutcome) bubbleAudio.play('lose');
      }
    }
  }, [mySeat, spectatorMode, watchedSeat]);

  // A rematch/rejoin gets a fresh presentation, but reconnect snapshots keep the server board.
  useEffect(() => {
    multiplayerPresentationRef.current = new BubbleMultiplayerPresentation();
    remoteFlightRef.current = null;
    movingBubbleRef.current = null;
    presentedSequenceRef.current = 0;
    hasPresentedStateRef.current = false;
    finishedSoundPlayedRef.current = false;
    fallingBubblesRef.current = [];
    particlesRef.current = [];
    floatingTextsRef.current = [];
    setShotError(null);
    setPoppedCount(0);
    setBestCombo(0);
    setWin(false);
    setLose(false);
    setIsDraw(false);
    setGameOver(false);
    setScore(0);
    setShotsUntilDrop(2);
    return () => {
      multiplayerPresentationRef.current = new BubbleMultiplayerPresentation();
      if (shotTimeoutRef.current !== null) clearTimeout(shotTimeoutRef.current);
      shotTimeoutRef.current = null;
    };
  }, [matchId, mySeat, isMultiplayer]);

  useEffect(() => {
    if (!isMultiplayer || !gameState || watchedSeat == null) return;
    const snapshot = multiplayerPresentationRef.current.receive(gameState as RemoteState, watchedSeat);
    if (snapshot) applyMultiplayerSnapshot(snapshot);
  }, [gameState, watchedSeat, isMultiplayer, matchId, applyMultiplayerSnapshot]);

  // Live countdown ticker for multiplayer match timer (pauses cleanly when finished/paused/offline)
  const remoteStateForClock = isMultiplayer ? (gameState as RemoteState | null) : null;
  const clockActive = Boolean(
    isMultiplayer &&
    remoteStateForClock &&
    !remoteStateForClock.finished &&
    !remoteStateForClock.paused &&
    remoteStateForClock.matchTimerConfig &&
    remoteStateForClock.matchStartedAtMs != null,
  );
  useEffect(() => {
    if (!clockActive) return;
    setClockNow(Date.now());
    const id = setInterval(() => setClockNow(Date.now()), 250);
    return () => clearInterval(id);
  }, [clockActive]);

  // ─── 60 FPS Game Loop ───────────────────────────────────────────────────────
  useGameLoop((dt) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const spawnParticles = (x: number, y: number, color: string, count = 10) => {
      const theme = BUBBLE_SHOOTER_VISUAL_CONFIG.bubbleThemes[color];
      const pColors = theme ? theme.particles : [color, '#ffffff'];

      for (let i = 0; i < count; i++) {
        const pColor = pColors[Math.floor(Math.random() * pColors.length)]!;
        particlesRef.current.push({
          x,
          y,
          vx: (Math.random() - 0.5) * 550,
          vy: (Math.random() - 0.5) * 550 - 80,
          life: 0.6,
          maxLife: 0.6,
          color: pColor,
          size: Math.random() * 4 + 2,
        });
      }
    };

    const spawnFloatingText = (x: number, y: number, text: string, color: string) => {
      floatingTextsRef.current.push({
        x,
        y,
        text,
        life: 1.2,
        maxLife: 1.2,
        color,
        scale: 1.3,
      });
    };

    const triggerScreenShake = (intensity: number) => {
      if (!prefersReducedMotion()) {
        screenShakeRef.current = intensity;
      }
    };

    const getGridNeighbors = (row: number, col: number) => {
      const neighbors = [
        [0, -1], [0, 1], [-1, 0], [1, 0],
      ];
      if (row % 2 === 0) {
        neighbors.push([-1, -1], [1, -1]);
      } else {
        neighbors.push([-1, 1], [1, 1]);
      }
      return neighbors.map((n) => ({ r: row + n[0]!, c: col + n[1]! }));
    };

    const checkMatches = (startRow: number, startCol: number, color: string) => {
      const matched: GridBubble[] = [];
      const toCheck = [{ r: startRow, c: startCol }];
      const visited = new Set<string>();
      visited.add(`${startRow},${startCol}`);

      while (toCheck.length > 0) {
        const { r, c } = toCheck.pop()!;
        const bubble = gridRef.current.find((b) => b.row === r && b.col === c);
        if (bubble && (bubble.color === color || bubble.type === 'rainbow')) {
          matched.push(bubble);
          const neighbors = getGridNeighbors(r, c);
          for (const n of neighbors) {
            const key = `${n.r},${n.c}`;
            if (!visited.has(key)) {
              visited.add(key);
              toCheck.push(n);
            }
          }
        }
      }
      return matched;
    };

    const getBombRadius = (startRow: number, startCol: number) => {
      const matched: GridBubble[] = [];
      const n1 = getGridNeighbors(startRow, startCol);
      const allN = new Set([`${startRow},${startCol}`]);
      n1.forEach((n) => allN.add(`${n.r},${n.c}`));

      n1.forEach((n) => {
        const n2 = getGridNeighbors(n.r, n.c);
        n2.forEach((nn) => allN.add(`${nn.r},${nn.c}`));
      });

      gridRef.current.forEach((b) => {
        if (allN.has(`${b.row},${b.col}`)) matched.push(b);
      });
      return matched;
    };

    const dropFloatingBubbles = () => {
      const visited = new Set<string>();
      const toCheck = gridRef.current
        .filter((b) => b.row === -topOffsetRef.current)
        .map((b) => ({ r: b.row, c: b.col }));
      toCheck.forEach((b) => visited.add(`${b.r},${b.c}`));

      while (toCheck.length > 0) {
        const { r, c } = toCheck.pop()!;
        const neighbors = getGridNeighbors(r, c);
        for (const n of neighbors) {
          const key = `${n.r},${n.c}`;
          if (!visited.has(key) && gridRef.current.some((b) => b.row === n.r && b.col === n.c)) {
            visited.add(key);
            toCheck.push(n);
          }
        }
      }

      const floating = gridRef.current.filter((b) => !visited.has(`${b.row},${b.col}`));
      if (floating.length > 0) {
        // Convert to physical falling bubbles with rotation and gravity
        floating.forEach((b) => {
          spawnParticles(b.x, b.y, b.color, 5);
          fallingBubblesRef.current.push({
            x: b.x,
            y: b.y,
            vx: (Math.random() - 0.5) * 160,
            vy: -Math.random() * 120,
            rotation: 0,
            vRot: (Math.random() - 0.5) * 8,
            color: b.color,
            type: b.type,
          });
        });

        gridRef.current = gridRef.current.filter((b) => visited.has(`${b.row},${b.col}`));

        const pts = floating.length * 30;
        setScore((s) => s + pts);
        setPoppedCount((p) => p + floating.length);

        if (floating.length >= 2) {
          spawnFloatingText(CANVAS_WIDTH / 2, CANVAS_HEIGHT / 2 - 20, `+${pts} DROP!`, '#38bdf8');
          triggerScreenShake(7);
        }
      }
    };

    const addNewRow = () => {
      topOffsetRef.current += 1;
      const r = -topOffsetRef.current;
      const cols = Math.abs(r % 2) === 0 ? COLS : COLS - 1;
      for (let c = 0; c < cols; c++) {
        gridRef.current.push({
          row: r,
          col: c,
          x: getGridX(r, c),
          y: getGridY(r, topOffsetRef.current),
          color: COLORS[Math.floor(Math.random() * COLORS.length)]!,
          type: 'normal',
        });
      }

      gridRef.current.forEach((b) => {
        b.y = getGridY(b.row, topOffsetRef.current);
      });
      triggerScreenShake(4);
    };

    const checkGameOver = () => {
      const isOver = gridRef.current.some((b) => b.y + RADIUS >= SHOOTER_Y - 10);
      if (isOver) {
        setGameOver(true);
        bubbleAudio.play('lose');
      }
    };

    const snapBubble = (bubble: MovingBubble) => {
      let bestRow = 0;
      let bestCol = 0;
      let minDst = Infinity;

      const maxRowsToCheck = 25;
      for (let r = -topOffsetRef.current; r < -topOffsetRef.current + maxRowsToCheck; r++) {
        const cols = Math.abs(r % 2) === 0 ? COLS : COLS - 1;
        for (let c = 0; c < cols; c++) {
          const existing = gridRef.current.find((b) => b.row === r && b.col === c);
          if (!existing) {
            const gx = getGridX(r, c);
            const gy = getGridY(r, topOffsetRef.current);
            const dst = Math.hypot(gx - bubble.x, gy - bubble.y);
            if (dst < minDst) {
              minDst = dst;
              bestRow = r;
              bestCol = c;
            }
          }
        }
      }

      let matchColor = bubble.color;
      let matched: GridBubble[] = [];

      // Handle Rainbow Wildcard
      if (bubble.type === 'rainbow') {
        const neighbors = getGridNeighbors(bestRow, bestCol);
        let foundColor = false;
        for (const n of neighbors) {
          const neigh = gridRef.current.find((b) => b.row === n.r && b.col === n.c);
          if (neigh && neigh.type === 'normal') {
            matchColor = neigh.color;
            foundColor = true;
            break;
          }
        }
        if (!foundColor) matchColor = COLORS[Math.floor(Math.random() * COLORS.length)]!;
      }

      // Add to grid
      const newBubble: GridBubble = {
        row: bestRow,
        col: bestCol,
        x: getGridX(bestRow, bestCol),
        y: getGridY(bestRow, topOffsetRef.current),
        color: matchColor,
        type: bubble.type,
      };
      gridRef.current.push(newBubble);

      if (bubble.type === 'bomb') {
        matched = getBombRadius(bestRow, bestCol);
      } else {
        matched = checkMatches(bestRow, bestCol, matchColor);
      }

      if (matched.length >= 3 || bubble.type === 'bomb') {
        // Success match — matches server scoring spec
        comboStreakRef.current += 1;
        const nextCombo = comboStreakRef.current;
        setBestCombo((prev) => Math.max(prev, nextCombo));

        matched.forEach((b) => spawnParticles(b.x, b.y, b.color, bubble.type === 'bomb' ? 16 : 8));
        gridRef.current = gridRef.current.filter((b) => !matched.includes(b));

        const basePoints = 30 + (matched.length > 3 ? (matched.length - 3) * 10 : 0);
        const comboBonus = nextCombo > 1 ? nextCombo * 15 : 0;
        const pts = (basePoints + comboBonus) * (bubble.type === 'bomb' ? 2 : 1);
        setScore((s) => s + pts);
        setPoppedCount((p) => p + matched.length);

        if (bubble.type === 'bomb') bubbleAudio.play('bomb');
        else if (nextCombo > 1) bubbleAudio.play('combo');
        else bubbleAudio.play('pop');

        if (matched.length >= 4 || bubble.type === 'bomb' || nextCombo >= 2) {
          const label = bubble.type === 'bomb'
            ? '💣 BOOM!'
            : nextCombo >= 3
              ? `⚡ ${nextCombo}x COMBO!`
              : '✨ GREAT!';
          spawnFloatingText(newBubble.x, newBubble.y, label, bubble.type === 'bomb' ? '#f43f5e' : '#10b981');
          triggerScreenShake(bubble.type === 'bomb' ? 14 : 5);
        }

        const beforeDrop = gridRef.current.length;
        dropFloatingBubbles();
        if (gridRef.current.length < beforeDrop) bubbleAudio.play('drop');
      } else {
        comboStreakRef.current = 0;
        spawnFloatingText(newBubble.x, newBubble.y, 'MISS', '#94a3b8');
      }

      // Check board-clear victory BEFORE dropping a new row so clearing the final
      // bubble on an even-numbered shot still wins!
      if (gridRef.current.length === 0) {
        setWin(true);
        bubbleAudio.play('win');
        return;
      }

      // Increment shot counter & drop row every 2 shots
      shotsFiredRef.current += 1;
      const left = 2 - (shotsFiredRef.current % 2);
      setShotsUntilDrop(left === 0 ? 2 : left);

      if (shotsFiredRef.current >= 2) {
        shotsFiredRef.current = 0;
        addNewRow();
      }

      checkGameOver();
    };

    // ── Update Logic ──
    const update = () => {
      // Screen shake decay
      if (screenShakeRef.current > 0) {
        screenShakeRef.current -= dt * 25;
        if (screenShakeRef.current < 0) screenShakeRef.current = 0;
      }

      // Moving Bubble Physics
      if (isMultiplayer && remoteFlightRef.current) {
        if (advanceBubbleFlight(remoteFlightRef.current, dt)) {
          remoteFlightRef.current = null;
          movingBubbleRef.current = null;
          const snapshot = multiplayerPresentationRef.current.finishFlight();
          if (snapshot) applyMultiplayerSnapshot(snapshot);
        }
      }
      if (movingBubbleRef.current && !isMultiplayer) {
        const b = movingBubbleRef.current;
        // Sub-step solo flight at the canonical shotStep (1/240s) to prevent tunneling on lag spikes
        const subStep = BUBBLE_SHOOTER_GEOMETRY.shotStep;
        let remainingDt = Math.min(0.1, Math.max(0, dt));
        let landed = false;

        // Fading tail particles
        if (Math.random() < 0.4) {
          particlesRef.current.push({
            x: b.x + (Math.random() - 0.5) * 4,
            y: b.y + (Math.random() - 0.5) * 4,
            vx: -b.vx * 0.1,
            vy: -b.vy * 0.1,
            life: 0.25,
            maxLife: 0.25,
            color: b.color,
            size: 3,
          });
        }

        while (remainingDt > 0 && !landed) {
          const stepDt = Math.min(subStep, remainingDt);
          remainingDt -= stepDt;
          b.x += b.vx * stepDt;
          b.y += b.vy * stepDt;

          // Wall collisions
          if (b.x - RADIUS < 0) { b.x = RADIUS; b.vx *= -1; }
          if (b.x + RADIUS > CANVAS_WIDTH) { b.x = CANVAS_WIDTH - RADIUS; b.vx *= -1; }
          if (b.y - RADIUS < 0) {
            b.y = RADIUS;
            landed = true;
            break;
          }

          // Bubble collisions (matches traceBubbleShot threshold DIAMETER - 2)
          for (const gb of gridRef.current) {
            if (Math.hypot(b.x - gb.x, b.y - gb.y) < DIAMETER - 2) {
              landed = true;
              break;
            }
          }
        }

        if (landed) {
          snapBubble(b);
          movingBubbleRef.current = null;
        }
      }

      // Falling Detached Bubbles Physics
      fallingBubblesRef.current.forEach((fb) => {
        fb.x += fb.vx * dt;
        fb.y += fb.vy * dt;
        fb.vy += BUBBLE_SHOOTER_VISUAL_CONFIG.timing.dropGravity * dt;
        fb.rotation += fb.vRot * dt;
      });
      fallingBubblesRef.current = fallingBubblesRef.current.filter((fb) => fb.y < CANVAS_HEIGHT + 50);

      // Particle physics
      particlesRef.current.forEach((p) => {
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.vy += 1200 * dt;
        p.life -= dt;
      });
      particlesRef.current = particlesRef.current.filter((p) => p.life > 0);

      // Floating text popups
      floatingTextsRef.current.forEach((t) => {
        t.y -= 45 * dt;
        t.life -= dt;
      });
      floatingTextsRef.current = floatingTextsRef.current.filter((t) => t.life > 0);
    };

    // ── Raycast Trajectory Math (unified deterministic trace for both solo & multiplayer) ──
    const getTrajectoryPoints = () => {
      if (spectatorMode || movingBubbleRef.current || (isMultiplayer && multiplayerPresentationRef.current.busy)) {
        return { points: [], phantom: undefined };
      }

      const dx = mousePosRef.current.x - SHOOTER_X;
      const dy = mousePosRef.current.y - SHOOTER_Y;
      const angle = Math.atan2(dy, dx);

      let cached = trajectoryCacheRef.current;
      if (!cached || cached.grid !== gridRef.current || cached.topOffset !== topOffsetRef.current || cached.angle !== angle) {
        cached = {
          grid: gridRef.current,
          topOffset: topOffsetRef.current,
          angle,
          points: traceBubbleShot(gridRef.current, topOffsetRef.current, angle).points,
        };
        trajectoryCacheRef.current = cached;
      }
      const traced = cached.points;
      const hit = traced[traced.length - 1]!;
      return { points: traced, phantom: { ...hit, ...loadedBubbleRef.current } };
    };

    // ── Drawing Frame ──
    const draw = () => {
      ctx.clearRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);

      ctx.save();
      if (screenShakeRef.current > 0) {
        const sx = (Math.random() - 0.5) * screenShakeRef.current;
        const sy = (Math.random() - 0.5) * screenShakeRef.current;
        ctx.translate(sx, sy);
      }

      // 1. Dark Dojo / Arena Gradient Background
      const arenaGrad = ctx.createLinearGradient(0, 0, 0, CANVAS_HEIGHT);
      arenaGrad.addColorStop(0, '#090f1d');
      arenaGrad.addColorStop(0.5, '#070b14');
      arenaGrad.addColorStop(1, '#05070c');
      ctx.fillStyle = arenaGrad;
      ctx.fillRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);

      // Central ambient spotlight glow
      const spotGrad = ctx.createRadialGradient(CANVAS_WIDTH / 2, CANVAS_HEIGHT / 2, 20, CANVAS_WIDTH / 2, CANVAS_HEIGHT / 2, 240);
      spotGrad.addColorStop(0, 'rgba(56, 189, 248, 0.06)');
      spotGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = spotGrad;
      ctx.fillRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);

      // Subtle hexagonal grid guidelines
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.03)';
      ctx.lineWidth = 1;
      for (let y = getGridY(-topOffsetRef.current, topOffsetRef.current); y < CANVAS_HEIGHT - 60; y += ROW_HEIGHT) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(CANVAS_WIDTH, y);
        ctx.stroke();
      }

      // Danger Line (Shooter Threshold)
      ctx.strokeStyle = 'rgba(239, 68, 68, 0.25)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([6, 6]);
      ctx.beginPath();
      ctx.moveTo(0, SHOOTER_Y - 10);
      ctx.lineTo(CANVAS_WIDTH, SHOOTER_Y - 10);
      ctx.stroke();
      ctx.setLineDash([]);

      // 2. Bubble Grid
      gridRef.current.forEach((b) => {
        Bubble3DRenderer.drawBubble(ctx, b.x, b.y, b.color, b.type);
      });

      // 3. Falling Detached Bubbles
      fallingBubblesRef.current.forEach((fb) => {
        Bubble3DRenderer.drawBubble(ctx, fb.x, fb.y, fb.color, fb.type, RADIUS, 0.9, 1.0, fb.rotation);
      });

      // 4. Moving In-Flight Bubble
      if (movingBubbleRef.current) {
        const b = movingBubbleRef.current;
        Bubble3DRenderer.drawBubble(ctx, b.x, b.y, b.color, b.type, RADIUS * 1.08);
      }

      // 5. Particles
      particlesRef.current.forEach((p) => {
        ctx.save();
        ctx.globalAlpha = p.life / p.maxLife;
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      });

      // 6. Floating Text Popups
      floatingTextsRef.current.forEach((t) => {
        ctx.save();
        ctx.globalAlpha = t.life / t.maxLife;
        ctx.fillStyle = t.color;
        ctx.font = '900 16px Outfit, sans-serif';
        ctx.textAlign = 'center';
        ctx.shadowColor = '#000000';
        ctx.shadowBlur = 6;
        ctx.fillText(t.text, t.x, t.y);
        ctx.restore();
      });

      // 7. Aiming Trajectory Guide
      if (!spectatorMode && !movingBubbleRef.current && !gameOver && !win && !lose && !isDraw && !showRules) {
        const { points, phantom } = getTrajectoryPoints();
        Bubble3DRenderer.drawAimGuide(ctx, points, phantom);
      }

      // 8. 3D Shooter Cannon
      const dx = mousePosRef.current.x - SHOOTER_X;
      const dy = mousePosRef.current.y - SHOOTER_Y;
      const angle = Math.atan2(dy, dx);

      Bubble3DRenderer.drawShooter(
        ctx,
        SHOOTER_X,
        SHOOTER_Y,
        angle,
        loadedBubbleRef.current.color,
        loadedBubbleRef.current.type,
        nextBubbleRef.current.color,
        nextBubbleRef.current.type,
        !!movingBubbleRef.current
      );

      ctx.restore();
    };

    update();
    draw();
  }, !(gameOver || win || lose || isDraw || showRules));

  // ─── Input Handlers (Mouse & Touch) ─────────────────────────────────────────
  const updateAimCoords = (clientX: number, clientY: number) => {
    if (!canvasRef.current || spectatorMode || movingBubbleRef.current || gameOver || win || lose || isDraw) return;
    const canvas = canvasRef.current;
    const rect = canvas.getBoundingClientRect();

    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;

    const x = (clientX - rect.left) * scaleX;
    const y = (clientY - rect.top) * scaleY;

    let dx = x - SHOOTER_X;
    let dy = y - SHOOTER_Y;
    if (dy > -15) dy = -15; // Clamp so player cannot aim down

    mousePosRef.current = { x: SHOOTER_X + dx, y: SHOOTER_Y + dy };
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    updateAimCoords(e.clientX, e.clientY);
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLCanvasElement>) => {
    const touch = e.touches[0];
    if (touch) updateAimCoords(touch.clientX, touch.clientY);
  };

  const canShoot = useCallback(() => {
    if (mySeat == null || isSpectator) return false;
    const s = gameState as unknown as RemoteState | null;
    if (!s || s.finished || s.paused) return false;
    const me = (s.players ?? []).find((p) => p.seat === mySeat);
    return !!me && me.status === 'playing';
  }, [gameState, mySeat, isSpectator]);

  const handleShoot = (event?: React.MouseEvent<HTMLCanvasElement> | React.TouchEvent<HTMLCanvasElement>) => {
    if (event && 'changedTouches' in event) {
      lastTouchShotAtRef.current = Date.now();
      const touch = event.changedTouches[0];
      if (touch) updateAimCoords(touch.clientX, touch.clientY);
    } else if (event && 'clientX' in event) {
      // Some mobile browsers synthesize a click after touchend, even when a
      // very short flight/rejection has already released the input lock.
      if (Date.now() - lastTouchShotAtRef.current < 500) return;
      updateAimCoords(event.clientX, event.clientY);
    }
    if (movingBubbleRef.current || gameOver || win || lose || isDraw || showRules) return;

    const dx = mousePosRef.current.x - SHOOTER_X;
    const dy = mousePosRef.current.y - SHOOTER_Y;
    const angle = Math.atan2(dy, dx);

    if (isMultiplayer) {
      if (!canShoot()) return;
      const presentation = multiplayerPresentationRef.current;
      const shot = presentation.beginShot();
      const player = (gameState as RemoteState).players.find(p => p.seat === mySeat);
      if (!shot || !player) return;
      setShotError(null);
      bubbleAudio.play('shoot');
      const flight = createBubbleFlight(player, angle, shot.bubble);
      remoteFlightRef.current = flight;
      movingBubbleRef.current = flight;
      const failed = (message: string) => {
        const snapshot = presentation.cancel(shot.token);
        if (!snapshot || presentation !== multiplayerPresentationRef.current) return;
        setShotError(message);
        applyMultiplayerSnapshot(snapshot);
      };
      // Recover the controls if the connection/acknowledgement disappears.
      shotTimeoutRef.current = setTimeout(() => {
        if (!presentation.isPending(shot.token)) return;
        failed('Connection delayed. Refreshing your board; please try again.');
        void useMultiplayerStore.getState().syncGameState().catch(() => {});
      }, 8000);
      void useMultiplayerStore.getState().sendGameAction({ type: 'shoot', angle })
        .then(res => { if (!res.ok) failed(res.error ?? 'Shot rejected. Please try again.'); })
        .catch(() => failed('Could not send your shot. Please try again.'));
      return;
    }

    bubbleAudio.play('shoot');
    movingBubbleRef.current = {
      x: SHOOTER_X,
      y: SHOOTER_Y,
      vx: Math.cos(angle) * SPEED,
      vy: Math.sin(angle) * SPEED,
      color: loadedBubbleRef.current.color,
      type: loadedBubbleRef.current.type,
    };

    // Cycle Next Bubble into Loaded slot
    loadedBubbleRef.current = nextBubbleRef.current;
    nextBubbleRef.current = getNextBubble();
  };

  const handleToggleMute = () => {
    setIsMuted(bubbleAudio.toggleMute());
  };

  const myUserId = roomPlayers.find((p) => p.seat === mySeat)?.id;
  const isRematchRequestedByMe = Boolean(myUserId && rematchState?.requestedBy?.includes(myUserId));
  const isRematchRequestedByOpponent = Boolean(
    rematchState?.active && (rematchState.requestedBy?.length ?? 0) > 0 && !isRematchRequestedByMe,
  );

  const handleReplay = () => {
    if (isMultiplayer) {
      const store = useMultiplayerStore.getState();
      if (isRematchRequestedByOpponent) {
        void store.acceptRematch?.();
      } else if (!isRematchRequestedByMe) {
        void (store.requestRematch ? store.requestRematch() : store.rematch?.());
      }
      return;
    }
    setScore(0);
    setBestCombo(0);
    setPoppedCount(0);
    setGameOver(false);
    setWin(false);
    setLose(false);
    setIsDraw(false);
    movingBubbleRef.current = null;
    fallingBubblesRef.current = [];
    particlesRef.current = [];
    floatingTextsRef.current = [];
    initGrid();
  };

  const remoteState = gameState as unknown as RemoteState | null;
  const serverPlayers = isMultiplayer && remoteState ? remoteState.players ?? [] : [];
  const winnerSeats = isMultiplayer
    ? remoteState?.winnerSeats ?? winner?.winnerSeats ?? []
    : [];
  const namesBySeat: Record<number, string> = {};
  for (const p of roomPlayers) {
    if (p.seat != null) namesBySeat[p.seat] = p.displayName;
  }
  const winnerSeat = winnerSeats[0] != null ? winnerSeats[0] : null;
  const winnerName = winnerSeat != null ? (namesBySeat[winnerSeat] ?? `Player ${winnerSeat + 1}`) : null;

  const leftPlayer = serverPlayers.find((p) => p.seat === watchedSeat) ?? serverPlayers[0];
  const oppPlayer = serverPlayers.find((p) => p.seat !== (leftPlayer?.seat ?? watchedSeat));
  const leftName = spectatorMode
    ? (leftPlayer ? (namesBySeat[leftPlayer.seat] ?? leftPlayer.name) : 'Player 1')
    : 'You';
  const oppScore = oppPlayer?.score ?? 0;
  const oppName = oppPlayer ? (namesBySeat[oppPlayer.seat] ?? oppPlayer.name) : 'Opponent';

  // Compute live remaining match timer for multiplayer HUD
  let remainingMatchMs: number | null = null;
  if (isMultiplayer && remoteState?.matchTimerConfig) {
    if (remoteState.finished) {
      remainingMatchMs = 0;
    } else if (remoteState.paused && typeof remoteState.matchRemainingMs === 'number') {
      remainingMatchMs = remoteState.matchRemainingMs;
    } else if (remoteState.matchStartedAtMs != null) {
      const elapsed = Math.max(0, clockNow - remoteState.matchStartedAtMs);
      remainingMatchMs = Math.max(0, remoteState.matchTimerConfig.matchDurationMs - elapsed);
    } else if (typeof remoteState.matchRemainingMs === 'number') {
      remainingMatchMs = remoteState.matchRemainingMs;
    } else {
      remainingMatchMs = remoteState.matchTimerConfig.matchDurationMs;
    }
  }

  const effectiveGameOver = Boolean(
    gameOver || win || lose || isDraw || (isMultiplayer && (remoteState?.finished || winner)),
  );

  return (
    <GameWrapper
      title="Bubble Shooter 3D"
      gameId="bubble-shooter"
      mode={mode}
      stake={stake}
      onBack={onBack}
      isFullscreen
      isGameOver={effectiveGameOver}
      readyForMultiplayer={true}
    >
      <div className="flex flex-col lg:flex-row items-center justify-center gap-3 xl:gap-6 w-full h-full p-1 sm:p-2 lg:p-3 relative select-none overflow-hidden">
        
        {/* CENTER PLAYFIELD CONTAINER */}
        <div className="relative flex flex-col items-center justify-center w-full max-w-[min(92vw,calc((100dvh-5.5rem)*0.66),480px)] shrink-0">
          
          {/* ═══ LIVE MULTIPLAYER SCOREBOARD CARD ═══ */}
          {isMultiplayer ? (
            <div className="w-full mb-2 bg-[#0c101d]/95 backdrop-blur-xl border border-slate-800/90 rounded-2xl p-2 sm:p-2.5 shadow-xl select-none">
              <div className="flex items-center justify-between gap-1.5 sm:gap-2">
                {/* You / Player 1 (Spectator) */}
                <div className={`flex-1 flex items-center gap-2 p-1.5 sm:p-2 rounded-xl border transition-all ${
                  score >= oppScore && score > 0
                    ? 'bg-emerald-950/30 border-emerald-500/40 shadow-sm'
                    : 'bg-slate-900/80 border-slate-800'
                }`}>
                  <div className="w-7 h-7 sm:w-8 sm:h-8 rounded-lg bg-indigo-500/20 border border-indigo-500/40 flex items-center justify-center font-black text-[10px] text-indigo-300 shrink-0 uppercase">
                    {spectatorMode ? leftName.slice(0, 2) : 'YOU'}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-[9px] font-bold text-slate-400 uppercase tracking-wider flex items-center gap-1">
                      <span className="truncate">{leftName}</span>
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse shrink-0" />
                    </div>
                    <div className="text-base sm:text-lg font-black font-mono text-white leading-none mt-0.5">
                      {score.toLocaleString()} <span className="text-[9px] font-bold text-slate-500">pts</span>
                    </div>
                  </div>
                </div>

                {/* Center match info: Match Clock + Drop counter + Mobile Screen toggle */}
                <div className="flex flex-col items-center justify-center px-0.5 shrink-0 gap-1">
                  {remainingMatchMs !== null && (
                    <div className={`flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-black font-mono ${
                      remainingMatchMs <= 10_000
                        ? 'bg-rose-500/20 border-rose-500/40 text-rose-300'
                        : remainingMatchMs <= 30_000
                          ? 'bg-amber-500/20 border-amber-500/40 text-amber-300'
                          : 'bg-slate-800/90 border-slate-700 text-slate-200'
                    }`}>
                      <Clock className="w-2.5 h-2.5" />
                      <span>{formatMatchTimer(remainingMatchMs)}</span>
                    </div>
                  )}
                  <div className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-500/15 border border-rose-500/30 text-rose-400 text-[9px] font-black">
                    <Flame className="w-2.5 h-2.5" />
                    <span>Drop: {shotsUntilDrop}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowMobileMatchModal(true)}
                    className="lg:hidden text-[9px] font-bold text-indigo-400 hover:text-indigo-300 underline flex items-center gap-0.5 cursor-pointer"
                    title="View live opponent board"
                  >
                    <Users className="w-3 h-3" /> Screen
                  </button>
                </div>

                {/* Opponent */}
                <div className={`flex-1 flex items-center justify-end gap-2 p-1.5 sm:p-2 rounded-xl border transition-all ${
                  oppScore > score
                    ? 'bg-amber-950/30 border-amber-500/40 shadow-sm'
                    : 'bg-slate-900/80 border-slate-800'
                }`}>
                  <div className="min-w-0 flex-1 text-right">
                    <div className="text-[9px] font-bold text-slate-400 uppercase tracking-wider truncate">
                      {oppName}
                    </div>
                    <div className="text-base sm:text-lg font-black font-mono text-amber-400 leading-none mt-0.5">
                      {oppScore.toLocaleString()} <span className="text-[9px] font-bold text-slate-500">pts</span>
                    </div>
                  </div>
                  <div className="w-7 h-7 sm:w-8 sm:h-8 rounded-lg bg-slate-800 border border-slate-700 flex items-center justify-center font-black text-[10px] text-amber-400 shrink-0 uppercase">
                    {oppName.slice(0, 2)}
                  </div>
                </div>

                {/* Sound & Rules */}
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={handleToggleMute}
                    className="p-2 bg-slate-900/90 border border-slate-700 hover:border-slate-600 rounded-xl text-slate-400 hover:text-white transition-colors cursor-pointer"
                    aria-label={isMuted ? 'Unmute sound' : 'Mute sound'}
                    title={isMuted ? 'Unmute sound' : 'Mute sound'}
                  >
                    {isMuted ? <VolumeX className="w-3.5 h-3.5 text-rose-400" /> : <Volume2 className="w-3.5 h-3.5 text-amber-400" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowRules(true)}
                    className="p-2 bg-slate-900/90 border border-slate-700 hover:border-slate-600 rounded-xl text-slate-400 hover:text-white transition-colors cursor-pointer"
                    title="View Rules"
                  >
                    <HelpCircle className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>
          ) : (
            /* Single-player TOP MODERN HUD PILLS */
            <div className="w-full flex items-center justify-between gap-1.5 sm:gap-2 mb-2 px-1">
              <div className="flex-1 py-1.5 px-2.5 sm:px-3 bg-slate-900/90 border border-amber-500/40 rounded-2xl flex items-center justify-between shadow-lg">
                <div className="flex items-center gap-1.5">
                  <Trophy className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Score</span>
                </div>
                <span className="text-sm font-black font-mono text-white">{score.toLocaleString()}</span>
              </div>

              <div className="py-1.5 px-2.5 sm:px-3 bg-slate-900/90 border border-rose-500/40 rounded-2xl flex items-center gap-1.5 shadow-lg">
                <Flame className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                <div className="text-center">
                  <span className="text-[9px] font-bold text-slate-400 uppercase block leading-none">Drop in</span>
                  <span className="text-xs font-black text-rose-400 leading-none mt-0.5">{shotsUntilDrop} Shots</span>
                </div>
              </div>

              <button
                type="button"
                onClick={handleToggleMute}
                className="p-2 bg-slate-900/90 border border-slate-700 hover:border-slate-600 rounded-2xl text-slate-400 hover:text-white transition-colors shadow-lg shrink-0 cursor-pointer"
                aria-label={isMuted ? 'Unmute sound' : 'Mute sound'}
                title={isMuted ? 'Unmute sound' : 'Mute sound'}
              >
                {isMuted ? <VolumeX className="w-4 h-4 text-rose-400" /> : <Volume2 className="w-4 h-4 text-amber-400" />}
              </button>

              <button
                type="button"
                onClick={handleReplay}
                className="p-2 bg-slate-900/90 border border-slate-700 hover:border-rose-500/50 rounded-2xl text-slate-400 hover:text-rose-400 transition-colors shadow-lg shrink-0 cursor-pointer"
                title="Restart Match"
                aria-label="Restart Match"
              >
                <RefreshCcw className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={() => setShowRules(true)}
                className="p-2 bg-slate-900/90 border border-slate-700 hover:border-slate-600 rounded-2xl text-slate-400 hover:text-white transition-colors shadow-lg shrink-0 cursor-pointer"
                title="View Rules"
              >
                <HelpCircle className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* MAIN 3D CANVAS PLAYFIELD */}
          <div className="relative w-full aspect-[384/580] bg-[#070b14] rounded-3xl overflow-hidden border-2 border-indigo-500/30 shadow-[0_20px_50px_rgba(0,0,0,0.85)] flex justify-center items-center">
            {/* Ambient Background Glow Flares */}
            <div className="pointer-events-none absolute -top-24 -left-24 w-64 h-64 bg-indigo-500/10 rounded-full blur-3xl" />
            <div className="pointer-events-none absolute -bottom-24 -right-24 w-64 h-64 bg-purple-500/10 rounded-full blur-3xl" />

            <canvas
              ref={canvasRef}
              width={CANVAS_WIDTH}
              height={CANVAS_HEIGHT}
              onMouseMove={handleMouseMove}
              onClick={handleShoot}
              onTouchStart={handleTouchMove}
              onTouchMove={handleTouchMove}
              onTouchEnd={handleShoot}
              className="w-full h-full object-contain cursor-crosshair touch-none"
            />

            {shotError && <div role="status" className="absolute bottom-20 inset-x-3 rounded-xl bg-slate-900/95 p-2 text-center text-sm text-amber-300">{shotError}</div>}
            {/* Glassmorphic Overlays */}
            <BubbleShooterOverlays
              isWin={win}
              isGameOver={gameOver}
              isLose={lose}
              isDraw={isDraw}
              isSpectator={spectatorMode}
              endReason={isMultiplayer ? (remoteState?.endReason ?? null) : null}
              score={score}
              opponentScore={isMultiplayer ? oppScore : undefined}
              playerName={leftName}
              opponentName={oppName}
              bestCombo={bestCombo}
              poppedCount={poppedCount}
              isMultiplayer={isMultiplayer}
              winnerName={winnerName}
              isRematchRequestedByMe={isRematchRequestedByMe}
              isRematchRequestedByOpponent={isRematchRequestedByOpponent}
              showRules={showRules}
              onCloseRules={() => setShowRules(false)}
              onReplay={handleReplay}
              onExit={onBack}
            />
          </div>
        </div>

        {/* MULTIPLAYER / OPPONENT SIDE PANEL (DESKTOP >= lg) */}
        {isMultiplayer && (
          <div className="hidden lg:flex flex-col xl:flex-row items-center xl:items-start justify-center gap-3.5 xl:gap-5 flex-shrink-0 h-full max-h-[calc(100dvh-4.25rem)] py-1">
            {/* Live Opponent Board Preview */}
            <div className="flex flex-col items-center flex-shrink-0 w-full max-w-[240px] xl:w-[220px] max-h-full overflow-y-auto custom-scrollbar pr-1 gap-2">
              <span className="text-[10px] font-bold text-slate-400 uppercase tracking-widest block text-center">
                {spectatorMode ? 'Other Players' : 'Live Opponent'}
              </span>
              {serverPlayers
                .filter((p) => p.seat !== (leftPlayer?.seat ?? watchedSeat))
                .map((opp) => (
                  <OpponentMiniBoard key={opp.seat} player={opp} name={namesBySeat[opp.seat] ?? opp.name} />
                ))}
            </div>

            {/* Match Controls & Chat */}
            <div className="overflow-y-auto max-h-full pr-1.5 custom-scrollbar flex-shrink-0 w-full max-w-[320px] xl:max-w-[340px]">
              <MultiplayerMatchPanel compact />
            </div>
          </div>
        )}

        {/* ═══ MOBILE CENTERED MATCH DETAILS & LIVE OPPONENT MODAL ═══ */}
        {isMultiplayer && showMobileMatchModal && (
          <div className="lg:hidden fixed inset-0 z-[120] bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 animate-in fade-in">
            <div
              className="fixed inset-0"
              onClick={() => setShowMobileMatchModal(false)}
              aria-hidden="true"
            />
            <div className="relative z-10 bg-slate-900/98 border border-slate-700/80 rounded-3xl p-4 max-h-[88vh] w-full max-w-sm overflow-y-auto flex flex-col gap-3.5 shadow-[0_20px_50px_rgba(0,0,0,0.8)] animate-in zoom-in-95 duration-200 custom-scrollbar">
              <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                <h3 className="text-sm font-black text-white uppercase tracking-wider flex items-center gap-2">
                  <Users className="w-4 h-4 text-indigo-400" /> Match Scoreboard & Live Board
                </h3>
                <button
                  onClick={() => setShowMobileMatchModal(false)}
                  className="p-1.5 rounded-full text-slate-400 hover:text-white bg-slate-800 transition-colors cursor-pointer"
                  aria-label="Close modal"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Scoreboard List */}
              <div className="bg-slate-950/80 border border-slate-800 rounded-2xl p-3 space-y-2">
                <span className="text-[10px] font-bold text-slate-400 uppercase tracking-widest block mb-2">Live Scores</span>
                <div className="space-y-1.5">
                  {serverPlayers.map((p) => {
                    const isMe = p.seat === mySeat;
                    const statusColor =
                      p.status === 'won'
                        ? 'text-emerald-400 border-emerald-500/40 bg-emerald-950/40'
                        : p.status === 'eliminated'
                          ? 'text-rose-400 border-rose-500/40 bg-rose-950/40'
                          : 'text-slate-300 border-slate-700 bg-slate-800/60';
                    const statusLabel =
                      p.status === 'won' ? 'Won' : p.status === 'eliminated' ? 'Out' : 'Playing';
                    return (
                      <div
                        key={p.seat}
                        className={`flex items-center justify-between gap-2 px-3 py-2 rounded-xl border text-left ${
                          isMe ? 'border-indigo-500/50 bg-indigo-950/40' : 'border-slate-800 bg-slate-900/40'
                        }`}
                      >
                        <span className="text-xs font-bold text-slate-200 truncate">
                          {isMe ? 'You' : (namesBySeat[p.seat] ?? p.name)}
                          {isMe && <span className="ml-1 text-indigo-400">•</span>}
                        </span>
                        <span className="flex items-center gap-2 shrink-0">
                          <span className="text-xs font-black text-amber-400">{p.score}</span>
                          <span className={`text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-md border ${statusColor}`}>
                            {statusLabel}
                          </span>
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Live Opponent Preview */}
              <div className="space-y-2">
                <span className="text-[10px] font-bold text-slate-400 uppercase tracking-widest block">Opponent Screen</span>
                {serverPlayers
                  .filter((p) => p.seat !== mySeat)
                  .map((opp) => (
                    <OpponentMiniBoard key={opp.seat} player={opp} name={namesBySeat[opp.seat] ?? opp.name} />
                  ))}
              </div>

              {/* Match Controls & Chat */}
              <div className="w-full flex justify-center pt-1 border-t border-slate-800/80">
                <MultiplayerMatchPanel compact={false} showControls={true} showChat={true} className="w-full max-w-full" />
              </div>
            </div>
          </div>
        )}
      </div>
    </GameWrapper>
  );
};

export default BubbleShooterGame;
