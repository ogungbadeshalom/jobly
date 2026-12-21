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

/**
 * PR-D: per-FIELD cache keyed by (ats, normalized_label, input_type,
 * options_hash, section_heading). Values are profile KEYS only. A promoted
 * entry behaves as the Layer-2 deterministic map; promotion requires N≥3
 * verified fills with zero corrections under the CURRENT model version.
 * Free-text input types (textarea / long inputs) are never promoted —
 * context-specific text is not reusable across jobs.
 */
export const FIELD_PROMOTION_THRESHOLD = 3;

/** Cacheable input types. Anything else (textarea etc.) is never cached. */
const CACHEABLE_INPUT_TYPES = new Set([
  'text', 'email', 'tel', 'url', 'select', 'checkbox',
]);

const FREE_TEXT_RE = /(cover[\s_-]*letter|essay|why[\s_-]*do[\s_-]*you|additional[\s_-]*(information|comments)|tell[\s_-]*us[\s_-]*about)/i;

/** True when this field's input type / label marks a free-text answer. */
export function isFreeTextField(inputType: string, normalizedLabel: string): boolean {
  return inputType === 'textarea' || FREE_TEXT_RE.test(normalizedLabel);
}

/**
 * Stable per-field key: components normalized (label/section whitespace-
 * folded, lowercased), hashed together. `optionsHash` covers select/combobox
 * option lists so a cached mapping can't replay against a differently-shaped
 * field.
 */
export function fieldCacheKey(
  ats: string,
  label: string,
  inputType: string,
  optionsHash: string,
  sectionHeading: string,
): string {
  const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
  return createHash('sha256')
    .update(`${ats}|${norm(label)}|${norm(inputType)}|${optionsHash}|${norm(sectionHeading)}`)
    .digest('hex');
}

interface FieldEntry {
  profileKey: string;
  model: string;
  verified: number;
  strikes: number;
  retired: boolean;
  updatedAt: number;
}

export class FieldMappingCache {
  private store = new Map<string, FieldEntry>();

  /** Record a PR-F-verified fill (value landed + no validation complaint). */
  recordVerified(
    key: string,
    profileKey: string,
    model: string,
    opts: { isFreeText?: boolean } = {},
  ): void {
    if (opts.isFreeText) return; // d: free-text answers are never cached
    const e = this.store.get(key);
    if (!e || e.model !== model || e.profileKey !== profileKey) {
      this.store.set(key, {
        profileKey, model, verified: 1, strikes: 0,
        retired: false, updatedAt: Date.now(),
      });
      return;
    }
    e.verified++;
    e.updatedAt = Date.now();
  }

  /** A user correction resets the counter, demotes, and adds a strike. */
  recordCorrection(key: string, model: string): void {
    const e = this.store.get(key);
    if (!e || e.model !== model) return;
    e.verified = 0;
    e.strikes++;
    e.updatedAt = Date.now();
    if (e.strikes >= 2) e.retired = true;
  }

  /** The Layer-2 mapping for this field, or null if not promoted/retired. */
  getPromoted(key: string, model: string): string | null {
    const e = this.store.get(key);
    if (!e || e.retired || e.model !== model) return null;
    return e.verified >= FIELD_PROMOTION_THRESHOLD ? e.profileKey : null;
  }

  /** Only cacheable input types may enter verification tracking at all. */
  static cacheable(inputType: string, normalizedLabel: string): boolean {
    return CACHEABLE_INPUT_TYPES.has(inputType) && !isFreeTextField(inputType, normalizedLabel);
  }

  size(): number {
    return this.store.size;
  }

  clear(): void {
    this.store.clear();
  }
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
