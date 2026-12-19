# Memory gateway endpoint spec (issue #157)

Jobly's agent memory client (`src/main/memory.ts`) talks to the user's VPS
Graphiti gateway over two HTTP endpoints, proxying the graphiti MCP surface
(`add_memory` / `search_memory_facts`). Same gateway pattern as the LLM
gateway: no auth from the app (the gateway injects/terminates credentials
server-side), server-to-server so CORS does not apply.

## Endpoints

### POST /memory — add an episode or fact

Request:

```json
{ "group_id": "jobly-<userId>", "text": "Agent run: Applied to Acme (SWE); Skipped Globex — user chose not to apply" }
```

- Proxies to graphiti `add_memory` with the episode `text` and `group_id`.
- `group_id` is per-user, namespaced `jobly-<userId>` (Jobly currently uses
  `jobly-default` — single-profile desktop app).
- Response: any 2xx. Body is ignored (the client only checks the status).

### GET /memory/search?query=<q>&group_id=jobly-<userId> — search facts

Response:

```json
{ "facts": ["User applied to Acme (SWE) — rejected", "User's email is ada@new.com"] }
```

- Proxies to graphiti `search_memory_facts`, returning the fact strings.
- `facts` MUST be an array of strings; an empty array means "nothing stored".
- Non-2xx or malformed bodies are treated as "gateway down" by the client —
  it falls back to the local append-only JSON and never fails a run.

## Temporal / contradiction behavior

Graphiti's temporal layer supersedes older facts on contradiction natively:
Jobly writes plain declarative facts ("User's email is X", "Answer learned
for Acme applications: …") and does NOT delete/update anything — a newer
fact stating the opposite is enough (mem0-style update-on-contradiction loop,
delegated to graphiti).

## Client behavior when the gateway is down

- Writes: appended to `<userData>/memory/memory.json` (append-only,
  episodes + facts arrays).
- Reads (company-history lookup): served from the local JSON via
  case-insensitive substring match; empty array when nothing matches.
- The Settings → Preferences tab shows the last-sync status line
  (OK / FAILED + local fallback count).

## Configuration

Settings → Preferences → Memory: gateway base URL (e.g. `http://<vps>:8005`)
+ enable toggle. Dev override also works via the `memoryGatewayUrl` /
`memoryEnabled` preferences. No key is ever sent by the app.
