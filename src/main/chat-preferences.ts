// Issue #560 angle 3 — "always X" persists as a source-labeled standing rule.
// The chat is one source of profile truth, the same way the answer library
// labels its answers (prepared-answers.ts's source + evidence pattern): a
// chat-derived preference records THAT it came from chat and the exact words
// that set it. Stored in the settings store (settings_kv) under one key.

import type { ChatFilter } from './chat-intent';
import { chatFilterKey } from './chat-job-filters';

const CHAT_PREFERENCES_KEY = 'chat-preferences';
const MAX_PREFERENCES = 50;

export interface ChatPreference {
  filter: ChatFilter;
  /** Where the rule came from — 'chat' for everything this module saves. */
  source: 'chat';
  /** The exact message that set the rule (the evidence line). */
  evidence: string;
  at: number;
}

export interface ChatPreferenceLike {
  setPreference(key: string, value: unknown): void;
  getPreference<T = unknown>(key: string): T | null;
}

function asFilterArray(raw: unknown): ChatPreference[] {
  if (!Array.isArray(raw)) return [];
  const prefs: ChatPreference[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) continue;
    const e = entry as Record<string, unknown>;
    const filter = e.filter as ChatFilter | undefined;
    if (
      typeof filter !== 'object' ||
      filter === null ||
      (filter.kind !== 'remoteOnly' && filter.kind !== 'excludeCompany' && filter.kind !== 'minSalary')
    ) {
      continue;
    }
    prefs.push({
      filter,
      source: 'chat',
      evidence: typeof e.evidence === 'string' ? e.evidence : '',
      at: typeof e.at === 'number' ? e.at : 0
    });
  }
  return prefs;
}

export function saveChatPreference(
  settings: ChatPreferenceLike,
  filter: ChatFilter,
  evidence: string
): void {
  const existing = asFilterArray(settings.getPreference(CHAT_PREFERENCES_KEY));
  const key = chatFilterKey(filter);
  const next = existing.filter((p) => chatFilterKey(p.filter) !== key);
  next.push({ filter, source: 'chat', evidence, at: Date.now() });
  // Newest last; the cap keeps the record bounded.
  while (next.length > MAX_PREFERENCES) next.shift();
  settings.setPreference(CHAT_PREFERENCES_KEY, next);
}

export function loadChatPreferences(settings: ChatPreferenceLike): ChatPreference[] {
  return asFilterArray(settings.getPreference(CHAT_PREFERENCES_KEY));
}

/** The filters every future plan applies, newest wins over older dupes. */
export function chatPreferenceFilters(settings: ChatPreferenceLike): ChatFilter[] {
  return loadChatPreferences(settings).map((p) => p.filter);
}
