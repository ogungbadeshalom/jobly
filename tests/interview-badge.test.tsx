// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import React from 'react';
import { ApplyPanel, ApplicationRowView, ReviewPayloadView } from '../src/renderer/ApplyPanel';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Issue #154 UI: the 'interview' state shows as a distinct badge in the
 * queue (indigo, not submitted's green), with the matched email preview
 * attached under the row.
 */

afterEach(() => cleanup());

const QUEUE: ApplicationRowView[] = [
  {
    job_id: 'j1', title: 'Senior Software Engineer', company: 'Acme',
    url: 'https://ats.example/j1', source: 'greenhouse',
    state: 'interview', error: '',
    interview_preview: 'Interview invitation — Senior Software Engineer — Please pick a time.'
  },
  {
    job_id: 'j2', title: 'Backend Engineer', company: 'Globex',
    url: 'https://ats.example/j2', source: 'greenhouse',
    state: 'submitted', error: ''
  }
];

const css = readFileSync(join(__dirname, '..', 'src', 'renderer', 'styles.css'), 'utf8');

describe('interview badge (issue #154)', () => {
  it('renders the interview badge distinct from submitted', () => {
    render(<ApplyPanel queue={QUEUE} review={null} onStart={() => {}} onSubmit={() => {}} onLearn={() => {}} onRetry={() => {}} />);
    expect(screen.getByText('Interview 🎯')).toBeTruthy();
    expect(screen.getByText('Submitted ✓')).toBeTruthy();
  });

  it('shows the matched email preview under the interview row', () => {
    render(<ApplyPanel queue={QUEUE} review={null} onStart={() => {}} onSubmit={() => {}} onLearn={() => {}} onRetry={() => {}} />);
    const preview = screen.getByText(/Interview invitation — Senior Software Engineer/);
    expect(preview.className).toBe('apply-interview-preview');
  });

  it('the interview state has its own CSS color (not var(--success))', () => {
    // Issue #280 G4: the literal #818cf8 became the --interview token
    // (theme-dependent: #818cf8 dark / #5c63e0 light for contrast on white).
    expect(css).toMatch(/\.apply-state\.state-interview\s*{\s*color:\s*var\(--interview\)/);
    expect(css).toMatch(/--interview:\s*#818cf8/);   // dark theme keeps the indigo
    expect(css).toMatch(/--interview:\s*#5c63e0/);   // light theme darkens it
  });
});
