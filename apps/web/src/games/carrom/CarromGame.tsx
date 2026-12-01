import React, { useRef, useEffect, useLayoutEffect, useState, useCallback } from 'react';
import { Trophy } from 'lucide-react';
import { GameWrapper } from '../../components/GameWrapper';
import confetti from 'canvas-confetti';
import toast from 'react-hot-toast';
import { useGameLoop } from '../shared/hooks/useGameLoop';
import { useMultiplayerStore } from '../../store/multiplayerStore';
import { POCKET_CAPTURE_RADIUS } from '@gaming-hub/game-engine';
import CarromMultiplayer from './CarromMultiplayer';
import { CarromBoardRenderer } from './rendering/CarromBoardRenderer';
import { CarromPieceRenderer } from './rendering/CarromPieceRenderer';
import {
  playCarromStrike,
  playCarromCoinHit,
  playCarromPocket,
  playCarromFoul,
  playCarromWin,
} from './carromSound';

interface CarromGameProps {
  mode: 'ai' | 'multiplayer';
  stake: number;
  onBack: () => void;
}

/**
 * Thin router: multiplayer → CarromMultiplayer (new, clean),
 * AI → CarromAI (original single-player implementation below).
 */
export const CarromGame: React.FC<CarromGameProps> = ({ mode, stake, onBack }) => {
  const mySeat = useMultiplayerStore((s) => s.mySeat);
  const room = useMultiplayerStore((s) => s.room);
  const isSpectator = useMultiplayerStore((s) => s.isSpectator);

  if (mode === 'multiplayer') {
    const names = (room?.players ?? [])
      .filter((p) => !p.isSpectator && p.seat != null)
      .sort((a, b) => (a.seat ?? 0) - (b.seat ?? 0))
      .map((p) => p.displayName || `Player ${(p.seat ?? 0) + 1}`);

    return (
      <CarromMultiplayer
        mySeat={isSpectator ? null : mySeat}
        playerNames={names}
        stake={stake}
        onBack={onBack}
      />
    );
  }

  return <CarromAI mode={mode} stake={stake} onBack={onBack} />;
};

type CoinType = 'striker' | 'queen' | 'white' | 'black';

interface LocalCoin {
  id: string;
  type: CoinType;
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  mass: number;
  color: string;
  active: boolean;
  angle?: number;      // visual spin angle (radians)
  trail?: Array<{ x: number; y: number }>; // motion trail positions
  pocketing?: {
    pocketX: number;
    pocketY: number;
    scale: number;
    opacity: number;
  };
}

const BOARD_WIDTH = 400;
const BOARD_HEIGHT = 400;
// Wall bounce boundary — slightly inside the visual frame so coins naturally settle
// and can reach the pocket holes at x/y ≈ 32
const BORDER_SIZE = 22;
const POCKET_RADIUS = 20;
const POCKETS = [
  { x: 30, y: 30 },
  { x: BOARD_WIDTH - 30, y: 30 },
  { x: 30, y: BOARD_HEIGHT - 30 },
  { x: BOARD_WIDTH - 30, y: BOARD_HEIGHT - 30 },
];
// Use the same capture area for slow and fast coins as the authoritative engine.
const POCKET_CAPTURE = POCKET_CAPTURE_RADIUS * (BOARD_WIDTH / 600);

const STRIKER_START_X = BOARD_WIDTH / 2;
const STRIKER_START_Y = BOARD_HEIGHT - 62;
const AI_STRIKER_Y = 62; // Matches top rendered baseline track (93 * 400 / 600)
// Realistic carrom speed: full-power shot at ~18 canvas-px/frame (≈1080 px/s at 60fps)
// This produces a satisfying 0.8-2 second shot duration with proper friction decay
const SHOT_MAX_SPEED = 18;
// Trail history: stores last N positions per coin for motion-blur effect
const TRAIL_LENGTH = 6;

// Striker placement range — allows full movement across the entire baseline track between the red end circles (86px to 314px, offset ±114px).
const STRIKER_POS_MIN = -114;
const STRIKER_POS_MAX = 114;
const PLACEMENT_CLEARANCE = 23.33;

/** Place a returned coin (Queen or due-owed) near board center without overlapping active pieces. */
function placeLocalCoinSafelyNearCenter(coin: LocalCoin, coins: LocalCoin[]): void {
  const cx = BOARD_WIDTH / 2;
  const cy = BOARD_HEIGHT / 2;
  const isClear = (x: number, y: number): boolean => {
    for (const other of coins) {
      if (other === coin || !other.active || other.type === 'striker') continue;
      if (Math.hypot(other.x - x, other.y - y) < coin.radius + other.radius + 1.5) {
        return false;
      }
    }
    return true;
  };

  if (isClear(cx, cy)) {
    coin.x = cx;
    coin.y = cy;
    return;
  }

  for (let r = 14; r <= 72; r += 10) {
    for (let i = 0; i < 12; i++) {
      const a = (i * Math.PI * 2) / 12;
      const x = cx + Math.cos(a) * r;
      const y = cy + Math.sin(a) * r;
      if (isClear(x, y)) {
        coin.x = x;
        coin.y = y;
        return;
      }
    }
  }
  coin.x = cx;
  coin.y = cy;
}

function createInitialCoins(): LocalCoin[] {
  const coins: LocalCoin[] = [];
  const cx = BOARD_WIDTH / 2;
  const cy = BOARD_HEIGHT / 2;
  const coinR = 10;
  const d = coinR * 2; // 20 (center-to-center distance for touching coins)

  coins.push({
    id: 'striker',
    type: 'striker',
    x: STRIKER_START_X,
    y: STRIKER_START_Y,
    vx: 0,
    vy: 0,
    radius: 12,
    mass: 2.5,
    color: '#0284c7',
    active: true,
    angle: 0,
    trail: []
  });

  const positions: { x: number; y: number }[] = [
    { x: cx, y: cy } // Queen
  ];

  // Ring 1: 6 coins around Queen
  for (let i = 0; i < 6; i++) {
    const angle = (i * Math.PI * 2) / 6;
    positions.push({
      x: cx + Math.cos(angle) * d,
      y: cy + Math.sin(angle) * d,
    });
  }

  // Ring 2: 12 coins in authentic hexagonal close packing (6 corner coins at 2*d and 6 edge coins at d*sqrt(3))
  const cornerDist = d * 2; // 40
  const edgeDist = d * Math.sqrt(3); // ~34.64
  for (let i = 0; i < 6; i++) {
    const cornerAngle = (i * Math.PI * 2) / 6;
    const edgeAngle = cornerAngle + Math.PI / 6;

    // Corner coin
    positions.push({
      x: cx + Math.cos(cornerAngle) * cornerDist,
      y: cy + Math.sin(cornerAngle) * cornerDist,
    });

    // Edge coin
    positions.push({
      x: cx + Math.cos(edgeAngle) * edgeDist,
      y: cy + Math.sin(edgeAngle) * edgeDist,
    });
  }

  const types: CoinType[] = [
    "queen",
    // Ring 1 (6 coins alternating)
    "white", "black", "white", "black", "white", "black",
    // Ring 2 (12 coins alternating)
    "black", "white", "black", "white", "black", "white", "black", "white", "black", "white", "black", "white",
  ];

  for (let i = 0; i < positions.length && i < types.length; i++) {
    const type = types[i];
    coins.push({
      id: `coin-${i}`,
      type: type ?? 'white',
      x: positions[i].x,
      y: positions[i].y,
      vx: 0,
      vy: 0,
      radius: type === 'queen' ? 10 : 9.5,
      mass: 1,
      color: type === 'queen' ? '#dc2626' : type === 'white' ? '#ffffff' : '#09090b',
      active: true
    });
  }

  return coins;
}

const CarromAI: React.FC<CarromGameProps> = ({ stake, onBack }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [, setScore] = useState({ white: 0, black: 0 });
  
  const [dragState, setDragState] = useState<'idle' | 'dragging_striker' | 'dragging'>('idle');
  const [dragStart, setDragStart] = useState({ x: 0, y: 0 });
  const [currentAim, setCurrentAim] = useState({ x: 0, y: 0 });
  const [strikerPos, setStrikerPos] = useState(0);
  const [strikerPhase, setStrikerPhase] = useState<'positioning' | 'aiming'>('positioning');
  const [timeLeft, setTimeLeft] = useState(20);
  
  const [gameOver, setGameOver] = useState(false);
  const [showRules, setShowRules] = useState(true);
  const [isTurnActive, setIsTurnActive] = useState(false);
  const [currentPlayer, setCurrentPlayer] = useState<'player' | 'ai'>('player');
  const [, setAiThinking] = useState(false);
  const [, setUiTrigger] = useState(0);
  const [aiWinner, setAiWinner] = useState<'player' | 'ai' | 'draw' | null>(null);
  const canvasSizeRef = useRef({ w: BOARD_WIDTH, h: BOARD_HEIGHT, dpr: 1 });
  
  const coinsRef = useRef<LocalCoin[]>(createInitialCoins());
  const rulesRef = useRef({
    queenStatus: 'unpocketed' as 'unpocketed' | 'pocketed_needs_cover' | 'covered',
    queenPocketedBy: null as 'player' | 'ai' | null,
    dueOwed: { white: 0, black: 0 }
  });
  const turnScoreRef = useRef({ white: 0, black: 0, queen: false, foul: false });
  const floatingPopsRef = useRef<Array<{ id: number; text: string; color: string; x: number; y: number; opacity: number; scale: number }>>([]);
  const pocketRipplesRef = useRef<Array<{ id: number; x: number; y: number; radius: number; maxRadius: number; opacity: number; color: string }>>([]);

  const isMyTurn = currentPlayer === 'player';

  // True when the striker (at its current slider position) overlaps an active coin.
  const strikerOverlapsCoin = (): boolean => {
    const striker = coinsRef.current.find(c => c.type === 'striker');
    if (!striker) return false;
    for (const c of coinsRef.current) {
      if (c.type === 'striker' || !c.active) continue;
      if (Math.hypot(c.x - striker.x, c.y - striker.y) < PLACEMENT_CLEARANCE) return true;
    }
    return false;
  };
  const placementOverlapping = isMyTurn && !isTurnActive && strikerOverlapsCoin();

  useEffect(() => {
    if (gameOver || isTurnActive || showRules || currentPlayer !== 'ai') return;
    
    setAiThinking(true);
    let shotTimer: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(() => {
      const coins = coinsRef.current;
      const blackCoins = coins.filter(c => c.type === 'black' && c.active);
      const queen = coins.find(c => c.type === 'queen' && c.active);
      const needsQueenFirst = rulesRef.current.queenStatus === 'unpocketed' && blackCoins.length <= 1 && queen;
      const targets = needsQueenFirst ? [queen] : (queen && blackCoins.length <= 3 ? [...blackCoins, queen] : blackCoins);
      const striker = coins.find(c => c.type === 'striker');
      
      if (!striker || targets.length === 0) {
        setAiThinking(false);
        setCurrentPlayer('player');
        setTimeLeft(20);
        return;
      }

      // Evaluate each (target, pocket) pair with line-of-sight obstruction & cut-angle penalties
      const countPathBlockers = (x1: number, y1: number, x2: number, y2: number, ignoreId: string): number => {
        const segDx = x2 - x1;
        const segDy = y2 - y1;
        const segLenSq = segDx * segDx + segDy * segDy;
        if (segLenSq < 1) return 0;
        let blockers = 0;
        for (const c of coins) {
          if (!c.active || c.type === 'striker' || c.id === ignoreId) continue;
          const t = Math.max(0, Math.min(1, ((c.x - x1) * segDx + (c.y - y1) * segDy) / segLenSq));
          const px = x1 + t * segDx;
          const py = y1 + t * segDy;
          if (Math.hypot(c.x - px, c.y - py) < c.radius + 11) blockers++;
        }
        return blockers;
      };

      let bestShot: { target: LocalCoin; pocket: { x: number; y: number }; aiX: number; impactX: number; impactY: number; dist: number } | null = null;
      let minPenalty = Infinity;
      
      for (const b of targets) {
        for (const p of POCKETS) {
          const toPocketDist = Math.hypot(p.x - b.x, p.y - b.y);
          const aimAngle = Math.atan2(p.y - b.y, p.x - b.x);
          const impactX = b.x - Math.cos(aimAngle) * (striker.radius + b.radius);
          const impactY = b.y - Math.sin(aimAngle) * (striker.radius + b.radius);
          let candidateX = Math.max(86, Math.min(314, impactX));

          let valid = false;
          for (let offset = 0; offset <= 114; offset += 6) {
            for (const sign of [1, -1]) {
              const testX = candidateX + offset * sign;
              if (testX < 86 || testX > 314) continue;
              let overlap = false;
              for (const c of coins) {
                if (c.type === 'striker' || !c.active) continue;
                if (Math.hypot(testX - c.x, AI_STRIKER_Y - c.y) < PLACEMENT_CLEARANCE) {
                  overlap = true;
                  break;
                }
              }
              if (!overlap) {
                candidateX = testX;
                valid = true;
                break;
              }
            }
            if (valid) break;
          }
          if (!valid) continue;

          const strikerToImpact = Math.hypot(impactX - candidateX, impactY - AI_STRIKER_Y);
          const shootAngle = Math.atan2(impactY - AI_STRIKER_Y, impactX - candidateX);
          const cutCos = Math.cos(shootAngle - aimAngle);
          const cutPenalty = cutCos < 0.25 ? 400 : (1 - cutCos) * 140;
          const blockers =
            countPathBlockers(candidateX, AI_STRIKER_Y, impactX, impactY, b.id) * 160 +
            countPathBlockers(b.x, b.y, p.x, p.y, b.id) * 180;
          const totalPenalty = toPocketDist + strikerToImpact * 0.45 + cutPenalty + blockers;

          if (totalPenalty < minPenalty) {
            minPenalty = totalPenalty;
            bestShot = { target: b, pocket: p, aiX: candidateX, impactX, impactY, dist: toPocketDist + strikerToImpact };
          }
        }
      }

      if (bestShot) {
        const chosen = bestShot;
        striker.x = chosen.aiX;
        striker.y = AI_STRIKER_Y;

        shotTimer = setTimeout(() => {
          const shootAngle = Math.atan2(chosen.impactY - striker.y, chosen.impactX - striker.x);
          const powerRatio = Math.max(0.55, Math.min(0.95, 0.48 + chosen.dist / 520));
          const speed = SHOT_MAX_SPEED * powerRatio;
          striker.vx = Math.cos(shootAngle) * speed;
          striker.vy = Math.sin(shootAngle) * speed;
          playCarromStrike(powerRatio);
          setIsTurnActive(true);
          setTimeLeft(20);
          setAiThinking(false);
        }, 1100);
      } else {
        setAiThinking(false);
        setCurrentPlayer('player');
        setTimeLeft(20);
      }
    }, 1100);
    return () => {
      clearTimeout(timer);
      clearTimeout(shotTimer);
    };
  }, [currentPlayer, isTurnActive, gameOver, showRules]);

  useEffect(() => {
    if (gameOver || isTurnActive || showRules) return;
    if (currentPlayer === 'ai') return;

    const timer = setInterval(() => {
      setTimeLeft((prev) => {
        if (prev <= 1) {
          clearInterval(timer);
          if (currentPlayer === 'player') {
            // Return uncovered Queen if player timed out during a cover attempt
            const rules = rulesRef.current;
            if (rules.queenStatus === 'pocketed_needs_cover' && rules.queenPocketedBy === 'player') {
              rules.queenStatus = 'unpocketed';
              rules.queenPocketedBy = null;
              const q = coinsRef.current.find(c => c.type === 'queen');
              if (q) {
                q.active = true;
                q.pocketing = undefined;
                q.vx = 0;
                q.vy = 0;
                placeLocalCoinSafelyNearCenter(q, coinsRef.current);
              }
              toast.error('Time is up! Uncovered Queen returned to center.', { id: 'timeout-toast' });
            } else {
              toast.error("Time is up! Opponent's turn.", { id: 'timeout-toast' });
            }
            setCurrentPlayer('ai');
            setDragState('idle');
            
            const striker = coinsRef.current.find(c => c.type === 'striker');
            if (striker) {
              striker.x = BOARD_WIDTH / 2;
              striker.y = AI_STRIKER_Y;
              striker.vx = 0;
              striker.vy = 0;
            }
          }
          return 20;
        }
        return prev - 1;
      });
    }, 1000);

    return () => clearInterval(timer);
  }, [gameOver, isTurnActive, showRules, currentPlayer]);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const syncSize = () => {
      const rect = canvas.getBoundingClientRect();
      const cssWidth = Math.round(rect.width) || BOARD_WIDTH;
      const cssHeight = Math.round(rect.height) || BOARD_HEIGHT;
      const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 3) : 1;
      canvasSizeRef.current = { w: cssWidth, h: cssHeight, dpr };
      const targetW = Math.round(cssWidth * dpr);
      const targetH = Math.round(cssHeight * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      const ctx = canvas.getContext('2d');
      if (ctx) {
        const scaleX = canvas.width / BOARD_WIDTH;
        const scaleY = canvas.height / BOARD_HEIGHT;
        ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
        ctx.imageSmoothingEnabled = true;
        if ('imageSmoothingQuality' in ctx) {
          ctx.imageSmoothingQuality = 'high';
        }
      }
    };
    syncSize();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(syncSize);
    ro.observe(canvas);
    return () => ro.disconnect();
  }, []);

  useGameLoop((dt) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    
    let anyMoving = false;
    const coins = coinsRef.current;

    let scoredWhite = 0;
    let scoredBlack = 0;

    const capturePocketCoins = () => {
      for (const c of coins) {
        if (!c.active || c.pocketing) continue;

        for (const p of POCKETS) {
          if (Math.hypot(p.x - c.x, p.y - c.y) > POCKET_CAPTURE) continue;
          c.pocketing = {
            pocketX: p.x,
            pocketY: p.y,
            scale: 1,
            opacity: 1,
          };
          c.vx = 0;
          c.vy = 0;

          const popText = c.type === 'queen' ? '👑 QUEEN!' : c.type === 'white' ? '⚪ +1 WHITE' : c.type === 'black' ? '⚫ +1 BLACK' : '❌ FOUL!';
          const popColor = c.type === 'queen' ? '#f43f5e' : c.type === 'white' ? '#fbbf24' : c.type === 'black' ? '#38bdf8' : '#ef4444';
          floatingPopsRef.current.push({
            id: Math.random(), text: popText, color: popColor,
            x: p.x, y: p.y - 12, opacity: 1, scale: 1.2,
          });
          pocketRipplesRef.current.push({
            id: Math.random(), x: p.x, y: p.y,
            radius: 12, maxRadius: 38, opacity: 0.95,
            color: c.type === 'queen' ? '#f43f5e' : c.type === 'white' ? '#fbbf24' : '#38bdf8',
          });

          if (c.type === 'white') {
            scoredWhite++;
            turnScoreRef.current.white++;
            playCarromPocket(false);
          } else if (c.type === 'black') {
            scoredBlack++;
            turnScoreRef.current.black++;
            playCarromPocket(false);
          } else if (c.type === 'queen') {
            turnScoreRef.current.queen = true;
            playCarromPocket(true);
          } else if (c.type === 'striker') {
            turnScoreRef.current.foul = true;
            playCarromFoul();
          }
          break;
        }
      }
    };

    // Drop resting coins before cushions or other pieces can push them out.
    capturePocketCoins();

    // Fixed 12 sub-steps per frame step (1/12 step size) matching server physics
    {
      const maxSubSteps = 12;
      const stepFactor = 1 / maxSubSteps; // 1/12

      const innerMin = BORDER_SIZE;
      const innerMax = BOARD_WIDTH - BORDER_SIZE;

      for (let step = 0; step < maxSubSteps; step++) {
        // 1. Integrate positions using fixed stepFactor
        for (let i = 0; i < coins.length; i++) {
          const c = coins[i];
          if (!c.active || c.pocketing) continue;

          c.x += c.vx * stepFactor;
          c.y += c.vy * stepFactor;

          // Visual spin: angle proportional to tangential speed
          const speed = Math.hypot(c.vx, c.vy);
          if (c.angle !== undefined) {
            c.angle += speed * stepFactor * 0.05;
          }

          // Motion trail: record position at each sub-step for blur effect
          if (speed > 1.5 && c.trail !== undefined) {
            c.trail.push({ x: c.x, y: c.y });
            if (c.trail.length > TRAIL_LENGTH) c.trail.shift();
          } else if (c.trail !== undefined) {
            // Fade out trail when slow
            if (c.trail.length > 0) c.trail.shift();
          }

          const r = c.radius;
          const wallRestitution = c.type === 'striker' ? 0.75 : 0.70;
          
          const resolveLocalWall = (coin: LocalCoin) => {
            if (!coin.active || coin.pocketing) return;
            const r = coin.radius;
            const wallR = coin.type === 'striker' ? 0.75 : 0.70;

            // 1. Corner cushion rim bounce behind pockets (scaled: 28 * 400 / 600 ≈ 18.67)
            const cornerLimit = 18.67;
            for (const p of POCKETS) {
              const dx = coin.x - p.x;
              const dy = coin.y - p.y;
              const dist = Math.hypot(dx, dy);
              const isCornerDir = (p.x < BOARD_WIDTH / 2 ? dx < 0 : dx > 0) &&
                                  (p.y < BOARD_HEIGHT / 2 ? dy < 0 : dy > 0);
              if (isCornerDir && dist > cornerLimit) {
                const nx = dx / dist;
                const ny = dy / dist;
                coin.x = p.x + nx * cornerLimit;
                coin.y = p.y + ny * cornerLimit;
                const vn = coin.vx * nx + coin.vy * ny;
                if (vn > 0) {
                  coin.vx -= (1 + wallR) * vn * nx;
                  coin.vy -= (1 + wallR) * vn * ny;
                }
              }
            }

            // 2. Straight perimeter walls (only allow crossing if in capture zone)
            let inCaptureZone = false;
            for (const p of POCKETS) {
              if (Math.hypot(coin.x - p.x, coin.y - p.y) <= POCKET_CAPTURE) {
                inCaptureZone = true;
                break;
              }
            }

            if (!inCaptureZone) {
              if (coin.x - r < innerMin) {
                coin.x = innerMin + r;
                coin.vx = Math.abs(coin.vx) * wallR;
              } else if (coin.x + r > innerMax) {
                coin.x = innerMax - r;
                coin.vx = -Math.abs(coin.vx) * wallR;
              }

              if (coin.y - r < innerMin) {
                coin.y = innerMin + r;
                coin.vy = Math.abs(coin.vy) * wallR;
              } else if (coin.y + r > innerMax) {
                coin.y = innerMax - r;
                coin.vy = -Math.abs(coin.vy) * wallR;
              }
            }
          };

          resolveLocalWall(c);

          // Friction: 0.985 per 60fps frame (1/12 power per substep)
          const friction = Math.pow(0.985, stepFactor);
          c.vx *= friction;
          c.vy *= friction;

          if (Math.abs(c.vx) < 0.04) c.vx = 0;
          if (Math.abs(c.vy) < 0.04) c.vy = 0;

          if (c.vx !== 0 || c.vy !== 0) anyMoving = true;
        }


        // Capture within each substep, so a fast coin cannot skip the hole.
        capturePocketCoins();

        // 2. Circle-circle collisions with realistic momentum transfer and restitution
        for (let i = 0; i < coins.length; i++) {
          for (let j = i + 1; j < coins.length; j++) {
            const c1 = coins[i];
            const c2 = coins[j];
            if (!c1.active || !c2.active || c1.pocketing || c2.pocketing) continue;
            if (!isTurnActive && (c1.type === 'striker' || c2.type === 'striker')) continue;

            const dx = c2.x - c1.x;
            const dy = c2.y - c1.y;
            const dist = Math.sqrt(dx * dx + dy * dy);
            const minDist = c1.radius + c2.radius;

            if (dist < minDist && dist > 0) {
              const nx = dx / dist;
              const ny = dy / dist;

              const dvx = c1.vx - c2.vx;
              const dvy = c1.vy - c2.vy;
              const dvn = dvx * nx + dvy * ny;

              // Collision condition: dvn > 0 means objects are approaching each other.
              // (n points from c1→c2; relative velocity (v1-v2)·n > 0 ⇒ c1 moves toward c2)
              if (dvn > 0) {
                const restitution = (c1.type === 'striker' || c2.type === 'striker') ? 0.90 : 0.82;
                // Impulse magnitude matching authoritative engine (1 + restitution)
                const jImpulse = -((1 + restitution) * c1.mass * c2.mass * dvn) / (c1.mass + c2.mass);

                c1.vx += (jImpulse * nx) / c1.mass;
                c1.vy += (jImpulse * ny) / c1.mass;
                c2.vx -= (jImpulse * nx) / c2.mass;
                c2.vy -= (jImpulse * ny) / c2.mass;
                if (dvn > 1.0) {
                  playCarromCoinHit(Math.min(1, dvn / 12));
                }
              }

              // Overlap resolution proportional to inverse mass
              const overlap = minDist - dist;
              const totalMass = c1.mass + c2.mass;
              c1.x -= nx * overlap * (c2.mass / totalMass);
              c1.y -= ny * overlap * (c2.mass / totalMass);
              c2.x += nx * overlap * (c1.mass / totalMass);
              c2.y += ny * overlap * (c1.mass / totalMass);

              // CRITICAL: Re-apply wall collision so overlap push cannot force pieces into or through cushions
              const resolvePieceWall = (coin: LocalCoin) => {
                if (!coin.active || coin.pocketing) return;
                const r = coin.radius;
                const wallR = coin.type === 'striker' ? 0.75 : 0.70;
                let inCaptureZone = false;
                for (const p of POCKETS) {
                  if (Math.hypot(coin.x - p.x, coin.y - p.y) <= POCKET_CAPTURE) {
                    inCaptureZone = true;
                    break;
                  }
                }
                if (!inCaptureZone) {
                  if (coin.x - r < innerMin) { coin.x = innerMin + r; coin.vx = Math.abs(coin.vx) * wallR; }
                  else if (coin.x + r > innerMax) { coin.x = innerMax - r; coin.vx = -Math.abs(coin.vx) * wallR; }
                  if (coin.y - r < innerMin) { coin.y = innerMin + r; coin.vy = Math.abs(coin.vy) * wallR; }
                  else if (coin.y + r > innerMax) { coin.y = innerMax - r; coin.vy = -Math.abs(coin.vy) * wallR; }
                }
              };
              resolvePieceWall(c1);
              resolvePieceWall(c2);
            }
          }
        }
      }
    }

    capturePocketCoins();

    // Step coin pocketing animations (pull-in, shrink, fade down)
    for (const c of coins) {
      if (c.pocketing) {
        c.pocketing.scale = Math.max(0.02, c.pocketing.scale - 0.07);
        c.pocketing.opacity = Math.max(0, c.pocketing.opacity - 0.07);
        c.x += (c.pocketing.pocketX - c.x) * 0.35;
        c.y += (c.pocketing.pocketY - c.y) * 0.35;

        if (c.pocketing.scale <= 0.05 || c.pocketing.opacity <= 0.05) {
          c.active = false;
          c.pocketing = undefined;
          setUiTrigger(t => t + 1);
        } else {
          // Finish the drop before turn/queen-cover rules inspect inactive coins.
          anyMoving = true;
        }
      }
    }

    if (scoredWhite > 0 || scoredBlack > 0) {
      setScore(prev => ({ white: prev.white + scoredWhite, black: prev.black + scoredBlack }));
    }

    if (isTurnActive && !anyMoving) {
      setIsTurnActive(false);

      const rules = rulesRef.current;
      const turnStats = turnScoreRef.current;
      let nextPlayer = currentPlayer;

      if (rules.queenStatus === 'pocketed_needs_cover' && rules.queenPocketedBy === currentPlayer) {
        const scoredOwn = (currentPlayer === 'player' && turnStats.white > 0) || (currentPlayer === 'ai' && turnStats.black > 0);
        if (scoredOwn && !turnStats.foul) {
          rules.queenStatus = 'covered';
          toast.success('Queen Covered!', { id: 'q-cover' });
        } else {
          rules.queenStatus = 'unpocketed';
          rules.queenPocketedBy = null;
          toast.error('Failed to cover Queen!', { id: 'q-fail' });
          const q = coins.find(c => c.type === 'queen');
          if (q) {
            q.active = true;
            q.pocketing = undefined;
            q.vx = 0;
            q.vy = 0;
            placeLocalCoinSafelyNearCenter(q, coins);
          }
        }
      }

      if (turnStats.queen) {
        const scoredOwn = currentPlayer === 'player' ? turnStats.white > 0 : turnStats.black > 0;
        if (turnStats.foul) {
          rules.queenStatus = 'unpocketed';
          rules.queenPocketedBy = null;
          const queen = coins.find(c => c.type === 'queen');
          if (queen) {
            queen.active = true;
            queen.pocketing = undefined;
            queen.vx = 0;
            queen.vy = 0;
            placeLocalCoinSafelyNearCenter(queen, coins);
          }
        } else {
          rules.queenStatus = scoredOwn ? 'covered' : 'pocketed_needs_cover';
          rules.queenPocketedBy = currentPlayer;
          toast(scoredOwn ? 'Queen Covered!' : 'Queen pocketed! Must cover on next shot.', { id: 'q-pocket' });
        }
      }

      if (turnStats.foul) {
        if (currentPlayer === 'player') rules.dueOwed.white++;
        else rules.dueOwed.black++;
        toast.error('Striker Foul! Due owed.', { id: 'foul' });
        nextPlayer = currentPlayer === 'player' ? 'ai' : 'player';
      } else {
        const scoredOwn = (currentPlayer === 'player' && turnStats.white > 0) || (currentPlayer === 'ai' && turnStats.black > 0);
        if (!scoredOwn && !turnStats.queen) {
          nextPlayer = currentPlayer === 'player' ? 'ai' : 'player';
        }
      }

      // Apply physical due-owed refunds with safe non-overlapping placement
      for (const color of ['white', 'black'] as const) {
        for (const coin of coins) {
          if (rules.dueOwed[color] <= 0) break;
          if (coin.type !== color || coin.active) continue;
          coin.active = true;
          coin.pocketing = undefined;
          coin.vx = 0;
          coin.vy = 0;
          placeLocalCoinSafelyNearCenter(coin, coins);
          rules.dueOwed[color]--;
        }
      }

      // Prevent clearing the final own coin while Queen is still uncovered on the board
      if (rules.queenStatus === 'unpocketed') {
        for (const color of ['white', 'black'] as const) {
          const remaining = coins.filter(c => c.type === color && c.active).length;
          if (remaining === 0) {
            const toReturn = coins.find(c => c.type === color && !c.active);
            if (toReturn) {
              toReturn.active = true;
              toReturn.pocketing = undefined;
              toReturn.vx = 0;
              toReturn.vy = 0;
              placeLocalCoinSafelyNearCenter(toReturn, coins);
              toast('Queen must be covered before clearing your last coin!', { id: 'queen-before-last' });
              if ((color === 'white' && currentPlayer === 'player') || (color === 'black' && currentPlayer === 'ai')) {
                nextPlayer = currentPlayer === 'player' ? 'ai' : 'player';
              }
            }
          }
        }
      }

      const pocketedW = coins.filter(c => c.type === 'white' && !c.active).length;
      const pocketedB = coins.filter(c => c.type === 'black' && !c.active).length;
      setScore({ white: pocketedW, black: pocketedB });

      // Win condition (no deadlocks: clearing all 9 coins once Queen is covered wins)
      if (rules.queenStatus === 'covered' && pocketedW >= 9) {
        setAiWinner('player');
        setGameOver(true);
        playCarromWin();
        if (typeof document !== 'undefined') confetti({ particleCount: 100, spread: 75 });
      } else if (rules.queenStatus === 'covered' && pocketedB >= 9) {
        setAiWinner('ai');
        setGameOver(true);
      } else if (pocketedW >= 9 && pocketedB >= 9) {
        setAiWinner('draw');
        setGameOver(true);
      }

      setCurrentPlayer(nextPlayer);
      turnScoreRef.current = { white: 0, black: 0, queen: false, foul: false };
      setUiTrigger(t => t + 1);

      const striker = coins.find(c => c.type === 'striker');
      if (striker) {
        striker.active = true;
        striker.pocketing = undefined;
        striker.trail = [];
        striker.x = BOARD_WIDTH / 2 + (nextPlayer === 'player' ? strikerPos : 0);
        striker.y = nextPlayer === 'player' ? STRIKER_START_Y : AI_STRIKER_Y;
        striker.vx = 0;
        striker.vy = 0;
      }
      setStrikerPhase('positioning');
      setTimeLeft(20);
    }

    // Ensure active coins strictly stay on the playing surface and never on the border
    for (const c of coins) {
      if (c.active && !c.pocketing) {
        const r = c.radius;
        c.x = Math.max(BORDER_SIZE + r, Math.min(BOARD_WIDTH - BORDER_SIZE - r, c.x));
        c.y = Math.max(BORDER_SIZE + r, Math.min(BOARD_HEIGHT - BORDER_SIZE - r, c.y));
      }
    }

    // Use cached High-DPI canvas dimensions from ResizeObserver (no per-frame layout reflow)
    const { w: cssWidth, h: cssHeight, dpr } = canvasSizeRef.current;
    const targetW = Math.round(cssWidth * dpr);
    const targetH = Math.round(cssHeight * dpr);

    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const scaleX = canvas.width / BOARD_WIDTH;
    const scaleY = canvas.height / BOARD_HEIGHT;
    ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
    ctx.imageSmoothingEnabled = true;
    if ('imageSmoothingQuality' in ctx) {
      ctx.imageSmoothingQuality = 'high';
    }

    renderBoard(ctx, coins, dragState, dragStart, currentAim, strikerPhase, currentPlayer, isTurnActive, gameOver, strikerPos);

  }, !gameOver);

  const renderBoard = useCallback((
    ctx: CanvasRenderingContext2D,
    coins: LocalCoin[],
    dragState: string,
    dragStart: { x: number; y: number },
    currentAim: { x: number; y: number },
    strikerPhase: string,
    currentPlayer: string,
    isTurnActive: boolean,
    gameOver: boolean,
    strikerPos: number
  ) => {
    ctx.clearRect(0, 0, BOARD_WIDTH, BOARD_HEIGHT);
    CarromBoardRenderer.drawBoard(ctx, BOARD_WIDTH, BOARD_HEIGHT);

    // --- Render Expanding Pocket Energy Ripples ---
    for (let i = pocketRipplesRef.current.length - 1; i >= 0; i--) {
      const rip = pocketRipplesRef.current[i];
      rip.radius += 1.3;
      rip.opacity -= 0.038;
      if (rip.opacity <= 0 || rip.radius >= rip.maxRadius) {
        pocketRipplesRef.current.splice(i, 1);
        continue;
      }
      ctx.save();
      ctx.strokeStyle = rip.color;
      ctx.lineWidth = 3;
      ctx.globalAlpha = Math.max(0, rip.opacity);
      ctx.beginPath();
      ctx.arc(rip.x, rip.y, rip.radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // --- Motion trail pass (drawn before coins so trails are behind) ---
    for (const c of coins) {
      if (!c.active || !c.trail || c.trail.length < 2) continue;
      const trailColor = c.type === 'striker' ? '56,189,248' : c.type === 'queen' ? '244,63,94' : c.type === 'white' ? '250,204,21' : '148,163,184';
      for (let ti = 0; ti < c.trail.length; ti++) {
        const tp = c.trail[ti];
        const alpha = ((ti + 1) / c.trail.length) * 0.25;
        const trailRadius = c.radius * (0.45 + 0.35 * (ti / c.trail.length));
        ctx.beginPath();
        ctx.arc(tp.x, tp.y, trailRadius, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${trailColor},${alpha.toFixed(2)})`;
        ctx.fill();
      }
    }

    const shooterIsWhite = currentPlayer === 'player';

    for (const c of coins) {
      if (!c.active && !c.pocketing) continue;

      if (c.type === 'striker' && !isTurnActive && !gameOver) {
        if (currentPlayer === 'player') {
          if (strikerPhase === 'positioning') {
            c.x = BOARD_WIDTH / 2 + strikerPos;
          }
          c.y = STRIKER_START_Y;
        } else {
          c.y = AI_STRIKER_Y;
        }
      }

      CarromPieceRenderer.drawCoin(
        ctx,
        {
          id: c.id,
          type: c.type,
          x: c.x,
          y: c.y,
          radius: c.radius,
          active: c.active,
          spin: c.angle,
          pocketing: c.pocketing ? {
            scale: c.pocketing.scale,
            alpha: c.pocketing.opacity,
            px: c.pocketing.pocketX,
            py: c.pocketing.pocketY,
          } : undefined,
        },
        shooterIsWhite,
        isMyTurn,
        isTurnActive
      );
    }

    // --- Render Animated Floating Score Text Pops ---
    for (let i = floatingPopsRef.current.length - 1; i >= 0; i--) {
      const pop = floatingPopsRef.current[i];
      pop.y -= 0.9;
      pop.opacity -= 0.022;
      if (pop.opacity <= 0) {
        floatingPopsRef.current.splice(i, 1);
        continue;
      }
      ctx.save();
      ctx.globalAlpha = Math.max(0, pop.opacity);
      ctx.font = '900 16px system-ui, sans-serif';
      ctx.fillStyle = pop.color;
      ctx.textAlign = 'center';
      ctx.shadowColor = 'rgba(0,0,0,0.9)';
      ctx.shadowBlur = 6;
      ctx.fillText(pop.text, pop.x, pop.y);
      ctx.restore();
    }

    if (!isTurnActive && !gameOver && dragState === 'dragging') {
      const striker = coins.find(c => c.type === 'striker');
      if (striker && striker.active) {
        const dx = dragStart.x - currentAim.x;
        const dy = dragStart.y - currentAim.y;
        const pullDist = Math.hypot(dx, dy);

        if (pullDist > 5) {
          const maxPull = 150;
          const powerRatio = Math.min(pullDist / maxPull, 1);
          const angle = Math.atan2(dy, dx);
          const dirX = Math.cos(angle);
          const dirY = Math.sin(angle);

          // 1. Raycast against active coins to find first impact
          let closestHit: { coin: LocalCoin; dist: number; ghostX: number; ghostY: number } | null = null;
          const strikerR = striker.radius;

          for (const c of coins) {
            if (c.type === 'striker' || !c.active) continue;
            const combinedR = strikerR + c.radius;
            const vx = c.x - striker.x;
            const vy = c.y - striker.y;

            // Project coin position onto ray
            const t = vx * dirX + vy * dirY;
            if (t <= 0) continue; // Behind striker

            // Perpendicular distance to ray
            const perpDistSq = (vx * vx + vy * vy) - (t * t);
            if (perpDistSq >= combinedR * combinedR) continue; // No collision

            // Exact collision distance along ray
            const d = t - Math.sqrt(combinedR * combinedR - perpDistSq);
            if (d > 0 && (!closestHit || d < closestHit.dist)) {
              const ghostX = striker.x + dirX * d;
              const ghostY = striker.y + dirY * d;
              closestHit = { coin: c, dist: d, ghostX, ghostY };
            }
          }

          // 2. Determine aim line end point
          let lineEndX = striker.x + dirX * 300;
          let lineEndY = striker.y + dirY * 300;

          if (closestHit) {
            lineEndX = closestHit.ghostX;
            lineEndY = closestHit.ghostY;
          } else {
            // Raycast to board cushions
            const minX = BORDER_SIZE + strikerR;
            const maxX = BOARD_WIDTH - BORDER_SIZE - strikerR;
            const minY = BORDER_SIZE + strikerR;
            const maxY = BOARD_HEIGHT - BORDER_SIZE - strikerR;

            let tMin = 300;
            if (dirX > 0) tMin = Math.min(tMin, (maxX - striker.x) / dirX);
            else if (dirX < 0) tMin = Math.min(tMin, (minX - striker.x) / dirX);
            if (dirY > 0) tMin = Math.min(tMin, (maxY - striker.y) / dirY);
            else if (dirY < 0) tMin = Math.min(tMin, (minY - striker.y) / dirY);

            lineEndX = striker.x + dirX * tMin;
            lineEndY = striker.y + dirY * tMin;
          }

          // Draw main laser aim line (dotted gradient)
          ctx.save();
          ctx.strokeStyle = `rgba(${Math.round(255 * powerRatio)}, ${Math.round(255 * (1 - powerRatio))}, 50, 0.9)`;
          ctx.lineWidth = 2.5;
          ctx.setLineDash([6, 4]);
          ctx.beginPath();
          ctx.moveTo(striker.x, striker.y);
          ctx.lineTo(lineEndX, lineEndY);
          ctx.stroke();

          if (closestHit) {
            // Draw Ghost Striker Circle at impact
            const { coin: targetCoin, ghostX, ghostY } = closestHit;
            ctx.setLineDash([]);
            ctx.strokeStyle = 'rgba(255, 255, 255, 0.75)';
            ctx.lineWidth = 1.5;
            ctx.fillStyle = 'rgba(255, 255, 255, 0.15)';
            ctx.beginPath();
            ctx.arc(ghostX, ghostY, strikerR, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();

            // Target Coin Impact Vector
            const cVecX = targetCoin.x - ghostX;
            const cVecY = targetCoin.y - ghostY;
            const cLen = Math.hypot(cVecX, cVecY) || 1;
            const targetDirX = cVecX / cLen;
            const targetDirY = cVecY / cLen;

            // Draw Target Coin Trajectory Line
            ctx.strokeStyle = '#38bdf8';
            ctx.lineWidth = 2;
            ctx.setLineDash([4, 3]);
            ctx.beginPath();
            ctx.moveTo(targetCoin.x, targetCoin.y);
            ctx.lineTo(targetCoin.x + targetDirX * 60, targetCoin.y + targetDirY * 60);
            ctx.stroke();

            // Striker Deflection Line
            const dot = dirX * targetDirX + dirY * targetDirY;
            const defDirX = dirX - dot * targetDirX;
            const defDirY = dirY - dot * targetDirY;
            const defLen = Math.hypot(defDirX, defDirY) || 1;

            ctx.strokeStyle = 'rgba(251, 191, 36, 0.7)';
            ctx.lineWidth = 1.5;
            ctx.setLineDash([3, 3]);
            ctx.beginPath();
            ctx.moveTo(ghostX, ghostY);
            ctx.lineTo(ghostX + (defDirX / defLen) * 45, ghostY + (defDirY / defLen) * 45);
            ctx.stroke();
          }

          // Draw Glowing Power Ring around Striker
          ctx.setLineDash([]);
          ctx.strokeStyle = `rgba(${Math.round(255 * powerRatio)}, ${Math.round(255 * (1 - powerRatio))}, 50, 0.9)`;
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.arc(striker.x, striker.y, striker.radius + 3 + powerRatio * 6, 0, Math.PI * 2);
          ctx.stroke();

          ctx.restore();
        }
      }
    }
  }, []);

  const getCanvasCoords = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * BOARD_WIDTH,
      y: ((e.clientY - rect.top) / rect.height) * BOARD_HEIGHT,
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (gameOver || isTurnActive || showRules) return;
    if (currentPlayer === 'ai') return;

    const { x, y } = getCanvasCoords(e);

    // Interactive board baseline touch-positioning
    if (strikerPhase === 'positioning' && y > 240) {
      const newPos = Math.max(STRIKER_POS_MIN, Math.min(STRIKER_POS_MAX, x - BOARD_WIDTH / 2));
      handleStrikerPosChange(newPos);

      const striker = coinsRef.current.find(c => c.type === 'striker');
      if (striker) {
        const distToStriker = Math.hypot(x - striker.x, y - striker.y);
        if (distToStriker <= striker.radius + 18) {
          if (strikerOverlapsCoin()) {
            setStrikerPhase('positioning');
            setDragState('idle');
            toast.error('Striker overlaps a coin — move it before aiming.', { id: 'overlap-error' });
            return;
          }
          setStrikerPhase('aiming');
        }
      }
    }
    
    if (strikerOverlapsCoin()) {
      setStrikerPhase('positioning');
      setDragState('idle');
      toast.error('Cannot shoot! Reposition striker off overlapping coins first using the slider.', { id: 'overlap-error' });
      return;
    }

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* ignore pointer capture errors */
    }

    setDragState('dragging');
    setDragStart({ x, y });
    setCurrentAim({ x, y });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (dragState !== 'dragging') return;
    const { x, y } = getCanvasCoords(e);
    setCurrentAim({ x, y });
  };

  const handlePointerUp = () => {
    if (dragState === 'dragging') {
      if (strikerOverlapsCoin()) {
        setStrikerPhase('positioning');
        setDragState('idle');
        toast.error('Striker overlaps a coin — move it before shooting.', { id: 'overlap-error' });
        return;
      }
      const striker = coinsRef.current.find(c => c.type === 'striker');
      if (striker) {
        const dx = dragStart.x - currentAim.x;
        const dy = dragStart.y - currentAim.y;
        const pullDist = Math.hypot(dx, dy);
        
        if (pullDist > 10) {
          const maxPull = 150;
          const power = Math.min(pullDist / maxPull, 1);
          const forceMagnitude = power * SHOT_MAX_SPEED;
          const angle = Math.atan2(dy, dx);

          striker.vx = Math.cos(angle) * forceMagnitude;
          striker.vy = Math.sin(angle) * forceMagnitude;
          playCarromStrike(power);
          setIsTurnActive(true);
          setStrikerPhase('positioning');
          setStrikerPos(0);
          setTimeLeft(20);
        }
      }
    }
    setDragState('idle');
  };

  const handleStrikerPosChange = (val: number) => {
    if (gameOver || isTurnActive || !isMyTurn) return;
    // Repositioning cancels the old aim without firing it.
    setStrikerPhase('positioning');
    setDragState('idle');
    setStrikerPos(val);
    const striker = coinsRef.current.find(c => c.type === 'striker');
    if (!striker) return;
    striker.x = BOARD_WIDTH / 2 + val;
    striker.y = STRIKER_START_Y;
  };

  const handleReplay = () => {
    setScore({ white: 0, black: 0 });
    setGameOver(false);
    setAiWinner(null);
    setStrikerPos(0);
    setStrikerPhase('positioning');
    setDragState('idle');
    setDragStart({ x: 0, y: 0 });
    setCurrentAim({ x: 0, y: 0 });
    setAiThinking(false);
    floatingPopsRef.current = [];
    pocketRipplesRef.current = [];
    setTimeLeft(20);
    setCurrentPlayer('player');
    rulesRef.current = { queenStatus: 'unpocketed', queenPocketedBy: null, dueOwed: { white: 0, black: 0 } };
    turnScoreRef.current = { white: 0, black: 0, queen: false, foul: false };
    coinsRef.current = createInitialCoins();
    setIsTurnActive(false);
  };

  const pocketedWhiteCount = coinsRef.current.filter(c => c.type === 'white' && !c.active).length;
  const pocketedBlackCount = coinsRef.current.filter(c => c.type === 'black' && !c.active).length;
  const isPlayerWinner = aiWinner === 'player' || (aiWinner === null && pocketedWhiteCount >= 9 && rulesRef.current.queenStatus === 'covered');
  const isDrawGame = aiWinner === 'draw';

  return (
    <GameWrapper title="Real Carrom 3D" gameId="carrom" mode="ai" stake={stake} onBack={onBack} isFullscreen isGameOver={gameOver}>
      <div className="flex flex-col lg:flex-row items-center justify-center gap-6 lg:gap-8 w-full max-w-6xl relative h-full my-auto overflow-y-auto lg:overflow-y-visible py-4 px-2 custom-scrollbar">
        
        {gameOver && (
          <div className="absolute inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-md animate-in fade-in rounded-3xl">
            <div className="bg-[#0f172a] border border-amber-500/30 p-8 rounded-3xl shadow-2xl flex flex-col items-center max-w-sm w-full mx-4">
              <div className="text-6xl mb-4">{isDrawGame ? '🤝' : isPlayerWinner ? '🏆' : '❌'}</div>
              <h2 className={`text-3xl font-black uppercase tracking-widest text-center mb-2 ${isDrawGame ? 'text-amber-400' : isPlayerWinner ? 'text-emerald-400' : 'text-rose-500'}`}>
                {isDrawGame ? 'DRAW!' : isPlayerWinner ? 'YOU WIN!' : 'GAME OVER'}
              </h2>
              <p className="text-slate-300 text-sm text-center mb-4 font-bold">
                White: {pocketedWhiteCount} / 9 | Black: {pocketedBlackCount} / 9
              </p>
              
              <div className="bg-slate-800/80 border border-slate-700 text-slate-300 px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-2 mb-6">
                <Trophy className="w-4 h-4 text-amber-400 shrink-0" /> Practice Match — Play Multiplayer to Win Coins
              </div>

              <div className="flex gap-3 w-full">
                <button
                  onClick={handleReplay}
                  className="flex-1 py-3 bg-amber-600 hover:bg-amber-500 text-white font-bold rounded-xl flex items-center justify-center gap-2 transition-all shadow-lg"
                >
                  Replay
                </button>
                <button
                  onClick={onBack}
                  className="flex-1 py-3 bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold rounded-xl transition-all border border-slate-700"
                >
                  Exit
                </button>
              </div>
            </div>
          </div>
        )}

        {showRules && (
          <div className="absolute inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm animate-in fade-in rounded-3xl">
            <div className="bg-slate-900 border border-indigo-500/30 p-8 rounded-3xl shadow-2xl flex flex-col max-w-md w-full mx-4">
              <h2 className="text-2xl font-black uppercase tracking-wider text-center text-white mb-6">
                🎯 How to Play
              </h2>
              
              <ul className="space-y-4 mb-8">
                <li className="flex items-start gap-3">
                  <span className="text-amber-500 font-bold">1.</span>
                  <p className="text-slate-300 text-sm">
                    You play as <strong className="text-white">White</strong>. The AI plays as <strong className="text-slate-500">Black</strong>.
                  </p>
                </li>
                <li className="flex items-start gap-3">
                  <span className="text-amber-500 font-bold">2.</span>
                  <p className="text-slate-300 text-sm">Drag anywhere on the board or slider to <strong>position your striker</strong> along the baseline.</p>
                </li>
                <li className="flex items-start gap-3">
                  <span className="text-amber-500 font-bold">3.</span>
                  <p className="text-slate-300 text-sm">Drag backwards from the striker to <strong>aim and shoot</strong> using the laser trajectory line.</p>
                </li>
                <li className="flex items-start gap-3">
                  <span className="text-amber-500 font-bold">4.</span>
                  <p className="text-slate-300 text-sm"><strong>The Queen:</strong> If you pocket the red Queen, you must pocket another piece on your next shot to "cover" it, else it respawns!</p>
                </li>
                <li className="flex items-start gap-3">
                  <span className="text-amber-500 font-bold">5.</span>
                  <p className="text-slate-300 text-sm"><strong>Fouls:</strong> Pocketing the striker costs you a turn AND returns one of your scored pieces to the board!</p>
                </li>
              </ul>

              <button
                onClick={() => setShowRules(false)}
                className="w-full py-4 bg-gradient-to-r from-indigo-500 to-purple-600 hover:from-indigo-400 hover:to-purple-500 text-white font-black text-sm uppercase rounded-xl transition-all shadow-lg shadow-indigo-500/25"
              >
                Let's Play!
              </button>
            </div>
          </div>
        )}

        {/* ── MOBILE TOP HUD: Compact Scoreboard & Turn Status (< lg) ── */}
        <div className="flex lg:hidden flex-col gap-1.5 w-full max-w-[min(94vw,440px)] select-none">
          {/* Score Bar */}
          <div className="flex items-center justify-between gap-2 p-2 bg-[#0b0f1a]/95 backdrop-blur-xl border border-slate-800/80 rounded-2xl shadow-lg">
            {/* White (You) */}
            <div className="flex items-center gap-2 bg-slate-900/90 px-2.5 py-1.5 rounded-xl border border-emerald-500/30">
              <div className="w-4 h-4 rounded-full bg-white border border-slate-300 shadow-sm" />
              <div>
                <div className="text-[9px] font-black text-emerald-400 uppercase leading-none">White (You)</div>
                <div className="text-sm font-black text-amber-400 leading-none mt-0.5">{pocketedWhiteCount} / 9</div>
              </div>
            </div>

            {/* Queen Status Pill */}
            <div className="flex flex-col items-center">
              <span className="text-[9px] font-bold text-slate-400 uppercase tracking-widest leading-none mb-0.5">Queen</span>
              <span className={`text-[9px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full border transition-all ${
                rulesRef.current.queenStatus === 'covered'
                  ? "bg-emerald-500/20 text-emerald-400 border-emerald-500/40"
                  : rulesRef.current.queenStatus === 'pocketed_needs_cover'
                  ? "bg-amber-500/20 text-amber-300 border-amber-500/50 animate-pulse"
                  : "bg-slate-800 text-slate-400 border-slate-700"
              }`}>
                👑 {rulesRef.current.queenStatus === 'covered' ? 'Covered' : rulesRef.current.queenStatus === 'pocketed_needs_cover' ? 'Needs Cover' : 'Unpocketed'}
              </span>
            </div>

            {/* Black (AI / Opponent) */}
            <div className="flex items-center gap-2 bg-slate-900/90 px-2.5 py-1.5 rounded-xl border border-slate-800">
              <div className="text-right">
                <div className="text-[9px] font-black text-slate-400 uppercase leading-none">Black (AI)</div>
                <div className="text-sm font-black text-slate-200 leading-none mt-0.5">{pocketedBlackCount} / 9</div>
              </div>
              <div className="w-4 h-4 rounded-full bg-slate-950 border border-slate-700 shadow-sm" />
            </div>
          </div>

          {/* Turn & Timer Sub-bar */}
          <div className="flex items-center justify-between px-2.5 py-1 bg-slate-900/80 border border-slate-800/80 rounded-xl">
            <div className={`px-2.5 py-0.5 rounded-lg text-[10px] font-black uppercase tracking-wider flex items-center gap-1.5 ${
              isMyTurn
                ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 animate-pulse'
                : 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
            }`}>
              <span className={`w-1.5 h-1.5 rounded-full ${isMyTurn ? 'bg-emerald-400 animate-ping' : 'bg-rose-400'}`} />
              <span>{isMyTurn ? 'YOUR TURN' : 'AI THINKING…'}</span>
            </div>

            <div className="flex items-center gap-2">
              <span className={`font-mono text-xs font-black tracking-widest ${timeLeft <= 10 ? 'text-rose-400 animate-pulse' : 'text-slate-300'}`}>
                00:{timeLeft < 10 ? `0${timeLeft}` : timeLeft}
              </span>
              <button
                onClick={() => setShowRules(true)}
                className="text-[10px] text-slate-400 hover:text-white font-bold underline cursor-pointer"
              >
                Rules
              </button>
            </div>
          </div>
        </div>

        <div className="flex flex-col items-center gap-2 w-full max-w-[min(94vw,calc(100dvh-10rem),760px)]">
          <div className="relative w-full aspect-square">
            <canvas
              ref={canvasRef}
              width={400}
              height={400}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={() => setDragState('idle')}
              className={`w-full h-full object-contain touch-none shadow-[0_20px_60px_rgba(0,0,0,0.7)] rounded-[28px] ${dragState === 'idle' && isMyTurn ? 'cursor-grab' : !isMyTurn ? 'cursor-not-allowed' : 'cursor-grabbing'}`}
            />
          </div>

          {!isTurnActive && !gameOver && isMyTurn && (
            <div className="w-full flex flex-col items-center gap-1.5">
              <div
                className="relative w-full flex items-center px-4"
                style={{ height: '44px' }}
              >
                <div
                  className="absolute inset-x-4 rounded-full"
                  style={{
                    height: '32px',
                    background: 'linear-gradient(180deg, #c48a3c 0%, #e8a84a 40%, #9a6120 100%)',
                    border: '2px solid #6b3d0f',
                    boxShadow: '0 4px 14px rgba(0,0,0,0.45), inset 0 2px 4px rgba(255,255,255,0.15)',
                  }}
                >
                  <div className="absolute inset-x-4 top-1/2 -translate-y-1/2 rounded-full" style={{ height: '8px', background: 'rgba(0,0,0,0.2)' }} />
                </div>

                <input
                  type="range"
                  min={STRIKER_POS_MIN}
                  max={STRIKER_POS_MAX}
                  value={strikerPos}
                  onChange={(e) => handleStrikerPosChange(Number(e.target.value))}
                  className="relative w-full h-full opacity-0 cursor-grab z-10"
                  style={{ WebkitAppearance: 'none' }}
                />

                <div
                  className="absolute top-1/2 -translate-y-1/2 pointer-events-none z-20 flex items-center justify-center rounded-full shadow-lg"
                  style={{
                    width: '34px',
                    height: '34px',
                    left: `calc(${((strikerPos - STRIKER_POS_MIN) / (STRIKER_POS_MAX - STRIKER_POS_MIN)) * 100}% - ${((strikerPos - STRIKER_POS_MIN) / (STRIKER_POS_MAX - STRIKER_POS_MIN)) * 34}px + 0px)`,
                    background: 'radial-gradient(circle at 35% 35%, #ffffff, #f1f5f9 50%, #cbd5e1 100%)',
                    border: '2.5px solid rgba(255,255,255,0.95)',
                    boxShadow: '0 2px 8px rgba(0,0,0,0.45)',
                  }}
                />
              </div>
              
              <p className="text-[11px] text-slate-400 font-semibold tracking-wider uppercase text-center">Slide mover or tap baseline to position striker</p>
              {placementOverlapping && (
                <p className="text-[11px] text-rose-400 font-bold uppercase tracking-widest animate-pulse">
                  Striker overlaps a coin - move it
                </p>
              )}
            </div>
          )}

          {/* Aim / Wait Instructions on mobile */}
          <div className="lg:hidden w-full text-center min-h-[20px]">
            {!isMyTurn ? (
              <p className="text-[11px] text-slate-400 italic">Wait for opponent to shoot…</p>
            ) : strikerPhase !== 'positioning' ? (
              <p className="text-[11px] text-emerald-400 font-bold tracking-wide">🎯 Drag backwards from striker to aim &amp; shoot!</p>
            ) : null}
          </div>
        </div>

        {/* ── DESKTOP SIDEBAR PANEL (>= lg) ── */}
        <div className="hidden lg:flex flex-col items-center gap-3 lg:gap-4 glass-panel p-4 lg:p-6 rounded-3xl border border-slate-800 w-full max-w-[270px] h-auto max-h-[80vh] overflow-y-auto custom-scrollbar">
          <div className="w-full flex flex-col items-center gap-2 mb-1">
            <div className={`px-4 py-2 rounded-full font-black text-sm uppercase shadow-lg transition-colors ${isMyTurn ? 'bg-emerald-500 text-white animate-pulse' : 'bg-rose-500 text-white'}`}>
              {currentPlayer === 'player' ? 'Your Turn' : 'AI Turn'}
            </div>

            <div className="px-3 py-1.5 rounded-full font-extrabold text-xs flex items-center gap-2 shadow border bg-slate-100 text-slate-900 border-slate-300">
              <div className="w-3 h-3 rounded-full bg-white border border-slate-400" />
              <span>YOUR COINS: <strong className="uppercase">WHITE</strong></span>
            </div>
          </div>

          <h3 className="text-xs font-bold text-slate-300 uppercase tracking-wider mb-1">SCORE BOARD</h3>

          <div className="w-full min-w-0 grid grid-cols-2 gap-2 text-center bg-slate-900/80 p-3 rounded-xl border border-slate-800">
            <div className="min-w-0 flex flex-col items-center p-2 rounded-lg transition-all bg-emerald-500/15 border border-emerald-500/40 ring-1 ring-emerald-500/30">
              <div className="w-4 h-4 rounded-full bg-white mb-1 shadow-sm border border-slate-300"></div>
              <p className="text-slate-400 text-[10px] uppercase font-bold tracking-wide flex flex-wrap items-center justify-center gap-x-1 leading-tight">
                White <span className="text-[9px] text-emerald-400 font-black">(YOU)</span>
              </p>
              <p className="text-base font-black text-amber-400 mt-1">
                {coinsRef.current.filter(c => c.type === 'white' && (!c.active || c.pocketing !== undefined)).length} / 9
              </p>
            </div>
            
            <div className="min-w-0 flex flex-col items-center p-2 rounded-lg transition-all">
              <div className="w-4 h-4 rounded-full bg-slate-950 mb-1 shadow-sm border border-slate-800"></div>
              <p className="text-slate-400 text-[10px] uppercase font-bold tracking-wide flex flex-wrap items-center justify-center gap-x-1 leading-tight">
                Black
              </p>
              <p className="text-base font-black text-slate-200 mt-1">
                {coinsRef.current.filter(c => c.type === 'black' && (!c.active || c.pocketing !== undefined)).length} / 9
              </p>
            </div>

            <div className="col-span-2 min-w-0 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 border-t border-slate-700 pt-2">
              <div className="w-3 h-3 rounded-full bg-rose-500 shadow-sm border border-rose-300" />
              <p className="text-slate-400 text-[10px] uppercase font-bold tracking-wide">Queen</p>
              <p className="text-[10px] font-black text-amber-400 uppercase">
                {rulesRef.current.queenStatus === 'covered' ? 'Covered' : rulesRef.current.queenStatus === 'pocketed_needs_cover' ? 'Needs Cover' : 'Unpocketed'}
              </p>
            </div>
          </div>
          
          <div className="mt-4 w-full flex flex-col items-center">
            <div className={`text-4xl font-black tabular-nums transition-colors ${timeLeft <= 10 ? 'text-rose-500 animate-pulse' : 'text-slate-200'}`}>
              00:{timeLeft < 10 ? `0${timeLeft}` : timeLeft}
            </div>
            <p className="text-[10px] text-slate-400 font-bold uppercase tracking-widest mt-1">
              {currentPlayer === 'ai' ? 'AI THINKING...' : 'TURN TIMER'}
            </p>
          </div>

          <p className="text-xs text-slate-400 italic text-center mt-4 px-2">
            {currentPlayer === 'ai'
              ? 'Wait for opponent to shoot.' 
              : strikerPhase === 'positioning' 
                ? 'Slide or tap board to position striker.'
                : 'Drag backwards to aim and release to shoot!'}
          </p>
        </div>

      </div>
    </GameWrapper>
  );
};
