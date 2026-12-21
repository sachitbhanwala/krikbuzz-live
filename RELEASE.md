# Verification and release checklist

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
3. In a fresh private window over HTTPS verify `/api/health`, the demo score, sign up, predict, send a chat message, ask a question and confirm an AI commentary patch with a configured model. Check a fresh login and a fan rejection on the admin endpoint. Use browser offline mode to miss several balls, reload and reconnect.
4. Run `TARGET=https://your-host.example CLIENTS=50 BALLS=10 npm run load` with synchronized clocks. Record latency on the deployed URL. Stop one API container during a separate resilience test, confirm automatic recovery, then start it again. Check that Redis subscriptions resume.
5. Test notification permissions on a physical device. Enable Web Push with a valid contact and check a delivery while the tab is closed. Verify voice questions where supported. Set up uptime monitoring, PostgreSQL backups, disk alerts and provider spend limits. Keep the simulator online through the evaluation window.

## Submission

The supplied portal screenshot asks for a public repository created after 21 December at midnight, genuine commits across five days, a working public URL available through 31 January, a three-line description and a personal declaration. It shows a deadline of 27 December at 11:59 PM IST and says submitted links lock. Confirm the current portal requirements before submitting. The local commits were made on one day. Continue with genuine review, testing, deployment and improvements. Do not backdate commits. Review and understand the project and disclose AI assistance appropriately before making any personal declaration.

### Suggested three-line description

Krikbuzz Live streams a simulated T20 with replay, next-over predictions, fan chat and an offline scorecard.  
Next.js and Express use PostgreSQL for delivery order, Redis for fan-out and a Gemini adapter constrained to recorded facts.  
Next I’d test regional latency, cache replay ranges and move notification delivery into a durable queue.
