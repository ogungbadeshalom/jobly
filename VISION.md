# Vision

jobly is a **Windows-first desktop AI chat app for job applications**. The user chats ("find me software engineering roles to apply for"), the assistant sources real jobs from the project's JobPond service, shows them in a review modal, and — after approval — an embedded Chrome automation agent applies on the user's own machine, using their own browser sessions. Personal data (resume, answers, learned preferences) never leaves the user's PC.

Base: fork of faster-chat (MIT) — chat streaming, SQLite persistence, memory. Backend: OpenAI-compatible endpoint at `https://freeinference.org/v1`, model `glm-5.3-flash`, **hard-coded, not user-configurable**.

## Goals
- Ship a usable Windows desktop app (Electron) where chat → job search → jobs modal → approved auto-apply works end-to-end
- Local-first privacy: resume, parsed profile, learned answers, and application history stored only on the user's machine
- Job feed served by a single JobPond instance on the project VPS; fit-scoring runs client-side
- Learning loop: the app asks the user once for hard application questions, remembers the answer style, and autonomously handles similar questions afterwards
- Credit-based monetization: $49 / 500 applications, $89 / 1000 applications, refillable (pricing is current thinking, subject to change)
- VPS serves only: job pool, credit/license checks, app config. No user PII on the VPS.

## Target users
- Job seekers (starting with software engineering roles) who want applications handled autonomously instead of hand-filling forms
- They need: real job matches for their resume, review before anything is submitted, and trust that their personal data stays local
- Non-technical users: setup must not require API keys, config, or terminal use

## Principles
- Small, well-tested changes
- Keep the public API stable (chat UI ↔ main process IPC; app ↔ JobPond HTTP contract)
- Local-first: never move user PII server-side; the VPS never learns resume contents
- The automation agent earns autonomy gradually: first runs pause for approval more often than later runs
- Prefer boring, proven dependencies (the faster-chat base is deliberately light — keep it light)

## Out of scope
- macOS/Linux support (Windows-first; ports come later)
- LinkedIn scraping or any platform that prohibits automation — sources are public ATS APIs (Greenhouse, Ashby, Lever) via JobPond only
- Multi-user accounts / social features
- RAG knowledge bases, image/video generation, themes, white-labeling (strip from faster-chat fork)
- Storing resumes or answers on the VPS
- Changing the LLM provider or making it user-configurable

## Quality bar
- Every behaviour change comes with tests
- CI is green before merge
- The Electron app must build and launch on Windows before any feature PR merges
- Streaming chat from the real endpoint must be verified before claiming any chat-related feature works
- No secrets in the repo: the real API key never enters the codebase (env/config only, injected at packaging)

## Protected areas
Paths (globs in backticks) and topics that always need a human. The factory never merges
changes that touch them; they go to your inbox.
- `**/auth/**`
- `**/migrations/**`
- `.github/workflows/**`
- `LICENSE`
- payments
- licensing
- pricing tiers and credit amounts
- the LLM endpoint, model name, and API key handling (`**/provider*`, `**/config*`, env injection at packaging)
- VPS/JobPond deployment and server infrastructure
- anything that sends user PII off-device
