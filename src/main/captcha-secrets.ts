/**
 * Issue #297 — registry of 2Captcha API keys seen this session, so every
 * output surface (sanitizeDetail, run reports, job logs) can scrub them.
 * Keys are registered by the captcha-solver at run start. Deliberately tiny
 * and dependency-free: both captcha-solver and agent-activity import it and
 * no cycle is possible.
 */

const secrets = new Set<string>();

/** Register a key so redactCaptchaSecrets() scrubs it from any string. */
export function registerCaptchaSecret(key: string): void {
  if (key && key.length >= 8) secrets.add(key);
}

/** Registered keys (read-only snapshot). */
export function captchaSecretsForRedaction(): string[] {
  return Array.from(secrets);
}

/** Scrub every registered 2Captcha key from a string (→ '[redacted]'). */
export function redactCaptchaSecrets(text: string): string {
  let s = String(text ?? '');
  for (const key of captchaSecretsForRedaction()) {
    s = s.split(key).join('[redacted]');
  }
  return s;
}
