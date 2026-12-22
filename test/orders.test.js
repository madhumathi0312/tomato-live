// needs the server running with ENABLE_EVAL_HOOKS=true
import test from 'node:test';
import assert from 'node:assert';
import { createHmac, randomUUID } from 'node:crypto';

const URL = process.env.BASE_URL || 'http://localhost:3000';
const post = async (path, body, headers = {}) => {
  const raw = JSON.stringify(body);
  const r = await fetch(URL + path, { method: 'POST', body: raw, signal: AbortSignal.timeout(5000),
    headers: { 'content-type': 'application/json', ...headers } });
  return { status: r.status, body: await r.json() };
};
const as = (actor) => ({ authorization: `Bearer ${actor.token}` });

test('orders, idempotency, state machine, webhook', async () => {
  const { body: a } = await post('/api/eval/actors', { riders: 0, restaurants: 1, customers: 1, near: { lat: 12.9, lng: 77.6 } });
  const [shop, cust] = [a.restaurants[0], a.customers[0]];
  const order = { restaurant_id: shop.id, items: [{ name: 'dosa', qty: 2, price: 60 }] };
  const headers = { ...as(cust), 'idempotency-key': randomUUID() };

  const both = await Promise.all([post('/api/orders', order, headers), post('/api/orders', order, headers)]);
  assert.strictEqual(both[0].body.id, both[1].body.id);
  const { id, total } = both[0].body;
  const move = (status) => post(`/api/orders/${id}/status`, { status }, as(shop));
  assert.strictEqual((await move('ACCEPTED')).status, 409); // unpaid

  const pay = { id: randomUUID(), type: 'payment.succeeded', data: { order_id: id, amount: total } };
  const t = Math.floor(Date.now() / 1000);
  const sig = createHmac('sha256', process.env.WEBHOOK_SECRET).update(`${t}.${JSON.stringify(pay)}`).digest('hex');
  const good = { 'x-signature': `t=${t},v1=${sig}` };
  assert.strictEqual((await post('/api/payments/webhook', pay, { 'x-signature': `t=${t},v1=${'0'.repeat(64)}` })).status, 401);
  assert.strictEqual((await post('/api/payments/webhook', pay, good)).body.duplicate, false);
  assert.strictEqual((await post('/api/payments/webhook', pay, good)).body.duplicate, true);
  assert.strictEqual((await move('ACCEPTED')).status, 200);
  assert.strictEqual((await move('DELIVERED')).status, 403);
  assert.strictEqual((await move('ACCEPTED')).status, 409);
});
