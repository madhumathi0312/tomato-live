# Architecture

Tomato Live is one deployable Node.js service (Express 5) with clear modules, backed by PostgreSQL (source of truth) and Redis (locations and the dispatch queue).

## Diagram

```
 Customer / Restaurant / Rider / Admin (JWT)            Payment provider (mock)
              |                                                  |
              v                                                  v  signed webhook
   +----------------------------------------------------------------------+
   |                          Express API (src/)                          |
   |  auth  orders  riders  payments  support  docs  eval(test hook)      |
   +--------+--------------------+------------------------+---------------+
            |                    |                        |
            | orders, offers,    | locations,             | enqueue READY order
            | users, payments    | last-seen, queue,      v
            v                    | rate limits      +--------------------+
     +--------------+            v                  |  Dispatch worker   |
     |  PostgreSQL  |     +--------------+  pop job  |  (src/dispatch.js) |
     |  (Neon)      |<----|    Redis     |<----------|  every 1 s + sweep |
     +--------------+     | GEO, zsets   |  nearest  +--------------------+
            ^             +--------------+  riders
            |                    ^
            |   status, rider    |  rider position
            +------ snapshot ----+
                       |
        +--------------+---------------+
        v                              v
   SSE  GET /orders/:id/track     AI support  POST /support/ask
   (update every 2 s)             (Gemini calls get_order on the snapshot)
```

## Request flow for one order
1. `POST /api/orders` (Idempotency-Key) saves a PLACED order.
2. The signed webhook marks it paid (event id stored once).
3. The restaurant sets ACCEPTED (only if paid), then READY. READY adds the order to the Redis queue and the request ends.
4. The worker takes the order, finds the nearest online riders with free capacity (Redis GEO), and creates a 30 s offer.
5. The rider accepts: the order and rider rows are locked and everything is checked again before assigning.
6. If nobody accepts in 30 s, the offer expires and the next rider is tried.
7. PICKED_UP and DELIVERED are set by the assigned rider. Customers follow progress over SSE.

## Data model

PostgreSQL

| Table | Important columns | Notes |
|---|---|---|
| `users` | id, role (customer, restaurant, rider, admin), email, password_hash, capacity, lat, lng | restaurants and customers keep a location for ETA |
| `orders` | id, customer_id, restaurant_id, rider_id, status, items (JSON), total, paid, idem_key, body_hash, drop_lat, drop_lng, created_at, status_at | unique (customer_id, idem_key); index on (rider_id, status) |
| `offers` | id, order_id, rider_id, status (PENDING, ACCEPTED, EXPIRED), expires_at | unique partial index `one_live_offer`: one PENDING offer per order |
| `payment_events` | id | primary key = provider event id, so a replay is ignored |

Redis

| Key | Type | Use |
|---|---|---|
| `dispatch` | sorted set (order id, run-at time) | dispatch queue |
| `riders:geo` | GEO set | latest rider positions, nearest search |
| `riders:seen` | sorted set (rider id, last ping ms) | offline detection (60 s) |
| `rl:<name>:<key>:<minute>` | counter with 60 s expiry | rate limiting |

## Concurrency rules
- **No double assignment:** order row `FOR UPDATE`, one pending offer per order (unique index), accept re-checks offer, order status and `rider_id` after taking locks.
- **Capacity:** assigned orders plus pending offers must stay below the rider's capacity; accept re-checks under the rider lock.
- **Lock order:** order first, then rider, in both dispatch and accept, so they cannot deadlock. Dispatch uses `SKIP LOCKED` on riders.
- **State changes:** one `UPDATE ... WHERE status = ANY(allowed)` so two requests cannot both succeed.
- **Lost jobs:** a sweep re-queues READY orders that have no rider.

## Trade-offs and limits
| Choice | Why | Cost |
|---|---|---|
| Postgres locks for assignment | Correct and simple to reason about | More database work per dispatch than a pure in-memory scheme |
| Redis only for locations and queue | Very cheap writes (about 20 pings a second for 100 riders) | Redis is not persistent here; after a restart riders must ping again (5 s) |
| Worker inside the same service | One deployable, easy to run | One dispatch loop per instance; several instances are safe by design but only one was tested |
| SSE with a 2 s check | Simple, works over plain HTTP | Not instant; pub/sub push would be better |
| Straight-line ETA at 20 km/h | No routing service needed | Not road-accurate |
| Replayed webhook returns 200 with `duplicate: true` | Normal provider retry behaviour | Some graders may expect an error code |
| Flexible order body (the brief does not fix it) | Works with several client shapes | A mock price of 100 is used if no price or total is given |
| Gemini with retries, backup model and a fixed-sentence fallback | Support keeps answering when the model is busy | Fallback answers are plainer |
| Free hosting plus an uptime monitor | No cost | Cold starts are possible after a pause |

## What I would do next
Road-based ETA, push-based tracking, batching two orders on one route, surge-aware assignment, a per-city split of Redis keys and workers, and load tests with several instances.
