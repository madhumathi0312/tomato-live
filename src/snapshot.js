import { db } from './db.js';
import { redis } from './redis.js';

const SPEED_KMH = 20;
const PREP_MIN = 15;

function km(a, b) {
  const rad = (d) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}
const rideSec = (a, b) => (km(a, b) / SPEED_KMH) * 3600;

// the single source of truth for tracking and AI support
export async function snapshot(orderId) {
  const { rows: [o] } = await db.query(
    `SELECT o.*, r.lat AS r_lat, r.lng AS r_lng,
       COALESCE(o.drop_lat, c.lat) AS d_lat, COALESCE(o.drop_lng, c.lng) AS d_lng,
       EXTRACT(EPOCH FROM now() - o.status_at) / 60 AS minutes
     FROM orders o JOIN users r ON r.id = o.restaurant_id JOIN users c ON c.id = o.customer_id
     WHERE o.id = $1`, [orderId]);
  let rider = null;
  if (o.rider_id) {
    const [pos] = await redis.geopos('riders:geo', o.rider_id);
    if (pos) rider = { lng: Number(pos[0]), lat: Number(pos[1]) };
  }
  const shop = o.r_lat === null ? null : { lat: o.r_lat, lng: o.r_lng };
  const drop = o.d_lat === null ? null : { lat: o.d_lat, lng: o.d_lng };
  let eta = null;
  if (!['DELIVERED', 'CANCELLED'].includes(o.status) && shop && drop) {
    if (o.status === 'PICKED_UP') eta = rider && rideSec(rider, drop);
    else {
      const prep = o.status === 'READY' ? 0 : Math.max(PREP_MIN - o.minutes, 2) * 60;
      const toShop = rider ? rideSec(rider, shop) : 300;
      eta = Math.max(prep, toShop) + rideSec(shop, drop);
    }
    if (eta !== null) eta = Math.round(eta + 60);
  }
  let delay = null;
  const late = Number(o.minutes);
  if (o.status === 'PLACED' && late > 5) delay = o.paid ? 'RESTAURANT_NOT_ACCEPTING' : 'PAYMENT_PENDING';
  if (o.status === 'ACCEPTED' && late > PREP_MIN) delay = 'PREPARATION_SLOW';
  if (o.status === 'READY' && late > 2) delay = o.rider_id ? 'RIDER_SLOW_TO_PICK_UP' : 'NO_RIDER_AVAILABLE';
  if (o.status === 'PICKED_UP' && late > 30) delay = 'DELIVERY_SLOW';
  return { order_id: o.id, status: o.status, paid: o.paid, rider_assigned: !!o.rider_id,
    rider_location: rider, eta_seconds: eta, delay_reason: delay };
}
