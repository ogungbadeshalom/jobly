// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import React from 'react';
import { App, resetApiOverrides } from './app-test-helpers';

/**
 * Sidebar buttons use lucide-react icons (shadcn iconography) instead of
 * emoji: BarChart3 for Analytics, Settings for Settings. Icons are
 * aria-hidden; the text labels stay. This continues the unslop
 * de-emoji direction — icon + label, never icon-only.
 */

afterEach(() => {
  cleanup();
  resetApiOverrides();
});

describe('sidebar: lucide icons + labels', () => {
  it('Analytics button renders an aria-hidden svg icon alongside its label', async () => {
    const helpers = await import('./app-test-helpers');
    const { container } = render(helpers.renderApp());
    const btn = screen.getByRole('button', { name: /analytics/i });
    expect(btn.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    expect(btn.textContent).toMatch(/Analytics/);
    expect(btn.textContent).not.toMatch(/📊/);
    void container;
  });

  it('Settings button renders an aria-hidden svg icon alongside its label', async () => {
    const helpers = await import('./app-test-helpers');
    const { container } = render(helpers.renderApp());
    const btn = screen.getByRole('button', { name: /^settings$/i });
    expect(btn.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    expect(btn.textContent).toMatch(/Settings/);
    expect(btn.textContent).not.toMatch(/⚙/);
    void container;
  });
});
