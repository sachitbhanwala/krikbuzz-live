[Home](../README.md) · [API](API.md) · [Architecture](ARCHITECTURE.md)

# Setup and testing

Choose [Docker Compose](#docker-compose) for two local replicas or [Node.js](#nodejs) for development. Both run the simulator without an external API key. [Gemini](#gemini) and [background notifications](#wicket-alerts) are optional.

## Docker Compose

Install Docker with Compose v2. From the repository root, run the following commands.

```sh
test -f .env || cp .env.example .env
openssl rand -hex 32
openssl rand -hex 32
```

Use the two different values for `JWT_SECRET` and `POSTGRES_PASSWORD` in `.env`. Leave `PUBLIC_ORIGIN=http://localhost:4080` for the default port. Compose supplies the internal database and Redis addresses. Keep the database password hexadecimal so it works in the connection URL.

```sh
docker compose up --build -d
docker compose ps -a
curl -fsS http://localhost:4080/api/health
```

The migration container should exit successfully. Nginx serves the Next.js export and forwards API and WebSocket traffic to two Express processes. Health returns `{"status":"ok"}` when PostgreSQL is ready. Use `docker compose down` to stop the stack and keep its data volume.

## Node.js

Use Node.js 22.12 or newer, npm and PostgreSQL 15 or newer. These commands assume your local PostgreSQL role can create databases.

```sh
createdb krikbuzz
createdb krikbuzz_test
test -f .env || cp .env.example .env
openssl rand -hex 32
```

Set `DATABASE_URL` and `TEST_DATABASE_URL` to the corresponding local database URLs. Set `JWT_SECRET` to the generated value. Set `REDIS_URL` to a running Redis 7 service or leave it empty for a single process.

```sh
npm ci
npm run build
npm run migrate
npm start
```

Open [the match centre](http://localhost:4080). Use `npm run dev` to watch backend changes. Rebuild frontend changes with `npm run build -w frontend` and restart the API so it loads the corresponding inline script hashes. Rebuild both workspaces after changes to shared cricket logic.

## Fixtures and accounts

| Fixture | Match ID | Local page |
| --- | --- | --- |
| India vs Australia | `demo` | [Mumbai](http://localhost:4080/) |
| England vs New Zealand | `eng-nz` | [London](http://localhost:4080/?match=eng-nz) |
| Pakistan vs South Africa | `pak-sa` | [Lahore](http://localhost:4080/?match=pak-sa) |
| Sri Lanka vs Bangladesh | `sl-ban` | [Colombo](http://localhost:4080/?match=sl-ban) |

All fixtures loop independently. Each keeps its delivery sequence across rounds. A fan can use one account across all fixtures.

**Fan access.** Choose **Sign in → Create account** and enter a display name, unused email and password of 8–72 bytes. Sign in to submit predictions, post chat messages and subscribe to background alerts. The app has no default login.

**Admin access.** Set `ADMIN_EMAIL` to an unused address and `ADMIN_PASSWORD` to a unique password of 14–72 bytes. For Node, put these in the ignored `.env` temporarily and run `npm run admin`. For Compose, export both in your shell and run `docker compose exec -e ADMIN_EMAIL -e ADMIN_PASSWORD api1 npm run admin`. Remove the temporary settings afterwards. Log in through the normal endpoint to use the admin-only simulation route.

## Gemini

Configure `GEMINI_API_KEY` on the server and choose an available `GEMINI_MODEL`. The default is `gemini-3.5-flash-lite`. The optional `GEMINI_BASE_URL` must use a compatible generateContent API. Restart the service after changes.

| Setting | Default | Behavior |
| --- | --- | --- |
| `GEMINI_COMMENTARY` | `cached` | A local decoder uses the ball data and validated phrasing choices. The four fixtures share one set of choices for 24 hours. |
| `GEMINI_REQUESTS_PER_MINUTE` | `4` | Rolling limit across replicas sharing a database |
| `GEMINI_REQUESTS_PER_DAY` | `15` | Rolling 24-hour limit including questions, moderation, refreshes and failed requests |

Set limits below the provider quota for your project. Setting either limit to zero disables new provider calls. The app keeps the last valid commentary choices and can generate lines locally without them. Automatic refreshes allow two attempts per rolling day.

For individual calls, set `GEMINI_COMMENTARY=delivery`. The server publishes the initial ball before requesting a replacement line. It reserves capacity for questions and moderation, so individual requests can cover only a subset of deliveries. See [how the app validates generated content](ARCHITECTURE.md#how-ai-stays-grounded).

Common questions resolve locally. Unfamiliar questions and chat messages may be sent to Gemini, so avoid entering personal information. If the provider is unavailable or the budget is exhausted, the local filter can miss contextual abuse. Unsupported questions receive a refusal.

## Wicket alerts

Generate a Web Push key pair locally using `npx web-push generate-vapid-keys`. Set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT` consistently on all replicas. The subject should be a contact URL or a `mailto:` address. Keep the private key on the server.

Sign in over HTTPS or localhost, select a match, open the bell and grant notification permission. Opt in separately for each fixture. Disabling one fixture preserves the others on the device. Without VAPID, alerts work only while the tab is connected.

## Verification

Use a separate test database whose name ends in `_test`. It must differ from `DATABASE_URL`. The suites write test accounts, matches and chat. Run them serially. Browser tests require Chrome. Cluster tests require Redis and free ports 4491 and 4492. The browser suite uses 4489 by default.

```sh
npm run check
npm test
npm run build
# Use the same database URL you configured as TEST_DATABASE_URL.
DATABASE_URL='postgresql://USER:PASSWORD@HOST:5432/krikbuzz_test' npm run migrate
npm run integration
npm run browser
npm run cluster
```

For the [CI environment](../.github/workflows/regression.yml), PostgreSQL and Redis run in containers. The browser suite simulates external push and speech services. For a device check, enable alerts and wait for a wicket with the tab closed. Try a voice question with microphone permission. For offline recovery, visit online first, disconnect, reload the saved scorecard, then reconnect after several deliveries.

## Release smoke check

Run this read-only check against one origin serving the current release candidate. The [public workflow](../.github/workflows/live-smoke.yml) runs it before the 50-client test.

```sh
TARGET=http://127.0.0.1:4080 npm run smoke
```

The [smoke test](../backend/tests/smoke.ts) checks database health and the four live fixture IDs. For each fixture it reads two consecutive [preview scores](API.md#startup-preview), connects to the WebSocket from the first cursor, verifies that the missed ball arrives before `ready`, then waits for a live ball. It compares runs, wickets and legal balls with the second preview and checks the ordered delivery facts against REST history. Additional stored balls after the measured window are allowed.

If the preview times out, check that the proxy forwards `text/event-stream` without buffering. If replay fails, compare the fixture ID and last applied sequence across the browser, socket and `/balls?since=` response. The check fails on a measured interval over three seconds. Use the separate load test below for client latency.

### Local results on 25 December 2026

Tested the production build of [development at e9d4a3c](https://github.com/sachitbhanwala/krikbuzz-live/commit/e9d4a3ced1220b14d7e2c448fc25a2e4ad1346f6) with the new smoke check on macOS, Node 22.12.0 and PostgreSQL 15.14. Two empty test databases applied all five migrations. One Node process served the smoke and load tests over loopback with local commentary, without Redis or external AI calls.

| Check | Observed result |
| --- | --- |
| Build and tests | Clean locked install, production build and TypeScript checks passed. Node reported 19 unit tests and 20 integration tests passing, including parent suites. No skips. |
| Browser | Headless Chrome passed startup score display, 320 px keyboard and touch checks, match switching, login, predictions, chat, Q&A, offline reload and four-ball recovery. |
| Four fixtures | Each socket replayed one missed delivery and received a new live ball. Scores agreed with the preview and REST history. Intervals ranged from 2,251 to 2,253 ms. |
| Fault checks | A temporary local server simulated a wrong fixture, skipped preview sequence, premature ready event, incorrect preview runs and mismatched stored total. The probe rejected all five. |
| Demo load | 50 clients received ten balls each. All 500 deliveries arrived, with p95 of 9 ms, maximum of 11 ms, maximum spread of 4 ms and longest ball interval of 2,254 ms. Replay was contiguous through sequence 13. |

Repeat the checks from the evaluation region after deployment. The public measurements below cover a separate run.

## Delivery tests

Run the read-only probe against two Redis-connected replicas with synchronized clocks. Set `TARGET` to your own deployment, or omit `REQUIRE_CLUSTER` for one local process.

```sh
TARGET=http://localhost:4080 CLIENTS=50 BALLS=30 REQUIRE_CLUSTER=1 npm run load
```

The [probe](../backend/tests/load.ts) waits for all sockets to finish initial replay, measures a shared window of new balls and reconnects from its start. It checks increasing sequences, identical commentary, delivery intervals and replay. A single delivery taking 1,000 ms or more fails the run. Add `DETAIL=1` for per-ball timings.

**Public measurements on 25 December 2026** · [Application commit](https://github.com/sachitbhanwala/krikbuzz-live/commit/cfddcba9313af2dcde3b7ba30d02e6920cfbe922)

| Railway edge | Clients | Balls | Received | Late | p95 | Maximum |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Singapore, run 1 | 50 | 20 | 1,000 | 0 | 379 ms | 492 ms |
| Singapore, run 2 | 50 | 20 | 1,000 | 0 | 337 ms | 620 ms |
| Singapore, run 3 | 50 | 20 | 1,000 | 0 | 387 ms | 501 ms |
| [Virginia, GitHub Actions](https://github.com/sachitbhanwala/krikbuzz-live/actions/runs/51778229175) | 50 | 10 | 500 | 0 | 36 ms | 62 ms |
| Singapore, run 4 | 50 | 30 | 1,500 | 0 | 470 ms | 594 ms |

Each delivery is one ball received by one client. Some test windows overlapped. The edges identify network entry points. Both app replicas ran in US East. Timings start at the PostgreSQL creation timestamp and end at native WebSocket receipt. Initial page load and rendering are separate. Network conditions and clock alignment affect results.

## Railway deployment

The [Dockerfile](../Dockerfile) serves the Next.js export and API on the same origin in its final stage. [Railway configuration](../railway.json) runs migrations before deploying and checks `/api/health` before routing traffic.

1. Create PostgreSQL and a web service from the repository root. Set `DATABASE_URL` to `${{Postgres.DATABASE_URL}}` if the database service is named `Postgres`.
2. Generate an independent `JWT_SECRET`, set `PORT=4080` and route the public domain to that port. Set `PUBLIC_ORIGIN` to the exact HTTPS origin without a trailing slash. Keep database and Redis connections private.
3. Configure a shared `REDIS_URL` before adding replicas. Use the same JWT, push and provider settings on every replica. Set `TRUST_EDGE=1` only behind a trusted proxy that replaces `X-Real-IP`.
4. Verify health, live scores and reconnection in a fresh browser. Monitor PostgreSQL storage, backups and provider limits. The simulator continues writing without viewers.

## Credits

The fixtures and results are fictional. Screenshots use the running application with local simulated matches and sample accounts. Flags come from [flag-icons](https://github.com/lipis/flag-icons) under the [included license](../frontend/public/flags-LICENSE.txt). OpenAI Codex assisted with implementation, tests and documentation. The stadium background was generated with AI.
