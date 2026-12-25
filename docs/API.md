[Home](../README.md) · [Setup](SETUP.md) · [Architecture](ARCHITECTURE.md)

# HTTP and WebSocket reference

All paths share one origin. Send JSON and `Content-Type: application/json` on POSTs. Protected routes accept `Authorization: Bearer <token>` or the same-origin HttpOnly session cookie. Use `GET /api/matches` to discover the live fixtures. Replace `:id` with `demo`, `eng-nz`, `pak-sa` or `sl-ban`. The original `demo` remains first. Unknown match IDs return 404. Each delivery cursor belongs to a single match.

## HTTP

| Method and path | Access | Success |
| --- | --- | --- |
| GET /api/health | Public | 200 and exactly `{"status":"ok"}` after a database probe |
| POST /api/auth/signup | Public | 201 and `{token,user}` for `{email,password,name}` |
| POST /api/auth/login | Public | 200 and `{token,user}` for `{email,password}` |
| GET /api/auth/me | Signed in | 200 and `{user}` |
| POST /api/auth/logout | Browser or bearer | 204, revokes this session and clears its matching browser cookie |
| GET /api/matches | Public | 200, array of snapshots with `id`, `name`, `team1`, `team2`, `venue`, `seq`, `state` and `next` |
| GET /api/matches/:id | Public | 200 and `{match,balls,summary}` for current round and most recent recap |
| GET /api/matches/:id/preview | Public | 200, short-lived server-sent events with compact public totals while the browser connects |
| GET /api/matches/:id/balls?since=123 | Public | 200 and `{"balls":[...]}`, exclusive cursor in ascending order, across rounds |
| POST /api/matches/:id/predictions | Signed in | 201, created pick for the advertised next over |
| GET /api/matches/:id/predictions | Signed in | 200, latest 50 picks for this user, newest first |
| GET /api/matches/:id/leaderboard | Public | 200, array of `{rank,userId,name,points,correct,total,accuracy}` |
| GET /api/matches/:id/chat | Public | 200, latest 60 messages, oldest first |
| POST /api/matches/:id/chat | Signed in | 201, accepted message with server-derived user, for `{"text":"What an over!"}` |
| POST /api/matches/:id/ask | Public | 200 and `{"answer":"..."}` for `{"question":"Who is the top scorer?"}` |
| POST /api/matches/:id/simulate | Admin | 200, one immediate simulated ball. No score input accepted. |
| GET /api/matches/:id/alerts | Public | 200 and `{publicKey}`, null if Web Push is off |
| POST /api/matches/:id/alerts | Signed in | 204 for a browser PushSubscription JSON document, up to five devices per account |
| POST /api/matches/:id/alerts/remove | Subscription holder | Requires endpoint and both keys. Returns 200 with `{remaining}` when other fixtures still use the device, otherwise 204 |

User objects contain id, name, email and role. Email addresses are trimmed and lowercased. Passwords are bcrypt-hashed. Each login creates a seven-day session. Logout invalidates the token for that session everywhere, including any bearer copy. Other sessions remain valid. When both credentials are present the bearer takes precedence. Cookie-authenticated writes require the configured browser Origin. The browser never stores a bearer token in local storage.

### Startup preview

`GET /api/matches/:id/preview` returns `text/event-stream` with caching disabled. Each `data:` frame contains JSON with `id`, `seq`, `first` and `second`. Each innings has `score`, `wickets` and `legalBalls`. The second innings is `null` until the chase begins. The server sends the current total followed by updates and closes the stream after ten seconds. Disable buffering at the proxy.

Use the preview for display while the full snapshot and socket load. Call `EventSource.close()` on handoff to prevent automatic reconnections. Resume from the last fully applied ball or snapshot, since the preview lacks commentary and individual delivery facts.

### Ask the match

Send a question in English or Hindi. An optional `language` field selects the reply language (`en` or `hi`). If omitted, questions containing Devanagari receive Hindi replies and other questions receive English replies. For example, `{"question":"Who is on strike?","language":"hi"}` requests a Hindi answer. Clarifications and refusals use the same `answer` field.

### Picks

Read `next` from the match snapshot. Send the supplied innings and over (both start at 1), plus one of `0-5`, `6-10` or `11+`. The optional round prevents a stale pick from crossing a match reset.

```json
{"innings":1,"over":5,"bucket":"6-10"}
```

The example is valid only while over 5 is open. Each fan can make one pick per over. The first delivery locks the pick, even if it is a wide or no-ball. An exact bucket earns 10 points, an adjacent bucket earns 3 and any other pick earns 0. A pending pick has null points. An unplayed over is marked void. Only settled, non-void picks count in the accuracy denominator. Ties in points break on correct count and then user ID.

### Errors

Errors use `{"error":"message"}`. Typical codes include 400 for malformed requests, 401 for missing or invalid credentials, 403 for insufficient privileges or disallowed origin, 404 for a missing match, 409 for duplicate or locked entries, 422 for moderated chat and 429 for throttling. A valid unsupported question returns a refusal in the normal answer field. Message and question lengths are capped at 280 and 350 characters.

## Socket transports

Use a native client at `/ws?matchId=demo&since=123`. The browser opens the WebSocket-only Socket.IO transport at `/socket.io/` while fetching the first score. It sends the match ID and cursor in the Socket.IO `auth` payload once the score arrives. Existing Socket.IO clients can still supply these fields in the query. Socket.IO emits JSON objects on the event named `event`. Native clients receive plain JSON frames.

```js
const { match } = await fetch('/api/matches/demo').then(response => response.json())
const scheme = location.protocol === 'https:' ? 'wss' : 'ws'
let last = match.seq
const socket = new WebSocket(scheme + '://' + location.host + '/ws?matchId=demo&since=' + last)
socket.onmessage = ({ data }) => {
  const event = JSON.parse(data)
  if (event.type !== 'ball') return
  if (event.seq !== last + 1) throw new Error('Reconnect from ' + last)
  console.log(event.seq, event.batter, event.score, event.wickets)
  last = event.seq
}
```

Run the example in the browser console on the match centre origin. It starts at the current snapshot to avoid replaying historical rounds. On reconnect, supply the last **applied** sequence. The preview only displays totals and never advances the replay cursor.

Each connection receives the selected fixture's events. The browser requests `scores=1` on the same socket to receive a separate `scores` event with compact public totals for the other fixtures, initially as a list and subsequently as individual updates in one-element arrays. The open fixture's total comes from its normal feed. The native WebSocket contract is unchanged.

The web app also opts into Socket.IO recovery with `sync=1`. It sends the earliest unresolved legacy ball or the start of its last eight cached balls as `pending`, the last chat ID as `chatSince` after loading chat, and `history=1` when it has cached picks. The first `ready.sync` on that connection includes the latest recap, updated lines, up to 60 newer messages and a ranking version. The verified session cookie identifies the viewer. Only that socket receives the viewer ID and, when requested, the latest pick ID. Regular HTTP authorization still applies to profile and prediction data.

| Event | Meaning |
| --- | --- |
| ball | Includes seq, matchId, round, innings, over, ball, batter, bowler, runs, extras, extraType, legal, totalRuns, wicket, score, wickets, legalBalls, runRate, commentary, ai and createdAt. The native stream sends a compact delivery with fanoutAt (Unix milliseconds at first frame serialization on this gateway). Live frames include `via` (writer, redis or repair). Writer and Redis frames include `commentarySource` (neural or neural+gemini). Replayed frames retain the original createdAt. Live Socket.IO frames for the UI additionally include the full match snapshot. |
| ready | Replay is complete through the attached match snapshot. `gateway` is a per-process identifier and `pubsub` indicates whether both Redis clients are connected. A reconnect may receive this before newer buffered deliveries. |
| commentary | A replacement line after cold start or individual generation, keyed by matchId and seq. Does not advance the cursor. `ai=true` covers the local neural decoder as well as Gemini-assisted lines. Use live commentarySource to distinguish shared Gemini guidance. |
| standings | A new fan joined the board or picks were scored or voided. In the latter case, `settled` contains `{round, innings, over, actual, finished}` for updating cached picks. |
| chat | Newly accepted message. De-duplicate by message ID. |
| summary | Completed innings with three highlights. |
| reset | Cursor was ahead of this database, for example after a restore. Clear local score history and accept replay from zero. |

`runs` means bat runs, `totalRuns` includes extras and `score` is the cumulative innings total. The delivery field `ball` is the next legal position from 1 to 6. Illegal deliveries can repeat the same position. `seq` uniquely orders them. Only ball events are replayed. Refresh chat, standings and summaries on reconnect.
