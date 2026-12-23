import { Router } from 'express';
import { z } from 'zod';
import { rateLimit } from './limit.js';
import { db } from './db.js';
import { requireRole } from './auth.js';
import { ApiError } from './errors.js';
import { snapshot } from './snapshot.js';

const tools = [{ functionDeclarations: [{
  name: 'get_order',
  description: "Get the real status, ETA and delay reason of the customer's order",
  parameters: { type: 'OBJECT', properties: { order_id: { type: 'STRING' } }, required: ['order_id'] },
}] }];

const template = (s) => `Your order is ${s.status}.` +
  (s.eta_seconds ? ` Estimated arrival in about ${Math.ceil(s.eta_seconds / 60)} minutes.` : '') +
  (s.delay_reason ? ` Delay reason: ${s.delay_reason.replaceAll('_', ' ').toLowerCase()}.` : '');

async function askGemini(question, orderId, facts) {
  const model = process.env.GEMINI_MODEL || 'gemini-3.8-flash';
  const contents = [{ role: 'user', parts: [{ text: `Order id: ${orderId}\nQuestion: ${question}` }] }];
  const call = async (mode) => {
    const started = Date.now();
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST', signal: AbortSignal.timeout(Number(process.env.GEMINI_TIMEOUT_MS || 20000)),
      headers: { 'content-type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
      body: JSON.stringify({ contents, tools, generationConfig: { thinkingConfig: { thinkingLevel: 'low' } }, toolConfig: { functionCallingConfig: { mode } },
        systemInstruction: { parts: [{ text: 'You are food delivery support. Answer in 2 short sentences using only get_order results. Never guess a status, time or reason.' }] } }),
    });
    if (!r.ok) throw new Error(`Gemini ${r.status}: ${(await r.text()).slice(0, 300)}`);
    const content = (await r.json()).candidates[0].content;
    console.log(`Gemini ${mode} call took ${Date.now() - started} ms`);
    return content;
  };
  const first = await call('ANY'); // forces a tool call
  const { functionCall } = first.parts.find((p) => p.functionCall);
  contents.push(first, { role: 'user', parts: [{ functionResponse: {
    id: functionCall.id, name: functionCall.name, response: facts } }] });
  const answer = (await call('NONE')).parts.map((p) => p.text || '').join('').trim();
  if (!answer) throw new Error('Empty answer');
  return answer;
}

export const supportRouter = Router();

supportRouter.post('/ask', requireRole('customer'), rateLimit('support', 10, (req) => req.user.sub), async (req, res) => {
  const { question, order_id } = z.object({
    question: z.string().min(1).max(500), order_id: z.string().uuid().optional() }).parse(req.body);
  const { rows: [order] } = await db.query(
    `SELECT id FROM orders WHERE customer_id = $1 AND ($2::uuid IS NULL OR id = $2)
     ORDER BY created_at DESC LIMIT 1`, [req.user.sub, order_id ?? null]);
  if (!order) throw new ApiError(404, 'NOT_FOUND', 'Order not found');
  // the server picks the order, so the model can never read someone else's
  const facts = await snapshot(order.id);
  let answer = template(facts);
  let source = 'template';
  if (process.env.GEMINI_API_KEY) {
    try { answer = await askGemini(question, order.id, facts); source = 'llm'; }
    catch (err) { console.error(err.message); }
  }
  res.json({ answer, source, facts });
});

supportRouter.get('/delays', requireRole('admin'), async (req, res) => {
  const { rows } = await db.query("SELECT id FROM orders WHERE status NOT IN ('DELIVERED','CANCELLED') ORDER BY created_at LIMIT 100");
  const all = await Promise.all(rows.map((r) => snapshot(r.id)));
  res.json({ delays: all.filter((s) => s.delay_reason) });
});
