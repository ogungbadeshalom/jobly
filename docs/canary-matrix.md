# Per-ATS canary matrix — procedure, safety rules, recording format

Item 2 of the browser-automation evidence baseline. The canary matrix turns
the per-ATS instrumentation (item 1, `scripts/apply-ats-report.ts`) into
ground truth: for each ATS, drive real tenants to the review gate (or the
first failing step) and record WHICH step fails.

## SAFETY RULES (non-negotiable)

1. **NO SUBMISSIONS ON CANARY RUNS.** Real submissions to random employers
   are not authorized for this matrix. Step-failure identification does not
   need a submission.
2. Concretely: autopilot stays OFF (the default). The run's stop point is the
   **review gate** (`awaiting-review`) or the first failing step — whichever
   comes first. The agent can never submit without a review-gate approval;
   do not approve, do not enable autopilot.
3. At the review gate, close with **"Cancel — don't apply"** so the row ends
   `cancelled` (never `submitted`) and the canary record stays honest.
4. Never enter real credentials or solve CAPTCHAs on canary runs; blockers
   are recorded as the failing step (`CAPTCHA_FAILED` / `SESSION_AUTH`) and
   the run stops there.

## The matrix

| ATS             | Priority | Tenants to drive | Note |
| --------------- | -------- | ---------------- | ---- |
| workday         | 1        | 5–10             | NEVER tested end-to-end. Phase-2 seam fill is item 3. |
| smartrecruiters | 1        | 5–10             | Recipe stub (`RECIPES.smartrecruiters = null`). |
| bamboohr        | 1        | 5–10             | Fingerprint added in item 1; no recipe. |
| recruitee       | 1        | 5–10             | Fingerprint added in item 1; no recipe. |
| ashby           | control  | 3–5              | r13–r20 coverage exists; re-verify as control. |
| greenhouse      | control  | 3–5              | r13–r20 coverage exists; re-verify as control. |

Tenants come from the live JobPond `applyable=1` pool (direct-ATS only,
login-wall listings excluded server-side):

```
node --experimental-strip-types -e "…" # not needed — curl:
curl "https://jobpond.pitchr.com.ng/pool/fresh?limit=50&applyable=1&source=workday"
curl "https://jobpond.pitchr.com.ng/pool/fresh?limit=50&applyable=1&source=smartrecruiters"
curl "https://jobpond.pitchr.com.ng/pool/fresh?limit=50&applyable=1&source=bamboohr"
curl "https://jobpond.pitchr.com.ng/pool/fresh?limit=50&applyable=1&source=recruitee"
```

## Run procedure (the r13–r20 QA pattern)

Per tenant:

1. Fresh user-data dir per run: `JOBLY_QA_USER_DATA=<dir>` (a real directory
   path), launch the built app, browser-use driver active (default).
2. Feed the listing into the queue (search/apply intent or the Jobs panel).
3. Plan → Proceed → watch the run in the run modal + per-job log.
4. Drive until **the review gate** or **the first failing step**; record the
   run (template below); cancel at the gate ("Cancel — don't apply").
5. The per-ATS `ats` field (item 1) lands on every journal line + ledger row
   automatically; `scripts/apply-ats-report.ts <userData>/apply-state/apply-journal.jsonl`
   aggregates the matrix after the batch.

### Per-run record template

| Field | Value |
| ----- | ----- |
| tenant url | the application/listing URL |
| ats | `fingerprintAts(url)` (item 1) |
| result | `awaiting-review` \| `failed` \| `blocked` |
| failed step | the journal `step` (e.g. `waitForFormReady`, `fillField`) |
| taxonomy | `classifyTaxonomy` value from the journal line |
| workday class | `iframe-switch` \| `rerender` \| `consent-wall` (item 3 probes) |
| journal lines | `apply-journal.jsonl` line refs for the run |

## Status — 2026-12-26: BLOCKED on pool composition

The matrix could not be executed today. Probes against the live pool
(`applyable=1`, 7-day window) returned **zero tenants for every canary ATS**:

| `source=` | count |
| --------- | ----- |
| `workday` / `stapply:workday` | 0 |
| `smartrecruiters` | 0 |
| `bamboohr` | 0 |
| `recruitee` | 0 |
| `greenhouse` / `stapply:greenhouse` | 0 |
| `ashby` | 0 |
| (unfiltered `applyable=1`) | all rows `source: "arbeitnow"` (CH/NL feeds) |

This is the same blocker class that held #423: the live pool is currently
fed only by arbeitnow country feeds, none of which surface direct-ATS
application forms. The matrix runs as soon as JobPond ingests
workday/smartrecruiters/bamboohr/recruitee (or greenhouse/ashby for the
controls) — this document is the ready-to-execute harness for that moment.

Second constraint: the executing session needs a buildable worktree (this
evidence-baseline session runs without dependencies and cannot build the
app) — a QA session with the standard build step executes the matrix using
this procedure verbatim.
