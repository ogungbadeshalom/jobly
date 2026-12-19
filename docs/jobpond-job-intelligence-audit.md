# JobPond job-intelligence audit (issue #273)

**Date:** 2026-12-19 · **Method:** WebFetch of the repo README + spec (anti-clone rule honored — no clone, no checkout). **Repo studied:** https://github.com/ogungbadeshalom/JobPond (the project's own JobPond service; the brief's `morluto/rea` pointer was already audited in `REA-actify-analysis.md` — it is a reverse-engineering toolkit with zero job features, confirmed there and re-confirmed below).

## What JobPond actually is

A self-hostable "job-intelligence service": a river daemon refills a SQLite job pool from free sources and serves it over HTTP with a no-login dashboard. (`ogungbadeshalom/JobPond` README, default branch `main`.)

## Feature-by-feature findings

| Feature | Exists in JobPond? | Evidence (repo docs) | Jobly status |
|---|---|---|---|
| Resume-aware ranking | **Yes — profile-based fit ranking** | `profile.json` (env `RIVER_PROFILE`, default `./profile.json`): "Only `skills` can *include* a job (exact whole-token match, or all tokens of a multi-word skill as a phrase)"; `name`, `identity.headline`, `keywords`, `summary`, `experiences` only *rank*, never include. Purpose: free-text noise ("developer", "engineer") "never floods results". | Jobly already surpasses this with **local** fit scoring (`src/jobpond/fit-score.js`): keyword overlap + title-match bonus, 0–100, deterministic, unit-tested (`test/jobpond.test.js`). Server `fit_score` is treated as a hint only (`src/jobpond/client.js` header). |
| Freshness filtering | **Yes** | `GET /pool/fresh` supports `limit`, `days`, `source`; `days` = "only jobs added in the last N days (default 7, configurable via `FRESH_DAYS`)"; unfiltered results ordered by `first_seen` desc. Auto-expiry (`RIVER_EXPIRY_DAYS`, default 14) + pruning (`RIVER_PRUNE_DAYS`, 30) + refill floor keep the pool topped up. | Jobly uses `/pool/fresh` only for the keyword-less ranked flow (`src/jobpond/search-route.js`, PR #243/#252); no `days`-based fresh-vs-seen delta yet → this PR adds it. |
| "New matches since last time" / delta surfacing | **Partial** | No first-class "new since last fetch" endpoint. Closest: `first_seen` ordering on `/pool/fresh`, dashboard "added/expired today" counters, and marked jobs (`POST /pool/mark`, status `applied|skipped|expired`) "drop out of fresh results" — so the pool itself never re-serves a processed job. | Jobly must track "seen" client-side → this PR adds a seen-store sweep (`src/main/fresh-matches.ts`) that diffs fetched jobs against previously surfaced ids. |
| Saved-search alerts | **No** | Not mentioned in README or `JobPond-SPEC.md`. | Out of scope for #273 (chat intent + launch sweep stand in for alerts). |
| Semantic search | **Yes (server-side)** | `/pool/search?q=` — bge-m3 embeddings via sqlite-vec, needs `FREEINFERENCE_API_KEY`; "quietly falls back to keyword search — it never errors" (keyword mode example `score=0.3333`). | Already consumed as-is by Jobly (`searchJobs`, `src/jobpond/client.js`); unchanged here. |

## What this PR takes from the audit

1. **Keep ranking local** (privacy contract — resume text never leaves the device; JobPond's own `profile.json` mechanism is the same idea server-side, but Jobly correctly refuses to ship resume content anywhere).
2. **Add seniority weighting** to the local score — JobPond's "skills include, everything else ranks" insight generalized: title/role alignment and seniority consistency now *rank*, while plain keyword overlap still dominates the base score (tested in `test/jobpond.test.js`).
3. **Freshness = client-side delta over `first_seen`-ordered fresh pools**: JobPond guarantees marked/processed jobs leave the fresh pool, and `/pool/fresh` accepts `days` — Jobly's fresh-match sweep (`src/main/fresh-matches.ts`) fetches recent jobs, scores them against the resume, and surfaces only ids not seen in a previous sweep. Presentation only — never auto-queued, per the act-or-ask contract (UX-brief §2.2: "Search jobs — no gate; Score/match — no gate").
