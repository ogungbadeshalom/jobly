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
    // Issue #102: apply narration moved out of chat into the run progress
    // modal. applyStatusFor remains as a pure formatter only for tests; it
    // must NOT be wired into the main process chat:status path anymore.
    const fs = await import('node:fs');
    const path = await import('node:path');
    const indexSrc = fs.readFileSync(
      path.join(__dirname, '..', 'src', 'main', 'index.ts'),
      'utf8'
    );
    expect(indexSrc.includes('applyStatusFor')).toBe(false);
    const agentSrc = fs.readFileSync(
      path.join(__dirname, '..', 'src', 'main', 'apply-agent.ts'),
      'utf8'
    );
    // The agent must no longer narrate per-step apply progress as chat lines.
    expect(agentSrc.includes('Opening application at')).toBe(false);
    expect(agentSrc.includes('Filling contact details')).toBe(false);
    expect(agentSrc.includes('Attaching resume')).toBe(false);
    expect(agentSrc.includes('Paused for review')).toBe(false);
  });
});
