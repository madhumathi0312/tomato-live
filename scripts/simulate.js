// 100 moving riders, 200 orders. Needs ENABLE_EVAL_HOOKS=true and WEBHOOK_SECRET.
import { createHmac, randomUUID } from 'node:crypto';

const URL = process.env.BASE_URL || 'http://localhost:3000';
const ORDERS = Number(process.env.ORDERS || 200);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const call = async (actor, path, body, headers = {}) => {
  const r = await fetch(URL + path, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
    headers: { 'content-type': 'application/json', authorization: `Bearer ${actor?.token}`, ...headers } });
  return { status: r.status, body: await r.json() };
};

const near = { lat: 12.97 + Math.random() / 10, lng: 77.59 + Math.random() / 10 };
const { body: a } = await call(null, '/api/eval/actors', { riders: 100, restaurants: 5, customers: 20, near, rider_capacity: 2 });
const winners = new Map(); // order id -> riders who were told "accepted"
let delivered = 0;
let running = true;

async function rider(r) {
  let beat = 0;
  while (running) {
    try {
      if (beat++ % 5 === 0) await call(r, `/api/riders/${r.id}/location`,
        { lat: near.lat + Math.random() / 500, lng: near.lng + Math.random() / 500 });
      const { body } = await call(r, `/api/riders/${r.id}/offers`);
      for (const o of body.offers) {
        const res = await call(r, `/api/riders/${r.id}/offers/${o.offer_id}/accept`, {});
        if (res.status !== 200) continue;
        winners.set(o.order_id, [...(winners.get(o.order_id) || []), r.id]);
        await sleep(2000);
        await call(r, `/api/orders/${o.order_id}/status`, { status: 'PICKED_UP' });
        await sleep(2000);
        const done = await call(r, `/api/orders/${o.order_id}/status`, { status: 'DELIVERED' });
        if (done.status === 200) delivered++;
      }
    } catch (err) { console.error(err.message); }
    await sleep(1000);
  }
}

async function order(i) {
  const cust = a.customers[i % a.customers.length], shop = a.restaurants[i % a.restaurants.length];
  const { body: o } = await call(cust, '/api/orders', { restaurant_id: shop.id, items: [{ name: 'meal', qty: 1, price: 100 }] },
    { 'idempotency-key': randomUUID() });
  const pay = { id: randomUUID(), type: 'payment.succeeded', data: { order_id: o.id, amount: o.total } };
  const t = Math.floor(Date.now() / 1000);
  const sig = createHmac('sha256', process.env.WEBHOOK_SECRET).update(`${t}.${JSON.stringify(pay)}`).digest('hex');
  await call(null, '/api/payments/webhook', pay, { 'x-signature': `t=${t},v1=${sig}` });
  for (const status of ['ACCEPTED', 'READY']) await call(shop, `/api/orders/${o.id}/status`, { status });
}

const started = Date.now();
const riders = a.riders.map(rider);
for (let i = 0; i < ORDERS; i++) { order(i).catch((e) => console.error(e.message)); await sleep(100); }
while (delivered < ORDERS && Date.now() - started < 120000) await sleep(1000);
running = false;
await Promise.all(riders);
const doubles = [...winners.values()].filter((w) => w.length > 1).length;
console.log({ orders: ORDERS, assigned: winners.size, delivered, doubleAssigned: doubles, seconds: (Date.now() - started) / 1000 });
