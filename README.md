# Krikbuzz Live

[Open the live demo](https://krikbuzz-live-production-d758b81b.up.railway.app) · [Check API health](https://krikbuzz-live-production-d758b81b.up.railway.app/api/health)

Switch between four always-running simulated T20 internationals using the score strip above the scoreboard. On a phone, swipe the strip or tap **All matches**. Each fixture has its own players, scorecard, replay cursor, predictions, leaderboard, chat, commentary, questions and wicket alerts. A single sign-in works across the fixtures.

| Fixture | Local page | Match ID | Target time between balls |
| --- | --- | --- | --- |
| India vs Australia | [Mumbai](http://localhost:4080/) | `demo` | 2.25 s |
| England vs New Zealand | [London](http://localhost:4080/?match=eng-nz) | `eng-nz` | 2.25 s |
| Pakistan vs South Africa | [Lahore](http://localhost:4080/?match=pak-sa) | `pak-sa` | 2.25 s |
| Sri Lanka vs Bangladesh | [Colombo](http://localhost:4080/?match=sl-ban) | `sl-ban` | 2.25 s |

Each fixture loops independently and keeps its sequence across rounds. The hosted demo may run an earlier release.

[Architecture and walkthrough](ARCHITECTURE.md) · [HTTP and WebSocket reference](API.md) · [Release checklist](RELEASE.md)

## Start with Docker Compose

Install Docker with Compose v2. Run these commands from the repository root on a fresh checkout. Create a new local environment file only if one does not already exist.

```sh
test -f .env || cp .env.example .env
openssl rand -hex 32
openssl rand -hex 32
```

Put the first generated value in `JWT_SECRET` and the second in `POSTGRES_PASSWORD`. Compose builds its internal database and Redis URLs. Keep the password hexadecimal for the interpolated URL. Leave the public origin as `http://localhost:4080` for local use. For live model calls, configure the optional provider settings below.

```sh
docker compose up --build -d
docker compose ps
curl http://localhost:4080/api/health
```

Open [the match centre](http://localhost:4080). Nginx serves the Next.js static build and routes API and WebSocket connections to two Node processes. The migration service exits after deploying the schema. PostgreSQL data lives in the `data` volume. Use `docker compose down` to stop the services while preserving data.

## Run directly with Node

Use Node 22.12 or newer, npm and PostgreSQL 15 or newer. Redis 7 is optional for one process. An example for a local PostgreSQL role with permission to create databases follows.

```sh
createdb krikbuzz
createdb krikbuzz_test
test -f .env || cp .env.example .env
```

Set `DATABASE_URL` and `TEST_DATABASE_URL` to the corresponding PostgreSQL connection strings for your role. Set `JWT_SECRET` to a fresh 32-byte random value. Set `REDIS_URL` to your running Redis service, or leave it empty for single-process use. Use the exact browser origin in `PUBLIC_ORIGIN`.

```sh
npm ci
npm run build
npm run migrate
npm start
```

The server binds to 127.0.0.1 on port 4080 by default. `npm run dev` watches backend TypeScript. Rebuild static UI changes with `npm run build -w frontend`. Next exports into `frontend/out`. The API serves that directory in local mode. The Docker web service serves it separately.

## Test logins and roles

**Fan.** Select **Sign in → Create account**. Use a new display name, email and password. A reproducible local example is `fan@example.test` with a password you choose, 8–72 bytes. Log out and sign back in with those credentials. There are no shared accounts or default passwords. The test suites generate fresh, unique users for each run.

**Admin.** Use a new address for `ADMIN_EMAIL` and a unique 14–72 byte password for `ADMIN_PASSWORD`. For local use set them temporarily in the ignored .env and run `npm run admin`. For Compose export the two values in your shell and run `docker compose exec -e ADMIN_EMAIL -e ADMIN_PASSWORD api1 npm run admin`. Remove both settings afterwards. The command only creates a new account. Log in through the same endpoint and use the returned token for `POST /api/matches/demo/simulate`. Never publish live admin credentials.

## Feature status

| Area | Behavior |
| --- | --- |
| Live scores | Persistent scorecard, partnerships, run rates, complete current-round feed and over chart. PostgreSQL gates each fixture independently. |
| Reconnect | Native JSON WebSockets for the evaluation contract, Socket.IO for the browser. Both share ordered replay and Redis distribution. |
| Predictions | The server advertises the next open over. Picks lock at its first delivery. Exact, adjacent and distant picks score 10, 3 and 0. History shows the latest 50 entries. Ranks span all rounds of the selected match. |
| Chat | Anyone can read the latest 60 messages. Posting requires login. A rolling ten-second limit permits five accepted messages per user across instances. Abuse returns 422. |
| Match questions | Includes leading scorer, named batter runs, current batter, bowling leader, run rate, wickets, extras, target, previous ball and last completed over. Unknown topics are declined. |
| AI commentary | A small local language model generates a line for every delivery. All four fixtures share optional Gemini guidance and produce three highlights per innings. |
| Offline PWA | After an online visit and service worker activation, the app shell and last public scorecard survive an offline reload. Private API responses and writes stay out of the offline cache. |
| Voice and wickets | Select English, हिन्दी or Hinglish in Ask. Speech recognition uses en-IN for English and hi-IN for Hindi and Hinglish where supported. Browsers may transcribe Hinglish in Devanagari. Review and edit before sending. Wicket alerts while connected use notification permission. Background delivery additionally requires VAPID, a supported push service and a signed-in fan at subscription time. |

## AI configuration and usage log

Set `GEMINI_API_KEY` on the server to enable Gemini guidance, question classification and chat moderation. The default model is `gemini-3.5-flash-lite`. Choose an available model for the key using the [Google model catalogue](https://aistudio.google.com/docs/models/gemini-3.5-flash-lite). `GEMINI_BASE_URL` and `GEMINI_MODEL` can target another trusted Gemini-compatible generateContent endpoint. A different wire format requires an adapter. Restart the API after changing environment values.

| Trigger | Input sent when enabled | Validation and fallback |
| --- | --- | --- |
| Commentary refresh | Approved openings, endings for all 11 delivery outcomes and recap categories | Gemini selects three distinct phrase pairs per outcome and two highlight choices for each innings type. Only validated indices are saved. |
| Delivery in cached mode | No request | A local neural decoder uses only phrases compatible with this ball and applies validated Gemini preferences when available. Player names and numbers come from the delivery. |
| Delivery in individual mode | The recorded delivery and allowed parts of a call, after the score goes out | Accept only a complete line with the correct players, outcome and optional exact score. On rejection or timeout, use the cached or local call. |
| Match question | Familiar questions use local rules. Unfamiliar cricket questions may send the question and relevant statistic labels to Gemini. | The model can choose an allowed label or request clarification. The server supplies all names and numbers from match records. Unsupported questions receive a refusal. |
| Chat | Only the proposed message text after local screening | The provider can veto a message. Timeouts or invalid JSON leave the local abuse filter in effect. This fallback can miss contextual abuse. |
| Innings end | No request | The final score plus two computed facts selected by the saved recap preferences, with a local fallback. |

Set `GEMINI_COMMENTARY=delivery` to request individual lines after fan-out. An accepted line is saved and sent as a `commentary` patch for that match and sequence. The original ball already has a complete factual line. A provider failure cannot hold up a delivery. Individual requests leave at least one minute slot and half the daily budget for other work. With the default 15 requests per day and one refresh, at most six individual requests remain before that reserve. The simulator pauses individual attempts for at least a minute when denied. A configured key alone does not guarantee individual generation on every ball.

The default `GEMINI_COMMENTARY=cached` suits a limited provider budget. At 2.25 seconds per ball the four fixtures can produce 153,600 deliveries a day. One successful Gemini request supplies all four with reusable commentary and recap choices for 24 hours. The server keeps the last valid set across restarts and failed refreshes. Automatic refreshes share a limit of two attempts per rolling 24 hours with at least a minute between attempts.

All Gemini calls, including questions and moderation, share `GEMINI_REQUESTS_PER_MINUTE` (default 4) and `GEMINI_REQUESTS_PER_DAY` (default 15) across servers using the same database. These are rolling application limits. Check the [project's actual limits](https://aistudio.google.com/docs/rate-limits) and leave room for token limits and other apps using the project. Update any older explicit setting of 60 requests per minute. Setting either limit to zero or omitting the key selects local behavior. Once a limit is reached, cached commentary continues, answers use verified facts and moderation uses the local filter.

No passwords, emails, authorization headers or user IDs are included in model prompts. Chat text and questions may themselves contain personal information. Inform users before enabling a third-party model. No prompt bodies or model secrets are logged.

Development used OpenAI Codex for implementation, tests and documentation, and image generation for the fictional stadium background. Flags come from [flag-icons](https://github.com/lipis/flag-icons) under its [included license](frontend/public/flags-LICENSE.txt). The simulation is fictional. It makes no claim about a real fixture, lineup or result.

## Security and upgrades

Apply `npm run migrate` before starting the upgraded API and rebuild both workspaces together. The session migration requires everyone to sign in again once. An existing alert subscription keeps working. Only the original device keys can bind it to an account. Users can register up to five devices each.

Set `PUBLIC_ORIGIN` explicitly in production. Use HTTPS for the browser and the Gemini endpoint. Only loopback hosts may use HTTP for local work. Set `TRUST_EDGE=1` only behind an isolated proxy that replaces `X-Real-IP`, as in Compose. Otherwise IP limits use the immediate connection address and clients behind one proxy may share a quota.

Login has a limit of ten attempts per normalized email per minute in addition to the IP limit. Chat checks the five-message window in PostgreSQL before moderation and again under a user lock before saving. IP, login and moderation-attempt limits are per process and reset on restart. PostgreSQL stores the Gemini request windows, provider cooldown and commentary choices in `AiBudget`.

The static build generates hashes for the inline scripts used by Next. Express and Nginx load those hashes with the matching assets. Restart the API when replacing a static export.

## Web Push

Generate the key pair locally with `npx web-push generate-vapid-keys`. Set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT` (a contact URL or mailto address) consistently across API instances. Sign in and use the bell on HTTPS or localhost. Opt in to each fixture separately. Disabling a fixture leaves the others active on the same device. Pre-existing subscriptions continue to follow only the original demo. The backend accepts only allowlisted browser push hosts. Expired subscriptions are deleted on 404 or 410. Without this configuration the bell uses connected-tab notifications. Browser and OS permissions apply.

## Verification

The [public smoke test](https://github.com/sachitbhanwala/krikbuzz-live/actions/workflows/live-smoke.yml) runs on demand from GitHub Actions. It checks the public health and matches endpoints, verifies ordered replay while clients connect, then times the same ten live balls on 50 native WebSockets. It fails if any measured delivery takes a second or more. Network distance and clock synchronization affect these numbers.

Use a separate database ending in `_test`. The integration suites write users, balls, chat and test rounds. Run them serially. They deliberately disable live model calls. The browser and cluster tests need the production build, and the browser test uses a locally installed Chrome.

```sh
npm run build
npm run check
npm test
DATABASE_URL='postgresql://USER:PASSWORD@HOST:5432/krikbuzz_test' npm run migrate
npm run integration
npm run browser
npm run cluster
```

In the migration command use the same URL configured in TEST_DATABASE_URL. The cluster run requires Redis and free loopback ports 4491 and 4492. The browser test defaults to 4489. To exercise a running local or hosted service, run `TARGET=http://localhost:4080 CLIENTS=50 BALLS=6 npm run load`. This read-only probe requires synchronized client and server clocks for absolute latency. It also reports the largest arrival spread across clients, which uses only the client clock. For a longer run set `CLIENTS=50 BALLS=30 DETAIL=1`. Set `REQUIRE_CLUSTER=1` to require two distinct gateway IDs, connected Redis clients and actual subscriber deliveries. The probe also checks that every measured ball carries the same single line of AI commentary for all viewers, including both player names. It prints the slowest time from database creation to first native frame serialization on a gateway, and from serialization to client receipt. These maxima may belong to different balls. The second duration includes socket queues, network transit and client scheduling. Clock skew affects both. All deadlines still use the original database creation time and a single late delivery fails the run.

See [RELEASE.md](RELEASE.md) for actual local results, deployment checks and unverified features. The lockfile overrides two transitive Prisma CLI dependencies, deepmerge-ts and effect, for patched releases. Some npm workspace versions mark those overrides as invalid in `npm ls` because Prisma pins earlier versions. Keep the lockfile and rerun the clean install, migrations and test suite when changing Prisma.

## Single-service Railway deployment

The default Dockerfile target serves the static frontend, HTTP routes and both socket transports on the same Node process. The Compose targets remain separate. Railway reads [railway.json](railway.json), applies migrations before starting the new revision and checks the database through `/api/health` before routing traffic.

Create a PostgreSQL service named `Postgres` and one web service from this repository's root. Set `DATABASE_URL` using the Railway reference `${{Postgres.DATABASE_URL}}`. Generate an independent random `JWT_SECRET` of at least 32 bytes, use `PORT=4080` and route the Railway domain to 4080. Set `PUBLIC_ORIGIN` to the exact HTTPS URL without a trailing slash. The app listens on all container interfaces. Only the web service needs a public HTTP domain. A single instance can run without Redis. Before adding replicas, provision Redis and share `REDIS_URL` across them. Never put credentials in the repository or image.

Check the deployed URL in a signed-out browser. Monitor the host's credit balance, disk use and trial expiry. Continuous simulation writes even without spectators. A free trial does not guarantee uptime for a fixed interval.
