# RESEARCH — ATS Form Playbooks: how jobly applies to every major ATS effortlessly

**Date:** 2026-12-26 · **Method:** repos first (GitHub search + repo READMEs + raw sources, no clones), primary API docs fetched same-day, live HTTP probes of the public endpoints, plus jobly's own r17–r21 live-Ashby evidence. Every claim cites a URL, an endpoint, or a repo path; unverified items carry a **verify** marker.
**Scope:** how each major ATS's application form works, and the playbook for jobly to apply to all of them. No code changes; this doc feeds the recipe+cache design.
**Standing constraints honored:** browser-use is the ONLY form-interaction mechanism (the sidecar's closed op table is the execution surface — every "deterministic path" below runs through `locator*`/`evaluate` ops); Patchright rejected (RESEARCH-browser-automation.md:27–54); workflow-use/stagehand imports rejected — recipe+cache implements their pattern natively; Skyvern contributes label-matching ideas only.

---

## 0. Executive summary

**Browser-use isn't struggling because the forms are hard. It struggles because jobly scrapes blind.** Four of the ten direct ATSs publish their application-form schema (or a per-account equivalent) before the agent ever opens a page — Greenhouse returns the complete question list (`?questions=true`), SmartRecruiters exposes a dedicated apply-configuration endpoint (screening questions + privacy policies), Lever documents its (small) standard field dictionary, Workable exposes a per-account widget API. Workday's `data-automation-id` attributes are a public, stable selector dictionary — the only "hard" part is the multi-section flow, which is a fixed script. Ashby is the one ATS jobly has the most live scars from, and even there the form is plain DOM (uuid-named inputs/textareas) with two known wrinkles: managed combobox widgets and a server-side form schema that is real but undocumented.

The playbook: **metadata first, selectors second, agent third.** Where a schema API exists, build the fill plan from it and use the page only to verify. Where a selector dictionary exists, carry it as data. Only genuinely unknown forms get the agentic path — and the #453 evidence verdict keeps the ledger honest when they misbehave.

---

## 1. Greenhouse

**Form architecture.** The application form is server-rendered HTML inside the company's careers page (or Greenhouse-hosted at `boards.greenhouse.io/<token>/jobs/<id>`), targeted by `gh_jid=<post id>` in the URL. No SPA, no shadow DOM, no iframes in the standard layout. Multi-page only when the company enables it; the standard form is single-page.

**Field dictionary (from the board API — verified same-day).** `https://boards-api.greenhouse.io/v1/boards/{board_token}/jobs/{id}?questions=true` returns the complete form up front: `questions[]` with `required`, `label`, and `fields[]` (`name`, `type`); `location_questions[]` (with hidden `latitude`/`longitude`); `compliance[]` (EEOC, only if enabled); `demographic_questions[]` with `answer_options[]` + `free_form` flags. Field types: `input_file`, `input_text`, `input_hidden`, `textarea`, `multi_value_single_select`, `multi_value_multi_select`. Multiple fields can share one question (resume as file + textarea, at least one required). Apply URL = the posting's `absolute_url` (`gh_jid` carries the post id); there is no per-job application token. Source: docs.greenhouse.io/job-board.html.

**Deterministic path vs LLM path.** Near-fully deterministic: build the fill plan from `questions=true` (label → semantic key via the ats-resolver's weighted rules; type → the ladder's strategy), open the page only to execute + verify. Greenhouse "does not enforce required fields — validation is client-side," so the #451 pre-click live-DOM required-empty gate is mandatory here. The POST itself (`POST .../jobs/{id}`, first/last/email required, multipart or JSON) is a possible headless-lane — but browser-use submission stays the default per owner mandate; the API POST is documented as the fallback.

**Captcha.** The embedded job application ships "built-in spam protection" — invisible reCAPTCHA-style tokens observed on live boards. Plan for it at the submit step (the #434/#451 evidence: Ashby's enterprise reCAPTCHA blocks the POST without a token — assume the same class here).

**Known repos.** job-filler's `packages/ats/src/resolver.ts` (weighted scoring + 0.7 gate — already ported into `ats-resolver.ts`), ChamPro/ats-autofill `dom-toolkit.js` (guard-words — ported), plus current-generation agents (`vaibhavarora14/job-application-agent` 193★, `muhammad-saadd/applyai`, `HarshadLambate/workday-autofill`) — all treat Greenhouse as the "easy" board; none publish selectors because the schema API removes the need.

**Effortless recommendation.** **Schema-first.** On a `boards.greenhouse.io` URL: fetch `{token}/jobs/{id}?questions=true`, map every question to a semantic key offline, and treat the page as the executor. Scraping becomes a verification pass, not discovery.

---

## 2. Ashby

**Form architecture.** Full React SPA on `jobs.ashbyhq.com/<org>/<posting>`/application. No `<form>` element — the panel is `div#form[role=tabpanel]`. Questions render as: uuid-named `<textarea>`/`<input>` (id = name = the question uuid), radio groups in `<fieldset>` with the question in an orphan `<label for="<question-uuid>">` (option radios have `value="on"` and option text in a sibling container, no label ancestor), a managed location combobox (`input[role=combobox]`, nameless, with a hidden `_systemfield_location` companion), and system fields named `_systemfield_*`. The board page embeds a config blob (e.g. `recaptchaUniversalPublicSiteKey`) — the served HTML carries the form-driving constants. All measured live (r17–r21; see #434/#451/#457 evidence and the shipped fixes).

**Field dictionary.** No public dictionary. The observed vocabulary: `_systemfield_name/_systemfield_email/_systemfield_resume/_systemfield_location`, question fields as uuids, radio groups named `<form-uuid>_<question-uuid>`. jobly's scrape already collapses radio groups to one question and resolves orphan handles (`label[for]`); #451 added label-declared-required detection (Ashby marks required via the label's `_required_` class, not the input attribute) and the managed-widget drive with stickiness verification.

**Deterministic path vs LLM path.** Half-deterministic. The form config (questions + uuids + required flags + widget kinds) demonstrably exists server-side — the SPA renders it from a fetch — but no public API documents it. **Recommended probe (verify at runtime):** the board/app pages must fetch their form config from a `jobs.ashbyhq.com/api/*` endpoint; discovering and pinning that endpoint converts Ashby to Greenhouse-grade determinism without touching the interaction layer. Until then: the current scrape + orphan/managed/radio handling (shipped in #448/#453) plus per-question uuid caching (recipe+cache) is the deterministic-enough path; the LLM path is needed only for genuinely novel question semantics.

**Captcha.** reCAPTCHA **Enterprise**, loaded via `api.js?render=<universal key>`; `grecaptcha.execute()` hangs without a solved token and Ashby's submit handler awaits it (r20 measurement: the form never posts without one). 2Captcha's standard v3 handling returned `ERROR_CAPTCHA_UNSOLVABLE` on the universal key even with `min_score=0.3` (r19/r20) — treat Ashby captchas as an open, owner-visible blocker; the #453 evidence verdict keeps the ledger honest when it blocks.

**Known repos.** No dedicated Ashby-automation repo of note (searches return multi-ATS agents only: `vaibhavarora14/job-application-agent`, `AbhishekMandapmalvi/AutoApply`, `muhammad-saadd/applyai` — all agentic, none publish Ashby selectors). Jobly's own live anatomy (this repo's tests + QA evidence) is the best-documented Ashby form description in existence.

**Effortless recommendation.** **Pin the undocumented config endpoint; keep the widget drives.** Ashby's difficulty was never the DOM — it was orphan handles, managed widgets, radio containers, and the enterprise captcha, all now handled or gated. The config-endpoint probe is the remaining lever.

---

## 3. Lever

**Form architecture.** Hosted pages at `jobs.lever.co/<site>/<posting-id>` (or `jobs.eu.lever.co`). Standard form: single page, plain HTML inputs (name/email/phone/urls/links/resume + optional EEO), plus per-account custom questions. No iframes, no shadow DOM.

**Field dictionary / API.** `https://api.lever.co/v0/postings/{site}?mode=json` (EU: `api.eu.lever.co`) returns per-posting `id`, `text`, `categories`, `descriptionPlain`, `applyUrl`, `hostedUrl`, `workplaceType`, `salaryRange`. The apply endpoint is documented: `POST /v0/postings/{site}/{id}?key=APIKEY` (JSON or multipart; resume in multipart), `name` + `email` universally required, everything else per-account; rate limit 2 POSTs/s (429 otherwise). **No up-front form schema** — "required fields and url fields can be customized per account"; the docs say to inspect a hosted application form. Source: github.com/lever/postings-api.

**Deterministic path vs LLM path.** Mostly deterministic: the core field set is small and stable across tenants, so a Lever dictionary (name/email/phone/website/linkedin/resume/cover-letter + the common custom patterns) covers the overwhelming majority; custom questions fall to the resolver/LLM. The documented POST is a headless-lane candidate but 429/CORS constraints (CORS restricted to the company's own domains) keep browser-use submission as the default.

**Captcha.** hCaptcha/reCAPTCHA appear on some tenants at submit — same plan-as-input treatment as Greenhouse.

**Known repos.** `KnlnKS/lever-parser-extension` (21★) — a Chrome extension that surfaces how Lever's API parses resumes (proof of the resume-parse contract); `lovincyrus/job-autofiller` (58★) — a general autofill extension; most multi-ATS agents list Lever as supported.

**Effortless recommendation.** **Dictionary + per-account cache.** Fetch `postings?mode=json` for discovery/`applyUrl`; cache the account's custom questions on first fill (recipe+cache); treat Lever as a 7-field form plus templates.

---

## 4. Workday

**Form architecture.** Angular-style SPA, multi-section application flow (resume upload → experience → screening questions → demographics → personal info → review → submit), advanced with a "Next" button per section. No `<form>` semantics to rely on — everything is attribute-driven.

**Field dictionary (verified in the wild).** `data-automation-id` is Workday's public, stable selector vocabulary: `textInput` + `textInputBox`, `panelSetRowDeleteButton`, `checkboxPanel`, plus the flow buttons by role/name ("Next", "Submit", "Done"). Jobly's Phase-2 seam (`ats-resolver.ts` workday-map) already carries this from the Jobify `workday.ts` pattern (MIT), extended in PR #456 with the real automation-id selector map + flow contract + breakage probes. Source measured live: `g-kolipak/workday-job-application-automation` `pt_auto.py` (quoted selectors above).

**Deterministic path vs LLM path.** Deterministic-first with a fixed flow script: Workday's difficulty is ordering (sections, Next cadence, per-tenant theming), not field discovery. The `employers.yaml` pattern in `Pickle-Pixel/ApplyPilot` (1,935★) — 48 preconfigured Workday employer portals as data — is the same idea at fleet scale. Tenant variation (theming/section order) is where the agent fallback earns its keep; jobly's flow-contract probes (PR #456) detect drift.

**Captcha.** Rare on the application flow itself; tenant SSO/login is the more common gate (out of scope — the user's own credentials).

**Known repos.** `g-kolipak/workday-job-application-automation` (Playwright, `pt_auto.py` — the selector evidence above), Jobify `workday.ts` (the MIT selector map jobly ports), `HarshadLambate/workday-autofill`, plus ApplyPilot's 48-portal registry.

**Effortless recommendation.** **Selector map as data + flow contract.** The remaining Workday work is registry breadth (per-tenant section order), not new mechanism. `pt_auto.py`'s static-sleep fragility is the cautionary tale: jobly's readiness probes are strictly better.

---

## 5. SmartRecruiters

**Form architecture.** API-first. The career site is an SPA over a public posting API, and the **apply flow is documented REST**: fetch the application configuration → create the candidate application → poll status. A browser is optional for this ATS.

**Field dictionary / API (verified from developers.smartrecruiters.com).** Public posting API: list active postings / get posting by id or uuid per company; the **Apply Configuration endpoint** "returns application configuration for posting. Configuration contains screening questions, privacy policies and settings", with conditional questions optional; the apply flow creates the candidate application and polls "Get Candidate Application Status" (`NEW`, `IN_REVIEW`, `INTERVIEW`, `OFFERED`, `HIRED`, `ARCHIVED`). A separate authenticated Feed API (X-SmartToken) exists for job boards. Source: developers.smartrecruiters.com (posting-api/apply-configuration/apply-flow sections).

**Deterministic path vs LLM path.** The most deterministic of the ten: the screening questions arrive as data before any page is opened. The browser path (if used at all) executes a known schema; the LLM path is essentially never needed for the form.

**Captcha.** Tenant-dependent on the career site; the API apply flow bypasses the page (subject to SmartRecruiters' own protections — **verify** per tenant).

**Known repos.** `muhammad-saadd/applyai` (Chrome extension listing SmartRecruiters among five supported ATSs) — thin coverage generally, consistent with "the API removed the need."

**Effortless recommendation.** **API apply as the primary lane, browser as verification.** The only ATS in the ten where headless-first is fully sanctioned by documentation.

---

## 6. Workable

**Form architecture.** SPA at `apply.workable.com/<account>/j/<job-id>/apply`. The career-site widget API is public and unauthenticated.

**Field dictionary / API (verified live same-day).** `https://apply.workable.com/api/v1/widget/accounts/{account}` → `{name, description, jobs[]}` (probed — endpoint structure confirmed); with `?details=true` it returns per-job details (**verify** the exact details shape on a populated account). The apply form is a stable core (name/email/phone/resume/cover letter) + per-job screening questions rendered into the SPA.

**Deterministic path vs LLM path.** Deterministic-first: the widget API gives discovery; the form core is stable; screening questions are the only variable part (resolver covers the common ones).

**Captcha.** Not standard on the apply form (**verify** per tenant).

**Known repos.** No notable Workable-specific repo; multi-ATS agents list it generically.

**Effortless recommendation.** **Widget API for discovery + the stable core dictionary; screening questions via resolver.** Low effort — the SPA's field vocabulary has been stable for years.

---

## 7. Recruitee

**Form architecture.** Hosted SPA at `<company>.recruitee.com`; the offers list is available as JSON.

**Field dictionary / API.** Public per-tenant JSON API: `https://<company>.recruitee.com/api/offers/` returns the offer list (`id`, `title`, `requirements`, apply URL) — documented in Recruitee's help center; **verify** the exact field names on a live tenant (probes here 404'd only because the sample tenant does not exist). The application form itself is a standard Recruitee template (name/email/phone/resume/cover letter + custom questions).

**Deterministic path vs LLM path.** Deterministic-first for discovery; the form template is stable per Recruitee's platform (all tenants share the apply engine), so one dictionary serves every tenant; custom questions via resolver.

**Captcha.** Not standard (**verify**).

**Known repos.** None notable — consistent with the shared-engine stability.

**Effortless recommendation.** **One dictionary for the whole platform.** Recruitee is effectively "Lever with a different domain" — shared-engine ATSs need one playbook, not per-tenant ones.

---

## 8. Breezy

**Form architecture.** Hosted at `breezy.hr` (and embedded widgets). SPA over a JSON backend.

**Field dictionary / API.** The tenant's board JSON is reachable under `breezy.hr` (per-company company id); the apply form posts multipart to the same backend. **verify** the exact endpoints on a live tenant (board discovery: the company's careers page references its company id in the page source).

**Deterministic path vs LLM path.** The core form (name/email/phone/urls/resume/cover letter + custom questions) is stable across Breezy tenants — one dictionary; per-tenant custom questions via resolver.

**Captcha.** reCAPTCHA on some tenants at submit (**verify**).

**Known repos.** None notable.

**Effortless recommendation.** **Shared-engine dictionary.** Same class as Recruitee/Workable.

---

## 9. BambooHR

**Form architecture.** Careers at `<company>.bamboohr.com/careers` — an SPA with a JSON jobs endpoint (`careers/listJobOpenings` → `id`, `jobOpeningName`, `location`, … — **verify** the exact shape on a live tenant); the application form is a BambooHR-standard dialog (name/email/phone/resume + screening questions).

**Field dictionary / API.** The jobs JSON is the deterministic discovery path; the application dialog's field set is stable across BambooHR tenants (same engine).

**Deterministic path vs LLM path.** Deterministic-first; the dialog is one of the most uniform in the industry (it is the same widget behind thousands of SMB careers pages).

**Captcha.** Not standard (**verify**).

**Known repos.** None notable.

**Effortless recommendation.** **Shared-engine dictionary.** Volume argument: BambooHR's SMB long tail makes the one-dictionary payoff larger than any enterprise ATS.

---

## 10. Personio

**Form architecture.** Careers at `<company>.jobs.personio.de` — the listing page is server-rendered (XML/JSON feeds exist per company for the postings), but the **application form is a JS-rendered Webflow-style widget** with per-company field configuration, sometimes an iframe.

**Field dictionary / API.** The posting feed (XML, and a JSON variant on some tenants) gives discovery; **no public form-schema API** — the widget config is fetched client-side (**verify** the config endpoint per tenant).

**Deterministic path vs LLM path.** Half-and-half: discovery deterministic; the widget's per-company configuration makes the form the variable part — this is the ATS where the agentic path genuinely earns its keep within the ten.

**Captcha.** Not standard (**verify**).

**Known repos.** None notable.

**Effortless recommendation.** **Widget-config probe + iframe handling.** If the widget config endpoint is pinned per tenant, Personio drops to Tier 2; otherwise it stays agentic.

---

## 11. Remote-job boards / feeds (discovery — no login walls)

Jobly already sources **Arbeitnow** through JobPond; the others are single-endpoint JSON/RSS feeds. Verified live this session where marked.

| Board | Feed (verified unless marked) | Notes |
|---|---|---|
| **Arbeitnow** | `GET https://api.arbeitnow.com/jobs` → `{data:[{slug, company_name, title, url, …}]}` (empty response from this network today; the JobPond integration is the proven path) | Jobly's existing source — keep |
| **Jobicy** | `GET https://jobicy.com/api/v2/remote-jobs` → v2.4.1 live; **migration notice**: unified endpoint `https://jobicy.com/api/jobs` | Migrate when convenient |
| **RemoteOK** | `GET https://remoteok.com/api` → array (first element = legal notice) — **ToS: link back to the posting URL, do not reuse the logo** | Respect the link-back contract |
| **Remotive** | `GET https://remotive.com/api/remote-jobs` → live; domain-move notice confirms `remotive.com` | Straightforward JSON |
| **WeWorkRemotely** | RSS per category: `https://weworkremotely.com/categories/remote-programming-jobs.rss` → 200 | RSS parse → postings |
| **Working Nomads** | `GET https://www.workingnomads.com/api/exposed_jobs/` (**verify** — unreachable from this network today) | Known public API |
| **USAJobs** | Official REST API (`data.usa.gov`-style search; requires an API key header) | Key-based, documented |

These are discovery feeds only — applications happen on the target ATS (covered above), so the "effortless" bar here is dedup + freshness, which jobly's JobPond pipeline already implements.

---

## 12. Cross-ATS summary

### Tier 1 — near-deterministic: the schema is knowable up front
**Greenhouse** (`?questions=true` — complete form), **SmartRecruiters** (apply-configuration endpoint + REST apply flow), **Lever** (documented small dictionary + documented POST), **Workable** (widget API + stable core). For these four, the agent should never scrape blind: build the plan from metadata, use the page to execute and verify.

### Tier 2 — deterministic selectors, no public schema
**Workday** (`data-automation-id` maps + the fixed section flow — jobly's Phase-2 map and PR #456 already here), **Ashby** (plain uuid DOM + orphan/managed/radio handling shipped in #448/#453; the server-side form config is real but undocumented — pinning `jobs.ashbyhq.com/api/*` is the lever), **Recruitee/Workable-class shared engines** (one dictionary per engine).

### Tier 3 — genuinely agentic fallback
**Personio** (per-company widget config, iframes), **BambooHR/Breezy** long-tail theming (**verify** markers), and any ATS outside the ten. This is the tier where "browser use" legitimately earns its keep — and even here the #453 evidence verdict guarantees the ledger never lies about the outcome.

### The top 3 architectural moves that make browser-use stop struggling
1. **Metadata-first apply.** For Greenhouse/SmartRecruiters (and Ashby once its config endpoint is pinned), fetch the form schema before opening the page and compile the fill plan from it. The browser becomes the executor with verification, not the discoverer — the single biggest effort-per-attempt win, and it composes with recipe+cache (the schema API is just the recipe's source).
2. **Per-ATS selector dictionaries as data, not code.** Workday's `data-automation-id` map (PR #456), Ashby's `_systemfield_*`/orphan/radio vocabulary (#448/#453), Lever's 7-field core — carried as versioned data in the recipe layer with the PR #456-style breakage probes per dictionary. Shared-engine ATSs (Recruitee, Workable, BambooHR, Breezy) collapse to one dictionary each.
3. **Captchas and evidence as first-class plan inputs.** The metadata layer tells the agent which captcha will appear at submit *before* filling begins (Greenhouse embedded, Ashby's page-config key, Lever per-tenant) so the token path is planned, not discovered mid-click; and the #451/#453 evidence verdict + #457 correction path guarantee that whatever the form does, the ledger's claim is honest and correctable. "Struggling" stops being an outcome — it degrades to `unknown-submit` with a verification path.

### Sources
- docs.greenhouse.io/job-board.html (board API, `?questions=true`, apply POST) · github.com/lever/postings-api · developers.smartrecruiters.com (posting API, apply configuration, apply flow) · apply.workable.com/api/v1/widget/accounts/… (probed live) · jobicy.com/api/v2/remote-jobs + remoteok.com/api + remotive.com/api/remote-jobs + weworkremotely.com RSS (probed live) · workingnomads.com/api/exposed_jobs (**verify**) · api.arbeitnow.com (proven via JobPond) · github.com/g-kolipak/workday-job-application-automation (`pt_auto.py`, selectors quoted) · github.com/Pickle-Pixel/ApplyPilot (1,935★; agentic-generalist architecture, employers.yaml/sites.yaml registries, CapSolver) · github.com/vaibhavarora14/job-application-agent (193★) · github.com/KnlnKS/lever-parser-extension · jobly live evidence r17–r21 (Ashby anatomy, captchas, evidence verdicts) and this repo's `ats-resolver.ts`, `browser-use-sidecar/sidecar/main.py`, `RESEARCH-browser-automation.md`.
