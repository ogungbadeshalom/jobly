// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import React from 'react';
import { ApplyPanel, ApplicationRowView } from '../src/renderer/ApplyPanel';

/**
 * v0.4.1 Applications tab redesign — tab variant only:
 * - compact one-line rows (title + company + status chip),
 * - grouped sections Active / Recently completed / Failed & skipped,
 * - failed section collapsed by default with a count in the header,
 * - numbered pagination (Page 1 … Page n) per section (issue #263),
 *   page size configurable via the header select and persisted as the
 *   'applyPageSize' preference.
 * All existing actions (retry/remove/cancel/exclude/review) stay wired.
 */

afterEach(() => cleanup());

const row = (
  id: string,
  state: ApplicationRowView['state'],
  over: Partial<ApplicationRowView> = {}
): ApplicationRowView => ({
  job_id: id,
  title: `Job ${id}`,
  company: 'Acme',
  url: `https://ats.example/${id}`,
  source: 'greenhouse',
  state,
  error: '',
  ...over
});

function renderTab(queue: ApplicationRowView[], props: Record<string, unknown> = {}) {
  return render(
    <ApplyPanel
      variant="tab"
      queue={queue}
      review={null}
      onStart={() => {}}
      onSubmit={() => {}}
      onLearn={() => {}}
      onRetry={() => {}}
      {...props}
    />
  );
}

describe('ApplyPanel tab variant — grouped compact layout', () => {
  it('renders section headers Active / Recently completed / Failed & skipped', () => {
    renderTab([
      row('j1', 'queued'),
      row('j2', 'submitted'),
      row('j3', 'failed', { error: 'wall hit' })
    ]);
    expect(screen.getByText('Active')).toBeTruthy();
    expect(screen.getByText('Recently completed')).toBeTruthy();
    expect(screen.getByText('Failed & skipped')).toBeTruthy();
  });

  it('failed section is collapsed by default with a count in the header; rows are hidden', () => {
    renderTab([row('j1', 'failed'), row('j2', 'failed'), row('j3', 'cancelled'), row('j4', 'queued')]);
    const header = screen.getByTestId('section-failed');
    expect(header.getAttribute('aria-expanded')).toBe('false');
    expect(header.textContent).toContain('3');
    expect(screen.queryByText('Job j1')).toBeNull();
    // expanding reveals the failed rows
    fireEvent.click(header);
    expect(screen.getByText('Job j1')).toBeTruthy();
    expect(screen.getByText('Job j3')).toBeTruthy();
  });

  it('active and completed sections are expanded by default', () => {
    renderTab([row('j1', 'queued'), row('j2', 'submitted')]);
    expect(screen.getByTestId('section-active').getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTestId('section-completed').getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Job j1')).toBeTruthy();
    expect(screen.getByText('Job j2')).toBeTruthy();
  });

  it('empty sections are not rendered', () => {
    renderTab([row('j1', 'queued')]);
    expect(screen.queryByText('Recently completed')).toBeNull();
    expect(screen.queryByText('Failed & skipped')).toBeNull();
  });

  it('one-line rows carry title, company and a status chip', () => {
    renderTab([row('j1', 'awaiting-review'), row('j2', 'submitted')]);
    const r1 = screen.getByText('Job j1').closest('.apply-row');
    expect(r1?.className).toContain('compact');
    expect(r1?.textContent).toContain('Acme');
    expect(r1?.textContent).toContain('Awaiting your review');
    const chip = r1?.querySelector('.apply-state');
    expect(chip).toBeTruthy();
  });

  it('keeps action buttons wired: retry on failed rows, cancel on filling rows', () => {
    const onRetry = vi.fn();
    const onCancel = vi.fn();
    renderTab(
      [row('j1', 'failed', { error: 'boom' }), row('j2', 'filling')],
      { onRetry, onCancel, onRemove: () => {} }
    );
    fireEvent.click(screen.getByTestId('section-failed'));
    fireEvent.click(screen.getByTestId('retry-j1'));
    expect(onRetry).toHaveBeenCalledWith('j1');
    fireEvent.click(screen.getByTestId('cancel-row-j2'));
    expect(onCancel).toHaveBeenCalledWith('j2');
  });

  it('excluded rows live in the failed section and keep their re-include control', () => {
    const onToggleExcluded = vi.fn();
    renderTab([row('j1', 'queued', { excluded: 1 })], { onToggleExcluded });
    fireEvent.click(screen.getByTestId('section-failed'));
    const btn = screen.getByRole('button', { name: /re-include/i });
    fireEvent.click(btn);
    expect(onToggleExcluded).toHaveBeenCalledWith('j1', false);
  });

  it('collapse state is user-toggleable and persists across re-renders (not reset by queue updates)', () => {
    const { rerender } = render(
      <ApplyPanel
        variant="tab"
        queue={[row('j1', 'failed')]}
        review={null}
        onStart={() => {}}
        onSubmit={() => {}}
        onLearn={() => {}}
        onRetry={() => {}}
      />
    );
    fireEvent.click(screen.getByTestId('section-failed'));
    expect(screen.getByTestId('section-failed').getAttribute('aria-expanded')).toBe('true');
    // live queue update arrives — the expanded state must survive
    rerender(
      <ApplyPanel
        variant="tab"
        queue={[row('j1', 'failed'), row('j2', 'failed')]}
        review={null}
        onStart={() => {}}
        onSubmit={() => {}}
        onLearn={() => {}}
        onRetry={() => {}}
      />
    );
    expect(screen.getByTestId('section-failed').getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Job j2')).toBeTruthy();
  });

  it('shows the first page of rows with numbered page controls beyond that', () => {
    const many = Array.from({ length: 25 }, (_, i) => row(`q${i}`, 'queued'));
    renderTab(many);
    expect(screen.getByText('Job q0')).toBeTruthy();
    expect(screen.getByText('Job q19')).toBeTruthy();
    expect(screen.queryByText('Job q20')).toBeNull();
    // Issue #263: numbered pagination, not "show more".
    expect(screen.queryByRole('button', { name: /show 20 more/i })).toBeNull();
    const nav = screen.getAllByRole('navigation')[0];
    expect(nav.textContent).toContain('1');
    expect(nav.textContent).toContain('2');
    expect(screen.getByRole('button', { name: 'Page 2' })).toBeTruthy();
  });

  it('clicking Page 2 shows rows 21-25 and marks it aria-current', () => {
    const many = Array.from({ length: 25 }, (_, i) => row(`q${i}`, 'queued'));
    renderTab(many);
    fireEvent.click(screen.getByRole('button', { name: 'Page 2' }));
    expect(screen.getByText('Job q20')).toBeTruthy();
    expect(screen.getByText('Job q24')).toBeTruthy();
    expect(screen.queryByText('Job q0')).toBeNull();
    expect(screen.getByRole('button', { name: 'Page 2' }).getAttribute('aria-current')).toBe('page');
    // Prev is disabled on the first page... after moving to page 2 it is not.
    expect(screen.getByRole('button', { name: /previous page/i }).hasAttribute('disabled')).toBe(false);
    // Next is disabled on the last page.
    expect(screen.getByRole('button', { name: /next page/i }).hasAttribute('disabled')).toBe(true);
  });

  it('Prev is disabled on page 1 and Next is disabled on the last page', () => {
    const many = Array.from({ length: 45 }, (_, i) => row(`q${i}`, 'queued'));
    renderTab(many);
    expect(screen.getByRole('button', { name: /previous page/i }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('button', { name: /next page/i }).hasAttribute('disabled')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: /next page/i }));
    expect(screen.getByText('Job q20')).toBeTruthy();
    expect(screen.getByRole('button', { name: /previous page/i }).hasAttribute('disabled')).toBe(false);
    expect(screen.getByRole('button', { name: 'Page 3' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Page 3' }));
    expect(screen.getByRole('button', { name: /next page/i }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByText('Job q44')).toBeTruthy();
  });

  it('no page controls when the section fits one page', () => {
    renderTab(Array.from({ length: 20 }, (_, i) => row(`q${i}`, 'queued')));
    expect(screen.queryByRole('navigation')).toBeNull();
  });

  it('pagination gaps: long queues show first, window and last pages', () => {
    // 300+ queued jobs (the issue's motivating scale) → 16 pages at 20/page.
    const many = Array.from({ length: 305 }, (_, i) => row(`q${i}`, 'queued'));
    renderTab(many);
    const nav = screen.getAllByRole('navigation')[0];
    expect(screen.getByRole('button', { name: 'Page 16' })).toBeTruthy();
    expect(nav.textContent).toContain('…');
    // page 1 shows the first 20 rows only
    expect(screen.getByText('Job q0')).toBeTruthy();
    expect(screen.queryByText('Job q300')).toBeNull();
  });

  it('page state survives collapse/expand of the section and re-renders', () => {
    const many = Array.from({ length: 25 }, (_, i) => row(`q${i}`, 'queued'));
    const { rerender } = render(
      <ApplyPanel
        variant="tab"
        queue={many}
        review={null}
        onStart={() => {}}
        onSubmit={() => {}}
        onLearn={() => {}}
        onRetry={() => {}}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Page 2' }));
    // collapse then expand
    fireEvent.click(screen.getByTestId('section-active'));
    expect(screen.queryByText('Job q20')).toBeNull();
    fireEvent.click(screen.getByTestId('section-active'));
    expect(screen.getByText('Job q20')).toBeTruthy();
    expect(screen.getByText('Job q24')).toBeTruthy();
    expect(screen.queryByText('Job q0')).toBeNull();
    // live queue update (new row arrives) — still on page 2
    rerender(
      <ApplyPanel
        variant="tab"
        queue={[...many, row('q999', 'queued')]}
        review={null}
        onStart={() => {}}
        onSubmit={() => {}}
        onLearn={() => {}}
        onRetry={() => {}}
      />
    );
    expect(screen.getByText('Job q20')).toBeTruthy();
    expect(screen.queryByText('Job q0')).toBeNull();
  });

  it('page state clamps when rows shrink so the view never goes blank', () => {
    const many = Array.from({ length: 45 }, (_, i) => row(`q${i}`, 'queued'));
    const { rerender } = render(
      <ApplyPanel
        variant="tab"
        queue={many}
        review={null}
        onStart={() => {}}
        onSubmit={() => {}}
        onLearn={() => {}}
        onRetry={() => {}}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /next page/i }));
    fireEvent.click(screen.getByRole('button', { name: /next page/i }));
    expect(screen.getByText('Job q44')).toBeTruthy();
    // queue drains to 25 rows: page 3 no longer exists → clamp to page 2
    rerender(
      <ApplyPanel
        variant="tab"
        queue={many.slice(0, 25)}
        review={null}
        onStart={() => {}}
        onSubmit={() => {}}
        onLearn={() => {}}
        onRetry={() => {}}
      />
    );
    expect(screen.getByText('Job q24')).toBeTruthy();
    expect(screen.queryByText('Job q44')).toBeNull();
  });

  it('per-section pages are independent', () => {
    const many = Array.from({ length: 25 }, (_, i) => row(`q${i}`, 'queued'));
    const done = Array.from({ length: 25 }, (_, i) => row(`d${i}`, 'submitted'));
    renderTab([...many, ...done]);
    // two navigations: active + completed sections each on page 1 of 2
    expect(screen.getAllByRole('navigation').length).toBe(2);
    const activeNav = screen.getByRole('navigation', { name: 'Pagination for Active' });
    fireEvent.click(within(activeNav).getByRole('button', { name: 'Page 2' }));
    // only the active section moved
    expect(screen.getByText('Job q20')).toBeTruthy();
    expect(screen.getByText('Job d0')).toBeTruthy();
    expect(screen.queryByText('Job d20')).toBeNull();
  });

  it('page size is configurable from the header and persisted via setPreference', async () => {
    const onPageSizeChange = vi.fn(() => Promise.resolve({ ok: true }));
    const many = Array.from({ length: 30 }, (_, i) => row(`q${i}`, 'queued'));
    const { rerender } = render(
      <ApplyPanel
        variant="tab"
        queue={many}
        review={null}
        onStart={() => {}}
        onSubmit={() => {}}
        onLearn={() => {}}
        onRetry={() => {}}
        pageSize={20}
        onPageSizeChange={onPageSizeChange}
      />
    );
    const sel = screen.getByLabelText(/rows per page/i) as HTMLSelectElement;
    expect(sel.value).toBe('20');
    fireEvent.change(sel, { target: { value: '25' } });
    await waitFor(() => expect(onPageSizeChange).toHaveBeenCalledWith(25));
    // App persists the choice and re-renders with the new page size.
    rerender(
      <ApplyPanel
        variant="tab"
        queue={many}
        review={null}
        onStart={() => {}}
        onSubmit={() => {}}
        onLearn={() => {}}
        onRetry={() => {}}
        pageSize={25}
        onPageSizeChange={onPageSizeChange}
      />
    );
    // 25 rows/page → 25 visible on page 1, page 2 has the rest
    expect(screen.getByText('Job q24')).toBeTruthy();
    expect(screen.queryByText('Job q25')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Page 2' }));
    expect(screen.getByText('Job q25')).toBeTruthy();
    expect(screen.getByText('Job q29')).toBeTruthy();
  });

  it('a chosen page size applies to the rows shown', async () => {
    const many = Array.from({ length: 30 }, (_, i) => row(`q${i}`, 'queued'));
    renderTab(many, { pageSize: 25 });
    expect(screen.getByText('Job q24')).toBeTruthy();
    expect(screen.queryByText('Job q25')).toBeNull();
    expect(screen.getByRole('button', { name: 'Page 2' })).toBeTruthy();
  });

  it('section header count stays rendered alongside pagination', () => {
    const many = Array.from({ length: 25 }, (_, i) => row(`q${i}`, 'queued'));
    renderTab(many);
    expect(screen.getByTestId('section-active').textContent).toContain('25');
  });

  it('failed rows surface the error as row subtext, not a floating text node', () => {
    renderTab([row('j1', 'failed', { error: 'CAPTCHA never solved' })]);
    fireEvent.click(screen.getByTestId('section-failed'));
    const sub = screen.getByText('CAPTCHA never solved');
    expect(sub.className).toContain('apply-row-subtext');
  });

  it('interview preview still renders as row subtext', () => {
    renderTab([row('j1', 'interview', { interview_preview: 'Recruiter email matched' })]);
    const sub = screen.getByText('Recruiter email matched');
    expect(sub.className).toContain('apply-row-subtext');
  });

  it('Start applying button stays wired in the tab variant', () => {
    const onStart = vi.fn();
    renderTab([row('j1', 'queued')], { onStart });
    fireEvent.click(screen.getByRole('button', { name: /start applying/i }));
    expect(onStart).toHaveBeenCalled();
  });
});
