# Release Notes Template

Every GitHub release for Jobly uses this exact structure. Copy it, fill it in, edit the release with `gh release edit <tag> --notes-file <file>`.

## Rules

- Title (release name): `Jobly vX.Y.Z` — nothing else. Subtitles go into What's New.
- Bullets only. One line per bullet. No walls of text, no prose paragraphs.
- What's New = the 3–5 headline items, user-facing language. Fixes and Features = the full list, one line each.
- Omit a section only if it is truly empty; otherwise keep the order below.
- Facts only, from the actual changes. Never invent features or fixes.
- Download section: name the installer asset, and mention the built-in updater for releases that have it.

## Template

```markdown
# Jobly vX.Y.Z

<One-sentence summary of the release — optional, delete if nothing to add.>

## What's New

- **Highlight name** — one-line, user-facing description
- ...

## Fixes

- What was wrong → what happens now (issue #N if one exists)
- ...

## Features

- Feature name: one-line description
- ...

## Assets

- `jobly.Setup.X.Y.Z.exe` — Windows installer
- `latest.yml` — auto-updater metadata

## Download

Download the installer above and run it. Existing installs update automatically through the built-in updater.
```

## Example (v0.4.1)

```markdown
# Jobly v0.4.1

Applications tab redesign, durable run outcomes, and per-job logs.

## What's New

- **Applications tab redesign** — grouped sections, collapse, and pagination
- **Run-outcomes ledger** — survives app reload and kill
- **Per-job log dialog** — view, filter, and export logs for each job

## Fixes

- Intent handling in job processing corrected
- Plan card count parsing fixed

## Features

- Guided Proceed gate before runs
- Locator cache for faster, more reliable runs
- Run-outcomes ledger that survives app reload and kill
- Outstanding blockers persisted and re-shown on startup
- Run-report card with typed failure taxonomy
- Profile-in-use pre-flight checks
- Applications tab redesign with grouped sections and pagination
- Per-job log dialog with filtering and export

## Assets

- `jobly.Setup.0.4.1.exe` — Windows installer
- `latest.yml` — auto-updater metadata

## Download

Download the installer above and run it. Existing installs update automatically through the built-in updater.
```
