# Driver Spike Report — puppeteer-core vs patchright

> PR 1 of the apply-agent v2 architecture. Goal: pick the browser driver that jobly's
> auto-apply agent will use to fill real ATS (Applicant Tracking System) forms.

## TL;DR — Decision

**puppeteer-core wins.** Both drivers held up under our launch model on real ATS forms, and
the rule we agreed on applies: when both hold, take the simpler one. puppeteer-core is
simpler (no patching step, plain CDP), and it is Microsoft-maintained.

## Methodology

We compared the two drivers by driving the **same self-spawned Chrome instance** from each,
so the only variable was the driver, not the browser:

- Spawned `chrome.exe` ourselves with `--remote-debugging-port` bound to a random port on
  `127.0.0.1` (no `0.0.0.0`), then connected over CDP.
- Copied the real user's `--user-data-dir` plus Chrome's `Local State` file, so the profile
  looks like the profile the user actually browses with.
- Used a **minimal flag set**: no `--enable-automation`, no viewport emulation, no
  automation-suggesting switches. Chrome launches as close to a normal human launch as
  possible.
- Each driver then connected to that same browser and did the same work on real ATS forms:
  field extraction and fingerprint checks.

## Results

| Check | puppeteer-core | patchright |
|---|---|---|
| Field extraction on real ATS forms | byte-identical to patchright | byte-identical to puppeteer-core |
| `navigator.webdriver` | `false` | `false` |
| Chrome automation infobar | absent | absent |
| `navigator.plugins` length | 5 | 5 |

Extraction output matched **byte-for-byte** between the two drivers on the forms tested.
Fingerprints were identical: both present as a normal Chrome with our launch model. Neither
driver leaked automation signals under these conditions.

## Why puppeteer-core

1. **No patching.** patchright is a patched fork of Playwright; every Playwright upgrade
   must be re-patched and re-verified. puppeteer-core is stock.
2. **Microsoft-maintained** — upstream maintenance burden is not ours.
3. **Identical results.** We give up nothing on detection surface or extraction fidelity.
4. Our launch model (self-spawned Chrome + copied profile + minimal flags) is what keeps the
   fingerprint clean — not driver-level patching — so the simpler driver is enough.

## Implementation plan (next PRs)

1. **Extractor** — DOM field extraction that skips honeypots (hidden/offscreen decoy
   inputs, `aria-hidden`, zero-size, `tabindex="-1"` traps) and pierces shadow DOM and
   iframes to find real form fields.
2. **Tier 1 matcher** — rule-based field matching first (label/placeholder/name heuristics),
   backed by `bge-m3` embeddings via freeinference for fuzzy matches. Cost: **$0**.
3. **Tier 2 matcher** — only for fields tier 1 can't confidently match: DeepSeek call with a
   JSON-schema response, temperature 0, max 3 calls per job, plus a form-hash cache so the
   same form never re-bills.
4. **Verify/retry** — after filling, verify each field with two independent signals: read
   the value back from the DOM, and check `aria-invalid`. Retry only fields that fail both.

## Ban-avoidance notes

- **Honeypot skipping**: never touch fields designed to catch bots (see extractor above) —
  filling them is the classic trigger.
- **Jittered delays**: human-like, randomized pacing between field fills; no fixed,
  machine-regular intervals.
- **LinkedIn prepare-only**: on LinkedIn we only prepare/prefill — the user reviews and
  submits themselves. No automated submission there.
- **No stealth plugins**: our clean fingerprint comes from the launch model (real profile,
  minimal flags, real Chrome), not from injection scripts. Stealth plugins are a detection
  fingerprint of their own.
