import type { ReplayEventRecord } from '@gaming-hub/shared';

// Never stringify entire physics trajectories into the DOM. Work is bounded
// before serialization, even when a recorded shot contains thousands of frames.
export function summarizeReplayData(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return value.length > 300 ? `${value.slice(0, 300)}…` : value;
  if (!value || typeof value !== 'object') return value;
  if (depth >= 4) return Array.isArray(value) ? `[${value.length} items]` : '[details]';
  if (Array.isArray(value)) return { count: value.length, preview: value.slice(0, 6).map(v => summarizeReplayData(v, depth + 1)) };
  const output: Record<string, unknown> = {};
  let count = 0;
  for (const key in value) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
    if (count++ >= 12) { output.more = 'Additional fields omitted'; break; }
    output[key] = summarizeReplayData((value as Record<string, unknown>)[key], depth + 1);
  }
  return output;
}

export function replayStepDuration(event?: ReplayEventRecord): number {
  const events = event?.resultData.events;
  const trajectory = Array.isArray(events) ? events.find(e => e.type === 'shot-trajectory') : null;
  const frames = trajectory?.keyframes ?? event?.resultData.lastTrajectory;
  const lastFrame = Array.isArray(frames) ? frames[frames.length - 1]?.frame : undefined;
  return Number.isFinite(lastFrame) ? Math.max(1000, Math.min(60000, lastFrame / 60 * 1000)) : 1000;
}

export interface ReplaySummaryChip {
  label: string;
  value: string;
}

export function extractReplaySummaryChips(event?: ReplayEventRecord): ReplaySummaryChip[] {
  if (!event) return [];
  const chips: ReplaySummaryChip[] = [];
  const action = (event.actionData && typeof event.actionData === 'object' ? event.actionData : {}) as Record<string, unknown>;
  const result = (event.resultData && typeof event.resultData === 'object' ? event.resultData : {}) as Record<string, unknown>;
  const state = (result.state && typeof result.state === 'object' ? result.state : {}) as Record<string, unknown>;

  if (typeof action.type === 'string') chips.push({ label: 'Action', value: action.type });
  if (typeof action.from === 'string' && typeof action.to === 'string') {
    chips.push({ label: 'Move', value: `${action.from} → ${action.to}` });
  }
  if (typeof action.san === 'string') chips.push({ label: 'SAN', value: action.san });
  if (typeof result.dice === 'number') chips.push({ label: 'Dice', value: String(result.dice) });
  else if (typeof state.lastDice === 'number') chips.push({ label: 'Dice', value: String(state.lastDice) });
  if (typeof state.turn === 'string' || typeof state.currentSeat === 'number') {
    chips.push({ label: 'Turn', value: typeof state.turn === 'string' ? (state.turn === 'w' ? 'White' : 'Black') : `Seat ${state.currentSeat}` });
  }
  if (Array.isArray(state.scores)) {
    chips.push({ label: 'Scores', value: state.scores.map(s => String(s)).join(' – ') });
  } else if (state.scores && typeof state.scores === 'object') {
    const entries = Object.entries(state.scores as Record<string, unknown>).slice(0, 4);
    if (entries.length) chips.push({ label: 'Scores', value: entries.map(([k, v]) => `${k}: ${String(v)}`).join(' · ') });
  }
  if (typeof state.phase === 'string') chips.push({ label: 'Phase', value: state.phase });
  return chips;
}

const CHESS_FEN_GLYPHS: Record<string, string> = {
  K: '♔', Q: '♕', R: '♖', B: '♗', N: '♘', P: '♙',
  k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟',
};

export function parseFenBoard(fen: unknown): (string | null)[][] | null {
  if (typeof fen !== 'string') return null;
  const placement = fen.trim().split(/\s+/)[0];
  if (!placement) return null;
  const ranks = placement.split('/');
  if (ranks.length !== 8) return null;
  const board: (string | null)[][] = [];
  for (const rank of ranks) {
    const row: (string | null)[] = [];
    for (const ch of rank) {
      if (ch >= '1' && ch <= '8') {
        for (let i = 0; i < Number(ch); i++) row.push(null);
      } else if (ch in CHESS_FEN_GLYPHS) {
        row.push(CHESS_FEN_GLYPHS[ch]);
      } else {
        return null;
      }
    }
    if (row.length !== 8) return null;
    board.push(row);
  }
  return board;
}
