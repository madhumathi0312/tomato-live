import express from 'express';
import { docsRouter } from './docs.js';
import bcrypt from 'bcryptjs';
import { supportRouter } from './support.js';
import { initDb, initOrders, initDispatch, initTracking, db } from './db.js';
import { orderRouter } from './orders.js';
import { paymentRouter } from './payments.js';
import { riderRouter } from './riders.js';
import { startWorker } from './dispatch.js';
import { authRouter } from './auth.js';
import { evalRouter } from './eval.js';
import { ApiError, errorHandler } from './errors.js';

if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET is required');

const app = express();
app.set('trust proxy', 1); // real client IP behind the host's proxy
app.use(docsRouter);
// keep the raw bytes: the payment webhook signature needs them later
app.use(express.json({ verify: (req, res, buf) => { req.rawBody = buf; } }));

app.get('/health', (req, res) => res.json({ ok: true }));
app.use('/api/auth', authRouter);
app.use('/api/orders', orderRouter);
app.use('/api/riders', riderRouter);
app.use('/api/support', supportRouter);
app.use('/api/payments', paymentRouter);
if (process.env.ENABLE_EVAL_HOOKS === 'true') app.use('/api/eval', evalRouter);

app.use((req) => { throw new ApiError(404, 'NOT_FOUND', `No route ${req.method} ${req.path}`); });
app.use(errorHandler);

await initDb();
await initOrders();
await initDispatch();
await initTracking();
if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
  await db.query("INSERT INTO users (role, email, password_hash) VALUES ('admin', $1, $2) ON CONFLICT (email) DO NOTHING",
    [process.env.ADMIN_EMAIL.toLowerCase(), await bcrypt.hash(process.env.ADMIN_PASSWORD, 10)]);
}
startWorker();
app.listen(process.env.PORT || 3000, () => console.log('Tomato Live running'));
