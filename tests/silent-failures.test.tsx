// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import { ChatStore } from '../src/main/db';
import { handleChatSend } from '../src/main/chat';
import { App } from './app-test-helpers';
import { Job, JobsModal } from '../src/renderer/JobsModal';

/**
 * Issue #24 reproduction: three failure paths are invisible to the user.
 *  - bugs-6: resume parse failure → no error in the resume card
 *  - bugs-9: JobPond search failure → jobs modal opens empty, no error/retry
 *  - bugs-10: mid-stream LLM failure → partial assistant text not persisted
 */

afterEach(() => cleanup());

// ── bugs-10: mid-stream LLM failure ─────────────────────────────────────

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('bugs-10: mid-stream stream failure', () => {
  it('persists partial assistant text when streamChat rejects mid-response', async () => {
    vi.doMock('../src/main/llm', () => ({
      streamChat: vi.fn(async (_messages, onDelta) => {
        onDelta('Partial an');
        throw new Error('connection reset mid-stream');
      })
    }));
    const { handleChatSend: hcs } = await import('../src/main/chat');
    const dir = mkdtempSync(join(tmpdir(), 'jobly-sf-'));
    dirs.push(dir);
    const store = await ChatStore.create(join(dir, 't.db'));
    const conv = store.createConversation();

    await expect(
      hcs(store, conv.id, 'question', { onDelta: () => {} })
    ).rejects.toThrow('connection reset mid-stream');

    // The partial text that was already streamed to the user must be persisted.
    const msgs = store.loadMessages(conv.id);
    const assistant = msgs.find((m) => m.role === 'assistant');
    expect(assistant).toBeDefined();
    expect(assistant!.content).toBe('Partial an');
    store.close();
    vi.doUnmock('../src/main/llm');
    vi.resetModules();
  });
});

// ── bugs-9: JobPond search failure ──────────────────────────────────────

describe('bugs-9: JobPond search failure surfaces in the jobs modal', () => {
  const ERROR_JOBS: Job[] = [];
  it('JobsModal shows an error state and retry when searchError is set', () => {
    const onRetry = vi.fn();
    render(
      <JobsModal open jobs={ERROR_JOBS} busy={false} searchError="Job search failed: HTTP 500"
        onClose={() => {}} onApprove={() => {}} onRetry={onRetry} />
    );
    expect(screen.getByText(/Job search failed/)).toBeTruthy();
    const retry = screen.getByText(/Try again/i) as HTMLButtonElement;
    fireEvent.click(retry);
    expect(onRetry).toHaveBeenCalled();
  });

  it('App marks the search as failed when jobs:results carries an error', async () => {
    const helpers = await import('./app-test-helpers');
    const listeners: ((r: unknown) => void)[] = [];
    helpers.__setApiOverride({
      onJobResults: (fn: (r: unknown) => void) => {
        listeners.push(fn);
        return () => {};
      }
    } as unknown as Record<string, (...args: unknown[]) => unknown>);
    render(helpers.renderApp());
    // main sends { error: '...' } instead of { jobs }
    for (const fn of listeners) fn({ error: 'Job search failed: HTTP 500' });
    expect(await screen.findByText(/Job search failed/)).toBeTruthy();
  });
});

// ── bugs-6: resume parse failure ────────────────────────────────────────
// The chat sidebar resume section was removed (resume UI now lives in
// Settings → Resume tab); the chat UI must no longer offer upload at all.

describe('bugs-6: resume upload lives in Settings, not the chat UI', () => {
  it('App renders no resume upload control even when uploadResume would reject', async () => {
    const helpers = await import('./app-test-helpers');
    helpers.__setApiOverride({
      uploadResume: () => Promise.reject(new Error('Unsupported resume format: .exe'))
    });
    const { container } = render(helpers.renderApp());
    await screen.findByRole('button', { name: 'Analytics' });
    expect(screen.queryByText(/Upload resume/)).toBeNull();
    expect(container.querySelector('.resume-card')).toBeNull();
    expect(container.textContent).not.toMatch(/Unsupported resume format/);
  });
});
