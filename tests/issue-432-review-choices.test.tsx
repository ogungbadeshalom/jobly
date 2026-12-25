// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import React from 'react';
import { ApplyPanel, ApplicationRowView, ReviewPayloadView } from '../src/renderer/ApplyPanel';

/**
 * Issue #432 (e2e-qa r16): the review gate's unmapped-question renderer must
 * show the scraped QUESTION text as the label, and when the scrape carries
 * the question's choices (Ashby radio groups), the option values belong on
 * the choices — visible with the question, never masquerading as questions.
 */

afterEach(() => cleanup());

const QUEUE: ApplicationRowView[] = [
  {
    job_id: 'j1',
    title: 'Senior Software Engineer',
    company: 'Acme',
    url: 'https://jobs.ashbyhq.com/acme/x/application',
    source: 'ashby',
    state: 'awaiting-review',
    error: ''
  }
];

const REVIEW: ReviewPayloadView = {
  jobId: 'j1',
  fields: [{ key: 'name', label: 'Full Name', value: 'Ada' }],
  unmapped: [
    {
      id: '5f9eb52b-3439-4e1a-8bb8-d93ac8db4a88',
      label: 'Do you have the legal right to work in Netherlands?',
      options: ['Yes', 'No', "Doesn't apply"]
    },
    {
      id: '8187262b-5430-4273-81f0-8f78214e8cd8',
      label: 'Where are you based?'
    }
  ],
  screenshot: null
};

describe('issue #432 — review gate shows questions, not option values', () => {
  it('renders the scraped question text as each unmapped label', () => {
    render(<ApplyPanel queue={QUEUE} review={REVIEW} onSubmit={() => {}} onLearn={() => {}} />);
    expect(
      screen.getByText('Do you have the legal right to work in Netherlands?')
    ).toBeTruthy();
    expect(screen.getByText('Where are you based?')).toBeTruthy();
    // the old mislabels never render as question labels
    expect(screen.queryByText('field 4')).toBeNull();
  });

  it('shows the choice values with their question, not as separate questions', () => {
    render(<ApplyPanel queue={QUEUE} review={REVIEW} onSubmit={() => {}} onLearn={() => {}} />);
    const hint = screen.getByTestId('question-options-5f9eb52b-3439-4e1a-8bb8-d93ac8db4a88');
    expect(hint.textContent).toContain('Yes');
    expect(hint.textContent).toContain('No');
    expect(hint.textContent).toContain("Doesn't apply");
    // only the radio-group question carries choices
    expect(screen.queryByTestId('question-options-8187262b-5430-4273-81f0-8f78214e8cd8')).toBeNull();
    // one answer input per question (2 questions → 2 inputs), not per option
    expect(screen.getAllByPlaceholderText('Your answer…')).toHaveLength(2);
  });
});
