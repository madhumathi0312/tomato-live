// needs the server running with ENABLE_EVAL_HOOKS=true
import test from 'node:test';
import assert from 'node:assert';
import { createHmac, randomUUID } from 'node:crypto';

const URL = process.env.BASE_URL || 'http://localhost:3000';
const call = async (actor, path, body, headers = {}) => {
  const raw = body && JSON.stringify(body);
  const r = await fetch(URL + path, { method: body ? 'POST' : 'GET', body: raw, signal: AbortSignal.timeout(5000),
    headers: { 'content-type': 'application/json', authorization: `Bearer ${actor?.token}`, ...headers } });
  return { status: r.status, body: await r.json() };
};

test('parallel accepts never exceed capacity', { timeout: 30000 }, async () => {
  // a different spot each run, so riders from old runs are out of radius
  const near = { lat: Math.random() * 60, lng: Math.random() * 60 };
  const { body: a } = await call(null, '/api/eval/actors', { riders: 3, restaurants: 1, customers: 1, near, rider_capacity: 2 });
  const [shop, cust] = [a.restaurants[0], a.customers[0]];
  for (const r of a.riders) await call(r, `/api/riders/${r.id}/location`, near);
  for (let i = 0; i < 10; i++) {
    const { body: o } = await call(cust, '/api/orders', { restaurant_id: shop.id, items: [{ name: 'idli', qty: 1, price: 40 }] }, { 'idempotency-key': randomUUID() });
    const pay = { id: randomUUID(), type: 'payment.succeeded', data: { order_id: o.id, amount: o.total } };
    const t = Math.floor(Date.now() / 1000);
    const sig = createHmac('sha256', process.env.WEBHOOK_SECRET).update(`${t}.${JSON.stringify(pay)}`).digest('hex');
    await call(null, '/api/payments/webhook', pay, { 'x-signature': `t=${t},v1=${sig}` });
    for (const status of ['ACCEPTED', 'READY']) await call(shop, `/api/orders/${o.id}/status`, { status });
  }
  const won = new Map(a.riders.map((r) => [r.id, new Set()]));
  for (let round = 0; round < 6; round++) {
    await new Promise((done) => setTimeout(done, 1500));
    await Promise.all(a.riders.map(async (r) => {
      const { body } = await call(r, `/api/riders/${r.id}/offers`);
      await Promise.all(body.offers.map(async (o) => {
        const res = await call(r, `/api/riders/${r.id}/offers/${o.offer_id}/accept`, {});
        if (res.status === 200) won.get(r.id).add(o.order_id);
      }));
    }));
  }
  const all = [...won.values()].flatMap((s) => [...s]);
  assert.strictEqual(all.length, new Set(all).size);
  assert.strictEqual(all.length, 6); // 3 riders x capacity 2
});
