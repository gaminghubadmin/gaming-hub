import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const listeners = new Map<string, Array<(...args: any[]) => void>>();

const fakeSocket = {
  on: vi.fn((event: string, cb: (...args: any[]) => void) => {
    const arr = listeners.get(event) ?? [];
    arr.push(cb);
    listeners.set(event, arr);
  }),
  emit: vi.fn(),
  connect: vi.fn(),
  disconnect: vi.fn(),
};

vi.mock('@gaming-hub/socket', () => ({
  createTypedSocket: vi.fn(() => fakeSocket),
}));

vi.mock('../services/socket/socketUrl', () => ({
  getSocketUrl: () => 'http://localhost:4001',
}));

vi.mock('./authStore', () => ({
  useAuthStore: {
    getState: () => ({ session: { access_token: 'test-token' }, signOut: vi.fn().mockResolvedValue(undefined) }),
  },
}));

const mockState = vi.fn().mockResolvedValue({
  detail: { id: 'tour-1', stateVersion: 5, registeredCount: 10, maxPlayers: 16 },
  bracket: { tournamentId: 'tour-1', rounds: [] },
  myStatus: { registered: true, status: 'IN_PROGRESS' },
});
const mockDashboard = vi.fn().mockResolvedValue({
  tournament: { id: 'tour-1', stateVersion: 5, registeredPlayers: 10, maxPlayers: 16, availableSlots: 6 },
});
const mockCurrentMatch = vi.fn().mockResolvedValue({ matchId: 'm-1' });
const mockWallet = vi.fn().mockResolvedValue({ balance: 500 });

vi.mock('../services/api/enterprise', () => ({
  tournamentsApi: {
    state: (...args: any[]) => mockState(...args),
    playerDashboard: (...args: any[]) => mockDashboard(...args),
    currentMatch: (...args: any[]) => mockCurrentMatch(...args),
    detail: vi.fn(),
    bracket: vi.fn(),
    myStatus: vi.fn(),
    myTournaments: vi.fn(),
  },
  walletApi: {
    summary: (...args: any[]) => mockWallet(...args),
  },
}));

import { usePlayerTournamentStore } from './playerTournamentStore';

function fireSocketEvent(event: string, payload: Record<string, unknown>) {
  for (const cb of listeners.get(event) ?? []) {
    cb(payload);
  }
}

describe('playerTournamentStore socket coalescing', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    listeners.clear();
    vi.clearAllMocks();
    usePlayerTournamentStore.getState().reset();
  });

  afterEach(() => {
    usePlayerTournamentStore.getState().reset();
    vi.useRealTimers();
  });

  it('coalesces burst tournament socket events into a single batched refresh', async () => {
    usePlayerTournamentStore.getState().subscribe('tour-1');

    fireSocketEvent('tournament:match-completed', { tournamentId: 'tour-1', message: 'Match done' });
    fireSocketEvent('tournament:player-advanced', { tournamentId: 'tour-1', message: 'Advanced' });
    fireSocketEvent('tournament:match-created', { tournamentId: 'tour-1', message: 'Next match ready' });

    expect(mockState).not.toHaveBeenCalled();
    expect(mockDashboard).not.toHaveBeenCalled();
    expect(mockCurrentMatch).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(160);

    expect(mockState).toHaveBeenCalledTimes(1);
    expect(mockDashboard).toHaveBeenCalledTimes(1);
    expect(mockCurrentMatch).toHaveBeenCalledTimes(1);
    expect(usePlayerTournamentStore.getState().events).toHaveLength(3);
  });

  it('updates registered count immediately on tournament:player-count-updated for matching tournament only', () => {
    usePlayerTournamentStore.setState({
      detail: { id: 'tour-1', registeredCount: 4, maxPlayers: 16 } as any,
    });
    usePlayerTournamentStore.getState().subscribe('tour-1');

    fireSocketEvent('tournament:player-count-updated', {
      tournamentId: 'other-tour',
      registeredPlayers: 99,
      maxPlayers: 100,
    });
    expect(usePlayerTournamentStore.getState().detail?.registeredCount).toBe(4);

    fireSocketEvent('tournament:player-count-updated', {
      tournamentId: 'tour-1',
      registeredPlayers: 7,
      maxPlayers: 16,
    });
    expect(usePlayerTournamentStore.getState().detail?.registeredCount).toBe(7);
  });
});
