# El Pozo Worker API

Independent JSON API for a Cloudflare Worker backed by D1. The browser game can
remain hosted on GitHub Pages; it calls this API from its own origin. The Worker
imports the existing pure simulation from `src/game.js` so a submitted replay is
evaluated by the same deterministic rules as the game. No browser APIs or
runtime packages are required.
Ranked replay frames always use the exported `RANKED_VIEW` (2,000 px), not the
client's screen or camera height. A client recording a ranked campaign replay
must advance the simulation with `stepRanked(game, input)` from `src/game.js`;
ordinary `step()` remains viewport-dependent. The Worker uses `stepRanked` too.

## Setup

Create a D1 database and apply all files under `migrations/` in order with the
Wrangler D1 migrations command (including `0002_campaign_state_cas.sql`).
Bind it as `DB` and configure `ALLOWED_ORIGINS` as a
comma-separated list of exact origins, e.g.
`https://user.github.io,https://example.org`. Origins include scheme and port
when applicable, but no path. Wildcards are not supported. The Worker does not
enable credentialed CORS; accounts authenticate with Bearer keys.
Account creation is limited to 5 attempts per IP per UTC day by default. Set
`ACCOUNT_CREATE_DAILY_LIMIT` to a positive integer to change the limit. The
Worker accepts only Cloudflare's `CF-Connecting-IP` header; if it is absent, or
the `DB` binding/rate-limit query is unavailable, account creation fails
closed. Configure an operator-managed Worker secret binding named
`IP_HASH_SECRET` containing at least 32 bytes; account creation also fails
closed if this binding is missing or too short. Never put its value in source,
logs, or ordinary Worker variables. D1 stores an HMAC-SHA-256 pseudonym scoped
to the UTC day, not the IP itself.
Rate-limit rows are retained for the current and previous seven UTC days;
periodically purge older rows with
`DELETE FROM account_creation_limits WHERE day_utc < date('now', '-7 days');`.

Deploy `worker/index.js` with its relative imports and the `src/` directory
available to the bundler. No deployment, account, or secret is included here.
Ranked endpoints are disabled unless the Worker variable `RANKED_ENABLED` is
exactly `true`. Keep it unset until a real Cloudflare deployment has been
benchmarked and its CPU budget/plan confirmed; this repository does not enable
it.

## Contract

All request and response bodies are JSON. Errors use `{ "error": "code" }`;
revision and version errors may include `details`. The account key is returned
only once by account creation; keep it in the player's own credential storage.

| Method and path | Auth | Purpose |
| --- | --- | --- |
| `POST /api/accounts` | No | Create an account (5 attempts per Cloudflare IP per UTC day by default). Optional `{ "alias": "Miner" }`. Returns `{ account: { id, alias, revision }, apiKey }`. |
| `GET /api/account` | Bearer | Read the public id, alias, and save revision. |
| `PATCH /api/account` | Bearer | Change alias with `{ "alias": "Miner" }`. |
| `POST /api/account/rotate-key` | Bearer | Rotate the bearer key. Returns `{ "apiKey": "…" }` once and immediately invalidates the old key. |
| `POST /api/account/rotate-key-recoverable` | Bearer | Rotate to a client-generated cryptographically random UUIDv4 in `{ "apiKey": "…" }`. Retrying with that same key as bearer is a no-op; the old bearer remains invalid. A client must retain the candidate before sending and keep both keys if the outcome cannot be confirmed. |
| `GET /api/save` | Bearer | Read the versioned client save, always labeled `legacy-unclassified`. |
| `PUT /api/save` | Bearer | Store `{ "version": 1, "revision": 0, "value": ... }`; revision must match. This data is never used for a classified score or campaign state. |
| `GET /api/campaign/state` | Bearer | Read server-authoritative classified campaign state as `{ revision, state, classification: "server-authoritative" }`. |
| `POST /api/campaign/actions` | Bearer | CAS-protected `{ revision, action, ... }` for `buy` (`id`), `forge`, `newRound` (`round`, `gift`, optional `heir`), or `lift` (`enabled`). Returns the incremented revision and authoritative state. |
| `POST /api/runs` | Bearer | Start `{ "mode": "daily" }` or `{ "mode": "campaign" }`. Returns a server-minted `runId`, seed and simulation parameters. One attempt per account, UTC day, and mode. |
| `POST /api/runs/{runId}/replay` | Bearer | Submit `{ "replay": "..." }`. Each digit is a fixed simulation frame: bit 1 left, bit 2 right, bit 4 jet. |
| `GET /api/leaderboard?mode=daily&day=YYYY-MM-DD` | No | Public top 100, ordered by depth, then submission time. `mode` may be `daily` or `campaign`; `day` defaults to today in UTC. |

`POST /api/runs`, replay submission, and leaderboard reads return
`503 { "error": "ranked_disabled" }` before consuming a ticket or simulating
unless `RANKED_ENABLED=true`. Replays are limited to 18,000 frames; accepted results must reach a terminal
game state. The server derives depth, victory, minerals, relics, and boss result
by running each frame. The campaign's initial equipment, round, relics, seed,
and state revision are stored server-side when the attempt starts. Only
server-replayed campaign outcomes update that server state. A client save,
claimed score, client clock, or client-selected seed cannot change a classified
result.

The save `revision` protects the explicitly unclassified client blob from
last-write-wins overwrites. It does not promote an imported save to a trusted
campaign state. The database's `(user_id, day_utc, mode)` unique key enforces
the daily attempt limit even under concurrent requests.

Campaign actions mutate only `server_state_json`; each requires the exact
`state_revision`. A stale revision returns `409 { "error":
"state_revision_conflict", "details": { "revision": N } }`. Invalid or
unaffordable actions return `409 action_rejected` without changing state.
`POST /api/runs` snapshots the campaign state revision. If another action
changes it before replay submission, that replay is rejected as stale rather
than overwriting the newer authoritative state. Legacy save revisions and
campaign state revisions are separate. A new account's classified campaign
starts at zero; there is no reset-to-zero endpoint for an existing account.

## CPU benchmark gate

The local Node benchmark reported for 18,000 `stepRanked` calls is
approximately 45 ms on the developer's machine. This is only an approximate
local CPU observation, not Cloudflare Worker CPU time and not evidence that a
free-plan invocation fits its budget. Cloudflare CPU cost has **not** been
measured in a deployed Worker. Keep `RANKED_ENABLED` unset and do not rely on
rankings for prizes until a real deployment on the intended plan is measured
and its CPU budget is confirmed; a paid plan or explicit CPU-budget configuration
may be required. The 18,000-frame bound remains a safety cap, not a performance
guarantee.

## Anti-cheat limits

If ranked replay is enabled after a Cloudflare CPU measurement, it validates
the submitted inputs against server-issued parameters. That still is not a
complete bot or collusion defense: a player can automate legal inputs, inspect
the open-source rules, or create multiple accounts. Account creation is
rate-limited, but this service has no CAPTCHA, device identity, moderation, or
proof that an account represents one person. Do not rely on rankings for prizes
without operational abuse controls. Protect Bearer keys like passwords; the
server stores only SHA-256 hashes and cannot recover or display a lost key.
