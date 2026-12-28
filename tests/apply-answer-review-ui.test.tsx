// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import { ApplyPanel, ApplicationRowView, ReviewPayloadView } from '../src/renderer/ApplyPanel';

/**
 * Issue #506 — the review card shows the AI-drafted answers for
 * after-the-fact review: pre-filled, editable, with their source and the
 * evidence used; the filled-field rows carry their answer source
 * (store | library). The owner's edit wins and rides the submit.
 */

afterEach(() => cleanup());

const QUEUE: ApplicationRowView[] = [
  {
    job_id: 'j1',
    title: 'Senior Software Engineer',
    company: 'Acme',
    url: 'https://ats.example/j1/apply',
    source: 'greenhouse',
    state: 'awaiting-review',
    error: ''
  }
];

const REVIEW: ReviewPayloadView = {
  jobId: 'j1',
  fields: [
    { key: 'name', label: 'Full Name', value: 'Ada' },
    { key: 'question_nat', label: 'What is your nationality?', value: 'Nigerian', source: 'library' },
    { key: 'question_uk', label: 'Are you located in the UK?', value: 'No', source: 'store' }
  ],
  unmapped: [{ id: 'q_free', label: 'Anything else?' }],
  screenshot: null,
  drafted: [
    {
      id: 'q_lang',
      label: 'What languages do you speak?',
      value: 'English and Japanese',
      evidence: ['resume: Fluent in English and Japanese']
    }
  ]
};

describe('issue #506 — the review card renders drafted answers + answer sources', () => {
  it('shows drafted answers pre-filled with the AI-drafted source and evidence', () => {
    render(<ApplyPanel queue={QUEUE} review={REVIEW} onSubmit={() => {}} onLearn={() => {}} />);
    expect(screen.getByText('What languages do you speak?')).toBeTruthy();
    const chip = screen.getByTestId('draft-source-q_lang');
    expect(chip.textContent).toContain('AI-drafted');
    const evidence = screen.getByTestId('draft-evidence-q_lang');
    expect(evidence.textContent).toContain('resume: Fluent in English and Japanese');
    const input = screen.getByDisplayValue('English and Japanese') as HTMLInputElement;
    expect(input.value).toBe('English and Japanese');
  });

  it('shows the answer source on filled rows (library / store)', () => {
    render(<ApplyPanel queue={QUEUE} review={REVIEW} onSubmit={() => {}} onLearn={() => {}} />);
    expect(screen.getByTestId('field-source-question_nat').textContent).toContain('answer library');
    expect(screen.getByTestId('field-source-question_uk').textContent).toContain('saved answers');
    // profile fills carry no source chip
    expect(screen.queryByTestId('field-source-name')).toBeNull();
  });

  it('the owner edit of a draft wins — the submit carries the edited value', () => {
    const onSubmit = vi.fn();
    render(<ApplyPanel queue={QUEUE} review={REVIEW} onSubmit={onSubmit} onLearn={() => {}} />);
    const input = screen.getByDisplayValue('English and Japanese') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'English, Japanese, Yoruba' } });
    // the still-unmapped question needs its own answer before submit unlocks
    const freeInput = screen.getByPlaceholderText('Your answer…') as HTMLInputElement;
    fireEvent.change(freeInput, { target: { value: 'Nothing else.' } });
    fireEvent.click(screen.getByText('Submit application'));
    expect(onSubmit).toHaveBeenCalledWith(
      'j1',
      expect.objectContaining({ q_lang: 'English, Japanese, Yoruba', q_free: 'Nothing else.' })
    );
  });

  it('an unedited draft still rides the submit (after-the-fact approval)', () => {
    const onSubmit = vi.fn();
    render(<ApplyPanel queue={QUEUE} review={REVIEW} onSubmit={onSubmit} onLearn={() => {}} />);
    const freeInput = screen.getByPlaceholderText('Your answer…') as HTMLInputElement;
    fireEvent.change(freeInput, { target: { value: 'Nothing else.' } });
    fireEvent.click(screen.getByText('Submit application'));
    expect(onSubmit).toHaveBeenCalledWith('j1', expect.objectContaining({ q_lang: 'English and Japanese' }));
  });
});
