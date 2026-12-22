import { redis } from './redis.js';
import { ApiError } from './errors.js';

// fixed window: at most `max` requests per minute for each key
export const rateLimit = (name, max, keyOf) => async (req, res, next) => {
  const key = `rl:${name}:${keyOf(req)}:${Math.floor(Date.now() / 60000)}`;
  const [[, count]] = await redis.multi().incr(key).expire(key, 60).exec();
  if (count > max) throw new ApiError(429, 'RATE_LIMITED', 'Too many requests, try again in a minute');
  next();
};
