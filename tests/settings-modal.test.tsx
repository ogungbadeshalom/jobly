import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor, fireEvent, cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';
import React from 'react';
import SettingsModal from '../src/renderer/SettingsModal';
import OnboardingWizard from '../src/renderer/OnboardingWizard';
import { __setApiOverride, resetApiOverrides } from './app-test-helpers';

const profile = { name: 'Ada Lovelace', email: 'ada@example.com', phone: '555', location: 'London' };

function settingsFixture(overrides: Record<string, unknown> = {}) {
  return {
    profile,
    answers: [
      { id: 1, question: 'Are you authorized to work in the US?', normalized: 'are you authorized to work in the us', answer: 'Yes' }
    ],
    emailConfigured: true,
    email: { host: 'imap.gmail.com', port: 993, user: 'ada@example.com', hasPassword: true },
    onboardingStatus: 'completed',
    prefs: { showApplyBrowser: null, chromeProfile: null },
    ...overrides
  };
}

beforeEach(() => resetApiOverrides());
afterEach(() => cleanup());

function typeInto(el: Element, value: string): void {
  fireEvent.change(el, { target: { value } });
}

describe('SettingsModal', () => {
  it('renders 7 tabs', async () => {
    __setApiOverride({ getSettings: () => Promise.resolve(settingsFixture()) });
    render(React.createElement(SettingsModal, { open: true, onClose: () => {} }));
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Profile' })).toBeTruthy());
    for (const t of ['Resume', 'Career history', 'Answers library', 'Email access', 'Billing', 'Preferences']) {
      expect(screen.getByRole('tab', { name: t })).toBeTruthy();
    }
  });

  it('Profile tab shows prefilled fields from settings and saves edits', async () => {
    const setProfile = vi.fn(() => Promise.resolve({ ok: true }));
    __setApiOverride({
      getSettings: () => Promise.resolve(settingsFixture()),
      setProfile
    });
    render(React.createElement(SettingsModal, { open: true, onClose: () => {} }));
    const nameInput = await screen.findByLabelText('Full name');
    expect((nameInput as HTMLInputElement).value).toBe('Ada Lovelace');
    typeInto(nameInput, 'Ada L');
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await waitFor(() => expect(setProfile).toHaveBeenCalled());
    expect(setProfile.mock.calls[0][0]).toMatchObject({ name: 'Ada L' });
  });

  it('Answers library lists answers and deletes one', async () => {
    const deleteAnswer = vi.fn(() => Promise.resolve({ ok: true }));
    __setApiOverride({
      getSettings: () => Promise.resolve(settingsFixture()),
      deleteSettingsAnswer: deleteAnswer
    });
    render(React.createElement(SettingsModal, { open: true, onClose: () => {} }));
    await screen.findByRole('tab', { name: 'Answers library' });
    fireEvent.click(screen.getByRole('tab', { name: 'Answers library' }));
    expect(await screen.findByText('Are you authorized to work in the US?')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /delete answer/i }));
    await waitFor(() => expect(deleteAnswer).toHaveBeenCalledWith(1));
  });

  it('Email access tab shows IMAP config form and provider guides', async () => {
    __setApiOverride({ getSettings: () => Promise.resolve(settingsFixture()) });
    render(React.createElement(SettingsModal, { open: true, onClose: () => {} }));
    await screen.findByRole('tab', { name: 'Email access' });
    fireEvent.click(screen.getByRole('tab', { name: 'Email access' }));
    expect(screen.getByLabelText('IMAP host')).toBeTruthy();
    expect(screen.getByLabelText(/IMAP port/i)).toBeTruthy();
    expect(screen.getAllByText(/Gmail/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/app password/i).length).toBeGreaterThan(0);
  });

  it('Billing tab shows coming-soon stub with license input + credits display', async () => {
    __setApiOverride({
      getSettings: () => Promise.resolve(settingsFixture()),
      // v1.0 licensing: the license block is real now — the fake must provide
      // the status readout (the "coming soon" hint remains on credits only).
      licenseStatus: () =>
        Promise.resolve({ gateEnabled: false, activated: false, license: null, trial: null, publicKeyConfigured: true })
    });
    render(React.createElement(SettingsModal, { open: true, onClose: () => {} }));
    await screen.findByRole('tab', { name: 'Billing' });
    fireEvent.click(screen.getByRole('tab', { name: 'Billing' }));
    expect(screen.getAllByText(/coming soon/i).length).toBeGreaterThan(0);
    expect(screen.getByLabelText(/license key/i)).toBeTruthy();
    expect(screen.getAllByText(/credits/i).length).toBeGreaterThan(0);
  });

  it('Preferences tab has apply-browser toggle and data reset', async () => {
    const setPreference = vi.fn(() => Promise.resolve({ ok: true }));
    __setApiOverride({
      getSettings: () => Promise.resolve(settingsFixture()),
      setPreference
    });
    render(React.createElement(SettingsModal, { open: true, onClose: () => {} }));
    await screen.findByRole('tab', { name: 'Preferences' });
    fireEvent.click(screen.getByRole('tab', { name: 'Preferences' }));
    const toggle = await screen.findByLabelText(/show apply browser/i);
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(setPreference).toHaveBeenCalledWith('showApplyBrowser', expect.anything())
    );
    expect(screen.getByRole('button', { name: /reset all data/i })).toBeTruthy();
  });

  it('issue #150: apply-browser toggle defaults ON when the pref is unset', async () => {
    __setApiOverride({ getSettings: () => Promise.resolve(settingsFixture()) });
    render(React.createElement(SettingsModal, { open: true, onClose: () => {} }));
    await screen.findByRole('tab', { name: 'Preferences' });
    fireEvent.click(screen.getByRole('tab', { name: 'Preferences' }));
    const toggle = await screen.findByLabelText(/show apply browser/i) as HTMLInputElement;
    await waitFor(() => expect(toggle.checked).toBe(true));
  });

  it('issue #150: toggling from default ON writes false, not true', async () => {
    const setPreference = vi.fn(() => Promise.resolve({ ok: true }));
    __setApiOverride({
      getSettings: () => Promise.resolve(settingsFixture()),
      setPreference
    });
    render(React.createElement(SettingsModal, { open: true, onClose: () => {} }));
    await screen.findByRole('tab', { name: 'Preferences' });
    fireEvent.click(screen.getByRole('tab', { name: 'Preferences' }));
    const toggle = await screen.findByLabelText(/show apply browser/i);
    await waitFor(() => expect((toggle as HTMLInputElement).checked).toBe(true));
    fireEvent.click(toggle);
    await waitFor(() => expect(setPreference).toHaveBeenCalledWith('showApplyBrowser', false));
  });

  it('issue #167: IMAP test success shows a persistent "Connection OK" result', async () => {
    __setApiOverride({
      getSettings: () => Promise.resolve(settingsFixture()),
      emailTestConnection: () => Promise.resolve({ ok: true })
    });
    render(React.createElement(SettingsModal, { open: true, onClose: () => {} }));
    await screen.findByRole('tab', { name: 'Email access' });
    fireEvent.click(screen.getByRole('tab', { name: 'Email access' }));
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));
    expect(screen.getByText('Testing connection…')).toBeTruthy();
    const result = await screen.findByTestId('imap-test-result');
    await waitFor(() => expect(result.textContent).toBe('Connection OK'));
  });

  it('issue #167: IMAP test failure shows the error inline (kept visible)', async () => {
    __setApiOverride({
      getSettings: () => Promise.resolve(settingsFixture()),
      emailTestConnection: () => Promise.resolve({ ok: false, error: 'Invalid credentials' })
    });
    render(React.createElement(SettingsModal, { open: true, onClose: () => {} }));
    await screen.findByRole('tab', { name: 'Email access' });
    fireEvent.click(screen.getByRole('tab', { name: 'Email access' }));
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));
    const result = await screen.findByTestId('imap-test-result');
    await waitFor(() => expect(result.textContent).toContain('Invalid credentials'));
    // Result stays visible well past the 2.5s save-flash window — no auto-clear.
    expect(result.textContent).toContain('Connection failed');
  });

  it('issue #235: shows the classified fixable error, never the raw internal string', async () => {
    __setApiOverride({
      getSettings: () => Promise.resolve(settingsFixture()),
      emailTestConnection: () =>
        Promise.resolve({
          ok: false,
          error: 'Login failed — the server rejected this address or app password. Check both, then save and test again.',
          detail: '[AUTHENTICATIONFAILED] Invalid credentials (failure)'
        })
    });
    render(React.createElement(SettingsModal, { open: true, onClose: () => {} }));
    await screen.findByRole('tab', { name: 'Email access' });
    fireEvent.click(screen.getByRole('tab', { name: 'Email access' }));
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));
    const result = await screen.findByTestId('imap-test-result');
    await waitFor(() => expect(result.textContent).toContain('Login failed'));
    expect(result.textContent).toContain('app password');
    expect(result.textContent).not.toContain('AUTHENTICATIONFAILED');
    expect(result.textContent).not.toContain('Command failed');
  });

  it('issue #167: IMAP test rejection (IPC throw) shows an error instead of staying silent', async () => {
    __setApiOverride({
      getSettings: () => Promise.resolve(settingsFixture()),
      emailTestConnection: () => Promise.reject(new Error('main process gone'))
    });
    render(React.createElement(SettingsModal, { open: true, onClose: () => {} }));
    await screen.findByRole('tab', { name: 'Email access' });
    fireEvent.click(screen.getByRole('tab', { name: 'Email access' }));
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));
    const result = await screen.findByTestId('imap-test-result');
    await waitFor(() => expect(result.textContent).toContain('main process gone'));
    // Button re-enables after a failure so the user can retry
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Test connection' }) as HTMLButtonElement).disabled).toBe(false)
    );
  });

  it('issue #157: Preferences tab shows memory gateway URL, toggle, and status line', async () => {
    const setPreference = vi.fn(() => Promise.resolve({ ok: true }));
    __setApiOverride({
      getSettings: () =>
        Promise.resolve(
          settingsFixture({
            prefs: { showApplyBrowser: null, chromeProfile: null, memoryGatewayUrl: 'http://vps:8005', memoryEnabled: true }
          })
        ),
      setPreference,
      getMemoryStatus: () =>
        Promise.resolve({ enabled: true, url: 'http://vps:8005', lastSyncOk: true, lastSyncAt: '2026-12-15T00:00:00Z', localCount: 0 })
    });
    render(React.createElement(SettingsModal, { open: true, onClose: () => {} }));
    await screen.findByRole('tab', { name: 'Preferences' });
    fireEvent.click(screen.getByRole('tab', { name: 'Preferences' }));
    const urlInput = await screen.findByTestId('memory-url') as HTMLInputElement;
    expect(urlInput.value).toBe('http://vps:8005');
    const toggle = screen.getByTestId('memory-enabled') as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    await waitFor(() => expect(screen.getByTestId('memory-status').textContent).toMatch(/last sync OK/i));
    // Saving writes the memoryGatewayUrl preference.
    fireEvent.click(screen.getByRole('button', { name: /save memory url/i }));
    await waitFor(() => expect(setPreference).toHaveBeenCalledWith('memoryGatewayUrl', 'http://vps:8005'));
  });

  it('issue #157: memory status surfaces gateway failure with local fallback count', async () => {
    __setApiOverride({
      getSettings: () =>
        Promise.resolve(
          settingsFixture({
            prefs: { showApplyBrowser: null, chromeProfile: null, memoryGatewayUrl: 'http://vps:8005', memoryEnabled: true }
          })
        ),
      getMemoryStatus: () =>
        Promise.resolve({ enabled: true, url: 'http://vps:8005', lastSyncOk: false, lastSyncAt: null, localCount: 3 })
    });
    render(React.createElement(SettingsModal, { open: true, onClose: () => {} }));
    await screen.findByRole('tab', { name: 'Preferences' });
    fireEvent.click(screen.getByRole('tab', { name: 'Preferences' }));
    await waitFor(() =>
      expect(screen.getByTestId('memory-status').textContent).toMatch(/failed/i)
    );
    expect(screen.getByTestId('memory-status').textContent).toMatch(/3 local entries/);
  });

  it('issue #311: Preferences tab renders NO captcha field or section', async () => {
    __setApiOverride({
      getSettings: () =>
        Promise.resolve(settingsFixture({ captchaKeyConfigured: true }))
    });
    render(React.createElement(SettingsModal, { open: true, onClose: () => {} }));
    await screen.findByRole('tab', { name: 'Preferences' });
    fireEvent.click(screen.getByRole('tab', { name: 'Preferences' }));
    await screen.findByTestId('memory-url');
    expect(screen.queryByTestId('captcha-key')).toBeNull();
    expect(screen.queryByTestId('captcha-key-status')).toBeNull();
    expect(screen.queryByText('CAPTCHA auto-solve')).toBeNull();
    expect(screen.queryByLabelText(/2Captcha API key/i)).toBeNull();
    expect(screen.queryByRole('button', { name: /2Captcha key/i })).toBeNull();
  });

  it('issue #311: preload exposes no setCaptchaKey/clearCaptchaKey', async () => {
    // Source-level contract check: importing preload pulls in electron,
    // so we sweep the source instead.
    const src = await import('node:fs').then((fs) =>
      fs.promises.readFile('src/preload/index.ts', 'utf8')
    );
    expect(src).not.toMatch(/setCaptchaKey|clearCaptchaKey/);
  });

  it('issue #311: settings:get payload construction contains no secret material', async () => {
    const src = await import('node:fs').then((fs) =>
      fs.promises.readFile('src/main/index.ts', 'utf8')
    );
    // Extract the settings:get handler block and sweep it for secrets.
    const start = src.indexOf("ipcMain.handle('settings:get'");
    expect(start).toBeGreaterThan(-1);
    const block = src.slice(start, src.indexOf('ipcMain.handle', start + 10));
    // hasPassword is a boolean flag (no secret value) — exempt.
    const swept = block.replace(/hasPassword/g, '');
    expect(swept).not.toMatch(/apiKey|api_key|token|password|baseUrl|JOBLY_|JOBPOND_|captchaCreds|captchaKey/);
  });

  it('issue #407: Email tab hydrates saved host/user/port and marks the password as saved', async () => {
    __setApiOverride({ getSettings: () => Promise.resolve(settingsFixture()) });
    render(React.createElement(SettingsModal, { open: true, onClose: () => {} }));
    await screen.findByRole('tab', { name: 'Email access' });
    fireEvent.click(screen.getByRole('tab', { name: 'Email access' }));
    const host = (await screen.findByLabelText('IMAP host')) as HTMLInputElement;
    const port = screen.getByLabelText('IMAP port') as HTMLInputElement;
    const user = screen.getByLabelText('Email address') as HTMLInputElement;
    const pass = screen.getByLabelText('App password') as HTMLInputElement;
    await waitFor(() => expect(host.value).toBe('imap.gmail.com'));
    expect(port.value).toBe('993');
    expect(user.value).toBe('ada@example.com');
    // Password never hydrates (secret stays in main) — but the field shows
    // that one is saved instead of looking empty.
    expect(pass.value).toBe('');
    expect(pass.placeholder).toMatch(/saved/i);
  });

  it('issue #407: Email tab starts blank when no config is saved', async () => {
    __setApiOverride({
      getSettings: () =>
        Promise.resolve(settingsFixture({ emailConfigured: false, email: null }))
    });
    render(React.createElement(SettingsModal, { open: true, onClose: () => {} }));
    await screen.findByRole('tab', { name: 'Email access' });
    fireEvent.click(screen.getByRole('tab', { name: 'Email access' }));
    const host = (await screen.findByLabelText('IMAP host')) as HTMLInputElement;
    await waitFor(() => expect(host.value).toBe(''));
  });

  it('issue #407: save without retyping the password keeps the stored credential', async () => {
    const setEmailConfig = vi.fn(() => Promise.resolve({ ok: true }));
    __setApiOverride({
      getSettings: () => Promise.resolve(settingsFixture()),
      setEmailConfig
    });
    render(React.createElement(SettingsModal, { open: true, onClose: () => {} }));
    await screen.findByRole('tab', { name: 'Email access' });
    fireEvent.click(screen.getByRole('tab', { name: 'Email access' }));
    await waitFor(() =>
      expect((screen.getByLabelText('IMAP host') as HTMLInputElement).value).toBe('imap.gmail.com')
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save email access' }));
    await waitFor(() => expect(setEmailConfig).toHaveBeenCalled());
    const sent = setEmailConfig.mock.calls[0][0] as Record<string, unknown>;
    expect(sent).toMatchObject({ host: 'imap.gmail.com', port: 993, user: 'ada@example.com' });
    // Blank password = "keep the stored one" sentinel, never a wipe.
    expect(sent.password).toBe('');
    expect(await screen.findByText('Email access saved')).toBeTruthy();
  });

  it('issue #407: explicit two-step remove clears the config', async () => {
    const clearEmailConfig = vi.fn(() => Promise.resolve({ ok: true }));
    __setApiOverride({
      getSettings: () => Promise.resolve(settingsFixture()),
      clearEmailConfig
    });
    render(React.createElement(SettingsModal, { open: true, onClose: () => {} }));
    await screen.findByRole('tab', { name: 'Email access' });
    fireEvent.click(screen.getByRole('tab', { name: 'Email access' }));
    fireEvent.click(screen.getByTestId('remove-email-btn'));
    fireEvent.click(screen.getByTestId('remove-email-btn'));
    await waitFor(() => expect(clearEmailConfig).toHaveBeenCalled());
  });

  it('does not render when closed', () => {
    __setApiOverride({ getSettings: () => Promise.resolve(settingsFixture()) });
    render(React.createElement(SettingsModal, { open: false, onClose: () => {} }));
    expect(screen.queryByRole('tablist')).toBeNull();
  });
});

describe('OnboardingWizard', () => {
  it('walks resume → profile confirm → common answers → done', async () => {
    const setOnboardingStatus = vi.fn(() => Promise.resolve({ ok: true }));
    const seedOnboardingAnswers = vi.fn(() => Promise.resolve({ ok: true }));
    const setProfile = vi.fn(() => Promise.resolve({ ok: true }));
    __setApiOverride({
      getResume: () =>
        Promise.resolve({ title: 'Engineer', skills: ['TypeScript'], summary: '', fileName: 'cv.pdf' }),
      setOnboardingStatus,
      seedOnboardingAnswers,
      setProfile
    });
    render(React.createElement(OnboardingWizard, { onDone: () => {}, onSkip: () => {} }));
    // Step 1: resume — already uploaded, so Confirm and continue
    await screen.findByText('Your resume');
    fireEvent.click(screen.getByRole('button', { name: /continue/i }));
    // Step 2: profile confirm
    await screen.findByLabelText('Full name');
    fireEvent.click(screen.getByRole('button', { name: /continue/i }));
    // Step 3: common answers
    await screen.findByLabelText(/authorized to work/i);
    typeInto(screen.getByLabelText(/authorized to work/i), 'Yes');
    fireEvent.click(screen.getByRole('button', { name: /finish/i }));
    await waitFor(() => expect(seedOnboardingAnswers).toHaveBeenCalled());
    expect(setOnboardingStatus).toHaveBeenCalledWith('completed');
  });

  it('skip link marks onboarding skipped and calls onSkip', async () => {
    const setOnboardingStatus = vi.fn(() => Promise.resolve({ ok: true }));
    __setApiOverride({ setOnboardingStatus });
    render(React.createElement(OnboardingWizard, { onDone: () => {}, onSkip: () => {} }));
    fireEvent.click(screen.getByRole('button', { name: /skip for now/i }));
    await waitFor(() => expect(setOnboardingStatus).toHaveBeenCalledWith('skipped'));
  });
});
