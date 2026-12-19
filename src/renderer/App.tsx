import React, { useEffect, useRef, useState } from 'react';
import type { JoblyApi } from '../preload/index';
import { JobsModal, Job } from './JobsModal';
import { ApplyPanel, ApplicationRowView, ReviewPayloadView } from './ApplyPanel';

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
  const [resumeError, setResumeError] = useState<string | null>(null);
  const [applyQueue, setApplyQueue] = useState<ApplicationRowView[]>([]);
  const [applyReview, setApplyReview] = useState<ReviewPayloadView | null>(null);
  // Issue #23 (bugs-7): true while the submit IPC is in flight — disables the
  // Submit button so a second click cannot race the first.
  const [submitting, setSubmitting] = useState(false);
  // Auto-update (BUG-4 port): 'ready' shows the "Update ready" banner. User
  // choice: installing requires consent — "Restart to update" installs now,
  // "Not now" only hides the banner for this session (never forces).
  const [updateReady, setUpdateReady] = useState(false);
  const [updateDismissed, setUpdateDismissed] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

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
      if (result?.ok && result.profile) setResume(result.profile);
      else if (result?.error) setResumeError(result.error);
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
    await window.jobly.startApply();
    setApplyQueue((await window.jobly.getApplyQueue()) as ApplicationRowView[]);
  };

  const submitApplication = async (jobId: string) => {
    setSubmitting(true);
    try {
      await window.jobly.submitApplication(jobId);
      setApplyQueue((await window.jobly.getApplyQueue()) as ApplicationRowView[]);
      setApplyReview(null);
    } finally {
      setSubmitting(false);
    }
  };

  const retryApplication = async (jobId: string) => {
    await window.jobly.retryApplication(jobId);
    setApplyQueue((await window.jobly.getApplyQueue()) as ApplicationRowView[]);
  };

  const learnAnswer = async (question: string, answer: string) => {
    await window.jobly.learnAnswer(question, answer);
  };

  // ── Auto-update (BUG-4 port) ───────────────────────────────────────────
  useEffect(() => {
    let disposed = false;
    window.jobly
      .getUpdateState?.()
      .then((s) => {
        if (!disposed && (s as { status?: string } | null)?.status === 'ready') {
          setUpdateReady(true);
        }
      })
      .catch(() => {});
    const off = window.jobly.onUpdateState?.((s) => {
      if ((s as { status?: string } | null)?.status === 'ready') setUpdateReady(true);
    });
    const offDismiss = window.jobly.onDismissUpdate?.(() => setUpdateDismissed(true));
    return () => {
      disposed = true;
      off?.();
      offDismiss?.();
    };
  }, []);

  const restartToUpdate = async (): Promise<void> => {
    try {
      await window.jobly.installUpdate?.();
    } catch {
      // dismissal is best-effort; the main process drives the install
    }
  };
  const notNowUpdate = async (): Promise<void> => {
    setUpdateDismissed(true);
    try {
      await window.jobly.dismissUpdate?.();
      // dismissal is best-effort; the local state already hides the banner
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    refreshResume();
    refreshConversations();
    window.jobly.getApplyQueue().then((rows) => setApplyQueue(rows as ApplicationRowView[]));
    const unsubJobs = window.jobly.onJobResults((results) => {
      const r = results as { jobs?: Job[]; error?: string } | null;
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
    return () => {
      unsub();
      unsubJobs();
      unsubQueue();
      unsubReview();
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
        <div className="conv-list">
          {conversations.map((c) => (
            <div
              key={c.id}
              className={`conv-item ${c.id === activeId ? 'active' : ''}`}
              onClick={() => openConversation(c.id)}
            >
              {c.title}
            </div>
          ))}
        </div>
      </aside>
      <main className="chat">
        {updateReady && !updateDismissed && (
          <div className="update-banner" role="status" data-testid="update-banner">
            <span>Update ready — restart Jobly to apply it.</span>
            <button className="update-link" onClick={() => void restartToUpdate()} data-testid="update-restart-btn">
              Restart to update
            </button>
            <button className="update-link" onClick={() => void notNowUpdate()} data-testid="update-dismiss-btn">
              Not now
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
        onRetry={retryApplication}
        onLearn={learnAnswer}
      />
    </div>
  );
}
