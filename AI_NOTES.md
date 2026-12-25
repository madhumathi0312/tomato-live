# AI use and what I learned

## Where AI helped
- I built this with Claude (Anthropic) as a coding assistant. It wrote the first version of the code, tests and simulator, and I deployed, tested and debugged it myself on the live link.
- The support feature uses Gemini through function calling, so answers come from real order data.

## Where I checked and fixed things
- **Redis would not connect.** The logs showed `connect ENOENT //red-...:6379`. My `REDIS_URL` was missing the `redis:` start. I corrected the environment variable and redeployed.
- **Simulator failed with "key undefined".** I had not set `WEBHOOK_SECRET` in my terminal, so signing failed. Environment variables are per terminal window.
- **Docs page returned 401.** The token was not pasted in the Authorize box, so no token was sent.
- **AI support kept falling back to the fixed sentence.** The Render logs showed first a timeout, then `503 high demand`. The model's default thinking level was slow, so I set it to low, added retries on 503/429 and a backup model. The answer now says `source: llm`.
- **Free server sleeps.** I added an UptimeRobot monitor on `/health` every 5 minutes.

## Where the product does not use AI
- Order state changes, offer rules, payment checks and ETA are plain code and database rules. The model only words the answer; it never decides a status.
- The support server picks the order from the logged-in customer, so the model cannot read someone else's order.

## Design choices (and why)
- Postgres is the source of truth for orders and offers; Redis only holds locations and the dispatch queue.
- Locks and a unique index prevent double assignment instead of relying on a single worker.
- The brief does not give the order body, so order creation accepts several common field names and still rejects bad input with 400.
- Honest limits are listed in the README.
