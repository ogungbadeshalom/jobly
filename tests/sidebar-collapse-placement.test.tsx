// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import { App, resetApiOverrides } from './app-test-helpers';

/**
 * Sidebar collapse control placement (user complaint, reported twice):
 *
 * The old pattern put the collapse control as a labeled text row in the
 * sidebar footer ("Collapse" next to Analytics/Settings) — the opposite of
 * how Linear, Slack, Notion, VS Code, ChatGPT/Claude desktop and Raycast do
 * it. The enterprise pattern is:
 *
 * - Icon-only PanelLeftClose / PanelLeftOpen button at the TOP of the
 *   sidebar, on the logo row (right side).
 * - Tooltip via title on hover; aria-label for AT.
 * - Collapsed rail is icons-only; the same button (now PanelLeftOpen)
 *   expands it back.
 *
 * This test pins that contract.
 */

afterEach(() => {
  cleanup();
  resetApiOverrides();
});

describe('sidebar collapse control placement', () => {
  it('places an icon-only collapse toggle inside the sidebar header (logo row)', async () => {
    const helpers = await import('./app-test-helpers');
    render(helpers.renderApp());
    const btn = screen.getByRole('button', { name: /collapse sidebar/i });
    // Lives in the sidebar head, next to the logo — not in the footer stack.
    const head = btn.closest('.sidebar-head');
    expect(head).not.toBeNull();
    expect(head?.querySelector('.sidebar-logo')).not.toBeNull();
  });

  it('is icon-only: no visible "Collapse" text label next to the icons', async () => {
    const helpers = await import('./app-test-helpers');
    const { container } = render(helpers.renderApp());
    const btn = screen.getByRole('button', { name: /collapse sidebar/i });
    expect(btn.textContent).not.toMatch(/Collapse/);
    expect(btn.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    void container;
  });

  it('has a hover tooltip (title) and aria-label', async () => {
    const helpers = await import('./app-test-helpers');
    render(helpers.renderApp());
    const btn = screen.getByRole('button', { name: /collapse sidebar/i });
    expect(btn.getAttribute('title')).toMatch(/collapse sidebar/i);
    expect(btn.getAttribute('aria-label')).toMatch(/collapse sidebar/i);
  });

  it('toggles to expand: collapsed rail shows PanelLeftOpen with matching labels', async () => {
    const helpers = await import('./app-test-helpers');
    render(helpers.renderApp());
    const btn = screen.getByRole('button', { name: /collapse sidebar/i });
    fireEvent.click(btn);
    const expand = screen.getByRole('button', { name: /expand sidebar/i });
    expect(expand.getAttribute('title')).toMatch(/expand sidebar/i);
    expect(expand.closest('.sidebar-head')).not.toBeNull();
    expect(expand.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
  });

  it('removes the old footer "Collapse" text row', async () => {
    const helpers = await import('./app-test-helpers');
    render(helpers.renderApp());
    expect(screen.queryByRole('button', { name: /^collapse$/i })).toBeNull();
  });
});
