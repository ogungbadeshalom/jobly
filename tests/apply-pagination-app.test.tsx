// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';
import { renderApp, __setApiOverride, resetApiOverrides } from './app-test-helpers';
import type { ApplicationRowView } from '../src/renderer/ApplyPanel';

/**
 * Issue #263 (FR-1): numbered pagination in the Applications tab — App-level
 * wiring. The page size lives in the 'applyPageSize' preference: loaded on
 * mount, updated via setPreference when the user changes it, and passed to
 * ApplyPanel as pageSize.
 */

afterEach(() => {
  cleanup();
  resetApiOverrides();
});

const row = (id: string, state: ApplicationRowView['state']): ApplicationRowView => ({
  job_id: id,
  title: `Job ${id}`,
  company: 'Acme',
  url: `https://ats.example/${id}`,
  source: 'greenhouse',
  state,
  error: ''
});

function captureQueue() {
  let queueFn: (rows: unknown) => void = () => {};
  __setApiOverride({
    getApplyQueue: () => Promise.resolve([]),
    onApplyQueue: (cb: (rows: unknown) => void) => {
      queueFn = cb;
      return () => {};
    }
  });
  return (rows: ApplicationRowView[]) => {
    return new Promise<void>((resolve) => {
      setTimeout(() => {
        // eslint-disable-next-line @typescript-eslint/no-unsafe-call
        (queueFn as (rows: unknown) => void)(rows);
        resolve();
      }, 0);
    });
  };
}

describe('Applications tab numbered pagination (App wiring)', () => {
  it('renders numbered page controls at the bottom of an over-size section', async () => {
    const pushQueue = captureQueue();
    render(renderApp());
    await waitFor(() => expect(screen.queryByTestId('empty-state')).toBeTruthy());
    await pushQueue(
      Array.from({ length: 45 }, (_, i) => row(`q${i}`, 'queued'))
    );
    fireEvent.click(screen.getByRole('button', { name: /^applications$/i }));
    await waitFor(() => expect(screen.getByTestId('applications-view').hidden).toBe(false));
    expect(screen.getByText('Job q0')).toBeTruthy();
    expect(screen.queryByText('Job q40')).toBeNull();
    const nav = screen.getByRole('navigation', { name: 'Pagination for Active' });
    expect(nav.textContent).toContain('1');
    expect(screen.getByRole('button', { name: 'Page 3' })).toBeTruthy();
    // page 2 = rows 21-40 (q20..q39), page 3 = q40..q44
    fireEvent.click(screen.getByRole('button', { name: /next page/i }));
    expect(screen.getByText('Job q39')).toBeTruthy();
    expect(screen.queryByText('Job q0')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /next page/i }));
    expect(screen.getByText('Job q40')).toBeTruthy();
    expect(screen.getByRole('button', { name: /next page/i }).hasAttribute('disabled')).toBe(true);
  });

  it('loads the persisted page size from the preference and applies it', async () => {
    const pushQueue = captureQueue();
    __setApiOverride({ getPreference: (key: string) => Promise.resolve(key === 'applyPageSize' ? 50 : null) });
    render(renderApp());
    await waitFor(() => expect(screen.queryByTestId('empty-state')).toBeTruthy());
    await pushQueue(Array.from({ length: 30 }, (_, i) => row(`q${i}`, 'queued')));
    fireEvent.click(screen.getByRole('button', { name: /^applications$/i }));
    // 30 rows at 50/page fit a single page — no pagination controls at all.
    await waitFor(() => expect(screen.getByText('Job q29')).toBeTruthy());
    expect(screen.queryByRole('navigation', { name: /pagination for/i })).toBeNull();
    const sel = screen.getByLabelText(/rows per page/i) as HTMLSelectElement;
    expect(sel.value).toBe('50');
  });

  it('an invalid persisted page size falls back to 20', async () => {
    const pushQueue = captureQueue();
    __setApiOverride({ getPreference: (key: string) => Promise.resolve(key === 'applyPageSize' ? 7 : null) });
    render(renderApp());
    await waitFor(() => expect(screen.queryByTestId('empty-state')).toBeTruthy());
    await pushQueue(Array.from({ length: 30 }, (_, i) => row(`q${i}`, 'queued')));
    fireEvent.click(screen.getByRole('button', { name: /^applications$/i }));
    const sel = await waitFor(() => screen.getByLabelText(/rows per page/i) as HTMLSelectElement);
    expect(sel.value).toBe('20');
    // 30 rows at 20/page → page 2 exists
    expect(screen.getByRole('button', { name: 'Page 2' })).toBeTruthy();
  });

  it('changing the page size persists via setPreference and re-paginates', async () => {
    const pushQueue = captureQueue();
    let stored: unknown = null;
    __setApiOverride({
      getPreference: () => Promise.resolve(stored),
      setPreference: vi.fn((key: string, value: unknown) => {
        if (key === 'applyPageSize') stored = value;
        return Promise.resolve({ ok: true });
      })
    });
    render(renderApp());
    await waitFor(() => expect(screen.queryByTestId('empty-state')).toBeTruthy());
    await pushQueue(Array.from({ length: 30 }, (_, i) => row(`q${i}`, 'queued')));
    fireEvent.click(screen.getByRole('button', { name: /^applications$/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Page 2' })).toBeTruthy());
    fireEvent.change(screen.getByLabelText(/rows per page/i), { target: { value: '50' } });
    await waitFor(() => expect(screen.queryByRole('navigation', { name: /pagination for/i })).toBeNull());
    expect(screen.getByText('Job q29')).toBeTruthy();
    expect(stored).toBe(50);
  });

  it('page state survives switching to Chat and back', async () => {
    const pushQueue = captureQueue();
    render(renderApp());
    await waitFor(() => expect(screen.queryByTestId('empty-state')).toBeTruthy());
    await pushQueue(Array.from({ length: 45 }, (_, i) => row(`q${i}`, 'queued')));
    fireEvent.click(screen.getByRole('button', { name: /^applications$/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /next page/i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /next page/i }));
    expect(screen.getByText('Job q39')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^chat$/i }));
    fireEvent.click(screen.getByRole('button', { name: /^applications$/i }));
    expect(screen.getByText('Job q39')).toBeTruthy();
    expect(screen.queryByText('Job q0')).toBeNull();
  });
});
