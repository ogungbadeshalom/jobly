import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, cleanup } from '@testing-library/react';
import React from 'react';
import { ProfilePicker } from '../src/renderer/ProfilePicker';
import { ApplyPanel } from '../src/renderer/ApplyPanel';

/**
 * Issue #153 Phase 4 — the profile picker (one dropdown + create + delete)
 * and its minimal ApplyPanel wiring. The panel keeps rendering without the
 * picker when the new props are absent (backward compat).
 */

const profile = (id: string, name: string, source = 'prior-run') => ({
  id,
  name,
  createdAt: '2026-12-14T00:00:00Z',
  lastUsedAt: '2026-12-14T00:00:00Z',
  source,
  userDataDir: `C:\\ud\\${id}`
});

const mockJobly = (profiles: ReturnType<typeof profile>[] = []) => {
  const store = [...profiles];
  (window as unknown as { jobly: unknown }).jobly = {
    listProfiles: vi.fn(() => Promise.resolve(store)),
    createProfile: vi.fn((name: string, seed: boolean) => {
      const rec = profile(name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), name);
      store.push(rec);
      return Promise.resolve({ ok: true, profile: rec });
    }),
    deleteProfile: vi.fn((id: string) => {
      const idx = store.findIndex((p) => p.id === id);
      if (idx !== -1) store.splice(idx, 1);
      return Promise.resolve({ ok: true });
    }),
    getLastUsedProfile: vi.fn(() => Promise.resolve({ profileId: null, session: null }))
  };
};

beforeEach(() => {
  mockJobly();
});

afterEach(() => {
  cleanup();
});

describe('ProfilePicker', () => {
  it('renders the default option plus named profiles', async () => {
    mockJobly([profile('work', 'Work'), profile('side', 'Side')]);
    render(<ProfilePicker value="default" onChange={() => {}} />);
    await waitFor(() => expect(screen.getAllByText(/Work/).length).toBeGreaterThan(0));
    const select = screen.getByRole('combobox') as HTMLSelectElement;
    expect(select.options.length).toBe(3);
    expect(select.options[0].value).toBe('default');
  });

  it('creates a profile via the create button and refreshes', async () => {
    const onChange = vi.fn();
    render(<ProfilePicker value="default" onChange={onChange} />);
    const input = await screen.findByPlaceholderText('New profile name');
    fireEvent.change(input, { target: { value: 'Campaigns' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => {
      const select = screen.getByRole('combobox') as HTMLSelectElement;
      expect(Array.from(select.options).some((o) => o.value === 'campaigns')).toBe(true);
    });
  });

  it('delete is disabled for the default profile, enabled for a named one', async () => {
    mockJobly([profile('work', 'Work')]);
    const { rerender } = render(<ProfilePicker value="default" onChange={() => {}} />);
    const del = await screen.findByRole('button', { name: 'Delete' });
    expect(del.hasAttribute('disabled')).toBe(true);
    rerender(<ProfilePicker value="work" onChange={() => {}} />);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Delete' }).hasAttribute('disabled')).toBe(false)
    );
  });

  it('changing the dropdown calls onChange with the profile id', async () => {
    mockJobly([profile('work', 'Work')]);
    const onChange = vi.fn();
    render(<ProfilePicker value="default" onChange={onChange} />);
    await waitFor(() => expect(screen.getByRole('combobox')).toBeDefined());
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'work' } });
    expect(onChange).toHaveBeenCalledWith('work');
  });
});

describe('ApplyPanel — profile picker wiring', () => {
  const QUEUE_ROW = {
    job_id: 'j1',
    title: 'Senior Software Engineer',
    company: 'Acme',
    url: 'https://ats.example/j1',
    source: 'greenhouse',
    state: 'queued' as const,
    error: ''
  };
  const baseProps = {
    queue: [QUEUE_ROW],
    review: null,
    onStart: () => {},
    onSubmit: () => {},
    onRetry: () => {},
    onLearn: () => {}
  } as unknown as Parameters<typeof ApplyPanel>[0];

  it('does not render the picker when onProfileChange is absent (backward compat)', () => {
    const { container } = render(<ApplyPanel {...baseProps} />);
    expect(container.querySelector('[data-testid="profile-picker"]')).toBeNull();
  });

  it('renders the picker when wired', async () => {
    render(<ApplyPanel {...baseProps} profileId="default" onProfileChange={() => {}} />);
    await screen.findByTestId('profile-picker');
  });
});
