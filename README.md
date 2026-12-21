# Krikbuzz Live

A mobile cricket match centre for a continuous India vs Australia T20 simulation. The public match ID is `demo`.

## Setup

Use Node 22.12+ and PostgreSQL, optionally Redis. Copy `.env.example` to `.env`, configure DATABASE_URL, and set JWT_SECRET to the output of `openssl rand -hex 32`. Run `npm ci && npm run generate && npm run migrate && npm run build && npm start`. Open http://localhost:4080.

For two API processes and an Nginx frontend set POSTGRES_PASSWORD to a fresh hex string in .env, set JWT_SECRET and run `docker compose up --build -d`. This uses its own database volume. Set PUBLIC_ORIGIN to the exact public origin in deployment.

## Accounts

Sign up with a unique email and an 8–72 byte password. Signup always creates a fan. For an admin set ADMIN_EMAIL to an unused address and ADMIN_PASSWORD to a unique password of at least 14 characters, run `npm run admin`, then remove these values. In Compose, export both variables temporarily and use `docker compose exec -e ADMIN_EMAIL -e ADMIN_PASSWORD api1 npm run admin`. Existing accounts cannot be promoted through signup or this command.

## Match rules

Each round has up to two 20-over innings. India bat first. One-based over and innings numbers in the API correspond to the visible prediction choices. Scoreboard overs show completed overs plus legal balls. The stream sequence continues across rounds. Extras are explicit, no-balls enable a free hit, and the simulated dismissals are bowled. The simulation models one-run extras without bat runs. A chase ends as soon as the target is reached. Run `npm test` for engine checks.

## Live updates

Both `/ws?matchId=demo&since=0` and Socket.IO (WebSocket transport, event named `event`) use a PostgreSQL cursor and Redis fan-out. The server sends missed balls in sequence, then a ready snapshot, then new events. Read [ARCHITECTURE.md](ARCHITECTURE.md) for the race handling and limits.

## Participation

Fans submit one 0–5, 6–10 or 11+ pick for the advertised next over. A correct pick scores 10, adjacent 3, otherwise 0. A partial final over settles on innings end. Unplayed overs are void. Chat allows five accepted messages per fan in a rolling ten seconds. Abuse returns 422. Predictions, history and chat posting need a session. Scores, rankings, chat reading and match questions are public.
