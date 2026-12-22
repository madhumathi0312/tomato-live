import { db, transaction } from './db.js';
import { redis, enqueue } from './redis.js';

const OFFER_SECONDS = Number(process.env.OFFER_SECONDS || 30);
const RADIUS_KM = Number(process.env.RADIUS_KM || 5);

async function dispatch(orderId) {
  const retryMs = await transaction(async (c) => {
    const { rows: [order] } = await c.query(
      `SELECT o.*, u.lat, u.lng FROM orders o JOIN users u ON u.id = o.restaurant_id
       WHERE o.id = $1 FOR UPDATE OF o`, [orderId]);
    if (!order || order.status !== 'READY' || order.rider_id) return null;

    await c.query("UPDATE offers SET status = 'EXPIRED' WHERE order_id = $1 AND status = 'PENDING' AND expires_at <= now()", [orderId]);
    const live = await c.query("SELECT 1 FROM offers WHERE order_id = $1 AND status = 'PENDING'", [orderId]);
    if (live.rowCount) return 1000;

    // no restaurant location (registered without one): cannot search
    if (order.lat === null) return 10000;
    const near = await redis.geosearch('riders:geo', 'FROMLONLAT', order.lng, order.lat,
      'BYRADIUS', RADIUS_KM, 'km', 'ASC', 'COUNT', 200);
    for (const riderId of near) {
      if (Number(await redis.zscore('riders:seen', riderId)) < Date.now() - 60000) continue;
      const { rows: [rider] } = await c.query('SELECT capacity FROM users WHERE id = $1 FOR UPDATE SKIP LOCKED', [riderId]);
      if (!rider) continue;
      const { rows: [r] } = await c.query(
        `SELECT
          (SELECT count(*) FROM orders WHERE rider_id = $1 AND status IN ('READY','PICKED_UP'))
          + (SELECT count(*) FROM offers WHERE rider_id = $1 AND status = 'PENDING' AND expires_at > now()) AS load,
          EXISTS (SELECT 1 FROM offers WHERE order_id = $2 AND rider_id = $1
                  AND expires_at > now() - interval '2 minutes') AS tried`, [riderId, orderId]);
      if (r.tried || Number(r.load) >= rider.capacity) continue;
      await c.query('INSERT INTO offers (order_id, rider_id, expires_at) VALUES ($1, $2, now() + make_interval(secs => $3))',
        [orderId, riderId, OFFER_SECONDS]);
      return OFFER_SECONDS * 1000;
    }
    return 3000;
  });
  if (retryMs) await enqueue(orderId, retryMs);
}

let busy = false;
let ticks = 0;
async function tick() {
  if (busy) return;
  busy = true;
  try {
    // safety net: re-queue any waiting order whose job was lost, and drop silent riders
    if (ticks++ % 10 === 0) {
      const { rows } = await db.query("SELECT id FROM orders WHERE status = 'READY' AND rider_id IS NULL");
      for (const o of rows) await redis.zadd('dispatch', 'NX', Date.now(), o.id);
      const silent = await redis.zrangebyscore('riders:seen', 0, Date.now() - 60000);
      if (silent.length) await redis.zrem('riders:geo', ...silent);
    }
    for (const id of await redis.zrangebyscore('dispatch', 0, Date.now(), 'LIMIT', 0, 100)) {
      if (!(await redis.zrem('dispatch', id))) continue; // another worker took it
      await dispatch(id).catch(async (err) => { console.error(err); await enqueue(id, 2000); });
    }
  } catch (err) {
    console.error(err);
  } finally {
    busy = false;
  }
}
export const startWorker = () => setInterval(tick, 1000);
