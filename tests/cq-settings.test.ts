// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanup, render, screen, waitFor, fireEvent } from '@testing-library/react';
import React from 'react';
import { SettingsStore } from '../src/main/settings-store';
import { matchFields, type EmbedFn, type MatcherField } from '../src/main/field-matcher';
import SettingsModal from '../src/renderer/SettingsModal';
import { __setApiOverride, resetApiOverrides } from './app-test-helpers';

/**
 * C.Q ("Commonly Asked Questions") settings section — 8th tab in SettingsModal.
 * User-entered question→answer pairs for fields the AI cannot infer
 * (example: "U.S. Standard Demographic Questions"). Persisted via the settings
 * store and wired into the field-matcher tier-1 lookup: a form field's question
 * text (rule + embedding match) resolves to the user's stored answer.
 *
 * Precedence: explicit profile fields > C.Q pairs > chat-learned answers.
 */

const dirs: string[] = [];
async function tmpStore(): Promise<SettingsStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-cq-test-'));
  dirs.push(dir);
  return SettingsStore.create(join(dir, 'settings.db'));
}
afterEach(() => {
  cleanup();
  resetApiOverrides();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

// ── Store round-trip ─────────────────────────────────────────────────────

describe('SettingsStore C.Q pairs', () => {
  it('saves, lists, and reloads C.Q pairs (round-trip on disk)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jobly-cq-roundtrip-'));
    dirs.push(dir);
    const dbPath = join(dir, 'settings.db');
    const s = await SettingsStore.create(dbPath);
    s.saveCqPair('U.S. Standard Demographic Questions', 'Prefer not to say');
    s.saveCqPair('Are you a veteran?', 'No');
    const fresh = await SettingsStore.create(dbPath);
    const rows = fresh.listCqPairs();
    expect(rows.map((r) => r.question)).toContain('U.S. Standard Demographic Questions');
    expect(rows.find((r) => r.question === 'Are you a veteran?')?.answer).toBe('No');
  });

  it('re-saving the same question updates the answer (no duplicate rows)', async () => {
    const s = await tmpStore();
    s.saveCqPair('Are you a veteran?', 'Yes');
    s.saveCqPair('Are you a veteran?', 'No');
    const rows = s.listCqPairs();
    expect(rows.filter((r) => r.question === 'Are you a veteran?')).toHaveLength(1);
    expect(rows[0].answer).toBe('No');
  });

  it('deletes a C.Q pair by id', async () => {
    const s = await tmpStore();
    const row = s.saveCqPair('Are you a veteran?', 'No');
    s.deleteCqPair(row.id);
    expect(s.listCqPairs()).toEqual([]);
  });

  it('ignores blank questions or answers', async () => {
    const s = await tmpStore();
    expect(() => s.saveCqPair('', 'answer')).toThrow();
    expect(() => s.saveCqPair('question', '   ')).toThrow();
    expect(s.listCqPairs()).toEqual([]);
  });

  it('lookupCqAnswer matches normalized question text and null otherwise', async () => {
    const s = await tmpStore();
    s.saveCqPair('U.S. Standard Demographic Questions', 'Prefer not to say');
    expect(s.lookupCqAnswer('u.s. standard demographic questions')).toBe('Prefer not to say');
    expect(s.lookupCqAnswer('What is your favorite color?')).toBeNull();
  });
});

// ── Field-matcher integration ────────────────────────────────────────────

function mf(partial: Partial<MatcherField> & { id: string }): MatcherField {
  return {
    label: '',
    nameAttr: null,
    ariaLabel: null,
    placeholder: null,
    type: 'text',
    ...partial
  };
}

describe('field-matcher C.Q tier', () => {
  it('matches a demographic question to the user C.Q answer source before embeddings', async () => {
    const s = await tmpStore();
    s.saveCqPair('U.S. Standard Demographic Questions', 'Prefer not to say');
    const fields = [mf({ id: 'q_demo', label: 'U.S. Standard Demographic Questions' })];
    const embed: EmbedFn = vi.fn(async () => [[1, 0], [0, 1]]);
    const result = await matchFields(fields, [], { embed, cqLookup: (q) => s.lookupCqAnswer(q) });
    expect(result.mappings['q_demo'].cqAnswer).toBe('Prefer not to say');
    expect(result.mappings['q_demo'].source).toBe('cq');
    // embeddings must never run for a C.Q-resolved field
    expect(embed).not.toHaveBeenCalled();
  });

  it('falls through to embeddings when no C.Q pair matches', async () => {
    const s = await tmpStore();
    const fields = [mf({ id: 'q_demo', label: 'U.S. Standard Demographic Questions' })];
    const embed: EmbedFn = vi.fn(async (texts: string[]) => texts.map(() => [1, 0]));
    const result = await matchFields(fields, ['first_name'], {
      embed,
      cqLookup: (q) => s.lookupCqAnswer(q)
    });
    expect(result.mappings['q_demo'].source).toBe('embedding');
    expect(embed).toHaveBeenCalled();
  });

  it('works without cqLookup (back-compat: option absent)', async () => {
    const fields = [mf({ id: 'q_demo', label: 'U.S. Standard Demographic Questions' })];
    const embed: EmbedFn = vi.fn(async (texts: string[]) => texts.map(() => [1, 0]));
    const result = await matchFields(fields, [], { embed });
    expect(result.mappings['q_demo'].source).toBe('unmatched');
    expect(result.mappings['q_demo'].cqAnswer).toBeUndefined();
  });

  it('cqLookup failures degrade gracefully (treated as no match)', async () => {
    const fields = [mf({ id: 'q_demo', label: 'U.S. Standard Demographic Questions' })];
    const embed: EmbedFn = vi.fn(async (texts: string[]) => texts.map(() => [1, 0]));
    const result = await matchFields(fields, [], {
      embed,
      cqLookup: () => {
        throw new Error('store closed');
      }
    });
    expect(result.mappings['q_demo'].source).toBe('unmatched');
  });
});

// ── Precedence: profile > C.Q > learned ──────────────────────────────────

describe('mapForm C.Q precedence', () => {
  it('profile beats C.Q, C.Q beats learned', async () => {
    const { mapForm, FormField } = await import('../src/main/field-mapping');
    void FormField;
    const profile = { email: 'ada@example.com' };
    const s = await tmpStore();
    s.saveCqPair('email address', 'from-cq@example.com');
    s.saveCqPair('Are you a veteran?', 'No');
    const fields = [
      {
        id: 'email',
        label: 'Email Address',
        nameAttr: 'email',
        type: 'email' as const,
        required: true
      },
      {
        id: 'q_vet',
        label: 'Are you a veteran?',
        nameAttr: 'q_vet',
        type: 'text' as const,
        required: false
      }
    ];
    const cqLookup = (q: string) => s.lookupCqAnswer(q);
    const learnedLookup = (q: string) => (q === 'Are you a veteran?' ? 'LEARNED' : null);
    const { mapped, unmapped } = mapForm(fields, profile, learnedLookup, cqLookup);
    const email = mapped.find((m) => m.field.id === 'email');
    expect(email?.value).toBe('ada@example.com');
    expect(email?.source).toBe('profile');
    const vet = mapped.find((m) => m.field.id === 'q_vet');
    expect(vet?.value).toBe('No'); // C.Q saved above beats the learned answer
    expect(unmapped).toHaveLength(0);
  });

  it('learned answers still apply when no C.Q pair exists', async () => {
    const { mapForm } = await import('../src/main/field-mapping');
    const s = await tmpStore();
    const fields = [
      {
        id: 'q_vet',
        label: 'Are you a veteran?',
        nameAttr: 'q_vet',
        type: 'text' as const,
        required: false
      }
    ];
    const { mapped } = mapForm(
      fields,
      {},
      () => 'LEARNED',
      (q) => s.lookupCqAnswer(q)
    );
    expect(mapped[0].value).toBe('LEARNED');
    expect(mapped[0].source).toBe('learned');
  });
});

// ── SettingsModal 8th tab ────────────────────────────────────────────────

const settingsFixture = (overrides: Record<string, unknown> = {}) => ({
  profile: { name: 'Ada', email: 'ada@example.com', phone: '', location: '' },
  answers: [],
  cqPairs: [{ id: 1, question: 'U.S. Standard Demographic Questions', answer: 'Prefer not to say' }],
  emailConfigured: false,
  email: null,
  onboardingStatus: 'completed',
  prefs: { showApplyBrowser: null, chromeProfile: null },
  ...overrides
});

describe('SettingsModal C.Q tab', () => {
  it('renders 8 tabs including "C.Q"', async () => {
    __setApiOverride({ getSettings: () => Promise.resolve(settingsFixture()) });
    render(React.createElement(SettingsModal, { open: true, onClose: () => {} }));
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Profile' })).toBeTruthy());
    for (const t of ['Resume', 'Career history', 'Answers library', 'Email access', 'Billing', 'Preferences']) {
      expect(screen.getByRole('tab', { name: t })).toBeTruthy();
    }
    expect(screen.getByRole('tab', { name: 'C.Q' })).toBeTruthy();
  });

  it('lists existing C.Q pairs with edit and delete controls', async () => {
    __setApiOverride({ getSettings: () => Promise.resolve(settingsFixture()) });
    render(React.createElement(SettingsModal, { open: true, onClose: () => {}, initialTab: 'C.Q' }));
    await waitFor(() => expect(screen.getByText('U.S. Standard Demographic Questions')).toBeTruthy());
    expect(screen.getByText('Prefer not to say')).toBeTruthy();
    expect(screen.getByRole('button', { name: /edit answer: /i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /delete c\.q pair: /i })).toBeTruthy();
  });

  it('adding a pair calls saveCqPair and reloads', async () => {
    const saveCqPair = vi.fn(() => Promise.resolve({ ok: true }));
    __setApiOverride({
      getSettings: () => Promise.resolve(settingsFixture()),
      saveCqPair
    });
    render(React.createElement(SettingsModal, { open: true, onClose: () => {}, initialTab: 'C.Q' }));
    await waitFor(() => expect(screen.getByLabelText('Question')).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Question'), {
      target: { value: 'Are you legally allowed to work in the US?' }
    });
    fireEvent.change(screen.getByLabelText('Answer'), { target: { value: 'Yes' } });
    fireEvent.click(screen.getByRole('button', { name: /save c\.q pair/i }));
    await waitFor(() =>
      expect(saveCqPair).toHaveBeenCalledWith(
        'Are you legally allowed to work in the US?',
        'Yes'
      )
    );
  });

  it('deleting a pair calls deleteCqPair', async () => {
    const deleteCqPair = vi.fn(() => Promise.resolve({ ok: true }));
    __setApiOverride({
      getSettings: () => Promise.resolve(settingsFixture()),
      deleteCqPair
    });
    render(React.createElement(SettingsModal, { open: true, onClose: () => {}, initialTab: 'C.Q' }));
    await waitFor(() => expect(screen.getByRole('button', { name: /delete c\.q pair: /i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /delete c\.q pair: /i }));
    await waitFor(() => expect(deleteCqPair).toHaveBeenCalledWith(1));
  });
});
