// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import React from 'react';
import { ProfilePicker } from '../src/renderer/SettingsModal';
import { __setApiOverride, resetApiOverrides } from './app-test-helpers';

/**
 * Issue #153 Phase 4/5 — Chrome profile picker UI.
 *
 * Contract: list named profiles, select one (persists applyProfileId),
 * create-new (optional seed), delete, and show which profile the last run
 * used. One dropdown + create row + per-item delete.
 */

const profilesFixture = [
  { id: 'pabc', name: 'LinkedIn campaigns', lastUsedAt: 1 },
  { id: 'pdef', name: 'Greenhouse', lastUsedAt: 2 }
];

beforeEach(() => resetApiOverrides());
afterEach(() => cleanup());

describe('ProfilePicker (#153)', () => {
  it('lists named profiles plus the implicit default', async () => {
    __setApiOverride({
      listProfiles: () => Promise.resolve({ profiles: profilesFixture }),
      getPreference: () => Promise.resolve(null),
      lastRunProfile: () => Promise.resolve({ profileId: 'default' })
    });
    render(React.createElement(ProfilePicker));
    const select = await screen.findByLabelText(/profile for applications/i) as HTMLSelectElement;
    await waitFor(() => expect(select.options.length).toBe(3));
    expect(select.options[0].textContent).toContain('Default');
    expect(select.options[1].textContent).toBe('LinkedIn campaigns');
    expect(select.options[2].textContent).toBe('Greenhouse');
    expect(select.value).toBe('default');
  });

  it('selecting a profile persists applyProfileId', async () => {
    const setPreference = vi.fn(() => Promise.resolve({ ok: true }));
    __setApiOverride({
      listProfiles: () => Promise.resolve({ profiles: profilesFixture }),
      getPreference: () => Promise.resolve(null),
      lastRunProfile: () => Promise.resolve({ profileId: 'default' }),
      setPreference
    });
    render(React.createElement(ProfilePicker));
    const select = await screen.findByLabelText(/profile for applications/i);
    fireEvent.change(select, { target: { value: 'pabc' } });
    await waitFor(() => expect(setPreference).toHaveBeenCalledWith('applyProfileId', 'pabc'));
  });

  it('creates a profile with seed flag and selects it', async () => {
    const createProfile = vi.fn(() =>
      Promise.resolve({ ok: true, profile: { id: 'pnew', name: 'New one' } })
    );
    const setPreference = vi.fn(() => Promise.resolve({ ok: true }));
    __setApiOverride({
      listProfiles: () => Promise.resolve({ profiles: profilesFixture }),
      getPreference: () => Promise.resolve('default'),
      lastRunProfile: () => Promise.resolve({ profileId: 'default' }),
      createProfile,
      setPreference
    });
    render(React.createElement(ProfilePicker));
    const nameInput = await screen.findByTestId('profile-new-name');
    fireEvent.change(nameInput, { target: { value: 'New one' } });
    fireEvent.click(screen.getByTestId('profile-seed'));
    fireEvent.click(screen.getByTestId('profile-create'));
    await waitFor(() =>
      expect(createProfile).toHaveBeenCalledWith('New one', true)
    );
    await waitFor(() =>
      expect(setPreference).toHaveBeenCalledWith('applyProfileId', 'pnew')
    );
  });

  it('deletes a non-default profile and falls back to default', async () => {
    const deleteProfile = vi.fn(() => Promise.resolve({ ok: true }));
    const setPreference = vi.fn(() => Promise.resolve({ ok: true }));
    __setApiOverride({
      listProfiles: () => Promise.resolve({ profiles: profilesFixture }),
      getPreference: () => Promise.resolve('pabc'),
      lastRunProfile: () => Promise.resolve({ profileId: 'pabc' }),
      deleteProfile,
      setPreference
    });
    render(React.createElement(ProfilePicker));
    const del = await screen.findByTestId('profile-delete');
    fireEvent.click(del);
    await waitFor(() => expect(deleteProfile).toHaveBeenCalledWith('pabc'));
    await waitFor(() =>
      expect(setPreference).toHaveBeenCalledWith('applyProfileId', 'default')
    );
  });

  it('shows the profile the last run used', async () => {
    __setApiOverride({
      listProfiles: () => Promise.resolve({ profiles: profilesFixture }),
      getPreference: () => Promise.resolve('pdef'),
      lastRunProfile: () => Promise.resolve({ profileId: 'pdef' })
    });
    render(React.createElement(ProfilePicker));
    await waitFor(() =>
      expect(screen.getByText(/Last run used: Greenhouse/)).toBeTruthy()
    );
  });

  it('surfaces a create error', async () => {
    const createProfile = vi.fn(() => Promise.resolve({ ok: false, error: 'profile "x" already exists' }));
    __setApiOverride({
      listProfiles: () => Promise.resolve({ profiles: [] }),
      getPreference: () => Promise.resolve('default'),
      lastRunProfile: () => Promise.resolve({ profileId: 'default' }),
      createProfile
    });
    render(React.createElement(ProfilePicker));
    const nameInput = await screen.findByTestId('profile-new-name');
    fireEvent.change(nameInput, { target: { value: 'x' } });
    fireEvent.click(screen.getByTestId('profile-create'));
    await waitFor(() => expect(screen.getByText(/already exists/)).toBeTruthy());
  });
});
