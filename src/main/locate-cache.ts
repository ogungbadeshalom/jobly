/**
 * LOCATOR CACHE — Midscene-pattern quick win (RESEARCH-browser-automation.md,
 * PR #204): a resolved locator is cached so repeated form fields (LinkedIn,
 * Workday, Greenhouse) stop costing model calls after the first resolve.
 *
 * Key = PAGE FINGERPRINT (URL + DOM-structure hash) + the natural-language
 * field description. A fingerprint change (navigation, form re-render)
 * produces a different key — automatic invalidation, plus an explicit
 * invalidate(fp) for page transitions.
 *
 * Bounded: in-memory LRU of 100 entries (LOCATE_CACHE_MAX_ENTRIES) — the
 * least-recently-used entry is evicted when the cache is full. No new
 * runtime dependencies (node:crypto only).
 *
 * Cache-safety discipline (Midscene's strict-validation-on-hit, adapted):
 * the caller verifies the hit before reuse (e.g. a cheap locator.count()
 * check) — a miss costs one model call, a mis-verified hit would fill the
 * wrong field. Fail toward re-resolving.
 */

import { createHash } from 'node:crypto';

/** Max cached locators (LRU bound). */
export const LOCATE_CACHE_MAX_ENTRIES = 100;

/**
 * Fingerprint a page for cache-key purposes: URL + a hash of the DOM
 * STRUCTURE (element path/shape), NOT attribute values — filling a field
 * must never invalidate the page's cached locators.
 */
export function pageFingerprint(page: { url: string; domStructure: string }): string {
  const structureHash = createHash('sha256').update(page.domStructure).digest('hex');
  return createHash('sha256').update(`${page.url}|${structureHash}`).digest('hex');
}

/** Stable cache key: fingerprint + the trimmed, lowercased field description. */
export function locateCacheKey(fingerprint: string, description: string): string {
  const d = description.trim().toLowerCase();
  return createHash('sha256').update(`${fingerprint}|${d}`).digest('hex');
}

interface Entry {
  selector: string;
  /** Fingerprint the entry was cached under — for invalidate(fp). */
  fp: string;
}

export class LocateCache {
  /** Insertion-ordered map; LRU semantics via delete+re-set on access. */
  private store = new Map<string, Entry>();

  /** Cached selector for this page + description, or null on miss. */
  get(fingerprint: string, description: string): string | null {
    const key = locateCacheKey(fingerprint, description);
    const entry = this.store.get(key);
    if (!entry) return null;
    // LRU touch: move to the end (most recently used).
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.selector;
  }

  set(fingerprint: string, description: string, selector: string): void {
    const key = locateCacheKey(fingerprint, description);
    // Re-set to move an existing entry to the end before eviction accounting.
    this.store.delete(key);
    while (this.store.size >= LOCATE_CACHE_MAX_ENTRIES) {
      const lruKey = this.store.keys().next().value;
      if (lruKey === undefined) break;
      this.store.delete(lruKey);
    }
    this.store.set(key, { selector, fp: fingerprint });
  }

  /** Drop every entry for one page (call on navigation / fingerprint change). */
  invalidate(fingerprint: string): void {
    for (const [key, entry] of [...this.store.entries()]) {
      if (entry.fp === fingerprint) this.store.delete(key);
    }
  }

  size(): number {
    return this.store.size;
  }

  clear(): void {
    this.store.clear();
  }
}

/** The agent's shared per-session instance. */
export const locateCache = new LocateCache();
