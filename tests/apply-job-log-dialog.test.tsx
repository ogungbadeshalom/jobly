// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import React from 'react';
import { ApplyPanel, ApplicationRowView, JobLogEntryView } from '../src/renderer/ApplyPanel';

/**
 * Feature 5 (Actify replication): "View job log" opens a read-only dialog,
 * backfilled from the main-process buffer and streamed live while the job
 * runs. No actions in the dialog — evidence only.
 */

afterEach(() => cleanup());

const QUEUE: ApplicationRowView[] = [
  {
    job_id: 'j1',
    title: 'Backend Engineer',
    company: 'Globex',
    url: 'https://ats.example/j1',
    source: 'greenhouse',
    state: 'filling',
    error: ''
  }
];

describe('per-job log dialog', () => {
  it('backfills the log from the buffer on open', async () => {
    const entries: JobLogEntryView[] = [
      { ts: 1700000000000, kind: 'navigate', message: 'Opening the application page' },
      { ts: 1700000001000, kind: 'fillFields', message: 'Filling in your details' }
    ];
    render(
      <ApplyPanel
        queue={QUEUE}
        review={null}
        onStart={() => {}}
        onSubmit={() => {}}
        onLearn={() => {}}
        onGetJobLog={() => Promise.resolve(entries)}
      />
    );
    fireEvent.click(screen.getByTestId('view-log-j1'));
    await waitFor(() => {
      expect(screen.getByTestId('job-log-dialog').textContent).toContain(
        'Opening the application page'
      );
    });
    expect(screen.getByTestId('job-log-dialog').textContent).toContain('Filling in your details');
  });

  it('streams live entries while the dialog is open', async () => {
    let push: ((payload: unknown) => void) | null = null;
    render(
      <ApplyPanel
        queue={QUEUE}
        review={null}
        onStart={() => {}}
        onSubmit={() => {}}
        onLearn={() => {}}
        onGetJobLog={() => Promise.resolve([])}
        onJobLogEntry={(cb) => {
          push = cb;
          return () => {};
        }}
      />
    );
    fireEvent.click(screen.getByTestId('view-log-j1'));
    await waitFor(() => expect(push).not.toBeNull());
    act(() => {
      push!({ jobId: 'j1', entry: { ts: 1700000002000, kind: 'tool_call', message: 'Submitting the application' } });
    });
    expect(screen.getByTestId('job-log-dialog').textContent).toContain(
      'Submitting the application'
    );
  });

  it('ignores live entries for other jobs', async () => {
    let push: ((payload: unknown) => void) | null = null;
    render(
      <ApplyPanel
        queue={QUEUE}
        review={null}
        onStart={() => {}}
        onSubmit={() => {}}
        onLearn={() => {}}
        onGetJobLog={() => Promise.resolve([])}
        onJobLogEntry={(cb) => {
          push = cb;
          return () => {};
        }}
      />
    );
    fireEvent.click(screen.getByTestId('view-log-j1'));
    await waitFor(() => expect(push).not.toBeNull());
    act(() => {
      push!({ jobId: 'other', entry: { ts: 1, kind: 'x', message: 'not this job' } });
    });
    expect(screen.getByTestId('job-log-dialog').textContent).not.toContain('not this job');
  });

  it('shows the empty state and closes on the close button', async () => {
    render(
      <ApplyPanel
        queue={QUEUE}
        review={null}
        onStart={() => {}}
        onSubmit={() => {}}
        onLearn={() => {}}
        onGetJobLog={() => Promise.resolve([])}
      />
    );
    fireEvent.click(screen.getByTestId('view-log-j1'));
    await waitFor(() => expect(screen.getByTestId('job-log-dialog').textContent).toContain('No activity recorded'));
    fireEvent.click(screen.getByLabelText('Close job log'));
    expect(screen.queryByTestId('job-log-dialog')).toBeNull();
  });

  it('renders no View log control when the log API is not wired', () => {
    render(
      <ApplyPanel
        queue={QUEUE}
        review={null}
        onStart={() => {}}
        onSubmit={() => {}}
        onLearn={() => {}}
      />
    );
    expect(screen.queryByTestId('view-log-j1')).toBeNull();
  });
});
