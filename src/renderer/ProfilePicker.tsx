// Issue #153 Phase 4 — profile picker for the applications panel.
// One dropdown + one button (issue spec: minimal surface): pick the named
// Chrome profile the apply agent uses, create a new one (optionally seeded
// with the user's current logins), delete the selected one. Lives beside the
// "Start applying" control — the campaign-level place where a browser
// profile choice belongs.
import React, { useEffect, useState } from 'react';

export interface ProfileRecordView {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string;
  source: 'user-snapshot' | 'fresh' | 'prior-run';
  userDataDir: string;
}

export const DEFAULT_PROFILE_ID = 'default';

interface Props {
  /** Selected profile id + change callback (undefined/'default' = legacy). */
  value: string;
  onChange: (id: string) => void;
  /** Called right before apply starts — App passes startApply with profile. */
  disabled?: boolean;
}

export function ProfilePicker({ value, onChange, disabled }: Props): React.ReactElement {
  const [profiles, setProfiles] = useState<ProfileRecordView[]>([]);
  const [newName, setNewName] = useState('');
  const [seedFromLogins, setSeedFromLogins] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const refresh = async () => {
    try {
      setProfiles((await window.jobly.listProfiles()) as ProfileRecordView[]);
    } catch {
      // registry unavailable (old preload/main) — picker shows default only
    }
  };

  useEffect(() => {
    void refresh();
  }, []);

  const create = async () => {
    if (!newName.trim()) return;
    setCreating(true);
    setError(null);
    try {
      const res = (await window.jobly.createProfile(newName.trim(), seedFromLogins)) as {
        ok: boolean;
        error?: string;
      };
      if (!res.ok) setError(res.error ?? 'could not create profile');
      else {
        setNewName('');
        await refresh();
      }
    } finally {
      setCreating(false);
    }
  };

  const remove = async () => {
    if (value === DEFAULT_PROFILE_ID) return;
    setError(null);
    const res = (await window.jobly.deleteProfile(value)) as { ok: boolean; error?: string };
    if (!res.ok) setError(res.error ?? 'could not delete profile');
    else {
      onChange(DEFAULT_PROFILE_ID);
      await refresh();
    }
  };

  return (
    <div className="profile-picker" data-testid="profile-picker">
      <label className="profile-picker-label" htmlFor="profile-picker-select">
        Browser profile
      </label>
      <select
        id="profile-picker-select"
        className="profile-picker-select"
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value={DEFAULT_PROFILE_ID}>Default (fresh snapshot each run)</option>
        {profiles.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
            {p.source === 'prior-run' ? ' (logged in)' : ''}
          </option>
        ))}
      </select>
      <button
        type="button"
        className="profile-picker-delete"
        onClick={remove}
        disabled={disabled || value === DEFAULT_PROFILE_ID}
        title={value === DEFAULT_PROFILE_ID ? 'The default profile cannot be deleted' : 'Delete this profile'}
      >
        Delete
      </button>

      <div className="profile-picker-new">
        <input
          type="text"
          className="profile-picker-name"
          placeholder="New profile name"
          value={newName}
          disabled={disabled || creating}
          onChange={(e) => setNewName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void create();
          }}
        />
        <label className="profile-picker-seed">
          <input
            type="checkbox"
            checked={seedFromLogins}
            disabled={disabled || creating}
            onChange={(e) => setSeedFromLogins(e.target.checked)}
          />
          start with my current logins
        </label>
        <button
          type="button"
          className="profile-picker-create"
          onClick={create}
          disabled={disabled || creating || !newName.trim()}
        >
          Create
        </button>
      </div>
      {error && <span className="profile-picker-error" role="alert">{error}</span>}
    </div>
  );
}
