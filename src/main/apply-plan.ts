import { normalizeAutonomyMode, type AutonomyMode } from './autonomy';
export interface PlanQueueRow {
  job_id: string;
  state: string;
  excluded?: number | boolean;
}

/** Source row shape for a plan: queue rows or approval/queue snapshots. */
export interface PlanSourceRow {
  job_id: string;
  title: string;
  company: string;
  fit_score?: number | null;
  state?: string;
  excluded?: number;
}

export interface PlanJob {
  jobId: string;
  title: string;
  company: string;
  fitScore: number | null;
  action: string;
  state: string;
  excluded: boolean;
}

export type PlanStatus = 'pending' | 'started' | 'cancelled' | 'superseded';

export interface PlanCard {
  id: string;
  title: string;
  jobs: PlanJob[];
  autonomyMode: AutonomyMode;
  autonomyLine: string;
  submissionLine: string;
  status: PlanStatus;
  buttons: { proceed: string; cancel: string };
  /** Issue #340: set when a company scope filtered the plan — shows the scope in the card. */
  scopeNote?: string;
}

export interface PlanStartOutcome {
  ok: boolean;
  started?: boolean;
  queued?: number;
  blocked?: string[];
  error?: string;
  profileId?: string;
}

let planSeq = 0;

const AUTONOMY_LINES: Record<AutonomyMode, string> = {
  'ask-first': 'Ask-first — nothing runs until you click Proceed.',
  guided: "Guided — I'll pause for your review before each submission.",
  'full-auto': "Full-auto — I'll run and submit without pausing for review."
};

const SUBMISSION_LINES: Record<AutonomyMode, string> = {
  'ask-first': 'Submission: nothing runs until you click Proceed.',
  guided: 'Submission: held for your review on each job.',
  'full-auto':
    'Submission: submits without per-job review; captcha stops and daily safety limits still apply.'
};

function actionFor(state: string, excluded: boolean): string {
  if (excluded) return 'skipping (excluded)';
  switch (state) {
    case 'filling':
      return 'filling…';
    case 'awaiting-review':
      return 'awaiting your review';
    case 'submitted':
      return 'submitted';
    case 'interview':
      return 'interview';
    case 'failed':
      return 'failed';
    case 'cancelled':
      return 'skipped';
    default:
      return 'will fill';
  }
}

export function buildPlanCard(
  rows: PlanSourceRow[],
  modeInput: unknown,
  opts: {
    id?: string;
    count?: number | null;
    companies?: string[] | null;
    excludedCompanies?: string[] | null;
    /** Issue #397: role/title exclusion terms, matched against job titles. */
    excludedTitles?: string[] | null;
  } = {}
): PlanCard {
  const mode = normalizeAutonomyMode(modeInput);
  // Issue #340 defect 2: company scope applies BEFORE the count. "apply to the
  // 2 mock jobs only: Acme Corp and Pixel Works" must plan exactly those jobs
  // — never the whole queue. Case-insensitive exact company match.
  const scoped = [...rows];
  if (Array.isArray(opts.companies) && opts.companies.length > 0) {
    const wanted = new Set(opts.companies.map((c) => c.toLowerCase()));
    for (let i = scoped.length - 1; i >= 0; i--) {
      if (!wanted.has(String(scoped[i].company).toLowerCase())) scoped.splice(i, 1);
    }
  }
  if (Array.isArray(opts.excludedCompanies) && opts.excludedCompanies.length > 0) {
    const banned = new Set(opts.excludedCompanies.map((c) => c.toLowerCase()));
    for (let i = scoped.length - 1; i >= 0; i--) {
      if (banned.has(String(scoped[i].company).toLowerCase())) scoped.splice(i, 1);
    }
  }
  // Issue #397: role/title exclusions ("except the barista role") — the
  // term matches job TITLES, case-insensitive substring.
  if (Array.isArray(opts.excludedTitles) && opts.excludedTitles.length > 0) {
    const bannedTitles = opts.excludedTitles.map((t) => t.toLowerCase()).filter((t) => t.length > 1);
    for (let i = scoped.length - 1; i >= 0; i--) {
      const title = String(scoped[i].title).toLowerCase();
      if (bannedTitles.some((t) => title.includes(t))) scoped.splice(i, 1);
    }
  }
  // Explicit count ("apply to the 3 best-fit jobs"): plan only the top-N
  // rows. Source rows arrive fit-ranked (applyStore.queued() orders by fit
  // DESC), so a slice keeps the highest-fit ones. Null/0/absent = all.
  const limited =
    typeof opts.count === 'number' && Number.isFinite(opts.count) && opts.count >= 1
      ? scoped.slice(0, Math.floor(opts.count))
      : scoped;
  const jobs: PlanJob[] = limited.map((r) => {
    const excluded = (r.excluded ?? 0) === 1 || (r.excluded as unknown) === true;
    const state = r.state ?? 'queued';
    return {
      jobId: r.job_id,
      title: r.title,
      company: r.company,
      fitScore: typeof r.fit_score === 'number' ? r.fit_score : null,
      action: actionFor(state, excluded),
      state,
      excluded
    };
  });
  // Issue #340: surface the scope in the card so the user sees the FILTERED
  // set, not a number that looks like the whole queue.
  const scopeNote =
    opts.companies && opts.companies.length > 0
      ? `only: ${opts.companies.join(', ')}`
      : opts.excludedCompanies && opts.excludedCompanies.length > 0
        ? `excluding: ${opts.excludedCompanies.join(', ')}`
        : opts.excludedTitles && opts.excludedTitles.length > 0
          ? `excluding: ${opts.excludedTitles.join(', ')}`
          : undefined;
  return {
    id: opts.id ?? `plan-${Date.now()}-${++planSeq}`,
    title: planHeading(jobs, scopeNote),
    jobs,
    autonomyMode: mode,
    autonomyLine: AUTONOMY_LINES[mode],
    submissionLine: SUBMISSION_LINES[mode],
    status: 'pending',
    buttons: { proceed: 'Proceed', cancel: 'Cancel' },
    ...(scopeNote ? { scopeNote } : {})
  };
}

/**
 * Issue #391: derive the plan-card heading from the plan's ACTUAL rows, never
 * from a title string captured at first build — a stale title kept reading
 * "Apply to 3 best-fit jobs" after the rows shrank (exclusions, re-scoping).
 * buildPlanCard uses this for its initial title, and the renderer recomputes
 * it at render time from the live rows.
 */
export function planHeading(jobs: PlanJob[], scopeNote?: string): string {
  const n = jobs.length;
  return n === 0
    ? scopeNote
      ? `Plan — No queued jobs match (${scopeNote})`
      : 'Plan — No jobs queued yet'
    : `Plan — Apply to ${n} best-fit job${n === 1 ? '' : 's'}${scopeNote ? ` (${scopeNote})` : ''}`;
}

/** Recompute row actions from the live apply:queue broadcast (same state machine). */
export function mergePlanRows(plan: PlanCard, queue: PlanQueueRow[]): PlanCard {
  const byId = new Map(queue.map((r) => [r.job_id, r]));
  return {
    ...plan,
    jobs: plan.jobs.map((j) => {
      const live = byId.get(j.jobId);
      if (!live) return j;
      const state = live.state;
      const excluded = !!live.excluded;
      return { ...j, state, excluded, action: actionFor(state, excluded) };
    })
  };
}

/**
 * Issue #398: a new apply intent SUPERSEDES every still-pending plan. Only the
 * latest plan card is actionable; older pending plans become 'superseded' so a
 * Proceed on a stale id (built from an earlier queue state) can never start a
 * run. Mutates the map in place and returns the newly superseded plans.
 */
export function supersedePendingPlans(
  plans: Map<string, PlanCard>,
  exceptId?: string
): PlanCard[] {
  const superseded: PlanCard[] = [];
  for (const [id, plan] of plans) {
    if (id === exceptId) continue;
    if (plan.status === 'pending') {
      const next = { ...plan, status: 'superseded' as const };
      plans.set(id, next);
      superseded.push(next);
    }
  }
  return superseded;
}

/**
 * Issue #362: narration counts the jobs the run will ACTUALLY fill — the
 * plan's will-fill rows (non-excluded, non-terminal) — never the raw queue
 * length, which includes "Don't apply" exclusions the plan itself shows as
 * "skipping (excluded)".
 */
export function planWillFillCount(plan: { jobs: Array<{ excluded?: boolean; state?: string }> }): number {
  const terminal = new Set(['submitted', 'interview', 'failed', 'cancelled']);
  return plan.jobs.filter((j) => !j.excluded && !terminal.has(j.state ?? 'queued')).length;
}

export interface PlanActionResult {
  ok: boolean;
  started?: boolean;
  queued?: number;
  blocked?: string[];
  error?: string;
  profileId?: string;
  message: string;
  plan: PlanCard;
}

export async function applyPlanAction(
  action: 'proceed' | 'cancel',
  plan: PlanCard,
  deps: { start: () => Promise<PlanStartOutcome> | PlanStartOutcome }
): Promise<PlanActionResult> {
  if (action === 'cancel') {
    const message =
      plan.status === 'cancelled'
        ? 'Already cancelled — nothing was started.'
        : "Cancelled — nothing was started. Tell me when you'd like to run the plan.";
    return { ok: true, message, plan: { ...plan, status: 'cancelled' } };
  }
  // Issue #398: a superseded plan is inert — a Proceed on a stale plan card
  // (built from an earlier queue state) must never start a run. The latest
  // plan card is the only actionable one.
  if (plan.status === 'superseded') {
    return {
      ok: false,
      started: false,
      message: "This plan was replaced by a newer plan. Use the latest plan card's Proceed button.",
      plan
    };
  }
  const outcome = await deps.start();
  if (!outcome.ok) {
    return {
      ...outcome,
      message:
        outcome.blocked && outcome.blocked.length > 0
          ? outcome.blocked.includes('profile-in-use')
            ? `I can't start yet — the Chrome profile is in use. Close other Jobly-launched Chrome windows and try again.`
            : `I can't start yet — ${outcome.blocked.includes('profile') ? 'your profile (name + email)' : 'email access'} is missing. Open Settings and fill it in, then try again.`
          : `I couldn't start the run${outcome.error ? `: ${outcome.error}` : ''}. Try again.`,
      plan
    };
  }
  // Issue #362: count the will-fill jobs from the plan, not outcome.queued —
  // the raw queued count includes excluded rows the plan visibly skips.
  const willFill = planWillFillCount(plan);
  const started = !!outcome.started && willFill > 0;
  return {
    ...outcome,
    message: started
      ? `Started — working through ${willFill} job${willFill === 1 ? '' : 's'} now.`
      : 'Your apply queue is empty — search for jobs first?',
    plan: started ? { ...plan, status: 'started' } : plan
  };
}
