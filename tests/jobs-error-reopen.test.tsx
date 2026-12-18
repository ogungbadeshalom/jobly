// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import * as helpers from './app-test-helpers';

/**
 * Issue #234: after a failed job search the chat says 'Use "Try again" in the
 * Jobs panel' but reopening the panel shows "No jobs yet" — the error never
 * survives the reopen path.
 *
 * Renderer layer: opening the "Jobs for you" panel after a failure must
 * render the error state with a Try again button — not the empty state.
 */

afterEach(() => {
  cleanup();
  helpers.resetApiOverrides();
});

describe('issue #234: failed-search state survives panel reopen', () => {
  it('clicking "Jobs for you" after a failed search shows the error + Try again (not "No jobs yet")', async () => {
    // Main serves the failed-search snapshot on jobs:latest — the shape the
    // fix must return (error + keywords), as jobs:results already carries.
    helpers.__setApiOverride({
      getLatestJobs: () =>
        Promise.resolve({ error: 'Job service unreachable (JobPond request timed out)', keywords: ['data engineer', 'california'] })
    });
    render(helpers.renderApp());
    const entry = await screen.findByRole('button', { name: /jobs for you/i });
    fireEvent.click(entry);
    // Error state with the affordance the chat copy names.
    expect(await screen.findByText('Jobs found for you')).toBeTruthy();
    expect(screen.getByText(/Job search failed/i)).toBeTruthy();
    expect(screen.getByRole('button', { name: /try again/i })).toBeTruthy();
    // The empty state must NOT render while an error is shown.
    expect(screen.queryByText(/No jobs yet/)).toBeNull();
    // The chat copy promises "I kept your keywords" — they must be visible.
    expect(screen.getByText(/Keywords kept:/i)).toBeTruthy();
    expect(screen.getByText('data engineer')).toBeTruthy();
    expect(screen.getByText('california')).toBeTruthy();
  });

  it('REPRODUCTION (current bug): main serves null after a failed search, so the reopen shows "No jobs yet" with no Try again', async () => {
    // What src/main/index.ts does today: on search failure `lastJobs = null`,
    // so jobs:latest resolves null and the panel can only show the empty state.
    helpers.__setApiOverride({ getLatestJobs: () => Promise.resolve(null) });
    render(helpers.renderApp());
    fireEvent.click(await screen.findByRole('button', { name: /jobs for you/i }));
    expect(await screen.findByText('Jobs found for you')).toBeTruthy();
    // This is the defect the issue reports — assert it so the failing
    // behaviour is pinned; the fix flips main's snapshot, not this test.
    expect(screen.getByText(/No jobs yet/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /try again/i })).toBeNull();
  });

  it('retry from the panel calls retryJobSearch and clears the error', async () => {
    const retryJobSearch = vi.fn(() => Promise.resolve({ ok: true }));
    helpers.__setApiOverride({
      getLatestJobs: () =>
        Promise.resolve({ error: 'JobPond request timed out', keywords: ['data engineer'] }),
      retryJobSearch
    });
    render(helpers.renderApp());
    fireEvent.click(await screen.findByRole('button', { name: /jobs for you/i }));
    const retry = await screen.findByRole('button', { name: /try again/i });
    fireEvent.click(retry);
    await waitFor(() => expect(retryJobSearch).toHaveBeenCalled());
    // jobsBusy flipped on — the panel shows the searching state, not the error.
    await waitFor(() => expect(screen.queryByRole('button', { name: /try again/i })).toBeNull());
  });
});
