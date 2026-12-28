# Architecture

jobly is a Windows-first Electron desktop app: a faster-chat fork (MIT) providing chat streaming, SQLite persistence, and memory, extended with a job-search → review → auto-apply pipeline. This doc gives the level of detail needed to start feature work. For product scope, see [VISION.md](../VISION.md).

## Modules and boundaries

```
┌──────────────────────────────────────────────┐
│ Renderer (chat UI)                           │
│  - chat streaming, memory UI                 │
│  - jobs review modal                         │
│  - automation approval / progress UI         │
└──────────────┬───────────────────────────────┘
               │  IPC (contract below)
┌──────────────▼───────────────────────────────┐
│ Main process                                 │
│  - chat orchestration (LLM client)           │
│  - JobPond client (HTTP)                     │
│  - fit-scoring (client-side, local)          │
│  - local data store (SQLite)                 │
│  - automation agent controller (embedded     │
│    Chrome on the user's machine)             │
└──────────────┬───────────────────────────────┘
               │  HTTPS
┌──────────────▼───────────────────────────────┐
│ JobPond (project VPS)                        │
│  - job pool from public ATS APIs             │
│    (Greenhouse, Ashby, Recruitee, …)         │
│  - app config                                │
│  - NO user PII                               │
└──────────────────────────────────────────────┘
```

### Renderer — chat UI

The faster-chat chat interface. Sends user messages over IPC, renders streamed assistant replies, hosts the jobs review modal and the automation approval/progress surfaces. No direct network access to JobPond or the LLM — everything goes through the main process.

### Main process

Owns all I/O:

- **LLM client** — OpenAI-compatible streaming chat. The endpoint and model are hard-coded per vision (not user-configurable, not changed in ordinary PRs — protected area). API key is injected at packaging via env/config; it never enters the repo.
- **JobPond client** — HTTP client for the job feed. Fit-scoring runs locally on the fetched jobs.
- **Local data store** — SQLite on the user's machine: resume, parsed profile, learned answers, application history. Never synced anywhere.
- **Automation agent controller** — drives an embedded Chrome on the user's own machine with the user's own sessions to fill applications after approval. The agent earns autonomy gradually: early runs pause for approval more often than later ones.
- **Learning loop** — asks the user once for hard application questions, stores the answer style locally, and handles similar questions autonomously afterwards.

### JobPond (VPS)

A single instance serving only: the job pool (sourced exclusively from public ATS APIs) and app config. It never receives resume contents, answers, or any user PII. Licensing is handled locally (offline signed license keys — see docs/DESIGN-auth-and-licensing.md); no license server exists. Its HTTP contract and deployment are a protected area.

## Chat UI ↔ main process IPC contract

This is a **stability-critical public API** — keep it stable per the vision. The contract below is realized by the current IPC layer (`src/main/index.ts` + the preload); new channels extend it without breaking the existing shapes.

| Channel (intent) | Direction | Payload | Notes |
|---|---|---|---|
| `chat:send` | renderer → main | `{ conversationId, message }` | Starts a streamed assistant turn |
| `chat:token` | main → renderer | `{ conversationId, token }` | Streaming chunks |
| `chat:done` | main → renderer | `{ conversationId, finalMessage }` | Turn complete |
| `jobs:search` | renderer → main | `{ conversationId, query }` | Triggers JobPond search + local fit-scoring |
| `jobs:results` | main → renderer | `{ conversationId, jobs: Job[] }` | Opens the review modal |
| `jobs:approve` | renderer → main | `{ conversationId, approvedJobs: Job[] }` | User approval; starts automation |
| `apply:progress` | main → renderer | `{ applicationId, status, detail }` | Automation agent progress; may request approval |
| `apply:approval-request` | main → renderer | `{ applicationId, question }` | Agent pauses for user decision |
| `apply:approval-response` | renderer → main | `{ applicationId, answer }` | User decision fed back to agent |

Naming may be adjusted by the implementation PR that introduces the IPC layer, but any change must keep the **shape** stable (request/response pairs, streaming callback per turn, approval round-trip for automation) and be called out in the PR.

## Data flow (end-to-end)

1. User chats in the renderer → `chat:send` over IPC.
2. Main process streams from the LLM (`chat:token`/`chat:done`).
3. Assistant decides a job search is needed → `jobs:search` → JobPond fetch → client-side fit-scoring → `jobs:results`.
4. User reviews matches in the modal → `jobs:approve`.
5. Automation agent applies in embedded Chrome on the user's machine, reporting `apply:progress` and pausing via `apply:approval-request`/`apply:approval-response` as needed.

## Local-first data rule

Resume, parsed profile, learned answers, and application history live only in the local SQLite store. The VPS learns nothing about resume contents. Any change that sends user PII off-device is a protected-area change, not an ordinary PR.

## Protected areas

Ordinary PRs must not touch:

- `**/auth/**`, `**/migrations/**`
- `.github/workflows/**`, `LICENSE`
- `payments/`, `licensing/`, pricing tiers and credit amounts
- The LLM endpoint/model/API-key handling (hard-coded; env/config only)
- VPS/JobPond deployment and server infrastructure
- Anything sending user PII off-device

## Fork base notes

The faster-chat fork is deliberately light. Stripped as out of scope: RAG knowledge bases, image/video generation, themes, white-labeling. Prefer boring, proven dependencies — keep it light.

## Quality bar

- Every behaviour change ships with tests; CI green before merge.
- The Electron app must build and launch on Windows before any feature PR merges.
- Streaming chat from the real endpoint must be verified before claiming any chat feature works.
- No secrets in the repo.
