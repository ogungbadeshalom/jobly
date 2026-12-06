/**
 * MAPPING CACHE — apply-agent v2 (final architecture)
 *
 * Spec: "cache keyed by hash of the form's label set (per ATS fingerprint +
 * company); value = field ID → profile key mapping. On hit: skip Tier 2
 * entirely."
 *
 * Pure TypeScript, in-memory per session. Key = sha256 of the sorted label
 * set + ATS fingerprint + company (node:crypto). TTL: 24 hours — form layouts
 * change rarely but do change; a stale hit would fill the wrong fields, so
 * entries expire rather than living forever.
 */

import { createHash } from 'node:crypto';

/** Time-to-live for a cached mapping. */
export const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24h

interface Entry {
  mapping: Record<string, string>;
  createdAt: number;
}

/**
 * Stable cache key: ATS fingerprint + company + hash of the sorted label set.
 * Labels are sorted so DOM order changes don't cause spurious misses.
 */
export function cacheKey(ats: string, company: string, labels: string[]): string {
  const normalized = labels.map((l) => l.trim().toLowerCase()).sort();
  const labelHash = createHash('sha256').update(normalized.join('\n')).digest('hex');
  return createHash('sha256').update(`${ats}|${company}|${labelHash}`).digest('hex');
}

export class MappingCache {
  private store = new Map<string, Entry>();

  set(
    key: string,
    mapping: Record<string, string>,
    opts: { now?: number } = {},
  ): void {
    this.store.set(key, { mapping, createdAt: opts.now ?? Date.now() });
  }

  /** Returns the cached mapping, or null on miss / TTL expiry. */
  get(key: string, now: number = Date.now()): Record<string, string> | null {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (now - entry.createdAt >= CACHE_TTL_MS) {
      this.store.delete(key);
      return null;
    }
    return { ...entry.mapping };
  }

  clear(): void {
    this.store.clear();
  }

  size(): number {
    return this.store.size;
  }
}
