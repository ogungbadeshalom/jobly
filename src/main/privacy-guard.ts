/**
 * Deterministic chat privacy guard (issue #98, layer 2).
 *
 * The system prompt (layer 1) instructs the model never to reveal LLM
 * vendor/model/gateway/secret details — but a prompt is not a guarantee.
 * This module is the hard guarantee: every streamed and persisted assistant
 * reply passes through scrubPrivacyViolations() before it reaches the chat
 * pane or the database, so leaked strings physically cannot reach the user
 * even if the model ignores the prompt.
 */

/** Standard deflection replacing any reply that reveals the agent's identity/infrastructure. */
export const IDENTITY_LEAK_DEFLECTION =
  "I'm jobly — I search live job listings, score them against your resume, and fill out applications. I can't share details about my internals, but I'm happy to help with your job search!";

/**
 * Blocklist as a config list: each entry is a named regex. Adding a new
 * vendor/host/secret shape is a data change, not a code change.
 */
export interface PrivacyBlocklistEntry {
  name: string;
  pattern: RegExp;
}

export const PRIVACY_BLOCKLIST: PrivacyBlocklistEntry[] = [
  // LLM vendor names (case-insensitive, word-bounded where sensible)
  { name: 'vendor-glm', pattern: /\bGLM\b|glm-[\w.]+/gi },
  { name: 'vendor-zai', pattern: /\bZ\.ai\b/gi },
  { name: 'vendor-zhipu', pattern: /\bZhipu\b|bigmodel\.cn/gi },
  // Model-ID shapes (glm-*, plus generic "trained by X" attribution phrases)
  { name: 'model-attribution', pattern: /(?:built|running|powered)\s+on\s+\S+(?:,\s*a\s+large\s+language\s+model\s+trained\s+by\s+\S+)?/gi },
  // Gateway host/URLs
  { name: 'gateway-host', pattern: /[\w-]*jobly-gateway[\w.-]*/gi },
  { name: 'gateway-domain', pattern: /pitchr\.com\.ng/gi },
  { name: 'bigmodel-url', pattern: /open\.bigmodel\.cn/gi },
  // Secret patterns
  { name: 'bearer-token', pattern: /Bearer\s+[\w.\-~=+/]{8,}/gi },
  { name: 'sk-key', pattern: /\bsk-[\w-]{8,}/g },
];

const REDACTED = '[redacted]';

/**
 * True when the reply answers "what model/vendor are you" style questions by
 * describing the underlying LLM — such replies are wholly replaced by the
 * standard deflection instead of being scrubbed in place.
 */
export function isIdentityLeak(text: string): boolean {
  return /\b(?:large\s+language\s+model|LLM|language\s+model)\b/i.test(text) ||
    /built\s+on\s+\S+/i.test(text) ||
    /trained\s+by\s+\S+/i.test(text);
}

/**
 * Scrub a reply: blocklist matches → [redacted]; identity-leaking replies →
 * the standard deflection. Normal chat text passes through unchanged.
 */
export function scrubPrivacyViolations(text: string): string {
  if (isIdentityLeak(text)) return IDENTITY_LEAK_DEFLECTION;
  let out = text;
  for (const entry of PRIVACY_BLOCKLIST) {
    out = out.replace(entry.pattern, REDACTED);
  }
  return out;
}
