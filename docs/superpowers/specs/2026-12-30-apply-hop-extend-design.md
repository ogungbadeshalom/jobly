# Apply-hop extension (issue #512) — design

Date: 2026-12-30

## Intent

4 of 10 matrix platforms (Workday, Workable, BambooHR, Arbeitnow) never reach
an application form because the driver loads the listing but never completes
the platform's own Apply affordance chain. This design extends the existing
APPLY-HOP stage (`src/main/apply-agent.ts` loop, `src/main/apply-hop.ts` pure
DOM, `src/main/driver.ts` Playwright actions) so those four reach a rendered
form and fill identity fields.

## Goal

- Workable / BambooHR listings reach a rendered form (click their Apply / "Apply
  for This Job" button behind a cookie-consent overlay).
- Workday reaches the wizard past the "sign-in or continue" interstitial
  (take the no-account/continue path when offered).
- A job-board page (Arbeitnow) follows the outbound "apply" link to the
  employer's ATS, not a blog/article.
- Forms that render on first scrape skip the hop entirely (no regression).

## Non-goals

- No final Submit click on any re-drive (pause before submit, screenshot).
- No fix for other matrix defect classes (B, C, D, E from #510).

## Constraints

- TDD: failing test first (extend `tests/apply-hop.test.ts` with JSDOM
  anatomies drawn from the #510 recorded evidence), then green.
- Pure logic stays in `apply-hop.ts`; browser actions in `driver.ts`; the loop
  wiring in `apply-agent.ts`.
- Live re-drive uses real human data from the encrypted store, screenshots at
  every checkpoint shared to chat, developer bypass for the license gate
  (`JOBLY_BYPASS_LICENSE_GATE`) — never echo credentials.
- Base on fresh origin/main; work only in this session worktree; single simple
  git/npm/gh commands.

## Current mechanism (what exists)

- `apply-hop.ts`: `MAX_APPLY_HOPS=2`, `looksLikeApplyControl`,
  `findApplyCandidate` (href > text > attr; + a Greenhouse-only `/jobs/<id>`
  board-root fallback), `applyCandidateToSelector`, `nextApplyHopAction`
  (Apply CTA outranks a scraped form — r16/arbeitnow guard),
  `detectIframeSwitch`.
- `driver.ts`: `dismissConsentWall` (accept/agree/decline text match),
  `findApplyCandidateOnPage` (main + frames), `clickApplyCandidate`
  (selector / data-automation-id / JS click / SPA `/apply` goto),
  `scrapeFields`.
- `apply-agent.ts` loop (lines ~1228-1318): per hop — dismiss consent wall →
  find candidate → scrape → `nextApplyHopAction` → click → wait → re-scrape;
  then `waitForFormReady`.

## Why the four still fail / the gaps

1. **Workable / BambooHR**: their Apply button is behind a cookie-consent
   overlay. `dismissConsentWall` only matches accept/agree/decline *text*; a
   OneTrust-style or icon/×-only close is missed, so the Apply control stays
   masked and 0 fields scrape.
2. **Workday**: after `Apply`, a sign-in-or-continue interstitial appears; the
   loop re-scrapes it (0 fields) and the second hop finds no new apply CTA, so
   it stops. There is no "continue without account / guest" hop action.
3. **Arbeitnow (board)**: the Greenhouse-only `/jobs/<numeric>` board fallback
   does not cover a generic board that links *out* to an employer ATS. When no
   on-page apply control exists, the driver should follow the outbound
   application link (external `href`, "apply"/"apply now" labeled) to the
   employer's form.

## Design

### A. Broaden `dismissConsentWall` (driver.ts)
Add matches for cookie-banner text variants used by Workable/OneTrust
("Got it", "OK", "I accept", "Accept cookies", a close/× handler via
`aria-label`/`data-cookie`/`.onetrust-close-btn-ui`), while never auto-accepting
a GDPR *personal-data* wall (the human decides) beyond the existing safe
set. Keep it best-effort / swallow failures.

### B. Workday guest/continue interstitial (apply-hop.ts + driver.ts + apply-agent.ts)
New pure decision: when a hop's re-scrape yields 0 fields AND the page shows a
sign-in-or-continue affordance in a Workday context, perform a **continue** hop
element (the "Continue" / "Apply now" / guest option), never "Sign in".
- Add `nextWorkdayContinueAction`/a pure `findContinueCandidate(doc)` in
  `apply-hop.ts` (matches `aria-label`/text `continue without account`,
  `apply now` guest path, data-automation-id `continue`), testable under JSDOM.
- `driver.ts`: `clickContinueCandidate` mirroring `clickApplyCandidate`.
- `apply-agent.ts`: after a Workday Apply hop that yields 0 fields, run one
  continue-hop before giving up.

### C. Board-page outbound ATS link (apply-hop.ts)
Extend the board-root fallback beyond Greenhouse `/jobs/<id>`: when the page has
no Apply control and is a recognizable board, find the outbound application
link (an `<a>` labeled apply/apply now whose `href` is external to the current
origin — `https://<other-host>/...`) and surface it as the candidate to
navigate to (the employer's ATS). Prefer the request's exact label so a "Blog"
link is never chosen (r16 guard: the arbeitnow blog-article mis-nav came from
choosing the wrong element).

### D. Loop wiring (apply-agent.ts)
Order per hop = dismiss consent → find continue-candidate (workday) →
find apply-candidate → scrape → decide → act. Bounded as today
(`MAX_APPLY_HOPS`), extended by one workday continue when required.

## Tests (TDD, extend tests/apply-hop.test.ts + a new driver-surface test)

Recorded-anatomy fixtures from #510 (JSDOM HTML for Workday interstitial,
Workable cookie overlay + Apply, BambooHR "Apply for This Job", Arbeitnow
board outbound link):
- findContinueCandidate finds the guest/continue control in a Workday sign-in
  sheet and prefers it over "Sign in".
- findApplyCandidate finds Workable's Apply behind a cookie overlay once the
  overlay text is matched.
- board-root fallback returns an external employer-ATS href for a generic board
  page, and returns null when the only links are in-page (blog/about).
- existing tests still pass (no regression).

Followed by: **live re-drive** of the four #510 links (Workday JR347125,
Workable 1502484FBC, BambooHR careers/76, Arbeitnow board link) — screenshots
at every checkpoint, real human data, NO final Submit. PR open = done.

## Assumptions / calls

- The four live links are re-drivable tonight; the owner re-supplied the
  guards (no submit, license bypass).
- Cookie-dismiss only handles *consent-to-cookies* walls; personal-data/GDPR
  consent walls are not auto-accepted.