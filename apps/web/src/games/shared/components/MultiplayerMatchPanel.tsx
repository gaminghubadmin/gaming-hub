import { useState, useEffect } from "react";
import {
  Crown,
  Star,
  Swords,
  TrendingUp,
  Wifi,
  WifiOff,
  Shield,
  Activity,
  Eye,
  Timer,
  AlertTriangle,
  Coins,
} from "lucide-react";
import type { RoomPlayer, PublicProfile } from "@gaming-hub/shared";
import { useMultiplayerStore } from "../../../store/multiplayerStore";
import { useAuthStore } from "../../../store/authStore";
import { usePublicProfile } from "../../../services/api/usePublicProfile";
import { useMe } from "../../../services/api/useMe";
import { MultiplayerMatchControls } from "./MultiplayerMatchControls";
import { MultiplayerMatchChat } from "./MultiplayerMatchChat";
import { InGameNotificationBanner } from "./InGameNotificationBanner";

// ─── helpers ───────────────────────────────────────────────────────────────

/** Convert ISO 3166-1 alpha-2 code → emoji flag */
function countryFlag(code: string | null | undefined): string {
  if (!code || code.length !== 2) return "🌍";
  const offset = 0x1f1e6 - 0x41;
  const chars = code
    .toUpperCase()
    .split("")
    .map((c) => String.fromCodePoint(c.codePointAt(0)! + offset));
  return chars.join("");
}

/** XP needed to reach the next level (simple quadratic curve) */
function xpForNextLevel(level: number): number {
  return Math.round(100 * Math.pow(level, 1.5));
}

/** Win-rate percentage */
function winRate(wins: number, total: number): number {
  if (total === 0) return 0;
  return Math.round((wins / total) * 100);
}


/** Estimate ping category from connection events */
function pingLabel(status: RoomPlayer["connectionStatus"]): {
  text: string;
  color: string;
} {
  switch (status) {
    case "connected":
      return { text: "Good", color: "text-emerald-400" };
    case "reconnecting":
      return { text: "High", color: "text-amber-400" };
    case "disconnected":
      return { text: "Lost", color: "text-rose-400" };
    case "forfeited":
      return { text: "Forfeit", color: "text-rose-500" };
    default:
      return { text: "Unknown", color: "text-slate-400" };
  }
}

// ─── sub-components ────────────────────────────────────────────────────────

interface XpBarProps {
  xp: number;
  level: number;
}

function XpBar({ xp, level }: XpBarProps) {
  const needed = xpForNextLevel(level);
  const pct = Math.min(100, Math.round((xp / needed) * 100));
  return (
    <div className="w-full">
      <div className="flex justify-between text-[9px] font-bold text-slate-500 mb-0.5">
        <span>XP</span>
        <span>
          {xp.toLocaleString()} / {needed.toLocaleString()}
        </span>
      </div>
      <div className="h-1.5 rounded-full bg-slate-700 overflow-hidden">
        <div
          className="h-full rounded-full bg-gradient-to-r from-violet-500 to-indigo-400 transition-all duration-700"
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

interface ProfileCardProps {
  roomPlayer: RoomPlayer;
  publicProfile: PublicProfile | null;
  isMe: boolean;
  seatColor: { ring: string; glow: string; badge: string };
  compact?: boolean;
}

function ProfileCard({
  roomPlayer,
  publicProfile,
  isMe,
  seatColor,
  compact = false,
}: ProfileCardProps) {
  const wins = publicProfile?.wins ?? 0;
  const losses = publicProfile?.losses ?? 0;
  const draws = publicProfile?.draws ?? 0;
  const totalMatches = wins + losses + draws;
  const wr = winRate(wins, totalMatches);
  const level = publicProfile?.level ?? 1;
  const xp = publicProfile?.xp ?? 0;
  const country = publicProfile?.country ?? null;
  const ping = pingLabel(roomPlayer.connectionStatus);
  const isVerified = level >= 10;

  return (
    <div
      className={`relative rounded-2xl border transition-all duration-300 ${
        compact ? "p-2.5" : "p-3"
      } ${
        isMe
          ? `bg-gradient-to-br from-indigo-950/60 to-slate-900/80 ${seatColor.ring} shadow-lg ${seatColor.glow}`
          : "bg-slate-900/60 border-slate-700/50"
      }`}
    >
      {/* Top row: avatar + name block */}
      <div className="flex items-center gap-2.5">
        {/* Avatar */}
        <div className="relative flex-shrink-0">
          <div
            className={`${
              compact ? "w-10 h-10 text-base" : "w-12 h-12 text-xl"
            } rounded-xl overflow-hidden border-2 ${seatColor.ring} flex items-center justify-center bg-slate-800 font-black text-white`}
          >
            {roomPlayer.avatarUrl ? (
              <img
                src={roomPlayer.avatarUrl}
                alt=""
                className="w-full h-full object-cover"
              />
            ) : (
              (roomPlayer.displayName || roomPlayer.username || "?")
                .slice(0, 1)
                .toUpperCase()
            )}
          </div>
          {/* Online dot */}
          <span
            className={`absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full border-2 border-slate-900 ${
              roomPlayer.connectionStatus === "connected"
                ? "bg-emerald-400 animate-pulse"
                : roomPlayer.connectionStatus === "reconnecting"
                ? "bg-amber-400 animate-pulse"
                : "bg-slate-500"
            }`}
          />
        </div>

        {/* Name + badges */}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <span
              className="text-xs sm:text-sm font-black text-white truncate min-w-0"
              title={roomPlayer.displayName || roomPlayer.username}
            >
              {roomPlayer.displayName || roomPlayer.username}
            </span>
            {roomPlayer.isHost && (
              <Crown className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            )}
            {isVerified && (
              <span title="Verified" className="flex items-center shrink-0">
                <Shield className="w-3 h-3 text-sky-400" />
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5 mt-0.5 min-w-0">
            <span className="text-[10px] text-slate-400 truncate min-w-0">
              @{roomPlayer.username} {countryFlag(country)}
            </span>
            {isMe && (
              <span className="text-[8px] px-1.5 py-0.5 rounded-full bg-indigo-500/30 text-indigo-300 font-bold uppercase tracking-wide shrink-0">
                You
              </span>
            )}
          </div>

          {/* Level + Rating row */}
          <div className="flex items-center gap-2 mt-1">
            <span
              className={`text-[9px] px-1.5 py-0.5 rounded-md font-black ${seatColor.badge}`}
            >
              Lv {level}
            </span>
            {publicProfile && (
              <span className="text-[9px] text-amber-400 font-bold flex items-center gap-0.5">
                <Star className="w-2.5 h-2.5" />
                {wr}% WR
              </span>
            )}
          </div>
        </div>

        {/* Ping / ready status */}
        <div className="flex flex-col items-end justify-center gap-1 flex-shrink-0 text-right">
          <div className="flex items-center gap-1">
            {roomPlayer.connectionStatus === "connected" ? (
              <Wifi className="w-3 h-3 text-emerald-400" />
            ) : (
              <WifiOff className="w-3 h-3 text-rose-400" />
            )}
            <span className={`text-[9px] font-bold ${ping.color}`}>
              {ping.text}
            </span>
          </div>
          {roomPlayer.isReady ? (
            <span className="text-[9px] px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 font-black border border-emerald-500/40 animate-pulse">
              READY ✓
            </span>
          ) : (
            <span className="text-[9px] px-2 py-0.5 rounded-full bg-slate-800 text-amber-400/80 font-bold border border-slate-700">
              WAITING…
            </span>
          )}
        </div>
      </div>

      {/* XP bar */}
      {!compact && (
        <div className="mt-2.5">
          <XpBar xp={xp} level={level} />
        </div>
      )}

      {/* Stats row */}
      {publicProfile && !compact && (
        <div className="mt-2.5 grid grid-cols-3 gap-1.5 text-center">
          <div className="rounded-lg bg-slate-800/60 py-1.5 px-1">
            <p className="text-[9px] text-slate-500 font-semibold">Wins</p>
            <p className="text-[11px] font-black text-emerald-400">{wins}</p>
          </div>
          <div className="rounded-lg bg-slate-800/60 py-1.5 px-1">
            <p className="text-[9px] text-slate-500 font-semibold">Matches</p>
            <p className="text-[11px] font-black text-slate-200">
              {totalMatches}
            </p>
          </div>
          <div className="rounded-lg bg-slate-800/60 py-1.5 px-1">
            <p className="text-[9px] text-slate-500 font-semibold">XP</p>
            <p className="text-[11px] font-black text-violet-400">
              {xp >= 1000 ? `${(xp / 1000).toFixed(1)}k` : xp}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── seat colours ──────────────────────────────────────────────────────────

const SEAT_COLORS = [
  {
    ring: "border-rose-500",
    glow: "shadow-rose-500/20",
    badge: "bg-rose-500/20 text-rose-300",
  },
  {
    ring: "border-emerald-500",
    glow: "shadow-emerald-500/20",
    badge: "bg-emerald-500/20 text-emerald-300",
  },
  {
    ring: "border-sky-500",
    glow: "shadow-sky-500/20",
    badge: "bg-sky-500/20 text-sky-300",
  },
  {
    ring: "border-amber-500",
    glow: "shadow-amber-500/20",
    badge: "bg-amber-500/20 text-amber-300",
  },
];

// ─── main panel ────────────────────────────────────────────────────────────

interface MultiplayerMatchPanelProps {
  /** Compact variant for in-game sidebar (hides some stats) */
  compact?: boolean;
  /** Show the standard resign/draw/pause/rematch action buttons. */
  showControls?: boolean;
  /** Show the in-match chat panel. */
  showChat?: boolean;
  /** Additional CSS class names. */
  className?: string;
}

/**
 * Shared multiplayer match panel shown in the pre-game lobby and during play.
 * Reads room + game state from the multiplayer Zustand store.
 */
export function MultiplayerMatchPanel({
  compact = false,
  showControls = true,
  showChat = true,
  className,
}: MultiplayerMatchPanelProps) {
  const room = useMultiplayerStore((s) => s.room);
  const mySeat = useMultiplayerStore((s) => s.mySeat);
  const isSpectator = useMultiplayerStore((s) => s.isSpectator);
  const userId = useAuthStore((s) => s.user?.id ?? null);
  const disconnectGrace = useMultiplayerStore((s) => s.disconnectGrace);
  const matchDeadline = useMultiplayerStore((s) => s.matchDeadline);
  const matchTimerWarning = useMultiplayerStore((s) => s.matchTimerWarning);
  const matchTimeExpired = useMultiplayerStore((s) => s.matchTimeExpired);
  const { me } = useMe();

  const [reconnectRemaining, setReconnectRemaining] = useState<number | null>(null);
  const [matchRemainingSec, setMatchRemainingSec] = useState<number | null>(null);

  useEffect(() => {
    if (!disconnectGrace) {
      setReconnectRemaining(null);
      return;
    }
    const update = () => {
      const remaining = Math.max(0, Math.ceil((disconnectGrace.reconnectExpiresAt - Date.now()) / 1000));
      setReconnectRemaining(remaining);
    };
    update();
    const interval = setInterval(update, 1000);
    return () => clearInterval(interval);
  }, [disconnectGrace]);

  useEffect(() => {
    if (!matchDeadline || room?.status !== "playing") {
      setMatchRemainingSec(null);
      return;
    }
    const tick = () => {
      const remaining = Math.max(0, Math.ceil((matchDeadline - Date.now()) / 1000));
      setMatchRemainingSec(remaining);
    };
    tick();
    const interval = setInterval(tick, 1000);
    return () => clearInterval(interval);
  }, [matchDeadline, room?.status]);

  if (!room) return null;

  const participants = room.players
    .filter((p) => !p.isSpectator)
    .sort((a, b) => (a.seat ?? 0) - (b.seat ?? 0));
  const prizePool = Math.round(room.stake * Math.max(participants.length, 2) * 0.9);

  return (
    <div className={`${className ?? (compact ? "w-full max-w-[320px] xl:max-w-[340px]" : "w-full max-w-xs")} flex flex-col gap-2.5 text-xs select-none`}>
      <InGameNotificationBanner />

      {/* ── Match 10-Minute Safety Limit Timer ─────────────────── */}
      {room.status === "playing" && matchRemainingSec !== null && (
        <div
          className={`p-2.5 rounded-2xl border flex items-center justify-between shadow-lg transition-all ${
            matchTimeExpired
              ? "bg-rose-950/95 border-rose-500 text-rose-300 animate-pulse shadow-rose-500/30"
              : matchRemainingSec <= 60
              ? "bg-rose-950/70 border-rose-500/60 text-rose-300 shadow-rose-500/20 animate-pulse"
              : matchRemainingSec <= 180
              ? "bg-amber-950/60 border-amber-500/50 text-amber-300 shadow-amber-500/10"
              : "bg-slate-900/90 border-slate-800 text-slate-300 shadow-black/40"
          }`}
        >
          <div className="flex items-center gap-2">
            <Timer
              className={`w-4 h-4 ${
                matchTimeExpired
                  ? "text-rose-400"
                  : matchRemainingSec <= 60
                  ? "text-rose-400 animate-spin"
                  : matchRemainingSec <= 180
                  ? "text-amber-400"
                  : "text-indigo-400"
              }`}
            />
            <div>
              <span className="text-[9px] font-black uppercase tracking-wider block opacity-75 leading-none mb-0.5">
                {matchTimeExpired ? "TIME UP" : "MATCH TIMER"}
              </span>
              {matchTimeExpired ? (
                <span className="text-xs font-black text-rose-400 uppercase tracking-tight">Calculating result...</span>
              ) : (
                <span className="text-xs font-black font-mono tracking-tight">
                  {Math.floor(matchRemainingSec / 60)
                    .toString()
                    .padStart(2, "0")}
                  :{(matchRemainingSec % 60).toString().padStart(2, "0")}
                </span>
              )}
            </div>
          </div>
          {matchTimerWarning && !matchTimeExpired && (
            <div className="flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/30 text-[9px] font-black animate-pulse">
              <AlertTriangle className="w-2.5 h-2.5 text-amber-400" />
              <span>
                {matchTimerWarning.remainingSeconds <= 10
                  ? `${matchTimerWarning.remainingSeconds}s`
                  : matchTimerWarning.remainingSeconds <= 30
                  ? "30 SEC"
                  : matchTimerWarning.remainingSeconds <= 60
                  ? "1 MIN LEFT"
                  : matchTimerWarning.remainingSeconds <= 120
                  ? "2 MIN LEFT"
                  : matchTimerWarning.remainingSeconds <= 300
                  ? "5 MIN LEFT"
                  : `${matchTimerWarning.remainingSeconds}s left`}
              </span>
            </div>
          )}
        </div>
      )}

      {/* ── Disconnect Grace Countdown Overlay ─────────────────── */}
      {disconnectGrace && reconnectRemaining !== null && (
        <div className="p-3 rounded-2xl bg-rose-950/90 border-2 border-rose-500 shadow-lg shadow-rose-500/30 text-center animate-pulse flex flex-col items-center">
          <div className="flex items-center gap-1.5 text-rose-300 text-xs font-black uppercase tracking-wider mb-0.5">
            <WifiOff className="w-3.5 h-3.5 text-rose-400" />
            <span>OPPONENT DISCONNECTED</span>
          </div>
          <p className="text-[10px] text-slate-300 font-semibold">
            Waiting for reconnect...
          </p>
          <span className="text-3xl font-black text-amber-400 my-1">
            {reconnectRemaining}s
          </span>
          <p className="text-[9px] text-slate-400 font-medium">
            Forfeits if timer expires
          </p>
        </div>
      )}

      {/* ── VS Separator ─────────────────────────────────────── */}
      <div className="flex items-center gap-2">
        <div className="flex-1 h-px bg-gradient-to-r from-transparent to-slate-700" />
        <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-slate-800 border border-slate-700">
          <Swords className="w-3.5 h-3.5 text-indigo-400" />
          <span className="text-[10px] font-black text-slate-300 uppercase tracking-wider">
            VS
          </span>
          <Activity className="w-3.5 h-3.5 text-indigo-400" />
        </div>
        <div className="flex-1 h-px bg-gradient-to-l from-transparent to-slate-700" />
      </div>

      {/* ── Player Cards ─────────────────────────────────────── */}
      <div className="space-y-2">
        {participants.map((player, idx) => {
          const isMe = player.id === userId;
          const seatColor = SEAT_COLORS[idx % SEAT_COLORS.length];
          return (
            <PlayerProfileCardFetcher
              key={player.id}
              roomPlayer={player}
              isMe={isMe}
              seatColor={seatColor}
              compact={compact}
              meProfile={isMe && me ? {
                wins: me.profile?.wins ?? 0,
                losses: me.profile?.losses ?? 0,
                draws: me.profile?.draws ?? 0,
                xp: me.profile?.xp ?? 0,
                level: me.profile?.level ?? 1,
                country: me.profile?.country ?? null,
                userId: me.user.id,
                bio: null,
                coins: 0,
                gems: 0,
                isOnline: true,
                lastSeenAt: null,
                username: me.user.username,
                displayName: me.user.displayName,
                avatarUrl: me.user.avatarUrl ?? null,
              } as PublicProfile : null}
            />
          );
        })}
      </div>

      {/* Spectator chip */}
      {isSpectator && (
        <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-slate-800/60 border border-slate-700 text-[10px] text-slate-400">
          <Eye className="w-3.5 h-3.5" />
          You are spectating this match
        </div>
      )}

      {/* Standard in-match actions + rematch */}
      {showControls && <MultiplayerMatchControls />}

      {/* In-match chat */}
      {showChat && room.status !== "waiting" && (
        <div className={`rounded-2xl bg-slate-900/80 border border-slate-700/60 p-3 ${compact ? "h-44 xl:h-52" : "h-56"} flex flex-col`}>
          <div className="flex-1 min-h-0">
            <MultiplayerMatchChat />
          </div>
        </div>
      )}

      {/* TrendingUp  strip */}
      {!compact && (
        <div className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-900/60 border border-slate-800 text-[9px] text-slate-500">
          <TrendingUp className="w-3 h-3 text-indigo-400" />
          {room.stake > 0 ? (
            <>
              Win to earn{" "}
              <span className="text-amber-400 font-bold inline-flex items-center gap-1">
                <Coins className="w-3 h-3 text-amber-400 inline-block" /> {prizePool}
              </span>{" "}
              &amp; XP
            </>
          ) : (
            <>Win to earn XP</>
          )}
        </div>
      )}
    </div>
  );
}

// ─── helper: fetches profile for non-me players ────────────────────────────

interface PlayerProfileCardFetcherProps {
  roomPlayer: RoomPlayer;
  isMe: boolean;
  seatColor: (typeof SEAT_COLORS)[0];
  meProfile: PublicProfile | null;
  compact: boolean;
}

function PlayerProfileCardFetcher({
  roomPlayer,
  isMe,
  seatColor,
  meProfile,
  compact,
}: PlayerProfileCardFetcherProps) {
  // For "me" we already have the data from useMe(); skip API fetch
  const { profile: fetchedProfile } = usePublicProfile(isMe ? null : roomPlayer.id);
  const profile = isMe ? meProfile : fetchedProfile;

  return (
    <ProfileCard
      roomPlayer={roomPlayer}
      publicProfile={profile as any}
      isMe={isMe}
      seatColor={seatColor}
      compact={compact}
    />
  );
}
