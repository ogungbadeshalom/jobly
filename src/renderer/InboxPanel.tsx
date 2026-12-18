import { useEffect, useState } from 'react';
import { Dialog, DialogContent, DialogTitle } from './components/ui/dialog';
import { default as Mail } from 'lucide-react/dist/esm/icons/mail';
import { default as RefreshCw } from 'lucide-react/dist/esm/icons/refresh-cw';

/**
 * Inbox feed (issue #114): classified job-search emails from watched IMAP
 * accounts. Data comes from the main process (email:feed); classification
 * labels are produced by the local LLM path. Read-only — the app never
 * sends, deletes or moves mail.
 */

export interface InboxEmailRow {
  id: number;
  accountId: string;
  uid: number;
  from: string;
  subject: string;
  date: string;
  snippet: string;
  category: string;
  seen: number;
}

const CATEGORY_LABELS: Record<string, string> = {
  interview_invite: 'Interview invite',
  recruiter_reply: 'Recruiter reply',
  application_confirmation: 'Application confirmation',
  rejection: 'Rejection',
  offer: 'Offer',
  other: 'Other'
};

const CATEGORY_CLASSES: Record<string, string> = {
  interview_invite: 'inbox-tag-interview',
  recruiter_reply: 'inbox-tag-recruiter',
  application_confirmation: 'inbox-tag-confirmation',
  rejection: 'inbox-tag-rejection',
  offer: 'inbox-tag-offer',
  other: 'inbox-tag-other'
};

export function InboxPanel({
  open,
  onOpenChange
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [accounts, setAccounts] = useState<Array<{ id: string; user: string }>>([]);
  const [activeAccount, setActiveAccount] = useState<string | null>(null);
  const [feed, setFeed] = useState<InboxEmailRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = async (user: string | null) => {
    if (!user) {
      setFeed([]);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const rows = (await window.jobly.emailFeed(user)) as InboxEmailRow[];
      setFeed(rows ?? []);
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    (async () => {
      const accs = (await window.jobly.emailAccounts()) as Array<{ id: string; user: string }>;
      setAccounts(accs ?? []);
      if (accs && accs.length > 0) {
        setActiveAccount((prev) => prev ?? accs[0].user);
      }
    })();
  }, [open]);

  useEffect(() => {
    if (open && activeAccount) void load(activeAccount);
  }, [open, activeAccount]);

  useEffect(() => {
    if (!open) return;
    return window.jobly.onEmailFeedUpdated((accountId: string) => {
      if (accountId === activeAccount) void load(accountId);
    });
  }, [open, activeAccount]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="analytics-modal" aria-label="Inbox watch">
        <div className="settings-head">
          <DialogTitle>Inbox watch</DialogTitle>
          <button
            className="icon-size"
            onClick={async () => {
              setBusy(true);
              await window.jobly.emailPollNow();
              if (activeAccount) await load(activeAccount);
              setBusy(false);
            }}
            disabled={busy}
            aria-label="Refresh inbox"
            title="Fetch new emails now"
          >
            <RefreshCw size={14} aria-hidden="true" className={busy ? 'spin' : ''} />
          </button>
        </div>
        <div className="analytics-body">
          {accounts.length === 0 ? (
            <div className="inbox-empty">
              <Mail size={28} aria-hidden="true" />
              <p>
                No IMAP account configured. Add one in Settings → Email access, then the
                app will watch for recruiter replies, interview invites and application
                updates here.
              </p>
            </div>
          ) : (
            <>
              {accounts.length > 1 && (
                <div className="inbox-accounts">
                  {accounts.map((a) => (
                    <button
                      key={a.id}
                      className={`inbox-account-chip ${a.user === activeAccount ? 'active' : ''}`}
                      onClick={() => setActiveAccount(a.user)}
                    >
                      {a.user}
                    </button>
                  ))}
                </div>
              )}
              {error && <p className="hint">{error}</p>}
              {feed.length === 0 && !busy && <p className="hint">No emails fetched yet — hit refresh.</p>}
              <div className="inbox-feed" data-testid="inbox-feed">
                {feed.map((m) => (
                  <button
                    key={m.id}
                    className={`inbox-row ${m.seen ? '' : 'inbox-row-unread'}`}
                    onClick={() => void window.jobly.emailMarkSeen(m.id)}
                    title={m.snippet}
                  >
                    <span className={`inbox-tag ${CATEGORY_CLASSES[m.category] ?? 'inbox-tag-other'}`}>
                      {CATEGORY_LABELS[m.category] ?? 'Other'}
                    </span>
                    <span className="inbox-row-main">
                      <span className="inbox-row-subject">{m.subject || '(no subject)'}</span>
                      <span className="inbox-row-meta">
                        {m.from} · {new Date(m.date).toLocaleString()}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
