# Verification and release checklist

## Local review on 23 December 2026

This review uses branch `codex/submission` based on `0918bed`. The public measurement below is for the previously deployed Railway version. No changes were pushed or deployed.

| Check | Evidence |
| --- | --- |
| Installation and build | Clean locked install, Prisma client, five migrations on an empty database, TypeScript, production build and formatting checks passed. Node 22.12.0, PostgreSQL 15.14 and Redis 7.4.2 ran on macOS. |
| M1–M6 | 15 unit tests passed. Integration reported 19 passes including two parent suites, covering HTTP, roles, race conditions, scoring, ordered replay, chat, model handling and subscriptions. Simulated model responses covered delayed and invented commentary. |
| M7 and bonuses | Headless Chrome passed mobile layouts, keyboard open and dismissal, focus return, accessible names, offline reload and reconnect. Simulated speech covered denial, cancellation and a successful question. Synthetic push tested signup, subscription, worker notification payload and removal. |
| G1 and G2 | Two local processes shared Redis. All 300 expected deliveries reached 50 sockets over six balls. The p95 was 11 ms, maximum 12 ms, maximum spread 4 ms, longest demo interval 2,258 ms. Reconnect replay passed. The contract suite verified an innings transition with three highlights. |
| Existing Railway demo | All 500 expected deliveries reached 50 sockets over ten balls. The p95 was 334 ms, maximum 376 ms, maximum spread 189 ms, longest interval 2,299 ms. Replay was contiguous through sequence 77561. An earlier five-ball run reached 1,151 ms. Repeat from the evaluation region after deployment. |

### Outstanding before live sign-off

- Confirm that the deployed revision matches the reviewed source. Run the public check again after deployment. Compare synchronized clocks when interpreting creation-to-arrival times.
- Confirm a live provider response for commentary, a supported question and chat moderation. A correct local fallback alone cannot prove a provider call. See the README for the difference between cached and delivery modes and their limits.
- Check a physical phone with notification permission, a signed-in user and VAPID configured. Follow the opt-out test below. Check speech on a supported browser and verify navigation with VoiceOver or TalkBack. The automated tests simulate external services.
- Docker and Nginx were unavailable in this run. Check the Compose path separately if used for deployment.

## Verified locally on 22 December 2026

This run used `development` at `4b7918e` with the pull request workflow, dependency pins and push regression changes in this revision. It ran the Node service and static Next.js export directly on macOS with Node 22.12.0, PostgreSQL 15.14 and Redis 7.4.12. No production data or provider credentials were used.

**Upgrade notice.** Apply all three migrations before starting the new API. The sessions and devices migration requires existing users to sign in again once. Rebuild the browser and API together so the generated script hashes match the static files.

| Check | Result |
| --- | --- |
| Clean locked install, Prisma client, TypeScript and production build | Passed |
| Fresh database | All three migrations applied |
| Unit tests | 8 passed |
| Integration tests | 13 individual cases passed, including 8 HTTP and realtime cases using two app instances. Node counts 15 results including the two parent suites. |
| Web Push stub | All 23 devices received an attempt across multiple batches. Only the 404 and 410 subscriptions were deleted. The 503 subscription remained. |
| Chrome with one local app instance | Account, picks, chat, moderation, Q&A, offline reload and four-ball recovery passed |
| Two Node processes with Redis | Both runs delivered 300 of 300 messages to 50 clients over six balls. Loopback p95, maximum and largest client spread were 12/12/3 ms on the first run and 56/58/14 ms on the final run. |

### Pull request checks

The [regression workflow](.github/workflows/regression.yml) runs on pull requests and manual dispatch. Its [Compose override](.github/compose.ci.yml) reuses the pinned PostgreSQL 16 and Redis 7 images and publishes their ports only on runner loopback. The tests run serially after the build and migrations. The public smoke test remains separate.

Review weekly Dependabot pull requests for the Dockerfile, Compose images and action commits. Confirm the regression job passes on the proposed revision and check the release notes before merging. For image changes, also build the affected container stages and check migration, health and WebSocket behavior in staging.

Both workflows passed actionlint and the Compose configurations rendered locally. Hosted Actions, the running containers, Nginx and external services still require separate verification.

### Physical device check (pending)

On an opted-in test device over HTTPS, sign in, enable background alerts and close the tab. Confirm a simulated wicket produces one notification. Reopen the app, turn alerts off and confirm no notification arrives for the next wicket. Record the revision, device, browser, time and both outcomes. The stub test covers delivery handling only.

## Verified locally on 21 December 2026

A fresh npm install, Prisma generation, both migrations, the production build, TypeScript checks and six unit tests passed. The API suite passed seven subtests plus its enclosing test. The browser run used an isolated Chrome profile with real Postgres and Redis. It exercised signup, login, logout, a pick, standings, abusive and accepted chat, a grounded question, the scorecard and stats tabs, an offline reload and recovery of four missed balls. Phone widths included 320 and 390 pixels.

| Final two-process run | Result |
| --- | --- |
| Native WebSocket clients | 50, split evenly across two processes |
| Consecutive simulated balls | 6 |
| Deliveries received | 300 of 300 |
| Creation to arrival | 17 ms p95, 18 ms maximum |
| Maximum spread across clients for one ball | 5 ms |
| Intervals for five successive pairs | 2256, 2260, 2260, 2259, 2259 ms |

Run `npm run cluster` to reproduce. Those are loopback observations from one machine with PostgreSQL 15 and Redis 7. They do not predict latency on the public internet. The latest clean npm audit at build time reported zero vulnerabilities.

The Gemini adapter was exercised with a stubbed provider response and fallback behavior. A live key was unavailable. Browser notification permissions, external background push delivery and microphone recognition were not exercised end to end. Docker was unavailable on the development machine. Compose YAML was parsed, but the containers and Nginx route still need a deployment smoke test.

## Deployment

1. Use an always-on host with Docker Compose, persistent disk and inbound HTTPS. Build from a clean checkout. Set unique POSTGRES_PASSWORD and JWT_SECRET, the exact public HTTPS origin without trailing slash, the provider key and optional push settings. Keep secrets in a private environment or a deployment secret manager. Never copy a development .env into a public repository.
2. Start with `docker compose up --build -d`. Confirm migrations finished successfully, then check `docker compose ps` and logs for both APIs. Keep database and Redis ports private. Put a TLS terminator in front of the web port. Only allow the public proxy to reach that port. Forward WebSocket upgrades on both socket paths, disable buffering and use idle timeouts over 90 seconds. Ensure the trusted edge preserves the real client IP for request limits.
3. In a fresh private window over HTTPS verify `/api/health`, the demo score, sign up, predict, send a chat message, ask a question and check that all four feeds show AI commentary with a configured model. Check `ai=true` on all new deliveries. Look for `commentarySource=neural+gemini` to confirm the shared Gemini choices are in use. Check a fresh login and a fan rejection on the admin endpoint. Use browser offline mode to miss several balls, reload and reconnect.
4. Run `TARGET=https://your-host.example CLIENTS=50 BALLS=10 REQUIRE_CLUSTER=1 npm run load` with synchronized clocks. Record latency on the deployed URL. Stop one API container during a separate resilience test, confirm automatic recovery, then start it again. Check that Redis subscriptions resume.
5. Test notification permissions on a physical device. Enable Web Push with a valid contact and check a delivery while the tab is closed. Verify voice questions where supported. Set up uptime monitoring, PostgreSQL backups, disk alerts and provider spend limits. Keep the simulator online through the evaluation window.

## Submission

The supplied portal screenshot asks for a public repository created after 21 December at midnight, genuine commits across five days, a working public URL available through 31 January, a three-line description and a personal declaration. It shows a deadline of 27 December at 11:59 PM IST and says submitted links lock. Confirm the current portal requirements before submitting. As of 23 December, the development history spans three author dates (21–23 December). Continue with genuine review, testing, deployment and improvements. Do not backdate commits. Review and understand the project and disclose AI assistance appropriately before making any personal declaration.

### Suggested three-line description

Krikbuzz Live streams a simulated T20 with replay, next-over predictions, fan chat and an offline scorecard.  
Next.js and Express use PostgreSQL for delivery order, Redis for fan-out and a Gemini adapter constrained to recorded facts.  
Next I’d test regional latency, cache replay ranges and move notification delivery into a durable queue.
