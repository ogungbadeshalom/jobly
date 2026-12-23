import React, { useEffect, useState } from 'react';
import {
  mergePlanRows,
  planHeading,
  type PlanCard as PlanCardModel,
  type PlanActionResult,
  type PlanQueueRow
} from '../main/apply-plan';

export interface PlanCardProps {
  plan: PlanCardModel;
  queue: PlanQueueRow[];
  /**
   * Issue #398: false for every plan card except the LATEST still-pending one.
   * An older card keeps its Cancel (resolves inline on that card) but loses
   * its live Proceed. Defaults to true so simple usages stay actionable.
   */
  actionable?: boolean;
  onProceed: (plan: PlanCardModel) => Promise<PlanActionResult> | PlanActionResult | void;
  onCancel: (plan: PlanCardModel) => Promise<PlanActionResult> | PlanActionResult | void;
}

/**
 * In-chat plan card (v0.4.0): an offer with buttons, not an announcement.
 * Rows re-derive their live state from the apply:queue broadcast via mergePlanRows.
 */
export default function PlanCard({ plan, queue, actionable = true, onProceed, onCancel }: PlanCardProps): React.ReactElement {
  const [current, setCurrent] = useState<PlanCardModel>(plan);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    setCurrent(plan);
    setMessage(null);
  }, [plan.id]);

  const live = mergePlanRows(current, queue);
  // Issue #391: heading derives from the ACTUAL rows at render time — the
  // captured title string goes stale when the rows shrink after first build.
  const heading = planHeading(live.jobs, live.scopeNote);

  const runAction = async (kind: 'proceed' | 'cancel') => {
    if (busy) return;
    setBusy(true);
    try {
      const res = kind === 'proceed' ? await onProceed(live) : await onCancel(live);
      if (res) {
        if (res.plan) setCurrent(res.plan);
        // Issue #362: when the handler persisted the narration to the
        // conversation (res.assistant), it already appears as a chat bubble —
        // rendering it in the card too duplicated the "Started" message.
        const persisted = !!(res as { assistant?: { content?: string } | null }).assistant?.content;
        if (!persisted) {
          setMessage(
            res.message ||
              (kind === 'cancel'
                ? 'Cancelled — nothing was started.'
                : res.ok && res.started
                  ? 'Started — watch the run progress for each step.'
                  : null)
          );
        }
      } else if (kind === 'cancel') {
        setCurrent({ ...current, status: 'cancelled' });
        setMessage('Cancelled — nothing was started.');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="plan-card" data-testid="plan-card" aria-label={heading}>
      <header className="plan-card-title">⚡ {heading}</header>
      {live.jobs.length === 0 ? (
        <p className="plan-card-empty">Search for jobs first, then ask me to apply — I'll show the plan here.</p>
      ) : (
        <ol className="plan-card-jobs">
          {live.jobs.map((j, i) => (
            <li key={j.jobId} className="plan-card-job">
              <span className="plan-card-job-main">
                {i + 1}. {j.company} — {j.title}
                {j.fitScore !== null ? ` (${j.fitScore}%)` : ''}
              </span>
              <span className="plan-card-job-action">{j.action}</span>
            </li>
          ))}
        </ol>
      )}
      <div className="plan-card-meta">
        <span>{live.autonomyLine}</span>
        <span>🔒 {live.submissionLine}</span>
      </div>
      {message && (
        <p className="plan-card-message" role="status">
          {message}
        </p>
      )}
      {current.status === 'superseded' && (
        <p className="plan-card-note" role="note" data-testid="plan-card-superseded">
          Superseded — a newer plan card replaced this one.
        </p>
      )}
      {current.status === 'pending' && (
        <div className="plan-card-actions">
          {actionable && (
            <button
              type="button"
              className="primary-btn"
              disabled={busy}
              onClick={() => void runAction('proceed')}
            >
              ▶ {live.buttons.proceed}
            </button>
          )}
          <button
            type="button"
            className="secondary-btn"
            disabled={busy}
            onClick={() => void runAction('cancel')}
          >
            {live.buttons.cancel}
          </button>
        </div>
      )}
    </section>
  );
}
