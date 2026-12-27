# Research: captcha solver communities (Discord depth) and the recaptcha.net enterprise checkbox

*Owner-directed deep research, 2026-12-27. Follows docs/RESEARCH-captcha-solving.md (#470). The measured problem (#434 r32/r36/r38): the 2Captcha standard pool fast-rejects Ashby's reCAPTCHA Enterprise checkbox — `method=userrecaptcha&enterprise=1` ACCEPTED by in.php, then ERROR_CAPTCHA_UNSOLVABLE from the workers (~51s in r32, ~18s in r36, triple-confirmed r33/r36/r38). The owner chose the 2Captcha enterprise path and wants the community-depth research. Research-only — no code changed in this PR.*

## Track 1 — The communities (what exists, what is publicly knowable)

| Community | Link (public) | What the public surface shows |
| --- | --- | --- |
| **CapSolver Discord** | `https://api.capsolver.com/invite/group/discord` (from capsolver.com footer) | Live invite; content requires joining. Their Telegram: `https://api.capsolver.com/invite/group/tg_global` |
| **NoCaptchaAI Discord** | `https://discord.com/invite/E7FfzhZqzA` (from nocaptchaai.com) | Live invite; Telegram channel `t.me/nocaptchaai`. Their public docs list only "reCAPTCHA v2" and "reCAPTCHA v2 Audio" — **no Enterprise** |
| **2Captcha** | **No Discord exists.** Homepage, GitHub org profile, and the 2captcha-mcp README carry no community links. Support = `support@2captcha.com` tickets ("24/7 tech support"); Twitter `@2captcha_com` | The official enterprise guidance lives in docs/blog, not community |
| **Anti-Captcha** | **No community at all** — no Discord/Telegram/forum; on-page HelpBot widget + `/legal/contacts` | Enterprise questions go through tickets only |

**The structural finding (why "Discord depth" hits a wall):** Discord server content is not publicly indexable — invite pages render nothing without joining, and the public directories (disboard.org, discord.me) serve bot walls (403 / captcha challenge) to automated fetches. Per the research rules no joining happened, so **no claim below relies on unverifiable Discord chatter**. The durable public record of these communities is: GitHub issues, the services' own docs/pricing/blog pages, and their support surfaces. That record was searched exhaustively (GitHub issue + code search, direct doc fetches) — findings below are all source-linked.

The community question this research set out to answer — *"do operators report solving recaptcha.net-hosted enterprise checkbox keys?"* — has **no public 'yes' anywhere we could reach**: not in 2Captcha's issue trackers, not in the multi-provider client libraries' issues, not in the services' own blogs. The closest public artifacts are failure reports (Track 2).

## Track 2 — GitHub: the failure signature and the working job shapes

### The failure signature in public issues

- **2captcha/2captcha-python #40** — "identitytoolkit recaptcha enterprise — 2captcha cant solve this captcha": closed with zero responses. Another enterprise key the standard pool would not solve, no public fix.
- **WizisCool/AutoEUServerless #10** — "Captcha could not be solved by **5 different workers**": the UNSOLVABLE semantics in the wild (2Captcha's official doc says **three** workers — the pool samples a few workers, each returns a verdict quickly; jobly's ~18 s fast-reject is that loop, not enablement latency).
- **bezvozni/request-gateway #23** — production multi-provider solve failures ("Most CAPTCHA solves fail in production…"): the operational pattern that single-provider reliance is fragile for hard walls.
- **No public issue, repo, or code was found that reports a WORKING token for a recaptcha.net-hosted enterprise checkbox via 2Captcha's standard tier.** (Searches: `ERROR_CAPTCHA_UNSOLVABLE`, `RecaptchaV2EnterpriseTaskProxyless`, `recaptcha.net enterprise`, `recaptcha enterprise unsolvable`.)

### The working job shapes others ship (real code, not docs)

- **vanchien/ToolFB** `src/services/twocaptcha_client.py` — legacy in.php: `method: "userrecaptcha"`, `googlekey`, `pageurl`, **`enterprise: 1`**, optional `recaptcha_data_s_value`, `user_agent`, `page_action`, `is_invisible`. This is **exactly the shape jobly's r32 per-ATS override sent** — the shape is correct and matches 2Captcha's own enterprise page (`/p/recaptcha_enterprise`: "`enterprise=1`", `data-s` optional, v3 `action` optional).
- **blackravenx/captcha-libs** — per-provider enterprise token models (twocaptcha, capsolver, captchaai packages) with the full createTask param set documented inline: `enterprisePayload`, `apiDomain` (**"google.com or recaptcha.net. Default: google.com"**), `isInvisible`, `cookies`, `userAgent`, `recaptchaDataSValue`.
- **openbullet/CaptchaSharp** — enterprise task models for **four** providers (CapSolver, AntiCaptcha, EzCaptcha, SolveCaptcha): the enterprise checkbox job is a standardized multi-provider shape.
- **The measured gap (by absence):** code search for `apiDomain recaptcha.net` and `domain=recaptcha.net` returns **zero public integrations** — only jobly's own research doc mentions it. The recaptcha.net domain parameter is documented but effectively unused in the wild, and 2Captcha's own enterprise page never mentions it (only the full API doc does). **The one standard-tier lever jobly has not tested: telling the worker the captcha loads from recaptcha.net** (legacy `domain=recaptcha.net` or createTask `apiDomain: "recaptcha.net"`). The r32/r36/r38 jobs carried `enterprise=1` + the anchor pageurl; no evidence they carried the domain parameter. A token minted against the wrong domain fails siteverify — and a worker that cannot bind the right domain may reject up front.

## Track 3 — The 2Captcha enterprise depth

- **No tier gate is documented.** `/p/recaptcha_enterprise`: "Add an additional parameter `enterprise=1`…" — any API key can submit; pricing "$1 — $2.99 per 1000… pay only for solved captchas". Their **"Enterprise support plan" is an integration-support product** (custom API help, faster responses, code review) — *not* a solve-capability tier. The docs and the measured behavior (r33/r36/r38 UNSOLVABLE) contradict each other; the only arbiter is support@2captcha.com.
- **ERROR_CAPTCHA_UNSOLVABLE (official):** "We are unable to solve your captcha — three of our workers were unable to solve it"; the price is auto-refunded. No parameter-level guidance exists for recaptcha.net-hosted enterprise keys anywhere in 2Captcha's public docs.
- **A modern 2Captcha surface worth an owner question:** the **2captcha-mcp** repo (`github.com/2captcha/2captcha-mcp`) ships `detect_captcha` (free, from pasted HTML: "recaptcha, sitekey 6Lc…, solvable") and **`solve_captcha_on_page`** — "solves it and hands back the exact JavaScript or cookie to apply in **your own session**". This is a different product path from raw in.php (the solve is browser-side and returns an apply-block), and whether it routes enterprise checkbox walls to a different solve pool is exactly the kind of question support can answer in one email.
- **What to send support (the evidence pack):** sitekey `6LezdY0t…`, the anchor host `www.recaptcha.net/recaptcha/enterprise/anchor` (visible 256×60 checkbox), the exact job (`method=userrecaptcha&enterprise=1`), the triple-confirmed outcome (accepted → UNSOLVABLE in ~18–51 s), and three direct questions: (1) does any tier solve a recaptcha.net-hosted enterprise checkbox; (2) which parameters do the workers need for recaptcha.net (`domain`/`apiDomain`? `data-s`? `cookies`/`userAgent`?); (3) does `solve_captcha_on_page` handle it differently than in.php.

## Track 4 — Alternative solvers, ranked for the enterprise checkbox

| Rank | Service | Enterprise checkbox | Price | Community/support |
| --- | --- | --- | --- | --- |
| 1 | **CapSolver** | Documented: `ReCaptchaV2EnterpriseTaskProxyLess` (+ own-proxy variant); `enterprisePayload`, `pageAction` (the anchor's `sa` param), `apiDomain` `www.recaptcha.net`, **`isSession`** (returns a `recaptcha-ca-t` cookie); extension explicitly lists "reCAPTCHA v2 invisible, enterprise" | **v2 Enterprise $1.0/1k**, v3 Enterprise $3.0/1k, "< 3S" | Discord + Telegram (live invites) + enterprise sales track + GitHub org |
| 2 | **Anti-Captcha** | Documented: `RecaptchaV2EnterpriseTask(Proxyless)`; `apiDomain` `www.google.com`/`www.recaptcha.net`; **`userAgent` required** (stale UAs hit Google's "update your browser" wall) | $5/1k flat | HelpBot + tickets only — no community |
| 3 | **YesCaptcha** | Documented: `RecaptchaV2EnterpriseTaskProxyless` + `enterprisePayload{s}`; detection tip matches Ashby ("page loads `recaptcha/enterprise.js`, or the request URLs contain `enterprise`") — but **no `apiDomain` documented** (a recaptcha.net risk) | $3/1k; token ~120 s, single-use | GitHub org (yescaptcha-python ships the enterprise task class) |
| 4 | **NoCaptchaAI** | **Not supported** — public docs list v2 + v2 Audio only | — | Discord + Telegram exist; irrelevant here |

## Recommendation (for the owner's 2Captcha-enterprise decision)

1. **One cheap untested lever first (same account, minutes to try):** submit the enterprise checkbox job with the domain made explicit — createTask `RecaptchaV2EnterpriseTaskProxyless` with `apiDomain: "recaptcha.net"` + a modern `userAgent` (or legacy `domain=recaptcha.net`). It is the only documented parameter the three failed runs plausibly lacked, and no public integration uses it (zero code references) — consistent with a blind spot rather than a proven dead end. If UNSOLVABLE again, the standard pool's verdict is final: it cannot do this key.
2. **The 2Captcha enterprise engagement = a support conversation, not a billing tier.** Their docs claim no tier gate; the measured behavior contradicts the docs; support@2captcha.com with the evidence pack above (plus the `solve_captcha_on_page` question) is the only channel that can resolve the contradiction. Escalate with the r32/r36/r38 job IDs and timestamps.
3. **In parallel, trial CapSolver** — the strongest documented fit at the lowest price (v2 Enterprise $1/1k, `isSession` cookie extra, live Discord/Telegram, real enterprise task models in public client libraries). A trial balance against the Joko form settles it empirically in one run; the solver seam already abstracts providers.
4. **Keep the human-checkbox path as the guaranteed completion** — r38 measured it working twice (tokens 2425/2404 chars, no challenge) before the risk engine throttled; the pacing lesson (captcha as the last action before the POST, human-scale retry spacing) is already recorded on #434.
5. **Skip NoCaptchaAI** (no enterprise); Anti-Captcha remains the no-community fallback at $5/1k.

## Risks and limits

- **Discord content is unverifiable from here** (walled to members; directories bot-blocked). If the owner wants operator chatter, joining CapSolver's Discord with a throwaway identity is a human decision — this document deliberately cites none of it as evidence.
- **The public record shows no confirmed standard-tier solution** for a recaptcha.net enterprise checkbox — expectation-setting: the 2Captcha path may genuinely terminate at support; budget for the CapSolver trial as the practical fallback.
- **ToS framing unchanged** from docs/RESEARCH-captcha-solving.md: automated solving violates reCAPTCHA program policies and likely Ashby's terms; the solver services' own ToS do not launder the target-site terms. Business decision, not engineering.
- **No credentials anywhere in this document**; the 2Captcha key remains owner-only infrastructure.

## Sources

- CapSolver site/footer + enterprise pricing: https://www.capsolver.com (Discord `api.capsolver.com/invite/group/discord`; Telegram `api.capsolver.com/invite/group/tg_global`)
- CapSolver ReCaptchaV2/Enterprise tasks: https://docs.capsolver.com/guide/captcha/ReCaptchaV2.html
- CapSolver enterprise mentions in blog: https://www.capsolver.com/en/blog/reCAPTCHA/recaptcha-verfication-failed-how-to-fix-please-try-again-error
- NoCaptchaAI docs + Discord invite: https://nocaptchaai.com (no reCAPTCHA Enterprise listed)
- 2Captcha enterprise page (no tier gate; enterprise=1; data-s): https://2captcha.com/p/recaptcha_enterprise
- 2Captcha error codes (UN SOLVABLE = 3 workers; auto-refund): https://2captcha.com/api-docs/error-codes
- 2Captcha legacy API (domain param): https://2captcha.com/2captcha-api
- 2Captcha MCP (detect_captcha / solve_captcha_on_page): https://github.com/2captcha/2captcha-mcp
- Anti-Captcha (no community; $5/1k enterprise; UA required): https://anti-captcha.com and https://anti-captcha.com/apidoc/task-types/RecaptchaV2EnterpriseTask
- YesCaptcha enterprise task: https://docs.yescaptcha.com/en/tasks/recaptcha-v2.md
- Real-world legacy enterprise shape: https://github.com/vanchien/ToolFB/blob/main/src/services/twocaptcha_client.py
- Per-provider enterprise task models: https://github.com/blackravenx/captcha-libs , https://github.com/openbullet/CaptchaSharp , https://github.com/yescaptcha/yescaptcha-python
- Failure reports: https://github.com/2captcha/2captcha-python/issues/40 , https://github.com/WizisCool/AutoEUServerless/issues/10 , https://github.com/bezvozni/request-gateway/issues/23
- The live measurements: #434 r32/r36/r38 comments (job accepted → UNSOLVABLE ~51 s/~18 s/×3; the manual-click solves and the risk-engine throttle)
