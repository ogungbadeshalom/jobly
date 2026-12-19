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

  it('has a filter box that narrows entries case-insensitively (issue #241)', async () => {
    const entries: JobLogEntryView[] = [
      { ts: 1700000000000, kind: 'navigate', message: 'Opening the application page' },
      { ts: 1700000001000, kind: 'fillFields', message: 'Filling in your details' },
      { ts: 1700000002000, kind: 'tool_call', message: 'Submitting the application' }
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
    await waitFor(() =>
      expect(screen.getByTestId('job-log-dialog').textContent).toContain('Opening the application page')
    );

    // Filter box exists inside the dialog.
    const filter = screen.getByLabelText('Filter log') as HTMLInputElement;
    expect(filter).toBeTruthy();

    // Typing "SUBMIT" (any case) keeps only matching entries.
    fireEvent.change(filter, { target: { value: 'SUBMIT' } });
    const text = screen.getByTestId('job-log-dialog').textContent;
    expect(text).toContain('Submitting the application');
    expect(text).not.toContain('Opening the application page');
    expect(text).not.toContain('Filling in your details');

    // Clearing the filter restores all entries.
    fireEvent.change(filter, { target: { value: '' } });
    const restored = screen.getByTestId('job-log-dialog').textContent;
    expect(restored).toContain('Opening the application page');
    expect(restored).toContain('Filling in your details');
  });

  it('filter keeps live-streamed entries when they match (issue #241)', async () => {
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
    const filter = screen.getByLabelText('Filter log') as HTMLInputElement;
    fireEvent.change(filter, { target: { value: 'captcha' } });
    act(() => {
      push!({ jobId: 'j1', entry: { ts: 1700000003000, kind: 'error', message: 'CAPTCHA detected' } });
    });
    const text = screen.getByTestId('job-log-dialog').textContent;
    expect(text).toContain('CAPTCHA detected');
  });

  it('Export log button saves a .txt file (issue #241)', async () => {
    const entries: JobLogEntryView[] = [
      { ts: 1700000000000, kind: 'navigate', message: 'Opening the application page' }
    ];
    let created: { href: string; download: string; text: string } | null = null;
    const click = HTMLAnchorElement.prototype.click;
    const create = URL.createObjectURL;
    const revoke = URL.revokeObjectURL;
    HTMLAnchorElement.prototype.click = function () {
      created = {
        href: this.getAttribute('href') ?? '',
        download: this.getAttribute('download') ?? '',
        text: (this as unknown as { __blobText: string }).__blobText
      };
    };
    URL.createObjectURL = ((blob: Blob) => {
      (blob as unknown as { __text: string }).__textPromise = blob.text();
      (blob as unknown as { __blob: Blob }).__blob = blob;
      return 'blob:fake';
    }) as typeof URL.createObjectURL;
    URL.revokeObjectURL = () => {};
    try {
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
      const exportBtn = await screen.findByRole('button', { name: /export log/i });
      fireEvent.click(exportBtn);

      expect(created).not.toBeNull();
      expect(created!.download.endsWith('.txt')).toBe(true);
      // The anchor points at a blob URL we created from the log text.
      expect(created!.href).toBe('blob:fake');
    } finally {
      HTMLAnchorElement.prototype.click = click;
      URL.createObjectURL = create;
      URL.revokeObjectURL = revoke;
    }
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
