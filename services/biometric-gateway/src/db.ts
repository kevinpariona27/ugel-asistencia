import { Pool } from "pg";
import { readRequiredUrl } from "@ugel/contracts";
import type { IngestionStore, StoredRawRecord } from "./idempotency.service";

/**
 * BD propia del gateway (ADR-003).
 * I-2: idempotencia por clave compuesta, retransmisiones, fuera de ventana y cuarentena.
 */
let pool: Pool | undefined;

export function getPool(): Pool {
  if (!pool) {
    pool = new Pool({ connectionString: readRequiredUrl("DATABASE_URL") });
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
      review_reason   text,
      retransmission_count int NOT NULL DEFAULT 0,
      payload         jsonb NOT NULL,
      trace_id        text,
      PRIMARY KEY (device_serial, user_pin, device_timestamp)
    );
    ALTER TABLE attendance_raw ADD COLUMN IF NOT EXISTS review_reason text;
    ALTER TABLE attendance_raw ADD COLUMN IF NOT EXISTS retransmission_count int NOT NULL DEFAULT 0;
    ALTER TABLE attendance_raw ADD COLUMN IF NOT EXISTS trace_id text;

    CREATE TABLE IF NOT EXISTS attendance_quarantine (
      id              bigserial PRIMARY KEY,
      device_serial   text,
      received_at     timestamptz NOT NULL DEFAULT now(),
      raw_payload     text NOT NULL,
      error_reason    text NOT NULL,
      reprocessed     boolean NOT NULL DEFAULT false,
      reprocessed_at  timestamptz,
      trace_id        text
    );

    CREATE TABLE IF NOT EXISTS auditoria_accesos (
      id serial PRIMARY KEY,
      user_id text,
      user_email text,
      rol text,
      action text NOT NULL,
      resource text NOT NULL,
      target_ie text,
      granted boolean NOT NULL,
      reason text,
      created_at timestamptz NOT NULL DEFAULT now()
    );
  `);
}

export class PgIngestionStore implements IngestionStore {
  constructor(private readonly getP: () => Pool = getPool) {}

  async find(serial: string, pin: string, ts: string): Promise<StoredRawRecord | null> {
    const res = await this.getP().query(
      `SELECT device_serial, user_pin, device_timestamp, received_at, type, status,
              review_reason, retransmission_count, payload
       FROM attendance_raw
       WHERE device_serial = $1 AND user_pin = $2 AND device_timestamp = $3`,
      [serial, pin, ts],
    );
    if (res.rows.length === 0) return null;
    const r = res.rows[0];
    return {
      deviceSerial: r.device_serial,
      userPin: r.user_pin,
      deviceTimestamp: new Date(r.device_timestamp).toISOString(),
      receivedAt: new Date(r.received_at),
      type: r.type,
      status: r.status,
      reviewReason: r.review_reason,
      retransmissionCount: Number(r.retransmission_count ?? 0),
      payload: r.payload,
    };
  }

  async insert(record: StoredRawRecord): Promise<void> {
    await this.getP().query(
      `INSERT INTO attendance_raw (
         device_serial, user_pin, device_timestamp, received_at, type,
         status, review_reason, retransmission_count, payload
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (device_serial, user_pin, device_timestamp) DO NOTHING`,
      [
        record.deviceSerial,
        record.userPin,
        record.deviceTimestamp,
        record.receivedAt,
        record.type,
        record.status,
        record.reviewReason,
        record.retransmissionCount,
        JSON.stringify(record.payload),
      ],
    );
  }

  async recordDuplicateInWindow(serial: string, pin: string, ts: string): Promise<void> {
    await this.getP().query(
      `UPDATE attendance_raw
       SET retransmission_count = retransmission_count + 1
       WHERE device_serial = $1 AND user_pin = $2 AND device_timestamp = $3`,
      [serial, pin, ts],
    );
  }

  async recordDuplicateOutsideWindow(serial: string, pin: string, ts: string, reason: string): Promise<void> {
    await this.getP().query(
      `UPDATE attendance_raw
       SET retransmission_count = retransmission_count + 1,
           status = 'FOR_REVIEW',
           review_reason = $4
       WHERE device_serial = $1 AND user_pin = $2 AND device_timestamp = $3`,
      [serial, pin, ts, reason],
    );
  }
}

/** Inserta una trama no reconocida o corrupta en cuarentena (S3 / pérdida cero). */
export async function quarantineRaw(
  rawPayload: string,
  errorReason: string,
  deviceSerial?: string,
  traceId?: string,
): Promise<number> {
  const p = getPool();
  const res = await p.query(
    `INSERT INTO attendance_quarantine (device_serial, raw_payload, error_reason, trace_id)
     VALUES ($1, $2, $3, $4)
     RETURNING id`,
    [deviceSerial ?? null, rawPayload, errorReason, traceId ?? null],
  );
  return Number(res.rows[0].id);
}

/** Consulta registros en cuarentena para inspección y reprocesamiento. */
export async function getQuarantined(): Promise<Array<{
  id: number;
  device_serial: string | null;
  received_at: string;
  raw_payload: string;
  error_reason: string;
  reprocessed: boolean;
}>> {
  const p = getPool();
  const res = await p.query(
    `SELECT id, device_serial, received_at, raw_payload, error_reason, reprocessed
     FROM attendance_quarantine
     ORDER BY id DESC LIMIT 100`,
  );
  return res.rows;
}

export interface AccessAuditEntry {
  userId?: string | null;
  rol?: string | null;
  action: string;
  resource: string;
  targetIe?: string | null;
  granted: boolean;
  reason?: string | null;
}

/**
 * Persists an access decision (SR-9, RF-18). A failed insert never changes the caller's
 * response: it is reported as one JSON log line instead.
 */
export async function recordAccessAudit(entry: AccessAuditEntry): Promise<void> {
  try {
    await getPool().query(
      `INSERT INTO auditoria_accesos (user_id, user_email, rol, action, resource, target_ie, granted, reason)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        entry.userId ?? null,
        null,
        entry.rol ?? null,
        entry.action,
        entry.resource,
        entry.targetIe ?? null,
        entry.granted,
        entry.reason ?? null,
      ],
    );
  } catch (err) {
    console.error(JSON.stringify({
      event: "access_audit_failed",
      service: "biometric-gateway",
      action: entry.action,
      resource: entry.resource,
      granted: entry.granted,
      reason: entry.reason ?? null,
      error: (err as Error)?.message,
      created_at: new Date().toISOString(),
    }));
  }
}
