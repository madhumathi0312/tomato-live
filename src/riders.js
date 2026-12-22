import { Router } from 'express';
import { z } from 'zod';
import { db, transaction } from './db.js';
import { redis } from './redis.js';
import { requireRole } from './auth.js';
import { ApiError } from './errors.js';

const uuid = z.string().uuid();
const point = z.object({ lat: z.number().min(-85).max(85), lng: z.number().min(-180).max(180) });
const self = [requireRole('rider'), (req, res, next) => {
  if (req.params.id !== req.user.sub) throw new ApiError(403, 'FORBIDDEN', 'Not your rider id');
  next();
}];

export const riderRouter = Router();

riderRouter.post('/:id/location', self, async (req, res) => {
  const { lat, lng } = point.parse(req.body);
  await redis.pipeline().geoadd('riders:geo', lng, lat, req.user.sub)
    .zadd('riders:seen', Date.now(), req.user.sub).exec();
  res.json({ ok: true });
});

riderRouter.get('/:id/offers', self, async (req, res) => {
  const { rows } = await db.query(
    `SELECT id AS offer_id, order_id, expires_at FROM offers
     WHERE rider_id = $1 AND status = 'PENDING' AND expires_at > now()`, [req.user.sub]);
  res.json({ offers: rows });
});

riderRouter.post('/:id/offers/:offerId/accept', self, async (req, res) => {
  const offerId = uuid.parse(req.params.offerId);
  const orderId = await transaction(async (c) => {
    const { rows: [offer] } = await c.query('SELECT order_id FROM offers WHERE id = $1 AND rider_id = $2', [offerId, req.user.sub]);
    if (!offer) throw new ApiError(404, 'NOT_FOUND', 'Offer not found');
    // lock order first, then rider (dispatch uses the same sequence)
    const { rows: [order] } = await c.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [offer.order_id]);
    const { rows: [rider] } = await c.query('SELECT capacity FROM users WHERE id = $1 FOR UPDATE', [req.user.sub]);
    const { rows: [now] } = await c.query('SELECT status, expires_at > clock_timestamp() AS live FROM offers WHERE id = $1', [offerId]);
    if (now.status === 'ACCEPTED') return order.id; // retry of a successful accept
    if (now.status !== 'PENDING' || !now.live) throw new ApiError(409, 'OFFER_EXPIRED', 'Offer has expired');
    if (order.status !== 'READY' || order.rider_id) throw new ApiError(409, 'ORDER_UNAVAILABLE', 'Order is not available');
    const load = await c.query("SELECT count(*) FROM orders WHERE rider_id = $1 AND status IN ('READY','PICKED_UP')", [req.user.sub]);
    if (Number(load.rows[0].count) >= rider.capacity) throw new ApiError(409, 'AT_CAPACITY', 'You are at capacity');
    await c.query('UPDATE orders SET rider_id = $1 WHERE id = $2', [req.user.sub, order.id]);
    await c.query("UPDATE offers SET status = 'ACCEPTED' WHERE id = $1", [offerId]);
    return order.id;
  });
  res.json({ offer_id: offerId, order_id: orderId, status: 'ACCEPTED' });
});
