import React, { useEffect, useRef, useState } from 'react';
import type { JoblyApi } from '../preload/index';
import { JobsModal, Job } from './JobsModal';
import { ApplyPanel, ApplicationRowView, ReviewPayloadView } from './ApplyPanel';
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

interface ResumeProfileView {
  title: string;
  skills: string[];
  summary: string;
  fileName: string;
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
  const [resume, setResume] = useState<ResumeProfileView | null>(null);
  const [resumeBusy, setResumeBusy] = useState(false);
  const [jobsOpen, setJobsOpen] = useState(false);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [jobsBusy, setJobsBusy] = useState(false);
  const [jobsError, setJobsError] = useState<string | null>(null);
  // v2 item 2: pipeline narration ("Searching job feeds…") shown inline in the
  // chat before the modal opens.
  const [statusLines, setStatusLines] = useState<string[]>([]);
  const [resumeError, setResumeError] = useState<string | null>(null);
  const [applyQueue, setApplyQueue] = useState<ApplicationRowView[]>([]);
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

  const refreshResume = async () => {
    setResume((await window.jobly.getResume()) as ResumeProfileView | null);
  };

  const uploadResume = async () => {
    setResumeBusy(true);
    setResumeError(null);
    try {
      const result = (await window.jobly.uploadResume()) as {
        ok: boolean;
        error?: string;
        profile?: ResumeProfileView;
      };
      if (result?.ok) {
        // v4 QA F4 / B6: always re-read the store after the upload resolves
        // instead of trusting the returned payload — guarantees the sidebar
        // refreshes even if the payload shape drifts.
        setResume((await window.jobly.getResume()) as ResumeProfileView | null);
      } else if (result?.error) setResumeError(result.error);
    } catch (err) {
      // Surface parse/copy failures — a corrupt PDF must not look like
      // nothing happened.
      setResumeError((err as Error).message || 'Resume upload failed');
    } finally {
      setResumeBusy(false);
    }
  };

  const clearResume = async () => {
    await window.jobly.clearResume();
    setResume(null);
  };

  const approveJobs = async (selected: Job[]) => {
    for (const job of selected) {
      await window.jobly.approveJob(job);
    }
    setJobsOpen(false);
    // slice #5: approvals feed the apply queue — show progress immediately
    await window.jobly.startApply();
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
    refreshResume();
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
      }
      setJobsBusy(false);
      setJobsOpen(true);
    });
    const unsubQueue = window.jobly.onApplyQueue((rows) => {
      setApplyQueue(rows as ApplicationRowView[]);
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
    return () => {
      unsub();
      unsubJobs();
      unsubQueue();
      unsubReview();
      unsubLearned?.();
      unsubStatus();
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
          📊 Analytics
        </button>
        <button className="new-chat" onClick={newChat} disabled={streaming}>
          + New chat
        </button>
        <div className="resume-card">
          {resume ? (
            <>
              <div className="resume-title">{resume.title || 'Your profile'}</div>
              {resume.skills.length > 0 && (
                <div className="resume-skills">
                  {resume.skills.slice(0, 8).map((s) => (
                    <span key={s} className="skill-chip">{s}</span>
                  ))}
                </div>
              )}
              <div className="resume-file">{resume.fileName}</div>
              <button className="resume-btn" onClick={clearResume}>
                Remove resume
              </button>
            </>
          ) : (
            <>
              <div className="resume-title">No resume yet</div>
              {resumeError && <div className="resume-error" role="alert">{resumeError}</div>}
              <button className="resume-btn" onClick={uploadResume} disabled={resumeBusy}>
                {resumeBusy ? 'Parsing…' : 'Upload resume (PDF / DOCX)'}
              </button>
            </>
          )}
        </div>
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
          ⚙️ Settings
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
        onClose={() => setJobsOpen(false)}
        onApprove={approveJobs}
        onRetry={async () => {
          setJobsBusy(true);
          setJobsError(null);
          await window.jobly.retryJobSearch();
        }}
      />
      <ApplyPanel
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
