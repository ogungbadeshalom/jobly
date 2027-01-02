import React, { useEffect, useRef, useState } from 'react';
import { default as BarChart3 } from 'lucide-react/dist/esm/icons/bar-chart-3';
import { default as Mail } from 'lucide-react/dist/esm/icons/mail';
import { default as MessageSquare } from 'lucide-react/dist/esm/icons/message-square';
import { default as ClipboardList } from 'lucide-react/dist/esm/icons/clipboard-list';
import { InboxPanel } from './InboxPanel';
import { default as Settings } from 'lucide-react/dist/esm/icons/settings';
import { default as SearchIcon } from 'lucide-react/dist/esm/icons/search';
import { default as PlusIcon } from 'lucide-react/dist/esm/icons/plus';
import { default as SendHorizonal } from 'lucide-react/dist/esm/icons/send-horizonal';
import { default as PencilIcon } from 'lucide-react/dist/esm/icons/pencil';
import { default as PanelLeftClose } from 'lucide-react/dist/esm/icons/panel-left-close';
import { default as PanelLeftOpen } from 'lucide-react/dist/esm/icons/panel-left-open';
import { default as Sun } from 'lucide-react/dist/esm/icons/sun';
import { default as Moon } from 'lucide-react/dist/esm/icons/moon';
import { default as Trash2 } from 'lucide-react/dist/esm/icons/trash-2';
import { default as MoreVertical } from 'lucide-react/dist/esm/icons/more-vertical';
import { default as X } from 'lucide-react/dist/esm/icons/x';
import { default as Copy } from 'lucide-react/dist/esm/icons/copy';
import { default as ThumbsUp } from 'lucide-react/dist/esm/icons/thumbs-up';
import { default as ThumbsDown } from 'lucide-react/dist/esm/icons/thumbs-down';
import { default as RefreshCw } from 'lucide-react/dist/esm/icons/refresh-cw';
import { default as MoreHorizontal } from 'lucide-react/dist/esm/icons/more-horizontal';
import { plainAssistantText } from './lib/plain-text';
import {
  DEFAULT_SIDEBAR_WIDTH,
  MIN_SIDEBAR_WIDTH,
  MAX_SIDEBAR_WIDTH,
  clampSidebarWidth,
  parseSidebarWidth
} from './sidebar-width';
// Bundled by Vite so the built renderer ships the logo (a runtime
// ../resources path doesn't resolve inside out/renderer).
import logoUrl from '../../resources/icon.png';
import type { JoblyApi } from '../preload/index';
import { JobsModal, Job } from './JobsModal';
import {
  ApplyPanel,
  ApplicationRowView,
  ReviewPayloadView,
  RunOutcomeCountsView,
  JobLogEntryView
} from './ApplyPanel';
import type { ApplicationRow } from '../main/apply-queue';
import type { ApplyAnalytics } from '../main/apply-analytics';
import { ApplyErrorBoundary } from './apply-error-boundary';
import { submitFailureText } from './submit-error';
import AgentActivity, { type ActivityEventView } from './AgentActivity';
import { dropRunningActivity, runningExecutionIds } from './activity-stop';
import RunStatusCard from './RunStatusCard';
import { applyEventBelongsTo, RunDetachPill, runCounts } from './RunCard';
import RunProgressModal, { RunIndicator } from './RunProgressModal';
import { CoalescedDeltaBuffer } from './coalesced-delta-buffer';
import { MemoizedMessageRow } from './message-row';
import PlanCard from './PlanCard';
import type { PlanCard as PlanCardModel, PlanActionResult } from '../main/apply-plan';
import { deriveRunView, type RunView } from '../main/apply-run';
import { buildRunReport, startedAtFromRows, type RunReport } from '../main/run-report';
import SettingsModal, { type LicenseStatusView } from './SettingsModal';
import ActivationGate from './ActivationGate';
import { HeroCycle } from './HeroCycle';
import OnboardingWizard from './OnboardingWizard';
import { Switch } from './components/ui/switch';
import { Dialog, DialogContent, DialogTitle } from './components/ui/dialog';
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogAction
} from './components/ui/alert-dialog';

declare global {
  interface Window {
    jobly: JoblyApi;
  }
}

interface Message {
  role: 'user' | 'assistant';
  content: string;
  plan?: PlanCardModel;
  /**
   * Issue #283 D3: live-view identity. Rows the renderer APPENDED locally
   * (the streaming turn's user row + its assistant row) carry a unique
   * streaming key; rows loaded from the db don't (keyed by index instead).
   * The flush writes into the row whose streamKey === the active turn's key,
   * never "the last assistant row" — that's what merged consecutive replies
   * into one bubble whenever a late delta raced the next turn.
   */
  streamKey?: string;
}

// Chat layout redesign: small muted action row under each assistant reply
// (copy / thumbs up / thumbs down / retry / more), like the reference image.
function AssistantActions({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // clipboard unavailable — no-op
    }
  };
  return (
    <div className="assistant-actions">
      <button type="button" title="Copy" aria-label="Copy" onClick={copy}>
        <Copy size={13} aria-hidden="true" />
      </button>
      <button type="button" title="Good response" aria-label="Good response">
        <ThumbsUp size={13} aria-hidden="true" />
      </button>
      <button type="button" title="Bad response" aria-label="Bad response">
        <ThumbsDown size={13} aria-hidden="true" />
      </button>
      <button type="button" title="Retry" aria-label="Retry">
        <RefreshCw size={13} aria-hidden="true" />
      </button>
      <button type="button" title="More" aria-label="More">
        <MoreHorizontal size={13} aria-hidden="true" />
      </button>
      {copied && <span className="assistant-actions-copied">Copied</span>}
    </div>
  );
}

interface Conversation {
  id: number;
  title: string;
  created_at: string;
  updated_at?: string;
  /** First user message, truncated (~120 chars) — shown in the chat-history strip. */
  preview?: string;
}

/**
 * Sidebar date grouping: bucket a conversation's last-activity timestamp into
 * Today / Yesterday / Last 7 days / Last 30 days / Older. Calendar-day based
 * (local time), so "Yesterday" means the previous calendar day, not 24h ago.
 */
export function conversationBucket(updatedAt: string, now = new Date()): string {
  const t = new Date(String(updatedAt).replace(' ', 'T') + (String(updatedAt).includes('Z') ? '' : 'Z'));
  if (Number.isNaN(t.getTime())) return 'Older';
  const startOfDay = (d: Date): number =>
    Math.floor(new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() / 864e5);
  const days = startOfDay(now) - startOfDay(t);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days <= 7) return 'Last 7 days';
  if (days <= 30) return 'Last 30 days';
  return 'Older';
}
const BUCKET_ORDER = ['Today', 'Yesterday', 'Last 7 days', 'Last 30 days', 'Older'];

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
  // Issue #367: executions finalized by a run stop — late events from these
  // (the search pipeline keeps running after a stop) must never resurrect
  // their removed rows.
  const stoppedExecRef = useRef<Set<string>>(new Set());
  const [jobsOpen, setJobsOpen] = useState(false);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [jobsBusy, setJobsBusy] = useState(false);
  // Issue #273: fresh-sweep presentation state (banner + present-only rule).
  const [isFreshSweep, setIsFreshSweep] = useState(false);
  // Issue #375: the current result set came from a chat-initiated search —
  // display-only until the user confirms (plan/proceed), never auto-enqueued.
  const [isChatInitiated, setIsChatInitiated] = useState(false);
  const [seenSkipped, setSeenSkipped] = useState(0);
  // Issue #558: the feed served a cached snapshot during an outage — the
  // modal badges it ("stale feed"); stale results are never presented as live.
  const [jobsStale, setJobsStale] = useState(false);
  const [jobsStaleAgeS, setJobsStaleAgeS] = useState<number | null>(null);
  // Issue #558 §2: false = the feed sent NO server fit scores — the modal
  // says the rows are ranked locally (or unranked); never silently ranked.
  const [jobsServerScored, setJobsServerScored] = useState<boolean | undefined>(undefined);
  const [jobsError, setJobsError] = useState<string | null>(null);
  /** Issue #234: keywords kept from the failed search — shown on the panel's
   * error state so "I kept your keywords" points at real, visible state. */
  const [jobsErrorKeywords, setJobsErrorKeywords] = useState<string[]>([]);
  // v2 item 2: pipeline narration ("Searching job feeds…") shown inline in the
  // chat before the modal opens.
  const [statusLines, setStatusLines] = useState<string[]>([]);
  const [applyQueue, setApplyQueue] = useState<ApplicationRowView[]>([]);
  // Applications is a sidebar tab view (v0.4.0): switching tabs is the
  // minimize; the run state lives in applyQueue, so it survives tab switches.
  const [sidebarTab, setSidebarTab] = useState<'chat' | 'applications'>('chat');
  // Issue #263: rows per page for the Applications tab's numbered pagination.
  // Persisted as the 'applyPageSize' preference; invalid values fall back to
  // the 20 default.
  const [applyPageSize, setApplyPageSize] = useState<number>(20);
  const applyFillingRef = useRef<Set<string>>(new Set());
  // Batch 2: {runId, chatId} of the run bound to a chat (C-Hybrid step 9).
  // main sets it at apply:start and broadcasts it; apply activity events
  // re-keyed apply-<runId>-<jobId> route into that conversation's timeline.
  const [runChat, setRunChat] = useState<{ runId: string; chatId: number | null } | null>(null);
  const runChatRef = useRef<{ runId: string; chatId: number | null } | null>(null);
  runChatRef.current = runChat;
  // Final batch (C-Hybrid step 5): detached = run cards collapsed to a one-
  // line pill in the chat. The run keeps going in main; re-attach re-expands.
  // Reported to main (setRunAttached) so notifications only fire while the
  // user is NOT watching.
  const [runDetached, setRunDetached] = useState(false);
  // Tell main whether the run card is visible (notifications are suppressed
  // while attached). Also re-report when a run ends/starts (runChat changes).
  useEffect(() => {
    window.jobly.setRunAttached?.(!runDetached);
  }, [runDetached, runChat]);
  // Issue #283 D3: key of the turn whose stream is currently live. The delta
  // flush writes into that turn's own assistant row (matched by streamKey);
  // null = no live turn, so late deltas from a finished stream are dropped
  // instead of merging into the next reply's bubble.
  const streamingTurnRef = useRef<string | null>(null);
  // SmoothStream: reduced-motion preference as a ref so the activeId effect
  // (which builds the CoalescedDeltaBuffer) can read it without resubscribing
  // when the OS preference flips mid-session.
  const reducedMotionRef = useRef(false);
  // Issue #283 D3: the buffer is created per activeId (effect below); send()
  // resets it at turn start so a new turn never inherits the previous turn's
  // accumulated stream text.
  const deltaBufferRef = useRef<CoalescedDeltaBuffer | null>(null);
  // Issue #102: run progress modal — replaces per-step chat narration.
  const [runDismissed, setRunDismissed] = useState(false);
  // Issue #172: minimized = hidden while the run continues; the floating
  // RunIndicator re-opens it. Survives close/open — run state lives in the
  // queue broadcast, not the modal.
  const [runMinimized, setRunMinimized] = useState(false);
  // C-Hybrid flow step 1: the run modal only shows when a run went live in
  // THIS session (a live onApplyQueue broadcast). Recovered rows from a
  // previous session never pop the modal at launch.
  const [runLive, setRunLive] = useState(false);
  const [unansweredByJob, setUnansweredByJob] = useState<Map<string, string[]>>(new Map());
  // Explicit-count plan scope (#239 follow-up): the jobIds of the active plan
  // card, so the run modal counts "N of <plan size>" instead of the whole
  // queue. Cleared by an unscoped run start.
  const [planScope, setPlanScope] = useState<Set<string> | null>(null);
  // Issue #398: only the LATEST still-pending plan card is actionable. Older
  // pending cards keep their Cancel (resolves inline) but lose the live
  // Proceed, so a stale plan built from an earlier queue state can't be run.
  const latestPendingPlanId = React.useMemo(() => {
    let id: string | null = null;
    for (const m of messages) {
      if (m.plan && m.plan.status === 'pending') id = m.plan.id;
    }
    return id;
  }, [messages]);
  const runView: RunView = React.useMemo(
    () => deriveRunView(applyQueue as unknown as ApplicationRow[], unansweredByJob, planScope),
    [applyQueue, unansweredByJob, planScope]
  );
  // Actify replication #3: terminal run-report card. The run's started-at is
  // the updated_at of the oldest row that left 'queued' — pure derivation
  // from the same queue snapshot the modal already consumes.
  const runReport: RunReport | null = React.useMemo(() => {
    if (runView.phase !== 'complete') return null;
    const rows = applyQueue as unknown as ApplicationRow[];
    // Issue #283 D7: started-at derivation must (a) parse SQLite's
    // zone-less UTC datetime('now') strings as UTC — naive Date.parse read
    // them as local time and inflated durations by the zone offset — and
    // (b) ignore still-queued/excluded rows whose updated_at belongs to an
    // earlier session, not this run.
    const started = startedAtFromRows(rows);
    return buildRunReport(rows, {
      startedAt: Number.isFinite(started) ? started : Date.now(),
      endedAt: Date.now()
    });
  }, [runView.phase, applyQueue]);
  const [applyReview, setApplyReview] = useState<ReviewPayloadView | null>(null);
  // Issue #282 D6: a malformed apply:review payload (e.g. missing `fields`)
  // used to throw inside ApplyPanel and unmount the whole tree (white screen).
  // The guard below validates the payload at the boundary; when it is
  // unreadable the app stays alive and shows an inline review error instead.
  const [reviewError, setReviewError] = useState<string | null>(null);
  // Issue #123: human-in-the-loop blocker modal (CAPTCHA / OTP timeout).
  const [applyBlocker, setApplyBlocker] = useState<{ jobId: string; kind?: string; message: string } | null>(null);
  // Actify replication §1.4-2: remaining recovered blockers, surfaced one at
  // a time as the user continues through them.
  const [applyBlockerQueue, setApplyBlockerQueue] = useState<
    Array<{ jobId: string; kind?: string; message: string }>
  >([]);
  // Actify replication §1.4-1: last run's counts from the durable JSONL
  // ledger — recovered once on mount so a reload keeps the run narrative.
  const [lastRunOutcomes, setLastRunOutcomes] = useState<RunOutcomeCountsView | null>(null);
  // v8 QA D3: bumped when any learned answer is saved (panel or chat-driven).
  // Issue #148: the remembered-answers tab in Settings listens to the
  // apply:learned broadcast directly; this state remains as the wiring
  // contract pinned by tests/b2-b6-f1.test.ts.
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
  // Issue #112 defect 3 (qa-05): while a modal is open, keystrokes belong to
  // the modal. The composer is visibly blocked (disabled + dimmed) so typing
  // can never be silently discarded — the user can SEE it is not usable.
  const [modalOpen, setModalOpen] = useState(false);
  // UI round 2 #4: the Analytics button opens the analytics view (submission
  // stats from the apply queue) instead of Settings.
  // Issue #246: sidebar dialogs must REPLACE each other, never stack. Radix
  // only dismisses the top dialog on a pointer-down outside it — and for the
  // LOWER (trapped) dialog it does nothing, while keyboard activation (no
  // pointer event) dismisses nothing at all. The exclusion lives here, at
  // the state level: opening one closes the other.
  const [analyticsOpen, setAnalyticsOpen] = useState(false);
  const [inboxOpen, setInboxOpen] = useState(false);
  // Analytics layer (axis 4): the per-platform / failure-reason metrics from
  // the aggregator over the local journal + ledger (window.jobly.getAnalytics).
  const [analyticsByPlatform, setAnalyticsByPlatform] = useState<ApplyAnalytics | null>(null);
  const openAnalyticsDialog = async () => {
    setInboxOpen(false);
    setAnalyticsOpen(true);
    try {
      const r = (await window.jobly.getAnalytics?.()) as ApplyAnalytics | undefined;
      if (r) setAnalyticsByPlatform(r);
    } catch {
      setAnalyticsByPlatform(null);
    }
  };
  const openInboxDialog = () => {
    setAnalyticsOpen(false);
    setInboxOpen(true);
  };
  // UI round 2 #3: right-click context menu on a sidebar conversation.
  const [contextMenu, setContextMenu] = useState<{ id: number; title: string; x: number; y: number } | null>(null);
  // Audit #516: the context menu was mouse-only dismissible — Escape closes it.
  useEffect(() => {
    if (!contextMenu) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setContextMenu(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [contextMenu]);
  // Sidebar round: chat search filter, inline rename state, collapse state.
  const [chatFilter, setChatFilter] = useState('');
  const [renamingId, setRenamingId] = useState<number | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  // Issue #138: draggable divider between sidebar and chat — width persisted
  // via the settings store, applied only while wide + expanded (the collapse
  // rail and the #136 narrow mode keep their fixed widths).
  const [sidebarWidth, setSidebarWidth] = useState<number>(DEFAULT_SIDEBAR_WIDTH);
  // Issue #136: the sidebar has a fixed 240px width and the chat column has
  // intrinsic min-content widths, so below SIDEBAR_BREAKPOINT the flex row
  // overflows and the sidebar gets clipped off-screen entirely. Below the
  // breakpoint the sidebar auto-collapses to the icon rail (never removed)
  // and re-expands as an overlay; the user's manual collapse preference is
  // only applied while wide.
  const SIDEBAR_BREAKPOINT = 640;
  const [narrow, setNarrow] = useState(
    () => typeof window !== 'undefined' && window.innerWidth < SIDEBAR_BREAKPOINT
  );
  const [narrowOverlay, setNarrowOverlay] = useState(false);
  useEffect(() => {
    const onResize = () => setNarrow(window.innerWidth < SIDEBAR_BREAKPOINT);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const [appVersion, setAppVersion] = useState('');
  // Auto-update (v0.3.3): 'ready' shows the "Update ready" banner. User choice:
  // installing requires consent — "Restart to update" installs now, "Not now"
  // dismisses for the session (a later re-offer never forces anything).
  const [updateReady, setUpdateReady] = useState(false);
  const [updateDismissed, setUpdateDismissed] = useState(false);
  useEffect(() => {
    let disposed = false;
    window.jobly
      .getUpdateState?.()
      .then((s) => {
        if (!disposed && (s as { status?: string } | null)?.status === 'ready') setUpdateReady(true);
      })
      .catch(() => {});
    const off = window.jobly.onUpdateState?.((s) => {
      if ((s as { status?: string } | null)?.status === 'ready') setUpdateReady(true);
    });
    // "Not now" from any window hides every banner for this session.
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
      // nothing to install (stale banner) — leave the state as-is
    }
  };
  const notNowUpdate = async (): Promise<void> => {
    setUpdateDismissed(true);
    try {
      await window.jobly.dismissUpdate?.();
    } catch {
      // dismissal is best-effort; the local state already hides the banner
    }
  };
  // UI round 2 #6: 'dark' (default) | 'light' — persisted via the settings store.
  const [theme, setTheme] = useState<'dark' | 'light'>(() =>
    (document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark')
  );
  // 'unknown' until the first checkApplyGate resolves — banner hidden then.
  const [gateBlocked, setGateBlocked] = useState<string[] | null | 'unknown'>('unknown');
  // Issue #153: selected named Chrome profile for apply runs ('default' = legacy).
  const [applyProfile, setApplyProfile] = useState('default');
  // null = onboarding not started yet / done; 'wizard' = show it
  const [onboarding, setOnboarding] = useState<'pending' | 'wizard' | 'done'>('pending');
  const listRef = useRef<HTMLDivElement>(null);

  // Issue #523: the launch key gate. While main reports the gate ENFORCING
  // (a released build) with no valid license activated, App renders the
  // ActivationGate instead of the workspace; dev/QA runs report
  // gateEnabled:false and never see it. IPC failure fails OPEN — a broken
  // license read must never lock a working install out.
  const [licenseGate, setLicenseGate] = useState<
    { state: 'checking' } | { state: 'locked'; status: LicenseStatusView } | { state: 'unlocked' }
  >({ state: 'checking' });
  useEffect(() => {
    let alive = true;
    const statusPromise = window.jobly.licenseStatus?.();
    if (!statusPromise) {
      setLicenseGate({ state: 'unlocked' });
      return undefined;
    }
    statusPromise
      .then((s) => {
        if (!alive) return;
        const st = s as LicenseStatusView | null;
        if (st?.gateEnabled && !st?.activated) setLicenseGate({ state: 'locked', status: st });
        else setLicenseGate({ state: 'unlocked' });
      })
      .catch(() => {
        if (alive) setLicenseGate({ state: 'unlocked' });
      });
    return () => {
      alive = false;
    };
  }, []);

  // r43: the empty-state hero phrases — the cycler is PURE CSS now
  // (HeroCycle + the hero-fade keyframes): no JS typing, no JS cycling,
  // deterministic timing; reduced motion shows one phrase statically via
  // the stylesheet. The phrases remain the configurable content source.
  const EMPTY_PHRASES = [
    'Chat with us to get started',
    'Find your next role',
    'Track your applications',
    'Polish your resume',
    'Land the interview',
  ];
  // Issue #147 follow-up (r43: still needed for the CHAT seam — the hero
  // cycler itself is CSS-driven now): the motion preference must be tracked
  // reactively — a media-query listener re-runs when the preference flips so
  // the chat's reduced-motion handling never goes stale.
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (e: MediaQueryListEvent) => {
      reducedMotionRef.current = e.matches;
    };
    reducedMotionRef.current = mq.matches;
    // addEventListener is the modern API; addListener covers older Chromium.
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    mq.addListener(onChange);
    return () => mq.removeListener(onChange);
  }, []);

  const refreshGate = async () => {
    const g = (await window.jobly.checkApplyGate()) as { ok: boolean; blocked?: string[] };
    setGateBlocked(g?.ok ? null : (g?.blocked ?? null));
  };

  const openSettings = (tab: string) => {
    setSettingsTab(tab);
    setSettingsOpen(true);
    setModalOpen(true);
  };

  const refreshConversations = async () => {
    setConversations(await window.jobly.listConversations());
  };

  // Sidebar round: commit an inline rename (Enter) or cancel it (Esc).
  const commitRename = async () => {
    if (renamingId === null) return;
    const title = renameValue.trim();
    setRenamingId(null);
    if (!title) return;
    await window.jobly.renameConversation(renamingId, title);
    await refreshConversations();
  };

  // Item 7: a persistent "Jobs for you" entry point — clicking it re-opens
  // the panel with the latest fetched jobs even after it was closed.
  const openJobsPanel = async () => {
    try {
      const latest = (await window.jobly.getLatestJobs()) as
        | { jobs?: Job[]; error?: string; keywords?: string[]; freshSweep?: boolean; chatInitiated?: boolean; seenSkipped?: number; stale?: boolean; cachedAgeS?: number | null; serverScored?: boolean }
        | null;
      setJobsError(latest?.error ?? null);
      setJobsErrorKeywords(latest?.keywords ?? []);
      setJobs(latest?.jobs ?? []);
      // Issue #273: the snapshot remembers whether it came from a sweep so
      // the reopen shows the same banner + present-only semantics.
      setIsFreshSweep(latest?.freshSweep === true);
      // Issue #375: the snapshot also remembers a chat-initiated search's
      // display-only semantics across reopen.
      setIsChatInitiated(latest?.chatInitiated === true);
      setSeenSkipped(typeof latest?.seenSkipped === 'number' ? latest.seenSkipped : 0);
      // Issue #558: the reopen badge — a stale snapshot stays badged on reopen.
      setJobsStale(latest?.stale === true);
      setJobsStaleAgeS(typeof latest?.cachedAgeS === 'number' ? latest.cachedAgeS : null);
      // Issue #558 §2: the no-score ranking notice survives reopen too.
      setJobsServerScored(typeof latest?.serverScored === 'boolean' ? latest.serverScored : undefined);
    } catch {
      setJobs([]);
      setJobsErrorKeywords([]);
    }
    setJobsOpen(true);
  };

  // UI round 2 #6: apply the theme to <html data-theme> and persist it.
  const applyTheme = (next: 'dark' | 'light', persist: boolean) => {
    setTheme(next);
    document.documentElement.setAttribute('data-theme', next);
    if (persist) void window.jobly.setPreference('theme', next);
  };

  // UI round 2 #3 → fix 5: right-click on a chat → shadcn AlertDialog confirm →
  // delete chat + messages (replaces window.confirm, which rendered as an
  // ugly default dialog in Electron).
  const [pendingDelete, setPendingDelete] = useState<{ id: number; title: string } | null>(null);
  const deleteConversation = async (id: number) => {
    await window.jobly.deleteConversation(id);
    setContextMenu(null);
    setPendingDelete(null);
    if (activeId === id) {
      // A deleted active chat clears the message pane (nothing to fall back to).
      setActiveId(null);
      setMessages([]);
    }
    await refreshConversations();
  };

  const clearChatHistory = async () => {
    for (const c of conversations) {
      if (c.id !== activeId) await window.jobly.deleteConversation(c.id);
    }
    await refreshConversations();
  };

  // V14-1 (approve-inverted queue): search results are queued by default —
  // every fetched job is auto-enqueued (enqueueJob is idempotent on job_id,
  // so re-fetched jobs just update their row) and the apply queue is shown.
  // Consent rule: enqueueing NEVER starts the apply run — runs start from an
  // explicit chat command (C-Hybrid flow step 2) or the plan card's Proceed;
  // startApply remains only for the profile-in-use blocker's Retry path.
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
    // Issue #153: pass the selected named Chrome profile through the run API.
    // Actify replication #4: a profile-in-use pre-flight block surfaces as a
    // dialog instead of a silent no-op (the run never started).
    const outcome = (await window.jobly.startApply({ profileId: applyProfile })) as {
      ok: boolean;
      blocked?: string[];
      error?: string;
    };
    if (!outcome?.ok && outcome?.blocked?.includes('profile-in-use')) {
      setApplyBlocker({
        jobId: '',
        kind: 'profile-in-use',
        message: 'Chrome profile in use — close other Jobly-launched Chrome windows or retry.'
      });
      return;
    }
    // Unscoped explicit run — the whole queue is the scope again.
    setPlanScope(null);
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
        setSubmitError(result?.error || submitFailureText('submit', new Error()));
        return;
      }
      setApplyQueue((await window.jobly.getApplyQueue()) as ApplicationRowView[]);
      setApplyReview(null);
    } catch (err) {
      setSubmitError(submitFailureText('submit', err));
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
      setSubmitError(submitFailureText('cancel', err));
    }
  };

  // PR-C: verify/resolve an unknown-submit row — auto-verify (page + inbox)
  // or an explicit user outcome; refresh the queue either way.
  const verifyUnknown = async (jobId: string, outcome?: 'submitted' | 'not-applied') => {
    try {
      if (outcome) {
        await window.jobly.resolveUnknownSubmit(jobId, outcome);
      } else {
        await window.jobly.verifyUnknownSubmit(jobId);
      }
    } catch {
      // IPC errors are non-fatal — the queue refresh below shows the state.
    }
    setApplyQueue((await window.jobly.getApplyQueue()) as ApplicationRowView[]);
  };

  const retryApplication = async (jobId: string) => {
    await window.jobly.retryApplication(jobId);
    // Issue #418: Retry's run scope is the retried row ONLY — the run modal
    // shows "1 of 1" for that job, never the whole queue as queued-to-follow.
    setPlanScope(new Set([jobId]));
    setApplyQueue((await window.jobly.getApplyQueue()) as ApplicationRowView[]);
  };

  // Issue #188: remove a failed/cancelled row from the queue entirely.
  const removeApplication = async (jobId: string) => {
    await window.jobly.removeApplication(jobId);
    setApplyQueue((await window.jobly.getApplyQueue()) as ApplicationRowView[]);
  };

  // Issue #457: correct a submitted row — owner-confirmed by reason; the
  // audit trail records the claim + the correction and the listing becomes
  // re-queueable. The result flows back to the row's correction strip.
  const correctApplication = async (jobId: string, reason: string) => {
    const res = (await window.jobly.correctApplication(jobId, reason)) as {
      ok: boolean;
      error?: string;
    };
    setApplyQueue((await window.jobly.getApplyQueue()) as ApplicationRowView[]);
    return res;
  };

  // Issue #172: global stop — cancel the current job AND every queued job.
  // The modal's confirm step has already happened; the main handler does the
  // cancel-all and broadcasts the queue, which drives the "run stopped" end
  // state (every row terminal → phase 'complete').
  const stopEntireRun = async () => {
    try {
      await window.jobly.cancelAllApplications();
      setApplyQueue((await window.jobly.getApplyQueue()) as ApplicationRowView[]);
      // Issue #340 (defect B): a stop ends the run — drop runLive so the
      // overlay closes even when no new broadcast keeps it alive. Stale rows
      // from a previous session must never re-arm it.
      window.jobly
        .getRunLive?.()
        .then((r) => setRunLive(!!(r as { live?: boolean } | null)?.live))
        .catch(() => setRunLive(false));
    } catch (err) {
      setSubmitError(submitFailureText('stop', err));
    }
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
    // C-Hybrid flow step 1: the app opens STRAIGHT to chat — nothing modal at
    // launch. The mount-time queue load feeds the ledger only; the run modal
    // opens exclusively from a live onApplyQueue broadcast below (a run live
    // in THIS session), never from rows recovered from a previous session.
    window.jobly.getApplyQueue().then((rows) => setApplyQueue(rows as ApplicationRowView[]));
    // Issue #340 (defect B): seed runLive from main's control table (the
    // authority). A queue broadcast alone can't distinguish a live run from
    // rows recovered from a previous session — the source of the stale
    // "Applying to jobs" overlay that survived relaunch.
    window.jobly
      .getRunLive?.()
      .then((r) => {
        if (!(r as { live?: boolean } | null)?.live) setRunLive(false);
      })
      .catch(() => {});
    // Final batch: notification click → main broadcasts apply:reattach —
    // focuses the app and re-attaches the pill.
    const unsubReattach = window.jobly.onReattach?.(() => setRunDetached(false));
    // Actify replication §1.4-2: re-show any unresolved blocker modal from
    // main's persisted registry — a reload must not hide a waiting blocker.
    // The modal shows one at a time; remaining ones queue in this state.
    window.jobly
      .getOutstandingBlockers?.()
      .then((list) => {
        const blockers = (list ?? []) as Array<{ jobId: string; kind?: string; message: string }>;
        if (blockers.length > 0) setApplyBlockerQueue(blockers);
      })
      .catch(() => {});
    // Actify replication §1.4-1: recover the last run's counts from the
    // durable ledger on startup (a reload doesn't lose the narrative).
    window.jobly
      .getRunOutcomes?.()
      .then((c) => setLastRunOutcomes((c as RunOutcomeCountsView) ?? null))
      .catch(() => {});
    // v2: gate + onboarding bootstrap — wizard shows on first launch only.
    void refreshGate();
    // UI round 2 #6: apply the persisted theme on launch (default dark).
    window.jobly
      .getPreference('theme')
      .then((t) => {
        const next = t === 'light' ? 'light' : 'dark';
        setTheme(next);
        document.documentElement.setAttribute('data-theme', next);
      })
      .catch(() => document.documentElement.setAttribute('data-theme', 'dark'));
    window.jobly
      .getPreference('sidebarCollapsed')
      .then((v) => setSidebarCollapsed(v === true))
      .catch(() => setSidebarCollapsed(false));
    // Issue #138: restore the user's splitter width (clamped on parse).
    window.jobly
      .getPreference('sidebarWidth')
      .then((v) => setSidebarWidth(parseSidebarWidth(v)))
      .catch(() => setSidebarWidth(DEFAULT_SIDEBAR_WIDTH));
    // Issue #263: restore the Applications tab's page size (default 20;
    // anything but the allowed sizes falls back).
    window.jobly
      .getPreference('applyPageSize')
      .then((v) => {
        const n = Number(v);
        setApplyPageSize([20, 25, 50, 100].includes(n) ? n : 20);
      })
      .catch(() => setApplyPageSize(20));
    window.jobly
      .getAppVersion?.()
      .then((v: string) => setAppVersion(v))
      .catch(() => setAppVersion(''));
    window.jobly
      .getSettings()
      .then((s) => {
        const status = (s as { onboardingStatus?: string } | null)?.onboardingStatus;
        setOnboarding(status === 'completed' || status === 'skipped' ? 'done' : 'wizard');
      })
      .catch(() => setOnboarding('done'));
    const unsubJobs = window.jobly.onJobResults((results) => {
      const r = results as
        | { jobs?: Job[]; error?: string; keywords?: string[]; freshSweep?: boolean; chatInitiated?: boolean; seenSkipped?: number; stale?: boolean; cachedAgeS?: number | null; serverScored?: boolean }
        | null;
      // Modal opens only AFTER the status lines have narrated the work.
      setStatusLines([]);
      // Issue #273: a fresh-sweep payload is PRESENTATION-ONLY — it opens the
      // panel with the banner, but auto-enqueue (V14-1) is bypassed: nothing
      // is queued from a sweep until the user says so (act-or-ask contract).
      const isFresh = r?.freshSweep === true;
      // Issue #375: a chat-initiated search is display-only — nothing is
      // queued until the user confirms through the plan/proceed flow.
      const isChatInitiated = r?.chatInitiated === true;
      setIsFreshSweep(isFresh);
      setIsChatInitiated(isChatInitiated);
      setSeenSkipped(typeof r?.seenSkipped === 'number' ? r.seenSkipped : 0);
      // Issue #558: carry the feed's stale flag + cache age to the modal badge.
      setJobsStale(r?.stale === true);
      setJobsStaleAgeS(typeof r?.cachedAgeS === 'number' ? r.cachedAgeS : null);
      // Issue #558 §2: carry the no-score ranking flag to the modal notice.
      setJobsServerScored(typeof r?.serverScored === 'boolean' ? r.serverScored : undefined);
      if (r?.error) {
        setJobsError(r.error);
        // Issue #234: the failure payload carries the kept keywords.
        setJobsErrorKeywords(r.keywords ?? []);
        setJobs([]);
      } else {
        setJobsError(null);
        setJobsErrorKeywords([]);
        setJobs(r?.jobs ?? []);
        // V14-1: fetched jobs auto-enqueue into the apply queue (queued by
        // default) — no approve step. Fresh-sweep and chat-initiated results
        // never auto-enqueue (act-or-ask / issue #375).
        if (!isFresh && !isChatInitiated) void autoEnqueueJobs(r?.jobs ?? []);
      }
      setJobsBusy(false);
      // Issue #386: a fresh-sweep payload (silent launch sweep / chat sweep) is
      // DISPLAY-ONLY — the results land in the panel state and the Jobs entry
      // point opens them on demand, but the modal never auto-opens over chat
      // (#375/#382 display-only rules; a virgin profile gets chat, not modals).
      if (!isFresh) setJobsOpen(true);
    });
    const unsubQueue = window.jobly.onApplyQueue((rows) => {
      const next = (rows as ApplicationRowView[]) ?? [];
      setApplyQueue(next);
      // Auto-select Applications only on a new filling transition (a job
      // newly in `filling`). A user who switches to Chat stays there until
      // the next job starts filling.
      const fillingIds = new Set(
        next.filter((r) => r.state === 'filling').map((r) => r.job_id)
      );
      if ([...fillingIds].some((id) => !applyFillingRef.current.has(id))) {
        // Issue #354: a chat-bound run renders its cards in the chat thread —
        // never yank the user off the conversation they started it from. Only
        // panel-initiated runs (runChat null) switch to Applications.
        if (!runChatRef.current) setSidebarTab('applications');
        // Issue #102: a new run re-opens the progress modal even if the
        // previous run's end state was dismissed.
        setRunDismissed(false);
      }
      // A live broadcast means a run exists in this session — the modal may
      // show (and a completing broadcast keeps the end state visible).
      // Issue #340 (defect B): the broadcast alone isn't proof of a live run
      // (an exclusion toggle also broadcasts); ask main's control table.
      window.jobly
        .getRunLive?.()
        .then((r) => setRunLive(!!(r as { live?: boolean } | null)?.live))
        .catch(() => setRunLive(true));
      // Issue #551 (the stale "Last run" header): the counts were fetched
      // ONCE on mount and never refreshed — the header kept showing the
      // previous session's ledger after new runs (r47 Axis 4). Every queue
      // broadcast accompanies the same terminal transitions the ledger
      // records, so re-read the ledger counts here.
      window.jobly
        .getRunOutcomes?.()
        .then((c) => setLastRunOutcomes((c as RunOutcomeCountsView) ?? null))
        .catch(() => {});
      applyFillingRef.current = fillingIds;
    });
    const unsubRunChat = window.jobly.onRunChat?.((run) => {
      // Issue #354: update the ref synchronously too — the apply:queue handler
      // below runs in the same tick in real broadcasts and must see the
      // binding to know it must not yank the sidebar / open the run modal.
      runChatRef.current = (run as { runId: string; chatId: number | null } | null) ?? null;
      setRunChat(runChatRef.current);
    });
    const unsubReview = window.jobly.onApplyReview((payload) => {
      // Issue #282 D6: validate before touching state — a payload without the
      // fields/unmapped arrays (or null) must degrade to an inline review
      // error, never throw inside ApplyPanel (that unmounted the whole app).
      const p = payload as Partial<ReviewPayloadView> | null;
      // null is not a review at all — ignore it silently (nothing changed).
      if (!p) return;
      if (
        typeof p.jobId !== 'string' ||
        !Array.isArray(p.fields) ||
        !Array.isArray(p.unmapped)
      ) {
        const what = `missing ${typeof p.jobId !== 'string' ? 'jobId' : ''}${
          !Array.isArray(p.fields) ? `${typeof p.jobId !== 'string' ? ' + ' : ''}fields` : ''
        }${!Array.isArray(p.unmapped) ? ' unmapped' : ''}`;
        setReviewError(`The review dialog received an unreadable payload (${what}). The run is paused for your review — retry or restart it from the Applications panel.`);
        return;
      }
      setReviewError(null);
      setApplyReview(p as ReviewPayloadView);
      // Issue #187: remember each job's unanswered required fields so the run
      // modal can enumerate them at the review stage.
      setUnansweredByJob((prev) => {
        const next = new Map(prev);
        next.set(p.jobId, p.unansweredRequired ?? []);
        return next;
      });
    });
    // Issue #123: human-in-the-loop blocker (CAPTCHA to solve / OTP not found).
    // A modal shows the message; Continue releases the paused run.
    const unsubBlocker = window.jobly.onApplyBlocker?.((blocker) => {
      const b = blocker as { jobId: string; message: string };
      setApplyBlocker(b);
    });
    const unsubLearned = window.jobly.onLearnedSaved?.(() => {
      setLearnedRefreshKey((k) => k + 1);
    });
    // Issue #183: coalesce streaming deltas — flush at most once per
    // animation frame, and always flush on stream end.
    // Issue #283 D3: the flush writes into the ACTIVE TURN's own row
    // (matched by streamKey) — never "the last assistant row". A late delta
    // from a finished turn (IPC dispatch after the sendMessage reply) is
    // dropped: its turn key no longer matches, so it can't merge this turn's
    // text into the next reply's bubble.
    const deltaBuffer = new CoalescedDeltaBuffer((content) => {
      const key = streamingTurnRef.current;
      if (key === null) return; // turn finalized — late deltas are dropped
      setMessages((prev) => {
        // Only this turn's ASSISTANT row carries the stream text (the user
        // row shares the turn key; it must never be rewritten).
        if (!prev.some((m) => m.streamKey === key && m.role === 'assistant')) {
          // The turn's assistant row isn't there yet (or was replaced) —
          // append it so the stream has a stable target.
          return [...prev, { role: 'assistant', content, streamKey: key }];
        }
        return prev.map((m) =>
          m.streamKey === key && m.role === 'assistant' ? { ...m, content } : m
        );
      });
    }, undefined, undefined, {
      // SmoothStream: reduced motion bypasses the word-boundary reveal —
      // text appears immediately (read via a ref so the activeId effect
      // doesn't resubscribe when the preference flips mid-session).
      reducedMotion: () => reducedMotionRef.current
    });
    const unsub = window.jobly.onDelta((convId, delta) => {
      if (convId !== activeId) return;
      deltaBuffer.push(delta);
    });
    deltaBufferRef.current = deltaBuffer;
    const unsubStatus = window.jobly.onChatStatus((text) => {
      setStatusLines((prev) => [...prev, text]);
    });
    // Issue #367: the control-plane stop transaction ends the run — finalize
    // every still-"running" chat activity row (the stale "Searching job feeds"
    // line) and drop stale status narration. Late events from the stopped
    // executions are suppressed above, so the rows never come back.
    const unsubRunStopped = window.jobly.onRunStopped?.(() => {
      setActivityEvents((prev) => {
        const stopped = runningExecutionIds(prev);
        if (stopped.size > 0) {
          stoppedExecRef.current = new Set([...stoppedExecRef.current, ...stopped]);
        }
        return dropRunningActivity(prev);
      });
      setStatusLines([]);
    });
    // Issue #560: a main-process-initiated assistant message (the plain-words
    // run report) appends to the conversation it belongs to when that
    // conversation is open. Other conversations see it on open — it's
    // persisted by the main process before the push.
    const unsubAssistantMessage = window.jobly.onAssistantMessage?.((payload) => {
      if (payload.conversationId !== activeId) return;
      setMessages((prev) => [
        ...prev,
        { role: 'assistant' as const, content: payload.message.content }
      ]);
    });
    // Round 3: subscribe to the agent activity stream. The subscribe reply is
    // the current snapshot (reconnect support); then events stream in.
    // Bug fix (activity persists into new chats): events are scoped by
    // executionId — chat turns are `chat-<conversationId>-…`, job searches
    // `search-<conversationId>-…`, applies `<jobId>`. Only events belonging to
    // the active conversation (or non-chat executions like applies, which are
    // global) are shown; the snapshot is filtered the same way so reopening a
    // conversation never replays another chat's tree. A brand-new chat
    // (activeId null) shows nothing until its first turn runs.
    const belongsToActive = (executionId: string): boolean => {
      // Batch 2 (C-Hybrid step 9): apply events re-keyed `apply-<runId>-<jobId>`
      // route into the run's owning conversation (runChatRef); run-less apply
      // events (panel runs) stay global; chat-/search- scope by conversation.
      return applyEventBelongsTo(executionId, runChatRef.current, activeId);
    };
    let unsubActivity: (() => void) | undefined;
    void window.jobly.getAgentActivitySnapshot().then((snapshot) => {
      const all = ((snapshot ?? []) as ActivityEventView[]) || [];
      setActivityEvents(all.filter((e) => belongsToActive(e.executionId)));
      unsubActivity = window.jobly.onAgentActivity((event) => {
        const e = event as ActivityEventView;
        if (!e || typeof e.executionId !== 'string') return;
        // Issue #367: events from an execution the user stopped are stale —
        // never resurrect its removed rows.
        if (stoppedExecRef.current.has(e.executionId)) return;
        if (!belongsToActive(e.executionId)) return;
        setActivityEvents((prev) => {
          // Fix 4: the main-process tracker pairs tool_call→completed/failed by
          // mutating the row and re-emitting it. Upsert on
          // executionId+operation+timestamp so the rebroadcast REPLACES the
          // running row — appending left the original row stuck "running"
          // forever (orphaned animated dot after every turn).
          const idx = prev.findIndex(
            (p) =>
              p.executionId === e.executionId &&
              p.operation === e.operation &&
              p.timestamp === e.timestamp
          );
          if (idx === -1) return [...prev, e];
          const next = prev.slice();
          next[idx] = e;
          return next;
        });
      });
    });
    return () => {
      deltaBuffer.dispose();
      if (deltaBufferRef.current === deltaBuffer) deltaBufferRef.current = null;
      unsub();
      unsubJobs();
      unsubQueue();
      unsubRunChat?.();
      unsubReview();
      unsubBlocker?.();
      unsubLearned?.();
      unsubStatus();
      unsubRunStopped?.();
      unsubAssistantMessage?.();
      unsubActivity?.();
      unsubReattach?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [messages]);

  const openConversation = async (id: number) => {
    setSidebarTab('chat');
    setActiveId(id);
    // Bug fix (activity persists into new chats): activity events carry an
    // executionId scoped to the conversation that produced them — switching
    // conversations must clear the view so another chat's tree never leaks in.
    // Live events are dropped below while the fetch resolves.
    setActivityEvents([]);
    const { messages: msgs } = await window.jobly.loadConversation(id);
    setMessages(msgs.map((m: MessageRow) => ({ role: m.role, content: m.content })));
  };

  const newChat = () => {
    setSidebarTab('chat');
    setActiveId(null);
    setMessages([]);
    setActivityEvents([]);
  };

  const send = async () => {
    const text = input.trim();
    if (!text || streaming) return;
    setInput('');
    setStreaming(true);
    // Issue #283 D3: each turn owns its rows via a unique streamKey — the
    // delta flush targets THIS turn's assistant row only, and the buffer's
    // accumulated text resets so turn 2's flushes never carry turn 1's text.
    const turnKey = `turn-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    streamingTurnRef.current = turnKey;
    deltaBufferRef.current?.reset();
    setMessages((prev) => [
      ...prev,
      { role: 'user' as const, content: text, streamKey: turnKey }
    ]);

    try {
      let convId = activeId;
      if (convId === null) {
        const conv = await window.jobly.createConversation();
        convId = conv.id;
        setActiveId(convId);
        await refreshConversations();
      }
      const { assistant, plan } = (await window.jobly.sendMessage(convId as number, text)) as {
        assistant: { content: string };
        plan?: PlanCardModel | null;
      };
      await refreshConversations();
      // Issue #363: the stream has ended, but the reveal may still be draining
      // (a large tail delta, or a backlog the reveal never caught up on).
      // Hand the remaining text to the SAME paced reveal instead of dumping
      // the persisted message into the row at once — the row keeps revealing
      // word-by-word, and only when the reveal drains does the persisted
      // message (with the plan card, if any) replace it and the turn finalize.
      deltaBufferRef.current?.finish(() => {
        setMessages((prev) => {
          const withPlan = plan
            ? { role: 'assistant' as const, content: assistant.content, plan, streamKey: turnKey }
            : { role: 'assistant' as const, content: assistant.content, streamKey: turnKey };
          if (prev.some((m) => m.streamKey === turnKey && m.role === 'assistant')) {
            return prev.map((m) =>
              m.streamKey === turnKey && m.role === 'assistant' ? withPlan : m
            );
          }
          return [...prev, withPlan];
        });
        // Turn finalized: late deltas from this stream are dropped from here on.
        // Guard: if a new turn already started (reset() fires this onComplete
        // synchronously), the row swap still lands but the new turn keeps the
        // streaming state.
        if (streamingTurnRef.current === turnKey) {
          streamingTurnRef.current = null;
          setStreaming(false);
        }
      });
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        { role: 'assistant', content: `Error: ${(err as Error).message}` }
      ]);
      // Turn finalized: late deltas from this stream are dropped from here on.
      streamingTurnRef.current = null;
      setStreaming(false);
    }
  };

  const handlePlanAction = async (
    action: 'proceed' | 'cancel',
    plan: PlanCardModel
  ): Promise<PlanActionResult | void> => {
    const res = (await (action === 'proceed'
      ? window.jobly.proceedPlan(plan.id, { conversationId: activeId ?? undefined })
      : window.jobly.cancelPlan(plan.id, { conversationId: activeId ?? undefined }))) as
      | (PlanActionResult & { assistant?: { content: string } })
      | undefined;
    if (res?.assistant?.content) {
      setMessages((prev) => [...prev, { role: 'assistant', content: res.assistant!.content }]);
    }
    // Plan scope for the run modal: a started plan scopes the run view to its
    // jobs ("N of 3"); a cancelled plan releases the scope.
    if (action === 'proceed' && res?.ok && res.plan?.jobs.length) {
      setPlanScope(new Set(res.plan.jobs.map((j) => j.jobId)));
    } else if (action === 'cancel') {
      setPlanScope(null);
    }
    return (
      res ?? {
        ok: true,
        message:
          action === 'cancel'
            ? 'Cancelled — nothing was started.'
            : 'Started — watch the run progress for each step.',
        plan
      }
    );
  };

  // Fix 1: real analytics dashboard — derived from the live apply queue.
  // Issue #245: the live queue is not the whole story — the durable
  // run-outcomes ledger (run_outcomes.jsonl) records every terminal outcome
  // and survives restarts, row removals and sweeps that the queue rows do
  // not. Reconcile: each tile takes the MAX of live-queue and ledger counts.
  // max() can never double-count once queue states persist correctly (the
  // two sources then agree), and it restores the ledger's counts when the
  // rows are gone (post-restart on the QA build, or after a Remove).
  const analytics = (() => {
    const count = (state: string) => applyQueue.filter((r) => r.state === state).length;
    const withLedger = (live: number, ledger: number | undefined) =>
      lastRunOutcomes && typeof ledger === 'number' ? Math.max(live, ledger) : live;
    const submitted = withLedger(count('submitted'), lastRunOutcomes?.submitted);
    const failed = withLedger(count('failed'), lastRunOutcomes?.failed);
    // r20d/#458: corrected false positives — never counted as submitted (the
    // ledger reversal makes the newest record 'corrected'), surfaced as their
    // own tile so the integrity story is visible. Corrected rows are REMOVED
    // from the queue, so the durable ledger is the only source.
    const corrected = lastRunOutcomes?.corrected ?? 0;
    const queued = count('queued');
    const awaitingReview = count('awaiting-review');
    const interview = count('interview');
    const finished = submitted + failed;
    const successRate = finished === 0 ? null : Math.round((submitted / finished) * 100);
    // 14-day activity buckets (applications touched per day).
    const days: Array<{ label: string; count: number; iso: string }> = [];
    for (let i = 13; i >= 0; i--) {
      const d = new Date(Date.now() - i * 864e5);
      const iso = d.toISOString().slice(0, 10);
      days.push({
        label: d.toLocaleDateString(undefined, { weekday: 'short' }).slice(0, 2),
        iso,
        count: applyQueue.filter((r) => (r.updated_at || r.created_at || '').slice(0, 10) === iso)
          .length
      });
    }
    const maxDay = Math.max(1, ...days.map((d) => d.count));
    const sessions = [...applyQueue]
      .sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''))
      .slice(0, 6);
    return { submitted, failed, corrected, queued, awaitingReview, interview, successRate, days, maxDay, sessions };
  })();

  const toggleSidebar = () => {
    // Issue #136: in narrow mode the toggle opens/closes the overlay rail and
    // must not touch the persisted preference (which only applies while wide).
    if (narrow) {
      setNarrowOverlay((prev) => !prev);
      return;
    }
    setSidebarCollapsed((prev) => {
      const next = !prev;
      void window.jobly.setPreference('sidebarCollapsed', next);
      return next;
    });
  };

  // Issue #138: splitter drag. Width is tracked during the drag and committed
  // to the settings store once, on pointerup (no write per move event).
  const dragState = useRef<{ startX: number; startWidth: number } | null>(null);
  const onResizeStart = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return;
    dragState.current = { startX: e.clientX, startWidth: sidebarWidth };
    // Pointer capture keeps the drag alive when the cursor outruns the 6px
    // strip; guarded because jsdom (tests) doesn't implement it.
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* capture unavailable — drag still works while over the handle */
    }
  };
  const onResizeMove = (e: React.PointerEvent<HTMLDivElement>): void => {
    const d = dragState.current;
    if (!d) return;
    setSidebarWidth(clampSidebarWidth(d.startWidth + (e.clientX - d.startX)));
  };
  const onResizeEnd = (): void => {
    if (!dragState.current) return;
    dragState.current = null;
    void window.jobly.setPreference('sidebarWidth', sidebarWidth);
  };
  const resetSidebarWidth = (): void => {
    setSidebarWidth(DEFAULT_SIDEBAR_WIDTH);
    void window.jobly.setPreference('sidebarWidth', DEFAULT_SIDEBAR_WIDTH);
  };

  // Group filtered conversations under date headings (item 2).
  const filteredConversations = conversations.filter((c) =>
    c.title.toLowerCase().includes(chatFilter.trim().toLowerCase())
  );
  const grouped: Array<{ bucket: string; items: Conversation[] }> = [];
  for (const c of filteredConversations) {
    const bucket = conversationBucket(c.updated_at ?? c.created_at);
    const g = grouped.find((x) => x.bucket === bucket);
    if (g) g.items.push(c);
    else grouped.push({ bucket, items: [c] });
  }
  grouped.sort((a, b) => BUCKET_ORDER.indexOf(a.bucket) - BUCKET_ORDER.indexOf(b.bucket));

  // Issue #136: the sidebar body (search, list, footer) hides when collapsed —
  // in narrow collapsed-rail mode as well as the manual wide collapse.
  const sidebarBodyHidden = sidebarCollapsed || (narrow && !narrowOverlay);

  // Issue #523: the gate renders INSTEAD of the workspace once LOCKED (the
  // early return sits after every hook call, per the rules of hooks). While
  // the one-shot status read is in flight ('checking'), the workspace renders
  // UNDER a full-cover overlay: the status IPC resolves in milliseconds, and
  // covering (instead of blanking) keeps the launch frame single-paint — a
  // blank splash here broke every synchronous App query in the suite.
  if (licenseGate.state === 'locked') {
    return <ActivationGate status={licenseGate.status} onUnlocked={() => setLicenseGate({ state: 'unlocked' })} />;
  }

  return (
    <div className="app">
      {licenseGate.state === 'checking' && (
        <div className="activation-gate-overlay" data-testid="license-gate-checking" aria-hidden="true" />
      )}
      <aside
        className={
          `sidebar` +
          (sidebarCollapsed && !narrow ? ' collapsed' : '') +
          (narrow ? ' narrow' : '') +
          (narrow && !narrowOverlay ? ' collapsed' : '') +
          (narrow && narrowOverlay ? ' overlay' : '')
        }
        // Issue #138: user-resizable width only while wide + expanded — the
        // collapsed rail and the narrow overlay keep their CSS-fixed widths.
        style={!narrow && !sidebarCollapsed ? { width: sidebarWidth } : undefined}
        data-collapsed={!narrow && sidebarCollapsed ? 'true' : 'false'}
      >
        <div className="sidebar-head">
          <div className="sidebar-head-left">
            <img
              src={logoUrl}
              alt="Jobly logo"
              width={20}
              height={20}
              className="sidebar-logo"
              data-testid="sidebar-logo"
            />
            {!sidebarBodyHidden && <span className="sidebar-wordmark">Jobly</span>}
            {!sidebarBodyHidden && (
              <div className="sidebar-search">
                <SearchIcon size={13} aria-hidden="true" />
                <input
                  data-testid="sidebar-search"
                  type="text"
                  placeholder="Search chats…"
                  value={chatFilter}
                  onChange={(e) => setChatFilter(e.target.value)}
                  aria-label="Search chats"
                />
              </div>
            )}
          </div>
          {/* Header row: logo + search on the left; New chat then collapse
              toggle on the right (live-review swap), all vertically aligned
              on one row. Collapse stays icon-only with tooltip; the same
              button expands the collapsed rail. */}
          <button
            className="new-chat icon-size"
            onClick={newChat}
            disabled={streaming}
            aria-label="New chat"
            title="New chat"
          >
            <PlusIcon size={15} aria-hidden="true" />
            {!sidebarBodyHidden && <span className="sr-only">New chat</span>}
          </button>
          <button
            className="sidebar-collapse-toggle"
            onClick={toggleSidebar}
            aria-label={sidebarBodyHidden ? 'Expand sidebar' : 'Collapse sidebar'}
            title={sidebarBodyHidden ? 'Expand sidebar' : 'Collapse sidebar'}
            data-testid="sidebar-collapse-toggle"
          >
                {sidebarBodyHidden ? (
              <PanelLeftOpen size={16} aria-hidden="true" />
            ) : (
              <PanelLeftClose size={16} aria-hidden="true" />
            )}
          </button>
        </div>
        {/* v0.4.0 design decision: Applications lives in the sidebar tab strip
            with Analytics and Inbox watch (no floating overlay on the chat). */}
        {!sidebarBodyHidden && (
          <nav className="sidebar-tabs" aria-label="Workspace">
            <button
              type="button"
              className={`sidebar-tab ${sidebarTab === 'chat' ? 'active' : ''}`}
              aria-current={sidebarTab === 'chat' ? 'page' : undefined}
              onClick={() => setSidebarTab('chat')}
              data-testid="sidebar-chat"
            >
              <MessageSquare size={14} aria-hidden="true" className="sidebar-btn-icon" />
              <span className="sidebar-tab-label">Chat</span>
            </button>
            <button
              type="button"
              className={`sidebar-tab ${sidebarTab === 'applications' ? 'active' : ''}`}
              aria-current={sidebarTab === 'applications' ? 'page' : undefined}
              onClick={() => setSidebarTab('applications')}
              data-testid="sidebar-applications"
              title="Applications"
            >
              <ClipboardList size={14} aria-hidden="true" className="sidebar-btn-icon" />
              {/* Issue #280 C8: the label is an element now so a long
                  unbreakable word + queue count can ellipsize inside the
                  1fr grid cell instead of spilling past the tab box. */}
              <span className="sidebar-tab-label">Applications</span>
              {applyQueue.length > 0 && (
                <span className="sidebar-tab-count" aria-hidden="true">
                  {applyQueue.length}
                </span>
              )}
            </button>
            <button
              type="button"
              className="sidebar-tab"
              onClick={openAnalyticsDialog}
              data-testid="sidebar-analytics"
            >
              <BarChart3 size={14} aria-hidden="true" className="sidebar-btn-icon" />
              <span className="sidebar-tab-label">Analytics</span>
            </button>
            {/* Issue #114: inbox watch — recruiter replies, interview invites, statuses. */}
            <button
              type="button"
              className="sidebar-tab"
              onClick={openInboxDialog}
              data-testid="sidebar-inbox"
            >
              <Mail size={14} aria-hidden="true" className="sidebar-btn-icon" />
              <span className="sidebar-tab-label">Inbox watch</span>
            </button>
          </nav>
        )}
        <div className="conv-list" role="list">
          {/* Issue #147: label the chats list, matching the sidebar's other
              section headings. */}
          {!sidebarBodyHidden && (
            <h3 className="conv-group-heading conv-list-heading" role="heading" aria-level={3}>
              Chats
            </h3>
          )}
          {grouped.map(({ bucket, items }) => (
            <div key={bucket} className="conv-group">
              {!sidebarBodyHidden && (
                <h3 className="conv-group-heading" role="heading" aria-level={3}>
                  {bucket}
                </h3>
              )}
              {items.map((c) =>
                renamingId === c.id ? (
                  <input
                    key={c.id}
                    data-testid="rename-input"
                    className="rename-input"
                    value={renameValue}
                    autoFocus
                    onChange={(e) => setRenameValue(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void commitRename();
                      if (e.key === 'Escape') setRenamingId(null);
                    }}
                    onBlur={() => void commitRename()}
                    aria-label="Rename chat"
                  />
                ) : (
                  <div
                    key={c.id}
                    className={`conv-item-wrap ${c.id === activeId ? 'active' : ''}`}
                  >
                    <button
                      type="button"
                      className={`conv-item ${c.id === activeId ? 'active' : ''}`}
                      aria-current={c.id === activeId ? 'true' : undefined}
                      title={c.title}
                      onClick={() => openConversation(c.id)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        setContextMenu({ id: c.id, title: c.title, x: e.clientX, y: e.clientY });
                      }}
                    >
                      {c.title}
                    </button>
                    {/* Live-review: hover kebab opens the same Rename/Delete
                        actions as the right-click menu. Hover-only via CSS. */}
                    <button
                      type="button"
                      className="conv-kebab"
                      aria-label={`Chat actions: ${c.title}`}
                      title="Chat actions"
                      data-testid={`conv-kebab-${c.id}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                        setContextMenu({ id: c.id, title: c.title, x: r.right + 4, y: r.top });
                      }}
                    >
                      <MoreVertical size={14} aria-hidden="true" />
                    </button>
                  </div>
                )
              )}
            </div>
          ))}
          {grouped.length === 0 && !sidebarBodyHidden && (
            <p className="conv-empty">{chatFilter ? 'No chats match.' : 'No chats yet.'}</p>
          )}
        </div>
        {/* Issue #147: the History section (PR #143) is removed from the
            sidebar UI. ChatStore persistence stays in the codebase. */}
        <div className="sidebar-bottom">
          <button
            className="sidebar-btn"
            onClick={() => openSettings('Profile')}
            data-testid="sidebar-settings"
          >
            <Settings size={16} aria-hidden="true" className="sidebar-btn-icon" />
            {!sidebarBodyHidden && 'Settings'}
          </button>
        </div>
      </aside>
      {/* Issue #138: draggable divider — 6px hit area with a hairline visual.
          Hidden when the sidebar is collapsed or in narrow rail mode, so the
          collapse behavior from #136 is untouched. */}
      {!sidebarBodyHidden && !narrow && (
        <div
          className="sidebar-resize-handle"
          data-testid="sidebar-resize-handle"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize sidebar"
          onPointerDown={onResizeStart}
          onPointerMove={onResizeMove}
          onPointerUp={onResizeEnd}
          onDoubleClick={resetSidebarWidth}
        />
      )}
      <main className="chat">
        {/* Fix 4: light/dark mode as a Switch at the TOP RIGHT of the app. */}
        <div className="chat-topbar">
          <button
            className="sidebar-btn jobs-entry"
            onClick={() => void openJobsPanel()}
            aria-label="Jobs for you"
            title="Jobs for you"
          >
            Jobs for you
          </button>
          <span className="chat-topbar-spacer" aria-hidden="true" />
          <label className="theme-switch-label">
            <Sun size={14} aria-hidden="true" className={theme === 'light' ? 'theme-icon active' : 'theme-icon'} />
            <Switch
              checked={theme === 'light'}
              onCheckedChange={(checked: boolean) => applyTheme(checked ? 'light' : 'dark', true)}
              aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            />
            <Moon size={14} aria-hidden="true" className={theme === 'dark' ? 'theme-icon active' : 'theme-icon'} />
          </label>
        </div>
        {updateReady && !updateDismissed && (
          <div className="gate-banner update-banner" role="status" data-testid="update-banner">
            <span>Update ready — restart Jobly to apply it.</span>
            <button className="link-btn" onClick={() => void restartToUpdate()} data-testid="update-restart-btn">
              Restart to update
            </button>
            <button className="link-btn" onClick={() => void notNowUpdate()} data-testid="update-dismiss-btn">
              Not now
            </button>
          </div>
        )}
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
        <div className="chat-view" hidden={sidebarTab !== 'chat'} data-testid="chat-view">
        <div className="messages" ref={listRef}>
          {messages.length === 0 && (
            <div className="empty-state" data-testid="empty-state">
              <img src={logoUrl} alt="Jobly logo" width={44} height={44} className="empty-logo" data-testid="empty-logo" />
              <HeroCycle phrases={EMPTY_PHRASES} testId="empty-headline" />
              <div className="empty-subline" data-testid="empty-subline">
                Ask about roles, get resume feedback, or track your applications.
              </div>
            </div>
          )}
          {messages.map((m, i) =>
            m.role === 'user' ? (
              <MemoizedMessageRow key={i} role="user" content={m.content} />
            ) : (
              <React.Fragment key={i}>
                <MemoizedMessageRow
                  role="assistant"
                  content={plainAssistantText(m.content)}
                  actions={<AssistantActions text={m.content} />}
                />
                {m.plan && (
                  <PlanCard
                    plan={m.plan}
                    queue={applyQueue}
                    actionable={m.plan.status === 'pending' && m.plan.id === latestPendingPlanId}
                    onProceed={(p) => handlePlanAction('proceed', p)}
                    onCancel={(p) => handlePlanAction('cancel', p)}
                  />
                )}
              </React.Fragment>
            )
          )}
          {statusLines.map((s, i) => (
            <div key={`status-${i}`} className="msg status-line" role="status">
              <div className="bubble">{s}</div>
            </div>
          ))}
          {/* r33 (the owner-approved Option A): ONE grouped run-status card
              replaces the scattered cluster (the bare Detach link, the jammed
              "Failed ✗Joko" headers, the "Needs you ⏸" line, the Stop-run link
              footer). Ephemeral timeline item from the apply:queue broadcast —
              never persisted; history comes from the ledger. Only this run's
              own conversation shows it. The expandable body keeps the live
              activity + the inline needs-you blocker; [Stop run] fires the
              epoch txn; [⤢ Detach] keeps the #403 live-run gate. */}
          {runChat && activeId === runChat.chatId && (
            <div className="run-cards" data-testid="run-cards">
              {runLive && runDetached ? (
                (() => {
                  const c = runCounts(applyQueue);
                  return (
                    <RunDetachPill
                      runId={runChat.runId}
                      done={c.done}
                      total={c.total}
                      paused={c.paused}
                      onAttach={() => setRunDetached(false)}
                    />
                  );
                })()
              ) : !runDetached && applyQueue.length > 0 ? (
                <RunStatusCard
                  rows={applyQueue}
                  runLive={runLive}
                  runId={runChat.runId}
                  events={activityEvents}
                  blocker={applyBlocker}
                  onContinue={(jobId, answer) => {
                    void window.jobly.continueAfterBlocker(jobId);
                    setApplyBlocker(null);
                    setApplyBlockerQueue((q) => {
                      if (q.length > 0) setApplyBlocker(q[0]);
                      return q.slice(1);
                    });
                  }}
                  onStop={() => void stopEntireRun()}
                  onDetach={() => setRunDetached(true)}
                />
              ) : null}
            </div>
          )}
          <AgentActivity events={activityEvents} running={streaming} />
        </div>
        <div className="composer">
          <textarea
            value={input}
            aria-label="Message Jobly"
            placeholder={modalOpen ? 'Close the open dialog to chat…' : 'Message Jobly…'}
            disabled={modalOpen}
            aria-disabled={modalOpen ? 'true' : undefined}
            data-testid="composer-input"
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                send();
              }
            }}
          />
          {/* Live-review: Send is now a compact icon button (SendHorizonal)
              attached inside the composer, not an oversized detached block. */}
          <button
            className="composer-send"
            onClick={send}
            disabled={streaming || !input.trim()}
            aria-label="Send message"
            data-testid="composer-send"
          >
            <SendHorizonal size={16} aria-hidden="true" />
          </button>
        </div>
        </div>
        {/* Applications tab view: queue rows + review live in the main pane.
            Kept mounted while hidden so unsaved review answers survive tab switches. */}
        <div
          className="applications-view"
          hidden={sidebarTab !== 'applications'}
          data-testid="applications-view"
        >
          <ApplyErrorBoundary surface="applications-tab">
          <ApplyPanel
            variant="tab"
            queue={applyQueue}
            lastRunOutcomes={lastRunOutcomes}
            reviewError={reviewError}
            review={applyReview}
            onSubmit={submitApplication}
            submitting={submitting}
            submitError={submitError}
            onCancel={cancelApplication}
            onVerify={verifyUnknown}
            onRetry={retryApplication}
            onRemove={removeApplication}
            onCorrect={correctApplication}
            onToggleExcluded={toggleExcluded}
            onLearn={learnAnswer}
            onDismissReview={() => setApplyReview(null)}
            pageSize={applyPageSize}
            onPageSizeChange={(n) => {
              setApplyPageSize(n);
              void window.jobly.setPreference('applyPageSize', n);
            }}
            onGetJobLog={
              window.jobly.getJobLog as unknown as (jobId: string) => Promise<JobLogEntryView[]>
            }
            onJobLogEntry={window.jobly.onJobLog}
          />
          </ApplyErrorBoundary>
        </div>
      </main>
      <JobsModal
        open={jobsOpen}
        jobs={jobs}
        busy={jobsBusy}
        searchError={jobsError}
        searchKeywords={jobsErrorKeywords}
        queue={applyQueue}
        freshSweep={isFreshSweep}
        chatInitiated={isChatInitiated}
        seenSkipped={seenSkipped}
        stale={jobsStale}
        cachedAgeS={jobsStaleAgeS}
        serverScored={jobsServerScored}
        onClose={() => setJobsOpen(false)}
        onToggleExcluded={toggleExcluded}
        onRetry={async () => {
          setJobsBusy(true);
          setJobsError(null);
          setJobsErrorKeywords([]);
          setIsFreshSweep(false);
          setSeenSkipped(0);
          setJobsStale(false);
          setJobsStaleAgeS(null);
          setJobsServerScored(undefined);
          await window.jobly.retryJobSearch();
        }}
      />
      {/* Issue #102: run progress modal — the run's live process, NOT chat.
          Issue #172: minimized hides it while the run continues (the floating
          indicator re-opens); Stop entire run cancels everything.
          Issue #354: a chat-bound run (runChat set) renders per-job RunCards
          in the owning conversation instead — the modal is reserved for
          panel-initiated runs. */}
      {runMinimized ? (
        <RunIndicator run={runLive ? runView : null} onExpand={() => setRunMinimized(false)} />
      ) : !runChat ? (
        <RunProgressModal
          run={!runLive || (runDismissed && runView.phase === 'complete') ? { ...runView, phase: 'idle' } : runView}
          report={runReport}
          onCancel={cancelApplication}
          onDismiss={() => setRunDismissed(true)}
          onMinimize={() => setRunMinimized(true)}
          onStopAll={stopEntireRun}
        />
      ) : null}
      {/* Issue #123: human-in-the-loop blocker — CAPTCHA to solve in the
          visible browser window, or OTP not found. Continue releases the run. */}
      {applyBlocker && (
        <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Application blocked" data-testid="apply-blocker-modal">
          <div className="modal" style={{ width: 420, maxWidth: '90vw', padding: 22 }}>
            <h2 style={{ fontSize: 17, fontWeight: 600, marginBottom: 10 }}>
              {applyBlocker.kind === 'captcha'
                ? 'CAPTCHA detected'
                : applyBlocker.kind === 'profile-in-use'
                  ? 'Chrome profile in use'
                  : applyBlocker.kind === 'run-paused'
                    ? 'Run paused'
                    : applyBlocker.kind === 'needs-user'
                      ? 'Questions need your answer'
                      : 'Verification code needed'}
            </h2>
            <p style={{ color: 'var(--muted)', fontSize: 13, marginBottom: 18 }}>{applyBlocker.message}</p>
            <button
              className="apply-submit"
              data-testid="blocker-continue"
              onClick={() => {
                // profile-in-use is a pre-flight blocker — nothing to release;
                // Retry re-runs the pre-flight (the run never started).
                if (applyBlocker.kind === 'profile-in-use') {
                  setApplyBlocker(null);
                  void startApply();
                  return;
                }
                window.jobly.continueAfterBlocker(applyBlocker.jobId);
                setApplyBlocker(null);
                // Actify replication §1.4-2: show the next recovered blocker,
                // if any (one at a time — the modal is single-blocker).
                setApplyBlockerQueue((q) => {
                  if (q.length > 0) setApplyBlocker(q[0]);
                  return q.slice(1);
                });
              }}
            >
              {applyBlocker.kind === 'profile-in-use' ? 'Retry' : 'Continue'}
            </button>
          </div>
        </div>
      )}
      {contextMenu && (
        <div
          className="ctx-overlay"
          onClick={() => setContextMenu(null)}
          onContextMenu={(e) => {
            e.preventDefault();
            setContextMenu(null);
          }}
        >
          <div className="ctx-menu" role="menu" style={{ left: contextMenu.x, top: contextMenu.y }}>
            <button
              className="ctx-item"
              role="menuitem"
              aria-label={`Rename chat: ${contextMenu.title}`}
              onClick={() => {
                setRenamingId(contextMenu.id);
                setRenameValue(contextMenu.title);
                setChatFilter('');
                setContextMenu(null);
              }}
            >
              <PencilIcon size={14} aria-hidden="true" />
              Rename
            </button>
            <button
              className="ctx-item"
              role="menuitem"
              aria-label={`Delete chat: ${contextMenu.title}`}
              onClick={() => {
                setPendingDelete({ id: contextMenu.id, title: contextMenu.title });
                setContextMenu(null);
              }}
            >
              <Trash2 size={14} aria-hidden="true" />
              Delete chat
            </button>
          </div>
        </div>
      )}
      {/* Fix 5: delete-chat confirmation as a shadcn AlertDialog. */}
      <AlertDialog open={pendingDelete !== null}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete chat?</AlertDialogTitle>
            <AlertDialogDescription>
              {pendingDelete
                ? `"${pendingDelete.title}" and all of its messages will be permanently removed. This cannot be undone.`
                : ''}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setPendingDelete(null)}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (pendingDelete) void deleteConversation(pendingDelete.id);
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {/* UI fixes round 2 #2: shadcn Dialog — outside click + Esc both close. */}
      <InboxPanel open={inboxOpen} onOpenChange={setInboxOpen} />
      <Dialog open={analyticsOpen} onOpenChange={setAnalyticsOpen}>
        <DialogContent className="analytics-modal" aria-label="Analytics">
          <div className="settings-head">
            <DialogTitle>Analytics</DialogTitle>
          </div>
          <div className="analytics-body">
              {/* Fix 1: detailed dashboard — metric cards, status breakdown, 14-day activity, sessions. */}
              <div className="analytics-metrics">
                <div className="analytics-tile" data-testid="analytics-card-submitted">
                  <div className="analytics-num">{analytics.submitted}</div>
                  <div className="analytics-label">Submitted</div>
                </div>
                {/* Issue #154: the user's core brag metric — interview count. */}
                <div className="analytics-tile" data-testid="analytics-card-interview">
                  <div className="analytics-num">{analytics.interview}</div>
                  <div className="analytics-label">Interviews</div>
                </div>
                <div className="analytics-tile" data-testid="analytics-card-queued">
                  <div className="analytics-num">{analytics.queued}</div>
                  <div className="analytics-label">Queued</div>
                </div>
                <div className="analytics-tile" data-testid="analytics-card-awaiting-review">
                  <div className="analytics-num">{analytics.awaitingReview}</div>
                  <div className="analytics-label">Awaiting review</div>
                </div>
                <div className="analytics-tile" data-testid="analytics-card-failed">
                  <div className="analytics-num">{analytics.failed}</div>
                  <div className="analytics-label">Failed</div>
                </div>
                {/* r20d/#458: corrected false positives — visible so the
                    integrity story is honest (never counted as submitted). */}
                {analytics.corrected > 0 && (
                  <div className="analytics-tile" data-testid="analytics-card-corrected">
                    <div className="analytics-num">{analytics.corrected}</div>
                    <div className="analytics-label">Corrected</div>
                  </div>
                )}
                <div className="analytics-tile analytics-tile-accent" data-testid="analytics-success-rate">
                  <div className="analytics-num">
                    {analytics.successRate === null ? '—' : `${analytics.successRate}%`}
                  </div>
                  <div className="analytics-label">Success rate</div>
                </div>
              </div>

              <div className="analytics-section" data-testid="analytics-breakdown">
                <h3 className="analytics-section-title">Status breakdown</h3>
                {(['submitted', 'interview', 'queued', 'awaiting-review', 'failed'] as const).map((state) => {
                  const total = Math.max(1, applyQueue.length);
                  const n = applyQueue.filter((r) => r.state === state).length;
                  return (
                    <div className="analytics-row" key={state}>
                      <span className="analytics-row-label">{state}</span>
                      <span className="analytics-row-bar">
                        <span
                          className={`analytics-row-fill state-${state}`}
                          style={{ width: `${Math.round((n / total) * 100)}%` }}
                        />
                      </span>
                      <span className="analytics-row-num">{n}</span>
                    </div>
                  );
                })}
              </div>

              <div className="analytics-section" data-testid="analytics-activity-14d">
                <h3 className="analytics-section-title">Last 14 days</h3>
                <div className="analytics-activity">
                  {analytics.days.map((d) => (
                    <div
                      key={d.iso}
                      className="analytics-day"
                      title={`${d.iso}: ${d.count} application${d.count === 1 ? '' : 's'}`}
                    >
                      <div
                        className="analytics-day-bar"
                        style={{ height: `${Math.max(3, Math.round((d.count / analytics.maxDay) * 44))}px` }}
                      />
                      <span className="analytics-day-label">{d.label}</span>
                    </div>
                  ))}
                </div>
              </div>

              {analyticsByPlatform && Object.keys(analyticsByPlatform.byPlatform).length > 0 && (
                <div className="analytics-section" data-testid="analytics-by-platform">
                  <h3 className="analytics-section-title">By platform</h3>
                  <table className="analytics-table">
                    <thead>
                      <tr>
                        <th>Platform</th><th>Attempts</th><th>Submitted</th>
                        <th>Unknown</th><th>Failed</th><th>Needs you</th><th>Success</th><th>Avg time</th>
                      </tr>
                    </thead>
                    <tbody>
                      {Object.values(analyticsByPlatform.byPlatform)
                        .sort((a, b) => b.attempts - a.attempts)
                        .map((p) => (
                          <tr key={p.ats}>
                            <td className="analytics-cell-ats">{p.ats}</td>
                            <td>{p.attempts}</td>
                            <td>{p.submitted}</td>
                            <td>{p.unknownSubmit}</td>
                            <td>{p.failed}</td>
                            <td>{p.needsYou}</td>
                            <td>{p.attempts === 0 ? '—' : `${Math.round(p.successRate * 100)}%`}</td>
                            <td>
                              {p.time
                                ? `${Math.round((p.time.avgMs / 60000) * 10) / 10}m`
                                : '—'}
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              )}

              {analyticsByPlatform && analyticsByPlatform.failureReasons.length > 0 && (
                <div className="analytics-section" data-testid="analytics-failure-reasons">
                  <h3 className="analytics-section-title">Why applications failed</h3>
                  <ul className="analytics-reasons-list">
                    {analyticsByPlatform.failureReasons.map((r) => (
                      <li key={r.reason} className="analytics-reason-row">
                        <span className="analytics-reason-name">{r.reason}</span>
                        <span className="analytics-reason-count">{r.count}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="analytics-section" data-testid="analytics-sessions">
                <h3 className="analytics-section-title">Recent applications</h3>
                {analytics.sessions.length === 0 ? (
                  <p className="hint">No applications yet — approve a job and I'll start applying.</p>
                ) : (
                  <ul className="analytics-sessions-list">
                    {analytics.sessions.map((s) => (
                      <li className="analytics-session-row" key={s.id}>
                        <span className="analytics-session-title">{s.title || 'Untitled role'}</span>
                        <span className="analytics-session-company">{s.company}</span>
                        <span className={`analytics-session-state state-${s.state}`}>{s.state}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {/* Live-review: editorial "Chat history" section listing the
                  user's chats, same section styling as the rest of the
                  dashboard. "Chat history" reads better than "Chats" — it
                  matches the date-bucketed list language in the sidebar. */}
              <div className="analytics-section" data-testid="analytics-chat-history">
                <h3 className="analytics-section-title">Chat history</h3>
                {conversations.length === 0 ? (
                  <p className="hint">No chats yet — start one from the sidebar.</p>
                ) : (
                  <ul className="analytics-chats-list">
                    {conversations.map((c) => (
                      <li key={c.id}>
                        {/* Audit #516: rows were <li onClick> — a chat jump is
                            navigation, so it is a real <button> now (keyboard
                            reachable, screen-reader announced). */}
                        <button
                          type="button"
                          className="analytics-chat-row"
                          onClick={() => {
                            setAnalyticsOpen(false);
                            openConversation(c.id);
                          }}
                        >
                          <span className="analytics-chat-title">{c.title || 'Untitled chat'}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
          <p className="hint">Counts come from your apply queue — cleared when you reset all data.</p>
          </div>
        </DialogContent>
      </Dialog>
      <SettingsModal
        open={settingsOpen}
        initialTab={settingsTab}
        onClose={() => {
          setSettingsOpen(false);
          setModalOpen(false);
          void refreshGate();
        }}
        onWiped={() => {
          // Issue #264: the main process just emptied every store — reset the
          // renderer views that mirror that data (chat pane, sidebar, jobs,
          // apply queue, run state) instead of showing ghosts.
          setActiveId(null);
          setMessages([]);
          setConversations([]);
          setJobs([]);
          setJobsError(null);
          setJobsErrorKeywords([]);
          setApplyQueue([]);
          setPlanScope(null);
          setUnansweredByJob(new Map());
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
