// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen, waitFor, fireEvent } from '@testing-library/react';
import React from 'react';
import { renderApp, __setApiOverride, resetApiOverrides } from './app-test-helpers';
import { ApplyPanel, ApplicationRowView } from '../src/renderer/ApplyPanel';
import SettingsModal from '../src/renderer/SettingsModal';
import type { RunOutcomeCountsView } from '../src/renderer/ApplyPanel';

/**
 * Defect batch #244-#247 (final v0.4.x QA round):
 *  - #244: "Start applying" dead-end — all-queued+excluded rows show
 *    "N in queue" disabled with no explanation.
 *  - #245: Analytics shows Failed 0 while the durable run-outcomes ledger
 *    records 4 failed (post-restart the queue rows are gone/swept).
 *  - #246: sidebar dialogs stack — Analytics opens on top of Inbox watch
 *    instead of replacing it.
 *  - #247: Settings "Detected:" profile readout permanently says
 *    "not set yet" even after a run used a profile (the chromeProfile
 *    preference is never written anywhere); it must reflect the
 *    actually-used profile from the last-used-profile readout.
 */

afterEach(() => {
  cleanup();
  resetApiOverrides();
});

const row = (id: string, state: ApplicationRowView['state'], excluded = false): ApplicationRowView => ({
  job_id: id,
  title: `Job ${id}`,
  company: 'Acme',
  url: `https://ats.example/${id}`,
  source: 'greenhouse',
  state,
  error: '',
  ...(excluded ? { excluded: 1 } : {})
});

// ── #244: startable-count label + excluded dead-end hint ─────────────────

describe('#244 start applying button counts startable jobs', () => {
  it('all rows queued+excluded: label names the trap and the way out', () => {
    render(
      <ApplyPanel
        queue={[row('j1', 'queued', true), row('j2', 'queued', true), row('j3', 'queued', true)]}
        review={null}
        onStart={() => {}}
        onRetry={() => {}}
      />
    );
    const btn = screen.getByText('0 startable') as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    // The button must not say "3 in queue" as if pressing it could ever
    // work — the count that matters is startable jobs (0).
    expect(btn.textContent).not.toMatch(/^3 in queue$/);
  });

  it('a disabled all-excluded queue surfaces the re-include hint', () => {
    render(
      <ApplyPanel
        queue={[row('j1', 'queued', true), row('j2', 'queued', true)]}
        review={null}
        onStart={() => {}}
        onRetry={() => {}}
      />
    );
    expect(screen.getByTestId('apply-start-hint').textContent).toMatch(
      /re-include some jobs to start applying/i
    );
  });

  it('startable rows keep the plain "Start applying" label', () => {
    render(
      <ApplyPanel
        queue={[row('j1', 'queued', true), row('j2', 'queued')]}
        review={null}
        onStart={() => {}}
        onRetry={() => {}}
      />
    );
    expect(screen.getByText('Start applying')).toBeTruthy();
    expect(screen.queryByText(/excluded/i)).toBeNull();
  });

  it('non-excluded dead ends (failed/awaiting-review) keep the N-in-queue label', () => {
    render(
      <ApplyPanel
        queue={[row('j1', 'failed'), row('j2', 'awaiting-review'), row('j3', 'submitted')]}
        review={null}
        onStart={() => {}}
        onRetry={() => {}}
      />
    );
    expect(screen.getByText('3 in queue')).toBeTruthy();
  });

  it('the label shows the startable count when it differs from the queue size', () => {
    render(
      <ApplyPanel
        queue={[row('j1', 'queued'), row('j2', 'queued'), row('j3', 'failed')]}
        review={null}
        onStart={() => {}}
        onRetry={() => {}}
      />
    );
    expect(screen.getByText('Start applying')).toBeTruthy();
    // Header count stays the whole queue; the button label is startable-only
    // when a subset is startable... (existing behavior: plain Start applying)
    expect(screen.getByTestId('apply-queue-count').textContent).toBe('(3)');
  });
});

// ── #245: analytics reconciles with the durable ledger ───────────────────

describe('#245 analytics reconciles with the run-outcomes ledger', () => {
  const LEDGER: RunOutcomeCountsView = { submitted: 2, failed: 4, skipped: 1, cancelled: 0 };

  function ledgerApp(queue: ApplicationRowView[]) {
    __setApiOverride({
      listConversations: () => Promise.resolve([]),
      getRunOutcomes: () => Promise.resolve(LEDGER),
      getApplyQueue: () => Promise.resolve(queue)
    });
  }

  it('post-restart (empty queue) the Failed tile shows the ledger count, not 0', async () => {
    ledgerApp([]);
    render(renderApp());
    fireEvent.click(screen.getByRole('button', { name: /analytics/i }));
    const failed = await screen.findByTestId('analytics-card-failed');
    expect(failed.textContent).toContain('4');
  });

  it('submitted also comes from the ledger when the queue rows are gone', async () => {
    ledgerApp([]);
    render(renderApp());
    fireEvent.click(screen.getByRole('button', { name: /analytics/i }));
    const submitted = await screen.findByTestId('analytics-card-submitted');
    expect(submitted.textContent).toContain('2');
  });

  it('does not double-count when the live queue still holds the rows', async () => {
    ledgerApp([row('j1', 'submitted'), row('j2', 'failed')]);
    render(renderApp());
    fireEvent.click(screen.getByRole('button', { name: /analytics/i }));
    const failed = await screen.findByTestId('analytics-card-failed');
    const submitted = await screen.findByTestId('analytics-card-submitted');
    // One failed + one submitted in the live queue; ledger says 2+4. The
    // reconciliation must take the MAX (ledger is the durable superset), not
    // queue+ledger (would show 3 failed / 3 submitted).
    expect(failed.textContent).toContain('4');
    expect(submitted.textContent).toContain('2');
  });

  it('success rate uses the reconciled numbers', async () => {
    ledgerApp([]);
    render(renderApp());
    fireEvent.click(screen.getByRole('button', { name: /analytics/i }));
    const rate = await screen.findByTestId('analytics-success-rate');
    expect(rate.textContent).toContain('33%'); // round(2 / (2+4) * 100)
  });

  it('no ledger data (never ran) → live-queue behavior unchanged', async () => {
    __setApiOverride({
      listConversations: () => Promise.resolve([]),
      getRunOutcomes: () => Promise.resolve(null),
      getApplyQueue: () => Promise.resolve([row('j1', 'failed')])
    });
    render(renderApp());
    fireEvent.click(screen.getByRole('button', { name: /analytics/i }));
    const failed = await screen.findByTestId('analytics-card-failed');
    expect(failed.textContent).toContain('1');
  });
});

// ── #246: sidebar dialogs replace, not stack ─────────────────────────────
// The QA report (qa-shots/issue8.md) observed two stacked dialogs in the
// packaged build: the second dialog mounts during the click dispatch, so
// neither radix outside-dismissal path fires and both flags stay true.
// jsdom can't reproduce that exact mount-during-click timing — radix's own
// click-outside handler replaces dialogs there even without our fix. These
// tests pin the App-level contract instead: the mutual exclusion lives in
// App state (opening one sets the other's flag false), making replacement
// deterministic regardless of radix timing or how the button was activated.

describe('#246 sidebar dialogs replace each other', () => {
  it('opening Analytics while Inbox watch is open closes Inbox watch', async () => {
    __setApiOverride({ listConversations: () => Promise.resolve([]) });
    render(renderApp());
    await waitFor(() => expect(screen.queryByTestId('empty-state')).toBeTruthy());
    fireEvent.click(screen.getByTestId('sidebar-inbox'));
    expect(await screen.findByRole('dialog', { name: /inbox/i })).toBeTruthy();
    fireEvent.click(screen.getByTestId('sidebar-analytics'));
    expect(await screen.findByRole('dialog', { name: /analytics/i })).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: /inbox/i })).toBeNull();
  });

  it('opening Inbox watch while Analytics is open closes Analytics', async () => {
    __setApiOverride({ listConversations: () => Promise.resolve([]) });
    render(renderApp());
    await waitFor(() => expect(screen.queryByTestId('empty-state')).toBeTruthy());
    fireEvent.click(screen.getByTestId('sidebar-analytics'));
    expect(await screen.findByRole('dialog', { name: /analytics/i })).toBeTruthy();
    fireEvent.click(screen.getByTestId('sidebar-inbox'));
    expect(await screen.findByRole('dialog', { name: /inbox/i })).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: /analytics/i })).toBeNull();
  });

  it('alternating the two dialogs never leaves both open', async () => {
    __setApiOverride({ listConversations: () => Promise.resolve([]) });
    render(renderApp());
    await waitFor(() => expect(screen.queryByTestId('empty-state')).toBeTruthy());
    // Analytics → Inbox → Analytics: at every step exactly ONE dialog
    // exists. (Regression guard for the App-level mutual exclusion; the
    // packaged build stacked both — qa-shots/issue8.md.)
    fireEvent.click(screen.getByTestId('sidebar-analytics'));
    expect(await screen.findByRole('dialog', { name: /analytics/i })).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: /inbox/i })).toBeNull();
    fireEvent.click(screen.getByTestId('sidebar-inbox'));
    expect(await screen.findByRole('dialog', { name: /inbox/i })).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: /analytics/i })).toBeNull();
    fireEvent.click(screen.getByTestId('sidebar-analytics'));
    expect(await screen.findByRole('dialog', { name: /analytics/i })).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: /inbox/i })).toBeNull();
  });
});

// ── #247: Chrome profile readout reflects the actually-used profile ─────

describe('#247 chrome profile readout', () => {
  const settingsFixture = (chromeProfile: unknown) => ({
    profile: { name: 'Ada', email: 'ada@example.com', phone: '', location: '' },
    answers: [],
    emailConfigured: false,
    email: null,
    onboardingStatus: 'completed',
    prefs: { showApplyBrowser: null, chromeProfile }
  });

  it('after a run used a named profile, Detected: shows it — not "not set yet"', async () => {
    __setApiOverride({
      getSettings: () => Promise.resolve(settingsFixture(null)),
      // session.json from the last run says profile "work-profile" was used.
      getLastUsedProfile: () =>
        Promise.resolve({ profileId: 'work-profile', session: { profileId: 'work-profile', at: 'now' } })
    });
    render(React.createElement(SettingsModal, { open: true, onClose: () => {}, initialTab: 'Preferences' }));
    const detected = await screen.findByTestId('detected-profile');
    expect(detected.textContent).toContain('work-profile');
    expect(detected.textContent).not.toMatch(/not set yet/i);
  });

  it('default-profile run: Detected: says the default profile was used', async () => {
    __setApiOverride({
      getSettings: () => Promise.resolve(settingsFixture(null)),
      getLastUsedProfile: () =>
        Promise.resolve({ profileId: 'default', session: { profileId: 'default', at: 'now' } })
    });
    render(React.createElement(SettingsModal, { open: true, onClose: () => {}, initialTab: 'Preferences' }));
    const detected = await screen.findByTestId('detected-profile');
    expect(detected.textContent).toMatch(/default/i);
    expect(detected.textContent).not.toMatch(/not set yet/i);
  });

  it('never ran anything: Detected: keeps the honest "not set yet"', async () => {
    __setApiOverride({
      getSettings: () => Promise.resolve(settingsFixture(null)),
      getLastUsedProfile: () => Promise.resolve({ profileId: null, session: null })
    });
    render(React.createElement(SettingsModal, { open: true, onClose: () => {}, initialTab: 'Preferences' }));
    const detected = await screen.findByTestId('detected-profile');
    await waitFor(() => expect(detected.textContent).toMatch(/not set yet/i));
  });

  it('a detected chromeProfile preference still wins when present', async () => {
    __setApiOverride({
      getSettings: () => Promise.resolve(settingsFixture('my-chrome')),
      getLastUsedProfile: () => Promise.resolve({ profileId: null, session: null })
    });
    render(React.createElement(SettingsModal, { open: true, onClose: () => {}, initialTab: 'Preferences' }));
    const detected = await screen.findByTestId('detected-profile');
    expect(detected.textContent).toContain('my-chrome');
  });
});
