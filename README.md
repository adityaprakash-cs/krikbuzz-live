# Krikbuzz Live

**Live App:** https://krikbuzz-live-nqik.onrender.com  
**Health Check:** https://krikbuzz-live-nqik.onrender.com/api/health  
**WebSocket Feed:** `wss://krikbuzz-live-nqik.onrender.com/ws?matchId=demo&since=0`

A real-time, mobile-first cricket match centre with grounded AI commentary, zero-hallucination **Ask the match**, over-by-over predictions, live leaderboard, moderated fan chat, offline PWA scorecard, and resilient WebSocket replay.

Built for the **Krikbuzz Live · Full Stack Developer** challenge.

---

## Key Features

### Mandatory (M1–M7)
- **M1 · Auth & Roles**: Secure signup/login (`crypto.scryptSync` + per-user random salt + timing-safe compare, HS256 JWT bearer tokens). Public signup always enforces `role: "fan"`. Admin role enforced server-side on `POST /api/matches/:id/simulate` (`401` anonymous, `403` fan).
- **M2 · Live Feed & Exact Data Model**: Every delivery is persisted in SQLite (`node:sqlite`, WAL mode) with a monotonically increasing `seq` integer (even across demo match loops). Scoreboard tracks runs, wickets, overs (**legal balls only**), CRR, target, RRR, batters, bowlers, fall of wickets, and extras — derived straight from persisted balls.
- **M3 · Realtime & Replay**: WebSocket hub at `/ws?matchId=<id>&since=<seq>`. Fans out live deliveries in single-digit milliseconds (50 concurrent clients load test: **250/250 delivered, p50 3 ms, max 5 ms**). Reconnecting clients send `since=<lastSeq>` and receive every missed ball strictly in ascending order **before** queued live balls, with zero drops and zero duplicates.
- **M4 · Predictions & Leaderboard**: Predict the next over's runs bucket (`0-5`, `6-10`, `11+`). Locked once the first ball of that over is bowled, one prediction per fan per over (enforced by a DB `UNIQUE` constraint), automatically scored after the 6th legal ball (**10 pts exact**, **3 pts adjacent**, **0 pts otherwise**), with live leaderboard broadcasts.
- **M5 · Fan Chat**: Realtime WebSocket chat per match, per-user sliding-window rate limiter (**5 messages / 10 seconds** → HTTP `429`), and AI/policy moderation blocking abuse/profanity/threats/scam spam with **HTTP `422`**.
- **M6 · Grounded AI**:
  - *(a)* One line of commentary per ball generated strictly from the delivery JSON — never blocks the live feed (instant grounded commentary ships immediately; external LLM commentary upgrades asynchronously via `commentary_update`).
  - *(b)* **Ask the match** answers questions from stored match data only (top scorer, best bowler, run rate, specific player stats, over summaries, boundaries, extras, fall of wickets, leaderboard), runs a numeric grounding verifier against the DB snapshot, and refuses out-of-scope questions (weather, salary, career history, injuries, future certainty).
- **M7 · Product Quality**: Mobile-first broadcast dark UI with bottom tab bar on mobile and two-column sticky dock on desktop, loading/empty/offline/error states, tabular numerals, ARIA live regions, and keyboard focus rings.

### Good to Have & Bonus
- **G1 · Horizontal WS Scaling**: `server/pubsub.js` swaps from local `EventEmitter` to **Redis pub/sub** whenever `REDIS_URL` is configured. See `docker-compose.yml` + `nginx.conf` for a 2-instance setup.
- **G2 · AI Innings Summary**: Automatically generates and persists an innings summary with 3 data-backed highlights when an innings finishes.
- **Bonus · Offline PWA**: Web app manifest + Service Worker (`web/public/sw.js`) + `localStorage` scorecard hydration so fans keep seeing the scorecard offline and catch up seamlessly when back online.
- **Bonus · Wicket Alerts**: Browser Push/Notification toggle in the header alerts fans on every live wicket.
- **Bonus · Voice "Ask the match"**: Web Speech API microphone button lets fans ask match questions hands-free.

---

## API & WebSocket Contract

| Method / Protocol | Endpoint | Description |
|---|---|---|
| `GET` | `/api/health` | `{ "status": "ok", ... }` |
| `POST` | `/api/auth/signup` | `{ email, password, name }` → `{ token, user }` (role forced to `fan`) |
| `POST` | `/api/auth/login` | `{ email, password }` → `{ token, user }` |
| `GET` | `/api/matches` | Lists matches with live scoreboard summary |
| `GET` | `/api/matches/:id/balls?since=<seq>` | `{ balls: [...] }` strictly after `seq` |
| `WS` | `/ws?matchId=<id>&since=<seq>` | Replays missed balls in order, then streams live `{ type: "ball", seq, ... }` |
| `POST` | `/api/matches/:id/predictions` | Auth · `{ innings, over, bucket }` (`0-5`, `6-10`, `11+`) |
| `GET` | `/api/matches/:id/leaderboard` | Ranked fan prediction leaderboard |
| `POST` | `/api/matches/:id/chat` | Auth · `{ text }` (5/10s rate limit → `429`, moderation → `422`) |
| `POST` | `/api/matches/:id/ask` | `{ question }` → `{ answer, grounded, refused, citations, source }` |
| `POST` | `/api/matches/:id/simulate` | **Admin only** (`401`/`403` otherwise) · injects delivery or pauses/resumes auto-sim |

---

## Quick Start

```bash
npm install
npm run build
npm start
```

Open `http://localhost:3000`.

- **Default demo match id**: `demo` (auto-simulates a ball every **2.4 s**, looping forever with strictly increasing `seq`)
- **Default seeded admin** *(change via env in production)*:
  - Email: `admin@krikbuzz.live`
  - Password: `Admin@12345`

### Optional Environment Variables
Copy `.env.example` to `.env` to enable:
- `GEMINI_API_KEY` / `GROQ_API_KEY` / `OPENROUTER_API_KEY` — enables external LLM for async commentary, grounded Q&A, chat moderation, and innings highlights (works out of the box with the deterministic grounded local engine if unset).
- `REDIS_URL` — enables Redis pub/sub for multi-instance WebSocket fan-out (G1).

---

## Tests & Benchmarks

```bash
# Unit + end-to-end API/WS contract tests
npm test

# 50-concurrent-WebSocket-client realtime fan-out benchmark (< 1s SLA)
npm run test:load
```

Latest local benchmark:
- **Unit & Contract suite**: all passing
- **Realtime Load Test (50 concurrent clients × 5 balls)**: `250/250 (100%) delivered`, `p50 = 3 ms`, `p95 = 4 ms`, `max = 5 ms`

---

## Deployment

- **Docker (single instance)**:
  ```bash
  docker build -t krikbuzz-live .
  docker run -p 3000:3000 -e JWT_SECRET=your-secret krikbuzz-live
  ```
- **Multi-instance with Redis pub/sub (G1)**:
  ```bash
  docker compose up --build
  ```
- **Render Blueprint**: `render.yaml` is included for one-click cloud deploy (connect the GitHub repo on [Render](https://render.com) → Blueprint).

---

## Walkthrough Notes

### 1. How a reconnecting fan catches up without missing a ball
In `server/wsHub.js`, the server registers the socket in `replaying = true` mode **before** querying SQLite for `balls WHERE seq > since ORDER BY seq ASC`. Any live ball arriving while the replay query executes is buffered in `client.queue`. Once replay finishes and the `snapshot` frame is sent, the hub drains `client.queue`, drops any ball with `seq <= client.lastSentSeq`, and flips `replaying = false`. Even across demo match cycles, `seq` never resets, guaranteeing zero gaps and zero duplicates.

### 2. How we stop the AI from inventing stats
- Ball commentary receives only the single delivery JSON (never external stats or career facts).
- `Ask the match` computes an authoritative `matchSnapshot` directly from persisted SQLite deliveries.
- Out-of-scope questions (weather, salaries, injuries, career stats, predictions) are blocked by a deterministic scope guard before calling any LLM.
- Every LLM response passes through `numbersAreGrounded(answer, snapshot)` — any number not present in the stored match JSON triggers fallback to the deterministic grounded Q&A engine.

### 3. What breaks first at 100,000 concurrent fans (and how to scale)
1. **Single-process WebSocket fan-out & OS file descriptors** break first (~10k–30k idle sockets on a single small node). Fix: run a fleet of stateless WS edge gateways behind a Layer-4/7 load balancer, fanning out events over Redis Pub/Sub or NATS/Kafka (already abstracted in `server/pubsub.js`).
2. **JSON serialization CPU per fan**: serializing the same ball JSON 100,000 times wastes CPU. Fix: serialize each ball event **once** per match room and broadcast the pre-encoded Buffer / use binary framing or pub/sub batching.
3. **SQLite write lock & replay query thundering herd**: 100k fans reconnecting right after a wicket would hammer `SELECT * FROM balls WHERE seq > ?`. Fix: move primary storage to PostgreSQL (with read replicas) and serve hot replay windows (`last 200 balls`) from a shared Redis Sorted Set / ring buffer + CDN-cached static/snapshot endpoints with jittered client reconnect backoff.
