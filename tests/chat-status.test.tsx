// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import React from 'react';
import * as helpers from './app-test-helpers';

/**
 * v2 item 2: agent activity transcript. Status events arrive in chat BEFORE
 * the modal opens; the modal only opens when jobs:results lands (after the
 * statuses).
 */

afterEach(() => {
  cleanup();
  helpers.resetApiOverrides();
});

type Listener = (arg: unknown) => void;

describe('chat status transcript', () => {
  it('renders status lines inline and opens the modal only after results', async () => {
    const statusListeners: Listener[] = [];
    const jobListeners: Listener[] = [];
    helpers.__setApiOverride({
      onChatStatus: (fn: Listener) => {
        statusListeners.push(fn);
        return () => {};
      },
      onJobResults: (fn: Listener) => {
        jobListeners.push(fn);
        return () => {};
      }
    });

    const { container } = render(helpers.renderApp());

    // Pipeline starts: statuses stream in BEFORE any jobs:results event.
    for (const fn of statusListeners) {
      fn('Searching job feeds…');
      fn('Scoring 12 jobs against your resume…');
      fn('Top match: Senior Software Engineer — 82%');
    }
    expect(await screen.findByText('Searching job feeds…')).toBeTruthy();
    expect(screen.getByText('Scoring 12 jobs against your resume…')).toBeTruthy();
    expect(screen.getByText(/Top match: Senior Software Engineer — 82%/)).toBeTruthy();

    // While statuses are showing, the modal must NOT be open yet.
    expect(container.textContent).not.toContain('Jobs found for you');

    // Results land → modal opens, status transcript clears.
    for (const fn of jobListeners) {
      fn({
        jobs: [
          {
            id: 'j1',
            title: 'Senior Software Engineer',
            company: 'Acme',
            location: 'Remote',
            url: 'https://x/j1',
            source: 'greenhouse',
            description: 'TS.',
            fit: { score: 82, matchedKeywords: ['typescript'], reasons: [] }
          }
        ]
      });
    }
    expect(await screen.findByText('Jobs found for you')).toBeTruthy();
    expect(screen.getByText('Senior Software Engineer')).toBeTruthy();
    // transcript cleared with the modal open
    expect(screen.queryByText('Searching job feeds…')).toBeNull();
  });

  it('apply state changes narrate each pipeline stage via applyStatusFor', async () => {
    const { applyStatusFor } = await import('../src/main/apply-status');
    const row = { company: 'Acme' };
    expect(applyStatusFor(row, 'filling')).toBe('Opening application at Acme…');
    expect(applyStatusFor(row, 'awaiting-review')).toBe('Paused for your review');
    expect(applyStatusFor(row, 'submitted')).toBe('Application submitted at Acme');
    // Lens fix: failed/cancelled previously returned null — no narration.
    expect(applyStatusFor({ company: 'Acme', error: 'timeout' }, 'failed')).toBe(
      'Application at Acme failed — timeout'
    );
    expect(applyStatusFor({ company: 'Acme' }, 'failed')).toBe('Application at Acme failed');
    expect(applyStatusFor({ company: 'Acme' }, 'cancelled')).toBe(
      "Application at Acme cancelled — won't apply"
    );
    // queued is silent — the queue panel already shows that state
    expect(applyStatusFor(row, 'queued')).toBeNull();
    expect(applyStatusFor(null, 'filling')).toBe('Opening application at the company…');
  });
});
