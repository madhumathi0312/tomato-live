import { Router } from 'express';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { db } from './db.js';
import { snapshot } from './snapshot.js';
import { requireRole } from './auth.js';
import { ApiError } from './errors.js';
import { enqueue } from './redis.js';

// who may move an order, from which status, to which status
const RULES = {
  ACCEPTED: { restaurant: ['PLACED'] },
  READY: { restaurant: ['ACCEPTED'] },
  PICKED_UP: { rider: ['READY'] },
  DELIVERED: { rider: ['PICKED_UP'] },
  CANCELLED: { customer: ['PLACED'], restaurant: ['PLACED', 'ACCEPTED'], admin: ['PLACED', 'ACCEPTED', 'READY'] },
};
const OWNER = { customer: 'customer_id', restaurant: 'restaurant_id', rider: 'rider_id' };

const uuid = z.string().uuid();
const newOrder = z.object({
  restaurant_id: uuid,
  items: z.array(z.object({
    name: z.string().min(1), qty: z.number().int().positive(), price: z.number().positive().max(100000),
  })).min(1).max(50),
  delivery: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).optional(),
});
const toJson = ({ idem_key, body_hash, total, ...o }) => ({ ...o, total: Number(total) });

async function findOwn(id, user) {
  const { rows } = await db.query('SELECT * FROM orders WHERE id = $1', [uuid.parse(id)]);
  const order = rows[0];
  if (!order || (user.role !== 'admin' && order[OWNER[user.role]] !== user.sub))
    throw new ApiError(404, 'NOT_FOUND', 'Order not found');
  return order;
}

export const orderRouter = Router();

orderRouter.post('/', requireRole('customer'), async (req, res) => {
  const key = z.string().min(1).max(200).parse(req.headers['idempotency-key']);
  const { restaurant_id, items, delivery } = newOrder.parse(req.body);
  const found = await db.query("SELECT 1 FROM users WHERE id = $1 AND role = 'restaurant'", [restaurant_id]);
  if (!found.rowCount) throw new ApiError(400, 'BAD_RESTAURANT', 'Restaurant not found');

  const hash = createHash('sha256').update(JSON.stringify({ restaurant_id, items })).digest('hex');
  const total = items.reduce((sum, i) => sum + Math.round(i.price * 100) * i.qty, 0) / 100;
  const made = await db.query(
    `INSERT INTO orders (customer_id, restaurant_id, items, total, idem_key, body_hash, drop_lat, drop_lng)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (customer_id, idem_key) DO NOTHING RETURNING *`,
    [req.user.sub, restaurant_id, JSON.stringify(items), total, key, hash, delivery?.lat ?? null, delivery?.lng ?? null]);
  if (made.rows[0]) return res.status(201).json(toJson(made.rows[0]));

  const { rows } = await db.query('SELECT * FROM orders WHERE customer_id = $1 AND idem_key = $2', [req.user.sub, key]);
  if (rows[0].body_hash !== hash)
    throw new ApiError(422, 'IDEMPOTENCY_MISMATCH', 'This key was used with a different order');
  res.status(200).json(toJson(rows[0]));
});

orderRouter.get('/:id', requireRole('customer', 'restaurant', 'rider', 'admin'), async (req, res) => {
  res.json(toJson(await findOwn(req.params.id, req.user)));
});

orderRouter.post('/:id/status', requireRole('customer', 'restaurant', 'rider', 'admin'), async (req, res) => {
  const { status } = z.object({ status: z.enum(Object.keys(RULES)) }).parse(req.body);
  const order = await findOwn(req.params.id, req.user);
  const from = RULES[status][req.user.role];
  if (!from) throw new ApiError(403, 'FORBIDDEN', `Your role cannot set ${status}`);
  // one UPDATE checks and changes together, so two requests cannot both win
  const { rows } = await db.query(
    `UPDATE orders SET status = $1, status_at = now() WHERE id = $2 AND status = ANY($3)
     AND ($1 <> 'ACCEPTED' OR paid) RETURNING *`,
    [status, order.id, from]);
  if (!rows[0]) throw new ApiError(409, 'ILLEGAL_TRANSITION',
    `Cannot move ${order.status}${order.paid ? '' : ' (unpaid)'} to ${status}`);
  if (status === 'READY') await enqueue(order.id);
  res.json(toJson(rows[0]));
});

// live tracking over Server-Sent Events: check every 2s, send only changes
orderRouter.get('/:id/track', requireRole('customer', 'admin'), async (req, res) => {
  const { id } = await findOwn(req.params.id, req.user);
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'x-accel-buffering': 'no' });
  let last = '';
  let timer;
  let closed = false;
  const send = async () => {
    try {
      const s = await snapshot(id);
      if (closed) return;
      // ignore ETA countdown noise when deciding whether something changed
      const key = JSON.stringify({ ...s, eta_seconds: Math.round(s.eta_seconds / 15) });
      res.write(key === last ? ': ping\n\n' : `event: update\ndata: ${JSON.stringify(s)}\n\n`);
      last = key;
      if (['DELIVERED', 'CANCELLED'].includes(s.status)) return res.end();
    } catch (err) { console.error(err); }
    if (!closed) timer = setTimeout(send, 2000);
  };
  res.on('close', () => { closed = true; clearTimeout(timer); });
  await send();
});
