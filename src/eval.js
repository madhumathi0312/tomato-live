import { Router } from 'express';
import { z } from 'zod';
import { db } from './db.js';
import { signToken } from './auth.js';

const count = z.number().int().min(0).max(1000);
const body = z.object({
  riders: count, restaurants: count, customers: count,
  near: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }),
  rider_capacity: z.number().int().min(1).max(10).default(2),
});

export const evalRouter = Router();

evalRouter.post('/actors', async (req, res) => {
  const input = body.parse(req.body);
  const create = async (role, n) => {
    const { rows } = await db.query(
      `INSERT INTO users (role, capacity, lat, lng)
       SELECT $1, $2, $3, $4 FROM generate_series(1, $5::int) RETURNING id, role, capacity`,
      [role, role === 'rider' ? input.rider_capacity : null, input.near.lat, input.near.lng, n]);
    return rows.map((u) => ({
      id: u.id, token: signToken(u), ...(role === 'rider' && { capacity: u.capacity }),
    }));
  };
  res.status(201).json({
    riders: await create('rider', input.riders),
    restaurants: await create('restaurant', input.restaurants),
    customers: await create('customer', input.customers),
  });
});
