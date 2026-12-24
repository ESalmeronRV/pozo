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
Wrangler D1 migrations command (including `0009_progress_reset_receipts.sql`).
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
Public rankings remain disabled. Ranked endpoints are disabled unless the
Worker variable `RANKED_ENABLED` is exactly `true`. Keep it unset or `false`
until advanced cases have been measured on the intended Cloudflare plan and
its CPU budget confirmed; this repository does not enable it.

The local integration tests use Node's built-in `node:sqlite` module and
therefore require Node.js 22.5 or later; no database package is installed.
The browser client implements protocol 2, attempt limits and progress reset.
Do not enable ranked play until the independent recovery and deployment checks
are complete.
Protocol 1 tickets and the old replay endpoint fail closed; they are not
migrated. An old client cannot consume a new ticket without explicitly
requesting protocol 2. This transition assumes isolated new Worker/D1 test
resources, not old Worker versions still processing live tickets.

**Cutover prerequisite:** there must be no earlier ranked tickets before this
protocol is enabled; there is no migration or recovery of such tickets. The
provided production context says ranking was never enabled, but this repository
does not verify that claim. Do not silently delete tickets to meet this
prerequisite. For any cutover, stop and drain all older Workers and their
in-flight authenticated writes, apply migrations, then start only the updated
Worker. Older code does not enforce credential generations and must not run
concurrently with this version, including during key rotations.

## Contract

All request and response bodies are JSON. Errors use `{ "error": "code" }`;
revision and version errors may include `details`. The account key is returned
only once by account creation; keep it in the player's own credential storage.

Authenticated writes are conditional on both the presented key and its
credential generation. Rotation advances the generation even if a previously
used key is selected later. A request authenticated before a rotation cannot
commit afterwards using that old session; it receives `401 unauthorized`
instead of a revision/segment conflict, and can be retried with the current
key. Ticket and receipt acknowledgements also check the session at their
database read. A write or acknowledgement already committed/read before
rotation may still arrive over the network afterwards. The final replay batch
checks the same credential before atomically updating the checkpoint, receipt,
campaign and ranking. Read-only requests already in flight are not revoked by
these write guards.

| Method and path | Auth | Purpose |
| --- | --- | --- |
| `POST /api/accounts` | No | Create an account (5 attempts per Cloudflare IP per UTC day by default). Optional `{ "alias": "Miner" }`. Returns `{ account: { id, alias, revision }, apiKey }`. |
| `GET /api/account` | Bearer | Read the public id, alias, save revision, detected `country` and `showCountry` preference. |
| `PATCH /api/account` | Bearer | Change the alias or country visibility with `{ "alias": "Miner", "showCountry": false }`. |
| `POST /api/account/rotate-key` | Bearer | Rotate the bearer key. Returns `{ "apiKey": "…" }` once and immediately invalidates the old key. |
| `POST /api/account/rotate-key-recoverable` | Bearer | Rotate to a client-generated cryptographically random UUIDv4 in `{ "apiKey": "…" }`. Retrying with that same key as bearer is a no-op; the old bearer remains invalid. A client must retain the candidate before sending and keep both keys if the outcome cannot be confirmed. |
| `GET /api/save` | Bearer | Read the versioned client save, always labeled `legacy-unclassified`. |
| `PUT /api/save` | Bearer | Store `{ "version": 1, "revision": 0, "value": ... }`; revision must match. This data is never used for a classified score or campaign state. |
| `GET /api/campaign/state` | Bearer | Read server-authoritative classified campaign state as `{ revision, generation, state, classification: "server-authoritative" }`. |
| `POST /api/campaign/actions` | Bearer | CAS-protected `{ revision, action, ... }` for `buy` (`id`), `forge`, `newRound` (`round`, `gift`, optional `heir`), or `lift` (`enabled`). Returns the incremented revision and authoritative state. |
| `POST /api/campaign/reset` | Bearer | Reset progress using `{ requestId, revision, generation }`. Retries with the same UUIDv4 return the original generation without resetting again. Read campaign state again after confirming the reset. |
| `POST /api/runs` | Bearer | Start `{ "mode": "daily" \| "campaign", "requestId": "UUIDv4", "protocol": 2 }`. Recover a previous UTC day's ticket explicitly with `"resume": true`. Three campaign attempts and one daily attempt per account and UTC day. The daily challenge requires completing the first round. |
| `GET /api/runs/status?mode=campaign` | Bearer | Read today's `{ mode, day, used, attempts, limit }` for the current progress generation. |
| `GET /api/runs/{runId}/segments` | Bearer | Read authoritative `{ mode, day, offset, checkpoint, outcome }` for recovery. Checkpoint is an opaque server-generated JSON string, or null before the first block or after completion. |
| `POST /api/runs/{runId}/segments` | Bearer | Submit `{ "offset": 0, "inputs": "...", "final": false }`: exactly 125 digits unless final, which allows 1–125. Bit 1 is left, bit 2 right, bit 4 jet. |
| `POST /api/runs/{runId}/replay` | Bearer | Retired; returns `409 replay_protocol_unavailable`. |
| `GET /api/leaderboard?mode=daily&day=YYYY-MM-DD` | No | Public top 100, ordered by depth, then submission time. `mode` may be `daily` or `campaign`; `day` defaults to today in UTC. Country is `null` when hidden or unavailable. |

`POST /api/runs`, replay submission, and leaderboard reads return
`503 { "error": "ranked_disabled" }` before consuming a ticket or simulating
unless `RANKED_ENABLED=true`. There is no 18,000-frame run limit; accepted
results must reach a terminal game state. Offsets must be nonnegative safe
JavaScript integers. The server derives depth, victory, minerals, relics, and boss result
by running each frame. The campaign's initial equipment, round, relics, seed,
and state revision are stored server-side when the attempt starts. Only
server-replayed campaign outcomes update that server state. A client save,
claimed score, client clock, or client-selected seed cannot change a classified
result.

Country is derived from Cloudflare connection metadata, not nationality, and
may reflect a VPN or network location. The player can hide it; the ranking
does not expose the IP address.

Each non-final segment executes exactly 125 frames; the final segment executes
1–125. This length requirement also applies to retries. `offset` is the number
of frames already verified and must match the
server cursor for a new segment. A non-final segment must leave the game active;
`final: true` must end exactly at game over. A successful response contains
`{ mode, day, offset, nextOffset, classification: "segment-verified" }`, or
`{ mode, day, offset, nextOffset, classification: "server-replayed", outcome }`
for a terminal segment. POST acknowledgements never include a checkpoint.
Client checkpoints and outcomes are never accepted.

The server atomically commits the checkpoint, cursor and receipt in one D1
batch; on the final segment that batch also applies campaign progress and
leaderboard. Retrying any accepted offset with identical inputs and final flag
returns its original receipt, even after later segments or completion. Request
validation precedes receipt lookup: invalid segments, including short non-final
segments, return `422 invalid_segment` even at an accepted offset. Valid but
different content at that offset returns `409 segment_conflict`; a gap or stale
offset without a receipt returns `409 segment_offset_conflict`. A failed transaction
must be retried with the exact same request. `state_revision_conflict` also
requires a retry. Receipts store inputs and compact acknowledgements, not historical checkpoints;
they are retained for the run, so storage is not infinite.
D1 quota or outage can prevent further commits without invalidating existing
ones. A later client must persist its pending inputs before advancing, retry
after uncertain responses, and pause rather than discard data when storage
is unavailable. Device loss cannot be recovered unless its inputs were saved
elsewhere.

For recovery, GET `/segments` returns the **current** server checkpoint and
offset, which may be ahead of an old POST acknowledgement if another device
has progressed. Retry the original request to confirm its receipt; reconcile
any subsequent pending inputs before dropping them or resuming from the latest
checkpoint. After completion GET returns the outcome and a null checkpoint.

Runs are pinned to `RANKED_REPLAY_VERSION`. Increment that version whenever
ranked simulation behavior changes, and retain the old engine or finish all
pending attempts before removing it. Starting or resuming an existing ticket
with an unavailable version fails closed with `409 replay_version_unavailable`
without consuming a new attempt; this implementation does not retain older
engines automatically.

The save `revision` protects the explicitly unclassified client blob from
last-write-wins overwrites. It does not promote an imported save to a trusted
campaign state. Database constraints enforce the per-mode daily attempt limits
for the current progress generation even under concurrent requests.

Campaign actions mutate only `server_state_json`; each requires the exact
`state_revision`. A stale revision returns `409 { "error":
"state_revision_conflict", "details": { "revision": N } }`. Invalid or
unaffordable actions return `409 action_rejected` without changing state.
`POST /api/runs` snapshots the equipment and round used by the simulation.
The insert checks the campaign revision atomically; if it changed after the
account was read, the server returns `state_revision_conflict` without
consuming the attempt. Retrying an already-issued request ID with an available
replay version still returns the original ticket and configuration.
On completion, the verified outcome is applied to the latest campaign state
with a revision CAS, without overwriting intervening actions. A conflicting
write returns `state_revision_conflict` and the same segment can be retried.
As in the local game, an old-round descent does not grant minerals or victory
to the new round; an older UTC day's result does not replace a later `last`.
Legacy save revisions and campaign state revisions are
separate. Resetting progress clears both saves and today's attempt counts but
preserves the account and already published leaderboard entries. It advances
the progress generation, preventing older runs from applying results or
publishing after the reset. Consequently, players may obtain additional ranked
attempts by resetting their progress.

## CPU benchmark gate

The local Node benchmark reported for 18,000 `stepRanked` calls is
approximately 45 ms on the developer's machine. This is only an approximate
local CPU observation, not Cloudflare Worker CPU time and not evidence that a
free-plan invocation fits its budget. In real Cloudflare tests, 100-frame
blocks took 25 requests / about 8.3 s for one campaign and 84 / about 48.5 s
for one daily run; 125-frame blocks took 22 / about 6.6 s and 70 / about
24.2 s, respectively. Latency varies. Observed block CPU was about 2–3 ms in
basic samples; this is not a worst-case bound and does not establish that
advanced runs fit the Free plan. Public rankings remain disabled: keep
`RANKED_ENABLED` unset or `false`. A paid plan or explicit CPU-budget
configuration may be required. The current 125-frame request bound is not a performance guarantee:
checkpoint serialization, worst-case simulation state and D1 latency have not
been exhaustively measured on Cloudflare.

The benchmarks below exercise the previous whole-replay engine, not the new
segmented HTTP/D1 protocol; the 18,000-frame scenario is a historical input,
not a limit on protocol 2.

### Block profiling and change assessment

`node scripts/benchmark-replay-blocks.js` measures the local CPU and wall time
of `replayRankedBlock`, including replay validation and checkpoint parsing and
serialization, but **not** Worker startup, authentication, hashing, HTTP or
D1. It defaults to the current candidate of 125 frames; pass `100` to
reproduce the block size used in the historical comparison below. It reports
per-block percentiles, maximum, checkpoint size, frame count
and number of calls; two passes warm up complete runs, ten warm up the
synthetic cases. The limit case deliberately ends at 18,000 frames without a
terminal state and must be rejected. Boss and Horizon are artificial server
checkpoints, not evidence that a complete replay can reach those states.
To reproduce the previous-parser column in a separate temporary copy, replace
the conditional parse in `restoreRankedCheckpoint` with
`JSON.parse(checkpoint, reviveNumber)` and run the same command.

One historical local comparison using 100-frame blocks on Node v26.15.1,
Linux x86_64 (ms CPU per block):

| Case (frames; depth) | Samples | Previous p50 / p95 / max | Fast parse p50 / p95 / max |
|---|---:|---:|---:|
| Campaign (1,403; 27 m) | 150 | 1.610 / 4.225 / 9.168 | 1.096 / 2.680 / 3.326 |
| Daily (7,346; 437 m) | 740 | 1.247 / 2.263 / 10.041 | 0.714 / 1.975 / 5.158 |
| Advanced (9,922; 874 m) | 1,000 | 1.339 / 2.304 / 4.644 | 0.817 / 1.802 / 3.353 |
| Limit (18,000; 9 m, incomplete) | 1,800 | 0.642 / 0.713 / 2.377 | 0.371 / 0.488 / 2.347 |
| Boss (synthetic first block) | 100 | 1.807 / 3.451 / 6.201 | 1.779 / 3.082 / 3.932 |
| Horizon (synthetic first block) | 100 | 1.982 / 6.388 / 13.894 | 1.067 / 5.456 / 8.065 |

These are separate, noisy local runs, not a Cloudflare CPU conversion or a
guarantee of a margin below 10 ms. The change skips the JSON reviver only when
the checkpoint cannot contain a special-number marker; the existing reviver
still handles special values and escaped marker names. The checkpoint format,
simulation version, replay pinning and CAS are unchanged; checkpoints remain
readable across the change from 100 to 125 frames. Network/D1 latency may
dominate; the Cloudflare measurements above are limited samples.

### Comparing block-size candidates locally

Run sequentially, without other benchmarks:

```sh
for frames in 100 125 150 200; do node scripts/benchmark-replay-blocks.js "$frames"; done
```

The script loads a copy of the current engine with the chosen constant changed
**in memory only**. It checks complete replay outcomes against uninterrupted
simulation. The 18,000-frame scenario is deliberately incomplete and rejected;
the boss and Horizon cases measure a single synthetic intermediate block. The
test `test/benchmark-replay-engine.test.js` checks isolation and checkpoint
continuity across different candidate sizes. None of these tests changes the
production constant or exercises HTTP, D1, or Cloudflare CPU.

One sequential run on Node v26.15.1, Linux x86_64, after the fast parser
change; values are local CPU ms per invocation, p95 / p99 / maximum:

| Frames | Daily: 7,346 frames, 437 m | Advanced: 9,922 frames, 874 m | Boss, synthetic | Horizon, synthetic |
|---:|---:|---:|---:|---:|
| 100 | 1.947 / 3.418 / 5.646 | 1.830 / 2.428 / 4.225 | 3.051 / 3.758 / 4.310 | 6.100 / 12.149 / 13.390 |
| 125 | 2.311 / 3.785 / 5.742 | 2.107 / 3.271 / 4.296 | 4.969 / 8.696 / 8.837 | 4.625 / 6.001 / 10.511 |
| 150 | 2.561 / 4.767 / 5.683 | 1.725 / 2.276 / 4.461 | 2.839 / 3.847 / 5.156 | 2.868 / 3.873 / 6.082 |
| 200 | 2.487 / 3.164 / 3.646 | 1.983 / 3.033 / 4.963 | 3.680 / 4.067 / 4.463 | 2.884 / 3.610 / 5.522 |

Sample counts were respectively 740/590/490/370 for daily,
1,000/800/670/500 for advanced, and 100 per synthetic case and size.
Variability, JIT and CPU scheduling make these separate runs non-monotonic;
the local maxima do not predict the Worker maximum. They are not evidence
that a larger block meets a Worker CPU budget.

For the reported 25 and 84 requests, **if** each non-final request advanced
exactly 100 frames from the start and none was a retry, the replay lengths are
2,401–2,500 and 8,301–8,400 frames. Under that assumption, a larger fixed
block would require:

| Frames/block | Campaign requests | Daily requests |
|---:|---:|---:|
| 100 | 25 | 84 |
| 125 | 20 | 67–68 |
| 150 | 17 | 56 |
| 200 | 13 | 42 |

These are hypothetical arithmetic request counts, not the Cloudflare
observations above; the measured runs need not have identical inputs or
retry counts. Retries change the counts, and per-request latency and CPU
need not stay constant.
Parallel client requests cannot safely advance the same checkpoint in sequence:
the CAS makes all but one contend or repeat work. Running multiple blocks in
one invocation adds CPU; self-chaining still makes requests and needs separate
validation of platform limits and recovery. Neither is adopted.
The current candidate is 125 frames; public rankings remain disabled pending
broader measurements.

Before enabling or increasing the bound, use a separately authorized,
isolated test Worker and database on the intended plan; do not modify
production configuration or deploy as part of this benchmark. Use actual
Worker CPU metrics/logs for first, intermediate and final blocks, including
long, advanced, boss and Horizon runs, cold starts, retries and concurrent
submissions. Record sample counts, p95/p99 and maximum CPU and end-to-end
latency, D1 time, checkpoint sizes and errors. Test both successful and
incomplete replays, checkpoints created at a different block size, and
recovery after lost responses. Expand the 100-versus-125 comparison with the
same inputs and advanced cases before considering larger candidates.
As a proposed gate, require zero CPU-limit failures and a measured maximum
of at most 7 ms for the **whole invocation**, leaving 3 ms of observed margin
under a 10 ms limit, in addition to a meaningful end-to-end latency reduction.
Select the sample size and operational risk tolerance before testing; this
gate is not a worst-case guarantee. Deployment and enablement require a
separate authorization and decision.

## Anti-cheat limits

If ranked replay is enabled after a Cloudflare CPU measurement, it validates
the submitted inputs against server-issued parameters. That still is not a
complete bot or collusion defense: a player can automate legal inputs, inspect
the open-source rules, or create multiple accounts. Account creation is
rate-limited, but this service has no CAPTCHA, device identity, moderation, or
proof that an account represents one person. Do not rely on rankings for prizes
without operational abuse controls. Protect Bearer keys like passwords; the
server stores only SHA-256 hashes and cannot recover or display a lost key.
