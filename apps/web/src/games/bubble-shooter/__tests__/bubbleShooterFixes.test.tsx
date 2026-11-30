import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { BubbleShooterOverlays } from '../components/BubbleShooterOverlays';
import { bubbleAudio } from '../utils/bubbleAudio';

describe('Bubble Shooter overlays, spectator, draw, and audio fixes', () => {
  const baseProps = {
    isWin: false,
    isGameOver: false,
    isLose: false,
    score: 240,
    bestCombo: 3,
    poppedCount: 18,
    showRules: false,
    onCloseRules: vi.fn(),
    onReplay: vi.fn(),
    onExit: vi.fn(),
  };

  it('uses Bubble Shooter copy in the rules modal instead of Fruit Ninja copy', () => {
    const html = renderToStaticMarkup(
      React.createElement(BubbleShooterOverlays, { ...baseProps, showRules: true }),
    );
    expect(html).toContain('Start Popping Bubbles');
    expect(html).not.toContain('Start Slicing');
  });

  it('does not show a fake practice coin reward on single-player victory', () => {
    const html = renderToStaticMarkup(
      React.createElement(BubbleShooterOverlays, { ...baseProps, isWin: true, isMultiplayer: false }),
    );
    expect(html).toContain('VICTORY!');
    expect(html).not.toContain('+50 Coins');
  });

  it('renders MATCH DRAW cleanly instead of red DEFEAT', () => {
    const html = renderToStaticMarkup(
      React.createElement(BubbleShooterOverlays, {
        ...baseProps,
        isDraw: true,
        isMultiplayer: true,
        endReason: 'match-timeout',
        opponentScore: 240,
        opponentName: 'Bob',
      }),
    );
    expect(html).toContain('MATCH DRAW');
    expect(html).toContain('Time Up — Tied Match');
    expect(html).not.toContain('DEFEAT');
    expect(html).not.toContain('Bubbles Hit The Bottom');
  });

  it('renders spectator results with winner name, both player scores, and no Rematch button', () => {
    const html = renderToStaticMarkup(
      React.createElement(BubbleShooterOverlays, {
        ...baseProps,
        isGameOver: true,
        isMultiplayer: true,
        isSpectator: true,
        endReason: 'board-cleared',
        winnerName: 'Alice',
        playerName: 'Alice',
        opponentName: 'Bob',
        score: 500,
        opponentScore: 320,
      }),
    );
    expect(html).toContain('Alice WINS!');
    expect(html).toContain('Alice Cleared The Board!');
    expect(html).not.toContain('Request Rematch');
    expect(html).not.toContain('DEFEAT');
  });

  it('shows rematch requested / accept rematch states cleanly', () => {
    const requestedHtml = renderToStaticMarkup(
      React.createElement(BubbleShooterOverlays, {
        ...baseProps,
        isWin: true,
        isMultiplayer: true,
        isRematchRequestedByMe: true,
      }),
    );
    expect(requestedHtml).toContain('Rematch Requested...');

    const acceptHtml = renderToStaticMarkup(
      React.createElement(BubbleShooterOverlays, {
        ...baseProps,
        isWin: true,
        isMultiplayer: true,
        isRematchRequestedByOpponent: true,
      }),
    );
    expect(acceptHtml).toContain('Accept Rematch!');
  });

  it('toggles bubbleAudio mute state and safely no-ops without AudioContext', () => {
    bubbleAudio.setMuted(false);
    expect(bubbleAudio.isMuted()).toBe(false);
    expect(bubbleAudio.toggleMute()).toBe(true);
    expect(bubbleAudio.isMuted()).toBe(true);
    expect(() => bubbleAudio.play('pop')).not.toThrow();
    bubbleAudio.setMuted(false);
  });
});
