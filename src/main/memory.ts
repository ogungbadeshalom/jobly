/**
 * Issue #157: agent learning/memory via the user's VPS Graphiti gateway.
 *
 * Thin HTTP client — two calls (add episode, search facts) — plus an
 * append-only local JSON fallback so memory being down NEVER fails a run.
 * Same gateway pattern as the LLM/JobPond VPS defaults; zero new runtime
 * deps (Node 18+ global fetch + node:fs).
 *
 * Gateway endpoint spec (VPS deliverable):
 *   POST /memory        { group_id, text }      → add_memory (episode/fact)
 *   GET  /memory/search?query=&group_id=        → search_memory_facts
 *        { facts: string[] }
 * group_id is per-user: `jobly-<userId>`. No new auth (existing gateway
 * pattern injects credentials server-side). CORS N/A (server-to-server).
 */

import fs from 'node:fs';
import path from 'node:path';

export interface MemoryOptions {
  /** Gateway base URL, e.g. https://jobly-gateway.pitchr.com.ng. Empty = disabled. */
  baseUrl: string;
  /** Default true; false short-circuits every call (toggle off in Settings). */
  enabled?: boolean;
  /** Directory for the local fallback file (same dir as the other stores). */
  localDir: string;
  /** Test seam. Defaults to global fetch. */
  fetchImpl?: typeof fetch;
}

interface LocalMemoryFile {
  episodes: Array<{ at: string; group_id: string; text: string }>;
  facts: Array<{ at: string; group_id: string; text: string }>;
}

/** Result of the last gateway attempt — the Settings status line reads this. */
export interface MemoryStatus {
  lastSyncOk: boolean | null;
  lastSyncAt: string | null;
  /** Local entries written while the gateway is unreachable. */
  localCount: number;
}

/** Compose the per-user graphiti group id. */
export function memoryGroupId(userId: string): string {
  return `jobly-${userId || 'default'}`;
}

/**
 * Build the post-run reflection episode (Phase 2.1): what happened this run —
 * applied to N, skipped M with reasons, anything learned from human
 * corrections/interruptions.
 */
export function reflectionEpisode(input: {
  applied: Array<{ company: string; title?: string }>;
  skipped: Array<{ company: string; reasons?: string }>;
  corrections: string[];
}): string {
  const parts: string[] = [];
  for (const a of input.applied) {
    parts.push(`Applied to ${a.company}${a.title ? ` (${a.title})` : ''}`);
  }
  for (const s of input.skipped) {
    parts.push(`Skipped ${s.company}${s.reasons ? ` — ${s.reasons}` : ''}`);
  }
  for (const c of input.corrections) parts.push(c);
  return parts.length > 0
    ? `Agent run: ${parts.join('; ')}`
    : 'Agent run: no applications or skips this run';
}

/** Build the learned-answer fact (Phase 2.2): question → value, company if known. */
export function learnedAnswerFact(question: string, value: string, company?: string): string {
  const q = company
    ? `Answer learned for ${company} applications: "${question}" → "${value}"`
    : `Learned answer: "${question}" → "${value}"`;
  return q;
}

/**
 * Build profile-correction facts (Phase 2.3): one fact per CHANGED field
 * ("user's email is X"). Graphiti's temporal layer supersedes older facts on
 * contradiction — we just state the new value.
 */
export function profileCorrectionFacts(
  before: Record<string, unknown>,
  after: Record<string, unknown>
): string[] {
  const facts: string[] = [];
  for (const key of ['name', 'email', 'phone', 'location']) {
    const b = String(before[key] ?? '').trim();
    const a = String(after[key] ?? '').trim();
    if (a && a !== b) facts.push(`User's ${key} is ${a}`);
  }
  return facts;
}

/**
 * Format searched facts as a prompt-context block for a target company
 * (Phase 2.4). Empty string when nothing stored — callers must treat '' as
 * "inject nothing".
 */
export function companyContextBlock(facts: string[], company: string): string {
  if (facts.length === 0) return '';
  return `Prior history with ${company} (from memory — never cold-apply over this):\n${facts
    .map((f) => `- ${f}`)
    .join('\n')}`;
}

export class MemoryClient {
  private baseUrl: string;
  private enabled: boolean;
  private localDir: string;
  private fetchImpl: typeof fetch;
  status: MemoryStatus = { lastSyncOk: null, lastSyncAt: null, localCount: 0 };

  constructor(opts: MemoryOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    this.enabled = opts.enabled !== false && opts.baseUrl.trim() !== '';
    this.localDir = opts.localDir;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  private localFile(): string {
    return path.join(this.localDir, 'memory.json');
  }

  private readLocal(): LocalMemoryFile {
    try {
      const raw = JSON.parse(fs.readFileSync(this.localFile(), 'utf8')) as LocalMemoryFile;
      return { episodes: raw.episodes ?? [], facts: raw.facts ?? [] };
    } catch {
      return { episodes: [], facts: [] };
    }
  }

  private writeLocal(file: LocalMemoryFile): void {
    fs.mkdirSync(this.localDir, { recursive: true });
    fs.writeFileSync(this.localFile(), JSON.stringify(file));
  }

  private mark(ok: boolean): void {
    this.status.lastSyncOk = ok;
    this.status.lastSyncAt = new Date().toISOString();
  }

  /** Record locally when the gateway is unreachable (append-only, never throws). */
  private localFallback(kind: 'episodes' | 'facts', groupId: string, text: string): boolean {
    try {
      const file = this.readLocal();
      file[kind].push({ at: new Date().toISOString(), group_id: groupId, text });
      this.writeLocal(file);
      this.status.localCount += 1;
      return true;
    } catch {
      return false;
    }
  }

  private async post(groupId: string, text: string, kind: 'episodes' | 'facts'): Promise<boolean> {
    if (!this.enabled) return false;
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/memory`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ group_id: groupId, text })
      });
      if (res.ok) {
        this.mark(true);
        return true;
      }
      this.mark(false);
      return this.localFallback(kind, groupId, text);
    } catch {
      this.mark(false);
      return this.localFallback(kind, groupId, text);
    }
  }

  /** add_memory: one episode (post-run reflection) or one fact. */
  addEpisode(text: string, groupId: string): Promise<boolean> {
    return this.post(groupId, text, 'episodes');
  }

  /** Convenience alias for facts (same endpoint, same shape). */
  addFact(text: string, groupId: string): Promise<boolean> {
    return this.post(groupId, text, 'facts');
  }

  /** search_memory_facts: fact strings, [] on any failure (never throws). */
  async searchFacts(query: string, groupId: string): Promise<string[]> {
    if (!this.enabled) return [];
    try {
      const res = await this.fetchImpl(
        `${this.baseUrl}/memory/search?query=${encodeURIComponent(query)}&group_id=${encodeURIComponent(groupId)}`
      );
      if (!res.ok) {
        this.mark(false);
        return this.searchLocal(query, groupId);
      }
      const body = (await res.json().catch(() => null)) as { facts?: unknown } | null;
      if (body && Array.isArray(body.facts)) {
        this.mark(true);
        return body.facts.filter((f): f is string => typeof f === 'string');
      }
      this.mark(false);
      return this.searchLocal(query, groupId);
    } catch {
      this.mark(false);
      return this.searchLocal(query, groupId);
    }
  }

  /** Local substring search over facts+episodes (case-insensitive). */
  private searchLocal(query: string, groupId: string): string[] {
    try {
      const file = this.readLocal();
      const q = query.toLowerCase();
      const pool = [...file.facts, ...file.episodes].filter((e) => e.group_id === groupId);
      return pool
        .map((e) => e.text)
        .filter((t) => t.toLowerCase().includes(q));
    } catch {
      return [];
    }
  }

  /**
   * Issue #264 complete reset: drop the local fallback file and reset the
   * local-entry counter. Best-effort — a missing file is already reset.
   */
  resetLocal(): void {
    try {
      fs.rmSync(this.localFile(), { force: true });
    } catch {
      // nothing to clear
    }
    this.status.localCount = 0;
  }
}
