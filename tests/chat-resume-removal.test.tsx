// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import { App } from './app-test-helpers';

/**
 * The main chat UI no longer renders a resume section — resume upload /
 * parse / display lives exclusively in Settings (Profile → Resume tab).
 * This is a renderer-level removal only: the resume IPC + store in
 * src/main and the SettingsModal resume UI are untouched.
 */

afterEach(() => cleanup());

describe('chat UI: resume section removed', () => {
  it('main chat sidebar renders no resume card, upload button or skill chips', async () => {
    const helpers = await import('./app-test-helpers');
    // Resume data exists in the store — the chat UI must still not show it.
    helpers.__setApiOverride({
      getResume: () =>
        Promise.resolve({
          title: 'Senior Engineer',
          skills: ['typescript', 'react', 'node.js'],
          fileName: 'resume.pdf'
        })
    });
    const { container } = render(helpers.renderApp());
    await screen.findByRole('button', { name: 'Analytics' });
    expect(container.querySelector('.resume-card')).toBeNull();
    expect(container.querySelector('.resume-skills')).toBeNull();
    expect(container.querySelector('.skill-chip')).toBeNull();
    expect(screen.queryByText(/Upload resume/)).toBeNull();
    expect(screen.queryByText(/Remove resume/)).toBeNull();
    expect(screen.queryByText(/No resume yet/)).toBeNull();
  });

  it('Settings still renders resume management', async () => {
    const helpers = await import('./app-test-helpers');
    const { default: SettingsModal } = await import('../src/renderer/SettingsModal');
    helpers.__setApiOverride({
      getResume: () =>
        Promise.resolve({
          title: 'Senior Engineer',
          skills: ['typescript'],
          fileName: 'resume.pdf',
          name: 'A', email: 'a@b.c', phone: '', summary: ''
        }),
      getSettings: () =>
        Promise.resolve({
          profile: { name: '', email: '', phone: '', location: '' },
          answers: [],
          emailConfigured: false,
          email: null,
          onboardingStatus: 'completed',
          prefs: { showApplyBrowser: null, chromeProfile: null }
        })
    });
    render(React.createElement(SettingsModal, { open: true, initialTab: 'Resume', onClose: () => {} }));
    expect(await screen.findByText('resume.pdf')).toBeTruthy();
    expect(screen.getByText('typescript')).toBeTruthy();
    expect(screen.getByText(/Replace resume/)).toBeTruthy();
  });
});
