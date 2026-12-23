# Tomato Live: order dispatch and live tracking backend

Backend for a food-delivery service: orders, payments, nearest-rider dispatch, live tracking with ETA, and AI order support.

- **Live:** https://tomato-live-16v2.onrender.com (free plan; the first request after a pause can take about a minute)
- **API docs (Swagger):** https://tomato-live-16v2.onrender.com/docs
- **Stack:** Node.js 22, Express 5, PostgreSQL (Neon), Redis (Render Key Value), Gemini for support answers

## How it works

| Part | What it does |
|---|---|
| Order API (`src/orders.js`) | Creates orders (idempotent), state machine, tracking stream |
| Payments (`src/payments.js`) | Verifies the HMAC-signed webhook, stores each event id once |
| Locations (`src/riders.js`) | Pings go to Redis GEO, plus a "last seen" sorted set |
| Dispatch worker (`src/dispatch.js`) | Takes READY orders from a Redis queue and offers them to the nearest free rider |
| Tracking (`src/snapshot.js`, `/track`) | Server-Sent Events with rider location, status and ETA |
| AI support (`src/support.js`) | Gemini calls a `get_order` tool; answers come from real data |

### Dispatch and concurrency
- When an order becomes READY it is pushed to a Redis sorted set. The worker (outside the HTTP request) pops it, looks up the nearest riders in Redis GEO (5 km radius), skips riders silent for 60 s, and creates an offer.
- **No double assignment:** the order row is locked with `FOR UPDATE`; a unique partial index (`one_live_offer`) allows only one pending offer per order; accepting locks the order, then the rider, and re-checks the offer, the order status and `rider_id` before assigning.
- **Capacity:** assigned orders plus pending offers must stay below the rider's capacity; accepting re-checks it under the rider lock.
- **Timeout:** an offer lasts 30 s (`OFFER_SECONDS`). A late accept returns `409 OFFER_EXPIRED` (compared against the database clock). The worker expires the offer and offers the order to the next rider, skipping the one who timed out.
- A safety sweep re-queues any READY order without a rider, so a lost queue job cannot strand an order.

### Order state machine
`PLACED -> ACCEPTED -> READY -> PICKED_UP -> DELIVERED`, with `CANCELLED` (customer: PLACED; restaurant: PLACED/ACCEPTED; admin: PLACED/ACCEPTED/READY). Each change is one `UPDATE ... WHERE status = ANY(allowed)`, so two simultaneous requests cannot both win. A restaurant can only accept after payment succeeded.

### Idempotency
- Orders: `Idempotency-Key` header plus a unique `(customer_id, idem_key)`; the same key with a different body returns 422.
- Webhook: event id is a primary key; a replay returns 200 with `duplicate: true` and changes nothing. Bad signature or timestamp older than 5 minutes returns 401.

## Main endpoints
`POST /api/auth/register`, `POST /api/auth/login`, `POST /api/orders`, `GET /api/orders/:id`, `POST /api/orders/:id/status`, `GET /api/orders/:id/track` (SSE), `POST /api/riders/:id/location`, `GET /api/riders/:id/offers`, `POST /api/riders/:id/offers/:offerId/accept`, `POST /api/payments/webhook`, `POST /api/support/ask`, `GET /api/support/delays` (admin), `POST /api/eval/actors` (only when `ENABLE_EVAL_HOOKS=true`). Errors always look like `{"error":{"code","message","details"}}`.

**Order body:** `{"restaurant_id": "...", "items": [{"name","qty","price"}], "delivery": {"lat","lng"} (optional)}`.
**Tracking:** `GET /api/orders/:id/track` with `Authorization: Bearer <customer token>`; events are named `update`.

## Environment variables
`DATABASE_URL`, `REDIS_URL`, `JWT_SECRET`, `ENABLE_EVAL_HOOKS`, `WEBHOOK_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `GEMINI_API_KEY`, `GEMINI_MODEL` (default `gemini-helium`), `GEMINI_FALLBACK_MODEL`, optional `OFFER_SECONDS`, `RADIUS_KM`, `GEMINI_TIMEOUT_MS`. See `.env.example`.

## Run and test
```
npm install
node --env-file=.env src/server.js
npm test                      # integration tests (server must be running)
npm run simulate              # 100 riders, 200 orders (set BASE_URL, WEBHOOK_SECRET)
node scripts/check-rules.js   # 30 s offer timeout and 60 s offline rule
```
Results on the live link: the simulator delivered 200 of 200 orders with 0 double assignments in about 68 s, and all 5 rule checks passed.

## Bonus
Rate limiting with Redis (login: 300/min per IP; support: 30/min per user; both configurable).

## Known limits
- ETA is straight-line distance at 20 km/h plus preparation time, not road routing.
- Tracking checks for changes every 2 s instead of pushing instantly.
- One dispatch loop per instance; several instances are safe (locks and `SKIP LOCKED`) but untested.
- Batching and surge pricing are not implemented.
