# Tomato Live: order dispatch and live tracking backend
Node.js, Express, PostgreSQL, Redis. API docs at `/docs`.

## Run
`cp .env.example .env`, fill it in, then `npm install` and `node --env-file=.env src/server.js`.
With the server running: `npm test` and `npm run simulate` (same env variables needed).

## Design
- Dispatch runs in a worker fed by a Redis sorted set, never inside a request.
- Order row lock + rider row lock + one-pending-offer index prevent double assignment.
- Rider positions live in Redis GEO; silent for 60 s means offline.
- Live tracking: SSE at `GET /api/orders/:id/track` with a Bearer token.
- Webhook: HMAC check, 300 s window, event id stored once (replay returns `duplicate: true`).
- AI support: Gemini tool call over real order data, with a template fallback.

## Limits
ETA uses straight-line distance at 20 km/h. Tracking polls every 2 s. One dispatch loop per instance.
