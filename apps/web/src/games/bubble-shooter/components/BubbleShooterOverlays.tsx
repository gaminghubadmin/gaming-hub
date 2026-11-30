import React from 'react';
import { Trophy, Shield, XCircle, RotateCcw, Flame, Zap, Award, LogOut, HelpCircle, Loader2 } from 'lucide-react';

interface BubbleShooterOverlaysProps {
  isWin: boolean;
  isGameOver: boolean;
  isLose: boolean;
  isDraw?: boolean;
  isSpectator?: boolean;
  endReason?: string | null;
  score: number;
  opponentScore?: number;
  playerName?: string;
  opponentName?: string;
  bestCombo: number;
  poppedCount: number;
  isMultiplayer?: boolean;
  winnerName?: string | null;
  isRematchRequestedByMe?: boolean;
  isRematchRequestedByOpponent?: boolean;
  showRules: boolean;
  onCloseRules: () => void;
  onReplay: () => void;
  onExit: () => void;
}

export const BubbleShooterOverlays: React.FC<BubbleShooterOverlaysProps> = ({
  isWin,
  isGameOver,
  isLose,
  isDraw = false,
  isSpectator = false,
  endReason,
  score,
  opponentScore,
  playerName = 'Player 1',
  opponentName = 'Opponent',
  bestCombo,
  poppedCount,
  isMultiplayer = false,
  winnerName,
  isRematchRequestedByMe = false,
  isRematchRequestedByOpponent = false,
  showRules,
  onCloseRules,
  onReplay,
  onExit,
}) => {
  // ── 1. Rules Modal ──
  if (showRules) {
    return (
      <div className="absolute inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md animate-in fade-in select-none">
        <div className="relative flex flex-col items-center w-full max-w-sm p-6 sm:p-7 bg-slate-900/95 border-2 border-indigo-500/40 rounded-3xl shadow-[0_0_50px_rgba(99,102,241,0.25)]">
          <div className="w-14 h-14 rounded-2xl bg-indigo-500/20 flex items-center justify-center border border-indigo-500/50 mb-3 text-indigo-400">
            <HelpCircle className="w-8 h-8" />
          </div>

          <h2 className="text-2xl font-black uppercase tracking-wider text-white mb-1">How To Play</h2>
          <p className="text-[11px] text-indigo-400/80 font-bold uppercase tracking-widest mb-5">Bubble Match Tactics</p>

          <div className="space-y-2.5 w-full mb-6">
            <div className="p-3 bg-slate-950/70 border border-slate-800 rounded-2xl flex items-center gap-3">
              <div className="w-8 h-8 rounded-xl bg-rose-500/20 border border-rose-500/40 flex items-center justify-center text-rose-400 font-bold text-xs">
                3+
              </div>
              <p className="text-xs text-slate-300 font-medium">Match 3 or more same-color bubbles to pop them.</p>
            </div>

            <div className="p-3 bg-slate-950/70 border border-slate-800 rounded-2xl flex items-center gap-3">
              <div className="w-8 h-8 rounded-xl bg-amber-500/20 border border-amber-500/40 flex items-center justify-center text-amber-400 font-bold text-xs">
                ⬇️
              </div>
              <p className="text-xs text-slate-300 font-medium">Every 2 shots, the ceiling drops down one row!</p>
            </div>

            <div className="p-3 bg-slate-950/70 border border-slate-800 rounded-2xl flex items-center gap-3">
              <div className="w-8 h-8 rounded-xl bg-orange-500/20 border border-orange-500/40 flex items-center justify-center text-sm">
                💣
              </div>
              <p className="text-xs text-slate-300 font-medium"><b>Bomb:</b> Destroys all surrounding bubbles.</p>
            </div>

            <div className="p-3 bg-slate-950/70 border border-slate-800 rounded-2xl flex items-center gap-3">
              <div className="w-8 h-8 rounded-xl bg-purple-500/20 border border-purple-500/40 flex items-center justify-center text-sm">
                🌈
              </div>
              <p className="text-xs text-slate-300 font-medium"><b>Rainbow:</b> Wildcard matches any color.</p>
            </div>
          </div>

          <button
            onClick={onCloseRules}
            className="w-full py-3.5 bg-gradient-to-r from-indigo-500 via-indigo-500 to-purple-600 hover:from-indigo-400 hover:to-purple-500 text-white font-black text-xs uppercase rounded-xl shadow-[0_0_20px_rgba(99,102,241,0.35)] transform hover:scale-[1.02] active:scale-[0.98] transition-all tracking-wider cursor-pointer"
          >
            Start Popping Bubbles
          </button>
        </div>
      </div>
    );
  }

  // ── 2. Victory / Draw / Defeat / Spectator Modal ──
  const isFinished = isWin || isGameOver || isLose || isDraw;
  if (!isFinished) return null;

  const isPositiveTheme = isWin || (isSpectator && !isDraw && Boolean(winnerName));
  const title = isDraw
    ? 'MATCH DRAW'
    : isSpectator && winnerName
      ? `${winnerName} WINS!`
      : isWin
        ? 'VICTORY!'
        : isGameOver
          ? 'OUT OF SPACE!'
          : 'DEFEAT';

  let subtitle: string;
  if (isDraw) {
    if (endReason === 'agreement') subtitle = 'Draw Agreed';
    else if (endReason === 'match-timeout') subtitle = 'Time Up — Tied Match';
    else subtitle = 'Both Boards Eliminated!';
  } else if (endReason === 'resign' || endReason === 'resignation') {
    subtitle = isSpectator
      ? `${winnerName ?? 'Winner'} Wins By Resignation`
      : isWin
        ? 'Opponent Resigned!'
        : 'You Resigned';
  } else if (endReason === 'match-timeout') {
    subtitle = isSpectator
      ? `Time's Up! Winner: ${winnerName ?? 'Leader'}`
      : isWin
        ? "Time's Up! Highest Score Wins!"
        : `Time's Up! Winner: ${winnerName ?? opponentName}`;
  } else if (endReason === 'board-cleared') {
    subtitle = isSpectator
      ? `${winnerName ?? 'Winner'} Cleared The Board!`
      : isWin
        ? 'Board Cleared!'
        : `${winnerName ?? opponentName} Cleared The Board!`;
  } else if (endReason === 'elimination') {
    subtitle = isSpectator
      ? `${winnerName ?? 'Winner'} Survived!`
      : isWin
        ? 'Opponent Overflowed!'
        : 'Bubbles Hit The Bottom!';
  } else {
    subtitle = isWin
      ? 'Board Cleared!'
      : winnerName
        ? `Winner: ${winnerName}`
        : 'Bubbles Hit The Bottom!';
  }

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center p-3 sm:p-4 bg-black/85 backdrop-blur-md overflow-y-auto animate-in fade-in duration-300 select-none">
      {/* Ambient background glow behind modal */}
      <div className={`pointer-events-none absolute w-96 h-96 rounded-full blur-3xl opacity-40 ${
        isPositiveTheme ? 'bg-emerald-500' : isDraw ? 'bg-sky-500' : 'bg-rose-600'
      }`} />

      {/* Main Glassmorphic Modal */}
      <div className={`
        relative flex flex-col items-center w-full max-w-sm p-5 sm:p-7 my-auto max-h-[90vh] overflow-y-auto custom-scrollbar
        bg-slate-900/95 backdrop-blur-2xl
        border-2 rounded-3xl shadow-[0_0_60px_rgba(0,0,0,0.9)]
        transform animate-in zoom-in-95 duration-200
        ${isPositiveTheme ? 'border-emerald-500/60 shadow-emerald-500/20' : isDraw ? 'border-sky-500/60 shadow-sky-500/20' : 'border-rose-500/60 shadow-rose-500/20'}
      `}>
        {/* Floating Top Badge */}
        <div className={`
          w-16 h-16 rounded-2xl flex items-center justify-center border-2 mb-3 shadow-lg transform -translate-y-2
          ${isPositiveTheme
            ? 'bg-gradient-to-tr from-emerald-500/30 to-emerald-400/10 border-emerald-500/70 shadow-emerald-500/30 animate-bounce'
            : isDraw
              ? 'bg-gradient-to-tr from-sky-500/30 to-sky-400/10 border-sky-500/70 shadow-sky-500/30'
              : 'bg-gradient-to-tr from-rose-500/30 to-rose-400/10 border-rose-500/70 shadow-rose-500/30'
          }
        `}>
          {isPositiveTheme ? (
            <Trophy className="w-9 h-9 text-emerald-400" />
          ) : isDraw ? (
            <Shield className="w-9 h-9 text-sky-400" />
          ) : (
            <XCircle className="w-9 h-9 text-rose-400" />
          )}
        </div>

        {/* Outcome Header */}
        <h2 className={`
          text-2xl sm:text-3xl font-black tracking-wider uppercase text-center
          ${isPositiveTheme ? 'text-emerald-400 drop-shadow-[0_0_15px_rgba(16,185,129,0.5)]' : isDraw ? 'text-sky-400' : 'text-rose-400 drop-shadow-[0_0_15px_rgba(244,63,94,0.5)]'}
        `}>
          {title}
        </h2>
        <p className="text-xs font-bold text-slate-400 uppercase tracking-widest text-center mt-0.5 mb-4">
          {subtitle}
        </p>

        {/* Bento Stat Grid */}
        <div className="grid grid-cols-2 gap-2.5 w-full mb-4">
          {isMultiplayer && opponentScore !== undefined ? (
            <>
              <div className="p-3 bg-slate-950/70 border border-slate-800 rounded-2xl flex flex-col justify-between">
                <div className="flex items-center gap-1.5 mb-1">
                  <Award className="w-3.5 h-3.5 text-amber-400" />
                  <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider truncate">
                    {isSpectator ? playerName : 'Your Score'}
                  </span>
                </div>
                <span className="text-xl font-black font-mono text-white">
                  {score.toLocaleString()}
                </span>
              </div>

              <div className="p-3 bg-slate-950/70 border border-slate-800 rounded-2xl flex flex-col justify-between">
                <div className="flex items-center gap-1.5 mb-1">
                  <Award className="w-3.5 h-3.5 text-slate-400" />
                  <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider truncate">
                    {opponentName}
                  </span>
                </div>
                <span className="text-xl font-black font-mono text-amber-400">
                  {opponentScore.toLocaleString()}
                </span>
              </div>
            </>
          ) : (
            <div className="col-span-2 p-3.5 bg-slate-950/70 border border-slate-800 rounded-2xl flex items-center justify-between shadow-inner">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-xl bg-amber-500/20 flex items-center justify-center border border-amber-500/40 text-amber-400">
                  <Award className="w-4 h-4" />
                </div>
                <div>
                  <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Final Score</p>
                  <p className="text-xs text-amber-400/80 font-semibold">Total Points</p>
                </div>
              </div>
              <span className="text-2xl font-black font-mono text-white tracking-tight">
                {score.toLocaleString()}
              </span>
            </div>
          )}

          {/* Best Combo */}
          <div className="p-3 bg-slate-950/60 border border-slate-800 rounded-2xl flex flex-col justify-between">
            <div className="flex items-center gap-1.5 mb-1">
              <Zap className="w-3.5 h-3.5 text-amber-400" />
              <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Best Combo</span>
            </div>
            <span className="text-lg font-black font-mono text-amber-400">
              {bestCombo > 0 ? `${bestCombo}x` : 'None'}
            </span>
          </div>

          {/* Popped Count */}
          <div className="p-3 bg-slate-950/60 border border-slate-800 rounded-2xl flex flex-col justify-between">
            <div className="flex items-center gap-1.5 mb-1">
              <Flame className="w-3.5 h-3.5 text-rose-400" />
              <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Popped</span>
            </div>
            <span className="text-lg font-black font-mono text-white">
              {poppedCount} <span className="text-[10px] text-slate-500 font-bold uppercase">Bubbles</span>
            </span>
          </div>
        </div>

        {/* Action Buttons */}
        <div className="flex flex-col gap-2.5 w-full">
          {!isSpectator && (
            <button
              onClick={onReplay}
              disabled={isMultiplayer && isRematchRequestedByMe}
              className={`w-full py-3.5 font-black text-xs rounded-xl shadow-lg transform transition-all tracking-wider uppercase flex items-center justify-center gap-2 cursor-pointer ${
                isMultiplayer && isRematchRequestedByMe
                  ? 'bg-slate-800 text-slate-400 cursor-not-allowed border border-slate-700'
                  : isMultiplayer && isRematchRequestedByOpponent
                    ? 'bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-400 hover:to-amber-500 text-slate-950 shadow-amber-500/30 hover:scale-[1.02] active:scale-[0.98]'
                    : 'bg-gradient-to-r from-emerald-500 via-emerald-500 to-teal-600 hover:from-emerald-400 hover:to-teal-500 text-slate-950 shadow-[0_0_20px_rgba(16,185,129,0.35)] hover:scale-[1.02] active:scale-[0.98]'
              }`}
            >
              {isMultiplayer && isRematchRequestedByMe ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" /> Rematch Requested...
                </>
              ) : isMultiplayer && isRematchRequestedByOpponent ? (
                <>
                  <RotateCcw className="w-4 h-4 animate-spin" /> Accept Rematch!
                </>
              ) : (
                <>
                  <RotateCcw className="w-4 h-4" /> {isMultiplayer ? 'Request Rematch' : 'Play Again'}
                </>
              )}
            </button>
          )}
          <button
            onClick={onExit}
            className="w-full py-3 bg-slate-800/80 hover:bg-slate-800 text-slate-300 hover:text-white font-bold text-xs rounded-xl border border-slate-700/80 transition-colors uppercase tracking-wider flex items-center justify-center gap-2 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" /> Exit to Lobby
          </button>
        </div>
      </div>
    </div>
  );
};

export default BubbleShooterOverlays;
