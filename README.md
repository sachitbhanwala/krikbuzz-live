<p align="center">
  <img src="frontend/public/icon-192.png" width="68" height="68" alt="">
</p>

<h1 align="center">Krikbuzz Live</h1>

<p align="center">
  Follow four simulated T20 matches, predict the next over and ask the scorecard a question.
</p>

<p align="center">
  <a href="https://krikbuzz-live-production-d758b81b.up.railway.app/"><strong>Open live demo ↗</strong></a>
  &nbsp; · &nbsp; <a href="#quick-start">Quick start</a>
  &nbsp; · &nbsp; <a href="docs/API.md">API reference</a>
  &nbsp; · &nbsp; <a href="docs/ARCHITECTURE.md">Architecture</a>
</p>

<p align="center">
  <a href="https://github.com/sachitbhanwala/krikbuzz-live/actions/workflows/live-smoke.yml"><img src="https://github.com/sachitbhanwala/krikbuzz-live/actions/workflows/live-smoke.yml/badge.svg" alt="Public match smoke test status"></a>
  <img src="https://img.shields.io/badge/TypeScript-3178C6?style=flat&amp;logo=typescript&amp;logoColor=white" alt="TypeScript">
  <a href="https://krikbuzz-live-production-d758b81b.up.railway.app/api/health"><img src="https://img.shields.io/badge/Railway-13111C?style=flat&amp;logo=railway&amp;logoColor=white" alt="Railway API health"></a>
</p>

[![India at 143/4 after 14.4 overs against Australia, with the live scorecard, predictions, commentary and fan chat](docs/images/match-centre.png)](https://krikbuzz-live-production-d758b81b.up.railway.app/)

## Follow a match

Open **India vs Australia** to watch a delivery roughly every 2.25 seconds. Switch fixtures from the score strip. Each match has its own commentary, chat and leaderboard.

- **Catch up after a disconnect.** Reload the last saved scorecard offline. When the connection returns, the app replays missed balls in order.
- **Call the next over.** Sign in and pick 0–5, 6–10 or 11+ runs before the first delivery. An exact pick earns 10 points and an adjacent pick earns 3.
- **Ask the match.** Type or speak a question in English or Hindi. Try “Who is the top scorer?” Answers use recorded match data.
- **Stay in the game.** Join moderated fan chat, enable wicket alerts or read three highlights at the end of each innings.

<p align="center">
  <img src="docs/images/mobile-stats.png" width="32%" alt="Mobile scorecard and runs by over">
  <img src="docs/images/mobile-commentary.png" width="32%" alt="Ball-by-ball commentary showing a wicket followed by a six">
  <img src="docs/images/mobile-ask.png" width="32%" alt="Ask the match answering questions about the leading scorer and current run rate">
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

## WebSocket performance

Measured on [release `cfddcba`](https://github.com/sachitbhanwala/krikbuzz-live/commit/cfddcba9313af2dcde3b7ba30d02e6920cfbe922) across five public tests on 25 December 2026.

| Clients per test | App replicas | Deliveries under 1 second | Slowest delivery |
| ---: | ---: | ---: | ---: |
| 50 | 2 | 5,000 / 5,000 | 620 ms |

Timing runs from database creation to receipt on a connected WebSocket. Each test also verified ordered replay. [See the measurements and repeat the test](docs/SETUP.md#delivery-tests).

## Quick start

With Docker Compose v2 installed, clone the project and create a local configuration.

```sh
git clone https://github.com/sachitbhanwala/krikbuzz-live.git
cd krikbuzz-live
cp .env.example .env
```

Run `openssl rand -hex 32` twice. In `.env`, set `JWT_SECRET` and `POSTGRES_PASSWORD` to the two different values. Then run `docker compose up --build -d` and open [localhost:4080](http://localhost:4080).

[Setup and testing](docs/SETUP.md) · [Four-match smoke check](docs/SETUP.md#release-smoke-check) · [HTTP and WebSocket API](docs/API.md) · [Architecture and scaling](docs/ARCHITECTURE.md)
