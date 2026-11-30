import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const hooks = vi.hoisted(() => ({ slots: [] as any[], cursor: 0, effects: [] as any[], get: vi.fn() }));
vi.mock('react', async original => {
  const actual = await original<typeof import('react')>();
  return { ...actual,
    useState(initial: any) {
      const index = hooks.cursor++;
      if (!(index in hooks.slots)) hooks.slots[index] = initial;
      return [hooks.slots[index], (value: any) => { hooks.slots[index] = typeof value === 'function' ? value(hooks.slots[index]) : value; }];
    },
    useRef(initial: any) { const index = hooks.cursor++; return hooks.slots[index] ??= { current: initial }; },
    useMemo(factory: any) { return factory(); },
    useEffect(effect: any) { hooks.effects.push(effect); },
  };
});
vi.mock('../../services/api/client', () => ({ apiClient: { get: hooks.get } }));
vi.mock('./CarromReplayBoard', () => ({ CarromReplayBoard: () => null }));
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn() } }));
import { ReplayModal } from './ReplayModal';
import { extractReplaySummaryChips, parseFenBoard } from './replayPresentation';
function render(matchId = 'match-1') {
  hooks.cursor = 0; hooks.effects = [];
  return ReplayModal({ matchId, onClose: vi.fn() });
}
function find(node: any, title: string): any {
  if (Array.isArray(node)) return node.map(n => find(n, title)).find(Boolean);
  if (node?.props) return node.props.title === title ? node : find(node.props.children, title);
}
const pkg = { gameId: 'carrom', events: [{ resultData: {}, actionData: {} }], initialState: {}, finalState: {},
  metadata: { durationMs: 1000, resultReason: 'NORMAL' } };
beforeEach(() => { hooks.slots = []; hooks.get.mockReset(); vi.useFakeTimers(); });
afterEach(() => vi.useRealTimers());
describe('saved replay lifecycle', () => {
  it('aborts a closed replay request and ignores its late response', async () => {
    let resolve!: (value: any) => void;
    hooks.get.mockReturnValue(new Promise(r => { resolve = r; }));
    render();
    const cleanup = hooks.effects[0]();
    const signal = hooks.get.mock.calls[0][1].signal;
    cleanup();
    expect(signal.aborted).toBe(true);
    resolve(pkg); await Promise.resolve(); await Promise.resolve();
    expect(hooks.slots[1]).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('resets playback and old data while switching matches', async () => {
    hooks.get.mockResolvedValueOnce(pkg).mockReturnValue(new Promise(() => {}));
    render(); const cleanup = hooks.effects[0]();
    await Promise.resolve();
    hooks.slots[2] = 7; hooks.slots[3] = true;
    cleanup(); render('match-2'); hooks.effects[0]();
    expect(hooks.slots.slice(0, 4)).toEqual([true, null, 0, false]);
    expect(hooks.get.mock.calls[1][0]).toBe('/matches/match-2/replay');
  });

  it('restarts from the first action when Play is pressed at the end', async () => {
    hooks.get.mockResolvedValue(pkg);
    render(); hooks.effects[0](); await Promise.resolve();
    find(render(), 'Play').props.onClick();
    expect(hooks.slots[2]).toBe(0); expect(hooks.slots[3]).toBe(true);
    render(); hooks.effects[1]();
    vi.advanceTimersByTime(1000);
    expect(hooks.slots[3]).toBe(false);
  });

  it('extracts human-readable summary chips and parses chess FEN boards', () => {
    const chips = extractReplaySummaryChips({
      sequence: 1,
      stateVersion: 2,
      playerId: 'p1',
      eventType: 'move',
      timestamp: Date.now(),
      actionData: { type: 'move', from: 'e2', to: 'e4', san: 'e4' },
      resultData: { state: { turn: 'b', scores: [1, 0] } },
    } as any);
    expect(chips).toEqual([
      { label: 'Action', value: 'move' },
      { label: 'Move', value: 'e2 → e4' },
      { label: 'SAN', value: 'e4' },
      { label: 'Turn', value: 'Black' },
      { label: 'Scores', value: '1 – 0' },
    ]);

    const board = parseFenBoard('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1');
    expect(board).toHaveLength(8);
    expect(board?.[0]?.[0]).toBe('♜');
    expect(board?.[4]?.[4]).toBe('♙');
    expect(parseFenBoard('invalid')).toBeNull();
  });
});
