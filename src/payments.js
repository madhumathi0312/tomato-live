import { Router } from 'express';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { db } from './db.js';
import { ApiError } from './errors.js';

const event = z.object({
  id: z.string().min(1),
  type: z.literal('payment.succeeded'),
  data: z.object({ order_id: z.string().uuid(), amount: z.number() }),
});

function verify(header = '', raw) {
  const match = /^t=(\d+),v1=([a-f0-9]{64})$/.exec(header);
  const secret = process.env.WEBHOOK_SECRET;
  if (!match || !raw || !secret) return false;
  const [, t, sig] = match;
  if (Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
  const expected = createHmac('sha256', secret).update(`${t}.`).update(raw).digest();
  return timingSafeEqual(expected, Buffer.from(sig, 'hex'));
}

export const paymentRouter = Router();

paymentRouter.post('/webhook', async (req, res) => {
  if (!verify(req.headers['x-signature'], req.rawBody))
    throw new ApiError(401, 'BAD_SIGNATURE', 'Invalid or expired signature');
  const { id, data } = event.parse(req.body);

  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const first = await client.query('INSERT INTO payment_events (id) VALUES ($1) ON CONFLICT DO NOTHING', [id]);
    if (first.rowCount) {
      const paid = await client.query('UPDATE orders SET paid = true WHERE id = $1 AND total = $2', [data.order_id, data.amount]);
      if (!paid.rowCount) throw new ApiError(400, 'PAYMENT_MISMATCH', 'Unknown order or wrong amount');
    }
    await client.query('COMMIT');
    res.json({ received: true, duplicate: !first.rowCount });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
});
