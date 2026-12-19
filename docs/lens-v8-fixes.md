# Lens fixes (5) + v8 QA fixes — verification record

All 7 items from the test-gaps lens round and the v8 QA are implemented on
`main`. Each fix and where it lives:

## The 5 lens fixes

1. **apply-queue.ts enqueue — no terminal resurrection.**
   `state = CASE WHEN applications.state IN ('submitted','cancelled') THEN
   applications.state ELSE 'queued' END`. Cancelled/submitted rows stay put on
   re-approval; `failed` → `queued` (legal retry path).
   Tests: `tests/lens-fixes.test.ts` (fix a) and `tests/apply-queue.test.ts`.

2. **index.ts lookupBest wiring.** `learnedLookup: (q) => learned!.lookupBest(q)`
   (fuzzy token-overlap) replaces the exact-only `learned.lookup`.
   Tests: `tests/lens-fixes.test.ts` (fix b), `tests/learned-answers.test.ts`.

3. **onStateChange passes the row.** Every call site in `apply-agent.ts` passes
   `applyStore.getByJobId(jobId)`; deps type is
   `onStateChange: (jobId, state, row?: ApplicationRow) => void`.
   Tests: `tests/lens-fixes.test.ts` (fix c).

4. **ApplyPanel cancel errors.** Cancel IPC failures render in the review panel
   via `submitError`; the dialog stays open on failure.
   Tests: `tests/lens-fixes-ui.test.tsx`.

5. **applyStatusFor failed/cancelled.** Returns narration strings
   ("Application at X failed — <error>", "… cancelled — won't apply") instead of
   `null`. Tests: `tests/lens-fixes.test.ts` (fix e).

## v8 QA fixes

6. **resume-file.ts pdfjs static import.** Static top-level imports of
   `pdfjs-dist/legacy/build/pdf.mjs` + worker registered as
   `globalThis.pdfjsWorker` (no dynamic import in packaged main); parse errors
   throw and surface to the renderer instead of a silent "Parsing…" hang.
   Tests: `tests/v8-qa-defects.test.ts`, provenance markers in
   `tests/provenance.test.ts` (D1).

7. **provenance markers.** `onLearnedSaved` (preload bundle) and `lookupBest`
   (main bundle) are required markers, skipIf build output absent.
   Test: `tests/provenance.test.ts`.

## QA fixture

The Daniel Morgan real-resume PDF used for resume-parse QA lives outside the
repo at:
`C:\Users\NEW USER\.codeden\artifacts\b40db0b2-9cd7-48ab-a110-09b97e2a421c\efbdf451-c15e-4eda-bffa-d83f548d5822\daniel morgan.pdf`

It is intentionally not copied into the repo (real personal data). Future QA
sessions can read it directly from that path.
