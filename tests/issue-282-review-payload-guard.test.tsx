// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen, act } from '@testing-library/react';
import React from 'react';
import { renderApp, __setApiOverride, resetApiOverrides } from './app-test-helpers';

/**
 * Issue #282 D6 — a malformed apply:review payload threw in ApplyPanel
 * (undefined.length) → React unmounted the whole tree → white screen,
 * app restart required. Contract: a malformed or partial review payload
 * renders an inline error state instead of killing the session; a well-
 * formed payload keeps rendering the review dialog exactly as before.
 */

afterEach(() => {
  cleanup();
  resetApiOverrides();
});

type Listener = (arg: unknown) => void;

function captureReview(): { push: (p: unknown) => void } {
  let reviewFn: Listener = () => {};
  __setApiOverride({
    getApplyQueue: () => Promise.resolve([]),
    onApplyQueue: () => () => {},
    onApplyReview: (cb: Listener) => {
      reviewFn = cb;
      return () => {};
    }
  });
  return { push: (p: unknown) => act(() => reviewFn(p)) };
}

const WELL_FORMED = {
  jobId: 'j1',
  fields: [{ key: 'name', label: 'Full name', value: 'Ada' }],
  unmapped: [{ id: 'q1', label: 'Why this role?' }],
  screenshot: null,
  unansweredRequired: []
};

describe('issue #282 D6: malformed apply:review payload never white-screens', () => {
  it('a payload WITHOUT fields renders the app with an inline review error', async () => {
    const { push } = captureReview();
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(renderApp());
    await screen.findByTestId('empty-state');
    // D6 repro: main sends a review payload missing `fields`
    push({ jobId: 'j1', company: undefined, title: undefined, missingRequired: [] });
    // The app is ALIVE — chat view still renders, no unmount.
    expect(screen.getByTestId('composer-input')).toBeTruthy();
    expect(screen.getByTestId('review-error')).toBeTruthy();
    spy.mockRestore();
  });

  it('a null payload is ignored entirely', async () => {
    const { push } = captureReview();
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(renderApp());
    await screen.findByTestId('empty-state');
    push(null);
    expect(screen.getByTestId('composer-input')).toBeTruthy();
    expect(screen.queryByTestId('review-error')).toBeNull();
    spy.mockRestore();
  });

  it('a well-formed payload still renders the review dialog', async () => {
    const { push } = captureReview();
    render(renderApp());
    await screen.findByTestId('empty-state');
    push(WELL_FORMED);
    expect(screen.getByText('Review before submit')).toBeTruthy();
    expect(screen.getByText('Full name')).toBeTruthy();
  });

  it('a valid payload after a malformed one renders normally (no stuck state)', async () => {
    const { push } = captureReview();
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(renderApp());
    await screen.findByTestId('empty-state');
    push({ jobId: 'j1' }); // malformed
    expect(screen.getByTestId('review-error')).toBeTruthy();
    push(WELL_FORMED); // the agent retries with a good payload
    expect(screen.getByText('Review before submit')).toBeTruthy();
    expect(screen.queryByTestId('review-error')).toBeNull();
    spy.mockRestore();
  });
});
