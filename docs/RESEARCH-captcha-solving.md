# Research: captcha solving for the Ashby reCAPTCHA Enterprise checkbox

*Item: the captcha track feeding the Workday/Ashby submit work. Research-only — no code changed in this PR.*

## The measured problem (from #434's r21 diagnostics)

What the live Joko/Ashby form actually runs, measured via read-only CDP:

| Fact | Measured value |
| --- | --- |
| API | `grecaptcha.enterprise` (execute/ready/render/reset/getResponse/challengeAccount/eap) |
| Widget type | **Visible checkbox** — anchor iframe `www.recaptcha.net/recaptcha/enterprise/anchor?ar=1&k=6LezdY0t…` at 256×60 + the challenge `bframe` iframe. NOT the invisible score-based v3. |
| Sitekey | `6LezdY0tAAAAAEnollNLCAI0z1VDGwM7AzGrU4XZ` (the universal config key) |
| Score threshold | absent from page source |
| Action | not extractable (bundled handler, not inline scripts) |
| Render timing | **lazily at submit** — `grecaptcha.enterprise.execute()` outside the submit flow throws `No reCAPTCHA clients exist.` |

What jobly currently sends (src/main/captcha-solver.ts): the legacy `in.php` API, `method=userrecaptcha`, `googlekey`, `pageurl`, and — when the extractor guesses v3 — `version=v3&min_score=0.3`. Result on Ashby: **ERROR_CAPTCHA_UNSOLVABLE** (~157–180 s polls, r19/r20/r21-diag). The mismatch is structural: **a score-based v3 job for a checkbox widget**. Workers cannot solve what is not a scoring widget.

The injector (also captcha-solver.ts) writes the main-document `#g-recaptcha-response` textarea and calls `___grecaptcha_cfg.onSuccess` — both mismatch the real widget anatomy (see Track 3).

## Track 1 — Solver services and their enterprise checkbox jobs

All the major services support the v2-Enterprise **checkbox** widget explicitly. Task shapes (parameter names quoted from each service's docs):

### 2Captcha — legacy `in.php` (what jobly's client already speaks)

ReCAPTCHA Enterprise is an **extra flag on the existing recaptcha method** — no new method needed:

| Param | Value for Ashby |
| --- | --- |
| `method` | `userrecaptcha` |
| `enterprise` | `1` — "defines that you're sending reCAPTCHA Enterpise v2" |
| `googlekey` | the sitekey (`6LezdY0t…`) |
| `pageurl` | the form URL |
| `domain` | `recaptcha.net` — Ashby's anchor loads from www.recaptcha.net (default is google.com; wrong domain → token fails siteverify) |
| `invisible` | omit/`0` — the widget is a visible checkbox |
| `data-s` | only for Google Search properties; not applicable |

Poll via `res.php?action=get` as today. For score-based enterprise v3 the same flag applies: `version=v3&enterprise=1&action=…&min_score=…`.

### 2Captcha — `createTask` API (new shape)

`RecaptchaV2EnterpriseTaskProxyless` (own-proxy variant: `RecaptchaV2EnterpriseTask`). Params: `websiteURL`, `websiteKey`, `enterprisePayload` (object — "additional parameters passed to `grecaptcha.enterprise.render`", e.g. `{s}`), `isInvisible`, `apiDomain` (`google.com` default or `recaptcha.net`), `pageAction` (must match the page's action for enterprise keys), `userAgent`, `cookies`. Response: `solution.gRecaptchaResponse` (duplicated as `solution.token`). Doc example cost: `$0.00299`/task.

### Anti-Captcha

`RecaptchaV2EnterpriseTask` / `RecaptchaV2EnterpriseTaskProxyless` — "visually, it is identical to the non-enterprise version"; routed to workers with the "best reCaptcha V3 score". Params: `websiteURL`, `websiteKey`, `enterprisePayload` (example keys `sitekey`, `theme`, `s`, `action`, `size`), `isInvisible`, `apiDomain` (`www.google.com` or `www.recaptcha.net`), `userAgent` (**required** — stale UAs get Google's "update your browser" wall), `cookies`. Response: `solution.gRecaptchaResponse`. Pricing page: **$5/1k** enterprise.

### CapSolver

`ReCaptchaV2EnterpriseTaskProxyLess` (own-proxy: `ReCaptchaV2EnterpriseTask`). Params: `websiteURL`, `websiteKey`, `enterprisePayload`, `pageAction` ("value of the `sa` param in the `/anchor` endpoint payload"), `recaptchaDataSValue`, `isInvisible`, `apiDomain`, and `isSession` (returns a `recaptcha-ca-t` cookie alongside the token — an extra-validation trick). Response: `solution.gRecaptchaResponse` (+ `userAgent`, cookies).

### YesCaptcha

`RecaptchaV2EnterpriseTaskProxyless` — **$3.00/1k**. Params: `websiteURL`, `websiteKey`, `enterprisePayload` (the enterprise `s` value), `isInvisible`, proxy fields. Response: `solution.gRecaptchaResponse`; "single use, valid for about 120 seconds" — and their enterprise-detection tip matches Ashby exactly: "the page loads `recaptcha/enterprise.js`, or the request URLs contain `enterprise`". No `apiDomain`/`pageAction` documented.

### NoCaptchaAI

Landing docs show only the createTask clone (Turnstile example) and a reCAPTCHA-v2 **image-recognition** focus ($0.14/1k). Enterprise checkbox support is not documented on the public API landing — weakest documented fit; verify before relying on it.

### SDK notes

- **2captcha-python**: the README exposes `solver.recaptcha(sitekey, url)` and `recaptcha(version='v3')` only — no enterprise surface in the README; enterprise jobs go through the generic `send()` with the raw `method` params per the API docs. The node SDK repo at `2captcha/2captcha-nodejs` currently 404s (renamed/moved) — for jobly (Node main process) the plain-HTTP legacy shape above is the practical integration surface, which the client already implements.
- **Ashby-specific read**: the action is not extractable (r21-diag) and the anchor URL carries no `sa`/`co` action params → `pageAction` stays unset on all services; `enterprisePayload` stays empty (no `data-s` observed in the page). The only Ashby-specific requirements are `enterprise=1`, `domain=recaptcha.net`, and NOT sending `invisible=1`.

## Track 2 — Browser-integrated solving (repos)

| Repo | What it does | Enterprise? | License / state |
| --- | --- | --- | --- |
| **berstend/puppeteer-extra → puppeteer-extra-plugin-recaptcha** | `page.solveRecaptchas()` — find widgets, send sitekey/pageurl to a provider (2Captcha builtin; pluggable), inject the solution. Supports v2/v3/invisible/hCaptcha, multiple widgets per page. README does **not** list reCAPTCHA Enterprise. | Not per README; the injection mechanics (below) are widget-agnostic and still the reference implementation | MIT, actively maintained (the puppeteer-extra monorepo) |
| **Xewdy444/Playwright-reCAPTCHA** (★598) | Solves the challenge **inside the browser**: audio challenge transcribed via Google speech API (needs ffmpeg/pydub) or image challenge classified via CapSolver. For v3 it **waits for the browser's own POST to `/recaptcha/api2/reload` or `/recaptcha/enterprise/reload` and parses the `g-recaptcha-response` token from the response** | The enterprise/reload interception is the notable trick — see Track 3b | MIT, PyPI, maintained |
| **embium/solverecaptchas** (★114) | Async Python v2 solving via Playwright (challenge-level) | v2 only | MIT |
| **Vinyzu/recognizer** (★267) | YOLOv8-seg + CLIP image-challenge classifier with a Playwright integration — the open-source "solve the image grid yourself" route | Challenge images only | AGPL-family; check before vendoring |
| **browser-use (the sidecar jobly ships)** | Captcha solving exists **only in Browser Use Cloud browsers**: custom CDP methods `BrowserUse.setCaptchaSolverEnabled` / `getCaptchaSolverEnabled` + `captchaSolverStarted/Finished` events (browser_use/repl/captcha.py). "Any other browser rejects the methods: solve_captcha() then reports 'solver unavailable'." | N/A | The OSS sidecar jobly embeds has **no** captcha capability and cannot gain it from upstream — do not wait on this path |

## Track 3 — Token consumption (the critical piece)

How a solved token actually enters a page, per the puppeteer-extra plugin's source (packages/puppeteer-extra-plugin-recaptcha/src/content.ts — the reference implementation):

1. **Widget state lives in `window.___grecaptcha_cfg.clients`** — traverse the client objects to find each widget's `sitekey` and `callback` (the plugin walks `Object.values(clients)` and reaches through the nested client frame to the widget info; callbacks can be function refs or strings — the plugin calls `.call(window, token)` or `eval(...)()`).
2. **The response textarea is inside the widget's iframe** (the anchor iframe's `[name='g-recaptcha-response']`), with a mirror hidden textarea in the widget's parent form in the main document when the widget was rendered with standard markup. The plugin's `getResponseInputById` locates it per widget id — `document.getElementById('g-recaptcha-response')` on the main document is NOT where the live textarea lives for iframe-rendered widgets.
3. **Injection = textarea write + callback fire**: `textarea.innerHTML = token`, then invoke the client callback with the token. The page's own submit flow then proceeds with the token. This is the entire mechanism — there is no other documented way to feed an externally-solved token into a rendered widget.

jobly's current `injectCaptchaToken` misses both: it targets the **main-document** textarea (absent on Ashby's lazy render) and invokes `___grecaptcha_cfg.onSuccess` (not the real callback shape — the real ones live per-client in `clients`).

### The Ashby lazy-execute problem specifically

Ashby's submit handler **awaits `grecaptcha.enterprise.execute()`** and renders the widget lazily at submit time (r21-diag: `execute()` outside the flow throws "No reCAPTCHA clients exist"). Three consumption strategies exist in the wild:

- **(a) Widget-state injection after API solve** (puppeteer-extra pattern, extended): the checkbox widget must exist before injection — either Ashby's own submit flow rendered it (click Submit, wait for the anchor iframe), or the driver pre-renders a client with `grecaptcha.enterprise.render(el, {sitekey})` so a widget exists to receive the token. Then: iframe-local textarea write + client callback fire. Risk: Ashby's handler awaits its own `execute()` promise — whether that promise resolves from injected widget state (the same behavior as `getResponse()` reading the widget's current response) is the unverified step; it is the standard mechanism the plugin relies on for rendered checkboxes, but Ashby's bundled handler path has not been proven against it.
- **(b) Harvest the browser's own solve (no injection at all)**: a real checkbox interaction (human click, or automated click when no challenge appears) makes the widget itself POST to `/recaptcha/enterprise/reload`; the response carries the token — the Playwright-reCAPTCHA v3 trick generalizes to the enterprise anchor. Because the token comes from the page's own flow, `execute()`/`getResponse()` resolve naturally and Ashby's handler posts normally. This is the automation-grade version of the documented manual path (the form sits 100% filled; the human passes the checkbox).
- **(c) Direct form POST with `g-recaptcha-response`** — what token services assume ("sent to the target website inside g-recaptcha-response form field or passed to a callback"). Bypasses Ashby's JS handler by synthesizing the POST the handler would send. Fragile against a bundled SPA handler and unverified for Ashby; last resort.

Token constraints that shape any of these: **single-use, ~60–120 s validity** (YesCaptcha documents ~120 s) — a token solved at fill time is dead by submit time. The solve must be timed to the submit moment, which Ashby's lazy-render flow actually makes *easier*: the widget appears exactly at submit, so solve-then-inject-then-repost happens in one window.

## Track 4 — Enterprise specifics that matter for solving

- **Loader**: enterprise pages load `recaptcha/enterprise.js` (standard: `api.js`) and call `grecaptcha.enterprise.*`. This is the reliable classifier: Ashby's page shows `grecaptcha.enterprise` keys (measured) — a v3/score heuristic on `render=` params (jobly's extractor today) misclassifies it.
- **Domain**: enterprise widgets commonly load from `www.recaptcha.net` (Ashby does). The services' `apiDomain`/`domain` parameter must match or the token fails the backend's siteverify (which validates the domain the token was minted for).
- **Checkbox vs score**: the enterprise checkbox is "visually identical to the non-enterprise version" (Anti-Captcha) — a 256×60 anchor iframe + bframe challenge. Solving it is a checkbox-interaction job class, not a scoring job. The score-based enterprise variant is a separate flow (legacy: `version=v3&enterprise=1`).
- **`s`/`data-s` and `pageAction`**: enterprise render may bind extra params (`s`) and an `action` (`sa` in the anchor payload). Ashby's measured page exposes neither — good news: nothing extra to extract.
- **challengeAccount**: enterprise exposes `challengeAccount()`/challenge flows — irrelevant to jobly (that's for account-bound enterprise deployments, not form widgets).
- **Token binding**: a solved token binds to sitekey+page domain (and action when present). Everything needed to mint a valid token is therefore already extractable from Ashby's page: sitekey (config blob — the r20-era extraction works on renders that expose it; r23 showed it is render-variant — the anchor iframe's `k=` param is the render-stable fallback source).

## Approaches ranked for jobly's architecture

Jobly's relevant architecture: Electron main-process pipeline → agent drives real Chrome (CDP today, browser-use sidecar packaged) → captcha path = extract sitekey → 2Captcha legacy client → `injectCaptchaToken`.

1. **Fix the 2Captcha job shape** (small diff, unblocks the existing path). The current job is a v3 score job for a checkbox widget — provably the wrong class (UNSOLVABLE ×3 rounds). Send `method=userrecaptcha&enterprise=1&domain=recaptcha.net&googlekey=…&pageurl=…` (no `invisible`, no `version=v3`). Extractor: classify the widget by the anchor URL containing `/recaptcha/enterprise/anchor` (checkbox-enterprise) vs `enterprise.js`+execute-only (score). This is *untested*, not disproven — every UNSOLVABLE so far was the wrong-shaped job. If the standard tier still fails, the tier/service question is the owner's (see 5).
2. **Fix the injector to the real anatomy** (required by 1 and by any API path): locate the widget's anchor-iframe textarea (or the parent-form mirror), write the token, traverse `___grecaptcha_cfg.clients` for the per-widget callback and fire it. The current main-document + `onSuccess` attempt can never land a token on Ashby.
3. **Time the solve to the submit window**: tokens live ~60–120 s and are single-use; Ashby renders the widget at submit — drive the sequence click-Submit → wait anchor iframe → solve → inject → the handler's awaiting promise/consume path (2a), or harvest via 2b.
4. **Keep the human-click path as the guaranteed fallback** (2b automated where possible): the blocker modal already exists; a "click the checkbox in the agent browser" prompt is the zero-risk completion path. The reload-harvest trick can turn a simple pass into a fully autonomous one without any third-party token.
5. **Service fallbacks if 2Captcha standard can't do enterprise checkbox**: CapSolver `ReCaptchaV2EnterpriseTaskProxyLess` (isSession/cookies extras) or Anti-Captcha enterprise ($5/1k) — same createTask shape, swappable behind the existing solver seam. YesCaptcha at $3/1k is the budget alternative. NoCaptchaAI is undocumented for this widget.
6. **Drop the browser-use expectation**: the OSS sidecar has no captcha solving (cloud-only custom CDP methods) — the captcha path must stay in jobly's own pipeline regardless of which driver runs the page.

## Recommendation (concrete)

For the enterprise-checkbox flow, in order: (1) add the `enterprise=1` + `domain=recaptcha.net` checkbox-class job to the legacy 2Captcha client with the anchor-URL widget classifier; (2) rewrite `injectCaptchaToken` to the iframe-local textarea + clients-traversal callback (the puppeteer-extra reference behavior); (3) sequence solve→inject inside the submit window; (4) keep the human checkbox click as the documented fallback; (5) evaluate CapSolver/Anti-Captcha enterprise only if the 2Captcha standard tier proves unable (tier decision = owner). Do not build on browser-use for captcha.

## Risks

- **ToS/policy**: automated solving violates reCAPTCHA's program policies and likely Ashby's terms; the solver services' own ToS permit reselling solves, but that does not launder the target-site terms. Business decision for the owner, not an engineering one. The human-click path carries no additional exposure (a human is solving).
- **Detection/bans**: no Ashby account exists to ban; the practical risk is token rejection (wrong domain/action params → siteverify failure) and rate-limiting, not account loss. Supplying a modern `userAgent` (Anti-Captcha documents stale-UA walls) and the correct `domain` are the main correctness levers.
- **Credentials**: the 2Captcha key stays owner-only infrastructure (env-provisioned, scrubbed from errors — the existing redact path). Nothing in this document includes or should include it.
- **Token economics**: ~$3/1k (2Captcha docs example $0.00299/task; YesCaptcha $3/1k; Anti-Captcha $5/1k) — negligible per real application.
- **Fragility**: Ashby's bundled handler and lazy render are observable but not contract — any injection approach needs the review-gate/unknown-submit honesty path (#453) to stay authoritative when the form does not post.

## Sources

- 2Captcha legacy API (enterprise flag, domain, v3 enterprise): https://2captcha.com/2captcha-api
- 2Captcha createTask RecaptchaV2Enterprise: https://2captcha.com/api-docs/recaptcha-v2-enterprise
- Anti-Captcha RecaptchaV2EnterpriseTask: https://anti-captcha.com/apidoc/task-types/RecaptchaV2EnterpriseTask
- CapSolver ReCaptchaV2/Enterprise: https://docs.capsolver.com/guide/captcha/ReCaptchaV2.html
- YesCaptcha v2/Enterprise: https://docs.yescaptcha.com/en/tasks/recaptcha-v2.md
- NoCaptchaAI docs: https://docs.nocaptchaai.com/
- 2captcha-python: https://github.com/2captcha/2captcha-python
- puppeteer-extra-plugin-recaptcha (source read: src/content.ts): https://github.com/berstend/puppeteer-extra/tree/master/packages/puppeteer-extra-plugin-recaptcha
- Playwright-reCAPTCHA: https://github.com/Xewdy444/Playwright-reCAPTCHA
- solverecaptchas: https://github.com/embium/solverecaptchas
- Vinyzu/recognizer: https://github.com/Vinyzu/recognizer
- browser-use captcha client (cloud-only): https://github.com/browser-use/browser-use/blob/main/browser_use/repl/captcha.py
- The live measurements: #434 r21-diag comment (widget anatomy, sitekey, lazy-render behavior) and r18–r23 comments (solver outcomes)
