import React, { useEffect, useState } from 'react';

/**
 * Issue #148 — "Remembered answers" Settings tab.
 *
 * The remembered-answers panel (learning loop v2, issue #33) is relocated
 * here from the main chat area: the #137 fixed dock sat over chat content
 * and the user asked for it to live "somewhere else". A Settings tab keeps
 * it fully out of the chat flow and the sidebar while preserving every
 * capability: view, delete (delete remains the correction path for a
 * mis-saved answer).
 *
 * The list refreshes on mount and on the onLearnedSaved push event, so an
 * answer the agent saves mid-run appears here live.
 */

interface LearnedRowView {
  id: number;
  question: string;
  answer: string;
  created_at: string;
}

export function RememberedTab({ onFlash }: { onFlash: (m: string) => void }): React.ReactElement {
  const [rows, setRows] = useState<LearnedRowView[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [confirmingId, setConfirmingId] = useState<number | null>(null);

  const reload = () => {
    window.jobly?.listLearnedAnswers?.().then((r) => {
      setRows(r as LearnedRowView[]);
      setLoaded(true);
    });
  };

  useEffect(() => {
    reload();
    const unsub = window.jobly?.onLearnedSaved?.(() => reload());
    return () => unsub?.();
  }, []);

  const remove = async (id: number) => {
    if (confirmingId !== id) {
      setConfirmingId(id);
      return;
    }
    await window.jobly.deleteLearnedAnswer(id);
    setConfirmingId(null);
    onFlash('Remembered answer deleted');
    reload();
  };

  if (!loaded) {
    return (
      <div className="remembered-tab" data-testid="remembered-tab">
        <p className="hint">Loading…</p>
      </div>
    );
  }

  if (rows.length === 0) {
    return (
      <div className="remembered-tab" data-testid="remembered-tab">
        <h3>Remembered answers</h3>
        <p className="hint">
          Answers the agent learned during applications appear here. Nothing
          remembered yet — the agent saves one when it answers a site question
          for you.
        </p>
      </div>
    );
  }

  return (
    <div className="remembered-tab" data-testid="remembered-tab">
      <h3>Remembered answers</h3>
      <p className="hint">
        Answers the agent learned during applications. It reuses these instead
        of asking again — delete one if it's wrong.
      </p>
      <ul className="remembered-list" role="list">
        {rows.map((r) => (
          <li key={r.id} className="remembered-row" data-testid={`remembered-row-${r.id}`}>
            <span className="remembered-question" title={r.question}>
              {r.question.length > 90 ? r.question.slice(0, 90) + '…' : r.question}
            </span>
            <span className="remembered-answer" title={r.answer}>
              {r.answer.length > 120 ? r.answer.slice(0, 120) + '…' : r.answer}
            </span>
            <button
              className={confirmingId === r.id ? 'remembered-delete confirming' : 'remembered-delete'}
              data-testid={`remembered-delete-${r.id}`}
              onClick={() => void remove(r.id)}
              onBlur={() => setConfirmingId(null)}
              aria-label={
                confirmingId === r.id
                  ? 'Confirm delete remembered answer'
                  : `Delete remembered answer: ${r.question}`
              }
            >
              {confirmingId === r.id ? 'Confirm delete?' : 'Delete'}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default RememberedTab;
