[Home](README.md) · [Setup](docs/SETUP.md) · [API](docs/API.md)

# How the match centre works

The durable record is a PostgreSQL sequence per match. Both the browser and native clients use the same cursor. India vs Australia (`demo`) advances even when there are no viewers.

```mermaid
flowchart TD
    F[Fan on phone or desktop] -->|HTTPS and WSS| E[Railway edge or local Nginx]
    E -->|REST or upgraded socket| A[Express and hub A]
    E -->|REST or upgraded socket| B[Express and hub B]
    A <-->|live events| R[(Redis Pub/Sub)]
    B <-->|live events| R
    A <-->|lock, write, replay| D[(PostgreSQL)]
    B <-->|lock, write, replay| D
    A -->|bounded requests| G[Gemini adapter]
    B -->|bounded requests| G
    A --> P[Browser push service]
    B --> P
    P --> F
```

Railway runs the Express service on two replicas. Each serves the Next.js static export and the API. Docker Compose uses Nginx to serve the export and proxy requests to the two API containers. Local single-process mode serves the same build from Express.

The browser connects via WebSocket-only Socket.IO. Native WebSockets use a separate upgrade path at `/ws`. This keeps the JSON protocol free of Socket.IO framing. No session affinity is needed after an upgraded connection is established.

## Data model

| Record | Identity and relationships | Purpose |
| --- | --- | --- |
| User | Primary ID, unique normalized email | bcrypt password hash, display name and server-owned role |
| Session | Random JWT ID, user foreign key, expiry index | Verifies each sign-in against PostgreSQL. Logout deletes the record and an hourly sweep removes expired sessions. |
| Match | Match ID | Last committed sequence, time, round, innings and a JSON scorecard projection |
| Ball | Unique match and sequence, index on match, round, innings and over | Immutable delivery facts and cumulative totals. Commentary and its generation flag can be patched separately. |
| Prediction | Unique match, round, innings, over and user | Bucket, actual runs, awarded points or void state |
| ChatMessage | References user and match, indexed by user/time and match/ID | Durable moderated text and quota window |
| Summary | Unique match, round and innings | Three validated highlights |
| AiBudget | One seeded row shared by both replicas | Request and refresh times, cooldown, validated phrase indices and last successful refresh |
| PushSubscription | Unique HTTPS endpoint, user foreign key for new and claimed devices | Selected match IDs and device encryption parameters. These are private and never part of the public API. |

The projection avoids re-aggregating an entire innings on each request. The delivery log and projection update in the same transaction. The fixture list in `backend/src/cricket.ts` defines IDs, players, venues and bowling rotations. Startup creates missing fixtures without resetting live rounds. All match routes and both transports validate the ID against this list. Peers, replay cursors and ranking versions belong to a single fixture. Only `demo` is active. Retired rows remain in PostgreSQL and receive no scheduled deliveries. The browser keys stored snapshots and in-memory predictions, chat, rankings and answers by match.

## From a tick to a fan

1. Each replica checks the elapsed interval on the PostgreSQL clock. The last successful writer schedules the next attempt after 2,250 ms. A standby checks 100 ms after the expected deadline to reduce contention and take over if needed. Automatic writes skip a busy match row and retry after reading the latest state. A conditional update requires the original sequence, so only one replica can advance a given ball. An admin delivery takes a row lock before reading and deliberately bypasses the time gate.
2. The cricket engine moves to the next innings or round if necessary. It computes the outcome and derives the next state. Runs off the bat and extras are separate. Wides and no-balls do not advance the legal-ball count. Byes and leg byes do not debit the bowler. The model supports one-run extras and bowled dismissals. A no-ball sets a free hit until the next legal ball. An odd number of completed runs swaps ends, as does an over boundary.
3. One SQL statement updates the snapshot and inserts the ball with the UTC timestamp from the original read. Ordinary automatic deliveries use an implicit transaction. When settling or voiding picks, the writer first locks the match and checks the sequence again so the settlement statement sees any newly committed picks. This removes the separate round trip for each prediction bucket. Prediction writes compete for the same row lock. No gap exists between checking the open over and inserting a pick. A uniqueness constraint handles duplicate requests from different devices. The first delivery closes the window even if it is illegal. A shortened final over settles on its actual total. Picks for unplayed overs are void.
4. Only after commit does the writer fan out locally and publish to Redis. An instance identifier suppresses echoes. A locally generated commentary line is saved with the delivery. Cache refresh, individual model requests, commentary patches, recaps and optional push notifications run after fan-out. There is no model call inside the delivery transaction.
5. The UI updates from the ball snapshot. A new entrant or an over that scored or voided picks triggers a standings event. The browser updates cached picks with the shared scoring function and batches rank refreshes over 250 ms. Only the Leaderboard and Predictions views fetch ranks. Other views mark the cache stale until it is needed. A generated commentary patch replaces only the line for its own sequence.

Run rate is six times runs divided by legal balls. The display 12.3 means 75 balls, not 12.3 decimal overs. The second innings targets one more than the first total. The game ends on target, ten wickets or 120 legal balls. The next tick begins another round without resetting the sequence.

## First visit and offline access

On Railway, a fresh navigation can include compact totals from the local gateway. A short-lived event stream at `/api/matches/:id/preview` updates the score while the app opens its socket and loads the current round. The preview closes once the full feed catches up, or after ten seconds. It never modifies the saved sequence.

After an online visit, the service worker caches the app shell and static assets. A returning browser can show its saved public scorecard offline and resume from the last applied sequence when the network returns. Private API responses stay out of the offline cache.

## How reconnect works

Suppose the device has committed sequence 404. It reconnects with `since=404`. The hub first registers a peer in buffering mode, then reads the database head, say 409. It loads 405 through 409 in ascending pages of at most 250. Publications arriving during the reads remain queued. The hub sends a ready snapshot at 409 and drains the queue, skipping any sequence at or below the last one sent. A buffered 410 is now safe to deliver.

If 412 arrives before 411, the peer resumes replay from 410. A server check every 450 ms with connected peers repairs a missing final publication, including a crash between commit and publish. A cursor ahead of a restored database triggers a reset frame. Both transports pause replay between pages under backpressure. A peer that exceeds the buffer ceiling or waits over 15 seconds for a page to drain must reconnect.

When a gateway has at least eight native sockets, it spreads live writes across eight rotating slots spaced 1 ms apart to reduce simultaneous bursts. The last slot adds 7 ms of scheduled delay. Each socket can have one pending live ball. Any subsequent event flushes that ball first, and disconnect cancels its timer. Replay and the Socket.IO browser feed bypass this pacing.

For native WebSockets a Ping carrying the sequence follows the live write about 10 ms later. A matching Pong indicates that the peer's WebSocket stack read past the ball. Until then, the hub sends up to five small control frames over roughly 360 ms to help TCP detect lost data on an idle connection. It skips congested sockets and stops on a matching response, disconnect or timeout. These controls carry no JSON and never enter ordered replay. A Pong does not prove the browser rendered the score. The latency test still measures receipt of the original JSON ball against its stored creation time.

The simulator calculates time remaining from two PostgreSQL timestamps, then schedules its next check using a local monotonic timer. Clock differences between the app and database cannot force a replica to poll every few milliseconds. A replica whose conditional update loses the race rechecks the persisted head before attempting another delivery.

Concurrent reconnects to a match share an in-flight database read of the current sequence. Peers requesting the same sequence range also share a single in-flight page query and native JSON encoding. Completed page reads leave the map immediately so later reconnects can see commentary updates. Every 32 deliveries the replay loop yields to timers and live I/O. A new delivery invalidates that read for later arrivals. Each peer retains an independent cursor, pending queue and backpressure limit.

The browser waits until a chat panel approaches the viewport to load its history. On reconnect, Socket.IO sends newer chat messages, the latest summary and commentary patches for cached balls. The browser merges messages by ID, including messages that arrived while the initial request was running. Private query data stays in memory. A session change clears cached picks. A new pick ID or a pending over that ended during the outage triggers one history refresh.

Each hub assigns a new ranking version when it receives a standings change. A reconnect to the same revision can reuse the cached table. Switching instances, restarting a server or losing the Redis subscription changes the version so the browser rechecks the next visible table. The browser reuses an answer for the same question and delivery. The model client shares identical requests only while they are in flight.

This provides ordered, de-duplicated processing by sequence. It does not promise transport-level exactly-once delivery across crashes. Redis is an accelerator. The durable replay source is PostgreSQL. Chat and commentary are refreshed as current state instead of replayed as ball events.

## How AI stays grounded

For “Who is the top scorer?” the server reads the committed batting figures for this round, sorts actual bat runs and includes any ties. It computes last-over totals from deliveries up to the snapshot sequence. The matcher normalizes English and Hindi, repairs common speech errors and allows one unambiguous spelling edit in cricket terms. Player names require a unique match. Ambiguous questions prompt clarification. For unfamiliar cricket wording, Gemini can select only from relevant statistic labels. The server rejects unexpected fields or labels and renders the selected fact in the requested language. No generated numbers or prose reach the answer. It never executes generated SQL.

Every new delivery gets a locally generated line, including during a Gemini outage. A small neural language model predicts the next word from the previous word, outcome and end-of-over flag. Its finite set of weights for sampling is computed at startup. Scoring only samples among allowed continuations with a seed derived from the delivery. The decoder inserts the recorded names and numbers, and allows an end-of-over call only on a legal sixth ball. No external call, file read or model training occurs in the scoring transaction.

The training examples are combinations of hand-written cricket phrases in `backend/data/calls.json`. Rebuild the checked-in weights with `python3 backend/tools/train.py` using NumPy. Vocabulary is deliberately limited. This is a small model with constrained decoding. Gemini provides shared style choices, with an optional separate per-ball mode.

In delivery mode, the request contains the ball and phrases specific to its outcome. The server accepts a complete line only if it matches an exact combination of these phrases and, optionally, the recorded score. It saves the replacement by ball ID and publishes it with the original sequence. The browser recovers missed patches on reconnect. The shared request budget bounds this mode.

For cached commentary, Gemini pairs approved openings with endings for each of the eleven delivery outcomes. The server rejects the whole set if any outcome is missing, repeated choices occur or an index is out of range. The decoder limits its choices to the three pairs for the current outcome when this set is available. This limits variety but keeps wickets, boundaries and extras tied to the scorecard. Innings recaps always include the total plus two verified statistics chosen from the same saved preferences.

One process reserves a refresh under a PostgreSQL row lock, then releases the lock before calling Gemini. Replicas load the validated choices from PostgreSQL and render from memory. The set is renewed after 24 hours. During a refresh the last valid set stays in use. On a cold start the locally generated line can receive a later commentary patch.

All Gemini attempts count toward rolling minute and 24-hour limits, including failures. The same lock protects those windows across processes and restarts. When a refresh is due, the app reserves capacity for it ahead of fan requests. It allows at most two refresh attempts per rolling day and shares provider cooldowns across replicas. Limits apply to this database only.

Chat moderation checks normalized text for direct threats, targeted insults and profanity before asking Gemini for a second opinion. Either check can block a message with HTTP 422 before storage or broadcast. The local rules continue during provider outages and quota exhaustion, with lower coverage for contextual abuse. Model results cannot mutate runs, wickets, ranks or roles.

## Trade-offs

- **Replay and storage.** PostgreSQL keeps an ordered delivery history so disconnected clients can recover missed balls. Storage grows even without viewers. A tiered archive would need to preserve the same sequence-based replay contract.
- **Delivery and latency.** Redis distributes events across instances quickly. A lost publication requires a database check. Spreading simultaneous native writes over 7 ms adds a small scheduling delay to reduce traffic bursts.
- **AI and reliability.** Constrained commentary and cached model choices keep external inference off the live path. This limits phrasing variety. Local chat checks cover fewer contextual cases than the model.

## What breaks first at 100,000 fans

The first likely limits are socket memory, writable buffers and network egress during synchronized broadcasts. A 3 KB snapshot sent to 100,000 clients is about 300 MB per delivery before framing or TLS. Sending it within one second needs about 2.4 Gbit/s of aggregate egress. The next risks are simultaneous replay queries, chat amplification, prediction contention and a rush of ranking refreshes after every over. The 50-client test does not establish 100,000-client capacity.

- Separate the simulator, API and stateless socket gateways. Scale gateways by open connections, event-loop lag, send queues and bandwidth. Serialize a compact delta once per gateway and send occasional snapshots. Bound every consumer queue.
- Cache ordered recent deliveries and coalesce identical replay reads. Add reconnect jitter, read replicas for older history, range partitioning and an archive policy. Keep a durable outbox or stream for reliable event publication.
- Precompute standings and send one versioned update per over. Reduce per-pick invalidations and use an indexed window record with a set-based settlement path. Partition hot chat rooms, batch moderation and enforce quotas at the edge by identity.
- Move push, summaries and commentary to retriable jobs keyed by match and sequence. Keep authoritative scoring independent of those queues. Measure regional tail latency, dropped sockets and replay recovery under sustained load before promising an SLA.
