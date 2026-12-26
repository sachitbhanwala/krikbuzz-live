<p align="center">
  <img src="frontend/public/icon-192.png" width="68" height="68" alt="">
</p>

<h1 align="center">Krikbuzz Live</h1>

<p align="center">
  Follow India vs Australia live in a simulated T20, predict the next over and ask the scorecard a question.
</p>

<p align="center">
  <a href="https://krikbuzz-live-production-d758b81b.up.railway.app/"><strong>Open live demo ↗</strong></a>
  &nbsp; · &nbsp; <a href="#quick-start">Quick start</a>
  &nbsp; · &nbsp; <a href="docs/API.md">API reference</a>
  &nbsp; · &nbsp; <a href="ARCHITECTURE.md">Architecture</a>
</p>

<p align="center">
  <a href="https://github.com/sachitbhanwala/krikbuzz-live/actions/workflows/live-smoke.yml"><img src="https://github.com/sachitbhanwala/krikbuzz-live/actions/workflows/live-smoke.yml/badge.svg" alt="Public match smoke test status"></a>
  <img src="https://img.shields.io/badge/TypeScript-3178C6?style=flat&amp;logo=typescript&amp;logoColor=white" alt="TypeScript">
  <a href="https://krikbuzz-live-production-d758b81b.up.railway.app/api/health"><img src="https://img.shields.io/badge/Railway-13111C?style=flat&amp;logo=railway&amp;logoColor=white" alt="Railway API health"></a>
</p>

[![India vs Australia, with the live scorecard, predictions, commentary and fan chat](docs/images/match-centre.png)](https://krikbuzz-live-production-d758b81b.up.railway.app/)

## Follow a match

The app opens directly on **India vs Australia** at Wankhede Stadium, Mumbai. A delivery arrives roughly every 2.25 seconds. The demo loops after each match and keeps its sequence across rounds.

- **Catch up after a disconnect.** Reload the last saved scorecard offline. When the connection returns, the app replays missed balls in order.
- **Call the next over.** Sign in and pick 0–5, 6–10 or 11+ runs before the first delivery. An exact pick earns 10 points and an adjacent pick earns 3.
- **Ask the match.** Type or speak a question in English or Hindi. Try “Who is the top scorer?” Answers use recorded match data.
- **Stay in the game.** Join moderated fan chat, enable wicket alerts or read three highlights at the end of each innings.

<p align="center">
  <img src="docs/images/mobile-stats.png" width="32%" alt="Mobile scorecard and runs by over">
  <img src="docs/images/mobile-commentary.png" width="32%" alt="Ball-by-ball commentary showing a wicket followed by a six">
  <img src="docs/images/mobile-ask.png" width="32%" alt="Ask the match answering questions about the leading scorer">
</p>

## How it works

```mermaid
flowchart LR
    S[Ball simulator] -->|Commit delivery| P[(PostgreSQL)]
    S -->|After commit| H[Express + WebSocket hub]
    P -->|Ordered replay| H
    H <-->|Across replicas| R[(Redis Pub/Sub)]
    H <-->|Scores and fan activity| C[Next.js PWA]
```

The TypeScript backend saves the ball, scorecard and prediction results in one transaction. Each ball gets a commentary line from a local language model. Gemini supplies reusable phrasing choices, helps interpret questions and screens chat. Live delivery never waits for a Gemini response.

## Feature status

| Area | Current behavior |
| --- | --- |
| Live scoring and replay | One continuous India vs Australia match (`demo`). PostgreSQL stores each delivery. Two gateways share updates over Redis and replay missed sequences in order. |
| Accounts and predictions | Fan and admin roles are enforced on the server. A pick locks on the first delivery, including a wide. The leaderboard awards 10, 3 or 0 points. |
| Chat | Match-specific messages, five per ten seconds, with HTTP 422 for blocked abuse. Local filters continue when Gemini is unavailable. |
| Commentary, Ask and highlights | Each ball has a grounded line. Ask uses stored facts or declines unsupported questions. Completed innings have three highlights. |
| Offline, voice and alerts | Visit online before reloading offline. Voice Ask supports English and Hindi on compatible browsers. Background wicket alerts require sign-in, permission and configured Web Push. |

### Delivery checks

On the earlier four-match release (26 December 2026), three consecutive 50-client runs through the Singapore edge received all 9,000 live deliveries in under one second. The slowest took 776 ms. An [independent GitHub run](https://github.com/sachitbhanwala/krikbuzz-live/actions/runs/51941015416) received 500 of 500 with a 109 ms maximum. All four checked ordered replay.

Earlier attempts on the same release saw late deliveries, a connection reset and timeouts. These measurements cover connected WebSockets and depend on the network path and clock alignment. [Repeat the test](docs/SETUP.md#delivery-tests).

## Quick start

With Docker Compose v2 installed, clone the project and copy the [environment template](.env.example).

```sh
git clone https://github.com/sachitbhanwala/krikbuzz-live.git
cd krikbuzz-live
cp .env.example .env
```

Run `openssl rand -hex 32` twice. In `.env`, set `JWT_SECRET` and `POSTGRES_PASSWORD` to the two different values. Then run `docker compose up --build -d` and open [localhost:4080](http://localhost:4080).

## Test logins

- **Guest** — Open the [live demo](https://krikbuzz-live-production-d758b81b.up.railway.app/) without signing in. Watch the score or ask “Who is the top scorer?”
- **Fan** — Select **Sign in → Create account**, choose an unused email and a password of 8–72 bytes, then use that account to test predictions, chat and background alerts. There is no shared password.
- **Admin** — To test simulation locally, follow [admin setup](docs/SETUP.md#fixtures-and-accounts) and sign in with your own local account. Production administrator credentials are private.

## AI usage log

| Use | Tool and scope | Verification or fallback |
| --- | --- | --- |
| Development | OpenAI Codex assisted with implementation, debugging, tests, documentation and deployment. Image generation supplied the fictional stadium background. | [Regression checks](https://github.com/sachitbhanwala/krikbuzz-live/actions/runs/51913837390) cover the build, contracts, browser flows and two-instance delivery. |
| Commentary and recaps | A local neural model composes each delivery. Gemini selects reusable phrase combinations and categories for innings highlights. | The scorer supplies all player names and statistics. Local choices remain available without Gemini. |
| Ask the match | Local rules handle common English and Hindi questions. Gemini can classify unfamiliar requests. | The server accepts only supported intents and renders recorded facts. It refuses unsupported questions. |
| Moderation | Local checks screen messages before an optional Gemini classification. | Either check can block abuse. Contextual coverage is lower when the provider is unavailable. |

[Gemini configuration and quotas](docs/SETUP.md#gemini) · [How AI stays grounded](ARCHITECTURE.md#how-ai-stays-grounded)

[Setup and testing](docs/SETUP.md) · [Live demo smoke check](docs/SETUP.md#release-smoke-check) · [HTTP and WebSocket API](docs/API.md) · [Architecture and scaling](ARCHITECTURE.md)
