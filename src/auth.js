import { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { rateLimit } from './limit.js';
import { db } from './db.js';
import { ApiError } from './errors.js';

export const signToken = (user) =>
  jwt.sign({ sub: user.id, role: user.role }, process.env.JWT_SECRET, { expiresIn: '7d' });

export const requireRole = (...roles) => (req, res, next) => {
  const token = req.headers.authorization?.replace('Bearer ', '');
  try {
    req.user = jwt.verify(token, process.env.JWT_SECRET);
  } catch {
    throw new ApiError(401, 'UNAUTHORIZED', 'Missing or invalid token');
  }
  if (!roles.includes(req.user.role))
    throw new ApiError(403, 'FORBIDDEN', 'Your role cannot do this');
  next();
};

const credentials = z.object({ email: z.string().email(), password: z.string().min(8).max(72) });
const signup = credentials.extend({ role: z.enum(['customer', 'restaurant', 'rider']) });

export const authRouter = Router();

authRouter.post('/register', async (req, res) => {
  const { email, password, role } = signup.parse(req.body);
  const hash = await bcrypt.hash(password, 10);
  const { rows } = await db.query(
    `INSERT INTO users (role, email, password_hash, capacity)
     VALUES ($1, $2, $3, $4) ON CONFLICT (email) DO NOTHING RETURNING id, role`,
    [role, email.toLowerCase(), hash, role === 'rider' ? 2 : null]);
  if (!rows[0]) throw new ApiError(409, 'EMAIL_TAKEN', 'Email already registered');
  res.status(201).json({ id: rows[0].id, token: signToken(rows[0]) });
});

authRouter.post('/login', rateLimit('login', Number(process.env.LOGIN_LIMIT || 300), (req) => req.ip), async (req, res) => {
  const { email, password } = credentials.parse(req.body);
  const { rows } = await db.query('SELECT * FROM users WHERE email = $1', [email.toLowerCase()]);
  const ok = rows[0] && (await bcrypt.compare(password, rows[0].password_hash));
  if (!ok) throw new ApiError(401, 'BAD_CREDENTIALS', 'Wrong email or password');
  res.json({ id: rows[0].id, token: signToken(rows[0]) });
});
