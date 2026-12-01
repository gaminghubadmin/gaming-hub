import React from 'react';
import { Trophy, XCircle, RotateCcw, Award, Zap, LogOut, Swords, Scale, Check } from 'lucide-react';

interface SnakeVsWormsOverlaysProps {
  isGameOver: boolean;
  isWin: boolean;
  isDraw?: boolean;
  isSpectator?: boolean;
  score: number;
  length: number;
  kills: number;
  isMultiplayer: boolean;
  winnerName?: string | null;
  rematchPending?: boolean;
  rematchFromOpponent?: boolean;
  onAcceptRematch?: () => void;
  onReplay: () => void;
  onExit: () => void;
}

export const SnakeVsWormsOverlays: React.FC<SnakeVsWormsOverlaysProps> = ({
  isGameOver,
  isWin,
  isDraw = false,
  isSpectator = false,
  score,
  length,
  kills,
  isMultiplayer,
  winnerName,
  rematchPending = false,
  rematchFromOpponent = false,
  onAcceptRematch,
  onReplay,
  onExit,
}) => {
  if (!isGameOver) return null;

  const isNeutral = isDraw || isSpectator;
  const title = isDraw ? 'MATCH DRAW!' : isSpectator ? 'MATCH COMPLETE!' : isWin ? 'ARENA CHAMPION!' : 'ELIMINATED!';
  const subtitle = isDraw ? 'Neither player won this match.' : isWin
    ? isMultiplayer ? 'You won this match!' : 'All Rivals Defeated!'
    : winnerName
      ? `Winner: ${winnerName}`
      : 'You collided with a rival worm!';

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center p-3 sm:p-4 bg-black/85 backdrop-blur-md overflow-y-auto animate-in fade-in select-none">
      {/* Ambient background glow */}
      <div className={`pointer-events-none absolute w-96 h-96 rounded-full blur-3xl opacity-40 ${
        isWin ? 'bg-emerald-500' : isNeutral ? 'bg-amber-500' : 'bg-rose-600'
      }`} />

      {/* Main Glassmorphic Modal */}
      <div className={`
        relative flex flex-col items-center w-full max-w-sm p-5 sm:p-7 my-auto max-h-[90vh] overflow-y-auto custom-scrollbar
        bg-slate-900/95 backdrop-blur-2xl
        border-2 rounded-3xl shadow-[0_0_60px_rgba(0,0,0,0.9)]
        transform animate-in zoom-in-95 duration-200
        ${isWin
          ? 'border-emerald-500/60 shadow-emerald-500/20'
          : isNeutral
            ? 'border-amber-500/60 shadow-amber-500/20'
            : 'border-rose-500/60 shadow-rose-500/20'}
      `}>
        {/* Floating Top Badge */}
        <div className={`
          w-16 h-16 rounded-2xl flex items-center justify-center border-2 mb-3 shadow-lg transform -translate-y-2
          ${isWin
            ? 'bg-gradient-to-tr from-emerald-500/30 to-emerald-400/10 border-emerald-500/70 shadow-emerald-500/30 animate-bounce'
            : isNeutral
              ? 'bg-amber-500/20 border-amber-500/60 shadow-amber-500/25'
              : 'bg-gradient-to-tr from-rose-500/30 to-rose-400/10 border-rose-500/70 shadow-rose-500/30'
          }
        `}>
          {isDraw ? (
            <Scale className="w-9 h-9 text-amber-400" />
          ) : isWin ? (
            <Trophy className="w-9 h-9 text-emerald-400" />
          ) : isSpectator ? (
            <Trophy className="w-9 h-9 text-amber-400" />
          ) : (
            <XCircle className="w-9 h-9 text-rose-400" />
          )}
        </div>

        {/* Outcome Header */}
        <h2 className={`
          text-2xl sm:text-3xl font-black tracking-wider uppercase text-center
          ${isWin
            ? 'text-emerald-400 drop-shadow-[0_0_15px_rgba(16,185,129,0.5)]'
            : isNeutral
              ? 'text-amber-400'
              : 'text-rose-400 drop-shadow-[0_0_15px_rgba(244,63,94,0.5)]'}
        `}>
          {title}
        </h2>
        <p className="text-xs font-bold text-slate-400 uppercase tracking-widest text-center mt-0.5 mb-4">
          {subtitle}
        </p>

        {/* Bento Stat Grid */}
        <div className="grid grid-cols-2 gap-2.5 w-full mb-4">
          {/* Final Score */}
          <div className="col-span-2 p-3.5 bg-slate-950/70 border border-slate-800 rounded-2xl flex items-center justify-between shadow-inner">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-amber-500/20 flex items-center justify-center border border-amber-500/40 text-amber-400">
                <Award className="w-4 h-4" />
              </div>
              <div>
                <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Final Score</p>
                <p className="text-xs text-amber-400/80 font-semibold">Total Mass</p>
              </div>
            </div>
            <span className="text-2xl font-black font-mono text-white tracking-tight">
              {score.toLocaleString()}
            </span>
          </div>

          {/* Length */}
          <div className="p-3 bg-slate-950/60 border border-slate-800 rounded-2xl flex flex-col justify-between">
            <div className="flex items-center gap-1.5 mb-1">
              <Zap className="w-3.5 h-3.5 text-emerald-400" />
              <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Length</span>
            </div>
            <span className="text-lg font-black font-mono text-emerald-400">
              {length} <span className="text-[10px] text-slate-500 font-bold uppercase">Segs</span>
            </span>
          </div>

          {/* Kills */}
          <div className="p-3 bg-slate-950/60 border border-slate-800 rounded-2xl flex flex-col justify-between">
            <div className="flex items-center gap-1.5 mb-1">
              <Swords className="w-3.5 h-3.5 text-rose-400" />
              <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Kills</span>
            </div>
            <span className="text-lg font-black font-mono text-white">
              {kills} <span className="text-[10px] text-slate-500 font-bold uppercase">Slain</span>
            </span>
          </div>
        </div>

        {/* Action Buttons */}
        <div className="flex flex-col gap-2.5 w-full">
          {!isSpectator && (
            isMultiplayer && rematchFromOpponent && onAcceptRematch ? (
              <button
                onClick={onAcceptRematch}
                className="w-full py-3.5 bg-gradient-to-r from-amber-500 via-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-slate-950 font-black text-xs rounded-xl shadow-[0_0_20px_rgba(245,158,11,0.35)] transform hover:scale-[1.02] active:scale-[0.98] transition-all tracking-wider uppercase flex items-center justify-center gap-2 cursor-pointer"
              >
                <Check className="w-4 h-4" /> Accept Rematch!
              </button>
            ) : (
              <button
                onClick={onReplay}
                disabled={isMultiplayer && rematchPending}
                className={`w-full py-3.5 font-black text-xs rounded-xl transition-all tracking-wider uppercase flex items-center justify-center gap-2 ${
                  isMultiplayer && rematchPending
                    ? 'bg-slate-800 text-slate-400 border border-slate-700 cursor-not-allowed'
                    : 'bg-gradient-to-r from-emerald-500 via-emerald-500 to-teal-600 hover:from-emerald-400 hover:to-teal-500 text-slate-950 shadow-[0_0_20px_rgba(16,185,129,0.35)] transform hover:scale-[1.02] active:scale-[0.98] cursor-pointer'
                }`}
              >
                <RotateCcw className="w-4 h-4" />{' '}
                {isMultiplayer
                  ? rematchPending
                    ? 'Rematch Requested...'
                    : 'Request Rematch'
                  : 'Play Again'}
              </button>
            )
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

export default SnakeVsWormsOverlays;
