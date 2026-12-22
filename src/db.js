import pg from 'pg';

export const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });

export async function initDb() {
  await db.query(`
    CREATE TABLE IF NOT EXISTS users (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      role TEXT NOT NULL CHECK (role IN ('customer','restaurant','rider','admin')),
      email TEXT UNIQUE,
      password_hash TEXT,
      capacity INT,
      lat DOUBLE PRECISION,
      lng DOUBLE PRECISION
    )`);
}

export async function initOrders() {
  await db.query(`
    CREATE TABLE IF NOT EXISTS orders (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      customer_id UUID NOT NULL REFERENCES users(id),
      restaurant_id UUID NOT NULL REFERENCES users(id),
      rider_id UUID REFERENCES users(id),
      status TEXT NOT NULL DEFAULT 'PLACED',
      items JSONB NOT NULL,
      total NUMERIC(10,2) NOT NULL,
      paid BOOLEAN NOT NULL DEFAULT false,
      idem_key TEXT NOT NULL,
      body_hash TEXT NOT NULL,
      UNIQUE (customer_id, idem_key)
    );
    CREATE TABLE IF NOT EXISTS payment_events (id TEXT PRIMARY KEY)`);
}

export async function initDispatch() {
  await db.query(`
    CREATE TABLE IF NOT EXISTS offers (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      order_id UUID NOT NULL,
      rider_id UUID NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING',
      expires_at TIMESTAMPTZ NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS one_live_offer ON offers (order_id) WHERE status = 'PENDING';
    CREATE INDEX IF NOT EXISTS offers_rider ON offers (rider_id, status);
    CREATE INDEX IF NOT EXISTS orders_rider ON orders (rider_id, status)`);
}

export async function transaction(work) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function initTracking() {
  await db.query(`ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS drop_lat DOUBLE PRECISION,
    ADD COLUMN IF NOT EXISTS drop_lng DOUBLE PRECISION,
    ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    ADD COLUMN IF NOT EXISTS status_at TIMESTAMPTZ NOT NULL DEFAULT now()`);
}
