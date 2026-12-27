# RESEARCH — Workday application anatomy (Phase 1, research-first)

*Research date: 2026-12-27. Phase 1 of the Workday plan — no app runs; Phase 2 (the live CDP
diagnosis on the Salesforce tenant) executes §6 verbatim when the app frees up.*

**Evidence classes used in this doc:**
- **[REF]** — reference-verified: read directly from `g-kolipak/workday-job-application-automation`
  (`pt_auto.py`, the sole script, MIT — the same reference #456 mined).
- **[CODE]** — already on main: `src/main/ats-resolver.ts` (`WORKDAY_AUTOMATION_MAP`,
  `WORKDAY_FLOW`), `form-collect`'s `automationId` capture, the agent's Workday-gated probes.
- **[MEASURED]** — observed live in the QA rounds (r16 no-form defect, r38) or in this research
  (the tenant-root HTTP 500s, noted in §2.4).
- **[HYP]** — working hypothesis from the Workday platform knowledge; Phase 2 measures it before
  anything builds on it.

---

## 1. The anatomy — how Workday career sites are built

### 1.1 The two Workday worlds [REF]+[HYP]

`g-kolipak/pt_auto.py` drives **`www.myworkday.com/asu/d/task/1422$3898.htmld`** — the *employee
portal* world (`myworkday.com/<tenant>`), reached behind a sign-in, where applications are the
"student jobs" task flow. External applicants hit the *career-site* world:
**`https://<tenant>.wd<N>.myworkdayjobs.com/<site>`** (e.g. `salesforces.wd1.myworkdayjobs.com/Salesforce`,
`nvidia.wd1.myworkdayjobs.com/NVIDIAExternalCareerSite`). The two worlds share the same widget
vocabulary (`data-automation-id`) but differ in entry, auth, and shell:

| | employee portal (`myworkday.com`) [REF] | career site (`myworkdayjobs.com`) [HYP→§6 measures] |
|---|---|---|
| entry | sign-in wall → the task URL | public job listing → the posting → the Apply fork |
| auth | `#username`/`#password` + the device-trust prompt ("Yes, this is my device") | none for the apply wizard; the account-vs-manual fork (`apply-manually`) |
| shell | the Workday task shell (the same SPA) | the careers SPA shell over the same widget layer |
| jobly relevance | not our target | **our target** |

Jobly's flow contract (#456's `WORKDAY_FLOW.entry`) already targets the career-site fork:
`['apply-cta', 'apply-manually']` — the two-hop entry, matching `MAX_APPLY_HOPS = 2`. [CODE]

### 1.2 The SPA shell and the wizard rendering [HYP→§6 measures]

The career site is a client-rendered SPA: the static shell is thin, the job list and the wizard
mount async. Within the apply wizard **the URL does not change per step** — the pages
(replace/add-/documents → the question pages → demographics → review → submit) re-render inside
the same task view, one `<div>`-tree swap per step. This is why the g-kolipak script's only
reliable "page changed" signal is `wait_for_load_state("load")` — and even that appears only
three times; everywhere else it leans on fixed `time.sleep(5..6)` walls. [REF]

Implication for Jobly: **per-step readiness cannot be inferred from navigation** — it needs an
explicit readiness probe (§6 measures what signal is stable: the step container's
`data-automation-id`, the absence of the prior step's ids, or a wizard-progress marker).

### 1.3 The iframe question — what is actually known [REF]/[HYP]/[MEASURED]

- The g-kolipak script contains **zero frame handling** — every locator targets the top-level
  page. On the ASU portal (2024-era), the task flow rendered top-level. [REF]
- Jobly's #456 instrumentation lists `iframe-switch` as an expected breakage class (the frame-set
  snapshot across each hop). [CODE]
- Jobly's live Workday encounters so far: r16 measured a **no-form** classification (the scrape
  found no application form), r38 the same. Neither round reached a live wizard. [MEASURED]
- The legacy Workday career-site generations (WDL4/WDL5 era) embedded the apply form in an
  iframe; the modern myworkdayjobs generation renders the wizard in the top document. Which
  generation a given tenant runs is **not statically decidable** — it is the FIRST thing §6
  measures on the live Salesforce tenant. [HYP]

**Working stance:** treat the frame tree as *unknown per tenant*; the ladder must be frame-aware
by construction (§7) rather than assuming either world.

### 1.4 The anti-bot posture [MEASURED]+[HYP]

- Both tenant roots probed in this research (`salesforces.wd1.myworkdayjobs.com/Salesforce`,
  `nvidia.wd1.myworkdayjobs.com/NVIDIAExternalCareerSite`) returned **HTTP 500 to a plain
  non-browser client** before any content — the edge filters non-browser requests ahead of
  rendering. Real browsers pass; Jobly's CDP-attached real Chrome passes. [MEASURED]
- No CAPTCHA observed in the reference flow, and none reported on the career-site wizards in the
  wild. The device-trust prompt ("Yes, this is my device") is a portal-auth artifact, not a
  career-site gate. [REF]+[HYP]
- The practical posture: aggressive client-side re-rendering (the virtualized DOM, #456's
  `rerender` class) and edge-level filtering — not interactive challenges. The honest-failure
  contract stays the fallback.

---

## 2. The field dictionary — data-automation-id

### 2.1 How Workday names controls [REF]+[CODE]

Every interactive control carries `data-automation-id`; the SEMANTIC identity often lives one
level up on the wrapper's `data-metadata-id`:

```html
<!-- [REF] the nested-textInput anatomy, quoted from the reference -->
<div data-automation-id="textInput" data-metadata-id="textInput.jobHistoryCompany">
  <input data-automation-id="textInputBox" />
</div>
```

Generic ids (`textInput`, `textInputBox`, `checkboxPanel`, `radioPanel`, `toggle`, `selectBox`,
`prompt`, `dataGrid`, `datePicker`) are **non-contracts** — they repeat on every field. #456's
`form-collect` already captures the wrapper's `data-metadata-id` onto the field (`automationId`)
and `resolveField` refuses the generic ids. [CODE]

### 2.2 The verified dictionary on main [CODE]

`WORKDAY_AUTOMATION_MAP` (18 entries + 1 metadata key) — person/contact (email, phone-number,
first/last/middle/full name), address (addressSection_addressLine1/2, city, country,
stateProvince, postalCode), links (linkedin, github, website), wizard pages (previousPage,
nextPage, applyFlowStep, worker-role-wordmark), widgets (workdaySkills, educationSection_degree,
educationSection_school), and `textInput.jobHistoryCompany → experience.company`.

### 2.3 What the reference adds beyond the map [REF]

Selectors the reference USES but the map does NOT yet carry (candidates for Phase 2's measured
additions — **do not add unmeasured**; each is one live dump away):

| selector (verbatim) | drives |
|---|---|
| `#username`, `#password` | the portal sign-in wall |
| `input[type="file"]` (plain) | the resume + cover-letter uploads (the FIRST wizard page) |
| `[data-automation-id='panelSetRowDeleteButton']` | the job-history row delete |
| `[data-automation-id='checkboxPanel']` (nth-indexed!) | the demographics consent boxes — INDEXED access, i.e. the boxes carry NO distinguishing ids in that render |
| `.WMWF` | a mystery widget-dismiss class (fired after the date pick) |
| `get_by_role("option", name=…).locator("div").nth(1)` | the dropdown pick — the clickable div is NESTED inside the role=option |
| `get_by_label("Calendar")` → `get_by_label("Selected Today Thu 4 Sep")` | the date picker: open by the Calendar label, pick the pre-labeled "today" entry |
| role/text navigation: `MENU`, `Jobs Hub`, `Find Student Jobs`, `Next`, `Submit`, `Done`, `Sign In`, `Apply Student Internal Career` | the flow spine |

The reference's indexing habits (`nth(0)`/`.nth(1)`/`nth(3)`/`nth(6)`) are a warning, not a
pattern: they pin ONE tenant's render. The diagnosis script (§6) exists to replace every `nth`
with a measured semantic handle.

### 2.4 The gaps (map vs reference vs live) [CODE]+[REF]

1. The map has **no coverage for**: the date picker, the demographics checkbox panels, the
   consent/privacy radio, the file-input identity on the documents page, the review-page
   controls, the Sign-Out/session-continue wall.
2. The reference has **no career-site coverage at all** (portal-only) — the career-site entry
   (`apply-cta`/`apply-manually`) and the listing→posting hop are Jobly-side contracts awaiting
   live measurement.
3. The nested-input identity (`data-metadata-id`) is captured for `textInput` only; the same
   wrapper pattern repeats for `checkBox`, `radioSet`, `select`, and `datePicker` wrappers —
   Phase 2 confirms whether `data-metadata-id` generalizes (it should; it is Workday's own
   field-binding id).

---

## 3. The flow

### 3.1 The reference flow (portal), verbatim order [REF]

sign-in → device prompt → per job: MENU → Jobs Hub → Find Student Jobs → scroll → the job link →
the apply click → **upload resume** → Next → **edit job history** (delete the seeded row, fill
the company) → **upload cover letter** → Next → **four eligibility dropdowns** → Next →
**demographics** (gender, veteran, the checkbox panels) → Next → **personal info + the date
picker + the privacy radio** → Next → **Submit** → Done.

### 3.2 The career-site flow (the Jobly target) [CODE]+[HYP]

listing → the posting → hop 1: the Apply control (`apply-cta`) → hop 2: **"Apply manually"**
(`apply-manually`, the account-vs-manual fork) → the wizard pages (#456's order:
`resume-upload → job-history → eligibility → demographics → personal-info → review-submit`) →
Submit → the confirmation. The fork and the per-page order are #456 contracts — Phase 2 measures
the REAL page order on the Salesforce tenant (tenants configure which pages exist; the order is
tenant-configurable, not universal [HYP]).

### 3.3 Step-transition mechanics [REF]

The only trustworthy transition signal in the reference is `wait_for_load_state("load")` after
each Next; everything else is fixed sleeps (5s after the sign-in, 6s after the cover-letter
upload, 3s after the job-history edits). The reference NEVER verifies which step it landed on —
it trusts the sleeps. Jobly cannot: the scheduler gaps and the honest-refusal contract require a
POSITIVE per-step readiness signal (§6 measures the candidates).

---

## 4. The known breakage classes

| class | mechanism | evidence |
|---|---|---|
| **iframe-switch** | the wizard renders top-level on modern tenants, but the frame tree is tenant/generation-dependent; locators cached against the wrong document die silently | #456's probe exists; §6 measures the live frame tree first [CODE]+[HYP] |
| **rerender** | Workday's virtualized DOM re-renders between hops — a filled field's readback fails or the field vanishes mid-flow | #456's probe (the first failed fill on a Workday row); the reference fights it with sleeps [CODE]+[REF] |
| **consent-wall** | the cookie/consent banner reappears mid-flow (hop > 0) and must be re-dismissed before the next probe | #456's probe [CODE] |
| **the indexed-selector fragility** | `checkboxPanel` nth(6), `panelSetRowDeleteButton` nth(3) — one tenant's render order pinned in code; any page-shuffle breaks it | [REF] — the anti-pattern §6's dictionary work replaces |
| **no-form classification** | Jobly's r16/r38 Workday encounters classified the page as having NO application form — the wizard either did not reach the form document or the form lives behind a frame/gate the scrape did not cross | [MEASURED] |
| **the signed-out continue wall** | the career-site fork offers account-continue vs manual; the account path can surface a sign-in interstitial mid-wizard (session expiry on long forms) | [HYP] — §6 records whether the Salesforce wizard offers/exposes it |
| **the scheduler/session gap** | Workday sessions expire on long forms; a paused run resuming minutes later may find the wizard session-reset to step 1 with the fields emptied | [HYP] — the same class as the re-drive's stale-page recovery (#434), plus a step-reset |

---

## 5. The Workday-specific widget recipes [REF]+[CODE]

| widget | recipe |
|---|---|
| dropdown (prompt) | open by label, pick via `role=option` — **click the nested div inside the option, never the option text alone** (the option's clickable surface is a child div) |
| textInput | the visible input is the INNER `data-automation-id="textInputBox"`; the identity is the wrapper's `data-metadata-id`; the drive types into the inner box |
| file upload | a plain `input[type="file"]` — `setInputFiles`; the resume page is the FIRST wizard page (a missing file SKIPS in the reference — Jobly must not: the #186 loud-failure contract) |
| checkbox panels | the demographics boxes carry no distinguishing ids in the measured render — the identity must come from the wrapper `data-metadata-id` or the panel's label text |
| date picker | open by the `Calendar` label, click the pre-labeled "today" entry (`Selected Today <weekday> <date>`), dismiss via the `.WMWF` shell class — no generic date-entry logic exists in the reference; §6 dumps the real input structure |
| radio | `get_by_text(..., exact=True)` or the label→filter→nested-div chain (the privacy "I do not want to answer") |

---

## 6. The diagnosis script spec — Phase 2 executes this on the live Salesforce tenant

One read-only CDP session over `salesforces.wd1.myworkdayjobs.com/Salesforce` (a real browser via
Jobly's CDP driver; the tenant 500s a non-browser client — §1.4). Every measurement dumps JSON to
`$TEMP/workday-diag/`. NO fills, NO submits on this pass — discovery only.

### 6.1 The frame tree (answers §1.3 first)

```json
{ "step": "listing|posting|wizard-step-N",
  "frames": [{ "url": "...", "name": "...", "isTop": true, "hostIsMyworkdayjobs": true }] }
```
Snapshot the frame tree at EVERY stage (the listing, the posting, each wizard step). If any step's
form body lives below the top document, record the frame's URL and whether it survives across
steps (the iframe-switch class, measured not assumed).

### 6.2 The per-field dictionary harvest

On each wizard step, dump every element carrying `data-automation-id` or `data-metadata-id`:

```json
{ "automationId": "textInputBox",
  "metadataId": "textInput.jobHistoryCompany | null",
  "tag": "input|div|select",
  "type": "text|checkbox|radio|file|null",
  "visible": true, "rect": [w, h],
  "labelText": "...", "labelFor": "..." }
```

This grows `WORKDAY_AUTOMATION_MAP` with MEASURED entries only, confirms whether
`data-metadata-id` generalizes across the wrapper kinds (§2.4.3), and replaces every indexed
selector (`checkboxPanel` nth(6)) with a semantic handle.

### 6.3 The per-step readiness signal

For each transition (the Apply fork → each Next): after the click, sample every 250ms for up to
10s and record WHICH of these stabilizes first, in order:

1. the step container's `data-automation-id` (the measured candidate: `applyFlowStep` or the
   per-page marker);
2. the disappearance of the prior step's first-field id;
3. the appearance of the new step's first-field id;
4. `document.readyState === 'complete'` (the reference's signal — expected too weak alone).

The deliverable: ONE signal (or a composite) Jobly can await per step instead of sleeps — the
per-step readiness the fix architecture (§7) needs.

### 6.4 The wall/fork inventory

Record, with screenshots: the Apply fork's control ids (`apply-cta`/`apply-manually` measured?),
whether a sign-in/continue interstitial appears, the consent banner's id + whether it REAPPEARS
after a hop (the consent-wall class), and the session-expiry behavior after a 60s pause
(the scheduler-gap class).

### 6.5 The honesty constraints

No fills, no submits, no account creation. If the wizard requires an account fork to proceed
past step 1, the diagnosis records the fork and stops — Phase 2 measures what is measurable
unauthenticated; the authenticated-depth measurements queue for a later pass.

---

## 7. The fix-architecture recommendation

1. **The frame-aware ladder.** The fill ladder (fillOne's frame fallback already tries child
   frames for iCIMS) generalizes: the field resolution resolves the FIELD'S OWN document — the
   scrape records which frame held each field, and the fill/re-drive re-resolve through the same
   frame path. No cached cross-frame locators. The `detectIframeSwitch` probe (#456) becomes the
   ladder's cheap pre-flight: the frame-set snapshot changed → re-scrape before any fill.
2. **The per-step readiness gate.** The wizard advances ONLY on the measured readiness signal
   (§6.3) — never on sleeps. The Workday-gated probes (#456: iframe-switch, rerender,
   consent-wall) stay as the journal instrumentation; the readiness gate replaces the
   wait-for-load-state assumption.
3. **The metadata-id identity rule.** Field identity = the wrapper's `data-metadata-id` when
   present, else the element's own `data-automation-id` when non-generic, else the semantic
   rules. The generic wrapper ids stay non-contracts (#456's refusal list).
4. **The re-render recovery = the existing re-scrape contract.** A vanished field mid-step is a
   re-scrape trigger (the same class the Workday rerender probe journals), NOT a retry-into-
   nothing: re-scrape → re-resolve → re-fill the missing field only.
5. **The session-gap discipline.** A Workday run resuming after a pause re-verifies the wizard
   step (the readiness probe's step id) before any fill; a step-reset is detected and reported
   needs-human rather than filled blind (the answers belong to a step that no longer exists).
6. **The dictionary discipline.** Every new `WORKDAY_AUTOMATION_MAP` entry lands only from a
   §6.2 dump (measured, like #456's rule: "nothing invented") — the reference's indexed
   selectors are leads, never entries.

---

## Sources

- `g-kolipak/workday-job-application-automation` (`pt_auto.py`, MIT) — the deep read
  (the flow, the selectors, the waits, the widget recipes, the portal sign-in wall).
- `src/main/ats-resolver.ts` on main (`WORKDAY_AUTOMATION_MAP`, `WORKDAY_FLOW`,
  `resolveField`'s workday-map source) + `form-collect`'s `automationId` capture — #456.
- The PR #456 body (the root finding: the map was dead code until the scrape captured
  `data-automation-id`/`data-metadata-id`).
- This research's probes: `salesforces.wd1.myworkdayjobs.com/Salesforce` and
  `nvidia.wd1.myworkdayjobs.com/NVIDIAExternalCareerSite` → HTTP 500 to a non-browser client
  (the edge posture, §1.4).
- The Jobly QA rounds: r16/r38 the Workday no-form classifications [MEASURED].
