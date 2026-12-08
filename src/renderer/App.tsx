import React, { useEffect, useRef, useState } from 'react';
import { default as BarChart3 } from 'lucide-react/dist/esm/icons/bar-chart-3';
import { default as Settings } from 'lucide-react/dist/esm/icons/settings';
import type { JoblyApi } from '../preload/index';
import { JobsModal, Job } from './JobsModal';
import { ApplyPanel, ApplicationRowView, ReviewPayloadView } from './ApplyPanel';
import AgentActivity, { type ActivityEventView } from './AgentActivity';
import SettingsModal from './SettingsModal';
import OnboardingWizard from './OnboardingWizard';

declare global {
  interface Window {
    jobly: JoblyApi;
  }
}

interface Message {
  role: 'user' | 'assistant';
  content: string;
}

interface Conversation {
  id: number;
  title: string;
}

interface MessageRow {
  role: 'user' | 'assistant';
  content: string;
}

export default function App(): React.ReactElement {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  // Round 3: real-time agent activity events (sanitized, from the main proc).
  const [activityEvents, setActivityEvents] = useState<ActivityEventView[]>([]);
  const [jobsOpen, setJobsOpen] = useState(false);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [jobsBusy, setJobsBusy] = useState(false);
  const [jobsError, setJobsError] = useState<string | null>(null);
  // v2 item 2: pipeline narration ("Searching job feeds…") shown inline in the
  // chat before the modal opens.
  const [statusLines, setStatusLines] = useState<string[]>([]);
  const [applyQueue, setApplyQueue] = useState<ApplicationRowView[]>([]);
  // Applications panel collapsed by default (user request): it opens only when
  // the apply agent transitions a row into `filling`, and the user can collapse
  // it any time — it stays collapsed until the NEXT filling transition.
  const [applyOpen, setApplyOpen] = useState(false);
  const applyWasFillingRef = useRef(false);
  const [applyReview, setApplyReview] = useState<ReviewPayloadView | null>(null);
  // v8 QA D3: bumped when any learned answer is saved (panel or chat-driven)
  // so the remembered-answers panel re-fetches instead of going stale.
  const [learnedRefreshKey, setLearnedRefreshKey] = useState(0);
  // Issue #23 (bugs-7): true while the submit IPC is in flight — disables the
  // Submit button so a second click cannot race the first.
  const [submitting, setSubmitting] = useState(false);
  // Issue #32 (ux-3): a failed submit must surface in the review dialog, not
  // disappear — the dialog stays open with the typed answers intact.
  const [submitError, setSubmitError] = useState<string | null>(null);
  // v2: settings page + onboarding
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<string>('Profile');
  // 'unknown' until the first checkApplyGate resolves — banner hidden then.
  const [gateBlocked, setGateBlocked] = useState<string[] | null | 'unknown'>('unknown');
  // null = onboarding not started yet / done; 'wizard' = show it
  const [onboarding, setOnboarding] = useState<'pending' | 'wizard' | 'done'>('pending');
  const listRef = useRef<HTMLDivElement>(null);

  const refreshGate = async () => {
    const g = (await window.jobly.checkApplyGate()) as { ok: boolean; blocked?: string[] };
    setGateBlocked(g?.ok ? null : (g?.blocked ?? null));
  };

  const openSettings = (tab: string) => {
    setSettingsTab(tab);
    setSettingsOpen(true);
  };

  const refreshConversations = async () => {
    setConversations(await window.jobly.listConversations());
  };

  // V14-1 (approve-inverted queue): search results are queued by default —
  // every fetched job is auto-enqueued (enqueueJob is idempotent on job_id,
  // so re-fetched jobs just update their row) and the apply queue is shown.
  // Consent rule: enqueueing NEVER starts the apply run — the agent only
  // launches Chrome/forms when the user presses "Start applying" in the
  // Applications panel (see startApply below).
  const autoEnqueueJobs = async (results: Job[]) => {
    if (!results || results.length === 0) return;
    for (const job of results) {
      await window.jobly.approveJob(job);
    }
    setApplyQueue((await window.jobly.getApplyQueue()) as ApplicationRowView[]);
  };

  const startApply = async () => {
    // v2 user decision: applications blocked until profile + email exist —
    // never guess. Open Settings at the first missing requirement instead.
    const gate = (await window.jobly.checkApplyGate()) as { ok: boolean; blocked?: string[] };
    if (!gate?.ok) {
      setGateBlocked(gate?.blocked ?? ['profile']);
      openSettings(gate.blocked?.includes('email') ? 'Email access' : 'Profile');
      return;
    }
    setGateBlocked(null);
    await window.jobly.startApply();
    setApplyQueue((await window.jobly.getApplyQueue()) as ApplicationRowView[]);
  };

  const submitApplication = async (jobId: string, answers: Record<string, string>) => {
    setSubmitting(true);
    setSubmitError(null);
    try {
      const result = (await window.jobly.submitApplication(jobId, answers)) as {
        ok: boolean;
        error?: string;
      };
      if (!result?.ok) {
        // IPC-level failure reported as a result rather than a throw.
        setSubmitError(result?.error || 'Submit failed');
        return;
      }
      setApplyQueue((await window.jobly.getApplyQueue()) as ApplicationRowView[]);
      setApplyReview(null);
    } catch (err) {
      setSubmitError((err as Error).message || 'Submit failed');
    } finally {
      setSubmitting(false);
    }
  };

  // Issue #32 (ux-1): "Don't apply" — take the row out of awaiting-review
  // without touching the page, and close the review dialog.
  // Lens fix: a failed cancel IPC must be visible in the review panel, not
  // silently swallowed — and the dialog must stay open (the row is still
  // awaiting-review, so there is nothing to fall back to).
  const cancelApplication = async (jobId: string) => {
    try {
      await window.jobly.cancelApplication(jobId);
      setApplyQueue((await window.jobly.getApplyQueue()) as ApplicationRowView[]);
      setApplyReview(null);
    } catch (err) {
      setSubmitError((err as Error).message || "Couldn't cancel — try again");
    }
  };

  const retryApplication = async (jobId: string) => {
    await window.jobly.retryApplication(jobId);
    setApplyQueue((await window.jobly.getApplyQueue()) as ApplicationRowView[]);
  };

  // Approve-inverted queue: toggle the "don't apply" exclusion flag on a
  // queued row (exclude = agent skips it; re-include = back to queued).
  const toggleExcluded = async (jobId: string, excluded: boolean) => {
    await window.jobly.toggleExcluded(jobId, excluded);
    setApplyQueue((await window.jobly.getApplyQueue()) as ApplicationRowView[]);
  };

  const learnAnswer = async (question: string, answer: string) => {
    await window.jobly.learnAnswer(question, answer);
  };

  useEffect(() => {
    refreshConversations();
    window.jobly.getApplyQueue().then((rows) => setApplyQueue(rows as ApplicationRowView[]));
    // v2: gate + onboarding bootstrap — wizard shows on first launch only.
    void refreshGate();
    window.jobly
      .getSettings()
      .then((s) => {
        const status = (s as { onboardingStatus?: string } | null)?.onboardingStatus;
        setOnboarding(status === 'completed' || status === 'skipped' ? 'done' : 'wizard');
      })
      .catch(() => setOnboarding('done'));
    const unsubJobs = window.jobly.onJobResults((results) => {
      const r = results as { jobs?: Job[]; error?: string } | null;
      // Modal opens only AFTER the status lines have narrated the work.
      setStatusLines([]);
      if (r?.error) {
        setJobsError(r.error);
        setJobs([]);
      } else {
        setJobsError(null);
        setJobs(r?.jobs ?? []);
        // V14-1: fetched jobs auto-enqueue into the apply queue (queued by
        // default) — no approve step.
        void autoEnqueueJobs(r?.jobs ?? []);
      }
      setJobsBusy(false);
      setJobsOpen(true);
    });
    const unsubQueue = window.jobly.onApplyQueue((rows) => {
      const next = (rows as ApplicationRowView[]) ?? [];
      setApplyQueue(next);
      // Auto-open the panel only on a filling transition: any row newly in
      // `filling` state since the last queue update. Collapsed stays collapsed
      // until the next run starts filling a job.
      const anyFilling = next.some((r) => r.state === 'filling');
      if (anyFilling && !applyWasFillingRef.current) setApplyOpen(true);
      applyWasFillingRef.current = anyFilling;
    });
    const unsubReview = window.jobly.onApplyReview((payload) => {
      setApplyReview(payload as ReviewPayloadView);
    });
    const unsubLearned = window.jobly.onLearnedSaved?.(() => {
      setLearnedRefreshKey((k) => k + 1);
    });
    const unsub = window.jobly.onDelta((convId, delta) => {
      if (convId !== activeId) return;
      setMessages((prev) => {
        const last = prev[prev.length - 1];
        if (last?.role === 'assistant') {
          return [...prev.slice(0, -1), { role: 'assistant', content: last.content + delta }];
        }
        return [...prev, { role: 'assistant', content: delta }];
      });
    });
    const unsubStatus = window.jobly.onChatStatus((text) => {
      setStatusLines((prev) => [...prev, text]);
    });
    // Round 3: subscribe to the agent activity stream. The subscribe reply is
    // the current snapshot (reconnect support); then events stream in.
    let unsubActivity: (() => void) | undefined;
    void window.jobly.getAgentActivitySnapshot().then((snapshot) => {
      setActivityEvents(((snapshot ?? []) as ActivityEventView[]) || []);
      unsubActivity = window.jobly.onAgentActivity((event) => {
        const e = event as ActivityEventView;
        if (!e || typeof e.executionId !== 'string') return;
        setActivityEvents((prev) => [...prev, e]);
      });
    });
    return () => {
      unsub();
      unsubJobs();
      unsubQueue();
      unsubReview();
      unsubLearned?.();
      unsubStatus();
      unsubActivity?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [messages]);

  const openConversation = async (id: number) => {
    setActiveId(id);
    const { messages: msgs } = await window.jobly.loadConversation(id);
    setMessages(msgs.map((m: MessageRow) => ({ role: m.role, content: m.content })));
  };

  const newChat = () => {
    setActiveId(null);
    setMessages([]);
  };

  const send = async () => {
    const text = input.trim();
    if (!text || streaming) return;
    setInput('');
    setStreaming(true);
    setMessages((prev) => [...prev, { role: 'user', content: text }]);

    try {
      let convId = activeId;
      if (convId === null) {
        const conv = await window.jobly.createConversation();
        convId = conv.id;
        setActiveId(convId);
        await refreshConversations();
      }
      const { assistant } = await window.jobly.sendMessage(convId as number, text);
      // replace streamed text with the persisted final message
      setMessages((prev) => {
        const last = prev[prev.length - 1];
        if (last?.role === 'assistant') {
          return [...prev.slice(0, -1), { role: 'assistant', content: assistant.content }];
        }
        return [...prev, { role: 'assistant', content: assistant.content }];
      });
      await refreshConversations();
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        { role: 'assistant', content: `Error: ${(err as Error).message}` }
      ]);
    } finally {
      setStreaming(false);
    }
  };

  return (
    <div className="app">
      <aside className="sidebar">
        <button className="sidebar-btn" onClick={() => openSettings('Billing')}>
          <BarChart3 size={16} aria-hidden="true" className="sidebar-btn-icon" />
          Analytics
        </button>
        <button className="new-chat" onClick={newChat} disabled={streaming}>
          + New chat
        </button>
        <div className="conv-list" role="list">
          {conversations.map((c) => (
            <button
              key={c.id}
              type="button"
              className={`conv-item ${c.id === activeId ? 'active' : ''}`}
              aria-current={c.id === activeId ? 'true' : undefined}
              onClick={() => openConversation(c.id)}
            >
              {c.title}
            </button>
          ))}
        </div>
        <button className="sidebar-btn" onClick={() => openSettings('Profile')}>
          <Settings size={16} aria-hidden="true" className="sidebar-btn-icon" />
          Settings
        </button>
      </aside>
      <main className="chat">
        {gateBlocked && (
          <div className="gate-banner" role="alert">
            <span>
              Fill in the required details first —{' '}
              {gateBlocked.includes('profile') ? 'profile name + email' : 'email access'} is missing
              before applications can run. Jobly never guesses your answers.
            </span>
            <button
              className="link-btn"
              onClick={() =>
                openSettings(gateBlocked.includes('email') ? 'Email access' : 'Profile')
              }
            >
              Open Settings
            </button>
          </div>
        )}
        <div className="messages" ref={listRef}>
          {messages.length === 0 && (
            <div className="empty">Chat with Jobly to get started.</div>
          )}
          {messages.map((m, i) => (
            <div key={i} className={`msg ${m.role}`}>
              <div className="bubble">{m.content}</div>
            </div>
          ))}
          {statusLines.map((s, i) => (
            <div key={`status-${i}`} className="msg status-line" role="status">
              <div className="bubble">{s}</div>
            </div>
          ))}
          <AgentActivity events={activityEvents} />
        </div>
        <div className="composer">
          <textarea
            value={input}
            placeholder="Type a message…"
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                send();
              }
            }}
          />
          <button onClick={send} disabled={streaming || !input.trim()}>
            {streaming ? '…' : 'Send'}
          </button>
        </div>
      </main>
      <JobsModal
        open={jobsOpen}
        jobs={jobs}
        busy={jobsBusy}
        searchError={jobsError}
        queue={applyQueue}
        onClose={() => setJobsOpen(false)}
        onToggleExcluded={toggleExcluded}
        onRetry={async () => {
          setJobsBusy(true);
          setJobsError(null);
          await window.jobly.retryJobSearch();
        }}
      />
      <ApplyPanel
        open={applyOpen}
        onCollapse={() => setApplyOpen(false)}
        onExpand={() => setApplyOpen(true)}
        queue={applyQueue}
        review={applyReview}
        onStart={startApply}
        onSubmit={submitApplication}
        submitting={submitting}
        submitError={submitError}
        onCancel={cancelApplication}
        onRetry={retryApplication}
        onToggleExcluded={toggleExcluded}
        onLearn={learnAnswer}
        learnedRefreshKey={learnedRefreshKey}
        onDismissReview={() => setApplyReview(null)}
      />
      <SettingsModal
        open={settingsOpen}
        initialTab={settingsTab}
        onClose={() => {
          setSettingsOpen(false);
          void refreshGate();
        }}
      />
      {onboarding === 'wizard' && (
        <OnboardingWizard
          onDone={() => {
            setOnboarding('done');
            void refreshGate();
          }}
          onSkip={() => {
            setOnboarding('done');
            void refreshGate();
          }}
        />
      )}
    </div>
  );
}
