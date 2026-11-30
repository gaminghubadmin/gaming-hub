import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

const hooks = vi.hoisted(() => ({
  slots: [] as any[],
  cursor: 0,
  effects: [] as Array<() => any>,
  room: null as any,
}));

vi.mock('react', async (original) => {
  const actual = await original<typeof import('react')>();
  const overrides = {
    useState(initial: any) {
      const i = hooks.cursor++;
      if (!(i in hooks.slots)) hooks.slots[i] = typeof initial === 'function' ? initial() : initial;
      return [
        hooks.slots[i],
        (value: any) => {
          hooks.slots[i] = typeof value === 'function' ? value(hooks.slots[i]) : value;
        },
      ];
    },
    useRef(initial: any) {
      const i = hooks.cursor++;
      return (hooks.slots[i] ??= { current: initial });
    },
    useEffect(effect: () => any) {
      hooks.effects.push(effect);
    },
  };
  return { ...actual, ...overrides, default: { ...actual, ...overrides } };
});

vi.mock('../store/multiplayerStore', () => ({
  useMultiplayerStore: (select: any) => select({ room: hooks.room }),
}));

import { GameWrapper } from './GameWrapper';

function render(p: Parameters<typeof GameWrapper>[0]) {
  hooks.cursor = 0;
  hooks.effects = [];
  return GameWrapper(p);
}

function buttons(root: any): any[] {
  if (Array.isArray(root)) return root.flatMap(buttons);
  if (!root?.props) return [];
  return [...(root.type === 'button' ? [root.props] : []), ...buttons(root.props.children)];
}

function textContent(node: any): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textContent).join(' ');
  if (node?.props?.children !== undefined) return textContent(node.props.children);
  return '';
}

const props = {
  title: 'Test game',
  gameId: 'chess' as const,
  mode: 'multiplayer' as const,
  stake: 100,
  onBack: vi.fn(),
  children: 'board',
  isFullscreen: true,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-01-01T00:01:00Z'));
  hooks.slots = [];
  hooks.cursor = 0;
  hooks.effects = [];
  hooks.room = {
    id: 'room-1',
    code: 'TEST',
    status: 'playing',
    matchId: 'm1',
    createdAt: new Date('2026-01-01T00:00:50Z').toISOString(),
    settings: {},
    players: [],
    spectators: [],
    maxPlayers: 2,
  };
  vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('shared game HUD controls', () => {
  it.each([false, true])('multiplayer has one Exit even when practice owns its exit (%s)', (ownPracticeExit) => {
    const controls = buttons(
      render({ ...props, hideFloatingExitOnMobile: ownPracticeExit, hideFloatingExitOnDesktop: ownPracticeExit })
    );
    const exits = controls.filter((button) => button['aria-label'] === 'Exit Game');
    expect(exits).toHaveLength(1);
    exits[0].onClick();
    expect(props.onBack).toHaveBeenCalledOnce();
    expect(controls.some((button) => button.title === 'Quit Game')).toBe(false);
  });

  it.each([true, false])('does not offer a disconnected mute button (fullscreen %s)', (isFullscreen) => {
    const controls = buttons(render({ ...props, isFullscreen }));
    expect(
      controls.some((button) => /mute/i.test(button.title ?? '') || /mute/i.test(button['aria-label'] ?? ''))
    ).toBe(false);
  });

  it('practice games with their own exit do not receive floating exits', () => {
    hooks.room = null;
    const controls = buttons(
      render({ ...props, mode: 'ai', hideFloatingExitOnMobile: true, hideFloatingExitOnDesktop: true })
    );
    expect(controls.filter((button) => button['aria-label'] === 'Exit Game')).toHaveLength(0);
  });

  it('does not block document Back, and clears its HUD timer on unmount', () => {
    render(props);
    const cleanups = hooks.effects.map((effect) => effect());
    expect(window.addEventListener).not.toHaveBeenCalledWith('beforeunload', expect.anything());
    expect(vi.getTimerCount()).toBe(1);
    cleanups.forEach((cleanup) => cleanup?.());
    expect(vi.getTimerCount()).toBe(0);
  });

  it('shows Free Practice instead of Prize in non-fullscreen AI mode', () => {
    hooks.room = null;
    const tree = render({ ...props, mode: 'ai', stake: 0, isFullscreen: false });
    const text = textContent(tree);
    expect(text).toContain('Free Practice');
    expect(text).not.toContain('Prize:');
  });

  it('computes rounded multi-player prize excluding spectators', () => {
    hooks.room = {
      ...hooks.room,
      gameId: 'bubble-shooter',
      maxPlayers: 4,
      players: [
        { id: 'p1', isSpectator: false },
        { id: 'p2', isSpectator: false },
        { id: 'p3', isSpectator: false },
        { id: 'p4', isSpectator: false },
        { id: 'spec1', isSpectator: true },
      ],
      spectators: [{ id: 'spec1' }],
    };

    const nonFullscreen = render({ ...props, gameId: 'bubble-shooter', stake: 100, isFullscreen: false });
    expect(textContent(nonFullscreen)).toContain('Prize:');
    expect(textContent(nonFullscreen)).toContain('360');

    hooks.slots = [];
    const fullscreen = render({ ...props, gameId: 'bubble-shooter', stake: 100, isFullscreen: true });
    expect(textContent(fullscreen).replace(/\s+/g, ' ')).toContain('4 / 4');
  });

  it('stops the elapsed timer when isGameOver is true or room has ended', () => {
    render({ ...props, isGameOver: false });
    const cleanups = hooks.effects.map((effect) => effect());
    expect(hooks.slots[1]).toBe(10);
    vi.advanceTimersByTime(3000);
    expect(hooks.slots[1]).toBe(13);
    cleanups.forEach((cleanup) => cleanup?.());

    render({ ...props, isGameOver: true });
    hooks.effects.forEach((effect) => effect());
    const frozenElapsed = hooks.slots[1];
    vi.advanceTimersByTime(5000);
    expect(hooks.slots[1]).toBe(frozenElapsed);
    expect(vi.getTimerCount()).toBe(0);
  });
});
