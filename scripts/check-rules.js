// Checks two dispatch rules on a running server (takes about 2 minutes):
// 1) accepting an offer after 30 s is rejected and the order moves to the next rider
// 2) a rider silent for 60 s gets no offers until they ping again
import { createHmac, randomUUID } from 'node:crypto';

const URL = process.env.BASE_URL || 'http://localhost:3000';
const sleep = (s) => new Promise((done) => setTimeout(done, s * 1000));
const call = async (actor, path, body, headers = {}) => {
  const r = await fetch(URL + path, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(60000),
    headers: { 'content-type': 'application/json', authorization: `Bearer ${actor?.token}`, ...headers } });
  return { status: r.status, body: await r.json() };
};
const near = { lat: Math.random() * 60, lng: Math.random() * 60 };
const { body: a } = await call(null, '/api/eval/actors', { riders: 2, restaurants: 1, customers: 1, near, rider_capacity: 2 });
const [shop, cust, riders] = [a.restaurants[0], a.customers[0], a.riders];
const ping = (r) => call(r, `/api/riders/${r.id}/location`, near);
const offerFor = async (r, orderId) =>
  (await call(r, `/api/riders/${r.id}/offers`)).body.offers.find((o) => o.order_id === orderId);

async function readyOrder() {
  const { body: o } = await call(cust, '/api/orders', { restaurant_id: shop.id, items: [{ name: 'tea', qty: 1, price: 10 }] },
    { 'idempotency-key': randomUUID() });
  const pay = { id: randomUUID(), type: 'payment.succeeded', data: { order_id: o.id, amount: o.total } };
  const t = Math.floor(Date.now() / 1000);
  const sig = createHmac('sha256', process.env.WEBHOOK_SECRET).update(`${t}.${JSON.stringify(pay)}`).digest('hex');
  await call(null, '/api/payments/webhook', pay, { 'x-signature': `t=${t},v1=${sig}` });
  for (const status of ['ACCEPTED', 'READY']) await call(shop, `/api/orders/${o.id}/status`, { status });
  return o.id;
}
async function waitOffer(orderId, seconds) {
  for (let i = 0; i < seconds; i++) {
    for (const r of riders) { const o = await offerFor(r, orderId); if (o) return { rider: r, offer: o }; }
    await sleep(1);
  }
  return null;
}
const show = (name, ok, extra = '') => console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} ${extra}`);

await Promise.all(riders.map(ping));
const pinged = Date.now();
const order1 = await readyOrder();
const first = await waitOffer(order1, 15);
show('rider receives an offer', !!first);
if (!first) process.exit(1);

console.log('waiting 31 s for the offer to expire...');
await sleep(31);
const late = await call(first.rider, `/api/riders/${first.rider.id}/offers/${first.offer.offer_id}/accept`, {});
show('late accept rejected', late.status === 409 && late.body.error.code === 'OFFER_EXPIRED', `(${late.status} ${late.body.error?.code})`);
const other = riders.find((r) => r.id !== first.rider.id);
let next = null;
for (let i = 0; i < 10 && !next; i++) { next = await offerFor(other, order1); if (!next) await sleep(1); }
show('order moved to the next rider', !!next);

const wait = Math.max(0, 65 - (Date.now() - pinged) / 1000);
console.log(`waiting ${Math.round(wait)} s so both riders count as silent...`);
await sleep(wait);
const order2 = await readyOrder();
await sleep(6);
const silent = (await Promise.all(riders.map((r) => offerFor(r, order2)))).some(Boolean);
show('silent riders get no offer', !silent);
await ping(riders[0]);
let back = null;
for (let i = 0; i < 10 && !back; i++) { back = await offerFor(riders[0], order2); if (!back) await sleep(1); }
show('rider is offered orders again after a ping', !!back);
