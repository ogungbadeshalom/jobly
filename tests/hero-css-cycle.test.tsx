// @vitest-environment jsdom
// r43 — the hero text cycler becomes a pure CSS fade cycle: NO JavaScript
// typing/cycling logic. HeroCycle renders EVERY phrase as an absolutely
// stacked span with a staggered CSS fade animation; prefers-reduced-motion
// shows ONE phrase statically (the CSS block, structurally pinned by the
// first-span assertions). The phrases stay configurable via the prop — the
// same content source as today.
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import React from 'react';
import { HeroCycle } from '../src/renderer/HeroCycle';

afterEach(() => cleanup());

describe('r43 — the hero cycler is pure CSS (no JS cycling)', () => {
  const PHRASES = [
    'Chat with us to get started',
    'Find your next role',
    'Track your applications',
    'Polish your resume',
    'Land the interview'
  ];

  it('renders EVERY phrase as a cycle span — the same content source, no caret, no typed text', () => {
    const { container } = render(<HeroCycle phrases={PHRASES} testId="empty-headline" />);
    const headline = container.querySelector('[data-testid="empty-headline"]')!;
    const spans = headline.querySelectorAll('.hero-cycle-phrase');
    expect(spans.length).toBe(5);
    const texts = Array.from(spans).map((s) => s.textContent);
    expect(texts).toContain('Track your applications');
    expect(texts).toContain('Polish your resume');
    expect(texts).toContain('Land the interview');
    expect(texts).toContain('Chat with us to get started');
    // NO JS typing remnants: the caret element is gone and every span
    // carries the animation class + its staggered delay (pure CSS timing).
    expect(headline.querySelector('.typing-caret')).toBeNull();
    for (const s of Array.from(spans)) {
      expect(s.classList.contains('hero-fade')).toBe(true);
      expect(s.getAttribute('style') ?? '').toContain('animation-delay');
    }
  });

  it('the stagger is deterministic: each phrase gets its slot on the fixed timer', () => {
    const { container } = render(<HeroCycle phrases={PHRASES} testId="h" />);
    const spans = container.querySelectorAll<HTMLElement>('.hero-cycle-phrase');
    const period = 30; // s — the full cycle
    for (const [i, s] of Array.from(spans).entries()) {
      expect(s.style.animationDelay).toBe(`${i * (period / PHRASES.length)}s`);
    }
  });

  it('the reduced-motion path is structural: the FIRST phrase is the static fallback', () => {
    const { container } = render(<HeroCycle phrases={PHRASES} testId="h" />);
    const spans = container.querySelectorAll('.hero-cycle-phrase');
    // The reduced-motion CSS shows span:nth-child(1) statically (the
    // animation dropped, opacity 1, position static) and hides the rest —
    // one phrase, no cycling. Structurally: the first span is the first
    // phrase, and no caret exists in the reduced path either.
    expect(spans[0].textContent).toBe('Chat with us to get started');
    expect(container.querySelector('.typing-caret')).toBeNull();
  });

  it('the phrases remain configurable — a different list renders different spans', () => {
    const { container } = render(<HeroCycle phrases={['Only one']} testId="h" />);
    const spans = container.querySelectorAll('.hero-cycle-phrase');
    expect(spans.length).toBe(1);
    expect(spans[0].textContent).toBe('Only one');
    expect(spans[0].getAttribute('style')).toContain('animation-delay: 0s');
  });
});
