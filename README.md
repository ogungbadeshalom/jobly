# Jobly

Windows-first desktop AI chat app for job applications. Vertical slice #1: Electron shell with streaming chat and SQLite persistence.

## What works now

- Streaming chat against a hard-coded OpenAI-compatible endpoint (`https://freeinference.org/v1`, model `glm-5.3-flash` — not user-configurable)
- Chat history persisted locally in SQLite (`conversations` + `messages` tables in the user's userData dir); nothing leaves the machine except the chat itself
- Conversation sidebar with auto-titled chats from the first user message

Out of scope for this slice (removed/absent by design): RAG knowledge bases, image/video generation, themes, white-labeling, job search, JobPond, automation agent.

## API key handling

The API key never lives in the repo. It is read from the `JOBLY_LLM_API_KEY` environment variable by the main process at runtime, injected at packaging time (e.g. set in the build/packaging environment, or an `.env` that is gitignored). Without it, sending a message fails with a clear error.

## Dev

```
npm install
npm test          # vitest: SSE parser, SQLite store, chat handler
npm run build     # electron-vite build -> out/
npm start         # launch the built app (set JOBLY_LLM_API_KEY first)
npm run dev       # dev server with hot reload
```

On Windows with npm's install-script allowlisting, approve binary packages once:

```
npm install-scripts approve electron
npm install-scripts approve esbuild
npm rebuild electron esbuild
```

## Architecture

- `src/main/` — main process: `config.ts` (endpoint/model/key), `llm.ts` (SSE streaming), `db.ts` (SQLite via sql.js, WASM — see note below), `chat.ts` (orchestration), `index.ts` (window + IPC)

**Persistence note:** the plan was better-sqlite3, but its native module hard-crashes Electron 33's runtime (even rebuilt against Electron's ABI). We use `sql.js` (SQLite compiled to WASM, zero native deps) instead: the db lives in memory and is flushed to `jobly.db` in the userData dir after every write, so persistence semantics are the same. Swap back to a native module later if a bundle-native option (e.g. `node:sqlite` once Electron ships Node ≥22) becomes available.
- `src/preload/` — contextIsolation bridge (`window.jobly`)
- `src/renderer/` — React chat UI
- `tests/` — vitest suite

Renderer has no Node access (contextIsolation on, nodeIntegration off); all LLM and DB work happens in the main process over IPC (`chat:send`, `conversations:list/create/load`, `chat:delta` events for streaming tokens).
