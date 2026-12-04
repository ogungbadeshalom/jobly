// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { JobsModal, Job } from '../src/renderer/JobsModal';

const JOBS: Job[] = [
  {
    id: 'j1',
    title: 'Senior Software Engineer',
    company: 'Acme',
    location: 'Remote',
    url: 'https://x/j1',
    source: 'greenhouse',
    description: 'TypeScript services.',
    fit: { score: 80, matchedKeywords: ['typescript', 'node.js'], reasons: ['2 resume keywords found'] }
  },
  {
    id: 'j2',
    title: 'Barista',
    company: 'Coffee Co',
    location: 'Lagos',
    url: 'https://x/j2',
    source: 'lever',
    description: 'Coffee.',
    fit: { score: 5, matchedKeywords: [], reasons: [] }
  }
];

// Minimal happy-dom/jsdom setup: use @testing-library/react.
// jsdom env must be available via vitest's environment; we declare it above.

describe('JobsModal', () => {
  afterEach(() => cleanup());

  const setup = (props = {}) =>
    render(
      <JobsModal
        open={true}
        jobs={JOBS}
        busy={false}
        onClose={() => {}}
        onApprove={() => {}}
        {...props}
      />
    );

  it('renders nothing when closed', () => {
    const { container } = render(<JobsModal open={false} jobs={JOBS} busy={false} onClose={() => {}} onApprove={() => {}} />);
    expect(container.textContent).toBe('');
  });

  it('lists jobs with title, company, location, source and score', () => {
    setup();
    expect(screen.getByText('Senior Software Engineer')).toBeTruthy();
    expect(screen.getByText(/Acme · Remote · greenhouse/)).toBeTruthy();
    expect(screen.getByText('80% match')).toBeTruthy();
  });

  it('shows the "why it fits" strip with matched keywords', () => {
    setup();
    expect(screen.getByText('Why it fits:')).toBeTruthy();
    expect(screen.getByText('typescript')).toBeTruthy();
    expect(screen.getByText('node.js')).toBeTruthy();
  });

  it('selects jobs via checkboxes and reports the count', () => {
    const onApprove = vi.fn();
    setup({ onApprove });
    const checkboxes = screen.getAllByRole('checkbox') as HTMLInputElement[];
    fireEvent.click(checkboxes[0]);
    expect((checkboxes[0] as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText('1 selected')).toBeTruthy();
  });

  it('Approve selected passes only checked jobs and disables when none selected', () => {
    const onApprove = vi.fn();
    setup({ onApprove });
    const approveBtn = screen.getByText('Approve selected') as HTMLButtonElement;
    expect((approveBtn as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getAllByRole('checkbox')[0]);
    fireEvent.click(screen.getByText('Approve selected'));
    expect(onApprove).toHaveBeenCalledTimes(1);
    expect(onApprove.mock.calls[0][0][0].id).toBe('j1');
    expect(onApprove.mock.calls[0][0]).toHaveLength(1);
  });

  it('shows the empty state when no jobs', () => {
    render(<JobsModal open={true} jobs={[]} busy={false} onClose={() => {}} onApprove={() => {}} />);
    expect(screen.getByText(/No jobs yet/)).toBeTruthy();
  });
});
