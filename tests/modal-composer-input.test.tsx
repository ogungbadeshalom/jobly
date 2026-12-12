// Issue #112 defect 3 (qa-05): typing a chat message while the Settings modal
// is open silently discarded the input. The composer must either accept the
// input or be visibly blocked — never silently swallow keystrokes.
// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import App from '../src/renderer/App';
import { resetApiOverrides, __setApiOverride } from './app-test-helpers';

beforeEach(() => resetApiOverrides());
afterEach(() => cleanup());

function renderApp(): void {
  act(() => {
    render(React.createElement(App));
  });
}

describe('composer input while a modal is open (issue #112 defect 3)', () => {
  it('visibly blocks the composer while the Settings modal is open (no silent discard)', async () => {
    renderApp();
    const composerBefore = document.querySelector('.composer textarea') as HTMLTextAreaElement;
    expect(composerBefore.disabled).toBe(false);
    // open settings
    await act(async () => {
      fireEvent.click(screen.getByTestId('sidebar-settings'));
    });
    const composer = document.querySelector('.composer textarea') as HTMLTextAreaElement;
    expect(composer).toBeTruthy();
    // While a modal is open the composer is visibly blocked (disabled) —
    // keystrokes are routed to the modal only, and the user can SEE the
    // composer is not usable. Never silent discard.
    expect(composer.disabled).toBe(true);
    expect(composer.getAttribute('aria-disabled') ?? 'true').toBe('true');
    expect(composer.placeholder).toContain('dialog');
    // closing settings restores the composer
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    });
    const composerAfter = document.querySelector('.composer textarea') as HTMLTextAreaElement;
    expect(composerAfter.disabled).toBe(false);
  });
});
