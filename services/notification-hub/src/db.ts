import { Pool } from "pg";
import { readRequiredUrl } from "@ugel/contracts";

/** Own database of notification-hub (ADR-003); the pool is created on first use, not at import. */
let pool: Pool | undefined;

export interface Queryable {
  query(statement: string, params?: unknown[]): Promise<any>;
}

export function getPool(): Pool {
  if (!pool) {
    pool = new Pool({ connectionString: readRequiredUrl("DATABASE_URL") });
  }
  return pool;
}

/** Idempotent schema bootstrap; same columns as institution-directory's `auditoria_accesos` (SR-9). */
export async function ensureSchema(database: Queryable = getPool()): Promise<void> {
  await database.query(`
    CREATE TABLE IF NOT EXISTS auditoria_accesos (
      id serial PRIMARY KEY,
      user_id integer,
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
