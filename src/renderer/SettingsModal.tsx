import React, { useEffect, useState } from 'react';
import { default as User } from 'lucide-react/dist/esm/icons/user';
import { default as FileText } from 'lucide-react/dist/esm/icons/file-text';
import { default as Briefcase } from 'lucide-react/dist/esm/icons/briefcase';
import { default as BookOpen } from 'lucide-react/dist/esm/icons/book-open';
import { default as CircleHelp } from 'lucide-react/dist/esm/icons/circle-help';
import { default as Mail } from 'lucide-react/dist/esm/icons/mail';
import { default as CreditCard } from 'lucide-react/dist/esm/icons/credit-card';
import { default as Palette } from 'lucide-react/dist/esm/icons/palette';
import { default as SlidersHorizontal } from 'lucide-react/dist/esm/icons/sliders-horizontal';
import { default as Brain } from 'lucide-react/dist/esm/icons/brain';
import { CQ_PRESETS } from './cq-presets';
import { WIPE_FAILED_FALLBACK } from './submit-error';
import { normalizeAutonomyMode, type AutonomyMode } from '../main/autonomy';
import { Dialog, DialogContent, DialogTitle } from './components/ui/dialog';
import { Switch } from './components/ui/switch';

/**
 * Settings modal (v2 item 1) — 8 tabs, Linear-clean dark (existing tokens).
 * Data source: settings:get IPC via window.jobly.
 */

export interface SettingsView {
  profile: { name: string; email: string; phone: string; location: string };
  answers: Array<{ id: number; question: string; answer: string }>;
  /** C.Q ("Commonly Asked Questions") pairs — user-entered Q&A the AI can't infer. */
  cqPairs?: Array<{ id: number; question: string; answer: string }>;
  emailConfigured: boolean;
  email: { host: string; port: number; user: string; hasPassword: boolean } | null;
  onboardingStatus: string;
  prefs: {
    showApplyBrowser: unknown;
    chromeProfile: unknown;
    memoryGatewayUrl?: unknown;
    memoryEnabled?: unknown;
    autonomyMode?: unknown;
    reviewBeforeSubmit?: unknown;
    /** r42 resume tailoring: the per-application resume tailoring toggle. */
    resumeTailoring?: unknown;
  };
}

/** v1.0 licensing: the license:status readout (parsed payload fields only —
 * the raw token never crosses IPC). */
export interface LicenseStatusView {
  gateEnabled: boolean;
  activated: boolean;
  license: {
    licensee: string;
    licenseId: string;
    expires: string | null;
    machineBound: boolean;
    features: string[];
  } | null;
  trial: { startedAt: string; daysRemaining: number } | null;
  publicKeyConfigured: boolean;
}

const TABS = [
  'Profile',
  'Resume',
  'Career history',
  'Answers library',
  'C.Q',
  'Email access',
  'Remembered answers',
  'Appearance',
  'Billing',
  'Preferences'
] as const;

/** UI round 2 #1: lucide icon per tab, same sizing as the sidebar buttons. */
const TAB_ICONS: Record<string, React.ComponentType<{ size: number; 'aria-hidden': boolean; className?: string }>> = {
  Profile: User,
  Resume: FileText,
  'Career history': Briefcase,
  'Answers library': BookOpen,
  'C.Q': CircleHelp,
  'Email access': Mail,
  'Remembered answers': Brain,
  Appearance: Palette,
  Billing: CreditCard,
  Preferences: SlidersHorizontal
};

export default function SettingsModal(props: {
  open: boolean;
  onClose: () => void;
  initialTab?: string;
  /** Issue #264: fired after a confirmed complete reset so App clears the
   * active chat pane, sidebar, jobs panel and apply-queue views. */
  onWiped?: () => void;
}): React.ReactElement | null {
  const { open, onClose, initialTab } = props;
  const [settings, setSettings] = useState<SettingsView | null>(null);
  const [tab, setTab] = useState<string>(initialTab ?? 'Profile');
  const [saveMsg, setSaveMsg] = useState<string | null>(null);
  const [profileDraft, setProfileDraft] = useState<SettingsView['profile'] | null>(null);
  const [newQuestion, setNewQuestion] = useState('');
  const [newAnswer, setNewAnswer] = useState('');
  const [emailDraft, setEmailDraft] = useState({ host: '', port: '993', user: '', password: '' });
  // IMAP test-connection result: kept visible (not auto-cleared) so users can
  // read the actual error against provider guides (issue #167).
  const [imapTest, setImapTest] = useState<{ status: 'idle' | 'testing' | 'ok' | 'error'; message: string }>({
    status: 'idle',
    message: ''
  });
  const [licenseKey, setLicenseKey] = useState('');
  const [credits] = useState(0);
  // v1.0 licensing (docs/DESIGN-auth-and-licensing.md): the Billing tab's
  // activation state, fetched per tab open.
  const [licenseStatus, setLicenseStatus] = useState<LicenseStatusView | null>(null);
  const [licenseBusy, setLicenseBusy] = useState(false);
  const [licenseMsg, setLicenseMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  // Issue #156: learned-answers export/import state (Settings → Data).
  const [portabilityMsg, setPortabilityMsg] = useState<string | null>(null);
  const [portabilityBusy, setPortabilityBusy] = useState(false);
  // Issue #153: which Chrome profile the last apply run used (session.json).
  const [lastUsedProfile, setLastUsedProfile] = useState<string | null>(null);
  // UI round: app version shown next to the "Settings" title.
  const [appVersion, setAppVersion] = useState('');
  // Issue #157: memory gateway URL draft + last-sync status. Declared with
  // the other hooks — an early return below forbids later hook calls.
  const [memoryUrlDraft, setMemoryUrlDraft] = useState<string | null>(null);
  const [memoryStatus, setMemoryStatus] = useState<{
    enabled: boolean;
    lastSyncOk: boolean | null;
    lastSyncAt: string | null;
    localCount: number;
  } | null>(null);

  const reload = async () => {
    const s = (await window.jobly.getSettings()) as SettingsView;
    setSettings(s);
    setProfileDraft(s.profile);
    // Issue #407: hydrate the email draft from the saved config so the Email
    // tab shows what is stored (host/user/port) instead of a blank form whose
    // Save would clobber the working config. The password NEVER hydrates —
    // it lives in main (safeStorage) — so a blank field means "keep the
    // stored password" on save, and "Remove email access" is the only
    // clearing path.
    setEmailDraft(
      s.email
        ? { host: s.email.host, port: String(s.email.port), user: s.email.user, password: '' }
        : { host: '', port: '993', user: '', password: '' }
    );
  };

  useEffect(() => {
    if (open) {
      void reload();
      window.jobly
        .getAppVersion?.()
        .then((v: string) => setAppVersion(v))
        .catch(() => setAppVersion(''));
      // Issue #153: last apply run's Chrome profile (session.json readout).
      window.jobly
        .getLastUsedProfile?.()
        .then((r: { profileId: string | null; session: { profileId: string } | null }) =>
          setLastUsedProfile(r?.session?.profileId ?? r?.profileId ?? null)
        )
        .catch(() => setLastUsedProfile(null));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Issue #157: memory last-sync status for the Preferences tab (after the
  // hooks so the refresh helper is in scope).
  useEffect(() => {
    if (open) refreshMemoryStatus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // v1.0 licensing: fetch the license status when the Billing tab opens (and
  // after activate/deactivate) — the readout for the tab's state block.
  useEffect(() => {
    if (open && tab === 'Billing') {
      window.jobly
        .licenseStatus?.()
        .then((s) => setLicenseStatus(s as LicenseStatusView))
        .catch(() => setLicenseStatus(null));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, tab]);

  const refreshLicenseStatus = async () => {
    try {
      setLicenseStatus((await window.jobly.licenseStatus?.()) as LicenseStatusView);
    } catch {
      setLicenseStatus(null);
    }
  };

  const activateLicenseKey = async () => {
    const key = licenseKey.trim();
    if (!key || licenseBusy) return;
    setLicenseBusy(true);
    setLicenseMsg(null);
    try {
      const res = (await window.jobly.activateLicense?.(key)) as { ok: boolean; error?: string };
      if (res?.ok) {
        setLicenseKey('');
        setLicenseMsg({ kind: 'ok', text: 'License activated.' });
      } else {
        setLicenseMsg({ kind: 'error', text: res?.error ?? 'Activation failed.' });
      }
    } catch {
      setLicenseMsg({ kind: 'error', text: 'Activation failed.' });
    } finally {
      setLicenseBusy(false);
      void refreshLicenseStatus();
    }
  };

  const deactivateLicenseKey = async () => {
    if (licenseBusy) return;
    setLicenseBusy(true);
    setLicenseMsg(null);
    try {
      await window.jobly.deactivateLicense?.();
      setLicenseMsg({ kind: 'ok', text: 'License deactivated.' });
    } catch {
      setLicenseMsg({ kind: 'error', text: 'Deactivation failed.' });
    } finally {
      setLicenseBusy(false);
      void refreshLicenseStatus();
    }
  };

  // Issue #189: destructive actions are two-step — first click arms (label
  // changes to a confirm prompt), second click on the armed button executes.
  // MUST live above the `if (!open) return null` early return so the hook
  // order is stable across renders (React hooks rule).
  const [armedAction, setArmedAction] = useState<'email' | 'reset' | null>(null);

  if (!open) return null;

  const flash = (msg: string) => {
    setSaveMsg(msg);
    window.setTimeout(() => setSaveMsg(null), 2500);
  };

  const saveProfile = async () => {
    if (!profileDraft) return;
    await window.jobly.setProfile(profileDraft);
    flash('Profile saved');
    await reload();
  };

  const addAnswer = async () => {
    if (!newQuestion.trim() || !newAnswer.trim()) return;
    await window.jobly.saveSettingsAnswer(newQuestion.trim(), newAnswer.trim());
    setNewQuestion('');
    setNewAnswer('');
    flash('Answer saved');
    await reload();
  };

  const deleteAnswer = async (id: number) => {
    await window.jobly.deleteSettingsAnswer(id);
    await reload();
  };

  const saveEmail = async () => {
    const res = (await window.jobly.setEmailConfig({
      host: emailDraft.host,
      port: Number(emailDraft.port),
      user: emailDraft.user,
      password: emailDraft.password
    })) as { ok: boolean; error?: string };
    flash(res.ok ? 'Email access saved' : res.error || 'Could not save');
    if (res.ok) await reload();
  };

  const clearEmail = async () => {
    await window.jobly.clearEmailConfig();
    flash('Email access removed');
    await reload();
  };

  const resetAll = async () => {
    const res = (await window.jobly.wipeAllData()) as { ok: boolean; error?: string };
    if (!res?.ok) {
      flash(res?.error ? `Could not wipe: ${res.error}` : WIPE_FAILED_FALLBACK);
      return;
    }
    flash('Everything wiped — all chats and user data removed');
    await reload();
    props.onWiped?.();
  };

  const exportLearned = async () => {
    setPortabilityBusy(true);
    setPortabilityMsg(null);
    try {
      const res = (await window.jobly.exportLearnedAnswers()) as {
        ok: boolean; canceled?: boolean; count?: number; error?: string;
      };
      if (res.canceled) return;
      setPortabilityMsg(
        res.ok ? `Exported ${res.count ?? 0} learned answers` : res.error || 'Export failed'
      );
    } finally {
      setPortabilityBusy(false);
    }
  };

  const importLearned = async () => {
    setPortabilityBusy(true);
    setPortabilityMsg(null);
    try {
      const res = (await window.jobly.importLearnedAnswers()) as {
        ok: boolean; canceled?: boolean; imported?: number; error?: string;
      };
      if (res.canceled) return;
      setPortabilityMsg(
        res.ok
          ? `Imported ${res.imported ?? 0} learned answers`
          : res.error || 'Import failed — file rejected'
      );
    } finally {
      setPortabilityBusy(false);
    }
  };

  const toggleApplyBrowser = async () => {
    // Issue #150: default ON — an unset pref counts as true, so toggling
    // flips from the effective value, not from a null-coerced false.
    const current = settings?.prefs.showApplyBrowser !== false;
    await window.jobly.setPreference('showApplyBrowser', !current);
    await reload();
  };

  const autonomyMode = normalizeAutonomyMode(settings?.prefs.autonomyMode);
  const setAutonomyMode = async (mode: AutonomyMode) => {
    await window.jobly.setPreference('autonomyMode', mode);
    await reload();
  };

  // C-Hybrid Q4: "Review before submitting" — default OFF (auto-submit on).
  const toggleReviewBeforeSubmit = async () => {
    // Default OFF — an unset pref counts as false, so toggling flips from
    // the effective value.
    const current = settings?.prefs.reviewBeforeSubmit === true;
    await window.jobly.setPreference('reviewBeforeSubmit', !current);
    await reload();
  };

  // r42 resume tailoring: per-application resume tailoring — default OFF
  // (the original resume attaches as today until the owner flips it).
  const toggleResumeTailoring = async () => {
    const current = settings?.prefs.resumeTailoring === true;
    await window.jobly.setPreference('resumeTailoring', !current);
    await reload();
  };

  // Issue #157: memory gateway URL + toggle + last-sync status line.
  const memoryUrl = memoryUrlDraft ?? String(settings?.prefs.memoryGatewayUrl ?? '');
  const memoryEnabled = settings?.prefs.memoryEnabled !== false;

  const refreshMemoryStatus = () => {
    window.jobly
      .getMemoryStatus?.()
      .then((s) => setMemoryStatus(s as typeof memoryStatus))
      .catch(() => setMemoryStatus(null));
  };

  const saveMemoryUrl = async () => {
    await window.jobly.setPreference('memoryGatewayUrl', memoryUrl.trim());
    flash('Memory gateway saved');
    await reload();
    refreshMemoryStatus();
  };

  const toggleMemory = async () => {
    await window.jobly.setPreference('memoryEnabled', !memoryEnabled);
    await reload();
    refreshMemoryStatus();
  };

  return (
    /* UI fixes round 2 #2: shadcn Dialog — outside click + Esc both close. */
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="settings-modal" aria-label="Settings">
        <div className="settings-head">
          <DialogTitle>Settings</DialogTitle>
          <span className="settings-version" data-testid="settings-version">
            {appVersion ? `v${appVersion}` : ''}
          </span>
        </div>
        <div className="settings-body">
          <div className="tab-list" role="tablist" aria-label="Settings sections">
            {TABS.map((t, i) => (
              <button
                key={t}
                role="tab"
                id={`settings-tab-${i}`}
                aria-selected={tab === t}
                aria-controls="settings-tab-panel"
                className={`tab-btn ${tab === t ? 'active' : ''}`}
                onClick={() => setTab(t)}
              >
                {(() => {
                  const Icon = TAB_ICONS[t];
                  return Icon ? <Icon size={14} aria-hidden={true} className="tab-btn-icon" /> : null;
                })()}
                {t}
              </button>
            ))}
          </div>
          <div
            className="tab-panel"
            role="tabpanel"
            id="settings-tab-panel"
            aria-labelledby={`settings-tab-${Math.max(0, TABS.indexOf(tab as (typeof TABS)[number]))}`}
          >
            {saveMsg && (
              <div className="save-flash" role="status">
                {saveMsg}
              </div>
            )}
            {!settings && <div className="empty">Loading settings…</div>}

            {settings && tab === 'Profile' && profileDraft && (
              <div className="form-col">
                <p className="hint">Your profile is the primary answer source for applications.</p>
                <label htmlFor="pf-name">Full name</label>
                <input
                  id="pf-name"
                  autoComplete="name"
                  value={profileDraft.name}
                  onChange={(e) => setProfileDraft({ ...profileDraft, name: e.target.value })}
                />
                <label htmlFor="pf-email">Email</label>
                <input
                  id="pf-email"
                  type="email"
                  autoComplete="email"
                  spellCheck={false}
                  value={profileDraft.email}
                  onChange={(e) => setProfileDraft({ ...profileDraft, email: e.target.value })}
                />
                <label htmlFor="pf-phone">Phone</label>
                <input
                  id="pf-phone"
                  type="tel"
                  autoComplete="tel"
                  value={profileDraft.phone}
                  onChange={(e) => setProfileDraft({ ...profileDraft, phone: e.target.value })}
                />
                <label htmlFor="pf-location">Location</label>
                <input
                  id="pf-location"
                  autoComplete="off"
                  value={profileDraft.location}
                  onChange={(e) => setProfileDraft({ ...profileDraft, location: e.target.value })}
                />
                <button className="primary-btn" onClick={saveProfile}>
                  Save profile
                </button>
                {!settings.profile.name || !settings.profile.email ? (
                  <p className="warning-line" role="alert">
                    Applications are blocked until name and email are filled in.
                  </p>
                ) : null}
              </div>
            )}

            {settings && tab === 'C.Q' && <CqTab cqPairs={settings.cqPairs ?? []} onFlash={flash} onSaved={reload} />}

            {settings && tab === 'Resume' && <ResumeTab onFlash={flash} />}

            {settings && tab === 'Career history' && <CareerHistoryTab />}

            {settings && tab === 'Answers library' && (
              <div className="form-col">
                <p className="hint">
                  Answers saved here WIN over anything learned in chat for the same question.
                </p>
                {settings.answers.length === 0 && (
                  <div className="empty">No saved answers yet.</div>
                )}
                {settings.answers.map((a) => (
                  <div key={a.id} className="answer-row">
                    <div className="answer-q">{a.question}</div>
                    <div className="answer-a">{a.answer}</div>
                    <button
                      className="danger-btn small"
                      aria-label={`Delete answer: ${a.question}`}
                      onClick={() => deleteAnswer(a.id)}
                    >
                      Delete
                    </button>
                  </div>
                ))}
                <h3>Add an answer</h3>
                <label htmlFor="ans-q">Question</label>
                <input
                  id="ans-q"
                  value={newQuestion}
                  onChange={(e) => setNewQuestion(e.target.value)}
                  placeholder="e.g. Are you authorized to work in the US?"
                />
                <label htmlFor="ans-a">Answer</label>
                <input
                  id="ans-a"
                  value={newAnswer}
                  onChange={(e) => setNewAnswer(e.target.value)}
                  placeholder="Your answer"
                />
                <button className="primary-btn" onClick={addAnswer}>
                  Save answer
                </button>
              </div>
            )}

            {settings && tab === 'Email access' && (
              <div className="form-col">
                <p className="hint">
                  IMAP + app password — used to fetch verification codes on demand when an
                  application form asks for one. Never polled in background. Required for
                  applications.
                </p>
                {settings.emailConfigured && settings.email && (
                  <p className="success-line">
                    Configured: {settings.email.user} via {settings.email.host}:{settings.email.port}
                  </p>
                )}
                <label htmlFor="em-host">IMAP host</label>
                <input
                  id="em-host"
                  autoComplete="off"
                  spellCheck={false}
                  value={emailDraft.host}
                  onChange={(e) => setEmailDraft({ ...emailDraft, host: e.target.value })}
                  placeholder="imap.gmail.com"
                />
                <label htmlFor="em-port">IMAP port</label>
                <input
                  id="em-port"
                  type="number"
                  inputMode="numeric"
                  autoComplete="off"
                  value={emailDraft.port}
                  onChange={(e) => setEmailDraft({ ...emailDraft, port: e.target.value })}
                />
                <label htmlFor="em-user">Email address</label>
                <input
                  id="em-user"
                  type="email"
                  autoComplete="email"
                  spellCheck={false}
                  value={emailDraft.user}
                  onChange={(e) => setEmailDraft({ ...emailDraft, user: e.target.value })}
                />
                <label htmlFor="em-pass">App password</label>
                <input
                  id="em-pass"
                  type="password"
                  autoComplete="new-password"
                  value={emailDraft.password}
                  onChange={(e) => setEmailDraft({ ...emailDraft, password: e.target.value })}
                  placeholder={
                    settings.email?.hasPassword
                      ? '•••••••• (saved — leave blank to keep)'
                      : 'App password'
                  }
                />
                <button className="primary-btn" onClick={saveEmail}>
                  Save email access
                </button>
                <button
                  className="primary-btn"
                  disabled={imapTest.status === 'testing'}
                  onClick={async () => {
                    setImapTest({ status: 'testing', message: 'Testing connection…' });
                    try {
                      const res = (await window.jobly.emailTestConnection({
                        host: emailDraft.host,
                        port: Number(emailDraft.port),
                        user: emailDraft.user,
                        password: emailDraft.password
                      })) as { ok: boolean; error?: string };
                      setImapTest(
                        res.ok
                          ? { status: 'ok', message: 'Connection OK' }
                          : { status: 'error', message: `Connection failed: ${res.error ?? 'unknown error'}` }
                      );
                    } catch (err) {
                      setImapTest({ status: 'error', message: `Connection failed: ${String((err as Error).message ?? err)}` });
                    }
                  }}
                >
                  {imapTest.status === 'testing' ? 'Testing…' : 'Test connection'}
                </button>
                {imapTest.status !== 'idle' && (
                  <p
                    className={imapTest.status === 'error' ? 'warning-line' : 'success-line'}
                    role="status"
                    data-testid="imap-test-result"
                  >
                    {imapTest.message}
                  </p>
                )}
                {settings.emailConfigured && (
                  <button
                    className={armedAction === 'email' ? 'danger-btn armed' : 'danger-btn'}
                    data-testid="remove-email-btn"
                    onClick={() => {
                      if (armedAction === 'email') {
                        setArmedAction(null);
                        void clearEmail();
                      } else {
                        setArmedAction('email');
                      }
                    }}
                  >
                    {armedAction === 'email' ? 'Confirm — remove email access?' : 'Remove email access'}
                  </button>
                )}
                <div className="provider-guides">
                  <h3>Provider guides</h3>
                  <p>
                    <strong>Gmail:</strong> enable 2-step verification, then create an app
                    password at myaccount.google.com → Security → App passwords. Use
                    imap.gmail.com, port 993.
                  </p>
                  <p>
                    <strong>Outlook:</strong> use outlook.office365.com, port 993, with an app
                    password from account.microsoft.com → Security.
                  </p>
                  <p>
                    <strong>Other:</strong> use your provider's IMAP host and port 993 (SSL).
                  </p>
                </div>
              </div>
            )}

            {settings && tab === 'Remembered answers' && <RememberedAnswersTab />}

            {settings && tab === 'Appearance' && (
              <AppearanceTab />
            )}

            {settings && tab === 'Billing' && (
              <div className="form-col">
                <h3>License activation</h3>
                {/* v1.0 licensing (docs/DESIGN-auth-and-licensing.md §4.1):
                    the placeholder became real — paste, verify locally (the
                    machine-bound Ed25519 check), persist encrypted. */}
                {licenseStatus && (
                  <div className="hint" data-testid="license-status">
                    {licenseStatus.activated && licenseStatus.license ? (
                      <>
                        <p>
                          Licensed to <strong>{licenseStatus.license.licensee}</strong> (
                          {licenseStatus.license.licenseId})
                        </p>
                        <p>
                          {licenseStatus.license.expires
                            ? `Expires ${licenseStatus.license.expires}`
                            : 'Perpetual license'}
                          {licenseStatus.license.machineBound ? ' · bound to this machine' : ''}
                        </p>
                      </>
                    ) : licenseStatus.trial ? (
                      <p>
                        Trial: <strong>{licenseStatus.trial.daysRemaining}</strong> day
                        {licenseStatus.trial.daysRemaining === 1 ? '' : 's'} remaining.
                      </p>
                    ) : (
                      <p>No license activated.</p>
                    )}
                    {!licenseStatus.publicKeyConfigured && (
                      <p>Activation is unavailable in this build (license public key not configured).</p>
                    )}
                    {licenseStatus.gateEnabled && !licenseStatus.activated && (
                      <p>Apply automation requires a valid license{licenseStatus.trial ? ' (or an active trial)' : ''}.</p>
                    )}
                  </div>
                )}
                <label htmlFor="lic-key">License key</label>
                <input
                  id="lic-key"
                  autoComplete="off"
                  spellCheck={false}
                  value={licenseKey}
                  onChange={(e) => setLicenseKey(e.target.value)}
                  placeholder="Paste your license key"
                />
                <div className="hint">
                  <button
                    className="primary-btn"
                    onClick={() => void activateLicenseKey()}
                    disabled={licenseBusy || licenseKey.trim().length === 0}
                  >
                    {licenseBusy ? 'Activating…' : 'Activate'}
                  </button>
                  {licenseStatus?.activated && (
                    <button onClick={() => void deactivateLicenseKey()} disabled={licenseBusy}>
                      Deactivate
                    </button>
                  )}
                </div>
                {licenseMsg && (
                  <p className="hint" role="status">
                    {licenseMsg.kind === 'ok' ? '' : '⚠ '}
                    {licenseMsg.text}
                  </p>
                )}
                <h3>Credits</h3>
                <p className="credits-line">
                  Credits balance: <strong>{credits}</strong>
                </p>
                <p className="hint">
                  Billing and credit purchases are coming soon. Your license and credits will
                  appear here.
                </p>
              </div>
            )}

            {settings && tab === 'Preferences' && (
              <div className="form-col">
                <label className="toggle-row" htmlFor="pref-apply-browser">
                  {/* Issue #150: default ON — unset (null) means visible,
                      matching the agent's default-on launch behavior. */}
                  <input
                    id="pref-apply-browser"
                    type="checkbox"
                    checked={settings.prefs.showApplyBrowser !== false}
                    onChange={toggleApplyBrowser}
                  />
                  Show apply browser window while applying
                </label>
                <h3>Autonomy</h3>
                <p className="hint">
                  How much Jobly does on its own. Captcha stops and daily safety limits apply in
                  every mode.
                </p>
                <label className="toggle-row" htmlFor="pref-review-before-submit">
                  {/* C-Hybrid Q4: default OFF — applications submit
                      automatically; forbidden questions always pause. */}
                  <input
                    id="pref-review-before-submit"
                    type="checkbox"
                    checked={settings.prefs.reviewBeforeSubmit === true}
                    onChange={toggleReviewBeforeSubmit}
                  />
                  Review before submitting
                </label>
                <h3>Resume tailoring</h3>
                <label className="toggle-row" htmlFor="pref-resume-tailoring">
                  {/* r42: default OFF — the original resume attaches as
                      today until the owner flips this on. */}
                  <input
                    id="pref-resume-tailoring"
                    data-testid="resume-tailoring-toggle"
                    type="checkbox"
                    checked={settings.prefs.resumeTailoring === true}
                    onChange={toggleResumeTailoring}
                  />
                  Tailor my resume per application
                </label>
                <p className="hint">
                  When on, each application's resume is tailored to that job's
                  description — sections reordered, matching skills emphasized.
                  The tailored version is what you review and what attaches;
                  your original resume file is never modified. If tailoring
                  fails, the original attaches and the review notes it.
                </p>
                <p className="hint">
                  When on, every application pauses for your review before it is submitted.
                  When off, applications submit automatically — questions Jobly must not
                  answer for you always pause.
                </p>
                {(
                  [
                    ['ask-first', 'Ask-first', 'Show the plan and wait for Proceed before each run, and before any new run after that.'],
                    ['guided', 'Guided', 'Show the plan and wait for Proceed before each run, then pause for your review before every submit.'],
                    ['full-auto', 'Full-auto', 'Start runs without showing the plan and submit without per-job review (captcha stops and daily limits still apply).']
                  ] as Array<[AutonomyMode, string, string]>
                ).map(([mode, label, hint]) => (
                  <div key={mode}>
                    <label className="toggle-row" htmlFor={`autonomy-${mode}`}>
                      <input
                        id={`autonomy-${mode}`}
                        type="radio"
                        name="autonomy-mode"
                        value={mode}
                        checked={autonomyMode === mode}
                        onChange={() => void setAutonomyMode(mode)}
                      />
                      {label}
                    </label>
                    <p className="hint">{hint}</p>
                  </div>
                ))}
                <h3>Memory</h3>
                {/* Issue #157: persistent user understanding via the graphiti
                    gateway. Off until a URL is set; runs never fail on it. */}
                <p className="hint">
                  Optional: a Graphiti memory gateway remembers your preferences and
                  application history between runs. Jobly works fine without it.
                </p>
                <label htmlFor="memory-url">Memory gateway URL</label>
                <input
                  id="memory-url"
                  data-testid="memory-url"
                  type="url"
                  autoComplete="off"
                  spellCheck={false}
                  value={memoryUrl}
                  placeholder="https://your-vps:8005"
                  onChange={(e) => setMemoryUrlDraft(e.target.value)}
                />
                <button className="secondary-btn" onClick={() => void saveMemoryUrl()}>
                  Save memory URL
                </button>
                <label className="toggle-row" htmlFor="memory-enabled">
                  <input
                    id="memory-enabled"
                    data-testid="memory-enabled"
                    type="checkbox"
                    checked={memoryEnabled && memoryUrl.trim() !== ''}
                    onChange={() => void toggleMemory()}
                  />
                  Use memory gateway when set
                </label>
                <p className="hint" data-testid="memory-status" role="status">
                  {memoryStatus == null
                    ? 'Memory: no sync yet'
                    : !memoryStatus.enabled
                      ? 'Memory: disabled'
                      : memoryStatus.lastSyncOk === null
                        ? 'Memory: no sync yet'
                        : memoryStatus.lastSyncOk
                          ? `Memory: last sync OK${memoryStatus.lastSyncAt ? ` (${new Date(memoryStatus.lastSyncAt).toLocaleTimeString()})` : ''}`
                          : `Memory: last sync FAILED — using local fallback${memoryStatus.localCount > 0 ? ` (${memoryStatus.localCount} local entries)` : ''}`}
                </p>
                <h3>Updates</h3>
                <UpdatesSection appVersion={appVersion} />
                <h3>Chrome profile</h3>
                <p className="hint">
                  Jobly detects your Chrome profile once, remembers it, and reuses it for
                  applications.
                </p>
                {/* Issue #247: "Detected:" read the `chromeProfile` preference,
                    which nothing in the app ever writes — the line said
                    "not set yet" forever, even right after a run used a
                    profile. The profile actually in play is the last-used one
                    (session.json, same source as the line below), so the
                    readout now reflects it; an explicitly-set preference
                    still wins when present. */}
                <p className="hint" data-testid="detected-profile">
                  Detected:{' '}
                  {settings.prefs.chromeProfile
                    ? String(settings.prefs.chromeProfile)
                    : lastUsedProfile
                      ? String(lastUsedProfile)
                      : 'not set yet'}
                </p>
                <p className="hint" data-testid="last-used-profile">
                  Last apply run used profile: {lastUsedProfile ?? 'default'}
                </p>
                <h3>Data</h3>
                {/* Issue #156: learned-answers portability — corrections survive
                    reinstall; a vetted answer bank can seed another profile. */}
                <div className="learned-portability" data-testid="learned-portability">
                  <button className="secondary-btn" onClick={exportLearned} disabled={portabilityBusy}>
                    Export learned answers
                  </button>
                  <button className="secondary-btn" onClick={importLearned} disabled={portabilityBusy}>
                    Import learned answers
                  </button>
                  {portabilityMsg && <span className="hint" role="status">{portabilityMsg}</span>}
                </div>
                <button
                  className={armedAction === 'reset' ? 'danger-btn armed' : 'danger-btn'}
                  data-testid="reset-all-btn"
                  onClick={() => {
                    if (armedAction === 'reset') {
                      setArmedAction(null);
                      void resetAll();
                    } else {
                      setArmedAction('reset');
                    }
                  }}
                >
                  {armedAction === 'reset'
                    ? 'Confirm — wipe ALL chats and user data? Removes: all chats, the apply queue and application history, your resume, profile and saved answers, learned answers, email accounts and access, preferences, and local run logs. Kept: the Chrome automation profile and its site logins. Click again to wipe everything.'
                    : 'Reset all data'}
                </button>
              </div>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Updates section (auto-update, v0.3.3): current version + update lifecycle
 * status + manual "Check for updates". State streams from the main process
 * via update:state; the initial snapshot comes from update:get-state.
 */
export type UpdateStatus = 'idle' | 'checking' | 'up-to-date' | 'downloading' | 'ready' | 'error';

const STATUS_TEXT: Record<UpdateStatus, string> = {
  idle: 'Not checked yet',
  checking: 'Checking for updates…',
  'up-to-date': 'You are up to date',
  downloading: 'Downloading update…',
  ready: 'Update ready — restart to apply',
  error: 'Update check failed'
};

export function UpdatesSection(props: { appVersion: string }): React.ReactElement {
  const [state, setState] = useState<{ status: UpdateStatus; percent?: number; version?: string; error?: string } | null>(null);
  const [checking, setChecking] = useState(false);
  // User choice (v0.3.3): "Install updates automatically on quit" — default
  // ON, live-wired to the updater via the settings preference.
  const [autoInstall, setAutoInstall] = useState(true);

  useEffect(() => {
    let disposed = false;
    window.jobly
      .getUpdateState?.()
      .then((s) => {
        if (!disposed && s) setState(s as typeof state);
      })
      .catch(() => {});
    window.jobly
      .getPreference?.('autoInstallOnQuit')
      .then((v: unknown) => {
        if (!disposed) setAutoInstall(v !== false);
      })
      .catch(() => {});
    const off = window.jobly.onUpdateState?.((s) => setState(s as typeof state));
    return () => {
      disposed = true;
      off?.();
    };
  }, []);

  const toggleAutoInstall = async (): Promise<void> => {
    const next = !autoInstall;
    setAutoInstall(next);
    try {
      await window.jobly.setPreference?.('autoInstallOnQuit', next);
    } catch {
      // revert on failure — the store is the source of truth
      setAutoInstall(!next);
    }
  };

  const check = async () => {
    setChecking(true);
    try {
      const res = (await window.jobly.checkForUpdates?.()) as { ok: boolean; state?: typeof state };
      if (res?.state) setState(res.state);
    } finally {
      setChecking(false);
    }
  };

  const status = state?.status ?? 'idle';
  return (
    <div className="form-col updates-section" data-testid="updates-section">
      <p className="hint">
        Jobly checks for updates automatically and downloads them in the
        background. You are never interrupted mid-work.
      </p>
      <label className="toggle-row" htmlFor="auto-install-on-quit">
        <input
          id="auto-install-on-quit"
          type="checkbox"
          data-testid="auto-install-toggle"
          checked={autoInstall}
          onChange={() => void toggleAutoInstall()}
        />
        Install updates automatically on quit
      </label>
      <div className="update-status-line">
        <span>Version:</span> <strong>{props.appVersion ? `v${props.appVersion}` : '—'}</strong>
      </div>
      <div
        className={`update-status-line ${status === 'ready' ? 'success-line' : ''} ${status === 'error' ? 'warning-line' : ''}`}
        data-testid="update-status"
        role="status"
      >
        {STATUS_TEXT[status]}
        {status === 'downloading' && typeof state?.percent === 'number' ? ` ${state.percent}%` : ''}
        {status === 'error' && state?.error ? `: ${state.error}` : ''}
      </div>
      <button className="secondary-btn" onClick={() => void check()} disabled={checking}>
        {checking ? 'Checking…' : 'Check for updates'}
      </button>
    </div>
  );
}

/**
 * C.Q ("Commonly Asked Questions") tab — the 8th settings section. User-entered
 * question→answer pairs for fields the AI cannot infer (e.g. "U.S. Standard
 * Demographic Questions"). Wired into the field matcher: question text → the
 * user's stored answer, below profile fields and above chat-learned answers.
 */
function CqTab(props: {
  cqPairs: Array<{ id: number; question: string; answer: string }>;
  onFlash: (m: string) => void;
  onSaved: () => Promise<void>;
}): React.ReactElement {
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState('');
  const [editingId, setEditingId] = useState<number | null>(null);

  const save = async () => {
    if (!question.trim() || !answer.trim()) return;
    await window.jobly.saveCqPair(question.trim(), answer.trim());
    setQuestion('');
    setAnswer('');
    setEditingId(null);
    props.onFlash('C.Q pair saved');
    await props.onSaved();
  };

  const startEdit = (row: { id: number; question: string; answer: string }) => {
    setEditingId(row.id);
    setQuestion(row.question);
    setAnswer(row.answer);
  };

  const remove = async (id: number) => {
    await window.jobly.deleteCqPair(id);
    props.onFlash('C.Q pair deleted');
    await props.onSaved();
  };

  const [presetDrafts, setPresetDrafts] = useState<Record<string, string>>({});

  const savePreset = async (preset: string) => {
    const answer = (presetDrafts[preset] ?? '').trim();
    if (!answer) return;
    await window.jobly.saveCqPair(preset, answer);
    setPresetDrafts((d) => ({ ...d, [preset]: '' }));
    props.onFlash('C.Q pair saved');
    await props.onSaved();
  };

  // A preset with a saved answer is already listed below as a normal pair —
  // hide its entry row so it doesn't appear twice.
  const answered = new Set(props.cqPairs.map((p) => p.question.toLowerCase()));
  const openPresets = CQ_PRESETS.filter((q) => !answered.has(q.toLowerCase()));

  return (
    <div className="form-col">
      <p className="hint">
        Questions you keep getting asked that the AI can&apos;t answer for you (e.g.
        U.S. Standard Demographic Questions). Saved pairs are filled in
        automatically — below your profile, above chat-learned answers.
      </p>
      {openPresets.length > 0 && (
        <div className="cq-presets">
          <h3>Common questions</h3>
          {openPresets.map((preset) => (
            <div key={preset} className="answer-row cq-preset-row">
              <div className="answer-q">{preset}</div>
              <input
                aria-label={`Answer for ${preset}`}
                value={presetDrafts[preset] ?? ''}
                placeholder="Your answer"
                onChange={(e) => setPresetDrafts((d) => ({ ...d, [preset]: e.target.value }))}
              />
              <button
                className="secondary-btn small"
                aria-label={`Save answer for ${preset}`}
                onClick={() => void savePreset(preset)}
              >
                Save
              </button>
            </div>
          ))}
        </div>
      )}
      {props.cqPairs.length === 0 && openPresets.length === 0 && (
        <div className="empty">No C.Q pairs yet.</div>
      )}
      {props.cqPairs.map((p) => (
        <div key={p.id} className="answer-row">
          <div className="answer-q">{p.question}</div>
          <div className="answer-a">{p.answer}</div>
          <button
            className="secondary-btn small"
            aria-label={`Edit answer: ${p.question}`}
            onClick={() => startEdit(p)}
          >
            Edit
          </button>
          <button
            className="danger-btn small"
            aria-label={`Delete C.Q pair: ${p.question}`}
            onClick={() => remove(p.id)}
          >
            Delete
          </button>
        </div>
      ))}
      <h3>{editingId ? 'Edit C.Q pair' : 'Add a C.Q pair'}</h3>
      <label htmlFor="cq-q">Question</label>
      <input
        id="cq-q"
        value={question}
        onChange={(e) => setQuestion(e.target.value)}
        placeholder="e.g. U.S. Standard Demographic Questions"
      />
      <label htmlFor="cq-a">Answer</label>
      <input
        id="cq-a"
        value={answer}
        onChange={(e) => setAnswer(e.target.value)}
        placeholder="Your answer"
      />
      <button className="primary-btn" onClick={save}>
        {editingId ? 'Update C.Q pair' : 'Save C.Q pair'}
      </button>
      {editingId !== null && (
        <button
          className="secondary-btn"
          onClick={() => {
            setEditingId(null);
            setQuestion('');
            setAnswer('');
          }}
        >
          Cancel edit
        </button>
      )}
    </div>
  );
}

/**
 * Appearance tab (UI round 2 #6): light/dark toggle. Reads the current theme
 * from <html data-theme> (App applies it on launch), persists via the
 * settings store, and applies immediately on switch.
 */
function AppearanceTab(): React.ReactElement {
  const [theme, setTheme] = useState<'dark' | 'light'>(() =>
    document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark'
  );

  const set = async (next: 'dark' | 'light') => {
    setTheme(next);
    document.documentElement.setAttribute('data-theme', next);
    await window.jobly.setPreference('theme', next);
  };

  return (
    <div className="form-col">
      <h3>Theme</h3>
      {/* Issue #280 S3: same Switch control as the chat topbar (was a raw
          checkbox — two different controls for one setting). Same callback. */}
      <div className="toggle-row">
        <Switch
          id="theme-light"
          checked={theme === 'light'}
          onCheckedChange={(checked: boolean) => void set(checked ? 'light' : 'dark')}
          aria-label="Light mode"
        />
        Light mode
      </div>
      <p className="hint">Uncheck for dark mode (default). Your choice is remembered.</p>
    </div>
  );
}

/** Resume tab: preview of the parsed profile + re-parse. */
function ResumeTab(props: { onFlash: (m: string) => void }): React.ReactElement {
  const [resume, setResume] = useState<{
    title: string;
    skills: string[];
    summary: string;
    fileName: string;
    name?: string;
    email?: string;
    phone?: string;
  } | null>(null);

  const load = async () => setResume((await window.jobly.getResume()) as typeof resume | null);
  useEffect(() => {
    void load();
  }, []);

  const reparse = async () => {
    // Re-running the upload pipeline re-parses; for a stored resume the parse
    // result is already persisted, so this refreshes the preview.
    await load();
    props.onFlash('Resume preview refreshed');
  };

  const upload = async () => {
    const r = (await window.jobly.uploadResume()) as { ok: boolean };
    if (r?.ok) await load();
    props.onFlash(r?.ok ? 'Resume updated' : 'Upload cancelled');
  };

  return (
    <div className="form-col">
      {resume ? (
        <>
          <h3>{resume.title || 'Your resume'}</h3>
          <div className="resume-file">{resume.fileName}</div>
          {(resume.name || resume.email || resume.phone) && (
            <div className="contacts-line">
              {[resume.name, resume.email, resume.phone].filter(Boolean).join(' · ')}
            </div>
          )}
          {resume.skills.length > 0 && (
            <div className="resume-skills">
              {resume.skills.map((s) => (
                <span key={s} className="skill-chip">
                  {s}
                </span>
              ))}
            </div>
          )}
          {resume.summary && <p className="hint">{resume.summary}</p>}
          <button className="primary-btn" onClick={upload}>
            Replace resume
          </button>
          <button className="secondary-btn" onClick={reparse}>
            Re-parse preview
          </button>
        </>
      ) : (
        <>
          <div className="empty">No resume uploaded yet.</div>
          <button className="primary-btn" onClick={upload}>
            Upload resume (PDF / DOCX)
          </button>
        </>
      )}
    </div>
  );
}

/** Career history tab: structured roles the agent pulls from for experience questions. */
function CareerHistoryTab(): React.ReactElement {
  const [roles, setRoles] = useState<Array<{ company: string; title: string; dates: string; highlights: string }>>([]);
  const [draft, setDraft] = useState({ company: '', title: '', dates: '', highlights: '' });

  useEffect(() => {
    window.jobly.getPreference('careerRoles').then((v) => {
      if (Array.isArray(v)) setRoles(v as typeof roles);
    });
  }, []);

  const save = async (next: typeof roles) => {
    setRoles(next);
    await window.jobly.setPreference('careerRoles', next);
  };

  return (
    <div className="form-col">
      <p className="hint">
        Roles saved here are what the agent draws from for experience questions.
      </p>
      {roles.length === 0 && <div className="empty">No roles added yet.</div>}
      {roles.map((r, i) => (
        <div key={i} className="answer-row">
          <div className="answer-q">
            {r.title} — {r.company}
          </div>
          <div className="answer-a">
            {r.dates}
            {r.highlights ? ` · ${r.highlights}` : ''}
          </div>
          <button
            className="danger-btn small"
            aria-label={`Remove role: ${r.title} at ${r.company}`}
            onClick={() => save(roles.filter((_, j) => j !== i))}
          >
            Remove
          </button>
        </div>
      ))}
      <h3>Add a role</h3>
      <label htmlFor="role-company">Company</label>
      <input id="role-company" value={draft.company} onChange={(e) => setDraft({ ...draft, company: e.target.value })} />
      <label htmlFor="role-title">Title</label>
      <input id="role-title" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
      <label htmlFor="role-dates">Dates</label>
      <input
        id="role-dates"
        value={draft.dates}
        onChange={(e) => setDraft({ ...draft, dates: e.target.value })}
        placeholder="2021 — present"
      />
      <label htmlFor="role-highlights">Highlights</label>
      <input
        id="role-highlights"
        value={draft.highlights}
        onChange={(e) => setDraft({ ...draft, highlights: e.target.value })}
        placeholder="Key achievements"
      />
      <button
        className="primary-btn"
        onClick={() => {
          if (!draft.company.trim() || !draft.title.trim()) return;
          void save([...roles, draft]);
          setDraft({ company: '', title: '', dates: '', highlights: '' });
        }}
      >
        Add role
      </button>
    </div>
  );
}

/** Issue #148: row shape returned by the apply:answers IPC (learned.db). */
interface LearnedRowView {
  id: number;
  question: string;
  answer: string;
  created_at: string;
}

/**
 * Remembered answers tab (issue #148): the learning loop's saved Q&A
 * (issue #33 features-10) relocated out of the main chat area. View +
 * delete, so a mis-saved answer can be corrected without deleting
 * learned.db by hand. Re-fetches on the apply:learned broadcast.
 */
function RememberedAnswersTab(): React.ReactElement {
  const [rows, setRows] = useState<LearnedRowView[]>([]);

  const refresh = () => {
    window.jobly?.listLearnedAnswers?.().then((r) => setRows(r as LearnedRowView[]));
  };

  useEffect(() => {
    refresh();
    // Broadcast fires after every save/delete (chat-driven ones included);
    // keeps the tab live while it is open.
    const unsub = window.jobly?.onLearnedSaved?.(() => refresh());
    return () => {
      if (typeof unsub === 'function') unsub();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="form-col" data-testid="remembered-answers-tab">
      <p className="hint">
        Answers Jobly learned while filling applications. They are reused automatically
        whenever the same question comes up. Delete an entry to make Jobly ask you again.
      </p>
      {rows.length === 0 && <div className="empty">No remembered answers yet.</div>}
      <ul className="remembered-list">
        {rows.map((r) => (
          <li key={r.id} className="remembered-row">
            <span className="remembered-question" title={r.question}>
              {r.question.length > 80 ? r.question.slice(0, 80) + '…' : r.question}
            </span>
            <span className="remembered-answer" title={r.answer}>
              {r.answer.length > 60 ? r.answer.slice(0, 60) + '…' : r.answer}
            </span>
            <button
              className="remembered-delete"
              onClick={() =>
                window.jobly.deleteLearnedAnswer(r.id).then(refresh)
              }
              title="Delete this remembered answer"
            >
              Delete
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
