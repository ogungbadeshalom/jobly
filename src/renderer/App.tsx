import React, { useEffect, useRef, useState } from 'react';
import type { JoblyApi } from '../preload/index';
import { JobsModal, Job } from './JobsModal';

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
  const [jobsOpen, setJobsOpen] = useState(false);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [jobsBusy, setJobsBusy] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  const refreshConversations = async () => {
    setConversations(await window.jobly.listConversations());
  };

  const approveJobs = async (selected: Job[]) => {
    for (const job of selected) {
      await window.jobly.approveJob(job);
    }
    setJobsOpen(false);
  };

  useEffect(() => {
    refreshConversations();
    const unsubJobs = window.jobly.onJobResults((results) => {
      const r = results as { jobs?: Job[] } | null;
      setJobs(r?.jobs ?? []);
      setJobsBusy(false);
      setJobsOpen(true);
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
        onClose={() => setJobsOpen(false)}
        onApprove={approveJobs}
      />
    </div>
  );
}
