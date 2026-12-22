import test from 'node:test';
import assert from 'node:assert';
import { randomUUID } from 'node:crypto';

const URL = process.env.BASE_URL || 'http://localhost:3000';
const post = async (path, body, headers = {}) => {
  const r = await fetch(URL + path, { method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(10000),
    headers: { 'content-type': 'application/json', ...headers } });
  return r.json();
};

test('tracking sends an update and support answers from real data', { timeout: 20000 }, async () => {
  const a = await post('/api/eval/actors', { riders: 0, restaurants: 1, customers: 1, near: { lat: 12.9, lng: 77.6 } });
  const auth = { authorization: `Bearer ${a.customers[0].token}` };
  const order = await post('/api/orders', { restaurant_id: a.restaurants[0].id, items: [{ name: 'vada', qty: 1, price: 20 }] },
    { ...auth, 'idempotency-key': randomUUID() });
  const stop = new AbortController();
  const stream = await fetch(`${URL}/api/orders/${order.id}/track`, { headers: auth, signal: stop.signal });
  const { value } = await stream.body.getReader().read();
  assert.match(new TextDecoder().decode(value), /event: update[\s\S]*PLACED/);
  stop.abort();
  const help = await post('/api/support/ask', { question: 'where is my order?', order_id: order.id }, auth);
  assert.strictEqual(help.facts.status, 'PLACED');
  assert.match(help.answer, /PLACED/);
});
