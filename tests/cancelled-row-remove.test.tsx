// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import { ApplyPanel } from '../src/renderer/ApplyPanel';

/**
 * Regression (issue #188 contract gap): the store's removeRow() accepts BOTH
 * failed AND cancelled rows (both terminal), but ApplyPanel rendered the
 * Remove action only for state === 'failed'. A cancelled row ("Won't apply")
 * had NO action at all — it stayed in the panel forever with no way to
 * remove it, exactly the clog #188 set out to fix.
 */
afterEach(() => cleanup());

const baseRow = {
  job_id: 'jc',
  title: 'Senior Software Engineer',
  company: 'Acme',
  url: 'https://ats.example/jc',
  source: 'greenhouse',
  state: 'cancelled' as const,
  error: ''
};

function renderPanel(over: Partial<Parameters<typeof ApplyPanel>[0]> = {}) {
  return render(
    React.createElement(ApplyPanel, {
      queue: [baseRow],
      review: null,
      onStart: () => {},
      onSubmit: () => {},
      onRetry: () => {},
      onRemove: () => {},
      onLearn: () => {},
      ...over
    })
  );
}

describe('cancelled rows expose Remove like failed rows (#188)', () => {
  it('a cancelled row shows a Remove action', () => {
    renderPanel();
    expect(screen.getByTestId('remove-jc')).toBeTruthy();
  });

  it('clicking Remove calls onRemove(jobId)', () => {
    const onRemove = vi.fn();
    renderPanel({ onRemove });
    fireEvent.click(screen.getByTestId('remove-jc'));
    expect(onRemove).toHaveBeenCalledWith('jc');
  });

  it('queued and submitted rows still show no Remove action', () => {
    renderPanel({ queue: [{ ...baseRow, state: 'queued' }] });
    expect(screen.queryByTestId('remove-jc')).toBeNull();
    renderPanel({ queue: [{ ...baseRow, state: 'submitted' }] });
    expect(screen.queryByTestId('remove-jc')).toBeNull();
  });
});
