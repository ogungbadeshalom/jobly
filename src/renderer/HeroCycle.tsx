import React from 'react';

/**
 * r43 — the hero text cycler, PURE CSS. The phrases rotate with CSS opacity
 * animations on a fixed interval — NO JavaScript typing logic, no JS
 * cycling, deterministic timing. Every phrase renders as an absolutely
 * stacked span with a staggered `hero-fade` animation (each phrase owns
 * 1/N of the shared cycle: fade in → hold → fade out); the delays stagger
 * the spans across the cycle. The stylesheet's reduced-motion block drops
 * the animation and shows ONLY the first phrase statically (one complete
 * phrase, no motion). The phrases are configurable via the prop — the same
 * content source as the old typewriter (App.tsx's EMPTY_PHRASES).
 */
export function HeroCycle(props: { phrases: string[]; testId?: string }): React.ReactElement {
  const PERIOD_S = 30;
  const slot = PERIOD_S / Math.max(props.phrases.length, 1);
  return (
    <div className="empty-headline hero-cycle" data-testid={props.testId}>
      {props.phrases.map((p, i) => (
        <span
          key={p}
          className="hero-cycle-phrase hero-fade"
          style={{ animationDelay: `${i * slot}s` }}
        >
          {p}
        </span>
      ))}
    </div>
  );
}
