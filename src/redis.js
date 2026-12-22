import Redis from 'ioredis';
export const redis = new Redis(process.env.REDIS_URL);
export const enqueue = (orderId, delayMs = 0) => redis.zadd('dispatch', Date.now() + delayMs, orderId);
