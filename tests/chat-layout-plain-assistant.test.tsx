// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, render, screen, waitFor, fireEvent } from '@testing-library/react';
import React from 'react';
import { App, resetApiOverrides, __setApiOverride } from './app-test-helpers';

/**
 * Chat layout redesign (user reference image):
 *  1. User messages stay in a blue rounded bubble, right-aligned.
 *  2. Assistant messages render as PLAIN TEXT on the chat surface â€”
 *     no bubble class, no background, no border.
 *  3. Assistant text renders cleanly: no stray markdown emphasis
 *     artifacts (asterisks) â€” emphasis stripped to plain text.
 *  4. Action row (copy / thumbs up / thumbs down / retry) sits under
 *     the assistant text, small and muted.
 */

beforeEach(() => resetApiOverrides());
afterEach(() => {
  cleanup();
  resetApiOverrides();
  vi.restoreAllMocks();
});

const settingsFixture = () => ({
  profile: { name: 'Ada', email: 'ada@example.com', phone: '', location: '' },
  answers: [],
  cqPairs: [],
  emailConfigured: false,
  email: null,
  onboardingStatus: 'completed',
  prefs: { showApplyBrowser: null, chromeProfile: null }
});

async function renderWithConversation(messages: Array<{ role: string; content: string }>) {
  __setApiOverride({
    listConversations: () => Promise.resolve([{ id: 5, title: 'Find me jobs', created_at: 'now' }]),
    loadConversation: () =>
      Promise.resolve({
        conversation: { id: 5, title: 'Find me jobs' },
        messages: messages.map((m, i) => ({ id: i, ...m, created_at: 'now' }))
      }),
    getSettings: () => Promise.resolve(settingsFixture())
  });
  render(React.createElement(App));
  await waitFor(() => expect(screen.getByText('Find me jobs')).toBeTruthy());
  fireEvent.click(screen.getByText('Find me jobs'));
  await waitFor(() => expect(screen.getByText(messages[0].content)).toBeTruthy());
}

describe('chat layout: plain assistant text', () => {
  it('assistant message container has no bubble class and no bubble styling', async () => {
    await renderWithConversation([
      { role: 'user', content: 'Find me jobs' },
      { role: 'assistant', content: 'Here are three roles that fit your resume.' }
    ]);
    const msgs = document.querySelectorAll('.messages .msg');
    expect(msgs.length).toBe(2);
    const user = msgs[0];
    const assistant = msgs[1];
    expect(user.className).toContain('user');
    expect(user.querySelector('.bubble')).not.toBeNull();
    expect(assistant.className).not.toContain('bubble');
    expect(assistant.querySelector('.bubble')).toBeNull();
  });

  it('assistant text carries a plain-text class with no background or border in CSS', async () => {
    await renderWithConversation([
      { role: 'user', content: 'Hi' },
      { role: 'assistant', content: 'Hello!' }
    ]);
    const assistant = document.querySelectorAll('.messages .msg')[1];
    const text = assistant.querySelector('.assistant-text');
    expect(text).not.toBeNull();
    const css = readFileSync(join(__dirname, '..', 'src', 'renderer', 'styles.css'), 'utf8');
    const block = css.match(/\.assistant-text\s*{[^}]*}/);
    expect(block).not.toBeNull();
    expect(block![0]).not.toMatch(/background:(?!\s*transparent)/);
    expect(block![0]).not.toMatch(/border(?!-)/);
  });

  it('user bubble keeps its accent background in CSS', () => {
    const css = readFileSync(join(__dirname, '..', 'src', 'renderer', 'styles.css'), 'utf8');
    expect(css).toMatch(/\.msg\.user \.bubble\s*{[^}]*background:\s*var\(--accent\)/);
    expect(css).not.toMatch(/\.msg\.assistant \.bubble/);
  });

  it('assistant text renders without stray markdown emphasis asterisks', async () => {
    await renderWithConversation([
      { role: 'user', content: 'Hi' },
      { role: 'assistant', content: 'I found *three* roles and **two** internships.\n\n1. First role\n2. Second role' }
    ]);
    const assistant = document.querySelectorAll('.messages .msg')[1];
    const text = assistant.querySelector('.assistant-text') as HTMLElement;
    expect(text.textContent).not.toMatch(/\*\*/);
    expect(text.textContent).not.toMatch(/\*three\*/);
    expect(text.textContent).toContain('three');
    expect(text.textContent).toContain('1. First role');
  });

  it('assistant messages render an action row under the text', async () => {
    await renderWithConversation([
      { role: 'user', content: 'Hi' },
      { role: 'assistant', content: 'Hello!' }
    ]);
    const assistant = document.querySelectorAll('.messages .msg')[1];
    const row = assistant.querySelector('.assistant-actions');
    expect(row).not.toBeNull();
    expect(row!.querySelectorAll('button').length).toBeGreaterThanOrEqual(4);
  });

  it('action row buttons copy the assistant text', async () => {
    await renderWithConversation([
      { role: 'user', content: 'Hi' },
      { role: 'assistant', content: 'Hello!' }
    ]);
    const assistant = document.querySelectorAll('.messages .msg')[1];
    const copyBtn = assistant.querySelector('.assistant-actions button') as HTMLButtonElement;
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    fireEvent.click(copyBtn);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('Hello!'));
  });

  it('user and status messages do not render an action row', async () => {
    __setApiOverride({
      listConversations: () => Promise.resolve([]),
      getSettings: () => Promise.resolve(settingsFixture())
    });
    render(React.createElement(App));
    fireEvent.change(screen.getByPlaceholderText('Message Jobly…'), { target: { value: 'hi' } });
    fireEvent.click(screen.getByTestId('composer-send'));
    await waitFor(() => expect(document.querySelectorAll('.messages .msg').length).toBeGreaterThan(0));
    for (const msg of document.querySelectorAll('.messages .msg')) {
      if (!msg.className.includes('assistant')) {
        expect(msg.querySelector('.assistant-actions')).toBeNull();
      }
    }
    expect(document.querySelector('.messages .msg.assistant .assistant-actions')).not.toBeNull();
  });
});
