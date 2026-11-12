import { Pool } from "pg";

/**
 * BD propia del gateway (ADR-003). Skeleton I-1: schema minimo creado al arranque;
 * migraciones formales por version llegan con I-2 (documentado en el README del repo).
 */
let pool: Pool | undefined;

export function getPool(): Pool {
  if (!pool) {
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
  }
  return pool;
}

export async function ensureSchema(): Promise<void> {
  const p = getPool();
  await p.query(`
    CREATE TABLE IF NOT EXISTS attendance_raw (
      device_serial   text NOT NULL,
      user_pin        text NOT NULL,
      device_timestamp timestamptz NOT NULL,
      received_at     timestamptz NOT NULL DEFAULT now(),
      type            text NOT NULL,
      status          text NOT NULL DEFAULT 'ACCEPTED',
      payload         jsonb NOT NULL,
      PRIMARY KEY (device_serial, user_pin, device_timestamp)
    );
  `);
}

/** Persistencia de la trama cruda ANTES de interpretar (principio del parser tolerante, I-2). */
export async function persistRaw(ev: {
  deviceSerial: string;
  userPin: string;
  deviceTimestamp: string;
  type: string;
  status: string;
}, payload: unknown): Promise<void> {
  const p = getPool();
  await p.query(
    `INSERT INTO attendance_raw (device_serial, user_pin, device_timestamp, type, status, payload)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (device_serial, user_pin, device_timestamp) DO NOTHING`,
    [ev.deviceSerial, ev.userPin, ev.deviceTimestamp, ev.type, ev.status, JSON.stringify(payload)],
  );
}
